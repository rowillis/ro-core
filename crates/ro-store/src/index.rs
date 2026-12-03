//! Disposable SQLite WAL `ro-index` query engine.
// governs: B-74ab0d91

use std::fs;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::atomic::{read_json, read_jsonl_events, repair_jsonl_tail};
use crate::error::StoreError;
use crate::lock::{OsLockHandle, DEFAULT_LOCK_TIMEOUT};
use crate::store::{
    BehaviorFilter, BehaviorRecord, BehaviorStatus, EventFilter, EventRecord, GoalFilter,
    GoalRecord, GoalStatus, RebuildStats,
};

fn map_sql_err(err: rusqlite::Error) -> StoreError {
    StoreError::IndexError {
        detail: err.to_string(),
    }
}

fn goal_status_str(status: GoalStatus) -> &'static str {
    match status {
        GoalStatus::Active => "active",
        GoalStatus::Paused => "paused",
        GoalStatus::Blocked => "blocked",
        GoalStatus::AwaitingHuman => "awaiting_human",
        GoalStatus::Satisfied => "satisfied",
        GoalStatus::Accepted => "accepted",
        GoalStatus::Cancelled => "cancelled",
    }
}

fn behavior_status_str(status: BehaviorStatus) -> &'static str {
    match status {
        BehaviorStatus::Active => "active",
        BehaviorStatus::Retired => "retired",
        BehaviorStatus::Defect => "defect",
    }
}

/// Disposable SQLite WAL index backing fast filtered queries over `.ro/` state.
pub struct RoIndex {
    conn: Connection,
}

impl RoIndex {
    pub fn open(db_path: &Path) -> Result<Self, StoreError> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(db_path).map_err(map_sql_err)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS goals (
                goal_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                outcome_id TEXT NOT NULL,
                provenance_kind TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_goals_status_outcome
                ON goals (status, outcome_id);
            CREATE INDEX IF NOT EXISTS idx_goals_provenance
                ON goals (provenance_kind);

            CREATE TABLE IF NOT EXISTS behaviors (
                behavior_id TEXT PRIMARY KEY,
                outcome_id TEXT NOT NULL,
                status TEXT NOT NULL,
                statement TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_behaviors_status_outcome
                ON behaviors (status, outcome_id);

            CREATE TABLE IF NOT EXISTS behavior_paths (
                behavior_id TEXT NOT NULL,
                path_pattern TEXT NOT NULL,
                PRIMARY KEY (behavior_id, path_pattern),
                FOREIGN KEY (behavior_id) REFERENCES behaviors(behavior_id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_behavior_paths_pattern
                ON behavior_paths (path_pattern);

            CREATE TABLE IF NOT EXISTS behavior_outcomes (
                behavior_id TEXT NOT NULL,
                outcome_id TEXT NOT NULL,
                PRIMARY KEY (behavior_id, outcome_id),
                FOREIGN KEY (behavior_id) REFERENCES behaviors(behavior_id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_behavior_outcomes_outcome
                ON behavior_outcomes (outcome_id);

            CREATE TABLE IF NOT EXISTS events (
                event_id TEXT PRIMARY KEY,
                goal_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                actor TEXT NOT NULL,
                timestamp TEXT NOT NULL,
                json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_events_goal_type_ts
                ON events (goal_id, event_type, timestamp);
            ",
        )
        .map_err(map_sql_err)?;

        Ok(Self { conn })
    }

    pub fn journal_mode(&self) -> Result<String, StoreError> {
        let mode: Option<String> = self
            .conn
            .query_row("PRAGMA journal_mode;", [], |row| row.get(0))
            .optional()
            .map_err(map_sql_err)?;
        mode.ok_or_else(|| StoreError::IndexError {
            detail: "PRAGMA journal_mode returned no rows".to_string(),
        })
    }

    pub fn upsert_goal(&self, goal: &GoalRecord) -> Result<(), StoreError> {
        goal.validate()?;
        let json = serde_json::to_string(goal).map_err(|err| StoreError::SchemaViolation {
            detail: err.to_string(),
        })?;
        let provenance_kind = goal.provenance.as_ref().map(|p| p.kind.as_str());
        self.conn
            .execute(
                "INSERT INTO goals (goal_id, title, status, outcome_id, provenance_kind, created_at, updated_at, json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(goal_id) DO UPDATE SET
                    title = excluded.title,
                    status = excluded.status,
                    outcome_id = excluded.outcome_id,
                    provenance_kind = excluded.provenance_kind,
                    created_at = excluded.created_at,
                    updated_at = excluded.updated_at,
                    json = excluded.json",
                params![
                    goal.goal_id,
                    goal.title,
                    goal_status_str(goal.status),
                    goal.outcome_id,
                    provenance_kind,
                    goal.created_at,
                    goal.updated_at,
                    json
                ],
            )
            .map_err(map_sql_err)?;
        Ok(())
    }

    pub fn upsert_behavior(&self, behavior: &BehaviorRecord) -> Result<(), StoreError> {
        behavior.validate()?;
        let json = serde_json::to_string(behavior).map_err(|err| StoreError::SchemaViolation {
            detail: err.to_string(),
        })?;
        self.conn
            .execute(
                "INSERT INTO behaviors (behavior_id, outcome_id, status, statement, updated_at, json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(behavior_id) DO UPDATE SET
                    outcome_id = excluded.outcome_id,
                    status = excluded.status,
                    statement = excluded.statement,
                    updated_at = excluded.updated_at,
                    json = excluded.json",
                params![
                    behavior.behavior_id,
                    behavior.outcome_id,
                    behavior_status_str(behavior.status),
                    behavior.statement,
                    behavior.updated_at,
                    json
                ],
            )
            .map_err(map_sql_err)?;
        self.conn
            .execute(
                "DELETE FROM behavior_paths WHERE behavior_id = ?1",
                params![behavior.behavior_id],
            )
            .map_err(map_sql_err)?;
        for path_pattern in &behavior.applies_to {
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO behavior_paths (behavior_id, path_pattern) VALUES (?1, ?2)",
                    params![behavior.behavior_id, path_pattern],
                )
                .map_err(map_sql_err)?;
        }
        self.conn
            .execute(
                "DELETE FROM behavior_outcomes WHERE behavior_id = ?1",
                params![behavior.behavior_id],
            )
            .map_err(map_sql_err)?;
        for oid in behavior.supported_outcome_ids() {
            self.conn
                .execute(
                    "INSERT OR IGNORE INTO behavior_outcomes (behavior_id, outcome_id) VALUES (?1, ?2)",
                    params![behavior.behavior_id, oid],
                )
                .map_err(map_sql_err)?;
        }
        Ok(())
    }

    pub fn insert_event(&self, event: &EventRecord) -> Result<(), StoreError> {
        event.validate()?;
        let json = serde_json::to_string(event).map_err(|err| StoreError::SchemaViolation {
            detail: err.to_string(),
        })?;
        self.conn
            .execute(
                "INSERT INTO events (event_id, goal_id, event_type, actor, timestamp, json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(event_id) DO UPDATE SET
                    goal_id = excluded.goal_id,
                    event_type = excluded.event_type,
                    actor = excluded.actor,
                    timestamp = excluded.timestamp,
                    json = excluded.json",
                params![
                    event.event_id,
                    event.goal_id,
                    event.event_type,
                    event.actor,
                    event.timestamp,
                    json
                ],
            )
            .map_err(map_sql_err)?;
        Ok(())
    }

    pub fn query_goals(&self, filter: &GoalFilter) -> Result<Vec<GoalRecord>, StoreError> {
        let status = filter.status.map(goal_status_str);
        let provenance = filter.provenance_kind.map(|k| k.as_str());
        let mut stmt = self
            .conn
            .prepare(
                "SELECT json FROM goals
                 WHERE (?1 IS NULL OR status = ?1)
                   AND (?2 IS NULL OR outcome_id = ?2)
                   AND (?3 IS NULL OR provenance_kind = ?3)
                 ORDER BY goal_id ASC",
            )
            .map_err(map_sql_err)?;

        let rows = stmt
            .query_map(
                params![status, filter.outcome_id.as_deref(), provenance],
                |row| row.get::<_, String>(0),
            )
            .map_err(map_sql_err)?;

        let mut results = Vec::new();
        for row in rows {
            let raw = row.map_err(map_sql_err)?;
            let parsed: GoalRecord =
                serde_json::from_str(&raw).map_err(|err| StoreError::SchemaViolation {
                    detail: err.to_string(),
                })?;
            parsed.validate()?;
            results.push(parsed);
        }
        Ok(results)
    }

    pub fn query_behaviors(
        &self,
        filter: &BehaviorFilter,
    ) -> Result<Vec<BehaviorRecord>, StoreError> {
        let status = filter.status.map(behavior_status_str);
        let mut stmt = self
            .conn
            .prepare(
                "SELECT b.json FROM behaviors b
                 WHERE (?1 IS NULL OR b.status = ?1)
                   AND (
                        ?2 IS NULL
                        OR b.outcome_id = ?2
                        OR EXISTS (
                            SELECT 1 FROM behavior_outcomes bo
                            WHERE bo.behavior_id = b.behavior_id
                              AND bo.outcome_id = ?2
                        )
                   )
                   AND (
                        ?3 IS NULL OR EXISTS (
                            SELECT 1 FROM behavior_paths bp
                            WHERE bp.behavior_id = b.behavior_id
                              AND bp.path_pattern = ?3
                        )
                   )
                 ORDER BY b.behavior_id ASC",
            )
            .map_err(map_sql_err)?;

        let rows = stmt
            .query_map(
                params![
                    status,
                    filter.outcome_id.as_deref(),
                    filter.applies_to.as_deref()
                ],
                |row| row.get::<_, String>(0),
            )
            .map_err(map_sql_err)?;

        let mut results = Vec::new();
        for row in rows {
            let raw = row.map_err(map_sql_err)?;
            let parsed: BehaviorRecord =
                serde_json::from_str(&raw).map_err(|err| StoreError::SchemaViolation {
                    detail: err.to_string(),
                })?;
            parsed.validate()?;
            results.push(parsed);
        }
        Ok(results)
    }

    pub fn query_events(&self, filter: &EventFilter) -> Result<Vec<EventRecord>, StoreError> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT json FROM events
                 WHERE (?1 IS NULL OR goal_id = ?1)
                   AND (?2 IS NULL OR event_type = ?2)
                   AND (?3 IS NULL OR actor = ?3)
                 ORDER BY timestamp ASC, event_id ASC",
            )
            .map_err(map_sql_err)?;

        let rows = stmt
            .query_map(
                params![
                    filter.goal_id.as_deref(),
                    filter.event_type.as_deref(),
                    filter.actor.as_deref()
                ],
                |row| row.get::<_, String>(0),
            )
            .map_err(map_sql_err)?;

        let mut results = Vec::new();
        for row in rows {
            let raw = row.map_err(map_sql_err)?;
            let parsed: EventRecord =
                serde_json::from_str(&raw).map_err(|err| StoreError::SchemaViolation {
                    detail: err.to_string(),
                })?;
            parsed.validate()?;
            results.push(parsed);
        }
        Ok(results)
    }

    /// Rebuilds the disposable SQLite WAL index cleanly from canonical `.ro/` files while
    /// acquiring the canonical `.store.lock` exclusively first.
    pub fn rebuild_from_canonical(&self, ro_dir: &Path) -> Result<RebuildStats, StoreError> {
        let _guard =
            OsLockHandle::acquire_exclusive(ro_dir.join(".store.lock"), DEFAULT_LOCK_TIMEOUT)?;
        self.rebuild_from_canonical_unlocked(ro_dir)
    }

    /// Rebuilds the disposable SQLite WAL index cleanly from canonical `.ro/` files; callers must
    /// already hold `.store.lock` exclusively.
    pub(crate) fn rebuild_from_canonical_unlocked(
        &self,
        ro_dir: &Path,
    ) -> Result<RebuildStats, StoreError> {
        let mut goals = Vec::new();
        let mut events = Vec::new();
        let goals_dir = ro_dir.join("goals");
        if goals_dir.exists() {
            let mut goal_dirs: Vec<_> = fs::read_dir(&goals_dir)?
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect();
            goal_dirs.sort();

            for goal_dir in goal_dirs {
                let dir_name = goal_dir.file_name().and_then(|n| n.to_str());
                let goal_file = goal_dir.join("goal.json");
                if goal_file.exists() {
                    let goal: GoalRecord = read_json(&goal_file)?;
                    goal.validate()?;
                    if let Some(name) = dir_name {
                        if goal.goal_id != name {
                            return Err(StoreError::SchemaViolation {
                                detail: format!(
                                    "goal_id mismatch in {}: expected {name:?}, found {:?}",
                                    goal_file.display(),
                                    goal.goal_id
                                ),
                            });
                        }
                    }
                    goals.push(goal);
                }
                let events_file = goal_dir.join("events.jsonl");
                if events_file.exists() {
                    repair_jsonl_tail(&events_file)?;
                    let goal_events: Vec<EventRecord> = read_jsonl_events(&events_file)?;
                    for event in &goal_events {
                        event.validate()?;
                        if let Some(name) = dir_name {
                            if event.goal_id != name {
                                return Err(StoreError::SchemaViolation {
                                    detail: format!(
                                        "event goal_id mismatch in {}: expected {name:?}, found {:?}",
                                        events_file.display(),
                                        event.goal_id
                                    ),
                                });
                            }
                        }
                    }
                    events.extend(goal_events);
                }
            }
        }

        let mut behaviors = Vec::new();
        let behaviors_dir = ro_dir.join("behaviors");
        if behaviors_dir.exists() {
            let mut behavior_files: Vec<_> = fs::read_dir(&behaviors_dir)?
                .collect::<Result<Vec<_>, _>>()?
                .into_iter()
                .map(|e| e.path())
                .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
                .collect();
            behavior_files.sort();

            for behavior_file in behavior_files {
                let behavior: BehaviorRecord = read_json(&behavior_file)?;
                behavior.validate()?;
                let stem = behavior_file.file_stem().and_then(|s| s.to_str());
                if let Some(name) = stem {
                    if behavior.behavior_id != name {
                        return Err(StoreError::SchemaViolation {
                            detail: format!(
                                "behavior_id mismatch in {}: expected {name:?}, found {:?}",
                                behavior_file.display(),
                                behavior.behavior_id
                            ),
                        });
                    }
                }
                behaviors.push(behavior);
            }
        }

        self.conn
            .execute_batch(
                "BEGIN IMMEDIATE;
                 DELETE FROM behavior_outcomes;
                 DELETE FROM behavior_paths;
                 DELETE FROM behaviors;
                 DELETE FROM events;
                 DELETE FROM goals;",
            )
            .map_err(map_sql_err)?;

        let apply_result: Result<(), StoreError> = (|| {
            for goal in &goals {
                self.upsert_goal(goal)?;
            }
            for behavior in &behaviors {
                self.upsert_behavior(behavior)?;
            }
            for event in &events {
                self.insert_event(event)?;
            }
            Ok(())
        })();

        match apply_result {
            Ok(()) => {
                self.conn.execute_batch("COMMIT;").map_err(map_sql_err)?;
                Ok(RebuildStats {
                    goals: goals.len(),
                    behaviors: behaviors.len(),
                    events: events.len(),
                })
            }
            Err(err) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(err)
            }
        }
    }
}
