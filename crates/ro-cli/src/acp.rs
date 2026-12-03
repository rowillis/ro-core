//! `CON-03` zero-shell execution, `CON-04` pinned model/test/certify config validation,
//! endpoint probing, and ACP runner orchestration.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

use ro_core::engine::RoEngine;
use ro_exec::config_pin::ConfigKind;
use ro_exec::endpoint::{
    probe_loopback_http, ProbeConfig, ValidatedEndpointUrl, DEFAULT_MAX_PROBE_RESPONSE_BYTES,
    DEFAULT_PROBE_TIMEOUT_SECS,
};
use ro_exec::env::EnvAllowlist;
use ro_exec::error::ExecError;
use ro_exec::readonly::{HarnessKind, ReadOnlyGate, ReadOnlyRequest, ReadOnlyRole};
use ro_exec::runner::{
    check_run_brief_size, validate_no_shell_wrapper, BriefSizeStatus, CommandOutput, CommandSpec,
    ZeroShellRunner,
};
use ro_exec::scratch::ScratchDir;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::CliError;

const MAX_ACP_STDIO_FRAMES: usize = 1024;

/// Closed set of execution roles supported by `ro run`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentRole {
    Tasker,
    Coder,
    Planner,
    Advisor,
    Certifier,
}

impl AgentRole {
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw {
            "tasker" => Ok(Self::Tasker),
            "coder" => Ok(Self::Coder),
            "planner" => Ok(Self::Planner),
            "advisor" => Ok(Self::Advisor),
            "certifier" => Ok(Self::Certifier),
            _ => Err(CliError::invalid_argument(format!(
                "unrecognized role {raw:?}; expected one of: tasker, coder, planner, advisor, certifier"
            ))),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Tasker => "tasker",
            Self::Coder => "coder",
            Self::Planner => "planner",
            Self::Advisor => "advisor",
            Self::Certifier => "certifier",
        }
    }

    pub const fn readonly_role(self) -> Option<ReadOnlyRole> {
        match self {
            Self::Tasker => Some(ReadOnlyRole::Tasker),
            Self::Planner => Some(ReadOnlyRole::Planner),
            Self::Advisor => Some(ReadOnlyRole::Advisor),
            Self::Certifier => Some(ReadOnlyRole::Certifier),
            Self::Coder => None,
        }
    }
}

/// Closed set of ACP/agent harness identifiers supported by `ro run`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentHarness {
    Claude,
    Codex,
    Gemini,
    Grok,
    Acp,
}

impl AgentHarness {
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            "gemini" => Ok(Self::Gemini),
            "grok" => Ok(Self::Grok),
            "acp" => Ok(Self::Acp),
            _ => Err(CliError::invalid_argument(format!(
                "unrecognized harness {raw:?}; expected one of: claude, codex, gemini, grok, acp"
            ))),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Grok => "grok",
            Self::Acp => "acp",
        }
    }

    pub const fn readonly_harness(self) -> HarnessKind {
        match self {
            Self::Claude | Self::Acp => HarnessKind::Claude,
            Self::Codex => HarnessKind::Codex,
            Self::Gemini => HarnessKind::Gemini,
            Self::Grok => HarnessKind::Grok,
        }
    }
}

/// Pinned `.ro/tests.json` or `.ro/certification.json` execution config.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandConfigFile {
    #[serde(default)]
    pub schema_version: Option<String>,
    pub command: Vec<String>,
    #[serde(default)]
    pub api_key_env: Option<String>,
}

/// Closed set of rung transport protocols supported by `.ro/models.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RungProtocol {
    Exec,
    AcpV1,
}

impl RungProtocol {
    pub fn parse(raw: Option<&str>) -> Result<Self, CliError> {
        match raw {
            None | Some("exec") => Ok(Self::Exec),
            Some("acp-v1") => Ok(Self::AcpV1),
            Some(other) => Err(CliError::invalid_argument(format!(
                "unrecognized rung protocol {other:?}; expected one of: exec, acp-v1"
            ))),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Exec => "exec",
            Self::AcpV1 => "acp-v1",
        }
    }
}

/// Single rung entry inside a pinned `.ro/models.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelRungConfig {
    pub role: String,
    #[serde(default = "default_harness")]
    pub harness: String,
    #[serde(default)]
    pub protocol: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub api_key_env: Option<String>,
    #[serde(default)]
    pub command: Vec<String>,
}

fn default_harness() -> String {
    "acp".to_string()
}

/// Pinned `.ro/models.json` execution config.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelsConfigFile {
    #[serde(default)]
    pub schema_version: Option<String>,
    #[serde(default)]
    pub rungs: Vec<ModelRungConfig>,
}

/// Executes a discrete executable + argv via `CON-03` `ZeroShellRunner` with an isolated
/// `0700` `HOME` scratch directory and `env_clear()` child environment allowlist.
pub fn run_zero_shell(
    workspace_root: &Path,
    argv: &[String],
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
) -> Result<CommandOutput, CliError> {
    if argv.is_empty() {
        return Err(CliError::invalid_argument(
            "command argv must not be empty",
        ));
    }
    let scratch = ScratchDir::new("ro-exec-home")?;
    let mut env = EnvAllowlist::new(scratch.path());
    if let Some(key_env) = api_key_env {
        env = env.with_api_key_env(key_env);
    }
    for (k, v) in ro_vars {
        env = env.with_ro_var(*k, v.clone());
    }
    let spec = CommandSpec::new(&argv[0], argv[1..].to_vec()).with_cwd(workspace_root);
    let output = ZeroShellRunner::run(&spec, &env)?;
    Ok(output)
}

/// Loads and verifies a pinned `CommandConfigFile` (`tests` or `certification`).
pub fn load_pinned_command_config(
    engine: &RoEngine<'_>,
    kind: ConfigKind,
    rel_path: &str,
) -> Result<CommandConfigFile, CliError> {
    let verified = engine.config_verify(kind, rel_path)?;
    let cfg: CommandConfigFile = serde_json::from_value(verified.json).map_err(|e| {
        CliError::invalid_argument(format!(
            "pinned {} config at {rel_path} is malformed: {e}",
            kind.as_str()
        ))
    })?;
    if cfg.command.is_empty() {
        return Err(CliError::invalid_argument(format!(
            "pinned {} config at {rel_path} must declare a non-empty command array",
            kind.as_str()
        )));
    }
    Ok(cfg)
}

/// Loads, verifies SHA-256 pin, and validates all endpoints in `.ro/models.json`.
pub fn load_and_validate_models_config(
    engine: &RoEngine<'_>,
    rel_path: &str,
) -> Result<(ModelsConfigFile, String), CliError> {
    let verified = engine.config_verify(ConfigKind::Models, rel_path)?;
    let cfg: ModelsConfigFile = serde_json::from_value(verified.json).map_err(|e| {
        CliError::invalid_argument(format!(
            "pinned models config at {rel_path} is malformed: {e}"
        ))
    })?;

    for rung in &cfg.rungs {
        AgentRole::parse(&rung.role)?;
        AgentHarness::parse(&rung.harness)?;
        RungProtocol::parse(rung.protocol.as_deref())?;
        if let Some(ep) = &rung.endpoint {
            let parsed = ValidatedEndpointUrl::parse(ep)?;
            if rung.api_key_env.is_some() {
                // Config passed CON-04 pin verification above, so endpoint is approved.
                parsed.ensure_secret_transmission_allowed(true)?;
            }
        }
    }
    Ok((cfg, verified.sha256))
}

/// Probes a validated endpoint URL under `CON-04` rules.
pub fn probe_endpoint(
    raw_url: &str,
    timeout_secs: Option<u64>,
    max_bytes: Option<usize>,
) -> Result<Value, CliError> {
    let url = ValidatedEndpointUrl::parse(raw_url)?;
    let cfg = ProbeConfig {
        timeout: Duration::from_secs(timeout_secs.unwrap_or(DEFAULT_PROBE_TIMEOUT_SECS)),
        max_response_bytes: max_bytes.unwrap_or(DEFAULT_MAX_PROBE_RESPONSE_BYTES),
    };
    if url.is_loopback() && url.scheme() == ro_exec::endpoint::EndpointScheme::Http {
        let resp = probe_loopback_http(&url, &cfg)?;
        Ok(json!({
            "endpoint": url.as_str(),
            "is_loopback": true,
            "probed": true,
            "status_code": resp.status_code,
            "body_bytes": resp.body.len(),
        }))
    } else {
        Ok(json!({
            "endpoint": url.as_str(),
            "is_loopback": url.is_loopback(),
            "probed": false,
            "validated": true,
        }))
    }
}

/// Parameters for executing an ACP/agent rung via `ro run`.
pub struct AcpRunParams<'a> {
    pub role: AgentRole,
    pub harness: Option<AgentHarness>,
    pub goal_id: Option<&'a str>,
    pub work_id: Option<&'a str>,
    pub brief: &'a str,
    pub config_path: Option<&'a str>,
    pub endpoint: Option<&'a str>,
    pub api_key_env: Option<&'a str>,
    pub explicit_argv: &'a [String],
    pub check_readonly_tool: Option<&'a str>,
    pub check_readonly_cmd: Option<&'a str>,
    pub dry_run: bool,
}

fn check_readonly_gate(
    role: AgentRole,
    harness: AgentHarness,
    check_readonly_tool: Option<&str>,
    check_readonly_cmd: Option<&str>,
) -> Result<(), CliError> {
    if let Some(ro_role) = role.readonly_role() {
        let ro_harness = harness.readonly_harness();
        if let Some(tool) = check_readonly_tool {
            ReadOnlyGate::authorize(
                ro_harness,
                ro_role,
                &ReadOnlyRequest::Tool {
                    name: tool.to_string(),
                },
            )?;
        }
        if let Some(cmd) = check_readonly_cmd {
            ReadOnlyGate::authorize(
                ro_harness,
                ro_role,
                &ReadOnlyRequest::Command {
                    raw: cmd.to_string(),
                },
            )?;
        }
    }
    Ok(())
}

/// Executes an ACP/agent rung enforcing `CON-03` zero-shell, `CON-04` config pin & endpoint
/// trust, `6 KiB` soft / `64 KiB` hard brief caps, and unified read-only rung checks.
pub fn execute_acp_run(
    engine: &RoEngine<'_>,
    params: &AcpRunParams<'_>,
) -> Result<Value, CliError> {
    let brief_status = check_run_brief_size(params.brief)?;
    let (brief_status_str, brief_bytes) = match brief_status {
        BriefSizeStatus::WithinTarget { bytes } => ("within_target", bytes),
        BriefSizeStatus::OverSoftTarget { bytes } => ("over_soft_target", bytes),
    };

    if let Some(explicit_harness) = params.harness {
        check_readonly_gate(
            params.role,
            explicit_harness,
            params.check_readonly_tool,
            params.check_readonly_cmd,
        )?;
    }

    if !params.explicit_argv.is_empty() {
        return Err(CliError::Core(ro_core::error::CoreError::Exec(
            ro_exec::error::ExecError::ConfigUnapproved {
                detail: "unpinned passthrough arguments after `--` are forbidden on `ro run`; run from a digest-pinned models config".to_string(),
            },
        )));
    }
    if params.api_key_env.is_some() {
        return Err(CliError::Core(ro_core::error::CoreError::Exec(
            ro_exec::error::ExecError::ConfigUnapproved {
                detail: "unpinned `--api-key-env` override is forbidden on `ro run`; declare `api_key_env` in a digest-pinned models config".to_string(),
            },
        )));
    }
    if params.endpoint.is_some() {
        return Err(CliError::Core(ro_core::error::CoreError::Exec(
            ro_exec::error::ExecError::ConfigUnapproved {
                detail: "unpinned `--endpoint` override is forbidden on `ro run`; declare `endpoint` in a digest-pinned models config".to_string(),
            },
        )));
    }

    let cfg_path = params.config_path.unwrap_or(".ro/models.json");
    let (models_cfg, _sha) = load_and_validate_models_config(engine, cfg_path)?;
    let rung = match params.harness {
        Some(explicit) => models_cfg
            .rungs
            .iter()
            .find(|r| r.role == params.role.as_str() && r.harness == explicit.as_str())
            .ok_or_else(|| {
                CliError::invalid_argument(format!(
                    "no rung found for role={} harness={} in pinned models config {}",
                    params.role.as_str(),
                    explicit.as_str(),
                    cfg_path
                ))
            })?,
        None => models_cfg
            .rungs
            .iter()
            .find(|r| r.role == params.role.as_str())
            .ok_or_else(|| {
                CliError::invalid_argument(format!(
                    "no rung found for role={} in pinned models config {}",
                    params.role.as_str(),
                    cfg_path
                ))
            })?,
    };

    let resolved_harness = AgentHarness::parse(&rung.harness)?;
    if params.harness.is_none() {
        check_readonly_gate(
            params.role,
            resolved_harness,
            params.check_readonly_tool,
            params.check_readonly_cmd,
        )?;
    }

    let resolved_argv = rung.command.clone();
    let resolved_api_key_env = rung.api_key_env.clone();
    let protocol = RungProtocol::parse(rung.protocol.as_deref())?;

    if resolved_argv.is_empty() {
        return Err(CliError::invalid_argument(format!(
            "pinned rung for role={} harness={} in {} has an empty command",
            params.role.as_str(),
            resolved_harness.as_str(),
            cfg_path
        )));
    }

    if params.dry_run {
        return Ok(json!({
            "role": params.role.as_str(),
            "harness": resolved_harness.as_str(),
            "protocol": protocol.as_str(),
            "goal_id": params.goal_id,
            "work_id": params.work_id,
            "brief_status": brief_status_str,
            "brief_bytes": brief_bytes,
            "dry_run": true,
            "command": resolved_argv,
        }));
    }

    let mut ro_vars = vec![
        ("RO_ACP_PROTOCOL", "1".to_string()),
        ("RO_ROLE", params.role.as_str().to_string()),
        ("RO_HARNESS", resolved_harness.as_str().to_string()),
    ];
    if let Some(g) = params.goal_id {
        ro_vars.push(("RO_GOAL_ID", g.to_string()));
    }
    if let Some(w) = params.work_id {
        ro_vars.push(("RO_WORK_ID", w.to_string()));
    }

    match protocol {
        RungProtocol::Exec => {
            let out = run_zero_shell(
                engine.workspace_root(),
                &resolved_argv,
                resolved_api_key_env.as_deref(),
                &ro_vars,
            )?;

            Ok(json!({
                "role": params.role.as_str(),
                "harness": resolved_harness.as_str(),
                "protocol": protocol.as_str(),
                "goal_id": params.goal_id,
                "work_id": params.work_id,
                "brief_status": brief_status_str,
                "brief_bytes": brief_bytes,
                "exit_code": out.exit_code,
                "success": out.success,
                "stdout": out.stdout,
                "stderr": out.stderr,
            }))
        }
        RungProtocol::AcpV1 => {
            let acp_out = run_acp_v1_stdio(
                engine.workspace_root(),
                params.role,
                resolved_harness,
                &resolved_argv,
                resolved_api_key_env.as_deref(),
                &ro_vars,
                params.brief,
            )?;
            Ok(json!({
                "role": params.role.as_str(),
                "harness": resolved_harness.as_str(),
                "protocol": protocol.as_str(),
                "goal_id": params.goal_id,
                "work_id": params.work_id,
                "brief_status": brief_status_str,
                "brief_bytes": brief_bytes,
                "session_id": acp_out["session_id"],
                "permission_decisions": acp_out["permission_decisions"],
                "notifications": acp_out["notifications"],
                "prompt_result": acp_out["prompt_result"],
                "exit_code": acp_out["exit_code"],
                "success": acp_out["success"],
                "stderr": acp_out["stderr"],
            }))
        }
    }
}

/// Evaluates an incoming ACP v1 `session/request_permission` JSON-RPC request in client-side
/// plan/reject-all mode backed by `CON-03` `ReadOnlyGate`.
pub fn handle_acp_request_permission(
    role: AgentRole,
    harness: AgentHarness,
    rpc_req: &Value,
) -> Value {
    let id = rpc_req.get("id").cloned().unwrap_or(Value::Null);
    let params = rpc_req.get("params");
    let kind = params
        .and_then(|p| p.get("kind"))
        .and_then(Value::as_str)
        .unwrap_or("");

    let Some(ro_role) = role.readonly_role() else {
        return match kind {
            "tool" | "command" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "outcome": { "outcome": "selected", "optionId": "allow_once" }
                }
            }),
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "outcome": { "outcome": "selected", "optionId": "reject_once" },
                    "errorCode": "invalid_argument",
                    "reason": format!("unrecognized permission request kind {kind:?}")
                }
            }),
        };
    };

    let ro_harness = harness.readonly_harness();
    let decision = match kind {
        "tool" => {
            let name = params
                .and_then(|p| p.get("toolName"))
                .and_then(Value::as_str)
                .unwrap_or("");
            ReadOnlyGate::authorize(
                ro_harness,
                ro_role,
                &ReadOnlyRequest::Tool {
                    name: name.to_string(),
                },
            )
        }
        "command" => {
            let raw = params
                .and_then(|p| p.get("command"))
                .and_then(Value::as_str)
                .unwrap_or("");
            ReadOnlyGate::authorize(
                ro_harness,
                ro_role,
                &ReadOnlyRequest::Command {
                    raw: raw.to_string(),
                },
            )
        }
        _ => Err(ExecError::readonly_violation(format!(
            "unrecognized permission request kind {kind:?} in plan/reject-all mode"
        ))),
    };

    match decision {
        Ok(argv) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "outcome": { "outcome": "selected", "optionId": "allow_once" },
                "authorizedArgv": argv
            }
        }),
        Err(err) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "outcome": { "outcome": "selected", "optionId": "reject_once" },
                "errorCode": err.code().as_str(),
                "reason": err.to_string()
            }
        }),
    }
}

struct ChildCleanupGuard(Option<Child>);

impl ChildCleanupGuard {
    fn new(child: Child) -> Self {
        Self(Some(child))
    }

    fn wait_cleanly(mut self) -> Result<std::process::ExitStatus, CliError> {
        let mut child = self
            .0
            .take()
            .ok_or_else(|| CliError::invalid_argument("ACP child already waited"))?;
        Ok(child
            .wait()
            .map_err(|e| ro_core::error::CoreError::Exec(ExecError::Io(e)))?)
    }
}

impl Drop for ChildCleanupGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn write_acp_json_line(stdin: &mut ChildStdin, payload: &Value) -> Result<(), CliError> {
    let encoded = serde_json::to_string(payload)
        .map_err(|e| CliError::invalid_argument(format!("encode ACP frame: {e}")))?;
    stdin
        .write_all(encoded.as_bytes())
        .and_then(|_| stdin.write_all(b"\n"))
        .and_then(|_| stdin.flush())
        .map_err(|e| CliError::invalid_argument(format!("write ACP stdio frame: {e}")))
}

fn read_acp_json_line(reader: &mut BufReader<ChildStdout>, stage: &str) -> Result<Value, CliError> {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|e| CliError::invalid_argument(format!("read ACP {stage} frame: {e}")))?;
        if bytes == 0 {
            return Err(CliError::invalid_argument(format!(
                "ACP agent closed stdout unexpectedly while waiting for {stage}"
            )));
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        return serde_json::from_str::<Value>(trimmed).map_err(|e| {
            CliError::invalid_argument(format!("malformed ACP JSON-RPC {stage} frame: {e}"))
        });
    }
}

fn expect_acp_response(
    reader: &mut BufReader<ChildStdout>,
    expected_id: u64,
    stage: &str,
) -> Result<Value, CliError> {
    let msg = read_acp_json_line(reader, stage)?;
    if msg.get("id").and_then(Value::as_u64) != Some(expected_id) {
        return Err(CliError::invalid_argument(format!(
            "unexpected ACP {stage} response id: expected {expected_id}, got {}",
            msg.get("id").unwrap_or(&Value::Null)
        )));
    }
    if let Some(err_obj) = msg.get("error") {
        return Err(CliError::invalid_argument(format!(
            "ACP {stage} returned JSON-RPC error: {err_obj}"
        )));
    }
    Ok(msg.get("result").cloned().unwrap_or(Value::Null))
}

/// Runs an ACP v1 newline-delimited JSON-RPC 2.0 session over zero-shell stdio pipes,
/// answering incoming `session/request_permission` requests through `CON-03` `ReadOnlyGate`.
pub fn run_acp_v1_stdio(
    workspace_root: &Path,
    role: AgentRole,
    harness: AgentHarness,
    argv: &[String],
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
    brief: &str,
) -> Result<Value, CliError> {
    if argv.is_empty() {
        return Err(CliError::invalid_argument(
            "ACP command argv must not be empty",
        ));
    }
    let spec = CommandSpec::new(&argv[0], argv[1..].to_vec()).with_cwd(workspace_root);
    validate_no_shell_wrapper(&spec)?;

    let scratch = ScratchDir::new("ro-exec-home")?;
    let mut env = EnvAllowlist::new(scratch.path());
    if let Some(key_env) = api_key_env {
        env = env.with_api_key_env(key_env);
    }
    for (k, v) in ro_vars {
        env = env.with_ro_var(*k, v.clone());
    }
    let resolved_env = env.resolve_from_process()?;

    let mut cmd = Command::new(&spec.executable);
    cmd.args(&spec.args)
        .env_clear()
        .envs(&resolved_env)
        .current_dir(workspace_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| ro_core::error::CoreError::Exec(ExecError::Io(e)))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| CliError::invalid_argument("ACP child missing piped stdin"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| CliError::invalid_argument("ACP child missing piped stdout"))?;
    let mut stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| CliError::invalid_argument("ACP child missing piped stderr"))?;
    let guard = ChildCleanupGuard::new(child);
    let mut reader = BufReader::new(stdout);

    // 1. initialize (protocolVersion: 1)
    let write_text_file = role == AgentRole::Coder;
    write_acp_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": {
                        "readTextFile": true,
                        "writeTextFile": write_text_file
                    }
                }
            }
        }),
    )?;
    let _init_result = expect_acp_response(&mut reader, 1, "initialize")?;

    // 2. session/new
    write_acp_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/new",
            "params": {
                "cwd": workspace_root,
                "mcpServers": []
            }
        }),
    )?;
    let new_result = expect_acp_response(&mut reader, 2, "session/new")?;
    let session_id = new_result
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            CliError::invalid_argument("ACP session/new missing non-empty result.sessionId")
        })?
        .to_string();

    // 3. session/prompt + request_permission loop
    write_acp_json_line(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "session/prompt",
            "params": {
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": brief }]
            }
        }),
    )?;

    let mut permission_decisions = Vec::new();
    let mut notifications = Vec::new();
    let mut prompt_result: Option<Value> = None;

    for _ in 0..MAX_ACP_STDIO_FRAMES {
        let msg = read_acp_json_line(&mut reader, "session/prompt")?;
        if msg.get("method").and_then(Value::as_str) == Some("session/request_permission")
            && msg.get("id").is_some()
        {
            let resp = handle_acp_request_permission(role, harness, &msg);
            write_acp_json_line(&mut stdin, &resp)?;
            permission_decisions.push(json!({
                "id": msg["id"],
                "kind": msg.get("params").and_then(|p| p.get("kind")).cloned().unwrap_or(Value::Null),
                "optionId": resp.pointer("/result/outcome/optionId").cloned().unwrap_or(Value::Null),
                "errorCode": resp.pointer("/result/errorCode").cloned().unwrap_or(Value::Null),
            }));
            continue;
        }
        if msg.get("id").and_then(Value::as_u64) == Some(3) {
            if let Some(err_obj) = msg.get("error") {
                return Err(CliError::invalid_argument(format!(
                    "ACP session/prompt returned JSON-RPC error: {err_obj}"
                )));
            }
            prompt_result = Some(msg.get("result").cloned().unwrap_or(Value::Null));
            break;
        }
        if msg.get("method").is_some() && msg.get("id").is_none() {
            notifications.push(msg);
            continue;
        }
        return Err(CliError::invalid_argument(format!(
            "unexpected ACP v1 frame from agent: {msg}"
        )));
    }

    let prompt_result = prompt_result.ok_or_else(|| {
        CliError::invalid_argument("ACP session/prompt exceeded maximum frame limit without completion")
    })?;

    drop(stdin);
    let mut stderr_buf = String::new();
    let _ = stderr_pipe.read_to_string(&mut stderr_buf);
    let status = guard.wait_cleanly()?;

    Ok(json!({
        "session_id": session_id,
        "permission_decisions": permission_decisions,
        "notifications": notifications,
        "prompt_result": prompt_result,
        "exit_code": status.code(),
        "success": status.success(),
        "stderr": stderr_buf,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closed_form_parsers_refuse_unrecognized_inputs() {
        assert_eq!(AgentRole::parse("coder").unwrap(), AgentRole::Coder);
        assert_eq!(AgentRole::parse("planner").unwrap(), AgentRole::Planner);
        assert_eq!(
            AgentRole::parse("superadmin").unwrap_err().code_str(),
            "invalid_argument"
        );

        assert_eq!(AgentHarness::parse("acp").unwrap(), AgentHarness::Acp);
        assert_eq!(AgentHarness::parse("claude").unwrap(), AgentHarness::Claude);
        assert_eq!(
            AgentHarness::parse("unknown-harness").unwrap_err().code_str(),
            "invalid_argument"
        );

        assert_eq!(RungProtocol::parse(None).unwrap(), RungProtocol::Exec);
        assert_eq!(RungProtocol::parse(Some("exec")).unwrap(), RungProtocol::Exec);
        assert_eq!(
            RungProtocol::parse(Some("acp-v1")).unwrap(),
            RungProtocol::AcpV1
        );
        assert_eq!(
            RungProtocol::parse(Some("legacy-shell")).unwrap_err().code_str(),
            "invalid_argument"
        );
    }

    #[test]
    fn acp_request_permission_enforces_plan_reject_all_for_readonly_roles() {
        let allow_tool = handle_acp_request_permission(
            AgentRole::Advisor,
            AgentHarness::Claude,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "session/request_permission",
                "params": { "kind": "tool", "toolName": "read_file" }
            }),
        );
        assert_eq!(allow_tool["result"]["outcome"]["optionId"], "allow_once");

        let allow_cmd = handle_acp_request_permission(
            AgentRole::Planner,
            AgentHarness::Codex,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "session/request_permission",
                "params": { "kind": "command", "command": "git status --short" }
            }),
        );
        assert_eq!(allow_cmd["result"]["outcome"]["optionId"], "allow_once");

        let deny_write = handle_acp_request_permission(
            AgentRole::Certifier,
            AgentHarness::Gemini,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "session/request_permission",
                "params": { "kind": "tool", "toolName": "write_file" }
            }),
        );
        assert_eq!(deny_write["result"]["outcome"]["optionId"], "reject_once");
        assert_eq!(
            deny_write["result"]["errorCode"],
            "readonly_harness_violation"
        );

        let deny_chain = handle_acp_request_permission(
            AgentRole::Tasker,
            AgentHarness::Grok,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "session/request_permission",
                "params": { "kind": "command", "command": "git status && rm -rf /" }
            }),
        );
        assert_eq!(deny_chain["result"]["outcome"]["optionId"], "reject_once");
        assert_eq!(
            deny_chain["result"]["errorCode"],
            "readonly_harness_violation"
        );

        let deny_unknown = handle_acp_request_permission(
            AgentRole::Planner,
            AgentHarness::Acp,
            &json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "session/request_permission",
                "params": { "kind": "arbitrary_escape" }
            }),
        );
        assert_eq!(deny_unknown["result"]["outcome"]["optionId"], "reject_once");
        assert_eq!(
            deny_unknown["result"]["errorCode"],
            "readonly_harness_violation"
        );
    }
}
