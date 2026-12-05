//! JSON-RPC 2.0 MCP server (`CON-02`) with static tool allowlist, workspace jail, and staged `CON-01` mutations.
// governs: B-c85c32f6

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use ro_authority::tty::InteractiveConfirmationReader;
use ro_authority::verifier::ApprovalSubmission;
use ro_core::clock::Clock;
use ro_core::types::{build_effort_to_fix, validate_optional_consequence};
use ro_core::engine::RoEngine;
use ro_core::types::RO_CORE_VERSION;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use suite_contracts::approval::ApprovalProof;
use suite_contracts::mcp::McpCapabilityManifest;

use crate::error::McpError;
use crate::jail::{
    read_jailed_file, reject_synthetic_clock_fields, reject_unpinned_config_overrides,
    resolve_jailed_path,
};
use crate::registry::{static_capability_manifest, AllowlistedTool};
use crate::staging::{StagedPayload, StagingStore};

/// MCP JSON-RPC protocol version advertised during `initialize`.
pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

/// Capability-scoped, workspace-jailed MCP server (`CON-02`).
pub struct McpServer<'a> {
    workspace_root: PathBuf,
    home_dir: PathBuf,
    clock: &'a dyn Clock,
    tty_reader: Option<&'a dyn InteractiveConfirmationReader>,
    staging: StagingStore,
}

impl<'a> McpServer<'a> {
    /// Creates a new `McpServer` confined to `workspace_root`.
    pub fn new(
        workspace_root: impl AsRef<Path>,
        home_dir: impl AsRef<Path>,
        clock: &'a dyn Clock,
    ) -> Result<Self, McpError> {
        let workspace_root = std::fs::canonicalize(workspace_root.as_ref()).map_err(|err| {
            McpError::PathOutsideWorkspace {
                path: workspace_root.as_ref().display().to_string(),
                detail: format!("workspace_root cannot be canonicalized: {err}"),
            }
        })?;
        Ok(Self {
            workspace_root,
            home_dir: home_dir.as_ref().to_path_buf(),
            clock,
            tty_reader: None,
            staging: StagingStore::new(),
        })
    }

    /// Injects a custom TTY confirmation reader (used for Solo-mode TTY tests or custom frontends).
    pub fn with_tty_reader(mut self, reader: &'a dyn InteractiveConfirmationReader) -> Self {
        self.tty_reader = Some(reader);
        self
    }

    /// Returns the static, closed capability manifest.
    pub fn manifest(&self) -> McpCapabilityManifest {
        static_capability_manifest()
    }

    /// Returns the canonicalized workspace root path.
    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    /// Serves newline-delimited JSON-RPC 2.0 MCP requests over `reader` and `writer` until EOF.
    pub fn serve_stdio<R: BufRead, W: Write>(
        &mut self,
        reader: R,
        mut writer: W,
    ) -> std::io::Result<()> {
        for line_result in reader.lines() {
            let line = line_result?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let response = match serde_json::from_str::<Value>(trimmed) {
                Ok(req) => self.handle_json_rpc(&req),
                Err(err) => Some(json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": {
                        "code": -32700,
                        "message": format!("JSON parse error: {err}"),
                        "data": { "code": "parse_error" }
                    }
                })),
            };
            if let Some(resp) = response {
                let encoded = serde_json::to_string(&resp)
                    .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
                writeln!(writer, "{encoded}")?;
                writer.flush()?;
            }
        }
        Ok(())
    }

    /// Handles a single JSON-RPC 2.0 request object and returns an optional JSON-RPC 2.0 response
    /// (`None` for valid notifications without an `id`).
    pub fn handle_json_rpc(&mut self, request: &Value) -> Option<Value> {
        let id = request.get("id").cloned();

        // CON-02: Reject any synthetic clock / `now` field anywhere in the request immediately.
        if let Err(err) = reject_synthetic_clock_fields(request) {
            return Some(error_response(id.unwrap_or(Value::Null), &err));
        }

        let Some(obj) = request.as_object() else {
            return Some(error_response(
                Value::Null,
                &McpError::InvalidRequest {
                    detail: "JSON-RPC request must be an object".to_string(),
                },
            ));
        };

        if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return Some(error_response(
                id.unwrap_or(Value::Null),
                &McpError::InvalidRequest {
                    detail: "jsonrpc field must be \"2.0\"".to_string(),
                },
            ));
        }

        let Some(method) = obj.get("method").and_then(Value::as_str) else {
            return Some(error_response(
                id.unwrap_or(Value::Null),
                &McpError::InvalidRequest {
                    detail: "method field must be a string".to_string(),
                },
            ));
        };

        let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

        if id.is_none() {
            return None;
        }

        let resp_id = id.unwrap_or(Value::Null);
        match self.dispatch_method(method, &params) {
            Ok(result) => Some(json!({
                "jsonrpc": "2.0",
                "id": resp_id,
                "result": result,
            })),
            Err(err) => Some(error_response(resp_id, &err)),
        }
    }

    fn dispatch_method(&mut self, method: &str, params: &Value) -> Result<Value, McpError> {
        match method {
            "initialize" => {
                let manifest = static_capability_manifest();
                Ok(json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "serverInfo": {
                        "name": "ro-mcp",
                        "version": RO_CORE_VERSION,
                    },
                    "capabilities": {
                        "tools": {}
                    },
                    "manifest": manifest,
                }))
            }
            "notifications/initialized" | "ping" => Ok(json!({})),
            "tools/list" => {
                let manifest = static_capability_manifest();
                let tools: Vec<Value> = manifest
                    .tools
                    .iter()
                    .map(|t| {
                        json!({
                            "name": t.name,
                            "description": t.description,
                            "inputSchema": t.input_schema,
                            "capability": t.capability,
                        })
                    })
                    .collect();
                Ok(json!({
                    "tools": tools,
                    "manifest": manifest,
                }))
            }
            "tools/call" => self.handle_tool_call(params),
            other => Err(McpError::MethodNotFound {
                method: other.to_string(),
            }),
        }
    }

    fn handle_tool_call(&mut self, params: &Value) -> Result<Value, McpError> {
        let Some(params_obj) = params.as_object() else {
            return Err(McpError::InvalidParams {
                detail: "tools/call params must be a JSON object".to_string(),
            });
        };

        let Some(tool_name) = params_obj.get("name").and_then(Value::as_str) else {
            return Err(McpError::InvalidParams {
                detail: "tools/call requires string field \"name\"".to_string(),
            });
        };

        let arguments = params_obj
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));

        if !arguments.is_object() {
            return Err(McpError::InvalidParams {
                detail: "tools/call \"arguments\" must be a JSON object".to_string(),
            });
        }

        // CON-02: Check unpinned config overrides before dispatching.
        reject_unpinned_config_overrides(&arguments)?;

        // CON-02: Closed static allowlist check.
        let tool = AllowlistedTool::from_name(tool_name)?;

        let payload = match tool {
            AllowlistedTool::RoStatus => self.tool_ro_status(&arguments)?,
            AllowlistedTool::RoNext => self.tool_ro_next(&arguments)?,
            AllowlistedTool::RoRepoInfo => self.tool_ro_repo_info(&arguments)?,
            AllowlistedTool::RoGoalList => self.tool_ro_goal_list(&arguments)?,
            AllowlistedTool::RoGoalGet => self.tool_ro_goal_get(&arguments)?,
            AllowlistedTool::RoBehaviorList => self.tool_ro_behavior_list(&arguments)?,
            AllowlistedTool::RoAudit => self.tool_ro_audit(&arguments)?,
            AllowlistedTool::RoWorkspaceRead => self.tool_ro_workspace_read(&arguments)?,
            AllowlistedTool::RoSurfacesCheck => self.tool_ro_surfaces_check(&arguments)?,
            AllowlistedTool::RoWorkAdd => self.tool_stage_work_add(&arguments)?,
            AllowlistedTool::RoWorkDone => self.tool_stage_work_done(&arguments)?,
            AllowlistedTool::RoBehaviorAdd => self.tool_stage_behavior_add(&arguments)?,
            AllowlistedTool::RoGoalProposeAmend => self.tool_stage_goal_propose_amend(&arguments)?,
            AllowlistedTool::RoFindingAdd => self.tool_stage_finding_add(&arguments)?,
            AllowlistedTool::RoStageConfirm => self.tool_stage_confirm(&arguments)?,
        };
        wrap_mcp_tool_result(payload)
    }

    fn open_engine(&self) -> Result<RoEngine<'a>, McpError> {
        let mut engine = RoEngine::open(&self.workspace_root, self.clock)?;
        if let Some(reader) = self.tty_reader {
            engine = engine.with_tty_reader(reader);
        }
        Ok(engine)
    }

    // -----------------------------------------------------------------------
    // ReadOnly Tools (return workspace-scoped JSON directly)
    // -----------------------------------------------------------------------

    fn tool_ro_status(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["goal_id"])?;
        let goal_id = opt_str(args, "goal_id")?;
        let engine = self.open_engine()?;
        let report = engine.status(goal_id.as_deref())?;
        Ok(readonly_response("ro_status", serde_json::to_value(report).unwrap()))
    }

    fn tool_ro_next(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["goal_id"])?;
        let goal_id = opt_str(args, "goal_id")?;
        let engine = self.open_engine()?;
        let next = engine.next(goal_id.as_deref())?;
        Ok(readonly_response("ro_next", serde_json::to_value(next).unwrap()))
    }

    fn tool_ro_repo_info(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &[])?;
        let engine = self.open_engine()?;
        let cfg = engine.repo_config()?;
        Ok(readonly_response("ro_repo_info", serde_json::to_value(cfg).unwrap()))
    }

    fn tool_ro_goal_list(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &[])?;
        let engine = self.open_engine()?;
        let goals = engine.goal_list()?;
        Ok(readonly_response("ro_goal_list", json!({ "goals": goals })))
    }

    fn tool_ro_goal_get(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["goal_id"])?;
        let goal_id = req_str(args, "goal_id")?;
        let engine = self.open_engine()?;
        let view = engine.goal_get(&goal_id)?;
        Ok(readonly_response("ro_goal_get", serde_json::to_value(view).unwrap()))
    }

    fn tool_ro_behavior_list(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["applies_to"])?;
        let applies_to = opt_str(args, "applies_to")?;
        if let Some(ref rel) = applies_to {
            let _ = resolve_jailed_path(&self.workspace_root, rel)?;
        }
        let engine = self.open_engine()?;
        let behaviors = engine.behavior_list(applies_to.as_deref(), None, None)?;
        Ok(readonly_response(
            "ro_behavior_list",
            json!({ "behaviors": behaviors }),
        ))
    }

    fn tool_ro_audit(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["goal_id"])?;
        let goal_id = req_str(args, "goal_id")?;
        let engine = self.open_engine()?;
        let report = engine.audit(&goal_id)?;
        Ok(readonly_response("ro_audit", serde_json::to_value(report).unwrap()))
    }

    fn tool_ro_workspace_read(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["path"])?;
        let rel_path = req_str(args, "path")?;
        let bytes = read_jailed_file(&self.workspace_root, &rel_path)?;
        let content = String::from_utf8(bytes.clone()).map_err(|_| McpError::InvalidParams {
            detail: format!("file {rel_path:?} is not valid UTF-8"),
        })?;
        let sha256 = format!("sha256:{}", hex::encode(Sha256::digest(&bytes)));
        Ok(readonly_response(
            "ro_workspace_read",
            json!({
                "path": rel_path,
                "sha256": sha256,
                "bytes": bytes.len(),
                "content": content,
            }),
        ))
    }

    fn tool_ro_surfaces_check(&self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &[])?;
        let engine = self.open_engine()?;
        let report = engine.surfaces_check()?;
        Ok(readonly_response(
            "ro_surfaces_check",
            serde_json::to_value(report).unwrap(),
        ))
    }

    // -----------------------------------------------------------------------
    // StagedMutation Tools (stage diff preview + action_digest only; never write .ro/)
    // -----------------------------------------------------------------------

    fn tool_stage_work_add(&mut self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["goal_id", "title", "capability", "paths", "actor"])?;
        let goal_id = req_str(args, "goal_id")?;
        let title = req_str(args, "title")?;
        let capability = req_str(args, "capability")?;
        let paths = req_str_vec(args, "paths")?;
        let actor = req_str(args, "actor")?;

        // Validate every path stays inside the workspace jail before staging.
        for p in &paths {
            let _ = resolve_jailed_path(&self.workspace_root, p)?;
        }

        let target_rel = format!(".ro/goals/{goal_id}/detail.json");
        let _ = resolve_jailed_path(&self.workspace_root, &target_rel)?;

        // Verify goal exists without modifying .ro/.
        let engine = self.open_engine()?;
        let _ = engine.goal_get(&goal_id)?;
        let summary = format!("Add work item {title:?} to {goal_id}");
        let diff_summary = format!(
            "+ work_item(title={title:?}, capability={capability:?}, paths={paths:?})"
        );
        let envelope = self.staging.stage(
            &self.workspace_root,
            "ro_work_add",
            &goal_id,
            &actor,
            summary,
            &target_rel,
            "modify",
            diff_summary,
            StagedPayload::WorkAdd {
                goal_id: goal_id.clone(),
                title,
                capability,
                paths,
                actor: actor.clone(),
            },
            self.clock,
        )?;
        Ok(staged_response(envelope))
    }

    fn tool_stage_work_done(&mut self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(
            args,
            &["goal_id", "node_id", "changed_paths", "claim", "actor"],
        )?;
        let goal_id = req_str(args, "goal_id")?;
        let node_id = req_str(args, "node_id")?;
        let changed_paths = req_str_vec(args, "changed_paths")?;
        let claim = req_str(args, "claim")?;
        let actor = req_str(args, "actor")?;

        for p in &changed_paths {
            let _ = resolve_jailed_path(&self.workspace_root, p)?;
        }

        let target_rel = format!(".ro/goals/{goal_id}/detail.json");
        let _ = resolve_jailed_path(&self.workspace_root, &target_rel)?;

        let engine = self.open_engine()?;
        let _ = engine.goal_get(&goal_id)?;
        let summary = format!("Mark {node_id} done in {goal_id}");
        let diff_summary =
            format!("~ work_item({node_id}) -> done (changed_paths={changed_paths:?})");
        let envelope = self.staging.stage(
            &self.workspace_root,
            "ro_work_done",
            &format!("{goal_id}/{node_id}"),
            &actor,
            summary,
            &target_rel,
            "modify",
            diff_summary,
            StagedPayload::WorkDone {
                goal_id,
                node_id,
                changed_paths,
                claim,
                actor: actor.clone(),
            },
            self.clock,
        )?;
        Ok(staged_response(envelope))
    }

    fn tool_stage_behavior_add(&mut self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(
            args,
            &["behavior_id", "outcome_id", "statement", "applies_to", "actor"],
        )?;
        let behavior_id = req_str(args, "behavior_id")?;
        let outcome_id = req_str(args, "outcome_id")?;
        let statement = req_str(args, "statement")?;
        let applies_to = req_str_vec(args, "applies_to")?;
        let actor = req_str(args, "actor")?;

        for p in &applies_to {
            let _ = resolve_jailed_path(&self.workspace_root, p)?;
        }

        if behavior_id.contains('/') || behavior_id.contains('\\') || behavior_id.contains("..") {
            return Err(McpError::PathOutsideWorkspace {
                path: behavior_id,
                detail: "behavior_id must be a single relative identifier without path separators or traversal".to_string(),
            });
        }

        let target_rel = format!(".ro/behaviors/{behavior_id}.json");
        let _ = resolve_jailed_path(&self.workspace_root, &target_rel)?;

        let _ = self.open_engine()?;
        let summary = format!("Add behavior {behavior_id} supporting {outcome_id}");
        let diff_summary = format!("+ behavior({behavior_id}, applies_to={applies_to:?})");
        let envelope = self.staging.stage(
            &self.workspace_root,
            "ro_behavior_add",
            &behavior_id,
            &actor,
            summary,
            &target_rel,
            "create",
            diff_summary,
            StagedPayload::BehaviorAdd {
                behavior_id: behavior_id.clone(),
                outcome_id,
                statement,
                applies_to,
            },
            self.clock,
        )?;
        Ok(staged_response(envelope))
    }

    fn tool_stage_goal_propose_amend(&mut self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(args, &["goal_id", "question", "options", "actor"])?;
        let goal_id = req_str(args, "goal_id")?;
        let question = req_str(args, "question")?;
        let options = req_str_vec(args, "options")?;
        let actor = req_str(args, "actor")?;

        let target_rel = format!(".ro/goals/{goal_id}/detail.json");
        let _ = resolve_jailed_path(&self.workspace_root, &target_rel)?;

        let engine = self.open_engine()?;
        let _ = engine.goal_get(&goal_id)?;

        let summary = format!("Propose goal amendment decision on {goal_id}");
        let diff_summary = format!("+ decision(question={question:?}, options={options:?})");
        let envelope = self.staging.stage(
            &self.workspace_root,
            "ro_goal_propose_amend",
            &goal_id,
            &actor,
            summary,
            &target_rel,
            "modify",
            diff_summary,
            StagedPayload::GoalProposeAmend {
                goal_id: goal_id.clone(),
                question,
                options,
                actor: actor.clone(),
            },
            self.clock,
        )?;
        Ok(staged_response(envelope))
    }

    fn tool_stage_finding_add(&mut self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(
            args,
            &["goal_id", "summary", "why", "consequence", "effort", "scope_note", "blocking", "actor"],
        )?;
        let goal_id = req_str(args, "goal_id")?;
        let summary_text = req_str(args, "summary")?;
        let why = req_str(args, "why")?;
        let raw_consequence = match args.get("consequence") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.as_str()),
            Some(_) => {
                return Err(McpError::InvalidParams {
                    detail: "optional field \"consequence\" must be a string".to_string(),
                });
            }
        };
        let consequence = validate_optional_consequence(raw_consequence)
            .map_err(|detail| McpError::InvalidParams { detail })?;
        let effort_to_fix = build_effort_to_fix(
            opt_effort_field(args, "effort")?.as_deref(),
            opt_effort_field(args, "scope_note")?.as_deref(),
        )?;
        let blocking = args
            .get("blocking")
            .and_then(Value::as_bool)
            .ok_or_else(|| McpError::InvalidParams {
                detail: "ro_finding_add requires boolean field \"blocking\"".to_string(),
            })?;
        let actor = req_str(args, "actor")?;

        let target_rel = format!(".ro/goals/{goal_id}/detail.json");
        let _ = resolve_jailed_path(&self.workspace_root, &target_rel)?;

        let engine = self.open_engine()?;
        let _ = engine.goal_get(&goal_id)?;

        let summary = format!("Add finding on {goal_id}: {summary_text}");
        let diff_summary = format!(
            "+ finding(blocking={blocking}, summary={summary_text:?}, consequence={consequence:?}, effort_to_fix={effort_to_fix:?})"
        );
        let envelope = self.staging.stage(
            &self.workspace_root,
            "ro_finding_add",
            &goal_id,
            &actor,
            summary,
            &target_rel,
            "modify",
            diff_summary,
            StagedPayload::FindingAdd {
                goal_id: goal_id.clone(),
                summary: summary_text,
                why,
                consequence,
                effort_to_fix,
                blocking,
                actor: actor.clone(),
            },
            self.clock,
        )?;
        Ok(staged_response(envelope))
    }

    fn tool_stage_confirm(&mut self, args: &Value) -> Result<Value, McpError> {
        reject_unknown_keys(
            args,
            &[
                "stage_id",
                "action_digest",
                "proof",
                "interactive_tty_approver_id",
                "actor_role",
                "required_approver_role",
            ],
        )?;
        let stage_id = req_str(args, "stage_id")?;
        let action_digest = req_str(args, "action_digest")?;
        let actor_role = opt_str(args, "actor_role")?;
        let required_approver_role = opt_str(args, "required_approver_role")?;

        let submission = match (
            args.get("proof"),
            opt_str(args, "interactive_tty_approver_id")?,
        ) {
            (Some(proof_val), None) => {
                let proof: ApprovalProof =
                    serde_json::from_value(proof_val.clone()).map_err(|err| {
                        McpError::InvalidParams {
                            detail: format!("invalid CON-01 proof payload: {err}"),
                        }
                    })?;
                ApprovalSubmission::Proof(proof)
            }
            (None, Some(approver_id)) => {
                if self.tty_reader.is_none() {
                    return Err(McpError::Authority(
                        ro_authority::error::AuthorityError::out_of_band_required(
                            "Solo interactive TTY confirmation is unavailable over MCP stdio transport; provide a signed CON-01 proof instead",
                        ),
                    ));
                }
                ApprovalSubmission::InteractiveTty { approver_id }
            }
            (Some(_), Some(_)) => {
                return Err(McpError::InvalidParams {
                    detail: "provide either \"proof\" or \"interactive_tty_approver_id\", not both"
                        .to_string(),
                });
            }
            (None, None) => {
                return Err(McpError::Authority(
                    ro_authority::error::AuthorityError::out_of_band_required(
                        "ro_stage_confirm requires CON-01 proof or Solo interactive_tty_approver_id",
                    ),
                ));
            }
        };

        let engine = self.open_engine()?;
        let (envelope, receipt, commit_result) = self.staging.confirm_and_commit(
            &engine,
            &self.home_dir,
            &stage_id,
            &action_digest,
            actor_role,
            required_approver_role,
            submission,
            self.clock,
        )?;

        Ok(json!({
            "committed": true,
            "stage_id": envelope.stage_id,
            "action_digest": envelope.action_digest,
            "receipt": receipt,
            "result": commit_result,
        }))
    }
}

fn wrap_mcp_tool_result(payload: Value) -> Result<Value, McpError> {
    let text = serde_json::to_string(&payload).map_err(|err| McpError::InvalidParams {
        detail: format!("failed to serialize MCP tool result: {err}"),
    })?;
    if let Some(obj) = payload.as_object() {
        let mut out = obj.clone();
        out.insert(
            "content".to_string(),
            json!([{ "type": "text", "text": text }]),
        );
        out.insert("structuredContent".to_string(), payload);
        Ok(Value::Object(out))
    } else {
        Ok(json!({
            "content": [{ "type": "text", "text": text }],
            "structuredContent": payload,
        }))
    }
}

fn error_response(id: Value, err: &McpError) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": err.to_json_rpc_error(),
    })
}

fn readonly_response(tool: &str, data: Value) -> Value {
    json!({
        "tool": tool,
        "capability": "read_only",
        "data": data,
    })
}

fn staged_response(envelope: suite_contracts::mcp::StagedMutationEnvelope) -> Value {
    json!({
        "staged": true,
        "committed": false,
        "action_digest": envelope.action_digest,
        "envelope": envelope,
        "confirmation_required": {
            "tool": "ro_stage_confirm",
            "contract": "CON-01",
            "rule": "approved_by != actor",
        }
    })
}

fn reject_unknown_keys(args: &Value, allowed: &[&str]) -> Result<(), McpError> {
    let Some(map) = args.as_object() else {
        return Err(McpError::InvalidParams {
            detail: "arguments must be a JSON object".to_string(),
        });
    };
    for key in map.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(McpError::InvalidParams {
                detail: format!("unrecognized argument {key:?}"),
            });
        }
    }
    Ok(())
}

fn req_str(args: &Value, key: &str) -> Result<String, McpError> {
    let val = args
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| McpError::InvalidParams {
            detail: format!("required non-empty string field {key:?}"),
        })?;
    Ok(val.to_string())
}

fn opt_str(args: &Value, key: &str) -> Result<Option<String>, McpError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        Some(_) => Err(McpError::InvalidParams {
            detail: format!("optional field {key:?} must be a string"),
        }),
    }
}

/// Optional raw string field for `effort`/`scope_note`: absent or `null` is `None`; a present
/// value is kept verbatim (an empty string must reach validation and be refused as
/// `invalid_finding_effort`), and a non-string value is `invalid_finding_effort`.
fn opt_effort_field(args: &Value, key: &str) -> Result<Option<String>, McpError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(McpError::Core(ro_core::error::CoreError::InvalidFindingEffort {
            detail: format!("optional field {key:?} must be a string"),
        })),
    }
}

fn req_str_vec(args: &Value, key: &str) -> Result<Vec<String>, McpError> {
    let arr = args
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| McpError::InvalidParams {
            detail: format!("required array-of-strings field {key:?}"),
        })?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item.as_str().ok_or_else(|| McpError::InvalidParams {
            detail: format!("every element of {key:?} must be a string"),
        })?;
        out.push(s.to_string());
    }
    Ok(out)
}
