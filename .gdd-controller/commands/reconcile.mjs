// Process designer: Rodney Willis
// Unified `gdd reconcile --all` sweep across goals, behaviors, outcomes, and sessions.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { listGoals } from "../lib/audit.mjs";
import { ControllerError, fail, gitDirectory, lf, paths, relative, slashPath } from "../lib/core.mjs";
import { reconcileGoalCore } from "../lib/goal-reconcile.mjs";
import { outcomeText, writeCatalogFiles } from "../lib/outcomes.mjs";
import { planRecordReconcile } from "../lib/reconcile-records.mjs";
import { mergeGit } from "../lib/releases.mjs";
import { listCommitSessionIds, reconcileSessions, withSessionWrite } from "../lib/sessions.mjs";
import {
  bool, define, lockGoalWrite, operationIdFor, refreshGoalDocuments, releaseAllGoalWriteLocks, rewriteAffectedGoalDocuments, unlockGoalWrite, writeBehavior, writeGoalSnapshot,
} from "./_runtime.mjs";

// governs: B-4a415a3b
const asciiCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// governs: B-4a415a3b
const CONFLICT_MARKER_LINE = /^(?:<{7}(?: |$)|\|{7}(?: |$)|={7}$|>{7}(?: |$))/m;

// governs: B-4a415a3b
function hasConflictMarkers(text) {
  return typeof text === "string" && CONFLICT_MARKER_LINE.test(lf(text));
}

// governs: B-4a415a3b
function readTextIfPresent(filePath) {
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
}

/** Reconcile Phase 1: goals under `.gdd/goals/<goalId>/`. */
// governs: B-4a415a3b
function reconcileGoalsPhase(context, resolved, unresolved, unreadable) {
  const { workspace, dryRun } = context;
  const goalIds = [...listGoals(workspace)].sort(asciiCompare);
  for (const goalId of goalIds) {
    const journalPath = paths.goalEvents(workspace, goalId);
    const goalPath = paths.goal(workspace, goalId);
    const graphPath = paths.graph(workspace, goalId);
    const relJournal = slashPath(relative(workspace, journalPath));
    const eventsText = readTextIfPresent(journalPath);

    if (hasConflictMarkers(eventsText)) {
      lockGoalWrite(context, goalId);
      try {
        const result = reconcileGoalCore(context, {
          goalId,
          selectFrom: null,
          approver: null,
          autoSelectReplayable: true,
          writeGoalSnapshot,
          operationIdFor,
        });
        const mergedFields = ["events.jsonl", ...(result.event?.payload?.restated?.length ? ["constraints"] : [])];
        resolved.push({
          kind: "goal",
          id: goalId,
          path: relJournal,
          resolution: "auto_merged",
          merged_fields: mergedFields,
          ...(dryRun ? { disposition: "would_auto_merge" } : {}),
        });
      } catch (error) {
        if (!(error instanceof ControllerError)) throw error;
        if (["goal_journal_malformed", "goal_snapshot_unreadable", "schema_violation", "unreadable_state"].includes(error.code)) {
          unreadable.push({
            kind: "goal",
            id: goalId,
            path: relJournal,
            code: error.code,
            message: error.message,
            ...(dryRun ? { disposition: "unreadable" } : {}),
          });
        } else {
          const conflictingFields = error.details?.conflicting?.length
            ? error.details.conflicting.map((item) => item.constraint_id).sort(asciiCompare)
            : ["events.jsonl"];
          unresolved.push({
            kind: "goal",
            id: goalId,
            path: relJournal,
            code: error.code,
            conflicting_fields: conflictingFields,
            suggested_command: `./gdd goal reconcile --goal ${goalId} --select-from ours|theirs --approved-by "<who>"`,
            ...(dryRun ? { disposition: "needs_selection" } : {}),
          });
        }
      } finally {
        unlockGoalWrite(goalId);
      }
      continue;
    }

    const snapshots = [
      { name: "goal.json", path: goalPath, rel: slashPath(relative(workspace, goalPath)), text: readTextIfPresent(goalPath) },
      { name: "graph.json", path: graphPath, rel: slashPath(relative(workspace, graphPath)), text: readTextIfPresent(graphPath) },
    ];
    const conflictedSnapshots = snapshots.filter((item) => hasConflictMarkers(item.text));
    if (conflictedSnapshots.length) {
      const conflictedRelPaths = conflictedSnapshots.map((item) => item.rel).sort(asciiCompare);
      unresolved.push({
        kind: "goal",
        id: goalId,
        path: conflictedRelPaths[0],
        code: "goal_snapshot_conflicted",
        conflicting_fields: conflictedSnapshots.map((item) => item.name).sort(asciiCompare),
        suggested_command: `git checkout --ours|--theirs ${conflictedRelPaths.join(" ")}`,
        ...(dryRun ? { disposition: "needs_selection" } : {}),
      });
      continue;
    }

    for (const item of snapshots) {
      if (item.text === null) continue;
      try {
        JSON.parse(item.text);
      } catch (error) {
        unreadable.push({
          kind: "goal",
          id: goalId,
          path: item.rel,
          code: "unreadable_state",
          message: error.message,
          ...(dryRun ? { disposition: "unreadable" } : {}),
        });
      }
    }
    if (eventsText !== null) {
      const lines = lf(eventsText).split("\n").filter((line) => line.trim().length > 0);
      for (const [index, line] of lines.entries()) {
        try {
          JSON.parse(line);
        } catch (error) {
          unreadable.push({
            kind: "goal",
            id: goalId,
            path: relJournal,
            code: "unreadable_state",
            message: `line ${index + 1}: ${error.message}`,
            ...(dryRun ? { disposition: "unreadable" } : {}),
          });
          break;
        }
      }
    }
  }
}

/** Reconcile Phase 2 & 3: `.gdd/behaviors/B-*.json` or `.gdd/outcomes/O-*.json`. */
// governs: B-4a415a3b
function reconcileCatalogPhase(context, kind, resolved, unresolved, unreadable, pendingRefreshes) {
  const { workspace, dryRun } = context;
  const isBehavior = kind === "behavior";
  const root = isBehavior ? paths.behaviorsRoot(workspace) : paths.outcomesRoot(workspace);
  if (!existsSync(root)) return;
  const pattern = isBehavior ? /^B-[0-9a-f]{8}\.json$/ : /^O-[0-9a-f]{8}\.json$/;
  const entries = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map((entry) => {
      const id = entry.name.slice(0, -5);
      const filePath = join(root, entry.name);
      return { id, filePath, relPath: slashPath(relative(workspace, filePath)) };
    })
    .sort((a, b) => asciiCompare(a.relPath, b.relPath));

  for (const { id, filePath, relPath } of entries) {
    const raw = readFileSync(filePath, "utf8");
    const maybeConflicted = hasConflictMarkers(raw) || /^(?:<{5,}|>{5,}|\|{5,}|={5,})/m.test(lf(raw));
    if (!maybeConflicted) {
      try {
        JSON.parse(raw);
        continue;
      } catch (error) {
        unreadable.push({
          kind,
          id,
          path: relPath,
          code: "unreadable_state",
          message: error.message,
          ...(dryRun ? { disposition: "unreadable" } : {}),
        });
        continue;
      }
    }

    try {
      const plan = planRecordReconcile(context, {
        kind,
        targetId: id,
        selectFrom: null,
        approvedRaw: null,
        dryRunExcused: dryRun,
      });
      if (plan.status === "not_needed") continue;
      if (plan.status === "auto_merged") {
        if (!dryRun) {
          if (isBehavior) {
            writeBehavior(context, plan.record);
            pendingRefreshes.behaviors.push({ id, alsoGoalIds: plan.alsoGoalIds });
          } else {
            writeCatalogFiles(workspace, [{ path: paths.outcome(workspace, id), text: outcomeText(plan.record) }]);
            pendingRefreshes.outcomes.push(plan.record);
          }
        }
        resolved.push({
          kind,
          id,
          path: plan.path,
          resolution: "auto_merged",
          merged_fields: [...plan.mergedFields].sort(asciiCompare),
          ...(dryRun ? { disposition: "would_auto_merge" } : {}),
        });
      } else if (plan.status === "forked") {
        const flag = isBehavior ? `--behavior ${id}` : `--outcome ${id}`;
        unresolved.push({
          kind,
          id,
          path: plan.path,
          code: isBehavior ? "behavior_history_forked" : "outcome_history_forked",
          conflicting_fields: [...plan.conflictingFields].sort(asciiCompare),
          suggested_command: `./gdd ${kind} reconcile ${flag} --select-from ours|theirs --approved-by "<who>"`,
          ...(dryRun ? { disposition: "needs_selection" } : {}),
        });
      }
    } catch (error) {
      if (!(error instanceof ControllerError)) throw error;
      unreadable.push({
        kind,
        id,
        path: relPath,
        code: error.code,
        message: error.message,
        ...(dryRun ? { disposition: "unreadable" } : {}),
      });
    }
  }
}

/** Reconcile Phase 4: `.gdd/sessions/` active merge replays or manual conflict reporting. */
// governs: B-4a415a3b
function reconcileSessionsPhase(context, resolved, unresolved, unreadable) {
  const { workspace, dryRun } = context;
  const sessionsRoot = paths.sessionsRoot(workspace);
  const sessionEventsPath = paths.sessionEvents(workspace);
  const sessionEventsRel = slashPath(relative(workspace, sessionEventsPath));
  const eventsText = readTextIfPresent(sessionEventsPath);

  const sessionDirs = existsSync(sessionsRoot)
    ? readdirSync(sessionsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^SESSION-[a-f0-9]{24}$/.test(entry.name))
      .map((entry) => entry.name)
      .sort(asciiCompare)
    : [];

  const conflictedSessionPaths = [];
  let eventsMalformed = false;
  if (hasConflictMarkers(eventsText)) {
    conflictedSessionPaths.push(sessionEventsRel);
  } else if (eventsText !== null) {
    const lines = lf(eventsText).split("\n").filter((line) => line.trim().length > 0);
    for (const [index, line] of lines.entries()) {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        eventsMalformed = true;
        unreadable.push({
          kind: "session",
          id: "sessions",
          path: sessionEventsRel,
          code: "unreadable_state",
          message: `line ${index + 1}: ${error.message}`,
          ...(dryRun ? { disposition: "unreadable" } : {}),
        });
        break;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        eventsMalformed = true;
        unreadable.push({
          kind: "session",
          id: "sessions",
          path: sessionEventsRel,
          code: "unreadable_state",
          message: `line ${index + 1}: session event must be a JSON object`,
          ...(dryRun ? { disposition: "unreadable" } : {}),
        });
        break;
      }
    }
  }
  const malformedSnapshots = [];
  for (const sessionId of sessionDirs) {
    const snapPath = paths.session(workspace, sessionId);
    const snapRel = slashPath(relative(workspace, snapPath));
    const snapText = readTextIfPresent(snapPath);
    if (snapText === null) continue;
    if (hasConflictMarkers(snapText)) {
      conflictedSessionPaths.push(snapRel);
    } else {
      try {
        JSON.parse(snapText);
      } catch (error) {
        malformedSnapshots.push({ sessionId, rel: snapRel, message: error.message });
      }
    }
  }

  const gitDir = gitDirectory(workspace);
  const mergeHead = mergeGit(workspace, "rev-parse", "--verify", "-q", "MERGE_HEAD").status === 0
    || Boolean(gitDir && existsSync(join(gitDir, "MERGE_HEAD")));
  if (conflictedSessionPaths.length) {
    conflictedSessionPaths.sort(asciiCompare);
    const sampleSession = sessionDirs.length === 1 ? sessionDirs[0] : "<session_id>";
    unresolved.push({
      kind: "session",
      id: sampleSession,
      path: conflictedSessionPaths[0],
      code: "session_manual_reconcile_required",
      conflicting_fields: conflictedSessionPaths,
      suggested_command: `git checkout HEAD -- ${conflictedSessionPaths.join(" ")} && ./gdd session reconcile --select ${sampleSession} --from HEAD --from MERGE_HEAD --approved-by "<who>"`,
      ...(dryRun ? { disposition: "needs_selection" } : {}),
    });
    return;
  }

  for (const item of malformedSnapshots) {
    unreadable.push({
      kind: "session",
      id: item.sessionId,
      path: item.rel,
      code: "unreadable_state",
      message: item.message,
      ...(dryRun ? { disposition: "unreadable" } : {}),
    });
  }
  if (eventsMalformed || malformedSnapshots.length || !mergeHead) return;

  let commitSessions;
  try {
    commitSessions = listCommitSessionIds(context, ["HEAD", "MERGE_HEAD"]);
  } catch (error) {
    if (!(error instanceof ControllerError)) throw error;
    unreadable.push({
      kind: "session",
      id: "sessions",
      path: sessionEventsRel,
      code: error.code,
      message: error.message,
      ...(dryRun ? { disposition: "unreadable" } : {}),
    });
    return;
  }

  if (commitSessions.refsWithSessions < 2 || !commitSessions.sessionIds.length) return;
  if (commitSessions.sessionIds.length > 1) {
    unresolved.push({
      kind: "session",
      id: commitSessions.sessionIds.join(","),
      path: sessionEventsRel,
      code: "human_authorization_required",
      conflicting_fields: ["session_id"],
      suggested_command: `./gdd session reconcile --select <session_id> --from HEAD --from MERGE_HEAD --approved-by "<who>"`,
      ...(dryRun ? { disposition: "needs_selection" } : {}),
    });
    return;
  }

  const sessionId = commitSessions.sessionIds[0];
  try {
    const result = withSessionWrite(context, () => reconcileSessions(context, {
      select: sessionId,
      from: ["HEAD", "MERGE_HEAD"],
      selectFrom: null,
      approver: null,
      approve: () => fail("human_authorization_required", "divergent session histories require human approval", { session_id: sessionId }),
    }));
    if (result.replayed && !result.applied) return;
    resolved.push({
      kind: "session",
      id: sessionId,
      path: sessionEventsRel,
      resolution: "auto_merged",
      merged_fields: ["events.jsonl", "goal_ids"],
      ...(dryRun ? { disposition: "would_auto_merge" } : {}),
    });
  } catch (error) {
    if (!(error instanceof ControllerError)) throw error;
    if (error.code === "session_reconcile_not_needed") return;
    if (["session_journal_malformed", "session_source_unreadable"].includes(error.code)) {
      unreadable.push({
        kind: "session",
        id: sessionId,
        path: sessionEventsRel,
        code: error.code,
        message: error.message,
        ...(dryRun ? { disposition: "unreadable" } : {}),
      });
    } else {
      unresolved.push({
        kind: "session",
        id: sessionId,
        path: sessionEventsRel,
        code: error.code,
        conflicting_fields: ["events.jsonl"],
        suggested_command: `./gdd session reconcile --select ${sessionId} --from HEAD --from MERGE_HEAD --approved-by "<who>"`,
        ...(dryRun ? { disposition: "needs_selection" } : {}),
      });
    }
  }
}

/**
 * Refresh `goal.md` projections rendered during Phase 1, affected by Phase 2
 * behaviors, or linked to Phase 3 outcomes (via `goal.outcomes` or
 * `outcome.proposed_by.goal_id`) once all additive catalog records have converged.
 */
// governs: B-4a415a3b
function refreshReconciledGoalDocuments(context, resolved, unresolved, unreadable, pendingRefreshes) {
  if (context.dryRun) return;
  const resolvedGoals = resolved.filter((item) => item.kind === "goal");
  const resolvedSessions = resolved.some((item) => item.kind === "session");
  if (!pendingRefreshes.behaviors.length && !pendingRefreshes.outcomes.length && !resolvedSessions && resolvedGoals.length < 2) return;

  const { workspace } = context;
  const blockedGoals = new Set(
    [...unresolved, ...unreadable].filter((item) => item.kind === "goal").map((item) => item.id),
  );
  const goalsToRefresh = new Set(
    resolved
      .filter((item) => item.kind === "goal" && !blockedGoals.has(item.id))
      .map((item) => item.id),
  );
  const resolvedOutcomeIds = new Set(pendingRefreshes.outcomes.map((outcome) => outcome.id));
  for (const outcome of pendingRefreshes.outcomes) {
    const proposer = outcome?.proposed_by?.goal_id;
    if (typeof proposer === "string" && !blockedGoals.has(proposer)) {
      goalsToRefresh.add(proposer);
    }
  }
  if (resolvedOutcomeIds.size > 0) {
    for (const goalId of listGoals(workspace)) {
      if (blockedGoals.has(goalId)) continue;
      const goalText = readTextIfPresent(paths.goal(workspace, goalId));
      if (goalText === null) continue;
      try {
        const parsed = JSON.parse(goalText);
        if (Array.isArray(parsed?.outcomes) && parsed.outcomes.some((id) => resolvedOutcomeIds.has(id))) {
          goalsToRefresh.add(goalId);
        }
      } catch {
        // Unreadable goal snapshots are reported elsewhere; do not overwrite their projection.
      }
    }
  }
  try {
    for (const item of pendingRefreshes.behaviors) {
      rewriteAffectedGoalDocuments(workspace, item.id, item.alsoGoalIds);
    }
    if (goalsToRefresh.size > 0) {
      refreshGoalDocuments(workspace, [...goalsToRefresh].sort(asciiCompare));
    }
  } finally {
    releaseAllGoalWriteLocks();
  }
}

/**
 * Reconcile all additive `.gdd` merge conflicts across goals, behaviors,
 * outcomes, and sessions in controller-safe order without `--approved-by`.
 */
// governs: B-4a415a3b
define("reconcile", (context) => {
  if (!context.flags.has("all")) {
    fail("missing_argument", "reconcile requires --all", { flag: "all" });
  }
  if (!bool(context.flags, "all")) {
    fail("invalid_value", "reconcile --all cannot be false", { flags: ["--all"] });
  }
  if (context.operands.length > 0) {
    fail("invalid_value", `reconcile does not accept positional operands: ${context.operands.join(" ")}`, {
      flags: ["--all"],
      operands: context.operands,
    });
  }

  const resolved = [];
  const unresolved = [];
  const unreadable = [];
  const pendingRefreshes = { behaviors: [], outcomes: [] };

  reconcileGoalsPhase(context, resolved, unresolved, unreadable);
  reconcileCatalogPhase(context, "behavior", resolved, unresolved, unreadable, pendingRefreshes);
  reconcileCatalogPhase(context, "outcome", resolved, unresolved, unreadable, pendingRefreshes);
  reconcileSessionsPhase(context, resolved, unresolved, unreadable);
  refreshReconciledGoalDocuments(context, resolved, unresolved, unreadable, pendingRefreshes);

  if (resolved.length === 0 && unresolved.length === 0 && unreadable.length === 0) {
    return {
      ok: true,
      command: "reconcile",
      all: true,
      applied: false,
      dry_run: context.dryRun,
      resolved: [],
      unresolved: [],
      unreadable: [],
      nothing_to_reconcile: true,
    };
  }

  if (context.dryRun) {
    return {
      ok: true,
      command: "reconcile",
      all: true,
      applied: false,
      dry_run: true,
      resolved,
      unresolved,
      unreadable,
    };
  }

  if (unresolved.length > 0 || unreadable.length > 0) {
    const count = unresolved.length + unreadable.length;
    fail("reconcile_needs_selection", `${count} conflict(s) require manual selection or recovery`, {
      command: "reconcile",
      all: true,
      resolved,
      unresolved,
      unreadable,
    });
  }

  return {
    ok: true,
    command: "reconcile",
    all: true,
    applied: true,
    dry_run: false,
    resolved,
    unresolved: [],
    unreadable: [],
  };
});
