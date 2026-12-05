//! Deterministic offline property tests and bug regressions for Batch 2A Slice 1
//! (`ro behavior amend`, `relocate`, `acknowledge`, `report-conflict`, conflict close-gating,
//! and strict glob confinement).
// verifies: B-945b55cd, B-e329adf1

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::Clock;
use ro_core::engine::{criterion_constraint_evidence_issues, CreateGoalInput, RoEngine};
use ro_core::traceability::validate_applies_to_pattern;
use ro_core::types::{
    BehaviorConflictKind, BehaviorConflictStatus, EvidenceKind, EvidenceVerdict, OutcomeRecord,
    RepoCapabilities,
    WorkItemStatus,
};
use ro_store::atomic::atomic_write_json;
use ro_store::store::{BehaviorFilter, BehaviorRecord, BehaviorStatus, GoalStatus, RoStore};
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

fn init_git_repo_with_file(dir: &Path, rel_path: &str, content: &str) {
    let run_git = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("spawn git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run_git(&["init"]);
    run_git(&["config", "user.email", "tester@example.com"]);
    run_git(&["config", "user.name", "Slice1 Tester"]);
    let full = dir.join(rel_path);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).expect("mkdir parent");
    }
    fs::write(&full, content).expect("write initial file");
    run_git(&["add", "-A"]);
    run_git(&["commit", "-m", "initial commit"]);
}

fn snapshot_tree_files(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut map = BTreeMap::new();
    if !dir.is_dir() {
        return map;
    }
    let mut entries: Vec<_> = fs::read_dir(dir)
        .expect("read_dir")
        .filter_map(Result::ok)
        .map(|e| e.path())
        .collect();
    entries.sort();
    for p in entries {
        if p.is_file() {
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            let bytes = fs::read(&p).expect("read snapshot file");
            map.insert(name, bytes);
        }
    }
    map
}

fn solo_approval() -> (TempDir, ApprovalSubmission) {
    let home = TempDir::new().expect("home tempdir");
    (
        home,
        ApprovalSubmission::InteractiveTty {
            approver_id: "Rodney Willis".to_string(),
        },
    )
}

fn git_head_sha(dir: &Path) -> String {
    let out = Command::new("git")
        .args(["rev-parse", "--verify", "HEAD"])
        .current_dir(dir)
        .output()
        .expect("git rev-parse");
    String::from_utf8(out.stdout).expect("utf8 sha").trim().to_string()
}

/// Batch 2B Slice 1: close requires recorded evidence for every criterion.
fn record_criterion_evidence(eng: &RoEngine<'_>, goal_id: &str) {
    let gv = eng.goal_get(goal_id).expect("goal_get for evidence");
    for (subject, _) in criterion_constraint_evidence_issues(&gv.detail) {
        eng.evidence_record(
            goal_id,
            subject,
            EvidenceKind::Test,
            EvidenceVerdict::Pass,
            "criterion verified",
            "tester",
            None,
            false,
        )
        .expect("record criterion evidence");
    }
}

fn setup_workspace_with_outcomes(git_init: bool) -> (TempDir, AtomicClock, Vec<String>) {
    let tmp = TempDir::new().expect("tempdir");
    let clock = AtomicClock::new(1_796_220_000);
    if git_init {
        init_git_repo_with_file(tmp.path(), "src/alpha.rs", "// initial\n");
    } else {
        fs::create_dir_all(tmp.path().join("src")).expect("mkdir src");
        fs::write(tmp.path().join("src/alpha.rs"), "// initial\n").expect("write alpha");
    }
    fs::create_dir_all(tmp.path().join("src/sub")).expect("mkdir src/sub");
    fs::write(tmp.path().join("src/beta.rs"), "// beta\n").expect("write beta");
    fs::write(tmp.path().join("src/sub/gamma.ts"), "// gamma\n").expect("write gamma");

    let eng = RoEngine::init(
        tmp.path(),
        "slice1-prop",
        Some("repo-slice1-prop".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init engine")
    .with_tty_reader(&OK_TTY);
    let (home, proof) = solo_approval();
    eng.area_add("AREA-1", "Core", "core").expect("area_add");
    eng.area_confirm("AREA-1", "tester", home.path(), proof.clone())
        .expect("area_confirm");

    let confirmed = vec![
        "O-CONF-1".to_string(),
        "O-CONF-2".to_string(),
        "O-CONF-3".to_string(),
    ];
    for oid in &confirmed {
        eng.outcome_add(oid, format!("Confirmed {oid}"), Some("AREA-1".to_string()), vec![])
            .expect("outcome_add");
        eng.outcome_confirm(oid, "tester", home.path(), proof.clone())
            .expect("outcome_confirm");
    }
    eng.outcome_add(
        "O-PROP-1",
        "Unconfirmed outcome",
        Some("AREA-1".to_string()),
        vec![],
    )
    .expect("add proposed outcome");
    let mut retired_rec = eng
        .outcome_add(
            "O-RET-1",
            "Retired outcome",
            Some("AREA-1".to_string()),
            vec![],
        )
        .expect("add O-RET-1");
    retired_rec.status = ro_core::types::LifecycleStatus::Retired;
    atomic_write_json(
        &eng.store().ro_dir().join("outcomes/O-RET-1.json"),
        &retired_rec,
    )
    .expect("write retired outcome");
    let _: OutcomeRecord = retired_rec;

    (tmp, clock, confirmed)
}

fn expected_outcome_ids_from_disk(ro_dir: &Path, outcome_id: &str) -> BTreeSet<String> {
    let bdir = ro_dir.join("behaviors");
    let mut ids = BTreeSet::new();
    if !bdir.is_dir() {
        return ids;
    }
    for entry in fs::read_dir(&bdir).expect("read behaviors dir") {
        let p = entry.expect("entry").path();
        if p.extension().and_then(|s| s.to_str()) == Some("json") {
            let bytes = fs::read(&p).expect("read behavior json");
            let rec: BehaviorRecord = serde_json::from_slice(&bytes).expect("parse behavior");
            if rec.supports_outcome(outcome_id) {
                ids.insert(rec.behavior_id);
            }
        }
    }
    ids
}

#[test]
fn glob_confinement_counterexamples_and_property_test() {
    // Regression property for brace-smuggling & traversal counterexamples (Invariant I4):
    // Standing Rule 1 + Rule 2: both raw and brace-expanded paths must fail closed with
    // `path_outside_workspace` (or `invalid_argument` for syntax/empty).
    let escaping = [
        "../secret.rs",
        "src/../../secret.rs",
        "./../secret.rs",
        "/etc/passwd",
        "//unc/share/file.rs",
        "\\Windows\\System32\\cmd.exe",
        "~",
        "~/secret.rs",
        "C:\\src\\main.rs",
        "c:relative.rs",
        "D:/repo/lib.rs",
        "src/foo\0bar.rs",
        "{src/alpha.rs,../secret.rs}",
        "{src/alpha.rs,/etc/passwd}",
        "{C:foo,src/alpha.rs}",
        "{src/alpha.rs,~/hidden}",
        "a/{b,{c,..}}/file.rs",
        // FIND-0004 counterexamples: leading `./` prefixes and `~user` home expansions
        "./C:/Windows/win.ini",
        ".//etc/passwd",
        "./~/secret.rs",
        "././C:\\Users\\root\\secret.rs",
        "./{/etc/passwd,src/alpha.rs}",
        "./{C:/Windows/win.ini,src/alpha.rs}",
        "./{~/secret.rs,src/alpha.rs}",
        "~root/secret.rs",
        "./~root/secret.rs",
        "{src/alpha.rs,~root/secret.rs}",
    ];
    for bad in escaping {
        let err = validate_applies_to_pattern(bad).unwrap_err();
        assert_eq!(
            err.code_str(),
            "path_outside_workspace",
            "escaping glob {bad:?} must fail with path_outside_workspace, got {}",
            err.code_str()
        );
    }

    let invalid_syntax_or_empty = [
        "",
        "   ",
        "./",
        "{./,src/alpha.rs}",
        "{,src/alpha.rs}",
        "src/**/{unclosed",
        "src/**/[unclosed",
        "src/**/[]",
        "src/**/}",
    ];
    for bad in invalid_syntax_or_empty {
        let err = validate_applies_to_pattern(bad).unwrap_err();
        assert_eq!(
            err.code_str(),
            "invalid_argument",
            "malformed glob {bad:?} must fail with invalid_argument, got {}",
            err.code_str()
        );
    }

    let valid = [
        "docs/*..md",
        "src/*.rs",
        "src/**/*.{rs,ts}",
        "crates/ro-core/src/[a-z]*.rs",
        "src/sub/gamma.ts",
    ];
    for ok in valid {
        assert!(
            validate_applies_to_pattern(ok).is_ok(),
            "confined valid glob {ok:?} should be accepted"
        );
    }
}

#[test]
fn seeded_behavior_governance_state_and_index_parity() {
    for seed in [7u64, 42u64, 20261203u64] {
        let (tmp, clock, confirmed) = setup_workspace_with_outcomes(true);
        clock.advance_seconds(5);
        let eng = RoEngine::open(tmp.path(), &clock)
            .expect("open engine")
            .with_tty_reader(&OK_TTY);
        let head_sha = String::from_utf8(
            Command::new("git")
                .args(["rev-parse", "--verify", "HEAD"])
                .current_dir(tmp.path())
                .output()
                .expect("git rev-parse")
                .stdout,
        )
        .expect("utf8")
        .trim()
        .to_string();

        let mut rng = StdRng::seed_from_u64(seed);
        let mut model_status: BTreeMap<String, BehaviorStatus> = BTreeMap::new();
        let mut model_primary: BTreeMap<String, String> = BTreeMap::new();
        let mut known_conflicts: Vec<String> = Vec::new();
        let mut model_conflict_status: BTreeMap<String, BehaviorConflictStatus> = BTreeMap::new();

        // Seed a BehaviorStatus::Defect behavior alongside Active behaviors so randomized transitions exercise Defect.
        let mut defect_seed = eng
            .behavior_add(
                "B-DEF",
                &confirmed[0],
                "Seeded defect behavior",
                vec!["src/alpha.rs".to_string()],
            )
            .expect("add B-DEF");
        defect_seed.status = BehaviorStatus::Defect;
        atomic_write_json(
            &eng.store().ro_dir().join("behaviors/B-DEF.json"),
            &defect_seed,
        )
        .expect("persist B-DEF defect status");
        RoStore::open(tmp.path())
            .expect("reopen store")
            .rebuild_index()
            .expect("rebuild after defect seed");
        model_status.insert("B-DEF".to_string(), BehaviorStatus::Defect);
        model_primary.insert("B-DEF".to_string(), confirmed[0].clone());

        let behavior_pool = ["B-P1", "B-P2", "B-P3", "B-P4", "B-DEF"];
        let valid_globs = [
            "src/alpha.rs",
            "src/*.rs",
            "src/**/*.{rs,ts}",
            "src/sub/gamma.ts",
        ];

        for step in 0..80 {
            clock.advance_seconds(1);
            let op = rng.gen_range(0..12);
            let bid = behavior_pool[rng.gen_range(0..behavior_pool.len())];

            match op {
                0 | 1 => {
                    let primary = &confirmed[rng.gen_range(0..confirmed.len())];
                    let glob = valid_globs[rng.gen_range(0..valid_globs.len())];
                    let prev = snapshot_tree_files(&eng.store().ro_dir().join("behaviors"));
                    let res = eng.behavior_add(
                        bid,
                        primary,
                        format!("Rule {bid} step {step}"),
                        vec![glob.to_string()],
                    );
                    if model_status.contains_key(bid) {
                        assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition");
                        assert_eq!(
                            snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                            prev
                        );
                    } else {
                        let rec = res.expect("behavior_add");
                        assert_eq!(rec.status, BehaviorStatus::Active);
                        model_status.insert(bid.to_string(), BehaviorStatus::Active);
                        model_primary.insert(bid.to_string(), primary.clone());
                    }
                }
                2 | 3 => {
                    let prev_b = snapshot_tree_files(&eng.store().ro_dir().join("behaviors"));
                    let prev_c =
                        snapshot_tree_files(&eng.store().ro_dir().join("behavior-conflicts"));
                    let mut supports = if let Some(primary) = model_primary.get(bid) {
                        vec![primary.clone()]
                    } else {
                        vec![confirmed[0].clone()]
                    };
                    let extra = &confirmed[rng.gen_range(0..confirmed.len())];
                    if !supports.contains(extra) {
                        supports.push(extra.clone());
                    }
                    let cid = if !known_conflicts.is_empty() && rng.gen_bool(0.35) {
                        Some(known_conflicts[rng.gen_range(0..known_conflicts.len())].clone())
                    } else {
                        None
                    };
                    let res = eng.behavior_amend(
                        bid,
                        Some(format!("Amended {bid} at {step}")),
                        Some(supports.clone()),
                        Some(vec![valid_globs[rng.gen_range(0..valid_globs.len())].to_string()]),
                        cid.as_deref(),
                    );
                    match (model_status.get(bid), cid.as_deref()) {
                        (None, _) => {
                            assert_eq!(res.unwrap_err().code_str(), "not_found");
                            assert_eq!(
                                snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                                prev_b
                            );
                            assert_eq!(
                                snapshot_tree_files(
                                    &eng.store().ro_dir().join("behavior-conflicts")
                                ),
                                prev_c
                            );
                        }
                        (Some(BehaviorStatus::Retired), _) => {
                            assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition");
                            assert_eq!(
                                snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                                prev_b
                            );
                        }
                        (Some(_), Some(conf_id)) => {
                            let conf_rec: ro_core::types::BehaviorConflictRecord =
                                serde_json::from_slice(&prev_c[&format!("{conf_id}.json")])
                                    .expect("parse conf");
                            if conf_rec.behavior_id != bid && conf_rec.against_behavior_id != bid {
                                assert_eq!(res.unwrap_err().code_str(), "invalid_argument");
                                assert_eq!(
                                    snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                                    prev_b
                                );
                                assert_eq!(
                                    snapshot_tree_files(
                                        &eng.store().ro_dir().join("behavior-conflicts")
                                    ),
                                    prev_c
                                );
                            } else if model_conflict_status.get(conf_id)
                                != Some(&BehaviorConflictStatus::Active)
                            {
                                assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition");
                                assert_eq!(
                                    snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                                    prev_b
                                );
                            } else {
                                let rec = res.expect("amend resolving conflict");
                                assert_eq!(rec.supports, supports);
                                model_conflict_status
                                    .insert(conf_id.to_string(), BehaviorConflictStatus::Resolved);
                            }
                        }
                        (Some(_), None) => {
                            let rec = res.expect("amend without conflict");
                            assert_eq!(rec.supports, supports);
                        }
                    }
                }
                4 => {
                    let prev_b = snapshot_tree_files(&eng.store().ro_dir().join("behaviors"));
                    let prev_c =
                        snapshot_tree_files(&eng.store().ro_dir().join("behavior-conflicts"));
                    let bad_choice = rng.gen_range(0..6);
                    let res = match bad_choice {
                        0 => eng.behavior_amend(bid, Some("   ".to_string()), None, None, None),
                        1 => eng.behavior_amend(
                            bid,
                            None,
                            Some(vec!["O-PROP-1".to_string()]),
                            None,
                            None,
                        ),
                        2 => eng.behavior_amend(
                            bid,
                            None,
                            Some(vec!["O-RET-1".to_string()]),
                            None,
                            None,
                        ),
                        3 => eng.behavior_amend(
                            bid,
                            Some("Should rollback atomically".to_string()),
                            None,
                            None,
                            Some("CONF-9999"),
                        ),
                        4 => eng.behavior_amend(
                            bid,
                            Some("Should rollback on escape".to_string()),
                            None,
                            Some(vec!["{src/alpha.rs,../escape.rs}".to_string()]),
                            None,
                        ),
                        _ => {
                            let other = confirmed
                                .iter()
                                .find(|o| Some(*o) != model_primary.get(bid))
                                .unwrap();
                            eng.behavior_amend(bid, None, Some(vec![other.clone()]), None, None)
                        }
                    };
                    let expected_err = match bad_choice {
                        0 => "invalid_argument",
                        4 => "path_outside_workspace",
                        _ => match model_status.get(bid) {
                            None => "not_found",
                            Some(BehaviorStatus::Retired) => "invalid_state_transition",
                            Some(_) => "invalid_argument",
                        },
                    };
                    assert_eq!(
                        res.unwrap_err().code_str(),
                        expected_err,
                        "adversarial amend {bad_choice} on {bid:?} returned unexpected error code"
                    );
                    assert_eq!(
                        snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                        prev_b
                    );
                    assert_eq!(
                        snapshot_tree_files(&eng.store().ro_dir().join("behavior-conflicts")),
                        prev_c
                    );
                }
                5 | 6 => {
                    let prev_b = snapshot_tree_files(&eng.store().ro_dir().join("behaviors"));
                    let attempt_invalid = rng.gen_bool(0.4);
                    if attempt_invalid {
                        let pat = if rng.gen_bool(0.5) {
                            "src/does_not_exist_*.rs"
                        } else {
                            "{src/alpha.rs,../secret.rs}"
                        };
                        let err = eng
                            .behavior_relocate(bid, vec![pat.to_string()])
                            .unwrap_err();
                        if pat.contains("..") {
                            assert_eq!(err.code_str(), "path_outside_workspace");
                        } else {
                            let expected = match model_status.get(bid) {
                                None => "not_found",
                                Some(BehaviorStatus::Retired) => "invalid_state_transition",
                                Some(_) => "invalid_argument",
                            };
                            assert_eq!(err.code_str(), expected);
                        }
                        assert_eq!(
                            snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                            prev_b
                        );
                    } else {
                        let glob = valid_globs[rng.gen_range(0..valid_globs.len())];
                        let res = eng.behavior_relocate(bid, vec![glob.to_string()]);
                        match model_status.get(bid) {
                            None => assert_eq!(res.unwrap_err().code_str(), "not_found"),
                            Some(BehaviorStatus::Retired) => {
                                assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition")
                            }
                            Some(_) => {
                                let rec = res.expect("relocate");
                                assert_eq!(rec.applies_to, vec![glob.to_string()]);
                            }
                        }
                    }
                }
                7 => {
                    let prev_b = snapshot_tree_files(&eng.store().ro_dir().join("behaviors"));
                    if rng.gen_bool(0.25) {
                        assert_eq!(
                            eng.behavior_acknowledge(bid, "   ").unwrap_err().code_str(),
                            "invalid_argument"
                        );
                        assert_eq!(
                            snapshot_tree_files(&eng.store().ro_dir().join("behaviors")),
                            prev_b
                        );
                    } else {
                        let res = eng.behavior_acknowledge(bid, format!("verified step {step}"));
                        match model_status.get(bid) {
                            None => assert_eq!(res.unwrap_err().code_str(), "not_found"),
                            Some(BehaviorStatus::Retired) => {
                                assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition")
                            }
                            Some(_) => {
                                let rec = res.expect("acknowledge");
                                let ack = rec.last_acknowledged.expect("ack populated");
                                assert_eq!(ack.commit_sha, head_sha);
                            }
                        }
                    }
                }
                8 | 9 => {
                    let other = behavior_pool[rng.gen_range(0..behavior_pool.len())];
                    let kind = if rng.gen_bool(0.5) {
                        BehaviorConflictKind::Contradiction
                    } else {
                        BehaviorConflictKind::Duplicate
                    };
                    let prev_c =
                        snapshot_tree_files(&eng.store().ro_dir().join("behavior-conflicts"));
                    if rng.gen_bool(0.2) {
                        let err = eng
                            .behavior_report_conflict(bid, other, kind, "  ")
                            .unwrap_err();
                        assert_eq!(err.code_str(), "invalid_argument");
                        assert_eq!(
                            snapshot_tree_files(&eng.store().ro_dir().join("behavior-conflicts")),
                            prev_c
                        );
                    } else {
                        let res = eng.behavior_report_conflict(
                            bid,
                            other,
                            kind,
                            format!("conflict at step {step}"),
                        );
                        if bid == other {
                            assert_eq!(res.unwrap_err().code_str(), "invalid_argument");
                            assert_eq!(
                                snapshot_tree_files(
                                    &eng.store().ro_dir().join("behavior-conflicts")
                                ),
                                prev_c
                            );
                        } else if !model_status.contains_key(bid) || !model_status.contains_key(other)
                        {
                            assert_eq!(res.unwrap_err().code_str(), "not_found");
                            assert_eq!(
                                snapshot_tree_files(
                                    &eng.store().ro_dir().join("behavior-conflicts")
                                ),
                                prev_c
                            );
                        } else if model_status[bid] == BehaviorStatus::Retired
                            || model_status[other] == BehaviorStatus::Retired
                        {
                            assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition");
                            assert_eq!(
                                snapshot_tree_files(
                                    &eng.store().ro_dir().join("behavior-conflicts")
                                ),
                                prev_c
                            );
                        } else {
                            let conf = res.expect("report conflict");
                            assert_ne!(conf.behavior_id, conf.against_behavior_id);
                            known_conflicts.push(conf.id.clone());
                            model_conflict_status.insert(conf.id, BehaviorConflictStatus::Active);
                        }
                    }
                }
                _ => {
                    let res = eng.behavior_retire(bid);
                    match model_status.get(bid) {
                        None => assert_eq!(res.unwrap_err().code_str(), "not_found"),
                        Some(BehaviorStatus::Retired) => {
                            assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition")
                        }
                        Some(_) => {
                            let rec = res.expect("retire");
                            assert_eq!(rec.status, BehaviorStatus::Retired);
                            model_status.insert(bid.to_string(), BehaviorStatus::Retired);
                            for conf in eng.behavior_conflict_list(None).expect("list conflicts") {
                                if conf.behavior_id == bid || conf.against_behavior_id == bid {
                                    assert_eq!(conf.status, BehaviorConflictStatus::Resolved);
                                    model_conflict_status
                                        .insert(conf.id, BehaviorConflictStatus::Resolved);
                                }
                            }
                        }
                    }
                }
            }

            // Invariant I6: No persisted conflict ever links self or remains Active with Retired endpoint
            for conf in eng.behavior_conflict_list(None).expect("list conflicts") {
                assert_ne!(conf.behavior_id, conf.against_behavior_id);
                if conf.status == BehaviorConflictStatus::Active {
                    assert_ne!(
                        model_status.get(&conf.behavior_id),
                        Some(&BehaviorStatus::Retired)
                    );
                    assert_ne!(
                        model_status.get(&conf.against_behavior_id),
                        Some(&BehaviorStatus::Retired)
                    );
                }
            }

            // Invariant I3 + I4: All persisted behaviors keep primary outcome, confirmed outcomes, confined globs
            for b in eng.behavior_list(None, None, None).expect("list all") {
                assert!(b.supports_outcome(&b.outcome_id));
                for oid in b.supported_outcome_ids() {
                    assert!(confirmed.iter().any(|c| c == oid));
                }
                for pat in &b.applies_to {
                    validate_applies_to_pattern(pat).expect("persisted glob confined");
                }
            }
        }

        // Invariant I2: Delete disposable SQLite index files, reopen store, assert exact outcome query parity
        drop(eng);
        let ro_dir = tmp.path().join(".ro");
        for suffix in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
            let p = ro_dir.join(suffix);
            if p.exists() {
                fs::remove_file(&p).expect("delete index file");
            }
        }
        let reopened = RoEngine::open(tmp.path(), &clock).expect("reopen after index delete");
        for oid in &confirmed {
            let via_index: BTreeSet<String> = reopened
                .behavior_list(None, Some(oid), None)
                .expect("behavior_list --outcome")
                .into_iter()
                .map(|b| b.behavior_id)
                .collect();
            let via_disk = expected_outcome_ids_from_disk(&ro_dir, oid);
            assert_eq!(
                via_index, via_disk,
                "seed {seed}: rebuilt index disagrees with disk for outcome {oid}"
            );
        }
        let via_store_index: BTreeSet<String> = RoStore::open(tmp.path())
            .expect("open store")
            .index()
            .query_behaviors(&BehaviorFilter::default())
            .expect("query_behaviors")
            .into_iter()
            .map(|b| b.behavior_id)
            .collect();
        assert_eq!(
            via_store_index,
            model_status.keys().cloned().collect::<BTreeSet<_>>()
        );
    }
}

#[test]
fn behavior_acknowledge_and_relocate_reject_non_git_and_symlink_targets() {
    // Invariant I9 + I10
    let (tmp, clock, confirmed) = setup_workspace_with_outcomes(false);
    let eng = RoEngine::open(tmp.path(), &clock)
        .expect("open")
        .with_tty_reader(&OK_TTY);
    eng.behavior_add(
        "B-NONGIT",
        &confirmed[0],
        "Non git behavior",
        vec!["src/alpha.rs".into()],
    )
    .expect("add B-NONGIT");
    let err = eng
        .behavior_acknowledge("B-NONGIT", "still holds")
        .unwrap_err();
    assert_eq!(err.code_str(), "invalid_state_transition");

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            tmp.path().join("src/alpha.rs"),
            tmp.path().join("src/link_only.rs"),
        )
        .expect("create symlink");
        let err = eng
            .behavior_relocate("B-NONGIT", vec!["src/link_only.rs".to_string()])
            .unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");
    }
}

#[test]
fn zero_conflict_acceptance_digest_invariance_and_conflict_close_gating() {
    // Invariant I7 + I8
    let (tmp, clock, confirmed) = setup_workspace_with_outcomes(true);
    fs::write(
        tmp.path().join("src/alpha.rs"),
        "// governs: B-C1\npub fn alpha() {}\n",
    )
    .expect("write anchored alpha");
    fs::write(
        tmp.path().join("src/beta.rs"),
        "// verifies: B-C1, B-C2\n// governs: B-C2\npub fn beta() {}\n",
    )
    .expect("write anchored beta");
    Command::new("git")
        .args(["add", "-A"])
        .current_dir(tmp.path())
        .output()
        .expect("git add");
    Command::new("git")
        .args(["commit", "-m", "anchor"])
        .current_dir(tmp.path())
        .output()
        .expect("git commit");

    let eng = RoEngine::open(tmp.path(), &clock)
        .expect("open")
        .with_tty_reader(&OK_TTY);
    eng.behavior_add("B-C1", &confirmed[0], "First rule", vec!["src/alpha.rs".into()])
        .expect("add B-C1");
    eng.behavior_add("B-C2", &confirmed[1], "Second rule", vec!["src/beta.rs".into()])
        .expect("add B-C2");
    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-CONFLICT".to_string(),
        title: "Conflict test goal".to_string(),
        outcome_id: confirmed[0].clone(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "tester".to_string(),
            reconciliation_ref: None,
            break_glass_reason: Some("Slice 1 conflict close-gating verification".to_string()),
        },
        handoff: None,
        criteria: vec!["Clean close".to_string()],
        constraints: vec![],
        actor: "tester".to_string(),
    })
    .expect("goal_create");
    let work = eng
        .work_add(
            "GOAL-CONFLICT",
            "Anchor work",
            "code",
            "implement",
            vec!["src/alpha.rs".into(), "src/beta.rs".into()],
            "tester",
        )
        .expect("work_add");
    eng.work_start("GOAL-CONFLICT", &work.id, "tester")
        .expect("work_start");
    eng.work_done(
        "GOAL-CONFLICT",
        &work.id,
        vec!["src/alpha.rs".into(), "src/beta.rs".into()],
        "completed",
        "tester",
    )
    .expect("work_done");
    clock.advance_seconds(2);
    record_criterion_evidence(&eng, "GOAL-CONFLICT");
    let head = git_head_sha(tmp.path());
    eng.test_record_run(
        "GOAL-CONFLICT",
        true,
        false,
        Some(head.clone()),
        "ok",
        "tester",
    )
    .expect("test_record_run");
    let (home, proof) = solo_approval();
    eng.certify_record_verified(
        "GOAL-CONFLICT",
        EvidenceVerdict::Pass,
        false,
        Some(head),
        "clean",
        "certifier",
        home.path(),
        proof,
    )
    .expect("certify_record_verified");

    // Capture baseline BeforeYouAcceptReport BEFORE any conflict exists
    let baseline = eng
        .before_you_accept("GOAL-CONFLICT")
        .expect("baseline report");
    assert!(baseline.active_behavior_conflicts.is_empty());
    assert!(!baseline.markdown.contains("## Active Behavior Conflicts"));
    let clean_audit = eng.audit("GOAL-CONFLICT").expect("clean audit");
    assert!(clean_audit.ok, "unexpected clean audit issues: {:?}", clean_audit.issues);

    // Report conflict between B-C1 and B-C2
    let conf = eng
        .behavior_report_conflict(
            "B-C1",
            "B-C2",
            BehaviorConflictKind::Contradiction,
            "Contradictory behavior",
        )
        .expect("report conflict");
    let during = eng
        .before_you_accept("GOAL-CONFLICT")
        .expect("during report");
    assert_eq!(during.active_behavior_conflicts.len(), 1);
    assert!(during.markdown.contains("## Active Behavior Conflicts"));
    assert!(during.markdown.contains(&conf.id));
    assert!(!eng.audit("GOAL-CONFLICT").expect("conflict audit").ok);
    assert_eq!(
        eng.goal_close("GOAL-CONFLICT", "tester")
            .unwrap_err()
            .code_str(),
        "close_gate_refused"
    );

    // Resolve via behavior_amend --resolves-conflict
    eng.behavior_amend("B-C2", None, None, None, Some(&conf.id))
        .expect("resolve via amend");
    let after = eng
        .before_you_accept("GOAL-CONFLICT")
        .expect("after report");
    assert_eq!(after.digest, baseline.digest);
    assert_eq!(after.markdown, baseline.markdown);
    assert!(eng.audit("GOAL-CONFLICT").expect("resolved audit").ok);

    // Verify work item reached Done before closing goal cleanly
    let gv = eng.goal_get("GOAL-CONFLICT").expect("goal_get");
    assert_eq!(gv.detail.work_items[0].status, WorkItemStatus::Done);
    let closed = eng.goal_close("GOAL-CONFLICT", "tester").expect("goal_close");
    assert_eq!(closed.goal.status, GoalStatus::Satisfied);
}

#[test]
fn defect_behavior_accepts_amend_relocate_acknowledge_and_report_conflict() {
    // verifies: B-945b55cd (FIND-0001: BehaviorStatus::Defect full governance parity)
    let (tmp, clock, confirmed) = setup_workspace_with_outcomes(true);
    let eng = RoEngine::open(tmp.path(), &clock)
        .expect("open")
        .with_tty_reader(&OK_TTY);
    let head_sha = String::from_utf8(
        Command::new("git")
            .args(["rev-parse", "--verify", "HEAD"])
            .current_dir(tmp.path())
            .output()
            .expect("git rev-parse")
            .stdout,
    )
    .expect("utf8")
    .trim()
    .to_string();

    eng.behavior_add(
        "B-ACT-1",
        &confirmed[0],
        "Active peer behavior",
        vec!["src/alpha.rs".into()],
    )
    .expect("add B-ACT-1");

    let mut def1 = eng
        .behavior_add(
            "B-DEFECT-1",
            &confirmed[0],
            "Defect primary behavior",
            vec!["src/alpha.rs".into()],
        )
        .expect("add B-DEFECT-1");
    def1.status = BehaviorStatus::Defect;
    atomic_write_json(&eng.store().ro_dir().join("behaviors/B-DEFECT-1.json"), &def1)
        .expect("persist B-DEFECT-1 as defect");

    let mut def2 = eng
        .behavior_add(
            "B-DEFECT-2",
            &confirmed[1],
            "Defect peer behavior",
            vec!["src/beta.rs".into()],
        )
        .expect("add B-DEFECT-2");
    def2.status = BehaviorStatus::Defect;
    atomic_write_json(&eng.store().ro_dir().join("behaviors/B-DEFECT-2.json"), &def2)
        .expect("persist B-DEFECT-2 as defect");

    // 1. amend succeeds on Defect while preserving BehaviorStatus::Defect & index parity
    clock.advance_seconds(1);
    let amended = eng
        .behavior_amend(
            "B-DEFECT-1",
            Some("Updated defect behavior statement".into()),
            Some(vec![confirmed[0].clone(), confirmed[1].clone()]),
            Some(vec!["src/beta.rs".into()]),
            None,
        )
        .expect("amend Defect behavior");
    assert_eq!(amended.status, BehaviorStatus::Defect);
    assert_eq!(amended.supports, vec![confirmed[0].clone(), confirmed[1].clone()]);
    drop(eng);
    let ro_dir = tmp.path().join(".ro");
    for s in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
        let p = ro_dir.join(s);
        if p.exists() {
            fs::remove_file(&p).expect("remove sqlite");
        }
    }
    let eng = RoEngine::open(tmp.path(), &clock)
        .expect("reopen rebuilt index")
        .with_tty_reader(&OK_TTY);
    let list_o2: BTreeSet<String> = eng
        .behavior_list(None, Some(&confirmed[1]), Some(BehaviorStatus::Defect))
        .expect("behavior_list --outcome --status defect")
        .into_iter()
        .map(|b| b.behavior_id)
        .collect();
    assert!(list_o2.contains("B-DEFECT-1"));
    assert!(list_o2.contains("B-DEFECT-2"));

    // 2. relocate succeeds on Defect for valid regular files and fails atomically on zero-match / escape
    clock.advance_seconds(1);
    let reloc = eng
        .behavior_relocate(
            "B-DEFECT-1",
            vec!["src/alpha.rs".into(), "src/sub/gamma.ts".into()],
        )
        .expect("relocate Defect behavior");
    assert_eq!(reloc.status, BehaviorStatus::Defect);
    assert_eq!(
        reloc.applies_to,
        vec!["src/alpha.rs".to_string(), "src/sub/gamma.ts".to_string()]
    );
    let prev = snapshot_tree_files(&ro_dir.join("behaviors"));
    assert_eq!(
        eng.behavior_relocate("B-DEFECT-1", vec!["src/missing_*.rs".into()])
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.behavior_relocate("B-DEFECT-1", vec!["{src/alpha.rs,../escape.rs}".into()])
            .unwrap_err()
            .code_str(),
        "path_outside_workspace"
    );
    assert_eq!(snapshot_tree_files(&ro_dir.join("behaviors")), prev);

    // 3. acknowledge succeeds on Defect and records HEAD SHA; empty why fails invalid_argument
    clock.advance_seconds(1);
    assert_eq!(
        eng.behavior_acknowledge("B-DEFECT-1", "   ")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    let acked = eng
        .behavior_acknowledge("B-DEFECT-1", "Defect confirmed against current HEAD")
        .expect("acknowledge Defect behavior");
    assert_eq!(acked.status, BehaviorStatus::Defect);
    assert_eq!(acked.last_acknowledged.expect("ack").commit_sha, head_sha);

    // 4. report-conflict succeeds with Defect as primary AND against, and amend clears it
    clock.advance_seconds(1);
    let conf1 = eng
        .behavior_report_conflict(
            "B-DEFECT-1",
            "B-ACT-1",
            BehaviorConflictKind::Contradiction,
            "Defect primary vs active",
        )
        .expect("report conflict with defect primary");
    let conf2 = eng
        .behavior_report_conflict(
            "B-ACT-1",
            "B-DEFECT-2",
            BehaviorConflictKind::Duplicate,
            "Active vs defect against",
        )
        .expect("report conflict with defect against");
    assert_eq!(
        eng.behavior_conflict_list(Some(BehaviorConflictStatus::Active))
            .expect("list active")
            .len(),
        2
    );
    eng.behavior_amend("B-DEFECT-1", None, None, None, Some(&conf1.id))
        .expect("resolve conf1 from Defect");
    eng.behavior_amend("B-DEFECT-2", None, None, None, Some(&conf2.id))
        .expect("resolve conf2 from Defect");
    assert!(eng
        .behavior_conflict_list(Some(BehaviorConflictStatus::Active))
        .expect("list active empty")
        .is_empty());
}

#[test]
fn conflict_close_gating_isolates_all_overlap_modes_non_interference_and_retire_unblock() {
    // verifies: B-945b55cd, B-e329adf1 (FIND-0002: isolated path / secondary_outcomes / against / unrelated / retire unblock)
    let (tmp, clock, confirmed) = setup_workspace_with_outcomes(true);
    fs::write(
        tmp.path().join("src/alpha.rs"),
        "// governs: B-MAIN, B-PATH-1\n// verifies: B-MAIN, B-PATH-1\npub fn alpha() {}\n",
    )
    .expect("write anchored alpha");
    Command::new("git")
        .args(["add", "-A"])
        .current_dir(tmp.path())
        .output()
        .expect("git add");
    Command::new("git")
        .args(["commit", "-m", "anchor"])
        .current_dir(tmp.path())
        .output()
        .expect("git commit");

    let eng = RoEngine::open(tmp.path(), &clock)
        .expect("open")
        .with_tty_reader(&OK_TTY);
    eng.behavior_add("B-MAIN", &confirmed[0], "Primary behavior", vec!["src/alpha.rs".into()])
        .expect("add B-MAIN");
    // Unrelated peers sharing neither goal outcomes (O-CONF-1, O-CONF-2) nor changed_paths (src/alpha.rs)
    eng.behavior_add("B-U1", &confirmed[2], "Unrelated 1", vec!["src/sub/gamma.ts".into()])
        .expect("add B-U1");
    eng.behavior_add("B-U2", &confirmed[2], "Unrelated 2", vec!["src/sub/gamma.ts".into()])
        .expect("add B-U2");
    // Isolated applies_to overlap ONLY (outcome O-CONF-3, path src/alpha.rs)
    eng.behavior_add("B-PATH-1", &confirmed[2], "Path-only overlap", vec!["src/alpha.rs".into()])
        .expect("add B-PATH-1");
    // Isolated secondary_outcomes overlap ONLY (outcome O-CONF-2, path src/sub/gamma.ts)
    eng.behavior_add("B-SEC-1", &confirmed[1], "Secondary outcome overlap", vec!["src/sub/gamma.ts".into()])
        .expect("add B-SEC-1");

    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-ISO".to_string(),
        title: "Isolated conflict modes".to_string(),
        outcome_id: confirmed[0].clone(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "tester".to_string(),
            reconciliation_ref: None,
            break_glass_reason: Some("FIN-0002 isolated conflict modes".to_string()),
        },
        handoff: None,
        criteria: vec!["Isolated conflict modes verified".to_string()],
        constraints: vec![],
        actor: "tester".to_string(),
    })
    .expect("goal_create");
    // Attach confirmed[1] (O-CONF-2) as secondary outcome on canonical detail
    let mut detail = eng.goal_get("GOAL-ISO").expect("read goal view").detail;
    detail.secondary_outcomes = vec![confirmed[1].clone()];
    atomic_write_json(
        &eng.store().ro_dir().join("goals/GOAL-ISO/detail.json"),
        &detail,
    )
    .expect("write secondary_outcomes");

    let work = eng
        .work_add("GOAL-ISO", "Alpha work", "code", "implement", vec!["src/alpha.rs".into()], "tester")
        .expect("work_add");
    eng.work_start("GOAL-ISO", &work.id, "tester").expect("work_start");
    eng.work_done("GOAL-ISO", &work.id, vec!["src/alpha.rs".into()], "done", "tester")
        .expect("work_done");
    clock.advance_seconds(2);
    record_criterion_evidence(&eng, "GOAL-ISO");
    let head = git_head_sha(tmp.path());
    eng.test_record_run("GOAL-ISO", true, false, Some(head.clone()), "ok", "tester")
        .expect("test_record_run");
    let (home, proof) = solo_approval();
    eng.certify_record_verified(
        "GOAL-ISO",
        EvidenceVerdict::Pass,
        false,
        Some(head),
        "clean",
        "certifier",
        home.path(),
        proof,
    )
    .expect("certify_record_verified");

    let baseline = eng.before_you_accept("GOAL-ISO").expect("baseline");
    assert!(eng.audit("GOAL-ISO").expect("baseline audit").ok);

    // Case A: Unrelated active conflict B-U1 <-> B-U2 must NOT block or alter digest
    let conf_unrelated = eng
        .behavior_report_conflict("B-U1", "B-U2", BehaviorConflictKind::Duplicate, "Unrelated pair")
        .expect("report unrelated");
    assert!(eng.audit("GOAL-ISO").expect("audit unrelated ok").ok);
    let during_unrelated = eng.before_you_accept("GOAL-ISO").expect("report unrelated");
    assert!(during_unrelated.active_behavior_conflicts.is_empty());
    assert_eq!(during_unrelated.digest, baseline.digest);
    assert_eq!(during_unrelated.markdown, baseline.markdown);
    eng.behavior_amend("B-U2", None, None, None, Some(&conf_unrelated.id))
        .expect("clear unrelated conflict");

    // Case B: Isolated applies_to path overlap ONLY (B-PATH-1 uses O-CONF-3 != goal outcomes, matches src/alpha.rs)
    let conf_path = eng
        .behavior_report_conflict("B-PATH-1", "B-U2", BehaviorConflictKind::Contradiction, "Path overlap")
        .expect("report path conflict");
    assert!(!eng.audit("GOAL-ISO").expect("audit blocked by path").ok);
    assert_eq!(
        eng.before_you_accept("GOAL-ISO")
            .expect("report path conflict")
            .active_behavior_conflicts
            .len(),
        1
    );
    assert_eq!(
        eng.goal_close("GOAL-ISO", "tester").unwrap_err().code_str(),
        "close_gate_refused"
    );
    eng.behavior_amend("B-PATH-1", None, None, None, Some(&conf_path.id))
        .expect("clear path conflict");
    assert!(eng.audit("GOAL-ISO").expect("audit unblocked after path").ok);

    // Case C: Isolated secondary_outcomes overlap ONLY (B-SEC-1 uses O-CONF-2, path src/sub/gamma.ts != src/alpha.rs)
    let conf_sec = eng
        .behavior_report_conflict("B-SEC-1", "B-U2", BehaviorConflictKind::Duplicate, "Secondary outcome overlap")
        .expect("report secondary outcome conflict");
    assert!(!eng.audit("GOAL-ISO").expect("audit blocked by secondary outcome").ok);
    assert_eq!(
        eng.before_you_accept("GOAL-ISO")
            .expect("report secondary")
            .active_behavior_conflicts
            .len(),
        1
    );
    assert_eq!(
        eng.goal_close("GOAL-ISO", "tester").unwrap_err().code_str(),
        "close_gate_refused"
    );
    eng.behavior_amend("B-SEC-1", None, None, None, Some(&conf_sec.id))
        .expect("clear secondary conflict");
    assert!(eng.audit("GOAL-ISO").expect("audit unblocked after secondary").ok);

    // Case D + Case E: Isolated `against`-endpoint overlap (unrelated B-U1 primary vs B-MAIN against) + retire unblock
    let conf_against = eng
        .behavior_report_conflict("B-U1", "B-MAIN", BehaviorConflictKind::Contradiction, "Against endpoint overlap")
        .expect("report against conflict");
    assert!(!eng.audit("GOAL-ISO").expect("audit blocked by against").ok);
    assert_eq!(
        eng.before_you_accept("GOAL-ISO")
            .expect("report against")
            .active_behavior_conflicts
            .len(),
        1
    );
    assert_eq!(
        eng.goal_close("GOAL-ISO", "tester").unwrap_err().code_str(),
        "close_gate_refused"
    );
    // Retiring primary endpoint B-U1 clears conf_against and restores baseline digest + clean close!
    let retired = eng.behavior_retire("B-U1").expect("retire B-U1");
    assert_eq!(retired.status, BehaviorStatus::Retired);
    assert!(eng
        .behavior_conflict_list(Some(BehaviorConflictStatus::Active))
        .expect("no active conflicts")
        .is_empty());
    let resolved_rec = eng
        .behavior_conflict_list(Some(BehaviorConflictStatus::Resolved))
        .expect("list resolved")
        .into_iter()
        .find(|c| c.id == conf_against.id)
        .expect("conf_against present as Resolved");
    assert_eq!(resolved_rec.status, BehaviorConflictStatus::Resolved);
    let after_retire = eng.before_you_accept("GOAL-ISO").expect("after retire");
    assert_eq!(after_retire.digest, baseline.digest);
    assert_eq!(after_retire.markdown, baseline.markdown);
    assert!(eng.audit("GOAL-ISO").expect("audit ok after retire").ok);
    let closed = eng.goal_close("GOAL-ISO", "tester").expect("close goal after retire");
    assert_eq!(closed.goal.status, GoalStatus::Satisfied);
}

#[test]
fn amend_and_relocate_atomicity_and_exact_error_codes_property() {
    // verifies: B-945b55cd (FIND-0003: exact error codes & byte-identical rollback on every invalid input form)
    let (tmp, clock, confirmed) = setup_workspace_with_outcomes(true);
    let eng = RoEngine::open(tmp.path(), &clock)
        .expect("open")
        .with_tty_reader(&OK_TTY);
    eng.behavior_add("B-ERR-1", &confirmed[0], "Initial rule", vec!["src/alpha.rs".into()])
        .expect("add B-ERR-1");
    eng.behavior_add("B-ERR-2", &confirmed[1], "Second rule", vec!["src/beta.rs".into()])
        .expect("add B-ERR-2");
    let foreign_conf = eng
        .behavior_report_conflict("B-ERR-2", &"B-ERR-2".replace('2', "2"), BehaviorConflictKind::Duplicate, "dummy");
    assert_eq!(foreign_conf.unwrap_err().code_str(), "invalid_argument");

    let ro_dir = tmp.path().join(".ro");
    let before_b = snapshot_tree_files(&ro_dir.join("behaviors"));
    let before_c = snapshot_tree_files(&ro_dir.join("behavior-conflicts"));

    let cases: Vec<(&str, ro_core::error::CoreError)> = vec![
        (
            "amend empty statement",
            eng.behavior_amend("B-ERR-1", Some("   \t\n".into()), None, None, None)
                .unwrap_err(),
        ),
        (
            "amend no mutation options",
            eng.behavior_amend("B-ERR-1", None, None, None, None).unwrap_err(),
        ),
        (
            "amend empty supports",
            eng.behavior_amend("B-ERR-1", None, Some(vec![]), None, None)
                .unwrap_err(),
        ),
        (
            "amend missing outcome in supports",
            eng.behavior_amend(
                "B-ERR-1",
                Some("Rollback valid statement".into()),
                Some(vec![confirmed[0].clone(), "O-DOES-NOT-EXIST".into()]),
                None,
                None,
            )
            .unwrap_err(),
        ),
        (
            "amend duplicate outcome in supports",
            eng.behavior_amend(
                "B-ERR-1",
                None,
                Some(vec![confirmed[0].clone(), confirmed[0].clone()]),
                None,
                None,
            )
            .unwrap_err(),
        ),
        (
            "amend unconfirmed outcome",
            eng.behavior_amend(
                "B-ERR-1",
                None,
                Some(vec![confirmed[0].clone(), "O-PROP-1".into()]),
                None,
                None,
            )
            .unwrap_err(),
        ),
        (
            "amend retired outcome",
            eng.behavior_amend(
                "B-ERR-1",
                None,
                Some(vec![confirmed[0].clone(), "O-RET-1".into()]),
                None,
                None,
            )
            .unwrap_err(),
        ),
        (
            "amend dropped primary outcome",
            eng.behavior_amend("B-ERR-1", None, Some(vec![confirmed[1].clone()]), None, None)
                .unwrap_err(),
        ),
        (
            "amend unknown conflict ID alongside valid statement",
            eng.behavior_amend(
                "B-ERR-1",
                Some("Rollback valid statement".into()),
                None,
                None,
                Some("CONF-4040"),
            )
            .unwrap_err(),
        ),
        (
            "relocate empty to",
            eng.behavior_relocate("B-ERR-1", vec![]).unwrap_err(),
        ),
        (
            "relocate multi-glob partial zero-match",
            eng.behavior_relocate("B-ERR-1", vec!["src/alpha.rs".into(), "src/nonexistent_*.rs".into()])
                .unwrap_err(),
        ),
    ];
    for (label, err) in cases {
        assert_eq!(
            err.code_str(),
            "invalid_argument",
            "{label} expected invalid_argument, got {}",
            err.code_str()
        );
        assert_eq!(snapshot_tree_files(&ro_dir.join("behaviors")), before_b);
        assert_eq!(snapshot_tree_files(&ro_dir.join("behavior-conflicts")), before_c);
    }

    // Multi-glob partial escape must fail closed with path_outside_workspace and zero mutation
    let err = eng
        .behavior_relocate("B-ERR-1", vec!["src/alpha.rs".into(), "../outside.rs".into()])
        .unwrap_err();
    assert_eq!(err.code_str(), "path_outside_workspace");
    assert_eq!(snapshot_tree_files(&ro_dir.join("behaviors")), before_b);

    // Valid multi-glob relocate succeeds cleanly and updates all globs
    let reloc = eng
        .behavior_relocate("B-ERR-1", vec!["src/alpha.rs".into(), "src/sub/gamma.ts".into()])
        .expect("multi-glob valid relocate");
    assert_eq!(
        reloc.applies_to,
        vec!["src/alpha.rs".to_string(), "src/sub/gamma.ts".to_string()]
    );
}

#[test]
fn find0004_seeded_dot_slash_and_tilde_user_glob_escape_property() {
    // verifies: B-945b55cd (Standing Rule 1: FIND-0004 bug converted into deterministic offline property test)
    let (tmp, clock, confirmed) = setup_workspace_with_outcomes(true);
    let eng = RoEngine::open(tmp.path(), &clock)
        .expect("open")
        .with_tty_reader(&OK_TTY);
    eng.behavior_add("B-F4", &confirmed[0], "Baseline rule", vec!["src/alpha.rs".into()])
        .expect("add B-F4");
    let ro_dir = tmp.path().join(".ro");
    let before = snapshot_tree_files(&ro_dir.join("behaviors"));

    let dot_prefixes = ["", "./", ".\\", "././", "./.\\"];
    let escape_payloads = [
        "/etc/passwd",
        "//unc/share/x.rs",
        "\\Windows\\win.ini",
        "C:/Windows/win.ini",
        "D:\\secret\\mod.rs",
        "~/secret.rs",
        "~root/secret.rs",
        "~alice/cfg.toml",
        "../secret.rs",
    ];
    let mut rng = StdRng::seed_from_u64(4004);
    for _ in 0..80 {
        let p = dot_prefixes[rng.gen_range(0..dot_prefixes.len())];
        let e = escape_payloads[rng.gen_range(0..escape_payloads.len())];
        let pat = if rng.gen_bool(0.5) {
            format!("{p}{e}")
        } else {
            format!("{p}{{{e},src/alpha.rs}}")
        };

        let err_add = eng
            .behavior_add("B-F4-BAD", &confirmed[0], "Bad add", vec![pat.clone()])
            .unwrap_err();
        assert_eq!(err_add.code_str(), "path_outside_workspace", "behavior_add {pat:?}");

        let err_amend = eng
            .behavior_amend("B-F4", None, None, Some(vec![pat.clone()]), None)
            .unwrap_err();
        assert_eq!(err_amend.code_str(), "path_outside_workspace", "behavior_amend {pat:?}");

        let err_reloc = eng
            .behavior_relocate("B-F4", vec![pat.clone()])
            .unwrap_err();
        assert_eq!(err_reloc.code_str(), "path_outside_workspace", "behavior_relocate {pat:?}");

        assert_eq!(snapshot_tree_files(&ro_dir.join("behaviors")), before);
    }
}


