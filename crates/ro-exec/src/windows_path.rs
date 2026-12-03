//! `CON-03` platform-neutral Windows relative-`PATH` rejection and shell-free `.cmd`/`.bat` shim resolution.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::ExecError;
use crate::runner::{validate_no_shell_wrapper, CommandSpec};

/// Result of resolving a Windows `.cmd`/`.bat` shim without invoking `cmd.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedShim {
    pub executable: PathBuf,
    pub prefix_args: Vec<String>,
}

/// Validates a Windows `PATH` string platform-neutrally, rejecting relative entries such as `.`.
///
/// An entry is accepted only if it is an absolute Windows drive-rooted path (`C:\...` or `C:/...`)
/// or a UNC path (`\\server\share...`). Empty trailing separators are ignored, but an entirely
/// empty `PATH` or any relative/drive-relative entry (`.`, `.\bin`, `..\bin`, `dir`, `/unix`)
/// returns `relative_path_entry_rejected`.
pub fn validate_windows_path_env(path_value: &str) -> Result<Vec<PathBuf>, ExecError> {
    if path_value.contains('\0') {
        return Err(ExecError::relative_path_rejected(
            "Windows PATH contains NUL byte",
        ));
    }

    let mut entries = Vec::new();
    for raw in path_value.split(';') {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let unquoted = strip_matching_quotes(trimmed);
        if unquoted.is_empty() || !is_absolute_windows_path(unquoted) {
            return Err(ExecError::relative_path_rejected(format!(
                "relative or non-absolute Windows PATH entry rejected: {unquoted:?}"
            )));
        }
        entries.push(PathBuf::from(unquoted));
    }

    if entries.is_empty() {
        return Err(ExecError::relative_path_rejected(
            "Windows PATH contains no valid absolute entries",
        ));
    }

    Ok(entries)
}

fn strip_matching_quotes(s: &str) -> &str {
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn is_absolute_windows_path(entry: &str) -> bool {
    let bytes = entry.as_bytes();
    // Drive-rooted: `C:\...` or `C:/...`
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return !has_relative_dot_segment(&entry[3..]);
    }
    // UNC path: `\\server\share`
    if entry.starts_with(r"\\") && entry.len() > 2 {
        return !has_relative_dot_segment(&entry[2..]);
    }
    false
}

fn has_relative_dot_segment(rest: &str) -> bool {
    rest.split(['\\', '/'])
        .any(|seg| seg == "." || seg == "..")
}

/// Resolves a `.cmd`/`.bat` shim file into a discrete executable + prefix argv without a shell.
///
/// Recognizes a closed set of standard wrapper shim forms (npm `SET _prog=...` + `%dp0%` shims
/// and direct `@"<exe>" [args...] %*` wrappers) and refuses any shell-wrapper target, chained
/// shell operators, or unrecognized batch logic.
pub fn resolve_windows_shim(shim_path: &Path) -> Result<ResolvedShim, ExecError> {
    let content = fs::read_to_string(shim_path)?;
    let shim_dir = shim_path.parent().unwrap_or_else(|| Path::new(""));
    parse_windows_shim_content(&content, shim_dir)
}

fn parse_windows_shim_content(content: &str, shim_dir: &Path) -> Result<ResolvedShim, ExecError> {
    let mut prog_var: Option<String> = None;
    let mut invocation_line: Option<String> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let upper = line.to_ascii_uppercase();

        // Ignore standard safe batch boilerplate lines.
        if upper == "@ECHO OFF"
            || upper == "ECHO OFF"
            || upper == "SETLOCAL"
            || upper == "ENDLOCAL"
            || upper.starts_with("REM ")
            || upper.starts_with("::")
            || upper.starts_with(':')
            || upper.starts_with("GOTO ")
            || upper.starts_with("EXIT /B")
            || upper.starts_with("CALL :FIND_DP0")
            || upper == "SET DP0=%~DP0"
            || upper == "SET \"DP0=%~DP0\""
        {
            continue;
        }

        // Capture `SET _prog=...` or `SET "_prog=..."`
        if let Some(val) = parse_set_prog(line) {
            prog_var = Some(val);
            continue;
        }

        // Handle standard npm `.cmd` execution footer:
        // `ENDLOCAL & GOTO #_undefined_# 2>NUL || title %COMSPEC% & <exec_part>`
        if let Some(exec_part) = extract_npm_footer_invocation(line) {
            if invocation_line.is_some() {
                return Err(ExecError::shim_failed(
                    "shim contains multiple invocation lines",
                ));
            }
            invocation_line = Some(exec_part.to_string());
            continue;
        }

        // Direct single-line wrapper invocation ending in `%*` (optionally prefixed with `@`)
        let candidate = line.strip_prefix('@').unwrap_or(line).trim();
        if candidate.ends_with("%*") {
            if invocation_line.is_some() {
                return Err(ExecError::shim_failed(
                    "shim contains multiple invocation lines",
                ));
            }
            invocation_line = Some(candidate.to_string());
            continue;
        }

        // Closed set (Rule 17): any unrecognized batch statement is refused.
        return Err(ExecError::shim_failed(format!(
            "unrecognized batch statement in shim: {line}"
        )));
    }

    let exec_line = invocation_line.ok_or_else(|| {
        ExecError::shim_failed("no recognized shim invocation line found")
    })?;

    // Reject any shell chaining, pipes, or redirections in the invocation line.
    if contains_unquoted_batch_metachar(&exec_line) {
        return Err(ExecError::shim_failed(format!(
            "shim invocation contains forbidden shell operator: {exec_line}"
        )));
    }

    let raw_tokens = tokenize_windows_cmd_line(&exec_line)?;
    if raw_tokens.is_empty() {
        return Err(ExecError::shim_failed("empty shim invocation"));
    }

    // Strip trailing `%*` placeholder; caller appends discrete argv directly.
    let mut tokens: Vec<String> = raw_tokens
        .into_iter()
        .filter(|tok| tok != "%*")
        .map(|tok| expand_shim_vars(&tok, shim_dir, prog_var.as_deref()))
        .collect::<Result<Vec<_>, _>>()?;

    if tokens.is_empty() {
        return Err(ExecError::shim_failed("shim resolved to no executable"));
    }

    let exe = PathBuf::from(tokens.remove(0));
    let spec = CommandSpec::new(&exe, tokens.clone());
    // Ensure the unwrapped target itself is never a forbidden shell wrapper (e.g. `cmd.exe`).
    validate_no_shell_wrapper(&spec)?;

    Ok(ResolvedShim {
        executable: exe,
        prefix_args: tokens,
    })
}

fn parse_set_prog(line: &str) -> Option<String> {
    let rest = line
        .strip_prefix("SET ")
        .or_else(|| line.strip_prefix("set "))
        .or_else(|| line.strip_prefix("Set "))?
        .trim();
    let unquoted = strip_matching_quotes(rest);
    let (key, val) = unquoted.split_once('=')?;
    if key.trim().eq_ignore_ascii_case("_prog") {
        let cleaned = strip_matching_quotes(val.trim());
        if !cleaned.is_empty() {
            return Some(cleaned.to_string());
        }
    }
    None
}

fn extract_npm_footer_invocation(line: &str) -> Option<&str> {
    const NPM_MARKER: &str = "title %COMSPEC% & ";
    let upper_prefix = "ENDLOCAL & GOTO #_UNDEFINED_# 2>NUL || ";
    let prefix = line.get(..upper_prefix.len())?;
    if !prefix.eq_ignore_ascii_case(upper_prefix) {
        return None;
    }
    let after_prefix = &line[upper_prefix.len()..];
    let idx = after_prefix.find(NPM_MARKER)?;
    Some(after_prefix[idx + NPM_MARKER.len()..].trim())
}

fn contains_unquoted_batch_metachar(line: &str) -> bool {
    let mut in_quotes = false;
    for ch in line.chars() {
        match ch {
            '"' => in_quotes = !in_quotes,
            '&' | '|' | '>' | '<' | ';' | '`' | '\n' | '\r' if !in_quotes => return true,
            _ => {}
        }
    }
    false
}

fn tokenize_windows_cmd_line(line: &str) -> Result<Vec<String>, ExecError> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut saw_token = false;

    for ch in line.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                saw_token = true;
            }
            c if c.is_ascii_whitespace() && !in_quotes => {
                if saw_token {
                    tokens.push(std::mem::take(&mut current));
                    saw_token = false;
                }
            }
            c => {
                current.push(c);
                saw_token = true;
            }
        }
    }

    if in_quotes {
        return Err(ExecError::shim_failed("unclosed quote in shim invocation"));
    }
    if saw_token {
        tokens.push(current);
    }

    Ok(tokens)
}

fn expand_shim_vars(
    token: &str,
    shim_dir: &Path,
    prog_var: Option<&str>,
) -> Result<String, ExecError> {
    let mut out = token.to_string();

    if out.contains("%_prog%") {
        let prog = prog_var.ok_or_else(|| {
            ExecError::shim_failed("shim references %_prog% without SET _prog=")
        })?;
        out = out.replace("%_prog%", prog);
    }

    // Refuse any unrecognized `%VAR%` variable references BEFORE substituting `shim_dir`,
    // so legitimate `%` characters in the repository/directory path (e.g. `repo %100%`)
    // are preserved rather than misidentified as unexpanded batch variables.
    let remainder = out.replace("%~dp0", "").replace("%dp0%", "");
    if remainder.contains('%') {
        return Err(ExecError::shim_failed(format!(
            "unrecognized variable expansion in shim token: {out}"
        )));
    }

    let dir_str = shim_dir.to_string_lossy();
    let dir_no_trailing = dir_str.trim_end_matches(['/', '\\']);

    if out.contains("%~dp0\\") || out.contains("%~dp0/") || out.contains("%~dp0") {
        out = out
            .replace("%~dp0\\", &format!("{dir_no_trailing}/"))
            .replace("%~dp0/", &format!("{dir_no_trailing}/"))
            .replace("%~dp0", dir_no_trailing);
        if !cfg!(windows) {
            out = out.replace('\\', "/");
        }
    }
    if out.contains("%dp0%\\") || out.contains("%dp0%/") || out.contains("%dp0%") {
        out = out
            .replace("%dp0%\\", &format!("{dir_no_trailing}/"))
            .replace("%dp0%/", &format!("{dir_no_trailing}/"))
            .replace("%dp0%", dir_no_trailing);
        if !cfg!(windows) {
            out = out.replace('\\', "/");
        }
    }

    Ok(out)
}

/// Resolves an executable name against validated Windows `PATH` directories,
/// unwrapping `.cmd`/`.bat` shims without invoking `cmd.exe`.
pub fn resolve_executable_in_windows_path(
    exe: &str,
    path_entries: &[PathBuf],
) -> Result<ResolvedShim, ExecError> {
    if exe.is_empty() || exe.contains('\0') {
        return Err(ExecError::invalid_command("empty or NUL executable name"));
    }

    let lower = exe.to_ascii_lowercase();
    let is_shim_ext = lower.ends_with(".cmd") || lower.ends_with(".bat");
    if !is_shim_ext {
        let base_spec = CommandSpec::new(exe, vec![]);
        validate_no_shell_wrapper(&base_spec)?;
    }

    let has_known_ext = lower.ends_with(".exe")
        || lower.ends_with(".com")
        || is_shim_ext;

    for dir in path_entries {
        if has_known_ext {
            let candidate = dir.join(exe);
            if candidate.is_file() {
                if lower.ends_with(".cmd") || lower.ends_with(".bat") {
                    return resolve_windows_shim(&candidate);
                }
                return Ok(ResolvedShim {
                    executable: candidate,
                    prefix_args: Vec::new(),
                });
            }
        } else {
            for ext in [".exe", ".com", ".cmd", ".bat"] {
                let candidate = dir.join(format!("{exe}{ext}"));
                if candidate.is_file() {
                    if ext == ".cmd" || ext == ".bat" {
                        return resolve_windows_shim(&candidate);
                    }
                    return Ok(ResolvedShim {
                        executable: candidate,
                        prefix_args: Vec::new(),
                    });
                }
            }
        }
    }

    Err(ExecError::shim_failed(format!(
        "executable {exe:?} not found in validated Windows PATH entries"
    )))
}
