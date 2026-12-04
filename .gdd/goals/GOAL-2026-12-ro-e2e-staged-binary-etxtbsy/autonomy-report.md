Autonomy report: Eliminate Linux ETXTBSY Race in Staged E2E Test Binaries (GOAL-2026-12-ro-e2e-staged-binary-etxtbsy)
===============================================================================

> Grant: Description unavailable (AUT-0001) in Eliminate Linux ETXTBSY Race in Staged E2E Test Binaries (GOAL-2026-12-ro-e2e-staged-binary-etxtbsy) — goal.json authority: no usable description recorded, started 2026-12-04T20:08:50.699Z by repository grant Description unavailable (RAG-0001) — .gdd/autonomy.json grant: no usable description recorded
> Plan: none (defect fix)
> Generated from the goal's events and graph at 2026-12-04T22:04:57.943Z. Never edited; regenerated at close and at acceptance.

## Decisions the agent made (0)

_None._

## Waivers (0)

_None._

## Amendments and the reviewer's verdict (0)

_None._

## Escalations to a person (0)

_None._

## Findings (4)

- independent\_review failure for SC-0002 (FIND-0001) in Eliminate Linux ETXTBSY Race in Staged E2E Test Binaries (GOAL-2026-12-ro-e2e-staged-binary-etxtbsy) resolved: At 9e30e0e3: SC-0002/CON-0001 have no test that fails without ETXTBSY retry logic. Both new tests init OnceLock before threading and never test ExecutableFileBusy/errno 26 retry, 40-attempt exhaustion, or non-ETXTBSY fail-fast; adversarial\_runner.rs adds no test. Also is\_etxtbsy matches raw\_os\_error 26 without cfg(unix) (Win32 ERROR\_NOT\_DOS\_DISK). Local cargo probe blocked in sandbox (target lock EPERM); gate RUN-20261204T201033Z-b541feac is exit-only.
- independent\_review failure for CON-0002 (FIND-0002) in Eliminate Linux ETXTBSY Race in Staged E2E Test Binaries (GOAL-2026-12-ro-e2e-staged-binary-etxtbsy) resolved: At 9e30e0e3: CON-0002 proof in docs/invariants/e2e-staged-binary-etxtbsy.md has counterexamples. I1 claims writers(inode)==0 permanently after OnceLock init, false kernel-wide if a concurrent fork during fs::write inherits the tmp O\_WRONLY fd before rename (contradicting I2). I2 claims non-ETXTBSY fail-fast despite unguarded raw\_os\_error 26 on Windows and omits its 390ms execve-latency assumption. Implicit invariant I3 (Command reuse with Stdio/pre\_exec in run\_ro\_in\_pty) is unproved.
- independent\_review failure for SC-0002 (FIND-0003) in Eliminate Linux ETXTBSY Race in Staged E2E Test Binaries (GOAL-2026-12-ro-e2e-staged-binary-etxtbsy) resolved: At 5e670406: new test adversarial\_runner\_concurrent\_staging\_and\_etxtbsy\_retry\_property in adversarial\_runner.rs spawns staged bins().ro via bare .output() in 12 threads interleaved with git forks, bypassing retry\_etxtbsy\_with\_delay/run\_ro. SC-0002 requires all staged call sites to retry; on Linux this call can panic with ExecutableFileBusy. Fix: route through run\_ro. Other staged call sites in ro\_cli\_e2e.rs/ro\_mcp\_con02.rs retry correctly.
- Minor finding, answered round 1 of GOAL-2026-12-ro-e2e-staged-binary-etxtbsy: \[parity\_32\_1\_3.rs\](file:///Users/rodneywillis/development/ro-core/crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\#L235-L243) (and lines \[1557-1570\](file:///Users/rodneywillis/development/ro-core/crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\#L1557-L1570), \[1938-1964\](file:///Users/rodneywillis/development/ro-core/crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\#L1938-L1964)): Outside this goal's changed paths and stated scope (\`ro\_cli\_e2e\`, \`ro\_mcp\_con02\`, \`adversarial\_runner\`), \`parity\_32\_1\_3.rs\` also stages \`ro\`, \`ro-mcp\`, and \`acp\_stub\_agent\` via \`OnceLock&lt;BuiltBins&gt;\` (\`stage\_binary\_into\`) and spawns them with bare \`.output()\`/\`.spawn()\` without bounded \`ETXTBSY\` retry, leaving a sibling Linux \`ETXTBSY\` window if another thread forks during \`stage\_binary\_into\`. \*\*Reproducing command:\*\* \`rg -n "compiled\_bins\\(\\)\\.(ro\|ro\_mcp)" -A 10 crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\`. \*\*Effort to fix:\*\* Small (\~15–20 min; touch 1 file \`crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\` to wrap the 4 staged spawn/output call sites in the same bounded \`retry\_etxtbsy\_with\_delay\` helper and add a targeted offline test). (FIND-0004) in Eliminate Linux ETXTBSY Race in Staged E2E Test Binaries (GOAL-2026-12-ro-e2e-staged-binary-etxtbsy) pending: \[parity\_32\_1\_3.rs\](file:///Users/rodneywillis/development/ro-core/crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\#L235-L243) (and lines \[1557-1570\](file:///Users/rodneywillis/development/ro-core/crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\#L1557-L1570), \[1938-1964\](file:///Users/rodneywillis/development/ro-core/crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\#L1938-L1964)): Outside this goal's changed paths and stated scope (\`ro\_cli\_e2e\`, \`ro\_mcp\_con02\`, \`adversarial\_runner\`), \`parity\_32\_1\_3.rs\` also stages \`ro\`, \`ro-mcp\`, and \`acp\_stub\_agent\` via \`OnceLock&lt;BuiltBins&gt;\` (\`stage\_binary\_into\`) and spawns them with bare \`.output()\`/\`.spawn()\` without bounded \`ETXTBSY\` retry, leaving a sibling Linux \`ETXTBSY\` window if another thread forks during \`stage\_binary\_into\`. \*\*Reproducing command:\*\* \`rg -n "compiled\_bins\\(\\)\\.(ro\|ro\_mcp)" -A 10 crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\`. \*\*Effort to fix:\*\* Small (\~15–20 min; touch 1 file \`crates/ro-integration-tests/tests/parity\_32\_1\_3.rs\` to wrap the 4 staged spawn/output call sites in the same bounded \`retry\_etxtbsy\_with\_delay\` helper and add a targeted offline test).

