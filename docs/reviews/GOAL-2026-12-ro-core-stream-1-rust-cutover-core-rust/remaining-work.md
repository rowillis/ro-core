# Remaining Work — Slice 5 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust`)

**Status:** Closed (`satisfied`, certified PASS round 1 by `gemini-4-neon-high`, `EVD-0033`).  
**Outcome (`O-c4c044ec`):** `ro-core` and `ro-cli` deliver the standalone offline `.ro/` engine, `ro` binary, `SDEC-08` provenance/`Handoff` intake, traceability, and `.gdd/` importer; Slice 6 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-capability`) completes the pinned `gdd-v2` `32.1.3` parity test suite (`parity_32_1_3.rs`) and `ro mcp` (`ro-mcp`).

## Non-Blocking Minor Findings Recorded During Certification

1. **`FIND-0014` (`crates/ro-core/src/engine.rs:650-734`, `crates/ro-exec/src/config_pin.rs:142`):** `RoEngine` `detail.json` mutators read-modify-write without holding `self.store.lock_exclusive(...)` across the full read+write cycle, and `ConfigPinStore::save_to_file` uses non-atomic `std::fs::write` rather than `atomic_write_json`.
2. **`FIND-0015` (`crates/ro-core/src/engine.rs:518-591`):** `goal_create` does not refuse an already-existing `goal_id` and overwrites `goal.json` / resets `detail.json`.
3. **`FIND-0016` (`crates/ro-core/src/migrate.rs:717-741`):** `stage_goals` treats GDD `32.1.3` `success_criterion` status `"verified"` as `satisfied: false` and only applies `goal.json`'s canonical `status` if a `"goal"` node exists in `graph.json`.
4. **`FIND-0017` (`crates/ro-core/src/traceability.rs:126-143`):** `path_matches_pattern` returns `false` for recursive suffix globs such as `**/*.rs`.
5. **`FIND-0018` (`crates/ro-cli/src/commands.rs:250`, `crates/ro-cli/src/acp.rs:333`):** `area add` lowercases its human stdout line, and `execute_acp_run` silently falls back to a different harness rung when the requested `--harness` is absent for `--role`.
6. **`FIND-0019` (`crates/ro-cli/src/commands.rs:1254-1303`, `1345-1394`):** `ro test run` and `ro certify run` return exit code `0` (`"ok": true`) even when the pinned test or certification subprocess exits non-zero (`passed: false` / `verdict: "fail"`).
7. **Controller exit-only test warning (`registry.json`):** `T-82d6d2d9` and `T-1e9658ba` record exit-code-only pass under GDD `32.1.3` (`Before you accept` surfaces the warning); per-test counts were observed directly via `cargo test --offline --locked --workspace`.

## Next in Batch 2

- **Slice 6 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-capability`):** Implement `crates/ro-mcp` and `crates/ro-integration-tests/tests/parity_32_1_3.rs` against the vendored `gdd-v2` `32.1.3` fixture subset (`167f238`), then verify the full 6-slice workspace via `release verify` and live 3-OS GitHub Actions CI before Batch 2 human acceptance.
