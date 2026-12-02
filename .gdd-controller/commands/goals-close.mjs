// Process designer: Rodney Willis
// Goal close, close-attempt inspection, branch/commit close-check, and
// deterministic preflight commands.
import { readFileSync } from "node:fs";
import {
  ControllerError, appendEventLine, existsSync, fail, paths, writeTextAtomic,
} from "../lib/core.mjs";
import { GOAL_TRANSITIONS, transitionAllowed } from "../lib/transitions.mjs";
import {
  buildBehaviorVerificationEntry, certificationHeadStanding, governingBehaviors, latestCurrentEvidence,
  readBehavior, testRunWaiverWarnings,
} from "../lib/audit.mjs";
import { closeBehaviorGates, committedChangedPaths, enforceHeadCommitted } from "../lib/behavior-gates.mjs";
import { closeAttemptRow, readCloseAttempts, writeCloseAttempt } from "../lib/close-attempts.mjs";
import {
  PREFLIGHT_MODES, assessGoalTests, attemptNotes, citedGoalRunIds, closeAttemptRecord, enforceGoalTestAssessment,
  enterClosePhase, inspectLiveCertifyReceipt, instantFlag, noteAttemptTree, writeAutonomyReport,
} from "../lib/close-gates.mjs";
import {
  beforeYouAccept, controllerReferences, currentBeforeYouAccept, goalOutcomes,
  readBytesIfPresent, restoreBytes,
} from "../lib/goal-snapshot.mjs";
import { goalBranchName } from "../lib/hooks.mjs";
import { reviewCommands } from "../lib/outcomes.mjs";
import { attachPlanSliceReminder, divergencePayload, planDriftReport } from "../lib/plan-helpers.mjs";
import { literal } from "../lib/presentation.mjs";
import { currentHead } from "../lib/staleness.mjs";
import { pruneSupersededRuns, readTestRun, sharedTestRunPath, sharedTestRunsDir } from "../lib/testruns.mjs";
import {
  DRY_RUN_APPROVER, GoalTx, afterCommit, closeCheck, collectPreflight, completionAudit,
  define, getGoalWriteLock, humanApproval, namedChangedSet, one, optionalValue,
  prepareCloseBehaviorInputs, required, resolveGoal, resolveGoalId, resolveRelease, writeBehavior,
} from "./_runtime.mjs";

// governs: none
const TEST_RUN_WAIVER_REASON_MIN = 20;

/**
 * A close's `--waive-test-run "<why>"` and the person `--approved-by` names,
 * read before any gate so a malformed waiver refuses even where the tests
 * pass: null without the flag. The reason is trimmed and needs twenty code
 * points (`waive_test_run_unjustified`); either flag given twice refuses
 * `invalid_value`; the person is `humanApproval`'s, so a real close without
 * one refuses `human_authorization_required` and a dry run without one
 * carries the placeholder, marked `simulated`.
 */
// governs: B-2f5b07fa, B-48bb2bf9
function closeTestWaiverInput(context) {
  if (!context.flags.has("waive-test-run")) return null;
  const given = one(context.flags, "waive-test-run", null, true);
  one(context.flags, "approved-by", null, true);
  const reason = typeof given === "string" ? given.trim() : "";
  if ([...reason].length < TEST_RUN_WAIVER_REASON_MIN) {
    fail("waive_test_run_unjustified", `--waive-test-run needs the reason the goal test requirement is waived, at least ${TEST_RUN_WAIVER_REASON_MIN} characters`, { minimum: TEST_RUN_WAIVER_REASON_MIN });
  }
  const approver = humanApproval(context, "waiving a goal test requirement");
  return { reason, approved_by: approver, simulated: approver === DRY_RUN_APPROVER };
}

/**
 * The version-1 `test_run_waiver` a close records on `goal.satisfied` when a
 * person waived an unmet goal test requirement: who and why, the commit it
 * closed, each unmet component with its refusal code, typed cause, message
 * and details, and the assessment's observation exactly as it read -- the
 * newest attempt with each field's trust and the known failure, if any. It
 * describes what was not proved and creates no test evidence.
 */
// governs: B-2f5b07fa, B-48bb2bf9
function testRunWaiverRecord(context, input, assessment, closedCommit) {
  const { observation } = assessment;
  return {
    version: 1,
    approved_by: input.approved_by,
    ...(input.simulated ? { simulated: true } : {}),
    reason: input.reason,
    closed_commit: closedCommit,
    gate: assessment.gate,
    scope: ["goal_test_run"],
    unmet: assessment.components.map(({ scope, status, code, cause, message, details }) => ({ scope, status, refusal_code: code, cause, message, details: details ?? {} })),
    observation_status: observation?.observation_status ?? "none",
    newest_attempt: observation?.newest_attempt ?? null,
    known_failure: observation?.known_failure ?? null,
    recorded_at: context.now,
  };
}

/** Mirror cited local clean-commit (`dirty: false`) runs into `<git-common-dir>/gdd/test-runs/` atomically. */
// governs: B-2f5b07fa
function mirrorCleanCitedRuns(context, tx) {
  const sharedDir = sharedTestRunsDir(context.workspace);
  if (!sharedDir) return [];
  const mirrored = [];
  for (const runId of citedGoalRunIds(context, tx)) {
    const localPath = paths.testRun(context.workspace, runId);
    const sharedPath = sharedTestRunPath(context.workspace, runId);
    if (!sharedPath || !existsSync(localPath) || existsSync(sharedPath)) continue;
    const observed = readTestRun(context.workspace, context.processRoot, runId);
    if (observed.status === "available" && observed.record.dirty === false) {
      writeTextAtomic(sharedPath, readFileSync(localPath, "utf8"));
      mirrored.push(runId);
    }
  }
  return mirrored;
}

/**
 * Close judges the head the certification judged. A certified head that is
 * not a git object id, or differs from HEAD by any path outside `.gdd/` (the
 * `head_not_committed` boundary), refuses `certification_head_mismatch`
 * naming both heads and the evidence. A head that moved by controller state
 * alone returns those paths as `advanced`; legacy manual evidence with no
 * stamp returns `unbound`. Outside git there is no HEAD to bind, so nothing
 * is compared. `gdd next` reads the same standing, so it never names
 * `close_goal` for a head this refuses.
 */
// governs: B-a744a67d, B-b955bf66
function enforceCertificationHead(context, tx) {
  const receiptCheck = inspectLiveCertifyReceipt(context, tx);
  const standing = certificationHeadStanding(context.workspace, tx.graph, tx.events, tx.goalId);
  if (standing.mismatch) {
    const { certified_head, closing_head } = standing.mismatch;
    fail("certification_head_mismatch", `${tx.goalId} was certified at ${certified_head ?? "no recorded head"}, not the closing head ${closing_head}; certify the current head again`, {
      goal_id: tx.goalId, ...standing.mismatch,
    });
  }
  if (receiptCheck.status === "head_mismatch") {
    fail("certification_head_mismatch", `${tx.goalId} ${receiptCheck.summary}; certify the current head again`, receiptCheck.details);
  }
  if (receiptCheck.status !== "ok") {
    fail("review_stale", `${tx.goalId} cannot close with ${receiptCheck.summary}; record or re-run certification before closing`, receiptCheck.details);
  }
  return standing;
}

/**
 * Wraps `goal close` so every attempt that resolves a goal, permitted, refused
 * or dry-run, leaves a record under `.gdd/close-attempts/`. An attempt that
 * ends before a goal resolves (`no_active_goal`, `no_such_goal`) writes none.
 * The record is written after the outcome is decided and outside the goal's
 * transaction, so a failure to write it never changes the close: the result
 * says `attempt_record: "unwritten"` and why. The path of a written record is
 * `attempt_record`, on the result or in the refusal's details.
 */
// governs: B-698666a1, B-e9e32c71, B-39c78501
function withCloseAttempt(handler) {
  return (context) => {
    enterClosePhase(context, "resolve");
    const goalId = resolveGoalId(context);
    const annotate = (target, refusal, result) => {
      let outcome;
      try {
        outcome = { attempt_record: writeCloseAttempt(context.workspace, closeAttemptRecord(context, goalId, refusal, result)) };
      } catch (error) {
        outcome = { attempt_record: "unwritten", attempt_record_reason: String(error?.message ?? error) };
      }
      Object.assign(target, outcome);
    };
    let result;
    try {
      result = handler(context);
    } catch (error) {
      if (error instanceof ControllerError) {
        annotate(error.details ??= {}, error, null);
      }
      throw error;
    }
    annotate(result, null, result);
    return result;
  };
}

/**
 * `goal close`'s default text when the goal has outcomes to present (plan
 * §10b): the satisfied line, then the Outcomes block -- one outcome per line,
 * proposed ones first, each with its status, whether the goal delivered or
 * changed it, its area and the behaviors supporting it that the goal wrote or
 * kept -- then `Awaiting your review:` with the exact confirm, restate and
 * reject commands for every proposed outcome, then the criteria. A technical
 * goal shows its reason instead. `--json` returns the whole answer.
 */
// governs: B-da91c53b
// governs: B-1d2d9ff1
function renderSatisfiedReport(goal, result, report, ref) {
  const lines = [`${literal(goal.title)} (${goal.id}) ${result.dry_run ? "would be" : "is"} satisfied`, ""];
  if (report.technical) {
    lines.push(`Outcomes: none — technical goal: ${literal(report.technical)}`);
  } else {
    lines.push("Outcomes:");
    for (const row of report.outcomes) {
      lines.push(`  ${literal(row.statement)} (${row.id}) [${row.status}] ${row.relation} — ${literal(row.area)} (${row.area_id})`);
      if (row.goal_behaviors.length) {
        lines.push(`      supported by ${row.goal_behaviors.map((item) => `${ref(item.behavior_id)} (${item.how})`).join(", ")}`);
      }
    }
    if (report.unreadable_outcomes?.length) {
      lines.push(`  (could not read ${report.unreadable_outcomes.map((item) => item.path).join(", ")})`);
    }
    if (report.awaiting_review.length) {
      lines.push("", "Awaiting your review:");
      for (const id of report.awaiting_review) {
        const row = report.outcomes.find((item) => item.id === id);
        const review = reviewCommands(id);
        lines.push(`  ${literal(row.statement)} (${id})`, `    confirm: ${review.confirm}`, `    restate: ${review.restate}`, `    reject:  ${review.reject}`);
      }
      lines.push("", `goal accept refuses outcome_unreviewed until each is confirmed, restated or rejected.`);
    }
  }
  lines.push("", "Criteria:", ...goal.success.map((item) => `  ${literal(item.statement)} (${item.id})`));
  if (result.before_you_accept) lines.push("", "Before you accept", result.before_you_accept.text, `Digest: ${result.before_you_accept.digest}`);
  lines.push("", `Accept: gdd goal accept --goal ${goal.id} --approved-by "<your name>"  ·  full answer: --json`);
  return `${lines.join("\n")}\n`;
}

/**
 * The wording each preservation constraint holds as the goal closes, read from
 * the constraint's graph node because that is what its evidence fingerprints.
 * `goal.satisfied` carries it as `preserved_statements`, and the audit judges
 * the closed goal against it (`closedOnStatements`), so a restatement that
 * reaches the goal afterwards -- a `behavior amend` merged in from a worktree
 * where the goal was still in flight -- does not make the evidence it closed on
 * stale. A constraint whose node carries no string statement is left out and
 * stays judged on its wording at the time.
 */
// governs: B-df3289b9
function closingPreservedStatements(tx) {
  const kept = [];
  for (const constraint of tx.goal.constraints || []) {
    if (!constraint.behavior_id) continue;
    const statement = tx.graph.nodes.find((node) => node.id === constraint.id)?.attributes?.statement;
    if (typeof statement === "string") kept.push({ constraint_id: constraint.id, behavior_id: constraint.behavior_id, statement });
  }
  return kept;
}

/**
 * A goal that preserved a behavior and then closed has, by definition, produced
 * current passing evidence that the behavior still holds — that is what
 * `constraint_evidence` just checked. Append a verification record to
 * `.gdd/behaviors/verifications.jsonl` with the commit SHA (or null outside git)
 * and LF statement fingerprint, leaving `B-*.json` untouched.
 */
// governs: B-2fd009e5, B-8773b1d7
function stampVerifiedBehaviors(context, tx) {
  const stamped = [];
  const commit = currentHead(context.workspace) || null;
  const verificationsPath = paths.behaviorVerifications(context.workspace);
  const nodes = tx.graph.nodes || [];
  const edges = tx.graph.edges || [];
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  for (const constraint of tx.goal.constraints || []) {
    if (!constraint.behavior_id) continue;
    if (!existsSync(paths.behavior(context.workspace, constraint.behavior_id))) continue;
    const evidence = latestCurrentEvidence(constraint.id, nodes, nodeMap, edges);
    if (!evidence || evidence.attributes?.verdict !== "pass") continue;
    const behavior = readBehavior(context.workspace, constraint.behavior_id);
    if (behavior.statement !== constraint.statement) continue; // the goal verified different wording
    const entry = buildBehaviorVerificationEntry({
      behaviorId: behavior.id,
      goalId: tx.goalId,
      evidenceId: evidence.id,
      evidenceFingerprint: evidence.attributes.fingerprint,
      commit,
      statement: behavior.statement,
      at: context.now,
    });
    appendEventLine(verificationsPath, entry);
    stamped.push({ behavior_id: behavior.id, evidence_id: evidence.id, verification_id: entry.id });
    tx.changes.push(`~behavior ${behavior.id} verified by ${evidence.id} (${entry.id})`);
  }
  return stamped;
}

/** What `goal close` adds of `planDriftReport`: the report and a line in the rendered result. */
// governs: B-cb23d5ef
function attachPlanDrift(result, context, goal) {
  const report = planDriftReport(context, goal);
  Object.assign(result, report);
  const changed = report.plan_changed_after_emission;
  const unavailable = report.plan_unavailable;
  const line = changed ? `Plan ${changed.plan} changed after this goal was emitted (${changed.emitted_digest} then, ${changed.current_digest} now).`
    : unavailable ? `Plan ${unavailable.plan} could not be compared with what this goal was emitted from (${unavailable.reason}).` : null;
  if (line && typeof result.render === "string") result.render = `${result.render.replace(/\n?$/, "\n")}${line}\n`;
}

// governs: B-473384e9
function renderPreflight(result) {
  const target = result.scope === "release" ? result.release_id : result.goal_id;
  const lines = [
    `Preflight (${result.scope}: ${literal(target)}, mode: ${result.mode}): ${result.ok ? "PASSED" : "BLOCKED"}`,
    `Checks: ${Object.entries(result.checks).map(([gate, status]) => `${gate}=${status}`).join(", ")}`,
  ];
  if (result.anchor_delta) {
    lines.push(
      `Anchor delta vs ${result.anchor_delta.base_commit.slice(0, 7)}: introduced=${result.anchor_delta.introduced_total}, resolved=${result.anchor_delta.resolved_total}, repo_total=${result.anchor_delta.repo_total}`,
    );
  }
  if (result.blockers.length) {
    lines.push(`Blockers (${result.blockers.length}):`);
    for (const blocker of result.blockers) {
      lines.push(`  - [${blocker.gate}] ${blocker.code}: ${literal(blocker.message)}`);
    }
  }
  if (result.warnings.length) {
    lines.push(`Warnings (${result.warnings.length}):`);
    for (const warning of result.warnings) {
      lines.push(`  - [${warning.gate}] ${warning.code}: ${literal(warning.message)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

// governs: B-48bb2bf9
// governs: B-2fd009e5, B-d4cdeb49, B-d673d935, B-82843dda, B-67003c84
// governs: B-27cb7a86, B-947e5c4c, B-0213321a, B-501953cd, B-2a5b5e7a, B-918607a4, B-9af66546
// governs: B-99db7035, B-67c7817e, B-12427ea6, B-da91c53b, B-929d9a60, B-053e78d2, B-df3289b9
// governs: B-1d2d9ff1
// governs: B-8d4fc5be
// governs: B-eb425d65, B-0f43e7e5, B-f3c7556c
// governs: B-39c78501, B-a744a67d, B-fe63d168
// governs: B-e86f51c7, B-8773b1d7
define("goal close", withCloseAttempt((context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  noteAttemptTree(context, tx, getGoalWriteLock);
  if (["satisfied", "accepted"].includes(tx.goal.status)) {
    fail("already_closed", `${goalId} is already ${tx.goal.status}`, { goal_id: goalId, status: tx.goal.status });
  }
  // Before any gate, so a malformed waiver refuses whatever the tests say.
  const waiverInput = closeTestWaiverInput(context);
  const approverUnused = !waiverInput && context.flags.has("approved-by");
  if (approverUnused && typeof one(context.flags, "approved-by") !== "string") fail("invalid_value", "--approved-by needs the name of a person", { flag: "approved-by" });
  const audit = completionAudit(context, goalId);
  const failing = audit.checks.filter((check) => check.applicable && !check.passed);
  if (failing.length) {
    fail("completion_not_satisfied", `${goalId} does not satisfy every applicable completion predicate`, {
      failing: failing.map((check) => ({ id: check.id, errors: check.errors })),
    });
  }
  // A goal whose status cannot become `satisfied` -- one paused or blocked by
  // hand -- is refused here, before overlap, anchors and the other gates run,
  // and the refusal names the command that lifts the hold; otherwise every gate
  // ran only for the final status change to refuse illegal_transition.
  if (!transitionAllowed(GOAL_TRANSITIONS, tx.goal.status, "satisfied")) {
    const way = ["paused", "blocked"].includes(tx.goal.status) ? `; run goal resume --goal ${goalId} first`
      : tx.goal.status === "awaiting_human" ? "; answer its pending decision first" : "";
    fail("goal_not_closable", `${goalId} is ${tx.goal.status} and cannot close${way}`, { goal_id: goalId, status: tx.goal.status });
  }
  /**
   * Trimmed and validated once, before anything reads it, and then handed to
   * every consumer. Validating a copy while the overlap check read the raw flag
   * values meant ` lib/limiter.mjs` passed validation after trimming but was
   * matched untrimmed — `normalizePath` strips `./`, a leading `/` and a
   * trailing `/`, never whitespace — so the behaviour governing that file was
   * never surfaced, the goal closed satisfied, and the event recorded the
   * trimmed path so the stored record looked exactly like an honest close.
   */
  // A bare --changed refuses in many() before anything is read.
  const named = namedChangedSet(context, tx);
  const changed = [...new Set([...named, ...committedChangedPaths(context, tx)])];
  // The committed HEAD, before any catalog or targeted-run gate. A dirty
  // changed path has no behavior list yet: overlap has not run.
  enforceHeadCommitted(context, tx.goalId, named);
  const certificationHead = enforceCertificationHead(context, tx);
  // Readability first, so a catalog carrying a bad merge is one legible refusal
  // naming every file to repair, rather than whichever gate happened to read
  // the broken record first. `enforceRetires` guards its own reads too, because
  // it does not take the empty-changed-set exemption this one does.
  enterClosePhase(context, "targeted_run");
  const testAssessment = assessGoalTests(context, tx, getGoalWriteLock);
  // A person's waiver answers only an unmet goal test requirement, and is
  // recorded only by the commit below: every gate after this still refuses.
  const waiver = waiverInput && testAssessment.status === "unmet"
    ? testRunWaiverRecord(context, waiverInput, testAssessment, currentHead(context.workspace) || null) : null;
  const testsReference = waiver ? testAssessment.tests_reference : enforceGoalTestAssessment(testAssessment);
  const mirroredRuns = [];
  const {
    unaffected, grain, additions, unverifiedWaivers, exitOnlyCredit, reachedOnlyCredit, controllerUnaffected, statementReads, usedOutcomeWaivers, unusedOutcomeWaivers, deviations, divergence,
  } = closeBehaviorGates(context, tx, changed, prepareCloseBehaviorInputs);
  if (!context.dryRun) mirroredRuns.push(...mirrorCleanCitedRuns(context, tx));
  enterClosePhase(context, "commit");
  delete tx.goal.landed_at;
  tx.setGoalStatus("satisfied");
  const preservedStatements = closingPreservedStatements(tx);
  const verificationsPath = paths.behaviorVerifications(context.workspace);
  const previousVerifications = context.dryRun ? undefined : readBytesIfPresent(verificationsPath);
  let verified;
  let result;
  try {
    verified = context.dryRun ? [] : stampVerifiedBehaviors(context, tx);
    result = tx.commit("goal.satisfied", {
      head_commit: currentHead(context.workspace) || null,
      governing_behaviors: governingBehaviors(context.workspace, tx.goal, tx.graph).map(row => row.behavior_id),
      checks: audit.checks.filter((check) => check.applicable).map((check) => check.id),
      ...(verified.length ? { verified_behaviors: verified.map((item) => item.behavior_id) } : {}),
      // The wording each preservation constraint closed on, which the audit
      // judges this goal against from now on (`closedOnStatements`).
      ...(preservedStatements.length ? { preserved_statements: preservedStatements } : {}),
      ...(changed.length ? { changed } : {}),
      ...(grain.length ? { grain } : {}),
      // Which behaviors an addition put into the question, and which addition
      // (S4): the same `added_by` label the refusal carries, so the event says
      // it too rather than only the refusal a successful close never showed.
      ...(additions.length ? { additions } : {}),
      ...(unaffected.length ? { unaffected } : {}),
      // Each waived behavior no controller-run result at HEAD passed.
      ...(unverifiedWaivers.length ? { unverified_waivers: unverifiedWaivers } : {}),
      // Each behavior only an exit code vouches for, and the registry by reference.
      ...(exitOnlyCredit.length ? { exit_only_credit: exitOnlyCredit } : {}),
      // Each waiver the written reason credited on its own, because the change
      // rewrote no declaration the behavior anchors: the other waivers on the
      // list above were answered by a controller run.
      ...(reachedOnlyCredit.length ? { reached_only_credit: reachedOnlyCredit } : {}),
      // Each behavior whose anchored declarations in the changed files are
      // byte-identical to the base: recorded by the controller, not waived.
      ...(controllerUnaffected.length ? { controller_unaffected: controllerUnaffected } : {}),
      // Each behavior whose governed declaration the goal changed, with its
      // statement, those declarations, and the written judgement that the
      // statement still describes them.
      ...(statementReads.length ? { statement_reads: statementReads } : {}),
      ...(testsReference ? { tests: testsReference } : {}),
      // The person's waiver of the unmet goal test requirement, belonging to this close alone.
      ...(waiver ? { test_run_waiver: waiver } : {}),
      // Each per-outcome waiver beside the per-behavior ones, with the
      // behaviors it answered: the same list the overlap check honoured.
      ...(usedOutcomeWaivers.length ? { unaffected_outcomes: usedOutcomeWaivers } : {}),
      ...(deviations.length ? { deviation: deviations } : {}),
      ...(divergence && divergence.diverged ? { plan_divergence: divergencePayload(divergence) } : {}),
      // The controller-state paths HEAD moved by since the goal was
      // certified, or the legacy manual evidence that names no head.
      ...(certificationHead.advanced ? { certification_head_advanced: certificationHead.advanced } : {}),
      ...(certificationHead.unbound ? { certification_head_unbound: certificationHead.unbound } : {}),
    });
  } catch (error) {
    if (!context.dryRun) restoreBytes(verificationsPath, previousVerifications);
    throw error;
  }
  // Outside the rollback scope: the goal is satisfied and committed, so each
  // step below reports its own failure as a warning and never restores the
  // behavior records the commit already stands on.
  result.audit = audit;
  result.verified_behaviors = verified;
  if (mirroredRuns.length) result.mirrored_runs = mirroredRuns;
  if (unusedOutcomeWaivers.length) result.unaffected_outcomes_unused = unusedOutcomeWaivers;
  if (waiver) {
    result.test_run_waiver = waiver;
    for (const warning of testRunWaiverWarnings(tx.goalId, waiver)) (result.warnings ||= []).push(warning);
  } else if (waiverInput) {
    result.test_run_waiver_unused = { reason: "the goal test requirement was met, so nothing was waived and no waiver was recorded" };
  }
  if (approverUnused) result.approved_by_unused = { reason: "--approved-by authorizes nothing on a close without --waive-test-run and was recorded nowhere" };
  // A newer attempt ruled inadmissible stays visible beside the source that met the requirement.
  if (testAssessment.excluded_attempt) result.excluded_test_attempt = testAssessment.excluded_attempt;
  // What a person is shown before acceptance, with the digest goal accept
  // --reviewed takes; from the state this close just wrote.
  afterCommit(result, "before_you_accept_failed", "the Before you accept list was not built; gdd status --goal shows it", () => {
    result.before_you_accept = context.dryRun
      ? beforeYouAccept(context.workspace, tx.goal, tx.graph, tx.events, { pendingEvent: result.event })
      : currentBeforeYouAccept(context.workspace, tx.goalId);
  });
  if (tx.goal.authority?.autonomous && !context.dryRun) {
    afterCommit(result, "autonomy_report_failed", "the autonomy report was not written", () => { result.autonomy_report = writeAutonomyReport(context, tx.goalId); });
  }
  // The satisfied report (plan §10b): what the goal is for, first, because
  // it is what the person decides acceptance on.
  afterCommit(result, "satisfied_report_failed", "the satisfied report was not rendered", () => {
    const outcomes = goalOutcomes(context.workspace, tx.goal);
    if (outcomes) {
      result.outcomes = outcomes;
      result.render = renderSatisfiedReport(tx.goal, result, outcomes, controllerReferences(context.workspace, { goal: tx.goal, graph: tx.graph }));
    }
  });
  // Only what the close no longer needs: the newest run and the runs it was composed from stay.
  if (!context.dryRun) {
    afterCommit(result, "prune_failed", "the goal's superseded run records were not removed; gdd test prune removes them", () => {
      const pruned = pruneSupersededRuns(context.workspace, context.processRoot, tx.goalId);
      if (pruned.deleted.length) result.pruned_runs = pruned.deleted;
    });
  }
  afterCommit(result, "plan_drift_failed", "the origin plan was not compared with what this goal started from", () => attachPlanDrift(result, context, tx.goal));
  return afterCommit(result, "slice_reminder_failed", "the plan's pending slices were not read", () => attachPlanSliceReminder(result, context.workspace, tx.goal));
}));

/**
 * Every close-attempt record under `.gdd/close-attempts/`, oldest first, one
 * row each, from the records alone: the outcome, refusal code, head commit,
 * dirty flag, overlap size, each undisposed behavior with its reason, and the
 * test counts the record copied. Read-only; it appends no event and writes
 * nothing. A file outside the record form is listed under `unreadable`.
 */
// governs: B-698666a1, B-db758490
define("close-attempts", (context) => {
  const given = optionalValue(context.flags, "goal");
  const since = optionalValue(context.flags, "since");
  const goalId = given === null ? null : resolveGoal(context, given);
  const { records, unreadable } = readCloseAttempts(context.workspace, { goalId, sinceMs: since === null ? null : instantFlag("since", since) });
  return { ok: true, command: "close-attempts", goal_id: goalId, since, count: records.length, rows: records.map(closeAttemptRow), unreadable };
});

/**
 * `gdd close-check --head REV [--branch goal/<id>] [--source cli|hook|ci]`:
 * would the goal on that branch be refused at close, judged at REV. Exits 0
 * on a permit or when no goal is linked, 1 on a refusal.
 */
// governs: B-a3849bce
define("close-check", (context) => {
  const head = required(context.flags, "head");
  const given = optionalValue(context.flags, "branch");
  const branch = given === null ? null : goalBranchName(given);
  if (given !== null && !branch) fail("invalid_value", `--branch ${given} does not name a goal/ branch`, { flag: "--branch", given });
  const source = optionalValue(context.flags, "source") ?? "cli";
  if (!["cli", "hook", "ci"].includes(source)) fail("invalid_value", "--source is cli, hook or ci", { flag: "--source", given: source });
  return closeCheck(context, { head, branch, source });
});

/**
 * `gdd preflight [--goal GOAL | --release REL [--with-fast-gate [--no-wait]]] [--json]`:
 * runs every deterministic close, session, surface, contract and release check without invoking tests or reviewers unless --with-fast-gate is explicitly supplied on --release.
 */
// governs: B-473384e9, B-2a495ba6
define("preflight", (context) => {
  const goalGiven = optionalValue(context.flags, "goal");
  const releaseGiven = optionalValue(context.flags, "release");
  const modeRaw = one(context.flags, "mode", "close", true);
  if (modeRaw === true) fail("missing_argument", "--mode needs a value", { flag: "mode" });
  if (!PREFLIGHT_MODES.has(modeRaw)) {
    fail("invalid_value", `preflight mode must be close or certify (got ${modeRaw})`, { flag: "mode", mode: modeRaw });
  }
  const withFastGateRaw = one(context.flags, "with-fast-gate", null, true);
  if (withFastGateRaw !== null && withFastGateRaw !== true && withFastGateRaw !== "true" && withFastGateRaw !== "false") {
    fail("invalid_value", "--with-fast-gate takes no value or true/false", { flag: "with-fast-gate", value: String(withFastGateRaw) });
  }
  const withFastGate = withFastGateRaw === true || withFastGateRaw === "true";
  const noWaitRaw = one(context.flags, "no-wait", null, true);
  if (noWaitRaw !== null && noWaitRaw !== true && noWaitRaw !== "true" && noWaitRaw !== "false") {
    fail("invalid_value", "--no-wait takes no value or true/false", { flag: "no-wait", value: String(noWaitRaw) });
  }
  const noWait = noWaitRaw === true || noWaitRaw === "true";
  if (goalGiven !== null && releaseGiven !== null) {
    fail("invalid_value", "preflight accepts either --goal or --release, not both", { goal: goalGiven, release: releaseGiven });
  }
  if (releaseGiven === null) {
    if (context.flags.has("with-fast-gate")) {
      fail("invalid_value", "--with-fast-gate applies only to --release preflight", { flag: "with-fast-gate" });
    }
    if (context.flags.has("no-wait")) {
      fail("invalid_value", "--no-wait applies only to --release preflight with --with-fast-gate", { flag: "no-wait" });
    }
  } else {
    if (modeRaw === "certify") {
      fail("invalid_value", "--mode certify applies only to --goal preflight, not --release", { flag: "mode", mode: modeRaw });
    }
    if (!withFastGate && context.flags.has("no-wait")) {
      fail("invalid_value", "--no-wait applies only alongside --with-fast-gate on --release preflight", { flag: "no-wait" });
    }
  }
  const result = releaseGiven !== null
    ? collectPreflight(context, { releaseId: resolveRelease(context, releaseGiven), mode: modeRaw, withFastGate, noWait })
    : collectPreflight(context, { goalId: goalGiven !== null ? resolveGoal(context, goalGiven) : resolveGoalId(context), mode: modeRaw });
  return {
    ok: result.ok,
    command: "preflight",
    ...(result.ok ? {} : { code: "preflight_failed" }),
    ...(context.dryRun ? { dry_run: true } : {}),
    ...result,
    render: renderPreflight(result),
  };
});
