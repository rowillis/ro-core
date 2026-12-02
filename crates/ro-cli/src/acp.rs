//! `CON-03` zero-shell execution, `CON-04` pinned model/test/certify config validation,
//! endpoint probing, and ACP runner orchestration.

use std::path::Path;
use std::time::Duration;

use ro_core::engine::RoEngine;
use ro_exec::config_pin::ConfigKind;
use ro_exec::endpoint::{
    probe_loopback_http, ProbeConfig, ValidatedEndpointUrl, DEFAULT_MAX_PROBE_RESPONSE_BYTES,
    DEFAULT_PROBE_TIMEOUT_SECS,
};
use ro_exec::env::EnvAllowlist;
use ro_exec::readonly::{HarnessKind, ReadOnlyGate, ReadOnlyRequest, ReadOnlyRole};
use ro_exec::runner::{
    check_run_brief_size, BriefSizeStatus, CommandOutput, CommandSpec, ZeroShellRunner,
};
use ro_exec::scratch::ScratchDir;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::CliError;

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

/// Single rung entry inside a pinned `.ro/models.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelRungConfig {
    pub role: String,
    #[serde(default = "default_harness")]
    pub harness: String,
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
    pub harness: AgentHarness,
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

    // Unified read-only gate check if requested for a read-only role.
    if let Some(ro_role) = params.role.readonly_role() {
        let ro_harness = params.harness.readonly_harness();
        if let Some(tool) = params.check_readonly_tool {
            ReadOnlyGate::authorize(
                ro_harness,
                ro_role,
                &ReadOnlyRequest::Tool {
                    name: tool.to_string(),
                },
            )?;
        }
        if let Some(cmd) = params.check_readonly_cmd {
            ReadOnlyGate::authorize(
                ro_harness,
                ro_role,
                &ReadOnlyRequest::Command {
                    raw: cmd.to_string(),
                },
            )?;
        }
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
    let rung = models_cfg
        .rungs
        .iter()
        .find(|r| r.role == params.role.as_str() && r.harness == params.harness.as_str())
        .or_else(|| models_cfg.rungs.iter().find(|r| r.role == params.role.as_str()))
        .ok_or_else(|| {
            CliError::invalid_argument(format!(
                "no rung found for role={} harness={} in pinned models config {}",
                params.role.as_str(),
                params.harness.as_str(),
                cfg_path
            ))
        })?;

    let resolved_argv = rung.command.clone();
    let resolved_api_key_env = rung.api_key_env.clone();

    if resolved_argv.is_empty() {
        return Err(CliError::invalid_argument(format!(
            "pinned rung for role={} harness={} in {} has an empty command",
            params.role.as_str(),
            params.harness.as_str(),
            cfg_path
        )));
    }

    if params.dry_run {
        return Ok(json!({
            "role": params.role.as_str(),
            "harness": params.harness.as_str(),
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
        ("RO_HARNESS", params.harness.as_str().to_string()),
    ];
    if let Some(g) = params.goal_id {
        ro_vars.push(("RO_GOAL_ID", g.to_string()));
    }
    if let Some(w) = params.work_id {
        ro_vars.push(("RO_WORK_ID", w.to_string()));
    }

    let out = run_zero_shell(
        engine.workspace_root(),
        &resolved_argv,
        resolved_api_key_env.as_deref(),
        &ro_vars,
    )?;

    Ok(json!({
        "role": params.role.as_str(),
        "harness": params.harness.as_str(),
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
    }
}
