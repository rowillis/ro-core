---
name: ro-goal
description: Create, amend, accept, or close goals in .ro/ with SDEC-08 provenance and CON-01 out-of-band approval proofs.
---

# ro-goal

Manage goals with `ro goal start`, `ro goal amend`, `ro goal acceptance-report`, `ro goal close`, and `ro goal accept`.
Link each goal to narrow, present-tense outcome statements — keep one measurable guarantee per outcome rather than bundling multiple activities together.
Before presenting a goal for human acceptance, run `ro goal acceptance-report --goal <ID>` to verify Markdown readability, non-blocking finding `--consequence` summaries, zero uncovered changed code paths, and zero unlinked active behaviors.
Human-gated transitions require out-of-band `CON-01` proof and never permit self-approval.
