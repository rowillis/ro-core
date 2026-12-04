//! Crash-safe `fsync`ed atomic file writers and JSONL event append/read helpers.
// governs: B-65bcbba4

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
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

/// Atomically creates and writes `bytes` to `path` without overwriting an existing file.
pub fn atomic_write_new_bytes(path: &Path, bytes: &[u8]) -> Result<(), StoreError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;

    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;

    tmp.persist_noclobber(path)
        .map_err(|err| StoreError::Io(err.error))?;
    fsync_dir(parent)?;
    Ok(())
}

/// Atomically creates and writes pretty JSON to `path`, refusing to overwrite an existing file.
pub fn atomic_write_new_json<T: Serialize>(path: &Path, value: &T) -> Result<(), StoreError> {
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|err| StoreError::SchemaViolation {
        detail: err.to_string(),
    })?;
    bytes.push(b'\n');
    atomic_write_new_bytes(path, &bytes)
}

/// Reads and deserializes a canonical JSON file, failing closed on schema errors.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T, StoreError> {
    let bytes = fs::read(path)?;
    serde_json::from_slice(&bytes).map_err(|err| StoreError::SchemaViolation {
        detail: format!("{}: {err}", path.display()),
    })
}

/// Truncates any unterminated partial trailing line from an already-opened JSONL file and
/// `fsync`s the truncation. Returns the number of truncated bytes (`0` when already clean).
fn truncate_unterminated_tail(file: &mut File) -> Result<u64, StoreError> {
    let len = file.metadata()?.len();
    if len == 0 {
        return Ok(0);
    }

    file.seek(SeekFrom::End(-1))?;
    let mut last = [0u8; 1];
    file.read_exact(&mut last)?;
    if last[0] == b'\n' {
        return Ok(0);
    }

    const CHUNK_SIZE: usize = 4096;
    let mut buf = [0u8; CHUNK_SIZE];
    let mut cursor = len;
    let mut new_len = 0u64;

    while cursor > 0 {
        let read_len = usize::try_from(cursor.min(CHUNK_SIZE as u64)).unwrap_or(CHUNK_SIZE);
        cursor -= read_len as u64;
        file.seek(SeekFrom::Start(cursor))?;
        file.read_exact(&mut buf[..read_len])?;
        if let Some(rel_pos) = buf[..read_len].iter().rposition(|&b| b == b'\n') {
            new_len = cursor + (rel_pos as u64) + 1;
            break;
        }
    }

    file.set_len(new_len)?;
    file.sync_all()?;
    Ok(len - new_len)
}

/// Truncates any unterminated partial trailing line left by a crashed JSONL write and `fsync`s
/// the file. Returns the number of truncated bytes (`0` if missing, empty, or newline-terminated).
pub fn repair_jsonl_tail(path: &Path) -> Result<u64, StoreError> {
    if !path.exists() {
        return Ok(0);
    }
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    truncate_unterminated_tail(&mut file)
}

/// Appends a single crash-safe JSONL record followed by `\n` and `fsync`s the file.
///
/// Any unterminated partial tail left behind by an earlier crashed write is truncated back to
/// the last committed newline boundary before appending the new record.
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

    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    truncate_unterminated_tail(&mut file)?;
    file.seek(SeekFrom::End(0))?;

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

/// Reads all records from a JSONL event log, failing closed on any malformed, empty, or
/// unterminated (missing trailing newline) line.
pub fn read_jsonl_events<T: DeserializeOwned>(path: &Path) -> Result<Vec<T>, StoreError> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let file = File::open(path)?;
    let mut reader = BufReader::new(file);
    let mut events = Vec::new();
    let mut buf = Vec::new();
    let mut line_no = 0usize;

    loop {
        buf.clear();
        let read = reader.read_until(b'\n', &mut buf)?;
        if read == 0 {
            break;
        }
        line_no += 1;
        if !buf.ends_with(b"\n") {
            return Err(StoreError::CorruptEventLog {
                path: path.display().to_string(),
                line: line_no,
                detail: "unterminated JSONL record (missing trailing newline)".to_string(),
            });
        }
        buf.pop();
        if buf.ends_with(b"\r") {
            buf.pop();
        }
        if buf.is_empty() {
            return Err(StoreError::CorruptEventLog {
                path: path.display().to_string(),
                line: line_no,
                detail: "unexpected empty line in JSONL log".to_string(),
            });
        }
        let line = std::str::from_utf8(&buf).map_err(|err| StoreError::CorruptEventLog {
            path: path.display().to_string(),
            line: line_no,
            detail: err.to_string(),
        })?;
        let parsed: T = serde_json::from_str(line).map_err(|err| StoreError::CorruptEventLog {
            path: path.display().to_string(),
            line: line_no,
            detail: err.to_string(),
        })?;
        events.push(parsed);
    }

    Ok(events)
}
