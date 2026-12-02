# How to test: Ro-core-stream-1-rust-cutover: Out-of-Band Human Approval and Authority Verifier (GOAL-2026-12-ro-core-stream-1-rust-cutover-out-of)

Observed at: 2026-12-02T07:36:44Z
Repository and producing checkout: `/Users/rodneywillis/development/ro-core-wt-s2` (branch `goal/goal-2026-12-ro-core-stream-1-rust-cutover-out-of`, landing onto `release/rel-2026-12-ro-core-stream-1-batch-1-slices-1-3`)
Source commit: `35d806861ddfb40d243116ecc7c43c4b2364df94` (`cargo test --offline -p ro-authority` source commit `34ca0e11b381b4a7f73b6d273767bb22bc255ea1`, goal closed at `0bdb492a26600416c2dbb6cd7bfdc2de11be045e`)
Origin: `.gdd/plans/2026-12-ro-core-stream-1-rust-cutover.md`; `IDEA-2026-12-del-02-ro-core-rust-cutover` (revision `3`)
Goal status: `satisfied`

## Purpose and prerequisites
QA verifies that `crates/ro-authority` implements `CON-01` out-of-band human confirmation and host trust-root enforcement across `Solo` and `Regulated` modes offline in Rust: Ed25519 `PersonSignedToken` and `SuiteSessionToken` signature/expiry/action-digest checks, interactive `/dev/tty` (`PosixTtyReader`) and trait-abstracted `CONIN$` (`InteractiveConfirmationReader`) prompts vs fail-closed `NonInteractiveReader`, `Regulated` host trust-root verification (`$HOME/.config/ro/authority/<repo-id>.json`), `approved_by != actor`, Four-Eyes Separation of Duties (`SoD`), anti-replay/monotonic `.ro/authority-history.jsonl` lock & key-revocation enforcement, single-use nonce consumption (`.ro/approval-nonces.jsonl`), and immutable `ApprovalReceipt` persistence (`.ro/approval-receipts.jsonl`).

- **Operating envelope:** macOS and Linux POSIX local/offline builds using `cargo test --offline -p ro-authority`; `SystemClock` compiled in non-test builds while `FixedClock` is strictly `#[cfg(test)]`. Native Windows `CONIN$` handle opening/reading via `InteractiveConfirmationReader` targets `windows-latest` CI in Slice 4 while POSIX PTY + mocked reader behavior is exercised locally.
- **Prerequisites & fixtures:** Rust toolchain with pre-warmed `$CARGO_HOME` and pinned `suite-contracts` (`a4f0e0bab022f91f2a87603a899e007f0371e0de`) + `ro-store`. All integration tests run inside isolated `tempfile::TempDir` roots and temporary host-config paths.

## 1. Ed25519 KeyStore, PersonSignedToken, SuiteSessionToken, and tamper/expiry/replay refusals (SC-0001)
Original criterion: `` `cargo test -p ro-authority` verifies Ed25519 key generation/loading via `KeyStore`, `PersonSignedToken` and `SuiteSessionToken` canonical claim signing/verification bound to `action_digest`, `expires_at`, and single-use `nonce`, refusing forged signatures/unknown keys or tampered `.ro/authority-policy.json` mirrors with `approval_token_invalid`, expired tokens with `approval_token_expired`, and reused nonces with `approval_token_replayed`. ``
Purpose: Verifies Ed25519 key generation, encrypted keyfile storage (`EncryptedKeyFile`), `PersonSignedToken`/`SuiteSessionToken` verification bound to `action_digest`/`Clock`, and closed `ApprovalErrorCode` refusals on forged keys, tampered policy mirrors, expiry, mismatched digests, and replayed nonces.
Prerequisites and fixtures: `crates/ro-authority/tests/con01_authority.rs` in `tempfile::TempDir`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-authority sc0001`.
Expected result: Exits `0`, passing `sc0001_keystore_person_and_suite_tokens_forged_tampered_expired_and_replayed` and `sc0001_mismatched_action_digest_and_suite_session_token_refusals`.
Evidence references: `EVD-0011` (`RUN-20261202T071615Z-3fceeb24`), `EVD-0013`, `EVD-0020` (`certification` pass at `35d80686`).
Limits: Exit-only controller runner (`T-7d669ed9`, `results: "exit"`); non-blocking note on `is_valid_nonce` accepting any `8-4-4-4-12` hex UUID without v4 nibble check (`keystore.rs:371-387`) and shared identifier validator in `digest.rs:34-52` / `keystore.rs:43-61`.

## 2. Solo interactive /dev/tty and trait-abstracted CONIN$ confirmation vs non-TTY refusal (SC-0002)
Original criterion: `` `cargo test -p ro-authority` verifies `Solo` mode accepts an interactive confirmation bound to `action_digest` on a live POSIX PTY fixture (and via the trait-abstracted `CONIN$` confirmation reader for `windows-latest` live testing in Slice 4) and refuses non-TTY/piped input without a valid cryptographic token using `approval_out_of_band_required`. ``
Purpose: Verifies `Solo` interactive operator confirmation binds to `action_digest` on a live POSIX PTY slave (`PosixTtyReader`) and simulated `CONIN$` reader (`InteractiveConfirmationReader`), while `NonInteractiveReader` / piped contexts fail closed with `approval_out_of_band_required`.
Prerequisites and fixtures: POSIX PTY master/slave fixture inside `con01_authority.rs`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-authority sc0002`.
Expected result: Exits `0`, passing `sc0002_solo_mode_live_posix_pty_conin_reader_and_non_tty_refusal`.
Evidence references: `EVD-0011`, `EVD-0014`, `EVD-0020`.
Limits: Real Windows console `CONIN$` execution deferred to `windows-latest` CI in Slice 4.

## 3. Regulated cryptographic-only enforcement, host trust root, Four-Eyes SoD, and anti-replay lock (SC-0003)
Original criterion: `` `cargo test -p ro-authority` verifies `Regulated` mode strictly rejects TTY-only confirmations (`approval_out_of_band_required`), fails closed if the host trust root (`$HOME/.config/ro/authority/<repo-id>.json`) is missing or unreadable once `Regulated` is recorded in `.ro/authority-history.jsonl` (`approval_trust_root_missing`), enforces `approved_by != actor` (`approval_self_forbidden`), enforces Four-Eyes persona/role separation (`sod_four_eyes_violation`), and refuses any downgrade from `Regulated` to `Solo` or public-key modification without a valid existing `Regulated` `CON-01` proof. ``
Purpose: Verifies fail-closed `Regulated` enforcement against the out-of-repo host trust root, refusal of TTY shortcuts, self-approval and Four-Eyes SoD guards, unreadable/untrimmed input refusals, and protection against forged receipts or replayed `DowngradedToSolo` / `PolicyUpdated` history rollbacks.
Prerequisites and fixtures: Multi-actor/role fixtures and forged/replayed `.ro/authority-history.jsonl` fixtures in `con01_authority.rs`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-authority sc0003`.
Expected result: Exits `0`, passing all 7 `sc0003*` integration tests (`sc0003_regulated_mode_rejects_tty_fails_closed_on_missing_trust_root_enforces_sod_and_blocks_unauthorized_downgrade`, `sc0003_unreadable_trust_root_and_invalid_update_policy_proofs`, `sc0003_enable_regulated_refuses_overwrite_and_rejects_unvalidated_downgrade_history`, `sc0003_sc0004_update_policy_atomic_trust_root_ordering_key_rotation_and_mirror_cleanup`, `sc0003_regulated_untrimmed_actor_and_unbound_approver_role_rejected`, `sc0003_forged_receipt_and_downgrade_cannot_clear_regulated_lock`, `sc0003_replayed_downgrade_and_policy_rollback_cannot_clear_regulated_lock`).
Evidence references: `EVD-0011`, `EVD-0012` (`WORK-0002` verify), `EVD-0015`, `EVD-0019`, `EVD-0020`, and resolved `FIND-0001..0009`.
Limits: Non-blocking notes recorded on `verifier.rs:478-506` (leading/trailing whitespace on verified approver_id/role stored verbatim without bypassing SoD) and `verifier.rs:767-794` (inherent `.ro/` trust boundary limitation if an unused expired downgrade token exists alongside host trust-root deletion).

## 4. Single-use nonce recording, immutable ApprovalReceipt persistence, and clean refusal state (SC-0004)
Original criterion: `` `cargo test -p ro-authority` verifies every accepted confirmation records its consumed nonce in `.ro/approval-nonces.jsonl` and persists an immutable `ApprovalReceipt` record in `.ro/` via `ro-store`, leaving canonical state untouched on every refusal. ``
Purpose: Verifies every accepted confirmation atomically persists its single-use nonce in `.ro/approval-nonces.jsonl` and `ApprovalReceipt` in `.ro/approval-receipts.jsonl` under `RoStore` lock, while refusals leave audit files byte-identical.
Prerequisites and fixtures: `.ro/` store fixture in `con01_authority.rs`.
Evidence status: already performed with cited current admissible evidence
Steps:
1. Run `cargo test --offline -p ro-authority sc0004`.
Expected result: Exits `0`, passing `sc0004_persists_nonces_and_immutable_receipts_and_leaves_state_untouched_on_refusal` and `sc0003_sc0004_update_policy_atomic_trust_root_ordering_key_rotation_and_mirror_cleanup`.
Evidence references: `EVD-0011`, `EVD-0016`, `EVD-0020`.
Limits: None beyond exit-only controller test aggregation.

## Result worksheet
| Check / criterion | Actual result | Date | Environment | Observations |
| --- | --- | --- | --- | --- |
| 1 / SC-0001 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | `EVD-0011` (`RUN-20261202T071615Z-3fceeb24`) |
| 2 / SC-0002 | Performed (Pass, POSIX PTY + mock CONIN$) | 2026-12-02 | macOS offline `cargo test` | Live Windows `CONIN$` deferred to Slice 4 CI |
| 3 / SC-0003 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | All 7 `sc0003*` tests passed incl. anti-replay lock |
| 4 / SC-0004 | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | Nonce & immutable receipt persistence verified |
| Regression / `ro-store` | Performed (Pass) | 2026-12-02 | macOS offline `cargo test` | 1 unit + 17 integration tests passed at `35d80686` |

## Prior QA observations
None.

## Returning results
Return observations by check number and original criterion identifier.
QA results do not accept the goal, revise criteria or change canonical state; findings and acceptance use the existing controller routes.
