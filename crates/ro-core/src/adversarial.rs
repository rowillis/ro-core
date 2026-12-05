//! Controller-owned adversarial brief assembly and strict `ro-adversarial/1` report validation.
// governs: B-f8c74d39

use std::collections::{BTreeMap, BTreeSet};

use ro_store::atomic::sha256_hex;
use ro_store::store::{BehaviorRecord, EventRecord, GoalRecord};
use serde::{Deserialize, Serialize};

use crate::error::CoreError;
use crate::traceability::path_matches_pattern;
use crate::types::{
    validate_optional_consequence, AuditReport, CertificationRecord, EvidenceKind, EvidenceRecord,
    EvidenceVerdict, FindingSeverity, FindingStatus, GoalDetail, OutcomeRecord,
};

/// Wire protocol identifier for native `ro` advisor review and goal certification reports.
pub const ADVERSARIAL_PROTOCOL_V1: &str = "ro-adversarial/1";

/// Whole-line delimiter starting a framed `ro-adversarial/1` JSON report.
pub const REPORT_BEGIN_MARKER: &str = "RO_REPORT_BEGIN";

/// Whole-line delimiter ending a framed `ro-adversarial/1` JSON report.
pub const REPORT_END_MARKER: &str = "RO_REPORT_END";

/// Closed set of independent adversarial roles supported by native `ro` verification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdversarialRole {
    Advisor,
    Certifier,
}

impl AdversarialRole {
    pub fn parse(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "advisor" => Ok(Self::Advisor),
            "certifier" => Ok(Self::Certifier),
            _ => Err(CoreError::InvalidArgument {
                detail: format!("unrecognized adversarial role {raw:?}; expected advisor, certifier"),
            }),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Advisor => "advisor",
            Self::Certifier => "certifier",
        }
    }
}

/// Closed per-check judgment inside an `ro-adversarial/1` report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CoverageStatus {
    Met,
    NotMet,
}

/// Closed finding severity inside an `ro-adversarial/1` report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdversarialFindingSeverity {
    Blocking,
    Minor,
    Note,
}

/// Closed proposed verdict inside an `ro-adversarial/1` report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposedVerdict {
    Pass,
    Fail,
}

/// Per-criterion or per-constraint coverage assessment from an adversarial agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CoverageItem {
    pub check_id: String,
    pub status: CoverageStatus,
    pub rationale: String,
}

/// Distinct finding or note raised inside an `ro-adversarial/1` report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AdversarialFinding {
    pub severity: AdversarialFindingSeverity,
    pub title: String,
    pub description: String,
    #[serde(default)]
    pub consequence: Option<String>,
    /// Required `Effort to fix` estimate `{effort: trivial|small|medium|large, scope_note?}`;
    /// kept as raw JSON so invalid values yield an `invalid_finding_effort` diagnostic instead
    /// of an opaque parse failure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort_to_fix: Option<serde_json::Value>,
    #[serde(default)]
    pub check_ids: Vec<String>,
    #[serde(default)]
    pub root_cause: Option<String>,
    #[serde(default)]
    pub location: Option<String>,
}

impl AdversarialFinding {
    /// Parsed `effort_to_fix` estimate when present and valid.
    pub fn parsed_effort_to_fix(&self) -> Option<crate::types::EffortToFix> {
        self.effort_to_fix
            .as_ref()
            .and_then(|v| crate::types::validate_effort_to_fix_value(v).ok())
    }
}
/// Strict `ro-adversarial/1` JSON report payload delimited by `RO_REPORT_BEGIN` / `RO_REPORT_END`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AdversarialReport {
    pub protocol: String,
    pub request_id: String,
    pub goal_id: String,
    pub role: AdversarialRole,
    pub complete: bool,
    pub coverage: Vec<CoverageItem>,
    #[serde(default)]
    pub findings: Vec<AdversarialFinding>,
    pub proposed_verdict: ProposedVerdict,
}

/// Deterministic machine-readable diagnostic produced when a report fails strict validation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportDiagnostic {
    pub code: String,
    pub path: String,
    pub message: String,
}

/// Controller-owned adversarial brief with bound identity and required checks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AdversarialBrief {
    pub request_id: String,
    pub goal_id: String,
    pub role: AdversarialRole,
    pub round: u32,
    pub head_commit: Option<String>,
    pub required_check_ids: Vec<String>,
    pub brief_sha256: String,
    pub text: String,
}

/// Validated `ro-adversarial/1` report paired with the controller's authoritative verdict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ValidatedAdversarialReport {
    pub report: AdversarialReport,
    pub effective_verdict: EvidenceVerdict,
    pub blocking_count: usize,
    pub minor_count: usize,
    pub note_count: usize,
    pub transcript_sha256: String,
}

/// Outcome of inspecting a rung's raw text output against an `AdversarialBrief`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReportParseOutcome {
    /// No `RO_REPORT_BEGIN` delimiter line appeared in stdout / assistant output.
    NoAttemptedFrame,
    /// A frame delimiter was attempted, but framing, schema, identity, or semantics failed.
    Invalid {
        diagnostics: Vec<ReportDiagnostic>,
        transcript_sha256: String,
    },
    /// Valid complete report with controller-verified `effective_verdict`.
    Valid(ValidatedAdversarialReport),
}

/// Summary of persisting a validated adversarial report into `.ro/` canonical goal state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AdversarialRecordOutcome {
    pub role: AdversarialRole,
    pub round: u32,
    pub effective_verdict: EvidenceVerdict,
    pub finding_ids: Vec<String>,
    pub notes: Vec<String>,
    pub certification: Option<CertificationRecord>,
    pub evidence: Option<EvidenceRecord>,
}

/// Computes the deterministic ordered constraint check IDs (`CON-*`) from `detail.constraints`.
pub fn required_constraint_check_ids(constraints: &[String]) -> Vec<(String, String)> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(constraints.len());
    for (idx, raw) in constraints.iter().enumerate() {
        let trimmed = raw.trim();
        let candidate = parse_leading_con_id(trimmed);
        let id = match candidate {
            Some(c) if seen.insert(c.clone()) => c,
            _ => {
                let mut n = idx + 1;
                loop {
                    let fallback = format!("CON-{n:04}");
                    if seen.insert(fallback.clone()) {
                        break fallback;
                    }
                    n += 1;
                }
            }
        };
        out.push((id, trimmed.to_string()));
    }
    out
}

fn parse_leading_con_id(s: &str) -> Option<String> {
    let s = s.strip_prefix('[').unwrap_or(s);
    let token: String = s
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if let Some(suffix) = token.strip_prefix("CON-") {
        if !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Some(token);
        }
    }
    None
}

/// Assembles a deterministic controller-owned adversarial brief for `Advisor` or `Certifier`.
// governs: B-bc9951a2
#[allow(clippy::too_many_arguments)]
pub fn assemble_adversarial_brief(
    goal: &GoalRecord,
    detail: &GoalDetail,
    outcomes: &[OutcomeRecord],
    active_behaviors: &[BehaviorRecord],
    audit: &AuditReport,
    events: &[EventRecord],
    role: AdversarialRole,
    head_commit: Option<String>,
    timestamp: &str,
) -> AdversarialBrief {
    let round = match role {
        AdversarialRole::Advisor => detail.review_rounds.saturating_add(1),
        AdversarialRole::Certifier => detail.certification_rounds.saturating_add(1),
    };

    let constraint_pairs = required_constraint_check_ids(&detail.constraints);
    let mut required_check_ids = Vec::with_capacity(detail.criteria.len() + constraint_pairs.len());
    for sc in &detail.criteria {
        required_check_ids.push(sc.id.clone());
    }
    for (cid, _) in &constraint_pairs {
        required_check_ids.push(cid.clone());
    }

    let seed = format!(
        "{}|{}|{}|{}|{}|{}",
        goal.goal_id,
        role.as_str(),
        round,
        timestamp,
        head_commit.as_deref().unwrap_or("none"),
        events.len()
    );
    let request_id = format!(
        "req-{}-r{}-{}",
        role.as_str(),
        round,
        &sha256_hex(seed.as_bytes())[..16]
    );

    let mut out = String::new();
    match role {
        AdversarialRole::Certifier => {
            out.push_str(&format!("Certification brief: {}\n\n", goal.goal_id));
        }
        AdversarialRole::Advisor => {
            out.push_str(&format!("Advisor review brief: {}\n\n", goal.goal_id));
        }
    }

    out.push_str(&format!("- Role: `{}`\n", role.as_str()));
    out.push_str(&format!("- Round: `{round}`\n"));
    out.push_str(&format!("- Request ID: `{request_id}`\n"));
    out.push_str(&format!(
        "- HEAD Commit: `{}`\n",
        head_commit.as_deref().unwrap_or("unknown")
    ));
    out.push_str(&format!("- Goal Title: {}\n", goal.title));
    out.push_str(&format!("- Goal Status: `{:?}`\n\n", goal.status));

    // Outcomes
    out.push_str("## Outcomes\n\n");
    if let Some(linked) = outcomes.iter().find(|o| o.id == goal.outcome_id) {
        out.push_str(&format!(
            "- `{}` ({:?}): {}\n\n",
            linked.id, linked.status, linked.statement
        ));
    } else {
        out.push_str(&format!("- `{}` (unconfirmed/missing record)\n\n", goal.outcome_id));
    }

    // Success Criteria
    out.push_str("## Required Success Criteria\n\n");
    if detail.criteria.is_empty() {
        out.push_str("_None declared._\n\n");
    } else {
        for sc in &detail.criteria {
            out.push_str(&format!(
                "- `{}` (satisfied={}): {}\n",
                sc.id, sc.satisfied, sc.statement
            ));
        }
        out.push('\n');
    }

    // Constraints
    out.push_str("## Required Constraints\n\n");
    if constraint_pairs.is_empty() {
        out.push_str("_None declared._\n\n");
    } else {
        for (cid, text) in &constraint_pairs {
            out.push_str(&format!("- `{cid}`: {text}\n"));
        }
        out.push('\n');
    }

    // Work Items & Changed Paths
    out.push_str("## Work Items & Changed Paths\n\n");
    if detail.work_items.is_empty() {
        out.push_str("_None recorded._\n\n");
    } else {
        let mut changed_paths = BTreeSet::new();
        for w in &detail.work_items {
            out.push_str(&format!(
                "- `{}` ({:?}, {}): {}\n",
                w.id, w.status, w.capability, w.title
            ));
            if let Some(ref claim) = w.claim {
                out.push_str(&format!("  - Claim: {claim}\n"));
            }
            for p in &w.changed_paths {
                changed_paths.insert(p.as_str());
            }
        }
        if !changed_paths.is_empty() {
            out.push_str("- Changed paths:\n");
            for p in changed_paths {
                out.push_str(&format!("  - `{p}`\n"));
            }
        }
        out.push('\n');
    }

    // Governing Behaviors
    out.push_str("## Governing Active Behaviors\n\n");
    let gov_set: BTreeSet<&str> = audit.governed_behaviors.iter().map(String::as_str).collect();
    let mut goal_paths: BTreeSet<String> = BTreeSet::new();
    for raw in audit
        .checked_paths
        .iter()
        .chain(detail.work_items.iter().flat_map(|w| w.paths.iter()))
        .chain(detail.work_items.iter().flat_map(|w| w.changed_paths.iter()))
    {
        let norm = raw.trim().replace('\\', "/");
        let norm = norm.trim_start_matches("./");
        if !norm.is_empty() {
            goal_paths.insert(norm.to_string());
        }
    }
    let mut gov_behaviors: Vec<&BehaviorRecord> = active_behaviors
        .iter()
        .filter(|b| {
            gov_set.contains(b.behavior_id.as_str())
                || b.applies_to
                    .iter()
                    .any(|pat| goal_paths.iter().any(|p| path_matches_pattern(p, pat)))
        })
        .collect();
    gov_behaviors.sort_by(|a, b| a.behavior_id.cmp(&b.behavior_id));
    if gov_behaviors.is_empty() {
        out.push_str("_None matched._\n\n");
    } else {
        for b in gov_behaviors {
            out.push_str(&format!(
                "- `{}` (outcome=`{}`): {}\n  - applies_to: {:?}\n",
                b.behavior_id,
                b.supported_outcome_ids().join(", "),
                b.statement,
                b.applies_to
            ));
        }
        out.push('\n');
    }

    // Tests & Traceability Audit
    out.push_str("## Tests & Traceability at HEAD\n\n");
    if let Some(run) = detail.test_runs.last() {
        out.push_str(&format!(
            "- Latest test run `{}`: passed={}, dirty={}, commit={:?}, summary={}\n",
            run.run_id, run.passed, run.dirty, run.commit_sha, run.summary
        ));
    } else {
        out.push_str("- Latest test run: none recorded\n");
    }
    out.push_str(&format!(
        "- Audit ok={}: checked_paths={}, governed={}, verified={}\n",
        audit.ok,
        audit.checked_paths.len(),
        audit.governed_behaviors.len(),
        audit.verified_behaviors.len()
    ));
    if !audit.issues.is_empty() {
        out.push_str("- Audit issues:\n");
        for issue in &audit.issues {
            out.push_str(&format!("  - {issue}\n"));
        }
    }
    out.push('\n');

    // Prior Findings & Previous Rounds
    let prior_reviews: Vec<&EvidenceRecord> = detail
        .evidence
        .iter()
        .filter(|e| e.kind == EvidenceKind::Review)
        .collect();
    if detail.certification.is_some() || !prior_reviews.is_empty() || !detail.findings.is_empty() {
        out.push_str("## Prior Rounds & Findings (Hunt Siblings Across Tree)\n\n");
        if let Some(ref cert) = detail.certification {
            out.push_str(&format!(
                "- Previous certification `{}`: round={:?}, verdict={:?}, rung={:?}, dirty={}, summary={}\n",
                cert.cert_id, cert.round, cert.verdict, cert.rung, cert.dirty, cert.summary
            ));
        }
        for rev in prior_reviews {
            out.push_str(&format!(
                "- Previous review `{}`: verdict={:?}, subject={}, summary={}\n",
                rev.id, rev.verdict, rev.subject_id, rev.summary
            ));
        }
        for f in &detail.findings {
            out.push_str(&format!(
                "- `{}` ({:?}, {:?}): {} | why={} | consequence={:?} | resolution={:?}\n",
                f.id, f.severity, f.status, f.title, f.why, f.consequence, f.resolution
            ));
        }
        out.push('\n');
    }

    // Instructions & Output Contract
    out.push_str("## Adversarial Verification Instructions\n\n");
    match role {
        AdversarialRole::Certifier => {
            out.push_str(
                "You are an independent read-only adversarial CERTIFIER. Do NOT modify any files or run tests/test runners; judge strictly from code inspection, tests covering the assertions, and the controller-recorded test & audit evidence above.\n",
            );
        }
        AdversarialRole::Advisor => {
            out.push_str(
                "You are an independent read-only adversarial ADVISOR. Do NOT modify any files; inspect code paths, edge cases, input validation, concurrency, security boundaries, and sibling bugs across the repository.\n",
            );
        }
    }
    out.push_str(
        "Check EVERY required check ID listed below. Hunt for ordinary-use failures, silent wrong answers, security or authority holes, missing closed-form input rejections, and sibling occurrences of any root cause across the tree. Report EVERY distinct defect with its practical consequence.\n\n",
    );
    out.push_str(
        "EVERY reported finding (blocking, minor, and note) MUST carry `effort_to_fix`: an estimate of the effort to fix it, `{\"effort\": \"trivial|small|medium|large\", \"scope_note\": \"<optional short scope, e.g. 1-2 files + unit test (~15 min)>\"}`. Reports whose findings omit it or use any other effort value are refused (`invalid_finding_effort`).\n\n",
    );
    out.push_str(&format!(
        "Required check IDs: {}\n\n",
        if required_check_ids.is_empty() {
            "(none)".to_string()
        } else {
            required_check_ids.join(", ")
        }
    ));
    out.push_str("Return one complete JSON envelope bounded by exact whole delimiter lines:\n\n```text\n");
    out.push_str(REPORT_BEGIN_MARKER);
    out.push('\n');
    let template = serde_json::json!({
        "protocol": ADVERSARIAL_PROTOCOL_V1,
        "request_id": request_id,
        "goal_id": goal.goal_id,
        "role": role.as_str(),
        "complete": true,
        "coverage": required_check_ids.iter().map(|cid| serde_json::json!({
            "check_id": cid,
            "status": "met",
            "rationale": "<cite inspected implementation and test evidence>"
        })).collect::<Vec<_>>(),
        "findings": [
            {
                "severity": "blocking",
                "title": "<concise finding title>",
                "description": "<concrete reproduction/code defect>",
                "consequence": "<practical user/security consequence if left unresolved>",
                "effort_to_fix": {
                    "effort": "small",
                    "scope_note": "1-2 files + unit test (~15 min)"
                },
                "check_ids": ["SC-0001"],
                "root_cause": "<optional shared root cause>",
                "location": "<optional file:line>"
            }
        ],
        "proposed_verdict": "pass"
    });
    out.push_str(&serde_json::to_string_pretty(&template).unwrap_or_default());
    out.push('\n');
    out.push_str(REPORT_END_MARKER);
    out.push_str("\n```\n");

    let brief_sha256 = format!("sha256:{}", sha256_hex(out.as_bytes()));
    AdversarialBrief {
        request_id,
        goal_id: goal.goal_id.clone(),
        role,
        round,
        head_commit,
        required_check_ids,
        brief_sha256,
        text: out,
    }
}

/// Parses and validates a raw rung output against the issued `AdversarialBrief`.
///
/// - Zero `RO_REPORT_BEGIN` delimiter lines -> `NoAttemptedFrame` (eligible for fall-through only on non-zero exit/spawn failure).
/// - Duplicate, truncated, malformed JSON, mismatched identity, incomplete coverage, missing/invalid consequences, or inconsistent `fail` verdict -> `Invalid` with deterministically sorted diagnostics (NEVER eligible for fall-through).
/// - Valid report -> `Valid` with controller-computed `effective_verdict` (`Fail` if any coverage item is `not_met` or any finding is `blocking`, overriding a dishonest `proposed_verdict: "pass"`).
// governs: B-a0f76f7c
pub fn parse_and_validate_adversarial_report(
    raw_output: &str,
    brief: &AdversarialBrief,
) -> ReportParseOutcome {
    let transcript_sha256 = format!("sha256:{}", sha256_hex(raw_output.as_bytes()));
    let lines: Vec<&str> = raw_output.split('\n').map(|l| l.trim_end_matches('\r')).collect();

    let begin_indices: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(idx, line)| (*line == REPORT_BEGIN_MARKER).then_some(idx))
        .collect();
    let end_indices: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(idx, line)| (*line == REPORT_END_MARKER).then_some(idx))
        .collect();

    if begin_indices.is_empty() {
        return ReportParseOutcome::NoAttemptedFrame;
    }

    if begin_indices.len() > 1 || end_indices.len() > 1 {
        let mut diagnostics = vec![ReportDiagnostic {
            code: "duplicate_report_frame".to_string(),
            path: "$.frame".to_string(),
            message: format!(
                "expected exactly one {REPORT_BEGIN_MARKER}..{REPORT_END_MARKER} frame; found {} begin and {} end markers",
                begin_indices.len(),
                end_indices.len()
            ),
        }];
        sort_diagnostics(&mut diagnostics);
        return ReportParseOutcome::Invalid {
            diagnostics,
            transcript_sha256,
        };
    }

    let begin_idx = begin_indices[0];
    let Some(&end_idx) = end_indices.first() else {
        let mut diagnostics = vec![ReportDiagnostic {
            code: "truncated_report_frame".to_string(),
            path: "$.frame".to_string(),
            message: format!("found {REPORT_BEGIN_MARKER} without matching {REPORT_END_MARKER}"),
        }];
        sort_diagnostics(&mut diagnostics);
        return ReportParseOutcome::Invalid {
            diagnostics,
            transcript_sha256,
        };
    };

    if end_idx <= begin_idx + 1 {
        let mut diagnostics = vec![ReportDiagnostic {
            code: "truncated_report_frame".to_string(),
            path: "$.frame".to_string(),
            message: format!(
                "{REPORT_END_MARKER} must follow non-empty JSON content after {REPORT_BEGIN_MARKER}"
            ),
        }];
        sort_diagnostics(&mut diagnostics);
        return ReportParseOutcome::Invalid {
            diagnostics,
            transcript_sha256,
        };
    }

    let json_payload = lines[begin_idx + 1..end_idx].join("\n");
    let report: AdversarialReport = match serde_json::from_str(&json_payload) {
        Ok(r) => r,
        Err(err) => {
            let mut diagnostics = vec![ReportDiagnostic {
                code: "malformed_json".to_string(),
                path: "$".to_string(),
                message: format!("failed to parse ro-adversarial/1 JSON payload: {err}"),
            }];
            sort_diagnostics(&mut diagnostics);
            return ReportParseOutcome::Invalid {
                diagnostics,
                transcript_sha256,
            };
        }
    };

    let mut diagnostics = Vec::new();
    if report.protocol != ADVERSARIAL_PROTOCOL_V1 {
        diagnostics.push(ReportDiagnostic {
            code: "unsupported_protocol".to_string(),
            path: "$.protocol".to_string(),
            message: format!(
                "expected protocol {ADVERSARIAL_PROTOCOL_V1:?}, got {:?}",
                report.protocol
            ),
        });
    }
    if report.request_id != brief.request_id {
        diagnostics.push(ReportDiagnostic {
            code: "request_id_mismatch".to_string(),
            path: "$.request_id".to_string(),
            message: format!(
                "expected request_id {:?}, got {:?}",
                brief.request_id, report.request_id
            ),
        });
    }
    if report.goal_id != brief.goal_id {
        diagnostics.push(ReportDiagnostic {
            code: "goal_id_mismatch".to_string(),
            path: "$.goal_id".to_string(),
            message: format!("expected goal_id {:?}, got {:?}", brief.goal_id, report.goal_id),
        });
    }
    if report.role != brief.role {
        diagnostics.push(ReportDiagnostic {
            code: "role_mismatch".to_string(),
            path: "$.role".to_string(),
            message: format!(
                "expected role {:?}, got {:?}",
                brief.role.as_str(),
                report.role.as_str()
            ),
        });
    }
    if !report.complete {
        diagnostics.push(ReportDiagnostic {
            code: "report_incomplete".to_string(),
            path: "$.complete".to_string(),
            message: "report declared complete=false".to_string(),
        });
    }

    let required_set: BTreeSet<&str> = brief.required_check_ids.iter().map(String::as_str).collect();
    let mut covered_counts: BTreeMap<&str, usize> = BTreeMap::new();
    let mut any_not_met = false;

    for (idx, item) in report.coverage.iter().enumerate() {
        *covered_counts.entry(item.check_id.as_str()).or_insert(0) += 1;
        if !required_set.contains(item.check_id.as_str()) {
            diagnostics.push(ReportDiagnostic {
                code: "coverage_unknown_check".to_string(),
                path: format!("$.coverage[{idx}].check_id"),
                message: format!("check_id {:?} is not in brief required checks", item.check_id),
            });
        }
        if item.rationale.trim().is_empty() {
            diagnostics.push(ReportDiagnostic {
                code: "empty_rationale".to_string(),
                path: format!("$.coverage[{idx}].rationale"),
                message: format!("coverage item {:?} has an empty rationale", item.check_id),
            });
        }
        if item.status == CoverageStatus::NotMet {
            any_not_met = true;
        }
    }

    for (&cid, &count) in &covered_counts {
        if count > 1 {
            diagnostics.push(ReportDiagnostic {
                code: "coverage_duplicate".to_string(),
                path: "$.coverage".to_string(),
                message: format!("check_id {cid:?} appears {count} times in coverage"),
            });
        }
    }
    for req_id in &brief.required_check_ids {
        if !covered_counts.contains_key(req_id.as_str()) {
            diagnostics.push(ReportDiagnostic {
                code: "coverage_missing".to_string(),
                path: "$.coverage".to_string(),
                message: format!("required check {req_id:?} is missing from coverage"),
            });
        }
    }

    let mut blocking_count = 0usize;
    let mut minor_count = 0usize;
    let mut note_count = 0usize;

    for (idx, finding) in report.findings.iter().enumerate() {
        match finding.severity {
            AdversarialFindingSeverity::Blocking => blocking_count += 1,
            AdversarialFindingSeverity::Minor => minor_count += 1,
            AdversarialFindingSeverity::Note => note_count += 1,
        }
        if finding.title.trim().is_empty() {
            diagnostics.push(ReportDiagnostic {
                code: "empty_finding_title".to_string(),
                path: format!("$.findings[{idx}].title"),
                message: "finding title must not be empty".to_string(),
            });
        }
        if finding.description.trim().is_empty() {
            diagnostics.push(ReportDiagnostic {
                code: "empty_finding_description".to_string(),
                path: format!("$.findings[{idx}].description"),
                message: "finding description must not be empty".to_string(),
            });
        }
        let require_consequence = matches!(
            finding.severity,
            AdversarialFindingSeverity::Blocking | AdversarialFindingSeverity::Minor
        );
        match finding.consequence.as_deref() {
            None if require_consequence => {
                diagnostics.push(ReportDiagnostic {
                    code: "invalid_finding_consequence".to_string(),
                    path: format!("$.findings[{idx}].consequence"),
                    message: "blocking and minor findings require a non-empty consequence"
                        .to_string(),
                });
            }
            Some(c) if require_consequence => {
                if let Err(err) = validate_optional_consequence(Some(c)) {
                    diagnostics.push(ReportDiagnostic {
                        code: "invalid_finding_consequence".to_string(),
                        path: format!("$.findings[{idx}].consequence"),
                        message: err,
                    });
                }
            }
            Some(c) if !c.trim().is_empty() => {
                if let Err(err) = validate_optional_consequence(Some(c)) {
                    diagnostics.push(ReportDiagnostic {
                        code: "invalid_finding_consequence".to_string(),
                        path: format!("$.findings[{idx}].consequence"),
                        message: err,
                    });
                }
            }
            _ => {}
        }
        for (c_idx, cid) in finding.check_ids.iter().enumerate() {
            if !required_set.contains(cid.as_str()) {
                diagnostics.push(ReportDiagnostic {
                    code: "finding_unknown_check".to_string(),
                    path: format!("$.findings[{idx}].check_ids[{c_idx}]"),
                    message: format!("finding references unknown check_id {cid:?}"),
                });
            }
        }
        match finding.effort_to_fix.as_ref() {
            None | Some(serde_json::Value::Null) => diagnostics.push(ReportDiagnostic {
                code: "invalid_finding_effort".to_string(),
                path: format!("$.findings[{idx}].effort_to_fix"),
                message: "every finding requires effort_to_fix {effort: trivial|small|medium|large, scope_note?}"
                    .to_string(),
            }),
            Some(value) => {
                if let Err(message) = crate::types::validate_effort_to_fix_value(value) {
                    diagnostics.push(ReportDiagnostic {
                        code: "invalid_finding_effort".to_string(),
                        path: format!("$.findings[{idx}].effort_to_fix"),
                        message,
                    });
                }
            }
        }
    }

    if report.proposed_verdict == ProposedVerdict::Fail && !any_not_met && blocking_count == 0 {
        diagnostics.push(ReportDiagnostic {
            code: "inconsistent_fail_without_blocker".to_string(),
            path: "$.proposed_verdict".to_string(),
            message: "proposed_verdict is 'fail' without any not_met check or blocking finding"
                .to_string(),
        });
    }

    if !diagnostics.is_empty() {
        sort_diagnostics(&mut diagnostics);
        return ReportParseOutcome::Invalid {
            diagnostics,
            transcript_sha256,
        };
    }

    let effective_verdict = if any_not_met || blocking_count > 0 {
        EvidenceVerdict::Fail
    } else {
        EvidenceVerdict::Pass
    };

    ReportParseOutcome::Valid(ValidatedAdversarialReport {
        report,
        effective_verdict,
        blocking_count,
        minor_count,
        note_count,
        transcript_sha256,
    })
}

fn sort_diagnostics(diags: &mut [ReportDiagnostic]) {
    diags.sort_by(|a, b| {
        a.code
            .cmp(&b.code)
            .then_with(|| a.path.cmp(&b.path))
            .then_with(|| a.message.cmp(&b.message))
    });
}

/// Converts a validated adversarial finding severity to the canonical `GoalDetail` severity.
pub fn map_finding_severity(sev: AdversarialFindingSeverity) -> Option<FindingSeverity> {
    match sev {
        AdversarialFindingSeverity::Blocking => Some(FindingSeverity::Blocking),
        AdversarialFindingSeverity::Minor => Some(FindingSeverity::Advisory),
        AdversarialFindingSeverity::Note => None,
    }
}

/// Formats a finding's `why` string preserving root cause and source location if provided.
pub fn format_finding_why(f: &AdversarialFinding) -> String {
    let mut parts = vec![f.description.trim().to_string()];
    if let Some(ref rc) = f.root_cause {
        let rc = rc.trim();
        if !rc.is_empty() {
            parts.push(format!("root_cause: {rc}"));
        }
    }
    if let Some(ref loc) = f.location {
        let loc = loc.trim();
        if !loc.is_empty() {
            parts.push(format!("location: {loc}"));
        }
    }
    if !f.check_ids.is_empty() {
        parts.push(format!("checks: {}", f.check_ids.join(", ")));
    }
    parts.join(" | ")
}

/// Helper for summarizing existing open vs resolved findings into brief history if needed.
pub fn summarize_finding_status(status: FindingStatus) -> &'static str {
    match status {
        FindingStatus::Open => "open",
        FindingStatus::Resolved => "resolved",
        FindingStatus::Ignored => "ignored",
        FindingStatus::Waived => "waived",
        FindingStatus::Carried => "carried",
    }
}

// verifies: B-bc9951a2, B-a0f76f7c
#[cfg(test)]
mod tests {
    use super::*;
    use ro_store::store::GoalStatus;
    use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};

    fn sample_goal_and_detail() -> (GoalRecord, GoalDetail, Vec<OutcomeRecord>, AuditReport) {
        let goal = GoalRecord {
            schema_version: "1.0".to_string(),
            goal_id: "GOAL-ADV".to_string(),
            title: "Test adversarial goal".to_string(),
            status: GoalStatus::Active,
            outcome_id: "O-TEST".to_string(),
            provenance: Some(GoalProvenance {
                kind: GoalProvenanceKind::Planned,
                deliverable_ref: Some("DEL-02@v1".to_string()),
                tracker_ref: None,
                accountable_owner: "rodney".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            }),
            created_at: "2026-12-03T00:00:00Z".to_string(),
            updated_at: "2026-12-03T00:00:00Z".to_string(),
        };
        let mut detail = GoalDetail::new("GOAL-ADV");
        detail.criteria.push(crate::types::CriterionRecord {
            id: "SC-0001".to_string(),
            statement: "Widget parses safely".to_string(),
            satisfied: false,
        });
        detail.constraints.push("CON-03 zero shell".to_string());
        detail.constraints.push("Deterministic output".to_string());

        let outcomes = vec![OutcomeRecord {
            schema_version: "1.0".to_string(),
            id: "O-TEST".to_string(),
            statement: "Widget stays safe".to_string(),
            area_id: Some("AREA-1".to_string()),
            status: crate::types::LifecycleStatus::Confirmed,
            version: None,
            success_metrics: vec![],
            created_at: "2026-12-03T00:00:00Z".to_string(),
            updated_at: "2026-12-03T00:00:00Z".to_string(),
        }];
        let audit = AuditReport {
            goal_id: "GOAL-ADV".to_string(),
            ok: true,
            issues: vec![],
            checked_paths: vec!["src/lib.rs".to_string()],
            governed_behaviors: vec![],
            verified_behaviors: vec![],
            status: None,
            passed: true,
            blocker_categories: vec![],
        };
        (goal, detail, outcomes, audit)
    }

    #[test]
    fn closed_adversarial_role_parser_refuses_unknown() {
        assert_eq!(
            AdversarialRole::parse("advisor").unwrap(),
            AdversarialRole::Advisor
        );
        assert_eq!(
            AdversarialRole::parse("certifier").unwrap(),
            AdversarialRole::Certifier
        );
        assert!(matches!(
            AdversarialRole::parse("planner"),
            Err(CoreError::InvalidArgument { .. })
        ));
    }

    #[test]
    fn assemble_brief_starts_with_unambiguous_header_and_check_ids() {
        let (goal, detail, outcomes, audit) = sample_goal_and_detail();
        let adv = assemble_adversarial_brief(
            &goal,
            &detail,
            &outcomes,
            &[],
            &audit,
            &[],
            AdversarialRole::Advisor,
            Some("deadbeef".to_string()),
            "2026-12-03T00:01:00Z",
        );
        assert!(adv.text.starts_with("Advisor review brief: GOAL-ADV\n"));
        assert_eq!(
            adv.required_check_ids,
            vec!["SC-0001", "CON-03", "CON-0002"]
        );

        let cert = assemble_adversarial_brief(
            &goal,
            &detail,
            &outcomes,
            &[],
            &audit,
            &[],
            AdversarialRole::Certifier,
            Some("deadbeef".to_string()),
            "2026-12-03T00:01:00Z",
        );
        assert!(cert.text.starts_with("Certification brief: GOAL-ADV\n"));
        assert!(cert.text.contains("Do NOT modify any files or run tests/test runners"));
        assert!(cert.brief_sha256.starts_with("sha256:"));
        assert_ne!(adv.request_id, cert.request_id);
    }

    #[test]
    fn validator_rejects_framing_identity_coverage_and_consistency_errors() {
        let (goal, detail, outcomes, audit) = sample_goal_and_detail();
        let brief = assemble_adversarial_brief(
            &goal,
            &detail,
            &outcomes,
            &[],
            &audit,
            &[],
            AdversarialRole::Certifier,
            None,
            "2026-12-03T00:01:00Z",
        );

        // No frame -> NoAttemptedFrame
        assert_eq!(
            parse_and_validate_adversarial_report("just plain stdout", &brief),
            ReportParseOutcome::NoAttemptedFrame
        );

        // Truncated frame
        match parse_and_validate_adversarial_report("RO_REPORT_BEGIN\n{\"protocol\":\"ro-adversarial/1\"", &brief) {
            ReportParseOutcome::Invalid { diagnostics, .. } => {
                assert_eq!(diagnostics[0].code, "truncated_report_frame");
            }
            other => panic!("expected truncated Invalid, got {other:?}"),
        }

        // Duplicate frame
        let dup = "RO_REPORT_BEGIN\n{}\nRO_REPORT_END\nRO_REPORT_BEGIN\n{}\nRO_REPORT_END\n";
        match parse_and_validate_adversarial_report(dup, &brief) {
            ReportParseOutcome::Invalid { diagnostics, .. } => {
                assert_eq!(diagnostics[0].code, "duplicate_report_frame");
            }
            other => panic!("expected duplicate Invalid, got {other:?}"),
        }

        // Wrong request_id + missing coverage + incomplete + inconsistent fail
        let bad_payload = format!(
            "{REPORT_BEGIN_MARKER}\n{}\n{REPORT_END_MARKER}\n",
            serde_json::json!({
                "protocol": "ro-adversarial/99",
                "request_id": "wrong-req",
                "goal_id": "GOAL-OTHER",
                "role": "advisor",
                "complete": false,
                "coverage": [
                    { "check_id": "SC-0001", "status": "met", "rationale": "ok" }
                ],
                "findings": [
                    {
                        "severity": "minor",
                        "title": "Minor gap",
                        "description": "Missing edge case",
                        "consequence": "",
                        "effort_to_fix": { "effort": "gigantic" }
                    }
                ],
                "proposed_verdict": "fail"
            })
        );
        match parse_and_validate_adversarial_report(&bad_payload, &brief) {
            ReportParseOutcome::Invalid { diagnostics, .. } => {
                let codes: Vec<&str> = diagnostics.iter().map(|d| d.code.as_str()).collect();
                assert!(codes.contains(&"unsupported_protocol"));
                assert!(codes.contains(&"request_id_mismatch"));
                assert!(codes.contains(&"goal_id_mismatch"));
                assert!(codes.contains(&"role_mismatch"));
                assert!(codes.contains(&"report_incomplete"));
                assert!(codes.contains(&"coverage_missing"));
                assert!(codes.contains(&"invalid_finding_consequence"));
                assert!(codes.contains(&"invalid_finding_effort"));
                assert!(codes.contains(&"inconsistent_fail_without_blocker"));
                // Verify deterministic (code, path, message) sorted order (FIND-0005).
                let mut sorted = diagnostics.clone();
                sorted.sort_by(|a, b| {
                    a.code
                        .cmp(&b.code)
                        .then_with(|| a.path.cmp(&b.path))
                        .then_with(|| a.message.cmp(&b.message))
                });
                assert_eq!(diagnostics, sorted);
            }
            other => panic!("expected Invalid, got {other:?}"),
        }
    }

    #[test]
    fn validator_overrides_dishonest_pass_when_blocker_or_not_met_present() {
        let (goal, detail, outcomes, audit) = sample_goal_and_detail();
        let brief = assemble_adversarial_brief(
            &goal,
            &detail,
            &outcomes,
            &[],
            &audit,
            &[],
            AdversarialRole::Certifier,
            None,
            "2026-12-03T00:01:00Z",
        );

        let dishonest = format!(
            "prose ignored outside frame\r\n{REPORT_BEGIN_MARKER}\r\n{}\r\n{REPORT_END_MARKER}\r\n",
            serde_json::json!({
                "protocol": ADVERSARIAL_PROTOCOL_V1,
                "request_id": brief.request_id,
                "goal_id": "GOAL-ADV",
                "role": "certifier",
                "complete": true,
                "coverage": [
                    { "check_id": "SC-0001", "status": "not_met", "rationale": "Missing guard" },
                    { "check_id": "CON-03", "status": "met", "rationale": "Zero shell checked" },
                    { "check_id": "CON-0002", "status": "met", "rationale": "Deterministic" }
                ],
                "findings": [
                    {
                        "severity": "blocking",
                        "title": "Silent wrong parse",
                        "description": "Accepts garbage input",
                        "consequence": "Corrupts canonical state",
                        "effort_to_fix": { "effort": "large", "scope_note": " rewrite parser " }
                    },
                    {
                        "severity": "note",
                        "title": "Formatting",
                        "description": "Minor comment spacing",
                        "effort_to_fix": { "effort": "trivial" }
                    }
                ],
                "proposed_verdict": "pass"
            })
        );

        match parse_and_validate_adversarial_report(&dishonest, &brief) {
            ReportParseOutcome::Valid(v) => {
                assert_eq!(v.effective_verdict, EvidenceVerdict::Fail);
                assert_eq!(v.blocking_count, 1);
                assert_eq!(v.minor_count, 0);
                assert_eq!(v.note_count, 1);
            }
            other => panic!("expected Valid with Fail override, got {other:?}"),
        }
    }

    #[test]
    fn validator_overrides_dishonest_pass_on_not_met_without_blocking_finding() {
        let (goal, detail, outcomes, audit) = sample_goal_and_detail();
        let brief = assemble_adversarial_brief(
            &goal,
            &detail,
            &outcomes,
            &[],
            &audit,
            &[],
            AdversarialRole::Certifier,
            None,
            "2026-12-03T00:01:00Z",
        );

        let not_met_only = format!(
            "{REPORT_BEGIN_MARKER}\n{}\n{REPORT_END_MARKER}\n",
            serde_json::json!({
                "protocol": ADVERSARIAL_PROTOCOL_V1,
                "request_id": brief.request_id,
                "goal_id": "GOAL-ADV",
                "role": "certifier",
                "complete": true,
                "coverage": [
                    { "check_id": "SC-0001", "status": "not_met", "rationale": "Fails check alone" },
                    { "check_id": "CON-03", "status": "met", "rationale": "Zero shell checked" },
                    { "check_id": "CON-0002", "status": "met", "rationale": "Deterministic" }
                ],
                "findings": [],
                "proposed_verdict": "pass"
            })
        );

        match parse_and_validate_adversarial_report(&not_met_only, &brief) {
            ReportParseOutcome::Valid(v) => {
                assert_eq!(v.blocking_count, 0);
                assert_eq!(v.effective_verdict, EvidenceVerdict::Fail);
            }
            other => panic!("expected Valid with Fail override on not_met-only report, got {other:?}"),
        }
    }

    #[test]
    fn assemble_brief_matches_applies_to_behaviors_without_governs_and_shows_prior_reviews() {
        use ro_store::store::BehaviorStatus;
        use crate::types::{WorkItemRecord, WorkItemStatus, DEFAULT_WORK_RETRY_LIMIT};

        let (goal, mut detail, outcomes, mut audit) = sample_goal_and_detail();
        audit.checked_paths.clear();
        audit.governed_behaviors.clear();
        detail.work_items.push(WorkItemRecord {
            id: "WORK-0001".to_string(),
            title: "Touch auth module".to_string(),
            kind: "code".to_string(),
            capability: "implement".to_string(),
            status: WorkItemStatus::Ready,
            paths: vec!["./src/auth.rs".to_string()],
            changed_paths: vec![],
            claim: None,
            block_reason: None,
            fail_reason: None,
            retry_count: 0,
            retry_limit: DEFAULT_WORK_RETRY_LIMIT,
            superseded_by: None,
            created_at: "2026-12-03T00:00:00Z".to_string(),
            updated_at: "2026-12-03T00:00:00Z".to_string(),
        });
        detail.evidence.push(EvidenceRecord {
            id: "EVD-REV1".to_string(),
            subject_id: "SC-0001".to_string(),
            kind: EvidenceKind::Review,
            verdict: EvidenceVerdict::Pass,
            summary: "Prior advisor pass with zero findings".to_string(),
            actor: "advisor".to_string(),
            commit_sha: None,
            dirty: false,
            admissible: true,
            inadmissible_reason: None,
            inadmissible_at: None,
            inadmissible_by: None,
            created_at: "2026-12-03T00:00:30Z".to_string(),
        });

        let active_behaviors = vec![
            BehaviorRecord {
                schema_version: "1.0".to_string(),
                behavior_id: "B-auth01".to_string(),
                outcome_id: "O-TEST".to_string(),
                supports: Vec::new(),
                statement: "Reject expired tokens".to_string(),
                status: BehaviorStatus::Active,
                applies_to: vec!["src/auth.rs".to_string()],
                last_acknowledged: None,
                created_at: "2026-12-03T00:00:00Z".to_string(),
                updated_at: "2026-12-03T00:00:00Z".to_string(),
            },
            BehaviorRecord {
                schema_version: "1.0".to_string(),
                behavior_id: "B-other".to_string(),
                outcome_id: "O-TEST".to_string(),
                supports: Vec::new(),
                statement: "Unrelated behavior".to_string(),
                status: BehaviorStatus::Active,
                applies_to: vec!["src/unrelated.rs".to_string()],
                last_acknowledged: None,
                created_at: "2026-12-03T00:00:00Z".to_string(),
                updated_at: "2026-12-03T00:00:00Z".to_string(),
            },
        ];

        let brief = assemble_adversarial_brief(
            &goal,
            &detail,
            &outcomes,
            &active_behaviors,
            &audit,
            &[],
            AdversarialRole::Advisor,
            None,
            "2026-12-03T00:01:00Z",
        );
        assert!(brief.text.contains("B-auth01"));
        assert!(brief.text.contains("Reject expired tokens"));
        assert!(!brief.text.contains("B-other"));
        assert!(brief.text.contains("## Prior Rounds & Findings"));
        assert!(brief.text.contains("EVD-REV1"));
        assert!(brief.text.contains("Prior advisor pass with zero findings"));
    }
}
