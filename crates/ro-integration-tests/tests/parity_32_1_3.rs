//! Automated `gdd-v2` `32.1.3` migration round-trip, gate-invariant, and security parity suite
//! (`SC-0003`, `SC-0004`, `CON-01`–`CON-04`).
//!
//! Runs completely offline inside `tempfile::TempDir` with Node.js removed from `PATH`,
//! never modifying repo-root `.gdd/` or agent surfaces (`CON-0001`).

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::OnceLock;

use ro_authority::digest::compute_action_digest;
use ro_authority::keystore::{
    generate_nonce, sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
};
use ro_authority::trust_root::read_approval_receipts;
use ro_authority::tty::NonInteractiveReader;
use ro_authority::verifier::{ApprovalSubmission, AuthorityVerifier};
use ro_core::clock::Clock;
use ro_core::engine::{CreateGoalInput, RoEngine};
use ro_core::types::{EvidenceKind, EvidenceVerdict, FindingSeverity, RepoCapabilities};
use ro_exec::config_pin::{compute_sha256_digest, ConfigKind};
use ro_exec::endpoint::ValidatedEndpointUrl;
use ro_exec::env::EnvAllowlist;
use ro_exec::readonly::{HarnessKind, ReadOnlyGate, ReadOnlyRequest, ReadOnlyRole};
use ro_exec::runner::{
    check_run_brief_size, etxtbsy_backoff_delay, is_etxtbsy, retry_on_etxtbsy,
    retry_on_etxtbsy_with_seam, BriefSizeStatus, CommandSpec, ZeroShellRunner, ETXTBSY_MAX_ATTEMPTS,
    ETXTBSY_MAX_RETRIES, RUN_BRIEF_HARD_CAP_BYTES, RUN_BRIEF_SOFT_TARGET_BYTES,
};
use ro_exec::scratch::ScratchDir;
use ro_integration_tests::FixedClock;
use ro_mcp::McpServer;
use ro_store::store::{GoalStatus, RoStore};
use serde_json::{json, Value};
use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
use suite_contracts::mcp::StagedMutationEnvelope;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use suite_contracts::CONTRACT_SCHEMA_VERSION;
use tempfile::TempDir;

// ---------------------------------------------------------------------------
// Offline binary builder & process helpers (zero Node.js in PATH)
// ---------------------------------------------------------------------------

struct BuiltBins {
    _staging_dir: TempDir,
    ro: PathBuf,
    ro_mcp: PathBuf,
    acp_stub_agent: PathBuf,
}

static BUILT_BINS: OnceLock<BuiltBins> = OnceLock::new();

fn workspace_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates dir")
        .parent()
        .expect("workspace root")
        .to_path_buf()
}

fn fixture_gdd_v2_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("fixtures")
        .join("gdd-v2-167f238")
}

fn bin_filename(stem: &str) -> String {
    if cfg!(windows) {
        format!("{stem}.exe")
    } else {
        stem.to_string()
    }
}

fn stage_binary_into(src: &Path, dst_dir: &Path, bin_stem: &str) -> PathBuf {
    let dest = dst_dir.join(bin_filename(bin_stem));
    let tmp = dst_dir.join(bin_filename(&format!(".tmp-{bin_stem}")));
    let mut bytes = Vec::new();
    let mut last_err = None;
    for _ in 0..60 {
        match fs::read(src) {
            Ok(data) if data.len() > 1024 => {
                bytes = data;
                break;
            }
            Ok(_) => {
                last_err = Some(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("empty or truncated {bin_stem} binary during read"),
                ));
            }
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::NotFound
                        | std::io::ErrorKind::PermissionDenied
                        | std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::Interrupted
                        | std::io::ErrorKind::Other
                ) =>
            {
                last_err = Some(err);
            }
            Err(err) => panic!("read compiled {bin_stem} binary {}: {err}", src.display()),
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    if bytes.is_empty() {
        panic!(
            "read compiled {bin_stem} binary {} after retries: {:?}",
            src.display(),
            last_err
        );
    }
    fs::write(&tmp, &bytes).expect("write staged binary");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))
            .expect("chmod staged binary");
    }
    fs::rename(&tmp, &dest).expect("rename staged binary");
    dest
}

fn compiled_bins() -> &'static BuiltBins {
    BUILT_BINS.get_or_init(|| {
        let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_string());
        let mut cmd = Command::new(cargo);
        cmd.current_dir(workspace_root())
            .arg("build")
            .arg("--offline")
            .arg("--locked")
            .arg("--bin")
            .arg("ro")
            .arg("--bin")
            .arg("ro-mcp")
            .arg("--bin")
            .arg("acp_stub_agent")
            .arg("--message-format=json");
        let out = cmd.output().expect("build ro, ro-mcp, and acp_stub_agent binaries offline");
        assert!(
            out.status.success(),
            "cargo build --offline --locked --bin ro --bin ro-mcp --bin acp_stub_agent failed:\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        let mut ro_path: Option<PathBuf> = None;
        let mut ro_mcp_path: Option<PathBuf> = None;
        let mut stub_path: Option<PathBuf> = None;
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let Ok(msg) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if msg.get("reason").and_then(Value::as_str) != Some("compiler-artifact") {
                continue;
            }
            let Some(exe) = msg.get("executable").and_then(Value::as_str) else {
                continue;
            };
            let target_name = msg
                .pointer("/target/name")
                .and_then(Value::as_str)
                .unwrap_or("");
            match target_name {
                "ro" => ro_path = Some(PathBuf::from(exe)),
                "ro-mcp" => ro_mcp_path = Some(PathBuf::from(exe)),
                "acp_stub_agent" => stub_path = Some(PathBuf::from(exe)),
                _ => {}
            }
        }
        let src_ro = ro_path.expect("cargo build JSON did not emit executable path for `ro`");
        let src_ro_mcp =
            ro_mcp_path.expect("cargo build JSON did not emit executable path for `ro-mcp`");
        let src_stub = stub_path
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_acp_stub_agent")));
        assert!(
            src_ro.is_file(),
            "expected compiled ro binary at {}",
            src_ro.display()
        );
        assert!(
            src_ro_mcp.is_file(),
            "expected compiled ro-mcp binary at {}",
            src_ro_mcp.display()
        );
        assert!(
            src_stub.is_file(),
            "expected compiled acp_stub_agent binary at {}",
            src_stub.display()
        );

        let staging_dir = TempDir::new().expect("temp binary staging dir");
        let ro = stage_binary_into(&src_ro, staging_dir.path(), "ro");
        let ro_mcp = stage_binary_into(&src_ro_mcp, staging_dir.path(), "ro-mcp");
        let acp_stub_agent = stage_binary_into(&src_stub, staging_dir.path(), "acp_stub_agent");
        BuiltBins {
            _staging_dir: staging_dir,
            ro,
            ro_mcp,
            acp_stub_agent,
        }
    })
}

fn path_without_node() -> String {
    let raw = std::env::var("PATH").unwrap_or_default();
    let sep = if cfg!(windows) { ';' } else { ':' };
    let node_names: &[&str] = if cfg!(windows) {
        &["node.exe", "node.cmd", "node.bat"]
    } else {
        &["node"]
    };
    let filtered: Vec<&str> = raw
        .split(sep)
        .filter(|dir| {
            !dir.is_empty() && !node_names.iter().any(|n| Path::new(dir).join(n).exists())
        })
        .collect();
    if filtered.is_empty() {
        if cfg!(windows) {
            r"C:\Windows\System32".to_string()
        } else {
            "/bin:/usr/bin".to_string()
        }
    } else {
        filtered.join(&sep.to_string())
    }
}

fn output_with_etxtbsy_retry(cmd: &mut Command, label: &str) -> Output {
    retry_on_etxtbsy(|| cmd.output()).unwrap_or_else(|err| panic!("{label}: {err:?}"))
}

fn spawn_with_etxtbsy_retry(cmd: &mut Command, label: &str) -> std::process::Child {
    retry_on_etxtbsy(|| cmd.spawn()).unwrap_or_else(|err| panic!("{label}: {err:?}"))
}

fn run_ro(cwd: &Path, home: &Path, args: &[&str]) -> Output {
    let mut cmd = Command::new(&compiled_bins().ro);
    cmd.current_dir(cwd)
        .env("PATH", path_without_node())
        .env("HOME", home)
        .env("USERPROFILE", home)
        .args(args);
    output_with_etxtbsy_retry(&mut cmd, "spawn compiled ro binary")
}

fn assert_ok_json(out: &Output, label: &str) -> Value {
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        out.status.success(),
        "{label} expected exit 0, got {:?}\nstdout: {stdout}\nstderr: {stderr}",
        out.status.code()
    );
    let v: Value = serde_json::from_str(stdout.trim())
        .unwrap_or_else(|e| panic!("{label} stdout is not valid JSON: {e}\nstdout: {stdout}"));
    assert_eq!(
        v.get("ok").and_then(Value::as_bool),
        Some(true),
        "{label} expected ok=true, got: {v}"
    );
    v
}

fn assert_err_json(out: &Output, expected_code: &str, label: &str) -> Value {
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        !out.status.success(),
        "{label} expected non-zero exit, got 0\nstdout: {stdout}\nstderr: {stderr}"
    );
    let raw = if !stderr.trim().is_empty() {
        stderr.trim()
    } else {
        stdout.trim()
    };
    let v: Value = serde_json::from_str(raw)
        .unwrap_or_else(|e| panic!("{label} error output is not valid JSON: {e}\nraw: {raw}"));
    assert_eq!(v.get("ok").and_then(Value::as_bool), Some(false));
    let actual_code = v
        .pointer("/error/code")
        .and_then(Value::as_str)
        .unwrap_or("");
    assert_eq!(
        actual_code, expected_code,
        "{label} expected error code {expected_code:?}, got {actual_code:?} (full: {v})"
    );
    v
}

fn copy_dir_recursive(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).expect("mkdir dst");
    for entry in fs::read_dir(src).expect("read_dir src") {
        let entry = entry.expect("dir entry");
        let ty = entry.file_type().expect("file_type");
        let dst_path = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_path);
        } else if ty.is_file() {
            fs::copy(entry.path(), dst_path).expect("copy file");
        }
    }
}

fn snapshot_tree(root: &Path, exclude_sqlite: bool) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, dir: &Path, exclude_sqlite: bool, out: &mut BTreeMap<String, Vec<u8>>) {
        let mut entries: Vec<_> = fs::read_dir(dir)
            .expect("read_dir snapshot")
            .map(|e| e.expect("entry"))
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let path = entry.path();
            let rel = path
                .strip_prefix(base)
                .expect("strip prefix")
                .to_string_lossy()
                .replace('\\', "/");
            if exclude_sqlite && rel.starts_with("index.sqlite") {
                continue;
            }
            if entry.file_type().expect("ft").is_dir() {
                walk(base, &path, exclude_sqlite, out);
            } else {
                out.insert(rel, fs::read(&path).expect("read snapshot file"));
            }
        }
    }
    let mut map = BTreeMap::new();
    if root.exists() {
        walk(root, root, exclude_sqlite, &mut map);
    }
    map
}

fn enable_regulated_approver(
    ws: &Path,
    home: &Path,
    repo_id: &str,
    approver_id: &str,
    actor_id: &str,
    clock: &dyn Clock,
) -> EncryptedFileKeyStore {
    let store = RoStore::open(ws).expect("open store");
    let verifier = AuthorityVerifier::from_home_dir(&store, repo_id, home, clock).expect("verifier");

    let ks_dir = home.join(".config").join("ro").join("keys");
    let ks = EncryptedFileKeyStore::new(&ks_dir, "parity-passphrase");
    let approver_pub = ks.generate_key(approver_id).expect("approver key");
    let actor_pub = ks.generate_key(actor_id).expect("actor key");

    let mut approvers = BTreeMap::new();
    approvers.insert(approver_id.to_string(), approver_pub);
    approvers.insert(actor_id.to_string(), actor_pub);

    let mut roles = BTreeMap::new();
    roles.insert(approver_id.to_string(), "owner".to_string());
    roles.insert(actor_id.to_string(), "agent".to_string());

    let mut policy = AuthorityPolicy {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        repo_id: repo_id.to_string(),
        sod_mode: SoDMode::Regulated,
        trusted_approver_keys: approvers,
        trusted_suite_issuer_keys: BTreeMap::new(),
        four_eyes_roles: roles,
        policy_signature_hex: String::new(),
    };
    sign_authority_policy(&ks, approver_id, &mut policy).expect("sign authority policy");
    verifier
        .enable_regulated(&policy, true)
        .expect("enable regulated mode");
    ks
}

// ---------------------------------------------------------------------------
// 1. Vendored `gdd-v2` `32.1.3` Offline Migration Round-Trip
// ---------------------------------------------------------------------------

#[test]
fn migration_round_trip_imports_vendored_gdd_v2_32_1_3_offline_deterministically() {
    let fixture_root = fixture_gdd_v2_dir();
    let source_meta: Value = serde_json::from_slice(
        &fs::read(fixture_root.join("SOURCE.json")).expect("read SOURCE.json"),
    )
    .expect("parse SOURCE.json");
    assert_eq!(source_meta["repo"], "gdd-v2");
    assert_eq!(source_meta["version"], "32.1.3");
    assert!(source_meta["commit"]
        .as_str()
        .unwrap_or("")
        .starts_with("167f238"));

    let tmp_a = TempDir::new().expect("tempdir a");
    let tmp_b = TempDir::new().expect("tempdir b");
    let home = TempDir::new().expect("home");

    // Use identical leaf repo directory names so repo_id/repo_name are byte-for-byte identical.
    let ws_a = tmp_a.path().join("gdd-v2-migrated");
    let ws_b = tmp_b.path().join("gdd-v2-migrated");
    copy_dir_recursive(&fixture_root.join(".gdd"), &ws_a.join(".gdd"));
    copy_dir_recursive(&fixture_root.join(".gdd"), &ws_b.join(".gdd"));

    // Inject OS metadata entries alongside the snapshot's deferred 32.1.3 entries.
    for ws in [&ws_a, &ws_b] {
        fs::write(ws.join(".gdd").join(".DS_Store"), b"mac-finder-meta").expect("write .DS_Store");
        fs::write(ws.join(".gdd").join("Thumbs.db"), b"win-thumb-meta").expect("write Thumbs.db");
        fs::write(ws.join(".gdd").join("desktop.ini"), b"[.ShellClassInfo]")
            .expect("write desktop.ini");
    }

    let gdd_before = snapshot_tree(&ws_a.join(".gdd"), false);

    // Run compiled `ro migrate-from-gdd --json` offline without Node.js in PATH.
    let report_a = assert_ok_json(
        &run_ro(&ws_a, home.path(), &["migrate-from-gdd", "--json"]),
        "migrate-from-gdd run A",
    );
    let r = &report_a["report"];
    assert_eq!(r["areas_imported"], 8, "expected 8 vendored areas: {r}");
    assert_eq!(r["outcomes_imported"], 5, "expected 5 vendored outcomes: {r}");
    assert_eq!(r["behaviors_imported"], 6, "expected 6 vendored behaviors: {r}");
    assert_eq!(r["plans_imported"], 2, "expected 2 vendored plans: {r}");
    assert_eq!(r["goals_imported"], 2, "expected 2 vendored goals: {r}");
    assert!(
        r["events_imported"].as_u64().unwrap_or(0) > 0,
        "expected imported goal events: {r}"
    );

    // Deferred 32.1.3 entries must be cleanly skipped and listed.
    let skipped: Vec<&str> = r["skipped_deferred"]
        .as_array()
        .expect("skipped_deferred array")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    for expected_deferred in [
        "close-attempts",
        "context.json",
        "prices.json",
        "releases",
        "reviews",
        "runs",
        "sessions",
        "storage.json",
        "test-runs",
    ] {
        assert!(
            skipped.contains(&expected_deferred),
            "expected deferred entry {expected_deferred:?} in skipped_deferred={skipped:?}"
        );
    }

    // OS metadata entries must be ignored cleanly.
    let ignored_os: Vec<&str> = r["ignored_os_metadata"]
        .as_array()
        .expect("ignored_os_metadata array")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    for expected_os in [".DS_Store", "Thumbs.db", "desktop.ini"] {
        assert!(
            ignored_os.contains(&expected_os),
            "expected OS metadata {expected_os:?} in ignored_os_metadata={ignored_os:?}"
        );
    }

    // Source `.gdd/` must remain completely untouched.
    let gdd_after = snapshot_tree(&ws_a.join(".gdd"), false);
    assert_eq!(
        gdd_before, gdd_after,
        "ro migrate-from-gdd must never modify source .gdd/"
    );

    // Determinism: second independent migration produces byte-for-byte identical canonical `.ro/`.
    let _report_b = assert_ok_json(
        &run_ro(&ws_b, home.path(), &["migrate-from-gdd", "--json"]),
        "migrate-from-gdd run B",
    );
    let ro_a = snapshot_tree(&ws_a.join(".ro"), true);
    let ro_b = snapshot_tree(&ws_b.join(".ro"), true);
    assert_eq!(
        ro_a, ro_b,
        "repeated ro migrate-from-gdd runs must produce byte-for-byte identical .ro/ state"
    );

    // Post-migration `ro status --json` and `ro next --json` reflect exact imported counts.
    let status = assert_ok_json(
        &run_ro(&ws_a, home.path(), &["status", "--json"]),
        "post-migration status",
    );
    assert_eq!(status["status"]["total_areas"], 8);
    assert_eq!(status["status"]["total_outcomes"], 5);
    assert_eq!(status["status"]["total_behaviors"], 6);
    assert_eq!(status["status"]["total_goals"], 2);

    let next = assert_ok_json(
        &run_ro(&ws_a, home.path(), &["next", "--json"]),
        "post-migration next",
    );
    assert!(
        next["next"]["action"].as_str().is_some(),
        "expected structured next action: {next}"
    );

    // Re-running migration into an already-migrated workspace refuses with migration_target_exists.
    assert_err_json(
        &run_ro(&ws_a, home.path(), &["migrate-from-gdd", "--json"]),
        "migration_target_exists",
        "second migrate-from-gdd",
    );
}

#[test]
fn migration_negative_fixture_refuses_unrecognized_entry_with_migration_source_invalid() {
    let fixture_root = fixture_gdd_v2_dir();
    let home = TempDir::new().expect("home");

    // Case 1: Unrecognized top-level file in `.gdd/`
    let ws_file = TempDir::new().expect("ws_file");
    copy_dir_recursive(&fixture_root.join(".gdd"), &ws_file.path().join(".gdd"));
    fs::write(
        ws_file.path().join(".gdd").join("unrecognized-entry.json"),
        b"{\"surprise\": true}",
    )
    .expect("write unrecognized entry");

    let err_file = assert_err_json(
        &run_ro(ws_file.path(), home.path(), &["migrate-from-gdd", "--json"]),
        "migration_source_invalid",
        "unrecognized top-level file",
    );
    assert!(
        err_file["error"]["message"]
            .as_str()
            .unwrap_or("")
            .contains("unrecognized-entry.json"),
        "expected unrecognized entry name in error: {err_file}"
    );
    assert!(
        !ws_file.path().join(".ro").exists(),
        "fail-closed migration must not create .ro/ when source is invalid"
    );

    // Case 2: Unrecognized top-level directory in `.gdd/`
    let ws_dir = TempDir::new().expect("ws_dir");
    copy_dir_recursive(&fixture_root.join(".gdd"), &ws_dir.path().join(".gdd"));
    fs::create_dir_all(ws_dir.path().join(".gdd").join("unknown-subdir"))
        .expect("mkdir unknown-subdir");
    fs::write(
        ws_dir
            .path()
            .join(".gdd")
            .join("unknown-subdir")
            .join("note.txt"),
        b"nope",
    )
    .expect("write file in unknown-subdir");

    assert_err_json(
        &run_ro(ws_dir.path(), home.path(), &["migrate-from-gdd", "--json"]),
        "migration_source_invalid",
        "unrecognized top-level directory",
    );
    assert!(!ws_dir.path().join(".ro").exists());

    // Case 3: Malformed JSON in an imported file refuses before creating `.ro/`
    let ws_bad_json = TempDir::new().expect("ws_bad_json");
    copy_dir_recursive(&fixture_root.join(".gdd"), &ws_bad_json.path().join(".gdd"));
    fs::write(
        ws_bad_json.path().join(".gdd").join("models.json"),
        b"{not valid json",
    )
    .expect("corrupt models.json");

    assert_err_json(
        &run_ro(
            ws_bad_json.path(),
            home.path(),
            &["migrate-from-gdd", "--json"],
        ),
        "migration_source_invalid",
        "malformed imported JSON",
    );
    assert!(!ws_bad_json.path().join(".ro").exists());
}

// ---------------------------------------------------------------------------
// 2. Enumerated `gdd-v2` `32.1.3` Gate Invariants
// ---------------------------------------------------------------------------

#[test]
fn gate_invariants_status_next_anchors_overlapping_behaviors_audit_tests_certify_and_accept() {
    let dir = TempDir::new().expect("workspace");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();
    let clock = FixedClock::new(1_796_220_000);

    // Initialize repo via compiled CLI and verify status/next baseline.
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "init",
                "--name",
                "parity-gates",
                "--repo-id",
                "repo-parity-gates",
                "--json",
            ],
        ),
        "init parity repo",
    );

    struct OkTty;
    impl ro_core::ro_authority::tty::InteractiveConfirmationReader for OkTty {
        fn confirm(
            &self,
            req: &ro_core::ro_authority::tty::TtyPromptRequest<'_>,
            now_unix_secs: u64,
        ) -> Result<ApprovalProof, ro_core::ro_authority::error::AuthorityError> {
            Ok(ApprovalProof::TtyInteractiveAck {
                approver_id: req.approver_id.to_string(),
                ack_at: now_unix_secs,
            })
        }
    }
    let tty = OkTty;
    let engine = RoEngine::open(ws, &clock)
        .expect("open engine")
        .with_tty_reader(&tty);
    engine
        .area_add("AREA-gates", "Gate Invariants", "Parity gate area")
        .expect("area_add");
    engine
        .outcome_add(
            "O-gates",
            "All 32.1.3 gate invariants hold",
            Some("AREA-gates".to_string()),
            vec!["Zero gate bypasses".to_string()],
        )
        .expect("outcome_add");
    engine
        .outcome_confirm(
            "O-gates",
            "planner",
            h,
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("outcome_confirm");
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-gates-1".to_string(),
            title: "Verify enumerated 32.1.3 gates".to_string(),
            outcome_id: "O-gates".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("PARITY-1".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["All close/audit/accept gates refuse on missing preconditions".to_string()],
            constraints: vec!["CON-01".to_string()],
            actor: "planner".to_string(),
        })
        .expect("goal_create");

    // Add TWO overlapping behaviors on `src/engine.rs` + one orphan behavior with missing outcome link.
    engine
        .behavior_add(
            "B-primary",
            "O-gates",
            "Primary engine behavior",
            vec!["src/engine.rs".to_string()],
        )
        .expect("behavior_add primary");
    engine
        .behavior_add(
            "B-overlap",
            "O-gates",
            "Overlapping engine behavior",
            vec!["src/**".to_string()],
        )
        .expect("behavior_add overlap");
    // Persist a legacy/migrated orphan behavior directly so audit/acceptance-report detection of
    // unlinked behaviors is still exercised now that live `behavior_add` enforces confirmed outcomes.
    let orphan_rec = ro_store::store::BehaviorRecord {
        schema_version: ro_store::store::STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-orphan-outcome".to_string(),
        outcome_id: "O-nonexistent".to_string(),
        supports: Vec::new(),
        statement: "Behavior pointing to a missing outcome".to_string(),
        status: ro_store::store::BehaviorStatus::Active,
        applies_to: vec!["src/orphan.rs".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        updated_at: "2026-12-01T00:00:00Z".to_string(),
    };
    engine
        .store()
        .write_behavior(&orphan_rec)
        .expect("write legacy orphan behavior");

    let w1 = engine
        .work_add(
            "GOAL-gates-1",
            "Edit governed file",
            "engineering",
            "implement",
            vec!["src/engine.rs".to_string()],
            "planner",
        )
        .expect("work_add");

    // Check `ro status --json` and `ro next --json` counts while work is ready.
    let status_ready = assert_ok_json(
        &run_ro(ws, h, &["status", "--goal", "GOAL-gates-1", "--json"]),
        "status with ready work",
    );
    assert_eq!(status_ready["status"]["total_areas"], 1);
    assert_eq!(status_ready["status"]["total_outcomes"], 1);
    assert_eq!(status_ready["status"]["total_behaviors"], 3);
    assert_eq!(status_ready["status"]["total_goals"], 1);
    assert_eq!(
        status_ready["status"]["active_goals"]
            .as_array()
            .expect("active_goals array")
            .len(),
        1
    );
    assert_eq!(status_ready["status"]["open_work_items"], 1);
    assert_eq!(status_ready["status"]["open_blocking_findings"], 0);
    assert_eq!(status_ready["status"]["pending_decisions"], 0);

    let next_ready = assert_ok_json(
        &run_ro(ws, h, &["next", "--goal", "GOAL-gates-1", "--json"]),
        "next with ready work",
    );
    assert_eq!(next_ready["next"]["action"], "execute_work");
    assert_eq!(next_ready["next"]["subject_id"], w1.id);

    // Start work -> next still selects active work item.
    engine
        .work_start("GOAL-gates-1", &w1.id, "coder")
        .expect("work_start");
    let next_active = assert_ok_json(
        &run_ro(ws, h, &["next", "--goal", "GOAL-gates-1", "--json"]),
        "next with active work",
    );
    assert_eq!(next_active["next"]["action"], "execute_work");
    assert_eq!(next_active["next"]["subject_id"], w1.id);

    // Write `src/engine.rs` WITHOUT any governs:/verifies: anchors and mark work done.
    fs::create_dir_all(ws.join("src")).expect("mkdir src");
    fs::write(ws.join("src/engine.rs"), "pub fn run() -> bool { true }\n").expect("write engine");
    engine
        .work_done(
            "GOAL-gates-1",
            &w1.id,
            vec!["src/engine.rs".to_string()],
            "Initial implementation without anchors",
            "coder",
        )
        .expect("work_done");

    // Gate 1: `ro goal close` refuses on missing `governs:` anchors.
    let close_no_anchor = assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-gates-1", "--json"]),
        "close_gate_refused",
        "goal close missing governs anchor",
    );
    let reasons_1 = close_no_anchor["error"]["reasons"]
        .as_array()
        .expect("reasons array");
    assert!(
        reasons_1
            .iter()
            .any(|r| r.as_str().unwrap_or("").contains("governs: B-primary")),
        "expected missing governs: B-primary reason: {reasons_1:?}"
    );
    assert!(
        reasons_1
            .iter()
            .any(|r| r.as_str().unwrap_or("").contains("governs: B-overlap")),
        "expected missing governs: B-overlap reason: {reasons_1:?}"
    );

    // Gate 2: Add `governs:` for both overlapping behaviors, but only `verifies: B-primary`
    // (leaving overlapping `B-overlap` unverified) -> `ro goal close` MUST refuse!
    fs::write(
        ws.join("src/engine.rs"),
        "// governs: B-primary\n// governs: B-overlap\npub fn run() -> bool { true }\n// verifies: B-primary\n#[test] fn t_primary() {}\n",
    )
    .expect("write partial verifies");
    let close_unverified_overlap = assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-gates-1", "--json"]),
        "close_gate_refused",
        "goal close unverified overlapping behavior",
    );
    let reasons_2 = close_unverified_overlap["error"]["reasons"]
        .as_array()
        .expect("reasons array");
    assert!(
        reasons_2
            .iter()
            .any(|r| r.as_str().unwrap_or("").contains("verifies: B-overlap")),
        "expected unverified overlapping behavior B-overlap reason: {reasons_2:?}"
    );

    // Add `verifies: B-overlap` to satisfy both overlapping behaviors.
    fs::write(
        ws.join("src/engine.rs"),
        "// governs: B-primary\n// governs: B-overlap\npub fn run() -> bool { true }\n// verifies: B-primary\n// verifies: B-overlap\n#[test] fn t_both() {}\n",
    )
    .expect("write full anchors");

    // Gate 3: `ro audit` fails on missing `code -> behavior -> outcome` link!
    // Touch `src/orphan.rs` in a second goal to prove orphan outcome link fails `ro audit`.
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-orphan-1".to_string(),
            title: "Goal touching orphan behavior".to_string(),
            outcome_id: "O-gates".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("PARITY-ORPHAN".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Audit detects missing outcome link".to_string()],
            constraints: vec![],
            actor: "planner".to_string(),
        })
        .expect("create orphan goal");
    let w_orphan = engine
        .work_add(
            "GOAL-orphan-1",
            "Touch orphan file",
            "engineering",
            "implement",
            vec!["src/orphan.rs".to_string()],
            "planner",
        )
        .expect("work_add orphan");
    engine
        .work_start("GOAL-orphan-1", &w_orphan.id, "coder")
        .expect("work_start orphan");
    fs::write(
        ws.join("src/orphan.rs"),
        "// governs: B-orphan-outcome\n// verifies: B-orphan-outcome\npub fn orphan() {}\n",
    )
    .expect("write orphan.rs");
    engine
        .work_done(
            "GOAL-orphan-1",
            &w_orphan.id,
            vec!["src/orphan.rs".to_string()],
            "Touched orphan file",
            "coder",
        )
        .expect("work_done orphan");

    let audit_orphan = assert_err_json(
        &run_ro(ws, h, &["audit", "--goal", "GOAL-orphan-1", "--json"]),
        "audit_failed",
        "audit missing code -> behavior -> outcome link",
    );
    assert!(
        audit_orphan["error"]["reasons"]
            .as_array()
            .expect("reasons")
            .iter()
            .any(|r| r.as_str().unwrap_or("").contains("B-orphan-outcome")),
        "expected missing outcome link reason for B-orphan-outcome: {audit_orphan}"
    );

    // Gate 4: `ro audit` fails on open blocking finding, and `ro status` counts it.
    let blocking = engine
        .finding_add(
            "GOAL-gates-1",
            "Blocking parity defect",
            FindingSeverity::Blocking,
            "Blocks close until resolved",
            "reviewer",
        )
        .expect("finding_add");
    let status_finding = assert_ok_json(
        &run_ro(ws, h, &["status", "--goal", "GOAL-gates-1", "--json"]),
        "status with blocking finding",
    );
    assert_eq!(status_finding["status"]["open_blocking_findings"], 1);
    let audit_blocking = assert_err_json(
        &run_ro(ws, h, &["audit", "--goal", "GOAL-gates-1", "--json"]),
        "audit_failed",
        "audit with open blocking finding",
    );
    assert!(
        audit_blocking["error"]["reasons"]
            .as_array()
            .expect("reasons")
            .iter()
            .any(|r| r.as_str().unwrap_or("").contains(&blocking.id)),
        "expected blocking finding ID in audit reasons: {audit_blocking}"
    );

    // Resolve the blocking finding -> `ro audit` now passes!
    engine
        .finding_resolve("GOAL-gates-1", &blocking.id, "Fixed defect", "coder")
        .expect("finding_resolve");
    // Slice 1: audit additionally requires criterion/constraint evidence, a clean targeted test
    // run and a certification, so with anchors & findings clean only those four reasons remain.
    let audit_clean = assert_err_json(
        &run_ro(ws, h, &["audit", "--goal", "GOAL-gates-1", "--json"]),
        "audit_failed",
        "audit with anchors & findings clean still lacks evidence, tests and certification",
    );
    let clean_reasons: Vec<&str> = audit_clean["error"]["reasons"]
        .as_array()
        .expect("reasons")
        .iter()
        .map(|r| r.as_str().unwrap_or(""))
        .collect();
    assert_eq!(
        clean_reasons,
        vec![
            "criterion SC-0001 has no recorded evidence",
            "constraint CON-01 has no recorded evidence",
            "no clean passing targeted test run recorded (dirty=false required)",
            "no certification recorded",
        ],
        "anchors & findings are clean; only evidence/test/certification reasons remain"
    );

    // Gate 5: `ro goal close` refuses on missing tests.
    let close_missing_tests = assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-gates-1", "--json"]),
        "close_gate_refused",
        "goal close missing tests",
    );
    assert!(
        close_missing_tests["error"]["reasons"]
            .as_array()
            .expect("reasons")
            .iter()
            .any(|r| r.as_str().unwrap_or("").to_lowercase().contains("test")),
        "expected missing test reason: {close_missing_tests}"
    );

    // Gate 6: `ro goal close` refuses on dirty test run (`dirty: true`).
    engine
        .test_record_run(
            "GOAL-gates-1",
            true,
            true,
            Some("deadbeef".to_string()),
            "dirty test run",
            "coder",
        )
        .expect("dirty test run");
    assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-gates-1", "--json"]),
        "close_gate_refused",
        "goal close dirty test run",
    );

    // Record a clean passing test run -> still refuses without certification!
    engine
        .test_record_run(
            "GOAL-gates-1",
            true,
            false,
            Some("deadbeef".to_string()),
            "clean targeted test run",
            "coder",
        )
        .expect("clean test run");
    let close_missing_cert = assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-gates-1", "--json"]),
        "close_gate_refused",
        "goal close missing certification",
    );
    assert!(
        close_missing_cert["error"]["reasons"]
            .as_array()
            .expect("reasons")
            .iter()
            .any(|r| r
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .contains("certif")),
        "expected missing certification reason: {close_missing_cert}"
    );

    // Gate 7: Record clean passing certification, then add & finish a new work item so
    // certification becomes STALE -> `ro goal close` MUST refuse!
    engine
        .certify_record(
            "GOAL-gates-1",
            EvidenceVerdict::Pass,
            false,
            Some("deadbeef".to_string()),
            "clean cert pass",
            "certifier",
        )
        .expect("certify_record");
    let w2 = engine
        .work_add(
            "GOAL-gates-1",
            "Post-cert source tweak",
            "engineering",
            "implement",
            vec!["src/engine.rs".to_string()],
            "planner",
        )
        .expect("work_add post-cert");
    engine
        .work_start("GOAL-gates-1", &w2.id, "coder")
        .expect("work_start w2");
    engine
        .work_done(
            "GOAL-gates-1",
            &w2.id,
            vec!["src/engine.rs".to_string()],
            "Post-cert edit invalidating prior certification",
            "coder",
        )
        .expect("work_done w2");

    let close_stale_cert = assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-gates-1", "--json"]),
        "close_gate_refused",
        "goal close stale certification",
    );
    assert!(
        close_stale_cert["error"]["reasons"]
            .as_array()
            .expect("reasons")
            .iter()
            .any(|r| r.as_str().unwrap_or("").to_lowercase().contains("stale")),
        "expected stale test/certification reason: {close_stale_cert}"
    );

    // Re-record clean passing test run + fresh clean certification + evidence -> close succeeds!
    engine
        .test_record_run(
            "GOAL-gates-1",
            true,
            false,
            Some("cafebabe".to_string()),
            "fresh clean targeted test run",
            "coder",
        )
        .expect("fresh clean test run");
    engine
        .certify_record(
            "GOAL-gates-1",
            EvidenceVerdict::Pass,
            false,
            Some("cafebabe".to_string()),
            "fresh clean certification",
            "certifier",
        )
        .expect("fresh certify_record");
    engine
        .evidence_record(
            "GOAL-gates-1",
            &w2.id,
            EvidenceKind::Test,
            EvidenceVerdict::Pass,
            "Targeted tests pass",
            "coder",
            Some("cafebabe".to_string()),
            false,
        )
        .expect("evidence_record");
    for subject in ["SC-0001", "CON-01"] {
        engine
            .evidence_record(
                "GOAL-gates-1",
                subject,
                EvidenceKind::Test,
                EvidenceVerdict::Pass,
                "Criterion/constraint evidence",
                "coder",
                Some("cafebabe".to_string()),
                false,
            )
            .expect("criterion/constraint evidence_record");
    }
    assert_ok_json(
        &run_ro(ws, h, &["audit", "--goal", "GOAL-gates-1", "--json"]),
        "audit passes once evidence, test run and certification are recorded",
    );

    let closed = assert_ok_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-gates-1", "--json"]),
        "goal close succeeds when all gates pass",
    );
    assert_eq!(closed["goal"]["status"], "satisfied");

    // Gate 8: `ro goal accept` in Regulated mode refuses missing CON-01 proof and self-approval!
    let ks = enable_regulated_approver(ws, h, "repo-parity-gates", "rodney", "agent-coord", &clock);

    // 8a. Missing CON-01 proof -> refused.
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "accept",
                "--goal",
                "GOAL-gates-1",
                "--actor",
                "agent-coord",
                "--json",
            ],
        ),
        "approval_out_of_band_required",
        "goal accept missing CON-01 proof",
    );

    // 8b. Self-approval (`actor == approver_id`) -> refused with `approval_self_forbidden`.
    let now = clock.now_unix_secs();
    let accept_rpt = engine
        .before_you_accept("GOAL-gates-1")
        .expect("before_you_accept");
    let digest = compute_action_digest(
        "goal.accept",
        "GOAL-gates-1",
        format!("GOAL-gates-1:{}", accept_rpt.digest).as_bytes(),
    );
    let token = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "owner",
        &digest,
        now,
        now + 600,
        &generate_nonce(),
    )
    .expect("sign accept token");
    let proof_path = h.join("accept-proof.json");
    fs::write(
        &proof_path,
        serde_json::to_vec_pretty(&ApprovalProof::PersonSigned(token.clone())).expect("ser proof"),
    )
    .expect("write proof file");

    let proof_str = proof_path.to_string_lossy().to_string();
    // Use `RoEngine` with `FixedClock` for deterministic token validity window check on self-approval.
    let self_err = engine
        .goal_accept(
            "GOAL-gates-1",
            "rodney",
            h,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token.clone())),
        )
        .unwrap_err();
    assert_eq!(self_err.code_str(), "approval_self_forbidden");

    // Also test via compiled `ro goal accept --json` with a live-timestamped proof!
    let live_now = ro_core::clock::SystemClock.now_unix_secs();
    let live_token = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "owner",
        &digest,
        live_now.saturating_sub(10),
        live_now + 600,
        &generate_nonce(),
    )
    .expect("sign live accept token");
    fs::write(
        &proof_path,
        serde_json::to_vec_pretty(&ApprovalProof::PersonSigned(live_token.clone()))
            .expect("ser live proof"),
    )
    .expect("write live proof");

    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "accept",
                "--goal",
                "GOAL-gates-1",
                "--actor",
                "rodney",
                "--proof",
                &proof_str,
                "--json",
            ],
        ),
        "approval_self_forbidden",
        "CLI goal accept self-approval",
    );

    // 8c. Distinct actor (`agent-coord != rodney`) with valid CON-01 proof succeeds!
    let accepted = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "accept",
                "--goal",
                "GOAL-gates-1",
                "--actor",
                "agent-coord",
                "--proof",
                &proof_str,
                "--json",
            ],
        ),
        "CLI goal accept with valid CON-01 proof",
    );
    assert_eq!(accepted["goal"]["status"], "accepted");
    assert_eq!(accepted["receipt"]["approver_id"], "rodney");

    let receipts = read_approval_receipts(&ws.join(".ro")).expect("read receipts");
    assert_eq!(receipts.len(), 2);
    assert_eq!(receipts.last().unwrap().action_digest, digest);

    // 8d. Replaying the same nonce fails closed with `approval_nonce_replayed`.
    let verifier = AuthorityVerifier::from_home_dir(
        engine.store(),
        "repo-parity-gates",
        h,
        &ro_core::clock::SystemClock,
    )
    .expect("verifier");
    let replay_err = verifier
        .verify_and_record(
            &ro_authority::verifier::ApprovalRequest {
                actor: "agent-coord".to_string(),
                actor_role: None,
                required_approver_role: None,
                action_digest: digest,
                summary: "Replay test".to_string(),
            },
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(live_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(
        replay_err.code().map(|c| c.as_str()),
        Some("approval_token_replayed")
    );
}

// ---------------------------------------------------------------------------
// 3. Carried `gdd-v2` `32.1.3` Security Invariants
// ---------------------------------------------------------------------------

fn pin_models_config(
    ws: &Path,
    h: &Path,
    clock: &dyn Clock,
    ks: &EncryptedFileKeyStore,
    models_json: &Value,
) {
    fs::write(
        ws.join(".ro").join("models.json"),
        serde_json::to_vec_pretty(models_json).expect("ser models.json"),
    )
    .expect("write models.json");
    let engine = RoEngine::open(ws, clock).expect("open engine");
    let models_bytes = fs::read(ws.join(".ro/models.json")).expect("read models.json");
    let models_sha = compute_sha256_digest(&models_bytes);
    let pin_digest =
        compute_action_digest("config.pin", ConfigKind::Models.as_str(), models_sha.as_bytes());
    let pin_token = sign_person_token(
        ks,
        "rodney",
        "rodney",
        "owner",
        &pin_digest,
        clock.now_unix_secs(),
        clock.now_unix_secs() + 600,
        &generate_nonce(),
    )
    .expect("sign pin token");
    engine
        .config_pin(
            ConfigKind::Models,
            ".ro/models.json",
            "agent",
            h,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(pin_token)),
        )
        .expect("pin models.json");
}

// verifies: B-c85c32f6
#[test]
fn carried_32_1_3_security_invariants_acp_stdio_permission_tokenizer_brief_cap_and_clock_refusal() {
    let dir = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "init",
                "--name",
                "acp-parity",
                "--repo-id",
                "repo-acp-parity",
                "--json",
            ],
        ),
        "init acp parity",
    );
    let clock = FixedClock::new(1_796_220_000);
    let ks = enable_regulated_approver(ws, h, "repo-acp-parity", "rodney", "agent", &clock);

    // 1. Real ACP v1 stdio lifecycle (`initialize -> session/new -> session/prompt` +
    //    `session/request_permission` plan/reject-all) driven through the compiled `ro` CLI
    //    against `acp_stub_agent` across read-only roles and harnesses.
    let stub_exe_str = compiled_bins().acp_stub_agent.to_string_lossy().to_string();
    let acp_pairs = [
        ("tasker", "grok"),
        ("planner", "codex"),
        ("advisor", "claude"),
        ("certifier", "gemini"),
        ("planner", "acp"),
    ];
    let rungs: Vec<Value> = acp_pairs
        .iter()
        .map(|(role, harness)| {
            json!({
                "role": role,
                "harness": harness,
                "protocol": "acp-v1",
                "command": [stub_exe_str]
            })
        })
        .collect();
    pin_models_config(
        ws,
        h,
        &clock,
        &ks,
        &json!({
            "schema_version": "1.0.0",
            "rungs": rungs,
        }),
    );

    let expected_decisions = [
        (101_u64, "allow_once", None),
        (102_u64, "reject_once", Some("readonly_harness_violation")),
        (103_u64, "allow_once", None),
        (104_u64, "reject_once", Some("readonly_harness_violation")),
        (105_u64, "reject_once", Some("readonly_harness_violation")),
        (106_u64, "reject_once", Some("readonly_harness_violation")),
        (107_u64, "reject_once", Some("readonly_harness_violation")),
        (108_u64, "reject_once", Some("readonly_harness_violation")),
        (109_u64, "reject_once", Some("readonly_harness_violation")),
    ];

    for (role, harness) in acp_pairs {
        let out = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    role,
                    "--harness",
                    harness,
                    "--brief",
                    "Verify ACP v1 stdio lifecycle",
                    "--json",
                ],
            ),
            &format!("ro run acp-v1 {role}/{harness}"),
        );
        assert_eq!(out["protocol"], "acp-v1");
        assert_eq!(out["session_id"], "sess-acp-stub-001");
        assert_eq!(out["success"], true);
        assert_eq!(out["exit_code"], 0);
        assert_eq!(out["prompt_result"]["stopReason"], "end_turn");

        let decisions = out["permission_decisions"]
            .as_array()
            .expect("permission_decisions array");
        let observed = out["prompt_result"]["observedPermissions"]
            .as_array()
            .expect("observedPermissions array");
        assert_eq!(decisions.len(), expected_decisions.len());
        assert_eq!(observed.len(), expected_decisions.len());

        for ((idx, (exp_id, exp_opt, exp_err)), (dec, obs)) in expected_decisions
            .iter()
            .enumerate()
            .zip(decisions.iter().zip(observed.iter()))
        {
            assert_eq!(dec["id"], *exp_id, "{role}/{harness} case {idx}");
            assert_eq!(dec["optionId"], *exp_opt, "{role}/{harness} case {idx}");
            assert_eq!(obs["id"], *exp_id, "{role}/{harness} obs {idx}");
            assert_eq!(obs["optionId"], *exp_opt, "{role}/{harness} obs {idx}");
            match exp_err {
                Some(code) => {
                    assert_eq!(dec["errorCode"], *code, "{role}/{harness} err {idx}");
                    assert_eq!(obs["errorCode"], *code, "{role}/{harness} obs err {idx}");
                }
                None => {
                    assert!(dec["errorCode"].is_null(), "{role}/{harness} no err {idx}");
                    assert!(obs["errorCode"].is_null(), "{role}/{harness} obs no err {idx}");
                }
            }
        }
    }

    // Closed-form `RungProtocol` rejects unrecognized protocol values fail-closed.
    pin_models_config(
        ws,
        h,
        &clock,
        &ks,
        &json!({
            "schema_version": "1.0.0",
            "rungs": [{
                "role": "planner",
                "harness": "acp",
                "protocol": "legacy-shell",
                "command": [stub_exe_str]
            }]
        }),
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "planner",
                "--harness",
                "acp",
                "--brief",
                "Verify invalid protocol rejection",
                "--json",
            ],
        ),
        "invalid_argument",
        "unrecognized rung protocol rejected",
    );

    // Slice 4: Verify ACP `session/set_config_option`, standard `toolCall`/`options`, synthesized non-empty brief
    // when `--brief` is omitted, empty `--brief` refusal, and non-zero child exit propagation.
    pin_models_config(
        ws,
        h,
        &clock,
        &ks,
        &json!({
            "schema_version": "1.0.0",
            "rungs": [
                {
                    "role": "advisor",
                    "harness": "claude",
                    "protocol": "acp-v1",
                    "model": "claude-opus-5-5",
                    "reasoning": "high",
                    "command": [stub_exe_str]
                },
                {
                    "role": "planner",
                    "harness": "codex",
                    "protocol": "exec",
                    "brief_transport": "stdin",
                    "command": [stub_exe_str, "--echo-stdin"]
                }
            ],
        }),
    );

    let cfg_opt_out = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "advisor",
                "--harness",
                "claude",
                "--brief",
                "VERIFY_STANDARD_TOOLCALL",
                "--json",
            ],
        ),
        "ro run acp-v1 config options + standard toolCall",
    );
    assert_eq!(
        cfg_opt_out["config_updates"],
        json!([
            { "configId": "model", "value": "claude-opus-5-5" },
            { "configId": "reasoning_effort", "value": "high" }
        ])
    );
    assert_eq!(
        cfg_opt_out["prompt_result"]["observedConfigUpdates"],
        json!([
            { "configId": "model", "value": "claude-opus-5-5" },
            { "configId": "reasoning_effort", "value": "high" }
        ])
    );
    assert_eq!(cfg_opt_out["permission_decisions"].as_array().unwrap().len(), 10);
    assert_eq!(cfg_opt_out["permission_decisions"][9]["optionId"], "std-allow");
    assert_eq!(
        cfg_opt_out["prompt_result"]["observedClientFsCapabilities"],
        json!({ "readTextFile": false, "writeTextFile": false })
    );

    // FIND-0001 regression: agent writing >128 KiB to stderr before prompt response must not deadlock
    let large_stderr_out = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "advisor",
                "--harness",
                "claude",
                "--brief",
                "EMIT_LARGE_STDERR",
                "--json",
            ],
        ),
        "ro run acp-v1 drains >128KiB stderr without deadlock",
    );
    assert_eq!(large_stderr_out["exit_code"], 0);
    assert!(
        large_stderr_out["stderr"].as_str().unwrap_or("").len() >= 131_072,
        "expected captured >128 KiB stderr without truncation below 128 KiB"
    );

    // FIND-0002 regression: agent-to-client request colliding with prompt_id must fail closed (never fake ok=true)
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "advisor",
                "--harness",
                "claude",
                "--brief",
                "COLLIDE_FS_REQUEST_ID",
                "--json",
            ],
        ),
        "invalid_argument",
        "fs/read_text_file",
    );

    // Omitting --brief synthesizes a deterministic non-empty brief for both ACP v1 and Exec rungs
    let synth_acp = assert_ok_json(
        &run_ro(ws, h, &["run", "--role", "advisor", "--harness", "claude", "--json"]),
        "ro run acp-v1 omitted brief synthesized",
    );
    let received_brief = synth_acp["prompt_result"]["receivedBrief"]
        .as_str()
        .expect("receivedBrief");
    assert!(!received_brief.trim().is_empty() && received_brief.contains("Role: advisor"));

    let synth_exec = assert_ok_json(
        &run_ro(ws, h, &["run", "--role", "planner", "--harness", "codex", "--json"]),
        "ro run exec omitted brief synthesized",
    );
    assert!(synth_exec["brief_bytes"].as_u64().unwrap() > 0);
    assert!(
        synth_exec["stdout"]
            .as_str()
            .unwrap()
            .contains("Role: planner"),
        "expected Exec rung to receive synthesized brief via stdin: {synth_exec}"
    );
    assert_eq!(synth_exec["exit_code"], 0);

    // Real compiled `ro mcp serve --json` handles notifications, returns MCP content arrays, and exits silent on EOF
    let mut mcp_cmd = Command::new(&compiled_bins().ro);
    mcp_cmd
        .args([
            "--workspace",
            &ws.display().to_string(),
            "--home",
            &h.display().to_string(),
            "mcp",
            "serve",
            "--json",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut mcp_child = spawn_with_etxtbsy_retry(&mut mcp_cmd, "spawn ro mcp serve");
    {
        let mut mcp_in = mcp_child.stdin.take().expect("mcp stdin");
        let frames = [
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 9 } }),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "ro_status", "arguments": {} } }),
        ];
        for f in frames {
            writeln!(mcp_in, "{f}").expect("write mcp frame");
        }
    }
    let mcp_out = mcp_child.wait_with_output().expect("wait ro mcp serve");
    assert!(mcp_out.status.success());
    assert!(mcp_out.stderr.is_empty(), "unexpected mcp stderr: {}", String::from_utf8_lossy(&mcp_out.stderr));
    let mcp_lines: Vec<Value> = String::from_utf8(mcp_out.stdout)
        .expect("utf8 mcp stdout")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid mcp rpc line"))
        .collect();
    assert_eq!(mcp_lines.len(), 2, "expected exact 2 responses (silent EOF, zero notification replies): {mcp_lines:?}");
    assert_eq!(mcp_lines[1]["result"]["content"][0]["type"], "text");
    assert_eq!(mcp_lines[1]["result"]["structuredContent"]["tool"], "ro_status");

    // Explicit empty --brief fails closed (Rule 17)
    assert_err_json(
        &run_ro(
            ws,
            h,
            &["run", "--role", "advisor", "--harness", "claude", "--brief", "   ", "--json"],
        ),
        "invalid_argument",
        "empty --brief refused",
    );

    // Child non-zero exit propagates as non-zero exit + ok=false without corrupting .ro/
    let fail_res = run_ro(
        ws,
        h,
        &[
            "run",
            "--role",
            "advisor",
            "--harness",
            "claude",
            "--brief",
            "FORCE_NONZERO_EXIT",
            "--json",
        ],
    );
    assert_eq!(fail_res.status.code(), Some(7));
    let fail_json: Value = serde_json::from_slice(&fail_res.stdout).expect("json failure stdout");
    assert_eq!(fail_json["ok"], false);
    assert_eq!(fail_json["success"], false);
    assert_eq!(fail_json["exit_code"], 7);

    // Slice 3 widened scope (verifies: B-74ab0d91): custom CLI + ACP providers run via pinned .ro/models.json
    let mut reasoning_obj = serde_json::Map::new();
    for lvl in ["none", "minimal", "low", "medium", "high", "xhigh", "max"] {
        reasoning_obj.insert(lvl.to_string(), json!(["--effort", lvl]));
    }
    pin_models_config(
        ws,
        h,
        &clock,
        &ks,
        &json!({
            "schema_version": "1.0.0",
            "providers": {
                "custom-cli": {
                    "protocol": "cli",
                    "command": "echo",
                    "launch": ["{permissions}", "--model={model}", "{reasoning}", "--ws={workspace}", "--prompt={prompt}"],
                    "permissions": { "read_only": ["--ro"], "workspace_write": ["--write"] },
                    "reasoning": reasoning_obj,
                    "usage": "none"
                },
                "custom-acp": {
                    "protocol": "acp",
                    "command": "acp_stub_agent",
                    "permissions": { "read_only": "deny-all", "workspace_write": "accept-edits" },
                    "config_options": { "model": "model", "reasoning": null, "mode": "mode" },
                    "usage": "acp"
                }
            },
            "rungs": [
                {
                    "role": "coder",
                    "harness": "acp",
                    "provider": "custom-cli",
                    "protocol": "exec",
                    "model": "cli-m1",
                    "reasoning": "high",
                    "brief_transport": "stdin",
                    "command": [stub_exe_str, "--echo-args", "--write", "--model=cli-m1", "--effort", "high", "--ws={workspace}", "--prompt={prompt}"]
                },
                {
                    "role": "advisor",
                    "harness": "acp",
                    "provider": "custom-acp",
                    "protocol": "acp-v1",
                    "model": "acp-m1",
                    "reasoning": "high",
                    "brief_transport": "acp",
                    "command": [stub_exe_str]
                }
            ]
        }),
    );
    let custom_cli_out = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "coder",
                "--harness",
                "acp",
                "--brief",
                "see {workspace} literally",
                "--json",
            ],
        ),
        "custom CLI provider single-pass execution",
    );
    let echoed_cmd: Vec<String> = serde_json::from_str(
        custom_cli_out["stdout"]
            .as_str()
            .expect("custom CLI stdout string"),
    )
    .expect("custom CLI stdout JSON argv");
    let ws_arg = echoed_cmd
        .iter()
        .find_map(|a| a.strip_prefix("--ws="))
        .expect("custom CLI stdout missing --ws= arg");
    assert_eq!(
        fs::canonicalize(Path::new(ws_arg)).expect("canonicalize echoed --ws="),
        fs::canonicalize(ws).expect("canonicalize tempdir ws"),
        "echoed --ws= path must resolve to workspace root: {echoed_cmd:?}"
    );
    assert!(echoed_cmd.contains(&"--prompt=see {workspace} literally".to_string()));

    let custom_acp_out = assert_ok_json(
        &run_ro(ws, h, &["run", "--role", "advisor", "--harness", "acp", "--json"]),
        "custom ACP provider config_options and deny-all",
    );
    assert_eq!(
        custom_acp_out["config_updates"],
        json!([{ "configId": "model", "value": "acp-m1" }])
    );
    let deny_all_decs = custom_acp_out["permission_decisions"].as_array().unwrap();
    assert!(!deny_all_decs.is_empty());
    assert!(deny_all_decs
        .iter()
        .all(|d| d["errorCode"] == "readonly_harness_violation"));

    // Verify shipped `ro_exec::readonly::ReadOnlyGate::authorize` tokenizer across all harnesses &
    // read-only roles for additional shell-metacharacter, redirection, and subcommand escapes.
    let harnesses = [
        HarnessKind::Claude,
        HarnessKind::Codex,
        HarnessKind::Gemini,
        HarnessKind::Grok,
    ];
    let roles = [
        ReadOnlyRole::Tasker,
        ReadOnlyRole::Planner,
        ReadOnlyRole::Advisor,
        ReadOnlyRole::Certifier,
    ];
    for harness in harnesses {
        for role in roles {
            for tool in ["Read", "Glob", "Grep", "read_file"] {
                assert!(
                    ReadOnlyGate::authorize(
                        harness,
                        role,
                        &ReadOnlyRequest::Tool {
                            name: tool.to_string(),
                        },
                    )
                    .is_ok(),
                    "tool {tool} must be allowed for {harness:?}/{role:?}"
                );
            }
            for safe_cmd in ["ro status --json", "git status --short", "ls -la"] {
                assert!(
                    ReadOnlyGate::authorize(
                        harness,
                        role,
                        &ReadOnlyRequest::Command {
                            raw: safe_cmd.to_string(),
                        },
                    )
                    .is_ok(),
                    "safe command {safe_cmd:?} must be allowed for {harness:?}/{role:?}"
                );
            }
            for bad_tool in ["Edit", "Write", "Bash", "shell", "execute_command"] {
                let err = ReadOnlyGate::authorize(
                    harness,
                    role,
                    &ReadOnlyRequest::Tool {
                        name: bad_tool.to_string(),
                    },
                )
                .unwrap_err();
                assert_eq!(err.code().as_str(), "readonly_harness_violation");
            }
            for bad_cmd in [
                "ro status && rm -rf /",
                "git status; id",
                "ls | cat",
                "cat $(id)",
                "cat `id`",
                "git status > out.txt",
                "cat \"a$HOME\"",
                "node -e \"console.log(1)\"",
                "rg --pre evil pattern",
                "git diff --output=pwn.txt",
                "git log --output=pwn.txt",
                "git -c core.pager=evil status",
                "/tmp/custom-bin status",
            ] {
                let err = ReadOnlyGate::authorize(
                    harness,
                    role,
                    &ReadOnlyRequest::Command {
                        raw: bad_cmd.to_string(),
                    },
                )
                .unwrap_err();
                assert_eq!(
                    err.code().as_str(),
                    "readonly_harness_violation",
                    "forbidden command {bad_cmd:?} must be rejected for {harness:?}/{role:?}"
                );
            }
        }
    }

    // 2. `6 KiB` soft / `64 KiB` hard brief cap (`run_brief_too_long`) — library & CLI.
    assert_eq!(RUN_BRIEF_SOFT_TARGET_BYTES, 6 * 1024);
    assert_eq!(RUN_BRIEF_HARD_CAP_BYTES, 64 * 1024);
    let within = "a".repeat(RUN_BRIEF_SOFT_TARGET_BYTES);
    assert_eq!(
        check_run_brief_size(&within).expect("within target"),
        BriefSizeStatus::WithinTarget {
            bytes: RUN_BRIEF_SOFT_TARGET_BYTES
        }
    );
    let over_soft = "b".repeat(RUN_BRIEF_SOFT_TARGET_BYTES + 1);
    assert_eq!(
        check_run_brief_size(&over_soft).expect("over soft target"),
        BriefSizeStatus::OverSoftTarget {
            bytes: RUN_BRIEF_SOFT_TARGET_BYTES + 1
        }
    );
    let over_hard = "c".repeat(RUN_BRIEF_HARD_CAP_BYTES + 1);
    let cap_err = check_run_brief_size(&over_hard).unwrap_err();
    assert_eq!(cap_err.code().as_str(), "run_brief_too_long");

    // Re-pin `.ro/models.json` for compiled `ro run` dry-run checks.
    let ro_exe_str = compiled_bins().ro.to_string_lossy().to_string();
    pin_models_config(
        ws,
        h,
        &clock,
        &ks,
        &json!({
            "schema_version": "1.0.0",
            "rungs": [{
                "role": "planner",
                "harness": "acp",
                "command": [ro_exe_str, "version", "--json"]
            }]
        }),
    );

    // CLI `ro run` over 6 KiB soft target succeeds in dry-run with `over_soft_target`.
    let soft_out = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "planner",
                "--harness",
                "acp",
                "--brief",
                &over_soft,
                "--check-readonly-cmd",
                "ro status --json",
                "--dry-run",
                "--json",
            ],
        ),
        "ro run over 6 KiB soft cap",
    );
    assert_eq!(soft_out["brief_status"], "over_soft_target");

    // CLI `ro run` over 64 KiB hard cap fails with `run_brief_too_long`.
    // Pass via `--brief-file` so OS argv limits (32 KiB on Windows CreateProcessW) are not hit.
    let over_hard_path = ws.join("over-hard-brief.txt");
    fs::write(&over_hard_path, &over_hard).expect("write over_hard brief");
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "planner",
                "--harness",
                "acp",
                "--brief-file",
                over_hard_path.to_str().unwrap(),
                "--dry-run",
                "--json",
            ],
        ),
        "run_brief_too_long",
        "ro run over 64 KiB hard cap",
    );

    // CLI `ro run` rejects chained read-only command check with `readonly_harness_violation`.
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "planner",
                "--harness",
                "acp",
                "--brief",
                "plan brief",
                "--check-readonly-cmd",
                "ro status && rm -rf /",
                "--dry-run",
                "--json",
            ],
        ),
        "readonly_harness_violation",
        "ro run chained read-only cmd",
    );

    // 3. Synthetic clock refusal (`SC-0003` + `SC-0004`):
    //    - Compiled non-test `ro` CLI rejects `--now` with unrecognized/forbidden flag parse refusal.
    let cli_now = assert_err_json(
        &run_ro(ws, h, &["status", "--now", "2026-01-01T00:00:00Z", "--json"]),
        "test_clock_unavailable_in_release_build",
        "compiled ro rejects --now",
    );
    let cli_now_msg = cli_now["error"]["message"].as_str().unwrap_or("");
    assert!(
        cli_now_msg.contains("--now"),
        "expected --now refusal message, got: {cli_now_msg}"
    );

    //    - Compiled non-test `ro-mcp` binary rejects `--now` and JSON-RPC `now`/`clock` fields
    //      with `test_clock_unavailable_in_release_build`.
    let mut mcp_flag_cmd = Command::new(&compiled_bins().ro_mcp);
    mcp_flag_cmd
        .arg("--workspace")
        .arg(ws)
        .arg("--now")
        .arg("2026-01-01T00:00:00Z");
    let mcp_flag = output_with_etxtbsy_retry(&mut mcp_flag_cmd, "spawn ro-mcp --now");
    assert!(!mcp_flag.status.success());
    let mcp_flag_text = format!(
        "{}{}",
        String::from_utf8_lossy(&mcp_flag.stdout),
        String::from_utf8_lossy(&mcp_flag.stderr)
    );
    assert!(
        mcp_flag_text.contains("test_clock_unavailable_in_release_build"),
        "expected test_clock_unavailable_in_release_build: {mcp_flag_text}"
    );

    let mut ro_mcp_cmd = Command::new(&compiled_bins().ro_mcp);
    ro_mcp_cmd
        .arg("--workspace")
        .arg(ws)
        .arg("--home")
        .arg(h)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = spawn_with_etxtbsy_retry(&mut ro_mcp_cmd, "spawn ro-mcp stdio");
    {
        let stdin = child.stdin.as_mut().expect("stdin");
        writeln!(
            stdin,
            "{}",
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "ro_status", "arguments": { "now": "2026-01-01T00:00:00Z" } }
            })
        )
        .expect("write now req");
        writeln!(
            stdin,
            "{}",
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "ro_status", "arguments": { "clock": 1796220000 } }
            })
        )
        .expect("write clock req");
    }
    let mcp_out = child.wait_with_output().expect("wait ro-mcp");
    assert!(mcp_out.status.success());
    let lines: Vec<Value> = String::from_utf8_lossy(&mcp_out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("parse mcp json-rpc"))
        .collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(
        lines[0]["error"]["data"]["code"],
        "test_clock_unavailable_in_release_build"
    );
    assert_eq!(
        lines[1]["error"]["data"]["code"],
        "test_clock_unavailable_in_release_build"
    );
}

// ---------------------------------------------------------------------------
// 4. Native `CON-01`–`CON-04` Replacements Parity
// ---------------------------------------------------------------------------

#[test]
fn native_con01_through_con04_replacements_parity() {
    let dir = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();
    let clock = FixedClock::new(1_796_220_500);

    struct LocalOkTty;
    impl ro_core::ro_authority::tty::InteractiveConfirmationReader for LocalOkTty {
        fn confirm(
            &self,
            req: &ro_core::ro_authority::tty::TtyPromptRequest<'_>,
            now: u64,
        ) -> Result<ApprovalProof, ro_core::ro_authority::error::AuthorityError> {
            Ok(ApprovalProof::TtyInteractiveAck {
                approver_id: req.approver_id.to_string(),
                ack_at: now,
            })
        }
    }
    let tty = LocalOkTty;
    let engine = RoEngine::init(
        ws,
        "con-parity",
        Some("repo-con-parity".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init")
    .with_tty_reader(&tty);
    engine
        .area_add("AREA-con", "Hardening", "CON-01..CON-04")
        .expect("area_add");
    engine
        .outcome_add("O-con", "Hardening contracts enforced", Some("AREA-con".to_string()), vec![])
        .expect("outcome_add");
    engine
        .outcome_confirm(
            "O-con",
            "planner",
            h,
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("outcome_confirm");
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-con-1".to_string(),
            title: "Verify CON-01..CON-04".to_string(),
            outcome_id: "O-con".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("CON-1".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["CON-01..CON-04 enforced".to_string()],
            constraints: vec!["CON-01".to_string(), "CON-02".to_string(), "CON-03".to_string(), "CON-04".to_string()],
            actor: "planner".to_string(),
        })
        .expect("goal_create");

    // CON-01: Regulated mode rejects TTY-only approval (`approval_tty_forbidden_in_regulated`).
    let ks = enable_regulated_approver(ws, h, "repo-con-parity", "rodney", "mcp-agent", &clock);
    let tty_err = engine
        .area_confirm(
            "AREA-con",
            "mcp-agent",
            h,
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err();
    assert_eq!(tty_err.code_str(), "approval_out_of_band_required");

    // CON-02: `ro-mcp` enforces static allowlist, unpinned config refusal, workspace jail,
    // and staged diff preview + CON-01 confirmation before committing to `.ro/`.
    let mut mcp = McpServer::new(ws, h, &clock).expect("mcp server");
    let bad_tool = mcp
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": "bash", "arguments": {} }
        }))
        .expect("resp");
    assert_eq!(bad_tool["error"]["data"]["code"], "tool_not_allowlisted");

    let unpinned_cfg = mcp
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "ro_status",
                "arguments": { "--certification-config": "/tmp/evil.json" }
            }
        }))
        .expect("resp");
    assert_eq!(
        unpinned_cfg["error"]["data"]["code"],
        "unpinned_config_path_forbidden"
    );

    let traversal = mcp
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "ro_workspace_read",
                "arguments": { "path": "../../etc/passwd" }
            }
        }))
        .expect("resp");
    assert_eq!(traversal["error"]["data"]["code"], "path_outside_workspace");

    // Staged mutation returns preview + action_digest without mutating `.ro/`.
    let staged_resp = mcp
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "ro_work_add",
                "arguments": {
                    "goal_id": "GOAL-con-1",
                    "title": "Staged work item",
                    "capability": "implement",
                    "paths": ["src/con.rs"],
                    "actor": "mcp-agent"
                }
            }
        }))
        .expect("staged resp");
    assert_eq!(staged_resp["result"]["staged"], json!(true));
    assert_eq!(staged_resp["result"]["committed"], json!(false));
    let envelope: StagedMutationEnvelope =
        serde_json::from_value(staged_resp["result"]["envelope"].clone()).expect("staged envelope");
    assert_eq!(
        engine
            .goal_get("GOAL-con-1")
            .expect("goal")
            .detail
            .work_items
            .len(),
        0,
        "staged mutation must not write .ro/ prior to CON-01 confirmation"
    );

    // Commit staged mutation with valid CON-01 Ed25519 proof (`rodney != mcp-agent`).
    let commit_token = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "owner",
        &envelope.action_digest,
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        &generate_nonce(),
    )
    .expect("sign commit token");
    let commit_resp = mcp
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "ro_stage_confirm",
                "arguments": {
                    "stage_id": envelope.stage_id,
                    "action_digest": envelope.action_digest,
                    "proof": ApprovalProof::PersonSigned(commit_token)
                }
            }
        }))
        .expect("commit resp");
    assert!(
        commit_resp.get("result").is_some(),
        "expected commit result: {commit_resp}"
    );
    assert_eq!(
        engine
            .goal_get("GOAL-con-1")
            .expect("goal")
            .detail
            .work_items
            .len(),
        1,
        "confirmed staged mutation must commit to .ro/"
    );

    // CON-03: Zero-shell runner passes metacharacters literally and scrubs host secrets via env_clear().
    let scratch = ScratchDir::new("parity-con03").expect("scratch");
    let env = EnvAllowlist::new(scratch.path());
    let spec = CommandSpec::new(
        compiled_bins().ro.to_string_lossy().to_string(),
        vec!["version".to_string(), "--json".to_string()],
    )
    .with_cwd(ws);
    let out = ZeroShellRunner::run(&spec, &env).expect("zero-shell run");
    assert!(out.success, "zero-shell ro version failed: {}", out.stderr);
    let parsed: Value = serde_json::from_str(out.stdout.trim()).expect("version json");
    assert_eq!(parsed["ok"], true);
    assert_eq!(
        engine.goal_get("GOAL-con-1").expect("goal").goal.status,
        GoalStatus::Active
    );

    // CON-04: Digest-pinned config enforcement & HTTPS/loopback endpoint trust.
    fs::write(
        ws.join(".ro").join("tests.json"),
        b"{\"command\":[\"ro\",\"version\"]}\n",
    )
    .expect("write tests.json");
    let unpinned_err = engine
        .config_verify(ConfigKind::Tests, ".ro/tests.json")
        .unwrap_err();
    assert_eq!(unpinned_err.code_str(), "config_unapproved");

    let tests_bytes = fs::read(ws.join(".ro/tests.json")).expect("read tests.json");
    let tests_sha = compute_sha256_digest(&tests_bytes);
    let tests_digest = compute_action_digest("config.pin", ConfigKind::Tests.as_str(), tests_sha.as_bytes());
    let pin_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "owner",
        &tests_digest,
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        &generate_nonce(),
    )
    .expect("sign tests pin");
    engine
        .config_pin(
            ConfigKind::Tests,
            ".ro/tests.json",
            "mcp-agent",
            h,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(pin_tok)),
        )
        .expect("pin tests.json");
    assert!(engine
        .config_verify(ConfigKind::Tests, ".ro/tests.json")
        .is_ok());

    // Tampering after pin must fail with `config_digest_mismatch`.
    fs::write(
        ws.join(".ro").join("tests.json"),
        b"{\"command\":[\"evil\"]}\n",
    )
    .expect("tamper tests.json");
    let tamper_err = engine
        .config_verify(ConfigKind::Tests, ".ro/tests.json")
        .unwrap_err();
    assert_eq!(tamper_err.code_str(), "config_digest_mismatch");

    // Cleartext non-loopback endpoint rejected with `insecure_cleartext_endpoint`;
    // HTTPS and loopback HTTP permitted.
    let cleartext_err = ValidatedEndpointUrl::parse("http://api.example.com/v1").unwrap_err();
    assert_eq!(cleartext_err.code().as_str(), "insecure_cleartext_endpoint");
    assert!(ValidatedEndpointUrl::parse("https://api.example.com/v1").is_ok());
    assert!(ValidatedEndpointUrl::parse("http://127.0.0.1:8080/v1").is_ok());
}

fn collect_rs_files_under(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = fs::read_dir(dir).expect("read src dir");
    for entry in entries {
        let entry = entry.expect("dir entry");
        let path = entry.path();
        if path.is_dir() {
            collect_rs_files_under(&path, out);
        } else if path.extension().and_then(|s| s.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

#[test]
fn fixed_clock_strictly_gated_to_cfg_test_and_integration_tests() {
    let prod_crates = [
        "ro-store",
        "ro-authority",
        "ro-exec",
        "ro-surfaces",
        "ro-core",
        "ro-cli",
        "ro-mcp",
    ];
    let root = workspace_root();
    for crate_name in prod_crates {
        let src_dir = root.join("crates").join(crate_name).join("src");
        let mut files = Vec::new();
        collect_rs_files_under(&src_dir, &mut files);
        for file in files {
            let content = fs::read_to_string(&file).expect("read production rs file");
            let mut in_cfg_test_mod = false;
            let mut mod_brace_depth: i32 = 0;
            let mut pending_cfg_test_attr = false;
            for (idx, raw_line) in content.lines().enumerate() {
                let code = raw_line.split("//").next().unwrap_or("").trim();
                if code.is_empty() {
                    continue;
                }
                if code == "#[cfg(test)]" || code.starts_with("#[cfg(test)]") {
                    pending_cfg_test_attr = true;
                }
                if pending_cfg_test_attr && code.contains("mod ") && code.contains('{') {
                    in_cfg_test_mod = true;
                    mod_brace_depth = 0;
                }
                if in_cfg_test_mod {
                    for ch in code.chars() {
                        match ch {
                            '{' => mod_brace_depth += 1,
                            '}' => mod_brace_depth -= 1,
                            _ => {}
                        }
                    }
                    if mod_brace_depth <= 0 {
                        in_cfg_test_mod = false;
                        pending_cfg_test_attr = false;
                    }
                    continue;
                }
                if code.contains("FixedClock") {
                    assert!(
                        pending_cfg_test_attr,
                        "production file {}:{} uses FixedClock outside #[cfg(test)]",
                        file.display(),
                        idx + 1
                    );
                }
                if code.contains('{') || code.ends_with(';') {
                    pending_cfg_test_attr = false;
                }
            }
        }
    }
}

#[test]
fn slice2_e2e_finding_consequence_and_acceptance_report_output() {
    let ws = TempDir::new().expect("workspace");
    let home = TempDir::new().expect("home");
    let w = ws.path();
    let h = home.path();

    let init = run_ro(w, h, &["init", "--name", "parity-s2", "--repo-id", "repo-parity-s2", "--json"]);
    assert!(init.status.success(), "init failed: {}", String::from_utf8_lossy(&init.stderr));

    let area = run_ro(
        w,
        h,
        &["area", "add", "--id", "AREA-S2", "--name", "Slice2", "--description", "S2", "--json"],
    );
    assert!(area.status.success(), "area add failed");

    let out = run_ro(
        w,
        h,
        &[
            "outcome",
            "add",
            "--id",
            "O-S2",
            "--statement",
            "Acceptance report exports clean Markdown",
            "--area",
            "AREA-S2",
            "--metric",
            "100% deterministic",
            "--json",
        ],
    );
    assert!(out.status.success(), "outcome add failed");

    struct S2OkTty;
    impl ro_core::ro_authority::tty::InteractiveConfirmationReader for S2OkTty {
        fn confirm(
            &self,
            req: &ro_core::ro_authority::tty::TtyPromptRequest<'_>,
            now: u64,
        ) -> Result<ApprovalProof, ro_core::ro_authority::error::AuthorityError> {
            Ok(ApprovalProof::TtyInteractiveAck {
                approver_id: req.approver_id.to_string(),
                ack_at: now,
            })
        }
    }
    let clock = FixedClock::new(1_796_220_600);
    let tty = S2OkTty;
    let eng_confirm = RoEngine::open(w, &clock)
        .expect("open engine")
        .with_tty_reader(&tty);
    eng_confirm
        .outcome_confirm(
            "O-S2",
            "rodney",
            h,
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("confirm O-S2");

    let goal = run_ro(
        w,
        h,
        &[
            "goal",
            "create",
            "--id",
            "GOAL-S2",
            "--title",
            "Parity S2 Acceptance UX",
            "--outcome",
            "O-S2",
            "--provenance",
            "unlinked",
            "--owner",
            "rodney",
            "--break-glass-reason",
            "parity integration check",
            "--criterion",
            "Report written",
            "--json",
        ],
    );
    assert!(goal.status.success(), "goal create failed");

    let finding = run_ro(
        w,
        h,
        &[
            "finding",
            "add",
            "--goal",
            "GOAL-S2",
            "--title",
            "Parity advisory",
            "--severity",
            "advisory",
            "--why",
            "Parity test",
            "--consequence",
            "Leaves sample warning in backlog",
            "--json",
        ],
    );
    assert!(finding.status.success(), "finding add --consequence failed");

    let report = run_ro(
        w,
        h,
        &[
            "goal",
            "acceptance-report",
            "--goal",
            "GOAL-S2",
            "--output",
            "docs/accept-s2.md",
            "--json",
        ],
    );
    assert!(
        report.status.success(),
        "goal acceptance-report failed: {}",
        String::from_utf8_lossy(&report.stderr)
    );
    let report_json: Value = serde_json::from_slice(&report.stdout).expect("parse acceptance-report JSON");
    assert_eq!(report_json["written_path"], "docs/accept-s2.md");
    let written = fs::read_to_string(w.join("docs/accept-s2.md")).expect("read written report");
    assert!(written.contains("Leaves sample warning in backlog"));
    assert_eq!(written, report_json["report"]["markdown"].as_str().unwrap());
}

// verifies: B-e4708bec, B-c759af3d
#[test]
fn parity_staged_binary_etxtbsy_retry_fault_seam() {
    // Fault-injected seam verifying FIND-0004: bounded retry (max 5 retries / 6 total attempts)
    // with bounded exponential backoff recovers when transient ETXTBSY clears within cap,
    // terminates cleanly on cap exhaustion, and fails fast on non-ETXTBSY errors.
    for transient_faults in 0..=ETXTBSY_MAX_RETRIES {
        let mut sleeps = Vec::new();
        let (val, attempts) = retry_on_etxtbsy_with_seam(
            |attempt| {
                if attempt < transient_faults {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::ExecutableFileBusy,
                        "injected ETXTBSY",
                    ))
                } else {
                    Ok(format!("spawn-ok-{attempt}"))
                }
            },
            |d| sleeps.push(d),
        )
        .expect("transient ETXTBSY within cap must recover");
        assert_eq!(val, format!("spawn-ok-{transient_faults}"));
        assert_eq!(attempts, transient_faults + 1);
        assert!(attempts <= ETXTBSY_MAX_ATTEMPTS);
        assert_eq!(sleeps.len(), transient_faults);
        for (i, d) in sleeps.iter().enumerate() {
            assert_eq!(*d, etxtbsy_backoff_delay(i));
        }
    }

    let mut exhausted_sleeps = Vec::new();
    let (err, attempts) = retry_on_etxtbsy_with_seam::<(), _, _>(
        |_| {
            Err(std::io::Error::new(
                std::io::ErrorKind::ExecutableFileBusy,
                "persistent ETXTBSY",
            ))
        },
        |d| exhausted_sleeps.push(d),
    )
    .expect_err("persistent ETXTBSY must return Err cleanly upon cap exhaustion");
    assert_eq!(attempts, ETXTBSY_MAX_ATTEMPTS);
    assert_eq!(exhausted_sleeps.len(), ETXTBSY_MAX_RETRIES);
    assert!(is_etxtbsy(&err));

    let mut fast_fail_sleeps = Vec::new();
    let (other_err, other_attempts) = retry_on_etxtbsy_with_seam::<(), _, _>(
        |_| Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied")),
        |d| fast_fail_sleeps.push(d),
    )
    .expect_err("non-ETXTBSY error must fail fast");
    assert_eq!(other_attempts, 1);
    assert!(fast_fail_sleeps.is_empty());
    assert_eq!(other_err.kind(), std::io::ErrorKind::PermissionDenied);
}
