# How to Test — Slice 5 (`GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust`)

**Goal:** `Ro-core-stream-1-rust-cutover: Core Rust Delivery Engine, Ergonomic ro CLI, and .gdd Importer` (`GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust`)  
**Outcome (`O-c4c044ec`):** The compiled `ro` binary executes the full Stream 1 offline delivery lifecycle on `.ro/`, enforces `SDEC-08` provenance and `code -> behavior -> outcome` traceability, and imports `.gdd/` repositories via `ro migrate-from-gdd`.

## 1. Run Offline Workspace Tests

```bash
cargo test --offline --locked --workspace
```

Targeted Slice 5 suites:

```bash
cargo test --offline --locked -p ro-core
cargo test --offline --locked -p ro-cli
```

Observed results in [ro-core-wt-s5](file:///Users/rodneywillis/development/ro-core-wt-s5) at clean commit `70c4b1a` / `8ab6eb3`:
- `ro-core` unit tests (`clock`): 1 passed
- `ro-core` integration tests (`ro_core_engine`): 13 passed (offline lifecycle, `SDEC-08` `planned | tracked-unplanned | emergency-hotfix | unlinked` + break-glass event + invalid provenance refusals, `DEL-*@vN` Handoff capability validation + symlink/backslash confinement via `ro_store::safe_fs`, `CON-01` & `CON-04` config pinning, separate-test-file `verifies:` anchor scanning, non-stale latest test/cert close gates, deterministic fail-closed `.gdd/` import including nested `.gdd/ideas/<ID>/idea.json` and `goal.json` `outcomes[]`)
- `ro-cli` unit tests (`args` & `acp`): 4 passed
- `ro-cli` end-to-end tests (`ro_cli_e2e`): 6 passed (all 25 Stream 1 commands in `TempDir` with Node.js removed from `PATH`, human + `--json` parity, strict per-command flag & `--<bool>=true|false` parsing, `--now` refusal with `test_clock_unavailable_in_release_build`, pinned-only `ro test run`/`ro certify run`/`ro run`, live POSIX PTY `Solo` confirmation + non-TTY/Regulated refusal, zero-shell env scrubbing & brief caps, deterministic `ro migrate-from-gdd`)
- Controller test registry gates (`RUN-20261202T163639Z-70c4b1aa`, revision 8, `dirty: false`): `T-82d6d2d9` (`**/*.rs`, 35 files) `PASS` and `T-1e9658ba` (`crates/ro-store/**/*.rs` + `./gdd surfaces check --json`) `PASS`.

## 2. Inspect CLI Help and `--now` Exclusion

```bash
cargo run --offline --locked -p ro-cli -- --help
cargo run --offline --locked -p ro-cli -- version --now 2026-01-01T00:00:00Z --json
```

Expected: lists all 25 Stream 1 commands (`init`, `status`, `next`, `repo`, `version`, `idea`, `plan`, `area`, `outcome`, `goal`, `work`, `behavior`, `decide`, `config`, `authority`, `evidence`, `finding`, `test`, `certify`, `audit`, `close`, `models`, `run`, `surfaces`, `migrate-from-gdd`) and rejects `--now` with `test_clock_unavailable_in_release_build`.

## 3. Bootstrap Isolation Check (`CON-0001`)

```bash
./gdd surfaces check --json
```

Expected: `ok: true`, `rendered: 71`, `drift: []`, `orphans: []`, `nested: []`.
