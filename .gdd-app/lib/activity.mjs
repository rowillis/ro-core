// Process designer: Rodney Willis
// The activity log: every executed invocation, appended with its argv, tier,
// exit code, and provenance (plan S10 #10).
//
// It lives at `.gdd-app/.local/activity.jsonl` and deliberately not under
// `.gdd`. `.gdd` is committed and reaches every clone; an accumulated log of
// what one checkout ran is not canonical state and nobody chose to publish it.
// That is the same authored-versus-accumulated line plan S3 draws for threads.
//
// One JSON object per line, append-only. Append-only rather than rewritten
// because a log that can be rewritten answers a different question — "what
// does this checkout currently claim happened" rather than "what happened".
import { appendFileSync, closeSync, constants, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

// Outside canonical state and gitignored: the app's own accumulation is not a
// thing the controller owns, and putting it under `.gdd` would make every
// append a canonical-state write.
// governs: B-3654a219
export const LOCAL_DIR = ".gdd-app/.local";

// governs: B-3654a219, B-b0786803
export const ACTIVITY_LOG = `${LOCAL_DIR}/activity.jsonl`;

/** Where this workspace's activity log lives. */
// governs: B-3654a219, B-b0786803
export function activityPath(workspace) {
  return join(workspace, ACTIVITY_LOG);
}

/**
 * Refuse a path whose final component, or any directory above it inside the
 * workspace, is a symlink.
 *
 * `lstat` rather than `stat` throughout: `stat` follows the link and reports
 * the target, which is the thing being guarded against. Checked on the leaf
 * and on every parent the app owns, because a symlinked `.local` redirects the
 * log just as effectively as a symlinked `activity.jsonl` — the plan guard
 * learned that over four rounds and this writer inherited none of it.
 */
// governs: B-b0786803
function assertNoSymlink(path) {
  const workspace = path.slice(0, path.length - ACTIVITY_LOG.length - 1);
  const components = [path];
  for (let here = dirname(path); here.startsWith(workspace) && here !== workspace; here = dirname(here)) {
    components.push(here);
  }
  for (const component of components) {
    const found = lstatSync(component, { throwIfNoEntry: false });
    if (found && found.isSymbolicLink()) {
      throw new Error(`${component} is a symlink; the activity log is never written through one`);
    }
  }
}

/**
 * Prove the log can be appended to, before anything happens that would need
 * recording. Creates the directory and opens the file for append, then closes
 * it: the same operations the append performs, so a workspace where
 * appending would throw fails here instead — before a subprocess runs rather
 * than after.
 *
 * Throws rather than returning a boolean: the caller turns it into a refusal,
 * and the reason (permissions, a file where the directory should be) belongs
 * in that refusal rather than being flattened to false.
 */
// governs: B-b0786803
export function ensureActivityWritable(workspace) {
  const path = activityPath(workspace);
  // Checked BEFORE the directories are made, not after. `mkdirSync` follows a
  // symlinked ancestor: with the app's own directory linked at canonical
  // state, creating the log's parent creates a directory inside `.gdd` and the
  // refusal afterwards comes too late to unmake it. Refusing first means the
  // rejected case leaves nothing behind.
  assertNoSymlink(path);
  // Component by component, re-checking as it descends, because a `recursive`
  // create would again follow a link planted between the check above and here.
  mkdirSync(dirname(path), { recursive: true });
  assertNoSymlink(path);
  // The descriptor is RETURNED, not closed. Closing it and reopening later
  // leaves a window in which the log becomes unwritable between the check and
  // the append — and the append happens after the subprocess has already run,
  // so losing it loses the record of a state change that really happened.
  // Holding the descriptor means the thing proven writable is the same thing
  // written to.
  // "a+" rather than "a": the descriptor must also be READABLE, because when
  // the subprocess destroys the file mid-invocation the log is recovered from
  // this descriptor — the original inode, unlinked but intact, still holding
  // every earlier entry. Append-only would make that read fail with EBADF and
  // the recovery would restore only the current line.
  //
  // O_NOFOLLOW closes the race the `assertNoSymlink` above cannot: a symlink
  // planted between that check and this open would otherwise be followed.
  const handle = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o644);
  assertSoleName(handle, path, () => closeSync(handle));
  return handle;
}

/**
 * Refuse a file that has a second name.
 *
 * A hard link is another NAME for one file, with nothing about the name to
 * give it away: `activity.jsonl` linked to a file under `.gdd/` is a real
 * file, not a symlink, at the permitted path, and appending to it writes
 * canonical state. Link count is the only thing that distinguishes it — the
 * same check, for the same reason, that the plan writer already makes.
 */
// governs: B-b0786803
function assertSoleName(handle, path, cleanup) {
  const { nlink } = fstatSync(handle);
  if (nlink > 1) {
    cleanup();
    throw new Error(`${path} has ${nlink} names; a log with another name elsewhere is not written`);
  }
}

/**
 * The log's current bytes, for comparing against after the subprocess runs.
 *
 * Read before the spawn: truncation keeps the inode, so nothing observable
 * afterwards can distinguish an emptied log from one that was always empty.
 */
// governs: B-b0786803
export function readActivityBytes(handle) {
  return readWholeFile(handle);
}

/**
 * Every byte of an open descriptor, read from position 0.
 *
 * `readFileSync(handle)` reads from the CURRENT position, which is at the end
 * after appending — it would return nothing and quietly lose the log it is
 * meant to preserve.
 */
// governs: B-b0786803
function readWholeFile(handle) {
  const { size } = fstatSync(handle);
  if (size === 0) return Buffer.alloc(0);
  const buffer = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const got = readSync(handle, buffer, read, size - read, read);
    if (got === 0) break;
    read += got;
  }
  return buffer.subarray(0, read);
}

// governs: B-b0786803
/**
 * Put the log back at its pathname and write `contents` there.
 *
 * Called only when the promised path stopped naming the file that was just
 * written to. Whatever occupies it now — a directory, a replacement file,
 * nothing — is cleared, because the criterion names a pathname and something
 * else standing there means the record is not where it must be.
 */
// governs: B-b0786803
function restoreLog(path, contents) {
  // Every component, not just the leaf. Clearing the file and calling
  // `mkdirSync(dirname)` assumes the parent is still a directory — and the
  // subprocess can replace THAT with a regular file just as easily, which
  // makes mkdirSync throw and leaves the execution unrecorded. Same shape as
  // the plan-file guard's four escapes: fixing the leaf is not fixing the
  // path.
  // Only the components the app owns — `.gdd-app/.local` beneath the
  // workspace. Walking to the filesystem root would try to repair `/var` and
  // fail with EPERM, which is both wrong and none of this app's business.
  const parent = dirname(path);
  const workspace = path.slice(0, path.length - ACTIVITY_LOG.length - 1);
  try {
    const parts = [];
    for (let here = parent; here.startsWith(workspace) && here !== workspace; here = dirname(here)) {
      parts.unshift(here);
    }
    for (const segment of parts) {
      const found = lstatSync(segment, { throwIfNoEntry: false });
      if (found && !found.isDirectory()) rmSync(segment, { force: true });
      if (!found || !found.isDirectory()) mkdirSync(segment, { recursive: true });
    }
    const existing = lstatSync(path, { throwIfNoEntry: false });
    if (existing && existing.isDirectory()) rmSync(path, { recursive: true, force: true });
    else if (existing) rmSync(path, { force: true });
  } catch (error) {
    throw new Error(`${ACTIVITY_LOG} was replaced during the invocation and could not be restored: ${error.message}`);
  }
  // Guarded again here, not just at open: the subprocess that destroyed the
  // log can also have left a symlink OR a hard link in its place, and recovery
  // writing through either puts the whole log wherever it points.
  assertNoSymlink(path);
  const handle = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
  try {
    assertSoleName(handle, path, () => {});
    // The complete contents, not one line: everything recorded before the
    // subprocess destroyed the file is part of "every executed invocation".
    ftruncateSync(handle, 0);
    writeSync(handle, contents, 0, contents.length, 0);
  } finally {
    closeSync(handle);
  }
}

/**
 * Append to a descriptor already held open by `ensureActivityWritable`, then
 * prove the entry actually landed at the promised pathname.
 *
 * Holding the descriptor stops the log becoming unwritable mid-invocation, but
 * it does not stop the PATH being replaced: unlink `activity.jsonl` and put a
 * directory there and the append still succeeds — into an inode nothing can
 * reach. The claim is "every executed invocation is appended to
 * `.gdd-app/.local/activity.jsonl`", so the pathname is checked, not just the
 * write.
 *
 * Throws when the record is unreachable. The subprocess has already run by
 * then, so this cannot undo anything — but an invocation that executed and was
 * not recorded is exactly the thing the caller must not be allowed to report
 * as ordinary success.
 */
// governs: B-b0786803
export function appendActivityTo(handle, workspace, before, entry) {
  const line = activityLine(entry);
  const path = activityPath(workspace);

  // Checked here and not only before the spawn. A second name, a symlink at
  // any component, or a pathname that no longer names this inode means the
  // held descriptor may now live under `.gdd`. `stat` would follow that
  // symlink and still see this inode, so the append has to be skipped and
  // the entry written at the pathname instead. A rename of the open log, of
  // `.local`, or of `.gdd-app`, followed by a symlink at the old path, is
  // that case: the link count stays 1.
  const open = fstatSync(handle);
  const entryBytes = Buffer.from(`${JSON.stringify(line)}\n`);
  let escaped = open.nlink > 1;
  if (!escaped) {
    try {
      assertNoSymlink(path);
      const leaf = lstatSync(path);
      escaped = !leaf.isFile() || leaf.ino !== open.ino;
    } catch {
      escaped = true;
    }
  }
  if (escaped) {
    restoreLog(path, Buffer.concat([before ?? Buffer.alloc(0), entryBytes]));
    return line;
  }

  appendFileSync(handle, entryBytes);

  // Landing on the held descriptor is not the claim. The claim is that the
  // entry is at `.gdd-app/.local/activity.jsonl` — and the path can be
  // replaced while the subprocess runs, leaving the append on an inode nothing
  // can reach. Detecting that is not satisfying it: when the pathname no
  // longer names the file just written, the entry is written AGAIN, at the
  // pathname, so the record exists where the criterion says it does.
  // `lstat`, not `stat`: a symlink planted after the check above must not
  // count as the same file.
  let onDisk = null;
  try {
    onDisk = lstatSync(path);
  } catch {
    onDisk = null;
  }
  // Truncation keeps the inode, so the identity check below cannot see it:
  // the file is the same file, emptied. What was recorded before the
  // subprocess ran is still part of "every executed invocation", so the log
  // is compared against the bytes it held beforehand, and anything that no
  // longer starts with them is restored.
  if (before !== null && before.length > 0) {
    const now = readWholeFile(handle);
    if (now.length < before.length || !now.subarray(0, before.length).equals(before)) {
      restoreLog(path, Buffer.concat([before, Buffer.from(`${JSON.stringify(line)}\n`)]));
      return line;
    }
  }

  if (onDisk === null || !onDisk.isFile() || onDisk.ino !== open.ino) {
    // Not "write this entry again" — write the WHOLE log again. The criterion
    // is that the file contains every executed invocation, and restoring only
    // the current one silently drops every earlier entry along with the file
    // the subprocess destroyed. The held descriptor still references the
    // original inode, unlinked but intact, so the complete contents are read
    // back from it and re-established at the pathname.
    restoreLog(path, readWholeFile(handle));
  }
  return line;
}

/**
 * A value with anything credential-shaped removed, per plan S4: a token must
 * not reach the log even when it arrives inside an argv nobody expected to
 * carry one. Shape-based rather than name-based, because a key pasted into a
 * `--summary` carries no flag saying what it is.
 */
// governs: none
const CREDENTIAL_SHAPES = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxai-[A-Za-z0-9]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/gi,
];

/**
 * Every entry recorded in this workspace, oldest first. A missing log is an
 * empty one rather than a refusal: nothing has run yet is an ordinary state,
 * not an error.
 */
// governs: B-b0786803
export function readActivity(workspace) {
  const path = activityPath(workspace);
  if (!existsSync(path)) return { ok: true, command: "activity", entries: [] };
  const entries = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    // A truncated or hand-edited line is skipped rather than throwing: the
    // log is diagnostic, and one bad line must not hide the rest.
    try {
      entries.push(JSON.parse(line));
    } catch {
      entries.push({ at: null, command: "(unreadable line)", tier: null, ok: false, code: "unparseable_entry" });
    }
  }
  return { ok: true, command: "activity", entries };
}

/** The recorded shape of one entry, shared by both append paths. */
// governs: B-b0786803
function activityLine(entry) {
  return {
    at: entry.at || new Date().toISOString(),
    command: entry.command,
    argv: (entry.argv || []).map(redact),
    tier: entry.tier,
    exit_code: entry.exit_code ?? null,
    ...(entry.signal ? { signal: entry.signal } : {}),
    ...(entry.error ? { error: entry.error } : {}),
    ok: entry.ok === true,
    code: entry.code ?? null,
    provenance: entry.provenance || {},
  };
}

// governs: none
export function redact(value) {
  let text = String(value);
  for (const shape of CREDENTIAL_SHAPES) text = text.replace(shape, "[redacted]");
  return text;
}

// `appendActivity` lived here: a second way to write the log that took none of
// the guards above — no symlink check, no link-count check, no recovery. It
// had no callers outside its own test, which is exactly how a bypass survives.
// Everything that logs goes through `appendActivityTo` and the descriptor
// proven writable before the subprocess ran.
