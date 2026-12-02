//! Canonical action digests, deterministic `<repo-id>` derivation, and host trust-root paths.

use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::error::AuthorityError;

/// Computes a canonical `sha256:<hex>` action digest over action kind, subject, and canonical payload bytes.
pub fn compute_action_digest(action: &str, subject: &str, payload_bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(action.as_bytes());
    hasher.update([0u8]);
    hasher.update(subject.as_bytes());
    hasher.update([0u8]);
    hasher.update(payload_bytes);
    format!("sha256:{}", hex::encode(hasher.finalize()))
}

/// Derives `<repo-id>` deterministically as `repo-<first-16-hex-of-sha256(initial-git-root-commit-sha)>`.
pub fn derive_repo_id_from_root_commit(root_commit_sha: &str) -> Result<String, AuthorityError> {
    let trimmed = root_commit_sha.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AuthorityError::token_invalid(format!(
            "invalid git root commit sha for repo_id derivation: {root_commit_sha:?}"
        )));
    }
    let normalized = trimmed.to_ascii_lowercase();
    let digest = hex::encode(Sha256::digest(normalized.as_bytes()));
    Ok(format!("repo-{}", &digest[..16]))
}

/// Validates that a repository identifier is safe for use as a filename component.
pub fn validate_repo_id(repo_id: &str) -> Result<(), AuthorityError> {
    if repo_id.is_empty()
        || repo_id.trim() != repo_id
        || repo_id == "."
        || repo_id == ".."
        || repo_id.contains('/')
        || repo_id.contains('\\')
        || repo_id.contains("..")
        || repo_id.contains('\0')
        || !repo_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(AuthorityError::token_invalid(format!(
            "invalid repo_id: {repo_id:?}"
        )));
    }
    Ok(())
}

/// Resolves the out-of-repo host trust-root path `<home_dir>/.config/ro/authority/<repo-id>.json`.
pub fn host_trust_root_path(home_dir: &Path, repo_id: &str) -> Result<PathBuf, AuthorityError> {
    validate_repo_id(repo_id)?;
    Ok(home_dir
        .join(".config")
        .join("ro")
        .join("authority")
        .join(format!("{repo_id}.json")))
}
