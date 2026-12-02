---
description: "Capture, evaluate, refine, park, discard, or rename a pre-goal idea."
argument-hint: "<what the idea or need is>"
---

<!-- Process designer: Rodney Willis -->
# Work with pre-goal ideas

Inspect `./gdd ideas [--idea <id>] [--history]` before writing. Ideas are optional discovery records, never phase gates, work graphs, or completion evidence.

<!-- governs: B-8d1d5047 -->
## Capture an idea

Persist title and need before any journey interview. Missing experience detail never prevents capture. Assess journey relevance during the immediate challenge or a later pressure-test/refinement request; capture, evaluation and refinement remain repeatable operations, not ordered gates.

```bash
./gdd idea capture \
  --title "<short title>" \
  --need "<the need in the user's own terms>" \
  --signal "<observation>|<reference>|strong" \
  --question "<open question>" \
  --actor "<who>"
```

Each `--signal` is `statement|reference|strength` (`strong`, `indicative`, or `anecdotal`). Repeat `--signal`, `--question`, `--assumption`, `--beneficiary`, `--constraint`, and `--tag <tag>` (up to 10 lowercase hyphenated tags, only when grouped by the user). Omit unknown fields rather than inventing facts. The controller creates `IDEA-YYYY-MM-<slug>` (`open`), appends `idea.captured`, and leaves plans/goals untouched.

<!-- governs: B-8d1d5047, B-a97ebe96 -->
## Discover delivery needs and intended experience

Read supplied intent, existing need, desired outcomes, assumptions, answered questions, repository instructions, architecture/contracts, relevant behaviors/outcomes, stack manifests, and product code first. Reuse supplied answers without asking again. Assess every idea for affected experience (graphical users, CLI operators, developers, API consumers) and describe actor, trigger, desired result, steps/feedback, and failure/recovery proportionally — or write `User experience: not applicable — <concrete reason>` for purely internal work. Keep unrelated need prose intact and maintain a labelled `User experience` narrative, `--outcome` (visible results), `--assumption` (inferred details), and questions/answers.

- In a new repository's first idea (no established architecture baseline or product stack), explore relevant delivery needs (hosting/install, integrations, privacy, offline use, scale, cost) selectively by relevance rather than a fixed questionnaire; in an existing repository, summarize observed stack choices and ask only about additional requirements or consequential gaps.
- Interactive technical or journey discovery asks one focused consequential question at a time with a proposed interpretation (other workflow questions keep normal batching).
- After explicit authorization for unattended drafting, resolve routine elaboration within granted authority with labelled assumptions and disclosed limitations; use `./gdd idea refine --question` (before a goal) or `decide request` (when a goal exists) only for binding changes, outcome changes, unplanned breaks, or other retained human stops while independent drafting continues.

<!-- governs: B-7121fa5a -->
If supplied statements conflict and neither explicitly supersedes the other, retain both exact wordings and their sources as unresolved — recency, storage location, and agent preference never settle intent. Ask one focused clarification naming both interpretations and their outcome impact, keep contested coverage unconfirmed, and continue independent drafting.

## Pressure-test (evaluate) an idea

Evaluating an idea is yours to run end to end without turning it into an interview: resolve the target idea via `./gdd ideas`, investigate repository evidence, distinguish facts from assumptions, mark unsupported dimensions `uncertain`, record open questions via `--question`, and record an evaluation:

```bash
./gdd idea evaluate --idea <idea-id> \
  --focus "<what you examined>" \
  --dimension "value|supported|<why>" \
  --dimension "feasibility|uncertain|<why>" \
  --dimension "outcomes|<assessment>|<matching or proposed outcomes>" \
  --recommendation refine \
  --summary "<honest bottom line>" \
  --actor "<who>"
```

Recommendations (`continue`, `refine`, `park`, `discard`) are advice, not lifecycle changes; never treat an evaluation as completion evidence or produce a numeric composite score.

## Refine, park, discard, reopen, or rename an idea

<!-- governs: B-68fb992d -->
Revise from user answers and evaluation findings:

```bash
./gdd idea refine --idea <idea-id> \
  --need "<restated need>" \
  --outcome "<present-tense user outcome>" \
  --outcome-id O-xxxxxxxx \
  --answer "Q-0001|<answer>" \
  --assess "ASM-0001|supported|<why>" \
  --actor "<who>"
```

Use `--title`, `--tag`, `--untag` (non-material edits), `--beneficiary`, `--constraint`, `--risk`, `--signal`, `--assumption`, `--question`, `--option`, `--option-assessment`, `--clear-outcomes`, `--clear-constraints`, and `--clear-outcome-ids` as needed (`./gdd idea refine --help` for full syntax). When confirmed shared intent changes, inspect linked plans and goals (`./gdd plans --history`, `./gdd goals --history`), compare old/new wording against recorded coverage and criteria, report unavailable history as `source revision unknown`, and use existing amendment/invalidation routes without rewriting terminal history.

- Lifecycle changes need explicit human intent: `./gdd idea park|discard|reopen --idea <idea-id> --reason "<why>"`. Discarded ideas cannot reopen.
- Rename an idea identifier before any plan or goal peels from it with `./gdd idea rename --idea <old> --new <new>`.
- Move legacy working-tree ideas to git refs once with `./gdd idea migrate-storage` (or rewrite legacy `gdd-dlc` shapes with `./gdd idea migrate-shape`); `./gdd <cmd> --help` details safety and re-run guarantees.
- Once an idea is ready to scope, peel a plan with `/ro-plan` (`./gdd idea to-plan`) — or `/ro-goal` (`./gdd idea to-goal --from-defect B-…`) only for a real defect fix.

## Required input

- what need or problem is observed (--need or what should change)
- concrete signal where available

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
