//! `CON-03` child process environment allowlist (`env_clear()`).

use std::collections::BTreeMap;
use std::path::PathBuf;

use crate::error::ExecError;
use crate::windows_path::validate_windows_path_env;

/// Explicit allowlist for child process environment variables.
///
/// Only `PATH`, the isolated `HOME`, the single rung's `api_key_env`, and explicit `RO_*`
/// variables may propagate to child processes spawned after `Command::env_clear()`.
#[derive(Debug, Clone)]
pub struct EnvAllowlist {
    pub path: Option<String>,
    pub isolated_home: PathBuf,
    pub api_key_env: Option<String>,
    pub ro_vars: BTreeMap<String, String>,
    pub requested_vars: BTreeMap<String, String>,
    pub validate_windows_path: bool,
}

impl EnvAllowlist {
    pub fn new(isolated_home: impl Into<PathBuf>) -> Self {
        Self {
            path: None,
            isolated_home: isolated_home.into(),
            api_key_env: None,
            ro_vars: BTreeMap::new(),
            requested_vars: BTreeMap::new(),
            validate_windows_path: cfg!(windows),
        }
    }

    pub fn with_path(mut self, path: impl Into<String>) -> Self {
        self.path = Some(path.into());
        self
    }

    pub fn with_api_key_env(mut self, env_name: impl Into<String>) -> Self {
        self.api_key_env = Some(env_name.into());
        self
    }

    pub fn with_ro_var(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.ro_vars.insert(key.into(), value.into());
        self
    }

    pub fn with_requested_var(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.requested_vars.insert(key.into(), value.into());
        self
    }

    pub fn with_windows_path_validation(mut self, enabled: bool) -> Self {
        self.validate_windows_path = enabled;
        self
    }

    /// Validates all configured/requested variables against the closed allowlist and
    /// produces the exact environment map to pass after `Command::env_clear()`.
    pub fn resolve_from_map(
        &self,
        host_env: &BTreeMap<String, String>,
    ) -> Result<BTreeMap<String, String>, ExecError> {
        if let Some(ref key_name) = self.api_key_env {
            validate_env_name(key_name)?;
        }

        // Validate explicit RO_* map.
        for key in self.ro_vars.keys() {
            if !is_valid_ro_var_name(key) {
                return Err(ExecError::env_not_allowlisted(format!(
                    "ro_vars key must start with RO_: {key}"
                )));
            }
        }

        // Validate every requested variable against the closed allowlist.
        for key in self.requested_vars.keys() {
            let allowed = key == "PATH"
                || key == "HOME"
                || self.api_key_env.as_deref() == Some(key.as_str())
                || is_valid_ro_var_name(key);
            if !allowed {
                return Err(ExecError::env_not_allowlisted(format!(
                    "environment variable is not allowlisted for child process: {key}"
                )));
            }
        }

        let mut child_env = BTreeMap::new();

        // 1. PATH (validated against Windows relative-PATH rules when enabled)
        let resolved_path = self
            .path
            .clone()
            .or_else(|| self.requested_vars.get("PATH").cloned())
            .or_else(|| host_env.get("PATH").cloned())
            .or_else(|| host_env.get("Path").cloned());
        if let Some(path_val) = resolved_path {
            if self.validate_windows_path {
                validate_windows_path_env(&path_val)?;
            }
            child_env.insert("PATH".to_string(), path_val);
        }

        // 2. Isolated HOME (never silently leaks real host HOME)
        child_env.insert(
            "HOME".to_string(),
            self.isolated_home.to_string_lossy().into_owned(),
        );

        // 3. Single rung's api_key_env (if configured and present)
        if let Some(ref api_key_name) = self.api_key_env {
            if let Some(val) = self
                .requested_vars
                .get(api_key_name)
                .or_else(|| host_env.get(api_key_name))
            {
                child_env.insert(api_key_name.clone(), val.clone());
            }
        }

        // 4. Explicit RO_* variables
        for (k, v) in &self.ro_vars {
            child_env.insert(k.clone(), v.clone());
        }
        for (k, v) in &self.requested_vars {
            if is_valid_ro_var_name(k) {
                child_env.insert(k.clone(), v.clone());
            }
        }

        Ok(child_env)
    }

    /// Resolves child environment from the current process environment.
    pub fn resolve_from_process(&self) -> Result<BTreeMap<String, String>, ExecError> {
        let host_env: BTreeMap<String, String> = std::env::vars().collect();
        self.resolve_from_map(&host_env)
    }
}

const RESERVED_API_KEY_ENV_NAMES: &[&str] = &["HOME", "PATH", "USERPROFILE", "PATHEXT"];

fn validate_env_name(name: &str) -> Result<(), ExecError> {
    if name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(ExecError::env_not_allowlisted(format!(
            "invalid environment variable name: {name:?}"
        )));
    }
    if RESERVED_API_KEY_ENV_NAMES
        .iter()
        .any(|reserved| name.eq_ignore_ascii_case(reserved))
    {
        return Err(ExecError::env_not_allowlisted(format!(
            "reserved environment variable cannot be used as api_key_env: {name}"
        )));
    }
    Ok(())
}

fn is_valid_ro_var_name(name: &str) -> bool {
    name.starts_with("RO_")
        && name.len() > 3
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
