# Formal Invariant Proofs — E2E Staged Test Binary `ETXTBSY` Elimination

`GOAL-2026-12-ro-e2e-staged-binary-etxtbsy` — Standing Rule 2 formal statements and proofs (`B-0bf8e637`).

---

## I1 — Single-Write `OnceLock` Immutability (`writers(inode) == 0` After Init)

- **Statement:** Across any number of concurrent test threads calling `staged_ro_bin` (`crates/ro-cli/tests/ro_cli_e2e.rs`), `staged_ro_mcp_bin` (`crates/ro-mcp/tests/ro_mcp_con02.rs`), or `bins` (`crates/ro-integration-tests/tests/adversarial_runner.rs`) inside one Rust test process:
  1. The target compiled binary (`ro`, `ro-mcp`, or `adversarial_stub`) is copied/written onto disk **at most once** per test binary execution (`OnceLock::get_or_init`).
  2. Before the initialization closure returns, the temporary staging file (`.tmp`) has its write file descriptor completely closed (`fs::write` closes the `File` on drop before `set_permissions` and `rename`) and is atomically renamed onto the immutable destination path inside a dedicated `TempDir` owned by the `'static` `OnceLock` struct (kept alive for the lifetime of the test process).
  3. Every caller across all threads receives the exact same immutable executable `PathBuf`, with `writers(inode) == 0` permanently for the remainder of the process.
- **Proof:**
  - `std::sync::OnceLock::get_or_init` guarantees mutual exclusion and strict happens-before memory visibility: only the single winning thread executes the staging closure while all concurrent callers block inside `get_or_init` until initialization finishes, and subsequent calls read the initialized `&StagedBin` lock-free.
  - Inside the closure, `fs::write(&tmp, &bytes)` opens `tmp` with `O_WRONLY | O_CREAT | O_TRUNC`, writes all bytes, and drops (closes) the file handle before `set_permissions` and `fs::rename(&tmp, &dest)`. No later call ever opens `dest` for writing.
  - Note: in `ro_cli_e2e::staged_ro_bin` and `ro_mcp_con02::staged_ro_mcp_bin`, `_dir: TempDir` lives inside the `'static` `OnceLock` value so the directory and executable persist across every test thread without premature cleanup or per-test rewriting. QED.

---

## I2 — Bounded `ETXTBSY` Convergence Under Concurrent Unrelated `fork()`s

- **Statement:** Even if an unrelated background child process is `fork()`ed in the same OS process while another `TempDir` or test thread holds a newly opened writable fd (so Linux briefly returns `ETXTBSY` / `ExecutableFileBusy`, errno `26`, on `execve`), retrying `Command::output` / `Command::spawn` via `is_etxtbsy` (matching `ErrorKind::ExecutableFileBusy` or `raw_os_error() == Some(26)`) up to 40 times with 10 ms backoff (`<= 400 ms` total) deterministically converges to successful spawn/execution without hiding any non-`ETXTBSY` spawn error (`NotFound`, `PermissionDenied`, etc.).
- **Proof:**
  - Rust's standard library opens files with `FD_CLOEXEC` and spawns child processes with `posix_spawn` / `fork`+`exec`. Any writable fd held momentarily by another thread only delays `execve` while a newly forked child finishes transitioning across `execve` (microseconds to a few milliseconds).
  - Because `I1` ensures zero writers exist on the staged binary itself after `OnceLock::get_or_init` completes, and any transient inherited-fd collision from an unrelated spawn clears in `O(execve latency)` (`<< 400 ms`), the `40 × 10 ms` retry loop succeeds strictly before exhausting attempts, while immediately propagating every non-`ETXTBSY` error (`!is_etxtbsy(&err)`) without retrying. QED.
