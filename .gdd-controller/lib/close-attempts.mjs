// Process designer: Rodney Willis
// The small record every `goal close` attempt that resolves a goal leaves behind.
// Controller-owned, committed with the branch, and kept outside .gdd/goals and
// every fingerprint, so writing one never changes what a close decides.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writeTextAtomic } from "./core.mjs";
import { UNDISPOSED_REASONS } from "./audit.mjs";
import { compareTimestamps, readTimestamp } from "./timestamp.mjs";

// governs: B-e9e32c71, B-db758490
export const CLOSE_ATTEMPT_SCHEMA = "1.0";

// governs: B-e9e32c71, B-db758490
export const closeAttemptsRoot = (workspace) => join(workspace, ".gdd/close-attempts");

/** `20261022T153012345Z-3fa9c2d1`: the instant to the millisecond, then eight random hex characters. */
// governs: B-698666a1, B-e9e32c71
export function closeAttemptId(at, random = () => randomBytes(4).toString("hex")) {
  const stamp = new Date(at).toISOString().replace(/[-:.]/g, "");
  return `${stamp}-${random()}`;
}

/** True for exactly the file name `writeCloseAttempt` gives a record, and nothing else. */
// governs: B-698666a1, B-e9e32c71, B-db758490
export const isCloseAttemptFileName = (name) => /^\d{8}T\d{9}Z-[0-9a-f]{8}\.json$/.test(name);

/**
 * The undisposed behaviors of a `behavior_overlap_unaddressed` refusal as
 * `{ behavior_id: reason }`. An entry of a shape the refusal does not
 * produce, or a reason outside the seven, is left out rather than guessed at.
 */
// governs: B-698666a1, B-e9e32c71
function undisposedMap(unaddressed) {
  const map = {};
  for (const entry of Array.isArray(unaddressed) ? unaddressed : []) {
    if (entry && typeof entry === "object" && typeof entry.behavior_id === "string" && UNDISPOSED_REASONS.includes(entry.reason)) {
      map[entry.behavior_id] = entry.reason;
    }
  }
  return map;
}

/**
 * The refusal's `unaddressed` entries as the record keeps them: each one the
 * refusal gave, with its head, digests, subject and pulled_by, less the
 * statement prose. Only entries `undisposedMap` keeps are kept.
 */
// governs: B-e9e32c71
function unaddressedEntries(unaddressed) {
  return (Array.isArray(unaddressed) ? unaddressed : [])
    .filter((entry) => entry && typeof entry === "object" && typeof entry.behavior_id === "string" && UNDISPOSED_REASONS.includes(entry.reason))
    .map(({ statement, ...entry }) => entry);
}

// governs: B-698666a1, B-e9e32c71
const count =(value) => (Number.isInteger(value) && value >= 0 ? value : null);

/** The phases of a close, in the order a close passes through them. */
// governs: B-39c78501
export const CLOSE_PHASES = Object.freeze(["resolve", "targeted_run", "catalog", "overlap", "delta", "divergence", "commit"]);

/**
 * Times the phases of one close. `enter(name)` ends the phase in progress and
 * starts `name`; `finish()` ends the last and returns `{ phases_ms, cpu_us }`,
 * wall milliseconds and user plus system CPU microseconds for each phase in
 * `CLOSE_PHASES`, null for a phase the close never reached. A phase entered
 * twice adds to its total. `wall` and `cpu` are injectable for tests.
 */
// governs: B-39c78501
export function closePhaseTimer({ wall = () => performance.now(), cpu = () => process.cpuUsage() } = {}) {
  const phasesMs = Object.fromEntries(CLOSE_PHASES.map((name) => [name, null]));
  const cpuUs = Object.fromEntries(CLOSE_PHASES.map((name) => [name, null]));
  let current = null;
  const stop = () => {
    if (!current) return;
    const { user, system } = cpu();
    phasesMs[current.name] = (phasesMs[current.name] ?? 0) + (wall() - current.wall);
    cpuUs[current.name] = (cpuUs[current.name] ?? 0) + (user - current.cpu.user) + (system - current.cpu.system);
    current = null;
  };
  return {
    enter(name) {
      if (!CLOSE_PHASES.includes(name)) throw new Error(`unknown close phase: ${name}`);
      stop();
      current = { name, wall: wall(), cpu: cpu() };
    },
    finish() {
      stop();
      return { phases_ms: { ...phasesMs }, cpu_us: { ...cpuUs } };
    },
  };
}

/**
 * One attempt as a record. Ids, counts and codes, and a refused overlap's
 * entries less their statements: no statement prose or command output.
 *
 *   refusal      the `ControllerError` the close ended in, or null on a permit.
 *   tree         `{ head_commit, dirty }` read when the attempt began, or null.
 *   overlap      the candidate behavior ids the overlap check weighed, or null
 *                when the attempt ended before it was reached.
 *   unverifiedWaivers  the `--unaffected` behavior ids no controller-run test
 *                result at HEAD passed, or null when the attempt ended before
 *                the overlap check read them.
 *   run          the attributes of the goal's newest controller test run, or null.
 *   registry     the goal's test registry counts and digest, or null when it
 *                has no readable registry. Counts only: never its entries.
 *   exitOnlyCredit  the behavior ids credited by an exit code alone, or null
 *                when the attempt ended before the overlap check read them.
 *   reachedOnlyCredit  the waived behavior ids a written reason credited on its
 *                own, because the change rewrote no declaration the behavior
 *                anchors, or null when the attempt ended before the overlap
 *                check read them.
 *   controllerUnaffected  the behavior ids the controller recorded as unaffected
 *                itself, because every declaration each anchors in the changed
 *                files is byte-identical to the base, or null when the attempt
 *                ended before the overlap check read them.
 *   statementReads  one row per behavior whose statement a judgement read,
 *                each kept as its behavior id, the declarations the judgement
 *                was written against and the judgement itself -- never the
 *                behavior's own statement -- or null when the attempt ended
 *                before the statement reading was reached.
 *   phases       what `closePhaseTimer().finish()` returned, or null. Wall
 *                time is kept to the microsecond, CPU time as whole
 *                microseconds; a phase never reached, or a value that is not a
 *                finite non-negative number, is null.
 */
// governs: B-698666a1, B-e9e32c71, B-39c78501
// governs: B-b7d67e23, B-59b7515c
export function buildCloseAttempt({ id, at, operationId, goalId, dryRun, tree, activeBehaviors, overlap, unverifiedWaivers = null, exitOnlyCredit = null, reachedOnlyCredit = null, controllerUnaffected = null, statementReads = null, refusal, run, registry = null, phases = null }) {
  const attributes = run && typeof run === "object" ? run : {};
  const ids = (list) => [...new Set(list.filter((item) => typeof item === "string"))].sort();
  const overlapIds = Array.isArray(overlap) ? ids(overlap) : [];
  const timed = (values, round) => Object.fromEntries(Object.entries(phaseTimes(values) ?? phaseTimes({}))
    .map(([name, value]) => [name, value === null ? null : round(value)]));
  return {
    schema_version: CLOSE_ATTEMPT_SCHEMA,
    attempt_id: id,
    operation_id: operationId,
    goal_id: goalId,
    at,
    source: "cli",
    dry_run: dryRun === true,
    head_commit: typeof tree?.head_commit === "string" ? tree.head_commit : null,
    dirty: typeof tree?.dirty === "boolean" ? tree.dirty : null,
    active_behaviors: count(activeBehaviors),
    overlap_size: Array.isArray(overlap) ? overlapIds.length : null,
    overlap_ids: overlapIds,
    outcome: refusal ? "refused" : "permitted",
    code: refusal ? String(refusal.code) : null,
    undisposed: refusal?.code === "behavior_overlap_unaddressed" ? undisposedMap(refusal.details?.unaddressed) : {},
    unaddressed: refusal?.code === "behavior_overlap_unaddressed" ? unaddressedEntries(refusal.details?.unaddressed) : [],
    unverified_waivers: Array.isArray(unverifiedWaivers) ? ids(unverifiedWaivers) : null,
    exit_only_credit: Array.isArray(exitOnlyCredit) ? ids(exitOnlyCredit) : null,
    reached_only_credit: Array.isArray(reachedOnlyCredit) ? ids(reachedOnlyCredit) : null,
    controller_unaffected: Array.isArray(controllerUnaffected) ? ids(controllerUnaffected) : null,
    statement_reads: Array.isArray(statementReads)
      ? statementReads.map(({ behavior_id, declarations, judgement }) => ({ behavior_id, declarations, judgement }))
      : null,
    test_run_id: typeof attributes.run_id === "string" ? attributes.run_id : null,
    selected_tests: count(attributes.selected_tests),
    total_tests: count(attributes.total_tests),
    total_from_run: typeof attributes.total_from_run === "string" ? attributes.total_from_run : null,
    registry_revision: count(registry?.revision),
    registry_digest: typeof registry?.digest === "string" ? registry.digest : null,
    registry_entries: count(registry?.entries),
    registry_pass: count(registry?.pass),
    registry_exit_only: count(registry?.exit_only),
    phases_ms: timed(phases?.phases_ms, (value) => Math.round(value * 1000) / 1000),
    cpu_us: timed(phases?.cpu_us, Math.round),
  };
}

/**
 * Writes the record as one compact line, beside the others and named by its
 * own id, so two branches never write the same path. Returns the path relative
 * to the workspace.
 */
// governs: B-698666a1, B-e9e32c71
export function writeCloseAttempt(workspace, record) {
  const relativePath = `.gdd/close-attempts/${record.attempt_id}.json`;
  writeTextAtomic(join(closeAttemptsRoot(workspace), `${record.attempt_id}.json`), `${JSON.stringify(record)}\n`);
  return relativePath;
}

/** Keys a record must carry, and the type of each, to be listed rather than reported unreadable. */
// governs: B-db758490
const REQUIRED_KEYS = {
  attempt_id: "string",
  goal_id: "string",
  at: "string",
  outcome: "string",
  dry_run: "boolean",
  overlap_ids: "object",
  undisposed: "object",
};

/** True when `record` is a close-attempt record of the schema this controller reads. */
// governs: B-698666a1, B-db758490
function isCloseAttemptRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  if (record.schema_version !== CLOSE_ATTEMPT_SCHEMA) return false;
  if (!Object.entries(REQUIRED_KEYS).every(([key, type]) => typeof record[key] === type && record[key] !== null)) return false;
  if (!Array.isArray(record.overlap_ids) || Array.isArray(record.undisposed)) return false;
  return (record.outcome === "permitted" || record.outcome === "refused") && readTimestamp(record.at) !== null;
}

/**
 * Every record under `.gdd/close-attempts/`, oldest first, optionally only
 * those for `goalId` and at or after `sinceMs`. A file whose name is not a
 * record's, that is not JSON, or that is outside the record's form is
 * reported under `unreadable` with the reason; the rest still list.
 */
// governs: B-698666a1, B-db758490
export function readCloseAttempts(workspace, { goalId = null, sinceMs = null } = {}) {
  const root = closeAttemptsRoot(workspace);
  const names = existsSync(root) ? readdirSync(root).sort() : [];
  const records = [];
  const unreadable = [];
  for (const name of names) {
    const path = `.gdd/close-attempts/${name}`;
    if (!isCloseAttemptFileName(name)) {
      unreadable.push({ path, reason: "the file name is not a close-attempt record's" });
      continue;
    }
    let record;
    try {
      record = JSON.parse(readFileSync(join(root, name), "utf8"));
    } catch (error) {
      unreadable.push({ path, reason: `not valid JSON: ${error.message}` });
      continue;
    }
    if (!isCloseAttemptRecord(record) || `${record.attempt_id}.json` !== name) {
      unreadable.push({ path, reason: "outside the close-attempt record form" });
      continue;
    }
    if (goalId !== null && record.goal_id !== goalId) continue;
    if (sinceMs !== null && readTimestamp(record.at) < sinceMs) continue;
    records.push(record);
  }
  records.sort((a, b) => compareTimestamps(a.at, b.at) || a.attempt_id.localeCompare(b.attempt_id));
  return { records, unreadable };
}

/**
 * A record's phase times as the row shows them: each named phase's number,
 * or null for one missing or not a finite non-negative number. A value that
 * is not an object of times is null as a whole.
 */
// governs: B-39c78501
function phaseTimes(values) {
  if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  return Object.fromEntries(CLOSE_PHASES.map((name) => {
    const value = values[name];
    return [name, typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null];
  }));
}

/**
 * One record as the row `close-attempts` prints: the outcome, the refusal
 * code, the checkout it ran against, the overlap size, each undisposed
 * behavior with its reason, the test-run counts the record copied, and the
 * phase times (null on a record written before phases were timed).
 */
// governs: B-698666a1, B-db758490, B-39c78501
// governs: B-59b7515c
export function closeAttemptRow(record) {
  return {
    attempt_id: record.attempt_id,
    goal_id: record.goal_id,
    at: record.at,
    source: record.source ?? null,
    dry_run: record.dry_run,
    outcome: record.outcome,
    code: record.code ?? null,
    head_commit: record.head_commit ?? null,
    dirty: record.dirty ?? null,
    overlap_size: record.overlap_size ?? null,
    undisposed: record.undisposed,
    test_run_id: record.test_run_id ?? null,
    selected_tests: record.selected_tests ?? null,
    total_tests: record.total_tests ?? null,
    total_from_run: record.total_from_run ?? null,
    registry_revision: record.registry_revision ?? null,
    registry_digest: record.registry_digest ?? null,
    registry_entries: record.registry_entries ?? null,
    registry_pass: record.registry_pass ?? null,
    registry_exit_only: record.registry_exit_only ?? null,
    phases_ms: phaseTimes(record.phases_ms),
    cpu_us: phaseTimes(record.cpu_us),
  };
}
