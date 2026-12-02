// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprint, walk } from "../lib/core.mjs";
import { intervalMilliseconds, sessionEventId, sessionTiming, withSessionAction } from "../lib/sessions.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-10-08T12:00:00Z";
function gdd(root, args, now = NOW) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--now", now, ...args], { encoding: "utf8" });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
function fixture() {
  const root = fixtureDir("gdd-session-");
  mkdirSync(join(root, ".gdd/goals/GOAL-2026-10-clock"), { recursive: true });
  // Timing commands need an existing goal identity, without minting goal authority.
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-10-clock/goal.json"), JSON.stringify({ id: "GOAL-2026-10-clock", status: "active" }));
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-10-clock/events.jsonl"), "");
  return root;
}
function digest(root) {
  return fingerprint(Object.fromEntries(walk(root).map((path) => [path.slice(root.length), readFileSync(path, "utf8")])));
}
function start(root, extra = []) {
  const result = gdd(root, ["session", "start", "--goal", "clock", "--approved-by", "Human", ...extra]);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.session.session_id;
}
function snapshot(root, id) { return join(root, ".gdd/sessions", id, "session.json"); }
function record(root, id) { return JSON.parse(readFileSync(snapshot(root, id))); }
function saveFixtureSession(root, session) {
  writeFileSync(snapshot(root, session.id), JSON.stringify(session));
  const path = join(root, ".gdd/sessions/events.jsonl");
  const events = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
  const { id: _ignored, ...base } = events.at(-1);
  const body = { ...base, type: "session.updated", session_id: session.id, timestamp: session.recorded_at, operation_id: `fixture-operation-${events.length}`, payload: { intent: "fixture session state", record: session, result: {} } };
  events.push({ ...body, id: sessionEventId(body, events.map((event) => event.id)) });
  writeFileSync(path, events.map(JSON.stringify).join("\n") + "\n");
}

// verifies: B-7aaef650
test("four-hour default, repository precedence, explicit session override and persisted agreement", () => {
  const defaultRoot = fixture();
  const id = start(defaultRoot);
  const status = gdd(defaultRoot, ["session", "status", "--session", id]);
  assert.equal(status.interval_ms, 14_400_000);
  assert.equal(status.interval_source, "default");
  assert.equal(status.approved_by, "Human");
  assert.equal(record(defaultRoot, id).agreed_at, new Date(NOW).toISOString());
  const root = fixture();
  assert.equal(gdd(root, ["checkpoint", "configure", "--interval-seconds", "90", "--approved-by", "Human"]).interval_ms, 90_000);
  const repositoryId = start(root);
  assert.equal(record(root, repositoryId).interval_source, "repository");
  assert.equal(record(root, repositoryId).interval_ms, 90_000);
  const overrideRoot = fixture();
  gdd(overrideRoot, ["checkpoint", "configure", "--interval-seconds", "90", "--approved-by", "Human"]);
  const overrideId = start(overrideRoot, ["--interval-seconds", "30"]);
  assert.equal(record(overrideRoot, overrideId).interval_source, "session");
  assert.equal(record(overrideRoot, overrideId).interval_ms, 30_000);
});

// verifies: B-7aaef650
test("invalid decimal forms, unsafe values, unknown fields and corrupt defaults refuse without writes", () => {
  for (const value of ["0", "-1", "+1", "1.2", "1e3", "Infinity", "NaN", " 1", "1 ", "9007199254741", "nonsense"]) {
    assert.throws(() => intervalMilliseconds(value), { code: "invalid_value" });
    const root = fixture(); const before = digest(root);
    assert.equal(gdd(root, ["checkpoint", "configure", "--interval-seconds", value, "--approved-by", "Human"]).code, "invalid_value");
    assert.equal(digest(root), before);
    assert.equal(gdd(root, ["session", "start", "--goal", "clock", "--interval-seconds", value, "--approved-by", "Human"]).code, "invalid_value");
    assert.equal(digest(root), before);
  }
  assert.equal(intervalMilliseconds("0001"), 1000);
  assert.equal(intervalMilliseconds("9007199254740"), 9_007_199_254_740_000);
  for (const bytes of ["{", JSON.stringify({ schema_version: "1.0", interval_ms: 0, approved_by: "Human", recorded_at: NOW }), JSON.stringify({ schema_version: "1.0", interval_ms: 1000, approved_by: "Human", recorded_at: NOW, extra: true })]) {
    const root = fixture(); writeFileSync(join(root, ".gdd/checkpoints.json"), bytes); const before = digest(root);
    assert.equal(gdd(root, ["session", "start", "--goal", "clock", "--interval-seconds", "30", "--approved-by", "Human"]).code, "invalid_value");
    assert.equal(gdd(root, ["checkpoint", "configure", "--interval-seconds", "20", "--approved-by", "Human"]).code, "invalid_value");
    assert.equal(digest(root), before);
  }
  const root = fixture(); const before = digest(root);
  assert.equal(gdd(root, ["session", "start", "--goal", "clock", "--approved-by", "Human", "--unknown-form"]).code, "unknown_flag");
  assert.equal(digest(root), before);
});

// verifies: B-7aaef650
test("dry runs and reads initialize nothing; human authorization is required for actual timing changes", () => {
  const root = fixture(); const before = digest(root);
  const preview = gdd(root, ["session", "start", "--goal", "clock", "--dry-run"]);
  assert.equal(preview.ok, true); assert.equal(preview.applied, false);
  assert.equal(gdd(root, ["checkpoint", "configure", "--interval-seconds", "5", "--dry-run"]).ok, true);
  assert.equal(gdd(root, ["checkpoint", "configure"]).interval_source, "default");
  assert.equal(gdd(root, ["session", "status", "--session", "missing"]).code, "no_such_session");
  assert.equal(gdd(root, ["session", "start", "--goal", "clock"]).code, "human_authorization_required");
  assert.equal(gdd(root, ["checkpoint", "configure", "--interval-seconds", "10"]).code, "human_authorization_required");
  assert.equal(digest(root), before);
  assert.equal(existsSync(join(root, ".gdd/sessions")), false);
});

// verifies: B-da39e2e2
test("elapsed wall time includes every phase, excludes overlapping waits once, ignores parallel worker totals and is due at equality", () => {
  const base = { started_at: NOW, recorded_at: NOW, interval_ms: 60_000, waits: [], active_action: { id: "worker", started_at: NOW } };
  const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
  assert.equal(sessionTiming(base, at(10)).remaining_ms, 50_000); // planning
  assert.equal(sessionTiming(base, at(30)).remaining_ms, 30_000); // implementation
  assert.equal(sessionTiming(base, at(50)).remaining_ms, 10_000); // certification
  assert.equal(sessionTiming(base, at(60)).checkpoint_due, true);
  assert.equal(sessionTiming(base, at(61)).remaining_ms, 0);
  base.waits = [{ started_at: at(10), ended_at: at(30) }, { started_at: at(20), ended_at: at(40) }];
  assert.equal(sessionTiming(base, at(60)).human_wait_ms, 30_000);
  assert.equal(sessionTiming(base, at(60)).elapsed_working_ms, 30_000);
  assert.equal(sessionTiming(base, at(90)).checkpoint_due, true);
  assert.equal(sessionTiming({ ...base, started_at: at(25) }, at(60)).human_wait_ms, 15_000);
  base.waits.push({ started_at: at(80), ended_at: null });
  assert.equal(sessionTiming(base, at(120)).elapsed_working_ms, 50_000);
  assert.equal(sessionTiming({ ...base, started_at: null }, at(60)).timing, "unknown");
  assert.equal(sessionTiming(base, at(-1)).timing, "unknown");
  assert.equal(sessionTiming({ ...base, waits: [{ started_at: at(10), ended_at: at(9) }] }, at(60)).timing, "unknown");
});

// verifies: B-da39e2e2
test("actual human decisions persist overlapping waits across process restart; status reads do not mutate", () => {
  const root = fixture(); const id = start(root, ["--interval-seconds", "60"]);
  const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
  const events = [["decision.requested", "DEC-0001", 10], ["decision.requested", "DEC-0002", 20], ["decision.answered", "DEC-0001", 30], ["decision.answered", "DEC-0002", 40]].map(([type, node_id, seconds]) => ({ type, timestamp: at(seconds), payload: { node_id } }));
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-10-clock/events.jsonl"), events.map(JSON.stringify).join("\n") + "\n");
  const before = digest(root);
  const status = gdd(root, ["session", "status", "--session", id], at(60));
  assert.equal(status.human_wait_ms, 30_000); assert.equal(status.remaining_ms, 30_000); assert.equal(status.checkpoint_due, false);
  assert.equal(gdd(root, ["session", "status", "--session", id], at(90)).checkpoint_due, true);
  assert.equal(digest(root), before);
});

// verifies: B-da39e2e2
test("only a person-routed or legacy decision request opens a human wait; an assessment-routed one keeps the clock working", () => {
  const root = fixture(); const id = start(root, ["--interval-seconds", "60"]);
  const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
  const events = [
    { type: "decision.requested", timestamp: at(5), payload: { node_id: "DEC-0001", routing: "assessment" } },
    { type: "decision.requested", timestamp: at(10), payload: { node_id: "DEC-0002", routing: "person" } },
    { type: "decision.answered", timestamp: at(20), payload: { node_id: "DEC-0002", by: "human", approved_by: "Human" } },
    { type: "decision.requested", timestamp: at(25), payload: { node_id: "DEC-0003" } },
    { type: "decision.answered", timestamp: at(30), payload: { node_id: "DEC-0003", by: "human", approved_by: "Human" } },
    { type: "decision.resolved", timestamp: at(40), payload: { node_id: "DEC-0001", resolution: { by: "agent" } } },
  ];
  const path = join(root, ".gdd/goals/GOAL-2026-10-clock/events.jsonl");
  writeFileSync(path, events.slice(0, 1).map(JSON.stringify).join("\n") + "\n");
  const pending = gdd(root, ["session", "status", "--session", id], at(15));
  assert.equal(pending.human_wait_ms, 0); assert.equal(pending.elapsed_working_ms, 15_000);
  writeFileSync(path, events.map(JSON.stringify).join("\n") + "\n");
  const status = gdd(root, ["session", "status", "--session", id], at(50));
  assert.equal(status.human_wait_ms, 15_000); assert.equal(status.elapsed_working_ms, 35_000); assert.equal(status.remaining_ms, 25_000);
  writeFileSync(path, JSON.stringify({ type: "decision.requested", timestamp: at(5), payload: { node_id: "DEC-0001", routing: "nobody" } }) + "\n");
  assert.equal(gdd(root, ["session", "status", "--session", id], at(15)).timing, "unknown");
});

// verifies: B-da39e2e2
test("proposal decision references end human waits before assessment, answers and reassessment resolution", () => {
  const root = fixture(); const id = start(root, ["--interval-seconds", "60"]);
  const at = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
  const events = [
    { type: "decision.requested", timestamp: at(10), payload: { node_id: "DEC-0001" } },
    { type: "decision.proposed", timestamp: at(20), payload: { proposal_id: "PROP-0001", proposal: { decision_id: "DEC-0001", revision: 1 } } },
    { type: "decision.proposed", timestamp: at(35), payload: { proposal_id: "PROP-0002", proposal: { decision_id: "DEC-0001", revision: 2 } } },
    { type: "decision.resolved", timestamp: at(50), payload: { node_id: "DEC-0001", resolution: { by: "agent" } } },
    { type: "decision.requested", timestamp: at(55), payload: { node_id: "DEC-0002" } },
    { type: "decision.answered", timestamp: at(60), payload: { node_id: "DEC-0002", by: "human", approved_by: "Human" } },
  ];
  const path = join(root, ".gdd/goals/GOAL-2026-10-clock/events.jsonl");
  for (const seconds of [20, 30, 35, 40, 50, 60, 70, 75]) {
    writeFileSync(path, events.filter(event => Date.parse(event.timestamp) <= Date.parse(at(seconds))).map(JSON.stringify).join("\n") + "\n");
    const before = digest(root);
    const status = gdd(root, ["session", "status", "--session", id], at(seconds));
    const wait = seconds >= 60 ? 15_000 : 10_000;
    assert.equal(status.human_wait_ms, wait, `at ${seconds}s`);
    assert.equal(status.elapsed_working_ms, seconds * 1000 - wait);
    assert.equal(status.remaining_ms, Math.max(0, 60_000 - seconds * 1000 + wait));
    assert.equal(status.checkpoint_due, seconds >= 75);
    assert.equal(digest(root), before);
  }
  const context = { workspace: root, processRoot: fileURLToPath(new URL("..", import.meta.url)), now: at(75), nowReadMs: Date.now(), flags: new Map([["now", [at(75)]]]), dryRun: true };
  assert.throws(() => withSessionAction(context, "GOAL-2026-10-clock", { command: "run" }, () => assert.fail("due action dispatched")), { code: "checkpoint_due" });
});

// verifies: B-da39e2e2
test("unrecognized proposal boundary is unknown rather than an invented human wait", () => {
  const root = fixture(); const id = start(root);
  const path = join(root, ".gdd/goals/GOAL-2026-10-clock/events.jsonl");
  for (const payload of [{ node_id: "DEC-0001" }, { proposal: { decision_id: null } }, {}]) {
    writeFileSync(path, JSON.stringify({ type: "decision.proposed", timestamp: NOW, payload }) + "\n");
    const status = gdd(root, ["session", "status", "--session", id]);
    assert.equal(status.timing, "unknown");
    assert.equal(status.remaining_ms, null);
  }
});

// verifies: B-ebfa5577
test("continuation is explicit, start cannot bypass a predecessor and replay cannot refresh a stretch", () => {
  const root = fixture(); const id = start(root, ["--interval-seconds", "60"]);
  const before = digest(root);
  assert.equal(gdd(root, ["session", "resume", "--session", id, "--interval-seconds", "120"], "2026-10-08T12:00:30Z").code, "human_authorization_required");
  assert.equal(digest(root), before);
  assert.equal(gdd(root, ["session", "start", "--goal", "clock", "--approved-by", "Different human"], "2026-10-08T12:01:00Z").code, "checkpoint_due");
  assert.equal(gdd(root, ["session", "resume", "--session", id], "2026-10-08T12:01:00Z").code, "human_authorization_required");
  const args = ["session", "resume", "--session", id, "--interval-seconds", "120", "--approved-by", "Human", "--operation-id", "human-go-ahead-one"];
  const resumed = gdd(root, args, "2026-10-08T12:01:00Z");
  assert.equal(resumed.ok, true); assert.equal(resumed.session.stretch, 2); assert.equal(resumed.session.interval_ms, 120_000);
  const after = digest(root);
  assert.equal(gdd(root, args, "2026-10-08T12:02:00Z").replayed, true);
  assert.equal(digest(root), after);
  assert.equal(gdd(root, ["session", "status", "--session", id], "2026-10-08T12:02:00Z").remaining_ms, 60_000);
  const events = readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(events.map((event) => event.type), ["session.started", "session.resumed"]);
});

// verifies: B-ebfa5577, B-7aaef650
test("a named human extends a running stretch from now and replay never renews it", () => {
  const root = fixture(); const id = start(root, ["--interval-seconds", "60"]);
  const args = ["session", "resume", "--session", id, "--interval-seconds", "120", "--approved-by", "Extension human", "--operation-id", "early-extension"];
  const before = digest(root);
  assert.equal(gdd(root, [...args, "--dry-run"], "2026-10-08T12:00:30Z").ok, true);
  assert.equal(digest(root), before);
  const resumed = gdd(root, args, "2026-10-08T12:00:30Z");
  assert.equal(resumed.ok, true);
  assert.equal(resumed.previous_stretch, 1);
  assert.equal(resumed.session.stretch, 2);
  assert.equal(resumed.session.remaining_ms, 120_000);
  assert.equal(resumed.session.checkpoint_due, false);
  assert.equal(record(root, id).started_at, "2026-10-08T12:00:30.000Z");
  assert.equal(record(root, id).agreed_at, "2026-10-08T12:00:30.000Z");
  assert.equal(record(root, id).approved_by, "Extension human");
  assert.equal(record(root, id).interval_source, "session");
  const events = readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(events.at(-1).type, "session.resumed");
  assert.equal(events.at(-1).payload.record.approved_by, "Extension human");
  const after = digest(root);
  assert.equal(gdd(root, args, "2026-10-08T12:01:00Z").replayed, true);
  assert.equal(digest(root), after);
  assert.equal(gdd(root, ["session", "status", "--session", id], "2026-10-08T12:01:00Z").remaining_ms, 90_000);
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-10-clock/graph.json"), JSON.stringify({ nodes: [], edges: [] }));
  const next = gdd(root, ["next", "--goal", "clock"], "2026-10-08T12:01:01Z");
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.notEqual(next.action, "checkpoint_report");
  assert.equal(gdd(root, ["next", "--goal", "clock"], "2026-10-08T12:02:30Z").action, "checkpoint_report");
  // Replay remains inert after another timing event as well.
  assert.equal(gdd(root, ["checkpoint", "configure", "--interval-seconds", "90", "--approved-by", "Human"], "2026-10-08T12:01:00Z").ok, true);
  const intervening = digest(root);
  assert.equal(gdd(root, args, "2026-10-08T12:01:10Z").replayed, true);
  assert.equal(digest(root), intervening);
  assert.equal(record(root, id).started_at, "2026-10-08T12:00:30.000Z");
});

// verifies: B-ebfa5577
test("changed repository defaults preserve an agreed stretch and waiting cannot be bypassed by a new goal", () => {
  const root = fixture(); const id = start(root);
  gdd(root, ["checkpoint", "configure", "--interval-seconds", "30", "--approved-by", "Human"]);
  assert.equal(gdd(root, ["session", "status", "--session", id]).interval_ms, 14_400_000);
  const waiting = { ...record(root, id), state: "checkpoint_wait", waits: [{ reason: "checkpoint", reference: "report", started_at: NOW, ended_at: null }] };
  saveFixtureSession(root, waiting);
  assert.equal(gdd(root, ["session", "start", "--goal", "clock", "--approved-by", "Human"]).code, "checkpoint_waiting");
  assert.equal(gdd(root, ["session", "resume", "--session", id, "--approved-by", "Human"]).ok, true);
  assert.equal(record(root, id).interval_ms, 30_000);
  assert.equal(record(root, id).interval_source, "repository");
});

// verifies: B-ebfa5577
test("lost boundaries and corrupt snapshots are unknown, never zero; reads do not repair them", () => {
  const root = fixture(); const id = start(root);
  const saved = record(root, id);
  writeFileSync(snapshot(root, id), JSON.stringify({ ...saved, started_at: null }));
  const before = digest(root);
  const unknown = gdd(root, ["session", "status", "--session", id]);
  assert.equal(unknown.timing, "unknown"); assert.equal(unknown.remaining_ms, null); assert.equal(digest(root), before);
  assert.equal(gdd(root, ["session", "start", "--goal", "clock", "--approved-by", "Different human"]).code, "session_time_unknown");
  assert.equal(gdd(root, ["session", "resume", "--session", id, "--approved-by", "Human"]).ok, true);
  writeFileSync(snapshot(root, id), "{");
  assert.equal(gdd(root, ["session", "status", "--session", id]).timing, "unknown");
  assert.equal(gdd(root, ["session", "resume", "--session", id, "--approved-by", "Recovery human"]).ok, true);
  assert.equal(gdd(root, ["session", "status", "--session", "no-match"]).code, "no_such_session");
});

// verifies: B-da39e2e2
test("session instants preserve milliseconds and report exact remaining time", () => {
  const root = fixture();
  const result = gdd(root, ["session", "start", "--goal", "clock", "--interval-seconds", "1", "--approved-by", "Human"], "2026-10-08T12:00:00.250Z");
  assert.equal(result.ok, true);
  const id = result.session.session_id;
  assert.equal(record(root, id).started_at, "2026-10-08T12:00:00.250Z");
  const status = gdd(root, ["session", "status", "--session", id], "2026-10-08T12:00:01.249Z");
  assert.equal(status.remaining_ms, 1);
  assert.equal(status.checkpoint_due, false);
  assert.equal(gdd(root, ["session", "status", "--session", id], "2026-10-08T12:00:01.250Z").checkpoint_due, true);
});

// verifies: B-ebfa5577
test("state-relative start and resume replay do not refresh timing without an explicit operation id", () => {
  const root = fixture(); const id = start(root, ["--interval-seconds", "1"]);
  const before = digest(root);
  assert.equal(gdd(root, ["session", "start", "--goal", "clock", "--approved-by", "Human", "--interval-seconds", "1"], "2026-10-08T12:00:02Z").replayed, true);
  assert.equal(digest(root), before);
  const args = ["session", "resume", "--session", id, "--approved-by", "Human"];
  assert.equal(gdd(root, args, "2026-10-08T12:00:02Z").ok, true);
  const after = digest(root);
  assert.equal(gdd(root, args, "2026-10-08T12:00:04Z").replayed, true);
  assert.equal(digest(root), after);
  assert.equal(gdd(root, ["session", "status", "--session", id], "2026-10-08T12:00:04Z").remaining_ms, 0);
});

// verifies: B-ebfa5577
test("corrupt timing history and altered replay intents refuse without mutation", () => {
  const root = fixture(); const id = start(root);
  const eventsPath = join(root, ".gdd/sessions/events.jsonl");
  const event = JSON.parse(readFileSync(eventsPath, "utf8"));
  const changedIntent = gdd(root, ["session", "resume", "--session", id, "--approved-by", "Human", "--operation-id", event.operation_id]);
  assert.equal(changedIntent.code, "invalid_value");
  for (const bad of [{ ...event, unknown: true }, { ...event, type: "unsupported-form" }, { ...event, id: "EVT-000005" }, { ...event, payload: { ...event.payload, unknown: true } }]) {
    writeFileSync(eventsPath, JSON.stringify(bad) + "\n");
    const before = digest(root);
    assert.equal(gdd(root, ["checkpoint", "configure", "--interval-seconds", "30", "--approved-by", "Human"]).code, "invalid_value");
    assert.equal(digest(root), before);
  }
});

// verifies: B-ebfa5577
test("an admitted active action prevents interval restart, and dry resume writes nothing", () => {
  const root = fixture(); const id = start(root, ["--interval-seconds", "1"]);
  const active = { ...record(root, id), active_action: { id: "run-one", goal_id: "GOAL-2026-10-clock", started_at: NOW } };
  saveFixtureSession(root, active);
  const before = digest(root);
  const args = ["session", "resume", "--session", id, "--approved-by", "Human"];
  assert.equal(gdd(root, args, "2026-10-08T12:00:00.500Z").code, "session_busy");
  assert.equal(digest(root), before);
  assert.equal(gdd(root, args, "2026-10-08T12:00:02Z").code, "session_busy");
  assert.equal(digest(root), before);
  saveFixtureSession(root, { ...active, active_action: null });
  const noAction = digest(root);
  assert.equal(gdd(root, [...args, "--dry-run"], "2026-10-08T12:00:02Z").ok, true);
  assert.equal(digest(root), noAction);
});

// verifies: B-da39e2e2, B-ebfa5577
test("a lost snapshot/event boundary is unknown and requires named recovery", () => {
  const root = fixture(); const id = start(root);
  writeFileSync(join(root, ".gdd/sessions/events.jsonl"), "");
  const before = digest(root);
  assert.equal(gdd(root, ["session", "status", "--session", id]).timing, "unknown");
  assert.equal(digest(root), before);
  assert.equal(gdd(root, ["session", "resume", "--session", id]).code, "human_authorization_required");
  assert.equal(gdd(root, ["session", "resume", "--session", id, "--approved-by", "Recovery human"]).ok, true);
  assert.equal(record(root, id).stretch, 2);
});

// verifies: B-da39e2e2
test('working spans take precedence over the union of waits, overlap once and clip to a fresh stretch', () => {
  const at = seconds => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
  const base = { started_at: NOW, recorded_at: NOW, interval_ms: 15_000, waits: [{ started_at: NOW, ended_at: null }, { started_at: at(5), ended_at: at(30) }] };
  const actions = [{ started_at: at(10), ended_at: at(20) }, { started_at: at(15), ended_at: at(25) }];
  const timing = sessionTiming(base, at(40), [], actions);
  assert.equal(timing.human_wait_ms,25_000);assert.equal(timing.elapsed_working_ms,15_000);
  assert.equal(timing.checkpoint_due,true);assert.equal(timing.remaining_ms,0);
  assert.equal(sessionTiming({...base,started_at:at(22)},at(40),[],actions).elapsed_working_ms,3_000);
  assert.equal(sessionTiming(base,at(40),[],[{started_at:at(10),ended_at:null}]).elapsed_working_ms,30_000);
  for(const action of [{started_at:'unknown',ended_at:null},{started_at:at(20),ended_at:at(10)},{started_at:at(50),ended_at:null},{started_at:at(10),ended_at:at(50)}]) {
    const unknown=sessionTiming(base,at(40),[],[action]);
    assert.equal(unknown.timing,'unknown');assert.equal(unknown.elapsed_working_ms,null);assert.equal(unknown.remaining_ms,null);
  }
});

// verifies: B-da39e2e2, B-ebfa5577
test('durable action snapshots exclude work from all waits and refuse lost or regressed boundaries', () => {
  const root=fixture();const id=start(root,['--interval-seconds','10']);
  const at=seconds=>new Date(Date.parse(NOW)+seconds*1000).toISOString();
  const initial=readFileSync(join(root,'.gdd/sessions/events.jsonl'),'utf8');
  const base=record(root,id);
  const action={id:'ACTION-fixture',goal_id:base.goal_ids[0],started_at:at(10),command:'run',owner_pid:process.pid,delegated:false};
  saveFixtureSession(root,{...base,recorded_at:at(10),active_action:action});
  writeFileSync(join(root,'.gdd/goals/GOAL-2026-10-clock/events.jsonl'),JSON.stringify({type:'decision.requested',timestamp:NOW,payload:{node_id:'DEC-0001'}})+'\n');
  const running=gdd(root,['session','status','--session',id],at(20));
  assert.equal(running.elapsed_working_ms,10_000);assert.equal(running.human_wait_ms,10_000);assert.equal(running.checkpoint_due,true);
  saveFixtureSession(root,{...base,recorded_at:at(20),active_action:null});
  const path=join(root,'.gdd/sessions/events.jsonl');
  const events=readFileSync(path,'utf8').trim().split('\n').map(JSON.parse);
  events.at(-1).payload.result.finished_action=action;
  const valid=events.map(JSON.stringify).join('\n')+'\n';writeFileSync(path,valid);
  const finished=gdd(root,['session','status','--session',id],at(30));
  assert.equal(finished.elapsed_working_ms,10_000);assert.equal(finished.human_wait_ms,20_000);
  for(const mutate of [rows=>delete rows.at(-1).payload.result.finished_action,rows=>rows[1].payload.record.active_action.started_at='unknown',rows=>{rows[1].timestamp=at(25);rows[1].payload.record.recorded_at=at(25);}]) {
    const rows=JSON.parse(JSON.stringify(events));mutate(rows);writeFileSync(path,rows.map(JSON.stringify).join('\n')+'\n');
    const unknown=gdd(root,['session','status','--session',id],at(30));
    assert.equal(unknown.timing,'unknown',JSON.stringify(unknown));assert.equal(unknown.remaining_ms,null);
  }
  writeFileSync(path,valid);
  assert.equal(gdd(root,['session','status','--session',id],at(30)).elapsed_working_ms,10_000);
  assert.ok(initial);
});

// verifies: B-da39e2e2
test("unknown timing names the goal journal and the reason in session status, next and handoff", () => {
  const root = fixture(); const id = start(root);
  const journal = ".gdd/goals/GOAL-2026-10-clock/events.jsonl";
  writeFileSync(join(root, journal), JSON.stringify({ type: "decision.requested", timestamp: NOW, payload: { node_id: "DEC-0001", routing: "elsewhere" } }) + "\n");
  const status = gdd(root, ["session", "status", "--session", id]);
  assert.equal(status.timing, "unknown");
  assert.equal(status.goal_journal, journal);
  assert.match(status.cause, /decision request routing is unreadable/);
  const next = gdd(root, ["next", "--goal", "clock", "--json"]);
  assert.equal(next.reason, "session_time_unknown");
  assert.equal(next.goal_journal, journal);
  assert.match(next.cause, /decision request routing is unreadable/);
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-10-clock/graph.json"), JSON.stringify({ nodes: [], criteria: [], constraints: [] }));
  const handoff = gdd(root, ["handoff", "--goal", "clock", "--json"]);
  assert.equal(handoff.checkpoint?.goal_journal, journal, JSON.stringify(handoff).slice(0, 600));
  assert.match(handoff.checkpoint.cause, /decision request routing is unreadable/);
});

// verifies: B-b65aa9ac
test("a nested certifier's certify run is admitted again for a retry, only from the delegated process", () => {
  const root = fixture(); const id = start(root);
  const base = { workspace: root, processRoot: fileURLToPath(new URL("..", import.meta.url)), now: NOW, nowReadMs: Date.now(), flags: new Map([["now", [NOW]]]), actor: "tester", intent: "nested certify retry", dryRun: false };
  const goal = "GOAL-2026-10-clock";
  const saved = { id: process.env.GDD_SESSION_ID, action: process.env.GDD_SESSION_ACTION };
  try {
    withSessionAction(base, goal, { command: "run", role: "certifier", subject: goal }, (env) => {
      process.env.GDD_SESSION_ID = env.GDD_SESSION_ID; process.env.GDD_SESSION_ACTION = env.GDD_SESSION_ACTION;
      const attempt = () => withSessionAction(base, goal, { command: "certify run", subject: goal }, () => "ok");
      assert.equal(attempt(), "ok");
      assert.equal(attempt(), "ok", "the retry attempt must be admitted under the same action");
      const realPid = process.pid;
      Object.defineProperty(process, "pid", { value: realPid + 1, configurable: true });
      try { assert.throws(attempt, { code: "session_busy" }); } finally { Object.defineProperty(process, "pid", { value: realPid, configurable: true }); }
    });
  } finally {
    for (const [k, v] of [["GDD_SESSION_ID", saved.id], ["GDD_SESSION_ACTION", saved.action]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
