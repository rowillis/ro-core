// Process designer: Rodney Willis
// Read-only inspection, portfolio, audit, anchor/reuse proposals, survey, report, and bugs commands.
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listTrackedFiles, listTrackedOrUnignoredFiles, normalizePathPrefixes, pathUnderPrefixes, proposeForUnanchored, proposeForUnclassified, rankReuseCandidates, splitRepoJsTsFiles, testFileMatcher } from "../lib/anchors.mjs";
import { anchorAuditReport } from "../lib/anchor-audit.mjs";
import { behaviorEvidenceRows, behaviorReadFailure, closedTestRunWaiver, dashboardForGoal, dashboardPeels, findingCounts, findingsForGoal, goalNeedsLanding, goalsCarryingTo, governingBehaviors, listGoals, listReleases, outcomesAudit, readableBehaviors, requiredRepairs, selectNextAction, sortFindings, testRunWaiverWarnings, unreadableBehaviors, validateGoal } from "../lib/audit.mjs";
import { UNAFFECTED_REASON_MINIMUM, closeStatementReadsOwed, splitsAtBaseAndHead } from "../lib/behavior-gates.mjs";
import { isDistributionPath, repoKind } from "../lib/bundle.mjs";
import { answeredRounds, countedFailRounds, sliceCommands } from "../lib/certification-report.mjs";
import { readCloseAttempts } from "../lib/close-attempts.mjs";
import { certificationKeepingField, instantFlag } from "../lib/close-gates.mjs";
import { openConflictPairs } from "../lib/conflicts.mjs";
import { existsSync, fail, fingerprint, loadEvents, mintId, paths, posixRelative, readJson, relative, writeTextAtomic } from "../lib/core.mjs";
import { costRow, goalCostSheet, originSubjects, readTimestamp } from "../lib/cost.mjs";
import { recordedOutOfEnvelopeNotes } from "../lib/envelope.mjs";
import { controllerReferences, currentBeforeYouAccept, goalOutcomesForReads, goalPlanSlices, planSliceLedger, selectedDispatchNode, unreadableGoals } from "../lib/goal-snapshot.mjs";
import { handoffReport, renderHandoff } from "../lib/handoff.mjs";
import { readIdea } from "../lib/ideastore.mjs";
import { governingBuckets, planDriftReport } from "../lib/plan-helpers.mjs";
import { PLANS_DIR, PLAN_TERMINAL, parsePlan, planAlive, planApprovalState, planFiles, readPlan, sliceSummary } from "../lib/plans.mjs";
import { blockingClaimCounts, criterionCounts, literal, readableResult, references, workCounts } from "../lib/presentation.mjs";
import { runGit } from "../lib/refstore.mjs";
import { compositionFingerprint, goalReleases, releaseKind, releaseLifecycleStatus } from "../lib/releases.mjs";
import { REPORT_COLUMNS, REPORT_SECTIONS, collectGoal, csvText, readBehaviorCatalog, readGoalRecords, readMetricGoals, readOutcomeCatalog, readReleaseCatalog, readWorkspaceCommits, renderReport, reportCoverage, reportCsvs, reportFileNames, reportMetrics, sectionRows, selectPeriodGoals, withinWindow } from "../lib/report.mjs";
import { admissionSession, goalOversight, liveGoal, personWaitingGoals } from "../lib/sessions.mjs";
import { currentHead, staleBehaviors } from "../lib/staleness.mjs";
import { VERSION_DEPENDENT, aggregate, dedupeKey, fingerprintController, renderSurvey, surveyWorkspace } from "../lib/survey.mjs";
import { readRegistry, registryStatusBlock } from "../lib/test-registry.mjs";
import { compareInstants, compareTimestamps } from "../lib/timestamp.mjs";
import { FINDING_CLOSED, GOAL_TERMINAL } from "../lib/transitions.mjs";
import { readPrices, readUsageRecords } from "../lib/usage.mjs";
import { bool, commands, completionAudit, define, existing, goalNeedsPerson, historyEcho, many, one, optionalValue, queueWaiting, required, resolveGoal, resolveGoalId, resolveIdea, resolveRelease, selectionActions } from "./_runtime.mjs";

/** Every live plan's slice summary and every unreadable ledger, oldest plan first. */
// governs: B-c90c9fc0
function workspacePlanSlices(workspace) {
  const root = paths.plansRoot(workspace);
  const pending = [];
  const unreadable = [];
  for (const file of planFiles(root)) {
    const name = `${PLANS_DIR}/${file}`;
    let text, parsed;
    try { text = readPlan(root, file); parsed = parsePlan(text); }
    catch (error) {
      if (error.code === "not_a_plan") continue;
      if (!error.code) throw error;
      unreadable.push({ plan: name, problems: [{ line: null, text: name, expected: `a readable plan document (${error.code})` }] });
      continue;
    }
    if (!planAlive(parsed)) continue;
    const ledger = planSliceLedger(workspace, text, parsed);
    if (ledger.problems.length) {
      unreadable.push({ plan: name, problems: ledger.problems });
      continue;
    }
    const summary = sliceSummary(name, parsed, ledger);
    if (summary.pending.length) pending.push(summary);
  }
  return { pending, unreadable };
}

/** `gdd status`'s report of a goal's origin plan the ledger cannot read: `{ plan_slices_unreadable }`, or nothing. */
// governs: B-9027953f
function planSlicesUnreadable(workspace, goal) {
  const found = goalPlanSlices(workspace, goal);
  return found?.unreadable ? { plan_slices_unreadable: [found.unreadable] } : {};
}


/* reads ----------------------------------------------------------------- */

/**
 * When a goal started, for counting work added after it: the timestamp of the
 * `goal.created` (or `legacy.imported`) event that opens its log, read from
 * the log's first line only. Falls back to `goal.json`'s `created_at` when that
 * line is unreadable, unparseable or opens with any other event.
 */
// governs: B-a53e80a8
function goalStartedAt(workspace, goal) {
  let fd;
  try {
    fd = openSync(paths.goalEvents(workspace, goal.id), "r");
    const buf = Buffer.alloc(65536);
    const line = buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, 0)).split("\n", 1)[0];
    const first = JSON.parse(line);
    if (["goal.created", "legacy.imported"].includes(first?.type) && typeof first.timestamp === "string") return first.timestamp;
  } catch {
    // An unreadable log falls back to the snapshot below.
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* the descriptor is already closed */ } }
  }
  return goal.created_at ?? null;
}

/**
 * `test_run_waiver` for `status`: the waiver the closing `goal.satisfied`
 * recorded with the warnings close printed, `{ form: "unrecognized" }` when
 * the record is in a form this controller does not read, and nothing when the
 * close waived nothing or the goal is not closed.
 */
// governs: B-2f5b07fa, B-48bb2bf9
function statusTestRunWaiver(workspace, goal) {
  if (!["satisfied", "accepted"].includes(goal.status)) return {};
  const loaded = loadEvents(paths.goalEvents(workspace, goal.id));
  if (loaded.errors.length) fail("unreadable_state", `cannot read events for ${goal.id}`, { goal_id: goal.id, errors: loaded.errors });
  const closed = closedTestRunWaiver(goal, loaded.events);
  if (!closed) return {};
  return { test_run_waiver: closed.form === "v1" ? { ...closed.waiver, warnings: testRunWaiverWarnings(goal.id, closed.waiver) } : { form: "unrecognized" } };
}

// governs: B-88029476, B-b5e5245c, B-309141c0, B-9af66546, B-7109de27, B-81af7f1c, B-67003c84, B-3723384b, B-6df386cf, B-9027953f, B-e9f7a55d
// governs: B-ae66fe4b
// governs: B-780a72d0
// governs: B-1d2d9ff1
// governs: B-0e384311, B-750c3282
// governs: B-a53e80a8, B-e437602f
// governs: B-2f5b07fa, B-48bb2bf9
define("status", (context) => {
  const goalId = resolveGoalId(context);
  const goal = readJson(paths.goal(context.workspace, goalId));
  const graph = readJson(paths.graph(context.workspace, goalId));
  const audit = completionAudit(context, goalId);
  const nodeStatus = (id) => (graph.nodes.find((node) => node.id === id) || {}).status || "unknown";
  // The goal's live state answers as counts; the rows behind them -- criteria,
  // constraints, work, findings, pending decisions and the flat governing
  // rows with their plan bucket -- come back only under --full.
  const full = bool(context.flags, "full");
  const governingRows = governingBehaviors(context.workspace, goal, graph);
  const governing = full ? governingBuckets(context, goal, governingRows) : [];
  const pendingDecisions = graph.nodes.filter((node) => node.type === "decision" && node.status === "pending");
  // The catalog records that list could not read. Reported rather than passed
  // over: a shorter governing list is indistinguishable from a shorter catalog,
  // and "nothing governs this path" is the wrong thing to read off a file that
  // would not parse.
  const unreadable = unreadableBehaviors(context.workspace, goal, graph);
  return {
    ok: true,
    command: "status",
    goal_id: goalId,
    title: goal.title,
    // The outcome the goal was started to reach, for a goal detail screen to
    // show above its criteria.
    outcome: goal.outcome,
    // The catalog outcomes it delivers or changes, beside it (or its
    // technical declaration).
    ...goalOutcomesForReads(context.workspace, goal),
    status: goal.status,
    ...statusOversight(context, goal, graph, full),
    risk: goal.risk,
    branch: goal.branch,
    // An autonomous goal's grant, and its end-of-run report once close has
    // written one, so a screen can show it before the Accept control (S6).
    ...(goal.authority?.autonomous ? {
      autonomous: goal.authority.autonomous,
      autonomy_report: existsSync(paths.autonomyReport(context.workspace, goal.id))
        ? posixRelative(context.workspace, paths.autonomyReport(context.workspace, goal.id)) : null,
    } : {}),
    passed: audit.passed,
    failing: audit.checks.filter((check) => check.applicable && !check.passed),
    // The full per-check list, for a goal detail screen's own audit tab —
    // `failing` above stays the failing-only subset other callers already
    // rely on. Under --full only: every passing check restated beside the
    // failing ones is a third of the default answer on a goal with no
    // governing behaviors at all.
    ...(full ? { checks: audit.checks } : {}),
    ...(full ? {
      criteria: (goal.success || []).map((item) => ({ id: item.id, statement: item.statement, status: nodeStatus(item.id) })),
      constraints: (goal.constraints || []).map((item) => ({ id: item.id, statement: item.statement, status: nodeStatus(item.id) })),
    } : {}),
    ...(goal.test_registry_required === true ? { tests: registryStatusBlock(readRegistry(context.workspace, context.processRoot, goalId, loadEvents(paths.goalEvents(context.workspace, goalId)).events)) } : {}),
    ...certificationKeepingField(context.workspace, graph, goalId),
    // The person's waiver the closing event recorded, with its warnings, as
    // recovered from the event: what a failed close output never showed.
    ...statusTestRunWaiver(context.workspace, goal),
    ...(governing.length ? { governing_behaviors: governing } : {}),
    // The origin plan the slice ledger could not read, or that is gone:
    // reported, never a refusal.
    ...planSlicesUnreadable(context.workspace, goal),
    // Whether the origin plan changed after this goal started: reported, never a refusal.
    ...planDriftReport(context, goal),
    ...(unreadable.length ? { unreadable_behaviors: unreadable } : {}),
    // The whole live state on one screen, under both forms. Out-of-scope and
    // after-start work and overridden findings are counted, never hidden: the
    // numbers that show a claim gate being routed around.
    counts: {
      criteria: criterionCounts(graph.nodes, graph.edges),
      constraints: (goal.constraints || []).length,
      work: workCounts(graph.nodes, goalStartedAt(context.workspace, goal)),
      findings: { ...findingCounts(graph), ...blockingClaimCounts(graph.nodes) },
      pending_decisions: pendingDecisions.length,
      governing_behaviors: governingRows.length,
    },
    ...(full ? {
      work: dashboardForGoal(context.workspace, goalId).tasks,
      findings: findingsForGoal(context.workspace, goalId),
      pending_decisions: pendingDecisions
        .map((node) => ({ id: node.id, question: node.attributes.question, trigger: node.attributes.trigger,
          options: node.attributes.options ?? null, recommendation: node.attributes.recommendation ?? null,
          recorded_context: { attributes: node.attributes, goal_id: goalId, decision_id: node.id,
            graph_path: posixRelative(context.workspace, paths.graph(context.workspace, goalId)), updated_at: node.updated_at ?? "unknown" },
          ...(node.attributes.ignore_disagreement ? { disagreement: node.attributes.ignore_disagreement } : {}) })),
    } : {}),
    // Each decision's recorded resolution whole, and who settled it; a field
    // the record does not hold reads not_recorded and is never rewritten.
    ...(full ? { resolved_decisions: graph.nodes
      .filter((node) => node.type === "decision" && node.status === "resolved")
      .map(resolvedDecisionRow) } : {}),
    required_repairs: requiredRepairs(graph).map(row => ({ work_id: row.work.id, ...row.work.attributes.required_repair, ready: row.ready, evidence_id: row.evidence?.id || null })),
    // Cases certification reviewers reported only outside the operating
    // envelope, per round, for a person to review; never a gate.
    out_of_envelope: recordedOutOfEnvelopeNotes(graph),
    // What goal accept --reviewed must name, and a person must be shown.
    before_you_accept: currentBeforeYouAccept(context.workspace, goalId),
    next: statusNextSummary(checkpointSelection(context, goalId) || selectNextAction(context.processRoot, context.workspace, goalId, { governingRows, ...selectionActions(context, goalId) })),
  };
});

/**
 * One resolved decision as recorded: an agent resolution's own selected,
 * rejected, rationale, actor and time, or a person's answer, whose refused
 * options are the recorded options other than the choice, with no reason
 * recorded. Nothing is reworded; a missing field reads not_recorded.
 */
// governs: B-750c3282, B-0e384311
function resolvedDecisionRow(node) {
  const attributes = node.attributes || {};
  const agent = attributes.agent_resolution;
  const known = (value) => value ?? "not_recorded";
  const rejected = agent ? agent.rejected
    : Array.isArray(attributes.options) && attributes.choice !== undefined
      ? attributes.options.filter((option) => option !== attributes.choice).map((option) => ({ option }))
      : undefined;
  return {
    id: node.id,
    question: known(attributes.question),
    trigger: known(attributes.trigger),
    selected: known(agent ? agent.selected : attributes.choice),
    rejected: Array.isArray(rejected) ? rejected.map((row) => ({ option: known(row.option), reason: known(row.reason) })) : "not_recorded",
    rationale: known(agent ? agent.rationale : attributes.rationale),
    by: known(agent ? agent.by : attributes.by),
    actor: known(agent ? agent.actor : attributes.answered_by),
    at: known(agent ? agent.at : attributes.answered_at),
    route: known(attributes.route),
    outcome_touched: known(attributes.outcome_touched),
  };
}

/** Compact only duplicated status facts; choices and record links stay whole. */
// governs: B-b5e5245c, B-ae66fe4b
function statusOversight(context, goal, graph, full) {
  const oversight = goalOversight(context, goal, graph);
  if (full) return oversight;
  const { goal_id, status, work, unresolved_obligations, ...digest } = oversight.decision_digest;
  return { ...oversight, decision_digest: { ...Object.fromEntries(Object.entries(digest).filter(([, value]) => !Array.isArray(value) || value.length)),
    unresolved_obligations: Object.fromEntries(unresolved_obligations.map(row => [row.id, row.status])),
  } };
}

/**
 * `status` names the next action instead of nesting the whole selection: the
 * nested object repeated every governing row a second time, and a producer
 * runs `next` for the rest. Read from the same `selectNextAction` call, so
 * the two never disagree.
 */
// governs: B-309141c0, B-11c2cd37
function statusNextSummary(selection) {
  return {
    action: selection.action,
    node_ids: selection.node_ids,
    human_authorization_required: selection.human_authorization_required,
    ...(selection.unreadable_behaviors?.length ? { unreadable_behaviors: selection.unreadable_behaviors } : {}),
  };
}

/**
 * One goal's selected action formatted as `next` answers it: governing behaviors
 * a count by default and flat rows with grain and bucket under --full.
 */
// governs: B-b5e5245c, B-88029476
function formattedSelection(context, goalId, full) {
  const goal = readJson(paths.goal(context.workspace, goalId));
  const flatRows = governingBehaviors(context.workspace, goal, readJson(paths.graph(context.workspace, goalId)));
  const governingRows = full ? governingBuckets(context, goal, flatRows) : flatRows;
  const selected = selectNextAction(context.processRoot, context.workspace, goalId, { full, governingRows, ...selectionActions(context, goalId) });
  if (!full && Array.isArray(selected.governing_behaviors)) selected.governing_behaviors = flatRows.length;
  return { goal, selected };
}

// governs: B-b5e5245c, B-88029476, B-3723384b, B-c90c9fc0, B-1d2d9ff1
define("next", (context) => {
  const text = bool(context.flags, "text") && !bool(context.flags, "json");
  const goalId = resolveGoalId(context, { allowMissing: true });
  // Every plan slice neither emitted nor dropped rides beside the answer, and
  // becomes the answer when there is no goal-scoped action to give.
  const slices = workspacePlanSlices(context.workspace);
  const beside = {
    ...(slices.pending.length ? { plan_slices_pending: slices.pending.map(pendingElement) } : {}),
    ...(slices.unreadable.length ? { plan_slices_unreadable: slices.unreadable } : {}),
  };
  if (!goalId) {
    const action = chainOrSliceAction(context, null, slices.pending);
    if (!action) fail("no_active_goal", "no goal selected; pass --goal or set an active goal", { ...beside });
    return nextHandoff({ ok: true, command: "next", ...action, ...beside }, text, text ? controllerReferences(context.workspace) : undefined);
  }
  const boundary = checkpointSelection(context, goalId);
  if (boundary) return nextHandoff({ ok: true, command: "next", ...boundary, ...beside }, text, text ? controllerReferences(context.workspace) : undefined);
  // What the goal is for rides beside the action, as on `status`, so the
  // agent doing the work reads the outcomes it serves.
  const full = bool(context.flags, "full");
  const { goal, selected } = formattedSelection(context, goalId, full);
  const offered = selected.human_authorization_required ? otherEligibleGoal(context, goalId, selected, full) : null;
  if (offered) return nextHandoff({ ok: true, command: "next", ...offered, ...beside }, text, text ? controllerReferences(context.workspace) : undefined);
  const instead = selected.action === "none" ? chainOrSliceAction(context, goalId, slices.pending) : null;
  if (selected.action === "close_goal") announceStatementReads(selected, closeStatementReadsOwed(context, goalId));
  return nextHandoff({ ok: true, command: "next", ...selected, ...(instead || {}), outcome: goal.outcome, ...goalOutcomesForReads(context.workspace, goal), ...certificationKeepingField(context.workspace, readJson(paths.graph(context.workspace, goalId)), goalId), ...beside }, text, text ? controllerReferences(context.workspace, { goal }) : undefined);
});

/**
 * A goal stopped for a person holds only itself. When the session holds another goal
 * that can still take work, `next` names what waits and offers that goal's action, and
 * the session continues. Null when nothing else is eligible.
 */
// governs: B-a10f3dfd
function otherEligibleGoal(context, goalId, held, full) {
  let record;
  try { record = admissionSession(context, goalId).record; }
  catch { return null; }
  for (const other of record.goal_ids) {
    if (other === goalId || !liveGoal(context, other)) continue;
    const state = queueWaiting(context, other);
    if (state.waiting || state.unreadable || !state.next || state.next.human_authorization_required) continue;
    const { goal: otherGoal, selected } = formattedSelection(context, other, full);
    if (selected.action === "close_goal") announceStatementReads(selected, closeStatementReadsOwed(context, other));
    return { ...selected, goal_id: other, outcome: otherGoal.outcome, ...goalOutcomesForReads(context.workspace, otherGoal),
      holds: { goal_id: goalId, action: held.action, reason: held.reason || held.text, node_ids: held.node_ids || [], waiting_on: "a person" } };
  }
  return null;
}

/**
 * Puts the owed statement readings on a `close_goal` selection: the rows as
 * `statement_reads_owed`, and the `--statement-read` each needs in its reason.
 */
// governs: B-79f99dc2
function announceStatementReads(selected, owed) {
  if (!owed?.length) return;
  selected.statement_reads_owed = owed;
  selected.reason = `${selected.reason}; goal close also needs ${owed.map((row) => `--statement-read '${row.behavior_id}|<judgement>'`).join(" ")}, a judgement of at least ${UNAFFECTED_REASON_MINIMUM} characters that each statement still describes the declarations this goal changed (${owed.flatMap((row) => row.declarations).join(", ")})`;
}

// governs: B-398a9ed8
// governs: B-ae66fe4b
// governs: B-59b7515c
define("handoff", (context) => {
  const goalId = resolveGoalId(context);
  const goal = readJson(paths.goal(context.workspace, goalId));
  const graph = readJson(paths.graph(context.workspace, goalId));
  const loaded = loadEvents(paths.goalEvents(context.workspace, goalId));
  if (loaded.errors.length) fail("events_unreadable", `${goalId} has unreadable events`, { errors: loaded.errors });
  const findings = findingsForGoal(context.workspace, goalId).filter((finding) => !FINDING_CLOSED.includes(finding.status));
  const slices = workspacePlanSlices(context.workspace);
  const selected = selectNextAction(context.processRoot, context.workspace, goalId, { ...selectionActions(context, goalId) });
  const instead = selected.action === "none" ? chainOrSliceAction(context, goalId, slices.pending) : null;
  const boundary = checkpointSelection(context, goalId);
  const next = nextHandoff({ ...(boundary || selected), ...(boundary ? {} : instead || {}) }, false);
  const report = handoffReport(goal, graph, loaded.events, findings, next, slices.pending.map(pendingElement));
  const oversight = goalOversight(context, goal, graph);
  if (goal.test_registry_required === true) report.tests = registryStatusBlock(readRegistry(context.workspace, context.processRoot, goalId, loaded.events));
  return { ...report, ...oversight, ...(!bool(context.flags, "json") ? { render: renderHandoff({ ...report, ...oversight }, controllerReferences(context.workspace)) } : {}) };
});

/** Selection reads admission state without creating a session or an action. */
// governs: B-da39e2e2, B-ebfa5577
// governs: B-b65aa9ac
function checkpointSelection(context, goalId) {
  let admission;
  try { admission = admissionSession(context, goalId); }
  catch (error) {
    if (error.code === "session_required") return null;
    if (!["session_time_unknown", "session_history_forked", "invalid_value"].includes(error.code)) throw error;
    return { goal_id: goalId, action: "session_recovery", reason: error.code, role: null, node_ids: [], run: null, human_authorization_required: true, ...error.details };
  }
  const { record, status, details } = admission;
  if (record.state !== "checkpoint_wait" && !status.checkpoint_due) return null;
  const base = { goal_id: goalId, role: null, node_ids: [], active_action: record.active_action, ...details };
  const reason = record.state === "checkpoint_wait" ? "checkpoint_waiting" : "checkpoint_due";
  if (record.active_action) return { ...base, action: "finish_admitted_action", reason, run: null, human_authorization_required: false };
  if (record.state !== "checkpoint_wait") return { ...base, action: "checkpoint_report", reason, run: `./gdd session report --session ${record.id}`, human_authorization_required: false };
  // At the interval the session continues by itself unless a person is awaited.
  const safetyWaits = record.waits.filter((wait) => wait.reason === "safety" && wait.ended_at === null);
  const person = personWaitingGoals(context, record, goalNeedsPerson);
  if (safetyWaits.length || person.all) return { ...base, action: "checkpoint_report", reason, node_ids: person.decisions, waiting_goals: person.waiting, safety_waits: safetyWaits, run: null, human_authorization_required: true };
  return { ...base, action: "session_continue", reason, run: `./gdd session continue --session ${record.id} --actor coordinator`, human_authorization_required: false };
}

/** Give the coordinator the command and session boundary for this selection. */
// governs: B-7ec52ea3, B-9eb0f797, B-a1eb75bb
// governs: B-1d2d9ff1
function nextHandoff(result, text, ref = references([])) {
  const node = selectedDispatchNode(result);
  const run = result.run || (result.role && !result.human_authorization_required
    ? `./gdd run --role ${result.role} --goal ${result.goal_id}${node ? ` --node ${node}` : ""}${result.rotation ? ` --round ${result.rotation.round}` : ""}` : null);
  const end = Boolean(result.human_authorization_required);
  const decisionIds = (result.node_ids || []).filter(id => /^DEC-[0-9]+$/.test(id));
  const reasonIds = decisionIds.length ? decisionIds : node ? [node] : [];
  const reason = end ? `${result.reason}${reasonIds.length ? ` (${reasonIds.join(", ")})` : ""}` : undefined;
  const session = { end, ...(reason ? { reason } : {}) };
  const sliceReports = Object.fromEntries(["plan_slices_pending", "plan_slices_unreadable"].filter(key => result[key]).map(key => [key, result[key]]));
  const sliceDisplay = text && Object.keys(sliceReports).length ? readableResult({ command: "Plan slices", ...sliceReports }, ref, result.goal_id) : "";
  return { ...result, run, session,
    ...(text ? { render: `${run ? `Run: ${run}\n` : ""}${end ? `This session can end: ${literal(result.reason)}${reasonIds.length ? ` (${reasonIds.map(id => ref(id, result.goal_id)).join(", ")})` : ""}\n` : ""}${!run && !end ? `${result.reason}\n` : ""}${sliceDisplay}` } : {}) };
}

/** A plan's element as `plan_slices_pending` carries it: no `dropped` list. */
// governs: none
function pendingElement(summary) {
  const { dropped: _dropped, ...element } = summary;
  return element;
}

/** A value as one POSIX shell word: bare when it is plainly safe, single-quoted otherwise. */
// governs: none
function shellWord(value) {
  const text = String(value);
  return /^[A-Za-z0-9._\/-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

/**
 * What `next` gives when no goal-scoped action remains, in this order: the
 * batch every member of which is satisfied and landed is verified, then a
 * person's current go-ahead on a stream plan emits its remaining slices into
 * one batch, then a plan's lowest unemitted slice waits for a person.
 */
// governs: B-19be614b
function chainOrSliceAction(context, goalId, pending) {
  return verifyBatchAction(context, goalId) || approvedStreamAction(context.workspace, goalId, context.now)
    || emitPlanSliceAction(goalId, pending);
}

/** The batch verification `next` hands over, whole: `release verify` refuses without a summary. */
// governs: B-19be614b
function batchVerifyRun(releaseId) {
  return `./gdd release verify --release ${releaseId} --summary 'Full suite on the merged batch baseline'`;
}

/**
 * `verify_batch`: a planned batch -- the goal's own first when one is
 * selected -- whose every member is satisfied or accepted and landed, so the
 * one whole-suite run on the merged baseline is all that stands between it
 * and complete. A release of kind release is never offered here: its verify,
 * ready and deploy stay a person's delivery. After a failing run, the batch
 * is offered again only when no person-owned release finding is pending and
 * HEAD or a member's stream has moved since; otherwise `batch_verify_failed`
 * stops for a person, because rerunning the suite on nothing changed repeats
 * the failure. A ready batch with a member that no longer passes its
 * completion audit -- the check `release verify` refuses on first -- gives
 * `batch_member_unsatisfied`, a stop for a person naming each such member and
 * its failing checks. Null when no batch is waiting.
 */
// governs: B-19be614b
function verifyBatchAction(context, goalId) {
  const { workspace } = context;
  let ids;
  try { ids = listReleases(workspace); } catch { return null; }
  const batches = [];
  for (const id of ids) {
    let release;
    try { release = readJson(paths.release(workspace, id)); } catch { continue; }
    if (releaseKind(release) !== "batch" || release.status !== "planned" || !release.goal_ids?.length) continue;
    batches.push(release);
  }
  batches.sort((left, right) => Number(!left.goal_ids.includes(goalId)) - Number(!right.goal_ids.includes(goalId)));
  for (const release of batches) {
    const ready = release.goal_ids.every((memberId) => {
      const path = paths.goal(workspace, memberId);
      if (!existsSync(path)) return false;
      let goal;
      try { goal = readJson(path); } catch { return false; }
      return ["satisfied", "accepted"].includes(goal.status) && !goalNeedsLanding(workspace, goal);
    });
    if (!ready) continue;
    // `release verify` first re-runs every member's completion audit and
    // refuses `release_no_longer_satisfied` when one fails; offering it then
    // would hand over a command that refuses. `next` on a completed goal does
    // not dispatch that member's repair, so a person decides it.
    const unsatisfied = [];
    for (const memberId of release.goal_ids) {
      let audit;
      try { audit = validateGoal(context.processRoot, workspace, memberId); }
      catch (error) { unsatisfied.push({ goal_id: memberId, failing: [], reason: `its completion audit could not run: ${error.message}` }); continue; }
      if (!audit.passed) {
        unsatisfied.push({
          goal_id: memberId,
          failing: audit.checks.filter((check) => check.applicable && !check.passed).map((check) => check.id),
          reason: "no longer passes its completion audit",
        });
      }
    }
    if (unsatisfied.length) {
      return {
        goal_id: goalId, action: "batch_member_unsatisfied",
        reason: `batch ${release.id} cannot be verified: ${unsatisfied.map((member) => `${member.goal_id} ${member.reason}${member.failing.length ? ` (${member.failing.join(", ")})` : ""}`).join("; ")}; a person decides the repair before ${batchVerifyRun(release.id)}`,
        capability: null, role: null, ladder: [], node_ids: [], human_authorization_required: true,
        release_id: release.id, run: null, unsatisfied_members: unsatisfied,
      };
    }
    const latest = release.composition_evidence?.at(-1);
    if (latest?.verdict === "fail") {
      const owed = (release.findings || []).filter((finding) => finding.status === "pending" && finding.owner === "person");
      const unchanged = latest.full_run?.commit === currentHead(workspace)
        && compositionFingerprint({ workspace }, release).fingerprint === latest.fingerprint;
      if (owed.length || unchanged) {
        return {
          goal_id: goalId, action: "batch_verify_failed",
          reason: owed.length
            ? `batch ${release.id}'s last release verify failed with ${owed.length} pending release finding${owed.length === 1 ? "" : "s"} a person owns; repair the integration, then run ${batchVerifyRun(release.id)}`
            : `batch ${release.id}'s last release verify failed and nothing has changed since; a person decides the repair before it is verified again`,
          capability: null, role: null, ladder: [], node_ids: [], human_authorization_required: true,
          release_id: release.id, run: null, release_findings: owed,
        };
      }
    }
    return {
      goal_id: goalId, action: "verify_batch",
      reason: `every member of batch ${release.id} is satisfied and landed; verify them together on the merged baseline`,
      capability: null, role: null, ladder: [], node_ids: [], human_authorization_required: false,
      release_id: release.id, run: batchVerifyRun(release.id),
    };
  }
  return null;
}

/**
 * `emit_plan_batch`: a live stream plan whose person's go-ahead (`plan
 * approve`) still matches its text and which has a slice neither emitted,
 * deferred nor dropped. The go-ahead covers the whole stream, so emitting
 * every remaining slice into one batch named after the plan's title needs no
 * further person; a planned batch already holding this plan's goals takes the
 * new ones instead of a second batch. A plan with no approval, or a stale
 * one, is left to `emit_plan_slice` and a person.
 */
// governs: B-19be614b
function approvedStreamAction(workspace, goalId, now) {
  const root = paths.plansRoot(workspace);
  let files;
  try { files = planFiles(root); } catch { return null; }
  for (const file of files) {
    let text, parsed;
    try { text = readPlan(root, file); parsed = parsePlan(text); } catch { continue; }
    if (!planAlive(parsed) || planApprovalState(parsed).state !== "current") continue;
    const ledger = planSliceLedger(workspace, text, parsed);
    if (ledger.problems.length || !ledger.slices.some((entry) => entry.state === "unemitted")) continue;
    let held = null;
    try {
      held = listReleases(workspace).map((id) => readJson(paths.release(workspace, id)))
        .find((release) => releaseKind(release) === "batch" && release.status === "planned"
          && (release.goal_ids || []).some((id) => parsed.goals.includes(id))) || null;
    } catch { held = null; }
    const destination = held ? `--release ${held.id}` : `--new-batch ${shellWord(parsed.title)}${freeBatchSlug(workspace, now, parsed.title)}`;
    return {
      goal_id: goalId, action: "emit_plan_batch",
      reason: `${PLANS_DIR}/${file} is approved by ${parsed.approvedBy}; emit every remaining slice into ${held ? `batch ${held.id}` : "one new batch"}`,
      capability: null, role: null, ladder: [], node_ids: [], human_authorization_required: false,
      plan: `${PLANS_DIR}/${file}`, run: `./gdd plan emit --plan ${shellWord(file)} --all ${destination}`,
    };
  }
  return null;
}

/**
 * ` --slug S` when the id the plan's title mints for a new batch is taken,
 * S the title's slug numbered 2, 3, … and cut so the number survives the id's
 * length limit; empty when the title's own id is free.
 */
// governs: B-19be614b
function freeBatchSlug(workspace, now, title) {
  let taken;
  try { taken = new Set(listReleases(workspace)); } catch { return ""; }
  const own = mintId("REL", now, title);
  if (!taken.has(own)) return "";
  const base = own.slice(`REL-${String(now).slice(0, 7)}-`.length);
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, 40 - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!taken.has(mintId("REL", now, candidate))) return ` --slug ${candidate}`;
  }
}

/**
 * `emit_plan_slice`: the oldest plan with an unemitted slice, and its lowest
 * unemitted slice, for a person to emit, defer or drop. A deferred slice is
 * never the action. Null when no plan has an unemitted slice.
 */
// governs: B-c90c9fc0
function emitPlanSliceAction(goalId, pending) {
  for (const summary of pending) {
    const next = summary.pending.find((entry) => entry.state === "unemitted");
    if (!next) continue;
    const { undrop: _undrop, ...suggested } = sliceCommands(summary);
    return {
      goal_id: goalId, action: "emit_plan_slice",
      reason: `plan ${summary.plan} has slice ${next.slice} not emitted`,
      capability: null, role: null, ladder: [], node_ids: [], human_authorization_required: true,
      plan: summary.plan, slice: next.slice, commands: suggested,
    };
  }
  return null;
}

// governs: B-06d43d7c, B-eeff2123, B-f43ba032, B-c4746963, B-647ba0be, B-382b77b1, B-ce4255b0
// governs: B-1d2d9ff1
define("audit", (context) => {
  const explicit = one(context.flags, "goal");
  const baseRaw = one(context.flags, "base", null, true);
  let baseCommit = null;
  if (baseRaw !== null) {
    if (baseRaw === true) fail("invalid_value", "--base requires a commit revision", { flag: "base" });
    const trimmed = String(baseRaw).trim();
    if (!trimmed || trimmed.includes("\0") || trimmed.startsWith("-")) {
      fail("invalid_value", "--base must be a non-empty commit revision not starting with '-'", { flag: "base", value: baseRaw });
    }
    const anchors = bool(context.flags, "anchors");
    const conflicting = ["behavior-evidence", "outcomes", "all", "ci"].filter((flag) => bool(context.flags, flag));
    if (explicit !== null) conflicting.push("goal");
    if (!anchors || conflicting.length) {
      fail("invalid_value", "--base is supported only with gdd audit --anchors (cannot be combined with other audit modes or --goal)", {
        flag: "base", anchors, conflicting,
      });
    }
    const resolved = runGit(context.workspace, ["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`]);
    if (!resolved.ok || !/^[0-9a-f]{40,64}$/.test(resolved.stdout)) {
      fail("invalid_value", `--base ${trimmed} does not resolve to a git commit`, { flag: "base", value: trimmed });
    }
    baseCommit = resolved.stdout;
  }
  /**
   * A different question from the completion audit, answered instead of it
   * rather than alongside it. The completion audit asks whether one goal may
   * close and returns ok:false when it may not; this asks what kind of
   * evidence satisfied each preserved behavior across the repository, and the
   * answer is never a refusal -- a worklist of self-graded preservations is
   * the finding, not a failure. So it always returns ok:true, and defaults to
   * every goal rather than the selected one: the gap it exists to show is
   * accumulated across finished goals, and asking it of a single active goal
   * would report on the one place the history is thinnest. `--goal` still
   * narrows it to one, the same way `bugs` does.
   */
  if (bool(context.flags, "behavior-evidence")) {
    const goalIds = explicit && explicit !== true ? [resolveGoal(context, explicit)] : listGoals(context.workspace);
    return { ok: true, command: "audit", behavior_evidence: behaviorEvidenceRows(context.workspace, goalIds) };
  }
  if (bool(context.flags, "anchors")) {
    const prefixes = normalizePathPrefixes(many(context.flags, "path"));
    return { ok: true, command: "audit", ...anchorAuditReport(context, { baseCommit, prefixes }) };
  }
  // Plumbing drift (plan §4.4): read-only figures, never a refusal, like
  // --behavior-evidence. Nothing on it blocks a close.
  if (bool(context.flags, "outcomes")) {
    return { ok: true, command: "audit", outcomes_audit: outcomesAudit(context.workspace) };
  }
  const goalIds = bool(context.flags, "all") ? listGoals(context.workspace)
    : explicit && explicit !== true ? [resolveGoal(context, explicit)] : [resolveGoalId(context)];
  const goals = goalIds.map((id) => completionAudit(context, id, bool(context.flags, "ci")));
  return { ok: goals.every((goal) => goal.passed), command: "audit", goals };
});

/**
 * `gdd anchors propose [--path P]...`: candidates for the same two gaps
 * `gdd audit --anchors` reports -- unclassified declarations and unanchored
 * behaviors -- scored by `lib/anchors.mjs`'s `scoreDeclarationAgainstBehavior`
 * (see the doc comment above it there for the exact rule). Read-only and
 * writes nothing anywhere; a proposal is only a proposal, judged and acted on
 * by an agent, never by this command.
 *
 * In an adopter repository, a file the distribution installs is excluded the
 * same way `anchorAuditReport` excludes it: there is nothing an adopter can
 * do with a proposed anchor into the process-source catalog for a file the
 * next `gdd install` overwrites anyway. `process_source` proposes over its
 * own tree unchanged.
 */
// governs: B-d9fd1ddf, B-154c1b4f, B-f73707b0
define("anchors propose", (context) => {
  const prefixes = normalizePathPrefixes(many(context.flags, "path"));
  const isAdopter = repoKind(context.workspace).kind !== "process_source";
  const tracked = listTrackedFiles(context.workspace, prefixes);
  const files = isAdopter ? tracked.filter((path) => !isDistributionPath(path, context.processRoot)) : tracked;
  const { splits } = splitRepoJsTsFiles(context.workspace, files);
  const behaviors = readableBehaviors(context.workspace).records.filter((behavior) => behavior.status === "active");
  // In a test file only a test case is proposed for, and only `verifies:`;
  // a helper is proposed nothing (plan §7).
  const isTest = testFileMatcher(context);
  const unclassified = proposeForUnclassified(splits, behaviors, isTest);
  const unanchored = proposeForUnanchored(context.workspace, behaviors, isTest)
    .filter((row) => pathUnderPrefixes(row.path, prefixes))
    .filter((row) => !(isAdopter && isDistributionPath(row.path, context.processRoot)));
  return { ok: true, command: "anchors propose", unclassified, unanchored };
});

/** The active goal's base commit, or null when reuse is being asked outside a goal. */
// governs: B-98fdb2ff
function reuseProposalBaseCommit(context) {
  const contextFile = join(context.workspace, ".gdd/context.json");
  if (!existsSync(contextFile)) return currentHead(context.workspace) || null;
  const activeGoal = readJson(contextFile).active_goal;
  if (!activeGoal) return currentHead(context.workspace) || null;
  const goalFile = paths.goal(context.workspace, activeGoal);
  if (!existsSync(goalFile)) return currentHead(context.workspace) || null;
  return readJson(goalFile).base_commit || currentHead(context.workspace) || null;
}

/** Declarations newly present after `baseCommit`, including nameless declarations. */
// governs: B-98fdb2ff
function reuseProposalNewDeclarations(context, baseCommit, pathsToCompare) {
  const rows = [];
  for (const path of pathsToCompare) {
    const { before, after } = splitsAtBaseAndHead(context, baseCommit, path);
    if (!before || !after) continue;
    const namedBefore = new Set(before.declarations.map((decl) => decl.name).filter(Boolean));
    const namelessBefore = new Map();
    for (const decl of before.declarations) {
      if (decl.name !== null) continue;
      const text = decl.text.replace(/\s+$/, "");
      namelessBefore.set(text, (namelessBefore.get(text) || 0) + 1);
    }
    for (const declaration of after.declarations) {
      if (declaration.name !== null) {
        if (!namedBefore.has(declaration.name)) rows.push({ path, declaration });
        continue;
      }
      const text = declaration.text.replace(/\s+$/, "");
      const remaining = namelessBefore.get(text) || 0;
      if (remaining) namelessBefore.set(text, remaining - 1);
      else rows.push({ path, declaration });
    }
  }
  return rows;
}

/** A compact text projection of the same proposal rows returned in JSON. */
// governs: B-98fdb2ff
function renderReuseCandidates(candidates, indent = "") {
  if (!candidates.length) return `${indent}(none)`;
  return candidates.map((candidate) => `${indent}- ${JSON.stringify(candidate)}`).join("\n");
}

/** The human-readable view is a direct rendering of the JSON proposal, not another query. */
// governs: B-98fdb2ff
function renderReuseProposal(result) {
  if (Object.hasOwn(result, "query")) return [`query: ${JSON.stringify(result.query)}`, "candidates:", renderReuseCandidates(result.candidates)].join("\n");
  if (!result.declarations.length) return "declarations:\n(none)";
  return ["declarations:", ...result.declarations.flatMap((entry) => [
    `- ${JSON.stringify({ path: entry.path, line: entry.line, kind: entry.kind, name: entry.name })}`,
    "  candidates:",
    renderReuseCandidates(entry.candidates, "  "),
  ])].join("\n");
}

/**
 * `gdd reuse propose --for <text>` shows reusable declarations before a
 * producer writes; governing behavior statements remain ranking input through
 * their anchored declarations. `--diff` runs the same ranker against each new
 * declaration since the active goal's base (or HEAD outside a goal). It is
 * advisory only: both modes read the working tree and write no state.
 */
// governs: B-98fdb2ff
define("reuse propose", (context) => {
  const hasFor = context.flags.has("for");
  const hasDiff = context.flags.has("diff");
  if (!hasFor && !hasDiff) fail("missing_required", "reuse propose needs exactly one of --for <text> or --diff");
  if (hasFor && hasDiff) fail("invalid_value", "reuse propose accepts exactly one of --for <text> or --diff");
  if (hasDiff && one(context.flags, "diff") !== true) fail("invalid_value", "--diff does not take a value", { flag: "diff" });
  const queries = hasFor ? many(context.flags, "for") : [];
  if (hasFor && !queries.length) fail("missing_argument", "--for needs proposal text", { flag: "--for" });
  const files = listTrackedOrUnignoredFiles(context.workspace, [".gdd-controller"]);
  const { splits } = splitRepoJsTsFiles(context.workspace, files);
  const declarations = [...splits.entries()].flatMap(([path, split]) => split.declarations.map((declaration) => ({ path, declaration })));
  const behaviors = readableBehaviors(context.workspace).records.filter((behavior) => behavior.status === "active");
  if (hasFor) {
    const proposals = queries.map((query) => ({ query, candidates: rankReuseCandidates(query, { declarations, behaviors }) }));
    const result = proposals.length === 1
      ? { ok: true, command: "reuse propose", ...proposals[0] }
      : { ok: true, command: "reuse propose", queries: proposals };
    const render = proposals.map((proposal) => renderReuseProposal(proposal)).join("\n\n");
    return { ...result, render };
  }
  const baseCommit = reuseProposalBaseCommit(context);
  const fresh = reuseProposalNewDeclarations(context, baseCommit, [...splits.keys()]);
  const result = {
    ok: true, command: "reuse propose",
    declarations: fresh.map(({ path, declaration }) => {
      const name = declaration.name === null ? "(nameless)" : declaration.name;
      const key = `declaration:${path}:${String(declaration.start_line).padStart(9, "0")}:${name}`;
      return {
        path, line: declaration.start_line, kind: declaration.kind, name,
        candidates: rankReuseCandidates(declaration.text, { declarations, behaviors, exclude: new Set([key]) }),
      };
    }),
  };
  return { ...result, render: renderReuseProposal(result) };
});

// governs: B-5155e31c
define("dashboard", (context) => {
  const explicit = one(context.flags, "goal");
  const goalId = explicit && explicit !== true ? resolveGoal(context, explicit) : null;
  const held = goalReleases(context.workspace);
  // governs: B-5155e31c
  const withRelease = goal => ({ ...goal, release: held.get(goal.id) ?? null });
  const peels = dashboardPeels(context.workspace, { goalId }).map(peel => peel.kind === "goal" ? withRelease(peel) : {
    ...peel,
    ...(peel.plans ? { plans: peel.plans.map(plan => ({ ...plan, goals: plan.goals.map(withRelease) })) } : {}),
    goals: peel.goals.map(withRelease),
  });
  return { ok: true, command: "dashboard", peels };
});

// governs: none
define("fingerprint", (context) => {
  const goalId = resolveGoalId(context);
  const subjectId = required(context.flags, "subject");
  const graph = readJson(paths.graph(context.workspace, goalId));
  const subject = (graph.nodes || []).find((node) => node.id === subjectId);
  if (!subject) fail("unknown_node", `no such node: ${subjectId}`, { node_id: subjectId });
  return { ok: true, command: "fingerprint", goal_id: goalId, node_id: subjectId, fingerprint: fingerprint(subject.attributes || {}) };
});

/**
 * Which kind of repository this is. One that builds the process carries
 * `.gdd-source.json` at its root; an install carries nothing, so absence is an
 * answer rather than an error.
 *
 * The check is inverted deliberately. An adopter declares nothing, so a
 * workspace that has never heard of the marker still reads as an install and
 * still gets the protective behaviour. A marker that cannot be read decides
 * nothing either: treating a typo as "this repo builds the process" would
 * silently disable that protection, which is the one outcome worth avoiding.
 */
// governs: B-2e7ab8a8, B-7d4981eb, B-68a11cfa
define("repo", (context) => ({ ok: true, command: "repo", ...repoKind(context.workspace) }));

/**
 * Reads other GDD workspaces on this machine and reports what their records
 * show, as shapes and counts. Writes nothing anywhere, never executes a
 * surveyed workspace's controller, and never carries a title, need, outcome,
 * behaviour statement, finding summary or resolution out of one — see
 * lib/survey.mjs for the boundary this holds and why.
 *
 * `context.workspace` is deliberately unused: `makeContext` resolves it from
 * the *last* `--workspace` flag, which here names one of the workspaces being
 * surveyed rather than this repository's own. The survey needs no local
 * `.gdd` and no active goal, so nothing below reads `context.workspace`.
 */
// governs: B-480872f6, B-622eaf46
define("survey", (context) => {
  const given = many(context.flags, "workspace");
  if (!given.length) fail("missing_argument", "--workspace is required at least once", { flag: "workspace" });
  const seen = new Set();
  const requested = [];
  let duplicatesIgnored = 0;
  for (const path of given) {
    // Realpath, not the resolved string: on this filesystem `/tmp` and
    // `/private/tmp` are one directory, and comparing strings let the same
    // workspace be read twice and summed twice into the portfolio.
    const key = dedupeKey(path);
    if (seen.has(key)) { duplicatesIgnored += 1; continue; }
    seen.add(key);
    requested.push(path);
  }
  const workspaces = requested.map((path) => surveyWorkspace(path));
  const read = workspaces.filter((entry) => entry.readable).length;
  const unreadableCount = workspaces.length - read;
  if (read === 0) {
    fail("nothing_surveyed", `no workspace could be read: ${workspaces.length} given, 0 readable`, {
      requested: workspaces.length, read: 0,
      unreadable: workspaces.map((entry) => ({ given: entry.given, path: entry.path, reason: entry.reason, detail: entry.detail })),
    });
  }
  const portfolio = aggregate(workspaces);
  const result = {
    ok: true, command: "survey",
    surveyed_at: context.now,
    surveyor_fingerprint: (fingerprintController(context.processRoot)?.fingerprint ?? fingerprint(readFileSync(fileURLToPath(import.meta.url)))).slice(0, 16),
    requested: workspaces.length, read, unreadable: unreadableCount,
    ...(duplicatesIgnored ? { duplicates_ignored: duplicatesIgnored } : {}),
    version_dependent_readings: [...VERSION_DEPENDENT],
    workspaces,
    portfolio,
  };
  return { ...result, render: renderSurvey(result) };
});

// governs: B-64917d8c, B-879bc4d8
define("goals", (context) => {
  const ideaGiven = one(context.flags, "idea");
  const includeHistory = bool(context.flags, "history");
  let ids = listGoals(context.workspace);
  let absent = [];
  if (ideaGiven && ideaGiven !== true) {
    const ideaId = resolveIdea(context, ideaGiven);
    const { idea } = readIdea(context.workspace, ideaId);
    const wanted = idea.goal_ids || idea.promoted_goal_ids || [];
    ids = wanted.filter((id) => existsSync(paths.goal(context.workspace, id)));
    absent = wanted.filter((id) => !existsSync(paths.goal(context.workspace, id)));
  }
  const supersededBy = new Map();
  for (const id of listGoals(context.workspace)) {
    for (const replaced of readJson(paths.goal(context.workspace, id)).supersedes || []) {
      supersededBy.set(replaced, [...(supersededBy.get(replaced) || []), id]);
    }
  }
  const held = goalReleases(context.workspace);
  const goals = ids.map((id) => {
    const goal = readJson(paths.goal(context.workspace, id));
    const openFindings = findingsForGoal(context.workspace, id).filter((finding) => !FINDING_CLOSED.includes(finding.status)).length;
    return {
      id, title: goal.title, status: goal.status, risk: goal.risk.level,
      origin: goal.origin || null, retires: goal.retires || [], release: held.get(id) ?? null,
      ...(goal.status === "satisfied" && held.has(id) ? { release_status: releaseLifecycleStatus(readJson(paths.release(context.workspace, held.get(id)))) } : {}),
      // The row a person has to act on. `satisfied` is terminal to the loop and
      // not to them: the evidence matched the criteria and nobody has said yet
      // whether the outcome is wanted.
      ...(goal.status === "satisfied" ? { awaiting_judgement: true } : {}),
      // Omitted rather than printed as zero, so existing output is unchanged
      // wherever there is nothing to say.
      ...(openFindings ? { open_findings: openFindings } : {}),
      ...(goal.supersedes ? { supersedes: goal.supersedes } : {}),
      /**
       * Computed rather than stored. A refused goal is terminal and immutable,
       * so the goal it was replaced by cannot be written onto it — but the link
       * has to be readable from both ends or a refused attempt and its retry are
       * two goals with similar names and no way to tell which came first.
       */
      ...(supersededBy.get(id)?.length ? { superseded_by: supersededBy.get(id) } : {}),
    };
  /**
   * `satisfied` is listed by default even though it is in `GOAL_TERMINAL`.
   * Terminal means the loop has nothing left to do, not that the work is
   * finished — a satisfied goal is waiting on a person, and leaving it out of
   * the default listing is what let thirteen of them accumulate unseen. The
   * rest of `GOAL_TERMINAL` really is done and stays behind `--history`.
   */
  }).filter((row) => includeHistory || !GOAL_TERMINAL.includes(row.status) || row.status === "satisfied");
  return {
    ok: true,
    command: "goals",
    idea: ideaGiven && ideaGiven !== true ? resolveIdea(context, ideaGiven) : undefined,
    goals,
    ...(absent.length ? { not_in_this_checkout: absent } : {}),
    ...historyEcho(context.flags),
  };
});

/**
 * A report period, `[since, until)`: each end through the close-attempts
 * parser, `--until` defaulting to the command's now. An `--until` earlier
 * than `--since` refuses `invalid_value` naming both; an equal pair is an
 * empty window, not an error.
 */
// governs: B-d172dac9
function reportWindow(context, since, until) {
  const untilText = until ?? context.now;
  const sinceMs = instantFlag("since", since);
  const untilMs = until === null ? readTimestamp(context.now) : instantFlag("until", until);
  if (untilMs < sinceMs) fail("invalid_value", `--until ${untilText} is earlier than --since ${since}`, { flags: ["since", "until"], since, until: untilText });
  return { since, until: untilText, sinceMs, untilMs };
}

/**
 * The goals a report covers and how its files are named. One subject, given
 * exactly once: --goal names one goal, --release the release's goals in its
 * order, --since the goals a period selects (`selectPeriodGoals`), with the
 * window it covers. --until and --all-events need --since;
 * --out and --force need files, so neither goes with --stdout. Every other
 * combination refuses `invalid_value` naming the flags.
 */
// governs: B-d172dac9, B-a7d64cb9
function reportSubject(context) {
  const given = { goal: optionalValue(context.flags, "goal"), release: optionalValue(context.flags, "release"), since: optionalValue(context.flags, "since") };
  const until = optionalValue(context.flags, "until");
  const subjects = Object.keys(given).filter((name) => given[name] !== null);
  if (subjects.length !== 1) fail("invalid_value", "report takes exactly one of --goal, --release or --since", { flags: ["goal", "release", "since"], given: subjects });
  if (given.since === null && (until !== null || context.flags.has("all-events"))) {
    fail("invalid_value", "--until and --all-events go only with --since", { flags: ["until", "all-events", "since"] });
  }
  if (bool(context.flags, "stdout") && (context.flags.has("out") || context.flags.has("force"))) {
    fail("invalid_value", "--stdout writes no file, so --out and --force do not go with it", { flags: ["stdout", "out", "force"] });
  }
  if (given.since !== null) {
    const window = { ...reportWindow(context, given.since, until), allEvents: bool(context.flags, "all-events") };
    const id = `${reportStemInstant(window.since, window.sinceMs)}--${reportStemInstant(window.until, window.untilMs)}`;
    return { subject: { kind: "period", id }, goalIds: selectPeriodGoals(context.workspace, window), stem: `report-${id}`, window };
  }
  if (given.release !== null) {
    const releaseId = resolveRelease(context, given.release);
    const goalIds = readJson(paths.release(context.workspace, releaseId)).goal_ids || [];
    return { subject: { kind: "release", id: releaseId }, goalIds, stem: `report-${releaseId}`, window: null };
  }
  const goalId = resolveGoal(context, given.goal);
  return { subject: { kind: "goal", id: goalId }, goalIds: [goalId], stem: `report-${goalId}`, window: null };
}

/** A window end in a period report's file stem: a date as given, otherwise the compact UTC instant `YYYYMMDDTHHMMSSZ`. */
// governs: B-a7d64cb9
const reportStemInstant = (text, ms) => (/^\d{4}-\d{2}-\d{2}$/.test(text) ? text : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, ""));

/**
 * One Markdown report, nine section CSV files and metrics.csv for a goal,
 * built only from committed records, written to the current directory or
 * --out; the metrics count every goal directory (`reportMetrics`). Read-only for
 * .gdd: it appends no event, writes no usage record, never records session
 * files and never reads .gdd/sessions/events.jsonl. An existing target file
 * refuses `report_exists` naming every one unless --force; --stdout prints
 * the Markdown and writes nothing; --dry-run returns the files and row counts.
 */
// governs: B-634468c7, B-d172dac9, B-a7d64cb9, B-7a0a7689
define("report", (context) => {
  const { subject, goalIds, stem, window } = reportSubject(context);
  const stdout = bool(context.flags, "stdout");
  const outFlag = optionalValue(context.flags, "out");
  const dir = resolve(process.cwd(), outFlag ?? ".");
  if (existsSync(dir) && !statSync(dir).isDirectory()) fail("invalid_value", `--out must name a directory: ${outFlag}`, { flag: "out", value: outFlag });
  const prices = readPrices(context.processRoot, context.workspace);
  const behaviors = readBehaviorCatalog(context.workspace);
  const outcomes = readOutcomeCatalog(context.workspace);
  const releases = readReleaseCatalog(context.workspace);
  const attempts = readCloseAttempts(context.workspace);
  const usage = readUsageRecords(context.processRoot, context.workspace, goalIds.map((id) => ({ kind: "goal", id })));
  let origins = null;
  const goalOrigins = () => {
    origins ??= listGoals(context.workspace).map((id) => originSubjects(readJson(paths.goal(context.workspace, id))));
    return origins;
  };
  const allRows = goalIds.map((goalId) => collectGoal({
    ...readGoalRecords(context.workspace, goalId), processRoot: context.processRoot, behaviors, outcomes, releases: releases.releases,
    closeAttempts: attempts.records.filter((record) => record.goal_id === goalId),
    usage: usage.records.filter((record) => record.subject.id === goalId), prices: prices.entries, window,
  }));
  const collected = window ? withinWindow(allRows, window) : allRows;
  const costRows = goalIds.map((goalId) => costRow(goalCostSheet(context, goalId, prices, goalOrigins, { oversight: false })));
  const coverage = reportCoverage(collected, {
    closeAttemptsUnreadable: attempts.unreadable, usageUnreadable: usage.unreadable,
    catalogUnreadable: { behaviors: behaviors.unreadable, outcomes: outcomes.unreadable, releases: releases.unreadable }, window,
  });
  let head = null;
  try { head = currentHead(context.workspace) || null; } catch { head = null; }
  const population = readMetricGoals(context.workspace);
  const metrics = reportMetrics({
    goals: population.goals, unreadable: population.unreadable, closeAttempts: attempts.records, closeAttemptsUnreadable: attempts.unreadable,
    commits: readWorkspaceCommits(context.workspace), window, now: context.now, head, selected: goalIds,
    subjectGoal: subject.kind === "goal" ? { id: subject.id, title: collected[0].summary.text } : null,
    countedFails: (events, nodes) => {
      const decisions = nodes.filter((node) => node.type === "decision");
      const subjects = new Set(events.filter((event) => event.type === "certification.answered").map((event) => event.payload?.subject_id));
      return [...subjects].reduce((sum, subjectId) => sum + countedFailRounds(answeredRounds(events, subjectId), decisions, subjectId), 0);
    },
  });
  coverage.push(metrics.coverage);
  const title = subject.kind === "goal" ? `${collected[0].summary.text} (${subject.id})` : subject.id;
  const shownWindow = window && { since: window.since, until: window.until, all_events: window.allEvents };
  const markdown = renderReport({ title, subject, window: shownWindow, now: context.now, head, collected, coverage, costRows, metrics });
  const summary = { ok: true, command: "report", subject, window: shownWindow, goals: goalIds, coverage };
  if (stdout) return { ...summary, files: [], render: markdown };
  const csvs = reportCsvs(collected);
  const names = reportFileNames(stem);
  const contents = [markdown, ...REPORT_SECTIONS.map((section) => csvs[section]), csvText(REPORT_COLUMNS.metrics, metrics.rows)];
  const files = names.map((name, index) => ({ path: join(dir, name),
    rows: index === 0 ? null : index > REPORT_SECTIONS.length ? metrics.rows.length : sectionRows(collected, REPORT_SECTIONS[index - 1]) }));
  const existing = files.map((file) => file.path).filter((path) => existsSync(path));
  if (existing.length && !bool(context.flags, "force")) {
    fail("report_exists", `${existing.length} report file${existing.length === 1 ? "" : "s"} already exist; pass --force to replace them or --out to write elsewhere`, { files: existing });
  }
  if (!context.dryRun) files.forEach((file, index) => writeTextAtomic(file.path, contents[index]));
  return { ...summary, ...(context.dryRun ? { dry_run: true } : {}), files };
});

/**
 * The last time `goalId` actually transitioned into `satisfied`, read from
 * its own event log rather than `goal.updated_at` (see the `defectClaims`
 * docstring below for why `updated_at` cannot be trusted for this).
 * `goal.accepted` is deliberately not searched: accepting is a sign-off on
 * work already resolved, not a new resolution, and using its timestamp
 * would repeat the same bug one step later, since `goal accept` bumps
 * `updated_at` to its own time too. Returns `{ timestamp, unreadable }`.
 * `timestamp` falls back to `fallback` (the caller's `goal.updated_at`)
 * when the log is readable but has no `goal.satisfied` event at all (a
 * snapshot written directly rather than through the command surface) —
 * that is a known, ordinary case, not an error. `unreadable` is true only
 * when the event log itself could not be read (the file is missing, or a
 * line in it fails to parse); the caller must treat that goal as unknown
 * rather than silently trusting `fallback`, or it reopens the same
 * staleness bug this function exists to close, one layer down (FIND-0007).
 */
// governs: B-085b2d46, B-ee9a918c
function lastSatisfiedAt(workspace, goalId, fallback) {
  const { events, errors } = loadEvents(paths.goalEvents(workspace, goalId));
  if (errors.length) return { timestamp: fallback, unreadable: true };
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].type === "goal.satisfied") return { timestamp: events[index].timestamp, unreadable: false };
  }
  return { timestamp: fallback, unreadable: false };
}

/**
 * Which plans and goals already claim a defect, and which findings were
 * carried to it — the join `bugs` needs to tell a claimed defect from an
 * unclaimed one, computed fresh rather than stored anywhere. A goal claims a
 * behavior through `resolves` *or* `origin.defect_behavior_id`: a
 * `--from-plan` goal writes no origin defect field at all, and a legacy
 * `--from-defect` snapshot predating `resolves` has only the origin field, so
 * checking just one of the two silently drops the other's goals.
 *
 * A Dropped plan's `> Resolves:` callout and a `cancelled`/`migrated` goal's
 * `resolves`/`origin.defect_behavior_id` are excluded before either loop
 * below counts them at all: both are dead claimants, not live ones, matching
 * `goalsCarryingTo`'s own skip of the same two goal statuses inside its own
 * body (`lib/audit.mjs`). A `Parked` plan and a `paused` goal are not
 * excluded — parking and pausing are not abandonment. A plan whose `status`
 * is `PLAN_TERMINAL` (`Converted` or `Closed`) is excluded the same way as a
 * Dropped one: the document itself is no longer a live claim in its own
 * right once the goal(s) it produced are what actually matter, and the goal
 * loop below already checks those independently.
 *
 * A `satisfied` or `accepted` goal is terminal, so its claim is a historical
 * fact rather than a forward-looking promise, and that fact can go stale:
 * if the same behavior's defect was cleared once (by that goal) and a new,
 * unrelated defect was reported against it later, the goal's own moment of
 * resolution predates the new defect's `at` and its claim belongs to an
 * earlier, already-resolved episode. That moment is the timestamp of the
 * goal's own last `goal.satisfied` event (`lastSatisfiedAt` above), read
 * from its event log — *not* `updated_at`, which `GoalTx.commit` (line
 * ~383) bumps on every later write to the goal (a `goal accept`, a finding
 * filed against it, an amendment) whether or not the status itself changes,
 * so it keeps advancing long after the actual resolution and would quietly
 * revive a stale claim the moment anything else touched the goal.
 * `updated_at` is used only as a fallback when the log is readable but has
 * no `goal.satisfied` event at all (a snapshot written directly rather than
 * through the command surface). Such a goal is excluded from
 * `claimed_by_goals` for the *current* defect unless that moment is at or
 * after `defectAt`, judged on the instants the two timestamps name
 * (`compareInstants`, lib/timestamp.mjs) rather than on their text: both
 * fields admit any RFC 3339 offset and fractional seconds, and
 * "2026-10-06T10:00:00-04:00" (14:00Z) sorts before "2026-10-06T13:30:00Z"
 * as a string though it is the later moment (B-ee9a918c). When either one
 * does not parse, the order is unknown, so the goal joins `unreadable_goals`
 * the same way a goal whose event log cannot be read does, rather than being
 * guessed into or out of the count. An `active`/`paused`/`blocked` goal gets no such check —
 * its claim is checked live at its own eventual close, whenever that is, so
 * staleness cannot accumulate on it the way it can on a goal that already
 * finished.
 *
 * A plan or a goal that cannot be read is not a plan or a goal known to
 * claim nothing — the same reasoning `goalsCarryingTo`'s own unreadable list
 * already rests on, and its callers already refuse rather than guess for
 * exactly that reason. Dropping an unreadable file from the count here would
 * be worse than either of the two existing precedents: `plans` still reports
 * the file (as `error`) and `goalsCarryingTo` still reports the goal (as
 * `unreadable`); this function's entire job is to say whether a defect is
 * spoken for, so silently reading past a file that might say yes would
 * report `claimed: false` for a defect a person already has a plan or a
 * goal open for. The same holds for a goal whose `goal.json` parses fine
 * but whose own event log does not: `lastSatisfiedAt` reports that goal as
 * `unreadable` rather than silently trusting `updated_at`, and it joins
 * `unreadable_goals` exactly as a goal whose `goal.json` itself would not
 * parse does. `claimed` is therefore tri-state: `true` once anything
 * confirms it, `null` when nothing confirms it but something could not be
 * read, and only `false` once every plan and every goal has actually been
 * read and none of them claim it.
 */
// governs: B-64cbf58a, B-b61a38ea, B-ee9a918c, B-f073db3e, B-fc5f9022
function defectClaims(context, behaviorId, defectAt) {
  const root = paths.plansRoot(context.workspace);
  const claimedByPlans = [];
  const unreadablePlans = [];
  for (const file of planFiles(root)) {
    const name = `${PLANS_DIR}/${file}`;
    try {
      const parsed = parsePlan(readPlan(root, file));
      // A Dropped plan is a dead claimant -- its own Resolves callout no
      // longer means anyone is working the defect. Parked is not dropped:
      // it stops further peeling but keeps the plan's existing claims, the
      // same way a paused goal below keeps its claim. A Converted or Closed
      // plan (PLAN_TERMINAL) is dead the same way -- the goal(s) it produced
      // are what actually matter now, and the goal loop below already checks
      // those independently.
      const deadPlan = parsed.disposition === "Dropped" || PLAN_TERMINAL.includes(parsed.status);
      if (!deadPlan && parsed.resolves.includes(behaviorId)) claimedByPlans.push(name);
    } catch (error) {
      /**
       * `not_a_plan` means the file opened fine and definitively is not a
       * plan document -- it has no `> Resolves:` line because it is not the
       * kind of file that has one, the same way `plans` reports it as
       * `not_a_plan` and moves on, and the way `idea park`/`discard`/`reopen`
       * (B-5f38df88) pass over an unrelated stray `.md` in silence. That is
       * known, not uncertain, and must not poison every other defect's
       * `claimed` in the workspace. Any other failure -- the file could not
       * be opened at all, or a genuine plan document is malformed some other
       * way parsePlan cannot even get past the title line to say -- really
       * might claim this behaviour and cannot be ruled out.
       */
      if (error.code !== "not_a_plan") unreadablePlans.push(name);
    }
  }
  const claimedByGoals = [];
  const unreadableGoals = [];
  for (const goalId of listGoals(context.workspace)) {
    let goal;
    try {
      goal = readJson(paths.goal(context.workspace, goalId));
    } catch {
      unreadableGoals.push(goalId);
      continue;
    }
    // Same two statuses goalsCarryingTo (lib/audit.mjs) skips inside its own
    // loop, for the same reason: a cancelled or migrated goal's resolves is a
    // dead claimant, not a live one. The skip lives in that function's own
    // body, not here -- this function only calls it, a few lines below, for
    // the carried-findings half of the same join. A paused goal is not
    // skipped -- pausing is not abandonment.
    if (goal.status === "cancelled" || goal.status === "migrated") continue;
    if (!(goal.resolves || []).includes(behaviorId) && goal.origin?.defect_behavior_id !== behaviorId) continue;
    // A satisfied or accepted goal's claim is a historical fact, not a
    // forward-looking promise, and can go stale (see the function
    // docstring). An active/paused/blocked goal needs no such check.
    if (["satisfied", "accepted"].includes(goal.status)) {
      const { timestamp, unreadable } = lastSatisfiedAt(context.workspace, goalId, goal.updated_at);
      // The goal's own event log could not be read: the currency check
      // cannot be answered either way, so this goal is unknown rather than
      // silently trusted on `updated_at` (see the function docstring).
      if (unreadable) { unreadableGoals.push(goalId); continue; }
      // Instants, not text (B-ee9a918c): a null order means one of the two
      // does not parse, and the check cannot be answered either way.
      const order = compareInstants(timestamp, defectAt);
      if (order === null) { unreadableGoals.push(goalId); continue; }
      if (order < 0) continue;
    }
    claimedByGoals.push(goalId);
  }
  const { sources, unreadable: unreadableCarrying } = goalsCarryingTo(context.workspace, behaviorId);
  const carriedFindings = sources.flatMap(({ goal_id, finding_ids }) => finding_ids.map((finding_id) => ({ finding_id, goal_id })));
  const allUnreadableGoals = [...new Set([...unreadableGoals, ...unreadableCarrying])].sort();
  const known = Boolean(claimedByPlans.length || claimedByGoals.length);
  const uncertain = Boolean(unreadablePlans.length || allUnreadableGoals.length);
  return {
    claimed_by_plans: claimedByPlans,
    claimed_by_goals: claimedByGoals,
    claimed: known ? true : (uncertain ? null : false),
    carried_findings: carriedFindings,
    ...(unreadablePlans.length ? { unreadable_plans: unreadablePlans } : {}),
    ...(allUnreadableGoals.length ? { unreadable_goals: allUnreadableGoals } : {}),
  };
}

/**
 * A finding already lives inside the goal it was raised against; nothing new is
 * stored here. This is the read-only view across every goal at once, since a
 * finding is otherwise only visible from inside the one goal that holds it.
 */
/**
 * Two channels, one view. A finding is scoped to the goal it blocks; a defect is
 * filed against the behavior it falsifies and belongs to no goal at all. A
 * workspace with no goals can still have bugs, so the defect list is not scoped
 * by `--goal` and is reported whether or not any goal exists.
 */
// governs: B-800256c0, B-aedf3af2
// governs: B-84b24d4a
// governs: B-11c2cd37, B-0a21398b, B-1444ed97, B-b4b3b0ac, B-716f8768
define("bugs", (context) => {
  const explicit = one(context.flags, "goal");
  const goalIds = explicit && explicit !== true ? [resolveGoal(context, explicit)] : listGoals(context.workspace);
  /**
   * The findings nobody can reach through the ordinary loop, because the goal
   * that owns them is finished. `next` only ever names an action for a live
   * goal, so a pending finding on a terminal one is invisible to the loop --
   * carrying it, waiving it, or resolving it all still work; this is what
   * tells a person there is something to disposition in the first place.
   */
  if (bool(context.flags, "stranded")) {
    const stranded = goalIds
      .map((id) => ({ id, goal: readJson(paths.goal(context.workspace, id)) }))
      .filter(({ goal }) => GOAL_TERMINAL.includes(goal.status))
      .flatMap(({ id, goal }) => findingsForGoal(context.workspace, id)
        .filter((finding) => !FINDING_CLOSED.includes(finding.status))
        .map(({ carried_to, ...finding }) => ({ ...finding, goal_status: goal.status, ...(carried_to ? { carried_to } : {}) })))
      .sort((a, b) => Number(b.blocking) - Number(a.blocking)
        || a.goal_id.localeCompare(b.goal_id) || a.id.localeCompare(b.id));
    return { ok: true, command: "bugs", stranded: true, findings: stranded };
  }
  const findings = sortFindings(goalIds.flatMap((id) => findingsForGoal(context.workspace, id)));
  // The portfolio view of open bugs is a projection like the rest: a record
  // that will not parse is one line of this report, not the end of it.
  const catalog = readableBehaviors(context.workspace);
  const defects = catalog.records
    .filter((record) => record.defect)
    .map((record) => ({
      behavior_id: record.id,
      statement: record.statement,
      applies_to: record.applies_to,
      established_by: record.source?.goal_id || null,
      ...defectClaims(context, record.id, record.defect.at),
      ...record.defect,
    }))
    // Newest first by the instant each defect.at names, not its text
    // (B-ee9a918c), the same order conflicts below already use.
    .sort((a, b) => compareTimestamps(b.at, a.at) || a.behavior_id.localeCompare(b.behavior_id));
  const unreadable = catalog.unreadable
    .map((behaviorId) => behaviorReadFailure(context.workspace, behaviorId))
    .filter(Boolean)
    // A file whose name is not a behavior id has no id to look a failure up
    // by, so `readableBehaviors` hands its row back finished already.
    .concat(catalog.misnamed);
  // One row per open conflict pair, newest first (S9): a conflict is a
  // property of two records, so the pair is listed once, not once per side.
  const conflicts = openConflictPairs(catalog.records);
  return {
    ok: true, command: "bugs", findings, defects, conflicts,
    behavior_regressions: behaviorRegressionCount(findings),
    structural_debt: structuralDebtCount(findings),
    stale_behaviors: staleBehaviors(context.workspace),
    ...(unreadable.length ? { unreadable_behaviors: unreadable } : {}),
  };
});

/**
 * How often a documented, active behavior failed to prevent the change that
 * broke it — the number the behavior catalog is measured by. Open findings
 * only: a resolved regression was already paid for, and counting it forever
 * would make the figure a running total instead of a backlog.
 *
 * `by_behavior` is what turns the count into something actionable: one
 * behavior appearing repeatedly is a different problem from ten behaviors
 * appearing once.
 */
// governs: B-84b24d4a
function behaviorRegressionCount(findings) {
  const open = findings.filter((finding) =>
    finding.classification === "behavior_regression" && !FINDING_CLOSED.includes(finding.status));
  const perBehavior = new Map();
  for (const finding of open) {
    const id = finding.behavior_id || null;
    perBehavior.set(id, [...(perBehavior.get(id) || []), finding.id]);
  }
  return {
    open: open.length,
    by_behavior: [...perBehavior.entries()]
      .map(([behavior_id, findingIds]) => ({ behavior_id, open: findingIds.length, findings: findingIds }))
      .sort((a, b) => b.open - a.open || String(a.behavior_id).localeCompare(String(b.behavior_id))),
  };
}

/**
 * How much structural debt is open, and how much of it blocks: the number the
 * stream's constitutional principle is measured by. Open findings only, for
 * the same reason as `behaviorRegressionCount` -- a backlog, not a lifetime
 * total. `blocking` counts the debt some goal introduced (the controller
 * computed that at `finding add`); `by_goal` is what makes the trend
 * actionable, one goal repeatedly adding beside what existed being a
 * different problem from ten goals each touching old debt once.
 */
// governs: B-1444ed97
function structuralDebtCount(findings) {
  const open = findings.filter((finding) =>
    finding.classification === "structural_debt" && !FINDING_CLOSED.includes(finding.status));
  const perGoal = new Map();
  for (const finding of open) {
    perGoal.set(finding.goal_id, [...(perGoal.get(finding.goal_id) || []), finding]);
  }
  return {
    open: open.length,
    blocking: open.filter((finding) => finding.blocking).length,
    by_goal: [...perGoal.entries()]
      .map(([goal_id, rows]) => ({
        goal_id, open: rows.length, blocking: rows.filter((row) => row.blocking).length, findings: rows.map((row) => row.id),
      }))
      .sort((a, b) => b.blocking - a.blocking || b.open - a.open || a.goal_id.localeCompare(b.goal_id)),
  };
}
