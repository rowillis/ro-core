//! Core `.ro/` offline delivery engine (`RoEngine`).
// governs: B-29645faa, B-7e012129, B-74ab0d91, B-945b55cd, B-65bcbba4, B-f8c74d39

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use ro_authority::digest::compute_action_digest;
use ro_authority::error::AuthorityError;
use ro_authority::tty::{InteractiveConfirmationReader, NonInteractiveReader, TtyPromptRequest};
use ro_authority::verifier::{ApprovalRequest, ApprovalSubmission, AuthorityVerifier};
use ro_exec::config_pin::{
    compute_sha256_digest, verify_config_bytes, ConfigKind, ConfigPinRecord, ConfigPinStore,
    VerifiedConfig,
};
use ro_exec::env::EnvAllowlist;
use ro_exec::runner::{CommandSpec, ZeroShellRunner};
use ro_exec::scratch::ScratchDir;
use ro_store::atomic::{atomic_write_json, atomic_write_new_json, read_json, read_jsonl_events};
use ro_store::lock::{LockGuard, OsLockHandle, DEFAULT_LOCK_TIMEOUT};
use ro_store::safe_fs::{
    normalize_relative_path, scan_workspace_files, ReparsePointPolicy, SkipRules,
};
use ro_store::store::{
    BehaviorAcknowledgment, BehaviorFilter, BehaviorRecord, BehaviorStatus, EventRecord,
    GoalFilter, GoalRecord, GoalStatus, RoStore, STORE_SCHEMA_VERSION,
};
use ro_surfaces::{CheckReport, SurfaceManager, SyncReport};
use serde_json::json;
use suite_contracts::approval::{ApprovalProof, ApprovalReceipt};
use suite_contracts::handoff::DeliverableHandoff;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};

use crate::acceptance::{build_before_you_accept_report, BeforeYouAcceptReport};
use crate::adversarial::{
    assemble_adversarial_brief as build_adversarial_brief, format_finding_why,
    map_finding_severity, required_constraint_check_ids, AdversarialBrief,
    AdversarialFindingSeverity, AdversarialRecordOutcome, AdversarialRole,
    ValidatedAdversarialReport,
};
use crate::clock::{now_iso8601, Clock};
use crate::error::CoreError;
use crate::handoff::{validate_handoff_against_repo, validate_provenance};
use crate::traceability::{
    ensure_rel_path_within_workspace, path_matches_pattern, read_rel_path_within_workspace,
    resolve_rel_path_within_workspace, scan_anchors_in_file, validate_applies_to_pattern,
};
use crate::types::{
    validate_optional_consequence, validate_safe_id, AreaRecord, AuditReport,
    BehaviorConflictKind, BehaviorConflictRecord, BehaviorConflictStatus, CertificationRecord,
    CloseAttemptOutcome, CloseAttemptRecord, CloseCheckIssue, CloseCheckReport, CriterionRecord,
    DecisionRecord, DecisionStatus, EvidenceKind, EvidenceRecord, EvidenceVerdict, FindingRecord,
    FindingSeverity, FindingStatus, GoalDetail, GoalView, IdeaRecord, IdeaStatus, LifecycleStatus,
    MigrationReport, NextAction, OutcomeDetailView, OutcomeRecord, PlanRecord, PlanStatus,
    PreflightReport, RepoCapabilities, RepoConfig, StatusReport, TestRegistryEntry, TestRunRecord,
    WorkItemRecord, WorkItemStatus, DEFAULT_WORK_RETRY_LIMIT,
};

/// Parameters for creating a new goal with `SDEC-08` provenance and optional `DEL-*@vN` Handoff.
#[derive(Debug, Clone)]
pub struct CreateGoalInput {
    pub goal_id: String,
    pub title: String,
    pub outcome_id: String,
    pub provenance: GoalProvenance,
    pub handoff: Option<DeliverableHandoff>,
    pub criteria: Vec<String>,
    pub constraints: Vec<String>,
    pub actor: String,
}

/// Offline `.ro/` domain engine.
pub struct RoEngine<'a> {
    workspace_root: PathBuf,
    store: RoStore,
    clock: &'a dyn Clock,
    tty_reader: Option<&'a dyn InteractiveConfirmationReader>,
}

impl<'a> RoEngine<'a> {
    /// Initializes a new `.ro/` repository in `workspace_root`.
    pub fn init(
        workspace_root: impl AsRef<Path>,
        repo_name: impl Into<String>,
        repo_id: Option<String>,
        capabilities: RepoCapabilities,
        clock: &'a dyn Clock,
    ) -> Result<Self, CoreError> {
        let workspace_root = workspace_root.as_ref().to_path_buf();
        let ro_dir = workspace_root.join(".ro");
        let repo_path = ro_dir.join("repo.json");
        if repo_path.exists() {
            return Err(CoreError::AlreadyInitialized {
                detail: format!("{} already exists", repo_path.display()),
            });
        }

        let repo_name = repo_name.into();
        if repo_name.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "repo_name must not be empty".to_string(),
            });
        }
        let repo_id = repo_id.unwrap_or_else(|| sanitize_repo_id(&repo_name));
        validate_safe_id("repo_id", &repo_id)?;

        let store = RoStore::open(&workspace_root)?;
        for sub in ["areas", "outcomes", "ideas", "plans"] {
            fs::create_dir_all(ro_dir.join(sub))?;
        }

        let now = now_iso8601(clock);
        let cfg = RepoConfig {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            repo_id: repo_id.clone(),
            repo_name,
            description: String::new(),
            default_branch: "main".to_string(),
            capabilities,
            created_at: now.clone(),
            updated_at: now,
        };
        cfg.validate()?;
        atomic_write_json(&repo_path, &cfg)?;

        let verifier = AuthorityVerifier::new(&store, &repo_id, ro_dir.join(".solo-placeholder"), clock)?;
        verifier.init_solo_baseline()?;

        Ok(Self {
            workspace_root,
            store,
            clock,
            tty_reader: None,
        })
    }

    /// Opens an existing `.ro/` repository in `workspace_root`.
    pub fn open(
        workspace_root: impl AsRef<Path>,
        clock: &'a dyn Clock,
    ) -> Result<Self, CoreError> {
        let workspace_root = workspace_root.as_ref().to_path_buf();
        let repo_path = workspace_root.join(".ro").join("repo.json");
        if !repo_path.is_file() {
            return Err(CoreError::NotInitialized {
                detail: format!("{} does not exist", repo_path.display()),
            });
        }
        let cfg: RepoConfig = read_json(&repo_path)?;
        cfg.validate()?;
        let store = RoStore::open(&workspace_root)?;
        Ok(Self {
            workspace_root,
            store,
            clock,
            tty_reader: None,
        })
    }

    /// Injects a custom interactive TTY confirmation reader (primarily for testing or custom frontends).
    pub fn with_tty_reader(mut self, reader: &'a dyn InteractiveConfirmationReader) -> Self {
        self.tty_reader = Some(reader);
        self
    }

    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    pub fn store(&self) -> &RoStore {
        &self.store
    }

    pub fn clock(&self) -> &'a dyn Clock {
        self.clock
    }

    pub fn repo_config(&self) -> Result<RepoConfig, CoreError> {
        let path = self.store.ro_dir().join("repo.json");
        let cfg: RepoConfig = read_json(&path)?;
        cfg.validate()?;
        Ok(cfg)
    }

    /// Computes repository status summary and next bounded action.
    pub fn status(&self, goal_id: Option<&str>) -> Result<StatusReport, CoreError> {
        let repo = self.repo_config()?;
        let all_goals = self.goal_list()?;
        if let Some(id) = goal_id {
            validate_safe_id("goal_id", id)?;
            if !all_goals.iter().any(|g| g.goal_id == id) {
                return Err(CoreError::NotFound {
                    detail: format!("goal {id:?} not found"),
                });
            }
        }
        let active_goals: Vec<GoalRecord> = all_goals
            .iter()
            .filter(|g| {
                matches!(
                    g.status,
                    GoalStatus::Active | GoalStatus::Blocked | GoalStatus::AwaitingHuman
                )
            })
            .filter(|g| goal_id.is_none_or(|id| g.goal_id == id))
            .cloned()
            .collect();

        let mut open_work_items = 0usize;
        let mut open_blocking_findings = 0usize;
        let mut pending_decisions = 0usize;
        for g in &active_goals {
            if let Ok(detail) = self.read_goal_detail(&g.goal_id) {
                open_work_items += detail
                    .work_items
                    .iter()
                    .filter(|w| {
                        matches!(
                            w.status,
                            WorkItemStatus::Ready
                                | WorkItemStatus::Active
                                | WorkItemStatus::Blocked
                                | WorkItemStatus::Failed
                        )
                    })
                    .count();
                open_blocking_findings += detail
                    .findings
                    .iter()
                    .filter(|f| f.severity == FindingSeverity::Blocking && f.status == FindingStatus::Open)
                    .count();
                pending_decisions += detail
                    .decisions
                    .iter()
                    .filter(|d| d.status == DecisionStatus::Pending)
                    .count();
            }
        }

        let next = self.next(goal_id)?;
        Ok(StatusReport {
            repo_id: repo.repo_id,
            repo_name: repo.repo_name,
            active_goals,
            total_goals: all_goals.len(),
            total_areas: self.area_list()?.len(),
            total_outcomes: self.outcome_list()?.len(),
            total_ideas: self.idea_list()?.len(),
            total_plans: self.plan_list()?.len(),
            total_behaviors: self.behavior_list(None, None, None)?.len(),
            open_work_items,
            open_blocking_findings,
            pending_decisions,
            next,
        })
    }

    /// Selects the single next bounded action for the target or first active goal.
    pub fn next(&self, goal_id: Option<&str>) -> Result<NextAction, CoreError> {
        let goals = self.goal_list()?;
        let target = match goal_id {
            Some(id) => {
                validate_safe_id("goal_id", id)?;
                let found = goals.into_iter().find(|g| g.goal_id == id).ok_or_else(|| {
                    CoreError::NotFound {
                        detail: format!("goal {id:?} not found"),
                    }
                })?;
                Some(found)
            }
            None => goals
                .iter()
                .find(|g| matches!(g.status, GoalStatus::Active | GoalStatus::Satisfied))
                .or_else(|| {
                    goals.iter().find(|g| {
                        matches!(
                            g.status,
                            GoalStatus::AwaitingHuman | GoalStatus::Blocked | GoalStatus::Paused
                        )
                    })
                })
                .cloned(),
        };

        let Some(goal) = target else {
            return Ok(NextAction {
                action: "idle".to_string(),
                goal_id: None,
                subject_id: None,
                reason: "No active or satisfied goal found".to_string(),
                human_authorization_required: false,
            });
        };

        match goal.status {
            GoalStatus::Accepted => {
                return Ok(NextAction {
                    action: "idle".to_string(),
                    goal_id: Some(goal.goal_id),
                    subject_id: None,
                    reason: "Goal is already accepted".to_string(),
                    human_authorization_required: false,
                });
            }
            GoalStatus::Cancelled => {
                return Ok(NextAction {
                    action: "idle".to_string(),
                    goal_id: Some(goal.goal_id),
                    subject_id: None,
                    reason: "Goal is cancelled".to_string(),
                    human_authorization_required: false,
                });
            }
            GoalStatus::Satisfied => {
                return Ok(NextAction {
                    action: "accept_goal".to_string(),
                    goal_id: Some(goal.goal_id.clone()),
                    subject_id: Some(goal.goal_id),
                    reason: "Goal is satisfied and awaiting CON-01 human acceptance".to_string(),
                    human_authorization_required: true,
                });
            }
            GoalStatus::Paused => {
                return Ok(NextAction {
                    action: "paused".to_string(),
                    goal_id: Some(goal.goal_id.clone()),
                    subject_id: Some(goal.goal_id),
                    reason: "Goal is paused; resume before executing work".to_string(),
                    human_authorization_required: false,
                });
            }
            GoalStatus::AwaitingHuman | GoalStatus::Blocked | GoalStatus::Active => {}
        }

        let detail = self.read_goal_detail(&goal.goal_id)?;

        if let Some(dec) = detail.decisions.iter().find(|d| d.status == DecisionStatus::Pending) {
            return Ok(NextAction {
                action: "resolve_decision".to_string(),
                goal_id: Some(goal.goal_id),
                subject_id: Some(dec.id.clone()),
                reason: format!("Pending decision: {}", dec.question),
                human_authorization_required: dec.requires_human,
            });
        }

        if goal.status == GoalStatus::AwaitingHuman {
            return Ok(NextAction {
                action: "awaiting_human".to_string(),
                goal_id: Some(goal.goal_id.clone()),
                subject_id: Some(goal.goal_id),
                reason: "Goal is awaiting human input or approval".to_string(),
                human_authorization_required: true,
            });
        }

        if let Some(find) = detail
            .findings
            .iter()
            .find(|f| f.severity == FindingSeverity::Blocking && f.status == FindingStatus::Open)
        {
            return Ok(NextAction {
                action: "resolve_finding".to_string(),
                goal_id: Some(goal.goal_id),
                subject_id: Some(find.id.clone()),
                reason: format!("Open blocking finding: {}", find.title),
                human_authorization_required: false,
            });
        }

        if goal.status == GoalStatus::Blocked {
            if let Some(work) = detail
                .work_items
                .iter()
                .find(|w| w.status == WorkItemStatus::Blocked)
            {
                return Ok(NextAction {
                    action: "blocked".to_string(),
                    goal_id: Some(goal.goal_id),
                    subject_id: Some(work.id.clone()),
                    reason: format!("Work item {} is blocked: {}", work.id, work.title),
                    human_authorization_required: false,
                });
            }
            return Ok(NextAction {
                action: "blocked".to_string(),
                goal_id: Some(goal.goal_id.clone()),
                subject_id: Some(goal.goal_id),
                reason: "Goal is blocked".to_string(),
                human_authorization_required: false,
            });
        }

        if let Some(work) = detail
            .work_items
            .iter()
            .find(|w| w.status == WorkItemStatus::Active)
            .or_else(|| detail.work_items.iter().find(|w| w.status == WorkItemStatus::Ready))
        {
            return Ok(NextAction {
                action: "execute_work".to_string(),
                goal_id: Some(goal.goal_id),
                subject_id: Some(work.id.clone()),
                reason: format!("Execute work item: {}", work.title),
                human_authorization_required: false,
            });
        }

        if let Some(work) = detail
            .work_items
            .iter()
            .find(|w| w.status == WorkItemStatus::Blocked)
        {
            return Ok(NextAction {
                action: "blocked".to_string(),
                goal_id: Some(goal.goal_id),
                subject_id: Some(work.id.clone()),
                reason: format!("Work item {} is blocked: {}", work.id, work.title),
                human_authorization_required: false,
            });
        }

        if let Some(work) = detail
            .work_items
            .iter()
            .find(|w| w.status == WorkItemStatus::Failed)
        {
            return Ok(NextAction {
                action: "failed".to_string(),
                goal_id: Some(goal.goal_id),
                subject_id: Some(work.id.clone()),
                reason: format!("Work item {} failed: {}", work.id, work.title),
                human_authorization_required: false,
            });
        }

        let events = self.store.read_events(&goal.goal_id)?;
        let test_issues =
            latest_test_run_issues(&self.workspace_root, &detail, &events, None);
        if !test_issues.is_empty() {
            return Ok(NextAction {
                action: "run_tests".to_string(),
                goal_id: Some(goal.goal_id),
                subject_id: None,
                reason: format!(
                    "Clean non-stale passing targeted test run required before certification: {}",
                    test_issues.join("; ")
                ),
                human_authorization_required: false,
            });
        }

        let cert_issues = certification_issues(&self.workspace_root, &detail, &events, None);
        if !cert_issues.is_empty() {
            return Ok(NextAction {
                action: "certify_goal".to_string(),
                goal_id: Some(goal.goal_id),
                subject_id: None,
                reason: format!(
                    "Clean non-stale passing certification required before close: {}",
                    cert_issues.join("; ")
                ),
                human_authorization_required: false,
            });
        }

        Ok(NextAction {
            action: "close_goal".to_string(),
            goal_id: Some(goal.goal_id.clone()),
            subject_id: Some(goal.goal_id),
            reason: "All work, tests, and certification passed; ready to close goal".to_string(),
            human_authorization_required: false,
        })
    }

    // -----------------------------------------------------------------------
    // Areas, Outcomes, Ideas, Plans
    // -----------------------------------------------------------------------

    pub fn area_add(
        &self,
        id: impl Into<String>,
        name: impl Into<String>,
        description: impl Into<String>,
    ) -> Result<AreaRecord, CoreError> {
        let now = now_iso8601(self.clock);
        let rec = AreaRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id: id.into(),
            name: name.into(),
            description: description.into(),
            status: LifecycleStatus::Proposed,
            created_at: now.clone(),
            updated_at: now,
        };
        rec.validate()?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.ro_dir().join("areas").join(format!("{}.json", rec.id));
        ensure_json_record_absent(&path, "area", &rec.id)?;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn area_list(&self) -> Result<Vec<AreaRecord>, CoreError> {
        read_json_dir(&self.store.ro_dir().join("areas"))
    }

    pub fn area_confirm(
        &self,
        id: &str,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(AreaRecord, ApprovalReceipt), CoreError> {
        validate_safe_id("area_id", id)?;
        let path = self.store.ro_dir().join("areas").join(format!("{id}.json"));
        let pre_rec: AreaRecord = {
            let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            read_json_record_exact(&path, "area", id, |r: &AreaRecord| r.id.as_str())?
        };
        if pre_rec.status != LifecycleStatus::Proposed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "area {id:?} must be proposed before confirmation (status={:?})",
                    pre_rec.status
                ),
            });
        }
        let action_digest = compute_action_digest("area.confirm", id, id.as_bytes());
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: format!("Confirm area {id}"),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: AreaRecord =
            read_json_record_exact(&path, "area", id, |r: &AreaRecord| r.id.as_str())?;
        if rec.status != LifecycleStatus::Proposed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "area {id:?} must be proposed before confirmation (status={:?})",
                    rec.status
                ),
            });
        }
        rec.status = LifecycleStatus::Confirmed;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        Ok((rec, receipt))
    }

    pub fn outcome_add(
        &self,
        id: impl Into<String>,
        statement: impl Into<String>,
        area_id: Option<String>,
        success_metrics: Vec<String>,
    ) -> Result<OutcomeRecord, CoreError> {
        let now = now_iso8601(self.clock);
        let rec = OutcomeRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id: id.into(),
            statement: statement.into(),
            area_id,
            status: LifecycleStatus::Proposed,
            version: None,
            success_metrics,
            created_at: now.clone(),
            updated_at: now,
        };
        rec.validate()?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self
            .store
            .ro_dir()
            .join("outcomes")
            .join(format!("{}.json", rec.id));
        ensure_json_record_absent(&path, "outcome", &rec.id)?;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn outcome_list(&self) -> Result<Vec<OutcomeRecord>, CoreError> {
        read_json_dir(&self.store.ro_dir().join("outcomes"))
    }

    pub fn outcome_get(&self, id: &str) -> Result<OutcomeDetailView, CoreError> {
        validate_safe_id("outcome_id", id)?;
        let path = self.store.ro_dir().join("outcomes").join(format!("{id}.json"));
        let outcome: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        let behaviors = self.behavior_list(None, Some(id), None)?;
        let goals = self
            .goal_list()?
            .into_iter()
            .filter(|g| g.outcome_id == id)
            .collect();
        Ok(OutcomeDetailView {
            outcome,
            behaviors,
            goals,
        })
    }

    pub fn outcome_confirm(
        &self,
        id: &str,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(OutcomeRecord, ApprovalReceipt), CoreError> {
        validate_safe_id("outcome_id", id)?;
        let path = self.store.ro_dir().join("outcomes").join(format!("{id}.json"));
        let pre_rec: OutcomeRecord = {
            let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?
        };
        if pre_rec.status != LifecycleStatus::Proposed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "outcome {id:?} must be proposed before confirmation (status={:?})",
                    pre_rec.status
                ),
            });
        }
        let action_digest = compute_action_digest("outcome.confirm", id, id.as_bytes());
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: format!("Confirm outcome {id}"),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        if rec.status != LifecycleStatus::Proposed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "outcome {id:?} must be proposed before confirmation (status={:?})",
                    rec.status
                ),
            });
        }
        rec.status = LifecycleStatus::Confirmed;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        Ok((rec, receipt))
    }

    pub fn idea_capture(
        &self,
        id: impl Into<String>,
        title: impl Into<String>,
        description: impl Into<String>,
        tags: Vec<String>,
    ) -> Result<IdeaRecord, CoreError> {
        let now = now_iso8601(self.clock);
        let rec = IdeaRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id: id.into(),
            title: title.into(),
            description: description.into(),
            status: IdeaStatus::Active,
            tags,
            created_at: now.clone(),
            updated_at: now,
        };
        rec.validate()?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.ro_dir().join("ideas").join(format!("{}.json", rec.id));
        ensure_json_record_absent(&path, "idea", &rec.id)?;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn idea_list(&self) -> Result<Vec<IdeaRecord>, CoreError> {
        read_json_dir(&self.store.ro_dir().join("ideas"))
    }

    pub fn idea_set_status(&self, id: &str, status: IdeaStatus) -> Result<IdeaRecord, CoreError> {
        validate_safe_id("idea_id", id)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.ro_dir().join("ideas").join(format!("{id}.json"));
        let mut rec: IdeaRecord =
            read_json_record_exact(&path, "idea", id, |r: &IdeaRecord| r.id.as_str())?;
        let allowed = matches!(
            (rec.status, status),
            (IdeaStatus::Active, IdeaStatus::Parked | IdeaStatus::Discarded | IdeaStatus::Promoted)
                | (
                    IdeaStatus::Parked,
                    IdeaStatus::Active | IdeaStatus::Discarded | IdeaStatus::Promoted
                )
        );
        if !allowed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot transition idea {id:?} from {:?} to {:?}",
                    rec.status, status
                ),
            });
        }
        rec.status = status;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn plan_create(
        &self,
        id: impl Into<String>,
        title: impl Into<String>,
        idea_id: Option<String>,
        summary: impl Into<String>,
    ) -> Result<PlanRecord, CoreError> {
        let now = now_iso8601(self.clock);
        let rec = PlanRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id: id.into(),
            title: title.into(),
            idea_id,
            status: PlanStatus::Draft,
            summary: summary.into(),
            markdown_path: None,
            created_at: now.clone(),
            updated_at: now,
        };
        rec.validate()?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.ro_dir().join("plans").join(format!("{}.json", rec.id));
        ensure_json_record_absent(&path, "plan", &rec.id)?;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn plan_list(&self) -> Result<Vec<PlanRecord>, CoreError> {
        read_json_dir(&self.store.ro_dir().join("plans"))
    }

    pub fn plan_approve(
        &self,
        id: &str,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(PlanRecord, ApprovalReceipt), CoreError> {
        validate_safe_id("plan_id", id)?;
        let path = self.store.ro_dir().join("plans").join(format!("{id}.json"));
        let pre_rec: PlanRecord = {
            let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?
        };
        if pre_rec.status != PlanStatus::Draft {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "plan {id:?} must be in draft status before approval (status={:?})",
                    pre_rec.status
                ),
            });
        }
        let action_digest = compute_action_digest("plan.approve", id, id.as_bytes());
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: format!("Approve plan {id}"),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        if rec.status != PlanStatus::Draft {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "plan {id:?} must be in draft status before approval (status={:?})",
                    rec.status
                ),
            });
        }
        rec.status = PlanStatus::Approved;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        Ok((rec, receipt))
    }

    pub fn plan_close(&self, id: &str) -> Result<PlanRecord, CoreError> {
        self.plan_set_status(id, PlanStatus::Closed)
    }

    fn plan_set_status(&self, id: &str, status: PlanStatus) -> Result<PlanRecord, CoreError> {
        validate_safe_id("plan_id", id)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.ro_dir().join("plans").join(format!("{id}.json"));
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        let allowed = matches!(
            (rec.status, status),
            (PlanStatus::Draft, PlanStatus::Approved) | (PlanStatus::Approved, PlanStatus::Closed)
        );
        if !allowed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot transition plan {id:?} from {:?} to {:?}",
                    rec.status, status
                ),
            });
        }
        rec.status = status;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    // -----------------------------------------------------------------------
    // Goals, SDEC-08 Provenance, DEL-*@vN Handoff Intake
    // -----------------------------------------------------------------------

    pub fn goal_create(&self, input: CreateGoalInput) -> Result<GoalView, CoreError> {
        validate_safe_id("goal_id", &input.goal_id)?;
        if input.title.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "goal title must not be empty".to_string(),
            });
        }
        validate_provenance(&input.provenance)?;

        let repo = self.repo_config()?;
        let now = now_iso8601(self.clock);

        // Validate Handoff capability upfront before acquiring locks or mutating state.
        if let Some(handoff) = &input.handoff {
            validate_handoff_against_repo(handoff, &repo, &self.workspace_root)?;
            if let Some(del_ref) = &input.provenance.deliverable_ref {
                let expected_ref = format!("{}@v{}", handoff.deliverable_id, handoff.version);
                if del_ref != &expected_ref {
                    return Err(CoreError::HandoffCapabilityMismatch {
                        detail: format!(
                            "provenance deliverable_ref {del_ref:?} does not match handoff {expected_ref:?}"
                        ),
                    });
                }
            }
        }

        let _create_lock = OsLockHandle::acquire_exclusive(
            self.store.ro_dir().join(".goals-create.lock"),
            DEFAULT_LOCK_TIMEOUT,
        )?;
        let goal_path = self.goal_json_path(&input.goal_id);
        let detail_path = self.goal_detail_path(&input.goal_id);
        if goal_path.exists() || detail_path.exists() {
            return Err(CoreError::GoalAlreadyExists {
                detail: format!("goal {:?} already exists in .ro/goals/", input.goal_id),
            });
        }

        let goal_dir = self.store.ro_dir().join("goals").join(&input.goal_id);
        fs::create_dir_all(&goal_dir)?;
        let _goal_lock =
            OsLockHandle::acquire_exclusive(self.goal_lock_path(&input.goal_id), DEFAULT_LOCK_TIMEOUT)?;

        // Re-check under both locks before writing any goal or pinned outcome files.
        if goal_path.exists() || detail_path.exists() {
            return Err(CoreError::GoalAlreadyExists {
                detail: format!("goal {:?} already exists in .ro/goals/", input.goal_id),
            });
        }

        if let Some(handoff) = &input.handoff {
            for pinned in &handoff.pinned_outcomes {
                let outcome_path = self
                    .store
                    .ro_dir()
                    .join("outcomes")
                    .join(format!("{}.json", pinned.outcome_id));
                let rec = OutcomeRecord {
                    schema_version: STORE_SCHEMA_VERSION.to_string(),
                    id: pinned.outcome_id.clone(),
                    statement: pinned.statement.clone(),
                    area_id: None,
                    status: LifecycleStatus::Confirmed,
                    version: Some(pinned.version),
                    success_metrics: pinned.success_metrics.clone(),
                    created_at: now.clone(),
                    updated_at: now.clone(),
                };
                rec.validate()?;
                atomic_write_json(&outcome_path, &rec)?;
            }
        }

        let goal = GoalRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            goal_id: input.goal_id.clone(),
            title: input.title,
            status: GoalStatus::Active,
            outcome_id: input.outcome_id,
            provenance: Some(input.provenance.clone()),
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        let mut detail = GoalDetail::new(&input.goal_id);
        for c in input.criteria {
            let cid = detail.next_id("SC");
            detail.criteria.push(CriterionRecord {
                id: cid,
                statement: c,
                satisfied: false,
            });
        }
        detail.constraints = input.constraints;
        detail.handoff = input.handoff;

        self.store.write_goal(&goal)?;
        self.write_goal_detail(&detail)?;

        self.emit_event(
            &mut detail,
            "goal.created",
            &input.actor,
            json!({
                "title": goal.title,
                "outcome_id": goal.outcome_id,
                "provenance_kind": input.provenance.kind.as_str(),
            }),
        )?;

        // SDEC-08: emergency-hotfix records a break-glass audit event without blocking urgent work.
        if input.provenance.kind == GoalProvenanceKind::EmergencyHotfix {
            self.emit_event(
                &mut detail,
                "emergency_hotfix.break_glass",
                &input.actor,
                json!({
                    "accountable_owner": input.provenance.accountable_owner,
                    "tracker_ref": input.provenance.tracker_ref,
                    "break_glass_reason": input.provenance.break_glass_reason,
                    "reconciliation_ref": input.provenance.reconciliation_ref,
                }),
            )?;
        }
        self.write_goal_detail(&detail)?;

        Ok(GoalView { goal, detail })
    }

    pub fn goal_list(&self) -> Result<Vec<GoalRecord>, CoreError> {
        Ok(self.store.index().query_goals(&GoalFilter::default())?)
    }

    pub fn goal_get(&self, goal_id: &str) -> Result<GoalView, CoreError> {
        let goal = self.store.read_goal(goal_id)?;
        let detail = self.read_goal_detail(goal_id)?;
        Ok(GoalView { goal, detail })
    }

    pub fn goal_events(&self, goal_id: &str) -> Result<Vec<EventRecord>, CoreError> {
        Ok(self.store.read_events(goal_id)?)
    }

    // -----------------------------------------------------------------------
    // Work items
    // -----------------------------------------------------------------------

    pub fn work_add(
        &self,
        goal_id: &str,
        title: impl Into<String>,
        kind: impl Into<String>,
        capability: impl Into<String>,
        paths: Vec<String>,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        self.work_add_with_retry_limit(goal_id, title, kind, capability, paths, None, actor)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn work_add_with_retry_limit(
        &self,
        goal_id: &str,
        title: impl Into<String>,
        kind: impl Into<String>,
        capability: impl Into<String>,
        paths: Vec<String>,
        retry_limit: Option<u32>,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        let limit = match retry_limit {
            Some(0) => {
                return Err(CoreError::InvalidArgument {
                    detail: "work retry_limit must be at least 1".to_string(),
                });
            }
            Some(n) => n,
            None => DEFAULT_WORK_RETRY_LIMIT,
        };
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot add work item to terminal goal {goal_id:?} (status={:?})",
                    goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let id = detail.next_id("WORK");
        let rec = WorkItemRecord {
            id: id.clone(),
            title: title.into(),
            kind: kind.into(),
            capability: capability.into(),
            status: WorkItemStatus::Ready,
            paths,
            changed_paths: Vec::new(),
            claim: None,
            block_reason: None,
            fail_reason: None,
            retry_count: 0,
            retry_limit: limit,
            superseded_by: None,
            created_at: now.clone(),
            updated_at: now,
        };
        detail.work_items.push(rec.clone());
        self.emit_event(
            &mut detail,
            "work.added",
            actor,
            json!({ "work_id": id, "retry_limit": limit }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(rec)
    }

    pub fn work_start(
        &self,
        goal_id: &str,
        work_id: &str,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if goal.status != GoalStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot start work item {work_id:?} on goal {goal_id:?} with status {:?}",
                    goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let item = detail
            .work_items
            .iter_mut()
            .find(|w| w.id == work_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("work item {work_id:?} not found in goal {goal_id:?}"),
            })?;
        if item.status != WorkItemStatus::Ready {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "work item {work_id:?} must be ready before starting (status={:?})",
                    item.status
                ),
            });
        }
        item.status = WorkItemStatus::Active;
        item.updated_at = now;
        let updated = item.clone();
        self.emit_event(
            &mut detail,
            "work.started",
            actor,
            json!({ "work_id": work_id }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(updated)
    }

    pub fn work_done(
        &self,
        goal_id: &str,
        work_id: &str,
        changed_paths: Vec<String>,
        claim: impl Into<String>,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        let mut normalized_inputs = Vec::with_capacity(changed_paths.len());
        for rel in &changed_paths {
            ensure_rel_path_within_workspace(&self.workspace_root, rel)?;
            normalized_inputs.push(normalize_relative_path(rel)?);
        }
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if goal.status != GoalStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot complete work item {work_id:?} on goal {goal_id:?} with status {:?}",
                    goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let claim = claim.into();
        let item = detail
            .work_items
            .iter_mut()
            .find(|w| w.id == work_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("work item {work_id:?} not found in goal {goal_id:?}"),
            })?;
        if !matches!(
            item.status,
            WorkItemStatus::Ready | WorkItemStatus::Active | WorkItemStatus::Done
        ) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot mark work item {work_id:?} done from status {:?}",
                    item.status
                ),
            });
        }
        let mut merged_paths = Vec::with_capacity(item.changed_paths.len() + normalized_inputs.len());
        let mut seen = BTreeSet::new();
        for existing in &item.changed_paths {
            let norm = normalize_relative_path(existing).unwrap_or_else(|_| existing.clone());
            if seen.insert(norm.clone()) {
                merged_paths.push(norm);
            }
        }
        for added in normalized_inputs {
            if seen.insert(added.clone()) {
                merged_paths.push(added);
            }
        }
        item.status = WorkItemStatus::Done;
        item.changed_paths = merged_paths.clone();
        item.claim = Some(claim.clone());
        item.updated_at = now;
        let updated = item.clone();
        self.emit_event(
            &mut detail,
            "work.done",
            actor,
            json!({ "work_id": work_id, "changed_paths": merged_paths, "claim": claim }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(updated)
    }

    fn mutate_active_goal_work_item<F>(
        &self,
        goal_id: &str,
        work_id: &str,
        action_label: &str,
        actor: &str,
        event_type: &str,
        mutator: F,
    ) -> Result<WorkItemRecord, CoreError>
    where
        F: FnOnce(&mut WorkItemRecord, &GoalDetail, &str) -> Result<serde_json::Value, CoreError>,
    {
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if goal.status != GoalStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot {action_label} work item {work_id:?} on goal {goal_id:?} with status {:?}",
                    goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let snapshot = detail.clone();
        let now = now_iso8601(self.clock);
        let item = detail
            .work_items
            .iter_mut()
            .find(|w| w.id == work_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("work item {work_id:?} not found in goal {goal_id:?}"),
            })?;
        let payload = mutator(item, &snapshot, &now)?;
        item.updated_at = now;
        let updated = item.clone();
        self.emit_event(&mut detail, event_type, actor, payload)?;
        self.write_goal_detail(&detail)?;
        Ok(updated)
    }

    pub fn work_block(
        &self,
        goal_id: &str,
        work_id: &str,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        let trimmed = require_non_empty_reason("work block --why", &why.into())?;
        self.mutate_active_goal_work_item(
            goal_id,
            work_id,
            "block",
            actor,
            "work.blocked",
            |item, _detail, _now| {
                if !matches!(item.status, WorkItemStatus::Ready | WorkItemStatus::Active) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "cannot block work item {work_id:?} from status {:?}",
                            item.status
                        ),
                    });
                }
                item.status = WorkItemStatus::Blocked;
                item.block_reason = Some(trimmed.clone());
                Ok(json!({ "work_id": work_id, "why": trimmed }))
            },
        )
    }

    pub fn work_unblock(
        &self,
        goal_id: &str,
        work_id: &str,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        self.mutate_active_goal_work_item(
            goal_id,
            work_id,
            "unblock",
            actor,
            "work.unblocked",
            |item, _detail, _now| {
                if item.status != WorkItemStatus::Blocked {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "work item {work_id:?} must be blocked before unblocking (status={:?})",
                            item.status
                        ),
                    });
                }
                item.status = WorkItemStatus::Ready;
                item.block_reason = None;
                Ok(json!({ "work_id": work_id }))
            },
        )
    }

    pub fn work_fail(
        &self,
        goal_id: &str,
        work_id: &str,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        let trimmed = require_non_empty_reason("work fail --why", &why.into())?;
        self.mutate_active_goal_work_item(
            goal_id,
            work_id,
            "fail",
            actor,
            "work.failed",
            |item, _detail, _now| {
                if !matches!(item.status, WorkItemStatus::Ready | WorkItemStatus::Active) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "cannot fail work item {work_id:?} from status {:?}",
                            item.status
                        ),
                    });
                }
                item.status = WorkItemStatus::Failed;
                item.fail_reason = Some(trimmed.clone());
                Ok(json!({ "work_id": work_id, "why": trimmed }))
            },
        )
    }

    pub fn work_retry(
        &self,
        goal_id: &str,
        work_id: &str,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        self.mutate_active_goal_work_item(
            goal_id,
            work_id,
            "retry",
            actor,
            "work.retried",
            |item, _detail, _now| {
                if item.status != WorkItemStatus::Failed {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "work item {work_id:?} must be failed before retrying (status={:?})",
                            item.status
                        ),
                    });
                }
                if item.retry_count >= item.retry_limit {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "work item {work_id:?} exhausted retry_limit ({}/{})",
                            item.retry_count, item.retry_limit
                        ),
                    });
                }
                item.status = WorkItemStatus::Ready;
                item.retry_count += 1;
                item.fail_reason = None;
                Ok(json!({
                    "work_id": work_id,
                    "retry_count": item.retry_count,
                    "retry_limit": item.retry_limit,
                }))
            },
        )
    }

    pub fn work_supersede(
        &self,
        goal_id: &str,
        work_id: &str,
        by_work_id: Option<&str>,
        actor: &str,
    ) -> Result<WorkItemRecord, CoreError> {
        let replacement = match by_work_id {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(CoreError::InvalidArgument {
                        detail: "work supersede --by must not be empty".to_string(),
                    });
                }
                validate_safe_id("by", trimmed)?;
                if trimmed == work_id {
                    return Err(CoreError::InvalidArgument {
                        detail: format!("work item {work_id:?} cannot supersede itself"),
                    });
                }
                Some(trimmed.to_string())
            }
            None => None,
        };
        self.mutate_active_goal_work_item(
            goal_id,
            work_id,
            "supersede",
            actor,
            "work.superseded",
            |item, snapshot, _now| {
                if let Some(ref repl_id) = replacement {
                    let repl = snapshot
                        .work_items
                        .iter()
                        .find(|w| w.id == *repl_id)
                        .ok_or_else(|| CoreError::NotFound {
                            detail: format!(
                                "replacement work item {repl_id:?} not found in goal {goal_id:?}"
                            ),
                        })?;
                    if repl.status == WorkItemStatus::Superseded {
                        return Err(CoreError::InvalidStateTransition {
                            detail: format!(
                                "replacement work item {repl_id:?} is already superseded"
                            ),
                        });
                    }
                }
                if !matches!(
                    item.status,
                    WorkItemStatus::Ready
                        | WorkItemStatus::Active
                        | WorkItemStatus::Blocked
                        | WorkItemStatus::Failed
                ) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "cannot supersede work item {work_id:?} from terminal status {:?}",
                            item.status
                        ),
                    });
                }
                item.status = WorkItemStatus::Superseded;
                item.superseded_by = replacement.clone();
                Ok(json!({ "work_id": work_id, "superseded_by": replacement }))
            },
        )
    }

    // -----------------------------------------------------------------------
    // Behaviors
    // -----------------------------------------------------------------------

    pub fn behavior_add(
        &self,
        behavior_id: impl Into<String>,
        outcome_id: impl Into<String>,
        statement: impl Into<String>,
        applies_to: Vec<String>,
    ) -> Result<BehaviorRecord, CoreError> {
        let applies_to = validate_and_trim_applies_to(applies_to)?;
        let now = now_iso8601(self.clock);
        let rec = BehaviorRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            behavior_id: behavior_id.into(),
            outcome_id: outcome_id.into(),
            supports: Vec::new(),
            statement: statement.into(),
            status: BehaviorStatus::Active,
            applies_to,
            last_acknowledged: None,
            created_at: now.clone(),
            updated_at: now,
        };
        rec.validate()?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self
            .store
            .ro_dir()
            .join("behaviors")
            .join(format!("{}.json", rec.behavior_id));
        ensure_json_record_absent(&path, "behavior", &rec.behavior_id)?;
        self.store.write_behavior_locked(&rec)?;
        Ok(rec)
    }

    pub fn behavior_list(
        &self,
        applies_to: Option<&str>,
        outcome_id: Option<&str>,
        status: Option<BehaviorStatus>,
    ) -> Result<Vec<BehaviorRecord>, CoreError> {
        let all = self.store.index().query_behaviors(&BehaviorFilter {
            status,
            outcome_id: outcome_id.map(str::to_string),
            applies_to: None,
        })?;
        match applies_to {
            None => Ok(all),
            Some(target) => Ok(all
                .into_iter()
                .filter(|b| b.applies_to.iter().any(|pat| path_matches_pattern(target, pat)))
                .collect()),
        }
    }

    pub fn behavior_retire(&self, behavior_id: &str) -> Result<BehaviorRecord, CoreError> {
        validate_safe_id("behavior_id", behavior_id)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_behavior_exact(behavior_id)?;
        if !matches!(rec.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot retire behavior {behavior_id:?} from status {:?}",
                    rec.status
                ),
            });
        }
        let now = now_iso8601(self.clock);
        rec.status = BehaviorStatus::Retired;
        rec.updated_at = now.clone();
        self.store.write_behavior_locked(&rec)?;
        self.clear_conflicts_for_retired_behavior_locked(behavior_id, &now)?;
        Ok(rec)
    }

    pub fn behavior_amend(
        &self,
        behavior_id: &str,
        statement: Option<String>,
        supports: Option<Vec<String>>,
        applies_to: Option<Vec<String>>,
        resolves_conflict: Option<&str>,
    ) -> Result<BehaviorRecord, CoreError> {
        validate_safe_id("behavior_id", behavior_id)?;
        if statement.is_none()
            && supports.is_none()
            && applies_to.is_none()
            && resolves_conflict.is_none()
        {
            return Err(CoreError::InvalidArgument {
                detail: "behavior amend requires at least one of statement, supports, applies_to, or resolves_conflict".to_string(),
            });
        }
        if let Some(ref text) = statement {
            if text.trim().is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "behavior statement must not be empty".to_string(),
                });
            }
        }
        let applies_to = match applies_to {
            Some(patterns) => {
                if patterns.is_empty() {
                    return Err(CoreError::InvalidArgument {
                        detail: "behavior applies_to must contain at least one pattern".to_string(),
                    });
                }
                Some(validate_and_trim_applies_to(patterns)?)
            }
            None => None,
        };
        if let Some(cid) = resolves_conflict {
            validate_safe_id("conflict_id", cid)?;
        }

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_behavior_exact(behavior_id)?;
        if !matches!(rec.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot amend behavior {behavior_id:?} from status {:?}",
                    rec.status
                ),
            });
        }

        if let Some(oids) = supports {
            if oids.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "behavior supports list must not be empty".to_string(),
                });
            }
            let outcomes_map: BTreeMap<String, OutcomeRecord> = self
                .outcome_list()?
                .into_iter()
                .map(|o| (o.id.clone(), o))
                .collect();
            let mut seen = BTreeSet::new();
            for oid in &oids {
                validate_safe_id("outcome_id", oid)?;
                if !seen.insert(oid.as_str()) {
                    return Err(CoreError::InvalidArgument {
                        detail: format!("duplicate outcome_id {oid:?} in behavior supports"),
                    });
                }
                let Some(outcome) = outcomes_map.get(oid) else {
                    return Err(CoreError::InvalidArgument {
                        detail: format!("unknown outcome {oid:?} in behavior supports"),
                    });
                };
                if outcome.status != LifecycleStatus::Confirmed {
                    return Err(CoreError::InvalidArgument {
                        detail: format!(
                            "outcome {oid:?} has status {:?}; must be confirmed before linking behavior",
                            outcome.status
                        ),
                    });
                }
            }
            if !oids.iter().any(|oid| oid == &rec.outcome_id) {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "behavior {behavior_id:?} supports list must preserve primary outcome_id {:?}",
                        rec.outcome_id
                    ),
                });
            }
            rec.supports = oids;
        }

        let mut conflict_to_write: Option<BehaviorConflictRecord> = None;
        let now = now_iso8601(self.clock);
        if let Some(cid) = resolves_conflict {
            let conflict_path = self.behavior_conflict_path(cid);
            if !conflict_path.exists() {
                return Err(CoreError::InvalidArgument {
                    detail: format!("unknown behavior conflict {cid:?}"),
                });
            }
            let mut conflict = self.read_behavior_conflict_exact(cid)?;
            if conflict.behavior_id != behavior_id && conflict.against_behavior_id != behavior_id {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "conflict {cid:?} links {:?} and {:?}, not {:?}",
                        conflict.behavior_id, conflict.against_behavior_id, behavior_id
                    ),
                });
            }
            if conflict.status != BehaviorConflictStatus::Active {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "conflict {cid:?} cannot be resolved from status {:?}",
                        conflict.status
                    ),
                });
            }
            conflict.status = BehaviorConflictStatus::Resolved;
            conflict.resolved_at = Some(now.clone());
            conflict.resolved_by_behavior_id = Some(behavior_id.to_string());
            conflict.resolution_reason =
                Some(format!("resolved by amending behavior {behavior_id}"));
            conflict.validate()?;
            conflict_to_write = Some(conflict);
        }

        if let Some(text) = statement {
            rec.statement = text.trim().to_string();
        }
        if let Some(patterns) = applies_to {
            rec.applies_to = patterns;
        }
        rec.updated_at = now;
        rec.validate()?;

        if let Some(conflict) = conflict_to_write {
            atomic_write_json(&self.behavior_conflict_path(&conflict.id), &conflict)?;
        }
        self.store.write_behavior_locked(&rec)?;
        Ok(rec)
    }

    pub fn behavior_relocate(
        &self,
        behavior_id: &str,
        to_globs: Vec<String>,
    ) -> Result<BehaviorRecord, CoreError> {
        validate_safe_id("behavior_id", behavior_id)?;
        if to_globs.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "behavior relocate requires at least one --to glob".to_string(),
            });
        }
        let to_globs = validate_and_trim_applies_to(to_globs)?;

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_behavior_exact(behavior_id)?;
        if !matches!(rec.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot relocate behavior {behavior_id:?} from status {:?}",
                    rec.status
                ),
            });
        }

        let skip_rules = SkipRules::default();
        let files = scan_workspace_files(
            &self.workspace_root,
            &skip_rules,
            ReparsePointPolicy::Skip,
        )?;
        for pat in &to_globs {
            if !files.iter().any(|rel| path_matches_pattern(rel, pat)) {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "relocate pattern {pat:?} matched zero regular workspace files"
                    ),
                });
            }
        }

        rec.applies_to = to_globs;
        rec.updated_at = now_iso8601(self.clock);
        self.store.write_behavior_locked(&rec)?;
        Ok(rec)
    }

    pub fn behavior_acknowledge(
        &self,
        behavior_id: &str,
        why: impl Into<String>,
    ) -> Result<BehaviorRecord, CoreError> {
        validate_safe_id("behavior_id", behavior_id)?;
        let why = why.into();
        let trimmed_why = why.trim();
        if trimmed_why.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "behavior acknowledge --why must not be empty".to_string(),
            });
        }

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_behavior_exact(behavior_id)?;
        if !matches!(rec.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot acknowledge behavior {behavior_id:?} from status {:?}",
                    rec.status
                ),
            });
        }

        let Some(commit_sha) = detect_git_head_sha(&self.workspace_root) else {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot acknowledge behavior {behavior_id:?} outside a git repository with a valid HEAD commit"
                ),
            });
        };

        let now = now_iso8601(self.clock);
        rec.last_acknowledged = Some(BehaviorAcknowledgment {
            commit_sha,
            acknowledged_at: now.clone(),
            reason: trimmed_why.to_string(),
        });
        rec.updated_at = now;
        self.store.write_behavior_locked(&rec)?;
        Ok(rec)
    }

    pub fn behavior_report_conflict(
        &self,
        behavior_id: &str,
        against_behavior_id: &str,
        kind: BehaviorConflictKind,
        why: impl Into<String>,
    ) -> Result<BehaviorConflictRecord, CoreError> {
        validate_safe_id("behavior_id", behavior_id)?;
        validate_safe_id("against_behavior_id", against_behavior_id)?;
        if behavior_id == against_behavior_id {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "cannot report a behavior conflict against self ({behavior_id:?})"
                ),
            });
        }
        let why = why.into();
        let trimmed_why = why.trim();
        if trimmed_why.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "behavior report-conflict --why must not be empty".to_string(),
            });
        }

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let primary = self.read_behavior_exact(behavior_id)?;
        let against = self.read_behavior_exact(against_behavior_id)?;
        if !matches!(primary.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot report conflict for retired behavior {behavior_id:?}"
                ),
            });
        }
        if !matches!(against.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot report conflict against retired behavior {against_behavior_id:?}"
                ),
            });
        }

        fs::create_dir_all(self.behavior_conflict_dir())?;
        let conf_id = self.next_conflict_id_locked()?;
        let path = self.behavior_conflict_path(&conf_id);
        ensure_json_record_absent(&path, "behavior conflict", &conf_id)?;

        let rec = BehaviorConflictRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id: conf_id,
            behavior_id: behavior_id.to_string(),
            against_behavior_id: against_behavior_id.to_string(),
            kind,
            status: BehaviorConflictStatus::Active,
            why: trimmed_why.to_string(),
            reported_at: now_iso8601(self.clock),
            resolved_at: None,
            resolved_by_behavior_id: None,
            resolution_reason: None,
        };
        rec.validate()?;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn behavior_conflict_list(
        &self,
        status: Option<BehaviorConflictStatus>,
    ) -> Result<Vec<BehaviorConflictRecord>, CoreError> {
        let mut records: Vec<BehaviorConflictRecord> =
            read_json_dir(&self.behavior_conflict_dir())?;
        for rec in &records {
            rec.validate()?;
        }
        if let Some(wanted) = status {
            records.retain(|r| r.status == wanted);
        }
        records.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(records)
    }

    pub fn live_active_behavior_conflicts(&self) -> Result<Vec<BehaviorConflictRecord>, CoreError> {
        let all_behaviors = self.behavior_list(None, None, None)?;
        let non_retired: BTreeSet<&str> = all_behaviors
            .iter()
            .filter(|b| b.status != BehaviorStatus::Retired)
            .map(|b| b.behavior_id.as_str())
            .collect();
        let active = self.behavior_conflict_list(Some(BehaviorConflictStatus::Active))?;
        Ok(active
            .into_iter()
            .filter(|c| {
                non_retired.contains(c.behavior_id.as_str())
                    && non_retired.contains(c.against_behavior_id.as_str())
            })
            .collect())
    }

    // -----------------------------------------------------------------------
    // Decisions, Evidence, Findings
    // -----------------------------------------------------------------------

    pub fn decide_request(
        &self,
        goal_id: &str,
        question: impl Into<String>,
        options: Vec<String>,
        requires_human: bool,
        actor: &str,
    ) -> Result<DecisionRecord, CoreError> {
        self.decide_request_with_id(goal_id, None, question, options, requires_human, actor)
    }

    pub fn decide_request_with_id(
        &self,
        goal_id: &str,
        decision_id: Option<&str>,
        question: impl Into<String>,
        options: Vec<String>,
        requires_human: bool,
        actor: &str,
    ) -> Result<DecisionRecord, CoreError> {
        let question = question.into();
        if question.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "decision question must not be empty".to_string(),
            });
        }
        if let Some(raw_id) = decision_id {
            validate_safe_id("decision_id", raw_id)?;
        }
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot request decision on terminal goal {goal_id:?} (status={:?})",
                    goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let id = match decision_id {
            Some(explicit) => {
                if detail.decisions.iter().any(|d| d.id == explicit) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "decision {explicit:?} already exists in goal {goal_id:?}"
                        ),
                    });
                }
                explicit.to_string()
            }
            None => loop {
                let candidate = detail.next_id("DEC");
                if !detail.decisions.iter().any(|d| d.id == candidate) {
                    break candidate;
                }
            },
        };
        let rec = DecisionRecord {
            id: id.clone(),
            question,
            options,
            status: DecisionStatus::Pending,
            selected_option: None,
            rationale: None,
            requires_human,
            approved_by: None,
            approval_receipt_id: None,
            created_at: now.clone(),
            updated_at: now,
        };
        detail.decisions.push(rec.clone());
        self.emit_event(
            &mut detail,
            "decision.requested",
            actor,
            json!({ "decision_id": id, "requires_human": requires_human }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(rec)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn decide_resolve(
        &self,
        goal_id: &str,
        decision_id: &str,
        selected_option: impl Into<String>,
        rationale: impl Into<String>,
        actor: &str,
        home_dir: Option<&Path>,
        approval: Option<ApprovalSubmission>,
    ) -> Result<DecisionRecord, CoreError> {
        let _goal = self.store.read_goal(goal_id)?;
        let pre_detail = self.read_goal_detail(goal_id)?;
        let selected_option = selected_option.into();
        let rationale = rationale.into();

        let pre_dec = pre_detail
            .decisions
            .iter()
            .find(|d| d.id == decision_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("decision {decision_id:?} not found in goal {goal_id:?}"),
            })?;
        if pre_dec.status != DecisionStatus::Pending {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "decision {decision_id:?} in goal {goal_id:?} is already {:?}",
                    pre_dec.status
                ),
            });
        }
        let requires_human = pre_dec.requires_human;

        let mut receipt_opt = None;
        if requires_human {
            let home = home_dir.ok_or_else(|| CoreError::InvalidArgument {
                detail: "home_dir required to verify CON-01 proof for human decision".to_string(),
            })?;
            let sub = approval.ok_or_else(|| {
                CoreError::Authority(ro_authority::error::AuthorityError::out_of_band_required(
                    "CON-01 out-of-band proof required to resolve human decision",
                ))
            })?;
            let action_digest = compute_action_digest(
                "decide.resolve",
                decision_id,
                selected_option.as_bytes(),
            );
            let req = ApprovalRequest {
                actor: actor.to_string(),
                actor_role: None,
                required_approver_role: None,
                action_digest,
                summary: format!("Resolve decision {decision_id} -> {selected_option}"),
            };
            receipt_opt = Some(self.verify_human_action(&req, home, sub)?);
        }

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let _goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let current_status = detail
            .decisions
            .iter()
            .find(|d| d.id == decision_id)
            .map(|d| d.status)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("decision {decision_id:?} not found in goal {goal_id:?}"),
            })?;
        if current_status != DecisionStatus::Pending {
            let reason = format!(
                "decision {decision_id:?} in goal {goal_id:?} is no longer pending (current: {:?})",
                current_status
            );
            if let Some(rcpt) = &receipt_opt {
                self.record_stale_state_refusal(
                    &mut detail,
                    "decide.resolve",
                    decision_id,
                    &rcpt.receipt_id,
                    &reason,
                    actor,
                )?;
            }
            return Err(CoreError::InvalidStateTransition { detail: reason });
        }

        let now = now_iso8601(self.clock);
        let dec = detail
            .decisions
            .iter_mut()
            .find(|d| d.id == decision_id)
            .expect("decision verified above");
        dec.status = DecisionStatus::Resolved;
        dec.selected_option = Some(selected_option.clone());
        dec.rationale = Some(rationale);
        if let Some(rcpt) = &receipt_opt {
            dec.approved_by = Some(rcpt.approver_id.clone());
            dec.approval_receipt_id = Some(rcpt.receipt_id.clone());
        }
        dec.updated_at = now;
        let updated = dec.clone();
        self.emit_event(
            &mut detail,
            "decision.resolved",
            actor,
            json!({
                "decision_id": decision_id,
                "selected_option": selected_option,
                "approval_receipt_id": updated.approval_receipt_id,
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(updated)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn evidence_record(
        &self,
        goal_id: &str,
        subject_id: impl Into<String>,
        kind: EvidenceKind,
        verdict: EvidenceVerdict,
        summary: impl Into<String>,
        actor: &str,
        commit_sha: Option<String>,
        dirty: bool,
    ) -> Result<EvidenceRecord, CoreError> {
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let _goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let id = detail.next_id("EVD");
        let rec = EvidenceRecord {
            id: id.clone(),
            subject_id: subject_id.into(),
            kind,
            verdict,
            summary: summary.into(),
            actor: actor.to_string(),
            commit_sha,
            dirty,
            admissible: true,
            inadmissible_reason: None,
            inadmissible_at: None,
            inadmissible_by: None,
            created_at: now_iso8601(self.clock),
        };
        detail.evidence.push(rec.clone());
        self.emit_event(
            &mut detail,
            "evidence.recorded",
            actor,
            json!({ "evidence_id": id, "subject_id": rec.subject_id, "verdict": rec.verdict }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(rec)
    }

    pub fn evidence_inadmissible(
        &self,
        goal_id: &str,
        evidence_id: &str,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<EvidenceRecord, CoreError> {
        let trimmed = require_non_empty_reason("evidence inadmissible --why", &why.into())?;
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot mark evidence inadmissible in status {:?}",
                    goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let ev = detail
            .evidence
            .iter_mut()
            .find(|e| e.id == evidence_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("evidence {evidence_id:?} not found in goal {goal_id:?}"),
            })?;
        if !ev.admissible {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "evidence {evidence_id:?} in goal {goal_id:?} is already marked inadmissible"
                ),
            });
        }
        ev.admissible = false;
        ev.inadmissible_reason = Some(trimmed.clone());
        ev.inadmissible_at = Some(now);
        ev.inadmissible_by = Some(actor.to_string());
        let updated = ev.clone();
        self.emit_event(
            &mut detail,
            "evidence.inadmissible",
            actor,
            json!({
                "evidence_id": updated.id,
                "subject_id": updated.subject_id,
                "kind": updated.kind,
                "why": trimmed,
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(updated)
    }

    pub fn finding_add(
        &self,
        goal_id: &str,
        title: impl Into<String>,
        severity: FindingSeverity,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<FindingRecord, CoreError> {
        self.finding_add_with_consequence(goal_id, title, severity, why, None, actor)
    }

    pub fn finding_add_with_consequence(
        &self,
        goal_id: &str,
        title: impl Into<String>,
        severity: FindingSeverity,
        why: impl Into<String>,
        consequence: Option<String>,
        actor: &str,
    ) -> Result<FindingRecord, CoreError> {
        let why = why.into();
        if why.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "finding --why must not be empty".to_string(),
            });
        }
        let consequence = validate_optional_consequence(consequence.as_deref())
            .map_err(|detail| CoreError::InvalidArgument { detail })?;
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let _goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let id = detail.next_id("FIND");
        let rec = FindingRecord {
            id: id.clone(),
            title: title.into(),
            severity,
            status: FindingStatus::Open,
            why,
            consequence: consequence.clone(),
            resolution: None,
            decision_id: None,
            approval_receipt_id: None,
            carried_to_goal_id: None,
            carried_target_finding_id: None,
            carried_to_behavior_id: None,
            carried_prior_behavior_status: None,
            carried_report: None,
            carried_from_goal_id: None,
            carried_from_finding_id: None,
            actor: actor.to_string(),
            created_at: now.clone(),
            updated_at: now,
        };
        detail.findings.push(rec.clone());
        self.emit_event(
            &mut detail,
            "finding.added",
            actor,
            json!({
                "finding_id": id,
                "severity": severity,
                "consequence": consequence,
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(rec)
    }

    pub fn finding_resolve(
        &self,
        goal_id: &str,
        finding_id: &str,
        resolution: impl Into<String>,
        actor: &str,
    ) -> Result<FindingRecord, CoreError> {
        let note = resolution.into();
        let trimmed = note.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "finding resolution must not be empty".to_string(),
            });
        }
        self.update_finding(
            goal_id,
            finding_id,
            FindingStatus::Resolved,
            trimmed.to_string(),
            actor,
        )
    }

    pub fn finding_ignore(
        &self,
        goal_id: &str,
        finding_id: &str,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<FindingRecord, CoreError> {
        let note = why.into();
        let trimmed = note.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "finding ignore justification (--why) must not be empty".to_string(),
            });
        }
        let pre_goal = self.store.read_goal(goal_id)?;
        if matches!(pre_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot ignore finding in status {:?}",
                    pre_goal.status
                ),
            });
        }
        let detail = self.read_goal_detail(goal_id)?;
        let f = detail
            .findings
            .iter()
            .find(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        if f.severity == FindingSeverity::Blocking {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "ignoring blocking finding {finding_id} requires CON-01 human approval via finding_ignore_verified"
                ),
            });
        }
        self.update_finding(
            goal_id,
            finding_id,
            FindingStatus::Ignored,
            trimmed.to_string(),
            actor,
        )
    }

    /// Ignores an open finding with mandatory `CON-01` human approval whenever severity is `Blocking`.
    pub fn finding_ignore_verified(
        &self,
        goal_id: &str,
        finding_id: &str,
        why: impl Into<String>,
        actor: &str,
        home_dir: &Path,
        approval: Option<ApprovalSubmission>,
    ) -> Result<(FindingRecord, Option<ApprovalReceipt>), CoreError> {
        let note = why.into();
        let trimmed = note.trim().to_string();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "finding ignore justification (--why) must not be empty".to_string(),
            });
        }
        let pre_goal = self.store.read_goal(goal_id)?;
        if matches!(pre_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot ignore finding in status {:?}",
                    pre_goal.status
                ),
            });
        }
        let pre_detail = self.read_goal_detail(goal_id)?;
        let pre_finding = pre_detail
            .findings
            .iter()
            .find(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        if pre_finding.status != FindingStatus::Open {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "finding {finding_id} cannot be ignored from status {:?}",
                    pre_finding.status
                ),
            });
        }

        let receipt = if pre_finding.severity == FindingSeverity::Blocking {
            let submission = approval.ok_or_else(|| CoreError::InvalidArgument {
                detail: format!(
                    "ignoring blocking finding {finding_id} requires CON-01 human approval"
                ),
            })?;
            let payload = format!("{finding_id}:{trimmed}");
            let action_digest =
                compute_action_digest("finding.ignore", goal_id, payload.as_bytes());
            let req = ApprovalRequest {
                actor: actor.to_string(),
                actor_role: None,
                required_approver_role: None,
                action_digest,
                summary: format!("Ignore blocking finding {finding_id} on goal {goal_id}"),
            };
            Some(self.verify_human_action(&req, home_dir, submission)?)
        } else {
            None
        };

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            let reason = format!(
                "goal {goal_id} transitioned to {:?} before finding ignore could commit",
                goal.status
            );
            if let Some(r) = &receipt {
                self.record_stale_state_refusal(
                    &mut detail,
                    "finding.ignore",
                    finding_id,
                    &r.receipt_id,
                    &reason,
                    actor,
                )?;
            }
            return Err(CoreError::InvalidStateTransition { detail: reason });
        }
        let idx = detail
            .findings
            .iter()
            .position(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        if detail.findings[idx].status != FindingStatus::Open {
            let reason = format!(
                "finding {finding_id} is no longer open before ignore commit (current: {:?})",
                detail.findings[idx].status
            );
            if let Some(r) = &receipt {
                self.record_stale_state_refusal(
                    &mut detail,
                    "finding.ignore",
                    finding_id,
                    &r.receipt_id,
                    &reason,
                    actor,
                )?;
            }
            return Err(CoreError::InvalidStateTransition { detail: reason });
        }
        let now = now_iso8601(self.clock);
        detail.findings[idx].status = FindingStatus::Ignored;
        detail.findings[idx].resolution = Some(trimmed.clone());
        detail.findings[idx].updated_at = now;
        let updated = detail.findings[idx].clone();
        self.emit_event(
            &mut detail,
            "finding.updated",
            actor,
            json!({
                "finding_id": finding_id,
                "status": FindingStatus::Ignored,
                "resolution": trimmed,
                "approval_receipt_id": receipt.as_ref().map(|r| r.receipt_id.clone()),
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok((updated, receipt))
    }

    fn update_finding(
        &self,
        goal_id: &str,
        finding_id: &str,
        status: FindingStatus,
        note: String,
        actor: &str,
    ) -> Result<FindingRecord, CoreError> {
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot update finding in status {:?}",
                    goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let f = detail
            .findings
            .iter_mut()
            .find(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        if f.status != FindingStatus::Open {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "finding {finding_id} cannot transition to {status:?} from {:?}",
                    f.status
                ),
            });
        }
        f.status = status;
        f.resolution = Some(note.clone());
        f.updated_at = now;
        let updated = f.clone();
        self.emit_event(
            &mut detail,
            "finding.updated",
            actor,
            json!({ "finding_id": finding_id, "status": status, "resolution": note }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(updated)
    }

    /// Waives an open finding against a resolved human-approved `DEC-*` binding that finding ID,
    /// enforcing live `CON-01` human approval whenever severity is `Blocking`.
    #[allow(clippy::too_many_arguments)]
    pub fn finding_waive_verified(
        &self,
        goal_id: &str,
        finding_id: &str,
        decision_id: &str,
        why: impl Into<String>,
        actor: &str,
        home_dir: &Path,
        approval: Option<ApprovalSubmission>,
    ) -> Result<(FindingRecord, Option<ApprovalReceipt>), CoreError> {
        let trimmed = require_non_empty_reason("finding waive justification (--why)", &why.into())?;
        validate_safe_id("decision_id", decision_id)?;

        let pre_goal = self.store.read_goal(goal_id)?;
        if matches!(pre_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot waive finding in status {:?}",
                    pre_goal.status
                ),
            });
        }
        let pre_detail = self.read_goal_detail(goal_id)?;
        let pre_finding = pre_detail
            .findings
            .iter()
            .find(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        validate_waive_preconditions(goal_id, pre_finding, &pre_detail, decision_id)?;

        let receipt = if pre_finding.severity == FindingSeverity::Blocking {
            let submission = approval.ok_or_else(|| CoreError::InvalidArgument {
                detail: format!(
                    "waiving blocking finding {finding_id} requires CON-01 human approval"
                ),
            })?;
            let payload = format!("{finding_id}:{decision_id}:{trimmed}");
            let action_digest =
                compute_action_digest("finding.waive", goal_id, payload.as_bytes());
            let req = ApprovalRequest {
                actor: actor.to_string(),
                actor_role: None,
                required_approver_role: None,
                action_digest,
                summary: format!(
                    "Waive blocking finding {finding_id} on goal {goal_id} under {decision_id}"
                ),
            };
            Some(self.verify_human_action(&req, home_dir, submission)?)
        } else {
            None
        };

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            let reason = format!(
                "goal {goal_id} transitioned to {:?} before finding waive could commit",
                goal.status
            );
            if let Some(r) = &receipt {
                self.record_stale_state_refusal(
                    &mut detail,
                    "finding.waive",
                    finding_id,
                    &r.receipt_id,
                    &reason,
                    actor,
                )?;
            }
            return Err(CoreError::InvalidStateTransition { detail: reason });
        }
        let idx = detail
            .findings
            .iter()
            .position(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        if let Err(err) = validate_waive_preconditions(
            goal_id,
            &detail.findings[idx],
            &detail,
            decision_id,
        ) {
            if let Some(r) = &receipt {
                self.record_stale_state_refusal(
                    &mut detail,
                    "finding.waive",
                    finding_id,
                    &r.receipt_id,
                    &err.to_string(),
                    actor,
                )?;
            }
            return Err(err);
        }

        let now = now_iso8601(self.clock);
        let receipt_id = receipt.as_ref().map(|r| r.receipt_id.clone());
        let f = &mut detail.findings[idx];
        f.status = FindingStatus::Waived;
        f.resolution = Some(trimmed.clone());
        f.decision_id = Some(decision_id.to_string());
        f.approval_receipt_id = receipt_id.clone();
        f.updated_at = now;
        let updated = f.clone();
        self.emit_event(
            &mut detail,
            "finding.waived",
            actor,
            json!({
                "finding_id": finding_id,
                "decision_id": decision_id,
                "why": trimmed,
                "approval_receipt_id": receipt_id,
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok((updated, receipt))
    }

    pub fn finding_carry_to_goal(
        &self,
        goal_id: &str,
        finding_id: &str,
        to_goal_id: &str,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<(FindingRecord, FindingRecord), CoreError> {
        let trimmed = require_non_empty_reason("finding carry --why", &why.into())?;
        if to_goal_id == goal_id {
            return Err(CoreError::InvalidArgument {
                detail: format!("cannot carry finding {finding_id:?} from {goal_id:?} to itself"),
            });
        }
        let (_l1, _l2) = self.acquire_dual_goal_locks(goal_id, to_goal_id)?;
        let src_goal = self.store.read_goal(goal_id)?;
        if matches!(src_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot carry finding in status {:?}",
                    src_goal.status
                ),
            });
        }
        let dst_goal = self.store.read_goal(to_goal_id)?;
        if dst_goal.status != GoalStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "target goal {to_goal_id} must be Active to receive carried finding (status={:?})",
                    dst_goal.status
                ),
            });
        }

        let mut src_detail = self.read_goal_detail(goal_id)?;
        let dst_detail_orig = self.read_goal_detail(to_goal_id)?;
        let mut dst_detail = dst_detail_orig.clone();

        let src_idx = src_detail
            .findings
            .iter()
            .position(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        let src_snapshot = src_detail.findings[src_idx].clone();
        if src_snapshot.severity == FindingSeverity::Blocking {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "cannot carry blocking finding {finding_id:?}; blocking findings must be resolved, ignored, or waived via CON-01"
                ),
            });
        }
        if src_snapshot.status != FindingStatus::Open {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "finding {finding_id:?} cannot be carried from status {:?}",
                    src_snapshot.status
                ),
            });
        }

        let now = now_iso8601(self.clock);
        let dst_finding_id = dst_detail.next_id("FIND");
        let dst_finding = FindingRecord {
            id: dst_finding_id.clone(),
            title: src_snapshot.title.clone(),
            severity: FindingSeverity::Advisory,
            status: FindingStatus::Open,
            why: format!("{} [carried from {goal_id}/{finding_id}: {trimmed}]", src_snapshot.why),
            consequence: src_snapshot.consequence.clone(),
            resolution: None,
            decision_id: None,
            approval_receipt_id: None,
            carried_to_goal_id: None,
            carried_target_finding_id: None,
            carried_to_behavior_id: None,
            carried_prior_behavior_status: None,
            carried_report: None,
            carried_from_goal_id: Some(goal_id.to_string()),
            carried_from_finding_id: Some(finding_id.to_string()),
            actor: actor.to_string(),
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        dst_detail.findings.push(dst_finding.clone());

        let src_finding = &mut src_detail.findings[src_idx];
        src_finding.status = FindingStatus::Carried;
        src_finding.resolution = Some(trimmed.clone());
        src_finding.carried_to_goal_id = Some(to_goal_id.to_string());
        src_finding.carried_target_finding_id = Some(dst_finding_id.clone());
        src_finding.updated_at = now;
        let updated_src = src_finding.clone();

        self.write_goal_detail(&dst_detail)?;
        if let Err(err) = self.write_goal_detail(&src_detail) {
            let _ = self.write_goal_detail(&dst_detail_orig);
            return Err(err);
        }
        self.emit_event(
            &mut dst_detail,
            "finding.carried_in",
            actor,
            json!({
                "finding_id": dst_finding_id,
                "from_goal_id": goal_id,
                "from_finding_id": finding_id,
                "why": trimmed,
            }),
        )?;
        self.write_goal_detail(&dst_detail)?;
        self.emit_event(
            &mut src_detail,
            "finding.carried",
            actor,
            json!({
                "finding_id": finding_id,
                "to_goal_id": to_goal_id,
                "target_finding_id": dst_finding_id,
                "why": trimmed,
            }),
        )?;
        self.write_goal_detail(&src_detail)?;
        Ok((updated_src, dst_finding))
    }

    pub fn finding_carry_to_behavior(
        &self,
        goal_id: &str,
        finding_id: &str,
        behavior_id: &str,
        report: impl Into<String>,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<(FindingRecord, BehaviorRecord), CoreError> {
        let trimmed_why = require_non_empty_reason("finding carry --why", &why.into())?;
        let trimmed_report = require_non_empty_reason("finding carry --report", &report.into())?;
        validate_safe_id("behavior_id", behavior_id)?;

        // Global lock order across engine: goal_lock(min) < goal_lock(max) < store_lock.
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let _store_lock = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;

        let src_goal = self.store.read_goal(goal_id)?;
        if matches!(src_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot carry finding in status {:?}",
                    src_goal.status
                ),
            });
        }
        let mut detail = self.read_goal_detail(goal_id)?;
        let idx = detail
            .findings
            .iter()
            .position(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        if detail.findings[idx].severity == FindingSeverity::Blocking {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "cannot carry blocking finding {finding_id:?}; blocking findings must be resolved, ignored, or waived via CON-01"
                ),
            });
        }
        if detail.findings[idx].status != FindingStatus::Open {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "finding {finding_id:?} cannot be carried from status {:?}",
                    detail.findings[idx].status
                ),
            });
        }

        let behavior_orig = self.read_behavior_exact(behavior_id)?;
        if behavior_orig.status == BehaviorStatus::Retired {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot carry finding {finding_id:?} onto retired behavior {behavior_id:?}"
                ),
            });
        }

        let now = now_iso8601(self.clock);
        let prior_status = behavior_orig.status;
        let mut behavior = behavior_orig.clone();
        behavior.status = BehaviorStatus::Defect;
        behavior.updated_at = now.clone();
        behavior.validate()?;

        let defect_path = self.behavior_defect_path(behavior_id);
        let defect_backup = if defect_path.exists() {
            Some(std::fs::read(&defect_path)?)
        } else {
            None
        };
        let mut defect_doc: serde_json::Value = match &defect_backup {
            Some(bytes) => serde_json::from_slice(bytes).map_err(|e| CoreError::SchemaViolation {
                detail: format!("invalid behavior-defects/{behavior_id}.json: {e}"),
            })?,
            None => json!({
                "schema_version": STORE_SCHEMA_VERSION,
                "behavior_id": behavior_id,
            }),
        };
        let obj = defect_doc.as_object_mut().ok_or_else(|| CoreError::SchemaViolation {
            detail: format!("behavior-defects/{behavior_id}.json must be a JSON object"),
        })?;
        if !obj.contains_key("pre_existing_defect") {
            if prior_status == BehaviorStatus::Defect {
                let pre = obj.get("defect").cloned().unwrap_or_else(|| json!(true));
                obj.insert("pre_existing_defect".to_string(), pre);
            } else {
                obj.insert("pre_existing_defect".to_string(), serde_json::Value::Null);
            }
        }
        if prior_status == BehaviorStatus::Active || !obj.contains_key("defect") {
            obj.insert(
                "defect".to_string(),
                json!({
                    "report": trimmed_report,
                    "goal_id": goal_id,
                    "finding_id": finding_id,
                    "why": trimmed_why,
                    "actor": actor,
                    "recorded_at": now,
                }),
            );
        }
        let carried_entry = json!({
            "goal_id": goal_id,
            "finding_id": finding_id,
            "report": trimmed_report,
            "why": trimmed_why,
            "actor": actor,
            "recorded_at": now,
        });
        let carried_list = obj
            .entry("carried_findings".to_string())
            .or_insert_with(|| json!([]));
        if let Some(arr) = carried_list.as_array_mut() {
            arr.push(carried_entry);
        }

        self.store.write_behavior_locked(&behavior)?;
        atomic_write_json(&defect_path, &defect_doc)?;

        let f = &mut detail.findings[idx];
        f.status = FindingStatus::Carried;
        f.resolution = Some(trimmed_why.clone());
        f.carried_to_behavior_id = Some(behavior_id.to_string());
        f.carried_prior_behavior_status = Some(prior_status);
        f.carried_report = Some(trimmed_report.clone());
        f.updated_at = now;
        let updated_finding = f.clone();

        if let Err(err) = self.write_goal_detail(&detail) {
            let _ = self.store.write_behavior_locked(&behavior_orig);
            match defect_backup {
                Some(bytes) => {
                    let _ = ro_store::atomic::atomic_write_bytes(&defect_path, &bytes);
                }
                None => {
                    let _ = std::fs::remove_file(&defect_path);
                }
            }
            return Err(err);
        }
        self.emit_event_locked(
            &mut detail,
            "finding.carried",
            actor,
            json!({
                "finding_id": finding_id,
                "to_behavior_id": behavior_id,
                "report": trimmed_report,
                "why": trimmed_why,
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok((updated_finding, behavior))
    }

    pub fn finding_uncarry(
        &self,
        goal_id: &str,
        finding_id: &str,
        why: impl Into<String>,
        actor: &str,
    ) -> Result<FindingRecord, CoreError> {
        let trimmed = require_non_empty_reason("finding uncarry --why", &why.into())?;

        // Peek source finding first to determine lock acquisition order without holding stale state.
        let peek_detail = self.read_goal_detail(goal_id)?;
        let peek_finding = peek_detail
            .findings
            .iter()
            .find(|f| f.id == finding_id)
            .ok_or_else(|| CoreError::NotFound {
                detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
            })?;
        if peek_finding.status != FindingStatus::Carried {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "finding {finding_id:?} cannot be uncarried from status {:?}",
                    peek_finding.status
                ),
            });
        }

        if let Some(ref target_goal_id) = peek_finding.carried_to_goal_id {
            let target_goal_id = target_goal_id.clone();
            if target_goal_id == goal_id {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "carried finding {finding_id:?} in goal {goal_id:?} points to itself"
                    ),
                });
            }
            let (_l1, _l2) = self.acquire_dual_goal_locks(goal_id, &target_goal_id)?;
            let src_goal = self.store.read_goal(goal_id)?;
            if matches!(src_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "goal {goal_id} cannot uncarry finding in status {:?}",
                        src_goal.status
                    ),
                });
            }
            let dst_goal = self.store.read_goal(&target_goal_id)?;
            if matches!(
                dst_goal.status,
                GoalStatus::Accepted | GoalStatus::Cancelled | GoalStatus::Satisfied
            ) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "cannot uncarry finding from target goal {target_goal_id} in status {:?}",
                        dst_goal.status
                    ),
                });
            }
            let mut src_detail = self.read_goal_detail(goal_id)?;
            let dst_detail_orig = self.read_goal_detail(&target_goal_id)?;
            let mut dst_detail = dst_detail_orig.clone();

            let src_idx = src_detail
                .findings
                .iter()
                .position(|f| f.id == finding_id)
                .ok_or_else(|| CoreError::NotFound {
                    detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
                })?;
            if src_detail.findings[src_idx].status != FindingStatus::Carried {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "finding {finding_id:?} is no longer Carried (status={:?})",
                        src_detail.findings[src_idx].status
                    ),
                });
            }
            if src_detail.findings[src_idx].carried_to_goal_id.as_deref()
                != Some(target_goal_id.as_str())
            {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "finding {finding_id:?} carried target changed concurrently (expected goal {target_goal_id:?})"
                    ),
                });
            }
            let target_finding_id = src_detail.findings[src_idx]
                .carried_target_finding_id
                .clone()
                .ok_or_else(|| CoreError::InvalidStateTransition {
                    detail: format!(
                        "carried finding {finding_id:?} lacks target finding linkage"
                    ),
                })?;
            let dst_idx = dst_detail
                .findings
                .iter()
                .position(|f| f.id == target_finding_id)
                .ok_or_else(|| CoreError::InvalidStateTransition {
                    detail: format!(
                        "carried target finding {target_finding_id:?} missing from goal {target_goal_id:?}"
                    ),
                })?;
            if dst_detail.findings[dst_idx].status != FindingStatus::Open {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "cannot uncarry finding {finding_id:?}: target finding {target_finding_id:?} is no longer Open ({:?})",
                        dst_detail.findings[dst_idx].status
                    ),
                });
            }
            if dst_detail
                .evidence
                .iter()
                .any(|e| e.subject_id == target_finding_id)
            {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "cannot uncarry finding {finding_id:?}: target finding {target_finding_id:?} already has recorded evidence"
                    ),
                });
            }

            let now = now_iso8601(self.clock);
            dst_detail.findings.remove(dst_idx);
            let f = &mut src_detail.findings[src_idx];
            clear_carry_fields(f, &now);
            let restored = f.clone();

            self.write_goal_detail(&dst_detail)?;
            if let Err(err) = self.write_goal_detail(&src_detail) {
                let _ = self.write_goal_detail(&dst_detail_orig);
                return Err(err);
            }
            self.emit_event(
                &mut dst_detail,
                "finding.uncarried_removed",
                actor,
                json!({
                    "removed_finding_id": target_finding_id,
                    "source_goal_id": goal_id,
                    "source_finding_id": finding_id,
                    "why": trimmed,
                }),
            )?;
            self.write_goal_detail(&dst_detail)?;
            self.emit_event(
                &mut src_detail,
                "finding.uncarried",
                actor,
                json!({
                    "finding_id": finding_id,
                    "target_goal_id": target_goal_id,
                    "why": trimmed,
                }),
            )?;
            self.write_goal_detail(&src_detail)?;
            return Ok(restored);
        }

        if let Some(ref target_behavior_id) = peek_finding.carried_to_behavior_id {
            let target_behavior_id = target_behavior_id.clone();
            let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
            let _store_lock = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;

            let src_goal = self.store.read_goal(goal_id)?;
            if matches!(src_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "goal {goal_id} cannot uncarry finding in status {:?}",
                        src_goal.status
                    ),
                });
            }
            let mut detail = self.read_goal_detail(goal_id)?;
            let idx = detail
                .findings
                .iter()
                .position(|f| f.id == finding_id)
                .ok_or_else(|| CoreError::NotFound {
                    detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
                })?;
            if detail.findings[idx].status != FindingStatus::Carried {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "finding {finding_id:?} is no longer Carried (status={:?})",
                        detail.findings[idx].status
                    ),
                });
            }
            if detail.findings[idx].carried_to_behavior_id.as_deref()
                != Some(target_behavior_id.as_str())
            {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "finding {finding_id:?} carried behavior target changed concurrently (expected {target_behavior_id:?})"
                    ),
                });
            }

            let behavior_orig = self.read_behavior_exact(&target_behavior_id)?;
            if behavior_orig.status == BehaviorStatus::Retired {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "cannot uncarry finding {finding_id:?}: target behavior {target_behavior_id:?} is retired"
                    ),
                });
            }

            let prior_status = detail.findings[idx]
                .carried_prior_behavior_status
                .unwrap_or(BehaviorStatus::Active);
            let now = now_iso8601(self.clock);
            let defect_path = self.behavior_defect_path(&target_behavior_id);
            let defect_backup = if defect_path.exists() {
                Some(std::fs::read(&defect_path)?)
            } else {
                None
            };

            let mut behavior = behavior_orig.clone();
            let mut wrote_behavior = false;
            if let Some(ref bytes) = defect_backup {
                let mut doc: serde_json::Value =
                    serde_json::from_slice(bytes).map_err(|e| CoreError::SchemaViolation {
                        detail: format!(
                            "invalid behavior-defects/{target_behavior_id}.json: {e}"
                        ),
                    })?;
                if let Some(arr) = doc
                    .get_mut("carried_findings")
                    .and_then(|v| v.as_array_mut())
                {
                    arr.retain(|entry| {
                        !(entry.get("goal_id").and_then(|v| v.as_str()) == Some(goal_id)
                            && entry.get("finding_id").and_then(|v| v.as_str()) == Some(finding_id))
                    });
                }
                let remaining_carries = doc
                    .get("carried_findings")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let has_explicit_marker = doc.get("pre_existing_defect").is_some();
                let pre_existing = doc
                    .get("pre_existing_defect")
                    .filter(|v| !v.is_null() && v.as_bool() != Some(false))
                    .cloned()
                    .or_else(|| {
                        if !has_explicit_marker && prior_status == BehaviorStatus::Defect {
                            Some(doc.get("defect").cloned().unwrap_or_else(|| json!(true)))
                        } else {
                            None
                        }
                    });

                if remaining_carries.is_empty() && pre_existing.is_none() {
                    behavior.status = BehaviorStatus::Active;
                    behavior.updated_at = now.clone();
                    behavior.validate()?;
                    self.store.write_behavior_locked(&behavior)?;
                    wrote_behavior = true;
                    std::fs::remove_file(&defect_path)?;
                } else {
                    if let Some(obj) = doc.as_object_mut() {
                        if let Some(pre) = pre_existing {
                            if !pre.is_boolean() {
                                obj.insert("defect".to_string(), pre);
                            }
                        } else if let Some(first_remaining) = remaining_carries.first() {
                            obj.insert("defect".to_string(), first_remaining.clone());
                        }
                    }
                    atomic_write_json(&defect_path, &doc)?;
                }
            } else if prior_status == BehaviorStatus::Active {
                behavior.status = BehaviorStatus::Active;
                behavior.updated_at = now.clone();
                behavior.validate()?;
                self.store.write_behavior_locked(&behavior)?;
                wrote_behavior = true;
            }

            let f = &mut detail.findings[idx];
            clear_carry_fields(f, &now);
            let restored = f.clone();
            if let Err(err) = self.write_goal_detail(&detail) {
                if wrote_behavior {
                    let _ = self.store.write_behavior_locked(&behavior_orig);
                }
                match defect_backup {
                    Some(bytes) => {
                        let _ = ro_store::atomic::atomic_write_bytes(&defect_path, &bytes);
                    }
                    None => {
                        let _ = std::fs::remove_file(&defect_path);
                    }
                }
                return Err(err);
            }
            self.emit_event_locked(
                &mut detail,
                "finding.uncarried",
                actor,
                json!({
                    "finding_id": finding_id,
                    "target_behavior_id": target_behavior_id,
                    "why": trimmed,
                }),
            )?;
            self.write_goal_detail(&detail)?;
            return Ok(restored);
        }

        Err(CoreError::InvalidStateTransition {
            detail: format!("finding {finding_id:?} lacks carried target linkage"),
        })
    }

    pub fn test_register(
        &self,
        goal_id: &str,
        pattern: impl Into<String>,
        command: Vec<String>,
        covers_behaviors: Vec<String>,
        actor: &str,
    ) -> Result<TestRegistryEntry, CoreError> {
        if command.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "test registry command argv must not be empty".to_string(),
            });
        }
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let _goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let id = detail.next_id("TEST");
        let entry = TestRegistryEntry {
            id: id.clone(),
            pattern: pattern.into(),
            command,
            covers_behaviors,
        };
        detail.test_registry.push(entry.clone());
        self.emit_event(
            &mut detail,
            "test.registered",
            actor,
            json!({ "test_id": id }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(entry)
    }

    pub fn test_record_run(
        &self,
        goal_id: &str,
        passed: bool,
        dirty: bool,
        commit_sha: Option<String>,
        summary: impl Into<String>,
        actor: &str,
    ) -> Result<TestRunRecord, CoreError> {
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let _goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let run_id = detail.next_id("RUN");
        let rec = TestRunRecord {
            run_id: run_id.clone(),
            passed,
            dirty,
            commit_sha,
            executed_at: now_iso8601(self.clock),
            summary: summary.into(),
        };
        detail.test_runs.push(rec.clone());
        self.emit_event(
            &mut detail,
            "test.run_recorded",
            actor,
            json!({ "run_id": run_id, "passed": passed, "dirty": dirty }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(rec)
    }

    pub fn certify_record(
        &self,
        goal_id: &str,
        verdict: EvidenceVerdict,
        dirty: bool,
        commit_sha: Option<String>,
        summary: impl Into<String>,
        actor: &str,
    ) -> Result<CertificationRecord, CoreError> {
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        self.certify_record_unlocked(goal_id, verdict, dirty, commit_sha, summary, actor)
    }

    fn certify_record_unlocked(
        &self,
        goal_id: &str,
        verdict: EvidenceVerdict,
        dirty: bool,
        commit_sha: Option<String>,
        summary: impl Into<String>,
        actor: &str,
    ) -> Result<CertificationRecord, CoreError> {
        let _goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let cert_id = detail.next_id("CERT");
        let rec = CertificationRecord {
            cert_id: cert_id.clone(),
            verdict,
            actor: actor.to_string(),
            commit_sha,
            dirty,
            summary: summary.into(),
            certified_at: now_iso8601(self.clock),
            round: None,
            rung: None,
            request_id: None,
            brief_sha256: None,
            transcript_sha256: None,
            notes: Vec::new(),
        };
        detail.certification = Some(rec.clone());
        self.emit_event(
            &mut detail,
            "certification.recorded",
            actor,
            json!({ "cert_id": cert_id, "verdict": verdict, "dirty": dirty }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok(rec)
    }

    /// Records a manual certification verdict with mandatory `CON-01` proof so an agent cannot
    /// satisfy the certification close gate by unauthenticated self-assertion.
    #[allow(clippy::too_many_arguments)]
    pub fn certify_record_verified(
        &self,
        goal_id: &str,
        verdict: EvidenceVerdict,
        dirty: bool,
        commit_sha: Option<String>,
        summary: impl Into<String>,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(CertificationRecord, ApprovalReceipt), CoreError> {
        let pre_goal = self.store.read_goal(goal_id)?;
        if matches!(pre_goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot record certification in status {:?}",
                    pre_goal.status
                ),
            });
        }
        let summary = summary.into();
        let payload = format!("{verdict:?}:{summary}");
        let action_digest = compute_action_digest("certify.record", goal_id, payload.as_bytes());
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: format!("Record certification {verdict:?} for goal {goal_id}"),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            let mut detail = self.read_goal_detail(goal_id)?;
            let reason = format!(
                "goal {goal_id} transitioned to {:?} before certification could commit",
                goal.status
            );
            self.record_stale_state_refusal(
                &mut detail,
                "certify.record",
                goal_id,
                &receipt.receipt_id,
                &reason,
                actor,
            )?;
            return Err(CoreError::InvalidStateTransition { detail: reason });
        }
        let rec = self.certify_record_unlocked(goal_id, verdict, dirty, commit_sha, summary, actor)?;
        Ok((rec, receipt))
    }

    /// Assembles a controller-owned adversarial brief for an independent `Advisor` review or
    /// `Certifier` pass on `goal_id`.
    // governs: B-bc9951a2
    pub fn assemble_adversarial_brief(
        &self,
        goal_id: &str,
        role: AdversarialRole,
        head_commit: Option<String>,
    ) -> Result<AdversarialBrief, CoreError> {
        validate_safe_id("goal_id", goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        let detail = self.read_goal_detail(goal_id)?;
        let outcomes = self.outcome_list()?;
        let active_behaviors = self.behavior_list(None, None, Some(BehaviorStatus::Active))?;
        let audit = self.audit(goal_id)?;
        let events = self.store.read_events(goal_id)?;
        let timestamp = now_iso8601(self.clock);
        Ok(build_adversarial_brief(
            &goal,
            &detail,
            &outcomes,
            &active_behaviors,
            &audit,
            &events,
            role,
            head_commit,
            &timestamp,
        ))
    }

    /// Persists a validated `ro-adversarial/1` report under `.goal.lock`: records blocking and
    /// advisory findings with consequences, collects notes, and updates `certification` or adds
    /// a `Review` evidence record. Refuses accepted or cancelled goals.
    // governs: B-a0f76f7c
    pub fn record_adversarial_result(
        &self,
        goal_id: &str,
        brief: &AdversarialBrief,
        validated: &ValidatedAdversarialReport,
        rung_label: &str,
        dirty: bool,
        commit_sha: Option<String>,
    ) -> Result<AdversarialRecordOutcome, CoreError> {
        validate_safe_id("goal_id", goal_id)?;
        if brief.goal_id != goal_id
            || validated.report.goal_id != goal_id
            || validated.report.role != brief.role
            || validated.report.request_id != brief.request_id
        {
            return Err(CoreError::InvalidArgument {
                detail: "validated adversarial report does not match goal_id or brief".to_string(),
            });
        }

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        if matches!(goal.status, GoalStatus::Accepted | GoalStatus::Cancelled) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} cannot record adversarial result in status {:?}",
                    goal.status
                ),
            });
        }

        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let actor = format!("{}:{}", brief.role.as_str(), rung_label);
        let mut finding_ids = Vec::new();
        let mut notes = Vec::new();

        for f in &validated.report.findings {
            if f.severity == AdversarialFindingSeverity::Note {
                notes.push(format!("{}: {}", f.title.trim(), f.description.trim()));
                continue;
            }
            let Some(severity) = map_finding_severity(f.severity) else {
                continue;
            };
            let consequence = validate_optional_consequence(f.consequence.as_deref())
                .map_err(|detail| CoreError::InvalidArgument { detail })?;
            let id = detail.next_id("FIND");
            let rec = FindingRecord {
                id: id.clone(),
                title: f.title.trim().to_string(),
                severity,
                status: FindingStatus::Open,
                why: format_finding_why(f),
                consequence: consequence.clone(),
                resolution: None,
                decision_id: None,
                approval_receipt_id: None,
                carried_to_goal_id: None,
                carried_target_finding_id: None,
                carried_to_behavior_id: None,
                carried_prior_behavior_status: None,
                carried_report: None,
                carried_from_goal_id: None,
                carried_from_finding_id: None,
                actor: actor.clone(),
                created_at: now.clone(),
                updated_at: now.clone(),
            };
            detail.findings.push(rec);
            self.emit_event(
                &mut detail,
                "finding.added",
                &actor,
                json!({
                    "finding_id": id,
                    "severity": severity,
                    "consequence": consequence,
                    "source": brief.role.as_str(),
                    "request_id": brief.request_id,
                }),
            )?;
            finding_ids.push(id);
        }

        let round = match brief.role {
            AdversarialRole::Certifier => {
                detail.certification_rounds = detail.certification_rounds.saturating_add(1);
                detail.certification_rounds
            }
            AdversarialRole::Advisor => {
                detail.review_rounds = detail.review_rounds.saturating_add(1);
                detail.review_rounds
            }
        };

        let summary = format!(
            "round={} rung={} verdict={:?} blocking={} minor={} notes={}",
            round,
            rung_label,
            validated.effective_verdict,
            validated.blocking_count,
            validated.minor_count,
            notes.len()
        );

        let (certification, evidence) = match brief.role {
            AdversarialRole::Certifier => {
                let cert_id = detail.next_id("CERT");
                let cert = CertificationRecord {
                    cert_id: cert_id.clone(),
                    verdict: validated.effective_verdict,
                    actor: actor.clone(),
                    commit_sha,
                    dirty,
                    summary: summary.clone(),
                    certified_at: now,
                    round: Some(round),
                    rung: Some(rung_label.to_string()),
                    request_id: Some(brief.request_id.clone()),
                    brief_sha256: Some(brief.brief_sha256.clone()),
                    transcript_sha256: Some(validated.transcript_sha256.clone()),
                    notes: notes.clone(),
                };
                detail.certification = Some(cert.clone());
                self.emit_event(
                    &mut detail,
                    "certification.recorded",
                    &actor,
                    json!({
                        "cert_id": cert_id,
                        "verdict": validated.effective_verdict,
                        "dirty": dirty,
                        "round": round,
                        "rung": rung_label,
                        "request_id": brief.request_id,
                        "brief_sha256": brief.brief_sha256,
                        "transcript_sha256": validated.transcript_sha256,
                    }),
                )?;
                (Some(cert), None)
            }
            AdversarialRole::Advisor => {
                let ev_id = detail.next_id("EVD");
                let ev = EvidenceRecord {
                    id: ev_id.clone(),
                    subject_id: goal_id.to_string(),
                    kind: EvidenceKind::Review,
                    verdict: validated.effective_verdict,
                    summary: summary.clone(),
                    actor: actor.clone(),
                    commit_sha,
                    dirty,
                    admissible: true,
                    inadmissible_reason: None,
                    inadmissible_at: None,
                    inadmissible_by: None,
                    created_at: now,
                };
                detail.evidence.push(ev.clone());
                self.emit_event(
                    &mut detail,
                    "evidence.recorded",
                    &actor,
                    json!({
                        "evidence_id": ev_id,
                        "subject_id": goal_id,
                        "verdict": validated.effective_verdict,
                    }),
                )?;
                self.emit_event(
                    &mut detail,
                    "review.recorded",
                    &actor,
                    json!({
                        "evidence_id": ev_id,
                        "verdict": validated.effective_verdict,
                        "dirty": dirty,
                        "round": round,
                        "rung": rung_label,
                        "request_id": brief.request_id,
                        "brief_sha256": brief.brief_sha256,
                        "transcript_sha256": validated.transcript_sha256,
                        "notes": notes,
                    }),
                )?;
                (None, Some(ev))
            }
        };

        self.write_goal_detail(&detail)?;
        Ok(AdversarialRecordOutcome {
            role: brief.role,
            round,
            effective_verdict: validated.effective_verdict,
            finding_ids,
            notes,
            certification,
            evidence,
        })
    }

    // -----------------------------------------------------------------------
    // Traceability Audit, Close Gates, CON-01 Acceptance
    // -----------------------------------------------------------------------

    /// Generates a deterministic, human-readable Markdown **Before you accept** report for `goal_id`.
    /// Works across all existing goal statuses and refuses unknown goal identifiers with `not_found`.
    pub fn before_you_accept(&self, goal_id: &str) -> Result<BeforeYouAcceptReport, CoreError> {
        validate_safe_id("goal_id", goal_id)?;
        if !self.goal_json_path(goal_id).exists() {
            return Err(CoreError::NotFound {
                detail: format!("goal {goal_id:?} not found"),
            });
        }
        let goal = self.store.read_goal(goal_id)?;
        let detail = self.read_goal_detail(goal_id)?;
        let outcomes = self.outcome_list()?;
        let all_behaviors = self.behavior_list(None, None, None)?;
        let active_behaviors: Vec<BehaviorRecord> = all_behaviors
            .iter()
            .filter(|b| b.status == BehaviorStatus::Active)
            .cloned()
            .collect();
        let checked_paths: BTreeSet<String> = detail
            .work_items
            .iter()
            .flat_map(|w| w.changed_paths.iter().cloned())
            .collect();
        let active_conflicts =
            self.goal_relevant_active_conflicts(&goal, &detail, &all_behaviors, &checked_paths)?;
        let audit = self.audit(goal_id)?;
        let events = self.store.read_events(goal_id)?;
        let test_issues =
            latest_test_run_issues(&self.workspace_root, &detail, &events, None);
        let cert_issues = certification_issues(&self.workspace_root, &detail, &events, None);
        Ok(build_before_you_accept_report(
            &goal,
            &detail,
            &outcomes,
            &active_behaviors,
            &active_conflicts,
            &audit,
            &events,
            test_issues,
            cert_issues,
        ))
    }

    /// Audits `code -> behavior -> outcome` traceability, source anchors (`governs:`/`verifies:`),
    /// open work items, blocking findings, evidence integrity, defect behaviors, and pending decisions for `goal_id`.
    pub fn audit(&self, goal_id: &str) -> Result<AuditReport, CoreError> {
        evaluate_audit_in(&self.workspace_root, self.store.ro_dir(), goal_id)
    }

    /// Evaluates every close gate in strictly read-only mode without opening `.store.lock`,
    /// `.goal.lock`, or creating/modifying `ro-index.sqlite*`.
    pub fn close_check_readonly(
        workspace_root: impl AsRef<Path>,
        goal_id: &str,
        git_dirty: bool,
        head_commit: Option<String>,
        expected_head_sha: Option<&str>,
    ) -> Result<CloseCheckReport, CoreError> {
        let workspace_root = workspace_root.as_ref();
        let ro_dir = workspace_root.join(".ro");
        let repo_path = ro_dir.join("repo.json");
        if !repo_path.is_file() {
            return Err(CoreError::NotInitialized {
                detail: format!("{} does not exist", repo_path.display()),
            });
        }
        let cfg: RepoConfig = read_json(&repo_path)?;
        cfg.validate()?;

        let goal = read_goal_exact_in(&ro_dir, goal_id)?;
        let detail = read_goal_detail_in(&ro_dir, goal_id)?;
        let events = read_events_in(&ro_dir, goal_id)?;
        let audit = evaluate_audit_in(workspace_root, &ro_dir, goal_id)?;
        let test_issues =
            latest_test_run_issues(workspace_root, &detail, &events, expected_head_sha);
        let cert_issues =
            certification_issues(workspace_root, &detail, &events, expected_head_sha);
        let surfaces = SurfaceManager::new(workspace_root).check()?;

        let mut structured_issues = Vec::new();
        let mut issues = Vec::new();
        if goal.status != GoalStatus::Active {
            let msg = format!(
                "goal {goal_id} status is {:?}; must be active for close-check",
                goal.status
            );
            structured_issues.push(CloseCheckIssue {
                category: "status".to_string(),
                message: msg.clone(),
            });
            issues.push(msg);
        }
        for msg in &audit.issues {
            structured_issues.push(CloseCheckIssue {
                category: audit_issue_category(msg).to_string(),
                message: msg.clone(),
            });
            issues.push(msg.clone());
        }
        for msg in &test_issues {
            structured_issues.push(CloseCheckIssue {
                category: "test".to_string(),
                message: msg.clone(),
            });
            issues.push(msg.clone());
        }
        for msg in &cert_issues {
            structured_issues.push(CloseCheckIssue {
                category: "certification".to_string(),
                message: msg.clone(),
            });
            issues.push(msg.clone());
        }

        let (surfaces_ok, surfaces_issues) = summarize_surface_issues(&surfaces);
        for msg in &surfaces_issues {
            structured_issues.push(CloseCheckIssue {
                category: "surfaces".to_string(),
                message: msg.clone(),
            });
            issues.push(msg.clone());
        }

        if git_dirty {
            let msg = "working tree has uncommitted or untracked changes".to_string();
            structured_issues.push(CloseCheckIssue {
                category: "git_hygiene".to_string(),
                message: msg.clone(),
            });
            issues.push(msg);
        }

        Ok(CloseCheckReport {
            goal_id: goal_id.to_string(),
            passed: issues.is_empty(),
            status: goal.status,
            head_commit,
            git_dirty,
            audit,
            test_issues,
            certification_issues: cert_issues,
            surfaces_ok,
            surfaces_issues,
            issues,
            structured_issues,
        })
    }

    /// Runs strictly read-only close-gate verification on this workspace.
    pub fn close_check(
        &self,
        goal_id: &str,
        git_dirty: bool,
        head_commit: Option<String>,
        expected_head_sha: Option<&str>,
    ) -> Result<CloseCheckReport, CoreError> {
        Self::close_check_readonly(
            &self.workspace_root,
            goal_id,
            git_dirty,
            head_commit,
            expected_head_sha,
        )
    }

    /// Lists recorded close attempts under `.ro/close-attempts/` chronologically without
    /// acquiring locks or creating/modifying `ro-index.sqlite*`.
    pub fn close_attempt_list_readonly(
        workspace_root: impl AsRef<Path>,
        goal_id: Option<&str>,
    ) -> Result<Vec<CloseAttemptRecord>, CoreError> {
        let workspace_root = workspace_root.as_ref();
        let ro_dir = workspace_root.join(".ro");
        let repo_path = ro_dir.join("repo.json");
        if !repo_path.is_file() {
            return Err(CoreError::NotInitialized {
                detail: format!("{} does not exist", repo_path.display()),
            });
        }
        let cfg: RepoConfig = read_json(&repo_path)?;
        cfg.validate()?;
        if let Some(id) = goal_id {
            validate_safe_id("goal_id", id)?;
        }
        let mut attempts: Vec<CloseAttemptRecord> = read_json_dir(&ro_dir.join("close-attempts"))?;
        for rec in &attempts {
            rec.validate()?;
        }
        if let Some(id) = goal_id {
            attempts.retain(|r| r.goal_id == id);
        }
        attempts.sort_by(|a, b| {
            a.attempted_at
                .cmp(&b.attempted_at)
                .then_with(|| a.sequence.cmp(&b.sequence))
                .then_with(|| a.attempt_id.cmp(&b.attempt_id))
        });
        Ok(attempts)
    }

    /// Lists recorded close attempts for the open workspace chronologically.
    pub fn close_attempt_list(
        &self,
        goal_id: Option<&str>,
    ) -> Result<Vec<CloseAttemptRecord>, CoreError> {
        Self::close_attempt_list_readonly(&self.workspace_root, goal_id)
    }

    /// Runs all deterministic close-readiness checks (`audit`, test run, certification, surfaces,
    /// and git hygiene) for `goal_id` without mutating repository state.
    pub fn preflight(
        &self,
        goal_id: &str,
        git_dirty: bool,
        head_commit: Option<String>,
    ) -> Result<PreflightReport, CoreError> {
        let goal = self.store.read_goal(goal_id)?;
        let detail = self.read_goal_detail(goal_id)?;
        let events = self.store.read_events(goal_id)?;
        let audit = self.audit(goal_id)?;
        let test_issues =
            latest_test_run_issues(&self.workspace_root, &detail, &events, None);
        let cert_issues = certification_issues(&self.workspace_root, &detail, &events, None);
        let surfaces = self.surfaces_check()?;

        let mut issues = Vec::new();
        if goal.status != GoalStatus::Active {
            issues.push(format!(
                "goal {goal_id} status is {:?}; must be active for preflight close readiness",
                goal.status
            ));
        }
        issues.extend(audit.issues.iter().cloned());
        issues.extend(test_issues.iter().cloned());
        issues.extend(cert_issues.iter().cloned());

        let (surfaces_ok, surfaces_issues) = summarize_surface_issues(&surfaces);
        issues.extend(surfaces_issues.iter().cloned());

        if git_dirty {
            issues.push("working tree has uncommitted or untracked changes".to_string());
        }

        Ok(PreflightReport {
            goal_id: goal_id.to_string(),
            ok: issues.is_empty(),
            status: goal.status,
            audit,
            test_issues,
            certification_issues: cert_issues,
            surfaces_ok,
            surfaces_issues,
            git_dirty,
            head_commit,
            issues,
        })
    }

    /// Closes a goal (`Active -> Satisfied`) and writes an immutable `.ro/close-attempts/` receipt
    /// for every pass or refusal on an existing goal.
    pub fn goal_close(&self, goal_id: &str, actor: &str) -> Result<GoalView, CoreError> {
        let (view, _) = self.goal_close_with_attempt(goal_id, actor)?;
        Ok(view)
    }

    /// Closes a goal (`Active -> Satisfied`) and returns both the updated view and the immutable
    /// close-attempt receipt (or attaches `attempt_record` on refusal).
    pub fn goal_close_with_attempt(
        &self,
        goal_id: &str,
        actor: &str,
    ) -> Result<(GoalView, CloseAttemptRecord), CoreError> {
        if actor.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "goal close --actor must not be empty".to_string(),
            });
        }
        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let mut goal = read_goal_exact_in(self.store.ro_dir(), goal_id)?;
        let now = now_iso8601(self.clock);
        let head_commit = detect_git_head_sha(&self.workspace_root);

        if goal.status != GoalStatus::Active {
            let reason = format!(
                "goal {goal_id} cannot be closed from status {:?}",
                goal.status
            );
            let attempt = self.record_close_attempt(
                goal_id,
                actor,
                &now,
                CloseAttemptOutcome::Refused,
                Some("invalid_state_transition"),
                vec![reason.clone()],
                head_commit,
            )?;
            return Err(CoreError::InvalidStateTransition { detail: reason }
                .with_details(json!({ "attempt_record": attempt })));
        }

        let mut detail = self.read_goal_detail(goal_id)?;
        let audit = self.audit(goal_id)?;
        let mut reasons = audit.issues;

        let events = self.store.read_events(goal_id)?;
        reasons.extend(latest_test_run_issues(
            &self.workspace_root,
            &detail,
            &events,
            None,
        ));
        reasons.extend(certification_issues(
            &self.workspace_root,
            &detail,
            &events,
            None,
        ));

        if !reasons.is_empty() {
            let detail_msg = format!(
                "close gate refused for goal {goal_id}: {} issue(s)",
                reasons.len()
            );
            let attempt = self.record_close_attempt(
                goal_id,
                actor,
                &now,
                CloseAttemptOutcome::Refused,
                Some("close_gate_refused"),
                reasons.clone(),
                head_commit,
            )?;
            return Err(CoreError::CloseGateRefused {
                detail: detail_msg,
                reasons,
            }
            .with_details(json!({ "attempt_record": attempt })));
        }

        goal.status = GoalStatus::Satisfied;
        goal.updated_at = now.clone();
        self.store.write_goal(&goal)?;
        self.emit_event(&mut detail, "goal.closed", actor, json!({ "status": "satisfied" }))?;
        self.write_goal_detail(&detail)?;
        let attempt = self.record_close_attempt(
            goal_id,
            actor,
            &now,
            CloseAttemptOutcome::Passed,
            None,
            Vec::new(),
            head_commit,
        )?;
        Ok((GoalView { goal, detail }, attempt))
    }

    /// Accepts a satisfied goal (`Satisfied -> Accepted`) with mandatory `CON-01` proof
    /// bound to the current **Before you accept** report digest.
    pub fn goal_accept(
        &self,
        goal_id: &str,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(GoalView, ApprovalReceipt), CoreError> {
        self.goal_accept_with_reviewed(goal_id, None, actor, home_dir, approval)
    }

    /// Accepts a satisfied goal (`Satisfied -> Accepted`) after optionally verifying `--reviewed`
    /// matches `before_you_accept(goal_id).digest` and binding that digest into `action_digest`.
    pub fn goal_accept_with_reviewed(
        &self,
        goal_id: &str,
        reviewed_digest: Option<&str>,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(GoalView, ApprovalReceipt), CoreError> {
        let pre_goal = self.store.read_goal(goal_id)?;
        if pre_goal.status != GoalStatus::Satisfied {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "goal {goal_id} must be satisfied before acceptance (current: {:?})",
                    pre_goal.status
                ),
            });
        }

        let pre_report = self.before_you_accept(goal_id)?;
        if let Some(expected) = reviewed_digest {
            let trimmed = expected.trim();
            if trimmed != pre_report.digest {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "reviewed digest mismatch for goal {goal_id}: expected {trimmed:?}, current {:?}",
                        pre_report.digest
                    ),
                });
            }
        }

        let bound_payload = format!("{goal_id}:{}", pre_report.digest);
        let action_digest = compute_action_digest("goal.accept", goal_id, bound_payload.as_bytes());
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: format!("Accept satisfied goal {goal_id}"),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let mut goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        if goal.status != GoalStatus::Satisfied {
            let reason = format!(
                "goal {goal_id} is no longer satisfied before acceptance commit (current: {:?})",
                goal.status
            );
            self.record_stale_state_refusal(
                &mut detail,
                "goal.accept",
                goal_id,
                &receipt.receipt_id,
                &reason,
                actor,
            )?;
            return Err(CoreError::InvalidStateTransition { detail: reason });
        }

        let current_report = self.before_you_accept(goal_id)?;
        if current_report.digest != pre_report.digest {
            let reason = format!(
                "before_you_accept digest changed during approval for goal {goal_id}: approved {:?}, current {:?}",
                pre_report.digest, current_report.digest
            );
            self.record_stale_state_refusal(
                &mut detail,
                "goal.accept",
                goal_id,
                &receipt.receipt_id,
                &reason,
                actor,
            )?;
            return Err(CoreError::InvalidStateTransition { detail: reason });
        }

        let now = now_iso8601(self.clock);
        goal.status = GoalStatus::Accepted;
        goal.updated_at = now.clone();
        detail.acceptance_receipt_id = Some(receipt.receipt_id.clone());
        detail.accepted_by = Some(receipt.approver_id.clone());
        detail.accepted_at = Some(now);

        self.store.write_goal(&goal)?;
        self.emit_event(
            &mut detail,
            "goal.accepted",
            actor,
            json!({
                "approved_by": receipt.approver_id,
                "approval_receipt_id": receipt.receipt_id,
                "before_you_accept_digest": pre_report.digest,
            }),
        )?;
        self.write_goal_detail(&detail)?;

        Ok((GoalView { goal, detail }, receipt))
    }

    // -----------------------------------------------------------------------
    // CON-04 Config Pinning & CON-06 Surface Manager Integration
    // -----------------------------------------------------------------------

    pub fn config_pin(
        &self,
        kind: ConfigKind,
        config_rel_path: &str,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(ConfigPinRecord, ApprovalReceipt), CoreError> {
        let bytes = read_rel_path_within_workspace(&self.workspace_root, config_rel_path)?;
        let sha256 = compute_sha256_digest(&bytes);

        let action_digest = compute_action_digest("config.pin", kind.as_str(), sha256.as_bytes());
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest,
            summary: format!("Pin {} execution config at {config_rel_path}", kind.as_str()),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let pin_store_path = self.store.ro_dir().join("config-pins.json");
        let mut store = if pin_store_path.is_file() {
            ConfigPinStore::load_from_file(&pin_store_path)?
        } else {
            ConfigPinStore::new()
        };
        let record = ConfigPinRecord {
            kind,
            path: config_rel_path.to_string(),
            sha256,
            approval_receipt_id: receipt.receipt_id.clone(),
            approved_by: receipt.approver_id.clone(),
            pinned_at: now_iso8601(self.clock),
        };
        store.insert(record.clone())?;
        store.save_to_file(&pin_store_path)?;
        Ok((record, receipt))
    }

    pub fn config_verify(
        &self,
        kind: ConfigKind,
        config_rel_path: &str,
    ) -> Result<VerifiedConfig, CoreError> {
        ensure_rel_path_within_workspace(&self.workspace_root, config_rel_path)?;
        let pin_store_path = self.store.ro_dir().join("config-pins.json");
        let pins = ConfigPinStore::load_from_file(&pin_store_path)?;
        let bytes = read_rel_path_within_workspace(&self.workspace_root, config_rel_path)?;
        Ok(verify_config_bytes(kind, &bytes, &pins)?)
    }

    pub fn surfaces_check(&self) -> Result<CheckReport, CoreError> {
        let mgr = SurfaceManager::new(&self.workspace_root);
        Ok(mgr.check()?)
    }

    pub fn surfaces_sync(&self) -> Result<SyncReport, CoreError> {
        let mgr = SurfaceManager::new(&self.workspace_root);
        Ok(mgr.sync_all()?)
    }

    pub fn migrate_from_gdd(
        workspace_root: &Path,
        source_gdd_dir: Option<&Path>,
        clock: &dyn Clock,
    ) -> Result<MigrationReport, CoreError> {
        crate::migrate::migrate_from_gdd(workspace_root, source_gdd_dir, clock)
    }

    pub fn verify_human_action(
        &self,
        request: &ApprovalRequest,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<ApprovalReceipt, CoreError> {
        let repo = self.repo_config()?;
        let verifier = AuthorityVerifier::from_home_dir(
            &self.store,
            &repo.repo_id,
            home_dir,
            self.clock,
        )?;
        if let Some(reader) = self.tty_reader {
            return Ok(verifier.verify_and_record(request, approval, reader)?);
        }
        let reader = PlatformTtyReader;
        Ok(verifier.verify_and_record(request, approval, &reader)?)
    }

    // -----------------------------------------------------------------------
    // Internal helpers
    // -----------------------------------------------------------------------

    fn goal_json_path(&self, goal_id: &str) -> PathBuf {
        self.store
            .ro_dir()
            .join("goals")
            .join(goal_id)
            .join("goal.json")
    }

    fn goal_detail_path(&self, goal_id: &str) -> PathBuf {
        self.store
            .ro_dir()
            .join("goals")
            .join(goal_id)
            .join("detail.json")
    }

    fn goal_lock_path(&self, goal_id: &str) -> PathBuf {
        self.store
            .ro_dir()
            .join("goals")
            .join(goal_id)
            .join(".goal.lock")
    }

    fn acquire_goal_lock_existing(&self, goal_id: &str) -> Result<LockGuard, CoreError> {
        validate_safe_id("goal_id", goal_id)?;
        if !self.goal_json_path(goal_id).exists() {
            return Err(CoreError::NotFound {
                detail: format!("goal {goal_id:?} not found"),
            });
        }
        Ok(OsLockHandle::acquire_exclusive(
            self.goal_lock_path(goal_id),
            DEFAULT_LOCK_TIMEOUT,
        )?)
    }

    fn record_stale_state_refusal(
        &self,
        detail: &mut GoalDetail,
        action: &str,
        target_id: &str,
        receipt_id: &str,
        reason: &str,
        actor: &str,
    ) -> Result<(), CoreError> {
        self.emit_event(
            detail,
            "human_action.stale_state_refused",
            actor,
            json!({
                "action": action,
                "target_id": target_id,
                "approval_receipt_id": receipt_id,
                "reason": reason,
            }),
        )?;
        self.write_goal_detail(detail)?;
        Ok(())
    }

    fn read_goal_detail(&self, goal_id: &str) -> Result<GoalDetail, CoreError> {
        validate_safe_id("goal_id", goal_id)?;
        let path = self.goal_detail_path(goal_id);
        if !path.is_file() {
            return Ok(GoalDetail::new(goal_id));
        }
        Ok(read_json(&path)?)
    }

    fn write_goal_detail(&self, detail: &GoalDetail) -> Result<(), CoreError> {
        let path = self.goal_detail_path(&detail.goal_id);
        atomic_write_json(&path, detail)?;
        Ok(())
    }

    fn build_event_record(
        &self,
        detail: &mut GoalDetail,
        event_type: &str,
        actor: &str,
        payload: serde_json::Value,
    ) -> EventRecord {
        let raw_id = detail.next_id("EVT");
        let event_id = format!("{}-{raw_id}", detail.goal_id);
        EventRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            event_id,
            goal_id: detail.goal_id.clone(),
            event_type: event_type.to_string(),
            actor: actor.to_string(),
            timestamp: now_iso8601(self.clock),
            payload,
        }
    }

    fn emit_event(
        &self,
        detail: &mut GoalDetail,
        event_type: &str,
        actor: &str,
        payload: serde_json::Value,
    ) -> Result<EventRecord, CoreError> {
        let event = self.build_event_record(detail, event_type, actor, payload);
        self.store.append_event(&event)?;
        Ok(event)
    }

    fn emit_event_locked(
        &self,
        detail: &mut GoalDetail,
        event_type: &str,
        actor: &str,
        payload: serde_json::Value,
    ) -> Result<EventRecord, CoreError> {
        let event = self.build_event_record(detail, event_type, actor, payload);
        self.store.append_event_locked(&event)?;
        Ok(event)
    }

    fn behavior_json_path(&self, behavior_id: &str) -> PathBuf {
        self.store
            .ro_dir()
            .join("behaviors")
            .join(format!("{behavior_id}.json"))
    }

    fn behavior_defect_path(&self, behavior_id: &str) -> PathBuf {
        self.store
            .ro_dir()
            .join("behavior-defects")
            .join(format!("{behavior_id}.json"))
    }

    fn acquire_dual_goal_locks(
        &self,
        goal_a: &str,
        goal_b: &str,
    ) -> Result<(LockGuard, LockGuard), CoreError> {
        let (first, second) = if goal_a <= goal_b {
            (goal_a, goal_b)
        } else {
            (goal_b, goal_a)
        };
        let lock_first = self.acquire_goal_lock_existing(first)?;
        let lock_second = self.acquire_goal_lock_existing(second)?;
        Ok((lock_first, lock_second))
    }

    fn behavior_conflict_dir(&self) -> PathBuf {
        self.store.ro_dir().join("behavior-conflicts")
    }

    fn behavior_conflict_path(&self, conflict_id: &str) -> PathBuf {
        self.behavior_conflict_dir()
            .join(format!("{conflict_id}.json"))
    }

    fn read_behavior_exact(&self, behavior_id: &str) -> Result<BehaviorRecord, CoreError> {
        validate_safe_id("behavior_id", behavior_id)?;
        let path = self.behavior_json_path(behavior_id);
        let rec: BehaviorRecord =
            read_json_record_exact(&path, "behavior", behavior_id, |b: &BehaviorRecord| {
                b.behavior_id.as_str()
            })?;
        rec.validate()?;
        Ok(rec)
    }

    fn read_behavior_conflict_exact(
        &self,
        conflict_id: &str,
    ) -> Result<BehaviorConflictRecord, CoreError> {
        validate_safe_id("conflict_id", conflict_id)?;
        let path = self.behavior_conflict_path(conflict_id);
        let rec: BehaviorConflictRecord = read_json_record_exact(
            &path,
            "behavior conflict",
            conflict_id,
            |c: &BehaviorConflictRecord| c.id.as_str(),
        )?;
        rec.validate()?;
        Ok(rec)
    }

    fn next_conflict_id_locked(&self) -> Result<String, CoreError> {
        let dir = self.behavior_conflict_dir();
        if !dir.is_dir() {
            return Ok("CONF-0001".to_string());
        }
        let mut max_num = 0u64;
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if let Some(num) = stem
                    .strip_prefix("CONF-")
                    .and_then(|rest| rest.parse::<u64>().ok())
                {
                    max_num = max_num.max(num);
                }
            }
        }
        Ok(format!("CONF-{:04}", max_num + 1))
    }

    fn clear_conflicts_for_retired_behavior_locked(
        &self,
        behavior_id: &str,
        now: &str,
    ) -> Result<(), CoreError> {
        for mut conflict in self.behavior_conflict_list(Some(BehaviorConflictStatus::Active))? {
            if conflict.behavior_id == behavior_id || conflict.against_behavior_id == behavior_id {
                conflict.status = BehaviorConflictStatus::Resolved;
                conflict.resolved_at = Some(now.to_string());
                conflict.resolved_by_behavior_id = Some(behavior_id.to_string());
                conflict.resolution_reason =
                    Some(format!("cleared by retiring behavior {behavior_id}"));
                conflict.validate()?;
                atomic_write_json(&self.behavior_conflict_path(&conflict.id), &conflict)?;
            }
        }
        Ok(())
    }

    fn record_close_attempt(
        &self,
        goal_id: &str,
        actor: &str,
        attempted_at: &str,
        outcome: CloseAttemptOutcome,
        error_code: Option<&str>,
        reasons: Vec<String>,
        head_commit: Option<String>,
    ) -> Result<CloseAttemptRecord, CoreError> {
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let dir = self.store.ro_dir().join("close-attempts");
        let existing: Vec<CloseAttemptRecord> = read_json_dir(&dir)?;
        let mut seq = existing.iter().map(|r| r.sequence).max().unwrap_or(0) + 1;
        let (attempt_id, path) = loop {
            let id = format!("CA-{seq:06}");
            let candidate = dir.join(format!("{id}.json"));
            if !candidate.exists() {
                break (id, candidate);
            }
            seq += 1;
        };
        let record = CloseAttemptRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            attempt_id,
            sequence: seq,
            goal_id: goal_id.to_string(),
            actor: actor.to_string(),
            attempted_at: attempted_at.to_string(),
            outcome,
            error_code: error_code.map(str::to_string),
            reasons,
            head_commit,
        };
        record.validate()?;
        atomic_write_new_json(&path, &record)?;
        Ok(record)
    }

    fn goal_relevant_active_conflicts(
        &self,
        goal: &GoalRecord,
        detail: &GoalDetail,
        all_behaviors: &[BehaviorRecord],
        checked_paths: &BTreeSet<String>,
    ) -> Result<Vec<BehaviorConflictRecord>, CoreError> {
        goal_relevant_active_conflicts_in(
            self.store.ro_dir(),
            goal,
            detail,
            all_behaviors,
            checked_paths,
        )
    }
}

fn read_goal_exact_in(ro_dir: &Path, goal_id: &str) -> Result<GoalRecord, CoreError> {
    validate_safe_id("goal_id", goal_id)?;
    let path = ro_dir.join("goals").join(goal_id).join("goal.json");
    let goal: GoalRecord =
        read_json_record_exact(&path, "goal", goal_id, |g: &GoalRecord| g.goal_id.as_str())?;
    goal.validate()?;
    Ok(goal)
}

fn read_goal_detail_in(ro_dir: &Path, goal_id: &str) -> Result<GoalDetail, CoreError> {
    validate_safe_id("goal_id", goal_id)?;
    let path = ro_dir.join("goals").join(goal_id).join("detail.json");
    if !path.is_file() {
        return Ok(GoalDetail::new(goal_id));
    }
    Ok(read_json(&path)?)
}

fn read_events_in(ro_dir: &Path, goal_id: &str) -> Result<Vec<EventRecord>, CoreError> {
    validate_safe_id("goal_id", goal_id)?;
    let events_path = ro_dir.join("goals").join(goal_id).join("events.jsonl");
    let events: Vec<EventRecord> = read_jsonl_events(&events_path)?;
    for event in &events {
        event.validate()?;
        if event.goal_id != goal_id {
            return Err(CoreError::Store(
                ro_store::error::StoreError::SchemaViolation {
                    detail: format!(
                        "event goal_id mismatch: expected {goal_id:?}, found {:?}",
                        event.goal_id
                    ),
                },
            ));
        }
    }
    Ok(events)
}

fn goal_relevant_active_conflicts_in(
    ro_dir: &Path,
    goal: &GoalRecord,
    detail: &GoalDetail,
    all_behaviors: &[BehaviorRecord],
    checked_paths: &BTreeSet<String>,
) -> Result<Vec<BehaviorConflictRecord>, CoreError> {
    let mut conflicts: Vec<BehaviorConflictRecord> =
        read_json_dir(&ro_dir.join("behavior-conflicts"))?;
    for rec in &conflicts {
        rec.validate()?;
    }
    conflicts.retain(|c| c.status == BehaviorConflictStatus::Active);
    conflicts.sort_by(|a, b| a.id.cmp(&b.id));
    if conflicts.is_empty() {
        return Ok(Vec::new());
    }
    let behaviors_by_id: BTreeMap<&str, &BehaviorRecord> = all_behaviors
        .iter()
        .map(|b| (b.behavior_id.as_str(), b))
        .collect();
    let mut goal_outcomes: BTreeSet<&str> = BTreeSet::new();
    if !goal.outcome_id.trim().is_empty() {
        goal_outcomes.insert(goal.outcome_id.as_str());
    }
    for oid in &detail.secondary_outcomes {
        if !oid.trim().is_empty() {
            goal_outcomes.insert(oid.as_str());
        }
    }
    let touches_goal = |b: &BehaviorRecord| -> bool {
        let outcome_match = b
            .supported_outcome_ids()
            .into_iter()
            .any(|oid| goal_outcomes.contains(oid));
        let path_match = checked_paths
            .iter()
            .any(|rel| b.applies_to.iter().any(|p| path_matches_pattern(rel, p)));
        outcome_match || path_match
    };
    let mut matched = Vec::new();
    for conflict in conflicts {
        let Some(primary) = behaviors_by_id.get(conflict.behavior_id.as_str()) else {
            continue;
        };
        let Some(against) = behaviors_by_id.get(conflict.against_behavior_id.as_str()) else {
            continue;
        };
        if primary.status == BehaviorStatus::Retired
            || against.status == BehaviorStatus::Retired
        {
            continue;
        }
        if touches_goal(primary) || touches_goal(against) {
            matched.push(conflict);
        }
    }
    Ok(matched)
}

fn evaluate_audit_in(
    workspace_root: &Path,
    ro_dir: &Path,
    goal_id: &str,
) -> Result<AuditReport, CoreError> {
    let goal = read_goal_exact_in(ro_dir, goal_id)?;
    let detail = read_goal_detail_in(ro_dir, goal_id)?;
    let mut issues = Vec::new();

    // 1. Outcome link & confirmed-status check
    let outcome_list: Vec<OutcomeRecord> = read_json_dir(&ro_dir.join("outcomes"))?;
    let outcomes: BTreeMap<String, OutcomeRecord> =
        outcome_list.into_iter().map(|o| (o.id.clone(), o)).collect();
    if goal.outcome_id.trim().is_empty() || !outcomes.contains_key(&goal.outcome_id) {
        issues.push(format!(
            "goal {goal_id} outcome_id {:?} does not link to a recorded outcome in .ro/outcomes/",
            goal.outcome_id
        ));
    } else if outcomes[&goal.outcome_id].status != LifecycleStatus::Confirmed {
        issues.push(format!(
            "goal {goal_id} outcome {} has status {:?}; must be confirmed before close",
            goal.outcome_id, outcomes[&goal.outcome_id].status
        ));
    }

    // 1b. Evidence subject validation and latest verdict check per (subject_id, kind)
    let mut all_behaviors: Vec<BehaviorRecord> = read_json_dir(&ro_dir.join("behaviors"))?;
    for b in &all_behaviors {
        b.validate()?;
    }
    all_behaviors.sort_by(|a, b| a.behavior_id.cmp(&b.behavior_id));

    let mut known_subjects = BTreeSet::new();
    known_subjects.insert(goal.goal_id.clone());
    if !goal.outcome_id.trim().is_empty() {
        known_subjects.insert(goal.outcome_id.clone());
    }
    for w in &detail.work_items {
        known_subjects.insert(w.id.clone());
    }
    for c in &detail.criteria {
        known_subjects.insert(c.id.clone());
    }
    for (cid, _) in required_constraint_check_ids(&detail.constraints) {
        known_subjects.insert(cid);
    }
    for f in &detail.findings {
        known_subjects.insert(f.id.clone());
    }
    for d in &detail.decisions {
        known_subjects.insert(d.id.clone());
    }
    for b in &all_behaviors {
        known_subjects.insert(b.behavior_id.clone());
    }
    #[derive(Clone, Copy)]
    struct SubjectEvidenceState<'a> {
        latest: &'a EvidenceRecord,
        unresolved_inadmissible: Option<&'a EvidenceRecord>,
    }

    let mut evidence_states: BTreeMap<(&str, EvidenceKind), SubjectEvidenceState<'_>> =
        BTreeMap::new();
    for ev in &detail.evidence {
        if ev.subject_id.trim().is_empty() || !known_subjects.contains(ev.subject_id.as_str()) {
            issues.push(format!(
                "evidence {} references unknown subject {:?}",
                ev.id, ev.subject_id
            ));
        }
        evidence_states
            .entry((ev.subject_id.as_str(), ev.kind))
            .and_modify(|st| {
                st.latest = ev;
                if !ev.admissible {
                    st.unresolved_inadmissible = Some(ev);
                } else if ev.verdict == EvidenceVerdict::Pass {
                    st.unresolved_inadmissible = None;
                }
            })
            .or_insert(SubjectEvidenceState {
                latest: ev,
                unresolved_inadmissible: if ev.admissible { None } else { Some(ev) },
            });
    }
    for ((subject_id, kind), st) in evidence_states {
        if let Some(inadm) = st.unresolved_inadmissible {
            issues.push(format!(
                "{:?} evidence {} for subject {} was marked inadmissible without a newer admissible pass: {}",
                kind,
                inadm.id,
                subject_id,
                inadm.inadmissible_reason.as_deref().unwrap_or("-")
            ));
        } else if st.latest.verdict == EvidenceVerdict::Fail {
            issues.push(format!(
                "latest {:?} evidence {} for subject {} failed: {}",
                kind, st.latest.id, subject_id, st.latest.summary
            ));
        }
    }

    // 2. Unfinished work items
    for w in &detail.work_items {
        if !matches!(
            w.status,
            WorkItemStatus::Done | WorkItemStatus::Waived | WorkItemStatus::Superseded
        ) {
            issues.push(format!("work item {} is still {:?}", w.id, w.status));
        }
    }

    // 3. Open blocking findings
    for f in &detail.findings {
        if f.severity == FindingSeverity::Blocking && f.status == FindingStatus::Open {
            issues.push(format!("open blocking finding {}: {}", f.id, f.title));
        }
    }

    // 4. Pending decisions
    for d in &detail.decisions {
        if d.status == DecisionStatus::Pending {
            issues.push(format!("pending decision {}: {}", d.id, d.question));
        }
    }

    // 5. code -> behavior -> outcome, defect behavior & source anchor checks
    let active_behaviors: Vec<&BehaviorRecord> = all_behaviors
        .iter()
        .filter(|b| b.status == BehaviorStatus::Active)
        .collect();
    let mut checked_paths = BTreeSet::new();
    for w in &detail.work_items {
        for rel_path in &w.changed_paths {
            checked_paths.insert(rel_path.clone());
        }
    }

    // Fail close gate if any relevant behavior is marked Defect.
    for b in all_behaviors
        .iter()
        .filter(|b| b.status == BehaviorStatus::Defect)
    {
        let linked_outcome =
            !goal.outcome_id.trim().is_empty() && b.supports_outcome(&goal.outcome_id);
        let matches_changed = checked_paths
            .iter()
            .any(|rel| b.applies_to.iter().any(|p| path_matches_pattern(rel, p)));
        if linked_outcome || matches_changed {
            issues.push(format!(
                "behavior {} is marked defect: {}",
                b.behavior_id, b.statement
            ));
        }
    }

    // Fail close gate if any live active behavior conflict touches this goal's outcomes or changed paths.
    for conflict in
        goal_relevant_active_conflicts_in(ro_dir, &goal, &detail, &all_behaviors, &checked_paths)?
    {
        issues.push(format!(
            "active behavior conflict {} ({}) between {} and {}: {}",
            conflict.id,
            conflict.kind.as_str(),
            conflict.behavior_id,
            conflict.against_behavior_id,
            conflict.why
        ));
    }

    let mut all_governs = BTreeSet::new();
    let mut all_verifies =
        collect_workspace_test_verifies_anchors(workspace_root, &detail.test_registry)?;
    let mut governed_behaviors_required = BTreeSet::new();

    for rel_path in &checked_paths {
        let full_path = resolve_rel_path_within_workspace(workspace_root, rel_path)?;
        let anchors = match fs::symlink_metadata(&full_path) {
            Ok(meta) if meta.is_file() => scan_anchors_in_file(workspace_root, rel_path)?,
            _ => Default::default(),
        };
        all_governs.extend(anchors.governs.iter().cloned());
        all_verifies.extend(anchors.verifies.iter().cloned());

        let matching: Vec<&BehaviorRecord> = active_behaviors
            .iter()
            .copied()
            .filter(|b| b.applies_to.iter().any(|p| path_matches_pattern(rel_path, p)))
            .collect();

        for b in matching {
            if governed_behaviors_required.insert(b.behavior_id.clone()) {
                let supported = b.supported_outcome_ids();
                if supported.is_empty() {
                    issues.push(format!(
                        "behavior {} lacks valid outcome link (outcome_id={:?})",
                        b.behavior_id, b.outcome_id
                    ));
                } else {
                    for oid in supported {
                        if oid.trim().is_empty() || !outcomes.contains_key(oid) {
                            issues.push(format!(
                                "behavior {} lacks valid outcome link (outcome_id={:?})",
                                b.behavior_id, oid
                            ));
                        } else if outcomes[oid].status != LifecycleStatus::Confirmed {
                            issues.push(format!(
                                "behavior {} links to unconfirmed outcome {} (status {:?})",
                                b.behavior_id, oid, outcomes[oid].status
                            ));
                        }
                    }
                }
            }
            if !anchors.governs.contains(&b.behavior_id) {
                issues.push(format!(
                    "changed file {rel_path} is missing `governs: {}` source anchor",
                    b.behavior_id
                ));
            }
        }
    }

    // Every required governed behavior must be backed by a real `verifies: <B-id>` anchor on disk.
    for b_id in &governed_behaviors_required {
        if !all_verifies.contains(b_id) {
            issues.push(format!(
                "governed behavior {b_id} is missing a `verifies: {b_id}` test anchor on disk"
            ));
        }
    }

    Ok(AuditReport {
        goal_id: goal_id.to_string(),
        ok: issues.is_empty(),
        issues,
        checked_paths: checked_paths.into_iter().collect(),
        governed_behaviors: all_governs.into_iter().collect(),
        verified_behaviors: all_verifies.into_iter().collect(),
    })
}

fn summarize_surface_issues(surfaces: &CheckReport) -> (bool, Vec<String>) {
    let mut surfaces_issues = Vec::new();
    let surfaces_ok = if surfaces.manifest_present {
        for rel in &surfaces.drift {
            surfaces_issues.push(format!("client surface drifted: {}", rel.path));
        }
        for rel in &surfaces.missing {
            surfaces_issues.push(format!("client surface missing: {rel}"));
        }
        for rel in &surfaces.unowned {
            surfaces_issues.push(format!("client surface unowned: {rel}"));
        }
        surfaces.ok
    } else {
        true
    };
    (surfaces_ok, surfaces_issues)
}

fn audit_issue_category(msg: &str) -> &'static str {
    if msg.starts_with("goal ") {
        "outcome"
    } else if msg.starts_with("evidence ")
        || msg.starts_with("latest ")
        || matches!(
            msg.split_once(' '),
            Some(("Test" | "Review" | "Certify" | "Manual" | "Probe", rest))
                if rest.starts_with("evidence ")
        )
    {
        "evidence"
    } else if msg.starts_with("work item ") {
        "work"
    } else if msg.starts_with("open blocking finding ") {
        "finding"
    } else if msg.starts_with("pending decision ") {
        "decision"
    } else if msg.starts_with("behavior ") {
        "behavior"
    } else if msg.starts_with("active behavior conflict ") {
        "conflict"
    } else if msg.starts_with("changed file ") || msg.starts_with("governed behavior ") {
        "anchor"
    } else {
        "audit"
    }
}

fn latest_work_event_index(events: &[EventRecord]) -> Option<usize> {
    events.iter().rposition(|e| {
        matches!(
            e.event_type.as_str(),
            "work.added"
                | "work.started"
                | "work.done"
                | "work.blocked"
                | "work.unblocked"
                | "work.failed"
                | "work.retried"
                | "work.superseded"
        )
    })
}

fn head_attestation_matches(
    workspace_root: &Path,
    recorded_sha: Option<&str>,
    expected_sha: &str,
) -> bool {
    let Some(recorded) = recorded_sha.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    if recorded.starts_with('-') || recorded.contains('\0') {
        return false;
    }
    if recorded == expected_sha {
        return true;
    }
    let Ok(scratch) = ScratchDir::new("ro-core-head-standing") else {
        return false;
    };
    let env = EnvAllowlist::new(scratch.path());

    // Resolve abbreviated commit SHAs cleanly inside real git repositories before diffing.
    let resolve_recorded = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--verify".to_string(),
            format!("{recorded}^{{commit}}"),
        ],
    )
    .with_cwd(workspace_root);
    let Ok(rec_out) = ZeroShellRunner::run(&resolve_recorded, &env) else {
        return false;
    };
    let resolved_recorded = rec_out.stdout.trim();
    if !rec_out.success || resolved_recorded.is_empty() {
        return false;
    }
    if resolved_recorded == expected_sha {
        return true;
    }

    let ancestor = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "merge-base".to_string(),
            "--is-ancestor".to_string(),
            resolved_recorded.to_string(),
            expected_sha.to_string(),
        ],
    )
    .with_cwd(workspace_root);
    let Ok(anc_out) = ZeroShellRunner::run(&ancestor, &env) else {
        return false;
    };
    if !anc_out.success {
        return false;
    }

    let prefix_spec = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--show-prefix".to_string(),
        ],
    )
    .with_cwd(workspace_root);
    let Ok(prefix_out) = ZeroShellRunner::run(&prefix_spec, &env) else {
        return false;
    };
    if !prefix_out.success {
        return false;
    }
    let rel_prefix = prefix_out
        .stdout
        .trim_end_matches(['\r', '\n'])
        .replace('\\', "/");
    let ro_exact = format!("{rel_prefix}.ro");
    let ro_prefix = format!("{rel_prefix}.ro/");

    let diff = CommandSpec::new(
        "git",
        vec![
            "-c".to_string(),
            "core.quotePath=false".to_string(),
            "-c".to_string(),
            "diff.relative=false".to_string(),
            "--no-optional-locks".to_string(),
            "diff".to_string(),
            "--name-only".to_string(),
            "--no-renames".to_string(),
            "-z".to_string(),
            resolved_recorded.to_string(),
            expected_sha.to_string(),
        ],
    )
    .with_cwd(workspace_root);
    let Ok(diff_out) = ZeroShellRunner::run(&diff, &env) else {
        return false;
    };
    if !diff_out.success {
        return false;
    }
    // Zero non-.ro/ changes (including empty commits) preserve workspace standing.
    for raw in diff_out.stdout.split('\0') {
        if raw.is_empty() {
            continue;
        }
        let p = raw.replace('\\', "/");
        if !(p == ro_exact || p.starts_with(&ro_prefix)) {
            return false;
        }
    }
    true
}

fn latest_test_run_issues(
    workspace_root: &Path,
    detail: &GoalDetail,
    events: &[EventRecord],
    expected_head_sha: Option<&str>,
) -> Vec<String> {
    let mut issues = Vec::new();
    let Some(latest) = detail.test_runs.last() else {
        issues.push(
            "no clean passing targeted test run recorded (dirty=false required)".to_string(),
        );
        return issues;
    };
    if !latest.passed {
        issues.push(format!("latest test run {} failed", latest.run_id));
    }
    if latest.dirty {
        issues.push(format!(
            "latest test run {} was recorded on a dirty working tree (dirty=false required)",
            latest.run_id
        ));
    }
    if let Some(expected_sha) = expected_head_sha {
        if !head_attestation_matches(workspace_root, latest.commit_sha.as_deref(), expected_sha) {
            issues.push(format!(
                "latest test run {} commit_sha ({:?}) does not match target head {expected_sha}",
                latest.run_id, latest.commit_sha
            ));
        }
    }
    let stale_by_timestamp = detail
        .work_items
        .iter()
        .map(|w| w.updated_at.as_str())
        .max()
        .is_some_and(|latest_work_ts| latest.executed_at.as_str() < latest_work_ts);
    let latest_test_event_idx = events
        .iter()
        .rposition(|e| e.event_type == "test.run_recorded");
    let stale_by_event_order = matches!(
        (latest_work_event_index(events), latest_test_event_idx),
        (Some(work_idx), Some(test_idx)) if work_idx > test_idx
    );
    if stale_by_timestamp || stale_by_event_order {
        issues.push(format!(
            "latest test run {} is stale relative to latest work item update",
            latest.run_id
        ));
    }
    issues
}

fn certification_issues(
    workspace_root: &Path,
    detail: &GoalDetail,
    events: &[EventRecord],
    expected_head_sha: Option<&str>,
) -> Vec<String> {
    let mut issues = Vec::new();
    let Some(cert) = &detail.certification else {
        issues.push("no certification recorded".to_string());
        return issues;
    };
    if cert.verdict != EvidenceVerdict::Pass {
        issues.push(format!(
            "certification verdict is {:?}, expected pass",
            cert.verdict
        ));
    }
    if cert.dirty {
        issues.push("certification was recorded on a dirty working tree".to_string());
    }
    if let Some(expected_sha) = expected_head_sha {
        if !head_attestation_matches(workspace_root, cert.commit_sha.as_deref(), expected_sha) {
            issues.push(format!(
                "certification {} commit_sha ({:?}) does not match target head {expected_sha}",
                cert.cert_id, cert.commit_sha
            ));
        }
    }
    let stale_by_timestamp = detail
        .work_items
        .iter()
        .map(|w| w.updated_at.as_str())
        .max()
        .is_some_and(|latest_work_ts| cert.certified_at.as_str() < latest_work_ts);
    let latest_cert_event_idx = events
        .iter()
        .rposition(|e| e.event_type == "certification.recorded");
    let stale_by_event_order = matches!(
        (latest_work_event_index(events), latest_cert_event_idx),
        (Some(work_idx), Some(cert_idx)) if work_idx > cert_idx
    );
    if stale_by_timestamp || stale_by_event_order {
        issues.push("certification is stale relative to latest work item update".to_string());
    }
    issues
}

fn validate_and_trim_applies_to(patterns: Vec<String>) -> Result<Vec<String>, CoreError> {
    patterns
        .into_iter()
        .map(|pat| {
            validate_applies_to_pattern(&pat)?;
            Ok(pat.trim().to_string())
        })
        .collect()
}

/// Returns `true` when `workspace_root` resides inside a live git work tree.
pub fn is_inside_git_work_tree(workspace_root: &Path) -> bool {
    if !workspace_root.exists() {
        return false;
    }
    let Ok(scratch) = ScratchDir::new("ro-core-git-worktree") else {
        return false;
    };
    let env = EnvAllowlist::new(scratch.path());
    let inside = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--is-inside-work-tree".to_string(),
        ],
    )
    .with_cwd(workspace_root);
    match ZeroShellRunner::run(&inside, &env) {
        Ok(out) if out.success => out.stdout.trim() == "true",
        _ => false,
    }
}

/// Resolves current `HEAD` commit via zero-shell git when inside a repository, or `None`.
pub fn detect_git_head_sha(workspace_root: &Path) -> Option<String> {
    if !is_inside_git_work_tree(workspace_root) {
        return None;
    }
    let scratch = ScratchDir::new("ro-core-git-head").ok()?;
    let env = EnvAllowlist::new(scratch.path());
    let head = CommandSpec::new(
        "git",
        vec![
            "--no-optional-locks".to_string(),
            "rev-parse".to_string(),
            "--verify".to_string(),
            "HEAD".to_string(),
        ],
    )
    .with_cwd(workspace_root);
    let head_out = ZeroShellRunner::run(&head, &env).ok()?;
    if !head_out.success {
        return None;
    }
    let sha = head_out.stdout.trim();
    if sha.is_empty() {
        None
    } else {
        Some(sha.to_string())
    }
}

fn sanitize_repo_id(repo_name: &str) -> String {
    let slug: String = repo_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    format!("repo-{}", slug.trim_matches('-'))
}

fn ensure_json_record_absent(path: &Path, kind: &str, id: &str) -> Result<(), CoreError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(CoreError::PathOutsideWorkspace {
            detail: format!("{kind} path for {id:?} is a symlink"),
        }),
        Ok(_) => Err(CoreError::InvalidStateTransition {
            detail: format!("{kind} {id:?} already exists"),
        }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(CoreError::Io(err)),
    }
}

fn read_json_record_exact<T: serde::de::DeserializeOwned>(
    path: &Path,
    kind: &str,
    expected_id: &str,
    extract_id: impl FnOnce(&T) -> &str,
) -> Result<T, CoreError> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(CoreError::PathOutsideWorkspace {
                detail: format!("{kind} path for {expected_id:?} is a symlink"),
            });
        }
        Ok(meta) if !meta.is_file() => {
            return Err(CoreError::NotFound {
                detail: format!("{kind} {expected_id:?} not found"),
            });
        }
        Ok(_) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(CoreError::NotFound {
                detail: format!("{kind} {expected_id:?} not found"),
            });
        }
        Err(err) => return Err(CoreError::Io(err)),
    }
    let rec: T = read_json(path)?;
    if extract_id(&rec) != expected_id {
        return Err(CoreError::NotFound {
            detail: format!("{kind} {expected_id:?} not found"),
        });
    }
    Ok(rec)
}

fn read_json_dir<T: serde::de::DeserializeOwned>(dir: &Path) -> Result<Vec<T>, CoreError> {
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut paths: Vec<PathBuf> = fs::read_dir(dir)?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
        .collect();
    paths.sort();
    let mut items = Vec::with_capacity(paths.len());
    for path in paths {
        items.push(read_json(&path)?);
    }
    Ok(items)
}

/// Platform-native interactive TTY confirmation reader used by `RoEngine` when no
/// custom `InteractiveConfirmationReader` is injected.
///
/// Fails closed with `approval_out_of_band_required` when stdin is not attached to
/// an interactive terminal (piped/non-interactive/agent shells) so non-interactive
/// callers never hang on an inherited controlling TTY. On an interactive terminal,
/// delegates to `PosixTtyReader::dev_tty()` (`/dev/tty`) on Unix and
/// `ConinConfirmationReader::new(Win32ConinBackend)` (`CONIN$`/`CONOUT$`) on Windows.
struct PlatformTtyReader;

impl InteractiveConfirmationReader for PlatformTtyReader {
    fn confirm(
        &self,
        req: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, AuthorityError> {
        use std::io::IsTerminal;
        if !std::io::stdin().is_terminal() {
            return NonInteractiveReader.confirm(req, now_unix_secs);
        }
        #[cfg(unix)]
        {
            ro_authority::tty::PosixTtyReader::dev_tty().confirm(req, now_unix_secs)
        }
        #[cfg(windows)]
        {
            ro_authority::tty::ConinConfirmationReader::new(ro_authority::tty::Win32ConinBackend)
                .confirm(req, now_unix_secs)
        }
        #[cfg(not(any(unix, windows)))]
        {
            NonInteractiveReader.confirm(req, now_unix_secs)
        }
    }
}

fn is_ignored_scan_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | ".ro" | ".gdd" | ".gdd-controller" | "target" | "node_modules" | ".worktrees"
    )
}

fn is_candidate_test_file(rel: &str, test_registry: &[TestRegistryEntry]) -> bool {
    if test_registry
        .iter()
        .any(|entry| !entry.pattern.trim().is_empty() && path_matches_pattern(rel, &entry.pattern))
    {
        return true;
    }
    let lower = rel.to_ascii_lowercase();
    let in_test_dir = lower.starts_with("tests/")
        || lower.starts_with("test/")
        || lower.starts_with("spec/")
        || lower.contains("/tests/")
        || lower.contains("/test/")
        || lower.contains("/spec/");
    let file_name = lower.rsplit('/').next().unwrap_or("");
    let is_test_name = file_name.ends_with(".test.rs")
        || file_name.ends_with("_test.rs")
        || file_name.ends_with(".test.ts")
        || file_name.ends_with(".test.tsx")
        || file_name.ends_with(".test.js")
        || file_name.ends_with(".test.mjs")
        || file_name.ends_with(".spec.ts")
        || file_name.ends_with(".spec.js")
        || file_name.starts_with("test_")
        || file_name.ends_with("_test.py");
    in_test_dir || is_test_name
}

fn collect_workspace_test_verifies_anchors(
    workspace_root: &Path,
    test_registry: &[TestRegistryEntry],
) -> Result<BTreeSet<String>, CoreError> {
    let mut out = BTreeSet::new();
    let mut stack = vec![String::new()];
    while let Some(rel_dir) = stack.pop() {
        let abs_dir = if rel_dir.is_empty() {
            workspace_root.to_path_buf()
        } else {
            workspace_root.join(&rel_dir)
        };
        let Ok(entries) = fs::read_dir(&abs_dir) else {
            continue;
        };
        let mut names = Vec::new();
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            if is_ignored_scan_dir(&name) {
                continue;
            }
            names.push(name);
        }
        names.sort();
        for name in names {
            let rel_path = if rel_dir.is_empty() {
                name
            } else {
                format!("{rel_dir}/{name}")
            };
            let abs_path = workspace_root.join(&rel_path);
            let Ok(meta) = fs::symlink_metadata(&abs_path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(rel_path);
            } else if meta.is_file() && is_candidate_test_file(&rel_path, test_registry) {
                if let Ok(anchors) = scan_anchors_in_file(workspace_root, &rel_path) {
                    out.extend(anchors.verifies);
                }
            }
        }
    }
    Ok(out)
}

fn require_non_empty_reason(field: &str, raw: &str) -> Result<String, CoreError> {
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidArgument {
            detail: format!("{field} must not be empty"),
        });
    }
    Ok(trimmed)
}

fn contains_identifier_token(haystack: &str, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let is_ident_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
    let bytes = haystack.as_bytes();
    let mut offset = 0usize;
    while let Some(rel_pos) = haystack[offset..].find(token) {
        let start = offset + rel_pos;
        let end = start + token.len();
        let left_ok = start == 0 || !is_ident_byte(bytes[start - 1]);
        let right_ok = end == bytes.len() || !is_ident_byte(bytes[end]);
        if left_ok && right_ok {
            return true;
        }
        let step = haystack[start..].chars().next().map_or(1, char::len_utf8);
        offset = start + step;
    }
    false
}

fn validate_waive_preconditions(
    goal_id: &str,
    finding: &FindingRecord,
    detail: &GoalDetail,
    decision_id: &str,
) -> Result<(), CoreError> {
    if finding.status != FindingStatus::Open {
        return Err(CoreError::InvalidStateTransition {
            detail: format!(
                "finding {} cannot be waived from status {:?}",
                finding.id, finding.status
            ),
        });
    }
    let decision = detail
        .decisions
        .iter()
        .find(|d| d.id == decision_id)
        .ok_or_else(|| CoreError::NotFound {
            detail: format!("decision {decision_id:?} not found in goal {goal_id:?}"),
        })?;
    if decision.status != DecisionStatus::Resolved {
        return Err(CoreError::InvalidStateTransition {
            detail: format!(
                "decision {decision_id:?} must be Resolved before waiving {} (status={:?})",
                finding.id, decision.status
            ),
        });
    }
    let has_human_approval = decision
        .approved_by
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || decision
            .approval_receipt_id
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());
    if !has_human_approval {
        return Err(CoreError::InvalidStateTransition {
            detail: format!(
                "decision {decision_id:?} must carry recorded human approval (approved_by or approval_receipt_id) before waiving {}",
                finding.id
            ),
        });
    }
    let mentions_finding = contains_identifier_token(&decision.question, &finding.id)
        || decision
            .rationale
            .as_deref()
            .is_some_and(|r| contains_identifier_token(r, &finding.id));
    if !mentions_finding {
        return Err(CoreError::InvalidArgument {
            detail: format!(
                "decision {decision_id:?} question or rationale must explicitly reference finding {}",
                finding.id
            ),
        });
    }
    Ok(())
}

fn clear_carry_fields(f: &mut FindingRecord, now: &str) {
    f.status = FindingStatus::Open;
    f.resolution = None;
    f.carried_to_goal_id = None;
    f.carried_target_finding_id = None;
    f.carried_to_behavior_id = None;
    f.carried_prior_behavior_status = None;
    f.carried_report = None;
    f.updated_at = now.to_string();
}

#[cfg(test)]
mod minor_finding_unit_tests {
    use super::audit_issue_category;

    #[test]
    fn audit_issue_category_recognizes_closed_set_and_falls_back_safely() {
        for kind in ["Test", "Review", "Certify", "Manual", "Probe"] {
            let msg = format!(
                "{kind} evidence EVD-0001 for subject SC-0001 was marked inadmissible without a newer admissible pass: stale"
            );
            assert_eq!(audit_issue_category(&msg), "evidence", "{msg}");
        }
        assert_eq!(
            audit_issue_category("evidence EVD-1 references unknown subject"),
            "evidence"
        );
        assert_eq!(
            audit_issue_category("latest Test evidence EVD-1 failed"),
            "evidence"
        );
        // Rule 17: unrecognized inputs fall back deterministically to "audit".
        for unknown in [
            "",
            "Unknown evidence EVD-1 was marked inadmissible",
            "Test bogus prefix",
            "arbitrary custom failure string",
        ] {
            assert_eq!(audit_issue_category(unknown), "audit", "{unknown}");
        }
    }
}
