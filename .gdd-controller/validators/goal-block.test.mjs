// Process designer: Rodney Willis
//
// Coverage for goal block and its way back: a goal blocked by hand returns
// to active through goal resume, a goal held by an open blocking finding is
// lifted only by resolving the finding, and goal close on a blocked goal
// names the command that lifts the block instead of failing at its last step.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture, targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const FIXTURE_NONE = ["--input-form", "none|goal block fixtures create goals only to block and resume them"];

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-10-22T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args, true);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const body = JSON.parse(result.stdout);
  if (args[0] === "goal" && args[1] === "start" && body.ok) targetedRunGoal(workspace, body.goal_id);
  return { ...body, status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-block-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  gdd(root, ["init"]);
  return root;
}

const goalStatus = (root, goalId) => JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8")).status;
const eventTypes = (root, goalId) => readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8")
  .split("\n").filter(Boolean).map((line) => JSON.parse(line).type);

/** A goal with passing evidence for its criterion and constraint, its defect root resolved and its certification recorded: close-ready. */
function closeReadyGoal(root) {
  const defect = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour needing a defect root.",
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect resolved before close"]);
  assert.equal(defect.ok, true, JSON.stringify(defect));
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    "--constraint", "no new external dependency", ...FIXTURE_NONE, "--from-defect", defect.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  for (const subject of ["SC-0001", "CON-0001"]) {
    const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", "test",
      "--verdict", "pass", "--summary", "observed", "--reference", "test/limiter"]);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
  }
  gdd(root, ["behavior", "amend", "--behavior", defect.behavior_id, "--resolves-defect"]);
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  if (goal.certification_required) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"]);
  }
  return goalId;
}

// verifies: B-e86f51c7
test("a goal blocked by hand returns to active with goal resume, and goal close then passes", () => {
  const root = workspace();
  const goalId = closeReadyGoal(root);

  const blocked = gdd(root, ["goal", "block", "--goal", goalId, "--reason", "waiting on the staging cluster"]);
  assert.equal(blocked.ok, true, JSON.stringify(blocked));
  assert.equal(goalStatus(root, goalId), "blocked");

  const resumed = gdd(root, ["goal", "resume", "--goal", goalId, "--reason", "staging cluster is back"]);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(goalStatus(root, goalId), "active");
  assert.deepEqual(eventTypes(root, goalId).slice(-2), ["goal.blocked", "goal.resumed"]);

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(goalStatus(root, goalId), "satisfied");
});

// verifies: B-e86f51c7
test("goal close on a goal blocked by hand refuses before its gates and names goal resume", () => {
  const root = workspace();
  const goalId = closeReadyGoal(root);
  gdd(root, ["goal", "block", "--goal", goalId, "--reason", "waiting on the staging cluster"]);

  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "goal_not_closable", JSON.stringify(refused));
  assert.equal(refused.details.status, "blocked");
  assert.match(refused.message, /goal resume/);
  assert.equal(goalStatus(root, goalId), "blocked");
});

// verifies: B-e86f51c7
test("goal resume refuses a goal an open blocking finding holds, naming the finding, and resolving it lifts the block", () => {
  const root = workspace();
  const goalId = closeReadyGoal(root);
  const failed = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "fail", "--summary", "a fourth request got through", "--reference", "test/limiter"]);
  assert.equal(failed.ok, true, JSON.stringify(failed));
  assert.equal(goalStatus(root, goalId), "blocked");

  const refused = gdd(root, ["goal", "resume", "--goal", goalId, "--reason", "try anyway"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "blocking_finding_open", JSON.stringify(refused));
  assert.equal(refused.details.findings.length, 1, JSON.stringify(refused));
  const findingId = refused.details.findings[0];
  assert.match(refused.message, new RegExp(findingId));
  assert.equal(goalStatus(root, goalId), "blocked");

  const resolved = gdd(root, ["finding", "resolve", "--goal", goalId, "--node", findingId, "--resolution", "flaky"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(goalStatus(root, goalId), "active");
});

// verifies: B-e86f51c7
test("goal resume still refuses an active or satisfied goal with not_paused", () => {
  const root = workspace();
  const goalId = closeReadyGoal(root);
  assert.equal(gdd(root, ["goal", "resume", "--goal", goalId, "--reason", "already live"]).code, "not_paused");
});
