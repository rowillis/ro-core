//! Canonical `.ro/` domain records and reports.
// governs: B-29645faa, B-7e012129, B-74ab0d91, B-945b55cd, B-65bcbba4, B-f8c74d39, B-0c6a57cf, B-a5ec6a00

use std::collections::BTreeMap;

use ro_store::store::{BehaviorRecord, BehaviorStatus, GoalRecord, GoalStatus, STORE_SCHEMA_VERSION};
use serde::{Deserialize, Serialize};
use suite_contracts::handoff::DeliverableHandoff;

use crate::error::CoreError;

pub const RO_CORE_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Repository capabilities declared in `.ro/repo.json` for `DEL-*@vN` Handoff intake validation.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RepoCapabilities {
    /// Declared component identifiers or relative paths supported by this repository.
    /// When non-empty, handoff `components` must be a subset of this list.
    #[serde(default)]
    pub components: Vec<String>,
    /// Declared contract identifiers or relative paths supported by this repository.
    /// When non-empty, handoff `contracts` must be a subset of this list.
    #[serde(default)]
    pub contracts: Vec<String>,
}

/// Repo-level configurable defaults stored in `.ro/repo.json` (governed by `CON-01` proof;
/// per-goal overrides take precedence when present).
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RepoDefaults {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_retry_limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_run_steps: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_certification: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_test_registry: Option<bool>,
}

impl RepoDefaults {
    pub fn is_empty(&self) -> bool {
        self.default_retry_limit.is_none()
            && self.max_run_steps.is_none()
            && self.require_certification.is_none()
            && self.require_test_registry.is_none()
    }
}

/// Canonical repository metadata stored at `.ro/repo.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RepoConfig {
    pub schema_version: String,
    pub repo_id: String,
    pub repo_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_branch_name")]
    pub default_branch: String,
    #[serde(default)]
    pub capabilities: RepoCapabilities,
    #[serde(default, skip_serializing_if = "RepoDefaults::is_empty")]
    pub defaults: RepoDefaults,
    pub created_at: String,
    pub updated_at: String,
}

fn default_branch_name() -> String {
    "main".to_string()
}

impl RepoConfig {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("repo_id", &self.repo_id)?;
        if self.repo_name.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: "repo_name must not be empty".to_string(),
            });
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LifecycleStatus {
    Proposed,
    Confirmed,
    Retired,
    Rejected,
}

impl LifecycleStatus {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "proposed" => Ok(Self::Proposed),
            "confirmed" => Ok(Self::Confirmed),
            "retired" => Ok(Self::Retired),
            "rejected" => Ok(Self::Rejected),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized lifecycle status: {raw:?}"),
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AreaRecord {
    pub schema_version: String,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub status: LifecycleStatus,
    pub created_at: String,
    pub updated_at: String,
}

impl AreaRecord {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("area_id", &self.id)?;
        if self.name.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: "area name must not be empty".to_string(),
            });
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutcomeRecord {
    pub schema_version: String,
    pub id: String,
    pub statement: String,
    #[serde(default)]
    pub area_id: Option<String>,
    pub status: LifecycleStatus,
    #[serde(default)]
    pub version: Option<u32>,
    #[serde(default)]
    pub success_metrics: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl OutcomeRecord {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("outcome_id", &self.id)?;
        if self.statement.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: "outcome statement must not be empty".to_string(),
            });
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdeaStatus {
    Active,
    Parked,
    Discarded,
    Promoted,
}

impl IdeaStatus {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "active" => Ok(Self::Active),
            "parked" => Ok(Self::Parked),
            "discarded" => Ok(Self::Discarded),
            "promoted" => Ok(Self::Promoted),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized idea status: {raw:?}"),
            }),
        }
    }
}

fn default_revision() -> u32 {
    1
}

/// Closed assessment enum shared by idea assumptions and evaluation dimensions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvaluationAssessment {
    Supported,
    Uncertain,
    Contradicted,
}

impl EvaluationAssessment {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw.trim() {
            "supported" => Ok(Self::Supported),
            "uncertain" => Ok(Self::Uncertain),
            "contradicted" => Ok(Self::Contradicted),
            _ => Err(CoreError::InvalidArgument {
                detail: format!(
                    "unrecognized assessment {raw:?}; expected supported, uncertain, or contradicted"
                ),
            }),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Supported => "supported",
            Self::Uncertain => "uncertain",
            Self::Contradicted => "contradicted",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdeaAssumption {
    pub id: String,
    pub statement: String,
    pub assessment: EvaluationAssessment,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdeaQuestionStatus {
    Open,
    Answered,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdeaQuestion {
    pub id: String,
    pub question: String,
    pub status: IdeaQuestionStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdeaOption {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvaluationDimension {
    pub name: String,
    pub assessment: EvaluationAssessment,
    pub rationale: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdeaEvaluation {
    pub id: String,
    pub idea_revision: u32,
    pub focus: String,
    pub dimensions: Vec<EvaluationDimension>,
    pub recommendation: String,
    pub summary: String,
    pub conducted_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdeaRecord {
    pub schema_version: String,
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub status: IdeaStatus,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_revision")]
    pub revision: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub need: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assumptions: Vec<IdeaAssumption>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub open_questions: Vec<IdeaQuestion>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub constraints: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub solution_options: Vec<IdeaOption>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub desired_outcomes: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub outcome_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub evaluations: Vec<IdeaEvaluation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub plan_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub goal_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub former_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub park_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discard_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reopen_reason: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub next_sequences: BTreeMap<String, u64>,
    pub created_at: String,
    pub updated_at: String,
}

impl IdeaRecord {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("idea_id", &self.id)?;
        if self.title.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: "idea title must not be empty".to_string(),
            });
        }
        Ok(())
    }

    /// Allocates the next monotonic 4-digit sequence ID (`EVAL-0001`, `Q-0001`, `ASM-0001`, `OPT-0001`),
    /// never colliding with any already-recorded ID in this idea.
    pub fn next_seq_id(&mut self, prefix: &str, existing: &[&str]) -> String {
        let mut next = *self.next_sequences.get(prefix).unwrap_or(&1);
        for id in existing {
            if let Some(suffix) = id.strip_prefix(&format!("{prefix}-")) {
                if let Ok(n) = suffix.parse::<u64>() {
                    if n >= next {
                        next = n + 1;
                    }
                }
            }
        }
        let allocated = format!("{prefix}-{next:04}");
        self.next_sequences.insert(prefix.to_string(), next + 1);
        allocated
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanDisposition {
    Parked,
    Dropped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanSliceState {
    Unemitted,
    Deferred,
    Dropped,
    Emitted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanSliceAction {
    Defer,
    Drop,
    Undrop,
}

impl PlanSliceAction {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw.trim() {
            "defer" => Ok(Self::Defer),
            "drop" => Ok(Self::Drop),
            "undrop" => Ok(Self::Undrop),
            _ => Err(CoreError::InvalidArgument {
                detail: format!(
                    "unrecognized plan slice action {raw:?}; expected defer, drop, or undrop"
                ),
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanSliceLedger {
    pub state: PlanSliceState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready_v1_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready_receipt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ready_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled_goal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

impl Default for PlanSliceLedger {
    fn default() -> Self {
        Self {
            state: PlanSliceState::Unemitted,
            ready_v1_digest: None,
            ready_by: None,
            ready_receipt_id: None,
            ready_at: None,
            goal_id: None,
            cancelled_goal: None,
            reason: None,
            updated_at: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStatus {
    Draft,
    Approved,
    Closed,
}

impl PlanStatus {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "draft" => Ok(Self::Draft),
            "approved" => Ok(Self::Approved),
            "closed" => Ok(Self::Closed),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized plan status: {raw:?}"),
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanRecord {
    pub schema_version: String,
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub idea_id: Option<String>,
    pub status: PlanStatus,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub markdown_path: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resolves: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preserves: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub retires: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disposition: Option<PlanDisposition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drop_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v1_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_v1_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_receipt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_at: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub slices: BTreeMap<u32, PlanSliceLedger>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub legacy_ready_grants: Vec<serde_json::Value>,
    pub created_at: String,
    pub updated_at: String,
}

impl PlanRecord {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("plan_id", &self.id)?;
        if self.title.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: "plan title must not be empty".to_string(),
            });
        }
        Ok(())
    }
}

pub const DEFAULT_WORK_RETRY_LIMIT: u32 = 3;

fn default_work_retry_limit() -> u32 {
    DEFAULT_WORK_RETRY_LIMIT
}

fn is_default_work_retry_limit(limit: &u32) -> bool {
    *limit == DEFAULT_WORK_RETRY_LIMIT
}

fn is_zero_u32(value: &u32) -> bool {
    *value == 0
}

fn is_true(value: &bool) -> bool {
    *value
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkItemStatus {
    Ready,
    Active,
    Done,
    Waived,
    Blocked,
    Failed,
    Superseded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkItemRecord {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub capability: String,
    pub status: WorkItemStatus,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub changed_paths: Vec<String>,
    #[serde(default)]
    pub claim: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fail_reason: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub retry_count: u32,
    #[serde(
        default = "default_work_retry_limit",
        skip_serializing_if = "is_default_work_retry_limit"
    )]
    pub retry_limit: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub superseded_by: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceKind {
    Test,
    Review,
    Certify,
    Manual,
    Probe,
}

impl EvidenceKind {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "test" => Ok(Self::Test),
            "review" => Ok(Self::Review),
            "certify" => Ok(Self::Certify),
            "manual" => Ok(Self::Manual),
            "probe" => Ok(Self::Probe),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized evidence kind: {raw:?}"),
            }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceVerdict {
    Pass,
    Fail,
    Info,
}

impl EvidenceVerdict {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "pass" => Ok(Self::Pass),
            "fail" => Ok(Self::Fail),
            "info" => Ok(Self::Info),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized evidence verdict: {raw:?}"),
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EvidenceRecord {
    pub id: String,
    pub subject_id: String,
    pub kind: EvidenceKind,
    pub verdict: EvidenceVerdict,
    pub summary: String,
    pub actor: String,
    #[serde(default)]
    pub commit_sha: Option<String>,
    #[serde(default)]
    pub dirty: bool,
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub admissible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inadmissible_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inadmissible_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inadmissible_by: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FindingSeverity {
    Blocking,
    Advisory,
}

impl FindingSeverity {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "blocking" => Ok(Self::Blocking),
            "advisory" => Ok(Self::Advisory),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized finding severity: {raw:?}"),
            }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FindingStatus {
    Open,
    Resolved,
    Ignored,
    Waived,
    Carried,
}

/// Closed `Effort to fix` estimate size.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EffortLevel {
    Trivial,
    Small,
    Medium,
    Large,
}

impl EffortLevel {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "trivial" => Ok(Self::Trivial),
            "small" => Ok(Self::Small),
            "medium" => Ok(Self::Medium),
            "large" => Ok(Self::Large),
            _ => Err(CoreError::InvalidFindingEffort {
                detail: format!(
                    "unrecognized effort {raw:?}; expected trivial, small, medium, or large"
                ),
            }),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Trivial => "trivial",
            Self::Small => "small",
            Self::Medium => "medium",
            Self::Large => "large",
        }
    }
}

/// `Effort to fix` estimate: closed size plus an optional trimmed scope note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EffortToFix {
    pub effort: EffortLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope_note: Option<String>,
}

impl EffortToFix {
    /// Human-readable form: `small (1-2 files + unit test)`.
    pub fn display(&self) -> String {
        match self.scope_note.as_deref() {
            Some(note) if !note.trim().is_empty() => format!("{} ({})", self.effort.as_str(), note),
            _ => self.effort.as_str().to_string(),
        }
    }
}

fn validate_scope_note(raw: &str) -> Result<String, CoreError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidFindingEffort {
            detail: "effort scope note must not be empty".to_string(),
        });
    }
    if raw.chars().any(|c| (c as u32) < 0x20 || (c as u32) == 0x7f) {
        return Err(CoreError::InvalidFindingEffort {
            detail: "effort scope note must not contain ASCII control characters".to_string(),
        });
    }
    Ok(trimmed.to_string())
}

/// Builds an optional `Effort to fix` from CLI/MCP inputs: `None`/`None` is a legacy omission,
/// an unrecognized effort, an empty scope note, or a scope note without an effort is refused
/// with `invalid_finding_effort`.
pub fn build_effort_to_fix(
    effort: Option<&str>,
    scope_note: Option<&str>,
) -> Result<Option<EffortToFix>, CoreError> {
    let scope_note = scope_note.map(validate_scope_note).transpose()?;
    match effort {
        None => {
            if scope_note.is_some() {
                return Err(CoreError::InvalidFindingEffort {
                    detail: "effort scope note requires an effort (trivial|small|medium|large)"
                        .to_string(),
                });
            }
            Ok(None)
        }
        Some(raw) => Ok(Some(EffortToFix {
            effort: EffortLevel::parse(raw.trim())?,
            scope_note,
        })),
    }
}

/// Strictly validates one `effort_to_fix` JSON value from an adversarial report:
/// `{"effort": "trivial|small|medium|large", "scope_note"?: <non-empty string>}`.
pub fn validate_effort_to_fix_value(value: &serde_json::Value) -> Result<EffortToFix, String> {
    let Some(obj) = value.as_object() else {
        return Err("effort_to_fix must be an object {effort, scope_note?}".to_string());
    };
    for key in obj.keys() {
        if key != "effort" && key != "scope_note" {
            return Err(format!("effort_to_fix has unrecognized key {key:?}"));
        }
    }
    let Some(effort_raw) = obj.get("effort").and_then(serde_json::Value::as_str) else {
        return Err("effort_to_fix.effort must be one of trivial, small, medium, large".to_string());
    };
    let scope_note = match obj.get("scope_note") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => {
            Some(validate_scope_note(s).map_err(|e| e.to_string())?)
        }
        Some(_) => return Err("effort_to_fix.scope_note must be a string".to_string()),
    };
    Ok(EffortToFix {
        effort: EffortLevel::parse(effort_raw).map_err(|e| e.to_string())?,
        scope_note,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FindingRecord {
    pub id: String,
    pub title: String,
    pub severity: FindingSeverity,
    pub status: FindingStatus,
    pub why: String,
    #[serde(default)]
    pub consequence: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort_to_fix: Option<EffortToFix>,
    #[serde(default)]
    pub resolution: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_receipt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_to_goal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_target_finding_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_to_behavior_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_prior_behavior_status: Option<BehaviorStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_report: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_from_goal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_from_finding_id: Option<String>,
    pub actor: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Validates optional finding consequence text: accepts `None`, or non-empty trimmed UTF-8 text
/// free of ASCII control characters (`< 0x20` or `0x7f`).
pub fn validate_optional_consequence(consequence: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = consequence else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("finding consequence must not be empty".to_string());
    }
    if raw
        .chars()
        .any(|c| (c as u32) < 0x20 || (c as u32) == 0x7f)
    {
        return Err("finding consequence must not contain ASCII control characters".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecisionStatus {
    Pending,
    Resolved,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DecisionRecord {
    pub id: String,
    pub question: String,
    #[serde(default)]
    pub options: Vec<String>,
    pub status: DecisionStatus,
    #[serde(default)]
    pub selected_option: Option<String>,
    #[serde(default)]
    pub rationale: Option<String>,
    #[serde(default = "default_true")]
    pub requires_human: bool,
    #[serde(default)]
    pub approved_by: Option<String>,
    #[serde(default)]
    pub approval_receipt_id: Option<String>,
    /// Closed `gdd 32.1.3` `HUMAN_TRIGGERS` value recorded by `decide request --trigger`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    /// `PROP-NNNN` through which an outcome-preserving resolution was applied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_via_proposal: Option<String>,
    /// Consumed `PASS-NNNN` receipt through which an outcome-preserving resolution was applied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_via_assessment: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

fn default_true() -> bool {
    true
}

fn is_false(value: &bool) -> bool {
    !*value
}

// governs: B-21f4df25
/// `gdd 32.1.3` reserved person-tier `HUMAN_TRIGGERS` (always `requires_human = true`).
pub const RESERVED_HUMAN_TRIGGERS: [&str; 4] = [
    "destructive_or_irreversible_effect",
    "trust_boundary_or_regulated_data_change",
    "breaking_contract_or_high_blast_radius_migration",
    "authority_expansion_or_external_commitment",
];

/// `gdd 32.1.3` non-reserved assessment-tier `HUMAN_TRIGGERS` (default `requires_human = false`).
pub const ASSESSMENT_TRIGGERS: [&str; 3] = [
    "material_intent_change",
    "risk_acceptance_or_control_waiver",
    "high_consequence_unresolved_ambiguity",
];

/// Classifies a `--trigger` value: `Ok(true)` reserved person-tier, `Ok(false)` assessment-tier,
/// and `invalid_argument` for any value outside the closed 7-value set.
pub fn trigger_is_reserved(raw: &str) -> Result<bool, CoreError> {
    if RESERVED_HUMAN_TRIGGERS.contains(&raw) {
        Ok(true)
    } else if ASSESSMENT_TRIGGERS.contains(&raw) {
        Ok(false)
    } else {
        Err(CoreError::InvalidArgument {
            detail: format!(
                "unrecognized decision trigger {raw:?}; expected one of: {}, {}",
                RESERVED_HUMAN_TRIGGERS.join(", "),
                ASSESSMENT_TRIGGERS.join(", ")
            ),
        })
    }
}

/// Closed set of follow-on actions an outcome-preserving proposal may bind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EscalationAction {
    GoalAmend,
    BehaviorRetire,
    WorkWaive,
    FindingWaive,
}

impl EscalationAction {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "goal_amend" => Ok(Self::GoalAmend),
            "behavior_retire" => Ok(Self::BehaviorRetire),
            "work_waive" => Ok(Self::WorkWaive),
            "finding_waive" => Ok(Self::FindingWaive),
            _ => Err(CoreError::InvalidArgument {
                detail: format!(
                    "unrecognized escalation action {raw:?}; expected goal_amend, behavior_retire, work_waive, or finding_waive"
                ),
            }),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::GoalAmend => "goal_amend",
            Self::BehaviorRetire => "behavior_retire",
            Self::WorkWaive => "work_waive",
            Self::FindingWaive => "finding_waive",
        }
    }
}

/// Canonical bound payload of a proposal escalation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EscalationPayload {
    pub new_outcome: Option<String>,
    pub new_criteria: Vec<String>,
    pub rationale: String,
}

/// Canonical `escalation: {action, subject, payload}` binding of a proposal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Escalation {
    pub action: EscalationAction,
    pub subject: String,
    pub payload: EscalationPayload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposalStatus {
    Pending,
    Passed,
    AssessmentFailed,
    Stale,
    Resolved,
}

/// Immutable outcome-preserving decision proposal (`PROP-NNNN`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProposalRecord {
    pub id: String,
    pub decision_id: String,
    pub recommended_option: String,
    pub rationale: String,
    pub actor: String,
    pub context_digest: String,
    #[serde(default)]
    pub escalation: Option<Escalation>,
    #[serde(default)]
    pub authorization_consumed: bool,
    pub status: ProposalStatus,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub brief_sha256: Option<String>,
    #[serde(default)]
    pub request_context_digest: Option<String>,
    #[serde(default)]
    pub assessment_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssessmentVerdict {
    Pass,
    Fail,
}

/// Independent proposal assessment receipt (`PASS-NNNN` single-use or `FAIL-NNNN`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AssessmentRecord {
    pub id: String,
    pub proposal_id: String,
    pub decision_id: String,
    pub verdict: AssessmentVerdict,
    pub outcome_preserving: bool,
    pub recommended_option: String,
    pub assessor_actor: String,
    pub request_id: String,
    pub brief_sha256: String,
    pub context_digest: String,
    #[serde(default)]
    pub consumed: bool,
    #[serde(default)]
    pub stale: bool,
    #[serde(default)]
    pub reason: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CriterionRecord {
    pub id: String,
    pub statement: String,
    pub satisfied: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TestRegistryEntry {
    pub id: String,
    pub pattern: String,
    pub command: Vec<String>,
    #[serde(default)]
    pub covers_behaviors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TestRunRecord {
    pub run_id: String,
    pub passed: bool,
    pub dirty: bool,
    #[serde(default)]
    pub commit_sha: Option<String>,
    pub executed_at: String,
    pub summary: String,
}

// governs: B-a0f76f7c
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CertificationRecord {
    pub cert_id: String,
    pub verdict: EvidenceVerdict,
    pub actor: String,
    #[serde(default)]
    pub commit_sha: Option<String>,
    pub dirty: bool,
    pub summary: String,
    pub certified_at: String,
    #[serde(default)]
    pub round: Option<u32>,
    #[serde(default)]
    pub rung: Option<String>,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub brief_sha256: Option<String>,
    #[serde(default)]
    pub transcript_sha256: Option<String>,
    #[serde(default)]
    pub notes: Vec<String>,
}

/// Extended per-goal state stored at `.ro/goals/<GOAL-*>/detail.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GoalDetail {
    pub schema_version: String,
    pub goal_id: String,
    #[serde(default)]
    pub criteria: Vec<CriterionRecord>,
    #[serde(default)]
    pub constraints: Vec<String>,
    #[serde(default)]
    pub work_items: Vec<WorkItemRecord>,
    #[serde(default)]
    pub evidence: Vec<EvidenceRecord>,
    #[serde(default)]
    pub findings: Vec<FindingRecord>,
    #[serde(default)]
    pub decisions: Vec<DecisionRecord>,
    #[serde(default)]
    pub handoff: Option<DeliverableHandoff>,
    #[serde(default)]
    pub test_registry: Vec<TestRegistryEntry>,
    #[serde(default)]
    pub test_runs: Vec<TestRunRecord>,
    #[serde(default)]
    pub certification: Option<CertificationRecord>,
    #[serde(default)]
    pub certification_rounds: u32,
    #[serde(default)]
    pub review_rounds: u32,
    #[serde(default)]
    pub acceptance_receipt_id: Option<String>,
    #[serde(default)]
    pub accepted_by: Option<String>,
    #[serde(default)]
    pub accepted_at: Option<String>,
    #[serde(default)]
    pub secondary_outcomes: Vec<String>,
    #[serde(default)]
    pub authority: Option<serde_json::Value>,
    #[serde(default)]
    pub reviews: Vec<serde_json::Value>,
    #[serde(default)]
    pub constraint_details: Vec<serde_json::Value>,
    #[serde(default)]
    pub source_changes: Vec<serde_json::Value>,
    #[serde(default)]
    pub specifications: Vec<serde_json::Value>,
    #[serde(default)]
    pub next_sequences: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub proposals: Vec<ProposalRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assessments: Vec<AssessmentRecord>,
    /// `true` only for goals imported by `ro migrate-from-gdd`.
    #[serde(default, skip_serializing_if = "is_false")]
    pub migrated_from_gdd: bool,
    /// Behaviors this goal promises to preserve (`goal create|start --preserves`); an in-flight
    /// goal listing a behavior blocks that behavior's retirement.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preserved_behaviors: Vec<String>,
    /// Originating idea ID when created from `idea to-goal` or a plan linked to an idea.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_idea_id: Option<String>,
    /// Originating plan ID when emitted from `plan emit` or converted by `plan to-goal`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_plan_id: Option<String>,
    /// Originating plan slice number (`N >= 1`) when emitted via `plan emit`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_plan_slice: Option<u32>,
    /// Linked defect ID (`B-*` or `BUG-*`) for defect-rooted goals.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_defect: Option<String>,
    /// Per-goal override for certification close-gate requirement (precedes repo default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_certification: Option<bool>,
    /// Per-goal override for test-registry close-gate requirement (precedes repo default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_test_registry: Option<bool>,
}

impl GoalDetail {
    pub fn new(goal_id: impl Into<String>) -> Self {
        let mut next_sequences = BTreeMap::new();
        for key in ["SC", "WORK", "EVD", "FIND", "DEC", "TEST", "RUN", "CERT", "EVT"] {
            next_sequences.insert(key.to_string(), 1);
        }
        Self {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            goal_id: goal_id.into(),
            criteria: Vec::new(),
            constraints: Vec::new(),
            work_items: Vec::new(),
            evidence: Vec::new(),
            findings: Vec::new(),
            decisions: Vec::new(),
            handoff: None,
            test_registry: Vec::new(),
            test_runs: Vec::new(),
            certification: None,
            certification_rounds: 0,
            review_rounds: 0,
            acceptance_receipt_id: None,
            accepted_by: None,
            accepted_at: None,
            secondary_outcomes: Vec::new(),
            authority: None,
            reviews: Vec::new(),
            constraint_details: Vec::new(),
            source_changes: Vec::new(),
            specifications: Vec::new(),
            next_sequences,
            proposals: Vec::new(),
            assessments: Vec::new(),
            migrated_from_gdd: false,
            preserved_behaviors: Vec::new(),
            source_idea_id: None,
            source_plan_id: None,
            source_plan_slice: None,
            from_defect: None,
            require_certification: None,
            require_test_registry: None,
        }
    }

    pub fn next_id(&mut self, prefix: &str) -> String {
        let entry = self.next_sequences.entry(prefix.to_string()).or_insert(1);
        let num = *entry;
        *entry += 1;
        format!("{prefix}-{num:04}")
    }
}

/// Combined view of a goal's canonical `GoalRecord` and `GoalDetail`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GoalView {
    pub goal: GoalRecord,
    pub detail: GoalDetail,
}

/// Combined view of an outcome and its linked behaviors and goals.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OutcomeDetailView {
    pub outcome: OutcomeRecord,
    pub behaviors: Vec<BehaviorRecord>,
    pub goals: Vec<GoalRecord>,
}

/// Summary status report returned by `RoEngine::status`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StatusReport {
    pub repo_id: String,
    pub repo_name: String,
    pub active_goals: Vec<GoalRecord>,
    pub total_goals: usize,
    pub total_areas: usize,
    pub total_outcomes: usize,
    pub total_ideas: usize,
    pub total_plans: usize,
    pub total_behaviors: usize,
    pub open_work_items: usize,
    pub open_blocking_findings: usize,
    pub pending_decisions: usize,
    pub next: NextAction,
}

/// Deterministic next bounded action selected by `RoEngine::next`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NextAction {
    pub action: String,
    pub goal_id: Option<String>,
    pub subject_id: Option<String>,
    pub reason: String,
    pub human_authorization_required: bool,
    /// One concrete recommended CLI invocation for this row (absent for `idle`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// Pending plan slices (`[{plan, slice, state}]`); always empty until Slice 3.
    #[serde(default)]
    pub plan_slices_pending: Vec<serde_json::Value>,
}

/// Closed 9-value `ro audit` blocker category set.
pub const AUDIT_BLOCKER_CATEGORIES: [&str; 9] = [
    "open_work",
    "blocking_finding",
    "pending_decision",
    "missing_evidence",
    "certification_missing",
    "behavior_integrity",
    "goal_integrity",
    "test_missing",
    "deferred_runtime",
];

/// Traceability and gate audit report for a goal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditReport {
    pub goal_id: String,
    pub ok: bool,
    pub issues: Vec<String>,
    pub checked_paths: Vec<String>,
    pub governed_behaviors: Vec<String>,
    pub verified_behaviors: Vec<String>,
    /// Additive: goal status at audit time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<GoalStatus>,
    /// Additive: always equal to `ok`.
    #[serde(default)]
    pub passed: bool,
    /// Additive: sorted, deduplicated categories drawn from `AUDIT_BLOCKER_CATEGORIES`.
    #[serde(default)]
    pub blocker_categories: Vec<String>,
}

/// Deterministic close-readiness preflight summary for a goal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreflightReport {
    pub goal_id: String,
    pub ok: bool,
    pub status: GoalStatus,
    pub audit: AuditReport,
    pub test_issues: Vec<String>,
    pub certification_issues: Vec<String>,
    pub surfaces_ok: bool,
    pub surfaces_issues: Vec<String>,
    pub git_dirty: bool,
    pub head_commit: Option<String>,
    pub issues: Vec<String>,
}

/// Summary of `ro migrate-from-gdd`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MigrationReport {
    pub source_dir: String,
    pub target_dir: String,
    pub imported_entries: Vec<String>,
    pub skipped_deferred: Vec<String>,
    pub ignored_os_metadata: Vec<String>,
    pub areas_imported: usize,
    pub outcomes_imported: usize,
    pub behaviors_imported: usize,
    pub ideas_imported: usize,
    pub plans_imported: usize,
    pub goals_imported: usize,
    pub events_imported: usize,
    #[serde(default)]
    pub findings_imported: usize,
    #[serde(default)]
    pub decisions_imported: usize,
    #[serde(default)]
    pub evidence_imported: usize,
    #[serde(default)]
    pub reviews_imported: usize,
    #[serde(default)]
    pub certifications_imported: usize,
    #[serde(default)]
    pub secondary_outcomes_imported: usize,
    #[serde(default)]
    pub superseded_work_items_imported: usize,
    #[serde(default)]
    pub defect_behaviors_imported: usize,
    #[serde(default)]
    pub source_changes_imported: usize,
    #[serde(default)]
    pub specifications_imported: usize,
    #[serde(default)]
    pub converted_configs: Vec<String>,
    #[serde(default)]
    pub accounted_legacy_artifacts: Vec<String>,
}

pub fn validate_schema_version(version: &str) -> Result<(), CoreError> {
    if version != STORE_SCHEMA_VERSION {
        return Err(CoreError::SchemaViolation {
            detail: format!(
                "unsupported schema_version {version:?}; expected {STORE_SCHEMA_VERSION:?}"
            ),
        });
    }
    Ok(())
}

pub fn validate_safe_id(label: &str, id: &str) -> Result<(), CoreError> {
    if id.is_empty()
        || id.trim().is_empty()
        || id == "."
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.contains('\0')
    {
        return Err(CoreError::InvalidArgument {
            detail: format!("invalid {label}: {id:?}"),
        });
    }
    Ok(())
}

/// Conflict classification between two recorded behaviors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BehaviorConflictKind {
    Contradiction,
    Duplicate,
}

impl BehaviorConflictKind {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "contradiction" => Ok(Self::Contradiction),
            "duplicate" => Ok(Self::Duplicate),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized behavior conflict kind: {raw:?}"),
            }),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Contradiction => "contradiction",
            Self::Duplicate => "duplicate",
        }
    }
}

/// Lifecycle state of a recorded behavior conflict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BehaviorConflictStatus {
    Active,
    Resolved,
}

/// Canonical conflict record stored under `.ro/behavior-conflicts/<CONF-ID>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BehaviorConflictRecord {
    pub schema_version: String,
    pub id: String,
    pub behavior_id: String,
    pub against_behavior_id: String,
    pub kind: BehaviorConflictKind,
    pub status: BehaviorConflictStatus,
    pub why: String,
    pub reported_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by_behavior_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution_reason: Option<String>,
}

impl BehaviorConflictRecord {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("conflict_id", &self.id)?;
        validate_safe_id("behavior_id", &self.behavior_id)?;
        validate_safe_id("against_behavior_id", &self.against_behavior_id)?;
        if self.behavior_id == self.against_behavior_id {
            return Err(CoreError::InvalidArgument {
                detail: format!(
                    "behavior conflict {} cannot target self behavior {:?}",
                    self.id, self.behavior_id
                ),
            });
        }
        if self.why.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: format!("behavior conflict {} why must not be empty", self.id),
            });
        }
        Ok(())
    }
}

/// Convenience helper for converting a `BehaviorRecord` list into IDs.
pub fn behavior_ids(behaviors: &[BehaviorRecord]) -> Vec<String> {
    behaviors.iter().map(|b| b.behavior_id.clone()).collect()
}

/// Outcome of an audited close-gate evaluation recorded by `ro goal close` or `ro close`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloseAttemptOutcome {
    Passed,
    Refused,
}

impl CloseAttemptOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Passed => "passed",
            Self::Refused => "refused",
        }
    }
}

/// Immutable close-attempt receipt stored under `.ro/close-attempts/<attempt-id>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloseAttemptRecord {
    pub schema_version: String,
    pub attempt_id: String,
    pub sequence: u64,
    pub goal_id: String,
    pub actor: String,
    pub attempted_at: String,
    pub outcome: CloseAttemptOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default)]
    pub reasons: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_commit: Option<String>,
}

impl CloseAttemptRecord {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("attempt_id", &self.attempt_id)?;
        validate_safe_id("goal_id", &self.goal_id)?;
        if self.actor.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: format!("close attempt {} actor must not be empty", self.attempt_id),
            });
        }
        if self.attempted_at.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: format!(
                    "close attempt {} attempted_at must not be empty",
                    self.attempt_id
                ),
            });
        }
        Ok(())
    }
}

/// Structured blocker entry emitted by `ro close-check`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloseCheckIssue {
    pub category: String,
    pub message: String,
}

/// Read-only close-gate verification report emitted by `ro close-check`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloseCheckReport {
    pub goal_id: String,
    pub passed: bool,
    pub status: GoalStatus,
    pub head_commit: Option<String>,
    pub git_dirty: bool,
    pub audit: AuditReport,
    pub test_issues: Vec<String>,
    pub certification_issues: Vec<String>,
    pub surfaces_ok: bool,
    pub surfaces_issues: Vec<String>,
    pub issues: Vec<String>,
    pub structured_issues: Vec<CloseCheckIssue>,
    /// `--source` mode the check ran under.
    pub source: CloseCheckSource,
    /// Always `true`: close-check never persists state.
    pub dry_run: bool,
    /// `passed`, `failed`, or `no_goal`.
    pub outcome: String,
    /// Per-gate verdicts (`targeted_run`: `passed` | `failed` | `not_evaluated`).
    pub gates: BTreeMap<String, String>,
}

/// Closed `ro close-check --source` modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloseCheckSource {
    Cli,
    Hook,
    Ci,
}

impl CloseCheckSource {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "cli" => Ok(Self::Cli),
            "hook" => Ok(Self::Hook),
            "ci" => Ok(Self::Ci),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized close-check --source {raw:?}; expected cli, hook, or ci"),
            }),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cli => "cli",
            Self::Hook => "hook",
            Self::Ci => "ci",
        }
    }
}

/// Lifecycle state of a standalone defect report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BugStatus {
    Open,
    Resolved,
}

/// Standalone defect report stored under `.ro/bugs/<BUG-NNNN>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BugRecord {
    pub schema_version: String,
    pub id: String,
    pub title: String,
    pub description: String,
    pub status: BugStatus,
    pub severity: FindingSeverity,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub behavior_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repro: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
}

impl BugRecord {
    pub fn validate(&self) -> Result<(), CoreError> {
        validate_schema_version(&self.schema_version)?;
        validate_safe_id("bug_id", &self.id)?;
        if self.title.trim().is_empty() || self.description.trim().is_empty() {
            return Err(CoreError::SchemaViolation {
                detail: format!("bug {} title and description must not be empty", self.id),
            });
        }
        Ok(())
    }
}

/// One defect behavior row in the `ro bugs` maintenance view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DefectBehaviorRow {
    pub behavior_id: String,
    pub statement: String,
    pub open_bugs: Vec<String>,
    pub carried_findings: Vec<String>,
    pub remediation_goals: Vec<String>,
}

/// One defect-rooted goal row in the `ro bugs` maintenance view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DefectGoalRow {
    pub goal_id: String,
    pub status: GoalStatus,
    pub bug_ids: Vec<String>,
}

/// `ro bugs [--stranded]` maintenance view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BugsReport {
    pub stranded_only: bool,
    pub defect_behaviors: Vec<DefectBehaviorRow>,
    pub defect_goals: Vec<DefectGoalRow>,
    pub open_bugs: Vec<BugRecord>,
}

// ---------------------------------------------------------------------------
// Batch 2B Slice 4: Multi-suite `.ro/tests.json`, test run receipts, & config set
// ---------------------------------------------------------------------------

/// Single shell-free test suite entry inside `.ro/tests.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TestSuiteConfig {
    pub id: String,
    pub command: Vec<String>,
    #[serde(default)]
    pub path_globs: Vec<String>,
    #[serde(default)]
    pub fallback_coarse: bool,
    #[serde(default)]
    pub api_key_env: Option<String>,
}

/// Normalized closed representation of `.ro/tests.json` (covering both the multi-suite schema
/// and the backwards-compatible single-command schema).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TestsConfigFile {
    pub schema_version: String,
    pub suites: Vec<TestSuiteConfig>,
    #[serde(default)]
    pub test_paths: Vec<String>,
    #[serde(default)]
    pub test_inputs_exclude: Vec<String>,
    /// True when loaded from the backwards-compatible single-command `.ro/tests.json` form.
    #[serde(skip)]
    pub normalized_from_legacy_single: bool,
}

/// Per-path diagnostic produced during targeted vs coarse suite resolution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PathSuiteMatch {
    pub path: String,
    pub matched_suites: Vec<String>,
    pub is_test_file: bool,
    pub excluded_from_inputs: bool,
    pub triggered_coarse_fallback: bool,
}

/// Deterministic resolution of changed workspace paths against configured `.ro/tests.json` suites.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SuiteResolution {
    pub mode: String, // "targeted" | "coarse"
    pub coarse_fallback: bool,
    pub coarse_trigger_paths: Vec<String>,
    pub excluded_paths: Vec<String>,
    pub selected_suites: Vec<TestSuiteConfig>,
    pub per_path: Vec<PathSuiteMatch>,
}

/// Captured result of running one shell-free suite command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SuiteRunResult {
    pub suite_id: String,
    pub command: Vec<String>,
    pub exit_code: Option<i32>,
    pub passed: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Commit-bound test run receipt persisted under `.ro/test-runs/<receipt_id>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TestRunReceiptFile {
    pub schema_version: String,
    pub receipt_id: String,
    pub kind: String, // "targeted" | "coarse" | "all" | "rerun_failed"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_id: Option<String>,
    pub passed: bool,
    pub dirty: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit_sha: Option<String>,
    pub executed_at: String,
    pub sequence: u64,
    #[serde(default)]
    pub close_gate_standing: bool,
    pub suites: Vec<SuiteRunResult>,
}

/// Result of `ro test prune [--goal <G>] [--dry-run]`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TestPruneReport {
    pub dry_run: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_id: Option<String>,
    pub deleted: Vec<String>,
    pub would_delete: Vec<String>,
    pub retained: Vec<String>,
}

/// Closed set of repository default keys supported by `ro config set`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigSetKey {
    DefaultRetryLimit,
    MaxRunSteps,
    RequireCertification,
    RequireTestRegistry,
}

impl ConfigSetKey {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "default_retry_limit" => Ok(Self::DefaultRetryLimit),
            "max_run_steps" => Ok(Self::MaxRunSteps),
            "require_certification" => Ok(Self::RequireCertification),
            "require_test_registry" => Ok(Self::RequireTestRegistry),
            _ => Err(CoreError::InvalidArgument {
                detail: format!(
                    "unrecognized config key {raw:?}; expected one of: default_retry_limit, max_run_steps, require_certification, require_test_registry"
                ),
            }),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::DefaultRetryLimit => "default_retry_limit",
            Self::MaxRunSteps => "max_run_steps",
            Self::RequireCertification => "require_certification",
            Self::RequireTestRegistry => "require_test_registry",
        }
    }
}
