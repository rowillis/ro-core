//! `code -> behavior -> outcome` traceability, source anchor scanning (`governs:`/`verifies:`),
//! workspace path confinement, and glob/prefix path matching.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path};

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

/// Reads a workspace-confined file and scans it for `governs:` and `verifies:` anchors.
/// Non-UTF-8 (binary) files yield empty anchors rather than failing audit.
pub fn scan_anchors_in_file(workspace_root: &Path, rel_path: &str) -> Result<FileAnchors, CoreError> {
    ensure_rel_path_within_workspace(workspace_root, rel_path)?;
    let full_path = workspace_root.join(rel_path);
    let bytes = fs::read(&full_path)?;
    match std::str::from_utf8(&bytes) {
        Ok(text) => Ok(scan_anchors_in_text(text)),
        Err(_) => Ok(FileAnchors::default()),
    }
}

/// Verifies that `rel_path` is a clean relative path that does not escape `workspace_root`
/// via `..`, absolute paths, Windows drive prefixes, NUL bytes, or out-of-workspace symlinks.
pub fn ensure_rel_path_within_workspace(workspace_root: &Path, rel_path: &str) -> Result<(), CoreError> {
    if rel_path.is_empty()
        || rel_path.trim().is_empty()
        || rel_path.contains('\0')
        || rel_path.starts_with('/')
        || rel_path.starts_with('\\')
        || (rel_path.len() >= 2 && rel_path.as_bytes()[1] == b':')
    {
        return Err(CoreError::PathOutsideWorkspace {
            detail: format!("invalid or absolute path: {rel_path:?}"),
        });
    }

    let path = Path::new(rel_path);
    for comp in path.components() {
        match comp {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(CoreError::PathOutsideWorkspace {
                    detail: format!("path traversal or non-relative component in {rel_path:?}"),
                });
            }
        }
    }

    // If the target or any existing ancestor exists, confirm its canonical path stays under workspace_root.
    if let Ok(canon_root) = fs::canonicalize(workspace_root) {
        let candidate = workspace_root.join(path);
        let mut probe = candidate.as_path();
        loop {
            if probe.exists() {
                if let Ok(canon_probe) = fs::canonicalize(probe) {
                    if !canon_probe.starts_with(&canon_root) {
                        return Err(CoreError::PathOutsideWorkspace {
                            detail: format!(
                                "path {rel_path:?} resolves outside workspace root via symlink"
                            ),
                        });
                    }
                }
                break;
            }
            match probe.parent() {
                Some(parent) if !parent.as_os_str().is_empty() => probe = parent,
                _ => break,
            }
        }
    }

    Ok(())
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
