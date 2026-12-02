//! Hardened `CON-05` `zip` archive validator and pre-validated unpacker.
//!
//! All entries and digests are validated completely before any payload bytes are written to disk.

use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

use zip::ZipArchive;

use crate::atomic::{atomic_write_bytes, sha256_hex};
use crate::error::StoreError;
use crate::safe_fs::fold_path_for_collision;

const UNIX_FILE_TYPE_MASK: u32 = 0o170000;
const UNIX_IFREG: u32 = 0o100000;
const UNIX_IFDIR: u32 = 0o040000;

/// Options controlling archive and per-entry SHA-256 digest verification.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ArchiveValidationOptions {
    pub expected_archive_digest: Option<String>,
    pub expected_entry_digests: BTreeMap<String, String>,
}

/// Verified metadata for a single regular file entry inside a zip archive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedArchiveEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

/// Verified manifest returned after strict `zip` validation or extraction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveManifest {
    pub archive_digest: String,
    pub entries: BTreeMap<String, ValidatedArchiveEntry>,
}

/// Parses a closed-form `sha256:<64-hex>` digest string; rejects any unrecognized format.
fn parse_sha256_digest(raw: &str) -> Result<String, StoreError> {
    let Some(hex_part) = raw.strip_prefix("sha256:") else {
        return Err(StoreError::SchemaViolation {
            detail: format!("unrecognized digest format (expected sha256:<64-hex>): {raw}"),
        });
    };
    if hex_part.len() != 64 || !hex_part.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(StoreError::SchemaViolation {
            detail: format!("invalid sha256 hex digest length or characters: {raw}"),
        });
    }
    Ok(format!("sha256:{}", hex_part.to_ascii_lowercase()))
}

fn validate_entry_path(raw_name: &str, is_dir: bool) -> Result<String, StoreError> {
    if raw_name.is_empty()
        || raw_name.contains('\0')
        || raw_name.contains('\\')
        || raw_name.starts_with('/')
    {
        return Err(StoreError::ArchivePathTraversal {
            entry: raw_name.to_string(),
        });
    }

    // Reject Windows drive-letter prefixes such as `C:` or `c:/foo`.
    let bytes = raw_name.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(StoreError::ArchivePathTraversal {
            entry: raw_name.to_string(),
        });
    }

    let trimmed = if is_dir {
        raw_name.trim_end_matches('/')
    } else {
        raw_name
    };
    if trimmed.is_empty() {
        return Err(StoreError::ArchivePathTraversal {
            entry: raw_name.to_string(),
        });
    }

    let mut normalized_segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(StoreError::ArchivePathTraversal {
                entry: raw_name.to_string(),
            });
        }
        if seg.eq_ignore_ascii_case(".git") {
            return Err(StoreError::ArchiveGitDirForbidden {
                entry: raw_name.to_string(),
            });
        }
        normalized_segments.push(seg);
    }

    Ok(normalized_segments.join("/"))
}

fn validate_entry_type(
    raw_name: &str,
    is_symlink: bool,
    unix_mode: Option<u32>,
) -> Result<(), StoreError> {
    if is_symlink {
        return Err(StoreError::ArchiveSymlinkForbidden {
            entry: raw_name.to_string(),
        });
    }
    if let Some(mode) = unix_mode {
        let file_type = mode & UNIX_FILE_TYPE_MASK;
        if file_type != 0 && file_type != UNIX_IFREG && file_type != UNIX_IFDIR {
            return Err(StoreError::ArchiveSymlinkForbidden {
                entry: raw_name.to_string(),
            });
        }
    }
    Ok(())
}

/// Tracks Unicode-normalized case-folded full paths, regular file paths, and ancestor
/// directory prefixes to reject exact duplicates, case-folded collisions, Unicode
/// normalization collisions (NFC/NFD), and file-vs-directory prefix collisions.
#[derive(Default)]
struct PathCollisionTracker {
    entries: BTreeMap<String, String>,
    files: BTreeMap<String, String>,
    ancestor_dirs: BTreeMap<String, (String, String)>,
}

impl PathCollisionTracker {
    fn record(&mut self, normalized: &str, is_dir: bool) -> Result<(), StoreError> {
        let folded = fold_path_for_collision(normalized);
        if let Some(existing) = self.entries.insert(folded.clone(), normalized.to_string()) {
            return Err(StoreError::ArchiveCaseCollision {
                entry: normalized.to_string(),
                existing,
            });
        }

        let raw_segments: Vec<&str> = normalized.split('/').collect();
        let mut folded_prefix = String::new();
        let mut raw_prefix = String::new();
        for seg in &raw_segments[..raw_segments.len().saturating_sub(1)] {
            let folded_seg = fold_path_for_collision(seg);
            if !folded_prefix.is_empty() {
                folded_prefix.push('/');
                raw_prefix.push('/');
            }
            folded_prefix.push_str(&folded_seg);
            raw_prefix.push_str(seg);
            if let Some(existing) = self.files.get(&folded_prefix) {
                return Err(StoreError::ArchiveCaseCollision {
                    entry: normalized.to_string(),
                    existing: existing.clone(),
                });
            }
            if let Some((existing_raw_dir, existing_source)) = self.ancestor_dirs.get(&folded_prefix)
            {
                if existing_raw_dir != &raw_prefix {
                    return Err(StoreError::ArchiveCaseCollision {
                        entry: normalized.to_string(),
                        existing: existing_source.clone(),
                    });
                }
            } else {
                self.ancestor_dirs.insert(
                    folded_prefix.clone(),
                    (raw_prefix.clone(), normalized.to_string()),
                );
            }
        }

        if is_dir {
            if let Some((existing_raw_dir, existing_source)) = self.ancestor_dirs.get(&folded) {
                if existing_raw_dir != normalized {
                    return Err(StoreError::ArchiveCaseCollision {
                        entry: normalized.to_string(),
                        existing: existing_source.clone(),
                    });
                }
            } else {
                self.ancestor_dirs.insert(
                    folded,
                    (normalized.to_string(), normalized.to_string()),
                );
            }
        } else {
            if let Some((_, existing)) = self.ancestor_dirs.get(&folded) {
                return Err(StoreError::ArchiveCaseCollision {
                    entry: normalized.to_string(),
                    existing: existing.clone(),
                });
            }
            self.files.insert(folded, normalized.to_string());
        }

        Ok(())
    }
}

/// Scans the raw ZIP Central Directory to detect exact, case-folded, or file-vs-directory
/// prefix collisions before `zip::ZipArchive` can collapse identical names in its internal
/// lookup map.
fn check_central_directory_duplicates(bytes: &[u8]) -> Result<(), StoreError> {
    const EOCD_SIG: [u8; 4] = [0x50, 0x4b, 0x05, 0x06];
    const CD_SIG: [u8; 4] = [0x50, 0x4b, 0x01, 0x02];
    const MIN_EOCD_LEN: usize = 22;

    if bytes.len() < MIN_EOCD_LEN {
        return Ok(());
    }

    let search_start = bytes.len().saturating_sub(MIN_EOCD_LEN + 65_535);
    let mut eocd_pos = None;
    for pos in (search_start..=bytes.len() - MIN_EOCD_LEN).rev() {
        if bytes[pos..pos + 4] == EOCD_SIG {
            let comment_len = u16::from_le_bytes([bytes[pos + 20], bytes[pos + 21]]) as usize;
            if pos + MIN_EOCD_LEN + comment_len == bytes.len() {
                eocd_pos = Some(pos);
                break;
            }
        }
    }

    let Some(eocd) = eocd_pos else {
        return Ok(());
    };

    let total_entries = u16::from_le_bytes([bytes[eocd + 10], bytes[eocd + 11]]);
    let cd_size = u32::from_le_bytes([
        bytes[eocd + 12],
        bytes[eocd + 13],
        bytes[eocd + 14],
        bytes[eocd + 15],
    ]);
    let cd_offset = u32::from_le_bytes([
        bytes[eocd + 16],
        bytes[eocd + 17],
        bytes[eocd + 18],
        bytes[eocd + 19],
    ]);

    // If Zip64 sentinel values are present, fall back to ZipArchive's reader.
    if total_entries == u16::MAX || cd_size == u32::MAX || cd_offset == u32::MAX {
        return Ok(());
    }

    let start = cd_offset as usize;
    let end = start.saturating_add(cd_size as usize);
    if end > bytes.len() {
        return Err(StoreError::ArchiveInvalid {
            detail: "central directory bounds exceed archive length".to_string(),
        });
    }

    let mut tracker = PathCollisionTracker::default();
    let mut cursor = start;
    for _ in 0..total_entries {
        if cursor + 46 > end || bytes[cursor..cursor + 4] != CD_SIG {
            return Err(StoreError::ArchiveInvalid {
                detail: "malformed central directory header".to_string(),
            });
        }
        let name_len = u16::from_le_bytes([bytes[cursor + 28], bytes[cursor + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cursor + 30], bytes[cursor + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cursor + 32], bytes[cursor + 33]]) as usize;
        let name_start = cursor + 46;
        let name_end = name_start + name_len;
        if name_end + extra_len + comment_len > end {
            return Err(StoreError::ArchiveInvalid {
                detail: "central directory entry exceeds bounds".to_string(),
            });
        }
        let raw_name = std::str::from_utf8(&bytes[name_start..name_end]).map_err(|_| {
            StoreError::ArchiveInvalid {
                detail: "non-UTF-8 archive entry name".to_string(),
            }
        })?;
        let is_dir = raw_name.ends_with('/');
        let trimmed = raw_name.trim_end_matches('/');
        tracker.record(trimmed, is_dir)?;
        cursor = name_end + extra_len + comment_len;
    }

    Ok(())
}

/// Validates a zip archive in memory against all `CON-05` security and integrity rules.
pub fn validate_zip_bytes(
    bytes: &[u8],
    options: &ArchiveValidationOptions,
) -> Result<ArchiveManifest, StoreError> {
    let actual_archive_digest = format!("sha256:{}", sha256_hex(bytes));

    if let Some(expected_raw) = &options.expected_archive_digest {
        let expected = parse_sha256_digest(expected_raw)?;
        if actual_archive_digest != expected {
            return Err(StoreError::ArchiveDigestMismatch {
                target: "<archive>".to_string(),
                expected,
                actual: actual_archive_digest,
            });
        }
    }

    let mut normalized_expected_entries = BTreeMap::new();
    for (entry_path, expected_raw) in &options.expected_entry_digests {
        let normalized_digest = parse_sha256_digest(expected_raw)?;
        normalized_expected_entries.insert(entry_path.clone(), normalized_digest);
    }

    check_central_directory_duplicates(bytes)?;

    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|err| {
        StoreError::ArchiveInvalid {
            detail: err.to_string(),
        }
    })?;

    let mut tracker = PathCollisionTracker::default();
    let mut entries: BTreeMap<String, ValidatedArchiveEntry> = BTreeMap::new();

    for idx in 0..archive.len() {
        let mut entry = archive.by_index(idx).map_err(|err| StoreError::ArchiveInvalid {
            detail: err.to_string(),
        })?;
        let raw_name = entry.name().to_string();
        let is_dir = entry.is_dir();

        validate_entry_type(&raw_name, entry.is_symlink(), entry.unix_mode())?;
        let normalized = validate_entry_path(&raw_name, is_dir)?;

        tracker.record(&normalized, is_dir)?;

        if !is_dir {
            let mut payload = Vec::new();
            entry
                .read_to_end(&mut payload)
                .map_err(|err| StoreError::ArchiveInvalid {
                    detail: format!("{normalized}: {err}"),
                })?;
            let entry_digest = format!("sha256:{}", sha256_hex(&payload));
            if let Some(expected) = normalized_expected_entries.get(&normalized) {
                if &entry_digest != expected {
                    return Err(StoreError::ArchiveDigestMismatch {
                        target: normalized,
                        expected: expected.clone(),
                        actual: entry_digest,
                    });
                }
            }
            entries.insert(
                normalized.clone(),
                ValidatedArchiveEntry {
                    path: normalized,
                    size: payload.len() as u64,
                    sha256: entry_digest,
                },
            );
        }
    }

    for (expected_path, expected_digest) in &normalized_expected_entries {
        if !entries.contains_key(expected_path) {
            return Err(StoreError::ArchiveDigestMismatch {
                target: expected_path.clone(),
                expected: expected_digest.clone(),
                actual: "<missing>".to_string(),
            });
        }
    }

    Ok(ArchiveManifest {
        archive_digest: actual_archive_digest,
        entries,
    })
}

/// Validates a zip file on disk without extracting any payload.
pub fn validate_zip_file(
    archive_path: &Path,
    options: &ArchiveValidationOptions,
) -> Result<ArchiveManifest, StoreError> {
    let bytes = fs::read(archive_path)?;
    validate_zip_bytes(&bytes, options)
}

/// Strictly validates every entry and digest of `archive_path` BEFORE extracting any payload
/// into `dest_dir`.
pub fn extract_zip_verified(
    archive_path: &Path,
    dest_dir: &Path,
    options: &ArchiveValidationOptions,
) -> Result<ArchiveManifest, StoreError> {
    let bytes = fs::read(archive_path)?;
    // Pass 1: complete pre-extraction validation (zero writes to dest_dir on any error).
    let manifest = validate_zip_bytes(&bytes, options)?;

    // Pass 2: extract validated regular files safely.
    let mut archive = ZipArchive::new(Cursor::new(&bytes)).map_err(|err| {
        StoreError::ArchiveInvalid {
            detail: err.to_string(),
        }
    })?;

    fs::create_dir_all(dest_dir)?;

    for idx in 0..archive.len() {
        let mut entry = archive.by_index(idx).map_err(|err| StoreError::ArchiveInvalid {
            detail: err.to_string(),
        })?;
        if entry.is_dir() {
            continue;
        }
        let normalized = validate_entry_path(entry.name(), false)?;
        let mut target = PathBuf::from(dest_dir);
        for segment in normalized.split('/') {
            target.push(segment);
        }

        let mut payload = Vec::new();
        entry
            .read_to_end(&mut payload)
            .map_err(|err| StoreError::ArchiveInvalid {
                detail: format!("{normalized}: {err}"),
            })?;
        atomic_write_bytes(&target, &payload)?;
    }

    Ok(manifest)
}
