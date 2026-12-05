//! Cross-platform E2E tests for native `ro review` and `ro certify` rotated ladders,
//! zero-shell brief transports, `ro-adversarial/1` validation, dishonest-pass override,
//! workspace tamper rejection, finding/note persistence, and ACP v1 `ReadOnlyGate`.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::OnceLock;

use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::SystemClock;
use ro_core::engine::RoEngine;
use ro_exec::config_pin::ConfigKind;
use ro_store::atomic::atomic_write_bytes;
use serde_json::{json, Value};
use suite_contracts::approval::ApprovalProof;
use tempfile::TempDir;

struct TestApprovingTtyReader;

impl InteractiveConfirmationReader for TestApprovingTtyReader {
    fn confirm(
        &self,
        request: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: request.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}

struct BuiltBins {
    _staging: TempDir,
    ro: PathBuf,
    stub: PathBuf,
}

static BINS: OnceLock<BuiltBins> = OnceLock::new();

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("crates")
        .parent()
        .expect("repo root")
        .to_path_buf()
}

fn exe_filename(stem: &str) -> String {
    if cfg!(windows) {
        format!("{stem}.exe")
    } else {
        stem.to_string()
    }
}

fn bins() -> &'static BuiltBins {
    BINS.get_or_init(|| {
        let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_string());
        let out = Command::new(cargo)
            .current_dir(workspace_root())
            .args([
                "build",
                "--offline",
                "--locked",
                "--bin",
                "ro",
                "--bin",
                "adversarial_stub",
                "--message-format=json",
            ])
            .output()
            .expect("build ro and adversarial_stub");
        assert!(
            out.status.success(),
            "cargo build failed:\n{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let mut ro_src = None;
        let mut stub_src = None;
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if v.get("reason").and_then(Value::as_str) != Some("compiler-artifact") {
                continue;
            }
            let Some(exe) = v.get("executable").and_then(Value::as_str) else {
                continue;
            };
            match v.pointer("/target/name").and_then(Value::as_str) {
                Some("ro") => ro_src = Some(PathBuf::from(exe)),
                Some("adversarial_stub") => stub_src = Some(PathBuf::from(exe)),
                _ => {}
            }
        }
        let ro_src = ro_src.expect("ro binary artifact");
        let stub_src = stub_src.expect("adversarial_stub binary artifact");
        let staging = TempDir::new().expect("staging dir");
        let stage_atomic = |src: &Path, name: &str| -> PathBuf {
            let tmp = staging.path().join(format!(".tmp-{name}"));
            let dest = staging.path().join(name);
            let bytes = fs::read(src).expect("read compiled binary");
            fs::write(&tmp, &bytes).expect("write temp staged binary");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))
                    .expect("chmod temp staged binary");
            }
            fs::rename(&tmp, &dest).expect("rename staged binary");
            dest
        };
        let ro = stage_atomic(&ro_src, &exe_filename("ro"));
        let stub = stage_atomic(&stub_src, &exe_filename("adversarial_stub"));
        BuiltBins {
            _staging: staging,
            ro,
            stub,
        }
    })
}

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

fn run_ro(ws: &Path, home: &Path, args: &[&str]) -> Output {
    let mut cmd = Command::new(&bins().ro);
    cmd.current_dir(ws)
        .arg("--workspace")
        .arg(ws)
        .arg("--home")
        .arg(home)
        .args(args);
    retry_etxtbsy_with_delay(|| cmd.output(), 40, std::time::Duration::from_millis(10), "execute ro")
}

fn run_ro_json(ws: &Path, home: &Path, args: &[&str]) -> Value {
    let mut full: Vec<&str> = args.to_vec();
    full.push("--json");
    let out = run_ro(ws, home, &full);
    assert!(
        out.status.success(),
        "ro {:?} failed (exit={:?}):\nstdout: {}\nstderr: {}",
        args,
        out.status.code(),
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).expect("parse stdout JSON")
}

fn setup_solo_goal(ws: &Path, home: &Path, goal_id: &str) {
    run_ro_json(ws, home, &["init", "--name", "adv-e2e"]);
    run_ro_json(
        ws,
        home,
        &[
            "outcome",
            "add",
            "--id",
            "O-E2E",
            "--statement",
            "Adversarial E2E outcome",
        ],
    );
    let clock = SystemClock;
    let tty = TestApprovingTtyReader;
    let engine = RoEngine::open(ws, &clock)
        .expect("open engine")
        .with_tty_reader(&tty);
    engine
        .outcome_confirm(
            "O-E2E",
            "rodney",
            home,
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("confirm O-E2E");
    run_ro_json(
        ws,
        home,
        &[
            "goal",
            "create",
            "--id",
            goal_id,
            "--title",
            "Adversarial E2E Goal",
            "--outcome",
            "O-E2E",
            "--provenance",
            "planned",
            "--deliverable",
            "DEL-02@v1",
            "--owner",
            "rodney",
            "--criterion",
            "Adversarial verification holds",
            "--constraint",
            "Zero shell wrappers enforced",
        ],
    );
}

fn pin_config(ws: &Path, home: &Path, kind: ConfigKind, rel_path: &str, payload: &Value) {
    let bytes = serde_json::to_vec_pretty(payload).expect("serialize config");
    atomic_write_bytes(&ws.join(rel_path), &bytes).expect("write config");
    let clock = SystemClock;
    let tty = TestApprovingTtyReader;
    let engine = RoEngine::open(ws, &clock)
        .expect("open engine")
        .with_tty_reader(&tty);
    engine
        .config_pin(
            kind,
            rel_path,
            "rodney",
            home,
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("pin config");
}

// verifies: B-bc9951a2, B-a0f76f7c, B-6e2d990a, B-19179964, B-362d9391
#[test]
fn adversarial_brief_rotation_fallthrough_and_notes_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-ROT");

    let stub_exe = bins().stub.to_string_lossy().into_owned();
    let marker_dir = TempDir::new().expect("marker_dir");
    let rung0_marker = marker_dir.path().join("rung0.txt");
    let rung1_marker = marker_dir.path().join("rung1.txt");

    // 1. Verify brief commands
    let rev_brief = run_ro_json(ws.path(), home.path(), &["review", "brief", "--goal", "GOAL-ROT"]);
    assert!(rev_brief["brief"]["text"]
        .as_str()
        .unwrap()
        .starts_with("Advisor review brief: GOAL-ROT\n"));
    let cert_brief = run_ro_json(ws.path(), home.path(), &["certify", "brief", "--goal", "GOAL-ROT"]);
    assert!(cert_brief["brief"]["text"]
        .as_str()
        .unwrap()
        .starts_with("Certification brief: GOAL-ROT\n"));

    // 2. Pin models config with rotated certifier rungs (exec stdin + exec file), plus .ro/certification.json in ladder mode
    let models = json!({
        "schema_version": "1.0",
        "rotate": { "certifier": [0, 1] },
        "rungs": [
            {
                "id": "rung-codex",
                "role": "certifier",
                "harness": "codex",
                "protocol": "exec",
                "brief_transport": "stdin",
                "command": [&stub_exe, "--mode", "pass", "--brief-source", "stdin", "--marker-file", rung0_marker.to_string_lossy()]
            },
            {
                "id": "rung-claude",
                "role": "certifier",
                "harness": "claude",
                "protocol": "exec",
                "brief_transport": "file",
                "command": [&stub_exe, "--mode", "pass", "--brief-source", "file", "--brief-path", "{brief_file}", "--marker-file", rung1_marker.to_string_lossy()]
            },
            {
                "id": "rung-adv-unreach",
                "role": "advisor",
                "harness": "gemini",
                "protocol": "exec",
                "brief_transport": "stdin",
                "command": [&stub_exe, "--mode", "unreachable", "--brief-source", "stdin"]
            },
            {
                "id": "rung-adv-env",
                "role": "advisor",
                "harness": "grok",
                "protocol": "exec",
                "brief_transport": "env",
                "command": [&stub_exe, "--mode", "pass", "--brief-source", "env"]
            }
        ]
    });
    pin_config(ws.path(), home.path(), ConfigKind::Models, ".ro/models.json", &models);

    let cert_cfg = json!({
        "schema_version": "1.0",
        "mode": "ladder",
        "models_config": ".ro/models.json",
        "command": []
    });
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Certification,
        ".ro/certification.json",
        &cert_cfg,
    );

    // Round 1 -> codex#0
    let c1 = run_ro_json(ws.path(), home.path(), &["certify", "run", "--goal", "GOAL-ROT"]);
    assert_eq!(c1["round"], 1);
    assert_eq!(c1["answering_rung"], "codex#0:rung-codex");
    assert_eq!(c1["effective_verdict"], "pass");
    assert_eq!(c1["certification"]["round"], 1);

    // Round 2 -> rotated to claude#1 (delivering brief via file transport!)
    let c2 = run_ro_json(ws.path(), home.path(), &["certify", "run", "--goal", "GOAL-ROT"]);
    assert_eq!(c2["round"], 2);
    assert_eq!(c2["answering_rung"], "claude#1:rung-claude");
    assert_eq!(c2["effective_verdict"], "pass");

    // Round 3 -> rotates back to codex#0
    let c3 = run_ro_json(ws.path(), home.path(), &["certify", "run", "--goal", "GOAL-ROT"]);
    assert_eq!(c3["round"], 3);
    assert_eq!(c3["answering_rung"], "codex#0:rung-codex");

    // Verify certification notes surfaced in BeforeYouAcceptReport
    let accept = run_ro_json(
        ws.path(),
        home.path(),
        &["goal", "acceptance-report", "--goal", "GOAL-ROT"],
    );
    let md = accept["report"]["markdown"].as_str().unwrap();
    assert!(md.contains("### Certification Notes"));
    assert!(md.contains("Stub coverage note"));

    // Verify explicit --harness refuses mismatch without fallback (B-c9e94d51)
    let mismatch = run_ro(
        ws.path(),
        home.path(),
        &["certify", "run", "--goal", "GOAL-ROT", "--harness", "gemini", "--json"],
    );
    assert!(!mismatch.status.success());

    // Verify `ro review run`: unreachable rung 0 falls through cleanly to env-transport rung 1
    let r1 = run_ro_json(ws.path(), home.path(), &["review", "run", "--goal", "GOAL-ROT"]);
    assert_eq!(r1["round"], 1);
    assert_eq!(r1["answering_rung"], "grok#1:rung-adv-env");
    assert_eq!(r1["tried_rungs"][0]["status"], "unreachable");
    assert_eq!(r1["tried_rungs"][1]["status"], "answered");
}

// verifies: B-bc9951a2, B-a0f76f7c, B-6e2d990a, B-19179964, B-362d9391
#[test]
fn adversarial_no_verdict_shopping_dishonest_pass_and_tamper_guard_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-SEC");

    let stub_exe = bins().stub.to_string_lossy().into_owned();
    let marker_dir = TempDir::new().expect("marker_dir");
    let rung2_marker = marker_dir.path().join("rung2_must_not_run.txt");

    // 1. Malformed frame stops immediately without calling rung 2
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "bad-json",
                    "role": "certifier",
                    "harness": "codex",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "malformed", "--brief-source", "stdin"]
                },
                {
                    "id": "backup-pass",
                    "role": "certifier",
                    "harness": "claude",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "pass", "--brief-source", "stdin", "--marker-file", rung2_marker.to_string_lossy()]
                }
            ]
        }),
    );
    let mal = run_ro(
        ws.path(),
        home.path(),
        &["certify", "run", "--mode", "ladder", "--goal", "GOAL-SEC", "--json"],
    );
    assert!(!mal.status.success());
    let mal_json: Value = serde_json::from_slice(&mal.stderr).expect("malformed error json");
    assert_eq!(mal_json["error"]["code"], "certification_report_invalid");
    assert!(
        !rung2_marker.exists(),
        "no verdict shopping: rung 2 must never execute after rung 1 attempted RO_REPORT_BEGIN"
    );

    // 2. Exit 0 with no frame stops immediately without calling rung 2
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "empty-0",
                    "role": "certifier",
                    "harness": "codex",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "exit0-empty", "--brief-source", "stdin"]
                },
                {
                    "id": "backup-pass",
                    "role": "certifier",
                    "harness": "claude",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "pass", "--brief-source", "stdin", "--marker-file", rung2_marker.to_string_lossy()]
                }
            ]
        }),
    );
    let inc = run_ro(
        ws.path(),
        home.path(),
        &["certify", "run", "--mode", "ladder", "--goal", "GOAL-SEC", "--json"],
    );
    assert!(!inc.status.success());
    let inc_json: Value = serde_json::from_slice(&inc.stderr).expect("incomplete error json");
    assert_eq!(inc_json["error"]["code"], "certification_report_incomplete");
    assert!(
        !rung2_marker.exists(),
        "no verdict shopping: rung 2 must never execute after rung 1 exited 0 cleanly"
    );

    // 3. Dishonest proposed_verdict: "pass" with blocking finding overrides to fail (exit 1, ok=false) and persists finding
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "dishonest",
                    "role": "certifier",
                    "harness": "codex",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "dishonest-pass", "--brief-source", "stdin"]
                }
            ]
        }),
    );
    let dis = run_ro(
        ws.path(),
        home.path(),
        &["certify", "run", "--mode", "ladder", "--goal", "GOAL-SEC", "--json"],
    );
    assert_eq!(dis.status.code(), Some(1), "dishonest pass must exit 1");
    let dis_json: Value = serde_json::from_slice(&dis.stdout).expect("dishonest stdout json");
    assert_eq!(dis_json["ok"], false);
    assert_eq!(dis_json["effective_verdict"], "fail");
    assert_eq!(dis_json["proposed_verdict"], "pass");
    assert_eq!(dis_json["finding_ids"].as_array().unwrap().len(), 1);

    let findings = run_ro_json(
        ws.path(),
        home.path(),
        &["finding", "list", "--goal", "GOAL-SEC"],
    );
    assert_eq!(findings["findings"][0]["title"], "Dishonest pass blocker");
    assert_eq!(
        findings["findings"][0]["consequence"],
        "Would sneak blocking bug onto main"
    );

    // 4. Workspace tamper guard fails closed even when rung prints pass report
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "tamper-rung",
                    "role": "advisor",
                    "harness": "claude",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "tamper", "--brief-source", "stdin"]
                }
            ]
        }),
    );
    let tamp = run_ro(
        ws.path(),
        home.path(),
        &["review", "run", "--goal", "GOAL-SEC", "--json"],
    );
    assert!(!tamp.status.success());
    let tamp_json: Value = serde_json::from_slice(&tamp.stderr).expect("tamper stderr json");
    assert_eq!(tamp_json["error"]["code"], "readonly_harness_violation");

    // 5. ACP v1 adversarial run enforces ReadOnlyGate and extracts chunked report
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "acp-cert",
                    "role": "certifier",
                    "harness": "gemini",
                    "protocol": "acp-v1",
                    "brief_transport": "acp",
                    "command": [&stub_exe, "--mode", "acp-pass"]
                }
            ]
        }),
    );
    let acp = run_ro_json(
        ws.path(),
        home.path(),
        &["certify", "run", "--mode", "ladder", "--goal", "GOAL-SEC"],
    );
    assert_eq!(acp["effective_verdict"], "pass");
    assert_eq!(acp["answering_rung"], "gemini#0:acp-cert");

    // 6. All rungs unreachable returns certifier_unreachable
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "unreach-0",
                    "role": "certifier",
                    "harness": "codex",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "unreachable", "--brief-source", "stdin"]
                }
            ]
        }),
    );
    let unreach = run_ro(
        ws.path(),
        home.path(),
        &["certify", "run", "--mode", "ladder", "--goal", "GOAL-SEC", "--json"],
    );
    assert!(!unreach.status.success());
    let unreach_json: Value = serde_json::from_slice(&unreach.stderr).expect("unreach stderr");
    assert_eq!(unreach_json["error"]["code"], "certifier_unreachable");

    // 7. Honest failing `ro review run` exits 1 with ok=false and persists blocking + minor findings + Review evidence
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "adv-fail",
                    "role": "advisor",
                    "harness": "claude",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "fail", "--brief-source", "stdin"]
                }
            ]
        }),
    );
    let rev_fail = run_ro(
        ws.path(),
        home.path(),
        &["review", "run", "--goal", "GOAL-SEC", "--json"],
    );
    assert_eq!(rev_fail.status.code(), Some(1));
    let rev_fail_json: Value = serde_json::from_slice(&rev_fail.stdout).expect("review fail json");
    assert_eq!(rev_fail_json["ok"], false);
    assert_eq!(rev_fail_json["effective_verdict"], "fail");
    assert_eq!(rev_fail_json["finding_ids"].as_array().unwrap().len(), 2);
    assert_eq!(rev_fail_json["evidence"]["kind"], "review");

    // 8. Legacy command-mode `.ro/certification.json` without `mode` still works identically
    let ro_exe = bins().ro.to_string_lossy().into_owned();
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Certification,
        ".ro/certification.json",
        &json!({
            "schema_version": "1.0",
            "command": [ro_exe, "version"]
        }),
    );
    let legacy = run_ro_json(ws.path(), home.path(), &["certify", "run", "--goal", "GOAL-SEC"]);
    assert_eq!(legacy["certification"]["verdict"], "pass");
}

// verifies: B-6e2d990a
#[test]
fn git_ignored_file_tamper_fails_closed_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    for args in [
        vec!["init"],
        vec!["config", "user.name", "Test User"],
        vec!["config", "user.email", "test@example.com"],
    ] {
        let out = Command::new("git")
            .current_dir(ws.path())
            .args(args)
            .output()
            .expect("git init/config");
        assert!(out.status.success());
    }
    fs::write(ws.path().join(".gitignore"), b"ro_tamper_marker.txt\n").expect("write gitignore");
    assert!(Command::new("git")
        .current_dir(ws.path())
        .args(["add", ".gitignore"])
        .output()
        .expect("git add")
        .status
        .success());
    assert!(Command::new("git")
        .current_dir(ws.path())
        .args(["commit", "-m", "init"])
        .output()
        .expect("git commit")
        .status
        .success());

    setup_solo_goal(ws.path(), home.path(), "GOAL-GIT");
    let stub_exe = bins().stub.to_string_lossy().into_owned();
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "tamper-git",
                    "role": "advisor",
                    "harness": "claude",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "tamper", "--brief-source", "stdin"]
                }
            ]
        }),
    );

    let res = run_ro(
        ws.path(),
        home.path(),
        &["review", "run", "--goal", "GOAL-GIT", "--json"],
    );
    assert!(!res.status.success());
    let err_json: Value = serde_json::from_slice(&res.stderr).expect("tamper stderr json");
    assert_eq!(err_json["error"]["code"], "readonly_harness_violation");
}

// verifies: B-6e2d990a, B-19179964
#[test]
fn acp_tamper_before_error_and_partial_frame_eof_fail_closed_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-ACP-EDGE");
    let stub_exe = bins().stub.to_string_lossy().into_owned();
    let marker_dir = TempDir::new().expect("marker_dir");
    let rung2_marker = marker_dir.path().join("acp_rung2_must_not_run.txt");

    // 1. FIND-0003: ACP rung mutates workspace and returns JSON-RPC error -> must fail with readonly_harness_violation.
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "acp-tamper-err",
                    "role": "advisor",
                    "harness": "gemini",
                    "protocol": "acp-v1",
                    "brief_transport": "acp",
                    "command": [&stub_exe, "--mode", "acp-tamper-error"]
                }
            ]
        }),
    );
    let tamp = run_ro(
        ws.path(),
        home.path(),
        &["review", "run", "--goal", "GOAL-ACP-EDGE", "--json"],
    );
    assert!(!tamp.status.success());
    let tamp_json: Value = serde_json::from_slice(&tamp.stderr).expect("acp tamper stderr json");
    assert_eq!(tamp_json["error"]["code"], "readonly_harness_violation");

    // 2. FIND-0004: ACP rung streams RO_REPORT_BEGIN and closes stdout before session/prompt response ->
    //    must fail closed with certification_report_invalid without falling through to rung 2.
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "acp-partial-eof",
                    "role": "certifier",
                    "harness": "gemini",
                    "protocol": "acp-v1",
                    "brief_transport": "acp",
                    "command": [&stub_exe, "--mode", "acp-partial-eof"]
                },
                {
                    "id": "acp-backup",
                    "role": "certifier",
                    "harness": "claude",
                    "protocol": "exec",
                    "command": [&stub_exe, "--mode", "pass", "--brief-source", "stdin", "--marker-file", rung2_marker.to_string_lossy()]
                }
            ]
        }),
    );
    let eof = run_ro(
        ws.path(),
        home.path(),
        &["certify", "run", "--mode", "ladder", "--goal", "GOAL-ACP-EDGE", "--json"],
    );
    assert!(!eof.status.success());
    let eof_json: Value = serde_json::from_slice(&eof.stderr).expect("acp partial eof stderr json");
    assert_eq!(eof_json["error"]["code"], "certification_report_invalid");
    assert!(
        !rung2_marker.exists(),
        "no verdict shopping: rung 2 must not execute after ACP rung streamed RO_REPORT_BEGIN before EOF"
    );
}

// verifies: B-bc9951a2
#[test]
fn brief_includes_matching_applies_to_behaviors_without_governs_anchor_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-GOV");

    run_ro_json(
        ws.path(),
        home.path(),
        &["outcome", "add", "--id", "O-GOV", "--statement", "Auth tokens stay verified"],
    );
    {
        let clock = SystemClock;
        let tty = TestApprovingTtyReader;
        let engine = RoEngine::open(ws.path(), &clock)
            .expect("open engine")
            .with_tty_reader(&tty);
        engine
            .outcome_confirm(
                "O-GOV",
                "rodney",
                home.path(),
                ApprovalSubmission::InteractiveTty {
                    approver_id: "rodney".to_string(),
                },
            )
            .expect("confirm O-GOV");
    }
    run_ro_json(
        ws.path(),
        home.path(),
        &[
            "behavior",
            "add",
            "--id",
            "B-auth01",
            "--outcome",
            "O-GOV",
            "--statement",
            "Reject expired auth tokens",
            "--applies-to",
            "src/auth.rs",
        ],
    );
    run_ro_json(
        ws.path(),
        home.path(),
        &[
            "work",
            "add",
            "--goal",
            "GOAL-GOV",
            "--title",
            "Edit auth",
            "--kind",
            "code",
            "--capability",
            "implement",
            "--path",
            "src/auth.rs",
        ],
    );

    fs::create_dir_all(ws.path().join("src")).expect("mkdir src");
    fs::write(ws.path().join("src/auth.rs"), "pub fn check() -> bool { false }\n")
        .expect("write src/auth.rs without governs anchor");

    // Before work done: ro review brief must still surface B-auth01
    let rev_brief = run_ro_json(ws.path(), home.path(), &["review", "brief", "--goal", "GOAL-GOV"]);
    let rev_text = rev_brief["brief"]["text"].as_str().unwrap();
    assert!(rev_text.contains("B-auth01"), "review brief missing B-auth01:\n{rev_text}");
    assert!(rev_text.contains("Reject expired auth tokens"));

    // After work start + work done (still without governs: anchor): ro certify brief must surface B-auth01
    run_ro_json(
        ws.path(),
        home.path(),
        &["work", "start", "--goal", "GOAL-GOV", "--node", "WORK-0001"],
    );
    run_ro_json(
        ws.path(),
        home.path(),
        &[
            "work",
            "done",
            "--goal",
            "GOAL-GOV",
            "--node",
            "WORK-0001",
            "--changed",
            "src/auth.rs",
            "--claim",
            "edited auth",
        ],
    );
    let cert_brief = run_ro_json(ws.path(), home.path(), &["certify", "brief", "--goal", "GOAL-GOV"]);
    let cert_text = cert_brief["brief"]["text"].as_str().unwrap();
    assert!(cert_text.contains("B-auth01"), "certify brief missing B-auth01:\n{cert_text}");
    assert!(cert_text.contains("Reject expired auth tokens"));
}

// verifies: B-19179964
#[test]
fn acp_v1_unreachable_rung_falls_through_including_broken_pipe_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-PIPE");
    // >128 KiB brief payload added in-process guarantees session/prompt triggers BrokenPipe
    // when rung 0 exits immediately, without exceeding Linux/Windows CLI argv limits.
    let clock = SystemClock;
    let engine = RoEngine::open(ws.path(), &clock).expect("open engine");
    engine
        .work_add(
            "GOAL-PIPE",
            format!("Large payload {}", "x".repeat(160 * 1024)),
            "code",
            "implement",
            vec![],
            "rodney",
        )
        .expect("add large work item");

    let stub_exe = bins().stub.to_string_lossy().into_owned();
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "acp-unreachable",
                    "role": "certifier",
                    "harness": "gemini",
                    "protocol": "acp-v1",
                    "brief_transport": "acp",
                    "command": [&stub_exe, "--mode", "unreachable"]
                },
                {
                    "id": "acp-healthy",
                    "role": "certifier",
                    "harness": "claude",
                    "protocol": "acp-v1",
                    "brief_transport": "acp",
                    "command": [&stub_exe, "--mode", "acp-pass"]
                }
            ]
        }),
    );

    let res = run_ro_json(
        ws.path(),
        home.path(),
        &["certify", "run", "--mode", "ladder", "--goal", "GOAL-PIPE"],
    );
    assert_eq!(res["effective_verdict"], "pass");
    assert_eq!(res["answering_rung"], "claude#1:acp-healthy");
    assert_eq!(res["tried_rungs"][0]["status"], "unreachable");
    assert_eq!(res["tried_rungs"][1]["status"], "answered");
}

// verifies: B-19179964
#[test]
fn models_check_rejects_invalid_rotate_forms_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-ROTCFG");
    let stub_exe = bins().stub.to_string_lossy().into_owned();

    let invalid_rotates = [
        json!({ "bogus": [0] }),
        json!({ "certifier": [] }),
        json!({ "certifier": [99] }),
    ];

    for rot in invalid_rotates {
        pin_config(
            ws.path(),
            home.path(),
            ConfigKind::Models,
            ".ro/models.json",
            &json!({
                "schema_version": "1.0",
                "rotate": rot,
                "rungs": [
                    {
                        "id": "cert-0",
                        "role": "certifier",
                        "harness": "codex",
                        "protocol": "exec",
                        "command": [&stub_exe, "--mode", "pass"]
                    }
                ]
            }),
        );
        let out = run_ro(ws.path(), home.path(), &["models", "check", "--json"]);
        assert!(
            !out.status.success(),
            "expected models check to fail for invalid rotate {rot}"
        );
        let err_json: Value = serde_json::from_slice(&out.stderr).expect("stderr json");
        assert_eq!(err_json["error"]["code"], "invalid_argument");
    }
}

// verifies: B-29645faa
#[test]
fn slice1_review_run_and_ladder_certify_probe_real_git_hygiene() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-GITREV");
    let stub_exe = bins().stub.to_string_lossy().into_owned();

    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "adv-0",
                    "role": "advisor",
                    "harness": "codex",
                    "protocol": "exec",
                    "brief_transport": "stdin",
                    "command": [&stub_exe, "--mode", "pass", "--brief-source", "stdin"]
                },
                {
                    "id": "cert-0",
                    "role": "certifier",
                    "harness": "claude",
                    "protocol": "exec",
                    "brief_transport": "stdin",
                    "command": [&stub_exe, "--mode", "pass", "--brief-source", "stdin"]
                }
            ]
        }),
    );

    let git = |args: &[&str]| {
        let out = Command::new("git")
            .current_dir(ws.path())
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
    fs::write(
        ws.path().join(".gitignore"),
        ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n",
    )
    .unwrap();

    // Dirty tree before initial commit/or with untracked file -> review run & certify ladder record dirty=true
    git(&["add", "-A"]);
    git(&["commit", "-m", "initial clean state"]);
    let head1 = git(&["rev-parse", "HEAD"]);

    // 1. Clean tree: review run records dirty=false and HEAD
    let rev_clean = run_ro_json(ws.path(), home.path(), &["review", "run", "--goal", "GOAL-GITREV"]);
    assert_eq!(rev_clean["evidence"]["dirty"], false);
    assert_eq!(rev_clean["evidence"]["commit_sha"], head1);

    git(&["add", "-A"]);
    git(&["commit", "-m", "record clean review"]);
    let head2 = git(&["rev-parse", "HEAD"]);

    // 2. Clean tree: certify run --mode ladder records dirty=false and HEAD
    let cert_clean = run_ro_json(
        ws.path(),
        home.path(),
        &["certify", "run", "--goal", "GOAL-GITREV", "--mode", "ladder"],
    );
    assert_eq!(cert_clean["certification"]["dirty"], false);
    assert_eq!(cert_clean["certification"]["commit_sha"], head2);

    git(&["add", "-A"]);
    git(&["commit", "-m", "record clean cert"]);
    let head3 = git(&["rev-parse", "HEAD"]);

    // 3. Create untracked file -> review run & certify run --mode ladder BOTH record dirty=true & HEAD without `--dirty`
    fs::write(ws.path().join("untracked_dirty.txt"), "dirty\n").unwrap();
    let rev_dirty = run_ro_json(ws.path(), home.path(), &["review", "run", "--goal", "GOAL-GITREV"]);
    assert_eq!(rev_dirty["evidence"]["dirty"], true);
    assert_eq!(rev_dirty["evidence"]["commit_sha"], head3);

    let cert_dirty = run_ro_json(
        ws.path(),
        home.path(),
        &["certify", "run", "--goal", "GOAL-GITREV", "--mode", "ladder"],
    );
    assert_eq!(cert_dirty["certification"]["dirty"], true);
    assert_eq!(cert_dirty["certification"]["commit_sha"], head3);
}

// verifies: B-0bf8e637
#[test]
fn adversarial_runner_concurrent_staging_and_etxtbsy_retry_property() {
    use std::collections::BTreeSet;
    use std::sync::{Arc, Barrier, Mutex};

    let barrier = Arc::new(Barrier::new(12));
    let resolved_paths: Arc<Mutex<Vec<(PathBuf, PathBuf)>>> = Arc::new(Mutex::new(Vec::new()));
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();

    // 1. Cold concurrent bins() race behind a Barrier + concurrent ro spawns interleaved with git forks.
    let handles: Vec<_> = (0..12)
        .map(|tid| {
            let b = Arc::clone(&barrier);
            let paths = Arc::clone(&resolved_paths);
            let ws_path = dir.path().to_path_buf();
            let h_path = home.path().to_path_buf();
            std::thread::spawn(move || {
                b.wait();
                let staged = bins();
                assert!(staged.ro.is_file() && staged.stub.is_file());
                paths
                    .lock()
                    .unwrap()
                    .push((staged.ro.clone(), staged.stub.clone()));
                for iter in 0..3 {
                    let _ = Command::new("git").arg("--version").output();
                    let out = run_ro(&ws_path, &h_path, &["version", "--json"]);
                    assert!(
                        out.status.success(),
                        "version exit nonzero tid={tid} iter={iter}"
                    );
                }
            })
        })
        .collect();

    for h in handles {
        h.join().expect("concurrent bins() thread panicked");
    }
    let unique: BTreeSet<(PathBuf, PathBuf)> =
        resolved_paths.lock().unwrap().iter().cloned().collect();
    assert_eq!(unique.len(), 1, "all threads must share single OnceLock bins: {unique:?}");

    // 2. Deterministic ETXTBSY recovery, Unix errno 26 gating, budget exhaustion, and fail-fast.
    assert_eq!(
        is_etxtbsy(&std::io::Error::from_raw_os_error(26)),
        cfg!(unix)
    );
    for k in 0..40 {
        let mut attempts = 0usize;
        let v = retry_etxtbsy_with_delay(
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
            "adv synthetic recovery",
        );
        assert_eq!(v, k);
        assert_eq!(attempts, k + 1);
    }
    let ex_attempts = Arc::new(Mutex::new(0usize));
    let ex_clone = Arc::clone(&ex_attempts);
    assert!(
        std::panic::catch_unwind(move || {
            retry_etxtbsy_with_delay::<(), _>(
                || {
                    *ex_clone.lock().unwrap() += 1;
                    Err(std::io::Error::new(
                        std::io::ErrorKind::ExecutableFileBusy,
                        "busy",
                    ))
                },
                40,
                std::time::Duration::ZERO,
                "adv exhaustion",
            )
        })
        .is_err()
    );
    assert_eq!(*ex_attempts.lock().unwrap(), 40);

    let ff_attempts = Arc::new(Mutex::new(0usize));
    let ff_clone = Arc::clone(&ff_attempts);
    assert!(
        std::panic::catch_unwind(move || {
            retry_etxtbsy_with_delay::<(), _>(
                || {
                    *ff_clone.lock().unwrap() += 1;
                    Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
                },
                40,
                std::time::Duration::ZERO,
                "adv fail fast",
            )
        })
        .is_err()
    );
    assert_eq!(*ff_attempts.lock().unwrap(), 1);
}

// verifies: B-01c55bde, B-a0f76f7c, B-bc9951a2, B-1c3cce70
#[test]
fn batch_2b_slice_2_effort_to_fix_rejected_when_missing_and_persisted_when_valid_e2e() {
    let ws = TempDir::new().expect("ws");
    let home = TempDir::new().expect("home");
    setup_solo_goal(ws.path(), home.path(), "GOAL-EFFORT");
    let stub_exe = bins().stub.to_string_lossy().into_owned();

    // 1. Brief includes effort_to_fix instructions and JSON example.
    let brief = run_ro_json(ws.path(), home.path(), &["review", "brief", "--goal", "GOAL-EFFORT"]);
    let brief_text = brief["brief"]["text"].as_str().unwrap();
    assert!(brief_text.contains("effort_to_fix"));
    assert!(brief_text.contains("1-2 files + unit test (~15 min)"));
    assert!(brief_text.contains("invalid_finding_effort"));

    // 2. A rung omitting effort_to_fix fails closed with invalid_finding_effort diagnostic.
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Models,
        ".ro/models.json",
        &json!({
            "schema_version": "1.0",
            "rungs": [
                {
                    "id": "rung-missing-effort",
                    "role": "advisor",
                    "harness": "claude",
                    "protocol": "exec",
                    "brief_transport": "stdin",
                    "command": [&stub_exe, "--mode", "missing-effort", "--brief-source", "stdin"]
                },
                {
                    "id": "rung-fail-effort",
                    "role": "certifier",
                    "harness": "codex",
                    "protocol": "exec",
                    "brief_transport": "stdin",
                    "command": [&stub_exe, "--mode", "fail", "--brief-source", "stdin"]
                }
            ]
        }),
    );
    pin_config(
        ws.path(),
        home.path(),
        ConfigKind::Certification,
        ".ro/certification.json",
        &json!({ "mode": "ladder" }),
    );

    let bad = run_ro(ws.path(), home.path(), &["review", "run", "--goal", "GOAL-EFFORT", "--json"]);
    assert!(!bad.status.success(), "missing effort_to_fix must fail closed");
    let bad_err: Value = serde_json::from_slice(&bad.stderr).expect("parse stderr json");
    assert_eq!(bad_err["error"]["code"], "review_report_invalid");
    let diags = bad_err["error"]["details"]["diagnostics"]
        .as_array()
        .expect("diagnostics array");
    assert!(
        diags.iter().any(|d| d["code"] == "invalid_finding_effort"),
        "expected invalid_finding_effort diagnostic: {bad_err}"
    );

    // 3. Valid fail report persists effort_to_fix onto recorded findings and renders in acceptance report.
    let fail = run_ro(ws.path(), home.path(), &["certify", "run", "--goal", "GOAL-EFFORT", "--json"]);
    assert!(!fail.status.success());
    let listed = run_ro_json(ws.path(), home.path(), &["finding", "list", "--goal", "GOAL-EFFORT"]);
    let findings = listed["findings"].as_array().expect("findings array");
    assert_eq!(findings.len(), 2);
    assert_eq!(
        findings[0]["effort_to_fix"],
        json!({ "effort": "small", "scope_note": "1-2 files + unit test (~15 min)" })
    );
    assert_eq!(findings[1]["effort_to_fix"], json!({ "effort": "trivial" }));
}
