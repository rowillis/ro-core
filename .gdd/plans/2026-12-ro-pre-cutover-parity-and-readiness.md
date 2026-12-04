Plan: Ro-pre-cutover-parity-and-readiness
===============================================================================

> Status: Specifying
> Idea: IDEA-2026-12-ro-pre-cutover-parity-and-readiness
> Created: 2026-12-04
> Preserves: B-06ae8a8c, B-0bf8e637, B-0d3e225c, B-19179964, B-1c3cce70, B-21d2e70d, B-21f4df25, B-25f0e11d, B-29645faa, B-33d7a639, B-362d9391, B-4c6f9b78, B-4dbe8dfe, B-50a547a2, B-51caa3af, B-557b9ed2, B-637ecd5f, B-65bcbba4, B-69609a91, B-6e2d990a, B-74ab0d91, B-76792827, B-7e012129, B-821ddea9, B-8c960fe6, B-8f4e16b5, B-8f569804, B-945b55cd, B-96fac8f1, B-974d9aa0, B-a0f76f7c, B-a1d585a4, B-acf1cf27, B-af9be405, B-b36e6199, B-b89ea4ef, B-bc9951a2, B-c022dbe9, B-c4f986cd, B-c85c32f6, B-c9e94d51, B-dd4146d7, B-e329adf1, B-e4708bec, B-f561e319, B-f84248fd, B-f8c74d39

## Concept

Close **all 24 remaining Verdict `4` blockers** from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md) **plus the full daily-driver `gdd` (`32.1.3`) workflow surface**, `FIND-0004` (`parity_32_1_3.rs` bounded `ETXTBSY` retry), `Effort to fix` estimates (`IDEA-2026-12-effort-to-fix-finding-reviews`), and standing confirmed outcomes `O-8f089489` (adopter CI self-containment) and `O-a58c4099` (standing verification rules in surfaces/briefs) across **6 ordered slices**. Every slice enforces both standing verification rules: (1) every bug fixed becomes a deterministic offline property test, and (2) every implicit invariant is formally proved or refuted and eliminated via `docs/invariants/*.md`. Once all 6 slices land and pass 3-OS CI, `ro-core` can run `ro migrate-from-gdd` on its own `.gdd/` state and retire `.gdd-controller/` with zero safety regressions, zero data loss, and zero missing daily commands.

```mermaid
flowchart TD
  S1["Slice 1 (O-bab8093f): Close-Gate, Decisions, Status/Next & Goal Lifecycle<br/>8 Verdict 4 + pause/block/resume/cancel/amend + proposal assess + accept hardening"]
  S2["Slice 2 (O-c69e92fb): Write Guardrails, Behavior Defect/Retire & Effort to Fix<br/>6 Verdict 4 + report-defect/--resolves-defect + work waive + bugs/area/outcome views"]
  S3["Slice 3 (O-560e9004): Pre-Goal Discovery & 3-Level Markdown Plan Funnel<br/>2 Verdict 4 + idea refine/evaluate/rename/to-plan/to-goal + plan specify/slice/emit/drop"]
  S4["Slice 4 (O-de55f027): Targeted Test Registry, Runner Hardening, Hooks & FIND-0004<br/>4 Verdict 4 + test configure/all/paths/inputs + ro run rotation/guard + hooks + parity ETXTBSY"]
  S5["Slice 5 (O-cc11664f, O-a58c4099, O-8f089489): Complete Surfaces & Adopter CI<br/>3 Verdict 4 + 7 skills + AGENTS/CLAUDE + agents list/eject + fail-closed check"]
  S6["Slice 6 (O-69e18148): Lossless migrate-from-gdd & Dogfood Cutover Dry-Run<br/>1 Verdict 4 + full ro-core .gdd/ -> .ro/ zero-loss proof"]

  S1 --> S2 --> S3 --> S4 --> S5 --> S6
  R1["Standing Rule 1: Bug -> deterministic offline property test"] -. governs .-> S1
  R2["Standing Rule 2: Implicit invariants -> docs/invariants/*.md proofs"] -. governs .-> S1
```

### Journey coverage

- **Originating idea:** `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` (derived from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md), `IDEA-2026-12-effort-to-fix-finding-reviews`, `FIND-0004` from `GOAL-2026-12-ro-e2e-staged-binary-etxtbsy`, and standing outcomes `O-8f089489` & `O-a58c4099`).
- **Actors & triggers:**
  - *Operator / Engineer (Solo or Regulated via `CON-01` proofs):* captures and refines ideas, authors and approves 3-level `.ro/plans/*.md` files, emits/starts/amends/pauses/blocks/resumes/cancels goals, manages areas/outcomes/behaviors/defects/waivers, configures tests/models/envelopes, installs git hooks, syncs 7-skill agent surfaces, reviews **Before you accept** reports (with consequence + **Effort to fix**), and migrates `.gdd/` repositories losslessly via `ro migrate-from-gdd`.
  - *Coding / Planning / Advisor / Certifier Agents (CLI & `ro-mcp`):* run `ro status`/`ro next`/`ro audit`/`ro close-check`, submit `decide propose` -> `proposal assess` -> `decide resolve` (never self-resolving human or unassessed non-human decisions), record evidence/findings (with `consequence` + `effort_to_fix`), and execute `ro run` / `ro review run` / `ro certify run` across rotated pinned model ladders guarded by `WorkspaceSnapshot`.
  - *Adopter Repositories:* include `ro-core` / run `ro init`, `ro surfaces sync`, `ro surfaces check`, `ro audit`, and CI offline without touching `ro-core`-only git history or `.gdd*` files (`O-8f089489`).
- **Explicitly deferred to Stream 2 (`SDEC-09`, excluded from Batch 2B):** Multi-goal `releases` & `merge next`, `sessions` / session `handoff` / `reconcile`, `usage`/`prices`/`cost`/`report`, `autonomy` grants (`RAG`/`SMG`), portfolio views (`dashboard`/`queue`/`survey`), `goal claim`/`checkout`/`land`, `cleanup`, `anchors propose`/`reuse propose`/`quality`, `plan prototype`, and online `bug report`.

## Workflows

```mermaid
flowchart LR
  ID["Idea (capture / refine / evaluate / rename)"] -->|"idea to-plan"| PL["3-Level Plan (.ro/plans/*.md)<br/>create -> specify -> approve -> ready/slice -> emit / to-goal"]
  PL --> GL["Goal Active<br/>(amend / pause / block / resume / cancel)"]
  GL --> WK["Work & Decisions<br/>work done (justified) / waive<br/>decide propose -> proposal assess -> decide resolve/answer<br/>behavior defect / resolves-defect / CON-01 retire"]
  WK --> TST["Verification<br/>ro test registry & test run/all<br/>ro run (rotated ladder + WorkspaceSnapshot)<br/>ro hooks run (pre-merge / pre-push)"]
  TST --> CLS["Close & Audit<br/>ro audit (SC/CON evidence + secondary_outcomes)<br/>ro close-check (HEAD + auto-discover)<br/>ro goal close (HEAD + dirty + fail-closed surfaces)"]
  CLS --> ACP["Accept<br/>Before you accept (Effort to fix + carried fan-out + outcome check)<br/>ro goal accept --reviewed"]
  LEGACY[".gdd/ Legacy Repo"] -->|"Slice 6 lossless import + Slice 5 sync"| RO[".ro/ Native Repo"]
```

```mermaid
sequenceDiagram
  actor Operator
  actor Advisor
  participant CLI as ro CLI / RoEngine
  participant Git as Git Repo / WorkspaceGuard
  participant RO as .ro/ Canonical State + SQLite

  Operator->>CLI: ro decide propose --goal G --question Q --options A,B
  CLI->>Git: Run read-only WorkspaceSnapshot guard around proposal assess
  CLI->>Advisor: Dispatch rotated advisor ladder (no self-resolution)
  Advisor-->>CLI: Structured assessment receipt (option + rationale)
  CLI->>RO: Persist proposal assessment or transition Active -> AwaitingHuman
  Operator->>CLI: ro decide answer --goal G --id DEC-1 --choice A (CON-01 proof)
  CLI->>RO: Validate choice in options, record CON-01 receipt, release hold
  Operator->>CLI: ro close-check / ro goal close --goal G
  CLI->>Git: Resolve HEAD SHA, verify clean git tree & fail-closed surfaces check
  CLI->>RO: Verify every SC-*/CON-* has admissible passing evidence & no Defect conflicts
  CLI->>RO: Write immutable .ro/close-attempts/CA-*.json receipt (pass or refusal)
```

1. **Slice 1 — Close-Gate Integrity, Decision Safety, `status`/`next` & Goal Lifecycle (`O-bab8093f`):**
   - `ro decide request` rejects fewer than 2 distinct non-empty `--option` values (`invalid_argument`) and moves an `Active` goal to `AwaitingHuman` whenever `requires_human` is true. `ro decide resolve` verifies the chosen option belongs to `options` (`invalid_argument`) and refuses agent self-resolution when `requires_human == false` unless backed by an independent advisor assessment from `ro decide propose` + `ro proposal assess`. `ro decide answer` validates human `--choice` against `options`, verifies `CON-01` proof, and releases `AwaitingHuman` / `blocked_by` holds (and `decide reassess` sweeps assessed pending decisions).
   - `ro goal close` (`goal_close_with_attempt`) and `ro close-check` (when `--head` is omitted) resolve current `HEAD` SHA instead of passing `expected_head_sha = None`, checking `commit_sha == resolved_head` on latest test/certification runs. `goal close` enforces clean `git_dirty` and passing `surfaces_check` alongside `--changed`/`--unaffected`/`--statement-read`/`--waive-test-run` flags and `verifications.jsonl` stamping. `ro close-check` discovers the active goal from branch/commit when `--goal` is omitted (and handles `Satisfied`/`Paused` cleanly). `ro audit` checks that every `SC-*` and `CON-*` has admissible passing evidence and checks `detail.secondary_outcomes` in `Defect` checks.
   - `ro status` surfaces corrupt `detail.json` / `before_you_accept` read errors cleanly (`ok: false` or explicit error diagnostics instead of silent `.ok()` zeroes) and includes `Satisfied` / `Paused` visibility (`--full` audit breakdown + `awaiting_judgement`). `ro next` calls `audit()` and `surfaces_check()` before emitting `close_goal`, flags exhausted retries (`retry_count >= retry_limit`), reflects `test_registry` state, and includes `governing_behaviors` & exact runnable command.
   - Add `ro goal pause`, `ro goal block`, `ro goal resume` (`Paused | Blocked -> Active`, breaking migration deadlocks), `ro goal cancel` (`CON-01` proof, reverses/closes open obligations, returns carried findings), `ro goal amend` (criteria, constraints, `--preserves`/`--retires`, wording corrections, outcomes, `--decision --proposal`), and strengthen `ro goal accept` (`outcome_unreviewed` check + carried-finding resolution fan-out).

2. **Slice 2 — Write-Time Guardrails, Behavior Defect/Retire, Work Waive & `Effort to fix` (`O-c69e92fb`):**
   - Enforce terminal-goal refusals (`Accepted | Cancelled` rejected with `invalid_state_transition`) plus non-empty/existing subject/summary/title checks on `ro evidence record` and `ro finding add`. Enforce existing `Confirmed` area/outcome checks and non-empty statements/criteria/`applies_to` in `ro outcome add`, `ro goal create`, and `ro behavior add`, and bind `statement` into `outcome confirm` `action_digest`.
   - Add `ro behavior report-defect` and `ro behavior amend --resolves-defect` (allowing clean `Defect -> Active` resolution and clearing `last_acknowledged` on statement amendments). Harden `ro behavior retire` with `CON-01` human approval + non-empty `--reason`, `.ro/behavior-defects/<B>.json` cleanup, carried-finding resolution/refusal, and open-goal preservation enforcement.
   - Remove silent `--claim "completed"` defaulting on `ro work done` (require explicit justified non-empty claim + criterion check and pre-commit overlap/anchor checks), add `ro work waive` (`CON-01`/assessed-decision gated, refusing `required_repair`), and require `--evidence` on `ro finding resolve` for review-originated findings.
   - Add **`effort_to_fix`** (`Trivial`/`Small`/`Medium`/`Large` + scope note from `IDEA-2026-12-effort-to-fix-finding-reviews`, backward-compatible `Option<EffortToFix>` decoding on legacy `.ro/` records) to `FindingRecord`, `ro finding add --effort-to-fix ...`, `ro-adversarial/1` advisor/certifier reports, `ro finding list`, and `BeforeYouAcceptReport`, alongside `ro area rename|merge`, `ro outcome amend|reject|retire`, filtered `--history` list views, and cross-goal `ro bugs`.

3. **Slice 3 — Pre-Goal Discovery & 3-Level Plan Funnel (`O-560e9004`):**
   - Retire terminal `ro idea promote` in favor of `ro idea to-plan` and `ro idea to-goal` (keeping ideas `open` with linked `plan_ids`/`goal_ids`). Add `ro idea refine`, `ro idea evaluate`, `ro idea rename`, `ro idea reopen`, and structured discovery fields (`need`, `assumptions`, `open_questions`, `evaluations`, `tags`, `--history`, `--idea` single view).
   - Upgrade `ro plan create` to validate that `--idea` exists and is `Active` (or bind `--defect <B-ID>`), link the plan ID onto the idea, and initialize `.ro/plans/YYYY-MM-<name>.md` using the 3-level structure. Add `ro plan specify` (`--preserves`/`--retires`, `### Work`/`### Input forms`/`### Outcome delta`/`### Behavior delta` parser), content-digest `ro plan approve`, `ro plan slice` (`--defer`/`--drop`/`--undrop`), `ro plan ready`/`unready`, `ro plan emit`, `ro plan to-goal`, `ro plan drop`, and remainder checking (`unresolved_defects`, `unminted_work`, `unkept_forecast`, `dropped_promises`, `plan_has_no_goals`) on `ro plan close`.

4. **Slice 4 — Targeted Test Registry, Runner Hardening, Git Hooks & `FIND-0004` (`O-de55f027`):**
   - Upgrade `ro test registry init|add|pending|remove|show` and wire `ro test run` to execute `detail.test_registry` entries (with per-entry `PASS`/`PENDING`/`FAIL`, staleness invalidation on changed test files, and `inputs_digest`), instead of only `.ro/tests.json`. Add multi-pattern `ro test configure` (`pre_verify`, presets), `ro test all` (`--path`, `--rerun-failed`, `--dry-run`, auto defect filing on failed `verifies:`), `ro test-paths [set]`, and `ro test-inputs [set]` with input-stability snapshots.
   - Add model-ladder rotation and unreachable-only fall-through to `ro run` (`acp.rs`), enforce `WorkspaceSnapshot` write-protection on read-only `Exec` rungs (`ro run --role advisor|certifier`), persist `.ro/runs/` artifacts + `run.*` events, and support `--plan`/`--round`/`--timeout`. Add `ro models set`, `ro models provider`, `ro envelope show|set` (surfaced in certification briefs), and `ro hooks install` / `ro hooks run` (enforcing `ro close-check` on merge/push to `main`).
   - Resolve `FIND-0004` by wrapping all staged `compiled_bins().{ro,ro_mcp}` `.output()`/`.spawn()` call sites in `crates/ro-integration-tests/tests/parity_32_1_3.rs` with bounded `ETXTBSY` retry (`cfg!(unix)` errno 26 + `ExecutableFileBusy`) plus deterministic recovery/exhaustion/fail-fast tests.

5. **Slice 5 — Complete Multi-Agent Surfaces, Standing Rules & Adopter Self-Containment (`O-cc11664f`, `O-a58c4099`, `O-8f089489`):**
   - Expand `ro-surfaces` templates and `SurfaceManager` to ship all 7 skills (`ro`, `ro-idea`, `ro-plan`, `ro-prototype`, `ro-goal`, `ro-run`, `ro-bug`) across `.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, and `.github/prompts/`, plus `AGENTS.md`, `CLAUDE.md`, `openai.yaml`, `--dry-run`, retired-skill pruning, instruction-size/orphan checks, and `ro agents list` / `ro agents eject`.
   - Fix `SurfaceManager::check()` and `ro audit` / `preflight` / `goal close` to fail closed (`ok: false`, exit `1`) when `.ro/surfaces-manifest.json` is absent.
   - Bake both standing rules (`O-a58c4099`: bug -> property test; implicit invariants -> formal proof/counterexample) and `Effort to fix` instructions into managed `ro` surfaces and `ro review`/`ro certify` briefs, and prove clean-room adopter CI self-containment (`O-8f089489`: fresh temp adopter repo with zero `ro-core` history or `.gdd*` files passes `ro init`, `ro surfaces sync`, `ro surfaces check`, `ro audit`, and CI offline).

6. **Slice 6 — True Lossless `ro migrate-from-gdd` & Dogfood Cutover Dry-Run (`O-69e18148`):**
   - Upgrade `crates/ro-core/src/migrate.rs` so `ro migrate-from-gdd` imports every canonical legacy field without loss: `.gdd/goals/*/registry.json`, `.gdd/test-paths.json`, `graph.edges` (`depends_on`/`satisfies`), `behavior.{last_acknowledged,creation,file_grain,source}`, `goal.provenance`, `work_item.{block_reason,fail_reason,superseded_by,retry_count}`, `finding.{decision_id,approval_receipt_id,carried_*}`, `evidence.{admissible,inadmissible_*}`, directory-backed plans (`.gdd/plans/<name>/`), `idea.{plan_ids,goal_ids}` (upgrading legacy `"promoted"` -> `"open"`), and `goal.status == "migrated"`.
   - Ship a deterministic offline dogfood cutover test snapshotting `ro-core`'s own real `.gdd/` repository state into a clean temp workspace, running `ro migrate-from-gdd`, removing `.gdd/` and `.gdd-controller/`, running `ro surfaces sync`, `ro surfaces check`, `ro audit`, `ro status`, `ro next`, `ro close-check`, and `ro goal acceptance-report`, and verifying 100% record parity with zero dropped items or gate regressions.

## Specifications

```mermaid
stateDiagram-v2
  [*] --> Active: goal start / resume
  Active --> AwaitingHuman: decide request (requires_human)
  AwaitingHuman --> Active: decide answer (CON-01 + valid option)
  Active --> Paused: goal pause
  Active --> Blocked: goal block / invalidation
  Paused --> Active: goal resume
  Blocked --> Active: goal resume
  Active --> Satisfied: goal close (HEAD + dirty + surfaces + audit + cert PASS)
  Active --> Cancelled: goal cancel (CON-01 + rollback/return carried)
  Satisfied --> Accepted: goal accept --reviewed (CON-01 + outcomes reviewed + carried fan-out)
```

```mermaid
erDiagram
  IDEA_RECORD ||--o{ PLAN_MARKDOWN : "to-plan (stays open)"
  PLAN_MARKDOWN ||--o{ GOAL_DETAIL : "emit / to-goal (content digest)"
  GOAL_DETAIL ||--o{ DECISION_RECORD : "propose / assess / answer"
  GOAL_DETAIL ||--o{ TEST_REGISTRY_ENTRY : "registry init/run/pass"
  GOAL_DETAIL ||--o{ FINDING_RECORD : "consequence + effort_to_fix"
  BEHAVIOR_RECORD ||--o| BEHAVIOR_DEFECT : "report-defect / --resolves-defect"
```

### Acceptance criteria

**Slice 1: Close-Gate Integrity, Decision Safety, `status`/`next` & Goal Lifecycle**
Outcome: `O-bab8093f`
1. `ro decide request` rejects fewer than 2 distinct non-empty `--option` values (`invalid_argument`) and transitions an `Active` goal to `AwaitingHuman` whenever human input is required; `ro decide resolve` rejects choices absent from the decision's recorded `options` (`invalid_argument`) and refuses agent self-resolution when no independent `proposal assess` receipt backs a non-human decision; `ro decide answer` verifies `CON-01` proof and releases `AwaitingHuman` / `blocked_by` holds.
2. `ro goal close` and `ro close-check` (when `--head` is omitted) resolve current `HEAD` SHA rather than skipping commit-SHA attestation on latest test/certification records; `ro goal close` enforces clean working tree (`git_dirty`), fail-closed `surfaces check`, and `CON-*/SC-*` admissible passing evidence requirements in `ro audit` (including `detail.secondary_outcomes` in `Defect` behavior checks), while `ro close-check` discovers the goal from branch/commit when `--goal` is omitted.
3. `ro status` fails closed or reports explicit diagnostics when `detail.json` or acceptance inputs are malformed instead of silently zeroing open counts, exposes `Satisfied` and `Paused` goals cleanly (`--full` audit breakdown), and `ro next` evaluates `audit()` and `surfaces_check()` before emitting `close_goal` while escalating exhausted work retries.
4. `ro goal pause`, `ro goal block`, `ro goal resume` (`Paused | Blocked -> Active`), `ro goal cancel` (`CON-01` approved, returns carried findings), `ro goal amend` (criteria, constraints, `--preserves`/`--retires`, outcomes, `--decision --proposal`), and `ro goal accept` (`outcome_unreviewed` + carried-finding resolution fan-out) enforce closed transitions and pass deterministic offline property tests + formal invariant proofs in `docs/invariants/batch-2b-slice-1.md`.

**Slice 2: Write-Time Guardrails, Behavior Defect/Retirement, `work waive` & `Effort to fix`**
Outcome: `O-c69e92fb`
1. `ro evidence record` and `ro finding add` refuse terminal `Accepted | Cancelled` goals (`invalid_state_transition`) and reject empty summaries/titles or missing/empty `subject_id`; `ro outcome add`, `ro goal create`, and `ro behavior add` validate existing `Confirmed` areas/outcomes and non-empty statements/criteria/`applies_to` at write time; `ro outcome confirm` binds `statement` into its `CON-01` action digest.
2. `ro behavior report-defect` records `.ro/behavior-defects/<B-ID>.json` and sets `Defect` cleanly; `ro behavior amend --resolves-defect` restores `Active` and clears stale `last_acknowledged` when `statement` changes; `ro behavior retire` requires `CON-01` human approval and non-empty `--reason`, cleans up `.ro/behavior-defects/<B-ID>.json`, refuses or reconciles active carried findings, and respects open-goal preservation promises.
3. `ro work done` refuses missing or empty unjustified `--claim` (`invalid_argument`) and checks pre-commit anchor/overlap requirements; `ro work waive` requires `--reason` + human/assessed approval while refusing `required_repair`; `ro finding resolve` requires `--evidence` for review-originated findings; `FindingRecord`, `ro finding add|list`, `ro-adversarial/1` reports, and `BeforeYouAcceptReport` support explicit **`Effort to fix`** estimates (`Trivial | Small | Medium | Large` + scope note, decoding legacy findings cleanly); and `ro area rename|merge`, `ro outcome amend|reject|retire`, filtered `--history` lists, and `ro bugs` pass deterministic offline property tests + `docs/invariants/batch-2b-slice-2.md`.

**Slice 3: Durable Ideas & Three-Level Markdown Plan Funnel**
Outcome: `O-560e9004`
1. `ro idea promote` fails cleanly with guidance pointing to `ro idea to-plan` / `ro idea to-goal` (eliminating terminal `Promoted` dead-ends so emitted ideas remain `open` with linked `plan_ids` and `goal_ids`); `ro idea refine`, `ro idea evaluate`, `ro idea rename`, and `ro idea reopen` persist structured discovery fields (`need`, `assumptions`, `open_questions`, `evaluations`, `tags`) and revision stamps cleanly with `--history` and single-idea reads.
2. `ro plan create` validates `--idea` exists and is `Active` (or `--defect <B-ID>` exists), links `.ro/plans/YYYY-MM-<name>.md` back onto the originating idea, and renders the 3-level template (`Concept`, `Workflows`, `Specifications`); `ro plan specify` validates `--preserves`/`--retires` and parses `### Work`, `### Input forms`, `### Outcome delta`, and `### Behavior delta` (`_None yet._` rejected on required conversion).
3. `ro plan approve` stamps a content digest via `CON-01` approval (invalidating prior approval on substantive edits); `ro plan slice` (`--defer`/`--drop`/`--undrop`), `ro plan ready`/`unready`, `ro plan emit`, `ro plan to-goal`, `ro plan drop`, and remainder-checked `ro plan close` pass deterministic offline property tests + `docs/invariants/batch-2b-slice-3.md`.

**Slice 4: Targeted Test Registry, Runner Hardening, Git Hooks & `FIND-0004`**
Outcome: `O-de55f027`
1. `ro test registry init|add|pending|remove|show` tracks per-entry `PASS`/`PENDING`/`FAIL` and changed-file staleness in `detail.test_registry`, and `ro test run` executes `detail.test_registry` (rather than falling back exclusively to `.ro/tests.json`); `ro test configure` supports multi-pattern targeted/coarse suites + `pre_verify`, `ro test all` supports `--path`/`--rerun-failed`/`--dry-run` and defect filing on failing `verifies:` tests, and `ro test-paths [set]` + `ro test-inputs [set]` manage repository test scopes and input-stability snapshots.
2. `ro run` performs rotated model-ladder dispatch with unreachable-only fall-through, enforces pre/post `WorkspaceSnapshot` write-protection on read-only `Exec` rungs (including `--role advisor|certifier --plan <FILE>`), records durable `.ro/runs/` output + `run.*` events, and pairs cleanly with `ro models set`, `ro models provider`, `ro envelope show|set` (surfaced in certification briefs), and `ro hooks install` / `ro hooks run` (enforcing `ro close-check` on merge/push to `main`).
3. `FIND-0004` is resolved in `crates/ro-integration-tests/tests/parity_32_1_3.rs`: all staged `compiled_bins().{ro,ro_mcp}` spawns use bounded `ETXTBSY` retry (`cfg!(unix)` `errno 26` + `ExecutableFileBusy`), verified alongside Slice 4's deterministic property tests and `docs/invariants/batch-2b-slice-4.md`.

**Slice 5: Complete Multi-Agent Surfaces, Standing Rules & Adopter CI Self-Containment**
Outcome: `O-cc11664f`
1. `ro surfaces sync` packages and manages all 7 skills (`ro`, `ro-idea`, `ro-plan`, `ro-prototype`, `ro-goal`, `ro-run`, `ro-bug`) across `.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, and `.github/prompts/`, plus `AGENTS.md`, `CLAUDE.md`, `openai.yaml`, `--dry-run`, and retired-skill pruning; `ro agents list` and `ro agents eject` list and cleanly fork bundled templates.
2. `SurfaceManager::check()` and `ro surfaces check` fail closed (`ok: false`, exit `1`) when `.ro/surfaces-manifest.json` is absent (propagated to `ro preflight`, `ro audit`, and `ro goal close`), detect unmanaged orphans and oversized instruction files, and include standing verification rules (`O-a58c4099`) plus `Effort to fix` instructions in managed `ro` templates and `ro review`/`ro certify` briefs.
3. A deterministic offline clean-room adopter test creates a fresh git repository with zero `ro-core` history and zero `.gdd*` artifacts (`O-8f089489`) and verifies `ro init`, `ro surfaces sync`, `ro surfaces check`, `ro audit`, and adopter checks succeed cleanly with zero external history references, paired with property tests and `docs/invariants/batch-2b-slice-5.md`.

**Slice 6: True Lossless `ro migrate-from-gdd` & Dogfood Cutover Dry-Run**
Outcome: `O-69e18148`
1. `ro migrate-from-gdd` losslessly imports `.gdd/goals/*/registry.json`, `.gdd/test-paths.json`, `graph.edges` (`depends_on`/`satisfies`), `behavior.{last_acknowledged,creation,file_grain,source}`, `goal.provenance`, `work_item.{block_reason,fail_reason,superseded_by,retry_count}`, `finding.{decision_id,approval_receipt_id,carried_*}`, `evidence.{admissible,inadmissible_*}`, directory-backed `.gdd/plans/<name>/` directories, `idea.{plan_ids,goal_ids}` (upgrading legacy `"promoted"` -> `"open"`), and `goal.status == "migrated"` into `.ro/` with round-trip schema validation.
2. A deterministic offline dogfood cutover integration test snapshots `ro-core`'s own real `.gdd/` state into a temporary checkout, executes `ro migrate-from-gdd`, removes `.gdd/` and `.gdd-controller/`, runs `ro surfaces sync`, `ro surfaces check`, `ro audit`, `ro status`, `ro next`, `ro close-check`, and `ro goal acceptance-report`, and asserts zero lost ideas/plans/goals/behaviors/registries/findings/work items and zero gate regressions alongside property tests + `docs/invariants/batch-2b-slice-6.md`.

### Input forms

- **Decision & goal lifecycle flags (`--option`, `--choice`, `--proposal`, `--assessment`, `--preserves`, `--retires`, `--why`)** — CLI arguments & JSON payloads — accepts: `>= 2` distinct trimmed non-empty options, exact membership of `--choice`/`--option` in `decision.options`, valid `B-*` IDs, and independent advisor assessment receipts when resolving agent decisions — because: empty or out-of-set choices and unassessed self-resolutions bypass governance gates — otherwise: `invalid_argument`, `invalid_state_transition`, or `not_found`.
- **Write-time entity & effort fields (`--area`, `--outcome`, `--idea`, `--defect`, `--subject-id`, `--claim`, `--effort-to-fix`)** — CLI arguments & MCP/API payloads — accepts: existing `Confirmed` areas/outcomes, active existing ideas/defects, existing goal subjects, justified non-empty work claims, and closed `Trivial|Small|Medium|Large` `effort_to_fix` labels with non-empty scope text — because: unvalidated cross-references, terminal-goal writes, and default `"completed"` claims corrupt canonical state and hiding fix effort delays triage — otherwise: `invalid_argument`, `invalid_state_transition`, or `not_found`.
- **Three-level plan markdown & slice controls (`### Work`, `### Acceptance criteria`, `### Input forms`, `--slice`, `--defer`, `--drop`)** — plan markdown files & CLI flags — accepts: closed 9 capabilities (`architecture`, `clarify`, `deliver`, `design`, `document`, `implement`, `operate`, `plan`, `verify`), confirmed or proposed `O-*` outcome refs, resolved content digests matching approved plan SHA-256, and non-empty drop reasons — because: malformed plan headings or stale digests allow unreviewed edits into emitted goals — otherwise: `invalid_argument`, `plan_not_approved`, or `plan_digest_mismatch`.
- **Test registry patterns, runner flags, hooks & surfaces (`--pattern`, `--command`, `--coarse-command`, `--harness`, `--plan`, `--target`, `--dry-run`)** — test configs, git hook invocations, surface manifests — accepts: workspace-confined globs, `CON-03` zero-shell argv templates or approved presets, explicit `--harness` matches, dash-free git revisions, known `SurfaceTarget` names free of symlinks/junctions/case-collisions — because: unpinned or shell-interpolated runners and unowned/symlinked surface paths violate `CON-01`..`CON-06` — otherwise: `config_unapproved`, `path_outside_workspace`, `readonly_harness_violation`, `SurfaceUnownedConflict`, or `SymlinkOrReparsePointForbidden`.
- **Legacy `.gdd/` migration trees (`.gdd/goals/*/registry.json`, `.gdd/test-paths.json`, `.gdd/plans/*/`, `graph.json`, `goal.json`, `idea.json`)** — migration input directories & JSON/JSONL files — accepts: schema-valid GDD `32.1.3+` records, relative non-symlink files, recognized statuses (`migrated`, legacy `promoted`, `paused`, `blocked`, `satisfied`, `accepted`, `cancelled`), and known deferred directory exclusions — because: silent drops or symlink traversal during cutover would corrupt `.ro/` canonical history — otherwise: `migration_source_invalid` or `SymlinkOrReparsePointForbidden`.

**Departs from the obvious**
- Retiring `ro idea promote` preserves any legacy `"promoted"` ideas already on disk or imported during `ro migrate-from-gdd` by normalizing them to `open` with linked `plan_ids`/`goal_ids` rather than rejecting historical JSON files.
- `FindingRecord.effort_to_fix` decodes via `#[serde(default)]` (`Option<EffortToFix>`) so legacy `.ro/` goals without `effort_to_fix` deserialize without migration breakage while newly raised findings include explicit effort metadata.
- `ro close-check` without `--goal` auto-discovers the active goal only when git branch naming (`goal/<GOAL-ID>`) or commit metadata unambiguously resolves one goal, failing closed (`invalid_argument` / `not_found`) on ambiguity rather than picking arbitrarily.
- `ro migrate-from-gdd` translates `test-paths.json` and per-goal `registry.json` directly into `.ro/` and fails closed only on genuine corrupt schemas or unknown unexpected top-level directories, never on valid GDD `32.1.3` artifacts.

### Work

- **Implement Slice 1 close-gate HEAD attestation, audit SC/CON evidence checks, decision option/assessment validation, status/next accuracy, and full goal lifecycle transitions (`pause`, `block`, `resume`, `cancel`, `amend`, `accept` hardening)** — implement — `crates/ro-core/src/engine.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/error.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-1.md` — slice 1
- **Verify Slice 1 close-gate, decision state-machine, goal lifecycle property tests, bug-to-property regressions, and `docs/invariants/batch-2b-slice-1.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — slice 1
- **Implement Slice 2 write-time referential/terminal guards, `behavior report-defect`/`--resolves-defect`/`CON-01` retire, `work done`/`waive`, `Effort to fix` on findings & acceptance reports, and `area`/`outcome`/`bugs` views** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/adversarial.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-mcp/src/server.rs`, `docs/invariants/batch-2b-slice-2.md` — slice 2
- **Verify Slice 2 write-validation, `Effort to fix` compatibility, behavior defect/retirement invariants, property tests, and `docs/invariants/batch-2b-slice-2.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**`, `crates/ro-mcp/tests/**` — slice 2
- **Implement Slice 3 open-remainder idea commands (`refine`, `evaluate`, `rename`, `reopen`, `to-plan`, `to-goal`) and 3-level plan parser/emitter (`create`, `specify`, `slice`, content-digest `approve`, `ready`/`unready`, `emit`, `to-goal`, `drop`, `close`)** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-3.md` — slice 3
- **Verify Slice 3 idea/plan round-trip parsing, digest invalidation, slice remainder property tests, and `docs/invariants/batch-2b-slice-3.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — slice 3
- **Implement Slice 4 executable per-goal test registry, `test configure`/`all`/`test-paths`/`test-inputs`, rotated workspace-guarded `ro run` ladder with `.ro/runs/`, `models set`/`provider`, `envelope`, `hooks install`/`run`, and `FIND-0004` `parity_32_1_3.rs` `ETXTBSY` retries** — implement — `crates/ro-exec/src/**`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/adversarial.rs`, `crates/ro-cli/src/acp.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-integration-tests/tests/parity_32_1_3.rs`, `docs/invariants/batch-2b-slice-4.md` — slice 4
- **Verify Slice 4 targeted registry execution, `ro run` rotation/guard invariants, hooks E2E, `FIND-0004` ETXTBSY tests, property tests, and `docs/invariants/batch-2b-slice-4.md` proofs** — verify — `crates/ro-exec/tests/**`, `crates/ro-core/tests/**`, `crates/ro-cli/tests/**`, `crates/ro-integration-tests/tests/**` — slice 4
- **Implement Slice 5 complete 7-skill multi-agent templates, `AGENTS.md`/`CLAUDE.md`, `--dry-run`/pruning, `agents list`/`eject`, fail-closed `surfaces check` on missing manifest, standing rules (`O-a58c4099`) & `Effort to fix` surface prompts, and adopter self-containment (`O-8f089489`)** — implement — `crates/ro-surfaces/src/**`, `crates/ro-surfaces/templates/**`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/adversarial.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-5.md` — slice 5
- **Verify Slice 5 manifest fail-closed checks, 7-skill collision/drift property tests, clean-room adopter CI self-containment test (`O-8f089489`), and `docs/invariants/batch-2b-slice-5.md` proofs** — verify — `crates/ro-surfaces/tests/**`, `crates/ro-core/tests/**`, `crates/ro-cli/tests/**`, `crates/ro-integration-tests/tests/**` — slice 5
- **Implement Slice 6 lossless `ro migrate-from-gdd` field/registry/edge/test-paths/directory-plan/`migrated`-status import and offline `ro-core` dogfood cutover dry-run harness** — implement — `crates/ro-core/src/migrate.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `docs/invariants/batch-2b-slice-6.md` — slice 6
- **Verify Slice 6 full `ro-core` `.gdd/` snapshot dogfood migration, zero-loss parity property tests, cutover workflow E2E, and `docs/invariants/batch-2b-slice-6.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-integration-tests/tests/**` — slice 6

### Outcome delta

**Deliver** — `O-8f089489` (confirmed standing outcome: adopter repository self-containment and CI safety), `O-a58c4099` (confirmed standing outcome: standing property-test and implicit-invariant rules in `ro` surfaces and adversarial briefs), plus the six Batch 2B slice outcomes (`O-bab8093f`, `O-c69e92fb`, `O-560e9004`, `O-de55f027`, `O-cc11664f`, `O-69e18148`) once confirmed by Rodney Willis.

**Change** — None; existing confirmed outcomes retain their current wording.

**Propose** — `O-bab8093f` (`AREA-delivery-engine`, Slice 1), `O-c69e92fb` (`AREA-delivery-engine`, Slice 2), `O-560e9004` (`AREA-delivery-engine`, Slice 3), `O-de55f027` (`AREA-authority-and-execution`, Slice 4), `O-cc11664f` (`AREA-surfaces-mcp-ci`, Slice 5), and `O-69e18148` (`AREA-durable-storage`, Slice 6) — all proposed under `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` and awaiting confirmation by Rodney Willis.

### Behavior delta

**Keep** — `B-06ae8a8c`, `B-0d3e225c`, `B-19179964`, `B-21d2e70d`, `B-21f4df25`, `B-25f0e11d`, `B-29645faa`, `B-33d7a639`, `B-362d9391`, `B-4c6f9b78`, `B-4dbe8dfe`, `B-50a547a2`, `B-557b9ed2`, `B-637ecd5f`, `B-65bcbba4`, `B-69609a91`, `B-6e2d990a`, `B-76792827`, `B-821ddea9`, `B-8c960fe6`, `B-8f4e16b5`, `B-8f569804`, `B-945b55cd`, `B-96fac8f1`, `B-974d9aa0`, `B-a0f76f7c`, `B-a1d585a4`, `B-acf1cf27`, `B-af9be405`, `B-b36e6199`, `B-b89ea4ef`, `B-bc9951a2`, `B-c022dbe9`, `B-c85c32f6`, `B-c9e94d51`, `B-dd4146d7`, `B-f561e319`, `B-f84248fd`, `B-f8c74d39`, plus helper/infrastructure behaviors `B-45b20b40`, `B-5347bd4e`, `B-5a9151e0`, `B-7ea9906e`, `B-d348840a`, `B-f9757c72`.

**Replace** — None; existing behaviors remain true (write-time validation tightens previously unvalidated gaps without reversing valid Stream 1/2A contracts).

**Amend** — `B-0bf8e637` (expand from 26 Stream 1 commands to full daily-driver Batch 2B CLI parity while preserving `CON-01`..`CON-06` offline invariants), `B-7e012129` (retire terminal `idea promote` -> `idea to-plan`/`to-goal` and tighten write-time guards), `B-1c3cce70` & `B-e329adf1` (add backward-compatible optional `effort_to_fix` metadata and rendering to findings and `BeforeYouAcceptReport`), `B-c4f986cd` (expand `ro-surfaces` templates to all 7 skills + standing verification rules + `Effort to fix`), `B-e4708bec` (add bounded `ETXTBSY` retry on `parity_32_1_3.rs` spawns for `FIND-0004`), and `B-51caa3af` & `B-74ab0d91` (upgrade `migrate_from_gdd` from partial deferral to full lossless import of registries, test-paths, edges, directory plans, and migrated goals).

**Establish** — Narrow verified behaviors per Batch 2B slice under `O-bab8093f`, `O-c69e92fb`, `O-560e9004`, `O-de55f027`, `O-cc11664f`, and `O-69e18148`, captured at completion and paired with `verifies:` property and E2E tests.

### Technical requirements

- **Standing Process Rule 1 (Bug-to-Property-Test):** Every bug fixed and every Verdict `4` / `FIND-0004` / workflow defect resolved across Slices 1–6 must be backed by a deterministic offline property test in `cargo test --offline`. Source: Rodney Willis directive (`IDEA-2026-12-property-tests-and-invariant-proofs`, `O-a58c4099`), mandatory `Constraint` on all 6 emitted slices.
- **Standing Process Rule 2 (Implicit-Invariant Audit & Proof/Counterexample Deliverable):** Every slice must ship a checked-in proof matrix `docs/invariants/batch-2b-slice-{1..6}.md` enumerating implicit state, lock, index, digest, confinement, `CON-01`..`CON-06`, and migration invariants paired with either a closed formal proof or a discovered counterexample eliminated by regression property tests. Source: Rodney Willis directive (`IDEA-2026-12-property-tests-and-invariant-proofs`, `O-a58c4099`), mandatory `Constraint` on all 6 emitted slices.
- **Closed Input Forms & Fail-Closed Refusals (Rule 17):** Every new CLI, MCP, plan-markdown, and migration parser recognizes closed option/status/capability sets, refuses unrecognized inputs using typed `CoreErrorCode` / `ApprovalErrorCode` values, and includes explicit default-branch unit/property tests. Source: repo `AGENTS.md` / `.gdd-controller/controller/code-quality-policy.md`.
- **Cross-Platform Offline Purity & Security Preservation (`CON-01`..`CON-06`):** `cargo test --offline --workspace --locked` must pass cleanly on Linux (`ubuntu-latest`), macOS (`macos-latest`), and Windows (`windows-latest`) with zero Node.js runtime dependency, zero network access in tests, `FixedClock` restricted strictly to `#[cfg(test)]`, zero shell wrappers (`CON-03`), `CON-04` config pinning, `CON-01` person proofs on human actions, and full clean-room adopter CI self-containment (`O-8f089489`). Source: `Cargo.toml`, `B-0bf8e637`, `O-8f089489`.
