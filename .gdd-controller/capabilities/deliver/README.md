<!-- Process designer: Rodney Willis -->
# Deliver

Invoke for packaging or deployment work once each included goal is `satisfied` or `accepted`. A release itself may be created or grown earlier, while a goal is still in flight — `release create` and `release add-goal` refuse only a `cancelled` or `migrated` goal — but `release deploy` still requires every grouped goal be `satisfied` or `accepted`.

- Inputs: goal IDs (satisfied or accepted for packaging/deployment work; any non-abandoned goal for grouping alone), deployment target, release name, operational constraints.
- Outputs: a release record that groups goals, packaging/deployment evidence, and any runtime findings.
- Evidence: reproducible artifact identity, deployment result, rollback readiness where required.
- Return when: the grouping is ready, deployed, or blocked by an explicit operational condition.

Anything introduced *in order to be removed later* — a feature flag, a dual-write, a compatibility shim, a migration backfill, a temporary redirect — carries a removal obligation that outlives the goal that added it. Record that removal as its own goal or idea before this goal closes, naming the condition that triggers it: the flag is fully rolled out, every consumer is migrated, the old column has been unread for a release. A work item cannot carry it, because `work_terminal` requires every item to reach a terminal status before the goal closes and a removal scheduled two releases out would block that. An obligation nobody wrote down is discovered years later as an unexplained branch nobody dares delete.

A release never owns goal state and never acts as a phase gate.
