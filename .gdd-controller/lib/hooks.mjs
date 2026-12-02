// Process designer: Rodney Willis
// The git hooks `gdd hooks install` writes, and what they read from git to
// decide which goal branch a merge or a push of main carries. Each hook runs
// `gdd hooks run`, which runs `gdd close-check` at that branch's tip.
import { chmodSync, existsSync, readFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { fail, writeTextAtomic } from "./core.mjs";
import { runGit } from "./refstore.mjs";
import { shellQuote } from "./testruns.mjs";

/** The line every hook this controller writes carries, and the only proof a hook is ours to rewrite. */
// governs: B-7e7fed73
export const HOOK_MARKER = "# gdd-managed-hook";

/**
 * The hooks `gdd hooks install` writes, in the order it writes them.
 * `pre-commit` is there because git runs `pre-merge-commit` only from
 * `git merge`: a merge it refused, or one stopped on a conflict, is left in
 * progress and completed by `git commit`, which runs `pre-commit` instead.
 */
// governs: B-7e7fed73, B-bdd10489
export const MANAGED_HOOKS = Object.freeze(["pre-merge-commit", "pre-commit", "pre-push"]);

/**
 * The variables git exports to a hook that point a git call at the caller's
 * repository, index or object store. Cleared before close-check's own git
 * calls, so git inside a hook acts on the temporary worktree.
 */
// governs: B-a3849bce
export const INHERITED_GIT_VARIABLES = Object.freeze(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]);

// governs: B-b212459c
const ZERO_SHA = /^0+$/;

/**
 * Where `gdd hooks install` keeps a pre-push hook it did not write, such as
 * the one `git lfs install` writes, beside the pre-push hook that runs it.
 */
// governs: B-53b554bd
export const CHAINED_PRE_PUSH = "pre-push.chained";

/**
 * One hook's shell text. It runs the checkout's own controller when it has
 * one, otherwise the controller that installed it, and passes when neither
 * exists: a checkout without GDD has nothing to enforce. pre-push first runs
 * `CHAINED_PRE_PUSH` when it is executable, with git's arguments and ref
 * lines, and a failure there stops the push.
 */
// governs: B-7e7fed73, B-53b554bd
export function hookScript(name, installedController) {
  const chain = name === "pre-push" ? [
    'input=$(cat)',
    `chained="$(dirname "$0")/${CHAINED_PRE_PUSH}"`,
    'if [ -x "$chained" ]; then { [ -z "$input" ] || printf \'%s\\n\' "$input"; } | "$chained" "$@" || exit $?; fi',
  ] : [];
  return [
    "#!/bin/sh",
    `${HOOK_MARKER}: ${name}. Written by gdd hooks install; it rewrites this file and refuses to replace a hook it did not write.`,
    "root=$(git rev-parse --show-toplevel) || exit 1",
    ...chain,
    'controller="$root/.gdd-controller/gdd.mjs"',
    `[ -f "$controller" ] || controller=${shellQuote(installedController)}`,
    `[ -f "$controller" ] || { echo "gdd: no controller found; ${name} close-check skipped" >&2; exit 0; }`,
    name === "pre-push"
      ? `{ [ -z "$input" ] || printf '%s\\n' "$input"; } | exec node "$controller" --workspace "$root" hooks run --hook pre-push --remote "$1"`
      : `exec node "$controller" --workspace "$root" hooks run --hook ${name}`,
    "",
  ].join("\n");
}

/** The absolute hooks directory git runs hooks from, honouring core.hooksPath. */
// governs: B-7e7fed73
export function hooksDirectory(workspace) {
  const result = runGit(workspace, ["rev-parse", "--git-path", "hooks"]);
  if (!result.ok) fail("git_command_failed", `git rev-parse --git-path hooks failed: ${result.stderr.trim()}`, { workspace });
  return resolve(workspace, result.stdout);
}

/**
 * Writes the managed hooks. A pre-push hook without `HOOK_MARKER` is moved to
 * `CHAINED_PRE_PUSH`, which the new pre-push runs; one identical to the hook
 * already chained is simply replaced. A pre-merge-commit or pre-commit hook without the
 * marker, or a pre-push one when a different hook is already chained,
 * refuses `hook_exists` before anything is written, naming it.
 */
// governs: B-7e7fed73, B-53b554bd
export function installHooks(workspace, installedController) {
  const directory = hooksDirectory(workspace);
  const targets = MANAGED_HOOKS.map((name) => ({ name, path: resolve(directory, name) }));
  const chained = resolve(directory, CHAINED_PRE_PUSH);
  const foreign = targets.filter(({ path }) => existsSync(path) && !readFileSync(path, "utf8").includes(HOOK_MARKER));
  const refused = foreign.filter(({ name, path }) => name !== "pre-push" || (existsSync(chained) && readFileSync(chained, "utf8") !== readFileSync(path, "utf8")));
  if (refused.length) {
    fail("hook_exists", `a hook gdd did not write is already installed: ${refused.map((item) => item.path).join(", ")}. Remove or merge it by hand, then run gdd hooks install again`, {
      hooks: refused.map((item) => item.path),
    });
  }
  const prePush = foreign.find(({ name }) => name === "pre-push");
  if (prePush && !existsSync(chained)) renameSync(prePush.path, chained);
  for (const { name, path } of targets) {
    writeTextAtomic(path, hookScript(name, installedController));
    chmodSync(path, 0o755);
  }
  return targets.map((item) => item.path);
}

/**
 * The commits a merge in progress is merging. git has not yet written
 * MERGE_HEAD when it runs `pre-merge-commit`; it exports `GITHEAD_<sha>` for
 * each commit merged, so those come first, then any MERGE_HEAD lines.
 */
// governs: B-b212459c
export function mergeHeads(workspace, env = process.env) {
  const exported = Object.keys(env).map((name) => /^GITHEAD_([0-9a-f]{40,64})$/.exec(name)?.[1]).filter(Boolean);
  const located = runGit(workspace, ["rev-parse", "--git-path", "MERGE_HEAD"]);
  const path = located.ok ? resolve(workspace, located.stdout) : null;
  const written = path && existsSync(path)
    ? readFileSync(path, "utf8").split("\n").map((line) => line.trim()).filter((line) => /^[0-9a-f]{40,64}$/.test(line))
    : [];
  return [...new Set([...exported, ...written])];
}

/** The name of the checked-out branch, or null on a detached HEAD. */
// governs: B-b212459c
export function currentBranch(workspace) {
  const result = runGit(workspace, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.ok ? result.stdout : null;
}

/**
 * A branch reference as `goal/<id>` when it names a goal branch: bare, under
 * `refs/heads/`, or under a remote. Anything else is null.
 */
// governs: B-a3849bce, B-b212459c
export function goalBranchName(reference, remotes = []) {
  if (typeof reference !== "string") return null;
  let name = reference.trim();
  if (name.startsWith("refs/heads/")) name = name.slice("refs/heads/".length);
  else if (name.startsWith("refs/remotes/")) name = name.slice("refs/remotes/".length).split("/").slice(1).join("/");
  else {
    const remote = remotes.find((item) => name.startsWith(`${item}/`));
    if (remote) name = name.slice(remote.length + 1);
  }
  return /^goal\/[^\s]+$/.test(name) ? name : null;
}

/** The repository's remote names. */
// governs: B-b212459c
function remoteNames(workspace) {
  const result = runGit(workspace, ["remote"]);
  return result.ok ? result.stdout.split("\n").filter(Boolean) : [];
}

/** Every goal branch, local or remote-tracking, whose tip is `sha`. */
// governs: B-a3849bce, B-b212459c
export function goalBranchesAt(workspace, sha) {
  const result = runGit(workspace, ["for-each-ref", "--points-at", sha, "--format=%(refname)", "refs/heads/goal/", "refs/remotes/"]);
  if (!result.ok) return [];
  return [...new Set(result.stdout.split("\n").map((line) => goalBranchName(line)).filter(Boolean))];
}

/**
 * The goal branch a `pre-merge-commit` hook is merging at `sha`: the name
 * git exported as `GITHEAD_<sha>` when it names a goal branch, otherwise each
 * local goal branch whose tip is `sha`.
 */
// governs: B-b212459c
export function mergedGoalBranches(workspace, sha, env = process.env) {
  const named = goalBranchName(env[`GITHEAD_${sha}`], remoteNames(workspace));
  return named ? [named] : goalBranchesAt(workspace, sha);
}

// governs: B-b212459c
function isAncestor(workspace, ancestor, descendant) {
  return runGit(workspace, ["merge-base", "--is-ancestor", ancestor, descendant]).ok;
}

/** `git args` that must succeed; a failure refuses rather than reading as "not carried". */
// governs: B-17aa8227
function gitOrFail(workspace, args, options) {
  const result = runGit(workspace, args, options);
  if (!result.ok) fail("git_command_failed", `git ${args.join(" ")} failed: ${result.stderr.trim()}`, { args });
  return result.stdout;
}

/**
 * The patch-id in what `git patch-id` printed for one diff. Anything but a
 * single `<id> <sha>` line refuses: it is not a form this check can compare.
 */
// governs: B-17aa8227
export function parsePatchId(output) {
  const match = /^([0-9a-f]{40,64}) [0-9a-f]{40,64}$/.exec(String(output).trim());
  if (!match) fail("git_command_failed", `git patch-id --stable printed an unrecognised line: ${JSON.stringify(output)}`, { output });
  return match[1];
}

/** The stable patch-id of one diff, or null when the diff is empty. */
// governs: B-b212459c
function patchIdOf(workspace, diff) {
  if (!diff.trim()) return null;
  return parsePatchId(gitOrFail(workspace, ["patch-id", "--stable"], { input: diff }));
}

/** The diff options both sides of the squash patch-id comparison share, so equal changes print equal diffs. */
// governs: B-b212459c
const DIFF_FLAGS =["--no-color", "--no-renames", "--no-ext-diff", "--full-index"];

/** The patch-id of every non-merge commit `range` names. */
// governs: B-b212459c
function patchIdsIn(workspace, range) {
  const commits = gitOrFail(workspace, ["rev-list", "--no-merges", ...range]).split("\n").filter(Boolean);
  return new Set(commits.map((sha) => patchIdOf(workspace, gitOrFail(workspace, ["diff-tree", "-p", "--root", ...DIFF_FLAGS, sha], { trim: false })
    .split("\n").slice(1).join("\n"))).filter(Boolean));
}

/**
 * Each path a diff changes, keyed `<path> <new blob>` (an all-zero blob for a
 * deletion), from `git diff --raw` / `git diff-tree --raw` output.
 */
// governs: B-b040c894
function changedBlobs(raw) {
  const keys = [];
  for (const line of raw.split("\n")) {
    const match = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\t(.+)$/.exec(line);
    if (match) keys.push(`${match[2]} ${match[1]}`);
  }
  return keys;
}

/** The `<path> <new blob>` of every change a non-merge commit `range` names makes. */
// governs: B-b040c894
function blobsIn(workspace, range) {
  const commits = gitOrFail(workspace, ["rev-list", "--no-merges", ...range]).split("\n").filter(Boolean);
  return new Set(commits.flatMap((sha) => changedBlobs(gitOrFail(workspace, ["diff-tree", "-r", "--raw", "--no-abbrev", "--root", "--no-commit-id", ...DIFF_FLAGS, sha], { trim: false }))));
}

/**
 * Every goal branch as `[name, tip]`, local `refs/heads/goal/*` first, then
 * each remote-tracking `refs/remotes/<remote>/goal/*`. A name listed twice
 * with the same tip is kept once.
 */
// governs: B-b212459c
function goalBranchTips(workspace) {
  const listed = runGit(workspace, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/goal/", "refs/remotes/"]);
  const seen = new Set();
  const tips = [];
  for (const line of listed.ok ? listed.stdout.split("\n") : []) {
    const [reference, tip] = line.split(" ");
    const name = goalBranchName(reference);
    if (!name || !tip || seen.has(`${name} ${tip}`)) continue;
    seen.add(`${name} ${tip}`);
    tips.push([name, tip]);
  }
  return tips;
}

/**
 * The goal branches a push carries into main, from the lines git gives
 * `pre-push` on stdin (`<local ref> <local sha> <remote ref> <remote sha>`).
 * Only a ref pushed to `refs/heads/main`, or to the remote's default branch,
 * counts; a deletion carries nothing. Goal branches are the local ones and
 * the remote-tracking ones, one per goal. A goal branch is carried when its
 * tip is the new commit or an ancestor of it and not an ancestor of the old
 * one, or — a squash merge — when its tip is reachable from neither but a
 * non-merge commit the push adds has the same stable patch-id as the
 * branch's whole diff from its merge-base with the old commit, or sets any
 * path that diff changes to the very blob the branch's tip holds there. A
 * squash whose conflicts were resolved, or whose context moved on main,
 * still lands the goal's own records and every unconflicted file unchanged,
 * so it is carried. A line of any other shape is skipped: it names no push
 * into main.
 */
// governs: B-b212459c, B-b040c894
export function pushedGoalBranches(workspace, remote, stdin) {
  const defaultBranch = remote ? runGit(workspace, ["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`]) : { ok: false };
  const guarded = new Set(["refs/heads/main"]);
  if (defaultBranch.ok && defaultBranch.stdout.startsWith(`refs/remotes/${remote}/`)) {
    guarded.add(`refs/heads/${defaultBranch.stdout.slice(`refs/remotes/${remote}/`.length)}`);
  }
  const tips = goalBranchTips(workspace);
  const carried = new Map();
  for (const line of String(stdin).split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4 || !guarded.has(fields[2])) continue;
    const [, newSha, , oldSha] = fields;
    if (!/^[0-9a-f]{40,64}$/.test(newSha) || ZERO_SHA.test(newSha) || !/^[0-9a-f]{40,64}$/.test(oldSha)) continue;
    // An old commit this clone lacks bounds nothing; the push is read as new.
    const knownOld = !ZERO_SHA.test(oldSha) && runGit(workspace, ["cat-file", "-e", `${oldSha}^{commit}`]).ok;
    let added = null;
    let addedBlobs = null;
    for (const [name, tip] of tips) {
      if (carried.has(name)) continue;
      if (knownOld && isAncestor(workspace, tip, oldSha)) continue;
      if (isAncestor(workspace, tip, newSha)) {
        carried.set(name, tip);
        continue;
      }
      const base = runGit(workspace, ["merge-base", tip, knownOld ? oldSha : newSha]);
      if (!base.ok) continue;
      const range = knownOld ? [`${oldSha}..${newSha}`] : [newSha, "--not", ...(remote ? [`--remotes=${remote}`] : [])];
      const branchBlobs = changedBlobs(gitOrFail(workspace, ["diff", "--raw", "--no-abbrev", ...DIFF_FLAGS, base.stdout, tip], { trim: false }));
      addedBlobs ??= blobsIn(workspace, range);
      if (branchBlobs.some((key) => addedBlobs.has(key))) {
        carried.set(name, tip);
        continue;
      }
      const branchPatch = patchIdOf(workspace, gitOrFail(workspace, ["diff", ...DIFF_FLAGS, base.stdout, tip], { trim: false }));
      if (!branchPatch) continue;
      added ??= patchIdsIn(workspace, range);
      if (added.has(branchPatch)) carried.set(name, tip);
    }
  }
  return [...carried].map(([branch, sha]) => ({ branch, sha }));
}
