//! Core `.ro/` offline delivery engine, `Clock` trait, `SDEC-08` provenance, `DEL-*@vN`
//! Handoff intake, `code -> behavior -> outcome` traceability, and `.gdd/` importer.
// governs: B-29645faa, B-7e012129, B-f8c74d39

pub use ro_authority;
pub use ro_exec;
pub use ro_store;
pub use ro_surfaces;
pub use suite_contracts;

pub mod acceptance;
pub mod adversarial;
pub mod clock;
pub mod engine;
pub mod error;
pub mod handoff;
pub mod migrate;
pub mod traceability;
pub mod types;
pub mod unicode_nfc;

pub use acceptance::{
    AcceptanceCriterionRow, AcceptanceDecisionRow, AcceptanceFindingRow, AcceptanceOutcomeRow,
    AcceptanceTestsAndCert, BeforeYouAcceptReport, UnlinkedBehaviorRow,
};
pub use clock::{format_unix_secs_utc, now_iso8601, Clock, SystemClock};
pub use engine::{
    detect_git_head_sha, is_inside_git_work_tree, slugify_token, CreateGoalInput,
    IdeaEvaluateInput, IdeaRefineInput, IdeaToGoalInput, PlanCreateInput, PlanEmitResult, RoEngine,
};
pub use error::{CoreError, CoreErrorCode};
pub use types::{
    validate_optional_consequence, AreaRecord, AuditReport, CertificationRecord, CriterionRecord,
    DecisionRecord, DecisionStatus, EvaluationAssessment, EvaluationDimension, EvidenceKind,
    EvidenceRecord, EvidenceVerdict, FindingRecord, FindingSeverity, FindingStatus, GoalDetail,
    GoalView, IdeaAssumption, IdeaEvaluation, IdeaOption, IdeaQuestion, IdeaQuestionStatus,
    IdeaRecord, IdeaStatus, LifecycleStatus, MigrationReport, NextAction, OutcomeDetailView,
    OutcomeRecord, PlanDisposition, PlanRecord, PlanSliceAction, PlanSliceLedger, PlanSliceState,
    PlanStatus, PreflightReport, RepoCapabilities, RepoConfig, StatusReport, TestRegistryEntry,
    TestRunRecord, WorkItemRecord, WorkItemStatus, DEFAULT_WORK_RETRY_LIMIT, RO_CORE_VERSION,
};
