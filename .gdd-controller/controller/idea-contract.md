<!-- Process designer: Rodney Willis -->
# Idea Discovery Contract

An idea is a durable remainder: a need whose valuable outcome is not yet fully peeled into plans and goals. Capture is cheap. Commitment is not.

Canonical state is `.gdd/ideas/IDEA-2026-08-onboarding-drop-off/idea.json` plus append-only `events.jsonl`. `--idea` takes any fragment that matches a single one. Ideas do not have work graphs, completion evidence, branches, or completion predicates.

A workspace may store ideas on a dedicated git ref per idea. Opt in with `idea migrate-storage`; see `ref-storage-policy.md`.

Idea snapshots written by the previous join layer (`status: promoted`, `promoted_goal_ids`) are not valid here. `idea migrate-shape` rewrites them in place: `promoted` becomes `open`, `promoted_goal_ids` becomes `goal_ids`, and `plan_ids` is filled from the plan documents that name the idea. Goals, behaviors, and plan documents do not need that command.

## Principles

1. Capture requires only a title and a short statement of need.
2. `capture`, `pressure-test`, and `refine` are repeatable operations, not ordered phases or gates. Specification lives on the plan, not on the idea.
3. Claims are assessed as `supported`, `uncertain`, or `contradicted`; do not manufacture a composite score.
4. Evaluation records cited signals, assumptions, open questions, and a non-binding recommendation: `continue`, `refine`, `park`, or `discard`.
5. Lifecycle status is only `open`, `parked`, or `discarded`. Parking and discarding require explicit human intent; a parked idea may be reopened. Emitting a plan or a goal does **not** change status: the idea is the remainder, and it stays `open` while it is still worth peeling.
6. An idea leaves a slice of itself by a command that names the destination. `idea to-plan` peels a stream. `idea to-goal` peels a goal when the contract is already derivable. Either may be called many times. A completed evaluation or plan is never a prerequisite.
7. One idea may produce many plans and many goals. Record every plan path in `plan_ids` and every goal ID in `goal_ids`. Parking the idea stops further peeling and writes `Disposition: Parked` on linked plans that are still in flight; in-flight goals are untouched.
8. A title is a label and an identifier is a name; both can change. `idea refine --title` sets the title of an open idea at any time and does not bump the revision. `idea rename --slug <words>` gives an open idea a new identifier — the month it was captured in, a new slug by the capture rule — only while `plan_ids` and `goal_ids` are empty; afterwards plans and goals point at the identifier and it is settled (`idea_peeled`). It refuses `idea_not_open`, `unreadable_state` (a `plan_ids` or `goal_ids` that is not an array, with `{ idea_id, field }`), `idea_peeled`, `invalid_value`, `no_change` and `duplicate_idea`, in that order. A rename back to one of the idea's own former identifiers is a rename, not `duplicate_idea`: that identifier leaves `former_ids` and the current one is appended; a target held by another idea still refuses `duplicate_idea`. The new identifier is written before the old is removed, `idea.renamed` is appended to the unchanged event log, and the old identifier is kept in `former_ids`. Every `--idea` matches former identifiers too and answers with the current one, a fragment matching only one idea's old and new names is that idea, and a name held as a former identifier is never minted again by `idea capture` or `idea rename`. A `former_ids` that is not a list of unique idea identifiers is `unreadable_state`.
9. Flexible entry is intact. `goal start` with no idea is correct for a bug fix. A plan is a default, not a gate.
10. A tag is a label for people, and nothing in the process reads it: no predicate, priority, `next` selection or gate depends on one. Tags go on ideas only, not plans or goals. `idea capture --tag <tag>` and `idea refine --tag <tag> / --untag <tag>` (each repeatable) set them; neither needs `--approved-by`. ASCII upper case is lowered and nothing else is transformed or trimmed; the result must match `^[a-z0-9](?:-?[a-z0-9])*$` and be 1 to 50 characters, else `invalid_value` naming the flag, the value as given and the rule. An idea carries at most 10 distinct tags, kept in the order first added; a command that would leave more refuses `invalid_value` naming the limit. A refused command writes nothing for any flag. Adding a tag the idea already carries adds nothing (alone it refuses `no_change`); `--untag` of a tag the idea does not carry refuses `unknown_tag` with the tags it does carry; the same tag in `--tag` and `--untag` refuses `invalid_value`. `idea.json` stores `tags` only when there is at least one — removing the last deletes the field — so an idea captured before tags needs no migration. Tagging is not a material change: it bumps no revision and stales no evaluation. `idea.refined` carries `tags_added` and `tags_removed`, and `changes` lists `+tag <tag>` / `-tag <tag>`. A parked or discarded idea keeps its tags; changing them follows the refine rule (`idea_not_open`, `idea_discarded`).

## Pressure-test dimensions

Evaluate only applicable dimensions: problem evidence, beneficiary value, severity or frequency, cost of inaction, existing alternatives, strategic fit, feasibility, risk, reversibility, and outcome measurability. Make missing evidence and disconfirming evidence visible.

## Promotion mapping

Each emitted goal follows `goal-start` identity, schema, event, and activation rules, then records provenance:

| Idea material | Goal representation |
| --- | --- |
| Desired outcome | Goal outcome |
| Measurable results | Success criteria |
| Boundaries | Scope and constraints |
| Risks | Risk level and triggers |
| Origin | `origin.idea_id` (and `origin.plan` when the goal came through a plan) |

Idea signals and evaluations justify pursuing work; they are not goal completion evidence and must never create passing `evidence` nodes. Append `idea.goal-created` after the goal files have been verified, and append the new goal ID to `goal_ids` without deleting prior ones. The idea stays `open`.

## Portfolio projection

The idea portfolio is read-only. For each idea show ID, title, tags, lifecycle, confidence, next action, linked plans, and child goals with their live status (or `not_in_this_checkout`). `ideas --tag <tag>` (repeatable) lists only ideas carrying every tag named; `--history` widens it to parked and discarded as usual. A tag no idea carries returns an empty list, not a refusal; a value that is not a valid tag refuses `invalid_value`, and `--tag` beside `--idea` refuses `invalid_value`. Each portfolio row, each idea peel in `dashboard`, and the `> Tags:` line of `idea.md` carry the idea's tags (`—` in `idea.md` when it has none); a stored `tags` value the schema does not admit reads as no tags there and is reported by `audit`. Confidence is `High` when all latest applicable evaluation dimensions are supported, `Low` when any is contradicted, `Medium` when evaluated with remaining uncertainty, and `Unassessed` when no evaluation exists. The next action is `Pressure-test`, `Refine`, `Plan`, `Reopen`, or `None`. `Plan` names the default route, not the only one — `idea to-goal` remains correct for an idea whose next slice is already clear. `Specify` is not an idea action.
