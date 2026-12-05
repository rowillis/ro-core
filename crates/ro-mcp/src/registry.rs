//! Static, closed `CON-02` MCP tool allowlist (`McpCapabilityManifest`).

use serde_json::json;
use suite_contracts::mcp::{McpCapabilityManifest, McpToolCapability, McpToolDescriptor};
use suite_contracts::CONTRACT_SCHEMA_VERSION;

use crate::error::McpError;

/// Closed enumeration of all statically allowlisted `ro-mcp` tools.
/// No shell, arbitrary command execution, or external config override tools exist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllowlistedTool {
    // ReadOnly tools (return workspace-scoped JSON directly)
    RoStatus,
    RoNext,
    RoRepoInfo,
    RoGoalList,
    RoGoalGet,
    RoBehaviorList,
    RoAudit,
    RoWorkspaceRead,
    RoSurfacesCheck,
    // StagedMutation tools (return staged diff preview + action_digest; commit only after CON-01)
    RoWorkAdd,
    RoWorkDone,
    RoBehaviorAdd,
    RoGoalProposeAmend,
    RoFindingAdd,
    RoStageConfirm,
}

impl AllowlistedTool {
    /// Resolves a tool name against the closed static allowlist; rejects everything else with
    /// `tool_not_allowlisted`.
    pub fn from_name(name: &str) -> Result<Self, McpError> {
        match name {
            "ro_status" => Ok(Self::RoStatus),
            "ro_next" => Ok(Self::RoNext),
            "ro_repo_info" => Ok(Self::RoRepoInfo),
            "ro_goal_list" => Ok(Self::RoGoalList),
            "ro_goal_get" => Ok(Self::RoGoalGet),
            "ro_behavior_list" => Ok(Self::RoBehaviorList),
            "ro_audit" => Ok(Self::RoAudit),
            "ro_workspace_read" => Ok(Self::RoWorkspaceRead),
            "ro_surfaces_check" => Ok(Self::RoSurfacesCheck),
            "ro_work_add" => Ok(Self::RoWorkAdd),
            "ro_work_done" => Ok(Self::RoWorkDone),
            "ro_behavior_add" => Ok(Self::RoBehaviorAdd),
            "ro_goal_propose_amend" => Ok(Self::RoGoalProposeAmend),
            "ro_finding_add" => Ok(Self::RoFindingAdd),
            "ro_stage_confirm" => Ok(Self::RoStageConfirm),
            other => Err(McpError::ToolNotAllowlisted {
                tool: other.to_string(),
            }),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RoStatus => "ro_status",
            Self::RoNext => "ro_next",
            Self::RoRepoInfo => "ro_repo_info",
            Self::RoGoalList => "ro_goal_list",
            Self::RoGoalGet => "ro_goal_get",
            Self::RoBehaviorList => "ro_behavior_list",
            Self::RoAudit => "ro_audit",
            Self::RoWorkspaceRead => "ro_workspace_read",
            Self::RoSurfacesCheck => "ro_surfaces_check",
            Self::RoWorkAdd => "ro_work_add",
            Self::RoWorkDone => "ro_work_done",
            Self::RoBehaviorAdd => "ro_behavior_add",
            Self::RoGoalProposeAmend => "ro_goal_propose_amend",
            Self::RoFindingAdd => "ro_finding_add",
            Self::RoStageConfirm => "ro_stage_confirm",
        }
    }

    pub const fn capability(self) -> McpToolCapability {
        match self {
            Self::RoStatus
            | Self::RoNext
            | Self::RoRepoInfo
            | Self::RoGoalList
            | Self::RoGoalGet
            | Self::RoBehaviorList
            | Self::RoAudit
            | Self::RoWorkspaceRead
            | Self::RoSurfacesCheck => McpToolCapability::ReadOnly,
            Self::RoWorkAdd
            | Self::RoWorkDone
            | Self::RoBehaviorAdd
            | Self::RoGoalProposeAmend
            | Self::RoFindingAdd
            | Self::RoStageConfirm => McpToolCapability::StagedMutation,
        }
    }
}

/// Builds the complete, static, closed `McpCapabilityManifest`.
pub fn static_capability_manifest() -> McpCapabilityManifest {
    McpCapabilityManifest {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        tools: vec![
            McpToolDescriptor {
                name: "ro_status".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Read repository and goal delivery status from .ro/".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "goal_id": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_next".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Compute the next bounded delivery action from .ro/".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "goal_id": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_repo_info".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Read repository configuration and capabilities from .ro/repo.json".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {}
                }),
            },
            McpToolDescriptor {
                name: "ro_goal_list".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "List all goals recorded in .ro/".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {}
                }),
            },
            McpToolDescriptor {
                name: "ro_goal_get".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Read a goal's record and full detail from .ro/ (detail.findings carry effort_to_fix estimates)".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["goal_id"],
                    "properties": {
                        "goal_id": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_behavior_list".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "List governing behaviors, optionally filtered by a workspace-confined path".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "applies_to": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_audit".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Audit code -> behavior -> outcome traceability for a goal".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["goal_id"],
                    "properties": {
                        "goal_id": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_workspace_read".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Read a UTF-8 file strictly inside the workspace root (no traversal or symlinks)".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["path"],
                    "properties": {
                        "path": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_surfaces_check".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Check managed surface SHA-256 manifest drift without modifying files".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {}
                }),
            },
            McpToolDescriptor {
                name: "ro_work_add".to_string(),
                capability: McpToolCapability::StagedMutation,
                description: "Stage adding a work item to a goal; commits only after CON-01 confirmation".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["goal_id", "title", "capability", "paths", "actor"],
                    "properties": {
                        "goal_id": { "type": "string" },
                        "title": { "type": "string" },
                        "capability": { "type": "string" },
                        "paths": { "type": "array", "items": { "type": "string" } },
                        "actor": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_work_done".to_string(),
                capability: McpToolCapability::StagedMutation,
                description: "Stage completing a work item; commits only after CON-01 confirmation".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["goal_id", "node_id", "changed_paths", "claim", "actor"],
                    "properties": {
                        "goal_id": { "type": "string" },
                        "node_id": { "type": "string" },
                        "changed_paths": { "type": "array", "items": { "type": "string" } },
                        "claim": { "type": "string" },
                        "actor": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_behavior_add".to_string(),
                capability: McpToolCapability::StagedMutation,
                description: "Stage capturing a governing behavior; commits only after CON-01 confirmation".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["behavior_id", "outcome_id", "statement", "applies_to", "actor"],
                    "properties": {
                        "behavior_id": { "type": "string" },
                        "outcome_id": { "type": "string" },
                        "statement": { "type": "string" },
                        "applies_to": { "type": "array", "items": { "type": "string" } },
                        "actor": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_goal_propose_amend".to_string(),
                capability: McpToolCapability::StagedMutation,
                description: "Stage a goal decision/amendment request; commits only after CON-01 confirmation".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["goal_id", "question", "options", "actor"],
                    "properties": {
                        "goal_id": { "type": "string" },
                        "question": { "type": "string" },
                        "options": { "type": "array", "items": { "type": "string" } },
                        "actor": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_finding_add".to_string(),
                capability: McpToolCapability::StagedMutation,
                description: "Stage recording a finding on a goal; commits only after CON-01 confirmation".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["goal_id", "summary", "why", "blocking", "actor"],
                    "properties": {
                        "goal_id": { "type": "string" },
                        "summary": { "type": "string" },
                        "why": { "type": "string" },
                        "consequence": { "type": "string" },
                        "effort": { "type": "string", "enum": ["trivial", "small", "medium", "large"] },
                        "scope_note": { "type": "string" },
                        "blocking": { "type": "boolean" },
                        "actor": { "type": "string" }
                    }
                }),
            },
            McpToolDescriptor {
                name: "ro_stage_confirm".to_string(),
                capability: McpToolCapability::StagedMutation,
                description: "Verify CON-01 out-of-band proof (approved_by != actor) and commit a staged mutation".to_string(),
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "required": ["stage_id", "action_digest"],
                    "properties": {
                        "stage_id": { "type": "string" },
                        "action_digest": { "type": "string" },
                        "proof": { "type": "object" },
                        "interactive_tty_approver_id": { "type": "string" },
                        "actor_role": { "type": "string" },
                        "required_approver_role": { "type": "string" }
                    }
                }),
            },
        ],
    }
}
