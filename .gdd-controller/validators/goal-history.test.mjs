// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, symlinkSync, copyFileSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateAgainst } from "../lib/schema.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
function args(root, command) { return [controller, "--workspace", root, "--actor", "history-tester", ...command]; }
function run(root, command) {
  const result = spawnSync(process.execPath, args(root, command), { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}
function fixture(t) {
  const root = fixtureDir("goal-history-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  assert.equal(run(root, ["init"]).ok, true);
  const started = run(root, ["goal", "start", "--title", "History repair", "--outcome", "History remains traceable", "--success", "History is preserved", "--legacy-source", "history fixture", "--approved-by", "Test Approver"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  const directory = join(root, ".gdd/goals", goal);
  return { root, goal, directory, eventsPath: join(directory, "events.jsonl") };
}
function history(path) { return readFileSync(path, "utf8").trim().split("\n").map(JSON.parse); }
function corrupt(f) {
  for (let i = 0; i < 3; i++) assert.equal(run(f.root, ["evidence", "record", "--goal", f.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", `proof ${i}`]).ok, true);
  const events = history(f.eventsPath);
  events[events.length - 1].id = events[events.length - 2].id;
  writeFileSync(f.eventsPath, events.map(JSON.stringify).join("\n") + "\n");
  return events;
}
function bytes(f) { return ["events.jsonl", "graph.json", "goal.json", "goal.md"].map(name => readFileSync(join(f.directory, name), "utf8")); }
function terminal(f, status) {
  const path = join(f.directory, "goal.json"), goal = JSON.parse(readFileSync(path));
  goal.status = status;
  writeFileSync(path, JSON.stringify(goal));
  const events = history(f.eventsPath);
  events.push({ ...events[0], id: "EVT-000100", type: `goal.${status}`, operation_id: `terminal-${status}`, payload: { approved_by: "fixture reviewer", reviewed: "historic acceptance", preserved_statements: [] } });
  writeFileSync(f.eventsPath, events.map(JSON.stringify).join("\n") + "\n");
}
function faultController(f, mutation) {
  const directory = join(f.root, "fault-controller");
  mkdirSync(directory);
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  for (const name of ["lib", "validators", "schemas", "capabilities", "controller", "manifests", "interfaces"]) {
    const src = join(processRoot, name);
    if (existsSync(src)) symlinkSync(src, join(directory, name), process.platform === "win32" ? "junction" : "dir");
  }
  const commandsDir = join(directory, "commands");
  mkdirSync(commandsDir);
  for (const entry of readdirSync(join(processRoot, "commands"))) {
    if (entry === "goals-graph.mjs") continue;
    copyFileSync(join(processRoot, "commands", entry), join(commandsDir, entry));
  }
  const graphPath = join(processRoot, "commands/goals-graph.mjs");
  const source = readFileSync(graphPath, "utf8");
  const hook = 'return tx.commit("goal.event-ids-repaired", { mappings: repair.mappings });';
  assert.equal(source.split(hook).length, 2);
  writeFileSync(join(commandsDir, "goals-graph.mjs"), source.replace(hook, `${mutation}\n${hook}`));
  const path = join(directory, "gdd.mjs");
  writeFileSync(path, readFileSync(controller, "utf8"));
  return path;
}
function parallel(root, command) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args(root, command), { env: { ...process.env, GDD_GATES_RUNNING: "1" } });
    let stdout = "", stderr = "";
    child.stdout.on("data", data => stdout += data);
    child.stderr.on("data", data => stderr += data);
    child.on("error", reject);
    child.on("close", code => { try { const result = JSON.parse(stdout); assert.equal(code, 0, stdout + stderr); resolve(result); } catch (error) { reject(error); } });
  });
}

function fullSessionReport(f, { embedded = true } = {}) {
  const now = new Date().toISOString();
  const started = run(f.root, ["session", "start", "--goal", f.goal, "--interval-seconds", "1", "--approved-by", "Fixture human", "--now", now]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const report = run(f.root, ["session", "report", "--session", started.event.session_id, "--full", "--now", new Date(Date.parse(now) + 2000).toISOString()]);
  assert.equal(report.applied, true, JSON.stringify(report));
  const path = join(f.root, ".gdd/sessions/events.jsonl");
  const records = history(path);
  if (!embedded) return { path, records, report: records.at(-1) };
  // An older controller stored the whole --full result, goal records included.
  const { session, goals, overrun_action, full_record, continuation, records: snapshots } = report;
  records.at(-1).payload.result = { session, goals, overrun_action, full_record, continuation, records: snapshots };
  writeFileSync(path, records.map(JSON.stringify).join("\n") + "\n");
  return { path, records, report: records.at(-1) };
}

// verifies: B-4a15e7e4
test("full controller session-report event definitions allow repair without changing the historical snapshot", t => {
  for (const status of ["active", "satisfied", "accepted"]) {
    const f = fixture(t);
    corrupt(f);
    if (status !== "active") terminal(f, status);
    const snapshot = fullSessionReport(f), sessionBytes = readFileSync(snapshot.path, "utf8"), before = bytes(f);
    const command = ["goal", "repair-event-ids", "--goal", f.goal];
    const dry = run(f.root, [...command, "--dry-run"]);
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.equal(dry.event.payload.mappings.length, 1);
    assert.deepEqual(bytes(f), before);
    const result = run(f.root, command);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.event.payload.mappings, dry.event.payload.mappings);
    if (status === "active") assert.deepEqual(JSON.parse(bytes(f)[1]), JSON.parse(before[1]));
    else assert.deepEqual(bytes(f).slice(1), before.slice(1));
    assert.equal(readFileSync(snapshot.path, "utf8"), sessionBytes);
    const oldEvents = before[0].trim().split("\n").map(JSON.parse), after = history(f.eventsPath);
    assert.deepEqual(after.slice(0, -1).map((event, index) => ({ ...event, id: oldEvents[index].id })), oldEvents);
  }
});

// verifies: B-4a15e7e4
test("full session-report recognition retains nested references and refuses unknown or malformed snapshot forms", t => {
  for (const fault of ["payload-link", "nested-id", "graph-link", "result-link", "wrong-intent", "wrong-type", "wrong-file", "extra-result", "extra-snapshot", "unknown-event", "malformed-event", "wrong-goal", "operation", "load-error"]) {
    const f = fixture(t), events = corrupt(f), id = events.at(-1).id;
    const snapshot = fullSessionReport(f), report = snapshot.report, embedded = report.payload.result.records[0];
    if (fault === "payload-link") embedded.events[0].payload.nested = { event_ref: id };
    if (fault === "nested-id") embedded.events[0].payload.nested = { id };
    if (fault === "graph-link") embedded.graph.nodes[0].attributes.event_ref = id;
    if (fault === "result-link") report.payload.result.goals[0].event_ref = id;
    if (fault === "wrong-intent") report.payload.intent = 'session report [["full",["unknown"]]]';
    if (fault === "wrong-type") report.type = "session.resumed";
    if (fault === "extra-result") report.payload.result.unknown = true;
    if (fault === "extra-snapshot") embedded.unknown = true;
    if (fault === "unknown-event") embedded.events[0].unknown = true;
    if (fault === "malformed-event") delete embedded.events[0].operation_id;
    if (fault === "wrong-goal") embedded.events[0].goal_id = "GOAL-2026-10-other";
    if (fault === "operation") embedded.events.at(-1).operation_id = embedded.events[0].operation_id;
    if (fault === "load-error") embedded.errors.push("unreadable historical event");
    if (fault === "wrong-file") {
      writeFileSync(join(f.root, ".gdd/unknown.json"), JSON.stringify(report));
    } else writeFileSync(snapshot.path, snapshot.records.map(JSON.stringify).join("\n") + "\n");
    const before = bytes(f), sessionBytes = readFileSync(snapshot.path, "utf8");
    const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
    const unsafe = ["extra-result", "extra-snapshot", "unknown-event", "malformed-event", "wrong-goal", "operation", "load-error"].includes(fault);
    assert.equal(result.code, unsafe ? "history_repair_unsafe" : "ambiguous_event_reference", fault + JSON.stringify(result));
    assert.deepEqual(bytes(f), before, fault);
    assert.equal(readFileSync(snapshot.path, "utf8"), sessionBytes, fault);
    assert.equal(existsSync(join(f.directory, ".write.lock")), false);
  }
});

// verifies: B-4a15e7e4, B-3f609048
test("a bounded session report defines no embedded events, so event-id repair proceeds and leaves the session log alone", t => {
  const f = fixture(t);
  corrupt(f);
  const snapshot = fullSessionReport(f, { embedded: false });
  assert.deepEqual(Object.keys(snapshot.report.payload.result).sort(), ["continuation", "full_record", "goal_ids", "omitted", "overrun_action", "session"]);
  const sessionBytes = readFileSync(snapshot.path, "utf8");
  const valid = snapshot.report.payload.result.omitted;
  // A malformed bounded form is not recognized, and repair refuses it unchanged.
  for (const omitted of [{ goals: 1 }, { goals: 1, records: 1, bytes: 3 }, { goals: 1, records: 1, extra: 0 }]) {
    snapshot.report.payload.result.omitted = omitted;
    writeFileSync(snapshot.path, snapshot.records.map(JSON.stringify).join("\n") + "\n");
    const before = readFileSync(snapshot.path, "utf8");
    assert.equal(run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]).code, "history_repair_unsafe", JSON.stringify(omitted));
    assert.equal(readFileSync(snapshot.path, "utf8"), before);
  }
  snapshot.report.payload.result.omitted = valid;
  writeFileSync(snapshot.path, snapshot.records.map(JSON.stringify).join("\n") + "\n");
  assert.equal(readFileSync(snapshot.path, "utf8"), sessionBytes);
  const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(readFileSync(snapshot.path, "utf8"), sessionBytes);
});

// verifies: B-6bf0f408, B-af322682
test("concurrent same-goal evidence retains every node and unique event and operation identities", async t => {
  const f = fixture(t);
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => parallel(f.root, ["evidence", "record", "--goal", f.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", `concurrent proof ${i}`])));
  assert.ok(results.every(result => result.applied));
  const events = history(f.eventsPath);
  assert.equal(new Set(events.map(event => event.id)).size, events.length);
  assert.equal(new Set(events.map(event => event.operation_id)).size, events.length);
  const graph = JSON.parse(readFileSync(join(f.directory, "graph.json")));
  assert.equal(graph.nodes.filter(node => node.type === "evidence").length, 8);
  assert.equal(new Set(graph.nodes.map(node => node.id)).size, graph.nodes.length);
  assert.equal(existsSync(join(f.directory, ".write.lock")), false);
});

// verifies: B-4a15e7e4, B-cc86ebf2, B-af322682
test("audit detects duplicate IDs; dry run and repair preserve all history and links, and replay writes nothing", t => {
  const f = fixture(t), before = corrupt(f);
  const audit = run(f.root, ["audit", "--goal", f.goal]);
  assert.ok(audit.goals[0].checks.find(check => check.id === "graph_integrity").errors.includes("duplicate event IDs"));
  const original = bytes(f);
  const command = ["goal", "repair-event-ids", "--goal", f.goal];
  const dry = run(f.root, [...command, "--dry-run"]);
  assert.equal(dry.dry_run, true);
  assert.deepEqual(bytes(f), original);
  const result = run(f.root, command);
  assert.equal(result.ok, true, JSON.stringify(result));
  const after = history(f.eventsPath);
  assert.equal(after.length, before.length + 1);
  assert.equal(new Set(after.map(event => event.id)).size, after.length);
  for (let i = 0; i < before.length; i++) {
    assert.deepEqual({ ...after[i], id: before[i].id }, before[i]);
    if (i !== before.length - 1) assert.equal(after[i].id, before[i].id);
  }
  assert.deepEqual(JSON.parse(bytes(f)[1]), JSON.parse(original[1]));
  assert.equal(result.event.payload.mappings[0].operation_id, before.at(-1).operation_id);
  const repairedBytes = bytes(f);
  assert.equal(run(f.root, command).replayed, true);
  assert.deepEqual(bytes(f), repairedBytes);
  const integrity = run(f.root, ["audit", "--goal", f.goal]).goals[0].checks.find(check => check.id === "graph_integrity");
  assert.equal(integrity.passed, true, JSON.stringify(integrity));
});

// verifies: B-4a15e7e4
test("repair refuses referenced duplicate identities without any write and releases its lock", t => {
  const f = fixture(t), events = corrupt(f);
  const graphPath = join(f.directory, "graph.json"), graph = JSON.parse(readFileSync(graphPath));
  graph.nodes.find(node => node.type === "evidence").attributes.references = [`events.jsonl#${events.at(-1).id}`];
  writeFileSync(graphPath, JSON.stringify(graph));
  const before = bytes(f);
  const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
  assert.equal(result.code, "ambiguous_event_reference");
  assert.deepEqual(bytes(f), before);
  assert.equal(existsSync(join(f.directory, ".write.lock")), false);
});

// verifies: B-4a15e7e4
test("repair scopes release composition baseline event IDs to validated goal keys", t => {
  for (const namespace of ["GOAL-2026-10-foreign-history", "target", "unknown", "GOAL-invalid"]) {
    const f = fixture(t), events = corrupt(f);
    const goalId = namespace === "target" ? f.goal : namespace;
    const release = {
      schema_version: "1.0", id: "REL-2026-10-history", name: "History release",
      goal_ids: [namespace === "GOAL-2026-10-foreign-history" ? namespace : f.goal], status: "planned", created_at: events[0].timestamp,
      composition_evidence: [{ summary: "Composition proof", verdict: "pass", references: [],
        baseline: { [goalId]: events.at(-1).id }, fingerprint: "a".repeat(64),
        recorded_by: "history-tester", recorded_at: events[0].timestamp }],
    };
    assert.deepEqual(validateAgainst(fileURLToPath(new URL("../", import.meta.url)), "release.schema.json", release), []);
    const path = join(f.root, ".gdd/releases/history.json");
    writeFileSync(path, JSON.stringify(release));
    const before = bytes(f), releaseBytes = readFileSync(path, "utf8");
    const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
    if (namespace === "GOAL-2026-10-foreign-history") assert.equal(result.ok, true, JSON.stringify(result));
    else { assert.equal(result.code, "ambiguous_event_reference", JSON.stringify(result)); assert.deepEqual(bytes(f), before); }
    assert.equal(readFileSync(path, "utf8"), releaseBytes);
  }
});

// verifies: B-4a15e7e4
test("repair scopes embedded session-history goal events and retains target and malformed ambiguity", t => {
  for (const namespace of ["GOAL-2026-10-foreign-history", "target", null, "GOAL-invalid", ["GOAL-2026-10-foreign-history"]]) {
    const f = fixture(t), events = corrupt(f);
    const started = run(f.root, ["session", "start", "--approved-by", "fixture reviewer"]);
    assert.equal(started.ok, true, JSON.stringify(started));
    const path = join(f.root, ".gdd/sessions/events.jsonl"), records = history(path);
    const embedded = { ...events.at(-1), goal_id: namespace === "target" ? f.goal : namespace };
    records.at(-1).payload.result.goals = [{ event: embedded }];
    assert.deepEqual(validateAgainst(fileURLToPath(new URL("../", import.meta.url)), "session-event.schema.json", records.at(-1)), []);
    writeFileSync(path, records.map(JSON.stringify).join("\n") + "\n");
    const before = bytes(f), sessionBytes = readFileSync(path, "utf8");
    const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
    if (namespace === "GOAL-2026-10-foreign-history") assert.equal(result.ok, true, JSON.stringify(result));
    else { assert.equal(result.code, "ambiguous_event_reference", JSON.stringify(result)); assert.deepEqual(bytes(f), before); }
    assert.equal(readFileSync(path, "utf8"), sessionBytes);
  }
});

// verifies: B-4a15e7e4
test("reviewer and run logs under gitignored operational output do not block repair", t => {
  for (const root of ["reviews", "runs"]) {
    const f = fixture(t), events = corrupt(f), id = events.at(-1).id;
    const directory = join(f.root, ".gdd", root, f.goal);
    mkdirSync(directory, { recursive: true });
    const log = { request: { request_id: "REQ-0001" }, stdout: `reviewed ${id}`, stderr: `warning: saw ${id} twice`, exit_code: 0 };
    writeFileSync(join(directory, "REQ-0001.report.json"), JSON.stringify(log));
    const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
    assert.equal(result.ok, true, root + JSON.stringify(result));
    const ids = history(f.eventsPath).map(event => event.id);
    assert.equal(new Set(ids).size, ids.length, JSON.stringify(ids));
    assert.deepEqual(result.event.payload.mappings.map(mapping => mapping.from), [id]);
  }
});

// verifies: B-4a15e7e4
test("a non-JSON snapshot in the session reconciliation archive does not block repair", t => {
  const f = fixture(t), events = corrupt(f), id = events.at(-1).id;
  const directory = join(f.root, ".gdd", "sessions", "reconciled", "RECON-" + "a".repeat(24), "snapshots", "SESSION-" + "b".repeat(24));
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "c".repeat(64) + ".json"), `<<<<<<< HEAD\n{"id": "${id}"}\n=======\n{}\n>>>>>>> theirs\n`);
  const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const ids = history(f.eventsPath).map(event => event.id);
  assert.equal(new Set(ids).size, ids.length, JSON.stringify(ids));
  assert.deepEqual(result.event.payload.mappings.map(mapping => mapping.from), [id]);
});

// verifies: B-4a15e7e4
test("archived journals and manifests beside reconciled snapshots are still scanned for references", t => {
  const recon = "RECON-" + "a".repeat(24) + "/";
  for (const [name, encode] of [[recon + "journals/" + "d".repeat(64) + ".jsonl", record => JSON.stringify(record) + "\n"], [recon + "manifest.json", JSON.stringify], [recon + "snapshots.json", JSON.stringify], ["snapshots/x.json", JSON.stringify]]) {
    const f = fixture(t), events = corrupt(f), id = events.at(-1).id;
    const path = join(f.root, ".gdd", "sessions", "reconciled", name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, encode({ reference: { goal_id: f.goal, event_id: id } }));
    const before = bytes(f);
    const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
    assert.equal(result.code, "ambiguous_event_reference", name + JSON.stringify(result));
    assert.deepEqual(bytes(f), before);
  }
});

// verifies: B-4a15e7e4
test("foreign goal namespaces do not hide qualified target references or malformed nested scopes", t => {
  for (const reference of ["qualified", "nested", "target", "baseline", "array", "unknown"]) {
    const f = fixture(t), events = corrupt(f), id = events.at(-1).id;
    const record = { goal_id: "GOAL-2026-10-foreign-history" };
    if (reference === "qualified") record.event_ref = `.gdd/goals/${f.goal}/events.jsonl#${id}`;
    if (reference === "nested") record.reference = { goal_id: "GOAL-invalid", event_id: id };
    if (reference === "target") record.reference = { goal_id: f.goal, event_id: id };
    if (reference === "baseline") record.baseline = { "GOAL-2026-10-foreign-history": { event_id: id } };
    if (reference === "array") record.baseline = { "GOAL-2026-10-foreign-history": [id] };
    if (reference === "unknown") record.baseline = { unknown: id };
    writeFileSync(join(f.root, ".gdd/external.json"), JSON.stringify(record));
    const before = bytes(f);
    const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
    assert.equal(result.code, "ambiguous_event_reference", JSON.stringify(result));
    assert.deepEqual(bytes(f), before);
  }
});

// verifies: B-4a15e7e4
test("repair refuses unknown event forms and duplicate operation identities, leaving history intact", t => {
  for (const kind of ["unknown", "operation"]) {
    const f = fixture(t), events = corrupt(f);
    if (kind === "unknown") events.at(-1).unexpected = true;
    else events.at(-1).operation_id = events.at(-2).operation_id;
    writeFileSync(f.eventsPath, events.map(JSON.stringify).join("\n") + "\n");
    const before = bytes(f);
    assert.equal(run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]).code, "history_repair_unsafe");
    assert.deepEqual(bytes(f), before);
  }
});

// verifies: B-4a15e7e4, B-fc68591f
test("repair rolls back original events and snapshots if the repair event cannot append", t => {
  const f = fixture(t);
  corrupt(f);
  const before = bytes(f);
  const preload = join(f.root, "fail-append.mjs");
  writeFileSync(preload, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const original = fs.writeFileSync; fs.writeFileSync = (...args) => { if (args[2]?.flag === 'a') { const error = new Error('injected append failure'); error.code = 'EIO'; throw error; } return original(...args); }; syncBuiltinESMExports();`);
  const result = spawnSync(process.execPath, ["--import", preload, ...args(f.root, ["goal", "repair-event-ids", "--goal", f.goal])], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.deepEqual(bytes(f), before);
  assert.equal(existsSync(join(f.directory, ".write.lock")), false);
});

// verifies: B-4a15e7e4, B-af322682
test("explicit repair operation replays after later writes and structured references in other records refuse", t => {
  const f = fixture(t);
  corrupt(f);
  const command = ["goal", "repair-event-ids", "--goal", f.goal, "--operation-id", "repair-explicit-identity"];
  assert.equal(run(f.root, command).applied, true);
  assert.equal(run(f.root, ["evidence", "record", "--goal", f.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "later proof"]).ok, true);
  const before = bytes(f);
  assert.equal(run(f.root, command).replayed, true);
  assert.deepEqual(bytes(f), before);
  const second = fixture(t), events = corrupt(second);
  writeFileSync(join(second.root, ".gdd", "external.json"), JSON.stringify({ references: [{ path: `events.jsonl#${events.at(-1).id}` }] }));
  const original = bytes(second);
  assert.equal(run(second.root, ["goal", "repair-event-ids", "--goal", second.goal]).code, "ambiguous_event_reference");
  assert.deepEqual(bytes(second), original);
});

// verifies: B-4a15e7e4, B-af322682
test("satisfied and accepted maintenance preserves snapshot bytes, acceptance and exact historic payloads", t => {
  for (const status of ["satisfied", "accepted"]) {
    const f = fixture(t);
    corrupt(f);
    terminal(f, status);
    const before = bytes(f), events = history(f.eventsPath);
    const command = ["goal", "repair-event-ids", "--goal", f.goal, "--operation-id", "terminal-repair-identity"];
    const expected = [{ index: events.length - 2, operation_id: events.at(-2).operation_id, from: events.at(-2).id, to: "EVT-000101" }];
    const dry = run(f.root, [...command, "--dry-run"]);
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.deepEqual(dry.event.payload.mappings, expected);
    assert.deepEqual(bytes(f), before);
    const result = run(f.root, command);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.event.payload.mappings, expected);
    assert.equal(result.event.id, "EVT-000102");
    assert.deepEqual(bytes(f).slice(1), before.slice(1));
    const after = history(f.eventsPath);
    assert.deepEqual(after.slice(0, -1), events.map((event, index) => index === events.length - 2 ? { ...event, id: "EVT-000101" } : event));
    const repaired = bytes(f);
    assert.equal(run(f.root, command).replayed, true);
    assert.deepEqual(bytes(f), repaired);
    const unique = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
    assert.equal(unique.applied, false);
    assert.deepEqual(bytes(f), repaired);
    assert.equal(run(f.root, ["evidence", "record", "--goal", f.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "later terminal proof"]).ok, true);
    const later = bytes(f);
    assert.equal(run(f.root, command).replayed, true);
    assert.deepEqual(bytes(f), later);
  }
});

// verifies: B-4a15e7e4, B-79881a88
test("terminal maintenance refuses unrelated mutations even with the repair event name", t => {
  const mutations = [
    'tx.startedStatus = "active";',
    'tx.commit = (type, payload) => tx.commitLocked("evidence.recorded", payload);',
    'tx.goal.outcome = "changed outcome";',
    'tx.goal.status = "active";',
    'tx.goal.constraints.push({ id: "CON-0099", statement: "changed promise" });',
    'tx.graph.nodes[0].title = "changed graph";',
    'tx.graph.nodes.find(node => node.type === "evidence").attributes.summary = "changed evidence";',
    'tx.events.at(-1).payload.approved_by = "changed acceptance";',
    'tx.events[0].actor = "changed historic actor";',
    'repair.mappings[0].to = "EVT-009999";',
    'context.command = "evidence record";',
    'tx.commit = (type, payload) => tx.commitLocked(type, payload, [{ path: "unrelated", text: "mutation" }]);',
  ];
  for (const status of ["satisfied", "accepted"]) for (const mutation of mutations) {
    const f = fixture(t);
    corrupt(f);
    terminal(f, status);
    const before = bytes(f), alteredController = faultController(f, mutation);
    const result = spawnSync(process.execPath, [alteredController, ...args(f.root, ["goal", "repair-event-ids", "--goal", f.goal]).slice(1)], { encoding: "utf8" });
    assert.equal(JSON.parse(result.stdout).code, "history_repair_unsafe", mutation + result.stdout + result.stderr);
    assert.deepEqual(bytes(f), before);
    assert.equal(existsSync(join(f.directory, ".write.lock")), false);
  }
});

// verifies: B-4a15e7e4, B-79881a88
test("repair does not admit cancelled or migrated writes or ordinary terminal commands", t => {
  for (const status of ["satisfied", "accepted", "cancelled", "migrated"]) {
    const f = fixture(t);
    corrupt(f);
    terminal(f, status);
    const before = bytes(f);
    if (["cancelled", "migrated"].includes(status)) {
      for (const flags of [[], ["--dry-run"]]) assert.equal(run(f.root, ["goal", "repair-event-ids", "--goal", f.goal, ...flags]).code, "goal_immutable");
    }
    assert.equal(run(f.root, ["decide", "request", "--goal", f.goal, "--question", "Ordinary request", "--option", "a", "--option", "b", "--trigger", "authority_expansion_or_external_commitment"]).code, "goal_immutable");
    assert.deepEqual(bytes(f), before);
  }
});

// verifies: B-4a15e7e4, B-fc68591f
test("terminal repair retains rollback, reference and unknown-input refusals", t => {
  for (const status of ["satisfied", "accepted"]) for (const fault of ["append", "reference", "unknown", "operation"]) {
    const f = fixture(t);
    corrupt(f);
    terminal(f, status);
    const events = history(f.eventsPath);
    if (fault === "reference") writeFileSync(join(f.root, ".gdd", "external.json"), JSON.stringify({ event_ref: events.at(-2).id }));
    if (fault === "unknown") events.at(-2).unexpected = true;
    if (fault === "operation") events.at(-2).operation_id = events.at(-3).operation_id;
    writeFileSync(f.eventsPath, events.map(JSON.stringify).join("\n") + "\n");
    const before = bytes(f);
    if (fault === "append") {
      const preload = join(f.root, "fail-append.mjs");
      writeFileSync(preload, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const original = fs.writeFileSync; fs.writeFileSync = (...args) => { if (args[2]?.flag === 'a') throw new Error('injected append failure'); return original(...args); }; syncBuiltinESMExports();`);
      const result = spawnSync(process.execPath, ["--import", preload, ...args(f.root, ["goal", "repair-event-ids", "--goal", f.goal])], { encoding: "utf8" });
      assert.notEqual(result.status, 0);
    } else {
      const result = run(f.root, ["goal", "repair-event-ids", "--goal", f.goal]);
      assert.equal(result.code, fault === "reference" ? "ambiguous_event_reference" : "history_repair_unsafe", JSON.stringify(result));
    }
    assert.deepEqual(bytes(f), before);
    assert.equal(existsSync(join(f.directory, ".write.lock")), false);
  }
});

/** A process id that no longer runs, for a lock left by a writer that crashed. */
function exitedPid() {
  return spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
}

function evidence(f, summary) {
  return run(f.root, ["evidence", "record", "--goal", f.goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", summary]);
}

// verifies: B-6bf0f408
test("a goal write lock abandoned by a crashed writer, in the current or the older form, is recovered by the next writer", t => {
  const f = fixture(t), lock = join(f.directory, ".write.lock");
  writeFileSync(lock, `${exitedPid()}\n`);
  assert.equal(evidence(f, "after a current-form crash").applied, true);
  assert.equal(existsSync(lock), false);
  // An older controller wrote a bare pid; once settled, a dead owner's lock is recovered too.
  writeFileSync(lock, exitedPid());
  const settled = new Date(Date.now() - 5000);
  utimesSync(lock, settled, settled);
  assert.equal(evidence(f, "after an older-form crash").applied, true);
  assert.equal(existsSync(lock), false);
});

// verifies: B-6bf0f408
test("a goal write lock held by a live older controller, or behind a reclaim guard left by a crash, refuses goal_busy and is kept", t => {
  const f = fixture(t), lock = join(f.directory, ".write.lock");
  writeFileSync(lock, String(process.pid));
  const settled = new Date(Date.now() - 5000);
  utimesSync(lock, settled, settled);
  const live = evidence(f, "never written");
  assert.equal(live.code, "goal_busy", JSON.stringify(live));
  assert.equal(readFileSync(lock, "utf8"), String(process.pid));
  const dead = `${exitedPid()}\n`;
  writeFileSync(lock, dead);
  writeFileSync(`${lock}.reclaim`, `${exitedPid()}\n`);
  const guarded = evidence(f, "never written");
  assert.equal(guarded.code, "goal_busy", JSON.stringify(guarded));
  assert.equal(guarded.details.reclaim_guard, `${lock}.reclaim`);
  assert.equal(readFileSync(lock, "utf8"), dead, "only the guard holder may remove a dead lock");
});
