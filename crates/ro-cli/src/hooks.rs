//! Batch 2B Slice 4 (`O-de55f027`): merge-gate git hooks (`ro hooks install|run`).
// governs: B-a5ec6a00
//!
//! Installs `# ro-managed-hook`-marked `pre-merge-commit`, `pre-commit`, and `pre-push` hooks
//! into git's active hooks directory (honoring `core.hooksPath`), chains foreign `pre-push` hooks
//! (e.g. `git lfs`) to `pre-push.chained`, refuses unowned conflicts (`surface_unowned_conflict`)
//! unless `--force` backs them up to `.ro/hook-backups/<timestamp>/`, and runs read-only
//! `close-check --source hook` against carried `goal/*` branches on merges/pushes to `main`
//! (including `GITHEAD_<sha>` + `MERGE_HEAD` merge heads and squash-merge detection on `pre-push`).

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use ro_core::engine::RoEngine;
use ro_core::error::CoreError;
use ro_core::types::CloseCheckSource;
use ro_exec::env::EnvAllowlist;
use ro_exec::runner::{CommandOutput as ExecCommandOutput, CommandSpec, ZeroShellRunner};
use ro_exec::scratch::ScratchDir;
use ro_store::atomic::atomic_write_bytes;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::acp::{detect_git_hygiene, with_detached_git_worktree};
use crate::CliError;

/// Ownership marker line written into every hook installed by `ro hooks install`.
pub const RO_HOOK_MARKER: &str = "# ro-managed-hook";

/// Closed ordered set of git hooks managed by `ro hooks install`.
pub const MANAGED_HOOKS: &[&str] = &["pre-merge-commit", "pre-commit", "pre-push"];

/// Chained non-`ro` `pre-push` hook filename run before `ro`'s own `pre-push` check.
pub const CHAINED_PRE_PUSH: &str = "pre-push.chained";

const DIFF_FLAGS: &[&str] = &["--no-color", "--no-renames", "--no-ext-diff", "--full-index"];

/// Closed set of hook names supported by `ro hooks run --hook`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HookKind {
    PreMergeCommit,
    PreCommit,
    PrePush,
}

impl HookKind {
    pub fn parse(raw: &str) -> Result<Self, CliError> {
        match raw {
            "pre-merge-commit" => Ok(Self::PreMergeCommit),
            "pre-commit" => Ok(Self::PreCommit),
            "pre-push" => Ok(Self::PrePush),
            _ => Err(CliError::invalid_argument(format!(
                "unrecognized --hook {raw:?}; expected one of: pre-merge-commit, pre-commit, pre-push"
            ))),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PreMergeCommit => "pre-merge-commit",
            Self::PreCommit => "pre-commit",
            Self::PrePush => "pre-push",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookBackupRecord {
    pub hook: String,
    pub original_path: String,
    pub backup_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HooksInstallResult {
    pub hooks_dir: String,
    pub hooks: Vec<String>,
    pub chained_pre_push: Option<String>,
    pub backups: Vec<HookBackupRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookCheckEntry {
    pub branch: String,
    pub head: String,
    pub goal_id: Option<String>,
    pub outcome: String,
    pub passed: bool,
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HooksRunResult {
    pub hook: String,
    pub passed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped: Option<String>,
    pub checked: Vec<HookCheckEntry>,
}

fn run_git(workspace: &Path, args: &[&str], stdin: Option<&str>) -> Result<ExecCommandOutput, CliError> {
    let scratch = ScratchDir::new("ro-hooks-git")?;
    let env = EnvAllowlist::new(scratch.path());
    let mut spec =
        CommandSpec::new("git", args.iter().map(|s| (*s).to_string()).collect()).with_cwd(workspace);
    if let Some(data) = stdin {
        spec = spec.with_stdin(data);
    }
    Ok(ZeroShellRunner::run(&spec, &env)?)
}

fn run_git_required(
    workspace: &Path,
    args: &[&str],
    stdin: Option<&str>,
    label: &str,
) -> Result<String, CliError> {
    let out = run_git(workspace, args, stdin)?;
    if !out.success {
        return Err(CliError::coded(
            "git_command_failed",
            format!("git {label} failed: {}", out.stderr.trim()),
            None,
        ));
    }
    Ok(out.stdout)
}

/// Resolves git's active hooks directory, honoring `core.hooksPath` and worktrees.
pub fn resolve_hooks_dir(workspace: &Path) -> Result<PathBuf, CliError> {
    let raw = run_git_required(workspace, &["rev-parse", "--git-path", "hooks"], None, "rev-parse --git-path hooks")?;
    let p = PathBuf::from(raw.trim());
    if p.is_absolute() {
        Ok(p)
    } else {
        Ok(workspace.join(p))
    }
}

fn sh_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn render_hook_script(name: &str, ro_bin_hint: Option<&Path>) -> String {
    let mut lines = vec![
        "#!/bin/sh".to_string(),
        format!(
            "{RO_HOOK_MARKER}: {name}. Written by ro hooks install; it rewrites this file and refuses to replace a hook it did not write."
        ),
        "root=$(git rev-parse --show-toplevel) || exit 1".to_string(),
    ];
    if name == "pre-push" {
        lines.push("input=$(cat)".to_string());
        lines.push(format!("chained=\"$(dirname \"$0\")/{CHAINED_PRE_PUSH}\""));
        lines.push(
            "if [ -x \"$chained\" ]; then { [ -z \"$input\" ] || printf '%s\\n' \"$input\"; } | \"$chained\" \"$@\" || exit $?; fi"
                .to_string(),
        );
    }
    if let Some(bin) = ro_bin_hint {
        let quoted = sh_single_quote(&bin.to_string_lossy());
        lines.push(format!("ro_bin={quoted}"));
        lines.push("[ -x \"$ro_bin\" ] || ro_bin=$(command -v ro 2>/dev/null || true)".to_string());
    } else {
        lines.push("ro_bin=$(command -v ro 2>/dev/null || true)".to_string());
    }
    lines.push(format!(
        "[ -n \"$ro_bin\" ] || {{ echo \"ro: binary not found; {name} close-check skipped\" >&2; exit 0; }}"
    ));
    if name == "pre-push" {
        lines.push(
            "{ [ -z \"$input\" ] || printf '%s\\n' \"$input\"; } | exec \"$ro_bin\" --workspace \"$root\" hooks run --hook pre-push --remote \"$1\""
                .to_string(),
        );
    } else {
        lines.push(format!(
            "exec \"$ro_bin\" --workspace \"$root\" hooks run --hook {name}"
        ));
    }
    lines.push(String::new());
    lines.join("\n")
}

fn sanitize_backup_timestamp(iso: &str) -> String {
    let cleaned: String = iso
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if cleaned.is_empty() {
        "backup".to_string()
    } else {
        cleaned
    }
}

/// Installs `pre-merge-commit`, `pre-commit`, and `pre-push` into git's active hooks directory.
pub fn hooks_install(
    workspace: &Path,
    force: bool,
    ro_bin_hint: Option<&Path>,
    now_iso: &str,
) -> Result<HooksInstallResult, CliError> {
    let hooks_dir = resolve_hooks_dir(workspace)?;
    let chained_path = hooks_dir.join(CHAINED_PRE_PUSH);

    // Phase 1: classify all targets before writing a single byte.
    let mut conflicts: Vec<(&str, PathBuf)> = Vec::new();
    let mut should_chain_pre_push = false;

    for &name in MANAGED_HOOKS {
        let target = hooks_dir.join(name);
        if !target.exists() {
            continue;
        }
        let existing_bytes = fs::read(&target).map_err(|e| {
            CliError::io(format!("failed to read existing hook {}: {e}", target.display()))
        })?;
        let existing_text = String::from_utf8_lossy(&existing_bytes);
        if existing_text.contains(RO_HOOK_MARKER) {
            continue;
        }
        // Any hook lacking `# ro-managed-hook` (including legacy `# gdd-managed-hook`) is non-`ro`.
        if name == "pre-push" {
            if !chained_path.exists() {
                should_chain_pre_push = true;
            } else {
                let chained_bytes = fs::read(&chained_path).map_err(|e| {
                    CliError::io(format!(
                        "failed to read existing chained hook {}: {e}",
                        chained_path.display()
                    ))
                })?;
                if chained_bytes != existing_bytes {
                    conflicts.push((name, target));
                }
            }
        } else {
            conflicts.push((name, target));
        }
    }

    if !conflicts.is_empty() && !force {
        let paths: Vec<String> = conflicts
            .iter()
            .map(|(_, p)| p.display().to_string())
            .collect();
        return Err(CliError::coded(
            "surface_unowned_conflict",
            format!(
                "existing git hook(s) lack `# ro-managed-hook`: {}; re-run with `--force` to back them up under `.ro/hook-backups/<timestamp>/` before replacing",
                paths.join(", ")
            ),
            Some(json!({ "hooks": paths })),
        ));
    }

    fs::create_dir_all(&hooks_dir).map_err(|e| {
        CliError::io(format!(
            "failed to create hooks directory {}: {e}",
            hooks_dir.display()
        ))
    })?;

    // Phase 2: back up any conflicting hooks when --force is passed.
    let mut backups = Vec::new();
    if !conflicts.is_empty() && force {
        let ts = sanitize_backup_timestamp(now_iso);
        let backup_rel_dir = format!(".ro/hook-backups/{ts}");
        let backup_abs_dir = workspace.join(&backup_rel_dir);
        fs::create_dir_all(&backup_abs_dir).map_err(|e| {
            CliError::io(format!(
                "failed to create hook backup directory {}: {e}",
                backup_abs_dir.display()
            ))
        })?;
        for (name, orig_path) in &conflicts {
            let bytes = fs::read(orig_path).map_err(|e| {
                CliError::io(format!(
                    "failed to read hook {} for backup: {e}",
                    orig_path.display()
                ))
            })?;
            let backup_file = backup_abs_dir.join(name);
            atomic_write_bytes(&backup_file, &bytes)
                .map_err(|e| CliError::Core(CoreError::Store(e)))?;
            backups.push(HookBackupRecord {
                hook: (*name).to_string(),
                original_path: orig_path.display().to_string(),
                backup_path: format!("{backup_rel_dir}/{name}"),
            });
        }
    }

    // Phase 3: chain pre-push if needed, then atomically write all three managed hooks.
    let chained_pre_push = if should_chain_pre_push {
        let orig_pre_push = hooks_dir.join("pre-push");
        fs::rename(&orig_pre_push, &chained_path).map_err(|e| {
            CliError::io(format!(
                "failed to chain {} -> {}: {e}",
                orig_pre_push.display(),
                chained_path.display()
            ))
        })?;
        Some(chained_path.display().to_string())
    } else if chained_path.exists() {
        Some(chained_path.display().to_string())
    } else {
        None
    };

    let mut installed = Vec::with_capacity(MANAGED_HOOKS.len());
    for &name in MANAGED_HOOKS {
        let target = hooks_dir.join(name);
        let script = render_hook_script(name, ro_bin_hint);
        atomic_write_bytes(&target, script.as_bytes())
            .map_err(|e| CliError::Core(CoreError::Store(e)))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).map_err(|e| {
                CliError::io(format!("failed to chmod hook {}: {e}", target.display()))
            })?;
        }
        installed.push(target.display().to_string());
    }

    Ok(HooksInstallResult {
        hooks_dir: hooks_dir.display().to_string(),
        hooks: installed,
        chained_pre_push,
        backups,
    })
}

fn is_hex_sha(s: &str) -> bool {
    (40..=64).contains(&s.len()) && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_zero_sha(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b == b'0')
}

fn current_branch(workspace: &Path) -> Option<String> {
    let out = run_git(workspace, &["symbolic-ref", "--quiet", "--short", "HEAD"], None).ok()?;
    if out.success {
        let trimmed = out.stdout.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

fn head_commit_exists(workspace: &Path) -> bool {
    run_git(workspace, &["rev-parse", "--verify", "HEAD^{commit}"], None)
        .map(|o| o.success)
        .unwrap_or(false)
}

fn commit_exists(workspace: &Path, rev: &str) -> bool {
    let spec = format!("{rev}^{{commit}}");
    run_git(workspace, &["cat-file", "-e", &spec], None)
        .map(|o| o.success)
        .unwrap_or(false)
}

fn is_ancestor(workspace: &Path, ancestor: &str, descendant: &str) -> bool {
    run_git(workspace, &["merge-base", "--is-ancestor", ancestor, descendant], None)
        .map(|o| o.success)
        .unwrap_or(false)
}

fn remote_names(workspace: &Path) -> Vec<String> {
    run_git(workspace, &["remote"], None)
        .ok()
        .filter(|o| o.success)
        .map(|o| {
            o.stdout
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// Normalizes a local, remote-tracking, or bare reference into `goal/<id>` when it names a goal branch.
pub fn goal_branch_name(reference: &str, remotes: &[String]) -> Option<String> {
    let mut name = reference.trim();
    if let Some(rest) = name.strip_prefix("refs/heads/") {
        name = rest;
    } else if let Some(rest) = name.strip_prefix("refs/remotes/") {
        let (_, tail) = rest.split_once('/')?;
        name = tail;
    } else {
        for r in remotes {
            let prefix = format!("{r}/");
            if let Some(rest) = name.strip_prefix(&prefix) {
                name = rest;
                break;
            }
        }
    }
    if let Some(rest) = name.strip_prefix("goal/") {
        if !rest.is_empty() && !rest.chars().any(char::is_whitespace) {
            return Some(name.to_string());
        }
    }
    None
}

/// Lists all local (`refs/heads/goal/*`) and remote-tracking (`refs/remotes/*/goal/*`) goal branches
/// as `(branch_name, tip_sha)` pairs, local first and deduplicated on `(branch_name, tip_sha)`.
fn goal_branch_tips(workspace: &Path) -> Vec<(String, String)> {
    let out = match run_git(
        workspace,
        &[
            "for-each-ref",
            "--format=%(refname) %(objectname)",
            "refs/heads/goal/",
            "refs/remotes/",
        ],
        None,
    ) {
        Ok(o) if o.success => o.stdout,
        _ => return Vec::new(),
    };
    let mut seen = BTreeSet::new();
    let mut tips = Vec::new();
    for line in out.lines() {
        let mut parts = line.split_whitespace();
        let Some(refname) = parts.next() else {
            continue;
        };
        let Some(tip) = parts.next() else {
            continue;
        };
        let Some(name) = goal_branch_name(refname, &[]) else {
            continue;
        };
        if !is_hex_sha(tip) {
            continue;
        }
        let key = format!("{name} {tip}");
        if seen.insert(key) {
            tips.push((name, tip.to_string()));
        }
    }
    tips
}

/// Collects merge heads from `GITHEAD_<sha>` environment variables plus any commit SHAs in `MERGE_HEAD`.
pub fn collect_merge_heads(
    workspace: &Path,
    env_vars: &[(String, String)],
) -> Vec<(String, Option<String>)> {
    let mut seen = BTreeSet::new();
    let mut heads = Vec::new();

    let mut env_sorted: Vec<&(String, String)> = env_vars.iter().collect();
    env_sorted.sort_by(|a, b| a.0.cmp(&b.0));
    for (k, v) in env_sorted {
        if let Some(sha) = k.strip_prefix("GITHEAD_") {
            let lower = sha.to_ascii_lowercase();
            if is_hex_sha(&lower) && seen.insert(lower.clone()) {
                heads.push((lower, Some(v.clone())));
            }
        }
    }

    if let Ok(out) = run_git(workspace, &["rev-parse", "--git-path", "MERGE_HEAD"], None) {
        if out.success {
            let raw_path = out.stdout.trim();
            if !raw_path.is_empty() {
                let mh_path = {
                    let p = PathBuf::from(raw_path);
                    if p.is_absolute() {
                        p
                    } else {
                        workspace.join(p)
                    }
                };
                if let Ok(content) = fs::read_to_string(&mh_path) {
                    for line in content.lines() {
                        let sha = line.trim().to_ascii_lowercase();
                        if is_hex_sha(&sha) && seen.insert(sha.clone()) {
                            heads.push((sha, None));
                        }
                    }
                }
            }
        }
    }

    heads
}

fn parse_patch_id(output: &str) -> Result<String, CliError> {
    let trimmed = output.trim();
    let mut parts = trimmed.split_whitespace();
    let Some(pid) = parts.next() else {
        return Err(CliError::coded(
            "git_command_failed",
            format!("git patch-id --stable printed an unrecognized line: {output:?}"),
            None,
        ));
    };
    let Some(cid) = parts.next() else {
        return Err(CliError::coded(
            "git_command_failed",
            format!("git patch-id --stable printed an unrecognized line: {output:?}"),
            None,
        ));
    };
    if parts.next().is_some() || !is_hex_sha(pid) || !is_hex_sha(cid) {
        return Err(CliError::coded(
            "git_command_failed",
            format!("git patch-id --stable printed an unrecognized line: {output:?}"),
            None,
        ));
    }
    Ok(pid.to_string())
}

fn patch_id_of(workspace: &Path, diff: &str) -> Result<Option<String>, CliError> {
    if diff.trim().is_empty() {
        return Ok(None);
    }
    let out = run_git_required(workspace, &["patch-id", "--stable"], Some(diff), "patch-id --stable")?;
    Ok(Some(parse_patch_id(&out)?))
}

fn changed_blobs(raw: &str) -> Vec<String> {
    let mut keys = Vec::new();
    for line in raw.lines() {
        // Format: `:<oldmode> <newmode> <oldblob> <newblob> <status>\t<path>`
        let Some((meta, path)) = line.split_once('\t') else {
            continue;
        };
        if !meta.starts_with(':') {
            continue;
        }
        let cols: Vec<&str> = meta[1..].split_whitespace().collect();
        if cols.len() >= 5 {
            let new_blob = cols[3];
            if is_hex_sha(new_blob) {
                keys.push(format!("{path} {new_blob}"));
            }
        }
    }
    keys
}

fn rev_list_non_merges(workspace: &Path, range: &[String]) -> Result<Vec<String>, CliError> {
    let mut args: Vec<&str> = vec!["rev-list", "--no-merges"];
    for r in range {
        args.push(r.as_str());
    }
    let out = run_git_required(workspace, &args, None, "rev-list --no-merges")?;
    Ok(out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect())
}

fn blobs_in_range(workspace: &Path, range: &[String]) -> Result<BTreeSet<String>, CliError> {
    let commits = rev_list_non_merges(workspace, range)?;
    let mut set = BTreeSet::new();
    for sha in commits {
        let mut args = vec!["diff-tree", "-r", "--raw", "--no-abbrev", "--root", "--no-commit-id"];
        args.extend_from_slice(DIFF_FLAGS);
        args.push(&sha);
        let raw = run_git_required(workspace, &args, None, "diff-tree --raw")?;
        for key in changed_blobs(&raw) {
            set.insert(key);
        }
    }
    Ok(set)
}

fn patch_ids_in_range(workspace: &Path, range: &[String]) -> Result<BTreeSet<String>, CliError> {
    let commits = rev_list_non_merges(workspace, range)?;
    let mut set = BTreeSet::new();
    for sha in commits {
        let mut args = vec!["diff-tree", "-p", "--root"];
        args.extend_from_slice(DIFF_FLAGS);
        args.push(&sha);
        let raw = run_git_required(workspace, &args, None, "diff-tree -p")?;
        // Skip the leading commit SHA line printed by `diff-tree -p`.
        let diff_body = raw
            .split_once('\n')
            .map(|(_, rest)| rest)
            .unwrap_or("");
        if let Some(pid) = patch_id_of(workspace, diff_body)? {
            set.insert(pid);
        }
    }
    Ok(set)
}

/// Discovers carried `goal/*` branches on a `pre-push` hook targeting `main` (or default branch),
/// via commit reachability OR squash-merge detection (net diff patch-id or changed-path blob match).
pub fn pushed_goal_branches(
    workspace: &Path,
    default_branch: &str,
    remote: Option<&str>,
    stdin_data: &str,
) -> Result<Vec<(String, String)>, CliError> {
    let mut guarded = BTreeSet::new();
    guarded.insert("refs/heads/main".to_string());
    if !default_branch.trim().is_empty() {
        guarded.insert(format!("refs/heads/{}", default_branch.trim()));
    }
    if let Some(rem) = remote.filter(|r| !r.trim().is_empty()) {
        let sym = format!("refs/remotes/{rem}/HEAD");
        if let Ok(out) = run_git(workspace, &["symbolic-ref", "--quiet", &sym], None) {
            if out.success {
                let prefix = format!("refs/remotes/{rem}/");
                if let Some(branch) = out.stdout.trim().strip_prefix(&prefix) {
                    guarded.insert(format!("refs/heads/{branch}"));
                }
            }
        }
    }

    let tips = goal_branch_tips(workspace);
    let mut carried: BTreeMap<String, String> = BTreeMap::new();

    for line in stdin_data.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() != 4 || !guarded.contains(fields[2]) {
            continue;
        }
        let new_sha = fields[1];
        let old_sha = fields[3];
        if !is_hex_sha(new_sha) || is_zero_sha(new_sha) || !is_hex_sha(old_sha) {
            continue;
        }

        let known_old = !is_zero_sha(old_sha) && commit_exists(workspace, old_sha);
        let old_is_ancestor_of_new = known_old && is_ancestor(workspace, old_sha, new_sha);
        let range: Vec<String> = if known_old {
            vec![format!("{old_sha}..{new_sha}")]
        } else if let Some(rem) = remote.filter(|r| !r.trim().is_empty()) {
            vec![new_sha.to_string(), "--not".to_string(), format!("--remotes={rem}")]
        } else {
            vec![new_sha.to_string()]
        };

        let mut added_blobs: Option<BTreeSet<String>> = None;
        let mut added_patches: Option<BTreeSet<String>> = None;

        for (name, tip) in &tips {
            if carried.contains_key(name) {
                continue;
            }
            if known_old && is_ancestor(workspace, tip, old_sha) {
                continue;
            }
            if is_ancestor(workspace, tip, new_sha) {
                carried.insert(name.clone(), tip.clone());
                continue;
            }

            // Diff each branch relative to its merge-base with `new_sha` so unpushed main commits
            // already in `old_sha..new_sha` are excluded from the branch's net diff. If `new_sha`
            // is itself an ancestor of `tip` (`base == new_sha`), the branch is strictly downstream
            // of the pushed commit and cannot be carried by it. On non-fast-forward pushes, prefer
            // `merge-base(tip, old_sha)` when it is strictly newer than `merge-base(tip, new_sha)`.
            let base_out = run_git(workspace, &["merge-base", tip, new_sha], None)?;
            if !base_out.success {
                continue;
            }
            let mut base = base_out.stdout.trim().to_string();
            if base.is_empty() || base == new_sha {
                continue;
            }
            if known_old && !old_is_ancestor_of_new {
                let old_base_out = run_git(workspace, &["merge-base", tip, old_sha], None)?;
                if old_base_out.success {
                    let old_base = old_base_out.stdout.trim();
                    if !old_base.is_empty()
                        && old_base != base
                        && is_ancestor(workspace, &base, old_base)
                    {
                        base = old_base.to_string();
                    }
                }
            }

            // 1. Changed-path blob equality (handles conflict-resolved / context-shifted squashes)
            let mut raw_args = vec!["diff", "--raw", "--no-abbrev"];
            raw_args.extend_from_slice(DIFF_FLAGS);
            raw_args.push(base.as_str());
            raw_args.push(tip);
            let branch_raw = run_git_required(workspace, &raw_args, None, "diff --raw")?;
            let branch_blobs = changed_blobs(&branch_raw);
            if !branch_blobs.is_empty() {
                if added_blobs.is_none() {
                    added_blobs = Some(blobs_in_range(workspace, &range)?);
                }
                if let Some(ref pushed_blobs) = added_blobs {
                    if branch_blobs.iter().any(|k| pushed_blobs.contains(k)) {
                        carried.insert(name.clone(), tip.clone());
                        continue;
                    }
                }
            }

            // 2. Stable net-diff patch-id equality
            let mut diff_args = vec!["diff"];
            diff_args.extend_from_slice(DIFF_FLAGS);
            diff_args.push(base.as_str());
            diff_args.push(tip);
            let branch_diff = run_git_required(workspace, &diff_args, None, "diff")?;
            if let Some(branch_patch) = patch_id_of(workspace, &branch_diff)? {
                if added_patches.is_none() {
                    added_patches = Some(patch_ids_in_range(workspace, &range)?);
                }
                if let Some(ref pushed_patches) = added_patches {
                    if pushed_patches.contains(&branch_patch) {
                        carried.insert(name.clone(), tip.clone());
                    }
                }
            }
        }
    }

    Ok(carried.into_iter().collect())
}

fn read_default_branch(workspace: &Path) -> String {
    let repo_json = workspace.join(".ro").join("repo.json");
    if let Ok(bytes) = fs::read(repo_json) {
        if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
            if let Some(b) = val.get("default_branch").and_then(Value::as_str) {
                let trimmed = b.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            }
        }
    }
    "main".to_string()
}

/// Runs the requested git hook (`pre-merge-commit`, `pre-commit`, or `pre-push`) in read-only mode.
pub fn hooks_run(
    workspace: &Path,
    raw_hook: &str,
    remote: Option<&str>,
    stdin_data: &str,
    env_vars: &[(String, String)],
) -> Result<HooksRunResult, CliError> {
    let hook = HookKind::parse(raw_hook)?;
    let default_branch = read_default_branch(workspace);

    let targets: Vec<(String, String)> = match hook {
        HookKind::PreMergeCommit | HookKind::PreCommit => {
            let cur = current_branch(workspace);
            let on_default = cur
                .as_deref()
                .is_some_and(|b| b == "main" || b == default_branch.as_str());
            if !on_default {
                return Ok(HooksRunResult {
                    hook: hook.as_str().to_string(),
                    passed: true,
                    skipped: Some("no_inflight_goal".to_string()),
                    checked: Vec::new(),
                });
            }

            let merge_heads = collect_merge_heads(workspace, env_vars);
            if merge_heads.is_empty() {
                return Ok(HooksRunResult {
                    hook: hook.as_str().to_string(),
                    passed: true,
                    skipped: Some("no_inflight_goal".to_string()),
                    checked: Vec::new(),
                });
            }

            let head_exists = head_commit_exists(workspace);
            let remotes = remote_names(workspace);
            let all_tips = goal_branch_tips(workspace);
            let mut carried: BTreeMap<String, String> = BTreeMap::new();

            for (merge_sha, githead_val) in &merge_heads {
                if let Some(val) = githead_val {
                    if let Some(branch) = goal_branch_name(val, &remotes) {
                        let already_on_main = head_exists && is_ancestor(workspace, merge_sha, "HEAD");
                        if !already_on_main {
                            carried.entry(branch).or_insert_with(|| merge_sha.clone());
                        }
                    }
                }
                for (branch, tip) in &all_tips {
                    if carried.contains_key(branch) {
                        continue;
                    }
                    let already_on_main = head_exists && is_ancestor(workspace, tip, "HEAD");
                    if !already_on_main && is_ancestor(workspace, tip, merge_sha) {
                        carried.insert(branch.clone(), tip.clone());
                    }
                }
            }

            carried.into_iter().collect()
        }
        HookKind::PrePush => pushed_goal_branches(workspace, &default_branch, remote, stdin_data)?,
    };

    if targets.is_empty() {
        return Ok(HooksRunResult {
            hook: hook.as_str().to_string(),
            passed: true,
            skipped: Some("no_inflight_goal".to_string()),
            checked: Vec::new(),
        });
    }

    let mut checked = Vec::with_capacity(targets.len());
    for (branch, sha) in targets {
        let entry = with_detached_git_worktree(workspace, &sha, |target_ws, resolved_sha| {
            if !target_ws.join(".ro").join("repo.json").is_file() {
                return Ok(HookCheckEntry {
                    branch: branch.clone(),
                    head: resolved_sha.to_string(),
                    goal_id: None,
                    outcome: "no_goal".to_string(),
                    passed: true,
                    issues: Vec::new(),
                });
            }
            let discovered =
                RoEngine::discover_goal(target_ws, None, Some(&branch), resolved_sha)?;
            let Some(goal_id) = discovered else {
                return Ok(HookCheckEntry {
                    branch: branch.clone(),
                    head: resolved_sha.to_string(),
                    goal_id: None,
                    outcome: "no_goal".to_string(),
                    passed: true,
                    issues: Vec::new(),
                });
            };
            if !target_ws
                .join(".ro")
                .join("goals")
                .join(&goal_id)
                .join("goal.json")
                .is_file()
            {
                return Ok(HookCheckEntry {
                    branch: branch.clone(),
                    head: resolved_sha.to_string(),
                    goal_id: Some(goal_id),
                    outcome: "no_goal".to_string(),
                    passed: true,
                    issues: Vec::new(),
                });
            }
            let wt_git = detect_git_hygiene(target_ws);
            let report = RoEngine::close_check_readonly_with_source(
                target_ws,
                &goal_id,
                wt_git.dirty,
                Some(resolved_sha.to_string()),
                Some(resolved_sha),
                CloseCheckSource::Hook,
            )?;
            Ok(HookCheckEntry {
                branch: branch.clone(),
                head: resolved_sha.to_string(),
                goal_id: Some(report.goal_id),
                outcome: report.outcome,
                passed: report.passed,
                issues: report.issues,
            })
        })?;
        checked.push(entry);
    }

    let all_passed = checked.iter().all(|c| c.passed);
    let skipped = if all_passed && checked.iter().all(|c| c.outcome == "no_goal") {
        Some("no_inflight_goal".to_string())
    } else {
        None
    };

    Ok(HooksRunResult {
        hook: hook.as_str().to_string(),
        passed: all_passed,
        skipped,
        checked,
    })
}

pub fn hooks_run_error_payload(res: &HooksRunResult) -> Value {
    let first_fail = res.checked.iter().find(|c| !c.passed);
    let reasons = first_fail
        .map(|c| c.issues.clone())
        .unwrap_or_default();
    let msg = match first_fail {
        Some(c) => format!(
            "hook {} refused merge/push for {} ({}): {} issue(s)",
            res.hook,
            c.branch,
            c.goal_id.as_deref().unwrap_or("<unknown>"),
            c.issues.len()
        ),
        None => format!("hook {} failed", res.hook),
    };
    json!({
        "code": "close_gate_refused",
        "message": msg,
        "reasons": reasons,
    })
}
