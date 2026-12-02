//! `CON-02` workspace path jailing, unpinned config override rejection, and synthetic clock guards.

use std::path::{Path, PathBuf};

use ro_store::error::StoreError;
use ro_store::safe_fs::{read_workspace_file_nofollow, resolve_workspace_rel_path};
use serde_json::Value;

use crate::error::McpError;

/// Closed list of synthetic clock field names forbidden in `ro-mcp` JSON-RPC requests (`CON-02`).
const FORBIDDEN_CLOCK_FIELDS: &[&str] = &[
    "now",
    "_now",
    "__now",
    "clock",
    "test_now",
    "fixed_clock",
    "synthetic_now",
    "synthetic_clock",
    "clock_override",
    "now_unix_secs",
    "now_iso8601",
];

/// Closed list of config path override keys forbidden in `ro-mcp` tool arguments (`CON-02`).
const FORBIDDEN_CONFIG_KEYS: &[&str] = &[
    "certification_config",
    "certification-config",
    "--certification-config",
    "config_path",
    "config-path",
    "--config",
    "models_config",
    "models-config",
    "--models-config",
    "tests_config",
    "tests-config",
    "--tests-config",
];

/// Recursively inspects a JSON value and rejects any synthetic clock / `now` key with
/// `test_clock_unavailable_in_release_build` (`CON-02`).
pub fn reject_synthetic_clock_fields(value: &Value) -> Result<(), McpError> {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                let lowered = k.trim().to_ascii_lowercase();
                if FORBIDDEN_CLOCK_FIELDS.contains(&lowered.as_str()) {
                    return Err(McpError::TestClockUnavailableInReleaseBuild { field: k.clone() });
                }
                reject_synthetic_clock_fields(v)?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                reject_synthetic_clock_fields(item)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Recursively inspects tool arguments and rejects any arbitrary `--certification-config` or
/// unpinned config path override with `unpinned_config_path_forbidden` (`CON-02`).
pub fn reject_unpinned_config_overrides(value: &Value) -> Result<(), McpError> {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                let lowered = k.trim().to_ascii_lowercase();
                if FORBIDDEN_CONFIG_KEYS.contains(&lowered.as_str()) {
                    return Err(McpError::UnpinnedConfigPathForbidden { arg: k.clone() });
                }
                reject_unpinned_config_overrides(v)?;
            }
            Ok(())
        }
        Value::Array(items) => {
            for item in items {
                reject_unpinned_config_overrides(item)?;
            }
            Ok(())
        }
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed == "--certification-config"
                || trimmed.starts_with("--certification-config=")
                || trimmed == "--models-config"
                || trimmed.starts_with("--models-config=")
                || trimmed == "--tests-config"
                || trimmed.starts_with("--tests-config=")
            {
                return Err(McpError::UnpinnedConfigPathForbidden { arg: s.clone() });
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Resolves and verifies that `rel_path` stays strictly inside `workspace_root`, rejecting
/// traversal (`..`), absolute/drive/home paths, NUL bytes, and symlinks/NTFS reparse points.
pub fn resolve_jailed_path(workspace_root: &Path, rel_path: &str) -> Result<PathBuf, McpError> {
    if rel_path.trim().is_empty() {
        return Err(McpError::PathOutsideWorkspace {
            path: rel_path.to_string(),
            detail: "path must not be empty".to_string(),
        });
    }
    let resolved = resolve_workspace_rel_path(workspace_root, rel_path).map_err(|err| {
        map_jail_error(rel_path, err)
    })?;

    let canon_root = std::fs::canonicalize(workspace_root).map_err(|err| {
        McpError::PathOutsideWorkspace {
            path: rel_path.to_string(),
            detail: format!("failed to canonicalize workspace root: {err}"),
        }
    })?;

    if resolved.exists() {
        let canon_target = std::fs::canonicalize(&resolved).map_err(|err| {
            McpError::PathOutsideWorkspace {
                path: rel_path.to_string(),
                detail: format!("failed to canonicalize target path: {err}"),
            }
        })?;
        if !canon_target.starts_with(&canon_root) {
            return Err(McpError::PathOutsideWorkspace {
                path: rel_path.to_string(),
                detail: "canonicalized target lies outside workspace root".to_string(),
            });
        }
        return Ok(canon_target);
    }

    Ok(resolved)
}

/// Reads a regular file strictly inside `workspace_root` using `O_NOFOLLOW` /
/// `FILE_FLAG_OPEN_REPARSE_POINT`, rejecting traversal and symlinks with `path_outside_workspace`.
pub fn read_jailed_file(workspace_root: &Path, rel_path: &str) -> Result<Vec<u8>, McpError> {
    let _ = resolve_jailed_path(workspace_root, rel_path)?;
    read_workspace_file_nofollow(workspace_root, rel_path)
        .map_err(|err| map_jail_error(rel_path, err))
}

fn map_jail_error(rel_path: &str, err: StoreError) -> McpError {
    match err {
        StoreError::PathTraversal { .. } | StoreError::SymlinkOrReparsePointForbidden { .. } => {
            McpError::PathOutsideWorkspace {
                path: rel_path.to_string(),
                detail: err.to_string(),
            }
        }
        StoreError::Io(io_err) => McpError::Io(io_err),
        other => McpError::Store(other),
    }
}
