//! Closed error types and machine-readable `CON-06` refusal codes for `ro-surfaces`.

use std::fmt;
use thiserror::Error;

/// Closed set of machine-readable `ro-surfaces` / `CON-06` refusal codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SurfaceErrorCode {
    SurfaceHashDrift,
    SurfaceUnownedConflict,
    SurfacePathInvalid,
    SurfaceManifestInvalid,
    UnknownSurfaceTarget,
    SurfaceSymlinkForbidden,
    Io,
}

impl SurfaceErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SurfaceHashDrift => "surface_hash_drift",
            Self::SurfaceUnownedConflict => "surface_unowned_conflict",
            Self::SurfacePathInvalid => "surface_path_invalid",
            Self::SurfaceManifestInvalid => "surface_manifest_invalid",
            Self::UnknownSurfaceTarget => "unknown_surface_target",
            Self::SurfaceSymlinkForbidden => "surface_symlink_forbidden",
            Self::Io => "io_error",
        }
    }
}

impl fmt::Display for SurfaceErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Typed error returned by `ro-surfaces` operations.
#[derive(Debug, Error)]
pub enum SurfaceError {
    #[error(
        "surface_hash_drift: managed file '{path}' was modified locally (expected {expected}, actual {actual}). {guidance}"
    )]
    SurfaceHashDrift {
        path: String,
        expected: String,
        actual: String,
        guidance: String,
    },

    #[error(
        "surface_unowned_conflict: pre-existing file '{path}' is not owned by .ro/surfaces-manifest.json. {guidance}"
    )]
    SurfaceUnownedConflict { path: String, guidance: String },

    #[error("surface_path_invalid: '{path}': {detail}")]
    SurfacePathInvalid { path: String, detail: String },

    #[error("surface_manifest_invalid: {detail}")]
    SurfaceManifestInvalid { detail: String },

    #[error("unknown_surface_target: unrecognized surface target '{target}'")]
    UnknownSurfaceTarget { target: String },

    #[error("surface_symlink_forbidden: refusing to traverse or modify symlink '{path}'")]
    SurfaceSymlinkForbidden { path: String },

    #[error("io_error: {0}")]
    Io(#[from] std::io::Error),
}

impl SurfaceError {
    pub const fn code(&self) -> SurfaceErrorCode {
        match self {
            Self::SurfaceHashDrift { .. } => SurfaceErrorCode::SurfaceHashDrift,
            Self::SurfaceUnownedConflict { .. } => SurfaceErrorCode::SurfaceUnownedConflict,
            Self::SurfacePathInvalid { .. } => SurfaceErrorCode::SurfacePathInvalid,
            Self::SurfaceManifestInvalid { .. } => SurfaceErrorCode::SurfaceManifestInvalid,
            Self::UnknownSurfaceTarget { .. } => SurfaceErrorCode::UnknownSurfaceTarget,
            Self::SurfaceSymlinkForbidden { .. } => SurfaceErrorCode::SurfaceSymlinkForbidden,
            Self::Io(_) => SurfaceErrorCode::Io,
        }
    }
}

impl From<ro_store::error::StoreError> for SurfaceError {
    fn from(err: ro_store::error::StoreError) -> Self {
        match err {
            ro_store::error::StoreError::Io(io_err) => Self::Io(io_err),
            ro_store::error::StoreError::SymlinkOrReparsePointForbidden { path } => {
                Self::SurfaceSymlinkForbidden { path }
            }
            ro_store::error::StoreError::SchemaViolation { detail } => {
                Self::SurfaceManifestInvalid { detail }
            }
            other => Self::SurfaceManifestInvalid {
                detail: other.to_string(),
            },
        }
    }
}
