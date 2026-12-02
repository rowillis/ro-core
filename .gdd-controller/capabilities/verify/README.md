<!-- Process designer: Rodney Willis -->
# Verify

Invoke when a criterion, constraint, work item, or finding lacks current admissible evidence.

<!-- governs: B-9eb0f797 -->
Producer test runs are claims, not independent evidence. The controller runs the gates at HEAD. The reviewer judges the work against the criteria and controller gate results, checks each criterion has a test that fails without the change, and runs only targeted probes for uncovered behavior, never the whole suite. Missing or unavailable gates are gaps to report, never passing evidence.

- Inputs: claimed subject, implementation artifacts, test/review policy, prior evidence and invalidations, and any behaviors the goal preserves.
- Outputs: immutable evidence nodes, findings, subject status updates, and downstream invalidation when inputs changed.
- Evidence: command/result, review record, observation, artifact reference, and a fingerprint of the verified subject.
- An evidence summary names the test or command and the commit it was observed at, never a line: `evidence record` refuses `line_citation` and `summary_too_long` (past 500 characters).
- Return when: the claim passes, fails with actionable findings, needs a human risk decision, or cannot run for an explicit reason.

## What makes a test admissible

A green run is not proof by itself. Evidence of kind `test` is admissible when:

- **It has been observed failing.** Against the unfixed code, or with the implementation stubbed out, the test fails on its assertion. A test that has only ever passed constrains nothing.
- **It asserts a positive observable outcome** — rendered text, a persisted row, a response status, a request made with the expected method and payload. "Did not throw" and "logged no error" are absences, not observations, and a suite of them passes over an empty implementation.
- **It exercises the failure paths the claim implies**, proportionate to the claim: rejected input, denied authorization, dependency failure, empty data, boundary values, duplicate submission. A criterion promising behaviour under failure is not covered by evidence that only walks the success path. Size this to the claim, not to an ideal — constitution #3 governs here as everywhere.
- **It is deterministic.** A test whose result depends on timing, execution order, or another test's leftover state is a defect in the test or the code. An undisclosed retry cannot erase that uncertainty. An audited controller composite may combine authenticated unaffected passes with freshly observed failed or affected tests under the test-run rules. It retains the original failures, exact retry selection, provenance and fresh results for certification. A passing retry proves that execution passed; it does not prove absence of flakiness or resolve a finding about instability. Git-retained legacy terminal summaries retain aggregate counts, never invented individual passes, and disclose the absence of historical environment/input snapshots. Certification and all other completion requirements still apply.
- **It reaches both sides of an integration it claims to verify.** A test that asserts against its own mock has verified the mock.

Where one criterion covers several distinct observable states, cite evidence per state. An aggregate green over a coarse criterion hides exactly the states nobody implemented.

A coverage percentage is not evidence. It measures which lines executed, not which claims hold, and a criterion is covered when its claim is exercised — not when a threshold is met.

When a recorded test turns out to assert nothing, retract it with `evidence inadmissible` rather than leaving it to count.

Verification is independent of implementation for high-risk or externally consequential claims.
