// Process designer: Rodney Willis
//
// Coverage for the reason every finding gives for blocking or not:
// `finding add --why` is required, the agent's stance is recorded beside the
// value the controller computes from --affects, and the disagreement between
// them is named, with the producer stamped from the caller's own open run.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const WHY = "the drift breaks the 429 promise on busy hosts";

function gdd(root, args, env = {}, now = "2026-11-09T12:00:00Z") {
  const argv = ["--workspace", root, "--actor", "tester", "--now", now, ...args];
  const childEnv = { ...process.env, ...env };
  for (const name of ["GDD_SESSION_ID", "GDD_SESSION_ACTION"]) if (!(name in env)) delete childEnv[name];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", env: childEnv });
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

const add = (root, goal, flags, env) => gdd(root, ["finding", "add", "--goal", goal, "--classification", "defect",
  "--summary", "the limiter clock drifts under load", ...flags], env);
const goalDir = (root, goal) => join(root, ".gdd", "goals", goal);
const files = (root, goal) => ["graph.json", "goal.json", "events.jsonl", "goal.md"].map((name) => readFileSync(join(goalDir(root, goal), name), "utf8"));
const graph = (root, goal) => JSON.parse(readFileSync(join(goalDir(root, goal), "graph.json"), "utf8"));
const claimOf = (root, goal, result) => graph(root, goal).nodes.find((node) => node.id === result.event.payload.node_id).attributes.blocking_claim;

/** Append one event as the run ladder writes it, the way the run-recovery fixtures do. */
function appendEvent(root, goal, type, payload) {
  const path = join(goalDir(root, goal), "events.jsonl");
  const events = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const id = `EVT-${String(Number(events.at(-1).id.slice(4)) + 1).padStart(6, "0")}`;
  appendFileSync(path, `${JSON.stringify({ schema_version: "1.0", id, goal_id: goal, type, timestamp: "2026-11-09T11:59:00Z", actor: "controller", operation_id: `fixture-${id}`, payload })}\n`);
  return id;
}

const RUNG = { provider: "claude", model: "claude-opus-5-5", reasoning: "medium" };
const LATER_RUNG = { provider: "codex", model: "gpt-5", reasoning: "high" };

// verifies: B-3d106709
test("finding add with no --why, or a --why under twenty characters, refuses finding_unjustified and writes nothing", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const before = files(root, goal);
  for (const flags of [[], ["--why", "   too short       "], ["--why"]]) {
    const refused = add(root, goal, ["--affects", "SC-0002", ...flags]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "finding_unjustified", flags.join(" "));
    assert.equal(refused.details.min_length, 20);
    assert.match(refused.message, /--why/);
    assert.deepEqual(files(root, goal), before);
  }
});

// verifies: B-3d106709
test("--non-blocking naming no success criterion refuses nonblocking_unverifiable, naming both ways out, and writes nothing", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const constraintId = graph(root, goal).nodes.find((node) => node.type === "constraint").id;
  const before = files(root, goal);
  for (const flags of [[], ["--affects", constraintId], ["--subject", "SC-0001"]]) {
    const refused = add(root, goal, ["--why", WHY, "--non-blocking", ...flags]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "nonblocking_unverifiable", flags.join(" "));
    assert.equal(refused.details.remedy.length, 2);
    assert.match(refused.details.remedy[0], /--affects <criterion>/);
    assert.match(refused.details.remedy[1], /--blocking/);
    assert.deepEqual(files(root, goal), before);
  }
  const blocking = add(root, goal, ["--why", WHY, "--blocking"]);
  assert.equal(blocking.ok, true, JSON.stringify(blocking));
});

// verifies: B-3d106709
test("a finding with no stance flag adopts the computed value and records agreement agreed, in both directions", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const quiet = add(root, goal, ["--why", `  ${WHY}  `, "--affects", "SC-0001"]);
  assert.equal(quiet.ok, true, JSON.stringify(quiet));
  assert.deepEqual(claimOf(root, goal, quiet), { reason: WHY, stance: "non_blocking", computed: "non_blocking", agreement: "agreed",
    producer: null, at: "2026-11-09T12:00:00Z", by: "tester" });
  const loud = add(root, goal, ["--why", WHY, "--affects", "SC-0002"]);
  const claim = claimOf(root, goal, loud);
  assert.equal(claim.stance, "blocking");
  assert.equal(claim.computed, "blocking");
  assert.equal(claim.agreement, "agreed");
  assert.deepEqual(loud.event.payload.blocking_claim, claim);
  const unaffected = add(root, goal, ["--why", WHY]);
  assert.equal(claimOf(root, goal, unaffected).agreement, "agreed");
  assert.equal(claimOf(root, goal, unaffected).computed, "blocking");
});

// verifies: B-3d106709
test("--non-blocking over a computed blocking is honoured and recorded overridden; --blocking over a computed non-blocking is escalated", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const overridden = add(root, goal, ["--why", WHY, "--affects", "SC-0002", "--non-blocking"]);
  assert.equal(overridden.ok, true, JSON.stringify(overridden));
  const node = graph(root, goal).nodes.find((item) => item.id === overridden.event.payload.node_id);
  assert.equal(node.attributes.blocking, false);
  assert.equal(node.attributes.blocking_claim.stance, "non_blocking");
  assert.equal(node.attributes.blocking_claim.computed, "blocking");
  assert.equal(node.attributes.blocking_claim.agreement, "overridden");
  const escalated = add(root, goal, ["--why", WHY, "--affects", "SC-0001", "--blocking"]);
  const claim = claimOf(root, goal, escalated);
  assert.equal(claim.stance, "blocking");
  assert.equal(claim.computed, "non_blocking");
  assert.equal(claim.agreement, "escalated");
});

// verifies: B-3d106709
test("--attr cannot write blocking_claim", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const before = files(root, goal);
  const refused = add(root, goal, ["--why", WHY, "--affects", "SC-0002", "--attr", 'blocking_claim={"agreement":"agreed"}']);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "reserved_attribute");
  assert.deepEqual(files(root, goal), before);
});

// verifies: B-3d106709
test("structural_debt requires --why and records the computed blocking as an agreed stance", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const debt = ["finding", "add", "--goal", goal, "--classification", "structural_debt", "--summary", "the clock helper is duplicated"];
  const refused = gdd(root, debt);
  assert.equal(refused.code, "finding_unjustified", JSON.stringify(refused));
  const recorded = gdd(root, [...debt, "--why", "duplication costs every later reader a second copy"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const node = graph(root, goal).nodes.find((item) => item.id === recorded.event.payload.node_id);
  assert.equal(node.attributes.blocking_claim.agreement, "agreed");
  assert.equal(node.attributes.blocking_claim.stance, node.attributes.blocking ? "blocking" : "non_blocking");
});

// verifies: B-3d106709
test("the producer is the caller's own open run of any role, at its latest rung, and null for anyone else", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const start = appendEvent(root, goal, "run.started", { role: "advisor", node: "WORK-0001", rung: RUNG, round: 1 });
  appendEvent(root, goal, "run.output-bound", { role: "advisor", node: "WORK-0001", start_event_id: start, round: 1, session_id: "SESSION-x", action_id: "ACTION-mine" });
  appendEvent(root, goal, "run.rung-entered", { role: "advisor", node: "WORK-0001", start_event_id: start, rung: LATER_RUNG, round: 1 });
  const mine = add(root, goal, ["--why", WHY, "--affects", "SC-0002"], { GDD_SESSION_ID: "SESSION-x", GDD_SESSION_ACTION: "ACTION-mine" });
  assert.equal(mine.ok, true, JSON.stringify(mine));
  assert.deepEqual(claimOf(root, goal, mine).producer, { run_id: start, role: "advisor", rung: LATER_RUNG });
  for (const [index, env] of [{}, { GDD_SESSION_ACTION: "" }, { GDD_SESSION_ACTION: "ACTION-other" }].entries()) {
    const other = add(root, goal, ["--why", `${WHY}, seen by caller ${index}`, "--affects", "SC-0002"], env);
    assert.equal(other.ok, true, JSON.stringify(other));
    assert.equal(claimOf(root, goal, other).producer, null, JSON.stringify(env));
  }
  appendEvent(root, goal, "run.finished", { role: "advisor", node: "WORK-0001", start_event_id: start, exit_code: 0 });
  const after = add(root, goal, ["--why", `${WHY}, after the run finished`, "--affects", "SC-0002"], { GDD_SESSION_ACTION: "ACTION-mine" });
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(claimOf(root, goal, after).producer, null);
});

// verifies: B-3d106709
test("an open run that bound no action id is no caller's own, even to a caller with no action", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const start = appendEvent(root, goal, "run.started", { role: "coder", node: "WORK-0001", rung: RUNG, round: 1 });
  appendEvent(root, goal, "run.output-bound", { role: "coder", node: "WORK-0001", start_event_id: start, round: 1, session_id: null, action_id: null });
  const coordinator = add(root, goal, ["--why", WHY, "--affects", "SC-0002"], { GDD_SESSION_ACTION: "" });
  assert.equal(claimOf(root, goal, coordinator).producer, null);
});

// verifies: B-3d106709
test("a controller-internal finding writer records a fixed agreed claim naming its rule, with no producer", () => {
  const root = fixtureDir("gdd-finding-why-");
  const goal = goalWithOneVerifiedCriterion(root);
  const failed = gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0002", "--kind", "test",
    "--verdict", "fail", "--summary", "a legitimate client was rejected on its first request"], { GDD_SESSION_ACTION: "ACTION-mine" });
  assert.equal(failed.ok, true, JSON.stringify(failed));
  const finding = graph(root, goal).nodes.find((node) => node.type === "finding");
  const claim = finding.attributes.blocking_claim;
  assert.match(claim.reason, /^controller rule /);
  assert.ok(claim.reason.length >= 20);
  assert.equal(claim.stance, "blocking");
  assert.equal(claim.computed, "blocking");
  assert.equal(claim.agreement, "agreed");
  assert.equal(claim.producer, null);
  assert.equal(claim.by, "controller");
});
