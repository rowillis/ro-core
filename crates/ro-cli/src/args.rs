//! Zero-dependency ergonomic CLI argument parser with `--json` anywhere and
//! `CON-02` hard refusal of `--now` on compiled non-test `ro` binaries.
// governs: B-29645faa, B-945b55cd, B-65bcbba4, B-f8c74d39, B-0c6a57cf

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
    "requires-human",
    "brief-only",
    "force",
    "all",
    "history",
    "stranded",
    "clear-constraints",
    "clear-outcomes",
];

/// Closed set of multi-value options: `--options a b` consumes every following token that does
/// not start with `-` (each value kept verbatim, never comma-split). Repeating the flag appends.
const MULTI_VALUE_OPTIONS: &[&str] = &["options", "criteria"];

/// Closed set of recognized value-taking long options across all Stream 1 `ro` commands.
/// Global options (`--workspace`, `--home`) and boolean flags (`BOOL_FLAGS`) are handled separately.
// governs: B-362d9391
const KNOWN_OPTIONS: &[&str] = &[
    "action",
    "actor",
    "against",
    "answer",
    "api-key-env",
    "applies-to",
    "approver",
    "approver-id",
    "area",
    "assessment",
    "assumption",
    "break-glass-reason",
    "brief",
    "brief-file",
    "behavior",
    "branch",
    "by",
    "capability",
    "changed",
    "changed-paths",
    "check-readonly-cmd",
    "check-readonly-tool",
    "choice",
    "claim",
    "commit",
    "component",
    "config",
    "consequence",
    "constraint",
    "contract",
    "covers",
    "criteria",
    "criterion",
    "decision",
    "deliverable",
    "description",
    "dimension",
    "effort",
    "effort-note",
    "endpoint",
    "focus",
    "from",
    "from-defect",
    "goal",
    "handoff",
    "harness",
    "head",
    "human",
    "id",
    "idea",
    "into",
    "key-id",
    "keystore-dir",
    "kind",
    "max-bytes",
    "metric",
    "mode",
    "models-config",
    "name",
    "need",
    "new-criterion",
    "new-outcome",
    "node",
    "option",
    "options",
    "outcome",
    "outcome-id",
    "output",
    "owner",
    "passphrase",
    "passphrase-env",
    "path",
    "pattern",
    "payload",
    "plan",
    "policy",
    "preserves",
    "proof",
    "proof-json",
    "proposal",
    "provenance",
    "question",
    "rationale",
    "reason",
    "recommend",
    "recommendation",
    "reconciliation-ref",
    "repo-id",
    "report",
    "repro",
    "resolution",
    "resolves",
    "resolves-conflict",
    "retires",
    "retry-limit",
    "reviewed",
    "role",
    "scope-note",
    "severity",
    "slice",
    "slug",
    "source",
    "statement",
    "status",
    "subject",
    "summary",
    "supports",
    "tag",
    "timeout",
    "title",
    "to",
    "to-behavior",
    "tracker",
    "trigger",
    "ttl",
    "verdict",
    "why",
];

/// Scans raw CLI arguments (before `--`) to determine whether JSON output was requested,
/// used to format parse errors before `ParsedArgs::parse` succeeds.
pub fn detect_wants_json(args: &[String]) -> bool {
    let mut wants = false;
    for arg in args {
        if arg == "--" {
            break;
        }
        if arg == "--json" || arg == "--json=true" {
            wants = true;
        } else if arg == "--json=false" {
            wants = false;
        }
    }
    wants
}

/// Options that may legitimately be given more than once; every value is kept in order. Any other
/// value-taking option given twice is refused rather than silently keeping the last value.
// governs: B-362d9391
const REPEATABLE_OPTIONS: &[&str] = &[
    "answer",
    "applies-to",
    "assumption",
    "changed",
    "changed-paths",
    "component",
    "constraint",
    "contract",
    "covers",
    "criteria",
    "criterion",
    "dimension",
    "metric",
    "new-criterion",
    "option",
    "options",
    "outcome",
    "outcome-id",
    "path",
    "preserves",
    "question",
    "resolves",
    "retires",
    "supports",
    "tag",
    "to",
];

fn reject_repeated_single_value(
    options: &BTreeMap<String, Vec<String>>,
    key: &str,
) -> Result<(), CliError> {
    if options.contains_key(key) && !REPEATABLE_OPTIONS.contains(&key) {
        return Err(CliError::invalid_argument(format!(
            "option --{key} was given more than once; it takes a single value"
        )));
    }
    Ok(())
}

/// Records a boolean flag; a repeat with the same value is harmless, a repeat that disagrees is
/// refused.
fn insert_flag(
    flags: &mut BTreeMap<String, bool>,
    key: &str,
    value: bool,
) -> Result<(), CliError> {
    if let Some(prev) = flags.insert(key.to_string(), value) {
        if prev != value {
            return Err(CliError::invalid_argument(format!(
                "conflicting values given for --{key}"
            )));
        }
    }
    Ok(())
}

fn parse_bool_flag_value(key: &str, val: &str) -> Result<bool, CliError> {
    match val {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(CliError::invalid_argument(format!(
            "invalid boolean value for --{key}: {val:?}; expected true or false"
        ))),
    }
}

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
    pub flags: BTreeMap<String, bool>,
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
            if arg == "--certification-config" || arg.starts_with("--certification-config=") {
                return Err(CliError::Mcp(
                    ro_mcp::McpError::UnpinnedConfigPathForbidden {
                        arg: arg.clone(),
                    },
                ));
            }
        }

        let mut json = false;
        let mut help = false;
        let mut version = false;
        let mut workspace: Option<PathBuf> = None;
        let mut home: Option<PathBuf> = None;
        let mut positionals = Vec::new();
        let mut options: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut flags: BTreeMap<String, bool> = BTreeMap::new();
        let mut passthrough = Vec::new();

        let mut i = 0;
        while i < args.len() {
            let arg = &args[i];
            if arg == "--" {
                passthrough.extend(args[i + 1..].iter().cloned());
                break;
            }
            if arg == "-h" {
                help = true;
                flags.insert("help".to_string(), true);
                i += 1;
                continue;
            }
            if arg == "-V" {
                version = true;
                flags.insert("version".to_string(), true);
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
                    if key.is_empty() {
                        return Err(CliError::invalid_argument(format!(
                            "unrecognized flag {arg:?}"
                        )));
                    }
                    if key == "workspace" {
                        workspace = Some(PathBuf::from(val));
                    } else if key == "home" {
                        home = Some(PathBuf::from(val));
                    } else if BOOL_FLAGS.contains(&key) {
                        let parsed = parse_bool_flag_value(key, val)?;
                        insert_flag(&mut flags, key, parsed)?;
                        match key {
                            "json" => json = parsed,
                            "help" => help = parsed,
                            "version" => version = parsed,
                            _ => {}
                        }
                    } else if KNOWN_OPTIONS.contains(&key) {
                        reject_repeated_single_value(&options, key)?;
                        options
                            .entry(key.to_string())
                            .or_default()
                            .push(val.to_string());
                    } else {
                        return Err(CliError::invalid_argument(format!(
                            "unrecognized option --{key}"
                        )));
                    }
                    i += 1;
                    continue;
                }
                if BOOL_FLAGS.contains(&rest) {
                    insert_flag(&mut flags, rest, true)?;
                    match rest {
                        "json" => json = true,
                        "help" => help = true,
                        "version" => version = true,
                        _ => {}
                    }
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
                if KNOWN_OPTIONS.contains(&rest) {
                    i += 1;
                    let val = args.get(i).ok_or_else(|| {
                        CliError::invalid_argument(format!("missing value for --{rest}"))
                    })?;
                    reject_repeated_single_value(&options, rest)?;
                    let entry = options.entry(rest.to_string()).or_default();
                    entry.push(val.clone());
                    i += 1;
                    if MULTI_VALUE_OPTIONS.contains(&rest) {
                        while let Some(next) = args.get(i) {
                            if next.starts_with('-') {
                                break;
                            }
                            entry.push(next.clone());
                            i += 1;
                        }
                    }
                    continue;
                }
                return Err(CliError::invalid_argument(format!(
                    "unrecognized option --{rest}"
                )));
            }
            if arg.starts_with('-') {
                return Err(CliError::invalid_argument(format!(
                    "unrecognized flag {arg:?}"
                )));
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

    /// Validates that no extra positional arguments, command-invalid options, command-invalid
    /// boolean flags, or unexpected `--` passthrough tokens were supplied for `command_name`.
    pub fn validate(
        &self,
        command_name: &str,
        max_positionals: usize,
        allowed_options: &[&str],
        allowed_flags: &[&str],
        allow_passthrough: bool,
    ) -> Result<(), CliError> {
        if self.positionals.len() > max_positionals {
            return Err(CliError::invalid_argument(format!(
                "unexpected positional argument {:?} for `{command_name}`",
                self.positionals[max_positionals]
            )));
        }
        for key in self.options.keys() {
            if !allowed_options.contains(&key.as_str()) {
                return Err(CliError::invalid_argument(format!(
                    "unrecognized option --{key} for `{command_name}`"
                )));
            }
        }
        for flag in self.flags.keys() {
            if flag != "json" && flag != "help" && !allowed_flags.contains(&flag.as_str()) {
                return Err(CliError::invalid_argument(format!(
                    "unrecognized flag --{flag} for `{command_name}`"
                )));
            }
        }
        if !allow_passthrough && !self.passthrough.is_empty() {
            return Err(CliError::invalid_argument(format!(
                "unexpected passthrough arguments after `--` for `{command_name}`"
            )));
        }
        Ok(())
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
        self.flags.get(key).copied().unwrap_or(false)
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

#[cfg(test)]
#[path = "tests/batch_2b_slice_1.rs"]
mod batch_2b_slice_1_cli_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|v| (*v).to_string()).collect()
    }

    #[test]
    fn bool_flags_support_equals_true_and_false_and_refuse_unrecognized_values() {
        let p = ParsedArgs::parse(&s(&[
            "test",
            "run",
            "--dirty=true",
            "--json=true",
            "--dry-run=false",
            "--no-human=true",
            "--no-mirror=false",
        ]))
        .expect("parse valid bool=value flags");
        assert!(p.json);
        assert!(p.has_flag("dirty"));
        assert!(!p.has_flag("dry-run"));
        assert!(p.has_flag("no-human"));
        assert!(!p.has_flag("no-mirror"));
        assert!(p.options.is_empty());

        let err = ParsedArgs::parse(&s(&["test", "run", "--dirty=maybe"])).unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");

        let err = ParsedArgs::parse(&s(&["status", "--json=1"])).unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");
    }

    #[test]
    fn parse_refuses_unknown_long_and_short_flags_and_empty_key() {
        for bad in [
            &["status", "--bogus-flag", "value"][..],
            &["status", "--bogus-flag=value"][..],
            &["status", "--=value"][..],
            &["status", "-x"][..],
            &["status", "-"][..],
        ] {
            let err = ParsedArgs::parse(&s(bad)).unwrap_err();
            assert_eq!(err.code_str(), "invalid_argument", "input={bad:?}");
        }
    }

    #[test]
    fn detect_wants_json_handles_equals_and_passthrough_boundary() {
        assert!(detect_wants_json(&s(&["status", "--json"])));
        assert!(detect_wants_json(&s(&["status", "--json=true"])));
        assert!(!detect_wants_json(&s(&["status", "--json=false"])));
        assert!(!detect_wants_json(&s(&["status", "--json=true", "--json=false"])));
        assert!(!detect_wants_json(&s(&["run", "--", "--json"])));
    }

    #[test]
    fn slice1_multi_value_options_keep_commas_and_stop_at_flags() {
        let p = ParsedArgs::parse(&s(&[
            "decide", "request", "--options", "a, b", "c", "--goal", "G", "--options", "d",
        ]))
        .unwrap();
        assert_eq!(p.opt_all("options"), s(&["a, b", "c", "d"]));
        assert_eq!(p.opt("goal"), Some("G"));
        let p = ParsedArgs::parse(&s(&["decide", "request", "--option", "x, y", "--option", "z"]))
            .unwrap();
        assert_eq!(p.opt_all("option"), s(&["x, y", "z"]));
        assert!(p.positionals.len() == 2);
        let p = ParsedArgs::parse(&s(&["goal", "amend", "--criteria", "one", "two"])).unwrap();
        assert_eq!(p.opt_all("criteria"), s(&["one", "two"]));
        let err = ParsedArgs::parse(&s(&["decide", "request", "--options"])).unwrap_err();
        assert_eq!(err.code_str(), "invalid_argument");
    }

    #[test]
    fn slice1_bool_flags_and_options_are_registered() {
        let p = ParsedArgs::parse(&s(&[
            "audit", "--all", "--history", "--requires-human", "--brief-only", "--force",
            "--no-human=false",
        ]))
        .unwrap();
        for f in ["all", "history", "requires-human", "brief-only", "force"] {
            assert!(p.has_flag(f), "{f}");
        }
        assert_eq!(p.flags.get("no-human"), Some(&false));
        for opt in [
            "assessment", "branch", "choice", "new-criterion", "new-outcome", "proposal",
            "recommend", "trigger",
        ] {
            let flag = format!("--{opt}");
            let parsed = ParsedArgs::parse(&s(&["x", &flag, "v"])).unwrap();
            assert_eq!(parsed.opt(opt), Some("v"));
        }
    }

    // FIND-0009: repeated single-value options and conflicting repeated boolean flags are refused
    // instead of silently keeping the last value.
    #[test]
    fn repeated_single_value_options_and_conflicting_bool_flags_are_refused() {
        for bad in [
            &["decide", "request", "--trigger", "a", "--trigger", "b"][..],
            &["decide", "request", "--trigger=a", "--trigger", "b"][..],
            &["decide", "request", "--human", "true", "--human", "false"][..],
            &["decide", "request", "--human=true", "--human=false"][..],
            &["decide", "request", "--no-human", "--no-human=false"][..],
            &["decide", "request", "--no-human=false", "--no-human"][..],
            &["status", "--goal", "A", "--goal=B"][..],
        ] {
            let err = ParsedArgs::parse(&s(bad)).unwrap_err();
            assert_eq!(err.code_str(), "invalid_argument", "input={bad:?}");
        }
        // Closed set of repeatable options still append; agreeing repeated bool flags are fine.
        let p = ParsedArgs::parse(&s(&[
            "x", "--criterion", "a", "--criterion", "b", "--no-human", "--no-human=true",
        ]))
        .unwrap();
        assert_eq!(p.opt_all("criterion"), s(&["a", "b"]));
        assert_eq!(p.flags.get("no-human"), Some(&true));
    }

    #[test]
    fn parse_accepts_all_slice3_options() {
        for flag in [
            "by",
            "decision",
            "report",
            "retry-limit",
            "to",
            "to-behavior",
            "why",
        ] {
            let arg_flag = format!("--{flag}");
            let parsed = ParsedArgs::parse(&s(&["finding", "waive", &arg_flag, "val"]))
                .unwrap_or_else(|e| panic!("expected option --{flag} to be registered: {e:?}"));
            assert_eq!(parsed.opt(flag), Some("val"));
        }
    }
}
