# How to test: Surface Ignored Blocking Findings in Before You Accept Reports (GOAL-2026-12-surface-ignored-blocking-findings-in)

Repository and producing checkout: `/Users/rodneywillis/development/ro-core` (branch `goal/goal-2026-12-surface-ignored-blocking-findings-in`, landing onto `release/rel-2026-12-ro-core-hardening-and-acceptance-ux`)
Source commit: `afacf27` (certified at `8b90eea37906e082a5d20f0aaaad23c307f20cd5`)
Origin: `.gdd/plans/2026-12-ro-core-hardening-and-acceptance-ux.md`
Goal status: `satisfied`

## Purpose and prerequisites
QA verifies that `BeforeYouAcceptReport` (`ro-core` and `ro-cli`) surfaces every ignored blocking finding (`FindingSeverity::Blocking` + `FindingStatus::Ignored`) with its ignore rationale and unresolved consequence status, delivering `O-9efc0e5c` backed by `B-8c960fe6` while preserving `B-e329adf1`, `B-1c3cce70`, and `B-821ddea9`.

## 1. Engine `BeforeYouAcceptReport.ignored_blocking_findings` (`SC-0001`, `SC-0002`, `SC-0003`)
1. Run `cargo test --offline --locked -p ro-core --test ro_core_engine before_you_accept_surfaces_ignored_blocking_findings_with_rationale_and_consequence`.
   - Verifies ignored blocking findings (with and without consequence) appear in `ignored_blocking_findings` sorted by ID with `resolution` and `consequence_missing`, never mix into `non_blocking_findings`, exclude resolved blocking findings, render `| Ignored Blocking Findings | 2 (1 missing consequence) |` and `## Ignored Blocking Findings` right after `## Non-Blocking Findings & Unresolved Consequences`, and yield an identical LF SHA-256 `digest` across repeated calls.

## 2. CLI `ro goal acceptance-report` & `ro status --goal --json` (`SC-0001`, `SC-0002`, `SC-0003`)
1. Run `cargo test --offline --locked -p ro-cli --test ro_cli_e2e ignored_blocking_findings_cli_acceptance_report_and_status`.
   - Verifies `ro finding add --severity blocking` + `ro finding ignore --why ...`, human Markdown `ro goal acceptance-report --goal <ID>`, `--json` `ignored_blocking_findings`, and `ro status --goal <ID> --json` matching digest and rows while excluding resolved blockers.

## Result summary
- Local controller registry run `EVD-0001` (`RUN-20261202T235128Z-7de4f514`): `passed: true`, `dirty: false`, `registry.pass: 1`.
- Independent advisor review (`EVD-0002`–`0008`) and certifier review (`EVD-0009`, `gemini-4-neon-high`): `verdict: PASS` with zero minor or blocking findings.
