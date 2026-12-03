Plan: Ro-native-adversarial-runner
===============================================================================

> Status: Converted
> Idea: IDEA-2026-12-ro-native-adversarial-runner
> Created: 2026-12-03
> Preserves: B-8f569804, B-f561e319, B-5347bd4e, B-c9e94d51, B-b36e6199, B-e329adf1, B-1c3cce70, B-0bf8e637
> Approved-by: Rodney Willis
> Approved: 2026-12-03T00:47:06.350Z v1 sha256:3c9271a6dbccca9147364710acfdb5d372417f18c7003fe84b69be9c5e66b4a4
> Goals: GOAL-2026-12-ro-native-adversarial-runner
> Goal: GOAL-2026-12-ro-native-adversarial-runner

## Concept

Native zero-shell adversarial advisor review (ro review brief|run) and multi-rung rotated certification (ro certify brief|run) inside ro-exec, ro-core, and ro-cli.

## Workflows

```mermaid
flowchart LR
    B["ro review brief / ro certify brief"] --> L["Load pinned .ro/models.json + rotate ladder"]
    L --> S1["Capture pre-run WorkspaceSnapshot"]
    S1 --> R["Invoke read-only rung (Exec or ACP v1)"]
    R --> S2["Verify post-run WorkspaceSnapshot unchanged"]
    S2 --> V["Parse & validate RO_REPORT_BEGIN..END (ro-adversarial/1)"]
    V -- "Unreachable + no frame" --> L
    V -- "Valid report" --> P["Compute effective verdict & persist findings/notes"]
    P --> A["Surface certification notes in BeforeYouAcceptReport"]
```

1. **Brief Assembly:** `ro review brief` / `ro certify brief` deterministically build a controller-owned brief starting with `"Advisor review brief: <GOAL>"` or `"Certification brief: <GOAL>"`, binding `request_id`, `brief_sha256`, required `SC-*`/`CON-*` IDs, governing behaviors, traceability gaps, tests, and prior findings.
2. **Rotated Read-Only Dispatch:** `ro review run` and `ro certify run` verify pinned `.ro/models.json` (and `.ro/certification.json`), select the round-rotated starting rung (preserving explicit `--harness` non-fallback), capture `WorkspaceSnapshot`, run `Exec` (stdin/file/env) or `ACP v1` (`ReadOnlyGate`), verify zero workspace mutation, and allow fall-through ONLY when a rung fails/exits non-zero without printing `RO_REPORT_BEGIN`.
3. **Validation & Persistence:** `parse_and_validate_adversarial_report` enforces `ro-adversarial/1` single-frame JSON schema, overrides dishonest `proposed_verdict: "pass"` when any check is `not_met` or any blocking finding exists, and persists blocking + advisory findings with consequences and certification notes surfaced in `BeforeYouAcceptReport`.

## Specifications

- **crates/ro-exec**: `CommandSpec::with_stdin` + scoped pipe writing in `ZeroShellRunner::run`; `WorkspaceSnapshot` (`capture`, `diff`, `verify_unchanged`) supporting git repos (zero-shell git + untracked/config/hook hashing) and non-git workspaces (symlink-safe recursive digest map).
- **crates/ro-core::adversarial**: `AdversarialRole` (`advisor`, `certifier`), `ADVERSARIAL_PROTOCOL_V1 = "ro-adversarial/1"`, `assemble_adversarial_brief`, `parse_and_validate_adversarial_report`, `RoEngine::assemble_adversarial_brief`, `RoEngine::record_adversarial_result`, and backwards-compatible `#[serde(default)]` additions to `CertificationRecord` and `GoalDetail`, plus `### Certification Notes` in `BeforeYouAcceptReport`.
- **crates/ro-cli & crates/ro-integration-tests**: `BriefTransport`, `CertifyMode`, `ModelsConfigFile.rotate`, `select_rotated_rungs`, `run_acp_v1_stdio` `agent_message_chunk` text extraction, `ro review brief|run`, `ro certify brief|run [--mode command|ladder]`, and cross-platform `adversarial_stub` E2E verification.

### Input forms

- **Framing & `ro-adversarial/1` report JSON** — stdout or ACP assistant text parsed by `parse_and_validate_adversarial_report` — accepts: single `RO_REPORT_BEGIN`..`RO_REPORT_END` JSON object with `protocol == "ro-adversarial/1"`, matching `request_id`/`goal_id`/`role`, `complete == true`, full coverage, non-empty trimmed findings/consequences, and consistent `proposed_verdict` — because: prevents truncated, duplicate, replayed, schema-drifted, or verdict-shopped reports from certifying a goal — otherwise: `NoAttemptedFrame` or `Invalid` with sorted `ReportDiagnostic` entries
- **Config & enum parsers (`AdversarialRole`, `BriefTransport`, `CertifyMode`, `ModelsConfigFile.rotate`)** — CLI/library strings and pinned JSON configs — accepts: declared closed enum variants, compatible `(protocol, transport)` combinations, and in-bounds `rotate` indices — because: unrecognized or mismatched settings must fail closed rather than silently falling back — otherwise: `invalid_argument`
- **Read-only workspace tree** — pre/post `WorkspaceSnapshot` diff around each read-only rung — accepts: identical working tree, index, refs, `.git/config`, `.git/hooks`, files, and symlink targets before and after rung execution — because: any workspace mutation by a read-only advisor or certifier compromises independent verification — otherwise: `readonly_harness_violation`

**Departs from the obvious**
- Honest effective verdict: `proposed_verdict: "pass"` is never trusted when any `CoverageItem` is `not_met` or any `AdversarialFinding` has `severity: "blocking"`; effective verdict becomes `Fail` while still persisting the findings.

### Work

- **Implement ro-exec stdin and WorkspaceSnapshot tamper guard** — implement — `crates/ro-exec/src/**`, `crates/ro-exec/tests/**` — GOAL-2026-12-ro-native-adversarial-runner/WORK-0001
- **Implement ro-core adversarial protocol, engine ingestion, and acceptance notes** — implement — `crates/ro-core/src/**`, `crates/ro-core/tests/**` — GOAL-2026-12-ro-native-adversarial-runner/WORK-0002
- **Implement ro-cli rotated ladder dispatch, review/certify subcommands, and E2E tests** — implement — `crates/ro-cli/src/**`, `crates/ro-integration-tests/**` — GOAL-2026-12-ro-native-adversarial-runner/WORK-0003

### Outcome delta

**Deliver**
- O-171539fd: `ro assembles deterministic controller-owned adversarial briefs with bound request identifiers for independent advisor reviews and goal certifications.`
- O-2c6a2a6e: `ro validates framed ro-adversarial/1 reports strictly, computes effective verdicts from coverage and blocking findings, and records blocking and advisory findings with consequences into canonical goal state.`
- O-79c951b8: `ro dispatches advisor and certifier runs across rotated pinned model ladders with unreachable-only fall-through and fails closed if any read-only rung mutates the workspace.`
- O-f223c597: `ro review run and ro certify run execute native multi-rung adversarial verification and surface certification notes in Before you accept reports.`

**Change** — _None._

**Propose** — _None: O-171539fd, O-2c6a2a6e, O-79c951b8, and O-f223c597 are already confirmed._

### Behavior delta

**Keep**
- `B-8f569804`, `B-f561e319`, `B-5347bd4e`, `B-c9e94d51`, `B-b36e6199`, `B-e329adf1`, `B-1c3cce70`, `B-0bf8e637`

**Replace** — _None._

**Amend** — _None._

**Establish** — Narrow behaviors for deterministic adversarial brief assembly, strict `ro-adversarial/1` validation & ingestion, zero-shell stdin & `WorkspaceSnapshot` tamper guard, rotated ladder execution with unreachable-only fall-through, and certification notes in `BeforeYouAcceptReport`, captured after implementation.
