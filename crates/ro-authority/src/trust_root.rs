//! Out-of-repo host trust root, `.ro/authority-history.jsonl`, `.ro/approval-nonces.jsonl`, and `.ro/approval-receipts.jsonl`.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use ro_store::atomic::{atomic_write_json, read_jsonl_events, sha256_hex};
use serde::{Deserialize, Serialize};
use suite_contracts::approval::{ApprovalProof, ApprovalReceipt, AuthorityPolicy, SoDMode};

use crate::error::AuthorityError;
use crate::keystore::verify_ed25519_hex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthorityHistoryEvent {
    SoloBaselineInitialized,
    RegulatedEnabled,
    PolicyUpdated,
    DowngradedToSolo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuthorityHistoryEntry {
    pub schema_version: String,
    pub entry_id: String,
    pub repo_id: String,
    pub event: AuthorityHistoryEvent,
    pub sod_mode: SoDMode,
    pub policy_digest: String,
    pub recorded_at: u64,
    pub receipt_id: Option<String>,
    pub signature_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_snapshot: Option<AuthorityPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_proof: Option<ApprovalProof>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConsumedNonceRecord {
    pub schema_version: String,
    pub approver_id: String,
    pub nonce: String,
    pub action_digest: String,
    pub expires_at: u64,
    pub consumed_at: u64,
}

pub fn authority_history_path(ro_dir: &Path) -> PathBuf {
    ro_dir.join("authority-history.jsonl")
}

pub fn approval_nonces_path(ro_dir: &Path) -> PathBuf {
    ro_dir.join("approval-nonces.jsonl")
}

pub fn approval_receipts_path(ro_dir: &Path) -> PathBuf {
    ro_dir.join("approval-receipts.jsonl")
}

pub fn authority_policy_mirror_path(ro_dir: &Path) -> PathBuf {
    ro_dir.join("authority-policy.json")
}

pub fn read_authority_history(ro_dir: &Path) -> Result<Vec<AuthorityHistoryEntry>, AuthorityError> {
    let entries: Vec<AuthorityHistoryEntry> = read_jsonl_events(&authority_history_path(ro_dir))?;
    Ok(entries)
}

pub fn read_consumed_nonces(ro_dir: &Path) -> Result<Vec<ConsumedNonceRecord>, AuthorityError> {
    let nonces: Vec<ConsumedNonceRecord> = read_jsonl_events(&approval_nonces_path(ro_dir))?;
    Ok(nonces)
}

pub fn read_approval_receipts(ro_dir: &Path) -> Result<Vec<ApprovalReceipt>, AuthorityError> {
    let receipts: Vec<ApprovalReceipt> = read_jsonl_events(&approval_receipts_path(ro_dir))?;
    Ok(receipts)
}

pub fn canonical_policy_digest(policy: &AuthorityPolicy) -> Result<String, AuthorityError> {
    let payload = policy
        .canonical_signing_payload()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    Ok(format!("sha256:{}", sha256_hex(&payload)))
}

/// Verifies that `policy.policy_signature_hex` is a valid Ed25519 signature from at least one
/// trusted approver or suite issuer key in `trust_keys_source`.
pub fn verify_policy_signature(
    policy: &AuthorityPolicy,
    trust_keys_source: &AuthorityPolicy,
) -> Result<(), AuthorityError> {
    if policy.policy_signature_hex.is_empty() {
        return Err(AuthorityError::token_invalid(
            "authority policy is missing policy_signature_hex",
        ));
    }
    let payload = policy
        .canonical_signing_payload()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;

    let all_keys = trust_keys_source
        .trusted_approver_keys
        .values()
        .chain(trust_keys_source.trusted_suite_issuer_keys.values());

    for pubkey_hex in all_keys {
        if verify_ed25519_hex(pubkey_hex, &payload, &policy.policy_signature_hex).is_ok() {
            return Ok(());
        }
    }

    Err(AuthorityError::token_invalid(
        "authority policy signature did not verify against any trusted host key",
    ))
}

/// Reads the host trust root policy if it exists.
///
/// Returns `Ok(None)` strictly when the file does not exist (`NotFound`).
/// Returns `ApprovalTrustRootMissing` on permission/unreadable I/O errors.
/// Returns `ApprovalTokenInvalid` if the file is present but malformed or fails validation.
pub fn read_host_trust_root(
    trust_root_path: &Path,
) -> Result<Option<AuthorityPolicy>, AuthorityError> {
    let bytes = match fs::read(trust_root_path) {
        Ok(b) => b,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => {
            return Err(AuthorityError::trust_root_missing(format!(
                "host trust root {} is unreadable: {err}",
                trust_root_path.display()
            )));
        }
    };
    let policy: AuthorityPolicy = serde_json::from_slice(&bytes).map_err(|err| {
        AuthorityError::token_invalid(format!(
            "host trust root {} is malformed JSON: {err}",
            trust_root_path.display()
        ))
    })?;
    policy
        .validate()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    Ok(Some(policy))
}

#[cfg(unix)]
fn set_trust_root_permissions(path: &Path) -> Result<(), AuthorityError> {
    use std::os::unix::fs::PermissionsExt;
    if let Some(parent) = path.parent() {
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
    }
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_trust_root_permissions(_path: &Path) -> Result<(), AuthorityError> {
    Ok(())
}

/// Atomically writes the host trust root policy with `0600` permissions on POSIX.
pub fn write_host_trust_root(
    trust_root_path: &Path,
    policy: &AuthorityPolicy,
) -> Result<(), AuthorityError> {
    policy
        .validate()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    atomic_write_json(trust_root_path, policy)?;
    set_trust_root_permissions(trust_root_path)?;
    Ok(())
}
