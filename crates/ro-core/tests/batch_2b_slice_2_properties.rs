// verifies: B-29645faa, B-7e012129, B-74ab0d91, B-945b55cd, B-65bcbba4, B-f8c74d39
//! Batch 2B Slice 2 engine tests: referential and closed-goal write guards, `Effort to fix`
//! estimates, dual-route single-use retirement and waivers, standalone defect reports, area and
//! outcome maintenance, and justified work completion.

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
    build_effort_to_fix, BugStatus, EffortLevel, FindingSeverity, FindingStatus, LifecycleStatus,
    RepoCapabilities, WorkItemStatus,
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

    // Reject: Proposed only, non-empty reason, behaviors referencing it are unlinked.
    assert_eq!(
        code(eng.outcome_reject("O-1", "no", "lead", home.path(), human())),
        "invalid_state_transition"
    );
    assert_eq!(
        code(eng.outcome_reject("O-PROPOSED", "  ", "lead", home.path(), human())),
        "invalid_argument"
    );
    eng.behavior_add("B-P", "O-1", "multi", vec!["src/m.rs".to_string()]).unwrap();
    let (rej, _) = eng.outcome_reject("O-PROPOSED", "not wanted", "lead", home.path(), human()).unwrap();
    assert_eq!(rej.status, LifecycleStatus::Rejected);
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
