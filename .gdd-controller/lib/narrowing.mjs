// Process designer: Rodney Willis
// Decides, for one changed path, whether a goal's `goal close` should reason
// about it at file grain or narrow down to the named declarations that
// actually changed, and -- from that decision -- which behaviors the close
// question should actually ask about. See .gdd/plans/2026-09-every-behavior-
// anchored-and-consistent-and-close.md, sections "S2 -- Which declarations a
// goal changed", "S3 -- Reach" and "S4 -- The question close asks".
//
// S2's file-grain reasons include `declarations_reordered` (the named
// declarations common to both versions run in a different order -- temporal
// dead zone, load-time side effects, import order) and `declarations_hidden`
// (a declaration on either side may hide a top-level binding the splitter
// could not list, via `may_hide_declarations`). S3's reach also follows
// shared module state (a data binding one affected declaration mutates or
// reads that another does too) and string-literal bind-name references
// (`obj["name"]()`), not just identifier refs and direct calls.
//
// This module only reads git; it writes nothing. The head side of a grain
// decision is the committed HEAD (`git show <sha>:<path>`). The working tree
// is read only when a caller passes head source `worktree` — `work done`
// does that, because it records a change before the commit. It takes
// candidate behaviors, and a way to look one up by id, as parameters rather
// than reading the catalog itself: `lib/audit.mjs` will call
// `narrowBehaviorOverlap` too (for `gdd status`/`gdd next`), and importing
// `lib/audit.mjs` from here would create the cycle that both call sites need
// to avoid.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { ControllerError, fail, lf } from "./core.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { decodeLiteralBody } from "./javascript-literals.mjs";
import { splitDeclarations, lex } from "./declarations.mjs";

/**
 * Per-process memos. A base-commit version (its text, and its split) is
 * immutable once resolved -- the same `workspace`+`commitish`+`path` can
 * only ever mean one blob -- so it is safe to cache for the life of the
 * process. `gdd status` narrows the same goal's paths twice in one run (once
 * for `status` itself, once for its embedded `next`), and every goal-state
 * write narrows again through `governingBehaviors`; without this memo each
 * of those repeats the same `git show`/split work.
 *
 * The after-side split is keyed by the file's own content (a hash, plus the
 * extension `splitDeclarations` branches on) rather than by path. A `worktree`
 * read is fresh every time, so a path rewritten mid-process never serves a
 * stale split for its new content. The default head side is not keyed by the
 * literal string `HEAD`: it is resolved to a commit SHA and then read through
 * the base-version memo, so a later commit in this process is a different key.
 */
// governs: none
const baseVersionCache = new Map(); // `${workspace}\0${commitish}\0${path}` -> {exists,text} | {exists:false} | ControllerError
// governs: none
const baseSplitCache = new Map(); // same key -> splitDeclarations(...) result
// governs: none
const workingSplitCache = new Map(); // `${sha256(text)}\0${ext}` -> splitDeclarations(...) result
// governs: none
const commitReachableCache = new Map(); // `${workspace}\0${commitish}` -> boolean

/** The memo key shared by `baseVersionCache` and `baseSplitCache`. */
// governs: B-2eb7f810
function baseKey(workspace, commitish, path) {
  return `${workspace}\0${commitish}\0${path}`;
}

/**
 * Runs one git command against `workspace`, capturing stdout and stderr
 * separately so a caller can tell "git said the path does not exist" apart
 * from "git failed to answer at all" -- the distinction `oldFileAt` below
 * depends on. Unlike the fail-open `git()` helper in `lib/staleness.mjs`,
 * this never discards stderr, because that text is the only way to make that
 * distinction; it does not replace that helper, it answers a question that
 * one is not shaped for.
 */
// governs: none
function runGit(workspace, args) {
  try {
    const stdout = execFileSync("git", ["-C", workspace, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 512 * 1024 * 1024,
      env: gitProcessEnv(),
    });
    return { ok: true, stdout };
  } catch (error) {
    return { ok: false, stdout: error.stdout ?? "", stderr: error.stderr ?? "", status: error.status ?? null };
  }
}

/**
 * Whether `git cat-file -e <commitish>` succeeds -- S2's
 * `base_commit_unreachable` question -- memoized per `workspace`+`commitish`:
 * reachability of a given commit cannot change mid-process.
 */
// governs: B-6dc34a72
function commitReachable(workspace, commitish) {
  const key = `${workspace}\0${commitish}`;
  if (commitReachableCache.has(key)) return commitReachableCache.get(key);
  const value = runGit(workspace, ["cat-file", "-e", commitish]).ok;
  commitReachableCache.set(key, value);
  return value;
}

/** A branch name `narrowingBase` will hand to git: no option, range or revision syntax. */
// governs: B-18abff70
const INTEGRATION_BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*[~^:?*\[\\\s@{])[A-Za-z0-9._/-]+$/;

/** A valid git commit hash recorded by a goal or returned by git. */
// governs: B-18abff70
const COMMIT_HASH = /^[0-9a-f]{40,64}$/;

/**
 * Parses `git diff-tree --raw --no-commit-id -r -z --no-renames` output into
 * `{ path, oldMode, oldSha, mode, sha }` entries representing both source and
 * destination tree states, or `null` on unrecognized framing or status letters so
 * callers fall back safely.
 */
// governs: B-18abff70
export function parseRawDiffTree(stdout) {
  if (typeof stdout !== "string") return null;
  if (stdout === "") return [];
  if (!stdout.endsWith("\0")) return null;
  const parts = stdout.slice(0, -1).split("\0");
  if (parts.length % 2 !== 0) return null;
  const entries = [];
  for (let i = 0; i < parts.length; i += 2) {
    const match = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) ([ADMT])$/.exec(parts[i]);
    const path = parts[i + 1];
    if (!match || !path) return null;
    entries.push({ path, oldMode: match[1], oldSha: match[3], mode: match[2], sha: match[4] });
  }
  return entries;
}

/** Runs `git diff-tree --raw --no-commit-id -r -z --no-renames` between two commits. */
// governs: B-18abff70
function diffTreeRaw(workspace, fromCommit, toCommit) {
  const result = runGit(workspace, ["diff-tree", "--raw", "--no-commit-id", "-r", "-z", "--no-renames", fromCommit, toCommit]);
  if (!result.ok) return null;
  return parseRawDiffTree(result.stdout);
}

/**
 * Verifies in a temporary scratch directory (writing nothing to `.git/`) that
 * `mergeCommit:path` equals a conflict-free 3-way `git merge-file` of
 * `currentCommit:path` and `otherCommit:path` from `baseCommit:path`.
 */
// governs: B-18abff70
function isCleanThreeWayFileMerge(workspace, baseCommit, currentCommit, otherCommit, mergeCommit, path) {
  const env = gitProcessEnv();
  const readBlob = (commitish) => {
    const res = spawnSync("git", ["-C", workspace, "show", `${commitish}:${path}`], {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      env,
    });
    return res.status === 0 ? res.stdout : null;
  };
  const baseBytes = readBlob(baseCommit);
  const currentBytes = readBlob(currentCommit);
  const otherBytes = readBlob(otherCommit);
  const mergeBytes = readBlob(mergeCommit);
  if (!baseBytes || !currentBytes || !otherBytes || !mergeBytes) return false;
  const dir = mkdtempSync(join(tmpdir(), "gdd-merge-check-"));
  try {
    const baseFile = join(dir, "base");
    const currentFile = join(dir, "current");
    const otherFile = join(dir, "other");
    writeFileSync(baseFile, baseBytes);
    writeFileSync(currentFile, currentBytes);
    writeFileSync(otherFile, otherBytes);
    const merged = spawnSync("git", ["merge-file", "-p", currentFile, baseFile, otherFile], {
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      env,
    });
    if (merged.status !== 0) return false;
    return merged.stdout.equals(mergeBytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Reads a newly integrated satisfied or accepted sibling goal's committed
 * non-`.gdd/` diff strictly from `secondParent`'s `.gdd/` metadata, excluding
 * already-landed siblings and ancestor `main` commits pulled into the sibling
 * before close, returning a `Map<path, "${oldMode}:${oldSha}->${mode}:${sha}">`
 * or `null`.
 */
// governs: B-18abff70
function readSatisfiedSiblingDiff(workspace, current, secondParent, siblingId, p2DiffBase = current) {
  const goalShow = runGit(workspace, ["show", `${secondParent}:.gdd/goals/${siblingId}/goal.json`]);
  if (!goalShow.ok) return null;
  let goalRecord;
  try { goalRecord = JSON.parse(goalShow.stdout); } catch { return null; }
  if (!goalRecord || goalRecord.id !== siblingId) return null;
  if (goalRecord.status !== "satisfied" && goalRecord.status !== "accepted") return null;
  const baseCommit = goalRecord.base_commit;
  if (typeof baseCommit !== "string" || !COMMIT_HASH.test(baseCommit) || !commitReachable(workspace, baseCommit)) return null;

  const eventsShow = runGit(workspace, ["show", `${secondParent}:.gdd/goals/${siblingId}/events.jsonl`]);
  if (!eventsShow.ok) return null;
  let satisfiedEvent = null;
  for (const line of eventsShow.stdout.split("\n")) {
    if (!line.trim()) continue;
    let parsed;
    try { parsed = JSON.parse(line); } catch { return null; }
    if (parsed?.type === "goal.satisfied") satisfiedEvent = parsed;
  }
  const satisfiedCommit = satisfiedEvent?.payload?.head_commit;
  if (typeof satisfiedCommit !== "string" || !COMMIT_HASH.test(satisfiedCommit) || !commitReachable(workspace, satisfiedCommit)) return null;
  if (!runGit(workspace, ["merge-base", "--is-ancestor", baseCommit, satisfiedCommit]).ok) return null;
  if (!runGit(workspace, ["merge-base", "--is-ancestor", satisfiedCommit, secondParent]).ok) return null;
  if (runGit(workspace, ["merge-base", "--is-ancestor", satisfiedCommit, current]).ok) return null;
  if (p2DiffBase && p2DiffBase !== current && runGit(workspace, ["merge-base", "--is-ancestor", satisfiedCommit, p2DiffBase]).ok) return null;

  let sibStart = baseCommit;
  for (const anchorCommit of [current, p2DiffBase && p2DiffBase !== current ? p2DiffBase : null]) {
    if (!anchorCommit) continue;
    const mbAnchor = runGit(workspace, ["merge-base", satisfiedCommit, anchorCommit]);
    const commitHash = mbAnchor.ok ? mbAnchor.stdout.trim() : "";
    if (COMMIT_HASH.test(commitHash) && runGit(workspace, ["merge-base", "--is-ancestor", sibStart, commitHash]).ok) {
      sibStart = commitHash;
    }
  }

  const entries = diffTreeRaw(workspace, sibStart, satisfiedCommit);
  if (!entries) return null;
  const map = new Map();
  for (const entry of entries) {
    if (entry.path === ".gdd" || entry.path.startsWith(".gdd/")) continue;
    map.set(entry.path, `${entry.oldMode}:${entry.oldSha}->${entry.mode}:${entry.sha}`);
  }
  return map;
}

/** Whether `path` is controller-owned `.gdd` metadata rather than product source. */
// governs: B-18abff70
function isGddPath(path) {
  return path === ".gdd" || path.startsWith(".gdd/");
}

/** Filters `diffTreeRaw` entries to non-`.gdd/` paths keyed by path. */
// governs: B-18abff70
function nonGddByPath(entries) {
  const map = new Map();
  for (const entry of entries) {
    if (!isGddPath(entry.path)) map.set(entry.path, entry);
  }
  return map;
}

/** Records every non-`.gdd/` path from `diffTreeRaw` entries into `targetSet`. */
// governs: B-86942264, B-08bf4e79, B-889a1033
function addNonGddPaths(entries, targetSet) {
  for (const entry of entries) {
    if (!isGddPath(entry.path)) targetSet.add(entry.path);
  }
}

/** Whether `ancestor` is an ancestor of `descendant` (inclusive) in `workspace`. */
// governs: B-18abff70
function isAncestor(workspace, ancestor, descendant) {
  return runGit(workspace, ["merge-base", "--is-ancestor", ancestor, descendant]).ok;
}

/** Collects candidate sibling goal diffs from `diffP2Own` excluding `goal.id`. */
// governs: B-18abff70, B-86942264, B-08bf4e79
function collectSatisfiedSiblingMaps(workspace, goal, { current, secondParent, p2DiffBase, diffP2Own }) {
  const validMaps = new Map();
  for (const entry of diffP2Own) {
    if (!isGddPath(entry.path)) continue;
    const goalMatch = /^\.gdd\/goals\/(GOAL-[^/]+)\//.exec(entry.path);
    const sid = goalMatch?.[1];
    if (!sid || sid === goal?.id || validMaps.has(sid)) continue;
    const diffMap = readSatisfiedSiblingDiff(workspace, current, secondParent, sid, p2DiffBase);
    if (diffMap) validMaps.set(sid, diffMap);
  }
  return validMaps;
}

/**
 * Verifies that every non-`.gdd/` path in `diffP2Own` matches a satisfied or
 * accepted sibling goal (`!== goal?.id`) recorded under `.gdd/goals/<sid>/` on
 * `secondParent`, returning the matched sibling goal IDs or `null` if any path
 * or sibling record fails verification.
 */
// governs: B-18abff70, B-86942264, B-08bf4e79
function matchSatisfiedSiblingDiffs(workspace, goal, ctx) {
  const validMaps = collectSatisfiedSiblingMaps(workspace, goal, ctx);
  if (!validMaps.size) return null;
  const p2OwnMap = nonGddByPath(ctx.diffP2Own);
  if (!p2OwnMap.size) return new Set(validMaps.keys());

  const matchedIds = new Set();
  for (const [p, p2Entry] of p2OwnMap) {
    const p2Key = `${p2Entry.oldMode}:${p2Entry.oldSha}->${p2Entry.mode}:${p2Entry.sha}`;
    const matched = [...validMaps].filter(([, diffMap]) => diffMap.get(p) === p2Key).map(([sid]) => sid);
    if (!matched.length) return null;
    for (const sid of matched) matchedIds.add(sid);
  }
  return matchedIds;
}

/**
 * Walks leading clean 2-parent first-parent merges from `mergeBase` (or an
 * ancestor first parent when `mergeBase` entered through a merge's second
 * parent) toward `HEAD`, skipping leading or intervening 1-parent commits whose
 * diff outside `.gdd/` is empty without advancing past trailing `.gdd/`-only
 * commits after the last merge, and stopping at the first commit that is
 * neither a `.gdd/`-only 1-parent commit nor a clean integration pull or
 * satisfied/accepted sibling merge.
 */
// governs: B-18abff70
function advancePastSiblingMerges(workspace, goal, mergeBase) {
  const list = runGit(workspace, ["rev-list", "--first-parent", "--reverse", `${mergeBase}..HEAD`]);
  if (!list.ok) return null;
  const commits = list.stdout.trim().split("\n").filter(Boolean);
  if (!commits.length) return null;

  let current = null;
  let lastMerge = null;
  const siblingIds = new Set();
  for (const m of commits) {
    if (!COMMIT_HASH.test(m)) break;
    const parentLine = runGit(workspace, ["rev-list", "--parents", "-n", "1", m]);
    if (!parentLine.ok) break;
    const parents = parentLine.stdout.trim().split(/\s+/).filter(Boolean);
    if ((parents.length !== 2 && parents.length !== 3) || parents[0] !== m) break;
    const firstParent = parents[1];
    if (current === null) {
      if (!COMMIT_HASH.test(firstParent) || (firstParent !== mergeBase && !isAncestor(workspace, firstParent, mergeBase))) break;
      current = firstParent;
    } else if (firstParent !== current) {
      break;
    }

    if (parents.length === 2) {
      const changed = diffTreeRaw(workspace, current, m);
      if (!changed || nonGddByPath(changed).size > 0) break;
      current = m;
      continue;
    }

    const secondParent = parents[2];

    const combined = runGit(workspace, ["diff-tree", "-p", "--cc", "--no-commit-id", "-r", m, "--", ".", ":(exclude).gdd"]);
    if (!combined.ok || combined.stdout.trim() !== "") break;

    const mbRes = runGit(workspace, ["merge-base", current, secondParent]);
    const mb = mbRes.ok ? mbRes.stdout.trim() : "";
    if (!COMMIT_HASH.test(mb)) break;

    const changedInM = diffTreeRaw(workspace, current, m);
    const diffP2Full = diffTreeRaw(workspace, mb, secondParent);
    const diffP1 = diffTreeRaw(workspace, mb, current);
    if (!changedInM || !diffP2Full || !diffP1) break;

    const mMap = nonGddByPath(changedInM);
    const p1Map = nonGddByPath(diffP1);
    const p2FullMap = nonGddByPath(diffP2Full);

    let clean = true;
    for (const p of mMap.keys()) {
      if (!p2FullMap.has(p)) {
        clean = false;
        break;
      }
    }
    if (clean) {
      for (const [p, p2Entry] of p2FullMap) {
        if (!p1Map.has(p)) {
          const mEntry = mMap.get(p);
          if (!mEntry || mEntry.mode !== p2Entry.mode || mEntry.sha !== p2Entry.sha) {
            clean = false;
            break;
          }
        } else {
          const p1Entry = p1Map.get(p);
          if (p1Entry.mode === p2Entry.mode && p1Entry.sha === p2Entry.sha) {
            if (mMap.has(p)) {
              clean = false;
              break;
            }
          } else if (p2Entry.mode !== p1Entry.mode || !isCleanThreeWayFileMerge(workspace, mb, current, secondParent, m, p)) {
            clean = false;
            break;
          }
        }
      }
    }
    if (!clean) break;

    if (secondParent === mergeBase || isAncestor(workspace, secondParent, mergeBase)) {
      current = m;
      lastMerge = m;
      continue;
    }

    const intInP2Res = runGit(workspace, ["merge-base", secondParent, mergeBase]);
    const intInP2 = intInP2Res.ok ? intInP2Res.stdout.trim() : "";
    const p2DiffBase = (COMMIT_HASH.test(intInP2) && intInP2 !== mb && isAncestor(workspace, mb, intInP2)) ? intInP2 : mb;
    const diffP2Own = p2DiffBase === mb ? diffP2Full : diffTreeRaw(workspace, p2DiffBase, secondParent);
    if (!diffP2Own) break;

    const matchedIds = matchSatisfiedSiblingDiffs(workspace, goal, { current, secondParent, p2DiffBase, diffP2Own });
    if (!matchedIds) break;

    for (const sid of matchedIds) siblingIds.add(sid);
    current = m;
    lastMerge = m;
  }

  if (!lastMerge || lastMerge === mergeBase || !siblingIds.size || !isAncestor(workspace, mergeBase, lastMerge)) return null;
  return { commit: lastMerge, sibling_goal_ids: [...siblingIds].sort(), base_merge_base: mergeBase };
}

/**
 * Resolves existing integration refs (`main`, `origin/main`, `integration`,
 * `origin/<integration>`), returning `null` if `goal.integration_branch` fails
 * `INTEGRATION_BRANCH_NAME` validation.
 */
// governs: B-86942264, B-08bf4e79, B-889a1033
function resolveExistingIntegrationRefs(workspace, goal) {
  const integration = goal?.integration_branch || "main";
  if (typeof integration !== "string" || !INTEGRATION_BRANCH_NAME.test(integration)) return null;
  const candidateRefs = [...new Set([
    "refs/heads/main",
    "refs/remotes/origin/main",
    `refs/heads/${integration}`,
    `refs/remotes/origin/${integration}`,
  ])];
  return candidateRefs.filter((ref) => runGit(workspace, ["show-ref", "--verify", "--quiet", ref]).ok);
}

/**
 * Authorizes a 2-parent merge's `secondParent` against existing integration
 * refs or satisfied/accepted sibling goal metadata. Returns `"authorized"`,
 * `"unauthorized"`, or `"unreadable"`.
 */
// governs: B-86942264, B-08bf4e79, B-889a1033
function authorizeMergeSecondParent(workspace, goal, { p1, p2, mb, diffP2, integrationRefs }) {
  if (integrationRefs.some((ref) => isAncestor(workspace, p2, ref))) return "authorized";
  let p2DiffBase = mb;
  for (const ref of integrationRefs) {
    const intInP2Res = runGit(workspace, ["merge-base", p2, ref]);
    const intInP2 = intInP2Res.ok ? intInP2Res.stdout.trim() : "";
    if (COMMIT_HASH.test(intInP2) && intInP2 !== p2DiffBase && isAncestor(workspace, p2DiffBase, intInP2)) {
      p2DiffBase = intInP2;
    }
  }
  const diffP2Own = p2DiffBase === mb ? diffP2 : diffTreeRaw(workspace, p2DiffBase, p2);
  if (!diffP2Own) return "unreadable";
  return matchSatisfiedSiblingDiffs(workspace, goal, { current: p1, secondParent: p2, p2DiffBase, diffP2Own }) !== null
    ? "authorized"
    : "unauthorized";
}

/** Whether a changed path `p` in an authorized 2-parent merge `m` was cleanly imported or 3-way merged. */
// governs: B-86942264, B-08bf4e79, B-889a1033
function isCleanMergeEntry(workspace, { mb, p1, p2, m }, { p, mEntry, p1Map, p2Map }) {
  const p2Entry = p2Map.get(p);
  if (!p2Entry) return false;
  const p1Entry = p1Map.get(p);
  if (!p1Entry) {
    return (p2Entry.mode === "000000" && mEntry.mode === "000000")
      || (mEntry.mode === p2Entry.mode && mEntry.sha === p2Entry.sha);
  }
  return mEntry.mode === p1Entry.mode
    && p1Entry.mode === p2Entry.mode
    && mEntry.mode !== "000000"
    && isCleanThreeWayFileMerge(workspace, mb, p1, p2, m, p);
}

/**
 * Classifies each non-`.gdd/` path changed in an authorized 2-parent merge `m`
 * (and any `p2Map` path absent from `mMap`) into either `mergedCleanPaths` or `goalOwned`.
 */
// governs: B-86942264, B-08bf4e79, B-889a1033
function classifyCleanMergePaths(workspace, merge, { goalOwned, mergedCleanPaths }) {
  const mMap = nonGddByPath(merge.changedInM);
  const p1Map = nonGddByPath(merge.diffP1);
  const p2Map = nonGddByPath(merge.diffP2);
  for (const [p, mEntry] of mMap) {
    if (isCleanMergeEntry(workspace, merge, { p, mEntry, p1Map, p2Map })) mergedCleanPaths.add(p);
    else goalOwned.add(p);
  }
  for (const [p, p2Entry] of p2Map) {
    if (mMap.has(p)) continue;
    const p1Entry = p1Map.get(p);
    const convergent = p1Entry && p1Entry.mode === p2Entry.mode && p1Entry.sha === p2Entry.sha;
    if (!convergent) goalOwned.add(p);
  }
}

/**
 * Returns the set of NFC-normalized non-`.gdd/` paths that entered
 * `baseCommit..HEAD` exclusively via verified, authorized, clean two-parent
 * merges (from `main`, `origin/main`, the goal's integration branch, or
 * satisfied/accepted sibling goals) and were never touched by the goal's own
 * 1-parent commits, manual/conflict merge edits, mode changes, octopus merges,
 * or unauthorized merges. Fails closed (`new Set()`) on invalid inputs or
 * unreadable git ancestry.
 */
// governs: B-86942264, B-08bf4e79, B-889a1033
export function cleanMergedParentExclusions(workspace, goal, baseCommit) {
  if (typeof baseCommit !== "string" || !COMMIT_HASH.test(baseCommit) || !isAncestor(workspace, baseCommit, "HEAD")) {
    return new Set();
  }
  const integrationRefs = resolveExistingIntegrationRefs(workspace, goal);
  if (!integrationRefs) return new Set();

  const list = runGit(workspace, ["rev-list", "--first-parent", "--reverse", `${baseCommit}..HEAD`]);
  if (!list.ok) return new Set();
  const commits = list.stdout.trim().split("\n").filter(Boolean);
  if (!commits.length) return new Set();

  const goalOwned = new Set();
  const mergedCleanPaths = new Set();
  let expectedFirstParent = null;

  for (const m of commits) {
    if (!COMMIT_HASH.test(m)) return new Set();
    const parentLine = runGit(workspace, ["rev-list", "--parents", "-n", "1", m]);
    if (!parentLine.ok) return new Set();
    const parents = parentLine.stdout.trim().split(/\s+/).filter(Boolean);
    if (parents.length < 2 || parents[0] !== m || !parents.slice(1).every((p) => COMMIT_HASH.test(p))) {
      return new Set();
    }
    const p1 = parents[1];
    if (expectedFirstParent === null) {
      if (p1 !== baseCommit && !isAncestor(workspace, p1, baseCommit)) return new Set();
    } else if (p1 !== expectedFirstParent) {
      return new Set();
    }
    expectedFirstParent = m;

    if (parents.length === 2 || parents.length > 3) {
      const changed = diffTreeRaw(workspace, p1, m);
      if (!changed) return new Set();
      addNonGddPaths(changed, goalOwned);
      continue;
    }

    const p2 = parents[2];
    const changedInM = diffTreeRaw(workspace, p1, m);
    if (!changedInM) return new Set();

    const mbRes = runGit(workspace, ["merge-base", p1, p2]);
    const mb = mbRes.ok ? mbRes.stdout.trim() : "";
    if (!COMMIT_HASH.test(mb) || !commitReachable(workspace, mb)) {
      addNonGddPaths(changedInM, goalOwned);
      continue;
    }

    const diffP1 = diffTreeRaw(workspace, mb, p1);
    const diffP2 = diffTreeRaw(workspace, mb, p2);
    if (!diffP1 || !diffP2) return new Set();

    const auth = authorizeMergeSecondParent(workspace, goal, { p1, p2, mb, diffP2, integrationRefs });
    if (auth === "unreadable") return new Set();
    if (auth !== "authorized") {
      addNonGddPaths(changedInM, goalOwned);
      continue;
    }

    classifyCleanMergePaths(workspace, { mb, p1, p2, m, changedInM, diffP1, diffP2 }, { goalOwned, mergedCleanPaths });
  }

  const exclusions = new Set();
  for (const p of mergedCleanPaths) {
    if (!goalOwned.has(p)) exclusions.add(p.normalize("NFC"));
  }
  return exclusions;
}

/**
 * The commit `goal close` narrows a goal's change from: the merge base of the
 * committed HEAD and the goal's integration branch (`main` when it names
 * none), advanced past any leading clean 2-parent merges (optionally preceded by
 * or interleaved with `.gdd/`-only 1-parent commits) of satisfied or accepted
 * sibling goal branches whose non-`.gdd/` diff is a subset of those siblings'
 * committed diffs (`from: "sibling_merge"`), so declarations those branches
 * changed are not counted as this goal's own change (B-18abff70).
 * Falls back to `goal.base_commit`, naming why in `reason`, when that merge
 * base cannot stand for where the goal started:
 * - `integration_branch_invalid`: the recorded name is not a plain branch name;
 * - `integration_branch_unresolved`: git cannot compute a merge base with it;
 * - `head_in_integration_branch`: HEAD is already on the integration branch
 *   (worked on it directly, or landed), so the merge base is HEAD itself and
 *   would hide the whole change;
 * - `base_commit_not_ancestor`: `base_commit` is not an ancestor of the merge
 *   base, so the merge base would count changes from before the goal started.
 * A `base_commit` that is not in HEAD's history (the branch was rewritten after
 * the goal started) stands in for neither: the goal starts instead at the merge
 * base of HEAD and `base_commit`, named in `base_commit_off_head`, and a
 * fallback narrows from that commit (`from: "base_commit_merge_base"`), since
 * diffing against the abandoned commit counts its changes as the goal's own.
 * When HEAD shares no history with it, `base_commit` is all there is
 * (`base_commit_unrelated`).
 * Returns `{ commit, from: "merge_base" | "sibling_merge" | "base_commit" |
 * "base_commit_merge_base", reason?, base_commit_off_head?,
 * sibling_goal_ids?, base_merge_base? }`; `commit` is `null` only when the
 * goal records no `base_commit`.
 */
// governs: B-18abff70
export function narrowingBase(workspace, goal) {
  const base = goal?.base_commit || null;
  if (!base) return { commit: null, from: "base_commit", reason: "no_base_commit" };
  let start = base;
  let offHead = {};
  if (!runGit(workspace, ["merge-base", "--is-ancestor", base, "HEAD"]).ok) {
    const shared = runGit(workspace, ["merge-base", "HEAD", base]);
    const sharedCommit = shared.ok ? shared.stdout.trim() : "";
    if (!/^[0-9a-f]{40,64}$/.test(sharedCommit)) return { commit: base, from: "base_commit", reason: "base_commit_unrelated" };
    start = sharedCommit;
    offHead = { base_commit_off_head: sharedCommit };
  }
  const from = start === base ? "base_commit" : "base_commit_merge_base";
  const fallback = (reason) => ({ commit: start, from, reason, ...offHead });
  const integration = goal.integration_branch || "main";
  if (typeof integration !== "string" || !INTEGRATION_BRANCH_NAME.test(integration)) return fallback("integration_branch_invalid");
  const head = runGit(workspace, ["rev-parse", "--verify", "HEAD"]);
  const merged = runGit(workspace, ["merge-base", "HEAD", `refs/heads/${integration}`]);
  if (!head.ok || !merged.ok) return fallback("integration_branch_unresolved");
  const mergeBase = merged.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(mergeBase)) return fallback("integration_branch_unresolved");
  if (mergeBase === head.stdout.trim()) return fallback("head_in_integration_branch");
  if (!runGit(workspace, ["merge-base", "--is-ancestor", start, mergeBase]).ok) return fallback("base_commit_not_ancestor");
  const advanced = advancePastSiblingMerges(workspace, goal, mergeBase);
  if (advanced) {
    return {
      commit: advanced.commit,
      from: "sibling_merge",
      sibling_goal_ids: advanced.sibling_goal_ids,
      base_merge_base: advanced.base_merge_base,
      ...offHead,
    };
  }
  return { commit: mergeBase, from: "merge_base", ...offHead };
}

/**
 * The fields a grain row carries to say which commit it was narrowed from:
 * `narrowed_from` (`merge_base`, `sibling_merge`, `base_commit` or
 * `base_commit_merge_base`), `narrowed_from_commit`, `narrowing_fallback`
 * naming the reason whenever `narrowingBase` fell back, `base_commit_off_head`
 * naming the commit that stood in for a `base_commit` outside HEAD's history,
 * and `sibling_goal_ids` / `base_merge_base` when advancing past clean merges of
 * satisfied sibling goals.
 * A goal with no base commit gets none: its rows already say `no_base_commit`.
 */
// governs: B-18abff70
export function narrowedFromFields(base) {
  if (!base.commit) return {};
  return {
    narrowed_from: base.from,
    narrowed_from_commit: base.commit,
    ...(base.reason ? { narrowing_fallback: base.reason } : {}),
    ...(base.base_commit_off_head ? { base_commit_off_head: base.base_commit_off_head } : {}),
    ...(base.sibling_goal_ids?.length ? { sibling_goal_ids: base.sibling_goal_ids } : {}),
    ...(base.base_merge_base ? { base_merge_base: base.base_merge_base } : {}),
  };
}

/**
 * The file's text at `commitish`, or an explicit absence, or a thrown
 * failure. `git show <commitish>:<path>` fails identically on a missing path
 * and on a genuine git error (a corrupt object, an unreadable repository), so
 * the two are told apart by matching git's own wording for "not there" --
 * anything else is a real failure and is surfaced loudly rather than folded
 * into `added_file`/`deleted_file`, per the code-quality policy's "fail
 * loudly" rule.
 */
/**
 * Exported so `enforceAnchors` (gdd.mjs) can fetch a path's base-commit text
 * for the S5 `declaration_unclassified` comparison it needs on a
 * `header_changed` / `nameless_declaration_changed` path -- the one case
 * where both versions are known to split but `declarationGrain` itself
 * returns neither split.
 */
// governs: B-6dc34a72
export function oldFileAt(workspace, commitish, path) {
  const key = baseKey(workspace, commitish, path);
  if (baseVersionCache.has(key)) {
    const cached = baseVersionCache.get(key);
    if (cached instanceof Error) throw cached;
    return cached;
  }

  const result = runGit(workspace, ["show", `${commitish}:${path}`]);
  if (result.ok) {
    const value = { exists: true, text: result.stdout };
    baseVersionCache.set(key, value);
    return value;
  }
  const stderr = result.stderr || "";
  if (/does not exist in|exists on disk, but not in|fatal: invalid object name/i.test(stderr)) {
    const value = { exists: false };
    baseVersionCache.set(key, value);
    return value;
  }
  // Cached as a genuine failure, not as absence: a repeat lookup of this
  // exact base version must re-throw the same failure rather than guess.
  const error = new ControllerError("git_failed",
    `git show ${commitish}:${path} failed: ${stderr.trim() || "no output"}`, { path, commitish });
  baseVersionCache.set(key, error);
  throw error;
}

/**
 * Fetches every `<baseCommit>:<path>` in `paths` that is not already cached,
 * through one `git cat-file --batch` process, and seeds `baseVersionCache`
 * from it -- the "one git process for base versions" half of this module's
 * per-command cost. `narrowBehaviorOverlap` calls this for its own paths, and
 * `governingBehaviors` (lib/audit.mjs) calls it once for every recorded
 * `source_change` path before narrowing them one at a time, so by the time
 * each path's own `oldFileAt` call runs, the batch has already answered it.
 *
 * Skips entirely when `baseCommit` is falsy (nothing to prefetch: `declarationGrain`
 * never reaches `oldFileAt` without one) or unreachable (same reason -- S2's
 * `base_commit_unreachable` step wins before `oldFileAt` would ever run).
 *
 * A parse failure or a failed batch process is never guessed at: this falls
 * back to fetching each path individually through `oldFileAt`, which keeps
 * that function's stderr-based absence/failure classification and seeds the
 * same cache either way.
 */
// governs: B-2eb7f810
export function prefetchBaseVersions(workspace, baseCommit, paths) {
  if (!baseCommit) return;
  const candidates = [...new Set((paths || []).filter(Boolean))]
    .filter((path) => !baseVersionCache.has(baseKey(workspace, baseCommit, path)));
  if (!candidates.length) return;
  if (!commitReachable(workspace, baseCommit)) return;

  const specs = candidates.map((path) => `${baseCommit}:${path}`);
  const batch = runGitCatFileBatch(workspace, specs);
  const parsed = batch.ok ? parseCatFileBatch(batch.stdout, specs) : null;
  if (!parsed) {
    for (const path of candidates) {
      try {
        oldFileAt(workspace, baseCommit, path);
      } catch {
        // Cached by oldFileAt itself; the same failure resurfaces the next
        // time this path is actually looked up.
      }
    }
    return;
  }
  candidates.forEach((path, index) => {
    const result = parsed[index];
    if (result.exists) {
      baseVersionCache.set(baseKey(workspace, baseCommit, path), result);
      return;
    }
    // `git cat-file --batch` cannot tell "this path does not exist at
    // `baseCommit`" apart from "it resolves to a blob that cannot be read"
    // -- both print as `<spec> missing`, unlike `git show`'s stderr text
    // that `oldFileAt` matches on. A `missing` report is therefore never
    // trusted as absence on its own; it is re-verified through the
    // single-path `oldFileAt`, which keeps that distinction and throws (and
    // caches) a genuine failure instead of reading it as `added_file`.
    try {
      oldFileAt(workspace, baseCommit, path);
    } catch {
      // Cached by oldFileAt itself; resurfaces when this path is looked up.
    }
  });
}

/** Runs `git cat-file --batch`, feeding `specs` (one `<commitish>:<path>` per line) on stdin. */
// governs: B-2eb7f810
function runGitCatFileBatch(workspace, specs) {
  try {
    const stdout = execFileSync("git", ["-C", workspace, "cat-file", "--batch"], {
      input: specs.map((spec) => `${spec}\n`).join(""),
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 512 * 1024 * 1024,
      env: gitProcessEnv(),
    });
    return { ok: true, stdout };
  } catch (error) {
    return { ok: false, stderr: error.stderr ?? Buffer.alloc(0) };
  }
}

/**
 * Parses `git cat-file --batch` output against the `specs` it was asked
 * about, in order. Each entry is either `<sha> <type> <size>\n<content>\n` or
 * `<object> missing\n`. Returns one `{exists,text}`/`{exists:false}` per spec,
 * or `null` on anything that does not match that shape exactly -- an
 * unexpected trailing byte included -- so a caller can fall back rather than
 * misread a truncated or reordered stream as data.
 */
// governs: B-2eb7f810
function parseCatFileBatch(buffer, specs) {
  const results = [];
  let offset = 0;
  for (const spec of specs) {
    const headerEnd = buffer.indexOf(0x0a, offset);
    if (headerEnd === -1) return null;
    const header = buffer.toString("utf8", offset, headerEnd);
    offset = headerEnd + 1;

    if (header === `${spec} missing`) {
      results.push({ exists: false });
      continue;
    }
    const match = /^[0-9a-f]{4,64} \S+ (\d+)$/.exec(header);
    if (!match) return null;
    const size = Number(match[1]);
    if (!Number.isInteger(size) || size < 0 || offset + size > buffer.length) return null;
    const text = buffer.toString("utf8", offset, offset + size);
    offset += size;
    if (buffer[offset] !== 0x0a) return null;
    offset += 1;
    results.push({ exists: true, text });
  }
  return offset === buffer.length ? results : null;
}

/**
 * The head side of `path`, or an explicit absence, or a thrown failure.
 * The default source is the committed HEAD, resolved to a SHA and read with
 * `oldFileAt` so the memo key cannot be the moving name `HEAD`. Source
 * `worktree` reads the working tree: `ENOENT` is absence, a directory (a
 * path `--changed` recorded for a whole folder) holds no file of its own and
 * is read from HEAD as the default source reads it, and any other
 * filesystem error refuses `read_failed` rather than reading as
 * `deleted_file`. An unrecognized source refuses `invalid_value`. A missing
 * HEAD, or any git failure other than an absent path, refuses `git_failed`.
 */
// governs: B-6dc34a72, B-e5cfcea3
function newFileAt(workspace, path, source = "head") {
  if (source !== "head" && source !== "worktree") {
    fail("invalid_value", "declarationGrain head source must be head or worktree", { head_source: source });
  }
  if (source === "worktree") {
    const absolute = join(workspace, path);
    try {
      return { exists: true, text: lf(readFileSync(absolute, "utf8")) };
    } catch (error) {
      if (error.code === "ENOENT") return { exists: false };
      if (error.code !== "EISDIR") fail("read_failed", `cannot read ${path}: ${error.message}`, { path });
    }
  }
  const resolved = runGit(workspace, ["rev-parse", "--verify", "HEAD"]);
  if (!resolved.ok) {
    fail("git_failed", `git rev-parse HEAD failed: ${(resolved.stderr || "").trim() || "no output"}`, { path });
  }
  const sha = resolved.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) {
    fail("git_failed", "git rev-parse HEAD returned an unrecognized revision", { path, revision: sha });
  }
  return oldFileAt(workspace, sha, path);
}

/** The two porcelain status letters `git status --porcelain=v1` is allowed to emit. */
// governs: none
const PORCELAIN_STATUS = /^[ MADRCUT?!]{2}$/;

/**
 * The changed paths, in `wanted` order, that appear in `git status
 * --porcelain=v1 -z` output. An ordinary entry is `XY SP path NUL`. A rename
 * or copy (`R` or `C` in `XY`) continues with a second path. Any other shape
 * — including a missing trailing NUL, an unknown status letter, or a rename
 * with no second path — refuses `git_failed`. It never treats an unrecognized
 * entry as clean or dirty.
 */
// governs: none
export function parsePorcelainStatus(stdout, wanted) {
  if (typeof stdout !== "string" || !wanted || typeof wanted[Symbol.iterator] !== "function") {
    fail("git_failed", "git status output was not a NUL-terminated status record");
  }
  const fields = stdout.split("\0");
  if (fields.pop() !== "") fail("git_failed", "git status output was not NUL-terminated");
  const dirty = new Set();
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index];
    const xy = entry.slice(0, 2);
    if (entry.length < 4 || entry[2] !== " " || !PORCELAIN_STATUS.test(xy)) {
      fail("git_failed", "git status output had an unrecognized entry", { entry });
    }
    const path = entry.slice(3);
    if (!path) fail("git_failed", "git status output named no path", { entry });
    dirty.add(path);
    if (/[RC]/.test(xy)) {
      const other = fields[index + 1];
      if (!other) fail("git_failed", "git status rename entry had no second path", { entry });
      dirty.add(other);
      index += 1;
    }
  }
  return [...wanted].filter((path) => dirty.has(path));
}

/**
 * Changed paths whose working tree differs from HEAD: content, mode,
 * deletion, or an untracked or ignored add. The comparison is `git status`
 * limited to `paths`, so a dirty file that was not named is not reported and
 * a path under `.gdd/` is reported only when the caller names it. Empty
 * `paths` skips git. A directory that is not a git repository returns no
 * paths: it has no HEAD. Any other failed status, or output this parser does
 * not recognize, refuses `git_failed`.
 */
// governs: none
export function pathsDifferingFromHead(workspace, paths) {
  const wanted = [...paths];
  if (!wanted.length) return [];
  const result = runGit(workspace, [
    "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--",
    ...wanted,
  ]);
  if (!result.ok) {
    const stderr = (result.stderr || "").trim();
    // A directory that is not a repository has no HEAD. Close still records
    // `no_base_commit` for that goal; this check has nothing to compare.
    if (/not a git repository/i.test(stderr)) return [];
    fail("git_failed", `git status failed: ${stderr || "no output"}`, { paths: wanted });
  }
  return parsePorcelainStatus(result.stdout, wanted);
}

/** One `git ls-tree -r -z` entry: mode, object type, object id, then the path. */
// governs: none
const LS_TREE_ENTRY = /^[0-7]{6} (blob|tree|commit) [0-9a-f]{40,64}\t([^\0]+)$/;

/**
 * The blob paths in `git ls-tree -r -z` output, in listed order. A submodule
 * (a `commit` entry) is not a file and is left out. Any other shape --
 * including a missing trailing NUL or an unknown object type -- refuses
 * `git_failed`; it is never read as an empty tree.
 */
// governs: B-32f943f0
export function parseLsTreeBlobs(stdout) {
  if (typeof stdout !== "string") fail("git_failed", "git ls-tree output was not text");
  const entries = stdout.split("\0");
  if (entries.pop() !== "") fail("git_failed", "git ls-tree output was not NUL-terminated");
  const files = [];
  for (const entry of entries) {
    const match = LS_TREE_ENTRY.exec(entry);
    if (!match) fail("git_failed", "git ls-tree output had an unrecognized entry", { entry });
    if (match[1] === "blob") files.push(match[2]);
  }
  return files;
}

/**
 * The paths of the files `commit` holds, relative to `workspace`, the way
 * `git ls-files` lists the working tree. A failed listing refuses
 * `git_failed`.
 */
// governs: B-32f943f0
export function filesAtCommit(workspace, commit) {
  const result = runGit(workspace, ["ls-tree", "-r", "-z", commit]);
  if (!result.ok) {
    fail("git_failed", `git ls-tree ${commit} failed: ${(result.stderr || "").trim() || "no output"}`, { commit });
  }
  return parseLsTreeBlobs(result.stdout);
}

/**
 * Whether two declaration texts are the same declaration, ignoring only a
 * trailing run of whitespace (spaces, tabs, blank lines). A declaration's
 * segment runs from its own lead line to the line before the NEXT
 * declaration's lead (see `splitDeclarations`), so it captures whatever
 * blank lines follow it -- an artifact of where that boundary falls, not of
 * the declaration itself. Appending a new declaration after it moves that
 * boundary and changes nothing else, so the previously-last declaration's
 * captured text picks up (or loses) trailing blank lines though its own code
 * never changed; comparing raw text would then mark it changed for no reason
 * S2 or S5 cares about (WORK-0031). Leading and interior whitespace are NOT
 * normalized: those are part of the declaration's own code and a real change
 * to them is a real change.
 */
// governs: B-6dc34a72, B-e5cfcea3
export function sameDeclarationText(a, b) {
  return lf(a).replace(/\s+$/, "") === lf(b).replace(/\s+$/, "");
}

/**
 * The comparison key for a nameless piece -- its own text under
 * `sameDeclarationText`'s trailing-whitespace-insensitive normalization --
 * or `null` for a piece the splitter listed without a text to normalize (a
 * synthetic declaration built without one; see `analysisTextOf`). `null` is
 * the one form this comparison does not recognize, and every caller treats
 * it as "cannot be aligned" rather than guessing.
 */
// governs: none
function namelessTextKey(decl) {
  return typeof decl.text === "string" ? lf(decl.text).replace(/\s+$/, "") : null;
}

/**
 * Which of `afterSplit`'s nameless top-level pieces changed against
 * `beforeSplit`'s, as `{ ok, changed }`. A nameless piece has no name to key
 * a text comparison on, so the two sides are compared as a MULTISET of
 * normalized text, one base occurrence consumed per match: an after-side
 * piece counts as changed when its text matched no remaining base-side
 * occurrence, so a moved-but-otherwise-identical piece reads unchanged (a
 * move is `declarations_reordered`'s question, not this one) and a genuinely
 * new or edited one is named. Each entry carries `index`, the piece's
 * position among the after side's nameless pieces -- the same stable
 * synthetic key the reach graph uses (`namelessKey`) -- and `declaration`,
 * the piece itself.
 *
 * `ok` is `false` when an after-side piece cannot be normalized at all
 * (`namelessTextKey` returned `null`): nothing can be matched, so there is no
 * honest answer about which pieces changed. `changed` then names every
 * after-side nameless piece, the conservative answer, and a caller that can
 * stop narrowing stops (`declarationGrain` returns
 * `nameless_declaration_changed`).
 *
 * This is the one comparison: `declarationGrain`'s grain decision and
 * `changedDeclarations`' classification scope both read it, so the grain and
 * the demand can never disagree about which nameless piece changed.
 */
// governs: B-6dc34a72, B-b8f18de9, B-eb11db28
export function changedNamelessPieces(beforeSplit, afterSplit) {
  const after = namelessDeclsOf(afterSplit);
  const available = new Map();
  for (const decl of namelessDeclsOf(beforeSplit)) {
    const key = namelessTextKey(decl);
    if (key === null) continue;
    available.set(key, (available.get(key) || 0) + 1);
  }
  const changed = [];
  for (let index = 0; index < after.length; index++) {
    const key = namelessTextKey(after[index]);
    if (key === null) {
      return { ok: false, changed: after.map((declaration, position) => ({ index: position, declaration })), removed: [] };
    }
    const remaining = available.get(key) || 0;
    if (remaining > 0) available.set(key, remaining - 1);
    else changed.push({ index, declaration: after[index] });
  }
  // Base pieces no after-side piece consumed were removed (or edited away); a
  // deleted statement still carried its anchor. `available` now holds the
  // unconsumed count per text.
  const removed = [];
  const base = namelessDeclsOf(beforeSplit);
  for (let index = base.length - 1; index >= 0; index--) {
    const key = namelessTextKey(base[index]);
    if (key === null) continue;
    const remaining = available.get(key) || 0;
    if (remaining > 0) {
      available.set(key, remaining - 1);
      removed.unshift({ index, declaration: base[index] });
    }
  }
  return { ok: true, changed, removed };
}

/** Every named declaration's text, keyed by name. */
// governs: none
function namedByName(split) {
  const map = new Map();
  for (const decl of split.declarations) {
    if (decl.name !== null) map.set(decl.name, decl.text);
  }
  return map;
}

/**
 * The order-preserving common subsequence of `beforeKeys` and `afterKeys`,
 * treating each as a multiset: a key repeated N times on one side is matched
 * against up to N occurrences on the other, each matched left-to-right and
 * consumed once, so two DIFFERENT pieces that happen to produce the same key
 * (two nameless statements with identical text, say) are compared position
 * by position rather than collapsed together. Keys present only on one side
 * are dropped from both sequences before comparing order, which is what
 * makes the result "ignore anything added or removed" -- reordering only
 * cares about pieces both versions still have.
 */
// governs: B-6dc34a72
function commonSubsequence(beforeKeys, afterKeys) {
  const afterAvailable = new Map();
  for (const key of afterKeys) afterAvailable.set(key, (afterAvailable.get(key) || 0) + 1);
  const beforeAvailable = new Map();
  for (const key of beforeKeys) beforeAvailable.set(key, (beforeAvailable.get(key) || 0) + 1);

  const beforeConsumed = new Map();
  const before = [];
  for (const key of beforeKeys) {
    const used = beforeConsumed.get(key) || 0;
    if (used < (afterAvailable.get(key) || 0)) {
      before.push(key);
      beforeConsumed.set(key, used + 1);
    }
  }
  const afterConsumed = new Map();
  const after = [];
  for (const key of afterKeys) {
    const used = afterConsumed.get(key) || 0;
    if (used < (beforeAvailable.get(key) || 0)) {
      after.push(key);
      afterConsumed.set(key, used + 1);
    }
  }
  return { before, after };
}

/**
 * `splitDeclarations(text, path)` over a base-commit version, memoized like
 * `oldFileAt`'s own text by `workspace`+`commitish`+`path`: that text cannot
 * change, so neither can its split.
 */
// governs: B-2eb7f810
function getBaseSplit(workspace, commitish, path, text) {
  const key = baseKey(workspace, commitish, path);
  if (baseSplitCache.has(key)) return baseSplitCache.get(key);
  const split = splitDeclarations(text, path);
  baseSplitCache.set(key, split);
  return split;
}

/**
 * `splitDeclarations(text, path)` over a working-tree version, memoized by
 * the text's own content plus the extension `splitDeclarations` branches on
 * -- not by `path` -- so a file rewritten between two calls in the same
 * process (`goal cancel` restoring paths, then writing `goal.md`) is re-split
 * rather than served a stale result, while two calls that see identical
 * bytes still share one split.
 */
// governs: B-2eb7f810
function getWorkingSplit(text, path) {
  const key = `${createHash("sha256").update(text).digest("hex")}\0${extname(path).toLowerCase()}`;
  if (workingSplitCache.has(key)) return workingSplitCache.get(key);
  const split = splitDeclarations(text, path);
  workingSplitCache.set(key, split);
  return split;
}

/**
 * Decides one changed path's grain, per S2's precedence table: the first
 * reason that applies sends the path to file grain, in this order --
 * extension, missing/unreachable base commit, added/deleted, either version
 * failing to split, header, nameless pieces that cannot be aligned at all,
 * declarations_reordered, then declarations_hidden. Anything left over
 * narrows to the named declarations whose text differs (leading comments
 * included) or that exist in only one version, plus each nameless top-level
 * piece whose own text changed.
 *
 * `baseCommit` may be `null` (no base recorded). `path` is repository-
 * relative, matching what `work done --changed` records.
 *
 * `headSource` is `head` (the committed HEAD; the default) or `worktree`.
 * Anything else refuses `invalid_value` before any other decision, including
 * when the later steps would not have read the file.
 *
 * Returns `{ path, grain: "declaration", changed, changed_nameless, before,
 * after }` -- `changed_nameless` holding a `(nameless #N)` key per after-side
 * nameless piece whose text changed, empty when none did -- or
 * `{ path, grain: "file", reason, detail? }`. Never throws for a reason S2
 * lists; a genuine git or filesystem failure (`git_failed` / `read_failed`)
 * still throws, per the codebase's fail-loudly convention -- it is not a
 * grain decision, it is an unanswered question.
 */
/**
 * Collect, deduplicate, and deterministically sort 1-based declaration-boundary
 * spans for declarations with `may_hide_declarations === true` across base and head.
 */
// governs: B-6dc34a72, B-bf86bcf8
function collectOffendingLines(beforeDeclarations, afterDeclarations) {
  const asciiCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const raw = [];
  const collect = (decls, side) => {
    for (const decl of decls || []) {
      if (decl?.may_hide_declarations !== true) continue;
      const line = Number.isInteger(decl.start_line) && decl.start_line >= 1 ? decl.start_line : 1;
      const end_line = Number.isInteger(decl.end_line) && decl.end_line >= line ? decl.end_line : line;
      const kind = typeof decl.kind === "string" && decl.kind.length > 0 ? decl.kind : "unknown";
      const detail = typeof decl.name === "string" && decl.name.length > 0 ? decl.name : "(nameless)";
      raw.push({ side, line, end_line, kind, detail });
    }
  };
  collect(beforeDeclarations, "base");
  collect(afterDeclarations, "head");
  raw.sort((a, b) => (
    a.line - b.line
    || a.end_line - b.end_line
    || (a.side === b.side ? 0 : a.side === "head" ? -1 : 1)
    || asciiCmp(a.kind, b.kind)
    || asciiCmp(a.detail, b.detail)
  ));
  const seen = new Set();
  const offending = [];
  for (const item of raw) {
    const key = `${item.side}\t${item.line}\t${item.end_line}\t${item.kind}\t${item.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    offending.push(item);
  }
  return offending;
}

// governs: B-6dc34a72, B-eb11db28, B-bf86bcf8
export function declarationGrain(workspace, baseCommit, path, headSource = "head") {
  if (headSource !== "head" && headSource !== "worktree") {
    fail("invalid_value", "declarationGrain head source must be head or worktree", { head_source: headSource });
  }
  const probe = splitDeclarations("", path);
  if (!probe.ok && (probe.reason === "not_splittable" || probe.reason === "jsx_not_checkable")) {
    return { path, grain: "file", reason: probe.reason, detail: probe.detail };
  }

  if (!baseCommit) return { path, grain: "file", reason: "no_base_commit" };

  if (!commitReachable(workspace, baseCommit)) {
    return { path, grain: "file", reason: "base_commit_unreachable", detail: { base_commit: baseCommit } };
  }

  const before = oldFileAt(workspace, baseCommit, path);
  const after = newFileAt(workspace, path, headSource);

  // "Absent at the head side" reports deleted_file whether or not it existed
  // at base_commit: a goal can create a path, record it with `work done
  // --changed`, then delete it again before close, so "absent at base and
  // absent at HEAD" is a legitimate deletion, not an unanswerable question.
  if (!after.exists) return { path, grain: "file", reason: "deleted_file" };
  if (!before.exists) return { path, grain: "file", reason: "added_file" };

  // Byte-identical text has no changed declarations: the same input to the
  // same pure, deterministic split can only produce the same output, so this
  // reuses the one split for both sides instead of computing it twice.
  const beforeSplit = getBaseSplit(workspace, baseCommit, path, before.text);
  if (!beforeSplit.ok) {
    return { path, grain: "file", reason: `${beforeSplit.reason}_at_base`, detail: beforeSplit.detail };
  }
  const afterSplit = before.text === after.text ? beforeSplit : getWorkingSplit(after.text, path);
  if (!afterSplit.ok) {
    return { path, grain: "file", reason: `${afterSplit.reason}_now`, detail: afterSplit.detail };
  }

  if (beforeSplit.header !== afterSplit.header) {
    return { path, grain: "file", reason: "header_changed" };
  }

  // A changed nameless piece narrows like a changed named one: its own
  // `// governs:` anchor is what makes the question small, and the contract's
  // "every nameless top-level piece unconditionally" clause (honoured by
  // `reach` and `affectedGovernedIds`) is what keeps it safe. The whole path
  // falls back only when an after-side piece cannot be aligned at all.
  const nameless = changedNamelessPieces(beforeSplit, afterSplit);
  if (!nameless.ok) {
    return { path, grain: "file", reason: "nameless_declaration_changed" };
  }

  const beforeNamed = namedByName(beforeSplit);
  const afterNamed = namedByName(afterSplit);

  // Reordering: comparing declarations by name/text alone says nothing about
  // the ORDER they run in, and order is observable -- temporal dead zone on a
  // `const`/`let` read before its own statement, side effects that fire at
  // module-load time, and import order (a side-effecting import run before
  // another one it depends on). This has to compare EVERY top-level piece
  // together, named and nameless alike, not the two sequences separately: a
  // named declaration and a nameless statement trading places (`var mode =
  // "a"` moving after a nameless `mode = "b"`, or vice versa) changes
  // evaluation order without changing either piece's own name/text sequence
  // in isolation, so a named-only or nameless-only comparison misses it.
  // Comparing only the common subsequence -- pieces present, by this key, in
  // both versions, in the order each version lists them, ignoring any added
  // or removed -- and ignoring order among pieces neither version shares is
  // the safe, simple rule S3 asks for: a reorder anywhere in that shared
  // sequence sends the whole path to file grain rather than risk reach
  // reasoning about declarations as if they still ran in the old order.
  const orderKey = (decl) => (decl.name !== null ? `name:${decl.name}` : `text:${decl.text}`);
  const beforeOrderKeys = beforeSplit.declarations.map(orderKey);
  const afterOrderKeys = afterSplit.declarations.map(orderKey);
  const { before: beforeCommon, after: afterCommon } = commonSubsequence(beforeOrderKeys, afterOrderKeys);
  const reordered = beforeCommon.length !== afterCommon.length
    || beforeCommon.some((key, index) => key !== afterCommon[index]);
  if (reordered) {
    return { path, grain: "file", reason: "declarations_reordered" };
  }

  // Hidden declarations: `may_hide_declarations` (set by `lib/declarations.mjs`,
  // undefined/false until that field lands, treated as false meanwhile) marks
  // a piece the splitter could not fully account for -- a multi-statement
  // piece, an import/reexport/exports line with trailing tokens, or a
  // nameless piece containing var/let/const/function/class tokens -- any of
  // which may bind a top-level name the splitter never listed. `binds_complete:
  // false` already makes THAT declaration always-affected, but it cannot make
  // the *hidden* name's own users affected, because reach never learns that
  // name exists. The only sound answer for a hidden declaration on either
  // side is the same one S2 already gives an unsplittable file: stop
  // narrowing and ask about everything `F(p)` names.
  const offendingLines = collectOffendingLines(beforeSplit.declarations, afterSplit.declarations);
  if (offendingLines.length) {
    return { path, grain: "file", reason: "declarations_hidden", offending_lines: offendingLines };
  }

  // A name present on only one side is always changed (added or removed).
  // Otherwise, compared with `sameDeclarationText`: trailing whitespace is
  // dropped from the comparison because it is an artifact of where the NEXT
  // declaration's lead line falls, not of this declaration's own code
  // (WORK-0031) -- appending a declaration after this one must not mark it
  // changed just because its captured text now ends in different blank
  // lines.
  const names = new Set([...beforeNamed.keys(), ...afterNamed.keys()]);
  const changed = [...names].filter((name) => {
    const beforeText = beforeNamed.get(name);
    const afterText = afterNamed.get(name);
    if (beforeText === undefined || afterText === undefined) return true;
    return !sameDeclarationText(beforeText, afterText);
  }).sort();

  return {
    path,
    grain: "declaration",
    changed,
    changed_nameless: nameless.changed.map((piece) => namelessKey(piece.index)),
    removed_nameless: nameless.removed.map((piece) => piece.declaration),
    before: beforeSplit,
    after: afterSplit,
  };
}

/**
 * A nameless piece has no name for reach to key on, so a stable synthetic key
 * by POSITION among nameless pieces stands for "the same" one across both
 * versions. Position is NOT how change is detected -- a piece that moved
 * without its own text changing reads as unchanged (`changedNamelessPieces`
 * matches text as a multiset; a move is `declarations_reordered`'s question),
 * and a narrowed file's nameless pieces may well differ between versions.
 * The key only has to be stable and collision-free: `(nameless #0)`,
 * `(nameless #1)`, ... can never
 * collide with a real declaration name (`function foo`, `binding bar`, `call
 * baz qux`, `import ./x.mjs`, `reexport ./x.mjs`, `exports` -- none of
 * `classifyDeclaration`'s own name shapes look like this).
 */
// governs: B-18abff70
const NAMELESS_KEY_RE = /^\(nameless #(\d+)\)$/;
// governs: B-18abff70
function namelessKey(index) {
  return `(nameless #${index})`;
}
// governs: B-18abff70
function namelessDeclsOf(split) {
  return split.declarations.filter((decl) => decl.kind === "nameless" || decl.name === null);
}

/**
 * A declaration by name, from one split, or `undefined` if it is not there --
 * or, for a `(nameless #N)` key (see above), the Nth nameless piece in that
 * split, so a nameless statement participates in reach as a real node (WORK-
 * 0025): its own refs count as uses, and a write inside it (`handlers.push
 * (helper)`, ordinary top-level registration code) counts as a write, the
 * same as any named declaration's.
 */
// governs: none
function declByName(split, name) {
  const namelessMatch = NAMELESS_KEY_RE.exec(name);
  if (namelessMatch) return namelessDeclsOf(split)[Number(namelessMatch[1])];
  return declIndexOf(split).get(name);
}

// A linear `find` here was called from inside reach's per-name loops, making
// `status` quadratic in declarations: 77s on one goal, 42s of it this lookup.
// Indexed once per split. First match wins, as `find` did.
// governs: none
const DECL_INDEX = new WeakMap();
// governs: none
function declIndexOf(split) {
  let index = DECL_INDEX.get(split);
  if (!index) {
    index = new Map();
    for (const decl of split.declarations) if (!index.has(decl.name)) index.set(decl.name, decl);
    DECL_INDEX.set(split, index);
  }
  return index;
}

/**
 * Every name a declaration is known by across both versions, PLUS a synthetic
 * key for every nameless piece (by position -- see `namelessKey`) -- the
 * universe S3's reach graph is built over. A nameless piece is seeded into
 * `affected` from the start by `reach` below (unconditionally, as before
 * WORK-0025 too), but it must still be a member of this universe so its own
 * refs and writes are considered when reach asks "what does an affected
 * declaration use or write" -- the fix for a top-level `handlers.push
 * (helper)` silently not making `helper`'s users (whatever reads `handlers`)
 * affected, because nothing was ever checking that nameless statement's own
 * text.
 */
// governs: none
function namedUniverse(before, after) {
  const names = new Set([
    ...before.declarations.filter((decl) => decl.name !== null).map((decl) => decl.name),
    ...after.declarations.filter((decl) => decl.name !== null).map((decl) => decl.name),
  ]);
  const namelessCount = Math.max(namelessDeclsOf(before).length, namelessDeclsOf(after).length);
  for (let i = 0; i < namelessCount; i++) names.add(namelessKey(i));
  return names;
}

/**
 * A name's binds and refs, unioned across both versions. Reach is computed
 * over the union of the two versions' declarations (S3), and this is the safe
 * direction for a declaration that exists, unchanged, in both: if either
 * version's text refers to a bind, or offers one, that counts.
 */
// governs: none
function unionField(before, after, name, field) {
  const beforeDecl = declByName(before, name);
  const afterDecl = declByName(after, name);
  return new Set([...(beforeDecl?.[field] || []), ...(afterDecl?.[field] || [])]);
}

/**
 * `text` with every leading blank line, `//` line comment, and `/* ... *\/`
 * block comment (single- or multi-line) stripped from the front, leaving the
 * declaration's own code starting at its first real line. Used so a keyword
 * check never mistakes comment content for code: a block comment reading
 * "const-correctness: handler is replaced at runtime" directly above a real
 * `let handler = ...` must never make the declaration read as if it began
 * with `const`. Text after the first non-comment content is returned
 * untouched (code can itself legitimately contain `//`/`/* *\/`, which is not
 * this function's business once real code has started).
 */
// governs: B-18abff70
function stripLeadingComments(text) {
  const lines = text.split("\n");
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    let rest = lines[i];
    if (inBlock) {
      const close = rest.indexOf("*/");
      if (close === -1) continue;
      rest = rest.slice(close + 2);
      inBlock = false;
    }
    for (;;) {
      const trimmed = rest.trimStart();
      if (trimmed.startsWith("//")) { rest = ""; break; }
      if (trimmed.startsWith("/*")) {
        const close = trimmed.indexOf("*/", 2);
        if (close === -1) { inBlock = true; rest = ""; break; }
        rest = trimmed.slice(close + 2);
        continue;
      }
      rest = trimmed;
      break;
    }
    if (rest.length) return [rest, ...lines.slice(i + 1)].join("\n");
  }
  return "";
}

/**
 * Whether `name`'s declaration (either version) is a "data binding" -- a
 * top-level `let`/`var` of any kind, or a `const` whose initializer is not a
 * function, class, or arrow/function-expression -- i.e. state, as opposed to
 * a named piece of behavior. Only a `binding`-kind declaration can qualify;
 * `classifyDeclaration` (lib/declarations.mjs) already gives `function` and
 * `class` declarations their own kinds, so a `binding` is always a
 * const/let/var statement. Read by regex over the declaration's own CODE --
 * `decl.text` with leading comments stripped first (`stripLeadingComments`),
 * never over the raw text -- the same source `classifyDeclaration` classified
 * from, rather than a new field on the split, since this module does not
 * touch lib/declarations.mjs. Reading the raw text (leading comments
 * included) would let a comment's own wording decide the keyword -- a
 * regression this module must not have, since it REMOVES reach rather than
 * adding it, unlike every other regex heuristic here.
 */
// governs: B-18abff70
function isDataBinding(before, after, name) {
  const decl = declByName(before, name) || declByName(after, name);
  if (!decl || decl.kind !== "binding") return false;
  const code = stripLeadingComments(decl.text);
  const keyword = code.match(new RegExp(`^(?:export\\s+)?(const|let|var)(?![${ID_CONTINUE_SRC}])`, "u"));
  if (!keyword) return false;
  if (keyword[1] !== "const") return true;
  const afterKeyword = code.slice(keyword[0].length);
  const eq = afterKeyword.indexOf("=");
  if (eq === -1) return true;
  return !looksLikeCallableInitializer(afterKeyword.slice(eq + 1).trimStart());
}

/**
 * Whether a `const`'s initializer text starts with a function expression, a
 * class expression, or an arrow function -- the three shapes S3 excludes from
 * "data binding". Matches only the immediate start of the initializer (an
 * object or array literal that merely *contains* a function, e.g. `const ops
 * = { add: (a, b) => a + b }`, is still data: `ops` itself is not callable).
 */
// governs: B-18abff70
function looksLikeCallableInitializer(initText) {
  if (new RegExp(`^(async\\s+)?function(?![${ID_CONTINUE_SRC}])`, "u").test(initText)) return true;
  if (new RegExp(`^class(?![${ID_CONTINUE_SRC}])`, "u").test(initText)) return true;
  const stripped = initText.replace(/^async\s+/, "");
  if (new RegExp(`^${identifierSource()}\\s*=>`, "u").test(stripped)) return true;
  if (stripped[0] === "(") {
    let depth = 0;
    for (let i = 0; i < stripped.length; i++) {
      if (stripped[i] === "(") depth++;
      else if (stripped[i] === ")") {
        depth--;
        if (depth === 0) return /^\s*=>/.test(stripped.slice(i + 1));
      }
    }
  }
  return false;
}

/**
 * Every bind name any declaration in either version offers -- the universe
 * `stringKeyRefs` below checks a string literal's content against.
 */
// governs: B-18abff70
function allBindNames(before, after) {
  const names = new Set();
  for (const decl of [...before.declarations, ...after.declarations]) {
    for (const bind of decl.binds || []) names.add(bind);
  }
  return names;
}

/**
 * String literals in COMPUTED MEMBER ACCESS -- `[ "name" ]` / `['name']`,
 * whitespace allowed inside the brackets -- whose content is exactly a bind
 * name in `knownBinds`. This is deliberately narrower than "any string that
 * happens to spell a bind name": `handlers["helper"]()` (case H) is a real
 * reference to `helper`, but a call-site label like `define("helper", …)` or
 * a log message, a command name, or any other free-standing string equal to
 * some other declaration's name (`"status"`, `"paths"`) is not -- treating
 * every such string as a reference exploded reach across files where common
 * words double as bind names (a 40-goal replay found the median behaviors
 * asked per close jump from 57 to 169 before this was scoped to brackets).
 * The bracket requirement is what a *lookup* looks like syntactically; a bare
 * string argument is not.
 *
 * Found by regex over raw declaration text, not a real lexer/parser pass.
 * That is acceptable only because it is used exclusively to ADD candidate
 * references: a bracketed string that happens to spell an unrelated bind
 * name can only widen reach, never narrow it, so a false match costs an
 * extra behavior asked about, never a missed one.
 */
// governs: B-18abff70
function stringKeyRefs(decl, knownBinds) {
  const found = new Set();
  if (!decl) return found;
  for (const { value } of bracketStringKeys(analysisTextOf(decl)).values()) {
    if (knownBinds.has(value)) found.add(value);
  }
  return found;
}

/**
 * Every computed member key in `text` that is one constant string, keyed by
 * the offset of its `[`: `{ close, value }`, where `value` is the string the
 * key evaluates to. Read from the LEXER, not by a pattern over raw text, so a
 * key is recognised however it is spelled -- either quote, a no-substitution
 * template, comments or line breaks around it -- and compared by what it
 * evaluates to (`decodeStringKey`), not by its escapes: `obj["\x68elper"]`,
 * a commented `` obj[`hel\x70er`] `` and `obj["helper"]` all look up
 * `helper`. Callers pass the TypeScript-stripped analysis text, so an
 * assertion such as `"helper" as const` is already blank. A template with a
 * substitution, or a bracket holding anything besides the one literal, is not
 * a constant key. Shared by the string-key references reach follows
 * (`stringKeyRefs`) and the mutating calls spelled with a computed key
 * (`memberWritePositions`), so the two cannot disagree about what a key is.
 * Memoized per text.
 */
// governs: B-18abff70
function bracketStringKeys(text) {
  if (!text) return new Map();
  if (BRACKET_KEYS.has(text)) return BRACKET_KEYS.get(text);
  if (BRACKET_KEYS.size >= MASK_CACHE_LIMIT) BRACKET_KEYS.clear();
  const keys = new Map();
  const lexed = lex(text);
  const masked = maskNonCode(text);
  if (lexed.ok && masked !== null) {
    for (let open = masked.indexOf("["); open !== -1; open = masked.indexOf("[", open + 1)) {
      const close = matchingCloserAfter(masked, open);
      if (close === -1) continue;
      const inner = masked.slice(open + 1, close).trim();
      if (inner === "") {
        const inside = lexed.strings.filter((s) => s.pos > open && s.end <= close);
        if (inside.length === 1) keys.set(open, { close, value: decodeStringKey(text.slice(inside[0].pos + 1, inside[0].end - 1)) });
      } else if (inner.length >= 2 && inner.startsWith("`") && inner.endsWith("`") && !inner.slice(1, -1).trim()) {
        const tick = masked.indexOf("`", open + 1);
        keys.set(open, { close, value: decodeStringKey(text.slice(tick + 1, masked.indexOf("`", tick + 1))) });
      }
    }
  }
  BRACKET_KEYS.set(text, keys);
  return keys;
}
// governs: none
const BRACKET_KEYS = new Map();

/**
 * The value of a string literal's body, by the JavaScript escape rules:
 * `\xHH`, `\uHHHH`, `\u{H…}` (any number of hex digits up to U+10FFFF), the
 * single-character escapes, legacy octal (`\150`, valid outside strict mode),
 * a line continuation, and an identity escape. Returns the body unchanged
 * when an escape is malformed, since the language would refuse that source.
 */
// governs: B-18abff70
function decodeStringKey(body) {
  return decodeLiteralBody(body, { legacy: true }) ?? body;
}

/**
 * Every regex-escapable-safe form of a bind name, for building the write
 * patterns below. Bind names are always lexer-read identifiers, never
 * arbitrary text, but this still escapes regex metacharacters defensively
 * rather than assume that stays true forever.
 */
// governs: B-18abff70
function escapeForRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Identifier start/continue by the real Unicode rules, the same sets lib/
// declarations.mjs's own ID_START_RE/ID_CONTINUE_RE use -- not `\w`, which
// is ASCII letters/digits/underscore only and has nothing to say about `π`,
// `état`, or `変数`. Kept as bare character-class source (not a compiled
// RegExp) so every pattern below can splice it into a larger expression.
// governs: B-18abff70
const ID_START_SRC = "\\p{ID_Start}$_";
// governs: B-18abff70
const ID_CONTINUE_SRC = "\\p{ID_Continue}$_\\u200C\\u200D";

/**
 * The regex-fragment source of one full ECMAScript identifier: an ID_START
 * character followed by zero or more ID_CONTINUE characters. Used wherever
 * this file previously matched only `[A-Za-z_$][\w$]*` -- a function name,
 * a bare-arrow parameter, a destructuring target, a property name on a
 * member chain -- so a Unicode identifier in any of those positions is
 * recognized as fully as an ASCII one. Any regex built with this in its
 * source MUST carry the `u` flag: `\p{...}` property escapes throw a
 * SyntaxError without it.
 */
// governs: B-18abff70
function identifierSource() {
  return `[${ID_START_SRC}][${ID_CONTINUE_SRC}]*`;
}

/**
 * The regex-fragment source matching the keyword (or well-known global) `word`
 * only where it stands as a whole token -- neither immediately preceded nor
 * immediately followed by an ID_CONTINUE character. Every keyword anchor in
 * this file (`function`, `catch`, `for`, `const`/`let`/`var`, `delete`,
 * `Object`, `Reflect`, `class`) is built from this rather than from `\bWORD`
 * or `WORD\b`: `\b` is the ASCII `\w` transition, and `\w` has nothing to say
 * about `π`, so `\bfunction` matched the `function` suffix of a method named
 * `πfunction` -- the method's own parameter was then read as an anonymous
 * function's parameter and a genuine module-state write inside it was
 * dropped, the unsafe direction. A boundary built from `\p{ID_Continue}`
 * knows `π` continues an identifier and refuses the match. Same requirement
 * as `identifierSource`: every regex built from this MUST carry the `u`
 * flag.
 */
// governs: B-18abff70
function keywordSource(word) {
  return `(?<![${ID_CONTINUE_SRC}])${word}(?![${ID_CONTINUE_SRC}])`;
}

/**
 * The regex-fragment source matching `name` only where it stands as its own
 * identifier -- neither immediately preceded nor immediately followed by an
 * ID_CONTINUE character. Replaces the ASCII-only `\bNAME\b` (and every
 * half-boundary `\bNAME` / `NAME\b`) this file used to build write patterns
 * from: `\b` is a transition between a `\w` character and a non-`\w`
 * character, and `\w` does not cover `π`, so there is no boundary at all
 * between a space and `π` -- `\bπ\b` matches nothing, ever, which is the
 * unsafe direction (a real write goes undetected). This reproduces the same
 * boundary concept over the real identifier-continue set instead: `state`
 * still refuses to match inside `stateful`, `_state`, or `état` the same
 * way `\b` always did (`_` and letters were already `\w`; `\p{ID_Continue}`
 * covers `é` too), `$`/`_` are still identifier characters on either side,
 * and a Unicode name now gets a real boundary on both sides rather than
 * none. Every regex built from this MUST carry the `u` flag, the same
 * requirement as `identifierSource` above.
 */
// governs: B-18abff70
function nameBoundary(name) {
  const escaped = escapeForRegex(name);
  return `(?<![${ID_CONTINUE_SRC}])${escaped}(?![${ID_CONTINUE_SRC}])`;
}

/**
 * `declText`, same length, with every character inside a string literal, a
 * line or block comment, a regex literal, or the literal TEXT of a template
 * (never the code inside its `${ ... }`, which stays live) replaced by a
 * space -- a newline is left as a newline so a line-based scan downstream
 * never desyncs. Built from ONE pass of the real lexer (`lex`, lib/
 * declarations.mjs) and nothing else -- never a second, regex-driven guess
 * at where a string/comment/regex/template begins and ends. This is what
 * closes the last class of hole in shadow/write resolution: every keyword
 * anchor and write pattern below (`localDeclaratorSpans`,
 * `functionBodySpanBindings`, the `catch` scan, `writeMatchPositions`,
 * `writesBinding`) used to run over RAW `declText`, so `let`, `function`,
 * `catch`, or a write's own syntax spelled inside a string, comment, regex,
 * or template text was indistinguishable from the real thing -- `function
 * mutate() { helper(); const note = "let state;"; state.push(1); }` read
 * the `let state;` INSIDE THE STRING as a real local declarator, and the
 * genuine module-level write `state.push(1)` was silently dropped (the
 * unsafe direction). Masking first, then running every one of those scans
 * over the masked text instead of `declText`, makes that class of phantom
 * match structurally impossible rather than patched case by case.
 *
 * Returns `null` when `declText` does not lex cleanly on its own (should
 * not happen against real declaration text, sliced out of a file that
 * already split). A caller MUST treat `null` as the safe answer for
 * whatever it was about to decide -- "not shadowed" for a shadow check
 * (the write still counts, which only widens reach), "written" for a write
 * check (same bias `writesBinding`'s own docstring already documents) --
 * and must never fall back to scanning `declText` itself.
 */
// governs: B-18abff70
function maskNonCode(declText) {
  // Pure in its text, and asked about the same declaration once per bind name
  // reach considers: memoized so each text is lexed once per process. Bounded
  // so a long-running caller never holds every text it ever masked.
  if (MASK_CACHE.has(declText)) return MASK_CACHE.get(declText);
  if (MASK_CACHE.size >= MASK_CACHE_LIMIT) MASK_CACHE.clear();
  const masked = computeMaskNonCode(declText);
  MASK_CACHE.set(declText, masked);
  return masked;
}
// governs: none
const MASK_CACHE = new Map();
// governs: none
const MASK_CACHE_LIMIT = 8192;

// governs: B-18abff70
function computeMaskNonCode(declText) {
  const lexed = lex(declText);
  if (!lexed.ok) return null;
  const out = declText.split("");
  const blank = (start, end) => {
    for (let i = start; i < end; i++) if (out[i] !== "\n") out[i] = " ";
  };
  for (const s of lexed.strings) blank(s.pos, s.end);
  for (const r of lexed.regexes) blank(r.pos, r.end);
  for (const c of lexed.comments) blank(c.pos, c.end);
  for (const c of lexed.blockComments) blank(c.pos, c.end);
  for (const t of lexed.templateText) blank(t.start, t.end);
  return out.join("");
}

/**
 * The text of the real function/arrow parameter list opening at `openParen`
 * (the index of its `(`), tolerating parentheses NESTED inside it -- a
 * defaulted parameter's own call (`state = make()`), or any other nested
 * expression -- by depth-counting instead of matching up to the first `)`.
 * The first `)` is wrong whenever the list contains one of its own: it ends
 * the scan early, at `make(`'s own close, and drops everything after it --
 * exactly the GAP this replaces (`function f(state = make())` never saw
 * `state` at all). Skips over `'…'`, `"…"`, and `` `…` `` contents while
 * counting, so a `)` spelled inside a default's string or template literal
 * is never mistaken for the list's own close. Returns `{ text, closeIndex }`,
 * or `null` if `declText` never closes the parens it opened (should not
 * happen against a real declaration's text, but this must not scan past the
 * end of the string looking for a close that isn't there).
 */
// governs: B-18abff70
function paramListAt(declText, openParen) {
  let depth = 0;
  for (let i = openParen; i < declText.length; i++) {
    const c = declText[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return { text: declText.slice(openParen + 1, i), closeIndex: i };
    } else if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      i++;
      while (i < declText.length && declText[i] !== quote) {
        if (declText[i] === "\\") i++;
        i++;
      }
    }
  }
  return null;
}

/**
 * Every index in `text` where one of `chars` sits at bracket depth 0
 * (over `(`/`[`/`{`) and outside a `'…'`/`"…"`/`` `…` `` literal -- the
 * shared depth/string scan `stripDefault`, `splitTopLevel`, and the object-
 * pattern property splitter in `targetBindsName` all build on, so "is this
 * `=` or `:` or `,` the one that actually separates two parameter-list
 * tokens, or one sitting inside a nested default, string, or sub-pattern"
 * is answered the same way everywhere instead of three slightly different
 * regexes drifting apart.
 */
// governs: B-18abff70
function topLevelIndices(text, chars) {
  const indices = [];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\") i++;
        i++;
      }
    } else if (depth === 0 && chars.includes(c)) {
      indices.push(i);
    }
  }
  return indices;
}

/**
 * `text` split at every top-level `sep` (see `topLevelIndices`) -- used to
 * pull the comma-separated parameters out of a parameter list, and the
 * comma-separated properties out of one destructured object/array target,
 * without a nested pattern's or default's own commas being mistaken for a
 * boundary between siblings.
 */
// governs: B-18abff70
function splitTopLevel(text, sep) {
  const cuts = topLevelIndices(text, [sep]);
  const parts = [];
  let start = 0;
  for (const idx of cuts) {
    parts.push(text.slice(start, idx));
    start = idx + 1;
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * The text before a parameter's own default value, or all of `text` when it
 * has none. The default marker is the first top-level `=` that is not half
 * of `==`, `===`, `!=`, `!==`, `<=`, `>=`, or `=>` -- so `x = a == b`, whose
 * default expression itself compares two things, still splits at the real
 * marker (leftmost) rather than the comparison beside it, and a defaulted
 * arrow value (`cb = () => {}`) is not mistaken for the parameter's own
 * `=>`. This is the one place a BOUND name can be told apart from a name
 * that only appears inside the default value evaluated for it -- everything
 * `stripDefault` throws away is a reference, never a binding, so
 * `targetBindsName` must run on its result, never on the raw parameter text.
 */
// governs: B-18abff70
function stripDefault(text) {
  for (const idx of topLevelIndices(text, ["="])) {
    const prev = text[idx - 1];
    const next = text[idx + 1];
    if (prev === "=" || prev === "!" || prev === "<" || prev === ">") continue;
    if (next === "=" || next === ">") continue;
    return text.slice(0, idx);
  }
  return text;
}

/**
 * Whether `bindName` is BOUND by `target` -- one comma-separated parameter,
 * or one piece nested inside its destructuring pattern -- as opposed to
 * merely appearing somewhere in its text. A name binds only in one of these
 * positions, checked in this order:
 * - after stripping the target's own default (`stripDefault`): what a
 *   default expression evaluates is a REFERENCE, never a binding, so
 *   `{ a = state }`'s `state` and `x = state`'s `state` are never seen here;
 * - a leading `...rest` names its rest binding directly;
 * - `{ …, key, … }` (no colon) is shorthand: `key` itself is the binding;
 * - `{ …, key: pattern, … }` binds whatever `pattern` binds, recursively --
 *   `key` is a property name being read, never a binding, so `{ state:
 *   alias }` binds only `alias`, and `{ key: state }` binds `state`, which
 *   is the opposite of what a plain substring search over the same text
 *   would conclude for either case;
 * - `[ …, elem, … ]` binds whatever each `elem` binds, recursively, and a
 *   bare comma (an elision hole, `[ , state ]`) contributes nothing;
 * - anything else is a bare identifier binding iff it equals `bindName`.
 * A `target` that starts a bracket it never closes (malformed input) binds
 * nothing here -- the safe bias for this walker is "not a binding", which
 * makes the surrounding write count rather than get silently dropped.
 */
// governs: B-18abff70
function targetBindsName(rawTarget, bindName) {
  let t = stripDefault(rawTarget.trim()).trim();
  if (!t) return false;
  if (t.startsWith("...")) t = t.slice(3).trim();
  if (t.startsWith("{")) {
    if (!t.endsWith("}")) return false;
    for (const rawProp of splitTopLevel(t.slice(1, -1), ",")) {
      const prop = rawProp.trim();
      if (!prop) continue;
      if (prop.startsWith("...")) {
        if (prop.slice(3).trim() === bindName) return true;
        continue;
      }
      const stripped = stripDefault(prop).trim();
      const colonIdx = topLevelIndices(stripped, [":"])[0];
      if (colonIdx === undefined) {
        if (stripped === bindName) return true;
      } else if (targetBindsName(stripped.slice(colonIdx + 1), bindName)) {
        return true;
      }
    }
    return false;
  }
  if (t.startsWith("[")) {
    if (!t.endsWith("]")) return false;
    for (const rawElem of splitTopLevel(t.slice(1, -1), ",")) {
      if (targetBindsName(rawElem, bindName)) return true;
    }
    return false;
  }
  return new RegExp(`^${identifierSource()}$`, "u").test(t) && t === bindName;
}

/**
 * Every function/arrow BODY span in `spans` (from `braceSpans`) mapped to
 * the raw text of the parameter list that OPENS it -- the one place a
 * parameter list is tied to the single body it precedes, replacing the old
 * `isFunctionParameter`, which scanned every parameter list ANYWHERE in a
 * declaration's text and returned one declaration-wide boolean. That
 * declaration-wide answer was the defect: `function outer() { state.push(1);
 * function inner(state) {} }` has a parameter named `state`, but it belongs
 * to `inner`'s body, not `outer`'s -- the write above it is not inside that
 * body and must not be treated as shadowed by it. Tying each parameter list
 * to its own span, and checking a WRITE POSITION's span chain against that
 * one span (see `isLocallyBound`), is what keeps a nested function's
 * parameter from reaching outside the body it binds.
 *
 * Recognizes the same three real parameter-list forms as before, each
 * anchored so it is never confused with a plain function CALL's argument
 * list, which looks identical at the text level (`Reflect.set(store, k, v)`
 * is a call passing `store`, not a declaration of a parameter named `store`):
 * - `function name(...) {` / `function (...) {` -- anchored to the `function`
 *   keyword itself, so a call can never satisfy this regardless of what its
 *   argument list contains;
 * - `(...) => {` -- anchored to what FOLLOWS the closing paren (`=>`), which
 *   a call's argument list is never followed by. `paramListAt` finds each
 *   list's real extent even when it contains its own nested parens (a
 *   defaulted call, say), so `state = make()` is recognized as a parameter
 *   rather than falling through the way a naive single-level match would;
 * - the bare single-identifier arrow `x => {` -- no parens at all, so the
 *   identifier immediately before `=>` is the whole parameter list. Checked
 *   last, and only fills in a span the two paren forms above left unclaimed,
 *   so `(x, y) => {`'s own trailing `y => {}` (the identifier `y` sits
 *   directly before the arrow, same as a real bare-arrow parameter would)
 *   can never overwrite the full `x, y` binding already found for that body.
 *
 * A parameter list only maps to a span when it is immediately (whitespace
 * aside) followed by that span's own opening `{` -- a brace-less arrow body
 * (`x => state.push(x)`) has no span at all, so its parameter is invisible
 * here by construction, which is the safe direction: nothing shadows a write
 * inside an expression body that was never given a span to bind through.
 * Method shorthand (`name(...) { ... }` in an object literal or class body)
 * is likewise never recognized: nothing in `declText`, or in `lex`'s
 * punctuation stream that `braceSpans` is built from, distinguishes that
 * shape from an ordinary call statement followed by an unrelated block, and
 * guessing wrong here would risk the unsafe direction. A method body's
 * parameters are simply never treated as binding anything, so a write inside
 * one is always treated as reaching the module binding -- the one gap this
 * function knowingly leaves; see the file-level note on `isLocallyBound`.
 *
 * Binding position, not "appears in the parameter list text": each
 * top-level comma-separated parameter is checked with `targetBindsName`,
 * which discards default expressions and property keys before matching, so
 * a name read only by a default (`function mutate(x = state) { state.push(1)
 * }`) or used only as a destructuring property key (`{ state: alias }`) is
 * never mistaken for a binding of that name -- getting either wrong drops a
 * real module-level write, which is the direction this function must never
 * err in.
 *
 * Takes `maskedText` -- `declText` run through `maskNonCode` -- never raw
 * declaration text: every anchor below (`function`/`=>`) is a keyword or
 * punctuation search, and over raw text it cannot tell a real function head
 * from the same spelling sitting inert inside a string, comment, regex, or
 * template's literal text (`const s = "function inner(state) {"` must never
 * be read as a real parameter list). `paramListAt`'s own quote-skipping is
 * therefore redundant here, not load-bearing -- everything it might have
 * skipped is already blanked.
 */
/**
 * Whether the keyword-looking token starting at `index` in `maskedText` sits
 * where an object-literal or class-body MEMBER KEY sits, so that it is a
 * method's NAME rather than the keyword itself. `{ function(state) { … } }`
 * and `{ catch(state) { … } }` are valid JavaScript -- a reserved word is a
 * legal property name, and method shorthand puts the name directly before
 * the parameter list -- and `keywordSource` cannot tell them from a real
 * anonymous-function or catch header: the spelling is identical. What
 * differs is what comes BEFORE the name. A member key follows the `{` that
 * opens the literal or class body, the `,` or `;` that ends the previous
 * member, or the `}` that closes the previous method's body (optionally
 * behind an `async`/`static`/`get`/`set` modifier or a generator `*`). A
 * real anonymous function expression never follows any of those: a
 * statement cannot begin with `function(`, so after `{`, `}`, or `;` the
 * only legal reading is a member key. After `,` it may be either a member
 * key (`{ a: 1, function (state) { … } }`) or a callback argument
 * (`f(a, function (state) { … })`, `[a, function (state) { … }]`), and the
 * two are told apart by what the comma sits directly inside: the innermost
 * unclosed bracket before it. Directly inside `{ … }` a comma separates
 * object-literal members (a block statement has no commas of its own), so
 * the header is a key; inside `( … )` or `[ … ]` it separates expressions,
 * so the header is a real one and its parameter shadows like any other.
 * Walking back over the masked text counting brackets is sound because
 * every string, comment, regex, and template text is already blanked, and
 * a comma with no enclosing bracket at all (top-level sequence) falls to
 * the safe side. Walks back over whitespace only, which is enough because
 * `maskedText` has every comment already blanked to spaces. `true` at the
 * very start of the text as well: a header with nothing before it is not
 * an expression this can vouch for.
 */
// governs: B-18abff70
function inPropertyKeyPosition(maskedText, index) {
  let i = index - 1;
  const skipSpace = () => { while (i >= 0 && /\s/.test(maskedText[i])) i--; };
  skipSpace();
  if (i >= 0 && maskedText[i] === "*") { i--; skipSpace(); }
  const modifier = new RegExp(`(?<![${ID_CONTINUE_SRC}])(?:async|static|get|set)$`, "u");
  for (;;) {
    const m = modifier.exec(maskedText.slice(0, i + 1));
    if (!m) break;
    i = m.index - 1;
    skipSpace();
  }
  if (i < 0) return true;
  if (maskedText[i] === ",") return enclosingOpenerBefore(maskedText, i) !== "(" && enclosingOpenerBefore(maskedText, i) !== "[";
  return maskedText[i] === "{" || maskedText[i] === "}" || maskedText[i] === ";";
}

/**
 * The innermost unclosed opening bracket (`{`, `(`, or `[`) before `index`
 * in `maskedText`, or `null` when none encloses it -- found by walking back
 * and counting closers against openers. Sound over MASKED text only: with
 * strings, comments, regexes, and template text blanked, every bracket seen
 * is a real one.
 */
// governs: B-18abff70
function enclosingOpenerBefore(maskedText, index) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    const c = maskedText[i];
    if (c === "}" || c === ")" || c === "]") depth++;
    else if (c === "{" || c === "(" || c === "[") {
      if (depth === 0) return c;
      depth--;
    }
  }
  return null;
}

/**
 * Whether the `catch` token starting at `index` in `maskedText` is a real
 * catch CLAUSE -- one that follows the `}` closing a `try { … }` block --
 * rather than a method named `catch` (`{ catch(state) { … } }`, or in a
 * class body `foo() { } catch(state) { … }`, where the preceding `}` closes
 * the previous METHOD, not a `try`). Walks back over whitespace to the
 * `}`, finds the span it closes, and requires the code immediately before
 * that span's own `{` to end in the keyword `try`. Anything else -- no `}`,
 * a `}` that closes no known span, a `}` whose block is not a `try` -- is
 * not a clause, and the safe reading is that its parameter list binds
 * nothing.
 */
// governs: B-18abff70
function closesTryBlock(maskedText, spans, index) {
  let i = index - 1;
  while (i >= 0 && /\s/.test(maskedText[i])) i--;
  if (i < 0 || maskedText[i] !== "}") return false;
  const span = spans.find((s) => s.end === i);
  if (!span) return false;
  let j = span.start - 1;
  while (j >= 0 && /\s/.test(maskedText[j])) j--;
  return new RegExp(`(?<![${ID_CONTINUE_SRC}])try$`, "u").test(maskedText.slice(0, j + 1));
}

// governs: B-18abff70
function functionBodySpanBindings(maskedText, spans) {
  const spanByStart = new Map();
  spans.forEach((s, idx) => spanByStart.set(s.start, idx));
  const bodySpanAfter = (fromIndex) => spanOpeningAt(maskedText, spanByStart, fromIndex);

  // Each entry carries the parameter list's own text extent (`start`/`end`,
  // the offsets of its `(`/`)`, or of the bare identifier itself) alongside
  // its text -- see `isLocallyBound`, which also treats a write POSITION
  // falling inside a bound span's own parameter-list range as covered: a
  // defaulted parameter's `=` (`state = []`, `state = make()`) is textually
  // indistinguishable from a real assignment to `writeMatchPositions`, so
  // without this a defaulted parameter would still leave its own default
  // expression looking like an uncovered write to the very name it binds.
  const bodyParams = new Map();
  const namedFunctionAnchor = new RegExp(`${keywordSource("function")}\\s*\\*?\\s*${identifierSource()}\\s*\\(`, "gu");
  const anonFunctionAnchor = new RegExp(`${keywordSource("function")}\\s*\\*?\\s*\\(`, "gu");
  for (const anchor of [namedFunctionAnchor, anonFunctionAnchor]) {
    let match;
    while ((match = anchor.exec(maskedText))) {
      // `{ function(state) { … } }` is a METHOD named `function`, not an
      // anonymous function header -- see `inPropertyKeyPosition`. A named
      // header (`function name(`) cannot sit in key position at all (a key
      // is followed by `(`, never by another identifier), so only the
      // anonymous anchor asks.
      if (anchor === anonFunctionAnchor && inPropertyKeyPosition(maskedText, match.index)) continue;
      const openParen = match.index + match[0].length - 1;
      const params = paramListAt(maskedText, openParen);
      if (!params) continue;
      const spanIdx = bodySpanAfter(params.closeIndex + 1);
      if (spanIdx !== undefined) bodyParams.set(spanIdx, { text: params.text, start: openParen, end: params.closeIndex });
    }
  }
  // `(...) =>`: not anchored to a keyword, so every `(` in the text is a
  // candidate opener and only the ones whose matching `)` is immediately
  // (whitespace aside) followed by `=>` are real parameter lists -- a plain
  // call's closing `)` is followed by `;`, `,`, another operator, or nothing
  // of the kind, never `=>`.
  for (let i = 0; i < maskedText.length; i++) {
    if (maskedText[i] !== "(") continue;
    const params = paramListAt(maskedText, i);
    if (!params) continue;
    const arrow = /^\s*=>/.exec(maskedText.slice(params.closeIndex + 1));
    if (!arrow) continue;
    const spanIdx = bodySpanAfter(params.closeIndex + 1 + arrow[0].length);
    if (spanIdx !== undefined) bodyParams.set(spanIdx, { text: params.text, start: i, end: params.closeIndex });
  }
  // Bare single-identifier arrow parameter: `x => {`. There is no
  // destructuring or default possible in this form (either would require
  // parens), so the identifier immediately before `=>` is always the
  // binding itself, never a reference inside one. Only fills a span the
  // paren forms above have not already claimed -- see the docstring. The
  // negative lookbehind rules out a match starting mid-identifier (`xy =>`
  // must not also report `y` as its own bare-arrow parameter) or right
  // after a member-access dot, without consuming a disambiguating character
  // the way an ASCII `[^\w$.]` alternative would have to -- so the match
  // itself, not a captured sub-span, already starts at the identifier's own
  // first character. The `d` flag still recovers that identifier's offsets
  // for callers that want them independent of the match's own extent.
  const bareArrow = new RegExp(`(?:^|(?<![${ID_CONTINUE_SRC}.]))(${identifierSource()})\\s*=>`, "dgu");
  let bare;
  while ((bare = bareArrow.exec(maskedText))) {
    const spanIdx = bodySpanAfter(bare.index + bare[0].length);
    if (spanIdx !== undefined && !bodyParams.has(spanIdx)) {
      const [start, end] = bare.indices[1];
      bodyParams.set(spanIdx, { text: bare[1], start, end: end - 1 });
    }
  }
  return bodyParams;
}

/**
 * Real `{`...`}` block boundaries inside `declText`, from the real lexer's
 * own punctuation stream (`lex`, lib/declarations.mjs) rather than a second,
 * regex-driven scan -- so a brace sitting inside a string, template literal,
 * comment, or regex literal is never mistaken for a block boundary. Returns
 * an array of spans `{ start, end, parent }` (`start`/`end` are the offsets
 * of the opening/closing brace itself; `parent` is the index of the
 * immediately enclosing span, or -1 at the top), or `null` when `declText`
 * does not lex cleanly on its own -- declaration text sliced out of a larger
 * file is always syntactically self-contained in practice, but a caller must
 * still handle the failure case rather than assume it never happens.
 */
// governs: B-18abff70
function braceSpans(declText) {
  const lexed = lex(declText);
  if (!lexed.ok) return null;
  const spans = [];
  const stack = [];
  for (const p of lexed.puncts) {
    if (p.char === "{") {
      spans.push({ start: p.pos, end: declText.length, parent: stack.length ? stack[stack.length - 1] : -1 });
      stack.push(spans.length - 1);
    } else if (p.char === "}") {
      const idx = stack.pop();
      if (idx !== undefined) spans[idx].end = p.pos;
    }
  }
  return spans;
}

/**
 * The span in `spans` whose OWN opening `{` is the first non-whitespace
 * character at or after `fromIndex` -- used to tie something that
 * immediately precedes a block (a parameter list before a function body, a
 * `catch (X)` before its own block) to that block's span itself, rather
 * than to whatever span merely ENCLOSES the text before the brace (which,
 * for `catch (X)`, is the function body the whole `try`/`catch` sits in --
 * not the catch block `X` actually binds). Returns `undefined` when the
 * next non-whitespace character is not `{` at all, or `declText` runs out
 * first.
 */
// governs: B-18abff70
function spanOpeningAt(declText, spanByStart, fromIndex) {
  let i = fromIndex;
  while (i < declText.length && /\s/.test(declText[i])) i++;
  return i < declText.length && declText[i] === "{" ? spanByStart.get(i) : undefined;
}

/**
 * The `{ params, bodySpanIdx }` for a header's own parenthesized clause
 * opening at `openParen` -- the shared "header, then the body span it
 * immediately opens" shape behind both `catch (X) { ... }` and a `for
 * (...) { ... }` / `for await (...) { ... }` loop header: a name bound by
 * the parenthesized clause scopes to the block that immediately follows it,
 * never to whatever span merely ENCLOSES the header text (see
 * `spanOpeningAt`, whose note on `catch (X)` this generalizes to `for`).
 * `params` is the header's own balanced extent from `paramListAt` -- reused
 * as-is, since a `for` header's own nested parens (`for (let i = f(1); ...)`)
 * are exactly the case that balanced scan exists for, and a `catch`
 * parameter list needs the same depth-and-string-aware close. `bodySpanIdx`
 * is the span whose opening `{` is the first non-whitespace character after
 * the header's close, or `undefined` when there is none -- a brace-less loop
 * body (`for (const x of xs) use(x);`) is legal JavaScript and does appear;
 * a brace-less `catch` block does not, but is handled the identical safe way
 * regardless. Returns `null` when `openParen` never closes (malformed
 * input) -- the same safe fallback `paramListAt` itself already gives.
 */
// governs: B-18abff70
function headerBodySpan(maskedText, spanByStart, openParen) {
  const params = paramListAt(maskedText, openParen);
  if (!params) return null;
  const bodySpanIdx = spanOpeningAt(maskedText, spanByStart, params.closeIndex + 1);
  return { params, bodySpanIdx };
}

/**
 * The offset of the `(` opening a `for (...)` or `for await (...)` header
 * immediately (whitespace aside) preceding `pos`, or -1 when `pos` is not
 * positioned right after one. Used to recognize a `const`/`let`/`var`
 * keyword sitting in a `for` header -- `for (const state of items)`,
 * `for (let i = 0; ...)`, `for await (const state of stream)` -- so
 * `localDeclaratorSpans` can scope that declarator to the loop it heads
 * (`headerBodySpan`) instead of the enclosing block its header parentheses
 * happen to sit inside, which is what B-18abff70's `for`-header gap in this
 * function did before: a header sits BEFORE the loop's own `{`, so the
 * innermost span containing it is whatever span encloses the whole `for`
 * statement, not the loop body the declarator is actually scoped to.
 */
// governs: B-18abff70
function forHeaderOpenParenBefore(maskedText, pos) {
  const m = new RegExp(`${keywordSource("for")}(?:\\s+await)?\\s*\\($`, "u").exec(maskedText.slice(0, pos));
  return m ? m.index + m[0].lastIndexOf("(") : -1;
}

/**
 * The innermost span in `spans` that strictly encloses `pos`, or -1 when
 * `pos` sits outside every brace (module scope, or -- inside a single
 * declaration's text -- the scope a parameter default is evaluated in,
 * before the function body's own `{` has even opened).
 */
// governs: B-18abff70
function innermostSpanAt(spans, pos) {
  let best = -1;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (s.start < pos && pos < s.end && (best === -1 || s.start > spans[best].start)) best = i;
  }
  return best;
}

/**
 * Every span enclosing `pos`, from innermost out to the top, as a Set of
 * span indexes -- `-1` (the scope outside every brace) is always a member,
 * the same way module scope sits above every block. Used to ask "is a local
 * declared in THIS span, or one of the blocks wrapping it" without caring
 * how many levels separate them.
 */
// governs: B-18abff70
function spanChainAt(spans, pos) {
  const chain = new Set([-1]);
  let cur = innermostSpanAt(spans, pos);
  while (cur !== -1) {
    chain.add(cur);
    cur = spans[cur].parent;
  }
  return chain;
}

/**
 * The declarator TARGET starting at `start` in `declText` -- a bare
 * identifier, or a balanced `{...}` / `[...]` destructuring pattern -- with
 * the offset just past it. Depth-and-string-aware the same way `paramListAt`
 * is, so a target's own nested brackets or a bracketed string's contents are
 * never mistaken for the target's own close. Returns `null` when `start`
 * is neither an identifier nor a bracket that actually closes -- unparsable,
 * so the caller falls back to the safe bias: a declarator this cannot read
 * binds nothing, and the write it might have shadowed still counts.
 */
// governs: B-18abff70
function declaratorTargetAt(declText, start) {
  const open = declText[start];
  if (open === "{" || open === "[") {
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    for (let i = start; i < declText.length; i++) {
      const c = declText[i];
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) return { text: declText.slice(start, i + 1), end: i + 1 };
      } else if (c === "'" || c === '"' || c === "`") {
        const quote = c;
        i++;
        while (i < declText.length && declText[i] !== quote) {
          if (declText[i] === "\\") i++;
          i++;
        }
      }
    }
    return null;
  }
  const match = new RegExp(`^${identifierSource()}`, "u").exec(declText.slice(start));
  return match ? { text: match[0], end: start + match[0].length } : null;
}

/**
 * The offset just past one declarator's own extent, scanning forward from
 * `from` (the position right after its target) -- past an `= initializer`
 * when there is one, all the way to the first top-level `,` (a sibling
 * declarator follows, `let a = 1, { b } = c;`) or `;` (the statement ends),
 * or to the point where depth would go NEGATIVE (the enclosing block's own
 * closing brace, met when the last statement in a block has no `;` at all
 * thanks to ASI). Depth is counted fresh from `from`, the same reasoning
 * `paramListAt` and `functionBodySpanBindings` rely on for a parameter
 * list's own extent: a declarator's initializer is always balanced within
 * itself, so this reaches exactly the real boundary without needing the
 * surrounding text's own nesting depth at all. Works whether or not there is
 * an initializer -- `let x;` scans straight to its `;` the same way.
 */
// governs: B-18abff70
function declaratorExtentEnd(declText, from) {
  let depth = 0;
  for (let i = from; i < declText.length; i++) {
    const c = declText[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      i++;
      while (i < declText.length && declText[i] !== quote) {
        if (declText[i] === "\\") i++;
        i++;
      }
    } else if (depth === 0 && (c === "," || c === ";")) {
      return i;
    }
  }
  return declText.length;
}

/**
 * Every `const`/`let`/`var` declarator statement's target(s) mapped to the
 * span each one binds into -- the local-declarator counterpart of
 * `functionBodySpanBindings`, differing in exactly one respect: a declarator
 * sits INSIDE the block it shadows (not just before it, the way a parameter
 * list precedes the body it opens), so the span it binds is the one
 * CONTAINING the keyword itself (`innermostSpanAt` on the keyword's own
 * position), never one it opens.
 *
 * A multi-declarator statement (`let a = 1, { state } = o;`) is walked
 * target by target at the statement's own top level, using
 * `declaratorExtentEnd` to step over each one's initializer to find the
 * next sibling -- exactly the way a parameter list's top-level commas
 * separate siblings, because a declarator list and a parameter list are the
 * same shape (comma-separated `target [= initializer]` entries).
 *
 * Each target is handed to `targetBindsName` -- the SAME binding-position
 * walker a parameter list is checked with, not a second definition of
 * "binds the name" that happens to agree with the first on easy cases. A
 * property key never binds (`const { state: alias } = source` binds only
 * `alias`; `const { key: state } = source` binds `state`, the reverse of
 * what a substring search over either text would answer), while a
 * shorthand, a defaulted property, an elision-skipped array slot, a rest
 * element, and a nested pattern all bind exactly as they do in a parameter
 * list. This closes the regex hole the old destructuring patterns left: a
 * substring match of `\bNAME\b` inside `{...}` could not distinguish a
 * property key from a binding, and so read `const { state: alias } =
 * source` as declaring a local `state`, dropping the real module write that
 * followed it -- the unsafe direction.
 *
 * Takes `maskedText` -- `declText` run through `maskNonCode` -- never raw
 * declaration text: `keywordAnchor` is a bare keyword search, and over raw
 * text a `const`/`let`/`var` spelled inside a string, comment, regex, or
 * template's literal text reads exactly like a real declarator. This is
 * the GAP that dropped a module write for good: `const note = "let
 * state;"; state.push(1)` read the `let state;` INSIDE THE STRING as a real
 * local, shadowing the write that followed it (B-18abff70).
 *
 * One exception to "the span CONTAINING the keyword": a declarator whose
 * keyword is immediately (whitespace aside) preceded by `for (` or
 * `for await (` (`forHeaderOpenParenBefore`) sits in the loop's own header,
 * before the loop body's `{` has even opened -- `for (const state of items)
 * { ... }`'s `state` is scoped to the LOOP, not to whatever block merely
 * encloses the whole `for` statement. That block is what plain
 * `innermostSpanAt` on the keyword's position would return, and was the GAP
 * this closes: a genuine module-level write sitting AFTER the loop read as
 * shadowed by a `for`-header local that never reached past the loop at all.
 * Such a declarator is instead bound to the span `headerBodySpan` finds
 * opening at the header's own closing paren -- the loop body itself -- and
 * its full header range (the header's own open paren through
 * `headerBodySpan`'s `params.closeIndex`, returned alongside as
 * `headerRanges`) is recorded too, so a write inside the header itself
 * (`for (let state = 0; state < 3; state++)`'s own `state++`) is also
 * covered without needing a span at all: the header is not enclosed by the
 * body span it precedes. A `for` header with NO braced body
 * (`for (const state of items) use(state);`) binds NOTHING for that
 * declarator -- the safe side, since there is no span to scope it to and
 * guessing one would risk the unsafe direction.
 */
// governs: B-18abff70
function localDeclaratorSpans(maskedText, spans, spanByStart, bindName) {
  const localSpans = new Set();
  const headerRanges = [];
  const keywordAnchor = new RegExp(`${keywordSource("(?:const|let|var)")}\\s+`, "gu");
  let match;
  while ((match = keywordAnchor.exec(maskedText))) {
    const forOpenParen = forHeaderOpenParenBefore(maskedText, match.index);
    let span;
    let headerRange = null;
    if (forOpenParen === -1) {
      span = innermostSpanAt(spans, match.index);
    } else {
      const header = headerBodySpan(maskedText, spanByStart, forOpenParen);
      if (header && header.bodySpanIdx !== undefined) {
        span = header.bodySpanIdx;
        headerRange = { start: forOpenParen, end: header.params.closeIndex };
      }
      // else: brace-less loop body, or a header that never closes -- `span`
      // stays undefined, so the loop below finds no binding for this
      // declarator at all (the safe side named in the docstring above).
    }
    let pos = match.index + match[0].length;
    while (pos < maskedText.length) {
      const target = declaratorTargetAt(maskedText, pos);
      if (!target) break;
      if (span !== undefined && targetBindsName(target.text, bindName)) {
        localSpans.add(span);
        if (headerRange) headerRanges.push(headerRange);
      }
      const extentEnd = declaratorExtentEnd(maskedText, target.end);
      if (maskedText[extentEnd] !== ",") break;
      pos = extentEnd + 1;
      while (pos < maskedText.length && /\s/.test(maskedText[pos])) pos++;
    }
  }
  return { localSpans, headerRanges };
}

/**
 * Whether EVERY write `writeMatchPositions` finds for `bindName` in
 * `declText` falls under a local of that name rather than the module-level
 * binding -- one scope resolution walked per write position, in place of
 * two separate checks (a declaration-wide "does some parameter list
 * anywhere bind this name" boolean, tested once for the whole declaration
 * and OR'd with a block-local containment check). The declaration-wide
 * parameter check was the defect: `function outer() { state.push(1);
 * function inner(state) {} }` has a parameter named `state`, but it belongs
 * to `inner`'s body, not `outer`'s -- the write above it is not inside that
 * body and must still count as reaching the module binding.
 *
 * The one model, applied independently to each write position `pos`: walk
 * `pos`'s own chain of enclosing spans (`spanChainAt`, innermost first, real
 * brace positions from `braceSpans` over the lexer's own punctuation
 * stream -- never "declared anywhere in the text"). `pos` is shadowed iff
 * SOME span in that chain binds `bindName`, where a span binds it when
 * either:
 * - it CONTAINS a `const`/`let`/`var`/`catch` declarator that binds
 *   `bindName` in BINDING POSITION -- the same rule a parameter is judged
 *   by (`targetBindsName`, via `localDeclaratorSpans`): a property key never
 *   binds, so `const { state: alias } = source` shadows only `alias`, never
 *   `state` -- at that span's own depth, containment only, never declaration
 *   order (a `let` two lines below a write does not retroactively shadow it,
 *   and this function does not check position either); a plain block, and
 *   every block nested inside it, is shadowed this way, but never a sibling
 *   block and never anything outside it; or
 * - it is a function/arrow BODY span whose own immediately-preceding
 *   parameter list binds `bindName` in BINDING POSITION (bare, defaulted,
 *   destructured, or rest -- `targetBindsName`; a name read only by a
 *   default expression, or used only as a destructuring property key, is
 *   not a parameter and does not shadow anything) -- `functionBodySpanBindings`
 *   maps each such span to its own parameter-list text, so this binds ONLY
 *   that one body, never the declaration enclosing it or a sibling body,
 *   because it is never a member of any other span's chain; OR the write
 *   position sits inside that same bound parameter list's own text range
 *   (`functionBodySpanBindings`'s `start`/`end`) -- a defaulted parameter's
 *   `=` (`state = []`, `state = make()`) is textually indistinguishable
 *   from a real assignment to `writeMatchPositions`, so without this a
 *   defaulted parameter would leave its own default expression looking like
 *   an uncovered write to the very name it binds.
 * `declText` is considered locally bound only when EVERY write position is
 * shadowed this way -- one uncovered write means the module-level binding is
 * still reached, so the whole declaration must not be skipped: treating a
 * nested block's or function's local as covering writes outside it would
 * drop a real module-level write; treating a real shadow as absent only
 * costs one false "write", which is safe here specifically because S3 only
 * ever asks about MORE behaviors from it.
 *
 * When `declText` fails to lex on its own (should not happen against real
 * declaration text), this returns `false` -- not locally bound -- rather
 * than falling back to an unscoped "declared anywhere" match, which is what
 * actually created the false-shadow directions fixed here; a `catch (X)`
 * binding, being scoped to the whole `catch` block by the parameter list
 * rather than a later declarator position, is checked with the same
 * `targetBindsName` binding-position walker a declarator or a real function
 * parameter is judged by -- `catch ({ state: alias })` shadows only `alias`,
 * never the property key `state` -- and is otherwise handled by the same
 * span containment as any other local. A method-shorthand body's parameters are
 * never recognized as binding anything (see `functionBodySpanBindings`), and
 * a brace-less arrow parameter (`x => state.push(x)`) has no body span to
 * bind through -- both fall to the safe, still-reached side. The one
 * residual this still leaves is the alias write (`const c = registry;
 * c.push(x)`), documented on `writesBinding` below and in
 * behavior-policy.md.
 *
 * Every scan in this function -- `writeMatchPositions`, `functionBodySpan
 * Bindings`, `localDeclaratorSpans`, and the `catch` anchor below -- runs
 * over `maskedText` (`declText` through `maskNonCode`), never over
 * `declText` itself: this is the last class of hole B-18abff70 closes.
 * `maskNonCode` blanks every string, comment, regex, and template-text
 * range using the real lexer's own boundaries, so a keyword or write
 * spelled inside one of those (`const note = "let state;"; state.push(1)`)
 * can never be read as real code. `maskNonCode` returning `null` (declText
 * does not lex on its own) is folded into the SAME "not locally bound"
 * answer this function already gives on lex failure -- the safe direction,
 * since it only widens reach. `braceSpans` is the one exception: it already
 * re-lexes `declText` itself and correctly ignores braces inside a string/
 * comment/regex/template on its own, so it is unaffected by this gap and is
 * still called with the real `declText`; masked or raw text yields
 * identical brace positions either way, since masking never changes length.
 *
 * `declText` itself must already be TYPE-STRIPPED for a TypeScript
 * declaration -- `analysisTextOf(decl)`, never `decl.text` -- or a
 * parameter's or local's own type annotation (`state: string[]`) reads as
 * something other than the bare identifier or pattern this function's
 * binding-position walk expects, and a real shadow goes unrecognized (the
 * same safe-but-wrong direction as any other miss here: the write still
 * counts, so reach only widens). The one caller, `declarationWritesDirectly`,
 * is the only place that decides which text this sees.
 */
// governs: B-18abff70
function isLocallyBound(declText, bindName) {
  const maskedText = maskNonCode(declText);
  if (maskedText === null) return false;
  const writePositions = writeMatchPositions(maskedText, bindName, declText);
  if (writePositions.length === 0) return false;
  const spans = braceSpans(declText);
  if (!spans) return false;
  const spanByStart = new Map();
  spans.forEach((s, idx) => spanByStart.set(s.start, idx));

  const bodyParams = functionBodySpanBindings(maskedText, spans);
  const bindingBodySpans = new Set();
  const bindingParamRanges = [];
  for (const [spanIdx, params] of bodyParams) {
    if (!splitTopLevel(params.text, ",").some((p) => targetBindsName(p, bindName))) continue;
    bindingBodySpans.add(spanIdx);
    // A defaulted parameter's own `=` (`state = []`, `state = make()`) reads
    // exactly like a real assignment to `writeMatchPositions` -- a write
    // position landing inside the parameter list THAT BINDS bindName is the
    // default expression establishing the binding, never a write to
    // anything module-level, so it counts as covered the same as one inside
    // the body itself.
    bindingParamRanges.push(params);
  }

  // `const`/`let`/`var` declarators (plain or destructured): the DECLARATION
  // itself sits inside the block it shadows, so the innermost span
  // enclosing the keyword is that block -- unlike `catch (X)` below, and
  // unlike a `for`-header declarator (`for (const state of items)`), both of
  // whose parameter/header lists sit BEFORE their own block even opens.
  // Judged in BINDING POSITION by `localDeclaratorSpans` (`targetBindsName`
  // underneath), the same rule a real parameter is judged by -- not a
  // substring match over the pattern's text, which cannot tell a property
  // key from a binding. `localDeclaratorSpans` itself recognizes the
  // `for`-header case and returns that header's own text range alongside
  // (`headerRanges`) for the same reason `bindingParamRanges` exists below --
  // a write inside the header (`state++` in a classic `for` loop's own
  // update clause) is covered directly, without a span to chain through.
  const { localSpans: localSpanSet, headerRanges: forHeaderRanges } = localDeclaratorSpans(
    maskedText,
    spans,
    spanByStart,
    bindName,
  );
  const localSpans = [...localSpanSet];
  // `catch (X) { … }`: `X` is bound by the parameter list before the block,
  // the same relationship a function parameter has to its body -- so its
  // own block is found the same way, through `headerBodySpan` on what
  // immediately follows the parameter list's own close, never
  // `innermostSpanAt` on the match itself (which would resolve to whatever
  // span merely ENCLOSES the `catch (X)` text -- the surrounding function
  // body, not the catch block `X` actually binds -- and wrongly shadow a
  // write sitting after the `catch` block closes). `paramListAt`, via
  // `headerBodySpan`, gives the catch parameter's own depth-and-string-aware
  // extent (a pattern, same as a real parameter list), and `targetBindsName`
  // judges it in binding position -- `catch ({ state: alias })` binds
  // `alias`, never the property key `state`. Anchored over `maskedText`,
  // same as every other scan here -- `catch` spelled inside a string or
  // comment must never be read as a real catch clause.
  const catchAnchor = new RegExp(`${keywordSource("catch")}\\s*\\(`, "gu");
  let catchMatch;
  while ((catchMatch = catchAnchor.exec(maskedText))) {
    // `{ catch(state) { … } }` is a METHOD named `catch`; a real clause
    // follows the `}` of a `try` block and nothing else -- see
    // `closesTryBlock`.
    if (!closesTryBlock(maskedText, spans, catchMatch.index)) continue;
    const openParen = catchMatch.index + catchMatch[0].length - 1;
    const header = headerBodySpan(maskedText, spanByStart, openParen);
    if (!header || !targetBindsName(header.params.text, bindName)) continue;
    if (header.bodySpanIdx !== undefined) localSpans.push(header.bodySpanIdx);
  }
  if (bindingBodySpans.size === 0 && localSpans.length === 0) return false;
  return writePositions.every((pos) => {
    if (bindingParamRanges.some((r) => pos >= r.start && pos <= r.end)) return true;
    if (forHeaderRanges.some((r) => pos >= r.start && pos <= r.end)) return true;
    const chain = spanChainAt(spans, pos);
    return [...bindingBodySpans].some((span) => chain.has(span)) || localSpans.some((span) => chain.has(span));
  });
}

/**
 * Whether `declText` contains something that WRITES to `bindName` -- S3's
 * narrower trigger for shared-state reach (see `reach` below): a data
 * binding's users are only re-closed from it when some other affected
 * declaration actually mutates it, not merely reads it. Recognizes:
 * - a plain or compound assignment (`X = …`, `X += …`, … every arithmetic,
 *   bitwise, shift, and logical-assignment operator), explicitly excluding
 *   `==`, `===`, and `=>` so a comparison or arrow function is never misread
 *   as a write;
 * - `X++`/`++X`/`X--`/`--X`, including on a member chain (`X.a++`, `++X[k]`);
 * - a member or chained-member assignment (`X.a = …`, `X[k] = …`, `X.a.b += …`,
 *   `X?.a = …`), any depth deep (`X.a.b.c.push(...)`), optional chaining
 *   (`?.`) allowed anywhere in the chain, and a computed key that itself
 *   contains brackets (`X[keys[0]] = …`, `X[a[b[0]]].c = …`) -- the chain is
 *   WALKED over balanced brackets by `memberWritePositions`, never matched
 *   by a regex that stops at the first `]`;
 * - a mutating method call, anywhere on a member chain off X (`X.push(`,
 *   `X.items.push(`, `X?.push(`): `pop`, `shift`, `unshift`, `splice`, `sort`,
 *   `reverse`, `fill`, `copyWithin`, `set`, `add`, `delete`, `clear`;
 * - a destructuring ASSIGNMENT (not a declaration) with X as a target at
 *   any depth: `[X] = …`, `({ X } = …)`, `({ x: { X } } = …)`, `[[X]] = …`
 *   -- found by `destructuringWritePositions` walking the balanced pattern
 *   in binding position (a property KEY named X or a default reading X is
 *   not a target), excluded when immediately preceded by `const`/`let`/
 *   `var`, which is a declaration, not a write to the outer X;
 * - `for (X of …)` / `for (X in …)`, the bare (no `const`/`let`/`var`) form;
 * - `delete X.…` / `delete X[…]`;
 * - `Object.assign(X, …)`, `Reflect.set(X, …)`, `Object.defineProperty(X, …)`.
 *
 * Found by regex, not a real parser pass -- but never over raw declaration
 * text: `writesBinding` and `writeMatchPositions` below always run these
 * patterns against `maskNonCode`'s masked text, so `X.push(` spelled inside
 * a string, comment, regex, or template's literal text (`const s =
 * "state.push(1)"`) is blanked before either ever sees it and is correctly
 * not a write. Before that masking existed, a false positive here could
 * only ADD reach; that bias is no longer being relied on to cover this
 * class -- masking removes it outright rather than leaving it as a
 * tolerated over-ask.
 *
 * `X` itself is matched with `nameBoundary`, not `\b` -- identifier matching
 * throughout this module is Unicode-aware: a bind name matches only where it
 * stands as its own identifier, bounded by the absence of an ID_Continue
 * character on either side, never by the ASCII-only `\w` boundary `\b`
 * tests. `π.push(2)` is recognized as a write to `π` the same way
 * `state.push(2)` is recognized as a write to `state`; see `nameBoundary`'s
 * own docstring for why `\b` cannot do this.
 *
 * **Known residual, not fixed here**: a write through an alias --
 * `const c = registry; c.push(x)` -- is invisible to this regex, since
 * nothing in `c`'s own text spells `registry`. Reach still narrows past this
 * one silently; certification should check for aliased mutation by hand
 * until it is closed. A destructured or defaulted PARAMETER shadowing X
 * (`function f({ X } = {})`, `function f(X = [])`) is NOT a residual here --
 * `isLocallyBound` recognizes both, through `isFunctionParameter` above, and
 * a mutating call on that local is correctly kept off the module binding.
 * See behavior-decision-tree.md, behavior-policy.md, and
 * file-grain-behaviors.md, which name the alias-write residual.
 */
// governs: B-18abff70
function writePatternsFor(bindName, flags = "") {
  const name = nameBoundary(bindName);
  // `nameBoundary` embeds `\p{...}` property escapes, which require the `u`
  // flag or throw a SyntaxError -- added here rather than trusting every
  // caller to remember it.
  const u = flags.includes("u") ? flags : `${flags}u`;
  return [
    // Plain and compound assignment, increment/decrement, member-chain
    // assignment (`X.a = …`, `X[k] = …`, `X[keys[0]] = …`) and mutating
    // method calls (`X.items.push(`) are NOT regexes here: they are found by
    // `memberWritePositions`, which walks the member chain over balanced
    // brackets -- a regex over `\[[^\]]*\]` could only ever see one level of
    // computed key.
    // A destructuring assignment target (`[X] = …`, `({ x: { X } } = …)`) is
    // NOT a regex here: it is found by `destructuringWritePositions`, which
    // walks the balanced pattern and asks `targetBindsName` -- a regex over
    // `[^{}]*` could only ever see one level of nesting.
    // for (X of …) / for (X in …), bare (no declarator keyword).
    new RegExp(`${keywordSource("for")}\\s*\\(\\s*${name}\\s+(?:of|in)\\s`, u),
    // delete X.prop / delete X[expr]
    new RegExp(`${keywordSource("delete")}\\s+${name}\\s*(?:\\.|\\[)`, u),
    // Object.assign(X, …) / Reflect.set(X, …) / Object.defineProperty(X, …)
    new RegExp(`${keywordSource("Object")}\\.assign\\s*\\(\\s*${name}`, u),
    new RegExp(`${keywordSource("Reflect")}\\.set\\s*\\(\\s*${name}`, u),
    new RegExp(`${keywordSource("Object")}\\.defineProperty\\s*\\(\\s*${name}`, u),
  ];
}

/**
 * Masks `declText` itself (see `maskNonCode`) before testing the write
 * patterns, so a write's own syntax spelled inside a string, comment,
 * regex, or template's literal text is never mistaken for a real one
 * (`const s = "state.push(1)"` writes nothing). When `declText` does not
 * lex on its own, this returns `true` -- the same safe bias this function's
 * own docstring above already documents for a plain false positive: unable
 * to rule a write out, it counts as one, which can only ADD reach, never
 * drop it. Callers that already hold a masked copy of the SAME text (
 * `isLocallyBound`, via `declarationWritesDirectly`'s use of both) should
 * prefer that copy directly rather than calling this and masking twice; this
 * entry point exists for `declarationWritesDirectly`'s own direct check.
 * Like `isLocallyBound`, `declText` must already be the TYPE-STRIPPED text
 * for a TypeScript declaration (`analysisTextOf(decl)`) -- a raw annotation
 * is not itself a write, but stripping never changes where a real write sits
 * relative to it, so this is about `isLocallyBound` seeing the same shape,
 * not about this function's own patterns matching differently.
 */
// governs: B-18abff70
function writesBinding(declText, bindName) {
  const maskedText = maskNonCode(declText);
  if (maskedText === null) return true;
  return writePatternsFor(bindName).some((re) => re.test(maskedText))
    || memberWritePositions(maskedText, bindName, declText).length > 0
    || destructuringWritePositions(maskedText, bindName).length > 0;
}

// governs: B-18abff70
const ASSIGN_OPERATOR_AT_START = /^(?:\*\*=|>>>=|<<=|>>=|&&=|\|\|=|\?\?=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|=(?!=)(?!>))/;
// governs: B-18abff70
const MUTATING_METHODS = "push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|set|add|delete|clear";
// governs: B-18abff70
const MUTATING_CALL_AT_START = new RegExp(`^\\??\\.\\s*(?:${MUTATING_METHODS})\\s*\\(`, "u");
// A computed key naming a mutating method -- read by `bracketStringKeys`, so it
// is recognised by the value it evaluates to however it is spelled: `["push"]`,
// `['\x70ush']`, `` [`splice`] ``, comments around it.
// governs: B-18abff70
const MUTATING_KEY_NAMES = new Set(MUTATING_METHODS.split("|"));

/**
 * Every offset in `maskedText` where `bindName` starts a write THROUGH ITSELF
 * or a member chain off itself: a plain or compound assignment (`X = …`, `X
 * += …`, every arithmetic, bitwise, shift and logical-assignment operator,
 * never `==`/`===`/`=>`), `X++`/`++X`/`X--`/`--X`, a member or chained-member
 * assignment (`X.a = …`, `X[k] = …`, `X.a.b += …`, `X?.a = …`), or a mutating
 * method call anywhere on the chain (`X.push(`, `X.items.push(`, `X?.push(`).
 * Found by WALKING, not by regex: from each occurrence of the name (bounded
 * by `nameBoundary`), the chain is consumed one segment at a time -- `.id`,
 * `?.id`, or `[ … ]`/`?.[ … ]` to its BALANCED closer, found by counting
 * brackets over the masked text -- and only then is the text that follows
 * asked whether it is an assignment operator, `++`/`--`, or a mutating call;
 * prefix `++`/`--` is read behind the name. The regex fragment this replaces
 * (`\[[^\]]*\]`) stopped at the first `]`, so a computed key that itself
 * contained brackets (`state[indexes[0]] = 1`) was not a write at all --
 * the unsafe direction. A name that only appears INSIDE another chain's key
 * (`other[state[0]] = 1`) is followed by `]`, not by an operator, and is
 * correctly not a write to it.
 *
 * A mutating call spelled with a COMPUTED key -- `X["push"](1)`,
 * `X.items['splice'](0, 1)` -- is the dot form in other clothes and counts
 * the same way: a bracket segment whose content is exactly one string
 * literal naming a mutating method, followed by `(`, is a write. That
 * content has to be read from `sourceText` (the declaration's own text,
 * same length and offsets as `maskedText`) because the mask blanks every
 * character of a string literal, quotes included; a caller with no original
 * text passes none and the computed form is simply not recognized there.
 */
// governs: B-18abff70
function memberWritePositions(maskedText, bindName, sourceText = null) {
  const positions = [];
  const nameRe = new RegExp(nameBoundary(bindName), "gu");
  let match;
  while ((match = nameRe.exec(maskedText))) {
    const start = match.index;
    let i = start + match[0].length;
    const skipSpace = () => { while (i < maskedText.length && /\s/.test(maskedText[i])) i++; };
    for (;;) {
      skipSpace();
      let j = i;
      if (maskedText[j] === "?" && maskedText[j + 1] === ".") j += 2;
      else if (maskedText[j] === ".") j += 1;
      else if (maskedText[j] === "[") j += 0;
      else break;
      while (j < maskedText.length && /\s/.test(maskedText[j])) j++;
      if (maskedText[j] === "[") {
        const close = matchingCloserAfter(maskedText, j);
        if (close === -1) break;
        if (sourceText !== null && MUTATING_KEY_NAMES.has(bracketStringKeys(sourceText).get(j)?.value)
          && /^\s*\(/.test(maskedText.slice(close + 1))) { positions.push(start); break; }
        i = close + 1;
        continue;
      }
      if (j === i) break;
      const ident = new RegExp(`^${identifierSource()}`, "u").exec(maskedText.slice(j));
      if (!ident) break;
      if (MUTATING_CALL_AT_START.test(maskedText.slice(i))) { positions.push(start); break; }
      i = j + ident[0].length;
    }
    skipSpace();
    const rest = maskedText.slice(i);
    if (ASSIGN_OPERATOR_AT_START.test(rest) || rest.startsWith("++") || rest.startsWith("--")) { positions.push(start); continue; }
    let k = start - 1;
    while (k >= 0 && /\s/.test(maskedText[k])) k--;
    if (k >= 1 && ((maskedText[k] === "+" && maskedText[k - 1] === "+") || (maskedText[k] === "-" && maskedText[k - 1] === "-"))) positions.push(start);
  }
  return [...new Set(positions)];
}

/**
 * The offset of the closing bracket matching the opener at `openIndex` in
 * `maskedText`, or `-1` when the brackets do not balance. Counts `{`/`(`/`[`
 * against `}`/`)`/`]` walking forward; sound over MASKED text only.
 */
// governs: B-18abff70
function matchingCloserAfter(maskedText, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < maskedText.length; i++) {
    const c = maskedText[i];
    if (c === "{" || c === "(" || c === "[") depth++;
    else if (c === "}" || c === ")" || c === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Every offset in `maskedText` where a DESTRUCTURING ASSIGNMENT binds
 * `bindName` -- `[X] = …`, `({ X } = …)`, and at any depth: `({ x: { X } } =
 * source)`, `[[X]] = source`, `({ a: [ , X ] } = s)`. Found structurally, not
 * by regex: each `=` that is a plain assignment (not `==`/`===`/`=>`, not the
 * tail of a compound operator or comparison) and whose left side, whitespace
 * aside, ends in `}` or `]` names a pattern; the pattern's opener is found by
 * walking back over balanced brackets (sound over MASKED text, where every
 * bracket is real), and `targetBindsName` -- the same binding-position
 * walker a parameter or declarator is judged by -- decides whether the
 * pattern binds `bindName` anywhere inside it, discarding property keys and
 * default expressions on the way. A pattern preceded by `const`/`let`/`var`
 * is a DECLARATION, not a write, and is skipped (it is a local declarator,
 * handled by `localDeclaratorSpans`). Returns the opener's offset, which sits
 * in the same block as the `=` itself, so `isLocallyBound`'s span check reads
 * the write where it actually is. The one-level regexes this replaces
 * (`\{[^{}]*X[^{}]*\}\s*=`) could not cross a nested bracket, so a write to
 * module state through a nested pattern was silently dropped -- the unsafe
 * direction.
 *
 * A `[` that closes a member chain is a computed key, not a pattern:
 * `env[NAME] = "1"` writes `env`, never `NAME` (B-18abff70). So a `[` opener
 * whose previous code character is an identifier that is not a keyword, or a
 * `]`, is skipped -- `memberWritePositions` already reads that write as one
 * to the object. Anything else before `[` (a `)`, `}`, operator, keyword, or
 * nothing) still reads as a pattern, the safe direction.
 */
// governs: B-18abff70
function destructuringWritePositions(maskedText, bindName) {
  const positions = [];
  const declaratorKeyword = new RegExp(`${keywordSource("(?:const|let|var)")}\\s*$`, "u");
  for (let i = 0; i < maskedText.length; i++) {
    if (maskedText[i] !== "=") continue;
    const next = maskedText[i + 1];
    if (next === "=" || next === ">") continue;
    const prev = maskedText[i - 1];
    if (prev === "=" || prev === "!" || prev === "<" || prev === ">" || prev === "+" || prev === "-" || prev === "*" || prev === "/"
      || prev === "%" || prev === "&" || prev === "|" || prev === "^" || prev === "?") continue;
    let close = i - 1;
    while (close >= 0 && /\s/.test(maskedText[close])) close--;
    if (close < 0 || (maskedText[close] !== "}" && maskedText[close] !== "]")) continue;
    const open = matchingOpenerBefore(maskedText, close);
    if (open === -1) continue;
    if (declaratorKeyword.test(maskedText.slice(0, open))) continue;
    if (maskedText[open] === "[" && closesMemberChain(maskedText, open)) continue;
    if (targetBindsName(maskedText.slice(open, close + 1), bindName)) positions.push(open);
  }
  return positions;
}

/**
 * The offset of the opening bracket matching the closer at `closeIndex` in
 * `maskedText`, or `-1` when the brackets do not balance. Counts `{`/`(`/`[`
 * against `}`/`)`/`]` walking back; sound over MASKED text only.
 */
/** Words after which a `[` starts an expression, not a computed member key. */
// governs: B-18abff70
const EXPRESSION_KEYWORDS = new Set(["return", "yield", "await", "typeof", "void", "delete", "case", "in", "of", "do", "else", "throw", "new", "instanceof"]);

/**
 * Whether the `[` at `open` in `maskedText` is a computed member key: its
 * previous code character is `]`, or ends an identifier that is not one of
 * `EXPRESSION_KEYWORDS`. Any other character, or none, answers false.
 */
// governs: B-18abff70
function closesMemberChain(maskedText, open) {
  let k = open - 1;
  while (k >= 0 && /\s/.test(maskedText[k])) k--;
  if (k < 0) return false;
  if (maskedText[k] === "]") return true;
  const word = new RegExp(`(?:${identifierSource()})$`, "u").exec(maskedText.slice(0, k + 1));
  return Boolean(word) && !EXPRESSION_KEYWORDS.has(word[0]);
}

// governs: B-18abff70
function matchingOpenerBefore(maskedText, closeIndex) {
  let depth = 0;
  for (let i = closeIndex; i >= 0; i--) {
    const c = maskedText[i];
    if (c === "}" || c === ")" || c === "]") depth++;
    else if (c === "{" || c === "(" || c === "[") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Every offset in `maskedText` where a write to `bindName` starts -- the
 * same patterns `writesBinding` tests, but every match position instead of
 * a single true/false -- so `isLocallyBound` can ask, for EACH write on its
 * own, whether the block it falls in is covered by a same-named local
 * declared there or in an enclosing block, rather than asking once for the
 * whole declaration text and getting one answer for every write regardless
 * of which block it is actually in.
 *
 * Takes `maskedText` -- already run through `maskNonCode` by the one caller
 * (`isLocallyBound`), never raw declaration text -- for the same reason as
 * `writesBinding`: a write's own syntax sitting inside a string, comment,
 * regex, or template's literal text must never surface as a real write
 * position.
 */
// governs: B-18abff70
function writeMatchPositions(maskedText, bindName, sourceText = null) {
  const positions = [];
  for (const re of writePatternsFor(bindName, "g")) {
    let match;
    while ((match = re.exec(maskedText))) {
      positions.push(match.index);
      if (match[0].length === 0) re.lastIndex++;
    }
  }
  positions.push(...memberWritePositions(maskedText, bindName, sourceText));
  positions.push(...destructuringWritePositions(maskedText, bindName));
  return positions;
}

/**
 * The text the shadow/write machinery reads for `decl` -- `decl.analysisText`
 * when the split provided one, `decl.text` otherwise (a split from before
 * this field existed, or a nameless/synthetic declaration built without it).
 * For a TypeScript declaration, `lib/declarations.mjs` sets `analysisText` to
 * the TYPE-STRIPPED source for that declaration's line range, offset-
 * compatible with `text` because a split only succeeds when stripping
 * preserves every line's length; for a non-TypeScript declaration the two
 * fields already hold the same string. Every consumer that walks real syntax
 * to decide binding, shadowing or writes -- `isLocallyBound`, `writesBinding`,
 * `maskNonCode`, `functionBodySpanBindings`, `localDeclaratorSpans`,
 * `targetBindsName`, `paramListAt`, `braceSpans` -- must be reached only
 * through this accessor, never through `decl.text` directly: a raw TypeScript
 * annotation (`state: string[]`) reads as something other than the bare
 * identifier or pattern it strips down to, and the walker below would then
 * fail to see a parameter or local shadowing an outer binding of the same
 * name. Byte-for-byte comparison between versions (`sameDeclarationText` and
 * friends) is a different question and stays on `decl.text`, never this.
 */
// governs: B-18abff70
function analysisTextOf(decl) {
  return decl?.analysisText ?? decl?.text;
}

/**
 * Whether `name`'s own declaration (either version) writes `bindName` --
 * `writesBinding` over its analysis text, skipped entirely when `bindName`
 * is locally shadowed within that same text (`isLocallyBound`). Reads
 * `analysisTextOf(decl)`, not `decl.text`, so a TypeScript parameter or local
 * annotation strips down to the bare binding shape before either walker sees
 * it -- see `analysisTextOf`.
 */
// governs: B-18abff70
function declarationWritesDirectly(before, after, name, bindName) {
  for (const decl of [declByName(before, name), declByName(after, name)]) {
    const analysisText = analysisTextOf(decl);
    if (!analysisText) continue;
    if (isLocallyBound(analysisText, bindName)) continue;
    if (writesBinding(analysisText, bindName)) return true;
  }
  return false;
}

/**
 * Whether any declaration other than `dataName` itself, among `names`,
 * writes to `dataName` (any of its binds) -- directly, or by CALLING
 * (transitively, over the same refs -> binds call edges `reach`'s direct-
 * callees pass already walks) something that does. `register(...)` calling a
 * `helper` that itself never touches `handlers` is not a write; a wrapper
 * that calls `register`, which writes `handlers`, is one, however many hops
 * away -- an affected declaration reaching a write only through a chain of
 * calls must still mark the state affected, or a genuinely-affected mutation
 * hidden behind a helper silently narrows away. `visited` guards against a
 * call cycle recursing forever.
 */
//
// Computed as reachability over one call graph per `reach` call rather than a
// fresh depth-first walk per (name, bind) pair: a name writes `bindName`
// transitively exactly when it can reach, along refs -> binds call edges, a
// declaration that writes it directly. The per-pair walk re-asked the same
// direct-write question of every declaration for every caller, which made
// `status` on a goal touching gdd.mjs take over a minute. `writers` returns,
// per bind name and computed once, every name that writes it transitively.
// governs: B-18abff70
function transitiveWriters(before, after, universe, knownBinds) {
  const names = [...universe];
  let callers = null; // callee -> names whose refs meet the callee's binds
  const callerIndex = () => {
    if (callers) return callers;
    callers = new Map(names.map((name) => [name, []]));
    const bindsOf = new Map(names.map((name) => [name, unionField(before, after, name, "binds")]));
    for (const name of names) {
      const refs = refsOf(before, after, name, knownBinds);
      for (const other of names) {
        if (other === name) continue;
        if ([...bindsOf.get(other)].some((bind) => refs.has(bind))) callers.get(other).push(name);
      }
    }
    return callers;
  };
  const byBind = new Map();
  return (bindName) => {
    if (byBind.has(bindName)) return byBind.get(bindName);
    const reached = new Set(names.filter((name) => declarationWritesDirectly(before, after, name, bindName)));
    if (reached.size) {
      const queue = [...reached];
      const index = callerIndex();
      while (queue.length) {
        for (const caller of index.get(queue.pop()) || []) {
          if (!reached.has(caller)) { reached.add(caller); queue.push(caller); }
        }
      }
    }
    byBind.set(bindName, reached);
    return reached;
  };
}

//
// A `call` declaration counts only when its own text writes the binding, not
// through the helper it calls (B-18abff70). `define("run", handler)` reaches
// the registry `commands` only through the unchanged `define`; counting that
// made every reader of `commands` -- nearly every command in gdd.mjs -- a
// user of any changed handler. The handler's own rules are asked about
// because the handler itself changed, which is the same trade
// `isCallDeclaration` makes for the users closure.
// governs: B-18abff70
function writtenByAny(before, after, dataName, names, writers) {
  const binds = unionField(before, after, dataName, "binds");
  for (const otherName of names) {
    if (otherName === dataName) continue;
    const callOnly = isCallDeclaration(before, after, otherName);
    if ([...binds].some((bind) => (callOnly
      ? declarationWritesDirectly(before, after, otherName, bind)
      : writers(bind).has(otherName)))) return true;
  }
  return false;
}

/**
 * A name's refs, unioned across both versions, plus the string-key
 * references either version's text carries (see `stringKeyRefs`). This is
 * the ref set every reach edge below is built from, so the string-key
 * heuristic applies uniformly to the users closure, the shared-state
 * closure, and the direct-callees pass.
 */
// governs: B-18abff70
function refsOf(before, after, name, knownBinds) {
  const beforeDecl = declByName(before, name);
  const afterDecl = declByName(after, name);
  const refs = new Set([...(beforeDecl?.refs || []), ...(afterDecl?.refs || [])]);
  for (const bind of stringKeyRefs(beforeDecl, knownBinds)) refs.add(bind);
  for (const bind of stringKeyRefs(afterDecl, knownBinds)) refs.add(bind);
  return refs;
}

/**
 * A name is always affected -- regardless of reach -- when either version's
 * declaration has incomplete binds. Incomplete binds means the declaration's
 * true bindings may be missing from `binds`, so a reach computation built on
 * `binds` could miss a real caller or user of it; treating it as affected is
 * the conservative direction, and it is also half of what a destructuring
 * declaration with incomplete binds needs (the other half, nameless
 * declarations, is handled separately in `alwaysAffectedFromNameless`).
 */
// governs: B-18abff70
function hasIncompleteBinds(before, after, name) {
  const beforeDecl = declByName(before, name);
  const afterDecl = declByName(after, name);
  return (beforeDecl && beforeDecl.binds_complete !== true) || (afterDecl && afterDecl.binds_complete !== true);
}

/**
 * The local names in the symmetric difference of two versions' import
 * entries -- `{ imported, local }` pairs, as `lib/declarations.mjs`'s
 * `importEntries` derives them. Comparing entries rather than bare local
 * names is what catches a local name that keeps its spelling while starting
 * to point at something else: `{ a as b }` becoming `{ c as b }` keeps the
 * local name `b`, but `b` used to be the module's `a` and is now its `c`, so
 * a user of `b` runs different code even though no *name* looks changed.
 * Likewise a default import turned into a namespace import under the same
 * local name (`x` becoming `* as x`) is a real change entries.mjs catches
 * that a bare-name diff would not.
 */
// governs: B-18abff70, B-b385f413
function importEntryDiffLocals(beforeEntries, afterEntries) {
  const key = (entry) => `${entry.imported}\0${entry.local}`;
  const beforeByKey = new Map(beforeEntries.map((entry) => [key(entry), entry]));
  const afterByKey = new Map(afterEntries.map((entry) => [key(entry), entry]));
  const locals = new Set();
  for (const [entryKey, entry] of beforeByKey) if (!afterByKey.has(entryKey)) locals.add(entry.local);
  for (const [entryKey, entry] of afterByKey) if (!beforeByKey.has(entryKey)) locals.add(entry.local);
  return locals;
}

/**
 * Whether `name`'s declaration (either version) is a `call` declaration --
 * `define("goal close", (context) => ...)`, splitDeclarations' name for a
 * top-level call whose first argument is a string literal. GOAL-2026-09-
 * close-asks-only-about-the-declarations-a / WORK-0028: in a monolithic file
 * every command handler is written this way and references whatever shared
 * helpers it needs, so counting a `call` declaration as a USER of what it
 * calls made nearly every handler in the file a user of nearly every helper,
 * dominating the reach count. `isCallDeclaration` lets the users closure
 * below refuse to add one on that basis alone.
 */
// governs: B-18abff70
function isCallDeclaration(before, after, name) {
  const decl = declByName(before, name) || declByName(after, name);
  return decl?.kind === "call";
}

/**
 * The binds a changed `name` seeds the users expansion with, in `reach`
 * below. Every kind but "import"/"reexport"/"exports" seeds with all of its
 * binds (unchanged behavior): a changed function or binding can run
 * differently for any name that ever referenced it, so every user is in
 * play.
 *
 * An import, reexport, or `export {...}` list is different: most of a
 * changed import line's binds did not change at all, and a user that only
 * refers to an unchanged bind runs exactly the code it ran before. So when
 * `name` is present, under the same key, in both versions -- which for these
 * kinds means the same module specifier, since the splitter folds the
 * specifier into the name itself (`import <specifier>` / `reexport
 * <specifier>`) -- this seeds with only what actually changed, not what
 * carried over unchanged:
 * - for an import whose entries parsed on both sides, that is
 *   `importEntryDiffLocals` above -- the local names behind an added,
 *   removed, or repointed entry, which is finer than a bare bind-name diff
 *   (see that function's own comment for why a bind name alone is not
 *   enough);
 * - for an import that could not be read into entries with confidence on
 *   either side, this seeds with everything the import binds on either
 *   version (not a bind-name diff): a name diff cannot rule out the same
 *   "unchanged spelling, different meaning" hole `importEntryDiffLocals`
 *   exists to close, so an import this cannot fully account for takes the
 *   wider answer instead of risking a silent under-seed;
 * - reexport and exports keep the plain bind-name diff, unchanged: `lib/
 *   declarations.mjs` sets `binds: []` for both kinds unconditionally, so
 *   neither ever carries a local name for that same hole to open under, and
 *   the diff of two empty sets is always empty either way.
 *
 * A specifier change needs no separate guard: it changes the name itself
 * (`import ./old.mjs` becomes a different key than `import ./new.mjs`), so
 * the old and new declarations are each "present in only one version" and
 * fall through to the same default this function already gives every other
 * one-sided or non-import-like declaration -- all of that declaration's own
 * binds, because a different module specifier behind the same names means a
 * user of any of them now runs different code.
 */
// governs: B-18abff70
function seedBinds(before, after, name) {
  const beforeDecl = declByName(before, name);
  const afterDecl = declByName(after, name);
  const kind = beforeDecl?.kind ?? afterDecl?.kind;
  const isImportLike = kind === "import" || kind === "reexport" || kind === "exports";
  if (isImportLike && beforeDecl && afterDecl) {
    if (kind === "import") {
      if (Array.isArray(beforeDecl.entries) && Array.isArray(afterDecl.entries)) {
        return importEntryDiffLocals(beforeDecl.entries, afterDecl.entries);
      }
      // Entries could not be read with confidence on at least one side --
      // seed with everything this import binds rather than risk the same
      // silent under-seed importEntryDiffLocals exists to close.
      return unionField(before, after, name, "binds");
    }
    const beforeBinds = new Set(beforeDecl.binds);
    const afterBinds = new Set(afterDecl.binds);
    const diff = new Set();
    for (const bind of beforeBinds) if (!afterBinds.has(bind)) diff.add(bind);
    for (const bind of afterBinds) if (!beforeBinds.has(bind)) diff.add(bind);
    return diff;
  }
  return unionField(before, after, name, "binds");
}

/**
 * The one synchronization binding reach may decline to treat as written
 * shared state: the controller's goal-write lock table in `commands/_runtime.mjs`, written
 * only by `lockGoalWrite` and `unlockGoalWrite`. Every unchanged command that
 * opens a goal transaction acquires and releases that lock, so counting the
 * acquisition as a write pulled every reader of the lock table -- and their
 * users -- into any change that reached a transaction. Named exactly, never
 * by a lock-looking name: a name alone does not establish what a binding
 * holds or how its writers behave.
 */
// governs: B-18abff70
const SYNC_LOCK = Object.freeze({
  path: ".gdd-controller/commands/_runtime.mjs",
  binding: "binding goalWriteLocks",
  bind: "goalWriteLocks",
  helpers: Object.freeze(new Map([["function lockGoalWrite", "lockGoalWrite"], ["function unlockGoalWrite", "unlockGoalWrite"]])),
});

// governs: B-18abff70
const PLAIN_IDENTIFIER = new RegExp(`^${identifierSource()}$`, "u");

/**
 * Whether the lock table and its two writers are present, complete and
 * textually identical in both versions, and are its only direct writers in
 * either version (nameless statements included). Anything else -- a changed
 * binding or helper, another writer, a declaration that may hide bindings --
 * leaves the lock table ordinary shared state.
 */
// governs: B-18abff70
function syncLockEstablished(before, after, path) {
  if (String(path || "").replace(/\\/g, "/") !== SYNC_LOCK.path) return false;
  for (const name of [SYNC_LOCK.binding, ...SYNC_LOCK.helpers.keys()]) {
    const a = declByName(before, name);
    const b = declByName(after, name);
    if (!a || !b || !sameDeclarationText(a.text, b.text)) return false;
    if (a.binds_complete !== true || b.binds_complete !== true) return false;
  }
  for (const split of [before, after]) {
    for (const decl of split.declarations || []) {
      if (decl.may_hide_declarations === true) return false;
      if (decl.name === SYNC_LOCK.binding || SYNC_LOCK.helpers.has(decl.name)) continue;
      const text = analysisTextOf(decl);
      if (!text) continue;
      if (isLocallyBound(text, SYNC_LOCK.bind)) continue;
      if (writesBinding(text, SYNC_LOCK.bind)) return false;
    }
  }
  return true;
}

/**
 * Every index pair of real brackets in masked text: `pairs.get(open)` is its
 * closer, `openers` lists the openers enclosing a position innermost-first.
 */
// governs: B-18abff70
function bracketPairs(maskedText) {
  const pairs = new Map();
  const stack = [];
  for (let i = 0; i < maskedText.length; i++) {
    const c = maskedText[i];
    if (c === "(" || c === "[" || c === "{") stack.push(i);
    else if (c === ")" || c === "]" || c === "}") {
      const open = stack.pop();
      if (open === undefined) return null;
      pairs.set(open, i);
    }
  }
  return stack.length ? null : pairs;
}

/**
 * Every function scope enclosing `pos`, innermost first: each `{` body whose
 * header is a `function` (keyword `true`), an arrow, or a class-method
 * shorthand (`name(...) {`, never `if`/`for`/`while`/`switch`/`catch`).
 * Each is `{ open, paren, params, keyword, header }`; the last is the
 * outermost function in the text. Returns `null` when any enclosing `{`
 * after a `)` has a header none of those forms recognizes, and an empty list
 * when no function body encloses `pos`.
 */
// governs: B-18abff70
function enclosingFunctionsAt(maskedText, pairs, pos) {
  const opens = [...pairs.keys()]
    .filter((open) => maskedText[open] === "{" && open < pos && pos < pairs.get(open))
    .sort((x, y) => y - x);
  const chain = [];
  for (const open of opens) {
    let k = open - 1;
    while (k >= 0 && /\s/.test(maskedText[k])) k--;
    let arrow = false;
    if (k >= 1 && maskedText[k] === ">" && maskedText[k - 1] === "=") {
      arrow = true;
      k -= 2;
      while (k >= 0 && /\s/.test(maskedText[k])) k--;
    }
    if (maskedText[k] !== ")") continue;
    const paren = matchingOpenerBefore(maskedText, k);
    if (paren < 0) return null;
    const params = maskedText.slice(paren + 1, k);
    const lead = maskedText.slice(0, paren);
    if (arrow) { chain.push({ open, paren, params, keyword: false, header: "arrow" }); continue; }
    if (new RegExp(`${keywordSource("function")}\\s*\\*?\\s*(?:${identifierSource()})?\\s*$`, "u").test(lead)) {
      chain.push({ open, paren, params, keyword: true, header: "function" });
      continue;
    }
    const method = new RegExp(`(?:^|[\\s;{}])((?:static\\s+|async\\s+|get\\s+|set\\s+)*)(${identifierSource()})\\s*$`, "u").exec(lead);
    if (!method) return null;
    if (["if", "for", "while", "switch", "catch", "with", "function"].includes(method[2])) continue;
    chain.push({ open, paren, params, keyword: false, header: method[2], isStatic: /static/.test(method[1]) });
  }
  return chain;
}

/**
 * Whether `name` may be bound at `pos` by something other than the parameter
 * list at `ownParen` (the outermost enclosing function's) or a module-level
 * binding: a parameter of any arrow without a braced body (its extent is not
 * tracked, so anywhere in the text counts), a parameter of any other
 * function or `catch` clause whose braced body encloses `pos`, or a nested
 * `function`/`class` declaration of that name anywhere in the text. A name
 * appearing anywhere in such a list counts -- destructuring, defaults and
 * keys included -- so the answer errs toward "may be bound". `const`/`let`/
 * `var` declarators are `untouchedParameter`'s to refuse.
 */
// governs: B-18abff70
function boundOtherwiseAt(maskedText, pairs, pos, ownParen, name) {
  const token = new RegExp(`(?<![${ID_CONTINUE_SRC}.])${escapeForRegex(name)}(?![${ID_CONTINUE_SRC}])`, "u");
  if (new RegExp(`(?<![${ID_CONTINUE_SRC}.])(?:function\\s*\\*?|class)\\s+${escapeForRegex(name)}(?![${ID_CONTINUE_SRC}])`, "u").test(maskedText)) return true;
  if (new RegExp(`(?<![${ID_CONTINUE_SRC}.])${escapeForRegex(name)}\\s*=>`, "u").test(maskedText)) return true;
  for (const [open, close] of pairs) {
    if (maskedText[open] !== "(" || open === ownParen || !token.test(maskedText.slice(open + 1, close))) continue;
    let k = close + 1;
    while (k < maskedText.length && /\s/.test(maskedText[k])) k++;
    let arrow = false;
    if (maskedText[k] === "=" && maskedText[k + 1] === ">") {
      arrow = true;
      k += 2;
      while (k < maskedText.length && /\s/.test(maskedText[k])) k++;
    }
    if (maskedText[k] !== "{" || !pairs.has(k)) {
      if (arrow) return true;
      continue;
    }
    if (!(k < pos && pos < pairs.get(k))) continue;
    if (!arrow && new RegExp(`${keywordSource("(?:if|for|while|switch|with)")}\\s*$`, "u").test(maskedText.slice(0, open))) continue;
    return true;
  }
  return false;
}

/** The plain-identifier parameters of a parameter list; any other form makes the whole list unrecognized. */
// governs: B-18abff70
function plainParams(paramsText) {
  const trimmed = paramsText.trim();
  if (!trimmed) return [];
  const parts = splitTopLevel(trimmed, ",").map((part) => part.trim());
  return parts.every((part) => PLAIN_IDENTIFIER.test(part)) ? parts : null;
}

/**
 * Whether `name` is never declared locally, assigned, or mutated anywhere in
 * the declaration -- the "unchanged and not assigned within that caller"
 * half of a recognized parameter.
 */
// governs: B-18abff70
function untouchedParameter(maskedText, analysisText, spans, spanByStart, name) {
  if (!spans) return false;
  // `this.<name> = <name>` writes a member, not the parameter: blank the
  // member spelling (same offsets, in code only) before asking about writes.
  const member = new RegExp(`(?<![${ID_CONTINUE_SRC}.])this\\s*\\.\\s*${escapeForRegex(name)}(?![${ID_CONTINUE_SRC}])`, "gu");
  const chars = analysisText.split("");
  for (const occurrence of maskedText.matchAll(member)) {
    for (let i = occurrence.index; i < occurrence.index + occurrence[0].length; i++) chars[i] = " ";
  }
  if (writesBinding(chars.join(""), name)) return false;
  return localDeclaratorSpans(maskedText, spans, spanByStart, name).localSpans.size === 0;
}

/**
 * Whether every lock-helper call in `name`'s unchanged text uses a recognized
 * argument form (see `syncOnlyWriter`), returning the kinds of origin each
 * argument has -- `params` (the caller's own, or a constructor parameter
 * behind a `this.<member>`) and `modules` (module-level bind names) -- or
 * `null` when any occurrence is unrecognized.
 */
// governs: B-18abff70
function lockCallOrigins(decl) {
  const text = analysisTextOf(decl);
  const masked = text && maskNonCode(text);
  if (!masked || mayEvaluateUnreadCode(masked)) return null;
  // Outside literals a backslash can only be an identifier escape
  // (`this.goalId` is `this.goalId`), which every name match here reads
  // literally: refuse rather than decode.
  if (masked.includes("\\")) return null;
  const pairs = bracketPairs(masked);
  const spans = braceSpans(text);
  if (!pairs || !spans) return null;
  const spanByStart = new Map();
  spans.forEach((span, idx) => spanByStart.set(span.start, idx));
  const origins = { params: false, modules: new Set(), calls: 0 };
  const helperNames = [...SYNC_LOCK.helpers.values()].join("|");
  const occurrence = new RegExp(`(?<![${ID_CONTINUE_SRC}.])(?:${helperNames})(?![${ID_CONTINUE_SRC}])`, "gu");
  let match;
  while ((match = occurrence.exec(masked))) {
    let open = match.index + match[0].length;
    while (open < masked.length && /\s/.test(masked[open])) open++;
    if (masked[open] !== "(" || !pairs.has(open)) return null;
    // Resolve each argument against every enclosing scope, not only the
    // innermost: the declaration's own parameters are its outermost
    // function's, and anything nested between them and the call can rebind
    // the name (or `this`).
    const chain = enclosingFunctionsAt(masked, pairs, match.index);
    if (!chain || chain.length === 0) return null;
    const outermost = chain[chain.length - 1];
    const args = splitTopLevel(masked.slice(open + 1, pairs.get(open)), ",").map((arg) => arg.trim());
    if (args.length === 0 || args.some((arg) => arg === "")) return null;
    for (const arg of args) {
      const member = new RegExp(`^this\\s*\\.\\s*(${identifierSource()})$`, "u").exec(arg);
      if (member) {
        // `this` is the instance only inside a non-static method declared
        // directly in the class body, with only arrows between it and the
        // call: a field or static-block arrow's `this` may be the class, and
        // an object-literal method's is that object.
        if (decl.kind !== "class" || outermost.keyword || outermost.isStatic || outermost.header === "arrow") return null;
        if (innermostBraceAround(masked, pairs, outermost.paren) !== masked.indexOf("{")) return null;
        if (chain.slice(0, -1).some((scope) => scope.header !== "arrow")) return null;
        if (!memberFromConstructorParameter(decl, masked, text, pairs, spans, spanByStart, member[1])) return null;
        origins.params = true;
        continue;
      }
      if (!PLAIN_IDENTIFIER.test(arg) || ["this", "undefined", "arguments", "super", "null", "true", "false"].includes(arg)) return null;
      const params = plainParams(outermost.params);
      if (params === null) return null;
      if (!untouchedParameter(masked, text, spans, spanByStart, arg)) return null;
      if (boundOtherwiseAt(masked, pairs, match.index, outermost.paren, arg)) return null;
      if (params.includes(arg)) origins.params = true;
      else origins.modules.add(arg);
    }
    origins.calls++;
  }
  return origins;
}

/** The opener of the innermost `{` pair enclosing `pos` in masked text, or `undefined` when none does. */
// governs: B-18abff70
function innermostBraceAround(maskedText, pairs, pos) {
  let best;
  for (const [open, close] of pairs) {
    if (maskedText[open] === "{" && open < pos && pos < close && (best === undefined || open > best)) best = open;
  }
  return best;
}

/**
 * Whether masked code may run or resolve names through code the scan never
 * reads: a direct `eval` (it can assign any binding in scope, `this.<member>`
 * included) or a `with` statement (it can rebind any free name). Any token
 * of either word counts, so the answer errs toward "may".
 */
// governs: B-18abff70
function mayEvaluateUnreadCode(maskedText) {
  return /(?<![\p{ID_Continue}$.#])(?:eval|with)(?![\p{ID_Continue}$])/u.test(maskedText);
}

/**
 * Whether every assignment to `this.<member>` in the class is
 * `this.<member> = <parameter>;` inside its one constructor, with that
 * parameter a plain, untouched constructor parameter, and nothing else in the
 * class can write the member: no compound assignment, increment, `delete`,
 * destructuring target, computed `this[...]` access, `Object.assign`/
 * `Object.defineProperty`/`Reflect.set` on `this`, `this` stored in a local
 * alias, a bare `this` that hands the instance to other code, or an `extends`
 * clause whose inherited methods run on it. An assignment through an
 * instance alias outside the class is not followed (see `reach`).
 */
// governs: B-18abff70
function memberFromConstructorParameter(decl, masked, text, pairs, spans, spanByStart, member) {
  if (/(?:Object\s*\.\s*(?:assign|defineProperty|defineProperties)|Reflect\s*\.\s*(?:set|defineProperty))\s*\(\s*this(?![\p{ID_Continue}$])/u.test(masked)) return false;
  if (/(?<![=!<>])=\s*this\s*[;,)\n]/u.test(masked)) return false;
  // A computed key (`this[k]`, `this?.[k]`) may name the member: refuse it.
  if (/(?<![\p{ID_Continue}$.])this\s*(?:\?\.\s*)?\[/u.test(masked)) return false;
  if (!instanceStaysInClass(masked, text, pairs)) return false;
  // Inherited methods run on the instance from a declaration this scan does
  // not read: a class with a heritage clause is not established.
  const header = masked.slice(0, masked.indexOf("{"));
  if (/(?<![\p{ID_Continue}$.])extends(?![\p{ID_Continue}$])/u.test(header)) return false;
  if (!memberAssignmentIsPlainStore(masked, text)) return false;
  const ctors = [...masked.matchAll(/(?<![\p{ID_Continue}$.])constructor\s*\(/gu)];
  if (ctors.length !== 1) return false;
  const ctorParen = ctors[0].index + ctors[0][0].length - 1;
  const ctorClose = pairs.get(ctorParen);
  if (ctorClose === undefined) return false;
  const ctorParams = plainParams(masked.slice(ctorParen + 1, ctorClose));
  if (!ctorParams) return false;
  let bodyOpen = ctorClose + 1;
  while (bodyOpen < masked.length && /\s/.test(masked[bodyOpen])) bodyOpen++;
  if (masked[bodyOpen] !== "{" || !pairs.has(bodyOpen)) return false;
  const bodyClose = pairs.get(bodyOpen);
  const memberRe = new RegExp(`(?<![${ID_CONTINUE_SRC}.])this\\s*\\.\\s*${escapeForRegex(member)}(?![${ID_CONTINUE_SRC}])`, "gu");
  let assigned = 0;
  for (const occurrence of masked.matchAll(memberRe)) {
    const start = occurrence.index;
    const end = start + occurrence[0].length;
    const after = masked.slice(end);
    const beforeText = masked.slice(0, start);
    if (/(?:\+\+|--)\s*$/.test(beforeText) || /delete\s+$/.test(beforeText) || /^\s*(?:\+\+|--)/.test(after)) return false;
    const op = ASSIGN_OPERATOR_AT_START.exec(after.trimStart());
    if (op) {
      if (op[0] !== "=") return false;
      const rhs = new RegExp(`^\\s*=\\s*(${identifierSource()})\\s*;`, "u").exec(after);
      if (!rhs || start < bodyOpen || start > bodyClose || !ctorParams.includes(rhs[1])) return false;
      if (!untouchedParameter(masked, text, spans, spanByStart, rhs[1])) return false;
      // Directly in the constructor body, not a nested function or block.
      const innermost = [...pairs.keys()].filter((o) => masked[o] === "{" && o < start && start < pairs.get(o)).sort((x, y) => y - x)[0];
      if (innermost !== bodyOpen) return false;
      assigned++;
      continue;
    }
    // A member sitting inside a bracket whose closer is followed by `=` may be
    // a destructuring target: refuse rather than tell a read from a write.
    for (const [open, close] of pairs) {
      if (open < start && end <= close && (masked[open] === "[" || masked[open] === "{")
        && /^\s*=(?![=>])/.test(masked.slice(close + 1))) return false;
    }
    if (/^\s*(?:of|in)(?![\p{ID_Continue}$])/u.test(after)) return false;
  }
  return assigned > 0;
}

/**
 * Whether `this.<member> = <parameter>` in this class can only store a value:
 * the class text declares no accessor (`get`/`set` before a property name, in
 * any form -- static, computed, string-keyed, or inside an object literal),
 * and never re-parents or redefines a prototype (`__proto__`,
 * `setPrototypeOf`, `defineProperty`/`defineProperties`,
 * `__defineGetter__`/`__defineSetter__`). Any of those can make the
 * assignment run code, so what the lock call later reads is not the
 * parameter. `masked` and `text` share offsets; a string-literal key is
 * blanked in `masked`, so its opening quote is read from `text`.
 */
// governs: B-18abff70
function memberAssignmentIsPlainStore(masked, text) {
  if (/(?<![\p{ID_Continue}$])(?:__proto__|__defineGetter__|__defineSetter__|setPrototypeOf|defineProperty|defineProperties)(?![\p{ID_Continue}$])/u.test(masked)) return false;
  for (const word of masked.matchAll(/(?<![\p{ID_Continue}$.#])(?:get|set)(?![\p{ID_Continue}$])/gu)) {
    let at = word.index + word[0].length;
    // Skip whitespace and blanked comments, but stop at a blanked string key.
    while (at < masked.length && /\s/.test(masked[at]) && text[at] !== "\"" && text[at] !== "'") at++;
    if (/^(?:#|\[|[\p{ID_Continue}$])/u.test(masked.slice(at, at + 2)) || text[at] === "\"" || text[at] === "'") return false;
  }
  return true;
}

/**
 * Whether the instance never reaches code outside this class body. Every
 * `this` must be a named member access (`this.x`, `this?.x`, `this.#x`): a
 * bare `this` -- an argument, a literal's value, a `.call` receiver, an
 * arrow's result -- hands the instance to code that may rewrite the member
 * before the unlock. A member that is invoked -- called, optionally called,
 * tagged, or called from inside grouping parentheses, any of which passes the
 * instance as the callee's `this` -- must name an instance method declared
 * exactly once directly in the class body, with no other class-body member of
 * that name (a field or static would shadow or replace it) and never accessed
 * through `this` except to call it (so nothing stores over it); and because
 * a quoted or computed key hides its name from that count, the class body
 * may then hold no string or `[` at its own level. The class may
 * not name `constructor` through `this` or any `prototype`, either of which
 * reaches the shared prototype a changed declaration could patch. `masked`
 * and `text` share offsets; a template's opening backtick is read from `text`.
 */
// governs: B-18abff70
function instanceStaysInClass(masked, text, pairs) {
  const classOpen = masked.indexOf("{");
  if (classOpen < 0 || !pairs.has(classOpen)) return false;
  if (/(?<![\p{ID_Continue}$#])prototype(?![\p{ID_Continue}$])/u.test(masked)) return false;
  const nextCode = (from) => {
    let n = from;
    while (n < masked.length && /\s/.test(masked[n]) && text[n] !== "`") n++;
    return n;
  };
  const access = new RegExp(`^\\s*\\??\\.\\s*(#?${identifierSource()})`, "u");
  const invokedNames = new Set();
  const storedNames = new Set();
  for (const self of masked.matchAll(/(?<![\p{ID_Continue}$.#])this(?![\p{ID_Continue}$])/gu)) {
    const member = access.exec(masked.slice(self.index + self[0].length));
    if (!member || member[1] === "constructor") return false;
    let start = self.index;
    let end = self.index + self[0].length + member[0].length;
    // `(this.x)()` keeps `this` as the receiver: look past every pair of
    // parentheses that holds exactly this access.
    for (;;) {
      let p = start - 1;
      while (p >= 0 && /\s/.test(masked[p])) p--;
      const n = nextCode(end);
      if (masked[p] !== "(" || masked[n] !== ")" || pairs.get(p) !== n) break;
      start = p;
      end = n + 1;
    }
    const n = nextCode(end);
    const invoked = masked[n] === "(" || text[n] === "`" || /^\?\.\s*\(/u.test(masked.slice(n));
    (invoked ? invokedNames : storedNames).add(member[1]);
  }
  if (invokedNames.size === 0) return true;
  // A quoted or computed key (`"rekey" = helper`, `["re" + "key"] = helper`)
  // is blanked or unread in `masked`, so the name count below cannot see the
  // member it declares, which may shadow an invoked method: refuse any string
  // or `[` directly in the class body (not inside a parameter list or body).
  const directlyInClass = (pos) => {
    let best;
    for (const [open, close] of pairs) if (open < pos && pos < close && (best === undefined || open > best)) best = open;
    return best === classOpen;
  };
  for (const open of pairs.keys()) if (masked[open] === "[" && directlyInClass(open)) return false;
  const lexed = lex(text);
  if (!lexed.ok || lexed.strings.some((s) => directlyInClass(s.pos))) return false;
  const methods = new Map();
  const topLevel = new Map();
  const header = new RegExp(`(?:^|[\\s;{}])((?:(?:static|async|get|set)\\s+|\\*\\s*)*)(#?${identifierSource()})\\s*$`, "u");
  for (const [open, close] of pairs) {
    if (masked[open] !== "(" || innermostBraceAround(masked, pairs, open) !== classOpen) continue;
    const body = nextCode(close + 1);
    if (masked[body] !== "{") continue;
    const method = header.exec(masked.slice(classOpen + 1, open));
    if (!method || /static|get|set/u.test(method[1])) continue;
    methods.set(method[2], (methods.get(method[2]) || 0) + 1);
  }
  for (const name of invokedNames) {
    if (methods.get(name) !== 1 || storedNames.has(name)) return false;
    const token = new RegExp(`(?<![${ID_CONTINUE_SRC}.#])${escapeForRegex(name)}(?![${ID_CONTINUE_SRC}])`, "gu");
    let count = 0;
    for (const occurrence of masked.matchAll(token)) {
      if (innermostBraceAround(masked, pairs, occurrence.index) === classOpen) count++;
    }
    if (count !== 1) return false;
  }
  return true;
}

/**
 * Every name that can call `name`, transitively, along the refs -> binds
 * edges reach already uses -- the global dependency walk a recognized
 * parameter needs: a changed caller anywhere up that chain could be the one
 * feeding the lock argument.
 */
// governs: B-18abff70
function transitiveCallers(before, after, universe, knownBinds, name) {
  const namelessCount = Math.max(namelessDeclsOf(before).length, namelessDeclsOf(after).length);
  const names = [...universe, ...Array.from({ length: namelessCount }, (_, i) => namelessKey(i))];
  const refs = new Map(names.map((other) => [other, refsOf(before, after, other, knownBinds)]));
  const seen = new Set([name]);
  const queue = [name];
  while (queue.length) {
    const callee = queue.pop();
    const binds = unionField(before, after, callee, "binds");
    for (const other of names) {
      if (seen.has(other)) continue;
      if ([...binds].some((bind) => refs.get(other).has(bind))) { seen.add(other); queue.push(other); }
    }
  }
  seen.delete(name);
  return seen;
}

/**
 * Whether an affected, UNCHANGED declaration's write to the established
 * synchronization lock is synchronization-only, so it does not make the lock
 * table written shared state for reach. Holds only when the declaration's
 * text is identical and complete in both versions; it never names the lock
 * table itself; the only transitive writers of the lock table it calls are
 * the two lock helpers; and every helper call is recognized -- each argument
 * a plain identifier bound by the outermost enclosing function's untouched
 * parameter, an untouched module-level data binding no affected declaration
 * writes, or (in a class) `this.<member>` assigned only from an untouched
 * constructor parameter -- each resolved against every enclosing scope
 * (`enclosingFunctionsAt`, `boundOtherwiseAt`), never only the innermost. A parameter origin further requires that no changed
 * declaration, and no declaration with incomplete binds, can reach this one
 * through any call chain. One unrecognized call keeps the whole declaration a
 * writer.
 */
// governs: B-18abff70
function syncOnlyWriter(context, name, affected) {
  const { before, after, universe, knownBinds, writers, changedSet } = context;
  if (changedSet.has(name) || SYNC_LOCK.helpers.has(name) || name === SYNC_LOCK.binding) return false;
  const a = declByName(before, name);
  const b = declByName(after, name);
  if (!a || !b || !sameDeclarationText(a.text, b.text)) return false;
  if (a.binds_complete !== true || b.binds_complete !== true) return false;
  const refs = refsOf(before, after, name, knownBinds);
  if (refs.has(SYNC_LOCK.bind)) return false;
  const lockWriters = writers(SYNC_LOCK.bind);
  for (const other of universe) {
    if (other === name || SYNC_LOCK.helpers.has(other) || !lockWriters.has(other)) continue;
    if ([...unionField(before, after, other, "binds")].some((bind) => refs.has(bind))) return false;
  }
  const origins = lockCallOrigins(b);
  if (!origins || origins.calls === 0) return false;
  // An affected `eval` or `with` can write a binding no `writers` edge shows.
  for (const other of affected) {
    for (const decl of [declByName(before, other), declByName(after, other)]) {
      const otherText = decl && analysisTextOf(decl);
      if (otherText && mayEvaluateUnreadCode(maskNonCode(otherText))) return false;
    }
  }
  for (const bind of origins.modules) {
    const owner = [...universe].find((other) => unionField(before, after, other, "binds").has(bind));
    if (!owner || affected.has(owner) || !isDataBinding(before, after, owner) || hasIncompleteBinds(before, after, owner)) return false;
    if ([...writers(bind)].some((writer) => affected.has(writer))) return false;
  }
  if (origins.params) {
    const tainted = taintedWithout(context, name);
    for (const caller of transitiveCallers(before, after, universe, knownBinds, name)) {
      if (tainted.has(caller) || hasIncompleteBinds(before, after, caller)) return false;
    }
  }
  return true;
}

/**
 * Every name whose values a changed declaration can influence without going
 * through `excluded`'s callers: the changed set, closed over users (refs ->
 * binds) and over data bindings any such name -- or `excluded` itself, other
 * than the lock table -- writes, directly or transitively, and those
 * bindings' users -- never entering `excluded` itself. A caller of
 * `excluded` outside this set references nothing a change could have fed,
 * so the arguments it passes down are the ones it passed before.
 */
// governs: B-18abff70
function taintedWithout(context, excluded) {
  const { before, after, universe, knownBinds, writers, changedSet } = context;
  const namelessCount = Math.max(namelessDeclsOf(before).length, namelessDeclsOf(after).length);
  const names = [...universe, ...Array.from({ length: namelessCount }, (_, i) => namelessKey(i))];
  if (!context.usersOfBind) {
    context.usersOfBind = new Map();
    for (const other of names) {
      for (const ref of refsOf(before, after, other, knownBinds)) {
        if (!context.usersOfBind.has(ref)) context.usersOfBind.set(ref, []);
        context.usersOfBind.get(ref).push(other);
      }
    }
  }
  const tainted = new Set([...changedSet].filter((name) => name !== excluded));
  const queue = [...tainted];
  const dataNames = [...universe].filter((other) => isDataBinding(before, after, other));
  let grew = true;
  while (grew) {
    grew = false;
    while (queue.length) {
      for (const bind of unionField(before, after, queue.pop(), "binds")) {
        for (const user of context.usersOfBind.get(bind) || []) {
          if (user !== excluded && !tainted.has(user)) { tainted.add(user); queue.push(user); }
        }
      }
    }
    for (const dataName of dataNames) {
      if (tainted.has(dataName) || dataName === excluded) continue;
      // `excluded` is affected, so what it writes may carry a changed value
      // (`lastId = helper()`): those bindings are tainted, while its own
      // callers are reached only through what they reference. Its write to
      // the lock table is the one being judged, never a taint source.
      const feeds = (writer) => tainted.has(writer) || (writer === excluded && dataName !== SYNC_LOCK.binding);
      if ([...unionField(before, after, dataName, "binds")].some((bind) => [...writers(bind)].some(feeds))) {
        tainted.add(dataName);
        queue.push(dataName);
        grew = true;
      }
    }
  }
  return tainted;
}

/**
 * S3's reach, over the union of both versions' named declarations:
 * - **changed**, as S2 already decided;
 * - **users**, every declaration whose refs include a bind of an already-
 *   affected declaration, closed transitively -- seeded, for a changed
 *   import/reexport/exports declaration, by only the binds `seedBinds` above
 *   says actually differ, and by all of its binds for every other changed
 *   declaration. EXCEPT: a `call` declaration (see `isCallDeclaration`) is
 *   never added to `affected` as a user, in this closure only (GOAL-2026-09-
 *   close-asks-only-about-the-declarations-a / WORK-0028). **What this gives
 *   up**: when a helper changes, the rules of every command whose only
 *   connection to it is calling it are no longer asked about -- a `call`
 *   declaration is still affected when it is itself changed (seeded into
 *   `affected` up front, below), and it is still reached as a direct callee
 *   if a changed declaration's own text references one of its binds (moot in
 *   practice, since a call declaration's `binds` is always `[]`), but calling
 *   a changed helper, by itself, no longer pulls a handler in;
 * - **direct callees**, every declaration one of whose binds appears among
 *   the identifier tokens of a *changed* declaration's old or new text --
 *   not transitive, and not expanded past the changed set itself;
 * - **shared state**, closed to a fixed point together with a re-run of the
 *   users closure: when some other already-affected declaration WRITES
 *   (`writesBinding` -- an assignment, a mutating method call, `delete`, or
 *   `Object.assign`; never a plain read) a data binding (`isDataBinding`)
 *   that is not yet affected, that data binding becomes affected too, and its
 *   own users are then reached the same way the initial users closure reaches
 *   them. `inc` mutating a module-level `count` that `read` returns, or
 *   `install` pointing a module-level `handler` at `helper`, are both state
 *   threaded through a binding rather than a direct call, so neither the
 *   users closure (no direct ref to the changed name) nor the direct-callees
 *   pass (scoped to the changed declarations' own text) sees them without
 *   this. Deliberately narrower than "referenced anywhere": a data binding is
 *   often a constant read from dozens of unrelated declarations, and reach
 *   following every read (not just a write) turned narrowing into a near-
 *   whole-file answer everywhere such a constant existed -- a 40-goal replay
 *   found the median close jump from 57 to 169 behaviors asked before this
 *   was scoped to writes. A read of a data binding still reaches it the
 *   ordinary way, through the ownership pre-existing "direct callees" step
 *   already gives a *changed* declaration's own text -- this pass only adds
 *   the transitive, write-triggered edge a mutator/reader pair needs.
 *   Two writers do not count (B-18abff70): a declaration in `affected` only
 *   as a direct callee (its own code did not change, so neither did what it
 *   writes), and a `call` declaration that reaches the binding only through
 *   the helper it calls (see `writtenByAny`);
 * - every name with incomplete binds on either version, changed or not,
 *   because reach through `binds`/`refs` cannot be trusted for it.
 *
 * `refsOf` (identifiers plus bracket-string bind names, see `stringKeyRefs`)
 * replaces a plain `refs` lookup everywhere above a ref is read, so a
 * string-keyed lookup (`handlers["helper"]()`) counts as a reference exactly
 * like an identifier does; a bare string argument that merely spells a bind
 * name (`register("helper", helper)`, a log message) does not, since only
 * the identifier `helper` there is a real reference.
 *
 * **Known residual, not fixed here**: a write through an alias --
 * `const c = registry; c.push(x)` -- writes `registry` without `registry`
 * ever appearing in `c`'s own bind name, so `writesBinding` cannot see it and
 * reach silently narrows past it. See the doc comment on `writesBinding`.
 *
 * Returns the affected names, sorted.
 */
// governs: B-18abff70
function reach(before, after, changedNames, path = null) {
  const universe = namedUniverse(before, after);
  const changedSet = new Set(changedNames);
  // Nameless pieces are nodes in this graph from the start, same as before
  // WORK-0025 they were always-affected in spirit (S4 already keeps every
  // behavior a nameless declaration governs, unconditionally) -- but now
  // their own refs and writes participate in reach too: a top-level
  // `handlers.push(helper)`, ordinary registration code with no name of its
  // own, must be able to make `handlers`' readers affected the same way a
  // named `register(helper)` call would.
  const namelessCount = Math.max(namelessDeclsOf(before).length, namelessDeclsOf(after).length);
  const namelessKeys = Array.from({ length: namelessCount }, (_, i) => namelessKey(i));
  const affected = new Set([...changedNames, ...namelessKeys]);
  const knownBinds = allBindNames(before, after);
  const writers = transitiveWriters(before, after, universe, knownBinds);

  // Users: transitive closure over refs -> binds edges, starting from the
  // changed set. A fixed-point loop rather than a queue keeps the "closed
  // transitively" property obvious: it stops only once a full pass adds
  // nothing. An edge out of a name still in its original seeded form (one of
  // `changedNames`) uses `seedBinds`; a name added later by this same closure
  // is fully affected, so its own edges use all of its binds, same as before.
  //
  // GOAL-2026-09-close-asks-only-about-the-declarations-a / WORK-0028: a
  // `call` declaration is never added here as a user of what it calls. What
  // this gives up -- stated plainly -- is that when a helper changes, the
  // rules of every command handler that merely calls it are no longer asked
  // about; only the helper's own behaviors, and anything that reaches it
  // some other way (a direct callee, shared state, or being changed itself),
  // still are.
  let grew = true;
  while (grew) {
    grew = false;
    for (const name of universe) {
      if (affected.has(name)) continue;
      if (isCallDeclaration(before, after, name)) continue;
      const refs = refsOf(before, after, name, knownBinds);
      for (const affectedName of affected) {
        const binds = changedSet.has(affectedName)
          ? seedBinds(before, after, affectedName)
          : unionField(before, after, affectedName, "binds");
        if ([...binds].some((bind) => refs.has(bind))) {
          affected.add(name);
          grew = true;
          break;
        }
      }
    }
  }

  // Direct callees: scoped to the changed declarations' own old/new text,
  // never iterated further -- a user of a callee is not itself a callee.
  // A callee's own code did not change, so what it writes did not either:
  // `calleeOnly` keeps it out of the shared-state writers below until it is
  // reached as a real user (B-18abff70) -- a changed handler naming the
  // unchanged registry helper `define` must not make every reader of the
  // registry `define` writes a user of the change.
  const calleeOnly = new Set();
  for (const changedName of changedNames) {
    const idents = refsOf(before, after, changedName, knownBinds);
    for (const name of universe) {
      if (affected.has(name)) continue;
      const binds = unionField(before, after, name, "binds");
      if ([...binds].some((bind) => idents.has(bind))) {
        affected.add(name);
        calleeOnly.add(name);
      }
    }
  }

  // Shared state: a data binding WRITTEN by any already-affected declaration
  // (other than the binding's own declaration) becomes affected too, and
  // reach then continues through its own users -- closed to a fixed point,
  // since a newly-affected data binding can expose further users, and a
  // newly-affected user might itself write another data binding. A read
  // alone never triggers this: see `writesBinding`'s own comment for why.
  //
  // `writeTriggered` -- the data bindings actually written by an affected
  // declaration -- is tracked separately from `affected` because a data
  // binding can already be in `affected` for an unrelated, non-transitive
  // reason (e.g. the plain direct-callees pass above adds it the moment a
  // *changed* declaration merely reads it) without that read ever entitling
  // its OTHER readers to be pulled in too. Only a real write does that; the
  // second loop below seeds exclusively from `writeTriggered`, never from
  // `affected` at large, so a data binding everyone only reads still narrows
  // normally even once it happens to already be affected some other way.
  //
  // The established synchronization lock (see `SYNC_LOCK`) is the one data
  // binding an affected writer may not trigger: an unchanged declaration
  // whose only route to the lock table is a recognized call to the unchanged
  // lock helpers (`syncOnlyWriter`) does not count as writing it. A changed
  // declaration, or any declaration that does not meet every condition there,
  // still does.
  const syncContext = syncLockEstablished(before, after, path)
    ? { before, after, universe, knownBinds, writers, changedSet }
    : null;
  const syncOnly = new Map();
  const writersOf = (name, writersNow) => {
    if (!syncContext || name !== SYNC_LOCK.binding) return writersNow;
    return writersNow.filter((writer) => {
      // `affected` only grows; a module-binding origin is judged against it.
      const key = `${writer}\0${affected.size}`;
      if (!syncOnly.has(key)) syncOnly.set(key, syncOnlyWriter(syncContext, writer, affected));
      return !syncOnly.get(key);
    });
  };
  const writeTriggered = new Set();
  let stateGrew = true;
  while (stateGrew) {
    stateGrew = false;
    const writersNow = [...affected].filter((name) => !calleeOnly.has(name));
    for (const name of universe) {
      if (writeTriggered.has(name) || !isDataBinding(before, after, name)) continue;
      if (writtenByAny(before, after, name, writersOf(name, writersNow), writers)) {
        writeTriggered.add(name);
        affected.add(name);
        calleeOnly.delete(name);
        stateGrew = true;
      }
    }
    for (const name of universe) {
      if (affected.has(name) && !calleeOnly.has(name)) continue;
      const refs = refsOf(before, after, name, knownBinds);
      for (const writtenName of writeTriggered) {
        const binds = unionField(before, after, writtenName, "binds");
        if ([...binds].some((bind) => refs.has(bind))) {
          // A callee that also reads written state is a real user now.
          affected.add(name);
          calleeOnly.delete(name);
          stateGrew = true;
          break;
        }
      }
    }
  }

  // Incomplete binds, on either version, whether or not otherwise reached.
  for (const name of universe) {
    if (!affected.has(name) && hasIncompleteBinds(before, after, name)) affected.add(name);
  }

  return [...affected].sort();
}

/** Every id in a declaration's `governs`, or nothing if it is `null`/`"none"`. */
// governs: none
function governsIdsOf(decl) {
  return Array.isArray(decl?.governs) ? decl.governs : [];
}

/**
 * The ids every declaration in either version carries in `governs` -- S4
 * rule 1's negative space. A behavior absent from this set was never anchored
 * in this file at all, so narrowing has nothing to narrow it against and it
 * is kept unconditionally.
 */
// governs: B-18abff70
function allGovernedIds(before, after) {
  const ids = new Set();
  for (const decl of [...before.declarations, ...after.declarations]) {
    for (const id of governsIdsOf(decl)) ids.add(id);
  }
  return ids;
}

/**
 * Every id any declaration in either version anchors, in `governs` or in
 * `verifies`. A behavior absent from this set is anchored nowhere in the file:
 * the file holds no declaration-grain answer about it, which is why narrowing
 * keeps it unconditionally.
 */
// governs: B-32f943f0
function anchoredIdsInFile(before, after) {
  const ids = new Set();
  for (const decl of [...before.declarations, ...after.declarations]) {
    for (const id of governsIdsOf(decl)) ids.add(id);
    for (const id of decl?.verifies || []) ids.add(id);
  }
  return ids;
}

/**
 * Whether `behavior` governs a declaration in some file of its own
 * `applies_to` other than `path` -- read from the working tree, by the same
 * two forms an anchor takes: a split declaration's `governs`, and the
 * whole-line comment form when the split fails or the file is not JS/TS. Only
 * `governs` counts: a `verifies` anchor elsewhere says a test checks the
 * behavior, not that the governing code sits in a file the change left alone.
 * A glob or directory entry is skipped: it names no one file to read. This
 * separates the two states a file with no anchor for the behavior could be
 * in -- anchored nowhere at all, where narrowing has nothing to narrow it
 * against, from anchored in another file the change did not touch, where the
 * change plainly rewrote no declaration the behavior anchors.
 */
// governs: B-32f943f0
function anchoredInAnotherFile(workspace, behavior, path) {
  const id = behavior?.id;
  if (!id) return false;
  for (const entry of behavior.applies_to || []) {
    if (typeof entry !== "string" || entry === path) continue;
    if (entry.includes("*")) continue;
    const absolute = join(workspace, entry);
    if (!existsSync(absolute)) continue;
    let text;
    try {
      text = lf(readFileSync(absolute, "utf8"));
    } catch {
      continue;
    }
    const split = splitDeclarations(text, entry);
    if (split.ok) {
      if (split.declarations.some((decl) => governsIdsOf(decl).includes(id))) return true;
      continue;
    }
    if (text.split("\n").some((line) => /^\s*(?:\/\/|#|--)\s*governs:/.test(line) && line.includes(id))) return true;
  }
  return false;
}

/**
 * The ids governed by an affected declaration in either version (S4 rule 2),
 * plus the ids governed by a nameless declaration (S3/S4: a nameless
 * declaration is always affected, because it has no name for reach to run
 * over -- unconditionally, whether or not its own text changed, which is
 * what keeps a narrowed nameless piece's question safe).
 */
// governs: B-18abff70
function affectedGovernedIds(before, after, affectedNames) {
  const affected = new Set(affectedNames);
  const ids = new Set();
  for (const decl of [...before.declarations, ...after.declarations]) {
    if (decl.kind === "nameless" || decl.name === null) {
      for (const id of governsIdsOf(decl)) ids.add(id);
    } else if (affected.has(decl.name)) {
      for (const id of governsIdsOf(decl)) ids.add(id);
    }
  }
  return ids;
}

/**
 * S4 rule 3: a behavior stays kept for `path` when its record names `path` in
 * a recorded `file_grain` entry. `file_grain` is not schema'd yet (S8), so a
 * record without one, or with a malformed one, simply matches nothing here --
 * this reads it defensively rather than refusing.
 */
// governs: B-18abff70
function fileGrainCoversPath(behavior, path) {
  const entries = Array.isArray(behavior?.file_grain) ? behavior.file_grain : [];
  return entries.some((entry) => entry && typeof entry === "object" && entry.path === path);
}

/**
 * The ids in the `verifies` of a *changed* declaration, either version, in
 * this narrowed path -- S4's `verified_by_changed_test` addition. Scoped to
 * changed declarations specifically (not the wider affected set): a test that
 * changed and names a behavior in its `// verifies:` comment is evidence
 * about that behavior regardless of whether anything else in the file reaches
 * it.
 */
// governs: B-18abff70
function verifiedByChangedDeclarations(before, after, changedNames) {
  const ids = new Set();
  for (const name of changedNames) {
    for (const decl of [declByName(before, name), declByName(after, name)]) {
      for (const id of decl?.verifies || []) ids.add(id);
    }
  }
  return ids;
}

/**
 * The behavior ids a `// verifies:` anchor in `text` names, read as the file at
 * `path` would be: a split's `verifies` arrays when it splits, the whole-line
 * `// verifies:` form when it does not. A line naming no id (`verifies: none`)
 * names nothing.
 */
// governs: B-18abff70
function verifiesIdsInText(text, path) {
  const ids = new Set();
  if (!text.includes("verifies:")) return ids;
  const split = splitDeclarations(text, path);
  if (split.ok) {
    for (const decl of split.declarations) for (const id of decl.verifies || []) ids.add(id);
    return ids;
  }
  for (const line of text.split("\n")) {
    if (!/^\s*(?:\/\/|#|--)\s*verifies:/.test(line)) continue;
    for (const id of line.match(/B-[0-9a-f]{8}/g) || []) ids.add(id);
  }
  return ids;
}

/**
 * The behavior ids a `// governs:` anchor in `text` names, read as the file at
 * `path` would be: a split's `governs` when it splits, the whole-line form when
 * it does not.
 */
// governs: B-d3f53dd7
function governsIdsInText(text, path) {
  const ids = new Set();
  if (!text.includes("governs:")) return ids;
  const split = splitDeclarations(text, path);
  if (split.ok) {
    for (const decl of split.declarations) for (const id of governsIdsOf(decl)) ids.add(id);
    return ids;
  }
  for (const line of text.split("\n")) {
    if (!/^\s*(?:\/\/|#|--)\s*governs:/.test(line)) continue;
    for (const id of line.match(/B-[0-9a-f]{8}/g) || []) ids.add(id);
  }
  return ids;
}

/**
 * Whether either version of a file-grain path carries a `governs` anchor
 * naming `behavior`, wherever the behavior's `applies_to` points. File grain
 * cannot say that the anchored declaration was left alone.
 */
// governs: B-d3f53dd7
function fileGrainGoverns(workspace, baseCommit, path, behavior, headSource) {
  const versions = [newFileAt(workspace, path, headSource)];
  if (baseCommit && commitReachable(workspace, baseCommit)) versions.push(oldFileAt(workspace, baseCommit, path));
  return versions.some((version) => version.exists && governsIdsInText(version.text, path).has(behavior.id));
}

/**
 * The file-grain reasons that mean close could only read the file whole,
 * because it did not split into declarations (the `_at_base` and `_now`
 * reasons say a version failed to split).
 */
// governs: none
const READ_WHOLE_REASONS = new Set([
  "added_file", "deleted_file", "jsx_not_checkable", "no_base_commit", "base_commit_unreachable",
]);

/**
 * The file-grain reasons a file that splits in both versions can carry. Its
 * test cases can still be compared one by one, so only the cases that differ
 * between the versions name a behavior. A reason neither list recognizes adds
 * nothing.
 */
// governs: none
const SPLIT_FILE_GRAIN_REASONS = new Set([
  "header_changed", "nameless_declaration_changed", "declarations_reordered", "declarations_hidden",
]);

/**
 * The ids a `// verifies:` anchor names on a declaration present in only one
 * of the two versions of a file that splits in both, compared as multisets of
 * (name, text) so two identical nameless pieces are matched one for one. The
 * blank lines at either end of a declaration's text come from where its
 * neighbours fall, so a swap of two cases moves them and is not a change. A
 * reordered or otherwise unchanged declaration matches its twin and names
 * nothing.
 */
// governs: B-18abff70
function verifiedByDifferingDeclarations(before, after) {
  const key = (decl) => `${decl.name ?? ""}\0${decl.text.trim()}`;
  const unmatched = (from, against) => {
    const available = new Map();
    for (const decl of against.declarations) available.set(key(decl), (available.get(key(decl)) || 0) + 1);
    return from.declarations.filter((decl) => {
      const left = available.get(key(decl)) || 0;
      if (left > 0) available.set(key(decl), left - 1);
      return left === 0;
    });
  };
  const ids = new Set();
  for (const decl of [...unmatched(before, after), ...unmatched(after, before)]) {
    for (const id of decl.verifies || []) ids.add(id);
  }
  return ids;
}

/**
 * The ids a `// verifies:` anchor names in either version of a path decided at
 * file grain. File grain cannot say which test case changed, so a changed test
 * file demands the run for every behavior either version's cases name -- a
 * new file has only its own, a deleted one only its base. A path no test can
 * live in (`not_splittable`) names none. A file that splits in both versions
 * and went to file grain for another reason names only the ids on the cases
 * that differ between them. A decision made before either
 * version was read (`jsx_not_checkable`, `no_base_commit`,
 * `base_commit_unreachable`) may have no HEAD to read, so its head side is the
 * working tree -- the wider reading, never the narrower; a base that cannot be
 * reached is the version that is absent, not a guess.
 */
// governs: B-18abff70
function verifiedIdsAtFileGrain(workspace, baseCommit, path, decision, headSource = "head") {
  const ids = new Set();
  if (SPLIT_FILE_GRAIN_REASONS.has(decision.reason)) {
    const before = oldFileAt(workspace, baseCommit, path);
    const after = newFileAt(workspace, path, headSource);
    const beforeSplit = getBaseSplit(workspace, baseCommit, path, before.text);
    const afterSplit = before.text === after.text ? beforeSplit : getWorkingSplit(after.text, path);
    // The decision split both versions, so a failure here is not a reason it
    // can have given; reading nothing would hide the changed cases.
    assert.ok(before.exists && after.exists && beforeSplit.ok && afterSplit.ok,
      `${path} went to file grain as ${decision.reason} but did not split in both versions`);
    return verifiedByDifferingDeclarations(beforeSplit, afterSplit);
  }
  if (!READ_WHOLE_REASONS.has(decision.reason) && !/_(?:at_base|now)$/.test(decision.reason)) return ids;
  const undecidedByContent = ["jsx_not_checkable", "no_base_commit", "base_commit_unreachable"].includes(decision.reason);
  const versions = [newFileAt(workspace, path, undecidedByContent ? "worktree" : headSource)];
  if (baseCommit && commitReachable(workspace, baseCommit)) versions.push(oldFileAt(workspace, baseCommit, path));
  for (const version of versions) {
    if (!version.exists) continue;
    for (const id of verifiesIdsInText(version.text, path)) ids.add(id);
  }
  return ids;
}

/**
 * The `matched_path` a behavior keeps in `overlappingBehaviors`' output is the
 * `applies_to` PATTERN that matched -- a directory, a glob, or a literal path
 * -- never the specific changed file that happened to satisfy it. Preserving
 * that meaning here means never substituting the changed path this module is
 * reasoning about: a behavior candidate already carries the pattern that
 * matched it (when it came from `perFileCandidates`), and one that did not
 * (a `verified_by_changed_test` addition, read straight off the catalog) has
 * no matched pattern to report, so this falls back to its first `applies_to`
 * entry -- still a pattern, never the changed path -- or `null` if it has
 * none.
 */
// governs: none
function matchedPatternFor(behavior) {
  if (behavior.matched_path !== undefined && behavior.matched_path !== null) return behavior.matched_path;
  const patterns = Array.isArray(behavior.applies_to) ? behavior.applies_to : [];
  return patterns.length ? patterns[0] : null;
}

/**
 * Decides which behaviors a closing (or previewing) goal should be asked
 * about, per S4, and records how it got there per S6.
 *
 * `changedPaths` is the goal's own recorded changed set. `perFileCandidates`
 * is a function `(path) => behaviorRecords[]` returning `F(p)`: the active,
 * non-defect behaviors whose `applies_to` matches that one path -- a caller
 * already holding `overlappingBehaviors`'s output can build this by filtering
 * it per path; `governingBehaviors` in `lib/audit.mjs` will build its own from
 * a wider, touched-paths candidate set. `lookupActiveBehavior` is a function
 * `(id) => behaviorRecord | null` used only for the two ADDITIONS --
 * `verified_by_changed_test` and `in_conflict_with` -- each of which can name
 * a behavior outside every path's `F(p)`; it returns `null` for a behavior
 * that is missing, unreadable, retired, or carries a defect -- the same
 * exclusions `overlappingBehaviors` applies.
 *
 * Returns `{ behaviors, grain }`:
 * - `behaviors`: the deduplicated behavior records to ask about, each the
 *   original record, its `matched_path` preserved (see `matchedPatternFor`),
 *   plus `changed_path` (the path this run put it in play over) and, when the
 *   only reason it is present is an addition, `added_by`.
 * - `grain`: one row per changed path, `{ path, grain, reason?, affected?,
 *   per_file, asked }`, in the order `changedPaths` was given.
 *
 * A genuine git or filesystem failure from `declarationGrain` propagates
 * uncaught: it is not a grain decision, it is an unanswered question, and
 * swallowing it here would let a close proceed with an under-counted
 * question.
 */
// governs: B-18abff70, B-b53a0244, B-bf86bcf8
export function narrowBehaviorOverlap(workspace, baseCommit, changedPaths, perFileCandidates, lookupActiveBehavior, openConflictsOf = (record) => record.conflicts || [], headSource = "head") {
  const paths = [...new Set((changedPaths || []).filter(Boolean))];
  // One git process for every base version this call will need, seeded
  // before the per-path loop below reaches `declarationGrain`. A caller
  // (e.g. `governingBehaviors`) that already prefetched the same paths pays
  // nothing extra here: every path is already cached.
  prefetchBaseVersions(workspace, baseCommit, paths);
  const asked = new Map(); // behavior id -> { ...record, matched_path, changed_path, added_by? }
  const grain = [];

  const keep = (behavior, path) => {
    if (!asked.has(behavior.id)) {
      asked.set(behavior.id, { ...behavior, matched_path: matchedPatternFor(behavior), changed_path: path });
    }
  };
  // `added_by` is only ever attached the moment a behavior is *first* asked
  // about, and only when that first reason is the addition -- a behavior
  // already kept via F(p) on this path, or asked about via an earlier path,
  // is never relabeled.
  const add = (id, path, reason = "verified_by_changed_test") => {
    if (asked.has(id)) return false;
    const behavior = lookupActiveBehavior(id);
    if (!behavior) return false; // missing, unreadable, retired, or carries a defect
    asked.set(id, {
      ...behavior, matched_path: matchedPatternFor(behavior), changed_path: path, added_by: reason,
    });
    return true;
  };

  for (const path of paths) {
    const perFile = perFileCandidates(path) || [];
    const decision = declarationGrain(workspace, baseCommit, path, headSource);

    if (decision.grain === "file") {
      for (const behavior of perFile) keep(behavior, path);
      let additions = 0;
      for (const id of verifiedIdsAtFileGrain(workspace, baseCommit, path, decision, headSource)) {
        if (add(id, path)) additions += 1;
      }
      grain.push({
        path, grain: "file", reason: decision.reason,
        ...(decision.offending_lines?.length ? { offending_lines: decision.offending_lines } : {}),
        per_file: perFile.length, asked: perFile.length + additions,
      });
      continue;
    }

    const { changed, before, after } = decision;
    // A changed nameless piece is a changed declaration like any other here:
    // it carries its own `verifies:` anchor and must put those behaviors in
    // the question, now that such a path narrows instead of going to file
    // grain. `declByName` resolves a `(nameless #N)` key.
    const changedAll = [...changed, ...(decision.changed_nameless || [])];
    const affected = reach(before, after, changed, path);
    const governedAnywhere = allGovernedIds(before, after);
    const governedByAffected = affectedGovernedIds(before, after, affected);

    const kept = perFile.filter((behavior) => (
      !governedAnywhere.has(behavior.id)
      || governedByAffected.has(behavior.id)
      || fileGrainCoversPath(behavior, path)
    ));
    // Narrowing only removes (S4): the kept set never grows past F(p).
    assert.ok(kept.every((behavior) => perFile.some((candidate) => candidate.id === behavior.id)),
      `narrowing invariant violated for ${path}: kept a behavior not in F(p)`);
    for (const behavior of kept) keep(behavior, path);

    const askedIds = new Set(kept.map((behavior) => behavior.id));
    for (const id of verifiedByChangedDeclarations(before, after, changedAll)) {
      add(id, path);
      if (asked.has(id)) askedIds.add(id);
    }

    grain.push({
      path, grain: "declaration", affected,
      per_file: perFile.length, asked: askedIds.size,
    });
  }

  /**
   * S4's second addition, `in_conflict_with`: every active behavior in an
   * open conflict (S9) with a behavior already in the question is asked about
   * too, whatever path it applies to -- two rules the catalog says disagree
   * are one question, not two, and a change that reaches one side must be
   * judged against the other. Applied to the whole set after every path,
   * declaration- and file-grain alike, and to a fixed point: a counterpart
   * just added is "already in the set" for its own conflicts. `add` already
   * excludes a counterpart that is missing, retired, or carries a defect, so
   * a defect-carrying side stays out exactly as it does from F(p). Each
   * addition is counted on the grain row of the path whose behavior pulled
   * it in, so `asked` still sums to the behaviors the refusal names.
   */
  let grew = true;
  while (grew) {
    grew = false;
    for (const record of [...asked.values()]) {
      // `openConflictsOf` is the caller's reading of the pair -- from either
      // side of it when the caller has the catalog in hand -- defaulting to
      // the record's own entries when it does not.
      for (const entry of openConflictsOf(record)) {
        if (!add(entry.with, record.changed_path, "in_conflict_with")) continue;
        grew = true;
        const row = grain.find((item) => item.path === record.changed_path);
        if (row) row.asked += 1;
      }
    }
  }

  return { behaviors: [...asked.values()], grain };
}

/**
 * Whether a file-grain path's verifies anchors, in either version, name
 * `behavior` -- `verifiedIdsAtFileGrain` through the refusal's shared `memo`.
 */
// governs: B-d3f53dd7
function fileGrainVerifies(workspace, baseCommit, path, decision, behavior, memo, headSource = "head") {
  const key = headSource === "head" ? `verifies\0${path}` : `verifies\0${headSource}\0${path}`;
  if (!memo.has(key)) memo.set(key, verifiedIdsAtFileGrain(workspace, baseCommit, path, decision, headSource));
  return memo.get(key).has(behavior.id);
}

/**
 * The changed declarations that put `behavior` in `narrowBehaviorOverlap`'s
 * question, as sorted `path:name` strings, or the changed `path` itself where
 * that path is at file grain. Asked only for a behavior a refusal names, so
 * the per-declaration reach it needs is paid only then.
 *
 * Per changed path, by the rule that kept the behavior there:
 * - file grain, the behavior in `F(p)`: the path;
 * - declaration grain, the behavior in `F(p)` but anchored nowhere in the
 *   file, given file grain there, or governed by a nameless declaration: every
 *   changed declaration in the path, since any one of them puts it in play,
 *   or the path itself when the version compared names no changed one;
 * - declaration grain, governed by an affected declaration: each changed
 *   declaration whose own reach governs it, or all of them when none does
 *   alone and only their combination reaches it;
 * - a changed declaration whose `verifies` names it.
 *
 * A path that did not put the behavior in play contributes nothing; an
 * `in_conflict_with` addition is pulled by its counterpart, which the caller
 * reads. `memo` (a Map) is shared across one refusal's behaviors so each
 * path's grain and each declaration's reach is computed once.
 */
// governs: B-d3f53dd7
export function pullingDeclarations(workspace, baseCommit, changedPaths, behavior, perFileCandidates, memo = new Map(), headSource = "head") {
  const pulled = new Set();
  for (const path of [...new Set((changedPaths || []).filter(Boolean))]) {
    const inFile = (perFileCandidates(path) || []).some((candidate) => candidate.id === behavior.id);
    const gkey = headSource === "head" ? `grain\0${path}` : `grain\0${headSource}\0${path}`;
    if (!memo.has(gkey)) memo.set(gkey, declarationGrain(workspace, baseCommit, path, headSource));
    const decision = memo.get(gkey);
    if (decision.grain === "file") {
      if (inFile || fileGrainVerifies(workspace, baseCommit, path, decision, behavior, memo, headSource)) pulled.add(path);
      continue;
    }
    const { changed, before, after } = decision;
    const named = (name) => `${path}:${name}`;
    // A changed nameless piece is named by its `(nameless #N)` key, the same
    // key `declByName` and `reach` use, so a refusal over a path whose only
    // change was a nameless statement names that piece instead of the whole
    // path.
    const changedAll = [...changed, ...(decision.changed_nameless || [])];
    // "Every changed declaration" with none to name is the path that changed.
    const everyChanged = () => (changedAll.length ? changedAll.map(named) : [path]);
    const verifying = changedAll.filter((name) => [declByName(before, name), declByName(after, name)]
      .some((decl) => (decl?.verifies || []).includes(behavior.id)));
    for (const name of verifying) pulled.add(named(name));
    if (!inFile) continue;
    const namelessGoverns = [...before.declarations, ...after.declarations]
      .some((decl) => (decl.kind === "nameless" || decl.name === null) && governsIdsOf(decl).includes(behavior.id));
    if (!allGovernedIds(before, after).has(behavior.id) || fileGrainCoversPath(behavior, path) || namelessGoverns) {
      for (const item of everyChanged()) pulled.add(item);
      continue;
    }
    const akey = headSource === "head" ? `affected\0${path}` : `affected\0${headSource}\0${path}`;
    if (!memo.has(akey)) memo.set(akey, affectedGovernedIds(before, after, reach(before, after, changed, path)));
    if (!memo.get(akey).has(behavior.id)) continue; // narrowed away on this path
    const alone = changed.filter((name) => {
      const rkey = headSource === "head" ? `reach\0${path}\0${name}` : `reach\0${headSource}\0${path}\0${name}`;
      if (!memo.has(rkey)) memo.set(rkey, affectedGovernedIds(before, after, reach(before, after, [name], path)));
      return memo.get(rkey).has(behavior.id);
    });
    for (const item of alone.length ? alone.map(named) : everyChanged()) pulled.add(item);
  }
  return [...pulled].sort();
}

/**
 * The declarations the goal CHANGED that `behavior` itself anchors, as sorted
 * `path:name` strings, or the changed `path` itself where that path is at file
 * grain. Empty when the change only reached the behavior's neighbourhood.
 *
 * `pullingDeclarations` answers "what put this behavior in the question",
 * which reach makes wide: ten changed declarations in one large module mark
 * hundreds affected, and a behavior anchored at any of them is pulled in. This
 * answers the narrower question "did the change rewrite the code this
 * behavior's own record points at", which is what a waiver is a claim about.
 *
 * Per changed path:
 * - file grain, the behavior in `F(p)`: the path. A file-grain path cannot say
 *   which declarations changed, so it must not be read as saying none of the
 *   behavior's own did.
 * - declaration grain, the behavior in `F(p)` with a `file_grain` entry naming
 *   this path: the path, for the same reason -- the record asked to be judged
 *   at file grain here.
 * - declaration grain otherwise: each changed declaration whose `governs`, in
 *   either version, names the behavior; and each changed declaration whose
 *   `verifies` names it, since a changed test that checks the behavior is a
 *   change about the behavior.
 *
 * - declaration grain, the behavior in `F(p)` anchored at no declaration in
 *   the file at all, in `governs` or in `verifies`: the path. The file holds
 *   no answer about this behavior either way, which is why narrowing keeps it
 *   unconditionally, so it must not be read as saying none of the behavior's
 *   own declarations changed.
 *
 * A behavior anchored at a nameless declaration the goal changed has that
 * piece, named `path:(nameless #N)`, as its changed anchor: `declarationGrain`
 * reports changed nameless pieces in `changed_nameless`, and they count like
 * any other changed declaration.
 *
 * `memo` (a Map) shares each path's grain decision with `pullingDeclarations`.
 */
// governs: B-32f943f0, B-d3f53dd7
export function changedAnchors(workspace, baseCommit, changedPaths, behavior, perFileCandidates, memo = new Map(), headSource = "head") {
  const anchored = new Set();
  for (const path of [...new Set((changedPaths || []).filter(Boolean))]) {
    const inFile = (perFileCandidates(path) || []).some((candidate) => candidate.id === behavior.id);
    const gkey = headSource === "head" ? `grain\0${path}` : `grain\0${headSource}\0${path}`;
    if (!memo.has(gkey)) memo.set(gkey, declarationGrain(workspace, baseCommit, path, headSource));
    const decision = memo.get(gkey);
    if (decision.grain === "file") {
      if (inFile || fileGrainVerifies(workspace, baseCommit, path, decision, behavior, memo) ||
        fileGrainGoverns(workspace, baseCommit, path, behavior, headSource)) anchored.add(path);
      continue;
    }
    const { changed, before, after } = decision;
    if (inFile && fileGrainCoversPath(behavior, path)) {
      anchored.add(path);
      continue;
    }
    // Anchored nowhere in the file: the file says nothing about this behavior,
    // so it cannot be read as saying none of the behavior's own declarations
    // changed. Narrowing keeps such a behavior unconditionally for exactly
    // this reason, and crediting its waiver for free here would undo that.
    if (
      inFile &&
      !anchoredIdsInFile(before, after).has(behavior.id) &&
      !anchoredInAnotherFile(workspace, behavior, path)
    ) {
      anchored.add(path);
      continue;
    }
    // A changed nameless piece is named by its `(nameless #N)` key, as in
    // `pullingDeclarations`; its own `governs`/`verifies` anchor is a changed anchor.
    for (const name of [...changed, ...(decision.changed_nameless || [])]) {
      const decls = [declByName(before, name), declByName(after, name)];
      const governs = decls.some((decl) => governsIdsOf(decl).includes(behavior.id));
      const verifies = decls.some((decl) => (decl?.verifies || []).includes(behavior.id));
      if (governs || verifies) anchored.add(`${path}:${name}`);
    }
    // A removed base-side nameless statement is a changed anchor too: only
    // the base piece carries its anchor. An edited statement reads as one
    // removed plus one changed piece; the changed one already named it.
    const namedHere = [...anchored].some((entry) => entry.startsWith(`${path}:(nameless #`));
    (decision.removed_nameless || []).forEach((decl, i) => {
      if (namedHere) return;
      if (governsIdsOf(decl).includes(behavior.id) || (decl.verifies || []).includes(behavior.id)) {
        anchored.add(`${path}:(nameless removed #${i})`);
      }
    });
  }
  return [...anchored].sort();
}

/**
 * Whether the goal's change left every declaration `behavior` anchors in the
 * changed files byte-identical, so the controller can answer the unaffected
 * question itself: the behavior has no changed anchor (`changedAnchors` empty)
 * and is anchored, in `governs` or `verifies`, at a declaration of every
 * changed file it applies to, each judged at declaration grain. A behavior
 * with no anchor in one changed file it applies to, or judged at file grain
 * there, is not decided here and stays a question for the agent.
 */
// governs: B-32f943f0, B-d3f53dd7
export function unchangedAnchoredInChanged(workspace, baseCommit, changedPaths, behavior, perFileCandidates, memo = new Map(), headSource = "head") {
  if (changedAnchors(workspace, baseCommit, changedPaths, behavior, perFileCandidates, memo, headSource).length) return false;
  let anchoredSomewhere = false;
  for (const path of [...new Set((changedPaths || []).filter(Boolean))]) {
    if (!(perFileCandidates(path) || []).some((candidate) => candidate.id === behavior.id)) continue;
    const gkey = headSource === "head" ? `grain\0${path}` : `grain\0${headSource}\0${path}`;
    if (!memo.has(gkey)) memo.set(gkey, declarationGrain(workspace, baseCommit, path, headSource));
    const decision = memo.get(gkey);
    if (decision.grain === "file" || !anchoredIdsInFile(decision.before, decision.after).has(behavior.id)) return false;
    anchoredSomewhere = true;
  }
  return anchoredSomewhere;
}
