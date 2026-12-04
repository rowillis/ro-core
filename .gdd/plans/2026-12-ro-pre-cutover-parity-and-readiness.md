Plan: Ro-pre-cutover-parity-and-readiness
===============================================================================

> Status: Specifying
> Idea: IDEA-2026-12-ro-pre-cutover-parity-and-readiness
> Created: 2026-12-04
> Preserves: B-06ae8a8c, B-0d3e225c, B-19179964, B-21d2e70d, B-25f0e11d, B-33d7a639, B-362d9391, B-45b20b40, B-4c6f9b78, B-50a547a2, B-5347bd4e, B-557b9ed2, B-5a9151e0, B-637ecd5f, B-69609a91, B-6e2d990a, B-76792827, B-7ea9906e, B-821ddea9, B-8c960fe6, B-8f4e16b5, B-8f569804, B-96fac8f1, B-974d9aa0, B-a1d585a4, B-acf1cf27, B-af9be405, B-b36e6199, B-b89ea4ef, B-bc9951a2, B-c022dbe9, B-c9e94d51, B-d348840a, B-dd4146d7, B-f561e319, B-f8c74d39, B-f9757c72

## Concept

Close **all 24 remaining Verdict `4` blockers** from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md) **plus the full daily-driver `gdd` (`32.1.3`) workflow surface**, `FIND-0004` (`parity_32_1_3.rs` bounded `ETXTBSY` retry), `Effort to fix` estimates (`IDEA-2026-12-effort-to-fix-finding-reviews`), and standing confirmed outcomes `O-8f089489` (adopter CI self-containment) and `O-a58c4099` (standing verification rules in surfaces/briefs) across **6 ordered slices**. Every slice enforces both standing verification rules: (1) every bug fixed becomes a deterministic offline property test, and (2) every implicit invariant is formally proved or refuted and eliminated via `docs/invariants/*.md`. Once all 6 slices land and pass 3-OS CI, `ro-core` can run `ro migrate-from-gdd` on its own `.gdd/` state and retire `.gdd-controller/` with zero safety regressions, zero data loss, and zero missing daily commands.

```mermaid
flowchart TD
  S1["Slice 1 (O-bab8093f): Close-Gate, Decisions, Status/Next & Goal Lifecycle<br/>7 Verdict 4 + pause/block/resume/cancel/amend + proposal assess + accept hardening"]
  S2["Slice 2 (O-c69e92fb): Write Guardrails, Behavior Defect/Retire & Effort to Fix<br/>7 Verdict 4 + report-defect/--resolves-defect + work waive + bugs/area/outcome views"]
  S3["Slice 3 (O-560e9004): Pre-Goal Discovery & 3-Level Markdown Plan Funnel<br/>2 Verdict 4 + idea refine/evaluate/rename/to-plan/to-goal + plan specify/slice/emit/drop"]
  S4["Slice 4 (O-de55f027): Targeted Test Registry, Runner Hardening, Hooks & FIND-0004<br/>4 Verdict 4 + test configure/all/paths/inputs + ro run rotation/guard + hooks + parity ETXTBSY"]
  S5["Slice 5 (O-cc11664f, O-a58c4099, O-8f089489): Complete Surfaces & Adopter CI<br/>3 Verdict 4 + 7 skills + AGENTS/CLAUDE + agents list/eject + fail-closed check"]
  S6["Slice 6 (O-69e18148): Lossless migrate-from-gdd & Dogfood Cutover Dry-Run<br/>1 Verdict 4 + full committed-fixture .gdd/ -> .ro/ zero-loss proof"]

  S1 --> S2 --> S3 --> S4 --> S5 --> S6
  R1["Standing Rule 1: Bug -> deterministic offline property test"] -. governs .-> S1
  R2["Standing Rule 2: Implicit invariants -> docs/invariants/*.md proofs"] -. governs .-> S1
```

### Journey coverage

- **Originating idea:** `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` (derived from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md), `IDEA-2026-12-effort-to-fix-finding-reviews`, `FIND-0004` from `GOAL-2026-12-ro-e2e-staged-binary-etxtbsy`, and standing outcomes `O-8f089489` & `O-a58c4099`).
- **Actors & triggers:**
  - *Operator / Engineer (Solo or Regulated via `CON-01` proofs):* captures and refines ideas, authors and approves 3-level `.ro/plans/YYYY-MM-<name>.md` files paired with `.ro/plans/<id>.json`, emits/starts/amends/pauses/blocks/resumes/cancels goals, manages areas/outcomes/behaviors/defects/waivers, configures tests/models/envelopes, installs git hooks, syncs 7-skill agent surfaces (using explicit `--replace-gdd-surfaces` during legacy cutover), reviews **Before you accept** reports (with consequence + **Effort to fix**), and migrates `.gdd/` repositories losslessly via `ro migrate-from-gdd`.
  - *Coding / Planning / Advisor / Certifier Agents (CLI & `ro-mcp`):* run `ro status`/`ro next`/`ro audit`/`ro preflight`/`ro close-check`, submit `decide propose` -> `proposal assess` -> `decide resolve` (never self-resolving human or unassessed non-human decisions), record evidence/findings (with `--consequence` + `--effort`), and execute `ro run` / `ro review run` / `ro certify run` across rotated pinned model ladders guarded by read-only workspace checks.
  - *Adopter Repositories:* include `ro-core` / run `ro init`, `ro surfaces sync`, `ro surfaces check`, `ro audit`, and CI offline without touching `ro-core`-only git history or `.gdd*` files (`O-8f089489`).
- **Explicitly deferred to Stream 2 (`SDEC-09`, excluded from Batch 2B):**
  - Multi-goal `releases` & `merge next`, `sessions` / session `handoff` / `reconcile`, `usage`/`prices`/`cost`/`report`, `autonomy` grants (`RAG`/`SMG`), portfolio views (`dashboard`/`queue`/`survey`), `goal claim`/`checkout`/`land`, `cleanup`, `anchors propose`/`reuse propose`/`quality`, `plan prototype`, and online `bug report`.
  - Secondary Verdict 2 commands deferred beyond initial cutover: `outcome seed`, `outcome reconcile`, `goal restate`, `goal grant`, `goal preauthorize`, `goal revoke-authorization`, `goal reconcile`, `goal repair-event-ids`, enforced `edge add` scheduling/blocking (imported `graph.edges` are stored passively in Slice 6), `invalidate`, `revalidate`, `finding recover`, `behavior reconcile`, and `migrate digests`.

## Workflows

```mermaid
flowchart LR
  ID["Idea (capture / refine / evaluate / rename)"] -->|"idea to-plan"| PL["3-Level Plan (.ro/plans/*.json + *.md)<br/>create -> specify -> approve -> ready/slice -> emit / to-goal"]
  PL --> GL["Goal Active<br/>(amend / pause / block / resume / cancel)"]
  GL --> WK["Work & Decisions<br/>work done (justified) / waive<br/>decide propose -> proposal assess -> decide resolve/answer<br/>behavior defect / resolves-defect / CON-01 retire"]
  WK --> TST["Verification<br/>ro test registry & test run/all<br/>ro run (rotated ladder + read-only guard)<br/>ro hooks run (pre-merge / pre-push)"]
  TST --> CLS["Close & Audit<br/>ro audit (SC/CON evidence + secondary_outcomes)<br/>ro close-check & preflight (HEAD attestation)<br/>ro goal close (HEAD + dirty + surfaces)"]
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

  Operator->>CLI: ro decide propose --goal G --question Q --option A --option B
  CLI->>RO: Persist .ro/goals/G/proposals/PROP-NNNN.json
  Operator->>CLI: ro proposal assess --goal G --proposal PROP-NNNN
  CLI->>Git: Run read-only WorkspaceSnapshot guard around advisor ladder
  CLI->>Advisor: Dispatch rotated advisor ladder (no self-resolution)
  Advisor-->>CLI: Structured assessment receipt bound to (DEC-ID, PROP-NNNN, option)
  CLI->>RO: Persist single-use proposal_assessment receipt
  Operator->>CLI: ro decide resolve / decide answer --goal G --id DEC-1
  CLI->>RO: Validate choice in options + consumed receipt or CON-01 proof; release hold
  Operator->>CLI: ro close-check / ro goal close --goal G
  CLI->>Git: Resolve HEAD SHA, verify clean git tree & surfaces check
  CLI->>RO: Verify every SC-*/CON-* has admissible passing evidence & no Defect conflicts
  CLI->>RO: Write immutable .ro/close-attempts/CA-*.json receipt (pass or refusal)
```

1. **Slice 1 — Close-Gate Integrity, Decision Safety, `status`/`next` & Goal Lifecycle (`O-bab8093f`):**
   - `ro decide request` rejects fewer than 2 distinct non-empty `--option` values (`invalid_argument`) and moves an `Active` goal to `AwaitingHuman` whenever `--requires-human` is true. `ro decide propose` stores immutable proposal records under `.ro/goals/<id>/proposals/PROP-NNNN.json`; `ro proposal assess` dispatches the existing rotated workspace-guarded adversarial ladder (`acp.rs`) and writes a single-use `proposal_assessment` evidence receipt bound to `(decision_id, proposal_id, option)`; `ro decide resolve` verifies the chosen option belongs to `options` (`invalid_argument`) and refuses agent self-resolution on non-human decisions unless backed by that unconsumed passing assessment receipt. `ro decide answer` validates human `--choice` against `options`, verifies `CON-01` proof, and releases `AwaitingHuman` / `blocked_by` holds (and `ro decide reassess` sweeps assessed pending decisions).
   - `ro goal close`, `ro preflight`, and `ro close-check` (when `--head` is omitted) resolve current `HEAD` SHA instead of passing `None` as expected SHA, checking `commit_sha == resolved_head` on latest test and certification runs. `ro goal close` enforces clean `git_dirty` and current `surfaces check` semantics (drift or missing previously synced surface files fail closed; Slice 5 extends this to fail closed when `.ro/surfaces-manifest.json` is absent). `ro close-check` discovers the active goal unambiguously from branch/commit when `--goal` is omitted (refusing ambiguity with `invalid_argument` / `not_found`) and handles `Satisfied`/`Paused` cleanly. `ro audit` checks that every `SC-*` and `CON-*` has admissible passing evidence and checks `secondary_outcomes` in `Defect` behavior checks (while surfaces enforcement remains on `preflight`, `close-check`, and `goal close`).
   - `ro status` reports explicit diagnostics (`ok: false`) when canonical goal detail or acceptance inputs are malformed instead of silently zeroing open counts, exposes `Satisfied` and `Paused` goals cleanly (`--full` audit breakdown + `awaiting_judgement`), and `ro next` checks `audit` and `surfaces check` readiness before recommending `close_goal` while escalating exhausted work retries, reflecting per-goal `test_registry` completeness, and listing governing behaviors & runnable next command.
   - Add `ro goal pause`, `ro goal block`, `ro goal resume` (`Paused | Blocked -> Active`, breaking migration deadlocks), `ro goal cancel` (`CON-01` approved, allowed from `Active`, `Paused`, `Blocked`, `AwaitingHuman`, and `Satisfied` -> `Cancelled`, returning carried findings), `ro goal amend` (criteria, constraints, `--preserves`/`--retires`, wording corrections, outcomes, `--decision --proposal`), and strengthen `ro goal accept` (`outcome_unreviewed` check + carried-finding resolution fan-out).

2. **Slice 2 — Write-Time Guardrails, Behavior Defect/Retire, `work waive` & `Effort to fix` (`O-c69e92fb`):**
   - Enforce terminal-goal refusals (`Accepted | Cancelled` rejected with `invalid_state_transition`) plus non-empty/existing subject/summary/title checks on `ro evidence record` and `ro finding add`. Enforce existing `Confirmed` area/outcome checks and non-empty statements/criteria/`applies_to` in `ro outcome add`, `ro goal create`, and `ro behavior add`, and bind `statement` into `ro outcome confirm` `action_digest`.
   - Add `ro behavior report-defect` and `ro behavior amend --resolves-defect` (restoring `Defect -> Active` cleanly and clearing `last_acknowledged` on statement changes), and fix `ro behavior list --applies-to` to omit `Retired` behaviors by default unless `--status retired|all` is passed. Harden `ro behavior retire` with `CON-01` human approval + non-empty `--reason`, `.ro/behavior-defects/<B>.json` cleanup, carried-finding resolution/refusal, and open-goal preservation enforcement.
   - Remove silent `--claim "completed"` defaulting on `ro work done` (require explicit justified non-empty `--claim` + criterion check and pre-commit anchor/overlap checks), add `ro work waive` (`CON-01`/assessed-decision gated, refusing `required_repair`), and require `--evidence` on `ro finding resolve` for review-originated findings.
   - Resolve `IDEA-2026-12-effort-to-fix-finding-reviews` `Q-0001` & `Q-0002`: store structured `effort_to_fix: Option<{ size: "trivial"|"small"|"medium"|"large", scope?: String }>` (`#[serde(default)]` for legacy `.ro/` records); add CLI `--effort <trivial|small|medium|large>` + optional `--effort-scope <TEXT>` on `ro finding add` (plus MCP `ro_finding_add` `effort_to_fix: { size, scope? }`); require `effort_to_fix` (`size` in closed set) on every blocking and minor finding emitted in `ro-adversarial/1` reports (`invalid_finding_effort` on omission/invalid value); render **Effort to fix** in **Before you accept** only when at least one finding in that section carries an effort estimate so legacy goals retain byte-identical acceptance digests (`B-e329adf1`); and add `ro area rename|merge`, `ro outcome amend|reject|retire`, filtered `--history` list views, and cross-goal `ro bugs`.

3. **Slice 3 — Pre-Goal Discovery & 3-Level Plan Funnel (`O-560e9004`):**
   - Keep `IdeaStatus::Active` (`"active"`) as the single canonical open idea state (normalizing legacy `"open"` and `"promoted"` to `Active` on load/import); retire terminal `ro idea promote` (pointing to `ro idea to-plan` and `ro idea to-goal`) so ideas remain `Active` with linked `plan_ids`/`goal_ids`. Add `ro idea refine`, `ro idea evaluate`, `ro idea rename`, `ro idea reopen`, and structured discovery fields (`need`, `assumptions`, `open_questions`, `evaluations`, `tags`, `--history`, `--idea` single view).
   - Canonical `.ro/plans/<id>.json` stores status, content approval digest, and `markdown_path` linking `.ro/plans/YYYY-MM-<name>.md` (legacy JSON-only plans with `markdown_path: None` continue listing and closing cleanly). Upgrade `ro plan create` to validate `--idea` exists and is `Active` (or `--defect <B-ID>` exists), link the plan ID onto the idea, and initialize `.ro/plans/YYYY-MM-<name>.md` using the 3-level structure. Add `ro plan specify` (`--preserves`/`--retires` and `### Work`/`### Input forms`/`### Outcome delta`/`### Behavior delta` parser), content-digest `ro plan approve` (`plan_not_approved` / `plan_digest_mismatch` added to `CoreErrorCode`), `ro plan slice` (`--defer`/`--drop`/`--undrop`), `ro plan ready`/`unready`, `ro plan emit`, `ro plan to-goal`, `ro plan drop`, and remainder checking (`unresolved_defects`, `unminted_work`, `unkept_forecast`, `dropped_promises`, `plan_has_no_goals`) on `ro plan close`.

4. **Slice 4 — Targeted Test Registry, Runner Hardening, Git Hooks & `FIND-0004` (`O-de55f027`):**
   - Upgrade `ro test registry init|add|pending|remove|show` and wire `ro test run` to execute per-goal `test_registry` entries (with per-entry `PASS`/`PENDING`/`FAIL`, changed-file staleness invalidation, and `inputs_digest`), instead of only `.ro/tests.json`. Add multi-pattern `ro test configure` (`pre_verify`, presets), `ro test all` (`--path`, `--rerun-failed`, `--dry-run`, auto defect filing on failed `verifies:` tests), `ro test-paths [set]`, and `ro test-inputs [set]` with input-stability snapshots.
   - Add model-ladder rotation and unreachable-only fall-through to `ro run` (`acp.rs`), enforce `WorkspaceSnapshot` write-protection on read-only `Exec` rungs (`ro run --role advisor|certifier`), persist `.ro/runs/` output artifacts + `run.*` events, and support `--plan`/`--round`/`--timeout`. Add `ro models set`, `ro models provider`, `ro envelope show|set` (surfaced in certification briefs), and `ro hooks install` / `ro hooks run` (enforcing `ro close-check` on merge/push to `main`).
   - Resolve `FIND-0004` across **all three** staged binaries (`ro`, `ro-mcp`, and `acp_stub_agent`) in `crates/ro-integration-tests/tests/parity_32_1_3.rs` via atomic staging and bounded `ETXTBSY` retry (`cfg!(unix)` `errno 26` + `ExecutableFileBusy`) on every staged spawn/output site plus deterministic recovery/exhaustion/fail-fast tests.

5. **Slice 5 — Complete Multi-Agent Surfaces, Standing Rules & Adopter Self-Containment (`O-cc11664f`, `O-a58c4099`, `O-8f089489`):**
   - Keep `ro init` free of implicit root-file writes (`ro surfaces sync` remains explicit; update existing close-gate test fixtures in `ro_core_engine` and `ro_cli_e2e` to sync surfaces before closing). Expand `ro-surfaces` templates, managed surface roots (explicitly adding literal root `AGENTS.md` and `CLAUDE.md` only), and `SurfaceManager` to ship all 7 skills (`ro`, `ro-idea`, `ro-plan`, `ro-prototype`, `ro-goal`, `ro-run`, `ro-bug`) across `.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, and `.github/prompts/`, plus `AGENTS.md`, `CLAUDE.md`, `openai.yaml`, `--dry-run`, retired-skill pruning, instruction-size/orphan checks, and `ro agents list` / `ro agents eject`.
   - Preserve `CON-06` `SurfaceUnownedConflict` refusal by default on unknown user-authored files; add `CON-01`-approved `--replace-gdd-surfaces` on `ro surfaces sync` that adopts/replaces ONLY pre-existing files carrying verifiable legacy GDD-generated markers (`<!-- Process designer: Rodney Willis -->`, `<!-- constitution: sha256:`, or legacy GDD skill headers) so cutover from `.gdd/` succeeds without weakening `CON-06`.
   - Fix `SurfaceManager::check()` and `ro preflight` / `ro close-check` / `ro goal close` to fail closed (`ok: false`, exit `1`) when `.ro/surfaces-manifest.json` is absent.
   - Bake both standing rules (`O-a58c4099`: bug -> property test; implicit invariants -> formal proof/counterexample) and `Effort to fix` instructions into managed `ro` surfaces and `ro review`/`ro certify` briefs, and prove clean-room adopter CI self-containment (`O-8f089489`: fresh single-commit checkout with zero `.gdd/` or `.gdd-controller/` directories passes both clean-room CLI workflows and workspace build/test verification cleanly).

6. **Slice 6 — True Lossless `ro migrate-from-gdd` & Self-Contained Dogfood Cutover Dry-Run (`O-69e18148`):**
   - Upgrade `crates/ro-core/src/migrate.rs` so `ro migrate-from-gdd` imports every canonical legacy field without loss: `.gdd/goals/*/registry.json`, `.gdd/test-paths.json`, `graph.edges` (`depends_on`/`satisfies`/`blocked_by`/`derived_from`/`verifies` stored passively on the migrated goal record), `behavior.{last_acknowledged,creation,file_grain,source}`, `goal.provenance`, `work_item.{block_reason,fail_reason,superseded_by,retry_count}`, `finding.{decision_id,approval_receipt_id,carried_*}`, `evidence.{admissible,inadmissible_*}`, directory-backed plans (`.gdd/plans/<name>/`), `idea.{plan_ids,goal_ids}` (normalizing legacy `"open"` and `"promoted"` -> `"active"`), and `goal.status == "migrated"` (normalized to canonical `GoalStatus::Accepted` with preserved `legacy_status: Some("migrated")`). Clarify post-migration `CON-04` pinning: `ro migrate-from-gdd` prints exact human `ro config pin` commands without forging `.ro/config-pins.json`.
   - Ship a deterministic offline dogfood cutover test against a **committed, self-contained scrubbed fixture snapshot** inside `ro-integration-tests/fixtures/` (never reading live repo-root `.gdd/` at runtime, preserving `O-8f089489` post-cutover and in adopters): copy the fixture into a temporary repo, run `ro migrate-from-gdd`, remove `.gdd/` and `.gdd-controller/`, run `ro surfaces sync --replace-gdd-surfaces`, verify unpinned `ro test run` refusal followed by `CON-01` `ro config pin` + passing `ro surfaces check`, `ro audit`, `ro status`, `ro next`, `ro close-check`, and `ro goal acceptance-report` with zero lost records.

## Specifications

```mermaid
stateDiagram-v2
  [*] --> Active: goal start / resume
  Active --> AwaitingHuman: decide request (requires_human)
  AwaitingHuman --> Active: decide answer (CON-01 + valid option)
  Active --> Paused: goal pause
  Active --> Blocked: goal block
  Paused --> Active: goal resume
  Blocked --> Active: goal resume
  Active --> Satisfied: goal close (HEAD + dirty + surfaces + audit + cert PASS)
  Active --> Cancelled: goal cancel (CON-01)
  Paused --> Cancelled: goal cancel (CON-01)
  Blocked --> Cancelled: goal cancel (CON-01)
  AwaitingHuman --> Cancelled: goal cancel (CON-01)
  Satisfied --> Cancelled: goal cancel (CON-01)
  Satisfied --> Accepted: goal accept --reviewed (CON-01 + outcomes reviewed + carried fan-out)
```

```mermaid
erDiagram
  IDEA_RECORD ||--o{ PLAN_METADATA : "to-plan (stays Active)"
  PLAN_METADATA ||--o| PLAN_MARKDOWN : "markdown_path (3-level)"
  PLAN_METADATA ||--o{ GOAL_RECORD : "emit / to-goal (content digest)"
  GOAL_RECORD ||--o{ PROPOSAL_RECEIPT : "decide propose / proposal assess"
  GOAL_RECORD ||--o{ TEST_REGISTRY_ENTRY : "registry init/run/pass"
  GOAL_RECORD ||--o{ FINDING_ENTRY : "consequence + effort_to_fix"
  BEHAVIOR_RECORD ||--o| BEHAVIOR_DEFECT : "report-defect / --resolves-defect"
```

### Acceptance criteria

**Slice 1: Close-Gate Integrity, Decision Safety, `status`/`next` & Goal Lifecycle**
Outcome: `O-bab8093f`
1. `ro decide request` rejects fewer than 2 distinct non-empty `--option` values (`invalid_argument`) and moves an `Active` goal to `AwaitingHuman` whenever human input is required; `ro decide propose` and `ro proposal assess` record a single-use advisor assessment receipt bound to `(decision_id, proposal_id, option)`; `ro decide resolve` refuses options absent from recorded options (`invalid_argument`) and refuses agent self-resolution when no unconsumed assessment receipt exists; `ro decide answer` verifies `CON-01` proof and releases `AwaitingHuman` and blocked holds.
2. `ro goal close`, `ro preflight`, and `ro close-check` (when `--head` is omitted) resolve current git `HEAD` instead of skipping commit-SHA attestation on latest test and certification runs; `ro goal close` enforces clean working tree (`git_dirty`) and current surface checks; `ro audit` verifies every success criterion and constraint has admissible passing evidence and includes a goal's secondary outcomes when checking for `Defect` behaviors; `ro close-check` without `--goal` unambiguously discovers the active goal from branch/commit or fails closed on ambiguity.
3. `ro status` reports explicit failure diagnostics (`ok: false`) when canonical goal data or acceptance inputs are corrupt instead of silently zeroing open counts, displays `Satisfied` and `Paused` goals cleanly (`--full` audit summary), and `ro next` checks audit and surface readiness before emitting a close recommendation while escalating exhausted work retries.
4. `ro goal pause`, `ro goal block`, `ro goal resume` (`Paused | Blocked -> Active`), `ro goal cancel` (`CON-01` approved, transitioning non-terminal or satisfied goals to `Cancelled` and returning carried findings), `ro goal amend` (criteria, constraints, `--preserves`/`--retires`, outcomes, `--decision --proposal`), and `ro goal accept` (`outcome_unreviewed` refusal + carried-finding resolution fan-out) enforce closed transitions and pass deterministic offline property tests plus a checked-in formal invariant proof matrix.

**Slice 2: Write-Time Guardrails, Behavior Defect/Retirement, `work waive` & `Effort to fix`**
Outcome: `O-c69e92fb`
1. `ro evidence record` and `ro finding add` refuse terminal `Accepted | Cancelled` goals (`invalid_state_transition`) and reject empty summaries, empty titles, or missing/empty subjects; `ro outcome add`, `ro goal create`, and `ro behavior add` validate existing `Confirmed` areas/outcomes and non-empty statements/criteria/paths at write time; `ro outcome confirm` binds the outcome statement into its `CON-01` confirmation digest.
2. `ro behavior report-defect` marks the target behavior defective cleanly; `ro behavior amend --resolves-defect` restores `Active` status and clears stale acknowledgment stamps when statement wording changes; `ro behavior list --applies-to` omits `Retired` behaviors by default unless explicitly filtered; `ro behavior retire` requires `CON-01` human approval and non-empty `--reason`, cleans up defect metadata, guards against stranded carried findings, and respects open-goal preservation promises.
3. `ro work done` refuses missing or unjustified empty `--claim` (`invalid_argument`) and enforces pre-commit anchor/overlap checks; `ro work waive` requires `--reason` plus human or assessed approval while refusing required repairs; `ro finding resolve` requires `--evidence` for review-originated findings; structured effort metadata (`--effort trivial|small|medium|large` + optional `--effort-scope`) is supported across `ro finding add|list`, `ro_finding_add`, strict adversarial report validation (`invalid_finding_effort` on omission), and acceptance reports (rendered only when populated so legacy acceptance digests remain byte-identical); and `ro area rename|merge`, `ro outcome amend|reject|retire`, `--history` filters, and `ro bugs` pass offline property tests plus a checked-in formal invariant proof matrix.

**Slice 3: Durable Ideas & Three-Level Markdown Plan Funnel**
Outcome: `O-560e9004`
1. Canonical idea state uses `Active` (normalizing legacy `open` and `promoted` records on load/import); `ro idea promote` fails cleanly with guidance pointing to `ro idea to-plan` and `ro idea to-goal` so ideas remain `Active` with linked plan and goal identifiers; `ro idea refine`, `ro idea evaluate`, `ro idea rename`, and `ro idea reopen` persist discovery fields and revision stamps with `--history` and single-idea reads.
2. `ro plan create` validates that any linked idea exists and is `Active` (or that any linked defect behavior exists), updates the idea's plan links, writes canonical plan metadata paired with a three-level markdown file (`Concept`, `Workflows`, `Specifications`), and preserves clean listing/closing of legacy metadata-only plans; `ro plan specify` validates `--preserves`/`--retires` and parses authored work rows, input forms, and outcome/behavior deltas (`_None yet._` refused on required conversion).
3. `ro plan approve` stamps a content digest via `CON-01` approval and invalidates prior approval (`plan_not_approved` / `plan_digest_mismatch`) when substantive sections change after approval; `ro plan slice` (`--defer`/`--drop`/`--undrop`), `ro plan ready`/`unready`, `ro plan emit`, `ro plan to-goal`, `ro plan drop`, and remainder-checked `ro plan close` pass deterministic offline property tests plus a checked-in formal invariant proof matrix.

**Slice 4: Targeted Test Registry, Runner Hardening, Git Hooks & `FIND-0004`**
Outcome: `O-de55f027`
1. `ro test registry init|add|pending|remove|show` tracks per-entry `PASS`/`PENDING`/`FAIL` and changed-file staleness per goal, and `ro test run` executes the goal's required test registry entries rather than unconditionally falling back to repo-wide patterns; `ro test configure` supports multi-pattern targeted/coarse suites plus `pre_verify` checks, `ro test all` supports `--path`/`--rerun-failed`/`--dry-run` and defect filing on failing behavior tests, and `ro test-paths [set]` plus `ro test-inputs [set]` manage test discovery scopes and input-stability checks.
2. `ro run` rotates pinned model ladders with unreachable-only fall-through, enforces read-only workspace tamper guards on read-only rungs (including `--role advisor|certifier --plan <FILE>`), persists durable run logs and events, and pairs cleanly with `ro models set`, `ro models provider`, `ro envelope show|set` (included in certification briefs), and `ro hooks install` / `ro hooks run` (enforcing `ro close-check` on merge/push to `main`).
3. `FIND-0004` is closed across all staged binaries (`ro`, `ro-mcp`, and the ACP stub binary) in the parity suite via atomic staging, bounded Unix-errno busy-executable spawn retries, and deterministic recovery/exhaustion/fail-fast tests, verified alongside Slice 4 offline property tests and a checked-in formal invariant proof matrix.

**Slice 5: Complete Multi-Agent Surfaces, Standing Rules & Adopter CI Self-Containment**
Outcome: `O-cc11664f`
1. `ro surfaces sync` packages and manages all 7 skills (`ro`, `ro-idea`, `ro-plan`, `ro-prototype`, `ro-goal`, `ro-run`, `ro-bug`) across all supported agent directories plus root `AGENTS.md` and `CLAUDE.md`, `openai.yaml`, `--dry-run`, and retired-skill pruning, while preserving default `CON-06` refusal (`SurfaceUnownedConflict`) on arbitrary user files and providing explicit `CON-01`-approved `--replace-gdd-surfaces` replacement strictly for verifiable legacy GDD-generated files; `ro agents list` and `ro agents eject` list and cleanly fork bundled templates.
2. `ro surfaces check`, `ro preflight`, `ro close-check`, and `ro goal close` fail closed (`ok: false`, exit `1`) whenever the surfaces manifest is absent (after syncing updated close-gate test fixtures cleanly), detect unmanaged orphans and oversized instruction files, and include both standing verification rules (`O-a58c4099`) and `Effort to fix` instructions in managed templates and adversarial review/certification briefs.
3. Offline clean-room adopter verification creates a fresh single-commit git repository with zero `ro-core` history and zero legacy `.gdd`/`.gdd-controller` files (`O-8f089489`), confirming both standalone adopter CLI governance (`ro init`, `ro surfaces sync`, `ro surfaces check`, `ro audit`) and full workspace build/test execution succeed offline with zero references to `ro-core`-only history, alongside Slice 5 property tests and a checked-in formal invariant proof matrix.

**Slice 6: True Lossless `ro migrate-from-gdd` & Self-Contained Dogfood Cutover Dry-Run**
Outcome: `O-69e18148`
1. `ro migrate-from-gdd` losslessly imports per-goal test registries, `test-paths.json`, goal graph edges (stored passively on the migrated goal), behavior acknowledgment/creation/grain/source metadata, goal provenance, work retry/reason/supersede fields, finding decision/receipt/carry fields, evidence inadmissibility metadata, directory-backed plans, idea plan/goal links (normalizing legacy `open`/`promoted` ideas to `Active`), and `migrated` goals (normalized to `Accepted` with preserved legacy status metadata), printing explicit human `ro config pin` instructions without forging config pins.
2. An offline dogfood cutover test runs exclusively against a self-contained committed legacy fixture snapshot (never reading live repo-root legacy directories at runtime), executes `ro migrate-from-gdd`, removes legacy directories, runs `ro surfaces sync --replace-gdd-surfaces` with `CON-01` proof, verifies unpinned runner refusal followed by human config pinning and clean `ro surfaces check`, `ro audit`, `ro status`, `ro next`, `ro close-check`, and `ro goal acceptance-report` execution with zero lost records, alongside Slice 6 property tests and a checked-in formal invariant proof matrix.

### Input forms

- **Decision & goal lifecycle flags (`--option`, `--choice`, `--proposal`, `--requires-human`, `--preserves`, `--retires`, `--why`)** — CLI arguments & JSON payloads — accepts: `>= 2` distinct trimmed non-empty options, exact membership of `--choice`/`--option` in recorded options, valid `B-*` IDs, and unconsumed passing `proposal_assessment` receipts when resolving non-human decisions — because: empty or out-of-set choices and unassessed self-resolutions bypass governance gates — otherwise: `invalid_argument`, `invalid_state_transition`, or `not_found`.
- **Write-time entity & effort fields (`--area`, `--outcome`, `--idea`, `--defect`, `--subject-id`, `--claim`, `--effort`, `--effort-scope`)** — CLI arguments, MCP tool payloads, & `ro-adversarial/1` reports — accepts: existing `Confirmed` areas/outcomes, `Active` existing ideas or non-retired defects, non-empty trimmed claims/subjects/summaries, `--effort` in `trivial|small|medium|large`, optional non-empty control-free `--effort-scope` (rejected when `--effort` is absent), and mandatory effort sizing on `ro-adversarial/1` findings — because: unvalidated cross-references, terminal-goal writes, default `"completed"` claims, and missing finding effort impair triage — otherwise: `invalid_argument`, `invalid_state_transition`, `not_found`, or `invalid_finding_effort`.
- **Three-level plan markdown & slice controls (`### Work`, `### Acceptance criteria`, `### Input forms`, `--slice`, `--defer`, `--drop`)** — plan markdown files & CLI flags — accepts: closed 9 capabilities (`architecture`, `clarify`, `deliver`, `design`, `document`, `implement`, `operate`, `plan`, `verify`), confirmed or proposed `O-*` outcome refs, resolved content digests matching approved plan SHA-256, and non-empty drop reasons — because: malformed plan headings or stale digests allow unreviewed edits into emitted goals — otherwise: `invalid_argument`, `plan_not_approved`, or `plan_digest_mismatch`.
- **Test registry patterns, runner flags, hooks & surfaces (`--pattern`, `--command`, `--coarse-command`, `--harness`, `--plan`, `--target`, `--replace-gdd-surfaces`, `--dry-run`)** — test configs, git hook invocations, surface manifests — accepts: workspace-confined globs, `CON-03` zero-shell argv templates or approved presets, explicit `--harness` matches, dash-free git revisions, known `SurfaceTarget` names free of symlinks/junctions/case-collisions, and verifiable legacy GDD markers only when `--replace-gdd-surfaces` is CON-01-approved — because: unpinned or shell-interpolated runners and unowned/symlinked surface paths violate `CON-01`..`CON-06` — otherwise: `config_unapproved`, `path_outside_workspace`, `readonly_harness_violation`, `SurfaceUnownedConflict`, or `SymlinkOrReparsePointForbidden`.
- **Legacy `.gdd/` migration trees (`.gdd/goals/*/registry.json`, `.gdd/test-paths.json`, `.gdd/plans/*/`, `graph.json`, `goal.json`, `idea.json`)** — migration input directories & JSON/JSONL files — accepts: schema-valid GDD `32.1.3+` records, relative non-symlink files, recognized statuses (`migrated`, legacy `promoted`/`open`, `paused`, `blocked`, `satisfied`, `accepted`, `cancelled`), and known deferred directory exclusions — because: silent drops or symlink traversal during cutover would corrupt `.ro/` canonical history — otherwise: `migration_source_invalid` or `SymlinkOrReparsePointForbidden`.

**Departs from the obvious**
- Retiring `ro idea promote` keeps legacy `"open"` and `"promoted"` JSON values decodable by normalizing them to canonical `Active` rather than breaking existing files on disk.
- `effort_to_fix` uses optional `#[serde(default)]` decoding on canonical findings and optional rendering in acceptance reports so legacy `.ro/` goals keep identical acceptance digests, whereas new `ro-adversarial/1` advisor/certifier reports require explicit effort estimates on every blocking or minor finding (`invalid_finding_effort`).
- `ro close-check` without `--goal` resolves the goal from git branch naming (`goal/<GOAL-ID>`) or commit metadata only when unambiguous, failing closed on zero or multiple matches instead of guessing.
- `ro surfaces sync --replace-gdd-surfaces` verifies recognizable legacy GDD header/skill markers before overwriting pre-existing unowned files, still refusing arbitrary user-authored files with `SurfaceUnownedConflict`.
- `ro migrate-from-gdd` imports `goal.status == "migrated"` as `Accepted` with preserved `legacy_status` metadata and leaves `.ro/config-pins.json` to explicit human `ro config pin` rather than forging pins.

### Work

- **Implement Slice 1 close-gate HEAD attestation (close, preflight, close-check), audit SC/CON evidence and secondary_outcomes defect checks, and status/next diagnostics** — implement — `crates/ro-core/src/engine.rs`, `crates/ro-core/src/error.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs` — slice 1
- **Implement Slice 1 decision validation (`decide request/propose/assess/resolve/answer/reassess`), goal lifecycle (`pause/block/resume/cancel/amend`), and `goal accept` outcome/carried fan-out** — implement — `crates/ro-core/src/engine.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/acp.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-1.md` — slice 1
- **Verify Slice 1 close-gate, decision state-machine, goal lifecycle property tests, bug-to-property regressions, and `docs/invariants/batch-2b-slice-1.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — slice 1
- **Implement Slice 2 write-time referential/terminal guards, `behavior report-defect`/`--resolves-defect`/`applies-to` active filter/`CON-01` retire, `work done`/`waive`, and `area`/`outcome`/`bugs` views** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/error.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs` — slice 2
- **Implement Slice 2 `Effort to fix` schema, CLI/MCP `ro_finding_add`, strict `ro-adversarial/1` validation, and conditional `BeforeYouAcceptReport` digest-safe rendering** — implement — `crates/ro-core/src/types.rs`, `crates/ro-core/src/adversarial.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-mcp/src/registry.rs`, `crates/ro-mcp/src/staging.rs`, `crates/ro-mcp/src/server.rs`, `docs/invariants/batch-2b-slice-2.md` — slice 2
- **Verify Slice 2 write-validation, `Effort to fix` compatibility, behavior defect/retirement invariants, property tests, and `docs/invariants/batch-2b-slice-2.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**`, `crates/ro-mcp/tests/**` — slice 2
- **Implement Slice 3 `Active` open-remainder idea commands (`refine`, `evaluate`, `rename`, `reopen`, `to-plan`, `to-goal`) and 3-level plan `.json`+`.md` parser/emitter (`create`, `specify`, `slice`, content-digest `approve`, `ready`/`unready`, `emit`, `to-goal`, `drop`, `close`)** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/error.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-3.md` — slice 3
- **Verify Slice 3 idea/plan round-trip parsing, `plan_not_approved`/`plan_digest_mismatch`, slice remainder property tests, and `docs/invariants/batch-2b-slice-3.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — slice 3
- **Implement Slice 4 executable per-goal `detail.test_registry`, `test configure`/`all`/`test-paths`/`test-inputs`, and `FIND-0004` bounded `ETXTBSY` retries across `ro`, `ro-mcp`, and `acp_stub_agent` in `parity_32_1_3.rs`** — implement — `crates/ro-core/src/engine.rs`, `crates/ro-core/src/types.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-integration-tests/tests/parity_32_1_3.rs` — slice 4
- **Implement Slice 4 rotated workspace-guarded `ro run` ladder with `.ro/runs/` artifacts, `models set`/`provider`, `envelope show|set`, and `hooks install`/`run`** — implement — `crates/ro-exec/src/**`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/adversarial.rs`, `crates/ro-cli/src/acp.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-4.md` — slice 4
- **Verify Slice 4 targeted registry execution, `ro run` rotation/guard invariants, hooks E2E, `FIND-0004` ETXTBSY tests, property tests, and `docs/invariants/batch-2b-slice-4.md` proofs** — verify — `crates/ro-exec/tests/**`, `crates/ro-core/tests/**`, `crates/ro-cli/tests/**`, `crates/ro-integration-tests/tests/**` — slice 4
- **Implement Slice 5 complete 7-skill multi-agent templates, literal root `AGENTS.md`/`CLAUDE.md`, `--dry-run`/pruning, `agents list`/`eject`, `--replace-gdd-surfaces`, fail-closed `SurfaceManager::check` on missing manifest, standing rules (`O-a58c4099`), and clean-room adopter checks (`O-8f089489`)** — implement — `crates/ro-surfaces/src/**`, `crates/ro-surfaces/templates/**`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/adversarial.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2b-slice-5.md` — slice 5
- **Verify Slice 5 manifest fail-closed checks, updated close-gate tests, 7-skill collision/drift property tests, clean-room adopter CI self-containment (`O-8f089489`), and `docs/invariants/batch-2b-slice-5.md` proofs** — verify — `crates/ro-surfaces/tests/**`, `crates/ro-core/tests/**`, `crates/ro-cli/tests/**`, `crates/ro-integration-tests/tests/**` — slice 5
- **Implement Slice 6 lossless `ro migrate-from-gdd` field/registry/edge/test-paths/directory-plan/`migrated`-status import and self-contained fixture dogfood cutover harness** — implement — `crates/ro-core/src/migrate.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-integration-tests/fixtures/**`, `docs/invariants/batch-2b-slice-6.md` — slice 6
- **Verify Slice 6 scrubbed-fixture dogfood migration, zero-loss parity property tests, cutover workflow E2E, and `docs/invariants/batch-2b-slice-6.md` proofs** — verify — `crates/ro-core/tests/**`, `crates/ro-integration-tests/tests/**` — slice 6

### Outcome delta

**Deliver** — `O-8f089489` (confirmed standing outcome: adopter repository self-containment and CI safety), `O-a58c4099` (confirmed standing outcome: standing property-test and implicit-invariant rules in `ro` surfaces and adversarial briefs), plus the six Batch 2B slice outcomes (`O-bab8093f`, `O-c69e92fb`, `O-560e9004`, `O-de55f027`, `O-cc11664f`, `O-69e18148`) once confirmed by Rodney Willis.

**Change** — None; existing confirmed outcomes retain their current wording.

**Propose** — `O-bab8093f` (`AREA-delivery-engine`, Slice 1), `O-c69e92fb` (`AREA-delivery-engine`, Slice 2), `O-560e9004` (`AREA-delivery-engine`, Slice 3), `O-de55f027` (`AREA-authority-and-execution`, Slice 4), `O-cc11664f` (`AREA-surfaces-mcp-ci`, Slice 5), and `O-69e18148` (`AREA-durable-storage`, Slice 6) — all proposed under `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` and awaiting confirmation by Rodney Willis.

### Behavior delta

**Keep** — 37 active behaviors bound in `--preserves` whose contracts remain unchanged across Batch 2B: `B-06ae8a8c`, `B-0d3e225c`, `B-19179964`, `B-21d2e70d`, `B-25f0e11d`, `B-33d7a639`, `B-362d9391`, `B-45b20b40`, `B-4c6f9b78`, `B-50a547a2`, `B-5347bd4e`, `B-557b9ed2`, `B-5a9151e0`, `B-637ecd5f`, `B-69609a91`, `B-6e2d990a`, `B-76792827`, `B-7ea9906e`, `B-821ddea9`, `B-8c960fe6`, `B-8f4e16b5`, `B-8f569804`, `B-96fac8f1`, `B-974d9aa0`, `B-a1d585a4`, `B-acf1cf27`, `B-af9be405`, `B-b36e6199`, `B-b89ea4ef`, `B-bc9951a2`, `B-c022dbe9`, `B-c9e94d51`, `B-d348840a`, `B-dd4146d7`, `B-f561e319`, `B-f8c74d39`, `B-f9757c72`.

**Replace** — None; no existing behavior is invalidated or retired (`--retires` empty).

**Amend** — 16 active behaviors intentionally extended or tightened by Batch 2B (excluded from `--preserves`, updated via `behavior amend` in their owning slice):
- Slice 1: `B-29645faa` (audit SC/CON evidence + secondary_outcomes checks), `B-65bcbba4` (`close-check`/`preflight`/`goal close` HEAD attestation, branch goal discovery, clean-tree & surfaces gates), and `B-21f4df25` (RoEngine decision option/assessment validation, status/next visibility, and goal pause/block/resume/cancel/amend/accept updates).
- Slice 2: `B-7e012129` (tightened write-time referential/terminal guards and retiring `idea promote` -> `idea to-plan`/`to-goal`), `B-945b55cd` (`behavior report-defect`, `--resolves-defect`, default active `--applies-to` filter, `last_acknowledged` clearing, and `CON-01` retire), `B-1c3cce70` & `B-e329adf1` (backward-compatible optional `effort_to_fix` on `FindingRecord` and conditional `BeforeYouAcceptReport` rendering), `B-a0f76f7c` (`ro-adversarial/1` `effort_to_fix` validation), and `B-4dbe8dfe` (`ro-mcp` `ro_finding_add` `effort_to_fix` and write-guard parity).
- Slice 4: `B-e4708bec` (`parity_32_1_3` atomic staging and bounded `ETXTBSY` retry on `ro`, `ro-mcp`, and `acp_stub_agent` for `FIND-0004`) and `B-c85c32f6` (`ro run` rotated ladder dispatch, read-only guard, and `.ro/runs/` persistence).
- Slice 5: `B-f84248fd` (expanded managed surface roots for root `AGENTS.md`/`CLAUDE.md`, `--replace-gdd-surfaces`, and fail-closed `SurfaceManager::check` on missing manifest), `B-c4f986cd` (7-skill multi-agent templates + standing verification rules + `Effort to fix`), and `B-0bf8e637` (expanded daily-driver CLI command surface with `CON-01`..`CON-06` offline parity preserved).
- Slice 6: `B-51caa3af` & `B-74ab0d91` (`ro migrate-from-gdd` full lossless import of registries, `test-paths.json`, passive `graph.edges`, directory plans, and `"migrated"` goals).

**Establish** — Narrow verified behaviors per Batch 2B slice under `O-bab8093f`, `O-c69e92fb`, `O-560e9004`, `O-de55f027`, `O-cc11664f`, and `O-69e18148`, captured at completion and paired with `verifies:` property and E2E tests.

### Technical requirements

- **Standing Process Rule 1 (Bug-to-Property-Test):** Every bug fixed and every Verdict `4` / `FIND-0004` / workflow defect resolved across Slices 1–6 must be backed by a deterministic offline property test in `cargo test --offline`. Source: Rodney Willis directive (`IDEA-2026-12-property-tests-and-invariant-proofs`, `O-a58c4099`), mandatory `Constraint` on all 6 emitted slices.
- **Standing Process Rule 2 (Implicit-Invariant Audit & Proof/Counterexample Deliverable):** Every slice must ship a checked-in proof matrix `docs/invariants/batch-2b-slice-{1..6}.md` enumerating implicit state, lock, index, digest, confinement, `CON-01`..`CON-06`, and migration invariants paired with either a closed formal proof or a discovered counterexample eliminated by regression property tests. Source: Rodney Willis directive (`IDEA-2026-12-property-tests-and-invariant-proofs`, `O-a58c4099`), mandatory `Constraint` on all 6 emitted slices.
- **Closed Input Forms & Fail-Closed Refusals (Rule 17):** Every new CLI, MCP, plan-markdown, and migration parser recognizes closed option/status/capability sets, refuses unrecognized inputs using typed `CoreErrorCode` / `ApprovalErrorCode` values (`invalid_argument`, `invalid_state_transition`, `not_found`, `plan_not_approved`, `plan_digest_mismatch`, `invalid_finding_effort`, etc.), and includes explicit default-branch unit/property tests. Source: repo `AGENTS.md` / `.gdd-controller/controller/code-quality-policy.md`.
- **Cross-Platform Offline Purity & Security Preservation (`CON-01`..`CON-06`):** `cargo test --offline --workspace --locked` must pass cleanly on Linux (`ubuntu-latest`), macOS (`macos-latest`), and Windows (`windows-latest`) with zero Node.js runtime dependency, zero network access in tests, `FixedClock` restricted strictly to `#[cfg(test)]`, zero shell wrappers (`CON-03`), `CON-04` config pinning, `CON-01` person proofs on human actions, and full clean-room adopter CI self-containment (`O-8f089489`). Source: `Cargo.toml`, `B-0bf8e637`, `O-8f089489`.
