//! Error types and `CON-01` refusal code mappings for `ro-authority`.

use suite_contracts::approval::ApprovalErrorCode;
use thiserror::Error;

/// Closed error type returned by `ro-authority` verification and trust-root operations.
#[derive(Debug, Error)]
pub enum AuthorityError {
    #[error("{code}: {detail}")]
    Refusal {
        code: ApprovalErrorCode,
        detail: String,
    },
    #[error("keystore error: {detail}")]
    KeyStore { detail: String },
    #[error("store error: {0}")]
    Store(#[from] ro_store::error::StoreError),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
}

impl AuthorityError {
    pub fn refusal(code: ApprovalErrorCode, detail: impl Into<String>) -> Self {
        Self::Refusal {
            code,
            detail: detail.into(),
        }
    }

    pub fn code(&self) -> Option<ApprovalErrorCode> {
        match self {
            Self::Refusal { code, .. } => Some(*code),
            _ => None,
        }
    }

    pub fn self_forbidden(detail: impl Into<String>) -> Self {
        Self::refusal(ApprovalErrorCode::ApprovalSelfForbidden, detail)
    }

    pub fn token_invalid(detail: impl Into<String>) -> Self {
        Self::refusal(ApprovalErrorCode::ApprovalTokenInvalid, detail)
    }

    pub fn token_expired(detail: impl Into<String>) -> Self {
        Self::refusal(ApprovalErrorCode::ApprovalTokenExpired, detail)
    }

    pub fn out_of_band_required(detail: impl Into<String>) -> Self {
        Self::refusal(ApprovalErrorCode::ApprovalOutOfBandRequired, detail)
    }

    pub fn sod_four_eyes_violation(detail: impl Into<String>) -> Self {
        Self::refusal(ApprovalErrorCode::SodFourEyesViolation, detail)
    }

    pub fn trust_root_missing(detail: impl Into<String>) -> Self {
        Self::refusal(ApprovalErrorCode::ApprovalTrustRootMissing, detail)
    }

    pub fn token_replayed(detail: impl Into<String>) -> Self {
        Self::refusal(ApprovalErrorCode::ApprovalTokenReplayed, detail)
    }
}
