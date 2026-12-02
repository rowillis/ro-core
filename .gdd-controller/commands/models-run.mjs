// Process designer: Rodney Willis
// Model ladder configuration and role/plan execution handlers.
import { basename, join, resolve, sep } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { applyRunRecovery, inspectRunRecovery, recoveryReport } from "../lib/run-recovery.mjs";
import { reviewerTokens, roundContext } from "../lib/certification-report.mjs";
import {
  ControllerError, existsSync, fail, fingerprint, loadEvents, paths, posixRelative, readJson, relative, writeJsonAtomic,
} from "../lib/core.mjs";
import { parsePlan, scanDocument } from "../lib/plans.mjs";
import { readSession, sessionIds, withSessionAction } from "../lib/sessions.mjs";
import { PROVIDERS } from "../lib/usage.mjs";
import { readIdea } from "../lib/ideastore.mjs";
import { controllerReferences } from "../lib/goal-snapshot.mjs";
import {
  DRY_RUN_APPROVER, GoalTx, approvalExcusedByDryRun, authorizedRepairEvent, bool, define, gatesAtHeadLines, humanApproval, many, one, optionalValue, requireDispatchDisposition, required, requiredGoalId, resolveGoalId, resolveIdea, resolveOutcomeId, resolvePlanArgument, syncSessions,
} from "./_runtime.mjs";
import { producerClaimLines } from "../lib/close-gates.mjs";
import { readPlanCalloutBehavior, requireLiveDraftedPlan, requireSingleRoot } from "../lib/plan-helpers.mjs";
import { ingestCopiedSessions } from "../lib/session-sync.mjs";
import {
  checkModels, defaultModels, describeRung, describedAcpDescription, describedLaunchWords, parseProviderDescription, parseRotate, parseRound, parseRung, printedRung, readModels, recordedRung, requireProviderPlacements, requireRole, resolveRotatedLadder,
} from "../lib/models.mjs";
import {
  ROLE_SANDBOX, isAcpRung, parsePlanReview, planReviewContext, planRunBrief, roleInstructions, runBrief, runRole, runSandbox, runTimeout, rungCommandLine, walkLadder,
} from "../lib/run.mjs";
import { sealRunOutput } from "../lib/testruns.mjs";

/**
 * Which models fill which role, as repository configuration: committed,
 * shared by the whole team, and consulted by `gdd next` and the bundled
 * `scripts/certify.sh`. Naming who certifies is a trust decision, so `set`
 * needs a person, the same as `certify configure`. It replaces the role's
 * ladder whole and appends no goal event.
 */
// governs: B-afe7a66c, B-c268e6e9, B-d136f9bd, B-ae82333e
define("models set", (context) => {
  const role = requireRole(String(required(context.flags, "role")));
  const path = paths.models(context.workspace);
  // With no file yet the other four roles start from the default ladder
  // `init` would seed, so the first write is already a whole, readable file.
  const models = existsSync(path)
    ? readModels(context.processRoot, context.workspace)
    : defaultModels();
  const rungs = many(context.flags, "rung").map((text) => parseRung(text, Object.keys(models.providers || {})));
  if (!rungs.length) fail("missing_argument", "--rung is required at least once: 'provider model reasoning' or 'local model=… format=… endpoint=…'", { flag: "rung" });
  // The plan spells this refusal `missing_argument`: the flag is an argument
  // of this command, absent. A blank one still falls to humanApproval below.
  // Whether a preview may proceed with nobody named is not decided here:
  // `approvalExcusedByDryRun` decides it for every gate (B-c268e6e9).
  if (!approvalExcusedByDryRun(context)) required(context.flags, "approved-by");
  const approvedBy = humanApproval(context, "setting a role's model ladder");
  // A rotation names rungs by index, so it is restated with the ladder it
  // indexes: a set without --rotate clears the role's rotation rather than
  // leaving indexes that now point at different rungs.
  const rotate = parseRotate(many(context.flags, "rotate"), rungs.length);
  const { [role]: _replaced, ...otherRotations } = models.rotate || {};
  const rotations = rotate.length ? { ...otherRotations, [role]: rotate } : otherRotations;
  const { rotate: _previous, ...base } = models;
  const next = { ...base, roles: { ...models.roles, [role]: rungs }, ...(Object.keys(rotations).length ? { rotate: rotations } : {}) };
  const changes = [`~models.json ${role} -> ${rungs.map(describeRung).join(" -> ")}`];
  if (rotate.length) changes.push(`~models.json rotate.${role} -> ${rotate.join(", ")}`);
  else if (_replaced) changes.push(`-models.json rotate.${role}`);
  const reported = { role, rungs, ...(rotate.length ? { rotate } : {}), approved_by: approvedBy, changes };
  requireProviderPlacements(next);
  checkModels(context.processRoot, next);
  if (context.dryRun) return { ok: true, command: "models set", applied: false, dry_run: true, ...reported };
  writeJsonAtomic(path, next);
  return { ok: true, command: "models set", applied: true, ...reported };
});

/**
 * Described providers in .gdd/models.json. `add --file F` validates a
 * description against its closed form (parseProviderDescription) and stores
 * it under providers.<name>, replacing one of that name; `remove --name N`
 * drops one; `show` lists the built-in and described providers. The
 * controller executes what a description says, so add and remove are trust
 * decisions needing --approved-by (`missing_approval`), as `test configure`
 * does. A write that would leave a rung naming an undescribed provider, or
 * a provider without read_only words on a read-only role, is `invalid_value`.
 */
// governs: B-c6d58b95
define("models provider", (context) => {
  const [action, ...extra] = context.operands;
  if (!["add", "remove", "show"].includes(action) || extra.length) {
    fail("invalid_value", "models provider takes add --file F, remove --name N or show", { action: action ?? null, actions: ["add", "remove", "show"] });
  }
  const path = paths.models(context.workspace);
  const models = existsSync(path) ? readModels(context.processRoot, context.workspace) : defaultModels();
  const described = models.providers || {};
  if (action === "show") return { ok: true, command: "models provider", action, builtin: PROVIDERS, described };
  const approvedBy = approvalExcusedByDryRun(context) ? DRY_RUN_APPROVER : (() => {
    const given = one(context.flags, "approved-by");
    if (!given || given === true || !String(given).trim()) {
      fail("missing_approval", `models provider ${action} requires --approved-by naming the person who authorized it: the controller launches what a description says, and an autonomous grant does not cover that`, { action: `models provider ${action}` });
    }
    return String(given).trim();
  })();
  let name;
  let providers;
  if (action === "add") {
    const file = String(required(context.flags, "file"));
    let value;
    try {
      value = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      fail("invalid_value", `--file ${file} is not a readable JSON provider description: ${error.message}`, { flag: "file", file });
    }
    const parsed = parseProviderDescription(value);
    name = parsed.name;
    providers = { ...described, [name]: parsed.description };
  } else {
    name = String(required(context.flags, "name"));
    if (!Object.hasOwn(described, name)) fail("invalid_value", `no described provider is named ${name}`, { name, described: Object.keys(described) });
    const { [name]: _removed, ...rest } = described;
    providers = rest;
  }
  const { providers: _previous, ...base } = models;
  const next = { ...base, ...(Object.keys(providers).length ? { providers } : {}) };
  requireProviderPlacements(next);
  checkModels(context.processRoot, next);
  const change = action === "add" ? `${Object.hasOwn(described, name) ? "~" : "+"}models.json providers.${name}` : `-models.json providers.${name}`;
  const reported = { action, provider: name, approved_by: approvedBy, changes: [change] };
  if (context.dryRun) return { ok: true, command: "models provider", applied: false, dry_run: true, ...reported };
  writeJsonAtomic(path, next);
  return { ok: true, command: "models provider", applied: true, ...reported };
});

// governs: B-c304a7db
define("models show", (context) => ({
  ok: true, command: "models show", path: relative(context.workspace, paths.models(context.workspace)),
  models: readModels(context.processRoot, context.workspace),
}));

// governs: B-c304a7db, B-d136f9bd, B-c6d58b95, B-dbffe079
define("models resolve", (context) => {
  const wantsLaunchWords = bool(context.flags, "launch-words");
  const wantsAcpDescription = bool(context.flags, "acp-description");
  if (wantsLaunchWords && wantsAcpDescription) {
    fail("invalid_value", "pass either --launch-words or --acp-description, not both", { flags: ["launch-words", "acp-description"] });
  }
  if (wantsLaunchWords) {
    // stdout carries only the vector, so a refusal goes to stderr and a
    // script reading stdout never mistakes it for launch words.
    try {
      const role = String(required(context.flags, "role"));
      const round = parseRound(one(context.flags, "round"));
      const index = required(context.flags, "rung-index");
      const promptFile = String(required(context.flags, "prompt-file"));
      const words = describedLaunchWords(context.processRoot, context.workspace, role, round, index, promptFile);
      return { ok: true, command: "models resolve", role, words, render: words.map((word) => `${word}\n`).join("") };
    } catch (error) {
      if (error instanceof ControllerError) error.stream = "stderr";
      throw error;
    }
  }
  if (wantsAcpDescription) {
    // stdout carries only the single-line JSON description for certify.sh.
    try {
      const role = String(required(context.flags, "role"));
      const round = parseRound(one(context.flags, "round"));
      const index = required(context.flags, "rung-index");
      const description = describedAcpDescription(context.processRoot, context.workspace, role, round, index);
      return { ok: true, command: "models resolve", role, description, render: `${JSON.stringify(description)}\n` };
    } catch (error) {
      if (error instanceof ControllerError) error.stream = "stderr";
      throw error;
    }
  }
  const role = String(required(context.flags, "role"));
  const round = parseRound(one(context.flags, "round"));
  const { rungs, rotation } = resolveRotatedLadder(context.processRoot, context.workspace, role, round);
  return { ok: true, command: "models resolve", role, rungs: rungs.map(printedRung), ...(rotation ? { rotation } : {}) };
});

// governs: B-2ed4df47
const DECISION_REVIEW_EVIDENCE_KINDS = new Set(["independent_review", "specialist_review", "security_review", "privacy_review"]);

/**
 * Whether the goal log, past its first `from` events, records a proposal on
 * `decisionId`, an assessment of one, a decision answer/resolution/amendment,
 * a review evidence record against `decisionId`, or a finding targeting
 * `decisionId` on `graph`: the work a planner or advisor rung does on a
 * decision without necessarily changing its status.
 */
// governs: B-2ed4df47
function decisionWorkRecorded(events, from, decisionId, graph = null) {
  const proposals = new Set(events.filter((event) => event.type === "decision.proposed" && event.payload?.proposal?.decision_id === decisionId)
    .map((event) => event.payload.proposal_id));
  const nodesById = graph ? new Map((graph.nodes || []).map((node) => [node.id, node])) : null;
  return events.slice(from).some((event) => {
    if (event.type === "decision.proposed" && event.payload?.proposal?.decision_id === decisionId) return true;
    if (event.type === "proposal.assessed" && proposals.has(event.payload?.proposal_id)) return true;
    if ((event.type === "decision.answered" || event.type === "decision.resolved" || event.type === "decision.amended")
      && (event.payload?.node_id === decisionId || event.payload?.decision_id === decisionId)) return true;
    if (event.type === "evidence.recorded" && DECISION_REVIEW_EVIDENCE_KINDS.has(event.payload?.kind)
      && (event.payload?.subject_id === decisionId
        || (Array.isArray(event.payload?.subject_ids) && event.payload.subject_ids.includes(decisionId)))) return true;
    if (event.type === "finding.recorded" && nodesById) {
      const finding = nodesById.get(event.payload?.node_id);
      if (finding && (finding.attributes?.subject_id === decisionId
        || (Array.isArray(finding.attributes?.affected_node_ids) && finding.attributes.affected_node_ids.includes(decisionId)))) {
        return true;
      }
    }
    return false;
  });
}

/**
 * `gdd run`: launch the role's agent on the first reachable rung of its
 * ladder (rotated for --round). Codex and Grok launch workspace-write for
 * every role so the controller can record work; non-coder Claude and Copilot
 * use read-only tool allow-lists. The rung is handed the role's instructions, `status` and `next`
 * for the goal, and with --node that node's record, and records its own
 * work through the controller. A non-zero exit or --timeout falls through
 * to the next rung, its process group killed. run.started is appended
 * before the first launch and run.finished after the walk; output goes
 * under .gdd/runs/<goal>/<timestamp>-<role>/, gitignored. --dry-run prints
 * the rung and its command line and writes nothing.
 */
// governs: B-9eb0f797, B-26ab1999, B-aa788c33, B-351761cb, B-e90af5b0, B-945a9ac6, B-79881a88
// governs: B-c5b2d7dc
// governs: B-b65aa9ac
// governs: B-2ed4df47
define("run", (context) => {
  const role = runRole(required(context.flags, "role"));
  if (context.flags.has("plan")) {
    if (context.flags.has("goal")) fail("both_subjects_given", "give --plan or --goal, not both");
    if (role !== "advisor" || context.flags.has("node")) fail("invalid_value", "a plan subject requires advisor role and no --node");
    return runPlanAdvisor(context);
  }
  if (context.flags.has("recheck")) fail("invalid_value", "--recheck requires an explicit plan subject");
  const goalId = context.flags.has("goal") ? requiredGoalId(context) : resolveGoalId(context);
  const nodeGiven = optionalValue(context.flags, "node");
  if (nodeGiven !== null && (typeof nodeGiven !== "string" || !/^[A-Z]+-[0-9]+$/.test(nodeGiven))) {
    fail("invalid_value", "--node requires a canonical node id", { flag: "node" });
  }
  const nodeId = nodeGiven;
  const graph = readJson(paths.graph(context.workspace, goalId));
  const node = nodeId ? graph.nodes.find((item) => item.id === nodeId) : null;
  if (nodeId && !node) fail("unknown_node", `no such node: ${nodeId}`, { node_id: nodeId, goal_id: goalId });
  requireDispatchDisposition(context, goalId, nodeId === goalId ? null : nodeId);
  const round = parseRound(one(context.flags, "round"));
  const dispatchTx = new GoalTx(context, goalId);
  if (["cancelled", "migrated"].includes(dispatchTx.goal.status)
    || (["satisfied", "accepted"].includes(dispatchTx.goal.status)
      && !authorizedRepairEvent(dispatchTx, "run.started", { role, node: nodeId, round }))) {
    fail("goal_immutable", `${goalId} is ${dispatchTx.goal.status}; no scoped recovery authorizes this dispatch`, { goal_id: goalId, status: dispatchTx.goal.status });
  }
  const timeout = runTimeout(context.flags.has("timeout") ? one(context.flags, "timeout") : null);
  if (!existsSync(paths.models(context.workspace))) {
    fail("ladder_unconfigured", "this workspace has no .gdd/models.json; write the role's ladder with `gdd models set --role R --rung ... --approved-by`", { role });
  }
  const { rungs, rotation } = resolveRotatedLadder(context.processRoot, context.workspace, role, round);
  if (!rungs.length) fail("ladder_unconfigured", `the ${role} ladder names no rung`, { role });
  if (!rungs.some((rung) => rung.reachable)) {
    fail("no_reachable_rung", `no rung of the ${role} ladder is reachable`, {
      role, rungs: rungs.map((rung) => ({ rung: recordedRung(rung), reason: rung.unreachable_reason ?? `no ${rung.provider} CLI resolves` })),
    });
  }
  return withSessionAction(context, goalId, { command: "run", role, subject: nodeId || goalId }, (sessionEnv) => {
  const sandbox = ROLE_SANDBOX[role];
  const goal = readJson(paths.goal(context.workspace, goalId));
  // The criteria the node satisfies, by their own statements.
  const criteria = node ? graph.edges.filter((edge) => edge.source === nodeId && edge.relation === "satisfies")
    .map((edge) => graph.nodes.find((item) => item.id === edge.target)).filter(Boolean) : [];
  const prompt = runBrief({
    instructions: roleInstructions(context.processRoot, role), role, round, node, criteria,
    goal: { id: goalId, title: goal.title, outcome: goal.outcome },
    contextLines: role === "advisor" ? [
      ...gatesAtHeadLines(context, goalId, false, { advisor: true }), ...producerClaimLines(graph, controllerReferences(context.workspace), goalId, true),
    ] : [],
  });
  if (context.dryRun) {
    const rung = rungs.find((item) => item.reachable);
    const reportedSandbox = runSandbox(role, rung);
    const dryBrief = join(paths.runsRoot(context.workspace, goalId), `${context.now.replace(/[-:]/g, "")}-${role}`, "brief.md");
    const commandLine = rungCommandLine({ processRoot: context.processRoot, workspace: context.workspace, rung, role, sandbox, prompt, briefPath: dryBrief });
    return {
      ok: true, command: "run", role, goal_id: goalId, node_id: nodeId, round, sandbox: reportedSandbox, timeout,
      rung: recordedRung(rung), command_line: commandLine, ...(rotation ? { rotation } : {}),
      applied: false, dry_run: true,
      render: `Would run ${describeRung(rung)} as ${role} (${reportedSandbox}):\n${commandLine}\n`,
    };
  }
  const startedMs = Date.now();
  const stamp = (ms) => new Date(Date.parse(context.now) + Math.floor((ms - context.nowReadMs) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  // Two runs started in the same second get distinct directories.
  const base = join(paths.runsRoot(context.workspace, goalId), `${stamp(startedMs).replace(/[-:]/g, "")}-${role}`);
  let dir = base;
  for (let n = 2; existsSync(dir); n += 1) dir = `${base}-${n}`;
  // Progress is the node moving: a coder's work item only once it is done
  // (or past it), a decision once its status changed or the rung recorded a
  // proposal or assessment on it, any other node once its status changed.
  // With no --node, exit 0 is success except for a gemini rung producing empty stdout.
  let statusBefore = node?.status ?? null;
  let eventsBefore = 0;
  const goalEvents = () => loadEvents(paths.goalEvents(context.workspace, goalId)).events;
  const progressed = ({ rung, stdoutPath } = {}) => {
    if (!nodeId) {
      return !(isAcpRung(rung) && stdoutPath && readFileSync(stdoutPath, "utf8").trim() === "");
    }
    const graph = readJson(paths.graph(context.workspace, goalId));
    const now = graph.nodes.find((item) => item.id === nodeId)?.status ?? null;
    if (role === "coder" && node.type === "work_item") return ["done", "verified"].includes(now);
    if (now !== statusBefore) return true;
    return node.type === "decision" && decisionWorkRecorded(goalEvents(), eventsBefore, nodeId, graph);
  };
  let startedRung = null;
  let startEventId = null;
  const walk = walkLadder({ progressed, env: sessionEnv,
    processRoot: context.processRoot, workspace: context.workspace, rungs, role, sandbox, prompt, timeout, dir,
    briefFile: () => join(dir, "brief.md"),
    onLaunch: (rung) => {
      startedRung = recordedRung(rung);
      writeFileSync(join(dir, "brief.md"), prompt, "utf8");
      const started = new GoalTx(roundContext({ ...context, now: stamp(Date.now()) }), goalId)
        .commit("run.started", { role, node: nodeId, rung: startedRung, round });
      startEventId = started.event.id;
      new GoalTx(roundContext({ ...context, now: stamp(Date.now()) }), goalId)
        .commit("run.output-bound", { role, node: nodeId, start_event_id: startEventId, round, run_dir: relative(context.workspace, dir).split(sep).join("/"), owner_pid: process.pid, session_id: sessionEnv.GDD_SESSION_ID || null, action_id: sessionEnv.GDD_SESSION_ACTION || null });
    },
    beforeRung: (rung) => {
      new GoalTx(roundContext({ ...context, now: stamp(Date.now()) }), goalId)
        .commit("run.rung-entered", { role, node: nodeId, start_event_id: startEventId, rung: recordedRung(rung), round });
      if (nodeId && !(role === "coder" && node.type === "work_item")) {
        statusBefore = readJson(paths.graph(context.workspace, goalId)).nodes.find((item) => item.id === nodeId)?.status ?? null;
        if (node.type === "decision") eventsBefore = goalEvents().length;
      }
    },
  });
  const finishedMs = Date.now();
  const ran = walk.answered ?? walk.last;
  const status = walk.answered ? "succeeded" : walk.last?.outcome === "no_progress" ? "no_progress" : "failed";
  const readOut = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const tokens = ran ? reviewerTokens(readOut(ran.stdoutPath), readOut(ran.stderrPath)) : null;
  const output = ran ? { stdout_path: posixRelative(context.workspace, ran.stdoutPath), stderr_path: posixRelative(context.workspace, ran.stderrPath) } : null;
  const rung = ran ? recordedRung(ran.rung) : startedRung;
  const reportedSandbox = runSandbox(role, ran?.rung ?? startedRung);
  new GoalTx(roundContext({ ...context, now: stamp(finishedMs) }), goalId)
    .commit("run.finished", { role, node: nodeId, start_event_id: startEventId, round, rung, status, duration_ms: finishedMs - startedMs, tokens, output, tried: walk.tried });
  const fixed = { kind: "goal", id: goalId };
  const hosted = syncSessions(context, { sinceMs: startedMs - 2000, untilMs: finishedMs, bornAfterMs: startedMs - 2000, fixed, role, nodeId, acpMetaPaths: walk.acpMetaPaths.map((item) => item.path) });
  const copied = ingestCopiedSessions(context, dir, walk.readers, { fixed, role, nodeId });
  sealRunOutput(context.workspace, dir);
  const usageWritten = hosted.written + copied.written;
  const usageUnreadable = [...hosted.unreadable, ...copied.unreadable];
  const lines = [
    `Run: ${role} on ${controllerReferences(context.workspace)(goalId)}${nodeId ? ` — ${controllerReferences(context.workspace)(nodeId, goalId)}` : ""} (${reportedSandbox})`,
    `Rung: ${rung ? describeRung(rung) : "none"}`,
    `Status: ${status}`,
    ...walk.tried.map((item) => `  ${describeRung(item.rung)}: ${item.outcome}`),
    ...(output ? [`stdout: ${output.stdout_path}`, `stderr: ${output.stderr_path}`] : []),
  ];
  return {
    ok: true, command: "run", role, goal_id: goalId, node_id: nodeId, round, sandbox: reportedSandbox, rung, status,
    stdout_path: output?.stdout_path ?? null, stderr_path: output?.stderr_path ?? null,
    duration_ms: finishedMs - startedMs, tokens, tried: walk.tried, ...(rotation ? { rotation } : {}),
    ...(usageWritten > 0 ? { usage_recorded: usageWritten } : {}),
    ...(usageUnreadable.length ? { usage_unreadable: usageUnreadable } : {}),
    render: `${lines.join("\n")}\n`,
  };
  });
});

/**
 * `gdd run recover`: archive one interrupted goal worker's output and record the
 * interruption. It holds the goal lock throughout, admits no session action, and
 * its fixed operation identity lets one goal log hold one record per run start.
 */
// governs: B-e4318adc
define("run recover", (context) => {
  const goalId = requiredGoalId(context);
  const startEventId = String(required(context.flags, "start-event"));
  const runDir = String(required(context.flags, "run-dir"));
  const approvedBy = humanApproval(context, "run recover");
  const tx = new GoalTx({ ...context, explicitOperationId: `run-recover-${fingerprint({ goal: goalId, start: startEventId })}` }, goalId);
  const sessions = sessionIds(context).map((id) => readSession(context, id));
  const candidate = inspectRunRecovery({ workspace: context.workspace, goal: tx.goal, events: tx.events, startEventId, runDir, sessions });
  if (context.dryRun) return recoveryReport({ candidate, applied: false, dryRun: true, approvedBy: approvalExcusedByDryRun(context) ? null : approvedBy });
  const outcome = applyRunRecovery({ workspace: context.workspace, candidate, approvedBy, now: context.now, commit: (payload) => tx.commit("run.recovered", payload).event });
  return { ...recoveryReport({ candidate, applied: !outcome.replayed, replayed: outcome.replayed, approvedBy }), event: outcome.event };
});

/** Plan subjects have transcripts and usage, but never goal transactions or certification receipts. */
// governs: B-e90af5b0, B-945a9ac6, B-b65aa9ac, B-26ab1999
function runPlanAdvisor(context) {
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  requireSingleRoot(plan, parsed);
  requireLiveDraftedPlan(plan, parsed);
  const round = parseRound(one(context.flags, "round"));
  const timeout = runTimeout(context.flags.has("timeout") ? one(context.flags, "timeout") : null);
  const { origin, sources } = planAdvisorSources(context, plan, parsed);
  if (!origin) return unavailablePlanReview(plan.name, sources.unavailable.map((item) => `${item.id}: ${item.reason}`), controllerReferences(context.workspace), context.dryRun);
  const recheck = readPlanRecheck(context, plan, origin);
  if (!existsSync(paths.models(context.workspace))) fail("ladder_unconfigured", "this workspace has no .gdd/models.json", { role: "advisor" });
  const { rungs, rotation } = resolveRotatedLadder(context.processRoot, context.workspace, "advisor", round);
  if (!rungs.length) fail("ladder_unconfigured", "the advisor ladder names no rung");
  const selected = rungs.find((rung) => rung.reachable);
  // governs: B-e90af5b0
  const prompt = (rung) => planRunBrief({ plan, origin, sources, context: recheck, rung });
  const common = { ok: true, command: "run", role: "advisor", subject: plan.name, subject_kind: "plan", origin, round, timeout,
    drafting_identity: null, diversity_limitations: ["Drafting identity is unknown; model-family diversity cannot be established."], ...(rotation ? { rotation } : {}) };
  return withSessionAction(context, null, { command: "run", role: "advisor", subject: plan.name }, (sessionEnv) => {
  if (context.dryRun) {
    if (!selected) fail("no_reachable_rung", "no rung of the advisor ladder is reachable", { role: "advisor", rungs: rungs.map((rung) => ({ rung: recordedRung(rung), reason: rung.unreachable_reason ?? `no ${rung.provider} CLI resolves` })) });
    const sandbox = runSandbox("advisor", selected);
    const dryDir = join(context.workspace, ".gdd/runs/plans", basename(plan.name, ".md"), `${context.now.replace(/[-:]/g, "")}-advisor`);
    const commandLine = rungCommandLine({ processRoot: context.processRoot, workspace: context.workspace, rung: selected, role: "advisor", sandbox: ROLE_SANDBOX.advisor, prompt: prompt(selected), briefPath: join(dryDir, `brief-1-${selected.provider}.md`) });
    return { ...common, rung: recordedRung(selected), sandbox, command_line: commandLine, dry_run: true, applied: false,
      render: `Would review ${controllerReferences(context.workspace)(plan.name)} on ${describeRung(selected)} (${sandbox}):\n${commandLine}\n` };
  }
  if (!selected) return { ...common, ...unavailablePlanReview(plan.name, rungs.map((rung) => `${describeRung(rung)}: ${rung.unreachable_reason ?? `no ${rung.provider} CLI resolves`}`), controllerReferences(context.workspace)),
    tried: rungs.map((rung) => ({ rung: recordedRung(rung), outcome: `unreachable: ${rung.unreachable_reason ?? `no ${rung.provider} CLI resolves`}` })) };
  const startedMs = Date.now();
  const base = join(context.workspace, ".gdd/runs/plans", basename(plan.name, ".md"), `${context.now.replace(/[-:]/g, "")}-advisor`);
  let dir = base;
  for (let n = 2; existsSync(dir); n += 1) dir = `${base}-${n}`;
  let briefNumber = 0;
  const walk = walkLadder({ env: sessionEnv, processRoot: context.processRoot, workspace: context.workspace, rungs, role: "advisor", sandbox: ROLE_SANDBOX.advisor, prompt, timeout, dir,
    beforeRung: (rung) => writeFileSync(join(dir, `brief-${++briefNumber}-${rung.provider}.md`), prompt(rung), "utf8"),
    briefFile: ({ rung, retry }) => join(dir, retry ? `brief-${briefNumber}-${rung.provider}-correction.md` : `brief-${briefNumber}-${rung.provider}.md`),
    assessment: (attempt) => assessPlanRung(attempt, { plan, origin, recheck, sources }),
  });
  const finishedMs = Date.now();
  const ran = walk.answered ?? walk.last;
  const fixed = { kind: "plan", id: basename(plan.name, ".md") };
  const hosted = syncSessions(context, { sinceMs: startedMs - 2000, untilMs: finishedMs, bornAfterMs: startedMs - 2000, fixed, role: "advisor", acpMetaPaths: walk.acpMetaPaths.map((item) => item.path) });
  const copied = ingestCopiedSessions(context, dir, walk.readers, { fixed, role: "advisor", nodeId: null });
  sealRunOutput(context.workspace, dir);
  const review = walk.answered?.review ?? { status: "unavailable", ready: false, findings: [], diagnostics: walk.tried.map((item) => `${describeRung(item.rung)}: ${item.outcome}`) };
  const result = { ...common, status: review.status, review, selected_rung: selected ? recordedRung(selected) : null, rung: ran ? recordedRung(ran.rung) : null,
    sandbox: selected ? runSandbox("advisor", ran?.rung ?? selected) : null, tried: walk.tried, exit_status: ran?.exit_status ?? null,
    stdout_path: ran ? posixRelative(context.workspace, ran.stdoutPath) : null, stderr_path: ran ? posixRelative(context.workspace, ran.stderrPath) : null,
    duration_ms: finishedMs - startedMs, usage_recorded: hosted.written + copied.written,
    ...([...hosted.unreadable, ...copied.unreadable].length ? { usage_unreadable: [...hosted.unreadable, ...copied.unreadable] } : {}) };
  return { ...result, render: `Plan review: ${controllerReferences(context.workspace)(plan.name)}\n${JSON.stringify(result, null, 2)}\n` };
  });
}

// governs: B-e90af5b0, B-945a9ac6, B-5e54199d
function planAdvisorSources(context, plan, parsed) {
  let origin, idea = null;
  const sources = { idea: null, outcomes: [], behaviors: [], unavailable: [] };
  if (parsed.idea) {
    try {
      const read = readIdea(context.workspace, resolveIdea(context, parsed.idea));
      if (read.errors.length) throw new Error(read.errors.join("; "));
      idea = read.idea;
      origin = { kind: "idea", idea_id: idea.id, revision: idea.revision };
    } catch (error) { sources.unavailable.push({ id: parsed.idea, reason: error.message }); }
  } else if (parsed.resolves.length) {
    origin = { kind: "defects", behaviors: [...parsed.resolves].sort().map((id) => ({ id })) };
  } else {
    origin = { kind: "need", statement: parsed.sections.concept.body };
  }
  sources.idea = idea;
  const visible = scanDocument(plan.text.split(/\r?\n/)).visible.join("\n");
  const outcomeIds = new Set([...(idea?.outcome_ids ?? []), ...(visible.match(/\bO-[0-9a-f]{4,8}\b/g) ?? [])]);
  for (const id of outcomeIds) {
    try {
      const outcomeId = resolveOutcomeId(context, id);
      if (!sources.outcomes.some((outcome) => outcome.id === outcomeId)) sources.outcomes.push(readJson(paths.outcome(context.workspace, outcomeId)));
    }
    catch (error) { sources.unavailable.push({ id, reason: error.message }); }
  }
  const behaviorIds = new Set([...parsed.resolves, ...parsed.preserves, ...parsed.retires, ...(visible.match(/\bB-[0-9a-f]{8}\b/g) ?? [])]);
  for (const id of behaviorIds) {
    try { sources.behaviors.push(readPlanCalloutBehavior(context.workspace, id)); }
    catch (error) { sources.unavailable.push({ id, reason: error.message }); }
  }
  return { origin, sources };
}

// governs: B-e90af5b0, B-945a9ac6
// governs: B-1d2d9ff1
function unavailablePlanReview(subject, diagnostics, reference, dryRun = false) {
  return { ok: true, command: "run", role: "advisor", subject, subject_kind: "plan", status: "unavailable",
    review: { status: "unavailable", ready: false, findings: [], diagnostics }, rung: null, stdout_path: null, stderr_path: null,
    ...(dryRun ? { dry_run: true, applied: false } : {}), render: `Plan review unavailable: ${reference(subject)}\n${diagnostics.join("\n")}\n` };
}

// governs: B-e90af5b0, B-945a9ac6
function readPlanRecheck(context, plan, origin) {
  let recheck = null;
  if (context.flags.has("recheck")) {
    const file = resolve(context.workspace, String(required(context.flags, "recheck")));
    let text;
    try { text = readFileSync(file); }
    catch (error) { fail("review_context_invalid", `cannot read recheck context: ${error.message}`, { path: relative(context.workspace, file) }); }
    recheck = planReviewContext(text, { subject: plan.name, origin });
  }
  return recheck;
}

// governs: B-e90af5b0, B-945a9ac6, B-5e54199d
function assessPlanRung({ rung, stdoutPath, status }, { plan, origin, recheck, sources }) {
  const stdout = readFileSync(stdoutPath);
  if (status !== 0 && !stdout.toString("utf8").split(/\r?\n/).some((line) => line === "GDD_PLAN_REVIEW_BEGIN" || line === "GDD_PLAN_REVIEW_END")) return null;
  const review = parsePlanReview(stdout, { subject: plan.name, origin, reviewer: { provider: rung.provider, model: rung.model, reasoning: rung.reasoning ?? null }, prior: recheck?.prior });
  if (sources.unavailable.length) {
    review.status = "incomplete"; review.ready = false; delete review.report; review.prior_findings = [];
    review.diagnostics.push(...sources.unavailable.map((source) => `source_unavailable: ${source.id}: ${source.reason}`));
  }
  return review;
}
