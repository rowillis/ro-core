// Process designer: Rodney Willis
// Certification and operating-envelope commands (`envelope show`, `envelope set`,
// `certify configure`, `certify trial`, `certify brief`, `certify receipt`, `certify run`).
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  ControllerError, appendEventLine, existsSync, fail, fingerprint, loadEvents,
  paths, readJson, writeJsonAtomic,
} from "../lib/core.mjs";
import { changedDeclarations, changedJsTsSplits, baseSplitOf, testFileMatcher } from "../lib/anchors.mjs";
import { listGoals, readableBehaviors, requiredRepairs, reviewerExhaustionBasis, reviewerExhaustionPath } from "../lib/audit.mjs";
import { validBehavior } from "../lib/behavior-gates.mjs";
import {
  ANNOUNCED_RUNG, BRIEF_CONTROL_CHARS, BRIEF_DIFF_MAX_CHARS, CERTIFY_DEFAULT_INVOKE,
  CERTIFY_DEFAULT_REVIEWER, CERTIFY_MAX_BUFFER, CERTIFY_RECEIPT_TTL_MS,
  CONTEST_OPTIONS, HISTORY_LINE, ROUND_BUDGETS, ROUND_BUDGET_OPTIONS,
  TRIAL_BASELINES, TRIAL_COHORT_SIZE, WHAT_TO_HUNT, addFindingCheckRows, announcedRungText,
  answeredRounds, answeredScopeAndWordingLines, auxiliaryObservations, carriedAmendmentVerdicts,
  certificationReportSkeleton, certificationRound, certificationRoundFor, certificationReviewState,
  certifierLadder, certifyTimeoutMs, certifyReceiptIssue, classifiedDeclarationLines,
  classifyPostBudgetFinding, controllerBlockingClaim, correctionsAsRead, diffSinceLastCertification,
  effectiveGapVerdict, findingClaimLines, findingRefsGuide, generatedFilesChangedLines,
  goalAnsweredBehaviors, goalRoundBudget, goalWording, inputFormsBriefLines, latestAmendmentVerdicts,
  pathsChangedSinceLastCertification, pendingAdjudications, previousRoundLines,
  pruneCertifyReceipts, readCertifyLast, readCertifyReceipts, recordableCertifyReceipt,
  repositoryCertificationPath, requestIgnoreDecisions, requireCurrentCorrection,
  reviewContract, reviewerNotTried, reviewerRung, reviewerTokens, roundBudgetState, roundContext,
  sharedDeclarationGroups, syncCarriedReviewDisposition, unsettledCertificationReview, validateReviewReport, workClaimLines,
} from "../lib/certification-report.mjs";
import {
  SWEEP_WHAT_TO_HUNT, agentDecisionIds, agentDecisionLines, agentDecisionsToBrief, behaviorsWrittenWithNeighbours,
  briefOutcomeLines, briefPlumbingLines, conflictsResolvedByGoal,
  evidenceSinceLines, packSweepBatches, producerClaimLines, renderSweepBatch, renderSweepGroup,
  reuseClaimedLines, sweepFrameLength, sweepGroupCost,
  testsVerifyingNoneLines, unverifiedWaiverLines, writeCertificationRecord, writeReviewerStderr,
} from "../lib/close-gates.mjs";
import { ENVELOPE_SCHEMA, effectiveEnvelope, envelopeBriefSection, envelopeIdFrom, notMetIds, parseEnvelopeEntry, parseGapOwner, repositoryEnvelope, reviewerVerdict } from "../lib/envelope.mjs";
import { literal, literalProse } from "../lib/presentation.mjs";
import { describeRung, readModels, recordedRung, rotationFor } from "../lib/models.mjs";
import { goalOutcomeReport } from "../lib/outcomes.mjs";
import { gitProcessEnv } from "../lib/refstore.mjs";
import { spawnCertifier } from "../lib/run.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { admissionSession, withSessionAction } from "../lib/sessions.mjs";
import { currentHead, sourceChangePaths } from "../lib/staleness.mjs";
import { aggregate } from "../lib/survey.mjs";
import { registryGatePassed } from "../lib/test-registry.mjs";
import { compareInstants, readTimestamp } from "../lib/timestamp.mjs";
import { FINDING_CLOSED, transitionAllowed, transitionsFor } from "../lib/transitions.mjs";
import { controllerReferences, readBytesIfPresent, restoreBytes, unreadableGoals } from "../lib/goal-snapshot.mjs";
import {
  GoalTx, bool, certificationSource, configuredReviewer, define, enforceCloseGatesBeforeCertification,
  enforceFailingBeforeRecorded, envelopeApproval, gatesAtHeadLines, gatesAtHeadWithRefs, humanApproval, many, one,
  optionalValue, readCertificationConfig, recordAnsweredRound,
  recordEffectiveReceipt, requireDispatchDisposition, required, resolveGoal, resolveGoalId,
  reviewCodeState, rewriteAffectedGoalDocuments, syncCertifierAcpSessions, withCarryLock, writeBehavior,
} from "./_runtime.mjs";

/**
 * The repository envelope, and with --goal that goal's delta and the
 * effective envelope its briefs carry. Read-only; never refuses for a missing
 * `.gdd/envelope.json` -- the bundled default applies and `source` says so.
 */
// governs: B-51a3dd7d, B-aaab58b8
define("envelope show", (context) => {
  const base = repositoryEnvelope(context.processRoot, context.workspace);
  const given = one(context.flags, "goal");
  const goal = given && given !== true ? readJson(paths.goal(context.workspace, resolveGoal(context, given))) : null;
  return {
    ok: true, command: "envelope show", source: base.source, entries: base.entries,
    ...(goal ? { goal_id: goal.id, goal_delta: goal.envelope || null } : {}),
    effective: effectiveEnvelope(base, goal?.envelope || null),
  };
});

/**
 * Upserts entries into the repository envelope by id and removes others,
 * starting from the bundled default the first time; writes
 * `.gdd/envelope.json` and appends one `envelope.set` event to
 * `.gdd/envelope.events.jsonl` naming who approved it and the ids added,
 * changed and removed. Every refusal writes nothing.
 */
// governs: B-51a3dd7d, B-4ea7e460
define("envelope set", (context) => {
  const approver = envelopeApproval(context, "changing the repository operating envelope");
  const upserts = many(context.flags, "entry").map((value) => parseEnvelopeEntry(value, "entry"));
  const removes = [...new Set(many(context.flags, "remove").map((value) => envelopeIdFrom(value, "remove")))];
  if (!upserts.length && !removes.length) fail("missing_argument", "--entry 'ENV-id|area|statement' or --remove ENV-id is required at least once", { flag: "entry" });
  const upsertIds = upserts.map((entry) => entry.id);
  const twice = upsertIds.find((id, index) => upsertIds.indexOf(id) !== index);
  if (twice) fail("invalid_value", `--entry names ${twice} more than once`, { entry_id: twice });
  const both = removes.find((id) => upsertIds.includes(id));
  if (both) fail("invalid_value", `${both} is given to both --entry and --remove; supply one`, { entry_id: both });
  const base = repositoryEnvelope(context.processRoot, context.workspace);
  const current = new Map(base.entries.map((entry) => [entry.id, entry]));
  const unknown = removes.find((id) => !current.has(id));
  if (unknown) fail("unknown_entry", `${unknown} is not an entry of the ${base.source} envelope`, { entry_id: unknown, source: base.source });
  const added = [];
  const changed = [];
  for (const entry of upserts) {
    const before = current.get(entry.id);
    if (!before) added.push(entry.id);
    else if (before.area !== entry.area || before.statement !== entry.statement) changed.push(entry.id);
  }
  const replaced = new Map(upserts.map((entry) => [entry.id, entry]));
  const entries = [
    ...base.entries.filter((entry) => !removes.includes(entry.id)).map((entry) => replaced.get(entry.id) || entry),
    ...upserts.filter((entry) => !current.has(entry.id)),
  ];
  if (!entries.length) fail("envelope_empty", "the envelope would hold no entries; certification needs at least one", { removed: removes });
  const envelope = { schema_version: "1.0", entries };
  const errors = validateAgainst(context.processRoot, ENVELOPE_SCHEMA, envelope, "envelope.json");
  if (errors.length) fail("schema_violation", "the resulting envelope would not conform to the schema", { errors });
  const changes = [
    ...(base.source === "bundled-default" ? ["+.gdd/envelope.json (from the bundled default)"] : []),
    ...added.map((id) => `+envelope ${id}`), ...changed.map((id) => `~envelope ${id}`), ...removes.map((id) => `-envelope ${id}`),
  ];
  const eventsPath = paths.envelopeEvents(context.workspace);
  const loaded = existsSync(eventsPath) ? loadEvents(eventsPath) : { events: [], errors: [] };
  if (loaded.errors.length) fail("unreadable_state", "cannot read .gdd/envelope.events.jsonl", { errors: loaded.errors });
  const event = {
    schema_version: "1.0", id: `EVT-${String(loaded.events.length + 1).padStart(6, "0")}`, type: "envelope.set",
    timestamp: context.now, actor: context.actor, approved_by: approver,
    from: base.source, added, changed, removed: removes,
  };
  if (context.dryRun) return { ok: true, command: "envelope set", applied: false, dry_run: true, changes, envelope, event };
  writeJsonAtomic(paths.envelope(context.workspace), envelope);
  appendEventLine(eventsPath, event);
  return { ok: true, command: "envelope set", applied: true, changes, envelope, event };
});

// governs: B-13b5f60a, B-2eade36a, B-661e24d4, B-c32c3ea6, B-9378a64d, B-7fbb3069
define("certify configure", (context) => {
  const invokeRaw = one(context.flags, "invoke");
  const invoke = invokeRaw === null ? CERTIFY_DEFAULT_INVOKE : String(required(context.flags, "invoke"));
  const reviewerRaw = one(context.flags, "reviewer");
  const reviewer = reviewerRaw === null && invokeRaw === null ? CERTIFY_DEFAULT_REVIEWER : String(required(context.flags, "reviewer"));
  if (!invoke.includes("{brief}")) {
    fail("invalid_value", "--invoke must contain {brief}, substituted with the brief file's path at run time", { invoke });
  }
  const timeoutRaw = one(context.flags, "timeout-ms");
  let timeoutMs;
  if (timeoutRaw !== null) {
    // The string itself must look like a positive integer - digits only, no
    // leading zero - not merely coerce to one: Number("5e3"), Number("0x10"),
    // and Number(" 5 ") all produce a valid positive integer despite none of
    // those strings being one, which would make the refusal message below
    // describe a check this line was not actually performing.
    if (timeoutRaw === true || !/^[1-9]\d*$/.test(timeoutRaw)) {
      fail("invalid_value", "--timeout-ms must be a positive integer", { timeout_ms: timeoutRaw });
    }
    timeoutMs = Number(timeoutRaw);
    // No ceiling (B-c32c3ea6): only past 2^53-1, where the number stops
    // being exact, is a well-formed value refused.
    if (!certifyTimeoutMs(timeoutMs)) {
      fail("invalid_value", `--timeout-ms must be a positive integer no larger than ${Number.MAX_SAFE_INTEGER}`, { timeout_ms: timeoutRaw, maximum: Number.MAX_SAFE_INTEGER });
    }
  }
  /**
   * `--sweep-batch-chars` (S10): the size of one consistency-sweep batch, in
   * rendered characters. It depends on the configured reviewer's context
   * window, which only the person configuring the reviewer knows, so there
   * is no default and no ceiling -- absent means `certify brief|run --sweep`
   * refuses `sweep_batch_unconfigured`. Checked on the raw argument exactly
   * as `--timeout-ms` is above (B-2eade36a): digits only, no leading zero,
   * not merely something `Number()` accepts. Written whole with the rest of
   * the record (B-13b5f60a), so a later configure that omits it drops it.
   */
  const sweepBatchRaw = one(context.flags, "sweep-batch-chars");
  let sweepBatchChars;
  if (sweepBatchRaw !== null) {
    if (sweepBatchRaw === true || !/^[1-9]\d*$/.test(sweepBatchRaw)) {
      fail("invalid_value", "--sweep-batch-chars must be a positive integer", { sweep_batch_chars: sweepBatchRaw });
    }
    sweepBatchChars = Number(sweepBatchRaw);
    // The raw check admits a digit string of any length; past 2^53-1 the
    // number is no longer exact and past ~1e308 `Number()` is Infinity,
    // which JSON writes as null -- a record the sweep would then refuse as
    // malformed. Refuse it here instead, where the person can fix it.
    if (!Number.isSafeInteger(sweepBatchChars)) {
      fail("invalid_value", `--sweep-batch-chars must be a positive integer no larger than ${Number.MAX_SAFE_INTEGER}`, { sweep_batch_chars: sweepBatchRaw, maximum: Number.MAX_SAFE_INTEGER });
    }
  }
  // --scope repository writes the file every worktree of this repository
  // reads when it has no checkout file of its own; checkout (the default) is
  // this working tree only. Checked before approval so a bad scope writes
  // nothing and asks for nothing.
  const scopeRaw = one(context.flags, "scope");
  const scope = scopeRaw === null ? "checkout" : String(scopeRaw);
  if (!["checkout", "repository"].includes(scope)) {
    fail("invalid_value", "--scope must be checkout or repository", { scope: scopeRaw });
  }
  const target = scope === "repository" ? repositoryCertificationPath(context.workspace) : paths.certification(context.workspace);
  if (target === null) {
    fail("not_a_git_repository", "--scope repository stores the config in the git common directory, and this workspace is not in a git repository", { scope });
  }
  const approvedBy = humanApproval(context, "configuring a certifier");
  const record = {
    reviewer, invoke, approved_by: approvedBy, configured_at: context.now,
    ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
    ...(sweepBatchChars !== undefined ? { sweep_batch_chars: sweepBatchChars } : {}),
  };
  const changes = [
    `~certification.json reviewer -> ${reviewer}`,
    ...(timeoutMs !== undefined ? [`~certification.json timeout_ms -> ${timeoutMs}`] : []),
    ...(sweepBatchChars !== undefined ? [`~certification.json sweep_batch_chars -> ${sweepBatchChars}`] : []),
  ];
  const written = scope === "repository" ? target : relative(context.workspace, target);
  if (context.dryRun) return { ok: true, command: "certify configure", applied: false, dry_run: true, scope, path: written, changes, certification: record };
  writeJsonAtomic(target, record);
  return {
    ok: true, command: "certify configure", applied: true, scope, path: written, changes, certification: record,
    next: "gdd certify run --goal G [--work WORK-ID] to invoke it",
  };
});

/**
 * The contract a certifier reviews, and nothing it would let the author
 * launder a verdict with: outcome, success criteria, constraints, and the
 * paths the goal recorded as changed. Controller gates and quoted producer
 * assertions have separate sections; assertions establish no gate result.
 * Always works, configured reviewer or not - this is what makes certification
 * possible without ever configuring `certify run`.
 */
// governs: B-16404322, B-17a0d262, B-760e6a3f, B-59ad13e5, B-287c944c, B-9af66546, B-aaab58b8, B-ab2d2fdf, B-645d9944, B-5471de00
// governs: B-1d2d9ff1, B-b4b9487e, B-da0626f8, B-454f139c
function assembleCertificationBrief(context, goalId) {
  const goal = readJson(paths.goal(context.workspace, goalId));
  const graph = readJson(paths.graph(context.workspace, goalId));
  const workGiven = one(context.flags, "work");
  let workItem = null;
  if (workGiven && workGiven !== true) {
    const node = graph.nodes.find((item) => item.id === String(workGiven));
    if (!node) fail("unknown_node", `no such node: ${workGiven}`, { node_id: String(workGiven), goal_id: goalId });
    if (node.type !== "work_item") fail("wrong_node_type", `${workGiven} is a ${node.type}, not a work_item`, { node_id: String(workGiven) });
    workItem = node;
  }
  const success = goal.success.map((item) => item.statement);
  const constraints = goal.constraints.map((item) => item.statement);
  const changedPaths = sourceChangePaths(graph);
  const previous = readCertifyLast(context.workspace)[`${goalId}:${workItem ? workItem.id : goalId}`] || null;
  const since = pathsChangedSinceLastCertification(context, goal, previous, changedPaths);
  const classified = classifiedDeclarationLines(context, goal, changedPaths);
  const reuse = reuseClaimedLines(context, graph);
  const wrote = behaviorsWrittenWithNeighbours(context, goalId);
  const resolved = conflictsResolvedByGoal(context, goalId);
  const envelope = envelopeBriefSection(context.processRoot, context.workspace, goal);
  const outcomes = briefOutcomeLines(context, goal);
  const plumbing = briefPlumbingLines(context, goalId);
  const gates = gatesAtHeadWithRefs(context, goalId);
  const briefedDecisionEvents = agentDecisionsToBrief(context, goal, previous);
  const eventIds = [...new Set(
    briefedDecisionEvents
      .flatMap((event) => [event.id, event.payload?.decision?.event_id])
      .filter((id) => typeof id === "string" && /^EVT-/.test(id)),
  )];
  const ref = controllerReferences(context.workspace, { goal, graph, extraRecords: envelope.entries.map(item => ({ item, source: `operating envelope: ${envelope.source}` })) });
  // Structural labels are resolved at their builders. Joined bodies and source sections are never scanned for identifiers.
  const sections = [
    [
      `Certification brief: ${ref(goalId)}`,
      `Goal identifier (technical source): ${goalId}`,
      ...(previous ? [`Round marker: ${previous.brief_fingerprint}`, ""] : []),
      "",
      "Outcome:",
      literalProse(goal.outcome),
      "",
      "Success criteria:",
      ...goal.success.map((item) => `- ${ref(item.id, goalId)}\n  Recorded statement:\n${literalProse(item.statement)}`),
      "",
      "Constraints:",
      ...(constraints.length ? goal.constraints.map((item) => `- ${ref(item.id, goalId)}\n  Recorded statement:\n${literalProse(item.statement)}`) : ["(none)"]),
      "",
      "Outcomes:",
      ...outcomes,
      "",
      ...envelope.lines.slice(0, 1),
      ...envelope.entries.map(entry => `- [${entry.area}] ${ref(entry.id, goalId)} — ${literal(entry.statement)} (${entry.origin})`),
      "",
      ...inputFormsBriefLines(goal),
      "Changed paths:",
      ...(changedPaths.length ? changedPaths.map((path) => `- ${path}`) : ["(none recorded)"]),
      "",
      "Changed since last certification but not recorded by work done:",
      ...(since.error ? [`(unavailable: ${since.error})`] : since.unrecorded.length ? since.unrecorded.map((path) => `- ${path}`) : ["(none)"]),
      "",
      "Diff since last certification:",
    ].join("\n"),
    diffSinceLastCertification(context, since),
    [
      "",
      ...generatedFilesChangedLines(since),
    ].join("\n"),
    previousRoundLines(previous),
    evidenceSinceLines(graph, previous, ref, goalId),
    gates.lines,
    producerClaimLines(graph, ref, goalId),
    workClaimLines(graph, ref, goalId),
    findingClaimLines(graph, ref, goalId),
    [
      "Declarations this goal classified:",
      ...(classified.length ? classified : ["(none)"]),
      "",
      "Reuse claimed:",
      ...(reuse.length ? reuse : ["(none)"]),
      "",
      "Waivers nothing tested:",
      ...unverifiedWaiverLines(context, goalId, ref),
      "",
      ...testsVerifyingNoneLines(context, goal, changedPaths),
      "Behaviors this goal wrote, and their neighbours:",
      ...(wrote.length ? wrote : ["(none)"]),
      "",
      "Plumbing this goal recorded:",
      ...plumbing,
      "",
      "Conflicts this goal resolved:",
      ...(resolved.length ? resolved : ["(none)"]),
      "",
      ...answeredScopeAndWordingLines(graph, ref, goalId),
      ...agentDecisionLines(context, goal, previous),
      "What to hunt:",
      ...WHAT_TO_HUNT.map((line) => `- ${line}`),
      "A shape that only sent a file to per-file is a missed saving, not a failure.",
      "Finish every requested check and report every distinct finding together, with no numeric cap.",
    ].join("\n"),
  ];
  if (workItem) sections.push(`\nWork item ${ref(workItem.id, goalId)}:\n${literal(workItem.title)}`);
  return {
    goalId, workId: workItem ? workItem.id : null, outcome: goal.outcome, success, constraints,
    changedPaths, text: `${sections.filter(section => !Array.isArray(section) || section.length).map(section => Array.isArray(section) ? section.join("\n") : section).join("\n")}\n`,
    // The effective envelope's ids, so the reviewer's out-of-envelope notes
    // can be matched to the entry each names.
    envelopeIds: envelope.ids,
    // Controller-supplied brief record references rendered in this round's brief.
    briefRefs: {
      registryPath: gates.refs.registryPath,
      runIds: gates.refs.runIds,
      eventIds,
    },
    // Every agent decision that exists as this brief is written: each is
    // either listed in it or was listed by an earlier round, so the receipt
    // records them all and the next round lists only what came after.
    decisionsBriefed: agentDecisionIds(context, goal),
  };
}

/**
 * The configured sweep batch size, re-validated from disk every time it is
 * read (the way `certify run` re-validates `timeout_ms`, B-2d7ecf0f):
 * `certification.json` is gitignored and hand-editable. Absent -- no file, or
 * no `sweep_batch_chars` in it -- refuses `sweep_batch_unconfigured`; present
 * but not a positive integer refuses `malformed_certification`. Both name the
 * configure command that fixes it. There is no default: any number the
 * controller picked would be a guess about a reviewer it cannot see.
 */
// governs: B-9378a64d, B-661e24d4
function sweepBatchChars(context) {
  const fix = "gdd certify configure --reviewer … --invoke … --sweep-batch-chars <n> --approved-by …";
  const resolved = readCertificationConfig(context);
  const config = resolved ? resolved.config : {};
  if (config.sweep_batch_chars === undefined) {
    fail("sweep_batch_unconfigured", `no sweep batch size is configured; the cap depends on the configured reviewer's context window, so run \`${fix}\``, { fix });
  }
  if (!Number.isInteger(config.sweep_batch_chars) || config.sweep_batch_chars <= 0) {
    fail("malformed_certification", `${resolved.source.path}'s sweep_batch_chars must be a positive integer; run \`${fix}\``, { sweep_batch_chars: config.sweep_batch_chars, fix, ...resolved.source });
  }
  return config.sweep_batch_chars;
}

/**
 * The sweep as a whole (`--sweep` with no `--sweep-batch`): the groups, the
 * batches they pack into under the configured cap, and the cap, so a batch
 * count can be checked before any reviewer runs. `groups` is every
 * declaration whose `governs` names two or more behaviors, identical sets
 * deduplicated, ordered by path then line (S10).
 */
// governs: B-52bf3e6e, B-aaab58b8, B-59ad13e5
function sweepPlan(context, goalId, workId) {
  const cap = sweepBatchChars(context);
  const goal = readJson(paths.goal(context.workspace, goalId));
  const envelope = envelopeBriefSection(context.processRoot, context.workspace, goal);
  const ref = controllerReferences(context.workspace, { extraRecords: envelope.entries.map(item => ({ item, source: `operating envelope: ${envelope.source}` })) });
  const records = new Map(readableBehaviors(context.workspace).records.map((record) => [record.id, record]));
  const groups = sharedDeclarationGroups(context).map((group) => ({ ...group, text: renderSweepGroup(group, records, ref) }));
  // Use the widest work reference for both planning and rendering. A shorter
  // selected title must not repack groups into different batches than the
  // implicit plan reports. Adding or renaming work requires fresh measurement.
  const frameWorkId = readJson(paths.graph(context.workspace, goalId)).nodes
    .filter((node) => node.type === "work_item").map((node) => node.id)
    .reduce((widest, id) => (!widest || ref(id, goalId).length > ref(widest, goalId).length ? id : widest), workId) ?? "WORK-0000";
  const envelopeLines = [envelope.lines[0], ...envelope.entries.map(entry => `- [${entry.area}] ${ref(entry.id, goalId)} — ${literal(entry.statement)} (${entry.origin})`)];
  envelope.lines = envelopeLines;
  // Measure and render the same controller results, including the first round.
  const frameLines = [...envelope.lines, "", ...gatesAtHeadLines(context, goalId)];
  const frame = sweepFrameLength(goalId, frameWorkId, groups.length, frameLines, ref);
  const batches = packSweepBatches(groups, cap, frame);
  return {
    cap, frame, groups, batches, envelope, frameLines,
    // The rendered length each batch will have, frame included -- what the
    // cap is measured against.
    sizes: batches.map((batch) => frame + batch.reduce((sum, group) => sum + sweepGroupCost(group), 0)),
  };
}

/**
 * The brief for batch `k` of the sweep, 1-based: the batch's groups and the
 * sweep's own hunt block, plus the goal and work item the batch is certified
 * under -- each batch is a work item on the migration goal, and its receipt
 * and evidence are exactly today's, keyed `${goal}:${work}` (S10). Nothing
 * from the goal's contract is included: a sweep judges the catalog, not a
 * goal's outcome.
 */
// governs: B-52bf3e6e, B-aaab58b8, B-59ad13e5
// governs: B-1d2d9ff1
function sweepBatchBrief(context, goalId, workId, plan, k) {
  const total = plan.batches.length;
  if (!Number.isInteger(k) || k < 1 || k > total) {
    fail("invalid_value", `--sweep-batch must name a batch from 1 to ${total}`, { sweep_batch: k, batches: total });
  }
  const batch = plan.batches[k - 1];
  return {
    goalId, workId, batch: k, batches: total, groups: batch.map(({ text: _text, ...group }) => group),
    text: renderSweepBatch(goalId, workId, batch, k, total, plan.groups.length, batch.length, plan.frameLines, controllerReferences(context.workspace, { extraRecords: plan.envelope.entries.map(item => ({ item, source: `operating envelope: ${plan.envelope.source}` })) })),
    envelopeIds: plan.envelope.ids,
  };
}

/** The work item named by `--work` on a sweep, validated the way `assembleCertificationBrief` validates it. */
// governs: B-52bf3e6e
function sweepWorkId(context, goalId, { required = false } = {}) {
  const workGiven = one(context.flags, "work");
  if (!workGiven || workGiven === true) {
    // Each batch is a work item on the migration goal (S10): its receipt and
    // evidence are keyed `${goal}:${work}`, so a batch with no work item
    // would be certified against the goal itself and one batch's receipt
    // would overwrite another's.
    if (required) fail("missing_argument", "--work names the work item this sweep batch is certified under; add one per batch with `work add`", { flag: "work", goal_id: goalId });
    return null;
  }
  const graph = readJson(paths.graph(context.workspace, goalId));
  const node = graph.nodes.find((item) => item.id === String(workGiven));
  if (!node) fail("unknown_node", `no such node: ${workGiven}`, { node_id: String(workGiven), goal_id: goalId });
  if (node.type !== "work_item") fail("wrong_node_type", `${workGiven} is a ${node.type}, not a work_item`, { node_id: String(workGiven) });
  return node.id;
}

/**
 * The sweep batch `workId` is already bound to, or `null` when it is bound
 * to none: a live (unexpired) receipt keyed `${goalId}:${workId}` that names
 * a `sweep_batch`, or certification evidence on that work item carrying
 * `sweep_batch` in its attributes (copied from the receipt when the evidence
 * was recorded). Read-only.
 */
// governs: B-52bf3e6e
function sweepBatchBoundTo(context, goalId, workId) {
  const receipt = readCertifyReceipts(context.workspace)[`${goalId}:${workId}`];
  if (receipt && receipt.sweep_batch !== undefined && readTimestamp(receipt.expires_at) !== null && readTimestamp(receipt.expires_at) > readTimestamp(context.now)) return receipt.sweep_batch;
  const graph = readJson(paths.graph(context.workspace, goalId));
  const evidence = graph.nodes.find((node) => node.type === "evidence"
    && node.attributes?.kind === "certification" && node.attributes?.subject_id === workId
    && node.attributes?.sweep_batch !== undefined);
  return evidence ? evidence.attributes.sweep_batch : null;
}

/** `--sweep-batch k` parsed, or null when absent; a bare flag or a non-integer refuses. */
// governs: B-52bf3e6e
function sweepBatchNumber(context) {
  const given = one(context.flags, "sweep-batch");
  if (given === null) return null;
  if (given === true || !/^[1-9]\d*$/.test(given)) fail("invalid_value", "--sweep-batch must be a positive integer naming a batch", { sweep_batch: given });
  return Number(given);
}

/** The text whose arrival in the controller's history marks the trial's boundary. */
// governs: B-455236ae
const TRIAL_MARKER = 'define("certify ' + 'trial"';

/**
 * The commit the prose trial's cohort is counted after: the earliest commit
 * on HEAD's first-parent history whose change to the controller's gdd.mjs
 * added `certify trial` -- on the main line, the commit that merged the slice
 * that introduced it; on the slice's own branch, the commit that added it.
 * Read from git at report time, so no date is written into the code. Refuses
 * `trial_boundary_unreadable` when the workspace is not a git repository, the
 * controller is not inside it, or no such commit is on HEAD's history.
 */
// governs: B-455236ae
function trialBoundary(context) {
  // Both resolved, so a workspace reached through a symbolic link still holds its controller.
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  const controllerPath = relative(real(context.workspace), real(join(context.processRoot, "gdd.mjs")));
  const certifyPath = relative(real(context.workspace), real(join(context.processRoot, "commands", "certify.mjs")));
  const refuse = (why) => fail("trial_boundary_unreadable", `the prose trial counts goals created after the commit that brought certify trial into HEAD's history, and ${why}`, { controller: controllerPath });
  if (controllerPath.startsWith("..") || isAbsolute(controllerPath)) refuse("the controller is not inside this workspace");
  const pathspecs = [controllerPath, ...(existsSync(join(context.processRoot, "commands", "certify.mjs")) && !certifyPath.startsWith("..") && !isAbsolute(certifyPath) ? [certifyPath] : [])];
  const log = spawnSync("git", ["-C", context.workspace, "log", "--first-parent", "--reverse", `-S${TRIAL_MARKER}`, "--format=%H %cI", "--", ...pathspecs], { encoding: "utf8", env: gitProcessEnv() });
  if (log.status !== 0) refuse(`git could not read that history: ${String(log.stderr || log.error?.message || "").trim()}`);
  const first = log.stdout.split("\n").find((line) => line.trim());
  if (!first) refuse("no commit on HEAD's first-parent history added it");
  const [commit, at] = first.trim().split(" ");
  return { commit, committed_at: new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z") };
}

/**
 * `certify trial`: the prose trial's report, read-only. The cohort is the
 * first 15 goals whose `created_at` falls after the boundary commit's commit
 * time, oldest first. Per goal: FAIL rounds (answered rounds, every subject),
 * whether its first answered round passed, evidence records rejected
 * (`evidence.rejected` events), notes listed on its evidence, and notes a
 * person marked with `goal accept --should-have-blocked`. Totals are read
 * against the baselines. A goal whose state cannot be read is listed as such
 * and counted in no measure.
 */
// governs: B-455236ae
define("certify trial", (context) => {
  const boundary = trialBoundary(context);
  const candidates = [];
  const unreadable = [];
  for (const goalId of listGoals(context.workspace)) {
    try {
      const goal = readJson(paths.goal(context.workspace, goalId));
      if (compareInstants(goal.created_at, boundary.committed_at) > 0) candidates.push(goal);
    } catch (error) {
      unreadable.push({ goal_id: goalId, error: error.message });
    }
  }
  candidates.sort((a, b) => compareInstants(a.created_at, b.created_at) || a.id.localeCompare(b.id));
  const goals = candidates.slice(0, TRIAL_COHORT_SIZE).map((goal) => {
    const loaded = loadEvents(paths.goalEvents(context.workspace, goal.id));
    if (loaded.errors.length) return { goal_id: goal.id, created_at: goal.created_at, unreadable: loaded.errors };
    const graph = readJson(paths.graph(context.workspace, goal.id));
    const rounds = loaded.events.filter((event) => event.type === "certification.answered");
    const accepted = loaded.events.filter((event) => event.type === "goal.accepted").at(-1);
    return {
      goal_id: goal.id, created_at: goal.created_at, status: goal.status,
      rounds: rounds.length,
      fail_rounds: rounds.filter((event) => event.payload?.verdict === "FAIL").length,
      first_round_passed: rounds.length ? rounds[0].payload?.verdict === "PASS" : null,
      evidence_rejected: loaded.events.filter((event) => event.type === "evidence.rejected").length,
      notes_listed: (graph.nodes || []).filter((node) => node.type === "evidence" && Array.isArray(node.attributes?.notes))
        .reduce((sum, node) => sum + node.attributes.notes.length, 0),
      notes_marked: Array.isArray(accepted?.payload?.should_have_blocked) ? accepted.payload.should_have_blocked.length : 0,
    };
  });
  const counted = goals.filter((goal) => !goal.unreadable);
  const sum = (key) => counted.reduce((total, goal) => total + goal[key], 0);
  const perGoal = (key) => (counted.length ? Math.round((sum(key) / counted.length) * 100) / 100 : null);
  const certified = counted.filter((goal) => goal.first_round_passed !== null);
  return {
    ok: true, command: "certify trial", boundary, cohort_size: TRIAL_COHORT_SIZE, cohort_complete: candidates.length >= TRIAL_COHORT_SIZE,
    goals,
    totals: {
      goals: counted.length,
      fail_rounds_per_goal: perGoal("fail_rounds"),
      first_round_passes: `${certified.filter((goal) => goal.first_round_passed).length} of ${certified.length}`,
      evidence_rejected_per_goal: perGoal("evidence_rejected"),
      notes_listed: sum("notes_listed"),
      notes_marked: sum("notes_marked"),
    },
    baselines: TRIAL_BASELINES,
    ...(unreadable.length ? { unreadable_goals: unreadable } : {}),
  };
});

// governs: B-52bf3e6e, B-661e24d4
define("certify brief", (context) => {
  const goalId = resolveGoalId(context);
  // Which reviewer config `certify run` would use from here, or null when
  // none is configured: the brief itself never depends on it, but a malformed
  // one refuses here as it would on run -- after a sweep's cap, as there.
  if (bool(context.flags, "sweep")) sweepBatchChars(context);
  const configured = configuredReviewer(context);
  const certificationSourceField = { certification_source: configured ? configured.source : null };
  if (bool(context.flags, "sweep")) {
    const k = sweepBatchNumber(context);
    const workId = sweepWorkId(context, goalId, { required: k !== null });
    const plan = sweepPlan(context, goalId, workId);
    if (k === null) {
      return {
        ok: true, command: "certify brief", goal_id: goalId, ...(workId ? { work_id: workId } : {}), sweep: true, ...certificationSourceField,
        groups: plan.groups.length, batches: plan.batches.length, sweep_batch_chars: plan.cap, frame_chars: plan.frame,
        batch_sizes: plan.sizes,
      };
    }
    const brief = sweepBatchBrief(context, goalId, workId, plan, k);
    return {
      ok: true, command: "certify brief", goal_id: goalId, ...(workId ? { work_id: workId } : {}), sweep: true, ...certificationSourceField,
      batch: brief.batch, batches: brief.batches, groups: brief.groups, render: brief.text,
    };
  }
  const brief = assembleCertificationBrief(context, goalId);
  return {
    ok: true, command: "certify brief", goal_id: goalId, ...certificationSourceField,
    ...(brief.workId ? { work_id: brief.workId } : {}),
    outcome: brief.outcome, success: brief.success, constraints: brief.constraints, changed_paths: brief.changedPaths,
    render: brief.text,
  };
});

/**
 * `certify receipt`: the transcript fingerprint of the receipt `evidence
 * record --kind certification` would accept for `goal:subject` now, found by
 * the same lookup, so a role that cannot hash a transcript can still supply
 * `--transcript-fingerprint`. Read-only: it writes no file and no event.
 */
// governs: B-681b6643
define("certify receipt", (context) => {
  const goalId = resolveGoalId(context);
  const given = one(context.flags, "subject");
  const subjectId = given && given !== true ? String(given) : goalId;
  const key = `${goalId}:${subjectId}`;
  const receipt = recordableCertifyReceipt(context.workspace, key, readTimestamp(context.now));
  if (!receipt) fail("receipt_not_found", `no live certify run receipt for ${key}; run \`gdd certify run\` first`, { key });
  return {
    ok: true, command: "certify receipt", goal_id: goalId, subject_id: subjectId,
    transcript_fingerprint: receipt.transcript_fingerprint,
    ...(receipt.verdict !== undefined ? { verdict: receipt.verdict } : {}),
    ...(receipt.expires_at !== undefined ? { expires_at: receipt.expires_at } : {}),
  };
});

/**
 * Appends `certify.started` for the round about to be put to the reviewer:
 * its subject, its round, and the rung the ladder plans to start on -- the
 * rotation's start rung, else the certifier ladder's first, null with no
 * ladder. Its round is counted as `recordAnsweredRound` counts it, one more
 * than the subject's answered rounds, so the start and the answer of one
 * invocation name the same round even before any evidence is recorded.
 * Stamped with the time of invocation, not the command's start, so the wait
 * to `certification.answered` is the reviewer's own.
 */
// governs: B-26109b60
function recordStartedRound(context, goalId, subject, rotation) {
  const startedMs = Date.parse(context.now) + Math.max(0, Date.now() - context.nowReadMs);
  const startedAt = new Date(startedMs).toISOString();
  let planned = rotation?.start_rung ?? null;
  if (!planned && existsSync(paths.models(context.workspace))) {
    const first = readModels(context.processRoot, context.workspace).roles.certifier?.[0];
    planned = first ? recordedRung(first) : null;
  }
  const tx = new GoalTx(roundContext({ ...context, now: startedAt }), goalId);
  const round = answeredRounds(tx.events, subject).length + 1;
  tx.commit("certify.started", { subject_id: subject, round, rung_planned: planned });
}

/**
 * The certifier rotation `.gdd/models.json` declares for `round`, with the
 * rung it starts on, or null when there is no ladder or no rotation. A
 * reviewer other than the bundled script may ignore it; the receipt still
 * says what the ladder named.
 */
// governs: B-4aebd342
function certifierRotation(context, round) {
  if (!existsSync(paths.models(context.workspace))) return null;
  const models = readModels(context.processRoot, context.workspace);
  const rotation = rotationFor(models, "certifier", round);
  if (!rotation) return null;
  return { ...rotation, start_rung: recordedRung(models.roles.certifier[rotation.start_index]) };
}

/** Build the finding-only request, or reuse the completed review before certification. */
// governs: B-da0626f8, B-7b5636b7, B-08aedf05, B-d7b159f9, B-e5a20a86, B-e9f7a55d, B-5257b547, B-814160b3, B-a1038377, B-c72d058d, B-346ba2a4, B-454f139c
function prepareReview(context, goalId, brief) {
  const subject = brief.workId || goalId;
  const scopedSubject = brief.workId || null;
  const goal = readJson(paths.goal(context.workspace, goalId));
  const graph = readJson(paths.graph(context.workspace, goalId));
  const events = loadEvents(paths.goalEvents(context.workspace, goalId)).events;
  const state = certificationReviewState(events, subject);
  const correct = optionalValue(context.flags, "correct-report");
  requireCurrentCorrection(state, events, correct);
  const decisions = graph.nodes.filter(node => node.type === "decision" && node.attributes?.ignore_disagreement
    && (!scopedSubject || node.attributes.ignore_disagreement.subject_id === scopedSubject));
  const pendingDecisions = decisions.filter(node => node.status === "pending");
  if (pendingDecisions.length) fail("decision_pending", "Answer each disputed ignore before certification", { decision_ids: pendingDecisions.map(node => node.id) });
  const repairs = requiredRepairs(graph, scopedSubject);
  const incomplete = repairs.filter(row => !row.ready);
  if (incomplete.length) fail("repair_incomplete", "Required repairs need a recorded change and current regression test evidence", { work_ids: incomplete.map(row => row.work.id) });
  const contract = reviewContract(context, goal);
  const certification = correct ? state.pending.request.phase === "certify" : state.reviewed?.contract_fingerprint === contract;
  const isActiveReviewFinding = (id) => {
    const node = graph.nodes.find((candidate) => candidate.id === id);
    return Boolean(node && !node.attributes?.post_budget_routed);
  };
  const findingIds = certification ? [...new Set([...state.reviewed.finding_ids,
    ...graph.nodes.filter(node => node.type === "finding" && node.attributes?.review_id
      && (!scopedSubject || node.attributes.subject_id === scopedSubject)).map(node => node.id)])].filter(isActiveReviewFinding) : [];
  if (certification) {
    const pending = pendingAdjudications(graph, scopedSubject);
    if (pending.length) fail("adjudication_incomplete", "Adjudicate every review finding before certification", { finding_ids: pending.map(node => node.id) });
    const rows = findingIds.map(id => graph.nodes.find(node => node.id === id));
    brief.text += `\nRequired repair work and evidence:\n${JSON.stringify(repairs, null, 2)}\nPrior ignore decisions (human answers and assessed agent resolutions):\n${JSON.stringify(decisions, null, 2)}\nReview findings and coder adjudications:\n${JSON.stringify(rows, null, 2)}\n`;
  }
  const codeState = reviewCodeState(context);
  if (correct && (state.pending.contract_fingerprint !== contract || state.pending.code_fingerprint !== codeState)) {
    const tx = new GoalTx(context, goalId);
    tx.commit("certification.report-obsolete", { subject_id: subject, transcript_fingerprint: correct });
    fail("certification_report_stale", "Code or promises changed; the obsolete report remains history and current review is required");
  }
  // Completed assessments end their correction chain. Later independent rounds
  // retain existing decisions and amendment authority through their canonical records.
  const reviewedAt = events.findLastIndex(event => event.type === "certification.reviewed" && event.payload?.subject_id === subject);
  const activeReview = certification && !events.slice(reviewedAt + 1).some(event => event.type === "certification.assessed" && event.payload?.subject_id === subject) ? state.reviewed : null;
  let prior = null;
  const priorReports = [];
  if (correct || activeReview) {
    let pendingIndex = correct
      ? events.findLastIndex(event => event.payload === state.pending
        || (event.type === "certification.report-returned" && event.payload?.subject_id === subject && event.payload?.request?.request_id === state.pending?.request?.request_id))
      : reviewedAt;
    let pending = correct ? state.pending : activeReview;
    while (pending) {
      if (priorReports.some(row => row.request.request_id === pending.request.request_id)) fail("report_unavailable", "Correction continuity contains a cycle");
      const artifact = join(context.workspace, pending.report_path);
      if (!existsSync(artifact)) {
        new GoalTx(context, goalId).commit("certification.report-obsolete", { subject_id: subject, transcript_fingerprint: correct });
        fail("report_unavailable", "Retained report is missing; fresh review is required", { path: pending.report_path });
      }
      const original = readJson(artifact);
      const retained = `sha256:${fingerprint({ stdout: original.stdout, stderr: original.stderr, exit_code: original.exit_code })}`;
      if (retained !== pending.transcript_fingerprint) {
        new GoalTx(context, goalId).commit("certification.report-obsolete", { subject_id: subject, transcript_fingerprint: correct });
        fail("report_unavailable", "Retained report bytes do not match their fingerprint; fresh review is required", { path: pending.report_path });
      }
      priorReports.push({ ...original, request: pending.request });
      const predecessor = pending.request.corrects || pending.auxiliary_predecessor;
      pendingIndex = predecessor && pendingIndex > 0
        ? events.slice(0, pendingIndex).findLastIndex(event => ["certification.report-returned", "certification.reviewed"].includes(event.type) && event.payload?.subject_id === subject && event.payload.transcript_fingerprint === predecessor)
        : -1;
      pending = pendingIndex >= 0 ? events[pendingIndex].payload : null;
      if (predecessor && !pending) fail("report_unavailable", "Correction predecessor is missing; continuity cannot be authenticated");
      if (!pending && activeReview && !priorReports.some(row => row.request.request_id === activeReview.request.request_id)) {
        pending = activeReview;
        pendingIndex = reviewedAt;
      }
    }
    if (correct) prior = priorReports[0];
  }
  const checkRows = [...goal.success, ...goal.constraints];
  const outcomes = goalOutcomeReport(context.workspace, goal, () => [])?.outcomes || [];
  checkRows.push(...outcomes);
  if (!outcomes.length) checkRows.push({ id: goalId, statement: goal.technical?.reason || goal.outcome });
  if (brief.workId) checkRows.push({ id: brief.workId, statement: graph.nodes.find(node => node.id === brief.workId).title });
  addFindingCheckRows(checkRows, goal, graph, findingIds);
  const request = {
    protocol: "gdd-certification/1", phase: certification ? "certify" : "review", request_id: randomUUID(), subject_id: subject,
    check_ids: [...new Set(checkRows.map(row => row.id))], finding_ids: findingIds, corrects: correct || null,
  };
  const impactIds = outcomes.length ? outcomes.map(row => row.id) : [goalId, ...goal.constraints.map(row => row.id)];
  const knownFindings = request.finding_ids.map(id => {
    const node = graph.nodes.find(node => node.id === id);
    return { id, check_ids: node.attributes.check_ids, adjudication: repairs.some(row => row.work.attributes.required_repair.finding_id === id && row.ready) ? { disposition: "fixed", rationale: "Required repair completed", evidence: repairs.filter(row => row.work.attributes.required_repair.finding_id === id).map(row => row.evidence.id) } : node.attributes.adjudication };
  });
  const goalEvidenceIds = graph.nodes.filter(node => node.type === "evidence").map(node => node.id);
  request.evidence_ids = [...new Set([...goalEvidenceIds, ...knownFindings.flatMap(finding => finding.adjudication?.evidence || [])])];
  const briefRefs = brief.briefRefs || { registryPath: null, runIds: [], eventIds: [] };
  request.record_references = [...new Set([
    ...request.evidence_ids,
    "Gates at HEAD",
    ...(briefRefs.registryPath ? [briefRefs.registryPath] : []),
    ...briefRefs.runIds,
    ...briefRefs.eventIds,
  ])].sort();
  brief.text += `\nReport request:\n${JSON.stringify(request)}\n\nRequested checks:\n${checkRows.map(row => `${literal(row.statement)} (${row.id})`).join("\n")}\n\n${certification ? "This is the independent certification pass. Complete every requested check and assess all supplied findings." : "This is a finding-only review. Complete every requested check and report all discovered findings. Do not return a verdict."} Return exactly one whole-line GDD_REPORT_BEGIN / GDD_REPORT_END frame enclosing a gdd-certification/1 JSON object with protocol, request_id, subject_id, phase, corrects, complete, coverage, findings, assessments${certification ? "" : " (empty)"}, and proposed_verdict${certification ? " (PASS/FAIL/DEFER)" : " (null)"}. Each coverage row has check_id, result (met/findings/unresolved), finding_refs, rationale, evidence. Each new finding has key, summary, check_ids, impact {target_id, explanation}, evidence. Each evidence object has kind (command/interaction/code/record), reference, input_origin, expected, observed. For kind "record", reference may cite only an identifier listed in closed.record_references. All explanations are non-empty; met/findings coverage needs evidence. Initial finding impact may be {target_id:null, explanation:null}. Use report-local finding keys; include every key in coverage for each affected check. Technical source identifiers for report matching:\nImpact targets: ${impactIds.join(", ")}.\nImpact descriptions:\n${impactIds.map(id => controllerReferences(context.workspace)(id, goalId)).join("\n")}\n`;
  brief.text += `\n${findingRefsGuide(knownFindings)}\nReport skeleton (return its report: change nothing the controller wrote, fill only the empty judgments, set complete true when done; add new findings with a local key to findings):\n${JSON.stringify(certificationReportSkeleton(request, knownFindings, impactIds, { round: certificationRoundFor(graph, subject), goalEvidenceIds }))}\n`;
  if (certification) brief.text += `
This is the independent certifier pass. This request requires exactly one assessment for every finding_id. Each assessment has finding_id, disposition (fixed/carried/carried_resolved/waived/missed_bar/ignore_accepted/ignore_rejected/still_failing/unresolved), reasonable {status, rationale, evidence}, impact {status, target_id, rationale, evidence}, rationale, evidence. Bar statuses are met/missed/unresolved; every met/missed judgment requires evidence. A fixed disposition requires coder fixed and independent repair evidence. missed_bar requires at least one supported missed bar. ignore_accepted/ignore_rejected require coder ignored and both bars met; carried, carried_resolved and waived require the matching recorded coder disposition and independent evidence checking the scope transfer, target resolution or waiver authority. They never claim a local repair. still_failing requires coder fixed, carried, carried_resolved or waived and both bars met; use it when a transfer or waiver leaves a substantive failure within the promises. Explain realistic use and causal impact independently, addressing the coder rationale; a phrase, path location or outcome ID does not prove a bar. Evidence objects use the same fields as above. Missing information is unresolved, never a missed bar. Complete every requested check, continue after discoveries and report every distinct new defect using local keys. Coverage may refer to known finding IDs or new local keys, consistent with their check IDs. New findings require DEFER after complete assessment; otherwise residual failures require FAIL, rejected ignores alone require DEFER, and all other complete assessments require PASS. Coverage referencing accepted ignores remains findings; it does not itself prevent PASS. A FAIL whose only claimed causes are supported missed_bar findings or coverage references to independently accepted ignores is normalized to PASS.
`;
  let previousPhase = null;
  const retainedObservations = priorReports.reverse().reduce((retained, original) => {
    if (previousPhase && previousPhase !== original.request.phase) retained = { findings: [], assessments: [], coverage: [], auxiliary: retained.auxiliary };
    previousPhase = original.request.phase;
    return validateReviewReport(original.stdout, {
      ...original.request, impact_ids: impactIds, envelope_ids: brief.envelopeIds || [], known_findings: knownFindings, retained_observations: retained,
    }).retained_observations;
  }, { findings: [], assessments: [], coverage: [], auxiliary: [] });
  // Structured review coverage changes during repair; auxiliary observations remain owed.
  if (!correct) { retainedObservations.findings = []; retainedObservations.assessments = []; retainedObservations.coverage = []; }
  if (!prior && retainedObservations.auxiliary.length) brief.text += `\nAuxiliary observations retained from the completed review (omission carries them forward):\n${JSON.stringify(retainedObservations.auxiliary, null, 2)}\nDuring ordinary certification, an optional corrections array may explicitly withdraw or replace a retained auxiliary observation, including a repaired gap, even when corrects is null. Each entry has section (auxiliary), reference (the exact retained auxiliary reference), rationale and evidence in the closed evidence form. Independently check the repair and name its supporting records; fixed finding assessments alone do not withdraw auxiliary gaps. Omission keeps the observation, invalid or incomplete responses withdraw nothing, and current gaps still require routing. Corrections never accept an ignore, discharge a required repair or settle a canonical decision; assess every supplied finding separately.\n`;
  if (prior) brief.text += `\nCorrect the prior report, retaining completed checks and observations; return a complete replacement bound to this new request. Carry every retained observation unchanged, or include an optional corrections array whose entries have section (findings/assessments/coverage/auxiliary), reference (local key/finding_id/check_id or the retained auxiliary reference), rationale and evidence in the closed evidence form. Auxiliary observations omitted from prose carry forward automatically; to withdraw or replace one, explicitly correct its auxiliary reference with rationale and evidence. Each changed or withdrawn structured observation needs its own supported correction. Canonical findings still require assessments; a correction never accepts an ignore or deletes a canonical finding.\nRetained observations from all attempts:\n${JSON.stringify(retainedObservations, null, 2)}\nDiagnostics:\n${JSON.stringify(state.pending.problems, null, 2)}\nPrior report:\n${prior.stdout}\n`;
  const adjudicationBindings = findingIds.map(id => ({ id, fingerprint: fingerprint(graph.nodes.find(node => node.id === id).attributes.adjudication) }));
  return { request, impactIds, contract, codeState, knownFindings, adjudicationBindings, retainedObservations, reviewedSource: activeReview?.transcript_fingerprint || null, envelopeIds: brief.envelopeIds || [], preferredRung: correct ? state.pending.rung : null };
}

/**
 * Promote a clean initial `review` report directly to PASS when zero findings
 * (or only post-budget-routed non-criterion, unanswered findings), complete
 * met/routed coverage, zero open scope findings/repairs/ignores, and zero
 * non-controller gaps exist.
 */
// governs: B-da0626f8, B-6b88b770, B-a1038377, B-ea2306b3
function singlePassCleanAssessment(context, goalId, tx, subject, attempt, checked, routedNewFindings = []) {
  if (attempt.request.phase !== "review" || checked.code) return null;
  const routedKeys = new Set(routedNewFindings.map((entry) => entry.finding.key));
  if (checked.report.complete !== true || checked.report.findings.length !== routedKeys.size || attempt.knownFindings.length) return null;
  const rowCovered = (row) => row.result === "met"
    || (routedKeys.size > 0 && row.result === "findings" && Array.isArray(row.finding_refs) && row.finding_refs.length > 0
      && row.finding_refs.every((ref) => routedKeys.has(ref)));
  if (!checked.report.coverage.length || !checked.report.coverage.every(rowCovered)) return null;
  if (pendingAdjudications(tx.graph, subject === goalId ? null : subject).length) return null;
  const inScope = (node) => subject === goalId || node.attributes?.subject_id === subject || (node.attributes?.affected_node_ids || []).includes(subject);
  if (tx.nodesOfType("finding").some((node) => node.attributes?.blocking && !FINDING_CLOSED.includes(node.status) && inScope(node))) return null;
  const SETTLED_INDEPENDENT = new Set(["fixed", "missed_bar", "ignore_accepted", "carried", "carried_resolved", "waived"]);
  const priorFindings = tx.nodesOfType("finding").filter((node) => node.attributes?.review_id
    && (subject === goalId || node.attributes.subject_id === subject));
  if (priorFindings.some((node) => !(node.attributes?.post_budget_routed && !node.attributes?.blocking)
    && (!FINDING_CLOSED.includes(node.status) || !node.attributes.adjudication
      || !SETTLED_INDEPENDENT.has(node.attributes.independent_assessment?.disposition)))) return null;
  const repairs = requiredRepairs(tx.graph, subject === goalId ? null : subject);
  if (repairs.some((row) => !row.assessed)) return null;
  if (tx.nodesOfType("decision").some((node) => node.status === "pending" && node.attributes?.ignore_disagreement && (subject === goalId || node.attributes.ignore_disagreement.subject_id === subject))) return null;
  const scope = new Set(subject === goalId ? tx.graph.nodes.map((node) => node.id) : [subject, ...attempt.request.check_ids]);
  for (const row of repairs) scope.add(row.work.id);
  scope.delete(subject);
  if (unsettledCertificationReview(tx, scope, subject)) return null;
  const rawGaps = (checked.retained_observations?.auxiliary || []).filter((row) => row.section === "gaps").map((row) => row.value);
  const reviewGaps = certificationGaps(context, goalId, rawGaps);
  if (!reviewGaps.every((gap) => gap.resolved_by === "controller")) return null;
  const adjudicationBindings = priorFindings.map((node) => ({ id: node.id, fingerprint: fingerprint(node.attributes.adjudication) }));
  const aggregate = { failing: [], disputed: [], accepted_ignores: [], missed_bars: [], not_met: [], verdict: "PASS", result: "certified" };
  return { aggregate, gaps: reviewGaps, adjudicationBindings };
}

/**
 * Prepare catalog `.defect` updates and non-blocking deferred defect nodes for
 * post-budget findings/assessments that affect no criterion and no goal-answered
 * behavior. Validates all behavior writes up front; defers disk writes until commit.
 */
// governs: B-ea2306b3
function preparePostBudgetDefectRouting(context, tx, subject, catalogRecords, routedEntries) {
  if (!routedEntries.length) return { defects: [], pendingBehaviors: new Map() };
  const catalogById = new Map(catalogRecords.map((behavior) => [behavior.id, behavior]));
  const pendingBehaviors = new Map();
  const defects = [];
  const claim = controllerBlockingClaim(context, "certify run: post-budget finding affecting no criterion and no answered behavior filed as defect/deferred without failing the round", false);
  for (const { kind, item, findingNode, classification } of routedEntries) {
    const summary = (kind === "new_finding"
      ? String(item.summary || "").trim()
      : String(findingNode?.attributes?.summary ?? findingNode?.title ?? item.rationale ?? "").trim()) || item.finding_id;
    if (kind === "assessment" && findingNode?.attributes?.post_budget_routed) continue;
    const checkIds = [...new Set([
      ...(Array.isArray(item?.check_ids) ? item.check_ids : []),
      ...(Array.isArray(findingNode?.attributes?.check_ids) ? findingNode.attributes.check_ids : []),
    ].filter((id) => typeof id === "string"))];
    const impactTarget = item?.impact?.target_id ?? findingNode?.attributes?.impact?.target_id ?? null;
    const activeTargets = [...new Set(classification.behavior_ids)]
      .map((id) => catalogById.get(id))
      .filter((behavior) => behavior && behavior.status === "active");
    const filedBehaviorIds = [];
    const newlyFiledIds = [];
    const alreadyReportedIds = [];
    for (const behavior of activeTargets) {
      filedBehaviorIds.push(behavior.id);
      const current = pendingBehaviors.get(behavior.id) || behavior;
      if (current.defect) {
        alreadyReportedIds.push(behavior.id);
        continue;
      }
      const filed = {
        ...current,
        updated_at: context.now,
        defect: {
          report: summary,
          reported_by: context.actor,
          at: context.now,
          goal_id: tx.goal.id,
        },
      };
      validBehavior(context, filed, "reported");
      pendingBehaviors.set(behavior.id, filed);
      newlyFiledIds.push(behavior.id);
    }
    const targetStatus = filedBehaviorIds.length ? "carried" : "pending";
    const filedAttrs = filedBehaviorIds.length
      ? { carried_to: filedBehaviorIds[0], carried_at: context.now }
      : {};
    let node;
    if (kind === "new_finding") {
      node = tx.addNode("finding", summary, {
        status: targetStatus,
        attributes: {
          classification: "defect",
          blocking: false,
          summary,
          subject_id: subject,
          post_budget_routed: true,
          deferred_post_budget: true,
          report_key: item.key,
          check_ids: item.check_ids,
          impact: item.impact,
          review_evidence: item.evidence,
          affected_node_ids: (item.check_ids || []).filter((id) => tx.graph.nodes.some((candidate) => candidate.id === id)),
          filed_behavior_ids: filedBehaviorIds,
          ...filedAttrs,
          blocking_claim: claim,
        },
      });
    } else {
      const priorAdjudication = findingNode.attributes?.adjudication ? structuredClone(findingNode.attributes.adjudication) : null;
      const findingTransitions = transitionsFor("finding");
      if (findingNode.status !== targetStatus) {
        if (transitionAllowed(findingTransitions, findingNode.status, targetStatus)) {
          tx.setStatus(findingNode.id, targetStatus);
        } else if (findingNode.status !== "pending"
          && transitionAllowed(findingTransitions, findingNode.status, "pending")
          && transitionAllowed(findingTransitions, "pending", targetStatus)) {
          tx.setStatus(findingNode.id, "pending");
          tx.setStatus(findingNode.id, targetStatus);
        } else {
          findingNode.status = targetStatus;
          findingNode.updated_at = context.now;
          tx.changes.push(`~node ${findingNode.id} -> ${targetStatus}`);
        }
      }
      const { carried_to: _oldCarriedTo, carried_at: _oldCarriedAt, carry_reason: _oldCarryReason, ...baseAttrs } = findingNode.attributes || {};
      findingNode.attributes = {
        ...baseAttrs,
        classification: "defect",
        blocking: false,
        post_budget_routed: true,
        deferred_post_budget: true,
        filed_behavior_ids: filedBehaviorIds,
        ...filedAttrs,
        blocking_claim: claim,
      };
      if (targetStatus === "carried" && findingNode.attributes?.review_id) {
        syncCarriedReviewDisposition(tx, findingNode);
      } else if (targetStatus === "pending" && findingNode.attributes?.review_id && !findingNode.attributes.adjudication) {
        findingNode.attributes.adjudication = priorAdjudication || {
          disposition: "carried",
          rationale: claim.reason,
          evidence: [`Post-budget deferred on ${findingNode.id}`],
          actor: context.actor,
          recorded_at: context.now,
        };
      }
      tx.changes.push(`~node ${findingNode.id} post_budget_routed -> ${filedBehaviorIds.length ? filedBehaviorIds.join(",") : "deferred"}`);
      node = findingNode;
    }
    defects.push({
      finding_id: node.id,
      ...(kind === "new_finding" && item.key ? { report_key: item.key } : {}),
      summary,
      disposition: filedBehaviorIds.length ? "filed" : "deferred",
      filed_behavior_ids: filedBehaviorIds,
      newly_filed_behavior_ids: newlyFiledIds,
      already_reported_behavior_ids: alreadyReportedIds,
      check_ids: checkIds,
      ...(impactTarget ? { target_id: impactTarget } : {}),
    });
  }
  return { defects, pendingBehaviors };
}

/** Restore each snapshotted catalog behavior file back to its pre-write bytes. */
// governs: B-ea2306b3
function restorePostBudgetSnapshots(snapshots) {
  for (const [filePath, previous] of snapshots) restoreBytes(filePath, previous);
}

/** Write validated catalog `.defect` records atomically with GoalTx commit rollback protection. */
// governs: B-ea2306b3
function commitWithPostBudgetDefects(context, tx, routed, eventType, eventPayload) {
  const snapshots = [];
  if (!context.dryRun && routed.pendingBehaviors.size) {
    for (const id of routed.pendingBehaviors.keys()) {
      snapshots.push([paths.behavior(context.workspace, id), readBytesIfPresent(paths.behavior(context.workspace, id))]);
    }
    try {
      for (const record of routed.pendingBehaviors.values()) writeBehavior(context, record);
    } catch (error) {
      restorePostBudgetSnapshots(snapshots);
      throw error;
    }
  }
  let committed;
  try {
    committed = tx.commit(eventType, eventPayload);
  } catch (error) {
    if (snapshots.length) restorePostBudgetSnapshots(snapshots);
    throw error;
  }
  const unrewritten = [];
  if (!context.dryRun) {
    for (const id of routed.pendingBehaviors.keys()) unrewritten.push(...rewriteAffectedGoalDocuments(context.workspace, id));
  }
  return { ...committed, ...unreadableGoals(unrewritten) };
}

/** Retain every returned report; admit clean single-pass reviews or complete finding reviews atomically. */
// governs: B-da0626f8, B-d7b159f9, B-e5a20a86, B-e9f7a55d, B-08aedf05, B-a1038377, B-c72d058d, B-6b88b770, B-ea2306b3
function importReview(context, goalId, attempt, invocation) {
  const { result, briefFingerprint, transcriptFingerprint, rung } = invocation;
  const checked = validateReviewReport(result.stdout, { ...attempt.request, impact_ids: attempt.impactIds, envelope_ids: attempt.envelopeIds, known_findings: attempt.knownFindings, retained_observations: attempt.retainedObservations });
  const subject = attempt.request.subject_id;
  const mayNeedCarryLock = !checked.code && existsSync(paths.goal(context.workspace, goalId)) && (() => {
    try {
      const preGoal = readJson(paths.goal(context.workspace, goalId));
      const preGraph = readJson(paths.graph(context.workspace, goalId));
      const preEvents = loadEvents(paths.goalEvents(context.workspace, goalId));
      if (preEvents.errors.length || !roundBudgetState(preGoal, preGraph, preEvents.events, subject).spent) return false;
      return checked.report.findings.length > 0
        || (attempt.request.phase === "certify" && checked.report.assessments.some((a) => a.disposition === "still_failing"));
    } catch {
      return false;
    }
  })();
  const runImport = () => {
    const tx = new GoalTx(context, goalId);
    const old = tx.events.find(event => event.type === "certification.reviewed" && event.payload?.request?.request_id === attempt.request.request_id && event.payload?.transcript_fingerprint === transcriptFingerprint);
    if (old) return { ok: true, command: "certify run", goal_id: goalId, phase: "review", verdict: null, applied: false, finding_ids: old.payload.finding_ids };
    const reportPath = join(paths.reviewsRoot(context.workspace, goalId), `${attempt.request.request_id}.report.json`);
    const payload = {
      subject_id: subject, request: attempt.request, head_commit: currentHead(context.workspace) || null,
      contract_fingerprint: attempt.contract, code_fingerprint: attempt.codeState,
      adjudication_bindings: attempt.adjudicationBindings,
      brief_fingerprint: briefFingerprint, transcript_fingerprint: transcriptFingerprint,
      report_path: relative(context.workspace, reportPath), rung,
      ...(attempt.reviewedSource ? { auxiliary_predecessor: attempt.reviewedSource } : {}),
    };
    if (!context.dryRun) writeCertificationRecord(context, reportPath, { ...payload, stdout: result.stdout, stderr: result.stderr, exit_code: result.status, report: checked.report, problems: checked.problems, retained_observations: checked.retained_observations });
    if (checked.code) {
      tx.commit("certification.report-returned", { ...payload, problems: checked.problems });
      const details = { problems: checked.problems, transcript_fingerprint: transcriptFingerprint, report_path: payload.report_path, rung };
      if (checked.code === "certification_report_invalid") fail("certification_report_invalid", "The review report requires correction; no verdict or receipt was created", details);
      fail("certification_report_incomplete", "The review report requires correction; no verdict or receipt was created", details);
    }
    const budgetState = roundBudgetState(tx.goal, tx.graph, tx.events, subject);
    const catalogRecords = budgetState.spent ? readableBehaviors(context.workspace).records : [];
    const answeredBehaviors = budgetState.spent ? goalAnsweredBehaviors(context.workspace, tx, catalogRecords) : null;
    const routedNewFindings = [];
    const unroutedNewFindings = [];
    for (const finding of checked.report.findings) {
      const classification = budgetState.spent ? classifyPostBudgetFinding(tx, answeredBehaviors, finding, null) : null;
      if (classification?.routable) routedNewFindings.push({ finding, classification });
      else unroutedNewFindings.push(finding);
    }
    const gaps = assessedCertificationGaps(context, goalId, checked, routedNewFindings.length);
    const singlePass = singlePassCleanAssessment(context, goalId, tx, subject, attempt, checked, routedNewFindings);
    if (singlePass) {
      const routed = preparePostBudgetDefectRouting(context, tx, subject, catalogRecords, routedNewFindings.map((entry) => ({
        kind: "new_finding", item: entry.finding, findingNode: null, classification: entry.classification,
      })));
      const assessmentPayload = {
        ...payload, adjudication_bindings: singlePass.adjudicationBindings, protocol: attempt.request.protocol, phase: attempt.request.phase,
        single_pass: true, report: checked.report, auxiliary: checked.retained_observations.auxiliary, ...singlePass.aggregate,
        gaps: singlePass.gaps, decision_ids: [],
        ...(routed.defects.length ? { post_budget_filed_defects: routed.defects } : {}),
      };
      const committed = commitWithPostBudgetDefects(context, tx, routed, "certification.assessed", assessmentPayload);
      return { assessment: assessmentPayload, aggregate: singlePass.aggregate, ...(committed.unreadable_goals ? { unreadable_goals: committed.unreadable_goals } : {}) };
    }
    if (attempt.request.phase === "certify" && !unroutedNewFindings.length) {
      for (const assessment of checked.report.assessments) {
        const finding = tx.node(assessment.finding_id);
        finding.attributes.independent_assessment = { ...assessment, transcript_fingerprint: transcriptFingerprint };
        if (assessment.disposition === "missed_bar" && finding.status !== "ignored") finding.status = "ignored";
      }
      const decisionIds = requestIgnoreDecisions(tx, { ...payload, report: checked.report, ...checked.aggregate });
      const accepted = decisionIds.filter(id => tx.node(id).status === "resolved" && tx.node(id).attributes.choice === "accept the ignore").map(id => tx.node(id).attributes.ignore_disagreement.finding_id);
      const disputed = checked.aggregate.disputed.filter(id => !accepted.includes(id));
      const repairs = requiredRepairs(tx.graph, subject === goalId ? null : subject);
      for (const row of repairs) {
        const independent = checked.report.assessments.find(a => a.finding_id === row.work.attributes.required_repair.finding_id);
        if (row.ready && ["fixed", "missed_bar"].includes(independent?.disposition)) tx.node(row.work.attributes.required_repair.finding_id).attributes.independent_assessment.repair_evidence_id = row.evidence.id;
      }
      const routedAssessments = budgetState.spent
        ? checked.report.assessments
            .filter((assessment) => assessment.disposition === "still_failing" && !tx.node(assessment.finding_id).attributes?.post_budget_routed)
            .map((assessment) => ({ assessment, findingNode: tx.node(assessment.finding_id), classification: classifyPostBudgetFinding(tx, answeredBehaviors, assessment, tx.node(assessment.finding_id)) }))
            .filter((entry) => entry.classification.routable)
        : [];
      const routedAssessmentIds = new Set(routedAssessments.map((entry) => entry.assessment.finding_id));
      const routed = preparePostBudgetDefectRouting(context, tx, subject, catalogRecords, [
        ...routedAssessments.map((entry) => ({ kind: "assessment", item: entry.assessment, findingNode: entry.findingNode, classification: entry.classification })),
        ...routedNewFindings.map((entry) => ({ kind: "new_finding", item: entry.finding, findingNode: null, classification: entry.classification })),
      ]);
      const failing = checked.aggregate.failing.filter((id) => !routedAssessmentIds.has(id));
      const notMet = [...new Set(attempt.knownFindings
        .filter((finding) => failing.includes(finding.id))
        .flatMap((finding) => finding.check_ids)
        .filter((id) => /^(SC|CON|WORK)-/.test(id)))];
      const humanDecisions = accepted.length && !disputed.length && !failing.length
        ? decisionIds.filter(id => tx.node(id).attributes.choice === "accept the ignore" && !tx.node(id).attributes.agent_resolution).map(id => ({ decision_id: id, finding_id: tx.node(id).attributes.ignore_disagreement.finding_id, choice: "accept the ignore", answered_by: tx.node(id).attributes.answered_by }))
        : [];
      const agentDecisions = accepted.length
        ? decisionIds.filter(id => tx.node(id).attributes.choice === "accept the ignore" && tx.node(id).attributes.agent_resolution).map(id => ({ decision_id: id, finding_id: tx.node(id).attributes.ignore_disagreement.finding_id, resolution: tx.node(id).attributes.agent_resolution }))
        : [];
      const baseResult = failing.length ? "substantive_failure"
        : disputed.length ? "awaiting_decision"
        : agentDecisions.length ? "resolved_ignores"
        : humanDecisions.length ? "human_accepted"
        : checked.report.assessments.some(a => a.disposition === "missed_bar") ? "missed_bar"
        : "certified";
      const aggregate = {
        ...checked.aggregate,
        failing,
        not_met: notMet,
        disputed,
        verdict: failing.length ? "FAIL" : disputed.length ? null : "PASS",
        result: baseResult,
        ...(humanDecisions.length ? { human_decisions: humanDecisions } : {}),
        ...(agentDecisions.length ? { agent_decisions: agentDecisions } : {}),
      };
      if (effectiveGapVerdict(aggregate.verdict, gaps) !== aggregate.verdict) {
        aggregate.verdict = effectiveGapVerdict(aggregate.verdict, gaps);
        aggregate.result = "gaps_routed_back";
      }
      const adjudicationBindings = attempt.request.finding_ids.map((id) => ({
        id,
        fingerprint: fingerprint(tx.node(id).attributes.adjudication),
      }));
      const assessmentPayload = {
        ...payload, adjudication_bindings: adjudicationBindings, report: checked.report, auxiliary: checked.retained_observations.auxiliary, ...aggregate,
        gaps, decision_ids: decisionIds,
        ...(routed.defects.length ? { post_budget_filed_defects: routed.defects } : {}),
      };
      const committed = commitWithPostBudgetDefects(context, tx, routed, "certification.assessed", assessmentPayload);
      return { assessment: assessmentPayload, aggregate, ...(committed.unreadable_goals ? { unreadable_goals: committed.unreadable_goals } : {}) };
    }
    const routed = preparePostBudgetDefectRouting(context, tx, subject, catalogRecords, routedNewFindings.map((entry) => ({
      kind: "new_finding", item: entry.finding, findingNode: null, classification: entry.classification,
    })));
    const review = tx.addNode("review", `Completed reviewer pass for ${subject}`, { status: "verified", attributes: { ...payload, protocol: attempt.request.protocol, coverage: checked.report.coverage, assessments: checked.report.assessments } });
    const mapping = Object.create(null);
    for (const finding of unroutedNewFindings) {
      const node = tx.addNode("finding", finding.summary, { status: "pending", attributes: {
        classification: "defect", blocking: false, summary: finding.summary, subject_id: subject,
        review_id: review.id, report_key: finding.key, check_ids: finding.check_ids,
        impact: finding.impact, review_evidence: finding.evidence,
        affected_node_ids: finding.check_ids.filter(id => tx.graph.nodes.some(node => node.id === id)),
        blocking_claim: controllerBlockingClaim(context, "review: a completed reviewer pass records its findings for adjudication, not blocking", false),
      } });
      mapping[finding.key] = node.id;
      tx.addEdge(node.id, review.id, "derived_from");
    }
    review.attributes.finding_map = mapping;
    const findingIds = [...new Set([...tx.graph.nodes.filter(node => node.type === "finding" && node.attributes?.review_id && !node.attributes?.post_budget_routed && node.attributes.subject_id === subject).map(node => node.id), ...Object.values(mapping)])];
    const committed = commitWithPostBudgetDefects(context, tx, routed, "certification.reviewed", {
      ...payload, review_id: review.id, finding_ids: findingIds, finding_map: mapping,
      ...(routed.defects.length ? { post_budget_filed_defects: routed.defects } : {}),
    });
    return {
      ...committed, command: "certify run", phase: attempt.request.phase, subject_id: subject, verdict: null, result: "adjudication_required",
      transcript_fingerprint: transcriptFingerprint, finding_ids: findingIds, report_path: payload.report_path, stdout: result.stdout,
      ...(routed.defects.length ? { post_budget_filed_defects: routed.defects } : {}),
      ...(committed.unreadable_goals ? { unreadable_goals: committed.unreadable_goals } : {}),
    };
  };
  return mayNeedCarryLock ? withCarryLock(context, runImport) : runImport();
}

/** Only a completed assessment may rerun gates from retained report observations. */
// governs: B-6b88b770, B-ea2306b3
function assessedCertificationGaps(context, goalId, checked, routedNewFindingCount = 0) {
  if (!checked.aggregate || checked.report.findings.length !== routedNewFindingCount) return [];
  return certificationGaps(context, goalId, (checked.retained_observations.auxiliary || []).filter(row => row.section === "gaps").map(row => row.value));
}

/** Closed owner prefixes, plain or code-span-wrapped, retain unknown forms for a person; gate repairs run once per round. */
// governs: B-6b88b770, B-f0d5f127
function certificationGaps(context, goalId, texts) {
  const gaps = texts.map(parseGapOwner);
  if (!gaps.some(gap => gap.owner === "gates")) return gaps;
  const head = currentHead(context.workspace);
  const results = gatesAtHeadLines(context, goalId, true);
  const passed = head && currentHead(context.workspace) === head
    && (results.some(line => /^tests: RUN-[^;]+; (?:exit-status-only pass \(test counts unavailable\)|\d+ passed, 0 failed \(\d+ tests\); pass); evidence EVD-\d+(?:; dirty checkout)?$/.test(line))
      || registryGatePassed(results))
    && (!results.some(line => line.startsWith("surfaces check:")) || results.includes("surfaces check: ok"))
    && (!results.some(line => line.startsWith("validate.mjs --ci:")) || results.includes("validate.mjs --ci: exit 0, 0 errors"))
    && (!results.some(line => line.startsWith("contract:")) || results.includes("contract: ok (stale: false)"));
  return gaps.map(gap => gap.owner !== "gates" ? gap : passed
    ? { ...gap, resolved_by: "controller", gate_results: results }
    : { ...gap, owner: "coder", text: `${gap.text}\n${results.filter(Boolean).join("\n")}`, gate_results: results });
}

// governs: B-9da8d4a1
function enforceCertifySessionAdmission(context, goalId, subject) {
  const { record, status, details } = admissionSession(context, goalId);
  const active = record.active_action;
  const inherited = process.env.GDD_SESSION_ID === record.id && process.env.GDD_SESSION_ACTION === active?.id;
  const delegated = inherited && active.command === "run" && active.role === "certifier"
    && active.goal_id === goalId && active.subject === subject
    && (!active.delegated || active.delegated_pid === process.pid);
  if (!delegated) {
    if (record.state === "checkpoint_wait") fail("checkpoint_waiting", "The checkpoint is reported; run session continue unless a person is awaited", { ...details, continue: `gdd session continue --session ${record.id} --actor WHO` });
    if (status.checkpoint_due) fail("checkpoint_due", "Finish the admitted action, report the checkpoint and await continuation", details);
    if (active) fail("session_busy", "Another bounded action is already admitted", { ...details, active_action: active });
  }
}

/**
 * Refuse `round_cap_reached` and open or reuse a person-only decision once counted
 * FAIL rounds reach 3x the goal's risk budget plus any granted rounds.
 */
// governs: B-27abf4e6, B-ea2306b3
function enforceRoundCap(context, goalId, workNamed) {
  const txCap = new GoalTx(roundContext(context), goalId);
  const workNode = workNamed ? txCap.node(workNamed, { required: false }) : null;
  const capSubject = workNode?.id || workNamed || goalId;
  const capState = roundBudgetState(txCap.goal, txCap.graph, txCap.events, capSubject);
  if (!capState.cap_reached) return;
  let capDecisionId = capState.pending_cap?.id || null;
  if (!capDecisionId) {
    const capInfo = { subject_id: capSubject, used: capState.used, base: capState.hard_cap_base, hard_cap: capState.hard_cap };
    const question = `Certification FAIL rounds on ${capSubject} reached the 3x hard cap (${capState.used} of ${capState.hard_cap}). Grant more rounds, narrow the criterion, or file the remainder as defects?`;
    const decision = txCap.addNode("decision", question, {
      status: "pending",
      attributes: {
        question, trigger: "material_intent_change", options: [...ROUND_BUDGET_OPTIONS], recommendation: null, choice: null, routing: "person", round_cap: capInfo,
      },
    });
    const pausesOnlyBlocked = workNode && txCap.goal.authority?.autonomous && !txCap.goal.authority.autonomous.revoked_at;
    if (workNode) txCap.addEdge(workNode.id, decision.id, "blocked_by");
    if (txCap.goal.status === "active" && !pausesOnlyBlocked) txCap.setGoalStatus("awaiting_human");
    txCap.commit("decision.requested", {
      node_id: decision.id, question, trigger: "material_intent_change", options: [...ROUND_BUDGET_OPTIONS], routing: "person", round_cap: capInfo,
    });
    capDecisionId = decision.id;
  }
  fail("round_cap_reached", `Certification FAIL rounds on ${capSubject} reached the 3x hard cap (${capState.used} of ${capState.hard_cap}); answer ${capDecisionId} with decide answer --rounds N`, {
    decision_id: capDecisionId, subject_id: capSubject, used: capState.used, base: capState.hard_cap_base, hard_cap: capState.hard_cap,
  });
}

// governs: B-9da8d4a1, B-27abf4e6, B-ea2306b3, B-2831eff1, B-2d7ecf0f, B-8df4ebe5, B-bd51e5aa, B-c32c3ea6, B-52bf3e6e, B-455ae5d0, B-6b8902cc, B-7fbb3069, B-9af66546, B-81af7f1c, B-4aebd342, B-661e24d4, B-1f2cb8d1, B-41da9943, B-31af6fc8, B-2509674a, B-5ee48c5d, B-e5f98383, B-da0626f8, B-7b5636b7, B-08aedf05, B-d7b159f9, B-e5a20a86, B-e9f7a55d, B-c72d058d, B-5257b547, B-b65aa9ac, B-6b88b770, B-6f8ed47f
function certifyRunOnce(context, omittedRungs) {
  if (context.dryRun) fail("certification_dry_run_unsupported", "certify run does not support --dry-run: no reviewer is invoked and no certification records or receipt are written; use certify brief to inspect the subject, then run certify run without --dry-run for certification", {});
  const goalId = resolveGoalId(context);
  const actionSubject = one(context.flags, "work", null) || goalId;
  // Session admission runs first read-only so checkpoint_waiting, checkpoint_due,
  // session_time_unknown and session_busy stop before per-goal dispatch,
  // failing-before or close gates without mutating session history on refusal (B-9da8d4a1).
  enforceCertifySessionAdmission(context, goalId, actionSubject);
  // prepareReview authenticates a named correction before invoking its reviewer.
  if (bool(context.flags, "sweep") || !optionalValue(context.flags, "correct-report")) {
    requireDispatchDisposition(context, goalId, one(context.flags, "work", null), { ignorePendingRoundCapSubject: bool(context.flags, "sweep") ? null : actionSubject });
  }
  // A sweep's cap is checked before the reviewer: with no configuration at
  // all, the refusal a sweep caller needs is `sweep_batch_unconfigured`, whose
  // fix names the reviewer, the invocation and the cap in one configure.
  if (bool(context.flags, "sweep")) sweepBatchChars(context);
  const resolved = configuredReviewer(context);
  if (resolved === null) {
    fail("certifier_not_configured", "no certifier is configured; run `gdd certify configure --reviewer --invoke --approved-by` first (add --scope repository to configure every worktree of this repository)", {});
  }
  const { config, source: certificationConfigSource } = resolved;
  // Re-validated in requireReviewerFields; absent means no timeout (B-c32c3ea6).
  const timeoutMs = config.timeout_ms;
  if (bool(context.flags, "sweep") || one(context.flags, "work", null)) {
    enforceFailingBeforeRecorded(context, goalId);
  } else {
    enforceCloseGatesBeforeCertification(context, goalId, { sessionAdmitted: true });
  }
  return withSessionAction(context, goalId, { command: "certify run", subject: actionSubject }, (sessionEnv) => {
  // No reviewer is invoked, and no brief is built, once the subject's FAIL
  // rounds reach its 3x hard cap.
  const workNamed = bool(context.flags, "sweep") ? sweepWorkId(context, goalId, { required: true }) : one(context.flags, "work");
  if (!bool(context.flags, "sweep")) enforceRoundCap(context, goalId, workNamed);

  // `--sweep --sweep-batch k` hands the reviewer one batch of the consistency
  // sweep instead of the goal's contract; the receipt, the evidence it
  // admits, and the single-use rule are exactly the same, keyed by the same
  // `${goal}:${work}` subject (S10).
  let brief;
  if (bool(context.flags, "sweep")) {
    const k = sweepBatchNumber(context);
    const workId = sweepWorkId(context, goalId, { required: true });
    const plan = sweepPlan(context, goalId, workId);
    if (k === null) fail("missing_argument", "--sweep-batch names which batch of the sweep the reviewer judges; `certify brief --sweep` reports how many there are", { flag: "sweep-batch", batches: plan.batches.length });
    brief = sweepBatchBrief(context, goalId, workId, plan, k);
    // One work item certifies exactly one batch (S10: "each batch is a
    // separate work item"). The receipt is keyed goal:work, so a second batch
    // run against the same work item would overwrite the first's receipt and
    // the two batches would no longer be separately represented. A work item
    // already bound to another batch -- by a live receipt, or by certification
    // evidence it already carries -- refuses.
    const bound = sweepBatchBoundTo(context, goalId, workId);
    if (bound !== null && bound !== k) {
      fail("work_already_batched", `${workId} already certifies sweep batch ${bound}; add a work item per batch with \`work add\` and name that one`, { work_id: workId, bound_batch: bound, requested_batch: k });
    }
  } else {
    brief = assembleCertificationBrief(context, goalId);
  }
  const reviewAttempt = bool(context.flags, "sweep") ? null : prepareReview(context, goalId, brief);
  const subject = brief.workId || goalId;
  const round = certificationRound(context, goalId, subject);
  const rotation = certifierRotation(context, round);

  // The wording the brief carries, read now: a correction binds to what the
  // reviewer read, not to whatever the goal says when the reviewer answers.
  const wordingRead = goalWording(readJson(paths.goal(context.workspace, goalId)));
  // The round starts in the goal's own log when the reviewer is invoked, so
  // the cost sheet can read the reviewer's wait from canonical state.
  if (!context.dryRun) recordStartedRound(context, goalId, subject, rotation);
  const briefPath = join(tmpdir(), `gdd-certify-brief-${randomUUID()}.md`);
  writeFileSync(briefPath, brief.text, "utf8");
  const acpMetaDir = mkdtempSync(join(tmpdir(), "gdd-certify-acp-"));
  const ladder = certifierLadder(context);
  let result;
  try {
    // The invocation template is an adopter-authored, --approved-by-recorded
    // shell command line, not attacker input - the same trust boundary
    // --legacy-source and --approved-by already extend elsewhere. A plain
    // execFileSync(file, args) cannot express "grok -p {brief} --always-approve"
    // without inventing a quoting/parsing scheme this plan does not specify.
    // Each path goes in as one shell word, quoted as sliceCommands quotes a
    // plan path, so a space or quote in the workspace or TMPDIR never splits it.
    const word = (text) => (/^[A-Za-z0-9._\/-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);
    result = spawnCertifier(config.invoke.split("{brief}").join(word(briefPath)).split("{workspace}").join(word(context.workspace)), {
      encoding: "utf8", maxBuffer: CERTIFY_MAX_BUFFER,
      ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}),
      // The round, for the bundled script to hand `models resolve --round`;
      // a reviewer that ignores it is unaffected. GDD_CERTIFY_ACP_META_DIR
      // collects per-attempt ACP sidecars for direct sessionId ingestion.
      env: { ...sessionEnv, GDD_CERTIFY_ROUND: String(round), GDD_CERTIFY_PREFERRED_RUNG: JSON.stringify(reviewAttempt?.preferredRung ?? null), GDD_CERTIFY_OMIT_RUNGS: JSON.stringify(omittedRungs), GDD_CERTIFY_ACP_META_DIR: acpMetaDir },
    });
  } finally {
    rmSync(briefPath, { force: true });
    // Read before any refusal below and before cleanup: a round that failed
    // or fell through still spent its tokens.
    syncCertifierAcpSessions(context, { metaDir: acpMetaDir, goalId, nodeId: brief.workId || null, round });
    rmSync(acpMetaDir, { recursive: true, force: true });
  }

  if ((result.error || result.status !== 0) && !(reviewAttempt && String(result.stdout).split(/\r?\n/).some(line => line.endsWith("GDD_REPORT_BEGIN")))) {
    const reason = result.error?.code === "ETIMEDOUT" ? "timed out" : `exited ${result.status}`;
    // The reviewer's stderr is its only account of the failure -- certify.sh
    // names there each repository difference a rung made -- so it is shown.
    // Only the tail: a reviewer may write megabytes before it dies, and the
    // account of why it died is at the end.
    const stderrText = String(result.stderr ?? "").trim();
    const stderrTail = stderrText.length > 4000 ? stderrText.slice(-4000) : stderrText;
    fail("certifier_unreachable", `the stored reviewer ${reason}`, {
      reviewer: config.reviewer,
      ...(result.error ? { error: result.error.code } : { exit_code: result.status }),
      stderr: stderrTail,
      ...(stderrTail === stderrText ? {} : { stderr_truncated: stderrText.length }),
    });
  }

  const briefFingerprint = `sha256:${fingerprint({ text: brief.text })}`;
  // Over the in-memory stderr, before it is written: the file below is a
  // copy of these bytes, so any reader recomputes the same digest from it.
  const transcriptFingerprint = `sha256:${fingerprint({ stdout: result.stdout, stderr: result.stderr, exit_code: result.status })}`;
  const stderrLog = writeReviewerStderr(context, goalId, brief.workId || "goal", result.stderr);
  // The receipt's clock starts when the reviewer answers, not when this
  // command started: with no reviewer timeout a review can outlast the
  // 30-minute TTL, and a receipt stamped from the start time would arrive
  // already expired (B-8df4ebe5). Advance the supplied clock by the exact
  // elapsed milliseconds, including preparation, just as proposal assessment
  // does. Events and expiry share this instant without rounding either end.
  let nowMs = Date.parse(context.now) + Math.max(0, Date.now() - context.nowReadMs);
  let answeredAt = new Date(nowMs).toISOString();
  const tokens = reviewerTokens(result.stdout, result.stderr);
  const rung = reviewerRung(result.stderr, ladder);
  const notTried = reviewerNotTried(result.stderr, ladder);
  const lines = [
    `Certifier: ${config.reviewer}`,
    `Config: ${certificationConfigSource.source} (${certificationConfigSource.path})`,
    ...(rung ? [`Rung: ${announcedRungText(rung)}`] : []),
    ...(notTried.length ? [`Not tried: ${notTried.map(announcedRungText).join(", ")}`] : []),
    `Round: ${round}`,
    ...(rotation ? [`Rotation: starts on ${describeRung(rotation.start_rung)} (rung ${rotation.start_index}, rotate ${rotation.rotate.join(", ")})`] : []),
    `Exit code: ${result.status}`, "",
    "--- stdout ---", result.stdout || "(empty)", "",
    "--- stderr ---", `${stderrLog.stderr_path} (${stderrLog.stderr_bytes} bytes)`,
  ];
  let assessment = null;
  let unreadableImportGoals = [];
  if (reviewAttempt) {
    const imported = importReview({ ...context, now: answeredAt }, goalId, reviewAttempt, { result, briefFingerprint, transcriptFingerprint, rung: reviewerRung(result.stderr, certifierLadder(context)) });
    if (!imported.aggregate) return { ...imported, reviewer: config.reviewer, certification_source: certificationConfigSource, exit_code: result.status, stdout: result.stdout, ...stderrLog, tokens, rung, not_tried: notTried, round, rotation, applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}), render: `${lines.join("\n")}\n` };
    assessment = imported.assessment;
    unreadableImportGoals = imported.unreadable_goals || [];
  }
  const receipts = pruneCertifyReceipts(readCertifyReceipts(context.workspace), nowMs);
  // governs: B-08aedf05
  const auxiliaryValues = section => assessment
    ? (assessment.auxiliary || []).filter(row => row.section === section).map(row => row.value)
    : auxiliaryObservations(result.stdout, { envelope_ids: brief.envelopeIds || [] }).filter(row => row.section === section).map(row => row.value);
  const gaps = assessment?.gaps ?? certificationGaps(context, goalId, auxiliaryValues("gaps"));
  // Gate repairs can outlast a receipt's TTL; start its clock after they finish.
  nowMs = Date.parse(context.now) + Math.max(0, Date.now() - context.nowReadMs);
  answeredAt = new Date(nowMs).toISOString();
  const proposedVerdict = assessment ? assessment.verdict : reviewerVerdict(result.stdout);
  const receipt = {
    gaps,
    goal_id: goalId,
    work_id: brief.workId || null,
    brief_fingerprint: briefFingerprint,
    transcript_fingerprint: transcriptFingerprint,
    ...certifyReceiptIssue(answeredAt),
    created_at: answeredAt,
    expires_at: new Date(nowMs + CERTIFY_RECEIPT_TTL_MS).toISOString(),
    consumed_by_operation_id: null,
    // Where the tree stood when the reviewer read it, and what the reviewer
    // said: the next round's brief diffs from this commit and carries this
    // stdout as the previous round (S6). null outside a git repository.
    head_commit: currentHead(context.workspace) || null,
    // Which reviewer config applied -- override, checkout or repository --
    // and its path, so a receipt says which certifier a worktree used.
    certification_source: certificationConfigSource,
    stdout: result.stdout,
    tokens,
    // Which certifier rung answered, when the bundled script announced one
    // on stderr; null for a reviewer that says nothing about it. Beside it,
    // the rungs after it the script announced as not tried; [] when none.
    rung,
    not_tried: notTried,
    // Which round of this subject this was, and the certifier rotation the
    // ladder declared for it (null when it declares none): which rung the
    // round started on, and why.
    round,
    rotation,
    // Each `AMENDMENT <event>: SERVES | DOES NOT SERVE` line the reviewer
    // wrote about an agent's criterion amendment (S6); [] when none.
    // Verdicts from earlier rounds are carried unless this round judged the
    // same amendment again, so a SERVES reaches the closing report and a
    // DOES NOT SERVE keeps refusing a passing certification.
    // The agent decisions this round's brief covered, by id: the next
    // round's brief lists every decision not among them.
    decisions_briefed: brief.decisionsBriefed || [],
    // Each carries when it was judged, so a report reading several receipts
    // keeps the newest judgement rather than whichever receipt it read last.
    amendment_verdicts: carriedAmendmentVerdicts(readCertifyLast(context.workspace)[`${goalId}:${subject}`],
      auxiliaryValues("amendment_verdicts").map((item) => ({ ...item, judged_at: answeredAt }))),
    // Which sweep batch this receipt certifies, when it is a sweep run: the
    // binding `sweepBatchBoundTo` reads, and what `evidence record` copies
    // onto the certification evidence so the binding outlives the receipt.
    ...(brief.batch !== undefined ? { sweep_batch: brief.batch } : {}),
    // What the reviewer listed under `Out of envelope (non-blocking)`: cases
    // it could reproduce only outside the brief's operating envelope, each
    // with the entry it falls outside (null when the line names no entry of
    // this brief's envelope). Recorded for a person to read; nothing gates on
    // them.
    out_of_envelope: auxiliaryValues("out_of_envelope"),
    // What the reviewer listed under `Scope gaps (for decision)`: input an
    // ordinary user would supply that the brief's Input forms leave out.
    // Copied onto the certification evidence, where each raises a decision
    // that holds the goal until a person answers it.
    scope_gaps: auxiliaryValues("scope_gaps"),
    // The verdict line as read here (null when none), the ids the reviewer
    // marked NOT MET, what it listed as minor, and its notes: the notes go
    // onto the certification evidence for Before you accept.
    ...(assessment ? {
      protocol: "gdd-certification/1",
      phase: assessment.phase || "certify",
      raw_verdict: assessment.single_pass ? "PASS" : assessment.report.proposed_verdict,
      ...(assessment.single_pass ? { single_pass: true } : {}),
      assessment,
      result: assessment.result,
      ...(assessment.post_budget_filed_defects?.length ? { post_budget_filed_defects: assessment.post_budget_filed_defects } : {}),
    } : {}),
    verdict: effectiveGapVerdict(proposedVerdict, gaps),
    not_met: assessment ? assessment.not_met : notMetIds(result.stdout),
    minor_findings: auxiliaryValues("minor_findings"),
    notes: auxiliaryValues("notes"),
    // What the reviewer listed under `Wording corrections`, each read in its
    // closed form and bound to the wording it read: the fingerprint of the
    // item's statement as this round's brief carried it.
    wording_corrections: correctionsAsRead(wordingRead, auxiliaryValues("wording_corrections")),
  };
  if (assessment && !receipt.verdict) {
    if (!context.dryRun) new GoalTx(roundContext({ ...context, now: answeredAt }), goalId).commit("certification.deferred", { subject_id: subject, transcript_fingerprint: transcriptFingerprint, receipt });
    return {
      ok: true, command: "certify run", phase: "certify", goal_id: goalId, subject_id: subject, verdict: null, result: assessment.result,
      disputed: assessment.disputed, decision_ids: assessment.decision_ids, transcript_fingerprint: transcriptFingerprint, report_path: assessment.report_path,
      ...(assessment.post_budget_filed_defects?.length ? { post_budget_filed_defects: assessment.post_budget_filed_defects } : {}),
      ...(unreadableImportGoals.length ? { unreadable_goals: unreadableImportGoals } : {}),
    };
  }
  // A round counts when the reviewer answers, whether or not its evidence is
  // ever recorded; a run with no verdict and a dry run write nothing.
  const answered = receipt.verdict && !context.dryRun
    ? recordAnsweredRound({ ...context, now: answeredAt }, goalId, subject, {
      verdict: receipt.verdict, head_commit: receipt.head_commit, transcript_fingerprint: transcriptFingerprint,
      rung: receipt.rung, tokens: receipt.tokens,
      not_met: receipt.not_met, minor_findings: receipt.minor_findings,
      gaps: receipt.gaps,
      ...(assessment ? { assessment } : {}),
      ...(assessment?.post_budget_filed_defects?.length ? { post_budget_filed_defects: assessment.post_budget_filed_defects } : {}),
      ...(receipt.wording_corrections.length ? {
        stdout_fingerprint: `sha256:${fingerprint({ stdout: result.stdout })}`,
        wording_read: Object.fromEntries(receipt.wording_corrections.filter((item) => item.as_it_stands).map((item) => [item.subject_id, item.as_it_stands])),
      } : {}),
    })
    : null;
  if (answered) {
    lines.splice(lines.indexOf(`Round: ${round}`) + 1, 0, `Answered round: ${answered.round} (${answered.verdict})`);
    receipt.answered_round = answered.round;
    for (const correction of receipt.wording_corrections) correction.round = answered.round;
  }
  if (assessment?.post_budget_filed_defects?.length) {
    const routedSummary = assessment.post_budget_filed_defects
      .map((item) => (item.filed_behavior_ids.length ? `${item.finding_id} -> ${item.filed_behavior_ids.join(", ")}` : `${item.finding_id} (deferred)`))
      .join("; ");
    lines.splice(lines.indexOf(`Round: ${round}`) + (answered ? 2 : 1), 0, `Post-budget defects routed: ${routedSummary}`);
  }
  if (assessment && !context.dryRun) recordEffectiveReceipt({ ...context, now: answeredAt }, goalId, subject, receipt);
  receipts[`${goalId}:${subject}`] = receipt;
  if (!context.dryRun) {
    writeCertificationRecord(context, paths.certifyReceipts(context.workspace), receipts);
    // The same receipt, kept past its TTL: a follow-up round is usually more
    // than thirty minutes after the one it follows.
    const last = readCertifyLast(context.workspace);
    last[`${goalId}:${subject}`] = receipt;
    writeCertificationRecord(context, paths.certifyLast(context.workspace), last);
  }

  return {
    ok: true, command: "certify run", goal_id: goalId, ...(brief.workId ? { work_id: brief.workId } : {}),
    reviewer: config.reviewer, certification_source: certificationConfigSource, exit_code: result.status, stdout: result.stdout, ...stderrLog, tokens, rung, not_tried: notTried, round, rotation,
    transcript_fingerprint: transcriptFingerprint,
    verdict: receipt.verdict, not_met: receipt.not_met, minor_findings: receipt.minor_findings, notes: receipt.notes,
    gaps: receipt.gaps,
    ...(assessment ? { phase: assessment.single_pass ? "review" : "certify", ...(assessment.single_pass ? { single_pass: true } : {}), result: receipt.result, raw_verdict: receipt.raw_verdict, disputed: assessment.disputed, ...(assessment.post_budget_filed_defects?.length ? { post_budget_filed_defects: assessment.post_budget_filed_defects } : {}) } : {}),
    ...(unreadableImportGoals.length ? { unreadable_goals: unreadableImportGoals } : {}),
    ...(answered ? { answered_round: answered.round, ...(answered.minor_finding_ids ? { minor_finding_ids: answered.minor_finding_ids } : {}) } : {}),
    applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}),
    render: `${lines.join("\n")}\n`,
  };
  });
}

/**
 * An unreadable certifier report is handed back to the rung that wrote it once,
 * with the rejected diagnostics (the retained report and its problems are the
 * correction brief); a second unreadable report from that rung omits it from the
 * ladder and the next rung is asked. No answered round is recorded for either
 * report, so neither counts as a round or touches the FAIL history. A reviewer
 * that announces no rung is not retried: its unreadable report is refused as
 * before, carrying the transcript fingerprint for `--correct-report`.
 */
/** Records that no certifier rung can give a readable report, then builds the refusal. */
// governs: none
function noEligibleReviewer(context, last) {
  const goalId = resolveGoalId(context);
  const work = one(context.flags, "work");
  const subject = work ? String(work) : goalId;
  if (!context.dryRun) writeCertificationRecord(context, reviewerExhaustionPath(context.workspace, goalId, subject), reviewerExhaustionBasis(context.workspace));
  return new ControllerError("no_eligible_reviewer", "Every certifier rung returned an unreadable report; none remains eligible until .gdd/models.json changes or the subject has a new head commit", {
    last_code: last.code, rung: last.details?.rung ?? null, diagnostics: last.details?.diagnostics ?? null });
}

// governs: B-da0626f8, B-5257b547
define("certify run", (context) => {
  const omitted = [];
  const attempts = new Map();
  let current = context;
  let lastReport = null;
  for (;;) {
    try { return certifyRunOnce(current, omitted); }
    catch (error) {
      const unreadable = error instanceof ControllerError && ["certification_report_invalid", "certification_report_incomplete"].includes(error.code);
      if (!unreadable && error instanceof ControllerError && error.code === "certifier_unreachable" && omitted.length && lastReport) throw noEligibleReviewer(context, lastReport);
      if (!unreadable || !error.details?.transcript_fingerprint) throw error;
      lastReport = error;
      const rung = error.details.rung ?? null;
      // No rung, no ladder to fall through: the unreadable report is handed back
      // as is, so the person's --correct-report route and the fingerprint stay.
      if (!rung) throw error;
      const key = JSON.stringify(rung);
      const count = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, count);
      if (count === 1) { /* same rung, once */ }
      else omitted.push(rung);
      const flags = new Map(current.flags);
      flags.set("correct-report", [error.details.transcript_fingerprint]);
      current = { ...context, flags };
    }
  }
});
