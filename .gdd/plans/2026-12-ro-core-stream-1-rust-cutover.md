Plan: Ro-core-stream-1-rust-cutover
===============================================================================

> Status: Specifying
> Idea: IDEA-2026-12-del-02-ro-core-rust-cutover
> Created: 2026-12-02
> Approved-by: Rodney Willis
> Approved: 2026-12-02T05:07:04.279Z v1 sha256:5153e1dcc3a63694e71d188f48ae4ef745ccec6325a8b0be714f5c99186f3dce
> Goals: GOAL-2026-12-ro-core-stream-1-rust-cutover-shared, GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of, GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell, GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest, GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust, GOAL-2026-12-ro-core-stream-1-rust-cutover-capability
> Goal: GOAL-2026-12-ro-core-stream-1-rust-cutover-shared, GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of, GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell, GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest, GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust, GOAL-2026-12-ro-core-stream-1-rust-cutover-capability
> Slice 1: emitted GOAL-2026-12-ro-core-stream-1-rust-cutover-shared
> Slice 2: emitted GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of
> Slice 3: emitted GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell
> Slice 4: emitted GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest
> Slice 5: emitted GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust
> Slice 6: emitted GOAL-2026-12-ro-core-stream-1-rust-cutover-capability

## Concept

Stream 1 delivers the standalone, offline-capable, zero-Node.js Rust **`ro-core`** engine (`ro` CLI and `ro-mcp` MCP server) for deliverable `DEL-02` (`ro-core` Rust Cutover & Security/Reliability Hardening), natively designing out all eight `SDEC-10` audited security and reliability failure classes (`OPUS-SEC-01/02/03/04/06/07a/09/10/12/13`, `OPUS-COV-03/04/05/06/08`, `AGY-SEC-01/02/03/04`) rather than porting Node.js workarounds from `gdd-v2`.

While GDD `32.1.3` (`.gdd-controller/`, `.gdd/`) governs this repository during bootstrap, `ro-core` natively owns **`.ro/`** inside managed repositories and provides a deterministic one-time **`ro migrate-from-gdd`** importer so legacy `.gdd/` repositories can transition cleanly without collision. Shared cross-suite schemas for `CON-01` (`approval`), `CON-02` (`mcp`), and `SDEC-08` (`handoff`, `provenance`) live in the sibling **`ro-suite`** monorepo (`/Users/rodneywillis/development/ro-suite/crates/suite-contracts`, `0.1.0`, `CONTRACT_SCHEMA_VERSION = "0.1.0"`). Because GDD `32.1.3` coder and certifier sandboxes are confined to the `ro-core` workspace, populating and committing those `suite-contracts` modules inside `ro-suite`, recording the pinned revision in `docs/suite-contracts-pin.md`, and pre-warming Cargo's `$CARGO_HOME` registry and Git caches for all Stream 1 crates.io dependencies (`serde`, `serde_json`, `sha2`, `ed25519-dalek`, `rusqlite`, `zip`, `tempfile`, `libc`, `thiserror`, `hex`, `rand`, `windows-sys`, `clap`) plus `file:///Users/rodneywillis/development/ro-suite` via a temporary scratch manifest outside `ro-core` form an explicit **pre-Slice-1 coordinator/human prerequisite before Batch 1 is emitted**; Slice 1's `implement` Work row then wires `Cargo.toml`/`Cargo.lock` offline, and Slice 4's `implement` Work row updates `Cargo.toml`/`Cargo.lock` to `https://github.com/rowillis/ro-suite.git` after Rodney Willis pushes both repositories and the coordinator pre-warms the GitHub Git cache (plus any Batch 2 crates.io additions) at Checkpoint 2.

### Workspace Crate & Component Ownership

| Crate / Target | Component & Contract | Primary Responsibilities |
| --- | --- | --- |
| `ro-suite` `crates/suite-contracts` *(pre-Slice-1 pinned Git dep)* | Shared `CON-01`, `CON-02`, `SDEC-08` seam | `approval` (`PersonSignedToken`, Ed25519 `SuiteSessionToken`, `ApprovalReceipt`, `SoDMode`, `AuthorityPolicy`, `ApprovalErrorCode`), `mcp` (`McpCapabilityManifest`, `StagedMutationEnvelope`, `McpErrorCode`), `handoff` (`DeliverableHandoff`, `PinnedOutcome`, `NfrToleranceBand`, `ScopedJourney`), and `provenance` (`GoalProvenance`, `PrGatePolicy`) data contracts shared with `ro-suite` (`DEL-01`). |
| `crates/ro-store` | `CMP-04`, `CON-05` | Canonical `.ro/` JSON/JSONL persistence, OS kernel FD locks (`flock`/`LockFileEx`, with POSIX `flock` locks tested live in Batch 1 behind a platform-agnostic lock-handle seam, and `#[cfg(windows)]` `LockFileEx` compiled and verified live on `windows-latest` in Slice 4), `fsync` (file + dir) atomic writers, atomic event appends, disposable SQLite WAL `ro-index`, `suite-contracts` round-trip schema validation tests, and strict `zip` validator/unpacker (`content_digest`, no traversal/symlinks/`.git/`/case collisions). |
| `crates/ro-authority` | `CMP-02`, `CON-01` | Out-of-band human approval & authority verifier: Ed25519 `person_signed_token` (`KeyStore` trait + encrypted local keyfile + OS keychain hook), offline Ed25519 `SuiteSessionToken` verification against trusted `ro-suite` issuer public keys, out-of-repo host trust-root policy (`$HOME/.config/ro/authority/<repo-id>.json`, fail-closed once `Regulated` recorded), single-use `nonce` replay table (`.ro/approval-nonces.jsonl`), Solo `/dev/tty`/trait-abstracted `CONIN$` interactive confirmation (live PTY in Batch 1; live `CONIN$` on `windows-latest` in Slice 4), Regulated crypto/session-only + `approved_by != actor` + Four-Eyes SoD, and immutable `ApprovalReceipt` log. |
| `crates/ro-exec` | `CMP-01`, `CON-03`, `CON-04` | Zero-shell `Command::new(exe).args(argv)` runner with structured placeholder binding, `env_clear()` allowlists, Windows relative-`PATH` rejection and shell-free `.cmd`/`.bat` resolution (logic tested via pure fixture tests in Batch 1 and live Windows process tests in Slice 4), `https://`-only URL launcher, `tempfile` `0700`/`0600` isolation, uniform read-only rung allowlist, SHA-256 config pinning, and HTTPS/loopback endpoint probe guard with size caps. |
| `crates/ro-surfaces` | `CMP-05`, `CON-06` | Deterministic SHA-256 surface/skill ownership manifest and template renderer (`crates/ro-surfaces/templates/`, never written into repo root during bootstrap), refusing silent overwrite of customized/unowned files. |
| `crates/ro-core` | Domain engine | `.ro/` state machine, `Clock` trait (`SystemClock` only in production crates; `FixedClock` strictly in `#[cfg(test)]` modules and `crates/ro-integration-tests`), `init`, `status`, `next`, `idea`, `plan`, `area`, `outcome`, `goal` (`SDEC-08` provenance & Handoff capability validation), `work`, `behavior` (`code -> behavior -> outcome` + source anchors), `decide` (`request`/`answer`), `config` (`pin`), `authority` (`init` and trust-root/key enrollment), `evidence`, `finding`, `test` registry + runner, `certify`, `audit`/`close`, `models`, `run` (ACP/harness launchers), and `ro migrate-from-gdd`. |
| `crates/ro-mcp` | `CMP-03`, `CON-02` | Capability-scoped MCP server exposing explicit static allowlisted read tools and staged diff + `CON-01` confirm-token mutators, zero shell execution, zero arbitrary `--certification-config` paths, canonical workspace path jail, and explicit `test_clock_unavailable_in_release_build` rejection of synthetic clock parameters in all non-test server binaries. |
| `crates/ro-cli` | Binary `ro` | Clean ergonomic CLI & `--json` output parity preserving `gdd-v2` `32.1.3` gate invariants (covering `init`, `status`, `next`, `repo`, `version`, `idea`, `plan`, `area`, `outcome`, `goal`, `work`, `behavior`, `decide`, `config`, `authority`, `evidence`, `finding`, `test`, `certify`, `audit`, `close`, `models`, `run`, `surfaces`, `mcp`, `migrate-from-gdd`), omitting `--now` from all non-test compiled CLI binaries so `--now` fails with a CLI parse refusal. |
| `crates/ro-integration-tests` & `.github/workflows/ci.yml` | `CMP-06`, `CON-06` | Test-only workspace crate (never depended upon by `ro-cli` or `ro-mcp`) owning `tests/windows_fs.rs` (`NTFS` junctions/symlinks, `O_NOFOLLOW`/reparse-point safety, paths with spaces/`#`/`%`, case collisions), `tests/parity_32_1_3.rs` (against `fixtures/gdd-v2-167f238/` vendored by the coordinator at Checkpoint 2 before emitting Batch 2), and `FixedClock` test support, exercised by `.github/workflows/ci.yml` across `ubuntu-latest`, `macos-latest`, and `windows-latest`. |

### Bootstrap Isolation, Two-Batch Cadence & Explicit Deferrals

1. **Bootstrap isolation (`docs/ro-core-cutover-handoff.md` §3):** `.gdd-controller/` (`32.1.3`) governs `ro-core` root until final cutover. The GDD-owned root files and directories — `.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, `.github/prompts/`, `.github/agents/`, `.github/copilot-instructions.md`, `.github/workflows/gdd.yml`, `AGENTS.md`, `CLAUDE.md`, `gdd`, `gdd.cmd`, and `.gdd-controller/` — remain untouched (`./gdd surfaces check --json` stays clean). Adding `.github/workflows/ci.yml` in Slice 4 is explicitly permitted and keeps `./gdd surfaces check --json` clean (`drift: []`). All `ro` CLI, `.ro/`, lock, archive, and surface tests execute strictly inside `tempfile::TempDir`.
2. **Two-checkpoint cadence & operational emission/testing notes:**
   - **Pre-Slice-1 Prerequisite (Outside `ro-core` Sandbox, Before Batch 1 Emission):** Coordinator populates and commits `approval`, `mcp`, `handoff`, and `provenance` in `/Users/rodneywillis/development/ro-suite/crates/suite-contracts` (verified by `cargo test --manifest-path /Users/rodneywillis/development/ro-suite/Cargo.toml`), commits `docs/suite-contracts-pin.md` inside `ro-core` recording `<SUITE_CONTRACTS_SHA>` and the exported contract API, and pre-warms Cargo's `$CARGO_HOME` registry and Git caches via a networked `cargo fetch` from a temporary throwaway manifest outside `ro-core` (pointing to `file:///Users/rodneywillis/development/ro-suite` at `<SUITE_CONTRACTS_SHA>` plus the Stream 1 crates.io dependencies: `serde`, `serde_json`, `sha2`, `ed25519-dalek`, `rusqlite`, `zip`, `tempfile`, `libc`, `thiserror`, `hex`, `rand`, `windows-sys`, `clap`, removed afterward) so sandboxed Batch 1 and Batch 2 `coder` and `certifier` rungs resolve dependencies via `cargo test --offline`. If any sandboxed `coder` rung encounters a missing cached crate during offline `cargo test --offline`, it must record a `finding` and stop for coordinator `$CARGO_HOME` pre-warming rather than retrying or circumventing offline mode.
   - **Checkpoint 1 (current):** After advisor review (`ready: true`) and Rodney Willis's `plan approve --approved-by "Rodney Willis"`, emit **Batch 1** slice-by-slice (`./gdd plan emit --plan .gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md --slice N --outcome-id <O-ID> --autonomous --approved-by "Rodney Willis"` for `N = 1, 2, 3`, where `plan emit` reads each slice's `Outcome:` and numbered criteria automatically from `### Acceptance criteria` — **never** `plan emit --all`, so Slices 4–6 wait cleanly for Checkpoint 2), group and order the three goals into Batch 1 via `./gdd release create --kind batch --name "Ro-core Stream 1 Batch 1 (Slices 1-3)" --goal <G1> --goal <G2> --goal <G3>` plus `./gdd release order --release <BATCH-ID> --goal <G2> --after <G1>` and `--goal <G3> --after <G2>`, and grant `--tier integration_only` merge autonomy on `<BATCH-ID>`. Once `Cargo.toml` lands in Slice 1 (`members = ["crates/*"]`), configure per-crate entries in `.gdd/tests.json` via `./gdd test configure` while keeping `**/*.rs` workspace coverage intact.
   - **Checkpoint 2 (mid-stream):** After Batch 1 closes and `release verify` passes, pause for Rodney Willis's architecture review and for **Rodney Willis** to push `rowillis/ro-suite` and `rowillis/ro-core` to GitHub (defaulting to **public** GitHub visibility so Actions fetches `suite-contracts` without extra secrets; if private repos are chosen instead, Rodney Willis configures a read-only `RO_SUITE_READ_TOKEN` secret in GitHub Actions settings before Slice 4 starts). Outside the coder sandbox before emitting **Batch 2**, the coordinator runs a networked `cargo fetch` on a temporary throwaway manifest to pre-warm Cargo's `$CARGO_HOME` Git cache for `https://github.com/rowillis/ro-suite.git` (`rev = "<sha>"`) plus the full set of Batch 2 crates.io dependencies (`clap`, plus any std/crates chosen for `ro-surfaces`, `ro-mcp`, and `ro-integration-tests` — preferring std JSON-RPC stdio and workspace crates already cached alongside `clap`) and copies/commits the pinned `gdd-v2` `167f23834` fixture subset into `crates/ro-integration-tests/fixtures/gdd-v2-167f238/`. Then emit **Batch 2** (`--slice 4 --outcome-id O-3d12e5f4`, `--slice 5 --outcome-id O-c4c044ec`, `--slice 6 --outcome-id O-3d12e5f4 --outcome-id O-c4c044ec` into Batch 2); inside Slice 4, its `implement` Work row updates `Cargo.toml` and `Cargo.lock` from `file:///Users/rodneywillis/development/ro-suite` to `https://github.com/rowillis/ro-suite.git` (`rev = "<sha>"`) offline and adds `.github/workflows/ci.yml`.
3. **Explicitly deferred to later streams:** `release` / `SDEC-09` configurable branch strategies and Feature Flag governance, `usage`/`prices` cost ledger, `.gdd-app` web UI parity, externalized code-to-architecture drift observer (`SDEC-04` / `OUT-13` in `ro-composer`), and hosted Cloudflare Workers/DOs (`ro-suite` `DEL-01`).

### Architecture Diagram

```mermaid
flowchart TB
    subgraph External["External Trust & Integration Boundaries"]
        Human["Human Operator\nSolo TTY or Ed25519 Key"]
        SuiteContracts["ro-suite/crates/suite-contracts\nPinned Git Rev CON-01 CON-02 SDEC-08"]
        TrustRoot["Out-of-Repo Host Trust Root\nSoDMode & Trusted Public Keys"]
        Handoff["ro-composer Handoff\nDEL-*@vN and Pinned OUT-*@vN"]
        LegacyGdd["Legacy .gdd/ State\nImport Source"]
        McpClient["External MCP Client\nStdio / Local ACP"]
        Harnesses["AI Harnesses\nClaude Codex Gemini Grok"]
        CI["GitHub Actions Matrix\nLinux macOS windows-latest"]
    end

    subgraph Workspace["ro-core Cargo Workspace"]
        CLI["crates/ro-cli\nBinary ro CLI and JSON"]
        MCP["crates/ro-mcp\nCMP-03 CON-02 Scoped Server"]
        Engine["crates/ro-core\nDomain Engine Clock & Importer"]
        Surfaces["crates/ro-surfaces\nCMP-05 CON-06 SHA-256 Manifest"]
        Exec["crates/ro-exec\nCMP-01 CON-03 CON-04 Runner"]
        Auth["crates/ro-authority\nCMP-02 CON-01 Verifier"]
        Store["crates/ro-store\nCMP-04 CON-05 Locks WAL Zip"]
        IntTests["crates/ro-integration-tests\nCMP-06 windows_fs & parity_32_1_3"]
    end

    subgraph LocalState["Canonical Repo State in TempDir during Bootstrap"]
        RoDir[".ro/ Canonical JSON and JSONL\nGoals Behaviors Outcomes Receipts"]
        RoIndex[".ro/ro-index.sqlite\nDisposable SQLite WAL"]
        Locks["OS Kernel FD Locks\nflock and LockFileEx"]
        PinnedCfg["Pinned Config Digests\nTests Models Certify"]
        SurfManifest[".ro/surfaces-manifest.json\nSHA-256 File Inventory"]
    end

    Human -->|"TTY /dev/tty or Ed25519 token"| Auth
    TrustRoot -->|"Immutable out-of-band SoD & issuer keys"| Auth
    McpClient -->|"Allowlisted tools + workspace paths"| MCP
    Handoff -->|"DEL-*@vN offline intake"| Engine
    LegacyGdd -->|"ro migrate-from-gdd"| Engine
    SuiteContracts -->|"Pinned Git crate seam"| Auth
    SuiteContracts -->|"Pinned Git crate seam"| MCP
    SuiteContracts -->|"Pinned Git crate seam"| Engine
    SuiteContracts -->|"Pinned Git crate seam"| Store

    CLI --> Engine
    CLI --> Auth
    CLI --> Surfaces
    MCP --> Auth
    MCP --> Exec
    MCP --> Engine
    Engine --> Store
    Engine --> Auth
    Engine --> Exec
    Engine --> Surfaces
    Exec --> Auth
    Exec --> Store
    Surfaces --> Store
    IntTests --> Store
    IntTests --> Exec
    IntTests --> Surfaces
    IntTests --> Engine
    IntTests --> MCP
    CI -->|"Runs cargo test --workspace"| Workspace

    Exec -->|"Zero-shell argv + env_clear()"| Harnesses
    Exec -->|"Verify SHA-256 + HTTPS probe"| PinnedCfg
    Store --> RoDir
    Store --> RoIndex
    Store --> Locks
    Surfaces --> SurfManifest
```

## Workflows

### Journey coverage

- **Originating idea & revision:** `IDEA-2026-12-del-02-ro-core-rust-cutover` (revision `3`, captured `2026-12-02T04:12:49Z` and refined `2026-12-02T04:55:13Z` in `.gdd/ideas/IDEA-2026-12-del-02-ro-core-rust-cutover/idea.json` alongside `events.jsonl`).
- **Relied-upon intent wording (exact from `IDEA-2026-12-del-02-ro-core-rust-cutover`):**
  > Replace the Node.js GDD 32.1.3 controller with a standalone, offline-capable, zero-Node.js Rust ro-core binary and workspace (DEL-02) that natively designs out all eight SDEC-10 audited security and reliability failure classes (CON-01 through CON-06, CMP-01 through CMP-06), shares CON-01/CON-02/SDEC-08 schemas via ../ro-suite/crates/suite-contracts, owns canonical .ro/ state with one-time ro migrate-from-gdd import, provides clean ergonomic ro CLI/JSON output with gdd-v2 32.1.3 gate-invariant and code -> behavior -> outcome traceability parity, and executes across two batches separated by Checkpoint 2 (Slices 1-3 then GitHub push/pin then Slices 4-6) while keeping GDD 32.1.3 repo-root governance isolated during bootstrap.
- **Confirmed sources & commits:**
  - `docs/ro-core-cutover-handoff.md` §1–§5 (`ro-core` commit `5e38dc094c069d9097429c8f7249dda4d4f00bf2`, 2026-12-01 settled choices by Rodney Willis).
  - `/Users/rodneywillis/development/ro-planning` commit `5580228178545f7b28a20811855ac2c4e61dcb80` (`DEL-02`, `CMP-01`–`CMP-06`, `CON-01`–`CON-06`, `SDEC-01`–`SDEC-10`, `OUT-04/05/06/08/10/16`, `ro-core-hardening-baseline.md`).
  - `/Users/rodneywillis/development/gdd-v2` commit `167f238343fc633acd9b9b43d5d02989a2e5dd89` (`32.1.3`, 956 active behaviors / 50 retired, 29 `.gdd-controller/schemas/*.json`, `dist/release.json` `contract`, and external `gdd-v2` reference security behaviors for the ACP v1 stdio JSON-RPC runner + closed read-only command tokenizer and the sandbox clock-override refusal; usage-ledger behaviors in `gdd-v2` are explicitly deferred with `usage`/`prices`). At Checkpoint 2 (outside the coder sandbox, before emitting Batch 2), the coordinator copies and commits a pinned fixture subset from `/Users/rodneywillis/development/gdd-v2` into `crates/ro-integration-tests/fixtures/gdd-v2-167f238/` so Batch 2 CI and offline sandboxes run without external filesystem access.
  - `/Users/rodneywillis/development/ro-suite` commit `d73cdf5ad7b210c41e02a2a6ba8a7894edb14d27` (`crates/suite-contracts` `0.1.0`).
- **Labelled assumptions:**
  - `ASM-0001` *(contradicted/superseded in rev 3)*: Earlier draft assumption of a local Cargo path dependency during Batch 1 was superseded by pinning `git = "file:///Users/rodneywillis/development/ro-suite", rev = "<sha>"` in Batch 1 and updating to `https://github.com/rowillis/ro-suite.git` in Slice 4.
  - `ASM-0002`: During bootstrap, `ro` runs via `cargo run -p ro-cli --` against `TempDir` repos while `./gdd` continues governing `ro-core` under GDD `32.1.3`.
  - `ASM-0003`: `ro-authority` defines a `KeyStore`/`SignerBackend` trait seam with a passphrase-encrypted local Ed25519 keyfile implementation verified in Stream 1 and an OS keychain / Touch ID adapter hook ready for platform-native wiring without blocking headless CI.
  - `ASM-0004` *(supported in rev 3)*: Pre-Slice-1 coordinator commits `suite-contracts` (`approval`, `mcp`, `handoff`, `provenance`) in `/Users/rodneywillis/development/ro-suite`, commits `docs/suite-contracts-pin.md` in `ro-core`, and pre-warms Cargo's `$CARGO_HOME` registry and Git caches for all Stream 1 crates.io dependencies + `file:///Users/rodneywillis/development/ro-suite` via a temporary scratch manifest before Batch 1 emission so sandboxed rungs build offline; at Checkpoint 2 after Rodney Willis pushes both repos, the coordinator pre-warms the `https://github.com/rowillis/ro-suite.git` Git cache + any Batch 2 crates.io additions and commits `crates/ro-integration-tests/fixtures/gdd-v2-167f238/` before emitting Batch 2, and Slice 4's `implement` Work row updates `Cargo.toml`/`Cargo.lock` to the GitHub URL offline (while any unexpected unfetched crate triggers a `finding` + stop for coordinator pre-warming rather than retrying).

#### Covered User Journeys

1. **Brownfield `.gdd/` Import & Offline Self-Hosting Loop (`PER-06`, `PER-05`)**
   - *Trigger:* Engineer runs `ro init` on a new repository or `ro migrate-from-gdd` on an existing GDD `32.1.3` repository.
   - *Steps & Feedback:* `ro-store` acquires an OS FD lock (`flock`/`LockFileEx`), classifies every `.gdd/` top-level entry against a closed 3-way set: (a) **imported** (`areas/`, `behaviors/`, `goals/`, `ideas/`, `outcomes/`, `plans/`, `models.json`, `tests.json`, `envelope.json`, `envelope.events.jsonl`, `test-inputs.json`, `test-inputs.events.jsonl`, `certification.json` as an unpinned `CON-04` config candidate, and `autonomy.json` as read-only history while live authority comes from the `CON-01` trust root), (b) **skipped-deferred** and reported in the summary (`releases/`, `usage/`, `prices.json`, `sessions/`, `test-runs/`, `runs/`, `reviews/`, `close-attempts/`, `context.json`, `storage.json`, `.certify-last.json`, `.certify-receipts.json`, `session-todo.md`, `.sessions.lock`), and (c) **ignored-by-name** OS metadata (`.DS_Store`, `Thumbs.db`, `desktop.ini`). Valid imported state is written atomically into `.ro/` (`fsync` + SQLite WAL `ro-index`) without modifying `.gdd/`, and prints a deterministic migration summary (`--json` or readable stdout). Subsequent `ro status`, `ro next`, `ro area`, `ro outcome`, `ro goal`, `ro work`, `ro behavior`, `ro decide`, `ro config`, `ro evidence`, `ro finding`, `ro audit`, and `ro close` run 100% offline with zero Node.js dependency.
   - *Failure & Recovery:* Any unrecognized top-level `.gdd/` entry, malformed imported record, or archive violation (`archive_path_traversal`, `archive_symlink_forbidden`, `archive_git_dir_forbidden`, `archive_case_collision`, `archive_digest_mismatch`) fails closed (`migration_source_invalid` or `archive_*`) before mutating `.ro/`.

2. **Out-of-Band Human Approval & Authority Verification (`PER-06`, `PER-05`, `PER-04`, `PER-03`)**
   - *Trigger:* Operator or MCP client requests a human-gated action (`ro authority init`, `ro goal accept`, `ro plan approve`, `ro area confirm`, `ro outcome confirm`, `ro decide answer`, `ro config pin`, or committing a staged MCP diff).
   - *Steps & Feedback:* `ro-authority` computes the canonical `action_digest`, derives `<repo-id>` deterministically (`repo-<first-16-hex-of-sha256(initial-git-root-commit-sha)>`, or caller-supplied `--repo-id` in non-Git `TempDir` fixtures), and checks `.ro/authority-history.jsonl` alongside the out-of-repo host trust root (`$HOME/.config/ro/authority/<repo-id>.json`). In `Solo` mode (only permitted when `Regulated` was never recorded in `.ro/authority-history.jsonl` or after an authorized `Regulated` transition), an interactive `/dev/tty` (POSIX) or `CONIN$` (Windows) prompt displays the exact action digest and awaits explicit confirmation, or accepts a valid Ed25519 `person_signed_token` or Ed25519 `SuiteSessionToken`. In `Regulated` mode, TTY-only prompts are rejected (`approval_out_of_band_required`), a missing/unreadable trust root fails closed (`approval_trust_root_missing`), a valid single-use `nonce` Ed25519 `person_signed_token` or `SuiteSessionToken` satisfying `approved_by != actor` and Four-Eyes SoD is required, and downgrading `Regulated` to `Solo` or modifying trusted public keys requires a valid existing `Regulated` `CON-01` proof. On verification, `ro-store` records the consumed `nonce` in `.ro/approval-nonces.jsonl` and appends an immutable `ApprovalReceipt` to `.ro/` before committing the gated mutation.
   - *Failure & Recovery:* Non-TTY/agent-piped shells in `Solo` mode, missing host trust root once `Regulated` was recorded (`approval_trust_root_missing`), replayed nonces (`approval_token_replayed`), self-approvals (`approval_self_forbidden`), expired tokens (`approval_token_expired`), bad signatures or tampered in-repo policy mirrors (`approval_token_invalid`), or SoD collisions (`sod_four_eyes_violation`) fail closed with zero state mutation.

3. **Zero-Shell Subprocess Execution, Digest-Pinned Configs & Read-Only Rungs (`PER-06`, `PER-05`)**
   - *Trigger:* `ro test run`, `ro models probe/resolve`, `ro run --role <role>`, or `ro certify run`.
   - *Steps & Feedback:* `ro-exec` first verifies the SHA-256 / `CON-01` pinned digest of test, model, or certification configs (`CON-04`) and validates any non-loopback endpoint URL as `https://` with bounded response-size and timeout limits. It creates a `0700`/`0600` `tempfile::TempDir`, clears the child environment (`env_clear()`), injects only the explicit allowlisted variables (`PATH` with relative `.` entries rejected on Windows, `HOME`/isolated rung home, single rung `api_key_env`, explicit `RO_*`), and spawns `Command::new(exe).args(argv)` with zero shell interpolation. Read-only roles (`tasker`, `planner`, `advisor`, `certifier`) enforce one uniform closed read-only command/tool allowlist across all harnesses (banning bare `node`, `rg`, `git diff`, and `git log` write escapes).
   - *Failure & Recovery:* Unapproved or modified configs (`config_unapproved`, `config_digest_mismatch`), cleartext non-loopback endpoints (`insecure_cleartext_endpoint`), oversized probes (`endpoint_probe_size_exceeded`), relative Windows `PATH` (`relative_path_entry_rejected`), forbidden shell/env attempts (`shell_invocation_forbidden`, `env_var_not_allowlisted`), or write-escape tool calls (`readonly_harness_violation`) abort before child launch or permission grant and return exact remediation steps.

4. **`SDEC-08` Deliverable Handoff Intake, Goal Provenance & `code -> behavior -> outcome` Close Gate (`PER-02`, `PER-03`, `PER-04`, `PER-06`, `PER-05`)**
   - *Trigger:* Team ingests a `DEL-*@vN` Deliverable Handoff Package from `ro-composer` or starts a standalone local Goal (`planned`, `tracked-unplanned`, `emergency-hotfix`, or `unlinked`).
   - *Steps & Feedback:* `ro goal start` validates Handoff schema and repo capabilities, pins `OUT-*@vN` locally in `.ro/`, stamps mandatory provenance (`SDEC-08`), and enforces `code -> behavior -> outcome` traceability through `ro behavior capture/amend`, source-file `governs:`/`verifies:` anchors, targeted `ro test` registry results, `ro certify`, and `ro audit` / `ro goal close`. Emergency zero-day hotfixes (`emergency-hotfix`) run non-blocking locally while logging a mandatory audit event and reconciliation marker.
   - *Failure & Recovery:* Missing provenance, unmet `OUT-*` or `behavior` links, missing source anchors, or stale/unauthenticated test runs cause deterministic `ro audit` / `ro goal close` refusals naming the exact missing evidence or anchor.

5. **Capability-Scoped MCP Server Read & Staged Mutation (`PER-06`, `PER-07`, `PER-04`)**
   - *Trigger:* External MCP client or local `127.0.0.1` ACP wrapper invokes `ro mcp` tools.
   - *Steps & Feedback:* `ro-mcp` admits only tools registered in the static capability allowlist (`CON-02`), canonicalizes all path parameters inside the repository workspace jail, runs read queries immediately against `ro-index`/`.ro/`, and for mutating tools stages a batched diff preview + `action_digest` + short-lived confirm prompt requiring `CON-01` out-of-band confirmation before writing `.ro/`.
   - *Failure & Recovery:* Unlisted tools (`tool_not_allowlisted`), traversal or out-of-workspace symlinks (`path_outside_workspace`), arbitrary `--certification-config` overrides (`unpinned_config_path_forbidden`), or `--now` clock flags in release builds (`test_clock_unavailable_in_release_build`) fail closed immediately.

6. **Manifest-Owned Surface Management & Windows/POSIX CI Verification (`PER-06`, `PER-04`)**
   - *Trigger:* Operator runs `ro surfaces sync` / `ro surfaces check` inside a target repo (or `TempDir` in tests), or CI executes the cross-platform workflow.
   - *Steps & Feedback:* `ro-surfaces` computes SHA-256 digests of managed agent/skill/command files from `.ro/surfaces-manifest.json` (rendered from `crates/ro-surfaces/templates/`), reporting clean status or exact file drift without overwriting user-edited files. CI runs `cargo test` across `ubuntu-latest`, `macos-latest`, and `windows-latest`, exercising `tests/windows_fs/` against NTFS junctions/symlinks, reparse points, special-character paths (spaces, `#`, `%`), and case-insensitive collisions.
   - *Failure & Recovery:* Unowned conflicts (`surface_unowned_conflict`) or hash drift (`surface_hash_drift`) refuse overwrite cleanly and print diff/reconciliation guidance.

- **Deferred / Sibling Scope (Not Covered in Stream 1):** `release` / `SDEC-09` configurable branch strategies and Feature Flags, `usage`/`prices` cost accounting, `.gdd-app` browser dashboard, external code-to-architecture drift observer (`ro-composer` `OUT-13`), and Cloudflare Worker/DO orchestration (`ro-suite` `DEL-01`).

### Workflow Diagram

```mermaid
flowchart TD
    Start["Operator or MCP Trigger"] --> Entry{"Entry Route"}
    Entry -->|"Legacy repo"| Migrate["ro migrate-from-gdd\nValidate .gdd/ and Zip CON-05"]
    Entry -->|"New or Handoff repo"| Init["ro init / Handoff Intake\nPin OUT-*@vN and Provenance"]
    Migrate --> StoreCommit["ro-store OS FD Lock\nfsync + SQLite WAL ro-index"]
    Init --> StoreCommit

    StoreCommit --> Loop["ro status and ro next\nSelect Bounded Action"]
    Loop --> GateKind{"Action Type"}

    GateKind -->|"Read-only query"| ReadExec["ro-index / Workspace Jail\nReturn JSON or Text"]
    GateKind -->|"Test / Rung / Certify"| PinCheck{"CON-04 Config Pin\nand Endpoint HTTPS?"}
    PinCheck -->|"Mismatch or HTTP"| RefusePin["Refuse config_digest_mismatch\nor insecure_cleartext_endpoint"]
    PinCheck -->|"Verified"| SafeSpawn["ro-exec CON-03\nenv_clear() + argv + 0700 TempDir\nRead-Only Rung Allowlist"]
    SafeSpawn --> StoreCommit

    GateKind -->|"Human-gated or MCP Mutate"| StageDiff["Stage Diff + Compute action_digest"]
    StageDiff --> ModeCheck{"Workspace SoD Mode"}
    ModeCheck -->|"Solo"| SoloProof["/dev/tty or CONIN$ Ack\nor Ed25519 / SuiteSessionToken"]
    ModeCheck -->|"Regulated"| RegProof["Ed25519 or SuiteSessionToken\nReject TTY-only + Check SoD"]
    SoloProof --> VerifyAuth{"Valid Proof and\napproved_by != actor?"}
    RegProof --> VerifyAuth
    VerifyAuth -->|"Invalid / Self / Expired"| RefuseAuth["Fail Closed CON-01\nZero State Mutation"]
    VerifyAuth -->|"Verified"| Receipt["Append ApprovalReceipt\nand Commit Atomic State"]
    Receipt --> AuditGate{"ro audit / ro close"}
    AuditGate -->|"Anchors + Tests + Cert Pass"| Closed["Goal Closed with Traceability\ncode -> behavior -> outcome"]
    AuditGate -->|"Missing Evidence or Drift"| Loop
```

### Sequence Diagram

```mermaid
sequenceDiagram
    actor Human as "Human Operator"
    participant Client as "CLI or MCP Client"
    participant MCP as "ro-mcp (CON-02)"
    participant Auth as "ro-authority (CON-01)"
    participant Exec as "ro-exec (CON-03/04)"
    participant Rung as "Read-Only Rung"
    participant Store as "ro-store (CON-05)"

    Note over Client,Store: Path A — Capability-Scoped MCP Staged Mutation & Out-of-Band Approval
    Client->>MCP: invoke_tool("goal_propose_amend", params)
    MCP->>MCP: check static allowlist + canonicalize workspace paths
    MCP->>Store: read current .ro/ state via ro-index (WAL)
    Store-->>MCP: snapshot + state digest
    MCP-->>Client: staged diff preview + action_digest (no canonical write)
    Human->>Auth: provide Ed25519 signed token or Solo TTY ack for action_digest
    Auth->>Auth: verify signature/TTY, expiry, approved_by != actor, SoD policy
    Auth->>Store: acquire OS FD lock (flock/LockFileEx) + append ApprovalReceipt
    Store->>Store: fsync temp file + atomic rename + update ro-index
    Store-->>Client: committed receipt + updated state

    Note over Client,Store: Path B — Hardened Read-Only Rung / Certifier Execution
    Client->>Exec: run_role(role="advisor", config_path, endpoint_url)
    Exec->>Store: read pinned config digest
    Exec->>Exec: verify config SHA-256 == pinned digest (CON-04)
    Exec->>Exec: verify HTTPS or loopback + response-size cap
    Exec->>Exec: allocate tempfile 0700/0600 + env_clear() + argv-only spawn
    Exec->>Rung: launch read-only harness (closed command allowlist)
    Rung-->>Exec: structured JSON review / read output
    Exec->>Store: acquire OS FD lock + write sealed observation atomically
    Store-->>Client: verified run result
```

## Specifications

### Data Contracts, State Machines, Error Catalog & Operational Bounds

#### Canonical Entity-Relationship Model

```mermaid
erDiagram
    DELIVERABLE_HANDOFF ||--o{ OUTCOME : "pins OUT-*@vN"
    OUTCOME ||--o{ BEHAVIOR : "supported by"
    PLAN ||--o{ GOAL : "emits slices"
    IDEA ||--o{ PLAN : "peels"
    GOAL ||--|| GOAL_PROVENANCE : "carries SDEC-08 class"
    GOAL ||--o{ WORK_NODE : "owns"
    GOAL ||--o{ EVIDENCE : "records"
    GOAL ||--o{ FINDING : "tracks"
    GOAL ||--o{ APPROVAL_RECEIPT : "audited by CON-01"
    BEHAVIOR ||--o{ EVIDENCE : "verified by"
    PINNED_CONFIG ||--o{ EVIDENCE : "pins execution digest CON-04"
    SURFACE_MANIFEST ||--o{ PINNED_CONFIG : "tracks SHA-256 inventory CON-06"
    RO_INDEX_ENTRY }o--|| GOAL : "indexes WAL queries CON-05"
```

#### Lifecycle & Security Gate State Transitions

```mermaid
stateDiagram-v2
    [*] --> Unverified : "Human-gated action or MCP stage"
    Unverified --> StagedDiff : "Compute action_digest and preview"
    StagedDiff --> OutOfBandChallenge : "Request CON-01 proof"
    OutOfBandChallenge --> VerifiedReceipt : "Valid Ed25519 / SuiteSession / Solo TTY and approved_by != actor"
    OutOfBandChallenge --> Refused : "Self-approval, expired, invalid, non-TTY, or SoD violation"

    state GoalLifecycle {
        [*] --> Active : "ro goal start with provenance"
        Active --> Paused : "ro goal pause"
        Paused --> Active : "ro goal resume"
        Active --> Blocked : "ro goal block"
        Blocked --> Active : "unblocked"
        Active --> AwaitingHuman : "retained human stop"
        AwaitingHuman --> Active : "CON-01 ApprovalReceipt"
        Active --> Satisfied : "ro goal close passes all gates"
        Satisfied --> Accepted : "ro goal accept with CON-01 receipt"
        Active --> Cancelled : "ro goal cancel with CON-01 receipt"
    }

    state ConfigTrust {
        [*] --> Unpinned : "tests / models / certification config edited"
        Unpinned --> ApprovedDigest : "CON-01 approval records SHA-256"
        ApprovedDigest --> DigestVerified : "runtime SHA-256 matches pinned digest"
        ApprovedDigest --> DigestMismatchRefused : "config_digest_mismatch before spawn"
    }
```

#### Shared `suite-contracts` Schema Specification (Pre-Slice-1 Prerequisite)

Before Slice 1 starts, the coordinator populates and commits four pure-Rust `serde` modules in `/Users/rodneywillis/development/ro-suite/crates/suite-contracts` (`0.1.0`):

1. **`approval` (`CON-01`):**
   - `SoDMode`: `Solo` | `Regulated`
   - `ApprovalProofKind`: `TtyInteractiveAck` | `PersonSignedToken` | `SuiteSessionToken`
   - `PersonSignedToken`: `{ schema_version, approver_id, role, action_digest, issued_at, expires_at, nonce, public_key_hex, signature_hex }` (Ed25519 over canonical JSON claims excluding `signature_hex`)
   - `SuiteSessionClaims`: `{ schema_version, issuer_id, approver_id, role, action_digest, issued_at, expires_at, nonce }`
   - `SuiteSessionToken`: `{ claims: SuiteSessionClaims, signature_hex }`
   - `ApprovalProof`: enum wrapping `TtyInteractiveAck { approver_id, ack_at }` | `PersonSigned(PersonSignedToken)` | `SuiteSession(SuiteSessionToken)`
   - `ApprovalReceipt`: `{ schema_version, receipt_id, actor, approver_id, role, proof_kind, action_digest, issued_at, expires_at, verified_at, sod_mode, nonce }`
   - `AuthorityPolicy`: `{ schema_version, repo_id, sod_mode, trusted_approver_keys, trusted_suite_issuer_keys, four_eyes_roles, policy_signature_hex }`
   - `ApprovalErrorCode`: `approval_self_forbidden`, `approval_token_invalid`, `approval_token_expired`, `approval_out_of_band_required`, `sod_four_eyes_violation`, `approval_trust_root_missing`, `approval_token_replayed`
2. **`mcp` (`CON-02`):**
   - `McpToolCapability`: `ReadOnly` | `StagedMutation`
   - `McpToolDescriptor`: `{ name, capability, description, input_schema }`
   - `McpCapabilityManifest`: `{ schema_version, tools }`
   - `StagedChangeEntry`: `{ path, op, before_digest, after_digest, diff_summary }`
   - `StagedMutationEnvelope`: `{ schema_version, stage_id, tool, actor, action_digest, summary, changes, issued_at, expires_at }`
   - `McpErrorCode`: `tool_not_allowlisted`, `path_outside_workspace`, `unpinned_config_path_forbidden`, `test_clock_unavailable_in_release_build`
3. **`handoff` (`SDEC-08`):**
   - `OutcomeOrigin`: `Product` | `Engineering` | `Platform`
   - `PinnedOutcome`: `{ outcome_id, version, statement, origin, success_metrics }`
   - `NfrToleranceBand`: `{ metric, target, soft_warn, hard_ceiling }`
   - `ScopedJourney`: `{ journey_id, title, actors, failure_recovery }`
   - `DeliverableHandoff`: `{ schema_version, deliverable_id, version, target_repo, pinned_outcomes, journeys, done_means, components, contracts, adrs, nfr_bands, non_goals }`
4. **`provenance` (`SDEC-08`):**
   - `GoalProvenanceKind`: `planned` | `tracked-unplanned` | `emergency-hotfix` | `unlinked`
   - `GoalProvenance`: `{ kind, deliverable_ref, tracker_ref, accountable_owner, break_glass_reason, reconciliation_ref }`
   - `PrGatePolicy`: `Advisory` | `Governed`

#### CON-01 Cryptographic Envelope & Authority Trust Root

1. **`SuiteSessionToken` & `PersonSignedToken` offline cryptographic envelopes (`suite-contracts::approval`):** Both use Ed25519 signatures over canonical JSON claims (`schema_version`, `approver_id`, `role`, `action_digest`, `issued_at`, `expires_at`, `nonce`, plus `issuer_id` on `SuiteSessionToken` or `public_key_hex` on `PersonSignedToken`) verified offline in `ro-authority` against the host trust root's `trusted_suite_issuer_keys` or `trusted_approver_keys`. Invalid signatures, unknown keys/issuers, digest mismatches, or expired claims fail closed with `approval_token_invalid` or `approval_token_expired`.
2. **Single-use `nonce` replay rejection:** Every `PersonSignedToken` and `SuiteSessionToken` must carry a unique `nonce` (>=128-bit random hex or UUID v4). Consumed `(approver_id, nonce, action_digest, expires_at)` tuples are appended to `.ro/approval-nonces.jsonl` (indexed in `ro-index`); reusing a consumed `nonce` fails closed with `approval_token_replayed`.
3. **Tamper-resistant `SoDMode`, `<repo-id>` derivation, & fail-closed bootstrap:**
   - `<repo-id>` is derived deterministically as `repo-<first-16-hex-of-sha256(initial-git-root-commit-sha)>` from `git rev-list --max-parents=0 HEAD` (or an explicit caller-supplied `--repo-id` in non-Git `TempDir` fixtures) — never from an agent-writable in-repo file.
   - Out-of-repo host trust store defaults to `$HOME/.config/ro/authority/<repo-id>.json` (mode `0600` on POSIX, or an explicit read-only trust-root path in `TempDir` tests). Any optional in-repo mirror (`.ro/authority-policy.json`) is accepted only when its signature verifies against the host trust root.
   - `ro init` records an initial unsigned `Solo` baseline only when `.ro/authority-history.jsonl` is empty. Enrolling trusted keys or enabling `Regulated` (`ro authority init --mode regulated --key <pubkey>`) writes the host trust store AND appends a signed `authority.regulated_enabled` entry to `.ro/authority-history.jsonl`. Once `Regulated` appears in `.ro/authority-history.jsonl`, any missing, deleted, or unreadable host trust root **fails closed** with `approval_trust_root_missing` (never falling back to `Solo`), and downgrading `Regulated` to `Solo` or changing trusted keys/role bindings strictly requires a valid existing `Regulated` `CON-01` proof.

#### Refusal Codes & Operational Bounds

| Contract | Refusal Codes | Operational Bounds & Defaults |
| --- | --- | --- |
| `CON-01` | `approval_self_forbidden`, `approval_token_invalid`, `approval_token_expired`, `approval_out_of_band_required`, `sod_four_eyes_violation`, `approval_trust_root_missing`, `approval_token_replayed` | Ed25519 signatures bound to `action_digest`, `expires_at`, and single-use `nonce`; initial bootstrap defaults to `Solo` until `Regulated` is recorded in `.ro/authority-history.jsonl`, after which missing host trust root fails closed (`approval_trust_root_missing`); `Regulated` requires cryptographic/session token + Four-Eyes SoD. |
| `CON-02` | `tool_not_allowlisted`, `path_outside_workspace`, `unpinned_config_path_forbidden`, `test_clock_unavailable_in_release_build` | Static MCP allowlist with zero shell/exec tools and zero `--certification-config` overrides; canonicalized workspace jail; mutating tools stage diff + `CON-01` confirm token only; production crates (`ro-store`, `ro-authority`, `ro-core`, `ro-cli`, `ro-mcp`) compile `Clock`/`SystemClock` only, `FixedClock` lives strictly in `#[cfg(test)]` modules and `crates/ro-integration-tests`, compiled `ro` CLI binaries omit `--now` in all non-test builds (CLI parse refusal), and `ro-mcp` rejects any synthetic clock field with `test_clock_unavailable_in_release_build`. |
| `CON-03` | `shell_invocation_forbidden`, `relative_path_entry_rejected`, `unsafe_url_scheme`, `env_var_not_allowlisted`, `readonly_harness_violation` | Zero `/bin/sh -c`, `cmd /c`, `shell: true`; `env_clear()` on every child; Windows rejects relative `PATH` (`.`) and resolves `.cmd`/`.bat` without shell; `https://`-only URL launcher; `tempfile` `0700`/`0600`; rung brief target `6 KiB` / hard cap `64 KiB` (`run_brief_too_long`); closed read-only rung allowlist bans bare `node`, `rg`, `git diff`, `git log` write escapes. |
| `CON-04` | `config_digest_mismatch`, `config_unapproved`, `insecure_cleartext_endpoint`, `endpoint_probe_size_exceeded` | Pinned `SHA-256` required via `ro config pin` (`CON-01`) before loading test/model/certification configs; HTTPS mandatory except loopback (`127.0.0.1`, `[::1]`, `localhost`); probe timeout `10s` default and response cap `1 MiB`; never send `api_key_env` to unapproved/cleartext URLs. |
| `CON-05` | `lock_contention_timeout`, `archive_path_traversal`, `archive_symlink_forbidden`, `archive_git_dir_forbidden`, `archive_case_collision`, `archive_digest_mismatch` | Kernel `flock` / `LockFileEx` FD locks (default contention timeout `5s`, configurable); `fsync` temp file + parent dir + atomic rename; SQLite WAL `ro-index`; `zip` crate pre-extraction check rejects traversal, symlinks, `.git/`, duplicate/case-folded collisions, and `content_digest` mismatch. |
| `CON-06` | `surface_hash_drift`, `surface_unowned_conflict`, `windows_ci_gate_failed` | `.ro/surfaces-manifest.json` tracks `(path, sha256, generator_version)`; refuses silent overwrite of unowned/modified files; CI gates on `ubuntu-latest`, `macos-latest`, and `windows-latest` via `ro-integration-tests` (`windows_fs`) covering NTFS junction/symlink/reparse/`#`/`%`/space/case tests. |

### Acceptance criteria

**Slice 1: Shared Suite Contracts and Durable OS-Locked Store**

Outcome: `ro-core` consumes pinned `suite-contracts` (`CON-01`, `CON-02`, `SDEC-08`) schemas from the pre-Slice-1 committed `ro-suite` revision offline, and `ro-store` delivers OS FD locks, `fsync`ed atomic persistence, SQLite WAL indexing, and hardened `zip` validation in `TempDir` with zero repo-root drift.

Constraint: [CON-05]
Constraint: [CON-01]
Constraint: [CON-02]

1. `Cargo.toml` wires `suite-contracts` to the pinned pre-Slice-1 `ro-suite` Git revision (`git = "file:///Users/rodneywillis/development/ro-suite", rev = "<sha>"` matching `docs/suite-contracts-pin.md`), Cargo cache resolves offline (`cargo test --offline -p ro-store`), and `ro-store` passes serialization round-trips and validation for `approval` (`CON-01` tokens, `SuiteSessionToken`, `ApprovalReceipt`, `SoDMode`, `AuthorityPolicy`), `mcp` (`CON-02` capability manifest, staged diff envelope), `handoff` (`DEL-*@vN`, pinned `OUT-*@vN`, `NfrToleranceBand`), and `provenance` (`planned | tracked-unplanned | emergency-hotfix | unlinked`).
2. `cargo test --offline -p ro-store` passes in isolated `tempfile::TempDir` fixtures demonstrating POSIX `flock` mutual exclusion, `lock_contention_timeout` on contended handles, automatic lock release when a child lock-holder process exits abruptly, and zero `.pid` lockfiles created, behind a platform-agnostic lock-handle abstraction (with the `#[cfg(windows)]` `LockFileEx` backend compiled and verified live on `windows-latest` in Slice 4).
3. `cargo test -p ro-store` verifies `fsync`ed atomic state writes, crash-safe JSONL event appends, and SQLite WAL `ro-index` queries returning filtered goals, behaviors, and events without scanning raw event files linearly, plus clean index rebuild from canonical `.ro/` files.
4. `cargo test -p ro-store` verifies strict `zip` validation rejecting path traversal (`archive_path_traversal`), symlinks/special entries (`archive_symlink_forbidden`), `.git/` paths (`archive_git_dir_forbidden`), duplicate or case-folded collisions (`archive_case_collision`), and digest mismatches (`archive_digest_mismatch`) before extracting any payload.
5. `./gdd surfaces check --json` at the repository root reports `"drift": []`, `"orphans": []`, and `"nested": []`.

**Slice 2: Out-of-Band Human Approval and Authority Verifier**

Outcome: `ro-authority` enforces `CON-01` cryptographic and out-of-band human confirmation across `Solo` and `Regulated` modes against the host trust root with single-use nonce replay rejection and records immutable `ApprovalReceipt` audit entries.

Constraint: [CON-01]

1. `cargo test -p ro-authority` verifies Ed25519 key generation/loading via `KeyStore`, `PersonSignedToken` and `SuiteSessionToken` canonical claim signing/verification bound to `action_digest`, `expires_at`, and single-use `nonce`, refusing forged signatures/unknown keys or tampered `.ro/authority-policy.json` mirrors with `approval_token_invalid`, expired tokens with `approval_token_expired`, and reused nonces with `approval_token_replayed`.
2. `cargo test -p ro-authority` verifies `Solo` mode accepts an interactive confirmation bound to `action_digest` on a live POSIX PTY fixture (and via the trait-abstracted `CONIN$` confirmation reader for `windows-latest` live testing in Slice 4) and refuses non-TTY/piped input without a valid cryptographic token using `approval_out_of_band_required`.
3. `cargo test -p ro-authority` verifies `Regulated` mode strictly rejects TTY-only confirmations (`approval_out_of_band_required`), fails closed if the host trust root (`$HOME/.config/ro/authority/<repo-id>.json`) is missing or unreadable once `Regulated` is recorded in `.ro/authority-history.jsonl` (`approval_trust_root_missing`), enforces `approved_by != actor` (`approval_self_forbidden`), enforces Four-Eyes persona/role separation (`sod_four_eyes_violation`), and refuses any downgrade from `Regulated` to `Solo` or public-key modification without a valid existing `Regulated` `CON-01` proof.
4. `cargo test -p ro-authority` verifies every accepted confirmation records its consumed nonce in `.ro/approval-nonces.jsonl` and persists an immutable `ApprovalReceipt` record in `.ro/` via `ro-store`, leaving canonical state untouched on every refusal.

**Slice 3: Zero-Shell Subprocess Runner, Config Pinning, and Read-Only Rungs**

Outcome: `ro-exec` executes all child commands, URL launches, endpoint probes, and read-only agent rungs without shells, leaked env secrets, unpinned configs, or predictable `/tmp` paths.

Constraint: [CON-03]
Constraint: [CON-04]

1. `cargo test -p ro-exec` verifies discrete `Command::new(exe).args(argv)` execution passes shell metacharacters (`;`, `&&`, `|`, `$()`, backticks) as literal arguments without shell interpretation and refuses any shell-wrapper invocation request with `shell_invocation_forbidden`.
2. `cargo test -p ro-exec` verifies child processes start with `env_clear()` containing only explicitly allowlisted variables (`PATH`, isolated `HOME`, the single rung's `api_key_env`, and explicit `RO_*`), refusing unallowlisted secret propagation (`env_var_not_allowlisted`), and verifies `tempfile` scratch directories/files use `0700`/`0600` permissions on POSIX.
3. `cargo test -p ro-exec` verifies platform-neutral Windows relative-`PATH` rejection (`.`) returning `relative_path_entry_rejected`, shell-free `.cmd`/`.bat` shim resolution against deterministic fixtures (exercised live on `windows-latest` in Slice 4), and URL scheme validation refusing non-`https://` targets (`unsafe_url_scheme`).
4. `cargo test -p ro-exec` verifies SHA-256 config pinning for test, model, and certification configs (`config_unapproved`, `config_digest_mismatch`), HTTPS enforcement for non-loopback endpoint probes (`insecure_cleartext_endpoint`) with loopback (`127.0.0.1`/`[::1]`/`localhost`) allowed, and response-size cap enforcement (`endpoint_probe_size_exceeded`).
5. `cargo test -p ro-exec` verifies the single unified read-only rung allowlist across all harnesses rejects chained/redirected commands, bare `node`, `rg`, `git diff --output`/`--ext-diff`, and `git log` write escapes with `readonly_harness_violation`.

**Slice 4: Manifest-Owned Surface Manager and Cross-Platform Windows/POSIX CI**

Outcome: `ro-surfaces` manages skill/command templates via SHA-256 manifests tested in `TempDir`, `Cargo.toml` switches to the GitHub `suite-contracts` URL after Checkpoint 2 push, and real GitHub Actions CI passes on Linux, macOS, and `windows-latest` including Batch 1 Windows seams and NTFS edge cases.

Constraint: [CON-03]
Constraint: [CON-06]

1. `cargo test -p ro-surfaces` verifies surface templates remain packaged inside `crates/ro-surfaces/templates/`, generates managed agent surfaces into `tempfile::TempDir` with `.ro/surfaces-manifest.json` SHA-256 entries, detects local drift (`surface_hash_drift`), and refuses to overwrite unowned pre-existing files (`surface_unowned_conflict`).
2. `./gdd surfaces check --json` at the repository root remains clean (`"drift": []`, `"orphans": []`, `"nested": []`) after `crates/ro-surfaces`, `Cargo.toml`, and `.github/workflows/ci.yml` land, confirming zero overwrite of root `.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, `.github/prompts/`, `.github/agents/`, `.github/copilot-instructions.md`, or `.github/workflows/gdd.yml`.
3. After Rodney Willis pushes both repos and the coordinator pre-warms Cargo's GitHub Git cache at Checkpoint 2, Slice 4 updates `Cargo.toml` and `Cargo.lock` to `https://github.com/rowillis/ro-suite.git` (`rev = "<sha>"`) offline; `.github/workflows/ci.yml` passes `cargo test --workspace` (including `ro-store` `LockFileEx`, `ro-authority` `CONIN$`, and `ro-exec` Windows `.cmd`/`PATH` tests) on `ubuntu-latest`, `macos-latest`, and `windows-latest` at the last source commit `<src-sha>`, with person-attested CI run URL + `<src-sha>` recorded and `git diff <src-sha>..HEAD -- . ':!.gdd'` empty at close.
4. `cargo test -p ro-integration-tests --test windows_fs` passes locally on POSIX and on `windows-latest` in GitHub Actions CI at `<src-sha>`, covering NTFS directory junctions and symlinks/reparse points (`O_NOFOLLOW`-equivalent safe open), repository paths containing spaces, `#`, and `%`, and case-insensitive collision and skip rules.

**Slice 5: Core Rust Delivery Engine, Ergonomic `ro` CLI, and `.gdd` Importer**

Outcome: The compiled `ro` binary executes the full Stream 1 offline delivery lifecycle on `.ro/`, enforces `SDEC-08` provenance and `code -> behavior -> outcome` traceability, and imports `.gdd/` repositories via `ro migrate-from-gdd`.

Constraint: [CON-01]
Constraint: [CON-02]
Constraint: [CON-03]
Constraint: [CON-04]
Constraint: [CON-05]
Constraint: [SDEC-08-SCOPE]

1. Compiled `ro` binary executes offline in `tempfile::TempDir` with Node.js absent from `PATH`, exiting `0` with non-empty human-readable stdout naming the subject and status (or schema-valid JSON with `"ok": true` under `--json`) and exiting non-zero with structured error codes on invalid inputs across `init`, `status`, `next`, `repo`, `version`, `idea`, `plan`, `area`, `outcome`, `goal`, `work`, `behavior`, `decide`, `config`, `authority`, `evidence`, `finding`, `test`, `certify`, `audit`, `close`, `models`, `run`, `surfaces`, and `migrate-from-gdd`.
2. `ro goal` enforces `SDEC-08` provenance (`planned | tracked-unplanned | emergency-hotfix | unlinked`), validates `DEL-*@vN` Handoff intake against repository capabilities (verifying `target_repo` matches `.ro/repo.json`, component/contract paths stay inside the workspace without traversal, every pinned `OUT-*@vN` carries non-empty `success_metrics` and is recorded locally, and `NfrToleranceBand` values are valid — refusing `handoff_capability_mismatch` otherwise), records `emergency-hotfix` break-glass audit events without blocking urgent work, and enforces `code -> behavior -> outcome`, source anchor (`governs:`/`verifies:`), targeted test, and certification close gates.
3. `ro models`, `ro test`, `ro certify`, `ro config pin`, and `ro run` pass shell metacharacters literally as discrete arguments without invoking a shell, scrub unallowlisted host secrets from child processes, refuse unpinned or modified execution configs (`config_unapproved`, `config_digest_mismatch`) and cleartext non-loopback endpoints (`insecure_cleartext_endpoint`), require `CON-01` proof on human-gated commands, enforce the `6 KiB` soft / `64 KiB` hard brief cap (`run_brief_too_long`), and reject `--now` on compiled non-test `ro` binaries.
4. `ro migrate-from-gdd` imports a `.gdd/` snapshot (`areas/`, `behaviors/`, `goals/`, `ideas/`, `outcomes/`, `plans/`, `models.json`, `tests.json`, `envelope.json`, `envelope.events.jsonl`, `test-inputs.json`, `test-inputs.events.jsonl`, `certification.json`, `autonomy.json`) into `.ro/` and `ro-index` deterministically without modifying `.gdd/`, cleanly skips and lists deferred `32.1.3` entries (`releases/`, `usage/`, `prices.json`, `sessions/`, `test-runs/`, `runs/`, `reviews/`, `close-attempts/`, `context.json`, `storage.json`, `.certify-last.json`, `.certify-receipts.json`, `session-todo.md`, `.sessions.lock`) and ignores listed OS metadata (`.DS_Store`, `Thumbs.db`, `desktop.ini`), and fails closed with `migration_source_invalid` on any unrecognized top-level `.gdd/` entry or malformed imported record.

**Slice 6: Capability-Scoped MCP Server and `gdd-v2` `32.1.3` Migration/Parity Suite**

Outcome: `ro mcp` provides a capability-scoped, workspace-jailed MCP server with staged `CON-01` mutations, and an automated parity suite verifies `gdd-v2` `32.1.3` gate invariants, carried security invariants, and `.gdd -> .ro` migration round-trips.

Constraint: [CON-01]
Constraint: [CON-02]
Constraint: [CON-03]
Constraint: [CON-04]
Constraint: [CON-05]
Constraint: [SDEC-08-SCOPE]

1. `cargo test -p ro-mcp` verifies the MCP server admits only static allowlisted tools, rejects unlisted or shell-like tool names with `tool_not_allowlisted`, rejects arbitrary `--certification-config` overrides with `unpinned_config_path_forbidden`, and rejects traversal or out-of-workspace symlink paths with `path_outside_workspace`.
2. `cargo test -p ro-mcp` verifies read tools return workspace-scoped JSON directly while mutating tools return only a staged diff preview and `action_digest` confirmation request, committing to `.ro/` exclusively after `CON-01` verification (`approved_by != actor`).
3. Compiled non-test `ro` CLI binaries reject `--now` with an unrecognized-flag parse refusal and non-test `ro mcp` binaries reject any synthetic `now`/clock field with `test_clock_unavailable_in_release_build`, while production crates compile `Clock`/`SystemClock` only and `FixedClock` exists strictly in `#[cfg(test)]` modules and `crates/ro-integration-tests`.
4. `cargo test -p ro-integration-tests --test parity_32_1_3` imports the vendored `crates/ro-integration-tests/fixtures/gdd-v2-167f238/` snapshot offline via `ro migrate-from-gdd` (including deferred/OS entries and an explicit unrecognized-entry negative fixture refusing `migration_source_invalid`), verifies enumerated gate invariants (`ro status --json`/`ro next --json` counts, `ro goal close` refusal on missing anchors or unverified overlapping behaviors, `ro audit` failure on missing `code -> behavior -> outcome` links or blocking findings, `ro goal close` refusal on dirty/missing tests or stale certification, and `ro goal accept` refusal on self-approval or missing `CON-01` proof), and verifies carried `gdd-v2` `32.1.3` security invariants (ACP v1 stdio lifecycle, client-side `session/request_permission` plan/reject-all + closed non-chained read-only command tokenizer, `6 KiB`/`64 KiB` brief cap `run_brief_too_long`, and synthetic clock refusal) alongside native `CON-01`–`CON-04` replacements.

### Input forms

- **CLI flags and subcommand arguments** — parsed by `ro` (`ro-cli`) — accepts: documented subcommands, typed flags, repository-relative paths without traversal, and canonical IDs (`IDEA-*`, `GOAL-*`, `WORK-*`, `O-*`, `B-*`, `FIND-*`, `EVD-*`, `DEL-*`), with `--now` omitted from all compiled non-test binaries (`Clock`/`SystemClock` in production, `FixedClock` strictly in `#[cfg(test)]` and `ro-integration-tests`) — because: closed command dispatch prevents flag/shell injection and blocks synthetic clocks in compiled binaries — otherwise: structured CLI parse refusal
- **Deliverable Handoff Package (`DEL-*@vN`) and `.ro/` JSON/JSONL files** — parsed by `ro-core` and `ro-store` — accepts: UTF-8 JSON matching `suite-contracts` / `.ro/` schema versions with explicit enum variants and valid `SDEC-08` provenance (`planned | tracked-unplanned | emergency-hotfix | unlinked`) — because: untrusted or hand-edited repository files must fail closed before mutating canonical state — otherwise: deterministic `schema_violation`, `invalid_handoff`, or `handoff_capability_mismatch` refusal
- **Human approval proofs, `PersonSignedToken`, `SuiteSessionToken`, and authority policy** — verified by `ro-authority` (`CON-01`) — accepts: non-expired single-use `nonce` Ed25519 `PersonSignedToken` or Ed25519 `SuiteSessionToken` verified against out-of-repo host trust-root public keys (`$HOME/.config/ro/authority/<repo-id>.json`, `<repo-id>` derived from git root commit SHA or explicit `--repo-id`), or interactive `/dev/tty` / `CONIN$` ack in `Solo` mode only when `.ro/authority-history.jsonl` has no active `Regulated` lock — because: agents must not forge `--approved-by` strings, replay tokens, delete the host trust root to force `Solo` fallback, or tamper with in-repo policy — otherwise: `approval_self_forbidden`, `approval_token_invalid`, `approval_token_expired`, `approval_token_replayed`, `approval_trust_root_missing`, `approval_out_of_band_required`, or `sod_four_eyes_violation`
- **Execution configuration files (`tests`, `models`, `certification`)** — loaded by `ro-exec` (`CON-04`) — accepts: JSON configs whose SHA-256 matches an approved pinned digest record (`ro config pin` + `CON-01`) — because: unapproved repo/branch edits must not inject commands or redirect credentials — otherwise: `config_unapproved` or `config_digest_mismatch`
- **Model/provider endpoint URLs and probe responses** — probed by `ro-exec` (`CON-04`) — accepts: `https://` URLs (or `http://` strictly on `127.0.0.1`, `[::1]`, or `localhost`), bounded by 10s timeout and 1 MiB max body — because: cleartext endpoints or unbounded bodies risk credential exfiltration or memory exhaustion — otherwise: `insecure_cleartext_endpoint` or `endpoint_probe_size_exceeded`
- **Browser / external URL launch targets** — opened by `ro-exec` (`CON-03`) — accepts: parsed `https://` URLs passed to OS-native launcher argv without shell quoting — because: `cmd /c start` and arbitrary schemes (`file://`, `javascript:`) allow command/protocol injection — otherwise: `unsafe_url_scheme`
- **Child process command specs and `PATH` environment** — executed by `ro-exec` (`CON-03`) — accepts: discrete executable + `argv` vector with per-argument placeholder binding and non-relative `PATH` entries (rejecting `.` on Windows) — because: shell interpolation and relative `PATH` hijacking enable arbitrary execution — otherwise: `shell_invocation_forbidden` or `relative_path_entry_rejected`
- **Read-only rung command/tool requests** — mediated by `ro-exec` ACP/harness bridge (`CON-03`) — accepts: single non-chained commands matching the closed read-only/controller allowlist (excluding bare `node`, `rg`, `git diff`/`git log` write flags, chains, pipes, and redirections) — because: write escapes across harnesses bypass read-only certification/review guarantees — otherwise: `readonly_harness_violation`
- **Zip archives for bundle import/export** — unpacked by `ro-store` (`CON-05`) — accepts: `.zip` streams with relative forward-slash paths, regular files only, zero `.git/` components, zero duplicate or case-folded collisions, and matching `content_digest` — because: zip-slip, symlinks, `.git/` overwrites, and NTFS collisions compromise repo integrity — otherwise: `archive_path_traversal`, `archive_symlink_forbidden`, `archive_git_dir_forbidden`, `archive_case_collision`, or `archive_digest_mismatch`
- **MCP tool call requests, path arguments, and parameters** — handled by `ro-mcp` (`CON-02`) — accepts: statically allowlisted tool names, schema-valid parameters without synthetic `now`/clock fields in non-test binaries, and canonicalized paths resolving strictly inside the repository workspace root (never external `--certification-config`) — because: unlisted tools, path traversal, out-of-workspace symlinks, or synthetic clocks break confinement — otherwise: `tool_not_allowlisted`, `path_outside_workspace`, `unpinned_config_path_forbidden`, or `test_clock_unavailable_in_release_build`
- **Managed surface files and `.ro/surfaces-manifest.json`** — checked/synced by `ro-surfaces` (`CON-06`) — accepts: manifest entries with valid SHA-256 digests and relative paths inside managed surface roots — because: unowned user files must never be silently clobbered — otherwise: `surface_hash_drift` or `surface_unowned_conflict`
- **Legacy `.gdd/` directory records** — read by `ro migrate-from-gdd` — accepts: closed top-level entries partitioned into imported (`areas/`, `behaviors/`, `goals/`, `ideas/`, `outcomes/`, `plans/`, `models.json`, `tests.json`, `envelope.json`, `envelope.events.jsonl`, `test-inputs.json`, `test-inputs.events.jsonl`, `certification.json`, `autonomy.json`), skipped-deferred (`releases/`, `usage/`, `prices.json`, `sessions/`, `test-runs/`, `runs/`, `reviews/`, `close-attempts/`, `context.json`, `storage.json`, `.certify-last.json`, `.certify-receipts.json`, `session-todo.md`, `.sessions.lock`), and ignored OS metadata (`.DS_Store`, `Thumbs.db`, `desktop.ini`) — because: unrecognized top-level entries or corrupt imported records must fail closed atomically while deferred/OS entries in real `32.1.3` repos must not block migration — otherwise: `migration_source_invalid` aborting before `.ro/` commit

**Departs from the obvious**

- `--now` clock override is excluded from all compiled non-test `ro` CLI and `ro mcp` server binaries (`ro-mcp` explicitly refuses synthetic clock fields with `test_clock_unavailable_in_release_build`), while production crates compile `Clock`/`SystemClock` only and `FixedClock` exists strictly inside `#[cfg(test)]` and `crates/ro-integration-tests`.
- `http://` endpoint URLs are rejected everywhere except explicit loopback (`127.0.0.1`, `[::1]`, `localhost`) rather than accepting any syntactically valid URL.
- Free-text `--approved-by` string flags are never sufficient by themselves; every human-gated command requires out-of-band `CON-01` proof, single-use nonces reject replay (`approval_token_replayed`), and once `Regulated` is recorded a missing host trust root fails closed (`approval_trust_root_missing`) instead of falling back to `Solo`.
- On Windows, relative `PATH` segments such as `.` are rejected before binary resolution even though standard OS lookup accepts them.
- Archive entries are checked for case-folded path collisions even when executing on case-sensitive Linux/macOS filesystems so exports stay safe for Windows checkouts.

### Work

- **Scaffold Cargo workspace manifest (members = ["crates/*"]) and wire pinned suite-contracts Git dependency** — implement — `Cargo.toml, Cargo.lock` — GOAL-2026-12-ro-core-stream-1-rust-cutover-shared/WORK-0001
- **Implement OS FD locks fsync atomic writers SQLite WAL index suite-contracts validation and strict zip validator in ro-store** — implement — `Cargo.toml, Cargo.lock, crates/ro-store/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-shared/WORK-0002
- **Verify ro-store lock contention WAL indexing suite-contracts round-trips and zip rejection in TempDir** — verify — `crates/ro-store/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-shared/WORK-0003
- **Implement CON-01 Ed25519 KeyStore SuiteSessionToken host trust root nonce replay guard Solo TTY and Regulated SoD verifier in ro-authority** — implement — `Cargo.toml, Cargo.lock, crates/ro-authority/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/WORK-0001
- **Verify ro-authority out-of-band proofs trust-root fail-closed nonce replay and ApprovalReceipt persistence** — verify — `crates/ro-authority/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of/WORK-0002
- **Implement zero-shell argv runner env_clear allowlist Windows PATH shim resolution and read-only rung gate in ro-exec** — implement — `Cargo.toml, Cargo.lock, crates/ro-exec/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell/WORK-0001
- **Implement SHA-256 config pinning and HTTPS/loopback endpoint probe guard in ro-exec** — implement — `crates/ro-exec/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell/WORK-0002
- **Verify ro-exec zero-shell isolation config pinning endpoint trust and read-only allowlist** — verify — `crates/ro-exec/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-zero-shell/WORK-0003
- **Implement SHA-256 manifest-owned surface manager and crate-local templates in ro-surfaces** — implement — `Cargo.toml, Cargo.lock, crates/ro-surfaces/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest/WORK-0001
- **Update suite-contracts to GitHub URL, add cross-platform CI matrix, create ro-integration-tests windows_fs suite, and remediate any Windows-exposed Batch 1 issues** — implement — `Cargo.toml, Cargo.lock, .github/workflows/ci.yml, crates/ro-integration-tests/**, crates/ro-store/**, crates/ro-authority/**, crates/ro-exec/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest/WORK-0002
- **Verify manifest surface drift protection and Windows/POSIX filesystem safety** — verify — `crates/ro-surfaces/**, crates/ro-integration-tests/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-manifest/WORK-0003
- **Implement core .ro/ domain engine Clock trait SDEC-08 provenance Handoff intake traceability and migrate-from-gdd in ro-core** — implement — `Cargo.toml, Cargo.lock, crates/ro-core/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust/WORK-0001
- **Implement clean ergonomic ro CLI JSON parity config pin area/decide commands and ACP runners in ro-cli** — implement — `Cargo.toml, Cargo.lock, crates/ro-cli/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust/WORK-0002
- **Verify offline ro CLI lifecycle provenance traceability and migrate-from-gdd in TempDir** — verify — `crates/ro-core/**, crates/ro-cli/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-core-rust/WORK-0003
- **Implement capability-scoped workspace-jailed MCP server in ro-mcp** — implement — `Cargo.toml, Cargo.lock, crates/ro-mcp/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-capability/WORK-0001
- **Implement gdd-v2 32.1.3 migration round-trip, gate-invariant, and security parity integration tests in ro-integration-tests** — implement — `Cargo.toml, Cargo.lock, crates/ro-integration-tests/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-capability/WORK-0002
- **Verify ro-mcp allowlist staged diff confirm flow and vendored gdd-v2 32.1.3 migration and parity suite** — verify — `crates/ro-mcp/**, crates/ro-integration-tests/**` — GOAL-2026-12-ro-core-stream-1-rust-cutover-capability/WORK-0003

### Outcome delta

**Deliver**

- `O-58b43fb9` — Canonical .ro/ state, OS kernel locks (flock/LockFileEx), fsync atomic writers, SQLite WAL ro-index queries, shared suite-contracts schemas, and strict zip archive validation provide crash-safe local durability (CON-05). (Area: `AREA-durable-storage`; Slice 1 -> emit via `--slice 1 --outcome-id O-58b43fb9`.)
- `O-44c2d0e7` — Human-gated approvals, config digest pins, and staged MCP mutations require out-of-band proof (CON-01 Ed25519 person-signed tokens, SuiteSessionToken, or Solo-mode interactive /dev/tty or CONIN$ confirmation; cryptographic/session-only with approved_by != actor and Four-Eyes SoD in Regulated mode) and record immutable ApprovalReceipt entries. (Area: `AREA-authority-and-execution`; Slice 2 -> emit via `--slice 2 --outcome-id O-44c2d0e7`.)
- `O-b63b768f` — Every subprocess, test runner, certifier, and agent rung runs with zero shell interpolation (CON-03 argv-only Command::new, env_clear() allowlists, Windows relative-PATH rejection, tempfile 0700/0600, uniform read-only rung allowlists) against digest-pinned configs and HTTPS/loopback-verified endpoints (CON-04). (Area: `AREA-authority-and-execution`; Slice 3 -> emit via `--slice 3 --outcome-id O-b63b768f`.)
- `O-c4c044ec` — Engineers operate a standalone offline Rust ro binary with zero Node.js runtime dependency that manages canonical .ro/ state, enforces code -> behavior -> outcome traceability, ingests SDEC-08 Deliverable Handoff packages (DEL-*@vN) with mandatory Goal provenance (planned | tracked-unplanned | emergency-hotfix | unlinked), and migrates legacy .gdd/ repos via ro migrate-from-gdd. (Area: `AREA-delivery-engine`; Slices 5 & 6 -> emit via `--slice 5 --outcome-id O-c4c044ec` and `--slice 6 --outcome-id O-3d12e5f4 --outcome-id O-c4c044ec`.)
- `O-3d12e5f4` — Agent surfaces use SHA-256 manifest ownership without overwriting user edits (CON-06), ro mcp enforces a static capability allowlist with workspace-jailed I/O and #[cfg(test)]-only clock injection (CON-02), and Linux, macOS, and real windows-latest CI verify cross-platform filesystem safety (CON-06). (Area: `AREA-surfaces-mcp-ci`; Slices 4 & 6 -> emit via `--slice 4 --outcome-id O-3d12e5f4` and `--slice 6 --outcome-id O-3d12e5f4 --outcome-id O-c4c044ec`.)

**Change** — _None._ No confirmed outcomes are amended by this stream.

**Propose** — _None._ All five target outcomes are confirmed in `.gdd/outcomes/` (`./gdd outcomes --json` holds 5 confirmed outcomes).

### Behavior delta

**Keep** — _None._ No repository-owned behaviors exist yet (`./gdd behaviors` returned 0), and root GDD `32.1.3` controller surfaces remain untouched throughout bootstrap.

**Replace** — _None._ No repository-owned behaviors exist to replace.

**Amend** — _None._ No repository-owned behaviors exist to amend.

**Establish**

- Slice 1 establishes shared `suite-contracts` schemas (`approval`, `mcp`, `handoff`, `provenance`) and `ro-store` `CON-05` behaviors for OS `flock`/`LockFileEx` locks, `fsync` atomic writers, SQLite WAL `ro-index`, and strict `zip` validation.
- Slice 2 establishes `ro-authority` `CON-01` behaviors for Ed25519 `KeyStore` signing/verification, `SuiteSessionToken`, `Solo` TTY vs `Regulated` cryptographic/SoD rules, `approved_by != actor`, and immutable `ApprovalReceipt` persistence.
- Slice 3 establishes `ro-exec` `CON-03` and `CON-04` behaviors for zero-shell `argv` execution, `env_clear()` allowlists, Windows relative-`PATH` rejection and `.cmd`/`.bat` resolution, `https://`-only URL launching, `tempfile` `0700`/`0600` directories, SHA-256 config pinning, HTTPS/loopback endpoint probes, and unified read-only rung allowlists.
- Slice 4 establishes `ro-surfaces` and CI `CON-06` behaviors for SHA-256 manifest-owned templates under `crates/ro-surfaces/templates/`, non-destructive conflict refusal, and `ubuntu-latest`/`macos-latest`/`windows-latest` NTFS junction/symlink/special-path/case-collision verification in `ro-integration-tests`.
- Slice 5 establishes `ro-core` and `ro-cli` behaviors for the offline `.ro/` lifecycle (`init`, `status`, `next`, `repo`, `version`, `idea`, `plan`, `area`, `outcome`, `goal`, `work`, `behavior`, `decide`, `config`, `authority`, `evidence`, `finding`, `test`, `certify`, `audit`, `close`, `models`, `run`, `surfaces`, `migrate-from-gdd`), `Clock`/`FixedClock` trait injection, `SDEC-08` provenance and `DEL-*@vN` Handoff intake, `code -> behavior -> outcome` traceability + anchor gates, ACP/harness dispatch, and `ro migrate-from-gdd` deferred-scope handling.
- Slice 6 establishes `ro-mcp` `CON-02` behaviors for static tool allowlisting, canonicalized workspace path jailing, staged diff + `CON-01` confirm-token mutations, `test_clock_unavailable_in_release_build` rejection, and `gdd-v2` `32.1.3` migration/gate-invariant/security parity in `ro-integration-tests`.

### Technical requirements

| Label | Exact Wording / Summary & Provenance | Strength & State | Applicability | Verification Method & Goal Constraint Mapping |
| --- | --- | --- | --- | --- |
| `[GLOBAL-BOOTSTRAP]` | Never overwrite repo-root GDD `32.1.3` surfaces (`.agents/`, `.claude/`, `.codex/`, `.pi/`, `.grok/`, `.github/prompts/`, `.github/agents/`, `.github/copilot-instructions.md`, `.github/workflows/gdd.yml`, `AGENTS.md`, `CLAUDE.md`, `gdd`, `gdd.cmd`, `.gdd-controller/`); additive `.github/workflows/ci.yml` in Slice 4 is permitted; keep `ro-core` templates inside `crates/ro-surfaces/templates/`; run tests in `TempDir` (`docs/ro-core-cutover-handoff.md` §3, commit `5e38dc0`). | Binding (confirmed) | All slices (1–6) | `./gdd surfaces check --json` reports `drift: []`; inherited globally (unclaimed on `Constraint:` lines). |
| `[GLOBAL-RUST-OFFLINE]` | Standalone Rust offline engine with zero Node.js runtime dependency (`SDEC-07`/`SDEC-04`, `ro-planning/architecture/decisions.md` commit `5580228`), native `.ro/` + `ro migrate-from-gdd`, clean ergonomic `ro` CLI/JSON output with `32.1.3` gate parity, and `ro-suite/crates/suite-contracts` pinned Git seam (`docs/ro-core-cutover-handoff.md` §4 #1/#4/#5, commit `5e38dc0`; `ro-suite` commit `d73cdf5`). | Binding (confirmed) | All slices (1–6) | Offline `cargo test` & compiled `ro` tests with Node absent from `PATH`; inherited globally (unclaimed on `Constraint:` lines). |
| `[CON-05]` | Kernel `flock`/`LockFileEx` FD locks (zero PID locks), `fsync`ed atomic state writers, atomic event appends, SQLite WAL `ro-index`, and Rust `zip` validation rejecting traversal, symlinks, `.git/`, duplicate/case collisions, and `content_digest` mismatch (`ro-core-hardening-contracts.md` `CON-05`, commit `5580228`). | Binding (confirmed) | Slices 1, 5, 6 | `cargo test -p ro-store` and `cargo test -p ro-integration-tests --test parity_32_1_3`; selectively claimed via `Constraint: [CON-05]`. |
| `[CON-01]` | Ed25519 person-signed tokens bound to `action_digest` + Ed25519 `SuiteSessionToken` verified offline against host trust-root public keys; `Solo` allows `/dev/tty` or `CONIN$` ack and refuses non-TTY shells; `Regulated` rejects TTY-only approval and enforces crypto/session tokens + `approved_by != actor` + Four-Eyes SoD + tamper-resistant downgrade protection; immutable `ApprovalReceipt` log (`ro-core-hardening-contracts.md` `CON-01`, commit `5580228`; `handoff` §4 #3, `5e38dc0`). | Binding (confirmed) | Slices 1, 2, 5, 6 | `cargo test -p ro-authority`, `ro-cli`, `ro-mcp`; selectively claimed via `Constraint: [CON-01]`. |
| `[CON-03]` | Zero-shell `Command::new(exe).args(argv)` with per-arg binding, `env_clear()` allowlist, Windows relative-`PATH` rejection and shell-free `.cmd`/`.bat` resolution, `https://`-only URL launcher, `tempfile` `0700`/`0600` dirs, and uniform read-only rung allowlist banning bare `node`, `rg`, `git diff`, `git log` write escapes (`ro-core-hardening-contracts.md` `CON-03`, commit `5580228`). | Binding (confirmed) | Slices 3, 4, 5, 6 | `cargo test -p ro-exec` and `cargo test -p ro-integration-tests --test parity_32_1_3`; selectively claimed via `Constraint: [CON-03]`. |
| `[CON-04]` | SHA-256 / `CON-01` pinned digests (`ro config pin`) required before loading test/model/certification configs; HTTPS mandatory except loopback (`127.0.0.1`/`[::1]`/`localhost`); bounded probe timeout/response size; zero secret leak to unapproved targets (`ro-core-hardening-contracts.md` `CON-04`, commit `5580228`). | Binding (confirmed) | Slices 3, 5, 6 | `cargo test -p ro-exec` and `ro-cli` config/probe tests; selectively claimed via `Constraint: [CON-04]`. |
| `[CON-06]` | SHA-256 manifest surface ownership refusing silent overwrite of customized/unowned files; cross-platform CI (`ubuntu-latest`, `macos-latest`, `windows-latest`) with `ro-integration-tests` (`tests/windows_fs.rs`) NTFS junction/symlink/`O_NOFOLLOW`/spaces/`#`/`%`/case tests (`ro-core-hardening-contracts.md` `CON-06`, commit `5580228`). | Binding (confirmed) | Slice 4 | `cargo test -p ro-surfaces`, `cargo test -p ro-integration-tests --test windows_fs`, GitHub Actions matrix; selectively claimed via `Constraint: [CON-06]`. |
| `[CON-02]` | Static capability-allowlisted MCP registry with zero shell execution, zero arbitrary `--certification-config` paths, canonicalized workspace jail, staged diff + `CON-01` confirm mutators, `Clock`/`FixedClock` trait for tests, no `--now` in compiled non-test CLI binaries, and `test_clock_unavailable_in_release_build` in `ro-mcp` (`ro-core-hardening-contracts.md` `CON-02`, commit `5580228`). | Binding (confirmed) | Slices 1, 5, 6 | `cargo test -p ro-mcp` and non-test binary `--now` / clock refusal tests; selectively claimed via `Constraint: [CON-02]`. |
| `[SDEC-08-SCOPE]` | Stream 1 MVP includes `init`, `status`, `next`, `repo`/`version`, `idea`, `plan`, `area`, `outcome`, `goal` (`SDEC-08` provenance + Handoff intake), `work`, `behavior`, `decide`, `config`, `authority` (trust-root and key enrollment), `evidence`, `finding`, `test`, `certify`, `audit`/`close`, `models`, `run`, `surfaces`, `mcp`, `migrate-from-gdd`; defers `release`/`SDEC-09`, `usage`/`prices`, `.gdd-app` (`handoff` §4 #2, `5e38dc0`; `decisions.md`, `5580228`). | Binding (confirmed) | Slices 5, 6 | `ro` CLI & `cargo test -p ro-integration-tests --test parity_32_1_3`; selectively claimed via `Constraint: [SDEC-08-SCOPE]`. |
| Crate Ecosystem Choices | Use `clap`, `serde`, `serde_json`, `ed25519-dalek`, `rusqlite`, `zip`, `tempfile`, `sha2` (`docs/ro-core-cutover-handoff.md` §3 #5, commit `5e38dc0`). | Preference (confirmed) | All slices (1–6) | `Cargo.toml` / `Cargo.lock` dependency audit; kept as implementation preference rationale. |
| Cross-Repo & Checkpoint 2 `suite-contracts` Pinning | Pre-Slice-1 coordinator/human step populates and commits `approval`, `mcp`, `handoff`, and `provenance` in `/Users/rodneywillis/development/ro-suite/crates/suite-contracts`, records `docs/suite-contracts-pin.md`, and pre-warms Cargo's `$CARGO_HOME` registry and Git caches for all Stream 1 crates.io dependencies (`serde`, `serde_json`, `sha2`, `ed25519-dalek`, `rusqlite`, `zip`, `tempfile`, `libc`, `thiserror`, `hex`, `rand`, `windows-sys`, `clap`) + `file:///Users/rodneywillis/development/ro-suite` via a temporary scratch manifest before Batch 1 is emitted; Slice 1's `implement` Work row wires `Cargo.toml`/`Cargo.lock` offline. At Checkpoint 2, Rodney Willis pushes `rowillis/ro-suite` + `rowillis/ro-core` to GitHub and the coordinator pre-warms Cargo's GitHub Git cache (`https://github.com/rowillis/ro-suite.git`, `rev = "<sha>"`) plus all Batch 2 crates.io dependencies and commits `crates/ro-integration-tests/fixtures/gdd-v2-167f238/` before emitting Batch 2; Slice 4's `implement` Work row then updates `Cargo.toml`/`Cargo.lock` to the pinned GitHub URL offline and adds `.github/workflows/ci.yml` (`handoff` §4 #4/#6, `5e38dc0`). Missing cached crates trigger a `finding` + stop for coordinator fetch rather than retrying. | Binding operational sequence | Pre-Slice-1, Batch 1, Checkpoint 2, Batch 2 | Clean offline `cargo test` in detached worktrees (Batch 1) and in remote GitHub Actions CI (Batch 2). |

### Review record

- **Drafting request & scope:** Checkpoint 1 capture, evaluation, 6-slice Stream 1 planning, Concept/Workflows/Specifications authoring, and independent `advisor` review for `DEL-02` `ro-core` Rust cutover across Batch 1 (Slices 1–3) and Batch 2 (Slices 4–6).
- **Origin & outcome intent:** Idea `IDEA-2026-12-del-02-ro-core-rust-cutover` (revision `3`), anchored to settled choices in `docs/ro-core-cutover-handoff.md` (`5e38dc0`), `ro-planning` (`5580228`), `gdd-v2` `32.1.3` (`167f23834`), and `ro-suite` (`d73cdf5`); all 4 functional areas confirmed (`AREA-durable-storage`, `AREA-authority-and-execution`, `AREA-delivery-engine`, `AREA-surfaces-mcp-ci`) and all 5 target outcomes confirmed by Rodney Willis (`O-58b43fb9`, `O-44c2d0e7`, `O-b63b768f`, `O-c4c044ec`, `O-3d12e5f4`).
- **Drafter identity:** Planner & execution session on `gemini/gemini-4-neon-high` (`5e38dc0` / `0a07c7b` / `1b0e9f8` / `ddd34c0` / `9102a6d`).
- **Review Cycles:**
  - **Cycle 0 (Initial Review):** `gemini` / `gemini-4-neon-high` (`reasoning: "high"`, `357.5s`, transcript `.gdd/runs/plans/2026-12-ro-core-stream-1-rust-cutover/20261202T042016.059Z-advisor/1-gemini.stdout`, same family as drafter). Produced valid JSON frame with 7 checks checked, 9 `readiness` (`ADV-0001`–`ADV-0009`), 2 `advisory` (`ADV-0010`–`ADV-0011`); controller marked `status: "incomplete"` due to `sources.unavailable` on 4 external `gdd-v2` `B-*` IDs. All 11 findings repaired in commit `8d87946`.
  - **Cycle 1 (Recheck):**
    - *Initiator:* `human-authorized-recheck` (Rodney Willis) via `./gdd run --role advisor --plan .gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md --round 2 --recheck .../recheck-cycle-1.json` at commit `1b0e9f8`.
    - *Answering reviewer & diversity:* `claude` / `claude-opus-5-5` (`reasoning: "high"`, `251.3s`, transcript `.gdd/runs/plans/2026-12-ro-core-stream-1-rust-cutover/20261202T043422.572Z-advisor/1-claude.stdout`). Cross-family independence achieved vs `gemini-4-neon-high` drafter.
    - *Completeness & results:* `status: "complete"`, `ready: false`, all 7 checks checked (`sources.unavailable: []`), all 11 prior findings (`ADV-0001`–`ADV-0011`) independently verified as `resolved`; 8 new `readiness` (`ADV-0012`–`ADV-0019`) and 1 `advisory` (`ADV-0020`) raised. All 9 repaired in commit `ddd34c0`.
  - **Cycle 2 (Recheck):**
    - *Initiator:* `human-authorized-recheck` (Rodney Willis) via `./gdd run --role advisor --plan .gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md --round 3 --recheck .../recheck-cycle-2.json` at commit `ddd34c0`.
    - *Answering reviewer:* `gemini` / `gemini-4-neon-high` (`reasoning: "high"`, `387.1s`, transcript `.gdd/runs/plans/2026-12-ro-core-stream-1-rust-cutover/20261202T044540.062Z-advisor/1-gemini.stdout`).
    - *Completeness & results:* `status: "complete"`, `ready: false`, all 7 checks checked (`sources.unavailable: []`), 17 prior findings resolved (`ADV-0001`–`ADV-0013`, `ADV-0015`, `ADV-0017`, `ADV-0018`, `ADV-0020`), 3 prior unresolved (`ADV-0014`, `ADV-0016`, `ADV-0019`), and 3 new findings raised (`ADV-0021`, `ADV-0022` `readiness`; `ADV-0023` `advisory`). All 6 repaired in commit `9102a6d`.
  - **Cycle 3 (Recheck):**
    - *Initiator:* `human-authorized-recheck` (Rodney Willis, authorized to continue beyond 2 rounds until ready) via `./gdd run --role advisor --plan .gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md --round 4 --recheck .../recheck-cycle-3.json` at commit `9102a6d`.
    - *Answering reviewer & diversity:* `claude` / `claude-opus-5-5` (`reasoning: "high"`, `212.0s`, transcript `.gdd/runs/plans/2026-12-ro-core-stream-1-rust-cutover/20261202T045849.410Z-advisor/1-claude.stdout`). Cross-family independence achieved vs `gemini-4-neon-high` drafter.
    - *Completeness & results:* `status: "complete"`, `ready: false`, all 7 checks checked, ALL 23 prior findings (`ADV-0001`–`ADV-0023`) independently verified as `resolved`; 1 new `readiness` (`ADV-0024`) and 1 `advisory` (`ADV-0025`) raised.
    - *Repairs applied after Cycle 3:*
      - `ADV-0024`: Extended pre-Slice-1 and Checkpoint 2 coordinator `$CARGO_HOME` pre-warming to cover the full Stream 1 crates.io dependency set (including `clap` and Batch 2 needs) alongside `ro-suite`, and specified that missing cached crates trigger a `finding` + stop for coordinator fetch rather than retrying.
      - `ADV-0025`: Added `Cargo.lock` to Slice 4's swap Work row, noted `members = ["crates/*"]`, and added `Cargo.toml, Cargo.lock` to all crate-introducing `implement` Work rows in Slices 1–6.
  - **Cycle 4 (Recheck):**
    - *Initiator:* `human-authorized-recheck` (Rodney Willis) via `./gdd run --role advisor --plan .gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md --round 5 --recheck .../recheck-cycle-4.json` at commit `d578cc6`.
    - *Answering reviewer:* `gemini` / `gemini-4-neon-high` (`reasoning: "high"`, `176.0s`, transcript `.gdd/runs/plans/2026-12-ro-core-stream-1-rust-cutover/20261202T050337.945Z-advisor/1-gemini.stdout`).
    - *Completeness & results:* `status: "complete"`, `ready: true`, all 7 checks checked (`sources.unavailable: []`), ALL 25 prior findings (`ADV-0001`–`ADV-0025`) verified as `resolved`, `0` new findings, `0` diagnostics. Plan approved for Batch 1 (Slices 1–3) execution.
