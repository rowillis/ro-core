---
name: ro-prototype
description: Scaffold or refine an interactive browser prototype linked to a GDD plan using gdd-ui-prototyper before writing specifications.
summary: Scaffold and author the interactive HTML prototype for a GDD plan.
argument_hint: "<plan file or name>"
display_name: GDD Prototype
short_description: Scaffold interactive standalone HTML UI prototypes
default_prompt: Scaffold or refine the interactive prototype for this GDD plan using gdd-ui-prototyper.
requires: which plan to prototype (--plan), as a path or file name under .gdd/plans/
---
<!-- Process designer: Rodney Willis -->
# Prototype a plan

A prototype is an argument about a design, made in working software. It belongs to the pre-specify phase: drafted once the Workflows are identified, before Specifications are written in `/ro-plan`, and used as the thinking tool the Specifications are drawn from. Surface any newly discovered workflows back into the plan file.

```bash
./gdd plan prototype --plan 2026-08-page-authoring.md --actor "<who>"
```

The controller writes `.gdd/plans/<plan-slug>.prototype.html` carrying the plan's name and its Concept, records the path on the plan's callout, and stops without authoring UI markup, minting an ID, or appending an event.

Then **author or refine the prototype yourself** in that file. This is `design` capability work and runs on the reasoning tier. Where a UI prototyping agent is available, delegate to the shipped `gdd-ui-prototyper` agent (`AGENT_SURFACES`). The file is yours from then on: the controller never rewrites it.

The stub takes no position on a stack — no framework, no import map, no script. That choice belongs to whoever authors the prototype, or to an adopter who replaced `gdd-ui-prototyper`.

## Refusals and behavior

- `duplicate_prototype` refuses when the plan already has a prototype (no `--force` flag exists; delete an empty stub manually if intentionally resetting).
- `plan_dropped` refuses on a dropped plan.
- It proceeds even when `Workflows` is still undrafted (`workflows_drafted: false`), or when the plan is already `Converted` or `Closed` (useful for documenting shipped UI).
- Prototyping is optional: `./gdd plan specify` reports `stub` or `authored` without gating on it.
