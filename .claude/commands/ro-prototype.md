---
description: "Scaffold and author the interactive HTML prototype for a GDD plan."
argument-hint: "<plan file or name>"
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

## Required input

- which plan to prototype (--plan), as a path or file name under .gdd/plans/

These are command requirements, not a questionnaire for the user. Invoking the skill assigns its work to you.
Use the request, conversation, existing records, and evidence you can inspect to resolve the target and produce
the required outputs yourself: wording, titles, criteria, classifications, assessments, summaries, recommendations,
and technical justifications. Investigate before asking; do not ask the user to perform that work or restate available information.
Ask only for an unresolved intent choice, an ambiguous target, a necessary fact you cannot obtain, or human authorization
the action actually requires. Apply requirements only to the operation being performed; approval for a later step does not block preparation or read-only checks.
Do not invent facts, observations, decisions, or approval. For an evaluation or draft, report missing evidence as uncertainty
and open questions while completing the supported work. If a required factual record cannot be supported, complete independent work
and explain the specific missing observation. Never write placeholders or run a command merely to discover which inputs it requires.

## Arguments

The user typed this after the command, and it may be empty: $ARGUMENTS

Treat it as the request, and interrogate the user for whatever it leaves out, as above.
