<!-- Process designer: Rodney Willis -->

<!-- governs: B-b04dbc21 -->

# Autonomous Behavior Refinement Policy

Outcome-preserving control is specified in .gdd-controller/controller/outcome-preserving-control.md, and every route it names is implemented: `gdd decide propose`, `gdd proposal assess` and `gdd decide resolve` settle outcome-preserving decisions without asking a person, and `gdd handoff` starts a continuation. Use live help for exact flags and honor controller refusals. Documentation supplies no execution authority and no agent-authored human approval. The two-phase capture/drafting split, nine recognized risk markers and independent plan review remain. Runtime all-goal authority is distinct from adoption of unattended plan drafting.

A precise, bounded behavioral request can be drafted into a fully specified plan without a person present for most of it — but only by recognizing this project's own existing escalation conditions, never by an agent's unstated confidence about its own reasoning. This policy states the mechanism formally. It introduces no new command, schema, or node type: every step below is an existing capability (`idea capture|evaluate|refine|to-plan`, `plan specify|to-goal|emit`, `decide request|answer`) used exactly as it is documented elsewhere in this repository. Adopting this mechanism for a workspace at all is itself gated by the same rule it states for every goal it produces — see "Authority expansion" below — and nothing about `goal close`'s own risk-conditioned completion predicates changes because of it.

<!-- governs: B-5de7bcba -->
## The two-phase split

The person is present for exactly one phase and absent for the other. That split — not the trigger mechanism itself — is what actually bounds how much interruption this mechanism produces.

| Phase | Who is present | What runs |
| --- | --- | --- |
| 1 — Capture | The person, in the conversation | The request is written down as a short, specific statement (`idea capture --need`) and immediately challenged (`idea evaluate`, or the agent reasoning it through out loud) in that same exchange — not deferred, not yet autonomous. `idea refine` may run more than once here, narrowing the need, outcomes, and constraints. |
| 2 — Drafting | Nobody | `idea to-plan`, then the plan's Concept, Workflows, and Specifications are authored from the agreed capture, through `plan specify`, its final advisor review and bounded repair, and authorized `plan to-goal`/`plan emit`. |

Phase 1 ends only on the person's own explicit go-ahead, which is recorded rather than left as unrecorded conversation — a line in the plan's own Specifications section, in a Review record naming who gave it and when (see "Recording the go-ahead and the review" below). Phase 2 drafts without asking again except for the backstop below, a review that is incomplete or unavailable, remaining findings after the two automatic repair cycles, or certification when a configured reviewer is overridden with `--manual`. These exceptions return the draft and reasons; they never imply authorization for more attempts or for a change of intent.

This preserves the full reasoning pipeline rather than jumping from behavior prose straight to implementation: a request still passes through `idea`, `plan` (concept, then workflows, then specifications), and `goal` — the same three artifacts and the same order any hand-drafted request goes through, automated rather than skipped. No new "behavior" primitive is introduced; the request is classified and routed through these existing artifacts, so nothing collides with the present-tense, post-hoc `.gdd/behaviors/` catalog. Zero questions raised in either phase is a valid outcome, provided the assumptions behind that silence are recorded — on the idea's own assumptions list, or through `decide request` once a goal exists to hold one.

## The nine-`RISK_TRIGGERS` recognition test, in both phases

Escalation is judged by recognizing whether a step matches one of this project's own existing trigger conditions — never by an agent's self-assessed confidence or a severity threshold it sets for itself. The test is the same nine conditions in both phases (`RISK_TRIGGERS` in `lib/transitions.mjs`, the `HUMAN_TRIGGERS`, of which the five below can ask anyone and the other two are labels that ask no one, plus the two `VALIDATOR_TRIGGERS`):

| Set | Conditions | What a match does |
| --- | --- | --- |
| Human-risk markers (5) | `material_intent_change`, `destructive_or_irreversible_effect`, `trust_boundary_or_regulated_data_change`, `breaking_contract_or_high_blast_radius_migration`, `authority_expansion_or_external_commitment` | Apply human-control-policy.md to the selected action: the four reserved markers stop for a person; `material_intent_change` is assessed first and stops only when the assessment finds the outcome or scope changes. |
| `VALIDATOR_TRIGGERS` (2) | `stateful_or_high_consequence_delivery`, `user_facing_interaction_change` | Switches on a deterministic evidence predicate (recovery, accessibility) at goal close. Asks nothing of a person. |

In Phase 1, raise retained selected-action concerns directly in the conversation. In Phase 2, track a newly discovered retained human stop through the backstop below. Recognize all nine risk markers, but distinguish declaration for evidence predicates from authorization to act. A rejected scope-expanding alternative alone is not a human stop. Validator markers need only declaration and evidence in either phase.

This is a recognition test against nine fixed conditions, not a catch-all: for a step that matches none of them and that independent review does not flag, this mechanism does not claim to catch every possible drift. The compounding-assumptions risk that follows from chaining several unescalated, unreviewed inferences is bounded by these two checks, not eliminated by them.

## The backstop: `idea refine --question`, Phase 2 only

If drafting surfaces a `RISK_TRIGGERS` condition Phase 1's conversation did not anticipate, the person is no longer present to ask directly, and no goal exists yet to hold a `decide request` (`decide request` resolves a goal id and refuses `no_active_goal` without one; `goal start --from-plan` itself refuses `plan_not_drafted` before the named plan's Concept, Workflows, and Specifications are all present). This is the one case the backstop exists for: the condition is raised as an open, trackable question on the idea — `idea refine --question "..."` — which runs pre-goal since it needs only the idea, and drafting continues around it. It is never left as prose in the plan document instead; a plan is not evidence, and an un-linked observation a plan-reader might miss is not the same as a tracked, named question on the record. A `VALIDATOR_TRIGGERS` match found here needs only the same declaration described above, regardless of phase, and blocks nothing.

Once plan to-goal or plan emit creates the goal, record scoped decisions for actual retained human stops caught by the backstop before dependent work proceeds. Routine pending requests use the independently assessed all-goal route when implemented, never fabricated decide answer approval. Missing support selects assessment/correction. goal amend --trigger records risk for evidence predicates, not an answer or execution authority. Honor live pending-decision refusals during implementation; do not bypass them.

<!-- governs: B-5de7bcba, B-d61d1e62 -->
## Independent review, and the four reviewer-independence properties

Before a drafted plan is finalized, it gets an independent review pass from a second agent — never the drafting agent itself, and never trusted on the drafting agent's own self-assessment, because a confidently wrong agent cannot reliably self-detect that it is wrong. "Independent" is specified by four properties rather than by naming a product, so the requirement does not rot as models change:

| # | Property |
| --- | --- |
| 1 | Uses the configured advisor ladder in its existing order, without skipping rungs to obtain a different family or vendor. Family diversity is desirable because same-lineage models can share errors; record the actual diversity limitation even when another family is available later in the ladder. |
| 2 | Runs at or above the reasoning tier of `model-assignment-policy.md`. That policy classes `verify` as reasoning work precisely because it decides admissibility; running it on the implementation tier, or in the same pass as the change it judges, defeats constitution rule 7. |
| 3 | Verifies the draft's factual and mechanism claims against the live repository as a stated duty of the review, not a courtesy. |
| 4 | Both the available drafting identity and the actual answering reviewer identity are recorded together; unknown drafting identity is stated explicitly, without claiming established family diversity. |

Use `gdd run --role advisor --plan <plan>` after the completed specifications, in a separate session. This is the qualifying review required by `plan-specify` and `plan-policy.md`, not an additional duplicate pass. Read its structured result rather than inferring completion from provider exit or empty output. Review compares the originating need, selected scope and outcome intent with the draft and the live repository. Findings affecting faithful implementation are readiness findings; optional suggestions are advisory.

Clear findings return to the drafter for repair within confirmed intent, followed by `gdd run --role advisor --plan <plan> --recheck <context-file>` against the changed draft. The context uses the exact complete prior report and named repairs in `command-contract.md`'s closed form. Every prior finding, including resolved history and advisory suggestions, remains explicitly assessed; omission or advisory relabeling never resolves readiness. At most two repair-and-recheck cycles run automatically per drafting request after the initial review. Record each cycle before dispatch; edits, repeated commands and new sessions never reset the allowance. Each further cycle requires an explicit human request for that cycle, with no fixed lifetime limit.

After two automatic cycles, return the draft and remaining findings. An unavailable or incomplete review or recheck returns the draft immediately with its reasons, attempt diagnostics and available findings; no separate automatic retry budget applies, and another attempt needs a human request. Unresolved intent choices return to the person, using `idea refine --question` for a recognized human trigger before a goal exists and the existing decision mechanism afterward. Continue independent drafting around those choices without silently changing intent.

**The degradation exception.** When the answering rung does not establish family or vendor diversity, name the limitation in the plan's prose; if a goal is emitted, carry it as a non-blocking `risk` finding. Preserve configured ladder order even if a different family is available. Diversity limitations do not excuse an incomplete or unavailable assessment: properties 2-4 still apply, including explicit disclosure of unknown drafting identity. Final authority remains human. Recommend ready only with a complete current assessment, every readiness obligation resolved and all repairs independently rechecked; advisory suggestions may remain. Review changes no goal status, event, finding, budget or certification receipt and does not replace independent implementation certification. The later carry-forward risk finding is a separate goal command, not an effect of plan dispatch.

## Recording the go-ahead and the review

Neither the person's go-ahead nor the review's outcome is left as unrecorded conversation or an unchecked claim. Write a readable `### Review record` in Specifications (Verification for a defect-rooted plan): who authorized drafting and when; drafting request and selected scope; reviewed content, originating need and outcome intent with identity/revision when available; available drafting identity; actual reviewer identities and diversity limitations; findings and classifications; repairs and independent recheck dispositions; each cycle's number and automatic or human initiator; completeness, remaining reasons and advisor recommendation. Retain earlier assessments as history and disclose later unreviewed edits. Do not put secrets or production data in it.

The controller does not own or generate this record: `plan-policy.md` reserves only the file name, title, fixed callouts, three section headings and conversion. The record is authored Specifications prose beside Keep/Replace/Amend/Establish and acceptance criteria, not goal evidence or a new canonical status. Advisor readiness is a recommendation, not a conversion gate or approval substitute. Fingerprints do not decide readiness; the human decides whether later edits warrant another review. Existing human authorization and plan approval rules remain in force.

## Authority expansion

Enabling this mechanism for a workspace at all matches `authority_expansion_or_external_commitment` — it widens what the process may do without asking — so it is not a standing default anyone silently opts into. It is adopted the same way any authority-expanding change is: a `decide request`/`decide answer` pair, requiring `--approved-by`, resolved before any goal built under this mechanism starts its own work.

Every goal this mechanism produces carries `authority_expansion_or_external_commitment` in its own risk triggers, regardless of what the specific request itself triggered — this records the standing authorization the adoption decision above already granted, and its live effect is keeping the `independent_review` completion predicate switched on at that goal's close, not asking a fresh question per request. Any additional trigger "The nine-`RISK_TRIGGERS` recognition test" above actually recognized, in either phase, is carried onto the same goal alongside it — never dropped because the decision that resolved it came out in favor of proceeding.

## Past drafting: the autonomous run

This policy stops at goal start. After drafting, outcome-preserving-control.md governs every eligible goal, including those without autonomous grants. Recorded exact choices need current independent support and before/after coverage; selected outcome/safety changes retain human control. Human-agreed four-hour stretches, repository/session overrides, finish-before-pause checkpoints and explicit go-ahead bound continuation. Safety answers resume unused time unless timing is explicitly overridden. Satisfaction stays visible for voluntary named acceptance, while other eligible work may proceed. Plan-drafting adoption and existing grant history are not substitutes for this assessed runtime authority.
