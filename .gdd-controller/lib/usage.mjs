// Process designer: Rodney Willis
// The usage ledger: one content-addressed JSON file per usage record under
// .gdd/usage/<subject-kind>/<subject-slug>/, and the price table at
// .gdd/prices.json. Counts are stored as given; no dollar figure, no prompt
// or response text and no path is ever written here.
// governs: none
import { sessionReplay, readSession } from "./sessions.mjs";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fail, fingerprint, readJson, writeJsonAtomic } from "./core.mjs";
import { PROVIDERS, REASONING_LEVELS, ROLES } from "./models.mjs";
import { validateAgainst } from "./schema.mjs";
import { readTimestamp } from "./cost.mjs";
import { compareInstants, compareTimestamps } from "./timestamp.mjs";

// governs: B-65f59e2d
export const TOKEN_TYPES = ["input", "cache_read", "cache_write_5m", "cache_write_1h", "cache_write", "output", "reasoning"];
// `coordinator` is a usage role only: .gdd/models.json keeps its five roles.
// governs: B-65f59e2d
export const USAGE_ROLES = [...ROLES, "coordinator"];
// governs: none
export const USAGE_SCHEMA = "usage.schema.json";
// governs: none
export const PRICES_SCHEMA = "prices.schema.json";
// governs: none
export const usageRoot = (workspace) => join(workspace, ".gdd/usage");
// governs: none
export const pricesPath = (workspace) => join(workspace, ".gdd/prices.json");

/** A count as typed on the command line: digits only, as a safe integer. */
// governs: B-65f59e2d
function parseCount(text, label) {
  const value = String(text);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    fail("invalid_value", `${label} must be a non-negative integer: ${value}`, { value });
  }
  return Number(value);
}

/**
 * The `--tokens` values: each `<type>=<count>`, type in the canonical set and
 * count a non-negative integer; a type given twice is refused rather than
 * summed or overwritten. Returns `{ tokens, as_reported }`.
 */
// governs: B-65f59e2d
export function parseTokenValues(values) {
  const tokens = {};
  for (const raw of values) {
    const value = String(raw);
    const match = /^([a-z0-9_]+)=(.*)$/.exec(value);
    if (!match || !TOKEN_TYPES.includes(match[1])) {
      fail("invalid_value", `--tokens must be '<type>=<count>' with type one of ${TOKEN_TYPES.join(", ")}: ${value}`, { value, types: TOKEN_TYPES });
    }
    if (match[1] in tokens) fail("invalid_value", `--tokens gives ${match[1]} twice: ${value}`, { value });
    tokens[match[1]] = parseCount(match[2], `--tokens ${match[1]}`);
  }
  return tokens;
}

/** An optional count flag (`--turns`, `--tool-uses`, `--round`), or undefined when absent. */
// governs: B-65f59e2d
export function parseOptionalCount(value, flag) {
  if (value === null || value === undefined) return undefined;
  if (value === true) fail("missing_argument", `--${flag} needs a value`, { flag });
  return parseCount(value, `--${flag}`);
}

/** One of a closed set, else `invalid_value` naming the value. */
// governs: B-65f59e2d
export function closedValue(value, allowed, flag) {
  if (!allowed.includes(value)) fail("invalid_value", `--${flag} must be one of ${allowed.join(", ")}: ${value}`, { value, allowed });
  return value;
}

/** An RFC 3339 date-time with a zone, else `invalid_value` naming the value. */
// governs: B-65f59e2d
export function parseInstant(value, flag) {
  const ms = readTimestamp(value);
  if (ms === null) fail("invalid_value", `--${flag} must be an ISO-8601 date-time with a zone: ${value}`, { value });
  return ms;
}

/** The fields a record's name is the hash of: everything but who wrote it and when. */
// governs: B-65f59e2d
export function usageRecordName(record) {
  const { recorded_by: _by, recorded_at: _at, ...content } = record;
  return fingerprint(content);
}

// governs: B-65f59e2d
export function usageRecordPath(workspace, record) {
  return join(usageRoot(workspace), record.subject.kind, record.subject.id, `${usageRecordName(record)}.json`);
}

/**
 * Writes `record` under its content hash unless a file of that name exists.
 * Returns `{ path, written }`. A record outside the schema is refused before
 * anything is written.
 */
// governs: B-65f59e2d
export function writeUsageRecord(processRoot, workspace, record, { dryRun = false } = {}) {
  const errors = validateAgainst(processRoot, USAGE_SCHEMA, record, "usage");
  if (errors.length) fail("schema_violation", `usage record violates ${USAGE_SCHEMA}: ${errors.join("; ")}`, { errors });
  const path = usageRecordPath(workspace, record);
  if (existsSync(path)) return { path, written: false, present: true };
  if (!dryRun) { writeJsonAtomic(path, record); loaded.delete(workspace); }
  return { path, written: !dryRun, present: false };
}

// The ledger as one command read it, by workspace; a write clears it.
// governs: none
const loaded = new Map();

/**
 * Every usage record for the subjects `wanted` names (`[{ kind, id }]`), or
 * all of them when `wanted` is null, after superseded reads are set aside.
 * A file that does not parse, does not match the schema, or sits under a
 * directory other than its own subject is named in `unreadable` and
 * contributes nothing.
 */
// governs: B-65f59e2d
export function readUsageRecords(processRoot, workspace, wanted = null) {
  if (!loaded.has(workspace)) loaded.set(workspace, loadLedger(processRoot, workspace));
  const all = loaded.get(workspace);
  if (!all.ledger) return { records: [], unreadable: [], ledger: false };
  const want = wanted ? new Set(wanted.map((subject) => `${subject.kind}:${subject.id}`)) : null;
  const pick = (record) => !want || want.has(`${record.subject.kind}:${record.subject.id}`);
  const wantedSource = (source) => !want || want.has(source.split("/").slice(2, 4).join(":"));
  return { records: all.records.filter(pick), superseded: all.superseded, unreadable: all.unreadable.filter((entry) => wantedSource(entry.source)), ledger: true };
}

/** Every readable record in the ledger, the current ones kept, and every unreadable file named. */
// governs: B-65f59e2d
function loadLedger(processRoot, workspace) {
  const records = [];
  const unreadable = [];
  const root = usageRoot(workspace);
  if (!existsSync(root)) return { records, unreadable, ledger: false, all: [] };
  const dirs = [];
  // Every subject is read, whatever is wanted: a worker's reads can span
  // subjects, and which one counts is judged over all of them.
  {
    for (const kind of readdirSync(root)) {
      if (!["goal", "plan", "idea", "overhead", "unattributed"].includes(kind) || !isDirectory(join(root, kind))) continue;
      for (const id of readdirSync(join(root, kind))) dirs.push([kind, id]);
    }
  }
  for (const [kind, id] of dirs) {
    const dir = join(root, kind, id);
    if (!existsSync(dir)) continue;
    // A stray file where a subject's directory belongs (a .DS_Store) is named, not read.
    if (!isDirectory(dir)) { unreadable.push({ source: `.gdd/usage/${kind}/${id}`, reason: "not a subject directory" }); continue; }
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
      const source = `.gdd/usage/${kind}/${id}/${name}`;
      let record;
      try { record = readJson(join(dir, name)); } catch (error) { unreadable.push({ source, reason: error.message }); continue; }
      const errors = validateAgainst(processRoot, USAGE_SCHEMA, record, "usage");
      if (errors.length) { unreadable.push({ source, reason: errors.join("; ") }); continue; }
      const startedMs = readTimestamp(record.started_at);
      const endedMs = readTimestamp(record.ended_at);
      if (startedMs === null || endedMs === null || endedMs < startedMs || (record.read_ended_at !== undefined && readTimestamp(record.read_ended_at) === null)) {
        unreadable.push({ source, reason: "started_at and ended_at must be calendar date-times with a zone, ended not before started" });
        continue;
      }
      if (record.subject.kind !== kind || record.subject.id !== id) {
        unreadable.push({ source, reason: `the record names ${record.subject.kind} ${record.subject.id}, not the directory it is in` });
        continue;
      }
      records.push(record);
    }
  }
  const current = currentRecords(records);
  return { records: current.records, superseded: current.superseded, unreadable, ledger: true, all: records };
}

/** The worker a read record measured, or its transcript identity when the session id is absent. */
// governs: B-0b44d963
export function workerKey(record) {
  if (record.source !== "read") return null;
  if (!record.worker?.session_id && !record.transcript_sha256) return null;
  return record.worker?.session_id
    ? JSON.stringify([record.provider, record.worker.session_id, record.worker.agent_id ?? null])
    : JSON.stringify([record.provider, "transcript", record.transcript_sha256, record.worker?.agent_id ?? null]);
}

/**
 * Writes one read of a session: the ledger keeps exactly one read per worker.
 * For each worker among `records`, when the ledger's read records of that
 * worker are already exactly these, nothing is written and they are
 * `present`; otherwise that worker's earlier read records are removed and
 * these written, all stamped by this read. Records with no worker are written
 * as usage record writes them. A subject bounds both writes and removals;
 * every read worker is reconciled even when it has no records for that subject.
 * A shared preview holds the simulated ledger across successive dry reads.
 * Returns `{ written, present, removed, removedRecords }`.
 */
// governs: B-0b44d963, B-1567e544
export function replaceWorkerReads(processRoot, workspace, records, { dryRun = false, subject = null, preview = null } = {}) {
  const result = { written: [], present: [], removed: 0, removedRecords: [] };
  const inScope = (record) => subject === null || (record.subject.kind === subject.kind && record.subject.id === subject.id);
  const byWorker = new Map();
  for (const record of records) {
    const key = workerKey(record);
    if (key !== null && !byWorker.has(key)) byWorker.set(key, []);
    if (!inScope(record)) continue;
    const errors = validateAgainst(processRoot, USAGE_SCHEMA, record, "usage");
    if (errors.length) fail("schema_violation", `usage record violates ${USAGE_SCHEMA}: ${errors.join("; ")}`, { errors });
    if (key === null) { (writeUsageRecord(processRoot, workspace, record, { dryRun }).present ? result.present : result.written).push(record); continue; }
    byWorker.get(key).push(subject ? { ...record, read_scope: "subject" } : record);
  }
  const ledger = byWorker.size ? (dryRun && preview
    ? (preview.records ??= loadLedger(processRoot, workspace).all)
    : loadLedger(processRoot, workspace).all) : [];
  for (const [key, mine] of byWorker) {
    if (subject && !mine.length && !ledger.some((record) => workerKey(record) === key && inScope(record))) continue;
    if (subject && !mine.length) {
      const sample = records.find((record) => workerKey(record) === key);
      if (sample) {
        const { turns, turn_lines, tool_uses, tokens_missing, cache_rewrite, split_ways, ...identity } = sample;
        mine.push({ ...identity, subject, read_scope: "subject", read_empty: true, tokens: {}, as_reported: {}, time_ms: {} });
      }
    }
    const held = ledger.filter((record) => workerKey(record) === key && inScope(record));
    if (subject && mine.length) {
      const ended = records.filter((record) => workerKey(record) === key).map((record) => record.ended_at)
        .reduce((last, time) => compareTimestamps(time, last) > 0 ? time : last, null);
      for (const record of mine) record.read_ended_at = ended;
      // Keep the deleted members' rank on the repair, without changing their
      // unrelated siblings. Inherited witnesses survive another scoped repair.
      const removed = removedReadMembers(held);
      if (removed.length) for (const record of mine) record.read_removed = removed;
    }
    for (const record of mine) {
      const errors = validateAgainst(processRoot, USAGE_SCHEMA, record, "usage");
      if (errors.length) fail("schema_violation", `usage record violates ${USAGE_SCHEMA}: ${errors.join("; ")}`, { errors });
    }
    const names = new Set(mine.map(usageRecordName));
    const heldNames = new Set(held.map(usageRecordName));
    if (names.size === heldNames.size && [...names].every((name) => heldNames.has(name))) { result.present.push(...mine); continue; }
    for (const record of held) {
      if (names.has(usageRecordName(record))) continue;
      result.removed += 1;
      result.removedRecords.push(record);
      if (!dryRun) rmSync(usageRecordPath(workspace, record), { force: true });
    }
    for (const record of mine) if (!dryRun) writeJsonAtomic(usageRecordPath(workspace, record), record);
    result.written.push(...mine);
  }
  if (dryRun && preview && byWorker.size) {
    const removedNames = new Set(result.removedRecords.map(usageRecordName));
    const writtenNames = new Set(result.written.map(usageRecordName));
    preview.records = [...ledger.filter((record) => !removedNames.has(usageRecordName(record)) && !writtenNames.has(usageRecordName(record))), ...result.written];
  }
  if (!dryRun) loaded.delete(workspace);
  return result;
}

/** Ranking witnesses for removed whole-read members, including earlier scoped deletions. */
// governs: B-0b44d963, B-1567e544
function removedReadMembers(records) {
  const members = records.flatMap((record) => record.read_scope === "subject" ? record.read_removed ?? [] : [{
    recorded_at: record.recorded_at, transcript_sha256: record.transcript_sha256 ?? null,
    ended_at: record.read_ended_at ?? record.ended_at, record_sha256: usageRecordName(record)
  }]);
  return [...new Map(members.map((member) => [fingerprint(member), member])).entries()]
    .sort(([a], [b]) => a.localeCompare(b)).map(([, member]) => member);
}

/** Whole-worker reads replace all subjects; scoped reads replace only their subject. */
// governs: B-0b44d963, B-1567e544, B-42d061a7
export function currentRecords(records) {
  const kept = [];
  const workers = new Map();
  for (const record of records) {
    const identity = workerKey(record);
    if (identity === null) { kept.push(record); continue; }
    const scoped = record.read_scope === "subject";
    const batch = JSON.stringify([record.recorded_at, record.transcript_sha256 ?? null,
      scoped ? record.subject : null]);
    if (!workers.has(identity)) workers.set(identity, new Map());
    const batches = workers.get(identity);
    if (!batches.has(batch)) batches.set(batch, { records: [], ended: null, recorded: record.recorded_at, scoped });
    const entry = batches.get(batch);
    entry.records.push(record);
    const end = record.read_ended_at ?? record.ended_at;
    if (compareTimestamps(end, entry.ended) > 0) entry.ended = end;
  }
  for (const record of records) {
    const batches = workers.get(workerKey(record));
    // Identityless reads remain independent; their witnesses cannot rank
    // an identified worker's batches without inventing attribution.
    if (!batches) continue;
    for (const member of record.read_removed ?? []) {
      const batch = JSON.stringify([member.recorded_at, member.transcript_sha256, null]);
      if (!batches.has(batch)) batches.set(batch, { records: [], ended: null, recorded: member.recorded_at, scoped: false });
      const entry = batches.get(batch);
      // An empty baseline still suppresses older attribution after every
      // member was deleted. Witnesses never restore usage measurements.
      if (compareTimestamps(member.ended_at, entry.ended) > 0) entry.ended = member.ended_at;
      (entry.removedNames ??= new Set()).add(member.record_sha256);
    }
  }
  for (const batches of workers.values()) {
    const entries = [...batches.values()];
    const whole = entries.filter((entry) => !entry.scoped).reduce(latestRead, null);
    const subjects = new Map();
    for (const entry of entries.filter((entry) => entry.scoped)) {
      const key = JSON.stringify(entry.records[0].subject);
      subjects.set(key, latestRead(subjects.get(key) ?? whole, entry));
    }
    if (whole) kept.push(...whole.records.filter((record) => !subjects.has(JSON.stringify(record.subject)) || subjects.get(JSON.stringify(record.subject)) === whole));
    for (const entry of subjects.values()) if (entry !== whole) kept.push(...entry.records);
  }
  return { records: kept.filter((record) => !record.read_empty), superseded: records.length - kept.length };
}

/** Furthest end, latest recording, then explicit scope; a stable hash breaks same-scope ties. */
// governs: B-0b44d963
function latestRead(held, entry) {
  if (!held) return entry;
  const ended = compareInstants(entry.ended, held.ended) ?? compareTimestamps(entry.ended, held.ended);
  if (ended) return ended > 0 ? entry : held;
  const recorded = compareInstants(entry.recorded, held.recorded) ?? compareTimestamps(entry.recorded, held.recorded);
  if (recorded) return recorded > 0 ? entry : held;
  if (entry.scoped !== held.scoped) return entry.scoped ? entry : held;
  return readRankHash(entry) > readRankHash(held) ? entry : held;
}

/** Stable full-batch tie-break, even when a scoped repair deleted some members. */
// governs: B-0b44d963
function readRankHash(entry) {
  return fingerprint([...new Set([...entry.records.map(usageRecordName), ...entry.removedNames ?? []])].sort());
}

/** Whether `path` is a directory; false for a file or anything that cannot be read. */
// governs: B-65f59e2d
function isDirectory(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/**
 * The price table: `{ entries, unreadable }`. An entry outside its form is
 * named `unreadable_state` with its index and contributes no dollar figure;
 * a file that does not parse makes every entry unreadable.
 */
// governs: B-7351557c
export function readPrices(processRoot, workspace) {
  const path = pricesPath(workspace);
  if (!existsSync(path)) return { entries: [], unreadable: [], table: false };
  let table;
  try { table = readJson(path); } catch (error) {
    return { entries: [], unreadable: [{ code: "unreadable_state", source: ".gdd/prices.json", reason: error.message }], table: true };
  }
  if (!table || typeof table !== "object" || table.schema_version !== "1.0" || !Array.isArray(table.entries)) {
    return { entries: [], unreadable: [{ code: "unreadable_state", source: ".gdd/prices.json", reason: "not { schema_version: \"1.0\", entries: [...] }" }], table: true };
  }
  const entries = [];
  const unreadable = [];
  table.entries.forEach((entry, index) => {
    const errors = validateAgainst(processRoot, PRICES_SCHEMA, { schema_version: "1.0", entries: [entry] }, `entries[${index}]`);
    if (!errors.length && readDate(entry.effective_from) === null) errors.push(`effective_from ${entry.effective_from} is not a calendar date`);
    if (errors.length) unreadable.push({ code: "unreadable_state", source: `.gdd/prices.json entries[${index}]`, reason: errors.join("; ") });
    else entries.push(entry);
  });
  return { entries, unreadable, table: true, raw: table };
}

/** Milliseconds at 00:00 UTC of a `YYYY-MM-DD` calendar date, else null. */
// governs: B-7351557c
export function readDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}

/** Appends one entry to the price table, never rewriting one already there. */
// governs: B-7351557c
export function appendPrice(processRoot, workspace, entry, { dryRun = false } = {}) {
  const current = readPrices(processRoot, workspace);
  if (current.unreadable.length) {
    fail("unreadable_state", `.gdd/prices.json holds entries outside their form; fix them before appending: ${current.unreadable.map((item) => item.source).join(", ")}`, { unreadable: current.unreadable });
  }
  const next = { schema_version: "1.0", entries: [...(current.raw?.entries || []), entry] };
  const errors = validateAgainst(processRoot, PRICES_SCHEMA, next, "prices");
  if (errors.length) fail("schema_violation", `price entry violates ${PRICES_SCHEMA}: ${errors.join("; ")}`, { errors });
  if (!dryRun) writeJsonAtomic(pricesPath(workspace), next);
  return next;
}

/**
 * The entry pricing `count` tokens of `type`, spent by `provider`/`model`, at
 * `endedMs`: same provider, model (exactly) and type, the latest
 * effective_from not after the record's end, then the latest recording
 * instant. Equal instants use the last appended entry. Null when none is in force.
 */
// governs: B-7351557c, B-351761cb, B-94eddc2d
export function priceInForce(entries, { provider, model, type, endedMs }) {
  let best = null;
  for (const entry of entries) {
    if (entry.provider !== provider || entry.model !== model || entry.type !== type) continue;
    const from = readDate(entry.effective_from);
    if (from === null || from > endedMs) continue;
    if (!best || from > readDate(best.effective_from) || (from === readDate(best.effective_from) && (compareInstants(entry.recorded_at, best.recorded_at) ?? compareTimestamps(entry.recorded_at, best.recorded_at)) >= 0)) best = entry;
  }
  return best;
}

// governs: none
export { PROVIDERS, REASONING_LEVELS };

/** Checkpoint and acceptance spans are independent of worker usage. */
// governs: B-26094854
export function oversightTiming(context, goalId, goalEvents, goalErrors = []) {
  const unknown = [];
  const now = readTimestamp(context.now);
  let checkpoints = null;
  try {
    const history = sessionReplay(context).events;
    const relevant = history.filter(event => event.payload.record.goal_ids?.includes(goalId));
    if (!relevant.length) throw new Error('no session timing history for this goal');
    for (const id of new Set(relevant.map(event => event.session_id))) readSession(context, id);
    const waits = new Map();
    for (const event of relevant) {
      for (const wait of event.payload.record.waits) {
        if (wait.reason !== 'checkpoint') continue;
        const following = relevant.find(next => next.session_id === event.session_id && next.type === 'session.resumed' && readTimestamp(next.timestamp) >= readTimestamp(wait.started_at));
        const end = wait.ended_at || following?.timestamp || null;
        const startMs = readTimestamp(wait.started_at);
        const endMs = end === null ? now : readTimestamp(end);
        if (startMs === null || endMs === null || endMs < startMs) throw new Error('unreadable checkpoint wait boundary');
        waits.set(event.session_id + ':' + wait.reference, { session_id: event.session_id, from: wait.started_at, to: end, open: end === null, ms: endMs - startMs });
      }
    }
    checkpoints = [...waits.values()];
  } catch (error) { unknown.push({ measure: 'checkpoint_wait', reason: error.message }); }
  const satisfiedIndex = goalEvents.findLastIndex(event => event.type === 'goal.satisfied');
  const satisfied = goalEvents[satisfiedIndex];
  const accepted = satisfied && goalEvents.slice(satisfiedIndex + 1).find(event => event.type === 'goal.accepted');
  let acceptance = null;
  const from = readTimestamp(satisfied?.timestamp);
  const to = accepted ? readTimestamp(accepted.timestamp) : now;
  if (goalErrors.length || from === null || to === null || to < from) unknown.push({ measure: 'voluntary_acceptance_span', reason: goalErrors.length ? 'unreadable goal history' : 'no readable satisfaction-to-acceptance boundary' });
  else acceptance = { from: satisfied.timestamp, to: accepted?.timestamp || null, open: !accepted, ms: to - from };
  return { checkpoint_wait: checkpoints === null ? null : { spans: checkpoints, total_ms: checkpoints.reduce((sum, row) => sum + row.ms, 0) }, voluntary_acceptance_span: acceptance, unknown };
}
