//! Structured Markdown **Before you accept** report generation and auditing.
// governs: B-e329adf1, B-1c3cce70, B-945b55cd, B-f8c74d39

use std::collections::{BTreeMap, BTreeSet};

use ro_store::atomic::sha256_hex;
use ro_store::store::{BehaviorRecord, EventRecord, GoalRecord, GoalStatus};
use serde::{Deserialize, Serialize};

use crate::traceability::path_matches_pattern;
use crate::types::{
    AuditReport, BehaviorConflictKind, BehaviorConflictRecord, CertificationRecord, DecisionStatus,
    EffortToFix, FindingRecord, FindingSeverity, FindingStatus, GoalDetail, LifecycleStatus, OutcomeRecord,
    TestRunRecord,
};
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptanceOutcomeRow {
    pub id: String,
    pub area_id: Option<String>,
    pub status: String,
    pub statement: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptanceCriterionRow {
    pub id: String,
    pub satisfied: bool,
    pub statement: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptanceTestsAndCert {
    pub latest_test_run: Option<TestRunRecord>,
    pub test_issues: Vec<String>,
    pub certification: Option<CertificationRecord>,
    pub certification_issues: Vec<String>,
    pub audit_issues: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptanceFindingRow {
    pub id: String,
    pub title: String,
    pub severity: FindingSeverity,
    pub status: FindingStatus,
    pub why: String,
    #[serde(default)]
    pub resolution: Option<String>,
    pub consequence: Option<String>,
    pub consequence_missing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort_to_fix: Option<EffortToFix>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_to_goal_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_target_finding_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_to_behavior_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UnlinkedBehaviorRow {
    pub behavior_id: String,
    pub outcome_id: String,
    pub statement: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptanceDecisionRow {
    pub id: String,
    pub question: String,
    pub status: DecisionStatus,
    pub requires_human: bool,
    pub selected_option: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AcceptanceBehaviorConflictRow {
    pub id: String,
    pub behavior_id: String,
    pub against_behavior_id: String,
    pub kind: BehaviorConflictKind,
    pub why: String,
}

/// Deterministic, human-readable **Before you accept** report for a goal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BeforeYouAcceptReport {
    pub goal_id: String,
    pub title: String,
    pub status: GoalStatus,
    pub outcome_id: String,
    pub outcome_statement: String,
    pub digest: String,
    pub markdown: String,
    pub outcomes: Vec<AcceptanceOutcomeRow>,
    pub criteria: Vec<AcceptanceCriterionRow>,
    pub tests_and_certification: AcceptanceTestsAndCert,
    pub non_blocking_findings: Vec<AcceptanceFindingRow>,
    #[serde(default)]
    pub ignored_blocking_findings: Vec<AcceptanceFindingRow>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waived_findings: Vec<AcceptanceFindingRow>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub carried_findings: Vec<AcceptanceFindingRow>,
    pub uncovered_code_paths: Vec<String>,
    pub unlinked_behaviors: Vec<UnlinkedBehaviorRow>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub active_behavior_conflicts: Vec<AcceptanceBehaviorConflictRow>,
    pub decisions: Vec<AcceptanceDecisionRow>,
}

pub fn is_metadata_rel_path(raw: &str) -> bool {
    let mut norm = raw.trim().replace('\\', "/");
    while let Some(stripped) = norm.strip_prefix("./") {
        norm = stripped.to_string();
    }
    let first = norm.trim_start_matches('/').split('/').next().unwrap_or("");
    first.eq_ignore_ascii_case(".ro") || first.eq_ignore_ascii_case(".gdd")
}

fn lifecycle_status_str(status: LifecycleStatus) -> &'static str {
    match status {
        LifecycleStatus::Proposed => "proposed",
        LifecycleStatus::Confirmed => "confirmed",
        LifecycleStatus::Retired => "retired",
        LifecycleStatus::Rejected => "rejected",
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

fn finding_status_str(status: FindingStatus) -> &'static str {
    match status {
        FindingStatus::Open => "open",
        FindingStatus::Resolved => "resolved",
        FindingStatus::Ignored => "ignored",
        FindingStatus::Waived => "waived",
        FindingStatus::Carried => "carried",
    }
}

fn decision_status_str(status: DecisionStatus) -> &'static str {
    match status {
        DecisionStatus::Pending => "pending",
        DecisionStatus::Resolved => "resolved",
    }
}

fn md_cell(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace(['\n', '\r'], " ")
        .replace('|', "\\|")
        .trim()
        .to_string()
}

// governs: B-74ab0d91
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_before_you_accept_report(
    goal: &GoalRecord,
    detail: &GoalDetail,
    outcomes_list: &[OutcomeRecord],
    active_behaviors: &[BehaviorRecord],
    active_conflicts: &[BehaviorConflictRecord],
    audit: &AuditReport,
    events: &[EventRecord],
    test_issues: Vec<String>,
    certification_issues: Vec<String>,
) -> BeforeYouAcceptReport {
    let outcome_map: BTreeMap<String, OutcomeRecord> = outcomes_list
        .iter()
        .map(|o| (o.id.clone(), o.clone()))
        .collect();

    let primary_outcome_statement = outcome_map
        .get(&goal.outcome_id)
        .map(|o| o.statement.clone())
        .unwrap_or_else(|| format!("Missing outcome ({})", goal.outcome_id));

    let mut outcome_ids = BTreeSet::new();
    if !goal.outcome_id.trim().is_empty() {
        outcome_ids.insert(goal.outcome_id.clone());
    }
    for sec in &detail.secondary_outcomes {
        if !sec.trim().is_empty() {
            outcome_ids.insert(sec.clone());
        }
    }
    for o in outcomes_list {
        if o.id == goal.outcome_id {
            outcome_ids.insert(o.id.clone());
        }
    }
    // Include outcomes linked by active behaviors governing this goal's changed non-metadata paths.
    let mut non_metadata_changed: BTreeSet<String> = BTreeSet::new();
    for work in &detail.work_items {
        for raw_path in &work.changed_paths {
            let mut trimmed = raw_path.trim().replace('\\', "/");
            while let Some(stripped) = trimmed.strip_prefix("./") {
                trimmed = stripped.to_string();
            }
            if !trimmed.is_empty() && !is_metadata_rel_path(&trimmed) {
                non_metadata_changed.insert(trimmed);
            }
        }
    }

    let mut uncovered_code_paths = Vec::new();
    for rel_path in &non_metadata_changed {
        let mut matched_any = false;
        for b in active_behaviors {
            if b.applies_to
                .iter()
                .any(|pat| path_matches_pattern(rel_path, pat))
            {
                matched_any = true;
                for oid in b.supported_outcome_ids() {
                    if outcome_map.contains_key(oid) {
                        outcome_ids.insert(oid.to_string());
                    }
                }
            }
        }
        if !matched_any {
            uncovered_code_paths.push(rel_path.clone());
        }
    }

    let outcomes: Vec<AcceptanceOutcomeRow> = outcome_ids
        .into_iter()
        .map(|id| match outcome_map.get(&id) {
            Some(o) => AcceptanceOutcomeRow {
                id,
                area_id: o.area_id.clone(),
                status: lifecycle_status_str(o.status).to_string(),
                statement: o.statement.clone(),
            },
            None => AcceptanceOutcomeRow {
                id: id.clone(),
                area_id: None,
                status: "missing".to_string(),
                statement: format!("Outcome {id} not found in .ro/outcomes/"),
            },
        })
        .collect();

    let mut criteria: Vec<AcceptanceCriterionRow> = detail
        .criteria
        .iter()
        .map(|c| AcceptanceCriterionRow {
            id: c.id.clone(),
            satisfied: c.satisfied,
            statement: c.statement.clone(),
        })
        .collect();
    criteria.sort_by(|a, b| a.id.cmp(&b.id));

    let mut non_blocking_findings: Vec<AcceptanceFindingRow> = detail
        .findings
        .iter()
        .filter(|f| {
            f.severity == FindingSeverity::Advisory
                && matches!(f.status, FindingStatus::Open | FindingStatus::Ignored)
        })
        .map(to_finding_row)
        .collect();
    non_blocking_findings.sort_by(|a, b| a.id.cmp(&b.id));

    let mut ignored_blocking_findings: Vec<AcceptanceFindingRow> = detail
        .findings
        .iter()
        .filter(|f| {
            f.severity == FindingSeverity::Blocking && f.status == FindingStatus::Ignored
        })
        .map(to_finding_row)
        .collect();
    ignored_blocking_findings.sort_by(|a, b| a.id.cmp(&b.id));

    let mut waived_findings: Vec<AcceptanceFindingRow> = detail
        .findings
        .iter()
        .filter(|f| f.status == FindingStatus::Waived)
        .map(to_finding_row)
        .collect();
    waived_findings.sort_by(|a, b| a.id.cmp(&b.id));

    let mut carried_findings: Vec<AcceptanceFindingRow> = detail
        .findings
        .iter()
        .filter(|f| f.status == FindingStatus::Carried)
        .map(to_finding_row)
        .collect();
    carried_findings.sort_by(|a, b| a.id.cmp(&b.id));

    let mut unlinked_behaviors: Vec<UnlinkedBehaviorRow> = Vec::new();
    for b in active_behaviors {
        let supported = b.supported_outcome_ids();
        if supported.is_empty() {
            unlinked_behaviors.push(UnlinkedBehaviorRow {
                behavior_id: b.behavior_id.clone(),
                outcome_id: b.outcome_id.clone(),
                statement: b.statement.clone(),
                reason: "empty_outcome_id".to_string(),
            });
            continue;
        }
        for oid in supported {
            let reason = if oid.trim().is_empty() {
                Some("empty_outcome_id")
            } else {
                match outcome_map.get(oid) {
                    None => Some("missing_outcome"),
                    Some(o) if o.status != LifecycleStatus::Confirmed => {
                        Some("unconfirmed_outcome")
                    }
                    Some(_) => None,
                }
            };
            if let Some(r) = reason {
                unlinked_behaviors.push(UnlinkedBehaviorRow {
                    behavior_id: b.behavior_id.clone(),
                    outcome_id: oid.to_string(),
                    statement: b.statement.clone(),
                    reason: r.to_string(),
                });
            }
        }
    }
    unlinked_behaviors.sort_by(|a, b| {
        a.behavior_id
            .cmp(&b.behavior_id)
            .then_with(|| a.outcome_id.cmp(&b.outcome_id))
    });

    let mut decisions: Vec<AcceptanceDecisionRow> = detail
        .decisions
        .iter()
        .map(|d| AcceptanceDecisionRow {
            id: d.id.clone(),
            question: d.question.clone(),
            status: d.status,
            requires_human: d.requires_human,
            selected_option: d.selected_option.clone(),
        })
        .collect();
    decisions.sort_by(|a, b| a.id.cmp(&b.id));

    let open_blocking_count = detail
        .findings
        .iter()
        .filter(|f| f.severity == FindingSeverity::Blocking && f.status == FindingStatus::Open)
        .count();
    let pending_decisions_count = decisions
        .iter()
        .filter(|d| d.status == DecisionStatus::Pending)
        .count();

    let tests_and_certification = AcceptanceTestsAndCert {
        latest_test_run: detail.test_runs.last().cloned(),
        test_issues,
        certification: detail.certification.clone(),
        certification_issues,
        audit_issues: audit.issues.clone(),
    };

    let mut active_behavior_conflicts: Vec<AcceptanceBehaviorConflictRow> = active_conflicts
        .iter()
        .map(|c| AcceptanceBehaviorConflictRow {
            id: c.id.clone(),
            behavior_id: c.behavior_id.clone(),
            against_behavior_id: c.against_behavior_id.clone(),
            kind: c.kind,
            why: c.why.clone(),
        })
        .collect();
    active_behavior_conflicts.sort_by(|a, b| a.id.cmp(&b.id));

    let markdown = render_acceptance_markdown(
        goal,
        &primary_outcome_statement,
        open_blocking_count,
        pending_decisions_count,
        &outcomes,
        &criteria,
        &tests_and_certification,
        &non_blocking_findings,
        &ignored_blocking_findings,
        &waived_findings,
        &carried_findings,
        &uncovered_code_paths,
        &unlinked_behaviors,
        &active_behavior_conflicts,
        &decisions,
        events.len(),
    );
    let normalized_lf = markdown.replace("\r\n", "\n");
    let digest = format!("sha256:{}", sha256_hex(normalized_lf.as_bytes()));

    BeforeYouAcceptReport {
        goal_id: goal.goal_id.clone(),
        title: goal.title.clone(),
        status: goal.status,
        outcome_id: goal.outcome_id.clone(),
        outcome_statement: primary_outcome_statement,
        digest,
        markdown: normalized_lf,
        outcomes,
        criteria,
        tests_and_certification,
        non_blocking_findings,
        ignored_blocking_findings,
        waived_findings,
        carried_findings,
        uncovered_code_paths,
        unlinked_behaviors,
        active_behavior_conflicts,
        decisions,
    }
}

fn to_finding_row(f: &FindingRecord) -> AcceptanceFindingRow {
    AcceptanceFindingRow {
        id: f.id.clone(),
        title: f.title.clone(),
        severity: f.severity,
        status: f.status,
        why: f.why.clone(),
        resolution: f.resolution.clone(),
        consequence: f.consequence.clone(),
        consequence_missing: f
            .consequence
            .as_deref()
            .is_none_or(|s| s.trim().is_empty()),
        effort_to_fix: f.effort_to_fix.clone(),
        decision_id: f.decision_id.clone(),
        carried_to_goal_id: f.carried_to_goal_id.clone(),
        carried_target_finding_id: f.carried_target_finding_id.clone(),
        carried_to_behavior_id: f.carried_to_behavior_id.clone(),
    }
}

fn format_effort_cell(effort: Option<&EffortToFix>) -> String {
    match effort {
        Some(e) => md_cell(&e.display()),
        None => "-".to_string(),
    }
}

fn format_consequence_cell(consequence: Option<&str>) -> String {
    match consequence {
        Some(text) if !text.trim().is_empty() => md_cell(text),
        _ => "**MISSING CONSEQUENCE** (add via `--consequence`)".to_string(),
    }
}

#[allow(clippy::too_many_arguments)]
fn render_acceptance_markdown(
    goal: &GoalRecord,
    primary_outcome_statement: &str,
    open_blocking_count: usize,
    pending_decisions_count: usize,
    outcomes: &[AcceptanceOutcomeRow],
    criteria: &[AcceptanceCriterionRow],
    tests_and_cert: &AcceptanceTestsAndCert,
    non_blocking_findings: &[AcceptanceFindingRow],
    ignored_blocking_findings: &[AcceptanceFindingRow],
    waived_findings: &[AcceptanceFindingRow],
    carried_findings: &[AcceptanceFindingRow],
    uncovered_code_paths: &[String],
    unlinked_behaviors: &[UnlinkedBehaviorRow],
    active_behavior_conflicts: &[AcceptanceBehaviorConflictRow],
    decisions: &[AcceptanceDecisionRow],
    event_count: usize,
) -> String {
    let mut out = String::new();
    let missing_consequence_count = non_blocking_findings
        .iter()
        .filter(|f| f.consequence_missing)
        .count();
    let ignored_blocking_missing_consequence = ignored_blocking_findings
        .iter()
        .filter(|f| f.consequence_missing)
        .count();

    out.push_str(&format!(
        "# Before You Accept: {} ({})\n\n",
        md_cell(&goal.title),
        md_cell(&goal.goal_id)
    ));

    out.push_str("## Summary\n\n");
    out.push_str("| Field | Value |\n");
    out.push_str("| --- | --- |\n");
    out.push_str(&format!("| Goal | {} (`{}`) |\n", md_cell(&goal.title), md_cell(&goal.goal_id)));
    out.push_str(&format!("| Status | `{}` |\n", goal_status_str(goal.status)));
    out.push_str(&format!(
        "| Primary Outcome | {} (`{}`) |\n",
        md_cell(primary_outcome_statement),
        md_cell(&goal.outcome_id)
    ));
    out.push_str(&format!("| Canonical Events Recorded | {} |\n", event_count));
    out.push_str(&format!("| Open Blocking Findings | {} |\n", open_blocking_count));
    out.push_str(&format!(
        "| Ignored Blocking Findings | {} ({} missing consequence) |\n",
        ignored_blocking_findings.len(),
        ignored_blocking_missing_consequence
    ));
    out.push_str(&format!("| Pending Decisions | {} |\n", pending_decisions_count));
    out.push_str(&format!(
        "| Unresolved Non-Blocking Findings | {} ({} missing consequence) |\n",
        non_blocking_findings.len(),
        missing_consequence_count
    ));
    out.push_str(&format!(
        "| Uncovered Changed Code Paths | {} |\n",
        uncovered_code_paths.len()
    ));
    out.push_str(&format!(
        "| Unlinked Active Behaviors | {} |\n\n",
        unlinked_behaviors.len()
    ));

    out.push_str("## Outcomes\n\n");
    if outcomes.is_empty() {
        out.push_str("_None recorded._\n\n");
    } else {
        out.push_str("| ID | Area | Status | Statement |\n");
        out.push_str("| --- | --- | --- | --- |\n");
        for row in outcomes {
            out.push_str(&format!(
                "| `{}` | `{}` | `{}` | {} |\n",
                md_cell(&row.id),
                md_cell(row.area_id.as_deref().unwrap_or("-")),
                md_cell(&row.status),
                md_cell(&row.statement)
            ));
        }
        out.push('\n');
    }

    out.push_str("## Success Criteria\n\n");
    if criteria.is_empty() {
        out.push_str("_None recorded._\n\n");
    } else {
        out.push_str("| ID | Satisfied | Statement |\n");
        out.push_str("| --- | --- | --- |\n");
        for row in criteria {
            out.push_str(&format!(
                "| `{}` | `{}` | {} |\n",
                md_cell(&row.id),
                if row.satisfied { "yes" } else { "no" },
                md_cell(&row.statement)
            ));
        }
        out.push('\n');
    }

    out.push_str("## Tests & Certification\n\n");
    out.push_str("| Check | State | Details |\n");
    out.push_str("| --- | --- | --- |\n");
    match &tests_and_cert.latest_test_run {
        Some(run) => out.push_str(&format!(
            "| Latest Test Run | `{}` | `{}` (`passed={}`, `dirty={}`): {} |\n",
            if tests_and_cert.test_issues.is_empty() {
                "pass"
            } else {
                "attention_required"
            },
            md_cell(&run.run_id),
            run.passed,
            run.dirty,
            if tests_and_cert.test_issues.is_empty() {
                md_cell(&run.summary)
            } else {
                md_cell(&tests_and_cert.test_issues.join("; "))
            }
        )),
        None => out.push_str("| Latest Test Run | `missing` | No test run recorded |\n"),
    }
    match &tests_and_cert.certification {
        Some(cert) => out.push_str(&format!(
            "| Certification | `{}` | `{}` (`{:?}`, `dirty={}`): {} |\n",
            if tests_and_cert.certification_issues.is_empty() {
                "pass"
            } else {
                "attention_required"
            },
            md_cell(&cert.cert_id),
            cert.verdict,
            cert.dirty,
            if tests_and_cert.certification_issues.is_empty() {
                md_cell(&cert.summary)
            } else {
                md_cell(&tests_and_cert.certification_issues.join("; "))
            }
        )),
        None => out.push_str("| Certification | `missing` | No certification recorded |\n"),
    }
    out.push_str(&format!(
        "| Traceability Audit | `{}` | {} |\n\n",
        if tests_and_cert.audit_issues.is_empty() {
            "pass"
        } else {
            "fail"
        },
        if tests_and_cert.audit_issues.is_empty() {
            "All work items and changed paths satisfy traceability anchors".to_string()
        } else {
            md_cell(&tests_and_cert.audit_issues.join("; "))
        }
    ));
    // governs: B-362d9391
    if let Some(ref cert) = tests_and_cert.certification {
        if !cert.notes.is_empty() {
            out.push_str("### Certification Notes\n\n");
            for note in &cert.notes {
                out.push_str(&format!("- {}\n", md_cell(note)));
            }
            out.push('\n');
        }
    }

    out.push_str("## Non-Blocking Findings & Unresolved Consequences\n\n");
    // Legacy findings without an estimate keep the exact historical table (and digest).
    let show_effort = non_blocking_findings.iter().any(|f| f.effort_to_fix.is_some());
    let show_effort_ignored = ignored_blocking_findings
        .iter()
        .any(|f| f.effort_to_fix.is_some());
    if non_blocking_findings.is_empty() {
        out.push_str("_None — zero unresolved non-blocking findings._\n\n");
    } else {
        out.push_str(if show_effort {
            "| ID | Status | Title | Why | Consequence if Left Unresolved | Effort to fix |\n"
        } else {
            "| ID | Status | Title | Why | Consequence if Left Unresolved |\n"
        });
        out.push_str(if show_effort {
            "| --- | --- | --- | --- | --- | --- |\n"
        } else {
            "| --- | --- | --- | --- | --- |\n"
        });
        for f in non_blocking_findings {
            let consequence_cell = format_consequence_cell(f.consequence.as_deref());
            out.push_str(&format!(
                "| `{}` | `{}` | {} | {} | {} |",
                md_cell(&f.id),
                finding_status_str(f.status),
                md_cell(&f.title),
                md_cell(&f.why),
                consequence_cell
            ));
            if show_effort {
                out.push_str(&format!(" {} |", format_effort_cell(f.effort_to_fix.as_ref())));
            }
            out.push('\n');
        }
        out.push('\n');
    }

    out.push_str("## Ignored Blocking Findings\n\n");
    if ignored_blocking_findings.is_empty() {
        out.push_str("_None — zero ignored blocking findings._\n\n");
    } else {
        out.push_str(if show_effort_ignored {
            "| ID | Title | Why | Ignore Rationale | Consequence if Left Unresolved | Effort to fix |\n"
        } else {
            "| ID | Title | Why | Ignore Rationale | Consequence if Left Unresolved |\n"
        });
        out.push_str(if show_effort_ignored {
            "| --- | --- | --- | --- | --- | --- |\n"
        } else {
            "| --- | --- | --- | --- | --- |\n"
        });
        for f in ignored_blocking_findings {
            let rationale_cell = md_cell(f.resolution.as_deref().unwrap_or("-"));
            let consequence_cell = format_consequence_cell(f.consequence.as_deref());
            out.push_str(&format!(
                "| `{}` | {} | {} | {} | {} |",
                md_cell(&f.id),
                md_cell(&f.title),
                md_cell(&f.why),
                rationale_cell,
                consequence_cell
            ));
            if show_effort_ignored {
                out.push_str(&format!(" {} |", format_effort_cell(f.effort_to_fix.as_ref())));
            }
            out.push('\n');
        }
        out.push('\n');
    }

    if !waived_findings.is_empty() {
        let show_effort_waived = waived_findings.iter().any(|f| f.effort_to_fix.is_some());
        out.push_str("## Waived Findings\n\n");
        out.push_str(if show_effort_waived {
            "| ID | Severity | Title | Why | Decision | Waiver Rationale | Effort to fix |\n"
        } else {
            "| ID | Severity | Title | Why | Decision | Waiver Rationale |\n"
        });
        out.push_str(if show_effort_waived {
            "| --- | --- | --- | --- | --- | --- | --- |\n"
        } else {
            "| --- | --- | --- | --- | --- | --- |\n"
        });
        for f in waived_findings {
            let severity_cell = match f.severity {
                FindingSeverity::Blocking => "blocking",
                FindingSeverity::Advisory => "advisory",
            };
            let decision_cell = f.decision_id.as_deref().unwrap_or("-");
            let rationale_cell = md_cell(f.resolution.as_deref().unwrap_or("-"));
            out.push_str(&format!(
                "| `{}` | `{}` | {} | {} | `{}` | {} |",
                md_cell(&f.id),
                severity_cell,
                md_cell(&f.title),
                md_cell(&f.why),
                md_cell(decision_cell),
                rationale_cell
            ));
            if show_effort_waived {
                out.push_str(&format!(" {} |", format_effort_cell(f.effort_to_fix.as_ref())));
            }
            out.push('\n');
        }
        out.push('\n');
    }

    if !carried_findings.is_empty() {
        let show_effort_carried = carried_findings.iter().any(|f| f.effort_to_fix.is_some());
        out.push_str("## Carried Findings\n\n");
        out.push_str(if show_effort_carried {
            "| ID | Title | Why | Carried Target | Rationale | Effort to fix |\n"
        } else {
            "| ID | Title | Why | Carried Target | Rationale |\n"
        });
        out.push_str(if show_effort_carried {
            "| --- | --- | --- | --- | --- | --- |\n"
        } else {
            "| --- | --- | --- | --- | --- |\n"
        });
        for f in carried_findings {
            let target_cell = match (
                f.carried_to_goal_id.as_deref(),
                f.carried_target_finding_id.as_deref(),
                f.carried_to_behavior_id.as_deref(),
            ) {
                (Some(gid), Some(fid), _) => format!("goal `{}` (`{}`)", md_cell(gid), md_cell(fid)),
                (Some(gid), None, _) => format!("goal `{}`", md_cell(gid)),
                (_, _, Some(bid)) => format!("behavior `{}`", md_cell(bid)),
                _ => "-".to_string(),
            };
            let rationale_cell = md_cell(f.resolution.as_deref().unwrap_or("-"));
            out.push_str(&format!(
                "| `{}` | {} | {} | {} | {} |",
                md_cell(&f.id),
                md_cell(&f.title),
                md_cell(&f.why),
                target_cell,
                rationale_cell
            ));
            if show_effort_carried {
                out.push_str(&format!(" {} |", format_effort_cell(f.effort_to_fix.as_ref())));
            }
            out.push('\n');
        }
        out.push('\n');
    }

    out.push_str("## Uncovered Changed Code Paths\n\n");
    if uncovered_code_paths.is_empty() {
        out.push_str("_None — every changed non-metadata code path matches an active governing behavior._\n\n");
    } else {
        out.push_str("| Code Path | Coverage Gap |\n");
        out.push_str("| --- | --- |\n");
        for path in uncovered_code_paths {
            out.push_str(&format!(
                "| `{}` | No active `BehaviorRecord.applies_to` glob matches this changed file |\n",
                md_cell(path)
            ));
        }
        out.push('\n');
    }

    out.push_str("## Unlinked Active Behaviors\n\n");
    if unlinked_behaviors.is_empty() {
        out.push_str("_None — every active behavior links cleanly to a confirmed outcome._\n\n");
    } else {
        out.push_str("| Behavior ID | Outcome ID | Issue | Statement |\n");
        out.push_str("| --- | --- | --- | --- |\n");
        for b in unlinked_behaviors {
            out.push_str(&format!(
                "| `{}` | `{}` | `{}` | {} |\n",
                md_cell(&b.behavior_id),
                if b.outcome_id.trim().is_empty() {
                    "-".to_string()
                } else {
                    md_cell(&b.outcome_id)
                },
                md_cell(&b.reason),
                md_cell(&b.statement)
            ));
        }
        out.push('\n');
    }

    if !active_behavior_conflicts.is_empty() {
        out.push_str("## Active Behavior Conflicts\n\n");
        out.push_str("| Conflict ID | Behavior | Against | Kind | Why |\n");
        out.push_str("| --- | --- | --- | --- | --- |\n");
        for conflict in active_behavior_conflicts {
            out.push_str(&format!(
                "| `{}` | `{}` | `{}` | `{}` | {} |\n",
                md_cell(&conflict.id),
                md_cell(&conflict.behavior_id),
                md_cell(&conflict.against_behavior_id),
                md_cell(conflict.kind.as_str()),
                md_cell(&conflict.why),
            ));
        }
        out.push('\n');
    }

    out.push_str("## Decisions\n\n");
    if decisions.is_empty() {
        out.push_str("_None recorded._\n");
    } else {
        out.push_str("| ID | Status | Requires Human | Question | Selected Option |\n");
        out.push_str("| --- | --- | --- | --- | --- |\n");
        for d in decisions {
            out.push_str(&format!(
                "| `{}` | `{}` | `{}` | {} | {} |\n",
                md_cell(&d.id),
                decision_status_str(d.status),
                if d.requires_human { "yes" } else { "no" },
                md_cell(&d.question),
                md_cell(d.selected_option.as_deref().unwrap_or("-"))
            ));
        }
    }

    out
}
