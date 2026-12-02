// Process designer: Rodney Willis
// Release and merge controller command handlers.
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readTestPaths, testPathMatcher } from "../lib/anchors.mjs";
import {
  computeScopedMergeExpiryUpdate, computeScopedMergeLandingUpdate, currentEvidence, goalLandingAuthorized,
  goalNeedsLanding, goalsAffectedByBehavior, integrationBranchCommit, landingSteps, landingWorktrees, listGoals, listReleases, pathMatches, readAutonomy, readBehavior, readableBehaviors,
  resolveEffectiveMergeAuthority, selectNextAction, subjectHasCurrentPass, validateLandingBranches,
} from "../lib/audit.mjs";
import { enforceOutcomesReviewed } from "../lib/behavior-gates.mjs";
import { repoKind } from "../lib/bundle.mjs";
import { controllerBlockingClaim } from "../lib/certification-report.mjs";
import { writeAllOrNone } from "../lib/conflicts.mjs";
import {
  ControllerError, appendEventLine, existsSync, fail, fingerprint, loadEvents, mkdirSync, nextEventId, paths, posixRelative, readJson, stable, writeJsonAtomic, writeTextAtomic,
} from "../lib/core.mjs";
import { beforeYouAccept, outcomeSourceWrites, readBytesIfPresent, restoreBytes } from "../lib/goal-snapshot.mjs";
import { currentBranch } from "../lib/hooks.mjs";
import { nativeExecuted } from "../lib/native-vitest.mjs";
import { mintUnusedId } from "../lib/plan-helpers.mjs";
import { literal } from "../lib/presentation.mjs";
import { assertSafeRemote, gitCommonDir, listGoalClaims, readGoalClaim, remoteConfigured } from "../lib/refstore.mjs";
import {
  RELEASE_STORED_STATUSES, cleanRepoPath, compositionFingerprint, mergeGit, mergedReleaseMembers, nonRecordCommitSince, planReleaseRestatements, recheckGroupedGoals, refreshReleaseLanding, releaseFailedBehaviors, releaseFailedTestsByBehavior, releaseKind, releaseLandingOrder, releaseLifecycleStatus, releaseOrderPath, releasePassedTestsByBehavior, releaseTestIdentityKey, requireMemberLanding, verifyLanding,
} from "../lib/releases.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import {
  acquireSessionLock, acquireSuiteLock, gddHome, goalSessionWrites, readLockOwner, readSuiteLock, reclaimGuardDetails,
} from "../lib/sessions.mjs";
import { currentHead } from "../lib/staleness.mjs";
import { authenticateCompositionChain, buildNarrowedPreview, coveredTargetedRuns, discoverReusableSameHeadRun, readTestRun, readTestsConfig, reportSuiteWait, repositoryRevision, runAllTests, runPreVerifyChecks, sharedTestRunPath, testJobs } from "../lib/testruns.mjs";
import { RELEASE_TRANSITIONS, SEQUENCE_PREFIXES, transitionAllowed } from "../lib/transitions.mjs";
import {
  GoalTx, addWorkItem, applyReleaseRestatements, bool, carryingSourcesOrRefuse, collectPreflight, commands, commitAcceptance, define, humanApproval, idAndText, idName, lockGoalWrite, many, one, oneOf, operationIdFor, releaseAllGoalWriteLocks, required, resolveGoal, resolveRelease, runBriefGate, selectionActions, writeGoalSnapshot,
} from "./_runtime.mjs";

/**
 * A release member's own operation: its intent and, under an explicit
 * `--operation-id`, its own id, so no member's write reads as another's replay.
 */
// governs: none
function memberOperation(context, goalId) {
  const explicit = context.explicitOperationId;
  return { ...context, intent: `${context.intent} member ${goalId}`,
    explicitOperationId: explicit && explicit !== true ? `${explicit}:member:${goalId}` : explicit };
}

/** A member's acceptance that did not write is refused, never reported as accepted. */

// governs: none
function requireApplied(result, goalId) {
  if (result?.applied === false) fail("acceptance_not_applied", `${goalId} was not accepted: its acceptance read as already applied`, { goal_id: goalId, operation_id: result.operation_id });
  return result;
}

/**
 * `release accept --release R`: one step to accept a deployed release's goals.
 * Without `--approved-by` it prints each unaccepted member's Before you accept
 * list whole with one digest over all of them and writes nothing. With
 * `--approved-by WHO` it accepts every unaccepted member, after every refusal
 * that applies to any member has been checked, so a refusal accepts none.
 * `--reviewed DIGEST` is the combined digest; `--member-reviewed GOAL=DIGEST`
 * (repeatable) names which members' lists the person read, so a stale digest
 * can name the ones that changed. Members accepted already are left alone.
 */
// governs: B-9ad43a09, B-67003c84, B-c66eee6c, B-5bd9a1c4
define("release accept", (context) => {
  const releaseId = resolveRelease(context, required(context.flags, "release"));
  const release = readJson(paths.release(context.workspace, releaseId));
  const kind = releaseKind(release);
  const status = releaseLifecycleStatus(release);
  if (kind !== "release" || status !== "deployed") {
    fail("release_not_deployed", `${releaseId} is a ${kind} that is ${status}; only a deployed release is accepted as a whole`, { release_id: releaseId, kind, status });
  }
  const waiting = release.goal_ids.filter((goalId) => readJson(paths.goal(context.workspace, goalId)).status === "satisfied");
  if (!waiting.length) {
    return { ok: true, command: "release accept", release_id: releaseId, applied: false, accepted: [], changes: [], message: `nothing remained to accept on ${releaseId}` };
  }
  const unlanded = waiting.filter((goalId) => goalNeedsLanding(context.workspace, readJson(paths.goal(context.workspace, goalId))));
  if (unlanded.length) fail("goal_not_landed", `${unlanded.join(", ")} must land before acceptance`, { goal_ids: unlanded });
  const members = waiting.map((goalId) => {
    const tx = new GoalTx(context, goalId);
    return { goalId, tx, list: beforeYouAccept(context.workspace, tx.goal, tx.graph, tx.events) };
  });
  const digest = `sha256:${createHash("sha256").update(members.map((member) => `${member.goalId} ${member.list.digest}\n`).join("")).digest("hex")}`;
  const listing = members.map((member) => ({ goal_id: member.goalId, title: member.tx.goal.title, digest: member.list.digest, before_you_accept: member.list }));
  if (!context.flags.has("approved-by") && !context.dryRun) {
    return { ok: true, command: "release accept", release_id: releaseId, applied: false, digest, members: listing, changes: [],
      accept: `./gdd release accept --release ${releaseId} --approved-by "<your name>" --reviewed ${digest}${members.map((member) => ` --member-reviewed ${member.goalId}=${member.list.digest}`).join("")}` };
  }
  const approver = humanApproval(context, "final acceptance of this release's goals");
  const unreviewed = members.filter((member) => {
    try { enforceOutcomesReviewed(context, member.tx.goal); return false; }
    catch (error) { if (error.code === "outcome_unreviewed") return true; throw error; }
  });
  if (unreviewed.length) {
    fail("outcome_unreviewed", `${unreviewed.map((member) => member.goalId).join(", ")} proposed outcomes still waiting for a person; confirm or reject each (goal accept shows the commands) before the release is accepted`, { release_id: releaseId, goal_ids: unreviewed.map((member) => member.goalId) });
  }
  const given = one(context.flags, "reviewed");
  let reviewed = null;
  if (given !== undefined && given !== null) {
    reviewed = String(given);
    if (!/^sha256:[0-9a-f]{64}$/.test(reviewed)) fail("invalid_value", "--reviewed is sha256: followed by 64 hexadecimal characters", { flag: "--reviewed", value: reviewed });
    if (reviewed !== digest) {
      const read = new Map(many(context.flags, "member-reviewed").map((pair) => {
        const [key, text] = idAndText(pair, "member-reviewed");
        if (!/^sha256:[0-9a-f]{64}$/.test(text)) fail("invalid_value", "--member-reviewed is GOAL=sha256: followed by 64 hexadecimal characters", { flag: "--member-reviewed", value: pair });
        const exact = members.filter((member) => member.goalId === key);
        const matches = exact.length ? exact : members.filter((member) => member.goalId.includes(key));
        if (matches.length !== 1) fail("invalid_value", `--member-reviewed ${key} names ${matches.length ? "more than one" : "no"} unaccepted member of ${releaseId}`, { flag: "--member-reviewed", value: pair, members: members.map((member) => member.goalId) });
        return [matches[0].goalId, text];
      }));
      // With no --member-reviewed there is nothing to compare, so no member can be named as changed.
      if (!read.size) {
        fail("review_stale", "Before you accept changed after that digest, and no --member-reviewed was given, so which members changed cannot be named; show the person the lists as they now read and pass --member-reviewed GOAL=DIGEST for each", {
          given: reviewed, release_id: releaseId, digest, changed: [], changed_unknown: true, members: listing,
        });
      }
      const changed = members.filter((member) => read.get(member.goalId) !== member.list.digest);
      fail("review_stale", `Before you accept changed for ${changed.map((member) => member.goalId).join(", ")} after that digest; show the person the lists as they now read`, {
        given: reviewed, release_id: releaseId, digest, changed: changed.map((member) => member.goalId), members: listing,
      });
    }
  }
  if (context.dryRun) return { ok: true, command: "release accept", release_id: releaseId, dry_run: true, applied: false, digest, would_accept: waiting, changes: [] };
  // Every refusal that reading can raise comes before the first write, so a
  // refusal accepts none. Each commit then reads its goal afresh: accepting an
  // earlier member resolves findings carried from a later one, and a GoalTx
  // built before that write would rewrite them as still carried.
  for (const member of members) carryingSourcesOrRefuse(context, member.goalId);
  // Each member is its own operation: a finding an earlier member resolved on
  // this one is the head of its stream, and under the shared command intent
  // that head would read as this member's own acceptance already applied.
  const accepted = members.map((member) => {
    const own = memberOperation(context, member.goalId);
    return { goal_id: member.goalId, result: requireApplied(commitAcceptance(own, new GoalTx(own, member.goalId), { approver, reviewed: reviewed === null ? null : member.list.digest, marks: [], reviewList: member.list }), member.goalId) };
  });
  return { ok: true, command: "release accept", release_id: releaseId, applied: true, digest, reviewed, accepted: accepted.map((item) => item.goal_id), members: accepted, changes: waiting.map((goalId) => `~${goalId} satisfied -> accepted`) };
});

// governs: B-222c536d
function memberGoalLock(context, goal) {
  const base = goal.checkout && existsSync(goal.checkout) ? goal.checkout : context.workspace;
  const path = join(dirname(paths.goal(base, goal.id)), ".write.lock");
  const owner = readLockOwner(path);
  if (owner.state === "released") return null;
  if (owner.state === "owned") return { pid: owner.pid, path };
  return { state: owner.state, path };
}

/** The machine's suite lock: free, held by a holder record, or unreadable. */

// governs: B-222c536d
function machineSuiteLock() {
  const path = join(gddHome(), "suite.lock");
  try {
    const read = readSuiteLock(path);
    return read.state === "released" ? { state: "free" } : { state: "held", holder: read.holder };
  } catch (error) {
    if (error.code === "suite_lock_unreadable") return { state: "unreadable", path };
    throw error;
  }
}

// governs: B-222c536d
const statusCell = value => literal(String(value)).replaceAll("|", "\\|");

// governs: B-222c536d
function releaseStatusRow(row) {
  const claimant = row.claimant === null ? "—" : row.claimant.host ? `${row.claimant.host} since ${row.claimant.at}` : row.claimant.state;
  const next = [row.next.action, row.next.role && `(${row.next.role})`, row.next.node_ids.join(", ")].filter(Boolean).join(" ");
  const goalLock = row.goal_lock === null ? "free" : row.goal_lock.pid ? `pid ${row.goal_lock.pid}` : row.goal_lock.state;
  return `| ${statusCell(row.title)} (${row.goal_id}) | ${row.status} | ${statusCell(claimant)} | ${statusCell(row.checkout ?? "—")} | ${statusCell(next)} | ${goalLock} | ${row.suite_lock_member ? "this goal" : "—"} |`;
}

// governs: B-222c536d
function renderReleaseStatus(result) {
  const { suite_lock: suite } = result;
  const holder = suite.holder && `${suite.holder.command}, pid ${suite.holder.pid} on ${suite.holder.host}${suite.holder.goal_id ? ` for ${suite.holder.goal_id}` : ""}`;
  return [`${statusCell(result.name)} (${result.release_id}) on ${result.branch} — claims read from ${result.remote ?? "this checkout"}`, "",
    "| Goal | Status | Claimant | Checkout | Next | Goal lock | Suite lock |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...result.members.map(releaseStatusRow), "", `Suite lock: ${statusCell(holder || suite.state)}`, ""].join("\n");
}

/**
 * The whole-suite run the latest `release verify` recorded, as reported rather
 * than recomputed, or null when none has run. It is stale once the grouped
 * goals or their streams moved past the baseline it was recorded against.
 */
// governs: B-222c536d
function releaseSuite(context, release) {
  const latest = release.composition_evidence?.at(-1);
  if (!latest?.full_run) return null;
  return { run_id: latest.full_run.id_or_url, commit: latest.full_run.commit, verdict: latest.full_run.verdict, at: latest.recorded_at,
    stale: compositionFingerprint(context, release).fingerprint !== latest.fingerprint };
}

/**
 * One row per release member, in landing order: its status, the machine
 * claiming it, its checkout, its next action, who holds its goal lock, and the
 * machine's suite-lock holder. Claims are fetched from the remote when this
 * checkout has it; an unreadable claim or lock shows as unreadable, never guessed.
 */
// governs: B-222c536d, B-19be614b, B-74179418
define("release status", (context) => {
  const releaseId = resolveRelease(context, required(context.flags, "release"));
  const release = readJson(paths.release(context.workspace, releaseId));
  const remoteFlag = one(context.flags, "remote");
  if (remoteFlag === true) fail("missing_argument", "--remote needs a remote name");
  const remote = assertSafeRemote(remoteFlag ?? "origin");
  // A URL or path here would fetch from wherever it points and then delete
  // and install refs/gdd/claims to match, so --remote names a remote this
  // checkout already has and nothing else.
  if (remoteFlag !== null && !remoteConfigured(context.workspace, remote)) {
    fail("invalid_remote", `--remote must name a remote this checkout has configured: ${remote}`, { remote });
  }
  const fromRemote = remoteFlag !== null || remoteConfigured(context.workspace, remote);
  const claimed = new Set(listGoalClaims(context.workspace, fromRemote ? remote : null));
  const suite = machineSuiteLock();
  const members = releaseLandingOrder(release).order.map(goalId => {
    const goal = readJson(paths.goal(context.workspace, goalId));
    const claim = claimed.has(goalId) ? readGoalClaim(context.workspace, remote, goalId) : { state: "absent" };
    const selected = selectNextAction(context.processRoot, context.workspace, goalId, { ...selectionActions(context, goalId) });
    return {
      goal_id: goalId, title: goal.title, status: goal.status,
      claimant: claim.state === "absent" ? null : claim.state === "held" ? { host: claim.claim.host, at: claim.claim.at } : { state: "unreadable" },
      checkout: goal.checkout ?? null,
      next: { action: selected.action, role: selected.role ?? null, node_ids: selected.node_ids ?? [] },
      goal_lock: memberGoalLock(context, goal),
      suite_lock: suite, suite_lock_member: suite.state === "held" && suite.holder.goal_id === goalId,
    };
  });
  const result = { ok: true, command: "release.status", release_id: releaseId, name: release.name,
    kind: releaseKind(release), status: releaseLifecycleStatus(release), ...(release.joined_release ? { joined_release: release.joined_release } : {}), branch: release.branch || `release/${releaseId.toLowerCase()}`,
    claims_source: fromRemote ? "remote" : "local", remote: fromRemote ? remote : null, suite: releaseSuite(context, release), suite_lock: suite, members };
  return bool(context.flags, "text") ? { ...result, render: renderReleaseStatus(result) } : result;
});

/** The stored statuses each release kind may hold; a batch ships nothing, so it is never ready or deployed. */

// governs: B-1244bc09
function releaseListRow(context, release) {
  const rollup = { satisfied: 0, accepted: 0, active: 0, blocked: 0, other: 0 };
  for (const goalId of release.goal_ids) {
    const path = paths.goal(context.workspace, goalId);
    const status = existsSync(path) ? readJson(path).status : null;
    rollup[Object.hasOwn(rollup, status) && status !== "other" ? status : "other"] += 1;
  }
  return {
    id: release.id, name: release.name, title: release.name, branch: release.branch || `release/${release.id.toLowerCase()}`,
    kind: releaseKind(release), status: releaseLifecycleStatus(release), ...(release.joined_release ? { joined_release: release.joined_release } : {}), created: release.created_at,
    members: release.goal_ids.length, goals: release.goal_ids, rollup,
    suite_verdict: release.composition_evidence?.at(-1)?.full_run?.verdict ?? null,
  };
}

// governs: B-1244bc09
define("releases", (context) => {
  const includeHistory = bool(context.flags, "history");
  const given = one(context.flags, "release");
  if (given === true) fail("missing_argument", "--release needs a release identifier");
  const ids = given ? [resolveRelease(context, String(given))] : listReleases(context.workspace);
  const releases = ids.map(id => releaseListRow(context, readJson(paths.release(context.workspace, id))))
    .filter(row => given || includeHistory || !["deployed", "cancelled", "joined"].includes(row.status));
  return { ok: true, command: "releases", ...(includeHistory ? { history: true } : {}), releases };
});

// governs: B-0565c26a, B-e5cfcea3, B-6ea99994
define("release land", (context) => {
  const id = resolveRelease(context, required(context.flags, "release"));
  const release = readJson(paths.release(context.workspace, id));
  requireMemberLanding(context, release);
  const current = release.composition_evidence?.at(-1);
  if (!current || current.verdict !== "pass" || current.full_run?.verdict !== "pass") fail("composition_unverified", "release verify must pass before landing");
  if (compositionFingerprint(context, release).fingerprint !== current.fingerprint) fail("composition_stale", "release membership changed since verification");
  const witness = JSON.stringify(current, null, 2).split("\n").map((line, i) => i ? "    " + line : line).join("\n");
  verifyLanding(context, { branch: release.branch || `release/${id.toLowerCase()}`, integration: "main",
    witnessPath: posixRelative(context.workspace, paths.release(context.workspace, id)), witness, codeCommit: current.full_run.commit });
  if (release.landed_at) return { ok: true, command: "release.landed", release_id: id, applied: false, replayed: true };
  const autonomy = readAutonomy(context.workspace);
  const landCommit = integrationBranchCommit(context.workspace, "main");
  const landingUpdate = computeScopedMergeLandingUpdate(autonomy, {
    scopeKind: "batch",
    targetId: id,
    headCommit: landCommit,
    now: context.now,
    reason: "release.landed",
  });
  const extraRecords = landingUpdate.changed
    ? [{ path: paths.autonomy(context.workspace), text: JSON.stringify(landingUpdate.nextState, null, 2) + "\n" }]
    : [];
  release.landed_at = context.now;
  return commitRelease(context, release, "release.landed", { release_id: id }, ["+release landing verified", ...landingUpdate.changes], extraRecords);
});

/* merge controller ------------------------------------------------------ */

/**
 * A member's state as the merge controller sees it from the release checkout:
 * `landed`, `closed` (satisfied or accepted here or on its own branch, and not
 * landed) or `open`. An unlanded member's close lives on its branch until it merges.
 */
// governs: B-a32f2439
function mergeMemberState(context, goalId) {
  const goal = readJson(paths.goal(context.workspace, goalId));
  const closed = status => ["satisfied", "accepted"].includes(status);
  if (closed(goal.status) && !goalNeedsLanding(context.workspace, goal)) return { goal, state: "landed" };
  if (closed(goal.status)) return { goal, state: "closed" };
  validateLandingBranches(goal.branch, goal.integration_branch || "main");
  const shown = mergeGit(context.workspace, "show", `refs/heads/${goal.branch}:${posixRelative(context.workspace, paths.goal(context.workspace, goalId))}`);
  if (shown.status !== 0) return { goal, state: "open" };
  let onBranch;
  try { onBranch = JSON.parse(shown.stdout); }
  catch { fail("goal_unreadable", `${goalId}'s goal record on ${goal.branch} is not JSON`, { goal_id: goalId, branch: goal.branch }); }
  return { goal, state: closed(onBranch?.status) ? "closed" : "open" };
}

/** Commit what the merge controller just wrote; the checkout was clean when it started. */

// governs: B-a32f2439
function mergeCommit(cwd, message, pathspec = ["."]) {
  const added = mergeGit(cwd, "add", "-A", "--", ...pathspec);
  if (added.status !== 0) fail("git_command_failed", `cannot stage the merge controller's records in ${cwd}`, { stderr: added.stderr.trim() });
  const staged = mergeGit(cwd, "diff", "--cached", "--quiet");
  if (staged.status === 0) return null;
  const committed = mergeGit(cwd, "commit", "--quiet", "-m", message);
  if (committed.status !== 0) fail("git_command_failed", `cannot commit the merge controller's records in ${cwd}`, { stderr: committed.stderr.trim() });
  return mergeGit(cwd, "rev-parse", "HEAD").stdout.trim();
}

/**
 * A conflicting member goes back to its own worker: the merge is aborted, and a
 * defect work item is added and committed on the goal's branch, in its checkout
 * or, when it has none, in a temporary one removed afterwards.
 */
// governs: B-a32f2439
function returnConflictToGoal(context, goal, integration, conflictPaths) {
  const owned = landingWorktrees(context.workspace).find(tree => tree.branch === `refs/heads/${goal.branch}`);
  const scratch = owned ? null : mkdtempSync(join(tmpdir(), "gdd-merge-"));
  const cwd = owned?.path || join(scratch, "checkout");
  try {
    if (scratch) {
      const added = mergeGit(context.workspace, "worktree", "add", "--quiet", cwd, goal.branch);
      if (added.status !== 0) fail("git_command_failed", `cannot check out ${goal.branch} to return the conflict`, { stderr: added.stderr.trim() });
    }
    const result = addWorkItem({ ...context, workspace: cwd, intent: `${context.intent} conflict ${goal.id}` }, goal.id, {
      title: `Resolve the landing conflict with ${integration}`, kind: "defect", provenance: "defect",
      priority: 1, capability: "implement", retryLimit: 3,
      extra: { integration_branch: integration, integration_commit: currentHead(context.workspace), conflict_paths: conflictPaths },
    });
    mergeCommit(cwd, `${goal.id}: return landing conflict with ${integration}`, [posixRelative(context.workspace, dirname(paths.goal(context.workspace, goal.id)))]);
    return result.event.payload.node_id;
  } finally {
    if (scratch) {
      mergeGit(context.workspace, "worktree", "remove", "--force", cwd);
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

// governs: B-a32f2439
function pushRelease(context, remote, branch) {
  const pushed = mergeGit(context.workspace, "push", "--quiet", remote, `refs/heads/${branch}:refs/heads/${branch}`);
  if (pushed.status !== 0) fail("push_failed", `cannot push ${branch} to ${remote}`, { remote, branch, stderr: pushed.stderr.trim() });
  return { remote, branch, commit: currentHead(context.workspace) };
}

/**
 * Land the next closed member of a release on its branch, from the release
 * checkout, one invocation at a time under a lock shared by every checkout of
 * the repository. A conflict returns to the member as defect work; with
 * --push each landing is pushed; after the last member, release verify runs.
 * Landing needs the standing merge grant or a person named with --approved-by.
 */
// governs: B-a32f2439, B-0acebc93, B-6ea99994, B-8d4fc5be
define("merge next", (context) => {
  const releaseId = resolveRelease(context, required(context.flags, "release"));
  const remoteFlag = one(context.flags, "remote");
  if (remoteFlag === true) fail("missing_argument", "--remote needs a remote name");
  const remote = context.flags.has("push") ? assertSafeRemote(remoteFlag ?? "origin") : null;
  const summaryFlag = one(context.flags, "summary");
  if (summaryFlag === true) fail("missing_argument", "--summary needs text");
  const lockPath = join(gitCommonDir(context.workspace), `gdd-merge-${releaseId}.lock`);
  let lock;
  try { lock = acquireSessionLock(lockPath, { waitMs: 7200 * 1000 }); }
  catch (error) {
    if (error instanceof ControllerError && error.code === "session_busy") fail("merge_busy", `another merge controller holds ${lockPath}`, { path: lockPath, ...reclaimGuardDetails(lockPath) });
    throw error;
  }
  try {
    const release = readJson(paths.release(context.workspace, releaseId));
    if (["deployed", "cancelled"].includes(release.status)) {
      fail("illegal_transition", `${releaseId} is ${release.status}; nothing lands on it`, { release_id: releaseId, status: release.status });
    }
    const branch = release.branch || `release/${releaseId.toLowerCase()}`;
    if (currentBranch(context.workspace) !== branch) {
      fail("wrong_checkout", `merge next runs in the checkout of ${branch}`, { release_id: releaseId, branch, checkout_branch: currentBranch(context.workspace) });
    }
    const dirty = mergeGit(context.workspace, "status", "--porcelain");
    if (dirty.status !== 0) fail("git_state_unreadable", "cannot read the release checkout's status");
    if (dirty.stdout.trim()) fail("checkout_dirty", "commit or remove the release checkout's changes first", { paths: dirty.stdout.trimEnd().split("\n").map(line => line.slice(3)) });
    const { order, after } = releaseLandingOrder(release);
    const states = new Map(order.map(id => [id, mergeMemberState(context, id)]));
    const waiting = [];
    let candidate = null;
    for (const id of order) {
      if (states.get(id).state !== "closed") continue;
      const blockers = after.get(id).filter(dependency => states.get(dependency).state !== "landed");
      if (blockers.length) { waiting.push({ goal_id: id, after: blockers }); continue; }
      candidate = states.get(id).goal;
      break;
    }
    // Landing merges into the integration branch: a person's step unless an
    // active batch/goal scoped grant or the standing merge grant authorizes it.
    const releaseAuth = resolveEffectiveMergeAuthority(context.workspace, { releaseId });
    const landingDecision = candidate
      ? goalLandingAuthorized(context.workspace, candidate, { releaseId })
      : { authority: releaseAuth, authorized: releaseAuth.allows_integration_merge };
    const effectiveAuth = landingDecision.authority;
    const grantAuthority = landingDecision.authorized
      ? (effectiveAuth.source === "repository"
        ? { merge_grant: effectiveAuth.grant_id }
        : { merge_grant: effectiveAuth.grant_id, merge_tier: effectiveAuth.tier })
      : null;
    const named = one(context.flags, "approved-by", null);
    const authority = grantAuthority ? { ...grantAuthority } : named === null ? null : { approved_by: humanApproval(context, "merge next") };
    const result = { ok: true, command: "merge.next", release_id: releaseId, branch, landed: null, waiting, pushed: null, verified: null, authority };
    if (context.dryRun) return { ...result, dry_run: true, applied: false, candidate: candidate?.id ?? null };
    if (candidate && !authority) {
      fail("human_authorization_required", `landing ${candidate.id} requires --approved-by naming the person who authorized it, or a covering merge grant`,
        { action: "merge next", goal_id: candidate.id, release_id: releaseId });
    }
    // Pushing requires an active push_main grant matching the remote, or --approved-by.
    const pushAuthorized = Boolean(remote && releaseAuth.allows_push_main && releaseAuth.remote === remote);
    if (remote && !pushAuthorized && named === null) {
      fail("human_authorization_required", `pushing ${branch} requires --approved-by naming the person who authorized it, or an active push_main grant for ${remote}`,
        { action: "merge next --push", release_id: releaseId, remote });
    }
    if (named !== null && !authority.approved_by) authority.approved_by = humanApproval(context, "merge next");
    if (candidate) {
      for (const step of landingSteps(context.workspace, candidate.branch, branch)) {
        const ran = mergeGit(step.cwd, ...step.args.map(token => typeof token === "string" ? token : token.value));
        if (ran.status === 0) continue;
        if (step.merge && mergeGit(context.workspace, "rev-parse", "--quiet", "--verify", "MERGE_HEAD").status === 0) {
          const unmerged = mergeGit(context.workspace, "diff", "--name-only", "--diff-filter=U").stdout.trim().split("\n").filter(Boolean);
          const aborted = mergeGit(context.workspace, "merge", "--abort");
          if (aborted.status !== 0) fail("git_command_failed", "cannot abort the conflicting merge", { stderr: aborted.stderr.trim() });
          const nodeId = returnConflictToGoal(context, candidate, branch, unmerged);
          return { ...result, applied: true, conflict: { goal_id: candidate.id, node_id: nodeId, paths: unmerged } };
        }
        fail("git_command_failed", `git ${step.args.map(token => typeof token === "string" ? token : token.value).join(" ")} failed while landing ${candidate.id}`,
          { goal_id: candidate.id, cwd: step.cwd, stderr: ran.stderr.trim() });
      }
      commands["goal land"]({ ...context, flags: new Map([["goal", [candidate.id]]]), intent: `${context.intent} land ${candidate.id}` });
      mergeCommit(context.workspace, `Land ${candidate.id}`);
      result.landed = candidate.id;
      states.set(candidate.id, mergeMemberState(context, candidate.id));
      if (remote) result.pushed = pushRelease(context, remote, branch);
    }
    if ([...states.values()].every(member => member.state === "landed")) {
      const current = readJson(paths.release(context.workspace, releaseId));
      const latest = current.composition_evidence?.at(-1);
      if (!latest || compositionFingerprint(context, current).fingerprint !== latest.fingerprint) {
        const verified = commands["release verify"]({ ...context, flags: new Map([["release", [releaseId]],
          ["summary", [summaryFlag ?? `merge next landed every member of ${releaseId}`]]]), intent: `${context.intent} verify ${currentHead(context.workspace)}` });
        // Verification keeps its goal write locks (members and any carried-finding source goals)
        // until the process ends; release all of them before staging the verification commit.
        releaseAllGoalWriteLocks();
        mergeCommit(context.workspace, `Verify ${releaseId}`);
        const entry = readJson(paths.release(context.workspace, releaseId)).composition_evidence.at(-1);
        result.verified = { verdict: entry.verdict, run: entry.full_run.id_or_url, commit: entry.full_run.commit, operation_id: verified.operation_id };
        if (remote) result.pushed = pushRelease(context, remote, branch);
      }
    }
    if (remote && !result.pushed) result.pushed = pushRelease(context, remote, branch);
    return { ...result, applied: Boolean(result.landed || result.verified) };
  } finally {
    try { closeSync(lock); } finally { rmSync(lockPath, { force: true }); }
  }
});

// governs: B-0565c26a
function releaseCreationRecords(context, release, eventType) {
  return eventType === "release.created" ? releaseIntegrationRecords(context, release, release.goal_ids) : [];
}

/** Membership updates the integration destination in the same transaction. */

// governs: B-0565c26a
function releaseIntegrationRecords(context, release, goalIds) {
  return goalIds.map(id => {
    lockGoalWrite(context, id);
    const path = paths.goal(context.workspace, id);
    const goal = readJson(path);
    goal.integration_branch = release.branch || `release/${release.id.toLowerCase()}`;
    delete goal.landed_at;
    const errors = validateAgainst(context.processRoot, "goal.schema.json", goal, "goal");
    if (errors.length) fail("schema_violation", "release member would not conform to the schema", { errors });
    return { path, text: JSON.stringify(goal, null, 2) + "\n" };
  });
}

/* releases -------------------------------------------------------------- */

// governs: B-8d4fc5be, B-b42083b5, B-19be614b
// governs: B-0565c26a, B-6ea99994
define("release create", (context) => {
  const { workspace } = context;
  const name = String(required(context.flags, "name"));
  const kindFlag = one(context.flags, "kind");
  const kind = kindFlag === null ? null : oneOf(String(kindFlag), Object.keys(RELEASE_STORED_STATUSES), "--kind");
  const goalIds = many(context.flags, "goal").map((given) => resolveGoal(context, given));
  if (!goalIds.length) fail("missing_argument", "a release needs at least one --goal");
  const abandoned = [];
  for (const goalId of goalIds) {
    if (!existsSync(paths.goal(workspace, goalId))) fail("unknown_goal", `no such goal: ${goalId}`, { goal_id: goalId });
    const goal = readJson(paths.goal(workspace, goalId));
    if (["cancelled", "migrated"].includes(goal.status)) abandoned.push({ goal_id: goalId, status: goal.status });
  }
  if (abandoned.length) {
    fail("goal_abandoned", "a release groups goals that can still be driven to completion; a cancelled or migrated goal cannot", { abandoned });
  }
  const releaseId = mintUnusedId("REL", "release", context, idName(context.flags, name), listReleases(workspace));
  const release = {
    schema_version: "1.0",
    id: releaseId,
    branch: `release/${releaseId.toLowerCase()}`,
    name,
    ...(kind ? { kind } : {}),
    goal_ids: [...new Set(goalIds)],
    status: "planned",
    created_at: context.now,
    deployed_at: null,
  };
  const errors = validateAgainst(context.processRoot, "release.schema.json", release, "release");
  if (errors.length) fail("schema_violation", "the release would not conform to the schema", { errors });
  const autonomy = readAutonomy(workspace);
  const expiry = computeScopedMergeExpiryUpdate(autonomy, {
    scopeKind: "goal",
    targetIds: release.goal_ids,
    now: context.now,
    reason: "joined_release",
  });
  const extraRecords = expiry.changed
    ? [{ path: paths.autonomy(workspace), text: JSON.stringify(expiry.nextState, null, 2) + "\n" }]
    : [];
  return commitRelease(context, release, "release.created", { release_id: releaseId, name, ...(kind ? { kind } : {}), goal_ids: release.goal_ids },
    [`+${kind === "batch" ? "batch" : "release"} ${releaseId} ${name}`, ...expiry.changes], extraRecords);
});

/**
 * Unlike every other release command, this one does not go through
 * `commitRelease`: that fans an event out to every member's `events.jsonl`,
 * which conflicts on the tail of a member's stream that is still being
 * actively written to on its own branch. Joining a release tells the
 * existing members nothing their own streams need, so the event lands only
 * on the goal(s) actually being added.
 */
// governs: B-0b265e8b, B-327fe2e7, B-8d4fc5be
// governs: B-013d0151, B-6ea99994
define("release add-goal", (context) => {
  const { workspace } = context;
  const releaseId = resolveRelease(context, required(context.flags, "release"));
  const releasePath = paths.release(workspace, releaseId);
  if (!existsSync(releasePath)) fail("unknown_release", `no such release: ${releaseId}`, { release_id: releaseId });
  const release = readJson(releasePath);
  if (release.status !== "planned") {
    fail("release_not_planned", `${releaseId} is ${release.status}; membership is fixed once a release leaves planned`, { release_id: releaseId, status: release.status });
  }
  const named = many(context.flags, "goal").map((given) => resolveGoal(context, given));
  const fromBatch = batchJoin(context, releaseId, release, one(context.flags, "from-batch"), named);
  const goalIds = fromBatch ? fromBatch.goal_ids : named;
  if (!goalIds.length) fail("missing_argument", "a release needs at least one --goal");
  const existingMembers = new Set(release.goal_ids);
  const abandoned = [];
  const alreadyGrouped = [];
  for (const goalId of goalIds) {
    if (!existsSync(paths.goal(workspace, goalId))) fail("unknown_goal", `no such goal: ${goalId}`, { goal_id: goalId });
    const goal = readJson(paths.goal(workspace, goalId));
    if (["cancelled", "migrated"].includes(goal.status)) abandoned.push({ goal_id: goalId, status: goal.status });
    if (existingMembers.has(goalId)) alreadyGrouped.push(goalId);
  }
  if (abandoned.length || alreadyGrouped.length) {
    // Both lists are collected across every named goal before either is
    // reported, so a caller naming a mix of problems learns about all of them
    // at once rather than fixing one and being told about the next. Fires
    // before anything is written, so a repeat of the same call refuses rather
    // than replaying: there is no interrupted-write case here to make safe to
    // repeat, because the goal it names is already exactly where it would land.
    const details = { release_id: releaseId };
    if (abandoned.length) details.abandoned = abandoned;
    if (alreadyGrouped.length) details.already_grouped = alreadyGrouped;
    if (abandoned.length) {
      fail("goal_abandoned", "a release groups goals that can still be driven to completion; a cancelled or migrated goal cannot", details);
    }
    fail("already_grouped", `${releaseId} already holds ${alreadyGrouped.join(", ")}`, details);
  }

  const added = [...new Set(goalIds)];
  release.goal_ids = [...existingMembers, ...added];
  delete release.landed_at;
  const errors = validateAgainst(context.processRoot, "release.schema.json", release, "release");
  if (errors.length) fail("schema_violation", "the release would not conform to the schema", { errors });

  const streams = added.map((goalId) => ({
    goalId,
    eventsPath: paths.goalEvents(workspace, goalId),
    events: loadEvents(paths.goalEvents(workspace, goalId)).events,
  }));
  const at = (stream, offset) => stream.events.at(offset)?.id || "EVT-000000";
  const operationId = operationIdFor(context, stable(Object.fromEntries(streams.map((stream) => [stream.goalId, at(stream, -1)]))));
  const payload = { release_id: releaseId, added, goal_ids: release.goal_ids, ...(fromBatch ? { from_batch: fromBatch.id } : {}) };
  const joinedBatch = fromBatch ? { ...fromBatch, status: "joined", joined_release: releaseId } : null;
  if (joinedBatch) {
    const batchErrors = validateAgainst(context.processRoot, "release.schema.json", joinedBatch, "release");
    if (batchErrors.length) fail("schema_violation", "the batch would not conform to the schema", { errors: batchErrors });
  }
  const written = streams.map(({ goalId, eventsPath, events }) => ({
    eventsPath,
    event: {
      schema_version: "1.0", id: nextEventId(events), goal_id: goalId, type: "release.goal_added",
      timestamp: context.now, actor: context.actor, operation_id: operationId, payload,
    },
  }));
  for (const { event } of written) {
    const eventErrors = validateAgainst(context.processRoot, "event.schema.json", event, "event");
    if (eventErrors.length) fail("schema_violation", "the event would not conform to the schema", { errors: eventErrors });
  }
  const autonomy = readAutonomy(workspace);
  const goalExpiry = computeScopedMergeExpiryUpdate(autonomy, {
    scopeKind: "goal",
    targetIds: added,
    now: context.now,
    reason: "joined_release",
  });
  const batchExpiry = fromBatch
    ? computeScopedMergeExpiryUpdate(goalExpiry.nextState, {
      scopeKind: "batch",
      targetIds: [fromBatch.id],
      now: context.now,
      reason: "release.joined",
    })
    : { changed: false, nextState: goalExpiry.nextState, changes: [] };
  const autonomyChanged = goalExpiry.changed || batchExpiry.changed;
  const changes = [
    `~release ${releaseId} goal_ids += ${added.join(", ")}`,
    ...(joinedBatch ? [`~batch ${joinedBatch.id} complete -> joined ${releaseId}`] : []),
    ...goalExpiry.changes,
    ...batchExpiry.changes,
  ];
  if (context.dryRun) {
    return { ok: true, command: "release.goal_added", release_id: releaseId, operation_id: operationId, applied: false, dry_run: true, changes, release };
  }
  const records = [
    { path: releasePath, text: JSON.stringify(release, null, 2) + "\n" },
    ...(joinedBatch ? [{ path: paths.release(workspace, joinedBatch.id), text: JSON.stringify(joinedBatch, null, 2) + "\n" }] : []),
    ...(autonomyChanged ? [{ path: paths.autonomy(workspace), text: JSON.stringify(batchExpiry.nextState, null, 2) + "\n" }] : []),
    ...releaseIntegrationRecords(context, release, added),
    ...written.map(item => ({ path: item.eventsPath, text: readFileSync(item.eventsPath, "utf8") + JSON.stringify(item.event) + "\n" })),
  ].map(item => ({ ...item, before: readBytesIfPresent(item.path) }));
  writeAllOrNone({ records, paths: records.map(item => item.path),
    write: item => writeTextAtomic(item.path, item.text), restore: item => restoreBytes(item.path, item.before) });
  return { ok: true, command: "release.goal_added", release_id: releaseId, operation_id: operationId, applied: true, changes, release };
});

/**
 * What `release add-goal --from-batch B` moves, checked before anything is
 * written: null without the flag. With it, the target must be a planned
 * release (a batch ships nothing), B a batch that is `complete` -- not yet
 * complete refuses `batch_not_complete`, already joined refuses
 * `batch_already_joined` naming where it went -- and any `--goal` given
 * alongside must name every member. Without the flag, a `--goal` that is a
 * member of a complete batch refuses `batch_members_partial`, since moving
 * some members would leave the batch's verified composition behind.
 */
// governs: B-19be614b
function batchJoin(context, releaseId, release, given, named) {
  if (given === null) {
    const batches = listReleases(context.workspace).filter(id => id !== releaseId).map(id => readJson(paths.release(context.workspace, id)))
      .filter(other => releaseKind(other) === "batch" && other.status === "complete");
    for (const batch of batches) {
      const held = named.filter(goalId => batch.goal_ids.includes(goalId));
      if (held.length) {
        fail("batch_members_partial", `${held.join(", ")} belong to the complete batch ${batch.id}; move the whole batch with release add-goal --release ${releaseId} --from-batch ${batch.id}`,
          { release_id: releaseId, batch_id: batch.id, named: held, members: batch.goal_ids, route: "release add-goal --from-batch" });
      }
    }
    return null;
  }
  if (given === true) fail("missing_argument", "--from-batch takes the batch to move", { flag: "from-batch" });
  if (releaseKind(release) === "batch") {
    fail("batch_ships_nothing", `${releaseId} is a batch, and a batch ships nothing; name a deployable release with --release`, { release_id: releaseId, kind: "batch", route: "release add-goal" });
  }
  const batchId = resolveRelease(context, given);
  const batchPath = paths.release(context.workspace, batchId);
  if (!existsSync(batchPath)) fail("unknown_release", `no such release: ${batchId}`, { release_id: batchId });
  const batch = readJson(batchPath);
  if (releaseKind(batch) !== "batch") fail("invalid_value", `${batchId} is a release, not a batch; name its goals with --goal`, { flag: "from-batch", release_id: batchId, kind: releaseKind(batch) });
  if (batch.status === "joined") {
    fail("batch_already_joined", `${batchId} already joined ${batch.joined_release}; a batch joins one release once`, { batch_id: batchId, joined_release: batch.joined_release });
  }
  if (batch.status !== "complete") {
    fail("batch_not_complete", `${batchId} is ${releaseLifecycleStatus(batch)}; a batch joins a release only once a passing release verify has stored it complete`, { batch_id: batchId, status: releaseLifecycleStatus(batch) });
  }
  if (named.length && (named.length !== new Set(named).size || named.some(goalId => !batch.goal_ids.includes(goalId)) || new Set(named).size !== batch.goal_ids.length)) {
    fail("batch_members_partial", `--from-batch moves every member of ${batchId}; --goal names ${named.join(", ")}, not exactly its members ${batch.goal_ids.join(", ")}`,
      { batch_id: batchId, named, members: batch.goal_ids });
  }
  return batch;
}

/**
 * Record, or with `--remove` delete, the edge "B starts only after A" on a
 * planned or ready release. The edge is written to the release record's
 * `order`, kept sorted by goal then after so two branches recording the same
 * edge write the same bytes, and removed whole when the last edge goes so a
 * removal restores the record byte for byte. Like `release add-goal`, its
 * `release.ordered` event lands on B's stream alone: reordering mid-run must
 * not touch a member whose branch is still being written.
 */
// governs: B-0771809e
define("release order", (context) => {
  const { workspace } = context;
  const releaseId = resolveRelease(context, required(context.flags, "release"));
  const releasePath = paths.release(workspace, releaseId);
  if (!existsSync(releasePath)) fail("unknown_release", `no such release: ${releaseId}`, { release_id: releaseId });
  const goal = resolveGoal(context, required(context.flags, "goal"));
  const after = resolveGoal(context, required(context.flags, "after"));
  // `--remove` takes no value here; it is a value flag on `envelope set`, so it
  // cannot be a global boolean, and a value given to it is refused, not read.
  const removeFlag = one(context.flags, "remove", null);
  if (removeFlag !== null && removeFlag !== true) fail("invalid_value", "--remove takes no value on release order", { flag: "--remove", given: removeFlag });
  const removing = removeFlag === true;
  const release = readJson(releasePath);
  const readErrors = validateAgainst(context.processRoot, "release.schema.json", release, "release");
  if (readErrors.length) fail("schema_violation", `${releaseId} does not match the release schema; its order cannot be read`, { release_id: releaseId, errors: readErrors });
  if (["deployed", "cancelled"].includes(release.status)) {
    fail("release_finished", `${releaseId} is ${release.status}; its order is settled`, { release_id: releaseId, status: release.status });
  }
  const outside = [goal, after].filter((id) => !release.goal_ids.includes(id));
  if (outside.length) fail("not_a_member", `${releaseId} does not hold ${outside.join(", ")}`, { release_id: releaseId, not_members: outside });
  if (goal === after) fail("invalid_value", `${goal} cannot be ordered after itself`, { release_id: releaseId, goal, after });
  const order = release.order || [];
  const exists = order.some((edge) => edge.goal === goal && edge.after === after);
  if (removing && !exists) fail("no_such_order", `${releaseId} has no edge ${goal} after ${after}`, { release_id: releaseId, goal, after });
  if (!removing && exists) fail("already_ordered", `${releaseId} already orders ${goal} after ${after}`, { release_id: releaseId, goal, after });
  if (!removing) {
    // The new edge closes a cycle exactly when `after` already waits, through
    // the existing edges, on `goal`.
    const back = releaseOrderPath(release, after, goal);
    if (back) {
      const cycle = [...back, after];
      fail("release_order_cycle", `${goal} after ${after} would close a cycle: ${cycle.join(" after ")}`, {
        release_id: releaseId, goal, after, cycle,
      });
    }
  }
  const nextOrder = removing
    ? order.filter((edge) => !(edge.goal === goal && edge.after === after))
    : [...order, { goal, after, recorded_by: context.actor, recorded_at: context.now }]
      .sort((left, right) => left.goal.localeCompare(right.goal) || left.after.localeCompare(right.after));
  const { order: _previous, ...rest } = release;
  const written = nextOrder.length ? { ...rest, order: nextOrder } : rest;
  const errors = validateAgainst(context.processRoot, "release.schema.json", written, "release");
  if (errors.length) fail("schema_violation", "the release would not conform to the schema", { errors });
  const eventsPath = paths.goalEvents(workspace, goal);
  const events = loadEvents(eventsPath).events;
  const operationId = operationIdFor(context, stable({ release: releaseId, goal, after, removing, tail: events.at(-1)?.id || "EVT-000000" }));
  const event = {
    schema_version: "1.0", id: nextEventId(events), goal_id: goal, type: "release.ordered",
    timestamp: context.now, actor: context.actor, operation_id: operationId,
    payload: { release_id: releaseId, goal, after, removed: removing, order: nextOrder },
  };
  const eventErrors = validateAgainst(context.processRoot, "event.schema.json", event, "event");
  if (eventErrors.length) fail("schema_violation", "the event would not conform to the schema", { errors: eventErrors });
  const changes = [`~release ${releaseId} order ${removing ? "-=" : "+="} ${goal} after ${after}`];
  const result = { ok: true, command: "release order", release_id: releaseId, goal, after, removed: removing, order: nextOrder, operation_id: operationId, changes };
  if (context.dryRun) return { ...result, applied: false, dry_run: true };
  writeJsonAtomic(releasePath, written);
  appendEventLine(eventsPath, event);
  return { ...result, applied: true };
});

// governs: B-4593c851, B-19be614b, B-77f56d7e
function validateReleaseTransition(context, to) {
  const releaseId = resolveRelease(context, required(context.flags, "release"));
  const path = paths.release(context.workspace, releaseId);
  if (!existsSync(path)) fail("unknown_release", `no such release: ${releaseId}`, { release_id: releaseId });
  const release = readJson(path);
  if (["ready", "deployed"].includes(to) && releaseKind(release) === "batch") {
    fail("batch_ships_nothing", `${releaseId} is a batch, and a batch ships nothing: it is never ready or deployed. `
      + `To ship its goals, add them to a deployable release with release add-goal`, { release_id: releaseId, kind: "batch", route: "release add-goal" });
  }
  if (release.status === to) {
    fail("already_in_status", `${releaseId} is already ${to}`, { release_id: releaseId, status: to });
  }
  if (!transitionAllowed(RELEASE_TRANSITIONS, release.status, to)) {
    fail("illegal_transition", `${releaseId} cannot move from ${release.status} to ${to}`, {
      release_id: releaseId, from: release.status, to, allowed: RELEASE_TRANSITIONS[release.status] || [],
    });
  }
  return { releaseId, release, fromStatus: release.status };
}

// governs: B-b54ca945
function prepareReleaseForShip(context, release, action) {
  recheckGroupedGoals(context, release, `release ${action}`);
  requireMemberLanding(context, release);
  // Landing is rechecked against the verified baseline the record was made for,
  // not the invoking checkout's HEAD; requireCompositionEvidence then refuses a
  // HEAD the full run did not exercise.
  refreshReleaseLanding(context, release, release.composition_evidence?.at(-1)?.full_run?.commit || currentHead(context.workspace));
  if (!release.landed_at) {
    fail("release_not_landed", `${release.id} must complete release land before release ${action}`, { release_id: release.id });
  }
  requireCompositionEvidence(context, release);
}

// governs: B-70f2f880, B-77f56d7e, B-6ea99994
function finishReleaseTransition(context, release, releaseId, fromStatus, to, eventType, payload) {
  const changes = [`~release ${releaseId} ${fromStatus} -> ${to}`];
  release.status = to;
  if (to === "deployed") release.deployed_at = context.now;
  let extraRecords = [];
  if (["deployed", "cancelled"].includes(to)) {
    payload.purged_test_runs = coveredTargetedRuns(context.workspace, context.processRoot, release);
    const autonomy = readAutonomy(context.workspace);
    const expiry = computeScopedMergeExpiryUpdate(autonomy, {
      scopeKind: "batch",
      targetIds: [releaseId],
      now: context.now,
      reason: eventType,
    });
    if (expiry.changed) {
      changes.push(...expiry.changes);
      extraRecords = [{ path: paths.autonomy(context.workspace), text: JSON.stringify(expiry.nextState, null, 2) + "\n" }];
    }
  }
  return commitRelease(context, release, eventType, payload, changes, extraRecords);
}

/**
 * The members `release deploy` accepts: satisfied goals whose record names a
 * defect they were started from -- `origin.defect_behavior_id`, or a defect a
 * defect-rooted plan assigned (`resolves`). One holding a proposed outcome no
 * person has reviewed is not accepted; it is named in `waiting`. Other members
 * are untouched.
 */
// governs: B-9ad43a09, B-c66eee6c, B-474faa28
function defectFixAcceptancePlan(context, release) {
  const members = [];
  const waiting = [];
  for (const goalId of release.goal_ids) {
    const goal = readJson(paths.goal(context.workspace, goalId));
    if (goal.status !== "satisfied") continue;
    if (!goal.origin?.defect_behavior_id && !(goal.resolves || []).length) continue;
    try { enforceOutcomesReviewed(context, goal); }
    catch (error) {
      if (error.code !== "outcome_unreviewed") throw error;
      waiting.push({ goal_id: goalId, reason: "outcome_unreviewed", outcomes: error.details?.outcomes || [] });
      continue;
    }
    const tx = new GoalTx(context, goalId);
    members.push({ goalId, list: beforeYouAccept(context.workspace, tx.goal, tx.graph, tx.events) });
  }
  return { members, waiting };
}

// governs: B-8f479642
function deploymentEvidencePlan(context, release) {
  return release.goal_ids.flatMap((goalId) => {
    // Its own operation: under an explicit --operation-id the same id on the evidence
    // write would make the release.deployed write read as already applied.
    const explicit = context.explicitOperationId;
    const tx = new GoalTx(explicit && explicit !== true ? { ...context, explicitOperationId: `${explicit}:deployment:${goalId}` } : context, goalId);
    const nodes = tx.graph.nodes;
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    const present = nodes.some((node) => node.attributes?.kind === "deployment"
      && node.attributes?.verdict === "pass" && currentEvidence(node, nodeMap, tx.graph.edges)
      && subjectHasCurrentPass(nodeMap.get(node.attributes.subject_id), nodes, nodeMap, tx.graph.edges));
    return present ? [] : [{ goalId, tx }];
  });
}

/**
 * Each goal proved its own criteria against its own branch. Nothing has since
 * asserted that two of them hold side by side on one baseline, and a release is
 * exactly the moment that stops being hypothetical — so a grouping of more than
 * one goal records what was exercised together before it is called deployable.
 * Every release needs a full run, including a single-goal release.
 */
// governs: B-0136909c, B-399112e4
function requireCompositionEvidence(context, release) {
  const entries = release.composition_evidence || [];
  // The latest observation is the current state of belief, so a claim can be
  // retracted by recording a later one — the same way `evidence inadmissible`
  // withdraws an evidence node. Taking "any passing entry" instead would let a
  // superseded pass keep satisfying the gate forever.
  const current = entries.at(-1);
  if (!current || current.verdict !== "pass" || current.full_run?.verdict !== "pass"
    || current.full_run.source !== "gdd" || !current.counts || !Array.isArray(current.gates)) {
    fail("composition_unverified", current
      ? `${release.id}'s most recent composition observation is a ${current.verdict}; the grouping is not deployable until one passes`
      : `${release.id} groups ${release.goal_ids.length} goals that were verified separately; record what was exercised together with 'release verify'`,
    { release_id: release.id, goal_ids: release.goal_ids });
  }
  // Saving the verification record, landing the release and marking it ready
  // all commit controller records after the run; none of them changes what
  // was tested. Only a later commit touching a path outside .gdd/, or a
  // history that cannot show there is none, makes the run stale.
  const head = currentHead(context.workspace);
  if (current.full_run.commit !== head) {
    const moved = nonRecordCommitSince(context, current.full_run.commit, head);
    if (moved) {
      fail("full_run_wrong_commit", moved.path
        ? `The release full run is not at HEAD; ${moved.commit} changed ${moved.path} after it. Merge main and land every member first, then run release verify and release ready with only controller records committed between them`
        : "The release full run is not at HEAD and the commits since it cannot be shown to change only controller records; merge main and land every member first, then run release verify and release ready with only controller records committed between them",
      { release_id: release.id, full_run_commit: current.full_run.commit, head, ...moved });
    }
  }
  /**
   * A composition claim is about one baseline. Fingerprinting it over the
   * grouped goals and where each one's stream stood is the same mechanism
   * `evidence record` uses on a node's attributes: when the subject moves, the
   * digest stops matching and the claim stops counting, with nothing having to
   * remember to invalidate it. A stale claim satisfying the gate would be worse
   * than no claim, because it reads as proof.
   */
  const now = compositionFingerprint(context, release);
  if (current.fingerprint !== now.fingerprint) {
    fail("composition_stale", `${release.id} was verified against a different baseline; verify the composition again`, {
      release_id: release.id, verified_at: current.recorded_at, changed_since: now.moved(current.baseline),
    });
  }
}

/**
 * beforeGates runs after the suite and before the process gates, so a write
 * the gates should see (a planned restatement) lands once the clean-HEAD run
 * is done; the later checks tolerate only goal bookkeeping in the tree.
 */
// governs: B-8d4fc5be, B-4062f738, B-a8eeb99f, B-7cd683c7, B-0136909c, B-bc95f54c
function releaseFullRun(context, beforeGates = () => {}, { parent = null, reused = null, preAcquiredSuiteLock = null, lockEnteredMs = null } = {}) {
  const head = currentHead(context.workspace);
  if (!head || repositoryRevision(context.workspace).dirty) fail("full_run_unreadable", "Release verification requires a clean integration HEAD");
  // Every composition run records the input snapshot and native observation a later
  // narrowed re-run authenticates against; only the narrowed run reads a parent.
  const run = reused
    ? { record: reused, passed: true }
    : runAllTests(context.workspace, context.processRoot, { now: context.now, dryRun: context.dryRun, command: "release verify",
      narrowable: true, ...(parent ? { previous: parent, rerunFailed: true } : {}),
      ...(preAcquiredSuiteLock ? { preAcquiredSuiteLock, lockEnteredMs } : {}) });
  if (context.dryRun) return { preview: run.record };
  if (run.record.commit !== head || currentHead(context.workspace) !== head || repositoryRevision(context.workspace, true).dirty) {
    fail("full_run_wrong_commit", "The integration HEAD or working tree changed during verification");
  }
  const counts = { pass: 0, fail: 0, skip: 0, todo: 0, available: !run.record.groups.some(group => group.results === "exit") };
  const failing_names = [];
  const instances = run.record.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances))
    .filter(instance => instance.kind === "test");
  for (const instance of instances) {
    counts[instance.outcome] += 1;
    if (instance.outcome === "fail") failing_names.push(instance.title);
  }
  const narrowed = parent ? narrowedComposition(run.record, counts, parent.id) : null;
  const prepared = beforeGates();
  const gates = releaseProcessGates(context);
  if (currentHead(context.workspace) !== head || repositoryRevision(context.workspace, true).dirty) fail("full_run_wrong_commit", "The integration HEAD or working tree changed during the process gates");
  const reused_from = reused
    ? { run_id: reused.id, kind: "all", commit: head, started_at: reused.started_at }
    : null;
  return { source: { source: "gdd", id_or_url: run.record.id, commit: head,
    verdict: run.passed && !run.record.unconfigured.length && gates.every(gate => gate.verdict === "pass") ? "pass" : "fail" }, record: run.record, counts, failing_names, gates, prepared,
    ...(narrowed ? { narrowed } : {}),
    ...(reused_from ? { reused_from } : {}) };
}

/**
 * What a narrowed re-run executed, and what it carried forward from its parent.
 * The fresh native reports name every test this run actually executed, so the
 * difference from the merged counts is exactly what came from the parent run.
 */
// governs: B-8d4fc5be, B-7cd683c7, B-b16a6272
function narrowedComposition(record, counts, parent_run) {
  const fresh = { pass: 0, fail: 0, skip: 0, todo: 0 };
  const reran = new Set();
  const BASIS_ORDER = { "unchanged-inputs": 1, "closed-local-imports": 2, "test-file-only": 3 };
  let widestBasis = null;
  for (const invocation of record.groups.flatMap(group => group.invocations)) {
    // A reused invocation carries its parent's own fresh report; nothing in it ran here.
    if (invocation.reused_from) continue;
    if (invocation.native_fresh) {
      for (const test of nativeExecuted(invocation.native_fresh)) {
        reran.add(test.name);
        fresh[test.outcome] += 1;
      }
    } else if (invocation.node_fresh) {
      if (invocation.narrowing_basis && (!widestBasis || BASIS_ORDER[invocation.narrowing_basis] > BASIS_ORDER[widestBasis])) {
        widestBasis = invocation.narrowing_basis;
      }
      for (const fileEntry of invocation.node_fresh.files) {
        for (const outcome of Object.keys(fresh)) fresh[outcome] += fileEntry.outcomes[outcome];
        if (fileEntry.executed_names.length) {
          for (const name of fileEntry.executed_names) reran.add(name);
        } else {
          reran.add(fileEntry.file);
        }
      }
    }
  }
  return {
    parent_run,
    ...(widestBasis ? { narrowing_basis: widestBasis } : {}),
    reran: [...reran].sort(),
    carried_forward: Object.fromEntries(Object.keys(fresh).map(outcome => [outcome, counts[outcome] - fresh[outcome]])),
  };
}

/**
 * A narrowed re-run may only narrow against this release's own newest composition
 * run, and only when that run is a controller-produced failure whose stored record
 * still reads as the entry recorded it.
 */
// governs: B-8d4fc5be, B-7cd683c7
function authenticatedCompositionParent(context, release) {
  const entry = release.composition_evidence?.at(-1) ?? null;
  if (!entry || entry.full_run?.source !== "gdd" || entry.verdict !== "fail") {
    fail("composition_not_failed", "--rerun-failed narrows the newest composition run, which must be a controller-produced failure",
      { release_id: release.id, ...(entry ? { source: entry.full_run?.source ?? null, verdict: entry.verdict } : {}) });
  }
  const observed = readTestRun(context.workspace, context.processRoot, entry.full_run.id_or_url);
  if (observed.status !== "available") {
    fail("full_run_unreadable", "the parent composition run cannot be read: " + (observed.reason ?? observed.status), { run_id: entry.full_run.id_or_url });
  }
  if (observed.record.commit !== entry.full_run.commit) {
    fail("full_run_unreadable", "the parent composition run was recorded on a commit the entry does not name",
      { run_id: entry.full_run.id_or_url, recorded: entry.full_run.commit, read: observed.record.commit });
  }
  const counts = { pass: 0, fail: 0, skip: 0, todo: 0 };
  for (const instance of observed.record.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances))) {
    if (instance.kind === "test") counts[instance.outcome] += 1;
  }
  if (Object.keys(counts).some(outcome => counts[outcome] !== entry.counts?.[outcome])) {
    fail("full_run_unreadable", "the parent composition run no longer counts what the entry recorded",
      { run_id: entry.full_run.id_or_url, recorded: entry.counts ?? null, read: counts });
  }
  if (entry.narrowed) {
    const derived = narrowedComposition(observed.record, counts, entry.narrowed.parent_run);
    if (fingerprint(derived) !== fingerprint(entry.narrowed)) {
      fail("full_run_unreadable", "the parent composition entry narrowed summary disagrees with its run record",
        { run_id: entry.full_run.id_or_url, recorded: entry.narrowed, derived });
    }
  }
  if (observed.record.dirty !== false) {
    fail("full_run_unreadable", "the parent composition run was recorded on a dirty checkout", { run_id: observed.record.id });
  }
  if (observed.record.groups.some(group => group.invocations.some(inv => inv.node_fresh?.complete === false))) {
    fail("test_rerun_stale", "failed-name retry requires complete authenticated observations; the parent run is incomplete",
      { run_id: observed.record.id, reason: "observation_incomplete" });
  }
  authenticateCompositionChain(context, observed.record);
  return observed.record;
}

// governs: B-8d4fc5be
function releaseProcessGates(context) {
  const gates = [];
  if (repoKind(context.workspace).kind !== "process_source") return [];
  const checks = [
    ["surfaces check", [join(context.processRoot, "gdd.mjs"), "--workspace", context.workspace, "surfaces", "check", "--json"]],
    ["validate.mjs --ci", [join(context.processRoot, "validators", "validate.mjs"), "--process-root", context.processRoot, "--workspace", context.workspace, "--ci", "--all", "--allow-empty"]],
  ];
  for (const [name, args] of checks) {
    const result = runBriefGate(process.execPath, args, context.workspace);
    gates.push({ name, verdict: result.status === 0 && !result.unavailable ? "pass" : "fail", detail: result.unavailable || result.stdout });
  }
  return gates;
}

/** Find a close observation in HEAD's history, rather than trusting a branch name. */

// governs: B-8d4fc5be, B-5d9ebcff
function isGddBookkeepingPath(filePath) {
  const clean = cleanRepoPath(filePath);
  return clean === ".gdd" || clean.startsWith(".gdd/");
}

// governs: B-8d4fc5be, B-ddb71166, B-5d9ebcff
function releaseFailureTestMatcher(context) {
  const testPaths = readTestPaths(context.workspace);
  if (testPaths.error) fail("test_paths_invalid", testPaths.error, { path: ".gdd/test-paths.json" });
  const anchorMatcher = testPathMatcher(testPaths.patterns);
  const configuredPatterns = (readTestsConfig(context.workspace, context.processRoot).entries || []).map((entry) => entry.pattern);
  return (filePath) => {
    const clean = cleanRepoPath(filePath);
    if (!clean) return false;
    return anchorMatcher(clean) || configuredPatterns.some((pattern) => pathMatches(pattern, clean));
  };
}

// governs: B-8d4fc5be, B-5d9ebcff
function classifyReleaseFailure(context, satisfiedMembers, failure, index, isTestPath, behaviorCache) {
  const failingBehaviors = [...new Set(failure.source?.verifies || [])];
  const appliesToPatterns = [];
  for (const behaviorId of failingBehaviors) {
    if (!behaviorCache.has(behaviorId)) {
      const behaviorPath = paths.behavior(context.workspace, behaviorId);
      behaviorCache.set(behaviorId, existsSync(behaviorPath) ? (readBehavior(context.workspace, behaviorId).applies_to || []) : []);
    }
    appliesToPatterns.push(...behaviorCache.get(behaviorId));
  }
  const sourcePath = failure.source?.path ? cleanRepoPath(failure.source.path) : null;
  const prodEditors = [];
  const testEditors = [];
  const behaviorOnly = [];
  for (const member of satisfiedMembers) {
    const changed = (member.changedPaths || []).map(cleanRepoPath).filter(Boolean);
    const editedProd = appliesToPatterns.length > 0 && changed.some((changedPath) =>
      !isGddBookkeepingPath(changedPath) && !isTestPath(changedPath)
      && appliesToPatterns.some((pattern) => pathMatches(pattern, changedPath)));
    if (editedProd) {
      prodEditors.push(member);
      continue;
    }
    const editedTest = sourcePath !== null && changed.includes(sourcePath);
    if (editedTest) {
      testEditors.push(member);
      continue;
    }
    if (failingBehaviors.some((id) => member.behaviors.includes(id))) {
      behaviorOnly.push(member);
    }
  }
  if (!prodEditors.length && !testEditors.length && !behaviorOnly.length) {
    return { kind: "unrouted_or_gate", failure, index, failingBehaviors, prodEditors, testEditors, behaviorOnly, reachedSatisfied: [] };
  }
  if (prodEditors.length >= 2) {
    return {
      kind: "repair",
      failure,
      index,
      failingBehaviors,
      prodEditors,
      testEditors,
      behaviorOnly,
      reachedSatisfied: [...prodEditors, ...testEditors, ...behaviorOnly],
    };
  }
  if (prodEditors.length === 1) {
    return {
      kind: "single_owner",
      owner: prodEditors[0],
      failure,
      index,
      failingBehaviors,
      prodEditors,
      testEditors,
      behaviorOnly,
      reachedSatisfied: [...prodEditors, ...testEditors, ...behaviorOnly],
    };
  }
  if (testEditors.length >= 1) {
    return {
      kind: "single_owner",
      owner: testEditors.at(-1),
      failure,
      index,
      failingBehaviors,
      prodEditors,
      testEditors,
      behaviorOnly,
      reachedSatisfied: [...testEditors, ...behaviorOnly],
    };
  }
  return {
    kind: "single_owner",
    owner: behaviorOnly.at(-1),
    failure,
    index,
    failingBehaviors,
    prodEditors,
    testEditors,
    behaviorOnly,
    reachedSatisfied: [...behaviorOnly],
  };
}

// governs: B-8d4fc5be, B-5d9ebcff
function recordReleaseMemberFinding(context, release, full, goalId, failure, index) {
  const tx = new GoalTx({
    ...context,
    explicitOperationId: null,
    intent: `${context.intent} finding ${full.source.id_or_url} ${index}`,
    retainGoalWriteLocks: true,
  }, goalId);
  const node = tx.addNode("finding", `Release test failed: ${failure.title}`, {
    status: "pending",
    attributes: {
      classification: "verification_failure",
      blocking: true,
      owner: "coder",
      summary: `Release test failed: ${failure.title}`,
      release_id: release.id,
      full_run: full.source,
      affected_node_ids: [],
      blocking_claim: controllerBlockingClaim(context, "release verify: a test failing in the release suite blocks its goal", true),
    },
  });
  tx.blockGoal();
  tx.commit("finding.recorded", { node_id: node.id, classification: "verification_failure", blocking: true, release_id: release.id });
  return { goal_id: goalId, node_id: node.id, owner: "coder" };
}

// governs: B-8d4fc5be, B-b42083b5, B-5d9ebcff
function createReleaseRepairGoal(context, release, full, overlappingMembers, repairItems, txScope) {
  const overlappingGoalIds = overlappingMembers.map((member) => member.goalId);
  const repairBehaviors = [...new Set(repairItems.flatMap((item) => item.failingBehaviors))].sort();
  const repairTests = [...new Set(repairItems.map((item) => item.failure.title))].sort();
  const repairHash = createHash("sha256").update(`${release.id}:${full.source.id_or_url}`).digest("hex").slice(0, 6);
  const repairSlug = `release-repair-${full.source.commit.slice(0, 8)}-${repairHash}`;
  const repairGoalId = mintUnusedId("GOAL", "goal", context, repairSlug, listGoals(context.workspace));
  if (existsSync(paths.goal(context.workspace, repairGoalId))) {
    fail("duplicate_goal", `goal already exists: ${repairGoalId}`, { goal_id: repairGoalId });
  }
  const now = context.now;
  const riskRank = { lightweight: 0, medium: 1, high: 2 };
  const riskLevels = ["lightweight", "medium", "high"];
  const maxRiskIdx = overlappingMembers.reduce((max, member) => Math.max(max, riskRank[member.goal.risk?.level] ?? 0), 0);
  const repairRisk = { level: riskLevels[maxRiskIdx], triggers: [] };
  const repairOutcomes = [...new Set(overlappingMembers.flatMap((member) => (Array.isArray(member.goal.outcomes) ? member.goal.outcomes : [])))].sort();
  const outcomeDeclaration = repairOutcomes.length
    ? { outcomes: repairOutcomes }
    : { technical: { reason: "Resolve multi-goal integration regression between satisfied release members" } };
  const repairScopeIn = [...new Set(overlappingMembers.flatMap((member) => (member.changedPaths || []).map(cleanRepoPath).filter(Boolean)))].sort();
  const repairTitle = `Release repair for ${release.id} (${full.source.id_or_url})`;
  const repairOutcome = `Resolve shared production-code release verification failures on ${release.id} (${full.source.id_or_url})`;
  const scStatement = `gdd release verify --release ${release.id} passes with all failing integration tests/behaviors from ${full.source.id_or_url} resolved`;
  const workTitle = `Repair release integration failure ${full.source.id_or_url}`;
  const findingSummary = `Release verification ${full.source.id_or_url} failed across overlapping goals ${overlappingGoalIds.join(", ")}: ${repairTests.join("; ")}${repairBehaviors.length ? ` (behaviors: ${repairBehaviors.join(", ")})` : ""}`;
  const repairGoal = {
    schema_version: "1.0",
    id: repairGoalId,
    title: repairTitle,
    outcome: repairOutcome,
    success: [{ id: "SC-0001", statement: scStatement }],
    constraints: [],
    scope: { in: repairScopeIn, out: [] },
    risk: repairRisk,
    authority: {
      autonomous_repairs: true,
      scope_change: "human",
      preauthorized_actions: [],
    },
    base_commit: full.source.commit,
    status: "active",
    branch: `goal/${repairGoalId.toLowerCase()}`,
    integration_branch: release.branch || `release/${release.id.toLowerCase()}`,
    created_at: now,
    updated_at: now,
    origin: {
      release_repair: {
        release_id: release.id,
        run_id: full.source.id_or_url,
        commit: full.source.commit,
        overlapping_goal_ids: overlappingGoalIds,
      },
    },
    certification_required: true,
    test_registry_required: true,
    input_forms_none: "Bounded release integration defect repair driven by failing controller verification tests",
    ...outcomeDeclaration,
  };
  const nextSequences = Object.fromEntries(SEQUENCE_PREFIXES.map((prefix) => [prefix, 1]));
  nextSequences.SC = 2;
  nextSequences.WORK = 2;
  nextSequences.FIND = 2;
  const repairGraph = {
    schema_version: "1.0",
    goal_id: repairGoalId,
    nodes: [
      { id: repairGoalId, type: "goal", title: repairTitle, status: "active", attributes: { outcome: repairOutcome }, created_at: now, updated_at: now },
      { id: "SC-0001", type: "success_criterion", title: scStatement, status: "pending", attributes: { statement: scStatement }, created_at: now, updated_at: now },
      {
        id: "WORK-0001",
        type: "work_item",
        title: workTitle,
        status: "ready",
        attributes: {
          kind: "defect",
          provenance: "defect",
          priority: 1,
          capability: "implement",
          retry_count: 0,
          retry_limit: 3,
          full_run: full.source,
          overlapping_goal_ids: overlappingGoalIds,
          ...(repairBehaviors.length ? { failing_behaviors: repairBehaviors } : {}),
          ...(repairTests.length ? { failing_tests: repairTests } : {}),
        },
        created_at: now,
        updated_at: now,
      },
      {
        id: "FIND-0001",
        type: "finding",
        title: findingSummary,
        status: "pending",
        attributes: {
          classification: "verification_failure",
          blocking: true,
          owner: "coder",
          summary: findingSummary,
          release_id: release.id,
          full_run: full.source,
          affected_node_ids: [],
          overlapping_goal_ids: overlappingGoalIds,
          ...(repairBehaviors.length ? { failing_behaviors: repairBehaviors } : {}),
          ...(repairTests.length ? { failing_tests: repairTests } : {}),
          blocking_claim: controllerBlockingClaim(context, "release verify: shared production-code failures in the release suite block the repair goal", true),
        },
        created_at: now,
        updated_at: now,
      },
    ],
    edges: [
      { source: "SC-0001", target: repairGoalId, relation: "derived_from", created_at: now },
      { source: "WORK-0001", target: "SC-0001", relation: "satisfies", created_at: now },
    ],
    next_sequences: nextSequences,
  };
  const goalErrors = validateAgainst(context.processRoot, "goal.schema.json", repairGoal, "goal.json");
  const graphErrors = validateAgainst(context.processRoot, "graph.schema.json", repairGraph, "graph.json");
  if (goalErrors.length || graphErrors.length) {
    fail("schema_violation", "the release repair goal would not conform to the schemas", { errors: [...goalErrors, ...graphErrors] });
  }
  const events = [
    {
      schema_version: "1.0",
      id: "EVT-000001",
      goal_id: repairGoalId,
      type: "goal.created",
      timestamp: now,
      actor: context.actor,
      operation_id: operationIdFor({ ...context, explicitOperationId: null, intent: `${context.intent} repair create ${repairGoalId}` }, repairGoalId),
      payload: {
        title: repairTitle,
        branch: repairGoal.branch,
        risk: repairRisk,
        outcomes_set: repairOutcomes.length ? { outcomes: repairOutcomes } : { technical: outcomeDeclaration.technical.reason },
        release_repair: repairGoal.origin.release_repair,
      },
    },
    {
      schema_version: "1.0",
      id: "EVT-000002",
      goal_id: repairGoalId,
      type: "work.added",
      timestamp: now,
      actor: context.actor,
      operation_id: operationIdFor({ ...context, explicitOperationId: null, intent: `${context.intent} repair work ${repairGoalId}` }, { goal_id: repairGoalId, node_id: "WORK-0001" }),
      payload: { node_id: "WORK-0001", title: workTitle, kind: "defect" },
    },
    {
      schema_version: "1.0",
      id: "EVT-000003",
      goal_id: repairGoalId,
      type: "finding.recorded",
      timestamp: now,
      actor: context.actor,
      operation_id: operationIdFor({ ...context, explicitOperationId: null, intent: `${context.intent} repair finding ${repairGoalId}` }, { goal_id: repairGoalId, node_id: "FIND-0001" }),
      payload: { node_id: "FIND-0001", classification: "verification_failure", blocking: true, release_id: release.id },
    },
  ];
  for (const event of events) {
    const eventErrors = validateAgainst(context.processRoot, "event.schema.json", event, "event");
    if (eventErrors.length) fail("schema_violation", "the release repair event would not conform to the schema", { errors: eventErrors });
  }
  const sourceWrites = outcomeSourceWrites(context, repairGoalId, repairGoal.outcomes || []);
  const enrollmentWrites = goalSessionWrites(context, repairGoalId);
  if (!context.dryRun) {
    const goalRoot = paths.goalRoot(context.workspace, repairGoalId);
    txScope.trackCreated(goalRoot, { dir: true });
    txScope.trackCreated(paths.goal(context.workspace, repairGoalId));
    txScope.trackCreated(paths.graph(context.workspace, repairGoalId));
    txScope.trackCreated(paths.goalDocument(context.workspace, repairGoalId));
    txScope.trackCreated(paths.goalEvents(context.workspace, repairGoalId));
    for (const entry of sourceWrites.entries) txScope.trackTarget(entry.path);
    for (const item of enrollmentWrites) txScope.trackTarget(item.path);
    mkdirSync(goalRoot, { recursive: true });
    writeGoalSnapshot(context.workspace, repairGoalId, repairGoal, repairGraph);
    writeTextAtomic(paths.goalEvents(context.workspace, repairGoalId), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
    for (const entry of sourceWrites.entries) writeTextAtomic(entry.path, entry.text);
    for (const item of enrollmentWrites) writeTextAtomic(item.path, item.text);
  }
  release.goal_ids = [...release.goal_ids, repairGoalId];
  release.order = [
    ...(release.order || []),
    ...overlappingGoalIds.map((memberId) => ({
      goal: repairGoalId,
      after: memberId,
      recorded_by: context.actor,
      recorded_at: now,
    })),
  ].sort((left, right) => left.goal.localeCompare(right.goal) || left.after.localeCompare(right.after));
  return {
    goal_id: repairGoalId,
    title: repairTitle,
    branch: repairGoal.branch,
    integration_branch: repairGoal.integration_branch,
    overlapping_goal_ids: overlappingGoalIds,
    failing_behaviors: repairBehaviors,
    failing_tests: repairTests,
    work_node_id: "WORK-0001",
    finding_node_id: "FIND-0001",
  };
}

/**
 * Automatically resolve active behavior defects filed via `routeReleaseFailures`
 * (`defect.release_run`) once a fresh passing `release verify` full run executes
 * (or reuses/carries) every recorded failing test as a valid, complete, bound
 * `outcome: "pass"` observation verifying that behavior. Manual, human-amended,
 * skipped, or missing tests remain open.
 */
// governs: B-8d4fc5be
function resolveDisprovedReleaseDefects(context, full, txScope) {
  const passedByBehavior = releasePassedTestsByBehavior(full.record);
  const passedKeysByBehavior = new Map(
    [...passedByBehavior.entries()].map(([behaviorId, entries]) => [
      behaviorId,
      new Set(entries.map((entry) => releaseTestIdentityKey(entry))),
    ]),
  );
  const resolved = [];
  const records = [...readableBehaviors(context.workspace).records]
    .sort((left, right) => left.id.localeCompare(right.id));
  for (const record of records) {
    if (record.status !== "active" || !record.defect || typeof record.defect !== "object" || Array.isArray(record.defect)) continue;
    if (!("release_run" in record.defect)) continue;
    const schemaErrors = validateAgainst(context.processRoot, "behavior.schema.json", record, "behavior.json")
      .filter((error) => error.startsWith("behavior.json.defect.release_run"));
    if (schemaErrors.length) {
      fail("schema_violation", `${record.id} carries malformed defect.release_run provenance`, {
        behavior_id: record.id,
        errors: schemaErrors,
      });
    }
    const releaseRun = record.defect.release_run;
    if (releaseRun.run_id === full.source.id_or_url) continue;
    const passedKeys = passedKeysByBehavior.get(record.id);
    if (!passedKeys || !passedKeys.size) continue;
    if (!releaseRun.failing_tests.every((entry) => passedKeys.has(releaseTestIdentityKey(entry)))) continue;

    txScope.trackTarget(paths.behavior(context.workspace, record.id));
    for (const goalId of goalsAffectedByBehavior(context.workspace, record.id).goals) {
      txScope.trackTarget(paths.goalDocument(context.workspace, goalId));
    }
    for (const source of carryingSourcesOrRefuse(context, record.id)) {
      txScope.trackTarget(paths.goal(context.workspace, source.goal_id));
      txScope.trackTarget(paths.graph(context.workspace, source.goal_id));
      txScope.trackTarget(paths.goalDocument(context.workspace, source.goal_id));
      txScope.trackTarget(paths.goalEvents(context.workspace, source.goal_id));
      for (const item of goalSessionWrites(context, source.goal_id)) txScope.trackTarget(item.path);
    }

    commands["behavior amend"]({
      ...context,
      explicitOperationId: null,
      intent: `${context.intent} resolve-defect ${record.id} ${full.source.id_or_url}`,
      flags: new Map([["behavior", [record.id]], ["resolves-defect", [true]]]),
    });
    resolved.push({
      behavior_id: record.id,
      filed_by_run: releaseRun.run_id,
      filed_by_release: releaseRun.release_id,
      resolved_by_run: full.source.id_or_url,
      failing_tests: releaseRun.failing_tests,
    });
  }
  return resolved;
}

// governs: B-8d4fc5be, B-5d9ebcff
function routeReleaseFailures(context, release, full, members, failed, txScope) {
  if (full.source.verdict === "pass") {
    for (const finding of release.findings || []) if (finding.status === "pending") {
      finding.status = "resolved";
      finding.resolved_by_run = full.source.id_or_url;
    }
    const defects_resolved = resolveDisprovedReleaseDefects(context, full, txScope);
    return {
      reopened: [],
      defects_filed: [],
      defects_unfiled: [],
      defects_resolved,
      unrouted: [],
      attribution_notes: [],
      repair_goal: null,
      findings: [],
    };
  }
  const isTestPath = releaseFailureTestMatcher(context);
  const landingOrder = releaseLandingOrder(release).order;
  const memberById = new Map(members.map((member) => [member.goalId, member]));
  const orderedMembers = landingOrder.map((id) => memberById.get(id)).filter(Boolean);
  const satisfiedMembers = orderedMembers.filter((member) => member.goal.status === "satisfied");
  const failures = releaseTestFailures(context, full);
  const failedTestsByBehavior = releaseFailedTestsByBehavior(full.record);
  const behaviorCache = new Map();
  const classified = failures.map((failure, index) =>
    classifyReleaseFailure(context, satisfiedMembers, failure, index, isTestPath, behaviorCache));

  const case2Items = classified.filter((item) => item.kind === "repair");
  const overlappingIdSet = new Set(case2Items.flatMap((item) => item.prodEditors.map((member) => member.goalId)));
  const overlappingMembers = landingOrder.filter((id) => overlappingIdSet.has(id)).map((id) => memberById.get(id));

  const repairItems = [];
  const routeBItems = [];
  const routeAItems = [];
  for (const item of classified) {
    if (item.kind === "unrouted_or_gate") routeAItems.push(item);
    else if (item.kind === "repair" || (item.kind === "single_owner" && overlappingIdSet.has(item.owner.goalId))) {
      repairItems.push(item);
    } else {
      routeBItems.push(item);
    }
  }

  // Orthogonal accepted-member defect filing across Cases 1-5: file once per failing behavior.
  const defects_filed = [];
  const defects_unfiled = [];
  const unrouted = [];
  for (const behavior of failed) {
    const patterns = behaviorCache.get(behavior) || [];
    const reachedProd = patterns.length > 0 && satisfiedMembers.some((member) =>
      (member.changedPaths || []).map(cleanRepoPath).filter(Boolean).some((changedPath) =>
        !isGddBookkeepingPath(changedPath) && !isTestPath(changedPath)
        && patterns.some((pattern) => pathMatches(pattern, changedPath))));
    const reachedTest = classified.some((item) => item.testEditors.length > 0 && item.failingBehaviors.includes(behavior));
    const reachedAny = orderedMembers.some((member) => member.behaviors.includes(behavior)) || reachedProd || reachedTest;
    if (!reachedAny) unrouted.push(behavior);
    const acceptedMembers = orderedMembers
      .filter((member) => member.goal.status === "accepted" && member.behaviors.includes(behavior))
      .map((member) => member.goalId);
    if (acceptedMembers.length) {
      const report = `Release full run ${full.source.id_or_url} failed at ${full.source.commit}; behavior ${behavior}; accepted members: ${acceptedMembers.join(", ")}`;
      const failingTests = failedTestsByBehavior.get(behavior) || [];
      const internalReleaseRunDefect = failingTests.length
        ? {
          release_id: release.id,
          run_id: full.source.id_or_url,
          commit: full.source.commit,
          failing_tests: failingTests,
        }
        : null;
      try {
        commands["behavior report-defect"]({
          ...context,
          flags: new Map([["behavior", [behavior]], ["report", [report]]]),
          ...(internalReleaseRunDefect ? { internalReleaseRunDefect } : {}),
        });
        defects_filed.push({ behavior_id: behavior, goal_ids: acceptedMembers });
      } catch (error) {
        if (!(error instanceof ControllerError)) throw error;
        if (error.code === "already_reported") {
          defects_filed.push({ behavior_id: behavior, already_reported: true, goal_ids: acceptedMembers });
        } else if (["no_such_behavior", "behavior_retired"].includes(error.code)) {
          defects_unfiled.push({ behavior_id: behavior, code: error.code });
        } else throw error;
      }
    }
  }

  // Route A: unrouted / accepted-only / process-gate / unconfigured person-owned release findings.
  const releaseFindings = [];
  for (const item of routeAItems) {
    const finding = { run_id: full.source.id_or_url, commit: full.source.commit, title: item.failure.title, owner: "person", blocking: true, status: "pending" };
    release.findings = [...(release.findings || []), finding];
    releaseFindings.push(finding);
  }

  // Route B: single-owner reopenings (at most ONE defect work item per distinct owner per run).
  const routeBByOwner = new Map();
  for (const item of routeBItems) {
    const ownerId = item.owner.goalId;
    if (!routeBByOwner.has(ownerId)) routeBByOwner.set(ownerId, []);
    routeBByOwner.get(ownerId).push(item);
  }
  const reopened = [];
  const memberFindings = [];
  for (const ownerId of landingOrder) {
    const ownerItems = routeBByOwner.get(ownerId);
    if (!ownerItems) continue;
    const ownerBehaviors = [...new Set(ownerItems.flatMap((item) => item.failingBehaviors))];
    const workResult = addWorkItem({
      ...context,
      explicitOperationId: null,
      intent: `${context.intent} reopen ${ownerId} ${full.source.id_or_url}`,
      retainGoalWriteLocks: true,
    }, ownerId, {
      title: `Repair release full-run failure ${full.source.id_or_url}`,
      kind: "defect",
      provenance: "defect",
      priority: 1,
      capability: "implement",
      retryLimit: 3,
      extra: { full_run: full.source, failing_behaviors: ownerBehaviors },
    });
    reopened.push({ goal_id: ownerId, node_id: workResult.event.payload.node_id, behaviors: ownerBehaviors });
    for (const item of ownerItems) {
      memberFindings.push(recordReleaseMemberFinding(context, release, full, ownerId, item.failure, item.index));
    }
  }

  // Route C: consolidate all overlapping multi-member production-code failures into one repair goal.
  const repair_goal = overlappingMembers.length >= 2
    ? createReleaseRepairGoal(context, release, full, overlappingMembers, repairItems, txScope)
    : null;

  // Attribution notes for every non-reopened reached satisfied member.
  const reopenedSet = new Set(reopened.map((item) => item.goal_id));
  const noteMap = new Map();
  const addAttributionNote = (goalId, ownerGoalId, reason, behaviors, tests) => {
    if (reopenedSet.has(goalId)) return;
    const key = `${goalId}\0${ownerGoalId}\0${reason}`;
    if (!noteMap.has(key)) {
      noteMap.set(key, {
        goal_id: goalId,
        owner_goal_id: ownerGoalId,
        reason,
        failing_behaviors: new Set(),
        failing_tests: new Set(),
      });
    }
    const entry = noteMap.get(key);
    for (const id of behaviors) entry.failing_behaviors.add(id);
    for (const title of tests) entry.failing_tests.add(title);
  };
  for (const item of routeBItems) {
    for (const member of item.reachedSatisfied) {
      if (member.goalId === item.owner.goalId) continue;
      addAttributionNote(member.goalId, item.owner.goalId, "single_owner_routed", item.failingBehaviors, [item.failure.title]);
    }
  }
  if (repair_goal) {
    for (const item of repairItems) {
      for (const member of item.reachedSatisfied) {
        addAttributionNote(member.goalId, repair_goal.goal_id, "consolidated_into_release_repair", item.failingBehaviors, [item.failure.title]);
      }
    }
  }
  const attribution_notes = [...noteMap.values()]
    .map((entry) => ({
      goal_id: entry.goal_id,
      owner_goal_id: entry.owner_goal_id,
      reason: entry.reason,
      failing_behaviors: [...entry.failing_behaviors].sort(),
      failing_tests: [...entry.failing_tests].sort(),
    }))
    .sort((left, right) => left.goal_id.localeCompare(right.goal_id) || left.owner_goal_id.localeCompare(right.owner_goal_id) || left.reason.localeCompare(right.reason));

  return {
    reopened,
    defects_filed,
    defects_unfiled,
    defects_resolved: [],
    unrouted,
    attribution_notes,
    repair_goal,
    findings: [...memberFindings, ...releaseFindings],
  };
}

/**
 * A discovered test file no tests.json pattern owns fails the full run on its
 * own, so it is named as a cause beside any failing tests, never folded into
 * the unattributed fallback.
 */
// governs: B-8d4fc5be, B-9604b53d
function releaseTestFailures(context, full) {
  const failures = full.record.groups.flatMap(group => group.invocations.flatMap(invocation => {
    const failed = invocation.instances.filter(instance => instance.kind === "test" && instance.outcome === "fail");
    if (!failed.length && invocation.verdict !== "pass") return [{ title: "Test invocation failed without a failing test identity", source: null }];
    return failed.map(instance => ({ title: instance.title,
      source: invocation.report_validity === "valid" && invocation.completion === "complete" && instance.binding.status === "bound" ? instance.binding.source : null }));
  }));
  for (const gate of full.gates.filter(gate => gate.verdict === "fail")) failures.push({ title: gate.name, source: null });
  const unconfigured = full.record.unconfigured || [];
  if (unconfigured.length) {
    const shown = unconfigured.slice(0, 10);
    const record = posixRelative(context.workspace, paths.testRun(context.workspace, full.record.id));
    failures.push({ title: `Unconfigured test files fail the full run: ${unconfigured.length === 1 ? "1 discovered test file matches" : `${unconfigured.length} discovered test files match`} no configured .gdd/tests.json pattern: `
      + shown.join(", ") + (unconfigured.length > shown.length ? `, and ${unconfigured.length - shown.length} more` : "") + `; the run record ${record} lists them all`, source: null });
  }
  if (!failures.length) failures.push({ title: "Full test run failed without attributable test results", source: null });
  return failures;
}

/** Member repair, release-repair creation, catalog defects and the composition observation commit together. */

// governs: B-8d4fc5be, B-5d9ebcff
function releaseVerificationTransaction(context, release, failed, action) {
  const beforeMap = new Map();
  const createdDirs = new Set();
  const trackTarget = (path) => {
    if (beforeMap.has(path)) return;
    try { beforeMap.set(path, readBytesIfPresent(path)); }
    catch (error) { fail("unreadable_state", `Release verification cannot retain ${path} for rollback`, { path, reason: error.message }); }
  };
  const trackCreated = (path, { dir = false } = {}) => {
    if (dir) {
      if (!existsSync(path)) createdDirs.add(path);
      return;
    }
    trackTarget(path);
  };
  if (context.dryRun) return action({ trackTarget, trackCreated });
  const targets = new Set([paths.release(context.workspace, release.id),
    ...release.goal_ids.flatMap(goal => [paths.goal(context.workspace, goal), paths.graph(context.workspace, goal),
      paths.goalDocument(context.workspace, goal), paths.goalEvents(context.workspace, goal),
      ...goalSessionWrites(context, goal).map(item => item.path)]),
    ...failed.map(id => paths.behavior(context.workspace, id))]);
  // A catalog defect rewrites projections of goals preserving that behavior.
  for (const id of failed) for (const goal of goalsAffectedByBehavior(context.workspace, id).goals) targets.add(paths.goalDocument(context.workspace, goal));
  for (const target of targets) trackTarget(target);
  try { return action({ trackTarget, trackCreated }); }
  catch (error) {
    const unrestored = [];
    for (const [path, bytes] of beforeMap) {
      try { restoreBytes(path, bytes); }
      catch (restoreError) { unrestored.push({ path, error: restoreError.message }); }
    }
    for (const dir of [...createdDirs].reverse()) {
      try { rmSync(dir, { recursive: true, force: true }); }
      catch (restoreError) { unrestored.push({ path: dir, error: restoreError.message }); }
    }
    if (unrestored.length) fail("rollback_incomplete", "Release verification could not restore all writes", { unrestored, write_error: error.message });
    throw error;
  }
}

// governs: B-0136909c, B-8d4fc5be, B-b54ca945, B-07eb8570, B-9d84f494, B-a8eeb99f, B-19be614b, B-b16a6272, B-bc95f54c, B-5d9ebcff, B-c8117655
define("release verify", (context) => {
  context = { ...context, intent: context.intent + ` integration ${currentHead(context.workspace)}` };
  for (const flag of ["full-run", "ci-run", "ci-commit", "ci-verdict", "verdict", "path"]) {
    if (context.flags.has(flag)) fail("invalid_value", "release verify runs test all itself; supplied results and partial scopes are not accepted", { flag });
  }
  testJobs();
  const releaseId = resolveRelease(context, required(context.flags, "release"));
  const path = paths.release(context.workspace, releaseId);
  if (!existsSync(path)) fail("unknown_release", `no such release: ${releaseId}`, { release_id: releaseId });
  const release = readJson(path);
  if (["deployed", "cancelled", "joined"].includes(release.status)) {
    fail("illegal_transition", `${releaseId} is ${release.status}; a composition claim about it can no longer change anything`, { release_id: releaseId, status: release.status });
  }
  // Landing refreshes do not change the retained verification operation.
  const streams = release.goal_ids.map(goal => loadEvents(paths.goalEvents(context.workspace, goal)).events
    .filter(event => event.type !== "release.landing_invalidated"));
  const priorId = operationIdFor(context, stable(Object.fromEntries(release.goal_ids.map((goal, i) => [goal, streams[i].at(-2)?.id || "EVT-000000"]))));
  if (release.composition_evidence?.at(-1)?.full_run?.commit === currentHead(context.workspace)
    && streams.every(events => context.explicitOperationId
    ? events.some(event => event.type === "release.verified" && event.operation_id === context.explicitOperationId)
    : events.at(-1)?.type === "release.verified" && events.at(-1)?.operation_id === priorId)) {
    const landedAt = release.landed_at;
    refreshReleaseLanding(context, release, release.composition_evidence.at(-1).full_run.commit);
    if (landedAt && !release.landed_at) {
      return commitRelease({ ...context, explicitOperationId: null, intent: `${context.intent} refresh landing` },
        release, "release.landing_invalidated", { release_id: releaseId }, [`-obsolete landing on ${releaseId}`]);
    }
    return { ok: true, command: "release.verified", release_id: releaseId,
      operation_id: context.explicitOperationId || priorId, applied: false, replayed: true, changes: [] };
  }
  required(context.flags, "summary");
  const preflight = collectPreflight(context, { releaseId, mode: "close" });
  if (preflight.blockers.length) {
    const [primary] = preflight.blockers;
    const details = {
      ...(primary.details || {}),
      preflight_blockers: preflight.blockers,
      ...(preflight.warnings.length ? { preflight_warnings: preflight.warnings } : {}),
    };
    if (primary.gate === "dirty") fail("full_run_unreadable", primary.message, details);
    fail(primary.code, primary.message, details);
  }
  const planned = preflight.planned_restatements || [];
  const rerunFailed = bool(context.flags, "rerun-failed");
  const parent = rerunFailed ? authenticatedCompositionParent(context, release) : null;
  const preVerifyEntries = !rerunFailed ? (readTestsConfig(context.workspace, context.processRoot).pre_verify ?? []) : [];
  if (context.dryRun) {
    const head = currentHead(context.workspace);
    const reuse = !rerunFailed ? discoverReusableSameHeadRun(context, head) : null;
    const full = releaseFullRun(context, () => applyReleaseRestatements({
      ...context,
      explicitOperationId: null,
      intent: `${context.intent} restate`,
    }, release, planned), { parent });
    return {
      ok: true, command: "release verify", dry_run: true, applied: false,
      ...(!rerunFailed ? {
        pre_verify_plan: preVerifyEntries,
        reused_run: reuse.eligible
          ? { eligible: true, run_id: reuse.record.id, commit: head }
          : { eligible: false, reason: reuse.reason },
      } : {}),
      tests: full.preview,
      ...(parent ? { narrowed_preview: buildNarrowedPreview(full.preview, parent.id) } : {}),
      restated: planned.map(({ statement, ...item }) => item),
    };
  }
  const beforeHead = currentHead(context.workspace);
  let outerLock = null;
  let lockEnteredMs = null;
  if (preVerifyEntries.length) {
    lockEnteredMs = Date.now();
    outerLock = acquireSuiteLock({
      workspace: context.workspace,
      command: "release verify",
      onWait: reportSuiteWait,
    });
  }
  try {
    if (preVerifyEntries.length) {
      const fast = runPreVerifyChecks(context.workspace, preVerifyEntries, { suiteLock: outerLock });
      if (!fast.ok) {
        fail(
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
      }
      if (currentHead(context.workspace) !== beforeHead || repositoryRevision(context.workspace, true).dirty) {
        fail("full_run_wrong_commit", "The integration HEAD or working tree changed during pre_verify", {
          release_id: releaseId,
          before_head: beforeHead,
          head: currentHead(context.workspace),
        });
      }
    }
    const reuse = !rerunFailed ? discoverReusableSameHeadRun(context, beforeHead) : null;
    const full = releaseFullRun(context, () => applyReleaseRestatements({
      ...context,
      explicitOperationId: null,
      intent: `${context.intent} restate`,
    }, release, planned), {
      parent,
      reused: reuse?.eligible ? reuse.record : null,
      preAcquiredSuiteLock: outerLock,
      lockEnteredMs,
    });
    const restated = full.prepared;
    for (const goalId of release.goal_ids) lockGoalWrite(context, goalId);
    const members = mergedReleaseMembers(context, release);
    recheckGroupedGoals(context, release, "release verify");
    const observed = compositionFingerprint(context, release);
    const entry = {
      summary: String(required(context.flags, "summary")),
      verdict: full.source.verdict,
      full_run: full.source,
      counts: full.counts,
      failing_names: full.failing_names,
      gates: full.gates,
      ...(full.narrowed ? { narrowed: full.narrowed } : {}),
      ...(full.reused_from ? { reused_from: full.reused_from } : {}),
      references: many(context.flags, "reference"),
      baseline: observed.baseline,
      fingerprint: observed.fingerprint,
      recorded_by: context.actor,
      recorded_at: context.now,
    };
    release.composition_evidence = [...(release.composition_evidence || []), entry];
    refreshReleaseLanding(context, release, full.source.commit);
    // A batch is finished here and nowhere else: this passing run found every
    // member satisfied or accepted and landed, both rechecked above. Stored once;
    // a later run, passing or failing, does not change it.
    const completes = releaseKind(release) === "batch" && release.status === "planned" && full.source.verdict === "pass";
    if (completes) release.status = "complete";
    const errors = validateAgainst(context.processRoot, "release.schema.json", release, "release");
    if (errors.length) fail("schema_violation", "the release would not conform to the schema", { errors });
    const failed = full.source.verdict === "fail" ? releaseFailedBehaviors(full.record) : [];
    return releaseVerificationTransaction(context, release, failed, (txScope) => {
      const routing = routeReleaseFailures(context, release, full, members, failed, txScope);
      const revertedFromReady = releaseKind(release) === "release" && release.status === "ready"
        && (routing.reopened.length > 0 || Boolean(routing.repair_goal));
      if (revertedFromReady) {
        release.status = "planned";
        delete release.landed_at;
      }
      const reopenedPlanned = full.source.verdict === "fail"
        ? planReleaseRestatements(context, release, { goalIds: release.goal_ids, refuseUnrestatable: false })
        : [];
      const reopenedRestated = reopenedPlanned.length
        ? applyReleaseRestatements({ ...context, explicitOperationId: null, intent: `${context.intent} restate reopened` }, release, reopenedPlanned)
        : [];
      const allRestated = [...restated, ...reopenedRestated];
      const errors = validateAgainst(context.processRoot, "release.schema.json", release, "release");
      if (errors.length) fail("schema_violation", "the release would not conform to the schema", { errors });
      if (!context.dryRun) {
        const after = compositionFingerprint(context, release);
        entry.baseline = after.baseline;
        entry.fingerprint = after.fingerprint;
      }
      return { ...commitRelease(context, release, "release.verified", { release_id: releaseId, ...(completes ? { status: "complete" } : revertedFromReady ? { status: "planned" } : {}), summary: entry.summary, full_run: full.source, counts: full.counts, failing_names: full.failing_names, gates: full.gates, ...(full.reused_from ? { reused_from: full.reused_from } : {}), ...routing },
        [`+composition evidence on ${releaseId}`, ...(completes ? [`~batch ${releaseId} planned -> complete`] : []), ...(revertedFromReady ? [`~release ${releaseId} ready -> planned`] : []), ...(routing.repair_goal ? [`+goal ${routing.repair_goal.goal_id} release repair`] : []), ...routing.defects_resolved.map(item => `~behavior ${item.behavior_id} defect resolved by ${full.source.id_or_url}`), ...allRestated.map(item => `~${item.goal_id} ${item.constraint_id} restated`)]), ...routing, restated: allRestated };
    });
  } finally {
    outerLock?.release();
  }
});

// governs: B-0136909c, B-8d4fc5be, B-4593c851, B-b54ca945, B-77f56d7e
define("release ready", (context) => {
  const { releaseId, release, fromStatus } = validateReleaseTransition(context, "ready");
  prepareReleaseForShip(context, release, "ready");
  return finishReleaseTransition(context, release, releaseId, fromStatus, "ready", "release.ready", {
    release_id: releaseId, status: "ready",
  });
});

// governs: B-8d4fc5be, B-0136909c, B-f959e8e7, B-474faa28, B-70f2f880, B-77f56d7e, B-0acebc93, B-6ea99994
define("release deploy", (context) => {
  const { releaseId, release, fromStatus } = validateReleaseTransition(context, "deployed");
  prepareReleaseForShip(context, release, "deploy");
  const deployment = deploymentEvidencePlan(context, release);
  const payload = { release_id: releaseId, status: "deployed", approved_by: humanApproval(context, "deploying a release") };
  if (deployment.length) {
    // The refusal names the flags that clear it (B-f959e8e7): an agent
    // following the release skill must not have to read this source to learn
    // that deploy records the deployment pass itself.
    if (!bool(context.flags, "record-deployment")) {
      const goalIds = deployment.map((item) => item.goalId);
      fail("deployment_evidence_missing", `${releaseId} has goals without deployment evidence (${goalIds.join(", ")}); `
        + `deploy with --record-deployment --reference <deploy run, log, or artifact> to record a deployment pass on each, `
        + `or record deployment evidence on each first`, {
        release_id: releaseId, goal_ids: goalIds, required_flags: ["--record-deployment", "--reference"],
      });
    }
    const reference = one(context.flags, "reference");
    if (!reference || reference === true || !String(reference).trim()) {
      fail("missing_argument", "--record-deployment requires --reference <deploy run, log, or artifact>: the deployment pass it records cites it", {
        flag: "--reference", required_flags: ["--record-deployment", "--reference"],
      });
    }
    payload.deployment_reference = String(reference).trim();
  }
  readAutonomy(context.workspace);
  for (const item of deployment) {
    const subject = item.tx.node(item.tx.graph.nodes.find((node) => node.type === "goal")?.id);
    const evidence = item.tx.addNode("evidence", `deployment pass for ${subject.id}`, {
      status: "verified",
      attributes: { kind: "deployment", verdict: "pass", subject_id: subject.id,
        fingerprint: fingerprint(subject.attributes || {}), summary: `Release ${releaseId} deployed`,
        references: [payload.deployment_reference], admissible: true },
    });
    item.tx.addEdge(evidence.id, subject.id, "verifies");
    item.tx.commit("evidence.recorded", { node_id: evidence.id, subject_id: subject.id, kind: "deployment", verdict: "pass" });
  }
  // Defect-fix members are accepted by the deploy itself: their lists are read
  // before the release writes anything, so each is the one in force at deploy.
  const defectFix = !context.dryRun ? defectFixAcceptancePlan(context, release) : null;
  const result = finishReleaseTransition(context, release, releaseId, fromStatus, "deployed", "release.deployed", payload);
  if (defectFix) {
    const accepted = [];
    // Each member is its own operation: a finding an earlier member resolved on
    // this one heads its stream, and under the shared deploy intent it would read
    // as this member's acceptance already applied (FIND-0009, FIND-0010).
    for (const member of defectFix.members) {
      const own = memberOperation(context, member.goalId);
      const tx = new GoalTx(own, member.goalId);
      requireApplied(commitAcceptance(own, tx, { approver: payload.approved_by, reviewed: member.list.digest, marks: [], reviewList: member.list, basis: `release ${releaseId} deployed` }), member.goalId);
      accepted.push({ goal_id: member.goalId, digest: member.list.digest, before_you_accept: member.list });
    }
    result.defect_fix_accepted = accepted;
    result.defect_fix_waiting = defectFix.waiting;
  }
  return result;
});

// governs: B-4593c851, B-70f2f880, B-77f56d7e
define("release cancel", (context) => {
  const { releaseId, release, fromStatus } = validateReleaseTransition(context, "cancelled");
  return finishReleaseTransition(context, release, releaseId, fromStatus, "cancelled", "release.cancelled", {
    release_id: releaseId, status: "cancelled",
  });
});

/** A release has no stream of its own; each member goal records the event. */

// governs: B-327fe2e7, B-70f2f880
function commitRelease(context, release, eventType, payload, changes, extraRecords = []) {
  for (const goalId of release.goal_ids) {
    if (!existsSync(paths.goal(context.workspace, goalId))) {
      fail("unknown_goal", `no such goal: ${goalId}`, { goal_id: goalId, release_id: release.id });
    }
  }
  const streams = release.goal_ids.map((goalId) => ({
    goalId,
    eventsPath: paths.goalEvents(context.workspace, goalId),
    events: loadEvents(paths.goalEvents(context.workspace, goalId)).events,
  }));
  const at = (stream, offset) => stream.events.at(offset)?.id || "EVT-000000";
  const operationId = operationIdFor(context, stable(Object.fromEntries(streams.map((stream) => [stream.goalId, at(stream, -1)]))));
  const priorId = operationIdFor(context, stable(Object.fromEntries(streams.map((stream) => [stream.goalId, at(stream, -2)]))));
  if (streams.every((stream) => stream.events.at(-1)?.operation_id === priorId)) {
    return { ok: true, command: eventType, release_id: release.id, operation_id: priorId, applied: false, replayed: true, changes: [] };
  }
  const written = [];
  for (const { goalId, eventsPath, events } of streams) {
    if (events.some((event) => event.operation_id === operationId)) continue;
    const event = {
      schema_version: "1.0", id: nextEventId(events), goal_id: goalId, type: eventType,
      timestamp: context.now, actor: context.actor, operation_id: operationId, payload,
    };
    const errors = validateAgainst(context.processRoot, "event.schema.json", event, "event");
    if (errors.length) fail("schema_violation", "the event would not conform to the schema", { errors });
    written.push({ eventsPath, event });
  }
  if (!written.length) {
    return { ok: true, command: eventType, release_id: release.id, operation_id: operationId, applied: false, replayed: true, changes: [] };
  }
  if (context.dryRun) {
    return { ok: true, command: eventType, release_id: release.id, operation_id: operationId, applied: false, dry_run: true, changes, release };
  }
  mkdirSync(paths.releasesRoot(context.workspace), { recursive: true });
  const records = [
    { path: paths.release(context.workspace, release.id), text: JSON.stringify(release, null, 2) + "\n" },
    ...extraRecords,
    ...releaseCreationRecords(context, release, eventType),
    ...written.map(item => ({ path: item.eventsPath,
      text: readFileSync(item.eventsPath, "utf8") + JSON.stringify(item.event) + "\n" })),
    ...(payload.purged_test_runs || []).flatMap(id => {
      const shared = sharedTestRunPath(context.workspace, id);
      const items = ["json", "log"].map(extension => ({
        path: join(paths.testRuns(context.workspace), `${id}.${extension}`), text: null,
      }));
      if (shared && !items.some(item => item.path === shared)) items.push({ path: shared, text: null });
      return items;
    }),
  ].map(item => {
    try { return { ...item, before: readBytesIfPresent(item.path) }; }
    catch (error) { fail("unreadable_state", `release transaction cannot retain ${item.path} for rollback: ${error.message}`, { path: item.path }); }
  });
  writeAllOrNone({ records, paths: records.map(item => item.path),
    write: item => item.text === null ? rmSync(item.path, { force: true }) : writeTextAtomic(item.path, item.text),
    restore: item => restoreBytes(item.path, item.before) });
  return { ok: true, command: eventType, release_id: release.id, operation_id: operationId, applied: true, changes, release };
}

/* behaviors --------------------------------------------------------------- */

/**
 * A behavior states what the application does, in the present tense, as an
 * accomplished fact. Every one of these commands therefore records something
 * that is *already true* — capture after the code lands, amend when the
 * sentence was wrong, retire once the code no longer does it. Nothing here
 * describes an intention: changing what the application does is a goal, and
 * the catalog follows the code rather than leading it. That is the whole
 * reason there is no window in which a behavior asserts something untrue.
 *
 * See controller/behavior-policy.md.
 */
