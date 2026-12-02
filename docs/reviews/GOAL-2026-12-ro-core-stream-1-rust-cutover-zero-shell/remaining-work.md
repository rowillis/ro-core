# Remaining work: Ro-core-stream-1-rust-cutover: Zero-Shell Subprocess Runner, Config Pinning, and Read-Only Rungs (GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell)

Observed at: 2026-12-02T08:57:11Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core-wt-s3` (branch `goal/goal-2026-12-ro-core-stream-1-rust-cutover-zero-shell`)
Source commit: `0da7d6980c2710ca8f62bea870f8903dd9f00d63`
Idea: `IDEA-2026-12-del-02-ro-core-rust-cutover` (revision `3`, status `open`, evaluation `EVAL-0001` `continue`)
Source plans: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md` (`Status: Specifying`, `Approval: current` by Rodney Willis)

## Source availability
| Source / revision | Availability | Scope affected and limitation |
| --- | --- | --- |
| Selected goal (`GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell`) | Readable (`satisfied`) | All Slice 3 criteria, constraints, evidence (`EVD-0001`–`EVD-0025`), and 4 behaviors (`B-8f569804`, `B-f561e319`, `B-974d9aa0`, `B-69609a91`) readable locally. |
| Originating plan (`.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`) | Readable (`problems: []`) | `parsePlan` and `readSliceLedger` parse all 6 slices cleanly with 0 ledger problems. |
| Idea (`IDEA-2026-12-del-02-ro-core-rust-cutover`, rev `3`) | Readable (`open`) | Confirmed 4 areas and 5 outcomes (`O-58b43fb9`, `O-44c2d0e7`, `O-b63b768f`, `O-c4c044ec`, `O-3d12e5f4`). |
| Emitted Batch 1 goals (`shared`, `out-of`, `zero-shell`) | Readable in `.gdd/goals/` | All 3 Batch 1 slices (`shared`, `out-of`, `zero-shell`) are now `satisfied` in `REL-2026-12-ro-core-stream-1-batch-1-slices-1-3`. |
| Remote GitHub repositories | Not applicable / not yet created | Checkpoint 2 human step by Rodney Willis follows Batch 1 `release verify` (`rowillis/ro-suite`, `rowillis/ro-core`). |

## Current originating plan
Plan `Ro-core-stream-1-rust-cutover` (`.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`, approved by Rodney Willis) defines 6 vertical slices across two batches separated by Checkpoint 2:
- **Emitted (Batch 1, `REL-2026-12-ro-core-stream-1-batch-1-slices-1-3`):**
  - Slice 1: Shared Suite Contracts and Durable OS-Locked Store (`GOAL-2026-12-ro-core-stream-1-rust-cutover-shared`, `O-58b43fb9`) — `satisfied` and landed onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`.
  - Slice 2: Out-of-Band Human Approval and Authority Verifier (`GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of`, `O-44c2d0e7`) — `satisfied` and landed onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`.
  - Slice 3: Zero-Shell Subprocess Runner, Config Pinning, and Read-Only Rungs (`GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell`, `O-b63b768f`) — `satisfied` in this checkout, ready to merge and land onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3` before Batch 1 `release verify`.
- **Un-emitted (Batch 2, held cleanly for Checkpoint 2):**
  - Slice 4 (`O-3d12e5f4`): Manifest-Owned Surface Manager (`ro-surfaces`), `Cargo.toml`/`Cargo.lock` swap to GitHub URL after Checkpoint 2 push/pre-warm, `.github/workflows/ci.yml`, and `crates/ro-integration-tests` (`windows_fs` including `LockFileEx`/`CONIN$`/`.cmd`/`PATH` on `windows-latest`), source: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md` Work lines 452–454.
  - Slice 5 (`O-c4c044ec`): Core `.ro/` Delivery Engine (`ro-core`), Ergonomic `ro` CLI & JSON Parity (`ro-cli`), `SDEC-08` Provenance/Handoff Intake, and `ro migrate-from-gdd`, source: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md` Work lines 455–457.
  - Slice 6 (`O-3d12e5f4`, `O-c4c044ec`): Capability-Scoped MCP Server (`ro-mcp`) and `gdd-v2` `32.1.3` Migration & Gate/Security Parity Suite (`crates/ro-integration-tests/tests/parity_32_1_3.rs`), source: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md` Work lines 458–460.
- **Deferred:** None via `plan slice --defer`. Out-of-stream deferrals recorded in plan Concept/Workflows: `release`/`SDEC-09`, `usage`/`prices`, `.gdd-app` web UI, external `ro-composer` drift observer, hosted Cloudflare Workers/DOs.
- **Dropped:** None.
- **Ledger limitations:** None (`readSliceLedger` reported `problems: []`).

## Sibling plans
None. Only `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md` is linked to `IDEA-2026-12-del-02-ro-core-rust-cutover`.

## Emitted and sibling goals
| Goal / originating slice | Live status | Delivered or remaining scope | Source |
| --- | --- | --- | --- |
| Ro-core-stream-1-rust-cutover: Shared Suite Contracts and Durable OS-Locked Store (`GOAL-2026-12-ro-core-stream-1-rust-cutover-shared`, Slice 1) | `satisfied` | Landed onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`; `acceptance_available: true`. | `.gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-shared/goal.json` |
| Ro-core-stream-1-rust-cutover: Out-of-Band Human Approval and Authority Verifier (`GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of`, Slice 2) | `satisfied` | Landed onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`; `acceptance_available: true`. | `.gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/goal.json` |
| Ro-core-stream-1-rust-cutover: Zero-Shell Subprocess Runner, Config Pinning, and Read-Only Rungs (`GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell`, Slice 3) | `satisfied` | Delivered `crates/ro-exec` zero-shell `argv` runner, `env_clear()`, Windows `PATH`/`.cmd`, `CON-04` config pinning/HTTPS probe guard, and unified read-only allowlist; `acceptance_available: true`. | `.gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell/goal.json` |
| Cancelled owners: None. | | | |

## Unspecified idea remainder
All Stream 1 work is specified across Slices 1–6 of `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`, while `IDEA-2026-12-del-02-ro-core-rust-cutover` remains `open`; later streams (`release`/`SDEC-09`, `usage`/`prices`, `.gdd-app` parity) are deferred outside Stream 1.

## Possible next action
Merge `goal/goal-2026-12-ro-core-stream-1-rust-cutover-zero-shell` onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`, run `./gdd goal land --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell`, and run `./gdd release verify --release REL-2026-12-ro-core-stream-1-batch-1-slices-1-3` before pausing at Checkpoint 2 for Rodney Willis's Batch 1 acceptance and Batch 2 emission.
