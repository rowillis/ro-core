// verifies: B-21f4df25, B-29645faa, B-65bcbba4, B-f8c74d39, B-b2d1516b, B-cb9eff2c
//! Batch 2B Slice 1 engine tests (compiled as `engine::batch_2b_slice_1_tests`): decision
//! option/trigger gating, outcome-preserving proposals, assessments, single-use bound amendments,
//! goal lifecycle, `next` rows, audit categories, and close-check source handling.

use std::fs;
use std::path::Path;

use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use crate::clock::Clock;
use crate::engine::{
    parse_ro_goal_trailers, resolve_requires_human, validate_decision_options, CreateGoalInput,
    DecideRequestInput, EscalationInput, GoalAmendInput, ProposeInput, RoEngine,
};
use crate::types::{
    AssessmentVerdict, CloseCheckSource, EvidenceKind, EvidenceVerdict, FindingSeverity,
    FindingStatus, ProposalStatus, RepoCapabilities, WorkItemStatus, AUDIT_BLOCKER_CATEGORIES,
};
use ro_store::store::{BehaviorStatus, GoalStatus};
use suite_contracts::approval::ApprovalProof;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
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

static CLOCK: TestClock = TestClock(1_800_000_000);
static TTY: OkTtyReader = OkTtyReader;

fn human() -> Option<ApprovalSubmission> {
    Some(ApprovalSubmission::InteractiveTty {
        approver_id: "rodney".to_string(),
    })
}

fn setup(goals: &[&str]) -> (TempDir, TempDir, RoEngine<'static>) {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let eng = RoEngine::init(
        dir.path(),
        "s1",
        Some("s1".to_string()),
        RepoCapabilities::default(),
        &CLOCK,
    )
    .unwrap()
    .with_tty_reader(&TTY);
    eng.area_add("AREA-1", "Area One", "area").unwrap();
    eng.area_confirm("AREA-1", "lead", home.path(), human().unwrap())
        .unwrap();
    for o in ["O-1", "O-2"] {
        eng.outcome_add(o, "Outcome", Some("AREA-1".to_string()), vec!["m".to_string()])
            .unwrap();
        eng.outcome_confirm(o, "lead", home.path(), human().unwrap())
            .unwrap();
    }
    eng.outcome_add("O-UNCONFIRMED", "Proposed", Some("AREA-1".to_string()), vec![])
        .unwrap();
    for gid in goals {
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
            criteria: vec!["First criterion".to_string()],
            constraints: vec![],
            actor: "lead".to_string(),
        })
        .unwrap();
    }
    (dir, home, eng)
}

fn opts(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

fn request(
    eng: &RoEngine<'_>,
    goal: &str,
    trigger: Option<&str>,
    explicit: Option<bool>,
) -> Result<crate::types::DecisionRecord, crate::CoreError> {
    eng.decide_request_full(DecideRequestInput {
        goal_id: goal,
        decision_id: None,
        question: "Which way?".to_string(),
        options: opts(&["keep", "change"]),
        trigger,
        explicit_human: explicit,
        actor: "agent",
    })
}

fn frame(
    request_id: &str,
    brief_sha: &str,
    assessor: &str,
    verdict: &str,
    preserving: bool,
    option: &str,
) -> String {
    format!(
        "noise\nRO_PROPOSAL_ASSESSMENT_BEGIN\n{}\nRO_PROPOSAL_ASSESSMENT_END\n",
        serde_json::json!({
            "schema": "ro-proposal-assessment/1",
            "request_id": request_id,
            "brief_sha256": brief_sha,
            "assessor_actor": assessor,
            "verdict": verdict,
            "outcome_preserving": preserving,
            "recommended_option": option,
            "reason": "checked",
        })
    )
}

fn status_of(eng: &RoEngine<'_>, goal: &str) -> GoalStatus {
    eng.goal_get(goal).unwrap().goal.status
}

#[test]
fn decision_options_require_two_distinct_non_empty_values() {
    for bad in [
        opts(&[]),
        opts(&["only"]),
        opts(&["a", "  "]),
        opts(&["a", "a"]),
        opts(&["a", " a "]),
    ] {
        let err = validate_decision_options(bad.clone()).unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument", "input={bad:?}");
    }
    assert_eq!(
        validate_decision_options(opts(&["a, with comma", "b"])).unwrap(),
        opts(&["a, with comma", "b"])
    );

    let (_d, _h, eng) = setup(&["GOAL-1"]);
    let err = eng
        .decide_request("GOAL-1", "Q?", opts(&["only"]), false, "agent")
        .unwrap_err();
    assert_eq!(err.code_str(), "invalid_argument");
    assert!(eng.goal_get("GOAL-1").unwrap().detail.decisions.is_empty());
}

#[test]
fn trigger_tiers_resolve_requires_human_and_fail_closed() {
    for t in [
        "destructive_or_irreversible_effect",
        "trust_boundary_or_regulated_data_change",
        "breaking_contract_or_high_blast_radius_migration",
        "authority_expansion_or_external_commitment",
    ] {
        assert!(resolve_requires_human(Some(t), None).unwrap());
        assert!(resolve_requires_human(Some(t), Some(true)).unwrap());
        assert_eq!(
            resolve_requires_human(Some(t), Some(false)).unwrap_err().code_str(),
            "human_approval_required"
        );
    }
    for t in [
        "material_intent_change",
        "risk_acceptance_or_control_waiver",
        "high_consequence_unresolved_ambiguity",
    ] {
        assert!(!resolve_requires_human(Some(t), None).unwrap());
        assert!(resolve_requires_human(Some(t), Some(true)).unwrap());
    }
    assert!(resolve_requires_human(None, None).unwrap());
    assert!(!resolve_requires_human(None, Some(false)).unwrap());
    assert_eq!(
        resolve_requires_human(Some("made_up_trigger"), None)
            .unwrap_err()
            .code_str(),
        "invalid_argument"
    );
}

#[test]
fn human_request_moves_active_to_awaiting_human_but_preserves_holds() {
    let (_d, home, eng) = setup(&["GOAL-1", "GOAL-2"]);
    let dec = request(&eng, "GOAL-1", None, None).unwrap();
    assert!(dec.requires_human);
    assert_eq!(status_of(&eng, "GOAL-1"), GoalStatus::AwaitingHuman);

    eng.goal_pause("GOAL-2", "waiting on vendor", "lead").unwrap();
    request(&eng, "GOAL-2", None, Some(true)).unwrap();
    assert_eq!(status_of(&eng, "GOAL-2"), GoalStatus::Paused);

    // A second human decision keeps AwaitingHuman until both are answered.
    let dec2 = request(&eng, "GOAL-1", Some("destructive_or_irreversible_effect"), None).unwrap();
    let (_, st) = eng
        .decide_answer("GOAL-1", &dec.id, "keep", "ok", "lead", home.path(), human())
        .unwrap();
    assert_eq!(st, GoalStatus::AwaitingHuman);
    // decide resolve never handles human decisions.
    let err = eng
        .decide_resolve("GOAL-1", &dec2.id, "keep", "x", "agent", Some(home.path()), human())
        .unwrap_err();
    assert_eq!(err.code_str(), "human_approval_required");
    let (_, st) = eng
        .decide_answer("GOAL-1", &dec2.id, "change", "ok", "lead", home.path(), human())
        .unwrap();
    assert_eq!(st, GoalStatus::Active);
}

#[test]
fn outcome_preserving_pipeline_is_single_use_and_bound() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let dec = request(&eng, "GOAL-1", Some("material_intent_change"), None).unwrap();
    assert!(!dec.requires_human);
    assert_eq!(status_of(&eng, "GOAL-1"), GoalStatus::Active);

    // Invalid option and inconsistent escalation refuse.
    let base = |recommend: &'static str, esc: Option<EscalationInput<'static>>| ProposeInput {
        goal_id: "GOAL-1",
        decision_id: "DEC-0001",
        recommend,
        rationale: "  keeps the outcome\r\n ",
        actor: "proposer",
        escalation: esc,
    };
    assert_eq!(
        eng.decide_propose(base("bogus", None)).unwrap_err().code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.decide_propose(base(
            "change",
            Some(EscalationInput {
                action: Some("goal_amend"),
                subject: None,
                ..Default::default()
            })
        ))
        .unwrap_err()
        .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.decide_propose(base(
            "change",
            Some(EscalationInput {
                action: Some("rename_everything"),
                subject: Some("GOAL-1"),
                ..Default::default()
            })
        ))
        .unwrap_err()
        .code_str(),
        "invalid_argument"
    );

    let prop = eng
        .decide_propose(base(
            "change",
            Some(EscalationInput {
                action: Some("goal_amend"),
                subject: Some("GOAL-1"),
                new_outcome: None,
                new_criteria: vec!["Second criterion, with comma".to_string()],
            }),
        ))
        .unwrap();
    assert_eq!(prop.rationale, "keeps the outcome");
    assert!(prop.context_digest.starts_with("sha256:"));
    assert!(!prop.authorization_consumed);
    let esc = prop.escalation.clone().unwrap();
    assert_eq!(esc.payload.rationale, "keeps the outcome");

    // Assessment by the author is forbidden; mismatched bindings refuse.
    let brief = eng.proposal_assess_brief("GOAL-1", &prop.id, "runner").unwrap();
    let self_err = eng
        .proposal_assess_record(
            "GOAL-1",
            &prop.id,
            &frame(&brief.request_id, &brief.brief_sha256, "proposer", "pass", true, "change"),
        )
        .unwrap_err();
    assert_eq!(self_err.code_str(), "approval_self_forbidden");
    let bind_err = eng
        .proposal_assess_record(
            "GOAL-1",
            &prop.id,
            &frame("other-request", &brief.brief_sha256, "advisor", "pass", true, "change"),
        )
        .unwrap_err();
    assert_eq!(bind_err.code_str(), "invalid_argument");
    let missing = eng
        .proposal_assess_record("GOAL-1", &prop.id, "no frame here")
        .unwrap_err();
    assert_eq!(missing.code_str(), "invalid_argument");

    let pass = eng
        .proposal_assess_record(
            "GOAL-1",
            &prop.id,
            &frame(&brief.request_id, &brief.brief_sha256, "advisor", "pass", true, "change"),
        )
        .unwrap();
    assert!(pass.id.starts_with("PASS-"));
    assert_eq!(pass.verdict, AssessmentVerdict::Pass);
    assert!(!pass.consumed);

    // Request IDs are single-use.
    let reuse = eng
        .proposal_assess_record(
            "GOAL-1",
            &prop.id,
            &frame(&brief.request_id, &brief.brief_sha256, "advisor", "pass", true, "change"),
        )
        .unwrap_err();
    assert_eq!(reuse.code_str(), "invalid_argument");

    let next = eng.next(Some("GOAL-1")).unwrap();
    assert_eq!(next.action, "resolve_decision");
    assert!(next.command.as_deref().unwrap().contains(&pass.id));
    assert!(next.plan_slices_pending.is_empty());

    // Amend before resolution is refused.
    let early = eng
        .goal_amend(GoalAmendInput {
            goal_id: "GOAL-1",
            outcome: None,
            criteria: vec![],
            decision_id: Some(&dec.id),
            proposal_id: Some(&prop.id),
            actor: "agent",
            home_dir: None,
            approval: None,
        })
        .unwrap_err();
    assert_eq!(early.code_str(), "human_approval_required");

    let resolved = eng
        .decide_resolve_with_assessment("GOAL-1", &dec.id, "change", "", "agent", &prop.id, &pass.id)
        .unwrap();
    assert_eq!(resolved.resolved_via_assessment.as_deref(), Some(pass.id.as_str()));
    assert_eq!(status_of(&eng, "GOAL-1"), GoalStatus::Active);
    let view = eng.goal_get("GOAL-1").unwrap();
    assert!(view.detail.assessments[0].consumed);
    assert!(!view.detail.proposals[0].authorization_consumed);

    let view = eng
        .goal_amend(GoalAmendInput {
            goal_id: "GOAL-1",
            outcome: None,
            criteria: vec![],
            decision_id: Some(&dec.id),
            proposal_id: Some(&prop.id),
            actor: "agent",
            home_dir: None,
            approval: None,
        })
        .unwrap();
    assert_eq!(view.detail.criteria.len(), 2);
    assert_eq!(view.detail.criteria[1].statement, "Second criterion, with comma");
    assert!(view.detail.proposals[0].authorization_consumed);

    let again = eng
        .goal_amend(GoalAmendInput {
            goal_id: "GOAL-1",
            outcome: None,
            criteria: vec![],
            decision_id: Some(&dec.id),
            proposal_id: Some(&prop.id),
            actor: "agent",
            home_dir: None,
            approval: None,
        })
        .unwrap_err();
    assert_eq!(again.code_str(), "approval_stale");
}

#[test]
fn failed_assessment_escalates_to_a_person() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    let dec = request(&eng, "GOAL-1", None, Some(false)).unwrap();
    let prop = eng
        .decide_propose(ProposeInput {
            goal_id: "GOAL-1",
            decision_id: &dec.id,
            recommend: "keep",
            rationale: "fine",
            actor: "proposer",
            escalation: None,
        })
        .unwrap();
    assert_eq!(eng.next(Some("GOAL-1")).unwrap().command.unwrap(), format!(
        "ro proposal assess --goal GOAL-1 --proposal {} --mode ladder",
        prop.id
    ));
    let brief = eng.proposal_assess_brief("GOAL-1", &prop.id, "runner").unwrap();
    // Recommendation mismatch counts as a failure even with verdict pass.
    let fail = eng
        .proposal_assess_record(
            "GOAL-1",
            &prop.id,
            &frame(&brief.request_id, &brief.brief_sha256, "advisor", "pass", true, "change"),
        )
        .unwrap();
    assert!(fail.id.starts_with("FAIL-"));
    let view = eng.goal_get("GOAL-1").unwrap();
    assert_eq!(view.detail.proposals[0].status, ProposalStatus::AssessmentFailed);
    assert!(view.detail.decisions[0].requires_human);
    assert_eq!(view.goal.status, GoalStatus::AwaitingHuman);
    let next = eng.next(Some("GOAL-1")).unwrap();
    assert_eq!(next.action, "resolve_decision");
    assert!(next.human_authorization_required);

    let err = eng
        .decide_resolve_with_assessment("GOAL-1", &dec.id, "keep", "", "agent", &prop.id, &fail.id)
        .unwrap_err();
    assert_eq!(err.code_str(), "human_approval_required");
    let (_, st) = eng
        .decide_answer("GOAL-1", &dec.id, "keep", "person", "lead", home.path(), human())
        .unwrap();
    assert_eq!(st, GoalStatus::Active);
}

#[test]
fn reassess_invalidates_stale_and_forced_receipts() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    let dec = request(&eng, "GOAL-1", None, Some(false)).unwrap();
    let mk = |eng: &RoEngine<'_>| {
        let prop = eng
            .decide_propose(ProposeInput {
                goal_id: "GOAL-1",
                decision_id: &dec.id,
                recommend: "keep",
                rationale: "fine",
                actor: "proposer",
                escalation: None,
            })
            .unwrap();
        let brief = eng.proposal_assess_brief("GOAL-1", &prop.id, "runner").unwrap();
        let pass = eng
            .proposal_assess_record(
                "GOAL-1",
                &prop.id,
                &frame(&brief.request_id, &brief.brief_sha256, "advisor", "pass", true, "keep"),
            )
            .unwrap();
        (prop, pass)
    };
    let (p1, a1) = mk(&eng);
    assert!(eng.decide_reassess(Some("GOAL-1"), None, false, "agent").unwrap().is_empty());
    let forced = eng.decide_reassess(Some("GOAL-1"), Some(&dec.id), true, "agent").unwrap();
    assert_eq!(forced.len(), 2);
    let err = eng
        .decide_resolve_with_assessment("GOAL-1", &dec.id, "keep", "", "agent", &p1.id, &a1.id)
        .unwrap_err();
    assert_eq!(err.code_str(), "approval_stale");
    assert!(eng.next(Some("GOAL-1")).unwrap().command.unwrap().contains("decide propose"));

    let (p2, a2) = mk(&eng);
    eng.goal_amend(GoalAmendInput {
        goal_id: "GOAL-1",
        outcome: None,
        criteria: vec!["Changes the context".to_string()],
        decision_id: None,
        proposal_id: None,
        actor: "lead",
        home_dir: Some(home.path()),
        approval: human(),
    })
    .unwrap();
    let stale = eng.decide_reassess(None, None, false, "agent").unwrap();
    assert_eq!(stale.len(), 2, "{stale:?}");
    let err = eng
        .decide_resolve_with_assessment("GOAL-1", &dec.id, "keep", "", "agent", &p2.id, &a2.id)
        .unwrap_err();
    assert_eq!(err.code_str(), "approval_stale");
}

// verifies: B-21f4df25
#[test]
fn assessment_report_for_force_invalidated_proposal_is_approval_stale() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let dec = request(&eng, "GOAL-1", None, Some(false)).unwrap();
    let prop = eng
        .decide_propose(ProposeInput {
            goal_id: "GOAL-1",
            decision_id: &dec.id,
            recommend: "keep",
            rationale: "fine",
            actor: "proposer",
            escalation: None,
        })
        .unwrap();
    let brief = eng.proposal_assess_brief("GOAL-1", &prop.id, "runner").unwrap();
    let forced = eng.decide_reassess(Some("GOAL-1"), Some(&dec.id), true, "agent").unwrap();
    assert_eq!(forced.len(), 1, "{forced:?}");
    let err = eng
        .proposal_assess_record(
            "GOAL-1",
            &prop.id,
            &frame(&brief.request_id, &brief.brief_sha256, "advisor", "pass", true, "keep"),
        )
        .unwrap_err();
    assert_eq!(err.code_str(), "approval_stale", "{err:?}");
}

// verifies: B-21f4df25
#[test]
fn bound_amend_is_stale_when_context_changes_after_resolve() {
    for remark_first in [false, true] {
        let (_d, home, eng) = setup(&["GOAL-1"]);
        let dec = request(&eng, "GOAL-1", Some("material_intent_change"), None).unwrap();
        let prop = eng
            .decide_propose(ProposeInput {
                goal_id: "GOAL-1",
                decision_id: &dec.id,
                recommend: "change",
                rationale: "keeps the outcome",
                actor: "proposer",
                escalation: Some(EscalationInput {
                    action: Some("goal_amend"),
                    subject: Some("GOAL-1"),
                    new_outcome: None,
                    new_criteria: vec!["Bound criterion".to_string()],
                }),
            })
            .unwrap();
        let brief = eng.proposal_assess_brief("GOAL-1", &prop.id, "runner").unwrap();
        let pass = eng
            .proposal_assess_record(
                "GOAL-1",
                &prop.id,
                &frame(&brief.request_id, &brief.brief_sha256, "advisor", "pass", true, "change"),
            )
            .unwrap();
        eng.decide_resolve_with_assessment("GOAL-1", &dec.id, "change", "", "agent", &prop.id, &pass.id)
            .unwrap();
        // A CON-01 amend changes the criteria between resolve and the bound amend.
        eng.goal_amend(GoalAmendInput {
            goal_id: "GOAL-1",
            outcome: None,
            criteria: vec!["Intervening criterion".to_string()],
            decision_id: None,
            proposal_id: None,
            actor: "lead",
            home_dir: Some(home.path()),
            approval: human(),
        })
        .unwrap();
        if remark_first {
            // Reassess must re-mark the consumed, unspent receipt.
            let hit = eng.decide_reassess(Some("GOAL-1"), None, false, "agent").unwrap();
            assert!(hit.iter().any(|v| v["id"] == pass.id.as_str()), "{hit:?}");
            assert!(eng.goal_get("GOAL-1").unwrap().detail.assessments[0].stale);
        }
        let err = eng
            .goal_amend(GoalAmendInput {
                goal_id: "GOAL-1",
                outcome: None,
                criteria: vec![],
                decision_id: Some(&dec.id),
                proposal_id: Some(&prop.id),
                actor: "agent",
                home_dir: None,
                approval: None,
            })
            .unwrap_err();
        assert_eq!(err.code_str(), "approval_stale", "{err:?}");
        let view = eng.goal_get("GOAL-1").unwrap();
        assert!(!view.detail.criteria.iter().any(|c| c.statement == "Bound criterion"));
        assert!(!view.detail.proposals[0].authorization_consumed);
    }
}

#[test]
fn goal_amend_human_route_validates_outcomes_and_flags() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    let amend = |outcome: Option<&'static str>, approval: Option<ApprovalSubmission>| {
        eng.goal_amend(GoalAmendInput {
            goal_id: "GOAL-1",
            outcome,
            criteria: vec![],
            decision_id: None,
            proposal_id: None,
            actor: "lead",
            home_dir: Some(home.path()),
            approval,
        })
    };
    assert_eq!(amend(Some("O-UNCONFIRMED"), human()).unwrap_err().code_str(), "invalid_argument");
    assert_eq!(amend(Some("O-MISSING"), human()).unwrap_err().code_str(), "invalid_argument");
    assert_eq!(amend(None, human()).unwrap_err().code_str(), "invalid_argument");
    assert!(amend(Some("O-2"), None).is_err());
    let view = amend(Some("O-2"), human()).unwrap();
    assert_eq!(view.goal.outcome_id, "O-2");
    let mixed = eng
        .goal_amend(GoalAmendInput {
            goal_id: "GOAL-1",
            outcome: Some("O-1"),
            criteria: vec![],
            decision_id: Some("DEC-0001"),
            proposal_id: Some("PROP-0001"),
            actor: "lead",
            home_dir: None,
            approval: None,
        })
        .unwrap_err();
    assert_eq!(mixed.code_str(), "invalid_argument");
}

#[test]
fn lifecycle_transitions_follow_the_state_machine() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    assert_eq!(eng.goal_resume("GOAL-1", "lead").unwrap_err().code_str(), "invalid_state_transition");
    assert_eq!(eng.goal_pause("GOAL-1", "  ", "lead").unwrap_err().code_str(), "invalid_argument");
    eng.goal_pause("GOAL-1", "holiday", "lead").unwrap();
    assert_eq!(eng.goal_block("GOAL-1", "x", "lead").unwrap_err().code_str(), "invalid_state_transition");
    assert_eq!(eng.next(Some("GOAL-1")).unwrap().action, "paused");
    let err = eng.goal_close("GOAL-1", "lead").unwrap_err();
    assert_eq!(err.code_str(), "invalid_state_transition");
    assert_eq!(eng.goal_resume("GOAL-1", "lead").unwrap().status, GoalStatus::Active);

    eng.goal_block("GOAL-1", "vendor", "lead").unwrap();
    request(&eng, "GOAL-1", None, None).unwrap();
    assert_eq!(status_of(&eng, "GOAL-1"), GoalStatus::Blocked);
    assert_eq!(eng.goal_resume("GOAL-1", "lead").unwrap().status, GoalStatus::AwaitingHuman);
    assert_eq!(eng.goal_resume("GOAL-1", "lead").unwrap_err().code_str(), "invalid_state_transition");
    eng.decide_answer("GOAL-1", "DEC-0001", "keep", "ok", "lead", home.path(), human())
        .unwrap();
    assert_eq!(status_of(&eng, "GOAL-1"), GoalStatus::Active);

    let (view, _) = eng
        .goal_cancel("GOAL-1", "dropped", "lead", home.path(), human().unwrap())
        .unwrap();
    assert_eq!(view.goal.status, GoalStatus::Cancelled);
    assert_eq!(
        eng.goal_cancel("GOAL-1", "again", "lead", home.path(), human().unwrap())
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert_eq!(eng.next(Some("GOAL-1")).unwrap().action, "idle");
}

#[test]
fn cancel_reopens_carried_findings_only_on_in_flight_sources() {
    let (_d, home, eng) = setup(&["GOAL-A", "GOAL-B", "GOAL-T"]);
    let fa = eng
        .finding_add("GOAL-A", "advisory a", FindingSeverity::Advisory, "why a", "agent")
        .unwrap();
    let fb = eng
        .finding_add("GOAL-B", "advisory b", FindingSeverity::Advisory, "why b", "agent")
        .unwrap();
    eng.finding_carry_to_goal("GOAL-A", &fa.id, "GOAL-T", "later", "agent").unwrap();
    eng.finding_carry_to_goal("GOAL-B", &fb.id, "GOAL-T", "later", "agent").unwrap();
    // Close source B (closed sources stay immutable).
    eng.goal_cancel("GOAL-B", "closed source", "lead", home.path(), human().unwrap())
        .unwrap();
    let before_b = eng.goal_get("GOAL-B").unwrap().detail.findings;

    eng.goal_cancel("GOAL-T", "abandon target", "lead", home.path(), human().unwrap())
        .unwrap();
    let a = eng.goal_get("GOAL-A").unwrap().detail.findings;
    assert_eq!(a[0].status, FindingStatus::Open);
    assert!(a[0].carried_to_goal_id.is_none());
    assert_eq!(eng.goal_get("GOAL-B").unwrap().detail.findings, before_b);
    let events = eng.goal_events("GOAL-T").unwrap();
    let cancel = events.iter().rev().find(|e| e.event_type == "goal.cancelled").unwrap();
    let notes = cancel.payload["carried_fanout"].as_array().unwrap();
    assert!(notes.iter().any(|n| n["action"] == "unchanged_closed_source"));
    assert!(notes.iter().any(|n| n["action"] == "reopened"));
}

#[test]
fn cancel_does_not_reopen_carried_findings_whose_target_is_resolved() {
    let (_d, home, eng) = setup(&["GOAL-A", "GOAL-C", "GOAL-T"]);
    let mut carried = Vec::new();
    for g in ["GOAL-A", "GOAL-C"] {
        let f = eng
            .finding_add(g, "advisory", FindingSeverity::Advisory, "why", "agent")
            .unwrap();
        let (_src, dst) = eng.finding_carry_to_goal(g, &f.id, "GOAL-T", "later", "agent").unwrap();
        carried.push(dst.id);
    }
    eng.finding_resolve("GOAL-T", &carried[0], "done a", "agent").unwrap();
    eng.goal_cancel("GOAL-T", "abandon target", "lead", home.path(), human().unwrap())
        .unwrap();
    let a = eng.goal_get("GOAL-A").unwrap().detail.findings;
    assert_eq!(a[0].status, FindingStatus::Carried, "resolved target must not be reopened");
    assert_eq!(a[0].carried_to_goal_id.as_deref(), Some("GOAL-T"));
    let c = eng.goal_get("GOAL-C").unwrap().detail.findings;
    assert_eq!(c[0].status, FindingStatus::Open);
    assert!(c[0].carried_to_goal_id.is_none());
    let events = eng.goal_events("GOAL-T").unwrap();
    let cancel = events.iter().rev().find(|e| e.event_type == "goal.cancelled").unwrap();
    let notes = cancel.payload["carried_fanout"].as_array().unwrap();
    assert!(notes.iter().any(|n| n["action"] == "unchanged_target_resolved" && n["source_goal_id"] == "GOAL-A"));
    assert!(notes.iter().any(|n| n["action"] == "reopened" && n["source_goal_id"] == "GOAL-C"));
}

fn set_status(eng: &RoEngine<'_>, goal: &str, status: GoalStatus) {
    let mut rec = eng.store().read_goal(goal).unwrap();
    rec.status = status;
    eng.store().write_goal(&rec).unwrap();
}

#[test]
fn accept_resolves_carried_findings_only_on_in_flight_sources_with_resolved_target() {
    let (_d, home, eng) = setup(&["GOAL-A", "GOAL-B", "GOAL-C", "GOAL-T"]);
    let mut carried = Vec::new();
    for g in ["GOAL-A", "GOAL-B", "GOAL-C"] {
        let f = eng
            .finding_add(g, "advisory", FindingSeverity::Advisory, "why", "agent")
            .unwrap();
        let (_src, dst) = eng.finding_carry_to_goal(g, &f.id, "GOAL-T", "later", "agent").unwrap();
        carried.push((g, f.id, dst.id));
    }
    // Source B closes before T is accepted: it must stay untouched.
    eng.goal_cancel("GOAL-B", "closed source", "lead", home.path(), human().unwrap())
        .unwrap();
    let before_b = eng.goal_get("GOAL-B").unwrap().detail.findings;
    // Resolve the target findings for A and B; C's target stays unresolved.
    eng.finding_resolve("GOAL-T", &carried[0].2, "done a", "agent").unwrap();
    eng.finding_resolve("GOAL-T", &carried[1].2, "done b", "agent").unwrap();

    set_status(&eng, "GOAL-T", GoalStatus::Satisfied);
    eng.goal_accept("GOAL-T", "lead", home.path(), human().unwrap()).unwrap();

    let a = eng.goal_get("GOAL-A").unwrap().detail.findings;
    assert_eq!(a[0].status, FindingStatus::Resolved);
    assert!(a[0].resolution.as_deref().unwrap().contains("GOAL-T"));
    assert_eq!(eng.goal_get("GOAL-B").unwrap().detail.findings, before_b);
    assert_eq!(before_b[0].status, FindingStatus::Carried);
    let c = eng.goal_get("GOAL-C").unwrap().detail.findings;
    assert_eq!(c[0].status, FindingStatus::Carried, "unresolved target stays carried");
    let events = eng.goal_events("GOAL-T").unwrap();
    let accepted = events.iter().rev().find(|e| e.event_type == "goal.accepted").unwrap();
    let notes = accepted.payload["carried_fanout"].as_array().unwrap();
    assert!(notes.iter().any(|n| n["action"] == "resolved" && n["source_goal_id"] == "GOAL-A"));
    assert!(notes.iter().any(|n| n["action"] == "unchanged_closed_source" && n["source_goal_id"] == "GOAL-B"));
    assert!(!notes.iter().any(|n| n["source_goal_id"] == "GOAL-C"));
}

#[test]
fn cancel_and_accept_leave_behavior_defect_carries_in_defect() {
    for accept in [false, true] {
        let (_d, home, eng) = setup(&["GOAL-A", "GOAL-T"]);
        for b in ["B-1", "B-2"] {
            eng.behavior_add(b, "O-1", "governed behavior", vec!["src/**".to_string()]).unwrap();
        }
        // A finding on the target goal and one on a source goal, each carried onto a behavior.
        let ft = eng
            .finding_add("GOAL-T", "t defect", FindingSeverity::Advisory, "why", "agent")
            .unwrap();
        eng.finding_carry_to_behavior("GOAL-T", &ft.id, "B-1", "report t", "why t", "agent").unwrap();
        let fa = eng
            .finding_add("GOAL-A", "a defect", FindingSeverity::Advisory, "why", "agent")
            .unwrap();
        eng.finding_carry_to_behavior("GOAL-A", &fa.id, "B-2", "report a", "why a", "agent").unwrap();
        // A goal carry from A to T that the fan-out is allowed to touch.
        let fg = eng
            .finding_add("GOAL-A", "goal carry", FindingSeverity::Advisory, "why", "agent")
            .unwrap();
        let (_s, dst) = eng.finding_carry_to_goal("GOAL-A", &fg.id, "GOAL-T", "later", "agent").unwrap();
        let before_t = eng.goal_get("GOAL-T").unwrap().detail.findings;
        let before_a_behavior = eng.goal_get("GOAL-A").unwrap().detail.findings[0].clone();

        if accept {
            eng.finding_resolve("GOAL-T", &dst.id, "done", "agent").unwrap();
            set_status(&eng, "GOAL-T", GoalStatus::Satisfied);
            eng.goal_accept("GOAL-T", "lead", home.path(), human().unwrap()).unwrap();
        } else {
            eng.goal_cancel("GOAL-T", "abandon", "lead", home.path(), human().unwrap()).unwrap();
        }

        for b in ["B-1", "B-2"] {
            assert_eq!(eng.store().read_behavior(b).unwrap().status, BehaviorStatus::Defect, "{b} accept={accept}");
        }
        let a = eng.goal_get("GOAL-A").unwrap().detail.findings;
        assert_eq!(a[0], before_a_behavior, "behavior carry on source untouched");
        let goal_carry = a.iter().find(|f| f.id == fg.id).unwrap();
        assert_eq!(
            goal_carry.status,
            if accept { FindingStatus::Resolved } else { FindingStatus::Open },
            "accept={accept}"
        );
        let t = eng.goal_get("GOAL-T").unwrap().detail.findings;
        let t_behavior = t.iter().find(|f| f.id == ft.id).unwrap();
        assert_eq!(t_behavior, before_t.iter().find(|f| f.id == ft.id).unwrap());
        assert_eq!(t_behavior.status, FindingStatus::Carried);
        assert_eq!(t_behavior.carried_to_behavior_id.as_deref(), Some("B-1"));
    }
}

#[test]
fn next_rows_cover_work_retry_and_evidence() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let w = eng
        .work_add_with_retry_limit("GOAL-1", "W", "engineering", "implement", vec![], Some(2), "agent")
        .unwrap();
    let n = eng.next(Some("GOAL-1")).unwrap();
    assert_eq!((n.action.as_str(), n.command.as_deref()), ("execute_work", Some(format!("ro work start --goal GOAL-1 --node {}", w.id).as_str())));
    eng.work_start("GOAL-1", &w.id, "agent").unwrap();
    eng.work_fail("GOAL-1", &w.id, "broke", "agent").unwrap();
    let n = eng.next(Some("GOAL-1")).unwrap();
    assert_eq!(n.action, "retry_work");
    assert_eq!(eng.goal_get("GOAL-1").unwrap().detail.work_items[0].status, WorkItemStatus::Failed);
    let n = eng.next(None).unwrap();
    assert_eq!(n.goal_id.as_deref(), Some("GOAL-1"));
    let json = serde_json::to_value(&n).unwrap();
    assert_eq!(json["plan_slices_pending"], serde_json::json!([]));
}

#[test]
fn audit_reports_closed_categories_and_skips_receipts_only_on_migrated_closed_goals() {
    let (dir, home, eng) = setup(&["GOAL-1", "GOAL-2"]);
    eng.work_add("GOAL-1", "W", "engineering", "implement", vec![], "agent").unwrap();
    let r = eng.audit_goal_report("GOAL-1").unwrap();
    assert!(!r.ok);
    assert_eq!(r.passed, r.ok);
    assert_eq!(r.status, Some(GoalStatus::Active));
    for c in &r.blocker_categories {
        assert!(AUDIT_BLOCKER_CATEGORIES.contains(&c.as_str()), "{c}");
    }
    let mut sorted = r.blocker_categories.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted, r.blocker_categories);
    for c in ["open_work", "missing_evidence", "test_missing", "certification_missing"] {
        assert!(r.blocker_categories.iter().any(|x| x == c), "{c} in {:?}", r.blocker_categories);
    }

    // Native cancelled goal still enforces receipts; migrated cancelled goal skips them.
    // Evidence is recorded while the goal is still in flight (closed goals refuse new evidence).
    eng.evidence_record("GOAL-2", "SC-0001", EvidenceKind::Test, EvidenceVerdict::Pass, "ok", "agent", None, false)
        .unwrap();
    eng.goal_cancel("GOAL-2", "x", "lead", home.path(), human().unwrap()).unwrap();
    assert_eq!(
        eng.evidence_record("GOAL-2", "SC-0001", EvidenceKind::Test, EvidenceVerdict::Pass, "late", "agent", None, false)
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    let native = eng.audit_goal_report("GOAL-2").unwrap();
    assert!(native.blocker_categories.iter().any(|c| c == "test_missing"));
    let detail_path = dir.path().join(".ro/goals/GOAL-2/detail.json");
    let mut detail: serde_json::Value = serde_json::from_slice(&fs::read(&detail_path).unwrap()).unwrap();
    detail["migrated_from_gdd"] = serde_json::json!(true);
    fs::write(&detail_path, serde_json::to_vec_pretty(&detail).unwrap()).unwrap();
    let migrated = eng.audit_goal_report("GOAL-2").unwrap();
    assert!(!migrated.blocker_categories.iter().any(|c| c == "test_missing" || c == "certification_missing"), "{:?}", migrated);

    let all = eng.audit_all(false).unwrap();
    assert_eq!(all.iter().map(|r| r.goal_id.as_str()).collect::<Vec<_>>(), vec!["GOAL-1"]);
    let history = eng.audit_all(true).unwrap();
    assert_eq!(history.len(), 2);
}

#[test]
fn close_check_sources_handle_every_status_read_only() {
    let (dir, home, eng) = setup(&["GOAL-A", "GOAL-B", "GOAL-C"]);
    let ws = dir.path();
    let snapshot = |p: &Path| {
        let mut out = Vec::new();
        let mut stack = vec![p.join(".ro")];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).unwrap().flatten() {
                let path = e.path();
                if path.is_dir() {
                    stack.push(path);
                } else {
                    out.push((path.clone(), fs::read(&path).unwrap()));
                }
            }
        }
        out.sort();
        out
    };
    eng.goal_pause("GOAL-B", "hold", "lead").unwrap();
    eng.goal_block("GOAL-C", "hold", "lead").unwrap();
    let before = snapshot(ws);
    for src in [CloseCheckSource::Cli, CloseCheckSource::Hook, CloseCheckSource::Ci] {
        let a = RoEngine::close_check_readonly_with_source(ws, "GOAL-A", false, None, None, src).unwrap();
        assert!(!a.passed);
        assert!(a.dry_run);
        assert_eq!(a.source, src);
        assert!(!a.structured_issues.iter().any(|i| i.category == "status"));
        let expected_gate = if src == CloseCheckSource::Cli { "failed" } else { "not_evaluated" };
        assert_eq!(a.gates["targeted_run"], expected_gate);
        let b = RoEngine::close_check_readonly_with_source(ws, "GOAL-B", false, None, None, src).unwrap();
        assert!(!b.structured_issues.iter().any(|i| i.category == "status"));
        let c = RoEngine::close_check_readonly_with_source(ws, "GOAL-C", false, None, None, src).unwrap();
        assert!(c.structured_issues.iter().any(|i| i.category == "status"));
        assert!(!c.passed);
    }
    assert_eq!(snapshot(ws), before, "close-check must not write");

    eng.goal_cancel("GOAL-A", "x", "lead", home.path(), human().unwrap()).unwrap();
    let hook = RoEngine::close_check_readonly_with_source(ws, "GOAL-A", false, None, None, CloseCheckSource::Hook).unwrap();
    assert_eq!(hook.outcome, "no_goal");
    assert!(hook.passed);
    let cli = RoEngine::close_check_readonly_with_source(ws, "GOAL-A", false, None, None, CloseCheckSource::Cli).unwrap_err();
    assert_eq!(cli.code_str(), "invalid_state_transition");
    assert_eq!(CloseCheckSource::parse("cron").unwrap_err().code_str(), "invalid_argument");
}

#[test]
fn ro_goal_trailers_fail_closed() {
    assert_eq!(parse_ro_goal_trailers("subject\n\nbody").unwrap(), None);
    assert_eq!(
        parse_ro_goal_trailers("s\n\nRo-Goal: GOAL-2026-12-x\n").unwrap(),
        Some("GOAL-2026-12-x".to_string())
    );
    assert_eq!(
        parse_ro_goal_trailers("s\n\nRo-Goal: GOAL-1\nRo-Goal: GOAL-1\n").unwrap(),
        Some("GOAL-1".to_string())
    );
    assert_eq!(
        parse_ro_goal_trailers("s\n\nRo-Goal: GOAL-1\nRo-Goal: GOAL-2\n").unwrap_err().code_str(),
        "invalid_argument"
    );
    assert_eq!(
        parse_ro_goal_trailers("s\n\nRo-Goal: not-a-goal\n").unwrap_err().code_str(),
        "invalid_argument"
    );
    let ws = TempDir::new().unwrap();
    assert_eq!(
        RoEngine::discover_goal(ws.path(), None, Some("feature/x"), "HEAD").unwrap_err().code_str(),
        "invalid_argument"
    );
    assert_eq!(
        RoEngine::discover_goal(ws.path(), None, Some("goal/GOAL-9"), "HEAD").unwrap(),
        Some("GOAL-9".to_string())
    );
    assert_eq!(RoEngine::discover_goal(ws.path(), None, None, "HEAD").unwrap(), None);
}

#[test]
fn close_requires_criterion_evidence() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let err = eng.goal_close("GOAL-1", "lead").unwrap_err();
    assert_eq!(err.code_str(), "close_gate_refused");
    assert!(err.reasons().iter().any(|r| r.contains("criterion SC-0001")), "{:?}", err.reasons());
}

// FIND-0008 / SC-0005: `status` fails closed with structured codes instead of swallowing errors.
#[test]
fn status_refuses_corrupt_detail_with_schema_violation() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let detail = eng.store().ro_dir().join("goals").join("GOAL-1").join("detail.json");
    fs::write(&detail, "{ this is not json").unwrap();
    for goal in [None, Some("GOAL-1")] {
        let err = eng.status(goal).unwrap_err();
        assert_eq!(err.code_str(), "schema_violation", "goal={goal:?}");
    }
}

#[test]
fn status_refuses_missing_detail_with_io_error() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let detail = eng.store().ro_dir().join("goals").join("GOAL-1").join("detail.json");
    fs::remove_file(&detail).unwrap();
    for goal in [None, Some("GOAL-1")] {
        let err = eng.status(goal).unwrap_err();
        assert_eq!(err.code_str(), "io_error", "goal={goal:?}");
    }
}

#[cfg(unix)]
#[test]
fn status_refuses_unreadable_detail_with_io_error() {
    use std::os::unix::fs::PermissionsExt;
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let detail = eng.store().ro_dir().join("goals").join("GOAL-1").join("detail.json");
    fs::set_permissions(&detail, fs::Permissions::from_mode(0o000)).unwrap();
    let readable = fs::read(&detail).is_ok(); // running as root ignores mode bits
    let result = eng.status(None);
    fs::set_permissions(&detail, fs::Permissions::from_mode(0o644)).unwrap();
    if readable {
        return;
    }
    assert_eq!(result.unwrap_err().code_str(), "io_error");
}

#[test]
fn status_refuses_held_store_lock_with_lock_contention_timeout() {
    // `status` reaches the store through `RoEngine::open`, which takes `.store.lock` exclusively.
    let (dir, _home, eng) = setup(&["GOAL-1"]);
    let guard = eng.store().lock_exclusive(std::time::Duration::from_secs(1)).unwrap();
    let err = RoEngine::open(dir.path(), &CLOCK)
        .err()
        .expect("open must time out under a held lock");
    assert_eq!(err.code_str(), "lock_contention_timeout");
    drop(guard);
    assert!(RoEngine::open(dir.path(), &CLOCK).unwrap().status(None).is_ok());
}

// FIND-0013: every canonical read on status/audit/close-check/before-you-accept is non-swallowing.
fn goal_file(eng: &RoEngine<'_>, goal: &str, name: &str) -> std::path::PathBuf {
    eng.store().ro_dir().join("goals").join(goal).join(name)
}

#[test]
fn status_goal_on_paused_or_satisfied_refuses_missing_detail() {
    for st in [GoalStatus::Paused, GoalStatus::Satisfied] {
        let (_d, _home, eng) = setup(&["GOAL-1"]);
        set_status(&eng, "GOAL-1", st);
        fs::remove_file(goal_file(&eng, "GOAL-1", "detail.json")).unwrap();
        let err = eng.status(Some("GOAL-1")).unwrap_err();
        assert_eq!(err.code_str(), "io_error", "status={st:?}");
        let err = eng.before_you_accept("GOAL-1").unwrap_err();
        assert_eq!(err.code_str(), "io_error", "status={st:?}");
    }
}

#[test]
fn status_refuses_corrupt_or_missing_goal_json() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let path = goal_file(&eng, "GOAL-1", "goal.json");
    let good = fs::read(&path).unwrap();
    fs::write(&path, "{ not json").unwrap();
    for goal in [None, Some("GOAL-1")] {
        assert!(eng.status(goal).is_err(), "corrupt goal.json goal={goal:?}");
    }
    fs::remove_file(&path).unwrap();
    assert!(eng.status(None).is_err(), "deleted goal.json");
    fs::write(&path, good).unwrap();
    assert!(eng.status(None).is_ok());
}

#[test]
fn missing_events_log_is_refused_not_read_as_empty() {
    let (dir, _home, eng) = setup(&["GOAL-1"]);
    fs::remove_file(goal_file(&eng, "GOAL-1", "events.jsonl")).unwrap();
    assert_eq!(eng.status(None).unwrap_err().code_str(), "io_error");
    assert_eq!(eng.before_you_accept("GOAL-1").unwrap_err().code_str(), "io_error");
    let err = RoEngine::close_check_readonly_with_source(
        dir.path(),
        "GOAL-1",
        false,
        None,
        None,
        CloseCheckSource::Hook,
    )
    .unwrap_err();
    assert_eq!(err.code_str(), "io_error");
}

#[test]
fn audit_and_close_check_refuse_missing_detail() {
    let (dir, _home, eng) = setup(&["GOAL-1"]);
    fs::remove_file(goal_file(&eng, "GOAL-1", "detail.json")).unwrap();
    assert_eq!(eng.audit("GOAL-1").unwrap_err().code_str(), "io_error");
    let err = RoEngine::close_check_readonly_with_source(
        dir.path(),
        "GOAL-1",
        false,
        None,
        None,
        CloseCheckSource::Hook,
    )
    .unwrap_err();
    assert_eq!(err.code_str(), "io_error");
}
