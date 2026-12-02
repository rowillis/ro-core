// Process designer: Rodney Willis
// Goal cancellation working-tree reversal: safe canonical target checks and restore plans.
import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { trimAsciiWhitespace, validChangedPath } from "./behavior-gates.mjs";
import { ControllerError, existsSync, fail, mkdirSync, paths, relative } from "./core.mjs";
import { unreadableGoals } from "./goal-snapshot.mjs";
import { nfc } from "./grant.mjs";
import { resolveAdapterOption } from "./platform.mjs";
import { literal } from "./presentation.mjs";
import { partitionRecordedPaths, reversalGit, sourceChangePaths } from "./staleness.mjs";
import { shellQuote } from "./testruns.mjs";

/**
 * Where a recorded path actually lands, and every reason it must not be written.
 *
 * A recorded path is a *spelling*. The filesystem resolves spellings, and it
 * does not resolve them the way a string comparison does: on a case-insensitive
 * filesystem `LIB/keep.mjs` opens `lib/keep.mjs`, a symlinked directory at any
 * position leads somewhere else entirely, and a hardlink is indistinguishable
 * from an ordinary file while sharing its bytes with a file in another project.
 * Three rounds of review found this same defect wearing a new spelling each
 * time — `.GIT/config`, `tools/config` where `tools` is a symlink to `.git`,
 * `LIB/keep.mjs`, `vendor/inner/.git/HEAD` — because every guard compared
 * strings, and each fix taught the guard one more string.
 *
 * So nothing here compares the recorded spelling to a list. The path is
 * resolved to what the kernel says it is, and that resolved form is what every
 * later question is asked about: the refusals below, the accounting against
 * HEAD, the base lookup, and the write. `realpathSync.native` rather than
 * `realpathSync`, because only the native call asks the kernel how this
 * filesystem folds case; the JavaScript implementation of the same name returns
 * `LIB` unchanged and would have missed most of what is listed above.
 *
 * A resolved form that disagrees with the spelling is refused rather than
 * followed. The goal recorded one file and the filesystem found another, and
 * deciding which of the two was meant is exactly the guess this command exists
 * not to make.
 */
// governs: B-f7d06c20, B-0c804fe3
function canonicalTarget(workspace, gitRoot, path) {
  const refuse = (why) => ({ refuse: `${path}: ${why}` });
  let workspaceReal = null;
  try { workspaceReal = realpathSync.native(workspace); } catch { return refuse("this workspace cannot be resolved on disk"); }
  const spelled = join(workspaceReal, path);
  let resolved = null;
  try {
    resolved = realpathSync.native(spelled);
  } catch {
    /**
     * Not there yet, which is ordinary — a restore creates the file. Refusing
     * when its parent was also absent made a whole class of goal unreversible:
     * a goal that deleted a directory of files left neither the files nor the
     * directory, which is the most recoverable change there is.
     *
     * So the deepest ancestor that does exist is resolved and the missing tail
     * rebuilt onto it. A case-folded or symlinked ancestor is still caught,
     * because it exists and therefore resolves; a simply-absent one is no
     * longer mistaken for danger.
     */
    const missing = [basename(spelled)];
    let ancestor = dirname(spelled);
    let ancestorReal = null;
    for (;;) {
      try { ancestorReal = realpathSync.native(ancestor); break; } catch { /* keep walking up */ }
      const parent = dirname(ancestor);
      if (parent === ancestor) break;
      missing.unshift(basename(ancestor));
      ancestor = parent;
    }
    if (ancestorReal === null) return refuse("no part of the path exists on disk, so where it would land cannot be established");
    resolved = join(ancestorReal, ...missing);
  }
  if (nfc(resolved) !== nfc(spelled)) {
    return refuse(`opens ${resolved}, which is not the path that was recorded — this filesystem resolves the two to different files`);
  }
  if (resolved !== gitRoot && !resolved.startsWith(gitRoot + sep)) {
    return refuse(`resolves to ${resolved}, outside the repository at ${gitRoot}`);
  }
  const gitPath = resolved.slice(gitRoot.length + 1).split(sep).join("/");
  // Any `.git` component, at any depth: the repository's own internals, a
  // nested repository's, or the file that ties a linked worktree to its
  // repository. None of them is a path a goal changes, and the outer
  // `git status` never mentions what is inside them. Compared case-blind, as
  // git itself does: `.GIT` is the git directory on a case-insensitive
  // filesystem, and git refuses to track it anywhere, so on a case-sensitive
  // one it is never a file a goal changed either.
  if (gitPath.split("/").some((part) => part.toLowerCase() === ".git")) {
    return refuse("it is inside a git directory — repository internals, a nested repository, or a worktree link are not paths a goal changes");
  }
  const canonicalState = join(workspaceReal, ".gdd");
  if (resolved === canonicalState || resolved.startsWith(canonicalState + sep)) {
    return refuse("canonical state is written by the controller through the transaction, not recorded as a changed path");
  }
  let stat = null;
  try { stat = lstatSync(resolved); } catch { stat = null; }
  if (stat) {
    if (stat.isDirectory()) return refuse("it is a directory on disk; reversal writes files");
    if (stat.isSymbolicLink()) return refuse("it is a symbolic link; reversal writes files, not the things they point at");
    if (!stat.isFile()) return refuse("it is not a regular file");
    /**
     * A hardlink is an ordinary directory entry. `lstat` does not call it a
     * link, `realpath` shows nothing unusual, and no amount of path resolution
     * can find the other names for the same bytes — writing it rewrites a file
     * somewhere else that git has never held. Content-addressed stores make
     * this ordinary rather than exotic: pnpm, nix and ccache all hardlink into
     * a shared store, and a write-through corrupts it for every other project
     * on the machine.
     */
    if (stat.nlink > 1) {
      return refuse(`it has ${stat.nlink} hard links, so writing it would rewrite the same bytes under another name that git has never held`);
    }
  }
  let parent = null;
  try {
    const parentStat = lstatSync(dirname(resolved));
    if (parentStat.isDirectory()) parent = { dev: parentStat.dev, ino: parentStat.ino };
  } catch { parent = null; }
  return { full: resolved, gitPath, exists: Boolean(stat), diskMode: stat ? stat.mode : null, parent };
}

/**
 * Whether the repository can positively account for what is on disk at a path,
 * or the reason it cannot.
 *
 * The check this replaces asked `git status` for the dirty paths and looked the
 * recorded path up in the list. That concludes safety from git declining to
 * mention something, and git declines to mention a great deal: a file under an
 * ignored directory (status names `build/`, never `build/out.bin`), anything
 * inside a nested repository or a linked worktree (collapsed to a single
 * entry), and any path flagged `skip-worktree` or `assume-unchanged`, which are
 * silent by design — that is what they are for. Each of those was a real file
 * deleted or overwritten with its only copy.
 *
 * The question is therefore asked positively, and about content rather than
 * about git's willingness to speak: this file must be exactly what HEAD says it
 * is, byte for byte and mode for mode. Anything git cannot confirm — untracked,
 * ignored, invisible, modified, or simply unanswered — refuses instead of being
 * written over.
 */
// governs: B-ab891db2, B-e66944f0
export function accountForPath(git, target, options = {}) {
  const adapter = resolveAdapterOption(options);
  const head = git.entryAt("HEAD", target.gitPath);
  if (head.unknown) return `git could not say what HEAD holds at ${target.path}`;
  if (!target.exists) {
    return head.absent ? null
      : `${target.path} is missing from the working tree but present at HEAD, so the tree is not at the commit it claims`;
  }
  if (head.absent) return `${target.path} is not tracked at HEAD, so its content exists nowhere else and reversal will not write over it`;
  if (head.objectType !== "blob") return `${target.path} is a ${head.objectType} at HEAD, not a file`;
  if (!["100644", "100755"].includes(head.mode)) return `${target.path} is mode ${head.mode} at HEAD; reversal writes ordinary files`;
  const onDisk = git.hashFile(target.full);
  if (onDisk === null) return `git could not read ${target.path} to compare it against HEAD`;
  if (onDisk !== head.oid) return `${target.path} differs from its committed content; reversal will not overwrite work that is not committed`;
  if (adapter.checkShortcutExecuteBit && ((target.diskMode & 0o111) !== 0) !== (head.mode === "100755")) {
    return `${target.path} has a different executable bit than HEAD records`;
  }
  return null;
}

/**
 * What refusing this goal would undo, and everything that stops it. Computed
 * whole before a single byte is written, so a refusal that cannot act safely
 * refuses having changed nothing — the tree is only touched once every question
 * below has an answer.
 */
/**
 * A path can hold three things, and the reversal must tell them apart: a file,
 * nothing, or something that is not a file at all.
 *
 * `readBytesIfPresent` collapses the third into a crash — it is
 * `existsSync ? readFileSync : null`, and `existsSync` is true for a directory,
 * so a process that dropped a directory where the reversal had just deleted a
 * file made the rollback throw `EISDIR` uncaught, out of the mechanism that
 * exists so a caller can tell a clean rollback from a crash mid-write.
 * Answering `null` there would be worse than the crash: `null` means absent,
 * and restoring absence is `rmSync` — the "fix" would delete the directory
 * somebody had just created.
 */
// governs: B-00a55e0b
const FOREIGN = Symbol("not a regular file");
// governs: B-00a55e0b
function bytesAtTarget(full) {
  let stat = null;
  try { stat = lstatSync(full); } catch { return null; }
  if (!stat.isFile()) return FOREIGN;
  try { return readFileSync(full); } catch { return FOREIGN; }
}

/**
 * Put bytes at a path without ever opening that path for writing.
 *
 * `writeFileSync(full, ...)` resolves the name a second time, after every check
 * has already run against it. A hardlink arriving in that gap — a store-linking
 * installer, a `cp -al` snapshot, a dedup backup — makes the write go straight
 * through the shared inode into a file the repository has no claim on and no
 * copy of. The `nlink` refusal in `canonicalTarget` is real but it is a check,
 * and a check plus a later write is a race: two git subprocesses and a full read
 * of the file separate them, so the window grows with the size of the content.
 *
 * A rename cannot do that. It replaces the directory entry rather than the
 * inode behind it, never follows a symlink at the final component, and takes
 * the same time whatever the file's size — so this closes the class instead of
 * narrowing the window, and closes it for symlinks at the same time.
 */
/**
 * Whether the directories leading to a path are still the ones that were
 * checked, and are still directories rather than links to somewhere else.
 *
 * Renaming closed the final component: the write can no longer be carried
 * through a hardlink or symlink named by the last segment. It does nothing for
 * the segments above it. `mkdir`, the temp write and the unlink all name the
 * path, and the kernel re-resolves every parent at each call — so a symlink
 * dropped over a parent directory after the checks had passed sent a restore,
 * and an unlink, to a file outside the repository. The command reported
 * success, because the verification pass reads by name too and saw exactly what
 * it had just written there.
 *
 * Node has no `openat`, so a single process cannot make resolving a path and
 * acting on it one operation. What it can do is stop carrying anything slow
 * between the two: this runs immediately before each syscall and immediately
 * after, with the git calls and the file read moved outside, so the gap is
 * adjacent stats rather than two subprocesses and a whole-file read. A change
 * caught by the second call means the operation may have gone somewhere else,
 * and that is reported rather than assumed away.
 */
// governs: B-96a28e71
function ancestryIntact(gitRoot, full, parent) {
  let cursor = gitRoot;
  const inside = dirname(full).slice(gitRoot.length + 1);
  for (const segment of inside ? inside.split(sep) : []) {
    cursor = join(cursor, segment);
    let step = null;
    try { step = lstatSync(cursor); } catch { step = null; }
    // Absent is fine and ordinary: a goal that deleted a directory left none of
    // it, and `makeParentDirectories` creates each component with this same
    // check. Nothing below an absent component can exist either, so there is
    // nothing further to be led through.
    if (step === null) return true;
    // `lstat`, so a symlink to a directory is not a directory.
    if (!step.isDirectory()) return false;
  }
  if (!parent) return true;
  try {
    const now = lstatSync(dirname(full));
    return now.isDirectory() && now.dev === parent.dev && now.ino === parent.ino;
  } catch { return false; }
}

/**
 * Create the directories a restore needs, one component at a time.
 *
 * `mkdirSync(..., { recursive: true })` is satisfied by a symlink that points at
 * a directory, so a goal that had deleted a whole directory could have `ln -s`
 * dropped where that directory was about to be recreated, and the restore wrote
 * through it. Creating each component and then checking what is actually there
 * refuses instead.
 */
// governs: B-96a28e71
function makeParentDirectories(gitRoot, full) {
  let cursor = gitRoot;
  const inside = dirname(full).slice(gitRoot.length + 1);
  for (const segment of inside ? inside.split(sep) : []) {
    cursor = join(cursor, segment);
    try { mkdirSync(cursor); } catch (error) { if (error.code !== "EEXIST") throw error; }
    const step = lstatSync(cursor);
    if (!step.isDirectory()) {
      fail("unsafe_target", `${relative(gitRoot, cursor)} is not a directory; reversal will not write through it`, { path: relative(gitRoot, cursor) });
    }
  }
}

// governs: B-96a28e71
let reversalTempCounter = 0;
// governs: B-96a28e71
function writeByRename(full, bytes, mode) {
  reversalTempCounter += 1;
  const temp = join(dirname(full), `.gdd-reversal-${process.pid}-${reversalTempCounter}.tmp`);
  try {
    // `wx` so a leftover temp is an error rather than something to write over.
    writeFileSync(temp, bytes, { flag: "wx" });
    if (mode !== null && mode !== undefined) chmodSync(temp, mode & 0o7777);
    renameSync(temp, full);
  } catch (error) {
    try { rmSync(temp, { force: true }); } catch { /* the original error is what matters */ }
    throw error;
  }
}

/** Whether two readings of a path are the same thing. `FOREIGN` equals nothing, including itself. */
// governs: B-00a55e0b
function sameContent(left, right) {
  if (left === FOREIGN || right === FOREIGN) return false;
  if (left === null || right === null) return left === right;
  return Buffer.compare(left, right) === 0;
}

/** How a rollback went, in one clause, for a message that has already said what failed. */
// governs: B-00a55e0b
export function rolledBackSummary(result) {
  return [
    result.failures.length ? `, except ${result.failures.join("; ")}` : "",
    result.untouched.length ? `. ${result.untouched.join(", ")} changed while the reversal was running and ${result.untouched.length === 1 ? "was" : "were"} left as ${result.untouched.length === 1 ? "it is" : "they are"}` : "",
    result.abandoned.length ? `. ${result.abandoned.join(", ")} could not be put back; restore with git --literal-pathspecs checkout HEAD -- ${result.abandoned.map(shellQuote).join(" ")}` : "",
  ].join("");
}

// governs: B-00a55e0b, B-9f72f273, B-dbe51f93, B-99a078cb, B-82843dda, B-e66944f0
export function reversalPlan(context, tx, options = {}) {
  const adapter = resolveAdapterOption(options);
  const stop = (code, message, details) => ({ refusal: { code, message, details: { goal_id: tx.goalId, ...details } } });
  const recorded = sourceChangePaths(tx.graph)
    .map((value) => validChangedPath(trimAsciiWhitespace(value), "recorded source change"));
  /**
   * `CON-0001` says *reversal* refuses when it cannot act safely, not that the
   * refusal does. A goal that recorded nothing has nothing to revert, and every
   * goal created before source changes were recorded is in that position —
   * including the one this stream exists because of. Refusing the cancel there
   * would withdraw the capability slice 1 shipped from every goal that predates
   * slice 3. So the reversal declines, says why on the event, and the refusal
   * proceeds. The conditions below are different: they mean there IS something
   * to revert and it cannot be done safely, which is a refusal.
   */
  if (!recorded.length) {
    return { declined: "the goal recorded no source changes, so there is nothing to reverse", revert: [], shared: [] };
  }
  const git = reversalGit(context.workspace);
  if (!git.isRepository()) {
    return { declined: "this workspace is not a git repository, so there is nothing to restore from", revert: [], shared: [] };
  }
  const base = tx.goal.base_commit;
  if (!base) {
    return stop("no_base_commit", `${tx.goalId} records no base_commit, so where it started is unknown — a goal that cannot say where it began cannot say what it changed`, {});
  }
  if (!git.hasCommit(base)) {
    return stop("base_commit_unreachable", `${tx.goalId} records base_commit ${base}, which this repository does not have`, { base_commit: base });
  }
  /**
   * The frame every path question is answered in. A recorded path is relative
   * to the workspace; `git status`, `ls-tree` and `log` all speak relative to
   * the repository root. Those are the same directory in most repositories and
   * a different one whenever the workspace sits below the root — where the
   * mismatch made git answer about `<root>/service.mjs` while the write landed
   * on `<root>/app/service.mjs`, for every recorded path rather than an unlucky
   * one. Resolved once here, and carried on each target from then on.
   */
  const reportedRoot = git.repositoryRoot();
  let gitRoot = null;
  try { gitRoot = reportedRoot ? realpathSync.native(reportedRoot) : null; } catch { gitRoot = null; }
  if (!gitRoot) {
    return stop("repository_root_unknown", `git could not report a usable root for the repository holding ${context.workspace}, and reversal will not resolve a path without knowing where the repository begins`, { reported: reportedRoot });
  }
  let workspaceReal = null;
  try { workspaceReal = realpathSync.native(context.workspace); } catch { workspaceReal = null; }
  if (!workspaceReal) {
    return stop("repository_root_unknown", `${context.workspace} cannot be resolved on disk`, {});
  }
  const { owned, shared, unreadable: unreadableGoals } = partitionRecordedPaths(context.workspace, recorded, tx.goalId);
  if (unreadableGoals.length) {
    return stop("goal_state_unreadable", `${unreadableGoals.join(", ")} could not be read, so whether ${tx.goalId} shares a path with ${unreadableGoals.length === 1 ? "it" : "them"} is unknown; reversal will not decide a path is its own by failing to read the goal that also claims it`, { goals: unreadableGoals });
  }
  const targets = owned.map((path) => ({ path, ...canonicalTarget(context.workspace, gitRoot, path) }));
  const unsafe = targets.filter((target) => target.refuse);
  if (unsafe.length) {
    return stop("unsafe_target", unsafe.map((target) => target.refuse).join("; "), { paths: unsafe.map((target) => target.path) });
  }
  const unaccounted = targets
    .map((target) => ({ path: target.path, why: accountForPath(git, target, { adapter }) }))
    .filter((entry) => entry.why);
  if (unaccounted.length) {
    return stop("working_tree_dirty", unaccounted.map((entry) => entry.why).join("; "), {
      paths: unaccounted.map((entry) => entry.path),
    });
  }
  /**
   * The interleave check compares against every recorded path, not only the
   * owned ones: a commit touching an owned path and a shared one is still this
   * goal's own work. Resolved into the repository frame so the comparison is
   * against what `git show` actually reports.
   */
  const inRepositoryFrame = (path) => {
    const target = canonicalTarget(context.workspace, gitRoot, path);
    if (!target.refuse) return target.gitPath;
    /**
     * Unresolvable, but still a path this goal recorded. Dropping it made the
     * interleave check blame the goal for touching a file "it never recorded" —
     * naming the very path it did record. The spelling is the honest fallback:
     * it cannot be written to, and it is not evidence of another goal's work.
     */
    const spelled = join(workspaceReal, path);
    return spelled.startsWith(gitRoot + sep) ? spelled.slice(gitRoot.length + 1).split(sep).join("/") : null;
  };
  const recordedGitPaths = new Set(recorded.map(inRepositoryFrame).filter(Boolean));
  const touching = git.commitsTouching(base, targets.map((target) => target.gitPath));
  if (touching === null) {
    return stop("history_unreadable", "git could not report which commits touched these paths, and reversal will not proceed without knowing whether another goal's work is in them", {});
  }
  /**
   * Canonical state travels in the same commit as the work it records — that is
   * how the process is meant to be used, and every commit in this repository
   * does it. Treating `.gdd/` as another goal's work would make reversal refuse
   * almost every time. Reversal never writes there anyway: the controller owns
   * those files and the refusal already rewrites them through the transaction.
   */
  const stateInRepoFrame = workspaceReal === gitRoot
    ? ".gdd/"
    : `${workspaceReal.slice(gitRoot.length + 1).split(sep).join("/")}/.gdd/`;
  const interleaved = [];
  for (const sha of touching) {
    const inCommit = git.pathsInCommit(sha);
    if (inCommit === null) {
      return stop("history_unreadable", `git could not report what commit ${sha} touched`, { commit: sha });
    }
    const outside = inCommit
      .filter((path) => !recordedGitPaths.has(path))
      .filter((path) => !path.startsWith(stateInRepoFrame));
    if (outside.length) interleaved.push({ commit: sha, also_touched: outside.slice(0, 10) });
  }
  if (interleaved.length) {
    return stop("commit_spans_goals", `${interleaved.length} commit${interleaved.length === 1 ? "" : "s"} touching this goal's paths also touched paths it never recorded; reversal cannot separate them`, { interleaved });
  }
  const restore = [];
  const unreadable = [];
  const unsupported = [];
  for (const target of targets) {
    const at = git.entryAt(base, target.gitPath);
    if (at.unknown) { unreadable.push(target.path); continue; }
    if (at.absent) { restore.push({ ...target, action: "delete", bytes: null, mode: null }); continue; }
    if (at.objectType !== "blob" || !["100644", "100755"].includes(at.mode)) {
      unsupported.push(`${target.path} is ${at.objectType} mode ${at.mode} at ${base}`);
      continue;
    }
    const blob = git.blobBytes(at.oid);
    if (blob.unknown) { unreadable.push(target.path); continue; }
    // The mode travels with the bytes. Restoring content at the umask default
    // brought a committed-executable script back non-executable, which fails
    // somewhere else entirely and gets blamed on something else.
    restore.push({ ...target, action: "restore", bytes: blob.bytes, mode: at.mode === "100755" ? 0o755 : 0o644 });
  }
  if (unsupported.length) {
    return stop("unsupported_base_entry", `${unsupported.join("; ")}; reversal restores ordinary files, not symlinks or submodules`, { paths: unsupported });
  }
  if (unreadable.length) {
    return stop("base_content_unreadable", `git could not read ${unreadable.join(", ")} at ${base}; reversal will not guess whether a path it cannot read should be deleted`, { paths: unreadable });
  }
  return {
    base_commit: base,
    revert: restore.map(({ path, action }) => ({ path, action })),
    shared,
    /**
     * Snapshot before writing, so a commit that fails after the files changed
     * puts them back. The same shape `goal close` uses for behaviour records,
     * and it matters more here: those are recoverable from the catalog, and a
     * half-reverted working tree is recoverable from nothing.
     */
    apply: () => {
      /**
       * What has actually been written, in the order it was written, and what
       * was written to it. The rollback used to work from a snapshot of every
       * target taken before anything happened, which made the *refusal* path a
       * writer; that is fixed. This carries the second half: what the reversal
       * put there, so the rollback can tell its own work from somebody else's.
       */
      const written = [];
      /**
       * Put back what the reversal wrote, and only where the reversal's own
       * work is still there.
       *
       * "Nothing is put back that was not put down" was true and not enough.
       * The missing half is *and nothing is put back over something somebody
       * else has since put down*. A file the reversal wrote, that an editor,
       * formatter or watcher then saved, was overwritten by the rollback with
       * the pre-reversal snapshot — content that had never been committed —
       * under a message saying the tree had been put back.
       *
       * `inFlight` — the path whose write threw — was exempted from the
       * comparison on the ground that it is "mid-write by definition". That was
       * false at all three throw sites: `mkdirSync` throwing writes nothing,
       * `chmodSync` throwing happens after a completed write, and
       * `writeFileSync` failing at `open` (a read-only file, the ordinary case
       * this rollback exists for) writes zero bytes. So the exemption restored
       * over a path the reversal had never touched, and the rollback of every
       * earlier entry was a window for somebody's save to land there and be
       * destroyed. It is compared too, against `inFlightSeen` — its bytes read
       * at the moment of the catch, before anything else is put back. A
       * genuinely truncated file still matches that reading and is still
       * repaired; a file somebody saved after it does not, and is left alone.
       */
      const putBack = (inFlight, inFlightSeen) => {
        const failures = [];
        const untouched = [];
        /**
         * Declining to write is not the same as finding somebody else's work.
         *
         * Both used to be reported as "left alone", which reads as "your file
         * was changed by someone else and we kept our hands off it" — true of
         * one and the opposite of the other. Where the rollback declines
         * because the target is hardlinked or is no longer a regular file, the
         * reversal's own write is still there: the path is sitting at the base
         * commit with the goal's committed work out of the tree, and the
         * operator needs to be told that and told how to undo it.
         */
        const abandoned = [];
        // Each independently: one failure must not strand the rest reverted.
        for (const item of written) {
          const now = bytesAtTarget(item.full);
          // Either somebody else has written here since, or this entry's own
          // write never landed. Both mean leaving it alone, and the first
          // means saying so. Something that is not a file is somebody else's
          // by definition — never restored over, never deleted.
          const asReversalLeftIt = item.path === inFlight
            ? sameContent(now, inFlightSeen)
            : sameContent(now, item.wrote);
          if (!asReversalLeftIt) {
            if (!sameContent(now, item.bytes)) untouched.push(item.path);
            continue;
          }
          // A snapshot that was never a file is not something to put back, so
          // what the reversal wrote stays there.
          if (item.bytes === FOREIGN) { abandoned.push(item.path); continue; }
          /**
           * The rollback is a write, and it repeated none of the checks the
           * write path makes. `canonicalTarget` refuses the whole command for a
           * hardlinked target — a write through a shared inode reaches a file
           * git has never held, in another project entirely — but a link made
           * while the reversal was running compares equal here by construction,
           * being the same inode, and the rollback wrote straight through it.
           * A path that would not be safe to write is not safe to put back
           * either; it is left as it is and said so.
           */
          if (item.bytes !== null) {
            let target = null;
            try { target = lstatSync(item.full); } catch { target = null; }
            if (target && (target.nlink > 1 || !target.isFile())) { abandoned.push(item.path); continue; }
          }
          try {
            // The rollback names paths exactly as the write path does.
            if (!ancestryIntact(gitRoot, item.full, item.parent)) { abandoned.push(item.path); continue; }
            if (item.bytes === null) rmSync(item.full, { force: true });
            else writeByRename(item.full, item.bytes, item.diskMode);
          } catch (error) {
            /**
             * A restore that fails on a file the write never changed is not a
             * lost file. Reporting it as unrecovered tells the operator the one
             * thing they must not be told wrongly here.
             */
            const now = bytesAtTarget(item.full);
            let unchanged = sameContent(now, item.bytes);
            // Mode counts as changed: a file whose bytes match but whose
            // permissions do not is not the file that was there before.
            if (unchanged && item.bytes !== null && item.diskMode !== null) {
              try { unchanged = (lstatSync(item.full).mode & 0o7777) === (item.diskMode & 0o7777); } catch { unchanged = false; }
            }
            if (!unchanged) failures.push(`${item.path} (${error.message})`);
          }
        }
        return { failures, untouched, abandoned };
      };
      // governs: B-00a55e0b
      const rolledBack = (result) => [
        result.failures.length ? `, except ${result.failures.join("; ")}` : "",
        result.untouched.length ? `. ${result.untouched.join(", ")} changed while the reversal was running and ${result.untouched.length === 1 ? "was" : "were"} left as ${result.untouched.length === 1 ? "it is" : "they are"}` : "",
        result.abandoned.length ? `. ${result.abandoned.join(", ")} could not be put back and ${result.abandoned.length === 1 ? "is" : "are"} left at ${base.slice(0, 12)}; restore with git --literal-pathspecs checkout HEAD -- ${result.abandoned.map(shellQuote).join(" ")}` : "",
      ].join("");
      const outcomeOf = (result) => ({
        rollback_failures: result.failures,
        left_alone: result.untouched,
        ...(result.abandoned.length ? { left_at_base_commit: result.abandoned } : {}),
      });
      /**
       * What the report claims must be what is on disk, checked rather than
       * argued. Two recorded paths can be distinct in git and one file here —
       * `Case.txt` and `case.txt` fold together — and when the goal deleted
       * both, neither exists at restore time, so each resolves cleanly on its
       * own and the plan never compares them against each other. Refusing a
       * folded collision up front would be wrong on a case-sensitive
       * filesystem, where those genuinely are two files.
       */
      const unverified = () => {
        const wrong = [];
        for (const { path, full, action, bytes, parent } of restore) {
          if (!ancestryIntact(gitRoot, full, parent)) {
            wrong.push(`the directories leading to ${path} are not the ones it was written through`);
            continue;
          }
          if (action === "delete") {
            if (existsSync(full)) wrong.push(`${path} is still present after being deleted`);
            continue;
          }
          const now = bytesAtTarget(full);
          if (now === null) wrong.push(`${path} is absent after being restored`);
          else if (!sameContent(now, bytes)) wrong.push(`${path} does not hold the content it was restored to`);
        }
        return wrong;
      };
      let wrong = [];
      let inFlight = null;
      let inFlightFull = null;
      try {
        for (const entry of restore) {
          /**
           * Re-checked immediately before writing *this* path, not all of them
           * before writing any. Batching the re-checks left the first path's
           * window open for the whole remaining loop — two git round-trips per
           * recorded path, measured at well over a second on a forty-path goal
           * — while the comment claimed the window was this loop. Nothing
           * single-process makes the check and the write atomic; this makes the
           * gap one pair of git calls rather than N.
           */
          const fresh = { path: entry.path, ...canonicalTarget(context.workspace, gitRoot, entry.path) };
          const why = fresh.refuse || accountForPath(git, fresh, { adapter });
          if (why) {
            const result = putBack(null, null);
            fail("working_tree_dirty", `${why} — changed while the reversal was being prepared. ${written.length ? `What had already been reverted was put back${rolledBack(result)}` : "Nothing was written"}`, {
              paths: [entry.path], ...outcomeOf(result),
            });
          }
          const { path, full, action, bytes, mode, diskMode } = entry;
          inFlight = path;
          inFlightFull = full;
          written.push({ path, full, diskMode, parent: entry.parent, bytes: bytesAtTarget(full), wrote: action === "delete" ? null : bytes });
          /**
           * Checked immediately before the syscall, with nothing slow left
           * between. A delete is not exempt: `rmSync` names the path like
           * everything else, so a parent swapped underneath it unlinks a file
           * outside the repository — the earlier comment here said a delete
           * never writes through a name, which was true of a link on the file
           * and false of a link on its directory.
           */
          if (!ancestryIntact(gitRoot, full, entry.parent)) {
            fail("unsafe_target", `the directories leading to ${path} changed while the reversal was running; it will not write through them`, { path });
          }
          if (action === "delete") rmSync(full, { force: true });
          else {
            makeParentDirectories(gitRoot, full);
            writeByRename(full, bytes, mode);
          }
          // And again: a change here means the operation may have landed
          // somewhere other than where it was aimed.
          if (!ancestryIntact(gitRoot, full, entry.parent)) {
            fail("reversal_unverified", `the directories leading to ${path} changed while it was being written, so where it landed cannot be established`, { paths: [path] });
          }
          inFlight = null;
          inFlightFull = null;
        }
        wrong = unverified();
      } catch (error) {
        // A structured refusal from the re-check above is the answer, not a
        // write failure to be rewritten as one.
        if (error instanceof ControllerError) throw error;
        /**
         * Structured, like every other refusal this command can produce. A raw
         * Node stack trace on stderr with nothing on stdout left a caller
         * unable to tell a cleanly rolled-back failure from a crash mid-write —
         * which is the one distinction that matters here.
         */
        // Read before rolling anything else back: the rest of the rollback is
        // the window in which somebody else's save could land here.
        const result = putBack(inFlight, inFlightFull === null ? null : bytesAtTarget(inFlightFull));
        fail("reversal_failed", `reversal could not write the working tree: ${error.message}. The tree was put back${result.failures.length || result.untouched.length || result.abandoned.length ? rolledBack(result) : " and nothing was left half-reverted"}`, {
          error: error.message, ...outcomeOf(result),
        });
      }
      if (wrong.length) {
        const result = putBack(null, null);
        fail("reversal_unverified", `the working tree does not match what the reversal wrote: ${wrong.join("; ")}. The tree was put back${rolledBack(result)}`, {
          paths: wrong, ...outcomeOf(result),
        });
      }
      return {
        applied: restore.map(({ path, action }) => ({ path, action })),
        // Nothing is in flight once apply() has returned, so every entry is
        // compared. Explicit rather than relying on the arguments being absent.
        rollback: () => putBack(null, null),
      };
    },
  };
}
