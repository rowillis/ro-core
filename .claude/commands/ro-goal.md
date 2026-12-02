---
description: "Start, emit, convert, amend, pause, resume, grant, or cancel a GDD goal."
argument-hint: "<plan, defect, or goal action>"
---

<!-- Process designer: Rodney Willis -->
# Start and manage goals

Read `.gdd-controller/controller/goal-contract.md`. Derive measurable outcomes, `SC-NNNN` criteria, `CON-NNNN` constraints, risk (`lightweight`, `medium`, `high`), triggers, `--outcome-id O-…` (or `--technical "<reason>"`), `--preserves`/`--retires`, `### Input forms`, and optional `### Operating envelope` from the reviewed plan or defect. Every identifier is named `GOAL-YYYY-MM-<slug>` (never renamed; unambiguous fragments match everywhere).

<!-- governs: B-ffdf0ae3 -->
## Roots and conversion paths

`idea to-goal` peels a goal when the contract is already derivable. Either command may run many times against the same idea. A plan is a default, not a gate: no predicate consults one, and nothing refuses because one is absent — but every goal names a checkable root, so `goal start` refuses `missing_root` unless it is given `--from-plan` naming a live, fully drafted plan, `--from-defect` naming a behavior that currently carries one, or `--legacy-source` for work that predates this process. When there was never an idea and the contract is clear, the root is whichever of those the work actually has: a defect the goal fixes — captured with `behavior capture --statement … --defect …` first where no behavior covers the area yet — or a plan drafted for it. See /ro-goal.

A goal, idea, or release is named for the month it was created and what it is about — `GOAL-2026-08-ship-the-rate-limiter` — so two branches never mint the same identifier and a merge never renumbers anything. Never rename a goal or release: it is in commit messages and events from the first command onward. An idea may be renamed with `idea rename` until a plan or goal is peeled from it. Anywhere one is expected, any fragment matching a single identifier will do, so `--goal rate-limiter` is enough.

1. **1:1 plan conversion**:
   ```bash
   ./gdd plan to-goal --plan <file> --outcome "<observable outcome>" --success "<criterion>" --risk medium --trigger user_facing_interaction_change --actor "<who>"
   ```
2. **Stream plan emission (multi-slice plans default to `--all`)**:
   ```bash
   ./gdd plan emit --plan <file> --all --new-batch "<name>" --actor "<who>"
   ./gdd plan emit --plan <file> --slice 2 --actor "<who>"
   ```
   When converting a multi-slice plan, offer `plan emit --plan P --all --new-release NAME` first (or `--new-batch "<name>"`, which ships nothing and completes at `release verify`), or `--release <REL>` (`./gdd plan emit --help` for per-slice overrides, `--without-constraint`, and `Constraint: <fragment>` rules). Emitting one slice at a time is the deliberate exception — Emitting a single slice with `plan emit --slice N` is the deliberate exception when a plan only emits part of its slices now.
3. **Standalone plan-rooted or defect-rooted start (or `idea to-goal --from-defect`)**:
   ```bash
   ./gdd goal start --from-plan .gdd/plans/<plan>.md --title "<short title>" --outcome "<observable outcome>" --success "<criterion>" --preserves B-000000aa --actor "<who>"
   ./gdd goal start --from-defect B-12345678 --title "<short title>" --outcome "<what fixes the defect>" --success "<criterion>" --input-form 'none|reads only canonical JSON records' --actor "<who>"
   ./gdd idea to-goal --idea <idea-id> --from-defect B-12345678 --outcome "<observable outcome>" --success "<criterion>" --input-form '<input>|<usage>|<accepts>|<because>|<otherwise>' --actor "<who>"
   ```
   Note: `idea to-goal` without a plan succeeds only with `--from-defect B-…` (and `--input-form` rows or `'none|<reason >=20 chars>'`); new features must use `/ro-plan` first. With `--supersedes <cancelled-goal>`, `goal start` may retain the predecessor's unique plan or defect root (`./gdd goal start --help`). `--legacy-source <path>` requires a non-empty human `--approved-by` distinct from `--actor`. Every created goal is stamped `certification_required: true` unless `--legacy-source` was given — see `.gdd-controller/controller/certification-procedure.md`.

<!-- governs: B-c2328538, B-42c9fea5, B-a97ebe96, B-ff2afb57 -->
After `plan to-goal`, `plan emit`, or `goal start`, inspect `goal.json`/`graph.json` directly: confirm all applicable literal constraints (including transferred binding wording/provenance and shared vs `Constraint:`-allocated sibling constraints), input forms, outcomes, and criteria landed without unrelated constraints (`./gdd next` selects `work add` or `work start` next).

## Amending, pausing, resuming, granting, preauthorizing, and cancelling

- **Amend**: `./gdd goal amend --goal <id> ...` changes title, criteria, constraints, `--preserves`/`--retires`, `--resolves`/`--withdraw-resolves`, `--outcome-id`/`--technical`, or envelope deltas (`--approved-by` required for narrowing/removal/scope changes). `--input-form` appends rows to the goal's existing `input_forms` rather than overwriting them; `--clear-input-forms` clears existing `input_forms` and `input_forms_none` so a replacement set starts clean. Passing `'none|<why>'` while `input_forms` is non-empty without `--clear-input-forms` refuses `invalid_value`. Outcome-preserving `scope_gap` and `wording_correction` amendments apply via `./gdd goal amend --decision DEC-… --proposal PROP-…`; same-meaning certification wording fixes use `--correct <id> --statement "…" --from-round <EVD-id>`.
- **Autonomous authority**: `./gdd goal grant --goal <id> --approved-by "<person>"` (or `--autonomous` at start from an approved plan / repo `autonomy enable`) grants autonomous execution over routine steps, never waiving human-only boundaries. Use `./gdd goal preauthorize` (`./gdd goal preauthorize --help`) for bounded repeatable authorizations.
- **Pause / Resume**: `./gdd goal pause --goal <id> --reason "<why>"` and `./gdd goal resume --goal <id>` preserve durable state across interruptions.
- **Legacy migration**: `./gdd goal migrate-legacy` imports legacy release/hotfix folders into `.gdd` state (`./gdd goal migrate-legacy --help`).
- **Cancel (permanent, human-only)**:
  ```bash
  ./gdd goal cancel --goal <id> --reason "<why>" --approved-by "<person>" --dry-run
  ```
  Always preview with `--dry-run` first.
  <!-- governs: B-177021eb -->
  **Abandoning a goal in flight.** The work was not finished and will not be. Nothing is retired — not because a goal that never completed cannot have established anything (`behavior capture --goal` works on a live goal, and this is routinely done mid-flight), but because abandonment does not attempt to withdraw the work the way a refusal does. Any behavior the goal already established stays active, because the code that made it true is still there; remove or revert that code first if you want the behavior gone too, then run `behavior remove` — the command asserts the code is gone without checking it itself, so run it only once that is true.
  **Refusing a completed goal (`satisfied` or `accepted`)** reverses the code it produced cleanly and retires every behavior it established (`goal cancel --help`). Run `behavior remove` only after reverting/removing the implementation (`./gdd behavior capture` / `./gdd behavior remove` under `.gdd-controller/controller/behavior-capture-guide.md`).

## Required input

- a checkable root (--from-plan, --from-defect, or --legacy-source with human --approved-by) when creating a goal
- target goal (--goal) for lifecycle actions

These are command requirements, not a questionnaire for the user. Invoking the skill assigns its work to you.
Use the request, conversation, existing records, and evidence you can inspect to resolve the target and produce
the required outputs yourself: wording, titles, criteria, classifications, assessments, summaries, recommendations,
and technical justifications. Investigate before asking; do not ask the user to perform that work or restate available information.
Ask only for an unresolved intent choice, an ambiguous target, a necessary fact you cannot obtain, or human authorization
the action actually requires. Apply requirements only to the operation being performed; approval for a later step does not block preparation or read-only checks.
Do not invent facts, observations, decisions, or approval. For an evaluation or draft, report missing evidence as uncertainty
and open questions while completing the supported work. If a required factual record cannot be supported, complete independent work
and explain the specific missing observation. Never write placeholders or run a command merely to discover which inputs it requires.

## Arguments

The user typed this after the command, and it may be empty: $ARGUMENTS

Treat it as the request, and interrogate the user for whatever it leaves out, as above.
