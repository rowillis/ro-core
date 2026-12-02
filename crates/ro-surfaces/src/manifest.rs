//! Surface manifest data structures, path validation, and crash-safe persistence (`CON-06`).

use std::io::Read;
use std::path::Path;

use ro_store::atomic::atomic_write_json;
use ro_store::error::StoreError;
use ro_store::safe_fs::{
    check_case_insensitive_collisions, is_symlink_or_reparse_point, open_workspace_file_nofollow,
};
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

/// Verifies that no existing component along `rel_path` under `workspace_root` is a symlink
/// or Windows NTFS reparse point (including directory junctions).
pub(crate) fn check_no_symlinks_on_rel_path(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<(), SurfaceError> {
    let mut current = workspace_root.to_path_buf();
    for segment in rel_path.split('/') {
        current.push(segment);
        match is_symlink_or_reparse_point(&current) {
            Ok(true) => {
                return Err(SurfaceError::SurfaceSymlinkForbidden {
                    path: rel_path.to_string(),
                });
            }
            Ok(false) => {}
            Err(StoreError::Io(err)) if err.kind() == std::io::ErrorKind::NotFound => {
                break;
            }
            Err(err) => return Err(err.into()),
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

        for entry in &self.entries {
            validate_managed_path(&entry.path)?;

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

        let entry_paths: Vec<&str> = self.entries.iter().map(|e| e.path.as_str()).collect();
        if let Err(err) = check_case_insensitive_collisions(&entry_paths) {
            return Err(match err {
                StoreError::PathCaseCollision { path, existing } => {
                    SurfaceError::SurfacePathInvalid {
                        path,
                        detail: format!("duplicate or case-folded collision with '{existing}'"),
                    }
                }
                StoreError::PathTraversal { path } => SurfaceError::SurfacePathInvalid {
                    path,
                    detail: "path traversal or invalid segment".to_string(),
                },
                other => SurfaceError::from(other),
            });
        }

        Ok(())
    }

    /// Loads and validates `.ro/surfaces-manifest.json` if it exists.
    pub fn load(workspace_root: &Path) -> Result<Option<Self>, SurfaceError> {
        check_no_symlinks_on_rel_path(workspace_root, MANIFEST_REL_PATH)?;
        let mut file = match open_workspace_file_nofollow(workspace_root, Path::new(MANIFEST_REL_PATH))
        {
            Ok(file) => file,
            Err(StoreError::Io(err)) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok(None);
            }
            Err(StoreError::SymlinkOrReparsePointForbidden { .. }) => {
                return Err(SurfaceError::SurfaceSymlinkForbidden {
                    path: MANIFEST_REL_PATH.to_string(),
                });
            }
            Err(err) => return Err(err.into()),
        };

        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(SurfaceError::SurfaceManifestInvalid {
                detail: format!("{MANIFEST_REL_PATH} is not a regular file"),
            });
        }

        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let manifest: Self = serde_json::from_slice(&bytes).map_err(|err| {
            SurfaceError::SurfaceManifestInvalid {
                detail: format!("{MANIFEST_REL_PATH}: {err}"),
            }
        })?;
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
