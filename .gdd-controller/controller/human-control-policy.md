<!-- Process designer: Rodney Willis -->
# Human Control Policy

This document specifies outcome-preserving control as ratified by GOAL-2026-10-minimize-escalations-to-a-human. Every command and route it describes is implemented in the controller. Use live help for exact flags, honor controller refusals, and never substitute an agent-authored `--approved-by`. See [Outcome-preserving control](outcome-preserving-control.md) for authority, timing and migration.

Four triggers go straight to a person: destructive_or_irreversible_effect, trust_boundary_or_regulated_data_change, breaking_contract_or_high_blast_radius_migration and authority_expansion_or_external_commitment. `gdd contract` prints them with the act-alone and independent-assessment lists, the table every instruction surface carries. A supported exact waiver still cannot remove mandatory delivery or required repair; missing support selects correction or assessment, never a person.

A command run inside a rung `gdd run` launched refuses `--approved-by` equal to `--actor` after trimming and case-folding (`self_approval_refused`), writes nothing and says a person must be named; a person running a command under their own name outside a rung may still approve it.

Human-stop recognition evaluates the selected action and its actual delivery consequences, not discarded alternatives or labels alone.

<!-- governs: B-84181f2e -->
| Trigger | Retained stop condition |
| --- | --- |
| material_intent_change | Changes delivered outcomes or adds scope outside them. Tightening/loosening a criterion alone routes to independent coverage assessment. |
| destructive_or_irreversible_effect | Destructive or practically irreversible effects; recovery evidence and actual human authority remain required. |
| trust_boundary_or_regulated_data_change | Changes authentication, authorization, secrets, isolation or regulated/personal-data handling. |
| breaking_contract_or_high_blast_radius_migration | An unplanned or unexpected consumer break/migration. Planned breaks require existing authorization covering their consequences. |
| authority_expansion_or_external_commitment | Delivers more or less than authorized outcomes or crosses a separately reserved external-action boundary. No merge/deploy/publish authority is inferred. |

Further risk markers remain recognized as labels that ask no one, including stateful_or_high_consequence_delivery and user_facing_interaction_change, which switch on recovery/accessibility evidence and ask no human question themselves. Add discovered markers or raise risk promptly; the purely tightening route still needs only an actor. Lowering risk and reopening completed work retain human authority and existing terminal protections.

## Agent resolutions on every goal

Every eligible goal may record independently supported outcome-preserving choices without an autonomous grant. The exact proposal/assessment/resolution/application contract is in outcome-preserving-control.md. A current positive advisor assessment, bound to immutable payload and semantic basis, authorizes only that action. Generic evidence, unchanged outcome wording, an old grant or a chosen label does not. Record by: agent and actor, never approved_by. Actual human answers retain their actual named person and choice.

<!-- governs: B-57516520 -->
Each disputed ignore keeps its own accept-the-ignore or require-a-fix choice, both explanations and evidence. Select supported agent resolution, focused correction/assessment or a retained human stop for each disposition. Present retained human disagreements together with separate choices; unanswered human requests stay pending. decide answer records only an actual human choice. A coder ignore proposal is not independent support.

A scoped resolution settles only its named ignore, never unrelated failures or repairs. A mixed result stays FAIL. Only the last settled ignore on a complete current assessment with no outstanding obligation can finalize one single-use PASS receipt; its 30-minute window begins at finalization and replay cannot refresh it. Changed code/promises or relevant agent/human resolution provenance stale support. A require-a-fix choice creates linked required work without a verdict or reviewer invocation. Regression evidence and explicit independent reassessment discharge it; ignoring the source finding cannot.

Same-meaning corrections retain goal amend --correct/--from-round, authenticated exact wording and stale checks, with no approver or agent resolution. Meaning-changing suggestions take the assessed proposal route when delivery is preserved, otherwise the retained human route; not every criterion change automatically changes the outcome. Both old/new coverage and materially invalidated evidence remain visible in Before you accept.

Spent risk-based round budgets remain history and no longer force a human decision. Continue outcome-preserving repair/review with current independent PASS still required. At its interval a coordinating session finishes an admitted action, stops new dispatch, writes its continuation report with the decision digest/full-record link, then runs `session continue` and keeps working while no decision, round cap or safety stop waits on a person; the interval is a reporting point, not a fixed ceiling, and only a retained safety or human stop waits for an actual go-ahead. Safety answers resume unused time unless a person explicitly grants a fresh interval. Silence, report replay and selecting another goal authorize nothing.

## Reserved human actions

Acceptance, cancellation/refusal, outcome/area confirmation and changes, plan approval/slice disposition, envelope changes, model/provider/certification configuration, standing external grants, test-path settings and prices remain human-owned. Satisfied goals are voluntarily acceptable; do not prompt immediate acceptance or block other eligible work solely for it. If the person chooses acceptance, print the whole Before you accept list before asking. goal accept still requires approved-by and retains optional reviewed digest protection.

<!-- governs: B-c78cb957 -->
A provider's inclusion in `.gdd/models.json` is implicit authorization to send that provider the data needed for requested work. Do not request separate provider-transmission permission. Follow the existing role, ladder, rotation, and fallback rules when selecting a model; inclusion does not change model selection. Explicit user instructions restricting a provider or the data sent take precedence.

## Pre-authorization

A repeated action does not need a repeated decision. Bounded pre-authorization is recorded in the goal contract, in `authority.preauthorized_actions`, and an action inside its stated envelope proceeds autonomously. Materially changed facts, or an action outside the envelope, require a new decision.

```bash
node .gdd-controller/gdd.mjs goal preauthorize \
  --action merge_pull_request \
  --environment "this repository, pull requests targeting main" \
  --limit "every required check green" \
  --limit "no change to branch rulesets or workflow files" \
  --recovery "git revert the merge commit" \
  --observability "the gdd-process job runs on main after every merge" \
  --approved-by "<the person granting this>"
```

The envelope is not decoration. `--environment`, `--limit`, `--recovery`, and `--observability` are all required, because a grant with no boundary, no way back, and nothing watching is not a bounded pre-authorization — it is an unbounded one, which this policy does not permit. `--approved-by` must name the person who granted it; the model driving the CLI cannot grant itself authority.

Before taking a pre-authorized action, ask rather than assume:

```bash
node .gdd-controller/gdd.mjs authorizations --action merge_pull_request
```

It answers `ok: true` with the grant, or `ok: false` with `not_preauthorized`. A grant covers exactly the action string it names — `merge_pull_request` does not imply `force_push` or `deploy_to_production`. One active grant per action; granting a second requires revoking the first, so the envelope in force is never ambiguous.

Revoking narrows authority, so it needs only an actor and a reason:

```bash
node .gdd-controller/gdd.mjs goal revoke-authorization --authorization PAU-0001 --reason "<why>"
```

Revocation is recorded, not erased: the grant keeps its `revoked_at`, `revoked_by`, and reason, and the event stream holds both the grant and its withdrawal.

`goal repair-authority --approved-by WHO` exists for entries that are not grants at all — state written before this command surface existed, or by a hand edit. It discards them and writes each discarded value verbatim into the event, so a goal can be made schema-valid again without inventing an authorization nobody gave.


A pre-authorization covers only its bounded external action and never impersonates a human answer or supplies an assessment. Retained human commands still require the actual named person. An autonomous grant remains recorded history; it is not required for the new assessed all-goal route and cannot bypass retained stops. Existing grant-based command forms are transitional live routes until implementation replaces their authority checks; honor controller refusals.

--dry-run excuses an absent approver only where the live command supports it, writes no state and initializes no timing. A supplied name is validated normally. No preview grants execution authority.

Legacy AUT grant claims do not authorize goal promise amendments, finding waivers or behavior retirements. Agent promise changes use only current independently supported exact proposal application in an agreed live session; chose/rejected/autonomous-reason alone refuses assessment_required. Actual human approval and certified same-meaning wording keep their separate routes. Direct worker/reviewer dispatch enforces retained selected consequences for the goal or its scoped dependent subjects, preserving unrelated scoped work and focused correction/assessment.
