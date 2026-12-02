// Process designer: Rodney Willis
// `gdd run recover`: archive the output of one interrupted `gdd run` worker
// into the checkout's own git directory and record that it was interrupted.
// A run directory's path and an operator's word never make its bytes evidence:
// recovery seals nothing, finishes nothing, credits nothing, and admits nothing.
// gdd.mjs owns the goal lock and the event; this file decides what may move.
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
// governs: none
import { fail, stable } from "./core.mjs";
// governs: none
import { resolveAdapterOption } from "./platform.mjs";
// governs: none
import { gitProcessEnv } from "./refstore.mjs";

// The controller's timestamp-role directory; a collision takes a numeric suffix from 2.
// governs: B-e4318adc
const RUN_DIR_FORM = /^\.gdd\/runs\/([^/]+)\/([0-9]{8}T[0-9]{6}Z)-([a-z]+)(?:-([2-9]|[1-9][0-9]+))?$/;
// A start event and a directory belong together only this close, directory first.
// governs: B-e4318adc
const LEGACY_WINDOW_MS = 5000;
// governs: B-e4318adc
const MANIFEST_PROTOCOL = "gdd-run-recovery/1";
// Every field a manifest holds, in sorted order; any other shape was not written here.
// governs: B-e4318adc
const MANIFEST_FIELDS = ["approved_by", "attestation", "directories", "files", "goal_id", "prepared_at", "protocol", "route", "run_dir", "start_event_id"];
// The one name a rung's logs, ACP sidecar, and session tree may take directly under a run directory.
// governs: B-e4318adc
const RUNG_OUTPUT_FORM = /^([1-9][0-9]*)-([a-z0-9-]+)\.(stdout|stderr|stdout\.sessions|stdout\.acp\.json)$/;

/** What a run directory's own name says, or null for a stamp that names no real instant. */
// governs: B-e4318adc
function parseRunDirectory(runDir) {
  const match = RUN_DIR_FORM.exec(runDir);
  if (!match) return null;
  const stamp = match[2];
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().replace(/\.000Z$/, "Z") !== iso) return null;
  return { goalId: match[1], ms, role: match[3] };
}

/** EPERM still means alive; only ESRCH proves a process is gone. */
// governs: B-e4318adc
function processAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

// governs: B-e4318adc
function contentDigest(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

// governs: B-e4318adc
function gitOutput(workspace, args) {
  const result = spawnSync("git", ["-C", workspace, ...args], { encoding: "utf8", env: gitProcessEnv(), maxBuffer: 1 << 28 });
  if (result.status !== 0) fail("git_command_failed", `git ${args[0]} failed: ${String(result.stderr || result.error?.message || "").trim()}`, { workspace });
  return result.stdout;
}

/** null when the path is absent; a refusal for anything but an ordinary directory. */
// governs: B-e4318adc
function requireDirectoriesBelow(base, parts) {
  let at = base;
  for (const part of parts) {
    at = join(at, part);
    let stat;
    try { stat = lstatSync(at); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!stat.isDirectory()) fail("run_recovery_unsafe_path", `${at} is not an ordinary directory, so nothing under it can be trusted to belong to this run`, { path: at });
  }
  return at;
}

/** The named rung each ordinal launched, as the goal's log recorded them. */
// governs: B-e4318adc
function recordedProviders(events, start) {
  const entered = events.filter((event) => event.type === "run.rung-entered" && event.payload?.start_event_id === start.id);
  return entered.length ? entered.map((event) => event.payload.rung?.provider) : [start.payload?.rung?.provider];
}

/** Whether a relative path stays below its base: plain segments only, joined by forward slashes. */
// governs: B-e4318adc
function plainSegments(path) {
  if (typeof path !== "string" || /[\\\0]/.test(path)) return null;
  const parts = path.split("/");
  return parts.some((part) => part === "" || part === "." || part === "..") ? null : parts;
}

/** The directories a manifest may name: one rung's session tree and what lies below it. */
// governs: B-e4318adc
function isOutputDirectoryPath(path) {
  const parts = plainSegments(path);
  return parts !== null && RUNG_OUTPUT_FORM.exec(parts[0])?.[3] === "stdout.sessions";
}

/** The files a manifest may name: the brief, a rung's logs, or a session log or usage file. */
// governs: B-e4318adc
function isOutputFilePath(path) {
  const parts = plainSegments(path);
  if (!parts) return false;
  if (parts.length > 1) return isOutputDirectoryPath(path) && (parts.at(-1) === "usage.json" || parts.at(-1).endsWith(".jsonl"));
  const form = RUNG_OUTPUT_FORM.exec(parts[0]);
  return parts[0] === "brief.md" || (form !== null && form[3] !== "stdout.sessions");
}

/** Every directory and regular file below one `<n>-<provider>.stdout.sessions` tree; only session logs and usage are expected there. */
// governs: B-e4318adc
function collectSessionTree(root, prefix, tree) {
  tree.directories.push(prefix);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const name = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) collectSessionTree(join(root, entry.name), name, tree);
    else if (entry.isFile() && (entry.name === "usage.json" || entry.name.endsWith(".jsonl"))) tree.names.push(name);
    else fail("run_recovery_unexpected_output", `${name} is not a session log or usage file a worker writes`, { path: name });
  }
}

/** The tree a worker of this run could have written; any other entry is not this operation's to move. */
// governs: B-e4318adc
function expectedOutputTree(dir, providers) {
  const tree = { directories: [], names: [] };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const form = RUNG_OUTPUT_FORM.exec(entry.name);
    const matchesRung = form && providers[Number(form[1]) - 1] === form[2];
    if (entry.name === "brief.md" && entry.isFile()) tree.names.push(entry.name);
    else if (matchesRung && form[3] !== "stdout.sessions" && entry.isFile()) tree.names.push(entry.name);
    else if (matchesRung && form[3] === "stdout.sessions" && entry.isDirectory()) collectSessionTree(join(dir, entry.name), entry.name, tree);
    else if (entry.isSymbolicLink()) fail("run_recovery_unsafe_path", `${entry.name} is a symbolic link`, { path: entry.name });
    else fail("run_recovery_unexpected_output", `${entry.name} is not output this run's recorded rungs would write`, { path: entry.name, recorded_providers: providers });
  }
  if (!tree.names.includes("brief.md")) fail("run_recovery_unexpected_output", "the directory has no brief.md, which every launched run writes first", { path: "brief.md" });
  const unnameable = [...tree.directories.filter((path) => !isOutputDirectoryPath(path)), ...tree.names.filter((path) => !isOutputFilePath(path))];
  if (unnameable.length) fail("run_recovery_unexpected_output", `${unnameable[0]} has a name a recovery manifest cannot hold`, { path: unnameable[0] });
  return { directories: tree.directories.sort(), names: tree.names.sort() };
}

/** One regular file's bytes, never through a link: the check covers platforms with no O_NOFOLLOW. */
// governs: B-e4318adc
function readRegularFile(path) {
  if (!lstatSync(path).isFile()) fail("run_recovery_unsafe_path", `${path} is not a regular file`, { path });
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) fail("run_recovery_unsafe_path", `${path} is not a regular file`, { path });
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/** The exact bytes of the listed files: what a manifest binds and what a retry compares. */
// governs: B-e4318adc
function digestFiles(dir, names) {
  return names.map((path) => {
    const bytes = readRegularFile(join(dir, path));
    return { path, bytes: bytes.length, sha256: contentDigest(bytes) };
  });
}

/** The whole tree below `base`, read fresh through ordinary ancestors, with nothing taken from a manifest. */
// governs: B-e4318adc
function snapshotOutput(base, parts, providers) {
  const dir = requireDirectoriesBelow(base, parts);
  if (!dir) fail("run_recovery_missing_output", `${parts.join("/")} does not exist`, { path: parts.join("/") });
  const tree = expectedOutputTree(dir, providers);
  return { directories: tree.directories, files: digestFiles(dir, tree.names) };
}

// governs: B-e4318adc
function sameTree(left, right) {
  return stable({ directories: left.directories, files: left.files }) === stable({ directories: right.directories, files: right.files });
}

/** Why the tree below `base` is not what the manifest bound, or null when it is exactly that. */
// governs: B-e4318adc
function treeDifference(base, parts, providers, manifest) {
  let seen;
  try { seen = snapshotOutput(base, parts, providers); }
  catch (error) { return { reason: error.message, cause: error.code ?? null }; }
  return sameTree(seen, manifest) ? null : { reason: "its files do not match the manifest", cause: null };
}

/** Whether the index or HEAD names anything at this path, present on disk or not. */
// governs: B-e4318adc
function holdsTrackedOutput(workspace, runDir) {
  const indexed = gitOutput(workspace, ["ls-files", "-z", "--cached", "--", runDir]);
  const hasHead = spawnSync("git", ["-C", workspace, "rev-parse", "--verify", "--quiet", "HEAD"], { env: gitProcessEnv() }).status === 0;
  const committed = hasHead ? gitOutput(workspace, ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--", runDir]) : "";
  return Boolean(indexed || committed);
}

// governs: B-e4318adc
function refuseTrackedOutput(runDir) {
  fail("run_recovery_tracked_output", `${runDir} holds tracked or staged files, which are not interrupted worker output`, { run_dir: runDir });
}

/** Tracked or staged output is the repository's, whatever its name says. */
// governs: B-e4318adc
function requireUntracked(workspace, runDir) {
  if (holdsTrackedOutput(workspace, runDir)) refuseTrackedOutput(runDir);
}

/** Output already moved cannot be recorded while Git still names its old path: that would leave those files staged as deleted. */
// governs: B-e4318adc
function requireMovedPathUntracked({ workspace, runDir, archive }) {
  if (!holdsTrackedOutput(workspace, runDir)) return;
  fail("run_recovery_tracked_output", `Git still names files at ${runDir}, so recording this recovery would leave them staged as deleted. The logs are safe at ${archive.output}; unstage that path, or commit its removal if HEAD holds it, then rerun this command`, { run_dir: runDir, archive: archive.output, manifest: archive.manifest });
}

/** Where this exact run's archive lives: this checkout's own git directory. */
// governs: B-e4318adc
function archivePaths(workspace, goalId, startEventId) {
  // Asked for the directory itself: git resolves links in a longer path, which would hide one standing below it.
  const gitDir = gitOutput(workspace, ["rev-parse", "--absolute-git-dir"]).replace(/\r?\n$/, "");
  if (!gitDir) fail("git_command_failed", "git did not name this checkout's git directory", { workspace });
  const parts = ["gdd", "recovered-runs", goalId, startEventId];
  requireDirectoriesBelow(gitDir, [...parts, "output"]);
  const dir = join(gitDir, ...parts);
  return { gitDir, dir, parts, manifest: join(dir, "manifest.json"), output: join(dir, "output"), manifest_ref: parts.concat("manifest.json").join("/") };
}

/** Each archive directory in turn, so a link standing anywhere on the way is refused and never created through. */
// governs: B-e4318adc
function makeDirectoriesBelow(base, parts) {
  let at = base;
  for (const part of parts) {
    at = join(at, part);
    try { mkdirSync(at); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    if (!lstatSync(at).isDirectory()) fail("run_recovery_unsafe_path", `${at} is not an ordinary directory, so nothing can be archived under it`, { path: at });
  }
}

// governs: B-e4318adc
function pathExists(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

/** Strictly ascending strings that each pass `valid`; a repeat or an out-of-order entry was not written here. */
// governs: B-e4318adc
function isSortedPathList(list, valid) {
  return Array.isArray(list) && list.every((path, index) => valid(path) && (index === 0 || list[index - 1] < path));
}

// governs: B-e4318adc
function isManifestFile(file) {
  if (file === null || typeof file !== "object" || Array.isArray(file)) return false;
  return stable(Object.keys(file).sort()) === stable(["bytes", "path", "sha256"])
    && isOutputFilePath(file.path) && Number.isSafeInteger(file.bytes) && file.bytes >= 0
    && typeof file.sha256 === "string" && /^sha256:[0-9a-f]{64}$/.test(file.sha256);
}

/** What is wrong with a parsed manifest's shape, or null: decided before any path in it reaches the filesystem. */
// governs: B-e4318adc
function manifestShapeProblem(manifest) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) return "it is not an object";
  if (stable(Object.keys(manifest).sort()) !== stable(MANIFEST_FIELDS)) return "its fields are not the ones this operation writes";
  if (manifest.protocol !== MANIFEST_PROTOCOL) return `its protocol is not ${MANIFEST_PROTOCOL}`;
  if (!["bound", "legacy"].includes(manifest.route)) return "its route is neither bound nor legacy";
  for (const field of ["approved_by", "attestation", "goal_id", "prepared_at", "run_dir", "start_event_id"]) {
    if (typeof manifest[field] !== "string" || !manifest[field].trim()) return `its ${field} is not a non-blank string`;
  }
  if (manifest.attestation !== attestationText(manifest.approved_by, manifest.start_event_id, manifest.run_dir)) return "its attestation is not the one its person gave";
  if (!isSortedPathList(manifest.directories, isOutputDirectoryPath)) return "its directories are not a sorted list of safe session-tree paths";
  if (!Array.isArray(manifest.files) || !manifest.files.every(isManifestFile)) return "its files are not entries of a safe path, a size and a digest";
  if (!isSortedPathList(manifest.files.map((file) => file.path), () => true)) return "its files are not sorted with each path once";
  return null;
}

/** The in-flight manifest, refused unless it is a regular file of the exact shape, binding exactly this goal, start and path. */
// governs: B-e4318adc
function readManifest(archive, goalId, startEventId, runDir) {
  requireDirectoriesBelow(archive.gitDir, archive.parts);
  if (!pathExists(archive.manifest)) return null;
  const bytes = readRegularFile(archive.manifest);
  let manifest;
  try { manifest = JSON.parse(bytes.toString("utf8")); }
  catch (error) { fail("run_recovery_conflict", `the archive manifest cannot be read: ${error.message}`, { manifest: archive.manifest }); }
  const problem = manifestShapeProblem(manifest);
  if (problem) fail("run_recovery_conflict", `the archive manifest is not one this operation wrote: ${problem}`, { manifest: archive.manifest });
  if (manifest.goal_id !== goalId || manifest.start_event_id !== startEventId || manifest.run_dir !== runDir) {
    fail("run_recovery_conflict", "an in-flight recovery manifest names a different run; rerun it with its own goal, start event and path", { manifest: archive.manifest, goal_id: manifest.goal_id, start_event_id: manifest.start_event_id, run_dir: manifest.run_dir });
  }
  return manifest;
}

/** The manifest on disk still says what this operation is acting on; anything else stops before the next step. */
// governs: B-e4318adc
function requireManifestUnchanged(candidate, manifest) {
  const current = readManifest(candidate.archive, candidate.goal_id, candidate.start_event_id, candidate.run_dir);
  if (current === null || stable(current) !== stable(manifest)) fail("run_recovery_conflict", "the archive manifest changed during this recovery; nothing further was done", { manifest: candidate.archive.manifest });
}

/** A finished run keeps its own output, including records from before run.finished named its start. */
// governs: B-e4318adc
function runFinished(events, start) {
  const finishes = events.filter((event) => event.type === "run.finished");
  if (finishes.some((event) => event.payload?.start_event_id === start.id)) return true;
  const startIndex = events.indexOf(start);
  const sameRun = (event) => event.payload?.role === start.payload?.role && event.payload?.node === start.payload?.node;
  for (const event of events.slice(startIndex + 1)) {
    if (event.type === "run.started" && sameRun(event)) return false;
    if (event.type === "run.finished" && !event.payload?.start_event_id && sameRun(event)) return true;
  }
  return false;
}

// governs: B-e4318adc
function outputDirectoryOf(path) {
  return typeof path === "string" && path.includes("/") ? path.split("\\").join("/").split("/").slice(0, -1).join("/") : null;
}

/** Run directories the log already gives to a known run, by the start event that owns each where it names one. */
// governs: B-e4318adc
function claimedDirectories(events) {
  const claimed = new Map();
  for (const event of events) {
    if (event.type === "run.output-bound" || event.type === "run.recovered") claimed.set(event.payload?.run_dir, event.payload?.start_event_id ?? null);
    if (event.type === "run.finished" && event.payload?.output) claimed.set(outputDirectoryOf(event.payload.output.stdout_path), event.payload?.start_event_id ?? null);
  }
  claimed.delete(undefined);
  claimed.delete(null);
  return claimed;
}

/** One legacy start and one directory, each the other's only candidate, or a refusal saying which part did not hold. */
// governs: B-e4318adc
function requireUniqueLegacyMatch({ workspace, events, start, runDir, parsed }) {
  const startMs = Date.parse(start.timestamp);
  const within = (dirMs, eventMs) => eventMs - dirMs >= 0 && eventMs - dirMs <= LEGACY_WINDOW_MS;
  if (parsed.role !== start.payload?.role) fail("run_recovery_no_match", `${runDir} was named for role ${parsed.role}, and ${start.id} started ${start.payload?.role}`, { run_dir: runDir, start_event_id: start.id });
  if (!within(parsed.ms, startMs)) fail("run_recovery_no_match", `${runDir} is not within ${LEGACY_WINDOW_MS / 1000} seconds before ${start.id}`, { run_dir: runDir, start_event_id: start.id, started_at: start.timestamp });
  const claimed = claimedDirectories(events);
  const bound = new Set(events.filter((event) => event.type === "run.output-bound").map((event) => event.payload?.start_event_id));
  const otherStarts = events.filter((event) => {
    if (event.type !== "run.started" || event.id === start.id || event.payload?.role !== start.payload?.role) return false;
    if (bound.has(event.id) || [...claimed.values()].includes(event.id)) return false;
    return within(parsed.ms, Date.parse(event.timestamp));
  });
  const root = join(workspace, ".gdd", "runs", start.goal_id);
  const otherDirectories = readdirSync(root).map((name) => `.gdd/runs/${start.goal_id}/${name}`).filter((candidate) => {
    if (candidate === runDir || claimed.has(candidate)) return false;
    const other = parseRunDirectory(candidate);
    return other !== null && other.role === parsed.role && within(other.ms, startMs);
  });
  if (otherStarts.length || otherDirectories.length) {
    fail("run_recovery_ambiguous", `${runDir} and ${start.id} do not match each other uniquely, so which worker wrote these files cannot be established`, { run_dir: runDir, start_event_id: start.id, other_starts: otherStarts.map((event) => event.id), other_directories: otherDirectories });
  }
}

/** A recorded recovery of this run, or a refusal when the record names another path. */
// governs: B-e4318adc
function recordedRecovery(events, startEventId, runDir) {
  const recovered = events.filter((event) => event.type === "run.recovered");
  const same = recovered.find((event) => event.payload?.start_event_id === startEventId);
  const other = recovered.find((event) => event.payload?.run_dir === runDir && event.payload?.start_event_id !== startEventId);
  if (other) fail("run_recovery_conflict", `${runDir} was already recovered for ${other.payload.start_event_id}`, { run_dir: runDir, start_event_id: other.payload.start_event_id });
  if (same && same.payload.run_dir !== runDir) fail("run_recovery_conflict", `${startEventId} was already recovered from ${same.payload.run_dir}`, { run_dir: same.payload.run_dir, start_event_id: startEventId });
  return same ?? null;
}

/** An unfinished admitted action that could own this run: resume its session, by name, before moving anything. */
// governs: B-e4318adc
function requireNoActiveOwner({ sessions, goalId, start, bound }) {
  const seconds = (text) => Math.floor(Date.parse(text) / 1000);
  for (const record of sessions) {
    const action = record.active_action;
    if (!action || action.goal_id !== goalId || action.command !== "run") continue;
    const owns = bound?.payload?.action_id ? action.id === bound.payload.action_id
      : action.role === start.payload?.role && action.subject === (start.payload?.node || goalId) && seconds(action.started_at) <= seconds(start.timestamp);
    if (owns) {
      fail("run_recovery_active_owner", `session ${record.id} still answers for this run's action; finish it, or have a person resume that session, before recovering`, { session_id: record.id, active_action: action, recovery: `gdd session resume --session ${record.id} --approved-by WHO` });
    }
  }
}

/** What the source directory holds, once its whole path and every entry has been checked. */
// governs: B-e4318adc
function inspectSourceOutput({ workspace, providers, runDir, goalId }) {
  const parts = runDir.split("/");
  if (!requireDirectoriesBelow(workspace, parts)) fail("run_recovery_missing_output", `${runDir} does not exist`, { run_dir: runDir, goal_id: goalId });
  requireUntracked(workspace, runDir);
  return snapshotOutput(workspace, parts, providers);
}

/** The input forms this operation accepts, before any file or record is read. */
// governs: B-e4318adc
function parseRecoveryInput({ goal, startEventId, runDir }) {
  if (!/^EVT-[0-9]+$/.test(startEventId)) fail("invalid_value", "--start-event requires an exact event id", { flag: "start-event", value: startEventId });
  const parsed = parseRunDirectory(runDir);
  if (!parsed) fail("run_recovery_invalid_path", `${runDir} is not a worker run directory: expected .gdd/runs/<goal>/<YYYYMMDDTHHMMSSZ>-<role>, with an optional numeric suffix from 2`, { run_dir: runDir });
  if (parsed.goalId !== goal.id) fail("run_recovery_foreign_path", `${runDir} belongs to another goal's run output, not ${goal.id}`, { run_dir: runDir, goal_id: goal.id });
  if (!["active", "blocked"].includes(goal.status)) fail("run_recovery_goal_status", `${goal.id} is ${goal.status}; only an active or blocked goal's worker output can be recovered`, { goal_id: goal.id, status: goal.status });
  return parsed;
}

/** The run.started this input names, refused when the log holds no such start. */
// governs: B-e4318adc
function startedRun(events, startEventId, goalId) {
  const start = events.find((event) => event.id === startEventId);
  if (!start || start.type !== "run.started") fail("run_recovery_unknown_start", `${startEventId} is not a run.started event of ${goalId}`, { start_event_id: startEventId, goal_id: goalId });
  return start;
}

/** A start bound to its own directory answers for that directory and no other; a live owner refuses. */
// governs: B-e4318adc
function bindingFor({ events, start, runDir, isAlive }) {
  const bindings = events.filter((event) => event.type === "run.output-bound");
  const bound = bindings.find((event) => event.payload?.start_event_id === start.id) ?? null;
  const elsewhere = bindings.find((event) => event.payload?.run_dir === runDir && event.payload?.start_event_id !== start.id);
  if (elsewhere) fail("run_recovery_foreign_output", `${runDir} is bound to ${elsewhere.payload.start_event_id}, not ${start.id}`, { run_dir: runDir, start_event_id: elsewhere.payload.start_event_id });
  if (bound && bound.payload.run_dir !== runDir) fail("run_recovery_foreign_output", `${start.id} is bound to ${bound.payload.run_dir}, not ${runDir}`, { run_dir: bound.payload.run_dir, start_event_id: start.id });
  if (bound && Number.isSafeInteger(bound.payload.owner_pid) && isAlive(bound.payload.owner_pid)) {
    fail("run_recovery_live_worker", `the controller process ${bound.payload.owner_pid} that launched this run is still alive`, { owner_pid: bound.payload.owner_pid, start_event_id: start.id });
  }
  return bound;
}

// governs: B-e4318adc
function attestationText(person, startEventId, runDir) {
  return `${person} attests that the run started by ${startEventId} in ${runDir} was interrupted and that all of its worker processes are stopped.`;
}

/**
 * Everything this run's recovery depends on, read only: where the recovery has reached
 * (`ready`, `prepared`, `moved` or `recorded`) or a refusal naming the fact that did not hold.
 */
// governs: B-e4318adc
export function inspectRunRecovery({ workspace, goal, events, startEventId, runDir, sessions, isAlive = processAlive }) {
  const parsed = parseRecoveryInput({ goal, startEventId, runDir });
  const start = startedRun(events, startEventId, goal.id);
  const common = { goal_id: goal.id, start_event_id: start.id, run_dir: runDir, role: start.payload?.role ?? null, node: start.payload?.node ?? null, round: start.payload?.round ?? null };
  const archive = archivePaths(workspace, goal.id, start.id);
  const recorded = recordedRecovery(events, start.id, runDir);
  requireDirectoriesBelow(workspace, runDir.split("/"));
  const source = join(workspace, ...runDir.split("/"));
  if (recorded) {
    if (pathExists(source)) fail("run_recovery_conflict", `${runDir} exists again after its recovery was recorded`, { run_dir: runDir, start_event_id: start.id });
    return { ...common, state: "recorded", route: recorded.payload.route, archive, recorded };
  }
  if (runFinished(events, start)) fail("run_recovery_finished", `${start.id} has a run.finished record; its output is not interrupted`, { start_event_id: start.id });
  if (events.some((event) => event.type === "run.finished" && outputDirectoryOf(event.payload?.output?.stdout_path) === runDir)) {
    fail("run_recovery_finished", `${runDir} is the recorded output of a finished run`, { run_dir: runDir });
  }
  const bound = bindingFor({ events, start, runDir, isAlive });
  requireNoActiveOwner({ sessions, goalId: goal.id, start, bound });
  const route = bound ? "bound" : "legacy";
  const providers = recordedProviders(events, start);
  const manifest = readManifest(archive, goal.id, start.id, runDir);
  if (manifest && manifest.route !== route) fail("run_recovery_conflict", `the archive manifest says this run matched by ${manifest.route}, and the goal's log says ${route}`, { manifest: archive.manifest });
  const outputPresent = pathExists(archive.output);
  const sourcePresent = pathExists(source);
  if (manifest && outputPresent && !sourcePresent) {
    requireMovedPathUntracked({ workspace, runDir, archive });
    requireArchiveMatches({ archive, providers, manifest });
    return { ...common, state: "moved", route, archive, manifest, providers, files: manifest.files };
  }
  if (!manifest && outputPresent) fail("run_recovery_conflict", `an archive already exists at ${archive.output} with no manifest; it was not left by this operation`, { archive: archive.output });
  if (manifest && outputPresent) fail("run_recovery_conflict", `${runDir} and its archive both exist; compare them before deciding which to keep`, { run_dir: runDir, archive: archive.output });
  if (route === "legacy") {
    if (!sourcePresent) fail("run_recovery_missing_output", `${runDir} does not exist`, { run_dir: runDir, goal_id: goal.id });
    requireUniqueLegacyMatch({ workspace, events, start, runDir, parsed });
  }
  const output = inspectSourceOutput({ workspace, providers, runDir, goalId: goal.id });
  if (manifest && !sameTree(manifest, output)) {
    fail("run_recovery_changed", `${runDir} changed after this recovery was prepared; nothing moved. Check that its workers are stopped, then remove ${archive.manifest} and preview again`, { run_dir: runDir, manifest: archive.manifest });
  }
  return { ...common, state: manifest ? "prepared" : "ready", route, archive, manifest, providers, directories: output.directories, files: output.files, owner_pid: bound?.payload?.owner_pid ?? null };
}

/** The archive holds exactly what its manifest bound, or nothing may be recorded for it. */
// governs: B-e4318adc
function requireArchiveMatches({ archive, providers, manifest }) {
  const difference = treeDifference(archive.gitDir, [...archive.parts, "output"], providers, manifest);
  if (difference) fail("run_recovery_changed", `the archived output at ${archive.output} no longer matches its manifest (${difference.reason}); nothing was recorded`, { archive: archive.output, cause: difference.cause });
}

/**
 * Survives power loss: complete bytes reach the name, or the name does not appear.
 * The temporary name is unguessable and created exclusively, so nothing standing
 * beside the manifest, a link included, is ever written through.
 */
// governs: B-e4318adc
function writeDurably(path, text) {
  const temp = `${path}.${process.pid}-${randomBytes(8).toString("hex")}.tmp`;
  try {
    const fd = openSync(temp, "wx", 0o600);
    try { writeFileSync(fd, text); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  syncDirectory(dirname(path));
}

/** A rename is durable once its directory is; Windows cannot open one, so its rename stands alone. */
// governs: B-e4318adc, B-e66944f0
export function syncDirectory(dir, options = {}) {
  const adapter = resolveAdapterOption(options);
  if (!adapter.supportsDirectorySync) return;
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

/** Nothing moved, so nothing stays in flight. */
// governs: B-e4318adc
function abandonPrepared(archive) {
  rmSync(archive.manifest, { force: true });
}

/** Moves a directory, retrying brief Windows EPERM/EBUSY lock releases after worker termination. */
// governs: B-e4318adc, B-09631020, B-e66944f0
export function renameDirSync(rename, source, destination, options = {}) {
  const adapter = resolveAdapterOption(options);
  if ((rename !== renameSync && !options.retryCustomRename) || !adapter.retriesDirRenameLocks) {
    rename(source, destination);
    return;
  }
  const waitLock = new Int32Array(new SharedArrayBuffer(4));
  const delays = [25, 50, 100, 200, 400];
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(source, destination);
      return;
    } catch (error) {
      if ((error.code !== "EPERM" && error.code !== "EBUSY") || attempt >= delays.length) throw error;
      Atomics.wait(waitLock, 0, 0, delays[attempt]);
    }
  }
}

/** Moves the run directory in one step on one filesystem, or leaves the source where it was. */
// governs: B-e4318adc, B-e66944f0
function moveIntoArchive({ source, candidate, rename, adapter }) {
  try { renameDirSync(rename, source, candidate.archive.output, { adapter }); }
  catch (error) {
    abandonPrepared(candidate.archive);
    if (error.code === "EXDEV") fail("run_recovery_cross_device", `${candidate.run_dir} and this checkout's git directory are on different filesystems; nothing moved`, { run_dir: candidate.run_dir, archive: candidate.archive.dir });
    fail("run_recovery_move_failed", `could not move ${candidate.run_dir}: ${error.message}; nothing moved`, { run_dir: candidate.run_dir, archive: candidate.archive.dir });
  }
  syncDirectory(candidate.archive.dir, { adapter });
  syncDirectory(dirname(source), { adapter });
}

/** Writes the manifest first, so a crash at any later step can be reconciled by rerunning this command. */
// governs: B-e4318adc
function prepareManifest({ candidate, approvedBy, now, attestation }) {
  makeDirectoriesBelow(candidate.archive.gitDir, candidate.archive.parts);
  if (pathExists(candidate.archive.manifest)) fail("run_recovery_conflict", "an archive manifest appeared while this recovery was starting", { manifest: candidate.archive.manifest });
  const manifest = {
    protocol: MANIFEST_PROTOCOL, goal_id: candidate.goal_id, start_event_id: candidate.start_event_id, run_dir: candidate.run_dir,
    route: candidate.route, approved_by: approvedBy, attestation, prepared_at: now, directories: candidate.directories, files: candidate.files,
  };
  writeDurably(candidate.archive.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** What stops the output going back to its path, or null: a link above it, or something now standing there. */
// governs: B-e4318adc
function restoreObstacle(workspace, parts) {
  try {
    if (requireDirectoriesBelow(workspace, parts.slice(0, -1)) === null) return "its parent directory is gone";
    return pathExists(join(workspace, ...parts)) ? "something new stands at its path" : null;
  } catch (error) { return error.message; }
}

/** Puts changed output back, or keeps it and its manifest together and says where: the logs are never dropped. */
// governs: B-e4318adc, B-e66944f0
function restoreSource({ workspace, candidate, rename, difference, adapter }) {
  const parts = candidate.run_dir.split("/");
  const source = join(workspace, ...parts);
  let obstacle = restoreObstacle(workspace, parts);
  if (!obstacle) {
    try { renameDirSync(rename, candidate.archive.output, source, { adapter }); }
    catch (error) { obstacle = error.message; }
  }
  if (obstacle) {
    fail("run_recovery_move_failed", `${candidate.run_dir} changed as it moved (${difference.reason}) and could not go back (${obstacle}); it stays at ${candidate.archive.output} with its manifest, and nothing was recorded`, { run_dir: candidate.run_dir, archive: candidate.archive.output, manifest: candidate.archive.manifest, cause: difference.cause });
  }
  syncDirectory(dirname(source), { adapter });
  abandonPrepared(candidate.archive);
}

/** Nothing may reach the archive unless it is exactly the tree the manifest bound, and a mismatch goes back where it came from. */
// governs: B-e4318adc, B-e66944f0
function moveVerified({ workspace, candidate, manifest, rename, adapter }) {
  const parts = candidate.run_dir.split("/");
  requireManifestUnchanged(candidate, manifest);
  const before = treeDifference(workspace, parts, candidate.providers, manifest);
  if (before) {
    abandonPrepared(candidate.archive);
    fail("run_recovery_changed", `${candidate.run_dir} changed while recovery was being prepared (${before.reason}); nothing moved`, { run_dir: candidate.run_dir, cause: before.cause });
  }
  if (holdsTrackedOutput(workspace, candidate.run_dir)) {
    abandonPrepared(candidate.archive);
    refuseTrackedOutput(candidate.run_dir);
  }
  if (pathExists(candidate.archive.output)) fail("run_recovery_conflict", `an archive appeared at ${candidate.archive.output} while this recovery was starting; nothing moved`, { archive: candidate.archive.output });
  moveIntoArchive({ source: join(workspace, ...parts), candidate, rename, adapter });
  const after = treeDifference(candidate.archive.gitDir, [...candidate.archive.parts, "output"], candidate.providers, manifest);
  if (after) {
    restoreSource({ workspace, candidate, rename, difference: after, adapter });
    fail("run_recovery_changed", `${candidate.run_dir} changed as it moved (${after.reason}); it was put back, and nothing was recorded`, { run_dir: candidate.run_dir, cause: after.cause });
  }
  if (holdsTrackedOutput(workspace, candidate.run_dir)) {
    restoreSource({ workspace, candidate, rename, difference: { reason: "Git began tracking its files", cause: "run_recovery_tracked_output" }, adapter });
    refuseTrackedOutput(candidate.run_dir);
  }
}

/** The recorded payload: an interruption linked to its archive, never a finish, a seal or a credit. */
// governs: B-e4318adc
function recoveryPayload({ candidate, manifest, approvedBy }) {
  return {
    role: candidate.role, node: candidate.node, round: candidate.round, start_event_id: candidate.start_event_id, run_dir: candidate.run_dir,
    disposition: "interrupted", route: manifest.route, approved_by: approvedBy, attestation: manifest.attestation,
    archive: { manifest: candidate.archive.manifest_ref, manifest_sha256: contentDigest(readRegularFile(candidate.archive.manifest)), files: manifest.files.length, bytes: manifest.files.reduce((total, file) => total + file.bytes, 0) },
  };
}

/**
 * Advances a recovery from wherever `candidate.state` says it reached to one
 * recorded interruption. `commit` appends the goal event; `rename` and
 * `onPrepared` exist so a test can interrupt the steps between them.
 */
// governs: B-e4318adc, B-e66944f0
export function applyRunRecovery({ workspace, candidate, approvedBy, now, commit, rename = renameSync, onPrepared = () => {}, ...rest }) {
  const adapter = resolveAdapterOption(rest);
  if (candidate.state === "recorded") return { replayed: true, event: candidate.recorded };
  let { manifest } = candidate;
  if (candidate.state === "ready") manifest = prepareManifest({ candidate, approvedBy, now, attestation: attestationText(approvedBy, candidate.start_event_id, candidate.run_dir) });
  if (candidate.state === "moved") {
    requireMovedPathUntracked({ workspace, runDir: candidate.run_dir, archive: candidate.archive });
    requireArchiveMatches({ archive: candidate.archive, providers: candidate.providers, manifest });
  } else {
    onPrepared();
    moveVerified({ workspace, candidate, manifest, rename, adapter });
  }
  requireManifestUnchanged(candidate, manifest);
  return { replayed: false, event: commit(recoveryPayload({ candidate, manifest, approvedBy })) };
}

/** What a person sees: the match, what still needs their word, and what recovery does not do. */
// governs: B-e4318adc
export function recoveryReport({ candidate, applied, replayed = false, approvedBy = null, dryRun = false }) {
  const archivePresent = pathExists(candidate.archive.manifest);
  const attestation = candidate.state === "recorded" ? candidate.recorded.payload.attestation : attestationText(approvedBy ?? "<person>", candidate.start_event_id, candidate.run_dir);
  const report = {
    ok: true, command: "run recover", goal_id: candidate.goal_id, start_event_id: candidate.start_event_id, run_dir: candidate.run_dir,
    role: candidate.role, node: candidate.node, route: candidate.route, state: candidate.state, disposition: "interrupted",
    applied, replayed, ...(dryRun ? { dry_run: true } : {}),
    files: candidate.files ?? [], archive_path: candidate.archive.output, manifest_path: candidate.archive.manifest, archive_present: dryRun ? candidate.state !== "ready" : archivePresent,
    attestation, fresh_verification_required: true,
  };
  const lines = dryRun ? [
    `Can recover ${candidate.run_dir}, started by ${candidate.start_event_id}, as an interrupted ${candidate.role} run (${candidate.route} match; recovery has reached: ${candidate.state}).`,
    `Needs a person's confirmation: ${attestation}`,
    `Would archive ${report.files.length} file(s) to ${candidate.archive.output}. Nothing was written.`,
  ] : [
    `${replayed ? "Already recovered" : "Recovered"}: ${candidate.run_dir}, started by ${candidate.start_event_id}, recorded as interrupted.`,
    archivePresent ? `The logs are at ${candidate.archive.output}, with their digests in ${candidate.archive.manifest}.` : `This checkout does not hold the archive; it stays in the git directory of the checkout that recovered it.`,
    "No test or certification was credited. Run fresh verification; any other interrupted run or changed file still keeps the checkout dirty.",
  ];
  return { ...report, render: `${lines.join("\n")}\n` };
}

/**
 * The run a proposal would name as its producer: never one that finished or
 * was recorded as interrupted. A proposal is only a worker's, so `roles`
 * defaults to the worker roles; a finding is a reviewer's too, and passes
 * null for a run of any role.
 */
// governs: B-e4318adc, B-3d106709
export function currentWorkerStart(events, roles = ["coder", "planner", "tasker"]) {
  return events.findLast((event) => event.type === "run.started" && (!roles || roles.includes(event.payload.role))
    && !events.some((later) => later.type === "run.finished" && later.id > event.id && later.payload.role === event.payload.role && later.payload.node === event.payload.node)
    && !events.some((later) => later.type === "run.recovered" && later.payload.start_event_id === event.id));
}
