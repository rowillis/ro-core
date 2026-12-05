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
use ro_core::types::{DecisionStatus, ProposalStatus, RepoCapabilities};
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
