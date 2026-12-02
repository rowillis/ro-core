//! Interactive out-of-band TTY (`/dev/tty` on POSIX, `CONIN$` on Windows) confirmation seam.

use std::path::PathBuf;

use suite_contracts::approval::ApprovalProof;

use crate::error::AuthorityError;

/// Prompt context displayed to the human operator during `Solo` interactive confirmation.
#[derive(Debug, Clone, Copy)]
pub struct TtyPromptRequest<'a> {
    pub approver_id: &'a str,
    pub action_digest: &'a str,
    pub summary: &'a str,
}

/// Trait abstracting interactive out-of-band terminal confirmation.
pub trait InteractiveConfirmationReader: Send + Sync {
    fn confirm(
        &self,
        req: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, AuthorityError>;
}

/// Confirmation reader that always refuses with `approval_out_of_band_required` (non-TTY / piped / agent context).
#[derive(Debug, Default, Clone, Copy)]
pub struct NonInteractiveReader;

impl InteractiveConfirmationReader for NonInteractiveReader {
    fn confirm(
        &self,
        _req: &TtyPromptRequest<'_>,
        _now_unix_secs: u64,
    ) -> Result<ApprovalProof, AuthorityError> {
        Err(AuthorityError::out_of_band_required(
            "interactive TTY confirmation unavailable in non-interactive or piped shell",
        ))
    }
}

fn format_confirmation_prompt(req: &TtyPromptRequest<'_>) -> String {
    format!(
        "Confirm action [digest: {}] ({}) as {} [y/N]: ",
        req.action_digest, req.summary, req.approver_id
    )
}

/// Parses a closed set of interactive confirmation answers bound to `action_digest`.
///
/// Recognized affirmative forms:
/// - `"y"` / `"yes"` (case-insensitive, trimmed)
/// - `"yes <action_digest>"` (case-insensitive `"yes"`, exact `action_digest`)
/// - `"<action_digest>"` (exact `action_digest`)
///
/// Every other form (including `"n"`, `"no"`, empty, or mismatched digests) is rejected.
pub fn parse_confirmation_response(response: &str, action_digest: &str) -> bool {
    let trimmed = response.trim();
    if trimmed.is_empty() || action_digest.is_empty() {
        return false;
    }
    if trimmed.eq_ignore_ascii_case("y") || trimmed.eq_ignore_ascii_case("yes") {
        return true;
    }
    if trimmed == action_digest {
        return true;
    }
    let mut parts = trimmed.split_whitespace();
    match (parts.next(), parts.next(), parts.next()) {
        (Some(head), Some(digest), None) => {
            head.eq_ignore_ascii_case("yes") && digest == action_digest
        }
        _ => false,
    }
}

/// POSIX interactive confirmation reader verifying `isatty` before prompting.
#[cfg(unix)]
#[derive(Debug, Clone)]
pub struct PosixTtyReader {
    path: PathBuf,
}

#[cfg(unix)]
impl PosixTtyReader {
    pub fn dev_tty() -> Self {
        Self {
            path: PathBuf::from("/dev/tty"),
        }
    }

    pub fn from_path(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }
}

#[cfg(unix)]
impl InteractiveConfirmationReader for PosixTtyReader {
    fn confirm(
        &self,
        req: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, AuthorityError> {
        use std::fs::OpenOptions;
        use std::io::{BufRead, BufReader, Write};
        use std::os::fd::AsRawFd;

        let mut tty_file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&self.path)
            .map_err(|err| {
                AuthorityError::out_of_band_required(format!(
                    "failed to open interactive TTY {}: {err}",
                    self.path.display()
                ))
            })?;

        let is_tty = unsafe { libc::isatty(tty_file.as_raw_fd()) == 1 };
        if !is_tty {
            return Err(AuthorityError::out_of_band_required(format!(
                "{} is not an interactive TTY",
                self.path.display()
            )));
        }

        let prompt = format_confirmation_prompt(req);
        tty_file.write_all(prompt.as_bytes()).map_err(|err| {
            AuthorityError::out_of_band_required(format!("failed writing TTY prompt: {err}"))
        })?;
        tty_file.flush().map_err(|err| {
            AuthorityError::out_of_band_required(format!("failed flushing TTY prompt: {err}"))
        })?;

        let mut reader = BufReader::new(tty_file);
        let mut line = String::new();
        let bytes = reader.read_line(&mut line).map_err(|err| {
            AuthorityError::out_of_band_required(format!("failed reading TTY confirmation: {err}"))
        })?;
        if bytes == 0 || !parse_confirmation_response(&line, req.action_digest) {
            return Err(AuthorityError::out_of_band_required(
                "interactive TTY confirmation declined or did not match action_digest",
            ));
        }

        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: req.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}

/// Platform-neutral backend trait for Windows `CONIN$` interactive confirmation (exercised live on `windows-latest` in Slice 4).
pub trait ConinConsoleBackend: Send + Sync {
    fn is_interactive_console(&self) -> bool;
    fn prompt_and_read_line(&self, prompt: &str) -> Result<String, AuthorityError>;
}

/// Live Windows `CONIN$`/`CONOUT$` backend verifying terminal attachment before prompting.
#[cfg(windows)]
#[derive(Debug, Default, Clone, Copy)]
pub struct Win32ConinBackend;

#[cfg(windows)]
impl ConinConsoleBackend for Win32ConinBackend {
    fn is_interactive_console(&self) -> bool {
        use std::fs::OpenOptions;
        use std::io::IsTerminal;

        OpenOptions::new()
            .read(true)
            .open("CONIN$")
            .map(|f| f.is_terminal())
            .unwrap_or(false)
    }

    fn prompt_and_read_line(&self, prompt: &str) -> Result<String, AuthorityError> {
        use std::fs::OpenOptions;
        use std::io::{BufRead, BufReader, IsTerminal, Write};

        let conin = OpenOptions::new().read(true).open("CONIN$").map_err(|err| {
            AuthorityError::out_of_band_required(format!("failed to open CONIN$: {err}"))
        })?;
        if !conin.is_terminal() {
            return Err(AuthorityError::out_of_band_required(
                "CONIN$ is not attached to an interactive console",
            ));
        }

        let mut conout = OpenOptions::new()
            .write(true)
            .open("CONOUT$")
            .map_err(|err| {
                AuthorityError::out_of_band_required(format!("failed to open CONOUT$: {err}"))
            })?;
        conout.write_all(prompt.as_bytes()).map_err(|err| {
            AuthorityError::out_of_band_required(format!("failed writing CONOUT$ prompt: {err}"))
        })?;
        conout.flush().map_err(|err| {
            AuthorityError::out_of_band_required(format!("failed flushing CONOUT$ prompt: {err}"))
        })?;

        let mut reader = BufReader::new(conin);
        let mut line = String::new();
        let bytes = reader.read_line(&mut line).map_err(|err| {
            AuthorityError::out_of_band_required(format!("failed reading CONIN$: {err}"))
        })?;
        if bytes == 0 {
            return Err(AuthorityError::out_of_band_required(
                "EOF while reading CONIN$ confirmation",
            ));
        }
        Ok(line)
    }
}

/// Trait-abstracted `CONIN$` confirmation reader usable on all platforms for testing and wired to `Win32ConinBackend` on Windows.
pub struct ConinConfirmationReader<B: ConinConsoleBackend> {
    backend: B,
}

impl<B: ConinConsoleBackend> ConinConfirmationReader<B> {
    pub fn new(backend: B) -> Self {
        Self { backend }
    }
}

impl<B: ConinConsoleBackend> InteractiveConfirmationReader for ConinConfirmationReader<B> {
    fn confirm(
        &self,
        req: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, AuthorityError> {
        if !self.backend.is_interactive_console() {
            return Err(AuthorityError::out_of_band_required(
                "CONIN$ is not attached to an interactive console",
            ));
        }
        let prompt = format_confirmation_prompt(req);
        let response = self.backend.prompt_and_read_line(&prompt)?;
        if !parse_confirmation_response(&response, req.action_digest) {
            return Err(AuthorityError::out_of_band_required(
                "CONIN$ confirmation declined or did not match action_digest",
            ));
        }
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: req.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}
