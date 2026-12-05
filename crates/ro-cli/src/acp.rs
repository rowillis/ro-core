//! `CON-03` zero-shell execution, `CON-04` pinned model/test/certify config validation,
//! endpoint probing, and ACP runner orchestration.
// governs: B-29645faa, B-c85c32f6, B-74ab0d91, B-65bcbba4, B-a5ec6a00

use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

use ro_core::adversarial::{
    parse_and_validate_adversarial_report, AdversarialBrief, AdversarialRole, ReportParseOutcome,
};
pub use ro_core::detect_git_head_sha as detect_git_head_commit;
use ro_core::engine::slice4::parse_tests_config_value;
use ro_core::engine::RoEngine;
use ro_core::is_inside_git_work_tree;
use ro_core::migrate::{
    substitute_tokens_one_pass, validate_model_name, validate_models_providers_map,
    validate_provider_protocol_compat, validate_provider_role_placement, ValidatedAcpProviderDesc,
    ValidatedProviderDesc,
};
use ro_core::types::{EvidenceVerdict, TestsConfigFile};
use ro_authority::verifier::ApprovalSubmission;
use ro_exec::config_pin::{ConfigKind, ConfigPinRecord};
use suite_contracts::approval::ApprovalReceipt;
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
const MAX_ACP_STDERR_BYTES: usize = 2 * 1024 * 1024;
const MAX_ACP_ERR_STDERR_SNIPPET_CHARS: usize = 512;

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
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
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub providers: BTreeMap<String, Value>,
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

/// Loads, verifies SHA-256 pin, and parses `.ro/tests.json` accepting BOTH the closed multi-suite
/// schema and the backwards-compatible single-command schema.
pub fn load_pinned_tests_config(
    engine: &RoEngine<'_>,
    rel_path: &str,
) -> Result<(TestsConfigFile, String), CliError> {
    let verified = engine.config_verify(ConfigKind::Tests, rel_path)?;
    let cfg = parse_tests_config_value(&verified.json, rel_path)?;
    Ok((cfg, verified.sha256))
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

/// Validates rungs, closed roles/harnesses/protocols/transports, custom providers, endpoints, and `rotate` indices.
// governs: B-19179964, B-74ab0d91
pub fn validate_models_config_file(cfg: &ModelsConfigFile, rel_path: &str) -> Result<(), CliError> {
    let providers_map = validate_models_providers_map(&cfg.providers, rel_path)
        .map_err(|e| CliError::invalid_argument(e.to_string()))?;
    let mut role_counts: BTreeMap<String, usize> = BTreeMap::new();
    for rung in &cfg.rungs {
        AgentRole::parse(&rung.role)?;
        AgentHarness::parse(&rung.harness)?;
        let protocol = RungProtocol::parse(rung.protocol.as_deref())?;
        BriefTransport::parse(rung.brief_transport.as_deref(), protocol)?;
        if let Some(ref model_str) = rung.model {
            validate_model_name(model_str, rel_path)
                .map_err(|e| CliError::invalid_argument(e.to_string()))?;
        }
        if let Some(ref p_name) = rung.provider {
            let desc = providers_map.get(p_name).ok_or_else(|| {
                CliError::invalid_argument(format!(
                    "rung for role={} in {rel_path} references undeclared provider {p_name:?}",
                    rung.role
                ))
            })?;
            validate_provider_role_placement(&rung.role, p_name, desc, rel_path)
                .map_err(|e| CliError::invalid_argument(e.to_string()))?;
            validate_provider_protocol_compat(protocol.as_str(), p_name, desc, rel_path)
                .map_err(|e| CliError::invalid_argument(e.to_string()))?;
        }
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

/// Selects ordered rungs `(role_index, &ModelRungConfig)` for `role` and 0-based `step`
/// wrapped modulo the role's `rotate[role]` length (or the role's ladder length when `rotate`
/// omits `role`). Preserves `B-c9e94d51`: when `explicit_harness` is `Some`, strictly refuses
/// mismatches with no fallback.
// governs: B-19179964
pub fn select_rotated_rungs_for_step<'a>(
    cfg: &'a ModelsConfigFile,
    role: AgentRole,
    step: usize,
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
        let start = step % filtered.len();
        let mut ordered = Vec::with_capacity(filtered.len());
        for offset in 0..filtered.len() {
            ordered.push(filtered[(start + offset) % filtered.len()]);
        }
        return Ok(ordered);
    }

    if role_rungs.is_empty() {
        return Err(CliError::invalid_argument(format!(
            "no rung found for role={} in pinned models config",
            role.as_str()
        )));
    }

    let start_idx = if let Some(rot) = cfg.rotate.get(role.as_str()) {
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
        rot[step % rot.len()]
    } else {
        step % role_rungs.len()
    };

    let mut ordered = Vec::with_capacity(role_rungs.len());
    for offset in 0..role_rungs.len() {
        ordered.push(role_rungs[(start_idx + offset) % role_rungs.len()]);
    }
    Ok(ordered)
}

/// Updates a single rung selected by 0-based `rung_index` across `role`'s filtered rungs in
/// `.ro/models.json`, validates all invariants, writes `.ro/models.json` atomically, and
/// updates its `CON-04` pin under live `CON-01` proof without altering other roles or rungs.
#[allow(clippy::too_many_arguments)]
pub fn models_set_rung(
    engine: &RoEngine<'_>,
    cfg_path: &str,
    raw_role: &str,
    rung_index: usize,
    provider: &str,
    model: &str,
    raw_protocol: Option<&str>,
    raw_reasoning: Option<&str>,
    actor: &str,
    home_dir: &Path,
    explicit_approver: Option<&str>,
    approval: ApprovalSubmission,
) -> Result<(ModelRungConfig, ConfigPinRecord, ApprovalReceipt), CliError> {
    let role = AgentRole::parse(raw_role)?;
    let trimmed_model = model.trim();
    if trimmed_model.is_empty() {
        return Err(CliError::invalid_argument("--model must not be empty"));
    }
    validate_model_name(trimmed_model, cfg_path)
        .map_err(|e| CliError::invalid_argument(e.to_string()))?;

    let parsed_protocol = match raw_protocol {
        Some(p) => Some(RungProtocol::parse(Some(p))?),
        None => None,
    };
    let trimmed_reasoning = match raw_reasoning {
        Some(r) => {
            let t = r.trim();
            if t.is_empty() {
                return Err(CliError::invalid_argument("--reasoning must not be empty"));
            }
            Some(t.to_string())
        }
        None => None,
    };

    let trimmed_provider = provider.trim();
    if trimmed_provider.is_empty() {
        return Err(CliError::invalid_argument("--provider must not be empty"));
    }

    let (mut cfg, _old_sha) = load_and_validate_models_config(engine, cfg_path)?;
    let matching_indices: Vec<usize> = cfg
        .rungs
        .iter()
        .enumerate()
        .filter(|(_, r)| r.role == role.as_str())
        .map(|(i, _)| i)
        .collect();

    if rung_index >= matching_indices.len() {
        return Err(CliError::invalid_argument(format!(
            "--rung {rung_index} is out of range for role {} ({} rung(s) configured)",
            role.as_str(),
            matching_indices.len()
        )));
    }

    let global_idx = matching_indices[rung_index];
    let is_builtin_harness = matches!(
        trimmed_provider,
        "claude" | "codex" | "gemini" | "grok" | "acp"
    );
    if !is_builtin_harness && !cfg.providers.contains_key(trimmed_provider) {
        return Err(CliError::invalid_argument(format!(
            "undeclared provider {trimmed_provider:?} in {cfg_path}; expected built-in harness (claude|codex|gemini|grok|acp) or a declared key in `providers`"
        )));
    }

    {
        let target = &mut cfg.rungs[global_idx];
        if is_builtin_harness {
            target.harness = trimmed_provider.to_string();
            target.provider = None;
        } else {
            target.provider = Some(trimmed_provider.to_string());
        }
        target.model = Some(trimmed_model.to_string());
        if let Some(proto) = parsed_protocol {
            target.protocol = Some(proto.as_str().to_string());
            if BriefTransport::parse(target.brief_transport.as_deref(), proto).is_err() {
                target.brief_transport = None;
            }
        }
        if let Some(ref r) = trimmed_reasoning {
            target.reasoning = Some(r.clone());
        }
    }

    // Fail closed before verifying CON-01 proof or writing if provider placement/protocol is invalid.
    validate_models_config_file(&cfg, cfg_path)?;

    let mut new_bytes = serde_json::to_vec_pretty(&cfg).map_err(|e| {
        CliError::invalid_argument(format!("failed to serialize updated models config: {e}"))
    })?;
    new_bytes.push(b'\n');

    let payload = format!(
        "{rung_index}:{trimmed_provider}:{trimmed_model}:{}:{}",
        parsed_protocol.map(|p| p.as_str()).unwrap_or(""),
        trimmed_reasoning.as_deref().unwrap_or("")
    );
    let summary = format!(
        "Set model rung {}[{}] -> provider={} model={}",
        role.as_str(),
        rung_index,
        trimmed_provider,
        trimmed_model
    );
    let (pin, receipt) = engine.write_and_pin_config(
        ConfigKind::Models,
        cfg_path,
        &new_bytes,
        "models.set",
        role.as_str(),
        &payload,
        &summary,
        actor,
        home_dir,
        explicit_approver,
        approval,
    )?;

    Ok((cfg.rungs[global_idx].clone(), pin, receipt))
}

/// Parameters for executing an ACP/agent rung via `ro run`.
pub struct AcpRunParams<'a> {
    pub role: AgentRole,
    pub harness: Option<AgentHarness>,
    pub step: usize,
    pub plan_id: Option<&'a str>,
    pub head_rev: Option<&'a str>,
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
/// trust, `6 KiB` soft / `64 KiB` hard brief caps, rotated ladder selection (`--step`),
/// `--plan` role confinement (`advisor|planner`), detached `--head` checkout, and unconditional
/// `WorkspaceSnapshot` write confinement for all read-only roles (`readonly_harness_violation`).
pub fn execute_acp_run(
    engine: &RoEngine<'_>,
    params: &AcpRunParams<'_>,
) -> Result<Value, CliError> {
    if let Some(pid) = params.plan_id {
        if !matches!(params.role, AgentRole::Advisor | AgentRole::Planner) {
            return Err(CliError::invalid_argument(format!(
                "--plan is allowed only for advisor or planner roles (got role={})",
                params.role.as_str()
            )));
        }
        let _ = engine.plan_show(pid)?;
    }
    if let Some(rev) = params.head_rev {
        let trimmed = rev.trim();
        if trimmed.is_empty() || trimmed.starts_with('-') {
            return Err(CliError::invalid_argument(format!(
                "invalid --head revision {rev:?}"
            )));
        }
    }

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
    let ordered_rungs =
        select_rotated_rungs_for_step(&models_cfg, params.role, params.step, params.harness)?;

    if params.dry_run {
        let (role_idx, rung) = ordered_rungs[0];
        let resolved_harness = AgentHarness::parse(&rung.harness)?;
        if params.harness.is_none() {
            check_readonly_gate(
                params.role,
                resolved_harness,
                params.check_readonly_tool,
                params.check_readonly_cmd,
            )?;
        }
        let protocol = RungProtocol::parse(rung.protocol.as_deref())?;
        let (_api_key_env, resolved_argv, _acp_desc) = resolve_rung_runtime_context(
            &models_cfg,
            rung,
            protocol,
            engine.workspace_root(),
            params.brief,
            cfg_path,
        )?;
        if resolved_argv.is_empty() {
            return Err(CliError::invalid_argument(format!(
                "pinned rung for role={} harness={} in {} has an empty command",
                params.role.as_str(),
                resolved_harness.as_str(),
                cfg_path
            )));
        }
        return Ok(json!({
            "role": params.role.as_str(),
            "harness": resolved_harness.as_str(),
            "protocol": protocol.as_str(),
            "step": params.step,
            "rung_index": role_idx,
            "rung": rung.display_label(role_idx),
            "goal_id": params.goal_id,
            "work_id": params.work_id,
            "plan_id": params.plan_id,
            "head": params.head_rev,
            "brief_status": brief_status_str,
            "brief_bytes": brief_bytes,
            "dry_run": true,
            "command": resolved_argv,
        }));
    }

    let run_in_workspace = |target_ws: &Path, resolved_head: Option<&str>| -> Result<Value, CliError> {
        let is_readonly = params.role.readonly_role().is_some();
        let mut tried_rungs = Vec::new();
        let mut last_spawn_err: Option<CliError> = None;

        for (role_idx, rung) in &ordered_rungs {
            let resolved_harness = AgentHarness::parse(&rung.harness)?;
            if params.harness.is_none() {
                check_readonly_gate(
                    params.role,
                    resolved_harness,
                    params.check_readonly_tool,
                    params.check_readonly_cmd,
                )?;
            }

            let protocol = RungProtocol::parse(rung.protocol.as_deref())?;
            let (resolved_api_key_env, resolved_argv, acp_provider_desc) =
                resolve_rung_runtime_context(
                    &models_cfg,
                    rung,
                    protocol,
                    target_ws,
                    params.brief,
                    cfg_path,
                )?;

            if resolved_argv.is_empty() {
                return Err(CliError::invalid_argument(format!(
                    "pinned rung for role={} harness={} in {} has an empty command",
                    params.role.as_str(),
                    resolved_harness.as_str(),
                    cfg_path
                )));
            }

            let mut ro_vars = vec![
                ("RO_ACP_PROTOCOL", "1".to_string()),
                ("RO_ROLE", params.role.as_str().to_string()),
                ("RO_HARNESS", resolved_harness.as_str().to_string()),
                ("RO_RUN_STEP", params.step.to_string()),
            ];
            if let Some(g) = params.goal_id {
                ro_vars.push(("RO_GOAL_ID", g.to_string()));
            }
            if let Some(w) = params.work_id {
                ro_vars.push(("RO_WORK_ID", w.to_string()));
            }
            if let Some(p) = params.plan_id {
                ro_vars.push(("RO_PLAN_ID", p.to_string()));
            }
            if let Some(h) = resolved_head {
                ro_vars.push(("RO_HEAD_COMMIT", h.to_string()));
            }

            let pre_snapshot = if is_readonly {
                Some(
                    WorkspaceSnapshot::capture(target_ws)
                        .map_err(ro_core::error::CoreError::Exec)?,
                )
            } else {
                None
            };

            let rung_outcome: Result<Value, CliError> = match protocol {
                RungProtocol::Exec => {
                    let transport =
                        BriefTransport::parse(rung.brief_transport.as_deref(), protocol)?;
                    run_zero_shell_with_brief(
                        target_ws,
                        &resolved_argv,
                        resolved_api_key_env.as_deref(),
                        &ro_vars,
                        transport,
                        params.brief,
                    )
                    .map(|out| {
                        json!({
                            "role": params.role.as_str(),
                            "harness": resolved_harness.as_str(),
                            "protocol": protocol.as_str(),
                            "step": params.step,
                            "rung_index": role_idx,
                            "rung": rung.display_label(*role_idx),
                            "goal_id": params.goal_id,
                            "work_id": params.work_id,
                            "plan_id": params.plan_id,
                            "head": resolved_head,
                            "brief_status": brief_status_str,
                            "brief_bytes": brief_bytes,
                            "exit_code": out.exit_code,
                            "success": out.success,
                            "stdout": out.stdout,
                            "stderr": out.stderr,
                        })
                    })
                }
                RungProtocol::AcpV1 => {
                    let (acp_res, _) = run_acp_v1_stdio_with_partial_provider(
                        target_ws,
                        params.role,
                        resolved_harness,
                        &resolved_argv,
                        resolved_api_key_env.as_deref(),
                        &ro_vars,
                        params.brief,
                        rung.model.as_deref(),
                        rung.reasoning.as_deref(),
                        acp_provider_desc.as_ref(),
                    );
                    acp_res.map(|acp_out| {
                        json!({
                            "role": params.role.as_str(),
                            "harness": resolved_harness.as_str(),
                            "protocol": protocol.as_str(),
                            "step": params.step,
                            "rung_index": role_idx,
                            "rung": rung.display_label(*role_idx),
                            "goal_id": params.goal_id,
                            "work_id": params.work_id,
                            "plan_id": params.plan_id,
                            "head": resolved_head,
                            "brief_status": brief_status_str,
                            "brief_bytes": brief_bytes,
                            "session_id": acp_out["session_id"],
                            "config_updates": acp_out["config_updates"],
                            "permission_decisions": acp_out["permission_decisions"],
                            "notifications": acp_out["notifications"],
                            "prompt_result": acp_out["prompt_result"],
                            "text": acp_out["text"],
                            "exit_code": acp_out["exit_code"],
                            "success": acp_out["success"],
                            "stderr": acp_out["stderr"],
                        })
                    })
                }
            };

            // Unconditionally enforce read-only workspace snapshot integrity BEFORE inspecting
            // output or propagating rung errors, mapping violations through CoreError::Exec.
            if let Some(pre) = pre_snapshot {
                let post = WorkspaceSnapshot::capture(target_ws)
                    .map_err(ro_core::error::CoreError::Exec)?;
                pre.verify_unchanged(&post)
                    .map_err(ro_core::error::CoreError::Exec)?;
            }

            match rung_outcome {
                Ok(mut val) => {
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("tried_rungs".to_string(), json!(tried_rungs));
                    }
                    return Ok(val);
                }
                Err(err) => {
                    let is_unreachable = match &err {
                        CliError::Exec(ExecError::Io(_))
                        | CliError::Core(ro_core::error::CoreError::Exec(ExecError::Io(_))) => true,
                        CliError::InvalidArgument(msg)
                            if protocol == RungProtocol::AcpV1
                                && (msg.contains("closed stdout unexpectedly")
                                    || msg.contains("closed stdin unexpectedly")) =>
                        {
                            true
                        }
                        _ => false,
                    };
                    if is_unreachable && ordered_rungs.len() > 1 {
                        tried_rungs.push(json!({
                            "rung": rung.display_label(*role_idx),
                            "role_index": role_idx,
                            "status": "unreachable",
                            "reason": err.message(),
                        }));
                        last_spawn_err = Some(err);
                        continue;
                    }
                    return Err(err);
                }
            }
        }

        if let Some(err) = last_spawn_err {
            return Err(CliError::coded(
                "all_rungs_unreachable",
                format!(
                    "all {} rung(s) for role={} were unreachable; last error: {}",
                    ordered_rungs.len(),
                    params.role.as_str(),
                    err.message()
                ),
                Some(json!({ "tried_rungs": tried_rungs })),
            ));
        }
        Err(CliError::invalid_argument(format!(
            "no rung executed for role={}",
            params.role.as_str()
        )))
    };

    if let Some(rev) = params.head_rev {
        with_detached_git_worktree(engine.workspace_root(), rev, |target_ws, resolved_sha| {
            run_in_workspace(target_ws, Some(resolved_sha))
        })
    } else {
        run_in_workspace(engine.workspace_root(), None)
    }
}

fn pick_acp_permission_outcome(params: Option<&Value>, allow: bool) -> Value {
    if let Some(opts) = params.and_then(|p| p.get("options")).and_then(Value::as_array) {
        let primary = if allow {
            ["allow_once", "allow_always"]
        } else {
            ["reject_once", "reject_always"]
        };
        for target_kind in primary {
            if let Some(opt_id) = opts.iter().find_map(|o| {
                let kind = o.get("kind").and_then(Value::as_str)?;
                let id = o.get("optionId").and_then(Value::as_str)?;
                if kind == target_kind && !id.trim().is_empty() {
                    Some(id)
                } else {
                    None
                }
            }) {
                return json!({ "outcome": "selected", "optionId": opt_id });
            }
        }
        if allow {
            for target_kind in ["reject_once", "reject_always"] {
                if let Some(opt_id) = opts.iter().find_map(|o| {
                    let kind = o.get("kind").and_then(Value::as_str)?;
                    let id = o.get("optionId").and_then(Value::as_str)?;
                    if kind == target_kind && !id.trim().is_empty() {
                        Some(id)
                    } else {
                        None
                    }
                }) {
                    return json!({ "outcome": "selected", "optionId": opt_id });
                }
            }
        }
        return json!({ "outcome": "cancelled" });
    }
    json!({
        "outcome": "selected",
        "optionId": if allow { "allow_once" } else { "reject_once" }
    })
}

fn extract_standard_acp_command(raw_input: Option<&Value>) -> Result<ReadOnlyRequest, ExecError> {
    let Some(obj) = raw_input.and_then(Value::as_object) else {
        return Err(ExecError::readonly_violation(
            "execute permission request missing object toolCall.rawInput",
        ));
    };
    if let Some(cmd_line) = obj.get("CommandLine").and_then(Value::as_str) {
        if !cmd_line.trim().is_empty() && !cmd_line.contains('\0') {
            return Ok(ReadOnlyRequest::Command {
                raw: cmd_line.to_string(),
            });
        }
        return Err(ExecError::readonly_violation(
            "execute toolCall.rawInput.CommandLine must be a non-empty string without NUL",
        ));
    }
    if let Some(cmd_val) = obj.get("command") {
        match cmd_val {
            Value::Array(arr) => {
                if arr.is_empty() {
                    return Err(ExecError::readonly_violation(
                        "execute toolCall.rawInput.command array must not be empty",
                    ));
                }
                let mut argv = Vec::with_capacity(arr.len());
                for item in arr {
                    let s = item.as_str().ok_or_else(|| {
                        ExecError::readonly_violation(
                            "execute toolCall.rawInput.command array must contain strings",
                        )
                    })?;
                    if s.is_empty() || s.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') {
                        return Err(ExecError::readonly_violation(
                            "execute toolCall.rawInput.command array element is empty or contains control characters",
                        ));
                    }
                    argv.push(s.to_string());
                }
                return Ok(ReadOnlyRequest::Argv { argv });
            }
            Value::String(cmd) if !cmd.trim().is_empty() && !cmd.contains('\0') => {
                if let Some(args_val) = obj.get("args").filter(|v| !v.is_null()) {
                    let args_arr = args_val.as_array().ok_or_else(|| {
                        ExecError::readonly_violation(
                            "execute toolCall.rawInput.args must be a string array",
                        )
                    })?;
                    if cmd.bytes().any(|b| b == b'\r' || b == b'\n') {
                        return Err(ExecError::readonly_violation(
                            "execute toolCall.rawInput.command contains newline",
                        ));
                    }
                    let mut argv = Vec::with_capacity(1 + args_arr.len());
                    argv.push(cmd.clone());
                    for item in args_arr {
                        let s = item.as_str().ok_or_else(|| {
                            ExecError::readonly_violation(
                                "execute toolCall.rawInput.args must contain strings",
                            )
                        })?;
                        if s.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') {
                            return Err(ExecError::readonly_violation(
                                "execute toolCall.rawInput.args contains NUL or newline",
                            ));
                        }
                        argv.push(s.to_string());
                    }
                    return Ok(ReadOnlyRequest::Argv { argv });
                }
                return Ok(ReadOnlyRequest::Command { raw: cmd.clone() });
            }
            _ => {
                return Err(ExecError::readonly_violation(
                    "execute toolCall.rawInput.command is invalid",
                ));
            }
        }
    }
    if let Some(cmd) = obj.get("cmd").and_then(Value::as_str) {
        if !cmd.trim().is_empty() && !cmd.contains('\0') {
            return Ok(ReadOnlyRequest::Command {
                raw: cmd.to_string(),
            });
        }
    }
    Err(ExecError::readonly_violation(
        "execute toolCall.rawInput missing recognized command field",
    ))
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

    if let Some(tc_val) = params.and_then(|p| p.get("toolCall")) {
        let Some(tc) = tc_val.as_object() else {
            return json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "outcome": pick_acp_permission_outcome(params, false),
                    "errorCode": "invalid_argument",
                    "reason": "permission toolCall must be a JSON object"
                }
            });
        };
        let tc_kind = tc.get("kind").and_then(Value::as_str).unwrap_or("");
        let Some(ro_role) = role.readonly_role() else {
            return match tc_kind {
                "read" | "search" | "edit" | "delete" | "move" | "execute" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "outcome": pick_acp_permission_outcome(params, true)
                    }
                }),
                _ => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "outcome": pick_acp_permission_outcome(params, false),
                        "errorCode": "invalid_argument",
                        "reason": format!("unrecognized permission toolCall.kind {tc_kind:?}")
                    }
                }),
            };
        };

        let ro_harness = harness.readonly_harness();
        let decision = match tc_kind {
            "read" => {
                let name = tc
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or("Read");
                ReadOnlyGate::authorize(
                    ro_harness,
                    ro_role,
                    &ReadOnlyRequest::Tool {
                        name: name.to_string(),
                    },
                )
            }
            "search" => {
                let name = tc
                    .get("toolName")
                    .and_then(Value::as_str)
                    .unwrap_or("Grep");
                ReadOnlyGate::authorize(
                    ro_harness,
                    ro_role,
                    &ReadOnlyRequest::Tool {
                        name: name.to_string(),
                    },
                )
            }
            "execute" => match extract_standard_acp_command(tc.get("rawInput")) {
                Ok(req) => ReadOnlyGate::authorize(ro_harness, ro_role, &req),
                Err(err) => Err(err),
            },
            _ => Err(ExecError::readonly_violation(format!(
                "disallowed or unrecognized toolCall.kind {tc_kind:?} in plan/reject-all mode"
            ))),
        };

        return match decision {
            Ok(argv) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "outcome": pick_acp_permission_outcome(params, true),
                    "authorizedArgv": argv
                }
            }),
            Err(err) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "outcome": pick_acp_permission_outcome(params, false),
                    "errorCode": err.code().as_str(),
                    "reason": err.to_string()
                }
            }),
        };
    }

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
                    "outcome": pick_acp_permission_outcome(params, true)
                }
            }),
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "outcome": pick_acp_permission_outcome(params, false),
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
                "outcome": pick_acp_permission_outcome(params, true),
                "authorizedArgv": argv
            }
        }),
        Err(err) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "outcome": pick_acp_permission_outcome(params, false),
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

fn write_acp_method_not_found(stdin: &mut ChildStdin, id: &Value, method: &str) {
    let _ = write_acp_json_line(
        stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("unsupported ACP v1 client method: {method}")
            }
        }),
    );
}

fn spawn_stderr_drain_thread(
    mut stderr_pipe: std::process::ChildStderr,
) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut collected = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            match stderr_pipe.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let remaining = MAX_ACP_STDERR_BYTES.saturating_sub(collected.len());
                    if remaining > 0 {
                        let take = n.min(remaining);
                        collected.extend_from_slice(&buf[..take]);
                    }
                }
            }
        }
        collected
    })
}

fn join_stderr_thread(handle: std::thread::JoinHandle<Vec<u8>>) -> String {
    match handle.join() {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(_) => String::new(),
    }
}

fn append_stderr_snippet(err: CliError, stderr: &str) -> CliError {
    let trimmed = stderr.trim();
    if trimmed.is_empty() {
        return err;
    }
    let snippet: String = trimmed
        .chars()
        .take(MAX_ACP_ERR_STDERR_SNIPPET_CHARS)
        .collect();
    match err {
        CliError::InvalidArgument(msg) => CliError::InvalidArgument(format!("{msg}; stderr: {snippet}")),
        other => other,
    }
}

fn expect_acp_response(
    reader: &mut BufReader<ChildStdout>,
    stdin: &mut ChildStdin,
    notifications: &mut Vec<Value>,
    expected_id: u64,
    stage: &str,
) -> Result<Value, CliError> {
    for _ in 0..MAX_ACP_STDIO_FRAMES {
        let msg = read_acp_json_line(reader, stage)?;
        let method = msg.get("method").and_then(Value::as_str);
        if method.is_some() && msg.get("id").is_none() {
            notifications.push(msg);
            continue;
        }
        if let Some(req_method) = method {
            let req_id = msg.get("id").cloned().unwrap_or(Value::Null);
            write_acp_method_not_found(stdin, &req_id, req_method);
            return Err(CliError::invalid_argument(format!(
                "unsupported ACP v1 agent-to-client request {req_method:?} during {stage}"
            )));
        }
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
        return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
    }
    Err(CliError::invalid_argument(format!(
        "ACP {stage} exceeded maximum frame limit waiting for response {expected_id}"
    )))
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
    run_acp_v1_stdio_with_config(
        workspace_root,
        role,
        harness,
        argv,
        api_key_env,
        ro_vars,
        brief,
        None,
        None,
    )
}

/// Runs an ACP v1 stdio session and sends `session/set_config_option` for configured `model`/`reasoning`.
#[allow(clippy::too_many_arguments)]
pub fn run_acp_v1_stdio_with_config(
    workspace_root: &Path,
    role: AgentRole,
    harness: AgentHarness,
    argv: &[String],
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
    brief: &str,
    model: Option<&str>,
    reasoning: Option<&str>,
) -> Result<Value, CliError> {
    run_acp_v1_stdio_with_partial(
        workspace_root,
        role,
        harness,
        argv,
        api_key_env,
        ro_vars,
        brief,
        model,
        reasoning,
    )
    .0
}

#[allow(clippy::too_many_arguments)]
fn run_acp_v1_stdio_with_partial(
    workspace_root: &Path,
    role: AgentRole,
    harness: AgentHarness,
    argv: &[String],
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
    brief: &str,
    model: Option<&str>,
    reasoning: Option<&str>,
) -> (Result<Value, CliError>, String) {
    run_acp_v1_stdio_with_partial_provider(
        workspace_root,
        role,
        harness,
        argv,
        api_key_env,
        ro_vars,
        brief,
        model,
        reasoning,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
fn run_acp_v1_stdio_with_partial_provider(
    workspace_root: &Path,
    role: AgentRole,
    harness: AgentHarness,
    argv: &[String],
    api_key_env: Option<&str>,
    ro_vars: &[(&str, String)],
    brief: &str,
    model: Option<&str>,
    reasoning: Option<&str>,
    acp_desc: Option<&ValidatedAcpProviderDesc>,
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
    let stderr_pipe = match child.stderr.take() {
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
    let stderr_handle = spawn_stderr_drain_thread(stderr_pipe);
    let guard = ChildCleanupGuard::new(child);
    let mut reader = BufReader::new(stdout);
    let mut notifications = Vec::new();

    let session_res: Result<(String, Vec<Value>, Vec<Value>, Value), CliError> = (|| {
        // 1. initialize (protocolVersion: 1) — only advertise capabilities we implement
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
                            "readTextFile": false,
                            "writeTextFile": false
                        }
                    }
                }
            }),
        )?;
        let _init_result = expect_acp_response(
            &mut reader,
            &mut stdin,
            &mut notifications,
            1,
            "initialize",
        )?;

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
        let new_result = expect_acp_response(
            &mut reader,
            &mut stdin,
            &mut notifications,
            2,
            "session/new",
        )?;
        let session_id = new_result
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                CliError::invalid_argument("ACP session/new missing non-empty result.sessionId")
            })?
            .to_string();

        // 2b. session/set_config_option for configured model / reasoning / advertised read-only mode
        let deny_all_ro = role.readonly_role().is_some()
            && acp_desc.is_some_and(|d| d.read_only.as_deref() == Some("deny-all"));
        let mut config_updates_to_send: Vec<(String, String)> = Vec::new();
        if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
            match acp_desc.and_then(|d| d.config_options.model.as_ref()) {
                Some(None) => {}
                Some(Some(custom_cid)) => config_updates_to_send.push((custom_cid.clone(), m.to_string())),
                None => {
                    let cid = resolve_acp_config_id(&new_result, "model", &["model"], "model");
                    config_updates_to_send.push((cid, m.to_string()));
                }
            }
        }
        if let Some(r) = reasoning.map(str::trim).filter(|s| !s.is_empty()) {
            match acp_desc.and_then(|d| d.config_options.reasoning.as_ref()) {
                Some(None) => {}
                Some(Some(custom_cid)) => config_updates_to_send.push((custom_cid.clone(), r.to_string())),
                None => {
                    let cid = resolve_acp_config_id(
                        &new_result,
                        "thought_level",
                        &["reasoning_effort", "reasoning", "thought_level"],
                        "reasoning_effort",
                    );
                    config_updates_to_send.push((cid, r.to_string()));
                }
            }
        }
        if role.readonly_role().is_some() && !deny_all_ro {
            match acp_desc.and_then(|d| d.config_options.mode.as_ref()) {
                Some(None) => {}
                Some(Some(custom_cid)) => {
                    if let Some(mode_cid) = find_advertised_acp_mode_plan_config_id_for(
                        &new_result,
                        Some(custom_cid.as_str()),
                    ) {
                        config_updates_to_send.push((mode_cid, "plan".to_string()));
                    }
                }
                None => {
                    if let Some(mode_cid) = find_advertised_acp_mode_plan_config_id(&new_result) {
                        config_updates_to_send.push((mode_cid, "plan".to_string()));
                    }
                }
            }
        }

        let mut next_rpc_id: u64 = 3;
        let mut applied_config_updates = Vec::with_capacity(config_updates_to_send.len());
        for (config_id, value) in config_updates_to_send {
            let rpc_id = next_rpc_id;
            next_rpc_id += 1;
            write_acp_json_line(
                &mut stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "method": "session/set_config_option",
                    "params": {
                        "sessionId": session_id,
                        "configId": config_id,
                        "value": value,
                    }
                }),
            )?;
            let _ = expect_acp_response(
                &mut reader,
                &mut stdin,
                &mut notifications,
                rpc_id,
                "session/set_config_option",
            )?;
            applied_config_updates.push(json!({
                "configId": config_id,
                "value": value,
            }));
        }

        // 3. session/prompt + request_permission loop
        let prompt_id = next_rpc_id;
        write_acp_json_line(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": prompt_id,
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
            let method = msg.get("method").and_then(Value::as_str);
            if method == Some("session/request_permission") && msg.get("id").is_some() {
                let resp = if deny_all_ro {
                    handle_acp_deny_all_permission(&msg)
                } else {
                    handle_acp_request_permission(role, harness, &msg)
                };
                write_acp_json_line(&mut stdin, &resp)?;
                permission_decisions.push(json!({
                    "id": msg["id"],
                    "kind": msg.pointer("/params/toolCall/kind")
                        .or_else(|| msg.pointer("/params/kind"))
                        .cloned()
                        .unwrap_or(Value::Null),
                    "outcome": resp.pointer("/result/outcome").cloned().unwrap_or(Value::Null),
                    "optionId": resp.pointer("/result/outcome/optionId").cloned().unwrap_or(Value::Null),
                    "errorCode": resp.pointer("/result/errorCode").cloned().unwrap_or(Value::Null),
                }));
                continue;
            }
            if let Some(req_method) = method {
                if let Some(req_id) = msg.get("id") {
                    write_acp_method_not_found(&mut stdin, req_id, req_method);
                    return Err(CliError::invalid_argument(format!(
                        "unsupported ACP v1 agent-to-client request {req_method:?} during session/prompt"
                    )));
                }
                notifications.push(msg);
                continue;
            }
            if msg.get("id").and_then(Value::as_u64) == Some(prompt_id) {
                if let Some(err_obj) = msg.get("error") {
                    return Err(CliError::invalid_argument(format!(
                        "ACP session/prompt returned JSON-RPC error: {err_obj}"
                    )));
                }
                prompt_result = Some(msg.get("result").cloned().unwrap_or(Value::Null));
                break;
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
        Ok((
            session_id,
            applied_config_updates,
            permission_decisions,
            prompt_result,
        ))
    })();

    let mut extracted_text = extract_acp_notifications_text(&notifications);
    drop(stdin);
    match session_res {
        Ok((session_id, config_updates, permission_decisions, prompt_result)) => {
            let status = match guard.wait_cleanly() {
                Ok(s) => s,
                Err(e) => {
                    let stderr_buf = join_stderr_thread(stderr_handle);
                    return (Err(append_stderr_snippet(e, &stderr_buf)), extracted_text);
                }
            };
            let stderr_buf = join_stderr_thread(stderr_handle);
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
                "config_updates": config_updates,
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
            let stderr_buf = join_stderr_thread(stderr_handle);
            (Err(append_stderr_snippet(err, &stderr_buf)), extracted_text)
        }
    }
}

fn option_entry_advertises_plan(entry: &Value) -> bool {
    match entry {
        Value::String(s) => s == "plan",
        Value::Object(map) => {
            if map.get("value").and_then(Value::as_str) == Some("plan") {
                return true;
            }
            map.get("options")
                .and_then(Value::as_array)
                .is_some_and(|nested| nested.iter().any(option_entry_advertises_plan))
        }
        _ => false,
    }
}

fn handle_acp_deny_all_permission(rpc_req: &Value) -> Value {
    let id = rpc_req.get("id").cloned().unwrap_or(Value::Null);
    let params = rpc_req.get("params");
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "outcome": pick_acp_permission_outcome(params, false),
            "errorCode": "readonly_harness_violation",
            "reason": "ACP provider permissions.read_only is deny-all"
        }
    })
}

fn resolve_rung_runtime_context(
    models_cfg: &ModelsConfigFile,
    rung: &ModelRungConfig,
    protocol: RungProtocol,
    workspace_root: &Path,
    brief: &str,
    cfg_path: &str,
) -> Result<(Option<String>, Vec<String>, Option<ValidatedAcpProviderDesc>), CliError> {
    let providers_map = validate_models_providers_map(&models_cfg.providers, cfg_path)
        .map_err(|e| CliError::invalid_argument(e.to_string()))?;
    let mut resolved_api_key_env = rung.api_key_env.clone();
    let mut resolved_argv = rung.command.clone();
    let mut acp_desc: Option<ValidatedAcpProviderDesc> = None;

    if let Some(ref p_name) = rung.provider {
        let desc = providers_map.get(p_name).ok_or_else(|| {
            CliError::invalid_argument(format!(
                "rung for role={} in {cfg_path} references undeclared provider {p_name:?}",
                rung.role
            ))
        })?;
        match desc {
            ValidatedProviderDesc::Cli(cli_desc) => {
                if resolved_api_key_env.is_none() {
                    resolved_api_key_env = cli_desc.api_key_env.clone();
                }
                if protocol == RungProtocol::Exec {
                    let ws_str = workspace_root.to_string_lossy();
                    let tokens = [
                        ("{workspace}", ws_str.as_ref()),
                        ("{prompt}", brief),
                    ];
                    resolved_argv = resolved_argv
                        .into_iter()
                        .map(|word| substitute_tokens_one_pass(&word, &tokens))
                        .collect();
                }
            }
            ValidatedProviderDesc::Acp(a) => {
                if resolved_api_key_env.is_none() {
                    resolved_api_key_env = a.api_key_env.clone();
                }
                acp_desc = Some(a.clone());
            }
        }
    }

    Ok((resolved_api_key_env, resolved_argv, acp_desc))
}

fn find_advertised_acp_mode_plan_config_id(new_result: &Value) -> Option<String> {
    find_advertised_acp_mode_plan_config_id_for(new_result, None)
}

fn find_advertised_acp_mode_plan_config_id_for(
    new_result: &Value,
    target_id: Option<&str>,
) -> Option<String> {
    let opts = new_result.get("configOptions").and_then(Value::as_array)?;
    for opt in opts {
        let Some(obj) = opt.as_object() else {
            continue;
        };
        let Some(id) = obj
            .get("id")
            .or_else(|| obj.get("configId"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        else {
            continue;
        };
        let matched = match target_id {
            Some(wanted) => id == wanted,
            None => obj.get("category").and_then(Value::as_str) == Some("mode"),
        };
        if !matched {
            continue;
        }
        let has_plan = obj
            .get("options")
            .and_then(Value::as_array)
            .is_some_and(|values| values.iter().any(option_entry_advertises_plan));
        if has_plan {
            return Some(id.to_string());
        }
    }
    None
}

fn resolve_acp_config_id(
    new_result: &Value,
    category: &str,
    candidates: &[&str],
    default_id: &str,
) -> String {
    if let Some(opts) = new_result.get("configOptions").and_then(Value::as_array) {
        for opt in opts {
            let Some(obj) = opt.as_object() else {
                continue;
            };
            let Some(id) = obj
                .get("id")
                .or_else(|| obj.get("configId"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            else {
                continue;
            };
            if obj.get("category").and_then(Value::as_str) == Some(category)
                || candidates.contains(&id)
            {
                return id.to_string();
            }
        }
    }
    default_id.to_string()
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

/// Real git repository hygiene snapshot for test, review, certify, and preflight gates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitHygiene {
    pub is_git_repo: bool,
    pub head_commit: Option<String>,
    pub dirty: bool,
}

struct DetachedWorktreeGuard {
    repo_root: PathBuf,
    wt_path: PathBuf,
}

fn read_worktree_admin_dir(wt_path: &Path) -> Option<PathBuf> {
    let dot_git = wt_path.join(".git");
    let raw = fs::read_to_string(dot_git).ok()?;
    let gitdir = raw.lines().find_map(|line| {
        line.trim()
            .strip_prefix("gitdir:")
            .map(|rest| rest.trim().to_string())
    })?;
    if gitdir.is_empty() {
        None
    } else {
        Some(PathBuf::from(gitdir))
    }
}

impl Drop for DetachedWorktreeGuard {
    fn drop(&mut self) {
        let admin_dir = read_worktree_admin_dir(&self.wt_path);
        if let Ok(env_scratch) = ScratchDir::new("ro-wt-cleanup") {
            let env = EnvAllowlist::new(env_scratch.path());
            let wt_str = self.wt_path.to_string_lossy().to_string();
            let remove_spec = CommandSpec::new(
                "git",
                vec![
                    "--no-optional-locks".to_string(),
                    "worktree".to_string(),
                    "remove".to_string(),
                    "--force".to_string(),
                    wt_str,
                ],
            )
            .with_cwd(&self.repo_root);
            let _ = ZeroShellRunner::run(&remove_spec, &env);
        }
        if self.wt_path.exists() {
            let _ = fs::remove_dir_all(&self.wt_path);
        }
        if let Some(dir) = admin_dir {
            if dir.exists() {
                let _ = fs::remove_dir_all(dir);
            }
        }
    }
}

/// Validates `--head <REV>`, checks out an isolated detached worktree for `<REV>`, invokes `f`
/// against the worktree's matching workspace directory and resolved commit SHA, and removes only
/// this temporary worktree via RAII cleanup before returning.
pub fn with_detached_git_worktree<T>(
    workspace_root: &Path,
    rev: &str,
    f: impl FnOnce(&Path, &str) -> Result<T, crate::CliError>,
) -> Result<T, crate::CliError> {
    let trimmed = rev.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.contains('\0') {
        return Err(crate::CliError::invalid_argument(format!(
            "invalid git revision {rev:?}: must be non-empty and must not start with '-'"
        )));
    }
    if !is_inside_git_work_tree(workspace_root) {
        return Err(crate::CliError::invalid_argument(format!(
            "close-check --head requires a git repository: {}",
            workspace_root.display()
        )));
    }
    let env_scratch = ScratchDir::new("ro-close-check-git")?;
    let env = EnvAllowlist::new(env_scratch.path());

    let rev_spec = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--verify".to_string(),
            format!("{trimmed}^{{commit}}"),
        ],
    )
    .with_cwd(workspace_root);
    let rev_out = ZeroShellRunner::run(&rev_spec, &env)?;
    let resolved_sha = rev_out.stdout.trim().to_string();
    if !rev_out.success || resolved_sha.is_empty() {
        return Err(crate::CliError::invalid_argument(format!(
            "unknown or invalid git commit revision {trimmed:?}: {}",
            rev_out.stderr.trim()
        )));
    }

    let prefix_spec = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--show-prefix".to_string(),
        ],
    )
    .with_cwd(workspace_root);
    let prefix_out = ZeroShellRunner::run(&prefix_spec, &env)?;
    let rel_prefix = if prefix_out.success {
        prefix_out
            .stdout
            .trim_end_matches(['\r', '\n'])
            .to_string()
    } else {
        String::new()
    };

    let wt_scratch = ScratchDir::new("ro-close-check-wt")?;
    let wt_path = wt_scratch.path().join("detached");
    let guard = DetachedWorktreeGuard {
        repo_root: workspace_root.to_path_buf(),
        wt_path: wt_path.clone(),
    };
    let add_spec = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "worktree".to_string(),
            "add".to_string(),
            "--detach".to_string(),
            wt_path.to_string_lossy().to_string(),
            resolved_sha.clone(),
        ],
    )
    .with_cwd(workspace_root);
    let add_out = ZeroShellRunner::run(&add_spec, &env)?;
    if !add_out.success {
        return Err(crate::CliError::io(format!(
            "git worktree add --detach failed for {resolved_sha}: {}",
            add_out.stderr.trim()
        )));
    }

    let target_ws = if rel_prefix.is_empty() {
        wt_path.clone()
    } else {
        wt_path.join(rel_prefix)
    };
    let result = f(&target_ws, &resolved_sha);
    drop(guard);
    drop(wt_scratch);
    result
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

/// Runs the pinned `advisor` role ladder (`CON-04`) for `ro proposal assess --mode ladder` and
/// returns the first rung's raw output carrying an `RO_PROPOSAL_ASSESSMENT_BEGIN` frame, its
/// label, and the rungs tried. Only unreachable rungs fall through; a reachable rung that exits 0
/// without a frame refuses (no verdict shopping). Workspace integrity is checked around every rung.
// governs: B-21f4df25
pub fn run_proposal_assessment_ladder(
    engine: &RoEngine<'_>,
    models_config_path: &str,
    goal_id: &str,
    request_id: &str,
    brief_text: &str,
) -> Result<(String, String, Vec<Value>), CliError> {
    let (models_cfg, _sha) = load_and_validate_models_config(engine, models_config_path)?;
    let ordered_rungs = select_rotated_rungs(&models_cfg, AgentRole::Advisor, 0, None)?;
    let mut tried_rungs = Vec::new();
    for (role_idx, rung) in ordered_rungs {
        let rung_harness = AgentHarness::parse(&rung.harness)?;
        let protocol = RungProtocol::parse(rung.protocol.as_deref())?;
        let transport = BriefTransport::parse(rung.brief_transport.as_deref(), protocol)?;
        let rung_label = rung.display_label(role_idx);
        let ro_vars = vec![
            ("RO_ACP_PROTOCOL", "1".to_string()),
            ("RO_ROLE", "advisor".to_string()),
            ("RO_HARNESS", rung_harness.as_str().to_string()),
            ("RO_GOAL_ID", goal_id.to_string()),
            ("RO_REQUEST_ID", request_id.to_string()),
        ];
        let (api_key_env, argv, acp_desc) = resolve_rung_runtime_context(
            &models_cfg,
            rung,
            protocol,
            engine.workspace_root(),
            brief_text,
            models_config_path,
        )?;
        let pre_snapshot = WorkspaceSnapshot::capture(engine.workspace_root())?;
        let result: Result<(bool, String), String> = match protocol {
            RungProtocol::Exec => match run_zero_shell_with_brief(
                engine.workspace_root(),
                &argv,
                api_key_env.as_deref(),
                &ro_vars,
                transport,
                brief_text,
            ) {
                Ok(out) => Ok((out.success, out.stdout)),
                Err(CliError::Exec(ExecError::Io(e))) => Err(format!("spawn/io failure: {e}")),
                Err(e) => {
                    let post = WorkspaceSnapshot::capture(engine.workspace_root())?;
                    pre_snapshot.verify_unchanged(&post)?;
                    return Err(e);
                }
            },
            RungProtocol::AcpV1 => {
                let (res, partial) = run_acp_v1_stdio_with_partial_provider(
                    engine.workspace_root(),
                    AgentRole::Advisor,
                    rung_harness,
                    &argv,
                    api_key_env.as_deref(),
                    &ro_vars,
                    brief_text,
                    rung.model.as_deref(),
                    rung.reasoning.as_deref(),
                    acp_desc.as_ref(),
                );
                match res {
                    Ok(val) => Ok((
                        val.get("success").and_then(Value::as_bool).unwrap_or(false),
                        val.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
                    )),
                    Err(_) if partial.contains("RO_PROPOSAL_ASSESSMENT_BEGIN") => Ok((false, partial)),
                    Err(e) => Err(e.message()),
                }
            }
        };
        let post_snapshot = WorkspaceSnapshot::capture(engine.workspace_root())?;
        pre_snapshot.verify_unchanged(&post_snapshot)?;
        match result {
            Err(reason) => {
                tried_rungs.push(json!({ "rung": rung_label, "status": "unreachable", "reason": reason }));
            }
            Ok((_, text)) if text.contains("RO_PROPOSAL_ASSESSMENT_BEGIN") => {
                tried_rungs.push(json!({ "rung": rung_label, "status": "reported" }));
                return Ok((text, rung_label, tried_rungs));
            }
            Ok((false, _)) => {
                tried_rungs.push(json!({ "rung": rung_label, "status": "unreachable" }));
            }
            Ok((true, _)) => {
                tried_rungs.push(json!({ "rung": rung_label, "status": "incomplete" }));
                return Err(CliError::coded(
                    "invalid_argument",
                    format!("rung {rung_label} exited 0 without an RO_PROPOSAL_ASSESSMENT_BEGIN frame (fall-through forbidden)"),
                    Some(json!({ "tried_rungs": tried_rungs })),
                ));
            }
        }
    }
    Err(CliError::coded(
        "invalid_argument",
        "no reachable advisor rung produced a proposal assessment",
        Some(json!({ "tried_rungs": tried_rungs })),
    ))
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

        let (resolved_api_key_env, resolved_argv, acp_provider_desc) = resolve_rung_runtime_context(
            &models_cfg,
            rung,
            protocol,
            engine.workspace_root(),
            &brief.text,
            params.models_config_path,
        )?;
        let raw_res = match protocol {
            RungProtocol::Exec => match run_zero_shell_with_brief(
                engine.workspace_root(),
                &resolved_argv,
                resolved_api_key_env.as_deref(),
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
                let (acp_res, partial_text) = run_acp_v1_stdio_with_partial_provider(
                    engine.workspace_root(),
                    agent_role,
                    rung_harness,
                    &resolved_argv,
                    resolved_api_key_env.as_deref(),
                    &ro_vars,
                    &brief.text,
                    rung.model.as_deref(),
                    rung.reasoning.as_deref(),
                    acp_provider_desc.as_ref(),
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
                    provider: None,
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
                    provider: None,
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
                    provider: None,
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
            providers: BTreeMap::new(),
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
            provider: None,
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
            providers: BTreeMap::new(),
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
            providers: BTreeMap::new(),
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
            providers: BTreeMap::new(),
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

    // verifies: B-c85c32f6
    #[test]
    fn slice4_acp_standard_toolcall_options_and_config_option() {
        // 1. Standard toolCall read/search/execute + custom optionId selection
        let allow_read = handle_acp_request_permission(
            AgentRole::Advisor,
            AgentHarness::Claude,
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "session/request_permission",
                "params": {
                    "toolCall": { "toolCallId": "tc-1", "kind": "read", "rawInput": { "path": "Cargo.toml" } },
                    "options": [
                        { "optionId": "custom-allow", "kind": "allow_once" },
                        { "optionId": "custom-deny", "kind": "reject_once" }
                    ]
                }
            }),
        );
        assert_eq!(
            allow_read["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "custom-allow" })
        );

        let allow_search = handle_acp_request_permission(
            AgentRole::Planner,
            AgentHarness::Gemini,
            &json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "session/request_permission",
                "params": {
                    "toolCall": { "toolCallId": "tc-2", "kind": "search", "rawInput": { "pattern": "fn main" } },
                    "options": [{ "optionId": "always-ok", "kind": "allow_always" }]
                }
            }),
        );
        assert_eq!(
            allow_search["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "always-ok" })
        );

        let allow_exec_args = handle_acp_request_permission(
            AgentRole::Certifier,
            AgentHarness::Grok,
            &json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "session/request_permission",
                "params": {
                    "toolCall": {
                        "toolCallId": "tc-3",
                        "kind": "execute",
                        "rawInput": { "command": "git", "args": ["status", "--short"] }
                    },
                    "options": [
                        { "optionId": "ok-exec", "kind": "allow_once" },
                        { "optionId": "no-exec", "kind": "reject_once" }
                    ]
                }
            }),
        );
        assert_eq!(
            allow_exec_args["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "ok-exec" })
        );

        let allow_exec_arr = handle_acp_request_permission(
            AgentRole::Advisor,
            AgentHarness::Codex,
            &json!({
                "jsonrpc": "2.0",
                "id": 14,
                "method": "session/request_permission",
                "params": {
                    "toolCall": {
                        "toolCallId": "tc-4",
                        "kind": "execute",
                        "rawInput": { "command": ["git", "diff", "--stat"] }
                    },
                    "options": [{ "optionId": "ok-arr", "kind": "allow_once" }]
                }
            }),
        );
        assert_eq!(
            allow_exec_arr["result"]["outcome"]["optionId"],
            "ok-arr"
        );

        // 2. Denied edits, chained execute, missing rawInput, and unknown kinds cancel/reject fail-closed (Rule 17)
        let deny_edit = handle_acp_request_permission(
            AgentRole::Advisor,
            AgentHarness::Claude,
            &json!({
                "jsonrpc": "2.0",
                "id": 15,
                "method": "session/request_permission",
                "params": {
                    "toolCall": { "toolCallId": "tc-5", "kind": "edit", "rawInput": { "path": "src/lib.rs" } },
                    "options": [
                        { "optionId": "ok-opt", "kind": "allow_once" },
                        { "optionId": "deny-opt", "kind": "reject_always" }
                    ]
                }
            }),
        );
        assert_eq!(
            deny_edit["result"]["outcome"],
            json!({ "outcome": "selected", "optionId": "deny-opt" })
        );
        assert_eq!(deny_edit["result"]["errorCode"], "readonly_harness_violation");

        let deny_cancelled = handle_acp_request_permission(
            AgentRole::Advisor,
            AgentHarness::Claude,
            &json!({
                "jsonrpc": "2.0",
                "id": 16,
                "method": "session/request_permission",
                "params": {
                    "toolCall": { "toolCallId": "tc-6", "kind": "mystery_kind", "rawInput": {} },
                    "options": [{ "optionId": "only-allow", "kind": "allow_once" }]
                }
            }),
        );
        assert_eq!(
            deny_cancelled["result"]["outcome"],
            json!({ "outcome": "cancelled" })
        );
        assert_eq!(deny_cancelled["result"]["errorCode"], "readonly_harness_violation");

        let deny_bad_exec = handle_acp_request_permission(
            AgentRole::Planner,
            AgentHarness::Gemini,
            &json!({
                "jsonrpc": "2.0",
                "id": 17,
                "method": "session/request_permission",
                "params": {
                    "toolCall": { "toolCallId": "tc-7", "kind": "execute", "rawInput": { "unexpected": "bad" } },
                    "options": [{ "optionId": "no", "kind": "reject_once" }]
                }
            }),
        );
        assert_eq!(deny_bad_exec["result"]["errorCode"], "readonly_harness_violation");

        // 3. Coder allows standard edit/execute but fails closed on unrecognized toolCall.kind (Rule 17)
        let coder_edit = handle_acp_request_permission(
            AgentRole::Coder,
            AgentHarness::Gemini,
            &json!({
                "jsonrpc": "2.0",
                "id": 18,
                "method": "session/request_permission",
                "params": {
                    "toolCall": { "toolCallId": "tc-8", "kind": "edit" },
                    "options": [{ "optionId": "allow-coder", "kind": "allow_once" }]
                }
            }),
        );
        assert_eq!(coder_edit["result"]["outcome"]["optionId"], "allow-coder");

        let coder_unknown = handle_acp_request_permission(
            AgentRole::Coder,
            AgentHarness::Gemini,
            &json!({
                "jsonrpc": "2.0",
                "id": 19,
                "method": "session/request_permission",
                "params": {
                    "toolCall": { "toolCallId": "tc-9", "kind": "unrecognized_kind" },
                    "options": [{ "optionId": "deny-coder", "kind": "reject_once" }]
                }
            }),
        );
        assert_eq!(coder_unknown["result"]["outcome"]["optionId"], "deny-coder");
        assert_eq!(coder_unknown["result"]["errorCode"], "invalid_argument");

        // 4. FIND-0003: Writable Coder allows standard "delete" and "move"; read-only roles still reject both.
        for (req_id, kind) in [(20, "delete"), (21, "move")] {
            let coder_resp = handle_acp_request_permission(
                AgentRole::Coder,
                AgentHarness::Claude,
                &json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "session/request_permission",
                    "params": {
                        "toolCall": { "toolCallId": format!("tc-{req_id}"), "kind": kind },
                        "options": [
                            { "optionId": "allow-1", "kind": "allow_once" },
                            { "optionId": "deny-1", "kind": "reject_once" }
                        ]
                    }
                }),
            );
            assert_eq!(coder_resp["result"]["outcome"]["optionId"], "allow-1");
            assert!(coder_resp["result"].get("errorCode").is_none());

            let advisor_resp = handle_acp_request_permission(
                AgentRole::Advisor,
                AgentHarness::Claude,
                &json!({
                    "jsonrpc": "2.0",
                    "id": req_id + 100,
                    "method": "session/request_permission",
                    "params": {
                        "toolCall": { "toolCallId": format!("tc-ro-{req_id}"), "kind": kind },
                        "options": [
                            { "optionId": "allow-1", "kind": "allow_once" },
                            { "optionId": "deny-1", "kind": "reject_once" }
                        ]
                    }
                }),
            );
            assert_eq!(advisor_resp["result"]["outcome"]["optionId"], "deny-1");
            assert_eq!(
                advisor_resp["result"]["errorCode"],
                "readonly_harness_violation"
            );
        }

        // 5. Typed-struct "args": null is treated as absent while invalid non-null "args" still fails closed.
        let null_args_ok = handle_acp_request_permission(
            AgentRole::Advisor,
            AgentHarness::Claude,
            &json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "session/request_permission",
                "params": {
                    "toolCall": {
                        "toolCallId": "tc-null-args",
                        "kind": "execute",
                        "rawInput": { "command": "git status", "args": null }
                    },
                    "options": [{ "optionId": "ok", "kind": "allow_once" }]
                }
            }),
        );
        assert_eq!(null_args_ok["result"]["outcome"]["optionId"], "ok");
        assert!(null_args_ok["result"].get("errorCode").is_none());

        let bad_args_err = handle_acp_request_permission(
            AgentRole::Advisor,
            AgentHarness::Claude,
            &json!({
                "jsonrpc": "2.0",
                "id": 23,
                "method": "session/request_permission",
                "params": {
                    "toolCall": {
                        "toolCallId": "tc-bad-args",
                        "kind": "execute",
                        "rawInput": { "command": "git status", "args": 123 }
                    },
                    "options": [{ "optionId": "no", "kind": "reject_once" }]
                }
            }),
        );
        assert_eq!(
            bad_args_err["result"]["errorCode"],
            "readonly_harness_violation"
        );

        // 6. FIND-0004: Only send category="mode" value="plan" when configOptions[].options advertises "plan".
        let mode_no_plan = json!({
            "configOptions": [
                { "id": "mode", "category": "mode", "options": [{ "value": "ask" }, { "value": "auto" }] }
            ]
        });
        assert_eq!(find_advertised_acp_mode_plan_config_id(&mode_no_plan), None);

        let mode_omitted_options = json!({
            "configOptions": [
                { "id": "mode", "category": "mode" },
                { "id": "mode-empty", "category": "mode", "options": [] },
                { "id": "mode-null", "category": "mode", "options": null }
            ]
        });
        assert_eq!(
            find_advertised_acp_mode_plan_config_id(&mode_omitted_options),
            None
        );

        let mode_flat_plan = json!({
            "configOptions": [
                { "id": "session_mode", "category": "mode", "options": [{ "value": "ask" }, { "value": "plan" }] }
            ]
        });
        assert_eq!(
            find_advertised_acp_mode_plan_config_id(&mode_flat_plan).as_deref(),
            Some("session_mode")
        );

        let mode_grouped_plan = json!({
            "configOptions": [
                {
                    "configId": "grouped_mode",
                    "category": "mode",
                    "options": [
                        { "group": "read", "options": ["plan", { "value": "read-only" }] }
                    ]
                }
            ]
        });
        assert_eq!(
            find_advertised_acp_mode_plan_config_id(&mode_grouped_plan).as_deref(),
            Some("grouped_mode")
        );
    }

    // verifies: B-74ab0d91
    #[test]
    fn custom_providers_validation_single_pass_substitution_and_acp_options() {
        // 1. Single-pass token replacement never re-expands tokens found inside prompt or workspace.
        let substituted = substitute_tokens_one_pass(
            "--ws={workspace} --prompt={prompt} --literal={other}",
            &[
                ("{workspace}", "/tmp/dir-{prompt}"),
                ("{prompt}", "inspect {workspace} and {model}"),
            ],
        );
        assert_eq!(
            substituted,
            "--ws=/tmp/dir-{prompt} --prompt=inspect {workspace} and {model} --literal={other}"
        );

        // 2. validate_models_config_file accepts valid custom providers and rejects invalid/dangling ones.
        let acp_provider = json!({
            "protocol": "acp",
            "command": "custom-acp",
            "args": ["--stdio"],
            "permissions": { "read_only": "deny-all", "workspace_write": "accept-edits" },
            "config_options": { "model": "m_id", "reasoning": null, "mode": "mode_id" },
            "usage": "acp"
        });
        let valid_cfg = ModelsConfigFile {
            schema_version: Some("1.0".to_string()),
            rungs: vec![ModelRungConfig {
                id: Some("adv-custom".to_string()),
                role: "advisor".to_string(),
                harness: "acp".to_string(),
                provider: Some("my-acp".to_string()),
                protocol: Some("acp-v1".to_string()),
                model: Some("m1".to_string()),
                reasoning: Some("high".to_string()),
                brief_transport: Some("acp".to_string()),
                endpoint: None,
                api_key_env: None,
                command: vec!["custom-acp".to_string(), "--stdio".to_string()],
            }],
            rotate: BTreeMap::new(),
            providers: BTreeMap::from([("my-acp".to_string(), acp_provider.clone())]),
        };
        assert!(validate_models_config_file(&valid_cfg, ".ro/models.json").is_ok());

        // Dangling provider reference fails closed
        let mut dangling = valid_cfg.clone();
        dangling.rungs[0].provider = Some("missing".to_string());
        assert_eq!(
            validate_models_config_file(&dangling, ".ro/models.json")
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        // Protocol mismatch against described provider fails closed
        let mut wrong_proto = valid_cfg.clone();
        wrong_proto.rungs[0].protocol = Some("exec".to_string());
        wrong_proto.rungs[0].brief_transport = Some("stdin".to_string());
        assert_eq!(
            validate_models_config_file(&wrong_proto, ".ro/models.json")
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        // read_only=null on read-only role fails closed
        let mut ro_null_cfg = valid_cfg.clone();
        ro_null_cfg.providers.insert(
            "my-acp".to_string(),
            json!({
                "protocol": "acp",
                "command": "custom-acp",
                "permissions": { "read_only": null, "workspace_write": "accept-edits" },
                "usage": "acp"
            }),
        );
        assert_eq!(
            validate_models_config_file(&ro_null_cfg, ".ro/models.json")
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        // FIND-0012: custom CLI provider with empty permissions.read_only fails closed on certifier
        let cert_empty_ro_cfg = ModelsConfigFile {
            schema_version: Some("1.0".to_string()),
            rungs: vec![ModelRungConfig {
                id: Some("cert-custom".to_string()),
                role: "certifier".to_string(),
                harness: "acp".to_string(),
                provider: Some("my-cli".to_string()),
                protocol: Some("exec".to_string()),
                model: Some("m1".to_string()),
                reasoning: Some("high".to_string()),
                brief_transport: Some("stdin".to_string()),
                endpoint: None,
                api_key_env: None,
                command: vec!["custom-cli".to_string(), "m1".to_string(), "{prompt}".to_string()],
            }],
            rotate: BTreeMap::new(),
            providers: BTreeMap::from([(
                "my-cli".to_string(),
                json!({
                    "command": "custom-cli",
                    "launch": ["{permissions}", "{model}", "{prompt}"],
                    "permissions": { "read_only": [], "workspace_write": [] },
                    "reasoning": {
                        "none": [], "minimal": [], "low": [],
                        "medium": [], "high": [], "xhigh": [], "max": []
                    },
                    "usage": "none"
                }),
            )]),
        };
        assert_eq!(
            validate_models_config_file(&cert_empty_ro_cfg, ".ro/models.json")
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        // FIND-0013: invalid rung model names (placeholder or whitespace) fail closed
        for bad_model in ["m{prompt}", "m{workspace}", "bad model", ""] {
            let mut bad_model_cfg = valid_cfg.clone();
            bad_model_cfg.rungs[0].model = Some(bad_model.to_string());
            assert_eq!(
                validate_models_config_file(&bad_model_cfg, ".ro/models.json")
                    .unwrap_err()
                    .code_str(),
                "invalid_argument",
                "expected invalid_argument for model={bad_model:?}"
            );
        }

        // 3. handle_acp_deny_all_permission always denies with readonly_harness_violation.
        let deny_resp = handle_acp_deny_all_permission(&json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "session/request_permission",
            "params": {
                "toolCall": { "kind": "read", "toolName": "Read" },
                "options": [
                    { "optionId": "allow-1", "kind": "allow_once" },
                    { "optionId": "deny-1", "kind": "reject_once" }
                ]
            }
        }));
        assert_eq!(deny_resp["result"]["outcome"]["optionId"], "deny-1");
        assert_eq!(
            deny_resp["result"]["errorCode"],
            "readonly_harness_violation"
        );
    }

    #[test]
    fn slice4_rotated_step_selection_readonly_guard_plan_guard_and_models_set() {
        use ro_authority::keystore::{
            generate_nonce, sign_authority_policy, sign_person_token, EncryptedFileKeyStore,
            KeyStore,
        };
        use ro_authority::verifier::AuthorityVerifier;
        use ro_core::clock::{Clock, SystemClock};
        use ro_core::engine::slice4::models_set_action_digest;
        use ro_core::types::RepoCapabilities;
        use ro_exec::config_pin::compute_sha256_digest;
        use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
        use suite_contracts::CONTRACT_SCHEMA_VERSION;
        use tempfile::TempDir;

        // 1. 0-based --step rotation wrapping modulo rotate[role] and ladder length
        let cfg = ModelsConfigFile {
            schema_version: Some("1.0".into()),
            rungs: vec![
                ModelRungConfig {
                    id: Some("adv-0".into()),
                    role: "advisor".into(),
                    harness: "claude".into(),
                    provider: None,
                    protocol: Some("exec".into()),
                    model: Some("m0".into()),
                    reasoning: None,
                    brief_transport: Some("stdin".into()),
                    endpoint: None,
                    api_key_env: None,
                    command: vec!["true".into()],
                },
                ModelRungConfig {
                    id: Some("adv-1".into()),
                    role: "advisor".into(),
                    harness: "codex".into(),
                    provider: None,
                    protocol: Some("exec".into()),
                    model: Some("m1".into()),
                    reasoning: None,
                    brief_transport: Some("stdin".into()),
                    endpoint: None,
                    api_key_env: None,
                    command: vec!["true".into()],
                },
                ModelRungConfig {
                    id: Some("cod-0".into()),
                    role: "coder".into(),
                    harness: "claude".into(),
                    provider: None,
                    protocol: Some("exec".into()),
                    model: Some("c0".into()),
                    reasoning: None,
                    brief_transport: Some("stdin".into()),
                    endpoint: None,
                    api_key_env: None,
                    command: vec!["true".into()],
                },
                ModelRungConfig {
                    id: Some("cod-1".into()),
                    role: "coder".into(),
                    harness: "gemini".into(),
                    provider: None,
                    protocol: Some("exec".into()),
                    model: Some("c1".into()),
                    reasoning: None,
                    brief_transport: Some("stdin".into()),
                    endpoint: None,
                    api_key_env: None,
                    command: vec!["true".into()],
                },
            ],
            rotate: BTreeMap::from([("advisor".into(), vec![1, 0])]),
            providers: BTreeMap::new(),
        };

        // advisor has rotate=[1, 0]: step 0 -> idx 1, step 1 -> idx 0, step 2 -> idx 1
        assert_eq!(select_rotated_rungs_for_step(&cfg, AgentRole::Advisor, 0, None).unwrap()[0].0, 1);
        assert_eq!(select_rotated_rungs_for_step(&cfg, AgentRole::Advisor, 1, None).unwrap()[0].0, 0);
        assert_eq!(select_rotated_rungs_for_step(&cfg, AgentRole::Advisor, 2, None).unwrap()[0].0, 1);

        // coder has no rotate entry: step wraps modulo ladder len (2)
        assert_eq!(select_rotated_rungs_for_step(&cfg, AgentRole::Coder, 0, None).unwrap()[0].0, 0);
        assert_eq!(select_rotated_rungs_for_step(&cfg, AgentRole::Coder, 1, None).unwrap()[0].0, 1);
        assert_eq!(select_rotated_rungs_for_step(&cfg, AgentRole::Coder, 2, None).unwrap()[0].0, 0);

        // Explicit --harness preserves B-c9e94d51 non-fallback
        assert_eq!(
            select_rotated_rungs_for_step(&cfg, AgentRole::Coder, 0, Some(AgentHarness::Grok))
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        // 2. models_set_rung selects 0-based index across role's filtered rungs (NOT rotate[role]),
        // maps built-in harnesses vs custom providers, refuses invalid inputs, and atomically pins.
        let ws = TempDir::new().unwrap();
        let home = TempDir::new().unwrap();
        let clock = SystemClock;
        let now = clock.now_unix_secs();
        let engine = RoEngine::init(
            ws.path(),
            "repo",
            Some("repo".into()),
            RepoCapabilities::default(),
            &clock,
        )
        .unwrap();
        let ks = EncryptedFileKeyStore::new(home.path().join(".ro/keys"), "pw");
        let pub_key = ks.generate_key("alice").unwrap();
        let mut policy = AuthorityPolicy {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            repo_id: "repo".into(),
            sod_mode: SoDMode::Regulated,
            trusted_approver_keys: BTreeMap::from([("alice".into(), pub_key)]),
            trusted_suite_issuer_keys: BTreeMap::new(),
            four_eyes_roles: BTreeMap::new(),
            policy_signature_hex: String::new(),
        };
        sign_authority_policy(&ks, "alice", &mut policy).unwrap();
        let verifier =
            AuthorityVerifier::from_home_dir(engine.store(), "repo", home.path(), &clock).unwrap();
        verifier.enable_regulated(&policy, true).unwrap();

        let sign_raw = |action: &str, subject: &str, payload: &str| {
            let dig = ro_authority::digest::compute_action_digest(action, subject, payload.as_bytes());
            let tok = sign_person_token(
                &ks,
                "alice",
                "alice",
                "lead",
                dig,
                now,
                now + 600,
                generate_nonce(),
            )
            .unwrap();
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(tok))
        };

        // Write & pin models.json with a custom provider + 2 advisor rungs (rotate=[1,0]) + 1 coder rung
        let mut init_cfg = cfg.clone();
        init_cfg.providers.insert(
            "custom-acp".into(),
            json!({
                "protocol": "acp",
                "command": "true",
                "permissions": { "read_only": "plan", "workspace_write": "accept-edits" },
                "usage": "acp"
            }),
        );
        let init_bytes = serde_json::to_vec_pretty(&init_cfg).unwrap();
        fs::write(ws.path().join(".ro/models.json"), &init_bytes).unwrap();
        let init_sha = compute_sha256_digest(&init_bytes);
        engine
            .config_pin(
                ConfigKind::Models,
                ".ro/models.json",
                "agent",
                home.path(),
                sign_raw("config.pin", "models", &init_sha),
            )
            .unwrap();

        // Out-of-range --rung fails with invalid_argument
        let err = models_set_rung(
            &engine,
            ".ro/models.json",
            "advisor",
            2,
            "claude",
            "new-m",
            None,
            None,
            "agent",
            home.path(),
            Some("alice"),
            ApprovalSubmission::InteractiveTty { approver_id: "alice".into() },
        )
        .unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");

        // Undeclared provider fails with invalid_argument
        let err = models_set_rung(
            &engine,
            ".ro/models.json",
            "advisor",
            0,
            "undeclared_prov",
            "new-m",
            None,
            None,
            "agent",
            home.path(),
            Some("alice"),
            ApprovalSubmission::InteractiveTty { approver_id: "alice".into() },
        )
        .unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");

        // Unknown protocol fails with invalid_argument
        let err = models_set_rung(
            &engine,
            ".ro/models.json",
            "advisor",
            0,
            "claude",
            "new-m",
            Some("grpc"),
            None,
            "agent",
            home.path(),
            Some("alice"),
            ApprovalSubmission::InteractiveTty { approver_id: "alice".into() },
        )
        .unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");

        // Update advisor rung 0 (filtered index 0, NOT rotate[advisor][0]=1!) to custom_acp + acp-v1
        let dig = models_set_action_digest("advisor", 0, "custom-acp", "model-x", Some("acp-v1"), Some("high"));
        let tok = sign_person_token(
            &ks, "alice", "alice", "lead", dig, now, now + 600, generate_nonce(),
        ).unwrap();
        let (updated, _pin, _rcpt) = models_set_rung(
            &engine,
            ".ro/models.json",
            "advisor",
            0,
            "custom-acp",
            "model-x",
            Some("acp-v1"),
            Some("high"),
            "agent",
            home.path(),
            Some("alice"),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(tok)),
        )
        .unwrap();
        assert_eq!(updated.id.as_deref(), Some("adv-0"));
        assert_eq!(updated.provider.as_deref(), Some("custom-acp"));
        assert_eq!(updated.model.as_deref(), Some("model-x"));
        assert_eq!(updated.protocol.as_deref(), Some("acp-v1"));
        assert_eq!(updated.reasoning.as_deref(), Some("high"));

        // Verify CON-04 pin updated cleanly and other rungs untouched
        let (reloaded, _) = load_and_validate_models_config(&engine, ".ro/models.json").unwrap();
        assert_eq!(reloaded.rungs[0].provider.as_deref(), Some("custom-acp"));
        assert_eq!(reloaded.rungs[1].model.as_deref(), Some("m1"));
        assert_eq!(reloaded.rungs[2].model.as_deref(), Some("c0"));

        // Built-in harness maps to harness=<PROV>, provider=None
        let dig2 = models_set_action_digest("advisor", 0, "gemini", "gemini-pro", Some("exec"), None);
        let tok2 = sign_person_token(
            &ks, "alice", "alice", "lead", dig2, now, now + 600, generate_nonce(),
        ).unwrap();
        let (updated2, _, _) = models_set_rung(
            &engine,
            ".ro/models.json",
            "advisor",
            0,
            "gemini",
            "gemini-pro",
            Some("exec"),
            None,
            "agent",
            home.path(),
            Some("alice"),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(tok2)),
        )
        .unwrap();
        assert_eq!(updated2.harness, "gemini");
        assert_eq!(updated2.provider, None);

        // 3. Read-only role workspace write aborts with readonly_harness_violation via CoreError::Exec
        #[cfg(unix)]
        {
            let (mut ro_cfg, _) = load_and_validate_models_config(&engine, ".ro/models.json").unwrap();
            // `touch rogue.txt` is NOT a shell wrapper and mutates workspace on Unix!
            ro_cfg.rungs[0].command = vec!["touch".into(), "rogue.txt".into()];
            ro_cfg.rungs[0].protocol = Some("exec".into());
            ro_cfg.rungs[0].brief_transport = Some("stdin".into());
            ro_cfg.rotate.remove("advisor");
            let ro_bytes = serde_json::to_vec_pretty(&ro_cfg).unwrap();
            fs::write(ws.path().join(".ro/models.json"), &ro_bytes).unwrap();
            let ro_sha = compute_sha256_digest(&ro_bytes);
            engine
                .config_pin(
                    ConfigKind::Models,
                    ".ro/models.json",
                    "agent",
                    home.path(),
                    sign_raw("config.pin", "models", &ro_sha),
                )
                .unwrap();

            let err = execute_acp_run(
                &engine,
                &AcpRunParams {
                    role: AgentRole::Advisor,
                    harness: None,
                    step: 0,
                    plan_id: None,
                    head_rev: None,
                    goal_id: None,
                    work_id: None,
                    brief: "inspect repo",
                    config_path: None,
                    endpoint: None,
                    api_key_env: None,
                    explicit_argv: &[],
                    check_readonly_tool: None,
                    check_readonly_cmd: None,
                    dry_run: false,
                },
            )
            .unwrap_err();
            assert_eq!(err.code_str(), "readonly_harness_violation");
            assert!(matches!(
                err,
                CliError::Core(ro_core::error::CoreError::Exec(
                    ExecError::ReadonlyHarnessViolation { .. }
                ))
            ));
        }

        // 4. --plan refused for coder role
        let plan_err = execute_acp_run(
            &engine,
            &AcpRunParams {
                role: AgentRole::Coder,
                harness: None,
                step: 0,
                plan_id: Some("PLAN-1"),
                head_rev: None,
                goal_id: None,
                work_id: None,
                brief: "work",
                config_path: None,
                endpoint: None,
                api_key_env: None,
                explicit_argv: &[],
                check_readonly_tool: None,
                check_readonly_cmd: None,
                dry_run: true,
            },
        )
        .unwrap_err();
        assert_eq!(plan_err.code_str(), "invalid_argument");
    }
}
