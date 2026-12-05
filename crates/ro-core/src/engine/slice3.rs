//! Batch 2B Slice 3 (`O-560e9004`): durable open-remainder idea lifecycle
//! (`refine`, `evaluate`, `rename`, `park`, `reopen`, `discard`, `to-plan`, `to-goal`/`promote`),
//! paired `.ro/plans/<plan-id>.md` + `.ro/plans/<plan-id>.json` three-level plan lifecycle
//! (`new`/`create`, `specify`, `approve`, `ready`, `unready`, `slice`, `emit`, `to-goal`, `drop`,
//! `close`), `goal cancel` slice reopening, and `ro next` Rows 20–22 / `plan_slices_pending`.
// governs: B-0c6a57cf

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use ro_authority::digest::compute_action_digest;
use ro_authority::verifier::{ApprovalRequest, ApprovalSubmission};
use ro_store::atomic::atomic_write_json;
use ro_store::lock::DEFAULT_LOCK_TIMEOUT;
use ro_store::plan_md::{
    parse_acceptance_contracts, parse_plan_markdown, parse_work_list, plan_approval_digest_v1,
    remove_header_callout, render_plan_scaffold, upsert_header_callout, ParsedPlan,
};
use ro_store::store::{BehaviorStatus, STORE_SCHEMA_VERSION};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use suite_contracts::approval::ApprovalReceipt;
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};

use super::{
    ensure_json_record_absent, is_in_flight, read_json_dir, read_json_record_exact,
    require_non_empty_reason, CreateGoalInput, RoEngine,
};
use crate::clock::now_iso8601;
use crate::error::CoreError;
use crate::types::{
    validate_safe_id, BugRecord, EvaluationAssessment, EvaluationDimension, GoalView,
    IdeaAssumption, IdeaEvaluation, IdeaOption, IdeaQuestion, IdeaQuestionStatus, IdeaRecord,
    IdeaStatus, LifecycleStatus, OutcomeRecord, PlanDisposition, PlanRecord, PlanSliceAction,
    PlanSliceState, PlanStatus, WorkItemRecord, WorkItemStatus,
};

#[derive(Debug, Default, Clone)]
pub struct IdeaRefineInput {
    pub title: Option<String>,
    pub need: Option<String>,
    pub description: Option<String>,
    pub assumptions: Vec<String>,
    pub questions: Vec<String>,
    pub answers: Vec<String>,
    pub constraints: Vec<String>,
    pub clear_constraints: bool,
    pub options: Vec<String>,
    pub outcomes: Vec<String>,
    pub clear_outcomes: bool,
    pub outcome_ids: Vec<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct IdeaEvaluateInput {
    pub focus: String,
    pub dimensions: Vec<String>,
    pub recommendation: String,
    pub summary: String,
    pub questions: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct IdeaToGoalInput {
    pub goal_id: Option<String>,
    pub from_defect: String,
    pub outcome_id: String,
    pub title: String,
    pub criteria: Vec<String>,
    pub actor: String,
}

#[derive(Debug, Clone)]
pub struct PlanCreateInput {
    pub id: String,
    pub title: String,
    pub idea_id: Option<String>,
    pub resolves: Vec<String>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanEmitResult {
    pub plan: PlanRecord,
    pub emitted_goals: Vec<GoalView>,
    pub resolved_outcomes: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
pub(crate) struct PendingPlanSliceInfo {
    pub plan_id: String,
    pub slice: u32,
    pub state: &'static str,
    pub live_digest: String,
    pub cancelled_goal: Option<String>,
}

impl PendingPlanSliceInfo {
    pub(crate) fn to_json_value(&self) -> Value {
        let mut obj = json!({
            "plan": self.plan_id,
            "slice": self.slice,
            "state": self.state,
        });
        if let Some(cg) = &self.cancelled_goal {
            obj["cancelled_goal"] = json!(cg);
        }
        obj
    }
}

pub fn slugify_token(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = true;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.len() > 48 {
        out.truncate(48);
        while out.ends_with('-') {
            out.pop();
        }
    }
    out
}

fn year_month_from_iso(iso: &str) -> String {
    if iso.len() >= 7
        && iso.as_bytes()[0..4].iter().all(u8::is_ascii_digit)
        && iso.as_bytes()[4] == b'-'
        && iso.as_bytes()[5..7].iter().all(u8::is_ascii_digit)
    {
        iso[0..7].to_string()
    } else {
        "2026-01".to_string()
    }
}

fn parse_pipe_fields(raw: &str, count: usize) -> Vec<&str> {
    raw.splitn(count, '|').map(str::trim).collect()
}

fn sorted_unique(items: Vec<String>) -> Result<Vec<String>, CoreError> {
    let mut set = BTreeSet::new();
    for raw in items {
        let trimmed = raw.trim();
        validate_safe_id("behavior_id", trimmed)?;
        set.insert(trimmed.to_string());
    }
    Ok(set.into_iter().collect())
}

fn headers_match_metadata(parsed: &ParsedPlan, rec: &PlanRecord) -> bool {
    let mut md_preserves: Vec<String> = parsed.preserves.clone();
    md_preserves.sort();
    md_preserves.dedup();
    let mut rec_preserves: Vec<String> = rec.preserves.clone();
    rec_preserves.sort();
    rec_preserves.dedup();

    let mut md_retires: Vec<String> = parsed.retires.clone();
    md_retires.sort();
    md_retires.dedup();
    let mut rec_retires: Vec<String> = rec.retires.clone();
    rec_retires.sort();
    rec_retires.dedup();

    md_preserves == rec_preserves && md_retires == rec_retires
}

fn ensure_disjoint_behavior_sets(preserves: &[String], retires: &[String]) -> Result<(), CoreError> {
    let p_set: BTreeSet<&str> = preserves.iter().map(String::as_str).collect();
    let overlap: Vec<&str> = retires
        .iter()
        .map(String::as_str)
        .filter(|id| p_set.contains(id))
        .collect();
    if !overlap.is_empty() {
        return Err(CoreError::InvalidArgument {
            detail: format!(
                "plan --preserves and --retires must not overlap: {}",
                overlap.join(", ")
            ),
        });
    }
    Ok(())
}

/// Extracts `O-*` outcome IDs from an `Outcome: <text>` line:
/// accepts bare `O-*` IDs (`O-560e9004`, `O-1, O-2`) or wording referencing `(O-*)`.
fn extract_outcome_ids_from_text(raw: &str) -> Vec<String> {
    let mut ids = Vec::new();
    let mut seen = BTreeSet::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i + 2 <= bytes.len() {
        if bytes[i] == b'O' && bytes[i + 1] == b'-' {
            let prev_ok = i == 0 || {
                let prev = bytes[i - 1];
                !prev.is_ascii_alphanumeric() && prev != b'_' && prev != b'-'
            };
            if prev_ok {
                let mut end = i + 2;
                while end < bytes.len() {
                    let b = bytes[end];
                    if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' {
                        end += 1;
                    } else {
                        break;
                    }
                }
                let token = raw[i..end].trim_end_matches('.');
                if token.len() > 2 && seen.insert(token.to_string()) {
                    ids.push(token.to_string());
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
    ids
}

impl<'a> RoEngine<'a> {
    // -----------------------------------------------------------------------
    // Helper lookups
    // -----------------------------------------------------------------------

    fn read_idea_by_id_or_alias_unlocked(&self, id: &str) -> Result<IdeaRecord, CoreError> {
        validate_safe_id("idea_id", id)?;
        let path = self.store.ro_dir().join("ideas").join(format!("{id}.json"));
        if path.is_file() {
            return read_json_record_exact(&path, "idea", id, |r: &IdeaRecord| r.id.as_str());
        }
        for idea in self.idea_list()? {
            if idea.former_ids.iter().any(|f| f == id) {
                return Ok(idea);
            }
        }
        Err(CoreError::NotFound {
            detail: format!("idea {id:?} not found"),
        })
    }

    fn require_defect_exists_unlocked(&self, defect_id: &str) -> Result<(), CoreError> {
        let trimmed = defect_id.trim();
        validate_safe_id("from_defect", trimmed)?;
        if trimmed.starts_with("BUG-") {
            let bug_path = self.store.ro_dir().join("bugs").join(format!("{trimmed}.json"));
            let _bug: BugRecord =
                read_json_record_exact(&bug_path, "bug", trimmed, |b: &BugRecord| b.id.as_str())?;
            return Ok(());
        }
        let beh_path = self
            .store
            .ro_dir()
            .join("behaviors")
            .join(format!("{trimmed}.json"));
        if !beh_path.is_file() {
            return Err(CoreError::NotFound {
                detail: format!("defect reference {trimmed:?} not found in behaviors or bugs"),
            });
        }
        let beh = self.store.read_behavior(trimmed)?;
        if beh.status == BehaviorStatus::Retired {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("behavior {trimmed:?} is retired and cannot root a defect goal"),
            });
        }
        Ok(())
    }

    fn resolve_confirmed_outcomes_from_line(
        &self,
        outcome_line: &str,
    ) -> Result<Vec<OutcomeRecord>, CoreError> {
        let trimmed = outcome_line.trim();
        if trimmed.is_empty() {
            return Err(CoreError::InvalidStateTransition {
                detail: "slice Outcome: line is empty".to_string(),
            });
        }
        let extracted = extract_outcome_ids_from_text(trimmed);
        let mut records = Vec::new();
        if !extracted.is_empty() {
            for oid in extracted {
                let path = self.store.ro_dir().join("outcomes").join(format!("{oid}.json"));
                if !path.is_file() {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!("target outcome {oid:?} does not exist or is not confirmed"),
                    });
                }
                let rec: OutcomeRecord =
                    read_json_record_exact(&path, "outcome", &oid, |r: &OutcomeRecord| {
                        r.id.as_str()
                    })?;
                if rec.status != LifecycleStatus::Confirmed {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "target outcome {oid:?} is {:?}; only confirmed outcomes can be emitted",
                            rec.status
                        ),
                    });
                }
                records.push(rec);
            }
            return Ok(records);
        }
        // Fallback: match exact outcome statement against confirmed outcomes.
        let all: Vec<OutcomeRecord> = read_json_dir(&self.store.ro_dir().join("outcomes"))?;
        if let Some(found) = all
            .into_iter()
            .find(|o| o.statement.trim() == trimmed && o.status == LifecycleStatus::Confirmed)
        {
            return Ok(vec![found]);
        }
        Err(CoreError::InvalidStateTransition {
            detail: format!(
                "no confirmed outcome matched Outcome: {trimmed:?}; reference a confirmed (O-*) ID"
            ),
        })
    }

    fn resolve_slice_constraints(
        &self,
        plan: &PlanRecord,
        fragments: &[String],
    ) -> Result<Vec<String>, CoreError> {
        if fragments.is_empty() {
            return Ok(Vec::new());
        }
        let Some(idea_id) = plan.idea_id.as_deref() else {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "plan {:?} has Constraint: lines but no linked idea to match them against",
                    plan.id
                ),
            });
        };
        let idea = self.read_idea_by_id_or_alias_unlocked(idea_id)?;
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();
        for frag in fragments {
            let trimmed = frag.trim();
            if trimmed.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "empty Constraint: fragment in plan markdown".to_string(),
                });
            }
            let matched: Vec<&String> = idea
                .constraints
                .iter()
                .filter(|c| c.contains(trimmed))
                .collect();
            if matched.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "Constraint: {trimmed:?} in plan {:?} matched no constraint on idea {:?}",
                        plan.id, idea.id
                    ),
                });
            }
            if matched.len() > 1 {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "Constraint: {trimmed:?} in plan {:?} ambiguously matched {} constraints on idea {:?}",
                        plan.id,
                        matched.len(),
                        idea.id
                    ),
                });
            }
            if seen.insert(matched[0].clone()) {
                out.push(matched[0].clone());
            }
        }
        Ok(out)
    }

    fn validate_plan_preserves_not_retired(&self, preserves: &[String]) -> Result<(), CoreError> {
        for bid in preserves {
            validate_safe_id("preserved behavior_id", bid)?;
            let path = self.store.ro_dir().join("behaviors").join(format!("{bid}.json"));
            if path.is_file() {
                let beh = self.store.read_behavior(bid)?;
                if beh.status == BehaviorStatus::Retired {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "plan preserves retired behavior {bid:?}; remove it or retire-clear first"
                        ),
                    });
                }
            }
        }
        Ok(())
    }

    fn mint_unique_goal_id(&self, base_slug: &str) -> String {
        let base = if base_slug.starts_with("GOAL-") {
            base_slug.to_string()
        } else {
            format!("GOAL-{base_slug}")
        };
        let goals_dir = self.store.ro_dir().join("goals");
        if !goals_dir.join(&base).exists() {
            return base;
        }
        for n in 2..=10000 {
            let candidate = format!("{base}-{n}");
            if !goals_dir.join(&candidate).exists() {
                return candidate;
            }
        }
        format!("{base}-next")
    }

    // -----------------------------------------------------------------------
    // Idea lifecycle (SC-0001)
    // -----------------------------------------------------------------------

    pub fn idea_show(&self, id: &str) -> Result<IdeaRecord, CoreError> {
        self.read_idea_by_id_or_alias_unlocked(id)
    }

    pub fn validate_idea_refine_input(input: &IdeaRefineInput) -> Result<(), CoreError> {
        for raw in &input.assumptions {
            let parts = parse_pipe_fields(raw, 2);
            let stmt = parts.first().copied().unwrap_or("");
            if stmt.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--assumption requires non-empty 'statement|assessment'".to_string(),
                });
            }
            if let Some(a) = parts.get(1).copied().filter(|s| !s.is_empty()) {
                let _ = EvaluationAssessment::parse(a)?;
            }
        }
        for q in &input.questions {
            if q.trim().is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--question must not be empty".to_string(),
                });
            }
        }
        for raw in &input.answers {
            let parts = parse_pipe_fields(raw, 2);
            let qid = parts.first().copied().unwrap_or("");
            let ans = parts.get(1).copied().unwrap_or("");
            if qid.is_empty() || ans.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--answer requires 'Q-NNNN|answer text'".to_string(),
                });
            }
        }
        for c in &input.constraints {
            if c.trim().is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--constraint must not be empty".to_string(),
                });
            }
        }
        for raw in &input.options {
            let parts = parse_pipe_fields(raw, 2);
            let title = parts.first().copied().unwrap_or("");
            if title.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--option requires non-empty 'title|description'".to_string(),
                });
            }
        }
        for o in &input.outcomes {
            if o.trim().is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--outcome must not be empty".to_string(),
                });
            }
        }
        for oid in &input.outcome_ids {
            validate_safe_id("outcome_id", oid.trim())?;
        }
        if let Some(t) = &input.title {
            if t.trim().is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--title must not be empty".to_string(),
                });
            }
        }
        if let Some(n) = &input.need {
            if n.trim().is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--need must not be empty".to_string(),
                });
            }
        }
        Ok(())
    }

    pub fn idea_refine(
        &self,
        id: &str,
        input: IdeaRefineInput,
    ) -> Result<IdeaRecord, CoreError> {
        validate_safe_id("idea_id", id)?;
        // Validate input syntax fail-closed before acquiring lock.
        Self::validate_idea_refine_input(&input)?;
        let mut parsed_assumptions = Vec::new();
        for raw in &input.assumptions {
            let parts = parse_pipe_fields(raw, 2);
            let stmt = parts.first().copied().unwrap_or("");
            let assess = match parts.get(1).copied() {
                None | Some("") => EvaluationAssessment::Uncertain,
                Some(a) => EvaluationAssessment::parse(a)?,
            };
            parsed_assumptions.push((stmt.to_string(), assess));
        }
        let mut parsed_answers = Vec::new();
        for raw in &input.answers {
            let parts = parse_pipe_fields(raw, 2);
            let qid = parts.first().copied().unwrap_or("");
            let ans = parts.get(1).copied().unwrap_or("");
            parsed_answers.push((qid.to_string(), ans.to_string()));
        }
        let mut parsed_options = Vec::new();
        for raw in &input.options {
            let parts = parse_pipe_fields(raw, 2);
            let title = parts.first().copied().unwrap_or("");
            let desc = parts.get(1).copied().filter(|d| !d.is_empty()).unwrap_or(title);
            parsed_options.push((title.to_string(), desc.to_string()));
        }

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_idea_by_id_or_alias_unlocked(id)?;
        if rec.status != IdeaStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "idea {:?} is {:?}; only active ideas can be refined",
                    rec.id, rec.status
                ),
            });
        }
        // Validate referenced outcome IDs and question IDs before mutating.
        for oid in &input.outcome_ids {
            let oid = oid.trim();
            let path = self.store.ro_dir().join("outcomes").join(format!("{oid}.json"));
            if !path.is_file() {
                return Err(CoreError::NotFound {
                    detail: format!("outcome {oid:?} not found"),
                });
            }
        }
        for (qid, _) in &parsed_answers {
            if !rec.open_questions.iter().any(|q| &q.id == qid) {
                return Err(CoreError::NotFound {
                    detail: format!("question {qid:?} not found on idea {:?}", rec.id),
                });
            }
        }

        let mut changed = false;
        let mut material_change = false;

        if let Some(t) = input.title {
            let trimmed = t.trim().to_string();
            if rec.title != trimmed {
                rec.title = trimmed;
                changed = true;
            }
        }
        if let Some(n) = input.need {
            let trimmed = n.trim().to_string();
            rec.need = trimmed;
            changed = true;
            material_change = true;
        }
        if let Some(d) = input.description {
            rec.description = d.trim().to_string();
            changed = true;
        }
        for (stmt, assess) in parsed_assumptions {
            let existing: Vec<String> = rec.assumptions.iter().map(|a| a.id.clone()).collect();
            let refs: Vec<&str> = existing.iter().map(String::as_str).collect();
            let aid = rec.next_seq_id("ASM", &refs);
            rec.assumptions.push(IdeaAssumption {
                id: aid,
                statement: stmt,
                assessment: assess,
            });
            changed = true;
            material_change = true;
        }
        for q in input.questions {
            let existing: Vec<String> = rec.open_questions.iter().map(|x| x.id.clone()).collect();
            let refs: Vec<&str> = existing.iter().map(String::as_str).collect();
            let qid = rec.next_seq_id("Q", &refs);
            rec.open_questions.push(IdeaQuestion {
                id: qid,
                question: q.trim().to_string(),
                status: IdeaQuestionStatus::Open,
                answer: None,
            });
            changed = true;
            material_change = true;
        }
        for (qid, ans) in parsed_answers {
            if let Some(q) = rec.open_questions.iter_mut().find(|q| q.id == qid) {
                q.status = IdeaQuestionStatus::Answered;
                q.answer = Some(ans);
                changed = true;
            }
        }
        if input.clear_constraints {
            let next_c: Vec<String> = input
                .constraints
                .iter()
                .map(|c| c.trim().to_string())
                .collect();
            if rec.constraints != next_c {
                rec.constraints = next_c;
                changed = true;
                material_change = true;
            }
        } else {
            for c in input.constraints {
                rec.constraints.push(c.trim().to_string());
                changed = true;
                material_change = true;
            }
        }
        for (title, desc) in parsed_options {
            let existing: Vec<String> = rec.solution_options.iter().map(|o| o.id.clone()).collect();
            let refs: Vec<&str> = existing.iter().map(String::as_str).collect();
            let oid = rec.next_seq_id("OPT", &refs);
            rec.solution_options.push(IdeaOption {
                id: oid,
                title,
                description: desc,
            });
            changed = true;
            material_change = true;
        }
        if input.clear_outcomes {
            let next_o: Vec<String> = input
                .outcomes
                .iter()
                .map(|o| o.trim().to_string())
                .collect();
            if rec.desired_outcomes != next_o {
                rec.desired_outcomes = next_o;
                changed = true;
                material_change = true;
            }
        } else {
            for o in input.outcomes {
                rec.desired_outcomes.push(o.trim().to_string());
                changed = true;
                material_change = true;
            }
        }
        for oid in input.outcome_ids {
            let oid = oid.trim().to_string();
            if !rec.outcome_ids.contains(&oid) {
                rec.outcome_ids.push(oid);
                changed = true;
                material_change = true;
            }
        }
        for tag in input.tags {
            let trimmed = tag.trim().to_string();
            if trimmed.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--tag must not be empty".to_string(),
                });
            }
            if !rec.tags.contains(&trimmed) {
                rec.tags.push(trimmed);
                changed = true;
            }
        }

        if !changed {
            return Err(CoreError::InvalidArgument {
                detail: "idea refine requires at least one change".to_string(),
            });
        }
        if material_change {
            rec.revision = rec.revision.saturating_add(1);
        }
        rec.updated_at = now_iso8601(self.clock);
        let path = self.store.ro_dir().join("ideas").join(format!("{}.json", rec.id));
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn idea_evaluate(
        &self,
        id: &str,
        input: IdeaEvaluateInput,
    ) -> Result<(IdeaRecord, IdeaEvaluation), CoreError> {
        validate_safe_id("idea_id", id)?;
        let focus = input.focus.trim();
        let recommendation = input.recommendation.trim();
        let summary = input.summary.trim();
        if focus.is_empty() || recommendation.is_empty() || summary.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "idea evaluate requires non-empty --focus, --recommendation, and --summary"
                    .to_string(),
            });
        }
        if input.dimensions.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "idea evaluate requires at least one --dimension '<name>|<supported|uncertain|contradicted>|<rationale>'"
                    .to_string(),
            });
        }
        let mut dimensions = Vec::with_capacity(input.dimensions.len());
        for raw in &input.dimensions {
            let parts: Vec<&str> = raw.splitn(3, '|').collect();
            if parts.len() != 3 {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "invalid --dimension {raw:?}; expected '<name>|<supported|uncertain|contradicted>|<rationale>'"
                    ),
                });
            }
            let name = parts[0].trim();
            let assess_raw = parts[1].trim();
            let rationale = parts[2].trim();
            if name.is_empty() || assess_raw.is_empty() || rationale.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "invalid --dimension {raw:?}; name, assessment, and rationale must be non-empty"
                    ),
                });
            }
            let assessment = EvaluationAssessment::parse(assess_raw)?;
            dimensions.push(EvaluationDimension {
                name: name.to_string(),
                assessment,
                rationale: rationale.to_string(),
            });
        }
        for q in &input.questions {
            if q.trim().is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: "--question must not be empty".to_string(),
                });
            }
        }

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_idea_by_id_or_alias_unlocked(id)?;
        if rec.status != IdeaStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "idea {:?} is {:?}; only active ideas can be evaluated",
                    rec.id, rec.status
                ),
            });
        }
        for q in &input.questions {
            let existing: Vec<String> = rec.open_questions.iter().map(|x| x.id.clone()).collect();
            let refs: Vec<&str> = existing.iter().map(String::as_str).collect();
            let qid = rec.next_seq_id("Q", &refs);
            rec.open_questions.push(IdeaQuestion {
                id: qid,
                question: q.trim().to_string(),
                status: IdeaQuestionStatus::Open,
                answer: None,
            });
        }
        let existing_evals: Vec<String> = rec.evaluations.iter().map(|e| e.id.clone()).collect();
        let eval_refs: Vec<&str> = existing_evals.iter().map(String::as_str).collect();
        let eval_id = rec.next_seq_id("EVAL", &eval_refs);
        rec.revision = rec.revision.saturating_add(1);
        let now = now_iso8601(self.clock);
        let eval = IdeaEvaluation {
            id: eval_id,
            idea_revision: rec.revision,
            focus: focus.to_string(),
            dimensions,
            recommendation: recommendation.to_string(),
            summary: summary.to_string(),
            conducted_at: now.clone(),
        };
        rec.evaluations.push(eval.clone());
        rec.updated_at = now;
        let path = self.store.ro_dir().join("ideas").join(format!("{}.json", rec.id));
        atomic_write_json(&path, &rec)?;
        Ok((rec, eval))
    }

    pub fn idea_rename(&self, id: &str, new_id: &str) -> Result<IdeaRecord, CoreError> {
        validate_safe_id("idea_id", id)?;
        validate_safe_id("new_idea_id", new_id)?;
        if id == new_id {
            return Err(CoreError::InvalidArgument {
                detail: format!("idea {id:?} already has identifier {new_id:?}"),
            });
        }
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let old_path = self.store.ro_dir().join("ideas").join(format!("{id}.json"));
        let mut rec: IdeaRecord =
            read_json_record_exact(&old_path, "idea", id, |r: &IdeaRecord| r.id.as_str())?;
        if rec.status != IdeaStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "idea {id:?} is {:?}; only active ideas can be renamed",
                    rec.status
                ),
            });
        }
        if !rec.plan_ids.is_empty() || !rec.goal_ids.is_empty() {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "idea {id:?} already has linked plans or goals and cannot be renamed"
                ),
            });
        }
        for plan in self.plan_list()? {
            if plan.idea_id.as_deref() == Some(id) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "idea {id:?} is referenced by plan {:?} and cannot be renamed",
                        plan.id
                    ),
                });
            }
        }
        let new_path = self.store.ro_dir().join("ideas").join(format!("{new_id}.json"));
        ensure_json_record_absent(&new_path, "idea", new_id)?;
        for other in self.idea_list()? {
            if other.id != id && other.former_ids.iter().any(|f| f == new_id) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "idea identifier {new_id:?} is already reserved as a former ID of {:?}",
                        other.id
                    ),
                });
            }
        }

        rec.former_ids.retain(|f| f != new_id);
        rec.former_ids.push(id.to_string());
        rec.id = new_id.to_string();
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&new_path, &rec)?;
        fs::remove_file(&old_path)?;
        Ok(rec)
    }

    pub fn idea_park(&self, id: &str, why: Option<&str>) -> Result<IdeaRecord, CoreError> {
        validate_safe_id("idea_id", id)?;
        let reason = match why {
            Some(raw) => Some(require_non_empty_reason("idea park --why", raw)?),
            None => None,
        };
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_idea_by_id_or_alias_unlocked(id)?;
        if rec.status != IdeaStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot park idea {:?} from status {:?}; expected active",
                    rec.id, rec.status
                ),
            });
        }
        let now = now_iso8601(self.clock);
        rec.status = IdeaStatus::Parked;
        rec.park_reason = reason;
        rec.updated_at = now.clone();
        let idea_path = self.store.ro_dir().join("ideas").join(format!("{}.json", rec.id));
        atomic_write_json(&idea_path, &rec)?;

        // Mark linked unclosed plans' disposition: parked.
        let linked_plan_ids: BTreeSet<String> = rec.plan_ids.iter().cloned().collect();
        for mut plan in self.plan_list()? {
            let is_linked = plan.idea_id.as_deref() == Some(rec.id.as_str())
                || linked_plan_ids.contains(&plan.id);
            if !is_linked
                || plan.status == PlanStatus::Closed
                || plan.disposition == Some(PlanDisposition::Dropped)
            {
                continue;
            }
            plan.disposition = Some(PlanDisposition::Parked);
            plan.updated_at = now.clone();
            if let Some(md) = self.store.read_plan_markdown(&plan.id)? {
                let updated_md = upsert_header_callout(&md, "Disposition", "parked");
                self.store.write_plan_markdown_locked(&plan.id, &updated_md)?;
            }
            let plan_path = self.store.plan_json_path(&plan.id)?;
            atomic_write_json(&plan_path, &plan)?;
        }
        Ok(rec)
    }

    pub fn idea_reopen(&self, id: &str, why: Option<&str>) -> Result<IdeaRecord, CoreError> {
        validate_safe_id("idea_id", id)?;
        let reason = match why {
            Some(raw) => Some(require_non_empty_reason("idea reopen --why", raw)?),
            None => None,
        };
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_idea_by_id_or_alias_unlocked(id)?;
        if !matches!(rec.status, IdeaStatus::Parked | IdeaStatus::Discarded) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot reopen idea {:?} from status {:?}; expected parked or discarded",
                    rec.id, rec.status
                ),
            });
        }
        let now = now_iso8601(self.clock);
        rec.status = IdeaStatus::Active;
        rec.reopen_reason = reason;
        rec.updated_at = now.clone();
        let idea_path = self.store.ro_dir().join("ideas").join(format!("{}.json", rec.id));
        atomic_write_json(&idea_path, &rec)?;

        // Restore any linked parked plans back to active disposition.
        let linked_plan_ids: BTreeSet<String> = rec.plan_ids.iter().cloned().collect();
        for mut plan in self.plan_list()? {
            let is_linked = plan.idea_id.as_deref() == Some(rec.id.as_str())
                || linked_plan_ids.contains(&plan.id);
            if !is_linked
                || plan.status == PlanStatus::Closed
                || plan.disposition != Some(PlanDisposition::Parked)
            {
                continue;
            }
            plan.disposition = None;
            plan.updated_at = now.clone();
            if let Some(md) = self.store.read_plan_markdown(&plan.id)? {
                let updated_md = remove_header_callout(&md, "Disposition");
                self.store.write_plan_markdown_locked(&plan.id, &updated_md)?;
            }
            let plan_path = self.store.plan_json_path(&plan.id)?;
            atomic_write_json(&plan_path, &plan)?;
        }
        Ok(rec)
    }

    pub fn idea_discard(&self, id: &str, why: &str) -> Result<IdeaRecord, CoreError> {
        validate_safe_id("idea_id", id)?;
        let reason = require_non_empty_reason("idea discard --why", why)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec = self.read_idea_by_id_or_alias_unlocked(id)?;
        if !matches!(rec.status, IdeaStatus::Active | IdeaStatus::Parked) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot discard idea {:?} from status {:?}; expected active or parked",
                    rec.id, rec.status
                ),
            });
        }

        // Refuse if any linked goal (direct or via linked plan) is in-flight.
        let mut linked_goals: BTreeSet<String> = rec.goal_ids.iter().cloned().collect();
        let linked_plan_ids: BTreeSet<String> = rec.plan_ids.iter().cloned().collect();
        for plan in self.plan_list()? {
            let is_linked = plan.idea_id.as_deref() == Some(rec.id.as_str())
                || linked_plan_ids.contains(&plan.id);
            if !is_linked {
                continue;
            }
            if let Some(gid) = &plan.goal_id {
                linked_goals.insert(gid.clone());
            }
            for entry in plan.slices.values() {
                if let Some(gid) = &entry.goal_id {
                    linked_goals.insert(gid.clone());
                }
            }
        }
        for gid in &linked_goals {
            if let Ok(goal) = self.store.read_goal(gid) {
                if is_in_flight(goal.status) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "cannot discard idea {:?} while linked goal {gid:?} is in flight ({:?})",
                            rec.id, goal.status
                        ),
                    });
                }
            }
        }

        rec.status = IdeaStatus::Discarded;
        rec.discard_reason = Some(reason);
        rec.updated_at = now_iso8601(self.clock);
        let idea_path = self.store.ro_dir().join("ideas").join(format!("{}.json", rec.id));
        atomic_write_json(&idea_path, &rec)?;
        Ok(rec)
    }

    pub fn idea_to_plan(
        &self,
        id: &str,
        slug: Option<&str>,
        explicit_plan_id: Option<&str>,
        title: Option<&str>,
    ) -> Result<(IdeaRecord, PlanRecord), CoreError> {
        validate_safe_id("idea_id", id)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut idea = self.read_idea_by_id_or_alias_unlocked(id)?;
        if idea.status != IdeaStatus::Active {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "idea {:?} is {:?}; only active ideas can peel a plan",
                    idea.id, idea.status
                ),
            });
        }
        let now = now_iso8601(self.clock);
        let ym = year_month_from_iso(&now);

        let plan_id = if let Some(pid) = explicit_plan_id {
            validate_safe_id("plan_id", pid)?;
            pid.to_string()
        } else {
            let base_slug = if let Some(s) = slug {
                let s = slugify_token(s);
                if s.is_empty() {
                    return Err(CoreError::InvalidArgument {
                        detail: "--slug must contain alphanumeric characters".to_string(),
                    });
                }
                s
            } else {
                let s = slugify_token(&idea.title);
                if s.is_empty() {
                    slugify_token(&idea.id)
                } else {
                    s
                }
            };
            let base = format!("{ym}-{base_slug}");
            let mut candidate = base.clone();
            let mut n = 2u32;
            while self.store.plan_json_path(&candidate)?.exists() {
                candidate = format!("{base}-{n}");
                n += 1;
            }
            candidate
        };

        let plan_title = title
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .unwrap_or(&idea.title)
            .to_string();
        let summary = if !idea.need.trim().is_empty() {
            idea.need.clone()
        } else {
            idea.description.clone()
        };

        let plan = self.create_paired_plan_locked(
            PlanCreateInput {
                id: plan_id.clone(),
                title: plan_title,
                idea_id: Some(idea.id.clone()),
                resolves: Vec::new(),
                summary,
            },
            &now,
        )?;

        if !idea.plan_ids.contains(&plan.id) {
            idea.plan_ids.push(plan.id.clone());
        }
        idea.updated_at = now;
        let idea_path = self.store.ro_dir().join("ideas").join(format!("{}.json", idea.id));
        atomic_write_json(&idea_path, &idea)?;
        Ok((idea, plan))
    }

    pub fn idea_to_goal(
        &self,
        id: &str,
        input: IdeaToGoalInput,
    ) -> Result<(IdeaRecord, GoalView), CoreError> {
        validate_safe_id("idea_id", id)?;
        let from_defect = input.from_defect.trim();
        if from_defect.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "idea to-goal/promote requires --from-defect <B-ID|BUG-ID>".to_string(),
            });
        }
        let outcome_id = input.outcome_id.trim();
        if outcome_id.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "idea to-goal/promote requires --outcome <O-ID>".to_string(),
            });
        }
        let title = input.title.trim();
        if title.is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "idea to-goal/promote requires non-empty --title".to_string(),
            });
        }
        if input.criteria.is_empty() || input.criteria.iter().any(|c| c.trim().is_empty()) {
            return Err(CoreError::InvalidArgument {
                detail: "idea to-goal/promote requires at least one non-empty --criterion"
                    .to_string(),
            });
        }

        let _create_lock = self.acquire_goals_create_lock()?;
        // Pre-validate idea status, defect target, and confirmed outcome under `.store.lock`.
        let idea_canonical_id = {
            let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            let idea = self.read_idea_by_id_or_alias_unlocked(id)?;
            if idea.status != IdeaStatus::Active {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "idea {:?} is {:?}; only active ideas can promote to a goal",
                        idea.id, idea.status
                    ),
                });
            }
            self.require_defect_exists_unlocked(from_defect)?;
            let out_path = self
                .store
                .ro_dir()
                .join("outcomes")
                .join(format!("{outcome_id}.json"));
            if !out_path.is_file() {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "outcome {outcome_id:?} does not exist or is not confirmed"
                    ),
                });
            }
            let out_rec: OutcomeRecord =
                read_json_record_exact(&out_path, "outcome", outcome_id, |r: &OutcomeRecord| {
                    r.id.as_str()
                })?;
            if out_rec.status != LifecycleStatus::Confirmed {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "outcome {outcome_id:?} is {:?}; only confirmed outcomes can be used",
                        out_rec.status
                    ),
                });
            }
            idea.id
        };

        let now = now_iso8601(self.clock);
        let ym = year_month_from_iso(&now);
        let goal_id = match input.goal_id {
            Some(gid) => {
                validate_safe_id("goal_id", &gid)?;
                gid
            }
            None => {
                let slug = slugify_token(title);
                self.mint_unique_goal_id(&format!("{ym}-{slug}"))
            }
        };

        let mut view = self.create_goal_unlocked_with_create_lock(
            CreateGoalInput {
                goal_id: goal_id.clone(),
                title: title.to_string(),
                outcome_id: outcome_id.to_string(),
                provenance: GoalProvenance {
                    kind: GoalProvenanceKind::TrackedUnplanned,
                    deliverable_ref: None,
                    tracker_ref: Some(format!("{idea_canonical_id}:{from_defect}")),
                    accountable_owner: input.actor.clone(),
                    break_glass_reason: None,
                    reconciliation_ref: Some(idea_canonical_id.clone()),
                },
                handoff: None,
                criteria: input
                    .criteria
                    .iter()
                    .map(|c| c.trim().to_string())
                    .collect(),
                constraints: Vec::new(),
                actor: input.actor.clone(),
            },
            Vec::new(),
            Vec::new(),
            Vec::new(),
            Some(idea_canonical_id.clone()),
            None,
            None,
            Some(from_defect.to_string()),
        )?;

        // Update idea.goal_ids while keeping idea Active.
        let updated_idea = {
            let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            let mut idea = self.read_idea_by_id_or_alias_unlocked(&idea_canonical_id)?;
            if !idea.goal_ids.contains(&view.goal.goal_id) {
                idea.goal_ids.push(view.goal.goal_id.clone());
            }
            idea.updated_at = now_iso8601(self.clock);
            let idea_path = self
                .store
                .ro_dir()
                .join("ideas")
                .join(format!("{}.json", idea.id));
            atomic_write_json(&idea_path, &idea)?;
            idea
        };
        // Ensure migrated_from_gdd is explicitly false.
        view.detail.migrated_from_gdd = false;
        Ok((updated_idea, view))
    }

    // -----------------------------------------------------------------------
    // Three-level Plan lifecycle (SC-0002)
    // -----------------------------------------------------------------------

    fn create_paired_plan_locked(
        &self,
        input: PlanCreateInput,
        now: &str,
    ) -> Result<PlanRecord, CoreError> {
        validate_safe_id("plan_id", &input.id)?;
        if input.title.trim().is_empty() {
            return Err(CoreError::InvalidArgument {
                detail: "plan title must not be empty".to_string(),
            });
        }
        let json_path = self.store.plan_json_path(&input.id)?;
        ensure_json_record_absent(&json_path, "plan", &input.id)?;

        for defect in &input.resolves {
            self.require_defect_exists_unlocked(defect)?;
        }

        let md = render_plan_scaffold(
            input.title.trim(),
            input.idea_id.as_deref(),
            &input.resolves,
            &input.summary,
        );
        let parsed = parse_plan_markdown(&md)?;
        let digest = plan_approval_digest_v1(&parsed);

        let rec = PlanRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            id: input.id.clone(),
            title: input.title.trim().to_string(),
            idea_id: input.idea_id,
            status: PlanStatus::Draft,
            summary: input.summary,
            markdown_path: Some(format!(".ro/plans/{}.md", input.id)),
            resolves: input.resolves,
            preserves: Vec::new(),
            retires: Vec::new(),
            disposition: None,
            drop_reason: None,
            v1_digest: Some(digest),
            approved_v1_digest: None,
            approved_by: None,
            approval_receipt_id: None,
            approved_at: None,
            slices: BTreeMap::new(),
            goal_id: None,
            legacy_ready_grants: Vec::new(),
            created_at: now.to_string(),
            updated_at: now.to_string(),
        };
        rec.validate()?;
        self.store.write_plan_markdown_locked(&rec.id, &md)?;
        atomic_write_json(&json_path, &rec)?;
        Ok(rec)
    }

    pub fn plan_create_paired(&self, input: PlanCreateInput) -> Result<PlanRecord, CoreError> {
        let now = now_iso8601(self.clock);
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let linked_idea = if let Some(iid) = &input.idea_id {
            Some(self.read_idea_by_id_or_alias_unlocked(iid)?)
        } else {
            None
        };
        let plan = self.create_paired_plan_locked(input, &now)?;
        if let Some(mut idea) = linked_idea {
            if !idea.plan_ids.contains(&plan.id) {
                idea.plan_ids.push(plan.id.clone());
                idea.updated_at = now;
                let idea_path = self
                    .store
                    .ro_dir()
                    .join("ideas")
                    .join(format!("{}.json", idea.id));
                atomic_write_json(&idea_path, &idea)?;
            }
        }
        Ok(plan)
    }

    pub fn plan_show(&self, id: &str) -> Result<(PlanRecord, Option<String>, String), CoreError> {
        validate_safe_id("plan_id", id)?;
        let path = self.store.plan_json_path(id)?;
        let rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        let live_digest = match self.store.read_plan_markdown(id)? {
            Some(md) => {
                let parsed = parse_plan_markdown(&md)?;
                Some(plan_approval_digest_v1(&parsed))
            }
            None => None,
        };
        let approval_state = if rec.status != PlanStatus::Approved || rec.approved_v1_digest.is_none()
        {
            "none".to_string()
        } else if let Some(live) = &live_digest {
            let parsed = parse_plan_markdown(&self.store.read_plan_markdown(id)?.unwrap())?;
            if rec.approved_v1_digest.as_deref() == Some(live.as_str())
                && headers_match_metadata(&parsed, &rec)
            {
                "current".to_string()
            } else {
                "stale".to_string()
            }
        } else {
            "current".to_string()
        };
        Ok((rec, live_digest, approval_state))
    }

    pub fn plan_specify(
        &self,
        id: &str,
        preserves: Vec<String>,
        retires: Vec<String>,
    ) -> Result<PlanRecord, CoreError> {
        validate_safe_id("plan_id", id)?;
        let preserves = sorted_unique(preserves)?;
        let retires = sorted_unique(retires)?;
        ensure_disjoint_behavior_sets(&preserves, &retires)?;

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.plan_json_path(id)?;
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        if rec.status == PlanStatus::Closed || rec.disposition == Some(PlanDisposition::Dropped) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} is closed or dropped and cannot be specified"),
            });
        }
        let sets_changed = rec.preserves != preserves || rec.retires != retires;
        let invalidate_approval = rec.status == PlanStatus::Approved && sets_changed;
        let now = now_iso8601(self.clock);
        rec.preserves = preserves;
        rec.retires = retires;
        if invalidate_approval {
            rec.status = PlanStatus::Draft;
            rec.approved_v1_digest = None;
            rec.approved_by = None;
            rec.approval_receipt_id = None;
            rec.approved_at = None;
            for entry in rec.slices.values_mut() {
                if entry.state != PlanSliceState::Emitted {
                    entry.ready_v1_digest = None;
                    entry.ready_by = None;
                    entry.ready_receipt_id = None;
                    entry.ready_at = None;
                    entry.updated_at = Some(now.clone());
                }
            }
        }
        if let Some(md) = self.store.read_plan_markdown(id)? {
            let p_str = if rec.preserves.is_empty() {
                "—".to_string()
            } else {
                rec.preserves.join(", ")
            };
            let r_str = if rec.retires.is_empty() {
                "—".to_string()
            } else {
                rec.retires.join(", ")
            };
            let mut updated_md = upsert_header_callout(&md, "Preserves", &p_str);
            updated_md = upsert_header_callout(&updated_md, "Retires", &r_str);
            if invalidate_approval {
                updated_md = upsert_header_callout(&updated_md, "Status", "draft");
                updated_md = remove_header_callout(&updated_md, "Approved-By");
                updated_md = remove_header_callout(&updated_md, "Approved");
            }
            let parsed = parse_plan_markdown(&updated_md)?;
            rec.v1_digest = Some(plan_approval_digest_v1(&parsed));
            self.store.write_plan_markdown_locked(id, &updated_md)?;
        }
        rec.updated_at = now;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn plan_approve_with_reviewed(
        &self,
        id: &str,
        reviewed_digest: Option<&str>,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(PlanRecord, ApprovalReceipt), CoreError> {
        validate_safe_id("plan_id", id)?;
        let path = self.store.plan_json_path(id)?;
        let (pre_rec, pre_digest): (PlanRecord, Option<String>) = {
            let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            let rec: PlanRecord =
                read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
            if rec.status == PlanStatus::Closed || rec.disposition == Some(PlanDisposition::Dropped)
            {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} is closed or dropped and cannot be approved"),
                });
            }
            let md = self.store.read_plan_markdown(id)?;
            let digest = if let Some(md_text) = md {
                let parsed = parse_plan_markdown(&md_text)?;
                ensure_disjoint_behavior_sets(&parsed.preserves, &parsed.retires)?;
                if !headers_match_metadata(&parsed, &rec) {
                    return Err(CoreError::ApprovalStale {
                        detail: format!(
                            "plan {id:?} markdown > Preserves:/> Retires: headers drifted from metadata; run `ro plan specify`"
                        ),
                    });
                }
                let d = plan_approval_digest_v1(&parsed);
                if rec.status == PlanStatus::Approved
                    && rec.approved_v1_digest.as_deref() == Some(d.as_str())
                {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!("plan {id:?} is already approved for current digest {d}"),
                    });
                }
                if let Some(expected) = reviewed_digest {
                    if expected.trim() != d {
                        return Err(CoreError::ApprovalStale {
                            detail: format!(
                                "reviewed digest mismatch for plan {id:?}: expected {:?}, current {d:?}",
                                expected.trim()
                            ),
                        });
                    }
                }
                Some(d)
            } else {
                if rec.status != PlanStatus::Draft {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "plan {id:?} must be in draft status before approval (status={:?})",
                            rec.status
                        ),
                    });
                }
                if let Some(expected) = reviewed_digest {
                    if rec.v1_digest.as_deref() != Some(expected.trim()) {
                        return Err(CoreError::ApprovalStale {
                            detail: format!(
                                "reviewed digest mismatch for plan {id:?}: expected {:?}",
                                expected.trim()
                            ),
                        });
                    }
                }
                rec.v1_digest.clone()
            };
            (rec, digest)
        };

        let _ = pre_rec;
        let action_digest = match (reviewed_digest, &pre_digest) {
            (Some(_), Some(d)) => {
                let bound = format!("{id}:{d}");
                compute_action_digest("plan.approve", id, bound.as_bytes())
            }
            _ => compute_action_digest("plan.approve", id, id.as_bytes()),
        };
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
        if rec.status == PlanStatus::Closed || rec.disposition == Some(PlanDisposition::Dropped) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} is closed or dropped and cannot be approved"),
            });
        }
        let now = now_iso8601(self.clock);
        if let Some(md_text) = self.store.read_plan_markdown(id)? {
            let parsed = parse_plan_markdown(&md_text)?;
            ensure_disjoint_behavior_sets(&parsed.preserves, &parsed.retires)?;
            if !headers_match_metadata(&parsed, &rec) {
                return Err(CoreError::ApprovalStale {
                    detail: format!(
                        "plan {id:?} markdown headers drifted before approval commit"
                    ),
                });
            }
            let live = plan_approval_digest_v1(&parsed);
            if pre_digest.as_deref() != Some(live.as_str()) {
                return Err(CoreError::ApprovalStale {
                    detail: format!("plan {id:?} markdown changed during approval verification"),
                });
            }
            rec.v1_digest = Some(live.clone());
            rec.approved_v1_digest = Some(live.clone());
            let mut updated_md = upsert_header_callout(&md_text, "Status", "approved");
            updated_md = upsert_header_callout(&updated_md, "Approved-By", &receipt.approver_id);
            updated_md = upsert_header_callout(
                &updated_md,
                "Approved",
                &format!("{now} v1 {live}"),
            );
            self.store.write_plan_markdown_locked(id, &updated_md)?;
        } else if rec.status != PlanStatus::Draft {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "plan {id:?} must be in draft status before approval (status={:?})",
                    rec.status
                ),
            });
        }
        rec.status = PlanStatus::Approved;
        rec.approved_by = Some(receipt.approver_id.clone());
        rec.approval_receipt_id = Some(receipt.receipt_id.clone());
        rec.approved_at = Some(now.clone());
        rec.updated_at = now;
        atomic_write_json(&path, &rec)?;
        Ok((rec, receipt))
    }

    pub fn plan_ready(
        &self,
        id: &str,
        slice: u32,
        actor: &str,
        home_dir: &Path,
        approval: ApprovalSubmission,
    ) -> Result<(PlanRecord, ApprovalReceipt), CoreError> {
        validate_safe_id("plan_id", id)?;
        if slice == 0 {
            return Err(CoreError::InvalidArgument {
                detail: "slice number must be >= 1".to_string(),
            });
        }
        let path = self.store.plan_json_path(id)?;

        // Pre-validate approval, non-staleness, and slice existence BEFORE CON-01 proof.
        let live_digest = {
            let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            let rec: PlanRecord =
                read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
            if rec.status == PlanStatus::Closed || rec.disposition.is_some() {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} is closed, parked, or dropped"),
                });
            }
            if rec.status != PlanStatus::Approved || rec.approved_v1_digest.is_none() {
                return Err(CoreError::HumanApprovalRequired {
                    detail: format!("plan {id:?} must be approved before marking slice {slice} ready"),
                });
            }
            let md = self.store.read_plan_markdown(id)?.ok_or_else(|| {
                CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} has no paired markdown document"),
                }
            })?;
            let parsed = parse_plan_markdown(&md)?;
            if !headers_match_metadata(&parsed, &rec) {
                return Err(CoreError::ApprovalStale {
                    detail: format!("plan {id:?} markdown headers drifted from metadata"),
                });
            }
            let live = plan_approval_digest_v1(&parsed);
            if rec.approved_v1_digest.as_deref() != Some(live.as_str()) {
                return Err(CoreError::ApprovalStale {
                    detail: format!(
                        "plan {id:?} markdown changed after approval; re-approve before marking slice {slice} ready"
                    ),
                });
            }
            let acceptance = parse_acceptance_contracts(&parsed.sections.specifications);
            if !acceptance.problems.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "plan {id:?} ### Acceptance criteria is unreadable: {}",
                        acceptance.problems.join("; ")
                    ),
                });
            }
            if !acceptance.slices.contains_key(&slice) {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} has no slice {slice}"),
                });
            }
            if let Some(existing) = rec.slices.get(&slice) {
                if matches!(existing.state, PlanSliceState::Emitted | PlanSliceState::Dropped) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "plan {id:?} slice {slice} is {:?} and cannot be marked ready",
                            existing.state
                        ),
                    });
                }
            }
            live
        };

        let bound_payload = format!("{id}:{slice}:{live_digest}");
        let req = ApprovalRequest {
            actor: actor.to_string(),
            actor_role: None,
            required_approver_role: None,
            action_digest: compute_action_digest("plan.ready", id, bound_payload.as_bytes()),
            summary: format!("Mark plan {id} slice {slice} ready to emit"),
        };
        let receipt = self.verify_human_action(&req, home_dir, approval)?;

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        if rec.status != PlanStatus::Approved || rec.approved_v1_digest.is_none() {
            return Err(CoreError::HumanApprovalRequired {
                detail: format!("plan {id:?} is no longer approved"),
            });
        }
        let md = self.store.read_plan_markdown(id)?.ok_or_else(|| {
            CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} markdown missing"),
            }
        })?;
        let parsed = parse_plan_markdown(&md)?;
        let post_live = plan_approval_digest_v1(&parsed);
        if post_live != live_digest
            || rec.approved_v1_digest.as_deref() != Some(post_live.as_str())
            || !headers_match_metadata(&parsed, &rec)
        {
            return Err(CoreError::ApprovalStale {
                detail: format!("plan {id:?} markdown changed during ready verification"),
            });
        }
        let now = now_iso8601(self.clock);
        let entry = rec.slices.entry(slice).or_default();
        if matches!(entry.state, PlanSliceState::Emitted | PlanSliceState::Dropped) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} slice {slice} is {:?}", entry.state),
            });
        }
        entry.state = PlanSliceState::Unemitted;
        entry.ready_v1_digest = Some(post_live);
        entry.ready_by = Some(receipt.approver_id.clone());
        entry.ready_receipt_id = Some(receipt.receipt_id.clone());
        entry.ready_at = Some(now.clone());
        entry.updated_at = Some(now.clone());
        rec.updated_at = now;
        atomic_write_json(&path, &rec)?;
        Ok((rec, receipt))
    }

    pub fn plan_unready(&self, id: &str, slice: Option<u32>) -> Result<PlanRecord, CoreError> {
        validate_safe_id("plan_id", id)?;
        if let Some(0) = slice {
            return Err(CoreError::InvalidArgument {
                detail: "slice number must be >= 1".to_string(),
            });
        }
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.plan_json_path(id)?;
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        if rec.status == PlanStatus::Closed || rec.disposition == Some(PlanDisposition::Dropped) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} is closed or dropped"),
            });
        }
        let now = now_iso8601(self.clock);
        match slice {
            Some(n) => {
                if let Some(entry) = rec.slices.get_mut(&n) {
                    if entry.state == PlanSliceState::Emitted {
                        return Err(CoreError::InvalidStateTransition {
                            detail: format!("plan {id:?} slice {n} is already emitted"),
                        });
                    }
                    entry.ready_v1_digest = None;
                    entry.ready_by = None;
                    entry.ready_receipt_id = None;
                    entry.ready_at = None;
                    entry.updated_at = Some(now.clone());
                } else {
                    // Validate slice exists in markdown if present.
                    let exists_in_md = self
                        .store
                        .read_plan_markdown(id)?
                        .and_then(|md| parse_plan_markdown(&md).ok())
                        .is_some_and(|p| {
                            parse_acceptance_contracts(&p.sections.specifications)
                                .slices
                                .contains_key(&n)
                        });
                    if !exists_in_md {
                        return Err(CoreError::InvalidStateTransition {
                            detail: format!("plan {id:?} has no slice {n}"),
                        });
                    }
                }
            }
            None => {
                for entry in rec.slices.values_mut() {
                    if entry.state != PlanSliceState::Emitted {
                        entry.ready_v1_digest = None;
                        entry.ready_by = None;
                        entry.ready_receipt_id = None;
                        entry.ready_at = None;
                        entry.updated_at = Some(now.clone());
                    }
                }
            }
        }
        rec.updated_at = now;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn plan_slice_action(
        &self,
        id: &str,
        slice: u32,
        action: PlanSliceAction,
        why: Option<&str>,
    ) -> Result<PlanRecord, CoreError> {
        validate_safe_id("plan_id", id)?;
        if slice == 0 {
            return Err(CoreError::InvalidArgument {
                detail: "slice number must be >= 1".to_string(),
            });
        }
        let reason = match why {
            Some(raw) => Some(require_non_empty_reason("plan slice --why", raw)?),
            None => None,
        };
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.plan_json_path(id)?;
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        if rec.status == PlanStatus::Closed || rec.disposition.is_some() {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} is closed, parked, or dropped"),
            });
        }
        let md = self.store.read_plan_markdown(id)?.ok_or_else(|| {
            CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} has no paired markdown document"),
            }
        })?;
        let parsed = parse_plan_markdown(&md)?;
        let acceptance = parse_acceptance_contracts(&parsed.sections.specifications);
        if !acceptance.slices.contains_key(&slice) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} has no slice {slice}"),
            });
        }
        let now = now_iso8601(self.clock);
        let entry = rec.slices.entry(slice).or_default();
        if entry.state == PlanSliceState::Emitted {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} slice {slice} is already emitted"),
            });
        }
        match action {
            PlanSliceAction::Defer => {
                if entry.state == PlanSliceState::Dropped {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "plan {id:?} slice {slice} is dropped; undrop before deferring"
                        ),
                    });
                }
                entry.state = PlanSliceState::Deferred;
                entry.ready_v1_digest = None;
                entry.ready_by = None;
                entry.ready_receipt_id = None;
                entry.ready_at = None;
                entry.reason = reason;
            }
            PlanSliceAction::Drop => {
                if entry.state == PlanSliceState::Dropped {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!("plan {id:?} slice {slice} is already dropped"),
                    });
                }
                entry.state = PlanSliceState::Dropped;
                entry.ready_v1_digest = None;
                entry.ready_by = None;
                entry.ready_receipt_id = None;
                entry.ready_at = None;
                entry.reason = reason;
            }
            PlanSliceAction::Undrop => {
                if entry.state != PlanSliceState::Dropped {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "plan {id:?} slice {slice} is {:?}, not dropped",
                            entry.state
                        ),
                    });
                }
                entry.state = PlanSliceState::Unemitted;
                entry.ready_v1_digest = None;
                entry.ready_by = None;
                entry.ready_receipt_id = None;
                entry.ready_at = None;
                entry.reason = reason;
            }
        }
        entry.updated_at = Some(now.clone());
        rec.updated_at = now;
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn plan_emit(
        &self,
        id: &str,
        slice: Option<u32>,
        emit_all: bool,
        actor: &str,
    ) -> Result<PlanEmitResult, CoreError> {
        self.plan_emit_with_before_slice_hook(id, slice, emit_all, actor, |_| Ok(()))
    }

    fn plan_emit_with_before_slice_hook<F>(
        &self,
        id: &str,
        slice: Option<u32>,
        emit_all: bool,
        actor: &str,
        mut before_slice_create: F,
    ) -> Result<PlanEmitResult, CoreError>
    where
        F: FnMut(u32) -> Result<(), CoreError>,
    {
        validate_safe_id("plan_id", id)?;
        if slice.is_some() == emit_all {
            return Err(CoreError::InvalidArgument {
                detail: "plan emit requires exactly one of --slice <N> or --all".to_string(),
            });
        }
        if let Some(0) = slice {
            return Err(CoreError::InvalidArgument {
                detail: "slice number must be >= 1".to_string(),
            });
        }

        let _create_lock = self.acquire_goals_create_lock()?;
        let path = self.store.plan_json_path(id)?;

        // Phase 1: All-or-nothing validation under `.store.lock` BEFORE creating any goal.
        struct PreparedSliceEmit {
            slice: u32,
            goal_id: String,
            title: String,
            primary_outcome_id: String,
            primary_outcome_stmt: String,
            secondary_outcomes: Vec<String>,
            criteria: Vec<String>,
            constraints: Vec<String>,
            preserved_behaviors: Vec<String>,
            work_items: Vec<WorkItemRecord>,
            idea_id: Option<String>,
            from_defect: Option<String>,
        }

        let (prepared, plan_snapshot, phase1_digest) = {
            let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            let rec: PlanRecord =
                read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
            if rec.status == PlanStatus::Closed || rec.disposition.is_some() {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} is closed, parked, or dropped"),
                });
            }
            if rec.status != PlanStatus::Approved || rec.approved_v1_digest.is_none() {
                return Err(CoreError::HumanApprovalRequired {
                    detail: format!("plan {id:?} has no recorded approval"),
                });
            }
            let md = self.store.read_plan_markdown(id)?.ok_or_else(|| {
                CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} has no paired markdown document"),
                }
            })?;
            let parsed = parse_plan_markdown(&md)?;
            ensure_disjoint_behavior_sets(&parsed.preserves, &parsed.retires)?;
            if !headers_match_metadata(&parsed, &rec) {
                return Err(CoreError::ApprovalStale {
                    detail: format!("plan {id:?} markdown headers drifted from metadata"),
                });
            }
            let live_digest = plan_approval_digest_v1(&parsed);
            if rec.approved_v1_digest.as_deref() != Some(live_digest.as_str()) {
                return Err(CoreError::ApprovalStale {
                    detail: format!(
                        "plan {id:?} markdown changed after approval digest; re-approve and re-ready"
                    ),
                });
            }

            let acceptance = parse_acceptance_contracts(&parsed.sections.specifications);
            if !acceptance.problems.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "plan {id:?} ### Acceptance criteria is unreadable: {}",
                        acceptance.problems.join("; ")
                    ),
                });
            }
            if acceptance.is_stub || acceptance.slices.is_empty() {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} has no authored slices to emit"),
                });
            }
            let work_list = parse_work_list(&parsed.sections.specifications);
            if !work_list.problems.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "plan {id:?} ### Work is unreadable: {}",
                        work_list.problems.join("; ")
                    ),
                });
            }

            // Determine target slices.
            let target_slices: Vec<u32> = if let Some(n) = slice {
                if !acceptance.slices.contains_key(&n) {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!("plan {id:?} slice {n} is out of range"),
                    });
                }
                if let Some(ledger) = rec.slices.get(&n) {
                    match ledger.state {
                        PlanSliceState::Dropped => {
                            return Err(CoreError::InvalidStateTransition {
                                detail: format!("plan {id:?} slice {n} is dropped"),
                            });
                        }
                        PlanSliceState::Emitted => {
                            return Err(CoreError::InvalidStateTransition {
                                detail: format!(
                                    "plan {id:?} slice {n} is already emitted as {:?}",
                                    ledger.goal_id
                                ),
                            });
                        }
                        PlanSliceState::Deferred => {
                            return Err(CoreError::InvalidStateTransition {
                                detail: format!("plan {id:?} slice {n} is deferred"),
                            });
                        }
                        PlanSliceState::Unemitted => {}
                    }
                }
                vec![n]
            } else {
                // `--all`: every pending (non-dropped, non-deferred, unemitted) slice in order.
                acceptance
                    .slices
                    .keys()
                    .copied()
                    .filter(|n| {
                        rec.slices
                            .get(n)
                            .map(|e| e.state == PlanSliceState::Unemitted)
                            .unwrap_or(true)
                    })
                    .collect()
            };

            self.validate_plan_preserves_not_retired(&parsed.preserves)?;

            let now = now_iso8601(self.clock);
            let default_retry_limit = self.effective_default_retry_limit();
            let mut prepared = Vec::with_capacity(target_slices.len());
            let mut planned_goal_ids = BTreeSet::new();

            for n in target_slices {
                let ledger = rec.slices.get(&n);
                let Some(ready_digest) = ledger.and_then(|e| e.ready_v1_digest.as_deref()) else {
                    return Err(CoreError::HumanApprovalRequired {
                        detail: format!(
                            "plan {id:?} slice {n} has no recorded ready grant; run `ro plan ready --plan {id} --slice {n}`"
                        ),
                    });
                };
                if ready_digest != live_digest {
                    return Err(CoreError::ApprovalStale {
                        detail: format!(
                            "plan {id:?} slice {n} ready grant is stale for current markdown digest"
                        ),
                    });
                }

                let contract = acceptance.slices.get(&n).expect("slice verified present");
                if contract.criteria.is_empty() {
                    return Err(CoreError::InvalidArgument {
                        detail: format!("plan {id:?} slice {n} has no acceptance criteria"),
                    });
                }
                let outcome_line = contract.outcome.as_deref().ok_or_else(|| {
                    CoreError::InvalidStateTransition {
                        detail: format!("plan {id:?} slice {n} has no Outcome: line"),
                    }
                })?;
                let outcomes = self.resolve_confirmed_outcomes_from_line(outcome_line)?;
                let primary = &outcomes[0];
                let secondary: Vec<String> = outcomes[1..].iter().map(|o| o.id.clone()).collect();
                let constraints = self.resolve_slice_constraints(&rec, &contract.constraints)?;

                let mut work_items = Vec::new();
                for (w_idx, w) in work_list
                    .items
                    .iter()
                    .filter(|w| w.slice == Some(n))
                    .enumerate()
                {
                    work_items.push(WorkItemRecord {
                        id: format!("WORK-{:04}", w_idx + 1),
                        title: w.title.clone(),
                        kind: "engineering".to_string(),
                        capability: w.capability.clone(),
                        status: WorkItemStatus::Ready,
                        paths: w.paths.clone(),
                        changed_paths: Vec::new(),
                        claim: None,
                        block_reason: None,
                        fail_reason: None,
                        retry_count: 0,
                        retry_limit: default_retry_limit,
                        superseded_by: None,
                        created_at: now.clone(),
                        updated_at: now.clone(),
                    });
                }

                let plan_slug = slugify_token(&rec.id);
                let mut gid = self.mint_unique_goal_id(&format!("{plan_slug}-slice-{n}"));
                let mut suffix = 2u32;
                while planned_goal_ids.contains(&gid) {
                    gid = format!("GOAL-{plan_slug}-slice-{n}-{suffix}");
                    suffix += 1;
                }
                planned_goal_ids.insert(gid.clone());

                let goal_title = if rec.title.trim().is_empty() {
                    contract.label.clone()
                } else {
                    format!("{}: {}", rec.title, contract.label)
                };

                prepared.push(PreparedSliceEmit {
                    slice: n,
                    goal_id: gid,
                    title: goal_title,
                    primary_outcome_id: primary.id.clone(),
                    primary_outcome_stmt: primary.statement.clone(),
                    secondary_outcomes: secondary,
                    criteria: contract.criteria.clone(),
                    constraints,
                    preserved_behaviors: parsed.preserves.clone(),
                    work_items,
                    idea_id: rec.idea_id.clone(),
                    from_defect: rec.resolves.first().cloned(),
                });
            }

            (prepared, rec, live_digest)
        };

        // Phase 2: All validations passed; for each slice, revalidate approval/ready/digest
        // and persist the slice ledger + idea goal_ids atomically under `.goal.lock` -> `.store.lock`
        // so concurrent edits/unready are caught before goal creation and mid-loop failures never
        // lose already-created slice ledger records.
        let mut emitted_goals = Vec::with_capacity(prepared.len());
        let mut resolved_outcomes = Vec::with_capacity(prepared.len());
        let mut latest_plan = plan_snapshot.clone();

        for item in &prepared {
            before_slice_create(item.slice)?;
            let (view, updated_rec) = self.create_goal_with_store_locked_tx(
                CreateGoalInput {
                    goal_id: item.goal_id.clone(),
                    title: item.title.clone(),
                    outcome_id: item.primary_outcome_id.clone(),
                    provenance: GoalProvenance {
                        kind: GoalProvenanceKind::TrackedUnplanned,
                        deliverable_ref: None,
                        tracker_ref: Some(format!("{}#slice-{}", plan_snapshot.id, item.slice)),
                        accountable_owner: actor.to_string(),
                        break_glass_reason: None,
                        reconciliation_ref: item.idea_id.clone(),
                    },
                    handoff: None,
                    criteria: item.criteria.clone(),
                    constraints: item.constraints.clone(),
                    actor: actor.to_string(),
                },
                item.preserved_behaviors.clone(),
                item.secondary_outcomes.clone(),
                item.work_items.clone(),
                item.idea_id.clone(),
                Some(plan_snapshot.id.clone()),
                Some(item.slice),
                item.from_defect.clone(),
                || {
                    let rec: PlanRecord = read_json_record_exact(
                        &path,
                        "plan",
                        id,
                        |r: &PlanRecord| r.id.as_str(),
                    )?;
                    if rec.status == PlanStatus::Closed || rec.disposition.is_some() {
                        return Err(CoreError::InvalidStateTransition {
                            detail: format!("plan {id:?} is closed, parked, or dropped"),
                        });
                    }
                    if rec.status != PlanStatus::Approved || rec.approved_v1_digest.is_none() {
                        return Err(CoreError::HumanApprovalRequired {
                            detail: format!("plan {id:?} has no recorded approval"),
                        });
                    }
                    let md = self.store.read_plan_markdown(id)?.ok_or_else(|| {
                        CoreError::InvalidStateTransition {
                            detail: format!("plan {id:?} has no paired markdown document"),
                        }
                    })?;
                    let parsed = parse_plan_markdown(&md)?;
                    ensure_disjoint_behavior_sets(&parsed.preserves, &parsed.retires)?;
                    if !headers_match_metadata(&parsed, &rec) {
                        return Err(CoreError::ApprovalStale {
                            detail: format!(
                                "plan {id:?} markdown headers drifted from metadata"
                            ),
                        });
                    }
                    let live_digest = plan_approval_digest_v1(&parsed);
                    if live_digest != phase1_digest
                        || rec.approved_v1_digest.as_deref() != Some(live_digest.as_str())
                    {
                        return Err(CoreError::ApprovalStale {
                            detail: format!(
                                "plan {id:?} markdown changed after approval digest; re-approve and re-ready"
                            ),
                        });
                    }
                    let ledger = rec.slices.get(&item.slice);
                    if let Some(entry) = ledger {
                        if entry.state != PlanSliceState::Unemitted {
                            return Err(CoreError::InvalidStateTransition {
                                detail: format!(
                                    "plan {id:?} slice {} is no longer unemitted ({:?})",
                                    item.slice, entry.state
                                ),
                            });
                        }
                    }
                    let Some(ready_digest) = ledger.and_then(|e| e.ready_v1_digest.as_deref())
                    else {
                        return Err(CoreError::HumanApprovalRequired {
                            detail: format!(
                                "plan {id:?} slice {} has no recorded ready grant; run `ro plan ready --plan {id} --slice {}`",
                                item.slice, item.slice
                            ),
                        });
                    };
                    if ready_digest != live_digest {
                        return Err(CoreError::ApprovalStale {
                            detail: format!(
                                "plan {id:?} slice {} ready grant is stale for current markdown digest",
                                item.slice
                            ),
                        });
                    }
                    Ok(())
                },
                |created_goal| {
                    let mut rec: PlanRecord = read_json_record_exact(
                        &path,
                        "plan",
                        id,
                        |r: &PlanRecord| r.id.as_str(),
                    )?;
                    let now = now_iso8601(self.clock);
                    let entry = rec.slices.entry(item.slice).or_default();
                    entry.state = PlanSliceState::Emitted;
                    entry.goal_id = Some(created_goal.goal_id.clone());
                    entry.cancelled_goal = None;
                    entry.updated_at = Some(now.clone());
                    rec.updated_at = now.clone();
                    atomic_write_json(&path, &rec)?;

                    if let Some(idea_id) = rec.idea_id.as_deref() {
                        if let Ok(mut idea) = self.read_idea_by_id_or_alias_unlocked(idea_id) {
                            if !idea.goal_ids.contains(&created_goal.goal_id) {
                                idea.goal_ids.push(created_goal.goal_id.clone());
                            }
                            idea.updated_at = now;
                            let idea_path = self
                                .store
                                .ro_dir()
                                .join("ideas")
                                .join(format!("{}.json", idea.id));
                            atomic_write_json(&idea_path, &idea)?;
                        }
                    }
                    Ok(rec)
                },
            )?;
            latest_plan = updated_rec;
            emitted_goals.push(view);
            resolved_outcomes.push((
                item.primary_outcome_id.clone(),
                item.primary_outcome_stmt.clone(),
            ));
        }

        Ok(PlanEmitResult {
            plan: latest_plan,
            emitted_goals,
            resolved_outcomes,
        })
    }

    pub fn plan_to_goal(
        &self,
        id: &str,
        explicit_goal_id: Option<&str>,
        actor: &str,
    ) -> Result<(PlanRecord, GoalView), CoreError> {
        validate_safe_id("plan_id", id)?;
        let _create_lock = self.acquire_goals_create_lock()?;
        let path = self.store.plan_json_path(id)?;

        let (
            goal_id,
            title,
            primary_outcome_id,
            secondary_outcomes,
            criteria,
            constraints,
            preserved_behaviors,
            work_items,
            idea_id,
            from_defect,
            phase1_digest,
        ) = {
            let _store = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
            let rec: PlanRecord =
                read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
            if rec.status == PlanStatus::Closed
                || rec.disposition.is_some()
                || rec.goal_id.is_some()
                || rec
                    .slices
                    .values()
                    .any(|s| s.state == PlanSliceState::Emitted)
            {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "plan {id:?} is closed, parked, dropped, or already converted/emitted"
                    ),
                });
            }
            if rec.status != PlanStatus::Approved || rec.approved_v1_digest.is_none() {
                return Err(CoreError::HumanApprovalRequired {
                    detail: format!("plan {id:?} must be approved before `plan to-goal`"),
                });
            }
            let md = self.store.read_plan_markdown(id)?.ok_or_else(|| {
                CoreError::InvalidStateTransition {
                    detail: format!("plan {id:?} has no paired markdown document"),
                }
            })?;
            let parsed = parse_plan_markdown(&md)?;
            ensure_disjoint_behavior_sets(&parsed.preserves, &parsed.retires)?;
            if !headers_match_metadata(&parsed, &rec) {
                return Err(CoreError::ApprovalStale {
                    detail: format!("plan {id:?} markdown headers drifted from metadata"),
                });
            }
            let live_digest = plan_approval_digest_v1(&parsed);
            if rec.approved_v1_digest.as_deref() != Some(live_digest.as_str()) {
                return Err(CoreError::ApprovalStale {
                    detail: format!(
                        "plan {id:?} markdown changed after approval digest; re-approve before `plan to-goal`"
                    ),
                });
            }
            let acceptance = parse_acceptance_contracts(&parsed.sections.specifications);
            if !acceptance.problems.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "plan {id:?} ### Acceptance criteria is unreadable: {}",
                        acceptance.problems.join("; ")
                    ),
                });
            }
            if acceptance.slices.len() > 1 {
                return Err(CoreError::InvalidStateTransition {
                    detail: format!(
                        "plan {id:?} has {} slices; use `ro plan emit` for multi-slice stream plans",
                        acceptance.slices.len()
                    ),
                });
            }
            let (outcome_opt, constraint_frags, criteria, slice_filter) =
                if let Some((&sn, sl)) = acceptance.slices.iter().next() {
                    (
                        sl.outcome.as_deref(),
                        sl.constraints.as_slice(),
                        sl.criteria.clone(),
                        Some(sn),
                    )
                } else if let Some(single) = &acceptance.single {
                    (
                        single.outcome.as_deref(),
                        single.constraints.as_slice(),
                        single.criteria.clone(),
                        None,
                    )
                } else {
                    return Err(CoreError::InvalidArgument {
                        detail: format!("plan {id:?} has no acceptance criteria to convert"),
                    });
                };

            if criteria.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!("plan {id:?} has no numbered acceptance criteria"),
                });
            }
            let outcome_line = outcome_opt.ok_or_else(|| CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} has no Outcome: line"),
            })?;
            let outcomes = self.resolve_confirmed_outcomes_from_line(outcome_line)?;
            let primary = outcomes[0].id.clone();
            let secondary: Vec<String> = outcomes[1..].iter().map(|o| o.id.clone()).collect();
            let constraints = self.resolve_slice_constraints(&rec, constraint_frags)?;
            self.validate_plan_preserves_not_retired(&parsed.preserves)?;

            let work_list = parse_work_list(&parsed.sections.specifications);
            if !work_list.problems.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "plan {id:?} ### Work is unreadable: {}",
                        work_list.problems.join("; ")
                    ),
                });
            }
            let now = now_iso8601(self.clock);
            let default_retry_limit = self.effective_default_retry_limit();
            let mut work_items = Vec::new();
            for (idx, w) in work_list
                .items
                .iter()
                .filter(|w| match slice_filter {
                    Some(sn) => w.slice.is_none() || w.slice == Some(sn),
                    None => true,
                })
                .enumerate()
            {
                work_items.push(WorkItemRecord {
                    id: format!("WORK-{:04}", idx + 1),
                    title: w.title.clone(),
                    kind: "engineering".to_string(),
                    capability: w.capability.clone(),
                    status: WorkItemStatus::Ready,
                    paths: w.paths.clone(),
                    changed_paths: Vec::new(),
                    claim: None,
                    block_reason: None,
                    fail_reason: None,
                    retry_count: 0,
                    retry_limit: default_retry_limit,
                    superseded_by: None,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                });
            }

            let gid = match explicit_goal_id {
                Some(g) => {
                    validate_safe_id("goal_id", g)?;
                    g.to_string()
                }
                None => self.mint_unique_goal_id(&slugify_token(&rec.id)),
            };

            (
                gid,
                rec.title.clone(),
                primary,
                secondary,
                criteria,
                constraints,
                parsed.preserves.clone(),
                work_items,
                rec.idea_id.clone(),
                rec.resolves.first().cloned(),
                live_digest,
            )
        };

        let (view, updated_plan) = self.create_goal_with_store_locked_tx(
            CreateGoalInput {
                goal_id: goal_id.clone(),
                title,
                outcome_id: primary_outcome_id,
                provenance: GoalProvenance {
                    kind: GoalProvenanceKind::TrackedUnplanned,
                    deliverable_ref: None,
                    tracker_ref: Some(id.to_string()),
                    accountable_owner: actor.to_string(),
                    break_glass_reason: None,
                    reconciliation_ref: idea_id.clone(),
                },
                handoff: None,
                criteria,
                constraints,
                actor: actor.to_string(),
            },
            preserved_behaviors,
            secondary_outcomes,
            work_items,
            idea_id.clone(),
            Some(id.to_string()),
            None,
            from_defect,
            || {
                let rec: PlanRecord =
                    read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
                if rec.status == PlanStatus::Closed
                    || rec.disposition.is_some()
                    || rec.goal_id.is_some()
                    || rec
                        .slices
                        .values()
                        .any(|s| s.state == PlanSliceState::Emitted)
                {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "plan {id:?} is closed, parked, dropped, or already converted/emitted"
                        ),
                    });
                }
                if rec.status != PlanStatus::Approved || rec.approved_v1_digest.is_none() {
                    return Err(CoreError::HumanApprovalRequired {
                        detail: format!("plan {id:?} must be approved before `plan to-goal`"),
                    });
                }
                let md = self.store.read_plan_markdown(id)?.ok_or_else(|| {
                    CoreError::InvalidStateTransition {
                        detail: format!("plan {id:?} has no paired markdown document"),
                    }
                })?;
                let parsed = parse_plan_markdown(&md)?;
                ensure_disjoint_behavior_sets(&parsed.preserves, &parsed.retires)?;
                if !headers_match_metadata(&parsed, &rec) {
                    return Err(CoreError::ApprovalStale {
                        detail: format!("plan {id:?} markdown headers drifted from metadata"),
                    });
                }
                let live_digest = plan_approval_digest_v1(&parsed);
                if live_digest != phase1_digest
                    || rec.approved_v1_digest.as_deref() != Some(live_digest.as_str())
                {
                    return Err(CoreError::ApprovalStale {
                        detail: format!(
                            "plan {id:?} markdown changed after approval digest; re-approve before `plan to-goal`"
                        ),
                    });
                }
                Ok(())
            },
            |created_goal| {
                let mut rec: PlanRecord =
                    read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
                let now = now_iso8601(self.clock);
                rec.goal_id = Some(created_goal.goal_id.clone());
                rec.status = PlanStatus::Closed;
                rec.updated_at = now.clone();
                if let Some(md) = self.store.read_plan_markdown(id)? {
                    let updated_md = upsert_header_callout(&md, "Status", "closed");
                    self.store.write_plan_markdown_locked(id, &updated_md)?;
                }
                atomic_write_json(&path, &rec)?;

                if let Some(iid) = rec.idea_id.as_deref() {
                    if let Ok(mut idea) = self.read_idea_by_id_or_alias_unlocked(iid) {
                        if !idea.goal_ids.contains(&created_goal.goal_id) {
                            idea.goal_ids.push(created_goal.goal_id.clone());
                        }
                        idea.updated_at = now;
                        let idea_path = self
                            .store
                            .ro_dir()
                            .join("ideas")
                            .join(format!("{}.json", idea.id));
                        atomic_write_json(&idea_path, &idea)?;
                    }
                }
                Ok(rec)
            },
        )?;

        Ok((updated_plan, view))
    }

    pub fn plan_drop(&self, id: &str, why: &str) -> Result<PlanRecord, CoreError> {
        validate_safe_id("plan_id", id)?;
        let reason = require_non_empty_reason("plan drop --why", why)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.plan_json_path(id)?;
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        if rec.status == PlanStatus::Closed
            || rec.disposition == Some(PlanDisposition::Dropped)
            || rec.goal_id.is_some()
        {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "plan {id:?} is already closed, dropped, or converted and cannot be dropped"
                ),
            });
        }
        // Refuse if any emitted goal from this plan is still active/in-flight.
        for entry in rec.slices.values() {
            if let Some(gid) = &entry.goal_id {
                if let Ok(goal) = self.store.read_goal(gid) {
                    if is_in_flight(goal.status) {
                        return Err(CoreError::InvalidStateTransition {
                            detail: format!(
                                "cannot drop plan {id:?} while emitted goal {gid:?} is in flight ({:?})",
                                goal.status
                            ),
                        });
                    }
                }
            }
        }
        let now = now_iso8601(self.clock);
        rec.disposition = Some(PlanDisposition::Dropped);
        rec.drop_reason = Some(reason);
        rec.updated_at = now;
        if let Some(md) = self.store.read_plan_markdown(id)? {
            let updated_md = upsert_header_callout(&md, "Disposition", "dropped");
            self.store.write_plan_markdown_locked(id, &updated_md)?;
        }
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    pub fn plan_close_checked(&self, id: &str) -> Result<PlanRecord, CoreError> {
        validate_safe_id("plan_id", id)?;
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let path = self.store.plan_json_path(id)?;
        let mut rec: PlanRecord =
            read_json_record_exact(&path, "plan", id, |r: &PlanRecord| r.id.as_str())?;
        if rec.status != PlanStatus::Approved || rec.disposition == Some(PlanDisposition::Dropped) {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot close plan {id:?} from status {:?} (disposition={:?})",
                    rec.status, rec.disposition
                ),
            });
        }
        let md_opt = self.store.read_plan_markdown(id)?;
        if md_opt.is_none() && rec.markdown_path.is_some() {
            return Err(CoreError::InvalidStateTransition {
                detail: format!("plan {id:?} is missing its paired markdown document"),
            });
        }
        if let Some(md) = &md_opt {
            let parsed = parse_plan_markdown(md)?;
            let acceptance = parse_acceptance_contracts(&parsed.sections.specifications);
            if !acceptance.problems.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "plan {id:?} ### Acceptance criteria is unreadable: {}",
                        acceptance.problems.join("; ")
                    ),
                });
            }
            if !acceptance.is_stub && !acceptance.slices.is_empty() {
                let pending: Vec<u32> = acceptance
                    .slices
                    .keys()
                    .copied()
                    .filter(|n| {
                        rec.slices
                            .get(n)
                            .map(|e| e.state == PlanSliceState::Unemitted)
                            .unwrap_or(true)
                    })
                    .collect();
                if !pending.is_empty() {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "cannot close plan {id:?}: pending unemitted slices remain ({:?})",
                            pending
                        ),
                    });
                }
            }
        }
        let ledger_pending: Vec<u32> = rec
            .slices
            .iter()
            .filter(|(_, e)| e.state == PlanSliceState::Unemitted)
            .map(|(&n, _)| n)
            .collect();
        if !ledger_pending.is_empty() {
            return Err(CoreError::InvalidStateTransition {
                detail: format!(
                    "cannot close plan {id:?}: pending unemitted slices remain in ledger ({:?})",
                    ledger_pending
                ),
            });
        }
        if let Some(md) = md_opt {
            let updated_md = upsert_header_callout(&md, "Status", "closed");
            self.store.write_plan_markdown_locked(id, &updated_md)?;
        }
        rec.status = PlanStatus::Closed;
        rec.updated_at = now_iso8601(self.clock);
        atomic_write_json(&path, &rec)?;
        Ok(rec)
    }

    // -----------------------------------------------------------------------
    // `goal cancel` slice reopening & `ro next` Rows 20–22
    // -----------------------------------------------------------------------

    pub(crate) fn reopen_plan_slices_for_cancelled_goal(
        &self,
        goal_id: &str,
    ) -> Result<Vec<Value>, CoreError> {
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let mut reopened = Vec::new();
        let now = now_iso8601(self.clock);
        for mut plan in self.plan_list()? {
            let mut changed = false;
            for (&slice_num, entry) in plan.slices.iter_mut() {
                if entry.state == PlanSliceState::Emitted
                    && entry.goal_id.as_deref() == Some(goal_id)
                {
                    entry.state = PlanSliceState::Unemitted;
                    entry.goal_id = None;
                    entry.cancelled_goal = Some(goal_id.to_string());
                    // Revoke prior ready grant so a cancelled goal cannot be re-emitted
                    // without fresh human CON-01 readiness.
                    entry.ready_v1_digest = None;
                    entry.ready_by = None;
                    entry.ready_receipt_id = None;
                    entry.ready_at = None;
                    entry.updated_at = Some(now.clone());
                    changed = true;
                    reopened.push(json!({
                        "plan_id": plan.id,
                        "slice": slice_num,
                        "cancelled_goal": goal_id,
                    }));
                }
            }
            if changed {
                if plan.status == PlanStatus::Closed && plan.goal_id.is_none() {
                    plan.status = PlanStatus::Approved;
                    if let Some(md) = self.store.read_plan_markdown(&plan.id)? {
                        let updated_md = upsert_header_callout(&md, "Status", "approved");
                        self.store
                            .write_plan_markdown_locked(&plan.id, &updated_md)?;
                    }
                }
                plan.updated_at = now.clone();
                let plan_path = self.store.plan_json_path(&plan.id)?;
                atomic_write_json(&plan_path, &plan)?;
            }
        }
        Ok(reopened)
    }

    pub(crate) fn collect_plan_slices_pending(&self) -> Result<Vec<PendingPlanSliceInfo>, CoreError> {
        let mut plans = self.plan_list()?;
        plans.sort_by(|a, b| a.id.cmp(&b.id));
        let mut out = Vec::new();
        for plan in plans {
            if plan.status == PlanStatus::Closed
                || plan.disposition.is_some()
                || plan.goal_id.is_some()
            {
                continue;
            }
            let ledger_unemitted: BTreeSet<u32> = plan
                .slices
                .iter()
                .filter(|(_, e)| e.state == PlanSliceState::Unemitted)
                .map(|(&n, _)| n)
                .collect();

            let Some(md) = self.store.read_plan_markdown(&plan.id)? else {
                if plan.markdown_path.is_some() || !ledger_unemitted.is_empty() {
                    return Err(CoreError::InvalidStateTransition {
                        detail: format!(
                            "plan {:?} is missing its paired markdown document",
                            plan.id
                        ),
                    });
                }
                continue;
            };
            let parsed = parse_plan_markdown(&md)?;
            let acceptance = parse_acceptance_contracts(&parsed.sections.specifications);
            if !acceptance.problems.is_empty() {
                return Err(CoreError::InvalidArgument {
                    detail: format!(
                        "plan {:?} ### Acceptance criteria is unreadable: {}",
                        plan.id,
                        acceptance.problems.join("; ")
                    ),
                });
            }

            let mut candidate_slices: BTreeSet<u32> = BTreeSet::new();
            if !acceptance.is_stub {
                candidate_slices.extend(acceptance.slices.keys().copied());
            }
            candidate_slices.extend(ledger_unemitted.iter().copied());
            if candidate_slices.is_empty() {
                continue;
            }

            let live_digest = plan_approval_digest_v1(&parsed);
            let plan_approved_current = plan.status == PlanStatus::Approved
                && plan.approved_v1_digest.as_deref() == Some(live_digest.as_str())
                && headers_match_metadata(&parsed, &plan);

            for slice_num in candidate_slices {
                let ledger = plan.slices.get(&slice_num);
                let slice_state = ledger.map(|e| e.state).unwrap_or(PlanSliceState::Unemitted);
                if slice_state != PlanSliceState::Unemitted {
                    continue;
                }
                let in_markdown =
                    !acceptance.is_stub && acceptance.slices.contains_key(&slice_num);
                let state_token = if !plan_approved_current || !in_markdown {
                    "unapproved"
                } else if ledger.and_then(|e| e.ready_v1_digest.as_deref())
                    != Some(live_digest.as_str())
                {
                    "unready"
                } else {
                    "ready"
                };
                out.push(PendingPlanSliceInfo {
                    plan_id: plan.id.clone(),
                    slice: slice_num,
                    state: state_token,
                    live_digest: live_digest.clone(),
                    cancelled_goal: ledger.and_then(|e| e.cancelled_goal.clone()),
                });
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod slice3_atomicity_tests {
    use super::*;
    use crate::clock::Clock;
    use crate::types::RepoCapabilities;
    use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
    use suite_contracts::approval::ApprovalProof;
    use tempfile::TempDir;

    struct TestClock(u64);
    impl Clock for TestClock {
        fn now_unix_secs(&self) -> u64 {
            self.0
        }
    }

    struct OkTty;
    impl InteractiveConfirmationReader for OkTty {
        fn confirm(
            &self,
            req: &TtyPromptRequest<'_>,
            now_unix_secs: u64,
        ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
            Ok(ApprovalProof::TtyInteractiveAck {
                approver_id: req.approver_id.to_string(),
                ack_at: now_unix_secs,
            })
        }
    }

    static CLOCK: TestClock = TestClock(1_800_000_000);
    static TTY: OkTty = OkTty;

    fn human() -> ApprovalSubmission {
        ApprovalSubmission::InteractiveTty {
            approver_id: "rodney".to_string(),
        }
    }

    fn setup_two_slice_plan() -> (TempDir, TempDir, RoEngine<'static>, String, String) {
        let ws = TempDir::new().unwrap();
        let home = TempDir::new().unwrap();
        let eng = RoEngine::init(
            ws.path(),
            "s3-atomicity",
            Some("s3-atomicity".to_string()),
            RepoCapabilities::default(),
            &CLOCK,
        )
        .unwrap()
        .with_tty_reader(&TTY);
        eng.area_add("AREA-1", "Area 1", "Area 1").unwrap();
        eng.outcome_add("O-ATOM", "Atomic emit outcome", Some("AREA-1".to_string()), vec![])
            .unwrap();
        eng.outcome_confirm("O-ATOM", "agent", home.path(), human())
            .unwrap();
        let idea = eng
            .idea_capture("IDEA-ATOM", "Atomic Idea", "Need atomic emit", vec![])
            .unwrap();
        let (_, plan) = eng
            .idea_to_plan(&idea.id, Some("PLAN-ATOM"), None, Some("Atomic Plan"))
            .unwrap();
        let md = r#"Plan: Atomic Plan
===============================================================================

> Status: draft
> Idea: IDEA-ATOM
> Preserves: —
> Retires: —

## Concept

Concept body.

## Workflows

Workflow body.

## Specifications

### Acceptance criteria

**Slice 1: First Slice**
Outcome: O-ATOM
1. First criterion.

**Slice 2: Second Slice**
Outcome: O-ATOM
1. Second criterion.

### Work

- **Work one** — implement — `src/one.rs` — slice 1
- **Work two** — implement — `src/two.rs` — slice 2
"#;
        fs::write(ws.path().join(".ro/plans").join(format!("{}.md", plan.id)), md).unwrap();
        eng.plan_approve(&plan.id, "agent", home.path(), human())
            .unwrap();
        eng.plan_ready(&plan.id, 1, "agent", home.path(), human())
            .unwrap();
        eng.plan_ready(&plan.id, 2, "agent", home.path(), human())
            .unwrap();
        (ws, home, eng, idea.id, plan.id)
    }

    #[test]
    fn plan_emit_all_persists_each_slice_before_mid_loop_failure_preventing_duplicate_on_retry() {
        let (_ws, _home, eng, idea_id, plan_id) = setup_two_slice_plan();

        // Inject a mid-loop failure on slice 2 after slice 1 has already been emitted.
        let err = eng
            .plan_emit_with_before_slice_hook(&plan_id, None, true, "agent", |slice_num| {
                if slice_num == 2 {
                    return Err(CoreError::InvalidStateTransition {
                        detail: "injected mid-loop failure before slice 2".to_string(),
                    });
                }
                Ok(())
            })
            .unwrap_err();
        assert_eq!(err.code_str(), "invalid_state_transition");

        // Slice 1 MUST already be persisted in the slice ledger & idea.goal_ids!
        let goals_after_fail = eng.goal_list().unwrap();
        assert_eq!(goals_after_fail.len(), 1);
        let g1_id = goals_after_fail[0].goal_id.clone();

        let (plan_after_fail, _, _) = eng.plan_show(&plan_id).unwrap();
        assert_eq!(
            plan_after_fail.slices.get(&1).map(|s| s.state),
            Some(PlanSliceState::Emitted),
            "slice 1 must be recorded as Emitted in ledger immediately on creation"
        );
        assert_eq!(
            plan_after_fail.slices.get(&1).and_then(|s| s.goal_id.as_deref()),
            Some(g1_id.as_str())
        );
        assert_eq!(
            plan_after_fail.slices.get(&2).map(|s| s.state),
            Some(PlanSliceState::Unemitted)
        );
        let idea_after_fail = eng.idea_show(&idea_id).unwrap();
        assert_eq!(idea_after_fail.goal_ids, vec![g1_id.clone()]);

        // Retrying `plan emit --all` MUST emit ONLY slice 2 and produce ZERO duplicate goals!
        let retry = eng.plan_emit(&plan_id, None, true, "agent").unwrap();
        assert_eq!(
            retry.emitted_goals.len(),
            1,
            "retry must emit only the remaining unemitted slice 2"
        );
        let all_goals = eng.goal_list().unwrap();
        assert_eq!(
            all_goals.len(),
            2,
            "retry must not emit a duplicate goal for slice 1"
        );
        assert_eq!(
            retry.plan.slices.get(&1).and_then(|s| s.goal_id.as_deref()),
            Some(g1_id.as_str())
        );
        assert_eq!(
            retry.plan.slices.get(&2).map(|s| s.state),
            Some(PlanSliceState::Emitted)
        );
    }

    #[test]
    fn plan_emit_revalidates_ready_grant_under_lock_before_creating_goal() {
        let (ws, _home, eng, _idea_id, plan_id) = setup_two_slice_plan();

        // Simulate concurrent `plan unready` between Phase 1 validation and Phase 2 creation.
        let err = eng
            .plan_emit_with_before_slice_hook(&plan_id, Some(1), false, "agent", |slice_num| {
                assert_eq!(slice_num, 1);
                eng.plan_unready(&plan_id, Some(1))?;
                Ok(())
            })
            .unwrap_err();
        assert_eq!(
            err.code_str(),
            "human_approval_required",
            "concurrent plan unready before goal creation must be refused under lock"
        );
        assert!(
            eng.goal_list().unwrap().is_empty(),
            "zero goals may be created when ready grant disappears before creation"
        );
        let goals_dir = ws.path().join(".ro/goals");
        let stray_goal_dirs: Vec<_> = fs::read_dir(&goals_dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .collect();
        assert!(
            stray_goal_dirs.is_empty(),
            "refused pre-create revalidation must leave zero stray goal directories"
        );
    }

    #[test]
    fn plan_emit_revalidates_markdown_digest_under_lock_before_creating_goal() {
        let (ws, _home, eng, _idea_id, plan_id) = setup_two_slice_plan();
        let md_path = ws.path().join(".ro/plans").join(format!("{plan_id}.md"));

        // Simulate concurrent markdown edit between Phase 1 validation and Phase 2 creation.
        let err = eng
            .plan_emit_with_before_slice_hook(&plan_id, None, true, "agent", |slice_num| {
                if slice_num == 2 {
                    let cur = fs::read_to_string(&md_path).unwrap();
                    fs::write(&md_path, format!("{cur}\n<!-- edited mid-emit -->\n")).unwrap();
                }
                Ok(())
            })
            .unwrap_err();
        assert_eq!(
            err.code_str(),
            "approval_stale",
            "concurrent markdown edit before slice 2 creation must refuse approval_stale"
        );
        // Slice 1 was valid and recorded; slice 2 was NOT created.
        let goals = eng.goal_list().unwrap();
        assert_eq!(goals.len(), 1);
        let (plan_after, _, _) = eng.plan_show(&plan_id).unwrap();
        assert_eq!(
            plan_after.slices.get(&1).map(|s| s.state),
            Some(PlanSliceState::Emitted)
        );
        assert_eq!(
            plan_after.slices.get(&2).map(|s| s.state),
            Some(PlanSliceState::Unemitted)
        );
    }
}
