# How to test: Ro-core-hardening-and-acceptance-ux: Human-Readable Markdown Acceptance Reports, Finding Consequences, and Narrow Authoring Guidance (GOAL-2026-12-ro-core-acceptance-ux)

Repository and producing checkout: `/Users/rodneywillis/development/ro-core` (branch `goal/goal-2026-12-ro-core-acceptance-ux`, landing onto `release/rel-2026-12-ro-core-hardening-and-acceptance-ux`)
Source commit: `02d55cc` (CI-verified across Linux/macOS/`windows-latest` at `2c40faa`; certified at `22d8967320181c23f8adbc321e354e185afac99d`)
Origin: `.gdd/plans/2026-12-ro-core-hardening-and-acceptance-ux.md`; `IDEA-2026-12-ro-core-hardening-and-acceptance-ux`
Goal status: `satisfied`

## Purpose and prerequisites
QA verifies all Slice 2 acceptance UX capabilities across `ro-core`, `ro-cli`, `ro-mcp`, and `ro-surfaces`, delivering the 4 confirmed narrow outcomes (`O-0cbe7977`, `O-5821c6aa`, `O-73877149`, `O-5a919dd4`) backed by 4 narrow single-guarantee behaviors (`B-e329adf1`, `B-1c3cce70`, `B-821ddea9`, `B-c4f986cd`) and 3 amended crate behaviors (`B-21f4df25`, `B-0bf8e637`, `B-4dbe8dfe`).

- **Operating envelope:** macOS, Linux, and Windows (`ubuntu-latest`, `macos-latest`, `windows-latest`), Rust stable toolchain (`--offline --locked`), isolated `tempfile::TempDir` harnesses with zero repo-root GDD surface modifications.
- **Prerequisites:** Compiled binaries via `cargo build --offline --locked --bin ro --bin ro-mcp --bin acp_stub_agent` and workspace suite `cargo test --offline --locked --workspace`.

## 1. Engine `BeforeYouAcceptReport`, `FindingRecord.consequence`, uncovered paths, and unlinked behaviors (`SC-0001`, `SC-0002`, `SC-0003`)
1. Run `cargo test --offline --locked -p ro-core --test ro_core_engine before_you_accept_report_consequences_uncovered_paths_and_unlinked_behaviors`.
   - Verifies legacy `FindingRecord` JSON deserialization without `consequence`, `finding_add_with_consequence` trimming and control-character/empty rejection (`invalid_argument`), `before_you_accept` across `Active`, `Satisfied`, and `Accepted` goals (plus `not_found`), identical LF Markdown SHA-256 `digest` determinism, `uncovered_code_paths` excluding `.ro/` and `.gdd/`, `unlinked_behaviors` reasons (`empty_outcome_id`, `missing_outcome`, `unconfirmed_outcome`), and case-insensitive `is_metadata_rel_path` checks (`.ro`, `.RO`, `.Gdd`).

## 2. CLI `ro goal acceptance-report`, `ro finding add --consequence`, and `ro status` embedding (`SC-0001`, `SC-0002`, `SC-0003`)
1. Run `cargo test --offline --locked -p ro-cli --test ro_cli_e2e slice2_acceptance_report_consequences_status_embedding_and_output_confinement`.
   - Verifies `ro finding add --consequence` persistence and `invalid_argument` refusals, `ro goal acceptance-report --goal <ID>` Markdown tables & deterministic JSON `digest`, `ro status --goal <ID> --json` embedding top-level `"before_you_accept"`, `--output` write & overwrite, and `--output` refusals on `.ro/`, `.RO/`, `.gdd/`, `.Gdd/`, existing directories, `..` traversals, and out-of-workspace/metadata symlinks.

## 3. MCP `ro_finding_add` optional `consequence` and `ro_status` stability (`SC-0001`, `SC-0002`)
1. Run `cargo test --offline --locked -p ro-mcp --test ro_mcp_con02 slice2_mcp_finding_add_consequence_validation_and_ro_status_shape_preserved`.
   - Verifies `ro_status` JSON shape remains unchanged, `ro_finding_add` rejects empty or control-character `consequence` values with `invalid_params`, and staged + CON-01 confirmed `ro_finding_add` persists trimmed `consequence` cleanly in `.ro/`.

## 4. Managed `ro-surfaces` templates & offline parity (`SC-0004`, `CON-0001`–`CON-0007`)
1. Run `cargo test --offline --locked -p ro-surfaces --test surface_manager slice2_templates_instruct_narrow_outcomes_short_behaviors_consequences_and_acceptance_report`.
2. Run `cargo test --offline --locked -p ro-integration-tests --test parity_32_1_3 slice2_e2e_finding_consequence_and_acceptance_report_output`.

## Result summary
- Local controller registry run `EVD-0006` (`RUN-20261202T223558Z-9ab509a8`): `passed: true`, `dirty: false`, `registry.pass: 1`.
- Live 3-OS GitHub Actions CI run `46986153459` (`2c40faa`): `conclusion: success` across `ubuntu-latest`, `macos-latest`, and `windows-latest` (`ci-run-evidence.json`).
- Independent advisor review (`EVD-0002`–`0005`, `EVD-0007`–`0013`) and certifier review (`EVD-0014`, `gemini-4-neon-high`): `verdict: PASS`.
- Both advisor findings (`FIND-0001` case-insensitive `.RO`/`.Gdd` refusal, `FIND-0002` `GoalStatus::Accepted` report test) were resolved and verified before certification.
