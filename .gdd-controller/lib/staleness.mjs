// Process designer: Rodney Willis
// Live, fail-open checks that a verified behavior may no longer be current.
// Nothing here is stored. The only write path is `behavior acknowledge`,
// which records a new anchor; this module only reads git.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { existsSync, paths, readJson, relative, slashPath } from "./core.mjs";
import {
  listBehaviors, listGoals, pathMatches, readBehavior, readBehaviorVerifications,
  readableBehaviors, resolveBehaviorVerification, sourceChangePaths, statementFingerprint,
} from "./audit.mjs";
import { gitProcessEnv } from "./refstore.mjs";

/**
 * Re-exported from where it now lives. `selectNextAction` needs it to answer
 * what governs the code a goal is working in, and `audit.mjs` cannot import
 * this module without a cycle, so the function moved down a layer and this
 * line keeps every caller's import path working.
 */
// governs: B-4320ae4e, B-74adcaf1
export { sourceChangePaths };

// governs: none
export function currentHead(workspace) {
  return git(workspace, ["rev-parse", "HEAD"]);
}

// governs: none
function git(workspace, args) {
  try {
    return execFileSync("git", ["-C", workspace, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      // Every git call in this controller runs under the C locale, so output
      // and stderr read the same whatever LANG the caller has set.
      env: gitProcessEnv(),
    }).trim();
  } catch {
    return "";
  }
}

/**
 * The commit of the newest anchor between `behavior.acknowledged` and the
 * newest statement-matching verification (`verifications.jsonl`, falling back
 * to legacy `behavior.verified` only when no JSONL entries exist for this id).
 * `ver >= ack` prefers the verification commit when non-null. Empty when git
 * cannot say or no anchor exists — fail-open, same as a shallow clone.
 */
// governs: B-0d1811d8
export function behaviorAnchor(workspace, behavior, verifications = null) {
  const entries = verifications ?? (readBehaviorVerifications(workspace).byBehavior.get(behavior.id) ?? []);
  const ackCommit = behavior.acknowledged?.commit || "";
  const ackAt = behavior.acknowledged?.at ? Date.parse(behavior.acknowledged.at) : NaN;
  let verCommit = "";
  let verAt = NaN;
  if (entries.length > 0) {
    const match = resolveBehaviorVerification(behavior, entries);
    if (match) {
      verAt = Date.parse(match.at);
      verCommit = match.commit || "";
    }
  } else if (behavior.verified?.at) {
    verAt = Date.parse(behavior.verified.at);
    const file = relativeBehaviorPath(behavior.id);
    const needle = `"at": "${behavior.verified.at}"`;
    verCommit = git(workspace, ["log", "-1", "--format=%H", "-S", needle, "--", file]);
  }
  if (verCommit && ackCommit) {
    if (Number.isFinite(verAt) && Number.isFinite(ackAt)) return verAt >= ackAt ? verCommit : ackCommit;
    return Number.isFinite(verAt) ? verCommit : ackCommit;
  }
  return verCommit || ackCommit || "";
}

// governs: none
function relativeBehaviorPath(behaviorId) {
  return `.gdd/behaviors/${behaviorId}.json`;
}

/**
 * A verified behavior whose statement changed since its last verification, or
 * whose applies_to path has a commit strictly after its newest anchor. Advisory:
 * a commit on the file is not a rule change. Returns null when the check cannot
 * run or does not apply.
 */
// governs: B-0d1811d8
export function staleFlag(workspace, behavior, verifications = null) {
  if (behavior.status !== "active") return null;
  const entries = verifications ?? (readBehaviorVerifications(workspace).byBehavior.get(behavior.id) ?? []);
  if (entries.length > 0) {
    const stmtFp = statementFingerprint(behavior.statement);
    const byNewest = [...entries].sort((a, b) => (Date.parse(b.at) - Date.parse(a.at)) || a.id.localeCompare(b.id));
    const latestAny = byNewest[0];
    const latestMatching = byNewest.find((entry) => entry.statement_fingerprint === stmtFp) ?? null;
    if (latestAny && (!latestMatching || Date.parse(latestAny.at) > Date.parse(latestMatching.at))) {
      const ackAt = behavior.acknowledged?.at ? Date.parse(behavior.acknowledged.at) : NaN;
      const anyAt = Date.parse(latestAny.at);
      if (!Number.isFinite(ackAt) || ackAt < anyAt) {
        return {
          reason: "statement_changed",
          since_commit: latestAny.commit ?? null,
          since_date: behavior.updated_at,
          path: slashPath(relative(workspace, paths.behavior(workspace, behavior.id))),
        };
      }
    }
  } else if (!behavior.verified?.at && !behavior.acknowledged?.commit) {
    return null;
  }
  if (!existsSync(join(workspace, ".git"))) return null;
  const anchor = behaviorAnchor(workspace, behavior, entries);
  if (!anchor) return null;
  let newest = { commit: "", date: "", path: "" };
  for (const path of behavior.applies_to || []) {
    const log = git(workspace, ["log", "--format=%H %cI", `${anchor}..HEAD`, "--", path]);
    if (!log) continue;
    const [commit, date] = log.split("\n")[0].split(" ");
    if (commit && (!newest.date || date > newest.date)) newest = { commit, date, path };
  }
  if (!newest.commit) return null;
  return { since_commit: newest.commit, since_date: newest.date, path: newest.path };
}

/** Active, clean behaviors whose applies_to overlaps any of the changed paths. */
// governs: none
export function overlappingBehaviors(workspace, changedPaths) {
  const pathsTouched = [...new Set((changedPaths || []).filter(Boolean))];
  if (!pathsTouched.length) return [];
  const hits = [];
  for (const id of listBehaviors(workspace)) {
    const record = readBehavior(workspace, id);
    if (record.status !== "active" || record.defect) continue;
    const matched = (record.applies_to || []).find((pattern) =>
      pathsTouched.some((path) => pathMatches(pattern, path)));
    if (matched) hits.push({ ...record, matched_path: matched });
  }
  return hits;
}

/**
 * Reversal's git questions, each fail-closed. Every other git use in this file
 * is advisory and fails open; these decide whether files get written, so an
 * unanswerable question is a refusal rather than a shrug.
 */
// governs: none
export function reversalGit(workspace) {
  /**
   * `--literal-pathspecs` on every call. A recorded path is a filename, never a
   * pattern, but git reads a pathspec as wildmatch by default — so a file
   * genuinely named `x[AB].txt` made `git log` collect commits that touched
   * `xA.txt`, and the reversal refused `commit_spans_goals` naming a commit
   * that had never touched the goal's path at all. `validChangedPath` already
   * refuses `*` and `?` for this reason; `[` is a legal filename character and
   * refusing it would be the wrong fix, so the pathspec is made literal here
   * instead, for every question rather than the one that was found.
   */
  const gitArgs = (args) => ["-C", workspace, "--literal-pathspecs", ...args];
  const raw = (args) => {
    try {
      return { ok: true, out: execFileSync("git", gitArgs(args), {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 512 * 1024 * 1024,
        env: gitProcessEnv(),
      }) };
    } catch {
      return { ok: false, out: "" };
    }
  };
  /** The same, handing back bytes: a file is not a string. */
  const rawBuffer = (args) => {
    try {
      return { ok: true, out: execFileSync("git", gitArgs(args), {
        stdio: ["ignore", "pipe", "ignore"], maxBuffer: 512 * 1024 * 1024,
        env: gitProcessEnv(),
      }) };
    } catch {
      return { ok: false, out: null };
    }
  };
  const run = (args) => {
    const result = raw(args);
    return { ok: result.ok, out: result.out.trim() };
  };
  return {
    isRepository: () => run(["rev-parse", "--git-dir"]).ok,
    /**
     * The repository's own root, which is not necessarily the workspace.
     *
     * Every question below is answered in repository-root-relative terms while
     * a recorded path is workspace-relative. A workspace one directory down
     * inside its repository made the two disagree silently and completely: git
     * was asked about `service.mjs` while the write landed on
     * `app/service.mjs`, so the dirty check never matched and the base lookup
     * answered about a different file. Not one unlucky path — every path.
     *
     * Nothing here should be handed a path that has not been resolved into
     * this frame first.
     */
    repositoryRoot: () => {
      const top = run(["rev-parse", "--show-toplevel"]);
      return top.ok && top.out ? top.out : null;
    },
    hasCommit: (sha) => run(["cat-file", "-e", `${sha}^{commit}`]).ok,
    /**
     * What a commit holds at a path: its file mode, its object type and its
     * object id, or absence, or an admission that git could not say.
     *
     * `ls-tree` distinguishes those three; `cat-file -e` cannot. That command
     * fails identically for "this path is not in the tree" and "the object is
     * missing or unreadable", and absence is the one answer that means delete —
     * so an unfetched blob in a partial clone, or a corrupt object, deleted the
     * file and reported success. Reading the tree also yields the mode, which a
     * restore needs: a file committed executable came back at the umask default.
     */
    entryAt: (commitish, path) => {
      const listed = run(["ls-tree", "--full-tree", "-z", commitish, "--", path]);
      if (!listed.ok) return { unknown: true };
      if (!listed.out) return { absent: true };
      const match = /^(\d{6}) (\w+) ([0-9a-f]+)\t/.exec(listed.out.split("\0").filter(Boolean)[0] || "");
      return match ? { mode: match[1], objectType: match[2], oid: match[3] } : { unknown: true };
    },
    /**
     * An object's bytes. Bytes, not a decoded string: reading as utf8 replaced
     * every byte that is not valid UTF-8 with U+FFFD, so restoring any binary
     * file corrupted it while reporting success.
     */
    blobBytes: (oid) => {
      const shown = rawBuffer(["cat-file", "blob", oid]);
      return shown.ok ? { bytes: shown.out } : { unknown: true };
    },
    /**
     * The object id of the bytes on disk. This is how a path is checked against
     * what the repository actually holds, rather than against what `git status`
     * is willing to mention — status stays silent about a `skip-worktree` or
     * `assume-unchanged` file, and comparing content catches both.
     *
     * `--no-filters` because the question is whether these exact bytes are
     * recoverable, and `hash-object` otherwise answers a different one: what
     * git *would commit*, after running the path's clean filter. Any lossy
     * clean filter then makes a working file hash equal to a blob it does not
     * match — `nbstripout` is the ordinary case, and it strips precisely the
     * part of a notebook that exists only in the working tree. The reversal
     * read "accounted for" and deleted hours of uncommitted output while
     * `git status` was calling the file modified.
     *
     * This over-refuses wherever a filter or `core.autocrlf` legitimately
     * transforms a clean file. That is correct rather than merely safe: the
     * restore writes raw blob bytes with no smudge, so a path whose worktree
     * form differs from its blob is one this command cannot faithfully put
     * back either.
     */
    hashFile: (absolutePath) => {
      const hashed = run(["hash-object", "--no-filters", "--", absolutePath]);
      return hashed.ok && /^[0-9a-f]{40,}$/.test(hashed.out) ? hashed.out : null;
    },
    /**
     * Commits between the base and HEAD that touched any of these paths, or
     * null when git could not answer. Returning an empty list on failure
     * silently disabled the interleaved-commit refusal.
     */
    commitsTouching: (base, paths) => {
      if (!paths.length) return [];
      const log = run(["log", "--format=%H", `${base}..HEAD`, "--", ...paths]);
      return log.ok ? log.out.split("\n").filter(Boolean) : null;
    },
    /**
     * Every path one commit touched, or null when git could not say.
     *
     * `-z`, because `core.quotePath` defaults on and renders a non-ASCII name
     * as a C-quoted octal escape. Comparing that spelling against the recorded
     * path made every goal touching such a file refuse `commit_spans_goals`,
     * naming the goal's own file as one it never recorded — the same two-frames
     * mistake this module exists to stop, one layer up.
     */
    pathsInCommit: (sha) => {
      const show = raw(["show", "--name-only", "-z", "--format=", sha]);
      return show.ok ? show.out.split("\0").map((path) => path.replace(/^\n+/, "")).filter(Boolean) : null;
    },
  };
}

/**
 * Split a goal's recorded paths into the ones it may undo and the ones it may
 * not. A path is *shared* when an active behavior established by some other
 * goal governs it: reverting there would withdraw a sentence another goal is
 * still standing behind, which no refusal of this goal has any business doing.
 * Everything else is *owned*.
 *
 * A behavior this goal established itself does not make a path shared — the
 * refusal retires those anyway — and a behavior carrying a defect does not
 * either: `behavior-policy.md` says a defect-carrying behavior is a description
 * of what the application wrongly does, not a requirement anyone is defending,
 * so it is not a claim a refusal must protect. That exception is deliberate and
 * has to be said out loud wherever "an active behavior governs it" is written,
 * because a defect-carrying behavior is still `status: "active"`.
 *
 * A path another goal also *recorded as changed* is shared too, whether or not
 * any behavior mentions it. `CON-0003` says reversal is scoped to paths this
 * goal alone touched, and consulting behaviors alone did not deliver that: a
 * later goal that changed the same file and closed on it had its committed work
 * rewound to this goal's base, its own evidence left describing code that no
 * longer existed, and nothing reported it. A goal that was itself cancelled is
 * not standing behind anything and does not make a path shared.
 */
// governs: B-fdab280b
export function partitionRecordedPaths(workspace, recordedPaths, goalId) {
  /** What every other live goal recorded as changed, by path. */
  const claimedElsewhere = new Map();
  /**
   * A goal whose own state cannot be read is not a goal with no claims. Skipping
   * it made its recorded paths look unclaimed, so reversal treated them as this
   * goal's own and rewound work another satisfied goal was standing behind, with
   * nothing reported. Every other unanswerable question here refuses; this one
   * decides whether files are written, so it refuses too.
   */
  const unreadable = [];
  for (const otherId of listGoals(workspace)) {
    if (otherId === goalId) continue;
    let other = null;
    let graph = null;
    try {
      other = readJson(paths.goal(workspace, otherId));
      graph = readJson(paths.graph(workspace, otherId));
    } catch { unreadable.push(otherId); continue; }
    /**
     * Parseable is not the same as usable, and only the second one answers the
     * question. A `graph.json` holding `[]`, `{}` or `42` parses perfectly,
     * yields no nodes, and so reports that the goal claims nothing — which is
     * indistinguishable from a goal that really claims nothing, and rewound
     * another goal's shipped work under exactly the corruption this check was
     * added for. `null` did not even reach that point: it threw a TypeError out
     * of a command whose refusals are the safety mechanism.
     */
    const usable = other && typeof other === "object" && typeof other.status === "string"
      && graph && typeof graph === "object" && Array.isArray(graph.nodes)
      // Down to the elements, not just the container. An array holding a null
      // yields fewer claims than the goal really makes, which is the same
      // under-reporting this gate was added to stop — one layer in.
      && graph.nodes.every((node) => node && typeof node === "object");
    if (!usable) { unreadable.push(otherId); continue; }
    if (other.status === "cancelled") continue;
    for (const claimed of sourceChangePaths(graph)) {
      // Folded, because the filesystem folds: a live goal recording
      // `LIB/keep.mjs` is claiming the same file as one recording
      // `lib/keep.mjs`, and leaving a path alone is the safe direction to err.
      const key = String(claimed).normalize("NFC").toLowerCase();
      if (!claimedElsewhere.has(key)) claimedElsewhere.set(key, []);
      if (!claimedElsewhere.get(key).includes(otherId)) claimedElsewhere.get(key).push(otherId);
    }
  }
  const owned = [];
  const shared = [];
  for (const path of [...new Set((recordedPaths || []).filter(Boolean))]) {
    const governing = [];
    for (const id of listBehaviors(workspace)) {
      const record = readBehavior(workspace, id);
      if (record.status !== "active" || record.defect) continue;
      if ((record.source || {}).goal_id === goalId) continue;
      const matched = (record.applies_to || []).find((pattern) => pathMatches(pattern, path));
      if (matched) governing.push({ behavior_id: id, goal_id: (record.source || {}).goal_id || null, matched });
    }
    const alsoRecordedBy = claimedElsewhere.get(String(path).normalize("NFC").toLowerCase()) || [];
    if (governing.length || alsoRecordedBy.length) {
      shared.push({ path, governed_by: governing, also_recorded_by: alsoRecordedBy });
    } else owned.push(path);
  }
  return { owned, shared, unreadable };
}

/**
 * Behaviors a query should surface as possibly stale. Fail-open — including on
 * the read: the git questions below already shrug rather than throw, and a
 * record that will not parse cannot be stale-checked either. `gdd bugs` reports
 * that record itself, so the skip is not silent.
 */
// governs: B-0d1811d8
export function staleBehaviors(workspace) {
  const verifications = readBehaviorVerifications(workspace).byBehavior;
  const flagged = [];
  for (const record of readableBehaviors(workspace).records) {
    const stale = staleFlag(workspace, record, verifications.get(record.id) ?? []);
    if (stale) flagged.push({ id: record.id, statement: record.statement, applies_to: record.applies_to, stale });
  }
  return flagged.sort((a, b) => String(b.stale.since_date).localeCompare(String(a.stale.since_date))
    || a.id.localeCompare(b.id));
}
