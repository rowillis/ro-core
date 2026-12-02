---
description: "Draft, specify, approve, ready, close, or drop a GDD plan."
argument-hint: "<idea ID or plan file / section>"
---

<!-- Process designer: Rodney Willis -->
# Plan and specify a stream

When a need is not yet a measurable outcome, use the `idea-*` commands and `idea-contract.md`. Ideas are optional discovery records, not goals, phase gates, work graphs, or completion evidence.

An idea is a remainder, not a ticket that dies when work starts. `idea to-plan` peels a stream: a plan document under `.gdd/plans/` with three levels of specificity — concept, then workflows, then specifications — that you and the user edit directly. A simple plan converts 1:1 with `plan to-goal`. A stream plan emits goals with `plan emit` and stays until `plan close`. The idea stays `open`. Emitting a plan does not consume it. Parking it stops further peeling and marks linked in-flight plans `Disposition: Parked`; it does not cancel goals. See `plan-rules.md` for what refuses and what each command writes, `plan-policy.md` for the rationale, and `idea-contract.md`. A goal started from a plan records a digest of the plan's Concept, Workflows and Specifications as they read then; emitting another slice does not change it. `gdd status` and `goal close` report `plan_changed_after_emission` when those sections have since changed, and `plan_unavailable` when the plan cannot be compared. Neither is a refusal: read what changed and judge whether the goal still matches its plan.

## 1. Create a plan (Concept -> Workflows)

From an idea (`/ro-idea`), or straight from a concept or open defects (use `--name` when a clean goal title differs):

```bash
./gdd idea to-plan --idea <idea-id> [--name "<short-name>"] [--concept "<text>"] --actor "<who>"
./gdd plan new --name "<short-name>" --concept "<what this should produce>" --actor "<who>"
./gdd plan new --name "<batch-name>" --defect <B-id> [--defect <B-id> ...] --actor "<who>"
```

<!-- governs: B-a66c088f, B-ff2afb57, B-aadaccc0, B-d1a9ab15, B-a97ebe96 -->
Draft **Concept** and **Workflows** first by editing `.gdd/plans/YYYY-MM-<name>.md` directly (defect plans use **Diagnosis** / **Fix** / **Verification**):

- Reuse supplied intent, answered questions, repository instructions, architecture/contracts, behaviors/outcomes, and codebase facts before asking. Ask ordinary workflow questions together; ask one focused consequential question at a time with a proposed interpretation when technical or journey choices could alter intended outcomes. After unattended drafting authorization, record routine unknowns as labelled assumptions and escalate only binding changes or retained stops via `idea refine --question`, `decide request`, or the planning conversation.
- Maintain `### Journey coverage` (or `Fix`): exact relied-upon wording, originating idea/revision and source commit (or `Originating idea: not applicable`), selected actor/trigger/steps/feedback/failure/recovery, and sibling/deferred scope. Retain conflicting supplied wordings unresolved until clarified; never silently rebind older coverage after an idea revision without review.
- Include **substantial Mermaid diagrams** (expected alongside prose, not the only ones): use an **architecture** diagram (`flowchart` / `C4Context`) for Concept, a **workflow** diagram (`flowchart`) and **sequence** diagram (`sequenceDiagram`) for Workflows, and `stateDiagram-v2`, **data-flow**, `erDiagram`, or `classDiagram` in Specifications. Nothing in the controller reads or refuses on diagrams; if a section has none, the plan says why in one line.

## Draw the plan

Draft **architecture**, **workflow**, **sequence**, and **data-flow** diagrams (`flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `erDiagram`) to make boundaries and state changes explicit before specifying.
- Stop for user review after Workflows before writing Specifications; prototype first with `/ro-prototype` if interactive validation is helpful.

## 2. Specify the plan (`plan specify`)

Move the plan to `Specifying` once Workflows are settled (`./gdd plan specify --plan <file> --actor "<who>"`), then edit **Specifications** (or **Verification**) in the plan file and bind callouts:

```bash
./gdd plan specify --plan <file> [--preserves B-… --retires B-…] [--clear-preserves] [--clear-retires] --actor "<who>"
```

<!-- governs: B-3e73074f, B-4d82bf85, B-f03835e5, B-72cb174a, B-eca4427d, B-671375e8, B-c2328538, B-42c9fea5 -->
Write every required subsection using exact house formats so conversion succeeds cleanly:

- **Acceptance criteria**: measurable, externally observable outcomes (`### Acceptance criteria`, grouped by `**Slice N: <label>**` with `Outcome:` and numbered criteria for multi-slice plans). Write each acceptance criterion as something a person could observe from outside the code: a command's output, a refusal code, a file's contents, a test that fails without the change. Do not name how many places the code changes, which function does the work, or the order it runs in. Those are true on the day you write them and false after the first fix, and a criterion that is false fails certification however good the code is. Do not ask evidence to state a total that moves while the goal runs; name the command that computes it. Never embed post-close release commands (`release verify`, `release ready`, `release land`, `release deploy`) as pre-close goal criteria (`post_close_criteria_risk`).
- **`### Input forms`**: one line per untrusted input (`- **<input>** — <type or usage> — accepts: <forms> — because: <reason> — otherwise: <refusal code or fallback>`), followed by `**Departs from the obvious**` and either concrete departures or `_None: every input follows its type's convention._`.
- **`### Work`**: `- **<title>** — <capability> [— <paths>] [— slice <n>]` using the 9 closed capabilities (`architecture`, `clarify`, `deliver`, `design`, `document`, `implement`, `operate`, `plan`, `verify`).
- **Optional `### Operating envelope`**: `- **narrow|widen|remove** — ENV-<id> [— <area> — <statement>]` (narrowing/changing requires `--approved-by` at conversion).
- **`### Outcome delta`**: **Deliver**, **Change**, and **Propose** (`outcome propose` each proposed id before conversion).
- **`### Behavior delta`**: inspect `./gdd behaviors --applies-to <path>` first and partition into `**Keep** — …` (bind at-risk entries via `--preserves`), `**Replace** — …` (`--retires`), `**Amend** — …`, and `**Establish** — …`, keeping each lead prefix exact and replacing `_None yet._` with the forecast.
- **`### Technical requirements`**: exact wording, source/section, commit/revision (or `uncommitted` / `source revision unknown` + time), strength/confirmation state, scope, verification method, and how binding/preference rules map to literal goal `--constraint`s or `Constraint: <fragment>` slice claims (`./gdd plan specify --help` and `.gdd-controller/controller/plan-policy.md`).

<!-- governs: B-d61d1e62 -->
## 3. Final advisor review and plan lifecycle

After Specifications are drafted, dispatch an independent advisor review (using the configured ladder in order; report both drafter and answering reviewer identities):

```bash
./gdd run --role advisor --plan <file>
./gdd run --role advisor --plan <file> --recheck <packet.json>
```

Repair clear readiness findings within confirmed intent, then hand the finished plan to a person or move into goals (`/ro-goal`):

- `./gdd plan approve --plan <file> --approved-by "<person>"` — human go-ahead required before autonomous emission or start (re-approve if Concept/Workflows/Specifications change).
- `./gdd plan ready --plan <file>` — mark/withdraw ready-to-emit slice snapshot when applicable (`./gdd plan ready --help`).
- `./gdd plan close --plan <file>` — close a stream plan once all desired slices are emitted or dropped/deferred via `./gdd plan slice`.
- `./gdd plan drop --plan <file> --reason "<why>"` — abandon an unlinked or finished stream plan.

## Required input

- the concept or idea to plan, or the target plan file (--plan)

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
