//! Staged mutation store and `CON-01`-gated commit engine for `ro-mcp`.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use ro_authority::digest::compute_action_digest;
use ro_authority::verifier::{ApprovalRequest, ApprovalSubmission};
use ro_core::clock::Clock;
use ro_core::engine::RoEngine;
use ro_core::types::{EffortToFix, FindingSeverity};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use suite_contracts::approval::ApprovalReceipt;
use suite_contracts::mcp::{StagedChangeEntry, StagedMutationEnvelope};
use suite_contracts::CONTRACT_SCHEMA_VERSION;

use crate::error::McpError;

/// Default staged mutation lifetime (10 minutes).
pub const DEFAULT_STAGE_TTL_SECS: u64 = 600;

/// Validated, closed set of staged mutation payloads awaiting `CON-01` confirmation.
#[derive(Debug, Clone, Serialize)]
pub enum StagedPayload {
    WorkAdd {
        goal_id: String,
        title: String,
        capability: String,
        paths: Vec<String>,
        actor: String,
    },
    WorkDone {
        goal_id: String,
        node_id: String,
        changed_paths: Vec<String>,
        claim: String,
        actor: String,
    },
    BehaviorAdd {
        behavior_id: String,
        outcome_id: String,
        statement: String,
        applies_to: Vec<String>,
    },
    GoalProposeAmend {
        goal_id: String,
        question: String,
        options: Vec<String>,
        actor: String,
    },
    FindingAdd {
        goal_id: String,
        summary: String,
        why: String,
        #[serde(default)]
        consequence: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        effort_to_fix: Option<EffortToFix>,
        blocking: bool,
        actor: String,
    },
}

#[derive(Debug, Clone)]
pub struct StagedOperation {
    pub envelope: StagedMutationEnvelope,
    pub payload: StagedPayload,
}

/// In-memory staging table holding pending mutations until `CON-01` confirmation succeeds.
#[derive(Debug, Default)]
pub struct StagingStore {
    entries: BTreeMap<String, StagedOperation>,
    seq: u64,
}

impl StagingStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Stages a validated mutation without writing anything to `.ro/`, returning the validated
    /// `StagedMutationEnvelope` with diff preview and `action_digest`.
    pub fn stage(
        &mut self,
        workspace_root: &Path,
        tool: &str,
        subject: &str,
        actor: &str,
        summary: String,
        target_rel_path: &str,
        op: &str,
        diff_summary: String,
        payload: StagedPayload,
        clock: &dyn Clock,
    ) -> Result<StagedMutationEnvelope, McpError> {
        let payload_bytes = serde_json::to_vec(&payload).map_err(|err| McpError::InvalidParams {
            detail: format!("failed to serialize staged payload: {err}"),
        })?;
        let action_digest = compute_action_digest(tool, subject, &payload_bytes);

        let before_digest = jailed_file_sha256_if_exists(workspace_root, target_rel_path)?;
        let after_digest = Some(format!(
            "sha256:{}",
            hex::encode(Sha256::digest(&payload_bytes))
        ));

        self.seq += 1;
        let issued_at = clock.now_unix_secs();
        let expires_at = issued_at.saturating_add(DEFAULT_STAGE_TTL_SECS);
        let stage_id = format!(
            "STG-{:04}-{}",
            self.seq,
            &action_digest.trim_start_matches("sha256:")[..12]
        );

        let envelope = StagedMutationEnvelope {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            stage_id: stage_id.clone(),
            tool: tool.to_string(),
            actor: actor.to_string(),
            action_digest,
            summary,
            changes: vec![StagedChangeEntry {
                path: target_rel_path.to_string(),
                op: op.to_string(),
                before_digest,
                after_digest,
                diff_summary,
            }],
            issued_at,
            expires_at,
        };
        envelope
            .validate()
            .map_err(|err| McpError::InvalidParams {
                detail: format!("staged envelope validation failed: {err}"),
            })?;

        self.entries.insert(
            stage_id,
            StagedOperation {
                envelope: envelope.clone(),
                payload,
            },
        );
        Ok(envelope)
    }

    /// Verifies `CON-01` proof against `envelope.action_digest` and `approved_by != actor`,
    /// then commits the staged payload to `.ro/`. If verification fails, `.ro/` is untouched.
    pub fn confirm_and_commit(
        &mut self,
        engine: &RoEngine<'_>,
        home_dir: &Path,
        stage_id: &str,
        provided_action_digest: &str,
        actor_role: Option<String>,
        required_approver_role: Option<String>,
        approval: ApprovalSubmission,
        clock: &dyn Clock,
    ) -> Result<(StagedMutationEnvelope, ApprovalReceipt, Value), McpError> {
        let op = self
            .entries
            .get(stage_id)
            .ok_or_else(|| McpError::StageNotFound {
                stage_id: stage_id.to_string(),
            })?
            .clone();

        let now = clock.now_unix_secs();
        if now > op.envelope.expires_at {
            self.entries.remove(stage_id);
            return Err(McpError::StageExpired {
                stage_id: stage_id.to_string(),
            });
        }

        if provided_action_digest != op.envelope.action_digest {
            return Err(McpError::StageDigestMismatch {
                expected: op.envelope.action_digest.clone(),
                actual: provided_action_digest.to_string(),
            });
        }

        let req = ApprovalRequest {
            actor: op.envelope.actor.clone(),
            actor_role,
            required_approver_role,
            action_digest: op.envelope.action_digest.clone(),
            summary: op.envelope.summary.clone(),
        };

        // CON-01 verification MUST succeed before any .ro/ mutation occurs.
        let receipt = engine.verify_human_action(&req, home_dir, approval)?;

        // Apply the staged mutation to .ro/ and remove from staging table on success.
        let commit_result = apply_payload(engine, &op.payload)?;
        self.entries.remove(stage_id);

        Ok((op.envelope, receipt, commit_result))
    }
}

fn apply_payload(engine: &RoEngine<'_>, payload: &StagedPayload) -> Result<Value, McpError> {
    match payload {
        StagedPayload::WorkAdd {
            goal_id,
            title,
            capability,
            paths,
            actor,
        } => {
            let rec = engine.work_add(
                goal_id,
                title,
                "engineering",
                capability,
                paths.clone(),
                actor,
            )?;
            Ok(json!({ "work_item": rec }))
        }
        StagedPayload::WorkDone {
            goal_id,
            node_id,
            changed_paths,
            claim,
            actor,
        } => {
            let rec = engine.work_done(
                goal_id,
                node_id,
                changed_paths.clone(),
                claim,
                actor,
            )?;
            Ok(json!({ "work_item": rec }))
        }
        StagedPayload::BehaviorAdd {
            behavior_id,
            outcome_id,
            statement,
            applies_to,
        } => {
            let rec = engine.behavior_add(
                behavior_id,
                outcome_id,
                statement,
                applies_to.clone(),
            )?;
            Ok(json!({ "behavior": rec }))
        }
        StagedPayload::GoalProposeAmend {
            goal_id,
            question,
            options,
            actor,
        } => {
            let rec = engine.decide_request(goal_id, question, options.clone(), true, actor)?;
            Ok(json!({ "decision": rec }))
        }
        StagedPayload::FindingAdd {
            goal_id,
            summary,
            why,
            consequence,
            effort_to_fix,
            blocking,
            actor,
        } => {
            let severity = if *blocking {
                FindingSeverity::Blocking
            } else {
                FindingSeverity::Advisory
            };
            let rec = engine.finding_add_with_effort(
                goal_id,
                summary,
                severity,
                why,
                consequence.clone(),
                effort_to_fix.clone(),
                actor,
            )?;
            Ok(json!({ "finding": rec }))
        }
    }
}

fn jailed_file_sha256_if_exists(
    workspace_root: &Path,
    target_rel_path: &str,
) -> Result<Option<String>, McpError> {
    let resolved = crate::jail::resolve_jailed_path(workspace_root, target_rel_path)?;
    match fs::symlink_metadata(&resolved) {
        Ok(_) => {
            let bytes = crate::jail::read_jailed_file(workspace_root, target_rel_path)?;
            Ok(Some(format!(
                "sha256:{}",
                hex::encode(Sha256::digest(&bytes))
            )))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(McpError::Io(err)),
    }
}
