// Process designer: Rodney Willis
// Pure release, batch, landing, composition, and restatement helpers.
import { spawnSync } from "node:child_process";
import {
  GIT_OBJECT_ID, goalNeedsLanding, landingWorktrees, listGoals, listReleases, pathsChangedBetween, preservationWordingIssues, validateGoal, validateLandingBranches,
} from "./audit.mjs";
import {
  existsSync, fail, fingerprint, idPattern, loadEvents, paths, posixRelative, readJson, stable,
} from "./core.mjs";
import { gitProcessEnv, runGit } from "./refstore.mjs";
import { sourceChangePaths } from "./staleness.mjs";

/**
 * A pickaxe needle that fits in one argv argument. Linux refuses any single argument over
 * 128 KiB (MAX_ARG_STRLEN) with E2BIG, and a closing observation can be larger than that.
 * A long text is searched by its leading bytes instead: every commit that adds the text adds
 * that prefix too, so the search only widens. Callers confirm the whole text in the stored
 * file, so a wider search admits no false positive.
 */
// governs: B-626c4f8f
export const PICKAXE_NEEDLE_MAX_BYTES = 16 * 1024;

// governs: B-626c4f8f
export function pickaxeNeedle(text) {
  if (Buffer.byteLength(text, "utf8") <= PICKAXE_NEEDLE_MAX_BYTES) return text;
  let end = PICKAXE_NEEDLE_MAX_BYTES;
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > PICKAXE_NEEDLE_MAX_BYTES) end -= 1;
  // Never end on half of a surrogate pair: the needle must be a substring of the text's own bytes.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** Prove the exact completion observation is committed on the integration line. */

// governs: B-f3c7556c, B-0565c26a, B-626c4f8f
export function verifyLanding(context, { branch, integration, witnessPath, witness, codeCommit = null }) {
  validateLandingBranches(branch, integration);
  // A release branch may not exist yet, and then is honestly unmerged; main must exist.
  if (integration === "main") requireMainBranch(context);
  const git = (...args) => spawnSync("git", ["-C", context.workspace, ...args], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: Infinity });
  const target = `refs/heads/${integration}`;
  const ref = git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  // The pickaxe narrows the history to commits that change the witness's leading bytes; the
  // stored file must then hold the whole witness. A commit that rewrote a line sharing those
  // bytes into the witness leaves their count unchanged, so the integration tip is read last.
  const stores = rev => { const stored = git("show", `${rev}:${witnessPath}`); return stored.status === 0 && stored.stdout.includes(witness); };
  const history = witness && git("log", target, "--format=%H", "-S", pickaxeNeedle(witness), "--", witnessPath);
  const observed = Boolean(witness) && (history?.status === 0 && history.stdout.trim().split(/\s+/).filter(Boolean).some(stores) || stores(target));
  if (!observed || codeCommit && (!/^[0-9a-f]{40,64}$/.test(codeCommit) || git("merge-base", "--is-ancestor", codeCommit, target).status !== 0)
    || ref.status === 0 && git("merge-base", "--is-ancestor", ref.stdout.trim(), target).status !== 0) {
    fail("branch_not_merged", `${branch} is not proven merged into ${integration}`, { branch, integration_branch: integration });
  }
  if (ref.status === 0) fail("branch_present", `delete merged branch ${branch}`, { branch });
  if (ref.status !== 1) fail("git_state_unreadable", `cannot inspect branch ${branch}`);
  const trees = landingWorktrees(context.workspace).filter(tree => tree.branch === `refs/heads/${branch}`);
  if (trees.length) fail("worktree_present", `remove the worktree for ${branch}`, { branch, worktrees: trees.map(tree => tree.path) });
}

// governs: B-1244bc09, B-19be614b
export const RELEASE_STORED_STATUSES = { release: ["planned", "ready", "deployed", "cancelled"], batch: ["planned", "complete", "joined", "cancelled"] };

/**
 * A release record's kind: `release` or `batch`, and a record with no kind is
 * a release, never a batch. Any other value refuses naming the file and the
 * value rather than being read as either kind.
 */
// governs: B-1244bc09, B-19be614b
export function releaseKind(release) {
  if (!Object.hasOwn(release, "kind")) return "release";
  if (!Object.hasOwn(RELEASE_STORED_STATUSES, release.kind)) {
    fail("unreadable_state", `.gdd/releases/${release.id}.json has a kind this controller does not write: ${JSON.stringify(release.kind)}`,
      { release_id: release.id, path: `.gdd/releases/${release.id}.json`, kind: release.kind });
  }
  return release.kind;
}

/**
 * A release's lifecycle status, from its own record: the stored status, except
 * that a planned release whose latest composition evidence passed is
 * `verified`. A stored status outside the set its kind holds refuses rather
 * than being read as one of them.
 */
// governs: B-1244bc09
export function releaseLifecycleStatus(release) {
  const kind = releaseKind(release);
  if (!RELEASE_STORED_STATUSES[kind].includes(release.status)) {
    fail("unreadable_state", `${release.id} has a status this controller does not write for a ${kind}: ${JSON.stringify(release.status)}`, { release_id: release.id, kind, status: release.status });
  }
  return release.status === "planned" && release.composition_evidence?.at(-1)?.verdict === "pass" ? "verified" : release.status;
}

/** One `releases` row: identity, derived status, members, their status rollup, and the latest suite verdict or null. */

/**
 * Each grouped goal's release, whatever that release's status, so a deployed
 * or cancelled release is still named, except a joined batch, whose goals the
 * release it joined names. A goal grouped more than once is named by its most
 * recently created release, ties broken by identifier.
 */
// governs: B-64917d8c, B-5155e31c
export function goalReleases(workspace) {
  const releases = listReleases(workspace).map(id => readJson(paths.release(workspace, id)))
    .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)) || left.id.localeCompare(right.id));
  const held = new Map();
  // A joined batch's goals moved to the release it names, so that release names them.
  for (const release of releases) if (release.status !== "joined") for (const goalId of release.goal_ids) held.set(goalId, release.id);
  return held;
}

/** Every release with its derived lifecycle status; in-flight by default, deployed and cancelled with --history. */

// governs: B-0565c26a, B-b54ca945, B-9d84f494
export function requireMemberLanding(context, release) {
  const missing = release.goal_ids.filter(id => goalNeedsLanding(context.workspace, readJson(paths.goal(context.workspace, id))));
  if (missing.length) fail("member_not_landed", "every release member must land first", { goal_ids: missing });
}

// governs: B-930548bf
export function mergeGit(cwd, ...args) {
  return spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: Infinity });
}

/** Release members in landing order: an order edge's `after` goal first, ties broken by `goal_ids` position. */

// governs: B-a32f2439
export function releaseLandingOrder(release) {
  const after = new Map(release.goal_ids.map(id => [id, (release.order || []).filter(edge => edge.goal === id && release.goal_ids.includes(edge.after)).map(edge => edge.after)]));
  const order = [];
  while (order.length < release.goal_ids.length) {
    const next = release.goal_ids.find(id => !order.includes(id) && after.get(id).every(dependency => order.includes(dependency)));
    if (!next) fail("release_order_cycle", `${release.id}'s order edges form a cycle`, { release_id: release.id });
    order.push(next);
  }
  return { order, after };
}

/**
 * The shortest path from `start` back to `target` over a release's order
 * edges (goal -> after: "goal starts only after `after`"), walked breadth
 * first with neighbours in `goal_ids` order so the answer is deterministic.
 * Null when `target` is unreachable.
 */
// governs: B-0771809e
export function releaseOrderPath(release, start, target) {
  const position = new Map(release.goal_ids.map((id, index) => [id, index]));
  const afterOf = (goal) => (release.order || []).filter((edge) => edge.goal === goal).map((edge) => edge.after)
    .sort((left, right) => (position.get(left) ?? Infinity) - (position.get(right) ?? Infinity));
  const previous = new Map([[start, null]]);
  const queue = [start];
  while (queue.length) {
    const at = queue.shift();
    if (at === target) {
      const path = [];
      for (let step = at; step !== null; step = previous.get(step)) path.unshift(step);
      return path;
    }
    for (const next of afterOf(at)) {
      if (previous.has(next)) continue;
      previous.set(next, at);
      queue.push(next);
    }
  }
  return null;
}

/**
 * Grouping never confirms a grouped goal's own completion -- `release create`
 * and `release add-goal` refuse only an abandoned one, so a release can hold
 * goals still in flight -- and a goal's status can move after it joins a
 * release: invalidated, reopened, or blocked by a new finding. `release
 * verify`, `release ready`, and `release deploy` each re-run every grouped
 * goal's own completion audit at that moment, so a composition claim, a ready
 * release, and a deploy all describe goals that pass now rather than a status
 * nobody has re-checked since the grouping was assembled.
 */
// governs: B-8d4fc5be
export function recheckGroupedGoals(context, release, command) {
  const stale = [];
  for (const goalId of release.goal_ids) {
    if (!existsSync(paths.goal(context.workspace, goalId))) {
      stale.push({ goal_id: goalId, reason: "no longer exists" });
      continue;
    }
    const goal = readJson(paths.goal(context.workspace, goalId));
    if (!["satisfied", "accepted"].includes(goal.status)) {
      stale.push({ goal_id: goalId, reason: `is ${goal.status}` });
      continue;
    }
    const audit = validateGoal(context.processRoot, context.workspace, goalId);
    if (!audit.passed) {
      stale.push({
        goal_id: goalId,
        reason: "no longer passes its completion audit",
        failing: audit.checks.filter((check) => check.applicable && !check.passed).map((check) => check.id),
      });
    }
  }
  if (stale.length) {
    fail("release_no_longer_satisfied", `${release.id} groups goals that are not satisfied or accepted with a passing completion audit; ${command} needs every grouped goal to be`, { release_id: release.id, command, stale });
  }
}

/**
 * The first commit after the verified full-run commit that changes a path
 * outside `.gdd/`, as `{ commit, path }`, or null when every commit from it to
 * HEAD changes controller records alone -- the records release verify, land,
 * ready and the goals themselves commit after verification. A merge counts
 * only paths it changes against every parent, since each side's own commits
 * are judged on their own. A full-run commit that is not a git object id or
 * not an ancestor of HEAD, or a history git cannot read, returns `{}`:
 * nothing proves the tested baseline is what HEAD holds.
 */
// governs: B-0136909c, B-399112e4
export function nonRecordCommitSince(context, from, head) {
  if (typeof from !== "string" || !GIT_OBJECT_ID.test(from) || !head) return {};
  if (!runGit(context.workspace, ["merge-base", "--is-ancestor", from, head]).ok) return {};
  const listed = runGit(context.workspace, ["rev-list", "--reverse", "--parents", `${from}..${head}`]);
  if (!listed.ok) return {};
  for (const line of listed.stdout.split("\n").filter(Boolean)) {
    const [commit, ...parents] = line.split(" ");
    if (!parents.length) return {};
    let changed = null;
    for (const parent of parents) {
      const paths = pathsChangedBetween(context.workspace, parent, commit);
      if (!paths) return {};
      changed = changed ? changed.filter((path) => paths.includes(path)) : paths;
    }
    const path = (changed || []).find((path) => path !== ".gdd" && !path.startsWith(".gdd/"));
    if (path) return { commit, path };
  }
  return null;
}

/**
 * Where each grouped goal's own stream stood, ignoring the release's own
 * entries: a release records its progress in every grouped goal, so counting
 * those would make a claim stale the instant `release ready` wrote one and no
 * release could ever deploy.
 */
// governs: B-0136909c
export function compositionFingerprint(context, release) {
  const baseline = {};
  for (const goalId of [...release.goal_ids].sort()) {
    if (!existsSync(paths.goalEvents(context.workspace, goalId))) {
      baseline[goalId] = "absent";
      continue;
    }
    const events = loadEvents(paths.goalEvents(context.workspace, goalId)).events
      .filter((event) => !String(event.type).startsWith("release."));
    baseline[goalId] = events.at(-1)?.id || "none";
  }
  return {
    baseline,
    fingerprint: fingerprint(baseline),
    moved: (previous = {}) => Object.entries(baseline)
      .filter(([goalId, at]) => previous[goalId] !== at)
      .map(([goalId, at]) => ({ goal_id: goalId, was: previous[goalId] ?? "unrecorded", now: at })),
  };
}

// governs: B-8d4fc5be, B-e5cfcea3, B-626c4f8f
export function mergedReleaseMembers(context, release) {
  return release.goal_ids.map(goalId => {
    const eventsPath = posixRelative(context.workspace, paths.goalEvents(context.workspace, goalId));
    const closed = loadEvents(paths.goalEvents(context.workspace, goalId)).events.findLast(event => event.type === "goal.satisfied");
    if (closed?.payload.head_commit != null && (typeof closed.payload.head_commit !== "string" || !/^[0-9a-f]{40,64}$/.test(closed.payload.head_commit))) {
      fail("member_not_merged", `${goalId} has an unreadable close-time code commit`, { goal_id: goalId });
    }
    if (closed?.payload.governing_behaviors !== undefined && (!Array.isArray(closed.payload.governing_behaviors)
      || closed.payload.governing_behaviors.some(id => typeof id !== "string" || !/^B-[0-9a-f]{8}$/.test(id)))) {
      fail("member_not_merged", `${goalId} has an unreadable close-time behavior list`, { goal_id: goalId });
    }
    // The pickaxe reads the committed bytes, so it misses a line a merge resolution rewrote
    // or a writer serialized differently. When it finds nothing, read every commit that
    // touched the log instead; the fingerprint check below decides either way.
    const searches = closed ? [
      ["log", "HEAD", "--reverse", "--format=%H", "-S", pickaxeNeedle(JSON.stringify(closed)), "--", eventsPath],
      ["log", "HEAD", "--reverse", "--full-history", "--format=%H", "--", eventsPath],
    ] : [];
    let commit = null;
    let behaviors = [];
    for (const search of searches) {
      if (commit) break;
      const history = spawnSync("git", ["-C", context.workspace, ...search], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: Infinity });
      if (history.status !== 0) continue;
      for (const sha of history.stdout.trim().split(/\s+/).filter(Boolean)) {
        const stored = spawnSync("git", ["-C", context.workspace, "show", `${sha}:${eventsPath}`], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: Infinity });
        if (stored.status !== 0) continue;
        let events;
        try { events = stored.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)); }
        catch { fail("member_not_merged", `Cannot read ${goalId}'s committed closing history`, { goal_id: goalId }); }
        if (!events.some(event => fingerprint(event) === fingerprint(closed))) continue;
        commit = sha;
        if (Array.isArray(closed.payload.governing_behaviors)) behaviors = closed.payload.governing_behaviors;
        else {
          const snapshot = spawnSync("git", ["-C", context.workspace, "show", `${sha}:${posixRelative(context.workspace, paths.goal(context.workspace, goalId))}`], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: Infinity });
          try { behaviors = JSON.parse(snapshot.stdout).governing_behaviors?.map(row => row.behavior_id) || []; }
          catch { fail("member_not_merged", `Cannot read ${goalId}'s close-time snapshot`, { goal_id: goalId }); }
        }
        break;
      }
    }
    const ancestor = commit && spawnSync("git", ["-C", context.workspace, "merge-base", "--is-ancestor", commit, "HEAD"], { env: gitProcessEnv() });
    const codeAncestor = closed?.payload.head_commit && spawnSync("git", ["-C", context.workspace, "merge-base", "--is-ancestor", closed.payload.head_commit, "HEAD"], { env: gitProcessEnv() });
    if (!ancestor || ancestor.status !== 0 || codeAncestor && codeAncestor.status !== 0) fail("member_not_merged", `${goalId}'s closing commit is not merged into HEAD`, { goal_id: goalId, commit, head_commit: closed?.payload.head_commit || null });
    const changedPaths = committedReleasePaths(context, commit, goalId);
    return { goalId, behaviors, changedPaths, goal: readJson(paths.goal(context.workspace, goalId)) };
  });
}

// governs: B-8d4fc5be, B-e5cfcea3
export function committedReleasePaths(context, commit, goalId) {
  const storedGraph = spawnSync("git", ["-C", context.workspace, "show", `${commit}:${posixRelative(context.workspace, paths.graph(context.workspace, goalId))}`], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: Infinity });
  let changedPaths;
  try { changedPaths = sourceChangePaths(JSON.parse(storedGraph.stdout)); }
  catch { fail("member_not_merged", `Cannot read ${goalId}'s committed source changes`, { goal_id: goalId }); }
  return changedPaths;
}

// governs: B-8d4fc5be, B-5d9ebcff
export function cleanRepoPath(filePath) {
  return String(filePath ?? "").normalize("NFC").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
}

// governs: B-8d4fc5be
export function releaseTestIdentityKey(entry) {
  return stable({
    path: cleanRepoPath(entry?.path),
    title: String(entry?.title ?? ""),
    context: Array.isArray(entry?.context) ? entry.context.map(String) : [],
  });
}

// governs: B-8d4fc5be
function resolvedInstanceContext(instance, byId) {
  if (Array.isArray(instance?.context) && instance.context.length) {
    return instance.context.map(String);
  }
  const derived = [];
  const visited = new Set([instance?.instance_id]);
  let parentId = instance?.parent_id ?? null;
  while (parentId !== null && parentId !== undefined && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    derived.unshift(String(parent.title ?? ""));
    parentId = parent.parent_id ?? null;
  }
  return derived;
}

// governs: B-8d4fc5be
function instanceCandidateRepoPaths(invocation, instance) {
  if (instance?.binding?.source?.path) {
    const clean = cleanRepoPath(instance.binding.source.path);
    return clean ? [clean] : [];
  }
  const files = (invocation?.files || []).map(cleanRepoPath).filter(Boolean);
  const locFile = typeof instance?.location?.file === "string"
    ? instance.location.file.replace(/\\/g, "/").replace(/^\.\//, "")
    : null;
  if (locFile && files.length) {
    const matched = files.filter((file) => locFile === file || locFile.endsWith(`/${file}`));
    if (matched.length) return matched;
  }
  return files;
}

// governs: B-8d4fc5be
function releaseBehaviorTestsByOutcome(record, outcome) {
  const byBehavior = new Map();
  if (record?.schema_version !== "2.0") return byBehavior;
  const disqualifiedKeys = new Set();
  const seenPerBehavior = new Map();
  for (const group of record.groups || []) {
    for (const invocation of group.invocations || []) {
      const invocationValid = invocation.report_validity === "valid" && invocation.completion === "complete";
      const instances = invocation.instances || [];
      const byId = new Map(instances.map((item) => [item.instance_id, item]));
      for (const instance of instances) {
        if (instance.kind !== "test") continue;
        const ctx = resolvedInstanceContext(instance, byId);
        const boundOk = invocationValid && instance.binding?.status === "bound";
        if (outcome === "pass" && (!boundOk || instance.outcome !== "pass")) {
          for (const candidatePath of instanceCandidateRepoPaths(invocation, instance)) {
            disqualifiedKeys.add(releaseTestIdentityKey({
              path: candidatePath,
              title: String(instance.title ?? ""),
              context: ctx,
            }));
          }
          continue;
        }
        if (!boundOk || instance.outcome !== outcome) continue;
        const path = cleanRepoPath(instance.binding.source?.path);
        if (!path) continue;
        const entry = {
          path,
          title: String(instance.title ?? ""),
          ...(ctx.length ? { context: ctx } : {}),
        };
        const key = releaseTestIdentityKey(entry);
        for (const behaviorId of instance.binding.source.verifies || []) {
          if (!byBehavior.has(behaviorId)) {
            byBehavior.set(behaviorId, []);
            seenPerBehavior.set(behaviorId, new Set());
          }
          const seen = seenPerBehavior.get(behaviorId);
          if (seen.has(key)) continue;
          seen.add(key);
          byBehavior.get(behaviorId).push(entry);
        }
      }
    }
  }
  for (const [behaviorId, list] of byBehavior) {
    const filtered = outcome === "pass" && disqualifiedKeys.size
      ? list.filter((entry) => !disqualifiedKeys.has(releaseTestIdentityKey(entry)))
      : list;
    if (!filtered.length) {
      byBehavior.delete(behaviorId);
      continue;
    }
    filtered.sort((a, b) =>
      a.path.localeCompare(b.path)
      || JSON.stringify(a.context ?? []).localeCompare(JSON.stringify(b.context ?? []))
      || a.title.localeCompare(b.title));
    byBehavior.set(behaviorId, filtered);
  }
  return byBehavior;
}

// governs: B-8d4fc5be
export function releaseFailedTestsByBehavior(record) {
  return releaseBehaviorTestsByOutcome(record, "fail");
}

// governs: B-8d4fc5be
export function releasePassedTestsByBehavior(record) {
  return releaseBehaviorTestsByOutcome(record, "pass");
}

// governs: B-8d4fc5be
export function releaseFailedBehaviors(record) {
  return [...releaseFailedTestsByBehavior(record).keys()];
}

/**
 * Goals and releases land on a local branch named main. Its absence is said
 * plainly, never reported as unreadable git.
 */
// governs: B-1456b9dd
export function requireMainBranch(context) {
  const ref = runGit(context.workspace, ["show-ref", "--verify", "--quiet", "refs/heads/main"]);
  if (!ref.ok && ref.status === 1) {
    fail("integration_branch_missing", "this repository has no local branch named main; releases and goals land on main", { integration_branch: "main" });
  }
  if (!ref.ok) fail("git_state_unreadable", "cannot inspect branch main");
}

/** Retain landing only while the newly tested baseline is merged and cleaned. */

// governs: B-0565c26a, B-b54ca945, B-07eb8570
export function refreshReleaseLanding(context, release, commit) {
  if (!release.landed_at) return;
  const branch = release.branch || `release/${release.id.toLowerCase()}`;
  validateLandingBranches(branch, "main");
  requireMainBranch(context);
  const ref = runGit(context.workspace, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (!ref.ok && ref.status !== 1) fail("git_state_unreadable", `cannot inspect branch ${branch}`);
  const merged = runGit(context.workspace, ["merge-base", "--is-ancestor", commit, "refs/heads/main"]);
  if (!merged.ok && merged.status !== 1) fail("git_state_unreadable", "cannot inspect release baseline ancestry");
  if (ref.ok || !merged.ok || landingWorktrees(context.workspace).some(tree => tree.branch === `refs/heads/${branch}`)) {
    delete release.landed_at;
  }
}

/**
 * Whether an amending goal is already settled (`satisfied` or `accepted`) and
 * landed in the current git checkout's `HEAD` ancestry (`git merge-base
 * --is-ancestor <head_commit> HEAD`). Fails closed on missing/unreadable goal
 * or journal files, parse errors, invalid or absent `head_commit`, non-terminal
 * or reopened status, or non-git workspaces.
 */
// governs: B-a8eeb99f, B-e4934d29
function isLandedMainAmender(workspace, amenderId, head) {
  if (!head || !GIT_OBJECT_ID.test(head)) return false;
  if (typeof amenderId !== "string" || !idPattern("GOAL").test(amenderId)) return false;
  const goalPath = paths.goal(workspace, amenderId);
  const eventsPath = paths.goalEvents(workspace, amenderId);
  if (!existsSync(goalPath) || !existsSync(eventsPath)) return false;
  let goal;
  let loaded;
  try {
    goal = readJson(goalPath);
    loaded = loadEvents(eventsPath);
  } catch {
    return false;
  }
  if (!["satisfied", "accepted"].includes(goal?.status)) return false;
  if (!loaded || loaded.errors.length > 0) return false;
  const satisfiedEvent = loaded.events.findLast((event) => event?.type === "goal.satisfied");
  const headCommit = satisfiedEvent?.payload?.head_commit;
  if (typeof headCommit !== "string" || !GIT_OBJECT_ID.test(headCommit)) return false;
  return runGit(workspace, ["merge-base", "--is-ancestor", headCommit, "HEAD"]).ok;
}

// governs: B-a8eeb99f, B-e4934d29
function latestRestatementAmender(issue) {
  if (!Object.hasOwn(issue, "last_amended")) {
    return issue.amended_by.length ? issue.amended_by.at(-1) : null;
  }
  const goalId = issue.last_amended?.goal_id;
  return typeof goalId === "string" && goalId ? goalId : null;
}

// governs: B-a8eeb99f, B-e4934d29
function resolveRestatementAmender(workspace, issue, releaseGoals, currentGitHead) {
  if (issue.kind !== "differs") return null;
  const amender = latestRestatementAmender(issue);
  if (!amender || amender === issue.goal_id) return null;
  if (releaseGoals?.has(amender)) return { amender, provenance: "release_member" };
  return isLandedMainAmender(workspace, amender, currentGitHead())
    ? { amender, provenance: "landed_main" }
    : null;
}

/**
 * The process gate validate.mjs --ci runs after the whole-suite run refuses a
 * preservation constraint quoting wording the catalog no longer states. That
 * is checked here first, before the run is spent. A mismatch whose behavior
 * another goal in the same release (`release_member`) or a `satisfied`/`accepted`
 * goal already landed in `HEAD` ancestry (`landed_main`) amended changes only
 * the quoted wording, not the promise (the behavior id), so it is planned for
 * restatement without --approved-by. Any other mismatch refuses before anything
 * is written.
 */
// governs: B-a8eeb99f, B-e4934d29
export function planGoalRestatements(context, goalIds, { release = null, refuseUnrestatable = true } = {}) {
  const restatable = [];
  const refused = [];
  // A goal directory whose snapshot is gone holds no constraint to compare;
  // commands naming it refuse unknown_goal on their own.
  const candidates = (goalIds || listGoals(context.workspace)).filter(goalId => existsSync(paths.goal(context.workspace, goalId)));
  const releaseGoals = release ? new Set(release.goal_ids || []) : null;
  let head;
  const currentGitHead = () => {
    if (head === undefined) {
      const rev = runGit(context.workspace, ["rev-parse", "--verify", "HEAD"]);
      head = rev.ok && GIT_OBJECT_ID.test(rev.stdout) ? rev.stdout : null;
    }
    return head;
  };
  for (const issue of preservationWordingIssues(context.workspace, candidates)) {
    const resolved = resolveRestatementAmender(context.workspace, issue, releaseGoals, currentGitHead);
    if (resolved) {
      restatable.push({ goal_id: issue.goal_id, constraint_id: issue.constraint_id, behavior_id: issue.behavior_id, amended_by: resolved.amender, provenance: resolved.provenance, statement: issue.statement });
    } else {
      refused.push({ goal_id: issue.goal_id, constraint_id: issue.constraint_id, behavior_id: issue.behavior_id, kind: issue.kind, ...(issue.status ? { status: issue.status } : {}) });
    }
  }
  if (refuseUnrestatable && refused.length) {
    if (release) {
      fail("constraint_wording_stale", "in-flight goals preserve behaviors whose quoted wording neither a release member nor a landed goal amended; restate them with goal amend before release verify runs the suite", { release_id: release.id, mismatches: refused });
    }
    fail("constraint_wording_stale", "in-flight goals preserve behaviors whose quoted wording no landed goal amended; restate them with goal amend", { ...(candidates.length === 1 ? { goal_id: candidates[0] } : {}), mismatches: refused });
  }
  return restatable;
}

// governs: B-a8eeb99f
export function planReleaseRestatements(context, release, { goalIds = null, refuseUnrestatable = true } = {}) {
  return planGoalRestatements(context, goalIds, { release, refuseUnrestatable });
}
