// Process designer: Rodney Willis
// `session continue` starts the next stretch at the interval with no approver
// once the continuation report is written, and refuses while a person is awaited.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
// The landing fixture certifies with --manual; it must not inherit an orchestrator's pinned certification.
delete process.env.GDD_CERTIFICATION_CONFIG;

function run(root, command) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "continue-tester", ...command], { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

function fixture() {
  const root = fixtureDir("session-continue-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  assert.equal(run(root, ["init"]).ok, true);
  const goal = run(root, ["goal", "start", "--title", "Continue", "--outcome", "It continues", "--success", "It continues", "--legacy-source", "continue fixture", "--approved-by", "Test Approver"]).goal_id;
  const now = Date.now();
  const started = run(root, ["session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Fixture human", "--now", new Date(now).toISOString()]);
  assert.equal(started.ok, true, JSON.stringify(started));
  return { root, goal, session: started.event.session_id, later: new Date(now + 3700 * 1000).toISOString() };
}

// verifies: B-ebfa5577, B-c058c646, B-db2faf51
test("session continue refuses before the report, then starts a stretch naming no approver and the report", () => {
  const f = fixture();
  const early = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(early.ok, false);
  assert.equal(early.code, "report_required");
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  const done = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const record = done.event.payload.record;
  assert.equal(record.approved_by, null);
  assert.equal(record.stretch, 2);
  assert.equal(record.state, "running");
  assert.equal(record.continuation.actor, "continue-tester");
  assert.equal(record.continuation.report_reference, `${f.session}:1`);
});

// verifies: B-ebfa5577, B-c058c646, B-db2faf51
test("session continue refuses while every goal waits on a person", () => {
  const f = fixture();
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  const raised = run(f.root, ["decide", "request", "--goal", f.goal, "--trigger", "destructive_or_irreversible_effect", "--question", "Which?", "--option", "a", "--option", "b"]);
  assert.equal(raised.ok, true, JSON.stringify(raised));
  const refused = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "person_waiting");
});

// verifies: B-ebfa5577
test("next after the report ends the session when every live goal waits on a person", () => {
  const f = fixture();
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  assert.equal(run(f.root, ["decide", "request", "--goal", f.goal, "--trigger", "destructive_or_irreversible_effect", "--question", "Which?", "--option", "a", "--option", "b"]).ok, true);
  const next = run(f.root, ["next", "--goal", f.goal, "--now", f.later]);
  assert.notEqual(next.action, "session_continue", JSON.stringify(next));
  assert.equal(next.human_authorization_required, true);
  assert.equal(next.session.end, true);
});

// verifies: B-ebfa5577
// verifies: B-db2faf51
test("next at the interval names session report, then session continue, with no person needed", () => {
  const f = fixture();
  const due = run(f.root, ["next", "--goal", f.goal, "--now", f.later]);
  assert.equal(due.action, "checkpoint_report");
  assert.match(due.run, /session report --session/);
  assert.equal(due.session.end, false);
  run(f.root, ["session", "report", "--session", f.session, "--now", f.later]);
  const waiting = run(f.root, ["next", "--goal", f.goal, "--now", f.later]);
  assert.equal(waiting.action, "session_continue");
  assert.match(waiting.run, /session continue --session/);
  assert.equal(waiting.session.end, false);
});

function secondGoal(f) {
  const started = run(f.root, ["goal", "start", "--title", "Second", "--outcome", "It also continues", "--success", "It also continues", "--legacy-source", "second continue fixture", "--approved-by", "Test Approver"]);
  assert.ok(started.goal_id, JSON.stringify(started));
  return started.goal_id;
}

function raise(f) {
  const raised = run(f.root, ["decide", "request", "--goal", f.goal, "--trigger", "destructive_or_irreversible_effect", "--question", "Which?", "--option", "a", "--option", "b"]);
  assert.equal(raised.ok, true, JSON.stringify(raised));
}

// verifies: B-ebfa5577, B-c058c646
// verifies: B-db2faf51
test("a paused goal offers no action: with the other goal on a person, next ends and continue refuses (FIND-0069)", () => {
  const f = fixture();
  const other = secondGoal(f);
  const paused = run(f.root, ["goal", "pause", "--goal", other, "--reason", "Paused for the fixture"]);
  assert.equal(paused.ok, true, JSON.stringify(paused));
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  raise(f);
  const next = run(f.root, ["next", "--goal", f.goal, "--now", f.later]);
  assert.equal(next.human_authorization_required, true, JSON.stringify(next));
  assert.notEqual(next.action, "session_continue", JSON.stringify(next));
  const refused = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(refused.code, "person_waiting", JSON.stringify(refused));
});

// verifies: B-ebfa5577
// verifies: B-db2faf51
test("session continue proceeds while one goal waits and another can still take work", () => {
  const f = fixture();
  const other = secondGoal(f);
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  raise(f);
  const done = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.event.payload.record.goal_ids, [f.goal, other]);
});

// verifies: B-ebfa5577
// verifies: B-db2faf51
test("session continue refuses when the only goal not waiting is already finished", () => {
  const f = fixture();
  const other = secondGoal(f);
  const cancelled = run(f.root, ["goal", "cancel", "--goal", other, "--approved-by", "Fixture human", "--reason", "Finished before the interval ends"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  raise(f);
  const refused = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(refused.code, "person_waiting", JSON.stringify(refused));
  assert.deepEqual(refused.details.waiting_goals, [f.goal]);
});

// verifies: B-b65aa9ac
// verifies: B-a10f3dfd
test("next holds only the goal waiting on a person, names what waits, and offers the other goal's work", () => {
  const f = fixture();
  const other = secondGoal(f);
  raise(f);
  const held = run(f.root, ["next", "--goal", f.goal]);
  assert.equal(held.goal_id, other, JSON.stringify(held));
  assert.equal(held.holds.goal_id, f.goal);
  assert.equal(held.holds.waiting_on, "a person");
  assert.match(held.holds.node_ids[0], /^DEC-/);
  assert.equal(held.session.end, false);
  assert.match(held.run, new RegExp(other));
});

// verifies: B-b65aa9ac
// verifies: B-a10f3dfd
test("next ends the session when the goal waits on a person and no other goal can take work", () => {
  const f = fixture();
  raise(f);
  const alone = run(f.root, ["next", "--goal", f.goal]);
  assert.equal(alone.goal_id, f.goal);
  assert.equal(alone.holds, undefined);
  assert.equal(alone.session.end, true);
});

// verifies: B-ebfa5577
// verifies: B-db2faf51
test("session continue proceeds when the only goal not waiting is satisfied but still owes a landing under the merge grant", () => {
  const f = fixture();
  const git = (...args) => { const r = spawnSync("git", ["-C", f.root, ...args], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r; };
  const commit = () => { git("add", "."); git("commit", "-qm", "fixture"); };
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("checkout", "-qb", "main");
  commit();
  const other = run(f.root, ["goal", "start", "--title", "Landing", "--outcome", "It lands", "--success", "It lands", "--legacy-source", "landing fixture", "--approved-by", "Test Approver"]);
  assert.ok(other.goal_id, JSON.stringify(other));
  commit();
  git("checkout", "-qb", other.goal.branch);
  assert.equal(run(f.root, ["evidence", "record", "--goal", other.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]).ok, true);
  const cert = run(f.root, ["evidence", "record", "--goal", other.goal_id, "--subject", other.goal_id, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Fixture certified"]);
  assert.equal(cert.ok, true, JSON.stringify(cert));
  preTargetedCloseFixture(f.root, ["goal", "close", "--goal", other.goal_id]);
  assert.equal(run(f.root, ["goal", "close", "--goal", other.goal_id]).ok, true);
  commit();
  assert.equal(run(f.root, ["autonomy", "merge", "enable", "--approved-by", "Fixture human"]).ok, true);
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  raise(f);
  const done = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(done.ok, true, JSON.stringify(done));
});

// verifies: B-b65aa9ac
// verifies: B-db2faf51
test("a satisfied goal whose landing lacks a merge grant waits at landing only while next offers another goal's work and the session continues", () => {
  const f = fixture();
  const git = (...args) => { const r = spawnSync("git", ["-C", f.root, ...args], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r; };
  const commit = () => { git("add", "."); git("commit", "-qm", "fixture"); };
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("checkout", "-qb", "main");
  commit();
  const landing = run(f.root, ["goal", "start", "--title", "Landing", "--outcome", "It lands", "--success", "It lands", "--legacy-source", "landing fixture", "--approved-by", "Test Approver"]);
  assert.ok(landing.goal_id, JSON.stringify(landing));
  commit();
  git("checkout", "-qb", landing.goal.branch);
  assert.equal(run(f.root, ["evidence", "record", "--goal", landing.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture passed"]).ok, true);
  assert.equal(run(f.root, ["evidence", "record", "--goal", landing.goal_id, "--subject", landing.goal_id, "--kind", "certification", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--certifier", "fixture person", "--producer", "fixture/reasoning", "--verdict", "pass", "--summary", "Fixture certified"]).ok, true);
  preTargetedCloseFixture(f.root, ["goal", "close", "--goal", landing.goal_id]);
  assert.equal(run(f.root, ["goal", "close", "--goal", landing.goal_id]).ok, true);
  commit();
  // No merge grant is enabled: landing is all this goal owes, and only a person can authorize it.
  const next = run(f.root, ["next", "--goal", landing.goal_id, "--now", new Date(Date.parse(f.later) - 1800 * 1000).toISOString()]);
  assert.equal(next.session.end, false, JSON.stringify(next));
  assert.equal(next.goal_id, f.goal, JSON.stringify(next));
  assert.equal(next.holds.goal_id, landing.goal_id);
  assert.equal(next.holds.waiting_on, "a person");
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  const done = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(done.ok, true, JSON.stringify(done));
});

// verifies: B-b65aa9ac
// verifies: B-a10f3dfd
test("next offers another goal whose only pending decision is assessment-routed, the goal session continue counts as eligible", () => {
  const f = fixture();
  const other = secondGoal(f);
  const request = run(f.root, ["decide", "request", "--goal", other, "--trigger", "material_intent_change", "--question", "Which?", "--option", "a", "--option", "b"]);
  assert.equal(request.routed, "assessment", JSON.stringify(request));
  raise(f);
  const held = run(f.root, ["next", "--goal", f.goal]);
  assert.equal(held.goal_id, other, JSON.stringify(held));
  assert.equal(held.holds.goal_id, f.goal);
  assert.equal(held.session.end, false);
});

// verifies: B-ebfa5577, B-c058c646
// verifies: B-a10f3dfd
test("a scoped person-routed decision holds only what it blocks: next offers the free work and continue succeeds", () => {
  const f = fixture();
  assert.equal(run(f.root, ["work", "add", "--goal", f.goal, "--title", "Blocked work", "--capability", "implement"]).ok, true);
  assert.equal(run(f.root, ["work", "add", "--goal", f.goal, "--title", "Free work", "--capability", "implement"]).ok, true);
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  const raised = run(f.root, ["decide", "request", "--goal", f.goal, "--blocks", "WORK-0001", "--trigger", "destructive_or_irreversible_effect", "--question", "Which?", "--option", "a", "--option", "b"]);
  assert.equal(raised.ok, true, JSON.stringify(raised));
  const next = run(f.root, ["next", "--goal", f.goal, "--now", f.later]);
  assert.equal(next.session.end, false, JSON.stringify(next));
  assert.equal(next.action, "session_continue", JSON.stringify(next));
  const continued = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(continued.ok, true, JSON.stringify(continued));
});

// verifies: B-ebfa5577, B-c058c646
// verifies: B-a10f3dfd
test("a goal whose only next action is a person-owned finding counts as waiting: continue refuses and next ends", () => {
  const f = fixture();
  const added = run(f.root, ["finding", "add", "--goal", f.goal, "--classification", "defect", "--summary", "Needs a person", "--why", "Only a person can settle it", "--blocking", "--attr", "owner=person"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  const next = run(f.root, ["next", "--goal", f.goal, "--now", f.later]);
  assert.equal(next.session.end, true, JSON.stringify(next));
  const refused = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(refused.code, "person_waiting", JSON.stringify(refused));
});

// verifies: B-ebfa5577
// verifies: B-db2faf51
test("session continue takes a repository interval configured after the session started, and a human resume drops the continuation", () => {
  const root = fixtureDir("session-continue-interval-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  assert.equal(run(root, ["init"]).ok, true);
  const goal = run(root, ["goal", "start", "--title", "Continue", "--outcome", "It continues", "--success", "It continues", "--legacy-source", "continue fixture", "--approved-by", "Test Approver"]).goal_id;
  const now = Date.now();
  const started = run(root, ["session", "start", "--goal", goal, "--approved-by", "Fixture human", "--now", new Date(now).toISOString()]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const session = started.event.session_id;
  const configured = run(root, ["checkpoint", "configure", "--interval-seconds", "1", "--approved-by", "Fixture human"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  const later = new Date(now + 4 * 3600 * 1000 + 2000).toISOString();
  assert.equal(run(root, ["session", "report", "--session", session, "--now", later]).applied, true);
  const done = run(root, ["session", "continue", "--session", session, "--now", later]);
  assert.equal(done.ok, true, JSON.stringify(done));
  const record = done.event.payload.record;
  assert.equal(record.interval_ms, 1000);
  assert.ok(record.continuation);
  const later2 = new Date(now + 4 * 3600 * 1000 + 5000).toISOString();
  const resumed = run(root, ["session", "resume", "--session", session, "--approved-by", "Fixture human", "--now", later2]);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(resumed.event.payload.record.continuation, undefined);
});

// An autonomous goal started by a person from an approved plan, with a session over it.
function autonomousFixture() {
  const root = fixtureDir("session-continue-auto-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  assert.equal(run(root, ["init"]).ok, true);
  const made = run(root, ["plan", "new", "--name", "probe", "--concept", "Build the probe so it prints the time"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  writeFileSync(path, readFileSync(path, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nA person runs the probe.\n")
    .replace(/## Specifications\n\n_Not drafted yet[^\n]*\n/, "## Specifications\n\nThe probe prints the time in UTC.\n"));
  const file = made.plan.replace(/^\.gdd\/plans\//, "");
  assert.equal(run(root, ["plan", "approve", "--plan", file, "--approved-by", "Fixture human"]).ok, true);
  const started = run(root, ["goal", "start", "--input-form", "none|continue fixtures read no outside input", "--from-plan", file, "--autonomous", "--approved-by", "Fixture human", "--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed", "--risk", "medium"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  const now = Date.now();
  const session = run(root, ["session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Fixture human", "--now", new Date(now).toISOString()]);
  assert.equal(session.ok, true, JSON.stringify(session));
  return { root, goal, session: session.event.session_id, later: new Date(now + 3700 * 1000).toISOString() };
}

// verifies: B-ebfa5577, B-c058c646
// verifies: B-a10f3dfd
test("an autonomous goal with a scoped person-routed decision and free work is not held: continue proceeds and next does not end", () => {
  const f = autonomousFixture();
  assert.equal(run(f.root, ["work", "add", "--goal", f.goal, "--title", "Blocked work", "--capability", "implement"]).ok, true);
  assert.equal(run(f.root, ["work", "add", "--goal", f.goal, "--title", "Free work", "--capability", "implement"]).ok, true);
  assert.equal(run(f.root, ["session", "report", "--session", f.session, "--now", f.later]).applied, true);
  const raised = run(f.root, ["decide", "request", "--goal", f.goal, "--blocks", "WORK-0001", "--trigger", "destructive_or_irreversible_effect", "--question", "Which?", "--option", "a", "--option", "b"]);
  assert.equal(raised.ok, true, JSON.stringify(raised));
  const next = run(f.root, ["next", "--goal", f.goal, "--now", f.later]);
  assert.equal(next.session.end, false, JSON.stringify(next));
  const done = run(f.root, ["session", "continue", "--session", f.session, "--now", f.later]);
  assert.equal(done.ok, true, JSON.stringify(done));
});

// verifies: B-3723384b, B-88029476, B-b5e5245c
test("the offered answer carries the offered goal's outcomes and formats governing_behaviors as the main path does", () => {
  const f = fixture();
  const other = secondGoal(f);
  raise(f);
  const held = run(f.root, ["next", "--goal", f.goal]);
  assert.equal(held.goal_id, other, JSON.stringify(held));
  const direct = run(f.root, ["next", "--goal", other]);
  for (const key of ["outcome", "outcomes", "outcomes_awaiting_review", "technical", "governing_behaviors"]) {
    assert.deepEqual(held[key], direct[key], `${key}: ${JSON.stringify(held)}`);
  }
  assert.equal(typeof held.outcome, "string");
  const full = run(f.root, ["next", "--goal", f.goal, "--full"]);
  const directFull = run(f.root, ["next", "--goal", other, "--full"]);
  assert.equal(full.goal_id, other);
  assert.deepEqual(full.governing_behaviors, directFull.governing_behaviors);
  for (const row of full.governing_behaviors || []) assert.ok(row.grain && row.bucket, JSON.stringify(row));
});
