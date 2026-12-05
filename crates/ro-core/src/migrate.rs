//! Deterministic, fail-closed `.gdd/` -> `.ro/` importer (`ro migrate-from-gdd`).
// governs: B-74ab0d91, B-f8c74d39
//!
//! Enforces `SC-0004`:
//! - Closed set of imported top-level `.gdd/` entries:
//!   `areas`, `behaviors`, `goals`, `ideas`, `outcomes`, `plans`, `models.json`, `tests.json`,
//!   `envelope.json`, `envelope.events.jsonl`, `test-inputs.json`, `test-inputs.events.jsonl`,
//!   `certification.json`, `autonomy.json`, `checkpoints.json`, `ledger.json`,
//!   `migration-ledger.json`, `authority.json`
//! - Closed set of deferred `32.1.3` entries (cleanly skipped and listed):
//!   `releases`, `usage`, `prices.json`, `sessions`, `test-runs`, `runs`, `reviews`,
//!   `close-attempts`, `context.json`, `storage.json`, `.certify-last.json`,
//!   `.certify-receipts.json`, `session-todo.md`, `.sessions.lock`
//! - Closed set of OS metadata entries (ignored):
//!   `.DS_Store`, `Thumbs.db`, `desktop.ini`
//! - Fails closed with `migration_source_invalid` on ANY unrecognized top-level entry or
//!   malformed imported record BEFORE writing anything to `.ro/`, and never modifies `.gdd/`.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use ro_authority::verifier::AuthorityVerifier;
use ro_store::atomic::{atomic_write_bytes, atomic_write_json};
use ro_store::plan_md::parse_plan_markdown;
use ro_store::store::{
    BehaviorRecord, BehaviorStatus, EventRecord, GoalRecord, GoalStatus, RoStore,
    STORE_SCHEMA_VERSION,
};
use serde_json::{json, Map, Value};

use crate::clock::Clock;
use crate::error::CoreError;
use crate::types::{
    validate_optional_consequence, AreaRecord, CertificationRecord, CriterionRecord,
    DecisionRecord, DecisionStatus, EvidenceKind, EvidenceRecord, EvidenceVerdict,
    FindingRecord, FindingSeverity, FindingStatus, GoalDetail, IdeaRecord, IdeaStatus,
    LifecycleStatus, MigrationReport, OutcomeRecord, PlanDisposition, PlanRecord, PlanStatus,
    RepoCapabilities,
    RepoConfig, TestRunRecord, WorkItemRecord, WorkItemStatus,
};

const IMPORTED_DIRS: &[&str] = &["areas", "behaviors", "goals", "ideas", "outcomes", "plans"];

const IMPORTED_FILES: &[&str] = &[
    "models.json",
    "tests.json",
    "envelope.json",
    "envelope.events.jsonl",
    "test-inputs.json",
    "test-inputs.events.jsonl",
    "certification.json",
    "autonomy.json",
    "checkpoints.json",
    "ledger.json",
    "migration-ledger.json",
    "authority.json",
];

const DEFERRED_ENTRIES: &[&str] = &[
    "releases",
    "usage",
    "prices.json",
    "sessions",
    "test-runs",
    "runs",
    "reviews",
    "close-attempts",
    "context.json",
    "storage.json",
    ".certify-last.json",
    ".certify-receipts.json",
    "session-todo.md",
    ".sessions.lock",
];

const OS_METADATA_ENTRIES: &[&str] = &[".DS_Store", "Thumbs.db", "desktop.ini"];

/// Deterministic epoch timestamp used when a legacy `.gdd/` record omits `created_at`/`updated_at`
/// or for migration-synthesized metadata (`repo.json`, solo authority baseline) so repeated
/// `ro migrate-from-gdd` runs produce byte-for-byte identical `.ro/` outputs regardless of wall clock.
const MIGRATION_EPOCH_TS: &str = "1970-01-01T00:00:00Z";

struct DeterministicMigrationEpoch;

impl Clock for DeterministicMigrationEpoch {
    fn now_unix_secs(&self) -> u64 {
        0
    }
}

fn is_os_metadata(name: &str) -> bool {
    OS_METADATA_ENTRIES.contains(&name)
}

#[derive(Default)]
struct StagedMigration {
    imported_entries: Vec<String>,
    skipped_deferred: Vec<String>,
    ignored_os_metadata: Vec<String>,
    areas: Vec<AreaRecord>,
    outcomes: Vec<OutcomeRecord>,
    behaviors: Vec<BehaviorRecord>,
    behavior_defects: Vec<(String, Value)>,
    behavior_plumbing: Vec<(String, Value)>,
    defect_behaviors_imported: usize,
    ideas: Vec<IdeaRecord>,
    plans: Vec<(PlanRecord, Option<(String, Vec<u8>)>)>,
    goals: Vec<(GoalRecord, GoalDetail, Vec<EventRecord>)>,
    findings_imported: usize,
    decisions_imported: usize,
    evidence_imported: usize,
    reviews_imported: usize,
    certifications_imported: usize,
    secondary_outcomes_imported: usize,
    superseded_work_items_imported: usize,
    source_changes_imported: usize,
    specifications_imported: usize,
    converted_configs: Vec<String>,
    accounted_legacy_artifacts: Vec<String>,
    passthrough_files: Vec<(String, Vec<u8>)>,
}

/// Imports a legacy `.gdd/` directory into `.ro/` and `ro-index` deterministically without
/// modifying `.gdd/`. Validates all entries and records in memory before creating `.ro/`.
pub fn migrate_from_gdd(
    workspace_root: &Path,
    source_gdd_dir: Option<&Path>,
    _clock: &dyn Clock,
) -> Result<MigrationReport, CoreError> {
    let gdd_dir: PathBuf = match source_gdd_dir {
        Some(p) => p.to_path_buf(),
        None => workspace_root.join(".gdd"),
    };
    let ro_dir = workspace_root.join(".ro");

    if !gdd_dir.is_dir() {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("source .gdd directory does not exist: {}", gdd_dir.display()),
        });
    }
    if ro_dir.exists() {
        return Err(CoreError::MigrationTargetExists {
            detail: format!("target .ro directory already exists: {}", ro_dir.display()),
        });
    }

    let now = MIGRATION_EPOCH_TS.to_string();
    let mut staged = StagedMigration::default();

    // 1. Read and sort top-level entries deterministically.
    let mut top_entries: Vec<(String, PathBuf)> = Vec::new();
    for entry in fs::read_dir(&gdd_dir)? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| CoreError::MigrationSourceInvalid {
                detail: "non-UTF-8 entry name in .gdd/".to_string(),
            })?;
        top_entries.push((name, entry.path()));
    }
    top_entries.sort_by(|a, b| a.0.cmp(&b.0));

    // 2. Partition every top-level entry into the closed sets (fail closed on unrecognized!).
    for (name, path) in &top_entries {
        if is_os_metadata(name) {
            staged.ignored_os_metadata.push(name.clone());
            continue;
        }
        if DEFERRED_ENTRIES.contains(&name.as_str()) {
            staged.skipped_deferred.push(name.clone());
            continue;
        }
        if IMPORTED_DIRS.contains(&name.as_str()) {
            if !path.is_dir() {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("expected directory for .gdd/{name}"),
                });
            }
            staged.imported_entries.push(name.clone());
            continue;
        }
        if IMPORTED_FILES.contains(&name.as_str()) {
            if !path.is_file() {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("expected regular file for .gdd/{name}"),
                });
            }
            staged.imported_entries.push(name.clone());
            continue;
        }
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("unrecognized top-level .gdd/ entry: {name:?}"),
        });
    }

    // 3. Parse and validate ALL imported files in memory before touching `.ro/`.
    // Stage directories first so behaviors are available when staging goals, then files.
    for (name, path) in &top_entries {
        if !staged.imported_entries.contains(name) {
            continue;
        }
        match name.as_str() {
            "areas" => stage_areas(path, &now, &mut staged.areas)?,
            "outcomes" => stage_outcomes(path, &now, &mut staged.outcomes)?,
            "behaviors" => stage_behaviors(path, &now, &mut staged)?,
            "ideas" => stage_ideas(path, &now, &mut staged.ideas)?,
            "plans" => stage_plans(path, &now, &mut staged.plans)?,
            _ => {}
        }
    }
    for (name, path) in &top_entries {
        if !staged.imported_entries.contains(name) {
            continue;
        }
        match name.as_str() {
            "areas" | "outcomes" | "behaviors" | "ideas" | "plans" => {}
            "goals" => stage_goals(path, &now, &mut staged)?,
            "models.json" => {
                let bytes = fs::read(path)?;
                let converted = convert_gdd_models_json(&bytes, path)?;
                staged.converted_configs.push("models.json".to_string());
                staged.passthrough_files.push(("models.json".to_string(), converted));
            }
            "tests.json" => {
                let bytes = fs::read(path)?;
                let (converted, legacy_opt) = convert_gdd_tests_json(&bytes, path)?;
                staged.converted_configs.push("tests.json".to_string());
                staged.passthrough_files.push(("tests.json".to_string(), converted));
                if let Some(legacy_bytes) = legacy_opt {
                    staged
                        .accounted_legacy_artifacts
                        .push("legacy-gdd-tests.json".to_string());
                    staged
                        .passthrough_files
                        .push(("legacy-gdd-tests.json".to_string(), legacy_bytes));
                }
            }
            "certification.json" => {
                let bytes = fs::read(path)?;
                let converted = convert_gdd_certification_json(&bytes, path)?;
                staged.converted_configs.push("certification.json".to_string());
                staged
                    .passthrough_files
                    .push(("certification.json".to_string(), converted));
            }
            "autonomy.json"
            | "checkpoints.json"
            | "ledger.json"
            | "migration-ledger.json"
            | "authority.json" => {
                let bytes = fs::read(path)?;
                let validated = validate_and_format_legacy_json(name, &bytes, path)?;
                staged.accounted_legacy_artifacts.push(name.to_string());
                staged.passthrough_files.push((name.to_string(), validated));
            }
            file_name if file_name.ends_with(".json") => {
                let bytes = fs::read(path)?;
                let _: Value = serde_json::from_slice(&bytes).map_err(|err| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!("malformed JSON in .gdd/{file_name}: {err}"),
                    }
                })?;
                staged.passthrough_files.push((file_name.to_string(), bytes));
            }
            file_name if file_name.ends_with(".jsonl") => {
                let bytes = fs::read(path)?;
                validate_jsonl_bytes(&bytes, file_name)?;
                staged.passthrough_files.push((file_name.to_string(), bytes));
            }
            other => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("unexpected imported entry: {other:?}"),
                });
            }
        }
    }

    // 4. Commit atomically into `.ro/` and `ro-index`.
    let store = RoStore::open(workspace_root)?;
    let repo_name = workspace_root
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("ro-repo")
        .to_string();
    let repo_id = format!(
        "repo-{}",
        repo_name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            })
            .collect::<String>()
    );
    let repo_cfg = RepoConfig {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        repo_id: repo_id.clone(),
        repo_name,
        description: "Migrated from .gdd/ via ro migrate-from-gdd".to_string(),
        default_branch: "main".to_string(),
        capabilities: RepoCapabilities::default(),
        defaults: crate::types::RepoDefaults::default(),
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    atomic_write_json(&ro_dir.join("repo.json"), &repo_cfg)?;

    let epoch_clock = DeterministicMigrationEpoch;
    let verifier =
        AuthorityVerifier::new(&store, &repo_id, ro_dir.join(".solo-placeholder"), &epoch_clock)?;
    verifier.init_solo_baseline()?;

    for area in &staged.areas {
        atomic_write_json(&ro_dir.join("areas").join(format!("{}.json", area.id)), area)?;
    }
    for outcome in &staged.outcomes {
        atomic_write_json(
            &ro_dir.join("outcomes").join(format!("{}.json", outcome.id)),
            outcome,
        )?;
    }
    for idea in &staged.ideas {
        atomic_write_json(&ro_dir.join("ideas").join(format!("{}.json", idea.id)), idea)?;
    }
    for (plan, md_opt) in &staged.plans {
        atomic_write_json(&ro_dir.join("plans").join(format!("{}.json", plan.id)), plan)?;
        if let Some((md_name, md_bytes)) = md_opt {
            atomic_write_bytes(&ro_dir.join("plans").join(md_name), md_bytes)?;
        }
    }
    for behavior in &staged.behaviors {
        store.write_behavior(behavior)?;
    }
    for (behavior_id, defect_meta) in &staged.behavior_defects {
        let rel = format!("behavior-defects/{behavior_id}.json");
        atomic_write_json(&ro_dir.join(&rel), defect_meta)?;
    }
    for (behavior_id, plumbing_meta) in &staged.behavior_plumbing {
        let rel = format!("behavior-plumbing/{behavior_id}.json");
        atomic_write_json(&ro_dir.join(&rel), plumbing_meta)?;
    }
    let mut total_events = 0usize;
    for (goal, detail, events) in &staged.goals {
        store.write_goal(goal)?;
        atomic_write_json(
            &ro_dir.join("goals").join(&goal.goal_id).join("detail.json"),
            detail,
        )?;
        for event in events {
            store.append_event(event)?;
            total_events += 1;
        }
        // A migrated goal with no legacy events still gets an (empty) canonical event log:
        // readers refuse a missing events.jsonl rather than treating it as empty history.
        let events_path = ro_dir.join("goals").join(&goal.goal_id).join("events.jsonl");
        if !events_path.exists() {
            atomic_write_bytes(&events_path, b"")?;
        }
    }
    for (name, bytes) in &staged.passthrough_files {
        atomic_write_bytes(&ro_dir.join(name), bytes)?;
    }

    // Rebuild index cleanly so SQLite WAL reflects all canonical files.
    let _ = store.rebuild_index()?;

    staged.converted_configs.sort();
    staged.accounted_legacy_artifacts.sort();

    Ok(MigrationReport {
        source_dir: gdd_dir.display().to_string(),
        target_dir: ro_dir.display().to_string(),
        imported_entries: staged.imported_entries,
        skipped_deferred: staged.skipped_deferred,
        ignored_os_metadata: staged.ignored_os_metadata,
        areas_imported: staged.areas.len(),
        outcomes_imported: staged.outcomes.len(),
        behaviors_imported: staged.behaviors.len(),
        ideas_imported: staged.ideas.len(),
        plans_imported: staged.plans.len(),
        goals_imported: staged.goals.len(),
        events_imported: total_events,
        findings_imported: staged.findings_imported,
        decisions_imported: staged.decisions_imported,
        evidence_imported: staged.evidence_imported,
        reviews_imported: staged.reviews_imported,
        certifications_imported: staged.certifications_imported,
        secondary_outcomes_imported: staged.secondary_outcomes_imported,
        superseded_work_items_imported: staged.superseded_work_items_imported,
        defect_behaviors_imported: staged.defect_behaviors_imported,
        source_changes_imported: staged.source_changes_imported,
        specifications_imported: staged.specifications_imported,
        converted_configs: staged.converted_configs,
        accounted_legacy_artifacts: staged.accounted_legacy_artifacts,
    })
}

fn validate_jsonl_bytes(bytes: &[u8], file_name: &str) -> Result<(), CoreError> {
    let text = std::str::from_utf8(bytes).map_err(|err| CoreError::MigrationSourceInvalid {
        detail: format!("invalid UTF-8 in .gdd/{file_name}: {err}"),
    })?;
    for (idx, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let _: Value = serde_json::from_str(line).map_err(|err| {
            CoreError::MigrationSourceInvalid {
                detail: format!(
                    "malformed JSONL in .gdd/{file_name} line {}: {err}",
                    idx + 1
                ),
            }
        })?;
    }
    Ok(())
}

fn sorted_dir_entries(dir: &Path) -> Result<Vec<(String, PathBuf)>, CoreError> {
    let mut items = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| CoreError::MigrationSourceInvalid {
                detail: format!("non-UTF-8 file name in {}", dir.display()),
            })?;
        if is_os_metadata(&name) {
            continue;
        }
        items.push((name, entry.path()));
    }
    items.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(items)
}

fn read_json_object(path: &Path) -> Result<serde_json::Map<String, Value>, CoreError> {
    let bytes = fs::read(path)?;
    let val: Value = serde_json::from_slice(&bytes).map_err(|err| {
        CoreError::MigrationSourceInvalid {
            detail: format!("malformed JSON in {}: {err}", path.display()),
        }
    })?;
    val.as_object().cloned().ok_or_else(|| {
        CoreError::MigrationSourceInvalid {
            detail: format!("expected JSON object in {}", path.display()),
        }
    })
}

fn req_str(obj: &serde_json::Map<String, Value>, key: &str, path: &Path) -> Result<String, CoreError> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!("missing or empty string field {key:?} in {}", path.display()),
        })
}

fn opt_str(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key).and_then(Value::as_str).map(str::to_string)
}

fn opt_str_strict(
    obj: &serde_json::Map<String, Value>,
    key: &str,
    path: &Path,
) -> Result<Option<String>, CoreError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(CoreError::MigrationSourceInvalid {
            detail: format!("expected string for field {key:?} in {}", path.display()),
        }),
    }
}

fn str_vec(obj: &serde_json::Map<String, Value>, key: &str) -> Vec<String> {
    obj.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn parse_lifecycle_status(
    raw: Option<&str>,
    path: &Path,
) -> Result<LifecycleStatus, CoreError> {
    match raw {
        None | Some("proposed") => Ok(LifecycleStatus::Proposed),
        Some("confirmed") => Ok(LifecycleStatus::Confirmed),
        Some("retired") => Ok(LifecycleStatus::Retired),
        Some(other) => Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "unrecognized lifecycle status {other:?} in {}; expected proposed, confirmed, or retired",
                path.display()
            ),
        }),
    }
}

fn stage_areas(dir: &Path, now: &str, out: &mut Vec<AreaRecord>) -> Result<(), CoreError> {
    for (name, path) in sorted_dir_entries(dir)? {
        if is_os_metadata(&name) {
            continue;
        }
        if !name.ends_with(".json") {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("unrecognized non-json area entry {name:?} in {}", dir.display()),
            });
        }
        let obj = read_json_object(&path)?;
        let id = req_str(&obj, "id", &path)?;
        let area_name = req_str(&obj, "name", &path)?;
        let status = parse_lifecycle_status(opt_str_strict(&obj, "status", &path)?.as_deref(), &path)?;
        let rec = AreaRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id,
            name: area_name,
            description: opt_str(&obj, "description").unwrap_or_default(),
            status,
            created_at: opt_str(&obj, "created_at").unwrap_or_else(|| now.to_string()),
            updated_at: opt_str(&obj, "updated_at").unwrap_or_else(|| now.to_string()),
        };
        rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
            detail: format!("invalid area in {}: {err}", path.display()),
        })?;
        out.push(rec);
    }
    Ok(())
}

fn stage_outcomes(dir: &Path, now: &str, out: &mut Vec<OutcomeRecord>) -> Result<(), CoreError> {
    for (name, path) in sorted_dir_entries(dir)? {
        if is_os_metadata(&name) {
            continue;
        }
        if !name.ends_with(".json") {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "unrecognized non-json outcome entry {name:?} in {}",
                    dir.display()
                ),
            });
        }
        let obj = read_json_object(&path)?;
        let id = req_str(&obj, "id", &path)?;
        let statement = req_str(&obj, "statement", &path)?;
        let status = parse_lifecycle_status(opt_str_strict(&obj, "status", &path)?.as_deref(), &path)?;
        let rec = OutcomeRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id,
            statement,
            area_id: opt_str(&obj, "area_id"),
            status,
            version: obj.get("version").and_then(Value::as_u64).map(|v| v as u32),
            success_metrics: str_vec(&obj, "success_metrics"),
            created_at: opt_str(&obj, "created_at").unwrap_or_else(|| now.to_string()),
            updated_at: opt_str(&obj, "updated_at").unwrap_or_else(|| now.to_string()),
        };
        rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
            detail: format!("invalid outcome in {}: {err}", path.display()),
        })?;
        out.push(rec);
    }
    Ok(())
}

fn stage_behaviors(dir: &Path, now: &str, staged: &mut StagedMigration) -> Result<(), CoreError> {
    for (name, path) in sorted_dir_entries(dir)? {
        if is_os_metadata(&name) {
            continue;
        }
        if name == "verifications.jsonl" {
            let bytes = fs::read(&path)?;
            validate_jsonl_bytes(&bytes, "behaviors/verifications.jsonl")?;
            staged
                .passthrough_files
                .push(("behaviors/verifications.jsonl".to_string(), bytes));
            staged
                .accounted_legacy_artifacts
                .push("behaviors/verifications.jsonl".to_string());
            continue;
        }
        if !name.ends_with(".json") {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "unrecognized non-json behavior entry {name:?} in {}",
                    dir.display()
                ),
            });
        }
        let obj = read_json_object(&path)?;
        let id = req_str(&obj, "id", &path)?;
        let statement = req_str(&obj, "statement", &path)?;
        let supports_vec = parse_strict_supports(&obj, &path, &id)?;
        let mut plumbing_protects: Option<String> = None;
        if let Some(plumbing_val) = obj.get("plumbing") {
            match plumbing_val {
                Value::Null => {}
                Value::Object(plumbing_obj) => {
                    let protects = req_str(plumbing_obj, "protects", &path)?;
                    let _reason = req_str(plumbing_obj, "reason", &path)?;
                    plumbing_protects = Some(protects);
                    staged.behavior_plumbing.push((
                        id.clone(),
                        json!({
                            "schema_version": STORE_SCHEMA_VERSION,
                            "behavior_id": id,
                            "plumbing": plumbing_val,
                        }),
                    ));
                    staged
                        .accounted_legacy_artifacts
                        .push(format!("behavior-plumbing/{id}.json"));
                }
                _ => {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "behavior {id:?} in {} has non-object plumbing field",
                            path.display()
                        ),
                    });
                }
            }
        }
        let explicit_outcome = opt_str_strict(&obj, "outcome_id", &path)?
            .filter(|s| !s.trim().is_empty());
        let outcome_id = explicit_outcome
            .clone()
            .or_else(|| supports_vec.first().cloned())
            .or(plumbing_protects)
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!(
                    "behavior {id:?} in {} is missing required outcome_id / supports / plumbing.protects link",
                    path.display()
                ),
            })?;
        let mut merged_supports = Vec::with_capacity(1 + supports_vec.len());
        let mut seen_supports = BTreeSet::new();
        if seen_supports.insert(outcome_id.clone()) {
            merged_supports.push(outcome_id.clone());
        }
        for s in supports_vec {
            if seen_supports.insert(s.clone()) {
                merged_supports.push(s);
            }
        }
        let supports = if merged_supports.len() > 1 {
            merged_supports
        } else {
            Vec::new()
        };
        let mut status = match opt_str_strict(&obj, "status", &path)?.as_deref() {
            None | Some("active") => BehaviorStatus::Active,
            Some("retired") => BehaviorStatus::Retired,
            Some("defect") => BehaviorStatus::Defect,
            Some(other) => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "unrecognized behavior status {other:?} in {}; expected active, retired, or defect",
                        path.display()
                    ),
                });
            }
        };
        if let Some(defect_val) = obj.get("defect") {
            match defect_val {
                Value::Null => {}
                Value::Object(defect_obj) => {
                    let report = defect_obj
                        .get("report")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| CoreError::MigrationSourceInvalid {
                            detail: format!(
                                "behavior {id:?} defect metadata in {} requires non-empty 'report'",
                                path.display()
                            ),
                        })?;
                    let _ = report;
                    if status == BehaviorStatus::Active {
                        status = BehaviorStatus::Defect;
                    }
                    staged.behavior_defects.push((
                        id.clone(),
                        json!({
                            "schema_version": STORE_SCHEMA_VERSION,
                            "behavior_id": id,
                            "defect": defect_val,
                        }),
                    ));
                    staged
                        .accounted_legacy_artifacts
                        .push(format!("behavior-defects/{id}.json"));
                }
                _ => {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "behavior {id:?} in {} has non-object defect field",
                            path.display()
                        ),
                    });
                }
            }
        }
        if status == BehaviorStatus::Defect {
            staged.defect_behaviors_imported += 1;
        }
        let raw_applies_to = str_vec(&obj, "applies_to");
        let mut applies_to = Vec::with_capacity(raw_applies_to.len());
        for pat in &raw_applies_to {
            crate::traceability::validate_applies_to_pattern(pat).map_err(|err| {
                CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "behavior {id:?} in {} has invalid applies_to pattern {pat:?}: {err}",
                        path.display()
                    ),
                }
            })?;
            applies_to.push(pat.trim().to_string());
        }
        let rec = BehaviorRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            behavior_id: id,
            outcome_id,
            supports,
            statement,
            status,
            applies_to,
            last_acknowledged: None,
            created_at: opt_str(&obj, "created_at").unwrap_or_else(|| now.to_string()),
            updated_at: opt_str(&obj, "updated_at").unwrap_or_else(|| now.to_string()),
        };
        rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
            detail: format!("invalid behavior in {}: {err}", path.display()),
        })?;
        staged.behaviors.push(rec);
    }
    Ok(())
}

fn parse_strict_supports(
    obj: &Map<String, Value>,
    path: &Path,
    behavior_id: &str,
) -> Result<Vec<String>, CoreError> {
    let Some(val) = obj.get("supports") else {
        return Ok(Vec::new());
    };
    if val.is_null() {
        return Ok(Vec::new());
    }
    let arr = val.as_array().ok_or_else(|| CoreError::MigrationSourceInvalid {
        detail: format!(
            "behavior {behavior_id:?} supports in {} must be an array of outcome IDs",
            path.display()
        ),
    })?;
    let mut out = Vec::with_capacity(arr.len());
    let mut seen = BTreeSet::new();
    for item in arr {
        let s = item
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!(
                    "behavior {behavior_id:?} supports in {} contains non-string or empty outcome ID",
                    path.display()
                ),
            })?;
        if !seen.insert(s.to_string()) {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "behavior {behavior_id:?} supports in {} contains duplicate outcome ID {s:?}",
                    path.display()
                ),
            });
        }
        out.push(s.to_string());
    }
    Ok(out)
}

fn stage_ideas(dir: &Path, now: &str, out: &mut Vec<IdeaRecord>) -> Result<(), CoreError> {
    for (name, path) in sorted_dir_entries(dir)? {
        if is_os_metadata(&name) {
            continue;
        }
        let idea_path = if path.is_dir() {
            let candidate = path.join("idea.json");
            if !candidate.is_file() {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("missing idea.json in legacy idea directory {name:?}"),
                });
            }
            candidate
        } else if name.ends_with(".json") {
            path
        } else {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("unrecognized non-json idea entry {name:?} in {}", dir.display()),
            });
        };
        let obj = read_json_object(&idea_path)?;
        let id = req_str(&obj, "id", &idea_path)?;
        let title = opt_str(&obj, "title")
            .or_else(|| opt_str(&obj, "summary"))
            .unwrap_or_else(|| id.clone());
        let status = match opt_str_strict(&obj, "status", &idea_path)?.as_deref() {
            None | Some("active") | Some("open") | Some("captured") => IdeaStatus::Active,
            Some("parked") => IdeaStatus::Parked,
            Some("discarded") => IdeaStatus::Discarded,
            Some("promoted") => IdeaStatus::Promoted,
            Some(other) => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "unrecognized idea status {other:?} in {}; expected active, open, captured, parked, discarded, or promoted",
                        idea_path.display()
                    ),
                });
            }
        };
        let rec = IdeaRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id,
            title,
            description: opt_str(&obj, "description")
                .or_else(|| opt_str(&obj, "need"))
                .unwrap_or_default(),
            status,
            tags: str_vec(&obj, "tags"),
            revision: obj
                .get("revision")
                .and_then(|v| v.as_u64())
                .and_then(|n| u32::try_from(n).ok())
                .unwrap_or(1),
            need: opt_str(&obj, "need").unwrap_or_default(),
            assumptions: Vec::new(),
            open_questions: Vec::new(),
            constraints: str_vec(&obj, "constraints"),
            solution_options: Vec::new(),
            desired_outcomes: str_vec(&obj, "desired_outcomes"),
            outcome_ids: str_vec(&obj, "outcome_ids"),
            evaluations: Vec::new(),
            plan_ids: str_vec(&obj, "plan_ids"),
            goal_ids: str_vec(&obj, "goal_ids"),
            former_ids: str_vec(&obj, "former_ids"),
            park_reason: None,
            discard_reason: None,
            reopen_reason: None,
            next_sequences: BTreeMap::new(),
            created_at: opt_str(&obj, "created_at").unwrap_or_else(|| now.to_string()),
            updated_at: opt_str(&obj, "updated_at").unwrap_or_else(|| now.to_string()),
        };
        rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
            detail: format!("invalid idea in {}: {err}", idea_path.display()),
        })?;
        out.push(rec);
    }
    Ok(())
}

fn extract_plan_goal_callout(text: &str) -> Option<String> {
    for raw in text.lines() {
        let trimmed = raw.trim();
        if trimmed.starts_with("## ") {
            break;
        }
        let Some(rest) = trimmed.strip_prefix('>') else {
            continue;
        };
        let rest = rest.trim_start();
        let Some((key, val)) = rest.split_once(':') else {
            continue;
        };
        if key.trim().eq_ignore_ascii_case("goal") {
            let cleaned = val.trim().trim_matches('`').trim();
            if !cleaned.is_empty()
                && cleaned != "-"
                && cleaned != "—"
                && !cleaned.eq_ignore_ascii_case("none")
            {
                return Some(cleaned.to_string());
            }
            return None;
        }
    }
    None
}

fn stage_plans(
    dir: &Path,
    now: &str,
    out: &mut Vec<(PlanRecord, Option<(String, Vec<u8>)>)>,
) -> Result<(), CoreError> {
    for (name, path) in sorted_dir_entries(dir)? {
        if path.is_dir() {
            continue;
        }
        if name.ends_with(".md") {
            let bytes = fs::read(&path)?;
            let text = std::str::from_utf8(&bytes).map_err(|err| {
                CoreError::MigrationSourceInvalid {
                    detail: format!("invalid UTF-8 in plan {}: {err}", path.display()),
                }
            })?;
            let id = name.trim_end_matches(".md").to_string();
            let fallback_title = || {
                text.lines()
                    .find(|l| l.starts_with("# "))
                    .map(|l| l.trim_start_matches("# ").trim().to_string())
                    .unwrap_or_else(|| id.clone())
            };
            let (title, status, disposition, idea_id, resolves, preserves, retires, goal_id) =
                match parse_plan_markdown(text) {
                    Ok(parsed) => {
                        let status = match parsed
                            .status
                            .as_deref()
                            .map(|s| s.trim().to_ascii_lowercase())
                            .as_deref()
                        {
                            Some("converted") | Some("closed") => PlanStatus::Closed,
                            Some("planning") | Some("specifying") | Some("draft") => {
                                PlanStatus::Draft
                            }
                            Some("approved") | None => PlanStatus::Approved,
                            Some(other) => {
                                return Err(CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "unrecognized plan status {other:?} in {}",
                                        path.display()
                                    ),
                                });
                            }
                        };
                        let disposition = match parsed
                            .disposition
                            .as_deref()
                            .map(|s| s.trim().to_ascii_lowercase())
                            .as_deref()
                        {
                            Some("dropped") => Some(PlanDisposition::Dropped),
                            Some("parked") => Some(PlanDisposition::Parked),
                            None => None,
                            Some(other) => {
                                return Err(CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "unrecognized plan disposition {other:?} in {}",
                                        path.display()
                                    ),
                                });
                            }
                        };
                        let title = if parsed.title.trim().is_empty() {
                            fallback_title()
                        } else {
                            parsed.title
                        };
                        (
                            title,
                            status,
                            disposition,
                            parsed.idea_id,
                            parsed.resolves,
                            parsed.preserves,
                            parsed.retires,
                            extract_plan_goal_callout(text),
                        )
                    }
                    Err(_) => (
                        fallback_title(),
                        PlanStatus::Approved,
                        None,
                        None,
                        Vec::new(),
                        Vec::new(),
                        Vec::new(),
                        None,
                    ),
                };
            let rec = PlanRecord {
                schema_version: STORE_SCHEMA_VERSION.to_string(),
                id: id.clone(),
                title,
                idea_id,
                status,
                summary: format!("Imported legacy plan {name}"),
                markdown_path: Some(format!(".ro/plans/{name}")),
                resolves,
                preserves,
                retires,
                disposition,
                drop_reason: None,
                v1_digest: None,
                approved_v1_digest: None,
                approved_by: None,
                approval_receipt_id: None,
                approved_at: None,
                slices: BTreeMap::new(),
                goal_id,
                legacy_ready_grants: Vec::new(),
                created_at: now.to_string(),
                updated_at: now.to_string(),
            };
            rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
                detail: format!("invalid plan in {}: {err}", path.display()),
            })?;
            out.push((rec, Some((name, bytes))));
        } else if name.ends_with(".json") {
            let obj = read_json_object(&path)?;
            let id = opt_str(&obj, "id").unwrap_or_else(|| name.trim_end_matches(".json").to_string());
            let title = opt_str(&obj, "title").unwrap_or_else(|| id.clone());
            let status = match opt_str_strict(&obj, "status", &path)?.as_deref() {
                None | Some("approved") => PlanStatus::Approved,
                Some("draft") => PlanStatus::Draft,
                Some("closed") => PlanStatus::Closed,
                Some(other) => {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "unrecognized plan status {other:?} in {}; expected draft, approved, or closed",
                            path.display()
                        ),
                    });
                }
            };
            let rec = PlanRecord {
                schema_version: STORE_SCHEMA_VERSION.to_string(),
                id,
                title,
                idea_id: opt_str(&obj, "idea_id"),
                status,
                summary: opt_str(&obj, "summary").unwrap_or_default(),
                markdown_path: None,
                resolves: Vec::new(),
                preserves: Vec::new(),
                retires: Vec::new(),
                disposition: None,
                drop_reason: None,
                v1_digest: None,
                approved_v1_digest: None,
                approved_by: None,
                approval_receipt_id: None,
                approved_at: None,
                slices: BTreeMap::new(),
                goal_id: None,
                legacy_ready_grants: Vec::new(),
                created_at: opt_str(&obj, "created_at").unwrap_or_else(|| now.to_string()),
                updated_at: opt_str(&obj, "updated_at").unwrap_or_else(|| now.to_string()),
            };
            rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
                detail: format!("invalid plan in {}: {err}", path.display()),
            })?;
            out.push((rec, None));
        }
    }
    Ok(())
}

fn parse_legacy_goal_status(raw: &str, path: &Path) -> Result<GoalStatus, CoreError> {
    match raw {
        "active" => Ok(GoalStatus::Active),
        "paused" => Ok(GoalStatus::Paused),
        "blocked" => Ok(GoalStatus::Blocked),
        "awaiting_human" => Ok(GoalStatus::AwaitingHuman),
        "satisfied" => Ok(GoalStatus::Satisfied),
        "accepted" | "closed" => Ok(GoalStatus::Accepted),
        "cancelled" => Ok(GoalStatus::Cancelled),
        other => Err(CoreError::MigrationSourceInvalid {
            detail: format!("unrecognized goal status {other:?} in {}", path.display()),
        }),
    }
}

fn stage_goals(dir: &Path, now: &str, staged: &mut StagedMigration) -> Result<(), CoreError> {
    for (goal_dir_name, goal_dir) in sorted_dir_entries(dir)? {
        if !goal_dir.is_dir() {
            continue;
        }
        let graph_path = goal_dir.join("graph.json");
        if !graph_path.is_file() {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("missing graph.json in legacy goal directory {goal_dir_name:?}"),
            });
        }
        let graph = read_json_object(&graph_path)?;
        let goal_id = opt_str(&graph, "goal_id").unwrap_or_else(|| goal_dir_name.clone());
        let nodes = graph
            .get("nodes")
            .and_then(Value::as_array)
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!("missing nodes array in {}", graph_path.display()),
            })?;

        let mut title = goal_id.clone();
        let mut status = GoalStatus::Active;
        let mut goal_json_status: Option<GoalStatus> = None;
        let mut outcome_id = String::new();
        let mut defect_behavior_id: Option<String> = None;
        let mut created_at = now.to_string();
        let mut updated_at = now.to_string();
        let mut detail = GoalDetail::new(&goal_id);
        detail.migrated_from_gdd = true;

        // Read GDD 32.1.3 goal.json when present for canonical `status`, `outcomes: ["O-..."]`, `authority`, and `origin`.
        let goal_json_path = goal_dir.join("goal.json");
        if goal_json_path.is_file() {
            let goal_meta = read_json_object(&goal_json_path)?;
            if let Some(raw_status) = opt_str_strict(&goal_meta, "status", &goal_json_path)? {
                goal_json_status = Some(parse_legacy_goal_status(&raw_status, &goal_json_path)?);
            }
            if let Some(auth_val) = goal_meta.get("authority") {
                match auth_val {
                    Value::Null => {}
                    Value::Object(_) => detail.authority = Some(auth_val.clone()),
                    _ => {
                        return Err(CoreError::MigrationSourceInvalid {
                            detail: format!(
                                "non-object authority field in {}",
                                goal_json_path.display()
                            ),
                        });
                    }
                }
            }
            if let Some(outcomes_val) = goal_meta.get("outcomes") {
                let arr = outcomes_val.as_array().ok_or_else(|| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "non-array outcomes field in {}",
                            goal_json_path.display()
                        ),
                    }
                })?;
                if arr.is_empty() {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "empty outcomes array in {}",
                            goal_json_path.display()
                        ),
                    });
                }
                let mut seen_sec = BTreeSet::new();
                for (idx, item) in arr.iter().enumerate() {
                    let s = item
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| CoreError::MigrationSourceInvalid {
                            detail: format!(
                                "invalid outcomes[{idx}] in {}",
                                goal_json_path.display()
                            ),
                        })?;
                    if outcome_id.is_empty() {
                        outcome_id = s.to_string();
                    } else if s != outcome_id && seen_sec.insert(s.to_string()) {
                        detail.secondary_outcomes.push(s.to_string());
                        staged.secondary_outcomes_imported += 1;
                    }
                }
            } else if let Some(oid) = opt_str_strict(&goal_meta, "outcome_id", &goal_json_path)? {
                outcome_id = oid;
            }

            if let Some(origin) = goal_meta.get("origin").and_then(Value::as_object) {
                defect_behavior_id = opt_str(origin, "defect_behavior_id");
            }
        }

        for node_val in nodes {
            let Some(node) = node_val.as_object() else {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("non-object node in {}", graph_path.display()),
                });
            };
            let ntype = opt_str_strict(node, "type", &graph_path)?.ok_or_else(|| {
                CoreError::MigrationSourceInvalid {
                    detail: format!("graph node missing type in {}", graph_path.display()),
                }
            })?;
            match ntype.as_str() {
                "goal" => {
                    title = opt_str(node, "title").unwrap_or_else(|| goal_id.clone());
                    status = match opt_str_strict(node, "status", &graph_path)? {
                        None => GoalStatus::Active,
                        Some(raw) => parse_legacy_goal_status(&raw, &graph_path)?,
                    };
                    if outcome_id.is_empty() {
                        if let Some(attrs) = node.get("attributes").and_then(Value::as_object) {
                            if let Some(oid) = opt_str(attrs, "outcome_id") {
                                outcome_id = oid;
                            }
                        }
                    }
                    created_at = opt_str(node, "created_at").unwrap_or_else(|| now.to_string());
                    updated_at = opt_str(node, "updated_at").unwrap_or_else(|| now.to_string());
                }
                "success_criterion" => {
                    let cid = opt_str(node, "id").unwrap_or_else(|| detail.next_id("SC"));
                    let stmt = node
                        .get("attributes")
                        .and_then(Value::as_object)
                        .and_then(|a| opt_str(a, "statement"))
                        .or_else(|| opt_str(node, "title"))
                        .unwrap_or_default();
                    let satisfied = match opt_str_strict(node, "status", &graph_path)?.as_deref() {
                        Some("satisfied" | "done" | "passed" | "verified") => true,
                        None
                        | Some(
                            "pending" | "active" | "proposed" | "ready" | "failed" | "blocked"
                            | "invalidated" | "superseded" | "rejected",
                        ) => false,
                        Some(other) => {
                            return Err(CoreError::MigrationSourceInvalid {
                                detail: format!(
                                    "unrecognized success_criterion status {other:?} in {}",
                                    graph_path.display()
                                ),
                            });
                        }
                    };
                    detail.criteria.push(CriterionRecord {
                        id: cid,
                        statement: stmt,
                        satisfied,
                    });
                }
                "constraint" => {
                    let cstatus = opt_str_strict(node, "status", &graph_path)?;
                    let attrs = node.get("attributes").and_then(Value::as_object);
                    let stmt = opt_str(node, "title")
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| {
                            attrs
                                .and_then(|a| opt_str(a, "statement"))
                                .filter(|s| !s.trim().is_empty())
                        })
                        .ok_or_else(|| CoreError::MigrationSourceInvalid {
                            detail: format!(
                                "constraint node missing title/statement in {}",
                                graph_path.display()
                            ),
                        })?;
                    if !matches!(
                        cstatus.as_deref(),
                        Some("superseded" | "retired" | "rejected")
                    ) {
                        detail.constraints.push(stmt);
                    }
                    detail.constraint_details.push(node_val.clone());
                }
                "work_item" => {
                    let wid = opt_str(node, "id").unwrap_or_else(|| detail.next_id("WORK"));
                    let wtitle = opt_str(node, "title").unwrap_or_else(|| wid.clone());
                    let attrs = node.get("attributes").and_then(Value::as_object);
                    let wstatus = match opt_str_strict(node, "status", &graph_path)?.as_deref() {
                        None | Some("ready") | Some("pending") | Some("proposed") => {
                            WorkItemStatus::Ready
                        }
                        Some("active") | Some("in_progress") => WorkItemStatus::Active,
                        Some("done") | Some("verified") => WorkItemStatus::Done,
                        Some("waived") => WorkItemStatus::Waived,
                        Some("blocked") | Some("invalidated") => WorkItemStatus::Blocked,
                        Some("superseded") => {
                            staged.superseded_work_items_imported += 1;
                            WorkItemStatus::Superseded
                        }
                        Some("failed") => WorkItemStatus::Failed,
                        Some(other) => {
                            return Err(CoreError::MigrationSourceInvalid {
                                detail: format!(
                                    "unrecognized work_item status {other:?} in {}",
                                    graph_path.display()
                                ),
                            });
                        }
                    };
                    detail.work_items.push(WorkItemRecord {
                        id: wid,
                        title: wtitle,
                        kind: attrs
                            .and_then(|a| opt_str(a, "kind"))
                            .unwrap_or_else(|| "engineering".to_string()),
                        capability: attrs
                            .and_then(|a| opt_str(a, "capability"))
                            .unwrap_or_else(|| "implement".to_string()),
                        status: wstatus,
                        paths: attrs.map(|a| str_vec(a, "paths")).unwrap_or_default(),
                        changed_paths: attrs
                            .map(|a| str_vec(a, "changed_paths"))
                            .unwrap_or_default(),
                        claim: attrs.and_then(|a| opt_str(a, "claim")),
                        block_reason: None,
                        fail_reason: None,
                        retry_count: 0,
                        retry_limit: crate::types::DEFAULT_WORK_RETRY_LIMIT,
                        superseded_by: None,
                        created_at: opt_str(node, "created_at").unwrap_or_else(|| now.to_string()),
                        updated_at: opt_str(node, "updated_at").unwrap_or_else(|| now.to_string()),
                    });
                }
                "finding" => {
                    let finding = parse_legacy_finding_node(node, &mut detail, now, &graph_path)?;
                    detail.findings.push(finding);
                    staged.findings_imported += 1;
                }
                "decision" => {
                    let decision = parse_legacy_decision_node(node, &mut detail, now, &graph_path)?;
                    detail.decisions.push(decision);
                    staged.decisions_imported += 1;
                }
                "evidence" => {
                    let (ev, cert_opt, run_opt) =
                        parse_legacy_evidence_node(node, &goal_id, &mut detail, now, &graph_path)?;
                    detail.evidence.push(ev);
                    staged.evidence_imported += 1;
                    if let Some(cert) = cert_opt {
                        detail.certification = Some(cert);
                        detail.certification_rounds += 1;
                        staged.certifications_imported += 1;
                    }
                    if let Some(run_rec) = run_opt {
                        detail.test_runs.push(run_rec);
                    }
                }
                "review" => {
                    detail.reviews.push(node_val.clone());
                    detail.review_rounds += 1;
                    staged.reviews_imported += 1;
                }
                "source_change" => {
                    detail.source_changes.push(node_val.clone());
                    staged.source_changes_imported += 1;
                }
                "specification" => {
                    detail.specifications.push(node_val.clone());
                    staged.specifications_imported += 1;
                }
                other => {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "unrecognized graph node type {other:?} in {}",
                            graph_path.display()
                        ),
                    });
                }
            }
        }

        if let Some(canonical_status) = goal_json_status {
            status = canonical_status;
        }

        if let Some(seqs) = graph.get("next_sequences").and_then(Value::as_object) {
            let mut next_sequences = BTreeMap::new();
            for (k, v) in seqs {
                if let Some(n) = v.as_u64() {
                    next_sequences.insert(k.clone(), n);
                }
            }
            if !next_sequences.is_empty() {
                detail.next_sequences = next_sequences;
            }
        }

        if outcome_id.is_empty() {
            if let Some(ref bid) = defect_behavior_id {
                if let Some(beh) = staged.behaviors.iter().find(|b| b.behavior_id == *bid) {
                    if !beh.outcome_id.trim().is_empty() {
                        outcome_id = beh.outcome_id.clone();
                    }
                }
            }
        }
        if outcome_id.is_empty()
            && !(status == GoalStatus::Cancelled && defect_behavior_id.is_some())
        {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "goal {goal_id:?} in {} is missing an outcome link (goal.json outcomes[] or graph attributes.outcome_id)",
                    goal_dir.display()
                ),
            });
        }

        let goal_rec = GoalRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            goal_id: goal_id.clone(),
            title,
            status,
            outcome_id,
            provenance: None,
            created_at,
            updated_at,
        };
        goal_rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
            detail: format!("invalid goal in {}: {err}", graph_path.display()),
        })?;

        // Stage legacy events.jsonl if present
        let mut events = Vec::new();
        let events_path = goal_dir.join("events.jsonl");
        if events_path.is_file() {
            let raw = fs::read_to_string(&events_path)?;
            for (idx, line) in raw.lines().enumerate() {
                if line.trim().is_empty() {
                    continue;
                }
                let val: Value = serde_json::from_str(line).map_err(|err| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "malformed event in {} line {}: {err}",
                            events_path.display(),
                            idx + 1
                        ),
                    }
                })?;
                let obj = val.as_object().ok_or_else(|| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!("non-object event in {}", events_path.display()),
                    }
                })?;
                let raw_evt_id = opt_str(obj, "event_id")
                    .or_else(|| opt_str(obj, "id"))
                    .unwrap_or_else(|| format!("EVT-{:06}", idx + 1));
                // Scope event_id per goal so SQLite PRIMARY KEY (event_id) never collides across goals
                let event_id = format!("{goal_id}-{raw_evt_id}");
                let event_type = opt_str(obj, "event_type")
                    .or_else(|| opt_str(obj, "type"))
                    .unwrap_or_else(|| "legacy.event".to_string());
                let evt = EventRecord {
                    schema_version: STORE_SCHEMA_VERSION.to_string(),
                    event_id,
                    goal_id: goal_id.clone(),
                    event_type,
                    actor: opt_str(obj, "actor").unwrap_or_else(|| "legacy".to_string()),
                    timestamp: opt_str(obj, "timestamp").unwrap_or_else(|| now.to_string()),
                    payload: obj.get("payload").cloned().unwrap_or(Value::Null),
                };
                evt.validate().map_err(|err| CoreError::MigrationSourceInvalid {
                    detail: format!("invalid event in {}: {err}", events_path.display()),
                })?;
                events.push(evt);
            }
        }

        staged.goals.push((goal_rec, detail, events));
    }
    Ok(())
}

fn convert_gdd_models_json(bytes: &[u8], path: &Path) -> Result<Vec<u8>, CoreError> {
    const CLOSED_ROLES: &[&str] = &["tasker", "coder", "planner", "advisor", "certifier"];
    let val: Value = serde_json::from_slice(bytes).map_err(|err| {
        CoreError::MigrationSourceInvalid {
            detail: format!("malformed JSON in {}: {err}", path.display()),
        }
    })?;
    let obj = val.as_object().ok_or_else(|| {
        CoreError::MigrationSourceInvalid {
            detail: format!("expected JSON object in {}", path.display()),
        }
    })?;
    if let Some(sv) = opt_str_strict(obj, "schema_version", path)? {
        if sv != "1.0" {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("unsupported models.json schema_version {sv:?}"),
            });
        }
    }

    let path_label = path.display().to_string();
    let (providers_map, providers_out) = if let Some(prov_val) = obj.get("providers") {
        let parsed = validate_models_providers_value(prov_val, &path_label)?;
        let out_map = prov_val.as_object().cloned().unwrap_or_default();
        (parsed, out_map)
    } else {
        (BTreeMap::new(), Map::new())
    };

    let mut role_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut rungs_out: Vec<Value> = Vec::new();

    if let Some(rungs_val) = obj.get("rungs") {
        let arr = rungs_val.as_array().ok_or_else(|| {
            CoreError::MigrationSourceInvalid {
                detail: format!("models.json rungs must be an array in {}", path.display()),
            }
        })?;
        for rung_val in arr {
            let r_obj = rung_val.as_object().ok_or_else(|| {
                CoreError::MigrationSourceInvalid {
                    detail: format!("non-object rung in {}", path.display()),
                }
            })?;
            let role = req_str(r_obj, "role", path)?;
            if !CLOSED_ROLES.contains(&role.as_str()) {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("unrecognized role {role:?} in {}", path.display()),
                });
            }
            let harness = opt_str_strict(r_obj, "harness", path)?
                .unwrap_or_else(|| "acp".to_string());
            validate_closed_harness(&harness, path)?;
            let proto = opt_str_strict(r_obj, "protocol", path)?;
            if let Some(ref p) = proto {
                if !matches!(p.as_str(), "exec" | "acp-v1") {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!("unrecognized protocol {p:?} in {}", path.display()),
                    });
                }
            }
            let effective_proto = proto.as_deref().unwrap_or("exec");
            if let Some(bt) = opt_str_strict(r_obj, "brief_transport", path)? {
                let valid = match (bt.as_str(), effective_proto) {
                    ("stdin" | "file" | "env", "exec") => true,
                    ("acp", "acp-v1") => true,
                    ("stdin" | "file" | "env", "acp-v1") | ("acp", "exec") => false,
                    (other, _) => {
                        return Err(CoreError::MigrationSourceInvalid {
                            detail: format!(
                                "unrecognized brief_transport {other:?} in {}",
                                path.display()
                            ),
                        });
                    }
                };
                if !valid {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "brief_transport {bt:?} is incompatible with protocol {effective_proto:?} in {}",
                            path.display()
                        ),
                    });
                }
            }
            let _ = opt_str_strict(r_obj, "id", path)?;
            if let Some(ref model_str) = opt_str_strict(r_obj, "model", path)? {
                validate_model_name(model_str, &path_label)?;
            }
            let _ = opt_str_strict(r_obj, "reasoning", path)?;
            let ep_opt = opt_str_strict(r_obj, "endpoint", path)?;
            let env_opt = opt_str_strict(r_obj, "api_key_env", path)?;
            if let Some(ref env_name) = env_opt {
                validate_api_key_env(env_name, path)?;
            }
            if let Some(ref ep) = ep_opt {
                validate_ro_endpoint_url(ep, env_opt.is_some(), path)?;
            }
            if let Some(cmd_val) = r_obj.get("command") {
                let _ = parse_non_empty_string_array(cmd_val, "command", path)?;
            }
            if let Some(p_name) = opt_str_strict(r_obj, "provider", path)? {
                let desc = providers_map.get(&p_name).ok_or_else(|| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "rung references undeclared provider {p_name:?} in {}",
                            path.display()
                        ),
                    }
                })?;
                validate_provider_role_placement(&role, &p_name, desc, &path_label)?;
                validate_provider_protocol_compat(effective_proto, &p_name, desc, &path_label)?;
            } else if r_obj.get("provider").is_some_and(|v| !v.is_null()) {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("rung provider must be a string in {}", path.display()),
                });
            }
            *role_counts.entry(role).or_insert(0) += 1;
            rungs_out.push(rung_val.clone());
        }
    } else if let Some(roles_val) = obj.get("roles") {
        let roles_obj = roles_val.as_object().ok_or_else(|| {
            CoreError::MigrationSourceInvalid {
                detail: format!("models.json roles must be an object in {}", path.display()),
            }
        })?;
        for k in roles_obj.keys() {
            if !CLOSED_ROLES.contains(&k.as_str()) {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("unrecognized role {k:?} in {}", path.display()),
                });
            }
        }
        for role in CLOSED_ROLES {
            let Some(entries_val) = roles_obj.get(*role) else {
                continue;
            };
            let entries = entries_val.as_array().ok_or_else(|| {
                CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "models.json roles.{role} must be an array in {}",
                        path.display()
                    ),
                }
            })?;
            let mut per_harness_seen: BTreeMap<String, usize> = BTreeMap::new();
            for entry_val in entries {
                let entry_obj = entry_val.as_object().ok_or_else(|| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "non-object entry in roles.{role} in {}",
                            path.display()
                        ),
                    }
                })?;
                let provider = opt_str_strict(entry_obj, "provider", path)?
                    .or_else(|| opt_str_strict(entry_obj, "harness", path).ok().flatten())
                    .ok_or_else(|| CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "missing provider/harness in roles.{role} in {}",
                            path.display()
                        ),
                    })?;
                let model = opt_str_strict(entry_obj, "model", path)?;
                if let Some(ref model_str) = model {
                    validate_model_name(model_str, &path_label)?;
                }
                let reasoning = opt_str_strict(entry_obj, "reasoning", path)?;
                let mut endpoint: Option<String> = None;
                let mut api_key_env: Option<String> = None;
                let mut custom_provider: Option<String> = None;
                let mut custom_exec: Option<(&'static str, &'static str, Vec<String>)> = None;
                let harness = match provider.as_str() {
                    "served" => {
                        let h = req_str(entry_obj, "harness", path)?;
                        let fmt = req_str(entry_obj, "format", path)?;
                        match (h.as_str(), fmt.as_str()) {
                            ("codex", "openai") | ("claude", "anthropic") => {}
                            ("copilot", "openai" | "anthropic") => {
                                return Err(CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "unsupported served harness \"copilot\" for .ro/models.json in {}",
                                        path.display()
                                    ),
                                });
                            }
                            _ => {
                                return Err(CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "invalid served harness/format pair ({h:?}, {fmt:?}) in {}",
                                        path.display()
                                    ),
                                });
                            }
                        }
                        let ep = req_str(entry_obj, "endpoint", path)?;
                        if model.is_none() {
                            return Err(CoreError::MigrationSourceInvalid {
                                detail: format!(
                                    "served rung missing required 'model' in {}",
                                    path.display()
                                ),
                            });
                        }
                        if let Some(env_name) = opt_str_strict(entry_obj, "api_key_env", path)? {
                            validate_api_key_env(&env_name, path)?;
                            api_key_env = Some(env_name);
                        }
                        validate_ro_endpoint_url(&ep, api_key_env.is_some(), path)?;
                        endpoint = Some(ep);
                        if let Some(probe) = opt_str_strict(entry_obj, "probe", path)? {
                            if probe != "none"
                                && (!probe.starts_with('/')
                                    || probe.contains('?')
                                    || probe.contains('#')
                                    || probe.bytes().any(|b| b <= 0x20 || b == 0x7f))
                            {
                                return Err(CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "invalid served probe {probe:?} in {}",
                                        path.display()
                                    ),
                                });
                            }
                        }
                        h
                    }
                    "local" => {
                        let fmt = req_str(entry_obj, "format", path)?;
                        let h = match fmt.as_str() {
                            "openai" => "codex".to_string(),
                            "anthropic" => "claude".to_string(),
                            other => {
                                return Err(CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "unrecognized local rung format {other:?} in {}",
                                        path.display()
                                    ),
                                });
                            }
                        };
                        let ep = req_str(entry_obj, "endpoint", path)?;
                        if model.is_none() {
                            return Err(CoreError::MigrationSourceInvalid {
                                detail: format!(
                                    "local rung missing required 'model' in {}",
                                    path.display()
                                ),
                            });
                        }
                        if let Some(env_name) = opt_str_strict(entry_obj, "api_key_env", path)? {
                            validate_api_key_env(&env_name, path)?;
                            api_key_env = Some(env_name);
                        }
                        validate_ro_endpoint_url(&ep, api_key_env.is_some(), path)?;
                        endpoint = Some(ep);
                        h
                    }
                    _ => {
                        if let Some(desc) = providers_map.get(&provider) {
                            let model_str = model.as_deref().ok_or_else(|| {
                                CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "provider rung {provider:?} in roles.{role} missing required 'model' in {}",
                                        path.display()
                                    ),
                                }
                            })?;
                            let reasoning_str = reasoning.as_deref().ok_or_else(|| {
                                CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "provider rung {provider:?} in roles.{role} missing required 'reasoning' in {}",
                                        path.display()
                                    ),
                                }
                            })?;
                            if !CLOSED_REASONING_LEVELS.contains(&reasoning_str) {
                                return Err(CoreError::MigrationSourceInvalid {
                                    detail: format!(
                                        "unrecognized reasoning level {reasoning_str:?} for provider {provider:?} in {}",
                                        path.display()
                                    ),
                                });
                            }
                            validate_provider_role_placement(role, &provider, desc, &path_label)?;
                            if let Some(env_name) = opt_str_strict(entry_obj, "api_key_env", path)? {
                                validate_api_key_env(&env_name, path)?;
                                api_key_env = Some(env_name);
                            }
                            if let Some(ep) = opt_str_strict(entry_obj, "endpoint", path)? {
                                validate_ro_endpoint_url(&ep, api_key_env.is_some(), path)?;
                                endpoint = Some(ep);
                            }
                            let (proto, bt, cmd) = match desc {
                                ValidatedProviderDesc::Cli(cli_desc) => {
                                    if api_key_env.is_none() {
                                        api_key_env = cli_desc.api_key_env.clone();
                                    }
                                    let cmd = expand_cli_provider_rung_command(
                                        cli_desc,
                                        role,
                                        model_str,
                                        reasoning_str,
                                    )?;
                                    ("exec", "stdin", cmd)
                                }
                                ValidatedProviderDesc::Acp(acp_desc) => {
                                    if api_key_env.is_none() {
                                        api_key_env = acp_desc.api_key_env.clone();
                                    }
                                    let mut cmd = Vec::with_capacity(1 + acp_desc.args.len());
                                    cmd.push(acp_desc.command.clone());
                                    cmd.extend(acp_desc.args.iter().cloned());
                                    ("acp-v1", "acp", cmd)
                                }
                            };
                            custom_provider = Some(provider.clone());
                            custom_exec = Some((proto, bt, cmd));
                            "acp".to_string()
                        } else {
                            validate_closed_harness(&provider, path)?;
                            if let Some(env_name) = opt_str_strict(entry_obj, "api_key_env", path)? {
                                validate_api_key_env(&env_name, path)?;
                                api_key_env = Some(env_name);
                            }
                            if let Some(ep) = opt_str_strict(entry_obj, "endpoint", path)? {
                                validate_ro_endpoint_url(&ep, api_key_env.is_some(), path)?;
                                endpoint = Some(ep);
                            }
                            provider
                        }
                    }
                };
                let id_stem = custom_provider.as_deref().unwrap_or(&harness).to_string();
                let count = per_harness_seen.entry(id_stem.clone()).or_insert(0);
                *count += 1;
                let id = if *count == 1 {
                    format!("{role}-{id_stem}")
                } else {
                    format!("{role}-{id_stem}-{}", *count)
                };
                let (protocol, brief_transport, command) = match custom_exec {
                    Some(triple) => triple,
                    None => synthesize_ro_rung_command(
                        role,
                        &harness,
                        model.as_deref(),
                        reasoning.as_deref(),
                    ),
                };
                let mut rung_map = Map::new();
                rung_map.insert("id".to_string(), Value::String(id));
                rung_map.insert("role".to_string(), Value::String((*role).to_string()));
                rung_map.insert("harness".to_string(), Value::String(harness));
                if let Some(ref p_name) = custom_provider {
                    rung_map.insert("provider".to_string(), Value::String(p_name.clone()));
                }
                rung_map.insert("protocol".to_string(), Value::String(protocol.to_string()));
                if let Some(m) = model {
                    rung_map.insert("model".to_string(), Value::String(m));
                }
                if let Some(r) = reasoning {
                    rung_map.insert("reasoning".to_string(), Value::String(r));
                }
                rung_map.insert(
                    "brief_transport".to_string(),
                    Value::String(brief_transport.to_string()),
                );
                if let Some(ep) = endpoint {
                    rung_map.insert("endpoint".to_string(), Value::String(ep));
                }
                if let Some(env_name) = api_key_env {
                    rung_map.insert("api_key_env".to_string(), Value::String(env_name));
                }
                rung_map.insert(
                    "command".to_string(),
                    Value::Array(command.into_iter().map(Value::String).collect()),
                );
                rungs_out.push(Value::Object(rung_map));
                *role_counts.entry((*role).to_string()).or_insert(0) += 1;
            }
        }
    } else {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "models.json must contain either 'roles' or 'rungs' in {}",
                path.display()
            ),
        });
    }

    let mut rotate_out = Map::new();
    if let Some(rot_val) = obj.get("rotate") {
        let rot_obj = rot_val.as_object().ok_or_else(|| {
            CoreError::MigrationSourceInvalid {
                detail: format!("models.json rotate must be an object in {}", path.display()),
            }
        })?;
        for (role, idxs_val) in rot_obj {
            if !CLOSED_ROLES.contains(&role.as_str()) {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("unrecognized rotate role {role:?} in {}", path.display()),
                });
            }
            let total = role_counts.get(role).copied().unwrap_or(0);
            let idxs = idxs_val.as_array().ok_or_else(|| {
                CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "rotate.{role} must be an array of indices in {}",
                        path.display()
                    ),
                }
            })?;
            if idxs.is_empty() {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("rotate.{role} must not be empty in {}", path.display()),
                });
            }
            let mut clean_idxs = Vec::with_capacity(idxs.len());
            for idx_val in idxs {
                let idx = idx_val.as_u64().ok_or_else(|| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "non-integer rotate index in rotate.{role} in {}",
                            path.display()
                        ),
                    }
                })? as usize;
                if idx >= total {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "rotate index {idx} out of bounds for role {role:?} (count={total}) in {}",
                            path.display()
                        ),
                    });
                }
                clean_idxs.push(json!(idx));
            }
            rotate_out.insert(role.clone(), Value::Array(clean_idxs));
        }
    }

    let mut root_out = Map::new();
    root_out.insert("schema_version".to_string(), Value::String("1.0".to_string()));
    if !providers_out.is_empty() {
        root_out.insert("providers".to_string(), Value::Object(providers_out));
    }
    root_out.insert("rotate".to_string(), Value::Object(rotate_out));
    root_out.insert("rungs".to_string(), Value::Array(rungs_out));
    let converted = Value::Object(root_out);
    serde_json::to_vec_pretty(&converted).map_err(|err| CoreError::MigrationSourceInvalid {
        detail: format!("failed to serialize converted models.json: {err}"),
    })
}

fn validate_closed_harness(harness: &str, path: &Path) -> Result<(), CoreError> {
    match harness {
        "claude" | "codex" | "gemini" | "grok" | "acp" => Ok(()),
        other => Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "unrecognized provider/harness {other:?} in {}; expected claude, codex, gemini, grok, or acp",
                path.display()
            ),
        }),
    }
}

fn validate_api_key_env(raw: &str, path: &Path) -> Result<(), CoreError> {
    let mut chars = raw.chars();
    let valid = chars
        .next()
        .is_some_and(|c| c.is_ascii_uppercase() || c == '_')
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !valid {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("invalid api_key_env {raw:?} in {}", path.display()),
        });
    }
    Ok(())
}

fn validate_ro_endpoint_url(
    raw: &str,
    has_api_key: bool,
    path: &Path,
) -> Result<(), CoreError> {
    if raw.is_empty() || raw.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("invalid endpoint URL {raw:?} in {}", path.display()),
        });
    }
    let Some((scheme_raw, rest)) = raw.split_once("://") else {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("endpoint URL missing scheme {raw:?} in {}", path.display()),
        });
    };
    let is_https = scheme_raw.eq_ignore_ascii_case("https");
    let is_http = scheme_raw.eq_ignore_ascii_case("http");
    if !is_https && !is_http {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "unsupported endpoint URL scheme {scheme_raw:?} in {}",
                path.display()
            ),
        });
    }
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() || authority.contains('@') {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("invalid endpoint URL authority {raw:?} in {}", path.display()),
        });
    }
    let host = if let Some(after_bracket) = authority.strip_prefix('[') {
        let Some((h, port_part)) = after_bracket.split_once(']') else {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("invalid IPv6 endpoint authority {raw:?} in {}", path.display()),
            });
        };
        if let Some(p_str) = port_part.strip_prefix(':') {
            p_str.parse::<u16>().map_err(|_| CoreError::MigrationSourceInvalid {
                detail: format!("invalid endpoint port in {raw:?} in {}", path.display()),
            })?;
        } else if !port_part.is_empty() {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("invalid endpoint authority {raw:?} in {}", path.display()),
            });
        }
        h
    } else if let Some((h, p_str)) = authority.rsplit_once(':') {
        p_str.parse::<u16>().map_err(|_| CoreError::MigrationSourceInvalid {
            detail: format!("invalid endpoint port in {raw:?} in {}", path.display()),
        })?;
        h
    } else {
        authority
    };
    if host.is_empty() {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("endpoint URL missing host {raw:?} in {}", path.display()),
        });
    }
    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host == "::1"
        || host == "127.0.0.1"
        || host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|ip| ip.is_loopback())
        || host
            .parse::<std::net::Ipv6Addr>()
            .is_ok_and(|ip| ip.is_loopback());
    if is_http && !is_loopback {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "non-loopback cleartext HTTP endpoint refused {raw:?} in {}",
                path.display()
            ),
        });
    }
    if is_http && has_api_key {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "refusing api_key_env with cleartext HTTP endpoint {raw:?} in {}",
                path.display()
            ),
        });
    }
    Ok(())
}

fn parse_non_empty_string_array(
    val: &Value,
    field: &str,
    path: &Path,
) -> Result<Vec<String>, CoreError> {
    let arr = val.as_array().ok_or_else(|| CoreError::MigrationSourceInvalid {
        detail: format!("{field} must be an array in {}", path.display()),
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!(
                    "{field} elements must be non-empty strings in {}",
                    path.display()
                ),
            })?;
        out.push(s.to_string());
    }
    if out.is_empty() {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("{field} must not be empty in {}", path.display()),
        });
    }
    Ok(out)
}

fn synthesize_ro_rung_command(
    role: &str,
    harness: &str,
    model: Option<&str>,
    reasoning: Option<&str>,
) -> (&'static str, &'static str, Vec<String>) {
    let readonly = role != "coder";
    match harness {
        "gemini" => {
            let mut cmd = vec!["agy".to_string(), "acp".to_string()];
            if readonly {
                cmd.push("--sandbox".to_string());
            }
            ("acp-v1", "acp", cmd)
        }
        "grok" => {
            let mut cmd = vec!["grok".to_string()];
            if readonly {
                cmd.push("--permission-mode".to_string());
                cmd.push("plan".to_string());
            }
            cmd.extend([
                "agent".to_string(),
                "--no-leader".to_string(),
                "stdio".to_string(),
            ]);
            ("acp-v1", "acp", cmd)
        }
        "claude" => {
            let mut cmd = vec!["claude".to_string(), "--print".to_string()];
            if let Some(m) = model.filter(|s| !s.trim().is_empty()) {
                cmd.push("--model".to_string());
                cmd.push(m.to_string());
            }
            if let Some(r) = reasoning.filter(|s| !s.trim().is_empty()) {
                cmd.push("--effort".to_string());
                cmd.push(r.to_string());
            }
            if readonly {
                cmd.extend([
                    "--permission-mode".to_string(),
                    "plan".to_string(),
                    "--disallowedTools".to_string(),
                    "Edit,Write,NotebookEdit".to_string(),
                ]);
            }
            ("exec", "stdin", cmd)
        }
        "codex" => {
            let mut cmd = vec!["codex".to_string(), "exec".to_string()];
            if let Some(m) = model.filter(|s| !s.trim().is_empty()) {
                cmd.push("--model".to_string());
                cmd.push(m.to_string());
            }
            if readonly {
                cmd.push("--sandbox".to_string());
                cmd.push("read-only".to_string());
            }
            ("exec", "stdin", cmd)
        }
        _ => ("acp-v1", "acp", vec!["acp".to_string()]),
    }
}

fn convert_gdd_tests_json(
    bytes: &[u8],
    path: &Path,
) -> Result<(Vec<u8>, Option<Vec<u8>>), CoreError> {
    let val: Value = serde_json::from_slice(bytes).map_err(|err| {
        CoreError::MigrationSourceInvalid {
            detail: format!("malformed JSON in {}: {err}", path.display()),
        }
    })?;
    let obj = val.as_object().ok_or_else(|| {
        CoreError::MigrationSourceInvalid {
            detail: format!("expected JSON object in {}", path.display()),
        }
    })?;
    if let Some(sv) = opt_str_strict(obj, "schema_version", path)? {
        if sv != "1.0" {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("unsupported tests.json schema_version {sv:?}"),
            });
        }
    }

    let api_key_env = match opt_str_strict(obj, "api_key_env", path)? {
        Some(env_name) => {
            validate_api_key_env(&env_name, path)?;
            Some(env_name)
        }
        None => None,
    };

    if let Some(cmd_val) = obj.get("command") {
        let argv = parse_non_empty_string_array(cmd_val, "tests.json command", path)?;
        let mut converted = Map::new();
        converted.insert("schema_version".to_string(), json!("1.0"));
        converted.insert("command".to_string(), json!(argv));
        if let Some(ref env_name) = api_key_env {
            converted.insert("api_key_env".to_string(), json!(env_name));
        }
        let out = serde_json::to_vec_pretty(&Value::Object(converted)).map_err(|err| {
            CoreError::MigrationSourceInvalid {
                detail: format!("failed to serialize tests.json: {err}"),
            }
        })?;
        return Ok((out, None));
    }

    let entries = obj
        .get("entries")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!(
                "tests.json must declare a non-empty 'entries' array or 'command' array in {}",
                path.display()
            ),
        })?;

    let mut converted_entries: Vec<(String, Vec<String>, Value)> = Vec::new();
    for entry_val in entries {
        let e_obj = entry_val.as_object().ok_or_else(|| {
            CoreError::MigrationSourceInvalid {
                detail: format!("non-object entry in tests.json {}", path.display()),
            }
        })?;
        let pattern = req_str(e_obj, "pattern", path)?;
        let raw_cmd_val = e_obj.get("command").or_else(|| e_obj.get("coarse_command"));
        let argv = match raw_cmd_val {
            Some(Value::String(raw_cmd)) => gdd_command_string_to_argv(raw_cmd, path)?,
            Some(Value::Array(_)) => parse_non_empty_string_array(
                raw_cmd_val.unwrap(),
                "tests.json entry command",
                path,
            )?,
            _ => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "tests.json entry {pattern:?} missing valid 'command' or 'coarse_command' in {}",
                        path.display()
                    ),
                });
            }
        };
        if e_obj.get("command").is_some() {
            if let Some(coarse_val) = e_obj.get("coarse_command") {
                match coarse_val {
                    Value::String(s) => {
                        let _ = gdd_command_string_to_argv(s, path)?;
                    }
                    Value::Array(_) => {
                        let _ = parse_non_empty_string_array(coarse_val, "coarse_command", path)?;
                    }
                    _ => {
                        return Err(CoreError::MigrationSourceInvalid {
                            detail: format!(
                                "tests.json entry {pattern:?} has invalid 'coarse_command' in {}",
                                path.display()
                            ),
                        });
                    }
                }
            }
        }
        converted_entries.push((pattern, argv, entry_val.clone()));
    }

    let primary = converted_entries
        .iter()
        .find(|(pat, _, _)| pat == "**/*.rs" || pat == "**")
        .or_else(|| converted_entries.first())
        .map(|(_, argv, _)| argv.clone())
        .ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!("no valid command entries in {}", path.display()),
        })?;

    let mut out_map = Map::new();
    out_map.insert("schema_version".to_string(), json!("1.0"));
    out_map.insert("command".to_string(), json!(primary));
    if let Some(ref env_name) = api_key_env {
        out_map.insert("api_key_env".to_string(), json!(env_name));
    }
    let primary_bytes = serde_json::to_vec_pretty(&Value::Object(out_map)).map_err(|err| {
        CoreError::MigrationSourceInvalid {
            detail: format!("failed to serialize converted tests.json: {err}"),
        }
    })?;
    let mut legacy_map = Map::new();
    legacy_map.insert("schema_version".to_string(), json!("1.0"));
    if let Some(pre_verify) = obj.get("pre_verify") {
        legacy_map.insert("pre_verify".to_string(), pre_verify.clone());
    }
    legacy_map.insert(
        "entries".to_string(),
        Value::Array(
            converted_entries
                .into_iter()
                .map(|(pat, argv, orig)| {
                    json!({
                        "pattern": pat,
                        "ro_command": argv,
                        "legacy": orig,
                    })
                })
                .collect(),
        ),
    );
    let legacy_bytes = serde_json::to_vec_pretty(&Value::Object(legacy_map)).map_err(|err| {
        CoreError::MigrationSourceInvalid {
            detail: format!("failed to serialize legacy-gdd-tests.json: {err}"),
        }
    })?;
    Ok((primary_bytes, Some(legacy_bytes)))
}

fn gdd_command_string_to_argv(raw: &str, path: &Path) -> Result<Vec<String>, CoreError> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("set -- {files};")
        .unwrap_or(trimmed)
        .trim();
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut chars = stripped.chars().peekable();
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else {
                current.push(c);
            }
            continue;
        }
        match c {
            '\'' | '"' => quote = Some(c),
            ' ' | '\t' | '\n' | '\r' => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            ';' | '|' => break,
            '&' if chars.peek() == Some(&'&') => break,
            _ => current.push(c),
        }
    }
    if quote.is_some() {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("unterminated quote in command string in {}", path.display()),
        });
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    let filtered: Vec<String> = tokens
        .into_iter()
        .filter(|tok| {
            tok != "{files}"
                && tok != "{names}"
                && !tok.starts_with("--test-name-pattern={names}")
        })
        .collect();
    if filtered.is_empty() {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "command string {raw:?} produced empty argv in {}",
                path.display()
            ),
        });
    }
    Ok(filtered)
}

fn convert_gdd_certification_json(bytes: &[u8], path: &Path) -> Result<Vec<u8>, CoreError> {
    let val: Value = serde_json::from_slice(bytes).map_err(|err| {
        CoreError::MigrationSourceInvalid {
            detail: format!("malformed JSON in {}: {err}", path.display()),
        }
    })?;
    let obj = val.as_object().ok_or_else(|| {
        CoreError::MigrationSourceInvalid {
            detail: format!("expected JSON object in {}", path.display()),
        }
    })?;
    if let Some(sv) = opt_str_strict(obj, "schema_version", path)? {
        if sv != "1.0" {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("unsupported certification.json schema_version {sv:?}"),
            });
        }
    }

    let api_key_env = match opt_str_strict(obj, "api_key_env", path)? {
        Some(env_name) => {
            validate_api_key_env(&env_name, path)?;
            Some(env_name)
        }
        None => None,
    };

    if let Some(mode) = opt_str_strict(obj, "mode", path)? {
        match mode.as_str() {
            "ladder" => {
                let models_cfg = opt_str_strict(obj, "models_config", path)?
                    .unwrap_or_else(|| ".ro/models.json".to_string());
                let converted = json!({
                    "schema_version": "1.0",
                    "mode": "ladder",
                    "models_config": models_cfg,
                    "command": [],
                });
                return serde_json::to_vec_pretty(&converted).map_err(|err| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!("failed to serialize certification.json: {err}"),
                    }
                });
            }
            "command" => {
                let cmd_val = obj.get("command").ok_or_else(|| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "certification.json command mode requires non-empty command array in {}",
                            path.display()
                        ),
                    }
                })?;
                let cmd = parse_non_empty_string_array(
                    cmd_val,
                    "certification.json command",
                    path,
                )?;
                let mut converted = Map::new();
                converted.insert("schema_version".to_string(), json!("1.0"));
                converted.insert("mode".to_string(), json!("command"));
                converted.insert("command".to_string(), json!(cmd));
                if let Some(ref env_name) = api_key_env {
                    converted.insert("api_key_env".to_string(), json!(env_name));
                }
                return serde_json::to_vec_pretty(&Value::Object(converted)).map_err(|err| {
                    CoreError::MigrationSourceInvalid {
                        detail: format!("failed to serialize certification.json: {err}"),
                    }
                });
            }
            other => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "unrecognized certification.json mode {other:?} in {}; expected ladder or command",
                        path.display()
                    ),
                });
            }
        }
    }

    let reviewer = opt_str_strict(obj, "reviewer", path)?;
    let invoke = opt_str_strict(obj, "invoke", path)?;
    if reviewer
        .as_deref()
        .is_some_and(|r| r.contains("models.json"))
        || invoke
            .as_deref()
            .is_some_and(|inv| inv.contains("certify.sh"))
    {
        let converted = json!({
            "schema_version": "1.0",
            "mode": "ladder",
            "models_config": ".ro/models.json",
            "command": [],
        });
        return serde_json::to_vec_pretty(&converted).map_err(|err| {
            CoreError::MigrationSourceInvalid {
                detail: format!("failed to serialize certification.json: {err}"),
            }
        });
    }
    if let Some(raw_inv) = invoke.filter(|s| !s.trim().is_empty()) {
        let stripped = raw_inv
            .replace("{brief}", "")
            .replace("{workspace}", "");
        let argv = gdd_command_string_to_argv(&stripped, path)?;
        let mut converted = Map::new();
        converted.insert("schema_version".to_string(), json!("1.0"));
        converted.insert("mode".to_string(), json!("command"));
        converted.insert("command".to_string(), json!(argv));
        if let Some(ref env_name) = api_key_env {
            converted.insert("api_key_env".to_string(), json!(env_name));
        }
        return serde_json::to_vec_pretty(&Value::Object(converted)).map_err(|err| {
            CoreError::MigrationSourceInvalid {
                detail: format!("failed to serialize certification.json: {err}"),
            }
        });
    }
    Err(CoreError::MigrationSourceInvalid {
        detail: format!(
            "certification.json must specify 'mode' or valid GDD 'reviewer'/'invoke' in {}",
            path.display()
        ),
    })
}

fn validate_and_format_legacy_json(
    file_name: &str,
    bytes: &[u8],
    path: &Path,
) -> Result<Vec<u8>, CoreError> {
    let val: Value = serde_json::from_slice(bytes).map_err(|err| {
        CoreError::MigrationSourceInvalid {
            detail: format!("malformed JSON in {}: {err}", path.display()),
        }
    })?;
    match file_name {
        "autonomy.json" => {
            let obj = val.as_object().ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!("autonomy.json must be a JSON object in {}", path.display()),
            })?;
            if let Some(sv) = opt_str_strict(obj, "schema_version", path)? {
                if sv != "1.0" {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!("unsupported autonomy.json schema_version {sv:?}"),
                    });
                }
            }
        }
        "authority.json" => {
            if !val.is_object() {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("authority.json must be a JSON object in {}", path.display()),
                });
            }
        }
        "checkpoints.json" | "ledger.json" | "migration-ledger.json" => {
            if !val.is_object() && !val.is_array() {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!("{file_name} must be a JSON object or array in {}", path.display()),
                });
            }
        }
        other => {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("unsupported legacy json artifact {other:?} in {}", path.display()),
            });
        }
    }
    serde_json::to_vec_pretty(&val).map_err(|err| CoreError::MigrationSourceInvalid {
        detail: format!("failed to serialize {file_name}: {err}"),
    })
}

fn sanitize_legacy_consequence(raw: Option<&str>) -> Option<String> {
    let s = raw?;
    let cleaned: String = s
        .chars()
        .map(|c| if (c as u32) < 0x20 || (c as u32) == 0x7f { ' ' } else { c })
        .collect();
    validate_optional_consequence(Some(&cleaned)).ok().flatten()
}

fn parse_legacy_finding_node(
    node: &Map<String, Value>,
    detail: &mut GoalDetail,
    now: &str,
    path: &Path,
) -> Result<FindingRecord, CoreError> {
    let id = opt_str(node, "id").unwrap_or_else(|| detail.next_id("FIND"));
    let attrs = node.get("attributes").and_then(Value::as_object);
    let title = opt_str(node, "title")
        .or_else(|| attrs.and_then(|a| opt_str(a, "summary")))
        .unwrap_or_else(|| id.clone());
    let severity = if let Some(b) = attrs.and_then(|a| a.get("blocking")).and_then(Value::as_bool) {
        if b {
            FindingSeverity::Blocking
        } else {
            FindingSeverity::Advisory
        }
    } else {
        let raw_sev = attrs
            .and_then(|a| opt_str(a, "severity").or_else(|| opt_str(a, "classification")));
        match raw_sev.as_deref() {
            Some("blocking" | "defect" | "verification_failure" | "certification_failure") => {
                FindingSeverity::Blocking
            }
            None | Some("advisory" | "non_blocking" | "minor" | "risk") => {
                FindingSeverity::Advisory
            }
            Some(other) => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "unrecognized finding severity/classification {other:?} in {}",
                        path.display()
                    ),
                });
            }
        }
    };
    let status = match opt_str_strict(node, "status", path)?.as_deref() {
        None | Some("open") | Some("pending") | Some("blocked") => FindingStatus::Open,
        Some("resolved") | Some("fixed") | Some("closed") => FindingStatus::Resolved,
        Some("ignored") => FindingStatus::Ignored,
        Some("waived") => FindingStatus::Waived,
        Some("carried") => FindingStatus::Carried,
        Some(other) => {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "unrecognized finding status {other:?} in {}",
                    path.display()
                ),
            });
        }
    };
    let why = attrs
        .and_then(|a| {
            opt_str(a, "why")
                .or_else(|| opt_str(a, "summary"))
                .or_else(|| {
                    a.get("blocking_claim")
                        .and_then(Value::as_object)
                        .and_then(|c| opt_str(c, "reason"))
                })
        })
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| title.clone());
    let consequence = sanitize_legacy_consequence(
        attrs
            .and_then(|a| opt_str(a, "consequence"))
            .as_deref(),
    );
    let resolution = attrs.and_then(|a| opt_str(a, "resolution"));
    let actor = attrs
        .and_then(|a| opt_str(a, "actor"))
        .unwrap_or_else(|| "legacy".to_string());
    Ok(FindingRecord {
        id,
        title,
        severity,
        status,
        why,
        consequence,
        effort_to_fix: None,
        resolution,
        decision_id: None,
        approval_receipt_id: None,
        carried_to_goal_id: None,
        carried_target_finding_id: None,
        carried_to_behavior_id: None,
        carried_prior_behavior_status: None,
        carried_report: None,
        carried_from_goal_id: None,
        carried_from_finding_id: None,
        actor,
        created_at: opt_str(node, "created_at").unwrap_or_else(|| now.to_string()),
        updated_at: opt_str(node, "updated_at").unwrap_or_else(|| now.to_string()),
    })
}

fn parse_legacy_decision_node(
    node: &Map<String, Value>,
    detail: &mut GoalDetail,
    now: &str,
    path: &Path,
) -> Result<DecisionRecord, CoreError> {
    let id = opt_str(node, "id").unwrap_or_else(|| detail.next_id("DEC"));
    let attrs = node.get("attributes").and_then(Value::as_object);
    let question = attrs
        .and_then(|a| opt_str(a, "question"))
        .or_else(|| opt_str(node, "title"))
        .unwrap_or_else(|| id.clone());
    let options = attrs.map(|a| str_vec(a, "options")).unwrap_or_default();
    let status = match opt_str_strict(node, "status", path)?.as_deref() {
        None | Some("pending") | Some("open") => DecisionStatus::Pending,
        Some("resolved") | Some("decided") | Some("closed") => DecisionStatus::Resolved,
        Some(other) => {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "unrecognized decision status {other:?} in {}",
                    path.display()
                ),
            });
        }
    };
    let agent_res = attrs.and_then(|a| a.get("agent_resolution")).and_then(Value::as_object);
    let selected_option = attrs
        .and_then(|a| opt_str(a, "choice").or_else(|| opt_str(a, "selected_option")))
        .or_else(|| agent_res.and_then(|r| opt_str(r, "selected")));
    let rationale = attrs
        .and_then(|a| opt_str(a, "rationale"))
        .or_else(|| agent_res.and_then(|r| opt_str(r, "rationale")));
    let requires_human = if let Some(val) = attrs.and_then(|a| a.get("requires_human")) {
        val.as_bool().ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!(
                "decision {id:?} requires_human must be a boolean in {}",
                path.display()
            ),
        })?
    } else {
        let routing = attrs
            .and_then(|a| opt_str_strict(a, "routing", path).transpose())
            .transpose()?
            .or(attrs
                .and_then(|a| opt_str_strict(a, "route", path).transpose())
                .transpose()?);
        match routing.as_deref() {
            Some("assessment" | "agent") => false,
            None | Some("person" | "human") => true,
            Some(other) => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "unrecognized decision routing {other:?} in {}",
                        path.display()
                    ),
                });
            }
        }
    };
    let approved_by = attrs
        .and_then(|a| opt_str(a, "approved_by"))
        .or_else(|| agent_res.and_then(|r| opt_str(r, "by")));
    let approval_receipt_id = attrs.and_then(|a| opt_str(a, "approval_receipt_id"));
    Ok(DecisionRecord {
        id,
        question,
        options,
        status,
        selected_option,
        rationale,
        requires_human,
        approved_by,
        approval_receipt_id,
        trigger: None,
        resolved_via_proposal: None,
        resolved_via_assessment: None,
        created_at: opt_str(node, "created_at").unwrap_or_else(|| now.to_string()),
        updated_at: opt_str(node, "updated_at").unwrap_or_else(|| now.to_string()),
    })
}

fn parse_legacy_evidence_node(
    node: &Map<String, Value>,
    goal_id: &str,
    detail: &mut GoalDetail,
    now: &str,
    path: &Path,
) -> Result<(EvidenceRecord, Option<CertificationRecord>, Option<TestRunRecord>), CoreError> {
    let id = opt_str(node, "id").unwrap_or_else(|| detail.next_id("EVD"));
    let attrs = node.get("attributes").and_then(Value::as_object);
    let raw_kind = attrs.and_then(|a| opt_str(a, "kind"));
    let kind = match raw_kind.as_deref() {
        None | Some("test") | Some("test_run") | Some("targeted") => EvidenceKind::Test,
        Some("review") | Some("independent_review") | Some("proposal_assessment") => {
            EvidenceKind::Review
        }
        Some("certify") | Some("certification") => EvidenceKind::Certify,
        Some("manual") => EvidenceKind::Manual,
        Some("probe") => EvidenceKind::Probe,
        Some(other) => {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "unrecognized evidence kind {other:?} in {}",
                    path.display()
                ),
            });
        }
    };
    let node_status = opt_str_strict(node, "status", path)?;
    let raw_verdict = attrs.and_then(|a| opt_str(a, "verdict"));
    let verdict = match raw_verdict.as_deref() {
        Some("pass" | "passed" | "verified") => EvidenceVerdict::Pass,
        Some("fail" | "failed") => EvidenceVerdict::Fail,
        Some("info") => EvidenceVerdict::Info,
        None => match node_status.as_deref() {
            Some("verified" | "pass" | "passed") => EvidenceVerdict::Pass,
            Some("failed" | "fail" | "blocked") => EvidenceVerdict::Fail,
            None | Some("pending" | "info" | "invalidated" | "superseded") => {
                EvidenceVerdict::Info
            }
            Some(other) => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "unrecognized evidence node status {other:?} in {}",
                        path.display()
                    ),
                });
            }
        },
        Some(other) => {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "unrecognized evidence verdict {other:?} in {}",
                    path.display()
                ),
            });
        }
    };
    let subject_id = attrs
        .and_then(|a| opt_str(a, "subject_id"))
        .unwrap_or_else(|| goal_id.to_string());
    let summary = attrs
        .and_then(|a| opt_str(a, "summary"))
        .or_else(|| opt_str(node, "title"))
        .unwrap_or_else(|| id.clone());
    let actor = attrs
        .and_then(|a| opt_str(a, "actor").or_else(|| opt_str(a, "certifier")))
        .unwrap_or_else(|| "legacy".to_string());
    let commit_sha = attrs
        .and_then(|a| opt_str(a, "commit_sha").or_else(|| opt_str(a, "commit")));
    let dirty = attrs
        .and_then(|a| a.get("dirty"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let created_at = opt_str(node, "created_at").unwrap_or_else(|| now.to_string());

    let is_invalidated = matches!(
        node_status.as_deref(),
        Some("invalidated" | "superseded")
    );
    let cert_opt = if kind == EvidenceKind::Certify && !is_invalidated {
        let brief_sha256 = attrs.and_then(|a| {
            opt_str(a, "brief_sha256")
                .or_else(|| {
                    a.get("certification_provenance")
                        .and_then(Value::as_object)
                        .and_then(|p| opt_str(p, "brief_fingerprint"))
                })
                .or_else(|| opt_str(a, "brief_fingerprint"))
        });
        Some(CertificationRecord {
            cert_id: id.clone(),
            verdict,
            actor: attrs
                .and_then(|a| opt_str(a, "certifier"))
                .unwrap_or_else(|| actor.clone()),
            commit_sha: commit_sha.clone(),
            dirty,
            summary: summary.clone(),
            certified_at: created_at.clone(),
            round: attrs
                .and_then(|a| a.get("round"))
                .and_then(Value::as_u64)
                .map(|v| v as u32),
            rung: attrs.and_then(|a| opt_str(a, "rung")),
            request_id: attrs.and_then(|a| opt_str(a, "request_id")),
            brief_sha256,
            transcript_sha256: attrs
                .and_then(|a| opt_str(a, "transcript_fingerprint").or_else(|| opt_str(a, "transcript_sha256"))),
            notes: attrs.map(|a| str_vec(a, "notes")).unwrap_or_default(),
        })
    } else {
        None
    };

    let run_opt = if raw_kind.as_deref() == Some("test_run") {
        attrs.and_then(|a| opt_str(a, "run_id")).map(|run_id| TestRunRecord {
            run_id,
            passed: verdict == EvidenceVerdict::Pass,
            dirty,
            commit_sha: commit_sha.clone(),
            executed_at: created_at.clone(),
            summary: summary.clone(),
        })
    } else {
        None
    };

    Ok((
        EvidenceRecord {
            id,
            subject_id,
            kind,
            verdict,
            summary,
            actor,
            commit_sha,
            dirty,
            admissible: true,
            inadmissible_reason: None,
            inadmissible_at: None,
            inadmissible_by: None,
            created_at,
        },
        cert_opt,
        run_opt,
    ))
}

const RESERVED_PROVIDER_NAMES: &[&str] = &[
    "codex", "claude", "grok", "gemini", "copilot", "served", "local",
];
const CLOSED_REASONING_LEVELS: &[&str] = &[
    "none", "minimal", "low", "medium", "high", "xhigh", "max",
];
const CLI_USAGE_READERS: &[&str] = &["claude", "codex", "grok", "none"];
const ACP_USAGE_READERS: &[&str] = &["acp", "claude", "codex", "grok", "gemini", "none"];

/// Validated ACP `config_options` mapping from `.gdd-controller/schemas/models.schema.json`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ValidatedAcpConfigOptions {
    pub model: Option<Option<String>>,
    pub reasoning: Option<Option<String>>,
    pub mode: Option<Option<String>>,
}

/// Validated CLI custom provider description (`protocol` omitted or `"cli"`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedCliProviderDesc {
    pub command: String,
    pub launch: Vec<String>,
    pub read_only: Option<Vec<String>>,
    pub workspace_write: Vec<String>,
    pub reasoning: BTreeMap<String, Vec<String>>,
    pub usage: String,
    pub api_key_env: Option<String>,
}

/// Validated ACP custom provider description (`protocol: "acp"`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedAcpProviderDesc {
    pub command: String,
    pub args: Vec<String>,
    pub read_only: Option<String>,
    pub workspace_write: String,
    pub config_options: ValidatedAcpConfigOptions,
    pub usage: String,
    pub api_key_env: Option<String>,
}

/// Closed discriminated union for custom described entries in `models.json` `providers`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ValidatedProviderDesc {
    Cli(ValidatedCliProviderDesc),
    Acp(ValidatedAcpProviderDesc),
}

/// Single-pass placeholder substitution (`{token}`) so substituted values are never re-scanned.
// governs: B-74ab0d91, B-f8c74d39
pub fn substitute_tokens_one_pass(word: &str, replacements: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(word.len());
    let mut i = 0;
    while i < word.len() {
        let rest = &word[i..];
        if rest.starts_with('{') {
            if let Some(close_rel) = rest.find('}') {
                let token = &rest[..=close_rel];
                if let Some((_, val)) = replacements.iter().find(|(k, _)| *k == token) {
                    out.push_str(val);
                    i += token.len();
                    continue;
                }
            }
        }
        let ch = rest.chars().next().expect("non-empty slice");
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Validates every entry in a JSON `providers` object strictly against
/// `.gdd-controller/schemas/models.schema.json`.
// governs: B-74ab0d91, B-f8c74d39
pub fn validate_models_providers_value(
    val: &Value,
    path_label: &str,
) -> Result<BTreeMap<String, ValidatedProviderDesc>, CoreError> {
    let obj = val.as_object().ok_or_else(|| CoreError::MigrationSourceInvalid {
        detail: format!("models.json providers must be a JSON object in {path_label}"),
    })?;
    let mut map = BTreeMap::new();
    for (k, v) in obj {
        map.insert(k.clone(), v.clone());
    }
    validate_models_providers_map(&map, path_label)
}

/// Validates every entry in a `BTreeMap<String, Value>` `providers` map strictly against
/// `.gdd-controller/schemas/models.schema.json`.
// governs: B-74ab0d91, B-f8c74d39
pub fn validate_models_providers_map(
    providers: &BTreeMap<String, Value>,
    path_label: &str,
) -> Result<BTreeMap<String, ValidatedProviderDesc>, CoreError> {
    let mut out = BTreeMap::new();
    for (name, desc_val) in providers {
        validate_provider_name(name, path_label)?;
        let desc = parse_single_provider_desc(name, desc_val, path_label)?;
        out.insert(name.clone(), desc);
    }
    Ok(out)
}

/// Enforces `permissions.read_only != null` when a custom provider is placed in a read-only role,
/// and for `certifier` CLI providers additionally refuses empty `permissions.read_only: []`
/// (matching `.gdd-controller/lib/models.mjs` `providerPlacementErrors`).
// governs: B-74ab0d91, B-f8c74d39
pub fn validate_provider_role_placement(
    role: &str,
    provider_name: &str,
    desc: &ValidatedProviderDesc,
    path_label: &str,
) -> Result<(), CoreError> {
    if role == "certifier" {
        match desc {
            ValidatedProviderDesc::Cli(c) => match &c.read_only {
                None => {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "provider {provider_name:?} has read_only=null and cannot be placed in certifier role in {path_label}"
                        ),
                    });
                }
                Some(words) if words.is_empty() => {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "provider {provider_name:?} has empty permissions.read_only words and cannot be placed in certifier role in {path_label}"
                        ),
                    });
                }
                Some(_) => {}
            },
            ValidatedProviderDesc::Acp(a) => {
                if a.read_only.is_none() {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "provider {provider_name:?} has read_only=null and cannot be placed in certifier role in {path_label}"
                        ),
                    });
                }
            }
        }
        return Ok(());
    }
    let is_readonly = role != "coder";
    if is_readonly {
        let allows_ro = match desc {
            ValidatedProviderDesc::Cli(c) => c.read_only.is_some(),
            ValidatedProviderDesc::Acp(a) => a.read_only.is_some(),
        };
        if !allows_ro {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "provider {provider_name:?} has read_only=null and cannot be placed in read-only role {role:?} in {path_label}"
                ),
            });
        }
    }
    Ok(())
}

/// Validates a rung `model` identifier against `.gdd-controller/schemas/models.schema.json`
/// (`^[A-Za-z0-9@][A-Za-z0-9._:/+@-]*$`).
// governs: B-74ab0d91, B-f8c74d39
pub fn validate_model_name(model: &str, path_label: &str) -> Result<(), CoreError> {
    let mut chars = model.chars();
    let valid = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphanumeric() || c == '@')
        && chars.all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '+' | '@' | '-')
        });
    if !valid {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "invalid rung model {model:?} in {path_label}: must match ^[A-Za-z0-9@][A-Za-z0-9._:/+@-]*$"
            ),
        });
    }
    Ok(())
}

/// Verifies a rung's `protocol` matches the described provider kind.
// governs: B-74ab0d91, B-f8c74d39
pub fn validate_provider_protocol_compat(
    effective_proto: &str,
    provider_name: &str,
    desc: &ValidatedProviderDesc,
    path_label: &str,
) -> Result<(), CoreError> {
    let valid = match (desc, effective_proto) {
        (ValidatedProviderDesc::Cli(_), "exec") => true,
        (ValidatedProviderDesc::Acp(_), "acp-v1") => true,
        _ => false,
    };
    if !valid {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "rung protocol {effective_proto:?} is incompatible with provider {provider_name:?} in {path_label}"
            ),
        });
    }
    Ok(())
}

fn validate_provider_name(name: &str, path_label: &str) -> Result<(), CoreError> {
    let mut chars = name.chars();
    let valid_chars = chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !valid_chars || RESERVED_PROVIDER_NAMES.contains(&name) {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "invalid custom provider name {name:?} in {path_label}: must match ^[a-z][a-z0-9-]*$ and not be reserved"
            ),
        });
    }
    Ok(())
}

fn validate_provider_command_name(cmd: &str, field: &str, path_label: &str) -> Result<(), CoreError> {
    let mut chars = cmd.chars();
    let valid = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'));
    if !valid {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!(
                "provider {field} {cmd:?} in {path_label} must match ^[A-Za-z0-9][A-Za-z0-9._+-]*$"
            ),
        });
    }
    Ok(())
}

fn check_exact_object_keys(
    obj: &Map<String, Value>,
    field: &str,
    required: &[&str],
    optional: &[&str],
    path_label: &str,
) -> Result<(), CoreError> {
    for key in obj.keys() {
        if !required.contains(&key.as_str()) && !optional.contains(&key.as_str()) {
            let label = if field.is_empty() {
                key.clone()
            } else {
                format!("{field}.{key}")
            };
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("unexpected field {label:?} in provider description in {path_label}"),
            });
        }
    }
    for req in required {
        if !obj.contains_key(*req) {
            let label = if field.is_empty() {
                (*req).to_string()
            } else {
                format!("{field}.{req}")
            };
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("missing required field {label:?} in provider description in {path_label}"),
            });
        }
    }
    Ok(())
}

fn validate_provider_words_array(
    val: &Value,
    field: &str,
    allowed_word_tokens: &[&str],
    allow_list_tokens: bool,
    path_label: &str,
) -> Result<Vec<String>, CoreError> {
    let arr = val.as_array().ok_or_else(|| CoreError::MigrationSourceInvalid {
        detail: format!("provider {field} must be a list of strings in {path_label}"),
    })?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let word = item.as_str().ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!("provider {field} must contain only strings in {path_label}"),
        })?;
        if word.contains('\0') {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("provider {field} contains NUL character in {path_label}"),
            });
        }
        if allow_list_tokens && matches!(word, "{permissions}" | "{reasoning}") {
            out.push(word.to_string());
            continue;
        }
        let mut rest = word;
        while let Some(open) = rest.find('{') {
            let after_open = &rest[open..];
            if let Some(close) = after_open.find('}') {
                let inner = &after_open[1..close];
                if !inner.contains('{') {
                    let token = &after_open[..=close];
                    if !allowed_word_tokens.contains(&token) {
                        return Err(CoreError::MigrationSourceInvalid {
                            detail: format!(
                                "provider {field} references unsupported placeholder {token:?} in {path_label}"
                            ),
                        });
                    }
                    rest = &after_open[close + 1..];
                    continue;
                }
            }
            rest = &after_open[1..];
        }
        out.push(word.to_string());
    }
    Ok(out)
}

fn parse_single_provider_desc(
    name: &str,
    desc_val: &Value,
    path_label: &str,
) -> Result<ValidatedProviderDesc, CoreError> {
    let obj = desc_val.as_object().ok_or_else(|| CoreError::MigrationSourceInvalid {
        detail: format!("providers.{name} must be a JSON object in {path_label}"),
    })?;
    let scope = format!("providers.{name}");
    let protocol = match obj.get("protocol") {
        None => "cli",
        Some(v) => v.as_str().ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.protocol must be \"cli\" or \"acp\" in {path_label}"),
        })?,
    };
    if protocol != "cli" && protocol != "acp" {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.protocol {protocol:?} must be \"cli\" or \"acp\" in {path_label}"),
        });
    }

    let api_key_env = match obj.get("api_key_env") {
        None => None,
        Some(v) => {
            let s = v.as_str().ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!("{scope}.api_key_env must be a string in {path_label}"),
            })?;
            validate_api_key_env(s, Path::new(path_label))?;
            Some(s.to_string())
        }
    };

    if protocol == "acp" {
        check_exact_object_keys(
            obj,
            &scope,
            &["protocol", "command", "permissions", "usage"],
            &["args", "config_options", "api_key_env"],
            path_label,
        )?;
        let command = obj["command"]
            .as_str()
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!("{scope}.command must be a string in {path_label}"),
            })?
            .to_string();
        validate_provider_command_name(&command, &format!("{scope}.command"), path_label)?;

        let mut args = Vec::new();
        if let Some(args_val) = obj.get("args") {
            let arr = args_val.as_array().ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!("{scope}.args must be a string array in {path_label}"),
            })?;
            for item in arr {
                let s = item.as_str().ok_or_else(|| CoreError::MigrationSourceInvalid {
                    detail: format!("{scope}.args elements must be strings in {path_label}"),
                })?;
                if s.is_empty() || s.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') {
                    return Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "{scope}.args elements must be non-empty without NUL or newlines in {path_label}"
                        ),
                    });
                }
                args.push(s.to_string());
            }
        }

        let perms_obj = obj["permissions"].as_object().ok_or_else(|| {
            CoreError::MigrationSourceInvalid {
                detail: format!("{scope}.permissions must be an object in {path_label}"),
            }
        })?;
        check_exact_object_keys(
            perms_obj,
            &format!("{scope}.permissions"),
            &["read_only", "workspace_write"],
            &[],
            path_label,
        )?;
        let read_only = match &perms_obj["read_only"] {
            Value::Null => None,
            Value::String(s) if matches!(s.as_str(), "plan" | "deny-all") => Some(s.clone()),
            _ => {
                return Err(CoreError::MigrationSourceInvalid {
                    detail: format!(
                        "{scope}.permissions.read_only must be null, \"plan\", or \"deny-all\" in {path_label}"
                    ),
                });
            }
        };
        let workspace_write = perms_obj["workspace_write"]
            .as_str()
            .filter(|s| matches!(*s, "accept-edits" | "allow-all"))
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!(
                    "{scope}.permissions.workspace_write must be \"accept-edits\" or \"allow-all\" in {path_label}"
                ),
            })?
            .to_string();

        let mut config_options = ValidatedAcpConfigOptions::default();
        if let Some(cfg_val) = obj.get("config_options") {
            let cfg_obj = cfg_val.as_object().ok_or_else(|| {
                CoreError::MigrationSourceInvalid {
                    detail: format!("{scope}.config_options must be an object in {path_label}"),
                }
            })?;
            check_exact_object_keys(
                cfg_obj,
                &format!("{scope}.config_options"),
                &[],
                &["model", "reasoning", "mode"],
                path_label,
            )?;
            let parse_opt = |key: &str| -> Result<Option<Option<String>>, CoreError> {
                match cfg_obj.get(key) {
                    None => Ok(None),
                    Some(Value::Null) => Ok(Some(None)),
                    Some(Value::String(s))
                        if !s.is_empty() && !s.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') =>
                    {
                        Ok(Some(Some(s.clone())))
                    }
                    _ => Err(CoreError::MigrationSourceInvalid {
                        detail: format!(
                            "{scope}.config_options.{key} must be null or a non-empty string without control chars in {path_label}"
                        ),
                    }),
                }
            };
            config_options.model = parse_opt("model")?;
            config_options.reasoning = parse_opt("reasoning")?;
            config_options.mode = parse_opt("mode")?;
        }

        let usage = obj["usage"]
            .as_str()
            .filter(|s| ACP_USAGE_READERS.contains(s))
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!("{scope}.usage is invalid in {path_label}"),
            })?
            .to_string();

        return Ok(ValidatedProviderDesc::Acp(ValidatedAcpProviderDesc {
            command,
            args,
            read_only,
            workspace_write,
            config_options,
            usage,
            api_key_env,
        }));
    }

    // CLI provider description
    check_exact_object_keys(
        obj,
        &scope,
        &["command", "launch", "permissions", "reasoning", "usage"],
        &["protocol", "api_key_env"],
        path_label,
    )?;
    let command = obj["command"]
        .as_str()
        .ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.command must be a string in {path_label}"),
        })?
        .to_string();
    validate_provider_command_name(&command, &format!("{scope}.command"), path_label)?;

    let mut allowed_launch_tokens = vec!["{model}", "{workspace}", "{prompt}"];
    if api_key_env.is_some() {
        allowed_launch_tokens.push("{api_key_env}");
    }
    let launch = validate_provider_words_array(
        &obj["launch"],
        &format!("{scope}.launch"),
        &allowed_launch_tokens,
        true,
        path_label,
    )?;
    if launch.is_empty() {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.launch must not be empty in {path_label}"),
        });
    }
    if !launch.iter().any(|w| w == "{permissions}") {
        return Err(CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.launch must include whole word \"{{permissions}}\" in {path_label}"),
        });
    }
    for required_tok in ["{model}", "{prompt}"] {
        if !launch.iter().any(|w| w.contains(required_tok)) {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!("{scope}.launch must reference {required_tok} in {path_label}"),
            });
        }
    }

    let perms_obj = obj["permissions"].as_object().ok_or_else(|| {
        CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.permissions must be an object in {path_label}"),
        }
    })?;
    check_exact_object_keys(
        perms_obj,
        &format!("{scope}.permissions"),
        &["read_only", "workspace_write"],
        &[],
        path_label,
    )?;
    let read_only = match &perms_obj["read_only"] {
        Value::Null => None,
        other => Some(validate_provider_words_array(
            other,
            &format!("{scope}.permissions.read_only"),
            &["{model}", "{workspace}"],
            false,
            path_label,
        )?),
    };
    let workspace_write = validate_provider_words_array(
        &perms_obj["workspace_write"],
        &format!("{scope}.permissions.workspace_write"),
        &["{model}", "{workspace}"],
        false,
        path_label,
    )?;

    let reasoning_obj = obj["reasoning"].as_object().ok_or_else(|| {
        CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.reasoning must be an object in {path_label}"),
        }
    })?;
    check_exact_object_keys(
        reasoning_obj,
        &format!("{scope}.reasoning"),
        CLOSED_REASONING_LEVELS,
        &[],
        path_label,
    )?;
    let mut reasoning = BTreeMap::new();
    for lvl in CLOSED_REASONING_LEVELS {
        let words = validate_provider_words_array(
            &reasoning_obj[*lvl],
            &format!("{scope}.reasoning.{lvl}"),
            &["{model}", "{workspace}"],
            false,
            path_label,
        )?;
        reasoning.insert((*lvl).to_string(), words);
    }

    let usage = obj["usage"]
        .as_str()
        .filter(|s| CLI_USAGE_READERS.contains(s))
        .ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!("{scope}.usage is invalid in {path_label}"),
        })?
        .to_string();

    Ok(ValidatedProviderDesc::Cli(ValidatedCliProviderDesc {
        command,
        launch,
        read_only,
        workspace_write,
        reasoning,
        usage,
        api_key_env,
    }))
}

fn expand_cli_provider_rung_command(
    desc: &ValidatedCliProviderDesc,
    role: &str,
    model: &str,
    reasoning: &str,
) -> Result<Vec<String>, CoreError> {
    validate_model_name(model, "provider rung")?;
    let is_readonly = role != "coder";
    let perm_words = if is_readonly {
        let words = desc.read_only.as_ref().ok_or_else(|| CoreError::MigrationSourceInvalid {
            detail: format!(
                "provider {:?} has read_only=null for read-only role {role:?}",
                desc.command
            ),
        })?;
        if role == "certifier" && words.is_empty() {
            return Err(CoreError::MigrationSourceInvalid {
                detail: format!(
                    "provider {:?} has empty permissions.read_only words for certifier role",
                    desc.command
                ),
            });
        }
        words
    } else {
        &desc.workspace_write
    };
    let reasoning_words = &desc.reasoning[reasoning];
    let mut tokens: Vec<(&str, &str)> = vec![("{model}", model)];
    if let Some(ref env_name) = desc.api_key_env {
        tokens.push(("{api_key_env}", env_name.as_str()));
    }
    let mut out = Vec::with_capacity(1 + desc.launch.len());
    out.push(desc.command.clone());
    for word in &desc.launch {
        if word == "{permissions}" {
            for pw in perm_words {
                out.push(substitute_tokens_one_pass(pw, &tokens));
            }
        } else if word == "{reasoning}" {
            for rw in reasoning_words {
                out.push(substitute_tokens_one_pass(rw, &tokens));
            }
        } else {
            out.push(substitute_tokens_one_pass(word, &tokens));
        }
    }
    Ok(out)
}
