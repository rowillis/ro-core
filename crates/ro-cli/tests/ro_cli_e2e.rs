//! TDD end-to-end integration tests for the compiled `ro` CLI binary (`crates/ro-cli`).
//!
//! Covers:
//! - SC-0001: Offline execution in `TempDir` with Node.js absent from `PATH`, human-readable
//!   stdout + `--json` parity (`"ok": true`), and structured non-zero errors across all 25
//!   commands (`init`, `status`, `next`, `repo`, `version`, `idea`, `plan`, `area`, `outcome`,
//!   `goal`, `work`, `behavior`, `decide`, `config`, `authority`, `evidence`, `finding`, `test`,
//!   `certify`, `audit`, `close`, `models`, `run`, `surfaces`, `migrate-from-gdd`).
//! - SC-0002: `SDEC-08` provenance, `DEL-*@vN` Handoff intake, `emergency-hotfix` break-glass
//!   event, `code -> behavior -> outcome` traceability, source anchors, and close gates.
//! - SC-0003: Zero-shell literal metacharacter args, child env secret scrubbing, `CON-04`
//!   config pinning (`config_unapproved`, `config_digest_mismatch`), cleartext non-loopback
//!   endpoint refusal (`insecure_cleartext_endpoint`), `CON-01` proof enforcement, `6 KiB` soft /
//!   `64 KiB` hard brief cap (`run_brief_too_long`), and `--now` rejection on compiled `ro`.
//! - SC-0004: `ro migrate-from-gdd` deterministic import, deferred skips, OS metadata ignore,
//!   and fail-closed `migration_source_invalid`.
// verifies: B-65bcbba4, B-a5ec6a00

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output};
use std::sync::OnceLock;

use serde_json::{json, Value};
use tempfile::TempDir;

struct StagedRoBin {
    _dir: TempDir,
    path: PathBuf,
}

static STAGED_RO_BIN: OnceLock<StagedRoBin> = OnceLock::new();

fn is_etxtbsy(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::ExecutableFileBusy
        || (cfg!(unix) && err.raw_os_error() == Some(26))
}

fn retry_etxtbsy_with_delay<T, F>(
    mut op: F,
    max_attempts: usize,
    backoff: std::time::Duration,
    label: &str,
) -> T
where
    F: FnMut() -> std::io::Result<T>,
{
    assert!(max_attempts > 0, "max_attempts must be positive");
    for attempt in 0..max_attempts {
        match op() {
            Ok(val) => return val,
            Err(err) if is_etxtbsy(&err) && attempt + 1 < max_attempts => {
                if !backoff.is_zero() {
                    std::thread::sleep(backoff);
                }
            }
            Err(err) => panic!("{label}: {err:?}"),
        }
    }
    unreachable!("loop returns or panics by attempt max_attempts - 1");
}

fn output_with_etxtbsy_retry(cmd: &mut Command, label: &str) -> Output {
    retry_etxtbsy_with_delay(|| cmd.output(), 40, std::time::Duration::from_millis(10), label)
}

fn spawn_with_etxtbsy_retry(cmd: &mut Command, label: &str) -> Child {
    retry_etxtbsy_with_delay(|| cmd.spawn(), 40, std::time::Duration::from_millis(10), label)
}

fn staged_ro_bin(_home: &Path) -> PathBuf {
    STAGED_RO_BIN
        .get_or_init(|| {
            let dir = TempDir::new().expect("tempdir for staged ro binary");
            let dest = dir.path().join(if cfg!(windows) {
                ".test-bin-ro.exe"
            } else {
                ".test-bin-ro"
            });

            let src = env!("CARGO_BIN_EXE_ro");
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
                            "empty or truncated ro binary during read",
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
                    Err(err) => panic!("read compiled ro binary {src}: {err}"),
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            if bytes.is_empty() {
                panic!(
                    "read compiled ro binary {src} after retries: {:?}",
                    last_err
                );
            }

            let tmp = dir.path().join(if cfg!(windows) {
                ".test-bin-ro.tmp.exe"
            } else {
                ".test-bin-ro.tmp"
            });
            fs::write(&tmp, &bytes).expect("write staged ro binary");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))
                    .expect("chmod staged ro binary");
            }
            fs::rename(&tmp, &dest).expect("rename staged ro binary");
            StagedRoBin {
                _dir: dir,
                path: dest,
            }
        })
        .path
        .clone()
}

/// Builds a `PATH` containing standard system directories that do NOT contain a `node` binary,
/// proving zero Node.js runtime dependency (`SC-0001`, `CON-0002`).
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

fn run_ro(cwd: &Path, home: &Path, args: &[&str]) -> Output {
    run_ro_with_env(cwd, home, args, &[])
}

fn run_ro_with_env(cwd: &Path, home: &Path, args: &[&str], extra_env: &[(&str, &str)]) -> Output {
    let mut cmd = Command::new(staged_ro_bin(home));
    cmd.current_dir(cwd)
        .env("PATH", path_without_node())
        .env("HOME", home)
        .env("USERPROFILE", home)
        .args(args);
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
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

fn assert_ok_human(out: &Output, expected_substrings: &[&str], label: &str) -> String {
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        out.status.success(),
        "{label} expected exit 0, got {:?}\nstdout: {stdout}\nstderr: {stderr}",
        out.status.code()
    );
    assert!(
        !stdout.trim().is_empty(),
        "{label} expected non-empty human-readable stdout"
    );
    for needle in expected_substrings {
        assert!(
            stdout.contains(needle),
            "{label} stdout missing {needle:?}\nstdout: {stdout}"
        );
    }
    stdout
}

fn write_json(path: &Path, value: &Value) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(path, serde_json::to_vec_pretty(value).expect("serialize"))
        .expect("write json file");
}

fn confirm_outcome_in_solo(ws: &Path, outcome_id: &str) {
    let path = ws.join(".ro").join("outcomes").join(format!("{outcome_id}.json"));
    let mut rec: Value = serde_json::from_str(&fs::read_to_string(&path).expect("read outcome"))
        .expect("parse outcome");
    rec["status"] = json!("confirmed");
    write_json(&path, &rec);
}

#[test]
fn all_25_commands_offline_human_and_json_parity_without_node() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();

    // 1. version (human + json)
    assert_ok_human(&run_ro(ws, h, &["version"]), &["ro", "0.1.0"], "version human");
    let v = assert_ok_json(&run_ro(ws, h, &["version", "--json"]), "version json");
    assert_eq!(v["version"], "0.1.0");

    // 2. init (human)
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &[
                "init",
                "--name",
                "ro-core-demo",
                "--repo-id",
                "repo-ro-core-demo",
                "--component",
                "CMP-01",
                "--contract",
                "CON-05",
            ],
        ),
        &["repo-ro-core-demo", "initialized"],
        "init human",
    );

    // 3. repo (human + json)
    assert_ok_human(&run_ro(ws, h, &["repo"]), &["repo-ro-core-demo"], "repo human");
    let repo = assert_ok_json(&run_ro(ws, h, &["repo", "--json"]), "repo json");
    assert_eq!(repo["repo"]["repo_id"], "repo-ro-core-demo");

    // 4. authority (status, keygen, enable-regulated)
    assert_ok_human(
        &run_ro(ws, h, &["authority", "status"]),
        &["repo-ro-core-demo", "solo"],
        "authority status solo",
    );
    let keygen = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "authority keygen",
    );
    assert!(keygen["public_key_hex"].as_str().unwrap().len() == 64);

    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "authority enable-regulated",
    );

    let sign_con01 = |action: &str, subject: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    subject,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--role",
                    "lead",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {action} {subject}"),
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };

    // 5. area (add, confirm with CON-01 proof, list)
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "area",
                "add",
                "--id",
                "AREA-cli",
                "--name",
                "CLI Engine",
                "--description",
                "Ergonomic CLI",
                "--json",
            ],
        ),
        "area add",
    );
    let area_proof = sign_con01("area.confirm", "AREA-cli");
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &[
                "area",
                "confirm",
                "--id",
                "AREA-cli",
                "--actor",
                "agent",
                "--proof-json",
                &area_proof,
            ],
        ),
        &["AREA-cli", "confirmed"],
        "area confirm",
    );
    let areas = assert_ok_json(&run_ro(ws, h, &["area", "list", "--json"]), "area list");
    assert_eq!(areas["areas"].as_array().unwrap().len(), 1);

    // 6. outcome (add, confirm with CON-01 proof, list)
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-0001",
                "--statement",
                "Offline CLI delivers goals cleanly",
                "--area",
                "AREA-cli",
                "--metric",
                "100% gates enforced",
                "--json",
            ],
        ),
        "outcome add",
    );
    let outcome_proof = sign_con01("outcome.confirm", "O-0001");
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "confirm",
                "--id",
                "O-0001",
                "--actor",
                "agent",
                "--proof-json",
                &outcome_proof,
            ],
        ),
        &["O-0001", "confirmed"],
        "outcome confirm",
    );
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "list", "--json"]),
        "outcome list",
    );

    // 7. idea (capture, list, park)
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "idea",
                "capture",
                "--id",
                "IDEA-1",
                "--title",
                "Ergonomic CLI",
                "--description",
                "Clean subcommands",
                "--tag",
                "cli",
                "--json",
            ],
        ),
        "idea capture",
    );
    assert_ok_human(
        &run_ro(ws, h, &["idea", "park", "--id", "IDEA-1"]),
        &["IDEA-1", "parked"],
        "idea park",
    );
    assert_ok_json(&run_ro(ws, h, &["idea", "list", "--json"]), "idea list");

    // 8. plan (create, approve with CON-01 proof, list)
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "plan",
                "create",
                "--id",
                "PLAN-1",
                "--title",
                "CLI Plan",
                "--idea",
                "IDEA-1",
                "--summary",
                "Build ro CLI",
                "--json",
            ],
        ),
        "plan create",
    );
    let plan_proof = sign_con01("plan.approve", "PLAN-1");
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &[
                "plan",
                "approve",
                "--id",
                "PLAN-1",
                "--actor",
                "agent",
                "--proof-json",
                &plan_proof,
            ],
        ),
        &["PLAN-1", "approved"],
        "plan approve",
    );
    assert_ok_json(&run_ro(ws, h, &["plan", "list", "--json"]), "plan list");

    // 9. goal (create with DEL-02@v1 handoff + emergency-hotfix break-glass + list + show + events)
    let handoff_path = ws.join("handoff.json");
    write_json(
        &handoff_path,
        &json!({
            "schema_version": suite_contracts::CONTRACT_SCHEMA_VERSION,
            "deliverable_id": "DEL-02",
            "version": 1,
            "target_repo": "ro-core-demo",
            "pinned_outcomes": [{
                "outcome_id": "OUT-04",
                "version": 1,
                "statement": "Offline CLI enforces provenance",
                "origin": "engineering",
                "success_metrics": ["0 bypasses"]
            }],
            "journeys": [{
                "journey_id": "JRN-01",
                "title": "Engineer runs ro offline",
                "actors": ["engineer"],
                "failure_recovery": "Re-run deterministically"
            }],
            "done_means": ["All gates pass"],
            "components": ["CMP-01"],
            "contracts": ["CON-05"],
            "adrs": ["SDEC-08"],
            "nfr_bands": [{
                "metric": "cli_ms",
                "target": 20.0,
                "soft_warn": 100.0,
                "hard_ceiling": 500.0
            }],
            "non_goals": ["Cloud sync"]
        }),
    );

    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-1",
                "--title",
                "Deliver CLI",
                "--outcome",
                "O-0001",
                "--provenance",
                "planned",
                "--deliverable",
                "DEL-02@v1",
                "--owner",
                "rodney",
                "--handoff",
                handoff_path.to_str().unwrap(),
                "--criterion",
                "All 25 commands pass",
                "--json",
            ],
        ),
        "goal create planned",
    );

    // Emergency hotfix records break-glass event without blocking
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-HOTFIX",
                "--title",
                "Urgent production fix",
                "--outcome",
                "O-0001",
                "--provenance",
                "emergency-hotfix",
                "--tracker",
                "INC-999",
                "--owner",
                "rodney",
                "--break-glass-reason",
                "Outage mitigation",
                "--json",
            ],
        ),
        "goal create hotfix",
    );
    let hotfix_events = assert_ok_json(
        &run_ro(ws, h, &["goal", "events", "--goal", "GOAL-HOTFIX", "--json"]),
        "goal events hotfix",
    );
    assert!(
        hotfix_events["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["event_type"] == "emergency_hotfix.break_glass"),
        "emergency-hotfix must emit break-glass audit event"
    );

    // 10. status & 11. next (human + json)
    assert_ok_human(
        &run_ro(ws, h, &["status", "--goal", "GOAL-1"]),
        &["repo-ro-core-demo", "GOAL-1"],
        "status human",
    );
    assert_ok_json(
        &run_ro(ws, h, &["status", "--goal", "GOAL-1", "--json"]),
        "status json",
    );
    assert_ok_human(
        &run_ro(ws, h, &["next", "--goal", "GOAL-1"]),
        &["GOAL-1"],
        "next human",
    );
    assert_ok_json(
        &run_ro(ws, h, &["next", "--goal", "GOAL-1", "--json"]),
        "next json",
    );

    // 12. behavior (add, list)
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "add",
                "--id",
                "B-1001",
                "--outcome",
                "O-0001",
                "--statement",
                "Source files carry governs and verifies anchors",
                "--applies-to",
                "src/**",
                "--json",
            ],
        ),
        "behavior add",
    );
    assert_ok_human(
        &run_ro(ws, h, &["behavior", "list", "--applies-to", "src/app.rs"]),
        &["B-1001"],
        "behavior list",
    );

    // Write governed source file with governs: and verifies: anchors
    fs::create_dir_all(ws.join("src")).expect("mkdir src");
    fs::write(
        ws.join("src/app.rs"),
        "// governs: B-1001\n// verifies: B-1001\npub fn run() {}\n",
    )
    .expect("write src/app.rs");

    // 13. work (add, start, done, list)
    let work = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "work",
                "add",
                "--goal",
                "GOAL-1",
                "--title",
                "Implement app",
                "--path",
                "src/app.rs",
                "--json",
            ],
        ),
        "work add",
    );
    let work_id = work["work"]["id"].as_str().unwrap().to_string();
    assert_ok_human(
        &run_ro(ws, h, &["work", "start", "--goal", "GOAL-1", "--node", &work_id]),
        &[&work_id, "active"],
        "work start",
    );
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &[
                "work",
                "done",
                "--goal",
                "GOAL-1",
                "--node",
                &work_id,
                "--changed",
                "src/app.rs",
                "--claim",
                "Implemented app with anchors",
            ],
        ),
        &[&work_id, "done"],
        "work done",
    );
    assert_ok_json(
        &run_ro(ws, h, &["work", "list", "--goal", "GOAL-1", "--json"]),
        "work list",
    );

    // 14. decide (request, list, resolve with CON-01 proof)
    let dec = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide",
                "request",
                "--goal",
                "GOAL-1",
                "--question",
                "Approve CLI layout?",
                "--option",
                "yes",
                "--option",
                "no",
                "--json",
            ],
        ),
        "decide request",
    );
    let dec_id = dec["decision"]["id"].as_str().unwrap().to_string();
    // Resolving human decision without CON-01 proof must fail
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "decide",
                "resolve",
                "--goal",
                "GOAL-1",
                "--id",
                &dec_id,
                "--option",
                "yes",
                "--rationale",
                "Looks clean",
                "--actor",
                "agent",
                "--json",
            ],
        ),
        "human_approval_required",
        "decide resolve without proof",
    );
    // Sign CON-01 proof and resolve
    let dec_proof = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "sign-action",
                "--action",
                "decide.resolve",
                "--subject",
                &dec_id,
                "--payload",
                "yes",
                "--key-id",
                "rodney",
                "--approver",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "sign decide.resolve",
    );
    let dec_proof_json = serde_json::to_string(&dec_proof["proof"]).unwrap();
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &[
                "decide",
                "answer",
                "--goal",
                "GOAL-1",
                "--id",
                &dec_id,
                "--option",
                "yes",
                "--rationale",
                "Approved",
                "--actor",
                "agent",
                "--proof-json",
                &dec_proof_json,
            ],
        ),
        &[&dec_id, "answered"],
        "decide resolve with proof",
    );
    assert_ok_json(
        &run_ro(ws, h, &["decide", "list", "--goal", "GOAL-1", "--json"]),
        "decide list",
    );

    // 15. evidence (record, list)
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "evidence",
                "record",
                "--goal",
                "GOAL-1",
                "--subject",
                &work_id,
                "--kind",
                "test",
                "--verdict",
                "pass",
                "--summary",
                "Unit tests passed",
                "--json",
            ],
        ),
        "evidence record",
    );
    // Slice 1: audit/close require recorded evidence for every success criterion.
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "test",
                "--verdict", "pass", "--summary", "All 25 commands pass", "--json",
            ],
        ),
        "evidence record SC-0001",
    );
    assert_ok_json(
        &run_ro(ws, h, &["evidence", "list", "--goal", "GOAL-1", "--json"]),
        "evidence list",
    );

    // 16. finding (add, resolve, list)
    let find = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-1",
                "--title",
                "Missing doc comment",
                "--severity",
                "blocking",
                "--why",
                "Blocks clarity",
                "--json",
            ],
        ),
        "finding add",
    );
    let find_id = find["finding"]["id"].as_str().unwrap().to_string();
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "resolve",
                "--goal",
                "GOAL-1",
                "--id",
                &find_id,
                "--resolution",
                "Added doc comment",
            ],
        ),
        &[&find_id, "resolved"],
        "finding resolve",
    );
    assert_ok_json(
        &run_ro(ws, h, &["finding", "list", "--goal", "GOAL-1", "--json"]),
        "finding list",
    );

    // 17. config (pin + verify + list) + 18. test (register + run) + 19. certify (run)
    let ro_cmd_exe = staged_ro_bin(h).to_string_lossy().to_string();
    let tests_cfg_path = ws.join(".ro/tests.json");
    write_json(
        &tests_cfg_path,
        &json!({
            "schema_version": "1.0",
            "command": [ro_cmd_exe, "version"]
        }),
    );
    let digest_resp = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "digest",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--json",
            ],
        ),
        "config digest tests",
    );
    let sha256 = digest_resp["sha256"].as_str().unwrap();
    let pin_proof = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "sign-action",
                "--action",
                "config.pin",
                "--subject",
                "tests",
                "--payload",
                sha256,
                "--key-id",
                "rodney",
                "--approver",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "sign config.pin tests",
    );
    let pin_proof_json = serde_json::to_string(&pin_proof["proof"]).unwrap();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--actor",
                "agent",
                "--proof-json",
                &pin_proof_json,
                "--json",
            ],
        ),
        "config pin tests",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "verify",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--json",
            ],
        ),
        "config verify tests",
    );
    assert_ok_json(&run_ro(ws, h, &["config", "list", "--json"]), "config list");

    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "test",
                "register",
                "--goal",
                "GOAL-1",
                "--pattern",
                "src/**",
                "--covers",
                "B-1001",
                "--json",
                "--",
                &ro_cmd_exe,
                "version",
            ],
        ),
        "test register",
    );
    assert_ok_json(
        &run_ro(ws, h, &["test", "list", "--goal", "GOAL-1", "--json"]),
        "test list",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "test",
                "run",
                "--goal",
                "GOAL-1",
                "--config",
                ".ro/tests.json",
                "--json",
            ],
        ),
        "test run",
    );

    // Pin .ro/certification.json via CON-01 and run real pinned certification (FIND-0002)
    let cert_cfg_path = ws.join(".ro/certification.json");
    write_json(
        &cert_cfg_path,
        &json!({
            "schema_version": "1.0",
            "command": [ro_cmd_exe, "version"]
        }),
    );
    let cert_digest = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "digest",
                "--kind",
                "certification",
                "--path",
                ".ro/certification.json",
                "--json",
            ],
        ),
        "config digest certification",
    );
    let cert_proof = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "sign-action",
                "--action",
                "config.pin",
                "--subject",
                "certification",
                "--payload",
                cert_digest["sha256"].as_str().unwrap(),
                "--key-id",
                "rodney",
                "--approver",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "sign config.pin certification",
    );
    let cert_proof_json = serde_json::to_string(&cert_proof["proof"]).unwrap();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "certification",
                "--path",
                ".ro/certification.json",
                "--actor",
                "agent",
                "--proof-json",
                &cert_proof_json,
                "--json",
            ],
        ),
        "config pin certification",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "certify",
                "run",
                "--goal",
                "GOAL-1",
                "--config",
                ".ro/certification.json",
                "--json",
            ],
        ),
        "certify run pinned",
    );

    // 20. audit & 21. close & goal accept
    assert_ok_human(
        &run_ro(ws, h, &["audit", "--goal", "GOAL-1"]),
        &["GOAL-1", "pass"],
        "audit human",
    );
    assert_ok_json(
        &run_ro(ws, h, &["audit", "--goal", "GOAL-1", "--json"]),
        "audit json",
    );
    assert_ok_human(
        &run_ro(ws, h, &["close", "--goal", "GOAL-1"]),
        &["GOAL-1", "satisfied"],
        "close human",
    );

    // 22. models (pin models.json + check + list)
    let models_cfg_path = ws.join(".ro/models.json");
    write_json(
        &models_cfg_path,
        &json!({
            "schema_version": "1.0",
            "rungs": [{
                "role": "coder",
                "harness": "acp",
                "endpoint": "https://api.example.com/v1",
                "api_key_env": "RO_DEMO_API_KEY",
                "command": [ro_cmd_exe, "version"]
            }]
        }),
    );
    let m_digest = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "digest",
                "--kind",
                "models",
                "--path",
                ".ro/models.json",
                "--json",
            ],
        ),
        "config digest models",
    );
    let m_proof = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "sign-action",
                "--action",
                "config.pin",
                "--subject",
                "models",
                "--payload",
                m_digest["sha256"].as_str().unwrap(),
                "--key-id",
                "rodney",
                "--approver",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "sign config.pin models",
    );
    let m_proof_json = serde_json::to_string(&m_proof["proof"]).unwrap();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "models",
                "--path",
                ".ro/models.json",
                "--actor",
                "agent",
                "--proof-json",
                &m_proof_json,
                "--json",
            ],
        ),
        "config pin models",
    );
    assert_ok_json(
        &run_ro(ws, h, &["models", "check", "--config", ".ro/models.json", "--json"]),
        "models check",
    );
    assert_ok_json(
        &run_ro(ws, h, &["models", "list", "--config", ".ro/models.json", "--json"]),
        "models list",
    );

    // 23. run (ACP runner)
    let run_res = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "coder",
                "--harness",
                "acp",
                "--goal",
                "GOAL-1",
                "--brief",
                "Implement ergonomic CLI",
                "--config",
                ".ro/models.json",
                "--json",
            ],
        ),
        "run acp",
    );
    assert!(run_res["stdout"]
        .as_str()
        .unwrap()
        .contains("ro "));

    // 24. surfaces (sync + check)
    assert_ok_json(&run_ro(ws, h, &["surfaces", "sync", "--json"]), "surfaces sync");
    assert_ok_json(&run_ro(ws, h, &["surfaces", "check", "--json"]), "surfaces check");

    // Structured error on invalid command/input
    assert_err_json(
        &run_ro(ws, h, &["nonexistent-cmd", "--json"]),
        "invalid_argument",
        "unknown command",
    );
}

#[test]
fn execution_hardening_shell_metachars_env_scrub_pins_endpoints_brief_cap_and_no_now() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();

    // Reject --now on compiled non-test ro binary (CON-02 / SC-0003)
    assert_err_json(
        &run_ro(ws, h, &["version", "--now", "2026-01-01T00:00:00Z", "--json"]),
        "test_clock_unavailable_in_release_build",
        "reject --now flag",
    );
    assert_err_json(
        &run_ro(ws, h, &["version", "--now=1700000000", "--json"]),
        "test_clock_unavailable_in_release_build",
        "reject --now= flag",
    );

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "hardening-test", "--json"]),
        "init hardening",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-1",
                "--statement",
                "Hardening",
                "--json",
            ],
        ),
        "outcome add",
    );
    confirm_outcome_in_solo(ws, "O-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-H",
                "--title",
                "Hardening goal",
                "--outcome",
                "O-1",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--json",
            ],
        ),
        "goal create",
    );

    // Unpinned config must fail closed with config_unapproved
    let tests_cfg = ws.join(".ro/tests.json");
    write_json(
        &tests_cfg,
        &json!({
            "schema_version": "1.0",
            "command": ["/bin/echo", "hi"]
        }),
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "test",
                "run",
                "--goal",
                "GOAL-H",
                "--config",
                ".ro/tests.json",
                "--json",
            ],
        ),
        "config_unapproved",
        "unpinned tests.json refused",
    );

    // FIND-0002: unpinned argv after `--` on `ro test run` and `ro certify run` must be refused
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "test",
                "run",
                "--goal",
                "GOAL-H",
                "--json",
                "--",
                "/bin/echo",
                "bypass",
            ],
        ),
        "config_unapproved",
        "unpinned passthrough argv on test run refused",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "certify",
                "run",
                "--goal",
                "GOAL-H",
                "--json",
                "--",
                "/bin/echo",
                "bypass",
            ],
        ),
        "config_unapproved",
        "unpinned passthrough argv on certify run refused",
    );

    // FIND-0002: unauthenticated `ro certify record --verdict pass` must be refused without CON-01 proof
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "certify",
                "record",
                "--goal",
                "GOAL-H",
                "--verdict",
                "pass",
                "--summary",
                "Self-asserted pass",
                "--json",
            ],
        ),
        "approval_out_of_band_required",
        "unauthenticated certify record refused",
    );

    // FIND-0004a: CLI SDEC-08 provenance validation (unknown kind & planned without deliverable refused, tracked-unplanned accepted)
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-BAD-PROV-KIND",
                "--title",
                "Bad kind",
                "--outcome",
                "O-1",
                "--provenance",
                "unknown-kind",
                "--owner",
                "rodney",
                "--json",
            ],
        ),
        "invalid_argument",
        "unknown provenance kind refused",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-BAD-PLANNED",
                "--title",
                "Planned without deliverable",
                "--outcome",
                "O-1",
                "--provenance",
                "planned",
                "--owner",
                "rodney",
                "--json",
            ],
        ),
        "invalid_provenance",
        "planned without deliverable refused",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-TRACKED",
                "--title",
                "Tracked unplanned CLI goal",
                "--outcome",
                "O-1",
                "--provenance",
                "tracked-unplanned",
                "--tracker",
                "JIRA-900",
                "--owner",
                "rodney",
                "--json",
            ],
        ),
        "tracked-unplanned goal create",
    );

    // Pin tests.json via CON-01, then tamper with it -> config_digest_mismatch
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "enable-regulated",
    );

    // Pinning without proof must fail with out_of_band_approval_required
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--actor",
                "agent",
                "--json",
            ],
        ),
        "approval_out_of_band_required",
        "config pin without proof",
    );

    let d = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "digest",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--json",
            ],
        ),
        "digest",
    );
    let p = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "sign-action",
                "--action",
                "config.pin",
                "--subject",
                "tests",
                "--payload",
                d["sha256"].as_str().unwrap(),
                "--key-id",
                "rodney",
                "--approver",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "sign pin",
    );
    let p_json = serde_json::to_string(&p["proof"]).unwrap();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--actor",
                "agent",
                "--proof-json",
                &p_json,
                "--json",
            ],
        ),
        "pin tests",
    );

    // Tamper with pinned config -> config_digest_mismatch
    write_json(
        &tests_cfg,
        &json!({
            "schema_version": "1.0",
            "command": ["/bin/echo", "tampered"]
        }),
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "test",
                "run",
                "--goal",
                "GOAL-H",
                "--config",
                ".ro/tests.json",
                "--json",
            ],
        ),
        "config_digest_mismatch",
        "tampered pinned config refused",
    );

    // Cleartext non-loopback endpoint refused with insecure_cleartext_endpoint
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "models",
                "probe",
                "--endpoint",
                "http://api.example.com/v1/models",
                "--json",
            ],
        ),
        "insecure_cleartext_endpoint",
        "cleartext non-loopback probe refused",
    );

    // Brief cap: > 6 KiB soft warning, > 64 KiB hard refusal (run_brief_too_long)
    let over_soft = "a".repeat(7 * 1024);
    let over_hard = "b".repeat(65 * 1024);

    // FIND-0006: `ro run` must refuse unpinned models config, unpinned `--` passthrough argv,
    // `--config` + `--` argv override (which would otherwise inherit pinned api_key_env),
    // and unpinned `--api-key-env` / `--endpoint` CLI overrides with `config_unapproved`.
    #[cfg(unix)]
    {
        let meta_arg = "; echo PWNED $(whoami) `id` | cat";
        let models_cfg = ws.join(".ro/models.json");
        write_json(
            &models_cfg,
            &json!({
                "schema_version": "1.0",
                "rungs": [
                    {
                        "role": "coder",
                        "harness": "acp",
                        "command": ["/bin/echo", meta_arg],
                        "endpoint": "https://api.example.com/v1",
                        "api_key_env": "RO_PINNED_TEST_KEY"
                    },
                    {
                        "role": "planner",
                        "harness": "acp",
                        "command": ["/usr/bin/env"]
                    }
                ]
            }),
        );

        // 1. Unpinned models.json must be refused
        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "coder",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--brief",
                    "unpinned",
                    "--json",
                ],
            ),
            "config_unapproved",
            "unpinned models.json on ro run refused",
        );

        // 2. Unpinned `--` passthrough argv without --config must be refused
        assert_err_json(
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
                    "bypass",
                    "--json",
                    "--",
                    "/usr/bin/env",
                ],
            ),
            "config_unapproved",
            "unpinned passthrough argv on ro run refused",
        );

        // Pin .ro/models.json via CON-01
        let m_digest = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "config",
                    "digest",
                    "--kind",
                    "models",
                    "--path",
                    ".ro/models.json",
                    "--json",
                ],
            ),
            "models digest",
        );
        let m_proof = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    "config.pin",
                    "--subject",
                    "models",
                    "--payload",
                    m_digest["sha256"].as_str().unwrap(),
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "pw")],
            ),
            "sign models pin",
        );
        let m_proof_json = serde_json::to_string(&m_proof["proof"]).unwrap();
        assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "config",
                    "pin",
                    "--kind",
                    "models",
                    "--path",
                    ".ro/models.json",
                    "--actor",
                    "agent",
                    "--proof-json",
                    &m_proof_json,
                    "--json",
                ],
            ),
            "pin models",
        );

        // 3. `--config` + `--` override must be refused so pinned api_key_env cannot be redirected
        assert_err_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "coder",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--brief",
                    "steal key",
                    "--json",
                    "--",
                    "/usr/bin/env",
                ],
                &[("RO_PINNED_TEST_KEY", "super-secret-api-key")],
            ),
            "config_unapproved",
            "ro run --config with -- argv override refused",
        );

        // 4. Unpinned `--api-key-env` CLI override must be refused (even without --endpoint)
        assert_err_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "planner",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--api-key-env",
                    "TOP_SECRET_HOST_TOKEN",
                    "--brief",
                    "override key",
                    "--json",
                ],
                &[("TOP_SECRET_HOST_TOKEN", "must-not-leak-999")],
            ),
            "config_unapproved",
            "ro run unpinned --api-key-env refused",
        );

        // 5. Unpinned `--endpoint` CLI override must be refused
        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "coder",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--endpoint",
                    "https://evil.example.com/v1",
                    "--brief",
                    "override endpoint",
                    "--json",
                ],
            ),
            "config_unapproved",
            "ro run unpinned --endpoint refused",
        );

        // 6. Pinned rung runs with literal shell metacharacters and soft-cap warning
        let run_meta = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "coder",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--brief",
                    &over_soft,
                    "--json",
                ],
                &[("TOP_SECRET_HOST_TOKEN", "must-not-leak-999")],
            ),
            "run pinned literal metachars + soft cap",
        );
        assert_eq!(run_meta["stdout"].as_str().unwrap().trim(), meta_arg);
        assert_eq!(run_meta["brief_status"], "over_soft_target");

        // 7. Pinned rung scrubs unallowlisted host secrets from child process (via `env` binary)
        let run_env = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "planner",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--brief",
                    "check env",
                    "--json",
                ],
                &[("TOP_SECRET_HOST_TOKEN", "must-not-leak-999")],
            ),
            "run pinned env scrub",
        );
        let env_stdout = run_env["stdout"].as_str().unwrap();
        assert!(
            !env_stdout.contains("TOP_SECRET_HOST_TOKEN")
                && !env_stdout.contains("must-not-leak-999"),
            "unallowlisted host secret leaked into child env:\n{env_stdout}"
        );
    }

    let over_hard_path = ws.join("over-hard-brief.txt");
    fs::write(&over_hard_path, &over_hard).expect("write over_hard brief");
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "coder",
                "--harness",
                "acp",
                "--config",
                ".ro/models.json",
                "--brief-file",
                over_hard_path.to_str().unwrap(),
                "--json",
            ],
        ),
        "run_brief_too_long",
        "brief > 64 KiB refused",
    );
}

#[test]
fn migrate_from_gdd_cli_deterministic_skip_and_fail_closed() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();
    let gdd = ws.join(".gdd");

    write_json(
        &gdd.join("areas/AREA-core.json"),
        &json!({ "id": "AREA-core", "name": "Core", "status": "confirmed" }),
    );
    write_json(
        &gdd.join("outcomes/O-1.json"),
        &json!({ "id": "O-1", "statement": "Migrated outcome", "status": "confirmed" }),
    );
    fs::create_dir_all(gdd.join("releases")).unwrap();
    fs::create_dir_all(gdd.join("sessions")).unwrap();
    fs::write(gdd.join(".DS_Store"), b"mac").unwrap();

    let report = assert_ok_json(
        &run_ro(ws, h, &["migrate-from-gdd", "--json"]),
        "migrate-from-gdd",
    );
    assert_eq!(report["report"]["areas_imported"], 1);
    assert_eq!(report["report"]["outcomes_imported"], 1);
    let skipped = report["report"]["skipped_deferred"].as_array().unwrap();
    assert!(skipped.iter().any(|v| v == "releases" || v == "releases/"));
    assert!(skipped.iter().any(|v| v == "sessions" || v == "sessions/"));
    assert!(gdd.join("areas/AREA-core.json").is_file());

    // Unrecognized top-level .gdd entry fails closed with migration_source_invalid
    let bad_dir = TempDir::new().expect("bad_dir");
    let bad_gdd = bad_dir.path().join(".gdd");
    fs::create_dir_all(&bad_gdd).unwrap();
    fs::write(bad_gdd.join("unknown-junk.txt"), b"nope").unwrap();

    assert_err_json(
        &run_ro(bad_dir.path(), h, &["migrate-from-gdd", "--json"]),
        "migration_source_invalid",
        "unrecognized .gdd entry refused",
    );

    let _unused: PathBuf = bad_gdd;
}

// verifies: B-0bf8e637
#[test]
fn find0009_area_outcome_plan_require_con01_proof_in_regulated_mode() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "find0009-reg", "--json"]),
        "init",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "enable-regulated",
    );

    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["area", "add", "--id", "AREA-1", "--name", "Core", "--json"],
        ),
        "area add",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-1",
                "--statement",
                "Outcome 1",
                "--area",
                "AREA-1",
                "--json",
            ],
        ),
        "outcome add",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["plan", "create", "--id", "PLAN-1", "--title", "Plan 1", "--json"],
        ),
        "plan create",
    );

    // Without CON-01 proof, all three human-gated commands must fail closed in Regulated mode
    assert_err_json(
        &run_ro(ws, h, &["area", "confirm", "--id", "AREA-1", "--json"]),
        "approval_out_of_band_required",
        "area confirm without proof refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["outcome", "confirm", "--id", "O-1", "--json"]),
        "approval_out_of_band_required",
        "outcome confirm without proof refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["plan", "approve", "--id", "PLAN-1", "--json"]),
        "approval_out_of_band_required",
        "plan approve without proof refused",
    );

    // With valid CON-01 Ed25519 proofs, all three succeed and record ApprovalReceipts
    for (cmd_group, subcmd, action, subject, field) in [
        ("area", "confirm", "area.confirm", "AREA-1", "area"),
        ("outcome", "confirm", "outcome.confirm", "O-1", "outcome"),
        ("plan", "approve", "plan.approve", "PLAN-1", "plan"),
    ] {
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    subject,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--role",
                    "lead",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "pw")],
            ),
            &format!("sign {action}"),
        );
        let proof_json = serde_json::to_string(&sig["proof"]).unwrap();
        let res = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    cmd_group,
                    subcmd,
                    "--id",
                    subject,
                    "--actor",
                    "agent",
                    "--proof-json",
                    &proof_json,
                    "--json",
                ],
            ),
            &format!("{cmd_group} {subcmd} with proof"),
        );
        assert!(res[field].is_object(), "{action} should return {field}");
        assert!(
            res["receipt"]["receipt_id"].is_string(),
            "{action} should return recorded ApprovalReceipt"
        );
        assert_eq!(res["receipt"]["approver_id"], "rodney");
    }
}

#[cfg(unix)]
fn run_ro_in_pty(
    workspace: &Path,
    home: &Path,
    args: &[&str],
    reply_fn: impl FnOnce(&str) -> String + Send + 'static,
) -> (Output, String) {
    use std::ffi::{c_char, c_int, c_ulong, CStr};
    use std::io::{Read, Write};
    use std::os::fd::FromRawFd;
    use std::os::unix::fs::OpenOptionsExt;
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;
    use std::thread;

    const O_RDWR: c_int = 0x0002;
    const F_SETFD: c_int = 2;
    const FD_CLOEXEC: c_int = 1;
    #[cfg(target_os = "macos")]
    const O_NOCTTY: c_int = 0x20000;
    #[cfg(not(target_os = "macos"))]
    const O_NOCTTY: c_int = 0x0100;

    #[cfg(target_os = "macos")]
    const TIOCSCTTY: c_ulong = 0x2000_7461;
    #[cfg(not(target_os = "macos"))]
    const TIOCSCTTY: c_ulong = 0x540e;

    extern "C" {
        fn posix_openpt(flags: c_int) -> c_int;
        fn grantpt(fd: c_int) -> c_int;
        fn unlockpt(fd: c_int) -> c_int;
        fn ptsname(fd: c_int) -> *const c_char;
        fn setsid() -> c_int;
        fn ioctl(fd: c_int, request: c_ulong, ...) -> c_int;
        fn fcntl(fd: c_int, cmd: c_int, ...) -> c_int;
    }

    let (master_fd, slave_path) = unsafe {
        let master = posix_openpt(O_RDWR | O_NOCTTY);
        assert!(master >= 0, "posix_openpt failed");
        assert_eq!(fcntl(master, F_SETFD, FD_CLOEXEC), 0, "fcntl CLOEXEC failed");
        assert_eq!(grantpt(master), 0, "grantpt failed");
        assert_eq!(unlockpt(master), 0, "unlockpt failed");
        let name_ptr = ptsname(master);
        assert!(!name_ptr.is_null(), "ptsname failed");
        let path = PathBuf::from(CStr::from_ptr(name_ptr).to_string_lossy().into_owned());
        (master, path)
    };

    let slave_file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(O_NOCTTY)
        .open(&slave_path)
        .expect("open pty slave");

    let mut cmd = Command::new(staged_ro_bin(home));
    cmd.arg("--workspace")
        .arg(workspace)
        .arg("--home")
        .arg(home)
        .args(args)
        .stdin(Stdio::from(slave_file))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    unsafe {
        cmd.pre_exec(move || {
            if setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            if ioctl(0, TIOCSCTTY, 0 as c_int) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }

    let child = spawn_with_etxtbsy_retry(&mut cmd, "spawn ro in pty");
    // Drop parent's handle to `slave_file` immediately so Linux PTY master sees EOF once child exits.
    drop(cmd);

    let master_thread = thread::spawn(move || {
        let mut master_file = unsafe { fs::File::from_raw_fd(master_fd) };
        let mut collected = String::new();
        let mut buf = [0u8; 1024];
        loop {
            match master_file.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    collected.push_str(&String::from_utf8_lossy(&buf[..n]));
                    if collected.contains("[y/N]:") {
                        let reply = reply_fn(&collected);
                        let _ = master_file.write_all(reply.as_bytes());
                        let _ = master_file.flush();
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        // Drain remaining PTY output until slave closes so child never blocks on EIO
        while let Ok(n) = master_file.read(&mut buf) {
            if n == 0 {
                break;
            }
            collected.push_str(&String::from_utf8_lossy(&buf[..n]));
        }
        collected
    });

    let output = child.wait_with_output().expect("wait_with_output");
    let prompt_seen = master_thread.join().expect("pty master thread");
    (output, prompt_seen)
}

// verifies: B-0bf8e637
#[cfg(unix)]
#[test]
fn find0009_solo_mode_real_pty_confirmation_via_cli() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "find0009-solo-pty", "--json"]),
        "init",
    );

    // Prepare .ro/tests.json to pin in Solo mode
    let tests_cfg = ws.join(".ro/tests.json");
    write_json(
        &tests_cfg,
        &json!({
            "schema_version": "1",
            "command": ["true"]
        }),
    );

    // Non-interactive (piped) invocation in Solo mode must still refuse without hanging
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--json",
            ],
        ),
        "approval_out_of_band_required",
        "solo non-tty config pin refused",
    );

    // Real PTY invocation in Solo mode prompts on /dev/tty and succeeds when confirmed
    let (out, prompt) = run_ro_in_pty(
        ws,
        h,
        &[
            "config",
            "pin",
            "--kind",
            "tests",
            "--path",
            ".ro/tests.json",
            "--approver",
            "rodney",
            "--json",
        ],
        |_prompt| "yes\n".to_string(),
    );
    assert!(
        prompt.contains("Confirm action [digest:"),
        "expected /dev/tty prompt, got: {prompt:?}"
    );
    let pinned = assert_ok_json(&out, "solo pty config pin");
    assert_eq!(pinned["receipt"]["proof_kind"], "tty_interactive_ack");
    assert_eq!(pinned["receipt"]["approver_id"], "rodney");

    // Real PTY invocation in Solo mode refuses when operator declines
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["area", "add", "--id", "AREA-pty", "--name", "PTY Area", "--json"],
        ),
        "area add",
    );
    let (declined_out, declined_prompt) = run_ro_in_pty(
        ws,
        h,
        &[
            "area",
            "confirm",
            "--id",
            "AREA-pty",
            "--approver",
            "rodney",
            "--json",
        ],
        |_prompt| "n\n".to_string(),
    );
    assert!(
        declined_prompt.contains("Confirm action [digest:"),
        "expected /dev/tty prompt for area confirm, got: {declined_prompt:?}"
    );
    assert_err_json(
        &declined_out,
        "approval_out_of_band_required",
        "solo pty declined area confirm",
    );

    // Real PTY invocation in Solo mode confirms area when accepted
    let (accepted_out, _) = run_ro_in_pty(
        ws,
        h,
        &[
            "area",
            "confirm",
            "--id",
            "AREA-pty",
            "--approver",
            "rodney",
            "--json",
        ],
        |_prompt| "y\n".to_string(),
    );
    let confirmed = assert_ok_json(&accepted_out, "solo pty accepted area confirm");
    assert_eq!(confirmed["area"]["status"], "confirmed");
    assert_eq!(confirmed["receipt"]["proof_kind"], "tty_interactive_ack");
}

// verifies: B-0bf8e637
#[test]
fn find0012_strict_cli_arg_parsing_and_bool_flag_equals_values() {
    let dir = TempDir::new().unwrap();
    let ws = dir.path().join("ws");
    let home = dir.path().join("home");
    fs::create_dir_all(&ws).unwrap();
    fs::create_dir_all(&home).unwrap();
    let ws = ws.as_path();
    let h = home.as_path();

    let sign_proof = |pass: &str, action: &str, subject: &str, payload: &str| -> String {
        let out = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    payload,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--passphrase",
                    pass,
                    "--json",
                ],
            ),
            &format!("sign {action}:{subject}"),
        );
        serde_json::to_string(&out["proof"]).unwrap()
    };

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "find0012-repo", "--json=true"]),
        "init with --json=true",
    );

    // --json=false emits human output (not JSON)
    let human_status = run_ro(ws, h, &["status", "--json=false"]);
    assert!(
        human_status.status.success(),
        "status --json=false should succeed"
    );
    let human_stdout = String::from_utf8_lossy(&human_status.stdout);
    assert!(
        human_stdout.contains("Repository: find0012-repo"),
        "expected human output for --json=false, got: {human_stdout}"
    );

    // Invalid boolean values for BOOL_FLAGS are refused
    let bad_json_flag = run_ro(ws, h, &["status", "--json=maybe"]);
    assert!(
        !bad_json_flag.status.success(),
        "invalid --json=maybe must fail"
    );
    let bad_json_stderr = String::from_utf8_lossy(&bad_json_flag.stderr);
    assert!(
        bad_json_stderr.contains("invalid_argument"),
        "expected invalid_argument for --json=maybe, got: {bad_json_stderr}"
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "--json", "--dirty=maybe"]),
        "invalid_argument",
        "invalid --dirty=maybe refused with JSON error",
    );

    // 1. Exact repro: unrecognized --flags refused with invalid_argument (and JSON error output)
    assert_err_json(
        &run_ro(ws, h, &["status", "--bogus-flag", "value", "--json"]),
        "invalid_argument",
        "status --bogus-flag value refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "--bogus-flag=value", "--json"]),
        "invalid_argument",
        "status --bogus-flag=value refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "--bogus-flag", "--json"]),
        "invalid_argument",
        "status --bogus-flag --json refused with JSON error",
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "--title", "wrong-cmd", "--json"]),
        "invalid_argument",
        "status --title (valid on other cmd, invalid on status) refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "--dirty=false", "--json"]),
        "invalid_argument",
        "status --dirty=false (flag invalid on status) refused",
    );

    // 2. Unknown short flags refused
    assert_err_json(
        &run_ro(ws, h, &["status", "-x", "--json"]),
        "invalid_argument",
        "unknown short flag -x refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "-v", "--json"]),
        "invalid_argument",
        "unknown short flag -v refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "-", "--json"]),
        "invalid_argument",
        "bare dash refused",
    );

    // 3. Extra positional arguments & unexpected passthrough refused
    assert_err_json(
        &run_ro(ws, h, &["status", "extra-pos", "--json"]),
        "invalid_argument",
        "extra positional on status refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["version", "extra-pos", "--json"]),
        "invalid_argument",
        "extra positional on version refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["goal", "list", "extra-pos", "--json"]),
        "invalid_argument",
        "extra positional on goal list refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["status", "--json", "--", "unexpected"]),
        "invalid_argument",
        "unexpected passthrough on status refused",
    );

    // Set up regulated authority (also testing --no-mirror=true and --no-mirror=false)
    let pass = "find0012-pass";
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase",
                pass,
                "--json",
            ],
        ),
        "keygen",
    );
    let reg_no_mirror = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--key-id",
                "rodney",
                "--passphrase",
                pass,
                "--no-mirror=true",
                "--json",
            ],
        ),
        "enable-regulated --no-mirror=true",
    );
    assert_eq!(
        reg_no_mirror["mirror_written"], false,
        "--no-mirror=true must suppress mirror write"
    );

    // Test --no-mirror=false on a fresh repo (already-regulated repo cannot re-run enable-regulated)
    let ws2 = dir.path().join("ws2");
    fs::create_dir_all(&ws2).unwrap();
    assert_ok_json(
        &run_ro(&ws2, h, &["init", "--name", "find0012-mirror", "--json"]),
        "init ws2",
    );
    let reg_with_mirror = assert_ok_json(
        &run_ro(
            &ws2,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--key-id",
                "rodney",
                "--passphrase",
                pass,
                "--no-mirror=false",
                "--json",
            ],
        ),
        "enable-regulated --no-mirror=false",
    );
    assert_eq!(
        reg_with_mirror["mirror_written"], true,
        "--no-mirror=false must allow mirror write"
    );

    // Create outcome + goal
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-1",
                "--statement",
                "CLI parsing is strict",
                "--json",
            ],
        ),
        "outcome add",
    );
    let outcome_proof = sign_proof(pass, "outcome.confirm", "O-1", "O-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "confirm",
                "--id",
                "O-1",
                "--proof-json",
                &outcome_proof,
                "--json",
            ],
        ),
        "outcome confirm",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-1",
                "--title",
                "Strict CLI",
                "--outcome",
                "O-1",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--json",
            ],
        ),
        "goal create",
    );

    // Extra positional on goal show refused when --goal is also supplied or when >1 positional
    assert_err_json(
        &run_ro(
            ws,
            h,
            &["goal", "show", "--goal", "GOAL-1", "extra", "--json"],
        ),
        "invalid_argument",
        "goal show --goal GOAL-1 extra refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["goal", "show", "GOAL-1", "extra", "--json"]),
        "invalid_argument",
        "goal show GOAL-1 extra refused",
    );

    // --no-human=true and --no-human=false on decide request
    let dec_no_human = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide",
                "request",
                "--goal",
                "GOAL-1",
                "--question",
                "Auto decision?",
                "--option",
                "yes",
                "--option",
                "no",
                "--no-human=true",
                "--json",
            ],
        ),
        "decide request --no-human=true",
    );
    assert_eq!(
        dec_no_human["decision"]["requires_human"], false,
        "--no-human=true must set requires_human=false"
    );

    let dec_with_human = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide",
                "request",
                "--goal",
                "GOAL-1",
                "--question",
                "Human decision?",
                "--option",
                "yes",
                "--option",
                "no",
                "--no-human=false",
                "--json",
            ],
        ),
        "decide request --no-human=false",
    );
    assert_eq!(
        dec_with_human["decision"]["requires_human"], true,
        "--no-human=false must keep requires_human=true"
    );

    // --dirty=true on evidence record
    let ev_dirty = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "evidence",
                "record",
                "--goal",
                "GOAL-1",
                "--subject",
                "GOAL-1",
                "--kind",
                "test",
                "--verdict",
                "pass",
                "--summary",
                "dirty check",
                "--dirty=true",
                "--json",
            ],
        ),
        "evidence record --dirty=true",
    );
    assert_eq!(
        ev_dirty["evidence"]["dirty"], true,
        "--dirty=true must record dirty=true on evidence"
    );

    // Exact repros on Unix: `ro test run --dirty=true` and `ro run --dry-run=true`
    #[cfg(unix)]
    {
        let tests_cfg = ws.join(".ro/tests.json");
        write_json(
            &tests_cfg,
            &json!({
                "schema_version": "1.0",
                "command": ["/bin/echo", "ok"]
            }),
        );
        let t_digest = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "config",
                    "digest",
                    "--kind",
                    "tests",
                    "--path",
                    ".ro/tests.json",
                    "--json",
                ],
            ),
            "tests config digest",
        );
        let t_sha = t_digest["sha256"].as_str().unwrap();
        let t_proof = sign_proof(pass, "config.pin", "tests", t_sha);
        assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "config",
                    "pin",
                    "--kind",
                    "tests",
                    "--path",
                    ".ro/tests.json",
                    "--proof-json",
                    &t_proof,
                    "--json",
                ],
            ),
            "pin tests.json",
        );

        let dirty_run = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "test",
                    "run",
                    "--goal",
                    "GOAL-1",
                    "--config",
                    ".ro/tests.json",
                    "--dirty=true",
                    "--json",
                ],
            ),
            "test run --dirty=true",
        );
        assert_eq!(
            dirty_run["run"]["dirty"], true,
            "FIND-0012 repro: --dirty=true must record dirty=true"
        );

        let clean_run = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "test",
                    "run",
                    "--goal",
                    "GOAL-1",
                    "--config",
                    ".ro/tests.json",
                    "--dirty=false",
                    "--json",
                ],
            ),
            "test run --dirty=false",
        );
        assert_eq!(
            clean_run["run"]["dirty"], false,
            "--dirty=false must record dirty=false"
        );

        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "test",
                    "run",
                    "--goal",
                    "GOAL-1",
                    "--config",
                    ".ro/tests.json",
                    "--dirty=yes",
                    "--json",
                ],
            ),
            "invalid_argument",
            "--dirty=yes refused",
        );

        // Models config with a command that would fail if executed live (/usr/bin/false)
        let models_cfg = ws.join(".ro/models.json");
        write_json(
            &models_cfg,
            &json!({
                "schema_version": "1.0",
                "rungs": [
                    {
                        "role": "coder",
                        "harness": "acp",
                        "command": ["/usr/bin/false"]
                    }
                ]
            }),
        );
        let m_digest = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "config",
                    "digest",
                    "--kind",
                    "models",
                    "--path",
                    ".ro/models.json",
                    "--json",
                ],
            ),
            "models config digest",
        );
        let m_sha = m_digest["sha256"].as_str().unwrap();
        let m_proof = sign_proof(pass, "config.pin", "models", m_sha);
        assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "config",
                    "pin",
                    "--kind",
                    "models",
                    "--path",
                    ".ro/models.json",
                    "--proof-json",
                    &m_proof,
                    "--json",
                ],
            ),
            "pin models.json",
        );

        let dry = assert_ok_json(
            &run_ro(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "coder",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--dry-run=true",
                    "--json",
                ],
            ),
            "run --dry-run=true",
        );
        assert_eq!(
            dry["dry_run"], true,
            "FIND-0012 repro: --dry-run=true must execute in dry-run mode, not live"
        );
        assert!(
            dry.get("exit_code").is_none(),
            "dry-run must not spawn live command"
        );

        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "run",
                    "--role",
                    "coder",
                    "--harness",
                    "acp",
                    "--config",
                    ".ro/models.json",
                    "--dry-run=1",
                    "--json",
                ],
            ),
            "invalid_argument",
            "--dry-run=1 refused",
        );
    }
}

#[test]
fn find0013_cli_refuses_dangling_symlink_and_backslash_traversal() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let outside = TempDir::new().expect("outside");
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "ro-core", "--json"]),
        "init",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-1",
                "--statement",
                "Confinement",
                "--json",
            ],
        ),
        "outcome add",
    );

    // 1. Backslash traversal in handoff.json components must be refused.
    let handoff_backslash = ws.join("handoff-backslash.json");
    fs::write(
        &handoff_backslash,
        serde_json::to_string_pretty(&json!({
            "schema_version": suite_contracts::CONTRACT_SCHEMA_VERSION,
            "deliverable_id": "DEL-02",
            "version": 1,
            "target_repo": "ro-core",
            "pinned_outcomes": [
                { "outcome_id": "OUT-04", "version": 1, "statement": "Outcome statement", "origin": "engineering", "success_metrics": ["m1"] }
            ],
            "components": [r"sub\..\..\etc\passwd"],
            "contracts": [],
            "journeys": [],
            "done_means": [],
            "adrs": [],
            "nfr_bands": [],
            "non_goals": []
        }))
        .unwrap(),
    )
    .expect("write handoff-backslash.json");

    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-1",
                "--title",
                "T",
                "--outcome",
                "O-1",
                "--provenance",
                "planned",
                "--deliverable",
                "DEL-02@v1",
                "--owner",
                "rodney",
                "--handoff",
                handoff_backslash.to_str().unwrap(),
                "--json",
            ],
        ),
        "handoff_capability_mismatch",
        "FIND-0013 repro: backslash traversal in handoff.json must be refused",
    );

    // 2. Dangling symlink in handoff.json components and config digest must be refused.
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        fs::create_dir_all(ws.join("components")).expect("mkdir components");
        let escape_target = outside.path().join("nonexistent-outside");
        symlink(&escape_target, ws.join("components/escape")).expect("create dangling symlink");

        let handoff_symlink = ws.join("handoff-symlink.json");
        fs::write(
            &handoff_symlink,
            serde_json::to_string_pretty(&json!({
                "schema_version": suite_contracts::CONTRACT_SCHEMA_VERSION,
                "deliverable_id": "DEL-02",
                "version": 1,
                "target_repo": "ro-core",
                "pinned_outcomes": [
                    { "outcome_id": "OUT-04", "version": 1, "statement": "Outcome statement", "origin": "engineering", "success_metrics": ["m1"] }
                ],
                "components": ["components/escape"],
                "contracts": [],
                "journeys": [],
                "done_means": [],
                "adrs": [],
                "nfr_bands": [],
                "non_goals": []
            }))
            .unwrap(),
        )
        .expect("write handoff-symlink.json");

        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "goal",
                    "create",
                    "--id",
                    "GOAL-1",
                    "--title",
                    "T",
                    "--outcome",
                    "O-1",
                    "--provenance",
                    "planned",
                    "--deliverable",
                    "DEL-02@v1",
                    "--owner",
                    "rodney",
                    "--handoff",
                    handoff_symlink.to_str().unwrap(),
                    "--json",
                ],
            ),
            "handoff_capability_mismatch",
            "FIND-0013 repro: dangling symlink in handoff.json must be refused",
        );

        let outside_cfg = outside.path().join("outside-tests.json");
        fs::write(&outside_cfg, r#"{"schema_version":"1.0","entries":[]}"#)
            .expect("write outside cfg");
        symlink(&outside_cfg, ws.join(".ro/symlink-tests.json")).expect("symlink cfg");

        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "config",
                    "digest",
                    "--kind",
                    "tests",
                    "--path",
                    ".ro/symlink-tests.json",
                    "--json",
                ],
            ),
            "path_outside_workspace",
            "config digest must refuse symlinked config path",
        );
    }
}

#[test]
fn hardening_strict_harness_area_casing_failed_run_exits_and_mcp_cli() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "hardening-cli", "--json"]),
        "init",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "enable-regulated",
    );

    let sign_con01 = |action: &str, subject: &str, payload: &[u8]| -> String {
        let payload_str = String::from_utf8(payload.to_vec()).expect("utf8 payload");
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    &payload_str,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--role",
                    "lead",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {action}"),
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };

    // 1. FIND-0018: area add preserves exact ID and display name casing on human stdout.
    assert_ok_human(
        &run_ro(
            ws,
            h,
            &["area", "add", "--id", "AREA-Core", "--name", "Core Engine"],
        ),
        &["Area AREA-Core (Core Engine) status=proposed"],
        "area add preserves casing",
    );

    // Confirm area + outcome + goal so we can test test/certify failures.
    let area_proof = sign_con01("area.confirm", "AREA-Core", b"AREA-Core");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "area",
                "confirm",
                "--id",
                "AREA-Core",
                "--actor",
                "agent",
                "--proof-json",
                &area_proof,
                "--json",
            ],
        ),
        "area confirm",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-CLI1",
                "--area",
                "AREA-Core",
                "--statement",
                "CLI hardening checks pass.",
                "--json",
            ],
        ),
        "outcome add",
    );
    let out_proof = sign_con01("outcome.confirm", "O-CLI1", b"O-CLI1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "confirm",
                "--id",
                "O-CLI1",
                "--actor",
                "agent",
                "--proof-json",
                &out_proof,
                "--json",
            ],
        ),
        "outcome confirm",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-CLI",
                "--title",
                "CLI Hardening",
                "--outcome",
                "O-CLI1",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--break-glass-reason",
                "test",
                "--json",
            ],
        ),
        "goal create",
    );

    // 2. FIND-0015 (CLI): Duplicate goal create fails with goal_already_exists and leaves state intact.
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-CLI",
                "--title",
                "Overwrite",
                "--outcome",
                "O-CLI1",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--break-glass-reason",
                "dup",
                "--json",
            ],
        ),
        "goal_already_exists",
        "duplicate goal create refused",
    );

    // 3. FIND-0018 & PR-011: Pin models.json with only `(planner, claude)`. Explicit `--harness gemini`
    // must fail closed; omitted `--harness` resolves `claude`, validates `ReadOnlyGate`, and behaves identically.
    let models_cfg = ws.join(".ro/models.json");
    write_json(
        &models_cfg,
        &json!({
            "schema_version": "1.0",
            "rungs": [{
                "role": "planner",
                "harness": "claude",
                "protocol": "exec",
                "command": [staged_ro_bin(h).to_str().unwrap(), "version"]
            }]
        }),
    );
    let models_sha = assert_ok_json(
        &run_ro(ws, h, &["config", "digest", "--kind", "models", "--path", ".ro/models.json", "--json"]),
        "models digest",
    )["sha256"]
        .as_str()
        .unwrap()
        .to_string();
    let models_proof = sign_con01("config.pin", "models", models_sha.as_bytes());
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "models",
                "--path",
                ".ro/models.json",
                "--actor",
                "agent",
                "--proof-json",
                &models_proof,
                "--json",
            ],
        ),
        "pin models",
    );

    // Explicit --harness gemini must refuse instead of falling back to claude.
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "planner",
                "--harness",
                "gemini",
                "--brief",
                "check",
                "--dry-run",
                "--json",
            ],
        ),
        "invalid_argument",
        "explicit --harness mismatch fails closed",
    );

    // Omitted --harness resolves `claude` rung and enforces ReadOnlyGate identically to explicit `--harness claude`.
    let omitted_dry = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["run", "--role", "planner", "--brief", "check", "--dry-run", "--json"],
        ),
        "omitted harness resolves first configured rung",
    );
    assert_eq!(omitted_dry["harness"], "claude");

    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "run",
                "--role",
                "planner",
                "--brief",
                "check",
                "--check-readonly-cmd",
                "ro status && rm -rf /",
                "--dry-run",
                "--json",
            ],
        ),
        "readonly_harness_violation",
        "omitted harness enforces ReadOnlyGate identically",
    );

    // 4. FIND-0019 (PR-004 / PR-013): Failed `ro test run` and `ro certify run` exit 1 on stdout with ok=false
    // while keeping child exit_code and persisting failure records.
    let failing_cmd = json!({
        "schema_version": "1.0",
        "command": [staged_ro_bin(h).to_str().unwrap(), "status", "--bogus-exit-1"]
    });
    write_json(&ws.join(".ro/tests.json"), &failing_cmd);
    let tests_sha = assert_ok_json(
        &run_ro(ws, h, &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"]),
        "tests digest",
    )["sha256"]
        .as_str()
        .unwrap()
        .to_string();
    let tests_proof = sign_con01("config.pin", "tests", tests_sha.as_bytes());
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--actor",
                "agent",
                "--proof-json",
                &tests_proof,
                "--json",
            ],
        ),
        "pin tests",
    );

    let failed_test = run_ro(ws, h, &["test", "run", "--goal", "GOAL-CLI", "--json"]);
    assert_eq!(failed_test.status.code(), Some(1), "failed test run must exit 1");
    let failed_test_json: Value = serde_json::from_slice(&failed_test.stdout)
        .expect("failed test run must write JSON payload to stdout");
    assert_eq!(failed_test_json["ok"], false);
    assert_eq!(failed_test_json["run"]["passed"], false);
    assert_eq!(failed_test_json["exit_code"], 1);

    write_json(&ws.join(".ro/certification.json"), &failing_cmd);
    let cert_sha = assert_ok_json(
        &run_ro(ws, h, &["config", "digest", "--kind", "certification", "--path", ".ro/certification.json", "--json"]),
        "cert digest",
    )["sha256"]
        .as_str()
        .unwrap()
        .to_string();
    let cert_proof = sign_con01("config.pin", "certification", cert_sha.as_bytes());
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "certification",
                "--path",
                ".ro/certification.json",
                "--actor",
                "agent",
                "--proof-json",
                &cert_proof,
                "--json",
            ],
        ),
        "pin certification",
    );

    let failed_cert = run_ro(ws, h, &["certify", "run", "--goal", "GOAL-CLI", "--json"]);
    assert_eq!(failed_cert.status.code(), Some(1), "failed certify run must exit 1");
    let failed_cert_json: Value = serde_json::from_slice(&failed_cert.stdout)
        .expect("failed certify run must write JSON payload to stdout");
    assert_eq!(failed_cert_json["ok"], false);
    assert_eq!(failed_cert_json["certification"]["verdict"], "fail");
    assert_eq!(failed_cert_json["exit_code"], 1);

    // 5. Slice 6 FIND-0005 / PR-008: direct compiled `ro` CLI checks for `ro mcp manifest`,
    // `ro mcp serve --json` silent EOF, pure JSON-RPC frame, and `ro --certification-config`.
    let manifest_out = assert_ok_json(&run_ro(ws, h, &["mcp", "manifest", "--json"]), "ro mcp manifest");
    assert!(manifest_out["manifest"]["tools"].as_array().is_some());

    assert_err_json(
        &run_ro(ws, h, &["status", "--certification-config", "/tmp/evil.json", "--json"]),
        "unpinned_config_path_forbidden",
        "ro --certification-config forbidden",
    );

    let eof_mcp = run_ro(ws, h, &["mcp", "serve", "--json"]);
    assert!(eof_mcp.status.success(), "ro mcp serve --json EOF should exit 0");
    assert!(
        String::from_utf8_lossy(&eof_mcp.stdout).trim().is_empty(),
        "ro mcp serve --json must emit zero trailing non-JSON-RPC output on EOF, got: {:?}",
        String::from_utf8_lossy(&eof_mcp.stdout)
    );

    use std::io::Write;
    let mut child_cmd = Command::new(staged_ro_bin(h));
    child_cmd
        .current_dir(ws)
        .env("PATH", path_without_node())
        .env("HOME", h)
        .env("USERPROFILE", h)
        .args(["mcp", "serve", "--json"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped());
    let mut child = spawn_with_etxtbsy_retry(&mut child_cmd, "spawn ro mcp serve");
    {
        let mut stdin = child.stdin.take().expect("stdin");
        writeln!(
            stdin,
            r#"{{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{{}}}}"#
        )
        .expect("write jsonrpc");
    }
    let mcp_out = child.wait_with_output().expect("wait mcp serve");
    assert!(mcp_out.status.success());
    let mcp_lines: Vec<&str> = std::str::from_utf8(&mcp_out.stdout)
        .expect("utf8 mcp stdout")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .collect();
    assert_eq!(mcp_lines.len(), 1, "expected strictly 1 JSON-RPC line on EOF, got: {mcp_lines:?}");
    let rpc: Value = serde_json::from_str(mcp_lines[0]).expect("valid JSON-RPC line");
    assert_eq!(rpc["jsonrpc"], "2.0");
    assert_eq!(rpc["id"], 1);
}

#[test]
fn slice2_acceptance_report_consequences_status_embedding_and_output_confinement() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "ux-cli", "--repo-id", "repo-ux-cli", "--json"]),
        "init",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["area", "add", "--id", "AREA-ux", "--name", "UX", "--description", "UX", "--json"],
        ),
        "area add",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-UX",
                "--statement",
                "CLI acceptance UX renders readable Markdown",
                "--area",
                "AREA-ux",
                "--metric",
                "Markdown tables pass",
                "--json",
            ],
        ),
        "outcome add",
    );
    confirm_outcome_in_solo(ws, "O-UX");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-UX",
                "--title",
                "CLI Acceptance UX",
                "--outcome",
                "O-UX",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--break-glass-reason",
                "slice2 cli e2e",
                "--criterion",
                "Acceptance report prints tables",
                "--json",
            ],
        ),
        "goal create",
    );

    // 1. ro finding add --consequence validation & persistence
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-UX",
                "--title",
                "Empty consequence",
                "--severity",
                "advisory",
                "--why",
                "Testing empty rejection",
                "--consequence",
                "   ",
                "--json",
            ],
        ),
        "invalid_argument",
        "empty consequence rejected",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-UX",
                "--title",
                "Control char consequence",
                "--severity",
                "advisory",
                "--why",
                "Testing control char rejection",
                "--consequence",
                "bad\nline",
                "--json",
            ],
        ),
        "invalid_argument",
        "newline in consequence rejected",
    );
    let f1 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-UX",
                "--title",
                "Advisory with consequence",
                "--severity",
                "advisory",
                "--why",
                "Manual follow-up pending",
                "--consequence",
                "Legacy CSV export stays unsorted until next release",
                "--json",
            ],
        ),
        "finding add with consequence",
    );
    assert_eq!(
        f1["finding"]["consequence"],
        "Legacy CSV export stays unsorted until next release"
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-UX",
                "--title",
                "Advisory without consequence",
                "--severity",
                "advisory",
                "--why",
                "No consequence supplied",
                "--json",
            ],
        ),
        "finding add without consequence",
    );

    // 2. ro goal acceptance-report human Markdown, --json determinism, and --output write/overwrite
    let human_md = assert_ok_human(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-UX"]),
        &[
            "# Before You Accept: CLI Acceptance UX (GOAL-UX)",
            "## Outcomes",
            "## Non-Blocking Findings & Unresolved Consequences",
            "Legacy CSV export stays unsorted until next release",
            "**MISSING CONSEQUENCE**",
            "## Uncovered Changed Code Paths",
            "## Unlinked Active Behaviors",
        ],
        "goal acceptance-report human",
    );
    let json_1 = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-UX", "--json"]),
        "goal acceptance-report json 1",
    );
    let json_2 = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-UX", "--json"]),
        "goal acceptance-report json 2",
    );
    assert_eq!(json_1["report"]["digest"], json_2["report"]["digest"]);
    assert_eq!(json_1["report"]["markdown"], human_md);

    // 3. ro status --json embeds top-level before_you_accept when --goal is given, null otherwise
    let status_with_goal = assert_ok_json(
        &run_ro(ws, h, &["status", "--goal", "GOAL-UX", "--json"]),
        "status with --goal",
    );
    assert_eq!(
        status_with_goal["before_you_accept"]["digest"],
        json_1["report"]["digest"]
    );
    let status_without_goal = assert_ok_json(
        &run_ro(ws, h, &["status", "--json"]),
        "status without --goal",
    );
    assert!(status_without_goal["before_you_accept"].is_null());

    // 4. --output write & clean overwrite inside workspace non-metadata path
    let out_write = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "acceptance-report",
                "--goal",
                "GOAL-UX",
                "--output",
                "reports/accept.md",
                "--json",
            ],
        ),
        "acceptance-report --output initial write",
    );
    assert_eq!(out_write["written_path"], "reports/accept.md");
    assert_eq!(
        fs::read_to_string(ws.join("reports/accept.md")).unwrap(),
        json_1["report"]["markdown"].as_str().unwrap()
    );

    fs::write(ws.join("reports/accept.md"), "stale content").unwrap();
    let out_overwrite = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "acceptance-report",
                "--goal",
                "GOAL-UX",
                "--output",
                "reports/accept.md",
                "--json",
            ],
        ),
        "acceptance-report --output overwrite",
    );
    assert_eq!(out_overwrite["written_path"], "reports/accept.md");
    assert_eq!(
        fs::read_to_string(ws.join("reports/accept.md")).unwrap(),
        json_1["report"]["markdown"].as_str().unwrap()
    );

    // 5. --output confinement & metadata refusals
    fs::create_dir_all(ws.join("existing-dir")).unwrap();
    for (bad_path, expected_code) in [
        (".ro/accept.md", "invalid_argument"),
        (".RO/accept.md", "invalid_argument"),
        (".gdd/accept.md", "invalid_argument"),
        (".Gdd/accept.md", "invalid_argument"),
        ("existing-dir", "invalid_argument"),
        ("../outside.md", "path_outside_workspace"),
    ] {
        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "goal",
                    "acceptance-report",
                    "--goal",
                    "GOAL-UX",
                    "--output",
                    bad_path,
                    "--json",
                ],
            ),
            expected_code,
            &format!("--output refused {bad_path}"),
        );
    }
    assert!(!ws.join(".ro/accept.md").exists());
    assert!(!ws.join(".gdd/accept.md").exists());

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = TempDir::new().expect("outside dir");
        symlink(outside.path(), ws.join("escape-dir")).unwrap();
        let escape_res = run_ro(
            ws,
            h,
            &[
                "goal",
                "acceptance-report",
                "--goal",
                "GOAL-UX",
                "--output",
                "escape-dir/out.md",
                "--json",
            ],
        );
        assert!(
            !escape_res.status.success(),
            "symlink outside workspace must fail"
        );

        symlink(ws.join(".ro"), ws.join("link-to-ro")).unwrap();
        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "goal",
                    "acceptance-report",
                    "--goal",
                    "GOAL-UX",
                    "--output",
                    "link-to-ro/out.md",
                    "--json",
                ],
            ),
            "path_outside_workspace",
            "symlink into .ro must be refused",
        );

        symlink(outside.path().join("nonexistent-target.md"), ws.join("dangling.md")).unwrap();
        let dangling_res = run_ro(
            ws,
            h,
            &[
                "goal",
                "acceptance-report",
                "--goal",
                "GOAL-UX",
                "--output",
                "dangling.md",
                "--json",
            ],
        );
        assert!(
            !dangling_res.status.success(),
            "dangling symlink out of workspace must fail"
        );
    }
}

#[test]
fn ignored_blocking_findings_cli_acceptance_report_and_status() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "ign-cli", "--repo-id", "repo-ign-cli", "--json"]),
        "init",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["area", "add", "--id", "AREA-ign", "--name", "UX", "--description", "UX", "--json"],
        ),
        "area add",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-IGN",
                "--statement",
                "Ignored blocking findings surface in CLI reports",
                "--area",
                "AREA-ign",
                "--metric",
                "Ignored blocking table present",
                "--json",
            ],
        ),
        "outcome add",
    );
    confirm_outcome_in_solo(ws, "O-IGN");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-IGN",
                "--title",
                "Ignored Blocker UX",
                "--outcome",
                "O-IGN",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--break-glass-reason",
                "ignored blocker cli e2e",
                "--criterion",
                "Ignored blockers rendered",
                "--json",
            ],
        ),
        "goal create",
    );

    let f_with = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-IGN",
                "--title",
                "Ignored CLI blocker with consequence",
                "--severity",
                "blocking",
                "--why",
                "Race under burst writes",
                "--consequence",
                "Requires retry loop until lock hardening lands",
                "--json",
            ],
        ),
        "add blocking 1",
    );
    let f1_id = f_with["finding"]["id"].as_str().unwrap().to_string();

    // Ignoring a blocking finding without CON-01 proof must fail closed when non-interactive.
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-IGN",
                "--id",
                &f1_id,
                "--why",
                "Deferred by architecture waiver",
                "--json",
            ],
        ),
        "approval_out_of_band_required",
        "blocking finding ignore without proof must fail closed",
    );

    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "keygen for finding ignore",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "enable-regulated for finding ignore",
    );

    let p1 = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "sign-action",
                "--action",
                "finding.ignore",
                "--subject",
                "GOAL-IGN",
                "--payload",
                &format!("{f1_id}:Deferred by architecture waiver"),
                "--key-id",
                "rodney",
                "--approver",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "sign finding ignore 1",
    );
    let p1_json = serde_json::to_string(&p1["proof"]).unwrap();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-IGN",
                "--id",
                &f1_id,
                "--why",
                "Deferred by architecture waiver",
                "--proof-json",
                &p1_json,
                "--json",
            ],
        ),
        "ignore blocking 1",
    );

    let f_no_cons = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-IGN",
                "--title",
                "Ignored CLI blocker without consequence",
                "--severity",
                "blocking",
                "--why",
                "Missing timeout guard",
                "--json",
            ],
        ),
        "add blocking 2",
    );
    let f2_id = f_no_cons["finding"]["id"].as_str().unwrap().to_string();
    let p2 = assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "sign-action",
                "--action",
                "finding.ignore",
                "--subject",
                "GOAL-IGN",
                "--payload",
                &format!("{f2_id}:Accepted for beta"),
                "--key-id",
                "rodney",
                "--approver",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "sign finding ignore 2",
    );
    let p2_json = serde_json::to_string(&p2["proof"]).unwrap();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-IGN",
                "--id",
                &f2_id,
                "--why",
                "Accepted for beta",
                "--proof-json",
                &p2_json,
                "--json",
            ],
        ),
        "ignore blocking 2",
    );

    let f_res = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-IGN",
                "--title",
                "Resolved CLI blocker",
                "--severity",
                "blocking",
                "--why",
                "Resolved before close",
                "--json",
            ],
        ),
        "add blocking 3",
    );
    let f3_id = f_res["finding"]["id"].as_str().unwrap().to_string();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "resolve",
                "--goal",
                "GOAL-IGN",
                "--id",
                &f3_id,
                "--resolution",
                "Fixed cleanly",
                "--json",
            ],
        ),
        "resolve blocking 3",
    );

    let human = assert_ok_human(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-IGN"]),
        &[
            "| Ignored Blocking Findings | 2 (1 missing consequence) |",
            "## Ignored Blocking Findings",
            &f1_id,
            "Deferred by architecture waiver",
            "Requires retry loop until lock hardening lands",
            &f2_id,
            "Accepted for beta",
            "**MISSING CONSEQUENCE**",
        ],
        "acceptance-report human",
    );
    assert!(!human.contains(&f3_id));

    let report_json = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-IGN", "--json"]),
        "acceptance-report json",
    );
    let rows = report_json["report"]["ignored_blocking_findings"]
        .as_array()
        .expect("ignored_blocking_findings array");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["id"], f1_id);
    assert_eq!(rows[0]["resolution"], "Deferred by architecture waiver");
    assert_eq!(rows[0]["consequence"], "Requires retry loop until lock hardening lands");
    assert_eq!(rows[0]["consequence_missing"], false);
    assert_eq!(rows[1]["id"], f2_id);
    assert_eq!(rows[1]["resolution"], "Accepted for beta");
    assert_eq!(rows[1]["consequence_missing"], true);

    let status_json = assert_ok_json(
        &run_ro(ws, h, &["status", "--goal", "GOAL-IGN", "--json"]),
        "status --goal --json",
    );
    assert_eq!(
        status_json["before_you_accept"]["digest"],
        report_json["report"]["digest"]
    );
    assert_eq!(
        status_json["before_you_accept"]["ignored_blocking_findings"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

// verifies: B-29645faa
#[test]
fn slice1_git_hygiene_preflight_behavior_defect_ladder_pin_and_surfaces_exit_code() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = dir.path();
    let h = home.path();
    let ro_exe = staged_ro_bin(h).to_string_lossy().to_string();

    let git = |args: &[&str]| {
        let out = std::process::Command::new("git")
            .current_dir(ws)
            .args(args)
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };

    git(&["init"]);
    git(&["config", "user.name", "Test User"]);
    git(&["config", "user.email", "test@example.com"]);
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/lib.rs"), "// governs: B-GIT1\n// verifies: B-GIT1\npub fn x() {}\n")
        .unwrap();
    git(&["add", "src/lib.rs"]);
    git(&["commit", "-m", "init"]);

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "git-s1", "--repo-id", "repo-git-s1", "--json"]),
        "init",
    );
    assert_ok_json(
        &run_ro(ws, h, &["area", "add", "--id", "AREA-1", "--name", "Core", "--json"]),
        "area add",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "add",
                "--id",
                "O-1",
                "--statement",
                "Git hygiene and close preflight work",
                "--area",
                "AREA-1",
                "--json",
            ],
        ),
        "outcome add",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "enable-regulated",
    );

    let sign = |action: &str, subject: &str, payload: &str| {
        let out = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    payload,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "pw")],
            ),
            action,
        );
        serde_json::to_string(&out["proof"]).unwrap()
    };

    let o_proof = sign("outcome.confirm", "O-1", "O-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "confirm",
                "--id",
                "O-1",
                "--actor",
                "agent",
                "--proof-json",
                &o_proof,
                "--json",
            ],
        ),
        "outcome confirm",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "add",
                "--id",
                "B-GIT1",
                "--outcome",
                "O-1",
                "--statement",
                "Real git hygiene checks run",
                "--applies-to",
                "src/**",
                "--json",
            ],
        ),
        "behavior add",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "GOAL-GIT",
                "--title",
                "Git Hygiene Goal",
                "--outcome",
                "O-1",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--break-glass-reason",
                "e2e slice1",
                "--json",
            ],
        ),
        "goal create",
    );

    // Pin tests.json & certification.json
    write_json(
        &ws.join(".ro/tests.json"),
        &json!({ "schema_version": "1.0", "command": [&ro_exe, "version"] }),
    );
    let td = assert_ok_json(
        &run_ro(ws, h, &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"]),
        "digest tests",
    );
    let tp = sign("config.pin", "tests", td["sha256"].as_str().unwrap());
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "tests",
                "--path",
                ".ro/tests.json",
                "--actor",
                "agent",
                "--proof-json",
                &tp,
                "--json",
            ],
        ),
        "pin tests",
    );

    // Deliberately leave an unpinned .ro/certification.json -> `--mode ladder` must refuse!
    write_json(
        &ws.join(".ro/certification.json"),
        &json!({ "schema_version": "1.0", "mode": "ladder", "models_config": ".ro/models.json" }),
    );
    assert_err_json(
        &run_ro(ws, h, &["certify", "run", "--goal", "GOAL-GIT", "--mode", "ladder", "--json"]),
        "config_unapproved",
        "ladder mode must verify pinned certification.json when present",
    );

    // Replace with pinned command certification.json
    write_json(
        &ws.join(".ro/certification.json"),
        &json!({ "schema_version": "1.0", "command": [&ro_exe, "version"] }),
    );
    let cd = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["config", "digest", "--kind", "certification", "--path", ".ro/certification.json", "--json"],
        ),
        "digest cert",
    );
    let cp = sign("config.pin", "certification", cd["sha256"].as_str().unwrap());
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config",
                "pin",
                "--kind",
                "certification",
                "--path",
                ".ro/certification.json",
                "--actor",
                "agent",
                "--proof-json",
                &cp,
                "--json",
            ],
        ),
        "pin cert",
    );

    // Workspace currently has untracked .ro/ files -> `ro test run`, `ro certify run`, and
    // `ro certify record` WITHOUT `--dirty` must all record dirty=true & HEAD SHA!
    let head = git(&["rev-parse", "HEAD"]);
    let dirty_test = assert_ok_json(
        &run_ro(ws, h, &["test", "run", "--goal", "GOAL-GIT", "--json"]),
        "dirty test run",
    );
    assert_eq!(dirty_test["run"]["dirty"], true);
    assert_eq!(dirty_test["run"]["commit_sha"], head);

    let dirty_cert = assert_ok_json(
        &run_ro(ws, h, &["certify", "run", "--goal", "GOAL-GIT", "--json"]),
        "dirty certify run",
    );
    assert_eq!(dirty_cert["certification"]["dirty"], true);
    assert_eq!(dirty_cert["certification"]["commit_sha"], head);

    let cr_dirty_proof = sign("certify.record", "GOAL-GIT", "Pass:dirty cert probe");
    let dirty_cert_rec = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "certify",
                "record",
                "--goal",
                "GOAL-GIT",
                "--verdict",
                "pass",
                "--summary",
                "dirty cert probe",
                "--actor",
                "agent",
                "--proof-json",
                &cr_dirty_proof,
                "--json",
            ],
        ),
        "dirty certify record",
    );
    assert_eq!(dirty_cert_rec["certification"]["dirty"], true);
    assert_eq!(dirty_cert_rec["certification"]["commit_sha"], head);

    // Commit everything cleanly (ignore runtime sqlite files so tree stays clean)
    fs::write(ws.join(".gitignore"), ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n").unwrap();
    git(&["add", "-A"]);
    git(&["commit", "-m", "clean state"]);
    let clean_head = git(&["rev-parse", "HEAD"]);

    // Now preflight fails before clean test/certify, then passes once clean test & cert run!
    let pre_fail = run_ro(ws, h, &["preflight", "--goal", "GOAL-GIT", "--json"]);
    assert_ne!(pre_fail.status.code(), Some(0));
    let pre_fail_json: serde_json::Value = serde_json::from_slice(&pre_fail.stdout).unwrap();
    assert_eq!(pre_fail_json["ok"], false);

    // Clean tree before test run records dirty=false and clean_head
    let clean_test = assert_ok_json(
        &run_ro(ws, h, &["test", "run", "--goal", "GOAL-GIT", "--json"]),
        "clean test run",
    );
    assert_eq!(clean_test["run"]["dirty"], false);
    assert_eq!(clean_test["run"]["commit_sha"], clean_head);

    // Commit updated goal detail/events so tree stays clean for certify run & certify record!
    git(&["add", "-A"]);
    git(&["commit", "-m", "record test run"]);
    let clean_cert_head = git(&["rev-parse", "HEAD"]);
    let clean_cert = assert_ok_json(
        &run_ro(ws, h, &["certify", "run", "--goal", "GOAL-GIT", "--json"]),
        "clean certify run",
    );
    assert_eq!(clean_cert["certification"]["dirty"], false);
    assert_eq!(clean_cert["certification"]["commit_sha"], clean_cert_head);

    git(&["add", "-A"]);
    git(&["commit", "-m", "record cert run"]);
    let clean_rec_head = git(&["rev-parse", "HEAD"]);
    let cr_clean_proof = sign("certify.record", "GOAL-GIT", "Pass:clean cert probe");
    let clean_cert_rec = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "certify",
                "record",
                "--goal",
                "GOAL-GIT",
                "--verdict",
                "pass",
                "--summary",
                "clean cert probe",
                "--actor",
                "agent",
                "--proof-json",
                &cr_clean_proof,
                "--json",
            ],
        ),
        "clean certify record",
    );
    assert_eq!(clean_cert_rec["certification"]["dirty"], false);
    assert_eq!(clean_cert_rec["certification"]["commit_sha"], clean_rec_head);

    git(&["add", "-A"]);
    git(&["commit", "-m", "record cert record"]);

    // Verify surfaces drift exits 1 with ok=false and surfaces sync restores exit 0
    let sync_resp = assert_ok_json(&run_ro(ws, h, &["surfaces", "sync", "--json"]), "surfaces sync");
    let first_rel = sync_resp["created"]
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .expect("surfaces sync must create at least one managed surface");
    let orig_surface = fs::read_to_string(ws.join(first_rel)).unwrap();
    fs::write(ws.join(first_rel), "drifted content\n").unwrap();
    let drift_out = run_ro(ws, h, &["surfaces", "check", "--json"]);
    assert_eq!(drift_out.status.code(), Some(1), "drifted surfaces check must exit 1");
    let drift_json: serde_json::Value = serde_json::from_slice(&drift_out.stdout).unwrap();
    assert_eq!(drift_json["ok"], false);
    assert_eq!(drift_json["clean"], false);
    fs::write(ws.join(first_rel), orig_surface).unwrap();
    assert_ok_json(&run_ro(ws, h, &["surfaces", "check", "--json"]), "surfaces restored clean");
    git(&["add", "-A"]);
    git(&["commit", "-m", "clean before preflight"]);

    let pre_ok = assert_ok_json(
        &run_ro(ws, h, &["preflight", "--goal", "GOAL-GIT", "--json"]),
        "preflight clean",
    );
    assert_eq!(pre_ok["report"]["ok"], true);
    assert_eq!(pre_ok["report"]["git_dirty"], false);

    // Defect behavior appears in `ro behavior list --status defect` (also exercises CLI auto-rebuild)
    let clear_sqlite = || {
        for suffix in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
            let p = ws.join(".ro").join(suffix);
            if p.exists() {
                fs::remove_file(p).unwrap();
            }
        }
    };
    let mut b_val: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(ws.join(".ro/behaviors/B-GIT1.json")).unwrap())
            .unwrap();
    b_val["status"] = json!("defect");
    fs::write(
        ws.join(".ro/behaviors/B-GIT1.json"),
        serde_json::to_string_pretty(&b_val).unwrap(),
    )
    .unwrap();
    clear_sqlite();
    let defects = assert_ok_json(
        &run_ro(ws, h, &["behavior", "list", "--status", "defect", "--json"]),
        "behavior list --status defect",
    );
    assert_eq!(defects["behaviors"].as_array().unwrap().len(), 1);

    // Restore active status, close, test `--reviewed` mismatch & match
    b_val["status"] = json!("active");
    fs::write(
        ws.join(".ro/behaviors/B-GIT1.json"),
        serde_json::to_string_pretty(&b_val).unwrap(),
    )
    .unwrap();
    clear_sqlite();
    // 3. FIND-0004 guards via CLI `ro finding ignore` (`finding_ignore_verified`):
    //    - empty/whitespace `--why` -> invalid_argument
    //    - already-ignored finding -> invalid_state_transition
    //    - already-resolved finding -> invalid_state_transition
    //    - terminal Accepted goal -> invalid_state_transition
    let f_extra = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-GIT",
                "--title",
                "Guard test advisory",
                "--severity",
                "advisory",
                "--why",
                "Initial reason",
                "--json",
            ],
        ),
        "add advisory for FIND-0004",
    );
    let f_adv_id = f_extra["finding"]["id"].as_str().unwrap().to_string();
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-GIT",
                "--id",
                &f_adv_id,
                "--why",
                "   ",
                "--json",
            ],
        ),
        "invalid_argument",
        "ro finding ignore rejects whitespace --why",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-GIT",
                "--id",
                &f_adv_id,
                "--why",
                "Acceptable minor advisory",
                "--json",
            ],
        ),
        "ignore non-blocking finding cleanly without CON-01 proof",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-GIT",
                "--id",
                &f_adv_id,
                "--why",
                "Duplicate ignore",
                "--json",
            ],
        ),
        "invalid_state_transition",
        "ro finding ignore rejects already-ignored finding",
    );

    let f_res_guard = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-GIT",
                "--title",
                "Resolved finding guard test",
                "--severity",
                "advisory",
                "--why",
                "Will resolve first",
                "--json",
            ],
        ),
        "add resolved guard finding",
    );
    let f_res_id = f_res_guard["finding"]["id"].as_str().unwrap().to_string();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "resolve",
                "--goal",
                "GOAL-GIT",
                "--id",
                &f_res_id,
                "--resolution",
                "Fixed before close",
                "--json",
            ],
        ),
        "resolve finding",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-GIT",
                "--id",
                &f_res_id,
                "--why",
                "Cannot ignore resolved finding",
                "--json",
            ],
        ),
        "invalid_state_transition",
        "ro finding ignore rejects already-resolved finding",
    );

    let f_open_for_terminal = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "add",
                "--goal",
                "GOAL-GIT",
                "--title",
                "Open advisory for terminal goal test",
                "--severity",
                "advisory",
                "--why",
                "Remains open past close/accept",
                "--json",
            ],
        ),
        "add open advisory before accept",
    );
    let f_term_id = f_open_for_terminal["finding"]["id"].as_str().unwrap().to_string();

    // Slice 1: close verifies test/cert receipts match HEAD or a `.ro/`-only ancestor diff.
    // Surfaces/behavior edits above changed non-.ro paths, so refresh receipts at a clean HEAD.
    git(&["add", "-A"]);
    git(&["commit", "-m", "pre-close clean state"]);
    assert_ok_json(
        &run_ro(ws, h, &["test", "run", "--goal", "GOAL-GIT", "--json"]),
        "pre-close clean test run",
    );
    git(&["add", "-A"]);
    git(&["commit", "-m", "pre-close record test run"]);
    let pre_close_cert_proof = sign("certify.record", "GOAL-GIT", "Pass:pre-close cert");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "certify",
                "record",
                "--goal",
                "GOAL-GIT",
                "--verdict",
                "pass",
                "--summary",
                "pre-close cert",
                "--actor",
                "agent",
                "--proof-json",
                &pre_close_cert_proof,
                "--json",
            ],
        ),
        "pre-close certify record",
    );
    git(&["add", "-A"]);
    git(&["commit", "-m", "pre-close record cert"]);

    assert_ok_json(&run_ro(ws, h, &["close", "--goal", "GOAL-GIT", "--json"]), "close goal");
    let rpt = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-GIT", "--json"]),
        "acceptance-report",
    );
    let rpt_digest = rpt["report"]["digest"].as_str().unwrap();
    let acc_proof = sign("goal.accept", "GOAL-GIT", &format!("GOAL-GIT:{rpt_digest}"));
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "accept",
                "--goal",
                "GOAL-GIT",
                "--actor",
                "agent",
                "--reviewed",
                "sha256:bad",
                "--proof-json",
                &acc_proof,
                "--json",
            ],
        ),
        "invalid_state_transition",
        "--reviewed mismatch must refuse",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal",
                "accept",
                "--goal",
                "GOAL-GIT",
                "--actor",
                "agent",
                "--reviewed",
                rpt_digest,
                "--proof-json",
                &acc_proof,
                "--json",
            ],
        ),
        "goal accept with --reviewed digest",
    );

    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding",
                "ignore",
                "--goal",
                "GOAL-GIT",
                "--id",
                &f_term_id,
                "--why",
                "Cannot ignore after goal accepted",
                "--json",
            ],
        ),
        "invalid_state_transition",
        "ro finding ignore rejects terminal Accepted goal",
    );

    // 4. FIND-0008: `ro behavior list --status all` returns active, retired, and defect behaviors.
    let active_b = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "add",
                "--id",
                "B-RET1",
                "--outcome",
                "O-1",
                "--statement",
                "Retired behavior",
                "--applies-to",
                "src/ret.rs",
                "--json",
            ],
        ),
        "add behavior to retire",
    );
    assert_eq!(active_b["behavior"]["behavior_id"], "B-RET1");
    let ret1_proof = sign("behavior.retire", "B-RET1", "superseded in git hygiene test");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "retire",
                "--id",
                "B-RET1",
                "--why",
                "superseded in git hygiene test",
                "--proof-json",
                &ret1_proof,
                "--json",
            ],
        ),
        "retire B-RET1",
    );
    let mut b_def_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(ws.join(".ro/behaviors/B-GIT1.json")).unwrap())
            .unwrap();
    b_def_json["status"] = json!("defect");
    fs::write(
        ws.join(".ro/behaviors/B-GIT1.json"),
        serde_json::to_string_pretty(&b_def_json).unwrap(),
    )
    .unwrap();
    clear_sqlite();
    let all_beh = assert_ok_json(
        &run_ro(ws, h, &["behavior", "list", "--status", "all", "--json"]),
        "behavior list --status all",
    );
    let all_ids: Vec<&str> = all_beh["behaviors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["behavior_id"].as_str().unwrap())
        .collect();
    assert!(all_ids.contains(&"B-GIT1") && all_ids.contains(&"B-RET1"));

    // 5. FIND-0009: Subdirectory workspace inside a git repo still probes real git status & HEAD.
    let sub_ws = ws.join("packages/subapp");
    fs::create_dir_all(&sub_ws).unwrap();
    fs::write(sub_ws.join("main.rs"), "pub fn main() {}\n").unwrap();
    git(&["add", "-A"]);
    git(&["commit", "-m", "add subapp"]);
    let sub_head = git(&["rev-parse", "HEAD"]);

    assert_ok_json(
        &run_ro(&sub_ws, h, &["init", "--name", "subapp", "--repo-id", "repo-subapp", "--json"]),
        "init subapp",
    );
    assert_ok_json(
        &run_ro(&sub_ws, h, &["area", "add", "--id", "A1", "--name", "A1", "--json"]),
        "area subapp",
    );
    assert_ok_json(
        &run_ro(
            &sub_ws,
            h,
            &["outcome", "add", "--id", "O-SUB", "--statement", "Subapp", "--area", "A1", "--json"],
        ),
        "outcome subapp",
    );
    confirm_outcome_in_solo(&sub_ws, "O-SUB");
    assert_ok_json(
        &run_ro(
            &sub_ws,
            h,
            &[
                "goal",
                "create",
                "--id",
                "G-SUB",
                "--title",
                "Subdir Git Probe",
                "--outcome",
                "O-SUB",
                "--provenance",
                "unlinked",
                "--owner",
                "rodney",
                "--break-glass-reason",
                "subdir probe",
                "--json",
            ],
        ),
        "goal subapp",
    );
    let sub_pre_dirty = run_ro(&sub_ws, h, &["preflight", "--goal", "G-SUB", "--json"]);
    assert_ne!(sub_pre_dirty.status.code(), Some(0));
    let sub_pre_json: serde_json::Value = serde_json::from_slice(&sub_pre_dirty.stdout).unwrap();
    assert_eq!(sub_pre_json["report"]["git_dirty"], true);
    assert_eq!(sub_pre_json["report"]["head_commit"], sub_head);
}

// verifies: B-7e012129
#[test]
fn slice2_cli_state_machine_uniqueness_and_read_views() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "s2-cli", "--repo-id", "repo-s2", "--json"]),
        "init",
    );

    // 1. SC-0001: Duplicate area add & behavior add rejected
    assert_ok_json(
        &run_ro(ws, h, &["area", "add", "--id", "A-1", "--name", "Area 1", "--json"]),
        "area add",
    );
    assert_err_json(
        &run_ro(ws, h, &["area", "add", "--id", "A-1", "--name", "Dup", "--json"]),
        "invalid_state_transition",
        "duplicate area add",
    );

    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["outcome", "add", "--id", "O-1", "--statement", "Outcome 1", "--area", "A-1", "--json"],
        ),
        "outcome add",
    );
    confirm_outcome_in_solo(ws, "O-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["behavior", "add", "--id", "B-S2-CLI", "--outcome", "O-1", "--statement", "Beh 1", "--applies-to", "src/lib.rs", "--json"],
        ),
        "behavior add",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &["behavior", "add", "--id", "B-S2-CLI", "--outcome", "O-1", "--statement", "Dup", "--applies-to", "src/lib.rs", "--json"],
        ),
        "invalid_state_transition",
        "duplicate behavior add",
    );

    // 2. Unrecognized outcome subcommand (rule 17 closed-form refusal) and `ro outcome show`
    assert_err_json(
        &run_ro(ws, h, &["outcome", "bogus", "--json"]),
        "invalid_argument",
        "unrecognized outcome subcommand",
    );
    assert_err_json(
        &run_ro(ws, h, &["outcome", "show", "--id", "O-NONE", "--json"]),
        "not_found",
        "outcome show missing",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal", "create", "--id", "GOAL-1", "--title", "S2 CLI Goal", "--outcome", "O-1",
                "--provenance", "unlinked", "--owner", "rodney", "--break-glass-reason", "s2", "--json",
            ],
        ),
        "goal create",
    );
    let show_json = assert_ok_json(
        &run_ro(ws, h, &["outcome", "show", "--id", "O-1", "--json"]),
        "outcome show json",
    );
    assert_eq!(show_json["command"], "outcome.show");
    assert_eq!(show_json["outcome"]["id"], "O-1");
    assert_eq!(show_json["behaviors"].as_array().unwrap().len(), 1);
    assert_eq!(show_json["goals"].as_array().unwrap().len(), 1);
    assert_ok_human(
        &run_ro(ws, h, &["outcome", "show", "--id", "O-1"]),
        &["Outcome O-1", "B-S2-CLI", "GOAL-1"],
        "outcome show human",
    );

    // 3. `ro decide request --id` duplicate rejection & non-colliding auto IDs
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "request", "--goal", "GOAL-1", "--id", "DEC-0001", "--question", "Pick?",
                "--option", "a", "--option", "z", "--no-human", "--json",
            ],
        ),
        "decide request explicit",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "request", "--goal", "GOAL-1", "--id", "DEC-0001", "--question", "Dup?",
                "--option", "a", "--option", "z", "--no-human", "--json",
            ],
        ),
        "invalid_state_transition",
        "decide request duplicate id",
    );
    let dec_auto = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["decide", "request", "--goal", "GOAL-1", "--question", "Next?", "--option", "b", "--option", "c", "--no-human", "--json"],
        ),
        "decide request auto non-colliding",
    );
    assert_eq!(dec_auto["decision"]["id"], "DEC-0002");

    // 4. `ro plan close` / `ro idea set-status` / `ro behavior retire` / `ro work done` cumulative paths
    assert_ok_json(
        &run_ro(ws, h, &["plan", "create", "--id", "PLAN-1", "--title", "Plan", "--summary", "S", "--json"]),
        "plan create",
    );
    assert_err_json(
        &run_ro(ws, h, &["plan", "close", "--id", "PLAN-1", "--json"]),
        "invalid_state_transition",
        "plan close draft refused",
    );
    // Retire B-S2-CLI through a bound, single-use outcome-preserving decision (stays in Solo mode).
    let ret_dec = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "request", "--goal", "GOAL-1", "--question", "Retire B-S2-CLI?",
                "--option", "keep", "--option", "retire",
                "--trigger", "risk_acceptance_or_control_waiver", "--json",
            ],
        ),
        "decide request for retire",
    );
    let ret_dec_id = ret_dec["decision"]["id"].as_str().unwrap();
    let ret_prop = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "propose", "--goal", "GOAL-1", "--decision", ret_dec_id,
                "--recommend", "retire", "--rationale", "retired in state machine test",
                "--actor", "proposer", "--action", "behavior_retire", "--subject", "B-S2-CLI", "--json",
            ],
        ),
        "propose retire",
    );
    let ret_prop_id = ret_prop["proposal"]["id"].as_str().unwrap();
    let ret_brief = assert_ok_json(
        &run_ro(ws, h, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", ret_prop_id, "--brief-only", "--json"]),
        "assess brief retire",
    );
    let ret_report = ws.join("retire_assess.txt");
    fs::write(
        &ret_report,
        format!(
            "RO_PROPOSAL_ASSESSMENT_BEGIN\n{}\nRO_PROPOSAL_ASSESSMENT_END\n",
            json!({
                "schema": "ro-proposal-assessment/1",
                "request_id": ret_brief["brief"]["request_id"],
                "brief_sha256": ret_brief["brief"]["brief_sha256"],
                "assessor_actor": "advisor",
                "verdict": "pass",
                "outcome_preserving": true,
                "recommended_option": "retire",
                "reason": "ok"
            })
        ),
    )
    .unwrap();
    let ret_pass = assert_ok_json(
        &run_ro(ws, h, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", ret_prop_id, "--report", ret_report.to_str().unwrap(), "--json"]),
        "assess record retire",
    );
    let ret_pass_id = ret_pass["assessment"]["id"].as_str().unwrap();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "resolve", "--goal", "GOAL-1", "--id", ret_dec_id,
                "--option", "retire", "--proposal", ret_prop_id, "--assessment", ret_pass_id, "--json",
            ],
        ),
        "resolve retire decision",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior", "retire", "--id", "B-S2-CLI", "--goal", "GOAL-1",
                "--decision", ret_dec_id, "--proposal", ret_prop_id, "--json",
            ],
        ),
        "behavior retire",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior", "retire", "--id", "B-S2-CLI", "--goal", "GOAL-1",
                "--decision", ret_dec_id, "--proposal", ret_prop_id, "--json",
            ],
        ),
        "approval_stale",
        "double behavior retire refused",
    );

    let work = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["work", "add", "--goal", "GOAL-1", "--title", "W1", "--kind", "engineering", "--capability", "implement", "--path", "src/lib.rs", "--json"],
        ),
        "work add",
    );
    let wid = work["work"]["id"].as_str().unwrap();
    assert_ok_json(&run_ro(ws, h, &["work", "start", "--goal", "GOAL-1", "--id", wid, "--json"]), "work start");
    assert_err_json(
        &run_ro(ws, h, &["work", "start", "--goal", "GOAL-1", "--id", wid, "--json"]),
        "invalid_state_transition",
        "double work start refused",
    );
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/lib.rs"), "// a\n").unwrap();
    fs::write(ws.join("src/extra.rs"), "// b\n").unwrap();
    assert_ok_json(
        &run_ro(ws, h, &["work", "done", "--goal", "GOAL-1", "--id", wid, "--changed", "src/lib.rs", "--claim", "c1", "--json"]),
        "work done 1",
    );
    let wd2 = assert_ok_json(
        &run_ro(ws, h, &["work", "done", "--goal", "GOAL-1", "--id", wid, "--changed", "src/extra.rs", "--claim", "c2", "--json"]),
        "work done 2",
    );
    assert_eq!(wd2["work"]["changed_paths"], json!(["src/lib.rs", "src/extra.rs"]));

    // FIND-0002: Mixed backslash spelling deduplicates against existing forward-slash entry
    let wd3 = assert_ok_json(
        &run_ro(ws, h, &["work", "done", "--goal", "GOAL-1", "--id", wid, "--changed", r"src\extra.rs", "--claim", "c3", "--json"]),
        "work done mixed sep",
    );
    assert_eq!(wd3["work"]["changed_paths"], json!(["src/lib.rs", "src/extra.rs"]));

    // FIND-0001: Case-mismatched `ro outcome show` rejects with not_found rather than empty linked lists
    assert_err_json(
        &run_ro(ws, h, &["outcome", "show", "--id", "o-1", "--json"]),
        "not_found",
        "outcome show case mismatch",
    );

    // 5. `ro status` & `ro next` nonexistent goal filter rejection
    assert_err_json(
        &run_ro(ws, h, &["status", "--goal", "GOAL-NONE", "--json"]),
        "not_found",
        "status missing goal",
    );
    assert_err_json(
        &run_ro(ws, h, &["next", "--goal", "GOAL-NONE", "--json"]),
        "not_found",
        "next missing goal",
    );

    // 6. `ro authority status` uses load_effective_policy() and fails closed when trust root missing after Regulated lock
    let auth_solo = assert_ok_json(&run_ro(ws, h, &["authority", "status", "--json"]), "authority status solo");
    assert_eq!(auth_solo["mode"], "solo");
    assert_eq!(auth_solo["approvers_count"], 0);

    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &["authority", "keygen", "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json"],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority", "enable-regulated", "--approver-id", "rodney", "--role", "lead",
                "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "enable regulated",
    );
    let auth_reg = assert_ok_json(&run_ro(ws, h, &["authority", "status", "--json"]), "authority status regulated");
    assert_eq!(auth_reg["mode"], "regulated");
    assert_eq!(auth_reg["approvers_count"], 1);
    let trust_path = PathBuf::from(auth_reg["trust_root_path"].as_str().unwrap());
    fs::remove_file(&trust_path).unwrap();
    let tampered = run_ro(ws, h, &["authority", "status", "--json"]);
    assert!(!tampered.status.success(), "authority status must fail closed when regulated trust root is missing");
}

// verifies: B-74ab0d91
#[test]
fn slice3_cli_lossless_migration_config_parity() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = dir.path();
    let h = home.path();
    let gdd = ws.join(".gdd");
    fs::create_dir_all(gdd.join("areas")).unwrap();
    fs::create_dir_all(gdd.join("outcomes")).unwrap();
    fs::create_dir_all(gdd.join("behaviors")).unwrap();
    fs::create_dir_all(gdd.join("goals/GOAL-CLI-MIG")).unwrap();

    write_json(&gdd.join("areas/A-1.json"), &json!({ "id": "A-1", "name": "Core", "status": "confirmed" }));
    write_json(&gdd.join("outcomes/O-1.json"), &json!({ "id": "O-1", "statement": "Primary", "area_id": "A-1", "status": "confirmed" }));
    write_json(&gdd.join("outcomes/O-2.json"), &json!({ "id": "O-2", "statement": "Secondary", "area_id": "A-1", "status": "confirmed" }));
    write_json(
        &gdd.join("behaviors/B-CLI-DEF.json"),
        &json!({
            "id": "B-CLI-DEF",
            "statement": "Defect behavior",
            "status": "active",
            "supports": ["O-1"],
            "defect": { "report": "Broken on edge case", "reported_by": "rodney", "at": "2026-12-03T01:00:00Z" }
        }),
    );
    write_json(
        &gdd.join("models.json"),
        &json!({
            "schema_version": "1.0",
            "roles": {
                "coder": [{ "provider": "served", "harness": "codex", "format": "openai", "endpoint": "http://127.0.0.1:8080/v1", "model": "qwen2.5" }],
                "advisor": [{ "provider": "gemini", "model": "gemini-4-neon-high", "reasoning": "high" }],
                "certifier": [{ "provider": "claude", "model": "claude-opus-5-5", "reasoning": "high" }]
            }
        }),
    );
    write_json(
        &gdd.join("tests.json"),
        &json!({
            "schema_version": "1.0",
            "pre_verify": ["git", "--version"],
            "entries": [
                { "pattern": "**/*.rs", "results": "exit", "coarse_command": "set -- {files}; git --version" }
            ]
        }),
    );
    write_json(
        &gdd.join("certification.json"),
        &json!({
            "reviewer": "models.json#certifier",
            "invoke": ".gdd-controller/scripts/certify.sh {brief} {workspace}",
            "approved_by": "Rodney Willis"
        }),
    );
    write_json(&gdd.join("checkpoints.json"), &json!({ "schema_version": "1.0", "checkpoints": [] }));
    write_json(&gdd.join("ledger.json"), &json!({ "schema_version": "1.0", "entries": [] }));
    write_json(&gdd.join("migration-ledger.json"), &json!({ "schema_version": "1.0", "entries": [] }));
    write_json(
        &gdd.join("goals/GOAL-CLI-MIG/goal.json"),
        &json!({
            "id": "GOAL-CLI-MIG",
            "status": "active",
            "outcomes": ["O-1", "O-2"],
            "authority": { "autonomous_repairs": true }
        }),
    );
    write_json(
        &gdd.join("goals/GOAL-CLI-MIG/graph.json"),
        &json!({
            "goal_id": "GOAL-CLI-MIG",
            "nodes": [
                { "id": "GOAL-CLI-MIG", "type": "goal", "title": "CLI Migrated Goal", "status": "active" },
                { "id": "WORK-0001", "type": "work_item", "title": "Superseded step", "status": "superseded" },
                { "id": "WORK-0002", "type": "work_item", "title": "Done step", "status": "done" },
                { "id": "FIND-0001", "type": "finding", "title": "Resolved note", "status": "resolved", "attributes": { "blocking": false, "resolution": "fixed" } },
                { "id": "CON-0001", "type": "constraint", "title": "Preserve CLI behavior", "status": "verified", "attributes": { "behavior_id": "B-CLI-PRESERVE" } },
                { "id": "SRC-0001", "type": "source_change", "title": "1 path", "status": "done", "attributes": { "paths": ["crates/ro-cli/src/commands.rs"] } },
                { "id": "PROP-0001", "type": "specification", "title": "Proposal for DEC-0001", "status": "proposed", "attributes": { "decision_id": "DEC-0001" } },
                { "id": "DEC-0001", "type": "decision", "title": "Decision", "status": "resolved", "attributes": { "question": "Proceed?", "options": ["Yes"], "choice": "Yes" } },
                { "id": "EVD-0001", "type": "evidence", "title": "Review pass", "status": "verified", "attributes": { "kind": "independent_review", "verdict": "pass", "subject_id": "GOAL-CLI-MIG", "summary": "LGTM" } }
            ]
        }),
    );

    let mig = assert_ok_json(&run_ro(ws, h, &["migrate-from-gdd", "--json"]), "cli migrate-from-gdd");
    assert_eq!(mig["report"]["findings_imported"], 1);
    assert_eq!(mig["report"]["decisions_imported"], 1);
    assert_eq!(mig["report"]["evidence_imported"], 1);
    assert_eq!(mig["report"]["secondary_outcomes_imported"], 1);
    assert_eq!(mig["report"]["superseded_work_items_imported"], 1);
    assert_eq!(mig["report"]["defect_behaviors_imported"], 1);
    assert_eq!(mig["report"]["source_changes_imported"], 1);
    assert_eq!(mig["report"]["specifications_imported"], 1);
    assert_eq!(
        mig["report"]["converted_configs"],
        json!(["certification.json", "models.json", "tests.json"])
    );

    // Defect behavior is queryable directly after migration
    let defs = assert_ok_json(
        &run_ro(ws, h, &["behavior", "list", "--status", "defect", "--json"]),
        "behavior list defect after migration",
    );
    assert_eq!(defs["behaviors"].as_array().unwrap().len(), 1);
    assert_eq!(defs["behaviors"][0]["behavior_id"], "B-CLI-DEF");

    // Pin converted configs with CON-01 proof and execute real CLI commands against migrated configs!
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &["authority", "keygen", "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json"],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority", "enable-regulated", "--approver-id", "rodney", "--role", "lead",
                "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "enable regulated",
    );

    for (kind, path) in [
        ("models", ".ro/models.json"),
        ("tests", ".ro/tests.json"),
        ("certification", ".ro/certification.json"),
    ] {
        let dig = assert_ok_json(
            &run_ro(ws, h, &["config", "digest", "--kind", kind, "--path", path, "--json"]),
            &format!("digest {kind}"),
        );
        let sha = dig["sha256"].as_str().unwrap();
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority", "sign-action", "--action", "config.pin", "--subject", kind,
                    "--payload", sha, "--key-id", "rodney", "--approver", "rodney", "--role", "lead",
                    "--passphrase-env", "RO_TEST_PASS", "--json",
                ],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {kind}"),
        );
        let proof_json = serde_json::to_string(&sig["proof"]).unwrap();
        assert_ok_json(
            &run_ro(
                ws,
                h,
                &["config", "pin", "--kind", kind, "--path", path, "--proof-json", &proof_json, "--json"],
            ),
            &format!("pin {kind}"),
        );
    }

    // Real CLI commands accept the migrated configs!
    let models_out = assert_ok_json(&run_ro(ws, h, &["models", "list", "--json"]), "models list migrated");
    assert_eq!(models_out["rungs"].as_array().unwrap().len(), 3);
    assert_eq!(models_out["rungs"][0]["endpoint"], "http://127.0.0.1:8080/v1");

    let test_out = assert_ok_json(
        &run_ro(ws, h, &["test", "run", "--goal", "GOAL-CLI-MIG", "--json"]),
        "test run migrated",
    );
    assert_eq!(test_out["run"]["passed"], true);

    let cert_brief = assert_ok_json(
        &run_ro(ws, h, &["certify", "brief", "--goal", "GOAL-CLI-MIG", "--json"]),
        "certify brief migrated",
    );
    assert_eq!(cert_brief["command"], "certify.brief");

    // Unrecognized top-level .gdd certification mode and unknown graph node type fail closed with migration_source_invalid
    let bad = TempDir::new().unwrap();
    fs::create_dir_all(bad.path().join(".gdd")).unwrap();
    write_json(&bad.path().join(".gdd/certification.json"), &json!({ "mode": "bogus" }));
    assert_err_json(
        &run_ro(bad.path(), h, &["migrate-from-gdd", "--json"]),
        "migration_source_invalid",
        "bad certification mode refused",
    );

    let bad_node = TempDir::new().unwrap();
    fs::create_dir_all(bad_node.path().join(".gdd/goals/GOAL-BAD")).unwrap();
    write_json(
        &bad_node.path().join(".gdd/goals/GOAL-BAD/goal.json"),
        &json!({ "id": "GOAL-BAD", "status": "active", "outcomes": ["O-1"] }),
    );
    write_json(
        &bad_node.path().join(".gdd/goals/GOAL-BAD/graph.json"),
        &json!({
            "goal_id": "GOAL-BAD",
            "nodes": [
                { "id": "GOAL-BAD", "type": "goal", "title": "Bad", "status": "active" },
                { "id": "UNK-1", "type": "mystery_node", "title": "Unknown" }
            ]
        }),
    );
    assert_err_json(
        &run_ro(bad_node.path(), h, &["migrate-from-gdd", "--json"]),
        "migration_source_invalid",
        "unknown graph node type refused",
    );

    let bad_cert_cmd = TempDir::new().unwrap();
    fs::create_dir_all(bad_cert_cmd.path().join(".gdd")).unwrap();
    write_json(
        &bad_cert_cmd.path().join(".gdd/certification.json"),
        &json!({ "schema_version": "1.0", "mode": "command", "command": [42, ""] }),
    );
    assert_err_json(
        &run_ro(bad_cert_cmd.path(), h, &["migrate-from-gdd", "--json"]),
        "migration_source_invalid",
        "malformed certification command array refused",
    );
}

// verifies: B-945b55cd, B-e329adf1
#[test]
fn batch_2a_slice_1_behavior_governance_and_conflict_gates_e2e() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = dir.path();
    let h = home.path();

    // Non-git workspace first: initialize repo, confirm AREA-1 and O-1/O-2, add B-1, check non-git acknowledge refusal.
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
    fs::write(ws.join("src/b.rs"), "// verifies: B-1, B-2\n// governs: B-2\npub fn b() {}\n").unwrap();

    assert_ok_json(&run_ro(ws, h, &["init", "--name", "s1-e2e", "--json"]), "init");
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "enable regulated",
    );

    let sign_con01 = |action: &str, subject: &str, payload: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    payload,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--role",
                    "lead",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {action}"),
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };

    assert_ok_json(
        &run_ro(ws, h, &["area", "add", "--id", "AREA-1", "--name", "Core", "--description", "Core", "--json"]),
        "area add",
    );
    let area_proof = sign_con01("area.confirm", "AREA-1", "AREA-1");
    assert_ok_json(
        &run_ro(ws, h, &["area", "confirm", "--id", "AREA-1", "--actor", "agent", "--proof-json", &area_proof, "--json"]),
        "area confirm",
    );

    for oid in ["O-1", "O-2"] {
        assert_ok_json(
            &run_ro(ws, h, &["outcome", "add", "--id", oid, "--area", "AREA-1", "--statement", &format!("Outcome {oid}"), "--json"]),
            "outcome add",
        );
        let op = sign_con01("outcome.confirm", oid, oid);
        assert_ok_json(
            &run_ro(ws, h, &["outcome", "confirm", "--id", oid, "--actor", "agent", "--proof-json", &op, "--json"]),
            "outcome confirm",
        );
    }
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-UNCONF", "--area", "AREA-1", "--statement", "Proposed only", "--json"]),
        "outcome add proposed",
    );

    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-1", "--outcome", "O-1", "--statement", "Original rule", "--applies-to", "src/a.rs", "--json"]),
        "behavior add B-1",
    );
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-2", "--outcome", "O-2", "--statement", "Second rule", "--applies-to", "src/b.rs", "--json"]),
        "behavior add B-2",
    );

    // Non-git acknowledge fails closed with invalid_state_transition; empty why fails invalid_argument
    assert_err_json(
        &run_ro(ws, h, &["behavior", "acknowledge", "--id", "B-1", "--why", "re-anchored", "--json"]),
        "invalid_state_transition",
        "non-git acknowledge refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "acknowledge", "--id", "B-1", "--why", "  ", "--json"]),
        "invalid_argument",
        "empty acknowledge why refused",
    );

    // Initialize git repo and commit cleanly
    let run_git = |args: &[&str]| -> String {
        let out = Command::new("git")
            .args(args)
            .current_dir(ws)
            .output()
            .expect("git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    run_git(&["init"]);
    run_git(&["config", "user.email", "tester@example.com"]);
    run_git(&["config", "user.name", "E2E Tester"]);
    run_git(&["add", "-A"]);
    run_git(&["commit", "-m", "initial"]);
    let head = run_git(&["rev-parse", "--verify", "HEAD"]);

    // Git-backed acknowledge succeeds and records exact HEAD SHA
    let ack_out = assert_ok_json(
        &run_ro(ws, h, &["behavior", "acknowledge", "--id", "B-1", "--why", "checked against src/a.rs", "--json"]),
        "behavior acknowledge",
    );
    assert_eq!(ack_out["behavior"]["last_acknowledged"]["commit_sha"], head);
    assert_eq!(
        ack_out["behavior"]["last_acknowledged"]["reason"],
        "checked against src/a.rs"
    );

    // Amend B-1 multi-outcome supports & statement, verifying ro behavior list --outcome O-2 returns B-1
    let amend_out = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "amend",
                "--id",
                "B-1",
                "--statement",
                "Amended rule",
                "--supports",
                "O-1",
                "--supports",
                "O-2",
                "--applies-to",
                "src/a.rs",
                "--json",
            ],
        ),
        "behavior amend",
    );
    assert_eq!(amend_out["behavior"]["statement"], "Amended rule");
    assert_eq!(amend_out["behavior"]["supports"], json!(["O-1", "O-2"]));
    let list_o2 = assert_ok_json(
        &run_ro(ws, h, &["behavior", "list", "--outcome", "O-2", "--json"]),
        "behavior list --outcome O-2",
    );
    assert_eq!(list_o2["behaviors"].as_array().unwrap().len(), 2);

    // Amend error contracts (not_found, invalid_argument on unconfirmed/dropped primary/unknown conflict, path_outside_workspace)
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-MISSING", "--statement", "x", "--json"]),
        "not_found",
        "amend missing",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--supports", "O-1", "--supports", "O-UNCONF", "--json"]),
        "invalid_argument",
        "amend unconfirmed outcome refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--supports", "O-2", "--json"]),
        "invalid_argument",
        "amend dropping primary outcome refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--resolves-conflict", "CONF-9999", "--json"]),
        "invalid_argument",
        "amend unknown conflict refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--applies-to", "{src/a.rs,../escape.rs}", "--json"]),
        "path_outside_workspace",
        "amend brace escape refused",
    );
    // FIND-0004 regressions: leading ./ and ~user escapes fail closed across add/amend/relocate
    for esc in ["./C:/Windows/win.ini", "./{/etc/passwd,src/a.rs}", "~root/secret.rs", "{src/a.rs,~root/secret.rs}"] {
        assert_err_json(
            &run_ro(ws, h, &["behavior", "add", "--id", "B-ESC", "--outcome", "O-1", "--statement", "x", "--applies-to", esc, "--json"]),
            "path_outside_workspace",
            "add escape refused",
        );
        assert_err_json(
            &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--applies-to", esc, "--json"]),
            "path_outside_workspace",
            "amend escape refused",
        );
        assert_err_json(
            &run_ro(ws, h, &["behavior", "relocate", "--id", "B-1", "--to", esc, "--json"]),
            "path_outside_workspace",
            "relocate escape refused",
        );
    }

    // Relocate B-1: zero-match & escaping refused; valid glob succeeds
    assert_err_json(
        &run_ro(ws, h, &["behavior", "relocate", "--id", "B-1", "--to", "src/nonexistent.rs", "--json"]),
        "invalid_argument",
        "relocate zero-match refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "relocate", "--id", "B-1", "--to", "../escape.rs", "--json"]),
        "path_outside_workspace",
        "relocate escape refused",
    );
    let reloc_out = assert_ok_json(
        &run_ro(ws, h, &["behavior", "relocate", "--id", "B-1", "--to", "src/a.rs", "--json"]),
        "behavior relocate",
    );
    assert_eq!(reloc_out["behavior"]["applies_to"], json!(["src/a.rs"]));

    // Rule 17 unrecognized subcommand and conflict kind
    assert_err_json(
        &run_ro(ws, h, &["behavior", "bogus", "--json"]),
        "invalid_argument",
        "unrecognized behavior subcommand",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "report-conflict", "--id", "B-1", "--against", "B-2", "--kind", "overlap", "--why", "bad kind", "--json"]),
        "invalid_argument",
        "unrecognized conflict kind",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "report-conflict", "--id", "B-1", "--against", "B-1", "--kind", "duplicate", "--why", "self", "--json"]),
        "invalid_argument",
        "self conflict refused",
    );

    // Create goal, complete anchored work, record clean test + certification
    assert_ok_json(
        &run_ro(ws, h, &["goal", "create", "--id", "GOAL-E2E-C", "--title", "Conflict E2E", "--outcome", "O-1", "--provenance", "unlinked", "--owner", "rodney", "--break-glass-reason", "e2e", "--json"]),
        "goal create",
    );
    let w_out = assert_ok_json(
        &run_ro(ws, h, &["work", "add", "--goal", "GOAL-E2E-C", "--title", "Impl", "--path", "src/a.rs", "--json"]),
        "work add",
    );
    let wid = w_out["work"]["id"].as_str().unwrap().to_string();
    assert_ok_json(
        &run_ro(ws, h, &["work", "start", "--goal", "GOAL-E2E-C", "--node", &wid, "--json"]),
        "work start",
    );
    assert_ok_json(
        &run_ro(ws, h, &["work", "done", "--goal", "GOAL-E2E-C", "--node", &wid, "--changed", "src/a.rs", "--changed", "src/b.rs", "--json"]),
        "work done",
    );
    // Pin .ro/tests.json before clean git commit for ro test run
    let ro_cmd_exe = staged_ro_bin(h).to_string_lossy().to_string();
    write_json(
        &ws.join(".ro/tests.json"),
        &json!({
            "schema_version": "1.0",
            "command": [ro_cmd_exe, "version"]
        }),
    );
    let digest_resp = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"],
        ),
        "config digest tests",
    );
    let pin_proof = sign_con01("config.pin", "tests", digest_resp["sha256"].as_str().unwrap());
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["config", "pin", "--kind", "tests", "--path", ".ro/tests.json", "--actor", "agent", "--proof-json", &pin_proof, "--json"],
        ),
        "config pin tests",
    );
    fs::write(
        ws.join(".gitignore"),
        ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n",
    )
    .unwrap();
    run_git(&["add", "-A"]);
    run_git(&["commit", "-m", "goal created"]);
    assert_ok_json(
        &run_ro(ws, h, &["test", "run", "--goal", "GOAL-E2E-C", "--json"]),
        "test run",
    );
    run_git(&["add", "-A"]);
    run_git(&["commit", "-m", "record test run"]);
    let cert_proof = sign_con01("certify.record", "GOAL-E2E-C", "Pass:clean");
    assert_ok_json(
        &run_ro(ws, h, &["certify", "record", "--goal", "GOAL-E2E-C", "--verdict", "pass", "--summary", "clean", "--actor", "certifier", "--proof-json", &cert_proof, "--json"]),
        "certify record",
    );

    // Report conflict: visible in behavior list & acceptance report, blocks audit and close
    let conf_out = assert_ok_json(
        &run_ro(ws, h, &["behavior", "report-conflict", "--id", "B-1", "--against", "B-2", "--kind", "contradiction", "--why", "Clashing specs", "--json"]),
        "report-conflict",
    );
    let conf_id = conf_out["conflict"]["id"].as_str().unwrap().to_string();
    let blist = assert_ok_json(&run_ro(ws, h, &["behavior", "list", "--json"]), "behavior list conflict");
    assert_eq!(blist["active_conflicts"].as_array().unwrap().len(), 1);
    assert_ok_human(
        &run_ro(ws, h, &["behavior", "list"]),
        &["Active conflicts:", &conf_id],
        "behavior list conflict human",
    );

    let acc_out = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-E2E-C", "--json"]),
        "acceptance-report during conflict",
    );
    assert!(acc_out["report"]["markdown"]
        .as_str()
        .unwrap()
        .contains("## Active Behavior Conflicts"));

    let audit_fail = assert_err_json(
        &run_ro(ws, h, &["audit", "--goal", "GOAL-E2E-C", "--json"]),
        "audit_failed",
        "audit during conflict",
    );
    assert!(audit_fail["error"]["reasons"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r.as_str().unwrap_or("").contains(&conf_id)));
    assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-E2E-C", "--json"]),
        "close_gate_refused",
        "goal close refused during conflict",
    );

    // Resolve conflict via amend, verify goal closes cleanly
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-2", "--resolves-conflict", &conf_id, "--json"]),
        "amend resolves conflict",
    );
    let blist_clear = assert_ok_json(&run_ro(ws, h, &["behavior", "list", "--json"]), "behavior list cleared");
    assert!(blist_clear["active_conflicts"].as_array().unwrap().is_empty());
    assert_ok_json(&run_ro(ws, h, &["goal", "close", "--goal", "GOAL-E2E-C", "--json"]), "goal close after conflict resolve");

    // Additional FIND-0003 error codes: empty statement, missing/duplicate supports, multi-glob zero-match
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--statement", "   ", "--json"]),
        "invalid_argument",
        "amend empty statement refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--supports", "O-1", "--supports", "O-MISSING", "--json"]),
        "invalid_argument",
        "amend missing outcome refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--supports", "O-1", "--supports", "O-1", "--json"]),
        "invalid_argument",
        "amend duplicate outcome refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "relocate", "--id", "B-1", "--to", "src/a.rs", "--to", "src/no_such_match.rs", "--json"]),
        "invalid_argument",
        "relocate partial zero-match multi-glob refused",
    );

    // Additional FIND-0001 CLI Defect behavior parity + FIND-0002 retire-based close unblock
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-DEF", "--outcome", "O-2", "--statement", "Defect rule", "--applies-to", "src/b.rs", "--json"]),
        "add B-DEF",
    );
    let def_path = ws.join(".ro/behaviors/B-DEF.json");
    let mut def_json: Value = serde_json::from_str(&fs::read_to_string(&def_path).unwrap()).unwrap();
    def_json["status"] = json!("defect");
    fs::write(&def_path, serde_json::to_vec_pretty(&def_json).unwrap()).unwrap();
    let def_amend = assert_ok_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-DEF", "--statement", "Amended defect rule", "--json"]),
        "amend Defect CLI",
    );
    assert_eq!(def_amend["behavior"]["status"], "defect");
    let def_reloc = assert_ok_json(
        &run_ro(ws, h, &["behavior", "relocate", "--id", "B-DEF", "--to", "src/b.rs", "--json"]),
        "relocate Defect CLI",
    );
    assert_eq!(def_reloc["behavior"]["status"], "defect");
    let latest_head = run_git(&["rev-parse", "--verify", "HEAD"]);
    let def_ack = assert_ok_json(
        &run_ro(ws, h, &["behavior", "acknowledge", "--id", "B-DEF", "--why", "defect reviewed", "--json"]),
        "acknowledge Defect CLI",
    );
    assert_eq!(def_ack["behavior"]["status"], "defect");
    assert_eq!(def_ack["behavior"]["last_acknowledged"]["commit_sha"], latest_head);
    let conf2_out = assert_ok_json(
        &run_ro(ws, h, &["behavior", "report-conflict", "--id", "B-1", "--against", "B-DEF", "--kind", "duplicate", "--why", "Duplicate with defect", "--json"]),
        "report-conflict against Defect CLI",
    );
    let conf2_id = conf2_out["conflict"]["id"].as_str().unwrap().to_string();
    assert!(conf2_id != conf_id);
    // Retiring B-DEF clears conf2 cleanly and leaves acceptance report conflict-free!
    let retire_def_proof = sign_con01("behavior.retire", "B-DEF", "obsolete defect behavior");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "retire",
                "--id",
                "B-DEF",
                "--why",
                "obsolete defect behavior",
                "--proof-json",
                &retire_def_proof,
                "--json",
            ],
        ),
        "retire B-DEF",
    );
    let blist_after_def = assert_ok_json(&run_ro(ws, h, &["behavior", "list", "--json"]), "list after B-DEF retire");
    assert!(blist_after_def["active_conflicts"].as_array().unwrap().is_empty());

    // Retired behavior refuses amend, relocate, acknowledge, report-conflict
    let retire_b2_proof = sign_con01("behavior.retire", "B-2", "retired in test");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "retire",
                "--id",
                "B-2",
                "--why",
                "retired in test",
                "--proof-json",
                &retire_b2_proof,
                "--json",
            ],
        ),
        "retire B-2",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-2", "--statement", "no", "--json"]),
        "invalid_state_transition",
        "amend retired refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "relocate", "--id", "B-2", "--to", "src/b.rs", "--json"]),
        "invalid_state_transition",
        "relocate retired refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "acknowledge", "--id", "B-2", "--why", "no", "--json"]),
        "invalid_state_transition",
        "acknowledge retired refused",
    );
    assert_err_json(
        &run_ro(ws, h, &["behavior", "report-conflict", "--id", "B-1", "--against", "B-2", "--kind", "duplicate", "--why", "no", "--json"]),
        "invalid_state_transition",
        "report-conflict against retired refused",
    );
}

#[test]
fn batch_2a_slice_2_detached_close_check_and_attempts_e2e() {
    fn snapshot_ro_dir(ro_dir: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
        fn walk(base: &Path, cur: &Path, out: &mut std::collections::BTreeMap<String, Vec<u8>>) {
            let Ok(entries) = fs::read_dir(cur) else {
                return;
            };
            for e in entries.flatten() {
                let p = e.path();
                let rel = p
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if p.is_dir() {
                    out.insert(format!("dir:{rel}"), Vec::new());
                    walk(base, &p, out);
                } else {
                    out.insert(format!("file:{rel}"), fs::read(&p).unwrap_or_default());
                }
            }
        }
        let mut out = std::collections::BTreeMap::new();
        walk(ro_dir, ro_dir, &mut out);
        out
    }

    let tmp = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = tmp.path();
    let h = home.path();

    let run_git = |args: &[&str]| -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(ws)
            .output()
            .expect("git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };

    run_git(&["init"]);
    run_git(&["config", "user.email", "tester@example.com"]);
    run_git(&["config", "user.name", "Slice2 E2E"]);
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::create_dir_all(ws.join("tests")).unwrap();
    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
    fs::write(ws.join("tests/a_test.rs"), "// verifies: B-1\n").unwrap();

    assert_ok_json(&run_ro(ws, h, &["init", "--name", "slice2", "--json"]), "init");
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "authority keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "authority enable-regulated",
    );
    let sign_con01 = |action: &str, subject: &str, payload: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    payload,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--role",
                    "lead",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {action} {subject}"),
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };

    assert_ok_json(
        &run_ro(ws, h, &["area", "add", "--id", "AREA-1", "--name", "Core", "--description", "Core", "--json"]),
        "area add",
    );
    let area_proof = sign_con01("area.confirm", "AREA-1", "AREA-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "area",
                "confirm",
                "--id",
                "AREA-1",
                "--actor",
                "agent",
                "--proof-json",
                &area_proof,
                "--json",
            ],
        ),
        "area confirm",
    );
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-1", "--area", "AREA-1", "--statement", "Slice2 outcome", "--json"]),
        "outcome add",
    );
    let outcome_proof = sign_con01("outcome.confirm", "O-1", "O-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "confirm",
                "--id",
                "O-1",
                "--actor",
                "agent",
                "--proof-json",
                &outcome_proof,
                "--json",
            ],
        ),
        "outcome confirm",
    );
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-1", "--outcome", "O-1", "--statement", "Anchored code", "--applies-to", "src/*.rs", "--json"]),
        "behavior add",
    );
    assert_ok_json(
        &run_ro(ws, h, &["goal", "create", "--id", "GOAL-1", "--title", "Detached check goal", "--outcome", "O-1", "--provenance", "unlinked", "--owner", "rodney", "--break-glass-reason", "e2e", "--criterion", "Criterion 1", "--json"]),
        "goal create",
    );
    let w_out = assert_ok_json(
        &run_ro(ws, h, &["work", "add", "--goal", "GOAL-1", "--title", "Work 1", "--kind", "implement", "--capability", "implement", "--json"]),
        "work add",
    );
    let wid = w_out["work"]["id"].as_str().unwrap().to_string();
    assert_ok_json(&run_ro(ws, h, &["work", "start", "--goal", "GOAL-1", "--node", &wid, "--json"]), "work start");
    assert_ok_json(&run_ro(ws, h, &["work", "done", "--goal", "GOAL-1", "--node", &wid, "--changed", "src/a.rs", "--json"]), "work done");

    let ro_cmd_exe = staged_ro_bin(h).to_string_lossy().to_string();
    write_json(
        &ws.join(".ro/tests.json"),
        &json!({
            "schema_version": "1.0",
            "command": [ro_cmd_exe, "version"]
        }),
    );
    let digest_resp = assert_ok_json(
        &run_ro(ws, h, &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"]),
        "config digest tests",
    );
    let pin_proof = sign_con01("config.pin", "tests", digest_resp["sha256"].as_str().unwrap());
    assert_ok_json(
        &run_ro(ws, h, &["config", "pin", "--kind", "tests", "--path", ".ro/tests.json", "--actor", "agent", "--proof-json", &pin_proof, "--json"]),
        "config pin tests",
    );
    assert_ok_json(
        &run_ro(ws, h, &["test", "register", "--goal", "GOAL-1", "--pattern", "tests/*.rs", "--covers", "B-1", "--json", "--", &ro_cmd_exe, "version"]),
        "test register",
    );
    fs::write(
        ws.join(".gitignore"),
        ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n",
    )
    .unwrap();

    // 1. Failing close gate on GOAL-1 writes attempt receipt #1 (preserving reasons & attempt_record)
    let fail_close = run_ro(ws, h, &["goal", "close", "--goal", "GOAL-1", "--json"]);
    let fail_err = assert_err_json(&fail_close, "close_gate_refused", "close gate refused writes receipt");
    assert!(!fail_err["error"]["reasons"].as_array().unwrap().is_empty());
    let rec1 = &fail_err["error"]["details"]["attempt_record"];
    assert_eq!(rec1["outcome"], "refused");
    assert_eq!(rec1["error_code"], "close_gate_refused");
    let rec1_id = rec1["attempt_id"].as_str().unwrap().to_string();
    assert!(ws.join(format!(".ro/close-attempts/{rec1_id}.json")).is_file());

    // Missing goal fails not_found with ZERO new close-attempts
    let missing_close = run_ro(ws, h, &["close", "--goal", "GOAL-MISSING", "--json"]);
    assert_err_json(&missing_close, "not_found", "missing goal refuses not_found");
    let attempts_dir = ws.join(".ro/close-attempts");
    assert_eq!(fs::read_dir(&attempts_dir).unwrap().count(), 1);

    // 2. Commit code & record clean passing test + certification pinned to committed SHA
    run_git(&["add", "-A"]);
    run_git(&["commit", "-m", "commit rev_pass"]);
    let rev_pass = run_git(&["rev-parse", "--verify", "HEAD"]);
    assert_ok_json(
        &run_ro(ws, h, &["test", "run", "--goal", "GOAL-1", "--json"]),
        "test run",
    );
    assert_ok_json(
        &run_ro(ws, h, &["evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "slice2 criterion covered", "--json"]),
        "evidence record SC-0001",
    );
    run_git(&["add", "-A"]);
    run_git(&["commit", "-m", "commit test run"]);
    let cert_proof = sign_con01("certify.record", "GOAL-1", "Pass:clean");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "certify",
                "record",
                "--goal",
                "GOAL-1",
                "--verdict",
                "pass",
                "--summary",
                "clean",
                "--actor",
                "certifier",
                "--proof-json",
                &cert_proof,
                "--json",
            ],
        ),
        "certify record",
    );
    run_git(&["add", "-A"]);
    run_git(&["commit", "-m", "commit rev_attested"]);
    let rev_attested = run_git(&["rev-parse", "--verify", "HEAD"]);

    // Verify --head checks `<REV>`'s committed `.ro/` rather than caller's later `.ro/`:
    // Checking `rev_pass` (before test/cert records were added) sees no test/cert records -> fails.
    let old_rev_out = run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--head", &rev_pass, "--json"]);
    assert_eq!(old_rev_out.status.code(), Some(1));
    let old_rev_j: Value = serde_json::from_str(&String::from_utf8_lossy(&old_rev_out.stdout)).unwrap();
    assert_eq!(old_rev_j["passed"], false);
    assert!(old_rev_j["structured_issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["category"] == "test" && i["message"].as_str().unwrap().contains("no clean passing targeted test run")));

    // `rev_attested` (where only `.ro/` commits sit on top of `rev_pass` and `certify` HEAD) PASSES detached `--head`!
    let attested_ok = assert_ok_json(
        &run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--head", &rev_attested, "--json"]),
        "close-check --head rev_attested pass",
    );
    assert_eq!(attested_ok["passed"], true);
    assert_eq!(attested_ok["head"], rev_attested);

    // Adding a code commit on a temporary branch `stale-code` (without re-running test/cert) fails `--head stale-code` while `--head rev_attested` keeps passing!
    run_git(&["checkout", "-b", "stale-code"]);
    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() { /* modified */ }\n").unwrap();
    run_git(&["add", "src/a.rs"]);
    run_git(&["commit", "-m", "stale code edit"]);
    let rev_stale = run_git(&["rev-parse", "--verify", "HEAD"]);
    let stale_out = run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--head", &rev_stale, "--json"]);
    assert_eq!(stale_out.status.code(), Some(1));
    let stale_j: Value = serde_json::from_str(&String::from_utf8_lossy(&stale_out.stdout)).unwrap();
    assert_eq!(stale_j["passed"], false);
    assert!(stale_j["structured_issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["category"] == "test" && i["message"].as_str().unwrap().contains("does not match target head")));
    // Return to clean `rev_attested` before working-tree checks
    run_git(&["checkout", "-"]);
    run_git(&["branch", "-D", "stale-code"]);

    // Check working-tree read-only check WITH ro-index.sqlite and .store.lock deleted:
    for f in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm", ".store.lock"] {
        let p = ws.join(".ro").join(f);
        if p.exists() {
            fs::remove_file(p).unwrap();
        }
    }
    let ro_snap_before = snapshot_ro_dir(&ws.join(".ro"));
    let wt_before = run_git(&["worktree", "list", "--porcelain"]);
    let status_before = run_git(&["status", "--porcelain=v1"]);

    let cc_pass = assert_ok_json(
        &run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--json"]),
        "close-check pass read-only",
    );
    assert_eq!(cc_pass["passed"], true);
    assert!(!ws.join(".ro/ro-index.sqlite").exists(), "must not create sqlite index");
    assert!(!ws.join(".ro/.store.lock").exists(), "must not create .store.lock");
    assert_eq!(snapshot_ro_dir(&ws.join(".ro")), ro_snap_before);

    // Invalid & dash-prefixed --head fail closed (invalid_argument) and leave git state unchanged!
    for bad_rev in ["-bad", "--upload-pack=evil", "", "deadbeef00000000"] {
        let bad = run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--head", bad_rev, "--json"]);
        assert_err_json(&bad, "invalid_argument", &format!("bad head {bad_rev}"));
        assert_eq!(run_git(&["worktree", "list", "--porcelain"]), wt_before);
        assert_eq!(run_git(&["status", "--porcelain=v1"]), status_before);
        assert_eq!(snapshot_ro_dir(&ws.join(".ro")), ro_snap_before);
    }

    // Rule 17 invalid --goal traversal on close-attempts refuses invalid_argument without mutations
    assert_err_json(
        &run_ro(ws, h, &["close-attempts", "--goal", "../escape", "--json"]),
        "invalid_argument",
        "close-attempts invalid goal id",
    );

    // Non-git temp workspace with --head fails closed with invalid_argument
    let nongit = TempDir::new().unwrap();
    assert_ok_json(&run_ro(nongit.path(), h, &["init", "--name", "ng", "--json"]), "init nongit");
    assert_err_json(
        &run_ro(nongit.path(), h, &["close-check", "--goal", "GOAL-1", "--head", "HEAD", "--json"]),
        "invalid_argument",
        "non-git --head fails closed",
    );

    // Dirty workspace fails close-check
    fs::write(ws.join("src/untracked.rs"), "pub fn dirty() {}\n").unwrap();
    let cc_dirty = run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--json"]);
    assert_eq!(cc_dirty.status.code(), Some(1));
    let dirty_j: Value = serde_json::from_str(&String::from_utf8_lossy(&cc_dirty.stdout)).unwrap();
    assert_eq!(dirty_j["passed"], false);
    assert!(dirty_j["structured_issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["category"] == "git_hygiene"));

    // Clean untracked file, add active behavior conflict to verify close-check blocks on conflicts too, then clear & close!
    fs::remove_file(ws.join("src/untracked.rs")).unwrap();
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-2", "--outcome", "O-1", "--statement", "Second behavior", "--applies-to", "src/a.rs", "--json"]),
        "add B-2",
    );
    let conf_out = assert_ok_json(
        &run_ro(ws, h, &["behavior", "report-conflict", "--id", "B-1", "--against", "B-2", "--kind", "duplicate", "--why", "Overlap", "--json"]),
        "report conflict",
    );
    let conf_id = conf_out["conflict"]["id"].as_str().unwrap().to_string();
    let cc_conf = run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--json"]);
    assert_eq!(cc_conf.status.code(), Some(1));
    let cc_conf_j: Value = serde_json::from_str(&String::from_utf8_lossy(&cc_conf.stdout)).unwrap();
    assert_eq!(cc_conf_j["passed"], false);
    assert!(cc_conf_j["structured_issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["category"] == "conflict"));
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "amend", "--id", "B-1", "--resolves-conflict", &conf_id, "--json"]),
        "resolve conflict",
    );
    let retire_b2_close_proof = sign_con01("behavior.retire", "B-2", "superseded before close");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior",
                "retire",
                "--id",
                "B-2",
                "--why",
                "superseded before close",
                "--proof-json",
                &retire_b2_close_proof,
                "--json",
            ],
        ),
        "retire B-2",
    );
    let pass_close = assert_ok_json(
        &run_ro(ws, h, &["close", "--goal", "GOAL-1", "--json"]),
        "ro close pass",
    );
    assert_eq!(pass_close["goal"]["status"], "satisfied");
    assert_eq!(pass_close["attempt_record"]["outcome"], "passed");

    let retry_close = run_ro(ws, h, &["goal", "close", "--goal", "GOAL-1", "--json"]);
    let retry_err = assert_err_json(&retry_close, "invalid_state_transition", "reclose refused");
    assert_eq!(
        retry_err["error"]["details"]["attempt_record"]["error_code"],
        "invalid_state_transition"
    );

    // Delete sqlite index + locks again and verify `ro close-attempts` lists all 3 receipts chronologically in read-only mode
    for f in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm", ".store.lock"] {
        let p = ws.join(".ro").join(f);
        if p.exists() {
            fs::remove_file(p).unwrap();
        }
    }
    let ro_after_close = snapshot_ro_dir(&ws.join(".ro"));
    let list_out = assert_ok_json(
        &run_ro(ws, h, &["close-attempts", "--goal", "GOAL-1", "--json"]),
        "close-attempts list",
    );
    let attempts = list_out["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 3);
    assert_eq!(attempts[0]["outcome"], "refused");
    assert_eq!(attempts[0]["error_code"], "close_gate_refused");
    assert_eq!(attempts[1]["outcome"], "passed");
    assert_eq!(attempts[2]["outcome"], "refused");
    assert_eq!(attempts[2]["error_code"], "invalid_state_transition");
    assert!(!ws.join(".ro/ro-index.sqlite").exists());
    assert_eq!(snapshot_ro_dir(&ws.join(".ro")), ro_after_close);
    assert_eq!(run_git(&["worktree", "list", "--porcelain"]), wt_before);

    // FIND-0004 regression: pre-existing stale/prunable worktree entry must remain untouched
    // across both passing and failing `close-check --head` calls (never run global `git worktree prune`).
    let stale_parent = TempDir::new().expect("stale wt parent");
    let stale_wt_path = stale_parent.path().join("preexisting-stale-wt");
    run_git(&[
        "worktree",
        "add",
        "--detach",
        &stale_wt_path.to_string_lossy(),
        &rev_attested,
    ]);
    fs::remove_dir_all(&stale_wt_path).unwrap();
    let wt_with_stale = run_git(&["worktree", "list", "--porcelain"]);
    assert!(
        wt_with_stale.contains("prunable"),
        "expected prunable entry before close-check: {wt_with_stale}"
    );
    let _ = run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--head", &rev_attested, "--json"]);
    assert_eq!(
        run_git(&["worktree", "list", "--porcelain"]),
        wt_with_stale,
        "FIND-0004: close-check --head pass must preserve caller stale worktree entries"
    );
    let missing_head_err = run_ro(ws, h, &["close-check", "--goal", "GOAL-MISSING", "--head", &rev_attested, "--json"]);
    assert_err_json(&missing_head_err, "not_found", "missing goal on --head");
    assert_eq!(
        run_git(&["worktree", "list", "--porcelain"]),
        wt_with_stale,
        "FIND-0004: close-check --head error must preserve caller stale worktree entries"
    );
}

// verifies: B-f8c74d39, B-7e012129, B-e329adf1, B-1c3cce70, B-0bf8e637, B-29645faa
#[test]
fn batch_2a_slice_3_evidence_findings_and_work_lifecycle_e2e() {
    let tmp = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let ws = tmp.path();
    let h = home.path();

    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(
        ws.join("src/a.rs"),
        "// governs: B-1\n// verifies: B-1\npub fn a() {}\n",
    )
    .unwrap();

    assert_ok_json(&run_ro(ws, h, &["init", "--name", "slice3", "--json"]), "init");
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "authority keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "authority enable-regulated",
    );
    let sign_con01 = |action: &str, subject: &str, payload: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    payload,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--role",
                    "lead",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {action} {subject}"),
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };

    assert_ok_json(
        &run_ro(ws, h, &["area", "add", "--id", "AREA-1", "--name", "Core", "--description", "Core", "--json"]),
        "area add",
    );
    let area_proof = sign_con01("area.confirm", "AREA-1", "AREA-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "area",
                "confirm",
                "--id",
                "AREA-1",
                "--actor",
                "agent",
                "--proof-json",
                &area_proof,
                "--json",
            ],
        ),
        "area confirm",
    );
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-1", "--area", "AREA-1", "--statement", "Slice3 outcome", "--json"]),
        "outcome add",
    );
    let outcome_proof = sign_con01("outcome.confirm", "O-1", "O-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "outcome",
                "confirm",
                "--id",
                "O-1",
                "--actor",
                "agent",
                "--proof-json",
                &outcome_proof,
                "--json",
            ],
        ),
        "outcome confirm",
    );
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-1", "--outcome", "O-1", "--statement", "Anchored code", "--applies-to", "src/*.rs", "--json"]),
        "behavior add",
    );
    for gid in ["GOAL-1", "GOAL-2"] {
        assert_ok_json(
            &run_ro(ws, h, &["goal", "create", "--id", gid, "--title", gid, "--outcome", "O-1", "--provenance", "unlinked", "--owner", "rodney", "--break-glass-reason", "e2e", "--criterion", "Criterion 1", "--json"]),
            "goal create",
        );
    }

    // Rule 17: unrecognized subcommands and invalid flag combinations refuse cleanly.
    assert_err_json(&run_ro(ws, h, &["work", "bogus", "--goal", "GOAL-1", "--json"]), "invalid_argument", "work bogus");
    assert_err_json(&run_ro(ws, h, &["evidence", "bogus", "--goal", "GOAL-1", "--json"]), "invalid_argument", "evidence bogus");
    assert_err_json(&run_ro(ws, h, &["finding", "bogus", "--goal", "GOAL-1", "--json"]), "invalid_argument", "finding bogus");
    assert_err_json(&run_ro(ws, h, &["work", "add", "--goal", "GOAL-1", "--title", "Bad", "--retry-limit", "0", "--json"]), "invalid_argument", "retry limit 0");

    // 1. Work lifecycle: block, unblock, fail, retry (with retry_limit=1), supersede --by, done
    let w1_add = assert_ok_json(
        &run_ro(ws, h, &["work", "add", "--goal", "GOAL-1", "--title", "Work 1", "--retry-limit", "1", "--json"]),
        "work add w1",
    );
    let w1 = w1_add["work"]["id"].as_str().unwrap().to_string();
    assert_eq!(w1_add["work"]["retry_limit"].as_u64(), Some(1));

    let blocked = assert_ok_json(
        &run_ro(ws, h, &["work", "block", "--goal", "GOAL-1", "--node", &w1, "--why", "waiting", "--json"]),
        "work block",
    );
    assert_eq!(blocked["work"]["status"].as_str(), Some("blocked"));
    assert_err_json(
        &run_ro(ws, h, &["work", "start", "--goal", "GOAL-1", "--node", &w1, "--json"]),
        "invalid_state_transition",
        "cannot work start from blocked",
    );

    let unblocked = assert_ok_json(
        &run_ro(ws, h, &["work", "unblock", "--goal", "GOAL-1", "--node", &w1, "--json"]),
        "work unblock",
    );
    assert_eq!(unblocked["work"]["status"].as_str(), Some("ready"));

    assert_ok_json(
        &run_ro(ws, h, &["work", "fail", "--goal", "GOAL-1", "--node", &w1, "--why", "flaked once", "--json"]),
        "work fail 1",
    );
    let retried = assert_ok_json(
        &run_ro(ws, h, &["work", "retry", "--goal", "GOAL-1", "--node", &w1, "--json"]),
        "work retry 1",
    );
    assert_eq!(retried["work"]["status"].as_str(), Some("ready"));
    assert_eq!(retried["work"]["retry_count"].as_u64(), Some(1));

    assert_ok_json(
        &run_ro(ws, h, &["work", "fail", "--goal", "GOAL-1", "--node", &w1, "--why", "flaked twice", "--json"]),
        "work fail 2",
    );
    assert_err_json(
        &run_ro(ws, h, &["work", "retry", "--goal", "GOAL-1", "--node", &w1, "--json"]),
        "invalid_state_transition",
        "retry exhausted",
    );

    let w2 = assert_ok_json(
        &run_ro(ws, h, &["work", "add", "--goal", "GOAL-1", "--title", "Replacement Work", "--json"]),
        "work add w2",
    )["work"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let sup = assert_ok_json(
        &run_ro(ws, h, &["work", "supersede", "--goal", "GOAL-1", "--node", &w1, "--by", &w2, "--json"]),
        "work supersede",
    );
    assert_eq!(sup["work"]["status"].as_str(), Some("superseded"));
    assert_eq!(sup["work"]["superseded_by"].as_str(), Some(w2.as_str()));

    assert_ok_json(&run_ro(ws, h, &["work", "start", "--goal", "GOAL-1", "--node", &w2, "--json"]), "work start w2");
    assert_ok_json(&run_ro(ws, h, &["work", "done", "--goal", "GOAL-1", "--node", &w2, "--changed", "src/a.rs", "--json"]), "work done w2");

    // 2. Evidence inadmissible blocks audit & close-check until newer admissible pass.
    let ev1 = assert_ok_json(
        &run_ro(ws, h, &["evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "initial pass", "--json"]),
        "evidence record 1",
    );
    let ev1_id = ev1["evidence"]["id"].as_str().unwrap().to_string();
    assert_ok_json(
        &run_ro(ws, h, &["evidence", "inadmissible", "--goal", "GOAL-1", "--id", &ev1_id, "--why", "broken mock", "--json"]),
        "evidence inadmissible",
    );
    let audit_fail = run_ro(ws, h, &["audit", "--goal", "GOAL-1", "--json"]);
    assert!(!audit_fail.status.success(), "audit must fail while SC-0001 is inadmissible");

    assert_ok_json(
        &run_ro(ws, h, &["evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "clean rerun", "--json"]),
        "evidence record 2",
    );
    // Slice 1: audit now also requires a clean targeted test run and a certification receipt;
    // before those exist, the only remaining audit reasons are those two (no evidence reason).
    let audit_fresh = run_ro(ws, h, &["audit", "--goal", "GOAL-1", "--json"]);
    let audit_fresh_err = assert_err_json(&audit_fresh, "audit_failed", "audit after fresh pass lacks test run + certification only");
    let audit_fresh_reasons: Vec<String> = audit_fresh_err["error"]["reasons"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r.as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        audit_fresh_reasons,
        vec![
            "no clean passing targeted test run recorded (dirty=false required)".to_string(),
            "no certification recorded".to_string()
        ],
        "fresh admissible evidence clears the evidence/inadmissible reasons"
    );

    // 3. Finding waive (with CON-01 proof for Blocking) + carry/uncarry CLI enforcement + report sections.
    let fb = assert_ok_json(
        &run_ro(ws, h, &["finding", "add", "--goal", "GOAL-1", "--title", "Blocking issue", "--severity", "blocking", "--why", "risk", "--consequence", "waived risk", "--json"]),
        "finding add blocking",
    )["finding"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let dec = assert_ok_json(
        &run_ro(ws, h, &["decide", "request", "--goal", "GOAL-1", "--question", &format!("Approve waiving {fb}?"), "--option", "waive", "--option", "fix", "--human", "true", "--json"]),
        "decide request",
    )["decision"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let dec_proof = sign_con01("decide.resolve", &dec, "waive");
    assert_ok_json(
        &run_ro(ws, h, &["decide", "answer", "--goal", "GOAL-1", "--id", &dec, "--option", "waive", "--rationale", &format!("Approved for {fb}"), "--proof-json", &dec_proof, "--json"]),
        "decide resolve",
    );
    // Blocking waive without proof must fail closed.
    let unauth_waive = run_ro(ws, h, &["finding", "waive", "--goal", "GOAL-1", "--id", &fb, "--decision", &dec, "--why", "accepted risk", "--json"]);
    assert!(!unauth_waive.status.success(), "blocking waive without CON-01 proof must fail");

    let waive_proof = sign_con01("finding.waive", "GOAL-1", &format!("{fb}:{dec}:accepted risk"));
    let waived_out = assert_ok_json(
        &run_ro(ws, h, &["finding", "waive", "--goal", "GOAL-1", "--id", &fb, "--decision", &dec, "--why", "accepted risk", "--proof-json", &waive_proof, "--json"]),
        "finding waive verified",
    );
    assert_eq!(waived_out["finding"]["status"].as_str(), Some("waived"));

    let fa = assert_ok_json(
        &run_ro(ws, h, &["finding", "add", "--goal", "GOAL-1", "--title", "Advisory note", "--severity", "advisory", "--why", "later", "--consequence", "deferred", "--json"]),
        "finding add advisory",
    )["finding"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Mutually exclusive / missing-report validation on carry.
    assert_err_json(
        &run_ro(ws, h, &["finding", "carry", "--goal", "GOAL-1", "--id", &fa, "--to", "GOAL-2", "--to-behavior", "B-1", "--why", "both", "--json"]),
        "invalid_argument",
        "carry both flags",
    );
    assert_err_json(
        &run_ro(ws, h, &["finding", "carry", "--goal", "GOAL-1", "--id", &fa, "--to", "GOAL-2", "--report", "unexpected", "--why", "bad report", "--json"]),
        "invalid_argument",
        "carry --to with --report",
    );
    assert_err_json(
        &run_ro(ws, h, &["finding", "carry", "--goal", "GOAL-1", "--id", &fa, "--to-behavior", "B-1", "--why", "no report", "--json"]),
        "invalid_argument",
        "carry --to-behavior without --report",
    );

    // Carry to GOAL-2, verify acceptance report shows Waived & Carried cleanly, then uncarry and re-carry onto B-1.
    assert_ok_json(
        &run_ro(ws, h, &["finding", "carry", "--goal", "GOAL-1", "--id", &fa, "--to", "GOAL-2", "--why", "defer to goal 2", "--json"]),
        "finding carry to goal",
    );
    let acc_json = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-1", "--json"]),
        "acceptance report with waived & carried",
    );
    assert_eq!(acc_json["report"]["waived_findings"].as_array().unwrap().len(), 1);
    assert_eq!(acc_json["report"]["carried_findings"].as_array().unwrap().len(), 1);
    assert!(acc_json["report"]["non_blocking_findings"].as_array().unwrap().is_empty());
    let md = acc_json["report"]["markdown"].as_str().unwrap();
    assert!(md.contains("## Waived Findings"));
    assert!(md.contains("## Carried Findings"));

    assert_ok_json(
        &run_ro(ws, h, &["finding", "uncarry", "--goal", "GOAL-1", "--id", &fa, "--why", "pull back", "--json"]),
        "finding uncarry from goal",
    );
    assert_ok_json(
        &run_ro(ws, h, &["finding", "carry", "--goal", "GOAL-1", "--id", &fa, "--to-behavior", "B-1", "--report", "Behavior needs tweak", "--why", "file behavior defect", "--json"]),
        "finding carry to behavior",
    );
    assert!(ws.join(".ro/behavior-defects/B-1.json").is_file());
    assert_ok_json(
        &run_ro(ws, h, &["finding", "uncarry", "--goal", "GOAL-1", "--id", &fa, "--why", "false defect", "--json"]),
        "finding uncarry from behavior",
    );
    assert!(!ws.join(".ro/behavior-defects/B-1.json").exists());

    // 4. Multi-carry behavior uncarry (FIND-0001 CLI check) + Advisory waive without CON-01 proof (SC-0002).
    let fa2 = assert_ok_json(
        &run_ro(ws, h, &["finding", "add", "--goal", "GOAL-1", "--title", "Advisory note 2", "--severity", "advisory", "--why", "extra", "--consequence", "extra", "--json"]),
        "finding add advisory 2",
    )["finding"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ok_json(
        &run_ro(ws, h, &["finding", "carry", "--goal", "GOAL-1", "--id", &fa, "--to-behavior", "B-1", "--report", "Defect one", "--why", "c1", "--json"]),
        "multi carry 1",
    );
    assert_ok_json(
        &run_ro(ws, h, &["finding", "carry", "--goal", "GOAL-1", "--id", &fa2, "--to-behavior", "B-1", "--report", "Defect two", "--why", "c2", "--json"]),
        "multi carry 2",
    );
    assert_ok_json(
        &run_ro(ws, h, &["finding", "uncarry", "--goal", "GOAL-1", "--id", &fa, "--why", "u1", "--json"]),
        "multi uncarry 1",
    );
    assert!(ws.join(".ro/behavior-defects/B-1.json").is_file(), "B-1 defect sidecar must persist while fa2 remains carried");
    assert_ok_json(
        &run_ro(ws, h, &["finding", "uncarry", "--goal", "GOAL-1", "--id", &fa2, "--why", "u2", "--json"]),
        "multi uncarry 2",
    );
    assert!(!ws.join(".ro/behavior-defects/B-1.json").exists(), "B-1 defect sidecar should clear once last carried finding is uncarried");

    // Waive fa & fa2 (Advisory) without CON-01 proof using a human-resolved DEC-* referencing fa & fa2.
    let dec_adv = assert_ok_json(
        &run_ro(ws, h, &["decide", "request", "--goal", "GOAL-1", "--question", &format!("Waive {fa} and {fa2}?"), "--option", "waive", "--option", "keep", "--human", "true", "--json"]),
        "decide request adv",
    )["decision"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let dec_adv_proof = sign_con01("decide.resolve", &dec_adv, "waive");
    assert_ok_json(
        &run_ro(ws, h, &["decide", "answer", "--goal", "GOAL-1", "--id", &dec_adv, "--option", "waive", "--rationale", &format!("Approved for {fa} and {fa2}"), "--proof-json", &dec_adv_proof, "--json"]),
        "decide resolve adv",
    );
    for adv_id in [&fa, &fa2] {
        let w_adv = assert_ok_json(
            &run_ro(ws, h, &["finding", "waive", "--goal", "GOAL-1", "--id", adv_id, "--decision", &dec_adv, "--why", "ok advisory", "--json"]),
            "finding waive advisory without CON-01 proof",
        );
        assert_eq!(w_adv["finding"]["status"].as_str(), Some("waived"));
    }

    // 5. Real ro close-check & ro goal close refusal/recovery on inadmissible evidence (SC-0001).
    let ro_cmd_exe = staged_ro_bin(h).to_string_lossy().to_string();
    write_json(
        &ws.join(".ro/tests.json"),
        &json!({
            "schema_version": "1.0",
            "command": [ro_cmd_exe, "version"]
        }),
    );
    let digest_resp = assert_ok_json(
        &run_ro(ws, h, &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"]),
        "config digest tests",
    );
    let pin_proof = sign_con01("config.pin", "tests", digest_resp["sha256"].as_str().unwrap());
    assert_ok_json(
        &run_ro(ws, h, &["config", "pin", "--kind", "tests", "--path", ".ro/tests.json", "--actor", "agent", "--proof-json", &pin_proof, "--json"]),
        "config pin tests",
    );
    assert_ok_json(&run_ro(ws, h, &["test", "run", "--goal", "GOAL-1", "--json"]), "test run");
    let cert_proof = sign_con01("certify.record", "GOAL-1", "Pass:clean");
    assert_ok_json(
        &run_ro(ws, h, &["certify", "record", "--goal", "GOAL-1", "--verdict", "pass", "--summary", "clean", "--actor", "certifier", "--proof-json", &cert_proof, "--json"]),
        "certify record",
    );

    // Record passing EVD on SC-0001 -> close-check passes, then mark inadmissible -> close-check & goal close refuse!
    let ev_sc = assert_ok_json(
        &run_ro(ws, h, &["evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "close gate check", "--json"]),
        "evidence record sc1",
    )["evidence"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let cc_ok = assert_ok_json(&run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--json"]), "close-check pass");
    assert_eq!(cc_ok["passed"], true);

    assert_ok_json(
        &run_ro(ws, h, &["evidence", "inadmissible", "--goal", "GOAL-1", "--id", &ev_sc, "--why", "retracted evidence", "--json"]),
        "evidence inadmissible sc1",
    );
    let cc_fail = run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--json"]);
    assert_eq!(cc_fail.status.code(), Some(1));
    let cc_fail_json: Value = serde_json::from_str(&String::from_utf8_lossy(&cc_fail.stdout)).unwrap();
    assert_eq!(cc_fail_json["passed"], false);
    assert_err_json(
        &run_ro(ws, h, &["goal", "close", "--goal", "GOAL-1", "--json"]),
        "close_gate_refused",
        "goal close refused while evidence inadmissible",
    );

    // Record newer admissible pass -> close-check and goal close succeed!
    assert_ok_json(
        &run_ro(ws, h, &["evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "fresh pass", "--json"]),
        "evidence record fresh sc1",
    );
    let cc_rec = assert_ok_json(&run_ro(ws, h, &["close-check", "--goal", "GOAL-1", "--json"]), "close-check recovered");
    assert_eq!(cc_rec["passed"], true);
    let closed = assert_ok_json(&run_ro(ws, h, &["goal", "close", "--goal", "GOAL-1", "--json"]), "goal close succeeds");
    assert_eq!(closed["goal"]["status"].as_str(), Some("satisfied"));
}

// verifies: B-945b55cd, B-65bcbba4, B-f8c74d39, B-29645faa
#[test]
fn batch_2a_minor_findings_e2e() {
    let tmp = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let repo_root = tmp.path();
    let h = home.path();

    let run_git = |cwd: &Path, args: &[&str]| -> String {
        let out = Command::new("git")
            .args(args)
            .current_dir(cwd)
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    };
    run_git(repo_root, &["init"]);
    run_git(repo_root, &["config", "user.email", "tester@example.com"]);
    run_git(repo_root, &["config", "user.name", "Minor E2E"]);

    // Non-ASCII nested subdirectory workspace (`café/sub`).
    let ws = repo_root.join("café").join("sub");
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
    fs::create_dir_all(ws.join("tests")).unwrap();
    fs::write(ws.join("tests/a_test.rs"), "// verifies: B-1\n#[test] fn t() {}\n").unwrap();
    fs::create_dir_all(ws.join("target/debug")).unwrap();
    fs::write(ws.join("target/debug/gen.rs"), "pub fn gen() {}\n").unwrap();
    fs::create_dir_all(ws.join("node_modules/pkg")).unwrap();
    fs::write(ws.join("node_modules/pkg/idx.js"), "module.exports = 1;\n").unwrap();

    assert_ok_json(&run_ro(&ws, h, &["init", "--name", "minor-e2e", "--json"]), "init");
    assert_ok_json(
        &run_ro_with_env(
            &ws,
            h,
            &[
                "authority",
                "keygen",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            &ws,
            h,
            &[
                "authority",
                "enable-regulated",
                "--approver-id",
                "rodney",
                "--role",
                "lead",
                "--key-id",
                "rodney",
                "--passphrase-env",
                "RO_TEST_PASS",
                "--json",
            ],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "authority enable-regulated",
    );
    let sign_con01 = |action: &str, subject: &str, payload: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                &ws,
                h,
                &[
                    "authority",
                    "sign-action",
                    "--action",
                    action,
                    "--subject",
                    subject,
                    "--payload",
                    payload,
                    "--key-id",
                    "rodney",
                    "--approver",
                    "rodney",
                    "--role",
                    "lead",
                    "--passphrase-env",
                    "RO_TEST_PASS",
                    "--json",
                ],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {action} {subject}"),
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };
    assert_ok_json(&run_ro(&ws, h, &["area", "add", "--id", "AREA-1", "--name", "Core", "--json"]), "area add");
    let area_proof = sign_con01("area.confirm", "AREA-1", "AREA-1");
    assert_ok_json(&run_ro(&ws, h, &["area", "confirm", "--id", "AREA-1", "--actor", "agent", "--proof-json", &area_proof, "--json"]), "area confirm");
    assert_ok_json(&run_ro(&ws, h, &["outcome", "add", "--id", "O-1", "--area", "AREA-1", "--statement", "Core outcome", "--json"]), "outcome add");
    let out_proof = sign_con01("outcome.confirm", "O-1", "O-1");
    assert_ok_json(&run_ro(&ws, h, &["outcome", "confirm", "--id", "O-1", "--actor", "agent", "--proof-json", &out_proof, "--json"]), "outcome confirm");

    // 1. Padded applies_to stored trimmed across add / amend / relocate; target/ and node_modules/ skipped on relocate.
    let add_b = assert_ok_json(
        &run_ro(&ws, h, &["behavior", "add", "--id", "B-1", "--outcome", "O-1", "--statement", "B1", "--applies-to", "  src/*.rs  ", "--json"]),
        "behavior add padded",
    );
    assert_eq!(add_b["behavior"]["applies_to"][0].as_str(), Some("src/*.rs"));

    let amend_b = assert_ok_json(
        &run_ro(&ws, h, &["behavior", "amend", "--id", "B-1", "--applies-to", "  src/a.rs\t", "--json"]),
        "behavior amend padded",
    );
    assert_eq!(amend_b["behavior"]["applies_to"][0].as_str(), Some("src/a.rs"));

    let reloc_b = assert_ok_json(
        &run_ro(&ws, h, &["behavior", "relocate", "--id", "B-1", "--to", "  src/*.rs  ", "--json"]),
        "behavior relocate padded + skips target/node_modules",
    );
    assert_eq!(reloc_b["behavior"]["applies_to"][0].as_str(), Some("src/*.rs"));

    // 2. Goal setup + test/cert pinning + non-ASCII `café/sub` close-check --head + evidence category check.
    assert_ok_json(
        &run_ro(
            &ws,
            h,
            &["goal", "create", "--id", "GOAL-1", "--outcome", "O-1", "--title", "Minor E2E", "--criterion", "SC1", "--provenance", "unlinked", "--owner", "rodney", "--break-glass-reason", "e2e", "--json"],
        ),
        "goal create",
    );
    let ro_cmd_exe = staged_ro_bin(h).to_string_lossy().to_string();
    write_json(&ws.join(".ro/tests.json"), &json!({ "schema_version": "1.0", "command": [ro_cmd_exe, "version"] }));
    let dig = assert_ok_json(&run_ro(&ws, h, &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"]), "digest");
    let pin_proof = sign_con01("config.pin", "tests", dig["sha256"].as_str().unwrap());
    assert_ok_json(&run_ro(&ws, h, &["config", "pin", "--kind", "tests", "--path", ".ro/tests.json", "--actor", "agent", "--proof-json", &pin_proof, "--json"]), "pin");

    fs::write(
        ws.join(".gitignore"),
        ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n",
    )
    .unwrap();
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "clean base in café/sub"]);
    assert_ok_json(&run_ro(&ws, h, &["test", "run", "--goal", "GOAL-1", "--json"]), "test run");
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "commit test run in café/sub"]);
    let cert_proof = sign_con01("certify.record", "GOAL-1", "Pass:clean");
    assert_ok_json(&run_ro(&ws, h, &["certify", "record", "--goal", "GOAL-1", "--verdict", "pass", "--summary", "clean", "--actor", "certifier", "--proof-json", &cert_proof, "--json"]), "certify record");
    let ev = assert_ok_json(
        &run_ro(&ws, h, &["evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "review", "--verdict", "pass", "--summary", "ok", "--json"]),
        "evidence record",
    )["evidence"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Commit .ro/ updates ONLY -> `close-check --head HEAD` in `café/sub` MUST pass!
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "ro-only commit in café/sub"]);
    let cc_ok = assert_ok_json(&run_ro(&ws, h, &["close-check", "--goal", "GOAL-1", "--head", "HEAD", "--json"]), "close-check --head HEAD in café/sub");
    assert_eq!(cc_ok["passed"], true);

    // 3. Mark Review evidence inadmissible -> close-check --json must tag category == "evidence"!
    assert_ok_json(&run_ro(&ws, h, &["evidence", "inadmissible", "--goal", "GOAL-1", "--id", &ev, "--why", "stale", "--json"]), "evidence inadmissible");
    let cc_inadm = run_ro(&ws, h, &["close-check", "--goal", "GOAL-1", "--json"]);
    assert_eq!(cc_inadm.status.code(), Some(1));
    let cc_json: Value = serde_json::from_str(&String::from_utf8_lossy(&cc_inadm.stdout)).unwrap();
    let structured = cc_json["structured_issues"].as_array().unwrap();
    let ev_issue = structured
        .iter()
        .find(|item| item["message"].as_str().unwrap_or("").contains("was marked inadmissible"))
        .expect("inadmissible issue present");
    assert_eq!(ev_issue["category"].as_str(), Some("evidence"));
}

// verifies: B-65bcbba4
#[test]
fn batch_2a_debt_cleanup_leading_space_subdir_e2e() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let repo_root = dir.path();
    let h = home.path();
    let run_git = |cwd: &Path, args: &[&str]| -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(cwd)
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    };
    run_git(repo_root, &["init"]);
    run_git(repo_root, &["config", "user.email", "tester@example.com"]);
    run_git(repo_root, &["config", "user.name", "Leading Space E2E"]);
    run_git(repo_root, &["config", "diff.relative", "true"]);

    // Leading-space subdirectory (` sub`), valid on Linux, macOS, and Windows NTFS.
    let ws = repo_root.join(" sub");
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
    fs::create_dir_all(ws.join("tests")).unwrap();
    fs::write(ws.join("tests/a_test.rs"), "// verifies: B-1\n#[test] fn t() {}\n").unwrap();

    assert_ok_json(&run_ro(&ws, h, &["init", "--name", "leading-space-e2e", "--json"]), "init");
    assert_ok_json(
        &run_ro_with_env(
            &ws,
            h,
            &["authority", "keygen", "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json"],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            &ws,
            h,
            &["authority", "enable-regulated", "--approver-id", "rodney", "--role", "lead", "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json"],
            &[("RO_TEST_PASS", "test-pass-123")],
        ),
        "enable-regulated",
    );
    let sign_con01 = |action: &str, subject: &str, payload: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                &ws,
                h,
                &["authority", "sign-action", "--action", action, "--subject", subject, "--payload", payload, "--key-id", "rodney", "--approver", "rodney", "--role", "lead", "--passphrase-env", "RO_TEST_PASS", "--json"],
                &[("RO_TEST_PASS", "test-pass-123")],
            ),
            &format!("sign {action} {subject}"),
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };
    assert_ok_json(&run_ro(&ws, h, &["area", "add", "--id", "AREA-1", "--name", "Core", "--json"]), "area add");
    let area_proof = sign_con01("area.confirm", "AREA-1", "AREA-1");
    assert_ok_json(&run_ro(&ws, h, &["area", "confirm", "--id", "AREA-1", "--actor", "agent", "--proof-json", &area_proof, "--json"]), "area confirm");
    assert_ok_json(&run_ro(&ws, h, &["outcome", "add", "--id", "O-1", "--area", "AREA-1", "--statement", "Core outcome", "--json"]), "outcome add");
    let out_proof = sign_con01("outcome.confirm", "O-1", "O-1");
    assert_ok_json(&run_ro(&ws, h, &["outcome", "confirm", "--id", "O-1", "--actor", "agent", "--proof-json", &out_proof, "--json"]), "outcome confirm");
    assert_ok_json(&run_ro(&ws, h, &["behavior", "add", "--id", "B-1", "--outcome", "O-1", "--statement", "B1", "--applies-to", "{./src/a.rs,src/*.rs}", "--json"]), "behavior add");
    assert_ok_json(
        &run_ro(&ws, h, &["goal", "create", "--id", "GOAL-1", "--outcome", "O-1", "--title", "Leading space E2E", "--criterion", "SC1", "--provenance", "unlinked", "--owner", "rodney", "--break-glass-reason", "e2e", "--json"]),
        "goal create",
    );
    let ro_cmd_exe = staged_ro_bin(h).to_string_lossy().to_string();
    write_json(&ws.join(".ro/tests.json"), &json!({ "schema_version": "1.0", "command": [ro_cmd_exe, "version"] }));
    let dig = assert_ok_json(&run_ro(&ws, h, &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"]), "digest");
    let pin_proof = sign_con01("config.pin", "tests", dig["sha256"].as_str().unwrap());
    assert_ok_json(&run_ro(&ws, h, &["config", "pin", "--kind", "tests", "--path", ".ro/tests.json", "--actor", "agent", "--proof-json", &pin_proof, "--json"]), "pin");

    fs::write(ws.join(".gitignore"), ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n").unwrap();
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "clean base in leading-space subdir"]);
    assert_ok_json(&run_ro(&ws, h, &["test", "run", "--goal", "GOAL-1", "--json"]), "test run");
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "commit test run"]);
    let cert_proof = sign_con01("certify.record", "GOAL-1", "Pass:clean");
    assert_ok_json(&run_ro(&ws, h, &["certify", "record", "--goal", "GOAL-1", "--verdict", "pass", "--summary", "clean", "--actor", "certifier", "--proof-json", &cert_proof, "--json"]), "certify record");
    assert_ok_json(&run_ro(&ws, h, &["evidence", "record", "--goal", "GOAL-1", "--subject", "SC-0001", "--kind", "review", "--verdict", "pass", "--summary", "ok", "--json"]), "evidence record");
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "ro-only commit in leading-space subdir"]);

    // Verify no tracked sqlite or lock files leaked into git.
    let tracked = run_git(repo_root, &["-c", "core.quotePath=false", "ls-files"]);
    for line in tracked.lines() {
        assert!(!line.contains("ro-index.sqlite") && !line.ends_with(".lock"), "unexpected tracked disposable file: {line}");
    }

    // Detached close-check MUST preserve leading space in `" sub"` and pass under `diff.relative=true`.
    let cc_ok = assert_ok_json(&run_ro(&ws, h, &["close-check", "--goal", "GOAL-1", "--head", "HEAD", "--json"]), "close-check --head HEAD in leading-space subdir");
    assert_eq!(cc_ok["passed"], true);
}

// verifies: B-0bf8e637
// FIND-0008 / SC-0005: `ro status` exits non-zero with a structured code on a corrupt or missing
// canonical store file instead of swallowing the read error.
#[test]
fn find0008_status_refuses_corrupt_or_missing_store_files_with_structured_codes() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = dir.path();
    let h = home.path();

    assert_ok_json(&run_ro(ws, h, &["init", "--name", "f8", "--repo-id", "repo-f8", "--json"]), "init");
    assert_ok_json(&run_ro(ws, h, &["area", "add", "--id", "A-1", "--name", "Area 1", "--json"]), "area add");
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-1", "--statement", "Outcome 1", "--area", "A-1", "--json"]),
        "outcome add",
    );
    confirm_outcome_in_solo(ws, "O-1");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal", "create", "--id", "GOAL-1", "--title", "F8", "--outcome", "O-1", "--provenance",
                "unlinked", "--owner", "rodney", "--break-glass-reason", "f8", "--criterion", "C1", "--json",
            ],
        ),
        "goal create",
    );
    assert_ok_json(&run_ro(ws, h, &["status", "--json"]), "status healthy");
    assert_ok_json(&run_ro(ws, h, &["status", "--goal", "GOAL-1", "--json"]), "status goal healthy");

    let goal_dir = ws.join(".ro").join("goals").join("GOAL-1");
    let detail = goal_dir.join("detail.json");
    let events = goal_dir.join("events.jsonl");
    let detail_good = fs::read(&detail).unwrap();
    let events_good = fs::read(&events).unwrap();

    // Corrupt detail.json -> schema_violation (with and without --goal).
    fs::write(&detail, b"{ not json").unwrap();
    assert_err_json(&run_ro(ws, h, &["status", "--json"]), "schema_violation", "status corrupt detail");
    assert_err_json(
        &run_ro(ws, h, &["status", "--goal", "GOAL-1", "--json"]),
        "schema_violation",
        "status --goal corrupt detail",
    );

    // Missing detail.json -> io_error.
    fs::remove_file(&detail).unwrap();
    assert_err_json(&run_ro(ws, h, &["status", "--json"]), "io_error", "status missing detail");
    fs::write(&detail, &detail_good).unwrap();

    // Corrupt events.jsonl: the acceptance-report half of `status --goal` must refuse, not omit.
    fs::write(&events, b"{ not json\n").unwrap();
    let out = run_ro(ws, h, &["status", "--goal", "GOAL-1", "--json"]);
    assert!(!out.status.success(), "status --goal must not succeed with corrupt events.jsonl");
    fs::write(&events, &events_good).unwrap();
    assert_ok_json(&run_ro(ws, h, &["status", "--goal", "GOAL-1", "--json"]), "status restored");
}

// verifies: B-0bf8e637
#[test]
fn staged_ro_bin_concurrent_spawn_no_etxtbsy_property() {
    use std::collections::BTreeSet;
    use std::sync::{Arc, Barrier, Mutex};

    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let barrier = Arc::new(Barrier::new(16));
    let resolved_paths: Arc<Mutex<Vec<PathBuf>>> = Arc::new(Mutex::new(Vec::new()));

    // 1. Cold concurrent OnceLock race: zero pre-warming on the main thread; all 16 threads
    // hit staged_ro_bin behind a Barrier and must observe the exact same immutable executable.
    let handles: Vec<_> = (0..16)
        .map(|tid| {
            let ws_path = dir.path().to_path_buf();
            let h_path = home.path().to_path_buf();
            let b = Arc::clone(&barrier);
            let paths = Arc::clone(&resolved_paths);
            std::thread::spawn(move || {
                let sub_home = TempDir::new().unwrap();
                b.wait();
                let resolved = staged_ro_bin(sub_home.path());
                assert!(resolved.is_file(), "staged ro binary must exist on disk");
                paths.lock().unwrap().push(resolved);
                for iter in 0..4 {
                    // Interleave unrelated child fork (git --version) with staged ro spawn.
                    let _ = Command::new("git").arg("--version").output();
                    let out = assert_ok_json(
                        &run_ro(&ws_path, &h_path, &["version", "--json"]),
                        &format!("concurrent ro version tid={tid} iter={iter}"),
                    );
                    assert_eq!(out["ok"], json!(true));
                }
            })
        })
        .collect();

    for handle in handles {
        handle.join().expect("concurrent staged_ro_bin thread panicked");
    }
    let unique: BTreeSet<PathBuf> = resolved_paths.lock().unwrap().iter().cloned().collect();
    assert_eq!(unique.len(), 1, "all 16 cold threads must receive identical path: {unique:?}");

    // 2. Deterministic ETXTBSY retry recovery, errno 26 Unix gating, exhaustion, and fail-fast.
    assert_eq!(
        is_etxtbsy(&std::io::Error::from_raw_os_error(26)),
        cfg!(unix),
        "raw_os_error(26) must match only on Unix (Windows 26 is ERROR_NOT_DOS_DISK)"
    );
    assert!(is_etxtbsy(&std::io::Error::new(
        std::io::ErrorKind::ExecutableFileBusy,
        "busy"
    )));
    assert!(!is_etxtbsy(&std::io::Error::from(std::io::ErrorKind::NotFound)));

    for k in 0..40 {
        let mut attempts = 0usize;
        let val = retry_etxtbsy_with_delay(
            || {
                attempts += 1;
                if attempts <= k {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::ExecutableFileBusy,
                        "synthetic busy",
                    ))
                } else {
                    Ok(k)
                }
            },
            40,
            std::time::Duration::ZERO,
            "synthetic recovery",
        );
        assert_eq!(val, k);
        assert_eq!(attempts, k + 1);
    }

    #[cfg(unix)]
    {
        let mut attempts = 0usize;
        let val = retry_etxtbsy_with_delay(
            || {
                attempts += 1;
                if attempts <= 3 {
                    Err(std::io::Error::from_raw_os_error(26))
                } else {
                    Ok("recovered-errno-26")
                }
            },
            40,
            std::time::Duration::ZERO,
            "unix errno 26 recovery",
        );
        assert_eq!(val, "recovered-errno-26");
        assert_eq!(attempts, 4);
    }

    let exhausted_attempts = Arc::new(Mutex::new(0usize));
    let ex_clone = Arc::clone(&exhausted_attempts);
    let exhausted = std::panic::catch_unwind(move || {
        retry_etxtbsy_with_delay::<(), _>(
            || {
                *ex_clone.lock().unwrap() += 1;
                Err(std::io::Error::new(
                    std::io::ErrorKind::ExecutableFileBusy,
                    "still busy",
                ))
            },
            40,
            std::time::Duration::ZERO,
            "exhaustion",
        )
    });
    assert!(exhausted.is_err(), "40 consecutive ETXTBSY errors must panic");
    assert_eq!(*exhausted_attempts.lock().unwrap(), 40);

    for kind in [
        std::io::ErrorKind::NotFound,
        std::io::ErrorKind::PermissionDenied,
    ] {
        let fail_fast_attempts = Arc::new(Mutex::new(0usize));
        let ff_clone = Arc::clone(&fail_fast_attempts);
        let res = std::panic::catch_unwind(move || {
            retry_etxtbsy_with_delay::<(), _>(
                || {
                    *ff_clone.lock().unwrap() += 1;
                    Err(std::io::Error::from(kind))
                },
                40,
                std::time::Duration::ZERO,
                "fail fast",
            )
        });
        assert!(res.is_err(), "{kind:?} must fail fast");
        assert_eq!(*fail_fast_attempts.lock().unwrap(), 1);
    }
}

// verifies: B-01c55bde, B-357ca283, B-7e012129, B-945b55cd, B-f8c74d39, B-1c3cce70, B-e329adf1, B-21f4df25, B-0bf8e637
#[test]
fn batch_2b_slice_2_cli_end_to_end() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = dir.path();
    let h = home.path();

    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/a.rs"), "pub fn a() {}\n").unwrap();
    fs::write(ws.join("src/b.rs"), "pub fn b() {}\n").unwrap();

    assert_ok_json(&run_ro(ws, h, &["init", "--name", "b2b-s2", "--repo-id", "repo-b2b-s2", "--json"]), "init");
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &["authority", "keygen", "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json"],
            &[("RO_TEST_PASS", "pw")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority", "enable-regulated", "--approver-id", "rodney", "--role", "lead",
                "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "enable-regulated",
    );
    let sign = |action: &str, subject: &str, payload: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority", "sign-action", "--action", action, "--subject", subject,
                    "--payload", payload, "--key-id", "rodney", "--approver", "rodney",
                    "--role", "lead", "--passphrase-env", "RO_TEST_PASS", "--json",
                ],
                &[("RO_TEST_PASS", "pw")],
            ),
            "sign-action",
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };

    // 1. Area add/list/rename/merge + referential write guards on outcome add.
    assert_ok_json(&run_ro(ws, h, &["area", "add", "--id", "AREA-1", "--name", "One", "--json"]), "area 1");
    assert_ok_json(&run_ro(ws, h, &["area", "add", "--id", "AREA-2", "--name", "Two", "--json"]), "area 2");
    assert_err_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-BAD", "--statement", "bad", "--area", "AREA-NOPE", "--json"]),
        "not_found",
        "outcome add unknown area",
    );
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-1", "--statement", "Primary outcome", "--area", "AREA-1", "--json"]),
        "outcome O-1",
    );
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-PROP", "--statement", "Proposed outcome", "--area", "AREA-2", "--json"]),
        "outcome O-PROP",
    );

    // Rename AREA-1 -> AREA-ONE, merge AREA-2 -> AREA-ONE; self-merge refuses.
    assert_err_json(&run_ro(ws, h, &["area", "rename", "--from", "AREA-1", "--to", "AREA-2", "--json"]), "invalid_state_transition", "rename collision");
    assert_ok_json(&run_ro(ws, h, &["area", "rename", "--from", "AREA-1", "--to", "AREA-ONE", "--json"]), "area rename");
    assert_err_json(&run_ro(ws, h, &["area", "merge", "--from", "AREA-2", "--into", "AREA-2", "--json"]), "invalid_argument", "self merge");
    assert_ok_json(&run_ro(ws, h, &["area", "merge", "--from", "AREA-2", "--into", "AREA-ONE", "--json"]), "area merge");

    // 2. Outcome confirm, amend, reject (Proposed only), retire, and singular --history on outcome list.
    let o1_conf = sign("outcome.confirm", "O-1", "O-1");
    assert_ok_json(&run_ro(ws, h, &["outcome", "confirm", "--id", "O-1", "--proof-json", &o1_conf, "--json"]), "confirm O-1");
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "add", "--id", "O-RET", "--statement", "Outcome to retire", "--area", "AREA-ONE", "--json"]),
        "outcome O-RET",
    );
    let oret_conf = sign("outcome.confirm", "O-RET", "O-RET");
    assert_ok_json(&run_ro(ws, h, &["outcome", "confirm", "--id", "O-RET", "--proof-json", &oret_conf, "--json"]), "confirm O-RET");
    let oret_proof = sign("outcome.retire", "O-RET", "superseded");
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "retire", "--id", "O-RET", "--why", "superseded", "--proof-json", &oret_proof, "--json"]),
        "retire O-RET",
    );
    let rej_proof = sign("outcome.reject", "O-PROP", "out of scope");
    assert_err_json(
        &run_ro(ws, h, &["outcome", "reject", "--outcome", "O-1", "--reason", "nope", "--proof-json", &rej_proof, "--json"]),
        "invalid_state_transition",
        "reject confirmed outcome refused",
    );
    assert_ok_json(
        &run_ro(ws, h, &["outcome", "reject", "--outcome", "O-PROP", "--reason", "out of scope", "--proof-json", &rej_proof, "--json"]),
        "reject O-PROP",
    );
    let o_default = assert_ok_json(&run_ro(ws, h, &["outcome", "list", "--json"]), "outcome list default");
    let o_def_ids: Vec<&str> = o_default["outcomes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["id"].as_str().unwrap())
        .collect();
    assert_eq!(o_def_ids, vec!["O-1"], "default outcome list omits both Rejected and Retired");
    let o_hist = assert_ok_json(&run_ro(ws, h, &["outcome", "list", "--history", "--json"]), "outcome list --history");
    let o_hist_pairs: Vec<(&str, &str)> = o_hist["outcomes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| (o["id"].as_str().unwrap(), o["status"].as_str().unwrap()))
        .collect();
    assert_eq!(
        o_hist_pairs,
        vec![("O-1", "confirmed"), ("O-PROP", "rejected"), ("O-RET", "retired")],
        "outcome list --history includes Confirmed, Rejected, and Retired deterministically"
    );

    // 3. Behaviors + goal start --preserves + finding add/show/list (--effort, --scope-note, --effort-note).
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-KEEP", "--outcome", "O-1", "--statement", "Keep me", "--applies-to", "src/a.rs", "--json"]),
        "add B-KEEP",
    );
    assert_ok_json(
        &run_ro(ws, h, &["behavior", "add", "--id", "B-RET", "--outcome", "O-1", "--statement", "Retire me", "--applies-to", "src/b.rs", "--json"]),
        "add B-RET",
    );
    let goal = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal", "start", "--id", "GOAL-S2", "--title", "Slice 2 CLI Goal", "--outcome", "O-1",
                "--provenance", "planned", "--deliverable", "DEL-01@v1", "--owner", "rodney",
                "--criterion", "All CLI paths verified", "--preserves", "B-KEEP", "--json",
            ],
        ),
        "goal start --preserves",
    );
    assert_eq!(goal["detail"]["preserved_behaviors"], json!(["B-KEEP"]));
    assert_eq!(goal["detail"].get("migrated_from_gdd"), None);

    // Retiring preserved B-KEEP refuses while GOAL-S2 is in-flight.
    let keep_ret_proof = sign("behavior.retire", "B-KEEP", "try retire");
    assert_err_json(
        &run_ro(ws, h, &["behavior", "retire", "--id", "B-KEEP", "--why", "try retire", "--proof-json", &keep_ret_proof, "--json"]),
        "invalid_state_transition",
        "retire preserved behavior refused",
    );

    // Effort to fix on finding add/show/list and acceptance-report.
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "add", "--goal", "GOAL-S2", "--title", "Bad effort", "--severity", "advisory",
                "--why", "test", "--effort", "gigantic", "--json",
            ],
        ),
        "invalid_finding_effort",
        "invalid effort rejected",
    );
    let f1 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "add", "--goal", "GOAL-S2", "--title", "Small fix", "--severity", "advisory",
                "--why", "needs polish", "--consequence", "Minor UX papercut",
                "--effort", "small", "--scope-note", "1 file (~10 min)", "--json",
            ],
        ),
        "finding add --effort --scope-note",
    );
    let f1_id = f1["finding"]["id"].as_str().unwrap().to_string();
    let f2 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "add", "--goal", "GOAL-S2", "--title", "Effort note alias", "--severity", "advisory",
                "--why", "alias check", "--effort", "trivial", "--effort-note", "1 line", "--json",
            ],
        ),
        "finding add --effort-note alias",
    );
    let f2_id = f2["finding"]["id"].as_str().unwrap().to_string();
    assert_ok_human(
        &run_ro(ws, h, &["finding", "show", "--goal", "GOAL-S2", "--id", &f1_id]),
        &[&f1_id, "Effort to fix: small (1 file (~10 min))"],
        "finding show human",
    );
    let f_show = assert_ok_json(
        &run_ro(ws, h, &["finding", "show", "--goal", "GOAL-S2", "--id", &f2_id, "--json"]),
        "finding show json",
    );
    assert_eq!(f_show["finding"]["effort_to_fix"], json!({ "effort": "trivial", "scope_note": "1 line" }));
    let f_list = assert_ok_json(
        &run_ro(ws, h, &["finding", "list", "--goal", "GOAL-S2", "--history", "--json"]),
        "finding list --history",
    );
    assert_eq!(f_list["findings"].as_array().unwrap().len(), 2);
    let acc = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-S2", "--json"]),
        "acceptance-report",
    );
    let md = acc["report"]["markdown"].as_str().unwrap();
    assert!(md.contains("Effort to fix"));
    assert!(md.contains("small (1 file (~10 min))"));

    // Verify `ro finding list --goal <G>` returns ALL 5 statuses (Open, Resolved, Ignored,
    // Waived, Carried) by default without `--history` AND identically with `--history`.
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal", "create", "--id", "GOAL-LIVE", "--title", "Live active goal", "--outcome", "O-1",
                "--provenance", "planned", "--deliverable", "DEL-01@v1", "--owner", "rodney",
                "--criterion", "Stays active", "--json",
            ],
        ),
        "create GOAL-LIVE",
    );
    let f3 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "add", "--goal", "GOAL-S2", "--title", "Ignored finding",
                "--severity", "blocking", "--why", "will ignore", "--json",
            ],
        ),
        "finding add f3",
    );
    let f3_id = f3["finding"]["id"].as_str().unwrap().to_string();
    let f4 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "add", "--goal", "GOAL-S2", "--title", "Waived finding",
                "--severity", "advisory", "--why", "will waive", "--json",
            ],
        ),
        "finding add f4",
    );
    let f4_id = f4["finding"]["id"].as_str().unwrap().to_string();
    let f5 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "add", "--goal", "GOAL-S2", "--title", "Carried finding",
                "--severity", "advisory", "--why", "will carry", "--json",
            ],
        ),
        "finding add f5",
    );
    let f5_id = f5["finding"]["id"].as_str().unwrap().to_string();
    assert_ok_json(
        &run_ro(ws, h, &["finding", "resolve", "--goal", "GOAL-S2", "--id", &f2_id, "--resolution", "fixed", "--json"]),
        "resolve f2",
    );
    let ign_proof = sign("finding.ignore", "GOAL-S2", &format!("{f3_id}:known minor"));
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "ignore", "--goal", "GOAL-S2", "--id", &f3_id,
                "--why", "known minor", "--proof-json", &ign_proof, "--json",
            ],
        ),
        "ignore f3",
    );
    let fw_proof = sign("finding.waive", "GOAL-S2", &format!("{f4_id}:waived minor"));
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "waive", "--goal", "GOAL-S2", "--id", &f4_id,
                "--why", "waived minor", "--proof-json", &fw_proof, "--json",
            ],
        ),
        "waive f4",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "finding", "carry", "--goal", "GOAL-S2", "--id", &f5_id,
                "--to", "GOAL-LIVE", "--why", "deferred", "--json",
            ],
        ),
        "carry f5",
    );
    let f_list_default = assert_ok_json(
        &run_ro(ws, h, &["finding", "list", "--goal", "GOAL-S2", "--json"]),
        "finding list default all statuses",
    );
    let f_list_hist = assert_ok_json(
        &run_ro(ws, h, &["finding", "list", "--goal", "GOAL-S2", "--history", "--json"]),
        "finding list --history all statuses",
    );
    let default_statuses: std::collections::BTreeSet<&str> = f_list_default["findings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["status"].as_str().unwrap())
        .collect();
    assert_eq!(
        default_statuses,
        std::collections::BTreeSet::from(["open", "resolved", "ignored", "waived", "carried"]),
        "finding list without --history must return all five statuses"
    );
    assert_eq!(
        f_list_hist["findings"], f_list_default["findings"],
        "finding list --history must be idempotent with default finding list"
    );

    // 4. Justified work done with --changed-paths/--why aliases & cumulative merging + work waive.
    let w1 = assert_ok_json(
        &run_ro(ws, h, &["work", "add", "--goal", "GOAL-S2", "--title", "Do work", "--capability", "implement", "--json"]),
        "work add w1",
    );
    let w1_id = w1["work"]["id"].as_str().unwrap().to_string();
    let w2 = assert_ok_json(
        &run_ro(ws, h, &["work", "add", "--goal", "GOAL-S2", "--title", "Waive work", "--capability", "implement", "--json"]),
        "work add w2",
    );
    let w2_id = w2["work"]["id"].as_str().unwrap().to_string();
    assert_err_json(
        &run_ro(ws, h, &["work", "done", "--goal", "GOAL-S2", "--node", &w1_id, "--json"]),
        "invalid_argument",
        "work done without summary or paths refused",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["work", "done", "--goal", "GOAL-S2", "--node", &w1_id, "--changed-paths", "src/a.rs", "--why", "first pass", "--json"],
        ),
        "work done pass 1",
    );
    let done2 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["work", "done", "--goal", "GOAL-S2", "--node", &w1_id, "--changed", "src/a.rs", "--changed-paths", "src/b.rs", "--claim", "second pass", "--json"],
        ),
        "work done pass 2 cumulative",
    );
    assert_eq!(done2["work"]["changed_paths"], json!(["src/a.rs", "src/b.rs"]));
    assert_eq!(done2["work"]["claim"], "second pass");
    fs::write(ws.join("src/c.rs"), "pub fn c() {}\n").unwrap();
    let done3 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["work", "done", "--goal", "GOAL-S2", "--node", &w1_id, "--changed-paths", "src/c.rs", "--json"],
        ),
        "work done pass 3 preserves prior claim when --claim/--why omitted",
    );
    assert_eq!(done3["work"]["changed_paths"], json!(["src/a.rs", "src/b.rs", "src/c.rs"]));
    assert_eq!(done3["work"]["claim"], "second pass");
    let bad_work = assert_err_json(
        &run_ro(ws, h, &["work", "bogus", "--json"]),
        "invalid_argument",
        "unrecognized work subcommand lists waive",
    );
    let bad_work_msg = bad_work
        .pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("");
    assert!(
        bad_work_msg.contains("waive"),
        "expected unrecognized work subcommand help to mention waive, got: {bad_work_msg}"
    );

    let ww_proof = sign("work.waive", "GOAL-S2", &format!("{w2_id}:deferred to follow-up"));
    let waived_w = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "work", "waive", "--goal", "GOAL-S2", "--node", &w2_id,
                "--why", "deferred to follow-up", "--proof-json", &ww_proof, "--json",
            ],
        ),
        "work waive human route",
    );
    assert_eq!(waived_w["work"]["status"], "waived");

    // 5. Bound single-use decision route for behavior retire + reuse refusal + behavior list --history.
    let dec = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "request", "--goal", "GOAL-S2", "--question", "Retire B-RET?",
                "--option", "keep", "--option", "retire",
                "--trigger", "risk_acceptance_or_control_waiver", "--json",
            ],
        ),
        "decide request",
    );
    let dec_id = dec["decision"]["id"].as_str().unwrap().to_string();
    let prop = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "propose", "--goal", "GOAL-S2", "--decision", &dec_id,
                "--recommend", "retire", "--rationale", "superseded by B-KEEP",
                "--actor", "proposer", "--action", "behavior_retire", "--subject", "B-RET", "--json",
            ],
        ),
        "decide propose behavior_retire",
    );
    let prop_id = prop["proposal"]["id"].as_str().unwrap().to_string();
    let brief = assert_ok_json(
        &run_ro(ws, h, &["proposal", "assess", "--goal", "GOAL-S2", "--proposal", &prop_id, "--brief-only", "--json"]),
        "proposal assess brief",
    );
    let report_path = ws.join("assess_report.txt");
    fs::write(
        &report_path,
        format!(
            "RO_PROPOSAL_ASSESSMENT_BEGIN\n{}\nRO_PROPOSAL_ASSESSMENT_END\n",
            json!({
                "schema": "ro-proposal-assessment/1",
                "request_id": brief["brief"]["request_id"],
                "brief_sha256": brief["brief"]["brief_sha256"],
                "assessor_actor": "advisor-bot",
                "verdict": "pass",
                "outcome_preserving": true,
                "recommended_option": "retire",
                "reason": "safe to retire"
            })
        ),
    )
    .unwrap();
    let pass = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "proposal", "assess", "--goal", "GOAL-S2", "--proposal", &prop_id,
                "--report", report_path.to_str().unwrap(), "--json",
            ],
        ),
        "proposal assess report",
    );
    let pass_id = pass["assessment"]["id"].as_str().unwrap().to_string();
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "decide", "resolve", "--goal", "GOAL-S2", "--id", &dec_id,
                "--option", "retire", "--proposal", &prop_id, "--assessment", &pass_id, "--json",
            ],
        ),
        "decide resolve via pass",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior", "retire", "--id", "B-RET", "--goal", "GOAL-S2",
                "--decision", &dec_id, "--proposal", &prop_id, "--why", "wrong rationale", "--json",
            ],
        ),
        "human_approval_required",
        "rationale mismatch refused",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior", "retire", "--id", "B-RET", "--goal", "GOAL-S2",
                "--decision", &dec_id, "--proposal", &prop_id, "--json",
            ],
        ),
        "behavior retire via bound decision",
    );
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "behavior", "retire", "--id", "B-RET", "--goal", "GOAL-S2",
                "--decision", &dec_id, "--proposal", &prop_id, "--json",
            ],
        ),
        "approval_stale",
        "bound proposal reuse refused",
    );
    let b_def = assert_ok_json(&run_ro(ws, h, &["behavior", "list", "--json"]), "behavior list default");
    assert_eq!(b_def["behaviors"].as_array().unwrap().len(), 1);
    let b_hist = assert_ok_json(&run_ro(ws, h, &["behavior", "list", "--history", "--json"]), "behavior list --history");
    assert_eq!(b_hist["behaviors"].as_array().unwrap().len(), 2);

    // `goal create` and `goal start` must refuse `--preserves` targeting a retired behavior fail-closed.
    for (subcmd, gid) in [("create", "GOAL-BAD-PRESERVE-CREATE"), ("start", "GOAL-BAD-PRESERVE-START")] {
        assert_err_json(
            &run_ro(
                ws,
                h,
                &[
                    "goal", subcmd, "--id", gid, "--title", "Bad preserves", "--outcome", "O-1",
                    "--provenance", "planned", "--deliverable", "DEL-01@v1", "--owner", "rodney",
                    "--preserves", "B-RET", "--json",
                ],
            ),
            "invalid_state_transition",
            &format!("goal {subcmd} --preserves retired behavior refused"),
        );
        assert!(
            !ws.join(".ro/goals").join(gid).exists(),
            "refused {gid} must not persist on disk"
        );
    }

    // 6. Standalone bug report / list / resolve and bugs [--stranded].
    let bug1 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "bug", "report", "--title", "Behavior defect", "--description", "B-KEEP regressed",
                "--behavior", "B-KEEP", "--severity", "blocking", "--repro", "run repro", "--json",
            ],
        ),
        "bug report behavior",
    );
    assert_eq!(bug1["id"], "BUG-0001");
    assert_eq!(bug1["status"], "open");
    assert_eq!(bug1["behavior_id"], "B-KEEP");
    let bug2 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &["bug", "report", "--title", "Stranded bug", "--description", "No owner yet", "--json"],
        ),
        "bug report unlinked",
    );
    assert_eq!(bug2["id"], "BUG-0002");
    let bugs_stranded = assert_ok_json(&run_ro(ws, h, &["bugs", "--stranded", "--json"]), "bugs --stranded");
    assert_eq!(bugs_stranded["stranded"], true);
    assert_eq!(bugs_stranded["defect_behaviors"].as_array().unwrap().len(), 1);
    assert_eq!(bugs_stranded["open_bugs"].as_array().unwrap().len(), 1);
    assert_ok_json(
        &run_ro(ws, h, &["bug", "resolve", "--id", "BUG-0001", "--resolution", "fixed", "--json"]),
        "bug resolve BUG-0001",
    );
    let b_after_resolve = assert_ok_json(&run_ro(ws, h, &["behavior", "list", "--json"]), "behavior list after bug resolve");
    assert_eq!(b_after_resolve["behaviors"][0]["status"], "active");

    // 7. Singular --history on goal/idea/plan/bug lists and refusal of top-level plural aliases.
    // Drive GOAL-ACC to Accepted alongside Cancelled GOAL-S2 and Active GOAL-LIVE.
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal", "create", "--id", "GOAL-ACC", "--title", "Goal to accept", "--outcome", "O-1",
                "--provenance", "planned", "--deliverable", "DEL-01@v1", "--owner", "rodney",
                "--criterion", "Done", "--json",
            ],
        ),
        "create GOAL-ACC",
    );
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "evidence", "record", "--goal", "GOAL-ACC", "--subject", "SC-0001",
                "--kind", "test", "--verdict", "pass", "--summary", "verified", "--json",
            ],
        ),
        "evidence GOAL-ACC",
    );
    let tests_cfg = ws.join(".ro/tests.json");
    write_json(
        &tests_cfg,
        &json!({
            "schema_version": "1.0",
            "command": ["/bin/echo", "ok"]
        }),
    );
    let tests_digest = assert_ok_json(
        &run_ro(ws, h, &["config", "digest", "--kind", "tests", "--path", ".ro/tests.json", "--json"]),
        "tests digest",
    );
    let tests_pin_proof = sign("config.pin", "tests", tests_digest["sha256"].as_str().unwrap());
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "config", "pin", "--kind", "tests", "--path", ".ro/tests.json",
                "--actor", "agent", "--proof-json", &tests_pin_proof, "--json",
            ],
        ),
        "pin tests config",
    );
    assert_ok_json(
        &run_ro(ws, h, &["test", "run", "--goal", "GOAL-ACC", "--config", ".ro/tests.json", "--json"]),
        "test run GOAL-ACC",
    );
    let cert_proof = sign("certify.record", "GOAL-ACC", "Pass:certified");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "certify", "record", "--goal", "GOAL-ACC", "--verdict", "pass",
                "--summary", "certified", "--actor", "agent", "--proof-json", &cert_proof, "--json",
            ],
        ),
        "certify record GOAL-ACC",
    );
    assert_ok_json(&run_ro(ws, h, &["close", "--goal", "GOAL-ACC", "--json"]), "close GOAL-ACC");
    let acc_rpt = assert_ok_json(
        &run_ro(ws, h, &["goal", "acceptance-report", "--goal", "GOAL-ACC", "--json"]),
        "acceptance-report GOAL-ACC",
    );
    let acc_digest = acc_rpt["report"]["digest"].as_str().unwrap();
    let acc_proof = sign("goal.accept", "GOAL-ACC", &format!("GOAL-ACC:{acc_digest}"));
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "goal", "accept", "--goal", "GOAL-ACC", "--actor", "agent",
                "--reviewed", acc_digest, "--proof-json", &acc_proof, "--json",
            ],
        ),
        "accept GOAL-ACC",
    );
    let cancel_proof = sign("goal.cancel", "GOAL-S2", "done with test");
    assert_ok_json(
        &run_ro(ws, h, &["goal", "cancel", "--goal", "GOAL-S2", "--why", "done with test", "--proof-json", &cancel_proof, "--json"]),
        "cancel GOAL-S2",
    );
    let g_def = assert_ok_json(&run_ro(ws, h, &["goal", "list", "--json"]), "goal list default");
    let g_def_ids: Vec<&str> = g_def["goals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| g["goal_id"].as_str().unwrap())
        .collect();
    assert_eq!(g_def_ids, vec!["GOAL-LIVE"], "default goal list omits both Accepted and Cancelled");
    let g_hist = assert_ok_json(&run_ro(ws, h, &["goal", "list", "--history", "--json"]), "goal list --history");
    let g_hist_pairs: Vec<(&str, &str)> = g_hist["goals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|g| (g["goal_id"].as_str().unwrap(), g["status"].as_str().unwrap()))
        .collect();
    assert_eq!(
        g_hist_pairs,
        vec![("GOAL-ACC", "accepted"), ("GOAL-LIVE", "active"), ("GOAL-S2", "cancelled")],
        "goal list --history includes Accepted, Active, and Cancelled deterministically"
    );

    // Ideas: Active and Parked remain in default list; Discarded and Promoted are omitted until --history.
    assert_ok_json(&run_ro(ws, h, &["idea", "capture", "--id", "IDEA-ACTIVE", "--title", "Active Idea", "--json"]), "idea active");
    assert_ok_json(&run_ro(ws, h, &["idea", "capture", "--id", "IDEA-PARKED", "--title", "Parked Idea", "--json"]), "idea parked");
    assert_ok_json(&run_ro(ws, h, &["idea", "park", "--id", "IDEA-PARKED", "--json"]), "park idea");
    assert_ok_json(&run_ro(ws, h, &["idea", "capture", "--id", "IDEA-DISCARDED", "--title", "Discarded Idea", "--json"]), "idea discarded");
    assert_ok_json(&run_ro(ws, h, &["idea", "discard", "--id", "IDEA-DISCARDED", "--why", "obsolete", "--json"]), "discard idea");
    assert_ok_json(&run_ro(ws, h, &["idea", "capture", "--id", "IDEA-PROMOTED", "--title", "Promoted Idea", "--json"]), "idea promoted");
    assert_ok_json(&run_ro(ws, h, &["idea", "status", "--id", "IDEA-PROMOTED", "--status", "promoted", "--json"]), "promote idea");
    let i_def = assert_ok_json(&run_ro(ws, h, &["idea", "list", "--json"]), "idea list default");
    let i_def_ids: Vec<&str> = i_def["ideas"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        i_def_ids,
        vec!["IDEA-ACTIVE", "IDEA-PARKED"],
        "default idea list omits Discarded and Promoted"
    );
    let i_hist = assert_ok_json(&run_ro(ws, h, &["idea", "list", "--history", "--json"]), "idea list --history");
    let i_hist_pairs: Vec<(&str, &str)> = i_hist["ideas"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| (i["id"].as_str().unwrap(), i["status"].as_str().unwrap()))
        .collect();
    assert_eq!(
        i_hist_pairs,
        vec![
            ("IDEA-ACTIVE", "active"),
            ("IDEA-DISCARDED", "discarded"),
            ("IDEA-PARKED", "parked"),
            ("IDEA-PROMOTED", "promoted"),
        ],
        "idea list --history includes Discarded and Promoted deterministically"
    );

    // Plans: Draft and Approved remain in default list; Closed is omitted until --history.
    assert_ok_json(&run_ro(ws, h, &["plan", "create", "--id", "PLAN-DRAFT", "--title", "Draft Plan", "--json"]), "plan draft");
    assert_ok_json(&run_ro(ws, h, &["plan", "create", "--id", "PLAN-APPROVED", "--title", "Approved Plan", "--json"]), "plan approved");
    let plan_app_proof = sign("plan.approve", "PLAN-APPROVED", "PLAN-APPROVED");
    assert_ok_json(
        &run_ro(ws, h, &["plan", "approve", "--id", "PLAN-APPROVED", "--proof-json", &plan_app_proof, "--json"]),
        "approve plan",
    );
    assert_ok_json(&run_ro(ws, h, &["plan", "create", "--id", "PLAN-CLOSED", "--title", "Closed Plan", "--json"]), "plan closed");
    let plan_close_app_proof = sign("plan.approve", "PLAN-CLOSED", "PLAN-CLOSED");
    assert_ok_json(
        &run_ro(ws, h, &["plan", "approve", "--id", "PLAN-CLOSED", "--proof-json", &plan_close_app_proof, "--json"]),
        "approve plan before close",
    );
    assert_ok_json(&run_ro(ws, h, &["plan", "close", "--id", "PLAN-CLOSED", "--json"]), "close plan");
    let p_def = assert_ok_json(&run_ro(ws, h, &["plan", "list", "--json"]), "plan list default");
    let p_def_ids: Vec<&str> = p_def["plans"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        p_def_ids,
        vec!["PLAN-APPROVED", "PLAN-DRAFT"],
        "default plan list omits Closed"
    );
    let p_hist = assert_ok_json(&run_ro(ws, h, &["plan", "list", "--history", "--json"]), "plan list --history");
    let p_hist_pairs: Vec<(&str, &str)> = p_hist["plans"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["id"].as_str().unwrap(), p["status"].as_str().unwrap()))
        .collect();
    assert_eq!(
        p_hist_pairs,
        vec![
            ("PLAN-APPROVED", "approved"),
            ("PLAN-CLOSED", "closed"),
            ("PLAN-DRAFT", "draft"),
        ],
        "plan list --history includes Closed deterministically"
    );

    // Standalone bugs: default omits Resolved BUG-0001; --history includes both BUG-0001 and BUG-0002.
    let bug_def = assert_ok_json(&run_ro(ws, h, &["bug", "list", "--json"]), "bug list default");
    let bug_def_ids: Vec<&str> = bug_def["bugs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["id"].as_str().unwrap())
        .collect();
    assert_eq!(bug_def_ids, vec!["BUG-0002"]);
    let bug_hist = assert_ok_json(&run_ro(ws, h, &["bug", "list", "--history", "--json"]), "bug list --history");
    let bug_hist_ids: Vec<&str> = bug_hist["bugs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["id"].as_str().unwrap())
        .collect();
    assert_eq!(bug_hist_ids, vec!["BUG-0001", "BUG-0002"]);

    for plural in ["goals", "ideas", "plans", "outcomes", "behaviors", "findings"] {
        assert_err_json(
            &run_ro(ws, h, &[plural, "--json"]),
            "invalid_argument",
            &format!("plural {plural} refused"),
        );
    }
}

// verifies: B-0c6a57cf, B-6da78d5f
#[test]
fn batch_2b_slice_3_cli_end_to_end() {
    let ws_dir = TempDir::new().unwrap();
    let home_dir = TempDir::new().unwrap();
    let ws = ws_dir.path();
    let h = home_dir.path();

    assert_ok_json(
        &run_ro(ws, h, &["init", "--name", "slice3-cli", "--repo-id", "REPO-S3-CLI", "--json"]),
        "init",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &["authority", "keygen", "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json"],
            &[("RO_TEST_PASS", "pw")],
        ),
        "keygen",
    );
    assert_ok_json(
        &run_ro_with_env(
            ws,
            h,
            &[
                "authority", "enable-regulated", "--approver-id", "rodney", "--role", "lead",
                "--key-id", "rodney", "--passphrase-env", "RO_TEST_PASS", "--json",
            ],
            &[("RO_TEST_PASS", "pw")],
        ),
        "enable-regulated",
    );
    let sign = |action: &str, subject: &str, payload: &str| -> String {
        let sig = assert_ok_json(
            &run_ro_with_env(
                ws,
                h,
                &[
                    "authority", "sign-action", "--action", action, "--subject", subject,
                    "--payload", payload, "--key-id", "rodney", "--approver", "rodney",
                    "--role", "lead", "--passphrase-env", "RO_TEST_PASS", "--json",
                ],
                &[("RO_TEST_PASS", "pw")],
            ),
            "sign-action",
        );
        serde_json::to_string(&sig["proof"]).unwrap()
    };

    // Setup confirmed outcome + behavior + standalone bug
    assert_ok_json(&run_ro(ws, h, &["area", "add", "--id", "AREA-1", "--name", "Delivery", "--json"]), "area");
    let area_proof = sign("area.confirm", "AREA-1", "AREA-1");
    assert_ok_json(&run_ro(ws, h, &["area", "confirm", "--id", "AREA-1", "--proof-json", &area_proof, "--json"]), "area confirm");
    assert_ok_json(&run_ro(ws, h, &["outcome", "add", "--id", "O-S3", "--statement", "Durable idea and plan lifecycle", "--area", "AREA-1", "--json"]), "outcome add");
    let out_proof = sign("outcome.confirm", "O-S3", "O-S3");
    assert_ok_json(&run_ro(ws, h, &["outcome", "confirm", "--id", "O-S3", "--proof-json", &out_proof, "--json"]), "outcome confirm");
    assert_ok_json(&run_ro(ws, h, &["behavior", "add", "--id", "B-S3-KEEP", "--outcome", "O-S3", "--statement", "Keep behavior", "--applies-to", "src/**", "--json"]), "behavior add");
    assert_ok_json(&run_ro(ws, h, &["behavior", "add", "--id", "B-S3-RET", "--outcome", "O-S3", "--statement", "Retire behavior", "--applies-to", "src/**", "--json"]), "behavior add 2");
    let bug = assert_ok_json(
        &run_ro(ws, h, &["bug", "report", "--title", "CLI defect", "--description", "Defect desc", "--behavior", "B-S3-KEEP", "--json"]),
        "bug report",
    );
    let bug_id = bug["bug"]["id"].as_str().unwrap().to_string();

    // 1. Idea capture -> refine -> evaluate -> rename -> park -> reopen -> to-goal (promote) -> to-plan
    // Invalid inline --assumption on capture must fail atomically without writing .ro/ideas/<id>.json
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "idea", "capture", "--id", "IDEA-BAD-ASM", "--title", "Bad Capture",
                "--assumption", "stmt|not_valid_assessment", "--json",
            ],
        ),
        "invalid_argument",
        "idea capture invalid inline assumption",
    );
    assert!(
        !ws.join(".ro/ideas/IDEA-BAD-ASM.json").exists(),
        "failed idea capture with invalid inline --assumption must not persist idea file"
    );
    assert_ok_json(
        &run_ro(ws, h, &["idea", "capture", "--id", "IDEA-RAW", "--title", "Raw Idea", "--need", "Need durable plans", "--json"]),
        "idea capture",
    );
    let refined = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "idea", "refine", "--id", "IDEA-RAW",
                "--assumption", "Zero external crates|supported",
                "--question", "What about CRLF?",
                "--constraint", "Keep Cargo.lock unchanged",
                "--constraint", "Keep unicode_nfd.rs byte-identical",
                "--option", "In-tree NFC|Self-contained table",
                "--outcome", "Durable plans",
                "--json",
            ],
        ),
        "idea refine",
    );
    assert_eq!(refined["idea"]["revision"], 2);
    assert_ok_json(
        &run_ro(ws, h, &["idea", "refine", "--id", "IDEA-RAW", "--answer", "Q-0001|Fold CRLF to LF", "--json"]),
        "idea refine answer",
    );

    // Invalid evaluation assessment refused
    assert_err_json(
        &run_ro(
            ws,
            h,
            &[
                "idea", "evaluate", "--id", "IDEA-RAW", "--focus", "Fit",
                "--dimension", "speed|invalid_word|rationale", "--recommendation", "continue",
                "--summary", "summary", "--json",
            ],
        ),
        "invalid_argument",
        "bad eval assessment",
    );
    let eval1 = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "idea", "evaluate", "--id", "IDEA-RAW", "--focus", "Fit",
                "--dimension", "offline|supported|Zero network",
                "--recommendation", "continue", "--summary", "Ready for plan",
                "--question", "Check blocked composition?", "--json",
            ],
        ),
        "idea evaluate",
    );
    assert_eq!(eval1["evaluation"]["id"], "EVAL-0001");
    assert_eq!(eval1["idea"]["revision"], 3);

    // Rename before links
    let renamed = assert_ok_json(
        &run_ro(ws, h, &["idea", "rename", "--id", "IDEA-RAW", "--to", "IDEA-DURABLE", "--json"]),
        "idea rename",
    );
    assert_eq!(renamed["idea"]["id"], "IDEA-DURABLE");

    // Promote without --from-defect refused
    assert_err_json(
        &run_ro(ws, h, &["idea", "promote", "--id", "IDEA-DURABLE", "--outcome", "O-S3", "--title", "Fix", "--criterion", "Works", "--json"]),
        "invalid_argument",
        "promote missing --from-defect",
    );

    // Promote / to-goal with --from-defect keeps idea Active & migrated_from_gdd: false
    let promoted = assert_ok_json(
        &run_ro(
            ws,
            h,
            &[
                "idea", "promote", "--id", "IDEA-DURABLE", "--from-defect", &bug_id,
                "--outcome", "O-S3", "--title", "Fix CLI defect", "--criterion", "Bug fixed", "--json",
            ],
        ),
        "idea promote defect goal",
    );
    assert_eq!(promoted["idea"]["status"], "active");
    let def_goal_id = promoted["goal"]["goal_id"].as_str().unwrap().to_string();
    assert_eq!(promoted["detail"].get("migrated_from_gdd"), None);

    // Discard refused while linked defect goal is in-flight
    assert_err_json(
        &run_ro(ws, h, &["idea", "discard", "--id", "IDEA-DURABLE", "--why", "nope", "--json"]),
        "invalid_state_transition",
        "discard refused while goal in-flight",
    );

    // Cancel defect goal so zero non-terminal goals exist for ro next Rows 20-22
    let cancel_def_proof = sign("goal.cancel", &def_goal_id, "done testing defect goal");
    assert_ok_json(
        &run_ro(
            ws,
            h,
            &["goal", "cancel", "--goal", &def_goal_id, "--why", "done testing defect goal", "--proof-json", &cancel_def_proof, "--json"],
        ),
        "cancel defect goal",
    );

    // Peel paired plan via idea to-plan
    let peeled = assert_ok_json(
        &run_ro(ws, h, &["idea", "to-plan", "--id", "IDEA-DURABLE", "--plan", "PLAN-S3", "--title", "Slice 3 CLI Plan", "--json"]),
        "idea to-plan",
    );
    assert_eq!(peeled["idea"]["status"], "active");
    assert!(ws.join(".ro/plans/PLAN-S3.md").is_file());
    assert!(ws.join(".ro/plans/PLAN-S3.json").is_file());

    // Author 2 slices in PLAN-S3.md
    let md = r#"Plan: Slice 3 CLI Plan
===============================================================================

> Status: draft
> Idea: IDEA-DURABLE
> Preserves: —
> Retires: —

## Concept

CLI test concept.

## Workflows

CLI test workflows.

## Specifications

### Acceptance criteria

**Slice 1: First**
Outcome: O-S3
Constraint: Cargo.lock
1. Criterion one.

**Slice 2: Second**
Outcome: Durable idea and plan lifecycle (O-S3)
Constraint: unicode_nfd.rs
1. Criterion two.

### Work

- **Build slice one** — implement — `src/one.rs` — slice 1
- **Build slice two** — implement — `src/two.rs` — slice 2
"#;
    fs::write(ws.join(".ro/plans/PLAN-S3.md"), md).unwrap();

    // plan specify overlap refused; disjoint succeeds
    assert_err_json(
        &run_ro(ws, h, &["plan", "specify", "--plan", "PLAN-S3", "--preserves", "B-S3-KEEP", "--retires", "B-S3-KEEP", "--json"]),
        "invalid_argument",
        "plan specify overlap",
    );
    assert_ok_json(
        &run_ro(ws, h, &["plan", "specify", "--plan", "PLAN-S3", "--preserves", "B-S3-KEEP", "--retires", "B-S3-RET", "--json"]),
        "plan specify disjoint",
    );

    // ro next -> Row 20 approve_plan with populated plan_slices_pending
    let next20 = assert_ok_json(&run_ro(ws, h, &["next", "--json"]), "next row 20");
    assert_eq!(next20["next"]["action"], "approve_plan");
    assert_eq!(next20["plan_slices_pending"].as_array().unwrap().len(), 2);
    assert_eq!(next20["plan_slices_pending"][0]["state"], "unapproved");

    // Get live digest via plan show and approve with --reviewed
    let show = assert_ok_json(&run_ro(ws, h, &["plan", "show", "--plan", "PLAN-S3", "--json"]), "plan show");
    let digest = show["v1_digest"].as_str().unwrap().to_string();
    let app_proof = sign("plan.approve", "PLAN-S3", &format!("PLAN-S3:{digest}"));
    assert_ok_json(
        &run_ro(ws, h, &["plan", "approve", "--plan", "PLAN-S3", "--reviewed", &digest, "--proof-json", &app_proof, "--json"]),
        "plan approve",
    );

    // ro next -> Row 21 ready_plan_slice
    let next21 = assert_ok_json(&run_ro(ws, h, &["next", "--json"]), "next row 21");
    assert_eq!(next21["next"]["action"], "ready_plan_slice");
    assert_eq!(next21["plan_slices_pending"][0]["state"], "unready");

    // Ready slice 1 -> ro next -> Row 22 emit_plan_slice
    let ready1_proof = sign("plan.ready", "PLAN-S3", &format!("PLAN-S3:1:{digest}"));
    assert_ok_json(
        &run_ro(ws, h, &["plan", "ready", "--plan", "PLAN-S3", "--slice", "1", "--proof-json", &ready1_proof, "--json"]),
        "plan ready slice 1",
    );
    let next22 = assert_ok_json(&run_ro(ws, h, &["next", "--json"]), "next row 22");
    assert_eq!(next22["next"]["action"], "emit_plan_slice");
    assert_eq!(next22["plan_slices_pending"][0]["state"], "ready");

    // Mixed ready/unready `--all` refuses human_approval_required with zero emitted goals
    assert_err_json(
        &run_ro(ws, h, &["plan", "emit", "--plan", "PLAN-S3", "--all", "--json"]),
        "human_approval_required",
        "emit --all mixed ready/unready refused",
    );

    // Emit slice 1 cleanly
    let emit1 = assert_ok_json(
        &run_ro(ws, h, &["plan", "emit", "--plan", "PLAN-S3", "--slice", "1", "--json"]),
        "plan emit slice 1",
    );
    let g1_id = emit1["emitted_goals"][0]["goal"]["goal_id"].as_str().unwrap().to_string();
    assert_eq!(
        emit1["emitted_goals"][0]["detail"]["constraints"],
        json!(["Keep Cargo.lock unchanged"])
    );
    assert_eq!(
        emit1["emitted_goals"][0]["detail"]["preserved_behaviors"],
        json!(["B-S3-KEEP"])
    );

    // Cancel emitted goal -> slice 1 reopens to unemitted with cancelled_goal
    let cancel1_proof = sign("goal.cancel", &g1_id, "rework slice 1");
    assert_ok_json(
        &run_ro(ws, h, &["goal", "cancel", "--goal", &g1_id, "--why", "rework slice 1", "--proof-json", &cancel1_proof, "--json"]),
        "cancel g1",
    );
    let next_reopen = assert_ok_json(&run_ro(ws, h, &["next", "--json"]), "next after cancel");
    assert_eq!(next_reopen["next"]["action"], "ready_plan_slice");
    assert_eq!(next_reopen["plan_slices_pending"][0]["cancelled_goal"], g1_id);

    // plan slice --action bogus refused (Rule 17); drop slices 1 & 2 -> plan close succeeds!
    assert_err_json(
        &run_ro(ws, h, &["plan", "slice", "--plan", "PLAN-S3", "--slice", "1", "--action", "bogus", "--json"]),
        "invalid_argument",
        "bad slice action",
    );
    assert_ok_json(&run_ro(ws, h, &["plan", "slice", "--plan", "PLAN-S3", "--slice", "1", "--action", "drop", "--why", "dropped 1", "--json"]), "drop 1");
    assert_err_json(&run_ro(ws, h, &["plan", "close", "--plan", "PLAN-S3", "--json"]), "invalid_state_transition", "close refused while slice 2 pending");
    assert_ok_json(&run_ro(ws, h, &["plan", "slice", "--plan", "PLAN-S3", "--slice", "2", "--action", "drop", "--why", "dropped 2", "--json"]), "drop 2");
    let closed = assert_ok_json(&run_ro(ws, h, &["plan", "close", "--plan", "PLAN-S3", "--json"]), "plan close");
    assert_eq!(closed["plan"]["status"], "closed");

    // plan new + plan drop
    assert_ok_json(&run_ro(ws, h, &["plan", "new", "--id", "PLAN-NEW", "--title", "Fresh Plan", "--json"]), "plan new");
    let dropped = assert_ok_json(&run_ro(ws, h, &["plan", "drop", "--plan", "PLAN-NEW", "--why", "abandoned", "--json"]), "plan drop");
    assert_eq!(dropped["plan"]["disposition"], "dropped");
}

// ---------------------------------------------------------------------------
// Batch 2B Slice 4: controller-gated hooks install/run E2E + seeded property tests
// ---------------------------------------------------------------------------

fn run_ro_with_stdin_and_env(
    cwd: &Path,
    home: &Path,
    args: &[&str],
    stdin_data: &str,
    extra_env: &[(&str, &str)],
) -> Output {
    use std::io::Write;
    use std::process::Stdio;
    let mut cmd = Command::new(staged_ro_bin(home));
    cmd.current_dir(cwd)
        .env("PATH", path_without_node())
        .env("HOME", home)
        .env("USERPROFILE", home)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let mut child = spawn_with_etxtbsy_retry(&mut cmd, "spawn compiled ro with stdin");
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(stdin_data.as_bytes());
    }
    child.wait_with_output().expect("wait for ro with stdin")
}

fn run_git_in(ws: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(ws)
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("failed to run git {:?}: {e}", args));
    assert!(
        out.status.success(),
        "git {:?} failed (code={:?}):\nstdout: {}\nstderr: {}",
        args,
        out.status.code(),
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn init_clean_git_repo(ws: &Path) {
    run_git_in(ws, &["init", "-b", "main"]);
    run_git_in(ws, &["config", "user.name", "Test User"]);
    run_git_in(ws, &["config", "user.email", "test@example.com"]);
    fs::write(ws.join("README.md"), "init\n").unwrap();
    run_git_in(ws, &["add", "README.md"]);
    run_git_in(ws, &["commit", "-m", "initial"]);
}

struct Slice4TestClock(u64);
impl ro_core::clock::Clock for Slice4TestClock {
    fn now_unix_secs(&self) -> u64 {
        self.0
    }
}

/// Initializes a `.ro` workspace with a confirmed outcome and creates an active goal `goal_id`
/// with an open work item (so `close-check` fails deterministically until completed/closed).
fn seed_unclosed_ro_goal_in_repo(ws: &Path, home: &Path, goal_id: &str) {
    use ro_authority::digest::compute_action_digest;
    use ro_authority::keystore::{
        generate_nonce, sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
    };
    use ro_authority::verifier::{ApprovalSubmission, AuthorityVerifier};
    use ro_core::engine::{CreateGoalInput, RoEngine};
    use ro_core::types::RepoCapabilities;
    use std::collections::BTreeMap;
    use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
    use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
    use suite_contracts::CONTRACT_SCHEMA_VERSION;

    let clock = Slice4TestClock(1_796_520_000);
    let engine = if ws.join(".ro/repo.json").is_file() {
        RoEngine::open(ws, &clock).expect("open ro engine")
    } else {
        RoEngine::init(
            ws,
            "hook-e2e-repo",
            Some("REPO-HOOKS".into()),
            RepoCapabilities::default(),
            &clock,
        )
        .expect("init ro engine")
    };

    let ks = EncryptedFileKeyStore::new(home.join(".ro/keys"), "pw".to_string());
    let pub_key = if let Ok(pk) = ks.public_key_hex("alice") {
        pk
    } else {
        ks.generate_key("alice").unwrap()
    };
    if !ws.join(".ro/authority-policy.json").is_file() {
        let mut policy = AuthorityPolicy {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            repo_id: "REPO-HOOKS".into(),
            sod_mode: SoDMode::Regulated,
            trusted_approver_keys: BTreeMap::from([("alice".into(), pub_key)]),
            trusted_suite_issuer_keys: BTreeMap::new(),
            four_eyes_roles: BTreeMap::new(),
            policy_signature_hex: String::new(),
        };
        sign_authority_policy(&ks, "alice", &mut policy).unwrap();
        let verifier = AuthorityVerifier::from_home_dir(engine.store(), "REPO-HOOKS", home, &clock)
            .unwrap();
        verifier.enable_regulated(&policy, true).unwrap();
    }

    let _ = engine.area_add("AREA-H", "Hooks", "Hook area");
    let _ = engine.outcome_add("O-HOOKS", "Hook close-check outcome", Some("AREA-H".into()), vec![]);
    let dig = compute_action_digest("outcome.confirm", "O-HOOKS", b"O-HOOKS");
    let tok = sign_person_token(
        &ks,
        "alice",
        "alice",
        "lead",
        dig,
        1_796_520_000,
        1_796_520_600,
        generate_nonce(),
    )
    .unwrap();
    let _ = engine.outcome_confirm(
        "O-HOOKS",
        "agent",
        home,
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(tok)),
    );

    engine
        .goal_create(CreateGoalInput {
            goal_id: goal_id.to_string(),
            title: format!("Hook Goal {goal_id}"),
            outcome_id: "O-HOOKS".to_string(),
            criteria: vec!["Criterion 1".to_string()],
            constraints: vec![],
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Unlinked,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "alice".to_string(),
                break_glass_reason: Some("hook test".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            actor: "agent".to_string(),
        })
        .expect("goal_create");
    engine
        .work_add(
            goal_id,
            "Unfinished work item",
            "engineering",
            "implement",
            vec!["src/lib.rs".to_string()],
            "agent",
        )
        .expect("work_add");
}

fn mark_ro_goal_cancelled_in_repo(ws: &Path, home: &Path, goal_id: &str) {
    use ro_authority::digest::compute_action_digest;
    use ro_authority::keystore::{generate_nonce, sign_person_token, EncryptedFileKeyStore};
    use ro_authority::verifier::ApprovalSubmission;
    use ro_core::engine::RoEngine;
    use suite_contracts::approval::ApprovalProof;

    let clock = Slice4TestClock(1_796_520_100);
    let engine = RoEngine::open(ws, &clock).expect("open ro engine");
    let ks = EncryptedFileKeyStore::new(home.join(".ro/keys"), "pw".to_string());
    let dig = compute_action_digest("goal.cancel", goal_id, b"closed for hook pass check");
    let tok = sign_person_token(
        &ks,
        "alice",
        "alice",
        "lead",
        dig,
        1_796_520_100,
        1_796_520_700,
        generate_nonce(),
    )
    .unwrap();
    engine
        .goal_cancel(
            goal_id,
            "closed for hook pass check",
            "agent",
            home,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(tok)),
        )
        .expect("goal_cancel");
}

// verifies: B-a5ec6a00
#[test]
fn slice4_hooks_install_honors_core_hooks_path_chains_pre_push_and_refuses_foreign_without_force() {
    use ro_cli::hooks::{hooks_install, CHAINED_PRE_PUSH, MANAGED_HOOKS, RO_HOOK_MARKER};

    let dir = TempDir::new().unwrap();
    init_clean_git_repo(dir.path());

    let custom_hooks = dir.path().join(".custom-hooks");
    fs::create_dir_all(&custom_hooks).unwrap();
    run_git_in(dir.path(), &["config", "core.hooksPath", ".custom-hooks"]);

    // Existing foreign pre-push hook (e.g. git lfs) chains cleanly to pre-push.chained
    let marker_file = dir.path().join("chained_ran.txt");
    let lfs_script = format!(
        "#!/bin/sh\necho \"chained:$1\" > '{}'\nexit 0\n",
        marker_file.display()
    );
    let pre_push_path = custom_hooks.join("pre-push");
    fs::write(&pre_push_path, &lfs_script).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&pre_push_path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    let home = TempDir::new().unwrap();
    let ro_bin = staged_ro_bin(home.path());
    let res = hooks_install(dir.path(), false, Some(&ro_bin), "2026-12-05T18:00:00Z").unwrap();
    assert_eq!(res.hooks.len(), 3);
    assert!(res.chained_pre_push.is_some());
    assert_eq!(
        fs::read_to_string(custom_hooks.join(CHAINED_PRE_PUSH)).unwrap(),
        lfs_script
    );
    for name in MANAGED_HOOKS {
        let content = fs::read_to_string(custom_hooks.join(name)).unwrap();
        assert!(content.contains(RO_HOOK_MARKER), "{name} missing marker");
    }

    // Executing the installed pre-push hook script runs pre-push.chained first and propagates non-zero exit
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Stdio;
        let out = Command::new(&pre_push_path)
            .current_dir(dir.path())
            .arg("origin")
            .stdin(Stdio::null())
            .output()
            .expect("run installed pre-push");
        assert!(out.status.success(), "installed pre-push failed: {:?}", out);
        assert_eq!(
            fs::read_to_string(&marker_file).unwrap().trim(),
            "chained:origin"
        );

        // If pre-push.chained fails (exit 42), installed pre-push MUST abort with 42 before running ro
        let failing_chained = "#!/bin/sh\nexit 42\n";
        let chained_path = custom_hooks.join(CHAINED_PRE_PUSH);
        fs::write(&chained_path, failing_chained).unwrap();
        fs::set_permissions(&chained_path, fs::Permissions::from_mode(0o755)).unwrap();
        let fail_out = Command::new(&pre_push_path)
            .current_dir(dir.path())
            .arg("origin")
            .stdin(Stdio::null())
            .output()
            .expect("run failing chained pre-push");
        assert_eq!(fail_out.status.code(), Some(42));
    }

    // Re-running hooks install over # ro-managed-hook succeeds cleanly with no backups
    let res2 = hooks_install(dir.path(), false, None, "2026-12-05T18:01:00Z").unwrap();
    assert!(res2.backups.is_empty());

    // Legacy # gdd-managed-hook in pre-commit is treated as non-ro -> refuses surface_unowned_conflict and writes nothing
    let legacy_gdd = "#!/bin/sh\n# gdd-managed-hook: pre-commit\nexit 0\n";
    fs::write(custom_hooks.join("pre-commit"), legacy_gdd).unwrap();
    let err = hooks_install(dir.path(), false, None, "2026-12-05T18:02:00Z").unwrap_err();
    assert_eq!(err.code_str(), "surface_unowned_conflict");
    assert_eq!(
        fs::read_to_string(custom_hooks.join("pre-commit")).unwrap(),
        legacy_gdd
    );

    // Differing foreign pre-push alongside existing pre-push.chained also refuses without --force
    let other_pre_push = "#!/bin/sh\necho other-pre-push\n";
    fs::write(custom_hooks.join("pre-push"), other_pre_push).unwrap();
    let err2 = hooks_install(dir.path(), false, None, "2026-12-05T18:03:00Z").unwrap_err();
    assert_eq!(err2.code_str(), "surface_unowned_conflict");
    assert_eq!(
        fs::read_to_string(custom_hooks.join("pre-push")).unwrap(),
        other_pre_push
    );

    // With --force, conflicting hooks are backed up verbatim to .ro/hook-backups/<timestamp>/
    let forced = hooks_install(dir.path(), true, None, "2026-12-05T18:04:00Z").unwrap();
    assert_eq!(forced.backups.len(), 2);
    let bk_pre_commit = forced
        .backups
        .iter()
        .find(|b| b.hook == "pre-commit")
        .expect("pre-commit backup");
    assert_eq!(
        fs::read_to_string(dir.path().join(&bk_pre_commit.backup_path)).unwrap(),
        legacy_gdd
    );
    let bk_pre_push = forced
        .backups
        .iter()
        .find(|b| b.hook == "pre-push")
        .expect("pre-push backup");
    assert_eq!(
        fs::read_to_string(dir.path().join(&bk_pre_push.backup_path)).unwrap(),
        other_pre_push
    );
    assert!(fs::read_to_string(custom_hooks.join("pre-commit"))
        .unwrap()
        .contains(RO_HOOK_MARKER));
}

// verifies: B-a5ec6a00
#[test]
fn slice4_hooks_run_end_to_end_merge_head_remote_tracking_and_failing_close_check() {
    use ro_cli::hooks::{collect_merge_heads, hooks_run, pushed_goal_branches};

    let home = TempDir::new().unwrap();
    let remote_bare = TempDir::new().unwrap();
    run_git_in(remote_bare.path(), &["init", "--bare", "-b", "main"]);

    let dir = TempDir::new().unwrap();
    let ws = dir.path();
    init_clean_git_repo(ws);
    // Initialize `.ro` on main first (realistic repo layout: shared authority policy & confirmed outcome on main)
    seed_unclosed_ro_goal_in_repo(ws, home.path(), "GOAL-MAIN-INIT");
    mark_ro_goal_cancelled_in_repo(ws, home.path(), "GOAL-MAIN-INIT");
    run_git_in(ws, &["add", "."]);
    run_git_in(ws, &["commit", "-m", "init ro on main"]);
    run_git_in(
        ws,
        &[
            "remote",
            "add",
            "origin",
            remote_bare.path().to_str().unwrap(),
        ],
    );
    run_git_in(ws, &["push", "-u", "origin", "main"]);
    let main_base = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();

    // 1. Unknown --hook fails closed with invalid_argument (both library and CLI)
    let err = hooks_run(ws, "post-checkout", None, "", &[]).unwrap_err();
    assert_eq!(err.code_str(), "invalid_argument");
    assert_err_json(
        &run_ro(
            ws,
            home.path(),
            &["hooks", "run", "--hook", "post-checkout", "--json"],
        ),
        "invalid_argument",
        "unknown hook CLI refusal",
    );

    // 2. Create local goal/GOAL-FAIL with an active unclosed goal (open work item -> close-check MUST fail)
    run_git_in(ws, &["checkout", "-b", "goal/GOAL-FAIL"]);
    seed_unclosed_ro_goal_in_repo(ws, home.path(), "GOAL-FAIL");
    fs::write(ws.join("feature_local.txt"), "local goal work\n").unwrap();
    run_git_in(ws, &["add", "."]);
    run_git_in(ws, &["commit", "-m", "unclosed local goal work"]);
    let local_goal_sha = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();

    // 3. WIP push of goal/GOAL-FAIL to refs/heads/goal/GOAL-FAIL skips cleanly (exit 0)
    let wip_stdin = format!(
        "refs/heads/goal/GOAL-FAIL {local_goal_sha} refs/heads/goal/GOAL-FAIL {}\n",
        "0".repeat(40)
    );
    let wip_out = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &wip_stdin,
        &[],
    );
    let wip_json = assert_ok_json(&wip_out, "WIP goal push skip");
    assert_eq!(wip_json["passed"], json!(true));
    assert_eq!(wip_json["skipped"], json!("no_inflight_goal"));

    // 4. Create a second goal branch pushed to origin, then delete its local branch so ONLY
    //    remote-tracking refs/remotes/origin/goal/GOAL-REMOTE exists!
    run_git_in(ws, &["checkout", "main"]);
    run_git_in(ws, &["checkout", "-b", "goal/GOAL-REMOTE"]);
    seed_unclosed_ro_goal_in_repo(ws, home.path(), "GOAL-REMOTE");
    fs::write(ws.join("feature_remote.txt"), "remote tracked goal work\n").unwrap();
    run_git_in(ws, &["add", "."]);
    run_git_in(ws, &["commit", "-m", "unclosed remote goal work"]);
    let remote_goal_sha = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    run_git_in(ws, &["push", "origin", "goal/GOAL-REMOTE"]);
    run_git_in(ws, &["checkout", "main"]);
    run_git_in(ws, &["branch", "-D", "goal/GOAL-REMOTE"]);
    run_git_in(ws, &["fetch", "origin"]);

    // 5. MERGE_HEAD-file merge heads (alone AND combined with GITHEAD_<sha>)
    let git_dir_raw = run_git_in(ws, &["rev-parse", "--git-dir"]);
    let git_dir = ws.join(git_dir_raw.trim());
    let merge_head_path = git_dir.join("MERGE_HEAD");

    // 5a. On main with NO merge in progress: pre-commit and pre-merge-commit skip cleanly
    let idle_pc = assert_ok_json(
        &run_ro(ws, home.path(), &["hooks", "run", "--hook", "pre-commit", "--json"]),
        "pre-commit no merge",
    );
    assert_eq!(idle_pc["skipped"], json!("no_inflight_goal"));
    let idle_pmc = assert_ok_json(
        &run_ro(
            ws,
            home.path(),
            &["hooks", "run", "--hook", "pre-merge-commit", "--json"],
        ),
        "pre-merge-commit no merge",
    );
    assert_eq!(idle_pmc["skipped"], json!("no_inflight_goal"));

    // 5b. MERGE_HEAD-only (no GITHEAD env vars) pointing at remote-tracking goal/GOAL-REMOTE
    fs::write(&merge_head_path, format!("{remote_goal_sha}\n")).unwrap();
    let mh_only = collect_merge_heads(ws, &[]);
    assert_eq!(mh_only, vec![(remote_goal_sha.clone(), None)]);

    // Combined GITHEAD_<local> + MERGE_HEAD containing <local> and <remote> deduplicates cleanly
    fs::write(
        &merge_head_path,
        format!("{local_goal_sha}\n{remote_goal_sha}\n"),
    )
    .unwrap();
    let combined = collect_merge_heads(
        ws,
        &[(
            format!("GITHEAD_{local_goal_sha}"),
            "goal/GOAL-FAIL".to_string(),
        )],
    );
    assert_eq!(combined.len(), 2);
    assert_eq!(combined[0].0, local_goal_sha);
    assert_eq!(combined[0].1.as_deref(), Some("goal/GOAL-FAIL"));
    assert_eq!(combined[1].0, remote_goal_sha);
    assert_eq!(combined[1].1, None);

    // 5c. pre-commit end-to-end via compiled CLI using ONLY MERGE_HEAD for remote-tracking goal/GOAL-REMOTE
    fs::write(&merge_head_path, format!("{remote_goal_sha}\n")).unwrap();
    let pc_fail = run_ro(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-commit", "--json"],
    );
    assert_eq!(
        pc_fail.status.code(),
        Some(1),
        "pre-commit carrying unclosed remote-tracking goal MUST exit non-zero; stdout={} stderr={}",
        String::from_utf8_lossy(&pc_fail.stdout),
        String::from_utf8_lossy(&pc_fail.stderr)
    );
    let pc_json: Value = serde_json::from_slice(&pc_fail.stdout).expect("pre-commit json");
    assert_eq!(pc_json["ok"], json!(false));
    assert_eq!(pc_json["passed"], json!(false));
    assert_eq!(pc_json["error"]["code"], json!("close_gate_refused"));
    assert_eq!(pc_json["checked"][0]["branch"], json!("goal/GOAL-REMOTE"));
    assert_eq!(pc_json["checked"][0]["goal_id"], json!("GOAL-REMOTE"));
    assert_eq!(pc_json["checked"][0]["passed"], json!(false));

    // 5d. pre-merge-commit end-to-end via compiled CLI using GITHEAD_<local> (before MERGE_HEAD exists)
    fs::remove_file(&merge_head_path).unwrap();
    let githead_key = format!("GITHEAD_{local_goal_sha}");
    let pmc_fail = run_ro_with_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-merge-commit", "--json"],
        &[(githead_key.as_str(), "goal/GOAL-FAIL")],
    );
    assert_eq!(pmc_fail.status.code(), Some(1));
    let pmc_json: Value = serde_json::from_slice(&pmc_fail.stdout).expect("pre-merge-commit json");
    assert_eq!(pmc_json["ok"], json!(false));
    assert_eq!(pmc_json["passed"], json!(false));
    assert_eq!(pmc_json["error"]["code"], json!("close_gate_refused"));
    assert_eq!(pmc_json["checked"][0]["branch"], json!("goal/GOAL-FAIL"));
    assert_eq!(pmc_json["checked"][0]["goal_id"], json!("GOAL-FAIL"));

    // 5e. On a non-main branch, pre-commit skips cleanly even when MERGE_HEAD exists
    run_git_in(ws, &["checkout", "goal/GOAL-FAIL"]);
    fs::write(&merge_head_path, format!("{remote_goal_sha}\n")).unwrap();
    let non_main_pc = assert_ok_json(
        &run_ro(ws, home.path(), &["hooks", "run", "--hook", "pre-commit", "--json"]),
        "pre-commit non-main skip",
    );
    assert_eq!(non_main_pc["skipped"], json!("no_inflight_goal"));
    fs::remove_file(&merge_head_path).unwrap();
    run_git_in(ws, &["checkout", "main"]);

    // 6. pre-push to main carrying unclosed local goal/GOAL-FAIL via commit reachability MUST exit non-zero
    run_git_in(ws, &["merge", "--no-ff", "goal/GOAL-FAIL", "-m", "merge local goal"]);
    let merged_local_main = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    let push_local_reach = format!(
        "refs/heads/main {merged_local_main} refs/heads/main {main_base}\n"
    );
    let pp_reach_fail = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &push_local_reach,
        &[],
    );
    assert_eq!(pp_reach_fail.status.code(), Some(1));
    let pp_reach_json: Value = serde_json::from_slice(&pp_reach_fail.stdout).expect("pre-push json");
    assert_eq!(pp_reach_json["ok"], json!(false));
    assert_eq!(pp_reach_json["passed"], json!(false));
    assert_eq!(pp_reach_json["error"]["code"], json!("close_gate_refused"));
    assert_eq!(pp_reach_json["checked"][0]["branch"], json!("goal/GOAL-FAIL"));

    // Reset main to base and test squash-merge pre-push to main for BOTH local AND remote-tracking goal branches
    run_git_in(ws, &["reset", "--hard", &main_base]);
    run_git_in(ws, &["merge", "--squash", "goal/GOAL-FAIL"]);
    run_git_in(ws, &["commit", "-m", "squash local goal"]);
    let squashed_local = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    let push_local_squash = format!(
        "refs/heads/main {squashed_local} refs/heads/main {main_base}\n"
    );
    let carried_sq = pushed_goal_branches(ws, "main", Some("origin"), &push_local_squash).unwrap();
    assert_eq!(carried_sq, vec![("goal/GOAL-FAIL".to_string(), local_goal_sha.clone())]);
    let pp_sq_fail = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &push_local_squash,
        &[],
    );
    assert_eq!(pp_sq_fail.status.code(), Some(1));
    let pp_sq_json: Value = serde_json::from_slice(&pp_sq_fail.stdout).expect("squash pre-push json");
    assert_eq!(pp_sq_json["ok"], json!(false));
    assert_eq!(pp_sq_json["error"]["code"], json!("close_gate_refused"));

    // 7. Reset main to base and squash-merge remote-tracking origin/goal/GOAL-REMOTE into main:
    //    pre-push MUST discover refs/remotes/origin/goal/GOAL-REMOTE and exit non-zero!
    run_git_in(ws, &["reset", "--hard", &main_base]);
    run_git_in(ws, &["merge", "--squash", "origin/goal/GOAL-REMOTE"]);
    run_git_in(ws, &["commit", "-m", "squash remote goal"]);
    let squashed_remote = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    let push_remote_squash = format!(
        "refs/heads/main {squashed_remote} refs/heads/main {main_base}\n"
    );
    let carried_remote =
        pushed_goal_branches(ws, "main", Some("origin"), &push_remote_squash).unwrap();
    assert_eq!(
        carried_remote,
        vec![("goal/GOAL-REMOTE".to_string(), remote_goal_sha.clone())]
    );
    let pp_rem_fail = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &push_remote_squash,
        &[],
    );
    assert_eq!(pp_rem_fail.status.code(), Some(1));
    let pp_rem_json: Value = serde_json::from_slice(&pp_rem_fail.stdout).expect("remote pre-push json");
    assert_eq!(pp_rem_json["ok"], json!(false));
    assert_eq!(pp_rem_json["error"]["code"], json!("close_gate_refused"));
    assert_eq!(pp_rem_json["checked"][0]["branch"], json!("goal/GOAL-REMOTE"));

    // 8. When a carried goal is terminal (Cancelled/Accepted -> CloseCheckSource::Hook outcome = no_goal),
    //    both pre-merge-commit and pre-push to main exit 0 cleanly!
    run_git_in(ws, &["reset", "--hard", &main_base]);
    run_git_in(ws, &["checkout", "-b", "goal/GOAL-DONE"]);
    seed_unclosed_ro_goal_in_repo(ws, home.path(), "GOAL-DONE");
    mark_ro_goal_cancelled_in_repo(ws, home.path(), "GOAL-DONE");
    fs::write(ws.join("done_work.txt"), "terminal goal\n").unwrap();
    run_git_in(ws, &["add", "."]);
    run_git_in(ws, &["commit", "-m", "terminal goal commit"]);
    let done_sha = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    run_git_in(ws, &["checkout", "main"]);

    fs::write(&merge_head_path, format!("{done_sha}\n")).unwrap();
    let pmc_pass = assert_ok_json(
        &run_ro(ws, home.path(), &["hooks", "run", "--hook", "pre-merge-commit", "--json"]),
        "pre-merge-commit terminal goal pass",
    );
    assert_eq!(pmc_pass["passed"], json!(true));
    fs::remove_file(&merge_head_path).unwrap();

    run_git_in(ws, &["merge", "--no-ff", "goal/GOAL-DONE", "-m", "merge done goal"]);
    let merged_done = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    let push_done = format!("refs/heads/main {merged_done} refs/heads/main {main_base}\n");
    let pp_pass = assert_ok_json(
        &run_ro_with_stdin_and_env(
            ws,
            home.path(),
            &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
            &push_done,
            &[],
        ),
        "pre-push terminal goal pass",
    );
    assert_eq!(pp_pass["passed"], json!(true));
}

// verifies: B-a5ec6a00
#[test]
fn seeded_property_hooks_install_conflict_chain_and_backup_state_machine() {
    use rand::rngs::StdRng;
    use rand::{Rng, SeedableRng};
    use ro_cli::hooks::{hooks_install, CHAINED_PRE_PUSH, MANAGED_HOOKS, RO_HOOK_MARKER};

    let mut rng = StdRng::seed_from_u64(0x51C4_B001);
    let dir = TempDir::new().unwrap();
    init_clean_git_repo(dir.path());

    for trial in 0..30 {
        let hdir = dir.path().join(format!(".hooks-t{trial}"));
        fs::create_dir_all(&hdir).unwrap();
        run_git_in(
            dir.path(),
            &["config", "core.hooksPath", &format!(".hooks-t{trial}")],
        );

        // Randomly populate each hook slot with: 0=absent, 1=ro-managed, 2=gdd-legacy, 3=foreign.
        let mut expected_conflicts = 0usize;
        let mut expected_chained = false;
        let mut snapshots: Vec<(String, String)> = Vec::new();

        let pre_existing_chained = rng.gen_bool(0.4);
        let chained_content = format!("#!/bin/sh\necho chained-orig-{trial}\n");
        if pre_existing_chained {
            fs::write(hdir.join(CHAINED_PRE_PUSH), &chained_content).unwrap();
        }

        for &name in MANAGED_HOOKS {
            let state = rng.gen_range(0..4);
            let content = match state {
                0 => continue,
                1 => format!("#!/bin/sh\n{RO_HOOK_MARKER}: {name}\nexit 0\n"),
                2 => format!("#!/bin/sh\n# gdd-managed-hook: {name}\nexit 0\n"),
                _ => {
                    if name == "pre-push" && pre_existing_chained && rng.gen_bool(0.4) {
                        chained_content.clone()
                    } else {
                        format!("#!/bin/sh\necho foreign-{name}-{trial}\n")
                    }
                }
            };
            fs::write(hdir.join(name), &content).unwrap();
            snapshots.push((name.to_string(), content.clone()));

            if state >= 2 {
                if name == "pre-push" {
                    if !pre_existing_chained {
                        expected_chained = true;
                    } else if content != chained_content {
                        expected_conflicts += 1;
                    }
                } else {
                    expected_conflicts += 1;
                }
            }
        }

        let force = rng.gen_bool(0.5);
        let ts = format!("2026-12-05T19:00:{trial:02}Z");
        let res = hooks_install(dir.path(), force, None, &ts);

        if expected_conflicts > 0 && !force {
            let err = res.expect_err(&format!("trial {trial} must refuse unowned conflict"));
            assert_eq!(err.code_str(), "surface_unowned_conflict");
            // Zero-write atomicity: every pre-existing file must remain byte-for-byte unchanged.
            for (name, orig) in &snapshots {
                assert_eq!(
                    fs::read_to_string(hdir.join(name)).unwrap(),
                    *orig,
                    "trial {trial}: refused install must not modify {name}"
                );
            }
            if !pre_existing_chained {
                assert!(
                    !hdir.join(CHAINED_PRE_PUSH).exists(),
                    "trial {trial}: refused install must not create pre-push.chained"
                );
            }
        } else {
            let ok = res.unwrap_or_else(|e| panic!("trial {trial} install failed: {:?}", e));
            assert_eq!(ok.hooks.len(), 3);
            assert_eq!(ok.backups.len(), if force { expected_conflicts } else { 0 });
            if expected_chained || pre_existing_chained {
                assert!(ok.chained_pre_push.is_some());
                assert!(hdir.join(CHAINED_PRE_PUSH).is_file());
            }
            for &name in MANAGED_HOOKS {
                let text = fs::read_to_string(hdir.join(name)).unwrap();
                assert!(text.contains(RO_HOOK_MARKER));
            }
            for bk in &ok.backups {
                let orig = snapshots
                    .iter()
                    .find(|(n, _)| n == &bk.hook)
                    .map(|(_, c)| c.as_str())
                    .expect("backed up hook existed");
                assert_eq!(
                    fs::read_to_string(dir.path().join(&bk.backup_path)).unwrap(),
                    orig
                );
            }
        }
    }
}

// verifies: B-a5ec6a00
#[test]
fn seeded_property_rotated_run_ladder_readonly_confinement_and_models_set_pinning() {
    use rand::rngs::StdRng;
    use rand::seq::SliceRandom;
    use rand::{Rng, SeedableRng};
    use ro_authority::digest::compute_action_digest;
    use ro_authority::keystore::{
        generate_nonce, sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
    };
    use ro_authority::verifier::{ApprovalSubmission, AuthorityVerifier};
    use ro_cli::acp::{
        execute_acp_run, load_and_validate_models_config, models_set_rung,
        select_rotated_rungs_for_step, AcpRunParams, AgentHarness, AgentRole, ModelRungConfig,
        ModelsConfigFile,
    };
    use ro_cli::CliError;
    use ro_core::engine::slice4::models_set_action_digest;
    use ro_core::engine::RoEngine;
    use ro_core::types::RepoCapabilities;
    use ro_exec::config_pin::{compute_sha256_digest, ConfigKind};
    use ro_exec::error::ExecError;
    use std::collections::BTreeMap;
    use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
    use suite_contracts::CONTRACT_SCHEMA_VERSION;

    let mut rng = StdRng::seed_from_u64(0x51C4_C001);
    let harnesses = [
        AgentHarness::Claude,
        AgentHarness::Codex,
        AgentHarness::Gemini,
        AgentHarness::Grok,
    ];
    let readonly_roles = [
        AgentRole::Tasker,
        AgentRole::Planner,
        AgentRole::Advisor,
        AgentRole::Certifier,
    ];

    // 1. Seeded rotation ladder wrap & strict --harness non-fallback (B-c9e94d51)
    for trial in 0..60 {
        let n_rungs = rng.gen_range(2..=4);
        let mut rungs = Vec::new();
        for i in 0..n_rungs {
            let h = harnesses[(trial + i) % harnesses.len()];
            rungs.push(ModelRungConfig {
                id: Some(format!("adv-{i}")),
                role: "advisor".to_string(),
                harness: h.as_str().to_string(),
                provider: None,
                model: Some(format!("m-{i}")),
                reasoning: None,
                protocol: Some("exec".to_string()),
                brief_transport: Some("stdin".to_string()),
                endpoint: None,
                api_key_env: None,
                command: vec!["true".to_string()],
            });
        }
        let mut rotate = BTreeMap::new();
        let use_rotate = rng.gen_bool(0.6);
        let rot_vec: Vec<usize> = if use_rotate {
            let mut v: Vec<usize> = (0..n_rungs).collect();
            v.shuffle(&mut rng);
            rotate.insert("advisor".to_string(), v.clone());
            v
        } else {
            (0..n_rungs).collect()
        };

        let cfg = ModelsConfigFile {
            schema_version: Some("1.0".to_string()),
            providers: BTreeMap::new(),
            rotate,
            rungs,
        };

        for step in [0, 1, 2, n_rungs, n_rungs * 3 + 1, rng.gen_range(0..50)] {
            let ordered = select_rotated_rungs_for_step(&cfg, AgentRole::Advisor, step, None)
                .expect("select_rotated_rungs_for_step");
            assert_eq!(ordered.len(), n_rungs);
            let expected_start = if use_rotate {
                rot_vec[step % rot_vec.len()]
            } else {
                step % n_rungs
            };
            assert_eq!(
                ordered[0].0, expected_start,
                "trial {trial} step {step}: wrong start rung"
            );
        }

        // Strict --harness non-fallback when explicit harness is absent from role rungs
        if n_rungs < harnesses.len() {
            let missing = harnesses[(trial + n_rungs) % harnesses.len()];
            let err = select_rotated_rungs_for_step(&cfg, AgentRole::Advisor, 0, Some(missing))
                .expect_err("missing explicit harness must fail closed");
            assert_eq!(err.code_str(), "invalid_argument");
        }
    }

    // 2. Seeded models_set_rung (0-based role-filtered --rung + atomic CON-04 pin) &
    //    read-only execute_acp_run write confinement (readonly_harness_violation)
    let ws = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let now = 1_796_530_000u64;
    let clock = Slice4TestClock(now);
    let engine = RoEngine::init(
        ws.path(),
        "slice4-models-props",
        Some("REPO-S4M".into()),
        RepoCapabilities::default(),
        &clock,
    )
    .unwrap();
    let ks = EncryptedFileKeyStore::new(home.path().join(".ro/keys"), "pw".to_string());
    let pub_key = ks.generate_key("alice").unwrap();
    let mut policy = AuthorityPolicy {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        repo_id: "REPO-S4M".into(),
        sod_mode: SoDMode::Regulated,
        trusted_approver_keys: BTreeMap::from([("alice".into(), pub_key)]),
        trusted_suite_issuer_keys: BTreeMap::new(),
        four_eyes_roles: BTreeMap::new(),
        policy_signature_hex: String::new(),
    };
    sign_authority_policy(&ks, "alice", &mut policy).unwrap();
    let verifier = AuthorityVerifier::from_home_dir(engine.store(), "REPO-S4M", home.path(), &clock)
        .unwrap();
    verifier.enable_regulated(&policy, true).unwrap();

    let sign_raw = |action: &str, subject: &str, payload: &str| {
        let d = compute_action_digest(action, subject, payload.as_bytes());
        let t = sign_person_token(&ks, "alice", "alice", "lead", d, now, now + 600, generate_nonce())
            .unwrap();
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(t))
    };

    let initial_models = json!({
        "schema_version": "1.0",
        "providers": {
            "custom-acp": {
                "protocol": "acp",
                "command": "true",
                "permissions": { "read_only": "plan", "workspace_write": "accept-edits" },
                "usage": "acp"
            }
        },
        "rotate": { "advisor": [1, 0] },
        "rungs": [
            { "id": "cod-0", "role": "coder", "harness": "claude", "model": "c0", "protocol": "exec", "brief_transport": "stdin", "command": ["true"] },
            { "id": "adv-0", "role": "advisor", "harness": "claude", "model": "a0", "protocol": "exec", "brief_transport": "stdin", "command": ["true"] },
            { "id": "adv-1", "role": "advisor", "harness": "codex", "model": "a1", "protocol": "exec", "brief_transport": "stdin", "command": ["true"] },
            { "id": "tsk-0", "role": "tasker", "harness": "gemini", "model": "t0", "protocol": "exec", "brief_transport": "stdin", "command": ["true"] },
            { "id": "pln-0", "role": "planner", "harness": "claude", "model": "p0", "protocol": "exec", "brief_transport": "stdin", "command": ["true"] },
            { "id": "crt-0", "role": "certifier", "harness": "codex", "model": "r0", "protocol": "exec", "brief_transport": "stdin", "command": ["true"] }
        ]
    });
    let initial_bytes = serde_json::to_vec_pretty(&initial_models).unwrap();
    fs::write(ws.path().join(".ro/models.json"), &initial_bytes).unwrap();
    engine
        .config_pin(
            ConfigKind::Models,
            ".ro/models.json",
            "agent",
            home.path(),
            sign_raw("config.pin", "models", &compute_sha256_digest(&initial_bytes)),
        )
        .unwrap();

    // Seeded models_set_rung trials: verify 0-based role-filtered index, built-in vs custom provider,
    // atomic CON-04 pin, and untouched other rungs.
    for trial in 0..12 {
        let rung_idx = rng.gen_range(0..2);
        let use_custom = rng.gen_bool(0.5);
        let (prov, proto) = if use_custom {
            ("custom-acp", "acp-v1")
        } else {
            (harnesses[rng.gen_range(0..harnesses.len())].as_str(), "exec")
        };
        let model = format!("model-t{trial}");
        let dig = models_set_action_digest("advisor", rung_idx, prov, &model, Some(proto), Some("high"));
        let tok = sign_person_token(
            &ks, "alice", "alice", "lead", dig, now, now + 600, generate_nonce(),
        )
        .unwrap();
        let (updated, _pin, _rcpt) = models_set_rung(
            &engine,
            ".ro/models.json",
            "advisor",
            rung_idx,
            prov,
            &model,
            Some(proto),
            Some("high"),
            "agent",
            home.path(),
            Some("alice"),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(tok)),
        )
        .expect("models_set_rung");
        assert_eq!(updated.id.as_deref(), Some(if rung_idx == 0 { "adv-0" } else { "adv-1" }));
        assert_eq!(updated.model.as_deref(), Some(model.as_str()));
        if use_custom {
            assert_eq!(updated.provider.as_deref(), Some("custom-acp"));
        } else {
            assert_eq!(updated.harness, prov);
            assert_eq!(updated.provider, None);
        }
        let (reloaded, _) = load_and_validate_models_config(&engine, ".ro/models.json").unwrap();
        assert_eq!(reloaded.rungs[0].model.as_deref(), Some("c0"));
    }

    // Seeded read-only workspace mutation trials across all 4 read-only roles (Unix `touch` mutates workspace without a shell)
    #[cfg(unix)]
    {
        for (i, role) in readonly_roles.iter().enumerate() {
            let (mut ro_cfg, _) = load_and_validate_models_config(&engine, ".ro/models.json").unwrap();
            let rogue_name = format!("rogue_ro_{i}.txt");
            for r in &mut ro_cfg.rungs {
                if r.role == role.as_str() {
                    r.provider = None;
                    r.protocol = Some("exec".to_string());
                    r.brief_transport = Some("stdin".to_string());
                    r.command = vec!["touch".to_string(), rogue_name.clone()];
                }
            }
            let bytes = serde_json::to_vec_pretty(&ro_cfg).unwrap();
            fs::write(ws.path().join(".ro/models.json"), &bytes).unwrap();
            engine
                .config_pin(
                    ConfigKind::Models,
                    ".ro/models.json",
                    "agent",
                    home.path(),
                    sign_raw("config.pin", "models", &compute_sha256_digest(&bytes)),
                )
                .unwrap();

            let err = execute_acp_run(
                &engine,
                &AcpRunParams {
                    role: *role,
                    harness: None,
                    step: i,
                    plan_id: None,
                    head_rev: None,
                    goal_id: None,
                    work_id: None,
                    brief: "readonly inspection",
                    config_path: None,
                    endpoint: None,
                    api_key_env: None,
                    explicit_argv: &[],
                    check_readonly_tool: None,
                    check_readonly_cmd: None,
                    dry_run: false,
                },
            )
            .expect_err("read-only role workspace mutation must fail closed");
            assert_eq!(err.code_str(), "readonly_harness_violation");
            assert!(matches!(
                err,
                CliError::Core(ro_core::error::CoreError::Exec(
                    ExecError::ReadonlyHarnessViolation { .. }
                ))
            ));
            let _ = fs::remove_file(ws.path().join(&rogue_name));
        }
    }
}

// verifies: B-a5ec6a00
#[test]
fn slice4_hooks_pre_push_unmerged_wip_goal_from_unpushed_main_not_carried() {
    use ro_cli::hooks::pushed_goal_branches;

    let home = TempDir::new().unwrap();
    let remote_bare = TempDir::new().unwrap();
    run_git_in(remote_bare.path(), &["init", "--bare", "-b", "main"]);

    let dir = TempDir::new().unwrap();
    let ws = dir.path();
    init_clean_git_repo(ws);
    seed_unclosed_ro_goal_in_repo(ws, home.path(), "GOAL-MAIN-BASE");
    mark_ro_goal_cancelled_in_repo(ws, home.path(), "GOAL-MAIN-BASE");
    fs::write(ws.join("notes.txt"), "v0\n").unwrap();
    run_git_in(ws, &["add", "."]);
    run_git_in(ws, &["commit", "-m", "base main commit"]);
    run_git_in(
        ws,
        &[
            "remote",
            "add",
            "origin",
            remote_bare.path().to_str().unwrap(),
        ],
    );
    run_git_in(ws, &["push", "-u", "origin", "main"]);
    let m0 = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();

    // Case 1: Local unpushed commit M1 on main, then unmerged WIP goal/GOAL-WIP-CUT cut from M1
    fs::write(ws.join("notes.txt"), "v1\n").unwrap();
    run_git_in(ws, &["add", "notes.txt"]);
    run_git_in(ws, &["commit", "-m", "unpushed main commit M1"]);
    let m1 = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();

    run_git_in(ws, &["checkout", "-b", "goal/GOAL-WIP-CUT"]);
    seed_unclosed_ro_goal_in_repo(ws, home.path(), "GOAL-WIP-CUT");
    fs::write(ws.join("wip_cut.txt"), "wip from M1\n").unwrap();
    run_git_in(ws, &["add", "."]);
    run_git_in(ws, &["commit", "-m", "wip goal cut from unpushed M1"]);
    let wip_cut_sha = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();

    run_git_in(ws, &["checkout", "main"]);
    let push_m0_m1 = format!("refs/heads/main {m1} refs/heads/main {m0}\n");
    let carried_cut = pushed_goal_branches(ws, "main", Some("origin"), &push_m0_m1).unwrap();
    assert!(
        carried_cut.is_empty(),
        "unmerged WIP goal cut from unpushed main M1 must not be detected as carried: {carried_cut:?}"
    );
    let out_cut = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &push_m0_m1,
        &[],
    );
    let json_cut = assert_ok_json(&out_cut, "pre-push main M0..M1 with WIP cut from M1");
    assert_eq!(json_cut["passed"], json!(true));
    assert_eq!(json_cut["skipped"], json!("no_inflight_goal"));
    assert_eq!(json_cut["checked"], json!([]));

    // Case 2: Sibling workflow — WIP goal/GOAL-WIP-MERGED cut from M0 merges local unpushed main M1
    run_git_in(ws, &["checkout", "-b", "goal/GOAL-WIP-MERGED", &m0]);
    seed_unclosed_ro_goal_in_repo(ws, home.path(), "GOAL-WIP-MERGED");
    fs::write(ws.join("wip_merged.txt"), "wip from M0\n").unwrap();
    run_git_in(ws, &["add", "."]);
    run_git_in(ws, &["commit", "-m", "wip goal cut from M0"]);
    run_git_in(ws, &["merge", "--no-edit", "main"]);
    run_git_in(ws, &["checkout", "main"]);

    let carried_merged = pushed_goal_branches(ws, "main", Some("origin"), &push_m0_m1).unwrap();
    assert!(
        carried_merged.is_empty(),
        "unmerged WIP goal that merged unpushed main M1 must not be detected as carried: {carried_merged:?}"
    );
    let out_merged = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &push_m0_m1,
        &[],
    );
    let json_merged = assert_ok_json(&out_merged, "pre-push main M0..M1 with WIP having merged M1");
    assert_eq!(json_merged["passed"], json!(true));
    assert_eq!(json_merged["skipped"], json!("no_inflight_goal"));
    assert_eq!(json_merged["checked"], json!([]));

    // Case 3: Another unpushed commit M2 on main (so merge-base(tip, M2) = M1 != M2); neither WIP is carried
    fs::write(ws.join("extra_main.txt"), "main commit M2\n").unwrap();
    run_git_in(ws, &["add", "extra_main.txt"]);
    run_git_in(ws, &["commit", "-m", "unpushed main commit M2"]);
    let m2 = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    let push_m0_m2 = format!("refs/heads/main {m2} refs/heads/main {m0}\n");
    let carried_m2 = pushed_goal_branches(ws, "main", Some("origin"), &push_m0_m2).unwrap();
    assert!(
        carried_m2.is_empty(),
        "unmerged WIP goals from M1 must not be detected when pushing M0..M2: {carried_m2:?}"
    );
    let out_m2 = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &push_m0_m2,
        &[],
    );
    let json_m2 = assert_ok_json(&out_m2, "pre-push main M0..M2 with unmerged WIPs from M1");
    assert_eq!(json_m2["passed"], json!(true));
    assert_eq!(json_m2["skipped"], json!("no_inflight_goal"));

    // Case 4: Positive control — actually squash-merging goal/GOAL-WIP-CUT onto M2 detects ONLY GOAL-WIP-CUT
    run_git_in(ws, &["merge", "--squash", "goal/GOAL-WIP-CUT"]);
    run_git_in(ws, &["commit", "-m", "squash goal/GOAL-WIP-CUT onto M2"]);
    let s3 = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    let push_m0_s3 = format!("refs/heads/main {s3} refs/heads/main {m0}\n");
    let carried_s3 = pushed_goal_branches(ws, "main", Some("origin"), &push_m0_s3).unwrap();
    assert_eq!(
        carried_s3,
        vec![("goal/GOAL-WIP-CUT".to_string(), wip_cut_sha)],
        "only squash-merged goal/GOAL-WIP-CUT should be detected as carried"
    );
    let out_s3 = run_ro_with_stdin_and_env(
        ws,
        home.path(),
        &["hooks", "run", "--hook", "pre-push", "--remote", "origin", "--json"],
        &push_m0_s3,
        &[],
    );
    assert_eq!(out_s3.status.code(), Some(1));
    let json_s3: Value = serde_json::from_slice(&out_s3.stdout).expect("squash fail json");
    assert_eq!(json_s3["ok"], json!(false));
    assert_eq!(json_s3["error"]["code"], json!("close_gate_refused"));
    assert_eq!(json_s3["checked"].as_array().unwrap().len(), 1);
    assert_eq!(json_s3["checked"][0]["branch"], json!("goal/GOAL-WIP-CUT"));

    // Case 5: Non-fast-forward force-push (rewritten M0 -> M1_amend) with unmerged WIP cut from M0
    run_git_in(ws, &["reset", "--hard", &m0]);
    fs::write(ws.join("amended.txt"), "amended main\n").unwrap();
    run_git_in(ws, &["add", "amended.txt"]);
    run_git_in(ws, &["commit", "--amend", "-m", "amended M0"]);
    let m0_amend = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
    run_git_in(ws, &["branch", "-D", "goal/GOAL-WIP-CUT"]);
    run_git_in(ws, &["branch", "-D", "goal/GOAL-WIP-MERGED"]);
    run_git_in(ws, &["checkout", "-b", "goal/GOAL-AMEND-WIP", &m0]);
    fs::write(ws.join("amend_wip.txt"), "independent wip\n").unwrap();
    run_git_in(ws, &["add", "amend_wip.txt"]);
    run_git_in(ws, &["commit", "-m", "wip off original M0"]);
    run_git_in(ws, &["checkout", "main"]);
    let push_force = format!("refs/heads/main {m0_amend} refs/heads/main {m0}\n");
    let carried_force = pushed_goal_branches(ws, "main", Some("origin"), &push_force).unwrap();
    assert!(
        carried_force.is_empty(),
        "force-push amending M0 must not falsely carry unmerged WIP branched from M0: {carried_force:?}"
    );
}

// verifies: B-a5ec6a00
#[test]
fn seeded_property_hooks_pre_push_carried_goal_detection_with_unpushed_main() {
    use rand::rngs::StdRng;
    use rand::{Rng, SeedableRng};
    use ro_cli::hooks::pushed_goal_branches;
    use std::collections::BTreeSet;

    let mut rng = StdRng::seed_from_u64(0x51C4_D001);

    for trial in 0..12 {
        let remote_bare = TempDir::new().unwrap();
        run_git_in(remote_bare.path(), &["init", "--bare", "-b", "main"]);
        let dir = TempDir::new().unwrap();
        let ws = dir.path();
        init_clean_git_repo(ws);
        fs::write(ws.join("shared.txt"), format!("base-{trial}\n")).unwrap();
        run_git_in(ws, &["add", "."]);
        run_git_in(ws, &["commit", "-m", "M0"]);
        run_git_in(
            ws,
            &[
                "remote",
                "add",
                "origin",
                remote_bare.path().to_str().unwrap(),
            ],
        );
        run_git_in(ws, &["push", "-u", "origin", "main"]);
        let m0 = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();

        // Build 1..=3 unpushed main commits (M1..Mk), mutating shared.txt and per-commit files.
        let n_main = rng.gen_range(1..=3);
        let mut main_shas = vec![m0.clone()];
        for step in 1..=n_main {
            fs::write(ws.join("shared.txt"), format!("main-{trial}-{step}\n")).unwrap();
            fs::write(
                ws.join(format!("main_{step}.txt")),
                format!("m-{trial}-{step}\n"),
            )
            .unwrap();
            run_git_in(ws, &["add", "."]);
            run_git_in(ws, &["commit", "-m", &format!("M{step}")]);
            main_shas.push(run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string());
        }

        // Create 1..=3 goal/* branches cut from arbitrary points in M0..Mk, optionally merging a
        // later unpushed main commit, and randomly unmerged (0), regular-merged (1), or squashed (2).
        let n_goals = rng.gen_range(1..=3);
        let mut expected_carried: BTreeSet<String> = BTreeSet::new();
        let mut plan: Vec<(String, u8)> = Vec::new();

        for g in 0..n_goals {
            let branch = format!("goal/GOAL-PROP-{trial}-{g}");
            let cut_idx = rng.gen_range(0..main_shas.len());
            run_git_in(ws, &["checkout", "-b", &branch, &main_shas[cut_idx]]);
            fs::write(
                ws.join(format!("goal_{g}.txt")),
                format!("goal-work-{trial}-{g}\n"),
            )
            .unwrap();
            // Occasionally test a WIP branch cut from tip M_k that reverts shared.txt to M_{k-1}
            if cut_idx == main_shas.len() - 1 && main_shas.len() >= 3 && rng.gen_bool(0.4) {
                fs::write(
                    ws.join("shared.txt"),
                    format!("main-{trial}-{}\n", main_shas.len() - 2),
                )
                .unwrap();
            }
            run_git_in(ws, &["add", "."]);
            run_git_in(ws, &["commit", "-m", &format!("work on {branch}")]);

            // Optionally merge a later unpushed main commit into the goal branch
            if cut_idx + 1 < main_shas.len() && rng.gen_bool(0.5) {
                let merge_idx = rng.gen_range((cut_idx + 1)..main_shas.len());
                run_git_in(ws, &["merge", "--no-edit", &main_shas[merge_idx]]);
            }

            let action: u8 = rng.gen_range(0..3); // 0=unmerged WIP, 1=merge --no-ff, 2=merge --squash
            plan.push((branch, action));
        }

        run_git_in(ws, &["checkout", "main"]);
        for (branch, action) in &plan {
            match action {
                0 => {}
                1 => {
                    // Only merge if clean (avoid artificial shared.txt conflict from the revert probe)
                    let ok = Command::new("git")
                        .current_dir(ws)
                        .args(["merge", "--no-ff", "--no-edit", branch])
                        .output()
                        .unwrap()
                        .status
                        .success();
                    if ok {
                        expected_carried.insert(branch.clone());
                    } else {
                        run_git_in(ws, &["merge", "--abort"]);
                    }
                }
                2 => {
                    let ok = Command::new("git")
                        .current_dir(ws)
                        .args(["merge", "--squash", branch])
                        .output()
                        .unwrap()
                        .status
                        .success();
                    if ok {
                        run_git_in(ws, &["commit", "-m", &format!("squash {branch}")]);
                        expected_carried.insert(branch.clone());
                    } else {
                        run_git_in(ws, &["reset", "--hard", "HEAD"]);
                    }
                }
                _ => unreachable!(),
            }
        }

        let new_sha = run_git_in(ws, &["rev-parse", "HEAD"]).trim().to_string();
        let stdin = format!("refs/heads/main {new_sha} refs/heads/main {m0}\n");
        let actual: BTreeSet<String> = pushed_goal_branches(ws, "main", Some("origin"), &stdin)
            .unwrap()
            .into_iter()
            .map(|(b, _)| b)
            .collect();
        assert_eq!(
            actual, expected_carried,
            "trial {trial}: mismatch between detected carried goal branches and ground truth (plan={plan:?})"
        );
    }
}



