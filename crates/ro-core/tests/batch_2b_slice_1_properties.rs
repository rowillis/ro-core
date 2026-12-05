// verifies: B-b2d1516b, B-cb9eff2c, B-21f4df25, B-65bcbba4
//! Batch 2B Slice 1 seeded property tests (SC-0007): decision option validation, deterministic
//! in-tree Unicode NFC / CRLF folding of bound text and `context_digest`, human-decision
//! accounting, failed-assessment escalation, and goal-lifecycle refusals. Every run uses a fixed
//! RNG seed so failures reproduce exactly.

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::Clock;
use ro_core::engine::{
    normalize_bound_text, validate_decision_options, CreateGoalInput, DecideRequestInput,
    ProposeInput, RoEngine,
};
use ro_core::types::{
    DecisionStatus, EvidenceKind, EvidenceVerdict, FindingSeverity, FindingStatus, ProposalStatus,
    RepoCapabilities, WorkItemStatus,
};
use ro_core::unicode_nfc::to_nfc;
use ro_store::store::GoalStatus;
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
        "props",
        Some("props".to_string()),
        RepoCapabilities::default(),
        &CLOCK,
    )
    .unwrap()
    .with_tty_reader(&TTY);
    eng.area_add("AREA-1", "Area One", "area").unwrap();
    eng.area_confirm("AREA-1", "lead", home.path(), human().unwrap())
        .unwrap();
    eng.outcome_add("O-1", "Outcome", Some("AREA-1".to_string()), vec!["m".to_string()])
        .unwrap();
    eng.outcome_confirm("O-1", "lead", home.path(), human().unwrap())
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

fn request(
    eng: &RoEngine<'_>,
    goal: &str,
    options: Vec<String>,
    explicit: Option<bool>,
) -> Result<ro_core::types::DecisionRecord, ro_core::CoreError> {
    eng.decide_request_full(DecideRequestInput {
        goal_id: goal,
        decision_id: None,
        question: "Which way?".to_string(),
        options,
        trigger: None,
        explicit_human: explicit,
        actor: "agent",
    })
}

fn frame(request_id: &str, brief_sha: &str, verdict: &str, preserving: bool, option: &str) -> String {
    format!(
        "RO_PROPOSAL_ASSESSMENT_BEGIN\n{}\nRO_PROPOSAL_ASSESSMENT_END\n",
        serde_json::json!({
            "schema": "ro-proposal-assessment/1",
            "request_id": request_id,
            "brief_sha256": brief_sha,
            "assessor_actor": "advisor",
            "verdict": verdict,
            "outcome_preserving": preserving,
            "recommended_option": option,
        })
    )
}

fn pick<'a>(rng: &mut StdRng, pool: &[&'a str]) -> &'a str {
    pool[rng.gen_range(0..pool.len())]
}

/// Independent oracle: at least two options, every one non-empty after trim, all pairwise distinct
/// after trim (ASCII-only pool, so NFC cannot change the verdict).
fn oracle_options_ok(options: &[String]) -> bool {
    let trimmed: Vec<&str> = options.iter().map(|o| o.trim()).collect();
    trimmed.len() >= 2
        && trimmed.iter().all(|o| !o.is_empty())
        && trimmed
            .iter()
            .enumerate()
            .all(|(i, o)| !trimmed[..i].contains(o))
}

#[test]
fn seeded_option_validation_matches_oracle_and_single_option_decisions_never_persist() {
    let mut rng = StdRng::seed_from_u64(0x2B01);
    let pool = ["a", "b", " a ", "", "   ", "c, d", "x\ty", "keep", " keep", "change"];
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    let mut expected_decisions = 0usize;
    for _ in 0..200 {
        let n = rng.gen_range(0..5);
        let options: Vec<String> = (0..n).map(|_| pick(&mut rng, &pool).to_string()).collect();
        let ok = oracle_options_ok(&options);
        let validated = validate_decision_options(options.clone());
        assert_eq!(validated.is_ok(), ok, "validate options={options:?}");
        if let Err(e) = &validated {
            assert_eq!(e.code_str(), "invalid_argument", "options={options:?}");
        }
        let requested = request(&eng, "GOAL-1", options.clone(), Some(false));
        assert_eq!(requested.is_ok(), ok, "request options={options:?}");
        if ok {
            expected_decisions += 1;
            assert!(requested.unwrap().options.len() >= 2);
        } else {
            assert_eq!(requested.unwrap_err().code_str(), "invalid_argument");
        }
        let persisted = eng.goal_get("GOAL-1").unwrap().detail.decisions;
        assert_eq!(persisted.len(), expected_decisions, "invalid input must never persist");
        assert!(persisted.iter().all(|d| d.options.len() >= 2));
    }
}

#[test]
fn nfc_known_vectors_and_seeded_idempotence_equivalence() {
    // Known vectors (independent of the generated tables).
    assert_eq!(to_nfc("cafe\u{301}"), "caf\u{e9}");
    assert_eq!(to_nfc("\u{212b}"), "\u{c5}");
    assert_eq!(to_nfc("\u{1100}\u{1161}\u{11a8}"), "\u{ac01}");
    assert_eq!(to_nfc("\u{ac01}"), "\u{ac01}");
    assert_eq!(to_nfc("q\u{307}\u{323}"), to_nfc("q\u{323}\u{307}"));
    assert_eq!(to_nfc("\u{f900}"), "\u{8c48}");
    assert_eq!(to_nfc("\u{2126}"), "\u{3a9}");
    assert_eq!(to_nfc("\u{958}"), "\u{915}\u{93c}");
    assert_eq!(normalize_bound_text("  e\u{301}\r\nx \r\n"), "\u{e9}\nx");

    let mut rng = StdRng::seed_from_u64(0x2B02);
    let frags = [
        "a", "e", "o", "n", "Z", " ", "\r\n", "\n", "\u{301}", "\u{308}", "\u{323}", "\u{327}",
        "\u{e9}", "\u{f1}", "\u{1100}", "\u{1161}", "\u{11a8}", "\u{ac00}", "\u{212b}", "\u{fb01}",
        "\u{3b1}\u{342}", "\u{1e0b}\u{323}",
    ];
    for _ in 0..300 {
        let len = rng.gen_range(0..14);
        let s: String = (0..len).map(|_| pick(&mut rng, &frags)).collect();
        let once = to_nfc(&s);
        assert_eq!(to_nfc(&once), once, "idempotent: {s:?}");
        let bound = normalize_bound_text(&s);
        assert_eq!(normalize_bound_text(&bound), bound, "bound idempotent: {s:?}");
        assert!(!bound.contains("\r\n"), "CRLF folded: {s:?}");
        assert_eq!(bound, bound.trim(), "trimmed: {s:?}");
        // Re-ordering marks within a run does not change the canonical form of equal-class marks,
        // and composed/decomposed spellings of the same text agree.
        let decomposed: String = s.chars().flat_map(|c| match c {
            '\u{e9}' => vec!['e', '\u{301}'],
            '\u{f1}' => vec!['n', '\u{303}'],
            other => vec![other],
        }).collect();
        assert_eq!(to_nfc(&decomposed), once, "composed == decomposed: {s:?}");
    }
}

#[test]
fn context_digest_and_bound_rationale_are_nfc_and_crlf_invariant() {
    let (_d, _h, eng) = setup(&["GOAL-1", "GOAL-2"]);
    let spellings = [
        (vec!["caf\u{e9}".to_string(), "tea".to_string()], "r\u{e9}sum\u{e9} ok\n"),
        (vec!["cafe\u{301}".to_string(), "tea".to_string()], "  re\u{301}sume\u{301} ok\r\n"),
    ];
    let mut digests = Vec::new();
    let mut rationales = Vec::new();
    for (goal, (options, rationale)) in ["GOAL-1", "GOAL-2"].iter().zip(spellings.iter()) {
        let dec = request(&eng, goal, options.clone(), Some(false)).unwrap();
        assert_eq!(dec.options[0], "caf\u{e9}", "options stored in NFC");
        let prop = eng
            .decide_propose(ProposeInput {
                goal_id: goal,
                decision_id: &dec.id,
                recommend: "tea",
                rationale,
                actor: "proposer",
                escalation: None,
            })
            .unwrap();
        digests.push(prop.context_digest.clone());
        rationales.push(prop.rationale.clone());
    }
    assert!(digests[0].starts_with("sha256:"));
    assert_eq!(digests[0], digests[1], "context_digest folds NFC and CRLF");
    assert_eq!(rationales[0], rationales[1]);
    assert_eq!(rationales[0], "r\u{e9}sum\u{e9} ok");
}

#[test]
fn seeded_human_decision_accounting_never_underflows_and_resolve_never_leaves_hold() {
    let mut rng = StdRng::seed_from_u64(0x2B03);
    let (_d, home, eng) = setup(&["GOAL-1"]);
    let mut model_pending_human = 0usize;
    for step in 0..120 {
        let view = eng.goal_get("GOAL-1").unwrap();
        let pending: Vec<_> = view
            .detail
            .decisions
            .iter()
            .filter(|d| d.status == DecisionStatus::Pending && d.requires_human)
            .map(|d| d.id.clone())
            .collect();
        assert_eq!(pending.len(), model_pending_human, "step {step}");
        let expected = if model_pending_human > 0 {
            GoalStatus::AwaitingHuman
        } else {
            GoalStatus::Active
        };
        assert_eq!(view.goal.status, expected, "step {step}");
        match rng.gen_range(0..3) {
            0 => {
                let human_flag = rng.gen_bool(0.6);
                let dec = request(
                    &eng,
                    "GOAL-1",
                    vec!["keep".to_string(), "change".to_string()],
                    Some(human_flag),
                )
                .unwrap();
                if dec.requires_human {
                    model_pending_human += 1;
                }
            }
            1 if !pending.is_empty() => {
                let id = &pending[rng.gen_range(0..pending.len())];
                let (_, st) = eng
                    .decide_answer("GOAL-1", id, "keep", "ok", "lead", home.path(), human())
                    .unwrap();
                model_pending_human -= 1;
                assert_ne!(st, GoalStatus::Blocked);
                assert_eq!(st == GoalStatus::AwaitingHuman, model_pending_human > 0);
            }
            _ if !pending.is_empty() => {
                // decide resolve never settles a human decision and never changes the hold.
                let id = &pending[rng.gen_range(0..pending.len())];
                let err = eng
                    .decide_resolve("GOAL-1", id, "keep", "x", "agent", Some(home.path()), human())
                    .unwrap_err();
                assert_eq!(err.code_str(), "human_approval_required");
            }
            _ => {}
        }
        let st = eng.goal_get("GOAL-1").unwrap().goal.status;
        assert!(matches!(st, GoalStatus::Active | GoalStatus::AwaitingHuman), "step {step}: {st:?}");
    }
}

#[test]
fn seeded_failed_assessments_always_escalate_and_passes_never_do() {
    let mut rng = StdRng::seed_from_u64(0x2B04);
    let (_d, home, eng) = setup(&["GOAL-1"]);
    for i in 0..40 {
        let dec = request(
            &eng,
            "GOAL-1",
            vec!["keep".to_string(), "change".to_string()],
            Some(false),
        )
        .unwrap();
        assert!(!dec.requires_human);
        let prop = eng
            .decide_propose(ProposeInput {
                goal_id: "GOAL-1",
                decision_id: &dec.id,
                recommend: "keep",
                rationale: "seeded",
                actor: "proposer",
                escalation: None,
            })
            .unwrap();
        let brief = eng.proposal_assess_brief("GOAL-1", &prop.id, "runner").unwrap();
        let verdict = if rng.gen_bool(0.7) { "pass" } else { "fail" };
        let preserving = rng.gen_bool(0.8);
        let option = if rng.gen_bool(0.8) { "keep" } else { "change" };
        let should_pass = verdict == "pass" && preserving && option == "keep";
        let rec = eng
            .proposal_assess_record(
                "GOAL-1",
                &prop.id,
                &frame(&brief.request_id, &brief.brief_sha256, verdict, preserving, option),
            )
            .unwrap();
        let view = eng.goal_get("GOAL-1").unwrap();
        let stored_dec = view.detail.decisions.iter().find(|d| d.id == dec.id).unwrap();
        if should_pass {
            assert!(rec.id.starts_with("PASS-"), "iter {i}");
            assert!(!stored_dec.requires_human, "iter {i}");
            assert_eq!(view.goal.status, GoalStatus::Active);
            let resolved = eng
                .decide_resolve_with_assessment("GOAL-1", &dec.id, "keep", "", "agent", &prop.id, &rec.id)
                .unwrap();
            assert_eq!(resolved.status, DecisionStatus::Resolved);
            // Single use: the consumed receipt cannot settle anything again.
            let again = eng
                .decide_resolve_with_assessment("GOAL-1", &dec.id, "keep", "", "agent", &prop.id, &rec.id)
                .unwrap_err();
            assert_eq!(again.code_str(), "invalid_state_transition");
        } else {
            assert!(rec.id.starts_with("FAIL-"), "iter {i}");
            assert!(stored_dec.requires_human, "failed assessment escalates (iter {i})");
            assert_eq!(view.goal.status, GoalStatus::AwaitingHuman);
            let stored_prop = view.detail.proposals.iter().find(|p| p.id == prop.id).unwrap();
            assert_eq!(stored_prop.status, ProposalStatus::AssessmentFailed);
            let refused = eng
                .decide_resolve_with_assessment("GOAL-1", &dec.id, "keep", "", "agent", &prop.id, &rec.id)
                .unwrap_err();
            assert_eq!(refused.code_str(), "human_approval_required");
            let (_, st) = eng
                .decide_answer("GOAL-1", &dec.id, "keep", "person", "lead", home.path(), human())
                .unwrap();
            assert_eq!(st, GoalStatus::Active);
        }
    }
}

#[test]
fn seeded_lifecycle_walk_refuses_illegal_transitions_and_close_needs_active() {
    let mut rng = StdRng::seed_from_u64(0x2B05);
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    for step in 0..150 {
        let before = eng.goal_get("GOAL-1").unwrap().goal.status;
        let result = match rng.gen_range(0..4) {
            0 => eng.goal_pause("GOAL-1", "hold", "lead").map(|g| (g.status, GoalStatus::Paused)),
            1 => eng.goal_block("GOAL-1", "vendor", "lead").map(|g| (g.status, GoalStatus::Blocked)),
            2 => eng.goal_resume("GOAL-1", "lead").map(|g| (g.status, GoalStatus::Active)),
            _ => {
                // goal close only ever transitions Active -> Satisfied; this goal has no evidence,
                // so every attempt is refused and leaves the status untouched.
                let err = eng.goal_close("GOAL-1", "lead").unwrap_err();
                let expected = if before == GoalStatus::Active {
                    "close_gate_refused"
                } else {
                    "invalid_state_transition"
                };
                assert_eq!(err.code_str(), expected, "step {step} from {before:?}");
                assert_eq!(eng.goal_get("GOAL-1").unwrap().goal.status, before);
                continue;
            }
        };
        match result {
            Ok((after, wanted)) => {
                if wanted == GoalStatus::Active {
                    assert!(matches!(before, GoalStatus::Paused | GoalStatus::Blocked), "step {step}");
                    assert!(matches!(after, GoalStatus::Active | GoalStatus::AwaitingHuman));
                } else {
                    assert_eq!(after, wanted, "step {step}");
                }
            }
            Err(e) => {
                assert_eq!(e.code_str(), "invalid_state_transition", "step {step} from {before:?}");
                assert_eq!(eng.goal_get("GOAL-1").unwrap().goal.status, before);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// FIND-0004: `ro next` Rows 2, 6, 10, 15, 17 and row precedence.
// ---------------------------------------------------------------------------

fn set_goal_status(eng: &RoEngine<'_>, goal: &str, status: GoalStatus) {
    let mut rec = eng.store().read_goal(goal).unwrap();
    rec.status = status;
    eng.store().write_goal(&rec).unwrap();
}

fn mutate_detail(
    eng: &RoEngine<'_>,
    goal: &str,
    f: impl FnOnce(&mut ro_core::types::GoalDetail),
) {
    let mut detail = eng.goal_get(goal).unwrap().detail;
    f(&mut detail);
    ro_store::atomic::atomic_write_json(
        &eng.store().ro_dir().join(format!("goals/{goal}/detail.json")),
        &detail,
    )
    .unwrap();
}

fn set_work(eng: &RoEngine<'_>, goal: &str, id: &str, status: WorkItemStatus) {
    mutate_detail(eng, goal, |d| {
        d.work_items.iter_mut().find(|w| w.id == id).unwrap().status = status;
    });
}

fn next_of(eng: &RoEngine<'_>) -> ro_core::types::NextAction {
    eng.next(Some("GOAL-1")).unwrap()
}

#[test]
fn next_row_2_satisfied_goal_asks_for_human_acceptance() {
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    set_goal_status(&eng, "GOAL-1", GoalStatus::Satisfied);
    let n = next_of(&eng);
    assert_eq!(n.action, "accept_goal");
    assert!(n.human_authorization_required);
    assert_eq!(n.subject_id.as_deref(), Some("GOAL-1"));
    let digest = eng.before_you_accept("GOAL-1").unwrap().digest;
    let cmd = n.command.expect("accept command");
    assert!(cmd.starts_with("ro goal accept --goal GOAL-1 --reviewed "), "{cmd}");
    assert!(cmd.contains(&digest), "{cmd}");
}

#[test]
fn next_row_6_awaiting_human_without_pending_human_decision_asks_for_resume() {
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    set_goal_status(&eng, "GOAL-1", GoalStatus::AwaitingHuman);
    let n = next_of(&eng);
    assert_eq!(n.action, "awaiting_human");
    assert!(n.human_authorization_required);
    assert_eq!(n.subject_id.as_deref(), Some("GOAL-1"));
    assert_eq!(n.command.as_deref(), Some("ro goal resume --goal GOAL-1"));
}

#[test]
fn next_row_10_open_blocking_finding_asks_for_resolution_and_advisory_does_not() {
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    eng.finding_add("GOAL-1", "advisory only", FindingSeverity::Advisory, "minor", "agent")
        .unwrap();
    assert_ne!(next_of(&eng).action, "resolve_finding", "advisory findings never block");
    let f = eng
        .finding_add("GOAL-1", "blocker", FindingSeverity::Blocking, "blocks", "agent")
        .unwrap();
    let n = next_of(&eng);
    assert_eq!(n.action, "resolve_finding");
    assert!(!n.human_authorization_required);
    assert_eq!(n.subject_id.as_deref(), Some(f.id.as_str()));
    assert_eq!(
        n.command.unwrap(),
        format!("ro finding resolve --goal GOAL-1 --id {} --resolution <TEXT>", f.id)
    );
}

#[test]
fn next_row_15_failed_work_with_retries_exhausted_asks_for_supersede() {
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    let w = eng
        .work_add_with_retry_limit("GOAL-1", "flaky", "implement", "core", vec![], Some(1), "planner")
        .unwrap();
    eng.work_start("GOAL-1", &w.id, "coder").unwrap();
    eng.work_fail("GOAL-1", &w.id, "first failure", "coder").unwrap();
    let n = next_of(&eng);
    assert_eq!(n.action, "retry_work", "retries remain, so Row 13 applies");
    eng.work_retry("GOAL-1", &w.id, "coder").unwrap();
    eng.work_start("GOAL-1", &w.id, "coder").unwrap();
    eng.work_fail("GOAL-1", &w.id, "second failure", "coder").unwrap();
    let n = next_of(&eng);
    assert_eq!(n.action, "failed");
    assert!(!n.human_authorization_required);
    assert_eq!(n.subject_id.as_deref(), Some(w.id.as_str()));
    assert_eq!(
        n.command.unwrap(),
        format!("ro work supersede --goal GOAL-1 --node {}", w.id)
    );
}

#[test]
fn next_row_17_criterion_without_passing_evidence_asks_for_evidence() {
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    eng.test_record_run("GOAL-1", true, false, None, "clean pass", "coder").unwrap();
    let criterion = eng.goal_get("GOAL-1").unwrap().detail.criteria[0].id.clone();
    let n = next_of(&eng);
    assert_eq!(n.action, "record_evidence");
    assert!(!n.human_authorization_required);
    assert_eq!(n.subject_id.as_deref(), Some(criterion.as_str()));
    assert!(n.command.unwrap().starts_with(&format!(
        "ro evidence record --goal GOAL-1 --subject {criterion} --kind <KIND> --verdict pass"
    )));
    // A failing latest evidence is still Row 17; passing evidence moves past it.
    eng.evidence_record(
        "GOAL-1",
        criterion.clone(),
        EvidenceKind::Test,
        EvidenceVerdict::Fail,
        "red",
        "coder",
        None,
        false,
    )
    .unwrap();
    assert_eq!(next_of(&eng).action, "record_evidence");
    eng.evidence_record(
        "GOAL-1",
        criterion,
        EvidenceKind::Test,
        EvidenceVerdict::Pass,
        "green",
        "coder",
        None,
        false,
    )
    .unwrap();
    assert_eq!(next_of(&eng).action, "certify_goal");
}

#[test]
fn next_row_precedence_peels_one_row_at_a_time_in_documented_order() {
    let (_d, _h, eng) = setup(&["GOAL-1"]);
    let criterion = eng.goal_get("GOAL-1").unwrap().detail.criteria[0].id.clone();

    // Every row's trigger is present at once.
    let human = request(&eng, "GOAL-1", vec!["a".into(), "b".into()], Some(true)).unwrap();
    let machine = request(&eng, "GOAL-1", vec!["a".into(), "b".into()], Some(false)).unwrap();
    let finding = eng
        .finding_add("GOAL-1", "blocker", FindingSeverity::Blocking, "blocks", "agent")
        .unwrap();
    let mut work = Vec::new();
    for n in 0..5 {
        work.push(
            eng.work_add("GOAL-1", format!("w{n}"), "implement", "core", vec![], "planner")
                .unwrap()
                .id,
        );
    }
    mutate_detail(&eng, "GOAL-1", |d| {
        let by = |d: &mut ro_core::types::GoalDetail, id: &str| {
            d.work_items.iter().position(|w| w.id == id).unwrap()
        };
        let (a, b, c, e, f) = (
            by(d, &work[0]),
            by(d, &work[1]),
            by(d, &work[2]),
            by(d, &work[3]),
            by(d, &work[4]),
        );
        d.work_items[a].status = WorkItemStatus::Active;
        d.work_items[b].status = WorkItemStatus::Ready;
        d.work_items[c].status = WorkItemStatus::Failed;
        d.work_items[c].retry_count = 0;
        d.work_items[c].retry_limit = 2;
        d.work_items[e].status = WorkItemStatus::Blocked;
        d.work_items[f].status = WorkItemStatus::Failed;
        d.work_items[f].retry_count = d.work_items[f].retry_limit;
    });

    // Rows 2, 3, 4 (goal status) beat every later row.
    for (status, action) in [
        (GoalStatus::Satisfied, "accept_goal"),
        (GoalStatus::Paused, "paused"),
        (GoalStatus::Blocked, "blocked"),
    ] {
        set_goal_status(&eng, "GOAL-1", status);
        let n = next_of(&eng);
        assert_eq!(n.action, action);
        assert_eq!(n.subject_id.as_deref(), Some("GOAL-1"));
    }

    // Row 5 beats Row 6 beats Rows 7-9.
    set_goal_status(&eng, "GOAL-1", GoalStatus::AwaitingHuman);
    let n = next_of(&eng);
    assert_eq!((n.action.as_str(), n.subject_id.as_deref()), ("resolve_decision", Some(human.id.as_str())));
    assert!(n.human_authorization_required);
    mutate_detail(&eng, "GOAL-1", |d| {
        d.decisions.iter_mut().find(|x| x.id == human.id).unwrap().status = DecisionStatus::Resolved;
    });
    let n = next_of(&eng);
    assert_eq!(n.action, "awaiting_human");
    assert!(n.human_authorization_required);

    // Rows 7-9 beat Row 10.
    set_goal_status(&eng, "GOAL-1", GoalStatus::Active);
    let n = next_of(&eng);
    assert_eq!((n.action.as_str(), n.subject_id.as_deref()), ("resolve_decision", Some(machine.id.as_str())));
    assert!(!n.human_authorization_required);
    mutate_detail(&eng, "GOAL-1", |d| {
        d.decisions.iter_mut().find(|x| x.id == machine.id).unwrap().status = DecisionStatus::Resolved;
    });

    // Row 10 beats Rows 11-15, which peel in order 11, 12, 13, 14, 15.
    let n = next_of(&eng);
    assert_eq!((n.action.as_str(), n.subject_id.as_deref()), ("resolve_finding", Some(finding.id.as_str())));
    mutate_detail(&eng, "GOAL-1", |d| {
        d.findings.iter_mut().find(|x| x.id == finding.id).unwrap().status = FindingStatus::Resolved;
    });
    let expected = [
        ("execute_work", &work[0]),
        ("execute_work", &work[1]),
        ("retry_work", &work[2]),
        ("blocked", &work[3]),
        ("failed", &work[4]),
    ];
    for (i, (action, id)) in expected.iter().enumerate() {
        let n = next_of(&eng);
        assert_eq!((n.action.as_str(), n.subject_id.as_deref()), (*action, Some(id.as_str())), "work row {i}");
        let finished = if i == 4 { WorkItemStatus::Superseded } else { WorkItemStatus::Done };
        set_work(&eng, "GOAL-1", id, finished);
    }

    // Rows 16, 17, 18, 19 in order.
    assert_eq!(next_of(&eng).action, "run_tests");
    eng.test_record_run("GOAL-1", true, false, None, "clean pass", "coder").unwrap();
    let n = next_of(&eng);
    assert_eq!((n.action.as_str(), n.subject_id.as_deref()), ("record_evidence", Some(criterion.as_str())));
    eng.evidence_record(
        "GOAL-1",
        criterion,
        EvidenceKind::Test,
        EvidenceVerdict::Pass,
        "green",
        "coder",
        None,
        false,
    )
    .unwrap();
    assert_eq!(next_of(&eng).action, "certify_goal");
    eng.certify_record("GOAL-1", EvidenceVerdict::Pass, false, None, "clean cert", "certifier")
        .unwrap();
    assert_eq!(next_of(&eng).action, "close_goal");
}
