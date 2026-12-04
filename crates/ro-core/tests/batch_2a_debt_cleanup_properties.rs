//! Deterministic offline property tests for Batch 2A non-blocking debt cleanup:
//! brace-expanded `./` normalization & all-branch confinement in `path_matches_pattern`,
//! whitespace-trimmed `applies_to` persistence in `migrate_from_gdd`, `-c diff.relative=false`
//! in `head_attestation_matches`, and exhaustive `.ro/*.lock` gitignore coverage.
// verifies: B-945b55cd, B-65bcbba4, B-74ab0d91

use std::fs;
use std::path::Path;
use std::process::Command;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::{Clock, SystemClock};
use ro_core::engine::{detect_git_head_sha, CreateGoalInput, RoEngine};
use ro_core::error::CoreError;
use ro_core::traceability::{path_matches_pattern, validate_applies_to_pattern};
use ro_core::types::{EvidenceKind, EvidenceVerdict, RepoCapabilities};
use ro_store::store::BehaviorFilter;
use serde_json::json;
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
    run_git(dir, &["config", "user.name", "Debt Cleanup Tester"]);
}

fn assert_no_tracked_sqlite_or_locks(repo_root: &Path) {
    let tracked = run_git(repo_root, &["-c", "core.quotePath=false", "ls-files"]);
    for line in tracked.lines() {
        assert!(
            !line.contains("ro-index.sqlite")
                && !(line.contains(".ro/") && line.ends_with(".lock")),
            "disposable SQLite/lock file must never be tracked by git: {line:?}\ntracked:\n{tracked}"
        );
    }
}

fn create_goal_input(id: &str, title: &str) -> CreateGoalInput {
    CreateGoalInput {
        goal_id: id.to_string(),
        title: title.to_string(),
        outcome_id: "O-1".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::EmergencyHotfix,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "Rodney Willis".to_string(),
            break_glass_reason: Some("debt cleanup property test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Criterion 1".to_string()],
        constraints: Vec::new(),
        actor: "planner".to_string(),
    }
}

#[test]
fn brace_dot_slash_and_all_branch_confinement_property() {
    let mut rng = StdRng::seed_from_u64(0xB2A0_DEB7_0001);
    let safe_branches = ["src/a.rs", "crates/core/lib.rs", "tests/*.rs"];
    let target_paths = ["src/a.rs", "./src/a.rs", "crates/core/lib.rs", "tests/one.rs"];

    // 1. Random ./ prefix depths (0..=3) inside and outside brace groups must agree with validator
    // and match identical paths as normalized branches without ./ prefixes.
    for _ in 0..80 {
        let b1 = safe_branches[rng.gen_range(0..safe_branches.len())];
        let b2 = safe_branches[rng.gen_range(0..safe_branches.len())];
        let d_outer = "./".repeat(rng.gen_range(0..=2));
        let d_b1 = "./".repeat(rng.gen_range(0..=3));
        let d_b2 = "./".repeat(rng.gen_range(0..=3));
        let pad_l = if rng.gen_bool(0.5) { " " } else { "" };
        let pad_r = if rng.gen_bool(0.5) { " \t" } else { "" };
        let pat = format!("{pad_l}{d_outer}{{{d_b1}{b1}, {d_b2}{b2}}}{pad_r}");

        assert!(
            validate_applies_to_pattern(&pat).is_ok(),
            "valid brace pattern with ./ must validate: {pat:?}"
        );
        for p in target_paths {
            let expected = path_matches_pattern(p, b1) || path_matches_pattern(p, b2);
            assert_eq!(
                path_matches_pattern(p, &pat),
                expected,
                "path_matches_pattern({p:?}, {pat:?}) must equal union of {b1:?} and {b2:?}"
            );
        }
    }

    // Specific regression from FIND-0001:
    assert!(path_matches_pattern("src/a.rs", "{./src/a.rs,src/b.rs}"));
    assert!(path_matches_pattern("src/b.rs", "{src/a.rs,./src/b.rs}"));
    assert!(path_matches_pattern("a/file.rs", "{./a,./b}/file.rs"));

    // 2. Any smuggled unconfined or empty branch rejects BOTH validation AND the entire matcher!
    let bad_patterns = [
        "{src/a.rs,../secret.rs}",
        "{src/a.rs,./../secret.rs}",
        "{src/a.rs,a/../../secret.rs}",
        "{src/a.rs,/etc/passwd}",
        "{src/a.rs,./,/src/b.rs}",
        "{src/a.rs,~/secret}",
        "{src/a.rs,C:/secret.rs}",
        "{src/a.rs,}",
        "{,src/a.rs}",
        "{./,src/a.rs}",
    ];
    for bad in bad_patterns {
        assert!(
            validate_applies_to_pattern(bad).is_err(),
            "bad brace pattern must fail validation: {bad:?}"
        );
        for p in target_paths {
            assert!(
                !path_matches_pattern(p, bad),
                "bad brace pattern {bad:?} must reject whole match even for confined branch {p:?}"
            );
        }
    }
}

#[test]
fn migrate_from_gdd_trims_persisted_applies_to_property() {
    let mut rng = StdRng::seed_from_u64(0xB2A0_DEB7_0002);
    let clock = FixedClock(1_765_000_100);

    for trial in 0..25 {
        let tmp = TempDir::new().unwrap();
        let gdd_dir = tmp.path().join(".gdd");
        fs::create_dir_all(gdd_dir.join("areas")).unwrap();
        fs::create_dir_all(gdd_dir.join("outcomes")).unwrap();
        fs::create_dir_all(gdd_dir.join("behaviors")).unwrap();

        fs::write(
            gdd_dir.join("areas/AREA-1.json"),
            serde_json::to_vec_pretty(&json!({
                "schema_version": "1.0",
                "id": "AREA-1",
                "name": "Core",
                "description": "Core area",
                "status": "confirmed"
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            gdd_dir.join("outcomes/O-1.json"),
            serde_json::to_vec_pretty(&json!({
                "schema_version": "1.0",
                "id": "O-1",
                "area_id": "AREA-1",
                "statement": "Core outcome",
                "status": "confirmed"
            }))
            .unwrap(),
        )
        .unwrap();

        let base_globs = [
            "src/*.rs",
            "crates/ro-core/src/migrate.rs",
            "{./src/a.rs,src/b.rs}",
        ];
        let g = base_globs[trial % base_globs.len()];
        let left_ws: String = (0..rng.gen_range(1..=3))
            .map(|_| if rng.gen_bool(0.5) { ' ' } else { '\t' })
            .collect();
        let right_ws: String = (0..rng.gen_range(1..=3))
            .map(|_| if rng.gen_bool(0.5) { ' ' } else { '\n' })
            .collect();
        let raw_padded = format!("{left_ws}{g}{right_ws}");

        fs::write(
            gdd_dir.join("behaviors/B-MIG.json"),
            serde_json::to_vec_pretty(&json!({
                "schema_version": "1.0",
                "id": "B-MIG",
                "outcome_id": "O-1",
                "statement": "Migrated behavior",
                "status": "active",
                "applies_to": [raw_padded]
            }))
            .unwrap(),
        )
        .unwrap();

        let report = RoEngine::migrate_from_gdd(tmp.path(), None, &clock)
            .expect("migrate_from_gdd with padded valid applies_to");
        assert_eq!(report.behaviors_imported, 1);

        let engine = RoEngine::open(tmp.path(), &clock).expect("open migrated workspace");
        let rec = engine.store().read_behavior("B-MIG").unwrap();
        assert_eq!(
            rec.applies_to,
            vec![g.to_string()],
            "canonical persisted BehaviorRecord.applies_to must be trimmed"
        );
        let indexed = engine
            .store()
            .index()
            .query_behaviors(&BehaviorFilter::default())
            .unwrap();
        assert_eq!(indexed[0].applies_to, vec![g.to_string()]);
    }

    // Invalid padded glob still fails closed with MigrationSourceInvalid.
    let bad_tmp = TempDir::new().unwrap();
    let bad_gdd = bad_tmp.path().join(".gdd");
    fs::create_dir_all(bad_gdd.join("behaviors")).unwrap();
    fs::write(
        bad_gdd.join("behaviors/B-BAD.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": "1.0",
            "id": "B-BAD",
            "outcome_id": "O-1",
            "statement": "Bad migrated behavior",
            "status": "active",
            "applies_to": ["  {src/a.rs,../escape.rs}  "]
        }))
        .unwrap(),
    )
    .unwrap();
    let err = RoEngine::migrate_from_gdd(bad_tmp.path(), None, &clock)
        .expect_err("invalid padded applies_to must fail migration");
    assert!(
        matches!(err, CoreError::MigrationSourceInvalid { .. }),
        "expected MigrationSourceInvalid, got {err:?}"
    );
}

#[test]
fn diff_relative_true_close_check_standing_property() {
    for subdir in [" sub", "café/ sub"] {
        let tmp = TempDir::new().unwrap();
        let home = TempDir::new().unwrap();
        let repo_root = tmp.path();
        init_git_repo(repo_root);
        // Set diff.relative=true explicitly to exercise EVD-0012 note!
        run_git(repo_root, &["config", "diff.relative", "true"]);

        let ws = repo_root.join(subdir);
        fs::create_dir_all(ws.join("src")).unwrap();
        fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() {}\n").unwrap();
        fs::create_dir_all(ws.join("tests")).unwrap();
        fs::write(
            ws.join("tests/a_test.rs"),
            "// verifies: B-1\n#[test] fn t() {}\n",
        )
        .unwrap();
        fs::write(
            ws.join(".gitignore"),
            ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n",
        )
        .unwrap();

        {
            let clock: &'static dyn Clock = Box::leak(Box::new(FixedClock(1_765_000_200)));
            let engine = RoEngine::init(
                &ws,
                "diff-relative-test",
                None,
                RepoCapabilities::default(),
                clock,
            )
            .unwrap()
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
            engine.goal_create(create_goal_input("GOAL-1", "Goal 1")).unwrap();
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
        run_git(repo_root, &["commit", "-m", "initial commit"]);
        assert_no_tracked_sqlite_or_locks(repo_root);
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
                    Some(code_sha),
                    "cert pass",
                    "certifier",
                )
                .unwrap();
        }
        run_git(repo_root, &["add", "."]);
        run_git(repo_root, &["commit", "-m", "ro-only metadata commit"]);
        assert_no_tracked_sqlite_or_locks(repo_root);
        let ro_head = detect_git_head_sha(&ws).expect("ro-only head");

        let ok = RoEngine::close_check_readonly(&ws, "GOAL-1", false, Some(ro_head.clone()), Some(&ro_head))
            .expect("close_check_readonly");
        assert!(
            ok.passed,
            ".ro/-only commit under subdir {subdir:?} with diff.relative=true must pass: {ok:#?}"
        );

        // Non-.ro/ change must still fail closed even with diff.relative=false override.
        fs::write(ws.join("src/a.rs"), "// governs: B-1\npub fn a() { /* dirty */ }\n").unwrap();
        run_git(repo_root, &["add", "."]);
        run_git(repo_root, &["commit", "-m", "source edit"]);
        assert_no_tracked_sqlite_or_locks(repo_root);
        let bad_head = detect_git_head_sha(&ws).expect("edited head");
        let bad = RoEngine::close_check_readonly(&ws, "GOAL-1", false, Some(bad_head.clone()), Some(&bad_head))
            .expect("close_check_readonly edited");
        assert!(
            !bad.passed,
            "source edit under {subdir:?} with diff.relative=true must fail closed"
        );
    }
}

#[test]
fn gitignore_excludes_all_ro_locks_property() {
    let tmp = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let repo_root = tmp.path();
    init_git_repo(repo_root);

    fs::write(
        repo_root.join(".gitignore"),
        ".ro/ro-index.sqlite*\n.ro/*.lock\n.ro/**/*.lock\n",
    )
    .unwrap();
    {
        let clock: &'static dyn Clock = Box::leak(Box::new(FixedClock(1_765_000_300)));
        let engine = RoEngine::init(
            repo_root,
            "locks-test",
            None,
            RepoCapabilities::default(),
            clock,
        )
        .unwrap()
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
        engine.goal_create(create_goal_input("GOAL-1", "Lock test")).unwrap();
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

    run_git(repo_root, &["add", "-A"]);
    run_git(repo_root, &["commit", "-m", "commit all non-disposable .ro files"]);
    assert_no_tracked_sqlite_or_locks(repo_root);
}
