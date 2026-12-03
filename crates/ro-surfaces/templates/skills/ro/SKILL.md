---
name: ro
description: Orient in a ro-core repository using offline .ro/ state, status, next actions, goals, outcomes, behaviors, and surface checks.
---

# ro

Inspect canonical `.ro/` state via `ro status --json`, `ro next --json`, `ro outcomes --json`, `ro behaviors --json`, `ro surfaces check --json`, and `ro goal acceptance-report --goal <ID>`.
Never hand-edit `.ro/` files directly; every state transition goes through `ro`.

## Acceptance & Authoring Standards
- Author narrow, present-tense, always-true outcomes (split unrelated guarantees into separate outcomes instead of combining them).
- Author short, single-guarantee behaviors linked to confirmed outcomes with thorough code coverage across all changed non-metadata paths.
- Record `--consequence <text>` on non-blocking findings (`ro finding add`) so unresolved risks and trade-offs are explicit.
- Inspect `ro goal acceptance-report --goal <ID>` (covering non-blocking consequences, uncovered changed code paths, and unlinked active behaviors) before asking a human to accept a goal.
