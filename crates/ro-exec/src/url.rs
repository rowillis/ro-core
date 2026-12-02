//! `CON-03` `https://`-only OS-native URL launcher.

use crate::error::ExecError;
use crate::runner::{validate_no_shell_wrapper, CommandSpec};

/// Target operating system for platform-neutral URL launcher command construction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetOs {
    MacOs,
    Linux,
    Windows,
}

impl TargetOs {
    pub const fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(target_os = "windows") {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

/// A validated `https://` URL safe for OS-native argv launching.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedHttpsUrl(String);

impl ValidatedHttpsUrl {
    /// Parses and validates a URL strictly requiring the `https://` scheme and a valid host.
    pub fn parse(raw: &str) -> Result<Self, ExecError> {
        if raw.is_empty() {
            return Err(ExecError::unsafe_url_scheme("URL must not be empty"));
        }
        if raw.bytes().any(|b| b <= 0x20 || b == 0x7f) {
            return Err(ExecError::unsafe_url_scheme(
                "URL must not contain whitespace or control characters",
            ));
        }

        let Some((scheme, rest)) = raw.split_once("://") else {
            return Err(ExecError::unsafe_url_scheme(format!(
                "URL missing https:// scheme: {raw}"
            )));
        };

        if !scheme.eq_ignore_ascii_case("https") {
            return Err(ExecError::unsafe_url_scheme(format!(
                "non-https URL scheme refused: {scheme}"
            )));
        }

        // Extract authority before `/`, `?`, or `#`
        let authority_end = rest
            .find(['/', '?', '#'])
            .unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        if authority.is_empty() || authority.contains('@') {
            return Err(ExecError::unsafe_url_scheme(format!(
                "URL has empty or unsafe authority: {raw}"
            )));
        }

        // Validate host (strip optional :port, handle IPv6 literals `[::1]`)
        let host = if authority.starts_with('[') {
            let Some(end_bracket) = authority.find(']') else {
                return Err(ExecError::unsafe_url_scheme("unclosed IPv6 host literal"));
            };
            &authority[1..end_bracket]
        } else {
            authority.split(':').next().unwrap_or("")
        };

        if host.is_empty()
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
        {
            return Err(ExecError::unsafe_url_scheme(format!(
                "URL has invalid host: {host:?}"
            )));
        }

        Ok(Self(format!("https://{rest}")))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Builds an OS-native zero-shell `CommandSpec` for opening a validated `https://` URL.
pub fn build_url_launch_command(
    url: &ValidatedHttpsUrl,
    target_os: TargetOs,
) -> Result<CommandSpec, ExecError> {
    let spec = match target_os {
        TargetOs::MacOs => CommandSpec::new("/usr/bin/open", vec![url.as_str().to_string()]),
        TargetOs::Linux => CommandSpec::new("xdg-open", vec![url.as_str().to_string()]),
        TargetOs::Windows => CommandSpec::new("explorer.exe", vec![url.as_str().to_string()]),
    };
    validate_no_shell_wrapper(&spec)?;
    Ok(spec)
}
