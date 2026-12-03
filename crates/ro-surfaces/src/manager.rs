//! SHA-256 manifest-owned surface generator and drift checker (`CON-06`).

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use ro_store::atomic::{atomic_write_bytes, sha256_hex};
use ro_store::error::StoreError;
use ro_store::safe_fs::{
    check_case_insensitive_collisions, metadata_is_symlink_or_reparse_point,
    open_workspace_file_nofollow,
};
use serde::{Deserialize, Serialize};

use crate::error::SurfaceError;
use crate::manifest::{
    check_no_symlinks_on_rel_path, validate_managed_path, SurfaceManifest, SurfaceManifestEntry,
    GENERATOR_VERSION, MANIFEST_REL_PATH, MANIFEST_SCHEMA_VERSION,
};
use crate::templates::{builtin_templates, SurfaceTarget, SurfaceTemplate};

/// Details for a single managed file whose on-disk SHA-256 digest differs from the manifest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriftEntry {
    pub path: String,
    pub expected_sha256: String,
    pub actual_sha256: String,
    pub guidance: String,
}

/// Result of checking managed surfaces against `.ro/surfaces-manifest.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckReport {
    pub ok: bool,
    pub manifest_present: bool,
    pub checked: usize,
    pub drift: Vec<DriftEntry>,
    pub missing: Vec<String>,
    pub unowned: Vec<String>,
}

/// Result of syncing managed surfaces into a workspace root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncReport {
    pub created: Vec<String>,
    pub updated: Vec<String>,
    pub unchanged: Vec<String>,
    pub manifest_path: String,
}

enum PlannedAction<'a> {
    Create(&'a SurfaceTemplate, String),
    Update(&'a SurfaceTemplate, String),
    Unchanged(&'a SurfaceTemplate),
}

const DRIFT_GUIDANCE: &str =
    "Back up or reconcile your local edits before re-running surface sync; ro-surfaces never silently overwrites modified files.";
const UNOWNED_GUIDANCE: &str =
    "Move, remove, or back up the pre-existing file before running surface sync; ro-surfaces never silently overwrites unowned files.";

fn read_workspace_file_nofollow(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<Vec<u8>, SurfaceError> {
    let mut file = open_workspace_file_nofollow(workspace_root, Path::new(rel_path)).map_err(
        |err| match err {
            StoreError::SymlinkOrReparsePointForbidden { .. } => {
                SurfaceError::SurfaceSymlinkForbidden {
                    path: rel_path.to_string(),
                }
            }
            other => SurfaceError::from(other),
        },
    )?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Manifest-owned surface manager operating strictly under a configured `workspace_root`.
#[derive(Debug, Clone)]
pub struct SurfaceManager {
    workspace_root: PathBuf,
    generator_version: String,
    templates: Vec<SurfaceTemplate>,
}

impl SurfaceManager {
    /// Creates a `SurfaceManager` using the crate-local built-in templates packaged inside
    /// `crates/ro-surfaces/templates/`.
    pub fn new(workspace_root: impl Into<PathBuf>) -> Self {
        Self {
            workspace_root: workspace_root.into(),
            generator_version: GENERATOR_VERSION.to_string(),
            templates: builtin_templates(),
        }
    }

    /// Creates a `SurfaceManager` with an explicit generator version and template set.
    pub fn with_templates(
        workspace_root: impl Into<PathBuf>,
        generator_version: impl Into<String>,
        templates: Vec<SurfaceTemplate>,
    ) -> Self {
        Self {
            workspace_root: workspace_root.into(),
            generator_version: generator_version.into(),
            templates,
        }
    }

    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    /// Synchronizes all configured templates into `workspace_root`, updating
    /// `.ro/surfaces-manifest.json` atomically only if every file passes preflight checks.
    pub fn sync_all(&self) -> Result<SyncReport, SurfaceError> {
        self.sync_selected(&self.templates)
    }

    /// Synchronizes only templates belonging to the given closed-set `targets`.
    pub fn sync_targets(&self, targets: &[SurfaceTarget]) -> Result<SyncReport, SurfaceError> {
        let selected: Vec<SurfaceTemplate> = self
            .templates
            .iter()
            .filter(|tpl| targets.contains(&tpl.target))
            .cloned()
            .collect();
        self.sync_selected(&selected)
    }

    fn sync_selected(&self, selected: &[SurfaceTemplate]) -> Result<SyncReport, SurfaceError> {
        let existing_manifest = SurfaceManifest::load(&self.workspace_root)?;
        let mut owned: BTreeMap<String, SurfaceManifestEntry> = existing_manifest
            .map(|m| m.entries.into_iter().map(|e| (e.path.clone(), e)).collect())
            .unwrap_or_default();

        // Preflight pass: validate generator metadata, every target path, case/Unicode/directory
        // collisions, symlink/reparse-point safety, ownership, and drift BEFORE writing any files
        // or touching .ro/surfaces-manifest.json.
        if self.generator_version.trim().is_empty() {
            return Err(SurfaceError::SurfaceManifestInvalid {
                detail: "generator_version must not be empty".to_string(),
            });
        }
        for tpl in selected {
            if tpl.id.trim().is_empty() {
                return Err(SurfaceError::SurfaceManifestInvalid {
                    detail: format!("template id for '{}' must not be empty", tpl.rel_path),
                });
            }
            validate_managed_path(&tpl.rel_path)?;
        }

        let selected_set: BTreeSet<&str> = selected.iter().map(|t| t.rel_path.as_str()).collect();
        let mut combined_paths: Vec<&str> = Vec::with_capacity(owned.len() + selected.len());
        for existing_path in owned.keys() {
            if !selected_set.contains(existing_path.as_str()) {
                combined_paths.push(existing_path.as_str());
            }
        }
        for tpl in selected {
            combined_paths.push(tpl.rel_path.as_str());
        }
        if let Err(err) = check_case_insensitive_collisions(&combined_paths) {
            return Err(match err {
                StoreError::PathCaseCollision { path, existing } => {
                    SurfaceError::SurfacePathInvalid {
                        path,
                        detail: format!("duplicate or case-folded path collision with '{existing}'"),
                    }
                }
                StoreError::PathTraversal { path } => SurfaceError::SurfacePathInvalid {
                    path,
                    detail: "path traversal or invalid segment".to_string(),
                },
                other => SurfaceError::from(other),
            });
        }

        let mut plan: Vec<PlannedAction<'_>> = Vec::with_capacity(selected.len());
        for tpl in selected {
            check_no_symlinks_on_rel_path(&self.workspace_root, &tpl.rel_path)?;

            let full_path = self.workspace_root.join(&tpl.rel_path);
            let desired_sha = sha256_hex(tpl.content.as_bytes());

            match fs::symlink_metadata(&full_path) {
                Ok(meta) => {
                    if metadata_is_symlink_or_reparse_point(&meta) {
                        return Err(SurfaceError::SurfaceSymlinkForbidden {
                            path: tpl.rel_path.clone(),
                        });
                    }
                    if !meta.is_file() {
                        return Err(SurfaceError::SurfaceUnownedConflict {
                            path: tpl.rel_path.clone(),
                            guidance: UNOWNED_GUIDANCE.to_string(),
                        });
                    }

                    let Some(entry) = owned.get(&tpl.rel_path) else {
                        return Err(SurfaceError::SurfaceUnownedConflict {
                            path: tpl.rel_path.clone(),
                            guidance: UNOWNED_GUIDANCE.to_string(),
                        });
                    };

                    let on_disk_bytes =
                        read_workspace_file_nofollow(&self.workspace_root, &tpl.rel_path)?;
                    let actual_sha = sha256_hex(&on_disk_bytes);
                    if actual_sha != entry.sha256 {
                        return Err(SurfaceError::SurfaceHashDrift {
                            path: tpl.rel_path.clone(),
                            expected: entry.sha256.clone(),
                            actual: actual_sha,
                            guidance: DRIFT_GUIDANCE.to_string(),
                        });
                    }

                    if desired_sha == entry.sha256 {
                        plan.push(PlannedAction::Unchanged(tpl));
                    } else {
                        plan.push(PlannedAction::Update(tpl, desired_sha));
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    plan.push(PlannedAction::Create(tpl, desired_sha));
                }
                Err(err) => return Err(SurfaceError::Io(err)),
            }
        }

        // Apply pass: all preflight checks passed, so write files atomically and persist manifest.
        let mut created = Vec::new();
        let mut updated = Vec::new();
        let mut unchanged = Vec::new();

        for action in plan {
            match action {
                PlannedAction::Create(tpl, sha) => {
                    let full_path = self.workspace_root.join(&tpl.rel_path);
                    atomic_write_bytes(&full_path, tpl.content.as_bytes())?;
                    owned.insert(
                        tpl.rel_path.clone(),
                        SurfaceManifestEntry {
                            path: tpl.rel_path.clone(),
                            sha256: sha,
                            generator_version: self.generator_version.clone(),
                            template_id: tpl.id.clone(),
                        },
                    );
                    created.push(tpl.rel_path.clone());
                }
                PlannedAction::Update(tpl, sha) => {
                    let full_path = self.workspace_root.join(&tpl.rel_path);
                    atomic_write_bytes(&full_path, tpl.content.as_bytes())?;
                    owned.insert(
                        tpl.rel_path.clone(),
                        SurfaceManifestEntry {
                            path: tpl.rel_path.clone(),
                            sha256: sha,
                            generator_version: self.generator_version.clone(),
                            template_id: tpl.id.clone(),
                        },
                    );
                    updated.push(tpl.rel_path.clone());
                }
                PlannedAction::Unchanged(tpl) => {
                    unchanged.push(tpl.rel_path.clone());
                }
            }
        }

        let manifest = SurfaceManifest {
            schema_version: MANIFEST_SCHEMA_VERSION.to_string(),
            generator_version: self.generator_version.clone(),
            entries: owned.into_values().collect(),
        };
        manifest.save(&self.workspace_root)?;

        Ok(SyncReport {
            created,
            updated,
            unchanged,
            manifest_path: MANIFEST_REL_PATH.to_string(),
        })
    }

    /// Inspects managed surface files against `.ro/surfaces-manifest.json` and reports any
    /// local SHA-256 drift, missing managed files, or unowned pre-existing files.
    pub fn check(&self) -> Result<CheckReport, SurfaceError> {
        let maybe_manifest = SurfaceManifest::load(&self.workspace_root)?;
        let manifest_present = maybe_manifest.is_some();

        let owned: BTreeMap<String, SurfaceManifestEntry> = maybe_manifest
            .map(|m| m.entries.into_iter().map(|e| (e.path.clone(), e)).collect())
            .unwrap_or_default();

        let mut drift = Vec::new();
        let mut missing = Vec::new();
        let mut unowned = Vec::new();
        let mut checked = 0usize;

        for (rel_path, entry) in &owned {
            check_no_symlinks_on_rel_path(&self.workspace_root, rel_path)?;
            let full_path = self.workspace_root.join(rel_path);
            match fs::symlink_metadata(&full_path) {
                Ok(meta) => {
                    if metadata_is_symlink_or_reparse_point(&meta) {
                        return Err(SurfaceError::SurfaceSymlinkForbidden {
                            path: rel_path.clone(),
                        });
                    }
                    checked += 1;
                    let bytes = read_workspace_file_nofollow(&self.workspace_root, rel_path)?;
                    let actual_sha = sha256_hex(&bytes);
                    if actual_sha != entry.sha256 {
                        drift.push(DriftEntry {
                            path: rel_path.clone(),
                            expected_sha256: entry.sha256.clone(),
                            actual_sha256: actual_sha,
                            guidance: DRIFT_GUIDANCE.to_string(),
                        });
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    missing.push(rel_path.clone());
                }
                Err(err) => return Err(SurfaceError::Io(err)),
            }
        }

        // Check if any configured template destination already exists on disk without manifest ownership.
        for tpl in &self.templates {
            if owned.contains_key(&tpl.rel_path) {
                continue;
            }
            validate_managed_path(&tpl.rel_path)?;
            check_no_symlinks_on_rel_path(&self.workspace_root, &tpl.rel_path)?;
            let full_path = self.workspace_root.join(&tpl.rel_path);
            match fs::symlink_metadata(&full_path) {
                Ok(meta) => {
                    if metadata_is_symlink_or_reparse_point(&meta) {
                        return Err(SurfaceError::SurfaceSymlinkForbidden {
                            path: tpl.rel_path.clone(),
                        });
                    }
                    unowned.push(tpl.rel_path.clone());
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => return Err(SurfaceError::Io(err)),
            }
        }

        unowned.sort();
        unowned.dedup();

        let ok = drift.is_empty() && missing.is_empty() && unowned.is_empty();
        Ok(CheckReport {
            ok,
            manifest_present,
            checked,
            drift,
            missing,
            unowned,
        })
    }

    /// Runs `check()` and returns `Err(SurfaceError::SurfaceHashDrift)` or
    /// `Err(SurfaceError::SurfaceUnownedConflict)` when any drift or unowned conflict exists.
    pub fn verify_clean(&self) -> Result<CheckReport, SurfaceError> {
        let report = self.check()?;
        if let Some(first_drift) = report.drift.first() {
            return Err(SurfaceError::SurfaceHashDrift {
                path: first_drift.path.clone(),
                expected: first_drift.expected_sha256.clone(),
                actual: first_drift.actual_sha256.clone(),
                guidance: first_drift.guidance.clone(),
            });
        }
        if let Some(first_unowned) = report.unowned.first() {
            return Err(SurfaceError::SurfaceUnownedConflict {
                path: first_unowned.clone(),
                guidance: UNOWNED_GUIDANCE.to_string(),
            });
        }
        Ok(report)
    }
}
