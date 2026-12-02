# `suite-contracts` Pinned Dependency Record

Pre-Slice-1 coordinator handover for `/Users/rodneywillis/development/ro-suite/crates/suite-contracts`.

## Pinned Revision & Cargo Cache

- **Repository:** `/Users/rodneywillis/development/ro-suite`
- **Pinned Commit SHA (`main`):** `a4f0e0bab022f91f2a87603a899e007f0371e0de`
- **Schema Version:** `CONTRACT_SCHEMA_VERSION = "0.1.0"`
- **Batch 1 (Slices 1–3) Dependency:**
  ```toml
  suite-contracts = { git = "file:///Users/rodneywillis/development/ro-suite", rev = "a4f0e0bab022f91f2a87603a899e007f0371e0de" }
  ```
- **Planned Slice 4 (Batch 2, after Checkpoint 2 GitHub push) Dependency:**
  ```toml
  suite-contracts = { git = "https://github.com/rowillis/ro-suite.git", rev = "a4f0e0bab022f91f2a87603a899e007f0371e0de" }
  ```
- **Verification in `ro-suite`:** `cargo test --manifest-path /Users/rodneywillis/development/ro-suite/Cargo.toml` (`4 passed; 0 failed`).
- **Pre-warmed Crates.io Dependencies Verified Offline (`cargo check --offline`):**
  - `serde = { version = "1", features = ["derive"] }` (`1.0.229`)
  - `serde_json = "1"` (`1.0.154`)
  - `sha2 = "0.10"` (`0.10.9`)
  - `ed25519-dalek = { version = "2", features = ["rand_core"] }` (`2.2.0`)
  - `rusqlite = { version = "0.32", features = ["bundled"] }` (`0.32.1`)
  - `zip = "2"` (`2.6.1`)
  - `tempfile = "3"` (`3.27.0`)
  - `libc = "0.2"` (`0.2.191`)
  - `thiserror = "2"` (`2.0.21`)
  - `hex = "0.4"` (`0.4.3`)
  - `rand = "0.8"` (`0.8.8`)
  - `windows-sys = { version = "0.59", features = ["Win32_Storage_FileSystem", "Win32_System_IO", "Win32_Foundation"] }` (`0.59.0`)
  - `clap = { version = "4", features = ["derive"] }` (`4.6.10`)

## Public API Surface (`suite_contracts`)

- Root:
  - `pub const CONTRACT_SCHEMA_VERSION: &str = "0.1.0";`
  - `pub struct ContractValidationError { pub field: &'static str, pub message: &'static str }`
- `suite_contracts::approval`:
  - `SoDMode`: `Solo` | `Regulated` (`serde(rename_all = "snake_case")`)
  - `ApprovalProofKind`: `TtyInteractiveAck` | `PersonSignedToken` | `SuiteSessionToken` (`serde(rename_all = "snake_case")`)
  - `PersonSignedToken`: `{ schema_version, approver_id, role, action_digest, issued_at: u64, expires_at: u64, nonce, public_key_hex, signature_hex }`, `canonical_signing_payload()`, `validate()`
  - `SuiteSessionClaims`: `{ schema_version, issuer_id, approver_id, role, action_digest, issued_at: u64, expires_at: u64, nonce }`, `canonical_signing_payload()`, `validate()`
  - `SuiteSessionToken`: `{ claims: SuiteSessionClaims, signature_hex }`, `validate()`
  - `ApprovalProof`: tagged enum `TtyInteractiveAck { approver_id, ack_at: u64 }` | `PersonSigned(PersonSignedToken)` | `SuiteSession(SuiteSessionToken)`, `proof_kind()`, `validate()`
  - `ApprovalReceipt`: `{ schema_version, receipt_id, actor, approver_id, role, proof_kind, action_digest, issued_at: u64, expires_at: u64, verified_at: u64, sod_mode, nonce }`, `validate()`
  - `AuthorityPolicy`: `{ schema_version, repo_id, sod_mode, trusted_approver_keys: BTreeMap<String, String>, trusted_suite_issuer_keys: BTreeMap<String, String>, four_eyes_roles: BTreeMap<String, String>, policy_signature_hex }`, `canonical_signing_payload()`, `validate()`
  - `ApprovalErrorCode`: `ApprovalSelfForbidden`, `ApprovalTokenInvalid`, `ApprovalTokenExpired`, `ApprovalOutOfBandRequired`, `SodFourEyesViolation`, `ApprovalTrustRootMissing`, `ApprovalTokenReplayed` (`.as_str()` returns lowercase `snake_case`)
- `suite_contracts::mcp`:
  - `McpToolCapability`: `ReadOnly` | `StagedMutation`
  - `McpToolDescriptor`: `{ name, capability, description, input_schema: serde_json::Value }`, `validate()`
  - `McpCapabilityManifest`: `{ schema_version, tools }`, `validate()`
  - `StagedChangeEntry`: `{ path, op, before_digest: Option<String>, after_digest: Option<String>, diff_summary }`, `validate()`
  - `StagedMutationEnvelope`: `{ schema_version, stage_id, tool, actor, action_digest, summary, changes, issued_at: u64, expires_at: u64 }`, `validate()`
  - `McpErrorCode`: `ToolNotAllowlisted`, `PathOutsideWorkspace`, `UnpinnedConfigPathForbidden`, `TestClockUnavailableInReleaseBuild`
- `suite_contracts::handoff`:
  - `OutcomeOrigin`: `Product` | `Engineering` | `Platform`
  - `PinnedOutcome`: `{ outcome_id, version: u32, statement, origin, success_metrics: Vec<String> }`, `validate()`
  - `NfrToleranceBand`: `{ metric, target: f64, soft_warn: f64, hard_ceiling: f64 }`, `validate()`
  - `ScopedJourney`: `{ journey_id, title, actors: Vec<String>, failure_recovery }`, `validate()`
  - `DeliverableHandoff`: `{ schema_version, deliverable_id, version: u32, target_repo, pinned_outcomes, journeys, done_means, components, contracts, adrs, nfr_bands, non_goals }`, `validate()`
- `suite_contracts::provenance`:
  - `GoalProvenanceKind`: `Planned` | `TrackedUnplanned` | `EmergencyHotfix` | `Unlinked` (`kebab-case`)
  - `GoalProvenance`: `{ kind, deliverable_ref: Option<String>, tracker_ref: Option<String>, accountable_owner, break_glass_reason: Option<String>, reconciliation_ref: Option<String> }`, `validate()`
  - `PrGatePolicy`: `Advisory` | `Governed`
