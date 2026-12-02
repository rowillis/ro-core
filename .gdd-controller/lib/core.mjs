// Process designer: Rodney Willis
// Shared deterministic primitives for the GDD controller and validator.
// No dependencies. No state is mutated except through writeJsonAtomic/appendEvent.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { hostPlatformAdapter, resolveAdapterOption } from "./platform.mjs";

// governs: none
export class ControllerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

// governs: none
export function fail(code, message, details = {}) {
  throw new ControllerError(code, message, details);
}

/** Canonical, key-sorted serialization used for fingerprints and comparisons. */
// governs: B-f4d65c8c
export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

// governs: B-f4d65c8c
export function fingerprint(value) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

// governs: B-382b77b1
export function readJson(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    fail("unreadable_state", `cannot read ${path}: ${error.message}`, { path });
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    refuseConflictedState(path, text, error.message);
    fail("unreadable_state", `cannot read ${path}: ${error.message}`, { path });
  }
}

/**
 * The 1-based line of the first git conflict marker in `text`, or null. A
 * marker is recognized only at the start of a line and only in the three forms
 * git writes — `<<<<<<< `, `=======`, `>>>>>>> ` — so the same characters
 * inside a JSON string value, which can never begin a line, do not count.
 */
// governs: B-382b77b1
export function conflictMarkerLine(text) {
  const index = String(text).split(/\r?\n/).findIndex((line) => /^(?:<{7} |={7}$|>{7} )/.test(line));
  return index === -1 ? null : index + 1;
}

/**
 * Refuses `state_file_conflicted` when the bytes of a `.gdd` state file that
 * failed to parse hold a conflict marker, so the person is told a merge left
 * the file conflicted rather than that the JSON is malformed. Returns when no
 * marker is found, and the caller reports its own parse refusal as before.
 */
// governs: B-382b77b1
export function refuseConflictedState(path, text, parserMessage) {
  const line = conflictMarkerLine(text);
  if (line === null) return;
  const workspace = stateWorkspace(path);
  const shown = workspace ? relative(workspace, path).split(sep).join("/") : path;
  const operation = gitOperationInProgress(workspace || dirname(path));
  const merging = operation === "merge";
  const state = operation
    ? `a ${operation} is in progress and this file is still conflicted; resolve it and finish the ${operation} before running gdd again`
    : "no merge, rebase, cherry-pick or revert is in progress, so the markers were committed or left by an abandoned one; restore the file from one side before running gdd again";
  fail("state_file_conflicted", `${shown} holds a git conflict marker at line ${line}: ${state}`, {
    path: shown, line, merge_in_progress: merging, operation_in_progress: operation, parser_message: parserMessage,
  });
}

/** The directory holding the `.gdd` that `path` sits under, or null. */
// governs: B-382b77b1
function stateWorkspace(path) {
  for (let dir = dirname(path); dirname(dir) !== dir; dir = dirname(dir)) {
    if (dir.endsWith(`${sep}.gdd`)) return dirname(dir);
  }
  return null;
}

/**
 * Which git operation the checkout containing `start` is in the middle of, or
 * null. A conflict is left by a merge, a rebase, a cherry-pick or a revert,
 * and each leaves its own head file behind, so the refusal can name the one
 * the person has to finish rather than call every conflict a merge. A linked
 * worktree's `.git` is a file naming its own git directory, which is where
 * those files live.
 */
// governs: B-382b77b1
const OPERATION_HEADS = [["merge", "MERGE_HEAD"], ["rebase", "REBASE_HEAD"], ["cherry-pick", "CHERRY_PICK_HEAD"], ["revert", "REVERT_HEAD"]];

// governs: B-382b77b1
function gitOperationInProgress(start) {
  const dir = gitDirectory(start);
  if (dir === null) return null;
  const found = OPERATION_HEADS.find(([, head]) => existsSync(join(dir, head)));
  if (found) return found[0];
  return existsSync(join(dir, "rebase-merge")) || existsSync(join(dir, "rebase-apply")) ? "rebase" : null;
}

/**
 * The git directory of the checkout holding `start`, or null when nothing
 * above it is a checkout or the `.git` file naming it cannot be read.
 */
// governs: B-382b77b1
export function gitDirectory(start) {
  // `dir` is always a non-empty path, so the condition is written out rather
  // than omitted: targeted test selection recognizes a closed set of loop
  // forms, and an omitted condition makes every test file that reaches this
  // module run whole instead of by name.
  for (let dir = start; dir; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      try {
        if (statSync(dotGit).isDirectory()) return dotGit;
        const named = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"));
        return named ? resolve(dir, named[1].trim()) : null;
      } catch {
        // An unreadable `.git` says nothing about an operation in progress,
        // and the conflict refusal is still the right answer, so it is
        // reported as no operation rather than replacing it with an IO error.
        return null;
      }
    }
    if (dirname(dir) === dir) return null;
  }
}

/** Retry transient Windows AV/indexer rename locks (EPERM/EBUSY) with bounded backoff. */
// governs: B-e66944f0
export function renameWithRetry(temporary, path, options = {}) {
  const { adapter, rename } = resolveRenameOptions(options);
  const doRename = rename ?? renameSync;
  for (let attempt = 0; ; attempt += 1) {
    try {
      doRename(temporary, path);
      return;
    } catch (error) {
      if (!adapter.retriesDirRenameLocks || (error.code !== "EPERM" && error.code !== "EBUSY") || attempt >= 6) {
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
    }
  }
}

// governs: B-e66944f0
function resolveRenameOptions(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    fail("invalid_value", "platform adapter options must be an object", { options });
  }
  const { rename, ...adapterOptions } = options;
  if (Object.hasOwn(options, "rename") && typeof rename !== "function") {
    fail("invalid_value", "renameWithRetry rename hook must be a function", { rename });
  }
  return { adapter: resolveAdapterOption(adapterOptions), rename };
}

/** Temp file plus atomic rename. An interrupted write leaves the previous valid snapshot. */
// governs: B-e66944f0
export function writeJsonAtomic(path, value, options = {}) {
  const { adapter, rename } = resolveRenameOptions(options);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now().toString(36)}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  try {
    renameWithRetry(temporary, path, { adapter, ...(rename ? { rename } : {}) });
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Temp file plus atomic rename, for generated text files. */
// governs: B-e66944f0
export function writeTextAtomic(path, text, options = {}) {
  const { adapter, rename } = resolveRenameOptions(options);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}-${Date.now().toString(36)}`;
  writeFileSync(temporary, text, "utf8");
  try {
    renameWithRetry(temporary, path, { adapter, ...(rename ? { rename } : {}) });
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

// governs: none
export function readText(path) {
  return readFileSync(path, "utf8");
}

/** `text` with every CRLF line ending as LF; a bare CR is left as text. */
// governs: B-e5cfcea3
export function lf(text) {
  return String(text).replace(/\r\n/g, "\n");
}

/**
 * `relative(from, to)` with forward slashes: the form git, file lists and
 * recorded paths use on every platform. Windows `relative` answers with
 * backslashes, which no `rev:path`, prefix test or `/`-keyed lookup matches.
 */
// governs: B-e5cfcea3
export function posixRelative(from, to, paths = { relative, sep }) {
  return paths.relative(from, to).split(paths.sep).join("/");
}

/**
 * An absolute or relative path with forward slashes. Only where the platform
 * separator is a backslash is one rewritten: on macOS and Linux a backslash is
 * an ordinary filename character. Git prints Windows paths as `C:/...`, and the
 * platform as `C:\...`, so the two compare equal only in this form.
 */
// governs: B-e5cfcea3, B-e66944f0
export function slashPath(path, separator = hostPlatformAdapter().pathSep) {
  return separator === "\\" ? String(path).replaceAll("\\", "/") : String(path);
}

/**
 * Whether a `relative()` result leaves the directory it was taken from:
 * `..`, a `..` first segment under either separator, or an absolute path
 * (Windows answers one when the two sides are on different drives).
 */
// governs: B-e5cfcea3
export function escapesRoot(rel) {
  return rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel);
}

/**
 * Whether resolved `dest` is `root` or below it, judged by the platform's own
 * path rules: Windows resolves to backslashes and drive letters, so a test
 * against `${root}/` refuses every path there. `paths` is `node:path` except
 * where a test hands in `path.win32` or `path.posix`.
 */
// governs: B-28e01801, B-e5cfcea3
export function withinRoot(root, dest, paths = { relative, isAbsolute, sep }) {
  const back = paths.relative(root, dest);
  if (back === "") return true;
  return !paths.isAbsolute(back) && back !== ".." && !back.startsWith(`..${paths.sep}`);
}

// The lowest Node.js the controller supports. A tuple, not a string, so the
// comparison in nodeVersionAtLeast is numeric per component — a string
// compare would put "22.9" ahead of "22.13".
// governs: B-3cda2741
export const MIN_NODE_VERSION = [22, 13, 0];

/** Parse a `major.minor.patch`-shaped version string into numeric parts. */
// governs: B-3cda2741
export function parseNodeVersion(version) {
  return String(version).split(".").map((part) => Number.parseInt(part, 10) || 0);
}

/** True when `version` is at or above `floor`, comparing major, then minor, then patch. */
// governs: B-3cda2741
export function nodeVersionAtLeast(version, floor) {
  const parts = parseNodeVersion(version);
  for (let index = 0; index < floor.length; index += 1) {
    const part = parts[index] || 0;
    if (part > floor[index]) return true;
    if (part < floor[index]) return false;
  }
  return true;
}

// governs: none
export function readLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim().length > 0);
}

/**
 * Every event whose line parses, and an error per line that does not. A stream
 * whose unparseable lines include a conflict marker refuses
 * `state_file_conflicted` instead, so no reader answers from the lines that
 * survived an unfinished merge.
 */
// governs: B-53633a7d, B-382b77b1
export function loadEvents(path) {
  const events = [];
  const errors = [];
  if (!existsSync(path)) return { events, errors: [`missing ${path}`] };
  const text = readFileSync(path, "utf8");
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (error) {
      errors.push(`event line ${index + 1}: ${error.message}`);
    }
  }
  if (errors.length) refuseConflictedState(path, text, errors.join("; "));
  return { events, errors };
}

// governs: B-53633a7d
export function appendEventLine(path, event) {
  mkdirSync(dirname(path), { recursive: true });
  const line = `${JSON.stringify(event)}\n`;
  if (existsSync(path)) {
    const current = readFileSync(path);
    const prefix = current.length && current[current.length - 1] !== 10 ? "\n" : "";
    writeFileSync(path, prefix + line, { encoding: "utf8", flag: "a" });
    return;
  }
  writeFileSync(path, line, { encoding: "utf8", flag: "a" });
}

// governs: B-c50b9125
export function nextEventId(events) {
  const highest = events.reduce((value, event) => {
    const parsed = Number(String(event.id || "").split("-")[1]);
    return Number.isFinite(parsed) ? Math.max(value, parsed) : value;
  }, 0);
  return `EVT-${String(highest + 1).padStart(6, "0")}`;
}

/** Allocate the next ID for a prefix from next_sequences, tolerating absent counters. */
// governs: B-63d3fc87
export function allocateId(sequences, prefix, existingIds = []) {
  const highestExisting = existingIds.reduce((value, id) => {
    if (!String(id).startsWith(`${prefix}-`)) return value;
    const parsed = Number(String(id).split("-")[1]);
    return Number.isFinite(parsed) ? Math.max(value, parsed) : value;
  }, 0);
  const counter = Number.isInteger(sequences[prefix]) ? sequences[prefix] : 1;
  const next = Math.max(counter, highestExisting + 1);
  sequences[prefix] = next + 1;
  return `${prefix}-${String(next).padStart(4, "0")}`;
}

/**
 * An identifier two workspaces can allocate without talking to each other.
 *
 * A counter has to be agreed on before it can be trusted, and agreeing is the
 * one thing two branches working at the same time never do — both read the same
 * highest number and both mint the next one. A month and a name need no
 * agreement. Two identical identifiers then mean two people genuinely named the
 * same thing in the same month, which is a real duplicate worth refusing,
 * rather than an artefact of nobody counting.
 *
 * The month earns its place twice: a name becomes free again the following
 * month, and a directory listing reads in the order the work happened.
 */
// governs: B-b42083b5
export function mintId(prefix, now, name) {
  return `${prefix}-${String(now).slice(0, 7)}-${shortSlug(name)}`;
}

/**
 * True when `name` holds something `slug` can keep. `slug` falls back to
 * "untitled" for a name with nothing slug-able, so a caller that must refuse
 * such a name asks here before minting rather than testing the result.
 */
// governs: B-cb76ae55
export function hasSlug(name) {
  return /[a-zA-Z0-9]/.test(String(name).normalize("NFKD"));
}

/** Short enough to type, cut between two words rather than through one. */
// governs: B-b42083b5
function shortSlug(name, limit = 40) {
  const full = slug(name, 400);
  if (full.length <= limit) return full;
  const cut = full.slice(0, limit + 1);
  const boundary = cut.lastIndexOf("-");
  return (boundary > limit / 2 ? cut.slice(0, boundary) : cut.slice(0, limit)).replace(/-+$/g, "");
}

/** Counted `GOAL-0001` or minted `GOAL-2026-08-name`. Both name a directory. */
// governs: none
export function idPattern(prefix) {
  return new RegExp(`^${prefix}-(?:[0-9]{4,}|[0-9]{4}-[0-9]{2}-[a-z0-9][a-z0-9-]*)$`);
}

/**
 * An identifier derived from the thing itself rather than from a count or a
 * name. Behaviors are captured during implementation, on whatever branch is in
 * hand, and every one of those branches has to merge into trunk without
 * renumbering — so the two schemes above are both wrong for them. A counter is
 * wrong for the reason `mintId` already explains. A month-and-name is wrong
 * because a behavior has no name, only a sentence, and two branches describing
 * the same area would collide on the slug while describing different rules.
 *
 * Hashing the sentence, the moment, and the actor needs no agreement between
 * branches and no reconciliation on merge. Eight hex digits is 2^32: at a
 * thousand behaviors the chance any two collide is about one in ten thousand,
 * and `behavior capture` refuses a collision outright rather than absorbing it.
 */
// governs: B-8c16086b, B-b385f413
export function hashId(prefix, ...parts) {
  return `${prefix}-${createHash("sha256").update(parts.map(String).join("\0")).digest("hex").slice(0, 8)}`;
}

// governs: none
export const BEHAVIOR_ID_PATTERN = /^B-[0-9a-f]{8}$/;

/**
 * Resolve what someone typed against what exists. An identifier carries a month
 * and a name so that reading one tells you something, which also makes it long
 * to type; any fragment that matches one identifier is that identifier. A
 * fragment matching several is refused rather than guessed. A fragment matching
 * none is returned unchanged, so the caller still reports its own refusal —
 * `no such goal` names the thing that was asked for.
 */
// governs: B-5f6093ea
export function matchId(existing, given) {
  if (existing.includes(given)) return given;
  const needle = String(given).toLowerCase();
  const matches = existing.filter((id) => id.toLowerCase().includes(needle));
  if (matches.length > 1) {
    fail("ambiguous_id", `${given} matches ${matches.length} identifiers: ${matches.join(", ")}`, { given, matches });
  }
  return matches[0] || String(given);
}

// governs: B-7276dcf1
export function utcNow(override = null) {
  const value = override || new Date().toISOString();
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) fail("invalid_timestamp", `not an RFC 3339 timestamp: ${value}`);
  return new Date(parsed).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Deterministic operation ID: replaying an identical command is a no-op. */
// governs: B-b385f413
export function deriveOperationId(command, payload) {
  return `op-${createHash("sha256").update(`${command}\0${stable(payload)}`).digest("hex").slice(0, 24)}`;
}

// governs: none
export function randomOperationId() {
  return `op-${randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

/**
 * The fallback is neutral because every kind of record is slugged through here.
 * A name that normalizes to nothing should not mint `IDEA-2026-08-goal` or a
 * plan file called `2026-08-goal.md`, each claiming to be about a goal.
 */
// governs: B-b42083b5
export function slug(text, limit = 48) {
  const value = String(text)
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, limit)
    .replace(/-+$/g, "");
  return value || "untitled";
}

// governs: none
export function walk(root) {
  if (!existsSync(root)) return [];
  const files = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

// governs: none
export function listDirectories(root, pattern) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

// governs: B-661e24d4, B-455ae5d0, B-6b8902cc, B-51a3dd7d, B-4ea7e460
// governs: B-47de81c7, B-ac250e12, B-ddb71166, B-8c16086b
// governs: B-ebfa5577, B-8773b1d7
export const paths = {
  context: (workspace) => join(workspace, ".gdd/context.json"),
  goalsRoot: (workspace) => join(workspace, ".gdd/goals"),
  ideasRoot: (workspace) => join(workspace, ".gdd/ideas"),
  releasesRoot: (workspace) => join(workspace, ".gdd/releases"),
  goalRoot: (workspace, goalId) => join(workspace, ".gdd/goals", goalId),
  goal: (workspace, goalId) => join(workspace, ".gdd/goals", goalId, "goal.json"),
  graph: (workspace, goalId) => join(workspace, ".gdd/goals", goalId, "graph.json"),
  goalEvents: (workspace, goalId) => join(workspace, ".gdd/goals", goalId, "events.jsonl"),
  registry: (workspace, goalId) => join(workspace, ".gdd/goals", goalId, "registry.json"),
  // Generated at goal close on an autonomous goal, like goal.md: never edited.
  autonomyReport: (workspace, goalId) => join(workspace, ".gdd/goals", goalId, "autonomy-report.md"),
  // A readable projection of the snapshots beside it, rewritten on every change.
  goalDocument: (workspace, goalId) => join(workspace, ".gdd/goals", goalId, "goal.md"),
  // Plans sit beside goals and ideas, but they are markdown working documents a
  // person edits directly rather than controller-owned canonical state.
  plansRoot: (workspace) => join(workspace, ".gdd/plans"),
  ideaRoot: (workspace, ideaId) => join(workspace, ".gdd/ideas", ideaId),
  idea: (workspace, ideaId) => join(workspace, ".gdd/ideas", ideaId, "idea.json"),
  ideaEvents: (workspace, ideaId) => join(workspace, ".gdd/ideas", ideaId, "events.jsonl"),
  ideaDocument: (workspace, ideaId) => join(workspace, ".gdd/ideas", ideaId, "idea.md"),
  release: (workspace, releaseId) => join(workspace, ".gdd/releases", `${releaseId}.json`),
  // One file per behavior, like a release: nothing shared between two behaviors,
  // so two branches capturing at once touch two different paths and merge cleanly.
  behaviorsRoot: (workspace) => join(workspace, ".gdd/behaviors"),
  behavior: (workspace, behaviorId) => join(workspace, ".gdd/behaviors", `${behaviorId}.json`),
  behaviorVerifications: (workspace) => join(workspace, ".gdd/behaviors/verifications.jsonl"),
  // Outcomes and areas are catalog records like behaviors: one working-tree
  // file each, committed with the code that supports them.
  outcomesRoot: (workspace) => join(workspace, ".gdd/outcomes"),
  outcome: (workspace, outcomeId) => join(workspace, ".gdd/outcomes", `${outcomeId}.json`),
  areasRoot: (workspace) => join(workspace, ".gdd/areas"),
  area: (workspace, areaId) => join(workspace, ".gdd/areas", `${areaId}.json`),
  ledger: (workspace) => join(workspace, ".gdd/migration-ledger.json"),
  // Checkout-local, like context.json - the certifier an adopter names is an
  // operational preference, not canonical process state.
  certification: (workspace) => join(workspace, ".gdd/certification.json"),
  // Committed repository configuration: which models fill each role. Written
  // by `models set` under approval and seeded by `init`; never goal state.
  checkpoints: (workspace) => join(workspace, ".gdd/checkpoints.json"),
  sessionsRoot: (workspace) => join(workspace, ".gdd/sessions"),
  session: (workspace, sessionId) => join(workspace, ".gdd/sessions", sessionId, "session.json"),
  sessionEvents: (workspace) => join(workspace, ".gdd/sessions/events.jsonl"),
  models: (workspace) => join(workspace, ".gdd/models.json"),
  // Ephemeral and checkout-local: single-use, short-lived receipts proving a
  // certify run actually happened, never reasoned over as goal state.
  // The repository's standing grant for autonomous runs (autonomy enable),
  // committed like goal state: who let the factory start runs, and when.
  autonomy: (workspace) => join(workspace, ".gdd/autonomy.json"),
  // The repository operating envelope certification is judged inside, and
  // its history: committed, written only by `envelope set --approved-by`.
  envelope: (workspace) => join(workspace, ".gdd/envelope.json"),
  envelopeEvents: (workspace) => join(workspace, ".gdd/envelope.events.jsonl"),
  // The repository's own test-harness path patterns, added to the built-in
  // test patterns, and their history: written only by `test-paths set --approved-by`.
  testPaths: (workspace) => join(workspace, ".gdd/test-paths.json"),
  testPathsEvents: (workspace) => join(workspace, ".gdd/test-paths.events.jsonl"),
  // The repository's own folders a test runner writes caches to, left out of a
  // goal run's input snapshot, and their history: written only by
  // `test-inputs set --approved-by`.
  testInputs: (workspace) => join(workspace, ".gdd/test-inputs.json"),
  testInputsEvents: (workspace) => join(workspace, ".gdd/test-inputs.events.jsonl"),
  // Committed test command configuration. Written by `test configure --approved-by`,
  // and by install when the target has no `.gdd/tests.json` and a root marker names a stack.
  tests: (workspace) => join(workspace, ".gdd/tests.json"),
  // One committed record per `gdd test all` or `gdd test run`. The `.log`
  // beside it and the scratch directory are gitignored; the record is kept.
  testRuns: (workspace) => join(workspace, ".gdd/test-runs"),
  testRun: (workspace, runId) => join(workspace, ".gdd/test-runs", `${runId}.json`),
  certifyReceipts: (workspace) => join(workspace, ".gdd/.certify-receipts.json"),
  // The most recent receipt per goal and subject, kept without a TTL so the
  // next round's brief can carry the previous round after the receipt above
  // has expired. Gitignored and operational, like the receipts.
  certifyLast: (workspace) => join(workspace, ".gdd/.certify-last.json"),
  // Operational output, gitignored beside the receipts: one reviewer stderr
  // log per certify run, so the result can carry a path and a size instead
  // of the text.
  reviewsRoot: (workspace, goalId) => join(workspace, ".gdd/reviews", goalId),
  runsRoot: (workspace, goalId) => join(workspace, ".gdd/runs", goalId),
};

export { existsSync, mkdirSync, readdirSync, relative };
