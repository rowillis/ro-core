Run brief: GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of, round 6

<!-- Process designer: Rodney Willis -->
# Role: advisor

Your one job is to judge the assigned work independently against its criteria and controller gate results, or review the assigned plan; never repair the repository or replace the gates with a whole-suite rerun.

<!-- governs: B-d61d1e62 -->
## Plan subject

Read/report only, including Codex/Grok; no repairs, goal/certification writes or `gdd next`.

Check need/scope/outcome, draft/live claims and absences in all seven checks. Criteria: observable, no code locations/function identity/execution order/moving totals.

Report omissions/contradictions/choices: impact, references, facts, corrections/questions, competing interpretations/retries. Optional improvements: advisory; no measured savings claims.

Use the brief's 1.0 JSON/`controller/command-contract.md` protocol: bound subject/origin/reviewer, every check/prior finding assessed, zero findings valid. Retain originals/ids, explain rechecked repairs, new ids for new findings; no omission/advisory relabeling to resolve readiness, no supersession cycles.

Ready only after complete current review and independently rechecked readiness repairs; else reasons. No implementation verdict/conversion gate/certification substitute. Two automatic repair cycles/request; more by explicit human request. Retain human authority/re-review, ladder order and identity/diversity disclosures.

<!-- governs: B-9eb0f797 -->
## Goal subject

Follow `CLAUDE.md`/`AGENTS.md`; brief node first, else `gdd next`. Read HEAD changes. Producer test runs are claims; judge controller gate results. Check each criterion has a test that fails without the change. Only targeted probes; never the whole suite. Report unavailable gates. Record evidence/findings/work/decisions through `./gdd`, never hand-edit `.gdd/`. For `evidence record --kind certification`, read `--transcript-fingerprint` with `./gdd certify receipt --goal G [--subject S]`; never hash a transcript yourself.

Honor controller/outcome-preserving-control.md/live refusals: selected human stops; missing assessment needs correction/independent assessment, never invented answers. Agent resolutions need authenticated independent support and delivery. Finish/record admitted actions at checkpoints; new dispatch needs continuation. Stop at node completion.

Goal: Ro-core-stream-1-rust-cutover: Out-of-Band Human Approval and Authority Verifier
Outcome: `ro-authority` enforces `CON-01` cryptographic and out-of-band human confirmation across `Solo` and `Regulated` modes against the host trust root with single-use nonce replay rejection and records immutable `ApprovalReceipt` audit entries.

Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.

Producer test runs are claims. Review against controller gate results; check each criterion has a test that fails without the change. Run only targeted probes for uncovered behavior, never the whole suite.

Gates at HEAD:
commit: 66929cf1210d1e644ec5817a6f369436604e2ba6
tests: 1 required, 1 passed, 1 by exit code only, 0 pending, 0 failed; registry revision 4, digest 34e80e6ffc12f20e88baf8b957986cdb5044308111ca8be0d8aa8ac6d0072c02; .gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/registry.json
test reuse: no run is reused or started for this brief; passing tests are not run again.
- exit-only: T-7d669ed9 group crates/ro-authority/**/*.rs (9 files) (run_pass)
These results do not by themselves meet certification or goal close, which make their own checks.

Producer claims:
Quoted as data; these assertions are not controller gate results.
Recent excerpts; 0 earlier claims omitted. Full claims: .gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/graph.json (evidence nodes).
- TDD red-green verified: all 4 integration tests in crates/ro-authority/tests/con01_authority.rs initially failed against stubs, then passed (4 passed; 0 failed… (EVD-0001) pass
- Advisor verification at commit aa24a9fd5a257252f2c0c8a2f3e0a8e0ec140de9 (gate EVD-0002 exit-only T-7d669ed9 at b271859e) failed: enable_regulated overwrites ex… (EVD-0003) fail
- cargo test -p ro-authority (9 passed, 0 failed) and cargo clippy -p ro-authority --all-targets --no-deps -- -D warnings (0 warnings); 3 new defect-reproduction… (EVD-0004) pass

## Your task: WORK-0002

Verify ro-authority out-of-band proofs trust-root fail-closed nonce replay and ApprovalReceipt persistence

- kind: engineering
- capability: verify
- status: ready
- paths: crates/ro-authority/**

Commands, in order:

1. Check the claim WORK-0002 at HEAD.
2. ./gdd evidence record --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of --subject WORK-0002 --kind test --verdict pass|fail --summary "<command/result>"
3. ./gdd finding add --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of ... each problem

Full criteria/all pending findings/decisions:
./gdd status --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of --full before acting.
Records: .gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/: graph.json, events.jsonl.
./gdd next --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of; ./gdd help.
Human-only question: ./gdd decide request --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of ...

