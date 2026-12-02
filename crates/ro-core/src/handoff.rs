//! `SDEC-08` provenance and `DEL-*@vN` Deliverable Handoff intake validation.

use std::path::Path;

use suite_contracts::handoff::DeliverableHandoff;
use suite_contracts::provenance::GoalProvenance;

use crate::error::CoreError;
use crate::traceability::ensure_rel_path_within_workspace;
use crate::types::RepoConfig;

/// Validates `SDEC-08` goal provenance (`planned | tracked-unplanned | emergency-hotfix | unlinked`).
pub fn validate_provenance(provenance: &GoalProvenance) -> Result<(), CoreError> {
    provenance
        .validate()
        .map_err(|err| CoreError::InvalidProvenance {
            detail: err.to_string(),
        })
}

/// Parses a `DEL-*@vN` Deliverable Handoff JSON payload strictly.
pub fn parse_handoff_json(raw: &str) -> Result<DeliverableHandoff, CoreError> {
    let parsed: DeliverableHandoff =
        serde_json::from_str(raw).map_err(|err| CoreError::InvalidHandoff {
            detail: err.to_string(),
        })?;
    Ok(parsed)
}

/// Validates a `DEL-*@vN` Deliverable Handoff package against the repository's `.ro/repo.json`
/// capabilities and workspace confinement rules (`SC-0002`).
///
/// Refuses with `handoff_capability_mismatch` if:
/// - `target_repo` does not match `.ro/repo.json` (`repo_name` or `repo_id`)
/// - any component or contract path escapes the workspace or contains traversal
/// - repo declares non-empty `capabilities.components` / `capabilities.contracts` and an entry is undeclared
/// - any pinned `OUT-*@vN` lacks non-empty `success_metrics`
/// - any `NfrToleranceBand` has non-finite values or invalid ordering
pub fn validate_handoff_against_repo(
    handoff: &DeliverableHandoff,
    repo: &RepoConfig,
    workspace_root: &Path,
) -> Result<(), CoreError> {
    // 1. Target repo match
    if handoff.target_repo != repo.repo_name && handoff.target_repo != repo.repo_id {
        return Err(CoreError::HandoffCapabilityMismatch {
            detail: format!(
                "handoff target_repo {:?} does not match repository {:?} ({:?})",
                handoff.target_repo, repo.repo_name, repo.repo_id
            ),
        });
    }

    // 2. Pinned outcomes must carry non-empty success_metrics
    if handoff.pinned_outcomes.is_empty() {
        return Err(CoreError::HandoffCapabilityMismatch {
            detail: "handoff must include at least one pinned OUT-*@vN outcome".to_string(),
        });
    }
    for pinned in &handoff.pinned_outcomes {
        if pinned.outcome_id.trim().is_empty() || pinned.version == 0 {
            return Err(CoreError::HandoffCapabilityMismatch {
                detail: format!(
                    "invalid pinned outcome reference: {}@v{}",
                    pinned.outcome_id, pinned.version
                ),
            });
        }
        if pinned.success_metrics.is_empty()
            || pinned.success_metrics.iter().any(|m| m.trim().is_empty())
        {
            return Err(CoreError::HandoffCapabilityMismatch {
                detail: format!(
                    "pinned outcome {}@v{} must carry non-empty success_metrics",
                    pinned.outcome_id, pinned.version
                ),
            });
        }
    }

    // 3. Validate NfrToleranceBand values (finite & monotonic)
    for band in &handoff.nfr_bands {
        if band.metric.trim().is_empty()
            || !band.target.is_finite()
            || !band.soft_warn.is_finite()
            || !band.hard_ceiling.is_finite()
        {
            return Err(CoreError::HandoffCapabilityMismatch {
                detail: format!("invalid NfrToleranceBand metric or non-finite value: {:?}", band.metric),
            });
        }
        let ascending = band.target <= band.soft_warn && band.soft_warn <= band.hard_ceiling;
        let descending = band.target >= band.soft_warn && band.soft_warn >= band.hard_ceiling;
        if !ascending && !descending {
            return Err(CoreError::HandoffCapabilityMismatch {
                detail: format!(
                    "NfrToleranceBand {:?} is not monotonic (target={}, soft_warn={}, hard_ceiling={})",
                    band.metric, band.target, band.soft_warn, band.hard_ceiling
                ),
            });
        }
    }

    // 4. Component & contract path confinement + declared capability subset checks
    for comp in &handoff.components {
        validate_capability_entry("component", comp, &repo.capabilities.components, workspace_root)?;
    }
    for contract in &handoff.contracts {
        validate_capability_entry("contract", contract, &repo.capabilities.contracts, workspace_root)?;
    }

    // 5. Run suite-contracts structural validation as final check
    handoff.validate().map_err(|err| CoreError::HandoffCapabilityMismatch {
        detail: err.to_string(),
    })?;

    Ok(())
}

fn validate_capability_entry(
    kind: &str,
    entry: &str,
    declared: &[String],
    workspace_root: &Path,
) -> Result<(), CoreError> {
    if entry.trim().is_empty() {
        return Err(CoreError::HandoffCapabilityMismatch {
            detail: format!("handoff {kind} entry must not be empty"),
        });
    }
    // Any entry with path-like characters or traversal tokens must stay strictly inside workspace.
    if entry.contains('/')
        || entry.contains('\\')
        || entry.contains("..")
        || entry.contains('\0')
        || entry.starts_with('~')
        || (entry.len() >= 2 && entry.as_bytes()[1] == b':')
    {
        ensure_rel_path_within_workspace(workspace_root, entry).map_err(|err| {
            CoreError::HandoffCapabilityMismatch {
                detail: format!("handoff {kind} path {entry:?} rejected: {err}"),
            }
        })?;
    }
    if !declared.is_empty() && !declared.iter().any(|d| d == entry) {
        return Err(CoreError::HandoffCapabilityMismatch {
            detail: format!(
                "handoff {kind} {entry:?} is not declared in repository capabilities ({declared:?})"
            ),
        });
    }
    Ok(())
}
