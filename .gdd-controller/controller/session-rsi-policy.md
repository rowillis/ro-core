<!-- Process designer: Rodney Willis -->

<!-- governs: B-65cb75dd -->

# Session Todo, Learnings, and RSI Policy (`process_source`)

This policy governs the live session todo, calibrated time estimates, running process Learnings, and the Recursive Self-Improvement (RSI) loop inside the `process_source` repository.

## Todo Location and Format

1. **Where the todo lives**:
   - Prefer the active harness artifact directory (`<ArtifactDir>/session_todo.md`) when the harness provides one.
   - In CLI or repo-only harnesses without an artifact directory, fall back to checkout-local `.gdd/session-todo.md`. It is listed in root `.gitignore` and must remain an **untracked, regular, non-symlink file** so targeted `./gdd test run`, `./gdd close-check`, and `./gdd goal close` treat the checkout as clean (`B-b7618055`).
2. **Calibrated estimate table**:
   - Maintain a table with columns:

     | Task | Estimate | Observed | Calibration Factor = Observed / Estimate |
     | --- | --- | --- | --- |

   - After each observed milestone, compute `Calibration Factor = Observed / Estimate` from actual measured durations and recalibrate remaining task estimates accordingly.
   - Never fabricate or interpolate timing data: when an elapsed duration was not measured, record `unknown` or leave `Observed` blank until observed.

## No Shadow Tracker Rule

The session todo is an ephemeral working scratchpad for pacing and reflection only. Never use todo checkboxes or markdown notes as a shadow tracker replacing canonical `.gdd/` state: goals, criteria, work items (`WORK-*`), findings (`FIND-*`), decisions (`DEC-*`), and evidence (`EVD-*`) are written exclusively through `./gdd <command>` (`./gdd work`, `./gdd finding`, `./gdd decide`, `./gdd evidence`).

## Process Learnings and RSI Lever Loop

Maintain a running **Learnings** section in the session todo recording observed GDD process friction, execution bottlenecks, and candidate optimization levers:

1. **Observe bottlenecks**: Inspect `./gdd cost`, `.gdd/close-attempts/`, `release verify` timings, test selection counts, and certification round friction.
2. **Rank candidate levers**: Log each candidate lever ranked by `(expected time/cost reduction, blast radius)`.
3. **Verify with read-only A/B benchmarks**: Keep A/B benchmarks strictly **read-only** and cleanly separated from dirty working-tree edits (benchmark on a clean commit or isolated read-only harness so unverified edits never contaminate baselines).
4. **Feed validated levers back into GDD**:
   - Capture empirical opportunities via `./gdd idea capture` and challenge them via `./gdd idea pressure-test`.
   - Convert worthwhile ideas with `./gdd idea to-plan`, author Concept/Workflows/Specifications via `./gdd plan specify`, and obtain independent plan review via `./gdd run --role advisor --plan <path>`.
   - Advance **ordinary (non-`--autonomous`)** goals within the existing operating loop (`./gdd next --json`, `./gdd run`, `./gdd goal close`).

## Strict Human Authority Boundary

Automated RSI **only** covers read-only A/B benchmarks, `idea capture` / `idea pressure-test` / `idea to-plan`, `plan specify` / `./gdd run --role advisor --plan <path>`, and ordinary non-`--autonomous` goal execution inside the active loop.

- **`plan approve` and `goal accept` ALWAYS require named human `--approved-by`** and are never bypassed by `autonomy enable` (`.gdd-controller/controller/human-control-policy.md`, `commands/sessions.mjs`).
- **`goal start --autonomous`** requires named human `--approved-by` **or** an active `autonomy enable` repository grant, and when `--from-plan` is used it still requires a human-approved plan (`interfaces/commands/goal-start.md`).
- Never fabricate `--approved-by` or treat silence as human authorization.

## Pre-Advisor & Pre-Certify Self-Audit Checklists

Before launching `advisor` (`--role advisor`), `certify run`, or `release verify`, complete these checks on a clean commit:

1. **Test honesty & error branches**:
   - Verify multi-run or conditional tests cannot pass via `executed: false` / skipped no-ops.
   - Test throwing OS/environment error branches (`ENOENT`, `EACCES`, `EPERM`, malformed inputs) explicitly.
2. **Safety invariants & Rule 17**:
   - Verify lock chokepoints, helper reuse, return-value propagation, and closed-input default branches (refuse or fall back safely on unrecognized forms, with explicit negative tests).
3. **Full caller & symbol sweep**:
   - Scan **both** `.gdd-controller/` and `.gdd-app/` when renaming, removing, or tracing callers and symbols.
4. **Deterministic preflight**:
   - Run `git status --short`, `./gdd surfaces check --json`, `./gdd contract --json`, `./gdd audit --anchors --json`, `./gdd preflight --goal <goal> --json`, `./gdd close-check --head HEAD --json`, and `node .gdd-controller/validators/validate.mjs --process-root .gdd-controller --workspace . --ci --all --allow-empty` before dispatching LLM roles.

## Hub-Isolation Guidance

- **Keep `_runtime.mjs` cold**: Before editing high-fanout hub modules (`commands/_runtime.mjs`, `lib/core.mjs`, etc.), draft an upfront AST/caller blueprint so command registration, flag parsing, and shared contracts remain stable with minimal churn.
- **Module layering (`B-ad1270ed`, `B-8cc01a0e`)**: Every specifier loaded under `.gdd-controller/lib/` must be a `node:` built-in or a relative path resolving inside `lib/`; never load `gdd.mjs`, packages, `commands/`, or `validators/` from `lib/`.
