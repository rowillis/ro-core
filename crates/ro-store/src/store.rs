//! Canonical `.ro/` store layout, typed records, and locked durable operations.
// governs: B-29645faa, B-7e012129, B-74ab0d91, B-945b55cd, B-f8c74d39, B-6da78d5f

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};

use crate::atomic::{append_jsonl_event, atomic_write_json, read_json, read_jsonl_events};
use crate::error::StoreError;
use crate::index::RoIndex;
use crate::lock::{LockGuard, OsLockHandle, DEFAULT_LOCK_TIMEOUT};

pub const STORE_SCHEMA_VERSION: &str = "1.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalStatus {
    Active,
    Paused,
    Blocked,
    AwaitingHuman,
    Satisfied,
    Accepted,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BehaviorStatus {
    Active,
    Retired,
    Defect,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GoalRecord {
    pub schema_version: String,
    pub goal_id: String,
    pub title: String,
    pub status: GoalStatus,
    pub outcome_id: String,
    pub provenance: Option<GoalProvenance>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BehaviorAcknowledgment {
    pub commit_sha: String,
    pub acknowledged_at: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BehaviorRecord {
    pub schema_version: String,
    pub behavior_id: String,
    pub outcome_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub supports: Vec<String>,
    pub statement: String,
    pub status: BehaviorStatus,
    pub applies_to: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_acknowledged: Option<BehaviorAcknowledgment>,
    pub created_at: String,
    pub updated_at: String,
}

impl BehaviorRecord {
    pub fn supported_outcome_ids(&self) -> Vec<&str> {
        if self.supports.is_empty() {
            if self.outcome_id.trim().is_empty() {
                Vec::new()
            } else {
                vec![self.outcome_id.as_str()]
            }
        } else {
            self.supports.iter().map(String::as_str).collect()
        }
    }

    pub fn supports_outcome(&self, outcome_id: &str) -> bool {
        self.outcome_id == outcome_id || self.supports.iter().any(|oid| oid == outcome_id)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EventRecord {
    pub schema_version: String,
    pub event_id: String,
    pub goal_id: String,
    pub event_type: String,
    pub actor: String,
    pub timestamp: String,
    pub payload: Value,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct GoalFilter {
    pub status: Option<GoalStatus>,
    pub outcome_id: Option<String>,
    pub provenance_kind: Option<GoalProvenanceKind>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct BehaviorFilter {
    pub status: Option<BehaviorStatus>,
    pub outcome_id: Option<String>,
    pub applies_to: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct EventFilter {
    pub goal_id: Option<String>,
    pub event_type: Option<String>,
    pub actor: Option<String>,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct RebuildStats {
    pub goals: usize,
    pub behaviors: usize,
    pub events: usize,
}

fn validate_schema_version(version: &str) -> Result<(), StoreError> {
    if version != STORE_SCHEMA_VERSION {
        return Err(StoreError::SchemaViolation {
            detail: format!(
                "unsupported schema_version {version:?}; expected {STORE_SCHEMA_VERSION:?}"
            ),
        });
    }
    Ok(())
}

pub(crate) fn validate_safe_id(label: &str, id: &str) -> Result<(), StoreError> {
    if id.is_empty()
        || id.trim().is_empty()
        || id == "."
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.contains('\0')
    {
        return Err(StoreError::SchemaViolation {
            detail: format!("invalid {label}: {id:?}"),
        });
    }
    Ok(())
}

impl GoalRecord {
    pub fn validate(&self) -> Result<(), StoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("goal_id", &self.goal_id)?;
        if let Some(prov) = &self.provenance {
            prov.validate().map_err(|err| StoreError::SchemaViolation {
                detail: err.to_string(),
            })?;
        }
        Ok(())
    }
}

impl BehaviorRecord {
    pub fn validate(&self) -> Result<(), StoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("behavior_id", &self.behavior_id)?;
        if !self.supports.is_empty() {
            let mut seen = std::collections::BTreeSet::new();
            for oid in &self.supports {
                validate_safe_id("supports outcome_id", oid)?;
                if !seen.insert(oid.as_str()) {
                    return Err(StoreError::SchemaViolation {
                        detail: format!(
                            "behavior {} has duplicate outcome_id {:?} in supports",
                            self.behavior_id, oid
                        ),
                    });
                }
            }
            if !self.supports.iter().any(|oid| oid == &self.outcome_id) {
                return Err(StoreError::SchemaViolation {
                    detail: format!(
                        "behavior {} supports list must include primary outcome_id {:?}",
                        self.behavior_id, self.outcome_id
                    ),
                });
            }
        }
        if let Some(ack) = &self.last_acknowledged {
            if ack.commit_sha.trim().is_empty() {
                return Err(StoreError::SchemaViolation {
                    detail: format!(
                        "behavior {} last_acknowledged commit_sha must not be empty",
                        self.behavior_id
                    ),
                });
            }
            if ack.acknowledged_at.trim().is_empty() {
                return Err(StoreError::SchemaViolation {
                    detail: format!(
                        "behavior {} last_acknowledged acknowledged_at must not be empty",
                        self.behavior_id
                    ),
                });
            }
            if ack.reason.trim().is_empty() {
                return Err(StoreError::SchemaViolation {
                    detail: format!(
                        "behavior {} last_acknowledged reason must not be empty",
                        self.behavior_id
                    ),
                });
            }
        }
        Ok(())
    }
}

impl EventRecord {
    pub fn validate(&self) -> Result<(), StoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("event_id", &self.event_id)?;
        validate_safe_id("goal_id", &self.goal_id)?;
        Ok(())
    }
}

/// Durable local `.ro/` store combining OS kernel FD locks, `fsync`ed atomic persistence, and
/// a disposable SQLite WAL `ro-index`.
pub struct RoStore {
    ro_dir: PathBuf,
    index: RoIndex,
}

impl RoStore {
    pub fn open(workspace_root: impl AsRef<Path>) -> Result<Self, StoreError> {
        let ro_dir = workspace_root.as_ref().join(".ro");
        let goals_dir = ro_dir.join("goals");
        let behaviors_dir = ro_dir.join("behaviors");
        let db_path = ro_dir.join("ro-index.sqlite");
        fs::create_dir_all(&goals_dir)?;
        fs::create_dir_all(&behaviors_dir)?;

        let canonical_exists = has_canonical_indexable_state(&goals_dir, &behaviors_dir)?;
        let _guard = OsLockHandle::acquire_exclusive(ro_dir.join(".store.lock"), DEFAULT_LOCK_TIMEOUT)?;
        let db_existed = db_path.exists();
        let index = RoIndex::open(&db_path)?;
        if canonical_exists {
            let needs_rebuild = if !db_existed {
                true
            } else {
                index.query_goals(&GoalFilter::default())?.is_empty()
                    && index.query_behaviors(&BehaviorFilter::default())?.is_empty()
            };
            if needs_rebuild {
                if let Err(err) = index.rebuild_from_canonical_unlocked(&ro_dir) {
                    drop(index);
                    remove_sqlite_index_files(&ro_dir);
                    return Err(err);
                }
            }
        }
        Ok(Self { ro_dir, index })
    }

    pub fn ro_dir(&self) -> &Path {
        &self.ro_dir
    }

    pub fn index(&self) -> &RoIndex {
        &self.index
    }

    pub fn lock_exclusive(&self, timeout: Duration) -> Result<LockGuard, StoreError> {
        OsLockHandle::acquire_exclusive(self.ro_dir.join(".store.lock"), timeout)
    }

    pub fn write_goal(&self, goal: &GoalRecord) -> Result<(), StoreError> {
        let _guard = self.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        self.write_goal_locked(goal)
    }

    pub fn write_goal_locked(&self, goal: &GoalRecord) -> Result<(), StoreError> {
        goal.validate()?;
        let goal_path = self.ro_dir.join("goals").join(&goal.goal_id).join("goal.json");
        atomic_write_json(&goal_path, goal)?;
        self.index.upsert_goal(goal)?;
        Ok(())
    }

    pub fn read_goal(&self, goal_id: &str) -> Result<GoalRecord, StoreError> {
        validate_safe_id("goal_id", goal_id)?;
        let goal_path = self.ro_dir.join("goals").join(goal_id).join("goal.json");
        let goal: GoalRecord = read_json(&goal_path)?;
        goal.validate()?;
        if goal.goal_id != goal_id {
            return Err(StoreError::SchemaViolation {
                detail: format!(
                    "goal_id mismatch: expected {goal_id:?}, found {:?}",
                    goal.goal_id
                ),
            });
        }
        Ok(goal)
    }

    pub fn write_behavior(&self, behavior: &BehaviorRecord) -> Result<(), StoreError> {
        let _guard = self.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        self.write_behavior_locked(behavior)
    }

    pub fn write_behavior_locked(&self, behavior: &BehaviorRecord) -> Result<(), StoreError> {
        behavior.validate()?;
        let path = self
            .ro_dir
            .join("behaviors")
            .join(format!("{}.json", behavior.behavior_id));
        atomic_write_json(&path, behavior)?;
        self.index.upsert_behavior(behavior)?;
        Ok(())
    }

    pub fn read_behavior(&self, behavior_id: &str) -> Result<BehaviorRecord, StoreError> {
        validate_safe_id("behavior_id", behavior_id)?;
        let path = self
            .ro_dir
            .join("behaviors")
            .join(format!("{behavior_id}.json"));
        let behavior: BehaviorRecord = read_json(&path)?;
        behavior.validate()?;
        if behavior.behavior_id != behavior_id {
            return Err(StoreError::SchemaViolation {
                detail: format!(
                    "behavior_id mismatch: expected {behavior_id:?}, found {:?}",
                    behavior.behavior_id
                ),
            });
        }
        Ok(behavior)
    }

    pub fn append_event(&self, event: &EventRecord) -> Result<(), StoreError> {
        let _guard = self.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        self.append_event_locked(event)
    }

    pub fn append_event_locked(&self, event: &EventRecord) -> Result<(), StoreError> {
        event.validate()?;
        let events_path = self
            .ro_dir
            .join("goals")
            .join(&event.goal_id)
            .join("events.jsonl");
        append_jsonl_event(&events_path, event)?;
        self.index.insert_event(event)?;
        Ok(())
    }

    pub fn read_events(&self, goal_id: &str) -> Result<Vec<EventRecord>, StoreError> {
        validate_safe_id("goal_id", goal_id)?;
        let events_path = self.ro_dir.join("goals").join(goal_id).join("events.jsonl");
        let events: Vec<EventRecord> = read_jsonl_events(&events_path)?;
        for event in &events {
            event.validate()?;
            if event.goal_id != goal_id {
                return Err(StoreError::SchemaViolation {
                    detail: format!(
                        "event goal_id mismatch: expected {goal_id:?}, found {:?}",
                        event.goal_id
                    ),
                });
            }
        }
        Ok(events)
    }

    pub fn rebuild_index(&self) -> Result<RebuildStats, StoreError> {
        let _guard = self.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        self.index.rebuild_from_canonical_unlocked(&self.ro_dir)
    }

    /// Canonical path to an idea JSON file under `.ro/ideas/<idea_id>.json`.
    pub fn idea_json_path(&self, idea_id: &str) -> Result<PathBuf, StoreError> {
        validate_safe_id("idea_id", idea_id)?;
        Ok(self.ro_dir.join("ideas").join(format!("{idea_id}.json")))
    }

    /// Canonical path to a plan metadata JSON file under `.ro/plans/<plan_id>.json`.
    pub fn plan_json_path(&self, plan_id: &str) -> Result<PathBuf, StoreError> {
        validate_safe_id("plan_id", plan_id)?;
        Ok(self.ro_dir.join("plans").join(format!("{plan_id}.json")))
    }

    /// Canonical path to a plan markdown document under `.ro/plans/<plan_id>.md`.
    pub fn plan_markdown_path(&self, plan_id: &str) -> Result<PathBuf, StoreError> {
        validate_safe_id("plan_id", plan_id)?;
        Ok(self.ro_dir.join("plans").join(format!("{plan_id}.md")))
    }

    /// Atomically persists paired plan markdown content at `.ro/plans/<plan_id>.md`.
    /// Caller must hold `.store.lock`.
    pub fn write_plan_markdown_locked(
        &self,
        plan_id: &str,
        markdown: &str,
    ) -> Result<PathBuf, StoreError> {
        let path = self.plan_markdown_path(plan_id)?;
        crate::atomic::atomic_write_bytes(&path, markdown.as_bytes())?;
        Ok(path)
    }

    /// Reads paired plan markdown content from `.ro/plans/<plan_id>.md` if present.
    pub fn read_plan_markdown(&self, plan_id: &str) -> Result<Option<String>, StoreError> {
        let path = self.plan_markdown_path(plan_id)?;
        if !path.is_file() {
            return Ok(None);
        }
        let bytes = fs::read(&path)?;
        let text = String::from_utf8(bytes).map_err(|err| StoreError::SchemaViolation {
            detail: format!("plan markdown {} is not valid UTF-8: {err}", path.display()),
        })?;
        Ok(Some(text))
    }
}

fn remove_sqlite_index_files(ro_dir: &Path) {
    for suffix in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
        let p = ro_dir.join(suffix);
        if p.exists() {
            let _ = fs::remove_file(p);
        }
    }
}

fn has_canonical_indexable_state(goals_dir: &Path, behaviors_dir: &Path) -> Result<bool, StoreError> {
    if goals_dir.is_dir() {
        for entry in fs::read_dir(goals_dir)? {
            let path = entry?.path();
            if path.is_dir() && (path.join("goal.json").exists() || path.join("events.jsonl").exists())
            {
                return Ok(true);
            }
        }
    }
    if behaviors_dir.is_dir() {
        for entry in fs::read_dir(behaviors_dir)? {
            let path = entry?.path();
            if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("json") {
                return Ok(true);
            }
        }
    }
    Ok(false)
}
