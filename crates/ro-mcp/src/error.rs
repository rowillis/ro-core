//! Structured `CON-02` error types and JSON-RPC error mapping for `ro-mcp`.

use ro_authority::error::AuthorityError;
use ro_core::error::CoreError;
use ro_store::error::StoreError;
use serde_json::{json, Value};
use suite_contracts::mcp::McpErrorCode;
use thiserror::Error;

/// Closed error type for `ro-mcp` server operations.
#[derive(Debug, Error)]
pub enum McpError {
    #[error("tool {tool:?} is not in the static ro-mcp allowlist")]
    ToolNotAllowlisted { tool: String },

    #[error("path {path:?} escapes the workspace jail: {detail}")]
    PathOutsideWorkspace { path: String, detail: String },

    #[error("unpinned config path override {arg:?} is forbidden in ro-mcp")]
    UnpinnedConfigPathForbidden { arg: String },

    #[error("synthetic clock field {field:?} is unavailable in release builds (CON-02)")]
    TestClockUnavailableInReleaseBuild { field: String },

    #[error("invalid JSON-RPC request: {detail}")]
    InvalidRequest { detail: String },

    #[error("method {method:?} not found")]
    MethodNotFound { method: String },

    #[error("invalid tool parameters: {detail}")]
    InvalidParams { detail: String },

    #[error("staged mutation {stage_id:?} not found or already committed")]
    StageNotFound { stage_id: String },

    #[error("staged mutation {stage_id:?} has expired")]
    StageExpired { stage_id: String },

    #[error("action_digest mismatch: expected {expected:?}, got {actual:?}")]
    StageDigestMismatch { expected: String, actual: String },

    #[error(transparent)]
    Authority(#[from] AuthorityError),

    #[error(transparent)]
    Core(#[from] CoreError),

    #[error(transparent)]
    Store(#[from] StoreError),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

impl McpError {
    /// Returns the `CON-02` `McpErrorCode` when this error maps directly to a contract refusal code.
    pub fn mcp_code(&self) -> Option<McpErrorCode> {
        match self {
            Self::ToolNotAllowlisted { .. } => Some(McpErrorCode::ToolNotAllowlisted),
            Self::PathOutsideWorkspace { .. } => Some(McpErrorCode::PathOutsideWorkspace),
            Self::UnpinnedConfigPathForbidden { .. } => {
                Some(McpErrorCode::UnpinnedConfigPathForbidden)
            }
            Self::TestClockUnavailableInReleaseBuild { .. } => {
                Some(McpErrorCode::TestClockUnavailableInReleaseBuild)
            }
            _ => None,
        }
    }

    /// Returns the canonical snake_case refusal/error code string.
    pub fn code_str(&self) -> &'static str {
        if let Some(code) = self.mcp_code() {
            return code.as_str();
        }
        match self {
            Self::InvalidRequest { .. } => "invalid_request",
            Self::MethodNotFound { .. } => "method_not_found",
            Self::InvalidParams { .. } => "invalid_params",
            Self::StageNotFound { .. } => "stage_not_found",
            Self::StageExpired { .. } => "stage_expired",
            Self::StageDigestMismatch { .. } => "stage_digest_mismatch",
            Self::Authority(e) => e.code().map(|c| c.as_str()).unwrap_or("authority_error"),
            Self::Core(e) => e.code_str(),
            Self::Store(e) => e.code().as_str(),
            Self::Io(_) => "io_error",
            Self::ToolNotAllowlisted { .. }
            | Self::PathOutsideWorkspace { .. }
            | Self::UnpinnedConfigPathForbidden { .. }
            | Self::TestClockUnavailableInReleaseBuild { .. } => unreachable!(),
        }
    }

    /// Returns the JSON-RPC 2.0 numeric error code.
    pub fn json_rpc_code(&self) -> i32 {
        match self {
            Self::InvalidRequest { .. } => -32600,
            Self::MethodNotFound { .. } | Self::ToolNotAllowlisted { .. } => -32601,
            Self::InvalidParams { .. }
            | Self::PathOutsideWorkspace { .. }
            | Self::UnpinnedConfigPathForbidden { .. }
            | Self::TestClockUnavailableInReleaseBuild { .. }
            | Self::StageNotFound { .. }
            | Self::StageExpired { .. }
            | Self::StageDigestMismatch { .. } => -32602,
            Self::Authority(_) | Self::Core(_) | Self::Store(_) | Self::Io(_) => -32000,
        }
    }

    /// Serializes this error as a structured JSON-RPC 2.0 `error` object.
    pub fn to_json_rpc_error(&self) -> Value {
        json!({
            "code": self.json_rpc_code(),
            "message": self.to_string(),
            "data": {
                "code": self.code_str(),
            }
        })
    }
}
