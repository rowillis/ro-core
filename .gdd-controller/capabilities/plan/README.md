<!-- Process designer: Rodney Willis -->
# Plan

Invoke when an unsatisfied criterion has no safe, executable work path.

- Inputs: relevant goal, requirement, architecture, specification, finding, and evidence nodes.
- Outputs: small work items with owners/kinds, priority, dependencies, retry limits, and links to what they satisfy.
- Evidence: dependency and blast-radius reasoning for consequential work.
- Return when: at least one useful node is ready, or an explicit blocker/decision prevents execution.

Plans are disposable projections of the durable graph. Replan after invalidation rather than preserving obsolete task lists.
