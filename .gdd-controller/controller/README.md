<!-- Process designer: Rodney Willis -->
# Controller

The controller owns durable progress. Workers and tools propose operations; validators and authorized humans determine admissibility.

`gdd.mjs` enforces these normative contracts; it is the only writer of canonical files. Skills and prompts choose the command and supply the content. The controller is a dependency-free Node.js 22.13+ ES module: no Python, no daemon, no build step, no package manager.

- `command-contract.md` — the controller command surface and the guarantees it enforces.
- `goal-contract.md` — authorization and outcome boundary.
- `idea-contract.md` — pre-goal discovery state, operations, and promotion mapping.
- `work-graph.md` — node, edge, provenance, and invalidation model.
- `state-and-events.md` — run state and append-only history.
- `selection-policy.md` — deterministic next-action priority.
- `model-assignment-policy.md` — which role runs which capability; the models come from `.gdd/models.json`.
- `interface-policy.md` — one command source, four generated client surfaces.
- `dashboard-policy.md` — read-only task status projection and roll-up rules.
- `human-control-policy.md` — action-scoped authorization.
- `completion-policy.md` — objective satisfaction and optional acceptance.
- `file-operation-protocol.md` — the mutation and event rules the controller applies to every write.
- `code-quality-policy.md` — the code-craft rules the constitution and capability contracts don't state.
- `ref-storage-policy.md` — storing an idea on a dedicated git ref instead of the working tree, so it survives the branch that captured it.
- `behavior-policy.md` — the durable record of what the application does, why it records only accomplished fact, and why its identifiers are hashed.
- `behavior-rules.md` — the rule sheet for `behavior-policy.md`: refusals, what each command writes, the four buckets, the anchor forms. Read it first; the essay is the rationale.
- `plan-rules.md` — the rule sheet for `plan-policy.md`: refusals, what each command writes, the four buckets, the callout forms.
