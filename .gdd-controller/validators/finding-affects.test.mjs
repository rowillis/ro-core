// Process designer: Rodney Willis
//
// Coverage for the criterion a finding endangers: `finding add --affects`
// decides whether the finding blocks, from whether every success criterion it
// names already carries passing evidence, and a finding naming none stays
// blocking with a note saying so.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

/** A goal with two criteria, SC-0001 carrying a passing test and SC-0002 none. */
function goalWithOneVerifiedCriterion(root) {
  assert.equal(gdd(root, ["init"]).ok, true);
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    "--success", "legitimate clients are never rejected",
    "--constraint", "no new runtime dependency",
    "--legacy-source", "project/releases/release-1", "--approved-by", "Test Approver",
    "--input-form", "none|finding fixtures read no external input"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const passed = gdd(root, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the fourth request from one client receives 429"]);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  return started.goal_id;
}

const add = (root, goal, ...flags) => gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal, "--classification", "defect",
  "--summary", "the limiter clock drifts under load", ...flags]);
const state = (root, goal) => {
  const dir = join(root, ".gdd", "goals", goal);
  return {
    graph: JSON.parse(readFileSync(join(dir, "graph.json"), "utf8")),
    goal: JSON.parse(readFileSync(join(dir, "goal.json"), "utf8")),
  };
};
const finding = (root, goal, id) => state(root, goal).graph.nodes.find((node) => node.id === id);

// verifies: B-3d106709
test("finding add naming only criteria that carry passing evidence records a non-blocking finding and leaves the goal active", () => {
  const root = fixtureDir("gdd-finding-affects-");
  const goal = goalWithOneVerifiedCriterion(root);
  const added = add(root, goal, "--affects", "SC-0001");
  assert.equal(added.ok, true, JSON.stringify(added));
  const node = finding(root, goal, added.event.payload.node_id);
  assert.equal(node.attributes.blocking, false);
  assert.deepEqual(node.attributes.affected_node_ids, ["SC-0001"]);
  const { graph, goal: record } = state(root, goal);
  assert.equal(graph.edges.some((edge) => edge.relation === "blocked_by" && edge.target === added.event.payload.node_id), false);
  assert.equal(record.status, "active");
  assert.equal((added.notes || []).some((note) => note.code === "affects_unstated"), false);
});

// verifies: B-3d106709
test("finding add naming at least one unverified criterion records a blocking finding and blocks the goal", () => {
  const root = fixtureDir("gdd-finding-affects-");
  const goal = goalWithOneVerifiedCriterion(root);
  const added = add(root, goal, "--affects", "SC-0001", "--affects", "SC-0002");
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(finding(root, goal, added.event.payload.node_id).attributes.blocking, true);
  const { graph, goal: record } = state(root, goal);
  for (const id of ["SC-0001", "SC-0002"]) {
    assert.ok(graph.edges.some((edge) => edge.source === id && edge.target === added.event.payload.node_id && edge.relation === "blocked_by"), id);
  }
  assert.equal(record.status, "blocked");
});

// verifies: B-3d106709
test("finding add with no --affects stays blocking and carries affects_unstated as a note naming the goal's criteria", () => {
  const root = fixtureDir("gdd-finding-affects-");
  const goal = goalWithOneVerifiedCriterion(root);
  const added = add(root, goal);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(finding(root, goal, added.event.payload.node_id).attributes.blocking, true);
  assert.equal(state(root, goal).goal.status, "blocked");
  const note = added.notes.find((item) => item.code === "affects_unstated");
  assert.ok(note, JSON.stringify(added));
  assert.equal(note.node_id, added.event.payload.node_id);
  assert.deepEqual(note.criteria.map((item) => item.id), ["SC-0001", "SC-0002"]);
  assert.match(note.message, /^the limiter clock drifts under load \(FIND-\d+\)/);
});

// verifies: B-3d106709
test("--subject naming a verified criterion, and --affects naming only a constraint or the goal, do not reach the computation", () => {
  const root = fixtureDir("gdd-finding-affects-");
  const goal = goalWithOneVerifiedCriterion(root);
  const constraintId = state(root, goal).graph.nodes.find((node) => node.type === "constraint").id;
  for (const flags of [["--subject", "SC-0001"], ["--affects", constraintId], ["--affects", goal]]) {
    const added = add(root, goal, ...flags);
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.equal(finding(root, goal, added.event.payload.node_id).attributes.blocking, true, flags.join(" "));
  }
});

// verifies: B-3d106709
test("a criterion whose only pass was invalidated is unverified, so a finding naming it blocks", () => {
  const root = fixtureDir("gdd-finding-affects-");
  const goal = goalWithOneVerifiedCriterion(root);
  const invalidated = gdd(root, ["invalidate", "--goal", goal, "--node", "SC-0001", "--reason", "the limiter was rewritten"]);
  assert.equal(invalidated.ok, true, JSON.stringify(invalidated));
  const added = add(root, goal, "--affects", "SC-0001");
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(finding(root, goal, added.event.payload.node_id).attributes.blocking, true);
});

// verifies: B-3d106709
test("--blocking records a blocking finding whatever the named criteria's state, and --blocking beside --non-blocking refuses", () => {
  const root = fixtureDir("gdd-finding-affects-");
  const goal = goalWithOneVerifiedCriterion(root);
  const added = add(root, goal, "--affects", "SC-0001", "--blocking");
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(finding(root, goal, added.event.payload.node_id).attributes.blocking, true);
  assert.equal(state(root, goal).goal.status, "blocked");
  const before = readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8");
  const both = add(root, goal, "--affects", "SC-0001", "--blocking", "--non-blocking");
  assert.equal(both.ok, false, JSON.stringify(both));
  assert.equal(both.code, "invalid_value");
  assert.equal(readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8"), before);
});

// verifies: B-3d106709
test("an --affects id that is not a node of the goal refuses as it did before, writing nothing", () => {
  const root = fixtureDir("gdd-finding-affects-");
  const goal = goalWithOneVerifiedCriterion(root);
  const before = readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8");
  const refused = add(root, goal, "--affects", "SC-0099");
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(readFileSync(join(root, ".gdd", "goals", goal, "graph.json"), "utf8"), before);
});
