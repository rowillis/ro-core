//! Error types and machine-readable `CON-05` refusal codes for `ro-store`.

use std::fmt;
use thiserror::Error;

/// Closed set of machine-readable `ro-store` / `CON-05` refusal codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StoreErrorCode {
    LockContentionTimeout,
    ArchivePathTraversal,
    ArchiveSymlinkForbidden,
    ArchiveGitDirForbidden,
    ArchiveCaseCollision,
    ArchiveDigestMismatch,
    ArchiveInvalid,
    SymlinkOrReparsePointForbidden,
    PathCaseCollision,
    PathTraversal,
    SchemaViolation,
    CorruptEventLog,
    IndexError,
    Io,
}

impl StoreErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::LockContentionTimeout => "lock_contention_timeout",
            Self::ArchivePathTraversal => "archive_path_traversal",
            Self::ArchiveSymlinkForbidden => "archive_symlink_forbidden",
            Self::ArchiveGitDirForbidden => "archive_git_dir_forbidden",
            Self::ArchiveCaseCollision => "archive_case_collision",
            Self::ArchiveDigestMismatch => "archive_digest_mismatch",
            Self::ArchiveInvalid => "archive_invalid",
            Self::SymlinkOrReparsePointForbidden => "symlink_or_reparse_point_forbidden",
            Self::PathCaseCollision => "path_case_collision",
            Self::PathTraversal => "path_traversal",
            Self::SchemaViolation => "schema_violation",
            Self::CorruptEventLog => "corrupt_event_log",
            Self::IndexError => "index_error",
            Self::Io => "io_error",
        }
    }
}

impl fmt::Display for StoreErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Typed error returned by `ro-store` operations.
#[derive(Debug, Error)]
pub enum StoreError {
    #[error("lock contention timeout on {path} after {timeout_ms}ms")]
    LockContentionTimeout { path: String, timeout_ms: u64 },

    #[error("archive path traversal rejected: {entry}")]
    ArchivePathTraversal { entry: String },

    #[error("archive symlink or special file forbidden: {entry}")]
    ArchiveSymlinkForbidden { entry: String },

    #[error("archive .git path forbidden: {entry}")]
    ArchiveGitDirForbidden { entry: String },

    #[error("archive duplicate or case-folded path collision: {entry} collides with {existing}")]
    ArchiveCaseCollision { entry: String, existing: String },

    #[error("archive digest mismatch for {target}: expected {expected}, actual {actual}")]
    ArchiveDigestMismatch {
        target: String,
        expected: String,
        actual: String,
    },

    #[error("invalid archive: {detail}")]
    ArchiveInvalid { detail: String },

    #[error("symlink or reparse point forbidden: {path}")]
    SymlinkOrReparsePointForbidden { path: String },

    #[error("case-insensitive path collision: {path} collides with {existing}")]
    PathCaseCollision { path: String, existing: String },

    #[error("path traversal rejected: {path}")]
    PathTraversal { path: String },

    #[error("schema violation: {detail}")]
    SchemaViolation { detail: String },

    #[error("corrupt event log at {path} line {line}: {detail}")]
    CorruptEventLog {
        path: String,
        line: usize,
        detail: String,
    },

    #[error("index error: {detail}")]
    IndexError { detail: String },

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

impl StoreError {
    pub const fn code(&self) -> StoreErrorCode {
        match self {
            Self::LockContentionTimeout { .. } => StoreErrorCode::LockContentionTimeout,
            Self::ArchivePathTraversal { .. } => StoreErrorCode::ArchivePathTraversal,
            Self::ArchiveSymlinkForbidden { .. } => StoreErrorCode::ArchiveSymlinkForbidden,
            Self::ArchiveGitDirForbidden { .. } => StoreErrorCode::ArchiveGitDirForbidden,
            Self::ArchiveCaseCollision { .. } => StoreErrorCode::ArchiveCaseCollision,
            Self::ArchiveDigestMismatch { .. } => StoreErrorCode::ArchiveDigestMismatch,
            Self::ArchiveInvalid { .. } => StoreErrorCode::ArchiveInvalid,
            Self::SymlinkOrReparsePointForbidden { .. } => {
                StoreErrorCode::SymlinkOrReparsePointForbidden
            }
            Self::PathCaseCollision { .. } => StoreErrorCode::PathCaseCollision,
            Self::PathTraversal { .. } => StoreErrorCode::PathTraversal,
            Self::SchemaViolation { .. } => StoreErrorCode::SchemaViolation,
            Self::CorruptEventLog { .. } => StoreErrorCode::CorruptEventLog,
            Self::IndexError { .. } => StoreErrorCode::IndexError,
            Self::Io(_) => StoreErrorCode::Io,
        }
    }
}
