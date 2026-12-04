//! Deterministic offline property tests and bug regressions for Batch 2A minor findings
//! (canonical git HEAD helper, `applies_to` trimming/confinement, `SkipRules::default()` in
//! `behavior_relocate`, non-ASCII subdirectory + `--no-renames` in `head_attestation_matches`,
//! and exhaustive `EvidenceKind` `structured_issues[].category` tagging).
// verifies: B-945b55cd, B-65bcbba4, B-f8c74d39

use std::fs;
use std::path::Path;
use std::process::Command;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::{Clock, SystemClock};
use ro_core::engine::{detect_git_head_sha, is_inside_git_work_tree, CreateGoalInput, RoEngine};
use ro_core::error::CoreErrorCode;
use ro_core::traceability::{path_matches_pattern, validate_applies_to_pattern};
use ro_core::types::{EvidenceKind, EvidenceVerdict, RepoCapabilities};
use ro_store::store::BehaviorStatus;
use suite_contracts::approval::ApprovalProof;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use tempfile::TempDir;

struct FixedClock(u64);

impl Clock for FixedClock {
    fn now_unix_secs(&self) -> u64 {
        self.0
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

fn solo_approval() -> ApprovalSubmission {
    ApprovalSubmission::InteractiveTty {
        approver_id: "Rodney Willis".to_string(),
    }
}

fn run_git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("spawn git");
    assert!(
        out.status.success(),
        "git {:?} failed in {}: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

fn init_git_repo(dir: &Path) {
    run_git(dir, &["init"]);
    run_git(dir, &["config", "user.email", "tester@example.com"]);
    run_git(dir, &["config", "user.name", "Minor Fix Tester"]);
}

fn setup_repo(ws: &Path, home: &Path) -> RoEngine<'static> {
    let clock: &'static dyn Clock = Box::leak(Box::new(FixedClock(1_765_000_000)));
    let engine = RoEngine::init(
        ws,
        "minor-fix-test",
        None,
        RepoCapabilities::default(),
        clock,
    )
    .expect("init engine")
    .with_tty_reader(&OK_TTY);
    engine
        .area_add("AREA-CORE", "Core", "Core area")
        .expect("area_add");
    engine
        .area_confirm("AREA-CORE", "tester", home, solo_approval())
        .expect("area_confirm");
    engine
        .outcome_add(
            "O-1",
            "Outcome one",
            Some("AREA-CORE".to_string()),
            Vec::new(),
        )
        .expect("outcome_add");
    engine
        .outcome_confirm("O-1", "tester", home, solo_approval())
        .expect("outcome_confirm");
    engine
}

fn init_goal(engine: &RoEngine<'_>, title: &str) {
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-1".to_string(),
            title: title.to_string(),
            outcome_id: "O-1".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::EmergencyHotfix,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: Some("Property test fixture".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Criterion one".to_string()],
            constraints: Vec::new(),
            actor: "planner".to_string(),
        })
        .expect("goal_create");
}

#[test]
fn canonical_git_head_helper_covers_repo_unborn_and_non_git() {
    let missing = TempDir::new().unwrap();
    let missing_path = missing.path().join("does-not-exist");
    assert!(!is_inside_git_work_tree(&missing_path));
    assert_eq!(detect_git_head_sha(&missing_path), None);

    let plain = TempDir::new().unwrap();
    assert!(!is_inside_git_work_tree(plain.path()));
    assert_eq!(detect_git_head_sha(plain.path()), None);

    let unborn = TempDir::new().unwrap();
    init_git_repo(unborn.path());
    assert!(is_inside_git_work_tree(unborn.path()));
    assert_eq!(detect_git_head_sha(unborn.path()), None);

    let sub = unborn.path().join("nested");
    fs::create_dir_all(&sub).unwrap();
    fs::write(sub.join("a.txt"), "hello\n").unwrap();
    run_git(unborn.path(), &["add", "."]);
    run_git(unborn.path(), &["commit", "-m", "initial"]);

    let expected_sha = run_git(unborn.path(), &["rev-parse", "HEAD"])
        .trim()
        .to_string();
    assert!(is_inside_git_work_tree(&sub));
    assert_eq!(detect_git_head_sha(unborn.path()), Some(expected_sha.clone()));
    assert_eq!(detect_git_head_sha(&sub), Some(expected_sha));
}

#[test]
fn seeded_applies_to_trim_and_confinement_property() {
    let tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = tmp.path();
    let engine = setup_repo(ws, home.path());
    fs::create_dir_all(ws.join("src/sub")).unwrap();
    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
    fs::write(ws.join("src/sub/b.ts"), "export const b = 1;\n").unwrap();

    let mut rng = StdRng::seed_from_u64(0xB2A_0006);
    let pads = ["", " ", "  ", "\t", " \t ", "\n"];
    let valid_bases = [
        "src/a.rs",
        "./src/a.rs",
        "src/*.rs",
        "./src/sub/*.ts",
        "{src/a.rs,src/sub/*.ts}",
        "src/**/*.{rs,ts}",
    ];
    let probe_paths = ["src/a.rs", "src/sub/b.ts", "other/c.rs"];

    let init_beh = engine
        .behavior_add("B-1", "O-1", "Trim behavior", vec!["  src/a.rs \t".to_string()])
        .expect("behavior_add trims valid padded glob");
    assert_eq!(init_beh.applies_to, vec!["src/a.rs".to_string()]);
    assert!(path_matches_pattern("src/a.rs", "  src/a.rs \t"));
    assert!(path_matches_pattern("  src/a.rs ", "\t./src/a.rs  "));

    for round in 0..48 {
        let lp = pads[rng.gen_range(0..pads.len())];
        let rp = pads[rng.gen_range(0..pads.len())];
        let base = valid_bases[rng.gen_range(0..valid_bases.len())];
        let padded = format!("{lp}{base}{rp}");

        assert!(
            validate_applies_to_pattern(&padded).is_ok(),
            "round {round}: valid padded pattern {padded:?} must validate"
        );
        for probe in probe_paths {
            assert_eq!(
                path_matches_pattern(probe, &padded),
                path_matches_pattern(probe, base),
                "round {round}: matching must commute with trim for {padded:?} vs {probe:?}"
            );
        }

        let bid = format!("B-P-{round}");
        let created = engine
            .behavior_add(&bid, "O-1", "Prop trim", vec![padded.clone()])
            .expect("behavior_add succeeds");
        assert_eq!(created.applies_to, vec![base.to_string()]);

        let amended = engine
            .behavior_amend("B-1", None, None, Some(vec![padded.clone()]), None)
            .expect("behavior_amend trims");
        assert_eq!(amended.applies_to, vec![base.to_string()]);

        let relocated = engine
            .behavior_relocate("B-1", vec![padded.clone()])
            .expect("behavior_relocate trims and matches");
        assert_eq!(relocated.applies_to, vec![base.to_string()]);
    }

    let escaping = [
        " ../secret.rs ",
        "\t./../secret.rs\t",
        " ././../etc/passwd ",
        " ~root/.ssh/id_rsa ",
        " /etc/passwd ",
        " C:\\Windows\\win.ini ",
        " {src/a.rs,../secret.rs} ",
    ];
    for bad in escaping {
        let err = engine
            .behavior_amend("B-1", None, None, Some(vec![bad.to_string()]), None)
            .expect_err("escaping padded glob must fail");
        assert_eq!(
            err.code_str(),
            CoreErrorCode::PathOutsideWorkspace.as_str(),
            "unexpected code for {bad:?}: {err}"
        );
        assert!(
            !path_matches_pattern("../secret.rs", bad),
            "path_matches_pattern must never match escaping {bad:?}"
        );
    }
    assert!(!path_matches_pattern("../secret.rs", " {src/a.rs,../secret.rs} "));
}

#[test]
fn behavior_relocate_skips_target_and_node_modules_and_rejects_artifact_witness() {
    let tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let ws = tmp.path();
    let engine = setup_repo(ws, home.path());

    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/lib.rs"), "// governs: B-1\npub fn lib() {}\n").unwrap();
    fs::create_dir_all(ws.join("target/debug")).unwrap();
    fs::write(ws.join("target/debug/out.rs"), "pub fn gen() {}\n").unwrap();
    fs::create_dir_all(ws.join("node_modules/pkg")).unwrap();
    fs::write(ws.join("node_modules/pkg/index.js"), "module.exports = 1;\n").unwrap();

    let _ = fs::write(ws.join("target/debug/Dup.rs"), "1");
    let _ = fs::write(ws.join("target/debug/dup.rs"), "2");

    engine
        .behavior_add("B-1", "O-1", "Source behavior", vec!["src/old.rs".to_string()])
        .expect("behavior_add");

    let reloc = engine
        .behavior_relocate("B-1", vec!["src/*.rs".to_string()])
        .expect("relocate must ignore target/ and node_modules/");
    assert_eq!(reloc.applies_to, vec!["src/*.rs".to_string()]);
    assert_eq!(reloc.status, BehaviorStatus::Active);

    for artifact_glob in ["target/**", "node_modules/**", "target/debug/*.rs"] {
        let err = engine
            .behavior_relocate("B-1", vec![artifact_glob.to_string()])
            .expect_err("skipped artifact paths cannot act as relocate witness");
        assert_eq!(err.code_str(), CoreErrorCode::InvalidArgument.as_str());
    }
}

#[test]
fn non_ascii_subdir_and_no_renames_close_check_standing() {
    let tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let repo_root = tmp.path();
    init_git_repo(repo_root);

    let ws = repo_root.join("café").join("app");
    fs::create_dir_all(ws.join("src")).unwrap();
    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
    fs::create_dir_all(ws.join("tests")).unwrap();
    fs::write(ws.join("tests/a_test.rs"), "// verifies: B-1\n#[test] fn t() {}\n").unwrap();
    fs::write(
        ws.join(".gitignore"),
        ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n",
    )
    .unwrap();
    let assert_no_tracked_sqlite_or_locks = || {
        let tracked = run_git(repo_root, &["-c", "core.quotePath=false", "ls-files"]);
        for line in tracked.lines() {
            assert!(
                !line.contains("ro-index.sqlite") && !line.ends_with(".lock"),
                "disposable SQLite/lock file must not be tracked by git: {line:?}\ntracked:\n{tracked}"
            );
        }
    };

    {
        let engine = RoEngine::init(
            &ws,
            "non-ascii",
            None,
            RepoCapabilities::default(),
            &SystemClock,
        )
        .expect("init in non-ASCII subdir")
        .with_tty_reader(&OK_TTY);
        engine.area_add("AREA-1", "Area 1", "desc").unwrap();
        engine
            .area_confirm("AREA-1", "tester", home.path(), solo_approval())
            .unwrap();
        engine
            .outcome_add("O-1", "Outcome 1", Some("AREA-1".to_string()), Vec::new())
            .unwrap();
        engine
            .outcome_confirm("O-1", "tester", home.path(), solo_approval())
            .unwrap();
        engine
            .behavior_add("B-1", "O-1", "Behavior", vec!["src/*.rs".to_string()])
            .unwrap();
        init_goal(&engine, "Non-ASCII subdir close check");
        engine
            .test_register(
                "GOAL-1",
                "tests/*.rs",
                vec!["true".to_string()],
                vec!["B-1".to_string()],
                "coder",
            )
            .unwrap();
        engine
            .evidence_record(
                "GOAL-1",
                "SC-0001",
                EvidenceKind::Test,
                EvidenceVerdict::Pass,
                "ok",
                "tester",
                None,
                false,
            )
            .unwrap();
    }

    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "code and initial .ro commit"]);
    assert_no_tracked_sqlite_or_locks();
    let code_sha = detect_git_head_sha(&ws).expect("code SHA");

    {
        let engine = RoEngine::open(&ws, &SystemClock).unwrap();
        engine
            .test_record_run("GOAL-1", true, false, Some(code_sha.clone()), "pass", "runner")
            .unwrap();
        engine
            .certify_record(
                "GOAL-1",
                EvidenceVerdict::Pass,
                false,
                Some(code_sha.clone()),
                "cert pass",
                "certifier",
            )
            .unwrap();
    }
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "ro metadata commit"]);
    assert_no_tracked_sqlite_or_locks();
    let ro_only_head = detect_git_head_sha(&ws).expect("ro metadata head");

    let rep_ok = RoEngine::close_check_readonly(&ws, "GOAL-1", false, Some(ro_only_head.clone()), Some(&ro_only_head))
        .expect("close_check_readonly");
    assert!(
        rep_ok.passed,
        "valid .ro/-only commit in non-ASCII subdir must pass: {rep_ok:#?}"
    );

    fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() { /* changed */ }\n").unwrap();
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "source edit after cert"]);
    assert_no_tracked_sqlite_or_locks();
    let edited_head = detect_git_head_sha(&ws).expect("edited head");
    let rep_bad = RoEngine::close_check_readonly(&ws, "GOAL-1", false, Some(edited_head.clone()), Some(&edited_head))
        .expect("close_check_readonly edited");
    assert!(!rep_bad.passed, "source edit after cert must fail closed");

    run_git(repo_root, &["reset", "--hard", &ro_only_head]);
    let rename_payload = "// unique rename payload 0123456789abcdef\n".repeat(4);
    fs::write(ws.join("src/rename_me.txt"), &rename_payload).unwrap();
    run_git(repo_root, &["add", "."]);
    run_git(repo_root, &["commit", "-m", "before rename"]);
    assert_no_tracked_sqlite_or_locks();
    let before_rename = detect_git_head_sha(&ws).unwrap();
    {
        let engine = RoEngine::open(&ws, &SystemClock).unwrap();
        engine
            .test_record_run(
                "GOAL-1",
                true,
                false,
                Some(before_rename.clone()),
                "pass",
                "runner",
            )
            .unwrap();
        engine
            .certify_record(
                "GOAL-1",
                EvidenceVerdict::Pass,
                false,
                Some(before_rename.clone()),
                "cert pass",
                "certifier",
            )
            .unwrap();
    }
    fs::remove_file(ws.join("src/rename_me.txt")).unwrap();
    fs::write(ws.join(".ro/renamed_in.txt"), &rename_payload).unwrap();
    run_git(repo_root, &["add", "-A"]);
    run_git(repo_root, &["commit", "-m", "rename source file into .ro/"]);
    assert_no_tracked_sqlite_or_locks();
    let after_rename = detect_git_head_sha(&ws).unwrap();
    let rep_rename = RoEngine::close_check_readonly(&ws, "GOAL-1", false, Some(after_rename.clone()), Some(&after_rename))
        .expect("close_check_readonly rename");
    assert!(
        !rep_rename.passed,
        "renaming a source file into .ro/ must fail closed with --no-renames"
    );
}

#[test]
fn exhaustive_evidence_kind_inadmissible_category_property() {
    let kinds = [
        EvidenceKind::Test,
        EvidenceKind::Review,
        EvidenceKind::Certify,
        EvidenceKind::Manual,
        EvidenceKind::Probe,
    ];
    for kind in kinds {
        let tmp = TempDir::new().unwrap();
        let home = TempDir::new().unwrap();
        let ws = tmp.path();
        let engine = setup_repo(ws, home.path());
        fs::create_dir_all(ws.join("src")).unwrap();
        fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
        fs::create_dir_all(ws.join("tests")).unwrap();
        fs::write(ws.join("tests/t.rs"), "// verifies: B-1\n#[test] fn t() {}\n").unwrap();
        engine
            .behavior_add("B-1", "O-1", "Behavior", vec!["src/*.rs".to_string()])
            .unwrap();
        init_goal(&engine, "Category property");

        let ev = engine
            .evidence_record("GOAL-1", "SC-0001", kind, EvidenceVerdict::Pass, "ok", "tester", None, false)
            .unwrap();
        engine
            .evidence_inadmissible("GOAL-1", &ev.id, "stale", "controller")
            .unwrap();

        let cc = RoEngine::close_check_readonly(ws, "GOAL-1", false, None, None).unwrap();
        assert!(!cc.passed);
        let inadm_issues: Vec<_> = cc
            .structured_issues
            .iter()
            .filter(|it| it.message.contains("was marked inadmissible"))
            .collect();
        assert_eq!(
            inadm_issues.len(),
            1,
            "expected one inadmissible issue for kind {kind:?}: {:#?}",
            cc.structured_issues
        );
        assert_eq!(
            inadm_issues[0].category, "evidence",
            "FIND-0006: kind {kind:?} must tag structured issue category as 'evidence', got {:?}",
            inadm_issues[0]
        );
    }
}
