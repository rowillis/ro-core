//! `code -> behavior -> outcome` traceability, source anchor scanning (`governs:`/`verifies:`),
//! workspace path confinement, and glob/prefix path matching.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use ro_store::error::StoreError;
use ro_store::safe_fs::{read_workspace_file_nofollow, resolve_workspace_rel_path};

use crate::error::CoreError;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct FileAnchors {
    pub governs: BTreeSet<String>,
    pub verifies: BTreeSet<String>,
}

/// Scans UTF-8 source text for `governs: <B-id>` and `verifies: <B-id>` anchors.
/// Supports `//`, `/* ... */`, `<!-- ... -->`, `#`, and comma/whitespace-separated behavior IDs.
pub fn scan_anchors_in_text(text: &str) -> FileAnchors {
    let mut out = FileAnchors::default();
    for line in text.lines() {
        extract_anchor_ids(line, "governs:", &mut out.governs);
        extract_anchor_ids(line, "verifies:", &mut out.verifies);
    }
    out
}

fn extract_anchor_ids(line: &str, marker: &str, dest: &mut BTreeSet<String>) {
    let mut rest = line;
    while let Some(idx) = rest.find(marker) {
        let preceded_by_ident = rest[..idx]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        let after = &rest[idx + marker.len()..];
        if preceded_by_ident {
            rest = after;
            continue;
        }

        let boundary = ["governs:", "verifies:", "-->", "*/", ";"]
            .iter()
            .filter_map(|stop| after.find(stop))
            .min()
            .unwrap_or(after.len());
        let segment = &after[..boundary];

        for raw_token in segment.split(|c: char| c.is_whitespace() || c == ',') {
            let trimmed = raw_token.trim_matches(|c: char| {
                matches!(c, '(' | ')' | '[' | ']' | '{' | '}' | '"' | '\'' | '`')
            });
            if trimmed.is_empty() {
                continue;
            }
            if is_behavior_id_token(trimmed) {
                dest.insert(trimmed.to_string());
            } else {
                break;
            }
        }
        rest = after;
    }
}

fn is_behavior_id_token(token: &str) -> bool {
    let Some(suffix) = token.strip_prefix("B-") else {
        return false;
    };
    !suffix.is_empty()
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn map_safe_fs_error(err: StoreError) -> CoreError {
    match err {
        StoreError::PathTraversal { .. } | StoreError::SymlinkOrReparsePointForbidden { .. } => {
            CoreError::PathOutsideWorkspace {
                detail: err.to_string(),
            }
        }
        StoreError::Io(io_err) => CoreError::Io(io_err),
        other => CoreError::Store(other),
    }
}

/// Reads a workspace-confined file using `O_NOFOLLOW` / `FILE_FLAG_OPEN_REPARSE_POINT`
/// and scans it for `governs:` and `verifies:` anchors.
/// Non-UTF-8 (binary) files yield empty anchors rather than failing audit.
pub fn scan_anchors_in_file(workspace_root: &Path, rel_path: &str) -> Result<FileAnchors, CoreError> {
    let bytes = read_rel_path_within_workspace(workspace_root, rel_path)?;
    match std::str::from_utf8(&bytes) {
        Ok(text) => Ok(scan_anchors_in_text(text)),
        Err(_) => Ok(FileAnchors::default()),
    }
}

/// Validates and resolves `rel_path` strictly inside `workspace_root` via `ro_store::safe_fs`,
/// normalizing backslashes and refusing traversal, absolute/drive/home prefixes, NUL bytes,
/// and symlinks/NTFS reparse points (including dangling symlinks).
pub fn resolve_rel_path_within_workspace(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<PathBuf, CoreError> {
    resolve_workspace_rel_path(workspace_root, rel_path).map_err(map_safe_fs_error)
}

/// Reads a regular file strictly inside `workspace_root` via `ro_store::safe_fs` using
/// `O_NOFOLLOW` / `FILE_FLAG_OPEN_REPARSE_POINT` (never following symlinks or NTFS reparse points).
pub fn read_rel_path_within_workspace(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<Vec<u8>, CoreError> {
    read_workspace_file_nofollow(workspace_root, rel_path).map_err(map_safe_fs_error)
}

/// Verifies that `rel_path` is a clean relative path that does not escape `workspace_root`
/// via `..`, backslashes, absolute/drive/home prefixes, NUL bytes, or symlinks/reparse points
/// (including dangling symlinks).
pub fn ensure_rel_path_within_workspace(workspace_root: &Path, rel_path: &str) -> Result<(), CoreError> {
    resolve_rel_path_within_workspace(workspace_root, rel_path).map(|_| ())
}

/// Matches a normalized forward-slash relative path against a behavior `applies_to` pattern.
/// Supports exact paths, directory prefixes (`dir/`), recursive globs (`dir/**`), and suffix globs (`*.rs`).
pub fn path_matches_pattern(rel_path: &str, pattern: &str) -> bool {
    let norm_path = rel_path.replace('\\', "/");
    let norm_pat = pattern.replace('\\', "/");

    if norm_path == norm_pat {
        return true;
    }
    if let Some(prefix) = norm_pat.strip_suffix("/**") {
        return norm_path == prefix || norm_path.starts_with(&format!("{prefix}/"));
    }
    if let Some(prefix) = norm_pat.strip_suffix('/') {
        return norm_path == prefix || norm_path.starts_with(&format!("{prefix}/"));
    }
    if let Some(suffix) = norm_pat.strip_prefix("*.") {
        return norm_path.ends_with(&format!(".{suffix}"));
    }
    false
}
