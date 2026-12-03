//! Cross-platform filesystem safety integration suite (`CON-06`, `SC-0004`).
//!
//! Covers:
//! 1. NTFS directory junctions and symlinks/reparse points (`O_NOFOLLOW`-equivalent safe open)
//! 2. Repository paths containing spaces, `#`, and `%`
//! 3. Case-insensitive collision detection and skip rules
//!
//! Runs locally on POSIX (Linux/macOS) and on `windows-latest` in GitHub Actions CI.

use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::time::Duration;

use ro_exec::windows_path::resolve_executable_in_windows_path;
use ro_store::archive::{extract_zip_verified, ArchiveValidationOptions};
use ro_store::atomic::{append_jsonl_event, atomic_write_json, read_json};
use ro_store::error::StoreErrorCode;
use ro_store::lock::OsLockHandle;
use ro_store::safe_fs::{
    check_case_insensitive_collisions, is_symlink_or_reparse_point, open_file_nofollow,
    open_workspace_file_nofollow, scan_workspace_files, ReparsePointPolicy, SkipRules,
};
use ro_store::store::{
    EventRecord, GoalFilter, GoalRecord, GoalStatus, RoStore, STORE_SCHEMA_VERSION,
};
#[cfg(windows)]
use ro_surfaces::SurfaceErrorCode;
use ro_surfaces::SurfaceManager;
use serde_json::json;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();
        for (name, data) in entries {
            writer.start_file(*name, opts).expect("start zip entry");
            writer.write_all(data).expect("write zip entry");
        }
        writer.finish().expect("finish zip");
    }
    cursor.into_inner()
}

// ---------------------------------------------------------------------------
// 1. Safe open (`O_NOFOLLOW` / `FILE_FLAG_OPEN_REPARSE_POINT`) & Traversal
// ---------------------------------------------------------------------------

#[test]
fn safe_open_reads_regular_files_and_rejects_traversal() {
    let dir = TempDir::new().expect("tempdir");
    let workspace = dir.path().join("workspace");
    fs::create_dir_all(workspace.join("nested")).expect("create workspace");
    let target = workspace.join("nested").join("hello.txt");
    fs::write(&target, "safe-content").expect("write regular file");

    let mut file = open_workspace_file_nofollow(&workspace, Path::new("nested/hello.txt"))
        .expect("regular file opens cleanly");
    let mut content = String::new();
    file.read_to_string(&mut content).expect("read content");
    assert_eq!(content, "safe-content");

    assert!(
        !is_symlink_or_reparse_point(&target).expect("metadata check"),
        "regular file must not be classified as symlink or reparse point"
    );

    for bad_rel in ["", "../escape.txt", "nested/../../escape.txt", "/etc/passwd"] {
        let err = open_workspace_file_nofollow(&workspace, Path::new(bad_rel))
            .expect_err(&format!("expected traversal refusal for {bad_rel:?}"));
        assert_eq!(err.code(), StoreErrorCode::PathTraversal);
    }
}

#[cfg(unix)]
#[test]
fn posix_symlinks_refused_by_nofollow_safe_open_and_workspace_scan() {
    use std::os::unix::fs::symlink;

    let outer = TempDir::new().expect("outer tempdir");
    let outside_dir = outer.path().join("outside");
    let workspace = outer.path().join("workspace");
    fs::create_dir_all(&outside_dir).expect("create outside dir");
    fs::create_dir_all(&workspace).expect("create workspace");

    let secret_file = outside_dir.join("secret.txt");
    fs::write(&secret_file, "top-secret").expect("write secret");
    fs::write(workspace.join("normal.txt"), "ok").expect("write normal");

    let file_link = workspace.join("link.txt");
    symlink(&secret_file, &file_link).expect("create file symlink");

    let dir_link = workspace.join("linked_dir");
    symlink(&outside_dir, &dir_link).expect("create dir symlink");

    // Direct `open_file_nofollow` refuses file symlink with O_NOFOLLOW.
    assert!(is_symlink_or_reparse_point(&file_link).expect("symlink check"));
    let err = open_file_nofollow(&file_link).expect_err("file symlink must be refused");
    assert_eq!(err.code(), StoreErrorCode::SymlinkOrReparsePointForbidden);

    // Workspace-scoped safe open refuses both file symlink and parent directory symlink.
    let err_file = open_workspace_file_nofollow(&workspace, Path::new("link.txt"))
        .expect_err("workspace file symlink must be refused");
    assert_eq!(
        err_file.code(),
        StoreErrorCode::SymlinkOrReparsePointForbidden
    );

    let err_dir = open_workspace_file_nofollow(&workspace, Path::new("linked_dir/secret.txt"))
        .expect_err("traversal through directory symlink must be refused");
    assert_eq!(
        err_dir.code(),
        StoreErrorCode::SymlinkOrReparsePointForbidden
    );

    // Scanner skips symlinks under `Skip` and refuses them under `Refuse`.
    let skipped = scan_workspace_files(&workspace, &SkipRules::default(), ReparsePointPolicy::Skip)
        .expect("scan with skip");
    assert_eq!(skipped, vec!["normal.txt".to_string()]);

    let refused =
        scan_workspace_files(&workspace, &SkipRules::default(), ReparsePointPolicy::Refuse)
            .expect_err("scan with refuse must fail on symlink");
    assert_eq!(
        refused.code(),
        StoreErrorCode::SymlinkOrReparsePointForbidden
    );
}

#[cfg(windows)]
#[test]
fn windows_ntfs_junctions_and_symlinks_refused_by_nofollow_safe_open() {
    use std::os::windows::fs::{symlink_dir, symlink_file};
    use std::process::Command;

    let outer = TempDir::new().expect("outer tempdir");
    let outside_dir = outer.path().join("outside");
    let workspace = outer.path().join("workspace");
    fs::create_dir_all(&outside_dir).expect("create outside dir");
    fs::create_dir_all(&workspace).expect("create workspace");

    let secret_file = outside_dir.join("secret.txt");
    fs::write(&secret_file, "ntfs-secret").expect("write secret");
    fs::write(workspace.join("normal.txt"), "ok").expect("write normal");

    // 1. Create a real NTFS directory junction (reparse point) via `mklink /J`.
    //    NTFS junctions work without elevated privileges on all Windows hosts.
    let junction_dir = workspace.join("junction_dir");
    let status = Command::new("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            &junction_dir.to_string_lossy(),
            &outside_dir.to_string_lossy(),
        ])
        .status()
        .expect("spawn mklink /J");
    assert!(status.success(), "mklink /J failed to create NTFS junction");

    assert!(
        is_symlink_or_reparse_point(&junction_dir).expect("junction metadata"),
        "NTFS directory junction must be detected as a reparse point"
    );

    let err_junction =
        open_workspace_file_nofollow(&workspace, Path::new("junction_dir/secret.txt"))
            .expect_err("opening through NTFS directory junction must be refused");
    assert_eq!(
        err_junction.code(),
        StoreErrorCode::SymlinkOrReparsePointForbidden
    );

    // Scanner must skip NTFS junction under `Skip` and fail closed under `Refuse`.
    let skipped = scan_workspace_files(&workspace, &SkipRules::default(), ReparsePointPolicy::Skip)
        .expect("scan skipping NTFS junction");
    assert_eq!(skipped, vec!["normal.txt".to_string()]);

    let refused =
        scan_workspace_files(&workspace, &SkipRules::default(), ReparsePointPolicy::Refuse)
            .expect_err("scan refusing NTFS junction must fail closed");
    assert_eq!(
        refused.code(),
        StoreErrorCode::SymlinkOrReparsePointForbidden
    );

    // SurfaceManager must also refuse an NTFS junction placed at a managed surface root.
    let surf_ws = outer.path().join("surf_ws");
    fs::create_dir_all(&surf_ws).expect("create surf_ws");
    let agents_junction = surf_ws.join(".agents");
    let j_status = Command::new("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            &agents_junction.to_string_lossy(),
            &outside_dir.to_string_lossy(),
        ])
        .status()
        .expect("spawn mklink /J for .agents");
    assert!(j_status.success(), "mklink /J for .agents failed");

    let surf_err = SurfaceManager::new(&surf_ws)
        .sync_all()
        .expect_err("SurfaceManager must refuse NTFS junction at .agents");
    assert_eq!(surf_err.code(), SurfaceErrorCode::SurfaceSymlinkForbidden);

    // 2. NTFS file & directory symlinks (must run and pass on GitHub Actions windows-latest CI).
    let require_symlinks = std::env::var_os("CI").is_some();

    let file_link = workspace.join("link.txt");
    match symlink_file(&secret_file, &file_link) {
        Ok(()) => {
            assert!(is_symlink_or_reparse_point(&file_link).expect("file symlink metadata"));
            let err_open = open_file_nofollow(&file_link)
                .expect_err("FILE_FLAG_OPEN_REPARSE_POINT must refuse NTFS file symlink");
            assert_eq!(
                err_open.code(),
                StoreErrorCode::SymlinkOrReparsePointForbidden
            );

            let err_ws = open_workspace_file_nofollow(&workspace, Path::new("link.txt"))
                .expect_err("workspace safe open must refuse NTFS file symlink");
            assert_eq!(
                err_ws.code(),
                StoreErrorCode::SymlinkOrReparsePointForbidden
            );
        }
        Err(err) if require_symlinks => {
            panic!("NTFS symlink_file must succeed on CI (windows-latest): {err}");
        }
        Err(_) => {}
    }

    let dir_link = workspace.join("dir_link");
    match symlink_dir(&outside_dir, &dir_link) {
        Ok(()) => {
            assert!(is_symlink_or_reparse_point(&dir_link).expect("dir symlink metadata"));
            let err_dir = open_workspace_file_nofollow(&workspace, Path::new("dir_link/secret.txt"))
                .expect_err("workspace safe open must refuse NTFS directory symlink");
            assert_eq!(
                err_dir.code(),
                StoreErrorCode::SymlinkOrReparsePointForbidden
            );
        }
        Err(err) if require_symlinks => {
            panic!("NTFS symlink_dir must succeed on CI (windows-latest): {err}");
        }
        Err(_) => {}
    }
}

// ---------------------------------------------------------------------------
// 2. Repository paths containing spaces, `#`, and `%`
// ---------------------------------------------------------------------------

#[test]
fn repository_paths_with_spaces_hash_and_percent_work_end_to_end() {
    let dir = TempDir::new().expect("tempdir");
    let repo_root = dir.path().join("repo with spaces #1 %100%");
    fs::create_dir_all(&repo_root).expect("create special-char repo root");

    // 1. Safe file open inside nested special-character path.
    let nested_dir = repo_root.join("sub #2 %50%");
    fs::create_dir_all(&nested_dir).expect("create nested special dir");
    fs::write(nested_dir.join("hello world.txt"), "special-ok").expect("write special file");

    let mut f = open_workspace_file_nofollow(&repo_root, Path::new("sub #2 %50%/hello world.txt"))
        .expect("safe open inside spaces/#/% path");
    let mut text = String::new();
    f.read_to_string(&mut text).expect("read");
    assert_eq!(text, "special-ok");

    // 2. OS kernel FD lock (flock / LockFileEx) inside spaces/#/% path.
    let lock_path = repo_root.join(".ro").join(".store.lock");
    let guard = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(200))
        .expect("acquire OS lock in special-char path");
    let contended = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(40))
        .expect_err("contended OS lock must time out");
    assert_eq!(contended.code(), StoreErrorCode::LockContentionTimeout);
    drop(guard);

    // 3. Atomic JSON write, JSONL append, and SQLite WAL ro-index inside spaces/#/% path.
    let state_file = repo_root.join(".ro").join("state #1 %20%.json");
    atomic_write_json(&state_file, &json!({"ok": true, "tag": "#1 %20%"})).expect("atomic json");
    let loaded: serde_json::Value = read_json(&state_file).expect("read json");
    assert_eq!(loaded["tag"], "#1 %20%");

    let store = RoStore::open(&repo_root).expect("open RoStore in special-char path");
    let goal = GoalRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        goal_id: "GOAL-2026-12-special-path".to_string(),
        title: "Special Path Goal".to_string(),
        status: GoalStatus::Active,
        outcome_id: "O-3d12e5f4".to_string(),
        provenance: Some(GoalProvenance {
            kind: GoalProvenanceKind::Planned,
            deliverable_ref: Some("DEL-02@v1".to_string()),
            tracker_ref: None,
            accountable_owner: "Rodney Willis".to_string(),
            break_glass_reason: None,
            reconciliation_ref: None,
        }),
        created_at: "2026-12-02T12:00:00Z".to_string(),
        updated_at: "2026-12-02T12:00:00Z".to_string(),
    };
    store.write_goal(&goal).expect("write goal in special path");
    store
        .append_event(&EventRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            event_id: "EVT-000001".to_string(),
            goal_id: goal.goal_id.clone(),
            event_type: "goal.started".to_string(),
            actor: "tester".to_string(),
            timestamp: "2026-12-02T12:00:01Z".to_string(),
            payload: json!({"path": "spaces #1 %100%"}),
        })
        .expect("append event in special path");

    let rebuild = store.rebuild_index().expect("rebuild SQLite WAL index");
    assert_eq!(rebuild.goals, 1);
    assert_eq!(rebuild.events, 1);

    let goals = store
        .index()
        .query_goals(&GoalFilter {
            status: Some(GoalStatus::Active),
            ..Default::default()
        })
        .expect("query SQLite WAL index in special path");
    assert_eq!(goals.len(), 1);
    assert_eq!(goals[0].goal_id, "GOAL-2026-12-special-path");

    // 4. Raw JSONL append directly under special path.
    let log_path = repo_root.join(".ro").join("custom #log %1%.jsonl");
    append_jsonl_event(&log_path, &json!({"seq": 1})).expect("append jsonl");

    // 5. SurfaceManager sync and check inside spaces/#/% path.
    let mgr = SurfaceManager::new(&repo_root);
    let sync = mgr.sync_all().expect("sync surfaces in special path");
    assert!(!sync.created.is_empty());
    let check = mgr.check().expect("check surfaces in special path");
    assert!(check.ok, "surfaces check must be clean: {check:?}");

    // 6. Windows .cmd shim resolution inside spaces/#/% path.
    let bin_dir = repo_root.join("bin");
    fs::create_dir_all(&bin_dir).expect("create bin dir");
    fs::write(
        bin_dir.join("runner.cmd"),
        "@\"%~dp0\\engine.exe\" --workspace-check %*\r\n",
    )
    .expect("write runner.cmd");
    let resolved = resolve_executable_in_windows_path("runner", std::slice::from_ref(&bin_dir))
        .expect("resolve .cmd shim inside spaces/#/% path");
    assert!(resolved.executable.ends_with("engine.exe"));
    assert!(resolved
        .executable
        .to_string_lossy()
        .contains("repo with spaces #1 %100%"));
}

// ---------------------------------------------------------------------------
// 3. Case-insensitive collision detection and skip rules
// ---------------------------------------------------------------------------

#[test]
fn case_insensitive_collisions_detected_for_paths_unicode_and_archives() {
    // 1. Direct path list collision checks (works identically on case-sensitive Linux
    //    and case-insensitive macOS/Windows).
    check_case_insensitive_collisions(&["src/lib.rs", "src/main.rs", "docs/guide.md"])
        .expect("distinct paths must pass");

    let ascii_err = check_case_insensitive_collisions(&["docs/README.md", "docs/readme.md"])
        .expect_err("ASCII case collision must fail");
    assert_eq!(ascii_err.code(), StoreErrorCode::PathCaseCollision);

    let dir_case_err = check_case_insensitive_collisions(&["SRC/Lib.rs", "src/lib.rs"])
        .expect_err("directory case collision must fail");
    assert_eq!(dir_case_err.code(), StoreErrorCode::PathCaseCollision);

    // Unicode NFC vs NFD collision (`é` composed vs `e` + combining acute).
    let unicode_err =
        check_case_insensitive_collisions(&["caf\u{00e9}.txt", "cafe\u{0301}.txt"])
            .expect_err("Unicode NFC/NFD collision must fail");
    assert_eq!(unicode_err.code(), StoreErrorCode::PathCaseCollision);

    // Directory-casing collision across distinct filenames (`Dir/a.txt` vs `dir/b.txt`).
    let dir_distinct_err = check_case_insensitive_collisions(&["Dir/a.txt", "dir/b.txt"])
        .expect_err("directory casing collision across distinct filenames must fail");
    assert_eq!(dir_distinct_err.code(), StoreErrorCode::PathCaseCollision);

    let nested_dir_distinct_err =
        check_case_insensitive_collisions(&["a/Dir/x.txt", "a/dir/y.txt"])
            .expect_err("nested directory casing collision across distinct filenames must fail");
    assert_eq!(
        nested_dir_distinct_err.code(),
        StoreErrorCode::PathCaseCollision
    );

    let unicode_dir_err =
        check_case_insensitive_collisions(&["caf\u{00e9}/a.txt", "cafe\u{0301}/b.txt"])
            .expect_err("Unicode NFC/NFD directory collision across distinct filenames must fail");
    assert_eq!(unicode_dir_err.code(), StoreErrorCode::PathCaseCollision);

    // Case-folded file-vs-directory prefix collision.
    let prefix_err = check_case_insensitive_collisions(&["Docs", "docs/spec.md"])
        .expect_err("case-folded file-vs-directory prefix collision must fail");
    assert_eq!(prefix_err.code(), StoreErrorCode::PathCaseCollision);

    // 2. Zip archive extraction refuses case-folded collisions before writing any files.
    let dir = TempDir::new().expect("tempdir");
    let archive_path = dir.path().join("case_collision.zip");
    let dest_dir = dir.path().join("dest");
    let bytes = build_zip(&[("Notes.txt", b"first"), ("notes.txt", b"second")]);
    fs::write(&archive_path, bytes).expect("write zip");

    let zip_err =
        extract_zip_verified(&archive_path, &dest_dir, &ArchiveValidationOptions::default())
            .expect_err("zip with case-folded collision must fail");
    assert_eq!(zip_err.code(), StoreErrorCode::ArchiveCaseCollision);
    assert!(
        !dest_dir.exists(),
        "failed archive validation must not extract any files"
    );

    // Zip archive with directory-casing collision across distinct filenames must also fail.
    let dir_archive_path = dir.path().join("dir_case_collision.zip");
    let dir_dest = dir.path().join("dir_dest");
    let dir_bytes = build_zip(&[("Dir/a.txt", b"first"), ("dir/b.txt", b"second")]);
    fs::write(&dir_archive_path, dir_bytes).expect("write dir collision zip");

    let dir_zip_err = extract_zip_verified(
        &dir_archive_path,
        &dir_dest,
        &ArchiveValidationOptions::default(),
    )
    .expect_err("zip with directory-casing collision across distinct filenames must fail");
    assert_eq!(dir_zip_err.code(), StoreErrorCode::ArchiveCaseCollision);
    assert!(
        !dir_dest.exists(),
        "failed dir-collision archive validation must not extract any files"
    );
}

#[test]
fn case_insensitive_skip_rules_apply_uniformly_across_posix_and_windows() {
    let dir = TempDir::new().expect("tempdir");
    let workspace = dir.path().join("ws");
    fs::create_dir_all(&workspace).expect("create workspace");

    // Mixed-case skipped directories and OS metadata files.
    fs::create_dir_all(workspace.join(".Git")).expect("create .Git");
    fs::write(workspace.join(".Git").join("config"), "ignored").expect("write .Git/config");

    fs::create_dir_all(workspace.join("TARGET")).expect("create TARGET");
    fs::write(workspace.join("TARGET").join("artifact.bin"), "ignored")
        .expect("write TARGET/artifact.bin");

    fs::create_dir_all(workspace.join("Node_Modules").join("pkg")).expect("create Node_Modules");
    fs::write(
        workspace.join("Node_Modules").join("pkg").join("index.js"),
        "ignored",
    )
    .expect("write Node_Modules file");

    fs::create_dir_all(workspace.join(".RO")).expect("create .RO");
    fs::write(workspace.join(".RO").join("state.json"), "{}").expect("write .RO/state.json");

    fs::write(workspace.join("THUMBS.DB"), "ignored").expect("write THUMBS.DB");
    fs::write(workspace.join(".DS_Store"), "ignored").expect("write .DS_Store");
    fs::write(workspace.join("Desktop.INI"), "ignored").expect("write Desktop.INI");

    // Real tracked files that must be discovered.
    fs::create_dir_all(workspace.join("src")).expect("create src");
    fs::write(workspace.join("src").join("main.rs"), "fn main() {}").expect("write src/main.rs");
    fs::create_dir_all(workspace.join("docs")).expect("create docs");
    fs::write(workspace.join("docs").join("Spec.md"), "# Spec").expect("write docs/Spec.md");

    let rules = SkipRules::default();
    assert!(rules.should_skip_name(".GIT"));
    assert!(rules.should_skip_name("Target"));
    assert!(rules.should_skip_name("thumbs.db"));
    assert!(!rules.should_skip_name("src"));

    let found = scan_workspace_files(&workspace, &rules, ReparsePointPolicy::Refuse)
        .expect("scan workspace");
    assert_eq!(
        found,
        vec!["docs/Spec.md".to_string(), "src/main.rs".to_string()]
    );

    // Extra custom skip rule also matches case-insensitively.
    fs::create_dir_all(workspace.join("build_cache")).expect("create build_cache");
    fs::write(workspace.join("build_cache").join("tmp.dat"), "cache").expect("write cache");
    let extended = rules.with_extra(["Build_Cache"]);
    let found_ext = scan_workspace_files(&workspace, &extended, ReparsePointPolicy::Refuse)
        .expect("scan workspace with custom skip");
    assert_eq!(
        found_ext,
        vec!["docs/Spec.md".to_string(), "src/main.rs".to_string()]
    );
}

#[test]
fn shared_os_locks_allow_concurrent_readers_and_exclude_writers() {
    let dir = TempDir::new().expect("tempdir");
    let lock_path = dir.path().join(".ro/.shared-crossplat.lock");

    let s1 = OsLockHandle::acquire_shared(&lock_path, Duration::from_millis(250))
        .expect("shared lock 1");
    let s2 = OsLockHandle::acquire_shared(&lock_path, Duration::from_millis(250))
        .expect("shared lock 2 concurrently held");

    let err = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(80))
        .expect_err("exclusive lock must be refused while shared readers hold lock");
    assert_eq!(err.code(), StoreErrorCode::LockContentionTimeout);

    drop(s1);
    drop(s2);

    let ex = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(250))
        .expect("exclusive lock succeeds after shared guards drop");
    drop(ex);
}
