<!-- Process designer: Rodney Willis -->
<!-- governs: B-b04dbc21 -->
# Goal-Driven Development Process Guide

GDD turns an emerging need into an optional discovery loop, then an outcome into a durable loop of bounded work and current evidence. It has no universal phase sequence and no G1–G7 gates.

To add this process to another repository, run `gdd package` in the process-source checkout and `gdd install --target /path/to/repo`, or unzip `dist/GDD.zip` and run `gdd init`. The teaching deck is `docs/using-gdd.html`. Details are in [INSTALL.md](INSTALL.md).

## Mental model

1. If the outcome is still unclear, capture and iterate an idea until a useful goal contract can be derived.
2. If it needs working out in writing first, draft a plan — concept, then workflows, then specifications — and convert it when it is settled.
3. Start a goal with a measurable outcome and at least one success criterion.
4. Ask the loop skills for the next action.
5. Use the indicated capability or deterministic tool for one bounded operation.
6. Record the result as graph state and evidence.
7. Repeat until the independent completion audit passes.

The loop may call clarification, architecture, design, planning, implementation, verification, delivery, operations, or documentation more than once and in any order.

## Quick start

Ask the assistant: “Create a medium-risk goal titled ‘Resume interrupted runs’. The outcome is that interrupted runs resume without lost or duplicated work. Success means a stopped run resumes from durable state and replayed operations do not duplicate side effects.”

The `goal-start` skill derives the contract and runs `gdd goal start`, which writes the contract and graph. Then ask “What is the goal status?” or “Continue the goal” to invoke the loop skills.

Every state change goes through the controller, `node .gdd-controller/gdd.mjs <command>`. The skills decide which command to run and supply the content; identifiers, transitions, fingerprints, schema conformance, and idempotency are decided by code, so the same request produces the same state change every time. See `controller/command-contract.md`. You can run the commands directly — the skills are a convenience, not a gate.

The same commands reach Claude Code, Codex, pi, Grok Build, and Antigravity as skills, Claude Code as slash commands, and GitHub Copilot as prompts, alongside agent role definitions across their client agent directories. All seven command/instruction surfaces and five agent surfaces are generated from `interfaces/` and `agents/` by `gdd surfaces build`, so a client sees no instruction the others do not; in `process_source` checkouts, `surfaces build` and `surfaces check` also maintain the generated counts and command tables inside `.gdd-controller/README.md` and `.gdd-controller/controller/command-contract.md`; see `controller/interface-policy.md`.

Canonical project state is written beneath `.gdd/`, alongside `.gdd/plans/`, which holds the plan documents a person edits by hand. Every goal and idea also carries a `goal.md` or `idea.md` beside its snapshots — a readable projection the controller rewrites on each change, so the state can be read without parsing JSON. Projections are output: nothing reads them back, and `gdd render` rebuilds them all from stored state. One goal maps to one branch by default; `goal-start` records the expected branch but does not create or switch branches unless an adapter explicitly does so.

A goal, idea, or release is named for the month it was created and what it is about — `GOAL-2026-08-ship-the-rate-limiter`, on branch `goal/goal-2026-08-ship-the-rate-limiter`. Nothing is counted, so two people working on two branches never mint the same identifier and merging never renumbers anything; a genuine clash, meaning the same name in the same month, is refused at creation instead. Pass `--slug` when the title would read badly as an identifier. Anywhere an identifier is expected, any fragment that matches a single one will do: `--goal rate-limiter`.

## Daily loop

### Idea discovery

- `idea-capture` records a need or opportunity with minimal required context.
- `idea-pressure-test` evaluates claims, value, alternatives, feasibility, and risk without a numeric score.
- `idea-refine` revises content or explicitly parks, discards, or reopens an idea (`idea park|discard|reopen`).
- `idea-rename` gives a captured idea a new identifier before any plan or goal points at it, keeping the old id as a redirect.
- `idea-to-plan` peels a stream plan from the idea. `idea-to-goal` peels a goal directly only for a defect-rooted fix (`--from-defect`). Both may run many times; the idea stays `open` as the remainder.
- `ideas` shows the remainder portfolio, linked plans, child-goal status, and recommended next actions.
- `idea-migrate-storage` moves a workspace's ideas onto a dedicated git ref per idea, once, so an idea survives even when the branch that captured it does not. See `controller/ref-storage-policy.md`.
- `idea-migrate-shape` rewrites idea snapshots written by the previous join layer (`promoted`, `promoted_goal_ids`) into the remainder shape this controller validates.

These operations may repeat in any order. Nothing requires a completed discovery sequence. Parking an idea stops further peeling and marks linked in-flight plans; it does not cancel goals.

### Planning

- `plan-new` starts a plan document under `.gdd/plans/` from a name and concept, or from defects (`--defect`). From a captured idea it is `idea-to-plan`.
- `plan-to-prototype` (`plan prototype`) scaffolds the interactive prototype a plan is specified from.
- `plan-specify` moves a plan whose workflows are settled into its specifications, and binds Keep (`--preserves`) and Replace (`--retires`) behaviors.
- `plan-approve` (`plan approve`) records a person's go-ahead on a specified (or converted) plan for autonomous runs; `plan-ready` (`plan ready` / `plan unready`) grants or withdraws a ready-to-emit slice snapshot, and `plan slice` records slice defer/drop/undrop decisions.
- `plan-to-goal` is the 1:1 convert. `plan-emit` peels one goal (or all remaining slices with `--all`) and leaves the plan alive. `plan-close` finishes a stream. `plan-drop` abandons an unconverted plan.
- `plans` lists the plan documents, their status, disposition, and how far each is drafted.

A plan is a markdown working document with three levels of specificity — concept, workflows, specifications (or Diagnosis, Fix, Verification for defect plans) — that people edit directly; it is not canonical state, not a phase gate, and not evidence. It is the ordinary route from an idea to a goal, and skippable with `idea-to-goal --from-defect` for defect fixes. See `controller/plan-policy.md`.

### Outcomes and areas

- `outcomes` and `areas` list what the product does for its users, grouped by confirmed functional area.
- `area-propose` proposes, confirms, renames, or merges functional areas (`area propose|confirm|rename|merge`).
- `outcome-propose` and `outcome-confirm` propose mid-flight outcomes and confirm, restate, amend, reject, retire, or seed outcomes (`outcome propose|confirm|amend|reject|retire|seed|reconcile`).

### Goal execution

- `goal-start` creates and activates a canonical goal.
- `goal-status`, `handoff`, `queue`, and `preflight` inspect active goal state, session handoffs, runnable order, and deterministic close/release blockers without running tests or reviewers.
- `dashboard` shows the peel tree of open ideas into plans, goals, and work items.
- `goal-run` repeatedly selects and performs bounded work.
- `release-run` drives every non-satisfied goal in a release or batch to completion, one goal per git worktree, merging serially as each one closes.
- `goal-add-work` adds work with provenance and graph relationships; `goal-amend` updates criteria, constraints, input forms, or applies assessed/certified corrections.
- `goal-record-evidence` records pass/fail observations and fingerprints.
- `goal-finding` adds, resolves, ignores, carries, or waives findings.
- `goal-invalidate` marks a changed premise and dependent conclusions stale (`invalidate` / `revalidate`).
- `goal-decide` requests or records decisions; outcome-preserving decisions settle through `decide propose`, `proposal assess`, `decide resolve`, and `goal amend --decision --proposal` under `controller/outcome-preserving-control.md`, while reserved human decisions record `--approved-by` via `decide answer`.
- `goal-grant` and `goal-preauthorize` grant goal autonomy from an approved plan or bound repeated external actions (`authorizations`, `goal revoke-authorization`).
- `goal-pause`, `goal-resume`, `goal-cancel`, `goal checkout`, `goal claim`, and `goal land` manage execution, worktrees, machine claims, and integration landing without discarding history.
- `goal-close` runs the deterministic validator and records `satisfied` or explicitly accepted completion (`goal accept`).
- `goal-release` creates, grows, orders, verifies, readies, deploys, lands, and accepts groupings of goals (`releases`, `release create|add-goal|order|status|verify|ready|deploy|land|accept|cancel`).
- `cost`, `prices`, `usage record|read|backfill`, and `report` track time/token cost and produce audit reports.
- `goal-migrate-legacy` dry-runs and performs the one-time legacy conversion.

### Bug tracking

- Application bugs are claims that a recorded behavior is false — never filed against whichever goal happens to be active, and never mutating the goal that originally established the behavior:
  - When a recorded behavior covers the area and is falsified, file against it with `behavior report-defect --behavior B-… --report "…"`.
  - When no recorded behavior covers the area yet, capture what the application actually does today with `behavior capture --statement "…" --defect "…"`.
  - When the application never claimed the capability at all, it is new functionality rather than a bug: capture it as an idea (`idea capture`).
  - When a non-blocking finding already open on an active goal falsifies a recorded behavior, carry it out to that behavior with `finding carry --node FIND-… --to-behavior B-…` (blocking findings cannot be carried and stay on the goal that raised them).
- `bugs` shows every goal's open and closed findings, every active behavior currently carrying a `.defect` (with tri-state `claimed`: `true`, `false`, or `null` unknown), open behavior conflicts, open `behavior_regression` counts, and `structural_debt` findings in one portfolio view.
- `bug-bash` gathers unclaimed `.defect`-carrying behaviors (`claimed: false`), diagnoses and slices them into defect-rooted plans (`plan new --defect`), and drives the batch (`release create --kind batch`) through `release-run`.
- `gdd bug report` (CLI command, distinct from `/bug-report` above) submits a locally secret-scrubbed defect report about the GDD process itself (controller, policies, skills, or generated instructions) out of the box with zero key setup (anonymous rate-limited intake; `--dry-run` previews locally), while optional `GDD_BUG_API_KEY` or `~/.config/gdd/config.json` enables customer-attributed tracking (`gdd-bugs@agentmail.to` remains fallback).

A bug in the application is not a fourth kind of state. It lives as a `.defect` on the behavior it falsifies, a goal `finding`, or an `idea` when no capability was claimed.

### Behaviors

- `behavior-capture` records what the application now does after implementation lands, linked to the outcome it supports (`--supports`) or protects (`--plumbing-protects`) and the code paths it applies to (`--applies-to`).
- `behaviors` shows the catalog, scoped by `--applies-to <path>`, `--outcome`, `--status`, `--goal`, or `--behavior` (`--group` is deprecated and refuses `group_deprecated`).
- `behavior-amend` corrects a record whose statement, outcome link, paths, or defect state changed — without needing a goal unless correcting as part of a goal (`--goal`).
- `behavior-report-conflict` records open contradictions or duplicates across two behaviors (`--goal` holds the reporting goal open until resolved), `behavior-acknowledge` re-anchors stale behavior stamps, and `behavior reconcile` resolves git-conflicted behavior files.
- `behavior-remove` retires a behavior the application no longer has, with an approver and a reason.
- `behavior-backfill` sweeps one area of an existing codebase so the catalog covers what was built before GDD was adopted; `anchors propose` and `reuse propose` assist with anchoring and reuse searches.

Behaviors record accomplished fact, never intention: to change what the application does, start a goal and let the catalog follow the code. `goal start --preserves B-…` turns a behavior into that goal's constraint, so the completion audit demands evidence it still holds, and closing the goal stamps the behavior as verified against that evidence.

On changed paths, `work done --changed` and `goal close` enforce three binding behavior gates: every added or changed declaration in splittable JS/TS files must carry `// governs:` (`// verifies:` on test cases, never `governs:` in test files) and goal-written behaviors must be anchored (`behavior_unanchored`, `declaration_unclassified`, `governs_in_test_file`); every overlapping active behavior reached by the change must be preserved with passing evidence, retired (`--retires`), captured or amended under `--goal`, or explicitly waived (`--unaffected` / `--unaffected-outcome`, refusing `behavior_overlap_unaddressed`), with `--statement-read` owed for changed governed non-test declarations (`statement_unread`); and any goal with a non-empty changed set must establish, amend, or retire at least one behavior (`no_behavior_delta` — waivers alone never satisfy it). See `controller/behavior-policy.md`.

### Certification and the model ladder

- `certify-configure` registers the reviewer `certify run` invokes. Run it with **no `--invoke`**: the record then names the bundled `.gdd-controller/scripts/certify.sh {brief} {workspace}` and the reviewer `models.json#certifier`, so the certifier is whatever the repository's ladder says rather than a script kept on one machine. Leave `--timeout-ms` off unless you want a limit: with none recorded, `certify run` waits until the reviewer exits. Repeat `--timeout-ms` (when used) and `--sweep-batch-chars` on every call; the record is written whole. Add `--scope repository` so every git worktree of the repository shares the record instead of each checkout needing its own; an orchestrator pins a certifier for one assignment with `GDD_CERTIFICATION_CONFIG=<absolute path>`.
- `certify-run` invokes it; the receipt records `rung` — which provider, model and reasoning level actually answered.
- The ladder is `.gdd/models.json`: five roles (`tasker`, `coder`, `planner`, `advisor`, `certifier`), each an ordered list of `{ provider, model, reasoning }` rungs. `gdd init` seeds the default; edit a role with `gdd models set --role certifier --rung "codex <model> high" --rung "claude <model> low" --approved-by <person>` — every rung of that role in one call, primary first. `gdd models show` prints all five; `gdd models resolve --role R` adds whether each rung's CLI resolves and the `command` that runs it. Providers are `codex`, `claude`, `grok` and `copilot`; a copilot rung resolves through `copilot` on PATH, the `gh copilot` download under `$HOME/.local/share/gh/copilot/`, or `gh` on PATH.
- `gdd next` reports `role` and `ladder` beside the capability; take the first reachable rung. A rung is passed over only when it is unreachable — its CLI absent, exiting non-zero, or timing out — never because it returned a verdict.

## Evidence profiles

| Profile | Use when | Baseline evidence |
| --- | --- | --- |
| Lightweight | Local, reversible, unambiguous | Goal, bounded change, relevant deterministic check. |
| Standard | Multi-file or behavior change | Criteria, impact scan, work decomposition, tests, independent review. |
| High assurance | Security, privacy, destructive data, public API, production infrastructure | Explicit risk decisions, recovery proof, specialist review, authorization at the consequential action. |

Profiles select evidence and validators; they do not create separate lifecycles.

## Releases

A release groups goals for deployment, in flight or finished. `release create` and `release add-goal` accept any goal that can still be driven to completion; `release verify`, `ready`, and `deploy` still require every grouped goal to be `satisfied` or `accepted` before it ships. A release cannot make a goal complete and does not own goal state.

## Legacy projects

Invoke `goal-migrate-legacy` against an existing `project/releases/` tree. It presents the mapping before mutation, imports each release with `gdd goal start --legacy-source`, and runs `gdd migrate seal` last. Each imported goal records the folder it came from, so a repeat import is refused; sealing writes `.gdd/migration-ledger.json` and closes the migration for good. Review the generated goals before removing legacy artifacts. GDD never dual-writes the old structure.
