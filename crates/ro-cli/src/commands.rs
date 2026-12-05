//! Command handlers for all Stream 1 `ro` CLI commands with human-readable and `--json` parity.
// governs: B-29645faa, B-7e012129, B-74ab0d91, B-c85c32f6, B-945b55cd, B-65bcbba4, B-f8c74d39, B-a5ec6a00

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use ro_authority::digest::compute_action_digest;
use ro_authority::keystore::{
    generate_nonce, sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
};
use ro_authority::trust_root::read_authority_history;
use ro_authority::verifier::{ApprovalSubmission, AuthorityVerifier};
use ro_core::acceptance::is_metadata_rel_path;
use ro_core::adversarial::AdversarialRole;
use ro_core::clock::{now_iso8601, Clock, SystemClock};
use ro_core::engine::slice4::{
    effective_test_inputs_exclude, effective_test_paths, parse_tests_config_value,
    resolve_test_suites, serialize_tests_config, validate_shell_free_argv,
    BUILTIN_TEST_INPUT_EXCLUSIONS, BUILTIN_TEST_PATTERNS,
};
use ro_core::engine::{
    BehaviorRetireInput, CreateGoalInput, DecideRequestInput, EscalationInput, FindingWaiveInput,
    GoalAmendInput, IdeaEvaluateInput, IdeaRefineInput, IdeaToGoalInput, PlanCreateInput,
    ProposeInput, RoEngine, WaiverRoute, WorkWaiveInput,
};
use ro_core::types::CloseCheckSource;
use ro_core::handoff::parse_handoff_json;
use ro_core::traceability::{
    read_rel_path_within_workspace, resolve_rel_path_within_workspace, validate_applies_to_pattern,
};
use ro_core::types::{
    build_effort_to_fix, validate_optional_consequence, BehaviorConflictKind, EvidenceKind,
    EvidenceVerdict, FindingSeverity, IdeaStatus, PlanSliceAction, RepoCapabilities,
    SuiteRunResult, TestSuiteConfig, TestsConfigFile, DEFAULT_WORK_RETRY_LIMIT, RO_CORE_VERSION,
};
use ro_exec::config_pin::{compute_sha256_digest, ConfigKind, ConfigPinStore};
use ro_store::atomic::atomic_write_bytes;
use ro_store::store::{BehaviorStatus, GoalStatus, STORE_SCHEMA_VERSION};
use serde_json::{json, Value};
use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use suite_contracts::CONTRACT_SCHEMA_VERSION;

use crate::acp::{
    detect_git_head_commit, detect_git_hygiene, execute_acp_run, execute_adversarial_ladder,
    load_and_validate_models_config, load_pinned_certification_config, load_pinned_tests_config,
    models_set_rung, probe_endpoint, run_zero_shell, select_rotated_rungs_for_step,
    with_detached_git_worktree, AcpRunParams, AdversarialRunParams, AgentHarness, AgentRole,
    CertifyMode,
};
use crate::args::ParsedArgs;
use crate::hooks::{hooks_install, hooks_run, hooks_run_error_payload};
use crate::{CliError, CommandOutput};

pub fn dispatch(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    if args.version && args.positionals.is_empty() {
        args.validate("version", 0, &[], &["version"], false)?;
        return cmd_version();
    }
    if args.help {
        return Ok(cmd_help());
    }
    if args.positionals.is_empty() {
        args.validate("ro", 0, &[], &["version"], false)?;
        return Ok(cmd_help());
    }

    let cmd = args.subcommand(0).unwrap_or("");
    match cmd {
        "version" => {
            args.validate("version", 1, &[], &[], false)?;
            cmd_version()
        }
        "help" => {
            args.validate("help", 1, &[], &[], false)?;
            Ok(cmd_help())
        }
        "init" => cmd_init(args),
        "repo" => cmd_repo(args),
        "status" => cmd_status(args),
        "next" => cmd_next(args),
        "area" => cmd_area(args),
        "outcome" => cmd_outcome(args),
        "idea" => cmd_idea(args),
        "plan" => cmd_plan(args),
        "goal" => cmd_goal(args),
        "work" => cmd_work(args),
        "behavior" => cmd_behavior(args),
        "bug" => cmd_bug(args),
        "bugs" => cmd_bugs(args),
        "decide" => cmd_decide(args),
        "proposal" => cmd_proposal(args),
        "config" => cmd_config(args),
        "authority" => cmd_authority(args),
        "evidence" => cmd_evidence(args),
        "finding" => cmd_finding(args),
        "test" => cmd_test(args),
        "test-paths" => cmd_test_paths(args),
        "test-inputs" => cmd_test_inputs(args),
        "hooks" => cmd_hooks(args),
        "review" => cmd_review(args),
        "certify" => cmd_certify(args),
        "audit" => cmd_audit(args),
        "preflight" => cmd_preflight(args),
        "close-check" => cmd_close_check(args),
        "close-attempts" => cmd_close_attempts(args),
        "close" => cmd_close(args),
        "models" => cmd_models(args),
        "run" => cmd_run(args),
        "surfaces" => cmd_surfaces(args),
        "mcp" => cmd_mcp(args),
        "migrate-from-gdd" => cmd_migrate_from_gdd(args),
        other => Err(CliError::invalid_argument(format!(
            "unrecognized command {other:?}; run `ro --help` for available commands"
        ))),
    }
}

fn open_engine<'a>(args: &ParsedArgs, clock: &'a dyn Clock) -> Result<RoEngine<'a>, CliError> {
    let ws = args.resolve_workspace()?;
    Ok(RoEngine::open(ws, clock)?)
}

fn cmd_help() -> CommandOutput {
    let text = "\
ro - Offline Goal-Driven Delivery Engine

USAGE:
  ro <command> [subcommand] [options] [--json]

COMMANDS:
  init               Initialize a new .ro/ repository
  status             Show repository and goal delivery status
  next               Select the next bounded delivery action
  repo               Show repository metadata and capabilities
  version            Show ro CLI and engine version
  idea               Capture, list, and manage ideas
  plan               Create, list, approve, and close plans
  area               Add, list, rename, merge, and confirm areas
  outcome            Add, list, show, amend, confirm, reject, and retire outcomes
  goal               Create, list, inspect, amend, pause, block, resume, cancel, close, and accept goals
  work               Add, start, block, unblock, fail, retry, supersede, complete, waive, and list work items
  behavior           Add, amend, relocate, acknowledge, report conflicts, list, and retire governing behaviors
  bug                Report and resolve standalone defects (.ro/bugs/)
  bugs               List defect behaviors and defect-rooted goals (--stranded)
  decide             Request, propose, resolve, answer, reassess, and list decisions (CON-01)
  proposal           Assess outcome-preserving decision proposals independently
  config             Show, set repo defaults, digest, pin, verify, and list execution configs (CON-04)
  authority          Inspect trust root, generate Ed25519 keys, enable Regulated mode, sign actions
  evidence           Record, mark inadmissible, and list verification evidence
  finding            Add, show, resolve, ignore, waive, carry, uncarry, and list findings
  test               Configure, list, run, rerun, and prune shell-free targeted test suites
  test-paths         List or resolve file-to-test-suite mappings and test-file patterns
  test-inputs        List or set excluded test-runner cache folder globs (CON-01/CON-04)
  hooks              Install or run git merge/push close-check hooks
  review             Assemble briefs or run independent read-only advisor reviews
  certify            Assemble briefs, run rotated/command certification, or record results
  audit              Audit one goal (--goal) or all non-terminal goals (--all [--history])
  preflight          Run deterministic close-readiness preflight checks for a goal
  close-check        Read-only close-gate check (--goal|--branch|Ro-Goal trailer, --head REV, --source cli|hook|ci)
  close-attempts     List immutable close-attempt receipts chronologically
  close              Close an active goal (alias for `goal close`)
  models             List, show, check, probe, resolve, and set pinned model rungs (CON-01/CON-04)
  run                Execute a zero-shell rotated ACP/agent ladder with read-only write guard (CON-03/CON-04)
  surfaces           Check and sync manifest-owned agent surfaces (CON-06)
  mcp                Run the capability-scoped workspace-jailed MCP server (CON-02)
  migrate-from-gdd   Deterministically import a legacy .gdd/ snapshot into .ro/
";
    CommandOutput::new(
        text.to_string(),
        json!({
            "command": "help",
            "version": RO_CORE_VERSION,
        }),
    )
}

fn cmd_version() -> Result<CommandOutput, CliError> {
    Ok(CommandOutput::new(
        format!("ro {RO_CORE_VERSION} (schema {CONTRACT_SCHEMA_VERSION})"),
        json!({
            "command": "version",
            "version": RO_CORE_VERSION,
            "schema_version": CONTRACT_SCHEMA_VERSION,
        }),
    ))
}

fn cmd_init(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("init", 1, &["name", "repo-id", "component", "contract"], &[], false)?;
    let ws = args.resolve_workspace()?;
    let default_name = ws
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("ro-repo")
        .to_string();
    let repo_name = args.opt("name").unwrap_or(&default_name).to_string();
    let repo_id = args.opt("repo-id").map(str::to_string);
    let capabilities = RepoCapabilities {
        components: args.opt_all("component"),
        contracts: args.opt_all("contract"),
    };
    let clock = SystemClock;
    let engine = RoEngine::init(&ws, repo_name, repo_id, capabilities, &clock)?;
    let cfg = engine.repo_config()?;
    Ok(CommandOutput::new(
        format!(
            "Repository {} ({}) initialized at {}",
            cfg.repo_name,
            cfg.repo_id,
            ws.join(".ro").display()
        ),
        json!({
            "command": "init",
            "status": "initialized",
            "repo": cfg,
        }),
    ))
}

fn cmd_repo(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("repo", 1, &[], &[], false)?;
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let cfg = engine.repo_config()?;
    Ok(CommandOutput::new(
        format!(
            "Repository: {} ({}) branch={} components={} contracts={}",
            cfg.repo_name,
            cfg.repo_id,
            cfg.default_branch,
            cfg.capabilities.components.len(),
            cfg.capabilities.contracts.len()
        ),
        json!({
            "command": "repo",
            "repo": cfg,
        }),
    ))
}

fn cmd_status(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("status", 1, &["goal"], &[], false)?;
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let goal_id = args.opt("goal");
    let report = engine.status(goal_id)?;
    // governs: B-0bf8e637 — errors propagate with structured codes instead of being swallowed.
    let before_you_accept = match goal_id {
        Some(id) => Some(engine.before_you_accept(id)?),
        None => None,
    };
    let active_ids: Vec<&str> = report
        .active_goals
        .iter()
        .map(|g| g.goal_id.as_str())
        .collect();
    let human = format!(
        "Repository: {} ({})\nActive goals ({}): {}\nOpen work: {} | Blocking findings: {} | Pending decisions: {}\nNext: {} ({})",
        report.repo_name,
        report.repo_id,
        active_ids.len(),
        if active_ids.is_empty() {
            "none".to_string()
        } else {
            active_ids.join(", ")
        },
        report.open_work_items,
        report.open_blocking_findings,
        report.pending_decisions,
        report.next.action,
        report.next.reason
    );
    Ok(CommandOutput::new(
        human,
        json!({
            "command": "status",
            "status": report,
            "before_you_accept": before_you_accept,
        }),
    ))
}

fn cmd_next(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("next", 1, &["goal"], &[], false)?;
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let next = engine.next(args.opt("goal"))?;
    let goal_label = next.goal_id.as_deref().unwrap_or("none");
    let subject_label = next.subject_id.as_deref().unwrap_or("none");
    let mut human = format!(
        "Next action: {} | goal={} | subject={} | human_required={} | {}",
        next.action, goal_label, subject_label, next.human_authorization_required, next.reason
    );
    if let Some(cmd) = &next.command {
        human.push_str(&format!("\nRun: {cmd}"));
    }
    Ok(CommandOutput::new(
        human,
        json!({
            "command": "next",
            "next": next,
            "plan_slices_pending": next.plan_slices_pending,
        }),
    ))
}

fn cmd_area(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("add") => {
            args.validate("area add", 2, &["id", "name", "description"], &[], false)?;
            let id = args.req_opt("id")?;
            let name = args.req_opt("name")?;
            let desc = args.opt("description").unwrap_or("");
            let rec = engine.area_add(id, name, desc)?;
            Ok(CommandOutput::new(
                format!(
                    "Area {} ({}) status={}",
                    rec.id,
                    rec.name,
                    format!("{:?}", rec.status).to_lowercase()
                ),
                json!({ "command": "area.add", "area": rec }),
            ))
        }
        Some("confirm") => {
            args.validate(
                "area confirm",
                2,
                &["id", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (rec, receipt) = engine.area_confirm(id, actor, &home, submission)?;
            Ok(CommandOutput::new(
                format!(
                    "Area {} ({}) confirmed by {} (receipt={})",
                    rec.id, rec.name, receipt.approver_id, receipt.receipt_id
                ),
                json!({ "command": "area.confirm", "area": rec, "receipt": receipt }),
            ))
        }
        Some("rename") => {
            args.validate("area rename", 2, &["from", "to"], &[], false)?;
            let from = args.req_opt("from")?;
            let to = args.req_opt("to")?;
            let rec = engine.area_rename(from, to)?;
            Ok(CommandOutput::new(
                format!("Area {from} renamed to {} ({})", rec.id, rec.name),
                json!({ "command": "area.rename", "from": from, "to": to, "area": rec }),
            ))
        }
        Some("merge") => {
            args.validate("area merge", 2, &["from", "into"], &[], false)?;
            let from = args.req_opt("from")?;
            let into = args.req_opt("into")?;
            let rec = engine.area_merge(from, into)?;
            Ok(CommandOutput::new(
                format!("Area {from} merged into {} ({})", rec.id, rec.name),
                json!({ "command": "area.merge", "from": from, "into": into, "area": rec }),
            ))
        }
        Some("list") | None => {
            args.validate("area list", 2, &[], &[], false)?;
            let items = engine.area_list()?;
            let human = if items.is_empty() {
                "Areas: none".to_string()
            } else {
                items
                    .iter()
                    .map(|a| format!("{} [{}] {}", a.id, format!("{:?}", a.status).to_lowercase(), a.name))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "area.list", "areas": items }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized area subcommand {other:?}; expected add, list, rename, merge, confirm"
        ))),
    }
}

fn cmd_outcome(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("add") => {
            args.validate("outcome add", 2, &["id", "statement", "area", "metric"], &[], false)?;
            let id = args.req_opt("id")?;
            let statement = args.req_opt("statement")?;
            let area = args.opt("area").map(str::to_string);
            let metrics = args.opt_all("metric");
            let rec = engine.outcome_add(id, statement, area, metrics)?;
            Ok(CommandOutput::new(
                format!("Outcome {} proposed: {}", rec.id, rec.statement),
                json!({ "command": "outcome.add", "outcome": rec }),
            ))
        }
        Some("confirm") => {
            args.validate(
                "outcome confirm",
                2,
                &["id", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (rec, receipt) = engine.outcome_confirm(id, actor, &home, submission)?;
            Ok(CommandOutput::new(
                format!(
                    "Outcome {} confirmed by {} (receipt={}): {}",
                    rec.id, receipt.approver_id, receipt.receipt_id, rec.statement
                ),
                json!({ "command": "outcome.confirm", "outcome": rec, "receipt": receipt }),
            ))
        }
        Some("show") => {
            args.validate("outcome show", 2, &["id"], &[], false)?;
            let id = args.req_opt("id")?;
            let view = engine.outcome_get(id)?;
            let status = format!("{:?}", view.outcome.status).to_lowercase();
            let behavior_ids: Vec<&str> = view
                .behaviors
                .iter()
                .map(|b| b.behavior_id.as_str())
                .collect();
            let goal_ids: Vec<&str> = view.goals.iter().map(|g| g.goal_id.as_str()).collect();
            let human = format!(
                "Outcome {} [{}]: {}\nBehaviors ({}): {}\nGoals ({}): {}",
                view.outcome.id,
                status,
                view.outcome.statement,
                behavior_ids.len(),
                if behavior_ids.is_empty() {
                    "none".to_string()
                } else {
                    behavior_ids.join(", ")
                },
                goal_ids.len(),
                if goal_ids.is_empty() {
                    "none".to_string()
                } else {
                    goal_ids.join(", ")
                }
            );
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "outcome.show",
                    "outcome": view.outcome,
                    "behaviors": view.behaviors,
                    "goals": view.goals,
                }),
            ))
        }
        Some("amend") => {
            args.validate(
                "outcome amend",
                2,
                &[
                    "id", "outcome", "statement", "area", "metric", "actor", "approver", "proof",
                    "proof-json",
                ],
                &[],
                false,
            )?;
            let id = match (args.opt("id"), args.opt("outcome")) {
                (Some(a), Some(b)) if a != b => {
                    return Err(CliError::invalid_argument(
                        "--id and --outcome refer to the same outcome; do not pass two different IDs",
                    ));
                }
                (Some(a), _) | (None, Some(a)) => a,
                (None, None) => {
                    return Err(CliError::invalid_argument(
                        "missing required option --id (or --outcome)",
                    ));
                }
            };
            let metrics = {
                let items = args.opt_all("metric");
                if items.is_empty() {
                    None
                } else {
                    Some(items)
                }
            };
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let approval = parse_approval_submission(args)?;
            let (rec, receipt) = engine.outcome_amend(
                id,
                args.opt("statement"),
                args.opt("area"),
                metrics,
                actor,
                &home,
                Some(approval),
            )?;
            Ok(CommandOutput::new(
                format!("Outcome {} amended [{:?}]: {}", rec.id, rec.status, rec.statement),
                json!({ "command": "outcome.amend", "outcome": rec, "receipt": receipt }),
            ))
        }
        Some("retire") => {
            args.validate(
                "outcome retire",
                2,
                &["id", "outcome", "why", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let id = match (args.opt("id"), args.opt("outcome")) {
                (Some(a), Some(b)) if a != b => {
                    return Err(CliError::invalid_argument(
                        "--id and --outcome refer to the same outcome; do not pass two different IDs",
                    ));
                }
                (Some(a), _) | (None, Some(a)) => a,
                (None, None) => {
                    return Err(CliError::invalid_argument(
                        "missing required option --id (or --outcome)",
                    ));
                }
            };
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let approval = parse_approval_submission(args)?;
            let (rec, receipt) = engine.outcome_retire(id, why, actor, &home, Some(approval))?;
            Ok(CommandOutput::new(
                format!("Outcome {} retired", rec.id),
                json!({ "command": "outcome.retire", "outcome": rec, "receipt": receipt }),
            ))
        }
        Some("reject") => {
            args.validate(
                "outcome reject",
                2,
                &["outcome", "id", "reason", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let id = match (args.opt("outcome"), args.opt("id")) {
                (Some(a), Some(b)) if a != b => {
                    return Err(CliError::invalid_argument(
                        "--outcome and --id refer to the same outcome; do not pass two different IDs",
                    ));
                }
                (Some(a), _) | (None, Some(a)) => a,
                (None, None) => {
                    return Err(CliError::invalid_argument(
                        "missing required option --outcome",
                    ));
                }
            };
            let reason = args.req_opt("reason")?;
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let approval = parse_approval_submission(args)?;
            let (rec, receipt) = engine.outcome_reject(id, reason, actor, &home, approval)?;
            Ok(CommandOutput::new(
                format!("Outcome {} rejected: {reason}", rec.id),
                json!({ "command": "outcome.reject", "outcome": rec, "receipt": receipt }),
            ))
        }
        Some("list") | None => {
            args.validate("outcome list", 2, &[], &["history"], false)?;
            let items = engine.outcome_list_with_history(args.has_flag("history"))?;
            let human = if items.is_empty() {
                "Outcomes: none".to_string()
            } else {
                items
                    .iter()
                    .map(|o| {
                        format!(
                            "{} [{}] {}",
                            o.id,
                            format!("{:?}", o.status).to_lowercase(),
                            o.statement
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "outcome.list", "outcomes": items }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized outcome subcommand {other:?}; expected add, list, show, amend, confirm, reject, retire"
        ))),
    }
}

fn resolve_plan_id<'a>(args: &'a ParsedArgs) -> Result<&'a str, CliError> {
    match (args.opt("plan"), args.opt("id")) {
        (Some(p), Some(i)) if p != i => Err(CliError::invalid_argument(format!(
            "conflicting --plan {p:?} and --id {i:?}; supply one"
        ))),
        (Some(p), _) | (_, Some(p)) => Ok(p),
        (None, None) => Err(CliError::invalid_argument(
            "missing required option --plan <PLAN-ID> (or --id <PLAN-ID>)".to_string(),
        )),
    }
}

fn parse_slice_arg(raw: &str) -> Result<u32, CliError> {
    let n = raw.trim().parse::<u32>().map_err(|_| {
        CliError::invalid_argument(format!("invalid --slice {raw:?}; expected a positive integer"))
    })?;
    if n == 0 {
        return Err(CliError::invalid_argument(
            "invalid --slice 0; expected a positive integer >= 1".to_string(),
        ));
    }
    Ok(n)
}

fn resolve_why_or_reason<'a>(
    args: &'a ParsedArgs,
    required: bool,
    label: &str,
) -> Result<Option<&'a str>, CliError> {
    match (args.opt("why"), args.opt("reason")) {
        (Some(w), Some(r)) if w.trim() != r.trim() => Err(CliError::invalid_argument(format!(
            "conflicting --why and --reason on {label}; supply one"
        ))),
        (Some(v), _) | (_, Some(v)) => Ok(Some(v)),
        (None, None) if required => Err(CliError::invalid_argument(format!(
            "missing required option --why <TEXT> on {label}"
        ))),
        (None, None) => Ok(None),
    }
}

// governs: B-0c6a57cf
fn cmd_idea(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("capture") | Some("add") => {
            args.validate(
                "idea capture",
                2,
                &[
                    "id",
                    "title",
                    "description",
                    "need",
                    "tag",
                    "constraint",
                    "assumption",
                    "question",
                    "outcome",
                ],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let title = args.req_opt("title")?;
            let desc = args
                .opt("need")
                .or_else(|| args.opt("description"))
                .unwrap_or("");
            let tags = args.opt_all("tag");
            let constraints = args.opt_all("constraint");
            let assumptions = args.opt_all("assumption");
            let questions = args.opt_all("question");
            let outcomes = args.opt_all("outcome");
            let has_inline_refine = !constraints.is_empty()
                || !assumptions.is_empty()
                || !questions.is_empty()
                || !outcomes.is_empty();
            let refine_input = IdeaRefineInput {
                assumptions,
                questions,
                constraints,
                outcomes,
                ..IdeaRefineInput::default()
            };
            if has_inline_refine {
                RoEngine::validate_idea_refine_input(&refine_input)?;
            }
            let mut rec = engine.idea_capture(id, title, desc, tags)?;
            if has_inline_refine {
                rec = engine.idea_refine(&rec.id, refine_input)?;
            }
            Ok(CommandOutput::new(
                format!("Idea {} active: {}", rec.id, rec.title),
                json!({ "command": "idea.capture", "idea": rec }),
            ))
        }
        Some("show") => {
            args.validate("idea show", 2, &["id"], &[], false)?;
            let id = args.req_opt("id")?;
            let rec = engine.idea_show(id)?;
            Ok(CommandOutput::new(
                format!(
                    "Idea {} [{}] rev={}: {}",
                    rec.id,
                    format!("{:?}", rec.status).to_lowercase(),
                    rec.revision,
                    rec.title
                ),
                json!({ "command": "idea.show", "idea": rec }),
            ))
        }
        Some("refine") => {
            args.validate(
                "idea refine",
                2,
                &[
                    "id",
                    "title",
                    "need",
                    "description",
                    "assumption",
                    "question",
                    "answer",
                    "constraint",
                    "option",
                    "outcome",
                    "outcome-id",
                    "tag",
                ],
                &["clear-constraints", "clear-outcomes"],
                false,
            )?;
            let id = args.req_opt("id")?;
            let rec = engine.idea_refine(
                id,
                IdeaRefineInput {
                    title: args.opt("title").map(str::to_string),
                    need: args.opt("need").map(str::to_string),
                    description: args.opt("description").map(str::to_string),
                    assumptions: args.opt_all("assumption"),
                    questions: args.opt_all("question"),
                    answers: args.opt_all("answer"),
                    constraints: args.opt_all("constraint"),
                    clear_constraints: args.has_flag("clear-constraints"),
                    options: args.opt_all("option"),
                    outcomes: args.opt_all("outcome"),
                    clear_outcomes: args.has_flag("clear-outcomes"),
                    outcome_ids: args.opt_all("outcome-id"),
                    tags: args.opt_all("tag"),
                },
            )?;
            Ok(CommandOutput::new(
                format!("Idea {} refined (rev={}): {}", rec.id, rec.revision, rec.title),
                json!({ "command": "idea.refine", "idea": rec }),
            ))
        }
        Some("evaluate") => {
            args.validate(
                "idea evaluate",
                2,
                &[
                    "id",
                    "focus",
                    "dimension",
                    "recommendation",
                    "summary",
                    "question",
                ],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let focus = args.req_opt("focus")?.to_string();
            let recommendation = args.req_opt("recommendation")?.to_string();
            let summary = args.req_opt("summary")?.to_string();
            let dimensions = args.opt_all("dimension");
            let questions = args.opt_all("question");
            let (rec, eval) = engine.idea_evaluate(
                id,
                IdeaEvaluateInput {
                    focus,
                    dimensions,
                    recommendation,
                    summary,
                    questions,
                },
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Idea {} evaluated {} (rev={}): {}",
                    rec.id, eval.id, rec.revision, eval.recommendation
                ),
                json!({ "command": "idea.evaluate", "idea": rec, "evaluation": eval }),
            ))
        }
        Some("rename") => {
            args.validate("idea rename", 2, &["id", "to", "slug"], &[], false)?;
            let id = args.req_opt("id")?;
            let new_id = match (args.opt("to"), args.opt("slug")) {
                (Some(_), Some(_)) => {
                    return Err(CliError::invalid_argument(
                        "pass either --to <NEW-ID> or --slug <SLUG>, not both".to_string(),
                    ));
                }
                (Some(to), None) => to.to_string(),
                (None, Some(slug_raw)) => {
                    let s = ro_core::slugify_token(slug_raw);
                    if s.is_empty() {
                        return Err(CliError::invalid_argument(
                            "--slug must contain alphanumeric characters".to_string(),
                        ));
                    }
                    let existing = engine.idea_show(id)?;
                    let ym = if existing.created_at.len() >= 7 {
                        &existing.created_at[0..7]
                    } else {
                        "2026-01"
                    };
                    format!("IDEA-{ym}-{s}")
                }
                (None, None) => {
                    return Err(CliError::invalid_argument(
                        "idea rename requires --to <NEW-ID> or --slug <SLUG>".to_string(),
                    ));
                }
            };
            let rec = engine.idea_rename(id, &new_id)?;
            Ok(CommandOutput::new(
                format!("Idea {} renamed to {}: {}", id, rec.id, rec.title),
                json!({ "command": "idea.rename", "former_id": id, "idea": rec }),
            ))
        }
        Some("park") => {
            args.validate("idea park", 2, &["id", "why"], &[], false)?;
            let id = args.req_opt("id")?;
            let rec = engine.idea_park(id, args.opt("why"))?;
            Ok(CommandOutput::new(
                format!("Idea {} parked: {}", rec.id, rec.title),
                json!({ "command": "idea.park", "idea": rec }),
            ))
        }
        Some("reopen") => {
            args.validate("idea reopen", 2, &["id", "why"], &[], false)?;
            let id = args.req_opt("id")?;
            let rec = engine.idea_reopen(id, args.opt("why"))?;
            Ok(CommandOutput::new(
                format!("Idea {} reopened: {}", rec.id, rec.title),
                json!({ "command": "idea.reopen", "idea": rec }),
            ))
        }
        Some("discard") => {
            args.validate("idea discard", 2, &["id", "why"], &[], false)?;
            let id = args.req_opt("id")?;
            let why = args.req_opt("why")?;
            let rec = engine.idea_discard(id, why)?;
            Ok(CommandOutput::new(
                format!("Idea {} discarded: {}", rec.id, rec.title),
                json!({ "command": "idea.discard", "idea": rec }),
            ))
        }
        Some("to-plan") => {
            args.validate("idea to-plan", 2, &["id", "slug", "plan", "title"], &[], false)?;
            let id = args.req_opt("id")?;
            let (idea, plan) = engine.idea_to_plan(
                id,
                args.opt("slug"),
                args.opt("plan"),
                args.opt("title"),
            )?;
            Ok(CommandOutput::new(
                format!("Idea {} peeled plan {}: {}", idea.id, plan.id, plan.title),
                json!({ "command": "idea.to_plan", "idea": idea, "plan": plan }),
            ))
        }
        Some("to-goal") | Some("promote") => {
            args.validate(
                "idea to-goal",
                2,
                &[
                    "id",
                    "goal",
                    "from-defect",
                    "outcome",
                    "title",
                    "criterion",
                    "criteria",
                    "actor",
                ],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let from_defect = args.req_opt("from-defect")?.to_string();
            let outcome_id = args.req_opt("outcome")?.to_string();
            let title = args.req_opt("title")?.to_string();
            let mut criteria = args.opt_all("criterion");
            criteria.extend(args.opt_all("criteria"));
            let actor = args.opt("actor").unwrap_or("agent").to_string();
            let (idea, view) = engine.idea_to_goal(
                id,
                IdeaToGoalInput {
                    goal_id: args.opt("goal").map(str::to_string),
                    from_defect,
                    outcome_id,
                    title,
                    criteria,
                    actor,
                },
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Idea {} created defect-rooted goal {}: {}",
                    idea.id, view.goal.goal_id, view.goal.title
                ),
                json!({
                    "command": "idea.to_goal",
                    "idea": idea,
                    "goal": view.goal,
                    "detail": view.detail,
                }),
            ))
        }
        Some("status") => {
            args.validate("idea status", 2, &["id", "status"], &[], false)?;
            let id = args.req_opt("id")?;
            let st = IdeaStatus::parse(args.req_opt("status")?)?;
            let rec = engine.idea_set_status(id, st)?;
            Ok(CommandOutput::new(
                format!(
                    "Idea {} {}: {}",
                    rec.id,
                    format!("{:?}", rec.status).to_lowercase(),
                    rec.title
                ),
                json!({ "command": "idea.status", "idea": rec }),
            ))
        }
        Some("list") | None => {
            args.validate("idea list", 2, &[], &["history"], false)?;
            let items = engine.idea_list_with_history(args.has_flag("history"))?;
            let human = if items.is_empty() {
                "Ideas: none".to_string()
            } else {
                items
                    .iter()
                    .map(|i| {
                        format!(
                            "{} [{}] {}",
                            i.id,
                            format!("{:?}", i.status).to_lowercase(),
                            i.title
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "idea.list", "ideas": items }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized idea subcommand {other:?}; expected capture, show, refine, evaluate, rename, park, reopen, discard, to-plan, to-goal, promote, status, list"
        ))),
    }
}

// governs: B-0c6a57cf
fn cmd_plan(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("new") | Some("create") | Some("add") => {
            args.validate(
                "plan create",
                2,
                &[
                    "id",
                    "plan",
                    "title",
                    "idea",
                    "from-defect",
                    "resolves",
                    "summary",
                    "slug",
                ],
                &[],
                false,
            )?;
            let title = args.req_opt("title")?.to_string();
            let id = match (args.opt("id"), args.opt("plan")) {
                (Some(a), Some(b)) if a != b => {
                    return Err(CliError::invalid_argument(format!(
                        "conflicting --id {a:?} and --plan {b:?}"
                    )));
                }
                (Some(p), _) | (_, Some(p)) => p.to_string(),
                (None, None) => {
                    let s = ro_core::slugify_token(args.opt("slug").unwrap_or(&title));
                    if s.is_empty() {
                        return Err(CliError::invalid_argument(
                            "plan create requires --id <PLAN-ID> or alphanumeric --slug/--title"
                                .to_string(),
                        ));
                    }
                    let now = ro_core::now_iso8601(&clock);
                    format!("{}-{s}", &now[0..7])
                }
            };
            let idea_id = args.opt("idea").map(str::to_string);
            let summary = args.opt("summary").unwrap_or("").to_string();
            let mut resolves = args.opt_all("resolves");
            if let Some(d) = args.opt("from-defect") {
                if !resolves.iter().any(|x| x == d) {
                    resolves.push(d.to_string());
                }
            }
            let rec = engine.plan_create_paired(PlanCreateInput {
                id,
                title,
                idea_id,
                resolves,
                summary,
            })?;
            Ok(CommandOutput::new(
                format!("Plan {} draft: {}", rec.id, rec.title),
                json!({ "command": "plan.create", "plan": rec }),
            ))
        }
        Some("show") => {
            args.validate("plan show", 2, &["plan", "id"], &[], false)?;
            let id = resolve_plan_id(args)?;
            let (rec, live_digest, approval_state) = engine.plan_show(id)?;
            Ok(CommandOutput::new(
                format!(
                    "Plan {} [{}] approval={}: {}",
                    rec.id,
                    format!("{:?}", rec.status).to_lowercase(),
                    approval_state,
                    rec.title
                ),
                json!({
                    "command": "plan.show",
                    "plan": rec,
                    "v1_digest": live_digest,
                    "approval_state": approval_state,
                }),
            ))
        }
        Some("specify") => {
            args.validate(
                "plan specify",
                2,
                &["plan", "id", "preserves", "retires"],
                &[],
                false,
            )?;
            let id = resolve_plan_id(args)?;
            let preserves = args.opt_all("preserves");
            let retires = args.opt_all("retires");
            let rec = engine.plan_specify(id, preserves, retires)?;
            Ok(CommandOutput::new(
                format!(
                    "Plan {} specified (preserves={}, retires={})",
                    rec.id,
                    rec.preserves.len(),
                    rec.retires.len()
                ),
                json!({ "command": "plan.specify", "plan": rec }),
            ))
        }
        Some("approve") => {
            args.validate(
                "plan approve",
                2,
                &[
                    "plan",
                    "id",
                    "reviewed",
                    "actor",
                    "approver",
                    "proof",
                    "proof-json",
                ],
                &[],
                false,
            )?;
            let id = resolve_plan_id(args)?;
            let reviewed = args.opt("reviewed");
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (rec, receipt) =
                engine.plan_approve_with_reviewed(id, reviewed, actor, &home, submission)?;
            Ok(CommandOutput::new(
                format!(
                    "Plan {} approved by {} (receipt={}): {}",
                    rec.id, receipt.approver_id, receipt.receipt_id, rec.title
                ),
                json!({ "command": "plan.approve", "plan": rec, "receipt": receipt }),
            ))
        }
        Some("ready") => {
            args.validate(
                "plan ready",
                2,
                &[
                    "plan",
                    "id",
                    "slice",
                    "actor",
                    "approver",
                    "proof",
                    "proof-json",
                ],
                &[],
                false,
            )?;
            let id = resolve_plan_id(args)?;
            let slice = parse_slice_arg(args.req_opt("slice")?)?;
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (rec, receipt) = engine.plan_ready(id, slice, actor, &home, submission)?;
            Ok(CommandOutput::new(
                format!(
                    "Plan {} slice {} ready by {} (receipt={})",
                    rec.id, slice, receipt.approver_id, receipt.receipt_id
                ),
                json!({
                    "command": "plan.ready",
                    "plan": rec,
                    "slice": slice,
                    "receipt": receipt,
                }),
            ))
        }
        Some("unready") => {
            args.validate("plan unready", 2, &["plan", "id", "slice"], &[], false)?;
            let id = resolve_plan_id(args)?;
            let slice = args.opt("slice").map(parse_slice_arg).transpose()?;
            let rec = engine.plan_unready(id, slice)?;
            Ok(CommandOutput::new(
                format!("Plan {} slice readiness cleared", rec.id),
                json!({ "command": "plan.unready", "plan": rec, "slice": slice }),
            ))
        }
        Some("slice") => {
            args.validate(
                "plan slice",
                2,
                &["plan", "id", "slice", "action", "why", "reason"],
                &[],
                false,
            )?;
            let id = resolve_plan_id(args)?;
            let slice = parse_slice_arg(args.req_opt("slice")?)?;
            let action = PlanSliceAction::parse(args.req_opt("action")?)?;
            let why = resolve_why_or_reason(args, false, "plan slice")?;
            let rec = engine.plan_slice_action(id, slice, action, why)?;
            Ok(CommandOutput::new(
                format!("Plan {} slice {} updated", rec.id, slice),
                json!({ "command": "plan.slice", "plan": rec, "slice": slice }),
            ))
        }
        Some("emit") => {
            args.validate(
                "plan emit",
                2,
                &["plan", "id", "slice", "actor"],
                &["all"],
                false,
            )?;
            let id = resolve_plan_id(args)?;
            let slice = args.opt("slice").map(parse_slice_arg).transpose()?;
            let emit_all = args.has_flag("all");
            let actor = args.opt("actor").unwrap_or("agent");
            let res = engine.plan_emit(id, slice, emit_all, actor)?;
            let emitted_ids: Vec<&str> = res
                .emitted_goals
                .iter()
                .map(|g| g.goal.goal_id.as_str())
                .collect();
            Ok(CommandOutput::new(
                format!(
                    "Plan {} emitted {} goal(s): {}",
                    res.plan.id,
                    emitted_ids.len(),
                    emitted_ids.join(", ")
                ),
                json!({
                    "command": "plan.emit",
                    "plan": res.plan,
                    "emitted_goals": res.emitted_goals,
                    "resolved_outcomes": res.resolved_outcomes,
                }),
            ))
        }
        Some("to-goal") => {
            args.validate("plan to-goal", 2, &["plan", "id", "goal", "actor"], &[], false)?;
            let id = resolve_plan_id(args)?;
            let actor = args.opt("actor").unwrap_or("agent");
            let (rec, view) = engine.plan_to_goal(id, args.opt("goal"), actor)?;
            Ok(CommandOutput::new(
                format!(
                    "Plan {} converted to goal {}: {}",
                    rec.id, view.goal.goal_id, view.goal.title
                ),
                json!({
                    "command": "plan.to_goal",
                    "plan": rec,
                    "goal": view.goal,
                    "detail": view.detail,
                }),
            ))
        }
        Some("drop") => {
            args.validate("plan drop", 2, &["plan", "id", "why", "reason"], &[], false)?;
            let id = resolve_plan_id(args)?;
            let why = resolve_why_or_reason(args, true, "plan drop")?.expect("required why");
            let rec = engine.plan_drop(id, why)?;
            Ok(CommandOutput::new(
                format!("Plan {} dropped: {}", rec.id, rec.title),
                json!({ "command": "plan.drop", "plan": rec }),
            ))
        }
        Some("close") => {
            args.validate("plan close", 2, &["plan", "id"], &[], false)?;
            let id = resolve_plan_id(args)?;
            let rec = engine.plan_close(id)?;
            Ok(CommandOutput::new(
                format!("Plan {} closed: {}", rec.id, rec.title),
                json!({ "command": "plan.close", "plan": rec }),
            ))
        }
        Some("list") | None => {
            args.validate("plan list", 2, &[], &["history"], false)?;
            let items = engine.plan_list_with_history(args.has_flag("history"))?;
            let human = if items.is_empty() {
                "Plans: none".to_string()
            } else {
                items
                    .iter()
                    .map(|p| {
                        format!(
                            "{} [{}] {}",
                            p.id,
                            format!("{:?}", p.status).to_lowercase(),
                            p.title
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "plan.list", "plans": items }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized plan subcommand {other:?}; expected new, create, show, specify, approve, ready, unready, slice, emit, to-goal, drop, close, list"
        ))),
    }
}

fn cmd_goal(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("create") | Some("start") => {
            args.validate(
                "goal create",
                2,
                &[
                    "id",
                    "title",
                    "outcome",
                    "provenance",
                    "owner",
                    "deliverable",
                    "tracker",
                    "break-glass-reason",
                    "reconciliation-ref",
                    "handoff",
                    "actor",
                    "criterion",
                    "constraint",
                    "preserves",
                ],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("id")?;
            let title = args.req_opt("title")?;
            let outcome_id = args.req_opt("outcome")?;
            let prov_raw = args.req_opt("provenance")?;
            let kind = parse_provenance_kind(prov_raw)?;
            let owner = args.req_opt("owner")?;
            let provenance = GoalProvenance {
                kind,
                deliverable_ref: args.opt("deliverable").map(str::to_string),
                tracker_ref: args.opt("tracker").map(str::to_string),
                accountable_owner: owner.to_string(),
                break_glass_reason: args.opt("break-glass-reason").map(str::to_string),
                reconciliation_ref: args.opt("reconciliation-ref").map(str::to_string),
            };
            let handoff = match args.opt("handoff") {
                Some(path_str) => {
                    let raw = fs::read_to_string(path_str).map_err(|e| {
                        CliError::io(format!("failed to read handoff file {path_str:?}: {e}"))
                    })?;
                    Some(parse_handoff_json(&raw)?)
                }
                None => None,
            };
            let actor = args.opt("actor").unwrap_or("cli").to_string();
            let view = engine.goal_create_with_preserves(
                CreateGoalInput {
                    goal_id: goal_id.to_string(),
                    title: title.to_string(),
                    outcome_id: outcome_id.to_string(),
                    provenance,
                    handoff,
                    criteria: args.opt_all("criterion"),
                    constraints: args.opt_all("constraint"),
                    actor,
                },
                args.opt_all("preserves"),
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Goal {} active: {} (provenance={})",
                    view.goal.goal_id,
                    view.goal.title,
                    kind.as_str()
                ),
                json!({ "command": "goal.create", "goal": view.goal, "detail": view.detail }),
            ))
        }
        Some("list") | None => {
            args.validate("goal list", 2, &[], &["history"], false)?;
            let goals = engine.goal_list_with_history(args.has_flag("history"))?;
            let human = if goals.is_empty() {
                "Goals: none".to_string()
            } else {
                goals
                    .iter()
                    .map(|g| {
                        format!(
                            "{} [{}] {}",
                            g.goal_id,
                            format!("{:?}", g.status).to_lowercase(),
                            g.title
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "goal.list", "goals": goals }),
            ))
        }
        Some("show") => {
            let max_pos = if args.opt("goal").is_some() || args.opt("id").is_some() {
                2
            } else {
                3
            };
            args.validate("goal show", max_pos, &["goal", "id"], &[], false)?;
            let goal_id = args
                .opt("goal")
                .or_else(|| args.opt("id"))
                .or_else(|| args.subcommand(2))
                .ok_or_else(|| CliError::invalid_argument("missing required option --goal"))?;
            let view = engine.goal_get(goal_id)?;
            Ok(CommandOutput::new(
                format!(
                    "Goal {} [{}]: {} (work={}, findings={}, decisions={})",
                    view.goal.goal_id,
                    format!("{:?}", view.goal.status).to_lowercase(),
                    view.goal.title,
                    view.detail.work_items.len(),
                    view.detail.findings.len(),
                    view.detail.decisions.len()
                ),
                json!({ "command": "goal.show", "goal": view.goal, "detail": view.detail }),
            ))
        }
        Some("events") => {
            args.validate("goal events", 2, &["goal"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let events = engine.goal_events(goal_id)?;
            let human = if events.is_empty() {
                format!("Goal {goal_id} events: none")
            } else {
                events
                    .iter()
                    .map(|e| format!("{} {} {}", e.event_id, e.event_type, e.timestamp))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "goal.events", "goal_id": goal_id, "events": events }),
            ))
        }
        Some("close") => {
            args.validate("goal close", 2, &["goal", "id", "actor", "branch"], &[], false)?;
            close_goal_impl(&engine, args)
        }
        Some("amend") => {
            args.validate(
                "goal amend",
                2,
                &[
                    "goal", "outcome", "criterion", "criteria", "decision", "proposal", "actor",
                    "approver", "proof", "proof-json",
                ],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let mut criteria = args.opt_all("criterion");
            criteria.extend(args.opt_all("criteria"));
            let via_decision = args.opt("decision").is_some() || args.opt("proposal").is_some();
            let home = if via_decision { None } else { Some(args.resolve_home()?) };
            let approval = if via_decision {
                None
            } else {
                Some(parse_approval_submission(args)?)
            };
            let view = engine.goal_amend(GoalAmendInput {
                goal_id,
                outcome: args.opt("outcome"),
                criteria,
                decision_id: args.opt("decision"),
                proposal_id: args.opt("proposal"),
                actor: args.opt("actor").unwrap_or("cli"),
                home_dir: home.as_deref(),
                approval,
            })?;
            Ok(CommandOutput::new(
                format!(
                    "Goal {} amended (outcome={}, criteria={})",
                    view.goal.goal_id,
                    view.goal.outcome_id,
                    view.detail.criteria.len()
                ),
                json!({ "command": "goal.amend", "goal": view.goal, "detail": view.detail }),
            ))
        }
        Some(sub @ ("pause" | "block")) => {
            args.validate(&format!("goal {sub}"), 2, &["goal", "why", "actor"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let goal = if sub == "pause" {
                engine.goal_pause(goal_id, why, actor)?
            } else {
                engine.goal_block(goal_id, why, actor)?
            };
            Ok(CommandOutput::new(
                format!("Goal {} -> {:?}", goal.goal_id, goal.status),
                json!({ "command": format!("goal.{sub}"), "goal": goal }),
            ))
        }
        Some("resume") => {
            args.validate("goal resume", 2, &["goal", "actor"], &[], false)?;
            let goal = engine.goal_resume(args.req_opt("goal")?, args.opt("actor").unwrap_or("cli"))?;
            Ok(CommandOutput::new(
                format!("Goal {} resumed -> {:?}", goal.goal_id, goal.status),
                json!({ "command": "goal.resume", "goal": goal }),
            ))
        }
        Some("cancel") => {
            args.validate(
                "goal cancel",
                2,
                &["goal", "why", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (view, receipt) = engine.goal_cancel(goal_id, why, actor, &home, submission)?;
            Ok(CommandOutput::new(
                format!(
                    "Goal {} cancelled by {} (receipt={})",
                    view.goal.goal_id, receipt.approver_id, receipt.receipt_id
                ),
                json!({ "command": "goal.cancel", "goal": view.goal, "receipt": receipt }),
            ))
        }
        Some("accept") => {
            args.validate(
                "goal accept",
                2,
                &["goal", "actor", "approver", "proof", "proof-json", "reviewed"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let actor = args.opt("actor").unwrap_or("agent");
            let reviewed = args.opt("reviewed");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (view, receipt) =
                engine.goal_accept_with_reviewed(goal_id, reviewed, actor, &home, submission)?;
            Ok(CommandOutput::new(
                format!(
                    "Goal {} accepted by {} (receipt={})",
                    view.goal.goal_id, receipt.approver_id, receipt.receipt_id
                ),
                json!({
                    "command": "goal.accept",
                    "goal": view.goal,
                    "receipt": receipt,
                }),
            ))
        }
        Some("acceptance-report") => {
            args.validate(
                "goal acceptance-report",
                2,
                &["goal", "id", "output"],
                &[],
                false,
            )?;
            let goal_id = args
                .opt("goal")
                .or_else(|| args.opt("id"))
                .ok_or_else(|| CliError::invalid_argument("missing required option --goal"))?;
            let report = engine.before_you_accept(goal_id)?;
            if let Some(raw_output) = args.opt("output") {
                let trimmed = raw_output.trim();
                if trimmed.is_empty() {
                    return Err(CliError::invalid_argument(
                        "acceptance-report --output path must not be empty",
                    ));
                }
                let resolved =
                    resolve_rel_path_within_workspace(engine.workspace_root(), trimmed)?;
                let canonical_ws = std::fs::canonicalize(engine.workspace_root())
                    .map_err(|e| ro_core::CoreError::from(ro_store::error::StoreError::Io(e)))?;
                let resolved_inside_metadata = resolved
                    .strip_prefix(&canonical_ws)
                    .ok()
                    .and_then(|rel| rel.to_str())
                    .is_some_and(is_metadata_rel_path);
                if is_metadata_rel_path(trimmed) || resolved_inside_metadata {
                    return Err(CliError::invalid_argument(format!(
                        "refusing to write acceptance report inside metadata directory: {trimmed:?}"
                    )));
                }
                if resolved.is_dir() {
                    return Err(CliError::invalid_argument(format!(
                        "acceptance-report --output path {trimmed:?} is a directory"
                    )));
                }
                atomic_write_bytes(&resolved, report.markdown.as_bytes())
                    .map_err(ro_core::CoreError::from)?;
                let written_path = trimmed.replace('\\', "/");
                Ok(CommandOutput::new(
                    format!(
                        "Acceptance report for {} written to {} ({})",
                        report.goal_id, written_path, report.digest
                    ),
                    json!({
                        "command": "goal.acceptance_report",
                        "written_path": written_path,
                        "report": report,
                    }),
                ))
            } else {
                Ok(CommandOutput::new(
                    report.markdown.clone(),
                    json!({
                        "command": "goal.acceptance_report",
                        "report": report,
                    }),
                ))
            }
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized goal subcommand {other:?}; expected create, list, show, events, amend, pause, block, resume, cancel, close, accept, acceptance-report"
        ))),
    }
}

fn cmd_close(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("close", 1, &["goal", "id", "actor", "branch"], &[], false)?;
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    close_goal_impl(&engine, args)
}

// governs: B-65bcbba4
fn close_goal_impl(engine: &RoEngine<'_>, args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let explicit = args.opt("goal").or_else(|| args.opt("id"));
    let goal_id = RoEngine::discover_goal(engine.workspace_root(), explicit, args.opt("branch"), "HEAD")?
        .ok_or_else(|| {
            CliError::invalid_argument(
                "missing --goal and no goal/<GOAL-ID> branch or Ro-Goal trailer to discover it",
            )
        })?;
    let goal_id = goal_id.as_str();
    let actor = args.opt("actor").unwrap_or("cli");
    let (view, attempt) = engine.goal_close_with_attempt(goal_id, actor)?;
    Ok(CommandOutput::new(
        format!(
            "Goal {} closed -> satisfied (attempt={})",
            view.goal.goal_id, attempt.attempt_id
        ),
        json!({
            "command": "close",
            "goal": view.goal,
            "attempt_record": attempt,
        }),
    ))
}

fn cmd_work(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("add") => {
            args.validate(
                "work add",
                2,
                &["goal", "title", "kind", "capability", "path", "retry-limit", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let title = args.req_opt("title")?;
            let kind = args.opt("kind").unwrap_or("engineering");
            let cap = args.opt("capability").unwrap_or("implement");
            let paths = args.opt_all("path");
            let retry_limit = match args.opt("retry-limit") {
                Some(raw) => {
                    let parsed = raw.trim().parse::<u32>().map_err(|_| {
                        CliError::invalid_argument(format!(
                            "invalid --retry-limit value {raw:?}: expected positive integer >= 1"
                        ))
                    })?;
                    Some(parsed)
                }
                None => None,
            };
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_add_with_retry_limit(
                goal_id,
                title,
                kind,
                cap,
                paths,
                retry_limit,
                actor,
            )?;
            Ok(CommandOutput::new(
                format!("Work {} ready: {}", rec.id, rec.title),
                json!({ "command": "work.add", "work": rec }),
            ))
        }
        Some("start") => {
            args.validate("work start", 2, &["goal", "node", "id", "actor"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_start(goal_id, work_id, actor)?;
            Ok(CommandOutput::new(
                format!("Work {} active: {}", rec.id, rec.title),
                json!({ "command": "work.start", "work": rec }),
            ))
        }
        Some("block") => {
            args.validate(
                "work block",
                2,
                &["goal", "node", "id", "why", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_block(goal_id, work_id, why, actor)?;
            Ok(CommandOutput::new(
                format!("Work {} blocked: {}", rec.id, rec.title),
                json!({ "command": "work.block", "work": rec }),
            ))
        }
        Some("unblock") => {
            args.validate(
                "work unblock",
                2,
                &["goal", "node", "id", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_unblock(goal_id, work_id, actor)?;
            Ok(CommandOutput::new(
                format!("Work {} ready: {}", rec.id, rec.title),
                json!({ "command": "work.unblock", "work": rec }),
            ))
        }
        Some("fail") => {
            args.validate(
                "work fail",
                2,
                &["goal", "node", "id", "why", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_fail(goal_id, work_id, why, actor)?;
            Ok(CommandOutput::new(
                format!("Work {} failed: {}", rec.id, rec.title),
                json!({ "command": "work.fail", "work": rec }),
            ))
        }
        Some("retry") => {
            args.validate(
                "work retry",
                2,
                &["goal", "node", "id", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_retry(goal_id, work_id, actor)?;
            Ok(CommandOutput::new(
                format!(
                    "Work {} ready (retry {}/{}): {}",
                    rec.id, rec.retry_count, rec.retry_limit, rec.title
                ),
                json!({ "command": "work.retry", "work": rec }),
            ))
        }
        Some("supersede") => {
            args.validate(
                "work supersede",
                2,
                &["goal", "node", "id", "by", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let by = args.opt("by");
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_supersede(goal_id, work_id, by, actor)?;
            Ok(CommandOutput::new(
                format!("Work {} superseded: {}", rec.id, rec.title),
                json!({ "command": "work.supersede", "work": rec }),
            ))
        }
        Some("done") => {
            args.validate(
                "work done",
                2,
                &["goal", "node", "id", "changed", "changed-paths", "claim", "why", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let mut changed = args.opt_all("changed");
            changed.extend(args.opt_all("changed-paths"));
            let claim_opt = args.opt("claim");
            let why_opt = args.opt("why");
            if let (Some(c), Some(w)) = (claim_opt, why_opt) {
                if c.trim() != w.trim() {
                    return Err(CliError::invalid_argument(
                        "--claim and --why are aliases; give one summary, not two different ones",
                    ));
                }
            }
            let summary = claim_opt.or(why_opt).unwrap_or("").trim();
            if summary.is_empty() && changed.is_empty() {
                return Err(CliError::invalid_argument(
                    "work done requires a non-empty --claim/--why summary or at least one --changed/--changed-paths path",
                ));
            }
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.work_done(goal_id, work_id, changed, summary, actor)?;
            Ok(CommandOutput::new(
                format!("Work {} done: {}", rec.id, rec.title),
                json!({ "command": "work.done", "work": rec }),
            ))
        }
        Some("waive") => {
            args.validate(
                "work waive",
                2,
                &[
                    "goal", "node", "id", "why", "actor", "approver", "proof", "proof-json",
                    "decision", "proposal",
                ],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let work_id = args.opt("node").or_else(|| args.opt("id")).ok_or_else(|| {
                CliError::invalid_argument("missing required option --node (or --id)")
            })?;
            let actor = args.opt("actor").unwrap_or("cli");
            let home = if args.opt("decision").is_some() || args.opt("proposal").is_some() {
                None
            } else {
                Some(args.resolve_home()?)
            };
            let route = parse_waiver_route(args, home.as_deref())?;
            let (rec, receipt) = engine.work_waive(WorkWaiveInput {
                goal_id,
                work_id,
                why: args.opt("why"),
                actor,
                route,
            })?;
            Ok(CommandOutput::new(
                format!("Work {} waived: {}", rec.id, rec.title),
                json!({ "command": "work.waive", "work": rec, "receipt": receipt }),
            ))
        }
        Some("list") | None => {
            args.validate("work list", 2, &["goal"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let view = engine.goal_get(goal_id)?;
            let human = if view.detail.work_items.is_empty() {
                format!("Goal {goal_id} work items: none")
            } else {
                view.detail
                    .work_items
                    .iter()
                    .map(|w| {
                        format!(
                            "{} [{}] {}",
                            w.id,
                            format!("{:?}", w.status).to_lowercase(),
                            w.title
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "work.list", "goal_id": goal_id, "work_items": view.detail.work_items }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized work subcommand {other:?}; expected add, start, block, unblock, fail, retry, supersede, done, waive, list"
        ))),
    }
}

fn cmd_behavior(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("add") => {
            args.validate(
                "behavior add",
                2,
                &["id", "outcome", "statement", "applies-to"],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let outcome_id = args.req_opt("outcome")?;
            let statement = args.req_opt("statement")?;
            let applies_to = args.opt_all("applies-to");
            let rec = engine.behavior_add(id, outcome_id, statement, applies_to)?;
            Ok(CommandOutput::new(
                format!("Behavior {} active: {}", rec.behavior_id, rec.statement),
                json!({ "command": "behavior.add", "behavior": rec }),
            ))
        }
        Some("amend") => {
            args.validate(
                "behavior amend",
                2,
                &["id", "statement", "supports", "applies-to", "resolves-conflict"],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let statement = args.opt("statement").map(str::to_string);
            let supports = {
                let items = args.opt_all("supports");
                if items.is_empty() {
                    None
                } else {
                    Some(items)
                }
            };
            let applies_to = {
                let items = args.opt_all("applies-to");
                if items.is_empty() {
                    None
                } else {
                    Some(items)
                }
            };
            let resolves_conflict = args.opt("resolves-conflict");
            let rec =
                engine.behavior_amend(id, statement, supports, applies_to, resolves_conflict)?;
            Ok(CommandOutput::new(
                format!("Behavior {} amended: {}", rec.behavior_id, rec.statement),
                json!({
                    "command": "behavior.amend",
                    "behavior": rec,
                    "resolved_conflict": resolves_conflict,
                }),
            ))
        }
        Some("relocate") => {
            args.validate("behavior relocate", 2, &["id", "to"], &[], false)?;
            let id = args.req_opt("id")?;
            let to = args.opt_all("to");
            if to.is_empty() {
                return Err(CliError::invalid_argument(
                    "missing required option --to",
                ));
            }
            let rec = engine.behavior_relocate(id, to)?;
            Ok(CommandOutput::new(
                format!(
                    "Behavior {} relocated: {}",
                    rec.behavior_id,
                    rec.applies_to.join(", ")
                ),
                json!({ "command": "behavior.relocate", "behavior": rec }),
            ))
        }
        Some("acknowledge") => {
            args.validate("behavior acknowledge", 2, &["id", "why"], &[], false)?;
            let id = args.req_opt("id")?;
            let why = args.req_opt("why")?;
            let rec = engine.behavior_acknowledge(id, why)?;
            Ok(CommandOutput::new(
                format!(
                    "Behavior {} acknowledged at {}",
                    rec.behavior_id,
                    rec.last_acknowledged
                        .as_ref()
                        .map(|a| a.commit_sha.as_str())
                        .unwrap_or("-")
                ),
                json!({ "command": "behavior.acknowledge", "behavior": rec }),
            ))
        }
        Some("report-conflict") => {
            args.validate(
                "behavior report-conflict",
                2,
                &["id", "against", "kind", "why"],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let against = args.req_opt("against")?;
            let kind = BehaviorConflictKind::parse(args.req_opt("kind")?)?;
            let why = args.req_opt("why")?;
            let rec = engine.behavior_report_conflict(id, against, kind, why)?;
            Ok(CommandOutput::new(
                format!(
                    "Behavior conflict {} [{}] {} <-> {}: {}",
                    rec.id,
                    rec.kind.as_str(),
                    rec.behavior_id,
                    rec.against_behavior_id,
                    rec.why
                ),
                json!({ "command": "behavior.report-conflict", "conflict": rec }),
            ))
        }
        Some("retire") => {
            args.validate(
                "behavior retire",
                2,
                &[
                    "id", "why", "goal", "decision", "proposal", "actor", "approver", "proof",
                    "proof-json",
                ],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let via_decision = args.opt("decision").is_some() || args.opt("proposal").is_some();
            let home = if via_decision { None } else { Some(args.resolve_home()?) };
            let route = parse_waiver_route(args, home.as_deref())?;
            if !via_decision && args.opt("goal").is_some() {
                return Err(CliError::invalid_argument(
                    "behavior retire --goal is only valid with --decision/--proposal",
                ));
            }
            let (rec, receipt) = engine.behavior_retire_authorized(BehaviorRetireInput {
                behavior_id: id,
                goal_id: args.opt("goal"),
                why: args.opt("why"),
                actor,
                route,
            })?;
            Ok(CommandOutput::new(
                format!("Behavior {} retired", rec.behavior_id),
                json!({ "command": "behavior.retire", "behavior": rec, "receipt": receipt }),
            ))
        }
        Some("list") | None => {
            args.validate(
                "behavior list",
                2,
                &["applies-to", "outcome", "status"],
                &["history"],
                false,
            )?;
            let applies_to = args.opt("applies-to");
            let outcome_id = args.opt("outcome");
            let status = match args.opt("status") {
                Some("active") => Some(BehaviorStatus::Active),
                Some("retired") => Some(BehaviorStatus::Retired),
                Some("defect") => Some(BehaviorStatus::Defect),
                Some("all") => None,
                Some(other) => {
                    return Err(CliError::invalid_argument(format!(
                        "unrecognized behavior status {other:?}; expected active, retired, defect, or all"
                    )));
                }
                None => None,
            };
            let include_history = args.has_flag("history") || args.opt("status").is_some();
            let items =
                engine.behavior_list_with_history(applies_to, outcome_id, status, include_history)?;
            let non_retired_ids: std::collections::BTreeSet<&str> = items
                .iter()
                .filter(|b| b.status != BehaviorStatus::Retired)
                .map(|b| b.behavior_id.as_str())
                .collect();
            let active_conflicts: Vec<_> = engine
                .live_active_behavior_conflicts()?
                .into_iter()
                .filter(|c| {
                    non_retired_ids.contains(c.behavior_id.as_str())
                        || non_retired_ids.contains(c.against_behavior_id.as_str())
                })
                .collect();
            let mut human = if items.is_empty() {
                "Behaviors: none".to_string()
            } else {
                items
                    .iter()
                    .map(|b| {
                        format!(
                            "{} [{}] ({}) {}",
                            b.behavior_id,
                            format!("{:?}", b.status).to_lowercase(),
                            b.supported_outcome_ids().join(", "),
                            b.statement
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            if !active_conflicts.is_empty() {
                human.push_str("\nActive conflicts:\n");
                human.push_str(
                    &active_conflicts
                        .iter()
                        .map(|c| {
                            format!(
                                "{} [{}] {} <-> {}: {}",
                                c.id,
                                c.kind.as_str(),
                                c.behavior_id,
                                c.against_behavior_id,
                                c.why
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("\n"),
                );
            }
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "behavior.list",
                    "behaviors": items,
                    "active_conflicts": active_conflicts,
                }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized behavior subcommand {other:?}; expected add, amend, relocate, acknowledge, report-conflict, list, retire"
        ))),
    }
}

/// Resolves the explicit human flag from `--requires-human`, `--human true|false`, and
/// `--no-human[=true|false]`, refusing conflicting combinations.
// governs: B-0bf8e637
fn parse_explicit_human(args: &ParsedArgs) -> Result<Option<bool>, CliError> {
    let mut sources: Vec<(&str, bool)> = Vec::new();
    if args.flags.get("requires-human") == Some(&true) {
        sources.push(("--requires-human", true));
    }
    if let Some(v) = args.flags.get("no-human") {
        sources.push(("--no-human", !*v));
    }
    if let Some(raw) = args.opt("human") {
        let v = match raw {
            "true" => true,
            "false" => false,
            _ => {
                return Err(CliError::invalid_argument(format!(
                    "invalid boolean for --human: {raw:?}; expected true or false"
                )))
            }
        };
        sources.push(("--human", v));
    }
    let mut out: Option<bool> = None;
    for (flag, v) in &sources {
        if let Some(prev) = out {
            if prev != *v {
                return Err(CliError::invalid_argument(format!(
                    "conflicting human flags: {} disagree ({flag})",
                    sources.iter().map(|(f, _)| *f).collect::<Vec<_>>().join(", ")
                )));
            }
        }
        out = Some(*v);
    }
    Ok(out)
}

/// `--option` / `--choice` for resolve and answer; mixing both refuses.
fn parse_selected_option(args: &ParsedArgs) -> Result<String, CliError> {
    match (args.opt("option"), args.opt("choice")) {
        (Some(_), Some(_)) => Err(CliError::invalid_argument(
            "pass either --option or --choice, not both",
        )),
        (Some(v), None) | (None, Some(v)) if !v.trim().is_empty() => Ok(v.to_string()),
        _ => Err(CliError::invalid_argument("missing required option --option")),
    }
}

// governs: B-01c55bde, B-357ca283, B-b2d1516b
fn cmd_bug(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("report") => {
            args.validate(
                "bug report",
                2,
                &["title", "description", "behavior", "goal", "severity", "repro", "actor"],
                &[],
                false,
            )?;
            let rec = engine.bug_report(
                args.opt("title").unwrap_or(""),
                args.opt("description").unwrap_or(""),
                args.opt("behavior"),
                args.opt("goal"),
                args.opt("severity"),
                args.opt("repro"),
                args.opt("actor").unwrap_or("cli"),
            )?;
            Ok(CommandOutput::new(
                format!("Bug {} open: {}", rec.id, rec.title),
                json!({
                    "command": "bug.report",
                    "id": rec.id,
                    "status": "open",
                    "title": rec.title,
                    "behavior_id": rec.behavior_id,
                    "goal_id": rec.goal_id,
                    "bug": rec,
                }),
            ))
        }
        Some("resolve") => {
            args.validate(
                "bug resolve",
                2,
                &["id", "resolution", "goal", "actor"],
                &[],
                false,
            )?;
            let id = args.req_opt("id")?;
            let rec = engine.bug_resolve(
                id,
                args.opt("resolution").unwrap_or(""),
                args.opt("goal"),
                args.opt("actor").unwrap_or("cli"),
            )?;
            Ok(CommandOutput::new(
                format!("Bug {} resolved", rec.id),
                json!({
                    "command": "bug.resolve",
                    "id": rec.id,
                    "status": "resolved",
                    "behavior_id": rec.behavior_id,
                    "goal_id": rec.goal_id,
                    "bug": rec,
                }),
            ))
        }
        Some("list") | None => {
            args.validate("bug list", 2, &[], &["history"], false)?;
            let bugs = engine.bug_list_with_history(args.has_flag("history"))?;
            let human = if bugs.is_empty() {
                "Bugs: none".to_string()
            } else {
                bugs.iter()
                    .map(|b| {
                        format!(
                            "{} [{}] {}",
                            b.id,
                            format!("{:?}", b.status).to_lowercase(),
                            b.title
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(human, json!({ "command": "bug.list", "bugs": bugs })))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized bug subcommand {other:?}; expected report, resolve, list"
        ))),
    }
}

fn cmd_bugs(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("bugs", 1, &[], &["stranded"], false)?;
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let report = engine.bugs_report(args.has_flag("stranded"))?;
    let mut lines = Vec::new();
    for b in &report.defect_behaviors {
        lines.push(format!(
            "behavior {} [defect] open_bugs={} remediation_goals={}",
            b.behavior_id,
            b.open_bugs.len(),
            if b.remediation_goals.is_empty() {
                "none".to_string()
            } else {
                b.remediation_goals.join(",")
            }
        ));
    }
    for g in &report.defect_goals {
        lines.push(format!(
            "goal {} [{:?}] bugs={}",
            g.goal_id,
            g.status,
            g.bug_ids.join(",")
        ));
    }
    for b in &report.open_bugs {
        lines.push(format!("bug {} {}", b.id, b.title));
    }
    let human = if lines.is_empty() {
        "Bugs: none".to_string()
    } else {
        lines.join("\n")
    };
    Ok(CommandOutput::new(
        human,
        json!({
            "command": "bugs",
            "stranded": report.stranded_only,
            "defect_behaviors": report.defect_behaviors,
            "defect_goals": report.defect_goals,
            "open_bugs": report.open_bugs,
        }),
    ))
}

/// Resolves the dual authorization route shared by `behavior retire`, `work waive`, and
/// `finding waive`: `--decision` + `--proposal` selects the bound single-use route; otherwise
/// live `CON-01` proof (`--approver`/`--proof`/Solo TTY) is used. Mixing both is refused.
fn parse_waiver_route<'a>(
    args: &'a ParsedArgs,
    home: Option<&'a Path>,
) -> Result<WaiverRoute<'a>, CliError> {
    let decision = args.opt("decision");
    let proposal = args.opt("proposal");
    match (decision, proposal) {
        (Some(d), Some(p)) => {
            if args.opt("approver").is_some()
                || args.opt("proof").is_some()
                || args.opt("proof-json").is_some()
            {
                return Err(CliError::invalid_argument(
                    "--decision/--proposal and --approver/--proof are mutually exclusive routes",
                ));
            }
            Ok(WaiverRoute::Bound {
                decision_id: d,
                proposal_id: p,
            })
        }
        (None, None) => {
            let home_dir = home.ok_or_else(|| {
                CliError::invalid_argument("could not determine home directory for CON-01 proof")
            })?;
            Ok(WaiverRoute::Human {
                home_dir,
                approval: parse_approval_submission(args)?,
            })
        }
        _ => Err(CliError::invalid_argument(
            "--decision and --proposal must be passed together",
        )),
    }
}

fn cmd_decide(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("request") => {
            args.validate(
                "decide request",
                2,
                &["goal", "id", "question", "option", "options", "trigger", "human", "actor"],
                &["no-human", "requires-human"],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let decision_id = args.opt("id");
            let question = args.req_opt("question")?;
            if args.options.contains_key("option") && args.options.contains_key("options") {
                return Err(CliError::invalid_argument(
                    "pass decision options with either --option or --options, not both",
                ));
            }
            let options = if args.options.contains_key("options") {
                args.opt_all("options")
            } else {
                args.opt_all("option")
            };
            let explicit_human = parse_explicit_human(args)?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.decide_request_full(DecideRequestInput {
                goal_id,
                decision_id,
                question: question.to_string(),
                options,
                trigger: args.opt("trigger"),
                explicit_human,
                actor,
            })?;
            Ok(CommandOutput::new(
                format!(
                    "Decision {} pending (human={}): {}",
                    rec.id, rec.requires_human, rec.question
                ),
                json!({ "command": "decide.request", "decision": rec }),
            ))
        }
        Some("propose") => {
            args.validate(
                "decide propose",
                2,
                &[
                    "goal", "decision", "recommend", "rationale", "actor", "action", "subject",
                    "new-outcome", "new-criterion",
                ],
                &[],
                false,
            )?;
            let new_criteria = args.opt_all("new-criterion");
            let escalation = if args.opt("action").is_some()
                || args.opt("subject").is_some()
                || args.opt("new-outcome").is_some()
                || !new_criteria.is_empty()
            {
                Some(EscalationInput {
                    action: args.opt("action"),
                    subject: args.opt("subject"),
                    new_outcome: args.opt("new-outcome"),
                    new_criteria,
                })
            } else {
                None
            };
            let rec = engine.decide_propose(ProposeInput {
                goal_id: args.req_opt("goal")?,
                decision_id: args.req_opt("decision")?,
                recommend: args.req_opt("recommend")?,
                rationale: args.req_opt("rationale")?,
                actor: args.req_opt("actor")?,
                escalation,
            })?;
            Ok(CommandOutput::new(
                format!(
                    "Proposal {} recorded for {} -> {} ({})",
                    rec.id, rec.decision_id, rec.recommended_option, rec.context_digest
                ),
                json!({ "command": "decide.propose", "proposal": rec }),
            ))
        }
        Some("resolve") => {
            args.validate(
                "decide resolve",
                2,
                &[
                    "goal", "id", "option", "choice", "rationale", "actor", "proposal",
                    "assessment", "approver", "proof", "proof-json",
                ],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let dec_id = args.req_opt("id")?;
            let option = parse_selected_option(args)?;
            let rationale = args.opt("rationale").unwrap_or("");
            let actor = args.opt("actor").unwrap_or("agent");
            let rec = match (args.opt("proposal"), args.opt("assessment")) {
                (Some(prop), Some(assess)) => engine.decide_resolve_with_assessment(
                    goal_id, dec_id, &option, rationale, actor, prop, assess,
                )?,
                (None, None) => {
                    let home = args.resolve_home().ok();
                    let approval = Some(parse_approval_submission(args)?);
                    engine.decide_resolve(
                        goal_id,
                        dec_id,
                        option.as_str(),
                        rationale,
                        actor,
                        home.as_deref(),
                        approval,
                    )?
                }
                _ => {
                    return Err(CliError::invalid_argument(
                        "--proposal and --assessment must be passed together",
                    ))
                }
            };
            Ok(CommandOutput::new(
                format!(
                    "Decision {} resolved -> {}",
                    rec.id,
                    rec.selected_option.as_deref().unwrap_or("")
                ),
                json!({ "command": "decide.resolve", "decision": rec }),
            ))
        }
        Some("answer") => {
            args.validate(
                "decide answer",
                2,
                &[
                    "goal", "id", "option", "choice", "rationale", "actor", "approver", "proof",
                    "proof-json",
                ],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let dec_id = args.req_opt("id")?;
            let option = parse_selected_option(args)?;
            let rationale = args.opt("rationale").unwrap_or("");
            let actor = args.opt("actor").unwrap_or("cli");
            let home = args.resolve_home()?;
            let approval = Some(parse_approval_submission(args)?);
            let (rec, goal_status) = engine.decide_answer(
                goal_id, dec_id, &option, rationale, actor, &home, approval,
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Decision {} answered -> {} (goal status {:?})",
                    rec.id,
                    rec.selected_option.as_deref().unwrap_or(""),
                    goal_status
                ),
                json!({ "command": "decide.answer", "decision": rec, "goal_status": goal_status }),
            ))
        }
        Some("reassess") => {
            args.validate("decide reassess", 2, &["goal", "id", "actor"], &["force"], false)?;
            let actor = args.opt("actor").unwrap_or("cli");
            let invalidated =
                engine.decide_reassess(args.opt("goal"), args.opt("id"), args.has_flag("force"), actor)?;
            Ok(CommandOutput::new(
                format!("Reassessed decisions: {} entr(ies) invalidated", invalidated.len()),
                json!({ "command": "decide.reassess", "invalidated": invalidated }),
            ))
        }
        Some("list") | None => {
            args.validate("decide list", 2, &["goal"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let view = engine.goal_get(goal_id)?;
            let human = if view.detail.decisions.is_empty() {
                format!("Goal {goal_id} decisions: none")
            } else {
                view.detail
                    .decisions
                    .iter()
                    .map(|d| {
                        format!(
                            "{} [{}] {}",
                            d.id,
                            format!("{:?}", d.status).to_lowercase(),
                            d.question
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "decide.list", "goal_id": goal_id, "decisions": view.detail.decisions }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized decide subcommand {other:?}; expected request, propose, resolve, answer, reassess, list"
        ))),
    }
}

/// `ro proposal assess --goal G --proposal PROP [--brief-only | --mode ladder | --report PATH]`.
// governs: B-0bf8e637, B-21f4df25, B-b2d1516b
fn cmd_proposal(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    match args.subcommand(1) {
        Some("assess") => {}
        Some(other) => {
            return Err(CliError::invalid_argument(format!(
                "unrecognized proposal subcommand {other:?}; expected assess"
            )))
        }
        None => return Err(CliError::invalid_argument("missing proposal subcommand; expected assess")),
    }
    args.validate(
        "proposal assess",
        2,
        &["goal", "proposal", "mode", "report", "actor", "models-config"],
        &["brief-only"],
        false,
    )?;
    let selected = [
        args.has_flag("brief-only"),
        args.opt("mode").is_some(),
        args.opt("report").is_some(),
    ]
    .iter()
    .filter(|b| **b)
    .count();
    if selected > 1 {
        return Err(CliError::invalid_argument(
            "pass at most one of --brief-only, --mode, or --report",
        ));
    }
    if let Some(mode) = args.opt("mode") {
        if mode != "ladder" {
            return Err(CliError::invalid_argument(format!(
                "unrecognized --mode {mode:?}; expected ladder"
            )));
        }
    }
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let goal_id = args.req_opt("goal")?;
    let proposal_id = args.req_opt("proposal")?;
    let actor = args.opt("actor").unwrap_or("cli");
    if let Some(path) = args.opt("report") {
        let raw = fs::read_to_string(path)
            .map_err(|e| CliError::io(format!("failed to read --report {path:?}: {e}")))?;
        let rec = engine.proposal_assess_record(goal_id, proposal_id, &raw)?;
        return Ok(assessment_output(rec, None));
    }
    let brief = engine.proposal_assess_brief(goal_id, proposal_id, actor)?;
    if args.has_flag("brief-only") {
        return Ok(CommandOutput::new(
            brief.text.clone(),
            json!({ "command": "proposal.assess", "mode": "brief_only", "brief": brief }),
        ));
    }
    let models_config_path = args.opt("models-config").unwrap_or(".ro/models.json");
    let (raw, rung, tried) = crate::acp::run_proposal_assessment_ladder(
        &engine,
        models_config_path,
        goal_id,
        &brief.request_id,
        &brief.text,
    )?;
    let rec = engine.proposal_assess_record(goal_id, proposal_id, &raw)?;
    Ok(assessment_output(rec, Some(json!({ "rung": rung, "tried_rungs": tried }))))
}

fn assessment_output(rec: ro_core::types::AssessmentRecord, ladder: Option<Value>) -> CommandOutput {
    let human = format!(
        "Assessment {} for {}: {:?} (outcome_preserving={}, assessor={})",
        rec.id, rec.proposal_id, rec.verdict, rec.outcome_preserving, rec.assessor_actor
    );
    let payload = json!({ "command": "proposal.assess", "assessment": rec, "ladder": ladder });
    if rec.verdict == ro_core::types::AssessmentVerdict::Pass {
        CommandOutput::new(human, payload)
    } else {
        CommandOutput::with_failure(human, payload, 1)
    }
}

fn cmd_config(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("digest") => {
            args.validate("config digest", 2, &["kind", "path"], &[], false)?;
            let kind = ConfigKind::parse(args.req_opt("kind")?)?;
            let rel_path = args.req_opt("path")?;
            let bytes = read_rel_path_within_workspace(engine.workspace_root(), rel_path)?;
            let sha256 = compute_sha256_digest(&bytes);
            let action_digest =
                compute_action_digest("config.pin", kind.as_str(), sha256.as_bytes());
            Ok(CommandOutput::new(
                format!(
                    "Config {} ({rel_path}) sha256={sha256} action_digest={action_digest}",
                    kind.as_str()
                ),
                json!({
                    "command": "config.digest",
                    "kind": kind.as_str(),
                    "path": rel_path,
                    "sha256": sha256,
                    "action_digest": action_digest,
                }),
            ))
        }
        Some("pin") => {
            args.validate(
                "config pin",
                2,
                &["kind", "path", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let kind = ConfigKind::parse(args.req_opt("kind")?)?;
            let rel_path = args.req_opt("path")?;
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (record, receipt) =
                engine.config_pin(kind, rel_path, actor, &home, submission)?;
            Ok(CommandOutput::new(
                format!(
                    "Config {} pinned at {} ({}) receipt={}",
                    record.kind.as_str(),
                    record.path,
                    record.sha256,
                    receipt.receipt_id
                ),
                json!({
                    "command": "config.pin",
                    "pin": record,
                    "receipt": receipt,
                }),
            ))
        }
        Some("verify") => {
            args.validate("config verify", 2, &["kind", "path"], &[], false)?;
            let kind = ConfigKind::parse(args.req_opt("kind")?)?;
            let rel_path = args.req_opt("path")?;
            let verified = engine.config_verify(kind, rel_path)?;
            Ok(CommandOutput::new(
                format!(
                    "Config {} ({rel_path}) verified sha256={}",
                    verified.kind.as_str(),
                    verified.sha256
                ),
                json!({
                    "command": "config.verify",
                    "kind": verified.kind.as_str(),
                    "path": rel_path,
                    "sha256": verified.sha256,
                    "verified": true,
                }),
            ))
        }
        Some("show") => {
            args.validate("config show", 2, &[], &[], false)?;
            let repo = engine.repo_config()?;
            let pin_path = engine.store().ro_dir().join("config-pins.json");
            let pins = if pin_path.is_file() {
                ConfigPinStore::load_from_file(&pin_path)?
            } else {
                ConfigPinStore::new()
            };
            let eff_retry = repo
                .defaults
                .default_retry_limit
                .unwrap_or(DEFAULT_WORK_RETRY_LIMIT);
            let eff_cert = repo.defaults.require_certification.unwrap_or(true);
            let eff_tests = repo.defaults.require_test_registry.unwrap_or(true);
            let human = format!(
                "Repo {} ({})\n  default_branch: {}\n  default_retry_limit: {}\n  max_run_steps: {}\n  require_certification: {}\n  require_test_registry: {}\n  pins: {}",
                repo.repo_name,
                repo.repo_id,
                repo.default_branch,
                eff_retry,
                repo.defaults
                    .max_run_steps
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| "unset".to_string()),
                eff_cert,
                eff_tests,
                pins.pins.len()
            );
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "config.show",
                    "repo_id": repo.repo_id,
                    "repo_name": repo.repo_name,
                    "default_branch": repo.default_branch,
                    "defaults": repo.defaults,
                    "effective_defaults": {
                        "default_retry_limit": eff_retry,
                        "max_run_steps": repo.defaults.max_run_steps,
                        "require_certification": eff_cert,
                        "require_test_registry": eff_tests,
                    },
                    "pins": pins,
                }),
            ))
        }
        Some("set") => {
            args.validate(
                "config set",
                2,
                &["key", "value", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let key = args.req_opt("key")?;
            let value = args.req_opt("value")?;
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (repo, receipt) = engine.config_set(
                key,
                value,
                actor,
                &home,
                args.opt("approver"),
                submission,
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Set repo default {key}={value} (receipt={})",
                    receipt.receipt_id
                ),
                json!({
                    "command": "config.set",
                    "key": key,
                    "value": value,
                    "defaults": repo.defaults,
                    "receipt": receipt,
                }),
            ))
        }
        Some("list") | None => {
            args.validate("config list", 2, &[], &[], false)?;
            let pin_path = engine.store().ro_dir().join("config-pins.json");
            let pins = if pin_path.is_file() {
                ConfigPinStore::load_from_file(&pin_path)?
            } else {
                ConfigPinStore::new()
            };
            let human = if pins.pins.is_empty() {
                "Config pins: none".to_string()
            } else {
                pins.pins
                    .values()
                    .map(|p| format!("{} {} {}", p.kind.as_str(), p.path, p.sha256))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "config.list", "pins": pins }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized config subcommand {other:?}; expected show, set, digest, pin, verify, list"
        ))),
    }
}

fn cmd_authority(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let repo = engine.repo_config()?;
    let home = args.resolve_home()?;
    match args.subcommand(1) {
        Some("status") | None => {
            args.validate("authority status", 2, &[], &[], false)?;
            let verifier =
                AuthorityVerifier::from_home_dir(engine.store(), &repo.repo_id, &home, &clock)?;
            let policy = verifier.load_effective_policy()?;
            let history = read_authority_history(engine.store().ro_dir())?;
            let mode = format!("{:?}", policy.sod_mode).to_lowercase();
            let approvers_count = policy.trusted_approver_keys.len();
            Ok(CommandOutput::new(
                format!(
                    "Authority status for {} mode={} approvers={} history_entries={}",
                    repo.repo_id,
                    mode,
                    approvers_count,
                    history.len()
                ),
                json!({
                    "command": "authority.status",
                    "repo_id": repo.repo_id,
                    "mode": mode,
                    "approvers_count": approvers_count,
                    "trust_root_path": verifier.trust_root_path().to_string_lossy(),
                    "history_entries": history.len(),
                }),
            ))
        }
        Some("keygen") => {
            args.validate(
                "authority keygen",
                2,
                &["key-id", "passphrase", "passphrase-env", "keystore-dir"],
                &[],
                false,
            )?;
            let key_id = args.req_opt("key-id")?;
            let passphrase = resolve_passphrase(args)?;
            let ks_dir = resolve_keystore_dir(args, &home);
            let ks = EncryptedFileKeyStore::new(&ks_dir, passphrase);
            let pub_hex = ks.generate_key(key_id)?;
            Ok(CommandOutput::new(
                format!("Generated Ed25519 key {key_id} public_key={pub_hex}"),
                json!({
                    "command": "authority.keygen",
                    "key_id": key_id,
                    "public_key_hex": pub_hex,
                    "keystore_dir": ks_dir.to_string_lossy(),
                }),
            ))
        }
        Some("enable-regulated") => {
            args.validate(
                "authority enable-regulated",
                2,
                &[
                    "policy",
                    "approver-id",
                    "role",
                    "key-id",
                    "passphrase",
                    "passphrase-env",
                    "keystore-dir",
                ],
                &["no-mirror"],
                false,
            )?;
            let verifier =
                AuthorityVerifier::from_home_dir(engine.store(), &repo.repo_id, &home, &clock)?;
            let write_mirror = !args.has_flag("no-mirror");
            let policy: AuthorityPolicy = if let Some(policy_path) = args.opt("policy") {
                let bytes = fs::read(policy_path).map_err(|e| {
                    CliError::io(format!("failed to read policy file {policy_path:?}: {e}"))
                })?;
                serde_json::from_slice(&bytes).map_err(|e| {
                    CliError::invalid_argument(format!("invalid authority policy JSON: {e}"))
                })?
            } else {
                let approver_id = args.req_opt("approver-id")?;
                let role = args.opt("role").unwrap_or("lead");
                let key_id = args.opt("key-id").unwrap_or(approver_id);
                let passphrase = resolve_passphrase(args)?;
                let ks = EncryptedFileKeyStore::new(resolve_keystore_dir(args, &home), passphrase);
                let pub_hex = ks.public_key_hex(key_id)?;
                let mut approvers = BTreeMap::new();
                approvers.insert(approver_id.to_string(), pub_hex);
                let mut roles = BTreeMap::new();
                roles.insert(approver_id.to_string(), role.to_string());
                let mut policy = AuthorityPolicy {
                    schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
                    repo_id: repo.repo_id.clone(),
                    sod_mode: SoDMode::Regulated,
                    trusted_approver_keys: approvers,
                    trusted_suite_issuer_keys: BTreeMap::new(),
                    four_eyes_roles: roles,
                    policy_signature_hex: String::new(),
                };
                sign_authority_policy(&ks, key_id, &mut policy)?;
                policy
            };
            verifier.enable_regulated(&policy, write_mirror)?;
            Ok(CommandOutput::new(
                format!("Authority mode for {} enabled -> regulated", repo.repo_id),
                json!({
                    "command": "authority.enable_regulated",
                    "repo_id": repo.repo_id,
                    "mode": "regulated",
                    "mirror_written": write_mirror,
                }),
            ))
        }
        Some("sign-action") => {
            args.validate(
                "authority sign-action",
                2,
                &[
                    "action",
                    "subject",
                    "payload",
                    "key-id",
                    "approver",
                    "role",
                    "ttl",
                    "passphrase",
                    "passphrase-env",
                    "keystore-dir",
                ],
                &[],
                false,
            )?;
            let action = args.req_opt("action")?;
            let subject = args.req_opt("subject")?;
            let payload = args.req_opt("payload")?;
            let key_id = args.req_opt("key-id")?;
            let approver_id = args.opt("approver").unwrap_or(key_id);
            let role = args.opt("role").unwrap_or("lead");
            let ttl_secs: u64 = args
                .opt("ttl")
                .map(|s| {
                    s.parse::<u64>()
                        .map_err(|_| CliError::invalid_argument(format!("invalid --ttl: {s:?}")))
                })
                .transpose()?
                .unwrap_or(300);
            let passphrase = resolve_passphrase(args)?;
            let ks = EncryptedFileKeyStore::new(resolve_keystore_dir(args, &home), passphrase);
            let now = clock.now_unix_secs();
            let action_digest = compute_action_digest(action, subject, payload.as_bytes());
            let nonce = generate_nonce();
            let token = sign_person_token(
                &ks,
                key_id,
                approver_id,
                role,
                action_digest.clone(),
                now,
                now.saturating_add(ttl_secs),
                nonce,
            )?;
            let proof = ApprovalProof::PersonSigned(token);
            Ok(CommandOutput::new(
                format!("Signed CON-01 proof for {action}:{subject} ({action_digest})"),
                json!({
                    "command": "authority.sign_action",
                    "action_digest": action_digest,
                    "proof": proof,
                }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized authority subcommand {other:?}; expected status, keygen, enable-regulated, sign-action"
        ))),
    }
}

fn cmd_evidence(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("record") => {
            args.validate(
                "evidence record",
                2,
                &["goal", "subject", "kind", "verdict", "summary", "actor", "commit"],
                &["dirty"],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let subject = args.req_opt("subject")?;
            let kind = EvidenceKind::parse(args.req_opt("kind")?)?;
            let verdict = EvidenceVerdict::parse(args.req_opt("verdict")?)?;
            let summary = args.req_opt("summary")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let commit_sha = args.opt("commit").map(str::to_string);
            let dirty = args.has_flag("dirty");
            let rec = engine.evidence_record(
                goal_id, subject, kind, verdict, summary, actor, commit_sha, dirty,
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Evidence {} recorded for {} ({:?})",
                    rec.id, rec.subject_id, rec.verdict
                ),
                json!({ "command": "evidence.record", "evidence": rec }),
            ))
        }
        Some("inadmissible") => {
            args.validate(
                "evidence inadmissible",
                2,
                &["goal", "id", "why", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let id = args.req_opt("id")?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.evidence_inadmissible(goal_id, id, why, actor)?;
            Ok(CommandOutput::new(
                format!(
                    "Evidence {} marked inadmissible for {}: {}",
                    rec.id,
                    rec.subject_id,
                    rec.inadmissible_reason.as_deref().unwrap_or("-")
                ),
                json!({ "command": "evidence.inadmissible", "goal_id": goal_id, "evidence": rec }),
            ))
        }
        Some("list") | None => {
            args.validate("evidence list", 2, &["goal"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let view = engine.goal_get(goal_id)?;
            let human = if view.detail.evidence.is_empty() {
                format!("Goal {goal_id} evidence: none")
            } else {
                view.detail
                    .evidence
                    .iter()
                    .map(|e| {
                        let adm_tag = if e.admissible { "" } else { " [inadmissible]" };
                        format!(
                            "{} [{}{}] {} - {}",
                            e.id,
                            format!("{:?}", e.verdict).to_lowercase(),
                            adm_tag,
                            e.subject_id,
                            e.summary
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "evidence.list", "goal_id": goal_id, "evidence": view.detail.evidence }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized evidence subcommand {other:?}; expected record, inadmissible, list"
        ))),
    }
}

fn cmd_finding(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("add") => {
            args.validate(
                "finding add",
                2,
                &[
                    "goal", "title", "severity", "why", "consequence", "actor", "effort",
                    "scope-note", "effort-note",
                ],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let title = args.req_opt("title")?;
            let severity = FindingSeverity::parse(args.opt("severity").unwrap_or("blocking"))?;
            let why = args.req_opt("why")?;
            let consequence = validate_optional_consequence(args.opt("consequence"))
                .map_err(CliError::invalid_argument)?;
            let actor = args.opt("actor").unwrap_or("cli");
            if let (Some(a), Some(b)) = (args.opt("scope-note"), args.opt("effort-note")) {
                if a.trim() != b.trim() {
                    return Err(CliError::invalid_argument(
                        "--scope-note and --effort-note are aliases; give one note, not two different ones",
                    ));
                }
            }
            let effort = build_effort_to_fix(
                args.opt("effort"),
                args.opt("scope-note").or_else(|| args.opt("effort-note")),
            )?;
            let rec = engine.finding_add_with_effort(
                goal_id,
                title,
                severity,
                why,
                consequence,
                effort,
                actor,
            )?;
            Ok(CommandOutput::new(
                format!("Finding {} open ({:?}): {}", rec.id, rec.severity, rec.title),
                json!({ "command": "finding.add", "finding": rec }),
            ))
        }
        Some("resolve") => {
            args.validate(
                "finding resolve",
                2,
                &["goal", "id", "resolution", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let id = args.req_opt("id")?;
            let resolution = args.req_opt("resolution")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.finding_resolve(goal_id, id, resolution, actor)?;
            Ok(CommandOutput::new(
                format!("Finding {} resolved: {}", rec.id, rec.title),
                json!({ "command": "finding.resolve", "finding": rec }),
            ))
        }
        Some("ignore") => {
            args.validate(
                "finding ignore",
                2,
                &["goal", "id", "why", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let id = args.req_opt("id")?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let home = args.resolve_home()?;
            let approval = parse_approval_submission(args)?;
            let (rec, receipt) =
                engine.finding_ignore_verified(goal_id, id, why, actor, &home, Some(approval))?;
            Ok(CommandOutput::new(
                format!("Finding {} ignored: {}", rec.id, rec.title),
                json!({ "command": "finding.ignore", "finding": rec, "receipt": receipt }),
            ))
        }
        Some("waive") => {
            args.validate(
                "finding waive",
                2,
                &[
                    "goal", "id", "decision", "proposal", "why", "actor", "approver", "proof",
                    "proof-json",
                ],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let id = args.req_opt("id")?;
            let actor = args.opt("actor").unwrap_or("cli");
            if args.opt("decision").is_some() && args.opt("proposal").is_none() {
                // Human route bound to a recorded, human-approved decision.
                let decision_id = args.req_opt("decision")?;
                let why = args.req_opt("why")?;
                let home = args.resolve_home()?;
                let approval = parse_approval_submission(args)?;
                let (rec, receipt) = engine.finding_waive_verified(
                    goal_id,
                    id,
                    decision_id,
                    why,
                    actor,
                    &home,
                    Some(approval),
                )?;
                return Ok(CommandOutput::new(
                    format!(
                        "Finding {} waived under {}: {}",
                        rec.id,
                        rec.decision_id.as_deref().unwrap_or(decision_id),
                        rec.title
                    ),
                    json!({ "command": "finding.waive", "finding": rec, "receipt": receipt }),
                ));
            }
            let home = if args.opt("proposal").is_some() {
                None
            } else {
                Some(args.resolve_home()?)
            };
            let route = parse_waiver_route(args, home.as_deref())?;
            let (rec, receipt) = engine.finding_waive_authorized(FindingWaiveInput {
                goal_id,
                finding_id: id,
                why: args.opt("why"),
                actor,
                route,
            })?;
            Ok(CommandOutput::new(
                format!(
                    "Finding {} waived{}: {}",
                    rec.id,
                    rec.decision_id
                        .as_deref()
                        .map(|d| format!(" under {d}"))
                        .unwrap_or_default(),
                    rec.title
                ),
                json!({ "command": "finding.waive", "finding": rec, "receipt": receipt }),
            ))
        }
        Some("carry") => {
            args.validate(
                "finding carry",
                2,
                &["goal", "id", "to", "to-behavior", "report", "why", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let id = args.req_opt("id")?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let to_goal = args.opt("to");
            let to_behavior = args.opt("to-behavior");
            let report = args.opt("report");
            match (to_goal, to_behavior) {
                (Some(_), Some(_)) | (None, None) => Err(CliError::invalid_argument(
                    "finding carry requires exactly one of --to <GOAL_ID> or --to-behavior <BEHAVIOR_ID>",
                )),
                (Some(dst_goal), None) => {
                    if report.is_some() {
                        return Err(CliError::invalid_argument(
                            "--report is only valid together with --to-behavior",
                        ));
                    }
                    let (src, dst) =
                        engine.finding_carry_to_goal(goal_id, id, dst_goal, why, actor)?;
                    Ok(CommandOutput::new(
                        format!(
                            "Finding {} carried from {} to {} as {}",
                            src.id, goal_id, dst_goal, dst.id
                        ),
                        json!({
                            "command": "finding.carry",
                            "finding": src,
                            "target_finding": dst,
                        }),
                    ))
                }
                (None, Some(behavior_id)) => {
                    let report_text = report.ok_or_else(|| {
                        CliError::invalid_argument(
                            "finding carry --to-behavior requires non-empty --report <TEXT>",
                        )
                    })?;
                    let (src, behavior) = engine.finding_carry_to_behavior(
                        goal_id,
                        id,
                        behavior_id,
                        report_text,
                        why,
                        actor,
                    )?;
                    Ok(CommandOutput::new(
                        format!(
                            "Finding {} carried from {} onto behavior {} (marked defect)",
                            src.id, goal_id, behavior.behavior_id
                        ),
                        json!({
                            "command": "finding.carry",
                            "finding": src,
                            "behavior": behavior,
                        }),
                    ))
                }
            }
        }
        Some("uncarry") => {
            args.validate(
                "finding uncarry",
                2,
                &["goal", "id", "why", "actor"],
                &[],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let id = args.req_opt("id")?;
            let why = args.req_opt("why")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let rec = engine.finding_uncarry(goal_id, id, why, actor)?;
            Ok(CommandOutput::new(
                format!("Finding {} restored to open: {}", rec.id, rec.title),
                json!({ "command": "finding.uncarry", "finding": rec }),
            ))
        }
        Some("show") => {
            args.validate("finding show", 2, &["goal", "id"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let id = args.req_opt("id")?;
            let view = engine.goal_get(goal_id)?;
            let finding = view
                .detail
                .findings
                .iter()
                .find(|f| f.id == id)
                .ok_or_else(|| {
                    CliError::Core(ro_core::error::CoreError::NotFound {
                        detail: format!("finding {id:?} not found in goal {goal_id:?}"),
                    })
                })?;
            let mut lines = vec![
                format!(
                    "Finding {} [{:?}/{:?}]: {}",
                    finding.id, finding.severity, finding.status, finding.title
                ),
                format!("Why: {}", finding.why),
            ];
            if let Some(c) = finding.consequence.as_deref() {
                lines.push(format!("Consequence: {c}"));
            }
            if let Some(e) = finding.effort_to_fix.as_ref() {
                lines.push(format!("Effort to fix: {}", e.display()));
            }
            if let Some(r) = finding.resolution.as_deref() {
                lines.push(format!("Resolution: {r}"));
            }
            Ok(CommandOutput::new(
                lines.join("\n"),
                json!({ "command": "finding.show", "goal_id": goal_id, "finding": finding }),
            ))
        }
        Some("list") | None => {
            args.validate("finding list", 2, &["goal"], &["history"], false)?;
            // `--history` is accepted idempotently: finding list already returns every status.
            let goal_id = args.req_opt("goal")?;
            let findings = engine.finding_list_with_history(goal_id, args.has_flag("history"))?;
            let human = if findings.is_empty() {
                format!("Goal {goal_id} findings: none")
            } else {
                findings
                    .iter()
                    .map(|f| {
                        format!(
                            "{} [{:?}/{:?}] {}{}",
                            f.id,
                            f.severity,
                            f.status,
                            f.title,
                            f.effort_to_fix
                                .as_ref()
                                .map(|e| format!(" (effort: {})", e.display()))
                                .unwrap_or_default()
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({ "command": "finding.list", "goal_id": goal_id, "findings": findings }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized finding subcommand {other:?}; expected add, show, resolve, ignore, waive, carry, uncarry, list"
        ))),
    }
}

fn execute_suites_zero_shell(
    workspace_root: &Path,
    suites: &[TestSuiteConfig],
    goal_id: Option<&str>,
) -> Result<Vec<SuiteRunResult>, CliError> {
    let mut results = Vec::with_capacity(suites.len());
    for suite in suites {
        let mut ro_vars = vec![("RO_TEST_SUITE_ID", suite.id.clone())];
        if let Some(gid) = goal_id {
            ro_vars.push(("RO_GOAL_ID", gid.to_string()));
        }
        let out = run_zero_shell(
            workspace_root,
            &suite.command,
            suite.api_key_env.as_deref(),
            &ro_vars,
        )?;
        results.push(SuiteRunResult {
            suite_id: suite.id.clone(),
            command: suite.command.clone(),
            exit_code: out.exit_code,
            passed: out.success,
            stdout: out.stdout,
            stderr: out.stderr,
        });
    }
    Ok(results)
}

fn cmd_test(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("registry") => match args.subcommand(2) {
            Some("show") | None => {
                args.validate("test registry show", 3, &["goal"], &[], false)?;
                let goal_id = args.req_opt("goal")?;
                let view = engine.goal_get(goal_id)?;
                let human = if view.detail.test_registry.is_empty() {
                    format!("Goal {goal_id} test registry: none")
                } else {
                    view.detail
                        .test_registry
                        .iter()
                        .map(|t| format!("{} pattern={} cmd={}", t.id, t.pattern, t.command.join(" ")))
                        .collect::<Vec<_>>()
                        .join("\n")
                };
                Ok(CommandOutput::new(
                    human,
                    json!({
                        "command": "test.registry.show",
                        "goal_id": goal_id,
                        "entry_count": view.detail.test_registry.len(),
                        "test_registry": view.detail.test_registry,
                        "test_runs": view.detail.test_runs,
                    }),
                ))
            }
            Some("configure") => {
                args.validate(
                    "test registry configure",
                    3,
                    &["goal", "pattern", "covers", "config", "actor"],
                    &[],
                    true,
                )?;
                let goal_id = args.req_opt("goal")?;
                let actor = args.opt("actor").unwrap_or("cli");
                if let Some(pattern) = args.opt("pattern") {
                    if args.passthrough.is_empty() {
                        return Err(CliError::invalid_argument(
                            "test registry configure with --pattern requires a shell-free command after `--`",
                        ));
                    }
                    let covers = args.opt_all("covers");
                    let (entry, created) = engine.test_registry_upsert(
                        goal_id,
                        pattern,
                        args.passthrough.clone(),
                        covers,
                        actor,
                    )?;
                    return Ok(CommandOutput::new(
                        format!(
                            "Configured test registry {} for {} pattern={}",
                            entry.id, goal_id, entry.pattern
                        ),
                        json!({
                            "command": "test.registry.configure",
                            "goal_id": goal_id,
                            "created": created,
                            "entries": [entry],
                        }),
                    ));
                }

                if !args.passthrough.is_empty() {
                    return Err(CliError::invalid_argument(
                        "passthrough command after `--` requires --pattern on `test registry configure`",
                    ));
                }
                let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
                let (cfg, _) = load_pinned_tests_config(&engine, cfg_path)?;
                let changed = engine.goal_changed_paths(goal_id)?;
                let resolution = resolve_test_suites(&cfg, &changed);
                let covers = args.opt_all("covers");
                let mut entries = Vec::new();
                for suite in &resolution.selected_suites {
                    let pat = if suite.path_globs.is_empty() {
                        "**".to_string()
                    } else {
                        suite.path_globs.join(",")
                    };
                    let (entry, _) = engine.test_registry_upsert(
                        goal_id,
                        &pat,
                        suite.command.clone(),
                        covers.clone(),
                        actor,
                    )?;
                    entries.push(entry);
                }
                Ok(CommandOutput::new(
                    format!(
                        "Configured {} test registry entry(ies) for {} (mode={})",
                        entries.len(),
                        goal_id,
                        resolution.mode
                    ),
                    json!({
                        "command": "test.registry.configure",
                        "goal_id": goal_id,
                        "mode": resolution.mode,
                        "coarse_fallback": resolution.coarse_fallback,
                        "entries": entries,
                    }),
                ))
            }
            Some(other) => Err(CliError::invalid_argument(format!(
                "unrecognized test registry subcommand {other:?}; expected show, configure"
            ))),
        },
        Some("configure") => {
            args.validate(
                "test configure",
                2,
                &[
                    "config",
                    "from",
                    "payload",
                    "suite",
                    "pattern",
                    "api-key-env",
                    "actor",
                    "approver",
                    "proof",
                    "proof-json",
                ],
                &["fallback-coarse"],
                true,
            )?;
            let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;

            let (new_bytes, action_payload, parsed_cfg) = if let Some(from_path) = args.opt("from") {
                if args.opt("payload").is_some() || args.opt("suite").is_some() || !args.passthrough.is_empty() {
                    return Err(CliError::invalid_argument(
                        "--from cannot be combined with --payload, --suite, or `-- <cmd>`",
                    ));
                }
                let raw = fs::read(from_path).map_err(|e| {
                    CliError::io(format!("failed to read --from {from_path:?}: {e}"))
                })?;
                let val: Value = serde_json::from_slice(&raw).map_err(|e| {
                    CliError::invalid_argument(format!("invalid JSON in {from_path:?}: {e}"))
                })?;
                let parsed = parse_tests_config_value(&val, cfg_path)?;
                let canonical = serialize_tests_config(&parsed)?;
                let raw_sha = compute_sha256_digest(&raw);
                (canonical, raw_sha, parsed)
            } else if let Some(raw_payload) = args.opt("payload") {
                if args.opt("suite").is_some() || !args.passthrough.is_empty() {
                    return Err(CliError::invalid_argument(
                        "--payload cannot be combined with --suite or `-- <cmd>`",
                    ));
                }
                let val: Value = serde_json::from_str(raw_payload).map_err(|e| {
                    CliError::invalid_argument(format!("invalid --payload JSON: {e}"))
                })?;
                let parsed = parse_tests_config_value(&val, cfg_path)?;
                let canonical = serialize_tests_config(&parsed)?;
                let raw_sha = compute_sha256_digest(raw_payload.as_bytes());
                (canonical, raw_sha, parsed)
            } else {
                let suite_id = args.opt("suite").unwrap_or("default").trim();
                if suite_id.is_empty() {
                    return Err(CliError::invalid_argument("--suite must not be empty"));
                }
                if args.passthrough.is_empty() {
                    return Err(CliError::invalid_argument(
                        "test configure requires `--from <PATH>`, `--payload <JSON>`, or `-- <shell-free command...>`",
                    ));
                }
                validate_shell_free_argv(&args.passthrough, "test configure")?;
                let mut patterns = args.opt_all("pattern");
                if patterns.is_empty() {
                    patterns.push("**".to_string());
                }
                for pat in &patterns {
                    validate_applies_to_pattern(pat.trim())?;
                }
                let fallback_coarse = args.has_flag("fallback-coarse");
                let api_key_env = args.opt("api-key-env").map(str::to_string);

                let target_abs = resolve_rel_path_within_workspace(engine.workspace_root(), cfg_path)?;
                let mut cfg = if target_abs.is_file() {
                    let (existing, _) = load_pinned_tests_config(&engine, cfg_path)?;
                    existing
                } else {
                    TestsConfigFile {
                        schema_version: STORE_SCHEMA_VERSION.to_string(),
                        suites: Vec::new(),
                        test_paths: Vec::new(),
                        test_inputs_exclude: Vec::new(),
                        normalized_from_legacy_single: false,
                    }
                };
                let new_suite = TestSuiteConfig {
                    id: suite_id.to_string(),
                    command: args.passthrough.clone(),
                    path_globs: patterns.iter().map(|p| p.trim().to_string()).collect(),
                    fallback_coarse,
                    api_key_env,
                };
                if let Some(slot) = cfg.suites.iter_mut().find(|s| s.id == suite_id) {
                    *slot = new_suite;
                } else {
                    cfg.suites.push(new_suite);
                }
                let canonical = serialize_tests_config(&cfg)?;
                let check_val: Value = serde_json::from_slice(&canonical)
                    .map_err(|e| CliError::invalid_argument(e.to_string()))?;
                let parsed = parse_tests_config_value(&check_val, cfg_path)?;
                let sig_payload = format!(
                    "{suite_id}:{}:{fallback_coarse}:{}",
                    patterns.join(","),
                    args.passthrough.join(" ")
                );
                (canonical, sig_payload, parsed)
            };

            let (pin, receipt) = engine.write_and_pin_config(
                ConfigKind::Tests,
                cfg_path,
                &new_bytes,
                "test.configure",
                cfg_path,
                &action_payload,
                &format!("Configure and pin tests config at {cfg_path}"),
                actor,
                &home,
                args.opt("approver"),
                submission,
            )?;

            Ok(CommandOutput::new(
                format!(
                    "Configured and pinned {} ({} suite(s), sha256={})",
                    cfg_path,
                    parsed_cfg.suites.len(),
                    pin.sha256
                ),
                json!({
                    "command": "test.configure",
                    "path": cfg_path,
                    "suites": parsed_cfg.suites,
                    "test_paths": parsed_cfg.test_paths,
                    "test_inputs_exclude": parsed_cfg.test_inputs_exclude,
                    "pin": pin,
                    "receipt": receipt,
                }),
            ))
        }
        Some("all") => {
            args.validate(
                "test all",
                2,
                &["goal", "config", "commit", "actor"],
                &["rerun-failed", "dirty"],
                false,
            )?;
            let goal_id = args.opt("goal");
            let actor = args.opt("actor").unwrap_or("cli");
            let rerun_failed = args.has_flag("rerun-failed");
            let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
            let (cfg, _) = load_pinned_tests_config(&engine, cfg_path)?;
            let git = detect_git_hygiene(engine.workspace_root());
            let dirty = args.has_flag("dirty") || git.dirty;
            let commit_sha = args.opt("commit").map(str::to_string).or(git.head_commit);

            let suites_to_run: Vec<TestSuiteConfig> = if rerun_failed {
                let newest = engine
                    .test_load_newest_whole_suite_run(goal_id)?
                    .ok_or_else(|| {
                        CliError::Core(ro_core::error::CoreError::NotFound {
                            detail: "no prior whole-suite test run found for --rerun-failed"
                                .to_string(),
                        })
                    })?;
                let failed_ids: std::collections::BTreeSet<String> = newest
                    .suites
                    .iter()
                    .filter(|s| !s.passed)
                    .map(|s| s.suite_id.clone())
                    .collect();
                if failed_ids.is_empty() {
                    return Ok(CommandOutput::new(
                        format!(
                            "No failed suites in newest run {}; nothing to rerun",
                            newest.receipt_id
                        ),
                        json!({
                            "command": "test.all",
                            "rerun_failed": true,
                            "prior_receipt_id": newest.receipt_id,
                            "skipped": "no_failed_suites",
                            "passed": true,
                            "suites": [],
                        }),
                    ));
                }
                let selected: Vec<TestSuiteConfig> = cfg
                    .suites
                    .iter()
                    .filter(|s| failed_ids.contains(&s.id))
                    .cloned()
                    .collect();
                if selected.is_empty() {
                    return Err(CliError::invalid_argument(format!(
                        "failed suite(s) {:?} from run {} no longer exist in {cfg_path}",
                        failed_ids, newest.receipt_id
                    )));
                }
                selected
            } else {
                cfg.suites.clone()
            };

            let results =
                execute_suites_zero_shell(engine.workspace_root(), &suites_to_run, goal_id)?;
            let all_passed = !results.is_empty() && results.iter().all(|r| r.passed);
            let kind = if rerun_failed { "rerun_failed" } else { "all" };
            let (receipt, goal_run) = engine.test_record_run_receipt(
                kind,
                goal_id,
                results.clone(),
                dirty,
                commit_sha,
                actor,
                if goal_id.is_some() {
                    Some(&suites_to_run)
                } else {
                    None
                },
            )?;

            let human = format!(
                "Test {} {} passed={} dirty={} suites={}",
                kind,
                receipt.receipt_id,
                all_passed,
                dirty,
                results.len()
            );
            let payload = json!({
                "command": "test.all",
                "rerun_failed": rerun_failed,
                "passed": all_passed,
                "dirty": dirty,
                "goal_id": goal_id,
                "receipt": receipt,
                "run": goal_run,
                "suites": results,
            });
            if all_passed {
                Ok(CommandOutput::new(human, payload))
            } else {
                Ok(CommandOutput::with_failure(human, payload, 1))
            }
        }
        Some("prune") => {
            args.validate("test prune", 2, &["goal"], &["dry-run"], false)?;
            let goal_id = args.opt("goal");
            let dry_run = args.has_flag("dry-run");
            let report = engine.test_prune(goal_id, dry_run)?;
            let human = if dry_run {
                format!(
                    "Test prune (dry-run): would_delete={} retained={}",
                    report.would_delete.len(),
                    report.retained.len()
                )
            } else {
                format!(
                    "Test prune: deleted={} retained={}",
                    report.deleted.len(),
                    report.retained.len()
                )
            };
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "test.prune",
                    "dry_run": report.dry_run,
                    "goal_id": report.goal_id,
                    "deleted": report.deleted,
                    "would_delete": report.would_delete,
                    "retained": report.retained,
                }),
            ))
        }
        Some("register") => {
            args.validate(
                "test register",
                2,
                &["goal", "pattern", "covers", "actor"],
                &[],
                true,
            )?;
            let goal_id = args.req_opt("goal")?;
            let pattern = args.req_opt("pattern")?;
            let covers = args.opt_all("covers");
            let actor = args.opt("actor").unwrap_or("cli");
            let entry = engine.test_register(
                goal_id,
                pattern,
                args.passthrough.clone(),
                covers,
                actor,
            )?;
            Ok(CommandOutput::new(
                format!("Registered test {} for pattern {}", entry.id, entry.pattern),
                json!({ "command": "test.register", "entry": entry }),
            ))
        }
        Some("list") | None => {
            args.validate("test list", 2, &["goal"], &[], false)?;
            let goal_id = args.req_opt("goal")?;
            let view = engine.goal_get(goal_id)?;
            let human = if view.detail.test_registry.is_empty() {
                format!("Goal {goal_id} test registry: none")
            } else {
                view.detail
                    .test_registry
                    .iter()
                    .map(|t| format!("{} pattern={} cmd={}", t.id, t.pattern, t.command.join(" ")))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "test.list",
                    "goal_id": goal_id,
                    "test_registry": view.detail.test_registry,
                    "test_runs": view.detail.test_runs,
                }),
            ))
        }
        Some("run") => {
            args.validate(
                "test run",
                2,
                &["goal", "actor", "commit", "config", "path"],
                &["dirty"],
                true,
            )?;
            let goal_id = args.req_opt("goal")?;
            let actor = args.opt("actor").unwrap_or("cli");
            let git = detect_git_hygiene(engine.workspace_root());
            let dirty = args.has_flag("dirty") || git.dirty;
            let commit_sha = args.opt("commit").map(str::to_string).or(git.head_commit);

            if !args.passthrough.is_empty() {
                return Err(CliError::Core(ro_core::error::CoreError::Exec(
                    ro_exec::error::ExecError::ConfigUnapproved {
                        detail: "unpinned passthrough arguments after `--` are forbidden on `ro test run`; run from a digest-pinned tests config".to_string(),
                    },
                )));
            }
            let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
            let (cfg, _) = load_pinned_tests_config(&engine, cfg_path)?;
            let explicit_paths = args.opt_all("path");
            let changed_paths = if !explicit_paths.is_empty() {
                explicit_paths
            } else {
                engine.goal_changed_paths(goal_id)?
            };
            let resolution = resolve_test_suites(&cfg, &changed_paths);
            let results = execute_suites_zero_shell(
                engine.workspace_root(),
                &resolution.selected_suites,
                Some(goal_id),
            )?;
            let all_passed = !results.is_empty() && results.iter().all(|r| r.passed);
            let (receipt, run_rec_opt) = engine.test_record_run_receipt(
                &resolution.mode,
                Some(goal_id),
                results.clone(),
                dirty,
                commit_sha,
                actor,
                None,
            )?;
            let run_rec = run_rec_opt.expect("goal_id was Some");

            let agg_exit = if all_passed {
                results.first().and_then(|r| r.exit_code).or(Some(0))
            } else {
                results
                    .iter()
                    .find(|r| !r.passed)
                    .and_then(|r| r.exit_code)
                    .or(Some(1))
            };
            let agg_stdout = results
                .iter()
                .map(|r| r.stdout.as_str())
                .collect::<Vec<_>>()
                .join("");
            let agg_stderr = results
                .iter()
                .map(|r| r.stderr.as_str())
                .collect::<Vec<_>>()
                .join("");

            let human = format!(
                "Test run {} for {} mode={} passed={} dirty={} suites={}",
                run_rec.run_id,
                goal_id,
                resolution.mode,
                run_rec.passed,
                run_rec.dirty,
                results.len()
            );
            let payload = json!({
                "command": "test.run",
                "mode": resolution.mode,
                "coarse_fallback": resolution.coarse_fallback,
                "coarse_trigger_paths": resolution.coarse_trigger_paths,
                "excluded_paths": resolution.excluded_paths,
                "run": run_rec,
                "receipt": receipt,
                "suites": results,
                "exit_code": agg_exit,
                "stdout": agg_stdout,
                "stderr": agg_stderr,
            });
            if all_passed {
                Ok(CommandOutput::new(human, payload))
            } else {
                Ok(CommandOutput::with_failure(human, payload, 1))
            }
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized test subcommand {other:?}; expected registry, configure, all, prune, register, list, run"
        ))),
    }
}

fn cmd_test_paths(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("set") => {
            args.validate(
                "test-paths set",
                2,
                &["add", "remove", "config", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
            let mut adds: Vec<String> = args
                .opt_all("add")
                .into_iter()
                .map(|s| s.trim().to_string())
                .collect();
            let mut removes: Vec<String> = args
                .opt_all("remove")
                .into_iter()
                .map(|s| s.trim().to_string())
                .collect();
            adds.sort();
            adds.dedup();
            removes.sort();
            removes.dedup();
            if adds.is_empty() && removes.is_empty() {
                return Err(CliError::invalid_argument(
                    "test-paths set requires at least one --add <GLOB> or --remove <GLOB>",
                ));
            }
            for p in adds.iter().chain(removes.iter()) {
                validate_applies_to_pattern(p)?;
                if BUILTIN_TEST_PATTERNS.contains(&p.as_str()) {
                    return Err(CliError::invalid_argument(format!(
                        "{p:?} is a built-in test pattern and cannot be added or removed"
                    )));
                }
            }
            for p in &adds {
                if removes.contains(p) {
                    return Err(CliError::invalid_argument(format!(
                        "{p:?} cannot appear in both --add and --remove"
                    )));
                }
            }
            let (mut cfg, _) = load_pinned_tests_config(&engine, cfg_path)?;
            let mut set: std::collections::BTreeSet<String> =
                cfg.test_paths.into_iter().collect();
            for p in &adds {
                set.insert(p.clone());
            }
            for p in &removes {
                set.remove(p);
            }
            cfg.test_paths = set.into_iter().collect();
            let new_bytes = serialize_tests_config(&cfg)?;
            let sig_payload = format!("add={};remove={}", adds.join(","), removes.join(","));
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (pin, receipt) = engine.write_and_pin_config(
                ConfigKind::Tests,
                cfg_path,
                &new_bytes,
                "test_paths.set",
                cfg_path,
                &sig_payload,
                &format!("Update test_paths in {cfg_path}"),
                actor,
                &home,
                args.opt("approver"),
                submission,
            )?;
            let effective = effective_test_paths(&cfg.test_paths);
            Ok(CommandOutput::new(
                format!(
                    "Updated test_paths in {} ({} effective pattern(s))",
                    cfg_path,
                    effective.len()
                ),
                json!({
                    "command": "test-paths.set",
                    "path": cfg_path,
                    "builtin": BUILTIN_TEST_PATTERNS,
                    "repository": cfg.test_paths,
                    "effective": effective,
                    "pin": pin,
                    "receipt": receipt,
                }),
            ))
        }
        _ => {
            // Allow optional positional file paths in addition to `--path` and `--goal`.
            args.validate(
                "test-paths",
                usize::MAX,
                &["goal", "path", "config"],
                &[],
                false,
            )?;
            let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
            let cfg_abs = resolve_rel_path_within_workspace(engine.workspace_root(), cfg_path)?;
            let maybe_cfg = if cfg_abs.is_file() {
                Some(load_pinned_tests_config(&engine, cfg_path)?.0)
            } else {
                None
            };

            let mut target_paths = args.opt_all("path");
            if args.positionals.len() > 1 {
                target_paths.extend(args.positionals[1..].iter().cloned());
            }
            if let Some(gid) = args.opt("goal") {
                target_paths.extend(engine.goal_changed_paths(gid)?);
            }

            let repo_patterns = maybe_cfg
                .as_ref()
                .map(|c| c.test_paths.clone())
                .unwrap_or_default();
            let effective = effective_test_paths(&repo_patterns);

            let resolution = maybe_cfg
                .as_ref()
                .filter(|_| !target_paths.is_empty() || args.opt("goal").is_some())
                .map(|c| resolve_test_suites(c, &target_paths));

            let human = if let Some(ref res) = resolution {
                let names: Vec<&str> = res
                    .selected_suites
                    .iter()
                    .map(|s| s.id.as_str())
                    .collect();
                format!(
                    "Test paths resolution: mode={} coarse_fallback={} suites=[{}]",
                    res.mode,
                    res.coarse_fallback,
                    names.join(", ")
                )
            } else {
                format!("Test paths ({} effective pattern(s))", effective.len())
            };

            let mut payload = json!({
                "command": "test-paths",
                "source": if maybe_cfg.is_some() { "repository" } else { "built-in" },
                "builtin": BUILTIN_TEST_PATTERNS,
                "repository": repo_patterns,
                "effective": effective,
            });
            if let Some(res) = resolution {
                payload["mode"] = json!(res.mode);
                payload["coarse_fallback"] = json!(res.coarse_fallback);
                payload["coarse_trigger_paths"] = json!(res.coarse_trigger_paths);
                payload["excluded_paths"] = json!(res.excluded_paths);
                payload["selected_suites"] = json!(res.selected_suites);
                payload["per_path"] = json!(res.per_path);
            }
            Ok(CommandOutput::new(human, payload))
        }
    }
}

fn cmd_test_inputs(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("set") => {
            args.validate(
                "test-inputs set",
                2,
                &["add", "remove", "config", "actor", "approver", "proof", "proof-json"],
                &[],
                false,
            )?;
            let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
            let mut adds: Vec<String> = args
                .opt_all("add")
                .into_iter()
                .map(|s| s.trim().to_string())
                .collect();
            let mut removes: Vec<String> = args
                .opt_all("remove")
                .into_iter()
                .map(|s| s.trim().to_string())
                .collect();
            adds.sort();
            adds.dedup();
            removes.sort();
            removes.dedup();
            if adds.is_empty() && removes.is_empty() {
                return Err(CliError::invalid_argument(
                    "test-inputs set requires at least one --add <GLOB> or --remove <GLOB>",
                ));
            }
            for p in adds.iter().chain(removes.iter()) {
                validate_applies_to_pattern(p)?;
                if BUILTIN_TEST_INPUT_EXCLUSIONS.contains(&p.as_str()) {
                    return Err(CliError::invalid_argument(format!(
                        "{p:?} is a built-in test-input exclusion and cannot be added or removed"
                    )));
                }
            }
            for p in &adds {
                if removes.contains(p) {
                    return Err(CliError::invalid_argument(format!(
                        "{p:?} cannot appear in both --add and --remove"
                    )));
                }
            }
            let (mut cfg, _) = load_pinned_tests_config(&engine, cfg_path)?;
            let mut set: std::collections::BTreeSet<String> =
                cfg.test_inputs_exclude.into_iter().collect();
            for p in &adds {
                set.insert(p.clone());
            }
            for p in &removes {
                set.remove(p);
            }
            cfg.test_inputs_exclude = set.into_iter().collect();
            let new_bytes = serialize_tests_config(&cfg)?;
            let sig_payload = format!("add={};remove={}", adds.join(","), removes.join(","));
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (pin, receipt) = engine.write_and_pin_config(
                ConfigKind::Tests,
                cfg_path,
                &new_bytes,
                "test_inputs.set",
                cfg_path,
                &sig_payload,
                &format!("Update test_inputs_exclude in {cfg_path}"),
                actor,
                &home,
                args.opt("approver"),
                submission,
            )?;
            let effective = effective_test_inputs_exclude(&cfg.test_inputs_exclude);
            Ok(CommandOutput::new(
                format!(
                    "Updated test_inputs_exclude in {} ({} effective glob(s))",
                    cfg_path,
                    effective.len()
                ),
                json!({
                    "command": "test-inputs.set",
                    "path": cfg_path,
                    "builtin": BUILTIN_TEST_INPUT_EXCLUSIONS,
                    "repository": cfg.test_inputs_exclude,
                    "effective": effective,
                    "pin": pin,
                    "receipt": receipt,
                }),
            ))
        }
        None => {
            args.validate("test-inputs", 1, &["config"], &[], false)?;
            let cfg_path = args.opt("config").unwrap_or(".ro/tests.json");
            let cfg_abs = resolve_rel_path_within_workspace(engine.workspace_root(), cfg_path)?;
            let repo_excludes = if cfg_abs.is_file() {
                load_pinned_tests_config(&engine, cfg_path)?.0.test_inputs_exclude
            } else {
                Vec::new()
            };
            let effective = effective_test_inputs_exclude(&repo_excludes);
            Ok(CommandOutput::new(
                format!("Test input exclusions ({} effective glob(s))", effective.len()),
                json!({
                    "command": "test-inputs",
                    "builtin": BUILTIN_TEST_INPUT_EXCLUSIONS,
                    "repository": repo_excludes,
                    "effective": effective,
                }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized test-inputs subcommand {other:?}; expected set or no subcommand"
        ))),
    }
}

fn cmd_hooks(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    match args.subcommand(1) {
        Some("install") => {
            args.validate("hooks install", 2, &[], &["force"], false)?;
            let ws = args.resolve_workspace()?;
            let force = args.has_flag("force");
            let current_exe = std::env::current_exe().ok();
            let now = now_iso8601(&clock);
            let res = hooks_install(&ws, force, current_exe.as_deref(), &now)?;
            let human = format!(
                "Installed {} ro-managed git hook(s) in {}",
                res.hooks.len(),
                res.hooks_dir
            );
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "hooks.install",
                    "hooks_dir": res.hooks_dir,
                    "hooks": res.hooks,
                    "chained_pre_push": res.chained_pre_push,
                    "backups": res.backups,
                }),
            ))
        }
        Some("run") => {
            args.validate("hooks run", 2, &["hook", "remote"], &[], false)?;
            let ws = args.resolve_workspace()?;
            let hook = args.req_opt("hook")?;
            let remote = args.opt("remote");
            let mut stdin_data = String::new();
            if hook == "pre-push" {
                use std::io::Read;
                let _ = std::io::stdin().read_to_string(&mut stdin_data);
            }
            let env_vars: Vec<(String, String)> = std::env::vars().collect();
            let res = hooks_run(&ws, hook, remote, &stdin_data, &env_vars)?;
            let human = if let Some(ref skip) = res.skipped {
                format!("Hook {} skipped ({skip})", res.hook)
            } else if res.passed {
                format!("Hook {} passed ({} branch(es) checked)", res.hook, res.checked.len())
            } else {
                format!("Hook {} failed ({} branch(es) checked)", res.hook, res.checked.len())
            };
            let mut payload = json!({
                "command": "hooks.run",
                "hook": res.hook,
                "passed": res.passed,
                "checked": res.checked,
            });
            if let Some(ref skip) = res.skipped {
                payload["skipped"] = json!(skip);
            }
            if res.passed {
                Ok(CommandOutput::new(human, payload))
            } else {
                payload["error"] = hooks_run_error_payload(&res);
                Ok(CommandOutput::with_failure(human, payload, 1))
            }
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized hooks subcommand {other:?}; expected install, run"
        ))),
        None => Err(CliError::invalid_argument(
            "missing hooks subcommand; expected install or run",
        )),
    }
}

// governs: B-bc9951a2, B-362d9391
fn cmd_adversarial_brief(
    engine: &RoEngine<'_>,
    args: &ParsedArgs,
    role: AdversarialRole,
) -> Result<CommandOutput, CliError> {
    let goal_id = args.req_opt("goal")?;
    let head_commit = args
        .opt("commit")
        .map(str::to_string)
        .or_else(|| detect_git_head_commit(engine.workspace_root()));
    let brief = engine.assemble_adversarial_brief(goal_id, role, head_commit)?;
    let cmd_name = match role {
        AdversarialRole::Advisor => "review.brief",
        AdversarialRole::Certifier => "certify.brief",
    };
    Ok(CommandOutput::new(
        brief.text.clone(),
        json!({
            "command": cmd_name,
            "brief": brief,
        }),
    ))
}

// governs: B-362d9391
fn cmd_review(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("brief") => {
            args.validate("review brief", 2, &["goal", "commit"], &[], false)?;
            cmd_adversarial_brief(&engine, args, AdversarialRole::Advisor)
        }
        Some("run") | None => {
            args.validate(
                "review run",
                2,
                &["goal", "harness", "models-config", "commit"],
                &["dirty"],
                true,
            )?;
            if !args.passthrough.is_empty() {
                return Err(CliError::Core(ro_core::error::CoreError::Exec(
                    ro_exec::error::ExecError::ConfigUnapproved {
                        detail: "unpinned passthrough arguments after `--` are forbidden on `ro review run`; run from a digest-pinned models config".to_string(),
                    },
                )));
            }
            let goal_id = args.req_opt("goal")?;
            let explicit_harness = args.opt("harness").map(AgentHarness::parse).transpose()?;
            let models_config_path = args.opt("models-config").unwrap_or(".ro/models.json");
            let git = detect_git_hygiene(engine.workspace_root());
            let commit_sha = args.opt("commit").map(str::to_string).or(git.head_commit);
            let dirty = args.has_flag("dirty") || git.dirty;
            execute_adversarial_ladder(
                &engine,
                &AdversarialRunParams {
                    role: AdversarialRole::Advisor,
                    goal_id,
                    explicit_harness,
                    models_config_path,
                    commit_sha,
                    dirty,
                },
            )
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized review subcommand {other:?}; expected brief, run"
        ))),
    }
}

// governs: B-362d9391
fn cmd_certify(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("brief") => {
            args.validate("certify brief", 2, &["goal", "commit"], &[], false)?;
            cmd_adversarial_brief(&engine, args, AdversarialRole::Certifier)
        }
        Some("record") => {
            args.validate(
                "certify record",
                2,
                &[
                    "goal",
                    "verdict",
                    "summary",
                    "commit",
                    "actor",
                    "approver",
                    "proof",
                    "proof-json",
                ],
                &["dirty"],
                false,
            )?;
            let goal_id = args.req_opt("goal")?;
            let verdict = EvidenceVerdict::parse(args.req_opt("verdict")?)?;
            let summary = args.req_opt("summary")?;
            let git = detect_git_hygiene(engine.workspace_root());
            let dirty = args.has_flag("dirty") || git.dirty;
            let commit_sha = args.opt("commit").map(str::to_string).or(git.head_commit);
            let actor = args.opt("actor").unwrap_or("certifier");
            let home = args.resolve_home()?;
            let approval = parse_approval_submission(args)?;
            let (rec, receipt) = engine.certify_record_verified(
                goal_id,
                verdict,
                dirty,
                commit_sha,
                summary,
                actor,
                &home,
                approval,
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Certification {} for {} verdict={:?} receipt={}",
                    rec.cert_id, goal_id, rec.verdict, receipt.receipt_id
                ),
                json!({
                    "command": "certify.record",
                    "certification": rec,
                    "receipt": receipt,
                }),
            ))
        }
        Some("run") | None => {
            args.validate(
                "certify run",
                2,
                &[
                    "goal",
                    "commit",
                    "actor",
                    "config",
                    "mode",
                    "harness",
                    "models-config",
                ],
                &["dirty"],
                true,
            )?;
            let goal_id = args.req_opt("goal")?;
            let git = detect_git_hygiene(engine.workspace_root());
            let dirty = args.has_flag("dirty") || git.dirty;
            let commit_sha = args.opt("commit").map(str::to_string).or(git.head_commit);
            let actor = args.opt("actor").unwrap_or("certifier");
            let explicit_mode = args
                .opt("mode")
                .map(|m| CertifyMode::parse(Some(m)))
                .transpose()?;
            let explicit_harness = args.opt("harness").map(AgentHarness::parse).transpose()?;

            if !args.passthrough.is_empty() {
                return Err(CliError::Core(ro_core::error::CoreError::Exec(
                    ro_exec::error::ExecError::ConfigUnapproved {
                        detail: "unpinned passthrough arguments after `--` are forbidden on `ro certify run`; run from a digest-pinned certification config".to_string(),
                    },
                )));
            }

            let cfg_path = args.opt("config").unwrap_or(".ro/certification.json");
            let cfg_exists = fs::symlink_metadata(engine.workspace_root().join(cfg_path)).is_ok();
            let (mode, cfg_opt) = match explicit_mode {
                Some(CertifyMode::Ladder) => {
                    let cfg_opt = if args.opt("config").is_some() || cfg_exists {
                        let (cfg, _) = load_pinned_certification_config(&engine, cfg_path)?;
                        Some(cfg)
                    } else {
                        None
                    };
                    (CertifyMode::Ladder, cfg_opt)
                }
                Some(CertifyMode::Command) => {
                    let (cfg, _) = load_pinned_certification_config(&engine, cfg_path)?;
                    if cfg.command.is_empty() {
                        return Err(CliError::invalid_argument(format!(
                            "pinned certification config at {cfg_path} must declare a non-empty command array in command mode"
                        )));
                    }
                    (CertifyMode::Command, Some(cfg))
                }
                None => {
                    let (cfg, cfg_mode) = load_pinned_certification_config(&engine, cfg_path)?;
                    (cfg_mode, Some(cfg))
                }
            };

            if mode == CertifyMode::Ladder {
                let models_config_path = args
                    .opt("models-config")
                    .or_else(|| cfg_opt.as_ref().and_then(|c| c.models_config.as_deref()))
                    .unwrap_or(".ro/models.json");
                return execute_adversarial_ladder(
                    &engine,
                    &AdversarialRunParams {
                        role: AdversarialRole::Certifier,
                        goal_id,
                        explicit_harness,
                        models_config_path,
                        commit_sha,
                        dirty,
                    },
                );
            }

            if explicit_harness.is_some() {
                return Err(CliError::invalid_argument(
                    "--harness on `ro certify run` is only valid in ladder mode (`--mode ladder`)",
                ));
            }
            let cfg = cfg_opt.expect("command mode loads pinned certification config");
            let (argv, api_key_env) = (cfg.command, cfg.api_key_env);

            let out = run_zero_shell(
                engine.workspace_root(),
                &argv,
                api_key_env.as_deref(),
                &[("RO_GOAL_ID", goal_id.to_string())],
            )?;
            let verdict = if out.success {
                EvidenceVerdict::Pass
            } else {
                EvidenceVerdict::Fail
            };
            let rec = engine.certify_record(
                goal_id,
                verdict,
                dirty,
                commit_sha,
                format!("exit={:?} stdout={}", out.exit_code, out.stdout.trim()),
                actor,
            )?;
            let human = format!(
                "Certification {} for {} verdict={:?}",
                rec.cert_id, goal_id, rec.verdict
            );
            let payload = json!({
                "command": "certify.run",
                "certification": rec,
                "exit_code": out.exit_code,
                "stdout": out.stdout,
                "stderr": out.stderr,
            });
            if out.success {
                Ok(CommandOutput::new(human, payload))
            } else {
                Ok(CommandOutput::with_failure(human, payload, 1))
            }
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized certify subcommand {other:?}; expected brief, run, record"
        ))),
    }
}

// governs: B-0bf8e637, B-cb9eff2c
fn cmd_audit(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("audit", 1, &["goal"], &["all", "history"], false)?;
    let all = args.has_flag("all");
    let history = args.has_flag("history");
    if args.opt("goal").is_some() && all {
        return Err(CliError::invalid_argument("pass either --goal or --all, not both"));
    }
    if history && !all {
        return Err(CliError::invalid_argument("--history requires --all"));
    }
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let Some(goal_id) = args.opt("goal") else {
        let reports = engine.audit_all(history)?;
        let ok = reports.iter().all(|r| r.ok);
        let human = if reports.is_empty() {
            "Audit: no eligible goals".to_string()
        } else {
            reports
                .iter()
                .map(|r| {
                    format!(
                        "{} [{}] {} {}",
                        r.goal_id,
                        r.status.map(|s| format!("{s:?}").to_lowercase()).unwrap_or_default(),
                        if r.ok { "pass" } else { "fail" },
                        r.blocker_categories.join(",")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        let payload = json!({ "command": "audit", "ok": ok, "goals": reports });
        return Ok(if ok {
            CommandOutput::new(human, payload)
        } else {
            CommandOutput::with_failure(human, payload, 1)
        });
    };
    let report = engine.audit_goal_report(goal_id)?;
    if !report.ok {
        return Err(CliError::Core(ro_core::error::CoreError::AuditFailed {
            detail: format!(
                "audit failed for goal {goal_id}: {} issue(s)",
                report.issues.len()
            ),
            reasons: report.issues,
        }));
    }
    Ok(CommandOutput::new(
        format!(
            "Audit for {} pass (checked_paths={}, governed={}, verified={})",
            report.goal_id,
            report.checked_paths.len(),
            report.governed_behaviors.len(),
            report.verified_behaviors.len()
        ),
        json!({ "command": "audit", "report": report }),
    ))
}

fn cmd_preflight(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("preflight", 1, &["goal"], &[], false)?;
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let goal_id = args.req_opt("goal")?;
    let git = detect_git_hygiene(engine.workspace_root());
    let report = engine.preflight(goal_id, git.dirty, git.head_commit)?;
    let human = if report.ok {
        format!(
            "Preflight for {} pass (checked_paths={}, git_dirty={}, surfaces_ok={})",
            report.goal_id,
            report.audit.checked_paths.len(),
            report.git_dirty,
            report.surfaces_ok
        )
    } else {
        format!(
            "Preflight for {} failed ({} issue(s)):\n{}",
            report.goal_id,
            report.issues.len(),
            report
                .issues
                .iter()
                .map(|i| format!("  - {i}"))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    let payload = json!({
        "command": "preflight",
        "report": report,
    });
    if report.ok {
        Ok(CommandOutput::new(human, payload))
    } else {
        Ok(CommandOutput::with_failure(human, payload, 1))
    }
}

// governs: B-65bcbba4, B-cb9eff2c
fn cmd_close_check(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("close-check", 1, &["goal", "head", "branch", "source"], &[], false)?;
    let ws = args.resolve_workspace()?;
    let source = CloseCheckSource::parse(args.opt("source").unwrap_or("cli"))?;
    let local = source == CloseCheckSource::Cli;
    let rev = args.opt("head").unwrap_or("HEAD");
    let explicit = args.opt("goal");

    let no_goal = |reason: String| -> CommandOutput {
        let mut gates = BTreeMap::new();
        gates.insert("targeted_run", "not_evaluated");
        CommandOutput::new(
            format!("Close-check ({}): no goal applies ({reason})", source.as_str()),
            json!({
                "command": "close-check",
                "outcome": "no_goal",
                "passed": true,
                "goal_id": Value::Null,
                "source": source,
                "dry_run": true,
                "gates": gates,
                "reason": reason,
            }),
        )
    };

    if !local && !ws.join(".ro").join("repo.json").is_file() {
        return Ok(no_goal("repository has no .ro/repo.json".to_string()));
    }
    let discovered = RoEngine::discover_goal(&ws, explicit, args.opt("branch"), rev)?;
    let Some(goal_id) = discovered else {
        if local {
            return Err(CliError::invalid_argument(
                "missing --goal and no goal/<GOAL-ID> branch or Ro-Goal trailer to discover it",
            ));
        }
        return Ok(no_goal("no goal discovered".to_string()));
    };
    if !local
        && explicit.is_none()
        && !ws.join(".ro").join("goals").join(&goal_id).join("goal.json").is_file()
    {
        return Ok(no_goal(format!("discovered goal {goal_id} is not recorded in .ro/")));
    }
    let goal_id = goal_id.as_str();

    let report = if let Some(rev) = args.opt("head") {
        with_detached_git_worktree(&ws, rev, |target_ws, resolved_sha| {
            let wt_git = detect_git_hygiene(target_ws);
            Ok(RoEngine::close_check_readonly_with_source(
                target_ws,
                goal_id,
                wt_git.dirty,
                Some(resolved_sha.to_string()),
                Some(resolved_sha),
                source,
            )?)
        })?
    } else {
        let git = detect_git_hygiene(&ws);
        let head = git.head_commit.clone();
        RoEngine::close_check_readonly_with_source(
            &ws,
            goal_id,
            git.dirty,
            git.head_commit,
            head.as_deref(),
            source,
        )?
    };

    let human = if report.outcome == "no_goal" {
        format!(
            "Close-check ({}) for {}: no_goal (status {:?})",
            source.as_str(),
            report.goal_id,
            report.status
        )
    } else if report.passed {
        format!(
            "Close-check ({}) for {} pass (checked_paths={}, git_dirty={}, surfaces_ok={}, head={})",
            source.as_str(),
            report.goal_id,
            report.audit.checked_paths.len(),
            report.git_dirty,
            report.surfaces_ok,
            report.head_commit.as_deref().unwrap_or("<none>")
        )
    } else {
        format!(
            "Close-check ({}) for {} failed ({} issue(s)):\n{}",
            source.as_str(),
            report.goal_id,
            report.issues.len(),
            report
                .structured_issues
                .iter()
                .map(|i| format!("  - [{}] {}", i.category, i.message))
                .collect::<Vec<_>>()
                .join("\n")
        )
    };
    let mut payload = json!({
        "command": "close-check",
        "outcome": report.outcome,
        "passed": report.passed,
        "goal_id": report.goal_id,
        "status": report.status,
        "head": report.head_commit,
        "git_dirty": report.git_dirty,
        "source": report.source,
        "dry_run": report.dry_run,
        "gates": report.gates,
        "issues": report.issues,
        "structured_issues": report.structured_issues,
        "report": report,
    });
    if report.passed {
        Ok(CommandOutput::new(human, payload))
    } else {
        payload["error"] = json!({
            "code": "close_gate_refused",
            "message": format!("close gate refused for goal {}: {} issue(s)", report.goal_id, report.issues.len()),
            "reasons": report.issues,
        });
        Ok(CommandOutput::with_failure(human, payload, 1))
    }
}

fn cmd_close_attempts(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("close-attempts", 1, &["goal"], &[], false)?;
    let ws = args.resolve_workspace()?;
    let goal_id = args.opt("goal");
    let attempts = RoEngine::close_attempt_list_readonly(&ws, goal_id)?;
    let human = if attempts.is_empty() {
        "Close attempts: none".to_string()
    } else {
        attempts
            .iter()
            .map(|a| {
                format!(
                    "{} {} {} outcome={} code={} head={} reasons={}",
                    a.attempt_id,
                    a.attempted_at,
                    a.goal_id,
                    a.outcome.as_str(),
                    a.error_code.as_deref().unwrap_or("-"),
                    a.head_commit.as_deref().unwrap_or("-"),
                    a.reasons.len()
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    Ok(CommandOutput::new(
        human,
        json!({
            "command": "close-attempts",
            "goal_id": goal_id,
            "attempts": attempts,
        }),
    ))
}

fn cmd_models(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    match args.subcommand(1) {
        Some("probe") => {
            args.validate("models probe", 2, &["endpoint", "timeout", "max-bytes"], &[], false)?;
            let endpoint = args.req_opt("endpoint")?;
            let timeout = args
                .opt("timeout")
                .map(|s| {
                    s.parse::<u64>()
                        .map_err(|_| CliError::invalid_argument(format!("invalid --timeout: {s:?}")))
                })
                .transpose()?;
            let max_bytes = args
                .opt("max-bytes")
                .map(|s| {
                    s.parse::<usize>()
                        .map_err(|_| CliError::invalid_argument(format!("invalid --max-bytes: {s:?}")))
                })
                .transpose()?;
            let res = probe_endpoint(endpoint, timeout, max_bytes)?;
            Ok(CommandOutput::new(
                format!("Model endpoint {endpoint} validated"),
                json!({ "command": "models.probe", "probe": res }),
            ))
        }
        Some("check") => {
            args.validate("models check", 2, &["config"], &[], false)?;
            let engine = open_engine(args, &clock)?;
            let cfg_path = args.opt("config").unwrap_or(".ro/models.json");
            let (cfg, sha256) = load_and_validate_models_config(&engine, cfg_path)?;
            Ok(CommandOutput::new(
                format!(
                    "Models config {cfg_path} verified ({sha256}, rungs={})",
                    cfg.rungs.len()
                ),
                json!({
                    "command": "models.check",
                    "path": cfg_path,
                    "sha256": sha256,
                    "rung_count": cfg.rungs.len(),
                }),
            ))
        }
        Some("show") => {
            args.validate("models show", 2, &["role", "config"], &[], false)?;
            let engine = open_engine(args, &clock)?;
            let cfg_path = args.opt("config").unwrap_or(".ro/models.json");
            let (cfg, sha256) = load_and_validate_models_config(&engine, cfg_path)?;
            if let Some(raw_role) = args.opt("role") {
                let role = AgentRole::parse(raw_role)?;
                let filtered: Vec<Value> = cfg
                    .rungs
                    .iter()
                    .filter(|r| r.role == role.as_str())
                    .enumerate()
                    .map(|(idx, r)| json!({ "rung_index": idx, "rung": r }))
                    .collect();
                let rotate = cfg.rotate.get(role.as_str()).cloned().unwrap_or_default();
                let human = format!(
                    "Models role={} ({cfg_path}): {} rung(s)",
                    role.as_str(),
                    filtered.len()
                );
                return Ok(CommandOutput::new(
                    human,
                    json!({
                        "command": "models.show",
                        "path": cfg_path,
                        "sha256": sha256,
                        "role": role.as_str(),
                        "rungs": filtered,
                        "rotate": rotate,
                        "providers": cfg.providers,
                    }),
                ));
            }
            let human = format!(
                "Models ({cfg_path}): {} rung(s), {} provider(s)",
                cfg.rungs.len(),
                cfg.providers.len()
            );
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "models.show",
                    "path": cfg_path,
                    "sha256": sha256,
                    "rungs": cfg.rungs,
                    "rotate": cfg.rotate,
                    "providers": cfg.providers,
                }),
            ))
        }
        Some("resolve") => {
            args.validate(
                "models resolve",
                2,
                &["role", "step", "harness", "config"],
                &[],
                false,
            )?;
            let engine = open_engine(args, &clock)?;
            let role = AgentRole::parse(args.req_opt("role")?)?;
            let step: usize = args
                .opt("step")
                .map(|s| {
                    s.parse::<usize>()
                        .map_err(|_| CliError::invalid_argument(format!("invalid --step: {s:?}")))
                })
                .transpose()?
                .unwrap_or(0);
            let harness = args.opt("harness").map(AgentHarness::parse).transpose()?;
            let cfg_path = args.opt("config").unwrap_or(".ro/models.json");
            let (cfg, sha256) = load_and_validate_models_config(&engine, cfg_path)?;
            let ordered = select_rotated_rungs_for_step(&cfg, role, step, harness)?;
            let (selected_idx, selected_rung) = ordered[0];
            let ladder: Vec<Value> = ordered
                .iter()
                .map(|(idx, r)| {
                    json!({
                        "rung_index": idx,
                        "label": r.display_label(*idx),
                        "rung": r,
                    })
                })
                .collect();
            let human = format!(
                "Resolved role={} step={} -> {} (index={})",
                role.as_str(),
                step,
                selected_rung.display_label(selected_idx),
                selected_idx
            );
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "models.resolve",
                    "path": cfg_path,
                    "sha256": sha256,
                    "role": role.as_str(),
                    "step": step,
                    "rung_index": selected_idx,
                    "selected": selected_rung,
                    "ladder": ladder,
                }),
            ))
        }
        Some("set") => {
            args.validate(
                "models set",
                2,
                &[
                    "role",
                    "provider",
                    "model",
                    "rung",
                    "protocol",
                    "reasoning",
                    "config",
                    "actor",
                    "approver",
                    "proof",
                    "proof-json",
                ],
                &[],
                false,
            )?;
            let engine = open_engine(args, &clock)?;
            let role = args.req_opt("role")?;
            let provider = args.req_opt("provider")?;
            let model = args.req_opt("model")?;
            let rung_index: usize = args
                .opt("rung")
                .map(|s| {
                    s.parse::<usize>()
                        .map_err(|_| CliError::invalid_argument(format!("invalid --rung: {s:?}")))
                })
                .transpose()?
                .unwrap_or(0);
            let cfg_path = args.opt("config").unwrap_or(".ro/models.json");
            let actor = args.opt("actor").unwrap_or("agent");
            let home = args.resolve_home()?;
            let submission = parse_approval_submission(args)?;
            let (updated, pin, receipt) = models_set_rung(
                &engine,
                cfg_path,
                role,
                rung_index,
                provider,
                model,
                args.opt("protocol"),
                args.opt("reasoning"),
                actor,
                &home,
                args.opt("approver"),
                submission,
            )?;
            Ok(CommandOutput::new(
                format!(
                    "Updated {}[{}] -> harness={} provider={:?} model={:?} (sha256={})",
                    updated.role,
                    rung_index,
                    updated.harness,
                    updated.provider,
                    updated.model,
                    pin.sha256
                ),
                json!({
                    "command": "models.set",
                    "path": cfg_path,
                    "role": updated.role,
                    "rung_index": rung_index,
                    "rung": updated,
                    "pin": pin,
                    "receipt": receipt,
                }),
            ))
        }
        Some("list") | None => {
            args.validate("models list", 2, &["config"], &[], false)?;
            let engine = open_engine(args, &clock)?;
            let cfg_path = args.opt("config").unwrap_or(".ro/models.json");
            let (cfg, sha256) = load_and_validate_models_config(&engine, cfg_path)?;
            let human = if cfg.rungs.is_empty() {
                format!("Models ({cfg_path}): none")
            } else {
                cfg.rungs
                    .iter()
                    .map(|r| {
                        format!(
                            "{} [{}] endpoint={}",
                            r.role,
                            r.harness,
                            r.endpoint.as_deref().unwrap_or("local")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "models.list",
                    "path": cfg_path,
                    "sha256": sha256,
                    "rungs": cfg.rungs,
                    "rotate": cfg.rotate,
                    "providers": cfg.providers,
                }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized models subcommand {other:?}; expected list, show, check, probe, resolve, set"
        ))),
    }
}

fn cmd_run(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate(
        "run",
        1,
        &[
            "role",
            "harness",
            "step",
            "max-steps",
            "plan",
            "head",
            "brief",
            "brief-file",
            "goal",
            "node",
            "config",
            "endpoint",
            "api-key-env",
            "check-readonly-tool",
            "check-readonly-cmd",
        ],
        &["dry-run"],
        true,
    )?;
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    let role = AgentRole::parse(args.opt("role").unwrap_or("coder"))?;
    let harness = args.opt("harness").map(AgentHarness::parse).transpose()?;
    let base_step: usize = args
        .opt("step")
        .map(|s| {
            s.parse::<usize>()
                .map_err(|_| CliError::invalid_argument(format!("invalid --step: {s:?}")))
        })
        .transpose()?
        .unwrap_or(0);
    let explicit_max_steps: Option<usize> = args
        .opt("max-steps")
        .map(|s| {
            let n = s
                .parse::<usize>()
                .map_err(|_| CliError::invalid_argument(format!("invalid --max-steps: {s:?}")))?;
            if n == 0 {
                return Err(CliError::invalid_argument(
                    "--max-steps must be at least 1",
                ));
            }
            Ok(n)
        })
        .transpose()?;

    let plan_id = args.opt("plan");
    if plan_id.is_some() && !matches!(role, AgentRole::Advisor | AgentRole::Planner) {
        return Err(CliError::invalid_argument(format!(
            "--plan is allowed only for advisor or planner roles (got role={})",
            role.as_str()
        )));
    }
    let head_rev = args.opt("head");
    let goal_id = args.opt("goal");
    let work_id = args.opt("node");
    let has_explicit_brief = args.opt("brief").is_some() || args.opt("brief-file").is_some();

    let brief = if let Some(b) = args.opt("brief") {
        if b.trim().is_empty() {
            return Err(CliError::invalid_argument("--brief must not be empty"));
        }
        b.to_string()
    } else if let Some(bf) = args.opt("brief-file") {
        let content = fs::read_to_string(bf)
            .map_err(|e| CliError::io(format!("failed to read --brief-file {bf:?}: {e}")))?;
        if content.trim().is_empty() {
            return Err(CliError::invalid_argument(format!(
                "--brief-file {bf:?} must not be empty"
            )));
        }
        content
    } else {
        synthesize_run_brief(&engine, role, goal_id, work_id, plan_id)?
    };

    // Multi-step mode activates when `--max-steps` is explicitly passed, OR when repo default
    // `max_run_steps` is set and `--goal` is targeted without an explicit one-shot `--brief`.
    let repo_max_steps = engine.repo_config().ok().and_then(|c| c.defaults.max_run_steps);
    let multi_step_cap = if let Some(n) = explicit_max_steps {
        Some(n)
    } else if !has_explicit_brief && goal_id.is_some() {
        repo_max_steps
    } else {
        None
    };

    if let Some(max_steps) = multi_step_cap {
        let mut steps_out = Vec::new();
        let mut stop_reason = "max_steps_reached".to_string();
        let mut last_next: Option<Value> = None;

        for offset in 0..max_steps {
            let next = engine.next(goal_id)?;
            let next_val = serde_json::to_value(&next).unwrap_or(Value::Null);
            let is_wait = next.human_authorization_required
                || matches!(
                    next.action.as_str(),
                    "paused" | "blocked" | "awaiting_human" | "accept_goal"
                );
            let is_terminal = next.action == "idle"
                || goal_id.is_some_and(|gid| {
                    engine
                        .goal_get(gid)
                        .ok()
                        .is_some_and(|v| matches!(v.goal.status, GoalStatus::Accepted | GoalStatus::Cancelled))
                });
            if is_wait {
                stop_reason = "wait_state".to_string();
                last_next = Some(next_val);
                break;
            }
            if is_terminal {
                stop_reason = "terminal_state".to_string();
                last_next = Some(next_val);
                break;
            }

            let step_brief = if has_explicit_brief {
                brief.clone()
            } else {
                synthesize_run_brief(&engine, role, goal_id, work_id, plan_id)?
            };
            let params = AcpRunParams {
                role,
                harness,
                step: base_step.saturating_add(offset),
                plan_id,
                head_rev,
                goal_id,
                work_id,
                brief: &step_brief,
                config_path: args.opt("config"),
                endpoint: args.opt("endpoint"),
                api_key_env: args.opt("api-key-env"),
                explicit_argv: &args.passthrough,
                check_readonly_tool: args.opt("check-readonly-tool"),
                check_readonly_cmd: args.opt("check-readonly-cmd"),
                dry_run: args.has_flag("dry-run"),
            };
            let step_payload = execute_acp_run(&engine, &params)?;
            let ok = step_payload
                .get("success")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            steps_out.push(step_payload.clone());
            if !params.dry_run && !ok {
                let code = step_payload
                    .get("exit_code")
                    .and_then(Value::as_i64)
                    .filter(|&c| (1..=255).contains(&c))
                    .unwrap_or(1) as i32;
                let payload = json!({
                    "command": "run",
                    "role": role.as_str(),
                    "max_steps": max_steps,
                    "steps_executed": steps_out.len(),
                    "stop_reason": "step_failed",
                    "steps": steps_out,
                });
                return Ok(CommandOutput::with_failure(
                    format!(
                        "Run role={} failed at step {}/{}",
                        role.as_str(),
                        steps_out.len(),
                        max_steps
                    ),
                    payload,
                    code,
                ));
            }
        }

        let human = format!(
            "Run role={} steps={}/{} stop={}",
            role.as_str(),
            steps_out.len(),
            max_steps,
            stop_reason
        );
        let payload = json!({
            "command": "run",
            "role": role.as_str(),
            "goal_id": goal_id,
            "plan_id": plan_id,
            "head": head_rev,
            "max_steps": max_steps,
            "steps_executed": steps_out.len(),
            "stop_reason": stop_reason,
            "next_action": last_next,
            "steps": steps_out,
        });
        return Ok(CommandOutput::new(human, payload));
    }

    let params = AcpRunParams {
        role,
        harness,
        step: base_step,
        plan_id,
        head_rev,
        goal_id,
        work_id,
        brief: &brief,
        config_path: args.opt("config"),
        endpoint: args.opt("endpoint"),
        api_key_env: args.opt("api-key-env"),
        explicit_argv: &args.passthrough,
        check_readonly_tool: args.opt("check-readonly-tool"),
        check_readonly_cmd: args.opt("check-readonly-cmd"),
        dry_run: args.has_flag("dry-run"),
    };

    let mut payload = execute_acp_run(&engine, &params)?;
    let success_opt = payload.get("success").and_then(Value::as_bool);
    let status = success_opt
        .map(|ok| if ok { "ok" } else { "failed" })
        .unwrap_or("dry-run")
        .to_string();
    let brief_status = payload
        .get("brief_status")
        .and_then(Value::as_str)
        .unwrap_or("within_target")
        .to_string();
    let resolved_harness = payload
        .get("harness")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("command".to_string(), json!("run"));
    }
    let human = format!(
        "Run role={} harness={} status={} brief={}",
        role.as_str(),
        resolved_harness,
        status,
        brief_status
    );
    if !params.dry_run && success_opt == Some(false) {
        let code = payload
            .get("exit_code")
            .and_then(Value::as_i64)
            .filter(|&c| (1..=255).contains(&c))
            .unwrap_or(1) as i32;
        return Ok(CommandOutput::with_failure(human, payload, code));
    }
    Ok(CommandOutput::new(human, payload))
}

fn synthesize_run_brief(
    engine: &RoEngine<'_>,
    role: AgentRole,
    goal_id: Option<&str>,
    work_id: Option<&str>,
    plan_id: Option<&str>,
) -> Result<String, CliError> {
    if let Some(pid) = plan_id {
        let (plan, _, _) = engine.plan_show(pid)?;
        let mut lines = vec![
            format!("Role: {}", role.as_str()),
            format!("Plan: {} ({})", plan.title, plan.id),
            format!("Status: {:?}", plan.status),
        ];
        if let Some(gid) = goal_id {
            lines.push(format!("Goal: {gid}"));
        }
        return Ok(lines.join("\n"));
    }
    if let Some(gid) = goal_id {
        let gv = engine.goal_get(gid)?;
        let mut lines = vec![
            format!("Role: {}", role.as_str()),
            format!("Goal: {} ({})", gv.goal.title, gv.goal.goal_id),
            format!("Outcome ID: {}", gv.goal.outcome_id),
        ];
        if let Some(wid) = work_id {
            if let Some(work) = gv.detail.work_items.iter().find(|w| w.id == wid) {
                lines.push(format!(
                    "Work item: {} ({}, capability={})",
                    work.title, work.id, work.capability
                ));
            } else {
                lines.push(format!("Node: {wid}"));
            }
        }
        return Ok(lines.join("\n"));
    }
    let st = engine.status(None)?;
    let mut text = format!(
        "Role: {}\nRepository: {} ({})\nActive goals: {}",
        role.as_str(),
        st.repo_name,
        st.repo_id,
        st.active_goals.len()
    );
    if let Some(wid) = work_id {
        text.push_str(&format!("\nNode: {wid}"));
    }
    Ok(text)
}

fn cmd_surfaces(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    let clock = SystemClock;
    let engine = open_engine(args, &clock)?;
    match args.subcommand(1) {
        Some("check") | None => {
            args.validate("surfaces check", 2, &[], &[], false)?;
            let report = engine.surfaces_check()?;
            let human = format!(
                "Surfaces check: drift={} missing={} ok={}",
                report.drift.len(),
                report.missing.len(),
                report.ok
            );
            let payload = json!({
                "command": "surfaces.check",
                "clean": report.ok,
                "manifest_present": report.manifest_present,
                "checked": report.checked,
                "drift": report.drift,
                "missing": report.missing,
                "unowned": report.unowned,
            });
            if report.ok {
                Ok(CommandOutput::new(human, payload))
            } else {
                Ok(CommandOutput::with_failure(human, payload, 1))
            }
        }
        Some("sync") => {
            args.validate("surfaces sync", 2, &[], &[], false)?;
            let report = engine.surfaces_sync()?;
            Ok(CommandOutput::new(
                format!(
                    "Surfaces sync: created={} updated={} unchanged={}",
                    report.created.len(),
                    report.updated.len(),
                    report.unchanged.len()
                ),
                json!({
                    "command": "surfaces.sync",
                    "created": report.created,
                    "updated": report.updated,
                    "unchanged": report.unchanged,
                    "manifest_path": report.manifest_path,
                }),
            ))
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized surfaces subcommand {other:?}; expected check, sync"
        ))),
    }
}

fn cmd_migrate_from_gdd(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    args.validate("migrate-from-gdd", 1, &["source"], &[], false)?;
    let ws = args.resolve_workspace()?;
    let source = args.opt("source").map(Path::new);
    let clock = SystemClock;
    let report = RoEngine::migrate_from_gdd(&ws, source, &clock)?;
    Ok(CommandOutput::new(
        format!(
            "Migrated {} -> {} (areas={}, outcomes={}, behaviors={}, ideas={}, plans={}, goals={}, findings={}, decisions={}, evidence={}, source_changes={}, specifications={}, converted_configs={:?}, skipped_deferred={})",
            report.source_dir,
            report.target_dir,
            report.areas_imported,
            report.outcomes_imported,
            report.behaviors_imported,
            report.ideas_imported,
            report.plans_imported,
            report.goals_imported,
            report.findings_imported,
            report.decisions_imported,
            report.evidence_imported,
            report.source_changes_imported,
            report.specifications_imported,
            report.converted_configs,
            report.skipped_deferred.len()
        ),
        json!({
            "command": "migrate-from-gdd",
            "report": report,
        }),
    ))
}

fn parse_provenance_kind(raw: &str) -> Result<GoalProvenanceKind, CliError> {
    match raw {
        "planned" => Ok(GoalProvenanceKind::Planned),
        "tracked-unplanned" => Ok(GoalProvenanceKind::TrackedUnplanned),
        "emergency-hotfix" => Ok(GoalProvenanceKind::EmergencyHotfix),
        "unlinked" => Ok(GoalProvenanceKind::Unlinked),
        _ => Err(CliError::invalid_argument(format!(
            "unrecognized provenance kind {raw:?}; expected planned, tracked-unplanned, emergency-hotfix, or unlinked"
        ))),
    }
}

fn parse_optional_approval_submission(
    args: &ParsedArgs,
) -> Result<Option<ApprovalSubmission>, CliError> {
    if let Some(raw_json) = args.opt("proof-json") {
        let proof: ApprovalProof = serde_json::from_str(raw_json).map_err(|e| {
            CliError::invalid_argument(format!("invalid --proof-json ApprovalProof: {e}"))
        })?;
        return Ok(Some(ApprovalSubmission::Proof(proof)));
    }
    if let Some(path) = args.opt("proof") {
        let bytes = fs::read(path)
            .map_err(|e| CliError::io(format!("failed to read --proof file {path:?}: {e}")))?;
        let proof: ApprovalProof = serde_json::from_slice(&bytes).map_err(|e| {
            CliError::invalid_argument(format!("invalid ApprovalProof JSON in {path:?}: {e}"))
        })?;
        return Ok(Some(ApprovalSubmission::Proof(proof)));
    }
    Ok(None)
}

fn resolve_interactive_approver_id(args: &ParsedArgs) -> String {
    if let Some(approver) = args.opt("approver").filter(|s| !s.trim().is_empty()) {
        return approver.trim().to_string();
    }
    if let Some(actor) = args.opt("actor").filter(|s| !s.trim().is_empty()) {
        return actor.trim().to_string();
    }
    for env_key in ["USER", "USERNAME", "LOGNAME"] {
        if let Ok(val) = std::env::var(env_key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "solo-operator".to_string()
}

fn parse_approval_submission(args: &ParsedArgs) -> Result<ApprovalSubmission, CliError> {
    if let Some(proof) = parse_optional_approval_submission(args)? {
        return Ok(proof);
    }
    Ok(ApprovalSubmission::InteractiveTty {
        approver_id: resolve_interactive_approver_id(args),
    })
}

fn resolve_keystore_dir(args: &ParsedArgs, home: &Path) -> PathBuf {
    match args.opt("keystore-dir") {
        Some(dir) => PathBuf::from(dir),
        None => home.join(".ro").join("keys"),
    }
}

fn resolve_passphrase(args: &ParsedArgs) -> Result<String, CliError> {
    if let Some(env_name) = args.opt("passphrase-env") {
        return std::env::var(env_name).map_err(|_| {
            CliError::invalid_argument(format!(
                "passphrase environment variable {env_name:?} is not set"
            ))
        });
    }
    if let Some(p) = args.opt("passphrase") {
        return Ok(p.to_string());
    }
    Err(CliError::invalid_argument(
        "missing keystore passphrase; pass --passphrase-env <ENV_VAR> (recommended) or --passphrase <value>",
    ))
}

fn cmd_mcp(args: &ParsedArgs) -> Result<CommandOutput, CliError> {
    match args.subcommand(1) {
        Some("manifest") => {
            args.validate("mcp manifest", 2, &[], &[], false)?;
            let manifest = ro_mcp::capability_manifest();
            let human = format!(
                "ro mcp capability manifest ({} allowlisted tools)",
                manifest.tools.len()
            );
            Ok(CommandOutput::new(
                human,
                json!({
                    "command": "mcp manifest",
                    "manifest": manifest,
                }),
            ))
        }
        None | Some("serve") => {
            let expected_pos = if args.subcommand(1).is_some() { 2 } else { 1 };
            args.validate("mcp", expected_pos, &[], &[], false)?;
            let ws = args.resolve_workspace()?;
            let home = args.resolve_home()?;
            let clock = SystemClock;
            let mut server = ro_mcp::McpServer::new(&ws, &home, &clock)?;
            let stdin = std::io::stdin();
            let stdout = std::io::stdout();
            server
                .serve_stdio(stdin.lock(), stdout.lock())
                .map_err(|err| CliError::io(err.to_string()))?;
            Ok(CommandOutput::new(
                String::new(),
                json!({ "command": "mcp", "served": true }),
            )
            .silent())
        }
        Some(other) => Err(CliError::invalid_argument(format!(
            "unrecognized mcp subcommand {other:?}; expected `manifest` or `serve`"
        ))),
    }
}
