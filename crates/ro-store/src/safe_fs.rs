//! Cross-platform safe filesystem primitives (`CON-06`):
//! - `O_NOFOLLOW` / Windows `FILE_FLAG_OPEN_REPARSE_POINT` safe file opening
//! - NTFS directory junction & symlink/reparse-point detection
//! - Unicode NFD + case-insensitive path collision detection
//! - Case-insensitive workspace skip rules and safe directory scanning

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::error::StoreError;

/// Default case-insensitive workspace skip names (directories and OS metadata files).
pub const DEFAULT_SKIP_NAMES: &[&str] = &[
    ".git",
    ".ro",
    ".gdd",
    "target",
    "node_modules",
    ".ds_store",
    "thumbs.db",
    "desktop.ini",
];

/// Folds a relative path for cross-platform filesystem collision detection:
/// Unicode canonical decomposition (NFD) + lowercase + NFD, so NFC/NFD variants
/// (e.g. macOS APFS) and case-only variants (Windows NTFS / APFS) map to the same key.
pub fn fold_path_for_collision(path: &str) -> String {
    if path.is_ascii() {
        return path.to_ascii_lowercase();
    }
    let decomposed = crate::unicode_nfd::to_nfd(path);
    let lowered = decomposed.to_lowercase();
    crate::unicode_nfd::to_nfd(&lowered)
}

/// Returns `true` if `path` is a symlink or (on Windows) any NTFS reparse point
/// (including symlinks, directory junctions, and mount points) without following it.
pub fn is_symlink_or_reparse_point(path: &Path) -> Result<bool, StoreError> {
    let meta = fs::symlink_metadata(path)?;
    Ok(metadata_is_symlink_or_reparse_point(&meta))
}

#[cfg(unix)]
pub fn metadata_is_symlink_or_reparse_point(meta: &fs::Metadata) -> bool {
    meta.file_type().is_symlink()
}

#[cfg(windows)]
pub fn metadata_is_symlink_or_reparse_point(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    meta.file_type().is_symlink() || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
}

#[cfg(not(any(unix, windows)))]
pub fn metadata_is_symlink_or_reparse_point(meta: &fs::Metadata) -> bool {
    meta.file_type().is_symlink()
}

/// Opens a regular file read-only without following symlinks or NTFS reparse points.
///
/// - On Unix: uses `O_NOFOLLOW` so symlink targets fail with `ELOOP` -> `SymlinkOrReparsePointForbidden`.
/// - On Windows: opens with `FILE_FLAG_OPEN_REPARSE_POINT` and verifies the opened handle's
///   `FILE_ATTRIBUTE_REPARSE_POINT` bit directly (TOCTOU-safe equivalent of `O_NOFOLLOW`).
#[cfg(unix)]
pub fn open_file_nofollow(path: &Path) -> Result<File, StoreError> {
    use std::os::unix::fs::OpenOptionsExt;

    match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
    {
        Ok(file) => {
            let meta = file.metadata()?;
            if meta.file_type().is_symlink() {
                return Err(StoreError::SymlinkOrReparsePointForbidden {
                    path: path.display().to_string(),
                });
            }
            Ok(file)
        }
        Err(err) => {
            if err.raw_os_error() == Some(libc::ELOOP)
                || matches!(is_symlink_or_reparse_point(path), Ok(true))
            {
                return Err(StoreError::SymlinkOrReparsePointForbidden {
                    path: path.display().to_string(),
                });
            }
            Err(StoreError::Io(err))
        }
    }
}

/// Opens a regular file read-only without following symlinks or NTFS reparse points.
#[cfg(windows)]
pub fn open_file_nofollow(path: &Path) -> Result<File, StoreError> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

    if is_symlink_or_reparse_point(path)? {
        return Err(StoreError::SymlinkOrReparsePointForbidden {
            path: path.display().to_string(),
        });
    }

    let file = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;

    let meta = file.metadata()?;
    if metadata_is_symlink_or_reparse_point(&meta) {
        return Err(StoreError::SymlinkOrReparsePointForbidden {
            path: path.display().to_string(),
        });
    }

    Ok(file)
}

#[cfg(not(any(unix, windows)))]
pub fn open_file_nofollow(path: &Path) -> Result<File, StoreError> {
    if is_symlink_or_reparse_point(path)? {
        return Err(StoreError::SymlinkOrReparsePointForbidden {
            path: path.display().to_string(),
        });
    }
    Ok(File::open(path)?)
}

/// Opens `rel_path` strictly inside `workspace_root`, rejecting path traversal (`..`, `.`,
/// empty segments, backslashes normalizing to traversal, root, home, or drive prefixes) and
/// refusing any symlink or NTFS directory junction/reparse point at any intermediate directory
/// or leaf component.
pub fn open_workspace_file_nofollow(
    workspace_root: &Path,
    rel_path: &Path,
) -> Result<File, StoreError> {
    let raw = rel_path.to_str().ok_or_else(|| StoreError::PathTraversal {
        path: rel_path.display().to_string(),
    })?;
    let normalized = normalize_relative_path(raw)?;
    let segments: Vec<&str> = normalized.split('/').collect();

    let mut current = workspace_root.to_path_buf();
    for seg in &segments[..segments.len() - 1] {
        current.push(seg);
        if is_symlink_or_reparse_point(&current)? {
            return Err(StoreError::SymlinkOrReparsePointForbidden {
                path: current.display().to_string(),
            });
        }
    }

    current.push(segments[segments.len() - 1]);
    open_file_nofollow(&current)
}

/// Validates that `rel_path` is a clean relative path confined strictly within `workspace_root`,
/// normalizing backslashes to forward slashes and rejecting traversal (`..`, `.`, empty segments,
/// absolute/drive/home prefixes, NUL bytes) as well as any existing symlink or NTFS reparse point
/// at any intermediate directory or leaf component (including dangling symlinks).
///
/// Returns the resolved `PathBuf` under `workspace_root`.
pub fn resolve_workspace_rel_path(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<PathBuf, StoreError> {
    let normalized = normalize_relative_path(rel_path)?;
    let mut current = workspace_root.to_path_buf();
    let mut missing_ancestor = false;
    for seg in normalized.split('/') {
        current.push(seg);
        if !missing_ancestor {
            match fs::symlink_metadata(&current) {
                Ok(meta) => {
                    if metadata_is_symlink_or_reparse_point(&meta) {
                        return Err(StoreError::SymlinkOrReparsePointForbidden {
                            path: current.display().to_string(),
                        });
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    missing_ancestor = true;
                }
                Err(err) => return Err(StoreError::Io(err)),
            }
        }
    }
    Ok(current)
}

/// Reads a regular file strictly inside `workspace_root` using `O_NOFOLLOW` /
/// `FILE_FLAG_OPEN_REPARSE_POINT`, refusing traversal and any symlink or NTFS reparse point
/// at any intermediate directory or leaf component.
pub fn read_workspace_file_nofollow(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<Vec<u8>, StoreError> {
    let mut file = open_workspace_file_nofollow(workspace_root, Path::new(rel_path))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Normalizes a relative path string to forward slashes and rejects traversal,
/// whitespace-only paths, NUL bytes, absolute/drive/home prefixes, and empty/`.`/`..` segments.
pub fn normalize_relative_path(raw: &str) -> Result<String, StoreError> {
    if raw.is_empty()
        || raw.trim().is_empty()
        || raw.contains('\0')
        || raw.starts_with('/')
        || raw.starts_with('\\')
        || raw == "~"
        || raw.starts_with("~/")
        || raw.starts_with("~\\")
    {
        return Err(StoreError::PathTraversal {
            path: raw.to_string(),
        });
    }
    let bytes = raw.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        return Err(StoreError::PathTraversal {
            path: raw.to_string(),
        });
    }
    let replaced = raw.replace('\\', "/");
    let mut segs = Vec::new();
    for seg in replaced.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(StoreError::PathTraversal {
                path: raw.to_string(),
            });
        }
        segs.push(seg);
    }
    Ok(segs.join("/"))
}

/// Checks a collection of relative paths for exact, case-insensitive, Unicode NFC/NFD,
/// directory-casing, or file-vs-directory prefix collisions (safe across Linux, macOS APFS,
/// and Windows NTFS).
pub fn check_case_insensitive_collisions<S: AsRef<str>>(paths: &[S]) -> Result<(), StoreError> {
    let mut entries: BTreeMap<String, String> = BTreeMap::new();
    let mut files: BTreeMap<String, String> = BTreeMap::new();
    let mut ancestor_dirs: BTreeMap<String, (String, String)> = BTreeMap::new();

    for raw in paths {
        let normalized = normalize_relative_path(raw.as_ref())?;
        let folded = fold_path_for_collision(&normalized);
        if let Some(existing) = entries.insert(folded.clone(), normalized.clone()) {
            return Err(StoreError::PathCaseCollision {
                path: normalized,
                existing,
            });
        }

        let raw_segments: Vec<&str> = normalized.split('/').collect();
        let mut folded_prefix = String::new();
        let mut raw_prefix = String::new();
        for seg in &raw_segments[..raw_segments.len().saturating_sub(1)] {
            let folded_seg = fold_path_for_collision(seg);
            if !folded_prefix.is_empty() {
                folded_prefix.push('/');
                raw_prefix.push('/');
            }
            folded_prefix.push_str(&folded_seg);
            raw_prefix.push_str(seg);
            if let Some(existing) = files.get(&folded_prefix) {
                return Err(StoreError::PathCaseCollision {
                    path: normalized,
                    existing: existing.clone(),
                });
            }
            if let Some((existing_raw_dir, existing_source)) = ancestor_dirs.get(&folded_prefix) {
                if existing_raw_dir != &raw_prefix {
                    return Err(StoreError::PathCaseCollision {
                        path: normalized,
                        existing: existing_source.clone(),
                    });
                }
            } else {
                ancestor_dirs.insert(
                    folded_prefix.clone(),
                    (raw_prefix.clone(), normalized.clone()),
                );
            }
        }

        if let Some((_, existing)) = ancestor_dirs.get(&folded) {
            return Err(StoreError::PathCaseCollision {
                path: normalized,
                existing: existing.clone(),
            });
        }
        files.insert(folded, normalized);
    }

    Ok(())
}

/// Case-insensitive workspace skip rules (consistent on POSIX and Windows).
#[derive(Debug, Clone)]
pub struct SkipRules {
    folded_names: BTreeSet<String>,
}

impl Default for SkipRules {
    fn default() -> Self {
        Self::new(DEFAULT_SKIP_NAMES.iter().copied())
    }
}

impl SkipRules {
    pub fn new<I, S>(names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let folded_names = names
            .into_iter()
            .map(|n| fold_path_for_collision(n.as_ref()))
            .collect();
        Self { folded_names }
    }

    pub fn with_extra<I, S>(mut self, names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        for name in names {
            self.folded_names.insert(fold_path_for_collision(name.as_ref()));
        }
        self
    }

    /// Returns `true` if `entry_name` matches a skip rule case-insensitively (and NFD-normalized).
    pub fn should_skip_name(&self, entry_name: &str) -> bool {
        self.folded_names
            .contains(&fold_path_for_collision(entry_name))
    }
}

/// Policy controlling how `scan_workspace_files` handles symlinks and NTFS reparse points.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReparsePointPolicy {
    /// Skip symlinks and NTFS junctions/reparse points without descending into them.
    Skip,
    /// Fail closed with `SymlinkOrReparsePointForbidden` when any symlink or reparse point is encountered.
    Refuse,
}

/// Recursively scans regular files under `workspace_root` while applying case-insensitive
/// `skip_rules`, honoring `reparse_policy` (never traversing symlinks or NTFS directory junctions),
/// and rejecting any case-insensitive or Unicode normalization collisions.
pub fn scan_workspace_files(
    workspace_root: &Path,
    skip_rules: &SkipRules,
    reparse_policy: ReparsePointPolicy,
) -> Result<Vec<String>, StoreError> {
    let mut collected = Vec::new();
    scan_dir_recursive(workspace_root, "", skip_rules, reparse_policy, &mut collected)?;
    collected.sort();
    check_case_insensitive_collisions(&collected)?;
    Ok(collected)
}

fn scan_dir_recursive(
    dir: &Path,
    rel_prefix: &str,
    skip_rules: &SkipRules,
    reparse_policy: ReparsePointPolicy,
    out: &mut Vec<String>,
) -> Result<(), StoreError> {
    let mut entries: Vec<_> = fs::read_dir(dir)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy();
        if skip_rules.should_skip_name(&name) {
            continue;
        }

        let full_path = entry.path();
        let rel = if rel_prefix.is_empty() {
            name.into_owned()
        } else {
            format!("{rel_prefix}/{name}")
        };

        let meta = fs::symlink_metadata(&full_path)?;
        if metadata_is_symlink_or_reparse_point(&meta) {
            match reparse_policy {
                ReparsePointPolicy::Skip => continue,
                ReparsePointPolicy::Refuse => {
                    return Err(StoreError::SymlinkOrReparsePointForbidden { path: rel });
                }
            }
        }

        if meta.is_dir() {
            scan_dir_recursive(&full_path, &rel, skip_rules, reparse_policy, out)?;
        } else if meta.is_file() {
            out.push(rel);
        }
    }

    Ok(())
}
