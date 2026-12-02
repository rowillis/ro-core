<!-- Process designer: Rodney Willis -->

<!-- governs: B-65cb75dd -->

# Session Todo and Product Learnings Policy (`adopter`)

This policy governs the live session todo, calibrated time estimates, and product-scoped Learnings in an `adopter` repository.

## Todo Location and Format

1. **Where the todo lives**:
   - Prefer the active harness artifact directory (`<ArtifactDir>/session_todo.md`) when the harness provides one.
   - In CLI or repo-only harnesses without an artifact directory, fall back to checkout-local `.gdd/session-todo.md`. `./gdd install` adds `.gdd/session-todo.md` to `.gitignore` and untracks any tracked copy; keep it an **untracked, regular, non-symlink file** so targeted `./gdd test run`, `./gdd close-check`, and `./gdd goal close` treat the checkout as clean (`B-b7618055`).
2. **Calibrated estimate table**:
   - Maintain a table with columns:

     | Task | Estimate | Observed | Calibration Factor = Observed / Estimate |
     | --- | --- | --- | --- |

   - After each observed milestone, compute `Calibration Factor = Observed / Estimate` from actual measured durations and recalibrate remaining task estimates accordingly.
   - Never fabricate or interpolate timing data: when an elapsed duration was not measured, record `unknown` or leave `Observed` blank until observed.

## Product-Scoped Learnings Rule

Keep a running **Learnings** section in the session todo focused **exclusively on the product and repository you are building**:

- **In scope**: Application architecture, domain rules, data contracts, API/UI invariants, build quirks, and flaky test fixtures in this repository.
- **Out of scope**: GDD process meta-learnings, controller internals, or edits under `.gdd-controller/`. Upgrades replace `.gdd-controller/` wholesale and silently overwrite local edits.
- **Reporting GDD process issues**: If you encounter a defect or gap in GDD itself, report it via `./gdd bug report --dry-run` (with `gdd-bugs@agentmail.to` as fallback) or record a durable note with `./gdd idea capture` — never edit `.gdd-controller/`.

## Optional Durable Promotion

Per-session todos remain ephemeral and gitignored. When you uncover durable product knowledge that future sessions and contributors need (for example, subsystem invariants, test setup caveats, or domain edge cases), you may optionally promote those product insights into a committed repository documentation file such as `docs/learnings.md` outside `.gdd/`.

## No Shadow Tracker Rule

The session todo is an ephemeral working scratchpad only. Canonical `.gdd/` state — goals, criteria, work items (`WORK-*`), findings (`FIND-*`), decisions (`DEC-*`), and evidence (`EVD-*`) — stays strictly controller-managed through `./gdd <command>`. Never replace canonical `./gdd` records with todo markdown checkboxes.
