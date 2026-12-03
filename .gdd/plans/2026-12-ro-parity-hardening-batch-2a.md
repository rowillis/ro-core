Plan: Ro-parity-hardening-batch-2a
===============================================================================

> Status: Closed
> Idea: IDEA-2026-12-ro-parity-hardening-batch-2a
> Created: 2026-12-03
> Preserves: B-29645faa, B-7e012129, B-74ab0d91, B-c022dbe9, B-21d2e70d, B-21f4df25, B-821ddea9, B-8c960fe6, B-0bf8e637, B-b36e6199, B-76792827, B-637ecd5f, B-af9be405, B-362d9391, B-a0f76f7c, B-bc9951a2, B-0d3e225c, B-4c6f9b78, B-c85c32f6, B-c9e94d51
> Approved-by: Rodney Willis
> Approved: 2026-12-03T20:54:58.715Z v1 sha256:b2065cb70733b7a9fa848602d1e70d11340a32117200528ca46229963b872d33
> Goals: GOAL-2026-12-ro-parity-hardening-batch-2a-behavior, GOAL-2026-12-ro-parity-hardening-batch-2a-detached-ro, GOAL-2026-12-ro-parity-hardening-batch-2a-evidence
> Goal: GOAL-2026-12-ro-parity-hardening-batch-2a-behavior, GOAL-2026-12-ro-parity-hardening-batch-2a-detached-ro, GOAL-2026-12-ro-parity-hardening-batch-2a-evidence
> Slice 1: emitted GOAL-2026-12-ro-parity-hardening-batch-2a-behavior
> Slice 2: emitted GOAL-2026-12-ro-parity-hardening-batch-2a-detached-ro
> Slice 3: emitted GOAL-2026-12-ro-parity-hardening-batch-2a-evidence

## Concept

Close the highest-impact Verdict 2 (`gdd`-ahead) parity gaps from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md) across three focused slices in the standalone Rust `ro` binary (`ro-store`, `ro-core`, `ro-cli`) while leaving GDD `32.1.3` active side-by-side and enforcing Rodney Willis's two new standing verification rules in every slice: (1) turn every bug fixed into a deterministic offline property test, and (2) identify all implicit state/storage/confinement invariants and formally prove them or produce and eliminate counterexamples.

```mermaid
flowchart TD
  subgraph Batch2A["Batch 2A: High-Impact Verdict 2 Parity & Invariant Rigor"]
    S1["Slice 1: Behavior Governance<br/>ro behavior amend | relocate | acknowledge | report-conflict<br/>Outcome O-1394d83e"]
    S2["Slice 2: Detached Close-Check & Audit Logs<br/>ro close-check --head & .ro/close-attempts/<br/>Outcome O-18bdb603"]
    S3["Slice 3: Finding, Evidence & Work Lifecycle<br/>evidence inadmissible | finding waive/carry/uncarry | work block/unblock/fail/retry/supersede<br/>Outcome O-fa6495fc"]
  end
  S1 --> S2 --> S3
  R1["Standing Rule 1:<br/>Every bug fixed -> deterministic offline property test"] -. governs .-> Batch2A
  R2["Standing Rule 2:<br/>All implicit invariants -> formal proof or counterexample + test"] -. governs .-> Batch2A
```

### Journey coverage

- **Originating idea:** `IDEA-2026-12-ro-parity-hardening-batch-2a` (derived from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md) Cluster 3 & Cluster 4 Verdict 2 priorities and Rodney Willis's standing verification rules directive on 2026-12-03).
- **Actors & triggers:**
  - *Coding or Coordinating Agent / Engineer:* updates behavior contracts safely (`ro behavior amend|relocate|acknowledge`), reports or resolves conflicts (`ro behavior report-conflict`, `amend --resolves-conflict`), runs non-mutating close checks against any git revision (`ro close-check`), disqualifies flawed evidence (`ro evidence inadmissible`), carries or uncarries advisory findings (`ro finding carry|uncarry`), and drives work-item lifecycle transitions (`ro work block|unblock|fail|retry|supersede`).
  - *Human Authority (`--approver` + `--proof` / `--proof-json` / interactive Solo TTY under `CON-01`):* resolves risk-acceptance decisions (`ro decide resolve`) and authorizes blocking finding waivers (`ro finding waive --decision <DEC-ID>`) using existing `ro` `CON-01` proof flags (never `--approved-by`).
- **Deferred Batch 2B/2C scope (explicitly excluded here):** `ro models set|resolve`, `ro test configure|all|prune`, pre-goal `idea evaluate|refine|rename|to-plan|to-goal`, `plan specify|ready|unready|slice|emit|to-goal`, filtered/tolerant list views (`--history`, `--tag`), and `SDEC-09` multi-goal release commands.

## Workflows

```mermaid
flowchart LR
  B["Behavior change needed"] --> B1["ro behavior amend / relocate / acknowledge"]
  B --> B2["ro behavior report-conflict"]
  B2 --> AUD["ro audit & ro close-check (--goal G | --head REV)"]
  EV["Flawed evidence / carried finding"] --> EW["ro evidence inadmissible / finding waive|carry|uncarry"]
  WK["Blocked or failed work"] --> WT["ro work block|unblock|fail|retry|supersede"]
  B1 --> AUD
  EW --> AUD
  WT --> AUD
  AUD --> CA["Persist .ro/close-attempts/*.json<br/>Inspect via ro close-attempts"]
```

```mermaid
sequenceDiagram
  actor Operator
  participant CLI as ro CLI / RoEngine
  participant RO as .ro/ Canonical Files
  participant Git as Git Repo / Read-Only Snapshot

  Operator->>CLI: ro close-check --goal G --head REV --json
  CLI->>Git: Validate REV (git rev-parse) & inspect committed snapshot at REV
  CLI->>RO: Read canonical goal/outcomes/behaviors/conflicts (strictly read-only)
  CLI->>Git: Run close-gate audit & commit-bound checks at REV without touching caller .ro/ or git tree
  CLI-->>Operator: Pass/refusal diagnostics (exit 0 or 1)
  Operator->>CLI: ro goal close --goal G --json
  CLI->>RO: Write immutable .ro/close-attempts/<attempt>.json on pass OR refusal
  CLI-->>Operator: Pass JSON or stderr refusal JSON containing attempt_record path
```

1. **Slice 1 — Behavior Governance (`O-1394d83e`):**
   - `ro behavior amend --id <B-ID> [--statement <S>] [--supports <O-ID>...] [--applies-to <GLOB>...] [--resolves-conflict <CONF-ID>]` amends an `Active` or `Defect` behavior (`Retired` refused with `invalid_state_transition`). `--supports` (when passed) replaces the supported outcome set, requiring primary `outcome_id` inclusion, no duplicates, and all outcomes existing and `Confirmed`.
   - `ro behavior relocate --id <B-ID> --to <GLOB>...` validates workspace confinement (`path_outside_workspace` on `..`, leading `/`, Windows drive prefixes) and verifies at least one existing regular workspace file matches before replacing `applies_to`.
   - `ro behavior acknowledge --id <B-ID> --why <REASON>` accepts `Active` or `Defect` behaviors (`Retired` refused with `invalid_state_transition`) and records non-empty rationale, timestamp, and current git `HEAD` SHA inside `.ro/behaviors/<B-ID>.json` (`last_acknowledged`), failing closed (`invalid_state_transition`) when outside a git repo with no `HEAD`.
   - `ro behavior report-conflict --id <B-ID> --against <B-ID2> --kind contradiction|duplicate --why <REASON>` writes `.ro/behavior-conflicts/<CONF-ID>.json` cleanly (refusing self-conflict, missing/retired behaviors, or empty `--why`), renders active conflicts in `ro behavior list` and `ro goal acceptance-report`, and causes `ro audit`, `ro close-check`, and `ro goal close` to refuse (`close_gate_refused` / `audit_failed`) whenever a goal touches either conflicting behavior (matching `changed_paths` via `applies_to` or primary/secondary outcomes) until `ro behavior amend --resolves-conflict <CONF-ID>` clears it.
2. **Slice 2 — Detached `ro close-check` & Durable `.ro/close-attempts/` (`O-18bdb603`):**
   - `ro close-check --goal <G-ID> [--head <REV>] [--json]` inspects canonical state with zero writes to `.ro/` (no `.store.lock` creation, no SQLite creation/WAL/rebuild). Without `--head`, checks live `.ro/` + workspace; with `--head <REV>`, checks committed `<REV>`'s `.ro/` + source/test files in an isolated temporary detached worktree cleaned up on scope exit, checking `commit_sha == resolved_sha` on latest test/certification records.
   - Both `ro goal close` and `ro close` write an immutable `.ro/close-attempts/<attempt-id>.json` receipt on every closed-gate evaluation (passing or refused on an existing goal, exiting `not_found` cleanly if `<G-ID>` does not exist), returning `attempt_record` in stdout JSON on success or refusal `details` JSON on stderr; `ro close-attempts [--goal <G-ID>] [--json]` lists receipts chronologically.
3. **Slice 3 — Evidence, Finding & Work-Item Lifecycle (`O-fa6495fc`):**
   - `ro evidence inadmissible --goal <G-ID> --id <EVD-ID> --why <REASON>` marks an existing `EVD-*` record `admissible: false` with non-empty reason; `audit()`, `close-check`, and `goal_close()` refuse any `(subject_id, kind)` containing an inadmissible `EVD-*` unless a newer admissible `Pass` `EVD-*` exists for that same `(subject_id, kind)` (without requiring evidence on subjects that have none).
   - `ro finding waive --goal <G-ID> --id <FIND-ID> --decision <DEC-ID> --why <REASON> [--approver ... --proof ...]` waives an `Open` finding when `<DEC-ID>` is a `Resolved`, human-approved decision on the same goal referencing `<FIND-ID>` in `question` or `rationale`, plus live `CON-01` human proof when severity is `Blocking`.
   - `ro finding carry --goal <G-ID> --id <FIND-ID> (--to <G2-ID> | --to-behavior <B-ID> --report <TEXT>) --why <REASON>` moves an `Open` `Advisory` finding (refusing `Blocking` with `invalid_argument` and non-`Open` with `invalid_state_transition`) to an `Active` destination goal `G2 != G1` or marks a non-`Retired` behavior `BehaviorStatus::Defect` with `.ro/behavior-defects/<B-ID>.json`; `ro finding uncarry --goal <G-ID> --id <FIND-ID> --why <REASON>` restores `Open` state on `G1` cleanly (removing the unworked `Open` finding on `G2` or restoring prior behavior status + clearing defect sidecar if safe, else refusing `invalid_state_transition`).
   - `ro work block --goal <G-ID> --node <W-ID> --why <REASON>`, `ro work unblock --goal <G-ID> --node <W-ID>`, `ro work fail --goal <G-ID> --node <W-ID> --why <REASON>`, `ro work retry --goal <G-ID> --node <W-ID>`, and `ro work supersede --goal <G-ID> --node <W-ID> [--by <W2-ID>]` enforce closed `WorkItemStatus` (`Ready`, `Active`, `Done`, `Waived`, `Blocked`, `Superseded`, `Failed`) while preserving all `B-7e012129` invariants (`work start` still rejects `Active` & `Blocked`, `work done` still accepts `Ready | Active | Done` cumulatively).

## Specifications

```mermaid
stateDiagram-v2
  [*] --> Ready: work add
  Ready --> Active: work start
  Ready --> Done: work done
  Ready --> Blocked: work block
  Ready --> Failed: work fail
  Active --> Done: work done
  Done --> Done: work done (cumulative changed_paths)
  Active --> Blocked: work block
  Blocked --> Ready: work unblock
  Active --> Failed: work fail
  Failed --> Ready: work retry (count < retry_limit)
  Ready --> Superseded: work supersede
  Active --> Superseded: work supersede
  Blocked --> Superseded: work supersede
  Failed --> Superseded: work supersede
  Done --> [*]
  Waived --> [*]
  Superseded --> [*]
```

```mermaid
erDiagram
  BEHAVIOR_JSON ||--o{ BEHAVIOR_CONFLICT_JSON : "reports_or_resolves"
  GOAL_DETAIL ||--o{ CLOSE_ATTEMPT_JSON : "records_pass_or_refusal"
  EVIDENCE_ENTRY ||--o| INADMISSIBLE_FLAG : "disqualified_by_reason"
  FINDING_ENTRY ||--o| FINDING_WAIVER : "waived_with_resolved_decision"
  FINDING_ENTRY ||--o| CARRIED_LINK : "transferred_to_goal_or_behavior"
```

### Acceptance criteria

**Slice 1: Behavior Governance (`behavior amend`, `relocate`, `acknowledge`, `report-conflict`)**
Outcome: `O-1394d83e`
1. `ro behavior amend --id <B-ID>` updates any requested combination of `--statement <S>`, `--supports <O-ID>...`, `--applies-to <PATH>...`, and `--resolves-conflict <CONF-ID>`, refusing `not_found`, `invalid_state_transition` (`Retired`), `invalid_argument` (missing/unconfirmed outcome, dropped primary outcome, empty `--statement`, unknown conflict ID), or `path_outside_workspace` (`..`, leading `/`, Windows drive prefix) with zero changes to `.ro/behaviors/*.json` or `ro behavior list --outcome` query output.
2. `ro behavior relocate --id <B-ID> --to <GLOB>...` verifies target behavior is `Active` or `Defect`, rejects escaping globs (`path_outside_workspace`), and rejects globs matching zero existing regular workspace files (`invalid_argument`) before updating `.ro/behaviors/<B-ID>.json`; `ro behavior acknowledge --id <B-ID> --why <REASON>` verifies target behavior is `Active` or `Defect` (refusing `Retired` with `invalid_state_transition`) and records git `HEAD` commit SHA, timestamp, and non-empty reason on `.ro/behaviors/<B-ID>.json` (refusing non-git directories with `invalid_state_transition` and empty `--why` with `invalid_argument`).
3. `ro behavior report-conflict --id <B-ID> --against <B-ID2> --kind contradiction|duplicate --why <REASON>` writes `.ro/behavior-conflicts/<CONF-ID>.json` (refusing self-conflict, missing/retired behaviors, or empty rationale), displays active conflicts in `ro behavior list --json` and `ro goal acceptance-report`, and causes `ro audit`, `ro close-check`, and `ro goal close` to refuse any goal whose changed paths match either conflicting behavior's `applies_to` or whose outcomes intersect either behavior's supported outcomes until `ro behavior amend --id <B-ID> --resolves-conflict <CONF-ID>` or retirement clears the conflict.
4. Deterministic offline property tests (Slice 1) verify across seeded action sequences (`behavior add`, `amend`, `relocate`, `acknowledge`, `report-conflict`, `retire`, plus invalid inputs) that: deleting and re-opening `ro-index.sqlite` yields identical `ro behavior list --outcome` results to canonical JSON, no self-conflicts/unconfirmed outcomes/escaped globs ever persist, and Slice 1's documented implicit-invariant table holds with zero counterexamples.

**Slice 2: Detached `ro close-check` & Durable `.ro/close-attempts/` Inspection**
Outcome: `O-18bdb603`
1. `ro close-check --goal <G-ID> [--head <REV>] [--json]` evaluates all goal-close gates in strictly read-only mode (exiting `0` with `"passed": true` on pass or `1` with `"passed": false` and structured blocker issues on refusal), leaving `.ro/` (including lock/SQLite/index files) and working-tree files completely unchanged.
2. When `--head <REV>` is passed, `ro close-check` checks `<REV>`'s committed `.ro/` records and committed source/test files (verifying anchors, outcomes, admissible evidence, test/cert `commit_sha == resolved_sha`, and conflict/defect gates) while leaving caller `git status --porcelain=v1` and `git worktree list` identical after completion (even on error); invalid or `-`-prefixed revisions fail closed (`invalid_argument`).
3. Both `ro goal close --goal <G-ID> --json` and `ro close --goal <G-ID> --json` write an immutable receipt under `.ro/close-attempts/<attempt-id>.json` for every closed-gate evaluation (pass, `close_gate_refused`, or `invalid_state_transition` on non-`Active` existing goal), including `"attempt_record"` in stdout JSON on pass and in stderr `error.details.attempt_record` (while preserving `error.reasons` on `close_gate_refused`) on refusal; `ro close-attempts [--goal <G-ID>] [--json]` prints recorded receipts chronologically.
4. Deterministic offline property tests (Slice 2) verify across pass, gate-refusal, non-`Active`, and invalid-`--head` scenarios that caller `.ro/` and git working-tree/worktree state are bit-for-bit unchanged by `close-check`, and every `ro goal close` call strictly increments `.ro/close-attempts/` count by `1` while keeping all earlier receipts immutable.

**Slice 3: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry & Work-Item Lifecycle Transitions**
Outcome: `O-fa6495fc`
1. `ro evidence inadmissible --goal <G-ID> --id <EVD-ID> --why <REASON>` marks an existing `EVD-*` record `admissible: false` with trimmed non-empty reason (without deleting the evidence record), and causes `ro audit`, `ro close-check`, and `ro goal close` to refuse that `(subject_id, kind)` until a newer admissible `pass` `EVD-*` record is recorded for the same `(subject_id, kind)` (while subjects with zero evidence remain unaffected).
2. `ro finding waive --goal <G-ID> --id <FIND-ID> --decision <DEC-ID> --why <REASON> [--approver <WHO> --proof ...]` transitions an `Open` finding to `Waived` only when `<DEC-ID>` is `Resolved`, human-approved, and explicitly references `<FIND-ID>` in `question` or `rationale` (plus enforcing live `CON-01` human proof whenever severity is `Blocking`); `ro finding carry --goal <G-ID> --id <FIND-ID> (--to <G2-ID> | --to-behavior <B-ID> --report <TEXT>) --why <REASON>` moves an `Open` `Advisory` finding (refusing `Blocking` with `invalid_argument`, self-carry `G2 == G1` with `invalid_argument`, and non-`Open` with `invalid_state_transition`) to an `Active` target goal or marks a non-`Retired` behavior defective; `ro finding uncarry --goal <G-ID> --id <FIND-ID> --why <REASON>` reverses the carry cleanly when the carried target remains unworked/non-retired.
3. `ro work block --why`, `ro work unblock`, `ro work fail --why`, `ro work retry` (honoring finite retry limits configured via `work add --retry-limit N`, default `3`), and `ro work supersede [--by <W2-ID>]` enforce valid closed transitions across `Ready`, `Active`, `Blocked`, `Failed`, `Done`, `Waived`, and `Superseded`, refuse transitions from terminal `Done`/`Waived`/`Superseded` or on non-`Active` goals with `invalid_state_transition`, and preserve `work start` rejection of `Active`/`Blocked` plus cumulative `work done` `changed_paths`.
4. Deterministic offline property tests (Slice 3) verify across arbitrary seeded action sequences over work items, finding waive/carry/uncarry, and evidence inadmissibility that illegal transitions never mutate canonical JSON files, carried/uncarried goals never corrupt each other, and Slice 3's documented implicit-invariant table holds with zero counterexamples.

### Input forms

- **Behavior governance flags (`--id`, `--statement`, `--supports`, `--applies-to`, `--to`, `--resolves-conflict`, `--against`, `--kind`, `--why`)** — CLI arguments & globs — accepts: safe IDs (`B-*`, `O-*`, `CONF-*`), workspace-relative globs free of `..`/leading `/`/Windows drives/NUL, closed conflict kind `contradiction|duplicate`, and trimmed non-empty strings — because: malformed globs, self-conflicts, or unconfirmed links corrupt traceability and confinement — otherwise: `path_outside_workspace`, `invalid_argument`, `not_found`, or `invalid_state_transition`.
- **`ro close-check` revision & filter (`--goal`, `--head`)** — CLI options — accepts: existing goal ID and optional git rev not starting with `-` resolvable by `git rev-parse --verify <REV>^{commit}` — because: `-`-prefixed or invalid revisions must fail closed before worktree invocation — otherwise: `invalid_argument` or `not_found`.
- **Evidence & finding governance flags (`--goal`, `--id`, `--node`, `--decision`, `--why`, `--to`, `--to-behavior`, `--report`, `--approver`, `--proof`, `--proof-json`)** — CLI options & CON-01 proofs — accepts: existing entity IDs in valid source states, resolved human-approved `DEC-*` binding `<FIND-ID>`, trimmed non-empty reasons, and valid `CON-01` proofs for blocking waivers — because: unauthenticated waivers or invalid cross-goal transfers weaken `CON-01` close gates — otherwise: `invalid_argument`, `invalid_state_transition`, `not_found`, or `approval_*` error code.
- **Work-item lifecycle flags (`--goal`, `--node`, `--id`, `--why`, `--retry-limit`, `--by`)** — CLI options — accepts: `Active` goals, non-terminal source work statuses (`Done`/`Waived`/`Superseded` refused), positive integer `--retry-limit` (default `3`), and valid replacement work ID for `--by` — because: terminal work items must stay immutable and retries bounded — otherwise: `invalid_argument`, `invalid_state_transition`, or `not_found`.

**Departs from the obvious**
- `ro behavior relocate` requires at least one existing regular workspace file matching `--to` globs (stricter than `behavior add`) so typoed relocations fail closed immediately.
- `ro finding carry` refuses `Blocking` findings unconditionally (`invalid_argument`); blocking findings can only be resolved or waived/ignored via `CON-01`.
- `ro close-check --head <REV>` evaluates `.ro/` and source/test files as committed at `<REV>` inside a temporary read-only snapshot rather than mixing live uncommitted `.ro/` edits with `<REV>` code.
- `ro work block` / `unblock` keeps `work start` strictly `Ready -> Active` (preserving `B-7e012129`) rather than overloading `work start` on `Blocked` work.

### Work

- **Implement behavior amend, relocate, acknowledge, and report-conflict with conflict close-gating, strict glob confinement, acceptance conflict display, and implicit-invariant proof matrix (`docs/invariants/batch-2a-slice-1.md`)** — implement — `crates/ro-store/src/store.rs`, `crates/ro-store/src/index.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/traceability.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2a-slice-1.md` — GOAL-2026-12-ro-parity-hardening-batch-2a-behavior/WORK-0001
- **Verify Slice 1 behavior governance, conflict close-gating, bug-to-property regressions, and invariant proofs/counterexamples** — verify — `crates/ro-store/tests/**`, `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — GOAL-2026-12-ro-parity-hardening-batch-2a-behavior/WORK-0002
- **Implement strictly read-only detached close-check (--head), immutable .ro/close-attempts/ receipts, close-attempts reader, and implicit-invariant proof matrix (`docs/invariants/batch-2a-slice-2.md`)** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/error.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-cli/src/lib.rs`, `docs/invariants/batch-2a-slice-2.md` — GOAL-2026-12-ro-parity-hardening-batch-2a-detached-ro/WORK-0001
- **Verify Slice 2 read-only invariance, git worktree cleanup, close-attempts immutability, and invariant property tests** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — GOAL-2026-12-ro-parity-hardening-batch-2a-detached-ro/WORK-0002
- **Implement evidence inadmissible, finding waive/carry/uncarry, work block/unblock/fail/retry/supersede, acceptance waived/carried views, and implicit-invariant proof matrix (`docs/invariants/batch-2a-slice-3.md`)** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs`, `docs/invariants/batch-2a-slice-3.md` — GOAL-2026-12-ro-parity-hardening-batch-2a-evidence/WORK-0001
- **Verify Slice 3 exhaustive state-machine property tests, CON-01 waiver proofs, carry/uncarry rollback parity, and bug-to-property regressions** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — GOAL-2026-12-ro-parity-hardening-batch-2a-evidence/WORK-0002

### Outcome delta

**Deliver** — `O-1394d83e` (`AREA-delivery-engine`, Slice 1: behavior `amend`/`relocate`/`acknowledge`/`report-conflict`), `O-18bdb603` (`AREA-delivery-engine`, Slice 2: `ro close-check --head` & `.ro/close-attempts/`), and `O-fa6495fc` (`AREA-delivery-engine`, Slice 3: `evidence inadmissible`, `finding waive`/`carry`/`uncarry`, and `work block`/`unblock`/`fail`/`retry`/`supersede`) — all three confirmed by Rodney Willis on 2026-12-03.

**Change** — _None yet._ No existing confirmed outcomes change wording.

**Propose** — _None yet._ All three batch outcomes are already confirmed.

### Behavior delta

**Keep** — `B-29645faa` (close-gate, git hygiene, index rebuild, traceability), `B-7e012129` (state uniqueness, closed transitions, `Ready -> Active` `work start`, additive `changed_paths`, locking), `B-74ab0d91` (lossless `migrate-from-gdd` & multi-outcome `supports`), `B-c022dbe9` (serialized goal locks & stale-state refusal), `B-21d2e70d` (duplicate goal ID rejection), `B-21f4df25` (offline `SystemClock` / `#![cfg(test)]` `FixedClock`), `B-821ddea9` (uncovered paths & unlinked behaviors report), `B-8c960fe6` (`ignored_blocking_findings` table), `B-0bf8e637` (`CON-01`..`CON-06` offline Rust parity), `B-b36e6199` (non-zero exit on failed `test`/`certify`), `B-76792827` (atomic temp+fsync canonical `.ro/` writes), `B-637ecd5f` (exclusive `.store.lock` on SQLite rebuild), `B-af9be405` (recursive `**/*.rs` glob matching), `B-362d9391` (`ro review`/`certify` ladder & notes), `B-a0f76f7c` (`ro-adversarial/1` report parser), `B-bc9951a2` (adversarial brief assembly), `B-0d3e225c` (`ro mcp serve` clean stdout), `B-4c6f9b78` (`ro area add` casing), `B-c85c32f6` (MCP & ACP runner protocol), and `B-c9e94d51` (`ro run --harness` strictness).

**Replace** — _None yet._ No existing behavior becomes false.

**Amend** — `B-e329adf1` (`BeforeYouAcceptReport` deterministic Markdown rendering) and `B-1c3cce70` (`FindingRecord.consequence` in `BeforeYouAcceptReport`): `non_blocking_findings` retains `Open` and `Ignored` advisory findings so `Waived` and `Carried` advisory findings move cleanly into dedicated optional `## Waived Findings` and `## Carried Findings` sections (alongside `## Active Behavior Conflicts` from Slice 1) backed by `#[serde(default)]` report fields without double-counting; goals with zero conflicts and zero waived/carried findings keep identical Markdown digests. Amended explicitly via `./gdd behavior amend` in Slices 1 and 3.

**Establish** — New narrow parity behaviors (one per Batch 2A slice under `O-1394d83e`, `O-18bdb603`, `O-fa6495fc`) captured after implementation and verified by `verifies:` property and E2E tests.

### Technical requirements

- **Standing Process Rule 1 (Bug-to-Property-Test):** Every bug discovered and fixed during Batch 2A implementation, advisor review, or certification **must** be converted into a deterministic offline property test in Rust (`crates/ro-{store,core,cli}/Cargo.toml` may wire existing workspace dependency `rand.workspace = true` (`rand = "0.8"`, already in root `Cargo.toml` and `Cargo.lock`, zero new crates) under `[dev-dependencies]` for fixed-seed PRNG property tests alongside exhaustive finite-domain tests). Source: User directive from Rodney Willis (2026-12-03T13:41:40-05:00), `IDEA-2026-12-property-tests-and-invariant-proofs`, mandatory `Constraint` on every emitted slice.
- **Standing Process Rule 2 (Implicit-Invariant Audit & Proof/Counterexample Deliverable):** Every Batch 2A slice **must** ship a checked-in **Implicit Invariants Matrix** (`docs/invariants/batch-2a-slice-{1,2,3}.md`) enumerating every implicit invariant (`I1..Ik`) across state transitions, lock ordering, index/canonical parity, read-only `close-check`, workspace confinement, and `CON-01` enforcement, paired with either (a) an inductive/case-analysis formal proof argument referencing exact closed code paths, or (b) any discovered counterexample + eliminated regression property test, verified by exhaustive/seeded property tests in `cargo test --offline`. Source: User directive from Rodney Willis (2026-12-03T13:41:40-05:00), `IDEA-2026-12-property-tests-and-invariant-proofs`, mandatory `Constraint` on every emitted slice.
- **Closed Input Forms & Fail-Closed Refusals (Rule 17):** Every CLI and engine parser rejects unrecognized subcommands, statuses, options, `-`-prefixed git revisions, and escaped globs using live `CoreErrorCode`/`ApprovalErrorCode` values (`invalid_argument`, `invalid_state_transition`, `not_found`, `path_outside_workspace`, `close_gate_refused`, `approval_*`) and ships explicit default-branch tests. Source: `AGENTS.md` / `.gdd-controller/controller/code-quality-policy.md`, binding constraint (`CON-01`..`CON-06` + Rule 17).
- **Cross-Platform Offline Purity:** `cargo test --offline` passes identically on Linux, macOS, and Windows with no Node.js dependency, no network access, and no `FixedClock` leakage outside `#[cfg(test)]` / integration tests (`B-21f4df25`). Source: Repo architecture (`Cargo.toml`, `B-0bf8e637`), confirmed release requirement.
