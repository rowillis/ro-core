# `ro-core` Rust Cutover Handoff (`DEL-02` — Idea to Satisfied Batch)

This document hands off `/Users/rodneywillis/development/ro-core` to a fresh coordinating session to drive the **`idea -> plan -> satisfied batch`** workflow for the native Rust `ro-core` cutover (`DEL-02`).

---

## 1. Current Bootstrap State (Already Completed)

- **Repository:** `/Users/rodneywillis/development/ro-core` (local `main` branch, no GitHub remote attached yet).
- **GDD Version & Mode:** **GDD `32.1.3`** adopter repository (`./gdd repo --json` -> `"kind": "adopter"`), installed from `/Users/rodneywillis/development/gdd-v2/dist/GDD.zip` (built at `gdd-v2` commit `167f23834`).
- **Local Toolchain:** `rustc 1.100.0` (`0ef1bc386 2026-11-09`), `cargo 1.100.0` (`3acc79c0c 2026-11-05`).
- **Configured Model Ladders (`.gdd/models.json`, approved by `Rodney Willis`):**
  All 3 rungs (`agy`, `claude`, `grok`) verified reachable via `./gdd models resolve --role <role> --json`:
  - `tasker`: `gemini/gemini-4-hydrogen-low (low)` -> `claude/claude-haiku-5-5 (low)` -> `grok/grok-4.6 (low)`
  - `coder`: `gemini/gemini-4-neon-medium (medium)` -> `claude/claude-opus-5-5 (medium)` -> `grok/grok-4.6 (high)`
  - `planner`: `gemini/gemini-4-neon-medium (medium)` -> `claude/claude-opus-5-5 (medium)` -> `grok/grok-4.6 (high)`
  - `advisor`: `gemini/gemini-4-neon-high (high)` -> `claude/claude-opus-5-5 (high)` -> `grok/grok-4.6 (high)` (`rotate: [0, 1]`)
  - `certifier`: `gemini/gemini-4-neon-high (high)` -> `claude/claude-opus-5-5 (high)` -> `grok/grok-4.6 (high)` (`rotate: [0, 1]`)
- **Repository Certifier (`.git/gdd/certification.json`):** Configured with `--scope repository` (`reviewer: "models.json#certifier"`, `invoke: ".gdd-controller/scripts/certify.sh {brief} {workspace}"`).
- **Test Configuration (`.gdd/tests.json`):** Configured for `**/*.rs` with `command: "set -- {files}; cargo test"` and `results: "exit"`.
  - Add `--pre-verify-name` / crate-level fast checks (e.g. `cargo check`, `cargo clippy`, unit/integration suites) via `./gdd test configure` once `Cargo.toml` exists.
- **No Idea or Plan Captured Yet:** `.gdd/ideas/` and `.gdd/plans/` are intentionally empty so the new session owns discovery, planning, and execution from step 1.

---

## 2. Authoritative Read-Only Reference Inputs

Treat both sibling repositories as **read-only reference sources** during `ro-core` implementation:

### A. Architecture & Hardening Specs (`/Users/rodneywillis/development/ro-planning`, commit `5580228`)
- Deliverable definition: [`deliverables/DEL-02-ro-core-rust-cutover.md`](file:///Users/rodneywillis/development/ro-planning/deliverables/DEL-02-ro-core-rust-cutover.md)
- Target crate/component map (`CMP-01`–`CMP-06`): [`components/ro-core-components.md`](file:///Users/rodneywillis/development/ro-planning/components/ro-core-components.md)
- Hardening contracts (`CON-01`–`CON-06`): [`contracts/ro-core-hardening-contracts.md`](file:///Users/rodneywillis/development/ro-planning/contracts/ro-core-hardening-contracts.md)
- Eight mandatory hardening baselines (`SDEC-10`): [`architecture/ro-core-hardening-baseline.md`](file:///Users/rodneywillis/development/ro-planning/architecture/ro-core-hardening-baseline.md)
- Suite decisions (`SDEC-01`–`SDEC-10`): [`architecture/decisions.md`](file:///Users/rodneywillis/development/ro-planning/architecture/decisions.md)
- Area scope boundaries: [`boundaries/suite-boundaries.md`](file:///Users/rodneywillis/development/ro-planning/boundaries/suite-boundaries.md)
- Related open spike (out of initial cutover scope unless settled): [`architecture/SDEC-09-release-branching-spike.md`](file:///Users/rodneywillis/development/ro-planning/architecture/SDEC-09-release-branching-spike.md)

### B. Behavioral Spec & Parity Oracle (`/Users/rodneywillis/development/gdd-v2`, `main` `167f23834`, GDD `32.1.3`)
- Canonical behavior specs (migration specification): `/Users/rodneywillis/development/gdd-v2/.gdd/behaviors/`
  - Includes recent pre-cutover ACP/sandbox hardening & spec amendments (`B-9eb0f797`, `B-bdadafc5`, `B-351761cb`, `B-ab69fbf3`) and the pre-cutover security slices landed in GDD `32.1.2` / `32.1.3`.
- Machine-readable schemas & CLI contract:
  - `/Users/rodneywillis/development/gdd-v2/.gdd-controller/schemas/`
  - `/Users/rodneywillis/development/gdd-v2/dist/release.json` (`contract` block)
- Validator/parity oracle: `/Users/rodneywillis/development/gdd-v2/.gdd-controller/validators/` (use for fixture & behavior parity checks).

---

## 3. Non-Negotiable Bootstrap Isolation Rules (While GDD `32.1.3` Governs `ro-core`)

`ro-core` is currently governed by the bundled Node controller (`.gdd-controller/`, GDD `32.1.3`). Until the final self-hosting cutover replaces `.gdd-controller/`:

1. **Never overwrite repo-root GDD surfaces:** Keep `.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, `.github/prompts/`, `.github/agents/`, `.github/copilot-instructions.md`, `.github/workflows/gdd.yml`, `AGENTS.md`, `CLAUDE.md`, `gdd`, `gdd.cmd`, and `.gdd-controller/` intact. `./gdd surfaces check` must stay clean (`drift: []`).
2. **Keep `ro-core`'s own `/ro*` skill/command templates inside Rust crate assets** (e.g., `crates/ro-surfaces/templates/`), never rendered into the `ro-core` workspace root during bootstrap.
3. **Run all `ro` CLI, filesystem, lock, archive, and surface integration tests inside `tempfile::TempDir`** (`CON-03`), never against the live `/Users/rodneywillis/development/ro-core/.gdd/` directory.
4. **Separate the two CLIs clearly:** `./gdd <cmd>` executes the `32.1.3` governance controller; `cargo run -p ro-cli -- <cmd>` (or built `ro` binary) executes the Rust binary under development.
5. **Respect `gdd-v2`'s Node dependency rule as a reference only:** Zero-dependency Node ESM applies to `gdd-v2`; `ro-core` is standalone Rust (`SDEC-07`) with explicit crate dependencies (`zip`, `rusqlite`, `tempfile`, `serde`, `serde_json`, `sha2`, etc.) and zero Node.js runtime dependency when running `ro`.

---

## 4. Recommended Cutover Stream Plan (`Stream 1 — Foundation, SDEC-10 Hardening & Core Delivery Parity`)

Target workspace layout (matching `ro-planning/components/ro-core-components.md`):
- `crates/ro-contracts` *(local crate mirroring future `ro-suite/crates/suite-contracts` types until `DEL-01` publishes a pinned crate)*
- `crates/ro-store` (`CMP-04`, `CON-05`)
- `crates/ro-authority` (`CMP-02`, `CON-01`)
- `crates/ro-exec` (`CMP-01`, `CON-03`, `CON-04`)
- `crates/ro-surfaces` (`CMP-05`, `CON-06`)
- `crates/ro-core` *(domain model, behavior/outcome/goal/plan/work/evidence/finding/test-registry/audit state machine)*
- `crates/ro-mcp` (`CMP-03`, `CON-02`)
- `crates/ro-cli` *(binary `ro`)*
- `.github/workflows/ci.yml` + `tests/windows_fs/` (`CMP-06`, `CON-06`)

Suggested slice breakdown (6 cohesive slices for one `idea -> stream plan -> batch`):

| Slice | Components & Contracts | Deliverable Scope |
| --- | --- | --- |
| **Slice 1** | `ro-contracts`, `CMP-04` (`ro-store`), `CON-05` | Cargo workspace skeleton, core schemas/enums (`SDEC-08` goal provenance, behaviors, outcomes, events), OS `flock`/`LockFileEx` FD locks, `fsync` atomic state writers, atomic event appends, SQLite WAL `ro-index`, and strict `zip` validator/unpacker (`content_digest`, path traversal, symlink, `.git/`, case-collision rejections). |
| **Slice 2** | `CMP-02` (`ro-authority`), `CON-01` | Out-of-band human approval & authority verifier: interactive TTY confirmation, person-held signed tokens, `ro-suite` session-signed confirm tokens, `approved_by != actor`, `Solo / Small-Team` vs `Regulated / Enterprise` SoD, immutable `ApprovalReceipt` audit log. |
| **Slice 3** | `CMP-01` (`ro-exec`), `CON-03`, `CON-04` | Zero-shell `Command::new(exe).args(argv)` runner with structured placeholder binding, `env_clear()` child env allowlist, Windows relative-`PATH` rejection and `.cmd`/`.bat` resolution, digest-pinned execution configs (`tests`, `models`, `certification`), HTTPS-or-loopback endpoint probe guard + size caps, `tempfile` (`0700`/`0600`), and uniform read-only rung harness allowlist. |
| **Slice 4** | `CMP-05` (`ro-surfaces`), `CMP-06`, `CON-06` | Manifest-owned SHA-256 surface generator/checker (`crates/ro-surfaces/templates/` for `/ro*` surfaces tested in `TempDir`) plus cross-platform CI matrix (`.github/workflows/ci.yml` targeting `ubuntu-latest`, `macos-latest`, `windows-latest`) and `tests/windows_fs/` (NTFS junctions/symlinks, reparse points, paths with spaces/`#`/`%`, case collisions). |
| **Slice 5** | `ro-core`, `ro-cli`, `CON-01`–`CON-05` | Native Rust `ro` CLI & engine: `init`, `status`, `next`, `idea`, `plan`, `outcome`, `goal` (including `SDEC-08` provenance `planned \| tracked-unplanned \| emergency-hotfix \| unlinked` & Deliverable Handoff intake validation), `work`, `behavior` (`code -> behavior -> outcome` traceability + anchor checks), `evidence`, `finding`, `test` registry, `audit`/`close`, and `#[cfg(test)]`-only synthetic clock (`OPUS-SEC-03`). |
| **Slice 6** | `CMP-03` (`ro-mcp`), `CON-02` & Parity Suite | Capability-scoped MCP server (read tools + staged diff/confirm-token mutators, zero shell execution, workspace-jailed I/O) and automated `gdd-v2` `32.1.3` schema/behavior parity suite proving `ro-core` is ready for self-hosting cutover. |

> **Keep out of Stream 1 (follow-on streams):** `.gdd-app` web UI parity, `SDEC-09` configurable release/branching strategies & feature flags (`arch-spec` still open), GitHub/Jira/ADO live webhooks, and live cutover replacing `ro-core`'s own `.gdd-controller/`.

---

## 5. Three Upfront Confirmations to Lock Before `plan approve`

Even though `ro-planning` is detailed, confirm these three concrete decisions with Rodney before approving the stream plan (`plan approve --approved-by "Rodney Willis"`):

1. **Canonical state directory name:** `.ro/` natively with `.gdd/` compatibility import/fallback, or keep `.gdd/` directly for `gdd-v2` parity and `DEL-02` transition? (`ro-planning` mentions `.ro/.gdd` in `CMP-04` and `.gdd` in `CON-05`.)
2. **Schema crate seam before `ro-suite` exists:** Keep contract structs isolated in local `crates/ro-contracts` with matching `serde` schemas so switching to pinned `ro-suite/crates/suite-contracts` later is a clean dependency swap.
3. **Stream 1 boundary & pacing mode:** Confirm whether `DEL-02` runs cleanly in **1–2 batched checkpoints** (e.g., Checkpoint A: plan advisor review + human `plan approve`; Checkpoint B: mid-batch check after Slices 1–3 foundation crates pass before building `ro-cli` & `ro-mcp` in Slices 4–6 — or continuous execution once `plan approve` is granted).

---

## 6. Recommended Execution Sequence & Candid Batch-Pacing Note

Follow `/ro-idea` -> `/ro-plan` -> `/ro-goal` -> `/ro-run` inside `/Users/rodneywillis/development/ro-core`:

1. **Capture & evaluate the idea:** Run `./gdd idea capture ...` and `./gdd idea evaluate ...` referencing `DEL-02`, `CON-01`–`CON-06`, `SDEC-01`–`SDEC-10`, and `gdd-v2` `32.1.3`.
2. **Peel and draft the stream plan:** Run `./gdd idea to-plan ...`, draft **Concept** and **Workflows** (including Mermaid architecture, workflow, sequence, and state diagrams), stop for quick user confirmation on the 3 questions in Section 5, then run `./gdd plan specify` with testable acceptance criteria, `### Input forms`, `### Behavior delta`, and `### Technical requirements`.
3. **Advisor review & human plan approval:** Dispatch `./gdd run --role advisor --plan <plan-file>`, resolve any readiness findings, then request human `./gdd plan approve --plan <plan-file> --approved-by "Rodney Willis"`.
4. **Emit & execute slices cleanly:** Before writing code in any slice, consider adding/refining a `gdd behavior` or test-registry configuration as the Rust crates take shape, run deterministic checks before every `certify run`, keep commits clean (`dirty: false`), and never commit between `certify run` PASS and `goal close`.

### Why Pacing Checkpoints Are Recommended Over One Blind 6-Slice Autopilot Run

Executing all 6 slices end-to-end in a single uninterrupted session is technically possible under GDD, **but not recommended without at least one mid-stream checkpoint**:
- **Architectural lock-in:** Slices 1–3 establish core traits for `ro-store` (`CON-05`), `ro-authority` (`CON-01`), and `ro-exec` (`CON-03`/`CON-04`). A structural mismatch spotted only in Slice 5 (`ro-cli`) or Slice 6 (`ro-mcp`) forces expensive rework across multiple closed goals.
- **No live Windows runner until GitHub remote + CI exist:** Without a `rowillis/ro-core` GitHub repo pushed, Slice 4's `windows-latest` matrix checks can validate workflow YAML + POSIX unit tests locally, while live NTFS verification on `windows-latest` will need a push/PR run.
- **Cost & certification duration:** Across 6 goals on `gemini-4-neon-medium/high` + rotating `claude-opus-5-5` certifiers, 6 full build/test/certification loops can easily consume several hours and trigger session continuation boundaries.
- **Recommended rhythm:**
  1. Run **Idea -> Advisor-reviewed Stream Plan -> Human `plan approve`** first.
  2. Emit and run **Batch 1 (Slices 1–3: `ro-store`, `ro-authority`, `ro-exec`)** to `satisfied`.
  3. Pause briefly for human/architecture inspection of the foundation crates (and confirm `.ro/` vs `.gdd/` + live GitHub remote creation if ready for `windows-latest` CI), then run **Batch 2 (Slices 4–6: `ro-surfaces` + CI, `ro-cli`, `ro-mcp` + parity)** to `satisfied`.

---

## 7. Copy-Paste Prompt to Launch in the New `ro-core` Session

> Read `docs/ro-core-cutover-handoff.md` and inspect `./gdd status`, `./gdd repo --json`, `./gdd models resolve --role coder --json`, plus the referenced specs in `/Users/rodneywillis/development/ro-planning` (`deliverables/DEL-02-ro-core-rust-cutover.md`, `components/ro-core-components.md`, `contracts/ro-core-hardening-contracts.md`, `architecture/ro-core-hardening-baseline.md`, `architecture/decisions.md`) and behavior/schema specs in `/Users/rodneywillis/development/gdd-v2` (`32.1.3`).
>
> Capture the first `DEL-02` Rust cutover idea in `.gdd/`, evaluate it against both reference repos, peel a 6-slice stream plan (`Stream 1`), draft Concept + Workflows (with Mermaid diagrams), and confirm the 3 open design choices (`.ro/` vs `.gdd/`, local `crates/ro-contracts` seam, and 2-batch vs single-batch pacing) with me before specifying and running advisor review + `plan approve`.
