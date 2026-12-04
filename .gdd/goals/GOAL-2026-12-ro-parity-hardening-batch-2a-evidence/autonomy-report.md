Autonomy report: Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence)
===============================================================================

> Grant: Description unavailable (AUT-0001) in Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence) — goal.json authority: no usable description recorded, started 2026-12-03T20:55:50.505Z by Rodney Willis
> Plan: Ro-parity-hardening-batch-2a (.gdd/plans/2026-12-ro-parity-hardening-batch-2a.md), approved by Rodney Willis
> Generated from the goal's events and graph at 2026-12-04T22:04:54.568Z. Never edited; regenerated at close and at acceptance.

## Decisions the agent made (0)

_None._

## Waivers (0)

_None._

## Amendments and the reviewer's verdict (0)

_None._

## Escalations to a person (0)

_None._

## Findings (6)

- finding\_uncarry on a behavior with multiple carried findings deletes the defect sidecar and reverts BehaviorStatus::Defect to Active while other carried findings remain (FIND-0001) in Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence) resolved: finding\_uncarry on a behavior with multiple carried findings deletes the defect sidecar and reverts BehaviorStatus::Defect to Active while other carried findings remain
- finding\_uncarry fails to re-verify locked target linkage after lock acquisition (TOCTOU) and lacks self-lock guard when carried\_to\_goal\_id == goal\_id (FIND-0002) in Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence) resolved: finding\_uncarry fails to re-verify locked target linkage after lock acquisition (TOCTOU) and lacks self-lock guard when carried\_to\_goal\_id == goal\_id
- latest\_work\_event\_index omits Slice 3 work lifecycle events (work.blocked/unblocked/failed/retried/superseded), bypassing same-second test/certification staleness (FIND-0003) in Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence) resolved: latest\_work\_event\_index omits Slice 3 work lifecycle events (work.blocked/unblocked/failed/retried/superseded), bypassing same-second test/certification staleness
- SC-0001 close-gate tests omit ro goal close on inadmissible evidence and assert close\_check vacuously on an uncertified goal (FIND-0004) in Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence) resolved: SC-0001 close-gate tests omit ro goal close on inadmissible evidence and assert close\_check vacuously on an uncertified goal
- independent\_review failure for GOAL-2026-12-ro-parity-hardening-batch-2a-evidence (FIND-0005) in Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence) resolved: Independent advisor review (round 27) found 4 blocking defects: multi-carry behavior uncarry deletes active defect sidecar &amp; reverts to Active (live-reproduced I6 counterexample), finding\_uncarry post-lock TOCTOU target check &amp; self-lock guard missing, latest\_work\_event\_index misses Slice 3 work events for same-second staleness, and SC-0001 lacks non-vacuous close\_check + goal\_close refusal/recovery test.
- Minor finding, answered round 1 of GOAL-2026-12-ro-parity-hardening-batch-2a-evidence: \`crates/ro-core/src/engine.rs:4618-4624,4792-4796\` (\`SC-0001\` / \`O-18bdb603\`): \`evaluate\_audit\_in\` formats inadmissible-evidence audit issues as \`"\{:?\} evidence \{\} for subject \{\} was marked inadmissible..."\` (starting with \`"Test evidence ..."\`, \`"Review evidence ..."\`, etc.), whereas \`audit\_issue\_category\` only matches \`msg.starts\_with("evidence ") \|\| msg.starts\_with("latest ")\`, causing \`ro close-check --json\` to tag inadmissible-evidence entries in \`structured\_issues\` with \`"category": "audit"\` instead of \`"evidence"\` (refusal behavior and messages are unaffected). Reproducing command sequence: \`ro evidence record --goal GOAL-1 --subject SC-0001 --kind test --verdict pass --summary ok --json &amp;&amp; ro evidence inadmissible --goal GOAL-1 --id EVD-0001 --why stale --json &amp;&amp; ro close-check --goal GOAL-1 --json\`. (FIND-0006) in Ro-parity-hardening-batch-2a: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry &amp; Work-Item Lifecycle Transitions (GOAL-2026-12-ro-parity-hardening-batch-2a-evidence) pending: \`crates/ro-core/src/engine.rs:4618-4624,4792-4796\` (\`SC-0001\` / \`O-18bdb603\`): \`evaluate\_audit\_in\` formats inadmissible-evidence audit issues as \`"\{:?\} evidence \{\} for subject \{\} was marked inadmissible..."\` (starting with \`"Test evidence ..."\`, \`"Review evidence ..."\`, etc.), whereas \`audit\_issue\_category\` only matches \`msg.starts\_with("evidence ") \|\| msg.starts\_with("latest ")\`, causing \`ro close-check --json\` to tag inadmissible-evidence entries in \`structured\_issues\` with \`"category": "audit"\` instead of \`"evidence"\` (refusal behavior and messages are unaffected). Reproducing command sequence: \`ro evidence record --goal GOAL-1 --subject SC-0001 --kind test --verdict pass --summary ok --json &amp;&amp; ro evidence inadmissible --goal GOAL-1 --id EVD-0001 --why stale --json &amp;&amp; ro close-check --goal GOAL-1 --json\`.

