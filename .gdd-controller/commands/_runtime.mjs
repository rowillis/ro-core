// Process designer: Rodney Willis
// Minimal shared runtime for extracted controller command modules: command
// registry, flag readers, context/idempotency, goal/carry write locks,
// GoalTx/IdeaTx, shared entity resolvers, approval gates, proposal/selection
// dispatch helpers, and cross-domain session ingestion.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveUserHome } from "../lib/acp-adapters.mjs";
import {
  ControllerError, allocateId, appendEventLine, deriveOperationId, existsSync, fail, fingerprint, loadEvents, matchId, nextEventId, paths, posixRelative, readJson, relative, stable, utcNow, writeJsonAtomic, writeTextAtomic,
} from "../lib/core.mjs";
import {
  EDGE_TYPES, FINDING_CLOSED, GOAL_TERMINAL, GOAL_TRANSITIONS, NODE_KINDS, NODE_TYPES, WORK_RETRY_EDGE, transitionAllowed, transitionsFor,
} from "../lib/transitions.mjs";
import {
  authenticatedRepair, behaviorCatalog, behaviorReadFailure, closedTestRunWaiver, computeScopedMergeExpiryUpdate, decisionBlocksSubject, goalsAffectedByBehavior, goalsCarryingTo, governingBehaviors, grainRows, graphDependents, listBehaviors, listGoals, listIdeas, listReleases, openFindingsSummary, readAutonomy, readBehavior, readableBehaviors, repairRecoveryScope, reviewerExhaustionBasis, selectNextAction, unreadableBehaviors, validateGoal,
} from "../lib/audit.mjs";
import { listRepositoryFiles } from "../lib/anchors.mjs";
import { collectPreflightAnchorDelta } from "../lib/anchor-audit.mjs";
import {
  ADVISOR_TEST_LIMIT, ADVISOR_TEST_SCOPE, BRIEF_GATE_TIMEOUT_MS, CERTIFICATION_OVERRIDE_ENV, CERTIFY_MAX_BUFFER, answeredRounds, briefReuseLines, certifierReasons, changedPathProblem, contractGateVerdict, controllerBlockingClaim, effectiveReceiptFingerprint, escapeBriefLine, gateVerdict, readCertificationConfigFromSource, repeatCause, requireReviewerFields, resolveCertificationSource, reuseNote, reuseRefusal, roundBudgetState, roundContext, syncCarriedReviewDisposition,
} from "../lib/certification-report.mjs";
import { writeAllOrNone } from "../lib/conflicts.mjs";
import { readTimestamp } from "../lib/cost.mjs";
import { repairGoalEventIds } from "../lib/goal-history.mjs";
import {
  answeredCorrection, catalogChangedSince, controllerReferences, correctableItem, defectiveBehaviors, goalOutcomes, readBytesIfPresent, restoreBytes, selectedDispatchNode, snapshotBeforeYouAccept,
} from "../lib/goal-snapshot.mjs";
import { INHERITED_GIT_VARIABLES, goalBranchesAt } from "../lib/hooks.mjs";
import { readIdea, readIdeaAliases, writeIdea } from "../lib/ideastore.mjs";
import {
  behaviorText, decidingOutcomes, listAreaIds, listOutcomeIds, loadCatalogRecord, readableOutcomes,
} from "../lib/outcomes.mjs";
import { attributedProducer, liveProposalEvent, recordedAssessmentRequest, validateProposal } from "../lib/proposals.mjs";
import { gitProcessEnv, runGit } from "../lib/refstore.mjs";
import { renderGoal } from "../lib/render.mjs";
import { repositoryCodeState } from "../lib/repository-state.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import {
  acquireSessionLock, acquireSuiteLock, goalSessionWrites, liveGoal, reclaimGuardDetails, reclaimLock, withSessionAction, withSessionWrite,
} from "../lib/sessions.mjs";
import {
  namedEntries, readRegistry, refuseUnreadable, registryCounts, registryCredit, registryForRender, stageRegistry, stalePasses,
} from "../lib/test-registry.mjs";
import { repoKind } from "../lib/bundle.mjs";
import { envelopeIdFrom, goalDeltaSize, parseEnvelopeEntry, refuseEnvelopeIdTwice, repositoryEnvelope } from "../lib/envelope.mjs";
import { flagsMatchSlice, readGrant } from "../lib/grant.mjs";
import { resolvePlanAt } from "../lib/plans.mjs";
import { currentHead } from "../lib/staleness.mjs";
import {
  authenticatedGoalRun, goalRunInputsComparison, readTestsConfig, reportSuiteWait, repositoryRevision, runPreVerifyChecks, selectCoarseTests, selectTargetedTests,
} from "../lib/testruns.mjs";
import { writeCloseAttempt } from "../lib/close-attempts.mjs";
import {
  CLOSE_CHECK_GATES, CLOSE_CHECK_STATUSES, PREFLIGHT_MODES, assessGoalTests, assessTestRegistry, attemptNotes, capturePreflightGate, certificationKeepingField, closeAttemptRecord, closedChangedSet, closedWithFlags, collectProcessSourceBlockers, collectSessionPreflight, enforceGoalTestAssessment, enforcePassAfterBudget, enterClosePhase, evaluateCompletionAuditBlockers, evaluateFailingBefore, evaluateGoalPreflightCertification, evaluateGoalPreflightDirty, evaluateGoalPreflightStatus, evaluateReleasePreflightDirty, evaluateReleasePreflightStatus, goalsOnBranches, inspectLiveCertifyReceipt, noteAttemptTree, pushPreflightEntry, writeAutonomyReport,
} from "../lib/close-gates.mjs";
import {
  closeBehaviorGates, committedChangedPaths, declarationsHiddenSources, enforceAnchors, enforceBehaviorDelta, enforceBehaviorOverlap, enforceConflicts, enforceHeadCommitted, enforceOutcomeLinks, enforceReadableCatalog, enforceRetires, formatDeclarationsHiddenSources, mergeStatementReads, parseStatementReadList, parseUnaffectedEntryList, parseUnaffectedOutcomeList, recordedGoalChangedSet, recordedNamedChangedSet, recordedRemedies, trimAsciiWhitespace, validChangedPath, validateDeviationLines,
} from "../lib/behavior-gates.mjs";
import {
  attachPlanSliceReminder, enforcePlanDivergence, liveCriteria, readPlanCalloutBehavior, rewritePlanBehaviorCallouts, verifyGrantSliceMatch,
} from "../lib/plan-helpers.mjs";
import { mergedReleaseMembers, planGoalRestatements, planReleaseRestatements, recheckGroupedGoals, requireMemberLanding } from "../lib/releases.mjs";
import {
  certificationWindows, claudeSessionFiles, codexSessionFiles, eventAttribution, fixtureWorkspace, grokSessionFiles, ingestAcpSidecars, ingestSessionFile, ledgerWatermark, repositoryRoots,
} from "../lib/session-sync.mjs";

// governs: none
const CONTROLLER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/* ------------------------------------------------------------ flag readers */

// governs: B-53f5909b
export const one = (flags, name, fallback = null, unique = false) => {
  const values = flags.get(name);
  if (unique && values?.length > 1) fail("invalid_value", `--${name} may be supplied only once`);
  return values === undefined ? fallback : values[values.length - 1];
};

/**
 * Every value given for a repeatable flag, refusing `missing_argument` when
 * any occurrence came with no value. Dropping one instead would let
 * `--changed a --changed` write as though only `a` were typed.
 */
// governs: B-587a518e, B-d136f9bd
export function many(flags, name) {
  const values = flags.get(name) || [];
  if (values.includes(true)) fail("missing_argument", `every --${name} needs a value`, { flag: name });
  return values;
}

/**
 * A single-value flag that is optional, refusing `missing_argument` when it
 * was given with no value rather than reading that as absent.
 */
// governs: B-587a518e
export function optionalValue(flags, name) {
  const value = one(flags, name, null);
  if (value === true) fail("missing_argument", `--${name} needs a value`, { flag: name });
  return value;
}

// governs: none
export const bool = (flags, name) => flags.has(name) && one(flags, name) !== "false";

// governs: none
export function required(flags, name) {
  const value = one(flags, name);
  if (value === null || value === true || value === "") fail("missing_argument", `--${name} is required`, { flag: name });
  return value;
}

/**
 * An evidence summary or a finding resolution records what was observed at a
 * commit, so it names the test or command and the commit, never a line: a
 * line number is true only of the commit it was read at, and a record that
 * cites one reads as false after the next edit. Two shapes are recognized as
 * a citation, and nothing else is -- a closed set, so ordinary prose is never
 * refused on a guess:
 *
 * - a path: a run of ASCII letters, digits, `_`, `.`, `/` and `-`, a dotfile
 *   or a doubled dot included, whose last dot is followed by a file extension of one to eight ASCII letters or
 *   digits holding at least one letter, then a colon and digits, optionally a
 *   hyphen and more digits (`gdd.mjs:412`, `lib/audit.mjs:2000-2014`);
 * - the word `line` or `lines`, in any letter case and standing as a word,
 *   then spaces or tabs and digits (`line 412`, `lines 20 to 30`).
 *
 * A number after a colon with no extension before it -- a time `12:30`, a
 * ratio `3:1` -- matches neither and is accepted, as is `gdd.mjs, 412`. A host
 * with a port such as `example.com:8080` has the path shape and is refused.
 * Past 500 characters, counted as code points, the text is refused
 * `summary_too_long` before it is read for citations. Only new text passes
 * here: records already stored are never re-read.
 */
// governs: B-b28d848c
export const LINE_CITATION_FORMS = [
  /(?<![A-Za-z0-9_./-])[A-Za-z0-9_./-]*\.(?=[A-Za-z0-9]{0,7}[A-Za-z])[A-Za-z0-9]{1,8}:[0-9]+(?:-[0-9]+)?/,
  /(?<![A-Za-z0-9_])lines?[ \t]+[0-9]+/i,
];
/** The most characters an evidence summary or a finding resolution may hold. */
// governs: B-b28d848c
export const RECORD_TEXT_LIMIT = 500;

// governs: B-b28d848c
export function observationText(text, flag) {
  const value = String(text);
  const length = [...value].length;
  if (length > RECORD_TEXT_LIMIT) {
    fail("summary_too_long", `${flag} holds ${length} characters; at most ${RECORD_TEXT_LIMIT} are recorded. Name the test or command and the commit, and leave the detail to them`, { flag, length, limit: RECORD_TEXT_LIMIT });
  }
  for (const form of LINE_CITATION_FORMS) {
    const found = value.match(form);
    if (found) {
      fail("line_citation", `${flag} cites a line (${found[0]}); a record names the test or command and the commit it was observed at, never a line, which is true only of that commit`, { flag, fragment: found[0] });
    }
  }
  return value;
}

/** Fields these commands compute themselves; `--attr` may not override them. */
// governs: B-fbaab17b, B-81af7f1c, B-1f2cb8d1, B-27abf4e6, B-2509674a, B-5ee48c5d, B-e9f7a55d, B-a1038377, B-951317f9, B-df5a75f5, B-06085e4a
export const OWNED_ATTRIBUTES = {
  evidence: [
    "kind", "verdict", "subject_id", "fingerprint", "summary", "references", "admissible", "inadmissible_reason",
    "producer", "certifier", "diversity", "basis", "repro_command", "transcript_fingerprint", "manual", "approved_by", "sweep_batch", "out_of_envelope",
    "scope_gaps", "gaps", "minor_findings", "notes", "not_met", "wording_corrections", "certification_provenance", "declarations_digest",
    "manual_head_commit",
  ],
  work: ["kind", "provenance", "priority", "capability", "retry_count", "retry_limit", "paths", "plan_row", "required_repair"],
  finding: ["classification", "blocking", "summary", "subject_id", "affected_node_ids", "carried_to", "carried_at", "behavior_id",
    "declaration", "blocking_reason", "evidence_id", "resolution", "waived_by_decision", "review_id", "report_key", "adjudication", "check_ids", "impact", "review_evidence", "independent_assessment"],
  decision: ["question", "trigger", "options", "recommendation", "choice", "rationale", "answered_by", "answered_at", "by", "scope_gap",
    "round_budget", "round_cap", "rounds_granted", "contest", "defects_filed", "wording_correction", "correction", "ignore_disagreement", "repair_work_id",
    "route", "outcome_touched", "routing"],
};

/** `--attr key=value`; the value is parsed as JSON when it parses, else kept as text. */
// governs: B-fbaab17b, B-41b24a62
export function attributesFrom(flags, name = "attr", reserved = []) {
  const attributes = {};
  // The applied correction pairs carry evidence across a change; only goal
  // amend --correct writes them, on every node type and every route.
  const blocked = new Set([...reserved, "wording_corrections_applied", "agent_resolution", "proposal_application", "proposal_action", "protocol", "proposal_digest", "reviewed_fingerprint", "provenance", "criterion_claim", "blocking_claim"]);
  for (const entry of many(flags, name)) {
    const [key, ...rest] = entry.split("=");
    if (blocked.has(key)) {
      fail("reserved_attribute", `--attr cannot set ${key}; the controller owns that field`, { key });
    }
    const raw = rest.join("=");
    try { attributes[key] = JSON.parse(raw); } catch { attributes[key] = raw; }
  }
  return attributes;
}

/** `--flag "a|b|c"` splits into fields; extra pipes stay in the last field. */
// governs: none
export function fields(entry, count) {
  const parts = String(entry).split("|").map((part) => part.trim());
  if (parts.length > count) {
    const head = parts.slice(0, count - 1);
    const tail = parts.slice(count - 1).join("|");
    return [...head, tail || null].map((part) => (part === "" ? null : part));
  }
  while (parts.length < count) parts.push("");
  return parts.map((part) => (part === "" ? null : part));
}

// governs: none
export function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) fail("invalid_value", `${label} must be one of: ${allowed.join(", ")}`, { value, allowed });
  return value;
}

/* -------------------------------------------------------------- context */

/**
 * Inside a rung `gdd run` launched (it sets GDD_RUN_SANDBOX for the child), a
 * model cannot grant itself authority: `--approved-by` equal to `--actor`,
 * trimmed and case-folded, refuses before anything is written. A person
 * running a command under their own name outside a rung may still approve it.
 * Both values are free text, so this catches an agent naming itself and
 * nothing more; it does not prove a person was present.
 */
// Named by a constant so the contract does not read it as a flag every command takes.
// governs: B-c4d4e585
export const APPROVER_FLAG = "approved-by";
// governs: B-c4d4e585
export const GDD_RUN_SANDBOX = "GDD_RUN_SANDBOX";

/** Whether the current process is running inside a controller-launched rung sandbox. */
// governs: B-c4d4e585, B-9eb0f797, B-ab69fbf3
export function isSandboxedRung(env = process.env) {
  return String(env?.[GDD_RUN_SANDBOX] ?? "").trim().length > 0;
}

// governs: B-c4d4e585, B-ab69fbf3
export function refuseSelfApproval(context) {
  if (!isSandboxedRung()) return;
  const approver = one(context.flags, APPROVER_FLAG, null);
  if (approver === null || approver === true) return;
  const fold = (value) => String(value).trim().toLowerCase();
  if (fold(approver) !== fold(context.actor)) return;
  fail("self_approval_refused", "--approved-by names the same party as --actor inside a rung gdd run launched; a person must be named", { approved_by: String(approver).trim(), actor: context.actor });
}

/** Flags that describe how the command runs, not what it means. */
// governs: none
export const VOLATILE_FLAGS = new Set(["workspace", "process-root", "dry-run", "now", "operation-id"]);

// governs: none
export function requirePathFlag(flags, name, fallback) {
  const value = one(flags, name, fallback);
  if (value === true || value === "") fail("missing_argument", `--${name} requires a path`, { flag: name });
  return value;
}

// governs: B-af322682, B-da39e2e2, B-ab69fbf3, B-9eb0f797, B-587a518e
export function makeContext(command, flags) {
  const workspace = resolve(requirePathFlag(flags, "workspace", "."));
  const processRoot = resolve(requirePathFlag(flags, "process-root", CONTROLLER_ROOT));
  if (isSandboxedRung() && one(flags, "now") !== null) {
    fail("clock_override_refused", "--now cannot override the controller clock inside a rung gdd run launched");
  }
  const nowReadMs = Date.now();
  const now = optionalValue(flags, "now") || new Date(nowReadMs).toISOString();
  // Keep utcNow's validation, but not its legacy second-precision formatting:
  // decision events also supply exact session-clock boundaries.
  utcNow(now);
  const intent = [...flags.entries()]
    .filter(([name]) => !VOLATILE_FLAGS.has(name))
    .sort(([a], [b]) => a.localeCompare(b));
  return {
    workspace,
    processRoot,
    actor: one(flags, "actor", "controller"),
    now: new Date(now).toISOString().replace(/\.000Z$/, "Z"),
    // When `now` was read, on the real clock, so a command that waits (certify
    // run) can advance `now` by exactly the time that has passed since.
    nowReadMs,
    dryRun: bool(flags, "dry-run"),
    explicitOperationId: one(flags, "operation-id", null),
    // The command line, minus how-to-run flags. Identical intent at identical
    // state yields an identical operation ID, so a crashed run replays cleanly.
    intent: `${command} ${stable(intent)}`,
    command,
    flags,
  };
}

/**
 * Idempotency is relative to state, not to content alone. The key mixes the
 * command's intent with the event the stream ended on before this command ran.
 */
// governs: B-af322682
export function operationIdFor(context, baseEventId) {
  const explicit = context.explicitOperationId;
  if (explicit && explicit !== true) {
    if (String(explicit).length < 8) fail("invalid_value", "--operation-id must be at least eight characters");
    return String(explicit);
  }
  return deriveOperationId(context.intent, { base: baseEventId });
}

/**
 * Decide whether this command has already been applied. Re-running the command
 * that produced the last event is a no-op, which makes an interrupted run safe
 * to repeat; the same command issued later, after other events, is a new
 * operation. An explicit `--operation-id` is matched against the whole stream.
 */
// governs: B-53633a7d, B-af322682
export function replayCheck(context, events) {
  const head = events.at(-1);
  const explicit = context.explicitOperationId;
  if (explicit && explicit !== true) {
    const operationId = operationIdFor(context, head?.id || "EVT-000000");
    return { operationId, replayed: events.some((event) => event.operation_id === operationId) };
  }
  const priorId = operationIdFor(context, events.at(-2)?.id || "EVT-000000");
  if (head && head.operation_id === priorId) return { operationId: priorId, replayed: true };
  return { operationId: operationIdFor(context, head?.id || "EVT-000000"), replayed: false };
}

/* ---------------------------------------------------------- transaction */

// governs: none
const goalWriteLocks = new Map();

/** Read one active goal write lock record, without exposing the lock map itself. */
// governs: B-18abff70
export function getGoalWriteLock(goalId) {
  return goalWriteLocks.get(goalId);
}

/**
 * Exclusive ownership starts before snapshots are read, not just at append. A lock whose owner has exited is
 * taken over through reclaimLock, which never removes a live writer's lock; an empty lock, an older bare pid still
 * settling, or a reclaim guard left by a dead process waits and then refuses goal_busy naming what to delete.
 */
// governs: B-6bf0f408
export function lockGoalWrite(context, goalId) {
  if (context.dryRun || goalWriteLocks.has(goalId)) return;
  const path = join(dirname(paths.goal(context.workspace, goalId)), ".write.lock");
  const deadline = Date.now() + 5000;
  let fd;
  let attempt = 0;
  while (fd === undefined) {
    try {
      if (attempt++ === 0 || !existsSync(path)) fd = acquireSessionLock(path, { reclaim: false });
    } catch (error) {
      if (error.code !== "session_busy") throw error;
    }
    if (fd !== undefined) break;
    if (goalLockReclaimed(path)) continue;
    if (Date.now() >= deadline) fail("goal_busy", "another writer holds the goal lock; retry after it finishes", { goal_id: goalId, path, ...reclaimGuardDetails(path) });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  goalWriteLocks.set(goalId, { path, fd });
}

/** Unreadable owner text keeps the goal lock held until the deadline, as it always has. */
// governs: B-6bf0f408
function goalLockReclaimed(path) {
  try { return reclaimLock(path) === "released"; }
  catch (error) { if (error.code === "session_busy") return false; throw error; }
}

// governs: B-6bf0f408
export function unlockGoalWrite(goalId) {
  const lock = goalWriteLocks.get(goalId);
  if (!lock) return;
  goalWriteLocks.delete(goalId);
  try { closeSync(lock.fd); } finally { rmSync(lock.path, { force: true }); }
}

/** Release every open goal write lock through `unlockGoalWrite`. */
// governs: B-6bf0f408, B-18abff70
export function releaseAllGoalWriteLocks() {
  let firstError = null;
  for (const goalId of [...goalWriteLocks.keys()]) {
    try {
      unlockGoalWrite(goalId);
    } catch (error) {
      if (firstError === null) firstError = error;
    }
  }
  if (firstError !== null) throw firstError;
}

/**
 * Carry admission precedes every goal lock, so target scans cannot miss a new transfer. A held carry lock refuses
 * carry_busy at once, but one whose owner has exited is taken over through reclaimLock, as a goal's write lock is:
 * only the reclaim guard holder removes it, and never while its owner is running. An empty or still-settling lock,
 * unreadable owner text, or a reclaim guard left by a dead process refuses carry_busy naming what to delete.
 */
// governs: B-82e2795b, B-7a5f84b4, B-1b0a366b
// governs: B-6742353c
// governs: B-419d989c, B-b7618055
// governs: B-a14c4a79, B-ea2306b3
function acquireCarryLock(context) {
  if (context.dryRun || context.ownedCarryLock || !existsSync(join(context.workspace, ".gdd"))) return null;
  const path = join(context.workspace, ".gdd", ".carry.lock");
  let fd;
  while (fd === undefined) {
    try { fd = acquireSessionLock(path, { reclaim: false }); }
    catch (error) {
      if (error.code !== "session_busy") throw error;
      if (carryLockReclaimed(path)) continue;
      fail("carry_busy", "another carry or target writer holds carry ownership; retry after it finishes", { path, ...reclaimGuardDetails(path) });
    }
  }
  const owned = { kind: "carry", path, fd };
  context.ownedCarryLock = owned;
  return () => {
    if (context.ownedCarryLock === owned) delete context.ownedCarryLock;
    try { closeSync(fd); } finally { rmSync(path, { force: true }); }
  };
}

// governs: B-ea2306b3
export function withCarryLock(context, action) {
  const release = acquireCarryLock(context);
  if (!release) return action();
  try { return action(); }
  finally { release(); }
}

// governs: B-82e2795b, B-7a5f84b4, B-1b0a366b
// governs: B-6742353c
// governs: B-419d989c, B-b7618055
// governs: B-a14c4a79, B-b33e9fe3, B-4a415a3b
export async function withCarryWrite(context, action) {
  if (!["finding carry", "goal close", "goal accept", "goal cancel", "behavior capture", "behavior amend", "behavior relocate", "behavior remove",
    "behavior report-defect", "behavior report-conflict", "behavior acknowledge", "behavior reconcile", "reconcile", "decide answer", "outcome reject", "outcome retire", "outcome seed", "outcome reconcile"].includes(context.command)) {
    return await action();
  }
  const release = acquireCarryLock(context);
  if (!release) return await action();
  try { return await action(); }
  finally { release(); }
}

/** A carry lock is reclaimed only from a proven-dead owner; unreadable owner text stays held and refuses carry_busy. */
// governs: B-a14c4a79
function carryLockReclaimed(path) {
  try { return reclaimLock(path) === "released"; }
  catch (error) { if (error.code === "session_busy") return false; throw error; }
}

/**
 * A snapshot is written with a markdown projection of itself beside it, so the
 * state a person reads and the state the controller enforces can never be two
 * different things. The projection is output, not input: nothing reads it back,
 * and the next state change overwrites it. Both writes happen at every point
 * that writes a snapshot, so no command can leave the two out of step.
 */
// governs: B-501953cd, B-11c2cd37, B-67003c84, B-df3289b9, B-3723384b
//
// Returns the unreadable rows it computed for the projection, so a caller
// that also owes them on its own command response (`GoalTx.commit`, `goal
// start`) reads the catalog once per write rather than a second time just to
// answer its own caller.
// governs: B-1d2d9ff1
export function writeGoalSnapshot(workspace, goalId, goal, graph, { pendingEvent = null } = {}) {
  writeJsonAtomic(paths.goal(workspace, goalId), goal);
  writeJsonAtomic(paths.graph(workspace, goalId), graph);
  const unreadable = unreadableBehaviors(workspace, goal, graph);
  writeTextAtomic(paths.goalDocument(workspace, goalId), renderGoal(goal, graph, {
    reference: controllerReferences(workspace, { goal, graph }),
    defectiveBehaviors: defectiveBehaviors(workspace, goal),
    catalogChanged: catalogChangedSince(workspace, goal),
    unreadable,
    // Recomputed from the catalog on every state change, like the rest of the
    // projection. The snapshot `goal start` writes is a convenience for a
    // fresh goal; this is what keeps the rendered section current afterwards.
    // `pendingEvent` is the event this same commit is about to append: the
    // close-time `--unaffected` waivers live on it and nowhere else, and it is
    // not on disk yet when this runs.
    governing: governingBehaviors(workspace, goal, graph, { pendingEvent }),
    grain: grainRows(workspace, goal, pendingEvent),
    beforeYouAccept: goal.status === "satisfied" ? snapshotBeforeYouAccept(workspace, goal, graph, pendingEvent) : null,
    outcomes: goalOutcomes(workspace, goal),
    tests: registryForRender(workspace, goalId),
  }));
  return unreadable;
}

/**
 * A catalog write moves what `goal.md` should say about every live goal over
 * the same code, and a catalog write is not a goal state change, so nothing
 * else would rewrite those documents until the goal happened to move on its
 * own. `goalsAffectedByBehavior` answers both halves in one guarded pass:
 * preservation is recorded on the goal's constraint, governance is a path
 * match, and neither implies the other.
 *
 * Runs after the write it publishes, so nothing here may fail the command. A
 * goal whose own `goal.json` or `graph.json` will not parse is returned to the
 * caller as `unreadable_goals` — its document is stale until `gdd render` or
 * its own next state change, which is what the caller is being told — rather
 * than reported as a failed write that in fact succeeded.
 */
/**
 * Deduplicate and sort `{ goal_id, path, error }` unreadable-goal diagnostics
 * so dry-run previews match post-write goal document refresh output.
 */
// governs: B-1ede1e12, B-419d989c, B-b33e9fe3
export function deduplicateUnreadableGoals(unreadable = []) {
  const failed = [];
  const seenUnreadable = new Set();
  for (const item of unreadable) {
    const key = `${item.goal_id}\0${item.path}`;
    if (seenUnreadable.has(key)) continue;
    seenUnreadable.add(key);
    failed.push(item);
  }
  return failed.sort((a, b) => a.goal_id.localeCompare(b.goal_id));
}

/**
 * Refresh each unique goal document in `goalIds` once, deduplicating `initialUnreadable`
 * and catching read/render errors as `{ goal_id, path, error }` without failing the caller.
 */
// governs: B-1ede1e12, B-419d989c, B-b33e9fe3
export function refreshGoalDocuments(workspace, goalIds, initialUnreadable = [], snapshots = null) {
  const failed = deduplicateUnreadableGoals(initialUnreadable);
  for (const goalId of [...new Set(goalIds)].sort()) {
    if (!existsSync(paths.goal(workspace, goalId)) || !existsSync(paths.graph(workspace, goalId))) continue;
    if (failed.some((item) => item.goal_id === goalId)) continue;
    /**
     * The whole render, not just the read. `alsoGoalIds` comes from a read the
     * caller took before the write and a goal can go bad in between, and a
     * renderer handed state it cannot use throws as readily as a parser does.
     * Either way the catalog write has already landed, so the only honest
     * report is which document is stale — never a failed command.
     */
    try {
      lockGoalWrite({ workspace }, goalId);
      if (snapshots && !snapshots.has(goalId)) {
        const path = paths.goalDocument(workspace, goalId);
        snapshots.set(goalId, { goal_id: goalId, file: "document", path, bytes: readBytesIfPresent(path) });
      }
      const goal = readJson(paths.goal(workspace, goalId));
      const graph = readJson(paths.graph(workspace, goalId));
      writeTextAtomic(paths.goalDocument(workspace, goalId), renderGoal(goal, graph, {
        reference: controllerReferences(workspace, { goal, graph }),
        defectiveBehaviors: defectiveBehaviors(workspace, goal),
        catalogChanged: catalogChangedSince(workspace, goal),
        governing: governingBehaviors(workspace, goal, graph),
        unreadable: unreadableBehaviors(workspace, goal, graph),
        grain: grainRows(workspace, goal),
        beforeYouAccept: goal.status === "satisfied" ? snapshotBeforeYouAccept(workspace, goal, graph, null) : null,
        outcomes: goalOutcomes(workspace, goal),
        tests: registryForRender(workspace, goalId),
      }));
    } catch (error) {
      failed.push({ goal_id: goalId, path: posixRelative(workspace, paths.goal(workspace, goalId)), error: error.message });
    }
  }
  return failed.sort((a, b) => a.goal_id.localeCompare(b.goal_id));
}

// governs: B-1ede1e12, B-501953cd, B-67003c84, B-df3289b9, B-3723384b
// governs: B-419d989c
export function rewriteAffectedGoalDocuments(workspace, behaviorId, alsoGoalIds = [], snapshots = null) {
  const { goals, unreadable } = goalsAffectedByBehavior(workspace, behaviorId);
  const affected = new Set([
    ...goals,
    // `behavior amend --applies-to` can move a behavior off a path. The goals it
    // governed a moment ago are not reachable from the record any more, and
    // their documents are the ones still carrying the row that has to go.
    ...alsoGoalIds,
  ]);
  return refreshGoalDocuments(workspace, affected, unreadable, snapshots);
}

/** Statuses with no onward route. A satisfied goal may still move to accepted or active. */
// governs: none
export const FROZEN_GOAL = new Set(["cancelled", "accepted", "migrated"]);

// governs: B-79881a88, B-e9f7a55d, B-a119f104
export function authorizedRepairEvent(tx, eventType, payload) {
  const { graph, events, context, goalId } = tx;
  const dispatch = ["run.started", "run.output-bound", "run.rung-entered", "run.finished"].includes(eventType);
  const nodeId = dispatch ? payload?.node : payload?.node_id;
  const node = graph.nodes.find(node => node.id === nodeId);
  if (["run.output-bound", "run.rung-entered", "run.finished"].includes(eventType)) {
    const started = events.find(event => event.id === payload?.start_event_id && event.type === "run.started");
    return Boolean(started) && started.payload.role === payload.role && started.payload.node === nodeId
      && started.payload.round === payload.round
      && !events.some(event => event.type === "run.finished" && event.payload.start_event_id === started.id);
  }
  if (eventType === "run.started") {
    const selected = selectNextAction(context.processRoot, context.workspace, goalId, { ...selectionActions(context, goalId) });
    if (selected.human_authorization_required || selected.role !== payload.role
      || selectedDispatchNode(selected) !== nodeId) return false;
    if (selected.action === "revalidate") {
      const scope = repairRecoveryScope(graph);
      return selected.node_ids.length > 0 && selected.node_ids.every(id => scope.get(id) === true);
    }
    // Required work is scoped by its decision below; selection owns its recovery action.
    if (selected.node_ids.some(id => graph.nodes.find(node => node.id === id)?.type === "work_item")) {
      return selected.node_ids.every(id => authorizedRepairEvent(tx, "work.started", { node_id: id }));
    }
    // Selection owns completed-goal recovery eligibility. Explicit proposal
    // assessment/resolution commands retain their authenticated entry points;
    // certification dispatch keeps its existing runner route.
    return selected.run?.startsWith("./gdd certify run ") ?? true;
  }
  if (!dispatch && !["work.started", "work.completed", "work.blocked", "work.unblocked", "work.failed", "work.retried"].includes(eventType)) return false;
  const work = node?.type === "work_item" ? node : null;
  return authenticatedRepair(graph, work);
}

// governs: B-c4e62f24, B-af322682, B-1306eb35, B-9d1b5da9, B-d7bc3a52, B-7b5636b7
export class GoalTx {
  // governs: B-4a15e7e4
  #maintenanceBaseline;

  // governs: B-53633a7d, B-6bf0f408, B-4a15e7e4
  constructor(context, goalId) {
    this.context = context;
    this.goalId = goalId;
    if (!existsSync(paths.goal(context.workspace, goalId))) {
      fail("unknown_goal", `no such goal: ${goalId}`, { goal_id: goalId });
    }
    lockGoalWrite(context, goalId);
    this.goal = readJson(paths.goal(context.workspace, goalId));
    this.graph = readJson(paths.graph(context.workspace, goalId));
    const loaded = loadEvents(paths.goalEvents(context.workspace, goalId));
    if (loaded.errors.length) {
      fail("unreadable_state", `cannot read events for ${goalId}`, {
        goal_id: goalId, errors: loaded.errors,
      });
    }
    this.events = loaded.events;
    if (["satisfied", "accepted"].includes(this.goal.status)) {
      this.#maintenanceBaseline = structuredClone({ goal: this.goal, graph: this.graph, events: this.events });
    }
    this.graph.nodes ||= [];
    this.graph.edges ||= [];
    this.graph.next_sequences ||= {};
    this.changes = [];
    this.startedStatus = this.goal.status;
  }

  node(id, { required: mustExist = true } = {}) {
    const found = this.graph.nodes.find((item) => item.id === id);
    if (!found && mustExist) fail("unknown_node", `no such node: ${id}`, { node_id: id, goal_id: this.goalId });
    return found;
  }

  nodesOfType(type) {
    return this.graph.nodes.filter((item) => item.type === type);
  }

  addNode(type, title, { status = null, attributes = {}, id = null } = {}) {
    const kind = NODE_KINDS[oneOf(type, NODE_TYPES, "node type")];
    const nodeId = id || allocateId(this.graph.next_sequences, kind.prefix, this.graph.nodes.map((item) => item.id));
    if (this.node(nodeId, { required: false })) fail("duplicate_node", `node already exists: ${nodeId}`, { node_id: nodeId });
    const node = {
      id: nodeId,
      type,
      title: String(title),
      status: status || kind.initial,
      attributes,
      created_at: this.context.now,
      updated_at: this.context.now,
    };
    if (!title || !String(title).trim()) fail("missing_argument", `a title is required for a ${type} node`);
    this.graph.nodes.push(node);
    this.changes.push(`+node ${nodeId} (${type}, ${node.status}) ${node.title}`);
    return node;
  }

  addEdge(source, target, relation) {
    oneOf(relation, EDGE_TYPES, "edge relation");
    this.node(source);
    this.node(target);
    if (source === target) fail("invalid_edge", `an edge cannot join ${source} to itself`);
    const exists = this.graph.edges.some((edge) => edge.source === source && edge.target === target && edge.relation === relation);
    if (exists) return null;
    const edge = { source, target, relation, created_at: this.context.now };
    this.graph.edges.push(edge);
    this.changes.push(`+edge ${source} -${relation}-> ${target}`);
    return edge;
  }

  /** Put the test registry in this transaction; returns what the event must carry. */
  // governs: B-e7ec0f67, B-286bcaf4
  stageRegistry(registry) {
    const { text, ...receipt } = stageRegistry(this.context.processRoot, registry, this.context.now);
    this.stagedRegistry = text;
    this.changes.push(`~registry revision ${registry.revision}`);
    return receipt;
  }

  // governs: B-7b5636b7, B-5fb3b122
  setStatus(id, to, { force = false, retry = false } = {}) {
    const node = this.node(id);
    if (node.status === to) {
      syncCarriedReviewDisposition(this, node);
      return node;
    }
    // Leaving failed for the work is a retry whichever command asks for it, so
    // it is counted here, at the one place every status move passes, rather
    // than trusted to each caller. Only `work retry` counts it.
    if (node.type === "work_item" && node.status === WORK_RETRY_EDGE.from && ["ready", "active", "blocked"].includes(to) && !retry) {
      fail("retry_required", `${id} failed; it returns to the work only through \`gdd ${WORK_RETRY_EDGE.command}\`, which counts the attempt against its retry limit`, {
        node_id: id, from: node.status, to,
        retry_count: Number(node.attributes?.retry_count || 0), retry_limit: Number(node.attributes?.retry_limit ?? 3),
        remedy: [`./gdd ${WORK_RETRY_EDGE.command} --goal ${this.goalId} --node ${id}`],
      });
    }
    const table = transitionsFor(node.type);
    if (!force && !transitionAllowed(table, node.status, to)) {
      fail("illegal_transition", `${id} cannot move from ${node.status} to ${to}`, {
        node_id: id, from: node.status, to, allowed: table?.[node.status] || [],
      });
    }
    this.changes.push(`~node ${id} ${node.status} -> ${to}`);
    node.status = to;
    node.updated_at = this.context.now;
    syncCarriedReviewDisposition(this, node);
    return node;
  }

  setGoalStatus(to) {
    if (this.goal.status === to) return;
    if (!transitionAllowed(GOAL_TRANSITIONS, this.goal.status, to)) {
      fail("illegal_transition", `${this.goalId} cannot move from ${this.goal.status} to ${to}`, {
        goal_id: this.goalId, from: this.goal.status, to, allowed: GOAL_TRANSITIONS[this.goal.status] || [],
      });
    }
    this.changes.push(`~goal ${this.goalId} ${this.goal.status} -> ${to}`);
    this.goal.status = to;
    this.goal.updated_at = this.context.now;
  }

  /** A pending decision routed to a person; one recorded before routing existed counts as a person's. */
  // governs: B-df5a75f5, B-47475e64
  hasPendingDecision() {
    return this.nodesOfType("decision").some((node) => node.status === "pending" && node.attributes?.routing !== "assessment");
  }

  hasOpenBlockingFinding() {
    return this.nodesOfType("finding")
      .some((node) => node.attributes?.blocking && !FINDING_CLOSED.includes(node.status));
  }

  /** A blocking finding moves live work to `blocked`. Terminal goals keep their status. */
  blockGoal() {
    if (["active", "paused", "awaiting_human"].includes(this.goal.status)) this.setGoalStatus("blocked");
  }

  /** Return to `active` once nothing is waiting on a human. */
  releaseHumanHold() {
    if (this.goal.status !== "awaiting_human") return;
    if (this.hasPendingDecision()) return;
    this.setGoalStatus(this.hasOpenBlockingFinding() ? "blocked" : "active");
  }

  /** Return to `active` once no blocking finding is still open. */
  // governs: B-47475e64
  releaseBlock() {
    if (this.goal.status !== "blocked") return;
    if (this.hasOpenBlockingFinding()) return;
    this.setGoalStatus(this.hasPendingDecision() ? "awaiting_human" : "active");
  }

  /** Nodes that depend on `id`, transitively, along invalidating relations. */
  // governs: B-9d1b5da9
  dependents(id) {
    return graphDependents(this.graph, id);
  }

  // governs: B-79881a88, B-fc68591f, B-eb36f252, B-11c2cd37, B-41da9943, B-6bf0f408
  // governs: B-165ab79a, B-8d4fc5be
  commit(eventType, payload, timingWrites = [], { retainGoalLock = false } = {}) {
    try { return withSessionWrite(this.context, () => this.commitLocked(eventType, payload, timingWrites)); }
    finally { if (!retainGoalLock && this.context.retainGoalWriteLocks !== true) unlockGoalWrite(this.goalId); }
  }

  // governs: B-4a15e7e4
  terminalEventIdMaintenance(eventType, payload, timingWrites) {
    if (!this.#maintenanceBaseline || eventType !== "goal.event-ids-repaired" && !this.repairedEvents) return false;
    const original = this.#maintenanceBaseline;
    const repair = repairGoalEventIds(this.context, original.events, this.goalId);
    if (eventType !== "goal.event-ids-repaired" || this.startedStatus !== original.goal.status
      || this.context.command !== "goal repair-event-ids" || timingWrites.length || !repair.mappings.length || !this.repairedEvents
      || fingerprint(this.goal) !== fingerprint(original.goal) || fingerprint(this.graph) !== fingerprint(original.graph)
      || fingerprint(this.events) !== fingerprint(repair.events) || fingerprint(this.repairedEvents) !== fingerprint(repair.events)
      || fingerprint(payload) !== fingerprint({ mappings: repair.mappings })) {
      fail("history_repair_unsafe", "terminal event-ID maintenance cannot change snapshots, timing, mappings or other event fields");
    }
    return true;
  }

  // governs: B-79881a88, B-fc68591f, B-eb36f252, B-11c2cd37, B-41da9943, B-4a15e7e4, B-53f5909b
  // governs: B-43b04114, B-a119f104, B-f3c7556c
  commitLocked(eventType, payload, timingWrites = []) {
    const { context } = this;
    const { operationId, replayed } = replayCheck(context, this.events);
    if (replayed) {
      return { ok: true, command: eventType, goal_id: this.goalId, operation_id: operationId, applied: false, replayed: true, changes: [] };
    }
    const terminalMaintenance = this.terminalEventIdMaintenance(eventType, payload, timingWrites);
    if (!terminalMaintenance) this.goal.updated_at = context.now;
    const goalErrors = validateAgainst(context.processRoot, "goal.schema.json", this.goal, "goal.json");
    const graphErrors = validateAgainst(context.processRoot, "graph.schema.json", this.graph, "graph.json");
    if (goalErrors.length || graphErrors.length) {
      fail("schema_violation", "the resulting state would not conform to the schemas", { errors: [...goalErrors, ...graphErrors] });
    }
    const event = {
      schema_version: "1.0",
      id: nextEventId(this.repairedEvents || this.events),
      goal_id: this.goalId,
      type: eventType,
      timestamp: context.now,
      actor: context.actor,
      operation_id: operationId,
      payload,
    };
    const eventErrors = validateAgainst(context.processRoot, "event.schema.json", event, "event");
    if (eventErrors.length) fail("schema_violation", "the event would not conform to the schema", { errors: eventErrors });

    if (this.startedStatus === "cancelled" || this.startedStatus === "migrated") {
      fail("goal_immutable", `${this.goalId} is ${this.startedStatus}; its graph cannot change`, {
        goal_id: this.goalId, status: this.startedStatus, event_type: eventType,
      });
    }
    // Completed goals retain review exits without reopening unrelated work.
    const reviewDecision = eventType === "decision.requested" && (
      (payload?.round_budget && typeof payload.round_budget === "object")
      || (payload?.round_cap && typeof payload.round_cap === "object")
      || (payload?.contest && typeof payload.contest === "object")
      || payload?.trigger === "risk_acceptance_or_control_waiver"
    );
    if (["accepted", "satisfied"].includes(this.startedStatus)) {
      // `evidence.rejected` sits beside `evidence.recorded` deliberately. A
      // status that accepts new evidence must accept its withdrawal, or
      // evidence filed against the wrong goal stands permanently — and the
      // misfiling is the case correction exists for. `decision.answered`
      // is here because evidence recorded here can raise a decision, and a
      // status that raises one must let a person answer it.
      const allowed = new Set([
        "goal.amended", "evidence.recorded", "evidence.rejected", "certify.started", "certification.answered", "certification.receipted", "certification.assessed", "certification.deferred", "certification.reviewed", "certification.report-returned", "certification.report-obsolete", "finding.ignored", "decision.answered", "decision.proposed", "decision.proposal_withdrawn", "proposal.assessment-started", "proposal.assessed", "decision.resolved",
        "finding.recorded", "finding.resolved",
        "finding.waived", "finding.carried", "finding.uncarried", "finding.carry_resolved", "finding.carry_returned", "finding.recovered",
        "node.invalidated", "node.revalidated", "goal.cancelled", "goal.landed",
      ]);
      // Recovery events share one policy; only satisfaction permits acceptance.
      if (this.startedStatus === "satisfied") allowed.add("goal.accepted");
      const reopened = this.goal.status === "active"
        || this.startedStatus === "satisfied" && this.goal.status === "accepted";
      if (!terminalMaintenance && !reopened && !allowed.has(eventType) && !reviewDecision && !authorizedRepairEvent(this, eventType, payload)) {
        fail("goal_immutable", `${this.goalId} is ${this.startedStatus}; it cannot record ${eventType}`, {
          goal_id: this.goalId, status: this.startedStatus, event_type: eventType,
        });
      }
    }
    if (context.dryRun) {
      return { ok: true, command: eventType, goal_id: this.goalId, operation_id: operationId, applied: false, dry_run: true, changes: this.changes, event };
    }
    const workspace = context.workspace;
    if (!terminalMaintenance && !timingWrites.length) timingWrites = goalSessionWrites(context, this.goalId);
    const previous = {
      goal: readBytesIfPresent(paths.goal(workspace, this.goalId)),
      graph: readBytesIfPresent(paths.graph(workspace, this.goalId)),
      document: readBytesIfPresent(paths.goalDocument(workspace, this.goalId)),
      events: readBytesIfPresent(paths.goalEvents(workspace, this.goalId)),
      registry: readBytesIfPresent(paths.registry(workspace, this.goalId)),
    };
    let unreadable = [];
    try {
      if (this.repairedEvents) writeTextAtomic(paths.goalEvents(workspace, this.goalId), this.repairedEvents.map(item => JSON.stringify(item)).join("\n") + "\n");
      // Written first, so the goal.md this commit renders shows it.
      if (this.stagedRegistry !== undefined) writeTextAtomic(paths.registry(workspace, this.goalId), this.stagedRegistry);
      if (!terminalMaintenance) unreadable = writeGoalSnapshot(workspace, this.goalId, this.goal, this.graph, { pendingEvent: event });
      appendEventLine(paths.goalEvents(workspace, this.goalId), event);
      for (const item of timingWrites) writeTextAtomic(item.path, item.text);
    } catch (error) {
      const targets = [
        ["goal", paths.goal(workspace, this.goalId), previous.goal],
        ["graph", paths.graph(workspace, this.goalId), previous.graph],
        ["document", paths.goalDocument(workspace, this.goalId), previous.document],
        ["events", paths.goalEvents(workspace, this.goalId), previous.events],
        ...(this.stagedRegistry !== undefined ? [["registry", paths.registry(workspace, this.goalId), previous.registry]] : []),
        ...timingWrites.map(item => [item.path, item.path, item.before]),
      ];
      const restored = [];
      const unrestored = [];
      for (const [name, path, previousBytes] of targets) {
        try {
          restoreBytes(path, previousBytes);
          restored.push(name);
        } catch (rollbackError) {
          unrestored.push({ file: name, path, error: rollbackError.message });
        }
      }
      if (unrestored.length) {
        fail("rollback_incomplete",
          `${this.goalId} failed to write (${error.message}) and the rollback could not fully restore it`,
          { goal_id: this.goalId, write_error: error.message, restored, unrestored });
      }
      throw error;
    }
    return {
      ok: true, command: eventType, goal_id: this.goalId, operation_id: operationId, applied: true, changes: this.changes, event,
      // Same rows `writeGoalSnapshot` just put in `goal.md`'s note, on the
      // command's own response — B-11c2cd37's promise that every mutation
      // reports what it could not read, not only the projection it wrote.
      // Reused rather than recomputed: `writeGoalSnapshot` already read the
      // catalog once for this exact commit.
      ...(unreadable.length ? { unreadable_behaviors: unreadable } : {}),
    };
  }
}

// governs: B-1ca3ca5b
export class IdeaTx {
  constructor(context, ideaId) {
    this.context = context;
    this.ideaId = ideaId;
    const { idea, events, base, errors } = readIdea(context.workspace, ideaId, { fetch: true });
    if (errors?.length) {
      fail("unreadable_state", `cannot read events for ${ideaId}`, { idea_id: ideaId, errors });
    }
    this.idea = idea;
    this.events = events;
    this.base = base;
    this.changes = [];
  }

  allocate(prefix, existingIds) {
    return allocateId(this.idea.next_sequences, prefix, existingIds);
  }

  /** A content change makes any current specification stale and bumps the revision. */
  bumpRevision() {
    this.idea.revision += 1;
    this.changes.push(`~idea revision -> ${this.idea.revision}`);
    for (const specification of this.idea.specifications) {
      if (specification.status === "current") {
        specification.status = "stale";
        this.changes.push(`~specification ${specification.id} current -> stale`);
      }
    }
  }

  commit(eventType, payload) {
    const { context } = this;
    const { operationId, replayed } = replayCheck(context, this.events);
    if (replayed) {
      return { ok: true, command: eventType, idea_id: this.ideaId, operation_id: operationId, applied: false, replayed: true, changes: [] };
    }
    this.idea.updated_at = context.now;
    const errors = validateAgainst(context.processRoot, "idea.schema.json", this.idea, "idea.json");
    if (errors.length) fail("schema_violation", "the resulting idea would not conform to the schema", { errors });
    const event = {
      schema_version: "1.0",
      id: nextEventId(this.events),
      idea_id: this.ideaId,
      type: eventType,
      timestamp: context.now,
      actor: context.actor,
      operation_id: operationId,
      payload,
    };
    const eventErrors = validateAgainst(context.processRoot, "idea-event.schema.json", event, "event");
    if (eventErrors.length) fail("schema_violation", "the event would not conform to the schema", { errors: eventErrors });
    if (context.dryRun) {
      return { ok: true, command: eventType, idea_id: this.ideaId, operation_id: operationId, applied: false, dry_run: true, changes: this.changes, event };
    }
    writeIdea(context.workspace, this.ideaId, { idea: this.idea, events: this.events, newEvent: event, base: this.base }, { actor: context.actor, now: context.now });
    return { ok: true, command: eventType, idea_id: this.ideaId, operation_id: operationId, applied: true, changes: this.changes, event };
  }
}

/* --------------------------------------------------------------- shared */

/**
 * An identifier names a month and a thing, which is worth reading and tedious to
 * type, so anything that names one accepts a fragment of it. Resolution happens
 * here rather than in each command, so `--goal rate-limiting` means the same
 * thing everywhere and an ambiguous fragment is refused everywhere.
 */
// governs: B-5f6093ea
export const resolveGoal = (context, given) => existing(listGoals(context.workspace), "goal", given);

/**
 * An idea also answers to every identifier it was renamed from. A fragment is
 * matched against current and former identifiers together, and a former
 * identifier counts as the idea that holds it, so a fragment matching only an
 * idea's old and new names is that one idea, not an ambiguity. The answer is
 * always the current identifier.
 *
 * An idea whose record cannot be read is that idea's problem alone. Its
 * current identifier is still matched; a fragment that names it, alone or
 * among others, refuses as it always did, and so does a fragment that matches
 * no readable idea, since the broken record's own former identifiers are
 * unknown. A fragment that settles on one readable idea is answered, and every
 * unreadable record is reported beside the answer as a warning, never dropped.
 */
// governs: B-f80ac8e0
export function resolveIdea(context, given) {
  const ids = listIdeas(context.workspace);
  const { aliases, unreadable } = readIdeaAliases(context.workspace, ids);
  const text = String(given);
  const refuseUnreadable = (ideaId, extra = {}) => {
    const cause = unreadable.get(ideaId);
    fail("unreadable_state", `${ideaId} cannot be read, so --idea ${given} cannot be resolved: ${cause.message}`, {
      ...cause.details, idea_id: ideaId, given, cause: cause.code, ...extra,
    });
  };
  const answer = (ideaId) => {
    for (const [brokenId, cause] of unreadable) {
      const message = `${brokenId} cannot be read and was left out of resolving --idea ${given}: ${cause.message}`;
      const warnings = (context.warnings ||= []);
      if (!warnings.some((warning) => warning.message === message)) {
        warnings.push({ code: "idea_unreadable", idea_id: brokenId, cause: cause.code, message });
      }
    }
    return ideaId;
  };
  if (ids.includes(text)) return unreadable.has(text) ? refuseUnreadable(text) : answer(text);
  if (aliases[text]) return answer(aliases[text]);
  const needle = text.toLowerCase();
  const matches = new Set(ids.filter((id) => id.toLowerCase().includes(needle)));
  for (const [formerId, ideaId] of Object.entries(aliases)) {
    if (formerId.toLowerCase().includes(needle)) matches.add(ideaId);
  }
  if (matches.size > 1) {
    fail("ambiguous_id", `${given} matches ${matches.size} identifiers: ${[...matches].join(", ")}`, {
      given, matches: [...matches], ...(unreadable.size ? { unreadable: [...unreadable.keys()] } : {}),
    });
  }
  if (!matches.size) {
    const [brokenId] = unreadable.keys();
    if (brokenId) refuseUnreadable(brokenId, { unreadable: [...unreadable.keys()] });
    fail("no_such_idea", `no idea matches ${given}`, { given, known: ids });
  }
  const [match] = matches;
  return unreadable.has(match) ? refuseUnreadable(match) : answer(match);
}

// governs: B-5f6093ea
export const resolveRelease = (context, given) => existing(listReleases(context.workspace), "release", given);
// governs: B-5f6093ea
export const resolveBehavior = (context, given) => existing(listBehaviors(context.workspace), "behavior", given);

/**
 * A fragment that matches nothing is refused here rather than further down,
 * where the first thing to notice would be a missing file and the complaint
 * would be about a path nobody typed.
 */
// governs: B-5f6093ea
export function existing(ids, kind, given) {
  const id = matchId(ids, String(given));
  if (!ids.includes(id)) fail(`no_such_${kind}`, `no ${kind} matches ${given}`, { given, known: ids });
  return id;
}

// governs: none
export const requiredGoalId = (context) => resolveGoal(context, required(context.flags, "goal"));
// governs: none
export const requiredIdeaId = (context) => resolveIdea(context, required(context.flags, "idea"));
// governs: none
export const requiredBehaviorId = (context) => resolveBehavior(context, required(context.flags, "behavior"));
// governs: B-5f6093ea
export const resolveOutcomeId = (context, given) => existing(listOutcomeIds(context.workspace), "outcome", given);
// governs: B-5f6093ea
export const resolveAreaId = (context, given) => existing(listAreaIds(context.workspace), "area", given);

// governs: none
export function resolveGoalId(context, { allowMissing = false } = {}) {
  const explicit = one(context.flags, "goal");
  if (explicit && explicit !== true) return resolveGoal(context, explicit);
  const contextPath = paths.context(context.workspace);
  if (existsSync(contextPath)) {
    const active = readJson(contextPath).active_goal;
    if (active) return active;
  }
  if (allowMissing) return null;
  fail("no_active_goal", "no goal selected; pass --goal or set an active goal");
}

/**
 * The install version stamp carried over when the selected goal changes, so
 * selecting a goal never erases what `install` recorded. A context that is
 * absent, unreadable, or stamps no `<major>.<minor>.<patch>` carries none.
 */
// governs: B-0d0d972a, B-aeafff2c
export function installStamp(bytes) {
  if (!bytes) return {};
  let current;
  try {
    current = JSON.parse(bytes.toString("utf8"));
  } catch {
    return {};
  }
  const version = current?.installed_version;
  return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) ? { installed_version: version } : {};
}

// governs: B-da39e2e2, B-ae66fe4b, B-ebfa5577
// governs: B-43b04114, B-aeafff2c
export function writeContext(context, goalId) {
  if (context.dryRun) return;
  return withSessionWrite(context, () => {
    const path = paths.context(context.workspace);
    const before = readBytesIfPresent(path);
    const records = [{ path, before, text: JSON.stringify({
      schema_version: "1.0", active_goal: goalId, updated_at: context.now,
      ...installStamp(before),
    }, null, 2) + "\n" }, ...goalSessionWrites(context, goalId)];
    writeAllOrNone({ records, paths: records.map(item => item.path),
      write: item => writeTextAtomic(item.path, item.text), restore: item => restoreBytes(item.path, item.before) });
  });
}

/** Approval that must come from a person, not from the model driving the CLI. */
// governs: none
export const PRESERVE_REFUSAL = "a retired behavior cannot be preserved";
// governs: B-392ee308
export const RETIRE_REFUSAL = "only an active behavior can be scheduled for retirement";

/**
 * A behavior may be bound only while it is active, and the refusal belongs
 * where the identifier is named. Binding a retired behavior into a plan's
 * callout and refusing at emit time strands the plan: the callout is
 * controller-owned, so nobody can take it back out by hand.
 */
// governs: B-1a5e283f, B-743e7ac6, B-392ee308, B-8430366d, B-ce723ee9, B-bfc7685c
export function requireActiveBehavior(workspace, id, refusal) {
  const behavior = readBehavior(workspace, id);
  if (behavior.status !== "active") {
    fail("behavior_not_active", `${id} is ${behavior.status}; ${refusal}`, { behavior_id: id, status: behavior.status });
  }
  return behavior;
}

/**
 * The rule behind --from-defect and --resolves is the same rule stated twice:
 * the named behaviour must currently be a falsifiable, unfixed claim about the
 * application, whether it grounds the goal's root or is only one entry in the
 * promise it carries alongside a plan root. A retired behaviour is never that
 * claim again, so requireActiveBehavior's status check runs first and refuses
 * on its own -- it never needs to fall through to the .defect check below,
 * which retirement clears anyway (see retireEstablishedBehaviors and
 * `behavior remove`).
 */
// governs: B-d4cdeb49, B-aa4bf960, B-278b034b, B-0d7e3c74
export function requireDefectBehavior(context, given, flagLabel) {
  const behaviorId = resolveBehavior(context, given);
  const behavior = requireActiveBehavior(context.workspace, behaviorId, `${flagLabel} names a behaviour that must currently be active`);
  if (!behavior.defect) {
    fail("no_defect", `${behaviorId} carries no .defect; ${flagLabel} names a behaviour that is not currently false`, { behavior_id: behaviorId });
  }
  return behaviorId;
}

/**
 * The one place that decides whether a command may proceed with nobody named,
 * for every gate that asks for `--approved-by` -- `humanApproval` below,
 * `models set`'s own `missing_argument` pre-check, and the certification
 * override's `manual_requires_approval`. Each refuses under a different code,
 * so they cannot share the refusal; the question of whether to refuse at all
 * is the same question, and it lives here (B-c268e6e9). Three certification
 * rounds each found one more gate that had answered it privately.
 *
 * A dry run takes the action nobody has to authorize: none. Asking for a name
 * before the caller has seen what it would be authorizing is asking for a
 * false assertion, and `goal cancel --dry-run` -- the preview its own
 * documentation says to use first, because cancelling is the one command that
 * writes your files -- was unreachable without one.
 *
 * The flag absent entirely is the only case excused. A supplied one is
 * validated by each caller exactly as a real run validates it, so
 * `--dry-run --approved-by ' '` still refuses: the preview must refuse
 * whatever the real run would, or it is not a preview of it.
 */
// governs: B-c268e6e9
export const approvalExcusedByDryRun = (context) => context.dryRun && one(context.flags, "approved-by") === null;

/**
 * What a preview writes where a person's name would go. Not null, because
 * every caller puts it onto something -- a goal event payload, a
 * preauthorization's `granted_by`, a retirement's `approved_by` -- and the
 * schemas require a non-empty string there; null reached `goal.schema.json`
 * and `behavior.schema.json` as `schema_violation`, turning the preview into
 * a different refusal. It is written only into a preview, which `dryRun`
 * never persists, and it says plainly that nobody authorized anything rather
 * than naming a person.
 */
// governs: B-c268e6e9
export const DRY_RUN_APPROVER = "(dry run: nobody authorized this)";

// governs: B-15831227, B-c268e6e9, B-1759feac
export function humanApproval(context, action) {
  if (approvalExcusedByDryRun(context)) return DRY_RUN_APPROVER;
  const approver = one(context.flags, "approved-by");
  // Trimmed, so `--approved-by " "` cannot satisfy a human-authority check and
  // land a blank name on the durable record as though somebody had authorized it.
  if (!approver || approver === true || !String(approver).trim()) {
    fail("human_authorization_required", `${action} requires --approved-by naming the person who authorized it`, { action });
  }
  return String(approver).trim();
}

/** Legacy grant flags never supply current delivery authority. */
// governs: B-9af66546
export function approvalOrAgentDecision(context, goal, action) {
  if (!context.flags.has("approved-by") && ["chose", "rejected", "autonomous-reason"].some(flag => context.flags.has(flag))) {
    fail("assessment_required", "Current agent changes require an exact independently supported proposal resolution");
  }
  return { approved_by: humanApproval(context, action) };
}

/* ------------------------------------------------------------- commands */

// governs: none
export const commands = Object.create(null);
// governs: none
export const define = (name, handler) => { commands[name] = handler; };
/** Every name dispatch accepts, sorted: what `help --json` reports. */
// governs: B-e998c944
export const commandNames = () => Object.keys(commands).sort();

/**
 * A command that was renamed still resolves, and says so rather than failing
 * as unknown. The old spelling is typed, never stored, so one refusal naming
 * the replacement costs a re-run and leaves a single vocabulary behind — the
 * opposite trade to an identifier, which is written into events and therefore
 * keeps resolving forever.
 */
// governs: B-f9ceb140
export const renamedTo = (replacement) => (context) => {
  fail("renamed_command", `that command is now \`${replacement}\``, {
    replacement,
    ...(context.command ? { was: context.command } : {}),
  });
};

/* ----------------------------------- independently supported decisions */

/** Product bytes, including uncommitted and untracked files, bound for correction freshness. */
// governs: B-08aedf05
export function reviewCodeState(context) {
  return repositoryCodeState(context.workspace, listRepositoryFiles(context.workspace));
}

/** Bookkeeping exclusions are narrow: unrelated decisions and evidence remain semantic inputs. */
// governs: B-534cad04, B-c5b2d7dc, B-b3fdbbf3, B-0e384311, B-68b1c9a8
export function proposalBasis(context, tx, decisionId, proposalId = null) {
  const bookkeeping = new Set(tx.events.filter(event => event.payload.proposal_id === proposalId
    && (event.type === "decision.proposed" || event.type === "proposal.assessed"))
    .flatMap(event => [event.payload.proposal_id, event.payload.evidence_id]).filter(Boolean));
  const decision = tx.node(decisionId);
  // The settling route is written by resolution itself, as the choice is, and
  // assessment itself moves the opening routing to a person.
  const { proposals, agent_resolution, choice, rationale, answered_by, answered_at, route, outcome_touched, routing, ...original } = decision.attributes;
  const nodes = tx.graph.nodes.filter(node => !bookkeeping.has(node.id)).map(node => node.id === decisionId
    ? { id: node.id, type: node.type, title: node.title, attributes: original } : { id: node.id, type: node.type, title: node.title, status: node.status, attributes: node.attributes });
  const { updated_at, status, ...goal } = tx.goal;
  return fingerprint({ goal, nodes, edges: tx.graph.edges.filter(edge => !bookkeeping.has(edge.source) && !bookkeeping.has(edge.target)
    && !(edge.relation === "blocked_by" && edge.target === decisionId)), code: reviewCodeState(context),
    catalog: behaviorCatalog(context.workspace), outcomes: readableOutcomes(context.workspace), request: original });
}

/** Immutable proposal data is authenticated against its originating canonical event. */
// governs: B-534cad04
export function boundProposal(tx, id) {
  const node = tx.node(id);
  const event = tx.events.find(event => event.type === "decision.proposed" && event.payload.proposal_id === id);
  if (!event || fingerprint(node.attributes) !== fingerprint(event.payload.proposal)) fail("assessment_mismatch", "Proposal differs from its controller-owned revision", { proposal_id: id });
  return node.attributes;
}

/** Receipt authority lives in canonical events, not caller-written evidence attributes. */
// governs: B-b3fdbbf3
export function proposalSupport(context, tx, proposalId, evidenceId, resolvingDecision = null) {
  const proposal = boundProposal(tx, proposalId);
  const event = tx.events.find(event => event.type === "proposal.assessed" && event.payload.evidence_id === evidenceId);
  const evidence = tx.node(evidenceId, { required: false });
  if (event) recordedAssessmentRequest(event.payload);
  if (!event || !event.payload.positive || !evidence || fingerprint(evidence.attributes) !== fingerprint(event.payload.evidence)
    || event.payload.proposal_id !== proposalId || event.payload.request.decision_id !== proposal.decision_id) {
    fail("assessment_mismatch", "Expected purpose-specific controller-authenticated proposal support");
  }
  const nonce = assessmentSupportNonce(event.payload);
  if (Date.parse(context.now) >= Date.parse(event.payload.expires_at)) fail("assessment_expired", "Proposal support expired; checkpoint continuation cannot renew it");
  const consumed = tx.events.find(row => row.type === "decision.resolved"
    && (row.payload.resolution.assessment === evidenceId || (nonce !== null && row.payload.resolution.nonce === nonce)));
  if (consumed && consumed.payload.node_id !== resolvingDecision) fail("assessment_consumed", "Proposal support was already consumed", { nonce, consumed_by: consumed.payload.node_id });
  if (proposalBasis(context, tx, proposal.decision_id, proposalId) !== event.payload.request.reviewed_fingerprint) fail("review_stale", "The reviewed semantic basis changed");
  return event.payload;
}

/** Positive support is single use, named by a fresh nonce; a refusal carries no terms. */
// governs: B-c5b2d7dc
export function assessmentSupportTerms(evidence, issuedAt) {
  if (!evidence) return { nonce: null, issued_at: null, expires_at: null, single_use: null };
  return { nonce: randomBytes(16).toString("hex"), issued_at: issuedAt,
    expires_at: new Date(Date.parse(issuedAt) + 30 * 60 * 1000).toISOString(), single_use: true };
}

/**
 * Support recorded before nonces carries none of the terms and keeps today's
 * checks (null). Support carrying any term must carry all of them, well formed;
 * anything else is refused rather than read as either form.
 */
// governs: B-c5b2d7dc
export function assessmentSupportNonce(payload) {
  const terms = ["nonce", "issued_at", "single_use"];
  if (terms.every(key => !Object.hasOwn(payload, key))) return null;
  if (typeof payload.nonce !== "string" || !/^[0-9a-f]{32}$/.test(payload.nonce) || payload.single_use !== true
    || readTimestamp(payload.issued_at) === null) {
    fail("assessment_mismatch", "Proposal support carries an unrecognized single-use form", { evidence_id: payload.evidence_id });
  }
  return payload.nonce;
}

/** Resolution must leave mandatory delivery on a supported application route. */
// governs: B-b3fdbbf3, B-27abf4e6
export function requireSupportedResolution(tx, decision, proposal) {
  if (decision.attributes.round_cap) fail("resolution_incomplete", "Round-cap decisions require an actual human answer");
  if ((decision.attributes.ignore_disagreement || decision.attributes.round_budget) && proposal.payload.amendment) fail("resolution_incomplete", "Certification dispositions cannot also amend promises");
  if (decision.attributes.round_budget && proposal.payload.selected !== "Continue") fail("resolution_incomplete", "A historical budget resolution can only continue timed review without changing delivery");
  if (decision.attributes.contest) fail("resolution_incomplete", "This decision carries a delivery obligation requiring a scoped application route");
  if (decision.attributes.wording_correction) requireSupportedWording(tx, decision, proposal.payload);
}

/** Wording support authorizes one current criterion, never another promise or obligation. */
// governs: B-b3fdbbf3
export function requireSupportedWording(tx, decision, payload) {
  const operations = payload.amendment || [];
  if (payload.selected === "Keep the wording as it stands" && !operations.length) return;
  const correction = answeredCorrection(tx, decision);
  const entry = correction && correctableItem(tx.goal, correction.subject_id);
  if (!entry || entry.behavior_id || typeof correction.proposed !== "string"
    || typeof correction.as_it_stands !== "string") fail("resolution_incomplete", "Wording resolution requires a readable criterion correction");
  const operation = operations[0];
  const expected = tx.goal.success.includes(entry) ? "amend_success" : "amend_constraint";
  if (!["Change the wording as proposed", "Change the wording another way"].includes(payload.selected)
    || operations.length !== 1 || operation.operation !== expected || operation.target !== correction.subject_id
    || operation.before !== entry.statement || operation.after === entry.statement
    || (payload.selected === "Change the wording as proposed" && operation.after !== correction.proposed)) {
    fail("resolution_incomplete", "Wording resolution must bind its selected choice to exactly one current criterion amendment");
  }
}

/** The independent report chooses assessment, correction or a retained selected-consequence stop. */
// governs: B-a119f104, B-c5b2d7dc
export function proposalAssessmentAction(context, tx, proposalId, { decision, previous, assess, repair }) {
  if (!previous) return assess("assessment_required");
  if (recordedAssessmentRequest(previous).reviewed_fingerprint !== proposalBasis(context, tx, decision.id, proposalId)) return assess("review_stale");
  if (previous.code === "human_decision_required" && previous.retained?.length) return { action: "answer_decision", text: "selected consequences require a human decision", capability: "clarify", human: true };
  if (previous.code === "no_eligible_assessor" && previous.models_fingerprint === reviewerExhaustionBasis(context.workspace).models_fingerprint) {
    return { action: "no_eligible_assessor", text: "no_eligible_assessor: every advisor rung returned an unreadable report; change the ladder in .gdd/models.json before assessing again", capability: "verify", human: true };
  }
  if (["assessment_incomplete", "assessment_invalid", "assessment_required", "review_stale", "no_eligible_assessor"].includes(previous.code)) return assess(previous.code);
  if (previous.code || !previous.positive) return repair(previous.code || "assessment_rejected");
  return null;
}

/** Selection uses the same authenticated receipt boundary as resolution. */
// governs: B-a119f104, B-b3fdbbf3, B-c5b2d7dc, B-11c2cd37, B-df5a75f5, B-3c120942
export function pendingDecisionAction(context, goalId, decision) {
  const tx = new GoalTx(context, goalId);
  const proposalId = liveProposalEvent(tx.events, decision.id)?.payload.proposal_id;
  // A decision routed to a person (or recorded before routing existed) with no proposal waits for a person's answer.
  if (!proposalId && decision.attributes?.routing !== "assessment") return { action: "answer_decision", text: "this decision is routed to a person", capability: "clarify", human: true, person_routed: true };
  const repair = (code) => ({ action: "correct_decision_proposal", text: code, capability: "clarify", human: false });
  if (!proposalId) return { ...repair("assessment_required: prepare an exact outcome-preserving proposal"),
    propose: `decide propose --node ${decision.id} --proposal JSON --goal ${goalId}` };
  let proposal;
  try { proposal = boundProposal(tx, proposalId); }
  catch (error) { if (!(error instanceof ControllerError) || error.code === "state_file_conflicted") throw error; return repair(error.code); }
  if (!attributedProducer(proposal.producer)) return { ...repair("producer_unattributed: withdraw the proposal, then propose again from inside a run"),
    withdraw: `decide propose --goal ${goalId} --withdraw ${proposalId}` };
  const previous = tx.events.findLast(event => event.type === "proposal.assessed" && event.payload.proposal_id === proposalId)?.payload;
  const assess = (code) => ({ action: "assess_decision_proposal", text: code, capability: "verify", human: false,
    run: `./gdd proposal assess --goal ${goalId} --proposal ${proposalId}` });
  try {
    const assessmentAction = proposalAssessmentAction(context, tx, proposalId, { decision, previous, assess, repair });
    if (assessmentAction) return assessmentAction;
    proposalSupport(context, tx, proposalId, previous.evidence_id);
    requireSupportedResolution(tx, decision, proposal);
  }
  catch (error) {
    if (!(error instanceof ControllerError) || error.code === "state_file_conflicted") throw error;
    if (error.code === "unreadable_state") {
      const catalog = readableBehaviors(context.workspace);
      return { ...repair(`${error.code}: ${error.message}`),
        unreadable_behaviors: catalog.unreadable.map(id => behaviorReadFailure(context.workspace, id)).filter(Boolean).concat(catalog.misnamed) };
    }
    return ["assessment_expired", "review_stale"].includes(error.code) ? assess(error.code)
      : repair(error.code);
  }
  const word = text => `'${text.replace(/'/g, "'\\''")}'`;
  const payload = proposal.payload;
  return { action: "resolve_decision", text: "current independent support authorizes the exact agent resolution", capability: "clarify", human: false,
    run: `./gdd decide resolve --goal ${goalId} --node ${decision.id} --proposal ${proposalId} --assessment ${previous.evidence_id} --chose ${word(payload.selected)}${payload.rejected.map(row => ` --rejected ${word(`${row.option}|${row.reason}`)}`).join("")} --reason ${word(payload.rationale)}` };
}

/**
 * Route an unapplied resolved agent amendment decision: request fresh independent assessment
 * when support is missing, expired or stale, pause when a retained stop or immutable mismatch
 * requires human input, or run `goal amend --decision --proposal` when support is current.
 */
// governs: B-7c72902f, B-b3fdbbf3
export function resolvedAmendmentAction(context, goalId, decision) {
  const resolution = decision.attributes?.agent_resolution;
  const proposalId = resolution?.proposal_id;
  if (!resolution?.amendment_digest || !proposalId) return null;
  const tx = new GoalTx(context, goalId);
  const humanStop = (text) => ({
    action: "amend_goal",
    text,
    capability: "clarify",
    human: true,
  });
  const assess = (code) => ({
    action: "assess_decision_proposal",
    text: code,
    capability: "verify",
    human: false,
    run: `./gdd proposal assess --goal ${goalId} --proposal ${proposalId}`,
  });
  const resolvedEvent = tx.events.find(
    (event) => event.type === "decision.resolved" && event.payload.node_id === decision.id,
  );
  if (!resolvedEvent || decision.status !== "resolved"
    || fingerprint(resolution) !== fingerprint(resolvedEvent.payload.resolution)
    || resolution.proposal_id !== proposalId) {
    return humanStop("assessment_mismatch: Expected a bound agent amendment resolution; apply or supersede via gdd goal amend --approved-by");
  }
  let proposal;
  try {
    proposal = boundProposal(tx, proposalId);
    if (proposal.revision !== resolution.revision || proposal.digest !== resolution.digest
      || fingerprint(proposal.payload.amendment) !== resolution.amendment_digest) {
      return humanStop("assessment_mismatch: Resolution must retain its exact proposal revision and amendment; apply or supersede via gdd goal amend --approved-by");
    }
    validateProposal(context.processRoot, proposal.payload, tx.goal, tx.graph, { retired: true });
    requireSupportedResolution(tx, decision, proposal);
    for (const operation of proposal.payload.amendment || []) {
      proposalAmendFlags(context, tx, { payload: { amendment: [operation] } });
    }
  } catch (error) {
    if (!(error instanceof ControllerError) || error.code === "state_file_conflicted") throw error;
    return humanStop(`${error.code}: ${error.message}; apply or supersede via gdd goal amend --approved-by`);
  }
  const previous = tx.events.findLast(
    (event) => event.type === "proposal.assessed" && event.payload.proposal_id === proposalId,
  )?.payload;
  try {
    const assessmentAction = proposalAssessmentAction(context, tx, proposalId, {
      decision,
      previous,
      assess,
      repair: (code) => humanStop(`${code}: independent assessment rejected this resolved amendment; apply or supersede via gdd goal amend --approved-by`),
    });
    if (assessmentAction) {
      return assessmentAction.action === "answer_decision"
        ? humanStop(`${assessmentAction.text}; apply or supersede via gdd goal amend --approved-by`)
        : assessmentAction;
    }
    proposalSupport(context, tx, proposalId, previous.evidence_id, decision.id);
  } catch (error) {
    if (!(error instanceof ControllerError) || error.code === "state_file_conflicted") throw error;
    return ["assessment_expired", "review_stale"].includes(error.code)
      ? assess(error.code)
      : humanStop(`${error.code}: ${error.message}; apply or supersede via gdd goal amend --approved-by`);
  }
  return {
    action: "apply_decision_amendment",
    text: "current independent support authorizes applying the resolved bound amendment",
    capability: "clarify",
    human: false,
    run: `./gdd goal amend --goal ${goalId} --decision ${decision.id} --proposal ${proposalId}`,
  };
}

/** Shared decision and resolved-amendment callbacks passed to `selectNextAction`. */
// governs: B-7c72902f, B-a119f104
export function selectionActions(context, goalId) {
  return {
    decisionAction: (node) => pendingDecisionAction(context, goalId, node),
    amendmentAction: (node) => resolvedAmendmentAction(context, goalId, node),
    now: context.now,
  };
}

/** Dispatch shares selection's current selected-consequence boundary and scoped dependencies. */
// governs: B-a119f104, B-b3fdbbf3
export function requireDispatchDisposition(context, goalId, subjectId = null, { ignorePendingRoundCapSubject = null } = {}) {
  const graph = readJson(paths.graph(context.workspace, goalId));
  const retained = graph.nodes.filter(node => node.type === "decision" && node.status === "pending"
    && !(ignorePendingRoundCapSubject && node.attributes?.round_cap?.subject_id === ignorePendingRoundCapSubject)
    && decisionBlocksSubject(graph, node.id, subjectId)
    && pendingDecisionAction(context, goalId, node).human);
  if (retained.length) fail("human_decision_required", "Selected consequences require an actual human answer before dispatch of this subject", {
    decision_ids: retained.map(node => node.id), subject_id: subjectId || goalId,
    recovery: `gdd next --goal ${goalId}`,
  });
}

/** Bind each before value and map the closed payload onto existing amendment semantics. */
// governs: B-534cad04, B-b3fdbbf3, B-beadb5aa
export function proposalAmendFlags(context, tx, proposal) {
  const amendFlags = new Map();
  const mappings = {};
  const push = (key, value) => amendFlags.set(key, [...(amendFlags.get(key) ?? []), value]);
  for (const op of proposal.payload.amendment || []) {
    let current;
    if (/^(amend_|retire_)success$/.test(op.operation)) current = tx.goal.success.find(row => row.id === op.target)?.statement;
    else if (/^(amend_|retire_)constraint$/.test(op.operation)) current = tx.goal.constraints.find(row => row.id === op.target)?.statement;
    else if (/^add_/.test(op.operation)) current = null;
    else if (op.operation.startsWith("input_forms_")) current = tx.goal.input_forms || (tx.goal.input_forms_none ? { none: tx.goal.input_forms_none } : null);
    else if (op.operation === "preserves") current = tx.goal.constraints.find(row => row.behavior_id === op.target)?.statement || null;
    else if (op.operation === "retires" || op.operation === "withdraw_retires") current = (tx.goal.retires || []).includes(op.target) ? op.target : null;
    else if (op.operation === "withdraw_resolves") current = (tx.goal.resolves || []).includes(op.target) ? op.target : null;
    if (stable(current) !== stable(op.before)) fail("review_stale", "An amendment before value no longer matches", { target: op.target });
    if (op.operation === "add_success" || op.operation === "add_constraint") {
      const prefix = op.operation === "add_success" ? "SC" : "CON";
      // Preview IDs using a copied counter; existing goal amend allocates the same IDs.
      const sequences = mappings._sequences ||= structuredClone(tx.graph.next_sequences);
      mappings[op.target] = allocateId(sequences, prefix, [...tx.graph.nodes.map(row => row.id), ...Object.values(mappings).filter(value => typeof value === "string")]);
      push(op.operation === "add_success" ? "success" : "constraint", op.after);
    } else if (op.operation === "amend_success" || op.operation === "amend_constraint") push(op.operation.replaceAll("_", "-"), `${op.target}=${op.after}`);
    else if (op.operation === "input_forms_replace") {
      amendFlags.set("clear-input-forms", [true]);
      for (const row of op.after) push("input-form", [row.input, row.usage, row.accepts, row.because, row.otherwise].join("|"));
    } else if (op.operation === "input_forms_clear") amendFlags.set("clear-input-forms", [true]);
    else {
      if (op.operation === "preserves") {
        const behavior = requireActiveBehavior(context.workspace, op.target, PRESERVE_REFUSAL);
        if (op.after !== behavior.statement) fail("invalid_value", "Preservation after value must equal the catalog statement");
      } else if (op.operation === "retires" && op.after !== op.target) fail("invalid_value", "Retirement after value must name its exact behavior");
      push(op.operation.replaceAll("_", "-"), op.target);
    }
  }
  delete mappings._sequences;
  return { flags: amendFlags, mappings };
}

/* ----------------------------------------------------- session & selection */

/** Closed timing command inputs; interval and authorization have distinct owners. */
// governs: B-7aaef650, B-da39e2e2, B-53f5909b
export function sessionCommandFlags(context, allowed) {
  const timestamp = optionalValue(context.flags, "now");
  if (timestamp !== null && readTimestamp(timestamp) === null) fail("invalid_value", "session time must be an RFC 3339 instant");
  // Session snapshots use a uniform millisecond UTC representation.
  context.now = new Date(timestamp === null ? context.nowReadMs : readTimestamp(timestamp)).toISOString();
  const global = ["workspace", "process-root", "actor", "operation-id", "now", "dry-run", "json"];
  const unknown = [...context.flags.keys()].filter((flag) => ![...global, ...allowed].includes(flag));
  if (unknown.length) fail("invalid_value", "unsupported session flag combination", { flags: unknown });
  for (const flag of allowed) if (!["amend-success", "defect", "withdraw-preserves", "from"].includes(flag)) one(context.flags, flag, null, true);
}

// governs: B-306e825c
export function queueWaiting(context, goalId) {
  const { processRoot, workspace } = context;
  const goal = readJson(paths.goal(workspace, goalId));
  // A paused goal offers no action. awaiting_human is only the status a decision request leaves behind: selection says whether a person is really needed.
  if (goal.status === "paused") return { waiting: true, reason: goal.status };
  // Same eligibility as the session's liveGoal: a satisfied goal still owing a landing under the merge grant has work an agent may do alone.
  if (["cancelled", "accepted", "migrated", "satisfied"].includes(goal.status) && !liveGoal(context, goalId)) {
    return { waiting: true, reason: goal.status };
  }
  let graph;
  try { graph = readJson(paths.graph(workspace, goalId)); }
  catch { return { waiting: false, unreadable: true }; }
  // Selection decides: a scoped decision holds only its dependents, so a goal with other unblocked work is not held.
  const next = selectNextAction(processRoot, workspace, goalId, { ...selectionActions(context, goalId) });
  if (next.human_authorization_required) return { waiting: true, reason: "waiting" };
  if (next.action === "none") return { waiting: true, reason: goal.status };
  return { waiting: false, next };
}

/** Whether selection would stop this goal for a person: the same rule `next` and the queue apply. */
// governs: B-db2faf51
export function goalNeedsPerson(context, goalId) {
  const state = queueWaiting(context, goalId);
  // A goal with no action to offer (paused, or selection none) cannot take work, exactly as otherEligibleGoal reads it.
  return state.waiting === true || state.unreadable === true;
}

/* ------------------------------------------- cross-domain session ingestion */

// Session homes read without a person running `usage read`. A fixture workspace
// is not scanned unless one of these names a directory, so a test never walks
// the real home.
// governs: B-351761cb
export const GDD_CLAUDE_SESSION_ROOT = "GDD_CLAUDE_SESSION_ROOT";
// governs: B-351761cb
export const GDD_CODEX_SESSION_ROOT = "GDD_CODEX_SESSION_ROOT";
// governs: B-351761cb
export const GDD_GROK_SESSION_ROOT = "GDD_GROK_SESSION_ROOT";
// governs: B-351761cb
export const GDD_GEMINI_SESSION_ROOT = "GDD_GEMINI_SESSION_ROOT";

/**
 * Where each provider's sessions live. An explicit root limits the scan to
 * the providers that were named; the others are not the real home.
 */
// governs: B-351761cb
export function sessionRoots() {
  const explicit = {
    claude: process.env[GDD_CLAUDE_SESSION_ROOT] || null,
    codex: process.env[GDD_CODEX_SESSION_ROOT] || null,
    grok: process.env[GDD_GROK_SESSION_ROOT] || null,
    gemini: process.env[GDD_GEMINI_SESSION_ROOT] || null,
  };
  if (explicit.claude || explicit.codex || explicit.grok || explicit.gemini) return { explicit: true, roots: explicit };
  const home = resolveUserHome(process.env);
  return {
    explicit: false,
    roots: {
      claude: home ? join(home, ".claude", "projects") : null,
      codex: home ? join(home, ".codex", "sessions") : null,
      grok: home ? join(home, ".grok", "sessions") : null,
      gemini: home ? join(home, ".gemini", "antigravity-cli", "brain") : null,
    },
  };
}

/** The latest `recorded_at` in the ledger, or 0 when it holds nothing. */

// governs: B-351761cb, B-c6d58b95, B-dbffe079
function describedProvidersMap(workspace) {
  const path = paths.models(workspace);
  if (!existsSync(path)) return {};
  try {
    const parsed = readJson(path);
    return parsed && typeof parsed.providers === "object" && !Array.isArray(parsed.providers) ? parsed.providers : {};
  } catch {
    return {};
  }
}

/**
 * Records this repository's session files. With `bornAfterMs`, only files
 * created during a run are read and they are fixed to that run's goal, role
 * and node. Without it, files newer than the ledger's latest `recorded_at`
 * are placed by the session's own controller invocations. A fixture
 * workspace skips host session-root scans unless a session-root variable
 * names what to read, while run-local ACP sidecars (`acpMetaPaths`) are still
 * ingested directly by `sessionId` (with canonical `source: "read"` sidecar
 * fallback when the transcript file is absent).
 */
// governs: B-351761cb, B-855bc18c
export function syncSessions(context, { untilMs, sinceMs = null, bornAfterMs = null, fixed = null, role = null, nodeId = null, acpMetaPaths = [] } = {}) {
  const chosen = sessionRoots();
  const allowHostSessionRoot = chosen.explicit || !fixtureWorkspace(context.workspace);
  if (!allowHostSessionRoot && !acpMetaPaths.length) return { written: 0, unreadable: [] };
  const roots = repositoryRoots(context.workspace);
  let written = 0;
  const unreadable = [];
  if (allowHostSessionRoot && Number.isFinite(untilMs)) {
    const since = sinceMs ?? ledgerWatermark(context);
    const windows = fixed ? null : certificationWindows(context.workspace);
    const attribute = fixed ? null : eventAttribution(context.workspace);
    const files = [];
    if (chosen.roots.claude) for (const path of claudeSessionFiles(chosen.roots.claude, roots, since, untilMs, bornAfterMs)) files.push(["claude", path]);
    if (chosen.roots.codex) for (const path of codexSessionFiles(chosen.roots.codex, since, untilMs, bornAfterMs)) files.push(["codex", path]);
    if (chosen.roots.grok) for (const path of grokSessionFiles(chosen.roots.grok, roots, since, untilMs, bornAfterMs)) files.push(["grok", path]);
    for (const [provider, path] of files) {
      const result = ingestSessionFile(context, provider, path, { roots, fixed, role, nodeId, attribute, windows, requireKnownCwd: true });
      written += result.written || 0;
      if (result.unreadable) unreadable.push(result.unreadable);
    }
  }
  if (acpMetaPaths.length && fixed) {
    const acpResult = ingestAcpSidecars(context, acpMetaPaths, {
      geminiSessionRoot: chosen.roots.gemini,
      grokSessionRoot: chosen.roots.grok,
      allowHostSessionRoot,
      providers: describedProvidersMap(context.workspace),
      roots,
      fixed,
      role,
      nodeId,
    });
    written += acpResult.written;
    unreadable.push(...acpResult.unreadable);
  }
  return { written, unreadable };
}

/**
 * Records the ACP session transcripts and/or sidecars written by `certify run`
 * inside parent-owned `metaDir`, fixed to the goal as `certifier`, including
 * failed/fallthrough attempts. `fixtureWorkspace` gating applies only to host
 * session-root scans and never suppresses `metaDir` sidecar reads.
 */
// governs: B-351761cb
export function syncCertifierAcpSessions(context, { metaDir, goalId, nodeId, round }) {
  if (!metaDir || !existsSync(metaDir)) return { written: 0, unreadable: [] };
  let sidecars;
  try {
    sidecars = readdirSync(metaDir).filter((name) => name.endsWith(".acp.json")).sort().map((name) => join(metaDir, name));
  } catch {
    return { written: 0, unreadable: [] };
  }
  if (!sidecars.length) return { written: 0, unreadable: [] };
  const chosen = sessionRoots();
  const allowHostSessionRoot = chosen.explicit || !fixtureWorkspace(context.workspace);
  const roots = repositoryRoots(context.workspace);
  return ingestAcpSidecars(context, sidecars, {
    geminiSessionRoot: chosen.roots.gemini,
    grokSessionRoot: chosen.roots.grok,
    allowHostSessionRoot,
    providers: describedProvidersMap(context.workspace),
    roots,
    fixed: { kind: "goal", id: goalId },
    role: "certifier",
    nodeId,
    round,
  });
}

/**
 * Who authorized an envelope change: always a person named with
 * --approved-by. Narrowing an envelope is how a failing case gets excused and
 * widening it is how an unsupported one becomes a failure, so no autonomous
 * grant covers either (decision 5); a missing or blank name refuses
 * `missing_approval`. A dry run with no name at all is excused exactly as
 * every other gate excuses it (`approvalExcusedByDryRun`).
 */
// governs: B-4ea7e460, B-3968c610
export function envelopeApproval(context, action) {
  if (approvalExcusedByDryRun(context)) return DRY_RUN_APPROVER;
  const approver = one(context.flags, "approved-by");
  if (!approver || approver === true || !String(approver).trim()) {
    fail("missing_approval", `${action} requires --approved-by naming the person who authorized it; an autonomous grant does not cover an envelope change`, { action });
  }
  return String(approver).trim();
}

/** The flags that state a goal envelope delta. */
// governs: B-3968c610
export const ENVELOPE_DELTA_FLAGS = ["envelope-narrow", "envelope-widen", "envelope-remove"];

/** The goal envelope delta the --envelope-* flags state, or null when none is given. */
// governs: B-3968c610
export function envelopeDeltaFromFlags(context) {
  if (!ENVELOPE_DELTA_FLAGS.some((flag) => context.flags.has(flag))) return null;
  const given = {
    narrow: many(context.flags, "envelope-narrow").map((value) => parseEnvelopeEntry(value, "envelope-narrow")),
    widen: many(context.flags, "envelope-widen").map((value) => parseEnvelopeEntry(value, "envelope-widen")),
    remove: many(context.flags, "envelope-remove").map((value) => envelopeIdFrom(value, "envelope-remove")),
  };
  // Checked as given, before anything merges or de-duplicates it: an id the
  // flags name twice -- across narrow and widen, removed twice, or removed
  // and restated -- says two things at once, and a merge would otherwise
  // silently keep one of them or drop both (goal amend).
  refuseEnvelopeIdTwice(given);
  return given;
}

/**
 * A goal envelope delta checked and authorized, as `goal.json` stores it, or
 * null when the delta is empty. An id named twice across narrow and widen, or
 * both kept and removed, refuses `invalid_value`; a removed id the repository
 * envelope does not hold refuses `unknown_entry`; then a person's
 * --approved-by is required (`envelopeApproval`).
 */
// governs: B-3968c610
export function goalEnvelopeDelta(context, delta, action = "setting a goal's operating envelope") {
  if (!delta || !goalDeltaSize(delta)) return null;
  const narrow = delta.narrow || [];
  const widen = delta.widen || [];
  const remove = delta.remove || [];
  refuseEnvelopeIdTwice(delta);
  const base = repositoryEnvelope(context.processRoot, context.workspace);
  const unknown = remove.find((id) => !base.entries.some((entry) => entry.id === id));
  if (unknown) fail("unknown_entry", `${unknown} is not an entry of the ${base.source} envelope, so there is nothing to remove`, { entry_id: unknown, source: base.source });
  const approver = envelopeApproval(context, action);
  return {
    ...(narrow.length ? { narrow } : {}),
    ...(widen.length ? { widen } : {}),
    ...(remove.length ? { remove } : {}),
    approved_by: approver,
    approved_at: context.now,
  };
}

/**
 * What `goal amend`'s envelope flags make of the goal's envelope, or null
 * when none is given: `--envelope-clear` drops the delta whole; otherwise
 * the new narrow and widen entries replace the goal's own of the same id and
 * are added beside the rest, and --envelope-remove ids join its remove list.
 * The result is checked and authorized by `goalEnvelopeDelta`, so every
 * envelope change -- clearing included -- needs a person's --approved-by.
 */
// governs: B-3968c610
export function amendedGoalEnvelope(context, goal) {
  const clear = context.flags.has("envelope-clear");
  const given = envelopeDeltaFromFlags(context);
  if (!clear && !given) return null;
  if (clear && given) fail("invalid_value", "--envelope-clear and --envelope-narrow/--envelope-widen/--envelope-remove say opposite things; supply one", { flag: "--envelope-clear" });
  const action = "changing this goal's operating envelope";
  if (clear) {
    if (!goal.envelope) fail("no_change", `${goal.id} carries no goal envelope to clear`, { goal_id: goal.id });
    return { envelope: null, approved_by: envelopeApproval(context, action) };
  }
  const current = goal.envelope || {};
  const upsert = (existing = [], added = []) => [...existing.filter((entry) => !added.some((item) => item.id === entry.id)), ...added];
  const merged = {
    narrow: upsert(current.narrow, given.narrow),
    widen: upsert(current.widen, given.widen),
    remove: [...new Set([...(current.remove || []), ...given.remove])],
  };
  // An entry moving between narrow and widen is restated, not named twice.
  merged.narrow = merged.narrow.filter((entry) => !given.widen.some((item) => item.id === entry.id));
  merged.widen = merged.widen.filter((entry) => !given.narrow.some((item) => item.id === entry.id));
  const envelope = goalEnvelopeDelta(context, merged, action);
  // A merge that leaves nothing is the delta cleared, still by a person.
  return { envelope, approved_by: envelope ? envelope.approved_by : envelopeApproval(context, action) };
}

/**
 * Which reviewer config applies, first hit wins: an override
 * (`--certification-config`, else `GDD_CERTIFICATION_CONFIG`), the
 * checkout's own `.gdd/certification.json`, then the repository-scoped file
 * in the git common directory. `null` when none exists. Nothing machine-wide
 * or under $HOME is consulted: two projects on one machine never share a
 * reviewer config. An override is an explicit instruction, so one that is
 * not an absolute path to an existing file refuses rather than falling
 * through to a layer the orchestrator did not ask for.
 */
// governs: B-661e24d4
export function certificationSource(context) {
  const flag = one(context.flags, "certification-config");
  return resolveCertificationSource(context.workspace, flag);
}

/**
 * The applicable reviewer config and where it came from, or `null` when none
 * is configured. Every source is parsed the same way -- a JSON object, else
 * `malformed_certification` naming the file. Field-level checks
 * (`requireReviewerFields`, `timeout_ms`, `sweep_batch_chars`) stay with
 * their readers, in the order each command already checks them.
 */
// governs: B-661e24d4
export function readCertificationConfig(context) {
  return readCertificationConfigFromSource(context.workspace, certificationSource(context));
}

/**
 * The reviewer half of a resolved config, checked where a reviewer is about
 * to be invoked -- after `--sweep`'s cap check, so a record with no cap still
 * refuses `sweep_batch_unconfigured` first (B-9378a64d).
 */
/**
 * The resolved config with its reviewer fields checked, or null when none is
 * configured: what every reader but the sweep cap consults.
 */
// governs: B-661e24d4
export function configuredReviewer(context) {
  const resolved = readCertificationConfig(context);
  if (resolved !== null) requireReviewerFields(resolved);
  return resolved;
}

// How long a brief waits for each distribution gate it runs. The validator
// suite in this repository takes about two minutes on a laptop; a gate that
// has not answered in ten is reported unavailable rather than held open.
/**
 * Every gate child runs with GDD_GATES_RUNNING=1. A brief assembled while
 * that variable, or NODE_TEST_CONTEXT, is set to anything non-empty runs no
 * gate: a test in the suite that builds a follow-up brief would otherwise run
 * the suite that runs that test, without bound. `node --test` sets
 * NODE_TEST_CONTEXT for every process a test file spawns, so no test file has
 * to remember to opt out. A test that needs real gate results from a
 * fixture's own throwaway process root clears both variables for that one
 * child explicitly; nothing else does.
 */
// governs: B-59ad13e5
export const GATES_RUNNING_ENV = "GDD_GATES_RUNNING";

// governs: B-59ad13e5
// Read directly, not through a loop, so the contract generator sees the read.
export function gateSkipReason() {
  if (process.env[GATES_RUNNING_ENV]) return [GATES_RUNNING_ENV, "inside a gate run"];
  if (process.env.NODE_TEST_CONTEXT) return ["NODE_TEST_CONTEXT", "inside a node --test run"];
  return null;
}

/**
 * Run one gate as a child process for gatesAtHeadLines: `{ stdout, status }`
 * on any exit, or `{ unavailable: <reason> }` when the process could not run
 * or timed out. A non-zero exit is a result here, not a failure to run --
 * every gate exits non-zero when it finds something.
 */
// governs: B-59ad13e5, B-661e24d4
export function runBriefGate(command, args, cwd) {
  // A brief assembled from inside a `node --test` run (the suite certifies
  // fixtures) inherits NODE_TEST_CONTEXT, under which a nested runner
  // reports to its parent in a serialized form instead of printing TAP.
  const env = gitProcessEnv();
  delete env.NODE_TEST_CONTEXT;
  // An orchestrator's reviewer override pins this certification, not the
  // fixtures the gate's suite builds, which each configure their own.
  delete env[CERTIFICATION_OVERRIDE_ENV];
  env[GATES_RUNNING_ENV] = "1";
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", timeout: BRIEF_GATE_TIMEOUT_MS, maxBuffer: CERTIFY_MAX_BUFFER, env,
  });
  if (result.error) return { unavailable: result.error.code === "ETIMEDOUT" ? "timed out" : (result.error.code || result.error.message) };
  if (result.signal) return { unavailable: `signal ${result.signal}` };
  return { stdout: String(result.stdout ?? ""), status: result.status };
}

/**
 * The goal's newest test evidence, and its authenticated record when that run is still current.
 * A clean run on a clean checkout is current at the same commit and selection, as it always was.
 * A dirty run, or any run on a dirty checkout, is current only when its stored input snapshot
 * equals one taken now in the environment a fresh brief run would have. `stale` says why the
 * newest passing run is not current; `dirty_reuse` marks a dirty run proved unchanged.
 */
// governs: B-59ad13e5
export function briefRunState(context, goalId) {
  const tx = new GoalTx(context, goalId);
  const owned = { ...getGoalWriteLock(goalId), goalId, carry: context.ownedCarryLock };
  const revision = repositoryRevision(context.workspace, true, owned);
  const evidence = tx.graph.nodes.filter(node => node.attributes?.kind === "test_run" && node.attributes.subject_id === goalId)
    .sort((a, b) => b.id.localeCompare(a.id, "en", { numeric: true }))[0];
  const record = authenticatedGoalRun(context, tx, evidence);
  const newest = record ? { record, evidence } : null;
  if (!record || evidence.attributes.verdict !== "pass") return { current: null, newest, stale: null };
  const stale = why => ({ current: null, newest, stale: why });
  if (record.commit !== revision.commit) return stale("commit changed");
  const select = record.kind === "coarse" ? selectCoarseTests : selectTargetedTests;
  let fingerprintNow;
  try { fingerprintNow = select(context.workspace, context.processRoot, tx.goal).fingerprint; }
  catch (error) {
    if (!(error instanceof ControllerError)) throw error;
    return stale("selection could not be computed: " + error.code);
  }
  if (evidence.attributes.fingerprint !== fingerprintNow) return stale("selection changed");
  if (!record.dirty && !revision.dirty) {
    if (record.groups.some(group => group.invocations.some(item => item.reused_from || item.rerun_of))) {
      const comparison = goalRunInputsComparison(context.workspace, record, owned);
      if (comparison.reason !== "same") return stale(reuseRefusal(comparison));
    }
    return { current: newest, newest, stale: null };
  }
  const comparison = withGateEnvironment(() => goalRunInputsComparison(context.workspace, record, owned));
  if (comparison.reason !== "same") return stale(reuseRefusal(comparison));
  return { current: newest, newest, stale: null, dirty_reuse: revision.dirty ? "checkout" : "run" };
}

/**
 * Run `action` in the environment a brief's gate run has: NODE_TEST_CONTEXT and
 * GDD_CERTIFICATION_CONFIG cleared and GDD_GATES_RUNNING=1, the caller's restored afterwards.
 */
// governs: B-59ad13e5, B-661e24d4
export function withGateEnvironment(action) {
  const saved = { ...process.env };
  try {
    delete process.env.NODE_TEST_CONTEXT;
    delete process.env[CERTIFICATION_OVERRIDE_ENV];
    process.env[GATES_RUNNING_ENV] = "1";
    return action();
  } finally {
    for (const key of ["NODE_TEST_CONTEXT", CERTIFICATION_OVERRIDE_ENV, GATES_RUNNING_ENV]) {
      if (Object.hasOwn(saved, key)) process.env[key] = saved[key];
      else delete process.env[key];
    }
  }
}

/** Controller test evidence is authenticated and current before a brief relies on it. */
// governs: B-59ad13e5
export function briefTestRun(context, goalId) {
  const state = briefRunState(context, goalId);
  return { ...(state.current ?? recordBriefTestRun(context, goalId)), reuse: reuseNote(state) };
}

/**
 * An advisor brief carries the cheapest current evidence and never starts a
 * whole-suite run: a current passing run, else a targeted run, else the newest
 * recorded run marked not current. `scope` says which.
 */
// governs: B-9eb0f797
export function advisorTestRun(context, goalId) {
  const state = briefRunState(context, goalId);
  const { current, newest } = state;
  const reuse = reuseNote(state);
  if (current) return { ...current, scope: "current", reuse };
  if (briefTestMode(context, goalId) === "targeted") return { ...recordBriefTestRun(context, goalId, "targeted"), scope: "targeted", reuse };
  return newest ? { ...newest, scope: "not_current", reuse } : { scope: "none" };
}

/** Targeted when the controller can select the goal's tests, else the whole-suite fallback. */
// governs: B-59ad13e5
export function briefTestMode(context, goalId) {
  try {
    selectCoarseTests(context.workspace, context.processRoot, readJson(paths.goal(context.workspace, goalId)));
  } catch (error) {
    if (!(error instanceof ControllerError) || error.code !== "coarse_run_unnecessary") throw error;
    return "targeted";
  }
  return "coarse";
}

/** Record through the ordinary controller route with the same child environment as other gates. */
// governs: B-59ad13e5, B-661e24d4
export function recordBriefTestRun(context, goalId, mode = briefTestMode(context, goalId)) {
  const flags = new Map([["goal", [goalId]], ["mode", [mode]]]);
  return withGateEnvironment(() => {
    const run = commands["test run"]({ ...context, flags, explicitOperationId: null, intent: context.intent + " brief gates" });
    const fresh = new GoalTx(context, goalId);
    const evidence = fresh.graph.nodes.find(node => node.attributes?.run_id === run.id);
    const record = authenticatedGoalRun(context, fresh, evidence);
    if (!record) fail("test_run_unreadable", "the brief's controller test run could not be authenticated");
    return { record, evidence };
  });
}

/** Runtime names and summaries are quoted as data, never interpreted as directions. */
// governs: B-59ad13e5, B-f0d5f127, B-9eb0f797
// governs: B-926a444f, B-454f139c
function briefTestLinesWithRefs(context, goalId, rerun = false, advisor = false) {
  if (readJson(paths.goal(context.workspace, goalId)).test_registry_required === true) return registryBriefLinesWithRefs(context, goalId, advisor);
  try {
    const run = advisor ? advisorTestRun(context, goalId) : rerun ? recordBriefTestRun(context, goalId) : briefTestRun(context, goalId);
    if (run.scope === "none") {
      return {
        lines: ["tests: (not run: no goal test run is recorded; an advisor brief does not start a whole-suite run, which is left to certification)", ADVISOR_TEST_LIMIT],
        refs: { registryPath: null, runIds: [] },
      };
    }
    const { record, evidence } = run;
    const invocations = record.groups.flatMap(group => group.invocations);
    const instances = invocations.flatMap(item => item.instances).filter(item => item.kind === "test");
    const failed = instances.filter(item => item.outcome === "fail");
    const passed = instances.filter(item => item.outcome === "pass");
    const unavailable = invocations.flatMap(item => item.reasons.map(reason => escapeBriefLine(reason)));
    const summary = !invocations.length ? "(unavailable: no configured test invocations)"
      : unavailable.length ? "(unavailable: " + unavailable.join("; ") + ")"
      : record.groups.some(group => group.results === "exit") ? "exit-status-only " + evidence.attributes.verdict + " (test counts unavailable)"
      : passed.length + " passed, " + failed.length + " failed (" + instances.length + " tests); " + evidence.attributes.verdict;
    const runIds = [...new Set([record.id, run.reuse?.run_id].filter((id) => typeof id === "string" && id))];
    return {
      lines: ["tests: " + record.id + "; " + summary + "; evidence " + evidence.id + (record.dirty ? "; dirty checkout" : "")
          + (run.scope === "not_current" ? "; run at " + record.commit : ""),
        ...briefReuseLines(run),
        ...failed.map(item => "- not ok: " + escapeBriefLine(item.title)),
        ...(advisor ? [ADVISOR_TEST_SCOPE[run.scope], ADVISOR_TEST_LIMIT] : [])],
      refs: { registryPath: null, runIds },
    };
  } catch (error) {
    if (!(error instanceof ControllerError)) throw error;
    return {
      lines: ["tests: (unavailable: " + escapeBriefLine(error.code + ": " + error.message) + ")", ...(advisor ? [ADVISOR_TEST_LIMIT] : [])],
      refs: { registryPath: null, runIds: [] },
    };
  }
}

/** Runtime names and summaries are quoted as data, never interpreted as directions. */
// governs: B-59ad13e5, B-f0d5f127, B-9eb0f797
// governs: B-926a444f
export function briefTestLines(context, goalId, rerun = false, advisor = false) {
  return briefTestLinesWithRefs(context, goalId, rerun, advisor).lines;
}

/** A registry goal's tests for a reviewer: its record's counts and what stands in the way. No run is reused or started. */
// governs: B-926a444f, B-454f139c
function registryBriefLinesWithRefs(context, goalId, advisor) {
  const tx = new GoalTx(context, goalId);
  const read = readRegistry(context.workspace, context.processRoot, goalId, tx.events);
  const closing = advisor ? [ADVISOR_TEST_LIMIT] : [];
  if (read.state !== "available") {
    return {
      lines: [`tests: (unavailable: registry ${read.state === "missing" ? "not yet filled; gdd test registry init" : escapeBriefLine(read.reason)})`, ...closing],
      refs: { registryPath: null, runIds: [] },
    };
  }
  const counts = registryCounts(read.registry);
  const named = (label, entries) => {
    const { entries: rows, total } = namedEntries(entries);
    return [...rows.map((row) => `- ${label}: ${row.entry_id} ${escapeBriefLine(row.test)} (${row.last_cause})`), ...(total > rows.length ? [`- ${label}: and ${total - rows.length} more`] : [])];
  };
  const head = currentHead(context.workspace);
  const passes = read.registry.entries.filter((entry) => entry.status === "PASS");
  const credit = head ? registryCredit(context.workspace, read.registry, head) : { exitOnly: new Set() };
  const registryPath = `.gdd/goals/${goalId}/registry.json`;
  return {
    lines: [
      `tests: ${counts.entries} required, ${counts.pass} passed, ${counts.exit_only} by exit code only, ${counts.pending} pending, ${counts.fail} failed; registry revision ${counts.revision}, digest ${counts.digest}; ${registryPath}`,
      "test reuse: no run is reused or started for this brief; passing tests are not run again.",
      ...named("not passing", read.registry.entries.filter((entry) => entry.status !== "PASS")),
      ...(head ? named("stale at HEAD", stalePasses(context.workspace, read.registry, head)) : passes.length ? ["- stale at HEAD: no commit to compare with"] : []),
      ...named("exit-only", passes.filter((entry) => entry.history.at(-1).detail.attribution === "group_exit")),
      ...(credit.exitOnly.size ? [`exit-only credit: ${[...credit.exitOnly].sort().join(", ")}`] : []),
      ...closing,
    ],
    refs: { registryPath, runIds: [] },
  };
}

/** A registry goal's tests for a reviewer: its record's counts and what stands in the way. No run is reused or started. */
// governs: B-926a444f
export function registryBriefLines(context, goalId, advisor) {
  return registryBriefLinesWithRefs(context, goalId, advisor).lines;
}

/** Every round carries controller gates and structured brief references; only the process source runs distribution checks. */
// governs: B-59ad13e5, B-f0d5f127, B-9eb0f797, B-454f139c
export function gatesAtHeadWithRefs(context, goalId, rerun = false, { advisor = false } = {}) {
  const { workspace, processRoot } = context;
  const lines = ["Gates at HEAD:", `commit: ${currentHead(workspace) || "(unavailable: not a git repository)"}`];
  const processSource = repoKind(workspace).kind === "process_source";
  const skip = gateSkipReason();
  if (skip || context.dryRun) {
    lines.push(skip ? "NOT RUN: nested gate/test brief (GDD_GATES_RUNNING or NODE_TEST_CONTEXT is set); no gates executed." : "NOT RUN: dry run; no gates executed.",
      "tests: (unavailable: gates not run)",
      ...(processSource ? ["surfaces check: not run", "validate.mjs --ci: not run", "contract: not run"] : []), "");
    return { lines, refs: { registryPath: null, runIds: [] } };
  }
  const tests = briefTestLinesWithRefs(context, goalId, rerun, advisor);
  lines.push(...tests.lines);
  if (!processSource) return { lines: [...lines, ""], refs: tests.refs };

  const controllerPath = join(processRoot, "gdd.mjs");
  const surfaces = runBriefGate(process.execPath, [controllerPath, "--workspace", workspace, "--process-root", processRoot, "surfaces", "check", "--json"], workspace);
  lines.push(`surfaces check: ${gateVerdict(surfaces, (report) => (report.ok ? "ok" : `${report.drift?.length ?? 0} drifted, ${report.orphans?.length ?? 0} orphaned`))}`);

  const validate = runBriefGate(process.execPath, [join(processRoot, "validators", "validate.mjs"), "--process-root", processRoot, "--workspace", workspace, "--ci", "--all", "--allow-empty"], workspace);
  lines.push(`validate.mjs --ci: ${gateVerdict(validate, (report) => {
    // Under --ci an active goal's incomplete predicates are listed but do
    // not fail it, so only a goal whose own `passed` is false contributes.
    const errors = (report.process?.errors?.length ?? 0) + (report.behaviors?.errors?.length ?? 0)
      + (report.goals ?? []).filter((goal) => goal.passed === false)
        .reduce((sum, goal) => sum + (goal.checks ?? []).reduce((inner, check) => inner + (check.errors?.length ?? 0), 0), 0);
    return `exit ${validate.status}, ${errors} error${errors === 1 ? "" : "s"}`;
  })}`);

  const contract = runBriefGate(process.execPath, [controllerPath, "--workspace", workspace, "--process-root", processRoot, "contract", "--json"], workspace);
  lines.push(`contract: ${contractGateVerdict(contract)}`);
  lines.push("");
  return { lines, refs: tests.refs };
}

/** Every round carries controller gates; only the process source runs distribution checks. */
// governs: B-59ad13e5, B-f0d5f127, B-9eb0f797
export function gatesAtHeadLines(context, goalId, rerun = false, options = {}) {
  return gatesAtHeadWithRefs(context, goalId, rerun, options).lines;
}

/** Keep authentication independent of the editable receipt and report files. */
// governs: B-a1038377
export function recordEffectiveReceipt(context, goalId, subject, receipt) {
  const tx = new GoalTx(roundContext(context), goalId);
  const provenance = {
    protocol: receipt.protocol, effective_verdict: receipt.verdict, raw_verdict: receipt.raw_verdict,
    transcript_fingerprint: receipt.transcript_fingerprint, brief_fingerprint: receipt.brief_fingerprint,
    assessment_fingerprint: fingerprint(receipt.assessment), result: receipt.result,
    code_fingerprint: receipt.assessment.code_fingerprint, contract_fingerprint: receipt.assessment.contract_fingerprint,
  };
  const bindings = receipt.assessment.adjudication_bindings;
  const decisions = [...(receipt.assessment.human_decisions || []), ...(receipt.assessment.agent_decisions || [])].map(row => ({ id: row.decision_id, fingerprint: fingerprint(tx.node(row.decision_id).attributes) }));
  tx.commit("certification.receipted", { subject_id: subject, receipt_fingerprint: effectiveReceiptFingerprint(receipt), provenance, bindings, decisions });
}

/**
 * Writes the `certification.answered` event for a round the reviewer
 * answered, one per reviewer invocation, with the minor findings it listed
 * recorded as non-blocking findings naming the round. Every invocation is
 * its own round even when the reviewer's text repeats byte for byte: a
 * deterministic reviewer answering the same FAIL again has still been asked
 * again. The first answered round of a subject carries the budget it drew,
 * as `roundBudgetState` reads it. Returns the event's payload.
 */
// governs: B-6b88b770
// governs: B-41da9943, B-31af6fc8, B-26109b60, B-27abf4e6, B-d7b159f9, B-e5a20a86, B-f1507ffb, B-589274ed
export function recordAnsweredRound(context, goalId, subject, answer) {
  const tx = new GoalTx(roundContext(context), goalId);
  const prior = answeredRounds(tx.events, subject);
  const round = prior.length + 1;
  const subjectNode = tx.node(subject, { required: false }) ? subject : goalId;
  const findingIds = answer.minor_findings.map((line) => tx.addNode("finding", `Minor finding, answered round ${round} of ${subject}: ${line}`, {
    status: "pending",
    attributes: {
      classification: "defect", blocking: false, summary: line, subject_id: subjectNode, affected_node_ids: [],
      round: { subject_id: subject, round, transcript_fingerprint: answer.transcript_fingerprint },
      blocking_claim: controllerBlockingClaim(context, "certify answer: a minor finding of an answered round does not block", false),
    },
  }).id);
  // The certifier's reasons for each NOT MET id, read from its structured
  // report, which the gitignored receipt alone would otherwise keep.
  const reasons = certifierReasons(answer.assessment?.report, answer.not_met,
    (ref) => { const node = tx.node(ref, { required: false }); return node?.attributes?.summary ?? node?.title; },
    (path) => !changedPathProblem(path));
  const repeat = repeatCause(context.workspace, tx, prior.at(-1), subject, answer.not_met, reasons);
  const payload = {
    subject_id: subject, round, verdict: answer.verdict, head_commit: answer.head_commit,
    transcript_fingerprint: answer.transcript_fingerprint, not_met: answer.not_met,
    ...(reasons ? { reasons } : {}),
    ...(repeat.length ? { repeat_cause: repeat } : {}),
    ...(answer.gaps ? { gaps: answer.gaps } : {}),
    // Which rung answered and how many tokens it reported, copied from the
    // receipt, which is gitignored: canonical state keeps the reviewer's cost.
    rung: answer.rung, tokens: answer.tokens,
    ...(answer.assessment ? { assessment: answer.assessment } : {}),
    // What evidence record trusts about the corrections, in canonical state
    // rather than the editable receipt: the reviewer's stdout by fingerprint,
    // and the wording each named item had when the brief was built.
    ...(answer.wording_read ? { stdout_fingerprint: answer.stdout_fingerprint, wording_read: answer.wording_read } : {}),
    ...(prior.length ? {} : { budget: roundBudgetState(tx.goal, tx.graph, tx.events, subject).base }),
    ...(findingIds.length ? { minor_finding_ids: findingIds } : {}),
    ...(answer.post_budget_filed_defects?.length ? { post_budget_filed_defects: answer.post_budget_filed_defects } : {}),
  };
  tx.commit("certification.answered", payload);
  return payload;
}

/** Completion display receives subjects from the predicate producer, never from diagnostic prose. */
// governs: B-1d2d9ff1
export function completionAudit(context, goalId, ciMode = false) {
  if (bool(context.flags, "json") || !bool(context.flags, "text")) return validateGoal(context.processRoot, context.workspace, goalId, ciMode);
  const presentation = context.completionPresentation ||= { goal_id: goalId, subjects: new Map() };
  return validateGoal(context.processRoot, context.workspace, goalId, ciMode, (check, subjects) => {
    presentation.subjects.set(JSON.stringify([goalId, check]), subjects);
  });
}

/**
 * certify run refuses `failing_before_unrecorded` while a criterion claims a
 * test failed before the change and some test file it names in backticks has
 * no failing run on a clean pre-change commit: an admissible, authenticated
 * goal test run whose record lists that file failing, was taken on a clean
 * tree, and names a commit where every non-test path in the goal's changed set
 * has its bytes from base_commit. A changed set of tests only is not checked.
 */
// governs: B-3b6c2a21, B-7d943de1
export function enforceFailingBeforeRecorded(context, goalId) {
  const tx = new GoalTx(context, goalId);
  const { missing, nonTest } = evaluateFailingBefore(context.workspace, goalId, tx.goal, tx.graph, (evidence) => authenticatedGoalRun(context, tx, evidence));
  if (!missing.length) return;
  fail("failing_before_unrecorded", `${missing.map((row) => `${row.success_id} claims ${row.file} fails without the change`).join("; ")}, and no clean goal test run at a pre-change commit shows it failing. Commit the test alone on top of ${tx.goal.base_commit.slice(0, 12)} (adding it there when it did not exist at base), run gdd test run --goal ${goalId} at that commit, then return to the change`, {
    goal_id: goalId, base_commit: tx.goal.base_commit, missing, non_test_paths: nonTest,
    next: `at a commit whose non-test changed paths match ${tx.goal.base_commit} byte for byte and that adds only the named test, run gdd test run --goal ${goalId} on a clean tree, then run certify run again`,
  });
}

// governs: B-473384e9, B-9da8d4a1, B-bf86bcf8
export function collectGoalBehaviorBlockers(gateContext, tx, changed, blockers, warnings = null) {
  const catalogReadable = capturePreflightGate(blockers, "behavior_gates", () => enforceReadableCatalog(gateContext, tx, changed));
  if (catalogReadable) {
    enforceAnchors(gateContext, tx, changed, { collectBlockers: blockers });
    capturePreflightGate(blockers, "behavior_gates", () => enforceOutcomeLinks(gateContext, tx));
    capturePreflightGate(blockers, "behavior_gates", () => enforceConflicts(gateContext, tx));
    capturePreflightGate(blockers, "behavior_gates", () => enforceRetires(gateContext, tx));
  }
  if (!gateContext.beforeCertification) {
    capturePreflightGate(blockers, "behavior_gates", () => enforcePassAfterBudget(tx));
  }
  let inputs = null;
  capturePreflightGate(blockers, "behavior_gates", () => {
    inputs = recordedCloseBehaviorInputs(gateContext, tx);
  });
  if (inputs && catalogReadable) {
    const blockersBeforeOverlap = blockers.length;
    const overlapResult = enforceBehaviorOverlap(
      gateContext, tx, changed, inputs.unaffected, inputs.waivedOutcomes, inputs.shortWaivers, inputs.statementReads,
      { collectBlockers: blockers },
    );
    const addedOverlapBlocker = blockers.slice(blockersBeforeOverlap).some((entry) => entry.code === "behavior_overlap_unaddressed");
    const hiddenSources = overlapResult?.declarations_hidden_sources || [];
    if (warnings && !addedOverlapBlocker && hiddenSources.length) {
      pushPreflightEntry(
        warnings,
        "behavior_gates",
        "declarations_hidden",
        `Declaration narrowing fell back to file grain due to declarations_hidden: ${formatDeclarationsHiddenSources(hiddenSources)}`,
        { declarations_hidden_sources: hiddenSources },
      );
    }
    capturePreflightGate(blockers, "behavior_gates", () => enforceBehaviorDelta(gateContext, tx, changed));
    capturePreflightGate(blockers, "behavior_gates", () => enforcePlanDivergence(gateContext, tx, inputs.deviations));
  }
}

// governs: B-473384e9, B-9da8d4a1, B-bf86bcf8
export function collectGoalPreflight(context, goalId, mode, { sessionAdmitted = false } = {}) {
  const blockers = [];
  const warnings = [];
  const checks = {};
  const gateContext = { ...context, dryRun: true, closeAttempt: null, flags: new Map(), beforeCertification: mode === "certify" };
  enterClosePhase(gateContext, "resolve");
  const tx = new GoalTx(gateContext, goalId);
  noteAttemptTree(gateContext, tx, getGoalWriteLock);
  evaluateGoalPreflightStatus(mode, goalId, tx.goal.status, blockers);
  collectSessionPreflight(context, goalId, blockers, checks, sessionAdmitted);
  const failingBeforeStart = blockers.length;
  capturePreflightGate(blockers, "failing_before", () => enforceFailingBeforeRecorded(context, goalId));
  checks.failing_before = blockers.length > failingBeforeStart ? "fail" : "pass";

  const head = evaluateGoalPreflightDirty(context.workspace, goalId, mode, tx.goal, getGoalWriteLock(goalId), context.ownedCarryLock, blockers, warnings, checks);

  const registryBefore = blockers.length;
  if (mode === "certify") {
    if (tx.goal.test_registry_required === true) {
      let assessment = null;
      if (capturePreflightGate(blockers, "test_registry", () => { assessment = assessTestRegistry(gateContext, tx); })) {
        for (const component of assessment?.components || []) {
          pushPreflightEntry(blockers, "test_registry", component.code, component.message, component.details ?? {});
        }
      }
      checks.test_registry = blockers.length > registryBefore ? "fail" : "pass";
    } else {
      checks.test_registry = "skipped";
    }
  } else {
    let assessment = null;
    if (capturePreflightGate(blockers, "test_registry", () => { assessment = assessGoalTests(gateContext, tx, getGoalWriteLock); })) {
      for (const component of assessment?.components || []) {
        pushPreflightEntry(blockers, "test_registry", component.code, component.message, component.details ?? {});
      }
      checks.test_registry = blockers.length > registryBefore ? "fail" : assessment?.gate === "none" ? "skipped" : "pass";
    } else {
      checks.test_registry = "fail";
    }
  }

  if (mode === "close") {
    const audit = completionAudit(gateContext, goalId);
    evaluateCompletionAuditBlockers(goalId, audit, blockers, checks);
  }

  evaluateGoalPreflightCertification(context.workspace, gateContext, tx, goalId, mode, blockers, checks);

  let changed = null;
  capturePreflightGate(blockers, "behavior_gates", () => { changed = recordedGoalChangedSet(gateContext, tx); });
  if (changed !== null) {
    if (mode === "close") {
      capturePreflightGate(blockers, "dirty", () => enforceHeadCommitted(gateContext, goalId, recordedNamedChangedSet(tx)));
    }
    collectGoalBehaviorBlockers(gateContext, tx, changed, blockers, warnings);
  }
  checks.behavior_gates = blockers.some((entry) => entry.gate === "behavior_gates")
    ? "fail"
    : warnings.some((entry) => entry.gate === "behavior_gates") ? "warn" : "pass";
  if (head) {
    checks.dirty = blockers.some((entry) => entry.gate === "dirty")
      ? "fail"
      : warnings.some((entry) => entry.gate === "dirty") ? "warn" : "pass";
  }

  collectProcessSourceBlockers(context, blockers, checks);
  let anchorDelta = null;
  if (mode === "close") {
    try {
      const deltaResult = collectPreflightAnchorDelta(context, tx.goal);
      checks.anchor_delta = deltaResult.status;
      if (deltaResult.status === "warn") {
        pushPreflightEntry(warnings, "anchor_delta", deltaResult.code, deltaResult.message, deltaResult.details);
      } else if (deltaResult.status === "pass") {
        anchorDelta = deltaResult.anchor_delta;
      }
    } catch (error) {
      if (error instanceof ControllerError && ["state_file_conflicted", "unreadable_state"].includes(error.code)) {
        throw error;
      }
      checks.anchor_delta = "warn";
      pushPreflightEntry(warnings, "anchor_delta", "anchor_delta_unavailable", `Anchor delta unavailable: ${error.message}`, {
        base_commit: tx.goal?.base_commit ?? null,
        reason: error.message,
        ...(error?.code ? { source_code: error.code } : {}),
      });
    }
  } else {
    checks.anchor_delta = "skipped";
  }
  return {
    ok: blockers.length === 0,
    scope: "goal",
    mode,
    goal_id: goalId,
    blockers,
    warnings,
    checks,
    ...(anchorDelta ? { anchor_delta: anchorDelta } : {}),
  };
}

// governs: B-473384e9, B-8d4fc5be, B-2a495ba6
export function collectReleasePreflight(context, releaseId, mode, { sessionAdmitted = false, withFastGate = false, noWait = false } = {}) {
  const path = paths.release(context.workspace, releaseId);
  if (!existsSync(path)) fail("unknown_release", `no such release: ${releaseId}`, { release_id: releaseId });
  const release = readJson(path);
  const blockers = [];
  const warnings = [];
  const checks = {};
  evaluateReleasePreflightStatus(releaseId, release.status, blockers);
  checks.session = "skipped";

  const membersBefore = blockers.length;
  capturePreflightGate(blockers, "release_members", () => recheckGroupedGoals(context, release, "release verify"));
  capturePreflightGate(blockers, "release_members", () => requireMemberLanding(context, release));
  let plannedRestatements = [];
  capturePreflightGate(blockers, "release_members", () => { plannedRestatements = planReleaseRestatements(context, release); });
  capturePreflightGate(blockers, "release_members", () => mergedReleaseMembers(context, release));
  checks.release_members = blockers.length > membersBefore ? "fail" : "pass";

  evaluateReleasePreflightDirty(context.workspace, releaseId, blockers, checks);

  collectProcessSourceBlockers(context, blockers, checks);

  let preVerifyPlan = null;
  if (!withFastGate || blockers.length > 0) {
    checks.fast_gate = "skipped";
  } else {
    const preVerifyEntries = readTestsConfig(context.workspace, context.processRoot).pre_verify ?? [];
    if (context.dryRun) {
      preVerifyPlan = preVerifyEntries;
      checks.fast_gate = "skipped";
    } else if (!preVerifyEntries.length) {
      checks.fast_gate = "not_configured";
    } else {
      const beforeHead = currentHead(context.workspace);
      const suiteLock = acquireSuiteLock({
        workspace: context.workspace,
        command: "preflight",
        noWait,
        onWait: reportSuiteWait,
      });
      try {
        const fast = runPreVerifyChecks(context.workspace, preVerifyEntries, { suiteLock });
        if (!fast.ok) {
          checks.fast_gate = "fail";
          pushPreflightEntry(
            blockers,
            "fast_gate",
            "pre_verify_failed",
            `pre_verify check '${fast.failed_check}' failed${fast.timed_out ? " (timed out)" : ""}${fast.exit_code !== null ? ` with exit code ${fast.exit_code}` : ""}`,
            {
              release_id: releaseId,
              failed_check: fast.failed_check,
              command: fast.command,
              exit_code: fast.exit_code,
              signal: fast.signal,
              timed_out: fast.timed_out,
              duration_ms: fast.duration_ms,
              output_excerpt: fast.output_excerpt,
              completed_checks: fast.completed_checks,
            },
          );
        } else if (currentHead(context.workspace) !== beforeHead || repositoryRevision(context.workspace, true).dirty) {
          checks.fast_gate = "fail";
          pushPreflightEntry(
            blockers,
            "fast_gate",
            "pre_verify_dirty_worktree",
            "pre_verify modified the working tree or moved HEAD",
            {
              release_id: releaseId,
              before_head: beforeHead,
              head: currentHead(context.workspace),
              completed_checks: fast.completed_checks,
            },
          );
        } else {
          checks.fast_gate = "pass";
        }
      } finally {
        suiteLock.release();
      }
    }
  }
  return {
    ok: blockers.length === 0,
    scope: "release",
    mode,
    release_id: releaseId,
    planned_restatements: plannedRestatements,
    ...(preVerifyPlan !== null ? { pre_verify_plan: preVerifyPlan } : {}),
    blockers,
    warnings,
    checks,
  };
}

/**
 * Pure read-only deterministic preflight aggregator over session admission, dirty tree,
 * failing-before proof, test registry, behavior/completion gates, and process-source checks.
 */
// governs: B-473384e9
export function collectPreflight(context, { goalId = null, releaseId = null, mode = "close", sessionAdmitted = false, withFastGate = false, noWait = false } = {}) {
  if (!PREFLIGHT_MODES.has(mode)) {
    fail("invalid_value", `preflight mode must be close or certify (got ${mode})`, { mode });
  }
  if (goalId && releaseId) {
    fail("invalid_value", "preflight accepts either --goal or --release, not both", { goal_id: goalId, release_id: releaseId });
  }
  if (releaseId) return collectReleasePreflight(context, releaseId, mode, { sessionAdmitted, withFastGate, noWait });
  return collectGoalPreflight(context, goalId, mode, { sessionAdmitted });
}

/**
 * The gates `goal close` would refuse on before it reaches certification, run
 * ahead of a goal-subject `certify run`: the test registry check and the
 * behavior gates, each refusing with the code `goal close` gives. Nothing is
 * written (dry run), so a refusal invokes no reviewer and records no round.
 */
// governs: B-9da8d4a1
export function enforceCloseGatesBeforeCertification(context, goalId, { sessionAdmitted = false } = {}) {
  const preflight = collectPreflight(context, { goalId, mode: "certify", sessionAdmitted });
  if (!preflight.blockers.length) return preflight;
  const [primary] = preflight.blockers;
  fail(primary.code, primary.message, {
    ...(primary.details || {}),
    preflight_blockers: preflight.blockers,
    ...(preflight.warnings.length ? { preflight_warnings: preflight.warnings } : {}),
  });
}

// governs: B-41c35603, B-8c16086b
export function writeBehavior(context, behavior) {
  writeTextAtomic(paths.behavior(context.workspace, behavior.id), behaviorText(behavior));
}

/**
 * Runs one step after a transition has committed, outside any rollback. A
 * throw is reported as a named warning on the committed result -- never
 * rethrown, so it cannot undo the transition or report it as not having
 * happened. The plan or report the step could not reach is left for the next
 * reader to report as it finds it.
 */
// governs: B-053e78d2
export function afterCommit(result, code, consequence, step) {
  try {
    step();
  } catch (error) {
    (result.warnings ||= []).push({ code, message: `${result.goal_id || "the goal"}: ${result.command || "the transition"} is committed, but ${consequence}: ${error.message}`, error: error.message });
  }
  return result;
}

/**
 * The paths a command was told about: `--changed` and every recorded
 * `source_change`. `head_not_committed` asks only about these -- a committed
 * path is judged at HEAD whatever the working tree holds.
 */
// governs: B-86942264, B-fe63d168
export function namedChangedSet(context, tx) {
  return [...new Set([
    ...many(context.flags, "changed").map((value) => validChangedPath(trimAsciiWhitespace(value) || fail("invalid_value", "--changed needs a path", {}))),
    ...recordedNamedChangedSet(tx),
  ])];
}

// governs: B-86942264, B-fe63d168
export function goalChangedSet(context, tx) {
  return [...new Set([...namedChangedSet(context, tx), ...committedChangedPaths(context, tx)])];
}

// governs: B-2610745a, B-263666c3, B-7d152660
export function parseUnaffectedEntries(context, entries) {
  return parseUnaffectedEntryList(context, entries, resolveBehavior);
}

// governs: B-263666c3, B-2610745a
export function parseUnaffected(context, recorded = []) {
  const given = many(context.flags, "unaffected").map(String);
  return parseUnaffectedEntryList(context, [...given, ...new Set(recorded.filter((item) => !given.includes(item)))], resolveBehavior);
}

// governs: B-67c7817e
export function parseUnaffectedOutcomes(context, tx) {
  return parseUnaffectedOutcomeList(context, tx, many(context.flags, "unaffected-outcome"), resolveOutcomeId);
}

// governs: B-862f9417
export function parseStatementReads(context) {
  return parseStatementReadList(context, many(context.flags, "statement-read"), resolveBehavior);
}

// governs: B-2a5b5e7a
export function deviationLines(context, recorded = []) {
  return validateDeviationLines([...many(context.flags, "deviation"), ...recorded]);
}

// governs: B-263666c3, B-2a5b5e7a
export function prepareCloseBehaviorInputs(context, tx) {
  const remedies = recordedRemedies(tx);
  const { waived: unaffected, tooShort: shortWaivers } = parseUnaffected(context, remedies.unaffected);
  const waivedOutcomes = parseUnaffectedOutcomes(context, tx);
  const statementReads = mergeStatementReads(remedies.statementReads, parseStatementReads(context));
  const deviations = deviationLines(context, remedies.deviation);
  return { remedies, unaffected, shortWaivers, waivedOutcomes, statementReads, deviations };
}

// governs: B-473384e9, B-263666c3, B-2a5b5e7a
export function recordedCloseBehaviorInputs(context, tx) {
  const remedies = recordedRemedies(tx);
  const { waived: unaffected, tooShort: shortWaivers } = parseUnaffectedEntries(context, [...new Set(remedies.unaffected)]);
  const statementReads = mergeStatementReads(remedies.statementReads, []);
  const deviations = validateDeviationLines(remedies.deviation);
  return { remedies, unaffected, shortWaivers, waivedOutcomes: [], statementReads, deviations };
}

/** One goal's behavior gates at `root`, with its attempt recorded in the invoking checkout. */
// governs: B-a3849bce, B-b955bf66
export function checkGoalAt(context, { root, sha, goalId, source }) {
  const gateContext = {
    ...context, workspace: root, dryRun: true, closeAttempt: null, flags: new Map(),
    closeCheck: { rev: sha, gitWorkspace: context.workspace },
  };
  enterClosePhase(gateContext, "resolve");
  const tx = new GoalTx(gateContext, goalId);
  attemptNotes(gateContext).tx = tx;
  attemptNotes(gateContext).tree = { head_commit: sha, dirty: false };
  gateContext.flags = closedWithFlags(tx);
  const record = (refusal) => {
    try {
      return writeCloseAttempt(context.workspace, { ...closeAttemptRecord(gateContext, goalId, refusal, null), source, dry_run: true });
    } catch (error) {
      return { attempt_record: "unwritten", attempt_record_reason: String(error?.message ?? error) };
    }
  };
  const outcome = (written) => (typeof written === "string" ? { attempt_record: written } : written);
  try {
    const receiptCheck = inspectLiveCertifyReceipt({ ...gateContext, workspace: root }, tx, { receiptsWorkspace: context.workspace });
    if (receiptCheck.status !== "ok") {
      fail("review_stale", `${goalId} cannot pass close-check with ${receiptCheck.summary}; record or re-run certification first`, receiptCheck.details);
    }
    if (tx.goal.test_registry_required === true) {
      const hasWaiver = closedTestRunWaiver(tx.goal, tx.events)?.form === "v1";
      if (!hasWaiver) enforceGoalTestAssessment(assessTestRegistry(gateContext, tx));
    }
    closeBehaviorGates(gateContext, tx, [...new Set([...goalChangedSet(gateContext, tx), ...closedChangedSet(tx)])], prepareCloseBehaviorInputs);
  } catch (error) {
    if (error instanceof ControllerError) {
      Object.assign(error.details ??= {}, { goal_id: error.details.goal_id ?? goalId, head: sha, gates: CLOSE_CHECK_GATES, ...certificationKeepingField(root, tx.graph, goalId, tx.events), ...outcome(record(error)) });
    }
    throw error;
  }
  return { goal_id: goalId, ...certificationKeepingField(root, tx.graph, goalId, tx.events), ...outcome(record(null)) };
}

/**
 * Runs every behavior gate of a close for the goal on `branch` (or on each
 * goal branch whose tip is `head`) against the tree at `head`, in a
 * temporary detached worktree outside the repository, removed afterwards.
 * The attempt is recorded in the invoking checkout with `source`. Returns
 * the permit; throws the close's own refusal, with the gate it skipped.
 */
// governs: B-a3849bce
export function closeCheck(context, { head, branch, source }) {
  for (const name of INHERITED_GIT_VARIABLES) delete process.env[name];
  const resolved = runGit(context.workspace, ["rev-parse", "--verify", "--quiet", `${head}^{commit}`]);
  if (!resolved.ok || !resolved.stdout) fail("invalid_value", `--head ${head} is not a commit git can resolve`, { flag: "--head", given: head });
  const sha = resolved.stdout;
  const branches = branch ? [branch] : goalBranchesAt(context.workspace, sha);
  const permit = (extra) => ({ ok: true, command: "close-check", head: sha, branches, gates: CLOSE_CHECK_GATES, ...extra });
  if (!branches.length) return permit({ goal_id: null, outcome: "no_goal" });
  const root = mkdtempSync(join(tmpdir(), "gdd-close-check-"));
  const added = runGit(context.workspace, ["worktree", "add", "--detach", "--quiet", root, sha]);
  try {
    if (!added.ok) fail("git_command_failed", `git worktree add failed: ${added.stderr.trim()}`, { head: sha });
    const goals = goalsOnBranches(root, branches).filter((goal) => CLOSE_CHECK_STATUSES.has(goal.status));
    if (!goals.length) return permit({ goal_id: null, outcome: "no_goal" });
    const checked = goals.map((goal) => checkGoalAt(context, { root, sha, goalId: goal.id, source }));
    return permit({ goal_id: checked[0].goal_id, goals: checked, outcome: "permitted" });
  } finally {
    runGit(context.workspace, ["worktree", "remove", "--force", root]);
    rmSync(root, { recursive: true, force: true });
    runGit(context.workspace, ["worktree", "prune"]);
  }
}

/** An outcome a behavior may link to: it exists, is readable, and is not retired. */
// governs: B-5e88eb74
export function linkableOutcome(context, given) {
  const outcomeId = resolveOutcomeId(context, given);
  const record = loadCatalogRecord(context, "outcome", outcomeId);
  if (record.status === "retired") {
    fail("outcome_retired", `${outcomeId} is retired; link the outcome that replaced it`, {
      outcome_id: outcomeId, ...(record.retired?.superseded_by ? { superseded_by: record.retired.superseded_by } : {}),
    });
  }
  return outcomeId;
}

/** `--outcome-id` values resolved against a readable catalog, each linkable (not retired), de-duplicated. */
// governs: B-8b33abc7, B-2839f798
export function linkableOutcomeIds(context, given) {
  if (!given.length) return [];
  decidingOutcomes(context.workspace);
  return [...new Set(given.map((value) => linkableOutcome(context, String(value))))];
}

/** The words an identifier is built from: `--slug` when given, else the title. */
// governs: B-b42083b5
export function idName(flags, fallback) {
  const explicit = one(flags, "slug", null);
  return explicit && explicit !== true ? String(explicit) : fallback;
}

/**
 * Mints one work item on a goal: the node `work add` writes, and the node
 * plan conversion writes for each row of the plan's `### Work` list. `extra`
 * holds caller-supplied attributes already checked against the owned keys;
 * the controller's own fields win over them. A row's paths arrive as
 * `paths` and are stored under `attributes.paths`, alongside `plan_row` for a
 * minted row, so a reader can find the row the item came from.
 */
// governs: B-fbaab17b, B-c4c745a2, B-09c5907e, B-0ae2e821, B-934ecf74
export function addWorkItem(context, goalId, {
  title, kind, provenance, priority, capability, retryLimit, extra = {},
  satisfies = [], constrainedBy = [], dependsOn = [], derivedFrom = [], paths = null, planRow = null, criterionClaim: askCriterion = null,
}) {
  const tx = new GoalTx(context, goalId);
  // Only `work add` asks; a minted plan row, a conflict or a release failure records no guess.
  const criterionClaim = askCriterion ? askCriterion(tx) : null;
  const attributes = {
    ...extra,
    kind,
    provenance,
    priority,
    capability,
    retry_count: 0,
    retry_limit: retryLimit,
    ...(paths && paths.length ? { paths } : {}),
    ...(planRow ? { plan_row: planRow } : {}),
    ...(criterionClaim ? { criterion_claim: criterionClaim } : {}),
  };
  const node = tx.addNode("work_item", title, { status: "ready", attributes });
  for (const target of satisfies) tx.addEdge(node.id, target, "satisfies");
  for (const target of constrainedBy) tx.addEdge(node.id, target, "constrained_by");
  for (const target of dependsOn) tx.addEdge(node.id, target, "depends_on");
  for (const target of derivedFrom) tx.addEdge(node.id, target, "derived_from");
  if (!satisfies.length && !derivedFrom.length) {
    tx.addEdge(node.id, goalId, "derived_from");
  }
  // A defect filed against a goal that is satisfied but not yet accepted is
  // narrower than an ordinary amendment: satisfied has not yet received the
  // sign-off `goal accept` grants, so there is nothing signed off yet to
  // withdraw. Every other kind, and a goal already accepted, are unaffected
  // and stay refused by the immutability guard below, exactly as before --
  // see controller/human-control-policy.md.
  if (kind === "defect" && tx.goal.status === "satisfied") tx.setGoalStatus("active");
  const result = tx.commit("work.added", { node_id: node.id, title, kind });
  // Asked, not refused: naming no criterion is "not yet known", and work done is where it binds.
  // An item already recorded out of scope has answered.
  if (askCriterion && !satisfies.length && !criterionClaim) {
    const criteria = liveCriteria(tx);
    (result.notes ||= []).push({
      code: "criterion_not_yet_known",
      message: `${title} (${node.id}) names no success criterion yet. Which does it serve? Say so now with --satisfies, or at work done with --satisfies <criterion> --claim "<sentence>" or --out-of-scope "<reason>"`,
      node_id: node.id, criteria,
    });
  }
  return result;
}

// governs: none
export function resolvePlanArgument(context) {
  return resolvePlanAt(context, String(required(context.flags, "plan")));
}

/**
 * Resolve a plan's Keep and Replace lists. Supplied flags **replace** the
 * callout rather than adding to it: a bind that removes a behavior — one
 * retired since the plan was specified, which is the ordinary case rather than
 * an edge one — is otherwise impossible, and the plan can never emit a goal
 * again. Adding to the list is `--preserves` naming everything that stays.
 *
 * `write` is false for the emitting commands. There, flags are a per-slice
 * override of what *this goal* inherits; the plan's own list belongs to the
 * stream and must survive one slice narrowing it.
 */
// governs: B-03d66881, B-8430366d
export function bindBehaviorCallouts(text, parsed, context, { write = true } = {}) {
  const dropped = [];
  const bound = (flag, callout, refusal) => {
    // Only what the flags name is checked. The callout is existing state that
    // a later retirement can invalidate, and refusing to read it would strand
    // exactly the plan this replacement semantics exists to rescue.
    const supplied = many(context.flags, flag).map((given) => {
      const id = resolveBehavior(context, given);
      const behavior = readPlanCalloutBehavior(context.workspace, id);
      if (behavior.status !== "active") {
        fail("behavior_not_active", `${id} is ${behavior.status}; ${refusal}`, { behavior_id: id, status: behavior.status });
      }
      return id;
    });
    if (supplied.length) return supplied;
    if (context.flags.has(`clear-${flag}`)) {
      /**
       * The way out of a stranded callout. Replacement could only ever put a
       * non-empty set of active behaviors there, so a plan whose first slice
       * retired the behavior its callout named had no route back: the callout
       * is controller-owned, `plan specify` would not rebind onto a retired
       * behavior, and every later emit refused. Clearing is explicit rather
       * than an empty `--retires`, because a value that is only whitespace is
       * refused everywhere else here and cannot be told from a slip.
       */
      return [];
    }
    /**
     * An inherited entry naming a behavior that is no longer active is dropped
     * rather than refused. The callout describes the whole stream, and a slice
     * that already retired what it named has done that part — refusing there
     * deadlocked the plan for every slice after the first. What a person names
     * on the flag still refuses: naming a retired behavior deliberately is a
     * mistake worth seeing, not one to quietly correct.
     */
    const live = callout.filter((id) => {
      if (readPlanCalloutBehavior(context.workspace, id).status === "active") return true;
      dropped.push({ behavior_id: id, callout: flag });
      return false;
    });
    return live;
  };
  const preserves = bound("preserves", parsed.preserves, PRESERVE_REFUSAL);
  const retires = bound("retires", parsed.retires, RETIRE_REFUSAL);
  const next = write ? rewritePlanBehaviorCallouts(text, preserves, retires) : text;
  return { text: next, preserves: [...new Set(preserves)], retires: [...new Set(retires)], dropped };
}

// governs: B-0bb1f2bb
export function applyGrantToFlags(context, plan, parsed) {
  const liveGrant = readGrant(plan.path);
  if (!liveGrant) return false;
  verifyGrantSliceMatch(plan.name, parsed, liveGrant);
  const mismatches = flagsMatchSlice(context.flags, liveGrant.grant.slice, (name) => many(context.flags, name));
  if (mismatches.length) {
    fail("grant_mismatch", `caller flags differ from the granted slice: ${mismatches.join(", ")}`, { plan: plan.name, mismatches });
  }
  if (!context.flags.has("outcome") && liveGrant.grant.slice.outcome) {
    context.flags.set("outcome", [liveGrant.grant.slice.outcome]);
  }
  if (!context.flags.has("success") && liveGrant.grant.slice.criteria?.length) {
    context.flags.set("success", liveGrant.grant.slice.criteria);
  }
  if (!context.flags.has("in") && liveGrant.grant.slice.scope_in?.length) {
    context.flags.set("in", liveGrant.grant.slice.scope_in);
  }
  if (!context.flags.has("out") && liveGrant.grant.slice.scope_out?.length) {
    context.flags.set("out", liveGrant.grant.slice.scope_out);
  }
  return true;
}

// governs: none
export function historyEcho(flags) {
  return bool(flags, "history") ? { history: true } : {};
}

// governs: B-b3fdbbf3
export function proposalActionAuthority(context, tx, command, subjectId, payload) {
  if (GOAL_TERMINAL.includes(tx.goal.status)) fail("goal_immutable","Agent action cannot reopen terminal work");
  const decisionId = String(required(context.flags,"decision"));
  const decision = tx.node(decisionId);
  const resolution = decision.attributes.agent_resolution;
  const event = tx.events.find(event=>event.type === "decision.resolved" && event.payload.node_id === decisionId);
  const selected = stable({command,subject_id:subjectId,payload});
  if (!event || decision.status !== "resolved" || fingerprint(resolution) !== fingerprint(event.payload.resolution)
    || resolution.selected !== selected || resolution.amendment_digest) fail("assessment_mismatch","Resolution does not bind this exact operation, subject and payload");
  if (decision.attributes.proposal_action) fail("assessment_consumed","Exact action authorization was already applied");
  proposalSupport(context,tx,resolution.proposal_id,resolution.assessment,decisionId);
  const action = {command,subject_id:subjectId,payload,decision_id:decisionId,proposal_id:resolution.proposal_id,at:context.now};
  decision.attributes.proposal_action = action;
  return { decision:resolution,proposal_action:action };
}

/** Replay is read-only; every fresh exact application shares session admission. */

// governs: B-b3fdbbf3, B-b65aa9ac, B-9af66546
export function applyScopedProposal(context, tx, action, invoke) {
  const { command, subject: subjectId, payload } = action;
  const replay = replayCheck(context, tx.events);
  if (replay.replayed) return { ok: true, command, goal_id: tx.goalId, operation_id: replay.operationId, applied: false, replayed: true, changes: [] };
  return withSessionAction(context, tx.goalId, { command, subject: subjectId }, () =>
    invoke(proposalActionAuthority(context, tx, command, subjectId, payload)));
}

/** Apply once, using only the authenticated payload and the existing amendment transaction. */

/**
 * Every goal carrying a finding to `targetId` -- a receiving goal or a
 * behavior a finding was carried to -- refusing rather than guessing when a
 * sibling's own state cannot be read -- the same goal_state_unreadable
 * reversal already raises when a sibling's recorded paths are unreadable, and
 * for the same reason: an unreadable goal is not a goal known to carry
 * nothing. `goal accept`/`cancel` call this with a goal id; `behavior amend
 * --resolves-defect` and `behavior remove` call it with a behavior id -- the
 * blast radius this widens is accepted and documented at those call sites.
 */
// governs: B-7a5f84b4, B-82e2795b, B-1b0a366b
export function carryingSourcesOrRefuse(context, targetId, options = {}) {
  const { sources, unreadable } = goalsCarryingTo(context.workspace, targetId, options);
  if (unreadable.length) {
    fail("goal_state_unreadable", `${unreadable.join(", ")} could not be read, so whether ${unreadable.length === 1 ? "it" : "they"} hold${unreadable.length === 1 ? "s" : ""} a finding carried to ${targetId} is unknown`, { goals: unreadable });
  }
  return sources;
}

/**
 * Write to every source goal in `sources` (from goalsCarryingTo, already
 * sorted by goal id), one GoalTx and one commit per goal, applying `mutate`
 * to each of that goal's carried finding ids before committing. If any
 * goal's commit throws, every goal already written is restored from its own
 * pre-write snapshot and the whole fan-out refuses naming the goal it could
 * not write. The failed current source's own guarded rollback report is retained
 * too; incomplete recovery names the residue rather than claiming no change.
 * Sources are written before the receiving
 * goal itself changes, so a failure here leaves that goal untouched and a
 * later retry is the entire recovery. Source locks cover the snapshot reads,
 * commits and any rollback, and main's finally releases them after the caller
 * finishes its receiving write or refusal. No intervening writer can commit
 * bytes that this rollback would overwrite.
 * Each selected finding is revalidated under source ownership; transferred,
 * returned or locally resolved findings no longer belong to this fan-out.
 *
 * Returns `{ affected, rollback }` rather than just `affected`: the caller
 * still has to write its own goal (accepted or cancelled) after this
 * succeeds, and if that write fails, the sources already resolved or
 * returned to pending here are not what actually happened -- the receiving
 * goal never changed. `rollback` undoes every source this call wrote, so a
 * failure after a successful fan-out can be made to change nothing too,
 * instead of leaving the sources permanently ahead of a goal that was never
 * actually accepted or cancelled.
 *
 * `rollback` restores one file at a time, each in its own `try`, the same
 * guarded shape `GoalTx.commit`'s own rollback uses (below). A goal whose
 * four files restore cleanly is reported `restored`; a goal where any file's
 * restore throws is reported `unrestored`, per file, rather than assumed
 * clean -- a caller that claimed "every source has been rolled back"
 * regardless was asserting something this loop could not actually
 * guarantee. `rollback` never throws: every caller decides, from what it
 * returns, whether to report a clean undo or the precise residue of a
 * rollback that could not finish.
 */
// governs: B-7a5f84b4, B-df169aee, B-6bf0f408
// governs: B-165ab79a
function writeCarriedSources(context, sources, eventType, mutate, { targetIds, includeResolved = false }) {
  const written = [];
  const affected = [];
  // governs: B-df169aee, B-165ab79a
  const rollback = () => {
    const restored = [];
    const unrestored = [];
    if (context.dryRun) return { restored, unrestored };
    for (const entry of [...written].reverse()) {
      const targets = [
        ["goal", paths.goal(context.workspace, entry.goal_id), entry.snapshot.goal],
        ["graph", paths.graph(context.workspace, entry.goal_id), entry.snapshot.graph],
        ["document", paths.goalDocument(context.workspace, entry.goal_id), entry.snapshot.document],
        ["events", paths.goalEvents(context.workspace, entry.goal_id), entry.snapshot.events],
      ];
      let clean = true;
      for (const [file, path, previousBytes] of targets) {
        try {
          restoreBytes(path, previousBytes);
        } catch (restoreError) {
          clean = false;
          unrestored.push({ goal_id: entry.goal_id, file, path, error: restoreError.message });
        }
      }
      if (clean) restored.push(entry.goal_id);
    }
    return { restored, unrestored };
  };
  let failedGoalId;
  try {
    for (const source of sources) {
      failedGoalId = source.goal_id;
      const sourceTx = new GoalTx(context, source.goal_id);
      if (["cancelled", "migrated"].includes(sourceTx.goal.status)) continue;
      const findingIds = source.finding_ids.filter(id => {
        const node = sourceTx.node(id, { required: false });
        return node?.type === "finding" && targetIds.includes(node.attributes?.carried_to)
          && (node.status === "carried" || includeResolved && node.status === "resolved"
            && node.attributes.resolution === `carried to ${node.attributes.carried_to}, accepted`);
      });
      if (!findingIds.length) continue;
      const snapshot = {
        goal: readBytesIfPresent(paths.goal(context.workspace, source.goal_id)),
        graph: readBytesIfPresent(paths.graph(context.workspace, source.goal_id)),
        document: readBytesIfPresent(paths.goalDocument(context.workspace, source.goal_id)),
        events: readBytesIfPresent(paths.goalEvents(context.workspace, source.goal_id)),
      };
      for (const findingId of findingIds) mutate(sourceTx, findingId);
      sourceTx.commit(eventType, { finding_ids: findingIds }, [], { retainGoalLock: true });
      written.push({ goal_id: source.goal_id, snapshot });
      for (const findingId of findingIds) affected.push({ goal_id: source.goal_id, finding_id: findingId });
    }
    return { affected, rollback };
  } catch (error) {
    const rolledBack = rollback();
    // The current source failed before entering written. GoalTx already tried
    // each restore under a guard; retain its residue beside earlier sources.
    if (error instanceof ControllerError && error.code === "rollback_incomplete") {
      const targets = new Map([
        ["goal", paths.goal(context.workspace, failedGoalId)],
        ["graph", paths.graph(context.workspace, failedGoalId)],
        ["document", paths.goalDocument(context.workspace, failedGoalId)],
        ["events", paths.goalEvents(context.workspace, failedGoalId)],
      ]);
      const report = error.details;
      if (report?.goal_id === failedGoalId && Array.isArray(report.unrestored) && report.unrestored.length
        && report.unrestored.every(item => item && targets.get(item.file) === item.path
          && typeof item.error === "string" && item.error.length)) {
        rolledBack.unrestored.unshift(...report.unrestored.map(item => ({ ...item, goal_id: failedGoalId })));
      } else {
        // Unknown completion cannot be reported as a clean restoration.
        rolledBack.unrestored.unshift(...[...targets].map(([file, path]) => ({
          goal_id: failedGoalId, file, path, error: "Unrecognized source transaction rollback report",
        })));
      }
    }
    if (rolledBack.unrestored.length) {
      fail("carried_rollback_incomplete", `${failedGoalId} could not be written: ${error.message}; the rollback could not fully restore every source -- see details.unrestored`, {
        goal_id: failedGoalId, error: error.message, restored: rolledBack.restored, unrestored: rolledBack.unrestored,
        cause: error instanceof ControllerError ? error.code : "carried_close_failed",
        ...(error instanceof ControllerError ? { cause_details: error.details } : {}),
      });
    }
    fail("carried_close_failed", `${failedGoalId} could not be written: ${error.message}`, {
      goal_id: failedGoalId, error: error.message, rolled_back: rolledBack.restored,
    });
  }
}

/**
 * Commit the receiving goal's own transaction, rolling back every source
 * `writeCarriedSources` already wrote if this commit fails -- so a failure
 * here, not only inside the fan-out itself, still leaves nothing changed.
 * `rollback()` reports what it actually restored; a rollback that could not
 * fully restore every source refuses `carried_rollback_incomplete` naming
 * the residue precisely, rather than claiming the clean undo
 * `carried_close_failed` describes.
 */
// governs: B-df169aee
export function commitOrRollbackSources(tx, eventType, payload, sourcesWritten) {
  try {
    return tx.commit(eventType, payload);
  } catch (error) {
    const rolledBack = sourcesWritten.rollback();
    if (rolledBack.unrestored.length) {
      fail("carried_rollback_incomplete", `${tx.goalId} could not be written after resolving what it carried: ${error.message}; the rollback could not fully restore every source -- see details.unrestored`, {
        goal_id: tx.goalId, error: error.message, restored: rolledBack.restored, unrestored: rolledBack.unrestored,
      });
    }
    fail("carried_close_failed", `${tx.goalId} could not be written after resolving what it carried: ${error.message}; every source has been rolled back`, {
      goal_id: tx.goalId, error: error.message, rolled_back: rolledBack.restored,
    });
  }
}

export { writeCarriedSources };

/**
 * Writes one goal's acceptance: carried findings resolved first, then
 * `goal.accepted`, then the autonomy report and the plan's pending slices.
 * `goal accept` calls it for its one goal and `release accept` for each member.
 */
// governs: B-9ad43a09, B-67003c84, B-4421fd23, B-6ea99994
export function commitAcceptance(context, tx, { approver, reviewed, marks, reviewList, basis = null }) {
  const goalId = tx.goalId;
  const autonomy = readAutonomy(context.workspace);
  const expiry = computeScopedMergeExpiryUpdate(autonomy, {
    scopeKind: "goal",
    targetIds: [goalId],
    now: context.now,
    reason: "goal.accepted",
  });
  // Sources first: a failure here leaves this goal exactly as it was, and
  // re-running the command is the entire retry. Accepting first and fanning
  // out afterward would leave this goal accepted with findings still open
  // against it -- the state carrying a finding forward exists to abolish.
  const sources = carryingSourcesOrRefuse(context, goalId);
  const written = writeCarriedSources(context, sources, "finding.carry_resolved", (sourceTx, findingId) => {
    const node = sourceTx.node(findingId);
    node.attributes = { ...node.attributes, resolution: `carried to ${goalId}, accepted` };
    sourceTx.setStatus(findingId, "resolved");
  }, { targetIds: [goalId] });
  // Reported before this goal writes anything: acceptance is never refused
  // for having open findings, so the record here is that the person accepted
  // having been shown what was outstanding, not that the system decided
  // for them.
  const openFindingsList = openFindingsSummary(tx.graph);
  const payload = {
    approved_by: approver,
    reviewed,
    ...(basis ? { basis } : {}),
    ...(marks.length ? { should_have_blocked: marks } : {}),
    ...(openFindingsList.length ? { open_findings_at_acceptance: openFindingsList.length } : {}),
    ...(written.affected.length ? { closed_carried: written.affected } : {}),
  };
  tx.setGoalStatus("accepted");
  if (expiry.changed) tx.changes.push(...expiry.changes);
  const result = commitOrRollbackSources(tx, "goal.accepted", payload, written);
  if (expiry.changed && !context.dryRun && result.applied !== false) {
    writeJsonAtomic(paths.autonomy(context.workspace), expiry.nextState);
  }
  if (openFindingsList.length) result.open_findings = openFindingsList;
  // The list whole, for whichever agent or screen asked to show the person.
  result.before_you_accept = reviewList;
  // An autonomous goal is accepted having been shown what the agent decided
  // on the person's behalf (S6); regenerated so it covers every event up to
  // acceptance, and named here with its counts.
  if (tx.goal.authority?.autonomous && !context.dryRun) {
    afterCommit(result, "autonomy_report_failed", "the autonomy report was not written", () => { result.autonomy_report = writeAutonomyReport(context, goalId); });
  }
  return afterCommit(result, "slice_reminder_failed", "the plan's pending slices were not read", () => attachPlanSliceReminder(result, context.workspace, tx.goal));
}

/**
 * Rewrites each `SC-NNNN=text` criterion's statement in place, on goal.json
 * and the graph node, and returns the ids. The node's attributes change, so
 * evidence fingerprinted against the old statement stops counting.
 */
// governs: B-9af66546, B-27abf4e6
export function amendSuccessStatements(tx, pairs) {
  const amended = [];
  for (const pair of pairs) {
    const [id, statement] = idAndText(pair, "amend-success");
    const entry = tx.goal.success.find((item) => item.id === id);
    if (!entry) fail("unknown_success_criterion", `no such success criterion: ${id}`, { success_id: id });
    const node = tx.node(id);
    entry.statement = statement;
    node.title = statement;
    node.attributes = { ...node.attributes, statement };
    node.updated_at = tx.context.now;
    tx.changes.push(`~success ${id} statement amended`);
    amended.push(id);
  }
  return amended;
}

// governs: none
export function idAndText(pair, flagName) {
  const [id, ...rest] = String(pair).split("=");
  if (!rest.length) fail("invalid_value", `--${flagName} expects ID=text, received ${pair}`);
  const text = rest.join("=");
  if (!text.trim()) fail("missing_argument", `a statement is required to amend ${id}`);
  return [id, text];
}

/**
 * Applies planned restatements for a single goal in one `GoalTx` commit and
 * returns `{ committed, restated }`, supporting both release (`release` non-null)
 * and standalone landed-main (`release = null`) restatements.
 */
// governs: B-a8eeb99f, B-e4934d29
export function commitGoalRestatements(context, goalId, items, release = null, source = "release verify") {
  const uniqueItems = [];
  const seen = new Set();
  for (const item of items || []) {
    if (seen.has(item.constraint_id)) continue;
    seen.add(item.constraint_id);
    uniqueItems.push(item);
  }
  const tx = new GoalTx(context, goalId);
  const restated = uniqueItems.map(({ statement, goal_id, ...item }) => {
    const entry = tx.goal.constraints.find(constraint => constraint.id === item.constraint_id);
    const node = tx.node(item.constraint_id);
    entry.statement = statement;
    node.title = statement;
    node.attributes = { ...node.attributes, statement };
    node.updated_at = context.now;
    tx.changes.push(`~constraint ${item.constraint_id} restated from ${item.behavior_id} (amended by ${item.amended_by})`);
    return item;
  });
  const committed = tx.commit("constraint.restated", { goal_id: goalId, restated, release_id: release?.id ?? null, source });
  return { committed, restated: restated.map(item => ({ goal_id: goalId, ...item })) };
}

/**
 * Applies planned restatements after the suite, since the suite needs a clean
 * integration HEAD, and before the process gates, whose validate.mjs --ci
 * would otherwise report the stale wording as a failure. Each rewrites the constraint in place, as behavior amend
 * does, and records constraint.restated naming the amending goal. One commit
 * per goal carries every constraint restated on it: a second commit on the
 * same goal derives the same operation id from the same intent and the first
 * commit's event, and would be taken for a replay and write nothing.
 */
// governs: B-a8eeb99f, B-e4934d29
export function applyGoalRestatements(context, release, planned, source = "release verify") {
  if (!planned?.length) return [];
  const byGoal = Map.groupBy(planned, item => item.goal_id);
  return [...byGoal].flatMap(([goalId, items]) => commitGoalRestatements(context, goalId, items, release, source).restated);
}

// governs: B-a8eeb99f, B-e4934d29
export const applyReleaseRestatements = applyGoalRestatements;

/**
 * Restates preservation constraints on an in-flight goal whose behavior was
 * amended by another member of an open release containing that goal or by a
 * settled goal already landed in `HEAD` ancestry, committing at most once per
 * constraint across multiple open releases.
 */
// governs: B-a8eeb99f
export function restateGoalFromReleases(context, goalId) {
  const restated = [];
  const seenConstraints = new Set();
  let inOpenRelease = false;
  for (const releaseId of listReleases(context.workspace)) {
    const release = readJson(paths.release(context.workspace, releaseId));
    if (["deployed", "cancelled", "joined"].includes(release.status)) continue;
    if (!(release.goal_ids || []).includes(goalId)) continue;
    inOpenRelease = true;
    const planned = planReleaseRestatements(context, release, { goalIds: [goalId], refuseUnrestatable: false })
      .filter(item => !seenConstraints.has(item.constraint_id));
    if (!planned.length) continue;
    for (const item of planned) seenConstraints.add(item.constraint_id);
    const subContext = { ...context, explicitOperationId: null, intent: `${context.intent} restate ${releaseId}` };
    restated.push(...applyReleaseRestatements(subContext, release, planned, "work done"));
  }
  if (!inOpenRelease) {
    const planned = planGoalRestatements(context, [goalId], { release: null, refuseUnrestatable: false })
      .filter(item => !seenConstraints.has(item.constraint_id));
    if (planned.length) {
      const subContext = { ...context, explicitOperationId: null, intent: `${context.intent} restate landed` };
      restated.push(...applyGoalRestatements(subContext, null, planned, "work done"));
    }
  }
  return restated;
}
