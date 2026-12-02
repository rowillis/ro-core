<!-- Process designer: Rodney Willis -->
# Goal-Driven Development

This directory is the canonical source root for the ratified goal-driven successor to AI-DLC.

**Status:** Implemented reference process

**Process designer:** Rodney Willis

**Ratified:** August 7, 2026

**Design authority:** Ratified Loop-and-Goal Redesign Proposal, August 7, 2026

## Core model

- A goal and its current evidence—not a release phase or gate—determine progress.
- An optional idea layer preserves ambiguous needs before a goal is clear; it has no work graph or completion predicate.
- One goal maps to one branch by default.
- YAML or JSON files are the canonical controller state and event representation.
- Requirements, architecture, design, planning, implementation, verification, delivery, operations, and documentation are capabilities invoked when needed.
- Human authorization is triggered by material intent, authority, risk, irreversibility, trust-boundary changes, breaking contracts, or high-consequence ambiguity.
- Releases optionally group goals for deployment, in flight or finished; they do not own work state.
- Legacy release and feature artifacts receive a one-time migration. The new process will not dual-write them.

<!-- governs: B-b04dbc21 -->
## What is implemented

- A dependency-free Node.js controller, `gdd.mjs`, that performs every change to canonical state. Skills and prompts choose the command and supply the content; they never write `.gdd` files. No Python, no daemon, no build step, no package manager, no install step.
- JSON Schemas and file-backed canonical state with append-only JSONL events.
- Executable, risk-proportional completion validators and a deterministic selection policy.
- Reusable capability contracts instead of ordered phases.
- Single-person and multi-person coordination adapters with the same semantics.
- One unified distribution serving Claude Code, Codex, pi, GitHub Copilot, Grok Build, and Antigravity, generated from a single interface source.
- A one-time legacy migration skill, schema-valid canonical examples, repository CI, and manifest integration.
- Optional git-ref-backed idea storage, so an idea survives the branch that captured it instead of being lost with it; see `controller/ref-storage-policy.md`.
- A durable record of what the application does — behaviors, captured during implementation, scoped by code path, and readable before changing the code they govern; see `controller/behavior-policy.md`.

<!-- gdd:generated:process-counts:start -->
- **Completion validators:** 18 executable predicates (`validators/catalog.json`)
- **Registered CLI commands:** 189 commands (`52` reading `--approved-by`), 8 global flags, and 29 JSON Schemas (`manifests/contract.json`)
- **Interface surfaces:** 7 command interface docs rendered across 7 client surfaces and 5 agent surfaces (`interfaces/commands/`, `lib/surfaces.mjs`)
- **Constitution:** 15 ratified rules (`constitution.md`)
<!-- gdd:generated:process-counts:end -->

## Installed layout

```text
repository-root/
  CLAUDE.md
  AGENTS.md
  .claude/skills/
  .claude/commands/
  .claude/agents/
  .codex/skills/
  .codex/agents/
  .pi/skills/
  .grok/skills/
  .agents/skills/
  .github/copilot-instructions.md
  .github/prompts/
  .github/agents/
  .gdd-controller/
    README.md
    constitution.md
    gdd.mjs
    lib/
    controller/
      command-contract.md
      file-operation-protocol.md
      idea-contract.md
      goal-contract.md
      work-graph.md
      state-and-events.md
      selection-policy.md
      model-assignment-policy.md
      interface-policy.md
      human-control-policy.md
      outcome-preserving-control.md
      completion-policy.md
      ref-storage-policy.md
      behavior-policy.md
    capabilities/
      clarify/
      architecture/
      design/
      plan/
      implement/
      verify/
      deliver/
      operate/
      document/
    interfaces/
    validators/
    adapters/
    single-person/
    multi-person/
    manifests/
    schemas/
    templates/
    examples/
```

Legacy gated-process files are not canonical here. Reusable mechanics were adapted into graph state, validators, evidence, capability contracts, and narrow human control points.

## Start and verify

When the outcome is unclear, ask: “Capture this need as an idea: `<need>`.” Iterate with `idea-pressure-test` and `idea-refine`, peel a plan with `idea-to-plan`, draft workflows and specifications with `plan-specify`, and convert with `plan-to-goal` (or `plan-emit` for multi-slice streams; `idea-to-goal` is reserved for defect-rooted fixes with `--from-defect`). When the outcome is already clear, ask: “Create a goal for `<observable outcome>` with success criteria `<criteria>`.”

See [Installation](INSTALL.md), the [Process Guide](process-guide.md), and the [reference scenarios](examples/scenarios.md).

The assembler is `gdd package`. It produces one `dist/GDD.zip` from the process-source repository and refuses if `.gdd-source.json` would be included. `gdd install --target /path/to/repo` copies the same bundle into another repository. Installing it makes the Claude Code, Codex, pi, GitHub Copilot, Grok Build, and Antigravity interfaces available over the same controller and `.gdd` state; all are rendered from `interfaces/` and `agents/` by `gdd surfaces build` and are already inside the zip.

The teaching deck is `.gdd-controller/docs/using-gdd.html`.
