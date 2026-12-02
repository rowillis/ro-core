//! Closed error types and machine-readable `CON-03`/`CON-04` refusal codes for `ro-exec`.

use std::fmt;
use thiserror::Error;

/// Closed set of machine-readable `ro-exec` refusal and error codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExecErrorCode {
    ShellInvocationForbidden,
    EnvVarNotAllowlisted,
    RelativePathEntryRejected,
    UnsafeUrlScheme,
    ReadonlyHarnessViolation,
    RunBriefTooLong,
    ShimResolutionFailed,
    ConfigUnapproved,
    ConfigDigestMismatch,
    InsecureCleartextEndpoint,
    EndpointProbeSizeExceeded,
    EndpointProbeFailed,
    InvalidCommand,
    Io,
}

impl ExecErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ShellInvocationForbidden => "shell_invocation_forbidden",
            Self::EnvVarNotAllowlisted => "env_var_not_allowlisted",
            Self::RelativePathEntryRejected => "relative_path_entry_rejected",
            Self::UnsafeUrlScheme => "unsafe_url_scheme",
            Self::ReadonlyHarnessViolation => "readonly_harness_violation",
            Self::RunBriefTooLong => "run_brief_too_long",
            Self::ShimResolutionFailed => "shim_resolution_failed",
            Self::ConfigUnapproved => "config_unapproved",
            Self::ConfigDigestMismatch => "config_digest_mismatch",
            Self::InsecureCleartextEndpoint => "insecure_cleartext_endpoint",
            Self::EndpointProbeSizeExceeded => "endpoint_probe_size_exceeded",
            Self::EndpointProbeFailed => "endpoint_probe_failed",
            Self::InvalidCommand => "invalid_command",
            Self::Io => "io_error",
        }
    }
}

impl fmt::Display for ExecErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Typed error returned by `ro-exec` operations.
#[derive(Debug, Error)]
pub enum ExecError {
    #[error("shell_invocation_forbidden: {detail}")]
    ShellInvocationForbidden { detail: String },

    #[error("env_var_not_allowlisted: {detail}")]
    EnvVarNotAllowlisted { detail: String },

    #[error("relative_path_entry_rejected: {detail}")]
    RelativePathEntryRejected { detail: String },

    #[error("unsafe_url_scheme: {detail}")]
    UnsafeUrlScheme { detail: String },

    #[error("readonly_harness_violation: {detail}")]
    ReadonlyHarnessViolation { detail: String },

    #[error("run_brief_too_long: brief is {actual_bytes} bytes, exceeds hard cap of {max_bytes} bytes")]
    RunBriefTooLong {
        actual_bytes: usize,
        max_bytes: usize,
    },

    #[error("shim_resolution_failed: {detail}")]
    ShimResolutionFailed { detail: String },

    #[error("config_unapproved: {detail}")]
    ConfigUnapproved { detail: String },

    #[error("config_digest_mismatch: {kind} config expected {expected}, got {actual}")]
    ConfigDigestMismatch {
        kind: String,
        expected: String,
        actual: String,
    },

    #[error("insecure_cleartext_endpoint: {detail}")]
    InsecureCleartextEndpoint { detail: String },

    #[error("endpoint_probe_size_exceeded: response exceeded cap of {max_bytes} bytes (observed >= {observed_bytes} bytes)")]
    EndpointProbeSizeExceeded {
        max_bytes: usize,
        observed_bytes: usize,
    },

    #[error("endpoint_probe_failed: {detail}")]
    EndpointProbeFailed { detail: String },

    #[error("invalid_command: {detail}")]
    InvalidCommand { detail: String },

    #[error("io_error: {0}")]
    Io(#[from] std::io::Error),
}

impl ExecError {
    pub const fn code(&self) -> ExecErrorCode {
        match self {
            Self::ShellInvocationForbidden { .. } => ExecErrorCode::ShellInvocationForbidden,
            Self::EnvVarNotAllowlisted { .. } => ExecErrorCode::EnvVarNotAllowlisted,
            Self::RelativePathEntryRejected { .. } => ExecErrorCode::RelativePathEntryRejected,
            Self::UnsafeUrlScheme { .. } => ExecErrorCode::UnsafeUrlScheme,
            Self::ReadonlyHarnessViolation { .. } => ExecErrorCode::ReadonlyHarnessViolation,
            Self::RunBriefTooLong { .. } => ExecErrorCode::RunBriefTooLong,
            Self::ShimResolutionFailed { .. } => ExecErrorCode::ShimResolutionFailed,
            Self::ConfigUnapproved { .. } => ExecErrorCode::ConfigUnapproved,
            Self::ConfigDigestMismatch { .. } => ExecErrorCode::ConfigDigestMismatch,
            Self::InsecureCleartextEndpoint { .. } => ExecErrorCode::InsecureCleartextEndpoint,
            Self::EndpointProbeSizeExceeded { .. } => ExecErrorCode::EndpointProbeSizeExceeded,
            Self::EndpointProbeFailed { .. } => ExecErrorCode::EndpointProbeFailed,
            Self::InvalidCommand { .. } => ExecErrorCode::InvalidCommand,
            Self::Io(_) => ExecErrorCode::Io,
        }
    }

    pub fn shell_forbidden(detail: impl Into<String>) -> Self {
        Self::ShellInvocationForbidden {
            detail: detail.into(),
        }
    }

    pub fn env_not_allowlisted(detail: impl Into<String>) -> Self {
        Self::EnvVarNotAllowlisted {
            detail: detail.into(),
        }
    }

    pub fn relative_path_rejected(detail: impl Into<String>) -> Self {
        Self::RelativePathEntryRejected {
            detail: detail.into(),
        }
    }

    pub fn unsafe_url_scheme(detail: impl Into<String>) -> Self {
        Self::UnsafeUrlScheme {
            detail: detail.into(),
        }
    }

    pub fn readonly_violation(detail: impl Into<String>) -> Self {
        Self::ReadonlyHarnessViolation {
            detail: detail.into(),
        }
    }

    pub fn shim_failed(detail: impl Into<String>) -> Self {
        Self::ShimResolutionFailed {
            detail: detail.into(),
        }
    }

    pub fn config_unapproved(detail: impl Into<String>) -> Self {
        Self::ConfigUnapproved {
            detail: detail.into(),
        }
    }

    pub fn config_digest_mismatch(
        kind: impl Into<String>,
        expected: impl Into<String>,
        actual: impl Into<String>,
    ) -> Self {
        Self::ConfigDigestMismatch {
            kind: kind.into(),
            expected: expected.into(),
            actual: actual.into(),
        }
    }

    pub fn insecure_cleartext_endpoint(detail: impl Into<String>) -> Self {
        Self::InsecureCleartextEndpoint {
            detail: detail.into(),
        }
    }

    pub fn endpoint_probe_size_exceeded(max_bytes: usize, observed_bytes: usize) -> Self {
        Self::EndpointProbeSizeExceeded {
            max_bytes,
            observed_bytes,
        }
    }

    pub fn endpoint_probe_failed(detail: impl Into<String>) -> Self {
        Self::EndpointProbeFailed {
            detail: detail.into(),
        }
    }

    pub fn invalid_command(detail: impl Into<String>) -> Self {
        Self::InvalidCommand {
            detail: detail.into(),
        }
    }
}
