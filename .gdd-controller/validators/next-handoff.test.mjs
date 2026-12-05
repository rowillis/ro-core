// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { withPath } from "./fakegit-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function command(root, args, json = true, env = process.env) {
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-04T12:00:00Z", ...(json ? ["--json"] : []), ...args]), { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stdout || result.stderr);
  return json ? JSON.parse(result.stdout) : result.stdout;
}

// verifies: B-9eb0f797
test("next gives a run command and a session boundary for work and decisions", () => {
  const root = fixtureDir("gdd-next-handoff-");
  command(root, ["init"]);
  const behavior = command(root, ["behavior", "capture", "--statement", "The fixture is broken.", "--applies-to", "src/fixture.mjs", "--defect", "Fix the fixture"]);
  const goal = command(root, ["goal", "start", "--title", "Fix fixture", "--outcome", "The fixture works", "--success", "The fixture passes", "--input-form", "none|the fixture has no external inputs", "--from-defect", behavior.behavior_id]).goal_id;
  const work = command(root, ["work", "add", "--goal", goal, "--title", "Repair fixture", "--capability", "implement"]).event.payload.node_id;
  const next = command(root, ["next", "--goal", goal]);
  assert.equal(next.run, `./gdd run --role coder --goal ${goal} --node ${work}`);
  assert.deepEqual(next.session, { end: false });
  assert.deepEqual(JSON.parse(command(root, ["next", "--goal", goal], false)), next);
  assert.match(command(root, ["next", "--goal", goal, "--text"], false), new RegExp(`Run: ./gdd run --role coder --goal ${goal} --node ${work}`));
  const decision = command(root, ["decide", "request", "--goal", goal, "--trigger", "material_intent_change", "--question", "Which fixture result should count?", "--option", "First", "--option", "Second", "--blocks", work]).event.payload.node_id;
  const waiting = command(root, ["next", "--goal", goal]);
  assert.equal(waiting.run, `./gdd run --role planner --goal ${goal} --node ${decision}`);
  assert.equal(waiting.session.end, false);
  assert.equal(waiting.action, 'correct_decision_proposal');
  assert.match(command(root, ["next", "--goal", goal, "--text"], false), /Run:/);
  const second = command(root, ["decide", "request", "--goal", goal, "--trigger", "material_intent_change", "--question", "Which fixture output should be kept?", "--option", "Old", "--option", "New", "--blocks", work]).event.payload.node_id;
  const waitingForBoth = command(root, ["next", "--goal", goal]);
  assert.equal(waitingForBoth.run, waiting.run);
  assert.equal(waitingForBoth.session.end, false);
  assert.deepEqual(waitingForBoth.node_ids, [decision]);
});

// verifies: B-9eb0f797, B-a1eb75bb
test("next dispatches each action at its advertised rotated rung", () => {
  const root = fixtureDir("gdd-next-rotation-");
  command(root, ["init"]);
  const behavior = command(root, ["behavior", "capture", "--statement", "Fixture is broken.", "--applies-to", "src/fixture.mjs", "--defect", "Fix the fixture"]);
  const goal = command(root, ["goal", "start", "--title", "Dispatch probe", "--outcome", "Fixture works", "--success", "Fixture passes", "--input-form", "none|the fixture has no external inputs", "--from-defect", behavior.behavior_id]).goal_id;
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const provider of ["codex", "claude"]) {
    const path = join(bin, provider);
    writeFileSync(path, "#!/bin/sh\nexit 0\n");
    chmodSync(path, 0o755);
  }
  const env = withPath(process.env, `${bin}${delimiter}${process.env.PATH}`);
  for (const role of ["planner", "advisor", "coder"]) {
    command(root, ["models", "set", "--role", role, "--rung", "codex first high", "--rung", "claude second high", "--rotate", "1", "--approved-by", "fixture"], true, env);
  }
  const probe = (action, hasNode) => {
    const next = command(root, ["next", "--goal", goal], true, env);
    assert.equal(next.action, action);
    assert.equal(next.run.includes(" --node "), hasNode);
    assert.match(next.run, new RegExp(` --round ${next.rotation.round}$`));
    const dryRun = command(root, [...next.run.split(" ").slice(1), "--dry-run"], true, env);
    assert.equal(dryRun.round, next.rotation.round);
    assert.equal(dryRun.rung.model, next.ladder.find((rung) => rung.reachable).model);
  };
  probe("decompose_work", true);
  command(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture evidence"]);
  probe("produce_evidence", false);
  command(root, ["work", "add", "--goal", goal, "--title", "Repair fixture", "--capability", "implement"]);
  probe("execute_work", true);
  command(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal, "--summary", "Fixture fails", "--classification", "defect", "--subject", "SC-0001"]);
  probe("repair_finding", true);
});

// verifies: B-f5eaf13e
test("a blocking finding filed by an advisor or certifier routes its repair to the coder", () => {
  const root = fixtureDir("gdd-next-repair-owner-");
  command(root, ["init"]);
  const behavior = command(root, ["behavior", "capture", "--statement", "The fixture is broken.", "--applies-to", "src/fixture.mjs", "--defect", "Fix the fixture"]);
  const goal = command(root, ["goal", "start", "--title", "Fix fixture", "--outcome", "The fixture works", "--success", "The fixture passes", "--input-form", "none|the fixture has no external inputs", "--from-defect", behavior.behavior_id]).goal_id;
  const routes = [[[], "implement", "coder", false], [["--attr", "owner=certifier"], "implement", "coder", false],
    [["--attr", "owner=reviewer"], "verify", "advisor", false], [["--attr", "owner=person"], null, null, true]];
  for (const [index, [attrs, capability, role, human]] of routes.entries()) {
    const finding = command(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal, "--summary", `Fixture fails ${index}`, "--classification", "defect", ...attrs]).event.payload.node_id;
    const next = command(root, ["next", "--goal", goal]);
    assert.equal(next.action, "repair_finding");
    assert.deepEqual(next.node_ids, [finding]);
    assert.equal(next.capability, capability, JSON.stringify(attrs));
    assert.equal(next.role ?? null, role);
    assert.equal(next.human_authorization_required, human);
    command(root, ["finding", "resolve", "--goal", goal, "--node", finding, "--resolution", "fixture repaired"]);
  }
});

// verifies: B-f5eaf13e
test("an ownerless defect finding and a verification_failure raised by failed test evidence both route to the coder", () => {
  const root = fixtureDir("gdd-next-ownerless-");
  command(root, ["init"]);
  const behavior = command(root, ["behavior", "capture", "--statement", "The fixture is broken.", "--applies-to", "src/fixture.mjs", "--defect", "Fix the fixture"]);
  const goal = command(root, ["goal", "start", "--title", "Fix fixture", "--outcome", "The fixture works", "--success", "The fixture passes", "--input-form", "none|the fixture has no external inputs", "--from-defect", behavior.behavior_id]).goal_id;
  const expectCoder = (finding) => {
    const next = command(root, ["next", "--goal", goal]);
    assert.equal(next.action, "repair_finding");
    assert.deepEqual(next.node_ids, [finding]);
    assert.equal(next.capability, "implement");
    assert.equal(next.run, `./gdd run --role coder --goal ${goal} --node ${finding}`);
    assert.equal(next.details, undefined);
    command(root, ["finding", "resolve", "--goal", goal, "--node", finding, "--resolution", "fixture repaired"]);
  };
  // The 2026-10-28 shapes: FIND-0001 classification defect, FIND-0008 verification_failure from test evidence, neither with an owner.
  expectCoder(command(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal, "--summary", "Fixture fails", "--classification", "defect"]).event.payload.node_id);
  const failed = command(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "fail", "--summary", "Fixture test fails"]);
  const raised = failed.event.payload.finding_id;
  const stored = JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "graph.json"), "utf8")).nodes.find(node => node.id === raised);
  assert.deepEqual([stored.attributes.classification, stored.attributes.owner], ["verification_failure", undefined]);
  expectCoder(raised);
});
