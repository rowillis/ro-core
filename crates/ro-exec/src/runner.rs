//! `CON-03` zero-shell `Command::new(exe).args(argv)` subprocess runner and brief size guard.
// governs: B-c759af3d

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
    pub stdin_data: Option<String>,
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
            stdin_data: None,
        }
    }

    pub fn with_cwd(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }

    // governs: B-6e2d990a
    pub fn with_stdin(mut self, data: impl Into<String>) -> Self {
        self.stdin_data = Some(data.into());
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

    if is_batch_script(&exe_str) {
        return Err(ExecError::shell_forbidden(format!(
            "direct batch/cmd script execution refused (resolve shims via resolve_windows_shim first): {exe_str}"
        )));
    }

    let base = normalized_exe_basename(&exe_str);
    if FORBIDDEN_SHELLS.contains(&base.as_str()) {
        return Err(ExecError::shell_forbidden(format!(
            "direct shell wrapper invocation refused: {exe_str}"
        )));
    }

    // Also refuse `env` indirection (including `-S`, `-P`, nested `env`, and `.cmd`/`.bat`).
    if base == "env" {
        validate_env_invocation(&spec.args)?;
    }

    Ok(())
}

fn is_batch_script(exe: &str) -> bool {
    let lower = exe.to_ascii_lowercase();
    lower.ends_with(".cmd") || lower.ends_with(".bat")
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

fn validate_env_invocation(mut args: &[String]) -> Result<(), ExecError> {
    loop {
        let mut idx = 0;
        let mut target_idx: Option<usize> = None;

        while idx < args.len() {
            let arg = args[idx].as_str();
            if arg == "--" {
                if idx + 1 < args.len() {
                    target_idx = Some(idx + 1);
                }
                break;
            }
            if arg == "-" {
                idx += 1;
                continue;
            }
            if arg.starts_with("--") {
                if arg == "--split-string" || arg.starts_with("--split-string=") {
                    return Err(ExecError::shell_forbidden(format!(
                        "env split-string option refused: {arg}"
                    )));
                }
                if matches!(arg, "--unset" | "--chdir" | "--argv0") {
                    idx += 2;
                    continue;
                }
                if matches!(arg, "--ignore-environment" | "--null" | "--debug")
                    || arg.starts_with("--unset=")
                    || arg.starts_with("--chdir=")
                    || arg.starts_with("--argv0=")
                    || arg.starts_with("--default-signal=")
                    || arg.starts_with("--ignore-signal=")
                    || arg.starts_with("--block-signal=")
                {
                    idx += 1;
                    continue;
                }
                return Err(ExecError::shell_forbidden(format!(
                    "unrecognized env option refused: {arg}"
                )));
            }
            if let Some(flags) = arg.strip_prefix('-') {
                if flags.contains('S') {
                    return Err(ExecError::shell_forbidden(format!(
                        "env -S split-string option refused: {arg}"
                    )));
                }
                let mut takes_value = false;
                for (pos, ch) in flags.chars().enumerate() {
                    match ch {
                        'i' | '0' | 'v' => {}
                        'u' | 'C' | 'P' | 'a' => {
                            // If this is the last char in the flag cluster, the value is the next argv.
                            // Otherwise the remainder of this arg is the inline value (e.g. `-P/bin`).
                            if pos + ch.len_utf8() == flags.len() {
                                takes_value = true;
                            }
                            break;
                        }
                        _ => {
                            return Err(ExecError::shell_forbidden(format!(
                                "unrecognized env option refused: {arg}"
                            )));
                        }
                    }
                }
                idx += if takes_value { 2 } else { 1 };
                continue;
            }
            if arg.contains('=') && !arg.starts_with('=') {
                idx += 1;
                continue;
            }
            target_idx = Some(idx);
            break;
        }

        let Some(t_idx) = target_idx else {
            return Ok(());
        };
        let target = args[t_idx].as_str();
        if is_batch_script(target) {
            return Err(ExecError::shell_forbidden(format!(
                "batch/cmd script invocation via env refused: {target}"
            )));
        }
        let target_base = normalized_exe_basename(target);
        if FORBIDDEN_SHELLS.contains(&target_base.as_str()) {
            return Err(ExecError::shell_forbidden(format!(
                "shell wrapper invocation via env refused: {target}"
            )));
        }
        if target_base == "env" {
            args = &args[t_idx + 1..];
            continue;
        }
        return Ok(());
    }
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
            .stdin(if spec.stdin_data.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(ref cwd) = spec.cwd {
            cmd.current_dir(cwd);
        }

        let Some(ref stdin_payload) = spec.stdin_data else {
            let output = retry_on_etxtbsy(|| cmd.output())?;
            return Ok(CommandOutput {
                exit_code: output.status.code(),
                success: output.status.success(),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            });
        };

        let mut child = retry_on_etxtbsy(|| cmd.spawn())?;
        let mut child_stdin = child.stdin.take();
        let mut child_stdout = child.stdout.take();
        let mut child_stderr = child.stderr.take();

        let (stdin_res, stdout_res, stderr_res) = std::thread::scope(|s| {
            let stdin_handle = s.spawn(|| -> Result<(), std::io::Error> {
                use std::io::Write;
                if let Some(mut pipe) = child_stdin.take() {
                    match pipe.write_all(stdin_payload.as_bytes()) {
                        Ok(()) => {}
                        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => {}
                        Err(e) => return Err(e),
                    }
                    let _ = pipe.flush();
                }
                Ok(())
            });
            let stdout_handle = s.spawn(|| -> Result<Vec<u8>, std::io::Error> {
                use std::io::Read;
                let mut buf = Vec::new();
                if let Some(mut pipe) = child_stdout.take() {
                    pipe.read_to_end(&mut buf)?;
                }
                Ok(buf)
            });
            let stderr_handle = s.spawn(|| -> Result<Vec<u8>, std::io::Error> {
                use std::io::Read;
                let mut buf = Vec::new();
                if let Some(mut pipe) = child_stderr.take() {
                    pipe.read_to_end(&mut buf)?;
                }
                Ok(buf)
            });

            (
                stdin_handle.join().unwrap_or_else(|_| {
                    Err(std::io::Error::other("stdin writer thread panicked"))
                }),
                stdout_handle.join().unwrap_or_else(|_| {
                    Err(std::io::Error::other("stdout reader thread panicked"))
                }),
                stderr_handle.join().unwrap_or_else(|_| {
                    Err(std::io::Error::other("stderr reader thread panicked"))
                }),
            )
        });

        let status = child.wait()?;
        stdin_res?;
        let stdout_bytes = stdout_res?;
        let stderr_bytes = stderr_res?;

        Ok(CommandOutput {
            exit_code: status.code(),
            success: status.success(),
            stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
            stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
        })
    }
}

/// Maximum retry count after the initial attempt on transient `ExecutableFileBusy` (`ETXTBSY`).
pub const ETXTBSY_MAX_RETRIES: usize = 5;

/// Maximum total spawn attempts (`1 initial + 5 retries = 6`).
pub const ETXTBSY_MAX_ATTEMPTS: usize = ETXTBSY_MAX_RETRIES + 1;

/// Base exponential backoff delay in milliseconds for transient `ETXTBSY` retries.
pub const ETXTBSY_BASE_BACKOFF_MS: u64 = 10;

/// Maximum cap on a single backoff sleep duration in milliseconds.
pub const ETXTBSY_MAX_BACKOFF_MS: u64 = 160;

/// Returns true iff `err` represents a transient `ExecutableFileBusy` (`ETXTBSY`, Unix errno 26).
/// On Windows, Win32 error 26 (`ERROR_NOT_DOS_DISK`) is intentionally excluded.
pub fn is_etxtbsy(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::ExecutableFileBusy
        || (cfg!(unix) && err.raw_os_error() == Some(26))
}

/// Bounded exponential backoff delay for retry index `retry_idx` (`0..ETXTBSY_MAX_RETRIES`).
pub fn etxtbsy_backoff_delay(retry_idx: usize) -> std::time::Duration {
    let shift = (retry_idx as u32).min(10);
    let ms = ETXTBSY_BASE_BACKOFF_MS
        .saturating_mul(1u64 << shift)
        .min(ETXTBSY_MAX_BACKOFF_MS);
    std::time::Duration::from_millis(ms)
}

/// Retries `op` on transient `ExecutableFileBusy` (`ETXTBSY`) up to `ETXTBSY_MAX_ATTEMPTS` (6)
/// total attempts with bounded exponential backoff via an injectable sleep seam.
/// Returns `Ok((val, attempts))` when recovery succeeds within the cap, or `Err((err, attempts))`
/// immediately on attempt 1 for non-`ETXTBSY` errors or on attempt 6 when exhausted.
pub fn retry_on_etxtbsy_with_seam<T, F, S>(
    mut op: F,
    mut on_sleep: S,
) -> Result<(T, usize), (std::io::Error, usize)>
where
    F: FnMut(usize) -> std::io::Result<T>,
    S: FnMut(std::time::Duration),
{
    for attempt in 0..ETXTBSY_MAX_ATTEMPTS {
        match op(attempt) {
            Ok(val) => return Ok((val, attempt + 1)),
            Err(err) if is_etxtbsy(&err) && attempt + 1 < ETXTBSY_MAX_ATTEMPTS => {
                on_sleep(etxtbsy_backoff_delay(attempt));
            }
            Err(err) => return Err((err, attempt + 1)),
        }
    }
    unreachable!("loop returns on every path by ETXTBSY_MAX_ATTEMPTS - 1")
}

/// Retries `op` on transient `ExecutableFileBusy` (`ETXTBSY`) using `std::thread::sleep`.
pub fn retry_on_etxtbsy<T, F>(mut op: F) -> std::io::Result<T>
where
    F: FnMut() -> std::io::Result<T>,
{
    retry_on_etxtbsy_with_seam(|_| op(), std::thread::sleep)
        .map(|(v, _)| v)
        .map_err(|(e, _)| e)
}

#[cfg(test)]
mod etxtbsy_tests {
    use super::*;
    use std::time::Duration;

    fn synthetic_etxtbsy() -> std::io::Error {
        std::io::Error::new(std::io::ErrorKind::ExecutableFileBusy, "synthetic ETXTBSY")
    }

    #[test]
    fn etxtbsy_retry_recovers_within_cap_and_records_exponential_backoff() {
        for faults in 0..=ETXTBSY_MAX_RETRIES {
            let mut sleeps = Vec::new();
            let res = retry_on_etxtbsy_with_seam(
                |attempt| {
                    if attempt < faults {
                        Err(synthetic_etxtbsy())
                    } else {
                        Ok(attempt)
                    }
                },
                |d| sleeps.push(d),
            );
            let (ok_attempt, total_attempts) =
                res.unwrap_or_else(|(e, a)| panic!("expected recovery for {faults} faults, got err={e} attempts={a}"));
            assert_eq!(ok_attempt, faults);
            assert_eq!(total_attempts, faults + 1);
            assert!(total_attempts <= ETXTBSY_MAX_ATTEMPTS);
            assert_eq!(sleeps.len(), faults);
            for (idx, d) in sleeps.iter().enumerate() {
                assert_eq!(*d, etxtbsy_backoff_delay(idx));
                assert!(*d >= Duration::from_millis(ETXTBSY_BASE_BACKOFF_MS));
                assert!(*d <= Duration::from_millis(ETXTBSY_MAX_BACKOFF_MS));
            }
        }
    }

    #[test]
    fn etxtbsy_retry_returns_error_cleanly_upon_cap_exhaustion() {
        let mut sleeps = Vec::new();
        let (err, attempts) = retry_on_etxtbsy_with_seam::<(), _, _>(
            |_| Err(synthetic_etxtbsy()),
            |d| sleeps.push(d),
        )
        .unwrap_err();
        assert_eq!(attempts, ETXTBSY_MAX_ATTEMPTS);
        assert_eq!(sleeps.len(), ETXTBSY_MAX_RETRIES);
        assert!(is_etxtbsy(&err));
        assert_eq!(
            sleeps,
            vec![
                Duration::from_millis(10),
                Duration::from_millis(20),
                Duration::from_millis(40),
                Duration::from_millis(80),
                Duration::from_millis(160),
            ]
        );
    }

    #[test]
    fn non_etxtbsy_error_fails_fast_on_first_attempt_with_zero_retries() {
        let mut sleeps = Vec::new();
        let (err, attempts) = retry_on_etxtbsy_with_seam::<(), _, _>(
            |_| Err(std::io::Error::new(std::io::ErrorKind::NotFound, "missing")),
            |d| sleeps.push(d),
        )
        .unwrap_err();
        assert_eq!(attempts, 1);
        assert!(sleeps.is_empty());
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    }
}
