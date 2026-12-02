//! Validation and JSON round-trip helpers for pinned `suite-contracts` schemas.

use serde::de::DeserializeOwned;
use serde::Serialize;
use suite_contracts::ContractValidationError;

use crate::error::StoreError;

/// Parses UTF-8 JSON into a `suite-contracts` type and runs its schema validator.
pub fn parse_and_validate_contract<T, F>(raw: &str, validate: F) -> Result<T, StoreError>
where
    T: DeserializeOwned,
    F: FnOnce(&T) -> Result<(), ContractValidationError>,
{
    let parsed: T = serde_json::from_str(raw).map_err(|err| StoreError::SchemaViolation {
        detail: err.to_string(),
    })?;
    validate(&parsed).map_err(|err| StoreError::SchemaViolation {
        detail: err.to_string(),
    })?;
    Ok(parsed)
}

/// Validates a `suite-contracts` value, serializes it to JSON, deserializes it back, and
/// re-validates the round-tripped value.
pub fn round_trip_contract<T, F>(value: &T, validate: F) -> Result<T, StoreError>
where
    T: Serialize + DeserializeOwned,
    F: Fn(&T) -> Result<(), ContractValidationError>,
{
    validate(value).map_err(|err| StoreError::SchemaViolation {
        detail: err.to_string(),
    })?;
    let json = serde_json::to_string(value).map_err(|err| StoreError::SchemaViolation {
        detail: err.to_string(),
    })?;
    parse_and_validate_contract(&json, validate)
}
