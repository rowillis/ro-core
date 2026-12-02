# How to test: Ro-core-stream-1-rust-cutover: Zero-Shell Subprocess Runner, Config Pinning, and Read-Only Rungs (GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell)

Observed at: 2026-12-02T08:57:11Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core-wt-s3` (branch `goal/goal-2026-12-ro-core-stream-1-rust-cutover-zero-shell`, landing onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`)
Source commit: `f8dd1f183f13d417de95fe2f2a1f33fc7a032116` (`cargo test --offline` source commit `611997a2986e383e2b14340ab41be195d59e831b`, goal closed at `0da7d6980c2710ca8f62bea870f8903dd9f00d63`)
Origin: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`; `IDEA-2026-12-del-02-ro-core-rust-cutover` (revision `3`)
Goal status: `satisfied`

## Purpose and prerequisites
QA verifies that `crates/ro-exec` enforces `CON-03` zero-shell execution (`Command::new(exe).args(argv)`), `env_clear()` secret isolation, `0700`/`0600` scratch files, platform-neutral Windows relative-`PATH` rejection and `.cmd`/`.bat` shim resolution, `https://`-only URL launches, unified read-only rung allowlists across all harnesses (`Claude`, `Codex`, `Gemini`, `Grok`), and `CON-04` SHA-256 config pinning + HTTPS/explicit-loopback probe guards (with `https://` strictly required for secret transmission).

- **Operating envelope:** macOS and Linux POSIX local/offline builds using `cargo test --offline -p ro-exec` (or full workspace `cargo test --offline`). Live execution against native Windows `cmd-shim` / `PATHEXT` / Windows ACLs targets `windows-latest` CI in Slice 4 (`ENV-os-windows-wsl`).
- **Prerequisites & fixtures:** Rust toolchain with pre-warmed `$CARGO_HOME`; isolated `ScratchDir` (`tempfile::TempDir`), POSIX echo/shim scripts, and local loopback `TcpListener` fixtures in `crates/ro-exec/tests/`.

## 1. Zero-shell argv execution and shell-wrapper refusal (SC-0001)
Original criterion: `` `cargo test -p ro-exec` verifies discrete `Command::new(exe).args(argv)` execution passes shell metacharacters (`;`, `&&`, `|`, `$()`, backticks) as literal arguments without shell interpretation and refuses any shell-wrapper invocation request with `shell_invocation_forbidden`. ``
Purpose: Verifies `CommandSpec` and `ZeroShellRunner` pass shell metacharacters literally via OS `argv` without shell parsing, enforce the 6 KiB soft / 64 KiB hard run-brief bounds (`run_brief_too_long`), and reject forbidden shell wrappers and `env -S`/`env -P`/nested `env` bypasses with `shell_invocation_forbidden`.
Prerequisites and fixtures: `crates/ro-exec/tests/con03_exec.rs` (`runner.rs`).
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-exec --test con03_exec`.
Expected result: Exits `0`, passing `passes_shell_metacharacters_literally_without_shell_interpretation`, `refuses_shell_wrapper_invocations_with_shell_invocation_forbidden`, and `enforces_run_brief_size_bounds`.
Evidence references: `EVD-0024` (`RUN-20261202T084957Z-611997a2`), `EVD-0015`, `EVD-0025`.
Limits: Exit-only controller runner (`T-98331bde`, `results: "exit"`).

## 2. Environment allowlist isolation and POSIX 0700/0600 scratch permissions (SC-0002)
Original criterion: `` `cargo test -p ro-exec` verifies child processes start with `env_clear()` containing only explicitly allowlisted variables (`PATH`, isolated `HOME`, the single rung's `api_key_env`, and explicit `RO_*`), refusing unallowlisted secret propagation (`env_var_not_allowlisted`), and verifies `tempfile` scratch directories/files use `0700`/`0600` permissions on POSIX. ``
Purpose: Verifies child processes inherit zero ambient environment secrets after `env_clear()`, reject unallowlisted variables with `env_var_not_allowlisted`, and enforce `0700` directory / `0600` file permissions via `ScratchDir`.
Prerequisites and fixtures: Child env inspection fixture and `ScratchDir` in `tests/con03_exec.rs`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-exec --test con03_exec child_process_starts_with_env_clear_and_only_allowlisted_vars`, `... refuses_unallowlisted_env_var_propagation`, and `... scratch_dir_and_files_use_0700_and_0600_on_posix`.
Expected result: Exits `0` across all three tests with exact `0o700` and `0o600` POSIX modes verified.
Evidence references: `EVD-0024`, `EVD-0016`, `EVD-0025`.
Limits: Windows DACLs for scratch files are out of macOS envelope until Slice 4 `windows-latest` CI.

## 3. Windows PATH/shim resolution and https://-only URL launching (SC-0003)
Original criterion: `` `cargo test -p ro-exec` verifies platform-neutral Windows relative-`PATH` rejection (`.`) returning `relative_path_entry_rejected`, shell-free `.cmd`/`.bat` shim resolution against deterministic fixtures (exercised live on `windows-latest` in Slice 4), and URL scheme validation refusing non-`https://` targets (`unsafe_url_scheme`). ``
Purpose: Verifies relative Windows `PATH` entries fail with `relative_path_entry_rejected`, `.cmd`/`.bat` wrapper shims resolve deterministically without `cmd.exe`, and `ValidatedHttpsUrl` rejects non-`https://` schemes, userinfo (`@`), and malformed authority/ports (`unsafe_url_scheme`).
Prerequisites and fixtures: Synthetic Windows `PATH` strings and `.cmd`/`.bat` shim fixtures in `tests/con03_exec.rs`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-exec --test con03_exec` (`rejects_windows_relative_path_entries_platform_neutrally`, `resolves_windows_cmd_and_bat_shims_without_shell`, `url_launcher_refuses_non_https_schemes_and_builds_shell_free_commands`).
Expected result: Exits `0`, passing all three tests.
Evidence references: `EVD-0024`, `EVD-0017`, `EVD-0025`.
Limits: Native Windows `IF EXIST "%dp0%\node.exe" (...) ELSE (...)` `cmd-shim` syntax is rejected fail-closed here and noted under `ENV-os-windows-wsl` for Slice 4 `windows-latest` CI; non-blocking notes recorded on `resolve_executable_in_windows_path` (`windows_path.rs:339-364`) and bracketed IPv6 character-only validation (`url.rs:70-79`).

## 4. SHA-256 config pinning and HTTPS/loopback endpoint probe guard (SC-0004)
Original criterion: `` `cargo test -p ro-exec` verifies SHA-256 config pinning for test, model, and certification configs (`config_unapproved`, `config_digest_mismatch`), HTTPS enforcement for non-loopback endpoint probes (`insecure_cleartext_endpoint`) with loopback (`127.0.0.1`/`[::1]`/`localhost`) allowed, and response-size cap enforcement (`endpoint_probe_size_exceeded`). ``
Purpose: Verifies `ConfigPinStore` (`Tests`, `Models`, `Certification`) rejects unapproved/missing/tampered configs, `ValidatedEndpointUrl` allows `https://` or explicit loopback `http://` probes within a 10s / 1 MiB cap (`DEFAULT_MAX_PROBE_RESPONSE_BYTES`), and `ensure_secret_transmission_allowed` enforces `https://` strictly even on loopback (`CON-0004`).
Prerequisites and fixtures: Temporary `.ro/config-pins.json` fixtures and loopback `TcpListener` in `tests/con04_pinning_and_endpoints.rs`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-exec --test con04_pinning_and_endpoints`.
Expected result: Exits `0`, passing all 6 tests in `con04_pinning_and_endpoints.rs`.
Evidence references: `EVD-0024`, `EVD-0018`, `EVD-0023`, `EVD-0025`.
Limits: Certifier noted `B-69609a91.json` wording summarizes probes & secret transmission together while code enforces strict HTTPS for secrets (`CON-0004`) and HTTPS+loopback for probes; non-blocking slow-header timeout boundary noted on `endpoint.rs`.

## 5. Single unified read-only rung allowlist across all harnesses (SC-0005)
Original criterion: `` `cargo test -p ro-exec` verifies the single unified read-only rung allowlist across all harnesses rejects chained/redirected commands, bare `node`, `rg`, `git diff --output`/`--ext-diff`, and `git log` write escapes with `readonly_harness_violation`. ``
Purpose: Verifies `ReadOnlyGate::authorize` applies one identical closed allowlist across `Claude`, `Codex`, `Gemini`, and `Grok`, blocking shell operators, `\`, `$` / `"$VAR"` / `"${VAR}"` / backticks, path-prefixed binary spoofing, mutating `git` subcommands/flags (`branch <name>`, `--output`, `--ext-diff`, `--textconv`, `-c`), mutating controller subcommands (`evidence`), while allowing read-only git/controller inspection including leading `.\gdd status`.
Prerequisites and fixtures: `crates/ro-exec/tests/con03_exec.rs` (`readonly.rs`).
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-exec --test con03_exec unified_readonly_allowlist_rejects_escapes_identically_across_all_harnesses`.
Expected result: Exits `0` across all four harnesses for all forbidden escape inputs (including the 17 backslash/`$` regression cases from `FIND-0007`) and all allowed read-only commands.
Evidence references: `EVD-0024`, `EVD-0019`, `EVD-0022`, `EVD-0025`, resolved `FIND-0001..0007`.
Limits: Non-blocking note on empty `-n ""` / `--max-count ""` digit checks (`readonly.rs:524, 595`).

## Result worksheet
| Check / criterion | Actual result | Date | Environment | Observations |
| --- | --- | --- | --- | --- |
| 1 / SC-0001 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | Zero-shell `argv` & wrapper/env bypass refusals |
| 2 / SC-0002 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | `env_clear()` allowlist + `0700`/`0600` modes |
| 3 / SC-0003 | Performed (Pass, POSIX + fixtures) | 2026-12-02 | macOS offline `cargo test` | Live Windows shims deferred to Slice 4 CI |
| 4 / SC-0004 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | All 6 `con04_pinning_and_endpoints` tests passed |
| 5 / SC-0005 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | Unified allowlist incl. `FIND-0007` fixes |
| Workspace regression | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | `EVD-0024` ran `ro-store` + `ro-authority` + `ro-exec` (45 tests passed) |

## Prior QA observations
None.

## Returning results
Return observations by check number and original criterion identifier.
QA results do not accept the goal, revise criteria or change canonical state; findings and acceptance use the existing controller routes.
