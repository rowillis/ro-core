<!-- Process designer: Rodney Willis -->
# Capabilities

Capabilities are invoked by graph state, not by lifecycle phase. Each capability consumes a bounded set of nodes, produces durable graph updates and evidence, then returns control to the delivery loop. A capability must not create its own approval gate.

| Capability | Invoke when | Required durable result |
|---|---|---|
| clarify | Outcome, criterion, scope, or constraint is ambiguous | Refined contract or a human decision request |
| architecture | A structural or cross-boundary decision is unresolved | Decision/architecture nodes plus impact evidence |
| design | User behavior or interaction is underspecified | Testable specification nodes |
| plan | Work is not decomposed into executable nodes | Ordered, dependency-aware work items |
| implement | A ready work item can advance the goal | Source/artifact changes linked to the work item |
| verify | A claim lacks admissible evidence or has a finding | Evidence, findings, and invalidations |
| deliver | A goal that is satisfied needs packaging or deployment | Delivery evidence, and — if not already grouped earlier, in flight — a release grouping |
| operate | Runtime health or recovery needs work | Operational evidence, findings, or work items |
| document | A changed contract or behavior lacks durable explanation | Documentation linked to the affected node |

The detailed contracts in each subdirectory define inputs, outputs, and return conditions.

Each capability also runs as one of five roles from `.gdd/models.json`: `clarify`, `architecture`, `design`, and `plan` as the **planner**; `verify` as the **advisor**; `implement`, `deliver`, `operate`, and `document` as the **coder**. The **tasker** and **certifier** roles are held by scripts and routine work rather than a capability. `gdd next` reports `role` and `ladder` with every action; no capability contract names a model. See `controller/model-assignment-policy.md`.
