# Remaining work: Ro-core-stream-1-rust-cutover: Out-of-Band Human Approval and Authority Verifier (GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of)

Observed at: 2026-12-02T07:36:44Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core-wt-s2` (branch `goal/goal-2026-12-ro-core-stream-1-rust-cutover-out-of`)
Source commit: `0bdb492a26600416c2dbb6cd7bfdc2de11be045e`
Idea: `IDEA-2026-12-del-02-ro-core-rust-cutover` (revision `3`, status `open`, evaluation `EVAL-0001` `continue`)
Source plans: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md` (`Status: Specifying`, `Approval: current` by Rodney Willis)

## Source availability
| Source / revision | Availability | Scope affected and limitation |
| --- | --- | --- |
| Selected goal (`GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of`) | Readable (`satisfied`) | All Slice 2 criteria, constraints, evidence (`EVD-0011`–`EVD-0020`), and 4 behaviors (`B-25f0e11d`, `B-50a547a2`, `B-557b9ed2`, `B-acf1cf27`) readable locally. |
| Originating plan (`.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`) | Readable (`problems: []`) | `parsePlan` and `readSliceLedger` parse all 6 slices cleanly with 0 ledger problems. |
| Idea (`IDEA-2026-12-del-02-ro-core-rust-cutover`, rev `3`) | Readable (`open`) | Confirmed 4 areas and 5 outcomes (`O-58b43fb9`, `O-44c2d0e7`, `O-b63b768f`, `O-c4c044ec`, `O-3d12e5f4`). |
| Emitted Batch 1 goals (`shared`, `out-of`, `zero-shell`) | Readable in `.gdd/goals/` | Slices 1 and 2 are `satisfied`; Slice 3 remains `active` in `REL-2026-12-ro-core-stream-1-batch-1-slices-1-3`. |
| Remote GitHub repositories | Not applicable / not yet created | Checkpoint 2 human step by Rodney Willis follows Batch 1 verification (`rowillis/ro-suite`, `rowillis/ro-core`). |

## Current originating plan
Plan `Ro-core-stream-1-rust-cutover` (`.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`, approved by Rodney Willis) defines 6 vertical slices across two batches separated by Checkpoint 2:
- **Emitted (Batch 1, `REL-2026-12-ro-core-stream-1-batch-1-slices-1-3`):**
  - Slice 1: Shared Suite Contracts and Durable OS-Locked Store (`GOAL-2026-12-ro-core-stream-1-rust-cutover-shared`, `O-58b43fb9`) — `satisfied` and landed onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`.
  - Slice 2: Out-of-Band Human Approval and Authority Verifier (`GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of`, `O-44c2d0e7`) — `satisfied` in this checkout, ready to merge and land onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`.
  - Slice 3: Zero-Shell Subprocess Runner, Config Pinning, and Read-Only Rungs (`GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell`, `O-b63b768f`) — `active`, ordered next after Slice 2.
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
| Ro-core-stream-1-rust-cutover: Out-of-Band Human Approval and Authority Verifier (`GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of`, Slice 2) | `satisfied` | Delivered `crates/ro-authority` Ed25519 `KeyStore`, `PersonSignedToken`/`SuiteSessionToken`, host trust root, nonce/receipt persistence, Solo TTY & Regulated SoD + anti-replay history lock; `acceptance_available: true`. | `.gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/goal.json` |
| Ro-core-stream-1-rust-cutover: Zero-Shell Subprocess Runner, Config Pinning, and Read-Only Rungs (`GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell`, Slice 3) | `active` | Remaining in Batch 1 (ordered after Slice 2): `crates/ro-exec` zero-shell `argv` runner, `env_clear()`, Windows `PATH`/`.cmd`, `CON-04` config pinning/HTTPS probe guard, and read-only allowlist. | `.gdd/goals/GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell/goal.json` |
| Cancelled owners: None. | | | |

## Unspecified idea remainder
All Stream 1 work is specified across Slices 1–6 of `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`, while `IDEA-2026-12-del-02-ro-core-rust-cutover` remains `open`; later streams (`release`/`SDEC-09`, `usage`/`prices`, `.gdd-app` parity) are deferred outside Stream 1.

## Possible next action
Merge `goal/goal-2026-12-ro-core-stream-1-rust-cutover-out-of` onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`, run `./gdd goal land --goal GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of`, and execute Batch 1 Slice 3 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell`).
