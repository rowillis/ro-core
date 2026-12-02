//! Zero-dependency ergonomic CLI argument parser with `--json` anywhere and
//! `CON-02` hard refusal of `--now` on compiled non-test `ro` binaries.

use std::collections::BTreeMap;
use std::path::PathBuf;

use crate::CliError;

/// Closed set of boolean flags that never consume a following value token.
const BOOL_FLAGS: &[&str] = &[
    "json",
    "help",
    "version",
    "dirty",
    "no-human",
    "dry-run",
    "no-mirror",
];

/// Parsed command-line arguments separated into positionals, options, boolean flags,
/// and passthrough argv after `--`.
#[derive(Debug, Clone)]
pub struct ParsedArgs {
    pub json: bool,
    pub help: bool,
    pub version: bool,
    pub workspace: Option<PathBuf>,
    pub home: Option<PathBuf>,
    pub positionals: Vec<String>,
    pub options: BTreeMap<String, Vec<String>>,
    pub flags: Vec<String>,
    pub passthrough: Vec<String>,
}

impl ParsedArgs {
    pub fn parse(args: &[String]) -> Result<Self, CliError> {
        // CON-02 / SC-0003: Reject `--now` / `--now=...` unconditionally on compiled `ro` binaries
        // (before any `--` passthrough boundary).
        for arg in args {
            if arg == "--" {
                break;
            }
            if arg == "--now" || arg.starts_with("--now=") {
                return Err(CliError::TestClockUnavailable);
            }
        }

        let mut json = false;
        let mut help = false;
        let mut version = false;
        let mut workspace: Option<PathBuf> = None;
        let mut home: Option<PathBuf> = None;
        let mut positionals = Vec::new();
        let mut options: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut flags = Vec::new();
        let mut passthrough = Vec::new();

        let mut i = 0;
        while i < args.len() {
            let arg = &args[i];
            if arg == "--" {
                passthrough.extend(args[i + 1..].iter().cloned());
                break;
            }
            if arg == "-h" || arg == "--help" {
                help = true;
                i += 1;
                continue;
            }
            if arg == "-V" || arg == "--version" {
                version = true;
                i += 1;
                continue;
            }
            if arg == "-C" {
                i += 1;
                let val = args.get(i).ok_or_else(|| {
                    CliError::invalid_argument("missing value for -C / --workspace")
                })?;
                workspace = Some(PathBuf::from(val));
                i += 1;
                continue;
            }
            if let Some(rest) = arg.strip_prefix("--") {
                if let Some((key, val)) = rest.split_once('=') {
                    match key {
                        "workspace" => workspace = Some(PathBuf::from(val)),
                        "home" => home = Some(PathBuf::from(val)),
                        _ => options
                            .entry(key.to_string())
                            .or_default()
                            .push(val.to_string()),
                    }
                    i += 1;
                    continue;
                }
                if rest == "json" {
                    json = true;
                    flags.push(rest.to_string());
                    i += 1;
                    continue;
                }
                if BOOL_FLAGS.contains(&rest) {
                    flags.push(rest.to_string());
                    i += 1;
                    continue;
                }
                if rest == "workspace" {
                    i += 1;
                    let val = args.get(i).ok_or_else(|| {
                        CliError::invalid_argument("missing value for --workspace")
                    })?;
                    workspace = Some(PathBuf::from(val));
                    i += 1;
                    continue;
                }
                if rest == "home" {
                    i += 1;
                    let val = args
                        .get(i)
                        .ok_or_else(|| CliError::invalid_argument("missing value for --home"))?;
                    home = Some(PathBuf::from(val));
                    i += 1;
                    continue;
                }

                // Value-taking option
                i += 1;
                let val = args.get(i).ok_or_else(|| {
                    CliError::invalid_argument(format!("missing value for --{rest}"))
                })?;
                options
                    .entry(rest.to_string())
                    .or_default()
                    .push(val.clone());
                i += 1;
                continue;
            }

            positionals.push(arg.clone());
            i += 1;
        }

        Ok(Self {
            json,
            help,
            version,
            workspace,
            home,
            positionals,
            options,
            flags,
            passthrough,
        })
    }

    pub fn opt(&self, key: &str) -> Option<&str> {
        self.options
            .get(key)
            .and_then(|v| v.last())
            .map(String::as_str)
    }

    pub fn req_opt(&self, key: &str) -> Result<&str, CliError> {
        self.opt(key)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| CliError::invalid_argument(format!("missing required option --{key}")))
    }

    pub fn opt_all(&self, key: &str) -> Vec<String> {
        self.options.get(key).cloned().unwrap_or_default()
    }

    pub fn has_flag(&self, key: &str) -> bool {
        self.flags.iter().any(|f| f == key)
    }

    pub fn subcommand(&self, index: usize) -> Option<&str> {
        self.positionals.get(index).map(String::as_str)
    }

    pub fn resolve_workspace(&self) -> Result<PathBuf, CliError> {
        match &self.workspace {
            Some(p) => Ok(p.clone()),
            None => std::env::current_dir()
                .map_err(|e| CliError::io(format!("failed to determine current directory: {e}"))),
        }
    }

    pub fn resolve_home(&self) -> Result<PathBuf, CliError> {
        if let Some(p) = &self.home {
            return Ok(p.clone());
        }
        if let Ok(h) = std::env::var("HOME") {
            if !h.trim().is_empty() {
                return Ok(PathBuf::from(h));
            }
        }
        if let Ok(h) = std::env::var("USERPROFILE") {
            if !h.trim().is_empty() {
                return Ok(PathBuf::from(h));
            }
        }
        Err(CliError::invalid_argument(
            "could not determine home directory; pass --home <dir> or set HOME",
        ))
    }
}
