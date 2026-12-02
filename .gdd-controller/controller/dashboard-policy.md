<!-- Process designer: Rodney Willis -->
# Development Dashboard Policy

The development dashboard is a read-only projection. It never stores a second task status and never mutates `.gdd` state.

`gdd dashboard` returns **peels**: open ideas nested into their plans and goals, then plans and goals whose parent idea is not open. `dashboardForGoal` is the per-goal work-item list embedded under each goal in that tree. List commands (`ideas`, `plans`, `goals`) are compact tables and do not carry these work-item rows.

## Peel scope

- Open ideas only. Parked and discarded ideas are not roots.
- An idea's plans are its `plan_ids` unioned with plan documents whose `> Idea:` callout names it.
- A goal with `origin.plan` hangs under that plan. A goal with an open parent idea and no plan hangs directly under the idea. A goal must not appear twice; prefer plan nesting.
- Plans and goals whose parent idea is missing, parked, or discarded — or which never had an idea — are unlinked roots (`kind: "plan"` or `kind: "goal"`).
- Every child of a listed idea is included, including terminal goals. `--history` is not a dashboard flag.
- `--goal` restricts the result to the single peel that contains that goal.
- Roots sort as open-idea peels, then unlinked plans, then unlinked goals, each group by identifier.

## Per-goal tasks (`dashboardForGoal`)

- Include every `work_item` unless `attributes.dashboard` is explicitly `false`. This opt-out is reserved for small internal steps that are not major development tasks.
- For each success criterion without a visible satisfying work item, include a provisional criterion row. This keeps future work visible before decomposition.
- Each row has a horizon: `Past` for `Verified`, `Future` for `Not Started`, and `Present` for every other status.
- The goal peel's `status` is `goal.json` status. Its `rollup` is the work-item roll-up below. Skills show `status` on the `GOAL:` line.

## Task statuses

The only dashboard task statuses are:

| Status | Deterministic meaning |
| --- | --- |
| `Not Started` | Work is proposed, ready, or pending and has no linked source change; or the row is an uncovered criterion. |
| `In Progress` | Work is active or has a linked source change, but implementation is not terminal. |
| `Code Complete` | Implementation is terminal and no test node or test evidence exists. |
| `In Testing` | Implementation is terminal and testing exists, but testing is active, incomplete, stale, invalidated, or failing. |
| `Verified` | Implementation is terminal and every linked test has current admissible passing evidence; direct current passing test evidence is sufficient when no formal test node exists. |
| `Blocked` | The task is blocked, failed, or invalidated, or an unresolved blocking finding affects it. |

Current evidence must be `verified`, admissible, connected to its subject by `verifies`, and fingerprint the subject's current attributes. Historical or stale evidence does not count.

## Goal roll-up

`Blocked` takes precedence. A goal is `Not Started` when every row is not started and `Verified` when every row is verified. It is `In Testing` when every row is code complete, in testing, or verified and at least one is in testing. It is `Code Complete` when every row is code complete or verified and at least one is code complete. Every other mixed or active state is `In Progress`.

## Presentation

<!-- governs: B-6a727fff -->
Render peels as stacked lines: each idea, plan, and goal on its own line. The second line is prefixed with `-> `; the third line is prefixed with three spaces then `-> `. Markdown must not join those lines into one paragraph, and the three-space GOAL prefix must still show. Sibling plans share the idea; sibling goals share the plan. Unlinked roots omit the `IDEA:` line and start at the left edge with no indent. Skills show `goal.json` status on the `GOAL:` line, not the work-item roll-up.

<!-- governs: B-8e1c07cf -->
Labels show the item's own current title before its exact identifier in parentheses: `IDEA: <title> (<id>)`, `PLAN: <title> (<plan path>)`, `GOAL: <title> (<id>)`. If the description is unavailable, show `Description unavailable (<exact identifier>)` and explain the known source or missing context without inventing a label. Render labels as escaped literal text and preserve exact identifiers and link targets.

<!-- governs: B-6b537e2e -->
Under each `GOAL:` that has tasks, render a Markdown table with columns Work item, Horizon, and Status taken from `tasks[]`. Work item combines the full `title` followed by the exact `id` in parentheses, using the same missing-description fallback and literal-text escaping as peel labels. The preceding goal label identifies the owner of local work identifiers. Do not list work items as indented Task / Horizon / Status lines. Preserve task order. Work-item tables stay at the left margin so Markdown still parses them; they do not take arrows. If `tasks` is empty, print the `GOAL:` line and omit the table.

<!-- governs: B-46097f8e -->
Style the work-item Status cell and the status token on the `GOAL:` line: color if the display can, else bold, else plain text. Do not invent status labels.

Do not print graph internals or evidence details unless the user asks or a malformed state prevents classification. An empty peel list is `No open ideas, and no unlinked plans or goals.` The controller does not print ASCII, color, or a table; `gdd dashboard` stdout stays JSON.
