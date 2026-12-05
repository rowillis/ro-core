//! Structured machine-readable errors for `ro-core`.
// governs: B-65bcbba4

use ro_authority::error::AuthorityError;
use ro_exec::error::ExecError;
use ro_store::error::StoreError;
use ro_surfaces::error::SurfaceError;
use serde_json::{json, Value};
use thiserror::Error;

/// Closed set of top-level domain error codes emitted by `ro-core`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreErrorCode {
    NotInitialized,
    AlreadyInitialized,
    GoalAlreadyExists,
    NotFound,
    InvalidArgument,
    SchemaViolation,
    InvalidStateTransition,
    InvalidProvenance,
    InvalidHandoff,
    HandoffCapabilityMismatch,
    CloseGateRefused,
    AuditFailed,
    MigrationSourceInvalid,
    MigrationTargetExists,
    PathOutsideWorkspace,
    IoError,
    HumanApprovalRequired,
    ApprovalStale,
    InvalidFindingEffort,
}

impl CoreErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotInitialized => "not_initialized",
            Self::AlreadyInitialized => "already_initialized",
            Self::GoalAlreadyExists => "goal_already_exists",
            Self::NotFound => "not_found",
            Self::InvalidArgument => "invalid_argument",
            Self::SchemaViolation => "schema_violation",
            Self::InvalidStateTransition => "invalid_state_transition",
            Self::InvalidProvenance => "invalid_provenance",
            Self::InvalidHandoff => "invalid_handoff",
            Self::HandoffCapabilityMismatch => "handoff_capability_mismatch",
            Self::CloseGateRefused => "close_gate_refused",
            Self::AuditFailed => "audit_failed",
            Self::MigrationSourceInvalid => "migration_source_invalid",
            Self::MigrationTargetExists => "migration_target_exists",
            Self::PathOutsideWorkspace => "path_outside_workspace",
            Self::IoError => "io_error",
            Self::HumanApprovalRequired => "human_approval_required",
            Self::ApprovalStale => "approval_stale",
            Self::InvalidFindingEffort => "invalid_finding_effort",
        }
    }
}

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("repository is not initialized (missing .ro/repo.json): {detail}")]
    NotInitialized { detail: String },

    #[error("repository is already initialized: {detail}")]
    AlreadyInitialized { detail: String },

    #[error("goal already exists: {detail}")]
    GoalAlreadyExists { detail: String },

    #[error("record not found: {detail}")]
    NotFound { detail: String },

    #[error("invalid argument: {detail}")]
    InvalidArgument { detail: String },

    #[error("schema violation: {detail}")]
    SchemaViolation { detail: String },

    #[error("invalid state transition: {detail}")]
    InvalidStateTransition { detail: String },

    #[error("invalid SDEC-08 goal provenance: {detail}")]
    InvalidProvenance { detail: String },

    #[error("invalid deliverable handoff package: {detail}")]
    InvalidHandoff { detail: String },

    #[error("handoff capability mismatch: {detail}")]
    HandoffCapabilityMismatch { detail: String },

    #[error("close gate refused: {detail}")]
    CloseGateRefused {
        detail: String,
        reasons: Vec<String>,
    },

    #[error("audit failed: {detail}")]
    AuditFailed {
        detail: String,
        reasons: Vec<String>,
    },

    #[error("migration source invalid: {detail}")]
    MigrationSourceInvalid { detail: String },

    #[error("migration target .ro/ already exists: {detail}")]
    MigrationTargetExists { detail: String },

    #[error("path escapes workspace root: {detail}")]
    PathOutsideWorkspace { detail: String },

    #[error("human approval required: {detail}")]
    HumanApprovalRequired { detail: String },

    #[error("approval stale: {detail}")]
    ApprovalStale { detail: String },

    #[error("invalid finding effort: {detail}")]
    InvalidFindingEffort { detail: String },

    #[error(transparent)]
    Store(#[from] StoreError),

    #[error(transparent)]
    Authority(#[from] AuthorityError),

    #[error(transparent)]
    Exec(#[from] ExecError),

    #[error(transparent)]
    Surface(#[from] SurfaceError),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// Wraps any `CoreError` with structured JSON error `details` while preserving code and reasons.
    #[error("{source}")]
    WithDetails {
        #[source]
        source: Box<CoreError>,
        details: Value,
    },
}

impl CoreError {
    /// Attaches structured JSON `details` to this error without altering its code or reasons.
    pub fn with_details(self, details: Value) -> Self {
        Self::WithDetails {
            source: Box::new(self),
            details,
        }
    }

    /// Returns the canonical machine error code string.
    pub fn code_str(&self) -> &'static str {
        match self {
            Self::NotInitialized { .. } => CoreErrorCode::NotInitialized.as_str(),
            Self::AlreadyInitialized { .. } => CoreErrorCode::AlreadyInitialized.as_str(),
            Self::GoalAlreadyExists { .. } => CoreErrorCode::GoalAlreadyExists.as_str(),
            Self::NotFound { .. } => CoreErrorCode::NotFound.as_str(),
            Self::InvalidArgument { .. } => CoreErrorCode::InvalidArgument.as_str(),
            Self::SchemaViolation { .. } => CoreErrorCode::SchemaViolation.as_str(),
            Self::InvalidStateTransition { .. } => CoreErrorCode::InvalidStateTransition.as_str(),
            Self::InvalidProvenance { .. } => CoreErrorCode::InvalidProvenance.as_str(),
            Self::InvalidHandoff { .. } => CoreErrorCode::InvalidHandoff.as_str(),
            Self::HandoffCapabilityMismatch { .. } => {
                CoreErrorCode::HandoffCapabilityMismatch.as_str()
            }
            Self::CloseGateRefused { .. } => CoreErrorCode::CloseGateRefused.as_str(),
            Self::AuditFailed { .. } => CoreErrorCode::AuditFailed.as_str(),
            Self::MigrationSourceInvalid { .. } => CoreErrorCode::MigrationSourceInvalid.as_str(),
            Self::MigrationTargetExists { .. } => CoreErrorCode::MigrationTargetExists.as_str(),
            Self::PathOutsideWorkspace { .. } => CoreErrorCode::PathOutsideWorkspace.as_str(),
            Self::HumanApprovalRequired { .. } => CoreErrorCode::HumanApprovalRequired.as_str(),
            Self::ApprovalStale { .. } => CoreErrorCode::ApprovalStale.as_str(),
            Self::InvalidFindingEffort { .. } => CoreErrorCode::InvalidFindingEffort.as_str(),
            Self::Store(err) => err.code().as_str(),
            Self::Authority(err) => err.code().map(|c| c.as_str()).unwrap_or("authority_error"),
            Self::Exec(err) => err.code().as_str(),
            Self::Surface(err) => err.code().as_str(),
            Self::Io(_) => CoreErrorCode::IoError.as_str(),
            Self::WithDetails { source, .. } => source.code_str(),
        }
    }

    pub fn reasons(&self) -> &[String] {
        match self {
            Self::CloseGateRefused { reasons, .. } | Self::AuditFailed { reasons, .. } => reasons,
            Self::WithDetails { source, .. } => source.reasons(),
            _ => &[],
        }
    }

    pub fn details(&self) -> Option<&Value> {
        match self {
            Self::WithDetails { details, .. } => Some(details),
            _ => None,
        }
    }

    pub fn to_json_error(&self) -> Value {
        let mut err_obj = json!({
            "code": self.code_str(),
            "message": self.to_string(),
        });
        if !self.reasons().is_empty() {
            err_obj["reasons"] = json!(self.reasons());
        }
        if let Some(details) = self.details() {
            err_obj["details"] = details.clone();
        }
        json!({
            "ok": false,
            "error": err_obj,
        })
    }
}
