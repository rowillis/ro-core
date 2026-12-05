//! Deterministic unit and seeded property tests for Batch 2B Slice 3 (`O-560e9004`):
//! durable open-remainder ideas, three-level paired markdown/JSON plan lifecycle,
//! `planApprovalDigest`-exact `v1` staleness gating, all-or-nothing `--all` emission,
//! per-slice `Constraint:` mapping, `goal cancel` slice reopening, and `ro next` Rows 20–22.

// verifies: B-0c6a57cf, B-6da78d5f
use std::fs;
use std::path::Path;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::tty::InteractiveConfirmationReader;
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::Clock;
use ro_core::engine::{
    IdeaEvaluateInput, IdeaRefineInput, IdeaToGoalInput, PlanCreateInput, RoEngine,
};
use ro_core::types::{
    EvaluationAssessment, IdeaStatus, PlanDisposition, PlanSliceAction, PlanSliceState, PlanStatus,
    RepoCapabilities,
};
use ro_store::plan_md::{parse_plan_markdown, plan_approval_digest_v1};
use ro_store::store::GoalStatus;
use suite_contracts::approval::ApprovalProof;
use tempfile::TempDir;

struct FixedClock(u64);
impl Clock for FixedClock {
    fn now_unix_secs(&self) -> u64 {
        self.0
    }
}

struct AlwaysApproveTty;
impl InteractiveConfirmationReader for AlwaysApproveTty {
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

fn human() -> ApprovalSubmission {
    ApprovalSubmission::InteractiveTty {
        approver_id: "rodney".to_string(),
    }
}

fn init_repo(clock: &'static FixedClock, tty: &'static AlwaysApproveTty) -> (TempDir, TempDir, RoEngine<'static>) {
    let dir = TempDir::new().expect("ws tempdir");
    let home = TempDir::new().expect("home tempdir");
    let eng = RoEngine::init(
        dir.path(),
        "slice3-test",
        Some("REPO-S3".to_string()),
        RepoCapabilities::default(),
        clock,
    )
    .expect("init")
    .with_tty_reader(tty);
    (dir, home, eng)
}

fn setup_confirmed_outcome(eng: &RoEngine<'_>, home: &Path, area_id: &str, outcome_id: &str, stmt: &str) {
    let _ = eng.area_add(area_id, "Delivery", "desc");
    let _ = eng.area_confirm(area_id, "agent", home, human());
    eng.outcome_add(outcome_id, stmt, Some(area_id.to_string()), vec![])
        .expect("outcome_add");
    eng.outcome_confirm(outcome_id, "agent", home, human())
        .expect("outcome_confirm");
}

fn write_plan_md(ws: &Path, plan_id: &str, content: &str) {
    let p = ws.join(".ro").join("plans").join(format!("{plan_id}.md"));
    fs::write(p, content).expect("write plan md");
}

fn read_plan_md(ws: &Path, plan_id: &str) -> String {
    let p = ws.join(".ro").join("plans").join(format!("{plan_id}.md"));
    fs::read_to_string(p).expect("read plan md")
}

static CLOCK: FixedClock = FixedClock(1_796_480_000);
static TTY: AlwaysApproveTty = AlwaysApproveTty;

#[test]
fn closed_parsers_refuse_unrecognized_inputs_rule_17() {
    assert_eq!(EvaluationAssessment::parse("supported").unwrap(), EvaluationAssessment::Supported);
    assert_eq!(EvaluationAssessment::parse("uncertain").unwrap(), EvaluationAssessment::Uncertain);
    assert_eq!(
        EvaluationAssessment::parse("contradicted").unwrap(),
        EvaluationAssessment::Contradicted
    );
    for bad in ["", "yes", "maybe", "SUPPORTED", "unknown"] {
        assert_eq!(
            EvaluationAssessment::parse(bad).unwrap_err().code_str(),
            "invalid_argument",
            "must refuse {bad:?}"
        );
    }
    assert_eq!(PlanSliceAction::parse("defer").unwrap(), PlanSliceAction::Defer);
    assert_eq!(PlanSliceAction::parse("drop").unwrap(), PlanSliceAction::Drop);
    assert_eq!(PlanSliceAction::parse("undrop").unwrap(), PlanSliceAction::Undrop);
    for bad in ["", "emit", "close", "DEFER", "cancel"] {
        assert_eq!(
            PlanSliceAction::parse(bad).unwrap_err().code_str(),
            "invalid_argument",
            "must refuse {bad:?}"
        );
    }
}

#[test]
fn idea_lifecycle_refine_evaluate_rename_park_reopen_discard_to_plan_to_goal() {
    let (_ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-CONF", "Confirmed outcome");
    eng.outcome_add("O-PROP", "Proposed outcome", Some("AREA-1".to_string()), vec![])
        .unwrap();
    eng.behavior_add("B-DEF1", "O-CONF", "Behavior with defect", vec!["src/**".to_string()])
        .unwrap();
    let bug = eng
        .bug_report(
            "Crash on empty input",
            "Parser panics on empty input",
            Some("B-DEF1"),
            None,
            Some("blocking"),
            None,
            "agent",
        )
        .unwrap();

    // Capture & refine
    let idea = eng
        .idea_capture("IDEA-2026-12-alpha", "Alpha Idea", "Initial need", vec!["core".to_string()])
        .unwrap();
    assert_eq!(idea.revision, 1);

    let refined = eng
        .idea_refine(
            "IDEA-2026-12-alpha",
            IdeaRefineInput {
                need: Some("Sharper need".to_string()),
                assumptions: vec!["Offline first|supported".to_string()],
                questions: vec!["Which hash?".to_string()],
                constraints: vec!["Zero external crates".to_string(), "Keep NFD byte-identical".to_string()],
                options: vec!["In-tree NFC|Self-contained table".to_string()],
                outcomes: vec!["Durable plans".to_string()],
                outcome_ids: vec!["O-CONF".to_string()],
                ..IdeaRefineInput::default()
            },
        )
        .unwrap();
    assert_eq!(refined.revision, 2);
    assert_eq!(refined.assumptions.len(), 1);
    assert_eq!(refined.open_questions.len(), 1);
    assert_eq!(refined.constraints.len(), 2);
    assert_eq!(refined.solution_options.len(), 1);

    // Answer question
    let answered = eng
        .idea_refine(
            "IDEA-2026-12-alpha",
            IdeaRefineInput {
                answers: vec!["Q-0001|SHA-256 over canonical JSON".to_string()],
                ..IdeaRefineInput::default()
            },
        )
        .unwrap();
    assert_eq!(answered.open_questions[0].answer.as_deref(), Some("SHA-256 over canonical JSON"));

    // Evaluate invalid inputs refused
    assert_eq!(
        eng.idea_evaluate(
            "IDEA-2026-12-alpha",
            IdeaEvaluateInput {
                focus: " ".to_string(),
                dimensions: vec!["fit|supported|good".to_string()],
                recommendation: "continue".to_string(),
                summary: "ok".to_string(),
                questions: vec![],
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.idea_evaluate(
            "IDEA-2026-12-alpha",
            IdeaEvaluateInput {
                focus: "Risk".to_string(),
                dimensions: vec!["fit|bogus|good".to_string()],
                recommendation: "continue".to_string(),
                summary: "ok".to_string(),
                questions: vec![],
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_argument"
    );

    // Valid evaluation appends EVAL-0001 and bumps revision
    let (after_e1, e1) = eng
        .idea_evaluate(
            "IDEA-2026-12-alpha",
            IdeaEvaluateInput {
                focus: "Feasibility".to_string(),
                dimensions: vec![
                    "offline|supported|Zero network needed".to_string(),
                    "complexity|uncertain|NFC table size".to_string(),
                ],
                recommendation: "continue".to_string(),
                summary: "Proceed to plan".to_string(),
                questions: vec!["Does Windows handle CRLF?".to_string()],
            },
        )
        .unwrap();
    assert_eq!(e1.id, "EVAL-0001");
    assert_eq!(after_e1.revision, 3);
    assert_eq!(after_e1.evaluations.len(), 1);
    assert_eq!(after_e1.open_questions.len(), 2);

    // Second evaluation preserves EVAL-0001 verbatim and allocates EVAL-0002
    let (after_e2, e2) = eng
        .idea_evaluate(
            "IDEA-2026-12-alpha",
            IdeaEvaluateInput {
                focus: "Security".to_string(),
                dimensions: vec!["con01|supported|Proof enforced".to_string()],
                recommendation: "continue".to_string(),
                summary: "Safe".to_string(),
                questions: vec![],
            },
        )
        .unwrap();
    assert_eq!(e2.id, "EVAL-0002");
    assert_eq!(after_e2.evaluations.len(), 2);
    assert_eq!(after_e2.evaluations[0], e1);

    // Refine preserves prior evaluations
    let after_ref = eng
        .idea_refine(
            "IDEA-2026-12-alpha",
            IdeaRefineInput {
                need: Some("Even sharper need".to_string()),
                ..IdeaRefineInput::default()
            },
        )
        .unwrap();
    assert_eq!(after_ref.evaluations.len(), 2);

    // Rename succeeds BEFORE any plan/goal links exist
    let renamed = eng
        .idea_rename("IDEA-2026-12-alpha", "IDEA-2026-12-beta")
        .unwrap();
    assert_eq!(renamed.id, "IDEA-2026-12-beta");
    assert_eq!(renamed.former_ids, vec!["IDEA-2026-12-alpha"]);

    // to-plan peels paired plan, appends to plan_ids, keeps idea Active
    let (idea_after_plan, plan) = eng
        .idea_to_plan("IDEA-2026-12-beta", Some("stream-plan"), None, None)
        .unwrap();
    assert_eq!(idea_after_plan.status, IdeaStatus::Active);
    assert_eq!(idea_after_plan.plan_ids, vec![plan.id.clone()]);
    assert!(plan.markdown_path.is_some());

    // Rename now refused because plan link exists
    assert_eq!(
        eng.idea_rename("IDEA-2026-12-beta", "IDEA-2026-12-gamma")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    // Park transitions Active -> Parked and parks linked unclosed plans
    let parked = eng.idea_park("IDEA-2026-12-beta", Some("waiting on review")).unwrap();
    assert_eq!(parked.status, IdeaStatus::Parked);
    let (plan_parked, _, _) = eng.plan_show(&plan.id).unwrap();
    assert_eq!(plan_parked.disposition, Some(PlanDisposition::Parked));

    // Evaluate and park on Parked idea refused with invalid_state_transition
    assert_eq!(
        eng.idea_park("IDEA-2026-12-beta", None).unwrap_err().code_str(),
        "invalid_state_transition"
    );
    assert_eq!(
        eng.idea_evaluate(
            "IDEA-2026-12-beta",
            IdeaEvaluateInput {
                focus: "Check".to_string(),
                dimensions: vec!["x|supported|y".to_string()],
                recommendation: "continue".to_string(),
                summary: "s".to_string(),
                questions: vec![],
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_state_transition"
    );

    // Reopen transitions Parked -> Active, preserves questions/evals/links, unparks plan
    let reopened = eng.idea_reopen("IDEA-2026-12-beta", Some("resumed")).unwrap();
    assert_eq!(reopened.status, IdeaStatus::Active);
    assert_eq!(reopened.evaluations.len(), 2);
    assert_eq!(reopened.open_questions.len(), 2);
    assert_eq!(reopened.plan_ids, vec![plan.id.clone()]);
    let (plan_unparked, _, _) = eng.plan_show(&plan.id).unwrap();
    assert_eq!(plan_unparked.disposition, None);
    // Reopen on Active refused
    assert_eq!(
        eng.idea_reopen("IDEA-2026-12-beta", None).unwrap_err().code_str(),
        "invalid_state_transition"
    );

    // to-goal refuses missing --from-defect or unconfirmed outcome
    assert_eq!(
        eng.idea_to_goal(
            "IDEA-2026-12-beta",
            IdeaToGoalInput {
                goal_id: None,
                from_defect: "".to_string(),
                outcome_id: "O-CONF".to_string(),
                title: "Bad".to_string(),
                criteria: vec!["c1".to_string()],
                actor: "agent".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_argument"
    );
    assert_eq!(
        eng.idea_to_goal(
            "IDEA-2026-12-beta",
            IdeaToGoalInput {
                goal_id: None,
                from_defect: bug.id.clone(),
                outcome_id: "O-PROP".to_string(),
                title: "Unconfirmed".to_string(),
                criteria: vec!["c1".to_string()],
                actor: "agent".to_string(),
            },
        )
        .unwrap_err()
        .code_str(),
        "invalid_state_transition"
    );

    // Valid defect-rooted to-goal creates Active goal with migrated_from_gdd: false, keeps idea Active
    let (idea_with_goal, goal_view) = eng
        .idea_to_goal(
            "IDEA-2026-12-beta",
            IdeaToGoalInput {
                goal_id: Some("GOAL-DEF-FIX-1".to_string()),
                from_defect: bug.id.clone(),
                outcome_id: "O-CONF".to_string(),
                title: "Fix empty input panic".to_string(),
                criteria: vec!["Parser handles empty input".to_string()],
                actor: "agent".to_string(),
            },
        )
        .unwrap();
    assert_eq!(idea_with_goal.status, IdeaStatus::Active);
    assert_eq!(idea_with_goal.goal_ids, vec!["GOAL-DEF-FIX-1"]);
    assert_eq!(goal_view.goal.status, GoalStatus::Active);
    assert!(!goal_view.detail.migrated_from_gdd);
    assert_eq!(goal_view.detail.from_defect.as_deref(), Some(bug.id.as_str()));

    // Discard refuses while linked goal is in-flight
    assert_eq!(
        eng.idea_discard("IDEA-2026-12-beta", "no longer needed")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );

    // Cancel goal -> discard now succeeds -> reopen transitions Discarded -> Active preserving links!
    eng.goal_cancel("GOAL-DEF-FIX-1", "superseded", "agent", home.path(), human())
        .unwrap();
    let discarded = eng.idea_discard("IDEA-2026-12-beta", "parked permanently").unwrap();
    assert_eq!(discarded.status, IdeaStatus::Discarded);
    let reopened2 = eng.idea_reopen("IDEA-2026-12-beta", Some("actually needed")).unwrap();
    assert_eq!(reopened2.status, IdeaStatus::Active);
    assert_eq!(reopened2.goal_ids, vec!["GOAL-DEF-FIX-1"]);
    assert_eq!(reopened2.evaluations.len(), 2);
}

#[test]
fn plan_lifecycle_digest_staleness_all_or_nothing_constraints_next_and_cancel_reopen() {
    let (ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-S1", "Outcome for slice one");
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-S2", "Outcome for slice two");
    eng.behavior_add("B-KEEP1", "O-S1", "Preserved behavior", vec!["src/**".to_string()])
        .unwrap();
    eng.behavior_add("B-RET1", "O-S1", "Retired behavior", vec!["src/**".to_string()])
        .unwrap();

    // Idea with two constraints
    eng.idea_capture("IDEA-STREAM", "Stream Idea", "Need", vec![])
        .unwrap();
    eng.idea_refine(
        "IDEA-STREAM",
        IdeaRefineInput {
            constraints: vec![
                "Zero external crate additions in Cargo.lock".to_string(),
                "Keep unicode_nfd.rs byte-identical".to_string(),
            ],
            ..IdeaRefineInput::default()
        },
    )
    .unwrap();

    // Peel paired plan
    let (_idea, plan) = eng
        .idea_to_plan("IDEA-STREAM", None, Some("PLAN-STREAM"), Some("Stream Plan"))
        .unwrap();

    // plan specify refuses overlap
    assert_eq!(
        eng.plan_specify(
            &plan.id,
            vec!["B-KEEP1".to_string()],
            vec!["B-KEEP1".to_string()],
        )
        .unwrap_err()
        .code_str(),
        "invalid_argument"
    );

    // Author three-level markdown with 3 slices, per-slice Constraint:, and slice-routed Work rows
    let authored_md = r#"Plan: Stream Plan
===============================================================================

> Status: draft
> Idea: IDEA-STREAM
> Preserves: —
> Retires: —

## Concept

Three-level stream plan with Café NFC text.

## Workflows

Approve -> Ready -> Emit -> Cancel -> Reopen.

## Specifications

### Acceptance criteria

**Slice 1: First Part**
Outcome: O-S1
Constraint: Cargo.lock
1. First slice criterion A.
2. First slice criterion B.

**Slice 2: Second Part**
Outcome: Outcome for slice two (O-S2)
Constraint: unicode_nfd.rs
1. Second slice criterion A.

**Slice 3: Optional Part**
Outcome: O-S2
1. Third slice criterion A.

### Work

- **Implement first part** — implement — `crates/ro-core/src/a.rs` — slice 1
- **Verify first part** — verify — `crates/ro-core/tests/a.rs` — slice 1
- **Implement second part** — implement — `crates/ro-core/src/b.rs` — slice 2
- **Implement third part** — implement — `crates/ro-core/src/c.rs` — slice 3
"#;
    write_plan_md(ws.path(), &plan.id, authored_md);

    // Specify disjoint preserves/retires
    eng.plan_specify(
        &plan.id,
        vec!["B-KEEP1".to_string()],
        vec!["B-RET1".to_string()],
    )
    .unwrap();

    // ro next with zero non-terminal goals -> Row 20 approve_plan + populated plan_slices_pending
    let n20 = eng.next(None).unwrap();
    assert_eq!(n20.action, "approve_plan");
    assert!(n20.human_authorization_required);
    assert_eq!(n20.plan_slices_pending.len(), 3);
    assert_eq!(n20.plan_slices_pending[0]["state"], "unapproved");

    // Unapproved plan ready / emit / to-goal refuse with human_approval_required and zero goals
    assert_eq!(
        eng.plan_ready(&plan.id, 1, "agent", home.path(), human())
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    assert_eq!(
        eng.plan_emit(&plan.id, Some(1), false, "agent")
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // Wrong --reviewed digest refuses with approval_stale
    assert_eq!(
        eng.plan_approve_with_reviewed(
            &plan.id,
            Some("sha256:0000000000000000000000000000000000000000000000000000000000000000"),
            "agent",
            home.path(),
            human(),
        )
        .unwrap_err()
        .code_str(),
        "approval_stale"
    );

    // Approve with exact live v1 digest
    let live_digest = plan_approval_digest_v1(&parse_plan_markdown(&read_plan_md(ws.path(), &plan.id)).unwrap());
    let (approved, _) = eng
        .plan_approve_with_reviewed(&plan.id, Some(&live_digest), "agent", home.path(), human())
        .unwrap();
    assert_eq!(approved.approved_v1_digest.as_deref(), Some(live_digest.as_str()));

    // ro next -> Row 21 ready_plan_slice
    let n21 = eng.next(None).unwrap();
    assert_eq!(n21.action, "ready_plan_slice");
    assert!(n21.human_authorization_required);
    assert_eq!(n21.plan_slices_pending[0]["state"], "unready");

    // Ready slice 1 (markdown unchanged)
    let md_before_ready = read_plan_md(ws.path(), &plan.id);
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human())
        .unwrap();
    assert_eq!(read_plan_md(ws.path(), &plan.id), md_before_ready);

    // ro next -> Row 22 emit_plan_slice (slice 1 ready, slices 2 & 3 unready)
    let n22 = eng.next(None).unwrap();
    assert_eq!(n22.action, "emit_plan_slice");
    assert!(!n22.human_authorization_required);
    assert_eq!(n22.plan_slices_pending[0]["state"], "ready");
    assert_eq!(n22.plan_slices_pending[1]["state"], "unready");

    // Mixed ready/unready `--all` refuses human_approval_required with ZERO goals created!
    assert_eq!(
        eng.plan_emit(&plan.id, None, true, "agent")
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // Drop slice 3; defer then ready slice 2; test unready clears without editing markdown
    eng.plan_slice_action(&plan.id, 3, PlanSliceAction::Drop, Some("not needed"))
        .unwrap();
    eng.plan_ready(&plan.id, 2, "agent", home.path(), human())
        .unwrap();
    eng.plan_unready(&plan.id, Some(2)).unwrap();
    assert_eq!(read_plan_md(ws.path(), &plan.id), md_before_ready);
    assert_eq!(
        eng.plan_emit(&plan.id, Some(2), false, "agent")
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    eng.plan_ready(&plan.id, 2, "agent", home.path(), human())
        .unwrap();

    // Edit markdown after approval/readiness -> approval_stale on ready & emit with ZERO goals!
    let edited_md = md_before_ready.replace("Three-level stream plan", "Edited stream plan");
    write_plan_md(ws.path(), &plan.id, &edited_md);
    assert_eq!(
        eng.plan_ready(&plan.id, 1, "agent", home.path(), human())
            .unwrap_err()
            .code_str(),
        "approval_stale"
    );
    assert_eq!(
        eng.plan_emit(&plan.id, Some(1), false, "agent")
            .unwrap_err()
            .code_str(),
        "approval_stale"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // Re-approve & re-ready slices 1 and 2 on edited markdown
    let new_digest = plan_approval_digest_v1(&parse_plan_markdown(&edited_md).unwrap());
    assert_ne!(new_digest, live_digest);
    eng.plan_approve_with_reviewed(&plan.id, Some(&new_digest), "agent", home.path(), human())
        .unwrap();
    // Stale ready grant from prior digest still refuses approval_stale
    assert_eq!(
        eng.plan_emit(&plan.id, Some(1), false, "agent")
            .unwrap_err()
            .code_str(),
        "approval_stale"
    );
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human()).unwrap();
    eng.plan_ready(&plan.id, 2, "agent", home.path(), human()).unwrap();

    // Emit `--all` emits slices 1 and 2 (skipping dropped slice 3) with exact field mapping
    let emitted = eng.plan_emit(&plan.id, None, true, "agent").unwrap();
    assert_eq!(emitted.emitted_goals.len(), 2);
    let g1 = &emitted.emitted_goals[0];
    let g2 = &emitted.emitted_goals[1];
    assert_eq!(g1.goal.outcome_id, "O-S1");
    assert_eq!(g1.detail.criteria.len(), 2);
    assert_eq!(g1.detail.work_items.len(), 2);
    assert_eq!(g1.detail.preserved_behaviors, vec!["B-KEEP1"]);
    assert_eq!(
        g1.detail.constraints,
        vec!["Zero external crate additions in Cargo.lock"]
    );
    assert!(!g1.detail.migrated_from_gdd);

    assert_eq!(g2.goal.outcome_id, "O-S2");
    assert_eq!(g2.detail.work_items.len(), 1);
    assert_eq!(
        g2.detail.constraints,
        vec!["Keep unicode_nfd.rs byte-identical"]
    );

    // Re-emitting slice 1 refuses invalid_state_transition (zero duplicate goals)
    assert_eq!(
        eng.plan_emit(&plan.id, Some(1), false, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    // Undrop slice 3 -> plan close refuses while slice 3 is pending!
    eng.plan_slice_action(&plan.id, 3, PlanSliceAction::Undrop, Some("actually needed"))
        .unwrap();
    assert_eq!(
        eng.plan_close(&plan.id).unwrap_err().code_str(),
        "invalid_state_transition"
    );
    // Drop slice 3 again -> zero pending slices remain -> plan close succeeds!
    eng.plan_slice_action(&plan.id, 3, PlanSliceAction::Drop, Some("confirmed unneeded"))
        .unwrap();
    // Cancel g2 -> slice 2 reopens to unemitted with cancelled_goal = g2, reappears in plan_slices_pending and blocks plan_close!
    eng.goal_cancel(&g2.goal.goal_id, "needs rework", "agent", home.path(), human())
        .unwrap();
    let (plan_after_cancel, _, _) = eng.plan_show(&plan.id).unwrap();
    let s2 = plan_after_cancel.slices.get(&2).unwrap();
    assert_eq!(s2.state, PlanSliceState::Unemitted);
    assert_eq!(s2.cancelled_goal.as_deref(), Some(g2.goal.goal_id.as_str()));
    assert_eq!(
        eng.plan_close(&plan.id).unwrap_err().code_str(),
        "invalid_state_transition"
    );

    // Cancel g1 too so zero non-terminal goals exist -> ro next surfaces reopened slice 1 as ready_plan_slice!
    eng.goal_cancel(&g1.goal.goal_id, "rework 1", "agent", home.path(), human())
        .unwrap();
    let n_reopen = eng.next(None).unwrap();
    assert_eq!(n_reopen.action, "ready_plan_slice");
    assert_eq!(n_reopen.plan_slices_pending.len(), 2);
    assert_eq!(
        n_reopen.plan_slices_pending[0]["cancelled_goal"],
        g1.goal.goal_id.as_str()
    );

    // Re-ready and re-emit reopened slice 1 -> creates a new unique goal ID cleanly!
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human()).unwrap();
    let reemitted = eng.plan_emit(&plan.id, Some(1), false, "agent").unwrap();
    assert_eq!(reemitted.emitted_goals.len(), 1);
    assert_ne!(reemitted.emitted_goals[0].goal.goal_id, g1.goal.goal_id);
    // Defer slice 2 -> zero pending slices -> plan close succeeds!
    eng.plan_slice_action(&plan.id, 2, PlanSliceAction::Defer, Some("later batch"))
        .unwrap();
    let closed = eng.plan_close(&plan.id).unwrap();
    assert_eq!(closed.status, PlanStatus::Closed);
}

#[test]
fn plan_to_goal_and_plan_drop_enforce_approval_staleness_and_inflight_guards() {
    let (ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-ONE", "Single goal outcome");
    eng.outcome_add("O-DRAFT", "Unconfirmed", Some("AREA-1".to_string()), vec![])
        .unwrap();

    let plan = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-SINGLE".to_string(),
            title: "Single Goal Plan".to_string(),
            idea_id: None,
            resolves: vec![],
            summary: "Direct conversion".to_string(),
        })
        .unwrap();

    let md_unconfirmed = r#"Plan: Single Goal Plan
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Single concept.

## Workflows

Single workflow.

## Specifications

### Acceptance criteria

Outcome: O-DRAFT
1. First criterion.

### Work

- **Do work** — implement — `src/lib.rs`
"#;
    write_plan_md(ws.path(), &plan.id, md_unconfirmed);

    // Unapproved plan to-goal refuses human_approval_required
    assert_eq!(
        eng.plan_to_goal(&plan.id, None, "agent")
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );

    // Approve -> unconfirmed outcome refuses invalid_state_transition with zero goals
    eng.plan_approve(&plan.id, "agent", home.path(), human()).unwrap();
    assert_eq!(
        eng.plan_to_goal(&plan.id, None, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // Edit to confirmed outcome -> stale approval refuses approval_stale
    let md_confirmed = md_unconfirmed.replace("Outcome: O-DRAFT", "Outcome: Single goal outcome (O-ONE)");
    write_plan_md(ws.path(), &plan.id, &md_confirmed);
    assert_eq!(
        eng.plan_to_goal(&plan.id, None, "agent")
            .unwrap_err()
            .code_str(),
        "approval_stale"
    );

    // Re-approve -> plan to-goal succeeds with migrated_from_gdd: false
    eng.plan_approve(&plan.id, "agent", home.path(), human()).unwrap();
    let (converted_plan, goal) = eng.plan_to_goal(&plan.id, None, "agent").unwrap();
    assert_eq!(converted_plan.status, PlanStatus::Closed);
    assert_eq!(converted_plan.goal_id.as_deref(), Some(goal.goal.goal_id.as_str()));
    assert!(!goal.detail.migrated_from_gdd);
    assert_eq!(goal.goal.outcome_id, "O-ONE");
    assert_eq!(goal.detail.work_items.len(), 1);

    // Dropping already converted plan refuses invalid_state_transition
    assert_eq!(
        eng.plan_drop(&plan.id, "abandoned").unwrap_err().code_str(),
        "invalid_state_transition"
    );

    // Fresh unconverted plan can be dropped with --why
    let p2 = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-DROP".to_string(),
            title: "Drop Me".to_string(),
            idea_id: None,
            resolves: vec![],
            summary: "".to_string(),
        })
        .unwrap();
    let dropped = eng.plan_drop(&p2.id, "superseded by new approach").unwrap();
    assert_eq!(dropped.disposition, Some(PlanDisposition::Dropped));
}

#[test]
fn seeded_idea_and_plan_lifecycle_invariants_property() {
    let mut rng = StdRng::seed_from_u64(0x511C_E300_2026);
    let (ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-P", "O-P1", "Prop outcome 1");
    setup_confirmed_outcome(&eng, home.path(), "AREA-P", "O-P2", "Prop outcome 2");
    eng.behavior_add("B-P1", "O-P1", "Behavior 1", vec!["src/**".to_string()])
        .unwrap();
    eng.behavior_add("B-P2", "O-P2", "Behavior 2", vec!["src/**".to_string()])
        .unwrap();

    eng.idea_capture("IDEA-PROP", "Prop Idea", "Initial need", vec![])
        .unwrap();
    eng.idea_refine(
        "IDEA-PROP",
        IdeaRefineInput {
            constraints: vec!["Constraint Alpha".to_string(), "Constraint Beta".to_string()],
            ..IdeaRefineInput::default()
        },
    )
    .unwrap();

    let (_idea, plan) = eng
        .idea_to_plan("IDEA-PROP", None, Some("PLAN-PROP"), Some("Prop Plan"))
        .unwrap();

    let base_md = r#"Plan: Prop Plan
===============================================================================

> Status: draft
> Idea: IDEA-PROP
> Preserves: —
> Retires: —

## Concept

Deterministic property test concept v0.

## Workflows

Workflow v0.

## Specifications

### Acceptance criteria

**Slice 1: Alpha**
Outcome: O-P1
Constraint: Constraint Alpha
1. Alpha holds.

**Slice 2: Beta**
Outcome: Prop outcome 2 (O-P2)
Constraint: Constraint Beta
1. Beta holds.

### Work

- **Work Alpha** — implement — `src/a.rs` — slice 1
- **Work Beta** — implement — `src/b.rs` — slice 2
"#;
    write_plan_md(ws.path(), &plan.id, base_md);
    eng.plan_specify(&plan.id, vec!["B-P1".to_string()], vec!["B-P2".to_string()])
        .unwrap();

    let mut md_rev = 0u32;
    let mut expected_eval_count = 0usize;
    let mut total_emitted_goals = 0usize;

    for step in 0..80u32 {
        let op = rng.gen_range(0..11u32);
        match op {
            0 => {
                // Evaluate idea (must succeed iff Active, preserving prior evaluations)
                let cur = eng.idea_show("IDEA-PROP").unwrap();
                let res = eng.idea_evaluate(
                    "IDEA-PROP",
                    IdeaEvaluateInput {
                        focus: format!("Focus {step}"),
                        dimensions: vec!["dim|supported|rationale".to_string()],
                        recommendation: "continue".to_string(),
                        summary: format!("Summary {step}"),
                        questions: vec![],
                    },
                );
                if cur.status == IdeaStatus::Active {
                    let (updated, _) = res.unwrap();
                    expected_eval_count += 1;
                    assert_eq!(updated.evaluations.len(), expected_eval_count);
                    assert!(updated.revision > cur.revision);
                } else {
                    assert_eq!(res.unwrap_err().code_str(), "invalid_state_transition");
                }
            }
            1 => {
                // Toggle park / reopen
                let cur = eng.idea_show("IDEA-PROP").unwrap();
                if cur.status == IdeaStatus::Active {
                    let p = eng.idea_park("IDEA-PROP", Some("pause")).unwrap();
                    assert_eq!(p.status, IdeaStatus::Parked);
                } else if cur.status == IdeaStatus::Parked {
                    let r = eng.idea_reopen("IDEA-PROP", Some("resume")).unwrap();
                    assert_eq!(r.status, IdeaStatus::Active);
                    assert_eq!(r.evaluations.len(), expected_eval_count);
                }
            }
            2 => {
                // Mutate markdown slightly (makes any existing approval/ready stale)
                let cur_md = read_plan_md(ws.path(), &plan.id);
                md_rev += 1;
                let next_md = cur_md.replace(
                    &format!("concept v{}.", md_rev - 1),
                    &format!("concept v{md_rev}."),
                );
                write_plan_md(ws.path(), &plan.id, &next_md);
            }
            3 => {
                // Attempt approve
                let _ = eng.plan_approve(&plan.id, "agent", home.path(), human());
            }
            4 => {
                // Attempt ready slice 1 or 2
                let s = if rng.gen_bool(0.5) { 1 } else { 2 };
                let _ = eng.plan_ready(&plan.id, s, "agent", home.path(), human());
            }
            5 => {
                // Attempt unready
                let s = if rng.gen_bool(0.5) { Some(1) } else { Some(2) };
                let _ = eng.plan_unready(&plan.id, s);
            }
            6 => {
                // Attempt emit --slice or --all; verify zero goals created on refusal
                let before_count = eng.goal_list().unwrap().len();
                let res = if rng.gen_bool(0.5) {
                    let s = if rng.gen_bool(0.5) { 1 } else { 2 };
                    eng.plan_emit(&plan.id, Some(s), false, "agent")
                } else {
                    eng.plan_emit(&plan.id, None, true, "agent")
                };
                let after_count = eng.goal_list().unwrap().len();
                match res {
                    Ok(emitted) => {
                        assert_eq!(after_count, before_count + emitted.emitted_goals.len());
                        total_emitted_goals += emitted.emitted_goals.len();
                    }
                    Err(err) => {
                        assert_eq!(after_count, before_count, "refusal must create zero goals");
                        assert!(matches!(
                            err.code_str(),
                            "human_approval_required"
                                | "approval_stale"
                                | "invalid_state_transition"
                        ));
                    }
                }
            }
            7 => {
                // Cancel any active goal -> owning slice must reopen cleanly
                let active: Vec<String> = eng
                    .goal_list()
                    .unwrap()
                    .into_iter()
                    .filter(|g| g.status == GoalStatus::Active)
                    .map(|g| g.goal_id)
                    .collect();
                if let Some(gid) = active.first() {
                    eng.goal_cancel(gid, "prop cancel", "agent", home.path(), human())
                        .unwrap();
                    let (p, _, _) = eng.plan_show(&plan.id).unwrap();
                    assert!(
                        !p.slices
                            .values()
                            .any(|e| e.state == PlanSliceState::Emitted && e.goal_id.as_deref() == Some(gid)),
                        "cancelled goal must never stay Emitted in plan slice ledger"
                    );
                }
            }
            8 => {
                // Overlapping specify must ALWAYS refuse
                assert_eq!(
                    eng.plan_specify(
                        &plan.id,
                        vec!["B-P1".to_string()],
                        vec!["B-P1".to_string(), "B-P2".to_string()],
                    )
                    .unwrap_err()
                    .code_str(),
                    "invalid_argument"
                );
            }
            9 => {
                // Valid plan_specify changing preserves/retires on an Approved plan MUST
                // invalidate approval and all unemitted slice ready grants (I4/I5).
                let (before, _, _) = eng.plan_show(&plan.id).unwrap();
                let next_preserves = if before.preserves.is_empty() {
                    vec!["B-P1".to_string()]
                } else {
                    vec![]
                };
                let next_retires = vec!["B-P2".to_string()];
                let changed_sets =
                    before.preserves != next_preserves || before.retires != next_retires;
                if let Ok(after) = eng.plan_specify(&plan.id, next_preserves, next_retires) {
                    if before.status == PlanStatus::Approved && changed_sets {
                        assert_eq!(after.status, PlanStatus::Draft);
                        assert!(after.approved_v1_digest.is_none());
                        for entry in after.slices.values() {
                            if entry.state != PlanSliceState::Emitted {
                                assert!(entry.ready_v1_digest.is_none());
                            }
                        }
                    }
                }
            }
            _ => {
                // Check ro next consistency
                let n = eng.next(None).unwrap();
                let has_inflight = eng
                    .goal_list()
                    .unwrap()
                    .iter()
                    .any(|g| !matches!(g.status, GoalStatus::Accepted | GoalStatus::Cancelled));
                if !has_inflight && !n.plan_slices_pending.is_empty() {
                    assert!(matches!(
                        n.action.as_str(),
                        "approve_plan" | "ready_plan_slice" | "emit_plan_slice"
                    ));
                }
            }
        }
        // Global invariant: Keep and Retire behavior sets on plan never intersect.
        let (p, _, _) = eng.plan_show(&plan.id).unwrap();
        for bid in &p.preserves {
            assert!(!p.retires.contains(bid));
        }
    }
    assert!(total_emitted_goals <= eng.goal_list().unwrap().len());
}

#[test]
fn plan_specify_on_approved_plan_invalidates_approval_and_ready_grants() {
    let (ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-SPEC", "Specify outcome");
    eng.behavior_add("B-S1", "O-SPEC", "Keep one", vec!["src/**".to_string()])
        .unwrap();
    eng.behavior_add("B-S2", "O-SPEC", "Keep two", vec!["src/**".to_string()])
        .unwrap();
    eng.behavior_add("B-R1", "O-SPEC", "Retire one", vec!["src/**".to_string()])
        .unwrap();

    let plan = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-SPEC-AUTH".to_string(),
            title: "Specify Auth Plan".to_string(),
            idea_id: None,
            resolves: vec![],
            summary: "Test".to_string(),
        })
        .unwrap();

    let md = r#"Plan: Specify Auth Plan
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Concept body.

## Workflows

Workflow body.

## Specifications

### Acceptance criteria

**Slice 1: One**
Outcome: O-SPEC
1. Criterion one.

### Work

- **Work one** — implement — `src/a.rs` — slice 1
"#;
    write_plan_md(ws.path(), &plan.id, md);
    eng.plan_specify(&plan.id, vec!["B-S1".to_string()], vec!["B-R1".to_string()])
        .unwrap();

    // Approve and ready slice 1 under CON-01.
    eng.plan_approve(&plan.id, "agent", home.path(), human()).unwrap();
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human()).unwrap();

    // Mutate preserves/retires via plan_specify without CON-01 proof:
    // must invalidate approval & unemitted ready grants so no goal can emit under old receipt.
    let respecified = eng
        .plan_specify(&plan.id, vec!["B-S2".to_string()], vec![])
        .unwrap();
    assert_eq!(respecified.status, PlanStatus::Draft);
    assert!(respecified.approved_v1_digest.is_none());
    assert!(respecified.approved_by.is_none());
    assert!(respecified.approval_receipt_id.is_none());
    assert!(
        respecified
            .slices
            .get(&1)
            .and_then(|s| s.ready_v1_digest.as_ref())
            .is_none(),
        "unemitted slice ready grant must be cleared when preserves/retires change"
    );
    let md_after = read_plan_md(ws.path(), &plan.id);
    assert!(md_after.contains("> Status: draft"));
    assert!(!md_after.contains("> Approved:"));
    assert!(!md_after.contains("> Approved-By:"));

    // plan_ready, plan_emit, and plan_to_goal MUST all refuse human_approval_required with zero goals.
    assert_eq!(
        eng.plan_ready(&plan.id, 1, "agent", home.path(), human())
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    assert_eq!(
        eng.plan_emit(&plan.id, Some(1), false, "agent")
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    assert_eq!(
        eng.plan_to_goal(&plan.id, None, "agent")
            .unwrap_err()
            .code_str(),
        "human_approval_required"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // ro next must surface Row 20 approve_plan (unapproved).
    let next = eng.next(None).unwrap();
    assert_eq!(next.action, "approve_plan");
    assert_eq!(next.plan_slices_pending[0]["state"], "unapproved");

    // After fresh human re-approval and re-readiness, emission succeeds with updated preserves.
    eng.plan_approve(&plan.id, "agent", home.path(), human()).unwrap();
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human()).unwrap();
    let emitted = eng.plan_emit(&plan.id, Some(1), false, "agent").unwrap();
    assert_eq!(emitted.emitted_goals.len(), 1);
    assert_eq!(emitted.emitted_goals[0].detail.preserved_behaviors, vec!["B-S2"]);
}

#[test]
fn plan_close_and_plan_to_goal_fail_closed_on_malformed_md_and_ledger_slices() {
    let (ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-FC", "Fail closed outcome");

    // 1. plan_close_checked fails closed on unparseable markdown, acceptance.problems, and ledger Unemitted slices.
    let plan = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-FAILCLOSED".to_string(),
            title: "Fail Closed Plan".to_string(),
            idea_id: None,
            resolves: vec![],
            summary: "Test".to_string(),
        })
        .unwrap();

    let valid_md = r#"Plan: Fail Closed Plan
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Concept.

## Workflows

Workflows.

## Specifications

### Acceptance criteria

**Slice 1: Only Slice**
Outcome: O-FC
1. Works.

### Work

- **Do work** — implement — `src/lib.rs` — slice 1
"#;
    write_plan_md(ws.path(), &plan.id, valid_md);
    eng.plan_approve(&plan.id, "agent", home.path(), human()).unwrap();

    // 1a. Corrupted markdown (missing `Plan: <name>` underlined by `=` -> parse_plan_markdown error).
    write_plan_md(ws.path(), &plan.id, "# Corrupted plan without Plan: header\n\nnot a plan\n");
    assert!(
        eng.plan_close(&plan.id).is_err(),
        "plan_close must refuse unparseable markdown instead of failing open"
    );
    let after_corrupt = eng
        .plan_list()
        .unwrap()
        .into_iter()
        .find(|p| p.id == plan.id)
        .unwrap();
    assert_eq!(after_corrupt.status, PlanStatus::Approved);

    // 1b. Malformed ### Acceptance criteria (typoed slice heading -> acceptance.problems non-empty).
    let typo_md = valid_md.replace("**Slice 1: Only Slice**", "Slice 1 typo heading");
    write_plan_md(ws.path(), &plan.id, &typo_md);
    assert_eq!(
        eng.plan_close(&plan.id).unwrap_err().code_str(),
        "invalid_argument",
        "plan_close must refuse malformed ### Acceptance criteria"
    );
    assert_eq!(eng.plan_show(&plan.id).unwrap().0.status, PlanStatus::Approved);

    // 1c. Restore valid md (still approved at exact digest), emit slice 1, close plan, cancel goal -> reopens Closed -> Approved AND updates markdown `> Status: approved`!
    write_plan_md(ws.path(), &plan.id, valid_md);
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human()).unwrap();
    let emitted = eng.plan_emit(&plan.id, Some(1), false, "agent").unwrap();
    let gid = emitted.emitted_goals[0].goal.goal_id.clone();
    let closed = eng.plan_close(&plan.id).unwrap();
    assert_eq!(closed.status, PlanStatus::Closed);
    assert!(read_plan_md(ws.path(), &plan.id).contains("> Status: closed"));

    eng.goal_cancel(&gid, "rework", "agent", home.path(), human())
        .unwrap();
    let (reopened_plan, _, _) = eng.plan_show(&plan.id).unwrap();
    assert_eq!(reopened_plan.status, PlanStatus::Approved);
    assert!(
        read_plan_md(ws.path(), &plan.id).contains("> Status: approved"),
        "cancelling a goal from a closed plan must sync > Status: approved in markdown"
    );

    // 1d. Even if markdown is replaced with a stub/empty acceptance section, rec.slices still has Unemitted slice 1 -> plan_close MUST refuse!
    let stub_md = valid_md.replace(
        "**Slice 1: Only Slice**\nOutcome: O-FC\n1. Works.",
        "_Not drafted yet — placeholder.",
    );
    write_plan_md(ws.path(), &plan.id, &stub_md);
    assert_eq!(
        eng.plan_close(&plan.id).unwrap_err().code_str(),
        "invalid_state_transition",
        "plan_close must check rec.slices for Unemitted entries even if markdown omits the slice"
    );

    // 2. plan_to_goal must fail closed on work_list.problems (invalid capability / slice 0) with zero goals created.
    let p_work = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-BAD-WORK".to_string(),
            title: "Bad Work Plan".to_string(),
            idea_id: None,
            resolves: vec![],
            summary: "Test".to_string(),
        })
        .unwrap();
    let bad_work_md = r#"Plan: Bad Work Plan
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Concept.

## Workflows

Workflows.

## Specifications

### Acceptance criteria

Outcome: O-FC
1. Single criterion.

### Work

- **Bad cap row** — nonexistent_capability — `src/lib.rs`
"#;
    write_plan_md(ws.path(), &p_work.id, bad_work_md);
    eng.plan_approve(&p_work.id, "agent", home.path(), human()).unwrap();
    let goals_before = eng.goal_list().unwrap().len();
    assert_eq!(
        eng.plan_to_goal(&p_work.id, None, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_argument",
        "plan_to_goal must fail closed on unreadable ### Work rows"
    );
    assert_eq!(eng.goal_list().unwrap().len(), goals_before);
}

#[test]
fn plan_emit_refuses_unconfirmed_outcomes_and_dropped_deferred_out_of_range_slices() {
    let (ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-CONF1", "Confirmed outcome");
    eng.outcome_add(
        "O-UNCONF",
        "Unconfirmed outcome",
        Some("AREA-1".to_string()),
        vec![],
    )
    .unwrap();

    let plan = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-EMIT-GUARDS".to_string(),
            title: "Emit Guards Plan".to_string(),
            idea_id: None,
            resolves: vec![],
            summary: "Guards".to_string(),
        })
        .unwrap();

    let md = r#"Plan: Emit Guards Plan
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Concept.

## Workflows

Workflows.

## Specifications

### Acceptance criteria

**Slice 1: Confirmed**
Outcome: O-CONF1
1. Confirmed criterion.

**Slice 2: Unconfirmed**
Outcome: O-UNCONF
1. Unconfirmed criterion.

**Slice 3: Dropped**
Outcome: O-CONF1
1. Dropped criterion.

**Slice 4: Deferred**
Outcome: O-CONF1
1. Deferred criterion.

### Work

- **W1** — implement — `src/1.rs` — slice 1
- **W2** — implement — `src/2.rs` — slice 2
- **W3** — implement — `src/3.rs` — slice 3
- **W4** — implement — `src/4.rs` — slice 4
"#;
    write_plan_md(ws.path(), &plan.id, md);
    eng.plan_approve(&plan.id, "agent", home.path(), human()).unwrap();
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human()).unwrap();
    eng.plan_ready(&plan.id, 2, "agent", home.path(), human()).unwrap();
    eng.plan_slice_action(&plan.id, 3, PlanSliceAction::Drop, Some("drop 3"))
        .unwrap();
    eng.plan_slice_action(&plan.id, 4, PlanSliceAction::Defer, Some("defer 4"))
        .unwrap();

    // 1. --slice 2 (unconfirmed outcome) -> invalid_state_transition with zero goals created.
    assert_eq!(
        eng.plan_emit(&plan.id, Some(2), false, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // 2. --all (slice 1 confirmed+ready, slice 2 unconfirmed+ready) -> all-or-nothing refusal with ZERO goals created!
    assert_eq!(
        eng.plan_emit(&plan.id, None, true, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert!(
        eng.goal_list().unwrap().is_empty(),
        "plan emit --all must emit zero goals when any pending slice has an unconfirmed outcome"
    );

    // 3. --slice 3 (dropped) -> invalid_state_transition with zero goals created.
    assert_eq!(
        eng.plan_emit(&plan.id, Some(3), false, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // 4. --slice 4 (deferred) -> invalid_state_transition with zero goals created.
    assert_eq!(
        eng.plan_emit(&plan.id, Some(4), false, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert!(eng.goal_list().unwrap().is_empty());

    // 5. --slice 99 (out of range) -> invalid_state_transition with zero goals created.
    assert_eq!(
        eng.plan_emit(&plan.id, Some(99), false, "agent")
            .unwrap_err()
            .code_str(),
        "invalid_state_transition"
    );
    assert!(eng.goal_list().unwrap().is_empty());
}

#[test]
fn ro_next_fails_closed_on_missing_corrupt_typo_md_and_surfaces_ledger_unemitted_slices() {
    let (ws, home, eng) = init_repo(&CLOCK, &TTY);
    setup_confirmed_outcome(&eng, home.path(), "AREA-1", "O-NEXT", "Next fail closed outcome");

    let plan = eng
        .plan_create_paired(PlanCreateInput {
            id: "PLAN-NEXT-FC".to_string(),
            title: "Next Fail Closed Plan".to_string(),
            idea_id: None,
            resolves: vec![],
            summary: "Test".to_string(),
        })
        .unwrap();

    // Baseline: untouched `_Not drafted yet` stub with zero ledger slices stays `idle`.
    let n_stub = eng.next(None).unwrap();
    assert_eq!(n_stub.action, "idle");
    assert!(n_stub.plan_slices_pending.is_empty());

    let valid_md = r#"Plan: Next Fail Closed Plan
===============================================================================

> Status: draft
> Preserves: —
> Retires: —

## Concept

Concept.

## Workflows

Workflows.

## Specifications

### Acceptance criteria

**Slice 1: First Slice**
Outcome: O-NEXT
1. First criterion.

**Slice 2: Second Slice**
Outcome: O-NEXT
1. Second criterion.

### Work

- **Work one** — implement — `src/one.rs` — slice 1
- **Work two** — implement — `src/two.rs` — slice 2
"#;
    write_plan_md(ws.path(), &plan.id, valid_md);
    eng.plan_approve(&plan.id, "agent", home.path(), human()).unwrap();

    // 1. Missing paired markdown: ro next MUST refuse (not return idle), and plan_close must refuse.
    let md_path = ws.path().join(".ro/plans").join(format!("{}.md", plan.id));
    fs::remove_file(&md_path).unwrap();
    assert_eq!(
        eng.next(None).unwrap_err().code_str(),
        "invalid_state_transition",
        "ro next must refuse when a paired plan is missing its markdown file"
    );
    assert_eq!(
        eng.plan_close(&plan.id).unwrap_err().code_str(),
        "invalid_state_transition",
        "plan_close must refuse when a paired plan is missing its markdown file"
    );

    // 2. Corrupted markdown (unparseable header): ro next MUST refuse instead of returning idle.
    write_plan_md(ws.path(), &plan.id, "# Not a Plan header\n\ngarbage\n");
    assert!(
        eng.next(None).is_err(),
        "ro next must refuse corrupted plan markdown instead of silently reporting idle"
    );

    // 3a. Typoed slice heading when it drops ALL slices (acceptance.problems non-empty):
    // ro next MUST refuse invalid_argument instead of returning idle.
    let all_typo_md = r#"Plan: Next Fail Closed Plan
===============================================================================

> Status: approved
> Preserves: —
> Retires: —

## Concept

Concept.

## Workflows

Workflows.

## Specifications

### Acceptance criteria

Slice 1 typo heading
Outcome: O-NEXT
1. First criterion.

### Work

- **Work one** — implement — `src/one.rs` — slice 1
"#;
    write_plan_md(ws.path(), &plan.id, all_typo_md);
    assert_eq!(
        eng.next(None).unwrap_err().code_str(),
        "invalid_argument",
        "ro next must refuse acceptance.problems when a typoed slice heading hides all slices"
    );

    // 3b. Typoed slice heading alongside a valid slice (would silently drop Slice 2 if ignored):
    let partial_typo_md = valid_md.replace("**Slice 2: Second Slice**", "Slice 2 typo heading");
    write_plan_md(ws.path(), &plan.id, &partial_typo_md);
    assert_eq!(
        eng.next(None).unwrap_err().code_str(),
        "invalid_argument",
        "ro next must refuse acceptance.problems even when another slice parses cleanly"
    );

    // 4. Ledger-only Unemitted slice: emit Slice 1, drop Slice 2, cancel Slice 1's goal so
    // rec.slices[1] is Unemitted with cancelled_goal = g1; then replace markdown acceptance
    // with a stub (or remove Slice 1 from markdown). ro next MUST still surface Slice 1 in
    // plan_slices_pending (never idle) matching plan_close refusal!
    write_plan_md(ws.path(), &plan.id, valid_md);
    eng.plan_ready(&plan.id, 1, "agent", home.path(), human()).unwrap();
    eng.plan_slice_action(&plan.id, 2, PlanSliceAction::Drop, Some("not needed"))
        .unwrap();
    let emitted = eng.plan_emit(&plan.id, Some(1), false, "agent").unwrap();
    let g1_id = emitted.emitted_goals[0].goal.goal_id.clone();
    eng.goal_cancel(&g1_id, "rework", "agent", home.path(), human())
        .unwrap();

    // 4a. Stubbed markdown after goal cancel: ledger still has Unemitted slice 1.
    let stub_after_cancel = valid_md.replace(
        "**Slice 1: First Slice**\nOutcome: O-NEXT\n1. First criterion.\n\n**Slice 2: Second Slice**\nOutcome: O-NEXT\n1. Second criterion.",
        "_Not drafted yet — placeholder.",
    );
    write_plan_md(ws.path(), &plan.id, &stub_after_cancel);
    let n_ledger_stub = eng.next(None).unwrap();
    assert_eq!(
        n_ledger_stub.action, "approve_plan",
        "ro next must not return idle when a ledger Unemitted slice remains"
    );
    assert!(n_ledger_stub.human_authorization_required);
    assert_eq!(n_ledger_stub.plan_slices_pending.len(), 1);
    assert_eq!(n_ledger_stub.plan_slices_pending[0]["plan"], plan.id);
    assert_eq!(n_ledger_stub.plan_slices_pending[0]["slice"], 1);
    assert_eq!(n_ledger_stub.plan_slices_pending[0]["state"], "unapproved");
    assert_eq!(n_ledger_stub.plan_slices_pending[0]["cancelled_goal"], g1_id);
    assert_eq!(
        eng.plan_close(&plan.id).unwrap_err().code_str(),
        "invalid_state_transition"
    );

    // 4b. Markdown retains only dropped Slice 2 (Slice 1 removed from markdown):
    // ledger Unemitted Slice 1 must STILL appear in plan_slices_pending!
    let slice1_removed_md = valid_md.replace(
        "**Slice 1: First Slice**\nOutcome: O-NEXT\n1. First criterion.\n\n",
        "",
    );
    write_plan_md(ws.path(), &plan.id, &slice1_removed_md);
    let n_ledger_removed = eng.next(None).unwrap();
    assert_eq!(n_ledger_removed.action, "approve_plan");
    assert_eq!(n_ledger_removed.plan_slices_pending.len(), 1);
    assert_eq!(n_ledger_removed.plan_slices_pending[0]["slice"], 1);
    assert_eq!(n_ledger_removed.plan_slices_pending[0]["state"], "unapproved");
    assert_eq!(n_ledger_removed.plan_slices_pending[0]["cancelled_goal"], g1_id);
    assert_eq!(
        eng.plan_close(&plan.id).unwrap_err().code_str(),
        "invalid_state_transition"
    );
}

#[test]
fn migrate_from_gdd_preserves_markdown_plan_status_and_goal_headers() {
    let dir = TempDir::new().unwrap();
    let gdd_dir = dir.path().join(".gdd");
    fs::create_dir_all(gdd_dir.join("plans")).unwrap();

    // Legacy converted non-stream plan (plain bullets under ### Acceptance criteria).
    let converted_md = r#"Plan: Converted legacy plan
===============================================================================

> Status: Converted
> Goal: GOAL-2026-08-example
> Goals: GOAL-2026-08-example
> Created: 2026-08-25

## Concept

Concept body.

## Workflows

Workflows body.

## Specifications

### Acceptance criteria

- Legacy plain bullet criterion without Slice headings.
"#;
    fs::write(
        gdd_dir.join("plans").join("2026-08-example.md"),
        converted_md,
    )
    .unwrap();

    let report = ro_core::migrate::migrate_from_gdd(dir.path(), None, &CLOCK).unwrap();
    assert_eq!(report.plans_imported, 1);

    let eng = RoEngine::open(dir.path(), &CLOCK).unwrap();
    let (imported, _, _) = eng.plan_show("2026-08-example").unwrap();
    assert_eq!(imported.status, PlanStatus::Closed);
    assert_eq!(imported.goal_id.as_deref(), Some("GOAL-2026-08-example"));

    let _st = eng.status(None).unwrap();
    let nxt = eng.next(None).unwrap();
    assert_eq!(nxt.action, "idle");
    assert!(nxt.plan_slices_pending.is_empty());

    // Rule-17 default branch: unrecognized > Status: fails closed with migration_source_invalid.
    let bad_status_dir = TempDir::new().unwrap();
    fs::create_dir_all(bad_status_dir.path().join(".gdd/plans")).unwrap();
    fs::write(
        bad_status_dir.path().join(".gdd/plans/2026-08-bad-status.md"),
        converted_md.replace("> Status: Converted", "> Status: bogus"),
    )
    .unwrap();
    let bad_status_err =
        ro_core::migrate::migrate_from_gdd(bad_status_dir.path(), None, &CLOCK).unwrap_err();
    assert_eq!(bad_status_err.code_str(), "migration_source_invalid");

    // Rule-17 default branch: unrecognized > Disposition: fails closed with migration_source_invalid.
    let bad_disp_dir = TempDir::new().unwrap();
    fs::create_dir_all(bad_disp_dir.path().join(".gdd/plans")).unwrap();
    fs::write(
        bad_disp_dir.path().join(".gdd/plans/2026-08-bad-disp.md"),
        converted_md.replace(
            "> Status: Converted",
            "> Status: draft\n> Disposition: bogus",
        ),
    )
    .unwrap();
    let bad_disp_err =
        ro_core::migrate::migrate_from_gdd(bad_disp_dir.path(), None, &CLOCK).unwrap_err();
    assert_eq!(bad_disp_err.code_str(), "migration_source_invalid");
}

