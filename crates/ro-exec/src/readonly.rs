//! `CON-03` single unified read-only rung allowlist across all harnesses.

use crate::error::ExecError;

/// Closed set of supported agent harnesses sharing one unified read-only policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum HarnessKind {
    Claude,
    Codex,
    Gemini,
    Grok,
}

/// Read-only agent roles governed by `ReadOnlyGate`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ReadOnlyRole {
    Tasker,
    Planner,
    Advisor,
    Certifier,
}

/// A tool or command permission request from a read-only harness rung.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadOnlyRequest {
    Tool { name: String },
    Command { raw: String },
    Argv { argv: Vec<String> },
}

/// Closed set of read-only tool names allowed across all harnesses.
const ALLOWED_READONLY_TOOLS: &[&str] = &[
    "Read",
    "Glob",
    "Grep",
    "LS",
    "read_file",
    "list_dir",
    "glob",
    "grep",
    "search_files",
];

/// Closed set of read-only `ro` / `gdd` subcommands.
const ALLOWED_CONTROLLER_SUBCOMMANDS: &[&str] = &[
    "status",
    "next",
    "repo",
    "version",
    "behaviors",
    "outcomes",
    "areas",
    "goals",
    "ideas",
    "plans",
    "findings",
    "audit",
    "handoff",
    "help",
    "--help",
    "-h",
    "--version",
];

/// Unified read-only rung policy gate applied identically across all harnesses.
pub struct ReadOnlyGate;

impl ReadOnlyGate {
    /// Authorizes a read-only harness request against the single unified allowlist.
    ///
    /// `_harness` and `_role` intentionally share one identical policy so no harness can
    /// widen read-only permissions beyond the closed allowlist.
    pub fn authorize(
        _harness: HarnessKind,
        _role: ReadOnlyRole,
        request: &ReadOnlyRequest,
    ) -> Result<Vec<String>, ExecError> {
        match request {
            ReadOnlyRequest::Tool { name } => {
                if ALLOWED_READONLY_TOOLS.contains(&name.as_str()) {
                    Ok(vec![name.clone()])
                } else {
                    Err(ExecError::readonly_violation(format!(
                        "tool not in unified read-only allowlist: {name}"
                    )))
                }
            }
            ReadOnlyRequest::Command { raw } => {
                let argv = tokenize_single_command(raw)?;
                validate_readonly_argv(&argv)?;
                Ok(argv)
            }
            ReadOnlyRequest::Argv { argv } => {
                validate_readonly_argv(argv)?;
                Ok(argv.clone())
            }
        }
    }
}

/// Closed non-chained command tokenizer rejecting shell chains, pipes, redirections,
/// command/parameter substitutions, and backslash escapes (`\` / `"` / `$`).
fn tokenize_single_command(raw: &str) -> Result<Vec<String>, ExecError> {
    if raw.trim().is_empty() {
        return Err(ExecError::readonly_violation("empty read-only command"));
    }
    if raw.contains('\0') || raw.contains('\n') || raw.contains('\r') {
        return Err(ExecError::readonly_violation(
            "multiline or NUL-containing command forbidden in read-only rung",
        ));
    }

    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut rest = raw;
    let mut in_single = false;
    let mut in_double = false;
    let mut saw_token = false;

    while !rest.is_empty() {
        if !in_single
            && !in_double
            && !saw_token
            && tokens.is_empty()
            && rest.starts_with(r".\gdd")
            && rest[r".\gdd".len()..]
                .chars()
                .next()
                .is_none_or(|next_ch| next_ch.is_ascii_whitespace())
        {
            tokens.push(r".\gdd".to_string());
            rest = &rest[r".\gdd".len()..];
            continue;
        }

        let ch = rest.chars().next().ok_or_else(|| {
            ExecError::readonly_violation("unexpected end of read-only command")
        })?;
        rest = &rest[ch.len_utf8()..];

        if in_single {
            if ch == '\'' {
                in_single = false;
            } else {
                current.push(ch);
            }
            continue;
        }

        if in_double {
            match ch {
                '"' => in_double = false,
                '`' => {
                    return Err(ExecError::readonly_violation(
                        "backtick command substitution forbidden in read-only rung",
                    ));
                }
                '$' => {
                    return Err(ExecError::readonly_violation(
                        "parameter/command expansion forbidden inside double quotes in read-only rung",
                    ));
                }
                '\\' => {
                    return Err(ExecError::readonly_violation(
                        "backslash escape forbidden inside double quotes in read-only rung",
                    ));
                }
                c => current.push(c),
            }
            continue;
        }

        match ch {
            '\'' => {
                in_single = true;
                saw_token = true;
            }
            '"' => {
                in_double = true;
                saw_token = true;
            }
            ';' | '&' | '|' | '>' | '<' | '`' | '$' | '(' | ')' | '{' | '}' | '\\' => {
                return Err(ExecError::readonly_violation(format!(
                    "shell metacharacter {ch:?} forbidden in read-only rung"
                )));
            }
            c if c.is_ascii_whitespace() => {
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

    if in_single || in_double {
        return Err(ExecError::readonly_violation(
            "unclosed quote in read-only command",
        ));
    }
    if saw_token {
        tokens.push(current);
    }

    if tokens.is_empty() {
        return Err(ExecError::readonly_violation("empty read-only command"));
    }

    Ok(tokens)
}

fn validate_readonly_argv(argv: &[String]) -> Result<(), ExecError> {
    if argv.is_empty() {
        return Err(ExecError::readonly_violation("empty read-only argv"));
    }

    let exe = argv[0].as_str();
    let canonical = validate_readonly_exe(exe)?;
    let args = &argv[1..];

    match canonical {
        "ro" | "gdd" => validate_controller_readonly(args),
        "git" => validate_git_readonly(args),
        "ls" => validate_simple_readonly_tool("ls", args, &["-l", "-a", "-la", "-al", "-1", "-R", "-h"]),
        "cat" => validate_simple_readonly_tool("cat", args, &["-n", "-b"]),
        "head" | "tail" => validate_head_tail_readonly(canonical, args),
        "wc" => validate_simple_readonly_tool("wc", args, &["-l", "-w", "-c", "-m"]),
        "pwd" => {
            if args.is_empty() {
                Ok(())
            } else {
                Err(ExecError::readonly_violation("pwd takes no arguments in read-only rung"))
            }
        }
        "stat" | "file" => validate_simple_readonly_tool(canonical, args, &["--"]),
        other => Err(ExecError::readonly_violation(format!(
            "command {other:?} is not in the unified read-only rung allowlist"
        ))),
    }
}

/// Validates executable path against a closed set, rejecting untrusted path-prefixed binaries.
fn validate_readonly_exe(exe: &str) -> Result<&'static str, ExecError> {
    if exe.contains(['/', '\\']) {
        if exe == "./gdd" || exe == r".\gdd" {
            return Ok("gdd");
        }
        if let Some(rest) = exe
            .strip_prefix("/bin/")
            .or_else(|| exe.strip_prefix("/usr/bin/"))
        {
            if !rest.contains(['/', '\\']) {
                return match rest {
                    "git" => Ok("git"),
                    "ls" => Ok("ls"),
                    "cat" => Ok("cat"),
                    "head" => Ok("head"),
                    "tail" => Ok("tail"),
                    "wc" => Ok("wc"),
                    "pwd" => Ok("pwd"),
                    "stat" => Ok("stat"),
                    "file" => Ok("file"),
                    _ => Err(ExecError::readonly_violation(format!(
                        "command {exe:?} is not in the unified read-only rung allowlist"
                    ))),
                };
            }
        }
        return Err(ExecError::readonly_violation(format!(
            "path-prefixed executable {exe:?} is forbidden in read-only rungs"
        )));
    }

    let lower = exe.to_ascii_lowercase();
    let base = lower.strip_suffix(".exe").unwrap_or(&lower);
    // Closed set (Rule 17): bare `node`, `rg`, `python`, shells, writers, and any
    // unrecognized binary are rejected with `readonly_harness_violation`.
    match base {
        "ro" => Ok("ro"),
        "gdd" => Ok("gdd"),
        "git" => Ok("git"),
        "ls" => Ok("ls"),
        "cat" => Ok("cat"),
        "head" => Ok("head"),
        "tail" => Ok("tail"),
        "wc" => Ok("wc"),
        "pwd" => Ok("pwd"),
        "stat" => Ok("stat"),
        "file" => Ok("file"),
        other => Err(ExecError::readonly_violation(format!(
            "command {other:?} is not in the unified read-only rung allowlist"
        ))),
    }
}

fn validate_controller_readonly(args: &[String]) -> Result<(), ExecError> {
    let Some(sub) = args.first().map(String::as_str) else {
        return Err(ExecError::readonly_violation(
            "controller command requires a read-only subcommand",
        ));
    };

    if ALLOWED_CONTROLLER_SUBCOMMANDS.contains(&sub) {
        return Ok(());
    }

    // Two-word read-only controller subcommands: `surfaces check`, `models resolve`
    if let Some(sub2) = args.get(1).map(String::as_str) {
        if (sub == "surfaces" && sub2 == "check") || (sub == "models" && sub2 == "resolve") {
            return Ok(());
        }
    }

    Err(ExecError::readonly_violation(format!(
        "controller subcommand {sub:?} is not allowlisted for read-only rungs"
    )))
}

fn validate_git_readonly(args: &[String]) -> Result<(), ExecError> {
    let mut idx = 0;
    // Allow only safe global git flags before the subcommand; reject `-c`, `--config-env`,
    // `--exec-path`, etc.
    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "--no-pager" {
            idx += 1;
        } else if arg == "-C" {
            if idx + 1 >= args.len() {
                return Err(ExecError::readonly_violation(
                    "git -C requires a directory argument",
                ));
            }
            idx += 2; // `-C <path>`
        } else if arg.starts_with('-') {
            return Err(ExecError::readonly_violation(format!(
                "unsafe or unrecognized global git flag in read-only rung: {arg}"
            )));
        } else {
            break;
        }
    }

    let Some(sub) = args.get(idx).map(String::as_str) else {
        return Err(ExecError::readonly_violation(
            "git invocation missing read-only subcommand",
        ));
    };
    let sub_args = &args[idx + 1..];

    match sub {
        "status" => validate_git_flags(
            "git status",
            sub_args,
            &[
                "-s",
                "--short",
                "--porcelain",
                "-b",
                "--branch",
                "--ignored",
                "--untracked-files",
                "--untracked-files=no",
                "--untracked-files=normal",
                "--untracked-files=all",
            ],
            &[],
        ),
        "diff" => validate_git_flags(
            "git diff",
            sub_args,
            &[
                "--stat",
                "--numstat",
                "--shortstat",
                "--name-only",
                "--name-status",
                "--cached",
                "--staged",
                "--no-color",
                "--color=never",
                "--no-ext-diff",
                "--no-textconv",
            ],
            &["--unified=", "-U"],
        ),
        "log" => validate_git_log_flags(sub_args),
        "show" => validate_git_flags(
            "git show",
            sub_args,
            &[
                "--stat",
                "--name-only",
                "--name-status",
                "--oneline",
                "--no-patch",
                "-s",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
            ],
            &[],
        ),
        "rev-parse" => validate_git_flags(
            "git rev-parse",
            sub_args,
            &[
                "--short",
                "--verify",
                "--abbrev-ref",
                "--show-toplevel",
                "--is-inside-work-tree",
                "--git-dir",
            ],
            &[],
        ),
        "branch" => validate_git_branch_flags(sub_args),
        "ls-files" => validate_git_flags(
            "git ls-files",
            sub_args,
            &["--cached", "--others", "--exclude-standard", "--modified"],
            &[],
        ),
        "cat-file" => validate_git_flags("git cat-file", sub_args, &["-t", "-s", "-p", "-e"], &[]),
        other => Err(ExecError::readonly_violation(format!(
            "git subcommand {other:?} is not allowlisted for read-only rungs"
        ))),
    }
}

fn validate_git_flags(
    cmd_name: &str,
    args: &[String],
    allowed_exact: &[&str],
    allowed_prefixes: &[&str],
) -> Result<(), ExecError> {
    let mut after_double_dash = false;
    for arg in args {
        if after_double_dash {
            continue;
        }
        if arg == "--" {
            after_double_dash = true;
            continue;
        }
        if arg.starts_with('-') {
            let ok = allowed_exact.contains(&arg.as_str())
                || allowed_prefixes.iter().any(|p| arg.starts_with(p));
            if !ok {
                return Err(ExecError::readonly_violation(format!(
                    "{cmd_name} flag {arg:?} is forbidden in read-only rungs"
                )));
            }
        }
    }
    Ok(())
}

fn validate_git_branch_flags(args: &[String]) -> Result<(), ExecError> {
    let mut idx = 0;
    let mut saw_list = false;
    let mut after_double_dash = false;

    while idx < args.len() {
        let arg = args[idx].as_str();
        if after_double_dash {
            if !saw_list {
                return Err(ExecError::readonly_violation(format!(
                    "git branch positional argument {arg:?} requires --list in read-only rungs"
                )));
            }
            idx += 1;
            continue;
        }
        if arg == "--" {
            after_double_dash = true;
            idx += 1;
            continue;
        }
        if arg == "--list" {
            saw_list = true;
            idx += 1;
            continue;
        }
        if arg == "--contains" {
            idx += 1;
            if let Some(next) = args.get(idx) {
                if !next.starts_with('-') {
                    idx += 1;
                }
            }
            continue;
        }
        if arg.starts_with("--contains=")
            || matches!(arg, "-a" | "--all" | "--show-current")
        {
            idx += 1;
            continue;
        }
        if arg.starts_with('-') {
            return Err(ExecError::readonly_violation(format!(
                "git branch flag {arg:?} is forbidden in read-only rungs"
            )));
        }
        if !saw_list {
            return Err(ExecError::readonly_violation(format!(
                "git branch positional argument {arg:?} is forbidden without --list in read-only rungs"
            )));
        }
        idx += 1;
    }

    Ok(())
}

fn validate_git_log_flags(args: &[String]) -> Result<(), ExecError> {
    let mut idx = 0;
    let mut after_double_dash = false;
    while idx < args.len() {
        let arg = args[idx].as_str();
        if after_double_dash {
            idx += 1;
            continue;
        }
        if arg == "--" {
            after_double_dash = true;
            idx += 1;
            continue;
        }
        if arg == "-n" || arg == "--max-count" {
            let next = args.get(idx + 1).ok_or_else(|| {
                ExecError::readonly_violation("git log -n requires a numeric count")
            })?;
            if !next.bytes().all(|b| b.is_ascii_digit()) {
                return Err(ExecError::readonly_violation(format!(
                    "git log -n count must be numeric: {next:?}"
                )));
            }
            idx += 2;
            continue;
        }
        if let Some(stripped) = arg.strip_prefix('-') {
            let ok = matches!(
                arg,
                "--oneline"
                    | "--stat"
                    | "--name-only"
                    | "--name-status"
                    | "--graph"
                    | "--decorate"
                    | "--no-decorate"
                    | "--no-merges"
                    | "--first-parent"
                    | "--no-ext-diff"
                    | "--no-textconv"
                    | "--no-color"
            ) || arg.starts_with("--max-count=")
                || arg.starts_with("--since=")
                || arg.starts_with("--until=")
                || arg.starts_with("--author=")
                || arg.starts_with("--grep=")
                || (!stripped.is_empty() && stripped.bytes().all(|b| b.is_ascii_digit()));
            if !ok {
                return Err(ExecError::readonly_violation(format!(
                    "git log flag {arg:?} is forbidden in read-only rungs"
                )));
            }
        }
        idx += 1;
    }
    Ok(())
}

fn validate_simple_readonly_tool(
    tool: &str,
    args: &[String],
    allowed_flags: &[&str],
) -> Result<(), ExecError> {
    let mut after_double_dash = false;
    for arg in args {
        if after_double_dash {
            continue;
        }
        if arg == "--" {
            after_double_dash = true;
            continue;
        }
        if arg.starts_with('-') && !allowed_flags.contains(&arg.as_str()) {
            return Err(ExecError::readonly_violation(format!(
                "{tool} flag {arg:?} is forbidden in read-only rungs"
            )));
        }
    }
    Ok(())
}

fn validate_head_tail_readonly(tool: &str, args: &[String]) -> Result<(), ExecError> {
    let mut idx = 0;
    while idx < args.len() {
        let arg = args[idx].as_str();
        if arg == "-n" {
            let next = args.get(idx + 1).ok_or_else(|| {
                ExecError::readonly_violation(format!("{tool} -n requires a numeric count"))
            })?;
            if !next.bytes().all(|b| b.is_ascii_digit()) {
                return Err(ExecError::readonly_violation(format!(
                    "{tool} -n count must be numeric: {next:?}"
                )));
            }
            idx += 2;
            continue;
        }
        if arg.starts_with('-') {
            return Err(ExecError::readonly_violation(format!(
                "{tool} flag {arg:?} is forbidden in read-only rungs"
            )));
        }
        idx += 1;
    }
    Ok(())
}
