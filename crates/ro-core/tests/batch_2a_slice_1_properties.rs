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
use ro_core::engine::{CreateGoalInput, RoEngine};
use ro_core::traceability::validate_applies_to_pattern;
use ro_core::types::{
    BehaviorConflictKind, BehaviorConflictStatus, EvidenceVerdict, OutcomeRecord, RepoCapabilities,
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

        let behavior_pool = ["B-P1", "B-P2", "B-P3", "B-P4"];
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
                    assert!(res.is_err(), "adversarial amend {bad_choice} must fail");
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
    eng.test_record_run(
        "GOAL-CONFLICT",
        true,
        false,
        Some("sha".into()),
        "ok",
        "tester",
    )
    .expect("test_record_run");
    let (home, proof) = solo_approval();
    eng.certify_record_verified(
        "GOAL-CONFLICT",
        EvidenceVerdict::Pass,
        false,
        None,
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
