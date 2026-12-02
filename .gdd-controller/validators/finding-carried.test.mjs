// Process designer: Rodney Willis
//
// Coverage for a finding no unverified criterion depends on: it does not hold
// its goal open, `finding add` says it is carried and how many findings the
// goal now holds open against how many it carries, and it can be filed on
// another goal with `finding carry`.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args, now = "2026-11-09T12:00:00Z") {
  const argv = ["--workspace", root, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function startGoal(root, title, source = "project/releases/release-1") {
  const started = gdd(root, ["goal", "start", "--title", title,
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    "--success", "legitimate clients are never rejected",
    "--legacy-source", source, "--approved-by", "Test Approver",
    "--input-form", "none|finding fixtures read no external input"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  return started.goal_id;
}

/** A goal whose SC-0001 carries a passing test and SC-0002 none. */
function goalWithOneVerifiedCriterion(root) {
  assert.equal(gdd(root, ["init"]).ok, true);
  const goal = startGoal(root, "Ship the rate limiter");
  const passed = gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the fourth request from one client receives 429"]);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  return goal;
}

const add = (root, goal, summary, ...flags) => gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides",
  "--goal", goal, "--classification", "defect", "--summary", summary, ...flags]);
const goalStatus = (root, goal) => JSON.parse(readFileSync(join(root, ".gdd", "goals", goal, "goal.json"), "utf8")).status;

// verifies: B-b8b000a3
test("a finding whose named criteria all pass is recorded as carried, says so, and the goal reports what it holds open against what it carries", () => {
  const root = fixtureDir("gdd-finding-carried-");
  const goal = goalWithOneVerifiedCriterion(root);
  const added = add(root, goal, "the limiter clock drifts under load", "--affects", "SC-0001");
  assert.equal(added.ok, true, JSON.stringify(added));
  const id = added.event.payload.node_id;
  const note = (added.notes || []).find((item) => item.code === "finding_carried");
  assert.ok(note, JSON.stringify(added));
  assert.equal(note.node_id, id);
  assert.match(note.message, /^the limiter clock drifts under load \(FIND-\d+\) does not hold/);
  assert.ok(note.remedy.some((command) => command.includes("finding carry") && command.includes("--to ")), JSON.stringify(note));
  assert.ok(note.remedy.some((command) => command.includes("--to-behavior")), JSON.stringify(note));
  assert.deepEqual(added.finding_counts, { blocking: 0, carried: 1 });
  assert.equal(goalStatus(root, goal), "active");

  const next = gdd(root, ["next", "--goal", goal, "--json"]);
  assert.notEqual(next.action, "repair_finding", JSON.stringify(next));
  const check = gdd(root, ["audit", "--goal", goal]).goals[0].checks.find((item) => item.id === "blocking_findings");
  assert.equal(check.passed, true, JSON.stringify(check));
});

// verifies: B-b8b000a3
test("a blocking finding is counted as held open, not carried, and carries no finding_carried note", () => {
  const root = fixtureDir("gdd-finding-carried-");
  const goal = goalWithOneVerifiedCriterion(root);
  add(root, goal, "the limiter clock drifts under load", "--affects", "SC-0001");
  const blocking = add(root, goal, "legitimate bursts are rejected", "--affects", "SC-0002");
  assert.equal(blocking.ok, true, JSON.stringify(blocking));
  assert.equal((blocking.notes || []).some((note) => note.code === "finding_carried"), false, JSON.stringify(blocking));
  assert.deepEqual(blocking.finding_counts, { blocking: 1, carried: 1 });
  assert.equal(goalStatus(root, goal), "blocked");
});

// verifies: B-b8b000a3
test("a carried finding filed on another goal still counts as carried on the goal that raised it", () => {
  const root = fixtureDir("gdd-finding-carried-");
  const goal = goalWithOneVerifiedCriterion(root);
  const other = startGoal(root, "Tune the limiter clock", "project/releases/release-2");
  const added = add(root, goal, "the limiter clock drifts under load", "--affects", "SC-0001");
  const carried = gdd(root, ["finding", "carry", "--goal", goal, "--node", added.event.payload.node_id, "--to", other]);
  assert.equal(carried.ok, true, JSON.stringify(carried));
  const later = add(root, goal, "the limiter log line is ambiguous", "--affects", "SC-0001");
  assert.deepEqual(later.finding_counts, { blocking: 0, carried: 2 });
  const resolved = gdd(root, ["finding", "resolve", "--goal", goal, "--node", later.event.payload.node_id,
    "--resolution", "the log line now names the client"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const third = add(root, goal, "the limiter retries are unbounded", "--affects", "SC-0002");
  assert.deepEqual(third.finding_counts, { blocking: 1, carried: 1 });
});

/** Close a goal holding one non-blocking finding, after `carry` (if given) files it elsewhere and names where. */
function closedWith(carry = null) {
  const root = fixtureDir("gdd-finding-carried-");
  const goal = goalWithOneVerifiedCriterion(root);
  const id = add(root, goal, "the limiter clock drifts under load", "--affects", "SC-0001").event.payload.node_id;
  const to = carry ? carry(root, goal, id) : null;
  assert.equal(gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0002", "--kind", "test",
    "--verdict", "pass", "--summary", "a client within its quota is never rejected"]).ok, true);
  const closed = gdd(root, ["goal", "close", "--goal", goal]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  return { id, to, list: closed.before_you_accept };
}

// verifies: B-67003c84
test("goal close lists a finding carried to another goal under Carried findings, naming that goal, beside its minor-finding entry", () => {
  const uncarried = closedWith();
  assert.equal(uncarried.list.entries.some((entry) => entry.kind === "carried_finding"), false, JSON.stringify(uncarried.list));
  const { id, to, list } = closedWith((root, goal, node) => {
    const other = startGoal(root, "Tune the limiter clock", "project/releases/release-2");
    const carried = gdd(root, ["finding", "carry", "--goal", goal, "--node", node, "--to", other]);
    assert.equal(carried.ok, true, JSON.stringify(carried));
    return other;
  });
  const entry = list.entries.find((item) => item.kind === "carried_finding");
  assert.ok(entry, JSON.stringify(list));
  assert.equal(entry.source, id);
  assert.equal(entry.text, `the limiter clock drifts under load — carried to goal ${to}`);
  const minor = list.entries.find((item) => item.kind === "minor_finding" && item.source === id);
  assert.equal(minor.text, `the limiter clock drifts under load — filed against ${to}`);
  assert.match(list.text, /\n\nCarried findings \(1\):\n- [^\n]*FIND-0001[^\n]*: the limiter clock drifts under load — carried to goal /);
  assert.notEqual(list.digest, uncarried.list.digest);
});

// verifies: B-67003c84
test("goal close names the behavior a finding was carried to under Carried findings", () => {
  const { id, to, list } = closedWith((root, goal, node) => {
    writeFileSync(join(root, "fixture.mjs"), "export const clock = Date.now;\n");
    const captured = gdd(root, ["behavior", "capture", "--statement", "The limiter clock follows the system clock", "--applies-to", "fixture.mjs"]);
    assert.ok(captured.behavior_id, JSON.stringify(captured));
    const carried = gdd(root, ["finding", "carry", "--goal", goal, "--node", node, "--to-behavior", captured.behavior_id]);
    assert.equal(carried.ok, true, JSON.stringify(carried));
    return captured.behavior_id;
  });
  const entry = list.entries.find((item) => item.kind === "carried_finding");
  assert.ok(entry, JSON.stringify(list));
  assert.equal(entry.source, id);
  assert.equal(entry.text, `the limiter clock drifts under load — carried to behavior ${to}`);
});

// verifies: B-67003c84
test("a carried finding whose stored destination is neither a goal nor a behavior names it without a kind, and an absent one reads unrecorded", () => {
  for (const [stored, expected] of [["the vendor tracker", "carried to the vendor tracker"], [undefined, "carried, destination unrecorded"]]) {
    const { list } = closedWith((root, goal, node) => {
      const other = startGoal(root, "Tune the limiter clock", "project/releases/release-2");
      assert.equal(gdd(root, ["finding", "carry", "--goal", goal, "--node", node, "--to", other]).ok, true);
      const file = join(root, ".gdd", "goals", goal, "graph.json");
      const graph = JSON.parse(readFileSync(file, "utf8"));
      const finding = graph.nodes.find((item) => item.id === node);
      if (stored === undefined) delete finding.attributes.carried_to;
      else finding.attributes.carried_to = stored;
      writeFileSync(file, JSON.stringify(graph, null, 2));
      return stored;
    });
    const entry = list.entries.find((item) => item.kind === "carried_finding");
    assert.equal(entry?.text, `the limiter clock drifts under load — ${expected}`, JSON.stringify(list));
  }
});
