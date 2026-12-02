//! `CON-04` SHA-256 config pinning for test, model, and certification configs.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::Path;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::error::ExecError;

/// Canonical schema version for `.ro/config-pins.json`.
pub const CONFIG_PIN_SCHEMA_VERSION: &str = "1.0";

/// Closed set of execution configuration kinds governed by `CON-04` SHA-256 pinning.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfigKind {
    Tests,
    Models,
    Certification,
}

impl ConfigKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Tests => "tests",
            Self::Models => "models",
            Self::Certification => "certification",
        }
    }

    /// Parses a closed set of execution config kinds, refusing any unrecognized form.
    pub fn parse(raw: &str) -> Result<Self, ExecError> {
        match raw {
            "tests" => Ok(Self::Tests),
            "models" => Ok(Self::Models),
            "certification" => Ok(Self::Certification),
            _ => Err(ExecError::config_unapproved(format!(
                "unrecognized execution config kind: {raw:?}"
            ))),
        }
    }
}

/// Approved SHA-256 pin record for a single execution configuration file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigPinRecord {
    pub kind: ConfigKind,
    pub path: String,
    pub sha256: String,
    pub approval_receipt_id: String,
    pub approved_by: String,
    pub pinned_at: String,
}

/// Canonical manifest of `CON-01`-approved SHA-256 config pins.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigPinStore {
    pub schema_version: String,
    pub pins: BTreeMap<ConfigKind, ConfigPinRecord>,
}

impl Default for ConfigPinStore {
    fn default() -> Self {
        Self::new()
    }
}

impl ConfigPinStore {
    pub fn new() -> Self {
        Self {
            schema_version: CONFIG_PIN_SCHEMA_VERSION.to_string(),
            pins: BTreeMap::new(),
        }
    }

    /// Validates and records a `CON-01`-approved SHA-256 pin for its `ConfigKind`.
    pub fn insert(&mut self, mut record: ConfigPinRecord) -> Result<(), ExecError> {
        record.sha256 = validate_pin_record(&record)?;
        self.pins.insert(record.kind, record);
        Ok(())
    }

    pub fn get(&self, kind: ConfigKind) -> Option<&ConfigPinRecord> {
        self.pins.get(&kind)
    }

    /// Loads and validates a pin manifest from disk, failing closed with `config_unapproved`
    /// if missing, unreadable, malformed, or containing invalid pin records.
    pub fn load_from_file(path: &Path) -> Result<Self, ExecError> {
        let bytes = std::fs::read(path).map_err(|err| {
            ExecError::config_unapproved(format!(
                "config pin manifest missing or unreadable ({}): {err}",
                path.display()
            ))
        })?;
        let mut store: Self = serde_json::from_slice(&bytes).map_err(|err| {
            ExecError::config_unapproved(format!(
                "config pin manifest is invalid JSON ({}): {err}",
                path.display()
            ))
        })?;
        if store.schema_version != CONFIG_PIN_SCHEMA_VERSION {
            return Err(ExecError::config_unapproved(format!(
                "unsupported config pin schema_version: {:?}",
                store.schema_version
            )));
        }
        for (key, record) in &mut store.pins {
            if *key != record.kind {
                return Err(ExecError::config_unapproved(format!(
                    "config pin key {:?} does not match record kind {:?}",
                    key, record.kind
                )));
            }
            record.sha256 = validate_pin_record(record)?;
        }
        Ok(store)
    }

    /// Validates and writes the pin manifest as formatted JSON.
    pub fn save_to_file(&self, path: &Path) -> Result<(), ExecError> {
        if self.schema_version != CONFIG_PIN_SCHEMA_VERSION {
            return Err(ExecError::config_unapproved(format!(
                "unsupported config pin schema_version: {:?}",
                self.schema_version
            )));
        }
        for (key, record) in &self.pins {
            if *key != record.kind {
                return Err(ExecError::config_unapproved(format!(
                    "config pin key {:?} does not match record kind {:?}",
                    key, record.kind
                )));
            }
            validate_pin_record(record)?;
        }
        let mut encoded = serde_json::to_vec_pretty(self).map_err(|err| {
            ExecError::invalid_command(format!("failed to serialize config pin manifest: {err}"))
        })?;
        encoded.push(b'\n');
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent)?;
        let mut tmp = NamedTempFile::new_in(parent)?;
        tmp.write_all(&encoded)?;
        tmp.flush()?;
        tmp.as_file().sync_all()?;
        tmp.persist(path).map_err(|err| ExecError::Io(err.error))?;
        #[cfg(unix)]
        {
            if let Ok(dir) = fs::File::open(parent) {
                let _ = dir.sync_all();
            }
        }
        Ok(())
    }
}

/// Verified configuration bytes and parsed JSON after passing SHA-256 pin verification.
#[derive(Debug, Clone)]
pub struct VerifiedConfig {
    pub kind: ConfigKind,
    pub sha256: String,
    pub raw_bytes: Vec<u8>,
    pub json: serde_json::Value,
}

/// Computes a canonical `sha256:<64-lowercase-hex>` digest over `bytes`.
pub fn compute_sha256_digest(bytes: &[u8]) -> String {
    format!("sha256:{}", hex::encode(Sha256::digest(bytes)))
}

/// Verifies `bytes` against the `CON-01`-approved SHA-256 pin for `kind` and parses JSON.
pub fn verify_config_bytes(
    kind: ConfigKind,
    bytes: &[u8],
    pins: &ConfigPinStore,
) -> Result<VerifiedConfig, ExecError> {
    let record = pins.get(kind).ok_or_else(|| {
        ExecError::config_unapproved(format!(
            "no approved SHA-256 pin recorded for {} config",
            kind.as_str()
        ))
    })?;
    let expected = validate_pin_record(record)?;
    let actual = compute_sha256_digest(bytes);
    if !constant_time_eq(expected.as_bytes(), actual.as_bytes()) {
        return Err(ExecError::config_digest_mismatch(
            kind.as_str(),
            expected,
            actual,
        ));
    }

    let json: serde_json::Value = serde_json::from_slice(bytes).map_err(|err| {
        ExecError::invalid_command(format!(
            "pinned {} config is not valid JSON: {err}",
            kind.as_str()
        ))
    })?;

    Ok(VerifiedConfig {
        kind,
        sha256: actual,
        raw_bytes: bytes.to_vec(),
        json,
    })
}

/// Reads and verifies an execution config file against the approved SHA-256 pin store.
pub fn load_pinned_config(
    kind: ConfigKind,
    config_path: &Path,
    pins: &ConfigPinStore,
) -> Result<VerifiedConfig, ExecError> {
    // Fail closed on missing or invalid pin before reading untrusted config bytes.
    let record = pins.get(kind).ok_or_else(|| {
        ExecError::config_unapproved(format!(
            "no approved SHA-256 pin recorded for {} config",
            kind.as_str()
        ))
    })?;
    validate_pin_record(record)?;

    let bytes = std::fs::read(config_path)?;
    verify_config_bytes(kind, &bytes, pins)
}

/// Reads, verifies, and deserializes a pinned execution config into `T`.
pub fn load_pinned_config_as<T: DeserializeOwned>(
    kind: ConfigKind,
    config_path: &Path,
    pins: &ConfigPinStore,
) -> Result<(T, VerifiedConfig), ExecError> {
    let verified = load_pinned_config(kind, config_path, pins)?;
    let parsed: T = serde_json::from_value(verified.json.clone()).map_err(|err| {
        ExecError::invalid_command(format!(
            "pinned {} config failed schema deserialization: {err}",
            kind.as_str()
        ))
    })?;
    Ok((parsed, verified))
}

fn validate_pin_record(record: &ConfigPinRecord) -> Result<String, ExecError> {
    if record.path.trim().is_empty() {
        return Err(ExecError::config_unapproved(format!(
            "pin record for {} config has empty path",
            record.kind.as_str()
        )));
    }
    if record.approval_receipt_id.trim().is_empty() {
        return Err(ExecError::config_unapproved(format!(
            "pin record for {} config is missing CON-01 approval_receipt_id",
            record.kind.as_str()
        )));
    }
    if record.approved_by.trim().is_empty() {
        return Err(ExecError::config_unapproved(format!(
            "pin record for {} config is missing approved_by",
            record.kind.as_str()
        )));
    }
    if record.pinned_at.trim().is_empty() {
        return Err(ExecError::config_unapproved(format!(
            "pin record for {} config is missing pinned_at",
            record.kind.as_str()
        )));
    }
    normalize_sha256_digest(&record.sha256)
}

fn normalize_sha256_digest(digest: &str) -> Result<String, ExecError> {
    let Some(hex_part) = digest.strip_prefix("sha256:") else {
        return Err(ExecError::config_unapproved(format!(
            "config pin digest must start with sha256:: {digest:?}"
        )));
    };
    if hex_part.len() != 64 || !hex_part.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ExecError::config_unapproved(format!(
            "config pin digest must contain 64 hex characters: {digest:?}"
        )));
    }
    Ok(format!("sha256:{}", hex_part.to_ascii_lowercase()))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
