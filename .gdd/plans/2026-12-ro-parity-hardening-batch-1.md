Plan: Ro Parity Hardening Batch 1
===============================================================================

> Status: Closed
> Idea: IDEA-2026-12-ro-parity-hardening-batch-1
> Created: 2026-12-03
> Preserves: B-0bf8e637, B-b36e6199, B-4c6f9b78, B-1c3cce70, B-bc9951a2, B-e329adf1, B-362d9391, B-c9e94d51, B-0d3e225c
> Approved-by: Rodney Willis
> Approved: 2026-12-03T04:00:54.765Z v1 sha256:caa154f8acb2d93d5b6aaa89cdf526d4f5960847bb3db41a85b2f8abd1a301d9
> Goals: GOAL-2026-12-ro-parity-close-gate-hygiene-index, GOAL-2026-12-ro-parity-state-machine-uniqueness, GOAL-2026-12-ro-parity-lossless-migration, GOAL-2026-12-ro-parity-mcp-and-acp-runner
> Goal: GOAL-2026-12-ro-parity-close-gate-hygiene-index, GOAL-2026-12-ro-parity-state-machine-uniqueness, GOAL-2026-12-ro-parity-lossless-migration, GOAL-2026-12-ro-parity-mcp-and-acp-runner
> Slice 1: emitted GOAL-2026-12-ro-parity-close-gate-hygiene-index
> Slice 2: emitted GOAL-2026-12-ro-parity-state-machine-uniqueness
> Slice 3: emitted GOAL-2026-12-ro-parity-lossless-migration
> Slice 4: emitted GOAL-2026-12-ro-parity-mcp-and-acp-runner

## Concept

Remediate all 10 P0/P1 Verdict 4 parity, close-gate, authority, index, migration, MCP, and runner defects across four targeted slices in the standalone Rust `ro` binary (`ro-store`, `ro-core`, `ro-mcp`, `ro-cli`) while keeping side-by-side GDD `32.1.3` active and `main` untouched until human acceptance.

## Workflows

### Autonomous Slice Execution Workflow

```mermaid
flowchart LR
  S1["Slice 1: Close-Gate, Git Hygiene, Index & Traceability (O-9391f951)"] --> S2["Slice 2: State Machine, Uniqueness, Locks & Read Views (O-0a2a6430)"]
  S2 --> S3["Slice 3: Lossless ro migrate-from-gdd (O-e7df118d)"]
  S3 --> S4["Slice 4: ro mcp serve & ro run ACP v1 (O-22f913de)"]
  S4 --> RV["Release Batch Verify (rel-2026-12-ro-parity-hardening-batch-1)"]
```

1. **Slice 1 (Close-gate security & verification integrity)** — `RoStore::open` auto-rebuilds missing `ro-index.sqlite` from canonical JSON, real git hygiene checks run for `ro test|review|certify`, `ro finding ignore` enforces CON-01 human approval on blocking findings, `traceability.rs` restricts anchor scans to comments and fixes multi-ID + `dir/**.ext` globs, `audit()`/`goal_close()` require confirmed outcomes + latest passing evidence + disk-scanned `verifies:` coverage + surface defect behaviors, `ro preflight` exposes deterministic pre-flight refusal checks, `ro goal accept --reviewed <sha256>` binds acceptance digests, `ro certify run --mode ladder` always verifies pinned `.ro/certification.json`, and `ro surfaces check` exits 1 when drifted.
2. **Slice 2 (State machine, uniqueness, lock & read-view integrity)** — Enforce duplicate ID rejection on `area add`, `behavior add`, and `decide request`; enforce closed transition checks (`idea_set_status`, `plan_approve`, `plan_close`, `behavior_retire`, `work_done`); preserve and deduplicate `work done --changed-path` cumulatively across re-completions; guard `status`/`next` on unknown goals, terminal goals, and open `Blocking` findings; fix `outcome show` output and `authority status` using `load_effective_policy()`; and acquire store locking in `config_pin`.
3. **Slice 3 (Lossless `.gdd/` -> `.ro/` migration)** — Convert `models.json` (`roles` -> `rungs`), `tests.json` (`entries` -> `command`), and `certification.json` into native `.ro` schemas; import `findings`, `decisions`, `evidence`, `reviews`, `certifications`, `authority`, and secondary `outcomes`; account explicitly for `checkpoints.json`, `ledger.json`, `autonomy.json`, `superseded` work items, and behavior `"defect"` linkage so zero GDD artifacts are silently dropped.
4. **Slice 4 (MCP stdio & ACP v1 runner protocol)** — Eliminate blocking stdio deadlocks on `ro mcp serve`, ignore JSON-RPC notifications cleanly, return MCP `content` arrays for Solo-mode tool outputs, pass prompt/brief non-emptily in `ro run` without mutating unrelated config files unnecessarily, send `session/set_config_option` (`mode`/`model`) instead of deprecated `session/set_mode`, and parse standard ACP `toolCall` / `options` permission payloads accurately.

## Specifications

### Acceptance criteria

**Slice 1: Close-Gate Security, Real Git Hygiene, Index Auto-Rebuild, and Traceability Hardening**
Outcome: `O-9391f951`
1. `RoStore::open` automatically rebuilds `.ro/ro-index.sqlite` from canonical JSON files on disk when `ro-index.sqlite` is missing and canonical files exist (while keeping clean empty workspace behavior intact).
2. `ro test run`, `ro review run`, `ro certify run`, and `ro certify record` probe real `git status --porcelain=v1 --untracked-files=all` and `git rev-parse --verify HEAD` inside git repositories rather than hardcoding `dirty = false` and `ZERO_OID` (falling back safely in non-git `TempDir` test harnesses).
3. `ro finding ignore` refuses blocking findings without CON-01 human approval (`--approved-by` or interactive Solo approval), rejects empty `--why` / notes, rejects non-`Open` findings, and rejects terminal goals; `finding resolve` likewise requires `Open` status and non-empty notes.
4. `ro-core::traceability` matches `governs:` / `verifies:` anchors exclusively inside line/block/HTML/hash comments, parses multiple comma/whitespace-separated `B-*` IDs after one marker without early stop, and matches `dir/**.ext` globs accurately.
5. `RoEngine::audit()` and `goal_close()` require `OutcomeRecord.status == Confirmed`, fail when the latest `detail.evidence` fails or references invalid subjects, verify `verifies:` test anchors directly in workspace test files instead of blindly trusting unexecuted `test_registry`, surface `BehaviorStatus::Defect` (`--status defect` on `ro behavior list`), and expose `ro preflight --goal <ID>`.
6. `ro goal accept` supports `--reviewed <sha256:...>` and binds `BeforeYouAcceptReport.digest` into the acceptance approval digest; `ro certify run --mode ladder` always verifies pinned `.ro/certification.json` when present; and `ro surfaces check` exits 1 with `"ok": false` on drift.

**Slice 2: Strict State-Machine, Uniqueness, Lock, and Read-View Integrity**
Outcome: `O-0a2a6430`
1. `area add`, `behavior add`, and `decide request` reject duplicate identifiers instead of silently overwriting existing canonical files.
2. `idea_set_status`, `plan_approve`, `plan_close`, `behavior_retire`, `work_done`, and `work_start` enforce closed state-machine transitions and goal-status preconditions consistently across CLI and engine.
3. `work_done` merges and deduplicates `changed_paths` cumulatively across runs rather than erasing prior modified paths when `--changed-path` is omitted.
4. `status` and `next` reject nonexistent `--goal` filters, surface `WaitingHuman` / `Blocked` next actions for terminal goals or open `Blocking` findings accurately, `outcome show` emits readable details, `authority status` reports effective policy from `load_effective_policy()`, and `config_pin` acquires the store lock around writes.

**Slice 3: Lossless `ro migrate-from-gdd` State & Config Import**
Outcome: `O-e7df118d`
1. `ro migrate-from-gdd` converts `.gdd/models.json` (`roles` -> `rungs`), `.gdd/tests.json` (`entries` -> `command`), and `.gdd/certification.json` into valid `.ro/*.json` schemas instead of raw-copying incompatible Node schemas.
2. `ro migrate-from-gdd` imports `findings`, `decisions`, `evidence`, `reviews`, `certifications`, `authority`, and secondary `outcomes` from `.gdd/` instead of dropping them.
3. `ro migrate-from-gdd` imports or explicitly accounts for `checkpoints.json`, `ledger.json`, `autonomy.json`, `"superseded"` work items, and behavior `"defect"` metadata cleanly with zero unrecorded silent drops.

**Slice 4: MCP Stdio & ACP v1 Runner Protocol Hardening**
Outcome: `O-22f913de`
1. `ro mcp serve` handles `notifications/initialized` and other JSON-RPC notifications without writing spurious error responses, avoids stdin/stdout stdio deadlocks in Solo mode, and includes standard MCP `content` arrays alongside `structuredContent` for tool results.
2. `ro run` preserves non-empty task briefs end-to-end (rejecting or safely handling empty brief configurations where inappropriate) and avoids brittle side effects during prompt dispatch.
3. ACP v1 client sessions send `session/set_config_option` (`mode` / `model`) rather than legacy `session/set_mode` and decode standard `toolCall` / `options` permission payloads accurately.

### Input forms

- **CLI flags (`ro preflight`, `ro goal accept --reviewed`, `ro finding ignore`, `ro behavior list --status`)** — closed enum/string/digest CLI flags — accepts: exact declared option names, `sha256:<hex>` digests, and closed status enums (`active|retired|defect|all`) — because: arbitrary CLI tokens cannot invent relaxed checks — otherwise: `invalid_arguments` / closed parse refusal.
- **Canonical `.ro/` JSON & `.gdd/` migration artifacts** — schema-validated JSON records — accepts: closed enums for finding/work/outcome/behavior/plan/idea states and valid GDD migration manifests — because: corrupted or unrecognized variants must fail closed rather than silently coerce — otherwise: schema/migration refusal error.
- **Source & test files scanned for traceability anchors** — UTF-8 source/test text — accepts: `governs:` and `verifies:` tokens inside recognized comment syntax with comma/whitespace-separated `B-*` IDs and glob patterns including `dir/**.ext` — because: string literals and multi-ID lists must not cause false links or silent truncation — otherwise: unanchored declarations flagged deterministically by `audit`.
- **JSON-RPC stdio & ACP v1 frames** — newline-delimited JSON-RPC messages — accepts: requests (with `id`), notifications (without `id`), and structured `toolCall` / `options` permission requests — because: protocol mismatches hang or mis-deny legitimate tool calls — otherwise: clean JSON-RPC error or closed protocol refusal.

**Departs from the obvious**
- `governs:` and `verifies:` strings inside double-quoted/raw string literals or Markdown prose outside comments are ignored by traceability scanning in Slice 1 so test assertions mentioning `governs: B-...` never register as real code/test anchors.
- `git` hygiene probing falls back safely to clean non-git defaults only when the workspace is outside any `.git` repository (for isolated `TempDir` E2E fixtures), whereas inside a git worktree it always enforces real `git status --porcelain=v1` cleanliness and `HEAD` SHA binding.

### Work

- **Fix auto-rebuild, git hygiene, finding-ignore CON-01, traceability, close-gate audit/preflight, accept digest, and surfaces exit code** — implement — `crates/ro-store/src/store.rs`, `crates/ro-core/src/traceability.rs`, `crates/ro-core/src/engine.rs`, `crates/ro-core/src/acceptance.rs`, `crates/ro-cli/src/args.rs`, `crates/ro-cli/src/commands.rs` — GOAL-2026-12-ro-parity-close-gate-hygiene-index/WORK-0001
- **Verify Slice 1 close-gate invariants and CLI/engine regressions** — verify — `crates/ro-store/tests/**`, `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — GOAL-2026-12-ro-parity-close-gate-hygiene-index/WORK-0002
- **Fix state uniqueness, transition guards, additive work changed paths, effective-policy authority, read views, and config_pin locking** — implement — `crates/ro-core/src/engine.rs`, `crates/ro-core/src/store_helpers.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-cli/src/args.rs` — GOAL-2026-12-ro-parity-state-machine-uniqueness/WORK-0001
- **Verify Slice 2 state-machine and read-view tests** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — GOAL-2026-12-ro-parity-state-machine-uniqueness/WORK-0002
- **Fix lossless migrate-from-gdd schema conversion and complete entity import** — implement — `crates/ro-core/src/migrate.rs`, `crates/ro-core/src/model.rs`, `crates/ro-cli/src/commands.rs` — GOAL-2026-12-ro-parity-lossless-migration/WORK-0001
- **Verify Slice 3 migration parity and round-trip integrity tests** — verify — `crates/ro-core/tests/**`, `crates/ro-cli/tests/**` — GOAL-2026-12-ro-parity-lossless-migration/WORK-0002
- **Fix MCP notification/deadlock/content handling and ACP v1 ro run brief/config/permission handling** — implement — `crates/ro-mcp/src/server.rs`, `crates/ro-cli/src/acp.rs`, `crates/ro-cli/src/commands.rs`, `crates/ro-core/src/runner.rs` — GOAL-2026-12-ro-parity-mcp-and-acp-runner/WORK-0001
- **Verify Slice 4 MCP stdio and ACP v1 runner tests** — verify — `crates/ro-mcp/tests/**`, `crates/ro-cli/tests/**` — GOAL-2026-12-ro-parity-mcp-and-acp-runner/WORK-0002

### Outcome delta

**Deliver** — `O-9391f951`, `O-0a2a6430`, `O-e7df118d`, `O-22f913de` (all confirmed under `AREA-authority-and-execution`, `AREA-delivery-engine`, `AREA-durable-storage`, `AREA-surfaces-mcp-ci`).

**Change** — _None yet._ No existing outcomes change statements.

**Propose** — `O-9391f951`, `O-0a2a6430`, `O-e7df118d`, `O-22f913de` (proposed and confirmed prior to emission).

### Behavior delta

**Keep** — `B-0bf8e637`, `B-b36e6199`, `B-4c6f9b78`, `B-1c3cce70`, `B-bc9951a2`, `B-e329adf1`, `B-362d9391`, `B-c9e94d51`, `B-0d3e225c` (all remain true and preserved).

**Replace** — _None yet._ No existing behavior becomes false.

**Amend** — _None yet._ All fixes strengthen enforcement or fix defects without contradicting existing confirmed guarantees (any behavior clarification discovered during implementation will be amended explicitly).

**Establish** — New narrow parity behaviors to be captured in each slice after implementation lands.
