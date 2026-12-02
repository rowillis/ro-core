# How to Test — Slice 6 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-capability`)

**Goal:** `Ro-core-stream-1-rust-cutover: Capability-Scoped MCP Server and gdd-v2 32.1.3 Migration/Parity Suite` (`GOAL-2026-12-ro-core-stream-1-rust-cutover-capability`)  
**Outcomes:**  
- `O-3d12e5f4`: `ro mcp` enforces a static 15-tool capability allowlist with workspace-jailed I/O (`O_NOFOLLOW` / `FILE_FLAG_OPEN_REPARSE_POINT`) and `#[cfg(test)]`-only clock injection (`CON-02`).  
- `O-c4c044ec`: Automated `parity_32_1_3` suite verifies vendored `gdd-v2` `32.1.3` `.gdd -> .ro` migration, gate invariants, real `ro run` ACP v1 stdio lifecycle + `ReadOnlyGate`, brief caps, clock refusal + `FixedClock` isolation, and `CON-01`–`CON-04` parity with Node.js removed from `PATH`.

## 1. Build Binaries & Run Offline Workspace Tests

```bash
cargo build --offline --locked --bin ro --bin ro-mcp --bin acp_stub_agent
cargo test --offline --locked --workspace
```

Targeted Slice 6 suites:

```bash
cargo test --offline --locked -p ro-mcp
cargo test --offline --locked -p ro-integration-tests --test parity_32_1_3
```

Observed results in [ro-core-wt-s6](file:///Users/rodneywillis/development/ro-core-wt-s6) at clean commit `b2c1673` / `1f676a2`:
- `ro-mcp` integration tests (`ro_mcp_con02`): 6 passed (static 15-tool allowlist & shell-tool rejection `tool_not_allowlisted`, unpinned `--certification-config` rejection `unpinned_config_path_forbidden`, workspace path jail rejecting traversal `behavior_id`, out-of-workspace symlinked `.ro/behaviors/*.json` and `.ro/goals/*/detail.json` across staged mutation tools `path_outside_workspace`, direct read-tool JSON responses, staged diff envelopes requiring `CON-01` `approved_by != actor`, compiled `ro-mcp --now` and JSON-RPC synthetic `now`/`clock` refusal `test_clock_unavailable_in_release_build`).
- `ro-integration-tests` (`parity_32_1_3`): 6 passed (vendored `gdd-v2-167f238` offline `.gdd -> .ro` migration round-trip & `migration_source_invalid` negative fixture, `status`/`next`/`audit`/anchor/overlap/test/certify/`CON-01` close and accept gates, real `ro run` ACP v1 stdio lifecycle against compiled `acp_stub_agent` + `session/request_permission` plan/reject-all via `ReadOnlyGate`, `6 KiB`/`64 KiB` brief caps, `--now` refusal, `fixed_clock_strictly_gated_to_cfg_test_and_integration_tests` source placement scan across production crates, and `CON-01`–`CON-04` parity).
- `ro-cli` unit tests (`args` & `acp`): 5 passed (including `RungProtocol` closed parsing & `handle_acp_request_permission` plan/reject-all); `ro_cli_e2e`: 7 passed.
- Controller test registry gates (`RUN-20261202T180306Z-421fd4bd`, revision 6, `dirty: false`): `T-a464286a` (`**/*.rs`, 44 files) `PASS` (`EVD-0021`) and `T-1e9658ba` (`crates/ro-store/**/*.rs` + `./gdd surfaces check --json`, `RUN-20261202T171535Z-88d1934f`, `EVD-0003`) `PASS`.

## 2. Inspect `ro mcp` Manifest & `--now` Refusal

```bash
cargo run --offline --locked -p ro-mcp -- --help
cargo run --offline --locked -p ro-cli -- mcp manifest --json
cargo run --offline --locked -p ro-mcp -- --workspace . --now 2026-01-01T00:00:00Z
```

Expected: `ro mcp manifest --json` lists the 15 static tools (9 `ReadOnly`, 6 `StagedMutation`); `--now` fails closed with `test_clock_unavailable_in_release_build`.

## 3. Bootstrap Isolation Check (`CON-0001`)

```bash
./gdd surfaces check --json
```

Expected: `ok: true`, `rendered: 71`, `drift: []`, `orphans: []`, `nested: []`.
