// Process designer: Rodney Willis
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fail, nextEventId } from "./core.mjs";
import { loadSchema, validate, validateAgainst } from "./schema.mjs";

/** Treat unknown fields conservatively; only named prose fields permit mentions. */
// governs: B-4a15e7e4
function referencedDuplicates(value, scan, location, key = "", namespace = null) {
  if (typeof value === "string") {
    const prose = /(?:^|\.)(title|summary|statement|report|resolution|question|rationale|message|reason|note|notes|text|outcome)$/i.test(key);
    const structured = !prose || /event|reference|link|ref/i.test(key);
    for (const id of scan.duplicates) {
      // Only bare identities inherit a namespace; qualified links stay conservative.
      if (value === id && namespace && namespace !== scan.goalId) continue;
      if (value === id || structured && value.includes(id)) scan.found.push({ location, event_id: id });
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => referencedDuplicates(item, scan, `${location}[${index}]`, key, namespace));
  } else if (value && typeof value === "object") {
    if (Object.hasOwn(value, "goal_id")) namespace = validate(value.goal_id, scan.goalIdSchema).length ? null : value.goal_id;
    for (const [field, item] of Object.entries(value)) {
      if (field === "id" && scan.definitions?.has(value)) continue;
      const scoped = /(?:^|\.)baseline$/.test(key)
        ? typeof item === "string" && !validate(field, scan.goalIdSchema).length ? field : null
        : namespace;
      referencedDuplicates(item, scan, `${location}.${field}`, `${key}.${field}`, scoped);
    }
  }
}

/**
 * A report stored in the bounded form embeds no goal records, so it defines
 * no events: its goal ids and omitted counts are all it keeps of them.
 */
// governs: B-4a15e7e4, B-3f609048
function boundedSessionReport(result, session, valid) {
  const keys = ["session", "overrun_action", "full_record", "continuation", "goal_ids", "omitted"];
  const omitted = result?.omitted;
  const omittedKeys = omitted && typeof omitted === "object" && !Array.isArray(omitted) ? Object.keys(omitted) : [];
  return valid("session", session) && result && typeof result === "object" && !Array.isArray(result)
    && Object.keys(result).length === keys.length && keys.every(key => Object.hasOwn(result, key))
    && result.full_record === ".gdd/sessions/events.jsonl" && result.continuation === `./gdd session resume --session ${session.id} --approved-by WHO`
    && JSON.stringify(result.goal_ids) === JSON.stringify(session.goal_ids)
    && ["goals", "records"].every(key => Number.isSafeInteger(omitted[key]) && omitted[key] >= 0)
    && omittedKeys.every(key => ["goals", "records", "bytes", "sha256"].includes(key))
    && Object.hasOwn(omitted, "bytes") === Object.hasOwn(omitted, "sha256")
    && (!Object.hasOwn(omitted, "bytes") || Number.isSafeInteger(omitted.bytes) && typeof omitted.sha256 === "string" && /^[0-9a-f]{64}$/.test(omitted.sha256));
}

/** Only the controller's full session-report envelope defines embedded goal events. */
// governs: B-4a15e7e4
function snapshotDefinitions(context, path, record) {
  const definitions = new Set();
  if (path !== join(context.workspace, ".gdd", "sessions", "events.jsonl") || record.type !== "session.updated") return definitions;
  const flags = [["full", [true]], ["session", [record.session_id]]];
  const intents = [flags, [["actor", [record.actor]], ...flags]].map(value => `session report ${JSON.stringify(value)}`);
  if (!intents.includes(record.payload?.intent)) return definitions;
  // governs: B-4a15e7e4
  const valid = (schema, value) => !validateAgainst(context.processRoot, `${schema}.schema.json`, value, schema).length;
  // governs: B-4a15e7e4
  const closed = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const result = record.payload.result, session = record.payload.record;
  if (boundedSessionReport(result, session, valid)) return definitions;
  if (!valid("session-event", record) || !valid("session", session) || session.id !== record.session_id ||
      !closed(result, ["session", "goals", "overrun_action", "full_record", "continuation", "records"]) ||
      result.session?.session_id !== session.id || result.full_record !== ".gdd/sessions/events.jsonl" ||
      result.continuation !== `./gdd session resume --session ${session.id} --approved-by WHO` ||
      !Array.isArray(result.goals) || !Array.isArray(result.records) || result.records.length !== session.goal_ids.length) {
    fail("history_repair_unsafe", "unrecognized full session-report snapshot", { path });
  }
  for (const [index, snapshot] of result.records.entries()) {
    if (!closed(snapshot, ["goal", "graph", "events", "errors"]) || !valid("goal", snapshot.goal) || !valid("graph", snapshot.graph) ||
        snapshot.goal.id !== session.goal_ids[index] || snapshot.graph.goal_id !== snapshot.goal.id ||
        !Array.isArray(snapshot.events) || !Array.isArray(snapshot.errors) || snapshot.errors.length) {
      fail("history_repair_unsafe", "invalid goal snapshot in full session report", { path, index });
    }
    const operations = new Set();
    for (const event of snapshot.events) {
      if (!valid("event", event) || event.goal_id !== snapshot.goal.id || operations.has(event.operation_id)) {
        fail("history_repair_unsafe", "invalid embedded event history in full session report", { path, index });
      }
      operations.add(event.operation_id);
      definitions.add(event);
    }
  }
  return definitions;
}

/** Read only the two canonical record encodings; malformed input cannot be guessed. */
// governs: B-4a15e7e4
function referenceRecords(path) {
  try {
    const text = readFileSync(path, "utf8");
    return path.endsWith(".jsonl") ? text.split("\n").filter(line => line.trim()).map(line => JSON.parse(line)) : [JSON.parse(text)];
  } catch (error) { fail("history_repair_unsafe", "cannot inspect a canonical record", { path, error: error.message }); }
}

/** Stream identities define events; their remaining fields can reference events. */
// governs: B-4a15e7e4
function scanReferenceFile(path, scan) {
  for (const [index, record] of referenceRecords(path).entries()) {
    let inspected = record;
    if (path.endsWith(".jsonl")) {
      if (!record || typeof record !== "object" || Array.isArray(record)) fail("history_repair_unsafe", "unrecognized canonical event form", { path, index });
      inspected = Object.fromEntries(Object.entries(record).filter(([key]) => key !== "id"));
    }
    const definitions = snapshotDefinitions(scan.context, path, record);
    referencedDuplicates(inspected, { ...scan, definitions }, `${path}[${index}]`);
  }
}

/**
 * Reviewer and rung logs are the controller's operational output, gitignored
 * beside the receipts, not canonical `.gdd` state: their stdout and stderr are
 * free text, and a mention there selects no event identity.
 */
// governs: B-4a15e7e4
const OPERATIONAL_OUTPUT = ["reviews", "runs"];

/**
 * Session reconciliation keeps each source session snapshot byte for byte
 * under `.gdd/sessions/reconciled/<RECON>/snapshots/` as an archive of what was
 * replaced, not as a live record: a session record embeds no goal event, so
 * its content selects no event identity. The archived journals and manifest
 * beside it are still scanned.
 */
// governs: B-4a15e7e4
const RECONCILIATION_ARCHIVE = join("sessions", "reconciled");

/** Scan canonical records, including other goals, without interpreting free prose. */
// governs: B-4a15e7e4
function duplicateReferences(directory, scan) {
  const gdd = join(scan.context.workspace, ".gdd");
  const root = directory === gdd;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (root && entry.isDirectory() && OPERATIONAL_OUTPUT.includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name === "snapshots" && dirname(directory) === join(gdd, RECONCILIATION_ARCHIVE)) continue;
    if (entry.isSymbolicLink()) fail("history_repair_unsafe", "cannot inspect a symbolic canonical record", { path });
    if (entry.isDirectory()) duplicateReferences(path, scan);
    else if (/\.jsonl?$/.test(entry.name)) scanReferenceFile(path, scan);
  }
}

/** Renumber only repeated occurrences after proving their identities unreferenced. */
// governs: B-4a15e7e4
export function repairGoalEventIds(context, events, goalId) {
  const seen = new Set();
  const duplicates = new Set();
  const operations = new Set();
  for (const event of events) {
    const errors = validateAgainst(context.processRoot, "event.schema.json", event, "event");
    if (event.goal_id !== goalId) fail("history_repair_unsafe", "event belongs to another goal", { event_id: event.id });
    if (errors.length) fail("history_repair_unsafe", "invalid event history cannot be repaired by renumbering", { errors });
    if (operations.has(event.operation_id)) fail("history_repair_unsafe", "duplicate operation identities require separate recovery");
    operations.add(event.operation_id);
    if (seen.has(event.id)) duplicates.add(event.id);
    seen.add(event.id);
  }
  if (!duplicates.size) return { events, mappings: [] };
  const references = [];
  duplicateReferences(join(context.workspace, ".gdd"), {
    duplicates, found: references, goalId, context,
    goalIdSchema: loadSchema(context.processRoot, "event.schema.json").properties.goal_id,
  });
  if (references.length) fail("ambiguous_event_reference", "duplicate event identities are referenced; renumbering would guess their target", { references });
  seen.clear();
  let next = Number(nextEventId(events).slice(4));
  const mappings = [];
  const repaired = events.map((event, index) => {
    if (!seen.has(event.id)) { seen.add(event.id); return event; }
    const id = `EVT-${String(next++).padStart(6, "0")}`;
    mappings.push({ index, operation_id: event.operation_id, from: event.id, to: id });
    return { ...event, id };
  });
  return { events: repaired, mappings };
}
