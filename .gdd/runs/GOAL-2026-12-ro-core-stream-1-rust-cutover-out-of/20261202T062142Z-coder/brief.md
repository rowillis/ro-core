Run brief: GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of

<!-- Process designer: Rodney Willis -->
<!-- governs: B-9eb0f797 -->
# Role: coder

Your one job is to complete the assigned production action, writing tests before code and making them pass when behavior changes; never treat your own passing test runs as independent evidence.

Complete this action yourself with repository write access.

- Follow `CLAUDE.md`/`AGENTS.md`. The brief's node is your action; otherwise take `gdd next`.
- Read the behaviors that govern a path before changing it: `./gdd behaviors --applies-to <path>`.
- Record through `./gdd`: `work start` before beginning, `finding add --why "<why it blocks or does not>"` for problems, `decide request` for human-only questions, `work done --changed <path> --claim "<how it served its criterion>"` (or `--out-of-scope "<why it served none>"`) when finished, then `evidence record --kind test --verdict pass|fail --summary "..."` for each check. Use the goal and node in the commands below.
- Never hand-edit a file under `.gdd/`; the controller writes it. A refusal names a precondition: meet it or run a different command.
- Make the smallest change that does what the node asks, with the tests that prove it. Do not claim what you did not do.
- Producer test runs are claims. Write each criterion's test before the code and observe it fail without the change. The reviewer judges against controller gate results, checks that failing test for each criterion, and runs only targeted probes for uncovered behavior, never the whole suite.
- Stop when the node is done, or when a decision is pending that only a person can answer.

Apply controller/outcome-preserving-control.md: selected consequences retain human stops; missing assessment needs correction/independent assessment, never invented human answers. Exact agent resolutions need controller-authenticated independent support and retain mandatory delivery. Finish/record admitted actions at due checkpoints; new dispatch needs actual continuation. Honor live refusals pending implementation.

Goal: Ro-core-stream-1-rust-cutover: Out-of-Band Human Approval and Authority Verifier
Outcome: `ro-authority` enforces `CON-01` cryptographic and out-of-band human confirmation across `Solo` and `Regulated` modes against the host trust root with single-use nonce replay rejection and records immutable `ApprovalReceipt` audit entries.

Time matters here: do not spend time that can be avoided, and the earlier a correct result is obtained, the better.

Producer test runs are claims. Review against controller gate results; check each criterion has a test that fails without the change. Run only targeted probes for uncovered behavior, never the whole suite.

## Your task: WORK-0001

Implement CON-01 Ed25519 KeyStore SuiteSessionToken host trust root nonce replay guard Solo TTY and Regulated SoD verifier in ro-authority

- kind: engineering
- capability: implement
- status: ready
- paths: Cargo.toml, Cargo.lock, crates/ro-authority/**

Commands, in order:

1. ./gdd work start --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of --node WORK-0001
2. Make the change the task names, and run the tests that prove it.
3. ./gdd work done --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of --node WORK-0001 --changed <path> (one --changed per file you changed; add --reused <path>:<declaration> or --reused 'none|<why>' if it asks)
4. ./gdd evidence record --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of --subject WORK-0001 --kind test --verdict pass --summary "<the test or command you ran and what it showed>"

Full criteria/all pending findings/decisions:
./gdd status --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of --full before acting.
Records: .gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/: graph.json, events.jsonl.
./gdd next --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of; ./gdd help.
Human-only question: ./gdd decide request --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of ...

