// Process designer: Rodney Willis
//
// Shared temp-fixture allocator for every validator and app test file.
//
// Each test process keeps its fixtures inside one run directory,
// `<tmpdir>/gdd-test-run-<pid>-<startMs>/`. The directory is removed by a
// root-level `after()` hook when the file finishes, pass or fail, and again
// by an `exit` handler as a backstop. A run killed before either can fire
// leaves its directory behind; the next process that loads this module sweeps
// only directories this helper created whose pid is no longer alive. A
// matching name with no marker, a file, a symlink, and anything whose pid is
// alive stay where they are. So does a dead parent that still contains a
// nested helper run whose pid is alive: the child created that directory
// inside this one because TMPDIR pointed here.
import fs, { chmodSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { installCapturePlaceholders } from "./capture-paths-fixture.mjs";

// The real allocators, kept before the module replaces them below.
// governs: B-6eaf24fa
const realMkdtempSync = fs.mkdtempSync;
// governs: B-6eaf24fa

// governs: B-6eaf24fa
const RUN_DIR = /^gdd-test-run-(\d+)-(\d+)$/;

// Written into a run directory at creation. The sweep deletes a dead-pid name
// only when this file is present, so a colliding name the helper did not
// create is left alone.
// governs: B-6eaf24fa
export const FIXTURE_RUN_MARKER = ".gdd-fixture-run";

// A positive identification, not a guess: a real directory (not a symlink)
// carrying the marker. Anything we cannot confirm is left in place.
// governs: B-6eaf24fa
function isHelperRun(path) {
  try {
    if (!lstatSync(path).isDirectory()) return false;
    return statSync(join(path, FIXTURE_RUN_MARKER)).isFile();
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM") return false;
    throw error;
  }
}

// A nested gdd-test-run directory whose pid is alive blocks deletion of
// every ancestor. A nested run we cannot list blocks too: its children
// cannot be shown to be dead. A directory that can be listed may still
// withhold its children when it has no search bit; that parent is unlocked
// and the walk retried. Any other directory we cannot list is fixture
// state left mode 0, so it is unlocked and inspected. A dead nested run
// does not block.
// governs: B-6eaf24fa
function containsLiveRun(dir, alive, depth = 0) {
  if (depth > 128) return true;
  let entries;
  let unlockedParent = false;
  for (;;) {
    try {
      entries = readdirSync(dir, { withFileTypes: true });
      break;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      if (error.code !== "EACCES" && error.code !== "EPERM") throw error;
      const cut = Math.max(dir.lastIndexOf("/"), dir.lastIndexOf(sep));
      const ownName = dir.slice(cut + 1);
      let current;
      try {
        current = lstatSync(dir);
      } catch (statError) {
        if (statError.code === "ENOENT") return false;
        if (statError.code !== "EACCES" && statError.code !== "EPERM") throw statError;
        // The name came from a parent that has no search bit, so this path
        // cannot be identified yet. Unlock that parent once and look again.
        // A nested run whose own listing fails is decided below, after a
        // stat that succeeds.
        if (unlockedParent) return true;
        const parent = dirname(dir);
        if (parent === dir) return true;
        try {
          chmodSync(parent, 0o700);
        } catch (chmodError) {
          if (chmodError.code === "ENOENT") return false;
          if (chmodError.code === "EACCES" || chmodError.code === "EPERM") return true;
          throw chmodError;
        }
        unlockedParent = true;
        continue;
      }
      if (current.isSymbolicLink() || !current.isDirectory()) return false;
      if (RUN_DIR.test(ownName)) return true;
      try {
        chmodSync(dir, 0o700);
        entries = readdirSync(dir, { withFileTypes: true });
        break;
      } catch (retry) {
        if (retry.code === "ENOENT") return false;
        if (retry.code === "EACCES" || retry.code === "EPERM") return true;
        throw retry;
      }
    }
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const child = join(dir, entry.name);
    const match = RUN_DIR.exec(entry.name);
    if (match) {
      const pid = Number(match[1]);
      if (pid === process.pid || alive(pid)) return true;
    }
    if (containsLiveRun(child, alive, depth + 1)) return true;
  }
  return false;
}

// governs: B-6eaf24fa
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else: alive.
    return error.code === "EPERM";
  }
}

// governs: B-6eaf24fa
export function sweepDeadRuns(base = tmpdir(), alive = pidAlive) {
  let names;
  try {
    names = readdirSync(base);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const removed = [];
  for (const name of names) {
    const match = RUN_DIR.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid === process.pid || alive(pid)) continue;
    const path = join(base, name);
    if (!isHelperRun(path)) continue;
    if (containsLiveRun(path, alive)) continue;
    removeTree(path);
    removed.push(name);
  }
  return removed;
}

// governs: B-6eaf24fa
let runDir = null;

// governs: B-6eaf24fa
function removeRunDir() {
  if (runDir === null) return;
  // Keep runDir set so a later exit can reclaim the parent once the nested pid is gone.
  if (containsLiveRun(runDir, pidAlive)) return;
  removeTree(runDir);
  runDir = null;
}

// Make every directory under `dir` writable without following symlinks, so
// fixtures a test left read-only (permission-refusal cases) can be unlinked.
// Two runs starting together can sweep the same dead directory; an entry the
// other one already removed is not an error. macOS reports EINVAL rather than
// ENOENT for a chmod racing that removal, so EINVAL is tolerated only once the
// entry is gone, after a few retries; any other error still surfaces.
// governs: B-6eaf24fa
function unlockTree(dir, attempt = 1) {
  let entries;
  try {
    chmodSync(dir, 0o700);
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    if (error.code === "EINVAL" && !entryExists(dir)) return;
    if (error.code === "EINVAL" && attempt < 5) return unlockTree(dir, attempt + 1);
    throw error;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const child = join(dir, entry.name);
    if (entry.isDirectory()) unlockTree(child);
    else if (process.platform === "win32") {
      try { chmodSync(child, 0o600); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  }
}

// governs: B-6eaf24fa
function entryExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// governs: B-6eaf24fa
export function removeTree(path) {
  const options = process.platform === "win32"
    ? { recursive: true, force: true, maxRetries: 30, retryDelay: 200 }
    : { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
  try {
    rmSync(path, options);
  } catch (error) {
    if (!["EACCES", "EPERM", "ENOTEMPTY", "EBUSY"].includes(error.code)) throw error;
    unlockTree(path);
    rmSync(path, options);
  }
}

// governs: B-6eaf24fa
export function runDirectory() {
  if (runDir === null) throw new Error("fixture-temp: the run directory was already removed");
  return runDir;
}

// A fixture's workspace comes from here, so this is where the process starts
// giving older fixtures' `behavior capture` the paths they name.
// governs: B-6eaf24fa
export function fixtureDir(prefix = "gdd-") {
  installCapturePlaceholders();
  return realMkdtempSync(join(runDirectory(), prefix));
}

// The run directory is created when the module loads, and TMPDIR is pointed
// at it, so everything this process spawns - the controller's brief files,
// certify.sh's rung captures, git, a nested test run - writes its own temp
// files inside the run directory and is reclaimed with it.
// governs: B-6eaf24fa
const base = tmpdir();
// governs: B-6eaf24fa
sweepDeadRuns(base);
// governs: B-6eaf24fa
runDir = join(base, `gdd-test-run-${process.pid}-${Date.now()}`);
// governs: B-6eaf24fa
mkdirSync(runDir, { recursive: true });
// governs: B-6eaf24fa
writeFileSync(join(runDir, FIXTURE_RUN_MARKER), `${process.pid}\n`);
// governs: B-6eaf24fa
process.env.TMPDIR = runDir;
// governs: B-6eaf24fa
process.env.TMP = runDir;
// governs: B-6eaf24fa
process.env.TEMP = runDir;
// A fixture's suite run queues on this process's own suite lock, never on the machine's, so a test is never
// held up behind a real suite in another worktree.
// governs: B-6eaf24fa
process.env.GDD_HOME = join(runDir, "gdd-home");
// governs: B-6eaf24fa
if (process.env.NODE_TEST_CONTEXT) {
  const { after } = await import("node:test");
  after(removeRunDir);
}
// governs: B-6eaf24fa
process.on("exit", removeRunDir);

/**
 * A test file cannot allocate a temp directory itself: fs.mkdtempSync,
 * fs.mkdtemp and fs/promises mkdtemp throw direct_mkdtemp when the caller is
 * a file under the two test trees, however the function was reached -- a
 * named import, an alias, a computed member, require, a dynamic import.
 * syncBuiltinESMExports carries the replacement into every module's named
 * imports of node:fs. The decision is made at the call from the caller's
 * file, so there is no source form to recognise. A caller with no file (eval,
 * new Function) is treated as a test and refused. Controller and app code a
 * test runs in-process (refstore's index directory) keeps the real function;
 * TMPDIR already points inside the run directory, so what it makes is
 * reclaimed with the run.
 */
// governs: B-6eaf24fa
// GDD_FIXTURE_TEST_TREE, when set to an absolute path, adds one more tree
// whose files are refused -- only ever widening the refusal -- so a test can
// prove the guard on probe files it writes outside the repository. Any other
// value is ignored rather than guessed at.
// Paths compared on both sides with symlinks resolved (/var is /private/var
// on macOS); a path that does not exist yet compares as written.
// governs: B-6eaf24fa
function resolved(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return path;
    throw error;
  }
}

// governs: B-6eaf24fa
const extraTree = process.env.GDD_FIXTURE_TEST_TREE;
// governs: B-6eaf24fa
const TEST_TREES = [
  dirname(fileURLToPath(import.meta.url)),
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".gdd-app", "test"),
  ...(typeof extraTree === "string" && isAbsolute(extraTree) ? [extraTree] : []),
].map((dir) => resolved(dir) + sep);
// governs: B-6eaf24fa
const HELPER_FILE = fileURLToPath(import.meta.url);

// governs: B-6eaf24fa
function callerFile() {
  const prepare = Error.prepareStackTrace;
  const limit = Error.stackTraceLimit;
  try {
    Error.stackTraceLimit = Math.max(3, limit ?? 0);
    Error.prepareStackTrace = (_, frames) => frames;
    const frames = new Error().stack;
    // [0] callerFile, [1] the replacement, [2] whoever called it.
    const name = frames[2]?.getFileName() ?? null;
    if (name === null) return null;
    return resolved(name.startsWith("file:") ? fileURLToPath(name) : name);
  } finally {
    Error.prepareStackTrace = prepare;
    Error.stackTraceLimit = limit;
  }
}

// governs: B-6eaf24fa
function fromTest(file) {
  if (file === null || file === resolved(HELPER_FILE)) return file === null;
  if (!file.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(file)) return true;
  return TEST_TREES.some((tree) => file.startsWith(tree));
}

// governs: B-6eaf24fa
export function directMkdtemp() {
  const error = new Error("fixture-temp: allocate test fixtures with fixtureDir() from fixture-temp.mjs, not mkdtemp");
  error.code = "direct_mkdtemp";
  return error;
}

// governs: B-6eaf24fa
function guarded(original) {
  return function mkdtemp(...args) {
    if (fromTest(callerFile())) throw directMkdtemp();
    return original.apply(this, args);
  };
}
// governs: B-6eaf24fa
// governs: B-6eaf24fa
const guardedFunctions = new WeakMap();
// governs: B-6eaf24fa
for (const module of [fs, fs.promises, fsPromises]) {
  for (const name of Object.getOwnPropertyNames(module)) {
    if (name.startsWith("mkdtemp") && typeof module[name] === "function") {
      const original = module[name];
      if (!guardedFunctions.has(original)) {
        const wrapper = guarded(original);
        guardedFunctions.set(original, wrapper);
        guardedFunctions.set(wrapper, wrapper);
      }
      module[name] = guardedFunctions.get(original);
    }
  }
}
// governs: B-6eaf24fa
syncBuiltinESMExports();
