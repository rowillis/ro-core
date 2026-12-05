//! TDD integration tests for `ro-core`:
//! - Full `.ro/` offline delivery lifecycle (`init`, `status`, `next`, `area`, `outcome`, `idea`,
//!   `plan`, `goal`, `work`, `behavior`, `decide`, `evidence`, `finding`, `test`, `certify`,
//!   `audit`, `close`, `accept`, `config pin/verify`, `surfaces`)
//! - `Clock` trait injection (`TestClock` strictly in test code; `SystemClock` in production)
//! - `SDEC-08` provenance (`planned | tracked-unplanned | emergency-hotfix | unlinked`) and
//!   `emergency-hotfix` break-glass audit event
//! - `DEL-*@vN` Deliverable Handoff intake capability validation (`handoff_capability_mismatch`)
//! - `code -> behavior -> outcome` traceability, `governs:`/`verifies:` source anchors,
//!   targeted test gate, certification gate, and `CON-01` acceptance proof
//! - `ro migrate-from-gdd` deterministic import, deferred skips, OS metadata ignores,
//!   fail-closed `migration_source_invalid`, and read-only `.gdd/` preservation.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use ro_authority::digest::compute_action_digest;
use ro_authority::keystore::{
    sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
};
use ro_authority::verifier::{ApprovalSubmission, AuthorityVerifier};
use ro_core::clock::Clock;
use ro_core::engine::{criterion_constraint_evidence_issues, CreateGoalInput, RoEngine};
use ro_core::handoff::{parse_handoff_json, validate_handoff_against_repo};
use ro_core::traceability::{path_matches_pattern, scan_anchors_in_text};
use ro_core::types::{
    EvidenceKind, EvidenceVerdict, FindingSeverity, IdeaStatus, LifecycleStatus, RepoCapabilities,
};
use ro_exec::config_pin::ConfigKind;
use ro_store::store::{BehaviorFilter, BehaviorStatus, EventFilter, GoalFilter, GoalStatus};
use serde_json::json;
use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
use suite_contracts::handoff::{
    DeliverableHandoff, NfrToleranceBand, OutcomeOrigin, PinnedOutcome, ScopedJourney,
};
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use suite_contracts::CONTRACT_SCHEMA_VERSION;
use tempfile::TempDir;

/// Test-only deterministic clock (production crates compile `SystemClock` only).
struct TestClock(u64);

impl Clock for TestClock {
    fn now_unix_secs(&self) -> u64 {
        self.0
    }
}

/// Batch 2B Slice 2: goals and behaviors may only reference recorded, confirmed outcomes. Tests
/// that exercise unrelated behavior seed a confirmed outcome record directly.
fn seed_confirmed_outcome(root: &Path, id: &str) {
    let dir = root.join(".ro/outcomes");
    fs::create_dir_all(&dir).expect("mkdir outcomes");
    let rec = json!({
        "schema_version": "1.0",
        "id": id,
        "statement": format!("Seeded outcome {id}"),
        "status": "confirmed",
        "created_at": "2026-12-05T00:00:00Z",
        "updated_at": "2026-12-05T00:00:00Z"
    });
    fs::write(dir.join(format!("{id}.json")), serde_json::to_vec_pretty(&rec).unwrap())
        .expect("seed outcome");
}

/// Flips an already-recorded outcome to `confirmed` without an approval ceremony.
fn force_confirm_outcome(root: &Path, id: &str) {
    set_outcome_status(root, id, "confirmed");
}

/// Rewrites an already-recorded outcome's lifecycle status without an approval ceremony.
fn set_outcome_status(root: &Path, id: &str, status: &str) {
    let path = root.join(".ro/outcomes").join(format!("{id}.json"));
    let mut rec: serde_json::Value =
        serde_json::from_slice(&fs::read(&path).expect("read outcome")).expect("outcome json");
    rec["status"] = json!(status);
    fs::write(&path, serde_json::to_vec_pretty(&rec).unwrap()).expect("write outcome");
}

/// Batch 2B Slice 1: close requires passing evidence for every criterion and required constraint.
fn record_required_evidence(engine: &RoEngine<'_>, goal_id: &str) {
    let gv = engine.goal_get(goal_id).expect("goal_get for evidence");
    for (subject, _) in criterion_constraint_evidence_issues(&gv.detail) {
        engine
            .evidence_record(
                goal_id,
                subject,
                EvidenceKind::Test,
                EvidenceVerdict::Pass,
                "required evidence",
                "tester",
                None,
                false,
            )
            .expect("record required evidence");
    }
}

struct OkTtyReader;
impl ro_authority::tty::InteractiveConfirmationReader for OkTtyReader {
    fn confirm(
        &self,
        req: &ro_authority::tty::TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: req.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}

fn sample_handoff(target_repo: &str) -> DeliverableHandoff {
    DeliverableHandoff {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        deliverable_id: "DEL-02".to_string(),
        version: 1,
        target_repo: target_repo.to_string(),
        pinned_outcomes: vec![PinnedOutcome {
            outcome_id: "OUT-04".to_string(),
            version: 1,
            statement: "Offline delivery engine enforces traceability".to_string(),
            origin: OutcomeOrigin::Engineering,
            success_metrics: vec!["100% goals pass close gates".to_string()],
        }],
        journeys: vec![ScopedJourney {
            journey_id: "JRN-01".to_string(),
            title: "Engineer delivers a goal offline".to_string(),
            actors: vec!["engineer".to_string()],
            failure_recovery: "Rebuild SQLite WAL index from canonical .ro/".to_string(),
        }],
        done_means: vec!["All close gates pass".to_string()],
        components: vec!["CMP-01".to_string()],
        contracts: vec!["CON-05".to_string()],
        adrs: vec!["SDEC-08".to_string()],
        nfr_bands: vec![NfrToleranceBand {
            metric: "audit_ms".to_string(),
            target: 10.0,
            soft_warn: 50.0,
            hard_ceiling: 250.0,
        }],
        non_goals: vec!["Cloud sync".to_string()],
    }
}

fn setup_regulated_approver(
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

#[test]
fn full_offline_delivery_lifecycle_traceability_and_close_gates() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_796_220_000);

    let engine = RoEngine::init(
        dir.path(),
        "ro-core",
        Some("repo-ro-core-test".to_string()),
        RepoCapabilities {
            components: vec!["CMP-01".to_string()],
            contracts: vec!["CON-05".to_string()],
        },
        &clock,
    )
    .expect("init engine");

    let approver_ks = setup_regulated_approver(&engine, home.path(), "rodney", "owner");
    let sign_proof = |action: &str, subject: &str, nonce: &str| {
        let digest = compute_action_digest(action, subject, subject.as_bytes());
        let token = sign_person_token(
            &approver_ks,
            "rodney",
            "rodney",
            "owner",
            digest,
            clock.0,
            clock.0 + 300,
            nonce,
        )
        .expect("sign proof");
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token))
    };

    // Area, outcome, idea, plan
    let area = engine
        .area_add("AREA-engine", "Delivery Engine", "Core engine")
        .expect("area_add");
    assert_eq!(area.status, LifecycleStatus::Proposed);
    let (area, area_rcpt) = engine
        .area_confirm(
            "AREA-engine",
            "agent",
            home.path(),
            sign_proof("area.confirm", "AREA-engine", "a1b2c3d4e5f60718293a4b5c6d7e8f01"),
        )
        .expect("area_confirm");
    assert_eq!(area.status, LifecycleStatus::Confirmed);
    assert_eq!(area_rcpt.approver_id, "rodney");

    let outcome = engine
        .outcome_add(
            "O-0001",
            "Offline delivery lifecycle passes gates",
            Some("AREA-engine".to_string()),
            vec!["0 gate bypasses".to_string()],
        )
        .expect("outcome_add");
    assert_eq!(outcome.status, LifecycleStatus::Proposed);
    let (outcome, outcome_rcpt) = engine
        .outcome_confirm(
            "O-0001",
            "agent",
            home.path(),
            sign_proof("outcome.confirm", "O-0001", "a1b2c3d4e5f60718293a4b5c6d7e8f02"),
        )
        .expect("outcome_confirm");
    assert_eq!(outcome.status, LifecycleStatus::Confirmed);
    assert_eq!(outcome_rcpt.approver_id, "rodney");

    let idea = engine
        .idea_capture("IDEA-1", "Offline engine", "Build offline engine", vec!["rust".to_string()])
        .expect("idea_capture");
    assert_eq!(idea.status, IdeaStatus::Active);

    let plan = engine
        .plan_create("PLAN-1", "Engine Plan", Some("IDEA-1".to_string()), "Core plan")
        .expect("plan_create");
    assert_eq!(plan.id, "PLAN-1");
    let (plan, plan_rcpt) = engine
        .plan_approve(
            "PLAN-1",
            "agent",
            home.path(),
            sign_proof("plan.approve", "PLAN-1", "a1b2c3d4e5f60718293a4b5c6d7e8f03"),
        )
        .expect("plan_approve");
    assert_eq!(plan.status, ro_core::types::PlanStatus::Approved);
    assert_eq!(plan_rcpt.approver_id, "rodney");

    // Create a planned goal with DEL-02@v1 handoff intake
    let handoff = sample_handoff("ro-core");
    let goal_view = engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-1".to_string(),
            title: "Build offline engine".to_string(),
            outcome_id: "O-0001".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Planned,
                deliverable_ref: Some("DEL-02@v1".to_string()),
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: Some(handoff),
            criteria: vec!["Close gates enforce traceability".to_string()],
            constraints: vec!["CON-05".to_string()],
            actor: "planner".to_string(),
        })
        .expect("goal_create");
    assert_eq!(goal_view.goal.status, GoalStatus::Active);

    // Handoff intake must have recorded pinned OUT-04 locally in .ro/outcomes/
    let outcomes = engine.outcome_list().expect("outcome_list");
    assert!(
        outcomes.iter().any(|o| o.id == "OUT-04" && o.version == Some(1)),
        "pinned OUT-04@v1 from handoff must be recorded locally"
    );

    // Add governing behavior linked to O-0001
    let behavior = engine
        .behavior_add(
            "B-0001",
            "O-0001",
            "Engine enforces close gates",
            vec!["src/lib.rs".to_string()],
        )
        .expect("behavior_add");
    assert_eq!(behavior.status, BehaviorStatus::Active);

    // Add work item and start it
    let work = engine
        .work_add(
            "GOAL-1",
            "Implement gate check",
            "engineering",
            "implement",
            vec!["src/lib.rs".to_string()],
            "planner",
        )
        .expect("work_add");
    assert_eq!(work.id, "WORK-0001");
    engine.work_start("GOAL-1", "WORK-0001", "coder").expect("work_start");

    // Write source file WITHOUT governs: anchor first -> audit/close must fail!
    fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
    fs::write(dir.path().join("src/lib.rs"), "pub fn gate() {}\n").expect("write src");
    engine
        .work_done(
            "GOAL-1",
            "WORK-0001",
            vec!["src/lib.rs".to_string()],
            "Implemented gate",
            "coder",
        )
        .expect("work_done");

    let audit_missing_anchor = engine.audit("GOAL-1").expect("audit");
    assert!(!audit_missing_anchor.ok, "audit must fail when governs: anchor is missing");
    let close_err = engine.goal_close("GOAL-1", "controller").unwrap_err();
    assert_eq!(close_err.code_str(), "close_gate_refused");

    // Add governs: B-0001 and verifies: B-0001 anchors
    fs::write(
        dir.path().join("src/lib.rs"),
        "// governs: B-0001\npub fn gate() {}\n// verifies: B-0001\n#[test] fn t() {}\n",
    )
    .expect("write anchored src");

    // Add blocking finding -> audit must fail until resolved
    let finding = engine
        .finding_add("GOAL-1", "Missing edge case", FindingSeverity::Blocking, "Blocks close", "reviewer")
        .expect("finding_add");
    assert!(!engine.audit("GOAL-1").expect("audit").ok);
    engine
        .finding_resolve("GOAL-1", &finding.id, "Fixed edge case", "coder")
        .expect("finding_resolve");

    // Audit now passes, but close still refuses until clean targeted test + clean certification exist!
    assert!(engine.audit("GOAL-1").expect("audit").ok);
    let close_no_tests = engine.goal_close("GOAL-1", "controller").unwrap_err();
    assert_eq!(close_no_tests.code_str(), "close_gate_refused");

    // Dirty test run is not enough for close gate
    engine
        .test_record_run("GOAL-1", true, true, Some("abc123".to_string()), "dirty run", "coder")
        .expect("dirty test run");
    assert_eq!(
        engine.goal_close("GOAL-1", "controller").unwrap_err().code_str(),
        "close_gate_refused"
    );

    // Clean test run + clean certification pass -> close succeeds!
    engine
        .test_record_run("GOAL-1", true, false, Some("abc123".to_string()), "clean run", "coder")
        .expect("clean test run");
    engine
        .certify_record(
            "GOAL-1",
            EvidenceVerdict::Pass,
            false,
            Some("abc123".to_string()),
            "certified clean",
            "certifier",
        )
        .expect("certify_record");
    engine
        .evidence_record(
            "GOAL-1",
            "WORK-0001",
            EvidenceKind::Test,
            EvidenceVerdict::Pass,
            "Targeted tests passed",
            "coder",
            Some("abc123".to_string()),
            false,
        )
        .expect("evidence_record");
    record_required_evidence(&engine, "GOAL-1");

    let closed = engine.goal_close("GOAL-1", "controller").expect("goal_close");
    assert_eq!(closed.goal.status, GoalStatus::Satisfied);

    // Accept goal with CON-01 Regulated Ed25519 proof bound to BeforeYouAcceptReport digest
    let pre_accept_report = engine
        .before_you_accept("GOAL-1")
        .expect("before_you_accept");
    let action_digest = compute_action_digest(
        "goal.accept",
        "GOAL-1",
        format!("GOAL-1:{}", pre_accept_report.digest).as_bytes(),
    );
    let token = sign_person_token(
        &approver_ks,
        "rodney",
        "rodney",
        "owner",
        &action_digest,
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        "0123456789abcdef0123456789abcdef",
    )
    .expect("sign person token");

    // Self-approval (actor == approver_id) must be refused
    let self_err = engine
        .goal_accept(
            "GOAL-1",
            "rodney",
            home.path(),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token.clone())),
        )
        .unwrap_err();
    assert_eq!(self_err.code_str(), "approval_self_forbidden");

    // Distinct actor succeeds and records immutable ApprovalReceipt
    let (accepted, receipt) = engine
        .goal_accept(
            "GOAL-1",
            "agent-coordinator",
            home.path(),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token)),
        )
        .expect("goal_accept");
    assert_eq!(accepted.goal.status, GoalStatus::Accepted);
    assert_eq!(accepted.detail.accepted_by.as_deref(), Some("rodney"));
    assert_eq!(
        accepted.detail.acceptance_receipt_id.as_deref(),
        Some(receipt.receipt_id.as_str())
    );

    // Status and next work cleanly
    let status = engine.status(None).expect("status");
    assert_eq!(status.total_goals, 1);
    assert_eq!(status.total_areas, 1);
    assert!(status.total_outcomes >= 2);
}

#[test]
fn sdec08_emergency_hotfix_records_break_glass_event_without_blocking() {
    let dir = TempDir::new().expect("tempdir");
    let clock = TestClock(1_796_220_100);
    let engine = RoEngine::init(
        dir.path(),
        "ro-core",
        Some("repo-hotfix".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    engine
        .outcome_add("O-HOTFIX", "Mitigate outage", None, vec![])
        .expect("outcome_add");
    force_confirm_outcome(dir.path(), "O-HOTFIX");

    let view = engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-HOTFIX-1".to_string(),
            title: "Urgent mitigation".to_string(),
            outcome_id: "O-HOTFIX".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::EmergencyHotfix,
                deliverable_ref: None,
                tracker_ref: Some("INC-404".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: Some("Production outage mitigation".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Outage mitigated".to_string()],
            constraints: vec![],
            actor: "oncall".to_string(),
        })
        .expect("emergency-hotfix must not be blocked");
    assert_eq!(view.goal.status, GoalStatus::Active);

    let events = engine.goal_events("GOAL-HOTFIX-1").expect("events");
    assert!(
        events.iter().any(|e| e.event_type == "emergency_hotfix.break_glass"),
        "expected emergency_hotfix.break_glass audit event, found {:?}",
        events
    );
}

#[test]
fn sdec08_provenance_exercises_tracked_unplanned_and_refuses_invalid_forms() {
    let dir = TempDir::new().expect("tempdir");
    let clock = TestClock(1_796_220_150);
    let engine = RoEngine::init(
        dir.path(),
        "ro-core",
        Some("repo-prov".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    engine
        .outcome_add("O-PROV", "Provenance validation", None, vec![])
        .expect("outcome_add");
    force_confirm_outcome(dir.path(), "O-PROV");

    // tracked-unplanned with tracker_ref succeeds and persists provenance
    let tracked = engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-TRACKED-1".to_string(),
            title: "Tracked unplanned work".to_string(),
            outcome_id: "O-PROV".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("ISSUE-777".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Tracked work recorded".to_string()],
            constraints: vec![],
            actor: "engineer".to_string(),
        })
        .expect("tracked-unplanned with tracker_ref must succeed");
    assert_eq!(
        tracked.goal.provenance.as_ref().map(|p| p.kind),
        Some(GoalProvenanceKind::TrackedUnplanned)
    );
    assert_eq!(
        tracked
            .goal
            .provenance
            .as_ref()
            .and_then(|p| p.tracker_ref.as_deref()),
        Some("ISSUE-777")
    );

    // Negative 1: planned without deliverable_ref must fail with invalid_provenance
    let err_planned = engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-BAD-PLANNED".to_string(),
            title: "Missing deliverable".to_string(),
            outcome_id: "O-PROV".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Planned,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec![],
            constraints: vec![],
            actor: "planner".to_string(),
        })
        .unwrap_err();
    assert_eq!(err_planned.code_str(), "invalid_provenance");

    // Negative 2: tracked-unplanned without tracker_ref must fail with invalid_provenance
    let err_tracked = engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-BAD-TRACKED".to_string(),
            title: "Missing tracker".to_string(),
            outcome_id: "O-PROV".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec![],
            constraints: vec![],
            actor: "planner".to_string(),
        })
        .unwrap_err();
    assert_eq!(err_tracked.code_str(), "invalid_provenance");

    // Negative 3: emergency-hotfix without break_glass_reason must fail with invalid_provenance
    let err_hotfix = engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-BAD-HOTFIX".to_string(),
            title: "Missing break-glass reason".to_string(),
            outcome_id: "O-PROV".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::EmergencyHotfix,
                deliverable_ref: None,
                tracker_ref: Some("INC-1".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec![],
            constraints: vec![],
            actor: "oncall".to_string(),
        })
        .unwrap_err();
    assert_eq!(err_hotfix.code_str(), "invalid_provenance");
}

#[test]
fn handoff_capability_validation_refuses_mismatches() {
    let dir = TempDir::new().expect("tempdir");
    let clock = TestClock(1_796_220_200);
    let engine = RoEngine::init(
        dir.path(),
        "ro-core",
        Some("repo-cap".to_string()),
        RepoCapabilities {
            components: vec!["CMP-01".to_string()],
            contracts: vec!["CON-05".to_string()],
        },
        &clock,
    )
    .expect("init");
    let repo = engine.repo_config().expect("repo");

    // 1. Target repo mismatch
    let wrong_repo = sample_handoff("other-repo");
    assert_eq!(
        validate_handoff_against_repo(&wrong_repo, &repo, dir.path())
            .unwrap_err()
            .code_str(),
        "handoff_capability_mismatch"
    );

    // 2. Component path traversal
    let mut traversal = sample_handoff("ro-core");
    traversal.components = vec!["../escape".to_string()];
    assert_eq!(
        validate_handoff_against_repo(&traversal, &repo, dir.path())
            .unwrap_err()
            .code_str(),
        "handoff_capability_mismatch"
    );

    // 3. Undeclared component
    let mut undeclared = sample_handoff("ro-core");
    undeclared.components = vec!["CMP-99".to_string()];
    assert_eq!(
        validate_handoff_against_repo(&undeclared, &repo, dir.path())
            .unwrap_err()
            .code_str(),
        "handoff_capability_mismatch"
    );

    // 4. Empty success_metrics on pinned OUT-*@vN
    let mut empty_metrics = sample_handoff("ro-core");
    empty_metrics.pinned_outcomes[0].success_metrics.clear();
    assert_eq!(
        validate_handoff_against_repo(&empty_metrics, &repo, dir.path())
            .unwrap_err()
            .code_str(),
        "handoff_capability_mismatch"
    );

    // 5. Invalid NfrToleranceBand ordering
    let mut bad_nfr = sample_handoff("ro-core");
    bad_nfr.nfr_bands[0].hard_ceiling = 5.0; // less than target 10.0 when soft_warn is 50.0
    assert_eq!(
        validate_handoff_against_repo(&bad_nfr, &repo, dir.path())
            .unwrap_err()
            .code_str(),
        "handoff_capability_mismatch"
    );

    // 6. Malformed JSON fails closed
    assert_eq!(
        parse_handoff_json("{\"unknown\": true}").unwrap_err().code_str(),
        "invalid_handoff"
    );
}

#[test]
fn config_pin_and_verify_enforces_con01_and_con04() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_796_220_300);
    let engine = RoEngine::init(
        dir.path(),
        "ro-core",
        Some("repo-pin".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");

    let tests_cfg = dir.path().join(".ro/tests.json");
    fs::write(&tests_cfg, r#"{"schema_version":"1.0","entries":[]}"#).expect("write tests.json");

    // Unpinned config must be refused with config_unapproved
    assert_eq!(
        engine
            .config_verify(ConfigKind::Tests, ".ro/tests.json")
            .unwrap_err()
            .code_str(),
        "config_unapproved"
    );

    // Pin with CON-01 Regulated proof
    let ks = setup_regulated_approver(&engine, home.path(), "rodney", "owner");
    let raw_bytes = fs::read(&tests_cfg).expect("read tests.json");
    let sha = ro_exec::config_pin::compute_sha256_digest(&raw_bytes);
    let action_digest = compute_action_digest("config.pin", "tests", sha.as_bytes());
    let token = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "owner",
        &action_digest,
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        "abcdef0123456789abcdef0123456789",
    )
    .expect("sign person token");

    let (pin, _receipt) = engine
        .config_pin(
            ConfigKind::Tests,
            ".ro/tests.json",
            "agent",
            home.path(),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token)),
        )
        .expect("config_pin");
    assert_eq!(pin.sha256, sha);

    // Verify succeeds now
    let verified = engine
        .config_verify(ConfigKind::Tests, ".ro/tests.json")
        .expect("config_verify");
    assert_eq!(verified.sha256, sha);

    // Mutate file -> config_digest_mismatch
    fs::write(&tests_cfg, r#"{"schema_version":"1.0","entries":[{"tampered":true}]}"#)
        .expect("tamper");
    assert_eq!(
        engine
            .config_verify(ConfigKind::Tests, ".ro/tests.json")
            .unwrap_err()
            .code_str(),
        "config_digest_mismatch"
    );
}

#[test]
fn migrate_from_gdd_imports_vendored_snapshot_and_fails_closed_on_unknown_or_corrupt() {
    let fixture_gdd = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../ro-integration-tests/fixtures/gdd-v2-167f238/.gdd");
    assert!(fixture_gdd.is_dir(), "vendored gdd-v2 fixture must exist");

    // Copy fixture into TempDir so we can assert .gdd/ is byte-for-byte untouched
    let dir = TempDir::new().expect("tempdir");
    let gdd_copy = dir.path().join(".gdd");
    copy_dir_recursive(&fixture_gdd, &gdd_copy);
    // Add OS metadata entry to confirm it is ignored cleanly
    fs::write(gdd_copy.join(".DS_Store"), b"mac-meta").expect("write .DS_Store");
    let gdd_before = snapshot_dir_bytes(&gdd_copy, &[]);

    let clock = TestClock(1_796_220_400);
    let report = RoEngine::migrate_from_gdd(dir.path(), None, &clock)
        .expect("migrate_from_gdd should succeed on vendored snapshot");

    // Assert .gdd/ is byte-for-byte unchanged after migration
    let gdd_after = snapshot_dir_bytes(&gdd_copy, &[]);
    assert_eq!(
        gdd_before, gdd_after,
        ".gdd/ must remain byte-for-byte unchanged after migrate_from_gdd"
    );

    assert!(report.areas_imported > 0);
    assert!(report.outcomes_imported > 0);
    assert!(report.behaviors_imported > 0);
    assert!(report.goals_imported > 0);
    assert!(report.events_imported > 0);
    assert!(report.skipped_deferred.contains(&"releases".to_string()));
    assert!(report.skipped_deferred.contains(&"usage".to_string()));
    assert!(report.skipped_deferred.contains(&"prices.json".to_string()));
    assert!(report.ignored_os_metadata.contains(&".DS_Store".to_string()));

    // Verify .ro/ opens cleanly and SQLite WAL ro-index has imported goals, behaviors, and events
    let engine = RoEngine::open(dir.path(), &clock).expect("open migrated repo");
    assert_eq!(
        engine
            .store()
            .index()
            .query_goals(&GoalFilter::default())
            .expect("query goals")
            .len(),
        report.goals_imported
    );
    assert_eq!(
        engine
            .store()
            .index()
            .query_behaviors(&BehaviorFilter::default())
            .expect("query behaviors")
            .len(),
        report.behaviors_imported
    );
    assert_eq!(
        engine
            .store()
            .index()
            .query_events(&EventFilter::default())
            .expect("query events")
            .len(),
        report.events_imported
    );

    // Negative 1: unrecognized top-level .gdd/ entry must fail closed with migration_source_invalid
    // and must NOT create .ro/
    let bad_dir = TempDir::new().expect("bad_dir");
    let bad_gdd = bad_dir.path().join(".gdd");
    copy_dir_recursive(&fixture_gdd, &bad_gdd);
    fs::write(bad_gdd.join("mystery-unrecognized.json"), b"{}").expect("write unknown entry");

    let err = RoEngine::migrate_from_gdd(bad_dir.path(), None, &clock).unwrap_err();
    assert_eq!(err.code_str(), "migration_source_invalid");
    assert!(
        !bad_dir.path().join(".ro").exists(),
        ".ro/ must not be created when migration fails closed"
    );

    // Negative 2: malformed imported record must fail closed with migration_source_invalid
    let corrupt_dir = TempDir::new().expect("corrupt_dir");
    let corrupt_gdd = corrupt_dir.path().join(".gdd");
    copy_dir_recursive(&fixture_gdd, &corrupt_gdd);
    fs::write(corrupt_gdd.join("models.json"), b"{not valid json").expect("corrupt models.json");

    let err2 = RoEngine::migrate_from_gdd(corrupt_dir.path(), None, &clock).unwrap_err();
    assert_eq!(err2.code_str(), "migration_source_invalid");
    assert!(!corrupt_dir.path().join(".ro").exists());

    // Negative 3 (FIND-0003): unrecognized status strings and missing behavior outcome link
    // must fail closed with migration_source_invalid (never coerced to Proposed/Active/Ready)
    let bad_area_dir = TempDir::new().expect("bad_area");
    copy_dir_recursive(&fixture_gdd, &bad_area_dir.path().join(".gdd"));
    fs::write(
        bad_area_dir.path().join(".gdd/areas/AREA-bad.json"),
        r#"{"id":"AREA-bad","name":"Bad","status":"Confirmed"}"#,
    )
    .expect("write bad area");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_area_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );
    assert!(!bad_area_dir.path().join(".ro").exists());

    let bad_outcome_dir = TempDir::new().expect("bad_outcome");
    copy_dir_recursive(&fixture_gdd, &bad_outcome_dir.path().join(".gdd"));
    fs::write(
        bad_outcome_dir.path().join(".gdd/outcomes/O-bad.json"),
        r#"{"id":"O-bad","statement":"Bad","status":"bogus_status"}"#,
    )
    .expect("write bad outcome");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_outcome_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_beh_status_dir = TempDir::new().expect("bad_beh_status");
    copy_dir_recursive(&fixture_gdd, &bad_beh_status_dir.path().join(".gdd"));
    fs::write(
        bad_beh_status_dir.path().join(".gdd/behaviors/B-badstat.json"),
        r#"{"id":"B-badstat","statement":"Bad","outcome_id":"O-1","status":"Retired"}"#,
    )
    .expect("write bad behavior status");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_beh_status_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_beh_outcome_dir = TempDir::new().expect("bad_beh_outcome");
    copy_dir_recursive(&fixture_gdd, &bad_beh_outcome_dir.path().join(".gdd"));
    fs::write(
        bad_beh_outcome_dir.path().join(".gdd/behaviors/B-noout.json"),
        r#"{"id":"B-noout","statement":"Missing outcome link","status":"active"}"#,
    )
    .expect("write behavior without outcome_id");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_beh_outcome_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_goal_status_dir = TempDir::new().expect("bad_goal_status");
    copy_dir_recursive(&fixture_gdd, &bad_goal_status_dir.path().join(".gdd"));
    let bad_goal_dir = bad_goal_status_dir.path().join(".gdd/goals/GOAL-BAD");
    fs::create_dir_all(&bad_goal_dir).expect("mkdir bad goal");
    fs::write(
        bad_goal_dir.join("graph.json"),
        r#"{"goal_id":"GOAL-BAD","nodes":[{"id":"GOAL-BAD","type":"goal","title":"Bad","status":"Active"}]}"#,
    )
    .expect("write bad goal status");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_goal_status_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_work_status_dir = TempDir::new().expect("bad_work_status");
    copy_dir_recursive(&fixture_gdd, &bad_work_status_dir.path().join(".gdd"));
    let bad_work_dir = bad_work_status_dir.path().join(".gdd/goals/GOAL-BADWORK");
    fs::create_dir_all(&bad_work_dir).expect("mkdir bad work goal");
    fs::write(
        bad_work_dir.join("graph.json"),
        r#"{"goal_id":"GOAL-BADWORK","nodes":[{"id":"GOAL-BADWORK","type":"goal","title":"Ok","status":"active"},{"id":"WORK-1","type":"work_item","title":"Bad work","status":"typo_status"}]}"#,
    )
    .expect("write bad work status");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_work_status_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    // Determinism check (FIND-0004c): running migrate_from_gdd twice at different wall-clock times
    // (including records with missing created_at/updated_at timestamps) must produce byte-for-byte
    // identical canonical .ro/ outputs.
    let det_parent_1 = TempDir::new().expect("det1");
    let det_parent_2 = TempDir::new().expect("det2");
    let ws1 = det_parent_1.path().join("same-repo");
    let ws2 = det_parent_2.path().join("same-repo");
    copy_dir_recursive(&fixture_gdd, &ws1.join(".gdd"));
    copy_dir_recursive(&fixture_gdd, &ws2.join(".gdd"));
    // Add a record with omitted created_at/updated_at to prove missing timestamps are deterministic
    let no_ts_area = r#"{"id":"AREA-nots","name":"No Timestamp Area","status":"confirmed"}"#;
    fs::write(ws1.join(".gdd/areas/AREA-nots.json"), no_ts_area).expect("write area 1");
    fs::write(ws2.join(".gdd/areas/AREA-nots.json"), no_ts_area).expect("write area 2");

    let clock_a = TestClock(1_796_220_400);
    let clock_b = TestClock(1_796_299_999);
    RoEngine::migrate_from_gdd(&ws1, None, &clock_a).expect("migrate run 1");
    RoEngine::migrate_from_gdd(&ws2, None, &clock_b).expect("migrate run 2");

    let ro_tree_1 = snapshot_dir_bytes(
        &ws1.join(".ro"),
        &["index.sqlite", "index.sqlite-wal", "index.sqlite-shm", ".lock"],
    );
    let ro_tree_2 = snapshot_dir_bytes(
        &ws2.join(".ro"),
        &["index.sqlite", "index.sqlite-wal", "index.sqlite-shm", ".lock"],
    );
    assert_eq!(
        ro_tree_1, ro_tree_2,
        "two migrate_from_gdd runs at different clocks must produce byte-for-byte identical canonical .ro/ files"
    );

    // FIND-0007: GDD 32.1.3 stores a goal's outcome link in goal.json (`"outcomes": ["O-..."]`).
    // Verify migrate_from_gdd reads goal.json outcomes so imported goals preserve outcome_id and
    // pass the audit outcome-link check, and fails closed with migration_source_invalid when an
    // active goal has no outcome link or malformed goal.json outcomes.
    let goal_link_dir = TempDir::new().expect("goal_link");
    copy_dir_recursive(&fixture_gdd, &goal_link_dir.path().join(".gdd"));
    fs::write(
        goal_link_dir.path().join(".gdd/outcomes/O-linked01.json"),
        r#"{"id":"O-linked01","statement":"Linked outcome","status":"confirmed","area_id":"AREA-1"}"#,
    )
    .expect("write outcome");
    let linked_goal_dir = goal_link_dir.path().join(".gdd/goals/GOAL-LINKED-1");
    fs::create_dir_all(&linked_goal_dir).expect("mkdir linked goal");
    fs::write(
        linked_goal_dir.join("goal.json"),
        r#"{"schema_version":"1.0","id":"GOAL-LINKED-1","title":"Linked Goal","status":"active","outcomes":["O-linked01"]}"#,
    )
    .expect("write goal.json");
    fs::write(
        linked_goal_dir.join("graph.json"),
        r#"{"goal_id":"GOAL-LINKED-1","nodes":[{"id":"GOAL-LINKED-1","type":"goal","title":"Linked Goal","status":"active"}]}"#,
    )
    .expect("write graph.json");
    RoEngine::migrate_from_gdd(goal_link_dir.path(), None, &clock)
        .expect("migrate goal with goal.json outcomes");
    let linked_engine = RoEngine::open(goal_link_dir.path(), &clock).expect("open migrated repo");
    let imported_goal = linked_engine
        .store()
        .read_goal("GOAL-LINKED-1")
        .expect("read imported GOAL-LINKED-1");
    assert_eq!(
        imported_goal.outcome_id, "O-linked01",
        "migrate_from_gdd must import outcome_id from goal.json outcomes[]"
    );
    let audit = linked_engine.audit("GOAL-LINKED-1").expect("audit migrated goal");
    assert!(
        !audit
            .issues
            .iter()
            .any(|i| i.contains("does not link to a recorded outcome")),
        "migrated goal with goal.json outcomes must pass outcome-link audit: {:?}",
        audit.issues
    );

    // Active goal missing outcome link in both goal.json and graph.json must fail closed
    let missing_goal_out_dir = TempDir::new().expect("missing_goal_out");
    copy_dir_recursive(&fixture_gdd, &missing_goal_out_dir.path().join(".gdd"));
    let orphan_goal_dir = missing_goal_out_dir.path().join(".gdd/goals/GOAL-ORPHAN");
    fs::create_dir_all(&orphan_goal_dir).expect("mkdir orphan goal");
    fs::write(
        orphan_goal_dir.join("goal.json"),
        r#"{"schema_version":"1.0","id":"GOAL-ORPHAN","title":"Orphan Goal","status":"active"}"#,
    )
    .expect("write orphan goal.json");
    fs::write(
        orphan_goal_dir.join("graph.json"),
        r#"{"goal_id":"GOAL-ORPHAN","nodes":[{"id":"GOAL-ORPHAN","type":"goal","title":"Orphan Goal","status":"active"}]}"#,
    )
    .expect("write orphan graph.json");
    assert_eq!(
        RoEngine::migrate_from_gdd(missing_goal_out_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );
    assert!(!missing_goal_out_dir.path().join(".ro").exists());

    // Goal with explicitly empty `"outcomes": []` in goal.json must fail closed
    let empty_outcomes_dir = TempDir::new().expect("empty_outcomes");
    copy_dir_recursive(&fixture_gdd, &empty_outcomes_dir.path().join(".gdd"));
    let empty_goal_dir = empty_outcomes_dir.path().join(".gdd/goals/GOAL-EMPTY-OUT");
    fs::create_dir_all(&empty_goal_dir).expect("mkdir empty outcomes goal");
    fs::write(
        empty_goal_dir.join("goal.json"),
        r#"{"schema_version":"1.0","id":"GOAL-EMPTY-OUT","title":"Empty Outcomes","status":"active","outcomes":[]}"#,
    )
    .expect("write empty outcomes goal.json");
    fs::write(
        empty_goal_dir.join("graph.json"),
        r#"{"goal_id":"GOAL-EMPTY-OUT","nodes":[{"id":"GOAL-EMPTY-OUT","type":"goal","title":"Empty Outcomes","status":"active"}]}"#,
    )
    .expect("write empty outcomes graph.json");
    assert_eq!(
        RoEngine::migrate_from_gdd(empty_outcomes_dir.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );
}

#[test]
fn migrate_from_gdd_imports_idea_directories_maps_validate_errors_and_checks_plan_status() {
    let fixture_gdd = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../ro-integration-tests/fixtures/gdd-v2-167f238/.gdd");
    let clock = TestClock(1_796_220_400);

    // 1. Real GDD 32.1.3 `.gdd/ideas/<IDEA-ID>/idea.json` directory is imported (not silently dropped)
    //    and JSON plan `status` ("draft") is preserved.
    let ok_dir = TempDir::new().expect("ok_dir");
    copy_dir_recursive(&fixture_gdd, &ok_dir.path().join(".gdd"));
    let idea_dir = ok_dir.path().join(".gdd/ideas/IDEA-2026-12-sample");
    fs::create_dir_all(&idea_dir).expect("mkdir idea dir");
    fs::write(
        idea_dir.join("idea.json"),
        r#"{
            "schema_version": "1.0",
            "id": "IDEA-2026-12-sample",
            "title": "Sample 32.1.3 Idea",
            "status": "open",
            "need": "Preserve directory-layout ideas during migration",
            "tags": ["migration", "gdd-32"]
        }"#,
    )
    .expect("write idea.json");
    fs::write(
        ok_dir.path().join(".gdd/plans/PLAN-draft.json"),
        r#"{"id":"PLAN-draft","title":"Draft Plan","status":"draft","summary":"In progress"}"#,
    )
    .expect("write draft plan");

    let report = RoEngine::migrate_from_gdd(ok_dir.path(), None, &clock)
        .expect("migrate_from_gdd should import directory-layout idea and draft JSON plan");
    assert_eq!(
        report.ideas_imported, 1,
        "directory-layout .gdd/ideas/<ID>/idea.json must be imported"
    );
    let imported_idea_raw = fs::read_to_string(
        ok_dir.path().join(".ro/ideas/IDEA-2026-12-sample.json"),
    )
    .expect("read imported idea");
    let imported_idea: serde_json::Value =
        serde_json::from_str(&imported_idea_raw).expect("parse imported idea");
    assert_eq!(imported_idea["id"], "IDEA-2026-12-sample");
    assert_eq!(imported_idea["title"], "Sample 32.1.3 Idea");
    assert_eq!(imported_idea["status"], "active");
    assert_eq!(
        imported_idea["description"],
        "Preserve directory-layout ideas during migration"
    );
    let imported_plan_raw = fs::read_to_string(ok_dir.path().join(".ro/plans/PLAN-draft.json"))
        .expect("read imported draft plan");
    let imported_plan: serde_json::Value =
        serde_json::from_str(&imported_plan_raw).expect("parse imported draft plan");
    assert_eq!(imported_plan["status"], "draft");

    // 2. Malformed `.gdd/ideas/<ID>/idea.json` must fail closed with migration_source_invalid
    let bad_idea_json = TempDir::new().expect("bad_idea_json");
    copy_dir_recursive(&fixture_gdd, &bad_idea_json.path().join(".gdd"));
    let bad_idea_dir = bad_idea_json.path().join(".gdd/ideas/IDEA-corrupt");
    fs::create_dir_all(&bad_idea_dir).expect("mkdir bad idea dir");
    fs::write(bad_idea_dir.join("idea.json"), b"{not valid json").expect("write corrupt idea");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_idea_json.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );
    assert!(!bad_idea_json.path().join(".ro").exists());

    // 3. Idea directory missing `idea.json` must fail closed with migration_source_invalid
    let missing_idea_json = TempDir::new().expect("missing_idea_json");
    copy_dir_recursive(&fixture_gdd, &missing_idea_json.path().join(".gdd"));
    fs::create_dir_all(missing_idea_json.path().join(".gdd/ideas/IDEA-empty"))
        .expect("mkdir empty idea dir");
    assert_eq!(
        RoEngine::migrate_from_gdd(missing_idea_json.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );
    assert!(!missing_idea_json.path().join(".ro").exists());

    // 4. `validate()` failures in area, outcome, idea, and plan must map to migration_source_invalid
    let bad_area_id = TempDir::new().expect("bad_area_id");
    copy_dir_recursive(&fixture_gdd, &bad_area_id.path().join(".gdd"));
    fs::write(
        bad_area_id.path().join(".gdd/areas/AREA-bad.json"),
        r#"{"id":"../bad","name":"Bad","status":"confirmed"}"#,
    )
    .expect("write bad area id");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_area_id.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );
    assert!(!bad_area_id.path().join(".ro").exists());

    let bad_outcome_id = TempDir::new().expect("bad_outcome_id");
    copy_dir_recursive(&fixture_gdd, &bad_outcome_id.path().join(".gdd"));
    fs::write(
        bad_outcome_id.path().join(".gdd/outcomes/O-bad.json"),
        r#"{"id":"../bad","statement":"Bad","status":"confirmed"}"#,
    )
    .expect("write bad outcome id");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_outcome_id.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_idea_id = TempDir::new().expect("bad_idea_id");
    copy_dir_recursive(&fixture_gdd, &bad_idea_id.path().join(".gdd"));
    let bad_idea_id_dir = bad_idea_id.path().join(".gdd/ideas/IDEA-badid");
    fs::create_dir_all(&bad_idea_id_dir).expect("mkdir bad idea id dir");
    fs::write(
        bad_idea_id_dir.join("idea.json"),
        r#"{"id":"../bad","title":"Bad","status":"open"}"#,
    )
    .expect("write bad idea id");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_idea_id.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_plan_id = TempDir::new().expect("bad_plan_id");
    copy_dir_recursive(&fixture_gdd, &bad_plan_id.path().join(".gdd"));
    fs::write(
        bad_plan_id.path().join(".gdd/plans/PLAN-bad.json"),
        r#"{"id":"../bad","title":"Bad","status":"approved"}"#,
    )
    .expect("write bad plan id");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_plan_id.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_plan_title = TempDir::new().expect("bad_plan_title");
    copy_dir_recursive(&fixture_gdd, &bad_plan_title.path().join(".gdd"));
    fs::write(
        bad_plan_title.path().join(".gdd/plans/PLAN-empty-title.json"),
        r#"{"id":"PLAN-empty-title","title":"   ","status":"approved"}"#,
    )
    .expect("write empty plan title");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_plan_title.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    // 5. Invalid `status` in JSON plan must fail closed with migration_source_invalid
    let bad_plan_status = TempDir::new().expect("bad_plan_status");
    copy_dir_recursive(&fixture_gdd, &bad_plan_status.path().join(".gdd"));
    fs::write(
        bad_plan_status.path().join(".gdd/plans/PLAN-badstat.json"),
        r#"{"id":"PLAN-badstat","title":"Bad Status Plan","status":"bogus_status"}"#,
    )
    .expect("write bad plan status");
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_plan_status.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );
    assert!(!bad_plan_status.path().join(".ro").exists());
}

#[test]
fn traceability_anchor_scanner_and_closed_enum_parsers_handle_unrecognized_forms() {
    let anchors = scan_anchors_in_text(
        "// governs: B-0001, B-0002\n/* verifies: B-0003 */\n<!-- governs: B-0004 -->\n",
    );
    assert!(anchors.governs.contains("B-0001"));
    assert!(anchors.governs.contains("B-0002"));
    assert!(anchors.governs.contains("B-0004"));
    assert!(anchors.verifies.contains("B-0003"));

    assert!(path_matches_pattern("crates/ro-core/src/lib.rs", "crates/ro-core/**"));
    assert!(path_matches_pattern("src/lib.rs", "src/lib.rs"));
    assert!(!path_matches_pattern("crates/ro-cli/src/main.rs", "crates/ro-core/**"));

    // Rule 17: unrecognized enum forms must fail closed with invalid_argument
    assert_eq!(
        LifecycleStatus::parse("bogus").unwrap_err().code_str(),
        "invalid_argument"
    );
    assert_eq!(
        IdeaStatus::parse("bogus").unwrap_err().code_str(),
        "invalid_argument"
    );
    assert_eq!(
        EvidenceKind::parse("bogus").unwrap_err().code_str(),
        "invalid_argument"
    );
    assert_eq!(
        EvidenceVerdict::parse("bogus").unwrap_err().code_str(),
        "invalid_argument"
    );
    assert_eq!(
        FindingSeverity::parse("bogus").unwrap_err().code_str(),
        "invalid_argument"
    );

    // JSON error helper produces structured ok:false envelope
    let err_json = EvidenceKind::parse("bogus").unwrap_err().to_json_error();
    assert_eq!(err_json["ok"], json!(false));
    assert_eq!(err_json["error"]["code"], json!("invalid_argument"));
}

// verifies: B-21f4df25
#[test]
fn find0009_engine_solo_tty_reader_and_regulated_area_outcome_plan_gates() {
    use ro_authority::error::AuthorityError;
    use ro_authority::tty::{ConinConfirmationReader, ConinConsoleBackend};
    use suite_contracts::approval::ApprovalProofKind;

    struct MockConsole {
        interactive: bool,
        reply: String,
    }
    impl ConinConsoleBackend for MockConsole {
        fn is_interactive_console(&self) -> bool {
            self.interactive
        }
        fn prompt_and_read_line(&self, _prompt: &str) -> Result<String, AuthorityError> {
            Ok(self.reply.clone())
        }
    }

    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_796_225_000);

    let solo_reader = ConinConfirmationReader::new(MockConsole {
        interactive: true,
        reply: "yes\n".to_string(),
    });
    let engine = RoEngine::init(
        dir.path(),
        "ro-core-find0009",
        Some("repo-find0009".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init")
    .with_tty_reader(&solo_reader);

    engine
        .area_add("AREA-1", "Area 1", "desc")
        .expect("area_add");
    engine
        .outcome_add("O-1", "Outcome 1", Some("AREA-1".to_string()), vec![])
        .expect("outcome_add");
    engine
        .plan_create("PLAN-1", "Plan 1", None, "summary")
        .expect("plan_create");

    // Solo mode with interactive TTY reader confirms and records ApprovalReceipt
    let (area, rcpt) = engine
        .area_confirm(
            "AREA-1",
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("solo tty area_confirm");
    assert_eq!(area.status, LifecycleStatus::Confirmed);
    assert_eq!(rcpt.proof_kind, ApprovalProofKind::TtyInteractiveAck);

    // Enable Regulated mode: InteractiveTty must now be refused for outcome_confirm and plan_approve
    let ks = setup_regulated_approver(&engine, home.path(), "rodney", "lead");
    let outcome_err = engine
        .outcome_confirm(
            "O-1",
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err();
    assert_eq!(outcome_err.code_str(), "approval_out_of_band_required");

    let plan_err = engine
        .plan_approve(
            "PLAN-1",
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err();
    assert_eq!(plan_err.code_str(), "approval_out_of_band_required");

    // Valid Ed25519 tokens succeed in Regulated mode
    let out_digest = compute_action_digest("outcome.confirm", "O-1", b"O-1");
    let out_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        out_digest,
        clock.0,
        clock.0 + 300,
        "b1b2c3d4e5f60718293a4b5c6d7e8f01",
    )
    .expect("sign outcome");
    let (out_rec, out_rcpt) = engine
        .outcome_confirm(
            "O-1",
            "agent",
            home.path(),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(out_tok)),
        )
        .expect("regulated outcome_confirm");
    assert_eq!(out_rec.status, LifecycleStatus::Confirmed);
    assert_eq!(out_rcpt.proof_kind, ApprovalProofKind::PersonSignedToken);

    let plan_digest = compute_action_digest("plan.approve", "PLAN-1", b"PLAN-1");
    let plan_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        plan_digest,
        clock.0,
        clock.0 + 300,
        "b1b2c3d4e5f60718293a4b5c6d7e8f02",
    )
    .expect("sign plan");
    let (plan_rec, plan_rcpt) = engine
        .plan_approve(
            "PLAN-1",
            "agent",
            home.path(),
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(plan_tok)),
        )
        .expect("regulated plan_approve");
    assert_eq!(plan_rec.status, ro_core::types::PlanStatus::Approved);
    assert_eq!(plan_rcpt.proof_kind, ApprovalProofKind::PersonSignedToken);
}

// verifies: B-21f4df25
#[test]
fn find0010_audit_scans_verifies_anchors_in_separate_test_files() {
    let dir = TempDir::new().expect("tempdir");
    let clock = TestClock(1_796_226_000);
    let tty = OkTtyReader;
    let engine = RoEngine::init(
        dir.path(),
        "ro-core-find0010",
        Some("repo-find0010".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init")
    .with_tty_reader(&tty);

    engine
        .area_add("AREA-1", "Area 1", "desc")
        .expect("area_add");
    engine
        .outcome_add("O-1", "Outcome 1", Some("AREA-1".to_string()), vec![])
        .expect("outcome_add");
    engine
        .outcome_confirm(
            "O-1",
            "agent",
            dir.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("outcome_confirm");
    engine
        .behavior_add(
            "B-1",
            "O-1",
            "Separate test file verifies behavior",
            vec!["src/lib.rs".to_string()],
        )
        .expect("behavior_add");

    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-1".to_string(),
            title: "Goal 1".to_string(),
            outcome_id: "O-1".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("TRACK-10".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Separate test file verifies B-1".to_string()],
            constraints: vec![],
            actor: "planner".to_string(),
        })
        .expect("goal_create");

    let work = engine
        .work_add(
            "GOAL-1",
            "Implement and test B-1",
            "engineering",
            "implement",
            vec!["src/lib.rs".to_string(), "tests/lib_test.rs".to_string()],
            "planner",
        )
        .expect("work_add");
    engine
        .work_start("GOAL-1", &work.id, "coder")
        .expect("work_start");

    fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
    fs::create_dir_all(dir.path().join("tests")).expect("mkdir tests");
    fs::create_dir_all(dir.path().join("assets")).expect("mkdir assets");
    fs::write(
        dir.path().join("src/lib.rs"),
        "// governs: B-1\npub fn lib_fn() -> u32 { 1 }\n",
    )
    .expect("write src/lib.rs");
    fs::write(
        dir.path().join("tests/lib_test.rs"),
        "// verifies: B-1\n#[test] fn it_works() {}\n",
    )
    .expect("write tests/lib_test.rs");
    fs::write(
        dir.path().join("assets/blob.bin"),
        [0xff_u8, 0xfe, 0x00, 0x80],
    )
    .expect("write binary asset");

    engine
        .work_done(
            "GOAL-1",
            &work.id,
            vec![
                "src/lib.rs".to_string(),
                "tests/lib_test.rs".to_string(),
                "assets/blob.bin".to_string(),
            ],
            "implemented and tested B-1",
            "coder",
        )
        .expect("work_done");

    let audit = engine.audit("GOAL-1").expect("audit");
    assert!(
        audit.ok,
        "audit must pass when verifies: B-1 is in separate test file; issues: {:?}",
        audit.issues
    );
    assert_eq!(audit.governed_behaviors, vec!["B-1".to_string()]);
    assert_eq!(audit.verified_behaviors, vec!["B-1".to_string()]);
    assert!(audit.checked_paths.contains(&"src/lib.rs".to_string()));
    assert!(audit.checked_paths.contains(&"tests/lib_test.rs".to_string()));

    // Removing the verifies anchor from tests/lib_test.rs must cause audit to fail again.
    fs::write(
        dir.path().join("tests/lib_test.rs"),
        "#[test] fn it_works() {}\n",
    )
    .expect("overwrite tests/lib_test.rs");
    let audit_missing = engine.audit("GOAL-1").expect("audit_missing");
    assert!(!audit_missing.ok);
    assert!(audit_missing
        .issues
        .iter()
        .any(|i| i.contains("missing a `verifies: B-1`")));
}

// verifies: B-21f4df25
#[test]
fn find0010_extract_anchor_ids_does_not_bleed_across_markers_or_comments() {
    let same_line = scan_anchors_in_text("// governs: B-1 verifies: B-2\n");
    assert_eq!(
        same_line.governs.iter().cloned().collect::<Vec<_>>(),
        vec!["B-1".to_string()]
    );
    assert_eq!(
        same_line.verifies.iter().cloned().collect::<Vec<_>>(),
        vec!["B-2".to_string()]
    );

    let reversed = scan_anchors_in_text("// verifies: B-2 governs: B-1\n");
    assert_eq!(
        reversed.governs.iter().cloned().collect::<Vec<_>>(),
        vec!["B-1".to_string()]
    );
    assert_eq!(
        reversed.verifies.iter().cloned().collect::<Vec<_>>(),
        vec!["B-2".to_string()]
    );

    let semicolon_multi = scan_anchors_in_text("// governs: B-1, B-2; verifies: B-3, B-4\n");
    assert_eq!(
        semicolon_multi.governs.iter().cloned().collect::<Vec<_>>(),
        vec!["B-1".to_string(), "B-2".to_string()]
    );
    assert_eq!(
        semicolon_multi.verifies.iter().cloned().collect::<Vec<_>>(),
        vec!["B-3".to_string(), "B-4".to_string()]
    );

    let tight_block_comment = scan_anchors_in_text("/* governs: B-1*/ /* verifies: B-2 */\n");
    assert_eq!(
        tight_block_comment.governs.iter().cloned().collect::<Vec<_>>(),
        vec!["B-1".to_string()]
    );
    assert_eq!(
        tight_block_comment.verifies.iter().cloned().collect::<Vec<_>>(),
        vec!["B-2".to_string()]
    );

    let tight_html_comment = scan_anchors_in_text("<!-- governs: B-1--> <!-- verifies: B-2 -->\n");
    assert_eq!(
        tight_html_comment.governs.iter().cloned().collect::<Vec<_>>(),
        vec!["B-1".to_string()]
    );
    assert_eq!(
        tight_html_comment.verifies.iter().cloned().collect::<Vec<_>>(),
        vec!["B-2".to_string()]
    );

    let prose_after = scan_anchors_in_text("// governs: B-1 (see also B-999)\n");
    assert_eq!(
        prose_after.governs.iter().cloned().collect::<Vec<_>>(),
        vec!["B-1".to_string()]
    );
    assert!(prose_after.verifies.is_empty());

    let prefixed_word = scan_anchors_in_text("// custom_governs: B-999\n");
    assert!(prefixed_word.governs.is_empty());
    assert!(prefixed_word.verifies.is_empty());
}

// verifies: B-21f4df25
#[test]
fn goal_close_and_next_require_latest_clean_non_stale_test_run_and_cert() {
    let dir = TempDir::new().expect("tempdir");
    let clock = TestClock(1_796_220_930);
    let tty = OkTtyReader;
    let engine = RoEngine::init(
        dir.path(),
        "close-gate-latest-test",
        None,
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init")
    .with_tty_reader(&tty);
    engine
        .area_add("AREA-core", "Core", "Core engine")
        .expect("area_add");
    engine
        .outcome_add(
            "O-1",
            "Close gate requires latest clean non-stale test run",
            Some("AREA-core".to_string()),
            vec!["latest test run is clean and non-stale".to_string()],
        )
        .expect("outcome_add");
    engine
        .outcome_confirm(
            "O-1",
            "agent",
            dir.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("outcome_confirm");
    engine
        .behavior_add(
            "B-1",
            "O-1",
            "Latest test run and certification must be clean and non-stale",
            vec!["src/**".to_string()],
        )
        .expect("behavior_add");
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-1".to_string(),
            title: "Verify latest test run close gate".to_string(),
            outcome_id: "O-1".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("ISSUE-1".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Close gate requires latest clean non-stale test run".to_string()],
            constraints: Vec::new(),
            actor: "planner".to_string(),
        })
        .expect("goal_create");

    fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
    fs::write(
        dir.path().join("src/lib.rs"),
        "// governs: B-1\npub fn f() {}\n// verifies: B-1\n#[test] fn t() {}\n",
    )
    .expect("write src/lib.rs");

    engine
        .work_add("GOAL-1", "First item", "implement", "core", vec!["src/lib.rs".to_string()], "planner")
        .expect("work_add WORK-0001");
    engine.work_start("GOAL-1", "WORK-0001", "coder").expect("work_start WORK-0001");
    engine
        .work_done("GOAL-1", "WORK-0001", vec!["src/lib.rs".to_string()], "Done 1", "coder")
        .expect("work_done WORK-0001");

    // Record a clean passing test run and clean passing certification.
    record_required_evidence(&engine, "GOAL-1");
    engine
        .test_record_run("GOAL-1", true, false, Some("sha1".to_string()), "clean pass 1", "coder")
        .expect("clean pass 1");
    engine
        .certify_record(
            "GOAL-1",
            EvidenceVerdict::Pass,
            false,
            Some("sha1".to_string()),
            "clean cert 1",
            "certifier",
        )
        .expect("clean cert 1");
    assert_eq!(engine.next(Some("GOAL-1")).expect("next ready to close").action, "close_goal");

    // 1. A subsequent failing test run must invalidate the earlier passing clean run.
    engine
        .test_record_run("GOAL-1", false, false, Some("sha1".to_string()), "failing run", "coder")
        .expect("failing run");
    assert_eq!(
        engine.next(Some("GOAL-1")).expect("next after failing test run").action,
        "run_tests",
        "next must require run_tests when latest test run failed"
    );
    let err_after_fail = engine
        .goal_close("GOAL-1", "controller")
        .expect_err("goal_close must refuse when latest test run failed");
    assert_eq!(err_after_fail.code_str(), "close_gate_refused");

    // 2. A subsequent dirty passing test run must also invalidate the earlier clean pass.
    engine
        .test_record_run("GOAL-1", true, true, Some("sha1".to_string()), "dirty pass", "coder")
        .expect("dirty pass");
    assert_eq!(
        engine.next(Some("GOAL-1")).expect("next after dirty test run").action,
        "run_tests",
        "next must require run_tests when latest test run is dirty"
    );
    let err_after_dirty = engine
        .goal_close("GOAL-1", "controller")
        .expect_err("goal_close must refuse when latest test run is dirty");
    assert_eq!(err_after_dirty.code_str(), "close_gate_refused");

    // Restore a clean passing test run.
    engine
        .test_record_run("GOAL-1", true, false, Some("sha2".to_string()), "clean pass 2", "coder")
        .expect("clean pass 2");
    assert_eq!(engine.next(Some("GOAL-1")).expect("next restored").action, "close_goal");

    // 3. Completing a newer work item (WORK-0002) without re-running tests must stale both
    // the prior test run and the prior certification (even within the same wall-clock second).
    engine
        .work_add("GOAL-1", "Second item", "implement", "core", vec!["src/lib.rs".to_string()], "planner")
        .expect("work_add WORK-0002");
    engine.work_start("GOAL-1", "WORK-0002", "coder").expect("work_start WORK-0002");
    engine
        .work_done("GOAL-1", "WORK-0002", vec!["src/lib.rs".to_string()], "Done 2", "coder")
        .expect("work_done WORK-0002");

    assert_eq!(
        engine.next(Some("GOAL-1")).expect("next after WORK-0002").action,
        "run_tests",
        "next must require run_tests when latest test run is stale relative to WORK-0002"
    );
    let err_stale_work = engine
        .goal_close("GOAL-1", "controller")
        .expect_err("goal_close must refuse when latest test run is stale relative to WORK-0002");
    assert_eq!(err_stale_work.code_str(), "close_gate_refused");

    // 4. Re-running a clean passing test for WORK-0002 satisfies tests, but certification is still stale.
    engine
        .test_record_run("GOAL-1", true, false, Some("sha3".to_string()), "clean pass 3", "coder")
        .expect("clean pass 3");
    assert_eq!(
        engine.next(Some("GOAL-1")).expect("next after fresh test run with stale cert").action,
        "certify_goal",
        "next must require certify_goal when certification is stale relative to WORK-0002"
    );
    let err_stale_cert = engine
        .goal_close("GOAL-1", "controller")
        .expect_err("goal_close must refuse when certification is stale relative to WORK-0002");
    assert_eq!(err_stale_cert.code_str(), "close_gate_refused");

    // 5. Re-certifying cleanly makes next return close_goal and goal_close succeed.
    engine
        .certify_record(
            "GOAL-1",
            EvidenceVerdict::Pass,
            false,
            Some("sha3".to_string()),
            "clean cert 2",
            "certifier",
        )
        .expect("clean cert 2");
    assert_eq!(engine.next(Some("GOAL-1")).expect("next ready after fresh cert").action, "close_goal");
    let closed = engine.goal_close("GOAL-1", "controller").expect("goal_close succeeds");
    assert_eq!(closed.goal.status, GoalStatus::Satisfied);
}

#[test]
fn find0013_path_confinement_rejects_dangling_symlinks_and_backslash_traversal() {
    use ro_core::traceability::{ensure_rel_path_within_workspace, scan_anchors_in_file};

    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let outside = TempDir::new().expect("outside");
    let clock = TestClock(1_796_220_900);
    let engine = RoEngine::init(
        dir.path(),
        "ro-core",
        Some("repo-find0013".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    let repo = engine.repo_config().expect("repo_config");

    engine
        .area_add("AREA-1", "Area One", "")
        .expect("area_add");
    engine
        .outcome_add(
            "O-1",
            "Path confinement outcome",
            Some("AREA-1".to_string()),
            vec!["No workspace escape".to_string()],
        )
        .expect("outcome_add");
    force_confirm_outcome(dir.path(), "O-1");
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-1".to_string(),
            title: "Path confinement goal".to_string(),
            outcome_id: "O-1".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("BUG-13".to_string()),
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Paths stay within workspace".to_string()],
            constraints: Vec::new(),
            actor: "rodney".to_string(),
        })
        .expect("goal_create");
    engine
        .work_add("GOAL-1", "Work item", "implement", "core", Vec::new(), "coder")
        .expect("work_add");
    engine
        .work_start("GOAL-1", "WORK-0001", "coder")
        .expect("work_start");

    // 1. POSIX backslash traversal must be refused across all entrypoints.
    let backslash_traversal = r"sub\..\..\etc\passwd";
    assert_eq!(
        ensure_rel_path_within_workspace(dir.path(), backslash_traversal)
            .unwrap_err()
            .code_str(),
        "path_outside_workspace",
        "ensure_rel_path_within_workspace must refuse backslash traversal"
    );
    assert_eq!(
        scan_anchors_in_file(dir.path(), backslash_traversal)
            .unwrap_err()
            .code_str(),
        "path_outside_workspace",
        "scan_anchors_in_file must refuse backslash traversal"
    );
    assert_eq!(
        engine
            .work_done(
                "GOAL-1",
                "WORK-0001",
                vec![backslash_traversal.to_string()],
                "attempted traversal",
                "coder",
            )
            .unwrap_err()
            .code_str(),
        "path_outside_workspace",
        "work_done must refuse backslash traversal"
    );
    assert_eq!(
        engine
            .config_verify(ConfigKind::Tests, backslash_traversal)
            .unwrap_err()
            .code_str(),
        "path_outside_workspace",
        "config_verify must refuse backslash traversal"
    );

    let mut handoff_backslash = sample_handoff("ro-core");
    handoff_backslash.components = vec![backslash_traversal.to_string()];
    assert_eq!(
        validate_handoff_against_repo(&handoff_backslash, &repo, dir.path())
            .unwrap_err()
            .code_str(),
        "handoff_capability_mismatch",
        "handoff validation must refuse backslash traversal in components"
    );

    // Home-dir expansion prefixes must also be refused.
    assert_eq!(
        ensure_rel_path_within_workspace(dir.path(), "~/secret.json")
            .unwrap_err()
            .code_str(),
        "path_outside_workspace"
    );
    let mut handoff_home = sample_handoff("ro-core");
    handoff_home.contracts = vec!["~/secret.json".to_string()];
    assert_eq!(
        validate_handoff_against_repo(&handoff_home, &repo, dir.path())
            .unwrap_err()
            .code_str(),
        "handoff_capability_mismatch"
    );

    // 2. Dangling & live symlinks (including single-segment and nested paths) must be refused.
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        fs::create_dir_all(dir.path().join("components")).expect("create components dir");
        fs::create_dir_all(dir.path().join("src")).expect("create src dir");

        let nonexistent_outside = outside.path().join("nonexistent-outside");
        let dangling_nested = dir.path().join("components/escape");
        symlink(&nonexistent_outside, &dangling_nested).expect("create dangling nested symlink");

        let dangling_top = dir.path().join("escape");
        symlink(&nonexistent_outside, &dangling_top).expect("create dangling top symlink");

        let live_outside_file = outside.path().join("secret.rs");
        fs::write(&live_outside_file, "// governs: B-1\n").expect("write outside file");
        let live_link = dir.path().join("src/link.rs");
        symlink(&live_outside_file, &live_link).expect("create live file symlink");

        let live_outside_cfg = outside.path().join("tests.json");
        fs::write(&live_outside_cfg, r#"{"schema_version":"1.0","entries":[]}"#)
            .expect("write outside cfg");
        let live_cfg_link = dir.path().join(".ro/tests-link.json");
        symlink(&live_outside_cfg, &live_cfg_link).expect("create live cfg symlink");

        let dangling_cfg_link = dir.path().join(".ro/dangling-tests.json");
        symlink(&nonexistent_outside, &dangling_cfg_link).expect("create dangling cfg symlink");

        for bad in [
            "components/escape",
            "components/escape/nested.rs",
            r"components\escape",
            "escape",
            "src/link.rs",
        ] {
            assert_eq!(
                ensure_rel_path_within_workspace(dir.path(), bad)
                    .unwrap_err()
                    .code_str(),
                "path_outside_workspace",
                "ensure_rel_path_within_workspace must refuse symlink path {bad:?}"
            );
        }

        // Handoff validation must refuse both nested and top-level dangling symlinks.
        for bad_comp in ["components/escape", "escape"] {
            let mut h = sample_handoff("ro-core");
            h.components = vec![bad_comp.to_string()];
            assert_eq!(
                validate_handoff_against_repo(&h, &repo, dir.path())
                    .unwrap_err()
                    .code_str(),
                "handoff_capability_mismatch",
                "handoff validation must refuse dangling symlink component {bad_comp:?}"
            );
        }

        // work_done must refuse dangling symlink path.
        assert_eq!(
            engine
                .work_done(
                    "GOAL-1",
                    "WORK-0001",
                    vec!["components/escape".to_string()],
                    "dangling symlink",
                    "coder",
                )
                .unwrap_err()
                .code_str(),
            "path_outside_workspace"
        );

        // scan_anchors_in_file must refuse live and dangling symlinks.
        assert_eq!(
            scan_anchors_in_file(dir.path(), "src/link.rs")
                .unwrap_err()
                .code_str(),
            "path_outside_workspace"
        );
        assert_eq!(
            scan_anchors_in_file(dir.path(), "components/escape")
                .unwrap_err()
                .code_str(),
            "path_outside_workspace"
        );

        // config_pin and config_verify must refuse live and dangling symlinks.
        let ks = setup_regulated_approver(&engine, home.path(), "rodney", "owner");
        let dummy_sha = ro_exec::config_pin::compute_sha256_digest(b"{}");
        let action_digest = compute_action_digest("config.pin", "tests", dummy_sha.as_bytes());
        let token = sign_person_token(
            &ks,
            "rodney",
            "rodney",
            "owner",
            &action_digest,
            clock.now_unix_secs(),
            clock.now_unix_secs() + 300,
            "0123456789abcdef0123456789abcdef",
        )
        .expect("sign token");
        assert_eq!(
            engine
                .config_pin(
                    ConfigKind::Tests,
                    ".ro/tests-link.json",
                    "agent",
                    home.path(),
                    ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token.clone())),
                )
                .unwrap_err()
                .code_str(),
            "path_outside_workspace"
        );
        assert_eq!(
            engine
                .config_pin(
                    ConfigKind::Tests,
                    ".ro/dangling-tests.json",
                    "agent",
                    home.path(),
                    ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token)),
                )
                .unwrap_err()
                .code_str(),
            "path_outside_workspace"
        );
        assert_eq!(
            engine
                .config_verify(ConfigKind::Tests, ".ro/tests-link.json")
                .unwrap_err()
                .code_str(),
            "path_outside_workspace"
        );
        assert_eq!(
            engine
                .config_verify(ConfigKind::Tests, ".ro/dangling-tests.json")
                .unwrap_err()
                .code_str(),
            "path_outside_workspace"
        );
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).expect("create dst dir");
    for entry in fs::read_dir(src).expect("read src dir") {
        let entry = entry.expect("dir entry");
        let ty = entry.file_type().expect("file type");
        let dst_path = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst_path);
        } else {
            fs::copy(entry.path(), dst_path).expect("copy file");
        }
    }
}

fn snapshot_dir_bytes(root: &Path, exclude_names: &[&str]) -> BTreeMap<String, Vec<u8>> {
    fn walk(
        base: &Path,
        cur: &Path,
        exclude_names: &[&str],
        out: &mut BTreeMap<String, Vec<u8>>,
    ) {
        let mut entries: Vec<_> = fs::read_dir(cur)
            .expect("read_dir")
            .map(|e| e.expect("dir entry"))
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            if exclude_names.contains(&name.as_str()) {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                walk(base, &path, exclude_names, out);
            } else {
                let rel = path
                    .strip_prefix(base)
                    .expect("strip_prefix")
                    .to_string_lossy()
                    .replace('\\', "/");
                out.insert(rel, fs::read(&path).expect("read file bytes"));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, exclude_names, &mut out);
    out
}

#[test]
fn concurrent_work_add_mutations_serialize_without_lost_updates() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_733_000_000);

    let init_engine = RoEngine::init(
        dir.path(),
        "concurrent-repo",
        None,
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    seed_confirmed_outcome(dir.path(), "O-0c7b6d6f");
    init_engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-CONC".to_string(),
            title: "Concurrent test".to_string(),
            outcome_id: "O-0c7b6d6f".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Unlinked,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: Some("concurrent test".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["SC1".to_string()],
            constraints: vec![],
            actor: "tester".to_string(),
        })
        .expect("create goal");

    let ws_path = dir.path().to_path_buf();
    let _home_path = home.path().to_path_buf();
    let rounds = 2usize;
    let worker_count = 3usize;

    for round in 0..rounds {
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(worker_count));
        let handles: Vec<_> = (0..worker_count)
            .map(|worker_idx| {
                let ws = ws_path.clone();
                let bar = std::sync::Arc::clone(&barrier);
                std::thread::spawn(move || {
                    let c = TestClock(1_733_000_100 + (round * worker_count + worker_idx) as u64);
                    let eng = RoEngine::open(&ws, &c).expect("open concurrent engine");
                    bar.wait();
                    eng.work_add(
                        "GOAL-CONC",
                        format!("W-{worker_idx}-{round}"),
                        "engineering",
                        "implement",
                        vec![],
                        &format!("worker-{worker_idx}"),
                    )
                    .expect("concurrent work_add");
                })
            })
            .collect();

        for h in handles {
            h.join().expect("join worker");
        }
    }

    let final_view = init_engine.goal_get("GOAL-CONC").expect("get goal");
    assert_eq!(
        final_view.detail.work_items.len(),
        rounds * worker_count,
        "every concurrent work_add must be preserved without lost updates"
    );
    let titles: std::collections::BTreeSet<String> = final_view
        .detail
        .work_items
        .iter()
        .map(|w| w.title.clone())
        .collect();
    assert_eq!(titles.len(), rounds * worker_count);
}

#[test]
fn concurrent_goal_accept_stale_race_preserves_receipt_and_records_refusal_event() {
    use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};

    struct InstantTtyReader;
    impl InteractiveConfirmationReader for InstantTtyReader {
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

    struct RacingTtyReader {
        ws: std::path::PathBuf,
        home: std::path::PathBuf,
        clock_secs: u64,
    }
    impl InteractiveConfirmationReader for RacingTtyReader {
        fn confirm(
            &self,
            req: &TtyPromptRequest<'_>,
            now_unix_secs: u64,
        ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
            let c2 = TestClock(self.clock_secs + 1);
            let instant = InstantTtyReader;
            let eng2 = RoEngine::open(&self.ws, &c2)
                .expect("open racing eng2")
                .with_tty_reader(&instant);
            let (accepted, _) = eng2
                .goal_accept(
                    "GOAL-RACE",
                    "agent-b",
                    &self.home,
                    ApprovalSubmission::InteractiveTty {
                        approver_id: "rodney".to_string(),
                    },
                )
                .expect("competing accept succeeds before eng1 locks");
            assert_eq!(accepted.goal.status, GoalStatus::Accepted);
            Ok(ApprovalProof::TtyInteractiveAck {
                approver_id: req.approver_id.to_string(),
                ack_at: now_unix_secs,
            })
        }
    }

    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_733_000_000);
    let instant = InstantTtyReader;
    let engine = RoEngine::init(
        dir.path(),
        "race-repo",
        None,
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init solo")
    .with_tty_reader(&instant);

    engine
        .area_add("AREA-RACE", "Race Area", "race area")
        .expect("area add");
    engine
        .area_confirm(
            "AREA-RACE",
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("area confirm");
    engine
        .outcome_add(
            "O-RACE",
            "Race outcome.",
            Some("AREA-RACE".to_string()),
            vec!["1 race test".to_string()],
        )
        .expect("outcome add");
    engine
        .outcome_confirm(
            "O-RACE",
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("outcome confirm");
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-RACE".to_string(),
            title: "Race test".to_string(),
            outcome_id: "O-RACE".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Unlinked,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: Some("race test".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["SC1".to_string()],
            constraints: vec![],
            actor: "agent".to_string(),
        })
        .expect("goal create");
    engine
        .behavior_add(
            "B-RACE",
            "O-RACE",
            "Race guard works",
            vec!["src/race.rs".to_string()],
        )
        .expect("behavior add");
    let race_work = engine
        .work_add(
            "GOAL-RACE",
            "Race guard",
            "engineering",
            "implement",
            vec!["src/race.rs".to_string()],
            "agent",
        )
        .expect("work add");
    engine
        .work_start("GOAL-RACE", &race_work.id, "agent")
        .expect("work start");
    fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
    fs::write(
        dir.path().join("src/race.rs"),
        "// governs: B-RACE\n// verifies: B-RACE\npub fn r() {}\n",
    )
    .expect("write anchored src");
    engine
        .work_done(
            "GOAL-RACE",
            &race_work.id,
            vec!["src/race.rs".to_string()],
            "done",
            "agent",
        )
        .expect("work done");
    engine
        .evidence_record(
            "GOAL-RACE",
            &race_work.id,
            EvidenceKind::Test,
            EvidenceVerdict::Pass,
            "ok",
            "agent",
            Some("abc123".to_string()),
            false,
        )
        .expect("evidence record");
    engine
        .test_record_run("GOAL-RACE", true, false, Some("abc123".to_string()), "ok", "agent")
        .expect("test run");
    engine
        .certify_record(
            "GOAL-RACE",
            EvidenceVerdict::Pass,
            false,
            Some("abc123".to_string()),
            "ok",
            "certifier",
        )
        .expect("certify");
    record_required_evidence(&engine, "GOAL-RACE");
    engine.goal_close("GOAL-RACE", "agent").expect("goal close");

    let racer = RacingTtyReader {
        ws: dir.path().to_path_buf(),
        home: home.path().to_path_buf(),
        clock_secs: 1_733_000_010,
    };
    let eng1 = RoEngine::open(dir.path(), &clock)
        .expect("open racing eng1")
        .with_tty_reader(&racer);
    let err = eng1
        .goal_accept(
            "GOAL-RACE",
            "agent-a",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect_err("stale post-verification accept must fail closed");
    assert_eq!(err.code_str(), "invalid_state_transition");

    // Immutable receipts must still retain eng1's receipt and goal events must log stale refusal.
    let receipts_raw = fs::read_to_string(dir.path().join(".ro/approval-receipts.jsonl"))
        .expect("read receipts");
    let receipt_count = receipts_raw.lines().filter(|l| !l.trim().is_empty()).count();
    assert!(receipt_count >= 4, "expected preserved approval receipts, found {receipt_count}");

    let events = engine.goal_events("GOAL-RACE").expect("read goal events");
    let stale_ev = events
        .iter()
        .find(|e| e.event_type == "human_action.stale_state_refused")
        .expect("expected human_action.stale_state_refused event");
    assert_eq!(stale_ev.payload["action"], "goal.accept");
    assert_eq!(stale_ev.payload["target_id"], "GOAL-RACE");
    assert!(stale_ev.payload["approval_receipt_id"].as_str().is_some());
    assert_eq!(engine.goal_get("GOAL-RACE").unwrap().goal.status, GoalStatus::Accepted);
}

#[test]
fn concurrent_decide_resolve_and_certify_verified_stale_races_preserve_receipts_and_emit_refusals() {
    use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};

    struct InstantTtyReader;
    impl InteractiveConfirmationReader for InstantTtyReader {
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

    struct RacingDecideTtyReader {
        ws: std::path::PathBuf,
        home: std::path::PathBuf,
        clock_secs: u64,
    }
    impl InteractiveConfirmationReader for RacingDecideTtyReader {
        fn confirm(
            &self,
            req: &TtyPromptRequest<'_>,
            now_unix_secs: u64,
        ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
            let c2 = TestClock(self.clock_secs + 1);
            let instant = InstantTtyReader;
            let eng2 = RoEngine::open(&self.ws, &c2)
                .expect("open racing decide eng2")
                .with_tty_reader(&instant);
            eng2.decide_resolve(
                "GOAL-RACE2",
                "DEC-0001",
                "opt-b",
                "raced resolution",
                "agent-b",
                Some(&self.home),
                Some(ApprovalSubmission::InteractiveTty {
                    approver_id: "rodney".to_string(),
                }),
            )
            .expect("competing decide_resolve succeeds before eng1 locks");
            Ok(ApprovalProof::TtyInteractiveAck {
                approver_id: req.approver_id.to_string(),
                ack_at: now_unix_secs,
            })
        }
    }

    struct RacingAcceptBeforeCertTtyReader {
        ws: std::path::PathBuf,
        home: std::path::PathBuf,
        clock_secs: u64,
    }
    impl InteractiveConfirmationReader for RacingAcceptBeforeCertTtyReader {
        fn confirm(
            &self,
            req: &TtyPromptRequest<'_>,
            now_unix_secs: u64,
        ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
            let c2 = TestClock(self.clock_secs + 2);
            let instant = InstantTtyReader;
            let eng2 = RoEngine::open(&self.ws, &c2)
                .expect("open racing cert-accept eng2")
                .with_tty_reader(&instant);
            let (accepted, _) = eng2
                .goal_accept(
                    "GOAL-RACE2",
                    "agent-b",
                    &self.home,
                    ApprovalSubmission::InteractiveTty {
                        approver_id: "rodney".to_string(),
                    },
                )
                .expect("competing goal_accept succeeds before eng1 locks certify");
            assert_eq!(accepted.goal.status, GoalStatus::Accepted);
            Ok(ApprovalProof::TtyInteractiveAck {
                approver_id: req.approver_id.to_string(),
                ack_at: now_unix_secs,
            })
        }
    }

    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_733_000_000);
    let instant = InstantTtyReader;
    let engine = RoEngine::init(
        dir.path(),
        "race2-repo",
        None,
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init solo")
    .with_tty_reader(&instant);

    engine.area_add("AREA-R2", "Race2 Area", "desc").expect("area add");
    engine
        .area_confirm(
            "AREA-R2",
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("area confirm");
    engine
        .outcome_add(
            "O-R2",
            "Race2 outcome.",
            Some("AREA-R2".to_string()),
            vec!["1 race2 test".to_string()],
        )
        .expect("outcome add");
    engine
        .outcome_confirm(
            "O-R2",
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("outcome confirm");
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-RACE2".to_string(),
            title: "Race2 test".to_string(),
            outcome_id: "O-R2".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Unlinked,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: Some("race2".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["SC1".to_string()],
            constraints: vec![],
            actor: "agent".to_string(),
        })
        .expect("goal create");
    engine
        .behavior_add("B-R2", "O-R2", "Race2 guard", vec!["src/race2.rs".to_string()])
        .expect("behavior add");
    let work = engine
        .work_add(
            "GOAL-RACE2",
            "Race2 guard",
            "engineering",
            "implement",
            vec!["src/race2.rs".to_string()],
            "agent",
        )
        .expect("work add");
    engine.work_start("GOAL-RACE2", &work.id, "agent").expect("work start");
    fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
    fs::write(
        dir.path().join("src/race2.rs"),
        "// governs: B-R2\n// verifies: B-R2\npub fn r2() {}\n",
    )
    .expect("write anchored src");
    engine
        .work_done(
            "GOAL-RACE2",
            &work.id,
            vec!["src/race2.rs".to_string()],
            "done",
            "agent",
        )
        .expect("work done");

    // 1. Race decide_resolve while TTY confirmation is open.
    let dec = engine
        .decide_request(
            "GOAL-RACE2",
            "Choose option?",
            vec!["opt-a".to_string(), "opt-b".to_string()],
            // Batch 2B Slice 1: a requires_human decision goes through `decide_answer`;
            // `decide_resolve` with live CON-01 proof covers agent-tier decisions.
            false,
            "agent",
        )
        .expect("decide_request");
    assert_eq!(dec.id, "DEC-0001");

    let decide_racer = RacingDecideTtyReader {
        ws: dir.path().to_path_buf(),
        home: home.path().to_path_buf(),
        clock_secs: 1_733_000_010,
    };
    let eng_dec = RoEngine::open(dir.path(), &clock)
        .expect("open eng_dec")
        .with_tty_reader(&decide_racer);
    let dec_err = eng_dec
        .decide_resolve(
            "GOAL-RACE2",
            "DEC-0001",
            "opt-a",
            "stale choice",
            "agent-a",
            Some(home.path()),
            Some(ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            }),
        )
        .expect_err("stale decide_resolve must fail closed");
    assert_eq!(dec_err.code_str(), "invalid_state_transition");

    let receipts_after_decide = fs::read_to_string(dir.path().join(".ro/approval-receipts.jsonl"))
        .expect("read receipts after decide race")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count();
    assert!(
        receipts_after_decide >= 4,
        "decide race must keep both competing and refused receipts, got {receipts_after_decide}"
    );

    // Finish closing GOAL-RACE2 so it can race goal_accept vs certify_record_verified.
    engine
        .evidence_record(
            "GOAL-RACE2",
            &work.id,
            EvidenceKind::Test,
            EvidenceVerdict::Pass,
            "ok",
            "agent",
            Some("abc123".to_string()),
            false,
        )
        .expect("evidence record");
    engine
        .test_record_run("GOAL-RACE2", true, false, Some("abc123".to_string()), "ok", "agent")
        .expect("test run");
    engine
        .certify_record(
            "GOAL-RACE2",
            EvidenceVerdict::Pass,
            false,
            Some("abc123".to_string()),
            "ok",
            "certifier",
        )
        .expect("initial certify");
    record_required_evidence(&engine, "GOAL-RACE2");
    engine.goal_close("GOAL-RACE2", "agent").expect("goal close");

    // 2. Race certify_record_verified while another actor accepts the goal.
    let cert_racer = RacingAcceptBeforeCertTtyReader {
        ws: dir.path().to_path_buf(),
        home: home.path().to_path_buf(),
        clock_secs: 1_733_000_020,
    };
    let eng_cert = RoEngine::open(dir.path(), &clock)
        .expect("open eng_cert")
        .with_tty_reader(&cert_racer);
    let cert_err = eng_cert
        .certify_record_verified(
            "GOAL-RACE2",
            EvidenceVerdict::Pass,
            false,
            Some("abc123".to_string()),
            "stale cert",
            "agent-a",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect_err("stale certify_record_verified must fail closed");
    assert_eq!(cert_err.code_str(), "invalid_state_transition");

    let receipts_after_cert = fs::read_to_string(dir.path().join(".ro/approval-receipts.jsonl"))
        .expect("read receipts after cert race")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count();
    assert!(
        receipts_after_cert >= receipts_after_decide + 2,
        "cert race must retain both competing goal_accept and refused certify receipts"
    );

    let events = engine.goal_events("GOAL-RACE2").expect("read goal events");
    let stale_actions: Vec<&str> = events
        .iter()
        .filter(|e| e.event_type == "human_action.stale_state_refused")
        .filter_map(|e| e.payload["action"].as_str())
        .collect();
    assert!(
        stale_actions.contains(&"decide.resolve") && stale_actions.contains(&"certify.record"),
        "expected both decide.resolve and certify.record stale refusal events, got {stale_actions:?}"
    );
}

#[test]
fn duplicate_goal_create_refuses_without_modifying_existing_state() {
    let dir = TempDir::new().expect("tempdir");
    let clock = TestClock(1_733_000_000);
    let engine = RoEngine::init(
        dir.path(),
        "dup-goal-repo",
        None,
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    seed_confirmed_outcome(dir.path(), "O-1");

    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-DUP".to_string(),
            title: "First goal".to_string(),
            outcome_id: "O-1".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Unlinked,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: Some("dup test".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["First criterion".to_string()],
            constraints: vec![],
            actor: "agent".to_string(),
        })
        .expect("create first goal");
    engine
        .work_add("GOAL-DUP", "Work 1", "engineering", "implement", vec![], "agent")
        .expect("work add");

    let err = engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-DUP".to_string(),
            title: "Overwrite attempt".to_string(),
            outcome_id: "O-2".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::Unlinked,
                deliverable_ref: None,
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: Some("dup test 2".to_string()),
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Wiped criterion".to_string()],
            constraints: vec![],
            actor: "agent".to_string(),
        })
        .expect_err("duplicate goal_create must fail closed");
    assert_eq!(err.code_str(), "goal_already_exists");

    let view = engine.goal_get("GOAL-DUP").expect("get original goal");
    assert_eq!(view.goal.title, "First goal");
    assert_eq!(view.detail.work_items.len(), 1);
    assert_eq!(view.detail.work_items[0].title, "Work 1");
}

#[test]
fn migrate_from_gdd_preserves_verified_criteria_and_canonical_goal_status_without_goal_node() {
    let dir = TempDir::new().expect("tempdir");
    let gdd = dir.path().join(".gdd");
    fs::create_dir_all(gdd.join("goals/GOAL-MIG")).expect("mkdir goal");
    fs::create_dir_all(gdd.join("outcomes")).expect("mkdir outcomes");

    fs::write(
        gdd.join("outcomes/O-MIG.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": "1.0",
            "id": "O-MIG",
            "statement": "Migration preserves verified criteria.",
            "status": "confirmed"
        }))
        .unwrap(),
    )
    .expect("write outcome");

    fs::write(
        gdd.join("goals/GOAL-MIG/goal.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": "1.0",
            "id": "GOAL-MIG",
            "status": "satisfied",
            "outcomes": ["O-MIG"]
        }))
        .unwrap(),
    )
    .expect("write goal.json");

    // Deliberately omit a `"goal"` node in graph.json and use `"verified"` criterion status.
    fs::write(
        gdd.join("goals/GOAL-MIG/graph.json"),
        serde_json::to_vec_pretty(&json!({
            "nodes": [
                {
                    "id": "SC-0001",
                    "type": "success_criterion",
                    "title": "Criterion 1",
                    "status": "verified",
                    "attributes": { "statement": "Verified criterion stays satisfied" }
                },
                {
                    "id": "SC-0002",
                    "type": "success_criterion",
                    "title": "Criterion 2",
                    "status": "pending",
                    "attributes": { "statement": "Pending criterion stays false" }
                }
            ]
        }))
        .unwrap(),
    )
    .expect("write graph.json");

    let clock = TestClock(1_733_000_000);
    let report = RoEngine::migrate_from_gdd(dir.path(), None, &clock).expect("migrate");
    assert_eq!(report.goals_imported, 1);

    let eng = RoEngine::open(dir.path(), &clock).expect("open migrated repo");
    let view = eng.goal_get("GOAL-MIG").expect("get GOAL-MIG");
    assert_eq!(
        view.goal.status,
        GoalStatus::Satisfied,
        "goal.json status must apply even when graph.json has no goal node"
    );
    let sc1 = view.detail.criteria.iter().find(|c| c.id == "SC-0001").unwrap();
    let sc2 = view.detail.criteria.iter().find(|c| c.id == "SC-0002").unwrap();
    assert!(sc1.satisfied, "32.1.3+ 'verified' criterion must import as satisfied: true");
    assert!(!sc2.satisfied);
}

#[test]
fn recursive_glob_patterns_match_across_path_matches_behavior_list_and_audit() {
    assert!(path_matches_pattern("src/lib.rs", "**/*.rs"));
    assert!(path_matches_pattern("crates/ro-core/src/engine.rs", "**/*.rs"));
    assert!(path_matches_pattern("lib.rs", "**/*.rs"));
    assert!(path_matches_pattern("crates/ro-core/src/engine.rs", "crates/**/*.rs"));
    assert!(!path_matches_pattern("crates/ro-core/Cargo.toml", "crates/**/*.rs"));
    assert!(!path_matches_pattern("src/lib.rs", "../**/*.rs"));

    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_733_000_000);
    let eng = RoEngine::init(
        dir.path(),
        "glob-repo",
        None,
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    let ks = setup_regulated_approver(&eng, home.path(), "rodney", "lead");
    let repo = eng.repo_config().unwrap();

    eng.area_add("AREA-GLOB", "Glob Area", "desc").unwrap();
    let area_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest("area.confirm", "AREA-GLOB", b"AREA-GLOB"),
        1_733_000_000,
        1_733_000_300,
        "b1b2c3d4e5f60718293a4b5c6d7e8f01",
    )
    .unwrap();
    eng.area_confirm(
        "AREA-GLOB",
        "agent",
        home.path(),
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(area_tok)),
    )
    .unwrap();
    eng.outcome_add(
        "O-GLOB",
        "Recursive globs match.",
        Some("AREA-GLOB".to_string()),
        vec!["1 glob match".to_string()],
    )
    .unwrap();
    let out_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest("outcome.confirm", "O-GLOB", b"O-GLOB"),
        1_733_000_000,
        1_733_000_300,
        "b1b2c3d4e5f60718293a4b5c6d7e8f02",
    )
    .unwrap();
    eng.outcome_confirm(
        "O-GLOB",
        "agent",
        home.path(),
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(out_tok)),
    )
    .unwrap();

    let _ = repo;
    eng.behavior_add(
        "B-GLOB",
        "O-GLOB",
        "All Rust sources match **/*.rs",
        vec!["**/*.rs".to_string()],
    )
    .unwrap();

    let listed = eng
        .behavior_list(Some("src/nested/mod.rs"), None, None)
        .expect("behavior list applies_to **/*.rs");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].behavior_id, "B-GLOB");

    fs::create_dir_all(dir.path().join("src/nested")).unwrap();
    fs::write(
        dir.path().join("src/nested/mod.rs"),
        "// governs: B-GLOB\n// verifies: B-GLOB\npub fn x() {}\n",
    )
    .unwrap();

    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-GLOB".to_string(),
        title: "Glob goal".to_string(),
        outcome_id: "O-GLOB".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("glob test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["SC1".to_string()],
        constraints: vec![],
        actor: "agent".to_string(),
    })
    .unwrap();
    let w = eng
        .work_add(
            "GOAL-GLOB",
            "Touch nested rs",
            "engineering",
            "implement",
            vec!["src/nested/mod.rs".to_string()],
            "agent",
        )
        .unwrap();
    eng.work_start("GOAL-GLOB", &w.id, "agent").unwrap();
    eng.work_done(
        "GOAL-GLOB",
        &w.id,
        vec!["src/nested/mod.rs".to_string()],
        "done",
        "agent",
    )
    .unwrap();

    let audit = eng.audit("GOAL-GLOB").expect("audit glob");
    assert!(audit.ok, "audit issues: {:?}", audit.issues);
    assert_eq!(audit.governed_behaviors, vec!["B-GLOB".to_string()]);
    assert_eq!(audit.verified_behaviors, vec!["B-GLOB".to_string()]);
}

#[test]
fn before_you_accept_report_consequences_uncovered_paths_and_unlinked_behaviors() {
    use ro_core::types::{FindingRecord, LifecycleStatus};
    use ro_store::store::RoStore;

    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_733_010_000);
    let eng = RoEngine::init(
        dir.path(),
        "accept-ux-repo",
        Some("repo-accept-ux".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    let ks = setup_regulated_approver(&eng, home.path(), "rodney", "lead");

    // 1. Area + two outcomes (one confirmed, one left proposed)
    eng.area_add("AREA-UX", "Acceptance UX", "UX behaviors").expect("area_add");
    let area_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest("area.confirm", "AREA-UX", b"AREA-UX"),
        1_733_010_000,
        1_733_010_300,
        "c1c2c3d4e5f60718293a4b5c6d7e8f01",
    )
    .unwrap();
    eng.area_confirm(
        "AREA-UX",
        "agent",
        home.path(),
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(area_tok)),
    )
    .unwrap();

    eng.outcome_add(
        "O-CONF",
        "Acceptance report renders readable Markdown tables",
        Some("AREA-UX".to_string()),
        vec!["Markdown tables sort by ID".to_string()],
    )
    .unwrap();
    let out_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest("outcome.confirm", "O-CONF", b"O-CONF"),
        1_733_010_000,
        1_733_010_300,
        "c1c2c3d4e5f60718293a4b5c6d7e8f02",
    )
    .unwrap();
    eng.outcome_confirm(
        "O-CONF",
        "agent",
        home.path(),
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(out_tok)),
    )
    .unwrap();

    eng.outcome_add(
        "O-UNCONF",
        "Proposed outcome not yet confirmed",
        Some("AREA-UX".to_string()),
        vec!["Pending review".to_string()],
    )
    .unwrap();
    // Behaviors may only be added against confirmed outcomes; the proposed state is restored
    // afterwards to model a legacy/migrated unconfirmed link.
    force_confirm_outcome(dir.path(), "O-UNCONF");

    // Seed active behaviors: one covered+confirmed (later amended to cover uncovered path),
    // plus unlinked behaviors covering empty_outcome_id, missing_outcome, and unconfirmed_outcome.
    let b_cov = eng
        .behavior_add(
            "B-COV",
            "O-CONF",
            "Covered behavior for initial code path",
            vec!["crates/covered.rs".to_string()],
        )
        .unwrap();
    let b_unconf = eng
        .behavior_add(
            "B-UNCONF",
            "O-UNCONF",
            "Points at proposed outcome",
            vec!["crates/other.rs".to_string()],
        )
        .unwrap();
    set_outcome_status(dir.path(), "O-UNCONF", "proposed");

    let store = RoStore::open(dir.path()).unwrap();
    let mut b_empty = b_cov.clone();
    b_empty.behavior_id = "B-EMPTY".to_string();
    b_empty.outcome_id = "   ".to_string();
    b_empty.statement = "Missing outcome id link".to_string();
    b_empty.applies_to = vec!["crates/empty_only.rs".to_string()];
    store.write_behavior(&b_empty).unwrap();

    let mut b_missing = b_cov.clone();
    b_missing.behavior_id = "B-MISSING".to_string();
    b_missing.outcome_id = "O-DOES-NOT-EXIST".to_string();
    b_missing.statement = "Points at missing outcome".to_string();
    b_missing.applies_to = vec!["crates/missing_only.rs".to_string()];
    store.write_behavior(&b_missing).unwrap();

    // Unknown goal returns not_found
    let nf = eng
        .before_you_accept("GOAL-UNKNOWN")
        .expect_err("unknown goal must fail");
    assert_eq!(nf.code_str(), "not_found");

    // 2. Create goal & finish work touching metadata (.ro/, .gdd/) + covered + uncovered source files
    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-ACCEPT".to_string(),
        title: "Verify acceptance report".to_string(),
        outcome_id: "O-CONF".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("acceptance ux test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Markdown report passes".to_string()],
        constraints: vec![],
        actor: "agent".to_string(),
    })
    .unwrap();

    fs::create_dir_all(dir.path().join("crates")).unwrap();
    fs::write(
        dir.path().join("crates/covered.rs"),
        "// governs: B-COV\n// verifies: B-COV\npub fn c() {}\n",
    )
    .unwrap();
    fs::write(
        dir.path().join("crates/uncovered.rs"),
        "pub fn u() {}\n",
    )
    .unwrap();

    let work = eng
        .work_add(
            "GOAL-ACCEPT",
            "Touch covered, uncovered, and metadata paths",
            "engineering",
            "implement",
            vec![
                "crates/covered.rs".to_string(),
                "crates/uncovered.rs".to_string(),
                ".ro/notes.json".to_string(),
                ".gdd/cache.json".to_string(),
            ],
            "agent",
        )
        .unwrap();
    eng.work_start("GOAL-ACCEPT", &work.id, "agent").unwrap();
    eng.work_done(
        "GOAL-ACCEPT",
        &work.id,
        vec![
            "crates/covered.rs".to_string(),
            "crates/uncovered.rs".to_string(),
            ".ro/notes.json".to_string(),
            ".gdd/cache.json".to_string(),
        ],
        "Implemented work item",
        "agent",
    )
    .unwrap();

    // 3. Findings & consequence validation + legacy FindingRecord deserialization
    let err_empty = eng
        .finding_add_with_consequence(
            "GOAL-ACCEPT",
            "Bad empty consequence",
            FindingSeverity::Advisory,
            "why",
            Some("   ".to_string()),
            "agent",
        )
        .expect_err("whitespace consequence must fail");
    assert_eq!(err_empty.code_str(), "invalid_argument");

    for bad in ["line\nbreak", "cr\rbreak", "nul\0byte"] {
        let err_ctrl = eng
            .finding_add_with_consequence(
                "GOAL-ACCEPT",
                "Bad ctrl consequence",
                FindingSeverity::Advisory,
                "why",
                Some(bad.to_string()),
                "agent",
            )
            .expect_err("control chars in consequence must fail");
        assert_eq!(err_ctrl.code_str(), "invalid_argument");
    }

    let f_with_cons = eng
        .finding_add_with_consequence(
            "GOAL-ACCEPT",
            "Advisory with consequence",
            FindingSeverity::Advisory,
            "Needs follow-up hardening",
            Some("  Leaves retry backoff fixed until v2  ".to_string()),
            "agent",
        )
        .unwrap();
    assert_eq!(
        f_with_cons.consequence.as_deref(),
        Some("Leaves retry backoff fixed until v2")
    );

    // Verify legacy FindingRecord JSON without `consequence` deserializes cleanly
    let mut legacy_val = serde_json::to_value(&f_with_cons).unwrap();
    legacy_val.as_object_mut().unwrap().remove("consequence");
    let legacy_decoded: FindingRecord = serde_json::from_value(legacy_val).unwrap();
    assert_eq!(legacy_decoded.consequence, None);

    // Advisory without consequence
    eng.finding_add_with_consequence(
        "GOAL-ACCEPT",
        "Advisory missing consequence",
        FindingSeverity::Advisory,
        "Unexplained quirk",
        None,
        "agent",
    )
    .unwrap();

    // Resolved advisory should NOT appear in unresolved non-blocking findings
    let f_resolved = eng
        .finding_add_with_consequence(
            "GOAL-ACCEPT",
            "Resolved advisory",
            FindingSeverity::Advisory,
            "Fixed already",
            None,
            "agent",
        )
        .unwrap();
    eng.finding_resolve("GOAL-ACCEPT", &f_resolved.id, "fixed", "agent")
        .unwrap();

    // 4. Inspect Active goal report: uncovered paths, unlinked behaviors, missing consequence, digest determinism
    let report_active_1 = eng.before_you_accept("GOAL-ACCEPT").expect("report active 1");
    let report_active_2 = eng.before_you_accept("GOAL-ACCEPT").expect("report active 2");
    assert_eq!(report_active_1.status, GoalStatus::Active);
    assert_eq!(report_active_1.digest, report_active_2.digest);
    assert_eq!(report_active_1.markdown, report_active_2.markdown);
    assert!(report_active_1.digest.starts_with("sha256:"));
    assert!(!report_active_1.markdown.contains("T00:"));
    assert!(!report_active_1.markdown.contains("1970-"));

    assert_eq!(
        report_active_1.uncovered_code_paths,
        vec!["crates/uncovered.rs".to_string()]
    );
    assert_eq!(report_active_1.unlinked_behaviors.len(), 3);
    assert_eq!(report_active_1.unlinked_behaviors[0].behavior_id, "B-EMPTY");
    assert_eq!(report_active_1.unlinked_behaviors[0].reason, "empty_outcome_id");
    assert_eq!(report_active_1.unlinked_behaviors[1].behavior_id, "B-MISSING");
    assert_eq!(report_active_1.unlinked_behaviors[1].reason, "missing_outcome");
    assert_eq!(report_active_1.unlinked_behaviors[2].behavior_id, b_unconf.behavior_id);
    assert_eq!(report_active_1.unlinked_behaviors[2].reason, "unconfirmed_outcome");

    assert_eq!(report_active_1.non_blocking_findings.len(), 2);
    assert_eq!(
        report_active_1.non_blocking_findings[0].consequence.as_deref(),
        Some("Leaves retry backoff fixed until v2")
    );
    assert!(!report_active_1.non_blocking_findings[0].consequence_missing);
    assert!(report_active_1.non_blocking_findings[1].consequence.is_none());
    assert!(report_active_1.non_blocking_findings[1].consequence_missing);
    assert!(report_active_1.markdown.contains("**MISSING CONSEQUENCE**"));
    assert!(report_active_1.markdown.contains("Leaves retry backoff fixed until v2"));

    // 5. Fix uncovered path & unlinked behaviors, close goal, and re-verify on Satisfied goal
    fs::write(
        dir.path().join("crates/uncovered.rs"),
        "// governs: B-COV\n// verifies: B-COV\npub fn u() {}\n",
    )
    .unwrap();
    let mut b_cov_updated = b_cov.clone();
    b_cov_updated.applies_to = vec![
        "crates/covered.rs".to_string(),
        "crates/uncovered.rs".to_string(),
    ];
    store.write_behavior(&b_cov_updated).unwrap();
    // Confirm O-UNCONF and relink B-EMPTY & B-MISSING to confirmed outcomes
    let out_unconf_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest("outcome.confirm", "O-UNCONF", b"O-UNCONF"),
        1_733_010_000,
        1_733_010_300,
        "c1c2c3d4e5f60718293a4b5c6d7e8f03",
    )
    .unwrap();
    eng.outcome_confirm(
        "O-UNCONF",
        "agent",
        home.path(),
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(out_unconf_tok)),
    )
    .unwrap();
    b_empty.outcome_id = "O-CONF".to_string();
    store.write_behavior(&b_empty).unwrap();
    b_missing.outcome_id = "O-CONF".to_string();
    store.write_behavior(&b_missing).unwrap();

    eng.test_record_run("GOAL-ACCEPT", true, false, Some("sha-clean".to_string()), "pass", "agent")
        .unwrap();
    eng.certify_record(
        "GOAL-ACCEPT",
        EvidenceVerdict::Pass,
        false,
        Some("sha-clean".to_string()),
        "cert pass",
        "certifier",
    )
    .unwrap();
    record_required_evidence(&eng, "GOAL-ACCEPT");
    eng.goal_close("GOAL-ACCEPT", "controller").unwrap();

    let report_satisfied = eng.before_you_accept("GOAL-ACCEPT").expect("report satisfied");
    assert_eq!(report_satisfied.status, GoalStatus::Satisfied);
    assert!(report_satisfied.uncovered_code_paths.is_empty());
    assert!(report_satisfied.unlinked_behaviors.is_empty());
    assert_eq!(
        report_satisfied
            .outcomes
            .iter()
            .find(|o| o.id == "O-CONF")
            .unwrap()
            .status,
        match LifecycleStatus::Confirmed {
            LifecycleStatus::Confirmed => "confirmed",
            _ => unreachable!(),
        }
    );

    // 6. Metadata directory path check must be case-insensitive across Windows NTFS and macOS APFS.
    assert!(ro_core::acceptance::is_metadata_rel_path(".ro/accept.md"));
    assert!(ro_core::acceptance::is_metadata_rel_path(".RO/goals/GOAL-ACCEPT/goal.json"));
    assert!(ro_core::acceptance::is_metadata_rel_path(".Gdd/cache.json"));
    assert!(ro_core::acceptance::is_metadata_rel_path("./.Ro/out.md"));
    assert!(!ro_core::acceptance::is_metadata_rel_path("reports/accept.md"));

    // 7. Accept the goal via CON-01 proof and verify before_you_accept succeeds deterministically on Accepted.
    let pre_accept = eng.before_you_accept("GOAL-ACCEPT").expect("before_you_accept");
    let accept_tok = sign_person_token(
        &ks,
        "rodney",
        "rodney",
        "lead",
        compute_action_digest(
            "goal.accept",
            "GOAL-ACCEPT",
            format!("GOAL-ACCEPT:{}", pre_accept.digest).as_bytes(),
        ),
        1_733_010_000,
        1_733_010_300,
        "c1c2c3d4e5f60718293a4b5c6d7e8f04",
    )
    .unwrap();
    eng.goal_accept(
        "GOAL-ACCEPT",
        "agent",
        home.path(),
        ApprovalSubmission::Proof(ApprovalProof::PersonSigned(accept_tok)),
    )
    .expect("goal_accept succeeds");

    let report_accepted_1 = eng.before_you_accept("GOAL-ACCEPT").expect("report accepted 1");
    let report_accepted_2 = eng.before_you_accept("GOAL-ACCEPT").expect("report accepted 2");
    assert_eq!(report_accepted_1.status, GoalStatus::Accepted);
    assert!(report_accepted_1.uncovered_code_paths.is_empty());
    assert!(report_accepted_1.unlinked_behaviors.is_empty());
    assert_eq!(report_accepted_1.digest, report_accepted_2.digest);
}

#[test]
fn before_you_accept_surfaces_ignored_blocking_findings_with_rationale_and_consequence() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_733_020_000);
    let tty = OkTtyReader;
    let eng = RoEngine::init(
        dir.path(),
        "ignored-blocking-repo",
        Some("repo-ignored-block".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init")
    .with_tty_reader(&tty);

    eng.area_add("AREA-UX", "UX", "UX").expect("area_add");
    eng.outcome_add(
        "O-IGN",
        "Ignored blocking findings are surfaced in acceptance reports",
        Some("AREA-UX".to_string()),
        vec!["Ignored blocking section renders".to_string()],
    )
    .expect("outcome_add");
    force_confirm_outcome(dir.path(), "O-IGN");
    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-IGN".to_string(),
        title: "Verify Ignored Blocking Findings".to_string(),
        outcome_id: "O-IGN".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("ignored blocking test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Ignored blockers appear".to_string()],
        constraints: vec![],
        actor: "agent".to_string(),
    })
    .expect("goal_create");

    let b1 = eng
        .finding_add_with_consequence(
            "GOAL-IGN",
            "Ignored blocker with consequence",
            FindingSeverity::Blocking,
            "Needs follow-up hardening",
            Some("Leaves fallback path single-threaded until next sprint".to_string()),
            "reviewer",
        )
        .unwrap();
    // Unverified finding_ignore on a blocking finding must refuse
    assert!(eng
        .finding_ignore("GOAL-IGN", &b1.id, "Bypass check", "lead")
        .is_err());
    eng.finding_ignore_verified(
        "GOAL-IGN",
        &b1.id,
        "Tracked in backlog after perf sign-off",
        "lead",
        home.path(),
        Some(ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        }),
    )
    .unwrap();

    let b2 = eng
        .finding_add_with_consequence(
            "GOAL-IGN",
            "Ignored blocker without consequence",
            FindingSeverity::Blocking,
            "Skipped edge check",
            None,
            "reviewer",
        )
        .unwrap();
    eng.finding_ignore_verified(
        "GOAL-IGN",
        &b2.id,
        "Accepted risk for preview",
        "lead",
        home.path(),
        Some(ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        }),
    )
    .unwrap();

    let b3 = eng
        .finding_add_with_consequence(
            "GOAL-IGN",
            "Resolved blocker",
            FindingSeverity::Blocking,
            "Fixed before close",
            Some("Would crash if unresolved".to_string()),
            "reviewer",
        )
        .unwrap();
    eng.finding_resolve("GOAL-IGN", &b3.id, "Fixed cleanly", "coder")
        .unwrap();

    let r1 = eng.before_you_accept("GOAL-IGN").expect("report 1");
    let r2 = eng.before_you_accept("GOAL-IGN").expect("report 2");
    assert_eq!(r1.digest, r2.digest);
    assert!(r1.non_blocking_findings.is_empty());
    assert_eq!(r1.ignored_blocking_findings.len(), 2);

    assert_eq!(r1.ignored_blocking_findings[0].id, b1.id);
    assert_eq!(
        r1.ignored_blocking_findings[0].resolution.as_deref(),
        Some("Tracked in backlog after perf sign-off")
    );
    assert_eq!(
        r1.ignored_blocking_findings[0].consequence.as_deref(),
        Some("Leaves fallback path single-threaded until next sprint")
    );
    assert!(!r1.ignored_blocking_findings[0].consequence_missing);

    assert_eq!(r1.ignored_blocking_findings[1].id, b2.id);
    assert_eq!(
        r1.ignored_blocking_findings[1].resolution.as_deref(),
        Some("Accepted risk for preview")
    );
    assert!(r1.ignored_blocking_findings[1].consequence.is_none());
    assert!(r1.ignored_blocking_findings[1].consequence_missing);

    assert!(r1
        .markdown
        .contains("| Open Blocking Findings | 0 |\n| Ignored Blocking Findings | 2 (1 missing consequence) |"));
    let idx_non_blocking = r1
        .markdown
        .find("## Non-Blocking Findings & Unresolved Consequences")
        .expect("non-blocking heading");
    let idx_ignored_blocking = r1
        .markdown
        .find("## Ignored Blocking Findings")
        .expect("ignored blocking heading");
    assert!(
        idx_ignored_blocking > idx_non_blocking,
        "Ignored Blocking Findings must follow Non-Blocking Findings"
    );
    assert!(r1.markdown.contains("Tracked in backlog after perf sign-off"));
    assert!(r1
        .markdown
        .contains("Leaves fallback path single-threaded until next sprint"));
    assert!(r1.markdown.contains("Accepted risk for preview"));
    assert!(r1.markdown.contains("**MISSING CONSEQUENCE**"));
    assert!(!r1.markdown.contains(&b3.id));
    assert!(!r1.markdown.contains("Resolved blocker"));
}

// verifies: B-bc9951a2, B-a0f76f7c, B-362d9391
#[test]
fn adversarial_brief_ingestion_and_acceptance_notes_work_end_to_end() {
    use ro_core::adversarial::{
        parse_and_validate_adversarial_report, AdversarialRole, ReportParseOutcome,
        ADVERSARIAL_PROTOCOL_V1, REPORT_BEGIN_MARKER, REPORT_END_MARKER,
    };

    let dir = TempDir::new().expect("tempdir");
    let clock = TestClock(1_733_020_000);
    let eng = RoEngine::init(
        dir.path(),
        "adv-core-repo",
        Some("repo-adv-core".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init");
    seed_confirmed_outcome(dir.path(), "O-ADV");

    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-ADV-ENG".to_string(),
        title: "Native adversarial verification".to_string(),
        outcome_id: "O-ADV".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Planned,
            deliverable_ref: Some("DEL-02@v1".to_string()),
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: None,
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Criterion one holds".to_string()],
        constraints: vec!["Zero shell execution".to_string()],
        actor: "tester".to_string(),
    })
    .expect("goal_create");

    // 1. Advisor review fails on dishonest pass with blocking + minor findings + note
    let adv_brief = eng
        .assemble_adversarial_brief(
            "GOAL-ADV-ENG",
            AdversarialRole::Advisor,
            Some("abc123".to_string()),
        )
        .expect("advisor brief");
    assert!(adv_brief.text.starts_with("Advisor review brief: GOAL-ADV-ENG\n"));
    assert_eq!(adv_brief.round, 1);

    let adv_raw = format!(
        "{REPORT_BEGIN_MARKER}\n{}\n{REPORT_END_MARKER}\n",
        serde_json::json!({
            "protocol": ADVERSARIAL_PROTOCOL_V1,
            "request_id": adv_brief.request_id,
            "goal_id": "GOAL-ADV-ENG",
            "role": "advisor",
            "complete": true,
            "coverage": [
                { "check_id": "SC-0001", "status": "met", "rationale": "Mostly ok" },
                { "check_id": "CON-0001", "status": "met", "rationale": "Zero shell" }
            ],
            "findings": [
                {
                    "severity": "blocking",
                    "title": "Unchecked parser branch",
                    "description": "Accepts unrecognized value",
                    "consequence": "Silent wrong decision",
                    "effort_to_fix": { "effort": "small", "scope_note": "1-2 files + unit test" }
                },
                {
                    "severity": "minor",
                    "title": "Verbose help line",
                    "description": "Could be tighter",
                    "consequence": "Slightly longer CLI help",
                    "effort_to_fix": { "effort": "trivial" }
                },
                {
                    "severity": "note",
                    "title": "Advisor observation",
                    "description": "Good test layout",
                    "effort_to_fix": { "effort": "trivial" }
                }
            ],
            "proposed_verdict": "pass"
        })
    );
    let adv_val = match parse_and_validate_adversarial_report(&adv_raw, &adv_brief) {
        ReportParseOutcome::Valid(v) => v,
        other => panic!("expected Valid, got {other:?}"),
    };
    assert_eq!(adv_val.effective_verdict, EvidenceVerdict::Fail);

    let adv_res = eng
        .record_adversarial_result(
            "GOAL-ADV-ENG",
            &adv_brief,
            &adv_val,
            "claude:acp",
            false,
            Some("abc123".to_string()),
        )
        .expect("record advisor");
    assert_eq!(adv_res.round, 1);
    assert_eq!(adv_res.finding_ids.len(), 2);
    assert!(adv_res.evidence.is_some());
    assert!(adv_res.certification.is_none());

    // Resolve blocking finding so certifier pass succeeds and check round=2 brief sees prior history
    eng.finding_resolve("GOAL-ADV-ENG", &adv_res.finding_ids[0], "Added closed match", "coder")
        .unwrap();

    let cert_brief = eng
        .assemble_adversarial_brief(
            "GOAL-ADV-ENG",
            AdversarialRole::Certifier,
            Some("def456".to_string()),
        )
        .expect("cert brief");
    assert!(cert_brief.text.starts_with("Certification brief: GOAL-ADV-ENG\n"));
    assert!(cert_brief.text.contains("Unchecked parser branch"));

    let cert_raw = format!(
        "{REPORT_BEGIN_MARKER}\n{}\n{REPORT_END_MARKER}\n",
        serde_json::json!({
            "protocol": ADVERSARIAL_PROTOCOL_V1,
            "request_id": cert_brief.request_id,
            "goal_id": "GOAL-ADV-ENG",
            "role": "certifier",
            "complete": true,
            "coverage": [
                { "check_id": "SC-0001", "status": "met", "rationale": "Verified fixed parser" },
                { "check_id": "CON-0001", "status": "met", "rationale": "Zero shell confirmed" }
            ],
            "findings": [
                {
                    "severity": "note",
                    "title": "Coverage note",
                    "description": "Regression test covers unrecognized input",
                    "effort_to_fix": { "effort": "trivial" }
                }
            ],
            "proposed_verdict": "pass"
        })
    );
    let cert_val = match parse_and_validate_adversarial_report(&cert_raw, &cert_brief) {
        ReportParseOutcome::Valid(v) => v,
        other => panic!("expected Valid, got {other:?}"),
    };
    assert_eq!(cert_val.effective_verdict, EvidenceVerdict::Pass);

    let cert_res = eng
        .record_adversarial_result(
            "GOAL-ADV-ENG",
            &cert_brief,
            &cert_val,
            "codex:exec",
            false,
            Some("def456".to_string()),
        )
        .expect("record cert");
    assert_eq!(cert_res.round, 1);
    assert!(cert_res.certification.is_some());
    assert_eq!(cert_res.notes, vec!["Coverage note: Regression test covers unrecognized input"]);

    let accept_rpt = eng.before_you_accept("GOAL-ADV-ENG").expect("before_you_accept");
    assert!(accept_rpt.markdown.contains("### Certification Notes"));
    assert!(accept_rpt
        .markdown
        .contains("Coverage note: Regression test covers unrecognized input"));
    assert!(accept_rpt.markdown.contains("Slightly longer CLI help"));
}

// verifies: B-29645faa
#[test]
fn slice1_close_gate_enforces_confirmed_outcome_latest_evidence_defect_and_verifies_anchors() {
    let dir = TempDir::new().expect("tempdir");
    let home = TempDir::new().expect("home");
    let clock = TestClock(1_733_050_000);
    let tty = OkTtyReader;
    let eng = RoEngine::init(
        dir.path(),
        "slice1-gates",
        Some("repo-slice1".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .expect("init")
    .with_tty_reader(&tty);

    eng.area_add("AREA-1", "Core", "Core area").expect("area_add");
    eng.outcome_add(
        "O-1",
        "All Slice 1 close gates enforce invariants",
        Some("AREA-1".to_string()),
        vec!["gates fail closed".to_string()],
    )
    .expect("outcome_add");
    // Confirmed while behaviors/goals are created (write guards), then reverted to proposed to
    // exercise the close-gate refusal for unconfirmed outcomes.
    force_confirm_outcome(dir.path(), "O-1");
    eng.behavior_add(
        "B-SLICE1",
        "O-1",
        "Slice 1 behavior verified on disk",
        vec!["src/mod.rs".to_string()],
    )
    .expect("behavior_add");
    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-S1".to_string(),
        title: "Slice 1 gates".to_string(),
        outcome_id: "O-1".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("slice1 test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Slice 1 passes".to_string()],
        constraints: vec![],
        actor: "agent".to_string(),
    })
    .expect("goal_create");
    set_outcome_status(dir.path(), "O-1", "proposed");

    let work = eng
        .work_add(
            "GOAL-S1",
            "Implement slice 1 test module",
            "engineering",
            "implement",
            vec!["src/mod.rs".to_string()],
            "agent",
        )
        .expect("work_add");
    eng.work_start("GOAL-S1", &work.id, "agent").expect("work_start");
    fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
    fs::write(
        dir.path().join("src/mod.rs"),
        "// governs: B-SLICE1\npub fn f() {}\n",
    )
    .expect("write src/mod.rs");
    eng.work_done(
        "GOAL-S1",
        &work.id,
        vec!["src/mod.rs".to_string()],
        "Implemented",
        "agent",
    )
    .expect("work_done");

    // 1. Register test entry claiming covers B-SLICE1 without an actual verifies: file on disk.
    eng.test_register(
        "GOAL-S1",
        "tests/**.rs",
        vec!["echo".to_string()],
        vec!["B-SLICE1".to_string()],
        "agent",
    )
    .expect("test_register");

    // Audit must fail for BOTH unconfirmed outcome AND missing on-disk verifies: anchor.
    let audit_unconfirmed = eng.audit("GOAL-S1").expect("audit");
    assert!(!audit_unconfirmed.ok);
    assert!(audit_unconfirmed
        .issues
        .iter()
        .any(|i| i.contains("must be confirmed before close")));
    assert!(audit_unconfirmed
        .issues
        .iter()
        .any(|i| i.contains("missing a `verifies: B-SLICE1` test anchor on disk")));

    // Confirm outcome and write separate test file with verifies: B-SLICE1.
    eng.outcome_confirm(
        "O-1",
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .expect("outcome_confirm");
    fs::create_dir_all(dir.path().join("tests")).expect("mkdir tests");
    fs::write(
        dir.path().join("tests/slice1_test.rs"),
        "// verifies: B-SLICE1\n#[test] fn ok() {}\n",
    )
    .expect("write test");
    assert!(eng.audit("GOAL-S1").expect("audit clean").ok);

    // 2. Failing latest evidence and unknown evidence subject must fail audit; newer pass clears failure.
    let bad_sub = eng
        .evidence_record(
            "GOAL-S1",
            "UNKNOWN-SUBJECT",
            EvidenceKind::Test,
            EvidenceVerdict::Pass,
            "bogus subject",
            "coder",
            None,
            false,
        )
        .expect("evidence_record");
    assert_eq!(bad_sub.subject_id, "UNKNOWN-SUBJECT");
    let audit_bad_sub = eng.audit("GOAL-S1").expect("audit unknown subject");
    assert!(!audit_bad_sub.ok);
    assert!(audit_bad_sub
        .issues
        .iter()
        .any(|i| i.contains("unknown subject")));

    // Start fresh goal for evidence fail -> pass & finding transitions
    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-S2".to_string(),
        title: "Slice 1 gates 2".to_string(),
        outcome_id: "O-1".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("slice1 test 2".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Slice 1 evidence passes".to_string()],
        constraints: vec![],
        actor: "agent".to_string(),
    })
    .expect("goal_create s2");
    eng.evidence_record(
        "GOAL-S2",
        "GOAL-S2",
        EvidenceKind::Manual,
        EvidenceVerdict::Fail,
        "broken manual verification",
        "reviewer",
        None,
        false,
    )
    .expect("fail evidence");
    let audit_fail_ev = eng.audit("GOAL-S2").expect("audit fail ev");
    assert!(!audit_fail_ev.ok);
    assert!(audit_fail_ev.issues.iter().any(|i| i.contains("failed")));

    eng.evidence_record(
        "GOAL-S2",
        "GOAL-S2",
        EvidenceKind::Manual,
        EvidenceVerdict::Pass,
        "fixed manual verification",
        "reviewer",
        None,
        false,
    )
    .expect("pass evidence");
    assert!(eng.audit("GOAL-S2").expect("audit recovered").ok);

    // 3. Finding guards: empty note, non-Open transition, non-blocking without TTY, terminal goal.
    let nb = eng
        .finding_add(
            "GOAL-S2",
            "Minor doc nit",
            FindingSeverity::Advisory,
            "Needs polish",
            "reviewer",
        )
        .expect("add nb");
    assert_eq!(
        eng.finding_ignore("GOAL-S2", &nb.id, "   ", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    let (ignored_nb, rcpt) = eng
        .finding_ignore_verified("GOAL-S2", &nb.id, "Acceptable nit", "lead", home.path(), None)
        .expect("non-blocking ignore without approval");
    assert!(rcpt.is_none());
    assert_eq!(ignored_nb.status, ro_core::types::FindingStatus::Ignored);
    assert_eq!(
        eng.finding_resolve("GOAL-S2", &nb.id, "Late resolve", "coder")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert_eq!(
        eng.finding_ignore("GOAL-S2", &nb.id, "Late ignore", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert_eq!(
        eng.finding_ignore_verified("GOAL-S2", &nb.id, "  ", "lead", home.path(), None)
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.finding_ignore_verified("GOAL-S2", &nb.id, "Duplicate verified ignore", "lead", home.path(), None)
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    // 4. Defect behavior blocks audit and goal_accept_with_reviewed rejects wrong digest.
    let defect_b = ro_store::store::BehaviorRecord {
        schema_version: ro_store::store::STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-DEFECT1".to_string(),
        outcome_id: "O-1".to_string(),
        supports: Vec::new(),
        statement: "Broken behavior".to_string(),
        status: BehaviorStatus::Defect,
        applies_to: vec!["src/mod.rs".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        updated_at: "2026-12-01T00:00:00Z".to_string(),
    };
    eng.store().write_behavior(&defect_b).expect("write defect behavior");
    let audit_defect = eng.audit("GOAL-S2").expect("audit defect");
    assert!(!audit_defect.ok);
    assert!(audit_defect
        .issues
        .iter()
        .any(|i| i.contains("marked defect")));

    // Clear defect behavior by retiring it, close GOAL-S2 cleanly, test reviewed digest mismatch vs match
    eng.behavior_retire("B-DEFECT1").expect("retire defect");
    eng.test_record_run("GOAL-S2", true, false, Some("abc".to_string()), "ok", "coder")
        .expect("test run");
    eng.certify_record(
        "GOAL-S2",
        EvidenceVerdict::Pass,
        false,
        Some("abc".to_string()),
        "ok",
        "certifier",
    )
    .expect("certify");
    record_required_evidence(&eng, "GOAL-S2");
    // Advisory finding recorded while the goal is still open (closed goals refuse new findings).
    let open_after_close = eng
        .finding_add(
            "GOAL-S2",
            "Post accept note",
            FindingSeverity::Advisory,
            "Later",
            "reviewer",
        )
        .expect("finding_add");
    eng.goal_close("GOAL-S2", "agent").expect("close GOAL-S2");
    let rpt = eng.before_you_accept("GOAL-S2").expect("report");
    let wrong_err = eng
        .goal_accept_with_reviewed(
            "GOAL-S2",
            Some("sha256:0000000000000000000000000000000000000000000000000000000000000000"),
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err();
    assert_eq!(wrong_err.code_str(), "invalid_state_transition");
    let (accepted_view, _) = eng
        .goal_accept_with_reviewed(
            "GOAL-S2",
            Some(&rpt.digest),
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .expect("accept with matching reviewed digest");
    assert_eq!(accepted_view.goal.status, GoalStatus::Accepted);

    // Terminal goal refuses new findings and finding ignore
    assert_eq!(
        eng.finding_add("GOAL-S2", "Too late", FindingSeverity::Advisory, "Later", "reviewer")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert_eq!(
        eng.finding_ignore("GOAL-S2", &open_after_close.id, "Ignored", "lead")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    // 5. FIND-0007 + preflight unowned surfaces check:
    // Recording passing evidence against goal constraint CON-0001 must pass audit(), preflight(), and goal_close().
    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-S3-CON".to_string(),
        title: "Constraint evidence goal".to_string(),
        outcome_id: "O-1".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("constraint evidence test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["Constraints verified cleanly".to_string()],
        constraints: vec!["CON-0001: Preserve behavior".to_string()],
        actor: "agent".to_string(),
    })
    .expect("goal_create s3");
    eng.evidence_record(
        "GOAL-S3-CON",
        "CON-0001",
        EvidenceKind::Test,
        EvidenceVerdict::Pass,
        "Verified CON-0001 preservation constraint",
        "agent",
        None,
        false,
    )
    .expect("evidence_record CON-0001");
    let audit_con = eng.audit("GOAL-S3-CON").expect("audit CON-0001");
    assert!(audit_con.ok, "CON-0001 evidence should pass audit: {:?}", audit_con.issues);
    eng.test_record_run("GOAL-S3-CON", true, false, Some("abc".to_string()), "ok", "coder")
        .expect("test run s3");
    eng.certify_record(
        "GOAL-S3-CON",
        EvidenceVerdict::Pass,
        false,
        Some("abc".to_string()),
        "ok",
        "certifier",
    )
    .expect("certify s3");
    let pre_s3 = eng.preflight("GOAL-S3-CON", false, Some("abc".to_string())).expect("preflight s3");
    assert!(pre_s3.ok, "preflight with CON-0001 evidence must pass: {:?}", pre_s3.issues);

    // Unowned surface on disk makes preflight surfaces_ok=false AND ok=false consistently.
    eng.surfaces_sync().expect("surfaces_sync");
    let manifest_path = dir.path().join(".ro/surfaces-manifest.json");
    let mut manifest: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();
    let entries = manifest["entries"].as_array_mut().unwrap();
    entries.remove(0);
    fs::write(&manifest_path, serde_json::to_string_pretty(&manifest).unwrap()).unwrap();
    let pre_unowned = eng
        .preflight("GOAL-S3-CON", false, Some("abc".to_string()))
        .expect("preflight with unowned surface");
    assert!(!pre_unowned.surfaces_ok);
    assert!(!pre_unowned.ok);
    assert!(pre_unowned
        .surfaces_issues
        .iter()
        .any(|i| i.contains("unowned")));
    // Restore manifest and verify goal_close succeeds with CON-0001 evidence!
    fs::remove_file(&manifest_path).unwrap();
    record_required_evidence(&eng, "GOAL-S3-CON");
    eng.goal_close("GOAL-S3-CON", "agent").expect("goal_close with CON-0001 evidence");
}

// verifies: B-29645faa
#[test]
fn audit_language_aware_traceability_rejects_js_string_fakes_and_keeps_rust_and_js_real_anchors() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let clock = TestClock(1_733_060_000);
    let tty = OkTtyReader;
    let eng = RoEngine::init(
        dir.path(),
        "lang-ws",
        Some("repo-lang".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .unwrap()
    .with_tty_reader(&tty);

    eng.area_add("A1", "Area 1", "Area 1 desc").unwrap();
    eng.outcome_add(
        "O-L1",
        "Language-aware outcome",
        Some("A1".to_string()),
        vec!["traceability passes".to_string()],
    )
    .unwrap();
    eng.outcome_confirm(
        "O-L1",
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.behavior_add(
        "B-L1",
        "O-L1",
        "Language-aware check",
        vec!["src/**".to_string()],
    )
    .unwrap();

    fs::create_dir_all(dir.path().join("src")).unwrap();
    fs::create_dir_all(dir.path().join("tests")).unwrap();
    fs::write(
        dir.path().join("src/app.js"),
        "const cfg = { note: 'see // governs: B-L1', pat: 'foo/*bar' };\nconst fake = \"governs: B-L1\";\n",
    )
    .unwrap();
    fs::write(
        dir.path().join("tests/app.test.js"),
        "const msg = 'a' + 'note // verifies: B-L1';\n",
    )
    .unwrap();

    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-LANG-1".to_string(),
        title: "Lang Traceability".to_string(),
        outcome_id: "O-L1".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "agent".to_string(),
            break_glass_reason: Some("standalone".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["anchors valid".to_string()],
        constraints: vec![],
        actor: "agent".to_string(),
    })
    .unwrap();
    let w = eng
        .work_add(
            "GOAL-LANG-1",
            "W1",
            "engineering",
            "implement",
            vec!["src/app.js".to_string()],
            "agent",
        )
        .unwrap();
    eng.work_start("GOAL-LANG-1", &w.id, "agent").unwrap();
    eng.work_done(
        "GOAL-LANG-1",
        &w.id,
        vec!["src/app.js".to_string()],
        "done",
        "agent",
    )
    .unwrap();

    let fake_audit = eng.audit("GOAL-LANG-1").unwrap();
    assert!(
        !fake_audit.ok,
        "fake anchors in JS single-quoted strings must NOT pass audit"
    );
    assert!(
        fake_audit.issues.iter().any(|i| i.contains("governs:")),
        "expected missing governs anchor issue: {:?}",
        fake_audit.issues
    );
    assert!(
        fake_audit.issues.iter().any(|i| i.contains("verifies:")),
        "expected missing verifies anchor issue: {:?}",
        fake_audit.issues
    );

    // Now write real anchors past odd double quotes inside JS single quotes and Rust dyn lifetimes before '"'.
    fs::write(
        dir.path().join("src/app.js"),
        "if (html.includes('href=\"')) {}\n// governs: B-L1\n",
    )
    .unwrap();
    fs::write(
        dir.path().join("tests/t.rs"),
        "pub fn f() { let _ = |x: &(dyn std::fmt::Display + 'static)| x.to_string().trim_matches('\"'); }\n// verifies: B-L1\n#[test] fn ok() {}\n",
    )
    .unwrap();
    let real_audit = eng.audit("GOAL-LANG-1").unwrap();
    assert!(
        real_audit.ok,
        "real anchors after href=\" and &(dyn + 'static) + '\"' must pass: {:?}",
        real_audit.issues
    );
}

// verifies: B-7e012129
#[test]
fn slice2_state_machine_uniqueness_locks_and_views() {
    use ro_core::types::{PlanStatus, WorkItemStatus};

    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let clock = TestClock(1_700_000_000);
    let tty = OkTtyReader;
    let eng = RoEngine::init(
        dir.path(),
        "Slice 2 Repo",
        Some("slice2-repo".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .unwrap()
    .with_tty_reader(&tty);

    // 1. SC-0001: Duplicate IDs rejected across area_add, outcome_add, idea_capture, plan_create, behavior_add, decide_request_with_id
    eng.area_add("AREA-1", "Area One", "First").unwrap();
    assert_eq!(
        eng.area_add("AREA-1", "Dup", "Dup").unwrap_err().code_str(),
        "invalid_state_transition"
    );

    eng.outcome_add("O-1", "Outcome One", Some("AREA-1".to_string()), vec![])
        .unwrap();
    assert_eq!(
        eng.outcome_add("O-1", "Dup", None, vec![])
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    eng.idea_capture("IDEA-1", "Idea One", "desc", vec![]).unwrap();
    assert_eq!(
        eng.idea_capture("IDEA-1", "Dup", "desc", vec![])
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    eng.plan_create("PLAN-1", "Plan One", Some("IDEA-1".to_string()), "summary")
        .unwrap();
    assert_eq!(
        eng.plan_create("PLAN-1", "Dup", None, "summary")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    // Behaviors may only reference confirmed outcomes; confirm directly, then restore `proposed`
    // so the later confirm/double-confirm assertions still exercise the state machine.
    force_confirm_outcome(dir.path(), "O-1");
    eng.behavior_add("B-S2-1", "O-1", "First behavior", vec!["src/**".to_string()])
        .unwrap();
    assert_eq!(
        eng.behavior_add("B-S2-1", "O-1", "Dup", vec!["src/**".to_string()])
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    set_outcome_status(dir.path(), "O-1", "proposed");

    // 2. SC-0002: Confirm/approve transitions and double-transition rejection + plan_close closed machine
    eng.area_confirm(
        "AREA-1",
        "rodney",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    // Second confirmation must fail cleanly without touching canonical state
    assert_eq!(
        eng.area_confirm(
            "AREA-1",
            "rodney",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_state_transition"
    );

    eng.outcome_confirm(
        "O-1",
        "rodney",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    assert_eq!(
        eng.outcome_confirm(
            "O-1",
            "rodney",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_state_transition"
    );

    // plan_close rejects Draft -> Closed
    assert_eq!(
        eng.plan_close("PLAN-1").unwrap_err().code_str(),
        "invalid_state_transition"
    );
    eng.plan_approve(
        "PLAN-1",
        "rodney",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    assert_eq!(
        eng.plan_approve(
            "PLAN-1",
            "rodney",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_state_transition"
    );
    let closed_plan = eng.plan_close("PLAN-1").unwrap();
    assert_eq!(closed_plan.status, PlanStatus::Closed);
    // Double close rejected
    assert_eq!(
        eng.plan_close("PLAN-1").unwrap_err().code_str(),
        "invalid_state_transition"
    );

    // idea_set_status closed transition graph
    assert_eq!(
        eng.idea_set_status("IDEA-1", IdeaStatus::Active)
            .unwrap_err()
            .code_str(),
        "invalid_state_transition",
        "idea self-transition must be rejected"
    );
    let parked = eng.idea_set_status("IDEA-1", IdeaStatus::Parked).unwrap();
    assert_eq!(parked.status, IdeaStatus::Parked);
    let active_again = eng.idea_set_status("IDEA-1", IdeaStatus::Active).unwrap();
    assert_eq!(active_again.status, IdeaStatus::Active);
    let promoted = eng.idea_set_status("IDEA-1", IdeaStatus::Promoted).unwrap();
    assert_eq!(promoted.status, IdeaStatus::Promoted);
    assert_eq!(
        eng.idea_set_status("IDEA-1", IdeaStatus::Discarded)
            .unwrap_err()
            .code_str(),
        "invalid_state_transition",
        "promoted idea is terminal"
    );

    // behavior_retire allows Active -> Retired and Defect -> Retired, rejects Retired -> Retired
    let retired = eng.behavior_retire("B-S2-1").unwrap();
    assert_eq!(retired.status, BehaviorStatus::Retired);
    assert_eq!(
        eng.behavior_retire("B-S2-1").unwrap_err().code_str(),
        "invalid_state_transition"
    );
    let defect_b = ro_store::store::BehaviorRecord {
        schema_version: ro_store::store::STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-DEF-2".to_string(),
        outcome_id: "O-1".to_string(),
        supports: Vec::new(),
        statement: "Defect behavior".to_string(),
        status: BehaviorStatus::Defect,
        applies_to: vec!["src/defect.rs".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-03T00:00:00Z".to_string(),
        updated_at: "2026-12-03T00:00:00Z".to_string(),
    };
    eng.store().write_behavior(&defect_b).unwrap();
    let retired_defect = eng.behavior_retire("B-DEF-2").unwrap();
    assert_eq!(retired_defect.status, BehaviorStatus::Retired);

    // 3. Create goal, test decide_request_with_id uniqueness + empty question refusal
    eng.goal_create(CreateGoalInput {
        goal_id: "GOAL-S2".to_string(),
        title: "Slice 2 Goal".to_string(),
        outcome_id: "O-1".to_string(),
        provenance: GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("slice 2 engine test".to_string()),
            reconciliation_ref: None,
        },
        handoff: None,
        criteria: vec!["state transitions valid".to_string()],
        constraints: vec![],
        actor: "planner".to_string(),
    })
    .unwrap();

    assert_eq!(
        eng.decide_request_with_id("GOAL-S2", None, "   ", vec![], true, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    let dec_explicit = eng
        .decide_request_with_id(
            "GOAL-S2",
            Some("DEC-0001"),
            "Explicit question",
            vec!["a".to_string(), "b".to_string()],
            false,
            "agent",
        )
        .unwrap();
    assert_eq!(dec_explicit.id, "DEC-0001");
    assert_eq!(
        eng.decide_request_with_id(
            "GOAL-S2",
            Some("DEC-0001"),
            "Duplicate ID",
            vec!["a".to_string(), "b".to_string()],
            false,
            "agent",
        )
        .unwrap_err()
        .code_str(),
        "invalid_state_transition"
    );
    // Auto-generated ID skips existing explicit DEC-0001 cleanly
    let dec_auto = eng
        .decide_request("GOAL-S2", "Auto question", vec!["x".to_string(), "y".to_string()], false, "agent")
        .unwrap();
    assert_eq!(dec_auto.id, "DEC-0002");

    // Resolve both decisions so work_done / next checks proceed cleanly
    // Batch 2B Slice 1: agent decisions resolve with live CON-01 proof (or a PASS receipt).
    let tty_proof = || Some(ApprovalSubmission::InteractiveTty { approver_id: "rodney".to_string() });
    eng.decide_resolve("GOAL-S2", "DEC-0001", "a", "ok", "agent", Some(home.path()), tty_proof())
        .unwrap();
    eng.decide_resolve("GOAL-S2", "DEC-0002", "x", "ok", "agent", Some(home.path()), tty_proof())
        .unwrap();

    // 4. SC-0002 & SC-0003: work_start transitions + work_done cumulative deduplicated changed_paths
    let work = eng
        .work_add(
            "GOAL-S2",
            "Work item",
            "engineering",
            "implement",
            vec!["src/a.rs".to_string()],
            "planner",
        )
        .unwrap();
    let started = eng.work_start("GOAL-S2", &work.id, "coder").unwrap();
    assert_eq!(started.status, WorkItemStatus::Active);
    // Double start rejected
    assert_eq!(
        eng.work_start("GOAL-S2", &work.id, "coder")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    fs::create_dir_all(dir.path().join("src")).unwrap();
    fs::write(dir.path().join("src/a.rs"), "// a\n").unwrap();
    fs::write(dir.path().join("src/b.rs"), "// b\n").unwrap();
    fs::write(dir.path().join("src/c.rs"), "// c\n").unwrap();

    let done1 = eng
        .work_done(
            "GOAL-S2",
            &work.id,
            vec!["src/a.rs".to_string(), "src/b.rs".to_string(), "src/a.rs".to_string()],
            "first pass",
            "coder",
        )
        .unwrap();
    assert_eq!(
        done1.changed_paths,
        vec!["src/a.rs".to_string(), "src/b.rs".to_string()]
    );
    // Re-completion merges and deduplicates without wiping prior paths
    let done2 = eng
        .work_done(
            "GOAL-S2",
            &work.id,
            vec!["src/b.rs".to_string(), "src/c.rs".to_string()],
            "second pass",
            "coder",
        )
        .unwrap();
    assert_eq!(
        done2.changed_paths,
        vec![
            "src/a.rs".to_string(),
            "src/b.rs".to_string(),
            "src/c.rs".to_string()
        ]
    );
    // Re-completion with empty list preserves prior changed_paths
    let done3 = eng
        .work_done("GOAL-S2", &work.id, vec![], "third pass", "coder")
        .unwrap();
    assert_eq!(
        done3.changed_paths,
        vec![
            "src/a.rs".to_string(),
            "src/b.rs".to_string(),
            "src/c.rs".to_string()
        ]
    );
    // FIND-0002: Mixed forward/backslash relative paths normalize and deduplicate identically
    let done_sep = eng
        .work_done(
            "GOAL-S2",
            &work.id,
            vec!["src\\a.rs".to_string(), "src\\d.rs".to_string()],
            "mixed sep pass",
            "coder",
        )
        .unwrap();
    assert_eq!(
        done_sep.changed_paths,
        vec![
            "src/a.rs".to_string(),
            "src/b.rs".to_string(),
            "src/c.rs".to_string(),
            "src/d.rs".to_string(),
        ]
    );

    // FIND-0001: Exact canonical ID matching prevents case-typo reads/mutations on APFS/NTFS
    assert_eq!(eng.outcome_get("o-1").unwrap_err().code_str(), "not_found");
    assert_eq!(
        eng.area_confirm(
            "area-1",
            "rodney",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "not_found"
    );
    assert_eq!(
        eng.outcome_confirm(
            "o-1",
            "rodney",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "not_found"
    );
    assert_eq!(
        eng.idea_set_status("idea-1", IdeaStatus::Parked)
            .unwrap_err()
            .code_str(),
        "not_found"
    );
    assert_eq!(
        eng.plan_approve(
            "plan-1",
            "rodney",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "not_found"
    );
    assert_eq!(eng.plan_close("plan-1").unwrap_err().code_str(), "not_found");

    // Work item Blocked / Waived cannot transition to Done; non-Active goal rejects work_start/work_done
    let mut blocked_work = eng
        .work_add("GOAL-S2", "Blocked work", "engineering", "implement", vec![], "planner")
        .unwrap();
    blocked_work.status = WorkItemStatus::Blocked;
    let mut detail = eng.goal_get("GOAL-S2").unwrap().detail;
    detail
        .work_items
        .iter_mut()
        .find(|w| w.id == blocked_work.id)
        .unwrap()
        .status = WorkItemStatus::Blocked;
    ro_store::atomic::atomic_write_json(
        &eng.store().ro_dir().join("goals/GOAL-S2/detail.json"),
        &detail,
    )
    .unwrap();

    assert_eq!(
        eng.work_start("GOAL-S2", &blocked_work.id, "coder")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert_eq!(
        eng.work_done("GOAL-S2", &blocked_work.id, vec![], "nope", "coder")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    // 5. SC-0004: next() surfaces blocked work item, Paused/AwaitingHuman/Accepted/Cancelled goal states,
    // unknown --goal returns not_found, outcome_get returns full view, config_pin works under lock.
    let next_blocked_item = eng.next(Some("GOAL-S2")).unwrap();
    assert_eq!(next_blocked_item.action, "blocked");
    assert_eq!(next_blocked_item.subject_id.as_deref(), Some(blocked_work.id.as_str()));

    assert_eq!(eng.status(Some("GOAL-NONE")).unwrap_err().code_str(), "not_found");
    assert_eq!(eng.next(Some("GOAL-NONE")).unwrap_err().code_str(), "not_found");

    // Non-Active goal rejects work_start/work_done and surfaces accurate next() action
    let mut g_rec = eng.store().read_goal("GOAL-S2").unwrap();
    g_rec.status = GoalStatus::Paused;
    eng.store().write_goal(&g_rec).unwrap();
    assert_eq!(eng.next(Some("GOAL-S2")).unwrap().action, "paused");
    assert_eq!(
        eng.work_done("GOAL-S2", &work.id, vec![], "paused", "coder")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    g_rec.status = GoalStatus::Accepted;
    eng.store().write_goal(&g_rec).unwrap();
    let next_accepted = eng.next(Some("GOAL-S2")).unwrap();
    assert_eq!(next_accepted.action, "idle");
    assert!(!next_accepted.human_authorization_required);

    let outcome_view = eng.outcome_get("O-1").unwrap();
    assert_eq!(outcome_view.outcome.id, "O-1");
    assert_eq!(outcome_view.behaviors.len(), 2);
    assert_eq!(outcome_view.goals.len(), 1);
    assert_eq!(eng.outcome_get("O-MISSING").unwrap_err().code_str(), "not_found");

    fs::create_dir_all(dir.path().join(".ro")).unwrap();
    fs::write(
        dir.path().join(".ro/tests.json"),
        r#"{"schema_version":"1.0","command":["cargo","test"]}"#,
    )
    .unwrap();
    let (pinned, _) = eng
        .config_pin(
            ConfigKind::Tests,
            ".ro/tests.json",
            "rodney",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap();
    assert_eq!(pinned.kind, ConfigKind::Tests);
}

// verifies: B-74ab0d91
#[test]
fn slice3_lossless_migration_configs_entities_and_accounting() {
    use ro_core::types::{DecisionStatus, FindingStatus, WorkItemStatus};

    let dir = TempDir::new().unwrap();
    let gdd = dir.path().join(".gdd");
    fs::create_dir_all(gdd.join("areas")).unwrap();
    fs::create_dir_all(gdd.join("outcomes")).unwrap();
    fs::create_dir_all(gdd.join("behaviors")).unwrap();
    fs::create_dir_all(gdd.join("goals/GOAL-MIG-1")).unwrap();

    fs::write(
        gdd.join("areas/AREA-1.json"),
        serde_json::to_vec_pretty(&json!({
            "id": "AREA-1",
            "name": "Core",
            "status": "confirmed"
        }))
        .unwrap(),
    )
    .unwrap();
    for oid in ["O-1", "O-2"] {
        fs::write(
            gdd.join(format!("outcomes/{oid}.json")),
            serde_json::to_vec_pretty(&json!({
                "id": oid,
                "statement": format!("Outcome {oid}"),
                "area_id": "AREA-1",
                "status": "confirmed"
            }))
            .unwrap(),
        )
        .unwrap();
    }

    // Active behavior carrying a GDD `defect` metadata object -> promoted to BehaviorStatus::Defect
    // + preserves .ro/behavior-defects/B-DEF-MIG.json
    fs::write(
        gdd.join("behaviors/B-DEF-MIG.json"),
        serde_json::to_vec_pretty(&json!({
            "id": "B-DEF-MIG",
            "statement": "Behavior with GDD defect metadata",
            "status": "active",
            "supports": ["O-1"],
            "applies_to": ["src/lib.rs"],
            "defect": {
                "report": "Fails when input contains NUL byte",
                "reported_by": "rodney",
                "at": "2026-12-03T01:00:00Z"
            }
        }))
        .unwrap(),
    )
    .unwrap();
    // Plumbing behavior + behaviors/verifications.jsonl preserved (FIND-0008)
    fs::write(
        gdd.join("behaviors/B-PLUMB-1.json"),
        serde_json::to_vec_pretty(&json!({
            "id": "B-PLUMB-1",
            "statement": "Plumbing integrity behavior",
            "status": "active",
            "plumbing": {
                "protects": "O-1",
                "reason": "Protects canonical storage lock ordering across sessions"
            },
            "applies_to": ["crates/ro-core/src/migrate.rs"]
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        gdd.join("behaviors/verifications.jsonl"),
        "{\"id\":\"B-DEF-MIG\",\"verdict\":\"verified\"}\n",
    )
    .unwrap();

    // SC-0001: GDD models.json (including served/local rungs), tests.json (coarse_command + pre_verify + api_key_env), certification.json -> .ro schemas
    fs::write(
        gdd.join("models.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": "1.0",
            "roles": {
                "coder": [
                    { "provider": "gemini", "model": "gemini-4-neon-medium", "reasoning": "medium" },
                    { "provider": "served", "harness": "codex", "format": "openai", "endpoint": "http://127.0.0.1:8080/v1", "model": "qwen2.5" },
                    { "provider": "local", "format": "anthropic", "endpoint": "https://api.example.invalid/anthropic", "model": "claude-local", "api_key_env": "ANTHROPIC_LOCAL_KEY" }
                ],
                "advisor": [
                    { "provider": "gemini", "model": "gemini-4-neon-high", "reasoning": "high" },
                    { "provider": "claude", "model": "claude-opus-5-5", "reasoning": "high" }
                ],
                "certifier": [
                    { "provider": "claude", "model": "claude-opus-5-5", "reasoning": "high" }
                ]
            },
            "rotate": { "advisor": [0, 1] }
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        gdd.join("tests.json"),
        serde_json::to_vec_pretty(&json!({
            "schema_version": "1.0",
            "pre_verify": ["cargo", "check", "--workspace"],
            "api_key_env": "TEST_API_KEY",
            "entries": [
                { "pattern": "crates/ro-store/**/*.rs", "results": "exit", "coarse_command": "set -- {files}; cargo test --offline -p ro-store" },
                { "pattern": "**/*.rs", "results": "exit", "command": "set -- {files}; cargo test --offline" }
            ]
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        gdd.join("certification.json"),
        serde_json::to_vec_pretty(&json!({
            "reviewer": "models.json#certifier",
            "invoke": ".gdd-controller/scripts/certify.sh {brief} {workspace}",
            "approved_by": "Rodney Willis"
        }))
        .unwrap(),
    )
    .unwrap();

    // SC-0003: checkpoints.json, ledger.json, migration-ledger.json, autonomy.json, authority.json accounted cleanly
    fs::write(
        gdd.join("checkpoints.json"),
        r#"{"schema_version":"1.0","checkpoints":[{"id":"CHK-1"}]}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("ledger.json"),
        r#"{"schema_version":"1.0","entries":[]}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("migration-ledger.json"),
        r#"{"schema_version":"1.0","entries":[{"id":"M-1"}]}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("autonomy.json"),
        r#"{"schema_version":"1.0","grant":{"id":"RAG-0001","approved_by":"Rodney Willis","covers":["goal start"]}}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("authority.json"),
        r#"{"schema_version":"1.0","mode":"solo"}"#,
    )
    .unwrap();

    // SC-0002 & SC-0003: goal with authority, secondary outcomes, findings, decisions, evidence, reviews, certification, superseded work item
    fs::write(
        gdd.join("goals/GOAL-MIG-1/goal.json"),
        serde_json::to_vec_pretty(&json!({
            "id": "GOAL-MIG-1",
            "status": "satisfied",
            "outcomes": ["O-1", "O-2"],
            "authority": {
                "autonomous_repairs": true,
                "scope_change": "human",
                "autonomous": { "id": "AUT-0001", "granted_by": "Rodney Willis" }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        gdd.join("goals/GOAL-MIG-1/graph.json"),
        serde_json::to_vec_pretty(&json!({
            "goal_id": "GOAL-MIG-1",
            "nodes": [
                { "id": "GOAL-MIG-1", "type": "goal", "title": "Migrated Goal", "status": "satisfied" },
                { "id": "WORK-0001", "type": "work_item", "title": "Old superseded work", "status": "superseded" },
                { "id": "WORK-0002", "type": "work_item", "title": "Actual work", "status": "done", "attributes": { "changed_paths": ["src/lib.rs"], "claim": "done" } },
                { "id": "WORK-0003", "type": "work_item", "title": "Proposed work", "status": "proposed" },
                { "id": "WORK-0004", "type": "work_item", "title": "Invalidated work", "status": "invalidated" },
                {
                    "id": "FIND-0001",
                    "type": "finding",
                    "title": "Pending blocking defect",
                    "status": "pending",
                    "attributes": {
                        "blocking": true,
                        "why": "Missing guard",
                        "consequence": "Allows invalid transition"
                    }
                },
                {
                    "id": "FIND-0002",
                    "type": "finding",
                    "title": "Blocked verification finding",
                    "status": "blocked",
                    "attributes": {
                        "classification": "verification_failure",
                        "blocking": true,
                        "summary": "Blocked pending repair"
                    }
                },
                {
                    "id": "CON-0001",
                    "type": "constraint",
                    "title": "Preserve existing behavior B-MIG-1",
                    "status": "verified",
                    "attributes": { "behavior_id": "B-MIG-1" }
                },
                {
                    "id": "CON-0002",
                    "type": "constraint",
                    "title": "",
                    "status": "pending",
                    "attributes": { "statement": "Statement fallback constraint", "behavior_id": "B-MIG-2" }
                },
                {
                    "id": "CON-0003",
                    "type": "constraint",
                    "title": "Retired superseded constraint",
                    "status": "superseded",
                    "attributes": { "behavior_id": "B-OLD" }
                },
                {
                    "id": "SC-0001",
                    "type": "success_criterion",
                    "title": "Criterion pending",
                    "status": "pending"
                },
                {
                    "id": "DEC-0002",
                    "type": "decision",
                    "title": "Agent assessment decision",
                    "status": "resolved",
                    "attributes": {
                        "question": "Apply safe cleanup?",
                        "options": ["Yes", "No"],
                        "choice": "Yes",
                        "routing": "assessment"
                    }
                },
                {
                    "id": "SRC-0001",
                    "type": "source_change",
                    "title": "1 path",
                    "status": "done",
                    "attributes": { "paths": ["crates/ro-core/src/migrate.rs"] }
                },
                {
                    "id": "PROP-0001",
                    "type": "specification",
                    "title": "Proposal for DEC-0001",
                    "status": "proposed",
                    "attributes": { "decision_id": "DEC-0001", "choice": "Yes" }
                },
                {
                    "id": "DEC-0001",
                    "type": "decision",
                    "title": "Keep scope",
                    "status": "resolved",
                    "attributes": {
                        "question": "Keep scope?",
                        "options": ["Yes", "No"],
                        "choice": "Yes",
                        "rationale": "Preserves outcome"
                    }
                },
                {
                    "id": "EVD-0001",
                    "type": "evidence",
                    "title": "Test run passed",
                    "status": "verified",
                    "attributes": {
                        "kind": "test_run",
                        "verdict": "pass",
                        "subject_id": "GOAL-MIG-1",
                        "run_id": "RUN-20261203T010000Z-abcdef01",
                        "commit": "abcdef01",
                        "dirty": false,
                        "summary": "All tests passed"
                    }
                },
                {
                    "id": "EVD-0002",
                    "type": "evidence",
                    "title": "Certification passed",
                    "status": "verified",
                    "attributes": {
                        "kind": "certification",
                        "verdict": "pass",
                        "subject_id": "GOAL-MIG-1",
                        "certifier": "gemini-4-neon-high",
                        "summary": "All checks met",
                        "certification_provenance": {
                            "brief_fingerprint": "sha256:brief-mig-002"
                        },
                        "notes": ["Minor note carried"]
                    }
                },
                {
                    "id": "EVD-0003",
                    "type": "evidence",
                    "title": "Stale invalidated cert",
                    "status": "invalidated",
                    "attributes": {
                        "kind": "certification",
                        "subject_id": "GOAL-MIG-1",
                        "certifier": "claude-opus-5-5",
                        "summary": "Invalidated after new commit"
                    }
                },
                {
                    "id": "REV-0001",
                    "type": "review",
                    "title": "Round 1 review",
                    "status": "verified",
                    "attributes": { "verdict": "PASS" }
                }
            ]
        }))
        .unwrap(),
    )
    .unwrap();

    let clock = TestClock(1_796_300_000);
    let report = RoEngine::migrate_from_gdd(dir.path(), None, &clock)
        .expect("lossless migration must succeed");

    assert_eq!(report.findings_imported, 2);
    assert_eq!(report.decisions_imported, 2);
    assert_eq!(report.evidence_imported, 3);
    assert_eq!(report.reviews_imported, 1);
    assert_eq!(report.certifications_imported, 1);
    assert_eq!(report.secondary_outcomes_imported, 1);
    assert_eq!(report.superseded_work_items_imported, 1);
    assert_eq!(report.defect_behaviors_imported, 1);
    assert_eq!(report.source_changes_imported, 1);
    assert_eq!(report.specifications_imported, 1);
    assert_eq!(
        report.converted_configs,
        vec![
            "certification.json".to_string(),
            "models.json".to_string(),
            "tests.json".to_string(),
        ]
    );
    for expected in [
        "authority.json",
        "autonomy.json",
        "behavior-defects/B-DEF-MIG.json",
        "behavior-plumbing/B-PLUMB-1.json",
        "behaviors/verifications.jsonl",
        "checkpoints.json",
        "ledger.json",
        "legacy-gdd-tests.json",
        "migration-ledger.json",
    ] {
        assert!(
            report.accounted_legacy_artifacts.contains(&expected.to_string()),
            "expected {expected:?} in accounted_legacy_artifacts={:?}",
            report.accounted_legacy_artifacts
        );
    }

    // Verify converted .ro configs
    let models_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.path().join(".ro/models.json")).unwrap()).unwrap();
    assert_eq!(models_json["rungs"].as_array().unwrap().len(), 6);
    assert_eq!(models_json["rungs"][1]["harness"], "codex");
    assert_eq!(models_json["rungs"][1]["endpoint"], "http://127.0.0.1:8080/v1");
    assert!(models_json["rungs"][1].get("api_key_env").is_none());
    assert_eq!(models_json["rungs"][2]["harness"], "claude");
    assert_eq!(models_json["rungs"][2]["endpoint"], "https://api.example.invalid/anthropic");
    assert_eq!(models_json["rungs"][2]["api_key_env"], "ANTHROPIC_LOCAL_KEY");
    assert_eq!(models_json["rotate"]["advisor"], json!([0, 1]));

    let tests_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.path().join(".ro/tests.json")).unwrap()).unwrap();
    assert_eq!(tests_json["command"], json!(["cargo", "test", "--offline"]));
    assert_eq!(tests_json["api_key_env"], "TEST_API_KEY");
    let legacy_tests_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.path().join(".ro/legacy-gdd-tests.json")).unwrap()).unwrap();
    assert_eq!(legacy_tests_json["pre_verify"], json!(["cargo", "check", "--workspace"]));

    let cert_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.path().join(".ro/certification.json")).unwrap()).unwrap();
    assert_eq!(cert_json["mode"], "ladder");
    assert_eq!(cert_json["models_config"], ".ro/models.json");

    // Verify imported entities and index rebuild safety
    let eng = RoEngine::open(dir.path(), &clock).unwrap();
    eng.store().rebuild_index().unwrap();
    let def_beh = eng.store().read_behavior("B-DEF-MIG").unwrap();
    assert_eq!(def_beh.status, BehaviorStatus::Defect);
    assert!(dir.path().join(".ro/behavior-defects/B-DEF-MIG.json").is_file());

    let gv = eng.goal_get("GOAL-MIG-1").unwrap();
    assert_eq!(gv.detail.secondary_outcomes, vec!["O-2".to_string()]);
    assert!(gv.detail.authority.is_some());
    assert_eq!(gv.detail.findings.len(), 2);
    assert_eq!(gv.detail.findings[0].severity, FindingSeverity::Blocking);
    assert_eq!(gv.detail.findings[0].status, FindingStatus::Open);
    assert_eq!(gv.detail.findings[0].consequence.as_deref(), Some("Allows invalid transition"));
    assert_eq!(gv.detail.findings[1].status, FindingStatus::Open);
    assert_eq!(
        gv.detail.constraints,
        vec![
            "Preserve existing behavior B-MIG-1".to_string(),
            "Statement fallback constraint".to_string(),
        ]
    );
    assert_eq!(gv.detail.constraint_details.len(), 3);
    assert_eq!(gv.detail.constraint_details[0]["attributes"]["behavior_id"], "B-MIG-1");
    assert_eq!(gv.detail.constraint_details[1]["attributes"]["behavior_id"], "B-MIG-2");
    assert_eq!(gv.detail.constraint_details[2]["status"], "superseded");
    assert_eq!(gv.detail.source_changes.len(), 1);
    assert_eq!(gv.detail.source_changes[0]["id"], "SRC-0001");
    assert_eq!(gv.detail.specifications.len(), 1);
    assert_eq!(gv.detail.specifications[0]["id"], "PROP-0001");
    assert_eq!(gv.detail.decisions.len(), 2);
    let dec1 = gv.detail.decisions.iter().find(|d| d.id == "DEC-0001").unwrap();
    let dec2 = gv.detail.decisions.iter().find(|d| d.id == "DEC-0002").unwrap();
    assert_eq!(dec1.status, DecisionStatus::Resolved);
    assert_eq!(dec1.selected_option.as_deref(), Some("Yes"));
    assert!(dec1.requires_human);
    assert!(!dec2.requires_human);
    assert_eq!(gv.detail.evidence.len(), 3);
    assert_eq!(gv.detail.test_runs.len(), 1);
    assert_eq!(gv.detail.reviews.len(), 1);
    assert_eq!(gv.detail.review_rounds, 1);
    assert_eq!(gv.detail.certification_rounds, 1);
    assert_eq!(
        gv.detail.certification.as_ref().unwrap().cert_id,
        "EVD-0002"
    );
    assert_eq!(
        gv.detail.certification.as_ref().unwrap().brief_sha256.as_deref(),
        Some("sha256:brief-mig-002")
    );
    assert_eq!(gv.detail.certification.as_ref().unwrap().notes, vec!["Minor note carried"]);
    assert_eq!(gv.detail.work_items[0].status, WorkItemStatus::Superseded);
    assert_eq!(gv.detail.work_items[2].status, WorkItemStatus::Ready);
    assert_eq!(gv.detail.work_items[3].status, WorkItemStatus::Blocked);

    // Unrecognized provider/mode/defect metadata fail closed with migration_source_invalid (Rule 17)
    let bad_prov = TempDir::new().unwrap();
    fs::create_dir_all(bad_prov.path().join(".gdd")).unwrap();
    fs::write(
        bad_prov.path().join(".gdd/models.json"),
        r#"{"schema_version":"1.0","roles":{"coder":[{"provider":"bogus_llm"}]}}"#,
    )
    .unwrap();
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_prov.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    let bad_def = TempDir::new().unwrap();
    fs::create_dir_all(bad_def.path().join(".gdd/behaviors")).unwrap();
    fs::write(
        bad_def.path().join(".gdd/behaviors/B-1.json"),
        r#"{"id":"B-1","statement":"Beh","status":"active","supports":["O-1"],"defect":"not-an-object"}"#,
    )
    .unwrap();
    assert_eq!(
        RoEngine::migrate_from_gdd(bad_def.path(), None, &clock)
            .unwrap_err()
            .code_str(),
        "migration_source_invalid"
    );

    // Unrecognized graph node type, missing node type, empty constraint, unknown SC status, and unknown routing fail closed (Rule 17)
    for bad_node in [
        json!({ "id": "UNK-1", "type": "mystery_node", "title": "Unexpected" }),
        json!({ "id": "UNTYPED-1", "title": "Missing type" }),
        json!({ "id": "CON-EMPTY", "type": "constraint", "title": "   " }),
        json!({ "id": "SC-BAD", "type": "success_criterion", "title": "Bad", "status": "maybe" }),
        json!({ "id": "DEC-BAD", "type": "decision", "title": "Bad", "status": "pending", "attributes": { "routing": "alien" } }),
    ] {
        let bad_graph = TempDir::new().unwrap();
        fs::create_dir_all(bad_graph.path().join(".gdd/goals/GOAL-BAD")).unwrap();
        fs::write(
            bad_graph.path().join(".gdd/goals/GOAL-BAD/goal.json"),
            r#"{"id":"GOAL-BAD","status":"active","outcomes":["O-1"]}"#,
        )
        .unwrap();
        fs::write(
            bad_graph.path().join(".gdd/goals/GOAL-BAD/graph.json"),
            serde_json::to_vec(&json!({
                "goal_id": "GOAL-BAD",
                "nodes": [
                    { "id": "GOAL-BAD", "type": "goal", "title": "Bad", "status": "active" },
                    bad_node
                ]
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            RoEngine::migrate_from_gdd(bad_graph.path(), None, &clock)
                .unwrap_err()
                .code_str(),
            "migration_source_invalid"
        );
        assert!(!bad_graph.path().join(".ro").exists());
    }

    // Empty rotate array, invalid rungs-mode command, non-string certification command, stray catalog file, and bad applies_to fail closed
    for (rel, content) in [
        (
            "models.json",
            r#"{"schema_version":"1.0","roles":{"advisor":[{"provider":"gemini","model":"gemini-4-neon-high","reasoning":"high"}]},"rotate":{"advisor":[]}}"#,
        ),
        (
            "models.json",
            r#"{"schema_version":"1.0","rungs":[{"role":"advisor","harness":"gemini","protocol":"acp-v1","brief_transport":"stdin","command":"not-array"}]}"#,
        ),
        (
            "models.json",
            r#"{"schema_version":"1.0","roles":{"coder":[{"provider":"served","harness":"codex","format":"openai","endpoint":"http://127.0.0.1:8080/v1","model":"qwen2.5","api_key_env":"LOCAL_KEY"}]}}"#,
        ),
        (
            "certification.json",
            r#"{"schema_version":"1.0","mode":"command","command":[123,""]}"#,
        ),
        (
            "behaviors/B-BAD.json",
            r#"{"id":"B-BAD","statement":"Bad path","status":"active","supports":["O-1"],"applies_to":["../escape.rs"]}"#,
        ),
        ("behaviors/stray.txt", "unexpected"),
    ] {
        let bad_cfg = TempDir::new().unwrap();
        let p = bad_cfg.path().join(".gdd").join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, content).unwrap();
        assert_eq!(
            RoEngine::migrate_from_gdd(bad_cfg.path(), None, &clock)
                .unwrap_err()
                .code_str(),
            "migration_source_invalid"
        );
        assert!(!bad_cfg.path().join(".ro").exists());
    }
}

// verifies: B-74ab0d91
#[test]
fn migrate_from_gdd_preserves_multi_outcome_behaviors_and_custom_providers() {
    let clock = TestClock(1_764_745_200);

    // 1. Multi-outcome behavior (supports > 1) and custom CLI + ACP + unused providers
    let dir = TempDir::new().unwrap();
    let gdd = dir.path().join(".gdd");
    fs::create_dir_all(gdd.join("areas")).unwrap();
    fs::create_dir_all(gdd.join("outcomes")).unwrap();
    fs::create_dir_all(gdd.join("behaviors")).unwrap();
    fs::create_dir_all(gdd.join("goals/GOAL-M1")).unwrap();
    fs::create_dir_all(dir.path().join("src")).unwrap();

    fs::write(
        dir.path().join("src/mod.rs"),
        "// governs: B-MULTI\npub fn f() {}\n",
    )
    .unwrap();
    fs::write(
        dir.path().join("src/mod_test.rs"),
        "// verifies: B-MULTI\n#[test] fn t() {}\n",
    )
    .unwrap();

    fs::write(
        gdd.join("areas/AREA-1.json"),
        r#"{"id":"AREA-1","name":"Area One","status":"confirmed","statement":"Area statement"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("outcomes/O-1.json"),
        r#"{"id":"O-1","area_id":"AREA-1","statement":"Outcome One","status":"confirmed"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("outcomes/O-2.json"),
        r#"{"id":"O-2","area_id":"AREA-1","statement":"Outcome Two","status":"proposed"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("behaviors/B-MULTI.json"),
        r#"{"id":"B-MULTI","statement":"Multi outcome behavior","status":"active","supports":["O-1","O-2"],"applies_to":["src/mod.rs"]}"#,
    )
    .unwrap();

    let mut reasoning_map = serde_json::Map::new();
    for lvl in ["none", "minimal", "low", "medium", "high", "xhigh", "max"] {
        reasoning_map.insert(
            lvl.to_string(),
            serde_json::json!(["--effort", lvl]),
        );
    }
    let models_json = serde_json::json!({
        "schema_version": "1.0",
        "providers": {
            "unused-cli": {
                "command": "unused-tool",
                "launch": ["{permissions}", "--model={model}", "{reasoning}", "--ws={workspace}", "--prompt={prompt}"],
                "permissions": { "read_only": null, "workspace_write": ["--write"] },
                "reasoning": reasoning_map.clone(),
                "usage": "none"
            },
            "my-cli": {
                "protocol": "cli",
                "command": "custom-cli-agent",
                "launch": ["run", "{permissions}", "--key={api_key_env}", "--model={model}", "{reasoning}", "--ws={workspace}", "{prompt}"],
                "permissions": { "read_only": ["--ro"], "workspace_write": ["--rw", "--ws={workspace}"] },
                "reasoning": reasoning_map,
                "usage": "codex",
                "api_key_env": "MY_CLI_KEY"
            },
            "my-acp": {
                "protocol": "acp",
                "command": "custom-acp-agent",
                "args": ["--stdio"],
                "permissions": { "read_only": "plan", "workspace_write": "accept-edits" },
                "config_options": { "model": "model_id", "reasoning": null, "mode": "session_mode" },
                "usage": "acp",
                "api_key_env": "MY_ACP_KEY"
            }
        },
        "roles": {
            "tasker": [{ "provider": "my-cli", "model": "fast-1", "reasoning": "low" }],
            "coder": [{ "provider": "my-cli", "model": "coder-1", "reasoning": "high" }],
            "planner": [{ "provider": "my-acp", "model": "plan-1", "reasoning": "high" }],
            "advisor": [{ "provider": "my-acp", "model": "adv-1", "reasoning": "high" }],
            "certifier": [{ "provider": "gemini", "model": "gemini-4-neon-high", "reasoning": "high" }]
        }
    });
    fs::write(
        gdd.join("models.json"),
        serde_json::to_vec_pretty(&models_json).unwrap(),
    )
    .unwrap();

    fs::write(
        gdd.join("goals/GOAL-M1/goal.json"),
        r#"{"id":"GOAL-M1","title":"Goal Multi","status":"active","outcomes":["O-1"],"area_id":"AREA-1"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("goals/GOAL-M1/graph.json"),
        serde_json::json!({
            "schema_version": "1.0",
            "goal_id": "GOAL-M1",
            "nodes": [
                { "id": "GOAL-M1", "type": "goal", "title": "Goal Multi", "status": "active", "attributes": { "outcome_id": "O-1" } },
                { "id": "WORK-1", "type": "work_item", "title": "W1", "status": "done", "attributes": { "changed_paths": ["src/mod.rs"], "satisfied": true } }
            ],
            "edges": []
        })
        .to_string(),
    )
    .unwrap();
    fs::write(gdd.join("goals/GOAL-M1/events.jsonl"), "").unwrap();

    RoEngine::migrate_from_gdd(dir.path(), None, &clock).expect("migrate multi-outcome + providers");

    let eng = RoEngine::open(dir.path(), &clock).unwrap();
    let o1_behs = eng.behavior_list(None, Some("O-1"), None).unwrap();
    let o2_behs = eng.behavior_list(None, Some("O-2"), None).unwrap();
    assert_eq!(o1_behs.len(), 1);
    assert_eq!(o2_behs.len(), 1);
    assert_eq!(o2_behs[0].behavior_id, "B-MULTI");
    assert_eq!(o2_behs[0].supports, vec!["O-1", "O-2"]);

    // Audit fails because secondary outcome O-2 is still Draft, then passes once O-2 is confirmed.
    let audit_before = eng.audit("GOAL-M1").unwrap();
    assert!(!audit_before.ok);
    assert!(audit_before
        .issues
        .iter()
        .any(|i| i.contains("O-2") && i.contains("unconfirmed")));

    let mut o2_json: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(dir.path().join(".ro/outcomes/O-2.json")).unwrap(),
    )
    .unwrap();
    o2_json["status"] = serde_json::json!("confirmed");
    fs::write(
        dir.path().join(".ro/outcomes/O-2.json"),
        serde_json::to_vec_pretty(&o2_json).unwrap(),
    )
    .unwrap();
    // Create matching test file or update test verifies to confirm clean secondary check passes
    let audit_after = eng.audit("GOAL-M1").unwrap();
    assert!(
        !audit_after.issues.iter().any(|i| i.contains("O-2")),
        "unexpected O-2 issue after confirming O-2: {:?}",
        audit_after.issues
    );

    // Verify converted .ro/models.json retains all providers (including unused-cli) and valid rungs
    let ro_models: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(dir.path().join(".ro/models.json")).unwrap(),
    )
    .unwrap();
    assert!(ro_models["providers"].get("unused-cli").is_some());
    assert!(ro_models["providers"].get("my-cli").is_some());
    assert!(ro_models["providers"].get("my-acp").is_some());
    let rungs = ro_models["rungs"].as_array().unwrap();
    let coder_rung = rungs.iter().find(|r| r["role"] == "coder").unwrap();
    assert_eq!(coder_rung["provider"], "my-cli");
    assert_eq!(coder_rung["harness"], "acp");
    assert_eq!(coder_rung["protocol"], "exec");
    assert_eq!(coder_rung["api_key_env"], "MY_CLI_KEY");
    let coder_cmd = coder_rung["command"].as_array().unwrap();
    assert_eq!(coder_cmd[0], "custom-cli-agent");
    assert!(coder_cmd.contains(&serde_json::json!("--key=MY_CLI_KEY")));
    assert!(coder_cmd.contains(&serde_json::json!("--model=coder-1")));
    assert!(coder_cmd.contains(&serde_json::json!("--ws={workspace}")));
    assert!(coder_cmd.contains(&serde_json::json!("{prompt}")));

    let advisor_rung = rungs.iter().find(|r| r["role"] == "advisor").unwrap();
    assert_eq!(advisor_rung["provider"], "my-acp");
    assert_eq!(advisor_rung["harness"], "acp");
    assert_eq!(advisor_rung["protocol"], "acp-v1");
    assert_eq!(advisor_rung["api_key_env"], "MY_ACP_KEY");
    assert_eq!(
        advisor_rung["command"],
        serde_json::json!(["custom-acp-agent", "--stdio"])
    );

    // 2. Negative Rule 17 validation checks for multi-outcome supports & custom providers
    let neg_cases = vec![
        ("behaviors/B-1.json", r#"{"id":"B-1","statement":"S","supports":"O-1"}"#),
        ("behaviors/B-1.json", r#"{"id":"B-1","statement":"S","supports":["O-1",""]}"#),
        ("behaviors/B-1.json", r#"{"id":"B-1","statement":"S","supports":["O-1","O-1"]}"#),
        ("models.json", r#"{"schema_version":"1.0","providers":{"claude":{"command":"c","launch":["{permissions}","{model}","{prompt}"],"permissions":{"read_only":[],"workspace_write":[]},"reasoning":{"none":[],"minimal":[],"low":[],"medium":[],"high":[],"xhigh":[],"max":[]},"usage":"none"}},"roles":{"coder":[{"provider":"claude","model":"m","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","providers":{"bad":{"protocol":"grpc","command":"c","permissions":{"read_only":"plan","workspace_write":"accept-edits"},"usage":"acp"}},"roles":{"coder":[{"provider":"bad","model":"m","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","providers":{"bad":{"protocol":"acp","command":"c","permissions":{"read_only":"plan","workspace_write":"accept-edits"},"usage":"acp","extra":true}},"roles":{"coder":[{"provider":"bad","model":"m","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","providers":{"bad":{"command":"c","launch":["{model}","{prompt}"],"permissions":{"read_only":[],"workspace_write":[]},"reasoning":{"none":[],"minimal":[],"low":[],"medium":[],"high":[],"xhigh":[],"max":[]},"usage":"none"}},"roles":{"coder":[{"provider":"bad","model":"m","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","providers":{"bad":{"command":"c","launch":["{permissions}","{model}","{prompt}","{unknown}"],"permissions":{"read_only":[],"workspace_write":[]},"reasoning":{"none":[],"minimal":[],"low":[],"medium":[],"high":[],"xhigh":[],"max":[]},"usage":"none"}},"roles":{"coder":[{"provider":"bad","model":"m","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","providers":{"wo-only":{"protocol":"acp","command":"c","permissions":{"read_only":null,"workspace_write":"accept-edits"},"usage":"acp"}},"roles":{"advisor":[{"provider":"wo-only","model":"m","reasoning":"high"}]}}"#),
        // FIND-0012: custom CLI provider with empty permissions.read_only cannot hold certifier
        ("models.json", r#"{"schema_version":"1.0","providers":{"empty-ro":{"command":"c","launch":["{permissions}","{model}","{prompt}"],"permissions":{"read_only":[],"workspace_write":[]},"reasoning":{"none":[],"minimal":[],"low":[],"medium":[],"high":[],"xhigh":[],"max":[]},"usage":"none"}},"roles":{"certifier":[{"provider":"empty-ro","model":"m1","reasoning":"high"}]}}"#),
        // FIND-0013: rung model names must satisfy models.schema.json pattern (roles + rungs forms)
        ("models.json", r#"{"schema_version":"1.0","providers":{"my-cli":{"command":"c","launch":["{permissions}","{model}","{prompt}"],"permissions":{"read_only":[],"workspace_write":[]},"reasoning":{"none":[],"minimal":[],"low":[],"medium":[],"high":[],"xhigh":[],"max":[]},"usage":"none"}},"roles":{"coder":[{"provider":"my-cli","model":"m{prompt}","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","roles":{"coder":[{"provider":"claude","model":"m{workspace}","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","roles":{"coder":[{"provider":"claude","model":"","reasoning":"high"}]}}"#),
        ("models.json", r#"{"schema_version":"1.0","rungs":[{"role":"coder","harness":"claude","protocol":"exec","model":"m{prompt}","reasoning":"high","brief_transport":"stdin","command":["claude"]}]}"#),
    ];
    for (rel, body) in neg_cases {
        let neg = TempDir::new().unwrap();
        let target = neg.path().join(".gdd").join(rel);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, body).unwrap();
        assert_eq!(
            RoEngine::migrate_from_gdd(neg.path(), None, &clock)
                .unwrap_err()
                .code_str(),
            "migration_source_invalid",
            "expected migration_source_invalid for {rel}: {body}"
        );
        assert!(!neg.path().join(".ro").exists());
    }
}

// verifies: B-74ab0d91
#[test]
fn custom_cli_coder_empty_read_only_allowed_and_before_you_accept_includes_secondary_supports() {
    let clock = TestClock(1_764_740_000);
    let dir = TempDir::new().unwrap();
    let gdd = dir.path().join(".gdd");
    fs::create_dir_all(gdd.join("areas")).unwrap();
    fs::create_dir_all(gdd.join("outcomes")).unwrap();
    fs::create_dir_all(gdd.join("behaviors")).unwrap();
    fs::create_dir_all(gdd.join("goals/GOAL-M1")).unwrap();
    fs::create_dir_all(dir.path().join("src")).unwrap();

    fs::write(
        dir.path().join("src/mod.rs"),
        "// governs: B-MULTI\npub fn f() {}\n",
    )
    .unwrap();
    fs::write(
        gdd.join("areas/AREA-1.json"),
        r#"{"id":"AREA-1","name":"Area One","status":"confirmed","statement":"Area statement"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("outcomes/O-1.json"),
        r#"{"id":"O-1","area_id":"AREA-1","statement":"Outcome One","status":"confirmed"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("outcomes/O-2.json"),
        r#"{"id":"O-2","area_id":"AREA-1","statement":"Outcome Two","status":"proposed"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("behaviors/B-MULTI.json"),
        r#"{"id":"B-MULTI","statement":"Multi outcome behavior","status":"active","supports":["O-1","O-2"],"applies_to":["src/mod.rs"]}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("goals/GOAL-M1/goal.json"),
        r#"{"id":"GOAL-M1","title":"Goal Multi","status":"active","outcomes":["O-1"],"area_id":"AREA-1"}"#,
    )
    .unwrap();
    fs::write(
        gdd.join("goals/GOAL-M1/graph.json"),
        r#"{"schema_version":"1.0","goal_id":"GOAL-M1","nodes":[{"id":"GOAL-M1","type":"goal","title":"Goal Multi","status":"active","attributes":{"outcome_id":"O-1"}},{"id":"WORK-1","type":"work_item","title":"W1","status":"done","attributes":{"changed_paths":["src/mod.rs"],"satisfied":true}}],"edges":[]}"#,
    )
    .unwrap();
    fs::write(gdd.join("goals/GOAL-M1/events.jsonl"), "").unwrap();

    // Custom CLI provider with permissions.read_only: [] is allowed on coder (not certifier).
    fs::write(
        gdd.join("models.json"),
        serde_json::to_string_pretty(&json!({
            "schema_version": "1.0",
            "providers": {
                "empty-ro-coder": {
                    "command": "custom-cli",
                    "launch": ["{permissions}", "{model}", "{prompt}"],
                    "permissions": { "read_only": [], "workspace_write": ["--write"] },
                    "reasoning": {
                        "none": [], "minimal": [], "low": [],
                        "medium": [], "high": [], "xhigh": [], "max": []
                    },
                    "usage": "none"
                }
            },
            "roles": {
                "coder": [{ "provider": "empty-ro-coder", "model": "m@1+2:3/4_5-6", "reasoning": "high" }]
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let report = RoEngine::migrate_from_gdd(dir.path(), None, &clock)
        .expect("coder empty read_only should succeed");
    assert!(!report.imported_entries.is_empty());

    let eng = RoEngine::open(dir.path(), &clock).unwrap();
    let accept_report = eng.before_you_accept("GOAL-M1").unwrap();
    let outcome_ids: Vec<&str> = accept_report.outcomes.iter().map(|o| o.id.as_str()).collect();
    assert!(
        outcome_ids.contains(&"O-1") && outcome_ids.contains(&"O-2"),
        "expected both O-1 and O-2 in outcomes, got: {outcome_ids:?}"
    );
    assert!(
        accept_report.unlinked_behaviors.iter().any(|row| {
            row.behavior_id == "B-MULTI"
                && row.outcome_id == "O-2"
                && row.reason == "unconfirmed_outcome"
        }),
        "expected B-MULTI unconfirmed_outcome for O-2, got: {:?}",
        accept_report.unlinked_behaviors
    );
}

// verifies: B-0c6a57cf
#[test]
fn batch_2b_slice_3_constraint_matching_header_drift_and_drop_guards() {
    use ro_core::engine::{IdeaRefineInput, PlanCreateInput};
    use ro_core::types::PlanSliceAction;

    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let clock = TestClock(1_796_500_000);
    let tty = OkTtyReader;
    let eng = RoEngine::init(
        dir.path(),
        "s3-edge",
        Some("REPO-S3-EDGE".to_string()),
        RepoCapabilities::default(),
        &clock,
    )
    .unwrap()
    .with_tty_reader(&tty);

    eng.area_add("AREA-1", "Core", "desc").unwrap();
    eng.area_confirm(
        "AREA-1",
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.outcome_add("O-A", "Outcome A", Some("AREA-1".to_string()), vec![])
        .unwrap();
    eng.outcome_confirm(
        "O-A",
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.outcome_add("O-B", "Outcome B", Some("AREA-1".to_string()), vec![])
        .unwrap();
    eng.outcome_confirm(
        "O-B",
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();

    eng.idea_capture("IDEA-C", "Constraints Idea", "need", vec![])
        .unwrap();
    eng.idea_refine(
        "IDEA-C",
        IdeaRefineInput {
            constraints: vec![
                "Shared prefix: alpha rule".to_string(),
                "Shared prefix: beta rule".to_string(),
            ],
            ..IdeaRefineInput::default()
        },
    )
    .unwrap();

    let plan = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-C".to_string(),
            title: "Constraints Plan".to_string(),
            idea_id: Some("IDEA-C".to_string()),
            resolves: vec![],
            summary: "test".to_string(),
        })
        .unwrap();

    // 1. Ambiguous Constraint: fragment refuses with invalid_argument and zero goals created.
    let md_ambig = r#"Plan: Constraints Plan
===============================================================================

> Status: draft
> Idea: IDEA-C
> Preserves: —
> Retires: —

## Concept

C

## Workflows

W

## Specifications

### Acceptance criteria

**Slice 1: Ambiguous**
Outcome: O-A, O-B
Constraint: Shared prefix
1. Crit.
"#;
    fs::write(dir.path().join(".ro/plans/PLAN-C.md"), md_ambig).unwrap();
    eng.plan_approve(
        &plan.id,
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.plan_ready(
        &plan.id,
        1,
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    assert_eq!(
        eng.plan_emit(&plan.id, Some(1), false, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // 2. Unmatched Constraint: fragment refuses with invalid_argument.
    let md_unmatched = md_ambig.replace("Constraint: Shared prefix", "Constraint: nonexistent");
    fs::write(dir.path().join(".ro/plans/PLAN-C.md"), &md_unmatched).unwrap();
    eng.plan_approve(
        &plan.id,
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.plan_ready(
        &plan.id,
        1,
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    assert_eq!(
        eng.plan_emit(&plan.id, Some(1), false, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );

    // 3. Header/metadata Preserves drift refuses with approval_stale.
    let md_drifted = md_unmatched
        .replace("Constraint: nonexistent", "Constraint: alpha rule")
        .replace("> Preserves: —", "> Preserves: B-DRIFT");
    fs::write(dir.path().join(".ro/plans/PLAN-C.md"), &md_drifted).unwrap();
    assert_eq!(
        eng.plan_approve(
            &plan.id,
            "agent",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "rodney".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "approval_stale"
    );

    // 4. Exact constraint match + secondary outcome O-B emitted cleanly, and plan drop refuses while goal is in-flight!
    let md_ok = md_drifted.replace("> Preserves: B-DRIFT", "> Preserves: —");
    fs::write(dir.path().join(".ro/plans/PLAN-C.md"), &md_ok).unwrap();
    eng.plan_approve(
        &plan.id,
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    eng.plan_ready(
        &plan.id,
        1,
        "agent",
        home.path(),
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        },
    )
    .unwrap();
    let res = eng.plan_emit(&plan.id, Some(1), false, "agent").unwrap();
    assert_eq!(res.emitted_goals.len(), 1);
    assert_eq!(res.emitted_goals[0].goal.outcome_id, "O-A");
    assert_eq!(res.emitted_goals[0].detail.secondary_outcomes, vec!["O-B"]);
    assert_eq!(
        res.emitted_goals[0].detail.constraints,
        vec!["Shared prefix: alpha rule"]
    );
    assert_eq!(
        eng.plan_drop(&plan.id, "try drop while active")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    // Out-of-range slice action refused
    assert_eq!(
        eng.plan_slice_action(&plan.id, 99, PlanSliceAction::Drop, None)
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
}

