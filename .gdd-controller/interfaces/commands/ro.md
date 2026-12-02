---
name: ro
description: Orient in a GDD repo: status, next action, queue, outcomes, behaviors, plans, ideas, releases, bugs, cost, audit reports, preflight checks, or launch the GDD app. Use for read views, help, and admin or reconcile routing.
summary: Orient in GDD state, inspect views, launch the app, or route admin and reconcile commands.
argument_hint: "[status|next|queue|app|outcomes|behaviors|ideas|plans|goals|bugs|cost|report|reconcile]"
display_name: GDD Orient
short_description: Orient in GDD status, next action, views, and app
default_prompt: Show GDD status and next action, or route to the requested view or app.
---
<!-- Process designer: Rodney Willis -->
<!-- governs: B-782a46ed -->
# Orient and inspect GDD state

Start by reading repository state without mutating anything:

```bash
./gdd status
./gdd next --json
./gdd queue
./gdd <cmd> --help
./gdd app
```

- **Status & next action**: `./gdd status` (`--full` for rows, `--goal <id>` for another goal) summarizes outcomes, status, risk, criteria, constraints, work, findings, decisions, and `governing_behaviors`. `./gdd next --json` selects the single next bounded action; hand off to `/ro-run` to execute the loop. `./gdd queue` names the next runnable goal or granted plan without mutating state. `./gdd audit --goal <goal-id>` checks completion predicates without closing. `./gdd <cmd> --help` prints flags and contract details for any command.
- **Launch the GDD app**: start `./gdd app` (add `--no-open` when only the URL is wanted, or `--port <n>` when choosing a port) in the background from the repository root. It prints `{"ok":true,"url":"...","workspace":"..."}`; return `url` as a clickable link (if another workspace holds the port, it exits `3`; use `--port <n>`). State changes in the app still pass through the controller after explicit human confirmation.

## Readable projections

Each goal and idea carries a readable projection beside its snapshots — `goal.md` beside `goal.json`, `idea.md` beside `idea.json` — that the controller rewrites on every state change. Read one when a person needs to see the state; cite `goal.json`, `graph.json`, or `idea.json` when correctness is at stake. Never edit a projection: it is generated output, the next command overwrites it, and an edited one misstates the state beside it. `gdd render` rebuilds them from stored state.

## Read views and dashboard formatting

Inspect portfolio and catalog views read-only:

- `./gdd ideas [--history]`, `./gdd plans [--history]`, `./gdd goals [--history]`, `./gdd releases`, `./gdd dashboard`
- `./gdd outcomes`, `./gdd areas`, `./gdd behaviors --applies-to <path>` (or `--behavior B-…`), `./gdd bugs`, `./gdd envelope show [--goal <id>]`
- `./gdd cost [--goal <id>]`, `./gdd prices`, `./gdd report --goal <fragment> | --release <id>`, `./gdd report --since <T> [--until <T>] [--all-events]` (see `./gdd <cmd> --help` for filters and output formats)

<!-- governs: B-6a727fff, B-b1369d3a -->
When rendering `./gdd dashboard`, remember the controller returns `peels`, not a top-level `goals` array. Each idea, each plan, and each goal gets its own line. The second line is prefixed with `-> `. The third line is prefixed with three spaces then `-> `. End each `IDEA:` and `PLAN:` line with `<br>` and write the three-space `GOAL:` prefix as `&nbsp;&nbsp;&nbsp;-> ` so GitHub-flavored Markdown preserves the line breaks and indentation:

```text
IDEA: Improve progress reporting (IDEA-2026-10-progress-reporting)<br>
-> PLAN: Clear progress reports (.gdd/plans/2026-10-clear-progress-reports.md)<br>
&nbsp;&nbsp;&nbsp;-> GOAL: Explain current progress (GOAL-2026-10-explain-progress)
```

<!-- governs: B-8e1c07cf -->
Labels are `IDEA: <title> (<id>)`, `PLAN: <title> (<plan path>)`, `GOAL: <title> (<id>)`. Use the current title from the item's own record; if unavailable, use `Description unavailable (<exact identifier>)` and explain the known missing context. Escape labels as literal Markdown text; retain exact identifiers and link targets. A goal hanging directly under an idea uses `-> GOAL:`; a `kind: "plan"` or `kind: "goal"` peel starts at column 0. When `tags` is non-empty, append ` [<tag>, <tag>]` after the `IDEA:` identifier. Preserve peel order and show `goal.json` status (`peel.status`) on the `GOAL:` line.

<!-- governs: B-6b537e2e, B-46097f8e -->
Under each `GOAL:` with non-empty `tasks`, render a GitHub-flavored Markdown table at the left margin (`Work item` with `tasks[].title (tasks[].id)`, `Horizon`, `Status`), preserving `tasks` array order and only the controller status labels (`Not Started`, `In Progress`, `Code Complete`, `In Testing`, `Verified`, `Blocked`). Style the **Status** cell and the `GOAL:` status token (color if supported, else bold like `**Verified**`, else plain text) without inventing labels or emojis. If `peels` is empty, report `No open ideas, and no unlinked plans or goals.`

## Outcomes, areas, envelopes, and usage routing

`.gdd/outcomes/` states what the product does for its users — one present-tense outcome per record, filed under a functional area a person confirmed (`gdd outcomes`, `gdd areas`). Outcomes are the purpose; behaviors are the technical rules that support them. Define outcomes as early as possible — an idea's desired outcomes, a plan's `### Outcome delta` — so intent stays human. A goal names the outcomes it delivers or changes (`--outcome-id`), or declares itself `--technical` with a reason. An outcome discovered during implementation is proposed with `outcome propose --goal` and counts only once a person confirms it: `goal accept` refuses `outcome_unreviewed` until each is confirmed, restated, or rejected. Areas and outcomes are confirmed with `--approved-by`, never by an autonomous grant. See `.gdd-controller/controller/outcome-rules.md`.

Human-confirmed catalog and configuration commands (inspect `./gdd <cmd> --help` before running):

- `./gdd outcome propose --statement "<present tense>" --area <area-id> [--goal <goal-id>]`, `./gdd outcome confirm|reject`, `./gdd area propose`, `./gdd envelope set`
- `./gdd behavior acknowledge --behavior <B-id>` (when a person verified a stale behavior still holds) or `./gdd behavior backfill` (bulk capture under `.gdd-controller/controller/behavior-capture-guide.md`)
- `./gdd usage read`, `./gdd usage record`, `./gdd usage backfill`, and `./gdd prices` for token and cost accounting

<!-- governs: B-4a415a3b, B-2d94f13b -->
## Merge conflict reconciliation

After a conflicted merge leaves markers (`<<<<<<<`, `=======`, `>>>>>>>`) in `.gdd/`:

- Run `./gdd reconcile --all [--dry-run]` first: auto-merges strictly additive behavior/outcome metadata, replayable `behavior amend` goal-journal restatement tails (including colliding sequential `EVT-*` IDs), and single-session `merge=union` or clock-conservative autonomous continuation replays without `--approved-by`. Rejects `--approved-by` and `--select-from` (`unknown_flag`). Substantive conflicts, `goal.json`/`graph.json`-only conflicts, conflicted working-tree `session.json`, and malformed JSON are left untouched and exit `1` with `reconcile_needs_selection` and exact per-file recovery commands (`nothing_to_reconcile: true` exits `0` when clean).
- For per-file substantive conflicts, use `./gdd behavior reconcile --behavior <B-id>`, `./gdd outcome reconcile --outcome <O-id>`, or `./gdd goal reconcile --goal <G-id>` with `[--select-from ours|theirs|LABEL] [--approved-by WHO] [--dry-run]`. Malformed conflict markers or unparseable JSON refuse `state_file_conflicted` without modifying disk; no conflict markers refuses `*_reconcile_not_needed` or `unreadable_state`; substantive divergence refuses `*_history_forked` without human `--approved-by` distinct from `--actor`; additive-only metadata divergence merges cleanly without `--approved-by` and re-renders affected `goal.md` files.
