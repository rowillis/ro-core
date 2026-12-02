// Process designer: Rodney Willis
// The session log keeps a bounded session report result, and session compact
// reduces reports an older controller stored whole.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/** The controller on the fixture, parsed. */
function run(root, command) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "session-log-tester", ...command], { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

/** A goal in a session whose checkpoint is due, and the session log's path. */
function fixture() {
  const root = fixtureDir("session-log-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  assert.equal(run(root, ["init"]).ok, true);
  const goal = run(root, ["goal", "start", "--title", "Session log", "--outcome", "The log stays small", "--success", "It is small", "--legacy-source", "session log fixture", "--approved-by", "Test Approver"]).goal_id;
  for (let i = 0; i < 3; i++) assert.equal(run(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", `proof ${i}`]).ok, true);
  const now = Date.now();
  const started = run(root, ["session", "start", "--goal", goal, "--interval-seconds", "1", "--approved-by", "Fixture human", "--now", new Date(now).toISOString()]);
  assert.equal(started.ok, true, JSON.stringify(started));
  return { root, goal, session: started.event.session_id, later: new Date(now + 2000).toISOString(), path: join(root, ".gdd/sessions/events.jsonl") };
}

const lines = path => readFileSync(path, "utf8").trim().split("\n");

// verifies: B-3f609048
test("session report keeps a bounded result in the session log and a replay reads the goal records again", () => {
  const f = fixture();
  const command = ["session", "report", "--session", f.session, "--full", "--now", f.later, "--operation-id", "report-once"];
  const report = run(f.root, command);
  assert.equal(report.applied, true, JSON.stringify(report));
  assert.equal(report.goals.length, 1);
  assert.equal(report.records[0].goal.id, f.goal);
  const stored = JSON.parse(lines(f.path).at(-1)).payload.result;
  assert.deepEqual(Object.keys(stored).sort(), ["continuation", "full_record", "goal_ids", "omitted", "overrun_action", "session"]);
  assert.deepEqual(stored.goal_ids, [f.goal]);
  assert.deepEqual(stored.omitted, { goals: 1, records: 1 });
  assert.doesNotMatch(lines(f.path).at(-1), /"graph"|"decision_digest"/);
  const replayed = run(f.root, command);
  assert.equal(replayed.replayed, true, JSON.stringify(replayed));
  assert.deepEqual(replayed.records, report.records);
  assert.deepEqual(replayed.goals.map(goal => goal.decision_digest), report.goals.map(goal => goal.decision_digest));
});

// verifies: B-3f609048
test("session compact previews, reduces only stored whole reports, records what it removed and is idempotent", () => {
  const f = fixture();
  const report = run(f.root, ["session", "report", "--session", f.session, "--full", "--now", f.later]);
  assert.equal(report.applied, true, JSON.stringify(report));
  // An older controller stored the whole --full result, goal records included.
  const events = lines(f.path).map(line => JSON.parse(line));
  const { session, goals, overrun_action, full_record, continuation, records } = report;
  events.at(-1).payload.result = { session, goals, overrun_action, full_record, continuation, records };
  writeFileSync(f.path, events.map(event => JSON.stringify(event)).join("\n") + "\n");
  const before = lines(f.path);

  const preview = run(f.root, ["session", "compact", "--dry-run"]);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.changed.map(item => item.id), [events.at(-1).id]);
  assert.ok(preview.bytes_after < preview.bytes_before);
  assert.deepEqual(lines(f.path), before, "a preview writes nothing");

  const compacted = run(f.root, ["session", "compact"]);
  assert.equal(compacted.applied, true, JSON.stringify(compacted));
  assert.deepEqual(compacted.changed, preview.changed);
  const after = lines(f.path);
  assert.deepEqual(after.slice(0, -1), before.slice(0, -1), "every other event is written back byte for byte");
  const reduced = JSON.parse(after.at(-1)), original = JSON.parse(before.at(-1));
  const removed = JSON.stringify({ goals, records });
  assert.deepEqual(reduced.payload.result.omitted, { goals: 1, records: 1, bytes: Buffer.byteLength(removed), sha256: createHash("sha256").update(removed).digest("hex") });
  for (const key of ["schema_version", "id", "type", "timestamp", "actor", "operation_id", "session_id"]) assert.deepEqual(reduced[key], original[key], key);
  assert.deepEqual(reduced.payload.record, original.payload.record);
  assert.equal(reduced.payload.intent, original.payload.intent);
  assert.equal(run(f.root, ["session", "status", "--session", f.session]).ok, true, "the log still reads and validates");

  const again = run(f.root, ["session", "compact"]);
  assert.equal(again.applied, false);
  assert.deepEqual(again.changed, []);
  assert.deepEqual(lines(f.path), after);
});

// verifies: B-3f609048
test("session compact refuses a session log the reader refuses and writes nothing", () => {
  const f = fixture();
  const events = lines(f.path).map(line => JSON.parse(line));
  events[0].id = "EVT-999999";
  const text = events.map(event => JSON.stringify(event)).join("\n") + "\n";
  writeFileSync(f.path, text);
  const refused = run(f.root, ["session", "compact"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_value");
  assert.equal(readFileSync(f.path, "utf8"), text);
});
