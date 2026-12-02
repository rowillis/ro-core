// Process designer: Rodney Willis
// Git-ref-backed storage: reads and writes a small set of files to a commit on
// a dedicated ref, independent of whatever branch is checked out. No working
// tree, no index checkout — every call is a single git plumbing command with
// an argument array, stdio fully captured so nothing leaks past this module
// uninspected. See controller/ref-storage-policy.md.
//
// Concurrency model: a write fetches the ref, requires the fetched tip to
// equal the base the caller read from, builds one commit from the caller's
// file contents, then updates the local ref and pushes with git's own
// fast-forward check as the compare-and-swap. Either check failing means
// someone else moved the ref first; this module never overwrites that work,
// it fails with `ref_conflict` and lets the caller re-run from fresh state.
import { execFileSync } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { accessSync, constants, lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ControllerError, existsSync, fail } from "./core.mjs";
import { resolveWindowsCommand } from "./models.mjs";
import { readTimestamp } from "./timestamp.mjs";

// governs: none
const ZERO_OID = "0000000000000000000000000000000000000000";

/** Pin git to the C locale so stderr classifiers match regardless of LANG. */
// governs: B-2456bbff
export function gitProcessEnv(extra = {}) {
  return { ...process.env, LC_ALL: "C", LANG: "C", LANGUAGE: "C", ...extra };
}

/** A remote starting with `-` is parsed as a git option (`--upload-pack=`). */
// governs: B-2456bbff, B-74179418
export function assertSafeRemote(remote) {
  if (typeof remote !== "string" || !remote) {
    fail("invalid_remote", "a git remote name is required", { remote });
  }
  if (remote.startsWith("-")) {
    fail("invalid_remote", `git remote must not begin with -: ${remote}`, { remote });
  }
  return remote;
}

/** Every call site's only way to reach git: full stdio capture, never throws. */
// governs: B-2456bbff, B-5ec44923
export function runGit(workspace, args, { input, env, trim = true, encoding = "utf8", maxBuffer } = {}) {
  try {
    const resolvedEnv = gitProcessEnv(env);
    const resolved = resolveWindowsCommand("git", resolvedEnv);
    const stdout = execFileSync(resolved.file, [...resolved.prefix, ...args], {
      cwd: workspace, input, encoding, stdio: ["pipe", "pipe", "pipe"],
      env: resolvedEnv,
      ...(maxBuffer !== undefined ? { maxBuffer } : {}),
    });
    return { ok: true, stdout: trim ? stdout.trim() : stdout };
  } catch (error) {
    // `status` is the child's exit code when it ran and exited non-zero (absent,
    // e.g., when the `git` binary itself could not be spawned at all). Only a
    // caller distinguishing "ran and said no" from "did not run" needs it —
    // today, `readSharedConfig` telling an unset key apart from a real failure.
    return { ok: false, stderr: String(error.stderr || error.message || ""), status: typeof error.status === "number" ? error.status : null };
  }
}

/** For calls where any failure is a genuine, unanticipated defect. */
// governs: none
function git(workspace, args, opts) {
  const result = runGit(workspace, args, opts);
  if (!result.ok) fail("git_command_failed", `git ${args.join(" ")} failed: ${result.stderr}`, { args });
  return result.stdout;
}

/**
 * The config file every worktree of a repository shares — `.git/config` in
 * the repository's common git directory. `extensions.worktreeConfig` does
 * not change what this file is or what a plain `git config --local` write
 * targets; turning it on only adds a second, per-worktree file
 * (`.git/worktrees/<name>/config.worktree`, reachable solely via `git config
 * --worktree`) that sits alongside this one. Confirmed on this machine's
 * git: with the extension on, `git config --local` from a linked worktree
 * still wrote into the shared file and was readable from the primary
 * checkout, while `git config --worktree` wrote the separate per-worktree
 * file. This module reaches the shared file directly with `--file
 * $(git rev-parse --git-common-dir)/config` rather than a scope flag, so a
 * marker written here is unambiguous regardless of that extension's setting.
 * Resolved via `git rev-parse --git-common-dir` rather than assumed, so this
 * is correct from inside a linked worktree as well as the primary checkout.
 *
 * Returns `null` when `workspace` is not inside a git repository at all,
 * rather than failing: ref-backed idea storage always needed a git remote to
 * push to, so a plain non-git workspace was never eligible for it, and a
 * caller reads that the same way it reads the marker simply being unset.
 * A real failure resolving the repository surfaces as `git_command_failed`,
 * including the failures that print the very same "not a git repository" text
 * rev-parse prints for a workspace that never was one — an unreadable `.git`
 * directory (or `.git/objects`), a mangled `.git/HEAD`. git's stderr is asked
 * only whether it means absence; `gitEntryExists` is asked whether that is
 * right, so absence is concluded from the filesystem rather than from a
 * message that cannot tell the two apart.
 */

/**
 * Three answers, not two. `is_git_directory` in git's setup.c answers only
 * "repository or not", and CONFLATES the two cases this module exists to tell
 * apart: a workspace with no repository, and a repository whose files cannot
 * be read. Both make git print `not a git repository`. So each part of the
 * layout is asked which of the three it is, and a part that cannot be read
 * because of permissions makes the whole answer UNREADABLE rather than absent
 * -- that is the bug this goal is about, and implementing git's boolean rule
 * faithfully reintroduced it for an unreadable `objects/`.
 */
// governs: B-c0248737
const PRESENT = "present";
// governs: B-c0248737
const ABSENT = "absent";
// governs: B-c0248737
const UNREADABLE = "unreadable";

/**
 * How git reads these one-line control files: only trailing CR/LF comes off.
 * NOT `trim()`. Leading or inner whitespace is part of the value, so a path
 * with a trailing space names a different path and a headref with a leading
 * space is not a valid object name. One helper because this rule has now been
 * got wrong separately in three places -- the gitfile pointer, commondir, and
 * the headref -- each fixed on its own while its siblings kept trimming.
 */
// governs: B-c0248737
function asGitReadsIt(text) {
  return String(text).replace(/[\r\n]+$/, "");
}

/** Command stdout has one producer separator, unlike Git's control files. */
// governs: B-53499658, B-661e24d4
function gitOutputValue(stdout, separator) {
  if (!stdout.endsWith(separator)) {
    fail("git_command_failed", "git returned a value without its output terminator", {});
  }
  const value = stdout.slice(0, -separator.length);
  if (value.includes("\0")) {
    fail("git_command_failed", "git returned an unrecognized value containing NUL", {});
  }
  return value;
}

/**
 * Two kinds of failure, and the difference is who failed. The filesystem
 * ANSWERING that what git needs is not there -- nothing at the path (ENOENT),
 * a path component that is not a directory (ENOTDIR), a directory where a file
 * is required (EISDIR) -- is absence, positively determined. The filesystem
 * REFUSING to answer, or failing to (EACCES, EPERM, EIO, and anything else),
 * is a repository we cannot read.
 *
 * Both halves have been wrong here in turn: naming EACCES alone made a sandbox
 * that denies with EPERM read an unreadable repository as absence, and the
 * over-correction made a HEAD that is a directory an unreadable repository
 * when git plainly calls it no repository at all. Adding a code to the absence
 * list means checking git agrees on that shape first.
 */
// governs: B-c0248737
const ANSWERED_NOT_THERE = ["ENOENT", "ENOTDIR", "EISDIR"];

// governs: B-c0248737
function absentOrUnreadable(error) {
  return ANSWERED_NOT_THERE.includes(error.code) ? ABSENT : UNREADABLE;
}

// governs: B-c0248737
function directoryState(path) {
  let stats;
  try { stats = statSync(path); } catch (error) { return absentOrUnreadable(error); }
  if (!stats.isDirectory()) return ABSENT;
  try { accessSync(path, constants.X_OK); } catch { return UNREADABLE; }
  return PRESENT;
}

/** `validate_headref`: a symref into refs/, or a raw object name. */
// governs: B-c0248737
function headrefState(path) {
  /**
   * `lstat`, not `readFileSync` alone. git's `validate_headref` lstats HEAD
   * and, when it is a SYMLINK, validates the LINK TEXT -- accepting it only
   * when it starts with `refs/` -- rather than following it. Reading through
   * the link accepted the target file's contents instead, so a HEAD symlinked
   * to a file holding a valid object name read as a repository here while git
   * calls the workspace not one.
   */
  let link;
  try { link = lstatSync(path); } catch (error) { return absentOrUnreadable(error); }
  if (link.isSymbolicLink()) {
    let target;
    try { target = readlinkSync(path); } catch (error) { return absentOrUnreadable(error); }
    return target.startsWith("refs/") ? PRESENT : ABSENT;
  }
  let text;
  try { text = readFileSync(path, "utf8"); } catch (error) { return absentOrUnreadable(error); }
  const content = asGitReadsIt(text);
  /**
   * `[ \t\n\r]`, not `\s`. git's `validate_headref` skips whitespace with its
   * own isspace from sane_ctype -- space, tab, LF, CR -- while JavaScript's
   * `\s` also matches vertical tab, form feed, NBSP and the Unicode spaces.
   * Measured on this machine's git: `ref:<tab>refs/...` IS a repository and
   * `ref:<vtab>refs/...` is NOT. The looser class made those workspaces
   * repositories here, surfacing a failure where git says absent.
   */
  return /^ref:[ \t\n\r]+refs\//.test(content) || /^[0-9a-f]{40,64}$/.test(content) ? PRESENT : ABSENT;
}

// governs: B-c0248737
function combine(states) {
  if (states.includes(UNREADABLE)) return UNREADABLE;
  return states.includes(ABSENT) ? ABSENT : PRESENT;
}

/**
 * The state of a git directory: its headref, and the `objects/` and `refs/`
 * git requires beside it -- in the common directory when `commondir` names
 * one, which is what a linked worktree's git directory has instead of its own.
 */
// governs: B-c0248737
function gitDirectoryState(directory) {
  // No short-circuit on HEAD. git stops at the first thing that fails, because
  // it only has to answer "repository or not" -- but stopping there let a
  // repository with a corrupt HEAD AND an unreadable objects/ answer ABSENT on
  // the HEAD alone, never asking the part that was merely unreadable. Every
  // part is asked, and UNREADABLE anywhere outranks ABSENT anywhere.
  const head = headrefState(join(directory, "HEAD"));
  let root = directory;
  const commondir = join(directory, "commondir");
  if (existsSync(commondir)) {
    let pointer;
    try { pointer = asGitReadsIt(readFileSync(commondir, "utf8")); }
    catch (error) { return combine([head, absentOrUnreadable(error)]); }
    // An empty `commondir` means "the common directory is this one", and
    // `resolve(dir, "")` is already `dir` -- so it needs no special case. It
    // had one, which answered ABSENT without ever asking objects/ or refs/.
    root = resolve(directory, pointer);
  }
  /**
   * A local `objects/` or `refs/` that is merely MISSING is ordinary for a
   * linked worktree, which keeps them in the common directory. One that is
   * UNREADABLE is a store we cannot read wherever `commondir` points, so it
   * counts even when the common directory answers somewhere else.
   */
  const localUnreadable = [join(directory, "objects"), join(directory, "refs")]
    .map(directoryState)
    .filter((state) => state === UNREADABLE);
  return combine([
    head, ...localUnreadable,
    directoryState(join(root, "objects")), directoryState(join(root, "refs")),
  ]);
}

/**
 * Whether a repository is there at all -- present or merely unreadable, both
 * of which mean the caller must surface git's failure rather than read it as
 * absence. Only a positively determined ABSENT is absence.
 */
// governs: B-c0248737
function looksLikeRepository(directory) {
  const dotGit = join(directory, ".git");
  let stats;
  try { stats = statSync(dotGit); }
  // A stat we could not take is a `.git` we cannot judge -- present, by the
  // same rule as everywhere else. Only "it is not there" falls through to
  // the bare-repository question below.
  catch (error) { return absentOrUnreadable(error) === UNREADABLE ? true : gitDirectoryState(directory) !== ABSENT; }
  if (!stats.isDirectory()) {
    // A `.git` FILE points at the real git directory. git's `read_gitfile`
    // resolves that pointer and still requires a git directory at the other
    // end, so a pointer to nothing is absence, not a repository -- the same
    // correction `commondir` already got. Unreadable content is a repository
    // we cannot read; content that is not a pointer at all is answered by
    // git's own `invalid gitfile format`, which never reads as absence.
    let pointer;
    try { pointer = readFileSync(dotGit, "utf8"); } catch { return true; }
    /**
     * Parsed as git's `read_gitfile` parses it, not as a tidy first line: the
     * literal prefix `gitdir: `, then THE REST OF THE FILE, with only trailing
     * CR/LF removed. Taking the first line and trimming was more forgiving
     * than git, so `gitdir: <path>\nextra`, a trailing space, or a second
     * space after the colon all named a repository here while git called them
     * absent -- and this criterion follows git.
     */
    const prefix = "gitdir: ";
    if (!pointer.startsWith(prefix)) return false;
    const target = asGitReadsIt(pointer.slice(prefix.length));
    if (!target) return false;
    return gitDirectoryState(resolve(directory, target)) !== ABSENT;
  }
  // git needs X_OK on `.git` to look HEAD/objects/refs up by name; it does
  // NOT need R_OK to list the directory. Requiring both made an empty
  // `.git` at mode 0111 -- searchable, unlistable, and a genuine non-
  // repository to git -- surface as a failure.
  try { accessSync(dotGit, constants.X_OK); } catch { return true; }
  return gitDirectoryState(dotGit) !== ABSENT;
}

// governs: B-c0248737
function gitEntryExists(workspace) {
  let directory = resolve(workspace);
  for (;;) {
    if (looksLikeRepository(directory)) return true;
    const parent = dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

// governs: B-53499658
function sharedConfigFile(workspace) {
  const commonDir = gitCommonDir(workspace);
  return commonDir === null ? null : join(commonDir, "config");
}

/**
 * The absolute directory every worktree of this repository shares
 * (`git rev-parse --git-common-dir`), or `null` when `workspace` is not in a
 * git repository at all. A repository that is there but cannot be read
 * surfaces `git_command_failed` rather than reading as absence -- see below.
 * Two separate clones never share one.
 */
// governs: B-53499658, B-c0248737, B-661e24d4
export function gitCommonDir(workspace) {
  const result = runGit(workspace, ["rev-parse", "--git-common-dir"], { trim: false });
  // Only the newline git appends comes off: a directory named "meta " is not "meta".
  if (result.ok) {
    const directory = gitOutputValue(result.stdout, "\n");
    if (!directory) fail("git_command_failed", "git returned an empty common directory", {});
    return resolve(workspace, directory);
  }
  /**
   * git prints the same `not a git repository` text twice over: for a
   * workspace that never was one, and for a repository it cannot read — an
   * unreadable `.git/objects`, a mangled `HEAD`. Classifying on that text
   * alone read the second as the first, so a worktree whose storage was
   * unreadable fell back to filesystem mode and reported zero ideas instead
   * of failing. The text is asked only whether git means "absent"; the
   * filesystem is asked whether it is right. A `.git` at or above the
   * workspace means a repository IS there and rev-parse failed for a real
   * reason, which surfaces.
   */
  if ((result.stderr.includes("not a git repository") || result.stderr.includes("gitfile does not point to a valid repository")) && !gitEntryExists(workspace)) return null;
  fail("git_command_failed", `git rev-parse --git-common-dir failed: ${result.stderr}`, {});
}

/**
 * Read one key from the config file every worktree of this repository shares.
 * Returns `null` when `workspace` is not a git repository at all (via
 * `sharedConfigFile`, above), or when `git config --get` exits with status 1
 * — which this git also reports for a genuinely unset key, for a shared
 * config file this process cannot read, and for one that no longer exists on
 * disk at all. `sharedConfigFile`'s own `rev-parse` already fails first
 * (status 128, surfaced there) when the file is present but unreadable or
 * syntactically malformed — confirmed on this machine's git — but *not* when
 * it is simply missing: `git rev-parse --git-common-dir` only needs the
 * `.git` directory to exist, not the config file inside it, and exits 0
 * either way. A shared config file deleted out from under a repository
 * therefore reaches this function's own `--get` call and reads exactly like
 * a genuinely unset key here — silently, as filesystem mode — a known gap
 * this module does not attempt to close. Every failure `--get` reports with
 * a status other than 1 still surfaces rather than being read as "unset": a
 * caller using this to decide between two storage modes must not read a real
 * failure as silent absence.
 */
// governs: B-53499658
export function readSharedConfig(workspace, key) {
  const path = sharedConfigFile(workspace);
  if (path === null) return null;
  const result = runGit(workspace, ["config", "--null", "--file", path, "--get", key], { trim: false });
  // NUL delimits the single value even when its last bytes are CR/LF.
  if (result.ok) return gitOutputValue(result.stdout, "\0");
  if (result.status === 1) return null;
  fail("git_command_failed", `git config --file ${path} --get ${key} failed: ${result.stderr}`, { key, path });
}

/** Write one key to the config file every worktree of this repository shares. Fails outside a git repository -- there is no shared file to write it into. */
// governs: B-53499658
export function writeSharedConfig(workspace, key, value) {
  const path = sharedConfigFile(workspace);
  if (path === null) fail("git_command_failed", "cannot write the shared ref-storage marker: not a git repository", { key });
  git(workspace, ["config", "--file", path, key, value]);
}

/** The local, cached value of a ref, or null if it does not exist locally. */
// governs: B-53499658
function localRefCommit(workspace, refName) {
  const result = runGit(workspace, ["rev-parse", "--verify", "--quiet", refName]);
  return result.ok ? result.stdout || null : null;
}

/** Update the local ref to whatever the remote currently has, or leave it absent. */
// governs: B-53499658
function fetchRef(workspace, remote, refName) {
  assertSafeRemote(remote);
  const result = runGit(workspace, ["fetch", "--quiet", "--", remote, `+${refName}:${refName}`]);
  if (result.ok || result.stderr.includes("couldn't find remote ref")) return; // absent remotely is not a failure
  fail("ref_fetch_failed", `could not fetch ${refName} from ${remote}: ${result.stderr}`, { ref: refName, remote });
}

/** Every file in the tree a commit points at, keyed by path. */
// governs: B-53499658, B-03a81eed, B-d7f8b63d, B-505ee531
function readTreeFiles(workspace, commit) {
  const listing = git(workspace, ["ls-tree", "-r", "--name-only", commit]);
  const files = {};
  for (const path of listing ? listing.split("\n") : []) {
    files[path] = decodeStoredText(git(workspace, ["show", `${commit}:${path}`], { trim: false, encoding: null }), `${commit}:${path}`);
  }
  return files;
}

/**
 * Every file in one commit's tree, for a caller that already knows the commit
 * (from `listLocalRefHeads`) and so needs no `rev-parse` of its own.
 */
// governs: B-f97cdf12
export function readCommitFiles(workspace, commit) {
  return readTreeFiles(workspace, commit);
}

// governs: B-5ec44923
const BATCH_CHUNK = 500;
// governs: B-5ec44923
const BATCH_MAX_BUFFER = 1 << 28;
// governs: B-5ec44923
const OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// governs: B-5ec44923
const BATCH_OBJECT_TYPES = new Set(["commit", "tree", "blob", "tag"]);
// governs: B-5ec44923
const DECIMAL_SIZE_PATTERN = /^(?:0|[1-9][0-9]*)$/;
// governs: B-5ec44923
const TREE_DIR_MODE = "40000";
// governs: B-5ec44923
const TREE_FILE_MODES = new Set(["100644", "100755", "120000"]);

/** Wrap a batch plumbing failure without throwing past `readCommitsFiles`. */
// governs: B-5ec44923
function batchFailure(message, details = {}) {
  return { ok: false, error: new ControllerError("git_command_failed", message, details) };
}

/** Parse one `git cat-file --batch` stdout buffer against positional `specs` under Rule 17 closed forms. */
// governs: B-5ec44923
function parseBatchStream(buf, specs) {
  if (!Buffer.isBuffer(buf)) return batchFailure("git cat-file --batch returned non-buffer output");
  const items = [];
  let pos = 0;
  for (let i = 0; i < specs.length; i++) {
    const expectedSpec = specs[i];
    const lf = buf.indexOf(0x0a, pos);
    if (lf === -1) return batchFailure(`truncated git cat-file --batch header for ${expectedSpec}`, { spec: expectedSpec, index: i });
    const headerBytes = buf.subarray(pos, lf);
    if (!isUtf8(headerBytes)) return batchFailure(`invalid UTF-8 in git cat-file --batch header for ${expectedSpec}`, { spec: expectedSpec, index: i });
    const header = headerBytes.toString("utf8");
    if (header === `${expectedSpec} missing`) {
      items.push({ missing: true });
      pos = lf + 1;
      continue;
    }
    const parts = header.split(" ");
    if (parts.length !== 3) return batchFailure(`unrecognized git cat-file --batch header: ${header}`, { header, spec: expectedSpec, index: i });
    const [oid, type, sizeStr] = parts;
    if (oid !== expectedSpec || !OID_PATTERN.test(oid) || !BATCH_OBJECT_TYPES.has(type) || !DECIMAL_SIZE_PATTERN.test(sizeStr)) {
      return batchFailure(`unrecognized git cat-file --batch header: ${header}`, { header, spec: expectedSpec, index: i });
    }
    const size = Number(sizeStr);
    const bodyStart = lf + 1;
    const bodyEnd = bodyStart + size;
    if (!Number.isSafeInteger(size) || size < 0 || bodyEnd >= buf.length || buf[bodyEnd] !== 0x0a) {
      return batchFailure(`truncated or malformed git cat-file --batch body for ${expectedSpec}`, { spec: expectedSpec, index: i, size });
    }
    items.push({ missing: false, oid, type, body: buf.subarray(bodyStart, bodyEnd) });
    pos = bodyEnd + 1;
  }
  if (pos !== buf.length) return batchFailure(`unexpected trailing bytes in git cat-file --batch stream (${buf.length - pos} extra bytes)`);
  return { ok: true, items };
}

/** Execute one chunked `git cat-file --batch` call and return validated items. */
// governs: B-5ec44923, B-2456bbff
function fetchBatchChunk(workspace, chunk) {
  const input = Buffer.from(`${chunk.join("\n")}\n`, "utf8");
  const res = runGit(workspace, ["cat-file", "--batch"], { input, trim: false, encoding: null, maxBuffer: BATCH_MAX_BUFFER });
  if (!res.ok) return batchFailure(`git cat-file --batch failed: ${res.stderr}`, { args: ["cat-file", "--batch"] });
  return parseBatchStream(res.stdout, chunk);
}

/** Extract the single `tree` OID from raw commit headers strictly before the first `\n\n` body separator. */
// governs: B-5ec44923
function parseCommitTreeOid(commitOid, body) {
  let offset = 0;
  let treeOid = null;
  while (offset < body.length) {
    const nl = body.indexOf(0x0a, offset);
    if (nl === -1) return null;
    if (nl === offset) break;
    const lineBytes = body.subarray(offset, nl);
    const isTreeLine = lineBytes.length >= 4
      && lineBytes[0] === 0x74
      && lineBytes[1] === 0x72
      && lineBytes[2] === 0x65
      && lineBytes[3] === 0x65
      && (lineBytes.length === 4 || lineBytes[4] === 0x20);
    if (isTreeLine) {
      if (!isUtf8(lineBytes)) return null;
      const match = /^tree ([0-9a-f]{40}|[0-9a-f]{64})$/.exec(lineBytes.toString("utf8"));
      if (!match || match[1].length !== commitOid.length || treeOid !== null) return null;
      treeOid = match[1];
    }
    offset = nl + 1;
  }
  return treeOid;
}

/** Decode a raw binary git tree object using the closed entity mode set and path checks. */
// governs: B-5ec44923
function parseBinaryTree(treeBuf, hashBytes) {
  const entries = [];
  const seenNames = new Set();
  let pos = 0;
  while (pos < treeBuf.length) {
    const sp = treeBuf.indexOf(0x20, pos);
    if (sp === -1 || sp === pos) return batchFailure("malformed binary git tree entry: missing mode separator");
    const modeBuf = treeBuf.subarray(pos, sp);
    if (!isUtf8(modeBuf)) return batchFailure("malformed binary git tree entry: invalid mode encoding");
    const mode = modeBuf.toString("utf8");
    const isDir = mode === TREE_DIR_MODE;
    if (!isDir && !TREE_FILE_MODES.has(mode)) return batchFailure(`unrecognized git tree mode: ${mode}`, { mode });
    const nul = treeBuf.indexOf(0x00, sp + 1);
    if (nul === -1) return batchFailure("malformed binary git tree entry: unterminated entry name");
    const nameBuf = treeBuf.subarray(sp + 1, nul);
    if (nameBuf.length === 0 || !isUtf8(nameBuf) || nameBuf.includes(0x2f)) {
      return batchFailure("malformed binary git tree entry: invalid entry name");
    }
    const name = nameBuf.toString("utf8");
    if (name === "." || name === ".." || seenNames.has(name)) {
      return batchFailure(`malformed binary git tree entry: invalid or duplicate name ${name}`, { name });
    }
    seenNames.add(name);
    const hashEnd = nul + 1 + hashBytes;
    if (hashEnd > treeBuf.length) return batchFailure("malformed binary git tree entry: truncated object hash");
    entries.push({ isDir, name, oid: treeBuf.subarray(nul + 1, hashEnd).toString("hex") });
    pos = hashEnd;
  }
  return { ok: true, entries };
}

/** Stage 1: batch-fetch unique valid commit OIDs and resolve each commit's root tree OID. */
// governs: B-5ec44923
function loadBatchCommitTrees(workspace, validCommits, results) {
  const states = [];
  for (let start = 0; start < validCommits.length; start += BATCH_CHUNK) {
    const chunk = validCommits.slice(start, start + BATCH_CHUNK);
    const batch = fetchBatchChunk(workspace, chunk);
    if (!batch.ok) {
      for (const commitOid of chunk) results.set(commitOid, batch);
      continue;
    }
    for (let i = 0; i < chunk.length; i++) {
      const commitOid = chunk[i];
      const item = batch.items[i];
      if (item.missing || item.type !== "commit") {
        results.set(commitOid, batchFailure(`commit ${commitOid} is missing or not a commit`, { commit: commitOid, type: item.type ?? null }));
        continue;
      }
      const treeOid = parseCommitTreeOid(commitOid, item.body);
      if (!treeOid) {
        results.set(commitOid, batchFailure(`commit ${commitOid} has a missing or malformed tree header`, { commit: commitOid }));
        continue;
      }
      states.push({
        commitOid,
        failed: false,
        commitFiles: new Map(),
        frontier: [{ treeOid, prefix: "", ancestors: new Set([treeOid]) }],
      });
    }
  }
  return states;
}

/** Stage 2: walk every active commit's subtrees breadth-first in 500-OID tree chunks. */
// governs: B-5ec44923
function expandBatchCommitTrees(workspace, states, results) {
  const parsedTrees = new Map();
  const failCommit = (state, failure) => {
    results.set(state.commitOid, failure);
    state.failed = true;
    state.frontier = [];
  };
  while (true) {
    const missingTrees = [];
    const seenMissing = new Set();
    for (const state of states) {
      if (state.failed) continue;
      for (const { treeOid } of state.frontier) {
        if (!parsedTrees.has(treeOid) && !seenMissing.has(treeOid)) {
          seenMissing.add(treeOid);
          missingTrees.push(treeOid);
        }
      }
    }
    for (let start = 0; start < missingTrees.length; start += BATCH_CHUNK) {
      const chunk = missingTrees.slice(start, start + BATCH_CHUNK);
      const batch = fetchBatchChunk(workspace, chunk);
      if (!batch.ok) {
        for (const treeOid of chunk) parsedTrees.set(treeOid, batch);
        continue;
      }
      for (let i = 0; i < chunk.length; i++) {
        const treeOid = chunk[i];
        const item = batch.items[i];
        if (item.missing || item.type !== "tree") {
          parsedTrees.set(treeOid, batchFailure(`git tree ${treeOid} is missing or not a tree`, { tree: treeOid, type: item.type ?? null }));
        } else {
          parsedTrees.set(treeOid, parseBinaryTree(item.body, treeOid.length / 2));
        }
      }
    }
    let moreWork = false;
    for (const state of states) {
      if (state.failed || !state.frontier.length) continue;
      const nextFrontier = [];
      for (const { treeOid, prefix, ancestors } of state.frontier) {
        const parsed = parsedTrees.get(treeOid);
        if (!parsed?.ok) {
          failCommit(state, parsed ?? batchFailure(`missing parsed tree ${treeOid}`, { tree: treeOid }));
          break;
        }
        for (const entry of parsed.entries) {
          const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDir) {
            if (ancestors.has(entry.oid)) {
              failCommit(state, batchFailure(`cyclic git tree reference at ${state.commitOid}:${fullPath}`, { commit: state.commitOid, path: fullPath, tree: entry.oid }));
              break;
            }
            const nextAncestors = new Set(ancestors);
            nextAncestors.add(entry.oid);
            nextFrontier.push({ treeOid: entry.oid, prefix: fullPath, ancestors: nextAncestors });
          } else {
            if (state.commitFiles.has(fullPath)) {
              failCommit(state, batchFailure(`duplicate git tree path ${state.commitOid}:${fullPath}`, { commit: state.commitOid, path: fullPath }));
              break;
            }
            state.commitFiles.set(fullPath, entry.oid);
          }
        }
        if (state.failed) break;
      }
      if (!state.failed) {
        state.frontier = nextFrontier;
        if (nextFrontier.length) moreWork = true;
      }
    }
    if (!moreWork) break;
  }
}

/** Stage 3: batch-fetch unique file blobs and decode UTF-8 per commit with failure isolation. */
// governs: B-5ec44923, B-505ee531
function materializeBatchCommits(workspace, states, results) {
  const neededBlobs = [];
  const seenBlobs = new Set();
  for (const state of states) {
    if (state.failed) continue;
    for (const blobOid of state.commitFiles.values()) {
      if (!seenBlobs.has(blobOid)) {
        seenBlobs.add(blobOid);
        neededBlobs.push(blobOid);
      }
    }
  }
  const blobResults = new Map();
  for (let start = 0; start < neededBlobs.length; start += BATCH_CHUNK) {
    const chunk = neededBlobs.slice(start, start + BATCH_CHUNK);
    const batch = fetchBatchChunk(workspace, chunk);
    if (!batch.ok) {
      for (const blobOid of chunk) blobResults.set(blobOid, batch);
      continue;
    }
    for (let i = 0; i < chunk.length; i++) {
      const blobOid = chunk[i];
      const item = batch.items[i];
      if (item.missing || item.type !== "blob") {
        blobResults.set(blobOid, batchFailure(`git blob ${blobOid} is missing or not a blob`, { blob: blobOid, type: item.type ?? null }));
      } else {
        blobResults.set(blobOid, { ok: true, body: item.body });
      }
    }
  }
  for (const state of states) {
    if (state.failed) continue;
    const entries = [...state.commitFiles.entries()].sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
    try {
      const files = {};
      let failed = null;
      for (const [path, blobOid] of entries) {
        const blob = blobResults.get(blobOid);
        if (!blob?.ok) {
          failed = blob ?? batchFailure(`missing git blob ${blobOid}`, { blob: blobOid, path });
          break;
        }
        files[path] = decodeStoredText(blob.body, `${state.commitOid}:${path}`);
      }
      results.set(state.commitOid, failed ?? { ok: true, files });
    } catch (error) {
      results.set(state.commitOid, { ok: false, error });
    }
  }
}

/**
 * Batch-read all files in the trees of `commits` via chunked `git cat-file --batch`,
 * isolating invalid OIDs, chunk failures, malformed trees/blobs, and invalid UTF-8
 * per affected commit without throwing.
 */
// governs: B-f97cdf12, B-505ee531, B-2456bbff, B-5ec44923
export function readCommitsFiles(workspace, commits) {
  const results = new Map();
  const seenCommits = new Set();
  const validCommits = [];
  for (const commit of commits || []) {
    if (seenCommits.has(commit)) continue;
    seenCommits.add(commit);
    if (typeof commit !== "string" || !OID_PATTERN.test(commit)) {
      results.set(commit, batchFailure(`invalid git commit oid: ${String(commit)}`, { commit }));
      continue;
    }
    validCommits.push(commit);
  }
  if (!validCommits.length) return results;
  const states = loadBatchCommitTrees(workspace, validCommits, results);
  if (states.length) {
    expandBatchCommitTrees(workspace, states, results);
    materializeBatchCommits(workspace, states, results);
  }
  return results;
}

/** Text storage must round-trip every byte, including a literal BOM or replacement character. */
// governs: B-d7f8b63d, B-505ee531
export function decodeStoredText(bytes, path) {
  if (!isUtf8(bytes)) fail("unreadable_state", `cannot read ${path}: invalid UTF-8`, { path });
  return bytes.toString("utf8");
}

/**
 * Files in the ref's tree as it currently stands locally. `fetch: true` pulls
 * the remote's value first — worth it right before a write, wasteful for a
 * status read that would otherwise turn every `gdd status` into a network call.
 */
// governs: B-53499658, B-03a81eed, B-e3661ff7
export function readEntityFiles(workspace, remote, refName, { fetch = false } = {}) {
  if (fetch) fetchRef(workspace, remote, refName);
  const commit = localRefCommit(workspace, refName);
  if (!commit) return { commit: null, files: {} };
  return { commit, files: readTreeFiles(workspace, commit) };
}

/** Build a tree from file contents without touching the working tree or index the user has checked out. */
// governs: none
function writeTree(workspace, files) {
  const indexDir = mkdtempSync(join(tmpdir(), "gdd-refstore-"));
  const indexFile = join(indexDir, "index");
  try {
    const env = { GIT_INDEX_FILE: indexFile };
    for (const [path, content] of Object.entries(files)) {
      const blob = git(workspace, ["hash-object", "-w", "--stdin"], { input: content });
      git(workspace, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
    }
    return git(workspace, ["write-tree"], { env });
  } finally {
    rmSync(indexDir, { recursive: true, force: true });
  }
}

/**
 * Commit `files` on top of `base` (or as a root commit when `base` is null),
 * update the ref, and push — refusing with `ref_conflict` rather than
 * overwriting when the local ref or the remote has moved since `base` was
 * read. `files` must be the complete set of files the ref should hold, not a
 * diff: an omitted path is a path the new commit no longer contains.
 */
// governs: B-e8c3f11b, B-53499658, B-e3661ff7, B-fd9f60c8
export function writeEntityFiles(workspace, remote, refName, files, { base, actor, now, message }) {
  assertSafeRemote(remote);
  fetchRef(workspace, remote, refName);
  const currentLocal = localRefCommit(workspace, refName);
  if (currentLocal !== base) {
    fail("ref_conflict", `${refName} changed since it was read; re-run the command against current state`, { ref: refName, expected: base, found: currentLocal });
  }

  const tree = writeTree(workspace, files);
  const commitEnv = {
    GIT_AUTHOR_NAME: actor, GIT_AUTHOR_EMAIL: "gdd@local", GIT_AUTHOR_DATE: now,
    GIT_COMMITTER_NAME: actor, GIT_COMMITTER_EMAIL: "gdd@local", GIT_COMMITTER_DATE: now,
  };
  const commit = git(workspace, ["commit-tree", tree, "-m", message, ...(base ? ["-p", base] : [])], { env: commitEnv });

  const localUpdate = runGit(workspace, ["update-ref", refName, commit, base || ZERO_OID]);
  if (!localUpdate.ok) {
    if (localUpdate.stderr.includes("cannot lock ref") || localUpdate.stderr.includes("reference already exists")) {
      fail("ref_conflict", `${refName} was updated locally since it was read; re-run the command against current state`, { ref: refName, expected: base });
    }
    fail("ref_write_failed", `could not update ${refName} locally: ${localUpdate.stderr}`, { ref: refName });
  }

  // Leased on `base` (absence when null), so a ref another clone moved or
  // deleted after this read -- a rename in particular -- is never recreated
  // or overwritten by a write built on the stale value.
  const pushed = runGit(workspace, ["push", `--force-with-lease=${refName}:${base || ""}`, "--", remote, `${commit}:${refName}`]);
  if (!pushed.ok) {
    const rolledBack = runGit(workspace, base
      ? ["update-ref", refName, base, commit]
      : ["update-ref", "-d", refName, commit]);
    if (!rolledBack.ok) {
      fail("ref_write_failed", `could not push ${refName} to ${remote}, and the local rollback of ${refName} also failed, leaving ${commit} installed locally: ${rolledBack.stderr}`, {
        ref: refName, remote, installed: commit, push_error: pushed.stderr, rollback_error: rolledBack.stderr,
      });
    }
    if (pushed.stderr.includes("[rejected]") || pushed.stderr.includes("stale info") || pushed.stderr.includes("fetch first") || pushed.stderr.includes("non-fast-forward")) {
      fail("ref_conflict", `${refName} was updated on ${remote} since it was read; re-run the command against current state`, { ref: refName, remote, expected: base });
    }
    fail("ref_push_failed", `could not push ${refName} to ${remote}: ${pushed.stderr}`, { ref: refName, remote });
  }
  return commit;
}

/** Local refs under a prefix. Does not fetch. */
// governs: none
export function listLocalRefs(workspace, prefix) {
  const listing = runGit(workspace, ["for-each-ref", "--format=%(refname)", prefix]);
  if (!listing.ok || !listing.stdout) return [];
  return listing.stdout.split("\n").map((refName) => refName.slice(prefix.length)).filter(Boolean);
}

/**
 * Like `listLocalRefs`, but each name beside the commit it points at, from the
 * same single `for-each-ref`, so a reader can key what it read by commit.
 */
// governs: B-f97cdf12
export function listLocalRefHeads(workspace, prefix) {
  const listing = runGit(workspace, ["for-each-ref", "--format=%(objectname) %(refname)", prefix]);
  if (!listing.ok || !listing.stdout) return [];
  return listing.stdout.split("\n").filter(Boolean).map((line) => {
    const space = line.indexOf(" ");
    return { name: line.slice(space + 1).slice(prefix.length), commit: line.slice(0, space) };
  }).filter((head) => head.name);
}

/**
 * Move an entity from `fromRef` to `toRef` in one atomic push: a commit of
 * `files` (parented on `expected`) is created on `toRef` and `fromRef` is
 * deleted, leased so the remote refuses the whole push unless `fromRef` still
 * holds `expected` and `toRef` does not exist. Either both refs move on the
 * remote or neither does: a lease the remote no longer matches refuses
 * `ref_conflict`, any other rejection (a remote that refuses deletions)
 * refuses `ref_push_failed`, and in both cases nothing was written anywhere.
 * Only after the push succeeds are the local refs updated; the remote is the
 * source of truth, so a local update that fails is not undone remotely but
 * refused `ref_write_failed` naming `gdd ideas`, whose pruning fetch heals
 * the local view.
 */
// governs: B-cd6450e7
export function renameEntityRef(workspace, remote, fromRef, toRef, files, { expected, actor, now, message }) {
  assertSafeRemote(remote);
  fetchRef(workspace, remote, fromRef);
  fetchRef(workspace, remote, toRef);
  const currentLocal = localRefCommit(workspace, fromRef);
  if (currentLocal !== expected) {
    fail("ref_conflict", `${fromRef} changed since it was read; re-run the command against current state`, { ref: fromRef, expected, found: currentLocal });
  }
  if (localRefCommit(workspace, toRef)) {
    fail("ref_conflict", `${toRef} already exists; re-run the command against current state`, { ref: toRef });
  }
  const tree = writeTree(workspace, files);
  const commitEnv = {
    GIT_AUTHOR_NAME: actor, GIT_AUTHOR_EMAIL: "gdd@local", GIT_AUTHOR_DATE: now,
    GIT_COMMITTER_NAME: actor, GIT_COMMITTER_EMAIL: "gdd@local", GIT_COMMITTER_DATE: now,
  };
  const commit = git(workspace, ["commit-tree", tree, "-m", message, "-p", expected], { env: commitEnv });

  const pushed = runGit(workspace, [
    "push", "--atomic", `--force-with-lease=${fromRef}:${expected}`, `--force-with-lease=${toRef}:`,
    "--", remote, `${commit}:${toRef}`, `:${fromRef}`,
  ]);
  if (!pushed.ok) {
    if (pushed.stderr.includes("stale info")) {
      fail("ref_conflict", `${fromRef} or ${toRef} changed on ${remote} since it was read; nothing was written; re-run the command against current state`, { ref: fromRef, to_ref: toRef, remote, expected });
    }
    fail("ref_push_failed", `could not move ${fromRef} to ${toRef} on ${remote}; nothing was written: ${pushed.stderr}`, { ref: fromRef, to_ref: toRef, remote });
  }

  const created = runGit(workspace, ["update-ref", toRef, commit, ZERO_OID]);
  const deleted = runGit(workspace, ["update-ref", "-d", fromRef, expected]);
  if (!created.ok || !deleted.ok) {
    fail("ref_write_failed", `moved ${fromRef} to ${toRef} on ${remote}, but the local refs could not follow; run \`gdd ideas\` to refresh them from ${remote}: ${[created.stderr, deleted.stderr].filter(Boolean).join("; ")}`, {
      ref: fromRef, to_ref: toRef, remote, installed: commit,
    });
  }
  return commit;
}

/**
 * Prefixes whose `listRefs` call in this process skipped its pruning fetch,
 * because the remote held no ref under the prefix while this checkout held
 * some. The command entry point reads it to report the skip on its result.
 */
// governs: B-18e49cc7
const skippedPrunes = new Set();

/** The prefixes `listRefs` skipped pruning for in this process, oldest first. */
// governs: B-18e49cc7
export function skippedPrunePrefixes() {
  return [...skippedPrunes];
}

/** True for one `git ls-remote` line, `<oid>\t<refname>`, naming a ref under `prefix`. */
// governs: B-18e49cc7
function isRemoteRefLine(entry, prefix) {
  const parts = entry.split("\t");
  if (parts.length !== 2) return false;
  const [oid, refName] = parts;
  return /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)
    && refName.startsWith(prefix) && refName.length > prefix.length && !/\s/.test(refName);
}

/**
 * Every ref under a prefix, e.g. listRefs(ws, remote, "refs/gdd/ideas/") -> ["IDEA-2026-08-x", ...].
 * Pruning is decided from one remote listing (`git ls-remote --refs`), never
 * by `fetch --prune`, so a remote that changes between the listing and the
 * fetch cannot delete what the listing did not condemn. A remote holding no
 * ref under the prefix is read as not carrying these refs, not as having
 * deleted them all: when this checkout holds some, nothing is fetched or
 * deleted, the local list is returned, and the prefix is recorded for
 * `skippedPrunePrefixes`. Otherwise the refs are fetched without pruning,
 * and each local ref the listing lacks is deleted only while it still holds
 * the commit it held before the fetch; one the fetch moved is kept. The
 * listing is read as lines of `<oid>\t<refname>` under the prefix; a failed
 * listing, or any other line, refuses `ref_fetch_failed` with nothing deleted.
 */
// governs: B-53499658, B-18e49cc7, B-adc57807
export function listRefs(workspace, remote, prefix) {
  assertSafeRemote(remote);
  const local = localRefOids(workspace, prefix);
  const remoteListing = runGit(workspace, ["ls-remote", "--refs", "--", remote, `${prefix}*`]);
  if (!remoteListing.ok) {
    fail("ref_fetch_failed", `could not list ${prefix} on ${remote}: ${remoteListing.stderr}`, { remote, prefix });
  }
  const lines = remoteListing.stdout ? remoteListing.stdout.split("\n") : [];
  const unrecognized = lines.find((entry) => !isRemoteRefLine(entry, prefix));
  if (unrecognized !== undefined) {
    fail("ref_fetch_failed", `could not list ${prefix} on ${remote}: unrecognized line ${JSON.stringify(unrecognized)}`, { remote, prefix, line: unrecognized });
  }
  if (!lines.length && local.size) {
    skippedPrunes.add(prefix);
    return [...local.keys()];
  }
  const onRemote = new Set(lines.map((entry) => entry.split("\t")[1]));
  if (lines.length) {
    const fetched = runGit(workspace, ["fetch", "--quiet", "--", remote, `+${prefix}*:${prefix}*`]);
    if (!fetched.ok && !fetched.stderr.includes("couldn't find remote ref")) {
      fail("ref_fetch_failed", `could not list ${prefix} from ${remote}: ${fetched.stderr}`, { remote, prefix });
    }
  }
  // A ref deleted on the remote (an idea renamed elsewhere) leaves this list.
  for (const [name, oid] of local) {
    const refName = `${prefix}${name}`;
    if (onRemote.has(refName)) continue;
    const deleted = runGit(workspace, ["update-ref", "-d", refName, oid]);
    if (!deleted.ok && localRefOids(workspace, prefix).get(name) === oid) {
      fail("ref_write_failed", `could not delete ${refName}, which ${remote} no longer has: ${deleted.stderr}`, { ref: refName, remote });
    }
  }
  return [...localRefOids(workspace, prefix).keys()];
}

/** Each local ref under a prefix, by name after the prefix, mapped to the commit it holds. Does not fetch. */
// governs: B-18e49cc7
function localRefOids(workspace, prefix) {
  const listing = git(workspace, ["for-each-ref", "--format=%(objectname) %(refname)", prefix]);
  const oids = new Map();
  for (const entry of listing ? listing.split("\n") : []) {
    const [oid, refName] = entry.split(" ");
    oids.set(refName.slice(prefix.length), oid);
  }
  return oids;
}

/* goal claims ------------------------------------------------------------ */

// governs: B-3a31cffb
const CLAIM_PREFIX = "refs/gdd/claims/";
// governs: B-3a31cffb
const CLAIM_FILE = "claim.json";

/** `{ host, at }`: a non-empty machine name and an RFC 3339 instant, and no other key. */
// governs: B-3a31cffb
function claimHolderForm(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort();
  return keys.length === 2 && keys[0] === "at" && keys[1] === "host"
    && typeof value.host === "string" && value.host !== "" && readTimestamp(value.at) !== null;
}

/**
 * The one claim form `goal claim` writes: a holder, optionally with `taken_over`
 * naming the holder it replaced, or `{ commit }` when the replaced claim was unreadable.
 */
// governs: B-3a31cffb
function claimForm(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const { taken_over: takenOver, ...holder } = value;
  if (!claimHolderForm(holder)) return false;
  if (!("taken_over" in value)) return true;
  if (claimHolderForm(takenOver)) return true;
  return takenOver !== null && typeof takenOver === "object" && !Array.isArray(takenOver)
    && Object.keys(takenOver).length === 1 && typeof takenOver.commit === "string" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(takenOver.commit);
}

/**
 * The claim on `refs/gdd/claims/<goal>` as this checkout holds it, or the
 * remote's after `fetch: true`: `absent`, `held` with the claim and its
 * commit, or `unreadable` with its commit when the ref holds anything but
 * the one claim file in the claim form.
 */
// governs: B-3a31cffb, B-222c536d
export function readGoalClaim(workspace, remote, goalId, { fetch = false } = {}) {
  const refName = `${CLAIM_PREFIX}${goalId}`;
  let stored;
  try { stored = readEntityFiles(workspace, remote, refName, { fetch }); }
  catch (error) {
    if (error.code !== "unreadable_state") throw error;
    return { state: "unreadable", commit: localRefCommit(workspace, refName) };
  }
  if (!stored.commit) return { state: "absent", commit: null };
  const names = Object.keys(stored.files);
  let claim = null;
  if (names.length === 1 && names[0] === CLAIM_FILE) {
    try { claim = JSON.parse(stored.files[CLAIM_FILE]); } catch { claim = null; }
  }
  return claimForm(claim) ? { state: "held", commit: stored.commit, claim } : { state: "unreadable", commit: stored.commit };
}

/** Push `claim` to `refs/gdd/claims/<goal>`, leased on `base`, so of two claimants racing one write lands and the other refuses ref_conflict. */
// governs: B-3a31cffb
export function writeGoalClaim(workspace, remote, goalId, claim, { base, actor, now }) {
  if (!claimForm(claim)) fail("invalid_value", "a goal claim is { host, at } with an optional taken_over", { goal_id: goalId });
  return writeEntityFiles(workspace, remote, `${CLAIM_PREFIX}${goalId}`, { [CLAIM_FILE]: JSON.stringify(claim, null, 2) + "\n" }, {
    base, actor, now, message: claim.taken_over ? `take over claim on ${goalId} for ${claim.host}` : `claim ${goalId} for ${claim.host}`,
  });
}

/** Goal ids holding a claim ref: fetched from `remote` when one is given, otherwise the refs this checkout already has. */
// governs: B-222c536d
export function listGoalClaims(workspace, remote) {
  return remote === null ? listLocalRefs(workspace, CLAIM_PREFIX) : listRefs(workspace, remote, CLAIM_PREFIX);
}

/** Whether this checkout names `remote` among its remotes. */
// governs: B-222c536d, B-74179418
export function remoteConfigured(workspace, remote) {
  assertSafeRemote(remote);
  return runGit(workspace, ["remote", "get-url", remote]).ok;
}
