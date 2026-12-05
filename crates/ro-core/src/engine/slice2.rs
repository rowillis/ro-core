//! Batch 2B Slice 2: referential write guards, dual-route single-use retirement and waivers,
//! standalone defect reports, area/outcome maintenance, and read views.
// governs: B-01c55bde, B-357ca283, B-29645faa, B-7e012129, B-74ab0d91, B-945b55cd, B-65bcbba4, B-f8c74d39

use super::*;

/// Authorization route for single-use retirement and waiver actions: live `CON-01` human proof,
/// or a resolved, consumed, bound, single-use outcome-preserving `--decision --proposal`.
pub enum WaiverRoute<'a> {
    Human {
        home_dir: &'a Path,
        approval: ApprovalSubmission,
    },
    Bound {
        decision_id: &'a str,
        proposal_id: &'a str,
    },
}

/// Input for [`RoEngine::behavior_retire_authorized`].
pub struct BehaviorRetireInput<'a> {
    pub behavior_id: &'a str,
    /// Required with [`WaiverRoute::Bound`]: the goal owning the decision and proposal.
    pub goal_id: Option<&'a str>,
    pub why: Option<&'a str>,
    pub actor: &'a str,
    pub route: WaiverRoute<'a>,
}

/// Input for [`RoEngine::work_waive`].
pub struct WorkWaiveInput<'a> {
    pub goal_id: &'a str,
    pub work_id: &'a str,
    pub why: Option<&'a str>,
    pub actor: &'a str,
    pub route: WaiverRoute<'a>,
}

/// Input for [`RoEngine::finding_waive_authorized`].
pub struct FindingWaiveInput<'a> {
    pub goal_id: &'a str,
    pub finding_id: &'a str,
    pub why: Option<&'a str>,
    pub actor: &'a str,
    pub route: WaiverRoute<'a>,
}

fn is_terminal_goal(status: GoalStatus) -> bool {
    matches!(status, GoalStatus::Accepted | GoalStatus::Cancelled)
}

/// Resolved `(decision, proposal)` pair when the bound route is selected.
type BoundIds<'x> = Option<(&'x str, &'x str)>;

impl<'a> RoEngine<'a> {
    // -----------------------------------------------------------------------
    // Referential guards
    // -----------------------------------------------------------------------

    /// Requires `area_id` to name a recorded, non-retired area (`not_found` otherwise).
    pub(super) fn require_live_area(&self, area_id: &str) -> Result<AreaRecord, CoreError> {
        validate_safe_id("area_id", area_id)?;
        let path = self.store.ro_dir().join("areas").join(format!("{area_id}.json"));
        let rec: AreaRecord =
            read_json_record_exact(&path, "area", area_id, |r: &AreaRecord| r.id.as_str())?;
        if matches!(rec.status, LifecycleStatus::Retired | LifecycleStatus::Rejected) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("area {area_id:?} is {:?} and cannot be referenced", rec.status),
            });
        }
        Ok(rec)
    }

    /// Requires `outcome_id` to name a recorded, confirmed outcome: `not_found` when absent and
    /// `invalid_state_transition` when recorded but not confirmed.
    pub(super) fn require_recorded_confirmed_outcome(
        &self,
        outcome_id: &str,
    ) -> Result<OutcomeRecord, CoreError> {
        validate_safe_id("outcome_id", outcome_id)?;
        let path = self.store.ro_dir().join("outcomes").join(format!("{outcome_id}.json"));
        let rec: OutcomeRecord =
            read_json_record_exact(&path, "outcome", outcome_id, |r: &OutcomeRecord| {
                r.id.as_str()
            })?;
        if rec.status != LifecycleStatus::Confirmed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "outcome {outcome_id:?} is {:?}; it must be confirmed before it is referenced",
                    rec.status
                ),
            });
        }
        Ok(rec)
    }

    /// Validates `--preserves` behavior IDs against recorded, non-retired behaviors.
    pub(super) fn validate_preserved_behaviors(
        &self,
        raw: Vec<String>,
    ) -> Result<Vec<String>, CoreError> {
        let mut out: Vec<String> = Vec::new();
        for id in raw {
            let id = id.trim().to_string();
            if id.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--preserves behavior id must not be empty".to_string(),
                });
            }
            let rec = self.read_behavior_exact(&id)?;
            if rec.status == BehaviorStatus::Retired {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!("cannot preserve retired behavior {id:?}"),
                });
            }
            if !out.contains(&id) {
                out.push(id);
            }
        }
        Ok(out)
    }

    /// Refuses retirement while any in-flight goal lists `behavior_id` in `preserved_behaviors`.
    pub(super) fn refuse_retire_while_preserved(&self, behavior_id: &str) -> Result<(), CoreError> {
        let mut holders = Vec::new();
        for g in self.goal_list()? {
            if !is_in_flight(g.status) {
                continue;
            }
            let detail = read_goal_detail_strict_in(self.store.ro_dir(), &g.goal_id)?;
            if detail.preserved_behaviors.iter().any(|b| b == behavior_id) {
                holders.push(g.goal_id.clone());
            }
        }
        if holders.is_empty() {
            return Ok(());
        }
        holders.sort();
        Err(CoreError::InvalidStateTransition {
            detail: format!(
                "behavior {behavior_id:?} is preserved by in-flight goal(s): {}",
                holders.join(", ")
            ),
        })
    }

    /// Verifies the bound route and returns the NFC-normalized rationale it authorizes. When
    /// `why` is supplied it must equal the proposal's bound rationale.
    #[allow(clippy::too_many_arguments)]
    fn bound_rationale(
        &self,
        goal: &GoalRecord,
        detail: &GoalDetail,
        goal_id: &str,
        decision_id: &str,
        proposal_id: &str,
        action: EscalationAction,
        subject: &str,
        why: Option<&str>,
    ) -> Result<String, CoreError> {
        let payload = check_bound_authorization(
            goal,
            detail,
            goal_id,
            decision_id,
            proposal_id,
            action,
            subject,
        )?;
        let bound = normalize_bound_text(&payload.rationale);
        if bound.is_empty() {
            return Err(CoreError::HumanApprovalRequired {
                detail: format!("proposal {proposal_id} binds an empty rationale"),
            });
        }
        if let Some(w) = why {
            if normalize_bound_text(w) != bound {
                return Err(CoreError::HumanApprovalRequired {
                    detail: format!(
                        "--why does not match proposal {proposal_id}'s bound rationale"
                    ),
                });
            }
        }
        Ok(bound)
    }

    fn consume_proposal(detail: &mut GoalDetail, proposal_id: &str, now: &str) {
        if let Some(p) = detail.proposals.iter_mut().find(|p| p.id == proposal_id) {
            p.authorization_consumed = true;
            p.updated_at = now.to_string();
        }
    }

    // -----------------------------------------------------------------------
    // Behavior retirement
    // -----------------------------------------------------------------------

    /// `ro behavior retire`: live `CON-01` proof (non-empty `--why`) or a bound, single-use
    /// `behavior_retire` proposal. Refuses while an in-flight goal preserves the behavior,
    /// clears active conflicts, and keeps historical references.
    // governs: B-945b55cd
    pub fn behavior_retire_authorized(
        &self,
        input: BehaviorRetireInput<'_>,
    ) -> Result<(BehaviorRecord, Option<ApprovalReceipt>), CoreError> {
        let id = input.behavior_id;
        validate_safe_id("behavior_id", id)?;
        let pre = self.read_behavior_exact(id)?;

        match input.route {
            WaiverRoute::Human { home_dir, approval } => {
                if !matches!(pre.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!("cannot retire behavior {id:?} from status {:?}", pre.status),
                    });
                }
                self.refuse_retire_while_preserved(id)?;
                let why = require_non_empty_reason("behavior retire --why", input.why.unwrap_or(""))?;
                let req = ApprovalRequest {
                    actor: input.actor.to_string(),
                    actor_role: None,
                    required_approver_role: None,
                    action_digest: compute_action_digest("behavior.retire", id, why.as_bytes()),
                    summary: format!("Retire behavior {id}"),
                };
                let receipt = self.verify_human_action(&req, home_dir, approval)?;
                let _create = OsLockHandle::acquire_exclusive(
                    self.store.ro_dir().join(".goals-create.lock"),
                    DEFAULT_LOCK_TIMEOUT,
                )?;
                let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
                let rec = self.retire_behavior_locked(id)?;
                Ok((rec, Some(receipt)))
            }
            WaiverRoute::Bound {
                decision_id,
                proposal_id,
            } => {
                let goal_id = input.goal_id.ok_or_else(|| CoreError::InvalidArgument {
                    detail: "behavior retire --decision/--proposal requires --goal".to_string(),
                })?;
                let _create = OsLockHandle::acquire_exclusive(
                    self.store.ro_dir().join(".goals-create.lock"),
                    DEFAULT_LOCK_TIMEOUT,
                )?;
                let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
                let goal = self.store.read_goal(goal_id)?;
                if !is_in_flight(goal.status) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "goal {goal_id} cannot authorize a retirement in status {:?}",
                            goal.status
                        ),
                    });
                }
                let mut detail = self.read_goal_detail(goal_id)?;
                let rationale = self.bound_rationale(
                    &goal,
                    &detail,
                    goal_id,
                    decision_id,
                    proposal_id,
                    EscalationAction::BehaviorRetire,
                    id,
                    input.why,
                )?;
                let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
                let rec = self.retire_behavior_locked(id)?;
                let now = now_iso8601(self.clock);
                Self::consume_proposal(&mut detail, proposal_id, &now);
                self.emit_event_locked(
                    &mut detail,
                    "behavior.retired",
                    input.actor,
                    json!({
                        "behavior_id": id,
                        "decision_id": decision_id,
                        "proposal_id": proposal_id,
                        "rationale": rationale,
                    }),
                )?;
                self.write_goal_detail(&detail)?;
                Ok((rec, None))
            }
        }
    }

    /// Retires `behavior_id` while the caller holds `.goals-create.lock` and `.store.lock`.
    fn retire_behavior_locked(&self, behavior_id: &str) -> Result<BehaviorRecord, CoreError> {
        let mut rec = self.read_behavior_exact(behavior_id)?;
        if !matches!(rec.status, BehaviorStatus::Active | BehaviorStatus::Defect) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot retire behavior {behavior_id:?} from status {:?}",
                    rec.status
                ),
            });
        }
        self.refuse_retire_while_preserved(behavior_id)?;
        let now = now_iso8601(self.clock);
        rec.status = BehaviorStatus::Retired;
        rec.updated_at = now.clone();
        self.store.write_behavior_locked(&rec)?;
        self.clear_conflicts_for_retired_behavior_locked(behavior_id, &now)?;
        Ok(rec)
    }

    // -----------------------------------------------------------------------
    // Work and finding waivers
    // -----------------------------------------------------------------------

    /// `ro work waive`: waives an open work item under live `CON-01` proof or a bound,
    /// single-use `work_waive` proposal.
    // governs: B-945b55cd
    pub fn work_waive(
        &self,
        input: WorkWaiveInput<'_>,
    ) -> Result<(WorkItemRecord, Option<ApprovalReceipt>), CoreError> {
        let goal_id = input.goal_id;
        let work_id = input.work_id;
        validate_safe_id("goal_id", goal_id)?;
        validate_safe_id("work_id", work_id)?;
        let check = |goal: &GoalRecord, detail: &GoalDetail| -> Result<(), CoreError> {
            if !is_in_flight(goal.status) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "cannot waive work item {work_id:?} on goal {goal_id:?} with status {:?}",
                        goal.status
                    ),
                });
            }
            let item = detail
                .work_items
                .iter()
                .find(|w| w.id == work_id)
                .ok_or_else(|| CoreError::NotFound {
                    detail: format!("work item {work_id:?} not found in goal {goal_id:?}"),
                })?;
            if !matches!(
                item.status,
                WorkItemStatus::Ready
                    | WorkItemStatus::Active
                    | WorkItemStatus::Blocked
                    | WorkItemStatus::Failed
            ) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "work item {work_id:?} cannot be waived from status {:?}",
                        item.status
                    ),
                });
            }
            Ok(())
        };

        let (human, bound): (Option<(ApprovalReceipt, String)>, BoundIds<'_>) = match input.route {
            WaiverRoute::Human { home_dir, approval } => {
                let why = require_non_empty_reason("work waive --why", input.why.unwrap_or(""))?;
                let goal = self.store.read_goal(goal_id)?;
                let detail = self.read_goal_detail(goal_id)?;
                check(&goal, &detail)?;
                let payload = format!("{work_id}:{why}");
                let req = ApprovalRequest {
                    actor: input.actor.to_string(),
                    actor_role: None,
                    required_approver_role: None,
                    action_digest: compute_action_digest("work.waive", goal_id, payload.as_bytes()),
                    summary: format!("Waive work item {work_id} on goal {goal_id}"),
                };
                (Some((self.verify_human_action(&req, home_dir, approval)?, why)), None)
            }
            WaiverRoute::Bound {
                decision_id,
                proposal_id,
            } => (None, Some((decision_id, proposal_id))),
        };

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        // The bound authorization is judged before the subject's own state so a reused
        // (already consumed) authorization is `approval_stale` even after it took effect.
        let bound_rationale = match (&human, bound) {
            (None, Some((decision_id, proposal_id))) => Some(self.bound_rationale(
                &goal,
                &detail,
                goal_id,
                decision_id,
                proposal_id,
                EscalationAction::WorkWaive,
                work_id,
                input.why,
            )?),
            _ => None,
        };
        if let Err(err) = check(&goal, &detail) {
            if let Some((receipt, _)) = &human {
                self.record_stale_state_refusal(
                    &mut detail,
                    "work.waive",
                    work_id,
                    &receipt.receipt_id,
                    &err.to_string(),
                    input.actor,
                )?;
            }
            return Err(err);
        }
        let (rationale, decision_ref, proposal_ref) = match (&human, bound) {
            (Some((_, why)), _) => (why.clone(), None, None),
            (None, Some((decision_id, proposal_id))) => {
                Self::consume_proposal(&mut detail, proposal_id, &now);
                (
                    bound_rationale.expect("bound route computed above"),
                    Some(decision_id),
                    Some(proposal_id),
                )
            }
            (None, None) => unreachable!("route always yields a human or bound authorization"),
        };
        let receipt_id = human.as_ref().map(|(r, _)| r.receipt_id.clone());
        let item = detail
            .work_items
            .iter_mut()
            .find(|w| w.id == work_id)
            .expect("checked above");
        item.status = WorkItemStatus::Waived;
        item.claim = Some(format!("waived: {rationale}"));
        item.updated_at = now;
        let updated = item.clone();
        self.emit_event(
            &mut detail,
            "work.waived",
            input.actor,
            json!({
                "work_id": work_id,
                "why": rationale,
                "decision_id": decision_ref,
                "proposal_id": proposal_ref,
                "approval_receipt_id": receipt_id,
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok((updated, human.map(|(r, _)| r)))
    }

    /// `ro finding waive` (no recorded human decision): waives an open finding under live `CON-01`
    /// proof or a bound, single-use `finding_waive` proposal.
    // governs: B-945b55cd
    pub fn finding_waive_authorized(
        &self,
        input: FindingWaiveInput<'_>,
    ) -> Result<(FindingRecord, Option<ApprovalReceipt>), CoreError> {
        let goal_id = input.goal_id;
        let finding_id = input.finding_id;
        validate_safe_id("goal_id", goal_id)?;
        validate_safe_id("finding_id", finding_id)?;
        let check = |goal: &GoalRecord, detail: &GoalDetail| -> Result<(), CoreError> {
            if !is_in_flight(goal.status) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "cannot waive finding {finding_id:?} on goal {goal_id:?} with status {:?}",
                        goal.status
                    ),
                });
            }
            let f = detail
                .findings
                .iter()
                .find(|f| f.id == finding_id)
                .ok_or_else(|| CoreError::NotFound {
                    detail: format!("finding {finding_id:?} not found in goal {goal_id:?}"),
                })?;
            if f.status != FindingStatus::Open {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "finding {finding_id:?} cannot be waived from status {:?}",
                        f.status
                    ),
                });
            }
            Ok(())
        };

        let (human, bound): (Option<(ApprovalReceipt, String)>, BoundIds<'_>) = match input.route {
            WaiverRoute::Human { home_dir, approval } => {
                let why = require_non_empty_reason("finding waive --why", input.why.unwrap_or(""))?;
                let goal = self.store.read_goal(goal_id)?;
                let detail = self.read_goal_detail(goal_id)?;
                check(&goal, &detail)?;
                let payload = format!("{finding_id}:{why}");
                let req = ApprovalRequest {
                    actor: input.actor.to_string(),
                    actor_role: None,
                    required_approver_role: None,
                    action_digest: compute_action_digest(
                        "finding.waive",
                        goal_id,
                        payload.as_bytes(),
                    ),
                    summary: format!("Waive finding {finding_id} on goal {goal_id}"),
                };
                (Some((self.verify_human_action(&req, home_dir, approval)?, why)), None)
            }
            WaiverRoute::Bound {
                decision_id,
                proposal_id,
            } => (None, Some((decision_id, proposal_id))),
        };

        let _goal_lock = self.acquire_goal_lock_existing(goal_id)?;
        let goal = self.store.read_goal(goal_id)?;
        let mut detail = self.read_goal_detail(goal_id)?;
        let now = now_iso8601(self.clock);
        let bound_rationale = match (&human, bound) {
            (None, Some((decision_id, proposal_id))) => Some(self.bound_rationale(
                &goal,
                &detail,
                goal_id,
                decision_id,
                proposal_id,
                EscalationAction::FindingWaive,
                finding_id,
                input.why,
            )?),
            _ => None,
        };
        if let Err(err) = check(&goal, &detail) {
            if let Some((receipt, _)) = &human {
                self.record_stale_state_refusal(
                    &mut detail,
                    "finding.waive",
                    finding_id,
                    &receipt.receipt_id,
                    &err.to_string(),
                    input.actor,
                )?;
            }
            return Err(err);
        }
        let (rationale, decision_ref, proposal_ref) = match (&human, bound) {
            (Some((_, why)), _) => (why.clone(), None, None),
            (None, Some((decision_id, proposal_id))) => {
                Self::consume_proposal(&mut detail, proposal_id, &now);
                (
                    bound_rationale.expect("bound route computed above"),
                    Some(decision_id),
                    Some(proposal_id),
                )
            }
            (None, None) => unreachable!("route always yields a human or bound authorization"),
        };
        let receipt_id = human.as_ref().map(|(r, _)| r.receipt_id.clone());
        let f = detail
            .findings
            .iter_mut()
            .find(|f| f.id == finding_id)
            .expect("checked above");
        f.status = FindingStatus::Waived;
        f.resolution = Some(rationale.clone());
        f.decision_id = decision_ref.map(str::to_string);
        f.approval_receipt_id = receipt_id.clone();
        f.updated_at = now;
        let updated = f.clone();
        self.emit_event(
            &mut detail,
            "finding.waived",
            input.actor,
            json!({
                "finding_id": finding_id,
                "decision_id": decision_ref,
                "proposal_id": proposal_ref,
                "why": rationale,
                "approval_receipt_id": receipt_id,
            }),
        )?;
        self.write_goal_detail(&detail)?;
        Ok((updated, human.map(|(r, _)| r)))
    }

    // -----------------------------------------------------------------------
    // Standalone defect reports
    // -----------------------------------------------------------------------

    fn bugs_dir(&self) -> PathBuf {
        self.store.ro_dir().join("bugs")
    }

    fn bug_path(&self, id: &str) -> PathBuf {
        self.bugs_dir().join(format!("{id}.json"))
    }

    /// Lists every recorded `BUG-NNNN` sorted by ID.
    pub fn bug_list(&self) -> Result<Vec<BugRecord>, CoreError> {
        let mut bugs: Vec<BugRecord> = read_json_dir(&self.bugs_dir())?;
        bugs.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(bugs)
    }

    /// `ro bug report`: records a durable `BUG-NNNN` and marks a linked active behavior `Defect`.
    #[allow(clippy::too_many_arguments)]
    pub fn bug_report(
        &self,
        title: &str,
        description: &str,
        behavior_id: Option<&str>,
        goal_id: Option<&str>,
        severity: Option<&str>,
        repro: Option<&str>,
        actor: &str,
    ) -> Result<BugRecord, CoreError> {
        let title = require_non_empty_reason("bug --title", title)?;
        let description = require_non_empty_reason("bug --description", description)?;
        let severity = FindingSeverity::parse(severity.unwrap_or("blocking"))?;
        if behavior_id.is_some() && goal_id.is_some() {
            return Err(CoreError::InvalidArgument {
                detail: "bug report accepts --behavior or --goal, not both".to_string(),
            });
        }
        let repro = match repro {
            Some(r) => Some(require_non_empty_reason("bug --repro", r)?),
            None => None,
        };
        if let Some(g) = goal_id {
            validate_safe_id("goal_id", g)?;
            if !self.goal_json_path(g).is_file() {
                return Err(CoreError::NotFound {
                    detail: format!("goal {g:?} not found"),
                });
            }
        }
        let _ = actor;
        let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut behavior = match behavior_id {
            Some(b) => {
                let rec = self.read_behavior_exact(b)?;
                if rec.status == BehaviorStatus::Retired {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!("cannot report a bug against retired behavior {b:?}"),
                    });
                }
                Some(rec)
            }
            None => None,
        };
        let dir = self.bugs_dir();
        let mut max_num = 0u64;
        if dir.is_dir() {
            for entry in fs::read_dir(&dir)? {
                let path = entry?.path();
                if let Some(num) = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.strip_prefix("BUG-"))
                    .and_then(|n| n.parse::<u64>().ok())
                {
                    max_num = max_num.max(num);
                }
            }
        }
        let now = now_iso8601(self.clock);
        let rec = BugRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id: format!("BUG-{:04}", max_num + 1),
            title,
            description,
            status: BugStatus::Open,
            severity,
            behavior_id: behavior_id.map(str::to_string),
            goal_id: goal_id.map(str::to_string),
            repro,
            resolution: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            resolved_at: None,
        };
        rec.validate()?;
        let mut bare_pre_existing_backup: Option<(PathBuf, Option<Vec<u8>>)> = None;
        if let Some(b) = behavior.as_ref() {
            if b.status == BehaviorStatus::Defect
                && !self.behavior_has_any_defect(&b.behavior_id, None)?
            {
                let defect_path = self.behavior_defect_path(&b.behavior_id);
                let backup = if defect_path.exists() {
                    Some(fs::read(&defect_path)?)
                } else {
                    None
                };
                atomic_write_json(
                    &defect_path,
                    &json!({
                        "schema_version": STORE_SCHEMA_VERSION,
                        "behavior_id": b.behavior_id,
                        "pre_existing_defect": true,
                    }),
                )?;
                bare_pre_existing_backup = Some((defect_path, backup));
            }
        }
        if let Err(err) = atomic_write_new_json(&self.bug_path(&rec.id), &rec) {
            if let Some((defect_path, backup)) = bare_pre_existing_backup {
                match backup {
                    Some(bytes) => {
                        let _ = ro_store::atomic::atomic_write_bytes(&defect_path, &bytes);
                    }
                    None => {
                        let _ = fs::remove_file(&defect_path);
                    }
                }
            }
            return Err(err.into());
        }
        if let Some(b) = behavior.as_mut() {
            if b.status == BehaviorStatus::Active {
                b.status = BehaviorStatus::Defect;
                b.updated_at = now;
                self.store.write_behavior_locked(b)?;
            }
        }
        Ok(rec)
    }

    /// `ro bug resolve`: `open -> resolved`, restoring a linked behavior to `Active` once no other
    /// open bug, carried finding, or pre-existing/migrated defect remains on it.
    pub fn bug_resolve(
        &self,
        id: &str,
        resolution: &str,
        goal_id: Option<&str>,
        actor: &str,
    ) -> Result<BugRecord, CoreError> {
        let _ = actor;
        let resolution = require_non_empty_reason("bug --resolution", resolution)?;
        validate_safe_id("bug_id", id)?;
        if let Some(g) = goal_id {
            validate_safe_id("goal_id", g)?;
            if !self.goal_json_path(g).is_file() {
                return Err(CoreError::NotFound {
                    detail: format!("goal {g:?} not found"),
                });
            }
        }
        let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: BugRecord =
            read_json_record_exact(&self.bug_path(id), "bug", id, |b: &BugRecord| b.id.as_str())?;
        if rec.status != BugStatus::Open {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("bug {id:?} is already {:?}", rec.status),
            });
        }
        if let (Some(g), Some(bg)) = (goal_id, rec.goal_id.as_deref()) {
            if g != bg {
                return Err(CoreError::InvalidArgument {
                    detail: format!("bug {id:?} is linked to goal {bg:?}, not {g:?}"),
                });
            }
        }
        let now = now_iso8601(self.clock);
        rec.status = BugStatus::Resolved;
        rec.resolution = Some(resolution);
        rec.updated_at = now.clone();
        rec.resolved_at = Some(now.clone());
        let has_remaining_defect = match rec.behavior_id.as_deref() {
            Some(b) => self.behavior_has_any_defect(b, Some(&rec.id))?,
            None => false,
        };
        atomic_write_json(&self.bug_path(id), &rec)?;
        if let Some(b) = rec.behavior_id.as_deref() {
            if !has_remaining_defect {
                let mut beh = self.read_behavior_exact(b)?;
                if beh.status == BehaviorStatus::Defect {
                    beh.status = BehaviorStatus::Active;
                    beh.updated_at = now;
                    self.store.write_behavior_locked(&beh)?;
                }
            }
        }
        Ok(rec)
    }

    /// `true` when at least one `Open` standalone bug in `.ro/bugs/` is linked to `behavior_id`,
    /// optionally excluding `exclude_bug_id`.
    pub(super) fn behavior_has_open_bug(
        &self,
        behavior_id: &str,
        exclude_bug_id: Option<&str>,
    ) -> Result<bool, CoreError> {
        Ok(self.bug_list()?.iter().any(|bug| {
            bug.status == BugStatus::Open
                && bug.behavior_id.as_deref() == Some(behavior_id)
                && exclude_bug_id != Some(bug.id.as_str())
        }))
    }

    /// Extracts an unresolved pre-existing/migrated defect from a `behavior-defects/<id>.json`
    /// sidecar document.
    ///
    /// - When `"pre_existing_defect"` is explicitly present, any non-null, non-`false` value
    ///   indicates an unresolved pre-existing defect (`null` / `false` means none).
    /// - When `"pre_existing_defect"` is absent (e.g., migrated GDD defect sidecar), a non-null,
    ///   non-`false` `"defect"` field indicates an unresolved migrated/pre-existing defect.
    pub(super) fn sidecar_pre_existing_defect(doc: &serde_json::Value) -> Option<serde_json::Value> {
        if let Some(pre) = doc.get("pre_existing_defect") {
            if !pre.is_null() && pre.as_bool() != Some(false) {
                Some(pre.clone())
            } else {
                None
            }
        } else {
            doc.get("defect")
                .filter(|v| !v.is_null() && v.as_bool() != Some(false))
                .cloned()
        }
    }

    /// `true` when `behavior-defects/<id>.json` records carried findings or an unresolved
    /// pre-existing/migrated defect.
    pub(super) fn behavior_has_sidecar_defect(&self, behavior_id: &str) -> Result<bool, CoreError> {
        let path = self.behavior_defect_path(behavior_id);
        if !path.is_file() {
            return Ok(false);
        }
        let doc: serde_json::Value = read_json(&path)?;
        if !doc.is_object() {
            return Err(CoreError::SchemaViolation {
                detail: format!("behavior-defects/{behavior_id}.json must be a JSON object"),
            });
        }
        let carried = doc
            .get("carried_findings")
            .and_then(|v| v.as_array())
            .is_some_and(|a| !a.is_empty());
        let pre = Self::sidecar_pre_existing_defect(&doc).is_some();
        Ok(carried || pre)
    }

    /// Unified defect predicate across `.ro/bugs/` and `.ro/behavior-defects/<id>.json`.
    pub(super) fn behavior_has_any_defect(
        &self,
        behavior_id: &str,
        exclude_bug_id: Option<&str>,
    ) -> Result<bool, CoreError> {
        Ok(self.behavior_has_open_bug(behavior_id, exclude_bug_id)?
            || self.behavior_has_sidecar_defect(behavior_id)?)
    }

    fn defect_carried_findings(&self, behavior_id: &str) -> Result<Vec<String>, CoreError> {
        let path = self.behavior_defect_path(behavior_id);
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let doc: serde_json::Value = read_json(&path)?;
        let mut findings = Vec::new();
        if let Some(arr) = doc.get("carried_findings").and_then(|v| v.as_array()) {
            for e in arr {
                if let (Some(g), Some(f)) = (
                    e.get("goal_id").and_then(|v| v.as_str()),
                    e.get("finding_id").and_then(|v| v.as_str()),
                ) {
                    findings.push(format!("{g}/{f}"));
                }
            }
        }
        Ok(findings)
    }

    /// `ro bugs [--stranded]`: defect behaviors and defect-rooted goals. `--stranded` keeps only
    /// open defects with no active (non-terminal) remediation goal, including open standalone bugs
    /// whose linked behavior is retired or no longer `Defect`.
    pub fn bugs_report(&self, stranded_only: bool) -> Result<BugsReport, CoreError> {
        let goals = self.goal_list()?;
        let live_goal = |gid: &str| {
            goals
                .iter()
                .find(|g| g.goal_id == gid)
                .is_some_and(|g| !is_terminal_goal(g.status))
        };
        let goal_exists = |gid: &str| goals.iter().any(|g| g.goal_id == gid);
        let bugs = self.bug_list()?;
        let open: Vec<&BugRecord> = bugs.iter().filter(|b| b.status == BugStatus::Open).collect();

        let mut defect_behaviors = Vec::new();
        let mut all_defect_behavior_ids: BTreeSet<String> = BTreeSet::new();
        for b in self.behavior_list(None, None, Some(BehaviorStatus::Defect))? {
            all_defect_behavior_ids.insert(b.behavior_id.clone());
            let open_bugs: Vec<String> = open
                .iter()
                .filter(|bug| bug.behavior_id.as_deref() == Some(b.behavior_id.as_str()))
                .map(|bug| bug.id.clone())
                .collect();
            // Carried findings record the originating source goal that deferred work onto this
            // behavior, not a remediation goal fixing it.
            let carried_findings = self.defect_carried_findings(&b.behavior_id)?;
            let mut remediation: BTreeSet<String> = BTreeSet::new();
            for bug in open
                .iter()
                .filter(|bug| bug.behavior_id.as_deref() == Some(b.behavior_id.as_str()))
            {
                if let Some(g) = bug.goal_id.as_deref() {
                    if live_goal(g) {
                        remediation.insert(g.to_string());
                    }
                }
            }
            let row = DefectBehaviorRow {
                behavior_id: b.behavior_id.clone(),
                statement: b.statement.clone(),
                open_bugs,
                carried_findings,
                remediation_goals: remediation.into_iter().collect(),
            };
            if !stranded_only || row.remediation_goals.is_empty() {
                defect_behaviors.push(row);
            }
        }

        let mut by_goal: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for bug in &open {
            if let Some(g) = bug.goal_id.as_deref() {
                by_goal.entry(g.to_string()).or_default().push(bug.id.clone());
            }
        }
        let mut defect_goals = Vec::new();
        for (gid, bug_ids) in by_goal {
            let Some(goal) = goals.iter().find(|g| g.goal_id == gid) else {
                continue;
            };
            if !stranded_only || is_terminal_goal(goal.status) {
                defect_goals.push(DefectGoalRow {
                    goal_id: gid,
                    status: goal.status,
                    bug_ids,
                });
            }
        }

        let open_bugs: Vec<BugRecord> = open
            .iter()
            .filter(|bug| {
                if !stranded_only {
                    return true;
                }
                if bug.goal_id.as_deref().is_some_and(live_goal) {
                    return false;
                }
                let represented_in_behavior = bug
                    .behavior_id
                    .as_deref()
                    .is_some_and(|bid| all_defect_behavior_ids.contains(bid));
                let represented_in_goal = bug.goal_id.as_deref().is_some_and(goal_exists);
                !represented_in_behavior && !represented_in_goal
            })
            .map(|bug| (*bug).clone())
            .collect();
        Ok(BugsReport {
            stranded_only,
            defect_behaviors,
            defect_goals,
            open_bugs,
        })
    }

    // -----------------------------------------------------------------------
    // Areas and outcomes
    // -----------------------------------------------------------------------

    /// `ro area rename --from <A1> --to <A2>`: atomically renames an area and repoints every
    /// outcome that referenced it. Missing source is `not_found`; an existing target refuses.
    pub fn area_rename(&self, from: &str, to: &str) -> Result<AreaRecord, CoreError> {
        validate_safe_id("area_id", from)?;
        validate_safe_id("area_id", to)?;
        if from == to {
            return Err(CoreError::InvalidArgument {
                detail: "area rename requires distinct --from and --to".to_string(),
            });
        }
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let areas = self.store.ro_dir().join("areas");
        let from_path = areas.join(format!("{from}.json"));
        let to_path = areas.join(format!("{to}.json"));
        let mut rec: AreaRecord =
            read_json_record_exact(&from_path, "area", from, |r: &AreaRecord| r.id.as_str())?;
        ensure_json_record_absent(&to_path, "area", to)?;
        rec.id = to.to_string();
        rec.updated_at = now_iso8601(self.clock);
        rec.validate()?;
        let moved = self.repoint_outcomes_locked(from, Some(to))?;
        if let Err(err) = atomic_write_json(&to_path, &rec) {
            self.restore_outcomes_locked(&moved);
            return Err(err.into());
        }
        if let Err(err) = fs::remove_file(&from_path) {
            let _ = fs::remove_file(&to_path);
            self.restore_outcomes_locked(&moved);
            return Err(CoreError::Io(err));
        }
        Ok(rec)
    }

    /// `ro area merge --from <A1> --into <A2>`: moves every outcome of `A1` onto `A2` and retires
    /// the emptied source area. Self-merge is refused.
    pub fn area_merge(&self, from: &str, into: &str) -> Result<AreaRecord, CoreError> {
        validate_safe_id("area_id", from)?;
        validate_safe_id("area_id", into)?;
        if from == into {
            return Err(CoreError::InvalidArgument {
                detail: "area merge refuses merging an area into itself".to_string(),
            });
        }
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let areas = self.store.ro_dir().join("areas");
        let from_path = areas.join(format!("{from}.json"));
        let into_path = areas.join(format!("{into}.json"));
        let mut src: AreaRecord =
            read_json_record_exact(&from_path, "area", from, |r: &AreaRecord| r.id.as_str())?;
        let dst: AreaRecord =
            read_json_record_exact(&into_path, "area", into, |r: &AreaRecord| r.id.as_str())?;
        if matches!(dst.status, LifecycleStatus::Retired | LifecycleStatus::Rejected) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("cannot merge into {:?} area {into:?}", dst.status),
            });
        }
        let moved = self.repoint_outcomes_locked(from, Some(into))?;
        src.status = LifecycleStatus::Retired;
        src.updated_at = now_iso8601(self.clock);
        if let Err(err) = atomic_write_json(&from_path, &src) {
            self.restore_outcomes_locked(&moved);
            return Err(err.into());
        }
        Ok(dst)
    }

    /// Repoints every outcome whose `area_id == from` to `to`, returning the originals so a
    /// failed operation can restore them. Caller holds `.store.lock`.
    fn repoint_outcomes_locked(
        &self,
        from: &str,
        to: Option<&str>,
    ) -> Result<Vec<OutcomeRecord>, CoreError> {
        let outcomes_dir = self.store.ro_dir().join("outcomes");
        let all: Vec<OutcomeRecord> = read_json_dir(&outcomes_dir)?;
        let mut originals = Vec::new();
        for o in all {
            if o.area_id.as_deref() != Some(from) {
                continue;
            }
            let mut updated = o.clone();
            updated.area_id = to.map(str::to_string);
            updated.updated_at = now_iso8601(self.clock);
            let path = outcomes_dir.join(format!("{}.json", updated.id));
            if let Err(err) = atomic_write_json(&path, &updated) {
                self.restore_outcomes_locked(&originals);
                return Err(err.into());
            }
            originals.push(o);
        }
        Ok(originals)
    }

    fn restore_outcomes_locked(&self, originals: &[OutcomeRecord]) {
        let outcomes_dir = self.store.ro_dir().join("outcomes");
        for o in originals {
            let _ = atomic_write_json(&outcomes_dir.join(format!("{}.json", o.id)), o);
        }
    }

    /// `ro outcome amend`: edits an outcome's statement, area, or metrics. Confirmed outcomes
    /// require live `CON-01` proof and bump `version`; `Retired`/`Rejected` outcomes refuse.
    #[allow(clippy::too_many_arguments)]
    pub fn outcome_amend(
        &self,
        id: &str,
        statement: Option<&str>,
        area_id: Option<&str>,
        metrics: Option<Vec<String>>,
        actor: &str,
        home_dir: &Path,
        approval: Option<ApprovalSubmission>,
    ) -> Result<(OutcomeRecord, Option<ApprovalReceipt>), CoreError> {
        validate_safe_id("outcome_id", id)?;
        if statement.is_none() && area_id.is_none() && metrics.is_none() {
            return Err(CoreError::InvalidArgument {
                detail: "outcome amend requires --statement, --area, or --metric".to_string(),
            });
        }
        let statement = match statement {
            Some(s) => Some(require_non_empty_reason("outcome --statement", s)?),
            None => None,
        };
        if let Some(a) = area_id {
            self.require_live_area(a)?;
        }
        let path = self.store.ro_dir().join("outcomes").join(format!("{id}.json"));
        let pre: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        let needs_proof = match pre.status {
            LifecycleStatus::Proposed => false,
            LifecycleStatus::Confirmed => true,
            other => {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!("cannot amend {other:?} outcome {id:?}"),
                });
            }
        };
        let receipt = if needs_proof {
            let submission = approval.ok_or_else(|| {
                CoreError::Authority(AuthorityError::out_of_band_required(
                    "CON-01 out-of-band proof required to amend a confirmed outcome",
                ))
            })?;
            let payload = json!({ "statement": statement, "area": area_id, "metrics": metrics })
                .to_string();
            let req = ApprovalRequest {
                actor: actor.to_string(),
                actor_role: None,
                required_approver_role: None,
                action_digest: compute_action_digest("outcome.amend", id, payload.as_bytes()),
                summary: format!("Amend confirmed outcome {id}"),
            };
            Some(self.verify_human_action(&req, home_dir, submission)?)
        } else {
            None
        };
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        if rec.status != pre.status {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("outcome {id:?} changed status during amend"),
            });
        }
        if let Some(a) = area_id {
            self.require_live_area(a)?;
        }
        if let Some(s) = statement {
            rec.statement = s;
        }
        if let Some(a) = area_id {
            rec.area_id = Some(a.to_string());
        }
        if let Some(m) = metrics {
            rec.success_metrics = m;
        }
        if rec.status == LifecycleStatus::Confirmed {
            rec.version = Some(rec.version.unwrap_or(1) + 1);
        }
        rec.updated_at = now_iso8601(self.clock);
        rec.validate()?;
        atomic_write_json(&path, &rec)?;
        Ok((rec, receipt))
    }

    /// `ro outcome retire`: `Confirmed|Proposed -> Retired`. Confirmed outcomes require live
    /// `CON-01` proof; any non-terminal dependent goal refuses.
    pub fn outcome_retire(
        &self,
        id: &str,
        why: &str,
        actor: &str,
        home_dir: &Path,
        approval: Option<ApprovalSubmission>,
    ) -> Result<(OutcomeRecord, Option<ApprovalReceipt>), CoreError> {
        validate_safe_id("outcome_id", id)?;
        let why = require_non_empty_reason("outcome retire --why", why)?;
        let path = self.store.ro_dir().join("outcomes").join(format!("{id}.json"));
        let pre: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        if !matches!(pre.status, LifecycleStatus::Confirmed | LifecycleStatus::Proposed) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("cannot retire {:?} outcome {id:?}", pre.status),
            });
        }
        self.refuse_retire_with_dependent_goals(id)?;
        let receipt = if pre.status == LifecycleStatus::Confirmed {
            let submission = approval.ok_or_else(|| {
                CoreError::Authority(AuthorityError::out_of_band_required(
                    "CON-01 out-of-band proof required to retire a confirmed outcome",
                ))
            })?;
            let req = ApprovalRequest {
                actor: actor.to_string(),
                actor_role: None,
                required_approver_role: None,
                action_digest: compute_action_digest("outcome.retire", id, why.as_bytes()),
                summary: format!("Retire confirmed outcome {id}"),
            };
            Some(self.verify_human_action(&req, home_dir, submission)?)
        } else {
            None
        };
        let _create = OsLockHandle::acquire_exclusive(
            self.store.ro_dir().join(".goals-create.lock"),
            DEFAULT_LOCK_TIMEOUT,
        )?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        if rec.status != pre.status {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("outcome {id:?} changed status during retire"),
            });
        }
        self.refuse_retire_with_dependent_goals(id)?;
        rec.status = LifecycleStatus::Retired;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        Ok((rec, receipt))
    }

    fn refuse_retire_with_dependent_goals(&self, outcome_id: &str) -> Result<(), CoreError> {
        let mut dependents: Vec<String> = Vec::new();
        for g in self.goal_list()? {
            if is_terminal_goal(g.status) {
                continue;
            }
            if g.outcome_id == outcome_id {
                dependents.push(g.goal_id);
                continue;
            }
            let detail = read_goal_detail_strict_in(self.store.ro_dir(), &g.goal_id)?;
            if detail
                .secondary_outcomes
                .iter()
                .any(|o| o.trim() == outcome_id)
            {
                dependents.push(g.goal_id);
            }
        }
        if dependents.is_empty() {
            return Ok(());
        }
        dependents.sort();
        Err(CoreError::InvalidStateTransition {
            detail: format!(
                "outcome {outcome_id:?} has non-terminal dependent goal(s): {}",
                dependents.join(", ")
            ),
        })
    }

    /// `ro outcome reject`: `Proposed -> Rejected` under live `CON-01` proof with a non-empty
    /// reason, unlinking every behavior that referenced the outcome.
    pub fn outcome_reject(
        &self,
        id: &str,
        reason: &str,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(OutcomeRecord, ApprovalReceipt), CoreError> {
        validate_safe_id("outcome_id", id)?;
        let reason = require_non_empty_reason("outcome reject --reason", reason)?;
        let path = self.store.ro_dir().join("outcomes").join(format!("{id}.json"));
        let pre: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        if pre.status != LifecycleStatus::Proposed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "outcome {id:?} is {:?}; only Proposed outcomes can be rejected",
                    pre.status
                ),
            });
        }
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest: compute_action_digest("outcome.reject", id, reason.as_bytes()),
            summary: format!("Reject proposed outcome {id}"),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: OutcomeRecord =
            read_json_record_exact(&path, "outcome", id, |r: &OutcomeRecord| r.id.as_str())?;
        if rec.status != LifecycleStatus::Proposed {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("outcome {id:?} changed status during reject"),
            });
        }
        rec.status = LifecycleStatus::Rejected;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        let now = now_iso8601(self.clock);
        for mut b in self.behavior_list(None, None, None)? {
            if !b.supports_outcome(id) {
                continue;
            }
            b.supports.retain(|o| o != id);
            if b.outcome_id == id {
                b.outcome_id = b.supports.first().cloned().unwrap_or_default();
            }
            if b.supports.len() <= 1 {
                b.supports.clear();
            }
            b.updated_at = now.clone();
            self.store.write_behavior_locked(&b)?;
        }
        Ok((rec, receipt))
    }

    // -----------------------------------------------------------------------
    // Singular --history list views (B-357ca283)
    // -----------------------------------------------------------------------

    /// Lists goals, omitting terminal (`Accepted`, `Cancelled`) entries unless `include_history` is set.
    pub fn goal_list_with_history(&self, include_history: bool) -> Result<Vec<GoalRecord>, CoreError> {
        let mut goals = self.goal_list()?;
        if !include_history {
            goals.retain(|g| !matches!(g.status, GoalStatus::Accepted | GoalStatus::Cancelled));
        }
        Ok(goals)
    }

    /// Lists ideas, omitting `Discarded` and `Promoted` entries unless `include_history` is set.
    pub fn idea_list_with_history(&self, include_history: bool) -> Result<Vec<IdeaRecord>, CoreError> {
        let mut items = self.idea_list()?;
        if !include_history {
            items.retain(|i| !matches!(i.status, IdeaStatus::Discarded | IdeaStatus::Promoted));
        }
        Ok(items)
    }

    /// Lists plans, omitting `Closed` entries unless `include_history` is set.
    pub fn plan_list_with_history(&self, include_history: bool) -> Result<Vec<PlanRecord>, CoreError> {
        let mut items = self.plan_list()?;
        if !include_history {
            items.retain(|p| p.status != PlanStatus::Closed);
        }
        Ok(items)
    }

    /// Lists outcomes, omitting `Retired` and `Rejected` entries unless `include_history` is set.
    pub fn outcome_list_with_history(
        &self,
        include_history: bool,
    ) -> Result<Vec<OutcomeRecord>, CoreError> {
        let mut items = self.outcome_list()?;
        if !include_history {
            items.retain(|o| !matches!(o.status, LifecycleStatus::Retired | LifecycleStatus::Rejected));
        }
        Ok(items)
    }

    /// Lists behaviors, omitting `Retired` entries by default unless `include_history` is set or
    /// an explicit `status` filter is supplied.
    pub fn behavior_list_with_history(
        &self,
        applies_to: Option<&str>,
        outcome_id: Option<&str>,
        status: Option<BehaviorStatus>,
        include_history: bool,
    ) -> Result<Vec<BehaviorRecord>, CoreError> {
        let mut items = self.behavior_list(applies_to, outcome_id, status)?;
        if status.is_none() && !include_history {
            items.retain(|b| b.status != BehaviorStatus::Retired);
        }
        Ok(items)
    }

    /// Lists all findings on `goal_id` across every status (`Open`, `Resolved`, `Ignored`,
    /// `Waived`, `Carried`), accepting `include_history` idempotently.
    pub fn finding_list_with_history(
        &self,
        goal_id: &str,
        _include_history: bool,
    ) -> Result<Vec<FindingRecord>, CoreError> {
        Ok(self.goal_get(goal_id)?.detail.findings)
    }

    /// Lists standalone bugs, omitting `Resolved` entries unless `include_history` is set.
    pub fn bug_list_with_history(&self, include_history: bool) -> Result<Vec<BugRecord>, CoreError> {
        let mut bugs = self.bug_list()?;
        if !include_history {
            bugs.retain(|b| b.status == BugStatus::Open);
        }
        Ok(bugs)
    }
}
