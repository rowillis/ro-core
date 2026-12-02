//! `CON-03` zero-shell `Command::new(exe).args(argv)` subprocess runner and brief size guard.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use crate::env::EnvAllowlist;
use crate::error::ExecError;

/// Soft warning target for rung briefs (6 KiB).
pub const RUN_BRIEF_SOFT_TARGET_BYTES: usize = 6 * 1024;

/// Hard maximum cap for rung briefs (64 KiB).
pub const RUN_BRIEF_HARD_CAP_BYTES: usize = 64 * 1024;

/// Closed set of forbidden shell wrapper basenames (lowercase, extension-stripped).
const FORBIDDEN_SHELLS: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "dash",
    "ash",
    "ksh",
    "csh",
    "tcsh",
    "fish",
    "cmd",
    "command",
    "powershell",
    "pwsh",
    "wscript",
    "cscript",
    "mshta",
];

/// Result of checking a rung brief's byte length.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BriefSizeStatus {
    WithinTarget { bytes: usize },
    OverSoftTarget { bytes: usize },
}

/// Structured argument template element for zero-interpolation placeholder binding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArgTemplate {
    Literal(String),
    Placeholder(String),
    PlaceholderList(String),
}

/// Discrete executable + argv specification validated to exclude shell wrappers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandSpec {
    pub executable: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
}

/// Captured subprocess execution result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandOutput {
    pub exit_code: Option<i32>,
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

impl CommandSpec {
    pub fn new(executable: impl Into<PathBuf>, args: Vec<String>) -> Self {
        Self {
            executable: executable.into(),
            args,
            cwd: None,
        }
    }

    pub fn with_cwd(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }

    /// Binds a structured per-argument template into a discrete `CommandSpec` with zero
    /// string interpolation and validates that the executable is not a forbidden shell wrapper.
    pub fn from_template(
        executable: impl Into<PathBuf>,
        template: &[ArgTemplate],
        scalars: &BTreeMap<String, String>,
        lists: &BTreeMap<String, Vec<String>>,
    ) -> Result<Self, ExecError> {
        let mut args = Vec::with_capacity(template.len());
        for part in template {
            match part {
                ArgTemplate::Literal(lit) => args.push(lit.clone()),
                ArgTemplate::Placeholder(key) => {
                    let val = scalars.get(key).ok_or_else(|| {
                        ExecError::invalid_command(format!(
                            "missing scalar placeholder binding: {key}"
                        ))
                    })?;
                    args.push(val.clone());
                }
                ArgTemplate::PlaceholderList(key) => {
                    let vals = lists.get(key).ok_or_else(|| {
                        ExecError::invalid_command(format!(
                            "missing list placeholder binding: {key}"
                        ))
                    })?;
                    args.extend(vals.iter().cloned());
                }
            }
        }
        let spec = Self::new(executable, args);
        validate_no_shell_wrapper(&spec)?;
        Ok(spec)
    }
}

/// Checks rung brief length against the 6 KiB soft target and 64 KiB hard cap.
pub fn check_run_brief_size(brief: &str) -> Result<BriefSizeStatus, ExecError> {
    let bytes = brief.len();
    if bytes > RUN_BRIEF_HARD_CAP_BYTES {
        return Err(ExecError::RunBriefTooLong {
            actual_bytes: bytes,
            max_bytes: RUN_BRIEF_HARD_CAP_BYTES,
        });
    }
    if bytes > RUN_BRIEF_SOFT_TARGET_BYTES {
        Ok(BriefSizeStatus::OverSoftTarget { bytes })
    } else {
        Ok(BriefSizeStatus::WithinTarget { bytes })
    }
}

/// Validates that `spec` does not invoke a shell wrapper (directly or through `env`).
pub fn validate_no_shell_wrapper(spec: &CommandSpec) -> Result<(), ExecError> {
    let exe_str = spec.executable.to_string_lossy();
    if exe_str.is_empty() || exe_str.contains('\0') {
        return Err(ExecError::invalid_command(
            "executable path must be non-empty and NUL-free",
        ));
    }
    for arg in &spec.args {
        if arg.contains('\0') {
            return Err(ExecError::invalid_command("argument contains NUL byte"));
        }
    }

    let base = normalized_exe_basename(&exe_str);
    if FORBIDDEN_SHELLS.contains(&base.as_str()) {
        return Err(ExecError::shell_forbidden(format!(
            "direct shell wrapper invocation refused: {exe_str}"
        )));
    }

    // Also refuse `env <shell> ...` indirection.
    if base == "env" {
        if let Some(target) = first_env_target(&spec.args) {
            let target_base = normalized_exe_basename(target);
            if FORBIDDEN_SHELLS.contains(&target_base.as_str()) {
                return Err(ExecError::shell_forbidden(format!(
                    "shell wrapper invocation via env refused: {target}"
                )));
            }
        }
    }

    Ok(())
}

fn normalized_exe_basename(exe: &str) -> String {
    let file_part = exe
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(exe)
        .to_ascii_lowercase();
    for ext in [".exe", ".cmd", ".bat", ".com"] {
        if let Some(stripped) = file_part.strip_suffix(ext) {
            return stripped.to_string();
        }
    }
    file_part
}

fn first_env_target(args: &[String]) -> Option<&str> {
    let mut skip_next = false;
    for arg in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if arg == "--" {
            continue;
        }
        if arg == "-u" || arg == "--unset" || arg == "-C" || arg == "--chdir" {
            skip_next = true;
            continue;
        }
        if arg.starts_with('-') || arg.contains('=') {
            continue;
        }
        return Some(arg.as_str());
    }
    None
}

/// Zero-shell subprocess runner enforcing `Command::new(exe).args(argv)` and `env_clear()`.
pub struct ZeroShellRunner;

impl ZeroShellRunner {
    /// Executes `spec` directly via `Command::new(exe).args(argv)` after `env_clear()`
    /// with only the validated `EnvAllowlist` variables.
    pub fn run(spec: &CommandSpec, env: &EnvAllowlist) -> Result<CommandOutput, ExecError> {
        validate_no_shell_wrapper(spec)?;
        let resolved_env = env.resolve_from_process()?;

        let mut cmd = Command::new(&spec.executable);
        cmd.args(&spec.args)
            .env_clear()
            .envs(&resolved_env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(ref cwd) = spec.cwd {
            cmd.current_dir(cwd);
        }

        let output = cmd.output()?;
        Ok(CommandOutput {
            exit_code: output.status.code(),
            success: output.status.success(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }
}
