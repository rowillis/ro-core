//! Batch 2B Slice 4 (`O-de55f027`): multi-suite & backwards-compatible single-command
//! `.ro/tests.json` schema, deterministic targeted vs coarse suite resolution, commit-bound
//! `.ro/test-runs/` receipts, `test prune`, `test-paths` / `test-inputs`, `config set` repo
//! defaults in `.ro/repo.json`, and atomic `CON-01` + `CON-04` config write-and-pin helpers.
// governs: B-a5ec6a00

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use ro_authority::digest::compute_action_digest;
use ro_authority::verifier::{ApprovalRequest, ApprovalSubmission};
use ro_exec::config_pin::{
    compute_sha256_digest, ConfigKind, ConfigPinRecord, ConfigPinStore,
};
use ro_exec::runner::{validate_no_shell_wrapper, CommandSpec};
use ro_store::atomic::{atomic_write_bytes, atomic_write_json};
use ro_store::lock::DEFAULT_LOCK_TIMEOUT;
use ro_store::store::STORE_SCHEMA_VERSION;
use serde_json::{json, Value};
use suite_contracts::approval::{ApprovalProof, ApprovalReceipt};

use super::{read_json, RoEngine};
use crate::clock::now_iso8601;
use crate::error::CoreError;
use crate::traceability::{
    ensure_rel_path_within_workspace, path_matches_pattern, resolve_rel_path_within_workspace,
    validate_applies_to_pattern,
};
use crate::types::{
    ConfigSetKey, GoalDetail, PathSuiteMatch, RepoConfig, RepoDefaults, SuiteResolution,
    SuiteRunResult, TestPruneReport, TestRegistryEntry, TestRunReceiptFile, TestRunRecord,
    TestSuiteConfig, TestsConfigFile, DEFAULT_WORK_RETRY_LIMIT,
};

/// Built-in test-file glob patterns matching `gdd 32.1.3`.
pub const BUILTIN_TEST_PATTERNS: &[&str] = &[
    "**/*.test.*",
    "**/*.spec.*",
    "**/test/**",
    "**/tests/**",
    "**/__tests__/**",
    "**/fixtures/**",
    "**/*-test-support.*",
    "**/*.test-support.*",
];

/// Built-in excluded cache-folder globs matching `gdd 32.1.3`.
pub const BUILTIN_TEST_INPUT_EXCLUSIONS: &[&str] = &[
    "**/node_modules/.vite/**",
    "**/node_modules/.cache/**",
];

/// Validates that `argv` is non-empty, NUL-free, and does not wrap a shell executable,
/// returning `CoreError::InvalidArgument` on any violation.
pub fn validate_shell_free_argv(argv: &[String], context: &str) -> Result<(), CoreError> {
    if argv.is_empty() {
        return Err(CoreError::InvalidArgument {
            detail: format!("{context}: command array must not be empty"),
        });
    }
    if argv[0].trim().is_empty() {
        return Err(CoreError::InvalidArgument {
            detail: format!("{context}: executable in command[0] must not be empty"),
        });
    }
    let spec = CommandSpec::new(&argv[0], argv[1..].to_vec());
    validate_no_shell_wrapper(&spec).map_err(|err| CoreError::InvalidArgument {
        detail: format!("{context}: {err}"),
    })
}

fn validate_optional_env_var(val: Option<&str>, context: &str) -> Result<Option<String>, CoreError> {
    let Some(raw) = val else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.bytes().any(|b| b.is_ascii_whitespace() || b == b'=')
    {
        return Err(CoreError::InvalidArgument {
            detail: format!("{context}: invalid api_key_env {raw:?}"),
        });
    }
    Ok(Some(trimmed.to_string()))
}

/// Parses and strictly validates `.ro/tests.json`, accepting BOTH:
/// 1. Multi-suite schema: `{schema_version: "1.0", suites: [...], test_paths?: [...], test_inputs_exclude?: [...]}`
/// 2. Legacy backwards-compatible single-command schema: `{schema_version?: "1.0", command: [...], api_key_env?: ...}`
///
/// Rejects unknown keys, mixing `command` + `suites`, empty commands, shell-wrapped commands,
/// duplicate/empty suite IDs, or invalid globs with `CoreError::InvalidArgument`.
pub fn parse_tests_config_value(val: &Value, rel_path: &str) -> Result<TestsConfigFile, CoreError> {
    let obj = val.as_object().ok_or_else(|| CoreError::InvalidArgument {
        detail: format!("tests config {rel_path} must be a JSON object"),
    })?;

    let has_suites = obj.contains_key("suites");
    let has_command = obj.contains_key("command");

    if has_suites && has_command {
        return Err(CoreError::InvalidArgument {
            detail: format!(
                "tests config {rel_path} must not mix `command` and `suites` in the same file"
            ),
        });
    }
    if !has_suites && !has_command {
        return Err(CoreError::InvalidArgument {
            detail: format!(
                "tests config {rel_path} must declare either `suites` or `command`"
            ),
        });
    }

    if let Some(sv_val) = obj.get("schema_version") {
        let sv = sv_val.as_str().ok_or_else(|| CoreError::InvalidArgument {
            detail: format!("tests config {rel_path}: schema_version must be a string"),
        })?;
        if sv != STORE_SCHEMA_VERSION {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "tests config {rel_path}: unsupported schema_version {sv:?}; expected \"1.0\""
                ),
            });
        }
    }

    if has_command {
        const ALLOWED_LEGACY_KEYS: &[&str] = &["schema_version", "command", "api_key_env"];
        for key in obj.keys() {
            if !ALLOWED_LEGACY_KEYS.contains(&key.as_str()) {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "tests config {rel_path}: unrecognized field {key:?} in legacy single-command schema"
                    ),
                });
            }
        }
        let command: Vec<String> = serde_json::from_value(obj["command"].clone()).map_err(|e| {
            CoreError::InvalidArgument {
                detail: format!("tests config {rel_path}: invalid `command` array: {e}"),
            }
        })?;
        validate_shell_free_argv(&command, &format!("tests config {rel_path}"))?;
        let raw_api_key: Option<String> = match obj.get("api_key_env") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.clone()),
            Some(_) => {
                return Err(CoreError::InvalidArgument {
                    detail: format!("tests config {rel_path}: `api_key_env` must be string or null"),
                });
            }
        };
        let api_key_env =
            validate_optional_env_var(raw_api_key.as_deref(), &format!("tests config {rel_path}"))?;

        return Ok(TestsConfigFile {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            suites: vec![TestSuiteConfig {
                id: "default".to_string(),
                command,
                path_globs: vec!["**".to_string()],
                fallback_coarse: true,
                api_key_env,
            }],
            test_paths: Vec::new(),
            test_inputs_exclude: Vec::new(),
            normalized_from_legacy_single: true,
        });
    }

    // Multi-suite schema
    const ALLOWED_MULTI_KEYS: &[&str] = &[
        "schema_version",
        "suites",
        "test_paths",
        "test_inputs_exclude",
    ];
    for key in obj.keys() {
        if !ALLOWED_MULTI_KEYS.contains(&key.as_str()) {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "tests config {rel_path}: unrecognized field {key:?} in multi-suite schema"
                ),
            });
        }
    }
    if !obj.contains_key("schema_version") {
        return Err(CoreError::InvalidArgument {
            detail: format!("tests config {rel_path}: multi-suite schema requires `schema_version: \"1.0\"`"),
        });
    }

    let suites_raw = obj["suites"].as_array().ok_or_else(|| CoreError::InvalidArgument {
        detail: format!("tests config {rel_path}: `suites` must be a JSON array"),
    })?;
    if suites_raw.is_empty() {
        return Err(CoreError::InvalidArgument {
            detail: format!("tests config {rel_path}: `suites` must contain at least one suite"),
        });
    }

    let mut seen_ids = BTreeSet::new();
    let mut suites = Vec::with_capacity(suites_raw.len());
    for (idx, item) in suites_raw.iter().enumerate() {
        let mut suite: TestSuiteConfig = serde_json::from_value(item.clone()).map_err(|e| {
            CoreError::InvalidArgument {
                detail: format!("tests config {rel_path}: invalid suite[{idx}]: {e}"),
            }
        })?;
        let trimmed_id = suite.id.trim();
        if trimmed_id.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: format!("tests config {rel_path}: suite[{idx}].id must not be empty"),
            });
        }
        if !seen_ids.insert(trimmed_id.to_string()) {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "tests config {rel_path}: duplicate suite id {trimmed_id:?}"
                ),
            });
        }
        suite.id = trimmed_id.to_string();
        validate_shell_free_argv(
            &suite.command,
            &format!("tests config {rel_path} suite {:?}", suite.id),
        )?;
        suite.api_key_env = validate_optional_env_var(
            suite.api_key_env.as_deref(),
            &format!("tests config {rel_path} suite {:?}", suite.id),
        )?;
        if !suite.fallback_coarse && suite.path_globs.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "tests config {rel_path}: targeted suite {:?} must declare at least one pattern in `path_globs`",
                    suite.id
                ),
            });
        }
        let mut clean_globs = Vec::with_capacity(suite.path_globs.len());
        for g in &suite.path_globs {
            let trimmed = g.trim();
            validate_applies_to_pattern(trimmed)?;
            clean_globs.push(trimmed.to_string());
        }
        suite.path_globs = clean_globs;
        suites.push(suite);
    }

    let test_paths: Vec<String> = match obj.get("test_paths") {
        None => Vec::new(),
        Some(v) => serde_json::from_value(v.clone()).map_err(|e| CoreError::InvalidArgument {
            detail: format!("tests config {rel_path}: invalid `test_paths`: {e}"),
        })?,
    };
    let mut clean_test_paths = Vec::with_capacity(test_paths.len());
    for g in &test_paths {
        let trimmed = g.trim();
        validate_applies_to_pattern(trimmed)?;
        clean_test_paths.push(trimmed.to_string());
    }

    let test_inputs_exclude: Vec<String> = match obj.get("test_inputs_exclude") {
        None => Vec::new(),
        Some(v) => serde_json::from_value(v.clone()).map_err(|e| CoreError::InvalidArgument {
            detail: format!("tests config {rel_path}: invalid `test_inputs_exclude`: {e}"),
        })?,
    };
    let mut clean_excludes = Vec::with_capacity(test_inputs_exclude.len());
    for g in &test_inputs_exclude {
        let trimmed = g.trim();
        validate_applies_to_pattern(trimmed)?;
        clean_excludes.push(trimmed.to_string());
    }

    Ok(TestsConfigFile {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        suites,
        test_paths: clean_test_paths,
        test_inputs_exclude: clean_excludes,
        normalized_from_legacy_single: false,
    })
}

/// Serializes `TestsConfigFile` canonically in the multi-suite JSON format.
pub fn serialize_tests_config(cfg: &TestsConfigFile) -> Result<Vec<u8>, CoreError> {
    let payload = json!({
        "schema_version": STORE_SCHEMA_VERSION,
        "suites": cfg.suites,
        "test_paths": cfg.test_paths,
        "test_inputs_exclude": cfg.test_inputs_exclude,
    });
    let mut bytes = serde_json::to_vec_pretty(&payload).map_err(|e| CoreError::InvalidArgument {
        detail: format!("failed to serialize tests config: {e}"),
    })?;
    bytes.push(b'\n');
    Ok(bytes)
}

/// Returns combined effective test-file patterns (built-in + repository additions, deduped).
pub fn effective_test_paths(repo_patterns: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for p in BUILTIN_TEST_PATTERNS
        .iter()
        .copied()
        .chain(repo_patterns.iter().map(String::as_str))
    {
        if seen.insert(p.to_string()) {
            out.push(p.to_string());
        }
    }
    out
}

/// Returns combined effective test-input exclusion globs (built-in + repository additions, deduped).
pub fn effective_test_inputs_exclude(repo_excludes: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for p in BUILTIN_TEST_INPUT_EXCLUSIONS
        .iter()
        .copied()
        .chain(repo_excludes.iter().map(String::as_str))
    {
        if seen.insert(p.to_string()) {
            out.push(p.to_string());
        }
    }
    out
}

fn is_catchall_glob(glob: &str) -> bool {
    matches!(glob.trim(), "**" | "*" | "**/*")
}

/// Deterministically resolves changed workspace paths into targeted or coarse fallback suites.
///
/// Rules:
/// - Excluded cache paths (`BUILTIN_TEST_INPUT_EXCLUSIONS` ∪ `cfg.test_inputs_exclude`) never trigger suites.
/// - Non-excluded paths are matched against targeted (`!fallback_coarse`) suites first.
/// - Any non-excluded path that matches NO targeted suite, or explicitly matches a non-catchall
///   glob on a `fallback_coarse: true` suite (such as `Cargo.toml` / `Cargo.lock`), triggers coarse
///   fallback.
/// - If `changed_paths` has zero non-excluded paths (e.g. brand-new goal with no changed files yet)
///   or coarse fallback was triggered, all `fallback_coarse: true` suites are selected (or all suites
///   if none are marked `fallback_coarse`).
/// - Otherwise (`mode == "targeted"`), ONLY the matched targeted suites are selected in config order.
pub fn resolve_test_suites(cfg: &TestsConfigFile, changed_paths: &[String]) -> SuiteResolution {
    let eff_test_paths = effective_test_paths(&cfg.test_paths);
    let eff_excludes = effective_test_inputs_exclude(&cfg.test_inputs_exclude);

    let mut normalized_paths: BTreeSet<String> = BTreeSet::new();
    for raw in changed_paths {
        let norm = raw.replace('\\', "/");
        let trimmed = norm.trim().trim_start_matches("./").trim_start_matches('/');
        if !trimmed.is_empty() {
            normalized_paths.insert(trimmed.to_string());
        }
    }

    let mut excluded_paths = Vec::new();
    let mut coarse_trigger_paths = Vec::new();
    let mut matched_targeted_ids = BTreeSet::new();
    let mut per_path = Vec::new();
    let mut active_path_count = 0usize;

    for path in normalized_paths {
        let is_test_file = eff_test_paths
            .iter()
            .any(|pat| path_matches_pattern(&path, pat));
        let excluded_from_inputs = eff_excludes
            .iter()
            .any(|pat| path_matches_pattern(&path, pat));
        if excluded_from_inputs {
            excluded_paths.push(path.clone());
            per_path.push(PathSuiteMatch {
                path,
                matched_suites: Vec::new(),
                is_test_file,
                excluded_from_inputs: true,
                triggered_coarse_fallback: false,
            });
            continue;
        }

        active_path_count += 1;
        let mut matched_targeted = Vec::new();
        let mut matched_specific_coarse = false;

        for suite in &cfg.suites {
            if !suite.fallback_coarse {
                if suite
                    .path_globs
                    .iter()
                    .any(|g| path_matches_pattern(&path, g))
                {
                    matched_targeted.push(suite.id.clone());
                    matched_targeted_ids.insert(suite.id.clone());
                }
            } else if suite
                .path_globs
                .iter()
                .any(|g| !is_catchall_glob(g) && path_matches_pattern(&path, g))
            {
                matched_specific_coarse = true;
            }
        }

        let triggered_coarse = matched_targeted.is_empty() || matched_specific_coarse;
        if triggered_coarse {
            coarse_trigger_paths.push(path.clone());
        }
        per_path.push(PathSuiteMatch {
            path,
            matched_suites: matched_targeted,
            is_test_file,
            excluded_from_inputs: false,
            triggered_coarse_fallback: triggered_coarse,
        });
    }

    let use_coarse = active_path_count == 0 || !coarse_trigger_paths.is_empty();
    let selected_suites = if use_coarse {
        let coarse_only: Vec<TestSuiteConfig> = cfg
            .suites
            .iter()
            .filter(|s| s.fallback_coarse)
            .cloned()
            .collect();
        if coarse_only.is_empty() {
            cfg.suites.clone()
        } else {
            coarse_only
        }
    } else {
        cfg.suites
            .iter()
            .filter(|s| matched_targeted_ids.contains(&s.id))
            .cloned()
            .collect()
    };

    SuiteResolution {
        mode: if use_coarse { "coarse" } else { "targeted" }.to_string(),
        coarse_fallback: use_coarse,
        coarse_trigger_paths,
        excluded_paths,
        selected_suites,
        per_path,
    }
}

/// Validates that an explicit `--approver` flag, if given alongside a cryptographic proof,
/// matches the proof's `approver_id` so mismatched claims fail closed.
pub fn validate_approver_matches_submission(
    explicit_approver: Option<&str>,
    submission: &ApprovalSubmission,
) -> Result<(), CoreError> {
    let Some(expected) = explicit_approver.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    if let ApprovalSubmission::Proof(proof) = submission {
        let proof_approver = match proof {
            ApprovalProof::PersonSigned(tok) => tok.approver_id.as_str(),
            ApprovalProof::SuiteSession(tok) => tok.claims.approver_id.as_str(),
            ApprovalProof::TtyInteractiveAck { approver_id, .. } => approver_id.as_str(),
        };
        if proof_approver != expected {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "--approver {expected:?} does not match approval proof approver_id {proof_approver:?}"
                ),
            });
        }
    }
    Ok(())
}

/// Computes canonical `CON-01` action digest for `ro config set`.
pub fn config_set_action_digest(key: ConfigSetKey, canonical_value: &str) -> String {
    compute_action_digest("config.set", key.as_str(), canonical_value.as_bytes())
}

/// Computes canonical `CON-01` action digest for `ro models set`.
pub fn models_set_action_digest(
    role: &str,
    rung_index: usize,
    provider: &str,
    model: &str,
    protocol: Option<&str>,
    reasoning: Option<&str>,
) -> String {
    let payload = format!(
        "{rung_index}:{provider}:{model}:{}:{}",
        protocol.unwrap_or(""),
        reasoning.unwrap_or("")
    );
    compute_action_digest("models.set", role, payload.as_bytes())
}

/// Computes canonical `CON-01` action digest for `ro test-inputs set`.
pub fn test_inputs_set_action_digest(cfg_path: &str, adds: &[String], removes: &[String]) -> String {
    let payload = format!("add={};remove={}", adds.join(","), removes.join(","));
    compute_action_digest("test_inputs.set", cfg_path, payload.as_bytes())
}

/// Computes canonical `CON-01` action digest for `ro test-paths set`.
pub fn test_paths_set_action_digest(cfg_path: &str, adds: &[String], removes: &[String]) -> String {
    let payload = format!("add={};remove={}", adds.join(","), removes.join(","));
    compute_action_digest("test_paths.set", cfg_path, payload.as_bytes())
}

/// Reads repo defaults from `.ro/repo.json` (returning default empty struct if absent/unreadable).
pub(crate) fn read_repo_defaults_in(ro_dir: &Path) -> RepoDefaults {
    let repo_path = ro_dir.join("repo.json");
    read_json::<RepoConfig>(&repo_path)
        .map(|cfg| cfg.defaults)
        .unwrap_or_default()
}

pub(crate) fn effective_require_test_registry_in(ro_dir: &Path, detail: &GoalDetail) -> bool {
    if let Some(v) = detail.require_test_registry {
        return v;
    }
    read_repo_defaults_in(ro_dir)
        .require_test_registry
        .unwrap_or(true)
}

pub(crate) fn effective_require_certification_in(ro_dir: &Path, detail: &GoalDetail) -> bool {
    if let Some(v) = detail.require_certification {
        return v;
    }
    read_repo_defaults_in(ro_dir)
        .require_certification
        .unwrap_or(true)
}

fn test_runs_dir(ro_dir: &Path) -> PathBuf {
    ro_dir.join("test-runs")
}

fn load_all_test_run_receipts(ro_dir: &Path) -> Result<Vec<(PathBuf, TestRunReceiptFile)>, CoreError> {
    let dir = test_runs_dir(ro_dir);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let rec: TestRunReceiptFile = read_json(&path)?;
        entries.push((path, rec));
    }
    entries.sort_by(|a, b| {
        (a.1.sequence, a.1.executed_at.as_str(), a.1.receipt_id.as_str())
            .cmp(&(b.1.sequence, b.1.executed_at.as_str(), b.1.receipt_id.as_str()))
    });
    Ok(entries)
}

impl<'a> RoEngine<'a> {
    /// Returns the effective default work retry limit from `.ro/repo.json` (`default_retry_limit`),
    /// falling back to `DEFAULT_WORK_RETRY_LIMIT` (3).
    pub fn effective_default_retry_limit(&self) -> u32 {
        self.repo_config()
            .ok()
            .and_then(|cfg| cfg.defaults.default_retry_limit)
            .unwrap_or(DEFAULT_WORK_RETRY_LIMIT)
    }

    /// Collects normalized changed workspace paths recorded on `goal_id` (falling back to work item
    /// planned `paths` when `changed_paths` is empty across all work items).
    pub fn goal_changed_paths(&self, goal_id: &str) -> Result<Vec<String>, CoreError> {
        let view = self.goal_get(goal_id)?;
        let mut paths = BTreeSet::new();
        for w in &view.detail.work_items {
            for p in &w.changed_paths {
                paths.insert(p.clone());
            }
        }
        if paths.is_empty() {
            for w in &view.detail.work_items {
                for p in &w.paths {
                    paths.insert(p.clone());
                }
            }
        }
        Ok(paths.into_iter().collect())
    }

    /// Updates a repository default in `.ro/repo.json` under live `CON-01` human proof without
    /// introducing any new `ConfigKind` (`B-69609a91`).
    pub fn config_set(
        &self,
        raw_key: &str,
        raw_value: &str,
        actor: &str,
        home_dir: &Path,
        explicit_approver: Option<&str>,
        approval: ApprovalSubmission,
    ) -> Result<(RepoConfig, ApprovalReceipt), CoreError> {
        let key = ConfigSetKey::parse(raw_key)?;
        let trimmed_val = raw_value.trim();

        enum ParsedConfigValue {
            RetryLimit(u32),
            MaxRunSteps(usize),
            RequireCertification(bool),
            RequireTestRegistry(bool),
        }

        let (parsed, canonical_value) = match key {
            ConfigSetKey::DefaultRetryLimit => {
                let n: u32 = trimmed_val.parse().map_err(|_| CoreError::InvalidArgument {
                    detail: format!(
                        "invalid value {raw_value:?} for default_retry_limit; expected positive integer >= 1"
                    ),
                })?;
                if n == 0 {
                    return Err(CoreError::InvalidArgument {
                        detail: "default_retry_limit must be at least 1".to_string(),
                    });
                }
                (ParsedConfigValue::RetryLimit(n), n.to_string())
            }
            ConfigSetKey::MaxRunSteps => {
                let n: usize = trimmed_val.parse().map_err(|_| CoreError::InvalidArgument {
                    detail: format!(
                        "invalid value {raw_value:?} for max_run_steps; expected positive integer >= 1"
                    ),
                })?;
                if n == 0 {
                    return Err(CoreError::InvalidArgument {
                        detail: "max_run_steps must be at least 1".to_string(),
                    });
                }
                (ParsedConfigValue::MaxRunSteps(n), n.to_string())
            }
            ConfigSetKey::RequireCertification => match trimmed_val {
                "true" => (
                    ParsedConfigValue::RequireCertification(true),
                    "true".to_string(),
                ),
                "false" => (
                    ParsedConfigValue::RequireCertification(false),
                    "false".to_string(),
                ),
                _ => {
                    return Err(CoreError::InvalidArgument {
                        detail: format!(
                            "invalid value {raw_value:?} for require_certification; expected true or false"
                        ),
                    });
                }
            },
            ConfigSetKey::RequireTestRegistry => match trimmed_val {
                "true" => (
                    ParsedConfigValue::RequireTestRegistry(true),
                    "true".to_string(),
                ),
                "false" => (
                    ParsedConfigValue::RequireTestRegistry(false),
                    "false".to_string(),
                ),
                _ => {
                    return Err(CoreError::InvalidArgument {
                        detail: format!(
                            "invalid value {raw_value:?} for require_test_registry; expected true or false"
                        ),
                    });
                }
            },
        };

        validate_approver_matches_submission(explicit_approver, &approval)?;

        let action_digest = config_set_action_digest(key, &canonical_value);
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: format!("Set repo default {}={}", key.as_str(), canonical_value),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let repo_path = self.store.ro_dir().join("repo.json");
        let mut cfg: RepoConfig = read_json(&repo_path)?;
        match parsed {
            ParsedConfigValue::RetryLimit(n) => cfg.defaults.default_retry_limit = Some(n),
            ParsedConfigValue::MaxRunSteps(n) => cfg.defaults.max_run_steps = Some(n),
            ParsedConfigValue::RequireCertification(b) => {
                cfg.defaults.require_certification = Some(b)
            }
            ParsedConfigValue::RequireTestRegistry(b) => {
                cfg.defaults.require_test_registry = Some(b)
            }
        }
        cfg.updated_at = now_iso8601(self.clock);
        cfg.validate()?;
        atomic_write_json(&repo_path, &cfg)?;
        Ok((cfg, receipt))
    }

    /// Atomically writes a workspace execution config (`tests` or `models`) and updates its
    /// `CON-04` SHA-256 pin in `.ro/config-pins.json` under live `CON-01` human proof.
    #[allow(clippy::too_many_arguments)]
    pub fn write_and_pin_config(
        &self,
        kind: ConfigKind,
        config_rel_path: &str,
        new_bytes: &[u8],
        action: &str,
        subject: &str,
        payload: &str,
        summary: &str,
        actor: &str,
        home_dir: &Path,
        explicit_approver: Option<&str>,
        approval: ApprovalSubmission,
    ) -> Result<(ConfigPinRecord, ApprovalReceipt), CoreError> {
        ensure_rel_path_within_workspace(&self.workspace_root, config_rel_path)?;
        validate_approver_matches_submission(explicit_approver, &approval)?;

        let action_digest = compute_action_digest(action, subject, payload.as_bytes());
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: summary.to_string(),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let target_abs = resolve_rel_path_within_workspace(&self.workspace_root, config_rel_path)?;
        atomic_write_bytes(&target_abs, new_bytes)?;

        let sha256 = compute_sha256_digest(new_bytes);
        let pin_store_path = self.store.ro_dir().join("config-pins.json");
        let mut store = if pin_store_path.is_file() {
            ConfigPinStore::load_from_file(&pin_store_path)?
        } else {
            ConfigPinStore::new()
        };
        let record = ConfigPinRecord {
            kind,
            path: config_rel_path.to_string(),
            sha256,
            approval_receipt_id: receipt.receipt_id.clone(),
            approved_by: receipt.approver_id.clone(),
            pinned_at: now_iso8601(self.clock),
        };
        store.insert(record.clone())?;
        store.save_to_file(&pin_store_path)?;
        Ok((record, receipt))
    }

    /// Upserts a shell-free test registry entry on `goal_id`, deduplicating by `(pattern, command)`.
    pub fn test_registry_upsert(
        &self,
        goal_id: &str,
        pattern: &str,
        command: Vec<String>,
        covers_behaviors: Vec<String>,
        actor: &str,
    ) -> Result<(TestRegistryEntry, bool), CoreError> {
        let trimmed_pat = pattern.trim();
        validate_applies_to_pattern(trimmed_pat)?;
        validate_shell_free_argv(&command, "test registry configure")?;

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let _goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        if let Some(existing) = detail
            .test_registry
            .iter_mut()
            .find(|e| e.pattern == trimmed_pat && e.command == command)
        {
            for cov in covers_behaviors {
                if !existing.covers_behaviors.contains(&cov) {
                    existing.covers_behaviors.push(cov);
                }
            }
            let updated = existing.clone();
            self.write_goal_detail(&detail)?;
            return Ok((updated, false));
        }
        let id = detail.next_id("TEST");
        let entry = TestRegistryEntry {
            id: id.clone(),
            pattern: trimmed_pat.to_string(),
            command,
            covers_behaviors,
        };
        detail.test_registry.push(entry.clone());
        self.emit_event(
            &mut detail,
            "test.registered",
            actor,
            json!({ "test_id": id, "pattern": trimmed_pat }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok((entry, true))
    }

    /// Writes a commit-bound test-run receipt under `.ro/test-runs/<receipt_id>.json` and, when
    /// `goal_id` is `Some`, records the corresponding `TestRunRecord` (and optionally syncs
    /// executed suites into the goal's `test_registry`).
    #[allow(clippy::too_many_arguments)]
    pub fn test_record_run_receipt(
        &self,
        kind: &str,
        goal_id: Option<&str>,
        suites: Vec<SuiteRunResult>,
        dirty: bool,
        commit_sha: Option<String>,
        actor: &str,
        sync_registry_suites: Option<&[TestSuiteConfig]>,
    ) -> Result<(TestRunReceiptFile, Option<TestRunRecord>), CoreError> {
        let passed = !suites.is_empty() && suites.iter().all(|s| s.passed);
        let executed_at = now_iso8601(self.clock);

        // Lock ordering: .goal.lock -> .store.lock
        let _goal_lock = match goal_id {
            Some(gid) => Some(self.acquire_goal_lock_existing(gid)?),
            None => None,
        };
        if let Some(gid) = goal_id {
            let _ = self.store.read_goal(gid)?;
        }
        let (receipt, receipt_id, summary) = {
            let _store_lock = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;

            let dir = test_runs_dir(self.store.ro_dir());
            fs::create_dir_all(&dir)?;
            let existing = load_all_test_run_receipts(self.store.ro_dir())?;
            let next_seq = existing
                .iter()
                .map(|(_, r)| r.sequence)
                .max()
                .unwrap_or(0)
                .saturating_add(1);
            let receipt_id = format!("TR-{next_seq:06}");
            let is_standing = goal_id.is_some() && passed && !dirty;

            // If this is a new clean passing receipt for `goal_id`, demote older standing markers for that goal.
            if is_standing {
                for (path, mut old_rec) in existing {
                    if old_rec.goal_id.as_deref() == goal_id && old_rec.close_gate_standing {
                        old_rec.close_gate_standing = false;
                        atomic_write_json(&path, &old_rec)?;
                    }
                }
            }

            let summary = suites
                .iter()
                .map(|s| format!("{}:exit={:?}:passed={}", s.suite_id, s.exit_code, s.passed))
                .collect::<Vec<_>>()
                .join("; ");

            let receipt = TestRunReceiptFile {
                schema_version: STORE_SCHEMA_VERSION.to_string(),
                receipt_id: receipt_id.clone(),
                kind: kind.to_string(),
                goal_id: goal_id.map(str::to_string),
                passed,
                dirty,
                commit_sha: commit_sha.clone(),
                executed_at: executed_at.clone(),
                sequence: next_seq,
                close_gate_standing: is_standing,
                suites,
            };
            let receipt_path = dir.join(format!("{receipt_id}.json"));
            atomic_write_json(&receipt_path, &receipt)?;
            (receipt, receipt_id, summary)
        };

        let goal_run = if let Some(gid) = goal_id {
            let mut detail = self.read_goal_detail(gid)?;
            if let Some(suite_defs) = sync_registry_suites {
                for s in suite_defs {
                    let pattern = if s.path_globs.is_empty() {
                        "**".to_string()
                    } else {
                        s.path_globs.join(",")
                    };
                    let exists = detail
                        .test_registry
                        .iter()
                        .any(|e| e.pattern == pattern && e.command == s.command);
                    if !exists {
                        let tid = detail.next_id("TEST");
                        detail.test_registry.push(TestRegistryEntry {
                            id: tid,
                            pattern,
                            command: s.command.clone(),
                            covers_behaviors: Vec::new(),
                        });
                    }
                }
            }
            let rec = TestRunRecord {
                run_id: receipt_id.clone(),
                passed,
                dirty,
                commit_sha,
                executed_at,
                summary,
            };
            detail.test_runs.push(rec.clone());
            self.emit_event(
                &mut detail,
                "test.run_recorded",
                actor,
                json!({
                    "run_id": receipt_id,
                    "kind": kind,
                    "passed": passed,
                    "dirty": dirty,
                }),
            )?;
            self.write_goal_detail(&detail)?;
            Some(rec)
        } else {
            None
        };

        Ok((receipt, goal_run))
    }

    /// Loads the newest whole-suite (`all` or `rerun_failed`) receipt in `.ro/test-runs/`,
    /// optionally scoped to `goal_id`.
    pub fn test_load_newest_whole_suite_run(
        &self,
        goal_id: Option<&str>,
    ) -> Result<Option<TestRunReceiptFile>, CoreError> {
        if let Some(gid) = goal_id {
            let _ = self.store.read_goal(gid)?;
        }
        let all = load_all_test_run_receipts(self.store.ro_dir())?;
        let newest = all
            .into_iter()
            .map(|(_, r)| r)
            .filter(|r| matches!(r.kind.as_str(), "all" | "rerun_failed"))
            .filter(|r| goal_id.is_none() || r.goal_id.as_deref() == goal_id)
            .last();
        Ok(newest)
    }

    /// Prunes superseded test-run receipt files under `.ro/test-runs/` while retaining:
    /// - each goal's (and repo-level `None`'s) newest run receipt, and
    /// - any standing close-gate receipt (newest clean passing receipt per goal, `close_gate_standing`,
    ///   or the receipt currently referenced by `detail.test_runs.last()`).
    ///
    /// Writes/deletes nothing when `dry_run == true`.
    pub fn test_prune(
        &self,
        goal_id: Option<&str>,
        dry_run: bool,
    ) -> Result<TestPruneReport, CoreError> {
        if let Some(gid) = goal_id {
            let _ = self.store.read_goal(gid)?;
        }
        let _store_lock = if dry_run {
            None
        } else {
            Some(self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?)
        };

        let all = load_all_test_run_receipts(self.store.ro_dir())?;
        let mut by_scope: BTreeMap<Option<String>, Vec<(PathBuf, TestRunReceiptFile)>> =
            BTreeMap::new();
        for (path, rec) in all {
            if let Some(filter_gid) = goal_id {
                if rec.goal_id.as_deref() != Some(filter_gid) {
                    continue;
                }
            }
            by_scope.entry(rec.goal_id.clone()).or_default().push((path, rec));
        }

        let mut to_delete: Vec<(PathBuf, String)> = Vec::new();
        let mut retained = Vec::new();

        for (scope_gid, group) in by_scope {
            // `group` is already sorted chronologically by (sequence, executed_at, receipt_id).
            let mut keep_ids = BTreeSet::new();
            if let Some((_, newest)) = group.last() {
                keep_ids.insert(newest.receipt_id.clone());
            }
            // Retain newest clean passing receipt in this scope (standing close-gate receipt).
            if let Some((_, newest_clean_pass)) = group
                .iter()
                .rev()
                .find(|(_, r)| r.passed && !r.dirty)
            {
                keep_ids.insert(newest_clean_pass.receipt_id.clone());
            }
            // Retain any receipt explicitly flagged standing or referenced by goal's latest test_run.
            if let Some(ref gid) = scope_gid {
                if let Ok(detail) = self.read_goal_detail(gid) {
                    if let Some(latest_goal_run) = detail.test_runs.last() {
                        keep_ids.insert(latest_goal_run.run_id.clone());
                    }
                    if let Some(latest_clean_goal_run) = detail
                        .test_runs
                        .iter()
                        .rev()
                        .find(|r| r.passed && !r.dirty)
                    {
                        keep_ids.insert(latest_clean_goal_run.run_id.clone());
                    }
                }
            }
            for (_, r) in &group {
                if r.close_gate_standing {
                    keep_ids.insert(r.receipt_id.clone());
                }
            }

            for (path, rec) in group {
                if keep_ids.contains(&rec.receipt_id) {
                    retained.push(rec.receipt_id);
                } else {
                    to_delete.push((path, rec.receipt_id));
                }
            }
        }

        retained.sort();
        to_delete.sort_by(|a, b| a.1.cmp(&b.1));

        if dry_run {
            return Ok(TestPruneReport {
                dry_run: true,
                goal_id: goal_id.map(str::to_string),
                deleted: Vec::new(),
                would_delete: to_delete.into_iter().map(|(_, id)| id).collect(),
                retained,
            });
        }

        let mut deleted = Vec::with_capacity(to_delete.len());
        for (path, id) in to_delete {
            fs::remove_file(&path)?;
            deleted.push(id);
        }

        Ok(TestPruneReport {
            dry_run: false,
            goal_id: goal_id.map(str::to_string),
            deleted,
            would_delete: Vec::new(),
            retained,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::FixedClock;
    use crate::engine::CreateGoalInput;
    use crate::types::RepoCapabilities;
    use ro_authority::keystore::{
        generate_nonce, sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
    };
    use ro_authority::verifier::AuthorityVerifier;
    use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
    use suite_contracts::CONTRACT_SCHEMA_VERSION;
    use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
    use tempfile::TempDir;

    fn make_multi_suite_json() -> Value {
        json!({
            "schema_version": "1.0",
            "suites": [
                {
                    "id": "core",
                    "command": ["cargo", "test", "--offline", "-p", "ro-core"],
                    "path_globs": ["crates/ro-core/**"],
                    "fallback_coarse": false,
                    "api_key_env": null
                },
                {
                    "id": "cli",
                    "command": ["cargo", "test", "--offline", "-p", "ro-cli"],
                    "path_globs": ["crates/ro-cli/**"],
                    "fallback_coarse": false,
                    "api_key_env": null
                },
                {
                    "id": "workspace",
                    "command": ["cargo", "test", "--offline", "--workspace"],
                    "path_globs": ["Cargo.toml", "Cargo.lock", "**"],
                    "fallback_coarse": true,
                    "api_key_env": null
                }
            ],
            "test_paths": ["crates/**/fixtures/**"],
            "test_inputs_exclude": ["**/target/.tmp-cache/**"]
        })
    }

    #[test]
    fn tests_json_accepts_multi_suite_and_legacy_single_command_and_refuses_invalid_forms() {
        // 1. Multi-suite schema parses cleanly
        let parsed = parse_tests_config_value(&make_multi_suite_json(), ".ro/tests.json")
            .expect("multi-suite schema parses");
        assert!(!parsed.normalized_from_legacy_single);
        assert_eq!(parsed.suites.len(), 3);
        assert_eq!(parsed.test_paths, vec!["crates/**/fixtures/**"]);
        assert_eq!(parsed.test_inputs_exclude, vec!["**/target/.tmp-cache/**"]);

        // 2. Legacy single-command schema normalizes into a single coarse default suite
        let legacy = json!({
            "schema_version": "1.0",
            "command": ["cargo", "test", "--offline"],
            "api_key_env": null
        });
        let legacy_parsed = parse_tests_config_value(&legacy, ".ro/tests.json")
            .expect("legacy single-command parses");
        assert!(legacy_parsed.normalized_from_legacy_single);
        assert_eq!(legacy_parsed.suites.len(), 1);
        assert_eq!(legacy_parsed.suites[0].id, "default");
        assert!(legacy_parsed.suites[0].fallback_coarse);
        assert_eq!(legacy_parsed.suites[0].path_globs, vec!["**"]);

        // Legacy without schema_version also accepted
        let legacy_no_ver = json!({ "command": ["cargo", "test"] });
        assert!(parse_tests_config_value(&legacy_no_ver, ".ro/tests.json").is_ok());

        // 3. Closed rejections -> invalid_argument
        let bad_cases = [
            // Mixed command + suites
            json!({
                "schema_version": "1.0",
                "command": ["cargo", "test"],
                "suites": [{ "id": "a", "command": ["cargo", "test"], "path_globs": ["**"], "fallback_coarse": true }]
            }),
            // Unknown top-level key in multi-suite
            json!({
                "schema_version": "1.0",
                "suites": [{ "id": "a", "command": ["cargo", "test"], "path_globs": ["**"], "fallback_coarse": true }],
                "bogus": 123
            }),
            // Unknown top-level key in legacy
            json!({
                "schema_version": "1.0",
                "command": ["cargo", "test"],
                "extra": true
            }),
            // Empty command
            json!({ "schema_version": "1.0", "command": [] }),
            // Shell-wrapped command (sh -c)
            json!({ "schema_version": "1.0", "command": ["sh", "-c", "cargo test"] }),
            // Shell-wrapped command in suite (bash -c)
            json!({
                "schema_version": "1.0",
                "suites": [{ "id": "a", "command": ["bash", "-c", "echo hi"], "path_globs": ["**"], "fallback_coarse": true }]
            }),
            // Empty suites array
            json!({ "schema_version": "1.0", "suites": [] }),
            // Duplicate suite id
            json!({
                "schema_version": "1.0",
                "suites": [
                    { "id": "dup", "command": ["cargo", "test", "-p", "a"], "path_globs": ["a/**"], "fallback_coarse": false },
                    { "id": "dup", "command": ["cargo", "test", "-p", "b"], "path_globs": ["b/**"], "fallback_coarse": false }
                ]
            }),
        ];
        for (i, bad) in bad_cases.iter().enumerate() {
            let err = parse_tests_config_value(bad, ".ro/tests.json")
                .expect_err(&format!("bad case {i} should fail"));
            assert_eq!(err.code_str(), "invalid_argument", "case {i}: {err}");
        }
    }

    #[test]
    fn resolve_test_suites_distinguishes_targeted_vs_coarse_and_honors_exclusions() {
        let cfg = parse_tests_config_value(&make_multi_suite_json(), ".ro/tests.json").unwrap();

        // Single crate change -> targeted core only
        let r1 = resolve_test_suites(&cfg, &["crates/ro-core/src/engine.rs".into()]);
        assert_eq!(r1.mode, "targeted");
        assert!(!r1.coarse_fallback);
        assert_eq!(
            r1.selected_suites.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["core"]
        );

        // Excluded cache file alongside core file -> still targeted core only
        let r2 = resolve_test_suites(
            &cfg,
            &[
                "crates/ro-core/src/engine.rs".into(),
                "web/node_modules/.vite/deps.js".into(),
                "crates/ro-core/target/.tmp-cache/blob".into(),
            ],
        );
        assert_eq!(r2.mode, "targeted");
        assert!(!r2.coarse_fallback);
        assert_eq!(r2.excluded_paths.len(), 2);
        assert_eq!(
            r2.selected_suites.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["core"]
        );

        // Coarse-only trigger (Cargo.toml) -> coarse fallback
        let r3 = resolve_test_suites(
            &cfg,
            &["crates/ro-core/src/engine.rs".into(), "Cargo.toml".into()],
        );
        assert_eq!(r3.mode, "coarse");
        assert!(r3.coarse_fallback);
        assert_eq!(r3.coarse_trigger_paths, vec!["Cargo.toml"]);
        assert_eq!(
            r3.selected_suites.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["workspace"]
        );
    }

    #[test]
    fn test_prune_retains_newest_and_standing_close_gate_receipt_and_dry_run_writes_nothing() {
        let ws = TempDir::new().unwrap();
        let home = TempDir::new().unwrap();
        let clock = FixedClock::new(1_796_220_000);
        let engine = RoEngine::init(
            ws.path(),
            "repo",
            Some("repo".into()),
            RepoCapabilities::default(),
            &clock,
        )
        .unwrap();
        let ks = EncryptedFileKeyStore::new(home.path().join(".ro/keys"), "pw".to_string());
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
        let verifier = AuthorityVerifier::from_home_dir(engine.store(), "repo", home.path(), &clock).unwrap();
        verifier.enable_regulated(&policy, true).unwrap();

        let area = engine.area_add("AREA-1", "Area 1", "").unwrap();
        let out = engine
            .outcome_add("O-1", "Outcome 1", Some(area.id), vec![])
            .unwrap();
        let out_dig = compute_action_digest("outcome.confirm", &out.id, out.id.as_bytes());
        let out_tok = sign_person_token(
            &ks, "alice", "alice", "lead", out_dig, 1_796_220_000, 1_796_220_600, generate_nonce(),
        ).unwrap();
        engine
            .outcome_confirm(&out.id, "agent", home.path(), ApprovalSubmission::Proof(ApprovalProof::PersonSigned(out_tok)))
            .unwrap();
        engine
            .goal_create(CreateGoalInput {
                goal_id: "GOAL-1".into(),
                title: "Goal 1".into(),
                outcome_id: out.id,
                criteria: vec!["c1".into()],
                constraints: vec![],
                provenance: GoalProvenance {
                    kind: GoalProvenanceKind::Unlinked,
                    deliverable_ref: None,
                    tracker_ref: None,
                    accountable_owner: "alice".into(),
                    break_glass_reason: Some("test".into()),
                    reconciliation_ref: None,
                },
                handoff: None,
                actor: "test".into(),
            })
            .unwrap();

        let pass_suite = vec![SuiteRunResult {
            suite_id: "core".into(),
            command: vec!["true".into()],
            exit_code: Some(0),
            passed: true,
            stdout: String::new(),
            stderr: String::new(),
        }];
        let fail_suite = vec![SuiteRunResult {
            suite_id: "core".into(),
            command: vec!["false".into()],
            exit_code: Some(1),
            passed: false,
            stdout: String::new(),
            stderr: String::new(),
        }];

        // TR-000001: old clean pass (superseded by TR-000002)
        let (r1, _) = engine
            .test_record_run_receipt("targeted", Some("GOAL-1"), pass_suite.clone(), false, Some("aaa".into()), "test", None)
            .unwrap();
        // TR-000002: newer clean pass (standing close-gate receipt)
        let (r2, _) = engine
            .test_record_run_receipt("targeted", Some("GOAL-1"), pass_suite, false, Some("bbb".into()), "test", None)
            .unwrap();
        // TR-000003: newest run is a dirty failure (retained as newest, while TR-000002 stays as standing close-gate!)
        let (r3, _) = engine
            .test_record_run_receipt("targeted", Some("GOAL-1"), fail_suite, true, Some("bbb".into()), "test", None)
            .unwrap();

        let dry = engine.test_prune(Some("GOAL-1"), true).unwrap();
        assert!(dry.dry_run);
        assert!(dry.deleted.is_empty());
        assert_eq!(dry.would_delete, vec![r1.receipt_id.clone()]);
        assert!(dry.retained.contains(&r2.receipt_id));
        assert!(dry.retained.contains(&r3.receipt_id));
        // Dry run wrote nothing: r1 file still exists!
        assert!(ws.path().join(".ro/test-runs").join(format!("{}.json", r1.receipt_id)).is_file());

        let pruned = engine.test_prune(Some("GOAL-1"), false).unwrap();
        assert!(!pruned.dry_run);
        assert_eq!(pruned.deleted, vec![r1.receipt_id.clone()]);
        assert!(!ws.path().join(".ro/test-runs").join(format!("{}.json", r1.receipt_id)).exists());
        assert!(ws.path().join(".ro/test-runs").join(format!("{}.json", r2.receipt_id)).is_file());
        assert!(ws.path().join(".ro/test-runs").join(format!("{}.json", r3.receipt_id)).is_file());
    }

    #[test]
    fn config_set_persists_repo_defaults_under_con01_and_respects_per_goal_override() {
        let ws = TempDir::new().unwrap();
        let home = TempDir::new().unwrap();
        let clock = FixedClock::new(1_796_220_000);
        let engine = RoEngine::init(
            ws.path(),
            "repo",
            Some("repo".into()),
            RepoCapabilities::default(),
            &clock,
        )
        .unwrap();

        let ks = EncryptedFileKeyStore::new(home.path().join(".ro/keys"), "pw".to_string());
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
        let verifier = AuthorityVerifier::from_home_dir(engine.store(), "repo", home.path(), &clock).unwrap();
        verifier.enable_regulated(&policy, true).unwrap();
        let sign = |key: ConfigSetKey, val: &str| {
            let dig = config_set_action_digest(key, val);
            let tok = sign_person_token(
                &ks,
                "alice",
                "alice",
                "lead",
                dig,
                1_796_220_000,
                1_796_220_600,
                generate_nonce(),
            )
            .unwrap();
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(tok))
        };

        // Unrecognized key fails closed with invalid_argument
        let err = engine
            .config_set("bogus_key", "1", "agent", home.path(), Some("alice"), sign(ConfigSetKey::DefaultRetryLimit, "1"))
            .unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");

        // Zero retry limit fails closed
        let err = engine
            .config_set("default_retry_limit", "0", "agent", home.path(), Some("alice"), sign(ConfigSetKey::DefaultRetryLimit, "0"))
            .unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");

        // Set default_retry_limit = 5
        let (cfg, _) = engine
            .config_set(
                "default_retry_limit",
                "5",
                "agent",
                home.path(),
                Some("alice"),
                sign(ConfigSetKey::DefaultRetryLimit, "5"),
            )
            .unwrap();
        assert_eq!(cfg.defaults.default_retry_limit, Some(5));
        assert_eq!(engine.effective_default_retry_limit(), 5);

        // Set require_certification = false
        let (cfg, _) = engine
            .config_set(
                "require_certification",
                "false",
                "agent",
                home.path(),
                Some("alice"),
                sign(ConfigSetKey::RequireCertification, "false"),
            )
            .unwrap();
        assert_eq!(cfg.defaults.require_certification, Some(false));

        // Per-goal override takes precedence over repo default
        let mut detail = GoalDetail::new("GOAL-X");
        assert!(!effective_require_certification_in(ws.path().join(".ro").as_path(), &detail));
        detail.require_certification = Some(true);
        assert!(effective_require_certification_in(ws.path().join(".ro").as_path(), &detail));
    }
}
