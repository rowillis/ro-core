//! Deterministic, fail-closed `.gdd/` -> `.ro/` importer (`ro migrate-from-gdd`).
//!
//! Enforces `SC-0004`:
//! - Closed set of imported top-level `.gdd/` entries:
//!   `areas`, `behaviors`, `goals`, `ideas`, `outcomes`, `plans`, `models.json`, `tests.json`,
//!   `envelope.json`, `envelope.events.jsonl`, `test-inputs.json`, `test-inputs.events.jsonl`,
//!   `certification.json`, `autonomy.json`
//! - Closed set of deferred `32.1.3` entries (cleanly skipped and listed):
//!   `releases`, `usage`, `prices.json`, `sessions`, `test-runs`, `runs`, `reviews`,
//!   `close-attempts`, `context.json`, `storage.json`, `.certify-last.json`,
//!   `.certify-receipts.json`, `session-todo.md`, `.sessions.lock`
//! - Closed set of OS metadata entries (ignored):
//!   `.DS_Store`, `Thumbs.db`, `desktop.ini`
//! - Fails closed with `migration_source_invalid` on ANY unrecognized top-level entry or
//!   malformed imported record BEFORE writing anything to `.ro/`, and never modifies `.gdd/`.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use ro_authority::verifier::AuthorityVerifier;
use ro_store::atomic::{atomic_write_bytes, atomic_write_json};
use ro_store::store::{
    BehaviorRecord, BehaviorStatus, EventRecord, GoalRecord, GoalStatus, RoStore,
    STORE_SCHEMA_VERSION,
};
use serde_json::Value;

use crate::clock::Clock;
use crate::error::CoreError;
use crate::types::{
    AreaRecord, CriterionRecord, GoalDetail, IdeaRecord, IdeaStatus, LifecycleStatus,
    MigrationReport, OutcomeRecord, PlanRecord, PlanStatus, RepoCapabilities, RepoConfig,
    WorkItemRecord, WorkItemStatus,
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
    ideas: Vec<IdeaRecord>,
    plans: Vec<(PlanRecord, Option<(String, Vec<u8>)>)>,
    goals: Vec<(GoalRecord, GoalDetail, Vec<EventRecord>)>,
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
    for (name, path) in &top_entries {
        if !staged.imported_entries.contains(name) {
            continue;
        }
        match name.as_str() {
            "areas" => stage_areas(path, &now, &mut staged.areas)?,
            "outcomes" => stage_outcomes(path, &now, &mut staged.outcomes)?,
            "behaviors" => stage_behaviors(path, &now, &mut staged.behaviors)?,
            "ideas" => stage_ideas(path, &now, &mut staged.ideas)?,
            "plans" => stage_plans(path, &now, &mut staged.plans)?,
            "goals" => stage_goals(path, &now, &staged.behaviors, &mut staged.goals)?,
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
    }
    for (name, bytes) in &staged.passthrough_files {
        atomic_write_bytes(&ro_dir.join(name), bytes)?;
    }

    // Rebuild index cleanly so SQLite WAL reflects all canonical files.
    let _ = store.rebuild_index()?;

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
        if !name.ends_with(".json") {
            continue;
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
        if !name.ends_with(".json") {
            continue;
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

fn stage_behaviors(dir: &Path, now: &str, out: &mut Vec<BehaviorRecord>) -> Result<(), CoreError> {
    for (name, path) in sorted_dir_entries(dir)? {
        if !name.ends_with(".json") {
            continue;
        }
        let obj = read_json_object(&path)?;
        let id = req_str(&obj, "id", &path)?;
        let statement = req_str(&obj, "statement", &path)?;
        let supports = str_vec(&obj, "supports");
        let outcome_id = opt_str_strict(&obj, "outcome_id", &path)?
            .filter(|s| !s.trim().is_empty())
            .or_else(|| supports.into_iter().find(|s| !s.trim().is_empty()))
            .ok_or_else(|| CoreError::MigrationSourceInvalid {
                detail: format!(
                    "behavior {id:?} in {} is missing required outcome_id / supports link",
                    path.display()
                ),
            })?;
        let status = match opt_str_strict(&obj, "status", &path)?.as_deref() {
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
        let rec = BehaviorRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            behavior_id: id,
            outcome_id,
            statement,
            status,
            applies_to: str_vec(&obj, "applies_to"),
            created_at: opt_str(&obj, "created_at").unwrap_or_else(|| now.to_string()),
            updated_at: opt_str(&obj, "updated_at").unwrap_or_else(|| now.to_string()),
        };
        rec.validate().map_err(|err| CoreError::MigrationSourceInvalid {
            detail: format!("invalid behavior in {}: {err}", path.display()),
        })?;
        out.push(rec);
    }
    Ok(())
}

fn stage_ideas(dir: &Path, now: &str, out: &mut Vec<IdeaRecord>) -> Result<(), CoreError> {
    for (name, path) in sorted_dir_entries(dir)? {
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
            continue;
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
            let title = text
                .lines()
                .find(|l| l.starts_with("# "))
                .map(|l| l.trim_start_matches("# ").trim().to_string())
                .unwrap_or_else(|| id.clone());
            let rec = PlanRecord {
                schema_version: STORE_SCHEMA_VERSION.to_string(),
                id: id.clone(),
                title,
                idea_id: None,
                status: PlanStatus::Approved,
                summary: format!("Imported legacy plan {name}"),
                markdown_path: Some(format!(".ro/plans/{name}")),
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

fn stage_goals(
    dir: &Path,
    now: &str,
    staged_behaviors: &[BehaviorRecord],
    out: &mut Vec<(GoalRecord, GoalDetail, Vec<EventRecord>)>,
) -> Result<(), CoreError> {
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

        // Read GDD 32.1.3 goal.json when present for canonical `status`, `outcomes: ["O-..."]`, and `origin`.
        let goal_json_path = goal_dir.join("goal.json");
        if goal_json_path.is_file() {
            let goal_meta = read_json_object(&goal_json_path)?;
            if let Some(raw_status) = opt_str_strict(&goal_meta, "status", &goal_json_path)? {
                goal_json_status = Some(parse_legacy_goal_status(&raw_status, &goal_json_path)?);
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
            let ntype = opt_str(node, "type").unwrap_or_default();
            match ntype.as_str() {
                "goal" => {
                    title = opt_str(node, "title").unwrap_or_else(|| goal_id.clone());
                    status = match opt_str_strict(node, "status", &graph_path)? {
                        None => GoalStatus::Active,
                        Some(raw) => parse_legacy_goal_status(&raw, &graph_path)?,
                    };
                    if let Some(canonical_status) = goal_json_status {
                        status = canonical_status;
                    }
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
                    let satisfied = matches!(
                        opt_str(node, "status").as_deref(),
                        Some("satisfied" | "done" | "passed")
                    );
                    detail.criteria.push(CriterionRecord {
                        id: cid,
                        statement: stmt,
                        satisfied,
                    });
                }
                "constraint" => {
                    if let Some(stmt) = opt_str(node, "title") {
                        detail.constraints.push(stmt);
                    }
                }
                "work_item" => {
                    let wid = opt_str(node, "id").unwrap_or_else(|| detail.next_id("WORK"));
                    let wtitle = opt_str(node, "title").unwrap_or_else(|| wid.clone());
                    let attrs = node.get("attributes").and_then(Value::as_object);
                    let wstatus = match opt_str_strict(node, "status", &graph_path)?.as_deref() {
                        None | Some("ready") | Some("pending") => WorkItemStatus::Ready,
                        Some("active") | Some("in_progress") => WorkItemStatus::Active,
                        Some("done") | Some("verified") => WorkItemStatus::Done,
                        Some("waived") => WorkItemStatus::Waived,
                        Some("blocked") | Some("failed") => WorkItemStatus::Blocked,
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
                        created_at: opt_str(node, "created_at").unwrap_or_else(|| now.to_string()),
                        updated_at: opt_str(node, "updated_at").unwrap_or_else(|| now.to_string()),
                    });
                }
                _ => {}
            }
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
                if let Some(beh) = staged_behaviors.iter().find(|b| b.behavior_id == *bid) {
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

        out.push((goal_rec, detail, events));
    }
    Ok(())
}
