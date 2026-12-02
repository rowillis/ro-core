Plan: Ro-core-hardening-and-acceptance-ux
===============================================================================

> Status: Specifying
> Idea: IDEA-2026-12-ro-core-hardening-and-acceptance-ux
> Created: 2026-12-02
> Preserves: B-33d7a639, B-76792827, B-f561e319, B-69609a91, B-f84248fd, B-21f4df25, B-51caa3af, B-0bf8e637, B-4dbe8dfe, B-06ae8a8c

## Concept

This stream resolves all 14 non-blocking findings (`FIND-0011`–`FIND-0013` from Slice 1, `FIND-0008`–`FIND-0009` from Slice 3, `FIND-0006` from Slice 4, `FIND-0014`–`FIND-0019` from Slice 5, and `FIND-0005`–`FIND-0006` from Slice 6) across `ro-store`, `ro-exec`, `ro-surfaces`, `ro-core`, `ro-cli`, and `ro-integration-tests`, and introduces human-centered acceptance reporting and narrow authoring safeguards in `ro-core`, `ro-cli`, `ro-mcp`, and `ro-surfaces`.

Every fix and capability is governed by its own **narrow, present-tense confirmed outcome** (`20` outcomes total) paired 1:1 with a **short, narrow behavior** and automated regression tests:

- **Slice 1 (All 14 Non-Blocking Findings Hardening):** Eliminates concurrent `detail.json` lost updates via per-goal OS locking and makes `.ro/config-pins.json` writes atomic (`FIND-0014`); fails closed on duplicate `goal create` IDs (`FIND-0015`); preserves `"verified"` criteria and canonical `goal.json` status when migrating GDD `32.1.3` or greater repositories (`FIND-0016`); supports `**/*.rs` and segment-aware globs in `path_matches_pattern` (`FIND-0017`); fails closed on unconfigured `--harness` and preserves area casing in human output (`FIND-0018`); exits non-zero (`"ok": false`) on failed `ro test run` / `ro certify run` while recording the run (`FIND-0019`); blocks reserved `HOME`/`PATH` as `api_key_env` (`FIND-0008`) and enforces total wall-clock deadlines in `probe_loopback_http` (`FIND-0009`); avoids `Duration::MAX` clock overflow (`FIND-0011`), tests `acquire_shared` across platforms (`FIND-0012`), and locks `.store.lock` inside public `RoIndex::rebuild_from_canonical` (`FIND-0013`); validates `generator_version` and `tpl.id` before writing any surface file (`Slice 4 FIND-0006`); keeps `ro mcp serve --json` stdout strictly valid JSON-RPC (`Slice 6 FIND-0005`); and always builds fresh `ro`/`ro-mcp`/`acp_stub_agent` binaries in `parity_32_1_3` (`Slice 6 FIND-0006`).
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
    [*] --> SatisfiedGoal
    SatisfiedGoal --> InspectingTraceability: ro goal acceptance-report
    InspectingTraceability --> FindingsEvaluated: Extract advisory findings & consequences
    FindingsEvaluated --> CoverageChecked: Diff work changed_paths vs active behaviors.applies_to
    CoverageChecked --> LinksChecked: Verify every active behavior supports >=1 confirmed outcome
    LinksChecked --> MarkdownReady: Format structured Markdown + SHA-256 digest
    MarkdownReady --> [*]: Operator reviews & runs CON-01 ro goal accept
```

### Journey coverage

- **Originating idea:** `IDEA-2026-12-ro-core-hardening-and-acceptance-ux` (initial revision).
- **Actors & triggers:** (1) Automated/human `ro` CLI callers, concurrent workers, and `ro migrate-from-gdd` users exercising hardened storage/execution/engine/MCP paths in Slice 1; (2) Human operator reviewing `ro goal acceptance-report` and `ro status --goal` before running `ro goal accept` in Slice 2; (3) Agents reading `ro-surfaces` templates to author narrow outcomes and behaviors.
- **Feedback, failure & recovery:** Duplicate goal IDs fail closed with `goal_already_exists`; missing `(role, harness)` fails closed with `invalid_argument`; reserved `HOME`/`PATH` in `api_key_env` fails closed with `env_var_not_allowlisted`; failed `ro test run`/`ro certify run` records telemetry and exits `1` with `"ok": false`; missing `--consequence` on non-blocking findings is surfaced explicitly in the Markdown report rather than crashing; uncovered code paths and unlinked behaviors render cleanly in dedicated sections so operators can remediate before accepting.
- **Confirmed outcomes:** All 20 narrow outcomes (`O-0c7b6d6f`, `O-b60cff19`, `O-29204322`, `O-8c81a2bc`, `O-9b4992a9`, `O-2a6e6f7d`, `O-8da72293`, `O-9325807b`, `O-923bb115`, `O-9d980a88`, `O-a3fe68d8`, `O-9d60abad`, `O-1e794015`, `O-2174e4f9`, `O-5232aef8`, `O-454ce1de`, `O-0cbe7977`, `O-5821c6aa`, `O-73877149`, `O-5a919dd4`) confirmed by Rodney Willis.
- **Explicit deferrals:** Modifying `.gdd-controller/` in this adopter repo (forbidden by `AGENTS.md`; Items 1–3 belong natively in `ro-core`); any post-Stream-1 release/usage/UI work.

## Specifications

### Data Contracts & Design Rules

1. **Per-Goal Lock & Atomic Pin Persistence (`FIND-0014`, `FIND-0015`, `FIND-0013`):**
   - `RoEngine` wraps every goal-creating and goal-mutating operation (`goal_create`, `work_*`, `criterion_*`, `evidence_record`, `finding_*`, `decision_*`, `test_*`, `certify_record`, `goal_close`, `goal_accept`, `goal_amend`) in a dedicated exclusive OS kernel lock (`.ro/.goals-create.lock` for creation; `.ro/goals/<goal_id>/.goal.lock` for detail mutations) separate from `.ro/.store.lock` so inner `RoStore` calls never double-lock the same file descriptor on POSIX.
   - `goal_create` checks for an existing `goal.json` or `detail.json` under the creation/goal lock and fails closed with `CoreError::GoalAlreadyExists { goal_id }` (`goal_already_exists`).
   - `ConfigPinStore::save_to_file` writes via a sibling temp file with `sync_all()` and atomic rename/replace.
   - `RoIndex::rebuild_from_canonical` acquires `.ro/.store.lock` exclusively via `OsLockHandle::acquire`, delegating unlocked inner repair to `RoIndex::rebuild_from_canonical_unlocked` for `RoStore::rebuild_index`.

2. **Migration Fidelity & Recursive Glob Matching (`FIND-0016`, `FIND-0017`):**
   - `stage_goals` in `crates/ro-core/src/migrate.rs` maps GDD `32.1.3`+ `success_criterion` status `"verified"` (alongside `"satisfied" | "done" | "passed"`) to `satisfied: true`, and applies `goal_json_status` after iterating `nodes` even when `graph.json` lacks a `"goal"` node.
   - `path_matches_pattern` in `crates/ro-core/src/traceability.rs` evaluates segment-aware patterns supporting `**` (zero or more segments, e.g. `**/*.rs`, `crates/**/*.rs`), single-segment `*`, exact matches, `dir/`, `dir/**`, and `*.ext`.

3. **Execution, Lock, Surface & CLI/Test Hardening (`FIND-0008`, `FIND-0009`, `FIND-0011`, `FIND-0012`, `Slice 4 FIND-0006`, `FIND-0018`, `FIND-0019`, `Slice 6 FIND-0005`, `Slice 6 FIND-0006`):**
   - `OsLockHandle::acquire` uses `Instant::now().checked_add(options.timeout)` so `Duration::MAX` never overflows/panics, and `acquire_shared` concurrency is verified in both `ro-store` contracts and `windows_fs`.
   - `EnvAllowlist::resolve_from_map` rejects `HOME`, `PATH`, `USERPROFILE`, and `PATHEXT` (case-insensitive) when configured as `api_key_env` (`EnvVarNotAllowlisted`).
   - `probe_loopback_http` tracks a single wall-clock deadline across all reads so slow-drip servers cannot exceed `config.timeout`.
   - `SurfaceManager::sync_selected` preflights non-empty `generator_version` and per-template `id` (`SurfaceManifestInvalid`) before writing any file.
   - `execute_acp_run` (`acp.rs`) fails closed (`invalid_argument`) when no `(role, harness)` rung matches; `area add` keeps exact ID/name casing in human output; `ro test run` and `ro certify run` persist failure telemetry and exit `1` with `"ok": false` on non-pass results; `ro mcp serve` sets silent CLI output so `--json` prints zero trailing lines after EOF; and `parity_32_1_3::compiled_bins` always builds fresh `ro`, `ro-mcp`, and `acp_stub_agent` binaries via `cargo build --offline --locked`.

4. **Human-Readable Acceptance Report, Finding Consequences & Narrow Guidance (Items 1–3):**
   - `FindingRecord` (`crates/ro-core/src/types.rs`) adds optional `#[serde(default)] pub consequence: Option<String>`, populated via `ro finding add --consequence <text>` and `ro_finding_add` MCP staging, preserving backward compatibility with existing `.ro/` files.
   - `crates/ro-core/src/acceptance.rs` builds `BeforeYouAcceptReport` (`RoEngine::before_you_accept`) containing:
     - Structured Markdown (`markdown`) formatted with clear headings and Markdown tables (`Summary`, `Outcomes`, `Success Criteria`, `Test & Certification Verification`, `Non-Blocking Findings & Unresolved Consequences`, `Uncovered Changed Code Paths`, `Unlinked Active Behaviors`, `Decisions`), deterministic `digest` (`sha256:...`), plus structured arrays `uncovered_code_paths` and `unlinked_behaviors`.
     - `uncovered_code_paths`: deduplicated work `changed_paths` (non-`.ro/` / source paths) matching no active behavior's `applies_to` pattern.
     - `unlinked_behaviors`: active behaviors whose `supports` is empty or fails to resolve to at least one `confirmed` outcome.
   - `ro goal acceptance-report --goal <ID> [--output <PATH>] [--json]` prints/writes the Markdown report or structured JSON; `ro status --goal <ID> --json` embeds `before_you_accept`.
   - `crates/ro-surfaces/templates/` skill/command/copilot templates explicitly require narrow present-tense outcomes, short single-guarantee behaviors with thorough coverage, `--consequence` on non-blocking findings, and reviewing `ro goal acceptance-report` before `ro goal accept`.

### Acceptance criteria

**Slice 1: Resolve All 14 Stream 1 Non-Blocking Findings with Narrow Outcomes and Behaviors**

Outcome: All 14 non-blocking findings from Stream 1 Slices 1–6 (`FIND-0011`–`0013`, `FIND-0008`–`0009`, Slice 4 `FIND-0006`, `FIND-0014`–`0019`, Slice 6 `FIND-0005`–`0006`) are fixed, covered by 16 narrow confirmed outcomes and behaviors, and verified across Rust workspace and cross-platform tests.

Constraint: [CON-01]
Constraint: [CON-02]
Constraint: [CON-03]
Constraint: [CON-04]
Constraint: [CON-05]
Constraint: [CON-06]
Constraint: [SDEC-08-SCOPE]

1. `cargo test --offline -p ro-store` and `ro_core_engine` verify concurrent `work_add` mutations on the same goal never lose updates, `RoIndex::rebuild_from_canonical` acquires `.store.lock`, `OsLockHandle::acquire` handles `Duration::MAX` without panicking, and `OsLockHandle::acquire_shared` supports shared concurrency and excludes exclusive writers.
2. `ro_core_engine` and `ro_cli_e2e` verify `ro goal create` with an existing `--id` fails closed with `goal_already_exists` leaving existing goal state intact, `ConfigPinStore::save_to_file` atomically writes `.ro/config-pins.json`, `ro migrate-from-gdd` imports `"verified"` criteria as `satisfied: true` and honors `goal.json` status without a `graph.json` `"goal"` node, and `**/*.rs` globs match target files across `ro behavior list` and `ro audit`.
3. `cargo test --offline -p ro-exec` and `cargo test --offline -p ro-surfaces` verify reserved `HOME`/`PATH` values in `api_key_env` fail with `env_var_not_allowlisted`, slow-drip loopback servers fail within total wall-clock `config.timeout`, and `SurfaceManager::with_templates` with empty `generator_version` or `tpl.id` refuses with `SurfaceManifestInvalid` without creating files on disk.
4. `ro_cli_e2e` and `parity_32_1_3` verify `ro run --harness` refuses unconfigured `(role, harness)` pairs without fallback, `ro area add` preserves ID/name casing on stdout, failed `ro test run` and `ro certify run` record the failure and exit non-zero with `"ok": false`, `ro mcp serve --json` prints zero trailing lines after EOF, and `parity_32_1_3` always builds fresh workspace binaries.

**Slice 2: Human-Readable Markdown Acceptance Reports, Finding Consequences, and Narrow Authoring Guidance**

Outcome: `ro-core`, `ro-cli`, `ro-mcp`, and `ro-surfaces` deliver structured Markdown **Before you accept** reports with non-blocking finding consequences, uncovered-code and unlinked-behavior auditing, and narrow authoring guidance backed by 4 narrow outcomes and behaviors.

Constraint: [CON-01]
Constraint: [CON-02]
Constraint: [CON-06]
Constraint: [SDEC-08-SCOPE]

1. `ro finding add --consequence <text>` (and optional `consequence` on `ro_finding_add` MCP staging) stores and reloads `FindingRecord.consequence`, while legacy `.ro/` files omitting `consequence` remain valid.
2. `ro goal acceptance-report --goal <ID>` prints scannable Markdown with headings and tables (`Outcomes`, `Criteria`, `Tests & Certification`, `Non-Blocking Findings & Unresolved Consequences`, `Uncovered Changed Code Paths`, `Unlinked Behaviors`, `Decisions`), embeds in `ro status --goal <ID> --json`, writes cleanly via `--output` within the workspace jail, and highlights any non-blocking finding missing a consequence.
3. `BeforeYouAcceptReport` reports every changed code path matching no active behavior's `applies_to` glob (including recursive globs) under `uncovered_code_paths` and every active behavior lacking a confirmed outcome link under `unlinked_behaviors`, returning empty lists when coverage and links are complete.
4. Managed `crates/ro-surfaces/templates/` files document narrow present-tense outcomes, short single-guarantee behaviors with thorough code coverage, `--consequence` on advisory findings, and `ro goal acceptance-report` review; `cargo test --offline --workspace` and `./gdd surfaces check --json` pass cleanly.

### Input forms

- **Existing goal identifier on `ro goal create --id`** — caller-supplied string — accepts: canonical goal ID not already present in `.ro/goals/` — because: silently overwriting an existing goal destroys active work items and counters — otherwise: `goal_already_exists`
- **GDD `32.1.3`+ migration snapshot** — `.gdd/` directory read by `migrate_from_gdd` — accepts: valid JSON/JSONL goal and `graph.json` records including `"verified"` criterion status and canonical `goal.json` status with or without a `"goal"` node — because: already-verified criteria and goal states must survive cutover intact — otherwise: `migration_source_invalid`
- **Behavior `applies_to` glob pattern** — string pattern matched by `path_matches_pattern` — accepts: forward-slash normalized paths, exact paths, `dir/`, `dir/**`, `*.ext`, and recursive `**/*.ext` / `prefix/**/*.ext` globs without `..` traversal — because: recursive behavior globs must enforce traceability consistently across nested crates — otherwise: `false` (no match) or `path_outside_workspace` for unsafe paths
- **`--harness` on `ro run`** — CLI option paired with `--role` — accepts: closed `AgentHarness` variant explicitly configured for `--role` in pinned `.ro/models.json` — because: silent fallback dispatches an unintended model/provider — otherwise: `invalid_argument`
- **`api_key_env` in `EnvAllowlist`** — pinned config field in `.ro/models.json` or library call — accepts: non-empty env var name excluding reserved `HOME`, `PATH`, `USERPROFILE`, `PATHEXT` (case-insensitive) — because: forwarding host `HOME`/`PATH` breaks child environment isolation — otherwise: `env_var_not_allowlisted`
- **`generator_version` and template `id` in `SurfaceManager::with_templates`** — library inputs — accepts: non-empty trimmed strings — because: invalid metadata must reject before writing any surface file to disk — otherwise: `surface_manifest_invalid`
- **`--json` on `ro mcp serve`** — CLI boolean flag — accepts: ignored for trailing CLI summary output while MCP JSON-RPC frames stream on stdout — because: trailing non-JSON-RPC JSON corrupts stdio MCP transport — otherwise: invalid CLI flags fail with `invalid_argument`
- **`--consequence` on `ro finding add` and `ro_finding_add`** — optional UTF-8 string — accepts: arbitrary non-control text (or omitted/`None`, which triggers an explicit missing-consequence notice in `BeforeYouAcceptReport`) — because: human approvers need plain consequences for unresolved advisory findings — otherwise: `invalid_argument` on control/empty explicit values
- **`--output` path on `ro goal acceptance-report`** — optional filesystem path — accepts: non-empty workspace-confined file path (resolved safely without symlink escapes) — because: report export must never write outside the repository workspace — otherwise: `path_outside_workspace` or `invalid_argument`

**Departs from the obvious**

- `ro test run` and `ro certify run` exit with code `1` and JSON `"ok": false` whenever the executed suite or certifier fails, even though the command succeeded in recording the failure run record into `.ro/`.
- `ro mcp serve --json` prints zero trailing CLI JSON summary on EOF rather than emitting `{"command":"mcp","ok":true,"served":true}`.
- Legacy `.ro/goals/*/detail.json` findings without a `consequence` field deserialize cleanly (`consequence: None`) instead of failing schema validation, while `BeforeYouAcceptReport` flags `consequence_missing: true`.

### Work

- **Acquire per-goal OS locks across RoEngine mutators and fix atomic ConfigPinStore writes** — implement — `crates/ro-store/src/lock.rs, crates/ro-store/src/index.rs, crates/ro-store/src/store.rs, crates/ro-exec/src/config_pin.rs, crates/ro-core/src/engine.rs, crates/ro-core/src/error.rs` — slice 1
- **Fix duplicate goal refusal, 32.1.3+ verified criteria migration, recursive glob matching, strict harness selection, area casing, failed run exit codes, env/endpoint/surface preflights, silent MCP EOF, and parity binary freshness** — implement — `crates/ro-exec/src/env.rs, crates/ro-exec/src/endpoint.rs, crates/ro-surfaces/src/manager.rs, crates/ro-core/src/migrate.rs, crates/ro-core/src/traceability.rs, crates/ro-cli/src/acp.rs, crates/ro-cli/src/commands.rs, crates/ro-cli/src/lib.rs, crates/ro-integration-tests/tests/parity_32_1_3.rs` — slice 1
- **Verify all 14 hardening fixes across ro-store, ro-exec, ro-surfaces, ro-core, ro-cli, windows_fs, and parity_32_1_3** — verify — `crates/ro-store/tests/ro_store_contracts.rs, crates/ro-exec/tests/**, crates/ro-surfaces/tests/surface_manager.rs, crates/ro-core/tests/ro_core_engine.rs, crates/ro-cli/tests/ro_cli_e2e.rs, crates/ro-integration-tests/tests/**` — slice 1
- **Add FindingRecord consequence field and Markdown BeforeYouAcceptReport with uncovered code and unlinked behavior checks in ro-core, ro-cli, and ro-mcp** — implement — `crates/ro-core/src/types.rs, crates/ro-core/src/acceptance.rs, crates/ro-core/src/lib.rs, crates/ro-core/src/engine.rs, crates/ro-core/src/migrate.rs, crates/ro-cli/src/commands.rs, crates/ro-mcp/src/registry.rs, crates/ro-mcp/src/server.rs` — slice 2
- **Update managed ro-surfaces agent templates with narrow outcome, short behavior, consequence, and acceptance-report guidance** — implement — `crates/ro-surfaces/templates/**, crates/ro-surfaces/tests/surface_manager.rs` — slice 2
- **Verify Markdown acceptance reports, finding consequences, uncovered code and unlinked behavior detection, and surface guidance** — verify — `crates/ro-core/tests/ro_core_engine.rs, crates/ro-cli/tests/ro_cli_e2e.rs, crates/ro-mcp/tests/ro_mcp_con02.rs, crates/ro-surfaces/tests/surface_manager.rs, crates/ro-integration-tests/tests/parity_32_1_3.rs` — slice 2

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

**Keep** — `B-33d7a639`, `B-76792827`, `B-f561e319`, `B-69609a91`, `B-f84248fd`, `B-96fac8f1`, `B-8f569804`, `B-974d9aa0`, `B-dd4146d7`, `B-b89ea4ef`, `B-06ae8a8c`, `B-25f0e11d`, `B-50a547a2`, `B-557b9ed2`, `B-acf1cf27` remain true across all changes (`--preserves` bound on `plan specify`).

**Replace** — _None._ No existing behavior is made false or retired.

**Amend** — Update `B-21f4df25` (`RoEngine` concurrency lock, duplicate `goal_create` refusal, `consequence`, `BeforeYouAcceptReport`), `B-51caa3af` (`32.1.3`+ `"verified"` criteria & `goal.json` fallback status), `B-0bf8e637` (strict `--harness`, area casing, non-zero exit on failed `test`/`certify`, silent `mcp serve --json`, `goal acceptance-report`, `--consequence`), and `B-4dbe8dfe` (optional `consequence` on `ro_finding_add`) where existing crate behaviors expand or tighten.

**Establish** — Capture 20 short, narrow, single-guarantee behaviors (`B-*`, 16 in Slice 1 linked 1:1 to `O-0c7b6d6f`..`O-454ce1de`, and 4 in Slice 2 linked 1:1 to `O-0cbe7977`, `O-5821c6aa`, `O-73877149`, `O-5a919dd4`) with `--file-grain` and thorough regression test coverage.

### Technical requirements

| Label | Summary & Provenance | Strength & State | Applicability | Verification & Constraint Mapping |
| --- | --- | --- | --- | --- |
| `[CON-01]`..`[CON-06]`, `[SDEC-08-SCOPE]` | Carried security, durability, isolation, surface ownership, and MVP scope constraints from Stream 1 (`ro-core-hardening-contracts.md`, commit `dee6c62`). | Binding (confirmed) | Slices 1 & 2 | Workspace `cargo test --offline`, `parity_32_1_3`, `windows_fs`, `./gdd surfaces check --json`, live 3-OS CI. |
| Narrow Outcome & Behavior Authoring Rule | Rodney Willis directive (`2026-12-02`, conversation request): Markdown `Before you accept`, consequences on non-blocking findings, narrow present-tense outcomes, short narrow behaviors, uncovered-code/unlinked-behavior auditing. | Binding (confirmed) | Slices 1 & 2 | 20 confirmed 1-concern outcomes in `.gdd/outcomes/`, 20 short behaviors, `ro goal acceptance-report` tests, `ro-surfaces` template tests. |
| Bootstrap Isolation | Never modify `.gdd-controller/` or root GDD `32.1.3` managed surfaces; `.github/workflows/ci.yml` continues passing all 3 OSes (`ubuntu-latest`, `macos-latest`, `windows-latest`). | Binding (confirmed) | Slices 1 & 2 | `./gdd surfaces check --json` (`drift: []`) and GitHub Actions CI run. |
