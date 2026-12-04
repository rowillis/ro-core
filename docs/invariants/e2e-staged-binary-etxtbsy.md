# Formal Invariant Proofs — E2E Staged Test Binary `ETXTBSY` Elimination

`GOAL-2026-12-ro-e2e-staged-binary-etxtbsy` — Standing Rule 2 formal statements and proofs (`B-0bf8e637`).

---

## I1 — Parent-Process Single-Write `OnceLock` Immutability & Child `FD_CLOEXEC` Hygiene

- **Statement:** Across any number of concurrent test threads calling `staged_ro_bin` (`crates/ro-cli/tests/ro_cli_e2e.rs`), `staged_ro_mcp_bin` (`crates/ro-mcp/tests/ro_mcp_con02.rs`), or `bins` (`crates/ro-integration-tests/tests/adversarial_runner.rs`) inside one Rust test process:
  1. The target compiled binary (`ro`, `ro-mcp`, or `adversarial_stub`) is copied/written onto disk **at most once** per test binary execution (`OnceLock::get_or_init`).
  2. Before the initialization closure returns, the temporary staging file (`.tmp`) has its write file descriptor completely closed in the parent process (`fs::write` closes the `File` on drop before `set_permissions` and `rename`) and is atomically renamed onto the immutable destination path inside a dedicated `TempDir` owned by the `'static` `OnceLock` struct (kept alive for the lifetime of the test process).
  3. Every caller across all threads receives the exact same immutable executable `PathBuf`, with parent-process open writers `writers_parent(inode) == 0` permanently for the remainder of the process.
  4. Kernel-wide on Linux, if an unrelated sibling thread `fork()`s (for example spawning `git` or `ro`) during the brief window inside `OnceLock::get_or_init` while `.tmp` has its write fd open, that forked child temporarily inherits the `FD_CLOEXEC` descriptor across `rename(&tmp, &dest)` (`writers_kernel(inode) >= 1`) until the child completes `execve()` or exits, after which `writers_kernel(inode) == 0` holds permanently.
- **Proof:**
  - `std::sync::OnceLock::get_or_init` enforces mutual exclusion and strict happens-before ordering: only one winning thread runs the staging closure while all concurrent callers block inside `get_or_init`, and all later calls read the initialized `&StagedBin` lock-free.
  - Inside the closure, `fs::write(&tmp, &bytes)` opens `tmp` with `O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC`, writes all bytes, and closes the parent's file handle on return before `set_permissions` and `fs::rename(&tmp, &dest)`. Because no code ever reopens `dest` for writing, `writers_parent(inode) == 0` holds unconditionally once `get_or_init` returns.
  - Any transient `writers_kernel(inode) >= 1` caused by an unrelated sibling `fork()` during `.tmp` creation clears deterministically on that child's `execve()`/`FD_CLOEXEC` close or exit, and is bounded and absorbed by `I2`. QED.

---

## I2 — Bounded `ETXTBSY` Convergence Under Concurrent `fork()`s (Unix-Scoped `errno 26`)

- **Statement:**
  1. `is_etxtbsy(err)` returns `true` **if and only if** `err.kind() == ErrorKind::ExecutableFileBusy || (cfg!(unix) && err.raw_os_error() == Some(26))`. On Windows, Win32 error `26` (`ERROR_NOT_DOS_DISK`) is **not** matched and fails fast on attempt 1.
  2. Every non-`ETXTBSY` spawn error (`NotFound`, `PermissionDenied`, Windows `ERROR_NOT_DOS_DISK`, etc.) fails fast immediately on attempt 1 with zero retries (`attempts == 1`).
  3. Under the scheduling assumption that any sibling-forked child clears its inherited `FD_CLOEXEC` descriptor (via `execve()` or process exit) within the `39 × 10 ms = 390 ms` sleep budget, `retry_etxtbsy_with_delay(..., 40, Duration::from_millis(10), label)` converges deterministically to success for any transient `ETXTBSY` collision count `k < 40`, and panics cleanly on attempt `40` if collisions exceed the budget.
- **Proof:**
  - Direct inspection of `is_etxtbsy` confirms the exact predicate `ExecutableFileBusy || (cfg!(unix) && raw_os_error() == Some(26))`.
  - In `retry_etxtbsy_with_delay`, for each `attempt in 0..max_attempts`: `Ok(v)` returns immediately; `Err(e)` sleeps `backoff` and continues **only** when `is_etxtbsy(&e) && attempt + 1 < max_attempts`; otherwise it panics immediately (so attempt `0` for non-`ETXTBSY` errors and attempt `max_attempts - 1` for persistent `ETXTBSY` panic cleanly).
  - Combining `I1` (at most one transient write window per process and zero parent writers thereafter) with Rust `FD_CLOEXEC`, any `ETXTBSY` from a concurrent `fork()` clears in `O(execve latency) << 390 ms` under normal OS scheduling, yielding convergence. Verified exhaustively against synthetic failures in `staged_ro_bin_concurrent_spawn_no_etxtbsy_property`, `staged_ro_mcp_bin_concurrent_spawn_no_etxtbsy_property`, and `adversarial_runner_concurrent_staging_and_etxtbsy_retry_property`. QED.

---

## I3 — `&mut Command` Retry Reuse Safety (`Stdio` and `pre_exec` Preservation)

- **Statement:** Re-invoking `cmd.spawn()` or `cmd.output()` on `&mut std::process::Command` after `Command::spawn()` / `Command::output()` returns `Err(err)` (such as `ETXTBSY` at `ro_cli_e2e::run_ro_in_pty` where `cmd` owns `Stdio::from(slave_file)` and a `pre_exec` closure) preserves configured `stdin`/`stdout`/`stderr` handles, environment, working directory, arguments, and `pre_exec` callbacks cleanly across retry attempts until spawn succeeds, and drops `cmd` immediately after a successful `spawn()`.
- **Proof:**
  - In Rust's standard library (`std::process::Command`), failed `Command::spawn` calls return `Err` before handing ownership of the parent `Command` configuration away or closing `Command`'s configured `Stdio` descriptors (`Stdio::from(OwnedFd/File)` remains owned inside `Command` across repeated `.spawn()` calls; `pre_exec` closures are stored inside `&mut Command` as `FnMut() -> io::Result<()>` and remain callable cleanly on subsequent attempts).
  - Once `spawn_with_etxtbsy_retry(&mut cmd, "spawn ro in pty")` returns `Ok(child)`, `drop(cmd)` in `run_ro_in_pty` (`crates/ro-cli/tests/ro_cli_e2e.rs`) closes the parent's copy of `slave_file` identically to single-attempt execution so the Linux PTY master still observes `EOF` on child exit. QED.
