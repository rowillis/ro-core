//! `CON-03` zero-shell execution, `CON-04` pinned model/test/certify config validation,
//! endpoint probing, and ACP runner orchestration.
// governs: B-29645faa

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

use ro_core::adversarial::{
    parse_and_validate_adversarial_report, AdversarialBrief, AdversarialRole, ReportParseOutcome,
};
use ro_core::engine::RoEngine;
use ro_core::types::EvidenceVerdict;
use ro_exec::config_pin::ConfigKind;
use ro_exec::endpoint::{
    probe_loopback_http, ProbeConfig, ValidatedEndpointUrl, DEFAULT_MAX_PROBE_RESPONSE_BYTES,
    DEFAULT_PROBE_TIMEOUT_SECS,
};
use ro_exec::env::EnvAllowlist;
use ro_exec::error::ExecError;
use ro_exec::readonly::{HarnessKind, ReadOnlyGate, ReadOnlyRequest, ReadOnlyRole};
use ro_exec::runner::{
    check_run_brief_size, validate_no_shell_wrapper, ArgTemplate, BriefSizeStatus, CommandOutput,
    CommandSpec, ZeroShellRunner,
};
use ro_exec::scratch::ScratchDir;
use ro_exec::workspace_guard::WorkspaceSnapshot;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{CliError, CommandOutput as CliCommandOutput};

const MAX_ACP_STDIO_FRAMES: usize = 65_536;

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

/// Closed set of certification execution modes.
// governs: B-19179964
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CertifyMode {
    Command,
    Ladder,
}

impl CertifyMode {
    pub fn parse(raw: Option<&str>) -> Result<Self, CliError> {
        match raw {
            None | Some("command") => Ok(Self::Command),
            Some("ladder") => Ok(Self::Ladder),
            Some(other) => Err(CliError::invalid_argument(format!(
                "unrecognized certify mode {other:?}; expected one of: command, ladder"
            ))),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Command => "command",
            Self::Ladder => "ladder",
        }
    }
}

/// Pinned `.ro/tests.json` or `.ro/certification.json` execution config.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandConfigFile {
    #[serde(default)]
    pub schema_version: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub models_config: Option<String>,
    #[serde(default)]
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

/// Closed set of brief delivery transports supported for adversarial rungs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BriefTransport {
    Stdin,
    File,
    Env,
    Acp,
}

impl BriefTransport {
    pub fn parse(raw: Option<&str>, protocol: RungProtocol) -> Result<Self, CliError> {
        match (raw, protocol) {
            (None, RungProtocol::Exec) | (Some("stdin"), RungProtocol::Exec) => Ok(Self::Stdin),
            (None, RungProtocol::AcpV1) | (Some("acp"), RungProtocol::AcpV1) => Ok(Self::Acp),
            (Some("file"), RungProtocol::Exec) => Ok(Self::File),
            (Some("env"), RungProtocol::Exec) => Ok(Self::Env),
            (Some(t @ ("stdin" | "file" | "env")), RungProtocol::AcpV1)
            | (Some(t @ "acp"), RungProtocol::Exec) => Err(CliError::invalid_argument(format!(
                "brief_transport {t:?} is incompatible with protocol {}",
                protocol.as_str()
            ))),
            (Some(other), _) => Err(CliError::invalid_argument(format!(
                "unrecognized brief_transport {other:?}; expected one of: stdin, file, env, acp"
            ))),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stdin => "stdin",
            Self::File => "file",
            Self::Env => "env",
            Self::Acp => "acp",
        }
    }
}

/// Single rung entry inside a pinned `.ro/models.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelRungConfig {
    #[serde(default)]
    pub id: Option<String>,
    pub role: String,
    #[serde(default = "default_harness")]
    pub harness: String,
    #[serde(default)]
    pub protocol: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub reasoning: Option<String>,
    #[serde(default)]
    pub brief_transport: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub api_key_env: Option<String>,
    #[serde(default)]
    pub command: Vec<String>,
}

impl ModelRungConfig {
    pub fn display_label(&self, role_index: usize) -> String {
        let mut parts = vec![format!("{}#{}", self.harness, role_index)];
        if let Some(ref id) = self.id {
            if !id.trim().is_empty() {
                parts.push(id.trim().to_string());
            }
        }
        if let Some(ref model) = self.model {
            if !model.trim().is_empty() {
                parts.push(model.trim().to_string());
            }
        }
        if let Some(ref reasoning) = self.reasoning {
            if !reasoning.trim().is_empty() {
                parts.push(reasoning.trim().to_string());
            }
        }
        parts.join(":")
    }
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
    #[serde(default)]
    pub rotate: BTreeMap<String, Vec<usize>>,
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
    let spec = CommandSpec::new(&argv[0], argv[1..].to_vec()).with_cwd(workspace_root);
    run_zero_shell_spec(&spec, api_key_env, ro_vars)
}

fn run_zero_shell_spec(
    spec: &CommandSpec,
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
) -> Result<CommandOutput, CliError> {
    let scratch = ScratchDir::new("ro-exec-home")?;
    let mut env = EnvAllowlist::new(scratch.path());
    if let Some(key_env) = api_key_env {
        env = env.with_api_key_env(key_env);
    }
    for (k, v) in ro_vars {
        env = env.with_ro_var(*k, v.clone());
    }
    Ok(ZeroShellRunner::run(spec, &env)?)
}

/// Loads and verifies a pinned `CommandConfigFile` requiring a non-empty `command` array (`tests.json`).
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

/// Loads and verifies a pinned `.ro/certification.json`, validating its closed `CertifyMode`.
pub fn load_pinned_certification_config(
    engine: &RoEngine<'_>,
    rel_path: &str,
) -> Result<(CommandConfigFile, CertifyMode), CliError> {
    let verified = engine.config_verify(ConfigKind::Certification, rel_path)?;
    let cfg: CommandConfigFile = serde_json::from_value(verified.json).map_err(|e| {
        CliError::invalid_argument(format!(
            "pinned certification config at {rel_path} is malformed: {e}"
        ))
    })?;
    let mode = CertifyMode::parse(cfg.mode.as_deref())?;
    if mode == CertifyMode::Command && cfg.command.is_empty() {
        return Err(CliError::invalid_argument(format!(
            "pinned certification config at {rel_path} must declare a non-empty command array in command mode"
        )));
    }
    Ok((cfg, mode))
}

/// Loads, verifies SHA-256 pin, and validates all rungs, transports, rotations, and endpoints in `.ro/models.json`.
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
    validate_models_config_file(&cfg, rel_path)?;
    Ok((cfg, verified.sha256))
}

/// Validates rungs, closed roles/harnesses/protocols/transports, endpoints, and `rotate` indices.
// governs: B-19179964
pub fn validate_models_config_file(cfg: &ModelsConfigFile, rel_path: &str) -> Result<(), CliError> {
    let mut role_counts: BTreeMap<String, usize> = BTreeMap::new();
    for rung in &cfg.rungs {
        AgentRole::parse(&rung.role)?;
        AgentHarness::parse(&rung.harness)?;
        let protocol = RungProtocol::parse(rung.protocol.as_deref())?;
        BriefTransport::parse(rung.brief_transport.as_deref(), protocol)?;
        if let Some(ep) = &rung.endpoint {
            let parsed = ValidatedEndpointUrl::parse(ep)?;
            if rung.api_key_env.is_some() {
                // Config passed CON-04 pin verification above, so endpoint is approved.
                parsed.ensure_secret_transmission_allowed(true)?;
            }
        }
        *role_counts.entry(rung.role.clone()).or_insert(0) += 1;
    }

    for (role_key, indices) in &cfg.rotate {
        AgentRole::parse(role_key)?;
        if indices.is_empty() {
            return Err(CliError::invalid_argument(format!(
                "rotate[{role_key:?}] in {rel_path} must not be empty"
            )));
        }
        let count = role_counts.get(role_key).copied().unwrap_or(0);
        for &idx in indices {
            if idx >= count {
                return Err(CliError::invalid_argument(format!(
                    "rotate[{role_key:?}] index {idx} is out of bounds for {count} configured rung(s)"
                )));
            }
        }
    }

    Ok(())
}

/// Selects ordered rungs `(role_index, &ModelRungConfig)` for `role` and `round`.
/// Preserves `B-c9e94d51`: when `explicit_harness` is `Some`, strictly refuses mismatches with no fallback.
// governs: B-19179964
pub fn select_rotated_rungs<'a>(
    cfg: &'a ModelsConfigFile,
    role: AgentRole,
    round: u32,
    explicit_harness: Option<AgentHarness>,
) -> Result<Vec<(usize, &'a ModelRungConfig)>, CliError> {
    let role_rungs: Vec<(usize, &'a ModelRungConfig)> = cfg
        .rungs
        .iter()
        .filter(|r| r.role == role.as_str())
        .enumerate()
        .collect();

    if let Some(explicit) = explicit_harness {
        let filtered: Vec<(usize, &'a ModelRungConfig)> = role_rungs
            .into_iter()
            .filter(|(_, r)| r.harness == explicit.as_str())
            .collect();
        if filtered.is_empty() {
            return Err(CliError::invalid_argument(format!(
                "no rung found for role={} harness={} in pinned models config",
                role.as_str(),
                explicit.as_str()
            )));
        }
        return Ok(filtered);
    }

    if role_rungs.is_empty() {
        return Err(CliError::invalid_argument(format!(
            "no rung found for role={} in pinned models config",
            role.as_str()
        )));
    }

    let Some(rot) = cfg.rotate.get(role.as_str()) else {
        return Ok(role_rungs);
    };
    if rot.is_empty() {
        return Err(CliError::invalid_argument(format!(
            "rotate[{:?}] must not be empty",
            role.as_str()
        )));
    }
    for &idx in rot {
        if idx >= role_rungs.len() {
            return Err(CliError::invalid_argument(format!(
                "rotate[{:?}] index {} is out of bounds for {} rung(s)",
                role.as_str(),
                idx,
                role_rungs.len()
            )));
        }
    }
    let rot_pos = (round.saturating_sub(1) as usize) % rot.len();
    let start_idx = rot[rot_pos];

    let mut ordered = Vec::with_capacity(role_rungs.len());
    ordered.push(role_rungs[start_idx]);
    for (pos, entry) in role_rungs.into_iter().enumerate() {
        if pos != start_idx {
            ordered.push(entry);
        }
    }
    Ok(ordered)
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
                "text": acp_out["text"],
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
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::BrokenPipe
            | std::io::ErrorKind::ConnectionReset
            | std::io::ErrorKind::UnexpectedEof => CliError::invalid_argument(format!(
                "ACP agent closed stdin unexpectedly while writing frame: {e}"
            )),
            _ => CliError::invalid_argument(format!("write ACP stdio frame: {e}")),
        })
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
    run_acp_v1_stdio_with_partial(
        workspace_root,
        role,
        harness,
        argv,
        api_key_env,
        ro_vars,
        brief,
    )
    .0
}

fn run_acp_v1_stdio_with_partial(
    workspace_root: &Path,
    role: AgentRole,
    harness: AgentHarness,
    argv: &[String],
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
    brief: &str,
) -> (Result<Value, CliError>, String) {
    if argv.is_empty() {
        return (
            Err(CliError::invalid_argument(
                "ACP command argv must not be empty",
            )),
            String::new(),
        );
    }
    let spec = CommandSpec::new(&argv[0], argv[1..].to_vec()).with_cwd(workspace_root);
    if let Err(e) = validate_no_shell_wrapper(&spec) {
        return (Err(e.into()), String::new());
    }

    let scratch = match ScratchDir::new("ro-exec-home") {
        Ok(s) => s,
        Err(e) => return (Err(e.into()), String::new()),
    };
    let mut env = EnvAllowlist::new(scratch.path());
    if let Some(key_env) = api_key_env {
        env = env.with_api_key_env(key_env);
    }
    for (k, v) in ro_vars {
        env = env.with_ro_var(*k, v.clone());
    }
    let resolved_env = match env.resolve_from_process() {
        Ok(m) => m,
        Err(e) => return (Err(e.into()), String::new()),
    };

    let mut cmd = Command::new(&spec.executable);
    cmd.args(&spec.args)
        .env_clear()
        .envs(&resolved_env)
        .current_dir(workspace_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return (
                Err(CliError::Core(ro_core::error::CoreError::Exec(
                    ExecError::Io(e),
                ))),
                String::new(),
            )
        }
    };
    let mut stdin = match child.stdin.take() {
        Some(s) => s,
        None => {
            return (
                Err(CliError::invalid_argument("ACP child missing piped stdin")),
                String::new(),
            )
        }
    };
    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            return (
                Err(CliError::invalid_argument(
                    "ACP child missing piped stdout",
                )),
                String::new(),
            )
        }
    };
    let mut stderr_pipe = match child.stderr.take() {
        Some(s) => s,
        None => {
            return (
                Err(CliError::invalid_argument(
                    "ACP child missing piped stderr",
                )),
                String::new(),
            )
        }
    };
    let guard = ChildCleanupGuard::new(child);
    let mut reader = BufReader::new(stdout);
    let mut notifications = Vec::new();

    let session_res: Result<(String, Vec<Value>, Value), CliError> = (|| {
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
            CliError::invalid_argument(
                "ACP session/prompt exceeded maximum frame limit without completion",
            )
        })?;
        Ok((session_id, permission_decisions, prompt_result))
    })();

    let mut extracted_text = extract_acp_notifications_text(&notifications);
    drop(stdin);
    let mut stderr_buf = String::new();
    match session_res {
        Ok((session_id, permission_decisions, prompt_result)) => {
            let _ = stderr_pipe.read_to_string(&mut stderr_buf);
            let status = match guard.wait_cleanly() {
                Ok(s) => s,
                Err(e) => return (Err(e), extracted_text),
            };
            if extracted_text.is_empty() {
                if let Some(fallback) = prompt_result
                    .get("text")
                    .or_else(|| prompt_result.get("output"))
                    .and_then(Value::as_str)
                {
                    extracted_text = fallback.to_string();
                }
            }
            let payload = json!({
                "session_id": session_id,
                "permission_decisions": permission_decisions,
                "notifications": notifications,
                "prompt_result": prompt_result,
                "text": extracted_text,
                "exit_code": status.code(),
                "success": status.success(),
                "stderr": stderr_buf,
            });
            (Ok(payload), extracted_text)
        }
        Err(err) => {
            drop(guard);
            (Err(err), extracted_text)
        }
    }
}

/// Extracts concatenated assistant text from ACP v1 `session/update` notifications.
// governs: B-19179964
pub fn extract_acp_notifications_text(notifications: &[Value]) -> String {
    let mut out = String::new();
    for msg in notifications {
        if msg.get("method").and_then(Value::as_str) != Some("session/update") {
            continue;
        }
        let Some(params) = msg.get("params") else {
            continue;
        };
        let update = params.get("update").unwrap_or(params);
        let Some(kind) = update.get("sessionUpdate").and_then(Value::as_str) else {
            continue;
        };
        if !matches!(kind, "agent_message_chunk" | "agent_message") {
            continue;
        }
        if let Some(content) = update.get("content") {
            match content {
                Value::String(s) => out.push_str(s),
                Value::Object(obj) => {
                    if obj.get("type").and_then(Value::as_str) == Some("text") {
                        if let Some(t) = obj.get("text").and_then(Value::as_str) {
                            out.push_str(t);
                        }
                    }
                }
                Value::Array(parts) => {
                    for part in parts {
                        if part.get("type").and_then(Value::as_str) == Some("text") {
                            if let Some(t) = part.get("text").and_then(Value::as_str) {
                                out.push_str(t);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
    out
}

fn is_inside_git_work_tree(workspace_root: &Path) -> bool {
    if !workspace_root.exists() {
        return false;
    }
    let Ok(scratch) = ScratchDir::new("ro-git-worktree") else {
        return false;
    };
    let env = EnvAllowlist::new(scratch.path());
    let spec = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--is-inside-work-tree".to_string(),
        ],
    )
    .with_cwd(workspace_root);
    match ZeroShellRunner::run(&spec, &env) {
        Ok(out) if out.success => out.stdout.trim() == "true",
        _ => false,
    }
}

/// Resolves current `HEAD` commit via zero-shell git when inside a repository, or `None`.
pub fn detect_git_head_commit(workspace_root: &Path) -> Option<String> {
    if !is_inside_git_work_tree(workspace_root) {
        return None;
    }
    let scratch = ScratchDir::new("ro-git-head").ok()?;
    let env = EnvAllowlist::new(scratch.path());
    let spec = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--verify".to_string(),
            "HEAD".to_string(),
        ],
    )
    .with_cwd(workspace_root);
    let out = ZeroShellRunner::run(&spec, &env).ok()?;
    if out.success {
        let trimmed = out.stdout.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

/// Real git repository hygiene snapshot for test, review, certify, and preflight gates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHygiene {
    pub is_git_repo: bool,
    pub head_commit: Option<String>,
    pub dirty: bool,
}

/// Probes git cleanliness and `HEAD` SHA inside git repositories (including subdirectories
/// and worktrees), falling back cleanly (`is_git_repo: false, dirty: false`) for isolated
/// non-git workspaces.
pub fn detect_git_hygiene(workspace_root: &Path) -> GitHygiene {
    if !is_inside_git_work_tree(workspace_root) {
        return GitHygiene {
            is_git_repo: false,
            head_commit: None,
            dirty: false,
        };
    }
    let head_commit = detect_git_head_commit(workspace_root);
    let dirty = match ScratchDir::new("ro-git-status") {
        Ok(scratch) => {
            let env = EnvAllowlist::new(scratch.path());
            let spec = CommandSpec::new(
                "git",
                vec![
                    "--no-optional-locks".to_string(),
                    "status".to_string(),
                    "--porcelain=v1".to_string(),
                    "--untracked-files=all".to_string(),
                ],
            )
            .with_cwd(workspace_root);
            match ZeroShellRunner::run(&spec, &env) {
                Ok(out) if out.success => !out.stdout.trim().is_empty(),
                _ => true,
            }
        }
        Err(_) => true,
    };
    GitHygiene {
        is_git_repo: true,
        head_commit,
        dirty,
    }
}

fn run_zero_shell_with_brief(
    workspace_root: &Path,
    argv: &[String],
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
    transport: BriefTransport,
    brief_text: &str,
) -> Result<CommandOutput, CliError> {
    if argv.is_empty() {
        return Err(CliError::invalid_argument(
            "pinned rung has an empty command array",
        ));
    }
    let _brief_scratch: Option<ScratchDir>;
    let mut vars = ro_vars.to_vec();
    let spec = match transport {
        BriefTransport::Stdin => {
            _brief_scratch = None;
            CommandSpec::new(&argv[0], argv[1..].to_vec())
                .with_cwd(workspace_root)
                .with_stdin(brief_text)
        }
        BriefTransport::File | BriefTransport::Env => {
            let scratch = ScratchDir::new("ro-exec-brief")?;
            let brief_path = scratch.create_secret_file("brief-", brief_text.as_bytes())?;
            let brief_path_str = brief_path.to_string_lossy().into_owned();
            vars.push(("RO_BRIEF_FILE", brief_path_str.clone()));
            let built = if transport == BriefTransport::File {
                let template: Vec<ArgTemplate> = argv[1..]
                    .iter()
                    .map(|a| {
                        if a == "{brief_file}" {
                            ArgTemplate::Placeholder("brief_file".to_string())
                        } else {
                            ArgTemplate::Literal(a.clone())
                        }
                    })
                    .collect();
                let mut scalars = BTreeMap::new();
                scalars.insert("brief_file".to_string(), brief_path_str);
                let lists = BTreeMap::new();
                CommandSpec::from_template(&argv[0], &template, &scalars, &lists)?
                    .with_cwd(workspace_root)
            } else {
                CommandSpec::new(&argv[0], argv[1..].to_vec()).with_cwd(workspace_root)
            };
            _brief_scratch = Some(scratch);
            built
        }
        BriefTransport::Acp => {
            return Err(CliError::invalid_argument(
                "acp brief_transport requires acp-v1 protocol",
            ));
        }
    };
    run_zero_shell_spec(&spec, api_key_env, &vars)
}

/// Parameters for executing a native rotated adversarial ladder (`ro review run` or `ro certify run`).
pub struct AdversarialRunParams<'a> {
    pub role: AdversarialRole,
    pub goal_id: &'a str,
    pub explicit_harness: Option<AgentHarness>,
    pub models_config_path: &'a str,
    pub commit_sha: Option<String>,
    pub dirty: bool,
}

fn adversarial_to_agent_role(role: AdversarialRole) -> AgentRole {
    match role {
        AdversarialRole::Advisor => AgentRole::Advisor,
        AdversarialRole::Certifier => AgentRole::Certifier,
    }
}

/// Executes a native rotated read-only adversarial ladder across pinned rungs, enforcing
/// pre/post `WorkspaceSnapshot` integrity, unreachable-only fall-through (no verdict shopping),
/// strict `ro-adversarial/1` validation, and canonical `.ro/` persistence.
// governs: B-19179964
pub fn execute_adversarial_ladder(
    engine: &RoEngine<'_>,
    params: &AdversarialRunParams<'_>,
) -> Result<CliCommandOutput, CliError> {
    let head_commit = params
        .commit_sha
        .clone()
        .or_else(|| detect_git_head_commit(engine.workspace_root()));

    let brief: AdversarialBrief =
        engine.assemble_adversarial_brief(params.goal_id, params.role, head_commit.clone())?;
    let (models_cfg, models_sha) =
        load_and_validate_models_config(engine, params.models_config_path)?;
    let agent_role = adversarial_to_agent_role(params.role);
    let ordered_rungs =
        select_rotated_rungs(&models_cfg, agent_role, brief.round, params.explicit_harness)?;

    let mut tried_rungs = Vec::new();
    for (role_idx, rung) in ordered_rungs {
        let rung_harness = AgentHarness::parse(&rung.harness)?;
        let protocol = RungProtocol::parse(rung.protocol.as_deref())?;
        let transport = BriefTransport::parse(rung.brief_transport.as_deref(), protocol)?;
        let rung_label = rung.display_label(role_idx);
        if rung.command.is_empty() {
            return Err(CliError::invalid_argument(format!(
                "pinned rung {rung_label} in {} has an empty command array",
                params.models_config_path
            )));
        }

        let ro_vars = vec![
            ("RO_ACP_PROTOCOL", "1".to_string()),
            ("RO_ROLE", params.role.as_str().to_string()),
            ("RO_HARNESS", rung_harness.as_str().to_string()),
            ("RO_GOAL_ID", params.goal_id.to_string()),
            ("RO_ROUND", brief.round.to_string()),
            ("RO_REQUEST_ID", brief.request_id.clone()),
        ];

        let pre_snapshot = WorkspaceSnapshot::capture(engine.workspace_root())?;
        enum RungRawResult {
            ExecOk(CommandOutput),
            AcpOk(Value),
            Unreachable(String),
            PartialOrFatal {
                err: CliError,
                partial_text: String,
                allow_unreachable: bool,
            },
        }

        let raw_res = match protocol {
            RungProtocol::Exec => match run_zero_shell_with_brief(
                engine.workspace_root(),
                &rung.command,
                rung.api_key_env.as_deref(),
                &ro_vars,
                transport,
                &brief.text,
            ) {
                Ok(out) => RungRawResult::ExecOk(out),
                Err(CliError::Exec(ExecError::Io(e))) => {
                    RungRawResult::Unreachable(format!("spawn/io failure: {e}"))
                }
                Err(e) => RungRawResult::PartialOrFatal {
                    err: e,
                    partial_text: String::new(),
                    allow_unreachable: false,
                },
            },
            RungProtocol::AcpV1 => {
                let (acp_res, partial_text) = run_acp_v1_stdio_with_partial(
                    engine.workspace_root(),
                    agent_role,
                    rung_harness,
                    &rung.command,
                    rung.api_key_env.as_deref(),
                    &ro_vars,
                    &brief.text,
                );
                match acp_res {
                    Ok(val) => RungRawResult::AcpOk(val),
                    Err(CliError::Core(ro_core::error::CoreError::Exec(ExecError::Io(e)))) => {
                        RungRawResult::Unreachable(format!("acp spawn/io failure: {e}"))
                    }
                    Err(e) => {
                        let is_eof = matches!(
                            &e,
                            CliError::InvalidArgument(msg)
                                if msg.contains("closed stdout unexpectedly")
                                    || msg.contains("closed stdin unexpectedly")
                        );
                        RungRawResult::PartialOrFatal {
                            err: e,
                            partial_text,
                            allow_unreachable: is_eof,
                        }
                    }
                }
            }
        };

        // FIND-0003: Always inspect workspace integrity unconditionally after every rung
        // invocation (even on errors) before inspecting output or propagating errors.
        let post_snapshot = WorkspaceSnapshot::capture(engine.workspace_root())?;
        pre_snapshot.verify_unchanged(&post_snapshot)?;

        let (success, exit_code, raw_text, stderr) = match raw_res {
            RungRawResult::Unreachable(reason) => {
                tried_rungs.push(json!({
                    "rung": rung_label,
                    "role_index": role_idx,
                    "status": "unreachable",
                    "reason": reason,
                }));
                continue;
            }
            RungRawResult::PartialOrFatal {
                err,
                partial_text,
                allow_unreachable,
            } => {
                // FIND-0004: If an ACP rung emitted RO_REPORT_BEGIN before EOF/error,
                // validate and fail closed without falling through to later rungs.
                if !partial_text.is_empty()
                    && !matches!(
                        parse_and_validate_adversarial_report(&partial_text, &brief),
                        ReportParseOutcome::NoAttemptedFrame
                    )
                {
                    (false, None, partial_text, err.message())
                } else if allow_unreachable {
                    tried_rungs.push(json!({
                        "rung": rung_label,
                        "role_index": role_idx,
                        "status": "unreachable",
                        "reason": err.message(),
                    }));
                    continue;
                } else {
                    return Err(err);
                }
            }
            RungRawResult::ExecOk(out) => (out.success, out.exit_code, out.stdout, out.stderr),
            RungRawResult::AcpOk(val) => {
                let ok = val.get("success").and_then(Value::as_bool).unwrap_or(false);
                let code = val.get("exit_code").and_then(Value::as_i64).map(|c| c as i32);
                let text = val
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let err = val
                    .get("stderr")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                (ok, code, text, err)
            }
        };

        match parse_and_validate_adversarial_report(&raw_text, &brief) {
            ReportParseOutcome::NoAttemptedFrame => {
                if !success {
                    tried_rungs.push(json!({
                        "rung": rung_label,
                        "role_index": role_idx,
                        "status": "unreachable",
                        "exit_code": exit_code,
                        "stderr": stderr.trim(),
                    }));
                    continue;
                }
                let code = match params.role {
                    AdversarialRole::Certifier => "certification_report_incomplete",
                    AdversarialRole::Advisor => "review_report_incomplete",
                };
                tried_rungs.push(json!({
                    "rung": rung_label,
                    "role_index": role_idx,
                    "status": "incomplete",
                    "exit_code": exit_code,
                }));
                return Err(CliError::coded(
                    code,
                    format!(
                        "rung {rung_label} exited 0 with no RO_REPORT_BEGIN..RO_REPORT_END report frame (fall-through forbidden)"
                    ),
                    Some(json!({ "rung": rung_label, "tried_rungs": tried_rungs })),
                ));
            }
            ReportParseOutcome::Invalid {
                diagnostics,
                transcript_sha256,
            } => {
                let code = match params.role {
                    AdversarialRole::Certifier => "certification_report_invalid",
                    AdversarialRole::Advisor => "review_report_invalid",
                };
                tried_rungs.push(json!({
                    "rung": rung_label,
                    "role_index": role_idx,
                    "status": "invalid",
                    "exit_code": exit_code,
                }));
                return Err(CliError::coded(
                    code,
                    format!(
                        "rung {rung_label} returned an invalid ro-adversarial/1 report ({} diagnostic(s); fall-through forbidden)",
                        diagnostics.len()
                    ),
                    Some(json!({
                        "rung": rung_label,
                        "diagnostics": diagnostics,
                        "transcript_sha256": transcript_sha256,
                        "tried_rungs": tried_rungs,
                    })),
                ));
            }
            ReportParseOutcome::Valid(validated) => {
                tried_rungs.push(json!({
                    "rung": rung_label,
                    "role_index": role_idx,
                    "status": "answered",
                    "exit_code": exit_code,
                    "effective_verdict": validated.effective_verdict,
                }));
                let recorded = engine.record_adversarial_result(
                    params.goal_id,
                    &brief,
                    &validated,
                    &rung_label,
                    params.dirty,
                    head_commit.clone(),
                )?;
                let command_name = match params.role {
                    AdversarialRole::Certifier => "certify.run",
                    AdversarialRole::Advisor => "review.run",
                };
                let passed = recorded.effective_verdict == EvidenceVerdict::Pass;
                let human = format!(
                    "{} round={} for {} rung={} verdict={:?} findings={} notes={}",
                    params.role.as_str(),
                    recorded.round,
                    params.goal_id,
                    rung_label,
                    recorded.effective_verdict,
                    recorded.finding_ids.len(),
                    recorded.notes.len()
                );
                let payload = json!({
                    "command": command_name,
                    "mode": "ladder",
                    "role": params.role.as_str(),
                    "goal_id": params.goal_id,
                    "round": recorded.round,
                    "request_id": brief.request_id,
                    "brief_sha256": brief.brief_sha256,
                    "transcript_sha256": validated.transcript_sha256,
                    "models_config": params.models_config_path,
                    "models_sha256": models_sha,
                    "answering_rung": rung_label,
                    "tried_rungs": tried_rungs,
                    "effective_verdict": recorded.effective_verdict,
                    "proposed_verdict": validated.report.proposed_verdict,
                    "blocking_count": validated.blocking_count,
                    "minor_count": validated.minor_count,
                    "note_count": validated.note_count,
                    "finding_ids": recorded.finding_ids,
                    "notes": recorded.notes,
                    "certification": recorded.certification,
                    "evidence": recorded.evidence,
                });
                return if passed {
                    Ok(CliCommandOutput::new(human, payload))
                } else {
                    Ok(CliCommandOutput::with_failure(human, payload, 1))
                };
            }
        }
    }

    let unreachable_code = match params.role {
        AdversarialRole::Certifier => "certifier_unreachable",
        AdversarialRole::Advisor => "advisor_unreachable",
    };
    Err(CliError::coded(
        unreachable_code,
        format!(
            "all {} configured {} rung(s) were unreachable without producing a report frame",
            tried_rungs.len(),
            params.role.as_str()
        ),
        Some(json!({ "tried_rungs": tried_rungs })),
    ))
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

    // verifies: B-19179964
    #[test]
    fn certify_mode_and_brief_transport_refuse_unrecognized_and_incompatible() {
        assert_eq!(CertifyMode::parse(None).unwrap(), CertifyMode::Command);
        assert_eq!(
            CertifyMode::parse(Some("ladder")).unwrap(),
            CertifyMode::Ladder
        );
        assert_eq!(
            CertifyMode::parse(Some("auto")).unwrap_err().code_str(),
            "invalid_argument"
        );

        assert_eq!(
            BriefTransport::parse(None, RungProtocol::Exec).unwrap(),
            BriefTransport::Stdin
        );
        assert_eq!(
            BriefTransport::parse(None, RungProtocol::AcpV1).unwrap(),
            BriefTransport::Acp
        );
        assert_eq!(
            BriefTransport::parse(Some("file"), RungProtocol::Exec).unwrap(),
            BriefTransport::File
        );
        assert_eq!(
            BriefTransport::parse(Some("env"), RungProtocol::Exec).unwrap(),
            BriefTransport::Env
        );
        assert_eq!(
            BriefTransport::parse(Some("stdin"), RungProtocol::AcpV1)
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
        assert_eq!(
            BriefTransport::parse(Some("acp"), RungProtocol::Exec)
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
        assert_eq!(
            BriefTransport::parse(Some("carrier-pigeon"), RungProtocol::Exec)
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
    }

    #[test]
    fn select_rotated_rungs_rotates_by_round_and_preserves_explicit_harness() {
        let cfg = ModelsConfigFile {
            schema_version: Some("1.0".to_string()),
            rungs: vec![
                ModelRungConfig {
                    id: Some("r0".to_string()),
                    role: "certifier".to_string(),
                    harness: "codex".to_string(),
                    protocol: Some("exec".to_string()),
                    model: None,
                    reasoning: None,
                    brief_transport: None,
                    endpoint: None,
                    api_key_env: None,
                    command: vec!["a".to_string()],
                },
                ModelRungConfig {
                    id: Some("r1".to_string()),
                    role: "certifier".to_string(),
                    harness: "claude".to_string(),
                    protocol: Some("exec".to_string()),
                    model: None,
                    reasoning: None,
                    brief_transport: None,
                    endpoint: None,
                    api_key_env: None,
                    command: vec!["b".to_string()],
                },
                ModelRungConfig {
                    id: Some("r2".to_string()),
                    role: "certifier".to_string(),
                    harness: "grok".to_string(),
                    protocol: Some("acp-v1".to_string()),
                    model: None,
                    reasoning: None,
                    brief_transport: None,
                    endpoint: None,
                    api_key_env: None,
                    command: vec!["c".to_string()],
                },
            ],
            rotate: BTreeMap::from([("certifier".to_string(), vec![0, 1])]),
        };

        let r1: Vec<usize> = select_rotated_rungs(&cfg, AgentRole::Certifier, 1, None)
            .unwrap()
            .into_iter()
            .map(|(i, _)| i)
            .collect();
        assert_eq!(r1, vec![0, 1, 2]);

        let r2: Vec<usize> = select_rotated_rungs(&cfg, AgentRole::Certifier, 2, None)
            .unwrap()
            .into_iter()
            .map(|(i, _)| i)
            .collect();
        assert_eq!(r2, vec![1, 0, 2]);

        let r3: Vec<usize> = select_rotated_rungs(&cfg, AgentRole::Certifier, 3, None)
            .unwrap()
            .into_iter()
            .map(|(i, _)| i)
            .collect();
        assert_eq!(r3, vec![0, 1, 2]);

        // Explicit --harness filters strictly without fallback
        let only_claude =
            select_rotated_rungs(&cfg, AgentRole::Certifier, 1, Some(AgentHarness::Claude))
                .unwrap();
        assert_eq!(only_claude.len(), 1);
        assert_eq!(only_claude[0].1.id.as_deref(), Some("r1"));
        assert_eq!(
            select_rotated_rungs(&cfg, AgentRole::Certifier, 1, Some(AgentHarness::Gemini))
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
    }

    // verifies: B-19179964
    #[test]
    fn models_rotate_validation_and_selection_reject_invalid_forms() {
        let base_rung = ModelRungConfig {
            id: Some("r0".to_string()),
            role: "certifier".to_string(),
            harness: "codex".to_string(),
            protocol: Some("exec".to_string()),
            model: None,
            reasoning: None,
            brief_transport: None,
            endpoint: None,
            api_key_env: None,
            command: vec!["a".to_string()],
        };

        let empty_rot_cfg = ModelsConfigFile {
            schema_version: Some("1.0".to_string()),
            rungs: vec![base_rung.clone()],
            rotate: BTreeMap::from([("certifier".to_string(), vec![])]),
        };
        assert_eq!(
            validate_models_config_file(&empty_rot_cfg, ".ro/models.json")
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
        assert_eq!(
            select_rotated_rungs(&empty_rot_cfg, AgentRole::Certifier, 1, None)
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        let oob_rot_cfg = ModelsConfigFile {
            schema_version: Some("1.0".to_string()),
            rungs: vec![base_rung.clone()],
            rotate: BTreeMap::from([("certifier".to_string(), vec![0, 99])]),
        };
        assert_eq!(
            validate_models_config_file(&oob_rot_cfg, ".ro/models.json")
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
        assert_eq!(
            select_rotated_rungs(&oob_rot_cfg, AgentRole::Certifier, 1, None)
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        let bogus_role_cfg = ModelsConfigFile {
            schema_version: Some("1.0".to_string()),
            rungs: vec![base_rung],
            rotate: BTreeMap::from([("bogus".to_string(), vec![0])]),
        };
        assert_eq!(
            validate_models_config_file(&bogus_role_cfg, ".ro/models.json")
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
    }

    #[test]
    fn extract_acp_notifications_text_handles_chunk_shapes() {
        let notifs = vec![
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "type": "text", "text": "RO_REPORT_BEGIN\n" }
                    }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "update": {
                        "sessionUpdate": "tool_call",
                        "content": "ignored"
                    }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": [
                            { "type": "text", "text": "{\"protocol\":\"ro-adversarial/1\"}\n" },
                            { "type": "image", "data": "..." }
                        ]
                    }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": "RO_REPORT_END\n"
                }
            }),
        ];
        assert_eq!(
            extract_acp_notifications_text(&notifs),
            "RO_REPORT_BEGIN\n{\"protocol\":\"ro-adversarial/1\"}\nRO_REPORT_END\n"
        );
    }
}
