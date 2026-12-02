// Process designer: Rodney Willis
//
// Coverage for the two halves of "a goal that changes code produces a behavior
// delta and sees what governs it": the close-time `no_behavior_delta` refusal,
// and the `governing_behaviors` field that surfaces what the catalog already
// says about the paths a goal is working in, long before the close reads it.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { recordChangeDirectly } from "./recorded-change-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|behavior delta fixtures create goals only to close them"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];

/**
 * Every goal here exists to test the delta rule and the governing-behaviors
 * field, not the root check or certification. A bare "goal start" gets the
 * cheapest valid root (--from-defect, freshly minted per call so two goals in
 * one workspace never collide over the same defect), and a "goal close" gets
 * that defect resolved and a certification pass recorded first — otherwise a
 * test expecting `no_behavior_delta` would see `completion_not_satisfied`
 * instead, since the completion audit runs before the catalog checks.
 */
const fixtureDefectCounters = new Map();
function fixtureDefectBehavior(workspace) {
  const count = (fixtureDefectCounters.get(workspace) || 0) + 1;
  fixtureDefectCounters.set(workspace, count);
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour ${count} for tests that need a --from-defect root.`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

function satisfyCertificationCloseChecks(workspace, goalId, now) {
  const goal = JSON.parse(readFileSync(join(workspace, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const defectId = goal.origin?.defect_behavior_id;
  if (defectId) {
    const behavior = JSON.parse(readFileSync(join(workspace, `.gdd/behaviors/${defectId}.json`), "utf8"));
    if (behavior.defect) gdd(workspace, ["behavior", "amend", "--behavior", defectId, "--resolves-defect"], { now });
  }
  if (goal.certification_required) {
    gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"], { now });
  }
}

function gdd(workspace, args, { now = "2026-09-07T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  let finalArgs = args;
  if ((args[0] === "goal" && args[1] === "start") || (args[0] === "idea" && args[1] === "to-goal")) {
    if (!args.some((flag) => ROOT_FLAGS.includes(flag))) {
      finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(workspace)];
    }
  } else if (args[0] === "goal" && args[1] === "close") {
    satisfyCertificationCloseChecks(workspace, args[args.indexOf("--goal") + 1], now);
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  preTargetedCloseFixture(workspace, args, JSON.parse(result.stdout));
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-delta-");
  gdd(root, ["init"]);
  return root;
}

/** A goal whose one criterion already has passing evidence, ready to close. */
function readyGoal(root, slug, extra = []) {
  const created = gdd(root, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint", ...extra]);
  assert.equal(created.ok, true, JSON.stringify(created));
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  return created.goal_id;
}

function goalDocument(root, goalId) {
  return readFileSync(join(root, ".gdd", "goals", goalId, "goal.md"), "utf8");
}

/* ------------------------------------------------- the delta at close */

// verifies: B-5c7e12da
test("a goal with a non-empty changed set and no capture, amend, or retire refuses no_behavior_delta", () => {
  const root = workspace();
  const goalId = readyGoal(root, "delta-missing");

  const blocked = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "no_behavior_delta");
  // The refusal names what was changed, so the next action is obvious without
  // re-reading the graph.
  assert.deepEqual(blocked.details.changed, ["src/limiter.ts"]);
  assert.equal(blocked.details.goal_id, goalId);
});

// verifies: B-5c7e12da
test("a capture by the closing goal is the delta, and the goal then closes", () => {
  const root = workspace();
  const goalId = readyGoal(root, "delta-by-capture");
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]).code, "no_behavior_delta");

  const captured = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter rejects a client over its quota with 429.",
    "--applies-to", "src/limiter.ts"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-5c7e12da, B-32f943f0
test("an amendment by the closing goal is the delta", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "delta-by-amend");
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]).code,
    "behavior_overlap_unaddressed");

  const amended = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id, "--goal", goalId,
    "--statement", "The limiter counts requests per client IP, reading X-Forwarded-For when present."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-5c7e12da
test("a retirement the closing goal promised and kept is the delta", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "delta-by-retire", ["--retires", captured.behavior_id]);
  gdd(root, ["behavior", "remove", "--behavior", captured.behavior_id,
    "--reason", "per-IP counting was removed with the legacy limiter", "--approved-by", "rodney"]);

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-5c7e12da
test("a waiver disposes of the overlap and is still not a delta", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "delta-not-waiver");

  const waived = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts",
    "--unaffected", `${captured.behavior_id}|the per-IP counting this behavior states was neither read nor rewritten`]);
  assert.equal(waived.ok, false, JSON.stringify(waived));
  assert.equal(waived.code, "no_behavior_delta");
});

// verifies: B-5c7e12da
test("a goal with an empty changed set closes unaffected by the delta rule", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "delta-exempt");

  // No --changed, no source_change node, and a behavior sitting in the catalog
  // that the goal never touched. Nothing to say, and nothing demanded.
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-5c7e12da
test("a source_change node the goal recorded counts as a changed set for the delta rule", () => {
  const root = workspace();
  const goalId = readyGoal(root, "delta-recorded");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "src/limiter.ts"]);

  // Nothing was passed on the close command line; the claim came from the graph.
  const blocked = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(blocked.code, "no_behavior_delta", JSON.stringify(blocked));
  assert.deepEqual(blocked.details.changed, ["src/limiter.ts"]);
});

/* --------------------------------------- governing behaviors, surfaced */

// verifies: B-88029476
test("status and next carry governing_behaviors for a goal that was already active", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  // Started with no scope, so goal start snapshots nothing: everything below
  // comes from the live computation, which is the point of the mechanism.
  const goalId = readyGoal(root, "governing-live");
  const goal = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  assert.equal(goal.governing_behaviors, undefined);
  assert.equal(gdd(root, ["status", "--goal", goalId]).governing_behaviors, undefined);

  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  recordChangeDirectly(gdd, root, goalId, "WORK-0001", ["src/limiter.ts"]);

  const status = gdd(root, ["status", "--goal", goalId]);
  // `src/limiter.ts` is a recorded `source_change` path, so it runs through
  // the same narrowing `goal close` would apply (S7). This workspace has no
  // git history, so `goal.base_commit` is unset and narrowing reports the
  // `no_base_commit` file-grain reason — same kept set as before, now with the
  // grain row that produced it attached. By default both commands answer the
  // number of rows; the rows themselves ride under --full.
  assert.equal(status.governing_behaviors, undefined);
  assert.equal(status.counts.governing_behaviors, 1);
  assert.equal(gdd(root, ["next", "--goal", goalId]).governing_behaviors, 1);
  const full = gdd(root, ["status", "--goal", goalId, "--full"]);
  assert.deepEqual(full.governing_behaviors, [{
    behavior_id: captured.behavior_id,
    statement: "The limiter counts requests per client IP.",
    matched_path: "src/limiter.ts",
    disposition: "undisposed",
    grain: { path: "src/limiter.ts", grain: "file", reason: "no_base_commit", per_file: 1, asked: 1 },
    bucket: null,
  }]);
  assert.deepEqual(gdd(root, ["next", "--goal", goalId, "--full"]).governing_behaviors, full.governing_behaviors);
  const next = gdd(root, ["next", "--goal", goalId]);
  assert.deepEqual(status.next, { action: next.action, node_ids: next.node_ids, human_authorization_required: next.human_authorization_required });
});

// verifies: B-88029476
test("the field is omitted when nothing governs the goal's paths", () => {
  const root = workspace();
  const goalId = readyGoal(root, "governing-empty", ["--in", "src/limiter.ts"]);

  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.governing_behaviors, undefined);
  assert.equal(gdd(root, ["next", "--goal", goalId]).governing_behaviors, undefined);
  assert.equal(goalDocument(root, goalId).includes("## Governing behaviors"), false);
});

// verifies: B-88029476
test("each disposition is reported as the goal takes it", () => {
  const root = workspace();
  const kept = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.", "--applies-to", "src/limiter.ts"]);
  const doomed = gdd(root, ["behavior", "capture",
    "--statement", "The limiter answers a rejected client with 503.", "--applies-to", "src/limiter.ts"]);
  const corrected = gdd(root, ["behavior", "capture",
    "--statement", "The limiter reads its quota from the environment.", "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "governing-dispositions",
    ["--in", "src/limiter.ts", "--preserves", kept.behavior_id, "--retires", doomed.behavior_id]);

  gdd(root, ["behavior", "amend", "--behavior", corrected.behavior_id, "--goal", goalId,
    "--statement", "The limiter reads its quota from the environment, defaulting to 100."]);
  const established = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter rejects a client over its quota with 429.", "--applies-to", "src/limiter.ts"]);

  const rows = new Map(gdd(root, ["status", "--goal", goalId, "--full"]).governing_behaviors
    .map((row) => [row.behavior_id, row.disposition]));
  assert.equal(rows.get(kept.behavior_id), "preserved");
  assert.equal(rows.get(doomed.behavior_id), "retired");
  assert.equal(rows.get(corrected.behavior_id), "amended");
  assert.equal(rows.get(established.behavior_id), "established");
});

// verifies: B-f7798f4f
test("goal start snapshots what governs the scope it declared", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "governing-snapshot", ["--in", "src/limiter.ts"]);

  const goal = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  // `src/limiter.ts` is only declared in `scope.in` here — nothing has
  // recorded it as changed yet — so it stays at file grain unconditionally
  // (S7): there is no diff yet for a narrowing to narrow onto.
  assert.deepEqual(goal.governing_behaviors, [{
    behavior_id: captured.behavior_id,
    statement: "The limiter counts requests per client IP.",
    matched_path: "src/limiter.ts",
    disposition: "undisposed",
    grain: { path: "src/limiter.ts", grain: "file", reason: "scope_in", per_file: 1, asked: 1 },
  }]);
});

// verifies: B-0213321a, B-88029476
test("goal.md renders a Governing behaviors section, and gdd render rebuilds it", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "governing-rendered", ["--in", "src/limiter.ts"]);

  const rendered = goalDocument(root, goalId);
  assert.ok(rendered.includes("## Governing behaviors"), rendered);
  assert.ok(rendered.includes(captured.behavior_id), rendered);
  assert.ok(rendered.includes("undisposed"), rendered);

  // A capture by this goal changes the disposition, and the projection follows
  // the catalog rather than a snapshot taken at creation.
  gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id, "--goal", goalId,
    "--statement", "The limiter counts requests per client IP, reading X-Forwarded-For when present."]);
  const rerendered = gdd(root, ["render"]);
  assert.equal(rerendered.ok, true, JSON.stringify(rerendered));
  const after = goalDocument(root, goalId);
  assert.ok(after.includes("amended"), after);
  assert.equal(after.includes("undisposed"), false, after);
});

// verifies: B-88029476
test("a behavior waived at close reads as unaffected afterwards", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "governing-waived");
  // Recorded on the graph, not only passed at close: the live computation reads
  // what the goal recorded, and a close-time flag is not a recorded path.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  recordChangeDirectly(gdd, root, goalId, "WORK-0001", ["src/limiter.ts"]);
  gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter rejects a client over its quota with 429.",
    "--applies-to", "src/limiter.ts"]);

  const closed = gdd(root, ["goal", "close", "--goal", goalId,
    "--unaffected", `${captured.behavior_id}|the per-IP counting this behavior states was neither read nor rewritten`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));

  const rows = new Map(gdd(root, ["status", "--goal", goalId, "--full"]).governing_behaviors
    .map((row) => [row.behavior_id, row.disposition]));
  assert.equal(rows.get(captured.behavior_id), "unaffected");
});

// verifies: B-1ede1e12
test("a catalog write rewrites the document of every live goal it governs", () => {
  const root = workspace();
  const goalId = readyGoal(root, "governing-follows-catalog", ["--in", "src/limiter.ts"]);
  // Nothing governs the path yet, so there is no section to be stale.
  assert.equal(goalDocument(root, goalId).includes("## Governing behaviors"), false);

  // A capture is not a goal state change, and before this nothing rewrote the
  // document: `gdd status` reported the row while goal.md showed no section.
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const afterCapture = goalDocument(root, goalId);
  assert.ok(afterCapture.includes("## Governing behaviors"), afterCapture);
  assert.ok(afterCapture.includes(captured.behavior_id), afterCapture);
  assert.ok(afterCapture.includes("The limiter counts requests per client IP."), afterCapture);

  // An amendment by another goal changes the sentence the document shows.
  gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--statement", "The limiter counts requests per client IP, reading X-Forwarded-For when present."]);
  const afterAmend = goalDocument(root, goalId);
  assert.ok(afterAmend.includes("reading X-Forwarded-For when present"), afterAmend);

  // A retirement takes the row away: a retired behavior governs nothing.
  gdd(root, ["behavior", "remove", "--behavior", captured.behavior_id,
    "--reason", "the limiter no longer counts per IP", "--approved-by", "a person"]);
  const afterRetire = goalDocument(root, goalId);
  assert.equal(afterRetire.includes(captured.behavior_id), false, afterRetire);
  assert.equal(afterRetire.includes("## Governing behaviors"), false, afterRetire);
});

// verifies: B-1ede1e12
test("moving a behavior off a path with amend --applies-to clears the row it left behind", () => {
  const root = workspace();
  const goalId = readyGoal(root, "governing-applies-to-moved", ["--in", "src/limiter.ts"]);
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  assert.ok(goalDocument(root, goalId).includes(captured.behavior_id));

  gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id, "--applies-to", "src/quota.ts"]);
  const after = goalDocument(root, goalId);
  assert.equal(after.includes(captured.behavior_id), false, after);
});

// verifies: B-947e5c4c
test("goal.md shows a close-time waiver as unaffected in the satisfied window", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "governing-waived-rendered");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  recordChangeDirectly(gdd, root, goalId, "WORK-0001", ["src/limiter.ts"]);
  gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter rejects a client over its quota with 429.",
    "--applies-to", "src/limiter.ts"]);

  const closed = gdd(root, ["goal", "close", "--goal", goalId,
    "--unaffected", `${captured.behavior_id}|the per-IP counting this behavior states was neither read nor rewritten`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));

  // The document is written inside the same commit that appends the
  // goal.satisfied event carrying the waiver, and reads it from the event it is
  // about to write. Before this it rendered "undisposed" — the word meaning the
  // goal said nothing about the rule — until `goal accept` or `gdd render` ran.
  const rendered = goalDocument(root, goalId);
  const row = rendered.split("\n").find((line) => line.includes(captured.behavior_id));
  assert.ok(row, rendered);
  assert.ok(row.includes("unaffected"), row);
});

// verifies: B-8967e21d, B-1ede1e12
test("refusing a goal retires what it established and clears the row from another live goal's document", () => {
  const root = workspace();
  // The establishing goal records no source change, so the cancel's reversal
  // declines and the retirement is the only thing under test.
  const establisher = readyGoal(root, "governing-refused-establisher");
  const captured = gdd(root, ["behavior", "capture", "--goal", establisher,
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/shared.ts"]);
  assert.equal(gdd(root, ["goal", "close", "--goal", establisher]).ok, true);

  const reader = readyGoal(root, "governing-refused-reader", ["--in", "src/shared.ts"]);
  assert.ok(goalDocument(root, reader).includes(captured.behavior_id));

  // Refusing the goal that established it retires the behavior. Before this,
  // retireEstablishedBehaviors was the one catalog write that changed a
  // rendered field without pushing to the goals rendering it: the row stayed,
  // reading "undisposed" — a binding rule to deal with — for a behavior that
  // no longer exists.
  const cancelled = gdd(root, ["goal", "cancel", "--goal", establisher,
    "--reason", "the outcome was not wanted", "--approved-by", "a person"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.deepEqual(cancelled.event.payload.retired_behaviors, [captured.behavior_id]);

  const after = goalDocument(root, reader);
  assert.equal(after.includes(captured.behavior_id), false, after);
  assert.deepEqual(gdd(root, ["status", "--goal", reader]).governing_behaviors, undefined);
});

/* --------------------------------------- a catalog record that will not parse */

/**
 * The projection now reads the whole catalog on the hot paths — every commit,
 * `status`, `next`, `goal start --in`, `gdd render`. A merge conflict in
 * `.gdd/behaviors/*.json` leaves conflict markers, which are not JSON, and
 * before this every one of those commands refused `unreadable_state` for the
 * whole workspace — `gdd render`, the documented repair, included.
 */
function corruptBehavior(root, behaviorId) {
  writeFileSync(join(root, ".gdd", "behaviors", `${behaviorId}.json`),
    "<<<<<<< HEAD\n{ \"id\": \"broken\"\n=======\n{ \"id\": \"also broken\"\n>>>>>>> theirs\n");
}

// verifies: B-11c2cd37
test("an unreadable behavior record leaves status and next reporting the rest of the catalog", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const broken = gdd(root, ["behavior", "capture",
    "--statement", "The quota resets at midnight UTC.",
    "--applies-to", "src/quota.ts"]);
  const goalId = readyGoal(root, "governing-unreadable", ["--in", "src/limiter.ts"]);
  corruptBehavior(root, broken.behavior_id);

  const status = gdd(root, ["status", "--goal", goalId, "--full"]);
  assert.equal(status.ok, true, JSON.stringify(status));
  // The readable record still governs, and the unreadable one is named rather
  // than silently absent: a shorter list is otherwise indistinguishable from a
  // path nothing governs.
  assert.deepEqual(status.governing_behaviors.map((row) => row.behavior_id), [captured.behavior_id]);
  assert.deepEqual(status.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
  assert.equal(status.unreadable_behaviors[0].path, `.gdd/behaviors/${broken.behavior_id}.json`);

  const next = gdd(root, ["next", "--goal", goalId, "--full"]);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.deepEqual(next.governing_behaviors.map((row) => row.behavior_id), [captured.behavior_id]);
  assert.deepEqual(next.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
});

test("a commit, a goal start, and gdd render all survive an unreadable behavior record", () => {
  const root = workspace();
  const broken = gdd(root, ["behavior", "capture",
    "--statement", "The quota resets at midnight UTC.",
    "--applies-to", "src/quota.ts"]);
  const goalId = readyGoal(root, "governing-unreadable-commit", ["--in", "src/limiter.ts"]);
  // Minted before the corruption: `behavior capture` reads the whole catalog
  // to mint an id and refused this way before this goal existed, which is a
  // pre-existing refusal and not what is under test here.
  const root2Defect = fixtureDefectBehavior(root);
  corruptBehavior(root, broken.behavior_id);

  // Every state change writes the projection, which is what reads the catalog.
  const recorded = gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  // `writeGoalSnapshot` already read the catalog for the projection this
  // commit wrote; the command's own response owes the same rows rather than
  // staying silent while `goal.md` alone names the file.
  // verifies: B-11c2cd37
  assert.deepEqual(recorded.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
  assert.equal(recorded.unreadable_behaviors[0].path, `.gdd/behaviors/${broken.behavior_id}.json`);
  assert.ok(recorded.unreadable_behaviors[0].error, JSON.stringify(recorded));

  // A fresh goal declaring scope reads the catalog before it has a graph.
  const started = gdd(root, ["goal", "start", "--title", "another", "--slug", "governing-unreadable-start",
    "--outcome", "The other thing is shipped and observable in production",
    "--success", "The other thing responds on its health endpoint", "--in", "src/limiter.ts",
    ...FIXTURE_NONE, "--from-defect", root2Defect]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // verifies: B-11c2cd37
  assert.deepEqual(started.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
  assert.equal(started.unreadable_behaviors[0].path, `.gdd/behaviors/${broken.behavior_id}.json`);
  assert.ok(started.unreadable_behaviors[0].error, JSON.stringify(started));

  // The tool that repairs projections is one of the commands that stopped
  // working, which closed the documented route out.
  const rendered = gdd(root, ["render"]);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));

  // The document says the list may be incomplete and names the file, rather
  // than showing a table that quietly dropped a row.
  const document = goalDocument(root, goalId);
  assert.ok(document.includes("## Governing behaviors"), document);
  assert.ok(document.includes(`.gdd/behaviors/${broken.behavior_id}.json`), document);
  assert.ok(document.includes("may be incomplete"), document);

  // The document note is not the only place the corrupt record has to show
  // up: `status`, `next`, and `behaviors` already carry it on their own
  // response, and `render` computes the identical row to write the note —
  // returning nothing from the command itself would be the one projection
  // that named the file to `goal.md` and stayed silent to its own caller.
  // verifies: B-11c2cd37
  const row = rendered.unreadable_behaviors.find((item) => item.behavior_id === broken.behavior_id);
  assert.ok(row, JSON.stringify(rendered));
  assert.equal(row.path, `.gdd/behaviors/${broken.behavior_id}.json`, JSON.stringify(row));
  assert.ok(row.error, JSON.stringify(row));
});

// verifies: B-11c2cd37
test("a mutation's response omits unreadable_behaviors when the catalog has no unreadable record", () => {
  const root = workspace();
  const goalId = readyGoal(root, "governing-readable-only", ["--in", "src/limiter.ts"]);

  const recorded = gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  assert.equal(recorded.unreadable_behaviors, undefined, JSON.stringify(recorded));

  const started = gdd(root, ["goal", "start", "--title", "another", "--slug", "governing-readable-only-start",
    "--outcome", "The other thing is shipped and observable in production",
    "--success", "The other thing responds on its health endpoint", "--in", "src/limiter.ts"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.unreadable_behaviors, undefined, JSON.stringify(started));
});

// verifies: B-11c2cd37
test("a mutation and a goal start report a misnamed behavior file the same way commands already do", () => {
  const root = workspace();
  const goalId = readyGoal(root, "governing-misnamed-mutation", ["--in", "src/limiter.ts"]);
  misnamedBehaviorFile(root, "notes.json", "{\n");
  const expectedPath = ".gdd/behaviors/notes.json";

  const recorded = gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const recordedRow = recorded.unreadable_behaviors.find((row) => row.path === expectedPath);
  assert.ok(recordedRow, JSON.stringify(recorded));
  assert.equal(recordedRow.behavior_id, null, JSON.stringify(recordedRow));
  assert.ok(recordedRow.error, JSON.stringify(recordedRow));

  const started = gdd(root, ["goal", "start", "--title", "another", "--slug", "governing-misnamed-mutation-start",
    "--outcome", "The other thing is shipped and observable in production",
    "--success", "The other thing responds on its health endpoint", "--in", "src/limiter.ts"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const startedRow = started.unreadable_behaviors.find((row) => row.path === expectedPath);
  assert.ok(startedRow, JSON.stringify(started));
  assert.equal(startedRow.behavior_id, null, JSON.stringify(startedRow));
});

// verifies: B-11c2cd37
test("gdd render reports a misnamed behavior file once, not once per goal it reaches", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const first = readyGoal(root, "render-misnamed-first", ["--in", "src/limiter.ts"]);
  const second = readyGoal(root, "render-misnamed-second", ["--in", "src/limiter.ts"]);
  misnamedBehaviorFile(root, "notes.json", "{\n");
  const expectedPath = ".gdd/behaviors/notes.json";

  const rendered = gdd(root, ["render"]);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  const rows = rendered.unreadable_behaviors.filter((item) => item.path === expectedPath);
  assert.equal(rows.length, 1, JSON.stringify(rendered));
  assert.equal(rows[0].behavior_id, null, JSON.stringify(rows));
  assert.ok(rows[0].error, JSON.stringify(rows));

  // Both goals still rendered, unbroken by the file the response is naming.
  assert.ok(goalDocument(root, first).includes(expectedPath), goalDocument(root, first));
  assert.ok(goalDocument(root, second).includes(expectedPath), goalDocument(root, second));
});

// verifies: B-11c2cd37, B-2e64662c
test("an unreadable behavior a goal preserves does not break the goal's own projection", () => {
  const root = workspace();
  const captured = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "governing-unreadable-preserved", ["--preserves", captured.behavior_id]);
  // No scope and no recorded change: the catalog scan does not run, and the
  // only behavior this goal reads is the one its constraint names.
  corruptBehavior(root, captured.behavior_id);

  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.deepEqual(status.unreadable_behaviors.map((row) => row.behavior_id), [captured.behavior_id]);

  // The gate is not softened by being readable: whether the preserved behavior
  // carries a defect cannot be answered, so the check fails and the goal cannot
  // close — it just says why instead of taking `status` down.
  const check = status.failing.find((item) => item.id === "preserved_behavior_defects");
  assert.equal(check.passed, false, JSON.stringify(check));
  assert.ok(check.errors[0].includes("could not be read"), JSON.stringify(check));

  const recorded = gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
});

/**
 * The stage `gdd next` reaches once implementation work is settled and every
 * completion predicate passes — the one stage at which the selection policy
 * reads the whole catalog, to choose between `capture_behavior` and
 * `close_goal`. Every test above stops short of it, which is how an unguarded
 * read survived the first repair.
 */
function preCloseGoal(root, slug, { changed = null, extra = [] } = {}) {
  const goalId = readyGoal(root, slug, extra);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  if (changed) recordChangeDirectly(gdd, root, goalId, "WORK-0001", [changed]);
  satisfyCertificationCloseChecks(root, goalId, "2026-09-07T12:00:00Z");
  return goalId;
}

// verifies: B-11c2cd37
test("an unreadable behavior record leaves next and status working at the capture-or-close stage", () => {
  const root = workspace();
  const broken = gdd(root, ["behavior", "capture",
    "--statement", "The quota resets at midnight UTC.",
    "--applies-to", "src/quota.ts"]);
  const goalId = preCloseGoal(root, "governing-unreadable-preclose", { changed: "src/limiter.ts" });
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "capture_behavior");

  corruptBehavior(root, broken.behavior_id);

  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.action, "capture_behavior");
  assert.deepEqual(next.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);

  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.next.action, "capture_behavior");
});

// verifies: B-11c2cd37
test("the capture-or-close advisory names the record it skipped even when nothing else scans the catalog", () => {
  const root = workspace();
  const broken = gdd(root, ["behavior", "capture",
    "--statement", "The quota resets at midnight UTC.",
    "--applies-to", "src/quota.ts"]);
  // No scope and no recorded change: `governingBehaviors` returns early, so the
  // advisory's own read is the only one touching the catalog. A silent skip
  // here would answer `close_goal` on a catalog it could not read.
  const goalId = preCloseGoal(root, "governing-unreadable-advisory");
  corruptBehavior(root, broken.behavior_id);

  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.action, "capture_behavior");
  assert.deepEqual(next.governing_behaviors, undefined);
  assert.deepEqual(next.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
});

// verifies: B-73358733
test("goal close with a changed set refuses legibly when a catalog record will not parse", () => {
  const root = workspace();
  const broken = gdd(root, ["behavior", "capture",
    "--statement", "The quota resets at midnight UTC.",
    "--applies-to", "src/quota.ts"]);
  const goalId = preCloseGoal(root, "governing-unreadable-close", { changed: "src/limiter.ts" });
  gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter rejects a client over its quota with 429.",
    "--applies-to", "src/limiter.ts"]);
  corruptBehavior(root, broken.behavior_id);

  // The overlap and delta gates both ask what the catalog says about the paths
  // this goal changed, and neither can answer over a record that will not
  // parse. Refusing is right; refusing with the file named is the difference
  // between a gate and a crash.
  const blocked = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_state_unreadable", JSON.stringify(blocked));
  assert.deepEqual(blocked.details.behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
  assert.equal(blocked.details.behaviors[0].path, `.gdd/behaviors/${broken.behavior_id}.json`);
});

// `resolvesList` inside `validateGoal`'s `from_defect_resolution` check reads
// `goal.resolves` unioned with `origin.defect_behavior_id` with no guard at
// all until this fix, so the one record a `--from-defect` goal is guaranteed
// to carry could take `gdd status` and `gdd next` down with `unreadable_state`
// -- not just `goal close`, which every other unreadable-catalog test here
// covers. B-11c2cd37 is the promise that no projection dies this way.
// verifies: B-11c2cd37
test("an unreadable from-defect behavior record leaves status and next reporting ok:true, and still fails the audit", () => {
  const root = workspace();
  const bad = gdd(root, ["behavior", "capture",
    "--statement", "The defective rule is active.",
    "--applies-to", "src/a.ts",
    "--defect", "the rule is false"]);
  const started = gdd(root, ["goal", "start", "--title", "Probe",
    "--outcome", "The defect is fixed.", "--success", "The fix is verified.",
    ...FIXTURE_NONE, "--from-defect", bad.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  corruptBehavior(root, bad.behavior_id);

  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.deepEqual(status.unreadable_behaviors.map((row) => row.behavior_id), [bad.behavior_id]);
  assert.equal(status.unreadable_behaviors[0].path, `.gdd/behaviors/${bad.behavior_id}.json`);
  // The check still fails -- an unreadable defect record is not evidence the
  // defect is resolved -- it just says why instead of crashing the command.
  const statusCheck = status.failing.find((item) => item.id === "from_defect_resolution");
  assert.equal(statusCheck.passed, false, JSON.stringify(statusCheck));
  assert.ok(statusCheck.errors[0].includes("could not be read"), JSON.stringify(statusCheck));

  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.deepEqual(next.unreadable_behaviors.map((row) => row.behavior_id), [bad.behavior_id]);

  const audit = gdd(root, ["audit", "--goal", goalId]);
  assert.equal(audit.ok, false, JSON.stringify(audit));
  const auditCheck = audit.goals[0].checks.find((item) => item.id === "from_defect_resolution");
  assert.equal(auditCheck.passed, false, JSON.stringify(auditCheck));
  assert.ok(auditCheck.errors[0].includes("could not be read"), JSON.stringify(auditCheck));
});

// A record the closing goal promised to retire is read by `enforceRetires`,
// which decides whether the promise was kept. That read used to be the first
// one the close made of the catalog and it was unguarded, so the one record a
// `--retires` goal is guaranteed to read was the one that could still take the
// close down with `unreadable_state` and an absolute path — the
// workspace-is-broken shape `enforceReadableCatalog` exists to replace.

// verifies: B-73358733
test("goal close refuses legibly when the record it promised to retire will not parse", () => {
  const root = workspace();
  const doomed = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = preCloseGoal(root, "retires-unreadable-close",
    { changed: "src/limiter.ts", extra: ["--retires", doomed.behavior_id] });
  corruptBehavior(root, doomed.behavior_id);

  const blocked = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_state_unreadable", JSON.stringify(blocked));
  assert.deepEqual(blocked.details.behaviors.map((row) => row.behavior_id), [doomed.behavior_id]);
  // Workspace-relative, like every other catalog refusal. An absolute path is
  // the tell that a raw `readBehavior` throw escaped a gate.
  assert.equal(blocked.details.behaviors[0].path, `.gdd/behaviors/${doomed.behavior_id}.json`);
});

// verifies: B-73358733
test("a retire promise over an unreadable record refuses legibly even with no changed set", () => {
  const root = workspace();
  const doomed = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  // `enforceReadableCatalog` skips an empty changed set, because the overlap
  // and delta gates it fronts both do. `enforceRetires` does not skip: the
  // promise was made whether or not a diff was recorded, so this is the route
  // reordering alone leaves open.
  const goalId = readyGoal(root, "retires-unreadable-nochange", ["--retires", doomed.behavior_id]);
  corruptBehavior(root, doomed.behavior_id);

  const blocked = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_state_unreadable", JSON.stringify(blocked));
  assert.deepEqual(blocked.details.behaviors.map((row) => row.behavior_id), [doomed.behavior_id]);
  assert.equal(blocked.details.behaviors[0].path, `.gdd/behaviors/${doomed.behavior_id}.json`);
});

// verifies: B-a895b845
test("a readable retire promise the goal did not keep still refuses retire_not_completed", () => {
  const root = workspace();
  const doomed = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = readyGoal(root, "retires-unkept", ["--retires", doomed.behavior_id]);

  const blocked = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "retire_not_completed", JSON.stringify(blocked));
  assert.deepEqual(blocked.details.pending, [{ behavior_id: doomed.behavior_id, reason: "still_active" }]);
});

/* --------------------------------------- a behavior file misnamed off its id */

/**
 * `listBehaviors` filters `.gdd/behaviors/*.json` entries by
 * `BEHAVIOR_ID_PATTERN` before any parse, so a stray file under some other
 * name — a `notes.json` left beside the catalog, or a real record renamed to
 * something like `B-0213321a (copy).json` — never reaches a parser at all.
 * Detection is by filename alone, so a garbage-content file and a
 * validly-shaped record are misnamed identically; both variants below prove
 * it the same way the unparseable-record tests above prove parsing failure.
 */
function misnamedBehaviorFile(root, name, content) {
  writeFileSync(join(root, ".gdd", "behaviors", name), content);
}

const MISNAMED_VARIANTS = [
  { key: "garbage", name: "notes.json", content: "{\n" },
  {
    key: "validshape",
    name: "B-0213321a (copy).json",
    content: JSON.stringify({
      id: "B-0213321a", statement: "The limiter counts requests per client IP.", status: "active",
      applies_to: ["src/limiter.ts"], group: [], source: { kind: "manual" },
      created_at: "2026-09-07T12:00:00Z", updated_at: "2026-09-07T12:00:00Z",
    }),
  },
];

function behaviordeltaCase1(variant) {
    const root = workspace();
    const kept = gdd(root, ["behavior", "capture",
      "--statement", "The limiter counts requests per client IP and Standard field.",
      "--applies-to", "src/limiter.ts"]);
    const goalId = readyGoal(root, `misnamed-status-${variant.key}`, ["--in", "src/limiter.ts"]);
    misnamedBehaviorFile(root, variant.name, variant.content);
    const expectedPath = `.gdd/behaviors/${variant.name}`;

    const status = gdd(root, ["status", "--goal", goalId]);
    assert.equal(status.ok, true, JSON.stringify(status));
    const statusRow = status.unreadable_behaviors.find((row) => row.path === expectedPath);
    assert.ok(statusRow, JSON.stringify(status));
    assert.equal(statusRow.behavior_id, null, JSON.stringify(statusRow));
    assert.ok(statusRow.error, JSON.stringify(statusRow));

    const next = gdd(root, ["next", "--goal", goalId]);
    assert.equal(next.ok, true, JSON.stringify(next));
    assert.ok(next.unreadable_behaviors.some((row) => row.path === expectedPath), JSON.stringify(next));

    // `listBehaviors` still returns only valid ids: the misnamed file is never
    // counted as a listing entry, only reported beside it.
    const listed = gdd(root, ["behaviors", "--applies-to", "src/limiter.ts"]);
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.equal(listed.count, 1, JSON.stringify(listed));
    assert.ok(listed.unreadable_behaviors.some((row) => row.path === expectedPath), JSON.stringify(listed));
    assert.equal(gdd(root, ["behaviors", "--behavior", kept.behavior_id]).count, 1);
  }

function behaviordeltaCase2(variant) {
    const root = workspace();
    const goalId = preCloseGoal(root, `misnamed-close-${variant.key}`, { changed: "src/limiter.ts" });
    gdd(root, ["behavior", "capture", "--goal", goalId,
      "--statement", "The limiter rejects a client over its quota with 429.",
      "--applies-to", "src/limiter.ts"]);
    misnamedBehaviorFile(root, variant.name, variant.content);
    const expectedPath = `.gdd/behaviors/${variant.name}`;

    const blocked = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]);
    assert.equal(blocked.ok, false, JSON.stringify(blocked));
    assert.equal(blocked.code, "behavior_state_unreadable", JSON.stringify(blocked));
    const blockedRow = blocked.details.behaviors.find((row) => row.path === expectedPath);
    assert.ok(blockedRow, JSON.stringify(blocked));
    assert.equal(blockedRow.behavior_id, null, JSON.stringify(blockedRow));
  }

// verifies: B-11c2cd37
test("status, next, and behaviors name a behavior file misnamed with garbage content", () => behaviordeltaCase1({"key":"garbage","name":"notes.json","content":"{\n"}));

// verifies: B-73358733
test("goal close refuses with behavior_state_unreadable over a behavior file misnamed with garbage content", () => behaviordeltaCase2({"key":"garbage","name":"notes.json","content":"{\n"}));

// verifies: B-11c2cd37
test("status, next, and behaviors name a behavior file misnamed with validshape content", () => behaviordeltaCase1({"key":"validshape","name":"B-0213321a (copy).json","content":"{\"id\":\"B-0213321a\",\"statement\":\"The limiter counts requests per client IP.\",\"status\":\"active\",\"applies_to\":[\"src/limiter.ts\"],\"group\":[],\"source\":{\"kind\":\"manual\"},\"created_at\":\"2026-09-07T12:00:00Z\",\"updated_at\":\"2026-09-07T12:00:00Z\"}"}));

// verifies: B-73358733
test("goal close refuses with behavior_state_unreadable over a behavior file misnamed with validshape content", () => behaviordeltaCase2({"key":"validshape","name":"B-0213321a (copy).json","content":"{\"id\":\"B-0213321a\",\"statement\":\"The limiter counts requests per client IP.\",\"status\":\"active\",\"applies_to\":[\"src/limiter.ts\"],\"group\":[],\"source\":{\"kind\":\"manual\"},\"created_at\":\"2026-09-07T12:00:00Z\",\"updated_at\":\"2026-09-07T12:00:00Z\"}"}));

/* ------------------------- a sibling goal's state that will not parse */

function corruptGoalState(root, goalId, file) {
  writeFileSync(join(root, ".gdd", "goals", goalId, file),
    "<<<<<<< HEAD\n{ \"id\": \"broken\"\n=======\n{ \"id\": \"also broken\"\n>>>>>>> theirs\n");
}

function behaviordeltaCase3(file) {
    const root = workspace();
    const owner = readyGoal(root, `capture-fanout-owner-${file.slice(0, 5)}`, ["--in", "src/limiter.ts"]);
    const sibling = readyGoal(root, `capture-fanout-sibling-${file.slice(0, 5)}`, ["--in", "src/limiter.ts"]);
    corruptGoalState(root, sibling, file);

    // The fan-out runs after the catalog write. Before this it threw, so the
    // command reported failure for a record that was already on disk, and the
    // retry it invited refused `duplicate_behavior`.
    const captured = gdd(root, ["behavior", "capture", "--goal", owner,
      "--statement", "The limiter rejects a client over its quota with 429.",
      "--applies-to", "src/limiter.ts"]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
    assert.deepEqual(captured.unreadable_goals.map((row) => row.goal_id), [sibling]);

    // The write and the report agree: the record is listed, and the document
    // the fan-out could reach carries the row.
    const listed = gdd(root, ["behaviors", "--applies-to", "src/limiter.ts"]);
    assert.equal(listed.count, 1, JSON.stringify(listed));
    assert.ok(goalDocument(root, owner).includes(captured.behavior_id));
  }

// verifies: B-1ede1e12
test("a capture whose document fan-out cannot read a sibling graph.json still succeeds and names the goal", () => behaviordeltaCase3("graph.json"));

// verifies: B-1ede1e12
test("a capture whose document fan-out cannot read a sibling goal.json still succeeds and names the goal", () => behaviordeltaCase3("goal.json"));

// verifies: B-1ede1e12
test("an amend whose document fan-out cannot read a sibling goal still succeeds and names the goal", () => {
  const root = workspace();
  const owner = readyGoal(root, "amend-fanout-owner", ["--in", "src/limiter.ts"]);
  const captured = gdd(root, ["behavior", "capture", "--goal", owner,
    "--statement", "The limiter rejects a client over its quota with 429.",
    "--applies-to", "src/limiter.ts"]);
  const sibling = readyGoal(root, "amend-fanout-sibling", ["--in", "src/limiter.ts"]);
  corruptGoalState(root, sibling, "graph.json");

  const amended = gdd(root, ["behavior", "amend", "--behavior", captured.behavior_id, "--goal", owner,
    "--statement", "The limiter rejects a client over its quota with 429 and a Retry-After header."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(amended.unreadable_goals.map((row) => row.goal_id), [sibling]);
  assert.ok(goalDocument(root, owner).includes("Retry-After"));
});

// verifies: B-11c2cd37
test("behavior capture survives an unreadable neighbour record and names it", () => {
  const root = workspace();
  const broken = gdd(root, ["behavior", "capture",
    "--statement", "The quota resets at midnight UTC.",
    "--applies-to", "src/quota.ts"]);
  const goalId = preCloseGoal(root, "capture-unreadable-neighbour", { changed: "src/limiter.ts" });
  corruptBehavior(root, broken.behavior_id);
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "capture_behavior");

  // The action `next` names has to be takeable. `also_governing` is advice —
  // the other rules over this path, put in front of the capturing agent — and
  // advice that cannot be assembled is not a reason to refuse the capture.
  const captured = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter rejects a client over its quota with 429.",
    "--applies-to", "src/limiter.ts"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  assert.deepEqual(captured.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
  assert.equal(captured.unreadable_behaviors[0].path, `.gdd/behaviors/${broken.behavior_id}.json`);
});

// verifies: B-11c2cd37
test("gdd behaviors and gdd bugs list what parses and name what does not", () => {
  const root = workspace();
  const kept = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const broken = gdd(root, ["behavior", "capture",
    "--statement", "The quota resets at midnight UTC.",
    "--applies-to", "src/quota.ts"]);
  corruptBehavior(root, broken.behavior_id);

  // The command CLAUDE.md tells an agent to run before touching a path. One
  // unparseable record elsewhere in the catalog used to answer it with
  // `unreadable_state`, which reads as "the workspace is broken" when the
  // truth is "one file is, and here it is".
  const listed = gdd(root, ["behaviors", "--applies-to", "src/limiter.ts"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.count, 1);
  assert.deepEqual(listed.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);

  const reported = gdd(root, ["bugs"]);
  assert.equal(reported.ok, true, JSON.stringify(reported));
  assert.deepEqual(reported.unreadable_behaviors.map((row) => row.behavior_id), [broken.behavior_id]);
  // The listing is still a listing: the readable record is present, not lost
  // with the unreadable one.
  assert.equal(gdd(root, ["behaviors", "--behavior", kept.behavior_id]).count, 1);
});

// verifies: B-1ede1e12
test("a sibling goal whose state parses but is not usable does not fail the capture either", () => {
  const root = workspace();
  const owner = readyGoal(root, "capture-fanout-unusable-owner", ["--in", "src/limiter.ts"]);
  const sibling = readyGoal(root, "capture-fanout-unusable", ["--in", "src/limiter.ts"]);
  // Parseable is not usable: `[]` is valid JSON and renders to nothing, or
  // throws inside the renderer — after the write, which is the same failure
  // by a different door.
  writeFileSync(join(root, ".gdd", "goals", sibling, "graph.json"), "[]\n");

  const captured = gdd(root, ["behavior", "capture", "--goal", owner,
    "--statement", "The limiter rejects a client over its quota with 429.",
    "--applies-to", "src/limiter.ts"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  assert.deepEqual(captured.unreadable_goals.map((row) => row.goal_id), [sibling]);
  assert.ok(goalDocument(root, owner).includes(captured.behavior_id));
});

// verifies: B-87f5274c
test("next stops asking for a capture once the goal's delta is an amendment or a kept retirement", () => {
  const root = workspace();
  const existing = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = preCloseGoal(root, "advisory-amend-delta", { changed: "src/limiter.ts" });
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "capture_behavior");

  // Close counts an amendment as the delta. The advisory asked only about
  // captures, so it kept naming capture_behavior for a goal whose honest delta
  // was a correction — advice contradicting the gate, answerable only with the
  // redundant capture the advisory exists to avoid.
  gdd(root, ["behavior", "amend", "--behavior", existing.behavior_id, "--goal", goalId,
    "--statement", "The limiter counts requests per client IP and per API key."]);
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "close_goal");
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.ts"]).ok, true);
});

// verifies: B-87f5274c
test("an unkept --retires promise is not yet a delta for the advisory either", () => {
  const root = workspace();
  const doomed = gdd(root, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  const goalId = preCloseGoal(root, "advisory-retire-delta", { changed: "src/limiter.ts", extra: ["--retires", doomed.behavior_id] });
  // Promised, not kept: close would refuse retire_not_completed, so the
  // advisory must not treat the promise as the statement.
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "capture_behavior");

  gdd(root, ["behavior", "remove", "--behavior", doomed.behavior_id,
    "--reason", "the limiter no longer counts per IP", "--approved-by", "a person"]);
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "close_goal");
});
