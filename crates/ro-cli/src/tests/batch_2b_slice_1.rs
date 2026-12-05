// verifies: B-0bf8e637, B-65bcbba4, B-21f4df25, B-b2d1516b, B-cb9eff2c
//! Batch 2B Slice 1 CLI tests (compiled as `args::batch_2b_slice_1_cli_tests`): closed decide,
//! proposal, goal lifecycle, audit, next, and close-check flags dispatched through `ro`.

use std::path::Path;

use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::Clock;
use ro_core::engine::{CreateGoalInput, RoEngine};
use ro_core::types::RepoCapabilities;
use ro_exec::config_pin::ConfigKind;
use serde_json::{json, Value};
use suite_contracts::approval::ApprovalProof;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use tempfile::TempDir;

use crate::args::ParsedArgs;
use crate::commands::dispatch;

struct TestClock;
impl Clock for TestClock {
    fn now_unix_secs(&self) -> u64 {
        1_800_000_000
    }
}
struct OkTty;
impl InteractiveConfirmationReader for OkTty {
    fn confirm(
        &self,
        req: &TtyPromptRequest<'_>,
        now: u64,
    ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: req.approver_id.to_string(),
            ack_at: now,
        })
    }
}
static CLOCK: TestClock = TestClock;
static TTY: OkTty = OkTty;

fn tty() -> ApprovalSubmission {
    ApprovalSubmission::InteractiveTty { approver_id: "rodney".to_string() }
}

fn setup() -> (TempDir, TempDir) {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let eng = RoEngine::init(dir.path(), "cli", Some("cli".to_string()), RepoCapabilities::default(), &CLOCK)
        .unwrap()
        .with_tty_reader(&TTY);
    eng.area_add("AREA-1", "Area", "a").unwrap();
    eng.area_confirm("AREA-1", "lead", home.path(), tty()).unwrap();
    eng.outcome_add("O-1", "Outcome", Some("AREA-1".to_string()), vec![]).unwrap();
    eng.outcome_confirm("O-1", "lead", home.path(), tty()).unwrap();
    for gid in ["GOAL-1", "GOAL-2"] {
        eng.goal_create(CreateGoalInput {
            goal_id: gid.to_string(),
            title: "G".to_string(),
            outcome_id: "O-1".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Planned,
                deliverable_ref: Some("DEL-01@v1".to_string()),
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Criterion".to_string()],
            constraints: vec![],
            actor: "lead".to_string(),
        })
        .unwrap();
    }
    (dir, home)
}

fn ro(ws: &Path, argv: &[&str]) -> Result<crate::CommandOutput, crate::CliError> {
    let mut args: Vec<String> = argv.iter().map(|s| (*s).to_string()).collect();
    args.push("--workspace".to_string());
    args.push(ws.to_string_lossy().into_owned());
    args.push("--json".to_string());
    dispatch(&ParsedArgs::parse(&args)?)
}

fn code(r: Result<crate::CommandOutput, crate::CliError>) -> String {
    match r {
        Ok(out) => format!("ok:{}", out.process_exit_code),
        Err(e) => e.code_str().to_string(),
    }
}

#[test]
fn decide_request_flags_are_closed_and_conflicts_refuse() {
    let (dir, _home) = setup();
    let ws = dir.path();
    let base = ["decide", "request", "--goal", "GOAL-1", "--question", "Q?"];
    let with = |extra: &[&str]| {
        let mut v: Vec<&str> = base.to_vec();
        v.extend_from_slice(extra);
        code(ro(ws, &v))
    };
    assert_eq!(with(&["--option", "only"]), "invalid_argument");
    assert_eq!(with(&["--option", "a", "--option", "a"]), "invalid_argument");
    assert_eq!(with(&["--option", "a", "--options", "b"]), "invalid_argument");
    assert_eq!(with(&["--choice", "a", "--option", "b"]), "invalid_argument");
    assert_eq!(with(&["--option", "a", "--option", "b", "--requires-human", "--no-human"]), "invalid_argument");
    assert_eq!(with(&["--option", "a", "--option", "b", "--requires-human", "--human", "false"]), "invalid_argument");
    assert_eq!(with(&["--option", "a", "--option", "b", "--human", "true", "--no-human"]), "invalid_argument");
    assert_eq!(with(&["--option", "a", "--option", "b", "--trigger", "bogus"]), "invalid_argument");
    assert_eq!(
        with(&["--option", "a", "--option", "b", "--trigger", "destructive_or_irreversible_effect", "--no-human"]),
        "human_approval_required"
    );
    assert_eq!(
        with(&["--option", "a", "--option", "b", "--trigger", "destructive_or_irreversible_effect", "--no-human=true"]),
        "human_approval_required"
    );

    let out = ro(ws, &[
        "decide", "request", "--goal", "GOAL-2", "--question", "Q?", "--options", "x, y", "z",
        "--trigger", "material_intent_change",
    ])
    .unwrap();
    assert_eq!(out.json["decision"]["options"], serde_json::json!(["x, y", "z"]));
    assert_eq!(out.json["decision"]["requires_human"], Value::Bool(false));
    let out = ro(ws, &[
        "decide", "request", "--goal", "GOAL-2", "--question", "Q2?", "--option", "a", "--option", "b",
        "--trigger", "risk_acceptance_or_control_waiver", "--no-human=false",
    ])
    .unwrap();
    assert_eq!(out.json["decision"]["requires_human"], Value::Bool(true));
}

#[test]
fn proposal_report_route_resolves_through_pass_receipt() {
    let (dir, _home) = setup();
    let ws = dir.path();
    ro(ws, &[
        "decide", "request", "--goal", "GOAL-1", "--question", "Q?", "--option", "a", "--option", "b",
        "--no-human",
    ])
    .unwrap();
    let next = ro(ws, &["next", "--goal", "GOAL-1"]).unwrap();
    assert!(next.json["next"]["command"].as_str().unwrap().starts_with("ro decide propose"));
    assert_eq!(next.json["plan_slices_pending"], serde_json::json!([]));
    let prop = ro(ws, &[
        "decide", "propose", "--goal", "GOAL-1", "--decision", "DEC-0001", "--recommend", "a",
        "--rationale", "safe", "--actor", "proposer",
    ])
    .unwrap();
    let prop_id = prop.json["proposal"]["id"].as_str().unwrap().to_string();
    assert_eq!(
        code(ro(ws, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", &prop_id, "--mode", "fast"])),
        "invalid_argument"
    );
    assert_eq!(
        code(ro(ws, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", &prop_id, "--brief-only", "--mode", "ladder"])),
        "invalid_argument"
    );
    let brief = ro(ws, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", &prop_id, "--brief-only"]).unwrap();
    let b = &brief.json["brief"];
    let report = format!(
        "RO_PROPOSAL_ASSESSMENT_BEGIN\n{}\nRO_PROPOSAL_ASSESSMENT_END\n",
        serde_json::json!({
            "schema": "ro-proposal-assessment/1",
            "request_id": b["request_id"],
            "brief_sha256": b["brief_sha256"],
            "assessor_actor": "advisor",
            "verdict": "pass",
            "outcome_preserving": true,
            "recommended_option": "a",
        })
    );
    let report_path = dir.path().join("assessment.txt");
    std::fs::write(&report_path, report).unwrap();
    let rp = report_path.to_string_lossy().into_owned();
    let assessed = ro(ws, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", &prop_id, "--report", &rp]).unwrap();
    let pass_id = assessed.json["assessment"]["id"].as_str().unwrap().to_string();
    assert!(pass_id.starts_with("PASS-"));
    assert_eq!(
        code(ro(ws, &["decide", "resolve", "--goal", "GOAL-1", "--id", "DEC-0001", "--option", "a", "--choice", "a", "--proposal", &prop_id, "--assessment", &pass_id])),
        "invalid_argument"
    );
    assert_eq!(
        code(ro(ws, &["decide", "resolve", "--goal", "GOAL-1", "--id", "DEC-0001", "--option", "a", "--proposal", &prop_id])),
        "invalid_argument"
    );
    let resolved = ro(ws, &["decide", "resolve", "--goal", "GOAL-1", "--id", "DEC-0001", "--choice", "a", "--proposal", &prop_id, "--assessment", &pass_id]).unwrap();
    assert_eq!(resolved.json["decision"]["status"], "resolved");
    assert_eq!(
        code(ro(ws, &["decide", "resolve", "--goal", "GOAL-1", "--id", "DEC-0001", "--option", "a", "--proposal", &prop_id, "--assessment", &pass_id])),
        "invalid_state_transition"
    );
    let reassess = ro(ws, &["decide", "reassess", "--goal", "GOAL-1", "--force"]).unwrap();
    assert_eq!(reassess.json["invalidated"], serde_json::json!([]));
}

#[test]
fn lifecycle_audit_and_close_check_flags() {
    let (dir, _home) = setup();
    let ws = dir.path();
    assert_eq!(code(ro(ws, &["goal", "pause", "--goal", "GOAL-1"])), "invalid_argument");
    let out = ro(ws, &["goal", "pause", "--goal", "GOAL-1", "--why", "hold"]).unwrap();
    assert_eq!(out.json["goal"]["status"], "paused");
    assert_eq!(code(ro(ws, &["goal", "close", "--goal", "GOAL-1"])), "invalid_state_transition");
    assert_eq!(code(ro(ws, &["goal", "block", "--goal", "GOAL-1", "--why", "x"])), "invalid_state_transition");
    let out = ro(ws, &["goal", "resume", "--goal", "GOAL-1"]).unwrap();
    assert_eq!(out.json["goal"]["status"], "active");

    assert_eq!(code(ro(ws, &["audit", "--goal", "GOAL-1", "--all"])), "invalid_argument");
    assert_eq!(code(ro(ws, &["audit", "--history"])), "invalid_argument");
    assert_eq!(code(ro(ws, &["audit", "--goal", "GOAL-1", "--history"])), "invalid_argument");
    let all = ro(ws, &["audit"]).unwrap();
    assert_eq!(all.process_exit_code, 1);
    assert_eq!(all.json["ok"], Value::Bool(false));
    let goals = all.json["goals"].as_array().unwrap();
    assert_eq!(goals.len(), 2);
    assert_eq!(goals[0]["goal_id"], "GOAL-1");
    assert_eq!(goals[0]["passed"], goals[0]["ok"]);
    assert!(goals[0]["blocker_categories"].as_array().unwrap().iter().any(|c| c == "missing_evidence"));
    assert_eq!(code(ro(ws, &["audit", "--goal", "GOAL-1"])), "audit_failed");

    assert_eq!(code(ro(ws, &["close-check", "--goal", "GOAL-1", "--source", "cron"])), "invalid_argument");
    assert_eq!(code(ro(ws, &["close-check", "--branch", "feature/x"])), "invalid_argument");
    assert_eq!(code(ro(ws, &["close-check"])), "invalid_argument");
    let hook = ro(ws, &["close-check", "--source", "hook"]).unwrap();
    assert_eq!(hook.json["outcome"], "no_goal");
    assert_eq!(hook.process_exit_code, 0);
    let cc = ro(ws, &["close-check", "--branch", "goal/GOAL-1", "--source", "ci"]).unwrap();
    assert_eq!(cc.process_exit_code, 1);
    assert_eq!(cc.json["dry_run"], Value::Bool(true));
    assert_eq!(cc.json["source"], "ci");
    assert_eq!(cc.json["gates"]["targeted_run"], "not_evaluated");
    assert_eq!(cc.json["error"]["code"], "close_gate_refused");
    let missing = ro(ws, &["close-check", "--branch", "goal/GOAL-404", "--source", "hook"]).unwrap();
    assert_eq!(missing.json["outcome"], "no_goal");
}

/// Offline advisor stub: reads the brief on stdin with shell builtins only (the rung env is
/// scrubbed), echoes the bound `Brief SHA-256` and `RO_REQUEST_ID` in a framed assessment.
const ADVISOR_STUB_PASS: &str = r#"#!/bin/sh
sha=
while IFS= read -r line; do
  case "$line" in
    "Brief SHA-256: "*) sha="${line#Brief SHA-256: }" ;;
  esac
done
printf 'RO_PROPOSAL_ASSESSMENT_BEGIN\n'
printf '{"schema":"ro-proposal-assessment/1","request_id":"%s","brief_sha256":"%s","assessor_actor":"stub-advisor","verdict":"pass","outcome_preserving":true,"recommended_option":"a"}\n' "$RO_REQUEST_ID" "$sha"
printf 'RO_PROPOSAL_ASSESSMENT_END\n'
"#;

/// Reachable rung that exits 0 without a frame (verdict shopping must refuse).
const ADVISOR_STUB_SILENT: &str = "/usr/bin/true";

#[test]
fn proposal_assess_mode_ladder_runs_offline_stub_rung_end_to_end() {
    let (dir, home) = setup();
    let ws = dir.path();
    ro(ws, &[
        "decide", "request", "--goal", "GOAL-1", "--question", "Q?", "--option", "a", "--option", "b",
        "--no-human",
    ])
    .unwrap();
    let prop = ro(ws, &[
        "decide", "propose", "--goal", "GOAL-1", "--decision", "DEC-0001", "--recommend", "a",
        "--rationale", "safe", "--actor", "proposer",
    ])
    .unwrap();
    let prop_id = prop.json["proposal"]["id"].as_str().unwrap().to_string();

    let stub_dir = TempDir::new().unwrap();
    let pin_models = |stub: Option<&str>| {
        let command = match stub {
            None => vec![ADVISOR_STUB_SILENT.to_string()],
            Some(body) => {
                use std::os::unix::fs::PermissionsExt;
                let script = stub_dir.path().join("advisor_stub.sh");
                std::fs::write(&script, body).unwrap();
                std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(50));
                vec![script.to_string_lossy().into_owned()]
            }
        };
        let cfg = json!({
            "schema_version": "1.0",
            "rungs": [{ "role": "advisor", "harness": "acp", "command": command }],
        });
        std::fs::write(ws.join(".ro/models.json"), serde_json::to_string_pretty(&cfg).unwrap()).unwrap();
        let eng = RoEngine::open(ws, &CLOCK).unwrap().with_tty_reader(&TTY);
        eng.config_pin(ConfigKind::Models, ".ro/models.json", "lead", home.path(), tty()).unwrap();
    };

    // A reachable rung that never emits a frame refuses and records nothing.
    pin_models(None);
    assert_eq!(
        code(ro(ws, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", &prop_id, "--mode", "ladder"])),
        "invalid_argument"
    );

    // A framed pass from the offline stub rung is bound to the request and recorded.
    pin_models(Some(ADVISOR_STUB_PASS));
    let assessed = ro(ws, &["proposal", "assess", "--goal", "GOAL-1", "--proposal", &prop_id, "--mode", "ladder"]).unwrap();
    assert_eq!(assessed.process_exit_code, 0);
    let pass_id = assessed.json["assessment"]["id"].as_str().unwrap().to_string();
    assert!(pass_id.starts_with("PASS-"));
    assert_eq!(assessed.json["assessment"]["assessor_actor"], "stub-advisor");
    assert_eq!(assessed.json["ladder"]["tried_rungs"][0]["status"], "reported");

    let resolved = ro(ws, &[
        "decide", "resolve", "--goal", "GOAL-1", "--id", "DEC-0001", "--choice", "a", "--proposal", &prop_id,
        "--assessment", &pass_id,
    ])
    .unwrap();
    assert_eq!(resolved.json["decision"]["status"], "resolved");
}

/// Every byte git keeps that a read-only probe could disturb: the index, `HEAD`, packed refs and
/// every loose ref file.
fn git_state_snapshot(ws: &Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    let git_dir = ws.join(".git");
    let mut out = vec![
        (git_dir.join("index"), std::fs::read(git_dir.join("index")).unwrap()),
        (git_dir.join("HEAD"), std::fs::read(git_dir.join("HEAD")).unwrap()),
    ];
    if let Ok(packed) = std::fs::read(git_dir.join("packed-refs")) {
        out.push((git_dir.join("packed-refs"), packed));
    }
    let mut stack = vec![git_dir.join("refs")];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                out.push((p.clone(), std::fs::read(&p).unwrap()));
            }
        }
    }
    out.sort();
    out
}

// verifies: B-65bcbba4, B-29645faa
#[test]
fn close_check_all_seven_statuses_and_sources_leave_git_index_refs_and_head_untouched() {
    use ro_store::store::GoalStatus;

    let (dir, home) = setup();
    let ws = dir.path();
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git").current_dir(ws).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    git(&["init"]);
    git(&["config", "user.name", "Test User"]);
    git(&["config", "user.email", "test@example.com"]);
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(ws.join("src/lib.rs"), "pub fn x() {}\n").unwrap();

    let eng = RoEngine::open(ws, &CLOCK).unwrap().with_tty_reader(&TTY);
    let set_status = |status: GoalStatus| {
        let mut rec = eng.store().read_goal("GOAL-1").unwrap();
        rec.status = status;
        eng.store().write_goal(&rec).unwrap();
    };
    let wire = |s: GoalStatus| serde_json::to_value(s).unwrap();

    let sources = ["cli", "hook", "ci"];
    let statuses = [
        GoalStatus::Active,
        GoalStatus::Paused,
        GoalStatus::Blocked,
        GoalStatus::AwaitingHuman,
        GoalStatus::Satisfied,
        GoalStatus::Accepted,
        GoalStatus::Cancelled,
    ];
    for status in statuses {
        set_status(status);
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", &format!("state {status:?}")]);
        // Rewrite a tracked file with identical bytes so the index holds stale stat data: a
        // `git status` that is allowed to refresh the index would rewrite it.
        std::fs::write(ws.join("src/lib.rs"), "pub fn x() {}\n").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));

        let before = git_state_snapshot(ws);
        let head_before = git(&["rev-parse", "HEAD"]);
        for src in sources {
            let r = ro(ws, &["close-check", "--goal", "GOAL-1", "--source", src]);
            match status {
                GoalStatus::Accepted | GoalStatus::Cancelled => {
                    if src == "cli" {
                        assert_eq!(code(r), "invalid_state_transition", "{status:?}/{src}");
                    } else {
                        let out = r.unwrap();
                        assert_eq!(out.json["outcome"], "no_goal", "{status:?}/{src}");
                        assert_eq!(out.json["passed"], true, "{status:?}/{src}");
                        assert_eq!(out.json["status"], wire(status), "{status:?}/{src}");
                    }
                }
                _ => {
                    let out = r.unwrap();
                    assert_eq!(out.json["status"], wire(status), "{status:?}/{src}");
                    assert_ne!(out.json["outcome"], "no_goal", "{status:?}/{src}");
                    assert_eq!(out.json["dry_run"], true, "{status:?}/{src}");
                    assert_eq!(out.json["head"], head_before.as_str(), "{status:?}/{src}");
                    let has_status_issue = out.json["structured_issues"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|i| i["category"] == "status");
                    let held = matches!(status, GoalStatus::Blocked | GoalStatus::AwaitingHuman);
                    assert_eq!(has_status_issue, held, "{status:?}/{src}");
                    if held {
                        assert_eq!(out.json["passed"], false, "{status:?}/{src}");
                        assert_eq!(out.process_exit_code, 1, "{status:?}/{src}");
                    }
                }
            }
        }
        assert_eq!(git_state_snapshot(ws), before, "{status:?}: git index/refs/HEAD changed");
        assert_eq!(git(&["rev-parse", "HEAD"]), head_before, "{status:?}: HEAD moved");
    }
    let _ = home;
}

// verifies: B-65bcbba4, B-cb9eff2c
// FIND-0012: an unresolvable --head must be refused under hook|ci even when no goal is
// discoverable from the branch; only a revision with no Ro-Goal trailer is `no_goal`.
#[test]
fn close_check_hook_ci_unresolvable_head_is_refused_not_no_goal() {
    let (dir, home) = setup();
    let ws = dir.path();
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git").current_dir(ws).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    git(&["init"]);
    git(&["config", "user.name", "Test User"]);
    git(&["config", "user.email", "test@example.com"]);
    git(&["add", "-A"]);
    git(&["commit", "-q", "-m", "state"]);

    for src in ["hook", "ci"] {
        assert_eq!(
            code(ro(ws, &["close-check", "--source", src, "--head", "no-such-rev"])),
            "invalid_argument",
            "{src}"
        );
        // A resolvable revision without a trailer stays `no_goal`.
        let out = ro(ws, &["close-check", "--source", src, "--head", "HEAD"]).unwrap();
        assert_eq!(out.json["outcome"], "no_goal", "{src}");
        assert_eq!(out.process_exit_code, 0, "{src}");
    }
    let _ = home;
}
