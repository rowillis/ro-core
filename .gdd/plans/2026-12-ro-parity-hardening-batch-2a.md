Plan: Ro-parity-hardening-batch-2a
===============================================================================

> Status: Specifying
> Idea: IDEA-2026-12-ro-parity-hardening-batch-2a
> Created: 2026-12-03
> Preserves: B-29645faa, B-7e012129, B-74ab0d91, B-c022dbe9, B-21d2e70d, B-21f4df25, B-e329adf1, B-1c3cce70, B-821ddea9, B-8c960fe6, B-0bf8e637, B-b36e6199, B-76792827, B-637ecd5f, B-af9be405

## Concept

Close the highest-impact Verdict 2 (`gdd`-ahead) parity gaps from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md) across three focused slices in the standalone Rust `ro` binary (`ro-store`, `ro-core`, `ro-cli`) while leaving GDD `32.1.3` active side-by-side and enforcing Rodney Willis's two new standing verification rules in every slice: (1) turn every bug fixed into a deterministic offline property test, and (2) identify all implicit state/storage/confinement invariants and formally prove them or produce a counterexample.

```mermaid
flowchart TD
  subgraph Batch2A["Batch 2A: High-Impact Verdict 2 Parity & Invariant Rigor"]
    S1["Slice 1: Behavior Governance<br/>ro behavior amend | relocate | acknowledge | report-conflict<br/>Outcome O-1394d83e"]
    S2["Slice 2: Detached Close-Check & Audit Logs<br/>ro close-check --head & .ro/close-attempts/<br/>Outcome O-18bdb603"]
    S3["Slice 3: Finding, Evidence & Work Lifecycle<br/>evidence inadmissible | finding waive/carry/uncarry | work block/fail/retry/supersede<br/>Outcome O-fa6495fc"]
  end
  S1 --> S2 --> S3
  R1["Standing Rule 1:<br/>Every bug fixed -> deterministic property test"] -. governs .-> Batch2A
  R2["Standing Rule 2:<br/>All implicit invariants -> formal proof or counterexample"] -. governs .-> Batch2A
```

### Journey coverage

- **Originating idea:** `IDEA-2026-12-ro-parity-hardening-batch-2a` (derived from [gdd_vs_ro_command_comparison.md](file:///Users/rodneywillis/.gemini/antigravity/brain/4cb09bf2-b619-4f44-9986-461003d2bc3c/gdd_vs_ro_command_comparison.md) Cluster 3 & Cluster 4 Verdict 2 priorities and Rodney Willis's standing verification rules directive on 2026-12-03).
- **Actors & triggers:**
  - *Coding or Coordinating Agent / Engineer:* updates behavior contracts safely (`behavior amend|relocate|acknowledge`), reports contradictions (`behavior report-conflict`), runs non-mutating close checks against any git revision (`close-check`), disqualifies flawed evidence (`evidence inadmissible`), carries or resolves minor findings (`finding carry|uncarry`), and records blocked/failed/retried/superseded work (`work block|fail|retry|supersede`).
  - *Human Authority (`--approved-by` / `CON-01` proof):* approves governed risk acceptance (`finding waive --decision`) when overriding a risk rather than fixing or carrying it.
- **Deferred Batch 2B/2C scope (explicitly excluded here):** `ro models set|resolve`, `ro test configure|all|prune`, pre-goal `idea evaluate|refine|rename|to-plan|to-goal`, `plan specify|ready|unready|slice|emit|to-goal`, filtered/tolerant list views (`--history`, `--tag`), and `SDEC-09` multi-goal release commands.

## Workflows

```mermaid
flowchart LR
  B["Behavior change needed"] --> B1["ro behavior amend / relocate / acknowledge"]
  B --> B2["ro behavior report-conflict"]
  B2 --> AUD["ro audit & ro close-check (--head REV)"]
  EV["Flawed evidence / carried finding"] --> EW["ro evidence inadmissible / finding waive|carry|uncarry"]
  WK["Blocked or failed work"] --> WT["ro work block|fail|retry|supersede"]
  B1 --> AUD
  EW --> AUD
  WT --> AUD
  AUD --> CA["Persist .ro/close-attempts/<ts>.json<br/>Inspect via ro close-attempts"]
```

```mermaid
sequenceDiagram
  actor Operator
  participant CLI as ro CLI / RoEngine
  participant Store as .ro/ Store & ro-index.sqlite
  participant Git as Git Worktree / Detached Temp Worktree

  Operator->>CLI: ro close-check --goal G --head REV --json
  CLI->>Git: Resolve REV & create temporary read-only git worktree
  CLI->>Store: Read canonical goal, outcomes, behaviors (with conflicts)
  CLI->>Git: Run audit checks against REV tree (no repo mutation)
  CLI-->>Operator: Pass/refusal diagnostics + exit 0 or 1
  Operator->>CLI: ro goal close --goal G
  CLI->>Store: Write immutable .ro/close-attempts/<attempt>.json on pass OR refusal
  CLI-->>Operator: Close verdict + attempt_record path
```

1. **Slice 1 — Behavior Governance (`O-1394d83e`):**
   - `ro behavior amend --behavior <B-ID>` updates statement, secondary `--supports <O-ID>` links (preserving `BehaviorRecord.supports` + `RoIndex` `behavior_outcomes` parity), `--applies-to` workspace-confined globs, and `--resolves-conflict`.
   - `ro behavior relocate --behavior <B-ID> --to <GLOB>...` atomically validates workspace confinement and existing target matches before rewriting `applies_to`.
   - `ro behavior acknowledge --behavior <B-ID> --why <REASON>` records `HEAD` re-anchoring / acknowledgment metadata cleanly without mutating code.
   - `ro behavior report-conflict --behavior <B-ID> --against <B-ID2> --reason <TEXT>` records bidirectional conflict linkage in `.ro/behavior-conflicts/` and blocks `ro audit`, `ro close-check`, and `ro goal close` on any goal touching either conflicting behavior until `--resolves-conflict` or retirement clears it.
   - **Failure / recovery:** Unknown behavior/outcome IDs, unconfirmed target outcomes, self-conflicts, path-traversal globs, or missing `--why` fail closed with zero partial JSON/SQLite writes.
2. **Slice 2 — Detached `close-check` & Durable `close-attempts` (`O-18bdb603`):**
   - `ro close-check --goal <G-ID> [--head <REV>] [--json]` inspects either the working tree or an isolated detached temporary git worktree checked out at `<REV>` (always cleaned up via RAII drop guard, never altering the caller's working tree or index), running the full close-gate audit (`audit()` + conflict/inadmissible-evidence/latest-test/certification checks) and exiting `0` on pass or `1` on refusal.
   - Every `ro goal close` attempt — both passing closes and refusals — atomically writes an immutable timestamped receipt under `.ro/close-attempts/<attempt-id>.json`, listable/inspectable via `ro close-attempts [--goal <G-ID>] [--json]`.
3. **Slice 3 — Finding, Evidence & Work-Item Lifecycle Parity (`O-fa6495fc`):**
   - `ro evidence inadmissible --goal <G-ID> --evidence <EVD-ID> --reason <TEXT>` marks recorded evidence `admissible: false` with reason; `audit()` and `goal_close()` refuse any criterion/constraint/finding/certification relying solely on inadmissible evidence.
   - `ro finding waive --goal <G-ID> --finding <FIND-ID> --decision <DEC-ID> --reason <TEXT>` gates waiver of open findings on a resolved human decision record (`DecisionStatus::Resolved` + `CON-01` proof when blocking); `ro finding carry` and `ro finding uncarry` move non-blocking open findings to an open target goal or active behavior defect sidecar cleanly and allow reversing carried transfers.
   - `ro work block`, `ro work fail`, `ro work retry`, and `ro work supersede` complete `WorkItemStatus` lifecycle transitions (`Pending|Active -> Blocked|Failed|Superseded`, bounded `retry` incrementing attempt counters, `Active` unblocking) while enforcing goal status and terminal-state guards.

## Specifications

```mermaid
stateDiagram-v2
  [*] --> Pending: work add
  Pending --> Active: work start
  Active --> Done: work done
  Pending --> Blocked: work block
  Active --> Blocked: work block
  Blocked --> Active: work start
  Active --> Failed: work fail
  Failed --> Active: work retry
  Pending --> Superseded: work supersede
  Active --> Superseded: work supersede
  Blocked --> Superseded: work supersede
  Failed --> Superseded: work supersede
  Done --> [*]
  Superseded --> [*]
```

```mermaid
erDiagram
  BEHAVIOR_RECORD ||--o{ BEHAVIOR_CONFLICT : "reports_or_resolves"
  GOAL_RECORD ||--o{ CLOSE_ATTEMPT : "logs_pass_or_refusal"
  EVIDENCE_RECORD ||--o| INADMISSIBLE_REASON : "disqualified_by"
  FINDING_RECORD ||--o| FINDING_WAIVER : "waived_via_decision"
  FINDING_RECORD ||--o| CARRIED_TARGET : "carried_to_goal_or_defect"
```

### Acceptance criteria

**Slice 1: Behavior Governance (`behavior amend`, `relocate`, `acknowledge`, `report-conflict`)**
Outcome: `O-1394d83e`
1. `ro behavior amend --behavior <B-ID>` updates any combination of `--statement <S>`, `--supports <O-ID>...` (preserving `BehaviorRecord.supports` and SQLite `behavior_outcomes` parity), `--applies-to <PATH>...`, and `--resolves-conflict`, validating that the target behavior exists and is not `Retired`, every target outcome exists and is `Confirmed`, and every path glob stays strictly confined inside the workspace root; invalid inputs exit non-zero without partial `.ro/` or SQLite writes.
2. `ro behavior relocate --behavior <B-ID> --to <GLOB>...` validates workspace confinement and verifies at least one matching workspace file exists before updating `applies_to` under exclusive store lock (and `ro behavior acknowledge --behavior <B-ID> --why <REASON>` records acknowledgment metadata including current `HEAD` commit when inside a git repo and trimmed non-empty rationale).
3. `ro behavior report-conflict --behavior <B-ID> --against <B-ID2> --reason <TEXT>` records bidirectional conflict linkage on disk (refusing self-conflict, missing behaviors, retired behaviors, or empty rationale), surfaces active conflicts in `ro behavior list` / `ro goal acceptance-report`, and causes `ro audit`, `ro close-check`, and `ro goal close` to refuse when any goal touches either conflicting behavior until `--resolves-conflict` or retirement clears it.
4. Deterministic offline property tests (Slice 1) verify that across arbitrary sequences of `behavior add/amend/relocate/acknowledge/report-conflict/retire` and invalid inputs, `RoIndex` (`ro-index.sqlite`) remains exact against canonical JSON on disk, canonical self-conflict/empty-reason/unconfirmed-outcome invariants never break, and any bug fixed while hardening Slice 1 is encoded as a deterministic property test.

**Slice 2: Detached `ro close-check` & Durable `.ro/close-attempts/` Inspection**
Outcome: `O-18bdb603`
1. `ro close-check --goal <G-ID> [--head <REV>] [--json]` validates a goal in read-only mode (exiting `0` with `"passed": true` on pass, or exiting `1` with `"passed": false` and structured blocker details on refusal) without mutating `.ro/` or `git` working-tree/index state.
2. When `--head <REV>` is supplied, `ro close-check` materializes `<REV>` in an isolated temporary detached git worktree, runs full close-gate checks (including source/test `governs:` / `verifies:` anchors, outcome status, admissible evidence, latest test run status, behavior conflicts/defects, and certification standing) against that checked-out revision, and removes the temporary worktree automatically even when validation errors occur; invalid or ambiguous `<REV>` fails closed.
3. Every `ro goal close` execution — whether passing or refused — writes an immutable receipt under `.ro/close-attempts/<attempt-id>.json` and returns its relative `attempt_record` path in JSON output; `ro close-attempts [--goal <G-ID>] [--json]` lists recorded attempts in chronological order cleanly.
4. Deterministic offline property tests (Slice 2) verify that `ro close-check --head` preserves caller workspace/git state byte-for-byte with zero leaked temporary worktrees across pass/refusal/bad-rev outcomes, and `close-attempts` count strictly increases by `1` per `ro goal close` invocation while preserving historical receipts.

**Slice 3: Evidence Inadmissibility, Finding Waivers/Carry/Uncarry & Work-Item Lifecycle Transitions**
Outcome: `O-fa6495fc`
1. `ro evidence inadmissible --goal <G-ID> --evidence <EVD-ID> --reason <TEXT>` marks the target evidence record inadmissible (`admissible: false`, `reason`), preserves the underlying evidence node, and causes `ro audit`, `ro close-check`, and `ro goal close` to refuse any criterion, constraint, finding resolution, or certification backed only by inadmissible evidence until valid replacement evidence is recorded.
2. `ro finding waive --goal <G-ID> --finding <FIND-ID> --decision <DEC-ID> --reason <TEXT>` waives an open finding only when `<DEC-ID>` is a `Resolved` decision approving the risk acceptance (requiring valid `CON-01` human approval proof when severity is `Blocking` and missing/unapproved attempts fail closed); `ro finding carry --goal <G-ID> --finding <FIND-ID> (--to-goal <G2-ID> | --to-behavior <B-ID> --defect-summary <TEXT>) --reason <TEXT>` transfers a non-blocking open finding (refusing `Blocking` or non-`Open` findings) to an open target goal or active behavior defect sidecar, and `ro finding uncarry` restores a carried finding cleanly.
3. `ro work block`, `ro work fail`, `ro work retry`, and `ro work supersede` enforce closed transitions (`Pending|Active -> Blocked`, `Pending|Active|Blocked -> Active` via `work start`, `Active -> Failed`, `Failed -> Active` via `work retry` honoring finite retry limits, and `Pending|Active|Blocked|Failed -> Superseded`), refuse illegal terminal (`Done`/`Superseded`) transitions, refuse mutations on terminal goals, and preserve cumulative `changed_paths` without data loss.
4. Deterministic offline property tests (Slice 3) exhaustively test arbitrary action sequences over the WorkItem state machine (`Pending`/`Active`/`Blocked`/`Failed`/`Done`/`Superseded`), Finding waiver/carry/uncarry flows, and Evidence inadmissibility flows, guaranteeing illegal transitions always fail closed leaving canonical state unchanged and bug fixes produce permanent regression property tests.

### Input forms

- **CLI behavior lifecycle flags (`--behavior`, `--against`, `--supports`, `--applies-to`, `--to`, `--why`, `--reason`, `--resolves-conflict`)** — CLI arguments & path globs — accepts: safe non-empty IDs (`B-*`, `O-*`), workspace-relative globs without `..` or absolute/NUL prefixes, and trimmed non-empty rationales — because: path traversal or unconfirmed outcome links break repo confinement and traceability — otherwise: `invalid_argument` / `unconfirmed_outcome` refusal with zero writes.
- **`ro close-check` git revision (`--head <REV>`)** — optional git revision expression — accepts: valid git commit/ref resolvable by `git rev-parse --verify <REV>^{commit}` not starting with `-` — because: flag-like or unresolvable revisions must never reach `git` option parsing or partial worktree creation — otherwise: `invalid_argument` / `git_command_failed` exit non-zero cleanly.
- **Finding & evidence governance operands (`--finding`, `--decision`, `--evidence`, `--to-goal`, `--to-behavior`, `--reason`, `--approved-by`)** — closed entity IDs, proof tokens & text — accepts: existing goal/evidence/finding IDs in valid source states, `Resolved` human-approved `DEC-*` for waivers, open non-blocking findings for `carry`, and trimmed non-empty reasons — because: unauthenticated waivers or invalid cross-goal carries weaken `CON-01` close gates — otherwise: `invalid_argument` / `authority_denied` / `illegal_transition` refusal.
- **Work-item lifecycle commands (`block`, `fail`, `retry`, `supersede`)** — closed command verbs & optional `--retry-limit` / `--reason` — accepts: active/open goals with valid non-terminal source `WorkItemStatus` (`Done`/`Superseded` rejected) — because: terminal work items must remain immutable after acceptance/closing — otherwise: `illegal_transition` refusal.

**Departs from the obvious**
- `ro behavior relocate` requires at least one existing workspace file matching the supplied `--to` globs (even though glob syntax alone is syntactically valid for `behavior add`) so stale/typoed relocations fail immediately before persisting.
- `ro finding carry` strictly refuses `Blocking` severity findings even if non-open or accompanied by `--reason`; blocking findings can only be resolved or governed-waived/ignored under `CON-01`.
- `ro close-check --head HEAD` checks the committed `HEAD` snapshot inside a detached temporary worktree (not uncommitted dirty edits in the caller's checkout) unless `--head` is omitted, matching GDD `32.1.3`'s `close-check --head` semantics.

### Work

- **Implement behavior amend, relocate, acknowledge, and report-conflict with store/index conflict gating** — implement — `crates/ro-store/src/store.rs`, `crates/ro-store/src/index.rs`, `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-cli/src/commands.rs` — slice 1
- **Verify Slice 1 behavior governance, conflict close-gating, and invariant property tests** — verify — `crates/ro-store/tests/**`, `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — slice 1
- **Implement read-only detached close-check (--head) and immutable .ro/close-attempts/ receipts and reader** — implement — `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs` — slice 2
- **Verify Slice 2 detached worktree isolation, close-attempts immutability, and invariant property tests** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — slice 2
- **Implement evidence inadmissible, finding waive/carry/uncarry, and work block/fail/retry/supersede** — implement — `crates/ro-core/src/types.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-store/src/store.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs` — slice 3
- **Verify Slice 3 state-machine property tests, CON-01 waiver proofs, and bug-to-property regressions** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — slice 3

### Outcome delta

**Deliver** — _None: this batch delivers newly proposed outcomes `O-1394d83e`, `O-18bdb603`, and `O-fa6495fc` without altering existing confirmed outcome statements._

**Change** — _None yet._ No existing confirmed outcomes change wording.

**Propose** — `O-1394d83e` (`AREA-delivery-engine`, Slice 1: behavior `amend`/`relocate`/`acknowledge`/`report-conflict`), `O-18bdb603` (`AREA-delivery-engine`, Slice 2: `ro close-check --head` & `.ro/close-attempts/`), and `O-fa6495fc` (`AREA-delivery-engine`, Slice 3: `evidence inadmissible`, `finding waive`/`carry`/`uncarry`, and `work block`/`fail`/`retry`/`supersede`) — all proposed under `IDEA-2026-12-ro-parity-hardening-batch-2a`.

### Behavior delta

**Keep** — `B-29645faa` (close-gate, git hygiene, index rebuild, traceability), `B-7e012129` (state uniqueness, closed transitions, additive `changed_paths`, locking), `B-74ab0d91` (lossless `migrate-from-gdd` & multi-outcome `supports`), `B-c022dbe9` (serialized goal locks & stale-state refusal), `B-21d2e70d` (duplicate goal ID rejection), `B-21f4df25` (offline `SystemClock` / `#![cfg(test)]` `FixedClock`), `B-e329adf1` (`BeforeYouAcceptReport` Markdown), `B-1c3cce70` (`FindingRecord.consequence`), `B-821ddea9` (uncovered paths & unlinked behaviors report), `B-8c960fe6` (`ignored_blocking_findings` table), `B-0bf8e637` (`CON-01`..`CON-06` offline Rust parity), `B-b36e6199` (non-zero exit on failed `test`/`certify`), `B-76792827` (atomic temp+fsync canonical `.ro/` writes), `B-637ecd5f` (exclusive `.store.lock` on SQLite rebuild), and `B-af9be405` (recursive `**/*.rs` glob matching). All 15 behaviors are bound with `--preserves` and remain true.

**Replace** — _None yet._ No existing behavior becomes false.

**Amend** — _None yet._ All Batch 2A additions strengthen or extend CLI/engine lifecycle capabilities without weakening preserved invariants (any clarifying amendment discovered during implementation will be recorded via `./gdd behavior amend`).

**Establish** — New narrow parity behaviors (one per Batch 2A slice under `O-1394d83e`, `O-18bdb603`, `O-fa6495fc`) captured after implementation and verified by `verifies:` property and E2E tests.

### Technical requirements

- **Standing Process Rule 1 (Bug-to-Property-Test):** Every bug discovered and fixed during Batch 2A implementation, advisor review, or certification **must** be converted into a deterministic offline property test in Rust (using existing `Cargo.toml` workspace dependency `rand = "0.8"` with fixed seeded PRNGs or exhaustive finite-state enumeration so `cargo test --offline` needs zero new crates). Source: User directive from Rodney Willis (2026-12-03T13:41:40-05:00), captured in `IDEA-2026-12-property-tests-and-invariant-proofs`, strength: mandatory `Constraint` on every emitted slice (`--constraint "Turn every bug fixed into a deterministic offline property test"`).
- **Standing Process Rule 2 (Implicit-Invariant Audit & Proof/Counterexample):** Each Batch 2A slice **must** explicitly enumerate every implicit invariant touched by its state, locking, storage, git worktree, confinement, or authorization logic and either formally prove it holds (recorded via invariant analysis / closed transition proof) or exhibit and eliminate its counterexample with a failing-then-passing regression property test before close. Source: User directive from Rodney Willis (2026-12-03T13:41:40-05:00), captured in `IDEA-2026-12-property-tests-and-invariant-proofs`, strength: mandatory `Constraint` on every emitted slice (`--constraint "Find all implicit invariants and formally prove them or produce and eliminate counterexamples"`).
- **Closed Input Forms & Fail-Closed Refusals (Rule 17):** Every CLI and engine parser rejects unrecognized subcommands, statuses, flags (`-`-prefixed git revisions), path traversals (`..`), and invalid IDs with explicit structured refusal codes (`invalid_argument`, `illegal_transition`, `authority_denied`) and ships explicit tests feeding unrecognized forms to the default branch. Source: `AGENTS.md` / `.gdd-controller/controller/code-quality-policy.md`, strength: binding constraint (`CON-01`..`CON-06` + Rule 17).
- **Cross-Platform Offline Purity:** `cargo test --offline` passes identically on Linux, macOS, and Windows with no Node.js dependency, no network access, and no `FixedClock` leakage outside `#[cfg(test)]` / integration tests (`B-21f4df25`). Source: Repo architecture (`Cargo.toml`, `B-0bf8e637`), strength: confirmed release requirement.
