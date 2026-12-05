//! Deterministic unit and seeded property tests for Batch 2B Slice 4 (`O-de55f027`):
//! dual-form `.ro/tests.json` parsing & validation, deterministic path-to-suite resolution
//! without shell execution, per-goal test registry & `test prune` retention invariants,
//! `ro config set` / `CON-04` pinning + per-goal override precedence, `WorkspaceSnapshot`
//! read-only write confinement (`readonly_harness_violation`), and bounded `ExecutableFileBusy`
//! (`ETXTBSY`) retry recovery and cap exhaustion (`<= 6` attempts).

// verifies: B-a5ec6a00, B-c759af3d
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::Duration;

use rand::rngs::StdRng;
use rand::seq::SliceRandom;
use rand::{Rng, SeedableRng};
use ro_authority::tty::InteractiveConfirmationReader;
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::Clock;
use ro_core::engine::slice3::PlanCreateInput;
use ro_core::engine::slice4::{
    effective_test_inputs_exclude, parse_tests_config_value, resolve_test_suites,
    serialize_tests_config, BUILTIN_TEST_INPUT_EXCLUSIONS,
};
use ro_core::engine::{CreateGoalInput, RoEngine};
use ro_core::types::{
    ConfigSetKey, RepoCapabilities, SuiteRunResult, TestSuiteConfig, TestsConfigFile,
    DEFAULT_WORK_RETRY_LIMIT,
};
use ro_exec::config_pin::{compute_sha256_digest, ConfigKind, ConfigPinStore};
use ro_exec::error::ExecErrorCode;
use ro_exec::runner::{
    etxtbsy_backoff_delay, is_etxtbsy, retry_on_etxtbsy_with_seam, ETXTBSY_BASE_BACKOFF_MS,
    ETXTBSY_MAX_ATTEMPTS, ETXTBSY_MAX_BACKOFF_MS, ETXTBSY_MAX_RETRIES,
};
use ro_exec::workspace_guard::WorkspaceSnapshot;
use serde_json::{json, Value};
use suite_contracts::approval::ApprovalProof;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use tempfile::TempDir;

struct FixedClock(u64);
impl Clock for FixedClock {
    fn now_unix_secs(&self) -> u64 {
        self.0
    }
}

struct AlwaysApproveTty;
impl InteractiveConfirmationReader for AlwaysApproveTty {
    fn confirm(
        &self,
        req: &ro_authority::tty::TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: req.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}

static CLOCK: FixedClock = FixedClock(1_796_500_000);
static TTY: AlwaysApproveTty = AlwaysApproveTty;

fn human() -> ApprovalSubmission {
    ApprovalSubmission::InteractiveTty {
        approver_id: "rodney".to_string(),
    }
}

fn init_repo() -> (TempDir, TempDir, RoEngine<'static>) {
    let dir = TempDir::new().expect("ws tempdir");
    let home = TempDir::new().expect("home tempdir");
    let eng = RoEngine::init(
        dir.path(),
        "slice4-props",
        Some("REPO-S4".to_string()),
        RepoCapabilities::default(),
        &CLOCK,
    )
    .expect("init")
    .with_tty_reader(&TTY);
    (dir, home, eng)
}

fn setup_goal(eng: &RoEngine<'_>, home: &Path, goal_id: &str) {
    let _ = eng.area_add("AREA-S4", "Execution", "Slice 4 area");
    let _ = eng.area_confirm("AREA-S4", "agent", home, human());
    let _ = eng.outcome_add(
        "O-S4",
        "Slice 4 property test outcome",
        Some("AREA-S4".to_string()),
        vec![],
    );
    let _ = eng.outcome_confirm("O-S4", "agent", home, human());
    eng.goal_create(CreateGoalInput {
        goal_id: goal_id.to_string(),
        title: "Slice 4 Goal".to_string(),
        outcome_id: "O-S4".to_string(),
        criteria: vec!["SC-1".to_string()],
        constraints: vec![],
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("property test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        actor: "agent".to_string(),
    })
    .expect("goal_create");
}

#[test]
fn seeded_property_dual_form_tests_json_parsing_and_shell_rejection() {
    let mut rng = StdRng::seed_from_u64(0x51C4_0001);
    let safe_bins = ["cargo", "pytest", "vitest", "go", "ctest"];
    let forbidden_shells = [
        "sh",
        "bash",
        "zsh",
        "dash",
        "cmd",
        "cmd.exe",
        "powershell",
        "pwsh",
        "/bin/sh",
        "/usr/bin/bash",
    ];
    let crates = ["alpha", "beta", "gamma", "delta", "epsilon"];

    for trial in 0..80 {
        let bin = safe_bins[rng.gen_range(0..safe_bins.len())];
        let env_opt: Option<Value> = if rng.gen_bool(0.5) {
            Some(json!(format!("TEST_KEY_{trial}")))
        } else {
            Some(Value::Null)
        };

        // 1. Legacy single-command form normalizes into single coarse default suite.
        let mut legacy = serde_json::Map::new();
        if rng.gen_bool(0.6) {
            legacy.insert("schema_version".into(), json!("1.0"));
        }
        legacy.insert("command".into(), json!([bin, "test", "--offline"]));
        if let Some(ev) = &env_opt {
            legacy.insert("api_key_env".into(), ev.clone());
        }
        let parsed_legacy = parse_tests_config_value(&Value::Object(legacy), ".ro/tests.json")
            .unwrap_or_else(|e| panic!("trial {trial} legacy parse failed: {e}"));
        assert!(parsed_legacy.normalized_from_legacy_single);
        assert_eq!(parsed_legacy.suites.len(), 1);
        assert_eq!(parsed_legacy.suites[0].id, "default");
        assert!(parsed_legacy.suites[0].fallback_coarse);
        assert_eq!(parsed_legacy.suites[0].path_globs, vec!["**".to_string()]);
        assert_eq!(parsed_legacy.suites[0].command[0], bin);

        // 2. Multi-suite round-trip preserves exact suite ordering and fields.
        let n_suites = rng.gen_range(1..=4);
        let mut suites_json = Vec::with_capacity(n_suites);
        for s_idx in 0..n_suites {
            let c = crates[(trial + s_idx) % crates.len()];
            let is_coarse = s_idx + 1 == n_suites && rng.gen_bool(0.5);
            let globs = if is_coarse {
                vec!["Cargo.toml".to_string(), "**".to_string()]
            } else {
                vec![format!("crates/{c}/**")]
            };
            suites_json.push(json!({
                "id": format!("suite-{s_idx}-{c}"),
                "command": [bin, "test", "-p", c],
                "path_globs": globs,
                "fallback_coarse": is_coarse,
                "api_key_env": if rng.gen_bool(0.3) { json!("CI_TOKEN") } else { Value::Null },
            }));
        }
        let multi = json!({
            "schema_version": "1.0",
            "suites": suites_json,
            "test_paths": [format!("**/custom_{trial}/**")],
            "test_inputs_exclude": [format!("**/cache_{trial}/**")],
        });
        let parsed_multi = parse_tests_config_value(&multi, ".ro/tests.json")
            .unwrap_or_else(|e| panic!("trial {trial} multi parse failed: {e}"));
        assert!(!parsed_multi.normalized_from_legacy_single);
        assert_eq!(parsed_multi.suites.len(), n_suites);

        // Canonical serialize -> re-parse must be idempotent.
        let serialized = serialize_tests_config(&parsed_multi).expect("serialize");
        let reparsed_val: Value = serde_json::from_slice(&serialized).expect("json");
        let reparsed = parse_tests_config_value(&reparsed_val, ".ro/tests.json").expect("reparse");
        assert_eq!(reparsed.suites, parsed_multi.suites);
        assert_eq!(reparsed.test_paths, parsed_multi.test_paths);
        assert_eq!(reparsed.test_inputs_exclude, parsed_multi.test_inputs_exclude);

        // 3. Shell wrappers, mixing command+suites, unknown keys, and empty commands MUST fail closed with invalid_argument.
        let sh = forbidden_shells[rng.gen_range(0..forbidden_shells.len())];
        let bad_cases = vec![
            json!({ "command": [sh, "-c", "cargo test"] }),
            json!({ "command": ["env", sh, "-c", "cargo test"] }),
            json!({
                "schema_version": "1.0",
                "suites": [{ "id": "bad", "command": [sh, "-c", "echo hi"], "path_globs": ["src/**"], "fallback_coarse": false, "api_key_env": null }]
            }),
            json!({
                "schema_version": "1.0",
                "command": [bin, "test"],
                "suites": [{ "id": "s", "command": [bin, "test"], "path_globs": ["src/**"], "fallback_coarse": false, "api_key_env": null }]
            }),
            json!({ "schema_version": "1.0", "command": [bin, "test"], "extra_key": true }),
            json!({
                "schema_version": "1.0",
                "suites": [{ "id": "s", "command": [], "path_globs": ["src/**"], "fallback_coarse": false, "api_key_env": null }]
            }),
            json!({
                "schema_version": "1.0",
                "suites": [{ "id": "s", "command": [bin], "path_globs": ["src/**"], "fallback_coarse": false, "api_key_env": null, "unknown_suite_opt": 1 }]
            }),
        ];
        for (b_idx, bad) in bad_cases.iter().enumerate() {
            let err = parse_tests_config_value(bad, ".ro/tests.json")
                .expect_err(&format!("trial {trial} bad case {b_idx} must fail closed"));
            assert_eq!(
                err.code_str(),
                "invalid_argument",
                "trial {trial} bad case {b_idx} expected invalid_argument, got {err}"
            );
        }
    }
}

#[test]
fn seeded_property_path_to_suite_resolution_is_deterministic_order_invariant_and_shell_free() {
    let mut rng = StdRng::seed_from_u64(0x51C4_0002);
    let crate_names = ["store", "auth", "exec", "core", "cli"];

    for trial in 0..100 {
        let mut suites: Vec<TestSuiteConfig> = crate_names
            .iter()
            .map(|c| TestSuiteConfig {
                id: format!("ro-{c}"),
                command: vec!["cargo".into(), "test".into(), "-p".into(), format!("ro-{c}")],
                path_globs: vec![format!("crates/ro-{c}/**")],
                fallback_coarse: false,
                api_key_env: None,
            })
            .collect();
        suites.push(TestSuiteConfig {
            id: "workspace-coarse".to_string(),
            command: vec!["cargo".into(), "test".into(), "--workspace".into()],
            path_globs: vec!["Cargo.toml".into(), "Cargo.lock".into(), "**".into()],
            fallback_coarse: true,
            api_key_env: None,
        });

        let custom_exclude = format!("**/tmp_cache_{trial}/**");
        let cfg = TestsConfigFile {
            schema_version: "1.0".to_string(),
            suites: suites.clone(),
            test_paths: vec![],
            test_inputs_exclude: vec![custom_exclude.clone()],
            normalized_from_legacy_single: false,
        };

        // Pick a random non-empty subset of targeted crates + optional excluded paths + optional coarse trigger.
        let mut chosen_crates = BTreeSet::new();
        let k = rng.gen_range(1..=crate_names.len());
        let mut paths = Vec::new();
        for _ in 0..k {
            let c = crate_names[rng.gen_range(0..crate_names.len())];
            chosen_crates.insert(c);
            let raw_path = if rng.gen_bool(0.35) {
                format!("./crates\\ro-{c}\\src\\mod_{}.rs", rng.gen_range(0..10))
            } else {
                format!("crates/ro-{c}/src/mod_{}.rs", rng.gen_range(0..10))
            };
            paths.push(raw_path);
        }

        // Inject excluded cache files (built-in + custom); these must NEVER trigger coarse fallback or suites.
        let add_excluded = rng.gen_bool(0.7);
        if add_excluded {
            paths.push("web/node_modules/.vite/deps/chunk.js".to_string());
            paths.push("app/node_modules/.cache/babel/entry.json".to_string());
            paths.push(format!("pkg/tmp_cache_{trial}/artifact.bin"));
        }

        let trigger_coarse = rng.gen_bool(0.35);
        if trigger_coarse {
            if rng.gen_bool(0.5) {
                paths.push("Cargo.toml".to_string());
            } else {
                paths.push("docs/unmatched_root_file.md".to_string());
            }
        }

        let res1 = resolve_test_suites(&cfg, &paths);

        // Permute input order and duplicate random entries: resolution MUST be byte-for-byte identical.
        let mut permuted = paths.clone();
        if let Some(first) = paths.first().cloned() {
            permuted.push(first);
        }
        permuted.shuffle(&mut rng);
        let res2 = resolve_test_suites(&cfg, &permuted);
        assert_eq!(res1, res2, "trial {trial}: resolution must be permutation-invariant");

        // Verify built-in + custom exclusions are honored.
        let eff_ex = effective_test_inputs_exclude(&cfg.test_inputs_exclude);
        for b in BUILTIN_TEST_INPUT_EXCLUSIONS {
            assert!(eff_ex.contains(&(*b).to_string()));
        }
        assert!(eff_ex.contains(&custom_exclude));
        if add_excluded {
            assert_eq!(res1.excluded_paths.len(), 3);
        }

        if trigger_coarse {
            assert_eq!(res1.mode, "coarse", "trial {trial} must trigger coarse");
            assert!(res1.coarse_fallback);
            assert!(!res1.coarse_trigger_paths.is_empty());
            assert_eq!(
                res1.selected_suites.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
                vec!["workspace-coarse"]
            );
        } else {
            assert_eq!(res1.mode, "targeted", "trial {trial} must stay targeted");
            assert!(!res1.coarse_fallback);
            assert!(res1.coarse_trigger_paths.is_empty());
            let expected_ids: Vec<String> = crate_names
                .iter()
                .filter(|c| chosen_crates.contains(*c))
                .map(|c| format!("ro-{c}"))
                .collect();
            let actual_ids: Vec<String> = res1.selected_suites.iter().map(|s| s.id.clone()).collect();
            assert_eq!(
                actual_ids, expected_ids,
                "trial {trial}: targeted suites must preserve config order"
            );
        }

        // Every selected suite command must remain shell-free.
        for s in &res1.selected_suites {
            assert!(!s.command.is_empty());
            assert_ne!(s.command[0], "sh");
            assert_ne!(s.command[0], "bash");
        }
    }

    // Only excluded paths -> 0 active paths -> coarse fallback deterministically.
    let cfg = TestsConfigFile {
        schema_version: "1.0".to_string(),
        suites: vec![
            TestSuiteConfig {
                id: "unit".into(),
                command: vec!["cargo".into(), "test".into()],
                path_globs: vec!["src/**".into()],
                fallback_coarse: false,
                api_key_env: None,
            },
            TestSuiteConfig {
                id: "coarse".into(),
                command: vec!["cargo".into(), "test".into(), "--workspace".into()],
                path_globs: vec!["**".into()],
                fallback_coarse: true,
                api_key_env: None,
            },
        ],
        test_paths: vec![],
        test_inputs_exclude: vec![],
        normalized_from_legacy_single: false,
    };
    let only_excluded = resolve_test_suites(&cfg, &["node_modules/.vite/x.js".into()]);
    assert!(only_excluded.coarse_fallback);
    assert_eq!(only_excluded.selected_suites.len(), 1);
    assert_eq!(only_excluded.selected_suites[0].id, "coarse");
}

#[test]
fn seeded_property_test_prune_retains_newest_and_standing_close_gate_and_dry_run_writes_nothing() {
    let mut rng = StdRng::seed_from_u64(0x51C4_0003);

    for trial in 0..20 {
        let (ws, home, eng) = init_repo();
        let goal_id = format!("GOAL-PRUNE-{trial}");
        setup_goal(&eng, home.path(), &goal_id);

        // Register a couple of shell-free registry entries and verify deduplication.
        let (entry1, created1) = eng
            .test_registry_upsert(
                &goal_id,
                "crates/ro-core/**",
                vec!["cargo".into(), "test".into(), "-p".into(), "ro-core".into()],
                vec!["B-a5ec6a00".into()],
                "agent",
            )
            .expect("upsert 1");
        assert!(created1);
        let (entry1_dup, created1_dup) = eng
            .test_registry_upsert(
                &goal_id,
                "crates/ro-core/**",
                vec!["cargo".into(), "test".into(), "-p".into(), "ro-core".into()],
                vec!["B-c759af3d".into()],
                "agent",
            )
            .expect("upsert dup");
        assert!(!created1_dup);
        assert_eq!(entry1.id, entry1_dup.id);
        assert_eq!(entry1_dup.covers_behaviors.len(), 2);

        let n_runs = rng.gen_range(4..=9);
        let mut recorded_ids = Vec::with_capacity(n_runs);
        let mut standing_ids = BTreeSet::new();
        let mut newest_clean_pass: Option<String> = None;

        for r in 0..n_runs {
            let passed = rng.gen_bool(0.6);
            let dirty = rng.gen_bool(0.4);
            let commit = format!("{:040x}", (trial as u128) * 100 + (r as u128) + 1);
            let (receipt, _) = eng
                .test_record_run_receipt(
                    "all",
                    Some(&goal_id),
                    vec![SuiteRunResult {
                        suite_id: "ro-core".into(),
                        command: vec!["cargo".into(), "test".into()],
                        exit_code: Some(if passed { 0 } else { 1 }),
                        passed,
                        stdout: String::new(),
                        stderr: String::new(),
                    }],
                    dirty,
                    Some(commit),
                    "agent",
                    None,
                )
                .expect("record receipt");
            if receipt.close_gate_standing {
                standing_ids.insert(receipt.receipt_id.clone());
            }
            if passed && !dirty {
                newest_clean_pass = Some(receipt.receipt_id.clone());
            }
            recorded_ids.push(receipt.receipt_id);
        }
        let newest_id = recorded_ids.last().cloned().expect("at least one receipt");

        let receipts_dir = ws.path().join(".ro").join("test-runs");
        let before_files: BTreeSet<String> = fs::read_dir(&receipts_dir)
            .expect("read test-runs")
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(before_files.len(), n_runs);

        // --dry-run MUST write/delete zero files.
        let dry = eng.test_prune(Some(&goal_id), true).expect("dry prune");
        assert!(dry.dry_run);
        assert!(dry.deleted.is_empty());
        let after_dry_files: BTreeSet<String> = fs::read_dir(&receipts_dir)
            .expect("read test-runs")
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            before_files, after_dry_files,
            "trial {trial}: dry-run prune must not alter disk"
        );

        // Real prune must match dry-run plan exactly and retain newest + newest clean pass (standing close-gate).
        let real = eng.test_prune(Some(&goal_id), false).expect("real prune");
        assert!(!real.dry_run);
        assert!(real.would_delete.is_empty());
        assert_eq!(real.deleted, dry.would_delete);
        assert_eq!(real.retained, dry.retained);

        let retained_set: BTreeSet<&str> = real.retained.iter().map(String::as_str).collect();
        let pruned_set: BTreeSet<&str> = real.deleted.iter().map(String::as_str).collect();

        assert!(retained_set.contains(newest_id.as_str()));
        assert!(!pruned_set.contains(newest_id.as_str()));
        if let Some(ref clean_id) = newest_clean_pass {
            assert!(retained_set.contains(clean_id.as_str()));
            assert!(!pruned_set.contains(clean_id.as_str()));
        }
        // Only the newest clean passing receipt stays close_gate_standing (older ones are demoted).
        assert_eq!(standing_ids.is_empty(), newest_clean_pass.is_none());

        // Disk state must match retained_set exactly.
        let on_disk: BTreeSet<String> = fs::read_dir(&receipts_dir)
            .expect("read test-runs")
            .map(|e| {
                e.unwrap()
                    .path()
                    .file_stem()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        let expected_disk: BTreeSet<String> = real.retained.iter().cloned().collect();
        assert_eq!(on_disk, expected_disk);
    }
}

#[test]
fn seeded_property_config_set_and_pinning_with_per_goal_override_precedence() {
    let mut rng = StdRng::seed_from_u64(0x51C4_0004);
    let (ws, home, eng) = init_repo();

    // Closed ConfigSetKey parser rejects unrecognized keys.
    for bad_key in ["", "retry_limit", "max_steps", "require_tests", "unknown_key"] {
        let err = ConfigSetKey::parse(bad_key).expect_err("must reject unknown key");
        assert_eq!(err.code_str(), "invalid_argument");
    }

    for trial in 0..25 {
        let retry_limit: u32 = rng.gen_range(1..=12);
        let max_steps: usize = rng.gen_range(1..=30);
        let req_cert = rng.gen_bool(0.5);
        let req_reg = rng.gen_bool(0.5);

        let (cfg, _) = eng
            .config_set(
                "default_retry_limit",
                &retry_limit.to_string(),
                "agent",
                home.path(),
                Some("rodney"),
                human(),
            )
            .expect("set default_retry_limit");
        assert_eq!(cfg.defaults.default_retry_limit, Some(retry_limit));
        assert_eq!(eng.effective_default_retry_limit(), retry_limit);

        let (cfg, _) = eng
            .config_set(
                "max_run_steps",
                &max_steps.to_string(),
                "agent",
                home.path(),
                Some("rodney"),
                human(),
            )
            .expect("set max_run_steps");
        assert_eq!(cfg.defaults.max_run_steps, Some(max_steps));

        let (cfg, _) = eng
            .config_set(
                "require_certification",
                if req_cert { "true" } else { "false" },
                "agent",
                home.path(),
                Some("rodney"),
                human(),
            )
            .expect("set require_certification");
        assert_eq!(cfg.defaults.require_certification, Some(req_cert));

        let (cfg, _) = eng
            .config_set(
                "require_test_registry",
                if req_reg { "true" } else { "false" },
                "agent",
                home.path(),
                Some("rodney"),
                human(),
            )
            .expect("set require_test_registry");
        assert_eq!(cfg.defaults.require_test_registry, Some(req_reg));

        // Invalid values (0 or non-bool) fail closed with invalid_argument and leave defaults untouched.
        assert_eq!(
            eng.config_set("default_retry_limit", "0", "agent", home.path(), Some("rodney"), human())
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );
        assert_eq!(
            eng.config_set("require_certification", "yes", "agent", home.path(), Some("rodney"), human())
                .unwrap_err()
                .code_str(),
            "invalid_argument"
        );

        // Atomic write_and_pin_config pins `.ro/tests.json` under ConfigKind::Tests without adding any new ConfigKind.
        let tests_payload = json!({
            "schema_version": "1.0",
            "command": ["cargo", "test", "--offline", "--lib"],
            "api_key_env": null,
        });
        let bytes = serde_json::to_vec_pretty(&tests_payload).unwrap();
        let (pin, _rcpt) = eng
            .write_and_pin_config(
                ConfigKind::Tests,
                ".ro/tests.json",
                &bytes,
                "test.configure",
                ".ro/tests.json",
                &format!("trial-{trial}"),
                "Pin tests.json",
                "agent",
                home.path(),
                Some("rodney"),
                human(),
            )
            .expect("write_and_pin_config");
        assert_eq!(pin.sha256, compute_sha256_digest(&bytes));
        let store = ConfigPinStore::load_from_file(&ws.path().join(".ro/config-pins.json"))
            .expect("load pins");
        let stored = store.get(ConfigKind::Tests).expect("pin present");
        assert_eq!(stored.sha256, pin.sha256);

        // Per-goal default_retry_limit inherits repo default when created.
        let gid = format!("GOAL-CFG-{trial}");
        setup_goal(&eng, home.path(), &gid);
        let work = eng
            .work_add(
                &gid,
                "Task",
                "engineering",
                "implement",
                vec!["src/lib.rs".into()],
                "agent",
            )
            .expect("work_add");
        assert_eq!(work.retry_limit, retry_limit);
    }
}

#[test]
fn seeded_property_workspace_snapshot_aborts_on_any_seeded_mutation() {
    let mut rng = StdRng::seed_from_u64(0x51C4_0005);

    for trial in 0..40 {
        let dir = TempDir::new().expect("tempdir");
        let n_files = rng.gen_range(2..=6);
        let mut tracked_paths = Vec::with_capacity(n_files);
        for i in 0..n_files {
            let sub = if rng.gen_bool(0.5) {
                format!("src/mod_{i}.rs")
            } else {
                format!("file_{i}.txt")
            };
            let full = dir.path().join(&sub);
            if let Some(p) = full.parent() {
                fs::create_dir_all(p).unwrap();
            }
            fs::write(&full, format!("v0-{trial}-{i}")).unwrap();
            tracked_paths.push(full);
        }

        let pre = WorkspaceSnapshot::capture(dir.path()).expect("pre snapshot");
        let clean_post = WorkspaceSnapshot::capture(dir.path()).expect("clean post");
        pre.verify_unchanged(&clean_post)
            .expect("unchanged tree must pass");

        // Apply a random mutation: create untracked file, modify tracked file, or delete tracked file.
        match rng.gen_range(0..3) {
            0 => {
                let rogue = dir.path().join(format!("untracked_{trial}.tmp"));
                fs::write(&rogue, b"rogue write").unwrap();
            }
            1 => {
                let target = &tracked_paths[rng.gen_range(0..tracked_paths.len())];
                fs::write(target, format!("mutated-{trial}")).unwrap();
            }
            _ => {
                let target = &tracked_paths[rng.gen_range(0..tracked_paths.len())];
                fs::remove_file(target).unwrap();
            }
        }

        let post = WorkspaceSnapshot::capture(dir.path()).expect("post snapshot");
        let err = pre
            .verify_unchanged(&post)
            .expect_err(&format!("trial {trial}: mutation must fail closed"));
        assert_eq!(err.code(), ExecErrorCode::ReadonlyHarnessViolation);
        assert_eq!(err.code().as_str(), "readonly_harness_violation");
    }
}

#[test]
fn seeded_property_etxtbsy_retry_sequences_respect_cap_and_exponential_backoff() {
    let mut rng = StdRng::seed_from_u64(0x51C4_0006);
    let non_etxtbsy_kinds = [
        std::io::ErrorKind::NotFound,
        std::io::ErrorKind::PermissionDenied,
        std::io::ErrorKind::InvalidInput,
        std::io::ErrorKind::BrokenPipe,
        std::io::ErrorKind::AlreadyExists,
    ];

    let mut seen_recover = 0usize;
    let mut seen_exhaust = 0usize;
    let mut seen_fast_fail = 0usize;

    for trial in 0..120 {
        let mode = rng.gen_range(0..3);
        let mut sleeps: Vec<Duration> = Vec::new();
        let mut expected_map: BTreeMap<usize, Duration> = BTreeMap::new();
        for i in 0..ETXTBSY_MAX_RETRIES {
            expected_map.insert(i, etxtbsy_backoff_delay(i));
        }

        match mode {
            0 => {
                // Transient ETXTBSY clearing within cap (0..=5 faults -> succeeds on faults+1 <= 6).
                let faults = rng.gen_range(0..=ETXTBSY_MAX_RETRIES);
                let (val, attempts) = retry_on_etxtbsy_with_seam(
                    |attempt| {
                        if attempt < faults {
                            Err(std::io::Error::new(
                                std::io::ErrorKind::ExecutableFileBusy,
                                format!("transient busy trial={trial} attempt={attempt}"),
                            ))
                        } else {
                            Ok(trial * 100 + attempt)
                        }
                    },
                    |d| sleeps.push(d),
                )
                .expect("must recover within ETXTBSY cap");

                assert_eq!(val, trial * 100 + faults);
                assert_eq!(attempts, faults + 1);
                assert!(attempts <= ETXTBSY_MAX_ATTEMPTS);
                assert_eq!(sleeps.len(), faults);
                for (i, d) in sleeps.iter().enumerate() {
                    assert_eq!(*d, expected_map[&i]);
                    assert!(*d >= Duration::from_millis(ETXTBSY_BASE_BACKOFF_MS));
                    assert!(*d <= Duration::from_millis(ETXTBSY_MAX_BACKOFF_MS));
                }
                seen_recover += 1;
            }
            1 => {
                // Persistent ETXTBSY beyond cap (6..=20 faults -> terminates cleanly at attempt 6).
                let faults = rng.gen_range(ETXTBSY_MAX_ATTEMPTS..=20);
                let (err, attempts) = retry_on_etxtbsy_with_seam::<usize, _, _>(
                    |attempt| {
                        if attempt < faults {
                            Err(std::io::Error::new(
                                std::io::ErrorKind::ExecutableFileBusy,
                                "persistent busy",
                            ))
                        } else {
                            Ok(attempt)
                        }
                    },
                    |d| sleeps.push(d),
                )
                .expect_err("must exhaust cap cleanly");

                assert!(is_etxtbsy(&err));
                assert_eq!(attempts, ETXTBSY_MAX_ATTEMPTS);
                assert_eq!(sleeps.len(), ETXTBSY_MAX_RETRIES);
                assert_eq!(
                    sleeps,
                    vec![
                        Duration::from_millis(10),
                        Duration::from_millis(20),
                        Duration::from_millis(40),
                        Duration::from_millis(80),
                        Duration::from_millis(160),
                    ]
                );
                seen_exhaust += 1;
            }
            _ => {
                // Random prefix of 0..=4 ETXTBSY errors followed by a non-ETXTBSY error fails immediately on that attempt.
                let prefix_etxtbsy = rng.gen_range(0..=4);
                let kind = non_etxtbsy_kinds[rng.gen_range(0..non_etxtbsy_kinds.len())];
                let (err, attempts) = retry_on_etxtbsy_with_seam::<usize, _, _>(
                    |attempt| {
                        if attempt < prefix_etxtbsy {
                            Err(std::io::Error::new(
                                std::io::ErrorKind::ExecutableFileBusy,
                                "transient",
                            ))
                        } else {
                            Err(std::io::Error::new(kind, "non-retryable"))
                        }
                    },
                    |d| sleeps.push(d),
                )
                .expect_err("non-ETXTBSY must terminate without exhausting cap");

                assert!(!is_etxtbsy(&err));
                assert_eq!(err.kind(), kind);
                assert_eq!(attempts, prefix_etxtbsy + 1);
                assert_eq!(sleeps.len(), prefix_etxtbsy);
                seen_fast_fail += 1;
            }
        }
    }

    assert!(seen_recover > 0 && seen_exhaust > 0 && seen_fast_fail > 0);
}

#[test]
fn seeded_property_plan_emit_and_plan_to_goal_inherit_effective_default_retry_limit() {
    let (ws, home, eng) = init_repo();
    eng.area_add("AREA-PL", "Plans", "Plan area")
        .expect("area_add");
    eng.area_confirm("AREA-PL", "agent", home.path(), human())
        .expect("area_confirm");
    eng.outcome_add(
        "O-PL",
        "Plan outcome",
        Some("AREA-PL".to_string()),
        vec![],
    )
    .expect("outcome_add");
    eng.outcome_confirm("O-PL", "agent", home.path(), human())
        .expect("outcome_confirm");

    let write_plan_md = |plan_id: &str, body: &str| {
        fs::write(ws.path().join(".ro/plans").join(format!("{plan_id}.md")), body)
            .expect("write plan md");
    };

    let mut rng = StdRng::seed_from_u64(0x51C4_0007);
    let mut tested_limits: Vec<Option<u32>> = vec![None, Some(1), Some(DEFAULT_WORK_RETRY_LIMIT), Some(7)];
    for _ in 0..12 {
        tested_limits.push(Some(rng.gen_range(1..=15)));
    }

    for (idx, configured) in tested_limits.into_iter().enumerate() {
        let expected_limit = match configured {
            Some(limit) => {
                eng.config_set(
                    "default_retry_limit",
                    &limit.to_string(),
                    "agent",
                    home.path(),
                    Some("rodney"),
                    human(),
                )
                .expect("config_set default_retry_limit");
                assert_eq!(eng.effective_default_retry_limit(), limit);
                limit
            }
            None => {
                assert_eq!(eng.effective_default_retry_limit(), DEFAULT_WORK_RETRY_LIMIT);
                DEFAULT_WORK_RETRY_LIMIT
            }
        };

        // 1. Multi-slice stream plan emitted via plan_emit (--slice 1 and --all for slice 2).
        let stream_id = format!("PLAN-EMIT-{idx}");
        eng.plan_create_paired(PlanCreateInput {
            id: stream_id.clone(),
            title: format!("Stream Plan {idx}"),
            idea_id: None,
            resolves: vec![],
            summary: "Emit retry limit inheritance".to_string(),
        })
        .expect("create stream plan");
        let stream_md = format!(
            r#"Plan: Stream Plan {idx}
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Concept {idx}.

## Workflows

Workflow {idx}.

## Specifications

### Acceptance criteria

**Slice 1: First**
Outcome: O-PL
1. First slice criterion.

**Slice 2: Second**
Outcome: O-PL
1. Second slice criterion.

### Work

- **Slice 1 impl** — implement — `src/s1_a.rs` — slice 1
- **Slice 1 verify** — verify — `src/s1_b.rs` — slice 1
- **Slice 2 impl** — implement — `src/s2.rs` — slice 2
"#
        );
        write_plan_md(&stream_id, &stream_md);
        eng.plan_approve(&stream_id, "agent", home.path(), human())
            .expect("approve stream plan");
        eng.plan_ready(&stream_id, 1, "agent", home.path(), human())
            .expect("ready slice 1");
        eng.plan_ready(&stream_id, 2, "agent", home.path(), human())
            .expect("ready slice 2");

        let emit_s1 = eng
            .plan_emit(&stream_id, Some(1), false, "agent")
            .expect("plan_emit slice 1");
        assert_eq!(emit_s1.emitted_goals.len(), 1);
        for w in &emit_s1.emitted_goals[0].detail.work_items {
            assert_eq!(
                w.retry_limit, expected_limit,
                "plan_emit(--slice 1) returned work {} must inherit effective_default_retry_limit()",
                w.id
            );
        }
        let g1_id = &emit_s1.emitted_goals[0].goal.goal_id;
        let g1 = eng.goal_get(g1_id).expect("reload slice 1 goal");
        assert_eq!(g1.detail.work_items.len(), 2);
        for w in &g1.detail.work_items {
            assert_eq!(
                w.retry_limit, expected_limit,
                "plan_emit(--slice 1) persisted work {} must inherit effective_default_retry_limit()",
                w.id
            );
        }

        let emit_rest = eng
            .plan_emit(&stream_id, None, true, "agent")
            .expect("plan_emit --all remaining slice 2");
        assert_eq!(emit_rest.emitted_goals.len(), 1);
        let g2_id = &emit_rest.emitted_goals[0].goal.goal_id;
        let g2 = eng.goal_get(g2_id).expect("reload slice 2 goal");
        assert_eq!(g2.detail.work_items.len(), 1);
        assert_eq!(
            g2.detail.work_items[0].retry_limit, expected_limit,
            "plan_emit(--all) persisted work must inherit effective_default_retry_limit()"
        );

        // 2. Single-goal plan converted via plan_to_goal.
        let single_id = format!("PLAN-SINGLE-{idx}");
        eng.plan_create_paired(PlanCreateInput {
            id: single_id.clone(),
            title: format!("Single Plan {idx}"),
            idea_id: None,
            resolves: vec![],
            summary: "Single-goal retry limit inheritance".to_string(),
        })
        .expect("create single plan");
        let single_md = format!(
            r#"Plan: Single Plan {idx}
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Concept {idx}.

## Workflows

Workflow {idx}.

## Specifications

### Acceptance criteria

Outcome: O-PL
1. Single goal criterion.

### Work

- **Single impl** — implement — `src/single_a.rs`
- **Single verify** — verify — `src/single_b.rs`
"#
        );
        write_plan_md(&single_id, &single_md);
        eng.plan_approve(&single_id, "agent", home.path(), human())
            .expect("approve single plan");
        let (_plan_rec, converted) = eng
            .plan_to_goal(&single_id, None, "agent")
            .expect("plan_to_goal");
        assert_eq!(converted.detail.work_items.len(), 2);
        for w in &converted.detail.work_items {
            assert_eq!(
                w.retry_limit, expected_limit,
                "plan_to_goal returned work {} must inherit effective_default_retry_limit()",
                w.id
            );
        }
        let reloaded = eng
            .goal_get(&converted.goal.goal_id)
            .expect("reload plan_to_goal goal");
        for w in &reloaded.detail.work_items {
            assert_eq!(
                w.retry_limit, expected_limit,
                "plan_to_goal persisted work {} must retain effective_default_retry_limit()",
                w.id
            );
        }
    }
}
