# Remaining Work — Slice 4 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest`)

**Status:** Closed (`satisfied`, certified PASS round 1 by `gemini-4-neon-high`, `EVD-0023`).  
**Outcome (`O-3d12e5f4`):** Partially delivered — Slice 4 establishes `ro-surfaces` SHA-256 manifest ownership (`CON-06`) and cross-platform 3-OS GitHub Actions CI (`SC-0003`/`SC-0004`); the remaining `ro mcp` (`CON-02`) half of `O-3d12e5f4` is scoped to Slice 6 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-capability`).

## Non-Blocking Notes & Minor Findings (Carried / Recorded for Later Cleanup)

1. **`FIND-0006` (minor, non-blocking — `crates/ro-surfaces/src/manager.rs:136-282`):** `SurfaceManager::sync_selected` does not validate that `self.generator_version` and each `tpl.id` are non-empty during preflight before writing template files when constructed via `SurfaceManager::with_templates(root, "", templates)` (`SurfaceManager::new` is unaffected).
2. **`crates/ro-exec/src/windows_path.rs:299-316` (certifier note):** `expand_shim_vars` substitutes `%~dp0` before `%dp0%` and matches `%~dp0`/`%dp0%`/`%_prog%` case-sensitively.
3. **Controller exit-only test warning (`registry.json`):** `T-82d64a57` (`**/*.rs`) and `T-1e9658ba` (`crates/ro-store/**/*.rs`) record `group_exit` pass in GDD 32.1.3 (`Before you accept` prints the controller warning; individual test assertions were observed via direct `cargo test --offline --locked --workspace` runs and CI run `46886648709`).

## Follow-On Batch 2 Slices

- **Slice 5 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust`):** Offline `.ro/` core engine (`crates/ro-core`), `Clock` trait (`#[cfg(test)]` only), `SDEC-08` provenance/`Handoff`, `migrate-from-gdd`, and `ro` CLI (`crates/ro-cli`).
- **Slice 6 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-capability`):** Capability-scoped workspace-jailed MCP server (`crates/ro-mcp`) and pinned `gdd-v2` `32.1.3` migration/parity suite (`parity_32_1_3.rs`).
- **Batch 2 `release verify`:** Integration verification (`REL-2026-12-ro-core-stream-1-batch-2-slices-4-6`) and final 3-OS CI check before human acceptance and merge into `main`.
