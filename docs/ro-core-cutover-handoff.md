# `ro-core` Rust Cutover Handoff (`DEL-02` — Idea to Satisfied Batch)

This document hands off `/Users/rodneywillis/development/ro-core` to a fresh coordinating session to drive the **`idea -> plan -> satisfied batch`** workflow for the native Rust `ro-core` cutover (`DEL-02`). All 6 upfront architectural/UX design choices were settled during bootstrap interview on `2026-12-01` and are recorded in Section 4 so planning can move directly from capture & evaluation into Concept, Workflows, Specifications, and advisor review.

---

## 1. Current Bootstrap State (Already Completed)

- **Repository:** `/Users/rodneywillis/development/ro-core` (local `main` branch, no GitHub remote attached yet).
- **Sibling Shared-Contracts Seed:** `/Users/rodneywillis/development/ro-suite` (`main` branch), hosting `crates/suite-contracts` (`0.1.0`, verified with `cargo test`).
- **GDD Version & Mode:** **GDD `32.1.3`** adopter repository (`./gdd repo --json` -> `"kind": "adopter"`), installed from `/Users/rodneywillis/development/gdd-v2/dist/GDD.zip` (built at `gdd-v2` commit `167f23834`).
- **Local Toolchain:** `rustc 1.100.0` (`0ef1bc386 2026-11-09`), `cargo 1.100.0` (`3acc79c0c 2026-11-05`).
- **Configured Model Ladders (`.gdd/models.json`, approved by `Rodney Willis`):**
  All 3 rungs (`agy`, `claude`, `grok`) verified reachable via `./gdd models resolve --role <role> --json`:
  - `tasker`: `gemini/gemini-4-hydrogen-low (low)` -> `claude/claude-haiku-5-5 (low)` -> `grok/grok-4.7 (low)`
  - `coder`: `gemini/gemini-4-neon-medium (medium)` -> `claude/claude-opus-5-5 (medium)` -> `grok/grok-4.7 (high)`
  - `planner`: `gemini/gemini-4-neon-high (high)` -> `claude/claude-opus-5-5 (medium)` -> `grok/grok-4.7 (high)`
  - `advisor`: `gemini/gemini-4-neon-high (high)` -> `claude/claude-opus-5-5 (high)` -> `grok/grok-4.7 (high)` (`rotate: [0, 1]`)
  - `certifier`: `gemini/gemini-4-neon-high (high)` -> `claude/claude-opus-5-5 (high)` -> `grok/grok-4.7 (high)` (`rotate: [0, 1]`)
- **Repository Certifier (`.git/gdd/certification.json`):** Configured with `--scope repository` (`reviewer: "models.json#certifier"`, `invoke: ".gdd-controller/scripts/certify.sh {brief} {workspace}"`).
- **Test Configuration (`.gdd/tests.json`):** Configured for `**/*.rs` with `command: "set -- {files}; cargo test"` and `results: "exit"`.
  - Add `--pre-verify-name` / crate-level fast checks (e.g. `cargo check`, `cargo clippy`, unit/integration suites) via `./gdd test configure` once `Cargo.toml` exists.
- **Clean Discovery Slate:** `.gdd/ideas/` and `.gdd/plans/` are intentionally empty so the new session owns discovery, planning, and execution from step 1.

---

## 2. Authoritative Read-Only Reference Inputs

Treat both sibling reference repositories as **read-only reference sources** during `ro-core` implementation:

### A. Architecture & Hardening Specs (`/Users/rodneywillis/development/ro-planning`, commit `5580228`)
- Deliverable definition: [`deliverables/DEL-02-ro-core-rust-cutover.md`](file:///Users/rodneywillis/development/ro-planning/deliverables/DEL-02-ro-core-rust-cutover.md)
- Target crate/component map (`CMP-01`–`CMP-06`): [`components/ro-core-components.md`](file:///Users/rodneywillis/development/ro-planning/components/ro-core-components.md)
- Hardening contracts (`CON-01`–`CON-06`): [`contracts/ro-core-hardening-contracts.md`](file:///Users/rodneywillis/development/ro-planning/contracts/ro-core-hardening-contracts.md)
- Eight mandatory hardening baselines (`SDEC-10`): [`architecture/ro-core-hardening-baseline.md`](file:///Users/rodneywillis/development/ro-planning/architecture/ro-core-hardening-baseline.md)
- Suite decisions (`SDEC-01`–`SDEC-10`): [`architecture/decisions.md`](file:///Users/rodneywillis/development/ro-planning/architecture/decisions.md)
- Area scope boundaries: [`boundaries/suite-boundaries.md`](file:///Users/rodneywillis/development/ro-planning/boundaries/suite-boundaries.md)
- Related open spike (out of Stream 1 scope): [`architecture/SDEC-09-release-branching-spike.md`](file:///Users/rodneywillis/development/ro-planning/architecture/SDEC-09-release-branching-spike.md)

### B. Behavioral Spec & Parity Oracle (`/Users/rodneywillis/development/gdd-v2`, `main` `167f23834`, GDD `32.1.3`)
- Canonical behavior specs (migration specification): `/Users/rodneywillis/development/gdd-v2/.gdd/behaviors/`
  - Includes recent pre-cutover ACP/sandbox hardening & spec amendments (`B-9eb0f797`, `B-bdadafc5`, `B-351761cb`, `B-ab69fbf3`) and the pre-cutover security slices landed in GDD `32.1.2` / `32.1.3`.
- Machine-readable schemas & CLI contract:
  - `/Users/rodneywillis/development/gdd-v2/.gdd-controller/schemas/`
  - `/Users/rodneywillis/development/gdd-v2/dist/release.json` (`contract` block)
- Validator/parity oracle: `/Users/rodneywillis/development/gdd-v2/.gdd-controller/validators/` (use for invariant & migration parity verification).

---

## 3. Non-Negotiable Bootstrap Isolation Rules (While GDD `32.1.3` Governs `ro-core`)

`ro-core` is currently governed by the bundled Node controller (`.gdd-controller/`, GDD `32.1.3`). Until the final self-hosting cutover replaces `.gdd-controller/`:

1. **Never overwrite repo-root GDD surfaces:** Keep `.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, `.github/prompts/`, `.github/agents/`, `.github/copilot-instructions.md`, `.github/workflows/gdd.yml`, `AGENTS.md`, `CLAUDE.md`, `gdd`, `gdd.cmd`, and `.gdd-controller/` intact. `./gdd surfaces check` must stay clean (`drift: []`).
2. **Keep `ro-core`'s own `/ro*` skill/command templates inside Rust crate assets** (e.g., `crates/ro-surfaces/templates/`), never rendered into the `ro-core` workspace root during bootstrap.
3. **Run all `ro` CLI, `.ro/` store, lock, archive, and surface integration tests inside `tempfile::TempDir`** (`CON-03`), never against live `/Users/rodneywillis/development/ro-core/.gdd/` or root `.claude/`/`.codex/`/`.agents/` files.
4. **Separate the two CLIs clearly:** `./gdd <cmd>` executes the `32.1.3` governance controller; `cargo run -p ro-cli -- <cmd>` (or built `ro` binary) executes the Rust binary under development.
5. **Respect `gdd-v2`'s Node dependency rule as a reference only:** Zero-dependency Node ESM applies to `gdd-v2`; `ro-core` is standalone Rust (`SDEC-07`) with explicit crate dependencies (`suite-contracts`, `zip`, `rusqlite`, `tempfile`, `serde`, `serde_json`, `sha2`, `ed25519-dalek`, etc.) and zero Node.js runtime dependency when running `ro`.

---

## 4. Settled Architectural & Scope Decisions (Confirmed by Rodney Willis on 2026-12-01)

Do **not** re-open these 6 decisions during idea evaluation or planning; treat them as binding technical/experience requirements:

1. **Canonical state directory (`.ro/` + `ro migrate-from-gdd`):**
   - `ro-core` natively owns **`.ro/`** inside managed repositories (avoiding any collision with `.gdd/` during bootstrap & cutover).
   - Provide an explicit one-time migration/import command (`ro migrate-from-gdd`) that imports existing `.gdd/` state (behaviors, outcomes, plans, goals, ideas, models/tests/envelope configs, events) into `.ro/` safely and deterministically.
2. **Stream 1 command/feature scope (Self-Hosting MVP + `CON-01`..`CON-06`):**
   - Build the foundation hardening crates (`ro-store`, `ro-authority`, `ro-exec`, `ro-surfaces` + Windows/POSIX CI) plus the core Rust engine, CLI (`ro`), and MCP server (`ro-mcp`) commands required to dogfood `ro-core` on itself end-to-end:
     - `init`, `status`, `next`, `repo` / `version`
     - `idea`, `plan`, `outcome`, `goal` (including `SDEC-08` provenance `planned | tracked-unplanned | emergency-hotfix | unlinked` & Deliverable Handoff intake)
     - `work`, `behavior` (`code -> behavior -> outcome` traceability & source-anchor verification), `evidence`, `finding`, `test` (registry + runner + pre-verify checks), `certify`, `audit` / `close`
     - `models`, `run` (multi-rung execution & ACP/harness launchers), `surfaces`, `mcp`, and `migrate-from-gdd`.
   - **Explicitly deferred to later streams:** `release` / `SDEC-09` configurable branch/feature-flag governance (still open research), `usage` / `prices` cost ledger, and `.gdd-app` web UI parity.
3. **`CON-01` Local Approval UX (Signed Ed25519 + Optional Solo TTY Prompt):**
   - Implement signed **Ed25519** person tokens (passphrase-encrypted local key and/or OS keychain / Touch ID integration hook) bound to `action_digest`, plus `SuiteSessionToken` enum readiness for `ro-suite`.
   - In **`Solo` mode**, also permit direct `/dev/tty` / `CONIN$` interactive TTY confirmation (`y/N` bound to `action_digest`) when invoked interactively by the human, while refusing non-TTY/agent-piped shells cleanly.
   - In **`Regulated` mode**, strictly reject TTY-only approval and require cryptographic person-signed or `ro-suite` session-signed confirmation tokens + `approved_by != actor` / Four-Eyes SoD.
4. **Shared Contract Crate Seam (`/Users/rodneywillis/development/ro-suite`):**
   - `/Users/rodneywillis/development/ro-suite` is already seeded with `crates/suite-contracts`.
   - Populate shared `CON-01` (`approval`), `CON-02` (`mcp`), and `SDEC-08` (`handoff`, `provenance`) contract types in `/Users/rodneywillis/development/ro-suite/crates/suite-contracts` (referenced initially via local path `../ro-suite/crates/suite-contracts`, then pinned via Git rev/tag once `rowillis/ro-suite` is pushed to GitHub before live CI in Slice 4).
5. **CLI & JSON Output Compatibility Bar:**
   - Design a **clean, ergonomic `ro` CLI & JSON output** from day one rather than replicating legacy `gdd-v2` CLI flag quirks bug-for-bug.
   - Maintain strict **conceptual, gate-invariant, schema-integrity, and `code -> behavior -> outcome` traceability parity** with `gdd-v2` `32.1.3` behaviors (verified via fixture/invariant tests + `ro migrate-from-gdd` round-trip tests importing real `gdd-v2` records into `.ro/`).
6. **Two-Checkpoint Execution Cadence & GitHub CI Timing:**
   - **Checkpoint 1 (`plan approve`):** Capture & evaluate the idea, draft and specify the 6-slice Stream 1 plan (`Concept`, `Workflows` with Mermaid diagrams, `Specifications`), run independent `advisor` review, fix readiness findings, and **pause for human `plan approve --approved-by "Rodney Willis"`**.
   - **Checkpoint 2 (Mid-Batch Architecture Review + GitHub Repo Push before Slice 4):** Emit & execute **Batch 1 (Slices 1–3: `ro-store`, `ro-authority`, `ro-exec`)** to `certified`/`closed`. Pause briefly for Rodney's architecture check and to push `rowillis/ro-suite` + `rowillis/ro-core` to GitHub (updating `suite-contracts` from path dep to pinned Git dep if needed) so **Batch 2 (Slices 4–6)** can exercise real `windows-latest` GitHub Actions CI (`CON-06`) live.

---

## 5. Recommended 6-Slice Cutover Stream Plan (`Stream 1 — Self-Hosting MVP & Hardening Baseline`)

Target Cargo workspace layout:
- `../ro-suite/crates/suite-contracts` *(shared `CON-01`, `CON-02`, `SDEC-08` schemas)*
- `crates/ro-store` (`CMP-04`, `CON-05`)
- `crates/ro-authority` (`CMP-02`, `CON-01`)
- `crates/ro-exec` (`CMP-01`, `CON-03`, `CON-04`)
- `crates/ro-surfaces` (`CMP-05`, `CON-06`)
- `crates/ro-core` *(domain engine: `.ro/` state machine, goals/plans/ideas/outcomes/behaviors/work/evidence/findings/test-registry/audit & `gdd -> ro` importer)*
- `crates/ro-mcp` (`CMP-03`, `CON-02`)
- `crates/ro-cli` *(binary `ro`)*
- `.github/workflows/ci.yml` + `tests/windows_fs/` (`CMP-06`, `CON-06`)

| Batch | Slice | Components & Contracts | Deliverable Scope |
| --- | --- | --- | --- |
| **Batch 1** | **Slice 1** | `suite-contracts`, `CMP-04` (`ro-store`), `CON-05` | Cargo workspace skeleton, `suite-contracts` (`CON-01`, `CON-02`, `SDEC-08` core types), OS `flock`/`LockFileEx` FD locks, `fsync` atomic state writers, atomic event appends, SQLite WAL `ro-index`, and strict `zip` validator/unpacker (`content_digest`, traversal/symlink/`.git/`/case-collision rejections). |
| **Batch 1** | **Slice 2** | `CMP-02` (`ro-authority`), `CON-01` | Out-of-band human approval & authority verifier: Ed25519 person-signed tokens, Solo-mode `/dev/tty`/`CONIN$` confirmation, `Regulated`-mode cryptographic/session-only enforcement, `approved_by != actor`, `Solo`/`Regulated` SoD, and immutable `ApprovalReceipt` audit log. |
| **Batch 1** | **Slice 3** | `CMP-01` (`ro-exec`), `CON-03`, `CON-04` | Zero-shell `Command::new(exe).args(argv)` runner with structured placeholder binding, `env_clear()` child env allowlist, Windows relative-`PATH` rejection and `.cmd`/`.bat` resolution, digest-pinned execution configs (`tests`, `models`, `certification`), HTTPS-or-loopback endpoint probe guard + size caps, `tempfile` (`0700`/`0600`), and uniform read-only rung harness allowlist. |
| **Batch 2** | **Slice 4** | `CMP-05` (`ro-surfaces`), `CMP-06`, `CON-06` | Manifest-owned SHA-256 surface generator/checker (`crates/ro-surfaces/templates/` tested in `TempDir`) plus cross-platform CI matrix (`.github/workflows/ci.yml` on `ubuntu-latest`, `macos-latest`, `windows-latest`) and `tests/windows_fs/` (NTFS junctions/symlinks, reparse points, paths with spaces/`#`/`%`, case collisions). *(Pin `suite-contracts` Git dep if `ro-suite` pushed.)* |
| **Batch 2** | **Slice 5** | `ro-core`, `ro-cli`, `CON-01`–`CON-05` | Clean, ergonomic `ro` CLI & engine: `.ro/` lifecycle (`init`, `status`, `next`, `idea`, `plan`, `outcome`, `goal` with `SDEC-08` provenance & Handoff intake, `work`, `behavior` `code -> behavior -> outcome` traceability + anchor checks, `evidence`, `finding`, `test` registry + runner, `certify`, `audit`/`close`, `models`, `run`), `#[cfg(test)]`-only synthetic clock (`OPUS-SEC-03`), and `ro migrate-from-gdd`. |
| **Batch 2** | **Slice 6** | `CMP-03` (`ro-mcp`), `CON-02` & Migration Parity | Capability-scoped MCP server (read tools + staged diff/confirm-token mutators, zero shell execution, workspace-jailed I/O) and `gdd-v2` `32.1.3` `.gdd/behaviors/` invariant + `.gdd -> .ro` migration round-trip test suite proving self-hosting readiness. |

---

## 6. Execution Reminders for This Repository

- Configure more specific pre-verify/test rules in `.gdd/tests.json` as crates land (without losing `**/*.rs` coverage).
- Run fast deterministic checks (`git status --short`, `./gdd surfaces check --json`, `validate.mjs --ci --all --allow-empty`, `cargo test`) before dispatching `advisor` or `certify run`.
- Make **no commits** between `certify run` PASS and `goal close`.
- Remember: `CON-01`–`CON-06` constraints belong in the stream plan's `### Technical requirements` and carry over into emitted goal `--constraint`s.

---

## 7. Copy-Paste Prompt to Launch in the New `ro-core` Session

> Read `docs/ro-core-cutover-handoff.md` and inspect `./gdd status`, `./gdd repo --json`, `./gdd models resolve --role planner --json`, `/Users/rodneywillis/development/ro-suite`, and the referenced specs in `/Users/rodneywillis/development/ro-planning` (`DEL-02`, `CMP-01`–`CMP-06`, `CON-01`–`CON-06`, `SDEC-01`–`SDEC-10`) and `/Users/rodneywillis/development/gdd-v2` (`32.1.3` `.gdd/behaviors/` and `.gdd-controller/schemas/`).
>
> All 6 design choices in Section 4 of the handoff doc are settled (native `.ro/` + `ro migrate-from-gdd`, Self-Hosting MVP + `CON-01`..`CON-06`, Ed25519 signed tokens + Solo TTY prompt, `/Users/rodneywillis/development/ro-suite` `suite-contracts` crate seam, clean ergonomic `ro` CLI/JSON parity, and 2-checkpoint cadence splitting Batch 1 Slices 1–3 from Batch 2 Slices 4–6).
>
> Execute Checkpoint 1 now: capture the `DEL-02` Rust cutover idea in `.gdd/`, evaluate it against the specs, peel the 6-slice Stream 1 plan, author **Concept**, **Workflows** (with Mermaid architecture, workflow, sequence, and state diagrams), and **Specifications** (`./gdd plan specify`), run independent `advisor` review (`./gdd run --role advisor --plan ...`), resolve any advisor readiness findings, and then present the reviewed plan for my `plan approve --approved-by "Rodney Willis"` before emitting Batch 1 (Slices 1–3).
