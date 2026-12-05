# How to test: Batch 2B Slice 2: Write Guards, Effort Estimates, Behavior Retire & Views (GOAL-2026-12-batch-2b-slice-2-write-guards-effort)

Observed at: 2026-12-05T16:23:06Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core-b2b-s2` (branch `goal/goal-2026-12-batch-2b-slice-2-write-guards-effort`)
Source commit: `cf3cb8fb807b9af9751b50984e320ecd7f7c6f7c` (code verified at certified commit `f074c4c755ca66b819303bcccc10c677749631e4`; subsequent commits changed `.gdd/` records only)
Origin: `.gdd/plans/2026-12-ro-pre-cutover-parity-and-readiness.md` (plan digest `sha256:c2f9cc7ae077ab25de3bfb6c24c0bdbe03307aec1b18e300197277e35dda27bf`); canonical idea `IDEA-2026-12-ro-pre-cutover-parity-and-readiness` (revision `1`)
Goal status: `satisfied` (awaiting human acceptance after full batch integration)

## Purpose and prerequisites
QA verifies Slice 2 of Batch 2B delivering `O-c69e92fb`: write-time referential & closed-goal guards, `effort_to_fix` (`Effort to fix`) schema/prompt/CLI/MCP/acceptance rendering, dual-route single-use (`CON-01` or rationale-bound `--decision --proposal`) `behavior retire` / `work waive` / `finding waive`, standalone `ro bug report|resolve`, cumulative `work done`, atomic `area rename|merge`, outcome lifecycle (`amend|reject|retire`), singular `--history` list filters, and `ro bugs --stranded`, while preserving `CON-0001`–`CON-0011`.

- **Environment envelope:** Node.js `>= 22.13`, macOS (`/bin/bash >= 3.2`) or Linux (`bash >= 4`; WSL only on Windows), clean `PATH`/`TMPDIR`, offline Cargo builds/tests (`--offline`), UTF-8 tool output, canonical `.ro`/`.gdd` JSON files `< 10 MB`.
- **Workspace & build isolation:** Pass `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target` when running via `./gdd test run` so build artifacts do not dirty workspace inputs.
- **Fixtures:** Self-contained temp repos / `.ro/` stores in `crates/ro-core/tests/batch_2b_slice_2_properties.rs`, `crates/ro-mcp/tests/ro_mcp_con02.rs`, `crates/ro-integration-tests/tests/adversarial_runner.rs` (+ `adversarial_stub.rs`), and `crates/ro-cli/tests/ro_cli_e2e.rs`.
- **Evidence access:** Canonical records live in `.gdd/goals/GOAL-2026-12-batch-2b-slice-2-write-guards-effort/` and `.gdd/test-runs/RUN-20261205T161411Z-516916fa.json`. Integration branch availability follows landing onto `release/rel-2026-12-ro-pre-cutover-batch-2b`.

## 1. Write guards & `effort_to_fix` schema, CLI, MCP, adversarial & acceptance UX (SC-0001)
Original criterion: `ro outcome add`, `ro goal create`, `ro goal start` (both `goal create` and `goal start` accepting repeatable `--preserves <B-ID>` validated against active non-retired behaviors, setting `migrated_from_gdd: false`), `ro evidence record`, `ro finding add`, and `ro behavior add` validate referenced areas, confirmed outcomes, closed-goal guards (refusing `Satisfied`/`Accepted`/`Cancelled` goals with `invalid_state_transition`), workspace-relative globs, and non-empty rationales fail-closed before mutating canonical state (`not_found`, `invalid_state_transition`, `path_outside_workspace`, `invalid_argument`); adversarial review/certification brief generation includes `effort_to_fix` instructions and JSON schema example (`"effort_to_fix": {"effort": "small", "scope_note": "1-2 files + unit test (~15 min)"}`), strict adversarial report parsing validates `effort_to_fix` on all reported findings per `Q-0001` and `Q-0002` (`trivial|small|medium|large` enum plus optional trimmed scope note; refusing missing/invalid values on new reports with `invalid_finding_effort` diagnostic and error code), `ro finding add|list|show` accepts optional legacy omissions while supporting `--effort` and `--scope-note` (`--effort-note` alias), MCP read-only `ro_goal_get` (`detail.findings`) exposes finding `effort_to_fix` estimates cleanly while preserving the static 15-tool `AllowlistedTool` allowlist and unchanged `ro_status` shape, unknown extra properties on MCP `ro_finding_add` return MCP `invalid_params` (`-32602`) while adding optional `effort` and `scope_note` validation rejects invalid effort values or empty scope notes with `invalid_finding_effort`, and `ro goal acceptance-report` renders `Effort to fix` alongside each finding's description and consequence without disturbing digests when omitted on legacy records.
Purpose: Verify fail-closed referential/closed-goal guards before state mutation and complete `effort_to_fix` enforcement across briefs, parser, CLI (`finding add|list|show`), MCP (`ro_finding_add` `-32602` vs `invalid_finding_effort`, `ro_goal_get`, unchanged 15-tool allowlist & `ro_status`), and acceptance reports.
Prerequisites and fixtures: Rust toolchain (`cargo test --offline`) in repo checkout.
Evidence status: Already performed with current admissible evidence (`EVD-0030`, `EVD-0001`, `EVD-0046` certification PASS).
Steps:
1. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-core --test batch_2b_slice_2_properties -- write_guards effort_to_fix adversarial_reports_require`.
2. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-mcp --test ro_mcp_con02` and `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-integration-tests --test adversarial_runner`.
Expected result: Property tests pass, `ro_mcp_con02` passes `10/10`, `adversarial_runner` passes `10/10`; invalid effort rejects with `invalid_finding_effort` and unknown MCP properties reject with `-32602`.
Evidence references: `EVD-0030`, `EVD-0001`, `RUN-20261205T161411Z-516916fa` (`T-f1c42dca`, `T-bf361078`), `RUN-20261205T135116Z-4bc177da` (`T-b13d67b5`, `T-4d461794`), `EVD-0046`.
Limits: Registry groups record exit codes only (`7/7 PASS`); per-test assertions verified in standalone `cargo test` runs.

## 2. Dual-route `behavior retire`, unified bug/defect bookkeeping (`BUG-NNNN`), & conflict/preserve guards (SC-0002)
Original criterion: `ro behavior retire --id <B-ID> [--why <TEXT>] [--approver ... --proof ... | --goal <G> --decision <DEC-ID> --proposal <PROP-NNNN>]` accepts either live `CON-01` human proof (requiring non-empty `--why`) OR a resolved non-reserved outcome-preserving decision (where `<DEC-ID>` under required `--goal <G>` is `Resolved` via `<PROP-NNNN>`, `<PROP-NNNN>`'s `PASS-NNNN` receipt was consumed by that decision resolution and is non-stale, `<PROP-NNNN>`'s `escalation` binds `{action: behavior_retire, subject: <B-ID>}` with matching trimmed NFC `escalation.payload.rationale` when `--why` is supplied or applying `payload.rationale` when `--why` is omitted, refusing rationale mismatch with `human_approval_required`, and `<PROP-NNNN>.authorization_consumed == false`, atomically marking `authorization_consumed = true` and refusing reuse with `approval_stale` and mismatch/unresolved state with `human_approval_required`), clears any active conflicts involving `<B-ID>` cleanly, refuses (`invalid_state_transition`) whenever any in-flight goal (`Active`/`Paused`/`Blocked`/`AwaitingHuman`) lists `<B-ID>` in its recorded preserved-behaviors set (populated from `goal create|start --preserves`, Slice 3 `plan emit`/`to-goal` from plan headers, and Slice 6 migration from linked legacy plan headers), and preserves historical references; standalone `ro bug report --title <TEXT> --description <TEXT> [--behavior <B-ID> | --goal <G>] [--severity blocking|advisory] [--repro <TEXT>] [--json]` creates durable `BUG-NNNN` in `.ro/bugs/` with status `open`, marks any linked active `--behavior <B-ID>` as `Defect`, outputs `{id, status: "open", title, behavior_id, goal_id}`, and refuses empty `--title`/`--description`, unknown `--behavior`/`--goal`, or unrecognized `--severity` (`invalid_argument`/`not_found`); and `ro bug resolve --id <BUG-NNNN> --resolution <TEXT> [--goal <G>] [--json]` transitions `open -> resolved` with non-empty `--resolution`, clears a linked behavior's `Defect` status back to `Active` when no other open bugs or defect carries remain on it, and refuses missing bugs (`not_found`), already-resolved bugs (`invalid_state_transition`), or empty `--resolution` (`invalid_argument`).
Purpose: Verify dual-route single-use `behavior retire`, NFC rationale binding, preserved-behavior guard across in-flight goals, conflict clearing, and unified `.ro/bugs/` + `.ro/behavior-defects/` state machine (`FIND-0006` fix).
Prerequisites and fixtures: Rust toolchain (`cargo test --offline`).
Evidence status: Already performed with current admissible evidence (`EVD-0031`, `EVD-0026`, `EVD-0046`).
Steps:
1. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-core --test batch_2b_slice_2_properties -- preserved_behaviors bound_route bug_report_and_resolve defect_bookkeeping`.
2. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-cli --test ro_cli_e2e batch_2b_slice_2_cli_end_to_end`.
Expected result: All tests pass, including `defect_bookkeeping_unifies_standalone_bugs_carries_migrated_defects_and_retirement` and `seeded_defect_bookkeeping_state_machine_property`.
Evidence references: `EVD-0031`, `EVD-0026`, `RUN-20261205T161411Z-516916fa`, `EVD-0046`.
Limits: Exit-only registry groups.

## 3. Cumulative `work done` and dual-route `work waive` / `finding waive` (SC-0003)
Original criterion: `ro work done --goal <G> --node <W-ID> [--changed|--changed-paths ...] [--claim|--why <TEXT>]` preserves existing `--changed`/`--claim` aliases alongside `--changed-paths`/`--why`, requires non-empty work summary or recorded workspace changes, merges changed file paths cumulatively across repeated calls without duplicate entries, and refuses completed/closed-goal or missing work items (`invalid_state_transition`, `not_found`); both `ro work waive --goal <G> --node <W-ID> [--why <TEXT>]` and `ro finding waive --goal <G> --id <FIND-ID> [--why <TEXT>]` enforce valid in-flight source state and accept either live `CON-01` human proof (`--approver` + `--proof` with non-empty `--why`) OR a resolved non-reserved outcome-preserving decision (`--decision` + `--proposal`) where `<DEC-ID>` under `--goal <G>` is `Resolved` via `<PROP-NNNN>`, `<PROP-NNNN>`'s `PASS-NNNN` receipt was consumed by that decision resolution and is non-stale, `<PROP-NNNN>`'s `escalation` binds `{action: work_waive|finding_waive, subject: <W-ID|FIND-ID>}` with matching trimmed NFC `escalation.payload.rationale` when `--why` is supplied or applying `payload.rationale` when `--why` is omitted (refusing rationale mismatch with `human_approval_required`), and `<PROP-NNNN>.authorization_consumed == false` (atomically marking `authorization_consumed = true`, refusing reuse with `approval_stale` and mismatch/unresolved state with `human_approval_required`).
Purpose: Verify `work done` cumulative path merging, prior claim preservation when `--claim`/`--why` is omitted (`FIND-0005` fix), `waive` in help text, and single-use rationale-bound `work waive` & `finding waive`.
Prerequisites and fixtures: Rust toolchain (`cargo test --offline`).
Evidence status: Already performed with current admissible evidence (`EVD-0032`, `EVD-0006`, `EVD-0046`).
Steps:
1. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-core --test batch_2b_slice_2_properties -- work_done work_and_finding_waivers`.
2. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-cli --test ro_cli_e2e batch_2b_slice_2_cli_end_to_end`.
Expected result: All tests pass, including cumulative `changed_paths` deduplication, `"second pass"` claim preservation, and waiver single-use `approval_stale` refusal.
Evidence references: `EVD-0032`, `EVD-0006`, `RUN-20261205T161411Z-516916fa`, `EVD-0046`.
Limits: Exit-only registry groups.

## 4. Area conservation, outcome lifecycle, singular `--history` list filters & `ro bugs --stranded` (SC-0004)
Original criterion: `ro area add|list|rename|merge` supports deterministic listing, atomic cross-entity area renaming (`--from <A1> --to <A2>`, failing on missing source or existing target), and area merging (`--from <A1> --into <A2>`, moving outcomes cleanly and refusing self-merge); `ro outcome amend|reject|retire` handles outcome lifecycle transitions (`ro outcome amend` and `ro outcome retire` require `CON-01` human proof on confirmed outcomes, and `ro outcome retire` refuses retirements with non-terminal dependent goals; `ro outcome reject --outcome <O-ID> --reason <TEXT> --approver <WHO> --proof <PROOF>` applies only to `Proposed` outcomes — refusing `Confirmed`, `Retired`, or `Rejected` outcomes with `invalid_state_transition` — requires live `CON-01` human proof and a non-empty `--reason`, transitions `<O-ID>` to `Rejected` status, and unlinks any behaviors referencing `<O-ID>`); the existing singular list subcommands (`ro goal list`, `ro idea list`, `ro plan list`, `ro outcome list`, `ro behavior list`, and `ro finding list --goal <G>`, with no top-level plural aliases added) accept `--history` so `ro goal list` omits `Accepted`/`Cancelled` by default, `ro idea list` omits `Discarded`/`Promoted` by default, `ro plan list` omits `Closed` by default, `ro outcome list` omits `Retired` and `Rejected` by default, and `ro behavior list` omits `Retired` by default (each including those terminal/archived statuses deterministically when `--history` is passed), and `ro finding list --goal <G>` preserves existing callers by returning all statuses (`Open`, `Resolved`, `Ignored`, `Waived`, `Carried`) by default while accepting `--history` idempotently; `ro bugs [--stranded]` lists defect behaviors and defect-rooted goals (`--stranded` filtering to open unlinked defects with no active remediation goal).
Purpose: Verify atomic `area rename|merge`, outcome transitions with secondary-outcome dependent checks (`FIND-0007`) and post-lock concurrency re-validation (`FIND-0008`), all 7 singular `--history` filters (`FIND-0004`), and accurate `ro bugs --stranded` filtering (`FIND-0003` + `FIND-0006`).
Prerequisites and fixtures: Rust toolchain (`cargo test --offline`).
Evidence status: Already performed with current admissible evidence (`EVD-0033`, `EVD-0004`, `EVD-0005`, `EVD-0027`, `EVD-0028`, `EVD-0046`).
Steps:
1. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-core --test batch_2b_slice_2_properties -- area_rename outcome_retire outcome_amend carried_finding_defect_behaviors`.
2. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-cli --test ro_cli_e2e batch_2b_slice_2_cli_end_to_end`.
Expected result: All tests pass, including post-lock race refusal on concurrent `outcome confirm` / `area rename` / `area merge` and all 7 singular `--history` list commands + plural top-level refusal.
Evidence references: `EVD-0033`, `EVD-0004`, `EVD-0005`, `EVD-0027`, `EVD-0028`, `RUN-20261205T161411Z-516916fa`, `EVD-0046`.
Limits: Exit-only registry groups.

## 5. Seeded property invariants across Slice 2 & preservation checks (SC-0005)
Original criterion: Across arbitrary seeded write-guard, `effort_to_fix` (CLI/MCP/adversarial), area rename/merge, behavior-retire, single-use waive binding, singular `--history`, and work-path sequences, zero orphan outcomes, dangling area links, reused waiver/retirement approvals, or negative/invalid effort entries ever persist.
Purpose: Verify deterministic seeded `StdRng` state-machine properties (`I1`–`I12` in `docs/invariants/batch-2b-slice-2.md`) and full workspace compatibility with `CON-0001`–`CON-0011`.
Prerequisites and fixtures: Rust toolchain (`cargo test --offline`).
Evidence status: Already performed with current admissible evidence (`EVD-0034`, `EVD-0035`–`EVD-0045`, `EVD-0008`, `EVD-0025`, `EVD-0046`).
Steps:
1. Run `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline -p ro-core --test batch_2b_slice_2_properties` (21/21 tests).
2. Run full workspace suite `CARGO_TARGET_DIR=/tmp/ro-core-b2b-target cargo test --offline --workspace --quiet`.
Expected result: `batch_2b_slice_2_properties` passes `21/21` in ~10s; full workspace suite passes `0` failures.
Evidence references: `EVD-0034`, `EVD-0035`–`EVD-0045`, `EVD-0008`, `EVD-0025`, `EVD-0028`, `RUN-20261205T161411Z-516916fa`, `EVD-0046`, [docs/invariants/batch-2b-slice-2.md](../../invariants/batch-2b-slice-2.md).
Limits: Seeded PRNG walks cover bounded deterministic schedules rather than exhaustive model checking; registry run uses exit-code completion.

## Result worksheet
| Check / criterion | Actual result | Date | Environment | Observations |
| --- | --- | --- | --- | --- |
| 1 / SC-0001 | Pending | | | |
| 2 / SC-0002 | Pending | | | |
| 3 / SC-0003 | Pending | | | |
| 4 / SC-0004 | Pending | | | |
| 5 / SC-0005 | Pending | | | |

## Prior QA observations
None recorded.

## Returning results
Return observations by check number and original criterion identifier (`SC-0001`–`SC-0005`).
QA results do not accept the goal, revise criteria or change canonical state;
findings and acceptance use the existing controller routes.
