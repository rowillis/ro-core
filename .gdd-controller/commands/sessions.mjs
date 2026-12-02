// Process designer: Rodney Willis
// Autonomy grants, checkpoint configuration, and session lifecycle commands.
import { fail, loadEvents, paths, readJson, writeJsonAtomic } from "../lib/core.mjs";
import {
  GIT_OBJECT_ID, SCOPED_MERGE_REQUIRED_GATES, SCOPED_MERGE_TIERS, activeGoalRelease,
  readAutonomy, readMergeGrant, readScopedMergeGrants, resolveEffectiveMergeAuthority, scopedMergeBranches,
} from "../lib/audit.mjs";
import { assertSafeRemote, remoteConfigured } from "../lib/refstore.mjs";
import {
  boundedReportResult, checkpointInterval, commitSession, compactSessionLog, continueSession,
  goalOversight, intervalMilliseconds, readSession, reconcileSessions, resumeSession,
  sessionReplay, sessionStatus, startSession, withSessionWrite,
} from "../lib/sessions.mjs";
import {
  bool, define, goalNeedsPerson, humanApproval, many, one, optionalValue, refuseSelfApproval,
  required, resolveGoal, resolveGoalId, resolveRelease, sessionCommandFlags,
} from "./_runtime.mjs";

// governs: B-0acebc93
const AUTONOMY_MERGE_ACTIONS = ["enable", "disable", "grant", "revoke", "complete-push"];
// governs: B-0acebc93
const AUTONOMY_GLOBAL_FLAGS = new Set(["workspace", "process-root", "actor", "now", "dry-run", "operation-id", "json", "text"]);
// governs: B-0acebc93
const AUTONOMY_MERGE_ACTION_FLAGS = {
  enable: ["approved-by"],
  disable: ["approved-by"],
  grant: ["goal", "release", "tier", "remote", "approved-by"],
  revoke: ["grant", "reason"],
  "complete-push": ["grant", "commit"],
};

/**
 * The repository grant (S3): lets the software factory start autonomous goals
 * with no person present at the start. It approves no plan and accepts no
 * goal; revoking it stops new starts and leaves started goals their own grant.
 */
// governs: B-73d00976, B-0acebc93, B-6ea99994
define("autonomy", (context) => {
  const goalFlag = optionalValue(context.flags, "goal");
  const releaseFlag = optionalValue(context.flags, "release");
  one(context.flags, "goal", null, true);
  one(context.flags, "release", null, true);
  if (goalFlag !== null && !String(goalFlag).trim()) fail("missing_argument", "--goal requires a goal identifier", { flag: "goal" });
  if (releaseFlag !== null && !String(releaseFlag).trim()) fail("missing_argument", "--release requires a release identifier", { flag: "release" });
  if (goalFlag !== null && releaseFlag !== null) {
    fail("invalid_value", "autonomy takes --goal or --release, not both", { flags: ["--goal", "--release"] });
  }
  const state = readAutonomy(context.workspace);
  const mergeGrant = readMergeGrant(context.workspace);
  const scoped = readScopedMergeGrants(context.workspace);
  const base = {
    ok: true,
    command: "autonomy",
    grant: state.grant,
    history: state.history || [],
    merge_grant: mergeGrant,
    merge_history: state.merge_history || [],
    scoped_merge_grants: scoped.active,
    scoped_merge_history: scoped.history,
  };
  if (goalFlag !== null) {
    const goalId = resolveGoal(context, String(goalFlag));
    return {
      ...base,
      goal_id: goalId,
      merge_authority: resolveEffectiveMergeAuthority(context.workspace, { goalId }),
    };
  }
  if (releaseFlag !== null) {
    const releaseId = resolveRelease(context, String(releaseFlag));
    return {
      ...base,
      release_id: releaseId,
      merge_authority: resolveEffectiveMergeAuthority(context.workspace, { releaseId }),
    };
  }
  return base;
});

// governs: B-73d00976, B-0acebc93
define("autonomy enable", (context) => {
  const approver = humanApproval(context, "letting the software factory start autonomous runs");
  const state = readAutonomy(context.workspace);
  if (state.grant) fail("already_enabled", `autonomous runs are already enabled by ${state.grant.approved_by} (${state.grant.id})`, { grant: state.grant });
  const history = state.history || [];
  const id = `RAG-${String(history.length + 1).padStart(4, "0")}`;
  const grant = { id, approved_by: approver, at: context.now, limits: many(context.flags, "limit"), covers: ["goal start --autonomous"] };
  if (!context.dryRun) writeJsonAtomic(paths.autonomy(context.workspace), { ...state, schema_version: "1.0", grant, history });
  return { ok: true, command: "autonomy enable", applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}), changes: [`+autonomy ${id} by ${approver}`], grant };
});

// governs: B-73d00976, B-0acebc93
define("autonomy disable", (context) => {
  const approver = humanApproval(context, "revoking the repository's autonomous-run grant");
  const state = readAutonomy(context.workspace);
  if (!state.grant) fail("not_enabled", "autonomous runs are not enabled in this repository", {});
  const revoked = { ...state.grant, revoked_by: approver, revoked_at: context.now };
  if (!context.dryRun) writeJsonAtomic(paths.autonomy(context.workspace), { ...state, schema_version: "1.0", grant: null, history: [...(state.history || []), revoked] });
  return { ok: true, command: "autonomy disable", applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}), changes: [`~autonomy ${revoked.id} revoked by ${approver}`], revoked };
});

/**
 * Enforce strict per-sub-action flag allow-lists under two-word `autonomy merge` dispatch.
 */
// governs: B-0acebc93, B-6ea99994
function validateAutonomyMergeFlags(context, action) {
  const allowed = AUTONOMY_MERGE_ACTION_FLAGS[action];
  const disallowed = [...context.flags.keys()].filter((flag) => !AUTONOMY_GLOBAL_FLAGS.has(flag) && !allowed.includes(flag));
  if (disallowed.length) {
    fail("invalid_value", `autonomy merge ${action} does not accept --${disallowed[0]}`, { action, flags: disallowed });
  }
}

// governs: B-0acebc93
function nextScopedMergeGrantId(state) {
  const all = [...(state.scoped_merge_grants || []), ...(state.scoped_merge_history || [])];
  const highest = all.reduce((max, item) => Math.max(max, Number(String(item.id || "").split("-")[1]) || 0), 0);
  return `SMG-${String(highest + 1).padStart(4, "0")}`;
}

// governs: B-0acebc93, B-6ea99994
function autonomyMergeGrant(context) {
  refuseSelfApproval(context);
  const goalFlag = optionalValue(context.flags, "goal");
  const releaseFlag = optionalValue(context.flags, "release");
  one(context.flags, "goal", null, true);
  one(context.flags, "release", null, true);
  one(context.flags, "tier", null, true);
  one(context.flags, "remote", null, true);
  one(context.flags, "approved-by", null, true);
  if (goalFlag !== null && releaseFlag !== null) {
    fail("invalid_value", "autonomy merge grant takes --goal or --release, not both", { flags: ["--goal", "--release"] });
  }
  if (goalFlag === null && releaseFlag === null) {
    fail("missing_argument", "autonomy merge grant requires --goal or --release", { flags: ["--goal", "--release"] });
  }
  if (goalFlag !== null && !String(goalFlag).trim()) fail("missing_argument", "--goal requires a goal identifier", { flag: "goal" });
  if (releaseFlag !== null && !String(releaseFlag).trim()) fail("missing_argument", "--release requires a release identifier", { flag: "release" });
  const tier = String(required(context.flags, "tier"));
  if (!SCOPED_MERGE_TIERS.includes(tier)) {
    fail("invalid_value", `--tier must be one of: ${SCOPED_MERGE_TIERS.join(", ")}`, { flag: "--tier", value: tier, allowed: SCOPED_MERGE_TIERS });
  }
  if (goalFlag !== null && tier === "integration_only") {
    fail("invalid_value", "integration_only is only valid for --release batches, not standalone --goal targets", { tier, scope_kind: "goal" });
  }
  const remoteFlag = optionalValue(context.flags, "remote");
  if (tier !== "push_main" && remoteFlag !== null) {
    fail("invalid_value", `--remote is only valid with --tier push_main, not ${tier}`, { tier, remote: remoteFlag });
  }
  const approver = humanApproval(context, `granting scoped merge authority (${tier})`);
  const state = readAutonomy(context.workspace);
  readMergeGrant(context.workspace);
  let scopeKind;
  let targetId;
  if (goalFlag !== null) {
    scopeKind = "goal";
    targetId = resolveGoal(context, String(goalFlag));
    const goal = readJson(paths.goal(context.workspace, targetId));
    if (goal.landed_at || ["accepted", "cancelled", "migrated"].includes(goal.status)) {
      fail("goal_immutable", `${targetId} is ${goal.landed_at ? "already landed" : goal.status}; scoped merge authority cannot be granted`, {
        goal_id: targetId, status: goal.status, landed_at: goal.landed_at ?? null,
      });
    }
    const owning = activeGoalRelease(context.workspace, targetId);
    if (owning) {
      fail("invalid_value", `${targetId} belongs to active ${owning.kind || "release"} ${owning.id}; grant merge authority on --release ${owning.id} instead`, {
        goal_id: targetId, release_id: owning.id,
      });
    }
  } else {
    scopeKind = "batch";
    targetId = resolveRelease(context, String(releaseFlag));
    const release = readJson(paths.release(context.workspace, targetId));
    if (release.landed_at || ["deployed", "cancelled", "joined"].includes(release.status)) {
      fail("illegal_transition", `${targetId} is ${release.landed_at ? "already landed" : release.status}; scoped merge authority cannot be granted`, {
        release_id: targetId, status: release.status, landed_at: release.landed_at ?? null,
      });
    }
  }
  let remote = null;
  if (tier === "push_main") {
    remote = assertSafeRemote(remoteFlag === null ? "origin" : String(remoteFlag));
    if (!remoteConfigured(context.workspace, remote)) {
      fail("invalid_remote", `--remote must name a remote this checkout has configured: ${remote}`, { remote });
    }
  }
  const { integrationBranch, targetBranch } = scopedMergeBranches(scopeKind, targetId, tier);
  const id = nextScopedMergeGrantId(state);
  const grant = {
    schema_version: "1.0",
    id,
    scope_kind: scopeKind,
    target_id: targetId,
    tier,
    integration_branch: integrationBranch,
    target_branch: targetBranch,
    remote,
    force_push: false,
    requires_passing_gates: [...SCOPED_MERGE_REQUIRED_GATES],
    approved_by: approver,
    actor: context.actor,
    at: context.now,
    land_commit: null,
    status: "active",
  };
  const active = state.scoped_merge_grants || [];
  const history = state.scoped_merge_history || [];
  const archived = active.filter((item) => item.target_id === targetId).map((item) => ({
    ...item,
    status: "expired",
    expired_at: context.now,
    expired_reason: "superseded",
    superseded_by: id,
  }));
  const remaining = active.filter((item) => item.target_id !== targetId);
  const nextGrants = [...remaining, grant];
  const nextHistory = [...history, ...archived];
  if (!context.dryRun) {
    writeJsonAtomic(paths.autonomy(context.workspace), {
      schema_version: "1.0",
      grant: null,
      history: [],
      merge_grant: null,
      merge_history: [],
      ...state,
      scoped_merge_grants: nextGrants,
      scoped_merge_history: nextHistory,
    });
  }
  return {
    ok: true,
    command: "autonomy merge grant",
    applied: !context.dryRun,
    ...(context.dryRun ? { dry_run: true } : {}),
    changes: [
      `+scoped merge grant ${id} (${scopeKind} ${targetId} ${tier}) by ${approver}`,
      ...archived.map((item) => `~scoped merge grant ${item.id} superseded by ${id}`),
    ],
    grant,
  };
}

// governs: B-0acebc93, B-6ea99994
function autonomyMergeRevoke(context) {
  one(context.flags, "grant", null, true);
  one(context.flags, "reason", null, true);
  const grantId = String(required(context.flags, "grant"));
  const reason = optionalValue(context.flags, "reason");
  const state = readAutonomy(context.workspace);
  readMergeGrant(context.workspace);
  const active = state.scoped_merge_grants || [];
  const history = state.scoped_merge_history || [];
  const live = active.find((item) => item.id === grantId);
  if (!live) {
    const past = history.find((item) => item.id === grantId);
    if (past) fail("already_inactive", `${grantId} is already ${past.status}`, { grant_id: grantId, status: past.status });
    fail("no_such_grant", `no scoped merge grant matches ${grantId}`, { grant_id: grantId });
  }
  const revoked = {
    ...live,
    status: "revoked",
    revoked_by: context.actor,
    revoked_at: context.now,
    ...(reason !== null ? { revocation_reason: String(reason) } : {}),
  };
  const nextGrants = active.filter((item) => item.id !== grantId);
  const nextHistory = [...history, revoked];
  if (!context.dryRun) {
    writeJsonAtomic(paths.autonomy(context.workspace), {
      schema_version: "1.0",
      grant: null,
      history: [],
      merge_grant: null,
      merge_history: [],
      ...state,
      scoped_merge_grants: nextGrants,
      scoped_merge_history: nextHistory,
    });
  }
  return {
    ok: true,
    command: "autonomy merge revoke",
    applied: !context.dryRun,
    ...(context.dryRun ? { dry_run: true } : {}),
    changes: [`~scoped merge grant ${grantId} revoked by ${context.actor}`],
    revoked,
  };
}

// governs: B-0acebc93, B-6ea99994
function autonomyMergeCompletePush(context) {
  one(context.flags, "grant", null, true);
  one(context.flags, "commit", null, true);
  const grantId = String(required(context.flags, "grant"));
  const commitFlag = optionalValue(context.flags, "commit");
  if (commitFlag !== null && !GIT_OBJECT_ID.test(String(commitFlag))) {
    fail("invalid_value", "--commit must be a 40- or 64-character lowercase hexadecimal SHA", { flag: "--commit", value: commitFlag });
  }
  const state = readAutonomy(context.workspace);
  readMergeGrant(context.workspace);
  const active = state.scoped_merge_grants || [];
  const history = state.scoped_merge_history || [];
  const live = active.find((item) => item.id === grantId);
  if (!live) {
    const past = history.find((item) => item.id === grantId);
    if (past) fail("already_inactive", `${grantId} is already ${past.status}`, { grant_id: grantId, status: past.status });
    fail("no_such_grant", `no scoped merge grant matches ${grantId}`, { grant_id: grantId });
  }
  if (live.tier !== "push_main") {
    fail("invalid_value", `${grantId} has tier ${live.tier}; complete-push applies only to push_main grants`, { grant_id: grantId, tier: live.tier });
  }
  const pushedCommit = commitFlag !== null ? String(commitFlag) : live.land_commit;
  if (!pushedCommit) {
    fail("invalid_value", `${grantId} has no recorded land_commit; pass --commit <sha> or land the target first`, { grant_id: grantId });
  }
  const expired = {
    ...live,
    status: "expired",
    expired_at: context.now,
    expired_reason: "pushed",
    pushed_commit: pushedCommit,
    completed_by: context.actor,
  };
  const nextGrants = active.filter((item) => item.id !== grantId);
  const nextHistory = [...history, expired];
  if (!context.dryRun) {
    writeJsonAtomic(paths.autonomy(context.workspace), {
      schema_version: "1.0",
      grant: null,
      history: [],
      merge_grant: null,
      merge_history: [],
      ...state,
      scoped_merge_grants: nextGrants,
      scoped_merge_history: nextHistory,
    });
  }
  return {
    ok: true,
    command: "autonomy merge complete-push",
    applied: !context.dryRun,
    ...(context.dryRun ? { dry_run: true } : {}),
    changes: [`~scoped merge grant ${grantId} expired (pushed ${pushedCommit.slice(0, 12)})`],
    grant: expired,
  };
}

/**
 * The standing merge grant and scoped merge/push grants: `enable` / `disable`
 * manage the repository-wide `RMG-NNNN` grant, while `grant` / `revoke` /
 * `complete-push` manage goal-scoped and batch-scoped `SMG-NNNN` grants.
 */
// governs: B-0acebc93, B-6ea99994
define("autonomy merge", (context) => {
  const [action, ...extra] = context.operands;
  if (!AUTONOMY_MERGE_ACTIONS.includes(action) || extra.length) {
    fail("invalid_value", "autonomy merge takes enable, disable, grant, revoke, or complete-push", { action: action ?? null, actions: AUTONOMY_MERGE_ACTIONS });
  }
  validateAutonomyMergeFlags(context, action);
  if (action === "grant") return autonomyMergeGrant(context);
  if (action === "revoke") return autonomyMergeRevoke(context);
  if (action === "complete-push") return autonomyMergeCompletePush(context);
  const command = `autonomy merge ${action}`;
  const approver = humanApproval(context, action === "enable"
    ? "letting agents merge satisfied goals into the integration branch locally"
    : "revoking the repository's standing merge grant");
  const state = readAutonomy(context.workspace);
  const live = readMergeGrant(context.workspace);
  const history = state.merge_history || [];
  const write = (merge_grant, merge_history) => {
    if (!context.dryRun) writeJsonAtomic(paths.autonomy(context.workspace), { schema_version: "1.0", grant: null, history: [], ...state, merge_grant, merge_history });
  };
  const applied = { applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}) };
  if (action === "enable") {
    if (live) fail("already_enabled", `the merge grant is already held by ${live.approved_by} (${live.id})`, { merge_grant: live });
    const id = `RMG-${String(history.length + 1).padStart(4, "0")}`;
    const grant = { id, approved_by: approver, at: context.now, covers: ["merge satisfied goals into the integration branch locally"] };
    write(grant, history);
    return { ok: true, command, ...applied, changes: [`+merge grant ${id} by ${approver}`], merge_grant: grant };
  }
  if (!live) fail("not_enabled", "the standing merge grant is not held in this repository", {});
  const revoked = { ...live, revoked_by: approver, revoked_at: context.now };
  write(null, [...history, revoked]);
  return { ok: true, command, ...applied, changes: [`~merge grant ${revoked.id} revoked by ${approver}`], revoked };
});

// governs: B-7aaef650
define("checkpoint configure", (context) => {
  sessionCommandFlags(context, ["interval-seconds", "approved-by"]);
  const supplied = optionalValue(context.flags, "interval-seconds");
  if (supplied !== null) intervalMilliseconds(supplied);
  return withSessionWrite({ ...context, dryRun: context.dryRun || supplied === null }, () => {
    const previous = checkpointInterval(context);
    if (supplied === null) return { ok: true, command: context.command, applied: false, ...previous };
    const approver = humanApproval(context, "configuring checkpoint intervals");
    const replay = sessionReplay(context);
    if (replay.replayed) return { ok: true, command: context.command, applied: false, replayed: true, ...replay.result };
    const record = { schema_version: "1.0", interval_ms: intervalMilliseconds(supplied), approved_by: approver, recorded_at: context.now };
    return commitSession(context, replay, { type: "checkpoint.configured", record, path: paths.checkpoints(context.workspace), result: { previous, interval_ms: record.interval_ms, interval_source: "repository" } });
  });
});

// governs: B-7aaef650, B-ebfa5577
// governs: B-8c1a97fd
define("session start", (context) => {
  sessionCommandFlags(context, ["goal", "interval-seconds", "approved-by"]);
  const override = optionalValue(context.flags, "interval-seconds");
  if (override !== null) intervalMilliseconds(override);
  const goalId = resolveGoalId(context, { allowMissing: true });
  const approver = humanApproval(context, "starting a human-agreed session");
  return withSessionWrite(context, () => startSession(context, goalId, approver, override));
});

// governs: B-da39e2e2
define("session status", (context) => {
  sessionCommandFlags(context, ["session"]);
  const fragment = required(context.flags, "session");
  checkpointInterval(context);
  try { return { ok: true, command: context.command, ...sessionStatus(context, readSession(context, fragment)) }; }
  catch (error) {
    if (!["session_time_unknown", "session_history_forked"].includes(error.code)) throw error;
    return { ok: true, command: context.command, session_id: error.details.session_id, timing: "unknown", elapsed_working_ms: null, human_wait_ms: null, remaining_ms: null, checkpoint_due: null, wait_reason: error.code, reason: error.code, ...error.details };
  }
});

// governs: B-ebfa5577
define("session resume", (context) => {
  sessionCommandFlags(context, ["session", "interval-seconds", "approved-by"]);
  const fragment = required(context.flags, "session");
  const override = optionalValue(context.flags, "interval-seconds");
  if (override !== null) intervalMilliseconds(override);
  const approver = humanApproval(context, "continuing a human-agreed session");
  return withSessionWrite(context, () => resumeSession(context, fragment, approver, override));
});

// governs: B-c058c646
define("session continue", (context) => {
  sessionCommandFlags(context, ["session"]);
  const fragment = required(context.flags, "session");
  if (!context.flags.has("actor")) fail("invalid_value", "session continue needs --actor naming who continues");
  return withSessionWrite(context, () => continueSession(context, fragment, context.actor, goalNeedsPerson));
});

/**
 * A merge's histories resolve to one session. One session continued on both
 * sides replays with no person; different sessions, or a side named with
 * --select-from, need the person who chose. No time is granted either way.
 */
// governs: B-700d3fde
define("session reconcile", (context) => {
  sessionCommandFlags(context, ["select", "from", "select-from", "approved-by"]);
  const select = required(context.flags, "select");
  const approve = () => humanApproval(context, "selecting the authorized session");
  const approver = context.flags.has("approved-by") ? approve() : null;
  const from = many(context.flags, "from");
  return withSessionWrite(context, () => reconcileSessions(context, { select, from, selectFrom: optionalValue(context.flags, "select-from"), approver, approve }));
});

/**
 * Reduce stored session report results to the bounded form. `--dry-run`
 * previews the events and bytes it would change and writes nothing.
 */
// governs: B-3f609048
define("session compact", (context) => {
  sessionCommandFlags(context, []);
  return compactSessionLog(context);
});

/**
 * Each enrolled goal's checkpoint view, and with --full its goal record, graph
 * and events, read from the goals' own files.
 */
// governs: B-ae66fe4b, B-3f609048
function sessionReportGoals(context, goalIds) {
  const goals = goalIds.map(id => goalOversight(context, readJson(paths.goal(context.workspace, id)), readJson(paths.graph(context.workspace, id))));
  if (!bool(context.flags, "full")) return { goals };
  return { goals, records: goalIds.map(id => ({ goal: readJson(paths.goal(context.workspace, id)), graph: readJson(paths.graph(context.workspace, id)), ...loadEvents(paths.goalEvents(context.workspace, id)) })) };
}

/** Reporting a due checkpoint records a wait, never continuation. */
// governs: B-ae66fe4b, B-7aaef650, B-3f609048
define("session report", (context) => {
  sessionCommandFlags(context, ["session", "full"]);
  return withSessionWrite(context, () => {
    checkpointInterval(context);
    const replay = sessionReplay(context);
    if (replay.replayed) {
      // A bounded result names its goals; the views are read again from their files.
      const stored = replay.result;
      const reread = Array.isArray(stored.goal_ids) && stored.omitted ? sessionReportGoals(context, stored.goal_ids) : {};
      return { ok: true, command: context.command, applied: false, replayed: true, ...stored, ...reread };
    }
    const record = readSession(context, required(context.flags, "session"));
    const status = sessionStatus(context, record);
    const result = { session: status, ...sessionReportGoals(context, record.goal_ids), overrun_action: status.checkpoint_due ? record.active_action : null,
      full_record: ".gdd/sessions/events.jsonl", continuation: "./gdd session resume --session " + record.id + " --approved-by WHO" };
    if (status.timing !== "known" || !status.checkpoint_due || record.active_action || record.state === "checkpoint_wait") return { ok: true, command: context.command, applied: false, ...result };
    const waiting = { ...record, state: "checkpoint_wait", recorded_at: context.now, waits: [...record.waits, { reason: "checkpoint", reference: record.id + ":" + record.stretch, started_at: context.now, ended_at: null }] };
    result.session = sessionStatus(context, waiting);
    for (const goal of result.goals) goal.checkpoint = result.session;
    const committed = commitSession(context, replay, { type: "session.updated", record: waiting, path: paths.session(context.workspace, record.id), sessionId: record.id,
      result: boundedReportResult(result, record.goal_ids) });
    return { ...committed, goals: result.goals, ...(result.records ? { records: result.records } : {}) };
  });
});
