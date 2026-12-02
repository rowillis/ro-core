# How to test: Ro-core-stream-1-rust-cutover: Shared Suite Contracts and Durable OS-Locked Store (GOAL-2026-12-ro-core-stream-1-rust-cutover-shared)

Observed at: 2026-12-02T06:20:00Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core-wt-s1` (branch `goal/goal-2026-12-ro-core-stream-1-rust-cutover-shared`, landing onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`)
Source commit: `f6ef0702817ea5baaeb2f172242708b4b84e8d1a` (`cargo test --offline -p ro-store` source commit `6877a074ac5060f86de7bc775b1d07b6707ca83d`)
Origin: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`; `IDEA-2026-12-del-02-ro-core-rust-cutover` (revision `3`)
Goal status: `satisfied`

## Purpose and prerequisites
QA verifies that `ro-core` offline consumes pinned `suite-contracts` (`a4f0e0bab022f91f2a87603a899e007f0371e0de`) schemas (`approval`, `mcp`, `handoff`, `provenance`), delivers crash-safe OS kernel FD locks (`flock`/`OsLockHandle`, zero `.pid` lockfiles), `fsync`ed atomic JSON writers and torn-tail-safe JSONL event logs, SQLite WAL `ro-index` queries and rebuilds, hardened pre-extraction `zip` archive validation (including file-vs-directory prefix collisions, Unicode NFC/NFD collisions, and special Unix modes), and zero drift on GDD `32.1.3` repo-root surfaces.

- **Operating envelope:** macOS (`/bin/bash` >= 3.2) and Linux (`bash` >= 4) local/offline builds; Node.js >= 22.13 for `./gdd` controller checks. Native `#[cfg(windows)]` `LockFileEx` execution is out of envelope on macOS (`ENV-os-windows-wsl`) and deferred to `windows-latest` CI in Slice 4.
- **Prerequisites & fixtures:** Rust toolchain (`rustc`/`cargo` `1.100.0`) with pre-warmed `$CARGO_HOME` registry and `file:///Users/rodneywillis/development/ro-suite` cache (recorded in `docs/suite-contracts-pin.md`), all tests isolated in `tempfile::TempDir`.

## 1. Pinned suite-contracts wiring and offline ro-store schema validation (SC-0001)
Original criterion: `Cargo.toml` wires `suite-contracts` to the pinned pre-Slice-1 `ro-suite` Git revision (`git = "file:///Users/rodneywillis/development/ro-suite", rev = "<sha>"` matching `docs/suite-contracts-pin.md`), Cargo cache resolves offline (`cargo test --offline -p ro-store`), and `ro-store` passes serialization round-trips and validation for `approval` (`CON-01` tokens, `SuiteSessionToken`, `ApprovalReceipt`, `SoDMode`, `AuthorityPolicy`), `mcp` (`CON-02` capability manifest, staged diff envelope), `handoff` (`DEL-*@vN`, pinned `OUT-*@vN`, `NfrToleranceBand`), and `provenance` (`planned | tracked-unplanned | emergency-hotfix | unlinked`).
Purpose: Verifies offline Cargo resolution of `suite-contracts` at the committed `ro-suite` SHA and round-trip + fail-closed validation of `CON-01`, `CON-02`, and `SDEC-08` payloads.
Prerequisites and fixtures: `Cargo.toml`, `Cargo.lock`, `docs/suite-contracts-pin.md`, and pre-warmed `$CARGO_HOME`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-store` from the repository checkout root.
2. Inspect `Cargo.toml` and `Cargo.lock` against `docs/suite-contracts-pin.md` (`rev = "a4f0e0bab022f91f2a87603a899e007f0371e0de"`).
Expected result: `cargo test --offline -p ro-store` exits `0`, passing `tests::suite_contracts_schema_version_is_pinned`, `sc0001_suite_contracts_approval_round_trip_and_validation`, and `sc0001_suite_contracts_mcp_handoff_and_provenance_round_trip`.
Evidence references: `EVD-0021` (`RUN-20261202T061238Z-8f91981f`), `EVD-0022` (`certification` pass on `f6ef0702`).
Limits: Exit-only test runner (`results: "exit"` in `.gdd/tests.json`); individual test names confirmed in `RUN-20261202T061238Z-8f91981f.log`.

## 2. OS kernel FD locks and abrupt child release without .pid lockfiles (SC-0002)
Original criterion: `cargo test --offline -p ro-store` passes in isolated `tempfile::TempDir` fixtures demonstrating POSIX `flock` mutual exclusion, `lock_contention_timeout` on contended handles, automatic lock release when a child lock-holder process exits abruptly, and zero `.pid` lockfiles created, behind a platform-agnostic lock-handle abstraction (with the `#[cfg(windows)]` `LockFileEx` backend compiled and verified live on `windows-latest` in Slice 4).
Purpose: Verifies kernel-enforced FD mutual exclusion, timeout error code, and automatic lock release upon abrupt process termination without stale PID files.
Prerequisites and fixtures: Multi-process test fixture inside `tempfile::TempDir`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-store sc0002`.
Expected result: Exits `0`, passing `sc0002_lock_mutual_exclusion_timeout_and_zero_pid_files` and `sc0002_abrupt_child_exit_releases_os_lock`.
Evidence references: `EVD-0021` (`RUN-20261202T061238Z-8f91981f`), `EVD-0022`.
Limits: Live `#[cfg(windows)]` `LockFileEx` compilation and execution remain out of macOS envelope (`ENV-os-windows-wsl`), deferred to Slice 4 `windows-latest` CI. Non-blocking minor notes recorded on `Duration::MAX` `checked_add` (`lock.rs:93`) and `acquire_shared` test coverage (`lock.rs:125`).

## 3. Crash-safe atomic persistence, JSONL torn-tail recovery, and SQLite WAL ro-index (SC-0003)
Original criterion: `cargo test -p ro-store` verifies `fsync`ed atomic state writes, crash-safe JSONL event appends, and SQLite WAL `ro-index` queries returning filtered goals, behaviors, and events without scanning raw event files linearly, plus clean index rebuild from canonical `.ro/` files.
Purpose: Verifies durable `fsync` + atomic rename writes, recovery from partial unterminated JSONL tails, SQLite WAL queries when raw JSONL is moved aside, and semantic validation (`STORE_SCHEMA_VERSION`, `GoalProvenance::validate()`, safe IDs excluding `.`).
Prerequisites and fixtures: `tempfile::TempDir` canonical `.ro/` store and SQLite WAL index fixtures.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-store sc0003`.
Expected result: Exits `0`, passing all 5 `sc0003_*` integration tests (`sc0003_atomic_writes_jsonl_events_wal_index_and_clean_rebuild`, `sc0003_jsonl_append_and_rebuild_recover_from_torn_tail`, `sc0003_rejects_invalid_goal_provenance_on_read_write_and_rebuild`, `sc0003_rejects_unsupported_schema_version_across_read_write_and_rebuild`, `sc0003_rejects_dot_unsafe_and_mismatched_ids_across_store_operations`).
Evidence references: `EVD-0021`, `EVD-0022`, and resolved `FIND-0001` / `FIND-0006`.
Limits: Non-blocking note on `RoIndex::rebuild_from_canonical` (`index.rs:338-360`) assuming callers outside `RoStore::rebuild_index` manage store locking.

## 4. Strict pre-extraction zip archive security validation (SC-0004)
Original criterion: `cargo test -p ro-store` verifies strict `zip` validation rejecting path traversal (`archive_path_traversal`), symlinks/special entries (`archive_symlink_forbidden`), `.git/` paths (`archive_git_dir_forbidden`), duplicate or case-folded collisions (`archive_case_collision`), and digest mismatches (`archive_digest_mismatch`) before extracting any payload.
Purpose: Verifies zero-extraction fail-closed `zip` verification across traversal, symlinks, FIFO/device/socket special modes, `.git/` paths, case-folded and file-vs-directory prefix collisions, Unicode NFC/NFD normalization collisions, and SHA-256 digest mismatches.
Prerequisites and fixtures: Crafted malicious and valid in-memory/file zip archives in `tempfile::TempDir`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-store sc0004`.
Expected result: Exits `0`, passing all 7 `sc0004_*` tests with empty extraction destination directories on every rejected archive.
Evidence references: `EVD-0021`, `EVD-0022`, and resolved `FIND-0007`, `FIND-0008`, `FIND-0009`.
Limits: Pass 1/Pass 2 double decompression is buffered in memory (noted non-blocking); zip bomb size-cap hardening may be layered later.

## 5. Clean repo-root GDD 32.1.3 surface state (SC-0005)
Original criterion: `./gdd surfaces check --json` at the repository root reports `"drift": []`, `"orphans": []`, and `"nested": []`.
Purpose: Confirms zero unintended edits or drift to GDD `32.1.3` repo-root surfaces during Slice 1.
Prerequisites and fixtures: Repository root checkout with Node.js >= 22.13.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `./gdd surfaces check --json` at the repository root.
Expected result: Exits `0` with `"ok": true`, `"rendered": 71`, `"drift": []`, `"orphans": []`, `"nested": []`.
Evidence references: `EVD-0021` (`RUN-20261202T061238Z-8f91981f`), `EVD-0022`.
Limits: Checks GDD `32.1.3` root surfaces only; Slice 4 introduces `ro-surfaces` templates in `TempDir`.

## Result worksheet
| Check / criterion | Actual result | Date | Environment | Observations |
| --- | --- | --- | --- | --- |
| 1 / SC-0001 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | `EVD-0021` (`RUN-20261202T061238Z-8f91981f`) |
| 2 / SC-0002 | Performed (Pass, POSIX) | 2026-12-02 | macOS offline `cargo test` | `LockFileEx` deferred to Slice 4 Windows CI |
| 3 / SC-0003 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | 5 `sc0003_*` tests incl. torn-tail & schema checks |
| 4 / SC-0004 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | 7 `sc0004_*` tests incl. prefix, NFD, special modes |
| 5 / SC-0005 | Performed (Pass) | 2026-12-02 | `./gdd surfaces check --json` | `rendered: 71, drift: [], orphans: [], nested: []` |

## Prior QA observations
None.

## Returning results
Return observations by check number and original criterion identifier.
QA results do not accept the goal, revise criteria or change canonical state; findings and acceptance use the existing controller routes.
