Plan: Ro-core-hardening-and-acceptance-ux
===============================================================================

> Status: Specifying
> Idea: IDEA-2026-12-ro-core-hardening-and-acceptance-ux
> Created: 2026-12-02
> Preserves: B-33d7a639, B-76792827, B-f561e319, B-69609a91, B-f84248fd, B-96fac8f1, B-8f569804, B-974d9aa0, B-dd4146d7, B-b89ea4ef, B-06ae8a8c, B-25f0e11d, B-50a547a2, B-557b9ed2, B-acf1cf27
> Approved-by: Rodney Willis
> Approved: 2026-12-02T20:34:51.526Z v1 sha256:74ca218d1b927bd322215ecdaa57d289e42078682f0216a81119933faaf0a661
> Goals: GOAL-2026-12-ro-core-hardening-and-acceptance-ux, GOAL-2026-12-ro-core-acceptance-ux
> Goal: GOAL-2026-12-ro-core-hardening-and-acceptance-ux, GOAL-2026-12-ro-core-acceptance-ux
> Slice 1: emitted GOAL-2026-12-ro-core-hardening-and-acceptance-ux
> Slice 2: emitted GOAL-2026-12-ro-core-acceptance-ux

## Concept

This stream resolves all 14 non-blocking findings (`FIND-0011`–`FIND-0013` from Slice 1, `FIND-0008`–`FIND-0009` from Slice 3, `FIND-0006` from Slice 4, `FIND-0014`–`FIND-0019` from Slice 5, and `FIND-0005`–`FIND-0006` from Slice 6) across `ro-store`, `ro-exec`, `ro-surfaces`, `ro-core`, `ro-cli`, and `ro-integration-tests`, and introduces human-centered acceptance reporting and narrow authoring safeguards in `ro-core`, `ro-cli`, `ro-mcp`, and `ro-surfaces`.

Every fix and capability is governed by its own **narrow, present-tense confirmed outcome** (`20` outcomes total) paired 1:1 with a **short, narrow behavior** and automated regression tests:

- **Slice 1 (All 14 Non-Blocking Findings Hardening):** Eliminates concurrent `detail.json` lost updates via per-goal OS locking and makes `.ro/config-pins.json` writes atomic (`FIND-0014`); fails closed on duplicate `goal create` IDs (`FIND-0015`); preserves `"verified"` criteria and canonical `goal.json` status when migrating GDD `32.1.3` or greater repositories (`FIND-0016`); supports `**/*.rs` and segment-aware globs in `path_matches_pattern` (`FIND-0017`); requires an explicit `--harness` to match `(role, harness)` strictly without fallback while preserving area ID/name casing (`FIND-0018`); exits non-zero (`"ok": false`) on failed `ro test run` / `ro certify run` while recording the run (`FIND-0019`); blocks reserved `HOME`/`PATH` as `api_key_env` (`FIND-0008`) and enforces total wall-clock deadlines in `probe_loopback_http` (`FIND-0009`); avoids `Duration::MAX` clock overflow (`FIND-0011`), tests `acquire_shared` across platforms (`FIND-0012`), and locks `.store.lock` inside public `RoIndex::rebuild_from_canonical` (`FIND-0013`); validates `generator_version` and `tpl.id` before writing any surface file (`Slice 4 FIND-0006`); keeps `ro mcp serve --json` stdout strictly valid JSON-RPC AND exercises compiled `ro mcp manifest`, `ro mcp serve`, and `ro --certification-config` directly in CLI E2E tests (`Slice 6 FIND-0005`); and always builds fresh `ro`/`ro-mcp`/`acp_stub_agent` binaries in `parity_32_1_3` (`Slice 6 FIND-0006`).
- **Slice 2 (Human-Readable Acceptance UX & Traceability Visibility):** Adds optional `consequence` recording to non-blocking (`advisory`) findings across `ro-core`, `ro-cli`, and `ro-mcp`; adds `crates/ro-core/src/acceptance.rs` (`BeforeYouAcceptReport`) and `ro goal acceptance-report` (plus `ro status --goal <id>` integration) rendering structured, human-readable Markdown tables instead of dense wrapped prose walls, surfacing (a) non-blocking findings paired with the practical consequences of leaving them unresolved, (b) changed code paths with no governing behavior, and (c) active behaviors missing a link to a confirmed outcome; and updates `crates/ro-surfaces/templates/` guidance so agents write narrow outcomes, short behaviors, and thorough code coverage.

Note: `ro-core` is an `adopter` repository of GDD `32.1.3`; `.gdd-controller/` itself is read-only here, so Items 1–3 are built directly into `ro-core`'s native `.ro/` engine, `ro` CLI, `ro-mcp`, and `ro-surfaces` templates, while this plan's `.gdd/` artifacts model those narrow outcome and behavior practices immediately.

### Architecture Diagram

```mermaid
flowchart TB
    subgraph Slice1["Slice 1: Hardening Across Existing Crates (14 Findings -> 16 Narrow Outcomes/Behaviors)"]
        StoreLock["ro-store/lock.rs & index.rs\nchecked_add timeout, acquire_shared tests,\nlocked rebuild_from_canonical"]
        ExecSec["ro-exec/env.rs, endpoint.rs, config_pin.rs\nreject HOME/PATH api_key_env,\nwall-clock probe deadline, atomic pins"]
        SurfPreflight["ro-surfaces/manager.rs\npreflight empty generator_version & tpl.id"]
        CoreFixes["ro-core/engine.rs, migrate.rs, traceability.rs\nper-goal OS lock, duplicate goal refusal,\n32.1.3+ verified criteria, **/*.rs globs"]
        CliParity["ro-cli & parity_32_1_3\nstrict --harness, exit 1 on failed runs,\nsilent mcp --json EOF, always-fresh bins"]
    end

    subgraph Slice2["Slice 2: Human-Readable Acceptance UX & Traceability Visibility (4 Narrow Outcomes/Behaviors)"]
        FindCons["FindingRecord.consequence\nro finding add --consequence & MCP"]
        AcceptMod["crates/ro-core/src/acceptance.rs\nBeforeYouAcceptReport Markdown generator\n+ uncovered_code_paths + unlinked_behaviors"]
        CliAccept["ro goal acceptance-report [--output] [--json]\n+ ro status --goal integration"]
        SurfGuide["crates/ro-surfaces/templates/\nnarrow outcomes & short behaviors guide"]
    end

    StoreLock --> CoreFixes
    ExecSec --> CliParity
    CoreFixes --> AcceptMod
    FindCons --> AcceptMod
    AcceptMod --> CliAccept
    SurfPreflight --> SurfGuide
```

## Workflows

### Workflow Overview & Acceptance Audit Loop

```mermaid
flowchart TD
    Start["Developer or Agent Completes Goal Work"] --> RecordFind["Any non-blocking advisory finding?\nro finding add --severity advisory --why ... --consequence ..."]
    RecordFind --> CloseCheck["Run ro audit --goal G & ro close --goal G"]
    CloseCheck --> GenReport["Operator runs ro goal acceptance-report --goal G [--output report.md]"]
    GenReport --> ScanCode["BeforeYouAcceptReport scans changed_paths vs active behaviors"]
    ScanCode --> ScanBeh["Scans active behaviors vs confirmed outcomes"]
    ScanBeh --> RenderMd["Renders scannable Markdown tables:\nOutcomes, Criteria, Tests/Cert, Non-blocking Consequences,\nUncovered Code Paths, Unlinked Behaviors"]
    RenderMd --> Decision{"Gaps or unacceptable\nconsequences found?"}
    Decision -- "Yes" --> FixOrBind["Capture narrow behavior / link outcome /\nfix high-risk finding before accepting"]
    Decision -- "No" --> Accept["Human accepts via CON-01 proof:\nro goal accept --goal G ..."]
```

### Sequence: Concurrent Mutation Locking & Acceptance Report Generation

```mermaid
sequenceDiagram
    participant OpA as Concurrent ro Process A
    participant OpB as Concurrent ro Process B
    participant Lock as .ro/goals/G/.goal.lock
    participant Engine as RoEngine + acceptance.rs
    participant Out as Stdout / report.md

    OpA->>Lock: acquire exclusive OS lock
    OpB->>Lock: wait (bounded timeout / lock_contention_timeout)
    OpA->>Engine: read detail.json -> mutate -> atomic write -> release lock
    OpB->>Lock: acquire exclusive OS lock
    OpB->>Engine: read latest detail.json -> mutate -> atomic write -> release lock
    Engine->>Engine: build BeforeYouAcceptReport (findings + consequences + uncovered paths + unlinked behaviors)
    Engine->>Out: emit structured Markdown report + deterministic SHA-256 digest
```

### State & Lifecycle Diagram: Acceptance Report Completeness Checks

```mermaid
stateDiagram-v2
    [*] --> TargetGoal
    TargetGoal --> InspectingTraceability: ro goal acceptance-report
    InspectingTraceability --> FindingsEvaluated: Extract non-blocking findings & consequences
    FindingsEvaluated --> CoverageChecked: Diff work changed_paths vs active behaviors applies_to
    CoverageChecked --> LinksChecked: Check every active BehaviorRecord.outcome_id resolves to Confirmed outcome
    LinksChecked --> MarkdownReady: Format structured Markdown + SHA-256 digest of LF Markdown
    MarkdownReady --> [*]: Operator reviews & runs CON-01 ro goal accept on Satisfied goal
```

### Journey coverage

- **Originating idea:** `IDEA-2026-12-ro-core-hardening-and-acceptance-ux` (initial revision).
- **Actors & triggers:** (1) Automated/human `ro` CLI callers, concurrent workers, and `ro migrate-from-gdd` users exercising hardened storage/execution/engine/MCP paths in Slice 1; (2) Human operator reviewing `ro goal acceptance-report` (on any existing goal state) and `ro status --goal` before running `ro goal accept` in Slice 2; (3) Agents reading `ro-surfaces` templates to author narrow outcomes and behaviors.
- **Feedback, failure & recovery:** Duplicate goal IDs fail closed with `goal_already_exists`; explicit `(role, harness)` mismatches fail closed with `invalid_argument` while omitted `--harness` resolves the first configured rung for `--role` and validates `rung.harness` through `AgentHarness` before `ReadOnlyGate`; if a concurrent race changes state between `verify_human_action` and acquiring `.goal.lock`, the immutable `ApprovalReceipt` is preserved with a `"human_action.stale_state_refused"` event and the call fails with `invalid_state_transition`; reserved `HOME`/`PATH` in `api_key_env` fails closed with `env_var_not_allowlisted`; failed `ro test run`/`ro certify run` records failure telemetry and exits `1` on stdout with `"ok": false` while keeping child `"exit_code"` intact; `--output` refuses `.ro/`, `.gdd/`, and directories; invalid `--consequence` returns `invalid_argument` on CLI or `invalid_params` on MCP while omitted `consequence` on non-blocking findings renders an explicit missing-consequence notice in pure deterministic Markdown; uncovered non-metadata paths and active behaviors lacking a confirmed `outcome_id` render in dedicated sections so operators can remediate before accepting.
- **Confirmed outcomes:** All 20 narrow outcomes (`O-0c7b6d6f`, `O-b60cff19`, `O-29204322`, `O-8c81a2bc`, `O-9b4992a9`, `O-2a6e6f7d`, `O-8da72293`, `O-9325807b`, `O-923bb115`, `O-9d980a88`, `O-a3fe68d8`, `O-9d60abad`, `O-1e794015`, `O-2174e4f9`, `O-5232aef8`, `O-454ce1de`, `O-0cbe7977`, `O-5821c6aa`, `O-73877149`, `O-5a919dd4`) confirmed by Rodney Willis.
- **Explicit deferrals:** Modifying `.gdd-controller/` in this adopter repo (forbidden by `AGENTS.md`; Items 1–3 belong natively in `ro-core`); any post-Stream-1 release/usage/UI work.

## Specifications

### Data Contracts & Design Rules

1. **Per-Goal Lock Ordering & Atomic Pin Persistence (`FIND-0014`, `FIND-0015`, `FIND-0013`):**
   - `RoEngine` wraps every live goal-creating and goal-mutating method (`goal_create`, `work_add`, `work_start`, `work_done`, `decide_request`, `decide_resolve`, `evidence_record`, `finding_add`, `finding_resolve`, `finding_ignore`, `test_register`, `test_record_run`, `certify_record`, `certify_record_verified`, `goal_close`, `goal_accept`) in dedicated exclusive OS kernel locks separate from `.ro/.store.lock` (so inner `RoStore` calls never re-acquire `.ro/.store.lock` on the same thread/process):
     - `.ro/.goals-create.lock` serializes `goal_create`, then ensures `.ro/goals/<goal_id>/` exists and acquires `.ro/goals/<goal_id>/.goal.lock` before checking for existing `goal.json`/`detail.json` or writing initial files (strict lock order: `.goals-create.lock -> .goal.lock`).
     - Per-goal mutators acquire `.ro/goals/<goal_id>/.goal.lock` around reading `detail.json`, mutating, emitting events, and writing `detail.json` / updating `goal.json`.
     - Human-gated mutators (`decide_resolve`, `certify_record_verified`, `goal_accept`) check preconditions *both before* `verify_human_action` (outside `.goal.lock`, so interactive `/dev/tty`/`CONIN$` waits cannot starve concurrent processes into `lock_contention_timeout`) *and again after* acquiring `.goal.lock` and re-reading canonical goal state. If a concurrent process invalidated the precondition after `verify_human_action` persisted its single-use nonce and immutable `ApprovalReceipt` (preserving `B-557b9ed2` non-repudiation), the post-lock check retains the receipt, appends a `"human_action.stale_state_refused"` event linking `receipt_id` and target ID under `.goal.lock`, and returns `CoreError::InvalidStateTransition` (`invalid_state_transition`); `certify_record_verified` calls an unlocked inner `certify_record_unlocked` helper under that single `.goal.lock` rather than calling `certify_record` recursively.
   - `goal_create` checks for existing `goal.json` or `detail.json` under the locks and fails closed with `CoreError::GoalAlreadyExists { goal_id }` (`goal_already_exists`) without altering existing state.
   - `ConfigPinStore::save_to_file` writes via a sibling temp file with `sync_all()` and atomic rename/replace.
   - `RoIndex::rebuild_from_canonical` acquires `.ro/.store.lock` exclusively via `OsLockHandle::acquire`, delegating unlocked inner repair to `RoIndex::rebuild_from_canonical_unlocked` for `RoStore::rebuild_index` (which already holds `.store.lock`).

2. **Migration Fidelity & Recursive Glob Matching (`FIND-0016`, `FIND-0017`):**
   - `stage_goals` in `crates/ro-core/src/migrate.rs` maps GDD `32.1.3`+ `success_criterion` status `"verified"` (alongside `"satisfied" | "done" | "passed"`) to `satisfied: true`, and applies `goal_json_status` *after* iterating `nodes` even when `graph.json` lacks a `"goal"` node.
   - `path_matches_pattern` in `crates/ro-core/src/traceability.rs` evaluates segment-aware patterns supporting `**` (zero or more segments, e.g. `**/*.rs`, `crates/**/*.rs`), single-segment `*`, exact matches, `dir/`, `dir/**`, and `*.ext`.

3. **Execution, Lock, Surface & CLI/Test Hardening (`FIND-0008`, `FIND-0009`, `FIND-0011`, `FIND-0012`, `Slice 4 FIND-0006`, `FIND-0018`, `FIND-0019`, `Slice 6 FIND-0005`, `Slice 6 FIND-0006`):**
   - `OsLockHandle::acquire` uses `Instant::now().checked_add(options.timeout)` so `Duration::MAX` saturates cleanly without panicking, and `acquire_shared` concurrency is verified on POSIX and `windows-latest`.
   - `EnvAllowlist::resolve_from_map` rejects `HOME`, `PATH`, `USERPROFILE`, and `PATHEXT` (case-insensitive) when configured as `api_key_env` (`EnvVarNotAllowlisted`).
   - `probe_loopback_http` tracks a single wall-clock deadline across all `TcpStream::read` iterations so slow-drip servers cannot exceed `config.timeout`.
   - `SurfaceManager::sync_selected` preflights non-empty `generator_version` and per-template `id` (`SurfaceManifestInvalid`) before writing any file.
   - `cmd_run` passes `Option<AgentHarness>`: pinned `.ro/models.json` is loaded first; when `--harness <H>` is explicit, `execute_acp_run` requires a matching `(role, H)` rung strictly (`invalid_argument` if absent, zero fallback); when `--harness` is omitted (`None`), `execute_acp_run` selects the first configured rung matching `--role` and parses `rung.harness` through closed `AgentHarness::parse` (`invalid_argument` if unrecognized) *before* executing `ReadOnlyGate`. The resolved `AgentHarness` drives `ReadOnlyGate`, `RO_HARNESS`, and the JSON `"harness"` output field identically in both modes.
   - `area add` keeps exact ID and display-name casing in human stdout output (`Area <ID> (<Name>) status=<lowercase>`).
   - `CommandOutput` adds non-serialized control fields `ok: bool`, `process_exit_code: i32`, and `silent: bool`:
     - Failed `ro test run` and `ro certify run` persist failure telemetry into `.ro/`, write human text or JSON (`{"command": "test.run"|"certify.run", "ok": false, "run"|"certification": ..., "exit_code": <child Option<i32>>, "stdout": ..., "stderr": ...}`) to **stdout** (preserving the child process `exit_code` field without overwriting it), and exit with OS process status **1** (`process_exit_code: 1`).
     - `ro mcp serve` sets `silent: true` so `run_cli` emits zero trailing stdout lines after EOF even if `--json` is passed.
   - CLI integration tests exercise compiled `ro mcp manifest`, `ro mcp serve`, and `ro --certification-config` directly, and `parity_32_1_3::compiled_bins` always builds fresh `ro`, `ro-mcp`, and `acp_stub_agent` binaries via `cargo build --offline --locked`.

4. **Human-Readable Acceptance Report, Finding Consequences & Narrow Guidance (Items 1–3):**
   - `FindingRecord` (`crates/ro-core/src/types.rs`) adds optional `#[serde(default)] pub consequence: Option<String>` (preserving backward compatibility when absent in legacy `.ro/` files), populated via `ro finding add --consequence <text>` and optional `consequence` on `ro_finding_add` MCP staging. Explicit `--consequence` / `consequence` accepts both `advisory` and `blocking` findings and rejects trimmed-empty strings or ASCII control characters (`< 0x20` or `0x7f`) with `invalid_argument` on CLI and `invalid_params` on MCP.
   - `crates/ro-core/src/acceptance.rs` implements `BeforeYouAcceptReport` (`RoEngine::before_you_accept(goal_id)`), accepting any existing goal status (`active`, `paused`, `blocked`, `awaiting_human`, `satisfied`, `accepted`; refusing unknown goal IDs with `not_found`):
     - **Markdown (`markdown`):** Clean headings and scannable Markdown tables (`Summary`, `Outcomes`, `Success Criteria`, `Tests & Certification`, `Non-Blocking Findings & Unresolved Consequences`, `Uncovered Changed Code Paths`, `Unlinked Active Behaviors`, `Decisions`). Rendered Markdown is a pure function of canonical `.ro/` state with zero wall-clock timestamps or environment-dependent paths, and every table is deterministically sorted by stable identifier (`id` for outcomes/criteria/findings/decisions, `behavior_id` for unlinked behaviors, lexicographical path for `uncovered_code_paths`). Any non-blocking finding missing a consequence is flagged explicitly in the table and via `consequence_missing: true`.
     - **Deterministic `digest`:** `sha256:<hex>` computed over UTF-8 LF-normalized bytes of `markdown` (identical across repeated runs over unchanged `.ro/` state).
     - **`uncovered_code_paths`:** Sorted deduplicated work `changed_paths` excluding `.ro/` and `.gdd/` metadata prefixes that match no active `BehaviorRecord.applies_to` glob via `path_matches_pattern`.
     - **`unlinked_behaviors`:** Every active `BehaviorRecord` in `.ro/behaviors/` whose single `outcome_id` is trimmed-empty, absent from `.ro/outcomes/`, or resolves to an `OutcomeRecord` whose `status` is not `LifecycleStatus::Confirmed` (e.g., `proposed` or `retired`), preserving `BehaviorRecord` and `RoStore` schemas untouched.
   - **CLI & JSON placement:**
     - `ro goal acceptance-report --goal <ID> [--output <PATH>] [--json]`: prints rendered Markdown on human stdout, or `{"command": "goal.acceptance_report", "ok": true, "report": ...}` under `--json`. When `--output <PATH>` is supplied, refuses existing directories or paths inside `.ro/` or `.gdd/` (and symlink/traversal escapes) with `path_outside_workspace` or `invalid_argument`, safely writes/overwrites the workspace-confined Markdown file elsewhere, and prints a short confirmation line (human) or `{"command": "goal.acceptance_report", "ok": true, "written_path": ..., "report": ...}` (JSON) to stdout.
     - `ro status --goal <ID> --json`: embeds `"before_you_accept": <BeforeYouAcceptReport | null>` at the top level of CLI JSON output when `--goal <ID>` matches an existing goal (`null` when `--goal` is omitted or unknown), keeping `RoEngine::status` and `ro_status` MCP responses unchanged.
   - **Surface authoring guidance (`crates/ro-surfaces/templates/`):** Skill/command/copilot templates explicitly require narrow, present-tense, always-true outcomes (never combining unrelated guarantees), short single-guarantee behaviors with thorough code coverage, `--consequence` on non-blocking findings, and running `ro goal acceptance-report` before human acceptance. (`B-f84248fd` continues governing SHA-256 surface ownership unchanged; template guidance establishes its own narrow behavior linked to `O-5a919dd4`.)

### Acceptance criteria

**Slice 1: Resolve All 14 Stream 1 Non-Blocking Findings with Narrow Outcomes and Behaviors**

Outcome: All 14 non-blocking findings from Stream 1 Slices 1–6 (`FIND-0011`–`0013`, `FIND-0008`–`0009`, Slice 4 `FIND-0006`, `FIND-0014`–`0019`, Slice 6 `FIND-0005`–`0006`) are fixed, covered by 16 narrow confirmed outcomes and behaviors, and verified across concurrent, CLI, MCP, library API, and cross-platform checks.

Constraint: [CON-01]
Constraint: [CON-02]
Constraint: [CON-03]
Constraint: [CON-04]
Constraint: [CON-05]
Constraint: [CON-06]
Constraint: [SDEC-08-SCOPE]

1. Concurrent mutations against the same goal preserve every added work item without lost updates, concurrent post-verification races retain the `ApprovalReceipt` with a stale-state refusal event and return `invalid_state_transition`, canonical index rebuilds refuse with `lock_contention_timeout` while `.store.lock` is held and succeed once released, OS lock acquisition handles `Duration::MAX` without panicking, and shared OS locks allow concurrent readers while excluding exclusive writers across POSIX and Windows.
2. `ro goal create` with an already-existing goal identifier refuses with `goal_already_exists` leaving prior state untouched, `.ro/config-pins.json` saves atomically without leaving broken pin files, `ro migrate-from-gdd` imports GDD `32.1.3`+ `"verified"` criteria as `satisfied: true` and honors `goal.json` status even when `graph.json` lacks a `"goal"` node, and `**/*.rs` globs match nested source files across `ro behavior list` and `ro audit`.
3. Child environment resolution rejects `HOME` and `PATH` as `api_key_env` with `env_var_not_allowlisted`, HTTP loopback health probes against a slow-drip local listener time out within the configured total wall-clock budget, and surface synchronization rejects empty `generator_version` or empty template `id` with `surface_manifest_invalid` without creating files on disk.
4. `ro run --role R --harness H` fails closed when `(R, H)` is absent from pinned `models.json` while omitted `--harness` resolves the first matching rung for `R`, validates `rung.harness` before `ReadOnlyGate`, and enforces identical read-only gate refusals with or without `--harness`; `ro area add` preserves exact ID and name casing on stdout; failed `ro test run` and `ro certify run` persist failure records and exit `1` on stdout with `"ok": false` while keeping child `exit_code` intact; `ro mcp serve --json` produces zero non-JSON-RPC output on EOF; compiled `ro` CLI checks verify `ro mcp manifest|serve` and `ro --certification-config` refusal directly; and the `32.1.3` parity harness always builds current workspace binaries before executing.

**Slice 2: Human-Readable Markdown Acceptance Reports, Finding Consequences, and Narrow Authoring Guidance**

Outcome: `ro-core`, `ro-cli`, `ro-mcp`, and `ro-surfaces` deliver structured Markdown **Before you accept** reports with non-blocking finding consequences, uncovered-code and unlinked-behavior auditing, and narrow authoring guidance backed by 4 narrow outcomes and behaviors.

Constraint: [CON-01]
Constraint: [CON-02]
Constraint: [CON-06]
Constraint: [SDEC-08-SCOPE]

1. `ro finding add --consequence <text>` and optional `consequence` on MCP `ro_finding_add` persist and reload finding consequences while rejecting trimmed-empty or control characters (`invalid_argument` on CLI, `invalid_params` on MCP), and legacy `.ro/` goal files lacking `consequence` continue loading cleanly.
2. `ro goal acceptance-report --goal <ID>` succeeds across active through accepted goals, prints scannable Markdown tables deterministically ordered by stable IDs with zero wall-clock timestamps (never dense prose walls) covering outcomes, criteria, test/cert verification, non-blocking finding consequences (explicitly highlighting missing consequences), uncovered code paths, unlinked behaviors, and decisions with an identical SHA-256 digest of LF Markdown across repeated runs, writes/overwrites cleanly via `--output` only inside workspace non-metadata paths (refusing escapes, `.ro/`, `.gdd/`, and directories), and embeds `before_you_accept` in `ro status --goal <ID> --json` without altering `ro_status` MCP responses.
3. For goals whose work touched files outside `.ro/` and `.gdd/` or whose `.ro/behaviors/` contains behaviors with empty, missing, or unconfirmed `outcome_id` links, the acceptance report enumerates every uncovered changed path and unlinked behavior, and reports empty lists when every changed path is governed and every active behavior links to a confirmed outcome.
4. Managed surfaces synced via `ro-surfaces` contain explicit instructions to write narrow, present-tense outcomes, short single-guarantee behaviors with thorough code coverage, `--consequence` on non-blocking findings, and `ro goal acceptance-report` review before acceptance, with zero surface drift on root GDD `32.1.3` files.

### Input forms

- **Existing goal identifier on `ro goal create --id`** — caller-supplied string — accepts: canonical goal ID not already present in `.ro/goals/` — because: silently overwriting an existing goal destroys active work items and counters — otherwise: `goal_already_exists`
- **GDD `32.1.3`+ migration snapshot** — `.gdd/` directory read by `migrate_from_gdd` — accepts: valid JSON/JSONL goal and `graph.json` records including `"verified"` criterion status and canonical `goal.json` status with or without a `"goal"` node — because: already-verified criteria and goal states must survive cutover intact — otherwise: `migration_source_invalid`
- **Behavior `applies_to` glob pattern** — string pattern matched by `path_matches_pattern` — accepts: forward-slash normalized paths, exact paths, `dir/`, `dir/**`, `*.ext`, and recursive `**/*.ext` / `prefix/**/*.ext` globs without `..` traversal — because: recursive behavior globs must enforce traceability consistently across nested crates — otherwise: `false` (no match) or `path_outside_workspace` for unsafe paths
- **`--harness` on `ro run`** — optional CLI flag paired with `--role` — accepts: omitted (selects first rung for `--role` in pinned `.ro/models.json`) or closed `AgentHarness` variant explicitly configured for `(role, harness)` — because: silent fallback when explicit `--harness` is wrong dispatches an unintended model/provider — otherwise: `invalid_argument`
- **`api_key_env` in `EnvAllowlist`** — pinned config field in `.ro/models.json` or library call — accepts: non-empty env var name excluding reserved `HOME`, `PATH`, `USERPROFILE`, `PATHEXT` (case-insensitive) — because: forwarding host `HOME`/`PATH` breaks child environment isolation — otherwise: `env_var_not_allowlisted`
- **`generator_version` and template `id` in `SurfaceManager::with_templates`** — library inputs — accepts: non-empty trimmed strings — because: invalid metadata must reject before writing any surface file to disk — otherwise: `surface_manifest_invalid`
- **`--json` on `ro mcp serve`** — CLI boolean flag — accepts: suppressed for trailing CLI summary output while MCP JSON-RPC frames stream on stdout — because: trailing non-JSON-RPC JSON corrupts stdio MCP transport — otherwise: invalid CLI flags fail with `invalid_argument`
- **`--consequence` on `ro finding add` and `consequence` on `ro_finding_add`** — optional UTF-8 string (valid on both `advisory` and `blocking` findings) — accepts: non-empty trimmed UTF-8 text free of ASCII control characters (`< 0x20` or `0x7f`), or omitted/`None` (which triggers `consequence_missing: true` in `BeforeYouAcceptReport`) — because: human approvers need safe, scannable consequences in Markdown tables — otherwise: `invalid_argument` on CLI or `invalid_params` on MCP
- **`--output` path on `ro goal acceptance-report`** — optional filesystem path — accepts: non-empty workspace-confined file path outside `.ro/` and `.gdd/` metadata prefixes and not an existing directory (resolved safely without symlink escapes, overwriting target file if present) — because: report export must never corrupt `.ro/`/`.gdd/` state or write outside the repository workspace — otherwise: `path_outside_workspace` or `invalid_argument`

**Departs from the obvious**

- `ro test run` and `ro certify run` print full result JSON (or human text) on **stdout** with `"ok": false` (while keeping child `"exit_code"`) and exit OS status **1** whenever the executed suite or certifier fails, even though the command succeeded in recording the failure run record into `.ro/`.
- `ro mcp serve --json` prints zero trailing CLI JSON summary on EOF rather than emitting `{"command":"mcp","ok":true,"served":true}`.
- Legacy `.ro/goals/*/detail.json` findings without a `consequence` field deserialize cleanly (`consequence: None`) instead of failing schema validation, while `BeforeYouAcceptReport` flags `consequence_missing: true`.
- `ro run` without `--harness` selects the first matching configured rung for `--role` and validates `rung.harness` before `ReadOnlyGate`, whereas passing an explicit `--harness` refuses if that exact `(role, harness)` pair is absent.
- `--output` refuses paths inside `.ro/` or `.gdd/` even though they sit inside the workspace.

### Work

- **Acquire per-goal OS locks across RoEngine mutators and fix atomic ConfigPinStore writes** — implement — `crates/ro-store/src/lock.rs, crates/ro-store/src/index.rs, crates/ro-store/src/store.rs, crates/ro-exec/src/config_pin.rs, crates/ro-core/src/engine.rs, crates/ro-core/src/error.rs` — GOAL-2026-12-ro-core-hardening-and-acceptance-ux/WORK-0001
- **Fix duplicate goal refusal, 32.1.3+ verified criteria migration, recursive glob matching, strict harness selection, area casing, failed run exit codes, env/endpoint/surface preflights, silent MCP EOF, and parity binary freshness** — implement — `crates/ro-exec/src/env.rs, crates/ro-exec/src/endpoint.rs, crates/ro-surfaces/src/manager.rs, crates/ro-core/src/migrate.rs, crates/ro-core/src/traceability.rs, crates/ro-cli/src/acp.rs, crates/ro-cli/src/commands.rs, crates/ro-cli/src/lib.rs, crates/ro-integration-tests/tests/parity_32_1_3.rs` — GOAL-2026-12-ro-core-hardening-and-acceptance-ux/WORK-0002
- **Verify all 14 hardening fixes across ro-store, ro-exec, ro-surfaces, ro-core, ro-cli, windows_fs, and parity_32_1_3** — verify — `crates/ro-store/tests/ro_store_contracts.rs, crates/ro-exec/tests/**, crates/ro-surfaces/tests/surface_manager.rs, crates/ro-core/tests/ro_core_engine.rs, crates/ro-cli/tests/ro_cli_e2e.rs, crates/ro-integration-tests/tests/**` — GOAL-2026-12-ro-core-hardening-and-acceptance-ux/WORK-0003
- **Add FindingRecord consequence field and Markdown BeforeYouAcceptReport with uncovered code and unlinked behavior checks in ro-core, ro-cli, and ro-mcp** — implement — `crates/ro-core/src/types.rs, crates/ro-core/src/acceptance.rs, crates/ro-core/src/lib.rs, crates/ro-core/src/engine.rs, crates/ro-cli/src/args.rs, crates/ro-cli/src/commands.rs, crates/ro-mcp/src/registry.rs, crates/ro-mcp/src/staging.rs, crates/ro-mcp/src/server.rs` — GOAL-2026-12-ro-core-acceptance-ux/WORK-0001
- **Update managed ro-surfaces agent templates with narrow outcome, short behavior, consequence, and acceptance-report guidance** — implement — `crates/ro-surfaces/templates/**, crates/ro-surfaces/tests/surface_manager.rs` — GOAL-2026-12-ro-core-acceptance-ux/WORK-0002
- **Verify Markdown acceptance reports, finding consequences, uncovered code and unlinked behavior detection, and surface guidance** — verify — `crates/ro-core/tests/ro_core_engine.rs, crates/ro-cli/tests/ro_cli_e2e.rs, crates/ro-mcp/tests/ro_mcp_con02.rs, crates/ro-surfaces/tests/surface_manager.rs, crates/ro-integration-tests/tests/parity_32_1_3.rs` — GOAL-2026-12-ro-core-acceptance-ux/WORK-0003

### Outcome delta

**Deliver**

- `O-0c7b6d6f` — Concurrent ro mutations on the same goal are serialized so updates never overwrite or lose one another. (`AREA-delivery-engine`, Slice 1)
- `O-b60cff19` — Creating a goal with an identifier that already exists fails closed without modifying existing goal state. (`AREA-delivery-engine`, Slice 1)
- `O-29204322` — Migrating a GDD 32.1.3 or greater repository into .ro/ preserves verified success criteria and canonical goal statuses. (`AREA-delivery-engine`, Slice 1)
- `O-8c81a2bc` — Recursive glob patterns such as **/*.rs match target files during behavior lookups and audit checks. (`AREA-delivery-engine`, Slice 1)
- `O-9b4992a9` — Running ro run --harness fails closed when no matching rung is configured rather than falling back to a different harness. (`AREA-delivery-engine`, Slice 1)
- `O-2a6e6f7d` — Human CLI output for ro area add preserves the exact casing of area identifiers and display names. (`AREA-delivery-engine`, Slice 1)
- `O-8da72293` — Failed ro test run and ro certify run commands exit non-zero with "ok": false while still recording the failure in canonical state. (`AREA-delivery-engine`, Slice 1)
- `O-9325807b` — Updating .ro/config-pins.json uses atomic temp-file writes so interrupted writes never corrupt pinned digests. (`AREA-durable-storage`, Slice 1)
- `O-923bb115` — OS lock acquisition handles extreme timeout values safely without panicking on clock arithmetic overflow. (`AREA-durable-storage`, Slice 1)
- `O-9d980a88` — Shared OS file locks allow concurrent readers while excluding exclusive writers across supported platforms. (`AREA-durable-storage`, Slice 1)
- `O-a3fe68d8` — Canonical index rebuilds always hold the store exclusive lock before repairing JSONL tails or rewriting index state. (`AREA-durable-storage`, Slice 1)
- `O-9d60abad` — Child environment allowlisting refuses reserved HOME and PATH names as api_key_env so rung credentials cannot override isolated paths. (`AREA-authority-and-execution`, Slice 1)
- `O-1e794015` — Loopback HTTP endpoint probes enforce a total wall-clock timeout deadline so slow-drip local responses cannot stall execution. (`AREA-authority-and-execution`, Slice 1)
- `O-2174e4f9` — Surface synchronization validates generator version and template identifiers before writing any managed file to disk. (`AREA-surfaces-mcp-ci`, Slice 1)
- `O-5232aef8` — ro mcp serve keeps stdout strictly valid JSON-RPC without trailing CLI summary output even if --json is passed. (`AREA-surfaces-mcp-ci`, Slice 1)
- `O-454ce1de` — The 32.1.3 parity test suite always builds and exercises current ro and ro-mcp binaries rather than stale prebuilt executables. (`AREA-surfaces-mcp-ci`, Slice 1)
- `O-0cbe7977` — ro renders every goal's Before you accept report in structured, human-readable Markdown rather than dense wrapped text. (`AREA-delivery-engine`, Slice 2)
- `O-5821c6aa` — Non-blocking findings record and display the practical consequences of leaving them unresolved in the Before you accept report. (`AREA-delivery-engine`, Slice 2)
- `O-73877149` — Every Before you accept report explicitly lists changed code paths with no governing behavior and active behaviors with no linked outcome. (`AREA-delivery-engine`, Slice 2)
- `O-5a919dd4` — Managed ro-surfaces agent templates guide agents to author narrow, present-tense outcomes and short, single-guarantee behaviors with thorough code coverage. (`AREA-surfaces-mcp-ci`, Slice 2)

**Change** — _None._ All 20 outcomes are already confirmed in `.gdd/outcomes/` (`--approved-by "Rodney Willis"`).

**Propose** — _None._ All 20 narrow outcomes are proposed and confirmed in `.gdd/outcomes/`.

### Behavior delta

**Keep** — `B-33d7a639`, `B-76792827`, `B-f561e319`, `B-69609a91`, `B-f84248fd`, `B-96fac8f1`, `B-8f569804`, `B-974d9aa0`, `B-dd4146d7`, `B-b89ea4ef`, `B-06ae8a8c`, `B-25f0e11d`, `B-50a547a2`, `B-557b9ed2`, `B-acf1cf27` match `> Preserves:` in the plan header (`--preserves` bound on `plan specify`) and remain true unchanged (`B-f84248fd` continues governing SHA-256 surface manifest ownership while `O-5a919dd4` establishes the new narrow authoring-guidance behavior).

**Replace** — _None._ No existing behavior is made false or retired.

**Amend** — Update `B-21f4df25` (`RoEngine` concurrency lock, duplicate `goal_create` refusal, `consequence`, `BeforeYouAcceptReport`), `B-51caa3af` (`32.1.3`+ `"verified"` criteria & `goal.json` fallback status), `B-0bf8e637` (omitted vs explicit `--harness`, area casing, non-zero stdout+exit `1` on failed `test`/`certify`, silent `mcp serve --json`, `goal acceptance-report`, `--consequence`, `status --goal` embedding), and `B-4dbe8dfe` (optional `consequence` on `ro_finding_add`) where existing crate behaviors expand or tighten.

**Establish** — Capture 20 short, narrow, single-guarantee behaviors (`B-*`, 16 in Slice 1 linked 1:1 to `O-0c7b6d6f`..`O-454ce1de`, and 4 in Slice 2 linked 1:1 to `O-0cbe7977`, `O-5821c6aa`, `O-73877149`, `O-5a919dd4`) with `--file-grain` and thorough regression test coverage.

### Technical requirements

| Label | Summary & Provenance | Strength & State | Applicability | Verification & Constraint Mapping |
| --- | --- | --- | --- | --- |
| `[CON-01]`..`[CON-06]`, `[SDEC-08-SCOPE]` | Carried security, durability, isolation, surface ownership, and MVP scope constraints from `docs/ro-core-cutover-handoff.md` (`5e38dc0`) and `ro-planning/contracts/ro-core-hardening-contracts.md` (`5580228`), over Stream 1 `ro-core` baseline `dee6c62`. | Binding (confirmed) | Slices 1 & 2 | Workspace `cargo test --offline`, `parity_32_1_3`, `windows_fs`, `./gdd surfaces check --json`, live 3-OS CI. |
| Narrow Outcome & Behavior Authoring Rule | Rodney Willis directive (`2026-12-02`, conversation request): Markdown `Before you accept`, consequences on non-blocking findings, narrow present-tense outcomes, short narrow behaviors, uncovered-code/unlinked-behavior auditing. | Binding (confirmed) | Slices 1 & 2 | 20 confirmed 1-concern outcomes in `.gdd/outcomes/`, 20 short behaviors, `ro goal acceptance-report` tests, `ro-surfaces` template tests. |
| Bootstrap Isolation | Never modify `.gdd-controller/` or root GDD `32.1.3` managed surfaces; `.github/workflows/ci.yml` continues passing all 3 OSes (`ubuntu-latest`, `macos-latest`, `windows-latest`). | Binding (confirmed) | Slices 1 & 2 | `./gdd surfaces check --json` (`drift: []`) and GitHub Actions CI run. |

### Review record

- **Round 1 (`gemini` / `gemini-4-neon-high`, `2026-12-02T20:22:51Z`, commit `4463ae3`):** Raised 7 `readiness` (`PR-001`–`PR-007`) and 3 `advisory` (`PR-008`–`PR-010`) findings (`ready: false`).
  - *Repairs applied:* Rewrote all Acceptance Criteria in externally observable form (`PR-001`); aligned `unlinked_behaviors` to live `BehaviorRecord.outcome_id` vs confirmed `.ro/outcomes/` status (`PR-002`); enumerated live `RoEngine` mutators, non-reentrant `certify_record_verified` unlocked helper, pre-lock `verify_human_action`, and `.goals-create.lock -> .goal.lock` ordering (`PR-003`); specified `CommandOutput` `ok`/`process_exit_code` stdout + exit `1` behavior for failed `test run` and `certify run` (`PR-004`); disambiguated omitted vs explicit `--harness`, CLI top-level `before_you_accept` placement (`ro_status` MCP unchanged), `goal acceptance-report` status/unknown-goal/`--output` behavior, and `--consequence` CLI vs MCP error codes (`PR-005`); updated Slice 2 Work paths (`args.rs`, `staging.rs`, removed `migrate.rs`) (`PR-006`); reconciled `> Preserves:` 15-for-15 with `Keep` and `Amend` (`PR-007`); added compiled `ro mcp` & `--certification-config` CLI E2E checks (`PR-008`); fixed `5580228` vs `dee6c62` citations (`PR-009`); and defined LF-normalized Markdown `digest` + `.ro/`/`.gdd/` exclusion predicate (`PR-010`).
- **Round 2 (`claude` / `claude-opus-5-5`, `2026-12-02T20:28:23Z`, commit `a351342`):** Independently verified `PR-001`–`PR-010` as `resolved`; raised 2 `readiness` (`PR-011`–`PR-012`) and 3 `advisory` (`PR-013`–`PR-015`) findings (`ready: false`).
  - *Repairs applied:* Specified omitted-`--harness` rung lookup + `AgentHarness::parse` validation before `ReadOnlyGate` and uniform gate verification (`PR-011`); specified pre-lock + post-lock precondition checks on human-gated mutators with receipt preservation + `"human_action.stale_state_refused"` event + `invalid_state_transition` (`PR-012`); named internal `CommandOutput.process_exit_code` separately from serialized child `exit_code` (`PR-013`); mandated pure state-only deterministic Markdown + stable ID sorting across every table (`PR-014`); and excluded `.ro/`, `.gdd/`, and existing directories from `--output` (`PR-015`).
- **Round 3 (`gemini` / `gemini-4-neon-high`, `2026-12-02T20:34:18Z`, commit `ca2619a`):** `status: "complete"`, `ready: true`, all 7 checks checked, ALL 15 prior findings (`PR-001`–`PR-015`) verified `resolved`, `0` new findings, `0` diagnostics. Plan ready for human-authorized approval and 2-slice batch emission.
