//! `CON-03` cross-platform read-only workspace snapshot and tamper guard.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::env::EnvAllowlist;
use crate::error::ExecError;
use crate::runner::{CommandSpec, ZeroShellRunner};
use crate::scratch::ScratchDir;

/// Snapshot of workspace state used to ensure read-only advisor/certifier rungs do not mutate
/// tracked files, untracked files, symlinks, git index flags, git refs, `.git/info`, git config, or git hooks.
// governs: B-6e2d990a
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceSnapshot {
    Git {
        head_commit: Option<String>,
        head_raw_digest: Option<String>,
        refs: String,
        status_z_sha256: String,
        index_flags_sha256: String,
        unstaged_diff_sha256: String,
        staged_diff_sha256: String,
        status_entries: BTreeMap<String, String>,
        git_config_digest: Option<String>,
        git_info: BTreeMap<String, String>,
        git_hooks: BTreeMap<String, String>,
    },
    Tree {
        entries: BTreeMap<String, String>,
    },
}

impl WorkspaceSnapshot {
    /// Captures the current state of `workspace_root`.
    pub fn capture(workspace_root: &Path) -> Result<Self, ExecError> {
        if !workspace_root.is_dir() {
            return Err(ExecError::invalid_command(format!(
                "workspace root does not exist or is not a directory: {}",
                workspace_root.display()
            )));
        }
        if workspace_root.join(".git").exists() {
            Self::capture_git(workspace_root)
        } else {
            Self::capture_tree(workspace_root)
        }
    }

    fn capture_git(workspace_root: &Path) -> Result<Self, ExecError> {
        let scratch = ScratchDir::new("ro-ws-guard")?;
        let env = EnvAllowlist::new(scratch.path());

        let head_out = run_git(
            workspace_root,
            &env,
            &["--no-optional-locks", "rev-parse", "--verify", "HEAD"],
        )?;
        let head_commit = if head_out.success {
            let trimmed = head_out.stdout.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        } else {
            // Unborn repository (no commits yet) exits 128 on HEAD, otherwise surface error.
            let stderr_lower = head_out.stderr.to_ascii_lowercase();
            if stderr_lower.contains("needed a single revision")
                || stderr_lower.contains("not a valid object name")
            {
                None
            } else {
                return Err(ExecError::readonly_violation(format!(
                    "failed to inspect git HEAD before/after read-only rung: {}",
                    head_out.stderr.trim()
                )));
            }
        };

        let refs_out = run_git_required(
            workspace_root,
            &env,
            &[
                "--no-optional-locks",
                "for-each-ref",
                "--format=%(refname)=%(objectname)",
            ],
            "for-each-ref",
        )?;
        let mut ref_lines: Vec<String> = refs_out
            .stdout
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect();
        ref_lines.sort();

        let status_out = run_git_required(
            workspace_root,
            &env,
            &[
                "--no-optional-locks",
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
            ],
            "status",
        )?;
        let status_z_sha256 = sha256_bytes(status_out.stdout.as_bytes());
        let index_out = run_git_required(
            workspace_root,
            &env,
            &["--no-optional-locks", "ls-files", "-v", "--stage", "-z"],
            "ls-files",
        )?;
        let index_flags_sha256 = sha256_bytes(index_out.stdout.as_bytes());
        let mut status_entries = BTreeMap::new();
        walk_dir_digests(workspace_root, workspace_root, true, &mut status_entries)?;

        let unstaged_out = run_git_required(
            workspace_root,
            &env,
            &["--no-optional-locks", "diff", "--binary"],
            "diff",
        )?;
        let staged_out = run_git_required(
            workspace_root,
            &env,
            &["--no-optional-locks", "diff", "--cached", "--binary"],
            "diff --cached",
        )?;

        let git_config_path = resolve_git_path(workspace_root, &env, "config")?;
        let git_config_digest = if git_config_path.exists() {
            Some(digest_entry_non_following(&git_config_path)?)
        } else {
            None
        };

        let git_head_path = resolve_git_path(workspace_root, &env, "HEAD")?;
        let head_raw_digest = if git_head_path.exists() {
            Some(digest_entry_non_following(&git_head_path)?)
        } else {
            None
        };

        let git_info_dir = resolve_git_path(workspace_root, &env, "info")?;
        let mut git_info = BTreeMap::new();
        if git_info_dir.is_dir() {
            walk_dir_digests(&git_info_dir, &git_info_dir, false, &mut git_info)?;
        }

        let git_hooks_dir = resolve_git_path(workspace_root, &env, "hooks")?;
        let mut git_hooks = BTreeMap::new();
        if git_hooks_dir.is_dir() {
            walk_dir_digests(&git_hooks_dir, &git_hooks_dir, false, &mut git_hooks)?;
        }

        Ok(Self::Git {
            head_commit,
            head_raw_digest,
            refs: ref_lines.join("\n"),
            status_z_sha256,
            index_flags_sha256,
            unstaged_diff_sha256: sha256_bytes(unstaged_out.stdout.as_bytes()),
            staged_diff_sha256: sha256_bytes(staged_out.stdout.as_bytes()),
            status_entries,
            git_config_digest,
            git_info,
            git_hooks,
        })
    }

    fn capture_tree(workspace_root: &Path) -> Result<Self, ExecError> {
        let mut entries = BTreeMap::new();
        walk_dir_digests(workspace_root, workspace_root, false, &mut entries)?;
        Ok(Self::Tree { entries })
    }

    /// Returns a deterministic list of human-readable differences between `self` (pre) and `after`.
    pub fn diff(&self, after: &Self) -> Vec<String> {
        let mut diffs = Vec::new();
        match (self, after) {
            (
                Self::Git {
                    head_commit: h1,
                    head_raw_digest: hr1,
                    refs: r1,
                    status_z_sha256: sz1,
                    index_flags_sha256: idx1,
                    unstaged_diff_sha256: u1,
                    staged_diff_sha256: s1,
                    status_entries: se1,
                    git_config_digest: c1,
                    git_info: inf1,
                    git_hooks: hk1,
                },
                Self::Git {
                    head_commit: h2,
                    head_raw_digest: hr2,
                    refs: r2,
                    status_z_sha256: sz2,
                    index_flags_sha256: idx2,
                    unstaged_diff_sha256: u2,
                    staged_diff_sha256: s2,
                    status_entries: se2,
                    git_config_digest: c2,
                    git_info: inf2,
                    git_hooks: hk2,
                },
            ) => {
                if h1 != h2 || hr1 != hr2 {
                    diffs.push(format!("HEAD changed ({h1:?} -> {h2:?})"));
                }
                if r1 != r2 {
                    diffs.push("git refs changed".to_string());
                }
                if sz1 != sz2 {
                    diffs.push("git working tree status changed".to_string());
                }
                if idx1 != idx2 {
                    diffs.push("git index entries/flags changed".to_string());
                }
                if u1 != u2 {
                    diffs.push("unstaged git diff changed".to_string());
                }
                if s1 != s2 {
                    diffs.push("staged git diff changed".to_string());
                }
                diff_entry_maps("workspace", se1, se2, &mut diffs);
                if c1 != c2 {
                    diffs.push("git config changed".to_string());
                }
                diff_entry_maps(".git/info", inf1, inf2, &mut diffs);
                diff_entry_maps(".git/hooks", hk1, hk2, &mut diffs);
            }
            (Self::Tree { entries: e1 }, Self::Tree { entries: e2 }) => {
                diff_entry_maps("workspace", e1, e2, &mut diffs);
            }
            _ => {
                diffs.push("workspace snapshot kind changed (.git created or removed)".to_string());
            }
        }
        diffs.sort();
        diffs
    }

    /// Fails closed with `ExecError::ReadonlyHarnessViolation` if any mutation occurred.
    pub fn verify_unchanged(&self, after: &Self) -> Result<(), ExecError> {
        let diffs = self.diff(after);
        if diffs.is_empty() {
            Ok(())
        } else {
            Err(ExecError::readonly_violation(format!(
                "read-only rung mutated workspace: {}",
                diffs.join("; ")
            )))
        }
    }
}

fn diff_entry_maps(
    scope: &str,
    before: &BTreeMap<String, String>,
    after: &BTreeMap<String, String>,
    out: &mut Vec<String>,
) {
    for (k, v1) in before {
        match after.get(k) {
            Some(v2) if v2 != v1 => out.push(format!("{scope} modified: {k}")),
            None => out.push(format!("{scope} removed: {k}")),
            _ => {}
        }
    }
    for k in after.keys() {
        if !before.contains_key(k) {
            out.push(format!("{scope} added: {k}"));
        }
    }
}

fn run_git(
    workspace_root: &Path,
    env: &EnvAllowlist,
    args: &[&str],
) -> Result<crate::runner::CommandOutput, ExecError> {
    let argv: Vec<String> = args.iter().map(|s| (*s).to_string()).collect();
    let spec = CommandSpec::new("git", argv).with_cwd(workspace_root);
    ZeroShellRunner::run(&spec, env)
}

fn run_git_required(
    workspace_root: &Path,
    env: &EnvAllowlist,
    args: &[&str],
    label: &str,
) -> Result<crate::runner::CommandOutput, ExecError> {
    let out = run_git(workspace_root, env, args)?;
    if !out.success {
        return Err(ExecError::readonly_violation(format!(
            "git {label} failed during read-only workspace check: {}",
            out.stderr.trim()
        )));
    }
    Ok(out)
}

fn resolve_git_path(
    workspace_root: &Path,
    env: &EnvAllowlist,
    subpath: &str,
) -> Result<PathBuf, ExecError> {
    let out = run_git_required(
        workspace_root,
        env,
        &["--no-optional-locks", "rev-parse", "--git-path", subpath],
        "rev-parse --git-path",
    )?;
    let raw = out.stdout.trim();
    let p = PathBuf::from(raw);
    if p.is_absolute() {
        Ok(p)
    } else {
        Ok(workspace_root.join(p))
    }
}

fn walk_dir_digests(
    root: &Path,
    dir: &Path,
    skip_root_dot_git: bool,
    out: &mut BTreeMap<String, String>,
) -> Result<(), ExecError> {
    let mut children: Vec<PathBuf> = fs::read_dir(dir)?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|e| e.path())
        .collect();
    children.sort();
    for path in children {
        let rel = path
            .strip_prefix(root)
            .map_err(|_| ExecError::invalid_command("path prefix strip failed"))?;
        let rel_str = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        if skip_root_dot_git && rel_str == ".git" {
            continue;
        }
        let meta = fs::symlink_metadata(&path)?;
        if meta.file_type().is_symlink() {
            let target = fs::read_link(&path)?;
            out.insert(rel_str, format!("symlink:{}", target.to_string_lossy()));
        } else if meta.is_dir() {
            out.insert(rel_str, "dir".to_string());
            walk_dir_digests(root, &path, false, out)?;
        } else {
            let (len, digest) = sha256_file(&path)?;
            out.insert(rel_str, format!("file:{len}:{digest}"));
        }
    }
    Ok(())
}

fn digest_entry_non_following(path: &Path) -> Result<String, ExecError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                let target = fs::read_link(path)?;
                Ok(format!("symlink:{}", target.to_string_lossy()))
            } else if meta.is_dir() {
                Ok("dir".to_string())
            } else {
                let (len, digest) = sha256_file(path)?;
                Ok(format!("file:{len}:{digest}"))
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("missing".to_string()),
        Err(e) => Err(ExecError::Io(e)),
    }
}

fn sha256_file(path: &Path) -> Result<(u64, String), ExecError> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total = total.saturating_add(n as u64);
        hasher.update(&buf[..n]);
    }
    Ok((total, hex::encode(hasher.finalize())))
}

fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

// verifies: B-6e2d990a
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_git_tree_snapshot_detects_create_modify_delete_and_symlink() {
        let dir = tempfile::tempdir().expect("tempdir");
        let file_a = dir.path().join("a.txt");
        fs::write(&file_a, b"hello\n").expect("write a.txt");

        let pre = WorkspaceSnapshot::capture(dir.path()).expect("pre snapshot");
        let unchanged = WorkspaceSnapshot::capture(dir.path()).expect("unchanged snapshot");
        pre.verify_unchanged(&unchanged)
            .expect("identical tree should pass");

        // 1. Modify
        fs::write(&file_a, b"mutated\n").expect("mutate a.txt");
        let after_mod = WorkspaceSnapshot::capture(dir.path()).expect("after mod");
        let err = pre.verify_unchanged(&after_mod).unwrap_err();
        assert_eq!(err.code().as_str(), "readonly_harness_violation");

        // Restore and verify file add
        fs::write(&file_a, b"hello\n").expect("restore a.txt");
        let added = dir.path().join("extra.txt");
        fs::write(&added, b"new").expect("write extra");
        let after_add = WorkspaceSnapshot::capture(dir.path()).expect("after add");
        assert!(pre
            .diff(&after_add)
            .iter()
            .any(|d| d.contains("added: extra.txt")));
        fs::remove_file(&added).expect("cleanup extra");

        // Delete original file
        fs::remove_file(&file_a).expect("remove a.txt");
        let after_del = WorkspaceSnapshot::capture(dir.path()).expect("after del");
        assert!(pre
            .diff(&after_del)
            .iter()
            .any(|d| d.contains("removed: a.txt")));
    }

    #[cfg(unix)]
    #[test]
    fn non_git_tree_snapshot_detects_symlink_creation() {
        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join("target.txt"), b"x").expect("write target");
        let pre = WorkspaceSnapshot::capture(dir.path()).expect("pre");

        std::os::unix::fs::symlink("target.txt", dir.path().join("link.txt")).expect("symlink");
        let after = WorkspaceSnapshot::capture(dir.path()).expect("after");
        let err = pre.verify_unchanged(&after).unwrap_err();
        assert_eq!(err.code().as_str(), "readonly_harness_violation");
    }

    #[test]
    fn git_snapshot_detects_tracked_untracked_ref_and_config_mutations() {
        let dir = tempfile::tempdir().expect("tempdir");
        let scratch = ScratchDir::new("ro-guard-test").expect("scratch");
        let env = EnvAllowlist::new(scratch.path());

        let init = ZeroShellRunner::run(
            &CommandSpec::new("git", vec!["init".into()]).with_cwd(dir.path()),
            &env,
        )
        .expect("git init");
        assert!(init.success);
        for args in [
            vec!["config", "user.name", "Test User"],
            vec!["config", "user.email", "test@example.com"],
        ] {
            let r = ZeroShellRunner::run(
                &CommandSpec::new("git", args.into_iter().map(str::to_string).collect())
                    .with_cwd(dir.path()),
                &env,
            )
            .expect("git config");
            assert!(r.success);
        }
        fs::write(dir.path().join("tracked.txt"), b"v1\n").expect("write tracked");
        assert!(ZeroShellRunner::run(
            &CommandSpec::new("git", vec!["add".into(), "tracked.txt".into()]).with_cwd(dir.path()),
            &env,
        )
        .expect("git add")
        .success);
        assert!(ZeroShellRunner::run(
            &CommandSpec::new("git", vec!["commit".into(), "-m".into(), "init".into()])
                .with_cwd(dir.path()),
            &env,
        )
        .expect("git commit")
        .success);

        let pre = WorkspaceSnapshot::capture(dir.path()).expect("pre git snapshot");
        let same = WorkspaceSnapshot::capture(dir.path()).expect("same git snapshot");
        pre.verify_unchanged(&same).expect("unchanged git passes");

        // Mutate tracked file
        fs::write(dir.path().join("tracked.txt"), b"v2\n").expect("mutate tracked");
        let after_tracked = WorkspaceSnapshot::capture(dir.path()).expect("after tracked");
        assert_eq!(
            pre.verify_unchanged(&after_tracked).unwrap_err().code().as_str(),
            "readonly_harness_violation"
        );
        fs::write(dir.path().join("tracked.txt"), b"v1\n").expect("restore tracked");

        // Add untracked file
        fs::write(dir.path().join("untracked.txt"), b"sneaky").expect("add untracked");
        let after_untracked = WorkspaceSnapshot::capture(dir.path()).expect("after untracked");
        assert_eq!(
            pre.verify_unchanged(&after_untracked).unwrap_err().code().as_str(),
            "readonly_harness_violation"
        );
        fs::remove_file(dir.path().join("untracked.txt")).expect("remove untracked");

        // Mutate existing untracked file in-place when pre already had one
        fs::write(dir.path().join("dirty.txt"), b"before").expect("write dirty");
        let pre_dirty = WorkspaceSnapshot::capture(dir.path()).expect("pre dirty");
        fs::write(dir.path().join("dirty.txt"), b"after").expect("mutate dirty");
        let after_dirty = WorkspaceSnapshot::capture(dir.path()).expect("after dirty");
        assert_eq!(
            pre_dirty.verify_unchanged(&after_dirty).unwrap_err().code().as_str(),
            "readonly_harness_violation"
        );
        fs::remove_file(dir.path().join("dirty.txt")).expect("cleanup dirty");

        // Create ref
        assert!(ZeroShellRunner::run(
            &CommandSpec::new("git", vec!["branch".into(), "rogue-branch".into()])
                .with_cwd(dir.path()),
            &env,
        )
        .expect("git branch")
        .success);
        let after_ref = WorkspaceSnapshot::capture(dir.path()).expect("after ref");
        assert_eq!(
            pre.verify_unchanged(&after_ref).unwrap_err().code().as_str(),
            "readonly_harness_violation"
        );

        // Gitignored file & ignored directory mutations must ALSO fail closed (FIND-0001)
        fs::write(dir.path().join(".gitignore"), b".env\ntarget/\n").expect("write gitignore");
        fs::write(dir.path().join(".env"), b"SECRET=1\n").expect("write .env");
        fs::create_dir_all(dir.path().join("target")).expect("mkdir target");
        fs::write(dir.path().join("target/cache.bin"), b"initial").expect("write target file");
        let pre_ignored = WorkspaceSnapshot::capture(dir.path()).expect("pre ignored");

        fs::write(dir.path().join(".env"), b"SECRET=2\n").expect("mutate .env");
        let after_env = WorkspaceSnapshot::capture(dir.path()).expect("after .env");
        assert_eq!(
            pre_ignored
                .verify_unchanged(&after_env)
                .unwrap_err()
                .code()
                .as_str(),
            "readonly_harness_violation"
        );
        fs::write(dir.path().join(".env"), b"SECRET=1\n").expect("restore .env");

        fs::write(dir.path().join("target/cache.bin"), b"tamperd").expect("mutate target file");
        let after_target = WorkspaceSnapshot::capture(dir.path()).expect("after target");
        assert_eq!(
            pre_ignored
                .verify_unchanged(&after_target)
                .unwrap_err()
                .code()
                .as_str(),
            "readonly_harness_violation"
        );
        fs::write(dir.path().join("target/cache.bin"), b"initial").expect("restore target file");

        // Index entry flags (--skip-worktree / --assume-unchanged) must fail closed (FIND-0008)
        let pre_meta = WorkspaceSnapshot::capture(dir.path()).expect("pre meta");
        assert!(ZeroShellRunner::run(
            &CommandSpec::new(
                "git",
                vec![
                    "update-index".into(),
                    "--skip-worktree".into(),
                    "tracked.txt".into(),
                ],
            )
            .with_cwd(dir.path()),
            &env,
        )
        .expect("skip-worktree")
        .success);
        let after_skip = WorkspaceSnapshot::capture(dir.path()).expect("after skip-worktree");
        assert_eq!(
            pre_meta
                .verify_unchanged(&after_skip)
                .unwrap_err()
                .code()
                .as_str(),
            "readonly_harness_violation"
        );
        assert!(ZeroShellRunner::run(
            &CommandSpec::new(
                "git",
                vec![
                    "update-index".into(),
                    "--no-skip-worktree".into(),
                    "tracked.txt".into(),
                ],
            )
            .with_cwd(dir.path()),
            &env,
        )
        .expect("no-skip-worktree")
        .success);

        assert!(ZeroShellRunner::run(
            &CommandSpec::new(
                "git",
                vec![
                    "update-index".into(),
                    "--assume-unchanged".into(),
                    "tracked.txt".into(),
                ],
            )
            .with_cwd(dir.path()),
            &env,
        )
        .expect("assume-unchanged")
        .success);
        let after_assume =
            WorkspaceSnapshot::capture(dir.path()).expect("after assume-unchanged");
        assert_eq!(
            pre_meta
                .verify_unchanged(&after_assume)
                .unwrap_err()
                .code()
                .as_str(),
            "readonly_harness_violation"
        );
        assert!(ZeroShellRunner::run(
            &CommandSpec::new(
                "git",
                vec![
                    "update-index".into(),
                    "--no-assume-unchanged".into(),
                    "tracked.txt".into(),
                ],
            )
            .with_cwd(dir.path()),
            &env,
        )
        .expect("no-assume-unchanged")
        .success);

        // .git/info/exclude mutation must fail closed (FIND-0008)
        let exclude_path = dir.path().join(".git/info/exclude");
        let orig_exclude = fs::read_to_string(&exclude_path).unwrap_or_default();
        fs::write(&exclude_path, format!("{orig_exclude}*.secret\n"))
            .expect("append .git/info/exclude");
        let after_exclude = WorkspaceSnapshot::capture(dir.path()).expect("after exclude");
        assert_eq!(
            pre_meta
                .verify_unchanged(&after_exclude)
                .unwrap_err()
                .code()
                .as_str(),
            "readonly_harness_violation"
        );
        fs::write(&exclude_path, orig_exclude).expect("restore .git/info/exclude");

        // .git/config mutation must fail closed (FIND-0008)
        let config_path = dir.path().join(".git/config");
        let orig_config = fs::read_to_string(&config_path).expect("read .git/config");
        fs::write(&config_path, format!("{orig_config}# rogue\n")).expect("mutate .git/config");
        let after_config = WorkspaceSnapshot::capture(dir.path()).expect("after config");
        assert_eq!(
            pre_meta
                .verify_unchanged(&after_config)
                .unwrap_err()
                .code()
                .as_str(),
            "readonly_harness_violation"
        );
        fs::write(&config_path, orig_config).expect("restore .git/config");

        // .git/hooks mutation must fail closed (FIND-0008)
        let hook_path = dir.path().join(".git/hooks/pre-commit");
        fs::write(&hook_path, b"#!/bin/sh\nexit 0\n").expect("write pre-commit hook");
        let after_hook = WorkspaceSnapshot::capture(dir.path()).expect("after hook");
        assert_eq!(
            pre_meta
                .verify_unchanged(&after_hook)
                .unwrap_err()
                .code()
                .as_str(),
            "readonly_harness_violation"
        );
        fs::remove_file(&hook_path).expect("cleanup hook");
    }
}
