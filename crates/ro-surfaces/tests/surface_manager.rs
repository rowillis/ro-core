use std::fs;
use std::path::PathBuf;
use std::str::FromStr;

use ro_store::atomic::sha256_hex;
use ro_surfaces::{
    templates, SurfaceErrorCode, SurfaceManager, SurfaceManifest, SurfaceManifestEntry,
    SurfaceTarget, SurfaceTemplate, MANIFEST_REL_PATH, MANIFEST_SCHEMA_VERSION,
};
use tempfile::TempDir;

#[test]
fn templates_are_packaged_inside_crate_templates_dir() {
    let crate_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let templates_root = crate_root.join("templates");
    assert!(
        templates_root.is_dir(),
        "expected templates directory at {}",
        templates_root.display()
    );

    let catalog = templates::builtin_templates();
    assert!(!catalog.is_empty(), "builtin template catalog must not be empty");

    for tpl in &catalog {
        assert!(
            tpl.template_rel_path.starts_with("templates/"),
            "template_rel_path '{}' must live under templates/",
            tpl.template_rel_path
        );
        let disk_path = crate_root.join(&tpl.template_rel_path);
        assert!(
            disk_path.is_file(),
            "packaged template file missing on disk: {}",
            disk_path.display()
        );
        let disk_content = fs::read_to_string(&disk_path)
            .expect("should read packaged template file")
            .replace("\r\n", "\n");
        assert_eq!(
            disk_content,
            tpl.content.replace("\r\n", "\n"),
            "embedded template '{}' drifted from {}",
            tpl.id,
            disk_path.display()
        );
    }
}

#[test]
fn sync_generates_managed_surfaces_and_sha256_manifest_in_tempdir() {
    let tmp = TempDir::new().expect("create tempdir");
    let mgr = SurfaceManager::new(tmp.path());

    let report = mgr.sync_all().expect("initial sync should succeed");
    assert!(!report.created.is_empty(), "expected generated surface files");
    assert!(report.updated.is_empty());
    assert!(report.unchanged.is_empty());
    assert_eq!(report.manifest_path, MANIFEST_REL_PATH);

    let manifest_path = tmp.path().join(MANIFEST_REL_PATH);
    assert!(manifest_path.is_file(), "manifest file should exist");
    let raw = fs::read_to_string(&manifest_path).expect("read manifest");
    let manifest: SurfaceManifest = serde_json::from_str(&raw).expect("parse manifest");
    assert_eq!(manifest.schema_version, MANIFEST_SCHEMA_VERSION);
    assert_eq!(manifest.entries.len(), report.created.len());

    for entry in &manifest.entries {
        let full = tmp.path().join(&entry.path);
        assert!(full.is_file(), "managed file missing: {}", entry.path);
        let bytes = fs::read(&full).expect("read managed file");
        assert_eq!(entry.sha256, sha256_hex(&bytes));
    }

    let check = mgr.check().expect("check should succeed");
    assert!(check.ok, "freshly synced surfaces must be clean: {check:?}");
    assert!(check.manifest_present);
    assert_eq!(check.checked, manifest.entries.len());
    assert!(check.drift.is_empty());
    assert!(check.missing.is_empty());
    assert!(check.unowned.is_empty());

    let second = mgr.sync_all().expect("idempotent sync should succeed");
    assert!(second.created.is_empty());
    assert!(second.updated.is_empty());
    assert_eq!(second.unchanged.len(), manifest.entries.len());
}

#[test]
fn detects_local_drift_and_refuses_overwrite_with_surface_hash_drift() {
    let tmp = TempDir::new().expect("create tempdir");
    let mgr = SurfaceManager::new(tmp.path());
    let report = mgr.sync_all().expect("initial sync");

    let target_rel = &report.created[0];
    let target_full = tmp.path().join(target_rel);
    let user_edit = "# User customized surface\nDo not clobber my edits.\n";
    fs::write(&target_full, user_edit).expect("write local edit");

    let check = mgr.check().expect("check should report drift");
    assert!(!check.ok);
    assert_eq!(check.drift.len(), 1);
    assert_eq!(check.drift[0].path, *target_rel);
    assert_eq!(check.drift[0].actual_sha256, sha256_hex(user_edit.as_bytes()));
    assert_ne!(check.drift[0].expected_sha256, check.drift[0].actual_sha256);

    let verify_err = mgr
        .verify_clean()
        .expect_err("verify_clean must fail on drift");
    assert_eq!(verify_err.code(), SurfaceErrorCode::SurfaceHashDrift);
    assert_eq!(verify_err.code().as_str(), "surface_hash_drift");

    let sync_err = mgr
        .sync_all()
        .expect_err("sync_all must refuse to overwrite drifted file");
    assert_eq!(sync_err.code(), SurfaceErrorCode::SurfaceHashDrift);

    let after = fs::read_to_string(&target_full).expect("read after refused sync");
    assert_eq!(
        after, user_edit,
        "user edit must remain intact after surface_hash_drift refusal"
    );
}

#[test]
fn refuses_to_overwrite_unowned_preexisting_file_with_surface_unowned_conflict() {
    let tmp = TempDir::new().expect("create tempdir");
    let catalog = templates::builtin_templates();
    let target = &catalog[0];

    let full = tmp.path().join(&target.rel_path);
    fs::create_dir_all(full.parent().expect("parent")).expect("mkdir");
    // Even if a pre-existing file contains a comment header, ownership MUST be determined
    // strictly by .ro/surfaces-manifest.json, never by comment-header matching (CON-06).
    let preexisting = "<!-- generated by ro-surfaces -->\nUser-authored file.\n";
    fs::write(&full, preexisting).expect("seed unowned file");

    let mgr = SurfaceManager::new(tmp.path());
    let err = mgr
        .sync_all()
        .expect_err("sync_all must refuse unowned pre-existing file");
    assert_eq!(err.code(), SurfaceErrorCode::SurfaceUnownedConflict);
    assert_eq!(err.code().as_str(), "surface_unowned_conflict");

    // Pre-existing file is untouched and no partial manifest was written.
    assert_eq!(fs::read_to_string(&full).expect("read"), preexisting);
    assert!(
        !tmp.path().join(MANIFEST_REL_PATH).exists(),
        "manifest must not be written when preflight detects unowned conflict"
    );

    let check = mgr.check().expect("check reports unowned file");
    assert!(!check.ok);
    assert!(check.unowned.contains(&target.rel_path));
}

#[test]
fn upgrades_unmodified_managed_file_and_blocks_if_any_managed_file_drifted() {
    let tmp = TempDir::new().expect("create tempdir");
    let v1_templates = vec![
        SurfaceTemplate {
            id: "skill.ro".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro/SKILL.md".to_string(),
            content: "# ro v1\n".to_string(),
        },
        SurfaceTemplate {
            id: "skill.ro-run".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro-run/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro-run/SKILL.md".to_string(),
            content: "# ro-run v1\n".to_string(),
        },
    ];

    let mgr_v1 = SurfaceManager::with_templates(tmp.path(), "0.1.0", v1_templates);
    mgr_v1.sync_all().expect("sync v1");

    let v2_templates = vec![
        SurfaceTemplate {
            id: "skill.ro".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro/SKILL.md".to_string(),
            content: "# ro v2\n".to_string(),
        },
        SurfaceTemplate {
            id: "skill.ro-run".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro-run/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro-run/SKILL.md".to_string(),
            content: "# ro-run v2\n".to_string(),
        },
    ];
    let mgr_v2 = SurfaceManager::with_templates(tmp.path(), "0.2.0", v2_templates.clone());
    let upgraded = mgr_v2.sync_all().expect("upgrade unmodified v1 -> v2");
    assert_eq!(upgraded.updated.len(), 2);
    assert_eq!(
        fs::read_to_string(tmp.path().join(".agents/skills/ro/SKILL.md")).expect("read"),
        "# ro v2\n"
    );

    // Now locally edit the second file; v3 sync must fail atomically without touching either file.
    fs::write(
        tmp.path().join(".agents/skills/ro-run/SKILL.md"),
        "# custom user edit\n",
    )
    .expect("edit second file");

    let v3_templates = vec![
        SurfaceTemplate {
            id: "skill.ro".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro/SKILL.md".to_string(),
            content: "# ro v3\n".to_string(),
        },
        SurfaceTemplate {
            id: "skill.ro-run".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro-run/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro-run/SKILL.md".to_string(),
            content: "# ro-run v3\n".to_string(),
        },
    ];
    let mgr_v3 = SurfaceManager::with_templates(tmp.path(), "0.3.0", v3_templates);
    let err = mgr_v3
        .sync_all()
        .expect_err("sync v3 must fail when second file drifted");
    assert_eq!(err.code(), SurfaceErrorCode::SurfaceHashDrift);

    // First file must NOT have been upgraded to v3 because preflight is atomic.
    assert_eq!(
        fs::read_to_string(tmp.path().join(".agents/skills/ro/SKILL.md")).expect("read"),
        "# ro v2\n"
    );
}

#[test]
fn rejects_unrecognized_surface_target_form() {
    assert_eq!(SurfaceTarget::from_str("agents").unwrap(), SurfaceTarget::Agents);
    assert_eq!(SurfaceTarget::from_str("claude").unwrap(), SurfaceTarget::Claude);
    assert_eq!(SurfaceTarget::from_str("codex").unwrap(), SurfaceTarget::Codex);
    assert_eq!(SurfaceTarget::from_str("pi").unwrap(), SurfaceTarget::Pi);
    assert_eq!(SurfaceTarget::from_str("grok").unwrap(), SurfaceTarget::Grok);
    assert_eq!(SurfaceTarget::from_str("github").unwrap(), SurfaceTarget::Github);

    for bad in ["", "vscode", "AGENTS", "../etc", "all", "unknown-harness"] {
        let err = SurfaceTarget::from_str(bad).expect_err("unrecognized target must be refused");
        assert_eq!(err.code(), SurfaceErrorCode::UnknownSurfaceTarget);
        assert_eq!(err.code().as_str(), "unknown_surface_target");
    }
}

#[test]
fn rejects_invalid_manifest_and_out_of_root_paths() {
    let valid_sha = sha256_hex(b"hello");

    let bad_version = SurfaceManifest {
        schema_version: "9.9".to_string(),
        generator_version: "0.1.0".to_string(),
        entries: vec![],
    };
    assert_eq!(
        bad_version.validate().unwrap_err().code(),
        SurfaceErrorCode::SurfaceManifestInvalid
    );

    let bad_sha = SurfaceManifest {
        schema_version: MANIFEST_SCHEMA_VERSION.to_string(),
        generator_version: "0.1.0".to_string(),
        entries: vec![SurfaceManifestEntry {
            path: ".agents/skills/ro/SKILL.md".to_string(),
            sha256: "not-a-valid-sha256".to_string(),
            generator_version: "0.1.0".to_string(),
            template_id: "skill.ro".to_string(),
        }],
    };
    assert_eq!(
        bad_sha.validate().unwrap_err().code(),
        SurfaceErrorCode::SurfaceManifestInvalid
    );

    for bad_path in [
        "../outside.md",
        ".agents/../outside.md",
        "/abs/path.md",
        "src/main.rs",
        ".gdd/goals/foo.json",
        ".agents\\skills\\ro\\SKILL.md",
    ] {
        let manifest = SurfaceManifest {
            schema_version: MANIFEST_SCHEMA_VERSION.to_string(),
            generator_version: "0.1.0".to_string(),
            entries: vec![SurfaceManifestEntry {
                path: bad_path.to_string(),
                sha256: valid_sha.clone(),
                generator_version: "0.1.0".to_string(),
                template_id: "skill.ro".to_string(),
            }],
        };
        assert_eq!(
            manifest.validate().unwrap_err().code(),
            SurfaceErrorCode::SurfacePathInvalid,
            "expected SurfacePathInvalid for '{bad_path}'"
        );
    }

    // Case-folded collision check
    let case_collision = SurfaceManifest {
        schema_version: MANIFEST_SCHEMA_VERSION.to_string(),
        generator_version: "0.1.0".to_string(),
        entries: vec![
            SurfaceManifestEntry {
                path: ".agents/skills/ro/SKILL.md".to_string(),
                sha256: valid_sha.clone(),
                generator_version: "0.1.0".to_string(),
                template_id: "skill.ro".to_string(),
            },
            SurfaceManifestEntry {
                path: ".agents/skills/ro/skill.md".to_string(),
                sha256: valid_sha.clone(),
                generator_version: "0.1.0".to_string(),
                template_id: "skill.ro.dup".to_string(),
            },
        ],
    };
    assert_eq!(
        case_collision.validate().unwrap_err().code(),
        SurfaceErrorCode::SurfacePathInvalid
    );

    // Unicode NFC vs NFD collision in manifest
    let unicode_collision = SurfaceManifest {
        schema_version: MANIFEST_SCHEMA_VERSION.to_string(),
        generator_version: "0.1.0".to_string(),
        entries: vec![
            SurfaceManifestEntry {
                path: ".agents/skills/ro/caf\u{00e9}.md".to_string(),
                sha256: valid_sha.clone(),
                generator_version: "0.1.0".to_string(),
                template_id: "skill.nfc".to_string(),
            },
            SurfaceManifestEntry {
                path: ".agents/skills/ro/cafe\u{0301}.md".to_string(),
                sha256: valid_sha.clone(),
                generator_version: "0.1.0".to_string(),
                template_id: "skill.nfd".to_string(),
            },
        ],
    };
    assert_eq!(
        unicode_collision.validate().unwrap_err().code(),
        SurfaceErrorCode::SurfacePathInvalid
    );

    // Directory-casing collision across distinct filenames in manifest
    let dir_case_collision = SurfaceManifest {
        schema_version: MANIFEST_SCHEMA_VERSION.to_string(),
        generator_version: "0.1.0".to_string(),
        entries: vec![
            SurfaceManifestEntry {
                path: ".agents/Skills/a.md".to_string(),
                sha256: valid_sha.clone(),
                generator_version: "0.1.0".to_string(),
                template_id: "skill.a".to_string(),
            },
            SurfaceManifestEntry {
                path: ".agents/skills/b.md".to_string(),
                sha256: valid_sha,
                generator_version: "0.1.0".to_string(),
                template_id: "skill.b".to_string(),
            },
        ],
    };
    assert_eq!(
        dir_case_collision.validate().unwrap_err().code(),
        SurfaceErrorCode::SurfacePathInvalid
    );
}

#[test]
fn rejects_duplicate_and_unicode_colliding_templates_in_sync() {
    let tmp = TempDir::new().expect("create tempdir");

    // Duplicate identical rel_path templates must be refused rather than silently overwritten.
    let dup_templates = vec![
        SurfaceTemplate {
            id: "skill.ro.1".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro/SKILL.md".to_string(),
            content: "# first\n".to_string(),
        },
        SurfaceTemplate {
            id: "skill.ro.2".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro/SKILL.md".to_string(),
            template_rel_path: "templates/skills/ro/SKILL.md".to_string(),
            content: "# second\n".to_string(),
        },
    ];
    let dup_err = SurfaceManager::with_templates(tmp.path(), "0.1.0", dup_templates)
        .sync_all()
        .expect_err("duplicate identical rel_path templates must be refused");
    assert_eq!(dup_err.code(), SurfaceErrorCode::SurfacePathInvalid);

    // Unicode NFC/NFD collision across templates must be refused.
    let unicode_templates = vec![
        SurfaceTemplate {
            id: "skill.nfc".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro/caf\u{00e9}.md".to_string(),
            template_rel_path: "templates/skills/ro/SKILL.md".to_string(),
            content: "# nfc\n".to_string(),
        },
        SurfaceTemplate {
            id: "skill.nfd".to_string(),
            target: SurfaceTarget::Agents,
            rel_path: ".agents/skills/ro/cafe\u{0301}.md".to_string(),
            template_rel_path: "templates/skills/ro/SKILL.md".to_string(),
            content: "# nfd\n".to_string(),
        },
    ];
    let unicode_err = SurfaceManager::with_templates(tmp.path(), "0.1.0", unicode_templates)
        .sync_all()
        .expect_err("Unicode NFC/NFD colliding templates must be refused");
    assert_eq!(unicode_err.code(), SurfaceErrorCode::SurfacePathInvalid);
}

#[cfg(unix)]
#[test]
fn rejects_symlink_at_managed_surface_path() {
    use std::os::unix::fs::symlink;

    let tmp = TempDir::new().expect("create tempdir");
    let outside = TempDir::new().expect("outside tempdir");
    let outside_file = outside.path().join("secret.md");
    fs::write(&outside_file, "secret").expect("write outside");

    let catalog = templates::builtin_templates();
    let target = &catalog[0];
    let link_path = tmp.path().join(&target.rel_path);
    fs::create_dir_all(link_path.parent().expect("parent")).expect("mkdir");
    symlink(&outside_file, &link_path).expect("create symlink");

    let mgr = SurfaceManager::new(tmp.path());
    let err = mgr
        .sync_all()
        .expect_err("sync_all must refuse symlink at target path");
    assert_eq!(err.code(), SurfaceErrorCode::SurfaceSymlinkForbidden);
    assert_eq!(fs::read_to_string(&outside_file).expect("read"), "secret");
}

#[test]
fn sync_targets_subsets_and_reports_missing_managed_file_on_check() {
    let tmp = TempDir::new().expect("create tempdir");
    let mgr = SurfaceManager::new(tmp.path());

    let agents_only = mgr
        .sync_targets(&[SurfaceTarget::Agents])
        .expect("sync agents target");
    assert!(!agents_only.created.is_empty());
    assert!(agents_only.created.iter().all(|p| p.starts_with(".agents/")));

    let claude_too = mgr
        .sync_targets(&[SurfaceTarget::Claude])
        .expect("sync claude target");
    assert!(!claude_too.created.is_empty());
    assert!(claude_too.created.iter().all(|p| p.starts_with(".claude/")));

    let check = mgr.check().expect("check both targets");
    assert!(check.ok);
    assert_eq!(
        check.checked,
        agents_only.created.len() + claude_too.created.len()
    );

    // Delete one managed file and confirm check() reports it as missing.
    let deleted = &agents_only.created[0];
    fs::remove_file(tmp.path().join(deleted)).expect("remove managed file");
    let after_delete = mgr.check().expect("check after delete");
    assert!(!after_delete.ok);
    assert_eq!(after_delete.missing, vec![deleted.clone()]);
}

#[test]
fn preflight_rejects_empty_generator_version_or_template_id_without_writing_files() {
    // Empty generator_version must refuse before writing any files.
    let tmp = TempDir::new().expect("create tempdir");
    let bad_gen = SurfaceManager::with_templates(tmp.path(), "   ", templates::builtin_templates());
    let err = bad_gen
        .sync_all()
        .expect_err("empty generator_version must fail preflight");
    assert_eq!(err.code(), SurfaceErrorCode::SurfaceManifestInvalid);
    assert!(
        !tmp.path().join(".agents/skills/ro/SKILL.md").exists(),
        "no template file may be written when generator_version is empty"
    );
    assert!(!tmp.path().join(".ro/surfaces-manifest.json").exists());

    // Empty tpl.id must also refuse before writing any earlier valid template files.
    let mut mixed = templates::builtin_templates();
    assert!(mixed.len() >= 2);
    mixed[1].id = "  ".to_string();
    let bad_id = SurfaceManager::with_templates(tmp.path(), "0.1.0", mixed);
    let err2 = bad_id
        .sync_all()
        .expect_err("empty template id must fail preflight");
    assert_eq!(err2.code(), SurfaceErrorCode::SurfaceManifestInvalid);
    assert!(
        !tmp.path().join(".agents/skills/ro/SKILL.md").exists(),
        "no earlier template file may be written when any tpl.id is empty"
    );
}

#[test]
fn slice2_templates_instruct_narrow_outcomes_short_behaviors_consequences_and_acceptance_report() {
    let tmp = TempDir::new().expect("tempdir");
    let mgr = SurfaceManager::new(tmp.path());
    mgr.sync_all().expect("sync_all");

    let checks = [
        (".agents/skills/ro/SKILL.md", &["ro goal acceptance-report", "--consequence", "present-tense"][..]),
        (".agents/skills/ro-plan/SKILL.md", &["narrow", "present-tense", "single-guarantee"][..]),
        (".agents/skills/ro-goal/SKILL.md", &["narrow", "present-tense"][..]),
        (".agents/skills/ro-run/SKILL.md", &["single-guarantee", "--consequence", "ro goal acceptance-report"][..]),
        (".claude/commands/ro.md", &["ro goal acceptance-report", "--consequence"][..]),
        (".github/copilot-instructions.md", &["ro goal acceptance-report", "--consequence"][..]),
    ];

    for (rel, expected_phrases) in checks {
        let body = fs::read_to_string(tmp.path().join(rel))
            .unwrap_or_else(|e| panic!("read {rel}: {e}"));
        let lower = body.to_ascii_lowercase();
        for phrase in expected_phrases {
            assert!(
                lower.contains(&phrase.to_ascii_lowercase()),
                "template {rel} missing guidance phrase {phrase:?}"
            );
        }
    }
}
