// verifies: B-01c55bde, B-357ca283, B-29645faa, B-7e012129, B-74ab0d91, B-945b55cd, B-65bcbba4, B-f8c74d39
//! Batch 2B Slice 2 engine tests: referential and closed-goal write guards, `Effort to fix`
//! estimates, dual-route single-use retirement and waivers, standalone defect reports, area and
//! outcome maintenance, and justified work completion.

use std::collections::BTreeSet;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::acceptance::BeforeYouAcceptReport;
use ro_core::adversarial::{
    assemble_adversarial_brief, parse_and_validate_adversarial_report, AdversarialRole,
    ReportParseOutcome, REPORT_BEGIN_MARKER, REPORT_END_MARKER,
};
use ro_core::clock::Clock;
use ro_core::engine::{
    BehaviorRetireInput, CreateGoalInput, DecideRequestInput, EscalationInput, FindingWaiveInput,
    ProposeInput, RoEngine, WaiverRoute, WorkWaiveInput,
};
use ro_core::types::{
    build_effort_to_fix, BugStatus, EffortLevel, FindingSeverity, FindingStatus, IdeaStatus,
    LifecycleStatus, PlanStatus, RepoCapabilities, WorkItemStatus,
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

fn human() -> ApprovalSubmission {
    ApprovalSubmission::InteractiveTty {
        approver_id: "rodney".to_string(),
    }
}

fn goal_input(goal: &str, outcome: &str) -> CreateGoalInput {
    CreateGoalInput {
        goal_id: goal.to_string(),
        title: format!("Goal {goal}"),
        outcome_id: outcome.to_string(),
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
    }
}

fn setup(goals: &[&str]) -> (TempDir, TempDir, RoEngine<'static>) {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    let eng = RoEngine::init(
        dir.path(),
        "s2",
        Some("s2".to_string()),
        RepoCapabilities::default(),
        &CLOCK,
    )
    .unwrap()
    .with_tty_reader(&TTY);
    eng.area_add("AREA-1", "Area One", "area").unwrap();
    eng.area_confirm("AREA-1", "lead", home.path(), human()).unwrap();
    eng.outcome_add("O-1", "Outcome", Some("AREA-1".to_string()), vec!["m".to_string()])
        .unwrap();
    eng.outcome_confirm("O-1", "lead", home.path(), human()).unwrap();
    eng.outcome_add("O-PROPOSED", "Proposed", Some("AREA-1".to_string()), vec![])
        .unwrap();
    for gid in goals {
        eng.goal_create(goal_input(gid, "O-1")).unwrap();
    }
    (dir, home, eng)
}

fn code<T: std::fmt::Debug>(r: Result<T, ro_core::CoreError>) -> &'static str {
    r.expect_err("expected refusal").code_str()
}

/// Drives a bound, single-use outcome-preserving authorization for `action` on `subject`.
fn bound_authorization(
    eng: &RoEngine<'_>,
    goal: &str,
    action: &'static str,
    subject: &str,
    rationale: &str,
) -> (String, String) {
    let dec = eng
        .decide_request_full(DecideRequestInput {
            goal_id: goal,
            decision_id: None,
            question: format!("Authorize {action} on {subject}?"),
            options: vec!["keep".to_string(), "change".to_string()],
            trigger: Some("risk_acceptance_or_control_waiver"),
            explicit_human: None,
            actor: "agent",
        })
        .unwrap();
    let prop = eng
        .decide_propose(ProposeInput {
            goal_id: goal,
            decision_id: &dec.id,
            recommend: "change",
            rationale,
            actor: "proposer",
            escalation: Some(EscalationInput {
                action: Some(action),
                subject: Some(subject),
                ..Default::default()
            }),
        })
        .unwrap();
    let brief = eng.proposal_assess_brief(goal, &prop.id, "runner").unwrap();
    let frame = format!(
        "RO_PROPOSAL_ASSESSMENT_BEGIN\n{}\nRO_PROPOSAL_ASSESSMENT_END\n",
        serde_json::json!({
            "schema": "ro-proposal-assessment/1",
            "request_id": brief.request_id,
            "brief_sha256": brief.brief_sha256,
            "assessor_actor": "advisor",
            "verdict": "pass",
            "outcome_preserving": true,
            "recommended_option": "change",
            "reason": "checked",
        })
    );
    let pass = eng.proposal_assess_record(goal, &prop.id, &frame).unwrap();
    eng.decide_resolve_with_assessment(goal, &dec.id, "change", "", "agent", &prop.id, &pass.id)
        .unwrap();
    (dec.id, prop.id)
}

#[test]
fn write_guards_are_referential_and_fail_closed_before_mutation() {
    let (_d, home, eng) = setup(&["GOAL-1"]);

    // outcome add: unknown / retired areas refuse and leave no record.
    assert_eq!(
        code(eng.outcome_add("O-X", "x", Some("AREA-NOPE".to_string()), vec![])),
        "not_found"
    );
    assert!(!eng.outcome_list().unwrap().iter().any(|o| o.id == "O-X"));

    // goal create: unknown and unconfirmed outcomes, unknown preserved behaviors.
    assert_eq!(code(eng.goal_create(goal_input("GOAL-2", "O-NOPE"))), "not_found");
    assert_eq!(
        code(eng.goal_create(goal_input("GOAL-2", "O-PROPOSED"))),
        "invalid_state_transition"
    );
    assert_eq!(
        code(eng.goal_create_with_preserves(goal_input("GOAL-2", "O-1"), vec!["B-NOPE".to_string()])),
        "not_found"
    );
    assert!(eng.goal_get("GOAL-2").is_err(), "refused goal must not persist");

    // behavior add: confirmed outcome required; empty statement refused.
    assert_eq!(
        code(eng.behavior_add("B-1", "O-NOPE", "s", vec!["src/lib.rs".to_string()])),
        "not_found"
    );
    assert_eq!(
        code(eng.behavior_add("B-1", "O-PROPOSED", "s", vec!["src/lib.rs".to_string()])),
        "invalid_state_transition"
    );
    assert_eq!(
        code(eng.behavior_add("B-1", "O-1", "  ", vec!["src/lib.rs".to_string()])),
        "invalid_argument"
    );
    assert_eq!(
        code(eng.behavior_add("B-1", "O-1", "s", vec!["../escape".to_string()])),
        "path_outside_workspace"
    );
    assert!(eng.behavior_list(None, None, None).unwrap().is_empty());

    // evidence / finding guards on closed goals.
    assert_eq!(
        code(eng.evidence_record(
            "GOAL-1",
            "SC-0001",
            ro_core::types::EvidenceKind::Test,
            ro_core::types::EvidenceVerdict::Pass,
            "  ",
            "agent",
            None,
            false
        )),
        "invalid_argument"
    );
    for closed in [GoalStatus::Satisfied, GoalStatus::Accepted, GoalStatus::Cancelled] {
        let gid = format!("GOAL-{closed:?}");
        eng.goal_create(goal_input(&gid, "O-1")).unwrap();
        let mut goal = eng.store().read_goal(&gid).unwrap();
        goal.status = closed;
        eng.store().write_goal(&goal).unwrap();
        assert_eq!(
            code(eng.finding_add(&gid, "t", FindingSeverity::Advisory, "why", "agent")),
            "invalid_state_transition",
            "{closed:?}"
        );
        assert_eq!(
            code(eng.evidence_record(
                &gid,
                "SC-0001",
                ro_core::types::EvidenceKind::Test,
                ro_core::types::EvidenceVerdict::Pass,
                "ok",
                "agent",
                None,
                false
            )),
            "invalid_state_transition",
            "{closed:?}"
        );
    }
    let view = eng.goal_get("GOAL-1").unwrap();
    assert!(!view.detail.migrated_from_gdd);
    let _ = home;
}

#[test]
fn preserved_behaviors_block_retirement_while_goal_is_in_flight() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    eng.behavior_add("B-1", "O-1", "keeps working", vec!["src/lib.rs".to_string()]).unwrap();
    eng.goal_create_with_preserves(goal_input("GOAL-2", "O-1"), vec!["B-1".to_string(), "B-1".to_string()])
        .unwrap();
    assert_eq!(eng.goal_get("GOAL-2").unwrap().detail.preserved_behaviors, vec!["B-1"]);

    let retire = |route: WaiverRoute<'_>| {
        eng.behavior_retire_authorized(BehaviorRetireInput {
            behavior_id: "B-1",
            goal_id: Some("GOAL-1"),
            why: Some("obsolete"),
            actor: "agent",
            route,
        })
    };
    assert_eq!(
        code(retire(WaiverRoute::Human { home_dir: home.path(), approval: human() })),
        "invalid_state_transition"
    );
    assert_eq!(eng.behavior_list(None, None, None).unwrap()[0].status, BehaviorStatus::Active);

    // Once the preserving goal leaves flight, retirement succeeds and conflicts clear.
    let mut g2 = eng.store().read_goal("GOAL-2").unwrap();
    g2.status = GoalStatus::Cancelled;
    eng.store().write_goal(&g2).unwrap();
    // A missing --why refuses before any proof is spent.
    let no_why = eng.behavior_retire_authorized(BehaviorRetireInput {
        behavior_id: "B-1",
        goal_id: None,
        why: Some("   "),
        actor: "agent",
        route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
    });
    assert_eq!(code(no_why), "invalid_argument");
    let (rec, receipt) =
        retire(WaiverRoute::Human { home_dir: home.path(), approval: human() }).unwrap();
    assert_eq!(rec.status, BehaviorStatus::Retired);
    assert!(receipt.is_some());
    assert_eq!(
        code(retire(WaiverRoute::Human { home_dir: home.path(), approval: human() })),
        "invalid_state_transition"
    );
    // Historical references survive: the retired behavior is still listed.
    assert_eq!(eng.behavior_list(None, None, Some(BehaviorStatus::Retired)).unwrap().len(), 1);
    // Preserving an already-retired behavior on goal create refuses fail-closed before mutating state.
    assert_eq!(
        code(eng.goal_create_with_preserves(
            goal_input("GOAL-PRESERVE-RETIRED", "O-1"),
            vec!["B-1".to_string()],
        )),
        "invalid_state_transition"
    );
    assert!(
        eng.goal_get("GOAL-PRESERVE-RETIRED").is_err(),
        "refused goal with retired --preserves must not persist"
    );
}

#[test]
fn bound_route_is_rationale_bound_and_single_use() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    eng.behavior_add("B-1", "O-1", "one", vec!["src/a.rs".to_string()]).unwrap();
    eng.behavior_add("B-2", "O-1", "two", vec!["src/b.rs".to_string()]).unwrap();
    let (dec, prop) = bound_authorization(&eng, "GOAL-1", "behavior_retire", "B-1", "  superseded by B-2 ");

    // Wrong subject, rationale mismatch, and missing --goal refuse without consuming anything.
    let attempt = |behavior: &str, why: Option<&str>, goal: Option<&str>| {
        eng.behavior_retire_authorized(BehaviorRetireInput {
            behavior_id: behavior,
            goal_id: goal,
            why,
            actor: "agent",
            route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
        })
    };
    assert_eq!(code(attempt("B-2", None, Some("GOAL-1"))), "human_approval_required");
    assert_eq!(code(attempt("B-1", Some("something else"), Some("GOAL-1"))), "human_approval_required");
    assert_eq!(code(attempt("B-1", None, None)), "invalid_argument");
    assert!(!eng.goal_get("GOAL-1").unwrap().detail.proposals[0].authorization_consumed);

    // Omitting --why applies the bound rationale; the authorization is then spent.
    let (rec, receipt) = attempt("B-1", None, Some("GOAL-1")).unwrap();
    assert_eq!(rec.status, BehaviorStatus::Retired);
    assert!(receipt.is_none());
    assert!(eng.goal_get("GOAL-1").unwrap().detail.proposals[0].authorization_consumed);
    assert_eq!(code(attempt("B-1", None, Some("GOAL-1"))), "approval_stale");
    eng.behavior_add("B-3", "O-1", "three", vec!["src/c.rs".to_string()]).unwrap();
    assert_eq!(code(attempt("B-3", None, Some("GOAL-1"))), "human_approval_required");
}

#[test]
fn work_and_finding_waivers_support_both_routes_and_reject_reuse() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    let w1 = eng.work_add("GOAL-1", "w1", "engineering", "implement", vec![], "lead").unwrap();
    let w2 = eng.work_add("GOAL-1", "w2", "engineering", "implement", vec![], "lead").unwrap();
    let f1 = eng.finding_add("GOAL-1", "f1", FindingSeverity::Blocking, "why", "agent").unwrap();
    let f2 = eng.finding_add("GOAL-1", "f2", FindingSeverity::Advisory, "why", "agent").unwrap();

    // Human route needs a non-empty --why.
    assert_eq!(
        code(eng.work_waive(WorkWaiveInput {
            goal_id: "GOAL-1",
            work_id: &w1.id,
            why: None,
            actor: "agent",
            route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
        })),
        "invalid_argument"
    );
    let (item, receipt) = eng
        .work_waive(WorkWaiveInput {
            goal_id: "GOAL-1",
            work_id: &w1.id,
            why: Some("out of scope"),
            actor: "agent",
            route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
        })
        .unwrap();
    assert_eq!(item.status, WorkItemStatus::Waived);
    assert!(receipt.is_some());
    assert_eq!(
        code(eng.work_waive(WorkWaiveInput {
            goal_id: "GOAL-1",
            work_id: &w1.id,
            why: Some("again"),
            actor: "agent",
            route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
        })),
        "invalid_state_transition"
    );
    assert_eq!(
        code(eng.work_waive(WorkWaiveInput {
            goal_id: "GOAL-1",
            work_id: "WORK-9999",
            why: Some("x"),
            actor: "agent",
            route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
        })),
        "not_found"
    );

    // Bound route: one authorization waives exactly one subject, once.
    let (dec, prop) = bound_authorization(&eng, "GOAL-1", "work_waive", &w2.id, "deferred to next goal");
    let waive = || {
        eng.work_waive(WorkWaiveInput {
            goal_id: "GOAL-1",
            work_id: &w2.id,
            why: Some("deferred to  next goal"),
            actor: "agent",
            route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
        })
    };
    assert_eq!(code(waive()), "human_approval_required", "rationale mismatch");
    let (item, receipt) = eng
        .work_waive(WorkWaiveInput {
            goal_id: "GOAL-1",
            work_id: &w2.id,
            why: None,
            actor: "agent",
            route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
        })
        .unwrap();
    assert_eq!(item.status, WorkItemStatus::Waived);
    assert!(receipt.is_none());
    assert_eq!(code(waive()), "approval_stale");

    // Finding waivers: human route (blocking) and bound route (advisory).
    let (rec, _) = eng
        .finding_waive_authorized(FindingWaiveInput {
            goal_id: "GOAL-1",
            finding_id: &f1.id,
            why: Some("accepted risk"),
            actor: "agent",
            route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
        })
        .unwrap();
    assert_eq!(rec.status, FindingStatus::Waived);
    let (dec, prop) = bound_authorization(&eng, "GOAL-1", "finding_waive", &f2.id, "cosmetic only");
    let (rec, receipt) = eng
        .finding_waive_authorized(FindingWaiveInput {
            goal_id: "GOAL-1",
            finding_id: &f2.id,
            why: Some("cosmetic only"),
            actor: "agent",
            route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
        })
        .unwrap();
    assert_eq!(rec.status, FindingStatus::Waived);
    assert_eq!(rec.decision_id.as_deref(), Some(dec.as_str()));
    assert!(receipt.is_none());
    assert_eq!(
        code(eng.finding_waive_authorized(FindingWaiveInput {
            goal_id: "GOAL-1",
            finding_id: &f2.id,
            why: Some("cosmetic only"),
            actor: "agent",
            route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
        })),
        "approval_stale"
    );
}

#[test]
fn effort_to_fix_is_validated_persisted_and_rendered_without_disturbing_legacy_digests() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);

    for (effort, note) in [
        (Some("huge"), None),
        (Some(""), None),
        (Some("small"), Some("   ")),
        (None, Some("orphan note")),
        (Some("small"), Some("bad\u{7}note")),
    ] {
        assert_eq!(
            build_effort_to_fix(effort, note).unwrap_err().code_str(),
            "invalid_finding_effort",
            "{effort:?} {note:?}"
        );
    }
    assert!(build_effort_to_fix(None, None).unwrap().is_none());

    let legacy = eng
        .finding_add_with_consequence("GOAL-1", "Legacy", FindingSeverity::Advisory, "why", Some("c".to_string()), "agent")
        .unwrap();
    assert!(legacy.effort_to_fix.is_none());
    let before: BeforeYouAcceptReport = eng.before_you_accept("GOAL-1").unwrap();
    assert!(!before.markdown.contains("Effort to fix"));
    let legacy_json = serde_json::to_value(&legacy).unwrap();
    assert!(legacy_json.get("effort_to_fix").is_none(), "legacy records stay byte-compatible");

    let est = build_effort_to_fix(Some("small"), Some(" 1-2 files + unit test (~15 min) ")).unwrap();
    let rec = eng
        .finding_add_with_effort("GOAL-1", "Estimated", FindingSeverity::Advisory, "why", Some("c2".to_string()), est, "agent")
        .unwrap();
    let eff = rec.effort_to_fix.clone().unwrap();
    assert_eq!(eff.effort, EffortLevel::Small);
    assert_eq!(eff.scope_note.as_deref(), Some("1-2 files + unit test (~15 min)"));
    let after = eng.before_you_accept("GOAL-1").unwrap();
    assert!(after.markdown.contains("Effort to fix"));
    assert!(after.markdown.contains("small (1-2 files + unit test (~15 min))"));
    assert_ne!(before.digest, after.digest);
    assert_eq!(after.non_blocking_findings[1].effort_to_fix.as_ref().unwrap().effort, EffortLevel::Small);
    // Round-trips through the goal view used by `ro_goal_get` (`detail.findings`).
    let view = eng.goal_get("GOAL-1").unwrap();
    assert_eq!(view.detail.findings[1].effort_to_fix, rec.effort_to_fix);
}

#[test]
fn adversarial_reports_require_a_valid_effort_to_fix_on_every_finding() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let brief = eng
        .assemble_adversarial_brief("GOAL-1", AdversarialRole::Advisor, None)
        .unwrap();
    assert!(brief.text.contains("effort_to_fix"));
    assert!(brief.text.contains("1-2 files + unit test (~15 min)"));
    assert!(brief.text.contains("invalid_finding_effort"));

    let report = |findings: serde_json::Value| {
        let coverage: Vec<_> = brief
            .required_check_ids
            .iter()
            .map(|c| serde_json::json!({ "check_id": c, "status": "met", "rationale": "ok" }))
            .collect();
        format!(
            "{REPORT_BEGIN_MARKER}\n{}\n{REPORT_END_MARKER}\n",
            serde_json::json!({
                "protocol": "ro-adversarial/1",
                "request_id": brief.request_id,
                "goal_id": "GOAL-1",
                "role": "advisor",
                "complete": true,
                "coverage": coverage,
                "findings": findings,
                "proposed_verdict": "pass",
            })
        )
    };
    let diag_codes = |raw: String| match parse_and_validate_adversarial_report(&raw, &brief) {
        ReportParseOutcome::Invalid { diagnostics, .. } => {
            diagnostics.into_iter().map(|d| d.code).collect::<Vec<_>>()
        }
        other => panic!("expected Invalid, got {other:?}"),
    };
    let minor = |effort: serde_json::Value| {
        let mut f = serde_json::json!({
            "severity": "minor", "title": "t", "description": "d", "consequence": "c"
        });
        if !effort.is_null() {
            f["effort_to_fix"] = effort;
        }
        f
    };
    for bad in [
        serde_json::Value::Null,
        serde_json::json!({ "effort": "enormous" }),
        serde_json::json!({ "scope_note": "no effort" }),
        serde_json::json!({ "effort": "small", "scope_note": "  " }),
        serde_json::json!({ "effort": "small", "extra": 1 }),
        serde_json::json!("small"),
    ] {
        let codes = diag_codes(report(serde_json::json!([minor(bad.clone())])));
        assert!(codes.contains(&"invalid_finding_effort".to_string()), "{bad:?} -> {codes:?}");
    }
    // Notes need an estimate too.
    let note = serde_json::json!({ "severity": "note", "title": "n", "description": "d" });
    assert!(diag_codes(report(serde_json::json!([note]))).contains(&"invalid_finding_effort".to_string()));

    let ok = report(serde_json::json!([minor(serde_json::json!({ "effort": "trivial", "scope_note": " one line " }))]));
    let ReportParseOutcome::Valid(valid) = parse_and_validate_adversarial_report(&ok, &brief) else {
        panic!("expected valid report");
    };
    let outcome = eng
        .record_adversarial_result("GOAL-1", &brief, &valid, "claude:acp", false, None)
        .unwrap();
    let stored = &eng.goal_get("GOAL-1").unwrap().detail.findings;
    assert_eq!(stored.len(), outcome.finding_ids.len());
    let eff = stored[0].effort_to_fix.as_ref().unwrap();
    assert_eq!(eff.effort, EffortLevel::Trivial);
    assert_eq!(eff.scope_note.as_deref(), Some("one line"));
    let _ = assemble_adversarial_brief;
}

#[test]
fn bug_report_and_resolve_link_and_unlink_defect_behaviors() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    eng.behavior_add("B-1", "O-1", "works", vec!["src/lib.rs".to_string()]).unwrap();

    for (title, desc, beh, goal, sev, expected) in [
        ("", "d", None, None, None, "invalid_argument"),
        ("t", "  ", None, None, None, "invalid_argument"),
        ("t", "d", Some("B-NOPE"), None, None, "not_found"),
        ("t", "d", None, Some("GOAL-NOPE"), None, "not_found"),
        ("t", "d", None, None, Some("fatal"), "invalid_argument"),
        ("t", "d", Some("B-1"), Some("GOAL-1"), None, "invalid_argument"),
    ] {
        assert_eq!(
            code(eng.bug_report(title, desc, beh, goal, sev, None, "agent")),
            expected,
            "{title:?} {desc:?} {beh:?} {goal:?} {sev:?}"
        );
    }
    assert!(eng.bug_list().unwrap().is_empty(), "refused reports persist nothing");

    let a = eng.bug_report("a", "first", Some("B-1"), None, Some("advisory"), Some("run x"), "agent").unwrap();
    let b = eng.bug_report("b", "second", Some("B-1"), None, None, None, "agent").unwrap();
    assert_eq!((a.id.as_str(), b.id.as_str()), ("BUG-0001", "BUG-0002"));
    assert_eq!(a.status, BugStatus::Open);
    assert_eq!(eng.behavior_list(None, None, None).unwrap()[0].status, BehaviorStatus::Defect);

    assert_eq!(code(eng.bug_resolve(&a.id, "  ", None, "agent")), "invalid_argument");
    assert_eq!(code(eng.bug_resolve("BUG-0099", "fixed", None, "agent")), "not_found");
    eng.bug_resolve(&a.id, "fixed a", None, "agent").unwrap();
    // Another open bug still holds the defect.
    assert_eq!(eng.behavior_list(None, None, None).unwrap()[0].status, BehaviorStatus::Defect);
    assert_eq!(code(eng.bug_resolve(&a.id, "again", None, "agent")), "invalid_state_transition");
    eng.bug_resolve(&b.id, "fixed b", None, "agent").unwrap();
    assert_eq!(eng.behavior_list(None, None, None).unwrap()[0].status, BehaviorStatus::Active);

    // `bugs` view: a goal-linked and an unlinked open bug.
    let g = eng.bug_report("g", "goal bug", None, Some("GOAL-1"), None, None, "agent").unwrap();
    let u = eng.bug_report("u", "unlinked", None, None, None, None, "agent").unwrap();
    let all = eng.bugs_report(false).unwrap();
    assert_eq!(all.open_bugs.len(), 2);
    assert_eq!(all.defect_goals.len(), 1);
    let stranded = eng.bugs_report(true).unwrap();
    assert_eq!(stranded.open_bugs.iter().map(|b| b.id.clone()).collect::<Vec<_>>(), vec![u.id.clone()]);
    assert!(stranded.defect_goals.is_empty(), "GOAL-1 is still an active remediation goal");
    let mut goal = eng.store().read_goal("GOAL-1").unwrap();
    goal.status = GoalStatus::Cancelled;
    eng.store().write_goal(&goal).unwrap();
    let stranded = eng.bugs_report(true).unwrap();
    assert_eq!(stranded.defect_goals[0].bug_ids, vec![g.id]);
}

#[test]
fn area_rename_and_merge_conserve_outcomes() {
    let (_d, _home, eng) = setup(&[]);
    eng.area_add("AREA-2", "Two", "").unwrap();
    eng.outcome_add("O-2", "second", Some("AREA-2".to_string()), vec![]).unwrap();

    assert_eq!(code(eng.area_rename("AREA-NOPE", "AREA-9")), "not_found");
    assert_eq!(code(eng.area_rename("AREA-1", "AREA-2")), "invalid_state_transition");
    assert_eq!(code(eng.area_rename("AREA-1", "AREA-1")), "invalid_argument");
    eng.area_rename("AREA-1", "AREA-ONE").unwrap();
    let areas: Vec<_> = eng.area_list().unwrap().into_iter().map(|a| a.id).collect();
    assert_eq!(areas, vec!["AREA-2", "AREA-ONE"]);
    for o in eng.outcome_list().unwrap() {
        if o.id != "O-2" {
            assert_eq!(o.area_id.as_deref(), Some("AREA-ONE"), "{}", o.id);
        }
    }

    assert_eq!(code(eng.area_merge("AREA-2", "AREA-2")), "invalid_argument");
    assert_eq!(code(eng.area_merge("AREA-2", "AREA-NOPE")), "not_found");
    eng.area_merge("AREA-2", "AREA-ONE").unwrap();
    for o in eng.outcome_list().unwrap() {
        assert_eq!(o.area_id.as_deref(), Some("AREA-ONE"), "no dangling area link: {}", o.id);
    }
    let src = eng.area_list().unwrap().into_iter().find(|a| a.id == "AREA-2").unwrap();
    assert_eq!(src.status, LifecycleStatus::Retired);
}

#[test]
fn outcome_amend_reject_and_retire_follow_lifecycle_rules() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    eng.behavior_add("B-1", "O-1", "b", vec!["src/lib.rs".to_string()]).unwrap();

    // Proposed outcomes amend freely; confirmed ones need proof and bump the version.
    let (rec, receipt) = eng
        .outcome_amend("O-PROPOSED", Some("reworded"), None, None, "lead", home.path(), None)
        .unwrap();
    assert_eq!(rec.statement, "reworded");
    assert!(receipt.is_none() && rec.version.is_none());
    assert_eq!(
        code(eng.outcome_amend("O-1", Some("x"), None, None, "lead", home.path(), None)),
        "approval_out_of_band_required"
    );
    let (rec, receipt) = eng
        .outcome_amend("O-1", Some("reworded confirmed"), None, None, "lead", home.path(), Some(human()))
        .unwrap();
    assert_eq!(rec.version, Some(2));
    assert!(receipt.is_some());
    assert_eq!(
        code(eng.outcome_amend("O-1", None, Some("AREA-NOPE"), None, "lead", home.path(), Some(human()))),
        "not_found"
    );

    // Reject: Proposed only, non-empty reason, behaviors referencing it are unlinked (both primary and secondary supports).
    assert_eq!(
        code(eng.outcome_reject("O-1", "no", "lead", home.path(), human())),
        "invalid_state_transition"
    );
    assert_eq!(
        code(eng.outcome_reject("O-PROPOSED", "  ", "lead", home.path(), human())),
        "invalid_argument"
    );
    // Persist legacy behaviors referencing O-PROPOSED (primary only and secondary in supports) to prove unlinking.
    let legacy_primary = ro_store::store::BehaviorRecord {
        schema_version: ro_store::store::STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-PROP-PRIM".to_string(),
        outcome_id: "O-PROPOSED".to_string(),
        supports: Vec::new(),
        statement: "Primary ref to proposed".to_string(),
        status: BehaviorStatus::Active,
        applies_to: vec!["src/p1.rs".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        updated_at: "2026-12-01T00:00:00Z".to_string(),
    };
    eng.store().write_behavior(&legacy_primary).unwrap();
    let legacy_multi = ro_store::store::BehaviorRecord {
        schema_version: ro_store::store::STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-PROP-MULTI".to_string(),
        outcome_id: "O-1".to_string(),
        supports: vec!["O-1".to_string(), "O-PROPOSED".to_string()],
        statement: "Multi ref to proposed".to_string(),
        status: BehaviorStatus::Active,
        applies_to: vec!["src/p2.rs".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        updated_at: "2026-12-01T00:00:00Z".to_string(),
    };
    eng.store().write_behavior(&legacy_multi).unwrap();
    let (rej, _) = eng.outcome_reject("O-PROPOSED", "not wanted", "lead", home.path(), human()).unwrap();
    assert_eq!(rej.status, LifecycleStatus::Rejected);
    let after_behaviors = eng.behavior_list(None, None, None).unwrap();
    let b_prim = after_behaviors.iter().find(|b| b.behavior_id == "B-PROP-PRIM").unwrap();
    assert_eq!(b_prim.outcome_id, "");
    assert!(b_prim.supports.is_empty());
    let b_multi = after_behaviors.iter().find(|b| b.behavior_id == "B-PROP-MULTI").unwrap();
    assert_eq!(b_multi.outcome_id, "O-1");
    assert!(b_multi.supports.is_empty());
    assert_eq!(
        code(eng.outcome_reject("O-PROPOSED", "again", "lead", home.path(), human())),
        "invalid_state_transition"
    );

    // Retire: refuses non-terminal dependent goals, then succeeds with proof.
    assert_eq!(
        code(eng.outcome_retire("O-1", "done", "lead", home.path(), Some(human()))),
        "invalid_state_transition"
    );
    let mut goal = eng.store().read_goal("GOAL-1").unwrap();
    goal.status = GoalStatus::Cancelled;
    eng.store().write_goal(&goal).unwrap();
    assert_eq!(code(eng.outcome_retire("O-1", "  ", "lead", home.path(), Some(human()))), "invalid_argument");
    let (rec, _) = eng.outcome_retire("O-1", "done", "lead", home.path(), Some(human())).unwrap();
    assert_eq!(rec.status, LifecycleStatus::Retired);
    assert_eq!(
        code(eng.outcome_retire("O-1", "again", "lead", home.path(), Some(human()))),
        "invalid_state_transition"
    );
    assert_eq!(
        code(eng.outcome_amend("O-1", Some("x"), None, None, "lead", home.path(), Some(human()))),
        "invalid_state_transition"
    );
}

#[test]
fn work_done_requires_a_summary_or_paths_and_merges_paths_cumulatively() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let w = eng.work_add("GOAL-1", "w", "engineering", "implement", vec![], "lead").unwrap();
    eng.work_start("GOAL-1", &w.id, "agent").unwrap();
    assert_eq!(code(eng.work_done("GOAL-1", &w.id, vec![], "   ", "agent")), "invalid_argument");
    assert_eq!(code(eng.work_done("GOAL-1", "WORK-9999", vec![], "x", "agent")), "not_found");
    let done = eng.work_done("GOAL-1", &w.id, vec!["src/a.rs".to_string()], "  ", "agent").unwrap();
    assert_eq!(done.changed_paths, vec!["src/a.rs"]);
    let again = eng
        .work_done("GOAL-1", &w.id, vec!["src/a.rs".to_string(), "src/b.rs".to_string()], "second pass", "agent")
        .unwrap();
    assert_eq!(again.changed_paths, vec!["src/a.rs", "src/b.rs"]);
    assert_eq!(again.claim.as_deref(), Some("second pass"));
    let mut goal = eng.store().read_goal("GOAL-1").unwrap();
    goal.status = GoalStatus::Satisfied;
    eng.store().write_goal(&goal).unwrap();
    assert_eq!(code(eng.work_done("GOAL-1", &w.id, vec![], "late", "agent")), "invalid_state_transition");
}

#[test]
fn seeded_write_guards_effort_area_conservation_and_work_paths_property() {
    let (_d, home, eng) = setup(&["GOAL-1"]);
    let mut rng = StdRng::seed_from_u64(0xB2B2_0001);
    let mut live_areas: Vec<String> = vec!["AREA-1".to_string()];
    let mut next_area = 2usize;
    let mut next_outcome = 1usize;
    let w = eng.work_add("GOAL-1", "prop-work", "engineering", "implement", vec![], "lead").unwrap();
    eng.work_start("GOAL-1", &w.id, "agent").unwrap();

    for step in 0..80usize {
        match rng.gen_range(0..6) {
            0 => {
                // Add a new area.
                let aid = format!("AREA-{next_area}");
                next_area += 1;
                eng.area_add(&aid, &format!("Area {aid}"), "seeded").unwrap();
                live_areas.push(aid);
            }
            1 if !live_areas.is_empty() => {
                // Rename a live area to a fresh ID or collide with an existing one.
                let idx = rng.gen_range(0..live_areas.len());
                let src = live_areas[idx].clone();
                if rng.gen_bool(0.6) {
                    let dst = format!("AREA-R{next_area}");
                    next_area += 1;
                    eng.area_rename(&src, &dst).unwrap();
                    live_areas[idx] = dst;
                } else {
                    let dst = live_areas[rng.gen_range(0..live_areas.len())].clone();
                    let err = eng.area_rename(&src, &dst).unwrap_err();
                    assert!(matches!(err.code_str(), "invalid_argument" | "invalid_state_transition"));
                }
            }
            2 if live_areas.len() >= 2 => {
                // Merge one live area into another; self-merge refuses.
                let i = rng.gen_range(0..live_areas.len());
                let j = rng.gen_range(0..live_areas.len());
                let src = live_areas[i].clone();
                let dst = live_areas[j].clone();
                if i == j {
                    assert_eq!(code(eng.area_merge(&src, &dst)), "invalid_argument");
                } else {
                    eng.area_merge(&src, &dst).unwrap();
                    live_areas.remove(i);
                }
            }
            3 => {
                // Outcome add against valid live area OR bogus/empty area.
                let oid = format!("O-S{next_outcome}");
                next_outcome += 1;
                if rng.gen_bool(0.5) && !live_areas.is_empty() {
                    let area = live_areas[rng.gen_range(0..live_areas.len())].clone();
                    eng.outcome_add(&oid, &format!("Statement {step}"), Some(area), vec![]).unwrap();
                } else {
                    let bad_area = if rng.gen_bool(0.5) { "AREA-MISSING" } else { "   " };
                    let err = eng.outcome_add(&oid, "bad", Some(bad_area.to_string()), vec![]).unwrap_err();
                    assert!(matches!(err.code_str(), "not_found" | "invalid_argument"));
                }
            }
            4 => {
                // Finding add with random valid/invalid effort_to_fix.
                let levels = ["trivial", "small", "medium", "large", "huge", ""];
                let lvl = levels[rng.gen_range(0..levels.len())];
                let note = match rng.gen_range(0..3) {
                    0 => None,
                    1 => Some("1 file (~5m)"),
                    _ => Some("   "),
                };
                match build_effort_to_fix(Some(lvl), note) {
                    Ok(est) => {
                        let rec = eng
                            .finding_add_with_effort(
                                "GOAL-1",
                                format!("F-{step}"),
                                FindingSeverity::Advisory,
                                "seeded",
                                None,
                                est,
                                "agent",
                            )
                            .unwrap();
                        assert!(rec.effort_to_fix.is_some());
                    }
                    Err(e) => assert_eq!(e.code_str(), "invalid_finding_effort"),
                }
            }
            _ => {
                // Work done cumulative path merges without duplicates + workspace escape refusal.
                if rng.gen_bool(0.3) {
                    assert_eq!(
                        code(eng.work_done("GOAL-1", &w.id, vec!["../escape.rs".to_string()], "bad", "agent")),
                        "path_outside_workspace"
                    );
                } else {
                    let p = format!("src/f{}.rs", rng.gen_range(0..5));
                    let updated = eng.work_done("GOAL-1", &w.id, vec![p], format!("pass {step}"), "agent").unwrap();
                    let uniq: BTreeSet<&str> = updated.changed_paths.iter().map(String::as_str).collect();
                    assert_eq!(uniq.len(), updated.changed_paths.len(), "no duplicate changed_paths");
                }
            }
        }

        // Invariants hold after EVERY step: zero dangling area links, zero invalid effort entries.
        let area_map: std::collections::BTreeMap<String, LifecycleStatus> = eng
            .area_list()
            .unwrap()
            .into_iter()
            .map(|a| (a.id, a.status))
            .collect();
        for o in eng.outcome_list().unwrap() {
            if let Some(ref aid) = o.area_id {
                let st = area_map.get(aid).expect("outcome area_id must exist");
                assert!(
                    !matches!(st, LifecycleStatus::Retired | LifecycleStatus::Rejected),
                    "outcome {} points to {:?} area {}",
                    o.id,
                    st,
                    aid
                );
            }
        }
        let detail = eng.goal_get("GOAL-1").unwrap().detail;
        for f in &detail.findings {
            if let Some(ref eff) = f.effort_to_fix {
                if let Some(ref n) = eff.scope_note {
                    assert!(!n.trim().is_empty());
                }
            }
        }
    }
    let _ = home;
}

#[test]
fn seeded_single_use_bound_authorizations_and_nfc_rationale_property() {
    let (_d, _home, eng) = setup(&["GOAL-1"]);
    let mut rng = StdRng::seed_from_u64(0xB2B2_0002);

    // NFC composed vs NFD decomposed rationales (e.g. "café" = U+00E9 vs "cafe\u{0301}").
    let nfc_pairs = [
        ("résumé obsolete", "re\u{0301}sume\u{0301} obsolete"),
        ("naïve check waived", "nai\u{0308}ve check waived"),
        ("café note deferred", "cafe\u{0301} note deferred"),
    ];

    for i in 0..18usize {
        let (composed, decomposed) = nfc_pairs[i % nfc_pairs.len()];
        let kind = i % 3;
        match kind {
            0 => {
                let bid = format!("B-P{i}");
                eng.behavior_add(&bid, "O-1", format!("Beh {i}"), vec![format!("src/b{i}.rs")]).unwrap();
                let (dec, prop) = bound_authorization(&eng, "GOAL-1", "behavior_retire", &bid, composed);
                // Mismatched rationale always fails with human_approval_required without consuming.
                assert_eq!(
                    code(eng.behavior_retire_authorized(BehaviorRetireInput {
                        behavior_id: &bid,
                        goal_id: Some("GOAL-1"),
                        why: Some("different text"),
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })),
                    "human_approval_required"
                );
                // NFD-decomposed equivalent (or omitted --why) succeeds once.
                let why_arg = if rng.gen_bool(0.5) { Some(decomposed) } else { None };
                let (rec, _) = eng
                    .behavior_retire_authorized(BehaviorRetireInput {
                        behavior_id: &bid,
                        goal_id: Some("GOAL-1"),
                        why: why_arg,
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })
                    .unwrap();
                assert_eq!(rec.status, BehaviorStatus::Retired);
                // Reuse always refuses with approval_stale.
                assert_eq!(
                    code(eng.behavior_retire_authorized(BehaviorRetireInput {
                        behavior_id: &bid,
                        goal_id: Some("GOAL-1"),
                        why: None,
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })),
                    "approval_stale"
                );
            }
            1 => {
                let w = eng.work_add("GOAL-1", format!("W-{i}"), "engineering", "implement", vec![], "lead").unwrap();
                let (dec, prop) = bound_authorization(&eng, "GOAL-1", "work_waive", &w.id, composed);
                assert_eq!(
                    code(eng.work_waive(WorkWaiveInput {
                        goal_id: "GOAL-1",
                        work_id: &w.id,
                        why: Some("altered"),
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })),
                    "human_approval_required"
                );
                let why_arg = if rng.gen_bool(0.5) { Some(decomposed) } else { None };
                let (rec, _) = eng
                    .work_waive(WorkWaiveInput {
                        goal_id: "GOAL-1",
                        work_id: &w.id,
                        why: why_arg,
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })
                    .unwrap();
                assert_eq!(rec.status, WorkItemStatus::Waived);
                assert_eq!(
                    code(eng.work_waive(WorkWaiveInput {
                        goal_id: "GOAL-1",
                        work_id: &w.id,
                        why: None,
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })),
                    "approval_stale"
                );
            }
            _ => {
                let f = eng.finding_add("GOAL-1", format!("F-{i}"), FindingSeverity::Advisory, "why", "agent").unwrap();
                let (dec, prop) = bound_authorization(&eng, "GOAL-1", "finding_waive", &f.id, composed);
                assert_eq!(
                    code(eng.finding_waive_authorized(FindingWaiveInput {
                        goal_id: "GOAL-1",
                        finding_id: &f.id,
                        why: Some("altered"),
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })),
                    "human_approval_required"
                );
                let why_arg = if rng.gen_bool(0.5) { Some(decomposed) } else { None };
                let (rec, _) = eng
                    .finding_waive_authorized(FindingWaiveInput {
                        goal_id: "GOAL-1",
                        finding_id: &f.id,
                        why: why_arg,
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })
                    .unwrap();
                assert_eq!(rec.status, FindingStatus::Waived);
                assert_eq!(
                    code(eng.finding_waive_authorized(FindingWaiveInput {
                        goal_id: "GOAL-1",
                        finding_id: &f.id,
                        why: None,
                        actor: "agent",
                        route: WaiverRoute::Bound { decision_id: &dec, proposal_id: &prop },
                    })),
                    "approval_stale"
                );
            }
        }
    }
}

#[test]
fn carried_finding_defect_behaviors_stay_stranded_regardless_of_source_goal_status() {
    let (_d, _home, eng) = setup(&["GOAL-ACT", "GOAL-SAT"]);
    eng.behavior_add("B-ACT-CARRY", "O-1", "active carry target", vec!["src/a.rs".to_string()])
        .unwrap();
    eng.behavior_add("B-SAT-CARRY", "O-1", "satisfied carry target", vec!["src/b.rs".to_string()])
        .unwrap();

    let f_act = eng
        .finding_add("GOAL-ACT", "deferred from active", FindingSeverity::Advisory, "later", "agent")
        .unwrap();
    let f_sat = eng
        .finding_add("GOAL-SAT", "deferred from satisfied", FindingSeverity::Advisory, "later", "agent")
        .unwrap();
    let mut g_sat = eng.store().read_goal("GOAL-SAT").unwrap();
    g_sat.status = GoalStatus::Satisfied;
    eng.store().write_goal(&g_sat).unwrap();

    eng.finding_carry_to_behavior(
        "GOAL-ACT",
        &f_act.id,
        "B-ACT-CARRY",
        "regression deferred out of GOAL-ACT",
        "not in GOAL-ACT scope",
        "agent",
    )
    .unwrap();
    eng.finding_carry_to_behavior(
        "GOAL-SAT",
        &f_sat.id,
        "B-SAT-CARRY",
        "regression deferred out of GOAL-SAT",
        "not in GOAL-SAT scope",
        "agent",
    )
    .unwrap();

    let all = eng.bugs_report(false).unwrap();
    assert_eq!(all.defect_behaviors.len(), 2);
    for (bid, expected_carry) in [
        ("B-ACT-CARRY", format!("GOAL-ACT/{}", f_act.id)),
        ("B-SAT-CARRY", format!("GOAL-SAT/{}", f_sat.id)),
    ] {
        let row = all
            .defect_behaviors
            .iter()
            .find(|r| r.behavior_id == bid)
            .expect("defect behavior present in full report");
        assert_eq!(row.carried_findings, vec![expected_carry]);
        assert!(
            row.remediation_goals.is_empty(),
            "originating carried source goal must not be listed as a remediation goal for {bid}: {:?}",
            row.remediation_goals
        );
    }

    let stranded = eng.bugs_report(true).unwrap();
    let stranded_ids: Vec<&str> = stranded
        .defect_behaviors
        .iter()
        .map(|r| r.behavior_id.as_str())
        .collect();
    assert_eq!(stranded_ids, vec!["B-ACT-CARRY", "B-SAT-CARRY"]);

    // Uncarrying restores behavior to Active and removes it from stranded defects.
    eng.finding_uncarry("GOAL-ACT", &f_act.id, "reopened on source", "agent")
        .unwrap();
    let after_uncarry = eng.bugs_report(true).unwrap();
    let after_ids: Vec<&str> = after_uncarry
        .defect_behaviors
        .iter()
        .map(|r| r.behavior_id.as_str())
        .collect();
    assert_eq!(after_ids, vec!["B-SAT-CARRY"]);
}

#[test]
fn seeded_bugs_stranded_never_treats_carried_source_goals_as_remediation_property() {
    let source_goals = ["GOAL-S0", "GOAL-S1", "GOAL-S2", "GOAL-S3"];
    let (_d, _home, eng) = setup(&source_goals);
    let behaviors = ["B-S0", "B-S1", "B-S2", "B-S3"];
    for (idx, bid) in behaviors.iter().enumerate() {
        eng.behavior_add(*bid, "O-1", format!("Beh {idx}"), vec![format!("src/s{idx}.rs")])
            .unwrap();
    }

    let mut rng = StdRng::seed_from_u64(0xB2B2_0003);
    let mut open_findings: Vec<(String, String)> = Vec::new();
    let mut carried_findings: Vec<(String, String, String)> = Vec::new();
    let statuses = [
        GoalStatus::Active,
        GoalStatus::Paused,
        GoalStatus::Blocked,
        GoalStatus::AwaitingHuman,
        GoalStatus::Satisfied,
    ];

    for step in 0..48usize {
        match rng.gen_range(0..4) {
            0 => {
                // Add an advisory finding on a currently Active source goal.
                let gid = source_goals[rng.gen_range(0..source_goals.len())];
                let mut g = eng.store().read_goal(gid).unwrap();
                if matches!(g.status, GoalStatus::Satisfied | GoalStatus::Accepted | GoalStatus::Cancelled) {
                    g.status = GoalStatus::Active;
                    eng.store().write_goal(&g).unwrap();
                }
                let f = eng
                    .finding_add(gid, format!("Advisory {step}"), FindingSeverity::Advisory, "seeded", "agent")
                    .unwrap();
                open_findings.push((gid.to_string(), f.id));
            }
            1 if !open_findings.is_empty() => {
                // Carry an open finding from a non-terminal source goal (including Active/Satisfied) onto a behavior.
                let idx = rng.gen_range(0..open_findings.len());
                let (gid, fid) = open_findings.remove(idx);
                let mut g = eng.store().read_goal(&gid).unwrap();
                g.status = statuses[rng.gen_range(0..statuses.len())];
                eng.store().write_goal(&g).unwrap();
                let bid = behaviors[rng.gen_range(0..behaviors.len())];
                eng.finding_carry_to_behavior(&gid, &fid, bid, format!("defect {step}"), "defer", "agent")
                    .unwrap();
                carried_findings.push((gid, fid, bid.to_string()));
            }
            2 if !carried_findings.is_empty() => {
                // Uncarry a previously carried finding.
                let idx = rng.gen_range(0..carried_findings.len());
                let (gid, fid, _bid) = carried_findings.remove(idx);
                let mut g = eng.store().read_goal(&gid).unwrap();
                if matches!(g.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
                    g.status = GoalStatus::Active;
                    eng.store().write_goal(&g).unwrap();
                }
                eng.finding_uncarry(&gid, &fid, "re-triage", "agent").unwrap();
                open_findings.push((gid, fid));
            }
            _ => {
                // Mutate a source goal's status across live and terminal states.
                let gid = source_goals[rng.gen_range(0..source_goals.len())];
                let mut g = eng.store().read_goal(gid).unwrap();
                let all_statuses = [
                    GoalStatus::Active,
                    GoalStatus::Paused,
                    GoalStatus::Blocked,
                    GoalStatus::AwaitingHuman,
                    GoalStatus::Satisfied,
                    GoalStatus::Accepted,
                    GoalStatus::Cancelled,
                ];
                g.status = all_statuses[rng.gen_range(0..all_statuses.len())];
                eng.store().write_goal(&g).unwrap();
            }
        }

        // Invariant after every step:
        // Every behavior with at least one carried finding is Defect, has empty remediation_goals
        // (never claiming an originating carried source goal as remediation), and appears in --stranded.
        let expected_defects: BTreeSet<&str> = carried_findings.iter().map(|(_, _, b)| b.as_str()).collect();
        let all = eng.bugs_report(false).unwrap();
        let stranded = eng.bugs_report(true).unwrap();

        let all_ids: BTreeSet<&str> = all.defect_behaviors.iter().map(|r| r.behavior_id.as_str()).collect();
        let stranded_ids: BTreeSet<&str> = stranded.defect_behaviors.iter().map(|r| r.behavior_id.as_str()).collect();
        assert_eq!(all_ids, expected_defects, "step {step}: full report defect behaviors mismatch");
        assert_eq!(stranded_ids, expected_defects, "step {step}: stranded report hid carried defect behaviors");
        for row in &all.defect_behaviors {
            assert!(
                row.remediation_goals.is_empty(),
                "step {step}: originating carried source goal leaked into remediation_goals for {}: {:?}",
                row.behavior_id,
                row.remediation_goals
            );
            assert!(!row.carried_findings.is_empty());
        }
    }
}

#[test]
fn seeded_singular_history_list_views_property() {
    let (_d, home, eng) = setup(&["GOAL-FINDINGS", "GOAL-CARRY-DST"]);
    let mut rng = StdRng::seed_from_u64(0xB2B2_0004);

    // Track canonical IDs and statuses across all singular list domains.
    let mut goal_ids: Vec<String> = vec!["GOAL-FINDINGS".to_string(), "GOAL-CARRY-DST".to_string()];
    let mut idea_ids: Vec<String> = Vec::new();
    let mut plan_ids: Vec<String> = Vec::new();
    let mut outcome_ids: Vec<String> = vec!["O-1".to_string(), "O-PROPOSED".to_string()];
    let mut behavior_ids: Vec<String> = Vec::new();
    let mut open_findings: Vec<String> = Vec::new();
    let mut open_bugs: Vec<String> = Vec::new();

    let mut next_goal = 1usize;
    let mut next_idea = 1usize;
    let mut next_plan = 1usize;
    let mut next_outcome = 2usize;
    let mut next_behavior = 1usize;

    // Track observed coverage of every terminal/archived status and every finding status.
    let mut seen_goal_accepted = false;
    let mut seen_goal_cancelled = false;
    let mut seen_idea_discarded = false;
    let mut seen_idea_promoted = false;
    let mut seen_plan_closed = false;
    let mut seen_outcome_retired = false;
    let mut seen_outcome_rejected = false;
    let mut seen_behavior_retired = false;
    let mut seen_finding_statuses: BTreeSet<&'static str> = BTreeSet::new();
    let mut seen_bug_resolved = false;

    for step in 0..120usize {
        match rng.gen_range(0..7) {
            0 => {
                // Goals: create or transition across all statuses including Accepted/Cancelled.
                if goal_ids.len() < 8 && (goal_ids.len() < 4 || rng.gen_bool(0.45)) {
                    let gid = format!("GOAL-H{next_goal}");
                    next_goal += 1;
                    eng.goal_create(goal_input(&gid, "O-1")).unwrap();
                    goal_ids.push(gid);
                } else {
                    let idx = rng.gen_range(2..goal_ids.len());
                    let gid = &goal_ids[idx];
                    let statuses = [
                        GoalStatus::Active,
                        GoalStatus::Paused,
                        GoalStatus::Blocked,
                        GoalStatus::AwaitingHuman,
                        GoalStatus::Satisfied,
                        GoalStatus::Accepted,
                        GoalStatus::Cancelled,
                    ];
                    let next_st = statuses[rng.gen_range(0..statuses.len())];
                    let mut rec = eng.store().read_goal(gid).unwrap();
                    rec.status = next_st;
                    eng.store().write_goal(&rec).unwrap();
                    if next_st == GoalStatus::Accepted {
                        seen_goal_accepted = true;
                    }
                    if next_st == GoalStatus::Cancelled {
                        seen_goal_cancelled = true;
                    }
                }
            }
            1 => {
                // Ideas: capture or transition across Active, Parked, Discarded, Promoted.
                if idea_ids.len() < 8 && (idea_ids.is_empty() || rng.gen_bool(0.45)) {
                    let iid = format!("IDEA-H{next_idea}");
                    next_idea += 1;
                    eng.idea_capture(&iid, &format!("Idea {step}"), "desc", vec![]).unwrap();
                    idea_ids.push(iid);
                } else {
                    let iid = &idea_ids[rng.gen_range(0..idea_ids.len())];
                    let cur = eng
                        .idea_list()
                        .unwrap()
                        .into_iter()
                        .find(|i| i.id == *iid)
                        .unwrap();
                    let next_opt = match cur.status {
                        IdeaStatus::Active => Some(
                            [IdeaStatus::Parked, IdeaStatus::Discarded, IdeaStatus::Promoted]
                                [rng.gen_range(0..3)],
                        ),
                        IdeaStatus::Parked => Some(
                            [IdeaStatus::Active, IdeaStatus::Discarded, IdeaStatus::Promoted]
                                [rng.gen_range(0..3)],
                        ),
                        IdeaStatus::Discarded | IdeaStatus::Promoted => None,
                    };
                    if let Some(next_st) = next_opt {
                        eng.idea_set_status(iid, next_st).unwrap();
                        if next_st == IdeaStatus::Discarded {
                            seen_idea_discarded = true;
                        }
                        if next_st == IdeaStatus::Promoted {
                            seen_idea_promoted = true;
                        }
                    }
                }
            }
            2 => {
                // Plans: create, approve, or close.
                if plan_ids.len() < 8 && (plan_ids.is_empty() || rng.gen_bool(0.45)) {
                    let pid = format!("PLAN-H{next_plan}");
                    next_plan += 1;
                    eng.plan_create(&pid, &format!("Plan {step}"), None, "summary").unwrap();
                    plan_ids.push(pid);
                } else {
                    let pid = &plan_ids[rng.gen_range(0..plan_ids.len())];
                    let cur = eng
                        .plan_list()
                        .unwrap()
                        .into_iter()
                        .find(|p| p.id == *pid)
                        .unwrap();
                    match cur.status {
                        PlanStatus::Draft => {
                            eng.plan_approve(pid, "lead", home.path(), human()).unwrap();
                        }
                        PlanStatus::Approved => {
                            eng.plan_close(pid).unwrap();
                            seen_plan_closed = true;
                        }
                        PlanStatus::Closed => {}
                    }
                }
            }
            3 => {
                // Outcomes: add Proposed, confirm, reject (Proposed only), or retire.
                if outcome_ids.len() < 9 && (outcome_ids.len() < 4 || rng.gen_bool(0.45)) {
                    let oid = format!("O-H{next_outcome}");
                    next_outcome += 1;
                    eng.outcome_add(&oid, &format!("Outcome {step}"), Some("AREA-1".to_string()), vec![])
                        .unwrap();
                    outcome_ids.push(oid);
                } else {
                    // Skip O-1 (has dependent goals).
                    let idx = rng.gen_range(1..outcome_ids.len());
                    let oid = &outcome_ids[idx];
                    let cur = eng
                        .outcome_list()
                        .unwrap()
                        .into_iter()
                        .find(|o| o.id == *oid)
                        .unwrap();
                    match cur.status {
                        LifecycleStatus::Proposed => match rng.gen_range(0..3) {
                            0 => {
                                eng.outcome_confirm(oid, "lead", home.path(), human()).unwrap();
                            }
                            1 => {
                                eng.outcome_reject(oid, "rejected in seeded test", "lead", home.path(), human())
                                    .unwrap();
                                seen_outcome_rejected = true;
                            }
                            _ => {
                                eng.outcome_retire(oid, "retired proposed", "lead", home.path(), None)
                                    .unwrap();
                                seen_outcome_retired = true;
                            }
                        },
                        LifecycleStatus::Confirmed => {
                            eng.outcome_retire(oid, "retired confirmed", "lead", home.path(), Some(human()))
                                .unwrap();
                            seen_outcome_retired = true;
                        }
                        LifecycleStatus::Retired | LifecycleStatus::Rejected => {}
                    }
                }
            }
            4 => {
                // Behaviors: add Active or retire via human proof.
                if behavior_ids.len() < 7 && (behavior_ids.is_empty() || rng.gen_bool(0.55)) {
                    let bid = format!("B-H{next_behavior}");
                    next_behavior += 1;
                    eng.behavior_add(&bid, "O-1", format!("Beh {step}"), vec![format!("src/h{step}.rs")])
                        .unwrap();
                    behavior_ids.push(bid);
                } else {
                    let bid = &behavior_ids[rng.gen_range(0..behavior_ids.len())];
                    let cur = eng
                        .behavior_list(None, None, None)
                        .unwrap()
                        .into_iter()
                        .find(|b| b.behavior_id == *bid)
                        .unwrap();
                    if cur.status != BehaviorStatus::Retired {
                        eng.behavior_retire_authorized(BehaviorRetireInput {
                            behavior_id: bid,
                            goal_id: None,
                            why: Some("retired in seeded property"),
                            actor: "agent",
                            route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
                        })
                        .unwrap();
                        seen_behavior_retired = true;
                    }
                }
            }
            5 => {
                // Findings on GOAL-FINDINGS: add Open, or transition to Resolved/Ignored/Waived/Carried.
                if open_findings.is_empty() || rng.gen_bool(0.45) {
                    let f = eng
                        .finding_add(
                            "GOAL-FINDINGS",
                            format!("Find {step}"),
                            FindingSeverity::Advisory,
                            "seeded",
                            "agent",
                        )
                        .unwrap();
                    open_findings.push(f.id);
                    seen_finding_statuses.insert("open");
                } else {
                    let idx = rng.gen_range(0..open_findings.len());
                    let fid = open_findings.remove(idx);
                    match rng.gen_range(0..4) {
                        0 => {
                            eng.finding_resolve("GOAL-FINDINGS", &fid, "fixed", "agent").unwrap();
                            seen_finding_statuses.insert("resolved");
                        }
                        1 => {
                            eng.finding_ignore_verified(
                                "GOAL-FINDINGS",
                                &fid,
                                "ignored minor",
                                "agent",
                                home.path(),
                                None,
                            )
                            .unwrap();
                            seen_finding_statuses.insert("ignored");
                        }
                        2 => {
                            eng.finding_waive_authorized(FindingWaiveInput {
                                goal_id: "GOAL-FINDINGS",
                                finding_id: &fid,
                                why: Some("waived in seeded property"),
                                actor: "agent",
                                route: WaiverRoute::Human { home_dir: home.path(), approval: human() },
                            })
                            .unwrap();
                            seen_finding_statuses.insert("waived");
                        }
                        _ => {
                            eng.finding_carry_to_goal(
                                "GOAL-FINDINGS",
                                &fid,
                                "GOAL-CARRY-DST",
                                "carried in seeded property",
                                "agent",
                            )
                            .unwrap();
                            seen_finding_statuses.insert("carried");
                        }
                    }
                }
            }
            _ => {
                // Standalone bugs: report Open or resolve.
                if open_bugs.is_empty() || rng.gen_bool(0.5) {
                    let b = eng
                        .bug_report(&format!("Bug {step}"), "desc", None, None, None, None, "agent")
                        .unwrap();
                    open_bugs.push(b.id);
                } else {
                    let idx = rng.gen_range(0..open_bugs.len());
                    let bid = open_bugs.remove(idx);
                    eng.bug_resolve(&bid, "resolved", None, "agent").unwrap();
                    seen_bug_resolved = true;
                }
            }
        }

        // Verify ALL singular --history list invariants after EVERY step.
        // 1. Goals: default omits Accepted & Cancelled; --history includes all.
        let all_goals = eng.goal_list().unwrap();
        let g_def = eng.goal_list_with_history(false).unwrap();
        let g_hist = eng.goal_list_with_history(true).unwrap();
        let expected_g_def: Vec<String> = all_goals
            .iter()
            .filter(|g| !matches!(g.status, GoalStatus::Accepted | GoalStatus::Cancelled))
            .map(|g| g.goal_id.clone())
            .collect();
        assert_eq!(
            g_def.iter().map(|g| g.goal_id.clone()).collect::<Vec<_>>(),
            expected_g_def,
            "step {step}: goal default list mismatch"
        );
        assert_eq!(
            g_hist.iter().map(|g| g.goal_id.clone()).collect::<Vec<_>>(),
            all_goals.iter().map(|g| g.goal_id.clone()).collect::<Vec<_>>(),
            "step {step}: goal --history list mismatch"
        );

        // 2. Ideas: default omits Discarded & Promoted; --history includes all.
        let all_ideas = eng.idea_list().unwrap();
        let i_def = eng.idea_list_with_history(false).unwrap();
        let i_hist = eng.idea_list_with_history(true).unwrap();
        let expected_i_def: Vec<String> = all_ideas
            .iter()
            .filter(|i| !matches!(i.status, IdeaStatus::Discarded | IdeaStatus::Promoted))
            .map(|i| i.id.clone())
            .collect();
        assert_eq!(
            i_def.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
            expected_i_def,
            "step {step}: idea default list mismatch"
        );
        assert_eq!(
            i_hist.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
            all_ideas.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
            "step {step}: idea --history list mismatch"
        );

        // 3. Plans: default omits Closed; --history includes all.
        let all_plans = eng.plan_list().unwrap();
        let p_def = eng.plan_list_with_history(false).unwrap();
        let p_hist = eng.plan_list_with_history(true).unwrap();
        let expected_p_def: Vec<String> = all_plans
            .iter()
            .filter(|p| p.status != PlanStatus::Closed)
            .map(|p| p.id.clone())
            .collect();
        assert_eq!(
            p_def.iter().map(|p| p.id.clone()).collect::<Vec<_>>(),
            expected_p_def,
            "step {step}: plan default list mismatch"
        );
        assert_eq!(
            p_hist.iter().map(|p| p.id.clone()).collect::<Vec<_>>(),
            all_plans.iter().map(|p| p.id.clone()).collect::<Vec<_>>(),
            "step {step}: plan --history list mismatch"
        );

        // 4. Outcomes: default omits Retired & Rejected; --history includes all.
        let all_outcomes = eng.outcome_list().unwrap();
        let o_def = eng.outcome_list_with_history(false).unwrap();
        let o_hist = eng.outcome_list_with_history(true).unwrap();
        let expected_o_def: Vec<String> = all_outcomes
            .iter()
            .filter(|o| !matches!(o.status, LifecycleStatus::Retired | LifecycleStatus::Rejected))
            .map(|o| o.id.clone())
            .collect();
        assert_eq!(
            o_def.iter().map(|o| o.id.clone()).collect::<Vec<_>>(),
            expected_o_def,
            "step {step}: outcome default list mismatch"
        );
        assert_eq!(
            o_hist.iter().map(|o| o.id.clone()).collect::<Vec<_>>(),
            all_outcomes.iter().map(|o| o.id.clone()).collect::<Vec<_>>(),
            "step {step}: outcome --history list mismatch"
        );

        // 5. Behaviors: default omits Retired; --history includes all; explicit --status retired returns Retired.
        let all_behaviors = eng.behavior_list(None, None, None).unwrap();
        let b_def = eng.behavior_list_with_history(None, None, None, false).unwrap();
        let b_hist = eng.behavior_list_with_history(None, None, None, true).unwrap();
        let b_explicit_ret = eng
            .behavior_list_with_history(None, None, Some(BehaviorStatus::Retired), false)
            .unwrap();
        let expected_b_def: Vec<String> = all_behaviors
            .iter()
            .filter(|b| b.status != BehaviorStatus::Retired)
            .map(|b| b.behavior_id.clone())
            .collect();
        let expected_b_ret: Vec<String> = all_behaviors
            .iter()
            .filter(|b| b.status == BehaviorStatus::Retired)
            .map(|b| b.behavior_id.clone())
            .collect();
        assert_eq!(
            b_def.iter().map(|b| b.behavior_id.clone()).collect::<Vec<_>>(),
            expected_b_def,
            "step {step}: behavior default list mismatch"
        );
        assert_eq!(
            b_hist.iter().map(|b| b.behavior_id.clone()).collect::<Vec<_>>(),
            all_behaviors.iter().map(|b| b.behavior_id.clone()).collect::<Vec<_>>(),
            "step {step}: behavior --history list mismatch"
        );
        assert_eq!(
            b_explicit_ret.iter().map(|b| b.behavior_id.clone()).collect::<Vec<_>>(),
            expected_b_ret,
            "step {step}: behavior explicit --status retired mismatch"
        );

        // 6. Findings: default returns ALL statuses (Open, Resolved, Ignored, Waived, Carried); --history is idempotent.
        let all_findings = eng.goal_get("GOAL-FINDINGS").unwrap().detail.findings;
        let f_def = eng.finding_list_with_history("GOAL-FINDINGS", false).unwrap();
        let f_hist = eng.finding_list_with_history("GOAL-FINDINGS", true).unwrap();
        assert_eq!(f_def.len(), all_findings.len(), "step {step}: finding default must return all statuses");
        assert_eq!(
            f_def.iter().map(|f| (&f.id, f.status)).collect::<Vec<_>>(),
            all_findings.iter().map(|f| (&f.id, f.status)).collect::<Vec<_>>()
        );
        assert_eq!(
            f_hist.iter().map(|f| (&f.id, f.status)).collect::<Vec<_>>(),
            f_def.iter().map(|f| (&f.id, f.status)).collect::<Vec<_>>(),
            "step {step}: finding --history must be idempotent"
        );

        // 7. Bugs: default returns Open only; --history includes Resolved.
        let all_bugs = eng.bug_list().unwrap();
        let bug_def = eng.bug_list_with_history(false).unwrap();
        let bug_hist = eng.bug_list_with_history(true).unwrap();
        assert_eq!(
            bug_def.iter().map(|b| b.id.clone()).collect::<Vec<_>>(),
            all_bugs
                .iter()
                .filter(|b| b.status == BugStatus::Open)
                .map(|b| b.id.clone())
                .collect::<Vec<_>>(),
            "step {step}: bug default list mismatch"
        );
        assert_eq!(
            bug_hist.iter().map(|b| b.id.clone()).collect::<Vec<_>>(),
            all_bugs.iter().map(|b| b.id.clone()).collect::<Vec<_>>(),
            "step {step}: bug --history list mismatch"
        );
    }

    // Confirm every terminal/archived status and all five finding statuses were exercised.
    assert!(seen_goal_accepted, "seeded run must exercise Accepted goals");
    assert!(seen_goal_cancelled, "seeded run must exercise Cancelled goals");
    assert!(seen_idea_discarded, "seeded run must exercise Discarded ideas");
    assert!(seen_idea_promoted, "seeded run must exercise Promoted ideas");
    assert!(seen_plan_closed, "seeded run must exercise Closed plans");
    assert!(seen_outcome_retired, "seeded run must exercise Retired outcomes");
    assert!(seen_outcome_rejected, "seeded run must exercise Rejected outcomes");
    assert!(seen_behavior_retired, "seeded run must exercise Retired behaviors");
    assert!(seen_bug_resolved, "seeded run must exercise Resolved bugs");
    for expected in ["open", "resolved", "ignored", "waived", "carried"] {
        assert!(
            seen_finding_statuses.contains(expected),
            "seeded run must exercise finding status {expected}"
        );
    }
}

#[test]
fn defect_bookkeeping_unifies_standalone_bugs_carries_migrated_defects_and_retirement() {
    let (dir, home, eng) = setup(&["GOAL-1"]);

    // (1a) Migrated defect behavior: resolving a standalone bug must NOT clear Defect back to Active
    // while an unresolved migrated defect remains in .ro/behavior-defects/<B-ID>.json.
    eng.behavior_add("B-MIG", "O-1", "migrated defect behavior", vec!["src/mig.rs".to_string()])
        .unwrap();
    let mut mig = eng.store().read_behavior("B-MIG").unwrap();
    mig.status = BehaviorStatus::Defect;
    eng.store().write_behavior(&mig).unwrap();
    let mig_defect_path = dir.path().join(".ro/behavior-defects/B-MIG.json");
    ro_store::atomic::atomic_write_json(
        &mig_defect_path,
        &serde_json::json!({
            "schema_version": "1.0",
            "behavior_id": "B-MIG",
            "defect": { "report": "Migrated legacy GDD defect" }
        }),
    )
    .unwrap();
    let mig_bug = eng
        .bug_report("Secondary bug", "on migrated defect", Some("B-MIG"), None, None, None, "agent")
        .unwrap();
    eng.bug_resolve(&mig_bug.id, "fixed secondary", None, "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-MIG").unwrap().status,
        BehaviorStatus::Defect,
        "resolving standalone bug must preserve Defect when migrated defect sidecar remains"
    );
    assert!(mig_defect_path.is_file());
    let stranded_mig = eng.bugs_report(true).unwrap();
    assert!(
        stranded_mig.defect_behaviors.iter().any(|r| r.behavior_id == "B-MIG"),
        "migrated defect behavior must remain in ro bugs --stranded"
    );

    // (1b) Bare pre-existing defect behavior (status=Defect, no sidecar): reporting and resolving
    // a standalone bug must also preserve Defect.
    eng.behavior_add("B-BARE", "O-1", "bare pre-existing defect", vec!["src/bare.rs".to_string()])
        .unwrap();
    let mut bare = eng.store().read_behavior("B-BARE").unwrap();
    bare.status = BehaviorStatus::Defect;
    eng.store().write_behavior(&bare).unwrap();
    let bare_bug = eng
        .bug_report("Bare bug", "on bare defect", Some("B-BARE"), None, None, None, "agent")
        .unwrap();
    eng.bug_resolve(&bare_bug.id, "fixed bare bug", None, "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-BARE").unwrap().status,
        BehaviorStatus::Defect,
        "resolving standalone bug on bare pre-existing Defect must preserve Defect"
    );

    // (2a) Carry finding -> report standalone bug -> uncarry finding: behavior must remain Defect
    // and the still-open bug must remain visible in ro bugs --stranded.
    eng.behavior_add("B-CB", "O-1", "carry then bug", vec!["src/cb.rs".to_string()])
        .unwrap();
    let f_cb = eng
        .finding_add("GOAL-1", "Advisory carry first", FindingSeverity::Advisory, "defer", "agent")
        .unwrap();
    eng.finding_carry_to_behavior("GOAL-1", &f_cb.id, "B-CB", "carried report", "defer", "agent")
        .unwrap();
    let cb_bug = eng
        .bug_report("Bug after carry", "still broken", Some("B-CB"), None, None, None, "agent")
        .unwrap();
    eng.finding_uncarry("GOAL-1", &f_cb.id, "reopen finding", "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-CB").unwrap().status,
        BehaviorStatus::Defect,
        "uncarrying finding while standalone bug is still Open must keep behavior Defect"
    );
    assert!(
        !dir.path().join(".ro/behavior-defects/B-CB.json").exists(),
        "empty non-pre-existing sidecar should be removed on uncarry"
    );
    let stranded_cb = eng.bugs_report(true).unwrap();
    let cb_row = stranded_cb
        .defect_behaviors
        .iter()
        .find(|r| r.behavior_id == "B-CB")
        .expect("B-CB with open bug must remain visible in ro bugs --stranded");
    assert_eq!(cb_row.open_bugs, vec![cb_bug.id.clone()]);
    eng.bug_resolve(&cb_bug.id, "fixed cb bug", None, "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-CB").unwrap().status,
        BehaviorStatus::Active,
        "resolving final open bug after uncarry must restore Active"
    );

    // (2b) Retiring a behavior with an open standalone bug must NOT hide that open bug from
    // ro bugs --stranded, and resolving the bug must NOT resurrect the retired behavior.
    eng.behavior_add("B-RET", "O-1", "retire with open bug", vec!["src/ret.rs".to_string()])
        .unwrap();
    let ret_bug = eng
        .bug_report("Bug on retired", "open bug before retire", Some("B-RET"), None, None, None, "agent")
        .unwrap();
    eng.behavior_retire_authorized(BehaviorRetireInput {
        behavior_id: "B-RET",
        goal_id: None,
        why: Some("superseded behavior"),
        actor: "rodney",
        route: WaiverRoute::Human {
            home_dir: home.path(),
            approval: human(),
        },
    })
    .unwrap();
    assert_eq!(eng.store().read_behavior("B-RET").unwrap().status, BehaviorStatus::Retired);
    let stranded_ret = eng.bugs_report(true).unwrap();
    assert!(
        stranded_ret.open_bugs.iter().any(|b| b.id == ret_bug.id),
        "open bug on a retired behavior must surface in ro bugs --stranded open_bugs: {:?}",
        stranded_ret
    );
    eng.bug_resolve(&ret_bug.id, "obsolete after retirement", None, "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-RET").unwrap().status,
        BehaviorStatus::Retired,
        "resolving bug on retired behavior must keep it Retired"
    );
    let stranded_ret_after = eng.bugs_report(true).unwrap();
    assert!(!stranded_ret_after.open_bugs.iter().any(|b| b.id == ret_bug.id));

    // (3) Report standalone bug -> carry finding -> uncarry finding -> resolve bug: must NOT leave
    // pre_existing_defect:true behind or trap the behavior permanently in Defect.
    eng.behavior_add("B-BC", "O-1", "bug then carry", vec!["src/bc.rs".to_string()])
        .unwrap();
    let bc_bug = eng
        .bug_report("Bug first", "reported before carry", Some("B-BC"), None, None, None, "agent")
        .unwrap();
    let f_bc = eng
        .finding_add("GOAL-1", "Advisory carry after bug", FindingSeverity::Advisory, "defer", "agent")
        .unwrap();
    eng.finding_carry_to_behavior("GOAL-1", &f_bc.id, "B-BC", "carry after bug", "defer", "agent")
        .unwrap();
    eng.finding_uncarry("GOAL-1", &f_bc.id, "reopen after carry", "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-BC").unwrap().status,
        BehaviorStatus::Defect,
        "B-BC must stay Defect while bc_bug is still Open"
    );
    assert!(
        !dir.path().join(".ro/behavior-defects/B-BC.json").exists(),
        "uncarrying finding on bug-induced Defect must not leave pre_existing_defect sidecar behind"
    );
    eng.bug_resolve(&bc_bug.id, "fixed bc bug", None, "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-BC").unwrap().status,
        BehaviorStatus::Active,
        "resolving bc_bug after uncarry must return B-BC to Active (never permanently stuck in Defect)"
    );

    // Reverse clearance order of (3): report bug -> carry finding -> resolve bug -> uncarry finding.
    let bc_bug2 = eng
        .bug_report("Bug first 2", "reported before carry 2", Some("B-BC"), None, None, None, "agent")
        .unwrap();
    eng.finding_carry_to_behavior("GOAL-1", &f_bc.id, "B-BC", "carry 2", "defer", "agent")
        .unwrap();
    eng.bug_resolve(&bc_bug2.id, "fixed bc bug 2", None, "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-BC").unwrap().status,
        BehaviorStatus::Defect,
        "B-BC must stay Defect while carried finding remains"
    );
    eng.finding_uncarry("GOAL-1", &f_bc.id, "reopen 2", "agent").unwrap();
    assert_eq!(
        eng.store().read_behavior("B-BC").unwrap().status,
        BehaviorStatus::Active,
        "uncarrying final finding after bug resolution must return B-BC to Active"
    );
    assert!(!dir.path().join(".ro/behavior-defects/B-BC.json").exists());
}

#[test]
fn seeded_defect_bookkeeping_state_machine_property() {
    use std::collections::BTreeMap;

    let (dir, home, eng) = setup(&["GOAL-1"]);
    let behaviors = ["B-ACT-0", "B-ACT-1", "B-MIG-0", "B-BARE-0", "B-RET-0"];
    for (i, bid) in behaviors.iter().enumerate() {
        eng.behavior_add(*bid, "O-1", format!("Beh {i}"), vec![format!("src/d{i}.rs")])
            .unwrap();
    }
    // Seed B-MIG-0 as a migrated defect behavior with legacy sidecar (no pre_existing_defect key).
    let mut mig = eng.store().read_behavior("B-MIG-0").unwrap();
    mig.status = BehaviorStatus::Defect;
    eng.store().write_behavior(&mig).unwrap();
    ro_store::atomic::atomic_write_json(
        &dir.path().join(".ro/behavior-defects/B-MIG-0.json"),
        &serde_json::json!({
            "schema_version": "1.0",
            "behavior_id": "B-MIG-0",
            "defect": { "report": "Migrated defect" }
        }),
    )
    .unwrap();
    // Seed B-BARE-0 as a bare pre-existing defect behavior (status=Defect, no sidecar).
    let mut bare = eng.store().read_behavior("B-BARE-0").unwrap();
    bare.status = BehaviorStatus::Defect;
    eng.store().write_behavior(&bare).unwrap();

    // Ground-truth reference model.
    let pre_existing: BTreeSet<&str> = ["B-MIG-0", "B-BARE-0"].into_iter().collect();
    let mut retired: BTreeSet<&str> = BTreeSet::new();
    let mut open_bugs: BTreeMap<String, Option<String>> = BTreeMap::new(); // bug_id -> Option<behavior_id>
    let mut open_findings: Vec<String> = Vec::new();
    let mut carried_findings: BTreeMap<String, String> = BTreeMap::new(); // finding_id -> behavior_id

    let mut rng = StdRng::seed_from_u64(0xB2B2_0006);

    let check_invariants = |step: &str,
                            retired: &BTreeSet<&str>,
                            open_bugs: &BTreeMap<String, Option<String>>,
                            carried_findings: &BTreeMap<String, String>| {
        // 1. Behavior status + sidecar cleanliness invariant.
        for &bid in &behaviors {
            let rec = eng.store().read_behavior(bid).unwrap();
            let bug_count = open_bugs.values().filter(|b| b.as_deref() == Some(bid)).count();
            let carry_count = carried_findings.values().filter(|b| b.as_str() == bid).count();
            if retired.contains(bid) {
                assert_eq!(rec.status, BehaviorStatus::Retired, "{step}: {bid} must remain Retired");
            } else {
                let expected = if bug_count > 0 || carry_count > 0 || pre_existing.contains(bid) {
                    BehaviorStatus::Defect
                } else {
                    BehaviorStatus::Active
                };
                assert_eq!(
                    rec.status, expected,
                    "{step}: {bid} status mismatch (bugs={bug_count}, carries={carry_count}, pre={})",
                    pre_existing.contains(bid)
                );
                if !pre_existing.contains(bid) && carry_count == 0 {
                    assert!(
                        !dir.path().join(format!(".ro/behavior-defects/{bid}.json")).exists(),
                        "{step}: {bid} leaked stale behavior-defects sidecar"
                    );
                }
            }
        }

        // 2. Stranded bugs report completeness & non-duplication invariant.
        let stranded = eng.bugs_report(true).unwrap();
        let mut seen_in_behaviors: BTreeSet<String> = BTreeSet::new();
        for row in &stranded.defect_behaviors {
            for bug_id in &row.open_bugs {
                assert!(seen_in_behaviors.insert(bug_id.clone()), "{step}: duplicate bug {bug_id} in defect_behaviors");
            }
        }
        let seen_in_open: BTreeSet<String> = stranded.open_bugs.iter().map(|b| b.id.clone()).collect();
        for bug_id in open_bugs.keys() {
            let in_beh = seen_in_behaviors.contains(bug_id);
            let in_open = seen_in_open.contains(bug_id);
            assert!(
                in_beh ^ in_open,
                "{step}: open bug {bug_id} (target={:?}) must appear in exactly one of defect_behaviors ({in_beh}) or open_bugs ({in_open})",
                open_bugs.get(bug_id)
            );
        }
    };

    for step in 0..120usize {
        let live_behaviors: Vec<&str> = behaviors
            .iter()
            .copied()
            .filter(|b| !retired.contains(b))
            .collect();
        match rng.gen_range(0..6) {
            0 => {
                // Report a standalone bug (linked to a live behavior or unlinked).
                let target = if rng.gen_bool(0.85) {
                    Some(live_behaviors[rng.gen_range(0..live_behaviors.len())])
                } else {
                    None
                };
                let bug = eng
                    .bug_report(
                        &format!("Bug {step}"),
                        &format!("Desc {step}"),
                        target,
                        None,
                        None,
                        None,
                        "agent",
                    )
                    .unwrap();
                open_bugs.insert(bug.id, target.map(str::to_string));
            }
            1 if !open_bugs.is_empty() => {
                // Resolve a random open bug.
                let keys: Vec<String> = open_bugs.keys().cloned().collect();
                let bug_id = keys[rng.gen_range(0..keys.len())].clone();
                eng.bug_resolve(&bug_id, "fixed in property step", None, "agent")
                    .unwrap();
                open_bugs.remove(&bug_id);
            }
            2 => {
                // Add an advisory finding if needed and carry it onto a live behavior.
                let fid = if let Some(fid) = open_findings.pop() {
                    fid
                } else {
                    eng.finding_add(
                        "GOAL-1",
                        format!("Adv {step}"),
                        FindingSeverity::Advisory,
                        "prop",
                        "agent",
                    )
                    .unwrap()
                    .id
                };
                let bid = live_behaviors[rng.gen_range(0..live_behaviors.len())];
                eng.finding_carry_to_behavior(
                    "GOAL-1",
                    &fid,
                    bid,
                    format!("carry report {step}"),
                    "defer",
                    "agent",
                )
                .unwrap();
                carried_findings.insert(fid, bid.to_string());
            }
            3 => {
                // Uncarry a carried finding whose behavior is not retired.
                let uncarriable: Vec<String> = carried_findings
                    .iter()
                    .filter(|(_, bid)| !retired.contains(bid.as_str()))
                    .map(|(fid, _)| fid.clone())
                    .collect();
                if !uncarriable.is_empty() {
                    let fid = &uncarriable[rng.gen_range(0..uncarriable.len())];
                    eng.finding_uncarry("GOAL-1", fid, "undo carry", "agent").unwrap();
                    carried_findings.remove(fid);
                    open_findings.push(fid.clone());
                }
            }
            4 if step >= 40 && !retired.contains("B-RET-0") => {
                // Retire B-RET-0 mid-run (potentially with open bugs / carried findings attached).
                eng.behavior_retire_authorized(BehaviorRetireInput {
                    behavior_id: "B-RET-0",
                    goal_id: None,
                    why: Some("retired mid-property run"),
                    actor: "rodney",
                    route: WaiverRoute::Human {
                        home_dir: home.path(),
                        approval: human(),
                    },
                })
                .unwrap();
                retired.insert("B-RET-0");
            }
            _ => {}
        }
        check_invariants(&format!("step {step}"), &retired, &open_bugs, &carried_findings);
    }

    // Drain phase: resolve all remaining open bugs and uncarry all remaining non-retired carries.
    let remaining_bugs: Vec<String> = open_bugs.keys().cloned().collect();
    for bug_id in remaining_bugs {
        eng.bug_resolve(&bug_id, "drain fix", None, "agent").unwrap();
        open_bugs.remove(&bug_id);
        check_invariants(&format!("drain bug {bug_id}"), &retired, &open_bugs, &carried_findings);
    }
    let remaining_carries: Vec<String> = carried_findings
        .iter()
        .filter(|(_, bid)| !retired.contains(bid.as_str()))
        .map(|(fid, _)| fid.clone())
        .collect();
    for fid in remaining_carries {
        eng.finding_uncarry("GOAL-1", &fid, "drain uncarry", "agent").unwrap();
        carried_findings.remove(&fid);
        check_invariants(&format!("drain carry {fid}"), &retired, &open_bugs, &carried_findings);
    }

    // Final recovery assertions: originally-Active non-retired behaviors are Active; pre-existing remain Defect.
    assert_eq!(eng.store().read_behavior("B-ACT-0").unwrap().status, BehaviorStatus::Active);
    assert_eq!(eng.store().read_behavior("B-ACT-1").unwrap().status, BehaviorStatus::Active);
    assert_eq!(eng.store().read_behavior("B-MIG-0").unwrap().status, BehaviorStatus::Defect);
    assert_eq!(eng.store().read_behavior("B-BARE-0").unwrap().status, BehaviorStatus::Defect);
    assert!(eng.bugs_report(true).unwrap().open_bugs.is_empty());
}

fn write_goal_secondary_outcomes(eng: &RoEngine<'_>, goal_id: &str, secondary: Vec<String>) {
    let detail_path = eng.store().ro_dir().join("goals").join(goal_id).join("detail.json");
    let mut detail: ro_core::types::GoalDetail =
        serde_json::from_str(&std::fs::read_to_string(&detail_path).unwrap()).unwrap();
    detail.secondary_outcomes = secondary;
    std::fs::write(&detail_path, serde_json::to_string_pretty(&detail).unwrap()).unwrap();
}

#[test]
fn outcome_retire_refuses_non_terminal_secondary_outcome_dependents() {
    // verifies: B-357ca283 (FIND-0007: outcome_retire honors detail.secondary_outcomes)
    let (_d, home, eng) = setup(&["GOAL-M1", "GOAL-M2"]);
    eng.outcome_add("O-2", "Secondary confirmed outcome", Some("AREA-1".to_string()), vec![])
        .unwrap();
    eng.outcome_confirm("O-2", "lead", home.path(), human()).unwrap();

    // GOAL-M1 has primary O-1 and secondary O-2 (as in a migrated multi-outcome goal).
    write_goal_secondary_outcomes(&eng, "GOAL-M1", vec!["O-2".to_string()]);
    // GOAL-M2 has primary O-1 and secondary O-PROPOSED.
    write_goal_secondary_outcomes(&eng, "GOAL-M2", vec!["O-PROPOSED".to_string()]);

    // Every non-terminal goal status referencing O-2 in secondary_outcomes must block retirement.
    for status in [
        GoalStatus::Active,
        GoalStatus::Paused,
        GoalStatus::Blocked,
        GoalStatus::AwaitingHuman,
        GoalStatus::Satisfied,
    ] {
        let mut g = eng.store().read_goal("GOAL-M1").unwrap();
        g.status = status;
        eng.store().write_goal(&g).unwrap();
        let err = eng
            .outcome_retire("O-2", "retire while secondary dependent", "lead", home.path(), Some(human()))
            .expect_err("must refuse retiring outcome listed in non-terminal secondary_outcomes");
        assert_eq!(err.code_str(), "invalid_state_transition", "status={status:?}");
        assert!(
            err.to_string().contains("GOAL-M1"),
            "error should name dependent goal GOAL-M1 for status={status:?}: {err}"
        );
        // Outcome must remain Confirmed (unmutated).
        let o2 = eng.outcome_list().unwrap().into_iter().find(|o| o.id == "O-2").unwrap();
        assert_eq!(o2.status, LifecycleStatus::Confirmed);
    }

    // Proposed outcomes referenced in secondary_outcomes are also protected while dependent is non-terminal.
    let err_prop = eng
        .outcome_retire("O-PROPOSED", "retire proposed secondary", "lead", home.path(), None)
        .expect_err("must refuse retiring proposed outcome listed in secondary_outcomes");
    assert_eq!(err_prop.code_str(), "invalid_state_transition");
    assert!(err_prop.to_string().contains("GOAL-M2"));

    // Duplicate listing (primary + secondary on same goal, plus another goal on secondary) must be deduplicated & sorted.
    eng.goal_create(goal_input("GOAL-P2", "O-2")).unwrap();
    write_goal_secondary_outcomes(&eng, "GOAL-P2", vec!["O-2".to_string(), "O-2".to_string()]);
    let err_both = eng
        .outcome_retire("O-2", "retire with primary + secondary", "lead", home.path(), Some(human()))
        .expect_err("must refuse with both GOAL-M1 and GOAL-P2");
    assert_eq!(err_both.code_str(), "invalid_state_transition");
    assert!(
        err_both.to_string().ends_with("GOAL-M1, GOAL-P2"),
        "expected deduplicated sorted dependents, got: {err_both}"
    );

    // Transitioning all dependent goals to terminal (Accepted / Cancelled) unblocks retirement.
    for (gid, term) in [("GOAL-M1", GoalStatus::Accepted), ("GOAL-P2", GoalStatus::Cancelled)] {
        let mut g = eng.store().read_goal(gid).unwrap();
        g.status = term;
        eng.store().write_goal(&g).unwrap();
    }
    let (retired_o2, receipt) = eng
        .outcome_retire("O-2", "all dependents terminal", "lead", home.path(), Some(human()))
        .unwrap();
    assert_eq!(retired_o2.status, LifecycleStatus::Retired);
    assert!(receipt.is_some());

    // Fail-closed: corrupt/missing detail.json on a non-terminal goal must refuse retirement rather than succeed.
    eng.outcome_add("O-3", "Third confirmed outcome", Some("AREA-1".to_string()), vec![])
        .unwrap();
    eng.outcome_confirm("O-3", "lead", home.path(), human()).unwrap();
    let corrupt_path = eng.store().ro_dir().join("goals").join("GOAL-M2").join("detail.json");
    std::fs::write(&corrupt_path, "{not valid json").unwrap();
    let err_corrupt = eng
        .outcome_retire("O-3", "should fail closed", "lead", home.path(), Some(human()))
        .expect_err("corrupt detail.json on non-terminal goal must fail closed");
    assert_eq!(err_corrupt.code_str(), "schema_violation");
    let o3 = eng.outcome_list().unwrap().into_iter().find(|o| o.id == "O-3").unwrap();
    assert_eq!(o3.status, LifecycleStatus::Confirmed);
}

#[test]
fn seeded_outcome_retire_secondary_outcomes_dependency_property() {
    // verifies: B-357ca283 (FIND-0007 deterministic property test across primary/secondary outcomes & goal statuses)
    let (_d, home, eng) = setup(&[]);
    let mut rng = StdRng::seed_from_u64(0xF1D7_0007);

    let outcome_ids = ["O-1", "O-2", "O-3", "O-4", "O-PROPOSED"];
    for oid in ["O-2", "O-3", "O-4"] {
        eng.outcome_add(oid, &format!("Outcome {oid}"), Some("AREA-1".to_string()), vec![])
            .unwrap();
        eng.outcome_confirm(oid, "lead", home.path(), human()).unwrap();
    }

    let all_statuses = [
        GoalStatus::Active,
        GoalStatus::Paused,
        GoalStatus::Blocked,
        GoalStatus::AwaitingHuman,
        GoalStatus::Satisfied,
        GoalStatus::Accepted,
        GoalStatus::Cancelled,
    ];

    // Create 6 goals with randomized primary (confirmed) and secondary (confirmed or proposed) outcomes.
    let goal_ids = ["GOAL-A", "GOAL-B", "GOAL-C", "GOAL-D", "GOAL-E", "GOAL-F"];
    let confirmed_ids = ["O-1", "O-2", "O-3", "O-4"];
    let mut model_primary: std::collections::BTreeMap<&str, &str> = std::collections::BTreeMap::new();
    let mut model_secondary: std::collections::BTreeMap<&str, Vec<&str>> =
        std::collections::BTreeMap::new();
    let mut model_status: std::collections::BTreeMap<&str, GoalStatus> =
        std::collections::BTreeMap::new();

    for &gid in &goal_ids {
        let primary = confirmed_ids[rng.gen_range(0..confirmed_ids.len())];
        eng.goal_create(goal_input(gid, primary)).unwrap();
        let mut secs = Vec::new();
        for &oid in &outcome_ids {
            if oid != primary && rng.gen_bool(0.35) {
                secs.push(oid);
            }
        }
        write_goal_secondary_outcomes(
            &eng,
            gid,
            secs.iter().map(|s| (*s).to_string()).collect(),
        );
        model_primary.insert(gid, primary);
        model_secondary.insert(gid, secs);
        model_status.insert(gid, GoalStatus::Active);
    }

    let mut retired: BTreeSet<&str> = BTreeSet::new();
    let mut saw_secondary_only_refusal = false;
    let mut saw_unblocked_retire = false;

    for step in 0..80usize {
        // Randomly transition one goal's status (biasing toward terminal in the second half to exercise unblocking).
        let gid = goal_ids[rng.gen_range(0..goal_ids.len())];
        let next_status = if step >= 45 && rng.gen_bool(0.7) {
            if rng.gen_bool(0.5) {
                GoalStatus::Accepted
            } else {
                GoalStatus::Cancelled
            }
        } else {
            all_statuses[rng.gen_range(0..all_statuses.len())]
        };
        let mut g = eng.store().read_goal(gid).unwrap();
        g.status = next_status;
        eng.store().write_goal(&g).unwrap();
        model_status.insert(gid, next_status);

        // Probe outcome_retire on a random live outcome and verify exact equivalence with the reference model.
        let live: Vec<&str> = outcome_ids
            .iter()
            .copied()
            .filter(|o| !retired.contains(o))
            .collect();
        if live.is_empty() {
            break;
        }
        let oid = live[rng.gen_range(0..live.len())];
        let mut expected_deps: Vec<&str> = Vec::new();
        let mut has_primary_dep = false;
        let mut has_secondary_dep = false;
        for &cg in &goal_ids {
            let st = model_status[cg];
            if matches!(st, GoalStatus::Accepted | GoalStatus::Cancelled) {
                continue;
            }
            let prim = model_primary[cg] == oid;
            let sec = model_secondary[cg].contains(&oid);
            if prim {
                has_primary_dep = true;
            }
            if sec {
                has_secondary_dep = true;
            }
            if prim || sec {
                expected_deps.push(cg);
            }
        }
        expected_deps.sort();

        let approval = if oid == "O-PROPOSED" { None } else { Some(human()) };
        let res = eng.outcome_retire(oid, "property probe", "lead", home.path(), approval);

        if expected_deps.is_empty() {
            let (rec, _) = res.unwrap_or_else(|e| {
                panic!("step {step}: expected {oid} retirement to succeed with zero non-terminal dependents, got {e}")
            });
            assert_eq!(rec.status, LifecycleStatus::Retired);
            retired.insert(oid);
            saw_unblocked_retire = true;
        } else {
            let err = res.expect_err(&format!(
                "step {step}: expected {oid} retirement to refuse with dependents {expected_deps:?}"
            ));
            assert_eq!(err.code_str(), "invalid_state_transition");
            let msg = err.to_string();
            assert!(
                msg.ends_with(&expected_deps.join(", ")),
                "step {step}: expected dependents {:?} in error, got: {msg}",
                expected_deps
            );
            if !has_primary_dep && has_secondary_dep {
                saw_secondary_only_refusal = true;
            }
            // Outcome must stay unretired.
            let stored = eng
                .outcome_list()
                .unwrap()
                .into_iter()
                .find(|o| o.id == oid)
                .unwrap();
            assert_ne!(stored.status, LifecycleStatus::Retired);
        }
    }

    assert!(
        saw_secondary_only_refusal,
        "property run must exercise secondary-outcomes-only retirement refusal"
    );
    assert!(
        saw_unblocked_retire,
        "property run must exercise unblocked retirement once dependents become terminal"
    );
}

struct HookTtyReader<F: Fn() + Send + Sync>(F);

impl<F: Fn() + Send + Sync> InteractiveConfirmationReader for HookTtyReader<F> {
    fn confirm(
        &self,
        req: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
        (self.0)();
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: req.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}

fn open_eng_with_tty<'a>(
    repo_root: &std::path::Path,
    tty: &'a dyn InteractiveConfirmationReader,
) -> RoEngine<'a> {
    RoEngine::open(repo_root, &CLOCK).unwrap().with_tty_reader(tty)
}

fn assert_all_outcomes_have_live_areas(eng: &RoEngine<'_>, context: &str) {
    let areas: std::collections::BTreeMap<String, LifecycleStatus> = eng
        .area_list()
        .unwrap()
        .into_iter()
        .map(|a| (a.id, a.status))
        .collect();
    for o in eng.outcome_list().unwrap() {
        if let Some(aid) = o.area_id.as_deref() {
            let status = areas.get(aid).unwrap_or_else(|| {
                panic!("{context}: outcome {} references dangling missing area {aid:?}", o.id)
            });
            assert!(
                !matches!(status, LifecycleStatus::Retired | LifecycleStatus::Rejected),
                "{context}: outcome {} references non-live ({status:?}) area {aid:?}",
                o.id
            );
        }
    }
}

#[test]
fn outcome_retire_and_amend_revalidate_state_and_area_post_lock() {
    // verifies: B-01c55bde, B-357ca283 (FIND-0008: post-lock re-validation in outcome_retire & outcome_amend)
    use ro_store::lock::OsLockHandle;
    use std::sync::{Arc, Barrier};
    use std::time::Duration;

    let (dir, home, eng) = setup(&[]);
    eng.area_add("AREA-2", "Area Two", "second area").unwrap();
    eng.area_confirm("AREA-2", "lead", home.path(), human()).unwrap();
    eng.area_add("AREA-3", "Area Three", "third area").unwrap();
    eng.area_confirm("AREA-3", "lead", home.path(), human()).unwrap();

    // (1) outcome_retire: concurrent Proposed -> Confirmed race must NOT bypass CON-01 proof.
    let mut hit_post_lock_retire_race = false;
    for attempt in 0..5usize {
        let oid = format!("O-RACE-RET-{attempt}");
        eng.outcome_add(&oid, "Proposed outcome for race", Some("AREA-1".to_string()), vec![])
            .unwrap();
        let create_lock = OsLockHandle::acquire_exclusive(
            eng.store().ro_dir().join(".goals-create.lock"),
            Duration::from_secs(5),
        )
        .unwrap();
        let barrier = Arc::new(Barrier::new(2));
        let b2 = Arc::clone(&barrier);
        let repo_root = dir.path().to_path_buf();
        let home_path = home.path().to_path_buf();
        let oid_worker = oid.clone();
        let handle = std::thread::spawn(move || {
            let worker_eng = open_eng_with_tty(&repo_root, &TTY);
            b2.wait();
            worker_eng.outcome_retire(&oid_worker, "no-proof retire", "lead", &home_path, None)
        });
        barrier.wait();
        std::thread::sleep(Duration::from_millis(25 * (attempt as u64 + 1)));
        // outcome_confirm acquires .store.lock only, so it runs cleanly while .goals-create.lock is held.
        eng.outcome_confirm(&oid, "lead", home.path(), human()).unwrap();
        drop(create_lock);

        let res = handle.join().expect("worker thread must not panic");
        let err = res.expect_err("outcome_retire without CON-01 proof must refuse after concurrent confirm");
        // Outcome must remain Confirmed on disk.
        let stored = eng.outcome_list().unwrap().into_iter().find(|o| o.id == oid).unwrap();
        assert_eq!(stored.status, LifecycleStatus::Confirmed);
        if err.code_str() == "invalid_state_transition" {
            hit_post_lock_retire_race = true;
            break;
        }
        assert_eq!(
            err.code_str(),
            "out_of_band_required",
            "unexpected error code during race window attempt {attempt}: {err}"
        );
    }
    assert!(
        hit_post_lock_retire_race,
        "must deterministically hit post-lock rec.status != pre.status check in outcome_retire"
    );

    // (2) outcome_retire on Confirmed outcome: concurrent status change during verify_human_action
    // (Confirmed -> Proposed) must refuse post-lock rather than retiring with stale status.
    eng.outcome_add("O-CONF-RACE", "Confirmed outcome", Some("AREA-1".to_string()), vec![])
        .unwrap();
    eng.outcome_confirm("O-CONF-RACE", "lead", home.path(), human()).unwrap();
    let outcome_path = eng.store().ro_dir().join("outcomes/O-CONF-RACE.json");
    let tty_demote = HookTtyReader(|| {
        let mut rec: ro_core::types::OutcomeRecord =
            serde_json::from_str(&std::fs::read_to_string(&outcome_path).unwrap()).unwrap();
        rec.status = LifecycleStatus::Proposed;
        std::fs::write(&outcome_path, serde_json::to_string_pretty(&rec).unwrap()).unwrap();
    });
    let eng_demote = open_eng_with_tty(dir.path(), &tty_demote);
    let err_demote = eng_demote
        .outcome_retire("O-CONF-RACE", "retire during status drift", "lead", home.path(), Some(human()))
        .expect_err("outcome_retire must refuse when rec.status != pre.status post-lock");
    assert_eq!(err_demote.code_str(), "invalid_state_transition");
    let stored_conf = eng
        .outcome_list()
        .unwrap()
        .into_iter()
        .find(|o| o.id == "O-CONF-RACE")
        .unwrap();
    assert_eq!(stored_conf.status, LifecycleStatus::Proposed);

    // (3a) outcome_amend on Confirmed outcome: concurrent area_rename during verify_human_action
    // must be caught post-lock with not_found (no dangling area_id persisted).
    let repo_for_rename = dir.path().to_path_buf();
    let tty_rename = HookTtyReader(move || {
        let other = open_eng_with_tty(&repo_for_rename, &TTY);
        other.area_rename("AREA-2", "AREA-2-NEW").unwrap();
    });
    let eng_rename = open_eng_with_tty(dir.path(), &tty_rename);
    let err_rename = eng_rename
        .outcome_amend("O-1", None, Some("AREA-2"), None, "lead", home.path(), Some(human()))
        .expect_err("outcome_amend must refuse after concurrent area_rename invalidates target area");
    assert_eq!(err_rename.code_str(), "not_found");
    let o1_after_rename = eng.outcome_list().unwrap().into_iter().find(|o| o.id == "O-1").unwrap();
    assert_eq!(o1_after_rename.area_id.as_deref(), Some("AREA-1"));
    assert_eq!(o1_after_rename.version, None);
    assert_all_outcomes_have_live_areas(&eng, "after outcome_amend vs area_rename");

    // (3b) outcome_amend on Confirmed outcome: concurrent area_merge during verify_human_action
    // must be caught post-lock with invalid_state_transition (no retired area_id persisted).
    let repo_for_merge = dir.path().to_path_buf();
    let tty_merge = HookTtyReader(move || {
        let other = open_eng_with_tty(&repo_for_merge, &TTY);
        other.area_merge("AREA-3", "AREA-1").unwrap();
    });
    let eng_merge = open_eng_with_tty(dir.path(), &tty_merge);
    let err_merge = eng_merge
        .outcome_amend("O-1", None, Some("AREA-3"), None, "lead", home.path(), Some(human()))
        .expect_err("outcome_amend must refuse after concurrent area_merge retires target area");
    assert_eq!(err_merge.code_str(), "invalid_state_transition");
    let o1_after_merge = eng.outcome_list().unwrap().into_iter().find(|o| o.id == "O-1").unwrap();
    assert_eq!(o1_after_merge.area_id.as_deref(), Some("AREA-1"));
    assert_eq!(o1_after_merge.version, None);
    assert_all_outcomes_have_live_areas(&eng, "after outcome_amend vs area_merge");

    // (3c) outcome_amend on Confirmed outcome (statement-only, area_id=None) while area_rename
    // repoints O-1's area during verify_human_action preserves the repointed area_id.
    let repo_for_stmt = dir.path().to_path_buf();
    let tty_stmt_rename = HookTtyReader(move || {
        let other = open_eng_with_tty(&repo_for_stmt, &TTY);
        other.area_rename("AREA-1", "AREA-1-MOVED").unwrap();
    });
    let eng_stmt = open_eng_with_tty(dir.path(), &tty_stmt_rename);
    let (amended, _) = eng_stmt
        .outcome_amend("O-1", Some("Updated statement"), None, None, "lead", home.path(), Some(human()))
        .unwrap();
    assert_eq!(amended.area_id.as_deref(), Some("AREA-1-MOVED"));
    assert_eq!(amended.statement, "Updated statement");
    assert_all_outcomes_have_live_areas(&eng, "after statement-only outcome_amend vs area_rename");

    // (4) outcome_amend on Proposed outcome (no verify_human_action): concurrent area retirement
    // before .store.lock must be caught post-lock.
    let mut hit_post_lock_proposed_amend = false;
    for attempt in 0..5usize {
        let aid = format!("AREA-PROP-{attempt}");
        eng.area_add(&aid, "Prop Area", "desc").unwrap();
        eng.area_confirm(&aid, "lead", home.path(), human()).unwrap();
        let ready_barrier = Arc::new(Barrier::new(2));
        let go_barrier = Arc::new(Barrier::new(2));
        let ready_w = Arc::clone(&ready_barrier);
        let go_w = Arc::clone(&go_barrier);
        let repo_root = dir.path().to_path_buf();
        let home_path = home.path().to_path_buf();
        let aid_worker = aid.clone();
        let handle = std::thread::spawn(move || {
            let worker_eng = open_eng_with_tty(&repo_root, &TTY);
            ready_w.wait();
            go_w.wait();
            worker_eng.outcome_amend("O-PROPOSED", None, Some(&aid_worker), None, "lead", &home_path, None)
        });
        ready_barrier.wait();
        let store_lock = eng.store().lock_exclusive(Duration::from_secs(5)).unwrap();
        go_barrier.wait();
        std::thread::sleep(Duration::from_millis(25 * (attempt as u64 + 1)));
        // Retire the area while holding .store.lock (equivalent to area_merge).
        let area_path = eng.store().ro_dir().join("areas").join(format!("{aid}.json"));
        let mut area_rec: ro_core::types::AreaRecord =
            serde_json::from_str(&std::fs::read_to_string(&area_path).unwrap()).unwrap();
        area_rec.status = LifecycleStatus::Retired;
        ro_store::atomic::atomic_write_json(&area_path, &area_rec).unwrap();
        drop(store_lock);

        let res = handle.join().expect("worker thread must not panic");
        let err = res.expect_err("proposed outcome_amend must refuse retired area post-lock");
        assert_eq!(err.code_str(), "invalid_state_transition");
        assert_all_outcomes_have_live_areas(&eng, "after proposed outcome_amend race");
        let op = eng.outcome_list().unwrap().into_iter().find(|o| o.id == "O-PROPOSED").unwrap();
        assert_ne!(op.area_id.as_deref(), Some(aid.as_str()));
        hit_post_lock_proposed_amend = true;
        break;
    }
    assert!(hit_post_lock_proposed_amend);
}

#[test]
fn seeded_outcome_post_lock_revalidation_property() {
    // verifies: B-01c55bde, B-357ca283 (FIND-0008 deterministic seeded property test)
    use ro_store::lock::OsLockHandle;
    use std::sync::{Arc, Barrier};
    use std::time::Duration;

    let (dir, home, eng) = setup(&[]);
    let mut rng = StdRng::seed_from_u64(0xF1D8_0008);

    let mut saw_retire_confirm_race = 0usize;
    let mut saw_retire_drift_race = 0usize;
    let mut saw_amend_rename_race = 0usize;
    let mut saw_amend_merge_race = 0usize;
    let mut saw_amend_valid = 0usize;

    for step in 0..36usize {
        match rng.gen_range(0..5) {
            0 => {
                // Race Proposed outcome_retire(None) vs concurrent outcome_confirm.
                let oid = format!("O-P-RET-{step}");
                eng.outcome_add(&oid, format!("Proposed {step}"), Some("AREA-1".to_string()), vec![])
                    .unwrap();
                let create_lock = OsLockHandle::acquire_exclusive(
                    eng.store().ro_dir().join(".goals-create.lock"),
                    Duration::from_secs(5),
                )
                .unwrap();
                let barrier = Arc::new(Barrier::new(2));
                let b2 = Arc::clone(&barrier);
                let repo_root = dir.path().to_path_buf();
                let home_path = home.path().to_path_buf();
                let oid_w = oid.clone();
                let handle = std::thread::spawn(move || {
                    let w = open_eng_with_tty(&repo_root, &TTY);
                    b2.wait();
                    w.outcome_retire(&oid_w, "prop retire", "lead", &home_path, None)
                });
                barrier.wait();
                std::thread::sleep(Duration::from_millis(15));
                eng.outcome_confirm(&oid, "lead", home.path(), human()).unwrap();
                drop(create_lock);
                let res = handle.join().unwrap();
                let err = res.expect_err("confirmed outcome must never retire without CON-01 proof");
                assert!(
                    matches!(err.code_str(), "invalid_state_transition" | "out_of_band_required"),
                    "step {step}: unexpected error {err}"
                );
                let stored = eng.outcome_list().unwrap().into_iter().find(|o| o.id == oid).unwrap();
                assert_eq!(stored.status, LifecycleStatus::Confirmed);
                if err.code_str() == "invalid_state_transition" {
                    saw_retire_confirm_race += 1;
                }
            }
            1 => {
                // Race Confirmed outcome_retire vs concurrent status drift inside verify_human_action.
                let oid = format!("O-C-RET-{step}");
                eng.outcome_add(&oid, format!("Confirmed {step}"), Some("AREA-1".to_string()), vec![])
                    .unwrap();
                eng.outcome_confirm(&oid, "lead", home.path(), human()).unwrap();
                let target_status = if rng.gen_bool(0.5) {
                    LifecycleStatus::Proposed
                } else {
                    LifecycleStatus::Retired
                };
                let opath = eng.store().ro_dir().join("outcomes").join(format!("{oid}.json"));
                let tty = HookTtyReader(|| {
                    let mut rec: ro_core::types::OutcomeRecord =
                        serde_json::from_str(&std::fs::read_to_string(&opath).unwrap()).unwrap();
                    rec.status = target_status;
                    std::fs::write(&opath, serde_json::to_string_pretty(&rec).unwrap()).unwrap();
                });
                let eng_h = open_eng_with_tty(dir.path(), &tty);
                let err = eng_h
                    .outcome_retire(&oid, "drift retire", "lead", home.path(), Some(human()))
                    .expect_err("status drift during outcome_retire must refuse post-lock");
                assert_eq!(err.code_str(), "invalid_state_transition");
                let stored = eng.outcome_list().unwrap().into_iter().find(|o| o.id == oid).unwrap();
                assert_eq!(stored.status, target_status);
                saw_retire_drift_race += 1;
            }
            2 => {
                // Race Confirmed outcome_amend(--area) vs concurrent area_rename inside verify_human_action.
                let oid = format!("O-A-REN-{step}");
                let a_old = format!("AREA-REN-{step}");
                let a_new = format!("AREA-REN-{step}-NEW");
                eng.area_add(&a_old, format!("Area {step}"), "desc").unwrap();
                eng.area_confirm(&a_old, "lead", home.path(), human()).unwrap();
                eng.outcome_add(&oid, format!("Outcome {step}"), Some("AREA-1".to_string()), vec![])
                    .unwrap();
                eng.outcome_confirm(&oid, "lead", home.path(), human()).unwrap();
                let repo = dir.path().to_path_buf();
                let a_old_c = a_old.clone();
                let a_new_c = a_new.clone();
                let tty = HookTtyReader(move || {
                    open_eng_with_tty(&repo, &TTY)
                        .area_rename(&a_old_c, &a_new_c)
                        .unwrap();
                });
                let eng_h = open_eng_with_tty(dir.path(), &tty);
                let err = eng_h
                    .outcome_amend(&oid, None, Some(&a_old), None, "lead", home.path(), Some(human()))
                    .expect_err("renamed area must be refused post-lock");
                assert_eq!(err.code_str(), "not_found");
                let stored = eng.outcome_list().unwrap().into_iter().find(|o| o.id == oid).unwrap();
                assert_eq!(stored.area_id.as_deref(), Some("AREA-1"));
                assert_eq!(stored.version, None);
                saw_amend_rename_race += 1;
            }
            3 => {
                // Race Confirmed outcome_amend(--area) vs concurrent area_merge inside verify_human_action.
                let oid = format!("O-A-MRG-{step}");
                let a_src = format!("AREA-MRG-{step}");
                eng.area_add(&a_src, format!("Merge Area {step}"), "desc").unwrap();
                eng.area_confirm(&a_src, "lead", home.path(), human()).unwrap();
                eng.outcome_add(&oid, format!("Outcome {step}"), Some("AREA-1".to_string()), vec![])
                    .unwrap();
                eng.outcome_confirm(&oid, "lead", home.path(), human()).unwrap();
                let repo = dir.path().to_path_buf();
                let a_src_c = a_src.clone();
                let tty = HookTtyReader(move || {
                    open_eng_with_tty(&repo, &TTY)
                        .area_merge(&a_src_c, "AREA-1")
                        .unwrap();
                });
                let eng_h = open_eng_with_tty(dir.path(), &tty);
                let err = eng_h
                    .outcome_amend(&oid, None, Some(&a_src), None, "lead", home.path(), Some(human()))
                    .expect_err("merged/retired area must be refused post-lock");
                assert_eq!(err.code_str(), "invalid_state_transition");
                let stored = eng.outcome_list().unwrap().into_iter().find(|o| o.id == oid).unwrap();
                assert_eq!(stored.area_id.as_deref(), Some("AREA-1"));
                assert_eq!(stored.version, None);
                saw_amend_merge_race += 1;
            }
            _ => {
                // Control case: uncontested Confirmed outcome_amend to a live area succeeds and bumps version.
                let oid = format!("O-A-OK-{step}");
                let aid = format!("AREA-OK-{step}");
                eng.area_add(&aid, format!("Live Area {step}"), "desc").unwrap();
                eng.area_confirm(&aid, "lead", home.path(), human()).unwrap();
                eng.outcome_add(&oid, format!("Outcome {step}"), Some("AREA-1".to_string()), vec![])
                    .unwrap();
                eng.outcome_confirm(&oid, "lead", home.path(), human()).unwrap();
                let (rec, receipt) = eng
                    .outcome_amend(&oid, Some("Amended"), Some(&aid), None, "lead", home.path(), Some(human()))
                    .unwrap();
                assert_eq!(rec.area_id.as_deref(), Some(aid.as_str()));
                assert_eq!(rec.version, Some(2));
                assert!(receipt.is_some());
                saw_amend_valid += 1;
            }
        }
        assert_all_outcomes_have_live_areas(&eng, &format!("property step {step}"));
    }

    assert!(saw_retire_confirm_race > 0, "must hit post-lock Proposed->Confirmed race");
    assert!(saw_retire_drift_race > 0, "must hit post-lock Confirmed status-drift race");
    assert!(saw_amend_rename_race > 0, "must hit post-lock area_rename race");
    assert!(saw_amend_merge_race > 0, "must hit post-lock area_merge race");
    assert!(saw_amend_valid > 0, "must exercise uncontested valid outcome_amend");
}
