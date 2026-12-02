# Remaining Work — Slice 6 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-capability`)

**Status:** Closed (`satisfied`, certified PASS round 1 by `gemini-4-neon-high`, `EVD-0022`).  
**Outcomes (`O-3d12e5f4`, `O-c4c044ec`):** `ro-mcp` and `ro mcp` ship the static-allowlist, workspace-jailed MCP server with staged `CON-01` confirmation; `ro-cli` ships the real ACP v1 stdio lifecycle client (`RungProtocol::AcpV1`); and `ro-integration-tests/tests/parity_32_1_3.rs` verifies `gdd-v2` `32.1.3` migration, gate invariants, carried security invariants, and `FixedClock` `#[cfg(test)]` isolation.

## Non-Blocking Minor Findings Recorded During Certification

1. **`FIND-0005` (`crates/ro-cli/src/commands.rs:2033-2049`, `ro_cli_e2e.rs`):** `ro mcp` / `ro mcp serve` accepts `--json` (allowed unconditionally by `ParsedArgs::validate`) and prints a trailing JSON summary object `{"command":"mcp","ok":true,"served":true}` after stdio EOF; `ro_cli_e2e.rs` does not directly spawn compiled `ro mcp manifest|serve` or `ro --certification-config` (tested via `ro-mcp` integration tests).
2. **`FIND-0006` (`crates/ro-integration-tests/tests/parity_32_1_3.rs:138-145`):** `compiled_bins()` reuses prebuilt `target/debug/{ro,ro-mcp}` executables whenever present rather than invoking `cargo build` when `ro-cli` or `ro-mcp` sources were edited incrementally without rebuilding binaries first (run `cargo build --offline --locked --bin ro --bin ro-mcp --bin acp_stub_agent` before running standalone `parity_32_1_3` after local edits).
3. **Certifier notes (`EVD-0022`):** `ro_mcp_con02.rs:655` test name mentions `expiry` without advancing a staged entry past `DEFAULT_STAGE_TTL_SECS` (`600s`) to assert `stage_expired`; `args.rs:147-153` maps `--certification-config` on `ro` to `unpinned_config_path_forbidden` whereas `--models-config` / `--tests-config` map to `invalid_argument` on `ro` (all three map to `unpinned_config_path_forbidden` in `ro-mcp/src/main.rs`).
4. **Controller exit-only test warning (`registry.json`):** `T-a464286a` and `T-1e9658ba` record exit-code-only pass under GDD `32.1.3` (`Before you accept` surfaces the warning); per-test counts were observed directly via `cargo test --offline --locked --workspace`.

## Next in Batch 2 Integration

- Verify the landed Batch 2 integration branch `release/rel-2026-12-ro-core-stream-1-batch-2-slices-4-6` via live 3-OS GitHub Actions CI (`ubuntu-latest`, `macos-latest`, `windows-latest`), `./gdd release verify`, and `./gdd audit --all` before presenting Slices 4–6 for Rodney Willis's acceptance (without merging to `main`).
