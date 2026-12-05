// verifies: B-f8c74d39, B-7e012129, B-e329adf1, B-1c3cce70, B-0bf8e637, B-29645faa

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::digest::compute_action_digest;
use ro_authority::keystore::{
    sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
};
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::{ApprovalSubmission, AuthorityVerifier};
use ro_core::clock::Clock;
use ro_core::engine::{CreateGoalInput, RoEngine};
use ro_core::types::{
    EvidenceKind, EvidenceVerdict, FindingSeverity, FindingStatus, RepoCapabilities,
    WorkItemStatus, DEFAULT_WORK_RETRY_LIMIT,
};
use ro_store::store::{BehaviorStatus, GoalStatus};
use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use suite_contracts::CONTRACT_SCHEMA_VERSION;
use tempfile::TempDir;

struct TestClock(u64);

impl Clock for TestClock {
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

fn snapshot_ro_files(ro_dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![ro_dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.is_file() {
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name.ends_with(".lock")
                    || name.ends_with(".sqlite-wal")
                    || name.ends_with(".sqlite-shm")
                {
                    continue;
                }
                if name.ends_with(".json") || name.ends_with(".jsonl") {
                    let rel = p
                        .strip_prefix(ro_dir)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    out.insert(rel, fs::read(&p).unwrap());
                }
            }
        }
    }
    out
}

fn snapshot_goal_files(ro_dir: &Path, goal_id: &str) -> (Vec<u8>, Vec<u8>) {
    let gdir = ro_dir.join("goals").join(goal_id);
    (
        fs::read(gdir.join("detail.json")).unwrap(),
        fs::read(gdir.join("events.jsonl")).unwrap(),
    )
}

fn enable_regulated_approver(
    engine: &RoEngine<'_>,
    home_dir: &Path,
    approver_id: &str,
    role: &str,
) -> EncryptedFileKeyStore {
    let ks = EncryptedFileKeyStore::new(home_dir.join("keys"), "test-passphrase");
    let pub_hex = ks.generate_key(approver_id).expect("generate key");
    let repo = engine.repo_config().expect("repo config");
    let verifier = AuthorityVerifier::from_home_dir(
        engine.store(),
        &repo.repo_id,
        home_dir,
        engine.clock(),
    )
    .expect("verifier");

    let mut approvers = BTreeMap::new();
    approvers.insert(approver_id.to_string(), pub_hex);
    let mut roles = BTreeMap::new();
    roles.insert(approver_id.to_string(), role.to_string());

    let mut policy = AuthorityPolicy {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        repo_id: repo.repo_id,
        sod_mode: SoDMode::Regulated,
        trusted_approver_keys: approvers,
        trusted_suite_issuer_keys: BTreeMap::new(),
        four_eyes_roles: roles,
        policy_signature_hex: String::new(),
    };
    sign_authority_policy(&ks, approver_id, &mut policy).expect("sign policy");
    verifier
        .enable_regulated(&policy, true)
        .expect("enable regulated policy");
    ks
}

fn setup_repo_with_two_goals(
    clock: &'static TestClock,
    tty: &'static OkTtyReader,
) -> (TempDir, TempDir, RoEngine<'static>) {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let eng = RoEngine::init(
        dir.path(),
        "slice3-prop",
        Some("slice3-prop".to_string()),
        RepoCapabilities::default(),
        clock,
    )
    .unwrap()
    .with_tty_reader(tty);

    fs::create_dir_all(dir.path().join("src")).unwrap();
    fs::write(
        dir.path().join("src/lib.rs"),
        "// governs: B-ACT\n// verifies: B-ACT\npub fn f() {}\n",
    )
    .unwrap();

    eng.area_add("AREA-1", "Area One", "area").unwrap();
    eng.area_confirm(
        "AREA-1",
        "lead",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.outcome_add(
        "O-1",
        "Outcome one",
        Some("AREA-1".to_string()),
        vec!["all pass".to_string()],
    )
    .unwrap();
    eng.outcome_confirm(
        "O-1",
        "lead",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.behavior_add("B-ACT", "O-1", "Active governed behavior", vec!["src/**".to_string()])
        .unwrap();
    eng.behavior_add("B-RET", "O-1", "Retired behavior", vec!["src/**".to_string()])
        .unwrap();
    eng.behavior_retire("B-RET").unwrap();

    for gid in ["GOAL-1", "GOAL-2"] {
        eng.goal_create(CreateGoalInput {
            goal_id: gid.to_string(),
            title: format!("Goal {gid}"),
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
            criteria: vec!["SC-0001 check".to_string()],
            constraints: vec![],
            actor: "lead".to_string(),
        })
        .unwrap();
    }

    (dir, home, eng)
}

#[derive(Clone, Copy, Debug)]
enum WorkOp {
    Start,
    Done,
    Block,
    Unblock,
    Fail,
    Retry,
    Supersede,
}

fn prepare_work_in_status(
    eng: &RoEngine<'_>,
    goal_id: &str,
    target: WorkItemStatus,
    retry_limit: Option<u32>,
) -> String {
    let w = eng
        .work_add_with_retry_limit(
            goal_id,
            format!("Work target {target:?}"),
            "engineering",
            "implement",
            vec!["src/lib.rs".to_string()],
            retry_limit,
            "agent",
        )
        .unwrap();
    match target {
        WorkItemStatus::Ready => {}
        WorkItemStatus::Active => {
            eng.work_start(goal_id, &w.id, "agent").unwrap();
        }
        WorkItemStatus::Blocked => {
            eng.work_block(goal_id, &w.id, "waiting", "agent").unwrap();
        }
        WorkItemStatus::Failed => {
            eng.work_fail(goal_id, &w.id, "crashed", "agent").unwrap();
        }
        WorkItemStatus::Done => {
            eng.work_start(goal_id, &w.id, "agent").unwrap();
            eng.work_done(
                goal_id,
                &w.id,
                vec!["src/lib.rs".to_string()],
                "finished",
                "agent",
            )
            .unwrap();
        }
        WorkItemStatus::Waived => {
            let mut detail = eng.goal_get(goal_id).unwrap().detail;
            detail
                .work_items
                .iter_mut()
                .find(|x| x.id == w.id)
                .unwrap()
                .status = WorkItemStatus::Waived;
            ro_store::atomic::atomic_write_json(
                &eng.workspace_root()
                    .join(".ro/goals")
                    .join(goal_id)
                    .join("detail.json"),
                &detail,
            )
            .unwrap();
        }
        WorkItemStatus::Superseded => {
            eng.work_supersede(goal_id, &w.id, None, "agent").unwrap();
        }
    }
    w.id
}

#[test]
fn prop_work_item_exhaustive_transition_matrix_and_no_mutation_on_error() {
    let clock: &'static TestClock = Box::leak(Box::new(TestClock(1_733_500_000)));
    let tty: &'static OkTtyReader = Box::leak(Box::new(OkTtyReader));
    let (dir, _home, eng) = setup_repo_with_two_goals(clock, tty);

    // Retry limit 0 must be refused cleanly.
    let zero_err = eng
        .work_add_with_retry_limit(
            "GOAL-1",
            "Bad limit",
            "engineering",
            "implement",
            vec![],
            Some(0),
            "agent",
        )
        .unwrap_err();
    assert_eq!(zero_err.code_str(), "invalid_argument");

    let default_w = eng
        .work_add(
            "GOAL-1",
            "Default retry limit",
            "engineering",
            "implement",
            vec![],
            "agent",
        )
        .unwrap();
    assert_eq!(default_w.retry_limit, DEFAULT_WORK_RETRY_LIMIT);
    assert_eq!(default_w.retry_count, 0);

    let all_statuses = [
        WorkItemStatus::Ready,
        WorkItemStatus::Active,
        WorkItemStatus::Blocked,
        WorkItemStatus::Failed,
        WorkItemStatus::Done,
        WorkItemStatus::Waived,
        WorkItemStatus::Superseded,
    ];
    let all_ops = [
        WorkOp::Start,
        WorkOp::Done,
        WorkOp::Block,
        WorkOp::Unblock,
        WorkOp::Fail,
        WorkOp::Retry,
        WorkOp::Supersede,
    ];

    // Exhaustive 7x7 transition matrix check + canonical byte-preservation on every refusal.
    for status in all_statuses {
        for op in all_ops {
            let wid = prepare_work_in_status(&eng, "GOAL-1", status, Some(2));
            let expected_new_status = match (status, op) {
                (WorkItemStatus::Ready, WorkOp::Start) => Some(WorkItemStatus::Active),
                (
                    WorkItemStatus::Ready | WorkItemStatus::Active | WorkItemStatus::Done,
                    WorkOp::Done,
                ) => Some(WorkItemStatus::Done),
                (WorkItemStatus::Ready | WorkItemStatus::Active, WorkOp::Block) => {
                    Some(WorkItemStatus::Blocked)
                }
                (WorkItemStatus::Blocked, WorkOp::Unblock) => Some(WorkItemStatus::Ready),
                (WorkItemStatus::Ready | WorkItemStatus::Active, WorkOp::Fail) => {
                    Some(WorkItemStatus::Failed)
                }
                (WorkItemStatus::Failed, WorkOp::Retry) => Some(WorkItemStatus::Ready),
                (
                    WorkItemStatus::Ready
                    | WorkItemStatus::Active
                    | WorkItemStatus::Blocked
                    | WorkItemStatus::Failed,
                    WorkOp::Supersede,
                ) => Some(WorkItemStatus::Superseded),
                _ => None,
            };

            let before_bytes = snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1");
            let res = match op {
                WorkOp::Start => eng.work_start("GOAL-1", &wid, "agent"),
                WorkOp::Done => {
                    eng.work_done("GOAL-1", &wid, vec!["src/lib.rs".to_string()], "done", "agent")
                }
                WorkOp::Block => eng.work_block("GOAL-1", &wid, "blocked reason", "agent"),
                WorkOp::Unblock => eng.work_unblock("GOAL-1", &wid, "agent"),
                WorkOp::Fail => eng.work_fail("GOAL-1", &wid, "failed reason", "agent"),
                WorkOp::Retry => eng.work_retry("GOAL-1", &wid, "agent"),
                WorkOp::Supersede => eng.work_supersede("GOAL-1", &wid, None, "agent"),
            };
            match expected_new_status {
                Some(expected) => {
                    let rec = res.unwrap_or_else(|e| {
                        panic!("expected ({status:?}, {op:?}) -> {expected:?}, got {e:?}")
                    });
                    assert_eq!(rec.status, expected);
                }
                None => {
                    let err = res.expect_err(&format!(
                        "illegal transition ({status:?}, {op:?}) must refuse"
                    ));
                    assert_eq!(err.code_str(), "invalid_state_transition");
                    let after_bytes = snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1");
                    assert_eq!(
                        after_bytes, before_bytes,
                        "illegal transition ({status:?}, {op:?}) mutated canonical files"
                    );
                }
            }
        }
    }

    // Retry bound check for retry_limit = 1..=5.
    for limit in 1..=5u32 {
        let wid = prepare_work_in_status(&eng, "GOAL-1", WorkItemStatus::Ready, Some(limit));
        for attempt in 1..=limit {
            eng.work_fail("GOAL-1", &wid, format!("fail {attempt}"), "agent")
                .unwrap();
            let retried = eng.work_retry("GOAL-1", &wid, "agent").unwrap();
            assert_eq!(retried.status, WorkItemStatus::Ready);
            assert_eq!(retried.retry_count, attempt);
        }
        eng.work_fail("GOAL-1", &wid, "final fail", "agent")
            .unwrap();
        let before = snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1");
        let exhausted = eng.work_retry("GOAL-1", &wid, "agent").unwrap_err();
        assert_eq!(exhausted.code_str(), "invalid_state_transition");
        assert_eq!(snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1"), before);
    }

    // Supersede --by validation (self, missing, superseded target).
    let w_repl = eng
        .work_add("GOAL-1", "Replacement", "engineering", "implement", vec![], "agent")
        .unwrap();
    let w_sup = eng
        .work_add("GOAL-1", "Old work", "engineering", "implement", vec![], "agent")
        .unwrap();
    assert_eq!(
        eng.work_supersede("GOAL-1", &w_sup.id, Some(&w_sup.id), "agent")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.work_supersede("GOAL-1", &w_sup.id, Some("WORK-9999"), "agent")
            .unwrap_err()
            .code_str(),
        "not_found"
    );
    let sup_ok = eng
        .work_supersede("GOAL-1", &w_sup.id, Some(&w_repl.id), "agent")
        .unwrap();
    assert_eq!(sup_ok.superseded_by.as_deref(), Some(w_repl.id.as_str()));

    // Non-Active goal must refuse all lifecycle transitions cleanly with zero mutation.
    let mut goal2 = eng.store().read_goal("GOAL-2").unwrap();
    goal2.status = GoalStatus::Paused;
    eng.store().write_goal(&goal2).unwrap();
    let paused_wid = eng
        .work_add("GOAL-2", "Paused goal work", "engineering", "implement", vec![], "agent")
        .unwrap()
        .id;
    let paused_before = snapshot_goal_files(&dir.path().join(".ro"), "GOAL-2");
    for res in [
        eng.work_start("GOAL-2", &paused_wid, "agent"),
        eng.work_block("GOAL-2", &paused_wid, "why", "agent"),
        eng.work_unblock("GOAL-2", &paused_wid, "agent"),
        eng.work_fail("GOAL-2", &paused_wid, "why", "agent"),
        eng.work_retry("GOAL-2", &paused_wid, "agent"),
        eng.work_supersede("GOAL-2", &paused_wid, None, "agent"),
        eng.work_done("GOAL-2", &paused_wid, vec![], "done", "agent"),
    ] {
        assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition");
    }
    assert_eq!(snapshot_goal_files(&dir.path().join(".ro"), "GOAL-2"), paused_before);
}

#[test]
fn prop_evidence_inadmissible_chronological_dominance_and_waive_decision_boundaries() {
    let clock: &'static TestClock = Box::leak(Box::new(TestClock(1_733_500_000)));
    let tty: &'static OkTtyReader = Box::leak(Box::new(OkTtyReader));
    let (dir, home, eng) = setup_repo_with_two_goals(clock, tty);

    // Satisfy GOAL-1 work so only evidence controls audit pass/fail on SC-0001.
    let wid = eng
        .work_add(
            "GOAL-1",
            "Done work",
            "engineering",
            "implement",
            vec!["src/lib.rs".to_string()],
            "agent",
        )
        .unwrap()
        .id;
    eng.work_done("GOAL-1", &wid, vec!["src/lib.rs".to_string()], "done", "agent")
        .unwrap();

    // Zero evidence on SC-0001 passes audit (audit checks recorded evidence, not absence).
    assert!(eng.audit("GOAL-1").unwrap().ok);

    let ev1 = eng
        .evidence_record(
            "GOAL-1",
            "SC-0001",
            EvidenceKind::Test,
            EvidenceVerdict::Pass,
            "pass 1",
            "agent",
            None,
            false,
        )
        .unwrap();
    assert!(ev1.admissible);
    assert!(eng.audit("GOAL-1").unwrap().ok);

    // Mark ev1 inadmissible -> record preserved, close-check and audit refuse (subject_id, kind).
    let inadm = eng
        .evidence_inadmissible("GOAL-1", &ev1.id, "stale fixture", "reviewer")
        .unwrap();
    assert!(!inadm.admissible);
    assert_eq!(inadm.inadmissible_reason.as_deref(), Some("stale fixture"));
    assert_eq!(eng.goal_get("GOAL-1").unwrap().detail.evidence.len(), 1);
    assert!(!eng.audit("GOAL-1").unwrap().ok);
    assert!(!eng.close_check("GOAL-1", false, None, None).unwrap().passed);

    // Second inadmissible mark on same EVD must refuse without mutation.
    let before_dup = snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1");
    assert_eq!(
        eng.evidence_inadmissible("GOAL-1", &ev1.id, "again", "reviewer")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert_eq!(snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1"), before_dup);

    // Newer Info or Pass of a DIFFERENT kind cannot clear (SC-0001, Test).
    eng.evidence_record(
        "GOAL-1",
        "SC-0001",
        EvidenceKind::Test,
        EvidenceVerdict::Info,
        "info only",
        "agent",
        None,
        false,
    )
    .unwrap();
    eng.evidence_record(
        "GOAL-1",
        "SC-0001",
        EvidenceKind::Review,
        EvidenceVerdict::Pass,
        "diff kind",
        "agent",
        None,
        false,
    )
    .unwrap();
    assert!(!eng.audit("GOAL-1").unwrap().ok);

    // Newer admissible Pass of the SAME (SC-0001, Test) clears inadmissibility.
    eng.evidence_record(
        "GOAL-1",
        "SC-0001",
        EvidenceKind::Test,
        EvidenceVerdict::Pass,
        "fresh pass",
        "agent",
        None,
        false,
    )
    .unwrap();
    assert!(eng.audit("GOAL-1").unwrap().ok);

    // Finding waiver token boundary & CON-01 proof enforcement.
    let f1 = eng
        .finding_add_with_consequence(
            "GOAL-1",
            "Blocking finding 1",
            FindingSeverity::Blocking,
            "why 1",
            None,
            "rev",
        )
        .unwrap();
    let f1_id = f1.id.clone();

    // Agent-resolved decision lacking human approval must refuse.
    let dec_agent = eng
        .decide_request(
            "GOAL-1",
            format!("Waive {f1_id}?"),
            vec!["waive".into(), "keep".into()],
            false,
            "agent",
        )
        .unwrap();
    // Batch 2B Slice 1: an agent decision cannot be resolved without PASS or CON-01 proof.
    assert_eq!(
        eng.decide_resolve("GOAL-1", &dec_agent.id, "waive", "agent ok", "agent", None, None)
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    assert_eq!(
        eng.finding_waive_verified(
            "GOAL-1",
            &f1_id,
            &dec_agent.id,
            "waive with agent dec",
            "lead",
            home.path(),
            Some(ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".into(),
            }),
        )
        .unwrap_err()
        .code_str(),
        "invalid_state_transition"
    );

    // Human-approved decision mentioning FIND-00010 (prefix spoof) must NOT satisfy FIND-0001.
    let dec_spoof = eng
        .decide_request(
            "GOAL-1",
            format!("Waive {f1_id}0 instead?"),
            vec!["waive".into(), "keep".into()],
            true,
            "agent",
        )
        .unwrap();
    eng.decide_answer(
        "GOAL-1",
        &dec_spoof.id,
        "waive",
        "wrong finding id",
        "lead",
        home.path(),
        Some(ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".into(),
        }),
    )
    .unwrap();
    let before_spoof = snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1");
    assert_eq!(
        eng.finding_waive_verified(
            "GOAL-1",
            &f1_id,
            &dec_spoof.id,
            "spoof try",
            "lead",
            home.path(),
            Some(ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".into(),
            }),
        )
        .unwrap_err()
        .code_str(),
        "invalid_argument"
    );
    assert_eq!(snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1"), before_spoof);

    // Enable Regulated mode -> Blocking waive requires valid Ed25519 CON-01 proof.
    let ks = enable_regulated_approver(&eng, home.path(), "rodney", "lead");
    let dec_valid = eng
        .decide_request(
            "GOAL-1",
            format!("Approve waiving {f1_id}"),
            vec!["waive".into(), "keep".into()],
            true,
            "agent",
        )
        .unwrap();
    let dec_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest("decide.resolve", &dec_valid.id, b"waive"),
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        "a1b2c3d4e5f60718293a4b5c6d7e8f11",
    )
    .unwrap();
    eng.decide_answer(
        "GOAL-1",
        &dec_valid.id,
        "waive",
        "human approved waiver",
        "lead",
        home.path(),
        Some(ApprovalSubmission::Proof(ApprovalProof::PersonSigned(dec_tok))),
    )
    .unwrap();

    let before_unauth = snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1");
    let unauth = eng
        .finding_waive_verified(
            "GOAL-1",
            &f1_id,
            &dec_valid.id,
            "waived reason",
            "lead",
            home.path(),
            None,
        )
        .unwrap_err();
    assert_eq!(unauth.code_str(), "invalid_argument");
    assert_eq!(snapshot_goal_files(&dir.path().join(".ro"), "GOAL-1"), before_unauth);

    let waive_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest(
            "finding.waive",
            "GOAL-1",
            format!("{f1_id}:{}:waived reason", dec_valid.id).as_bytes(),
        ),
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        "a1b2c3d4e5f60718293a4b5c6d7e8f12",
    )
    .unwrap();
    let (waived, receipt) = eng
        .finding_waive_verified(
            "GOAL-1",
            &f1_id,
            &dec_valid.id,
            "waived reason",
            "lead",
            home.path(),
            Some(ApprovalSubmission::Proof(ApprovalProof::PersonSigned(waive_tok))),
        )
        .unwrap();
    assert_eq!(waived.status, FindingStatus::Waived);
    assert_eq!(waived.decision_id.as_deref(), Some(dec_valid.id.as_str()));
    assert!(receipt.is_some());
}

#[test]
fn prop_seeded_carry_uncarry_behavior_sidecar_and_acceptance_digest_invariance() {
    let clock: &'static TestClock = Box::leak(Box::new(TestClock(1_733_500_000)));
    let tty: &'static OkTtyReader = Box::leak(Box::new(OkTtyReader));
    let (dir, _home, eng) = setup_repo_with_two_goals(clock, tty);

    let report_base = eng.before_you_accept("GOAL-1").unwrap();
    assert!(report_base.waived_findings.is_empty());
    assert!(report_base.carried_findings.is_empty());
    assert!(!report_base.markdown.contains("## Waived Findings"));
    assert!(!report_base.markdown.contains("## Carried Findings"));

    // Blocking carry refusals, Advisory carry/uncarry lifecycle.
    let f_block = eng
        .finding_add(
            "GOAL-1",
            "Blocking",
            FindingSeverity::Blocking,
            "cannot carry",
            "rev",
        )
        .unwrap();
    assert_eq!(
        eng.finding_carry_to_goal("GOAL-1", &f_block.id, "GOAL-2", "nope", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.finding_carry_to_behavior("GOAL-1", &f_block.id, "B-ACT", "rep", "nope", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );

    let f_adv = eng
        .finding_add_with_consequence(
            "GOAL-1",
            "Advisory note",
            FindingSeverity::Advisory,
            "defer polish",
            Some("UI polish waits for next sprint".to_string()),
            "rev",
        )
        .unwrap();
    let r_open = eng.before_you_accept("GOAL-1").unwrap();

    // Self-carry & Retired behavior refused.
    assert_eq!(
        eng.finding_carry_to_goal("GOAL-1", &f_adv.id, "GOAL-1", "self", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.finding_carry_to_behavior("GOAL-1", &f_adv.id, "B-RET", "rep", "why", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    // Carry to GOAL-2 & inspect Acceptance report sections + non-duplication.
    let (carried_src, carried_dst) = eng
        .finding_carry_to_goal("GOAL-1", &f_adv.id, "GOAL-2", "defer to batch 2b", "lead")
        .unwrap();
    assert_eq!(carried_src.status, FindingStatus::Carried);
    assert_eq!(carried_src.carried_to_goal_id.as_deref(), Some("GOAL-2"));
    assert_eq!(
        carried_src.carried_target_finding_id.as_deref(),
        Some(carried_dst.id.as_str())
    );
    assert_eq!(carried_dst.carried_from_goal_id.as_deref(), Some("GOAL-1"));
    assert_eq!(
        carried_dst.carried_from_finding_id.as_deref(),
        Some(f_adv.id.as_str())
    );

    let r_carried = eng.before_you_accept("GOAL-1").unwrap();
    assert!(r_carried.non_blocking_findings.iter().all(|r| r.id != f_adv.id));
    assert_eq!(r_carried.carried_findings.len(), 1);
    assert!(r_carried.markdown.contains("## Carried Findings"));

    // Uncarry restores Open state cleanly & drops optional section.
    let restored = eng
        .finding_uncarry("GOAL-1", &f_adv.id, "pull back", "lead")
        .unwrap();
    assert_eq!(restored.status, FindingStatus::Open);
    assert!(restored.carried_to_goal_id.is_none());
    let g2_detail = eng.goal_get("GOAL-2").unwrap().detail;
    assert!(!g2_detail.findings.iter().any(|f| f.id == carried_dst.id));

    let r_after_uncarry = eng.before_you_accept("GOAL-1").unwrap();
    assert!(r_after_uncarry.carried_findings.is_empty());
    assert!(!r_after_uncarry.markdown.contains("## Carried Findings"));
    assert_eq!(
        r_after_uncarry.non_blocking_findings,
        r_open.non_blocking_findings
    );

    // Verify exact digest invariance: optional empty vectors omit sections and preserve digest.
    assert!(
        !serde_json::to_string(&r_after_uncarry)
            .unwrap()
            .contains("carried_findings")
    );
    assert!(
        !serde_json::to_string(&r_after_uncarry)
            .unwrap()
            .contains("waived_findings")
    );

    // Carry to Active behavior B-ACT -> marks Defect & creates defect sidecar; uncarry restores Active & removes file.
    let (_f_b, b_def) = eng
        .finding_carry_to_behavior(
            "GOAL-1",
            &f_adv.id,
            "B-ACT",
            "Observed edge-case mismatch",
            "reproduced in test",
            "lead",
        )
        .unwrap();
    assert_eq!(b_def.status, BehaviorStatus::Defect);
    let defect_file = dir.path().join(".ro/behavior-defects/B-ACT.json");
    assert!(defect_file.is_file());
    assert!(!eng.audit("GOAL-1").unwrap().ok);

    let f_reopened = eng
        .finding_uncarry("GOAL-1", &f_adv.id, "false alarm", "lead")
        .unwrap();
    assert_eq!(f_reopened.status, FindingStatus::Open);
    assert!(!defect_file.exists());
    let b_restored = eng
        .behavior_list(None, None, None)
        .unwrap()
        .into_iter()
        .find(|b| b.behavior_id == "B-ACT")
        .unwrap();
    assert_eq!(b_restored.status, BehaviorStatus::Active);

    // Uncarry refusal once target finding is resolved or target goal is Satisfied.
    let (_, tmp_dst) = eng
        .finding_carry_to_goal("GOAL-1", &f_adv.id, "GOAL-2", "worked there", "lead")
        .unwrap();
    eng.finding_resolve("GOAL-2", &tmp_dst.id, "fixed on goal 2", "dev")
        .unwrap();
    let before_refused_uncarry = snapshot_ro_files(&dir.path().join(".ro"));
    assert_eq!(
        eng.finding_uncarry("GOAL-1", &f_adv.id, "cannot pull resolved", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert_eq!(snapshot_ro_files(&dir.path().join(".ro")), before_refused_uncarry);

    // Fresh finding + seeded randomized state-machine fuzzing across 200 steps.
    let f_fuzz = eng
        .finding_add_with_consequence(
            "GOAL-1",
            "Fuzz advisory",
            FindingSeverity::Advisory,
            "fuzz why",
            None,
            "rev",
        )
        .unwrap();
    let mut rng = StdRng::seed_from_u64(0x534c_4943_4533_0001);
    let mut work_ids = vec![];
    let mut evd_ids = vec![];
    for step in 0..200u32 {
        let before = snapshot_ro_files(&dir.path().join(".ro"));
        match rng.gen_range(0..8) {
            0 => {
                if let Ok(w) = eng.work_add_with_retry_limit(
                    "GOAL-1",
                    format!("Step {step}"),
                    "engineering",
                    "implement",
                    vec![],
                    Some(2),
                    "fuzz",
                ) {
                    work_ids.push(w.id);
                }
            }
            1 if !work_ids.is_empty() => {
                let wid = &work_ids[rng.gen_range(0..work_ids.len())];
                let res = match rng.gen_range(0..6) {
                    0 => eng.work_start("GOAL-1", wid, "fuzz"),
                    1 => eng.work_block("GOAL-1", wid, "fuzz block", "fuzz"),
                    2 => eng.work_unblock("GOAL-1", wid, "fuzz"),
                    3 => eng.work_fail("GOAL-1", wid, "fuzz fail", "fuzz"),
                    4 => eng.work_retry("GOAL-1", wid, "fuzz"),
                    _ => eng.work_done("GOAL-1", wid, vec!["src/lib.rs".into()], "ok", "fuzz"),
                };
                if res.is_err() {
                    assert_eq!(snapshot_ro_files(&dir.path().join(".ro")), before);
                }
            }
            2 => {
                if let Ok(ev) = eng.evidence_record(
                    "GOAL-1",
                    "SC-0001",
                    EvidenceKind::Test,
                    if rng.gen_bool(0.7) {
                        EvidenceVerdict::Pass
                    } else {
                        EvidenceVerdict::Info
                    },
                    format!("ev {step}"),
                    "fuzz",
                    None,
                    false,
                ) {
                    evd_ids.push(ev.id);
                }
            }
            3 if !evd_ids.is_empty() => {
                let eid = &evd_ids[rng.gen_range(0..evd_ids.len())];
                if eng
                    .evidence_inadmissible("GOAL-1", eid, "fuzz reason", "fuzz")
                    .is_err()
                {
                    assert_eq!(snapshot_ro_files(&dir.path().join(".ro")), before);
                }
            }
            4 => {
                let _ = eng.evidence_inadmissible("GOAL-1", "EVD-0001", "   ", "fuzz");
                let _ = eng.finding_carry_to_goal("GOAL-1", &f_fuzz.id, "GOAL-1", "self", "fuzz");
                let _ = eng.finding_uncarry("GOAL-1", &f_block.id, "not carried", "fuzz");
                assert_eq!(snapshot_ro_files(&dir.path().join(".ro")), before);
            }
            _ => {
                if eng
                    .finding_uncarry("GOAL-1", &f_fuzz.id, "fuzz uncarry", "fuzz")
                    .is_err()
                {
                    assert_eq!(snapshot_ro_files(&dir.path().join(".ro")), before);
                }
                if eng
                    .finding_carry_to_goal("GOAL-1", &f_fuzz.id, "GOAL-2", "fuzz carry", "fuzz")
                    .is_err()
                {
                    assert_eq!(snapshot_ro_files(&dir.path().join(".ro")), before);
                }
            }
        }
    }
}

#[test]
fn prop_finding_carry_uncarry_behavior_lock_order_and_defect_sidecar_preservation() {
    let clock: &'static TestClock = Box::leak(Box::new(TestClock(1_733_500_000)));
    let tty: &'static OkTtyReader = Box::leak(Box::new(OkTtyReader));
    let (dir, _home, eng) = setup_repo_with_two_goals(clock, tty);

    // Prepare a pre-existing Defect behavior B-PRE with an existing defect sidecar.
    eng.behavior_add(
        "B-PRE",
        "O-1",
        "Pre-existing defect behavior",
        vec!["src/**".to_string()],
    )
    .unwrap();
    let mut pre = eng.store().read_behavior("B-PRE").unwrap();
    pre.status = BehaviorStatus::Defect;
    eng.store().write_behavior(&pre).unwrap();
    let pre_defect_path = dir.path().join(".ro/behavior-defects/B-PRE.json");
    ro_store::atomic::atomic_write_json(
        &pre_defect_path,
        &serde_json::json!({
            "schema_version": "1.0",
            "behavior_id": "B-PRE",
            "defect": { "report": "Original pre-existing defect report" }
        }),
    )
    .unwrap();

    // Repeatedly carry and uncarry onto Active B-ACT and pre-existing Defect B-PRE to prove no .store.lock self-deadlock.
    let mut rng = StdRng::seed_from_u64(0x4c4f_434b_3035_0001);
    let f_pre = eng
        .finding_add_with_consequence("GOAL-1", "Pre-defect carry", FindingSeverity::Advisory, "extra context", None, "rev")
        .unwrap();
    let f_act = eng
        .finding_add_with_consequence("GOAL-1", "Active carry", FindingSeverity::Advisory, "active context", None, "rev")
        .unwrap();

    for round in 0..8u32 {
        let on_active = rng.gen_bool(0.5);
        if on_active {
            let (carried, b) = eng
                .finding_carry_to_behavior("GOAL-1", &f_act.id, "B-ACT", format!("round {round}"), "why", "lead")
                .unwrap();
            assert_eq!(carried.status, FindingStatus::Carried);
            assert_eq!(b.status, BehaviorStatus::Defect);
            assert!(dir.path().join(".ro/behavior-defects/B-ACT.json").is_file());

            let reopened = eng.finding_uncarry("GOAL-1", &f_act.id, "undo", "lead").unwrap();
            assert_eq!(reopened.status, FindingStatus::Open);
            assert!(!dir.path().join(".ro/behavior-defects/B-ACT.json").exists());
            assert_eq!(eng.store().read_behavior("B-ACT").unwrap().status, BehaviorStatus::Active);
        } else {
            let (carried, b) = eng
                .finding_carry_to_behavior("GOAL-1", &f_pre.id, "B-PRE", format!("extra {round}"), "why", "lead")
                .unwrap();
            assert_eq!(carried.status, FindingStatus::Carried);
            assert_eq!(b.status, BehaviorStatus::Defect);
            let doc: serde_json::Value = serde_json::from_slice(&fs::read(&pre_defect_path).unwrap()).unwrap();
            assert_eq!(doc["defect"]["report"].as_str(), Some("Original pre-existing defect report"));
            assert_eq!(doc["carried_findings"].as_array().unwrap().len(), 1);

            let reopened = eng.finding_uncarry("GOAL-1", &f_pre.id, "undo pre", "lead").unwrap();
            assert_eq!(reopened.status, FindingStatus::Open);
            assert_eq!(eng.store().read_behavior("B-PRE").unwrap().status, BehaviorStatus::Defect);
            let doc_after: serde_json::Value = serde_json::from_slice(&fs::read(&pre_defect_path).unwrap()).unwrap();
            assert_eq!(doc_after["defect"]["report"].as_str(), Some("Original pre-existing defect report"));
            assert!(doc_after["carried_findings"].as_array().unwrap().is_empty());
        }
    }
}

#[test]
fn prop_advisor_regressions_multi_carry_self_guard_same_second_staleness_and_non_vacuous_close() {
    let clock: &'static TestClock = Box::leak(Box::new(TestClock(1_733_500_000)));
    let tty: &'static OkTtyReader = Box::leak(Box::new(OkTtyReader));
    let (dir, home, eng) = setup_repo_with_two_goals(clock, tty);

    // 1. FIND-0001 regression: carrying 2 findings onto initially Active B-ACT and uncarrying in BOTH orders.
    let f1 = eng
        .finding_add_with_consequence("GOAL-1", "Multi 1", FindingSeverity::Advisory, "why 1", None, "rev")
        .unwrap();
    let f2 = eng
        .finding_add_with_consequence("GOAL-1", "Multi 2", FindingSeverity::Advisory, "why 2", None, "rev")
        .unwrap();
    let defect_path = dir.path().join(".ro/behavior-defects/B-ACT.json");

    eng.finding_carry_to_behavior("GOAL-1", &f1.id, "B-ACT", "Defect report 1", "carry 1", "lead")
        .unwrap();
    eng.finding_carry_to_behavior("GOAL-1", &f2.id, "B-ACT", "Defect report 2", "carry 2", "lead")
        .unwrap();
    assert_eq!(eng.store().read_behavior("B-ACT").unwrap().status, BehaviorStatus::Defect);
    assert!(defect_path.is_file());

    // Uncarry f1 FIRST -> f2 STILL carried -> B-ACT MUST remain Defect, defect sidecar preserved & updated to f2!
    eng.finding_uncarry("GOAL-1", &f1.id, "undo 1", "lead").unwrap();
    assert_eq!(eng.store().read_behavior("B-ACT").unwrap().status, BehaviorStatus::Defect);
    assert!(defect_path.is_file());
    let doc_mid: serde_json::Value = serde_json::from_slice(&fs::read(&defect_path).unwrap()).unwrap();
    assert_eq!(doc_mid["defect"]["finding_id"].as_str(), Some(f2.id.as_str()));
    assert_eq!(doc_mid["carried_findings"].as_array().unwrap().len(), 1);

    // Uncarry f2 SECOND (even though f2 saw Defect when carried!) -> zero carried left & no pre_existing -> B-ACT returns Active & sidecar deleted!
    eng.finding_uncarry("GOAL-1", &f2.id, "undo 2", "lead").unwrap();
    assert_eq!(eng.store().read_behavior("B-ACT").unwrap().status, BehaviorStatus::Active);
    assert!(!defect_path.exists());

    // Reverse uncarry order (f2 first, f1 second).
    eng.finding_carry_to_behavior("GOAL-1", &f1.id, "B-ACT", "Defect report 1b", "carry 1b", "lead")
        .unwrap();
    eng.finding_carry_to_behavior("GOAL-1", &f2.id, "B-ACT", "Defect report 2b", "carry 2b", "lead")
        .unwrap();
    eng.finding_uncarry("GOAL-1", &f2.id, "undo 2b", "lead").unwrap();
    assert_eq!(eng.store().read_behavior("B-ACT").unwrap().status, BehaviorStatus::Defect);
    assert!(defect_path.is_file());
    eng.finding_uncarry("GOAL-1", &f1.id, "undo 1b", "lead").unwrap();
    assert_eq!(eng.store().read_behavior("B-ACT").unwrap().status, BehaviorStatus::Active);
    assert!(!defect_path.exists());

    // Resolve f1 and f2 cleanly, plus check Advisory waive WITHOUT CON-01 proof & cross-goal DEC refusal (SC-0002).
    let dec_g2 = eng
        .decide_request("GOAL-2", format!("Waive {}?", f1.id), vec!["waive".into(), "keep".into()], true, "agent")
        .unwrap();
    eng.decide_answer(
        "GOAL-2",
        &dec_g2.id,
        "waive",
        "wrong goal",
        "lead",
        home.path(),
        Some(ApprovalSubmission::InteractiveTty { approver_id: "rodney".into() }),
    )
    .unwrap();
    assert_eq!(
        eng.finding_waive_verified("GOAL-1", &f1.id, &dec_g2.id, "cross goal", "lead", home.path(), None)
            .unwrap_err()
            .code_str(),
        "not_found"
    );
    let dec_g1 = eng
        .decide_request("GOAL-1", format!("Waive {}?", f1.id), vec!["waive".into(), "keep".into()], true, "agent")
        .unwrap();
    eng.decide_answer(
        "GOAL-1",
        &dec_g1.id,
        "waive",
        "human ok for advisory",
        "lead",
        home.path(),
        Some(ApprovalSubmission::InteractiveTty { approver_id: "rodney".into() }),
    )
    .unwrap();
    let (waived_adv, adv_receipt) = eng
        .finding_waive_verified("GOAL-1", &f1.id, &dec_g1.id, "acceptable", "lead", home.path(), None)
        .unwrap();
    assert_eq!(waived_adv.status, FindingStatus::Waived);
    assert!(adv_receipt.is_none());

    // 2. FIND-0002 regression: corrupted self-referential carried_to_goal_id must refuse without self-deadlock.
    let mut g1_detail = eng.goal_get("GOAL-1").unwrap().detail;
    g1_detail
        .findings
        .iter_mut()
        .find(|x| x.id == f2.id)
        .unwrap()
        .status = FindingStatus::Carried;
    g1_detail
        .findings
        .iter_mut()
        .find(|x| x.id == f2.id)
        .unwrap()
        .carried_to_goal_id = Some("GOAL-1".to_string());
    ro_store::atomic::atomic_write_json(
        &dir.path().join(".ro/goals/GOAL-1/detail.json"),
        &g1_detail,
    )
    .unwrap();
    assert_eq!(
        eng.finding_uncarry("GOAL-1", &f2.id, "corrupt self link", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    // Clean up corrupted test finding cleanly so GOAL-1 can close cleanly.
    g1_detail
        .findings
        .iter_mut()
        .find(|x| x.id == f2.id)
        .unwrap()
        .status = FindingStatus::Resolved;
    ro_store::atomic::atomic_write_json(
        &dir.path().join(".ro/goals/GOAL-1/detail.json"),
        &g1_detail,
    )
    .unwrap();

    // 3. FIND-0003 & FIND-0004 regressions: same-second work lifecycle staleness AND non-vacuous close_check + goal_close!
    let w_main = eng
        .work_add("GOAL-1", "Main work", "engineering", "implement", vec!["src/lib.rs".into()], "agent")
        .unwrap()
        .id;
    eng.work_start("GOAL-1", &w_main, "agent").unwrap();
    eng.work_done("GOAL-1", &w_main, vec!["src/lib.rs".into()], "done", "agent")
        .unwrap();

    // Verify all 5 Slice 3 work lifecycle events recorded at the EXACT SAME 1-second timestamp trigger staleness!
    let w_life = eng
        .work_add_with_retry_limit("GOAL-1", "Lifecycle work", "engineering", "implement", vec![], Some(2), "agent")
        .unwrap()
        .id;
    let mut rng = StdRng::seed_from_u64(0x4649_4e44_3030_3033);
    for step_kind in [0u8, 1, 2, 3, 4] {
        // Fresh clean passing test + cert at same TestClock timestamp.
        let ev_sc = eng
            .evidence_record("GOAL-1", "SC-0001", EvidenceKind::Test, EvidenceVerdict::Pass, "clean", "agent", None, false)
            .unwrap();
        let _ = ev_sc;
        eng.test_record_run("GOAL-1", true, false, None, "pass", "agent").unwrap();
        eng.certify_record("GOAL-1", EvidenceVerdict::Pass, false, None, "cert pass", "cert")
            .unwrap();
        match step_kind {
            0 => {
                eng.work_block("GOAL-1", &w_life, "block same sec", "agent").unwrap();
            }
            1 => {
                eng.work_unblock("GOAL-1", &w_life, "agent").unwrap();
            }
            2 => {
                eng.work_fail("GOAL-1", &w_life, "fail same sec", "agent").unwrap();
            }
            3 => {
                eng.work_retry("GOAL-1", &w_life, "agent").unwrap();
            }
            _ => {
                let _ = rng.gen_bool(0.5);
                eng.work_supersede("GOAL-1", &w_life, Some(&w_main), "agent").unwrap();
            }
        }
        let cc = eng.close_check("GOAL-1", false, None, None).unwrap();
        assert!(!cc.passed, "step_kind={step_kind} must invalidate same-second test/cert");
        assert!(
            !cc.test_issues.is_empty() && !cc.certification_issues.is_empty(),
            "both test and cert must become stale on same-second Slice 3 work event {step_kind}: {cc:?}"
        );
    }

    // Now w_life is Superseded and w_main is Done; record clean non-stale test run & cert + passing SC-0001 EVD.
    let ev_sc1 = eng
        .evidence_record("GOAL-1", "SC-0001", EvidenceKind::Test, EvidenceVerdict::Pass, "sc1 pass", "agent", None, false)
        .unwrap();
    eng.test_record_run("GOAL-1", true, false, None, "clean pass", "agent")
        .unwrap();
    eng.certify_record("GOAL-1", EvidenceVerdict::Pass, false, None, "clean cert pass", "cert")
        .unwrap();

    // Non-vacuous check: close_check passes before marking ev_sc1 inadmissible!
    let cc_before = eng.close_check("GOAL-1", false, None, None).unwrap();
    assert!(cc_before.passed, "expected clean close_check pass before inadmissibility: {cc_before:?}");

    // Mark ev_sc1 inadmissible -> close_check AND goal_close MUST BOTH REFUSE via audit_issues / close_gate_refused!
    eng.evidence_inadmissible("GOAL-1", &ev_sc1.id, "flawed fixture", "reviewer")
        .unwrap();
    let cc_inadm = eng.close_check("GOAL-1", false, None, None).unwrap();
    assert!(!cc_inadm.passed);
    assert!(
        cc_inadm.audit.issues.iter().any(|s| s.contains(&ev_sc1.id)),
        "expected audit.issues to cite {}: {:?}",
        ev_sc1.id,
        cc_inadm.audit.issues
    );
    let close_err = eng.goal_close("GOAL-1", "controller").unwrap_err();
    assert_eq!(close_err.code_str(), "close_gate_refused");

    // Record newer admissible Pass for (SC-0001, Test) (and refresh test/cert order cleanly) -> close_check & goal_close succeed!
    eng.evidence_record("GOAL-1", "SC-0001", EvidenceKind::Test, EvidenceVerdict::Pass, "sc1 fresh pass", "agent", None, false)
        .unwrap();
    let cc_recovered = eng.close_check("GOAL-1", false, None, None).unwrap();
    assert!(cc_recovered.passed, "expected close_check recovery: {cc_recovered:?}");
    let closed_view = eng.goal_close("GOAL-1", "controller").unwrap();
    assert_eq!(closed_view.goal.status, GoalStatus::Satisfied);
}


