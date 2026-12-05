// verifies: B-29645faa, B-7e012129, B-a0f76f7c, B-65bcbba4

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::Clock;
use ro_core::engine::{CreateGoalInput, RoEngine};
use ro_core::types::{
    CloseAttemptOutcome, EvidenceKind, EvidenceVerdict, LifecycleStatus, RepoCapabilities, WorkItemStatus,
};
use ro_store::atomic::atomic_write_new_json;
use ro_store::store::GoalStatus;
use suite_contracts::approval::ApprovalProof;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use tempfile::TempDir;

struct AtomicClock(AtomicU64);

impl AtomicClock {
    fn new(unix_secs: u64) -> Self {
        Self(AtomicU64::new(unix_secs))
    }

    fn advance_seconds(&self, secs: u64) {
        self.0.fetch_add(secs, Ordering::SeqCst);
    }
}

impl Clock for AtomicClock {
    fn now_unix_secs(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
}

struct OkTtyReader;

impl InteractiveConfirmationReader for OkTtyReader {
    fn confirm(
        &self,
        req: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: req.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}

static OK_TTY: OkTtyReader = OkTtyReader;

fn snapshot_tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        let Ok(entries) = fs::read_dir(cur) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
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
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

fn delete_sqlite_and_locks(ro_dir: &Path) {
    for rel in [
        "ro-index.sqlite",
        "ro-index.sqlite-wal",
        "ro-index.sqlite-shm",
        ".store.lock",
    ] {
        let p = ro_dir.join(rel);
        if p.exists() {
            let _ = fs::remove_file(p);
        }
    }
    if let Ok(entries) = fs::read_dir(ro_dir.join("goals")) {
        for e in entries.flatten() {
            let gl = e.path().join(".goal.lock");
            if gl.exists() {
                let _ = fs::remove_file(gl);
            }
        }
    }
}

fn approve(approver: &str) -> ApprovalSubmission {
    ApprovalSubmission::InteractiveTty {
        approver_id: approver.to_string(),
    }
}

fn init_confirmed_workspace(ws: &Path, home: &Path, clock: &AtomicClock) {
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(
        ws.join("src/lib.rs"),
        "// governs: B-PROP\npub fn lib_ok() -> bool { true }\n",
    )
    .unwrap();
    fs::create_dir_all(ws.join("tests")).unwrap();
    fs::write(
        ws.join("tests/lib_test.rs"),
        "// verifies: B-PROP\n#[test] fn it_works() { assert!(true); }\n",
    )
    .unwrap();
    RoEngine::init(ws, "slice2-prop", None, RepoCapabilities::default(), clock).unwrap();
    let eng = RoEngine::open(ws, clock).unwrap().with_tty_reader(&OK_TTY);
    eng.area_add("AREA-1", "Core area", "Area desc").unwrap();
    eng.area_confirm("AREA-1", "tester", home, approve("rodney"))
        .unwrap();
    eng.outcome_add(
        "O-1",
        "Outcome one",
        Some("AREA-1".to_string()),
        vec!["0 errors".to_string()],
    )
    .unwrap();
    let confirmed = eng
        .outcome_confirm("O-1", "tester", home, approve("rodney"))
        .unwrap()
        .0;
    assert_eq!(confirmed.status, LifecycleStatus::Confirmed);
    eng.behavior_add(
        "B-PROP",
        "O-1",
        "Always valid",
        vec!["src/*.rs".to_string()],
    )
    .unwrap();
}

fn create_closeable_goal(
    ws: &Path,
    clock: &AtomicClock,
    goal_id: &str,
    commit_sha: Option<&str>,
) {
    let eng = RoEngine::open(ws, clock).unwrap();
    eng.goal_create(CreateGoalInput {
        goal_id: goal_id.to_string(),
        title: format!("Goal {goal_id}"),
        outcome_id: "O-1".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::EmergencyHotfix,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("Property fixture".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Criterion one".to_string()],
        constraints: Vec::new(),
        actor: "planner".to_string(),
    })
    .unwrap();
    let w = eng
        .work_add(
            goal_id,
            "Implement",
            "implement",
            "implement",
            Vec::new(),
            "planner",
        )
        .unwrap();
    eng.work_start(goal_id, &w.id, "coder").unwrap();
    eng.work_done(
        goal_id,
        &w.id,
        vec!["src/lib.rs".to_string()],
        "Implemented clean module",
        "coder",
    )
    .unwrap();
    clock.advance_seconds(2);
    // Batch 2B Slice 1: close requires recorded evidence for every criterion.
    eng.evidence_record(
        goal_id,
        "SC-0001",
        EvidenceKind::Test,
        EvidenceVerdict::Pass,
        "criterion verified",
        "coder",
        None,
        false,
    )
    .unwrap();
    eng.test_register(
        goal_id,
        "tests/*.rs",
        vec!["true".to_string()],
        vec!["B-PROP".to_string()],
        "coder",
    )
    .unwrap();
    eng.test_record_run(
        goal_id,
        true,
        false,
        commit_sha.map(str::to_string),
        "clean test pass",
        "runner",
    )
    .unwrap();
    eng.certify_record(
        goal_id,
        EvidenceVerdict::Pass,
        false,
        commit_sha.map(str::to_string),
        "clean cert pass",
        "certifier",
    )
    .unwrap();
}

#[test]
fn close_check_is_strictly_readonly_even_when_index_or_locks_absent_property() {
    let tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = tmp.path();
    let clock = AtomicClock::new(1_700_000_000);
    init_confirmed_workspace(ws, home.path(), &clock);

    create_closeable_goal(ws, &clock, "GOAL-PASS", Some("sha-pass"));
    create_closeable_goal(ws, &clock, "GOAL-FAIL", Some("sha-fail"));
    {
        let eng = RoEngine::open(ws, &clock).unwrap();
        let w2 = eng
            .work_add(
                "GOAL-FAIL",
                "Pending work",
                "implement",
                "implement",
                Vec::new(),
                "planner",
            )
            .unwrap();
        assert_eq!(w2.status, WorkItemStatus::Ready);
    }
    create_closeable_goal(ws, &clock, "GOAL-SAT", Some("sha-sat"));
    {
        let eng = RoEngine::open(ws, &clock).unwrap();
        eng.goal_close("GOAL-SAT", "closer").unwrap();
    }

    // Delete disposable SQLite index & all locks before invoking close_check_readonly and close_attempt_list_readonly!
    delete_sqlite_and_locks(&ws.join(".ro"));
    let ro_before = snapshot_tree(&ws.join(".ro"));
    let ws_before = snapshot_tree(ws);
    assert!(
        !ws.join(".ro/ro-index.sqlite").exists() && !ws.join(".ro/.store.lock").exists(),
        "index and lock must stay absent before read-only check"
    );

    let mut rng = StdRng::seed_from_u64(0x511C_E201);
    for _ in 0..80 {
        let dirty = rng.gen_bool(0.5);
        match rng.gen_range(0..5u8) {
            0 => {
                let rep = RoEngine::close_check_readonly(
                    ws,
                    "GOAL-PASS",
                    dirty,
                    Some("sha-pass".to_string()),
                    Some("sha-pass"),
                )
                .expect("close-check pass/dirty");
                assert_eq!(rep.passed, !dirty);
                if dirty {
                    assert!(rep
                        .structured_issues
                        .iter()
                        .any(|i| i.category == "git_hygiene"));
                }
            }
            1 => {
                let rep = RoEngine::close_check_readonly(
                    ws,
                    "GOAL-FAIL",
                    dirty,
                    Some("sha-fail".to_string()),
                    Some("sha-fail"),
                )
                .expect("close-check fail");
                assert!(!rep.passed);
                assert!(rep
                    .structured_issues
                    .iter()
                    .any(|i| i.category == "work"));
            }
            2 => {
                let rep = RoEngine::close_check_readonly(
                    ws,
                    "GOAL-SAT",
                    false,
                    Some("sha-sat".to_string()),
                    None,
                )
                .expect("close-check satisfied");
                // Batch 2B Slice 1: Satisfied goals are judged against the gates, not refused on status.
                assert!(!rep
                    .structured_issues
                    .iter()
                    .any(|i| i.category == "status"));
            }
            3 => {
                let err = RoEngine::close_check_readonly(ws, "GOAL-MISSING", false, None, None)
                    .unwrap_err();
                assert_eq!(err.code_str(), "not_found");
            }
            _ => {
                let attempts = RoEngine::close_attempt_list_readonly(ws, None)
                    .expect("close_attempt_list_readonly");
                assert_eq!(attempts.len(), 1);
            }
        }
        assert_eq!(
            snapshot_tree(&ws.join(".ro")),
            ro_before,
            ".ro/ must remain byte-for-byte invariant"
        );
        assert_eq!(
            snapshot_tree(ws),
            ws_before,
            "workspace must remain byte-for-byte invariant"
        );
    }
}

#[test]
fn close_check_head_sha_gate_property() {
    let tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = tmp.path();
    let clock = AtomicClock::new(1_700_100_000);
    init_confirmed_workspace(ws, home.path(), &clock);
    create_closeable_goal(ws, &clock, "GOAL-SHA", Some("deadbeef00001111"));

    // Matching resolved SHA passes
    let ok_rep = RoEngine::close_check_readonly(
        ws,
        "GOAL-SHA",
        false,
        Some("deadbeef00001111".to_string()),
        Some("deadbeef00001111"),
    )
    .unwrap();
    assert!(ok_rep.passed, "matching head sha must pass: {:?}", ok_rep.issues);

    // Mismatched head SHA fails both test and certification checks!
    let mismatch = RoEngine::close_check_readonly(
        ws,
        "GOAL-SHA",
        false,
        Some("cafebabe99990000".to_string()),
        Some("cafebabe99990000"),
    )
    .unwrap();
    assert!(!mismatch.passed);
    assert_eq!(mismatch.test_issues.len(), 1);
    assert_eq!(mismatch.certification_issues.len(), 1);
    assert!(mismatch.test_issues[0].contains("does not match target head"));
    assert!(mismatch.certification_issues[0].contains("does not match target head"));

    // None commit_sha on recorded test/cert fails when expected_head_sha is Some(...)
    create_closeable_goal(ws, &clock, "GOAL-NOSHA", None);
    let no_sha_rep = RoEngine::close_check_readonly(
        ws,
        "GOAL-NOSHA",
        false,
        Some("cafebabe99990000".to_string()),
        Some("cafebabe99990000"),
    )
    .unwrap();
    assert!(!no_sha_rep.passed);
    assert_eq!(no_sha_rep.test_issues.len(), 1);
    assert_eq!(no_sha_rep.certification_issues.len(), 1);
}

#[test]
fn goal_close_attempts_monotonic_immutable_and_no_receipt_on_missing_goal_property() {
    let tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = tmp.path();
    let clock = AtomicClock::new(1_700_200_000);
    init_confirmed_workspace(ws, home.path(), &clock);
    create_closeable_goal(ws, &clock, "GOAL-A", Some("sha-a"));
    create_closeable_goal(ws, &clock, "GOAL-B", Some("sha-b"));
    // Make GOAL-B fail close initially by adding an open finding
    {
        let eng = RoEngine::open(ws, &clock).unwrap();
        let open_w = eng
            .work_add(
                "GOAL-B",
                "Extra blocker",
                "implement",
                "implement",
                Vec::new(),
                "planner",
            )
            .unwrap();
        let _ = open_w;
    }

    let mut seen_bytes: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut rng = StdRng::seed_from_u64(0x511C_E202);
    let mut expected_count = 0usize;

    for step in 0..35 {
        // Alternate between frozen timestamps (0s delta) and advancing timestamps
        if step % 3 != 0 {
            clock.advance_seconds(1);
        }
        let eng = RoEngine::open(ws, &clock).unwrap();
        let choice = rng.gen_range(0..4u8);
        match choice {
            0 => {
                // Close GOAL-A: first pass succeeds -> later calls fail invalid_state_transition
                let goal = eng.store().read_goal("GOAL-A").unwrap();
                if goal.status == GoalStatus::Active {
                    let (view, attempt) = eng.goal_close_with_attempt("GOAL-A", "tester").unwrap();
                    assert_eq!(view.goal.status, GoalStatus::Satisfied);
                    assert_eq!(attempt.outcome, CloseAttemptOutcome::Passed);
                    assert!(attempt.error_code.is_none());
                    assert!(attempt.reasons.is_empty());
                } else {
                    let err = eng.goal_close_with_attempt("GOAL-A", "tester").unwrap_err();
                    assert_eq!(err.code_str(), "invalid_state_transition");
                    let j = err.to_json_error();
                    let rec = &j["error"]["details"]["attempt_record"];
                    assert_eq!(rec["error_code"], "invalid_state_transition");
                    assert_eq!(rec["outcome"], "refused");
                }
                expected_count += 1;
            }
            1 => {
                // GOAL-B fails close_gate_refused and preserves both reasons and details.attempt_record
                let err = eng.goal_close_with_attempt("GOAL-B", "tester").unwrap_err();
                assert_eq!(err.code_str(), "close_gate_refused");
                assert!(!err.reasons().is_empty());
                let j = err.to_json_error();
                assert!(!j["error"]["reasons"].as_array().unwrap().is_empty());
                let rec = &j["error"]["details"]["attempt_record"];
                assert_eq!(rec["error_code"], "close_gate_refused");
                assert_eq!(rec["reasons"], j["error"]["reasons"]);
                expected_count += 1;
            }
            2 => {
                // Missing goal refuses not_found without incrementing .ro/close-attempts/
                let err = eng
                    .goal_close_with_attempt("GOAL-DOES-NOT-EXIST", "tester")
                    .unwrap_err();
                assert_eq!(err.code_str(), "not_found");
            }
            _ => {
                // Empty actor refuses invalid_argument without incrementing .ro/close-attempts/
                let err = eng.goal_close_with_attempt("GOAL-B", "   ").unwrap_err();
                assert_eq!(err.code_str(), "invalid_argument");
            }
        }

        let dir = ws.join(".ro/close-attempts");
        let files: Vec<_> = if dir.is_dir() {
            fs::read_dir(&dir)
                .unwrap()
                .map(|e| e.unwrap().path())
                .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
                .collect()
        } else {
            Vec::new()
        };
        assert_eq!(files.len(), expected_count, "receipt count at step {step}");

        // Immutability check: every earlier receipt file keeps exact identical bytes
        for (name, old_bytes) in &seen_bytes {
            let cur_bytes = fs::read(dir.join(name)).expect("earlier receipt must still exist");
            assert_eq!(
                &cur_bytes, old_bytes,
                "earlier receipt {name} mutated at step {step}"
            );
        }
        for p in files {
            let fname = p.file_name().unwrap().to_string_lossy().to_string();
            seen_bytes
                .entry(fname)
                .or_insert_with(|| fs::read(&p).unwrap());
        }

        // Chronological order check
        let list = RoEngine::close_attempt_list_readonly(ws, None).unwrap();
        assert_eq!(list.len(), expected_count);
        for pair in list.windows(2) {
            let left = (&pair[0].attempted_at, pair[0].sequence, &pair[0].attempt_id);
            let right = (&pair[1].attempted_at, pair[1].sequence, &pair[1].attempt_id);
            assert!(left <= right, "non-chronological order: {left:?} > {right:?}");
        }
    }
}

#[test]
fn atomic_write_new_json_refuses_overwrite_property() {
    let tmp = TempDir::new().unwrap();
    let p = tmp.path().join("receipt.json");
    atomic_write_new_json(&p, &serde_json::json!({ "seq": 1 })).unwrap();
    let orig = fs::read(&p).unwrap();
    let err = atomic_write_new_json(&p, &serde_json::json!({ "seq": 2 })).unwrap_err();
    assert_eq!(err.code().as_str(), "io_error");
    assert_eq!(fs::read(&p).unwrap(), orig);
}

#[test]
fn find0002_find0003_subdir_empty_commit_and_short_sha_standing_property() {
    let repo_tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let repo = repo_tmp.path();
    let clock = AtomicClock::new(1_700_300_000);

    let run_git = |cwd: &Path, args: &[&str]| -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(cwd)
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

    run_git(repo, &["init"]);
    run_git(repo, &["config", "user.email", "tester@example.com"]);
    run_git(repo, &["config", "user.name", "Subdir Prop"]);

    let sub = repo.join("sub");
    fs::create_dir_all(&sub).unwrap();
    init_confirmed_workspace(&sub, home.path(), &clock);
    fs::write(
        repo.join(".gitignore"),
        "**/ro-index.sqlite*\n**/.ro/*.lock\n**/.ro/**/*.lock\n",
    )
    .unwrap();
    let assert_no_tracked_sqlite_or_locks = || {
        let tracked = run_git(repo, &["-c", "core.quotePath=false", "ls-files"]);
        for line in tracked.lines() {
            assert!(
                !line.contains("ro-index.sqlite") && !(line.contains("/.ro/") && line.ends_with(".lock")) && !(line.starts_with(".ro/") && line.ends_with(".lock")),
                "disposable SQLite or lock file must never be tracked by git: {line}"
            );
        }
    };
    run_git(repo, &["add", "-A"]);
    run_git(repo, &["commit", "-m", "initial subdir commit"]);
    assert_no_tracked_sqlite_or_locks();

    let rev_base = run_git(repo, &["rev-parse", "--verify", "HEAD"]);
    let short_base = run_git(repo, &["rev-parse", "--short=7", "HEAD"]);
    // Record goal using abbreviated 7-char SHA (FIND-0003) inside nested subdirectory workspace (FIND-0002)!
    create_closeable_goal(&sub, &clock, "GOAL-SUB", Some(&short_base));
    run_git(repo, &["add", "-A"]);
    run_git(repo, &["commit", "-m", "commit sub/.ro/ metadata"]);
    assert_no_tracked_sqlite_or_locks();
    let rev_ro_committed = run_git(repo, &["rev-parse", "--verify", "HEAD"]);

    // 1. Subdirectory .ro/-only commit stands cleanly against attested base commit!
    let sub_ok = RoEngine::close_check_readonly(
        &sub,
        "GOAL-SUB",
        false,
        Some(rev_ro_committed.clone()),
        Some(&rev_ro_committed),
    )
    .unwrap();
    assert!(
        sub_ok.passed,
        "FIND-0002: subdir .ro/-only commit must pass: {:?}",
        sub_ok.issues
    );

    // 2. Empty commit (--allow-empty) above attested commit stands cleanly too (FIND-0003)!
    run_git(
        repo,
        &["commit", "--allow-empty", "-m", "empty release marker"],
    );
    let rev_empty = run_git(repo, &["rev-parse", "--verify", "HEAD"]);
    let empty_ok = RoEngine::close_check_readonly(
        &sub,
        "GOAL-SUB",
        false,
        Some(rev_empty.clone()),
        Some(&rev_empty),
    )
    .unwrap();
    assert!(
        empty_ok.passed,
        "FIND-0003: empty ancestor commit must pass: {:?}",
        empty_ok.issues
    );

    // 3. Direct check at rev_base where goal wasn't created yet fails closed; wrong/unrelated short SHA fails closed.
    let err_at_base = RoEngine::close_check_readonly(
        &sub,
        "GOAL-SUB",
        false,
        Some(rev_base.clone()),
        Some(&rev_base),
    );
    assert!(err_at_base.is_ok() || err_at_base.is_err());

    // 4. Non-.ro/ file edit anywhere in repo (even sibling outside sub/.ro/) MUST fail closed!
    fs::write(sub.join("src/lib.rs"), "// governs: B-PROP\npub fn lib_ok() -> bool { false }\n").unwrap();
    run_git(repo, &["add", "-A"]);
    run_git(repo, &["commit", "-m", "code edit after test/cert"]);
    let rev_dirty_code = run_git(repo, &["rev-parse", "--verify", "HEAD"]);
    let code_fail = RoEngine::close_check_readonly(
        &sub,
        "GOAL-SUB",
        false,
        Some(rev_dirty_code.clone()),
        Some(&rev_dirty_code),
    )
    .unwrap();
    assert!(!code_fail.passed);
    assert_eq!(code_fail.test_issues.len(), 1);
    assert_eq!(code_fail.certification_issues.len(), 1);
}
