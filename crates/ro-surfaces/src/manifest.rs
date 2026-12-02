//! Surface manifest data structures, path validation, and crash-safe persistence (`CON-06`).

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use ro_store::atomic::{atomic_write_json, read_json};
use serde::{Deserialize, Serialize};

use crate::error::SurfaceError;
use crate::templates::MANAGED_SURFACE_ROOTS;

pub const MANIFEST_SCHEMA_VERSION: &str = "1.0";
pub const MANIFEST_REL_PATH: &str = ".ro/surfaces-manifest.json";
pub const GENERATOR_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Canonical `.ro/surfaces-manifest.json` inventory tracking SHA-256 ownership of managed surfaces.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SurfaceManifest {
    pub schema_version: String,
    pub generator_version: String,
    pub entries: Vec<SurfaceManifestEntry>,
}

/// Single SHA-256 ownership entry inside `.ro/surfaces-manifest.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SurfaceManifestEntry {
    pub path: String,
    pub sha256: String,
    pub generator_version: String,
    pub template_id: String,
}

/// Returns `true` if `digest` is a 64-character lowercase ASCII hexadecimal SHA-256 digest.
pub fn is_valid_sha256_hex(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Validates that `rel_path` is a normalized relative forward-slash path strictly inside
/// the closed set of `MANAGED_SURFACE_ROOTS` with no traversal, drive prefixes, or backslashes.
pub fn validate_managed_path(rel_path: &str) -> Result<(), SurfaceError> {
    if rel_path.is_empty() {
        return Err(SurfaceError::SurfacePathInvalid {
            path: rel_path.to_string(),
            detail: "path must not be empty".to_string(),
        });
    }
    if rel_path.contains('\0') {
        return Err(SurfaceError::SurfacePathInvalid {
            path: rel_path.to_string(),
            detail: "path must not contain NUL bytes".to_string(),
        });
    }
    if rel_path.contains('\\') {
        return Err(SurfaceError::SurfacePathInvalid {
            path: rel_path.to_string(),
            detail: "path must use forward slashes '/'".to_string(),
        });
    }
    if rel_path.starts_with('/') || rel_path.ends_with('/') {
        return Err(SurfaceError::SurfacePathInvalid {
            path: rel_path.to_string(),
            detail: "path must be relative and must not start or end with '/'".to_string(),
        });
    }
    if rel_path.contains(':') {
        return Err(SurfaceError::SurfacePathInvalid {
            path: rel_path.to_string(),
            detail: "path must not contain drive or stream separator ':'".to_string(),
        });
    }

    for seg in rel_path.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(SurfaceError::SurfacePathInvalid {
                path: rel_path.to_string(),
                detail: format!("invalid path segment '{seg}'"),
            });
        }
    }

    let in_managed_root = MANAGED_SURFACE_ROOTS.iter().any(|root| {
        if root.ends_with('/') {
            rel_path.starts_with(root)
        } else {
            rel_path == *root
        }
    });

    if !in_managed_root {
        return Err(SurfaceError::SurfacePathInvalid {
            path: rel_path.to_string(),
            detail: "path is outside the closed set of managed surface roots".to_string(),
        });
    }

    Ok(())
}

/// Verifies that no existing component along `rel_path` under `workspace_root` is a symlink.
pub(crate) fn check_no_symlinks_on_rel_path(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<(), SurfaceError> {
    let mut current = workspace_root.to_path_buf();
    for segment in rel_path.split('/') {
        current.push(segment);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(SurfaceError::SurfaceSymlinkForbidden {
                        path: rel_path.to_string(),
                    });
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                break;
            }
            Err(err) => return Err(SurfaceError::Io(err)),
        }
    }
    Ok(())
}

impl SurfaceManifest {
    pub fn empty(generator_version: impl Into<String>) -> Self {
        Self {
            schema_version: MANIFEST_SCHEMA_VERSION.to_string(),
            generator_version: generator_version.into(),
            entries: Vec::new(),
        }
    }

    /// Validates schema version, SHA-256 digests, managed surface root bounds, and
    /// case-folded path uniqueness.
    pub fn validate(&self) -> Result<(), SurfaceError> {
        if self.schema_version != MANIFEST_SCHEMA_VERSION {
            return Err(SurfaceError::SurfaceManifestInvalid {
                detail: format!(
                    "unsupported manifest schema_version '{}' (expected '{}')",
                    self.schema_version, MANIFEST_SCHEMA_VERSION
                ),
            });
        }
        if self.generator_version.trim().is_empty() {
            return Err(SurfaceError::SurfaceManifestInvalid {
                detail: "generator_version must not be empty".to_string(),
            });
        }

        let mut seen_folded: HashMap<String, &str> = HashMap::with_capacity(self.entries.len());
        for entry in &self.entries {
            validate_managed_path(&entry.path)?;

            let folded = entry.path.to_ascii_lowercase();
            if let Some(existing) = seen_folded.insert(folded, entry.path.as_str()) {
                return Err(SurfaceError::SurfacePathInvalid {
                    path: entry.path.clone(),
                    detail: format!("duplicate or case-folded collision with '{existing}'"),
                });
            }

            if !is_valid_sha256_hex(&entry.sha256) {
                return Err(SurfaceError::SurfaceManifestInvalid {
                    detail: format!(
                        "entry '{}' has invalid sha256 digest '{}'",
                        entry.path, entry.sha256
                    ),
                });
            }
            if entry.generator_version.trim().is_empty() {
                return Err(SurfaceError::SurfaceManifestInvalid {
                    detail: format!("entry '{}' has empty generator_version", entry.path),
                });
            }
            if entry.template_id.trim().is_empty() {
                return Err(SurfaceError::SurfaceManifestInvalid {
                    detail: format!("entry '{}' has empty template_id", entry.path),
                });
            }
        }

        Ok(())
    }

    /// Loads and validates `.ro/surfaces-manifest.json` if it exists.
    pub fn load(workspace_root: &Path) -> Result<Option<Self>, SurfaceError> {
        check_no_symlinks_on_rel_path(workspace_root, MANIFEST_REL_PATH)?;
        let path = workspace_root.join(MANIFEST_REL_PATH);
        match fs::symlink_metadata(&path) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(SurfaceError::SurfaceSymlinkForbidden {
                        path: MANIFEST_REL_PATH.to_string(),
                    });
                }
                if !meta.is_file() {
                    return Err(SurfaceError::SurfaceManifestInvalid {
                        detail: format!("{MANIFEST_REL_PATH} is not a regular file"),
                    });
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(SurfaceError::Io(err)),
        }

        let manifest: Self = read_json(&path)?;
        manifest.validate()?;
        Ok(Some(manifest))
    }

    /// Validates and atomically writes `.ro/surfaces-manifest.json` with `fsync`.
    pub fn save(&self, workspace_root: &Path) -> Result<(), SurfaceError> {
        self.validate()?;
        check_no_symlinks_on_rel_path(workspace_root, MANIFEST_REL_PATH)?;
        let path = workspace_root.join(MANIFEST_REL_PATH);
        atomic_write_json(&path, self)?;
        Ok(())
    }
}
