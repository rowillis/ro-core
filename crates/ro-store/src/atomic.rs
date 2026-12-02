//! Crash-safe `fsync`ed atomic file writers and JSONL event append/read helpers.

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;

use serde::de::DeserializeOwned;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::error::StoreError;

/// Computes lowercase hex-encoded SHA-256 digest of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

#[cfg(unix)]
fn fsync_dir(dir: &Path) -> Result<(), StoreError> {
    let dir_file = File::open(dir)?;
    dir_file.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
fn fsync_dir(_dir: &Path) -> Result<(), StoreError> {
    Ok(())
}

/// Atomically writes `bytes` to `path` via temp-file + `fsync` + atomic rename + parent dir `fsync`.
pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;

    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;

    tmp.persist(path).map_err(|err| StoreError::Io(err.error))?;
    fsync_dir(parent)?;
    Ok(())
}

/// Atomically writes `value` as pretty-printed UTF-8 JSON with trailing newline.
pub fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), StoreError> {
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|err| StoreError::SchemaViolation {
        detail: err.to_string(),
    })?;
    bytes.push(b'\n');
    atomic_write_bytes(path, &bytes)
}

/// Reads and deserializes a canonical JSON file, failing closed on schema errors.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T, StoreError> {
    let bytes = fs::read(path)?;
    serde_json::from_slice(&bytes).map_err(|err| StoreError::SchemaViolation {
        detail: format!("{}: {err}", path.display()),
    })
}

/// Appends a single crash-safe JSONL record followed by `\n` and `fsync`s the file.
pub fn append_jsonl_event<T: Serialize>(path: &Path, event: &T) -> Result<(), StoreError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;

    let existed = path.exists();
    let line = serde_json::to_string(event).map_err(|err| StoreError::SchemaViolation {
        detail: err.to_string(),
    })?;
    if line.contains('\n') || line.contains('\r') {
        return Err(StoreError::SchemaViolation {
            detail: "serialized JSONL event must not contain raw newlines".to_string(),
        });
    }

    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    let mut record = Vec::with_capacity(line.len() + 1);
    record.extend_from_slice(line.as_bytes());
    record.push(b'\n');
    file.write_all(&record)?;
    file.flush()?;
    file.sync_all()?;

    if !existed {
        fsync_dir(parent)?;
    }
    Ok(())
}

/// Reads all records from a JSONL event log, failing closed on any malformed or truncated line.
pub fn read_jsonl_events<T: DeserializeOwned>(path: &Path) -> Result<Vec<T>, StoreError> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let file = File::open(path)?;
    let reader = BufReader::new(file);
    let mut events = Vec::new();

    for (idx, line_res) in reader.lines().enumerate() {
        let line_no = idx + 1;
        let line = line_res?;
        if line.is_empty() {
            return Err(StoreError::CorruptEventLog {
                path: path.display().to_string(),
                line: line_no,
                detail: "unexpected empty line in JSONL log".to_string(),
            });
        }
        let parsed: T = serde_json::from_str(&line).map_err(|err| StoreError::CorruptEventLog {
            path: path.display().to_string(),
            line: line_no,
            detail: err.to_string(),
        })?;
        events.push(parsed);
    }

    Ok(events)
}
