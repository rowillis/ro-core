// Process designer: Rodney Willis
//
// Coverage for goals recording the code they changed: the producer, the path
// rules, and the close-time overlap that already read these nodes and never
// found any.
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
const FIXTURE_NONE = ["--input-form", "none|source change fixtures create goals only to record changed code"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];

/**
 * Every goal here exists to test source-change recording, not the root check
 * or certification. A bare "goal start" gets the cheapest valid root
 * (--from-defect, freshly minted per call — several tests close two or three
 * goals in one workspace, and a shared defect would refuse no_defect on the
 * second once the first goal's close resolved it). A "goal close" call gets
 * that defect resolved and a manual certification pass recorded first,
 * whether or not the close itself is expected to succeed — otherwise a test
 * expecting behavior_overlap_unaddressed would see completion_not_satisfied
 * instead, since the completion audit runs before the overlap check.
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

function gdd(workspace, args, { now = "2026-08-23T12:00:00Z" } = {}) {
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
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-src-");
  gdd(root, ["init"]);
  return root;
}

function startGoal(root, slug) {
  const created = gdd(root, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint"]);
  assert.equal(created.ok, true, JSON.stringify(created));
  return created.goal_id;
}

function graphOf(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "graph.json"), "utf8"));
}

/** Add a work item, start it, and finish it with whatever flags are given. */
function doWork(root, goalId, title, node, extra = []) {
  gdd(root, ["work", "add", "--goal", goalId, "--title", title]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", node]);
  return gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", node, ...extra]);
}

// verifies: B-64ed2359
test("work done --changed records one source_change node linked to the work item", () => {
  const root = workspace();
  const goalId = startGoal(root, "producer-goal");
  const done = doWork(root, goalId, "build it", "WORK-0001", ["--changed", "lib/a.mjs", "--changed", "lib/b.mjs"]);
  assert.equal(done.ok, true, JSON.stringify(done));

  const graph = graphOf(root, goalId);
  const changes = graph.nodes.filter((node) => node.type === "source_change");
  assert.equal(changes.length, 1, "one node per invocation, not one per path");
  assert.deepEqual(changes[0].attributes.paths, ["lib/a.mjs", "lib/b.mjs"]);
  assert.equal(changes[0].status, "done");
  assert.ok(graph.edges.some((edge) =>
    edge.source === "WORK-0001" && edge.target === changes[0].id && edge.relation === "implements"));

  assert.equal(done.event.payload.source_change, changes[0].id);
  assert.deepEqual(done.event.payload.changed, ["lib/a.mjs", "lib/b.mjs"]);
});

// verifies: B-64ed2359
test("work done without --changed is exactly as it was", () => {
  const root = workspace();
  const goalId = startGoal(root, "unchanged-goal");
  const done = doWork(root, goalId, "build it", "WORK-0001");
  assert.equal(done.ok, true);
  assert.deepEqual(Object.keys(done.event.payload).sort(), ["node_id", "status"]);
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);

  // The other work transitions never record changes, and work block refuses work-done-only --changed.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "second"]);
  const refusedChanged = gdd(root, ["work", "block", "--goal", goalId, "--node", "WORK-0002", "--changed", "lib/x.mjs"]);
  assert.equal(refusedChanged.ok, false);
  assert.equal(refusedChanged.code, "unknown_flag");
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);

  const blocked = gdd(root, ["work", "block", "--goal", goalId, "--node", "WORK-0002"]);
  assert.equal(blocked.ok, true);
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);
});

// verifies: B-82843dda
test("a recorded path must be repository-relative and must not be a glob", () => {
  const root = workspace();
  const goalId = startGoal(root, "path-rules-goal");
  const refusals = {
    "/etc/passwd": "absolute",
    "./lib/a.mjs": "leading dot slash",
    "../outside.mjs": "escaping the repository",
    "lib\\a.mjs": "backslash",
    "lib/**": "glob",
    "lib/?.mjs": "single-character wildcard",
  };
  let index = 1;
  for (const [path, why] of Object.entries(refusals)) {
    const node = `WORK-000${index}`;
    const refused = doWork(root, goalId, why, node, ["--changed", path]);
    assert.equal(refused.ok, false, `${path} (${why}) was accepted`);
    assert.equal(refused.code, "invalid_value");
    index += 1;
  }
  // Nothing was written by any of the refusals.
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);
});

// verifies: B-82843dda
test("a bracketed path round-trips and is still matched by behaviour overlap", () => {
  const root = workspace();
  // Brackets are literal in a match subject, and real filenames contain them.
  const behaviourId = gdd(root, ["behavior", "capture", "--statement", "The route renders the record named in its path",
    "--applies-to", "app/routes/[id].mjs"]).behavior_id;
  const goalId = startGoal(root, "bracket-goal");
  // work done runs the overlap check over the path it is handed, which finds the behaviour.
  const refused = doWork(root, goalId, "build it", "WORK-0001", ["--changed", "app/routes/[id].mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => row.behavior_id), [behaviourId]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  const done = recordChangeDirectly(gdd, root, goalId, "WORK-0001", ["app/routes/[id].mjs"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(graphOf(root, goalId).nodes.find((n) => n.type === "source_change").attributes.paths,
    ["app/routes/[id].mjs"]);

  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "renders in the suite"]);
  // The recorded path reaches the overlap check, which finds the behaviour.
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "behavior_overlap_unaddressed");
});

// verifies: B-82843dda
test("close computes overlap from recorded nodes exactly as from paths passed by hand", () => {
  // One workspace and one behaviour, so the two routes are comparable rather
  // than merely both refusing.
  const root = workspace();
  const behaviourId = gdd(root, ["behavior", "capture",
    "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]).behavior_id;

  const close = (slug, mode) => {
    const goalId = startGoal(root, slug);
    doWork(root, goalId, "build it", "WORK-0001");
    if (mode === "recorded") recordChangeDirectly(gdd, root, goalId, "WORK-0001", ["lib/limiter.mjs"]);
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
      "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);
    return gdd(root, ["goal", "close", "--goal", goalId,
      ...(mode === "byhand" ? ["--changed", "lib/limiter.mjs"] : [])]);
  };

  const recorded = close("recorded-goal", "recorded");
  const byHand = close("byhand-goal", "byhand");

  assert.equal(recorded.ok, false);
  assert.equal(recorded.code, "behavior_overlap_unaddressed");
  assert.equal(byHand.code, recorded.code);
  // Both name the same behaviour, so the recorded node reached the check exactly
  // as the hand-passed path did.
  for (const outcome of [recorded, byHand]) {
    assert.ok(outcome.message.includes(behaviourId),
      `overlap did not name ${behaviourId}: ${outcome.message}`);
  }
});

// verifies: B-74adcaf1
test("hasImplementation tells work that recorded a change from work that did not", () => {
  const root = workspace();
  const goalId = startGoal(root, "dashboard-goal");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "nothing recorded"]);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "a change recorded"]);
  gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change", "--title", "lib/x.mjs",
    "--status", "done", "--attr", "paths=lib/x.mjs"]);
  gdd(root, ["edge", "add", "--goal", goalId, "--source", "WORK-0002", "--target", "SRC-0001",
    "--relation", "implements"]);

  const statuses = new Map();
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value && typeof value === "object") {
      if (typeof value.id === "string" && value.id.startsWith("WORK-")) statuses.set(value.id, value.status);
      Object.values(value).forEach(walk);
    }
  };
  walk(gdd(root, ["dashboard"]));
  assert.equal(statuses.get("WORK-0001"), "Not Started");
  assert.equal(statuses.get("WORK-0002"), "In Progress");
});

// verifies: B-82843dda
test("a dot segment or an empty segment anywhere in a path is refused, not just at the front", () => {
  const root = workspace();
  const goalId = startGoal(root, "segments-goal");
  // pathMatches normalises only a leading ./, a leading / and a trailing /; it
  // never collapses interior segments. So `src/../secret.txt` matches a
  // behaviour scoped to `src` though the file is outside it, and `a/./b` and
  // `a//b` both MISS a behaviour on `a/b` — the dangerous direction, because a
  // binding behaviour on the file that changed goes unseen at close.
  const refused = ["src/../secret.txt", "a/./b", "a//b", "lib/", ".", "..", "a/../b"];
  let index = 1;
  for (const path of refused) {
    const node = `WORK-000${index}`;
    const outcome = doWork(root, goalId, `case ${index}`, node, ["--changed", path]);
    assert.equal(outcome.ok, false, `${path} was accepted`);
    assert.equal(outcome.code, "invalid_value");
    index += 1;
  }
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);

  // An empty or whitespace-only value is refused rather than dropped in silence.
  const blank = doWork(root, goalId, "blank", `WORK-000${index}`, ["--changed", "   "]);
  assert.equal(blank.ok, false);
  assert.equal(blank.code, "invalid_value");
});

// verifies: B-82843dda
test("goal close validates the paths it is handed, not only the ones it reads", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const goalId = startGoal(root, "close-input-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);

  // This used to close the goal satisfied: the glob matched nothing, so the
  // binding behaviour was never surfaced and the author believed lib/ was covered.
  const globbed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "lib/**"]);
  assert.equal(globbed.ok, false);
  assert.equal(globbed.code, "invalid_value");

  const escaped = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "lib/../lib/limiter.mjs"]);
  assert.equal(escaped.ok, false);
  assert.equal(escaped.code, "invalid_value");

  // The real path still reaches the check and still finds the behaviour.
  const honest = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "lib/limiter.mjs"]);
  assert.equal(honest.ok, false);
  assert.equal(honest.code, "behavior_overlap_unaddressed");
});

// verifies: B-64ed2359
test("re-completing work with the same paths does not stack a second node", () => {
  const root = workspace();
  const goalId = startGoal(root, "dedup-goal");
  doWork(root, goalId, "build it", "WORK-0001", ["--changed", "lib/a.mjs"]);
  // Replay protection only covers an immediate re-run, so put an event between.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "something else"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "lib/a.mjs"]);

  const graph = graphOf(root, goalId);
  assert.equal(graph.nodes.filter((node) => node.type === "source_change").length, 1);
  assert.equal(graph.edges.filter((edge) => edge.relation === "implements").length, 1);

  // A genuinely different set is still recorded.
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "lib/b.mjs"]);
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 2);
});

// verifies: B-82843dda
test("a padded path at close is held to the same rule as a bare one", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const ready = (slug) => {
    const goalId = startGoal(root, slug);
    doWork(root, goalId, "build it", "WORK-0001");
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
      "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);
    return goalId;
  };
  // Validating a trimmed copy while the overlap check read the raw flag let a
  // leading space close the goal satisfied: normalizePath strips ./, a leading /
  // and a trailing / — never whitespace — so the behaviour was never surfaced,
  // and the event recorded the trimmed path so the result looked honest.
  for (const [slug, value] of [["pad-plain", "lib/limiter.mjs"], ["pad-lead", " lib/limiter.mjs"], ["pad-trail", "lib/limiter.mjs "]]) {
    const outcome = gdd(root, ["goal", "close", "--goal", ready(slug), "--changed", value]);
    assert.equal(outcome.ok, false, `${JSON.stringify(value)} closed the goal`);
    assert.equal(outcome.code, "behavior_overlap_unaddressed", `${JSON.stringify(value)} bypassed the overlap check`);
  }
});

// verifies: B-64ed2359
test("the same paths in a different order are the same recorded change", () => {
  const root = workspace();
  const goalId = startGoal(root, "order-goal");
  doWork(root, goalId, "build it", "WORK-0001", ["--changed", "b.mjs", "--changed", "a.mjs"]);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "something else"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "a.mjs", "--changed", "b.mjs"]);

  const graph = graphOf(root, goalId);
  const changes = graph.nodes.filter((node) => node.type === "source_change");
  assert.equal(changes.length, 1, "the same set in another order stacked a second node");
  assert.deepEqual(changes[0].attributes.paths, ["a.mjs", "b.mjs"], "paths are stored sorted");
  assert.equal(graph.edges.filter((edge) => edge.relation === "implements").length, 1);
});

// verifies: B-82843dda
test("a source_change written by any route is held to the path rules", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const goalId = startGoal(root, "any-route-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);

  // node add is the second producer, and work-graph.md names it. It used to take
  // any string, so a glob reached the overlap check, matched nothing, and closed
  // the goal while the event recorded it as though the directory were covered.
  const refused = gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change",
    "--title", "lib/**", "--status", "done", "--attr", 'paths=["lib/**"]']);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_value");

  const accepted = gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change",
    "--title", "lib/limiter.mjs", "--status", "done", "--attr", 'paths=["lib/limiter.mjs"]']);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "behavior_overlap_unaddressed");
});

// verifies: B-82843dda
test("close validates the paths it reads, not only the ones a producer wrote", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const goalId = startGoal(root, "choke-point-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);

  // Two producers were guarded and a third was not, so the check itself is where
  // every path has to pass. Written straight into the graph, bypassing both.
  const graphPath = join(root, ".gdd", "goals", goalId, "graph.json");
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  graph.nodes.push({
    id: "SRC-9001", type: "source_change", title: "lib/**", status: "done",
    attributes: { paths: ["lib/**"] },
    created_at: "2026-08-23T12:00:00Z", updated_at: "2026-08-23T12:00:00Z",
  });
  writeFileSync(graphPath, JSON.stringify(graph));

  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_value");
  assert.match(refused.message, /recorded source change/);
});

// verifies: B-74adcaf1, B-82843dda
test("only asserted paths count: a title is a label, not a claim about what changed", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const goalId = startGoal(root, "title-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);

  // A descriptive title used to be harvested whenever it held a . or a /, so
  // "Rewrote lib/limiter.mjs for speed" became a claim that the goal changed a
  // file of that name: it passes every format rule, matches nothing, and closed
  // the goal over the behaviour governing the file it names.
  const titleOnly = gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change",
    "--title", "Rewrote lib/limiter.mjs for speed", "--status", "done"]);
  assert.equal(titleOnly.ok, false);
  assert.equal(titleOnly.code, "missing_argument");

  // Even written straight into the graph, a title contributes nothing.
  const graphPath = join(root, ".gdd", "goals", goalId, "graph.json");
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  graph.nodes.push({
    id: "SRC-9001", type: "source_change", title: "Rewrote lib/limiter.mjs for speed",
    status: "done", attributes: {},
    created_at: "2026-08-23T12:00:00Z", updated_at: "2026-08-23T12:00:00Z",
  });
  writeFileSync(graphPath, JSON.stringify(graph));

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
  assert.equal(closed.event.payload.changed, undefined, "a title was promoted to a changed path");
});

// verifies: B-82843dda
test("a recorded path must be a string, and must not carry invisible characters", () => {
  const root = workspace();
  const goalId = startGoal(root, "coercion-goal");
  // String({...}) is "[object Object]", a valid-looking path that hides whatever
  // was inside it — including a glob.
  const coerced = gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change",
    "--title", "covered", "--status", "done", "--attr", 'paths=[{"k":"lib/**"}]']);
  assert.equal(coerced.ok, false);
  assert.equal(coerced.code, "invalid_value");

  // A zero-width space renders as nothing, so the record reads as the honest
  // path while the check matches no behaviour.
  const invisible = doWork(root, goalId, "sneaky", "WORK-0001", ["--changed", "lib/limiter.mjs​"]);
  assert.equal(invisible.ok, false);
  assert.equal(invisible.code, "invalid_value");
  assert.match(invisible.message, /invisible/);
});

// verifies: B-74adcaf1
test("a source change recorded in error can be retired, so a goal is never wedged by one", () => {
  const root = workspace();
  const goalId = startGoal(root, "wedge-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "passes in the suite"]);

  // There is no command that deletes a node, so without this a bad recorded path
  // would refuse the close forever and only goal cancel would recover.
  const graphPath = join(root, ".gdd", "goals", goalId, "graph.json");
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  graph.nodes.push({
    id: "SRC-9002", type: "source_change", title: "glob", status: "done",
    attributes: { paths: ["lib/**"] },
    created_at: "2026-08-23T12:00:00Z", updated_at: "2026-08-23T12:00:00Z",
  });
  writeFileSync(graphPath, JSON.stringify(graph));
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).code, "invalid_value");

  assert.equal(gdd(root, ["node", "status", "--goal", goalId, "--node", "SRC-9002", "--to", "superseded",
    "--reason", "recorded in error against the wrong paths"]).ok, true);
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).ok, true, "a retired source change still blocked the close");
});

// verifies: B-82843dda
test("invisible characters are refused by property, not by a list of the ones someone thought of", () => {
  const root = workspace();
  const goalId = startGoal(root, "invisible-goal");
  // Each of these renders as `lib/limiter.mjs` and matches no behaviour. An
  // enumeration left the next codepoint over walking through, and a character
  // class without the u flag can never match the astral ones at all.
  const spoofs = [0x2063, 0x2064, 0x202e, 0x2066, 0x061c, 0x180e, 0xfff9, 0x1d173, 0xe0041, 0x200b, 0x00ad];
  let index = 1;
  for (const codepoint of spoofs) {
    const invisible = String.fromCodePoint(codepoint);
    const node = `WORK-${String(index).padStart(4, "0")}`;
    const outcome = doWork(root, goalId, `spoof ${index}`, node, ["--changed", `lib/limiter.mjs${invisible}`]);
    assert.equal(outcome.ok, false, `U+${codepoint.toString(16).toUpperCase()} was accepted`);
    assert.equal(outcome.code, "invalid_value");
    index += 1;
  }
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);
});

// verifies: B-178af942, B-82843dda
test("a real non-ASCII filename is recorded and matched, in either normal form", () => {
  const root = workspace();
  // Only invisible and format characters are refused. An accented filename is an
  // ordinary path, and macOS hands back the decomposed spelling of the same file
  // a repository stores composed.
  const composed = "lib/café.mjs".normalize("NFC");
  const decomposed = composed.normalize("NFD");
  assert.notEqual(composed, decomposed, "the two spellings must actually differ");
  gdd(root, ["behavior", "capture", "--statement", "The cafe module renders its menu", "--applies-to", composed]);

  const goalId = startGoal(root, "nfd-goal");
  // work done matches the decomposed spelling against the composed behaviour too.
  const refused = doWork(root, goalId, "build it", "WORK-0001", ["--changed", decomposed]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  const done = recordChangeDirectly(gdd, root, goalId, "WORK-0001", [decomposed]);
  assert.equal(done.ok, true, JSON.stringify(done));
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "renders in the suite"]);

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, false, "the decomposed spelling missed the composed behaviour");
  assert.equal(closed.code, "behavior_overlap_unaddressed");
});

// verifies: B-74adcaf1
test("taking back a recorded change has to say why", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const goalId = startGoal(root, "retire-reason-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  recordChangeDirectly(gdd, root, goalId, "WORK-0001", ["lib/limiter.mjs"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).code, "behavior_overlap_unaddressed");

  // Retiring the node withdraws a path from the overlap check. That is how a
  // change recorded in error is taken back, and equally how a genuine path could
  // be dropped so a binding behaviour is never surfaced, so it cannot be silent.
  const bare = gdd(root, ["node", "status", "--goal", goalId, "--node", "SRC-0001", "--to", "superseded"]);
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "missing_argument");

  const explained = gdd(root, ["node", "status", "--goal", goalId, "--node", "SRC-0001",
    "--to", "superseded", "--reason", "recorded against the wrong work item"]);
  assert.equal(explained.ok, true);
  assert.equal(explained.event.payload.reason, "recorded against the wrong work item");
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).ok, true);
});

// verifies: B-74adcaf1
test("a retired source change stops counting for the dashboard too", () => {
  const root = workspace();
  const goalId = startGoal(root, "retired-dashboard-goal");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "a change recorded"]);
  gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change", "--title", "lib/x.mjs",
    "--status", "done", "--attr", "paths=lib/x.mjs"]);
  gdd(root, ["edge", "add", "--goal", goalId, "--source", "WORK-0001", "--target", "SRC-0001",
    "--relation", "implements"]);

  const statusOf = () => {
    const found = new Map();
    const walk = (value) => {
      if (Array.isArray(value)) return value.forEach(walk);
      if (value && typeof value === "object") {
        if (typeof value.id === "string" && value.id.startsWith("WORK-")) found.set(value.id, value.status);
        Object.values(value).forEach(walk);
      }
    };
    walk(gdd(root, ["dashboard"]));
    return found;
  };
  assert.equal(statusOf().get("WORK-0001"), "In Progress");

  gdd(root, ["node", "status", "--goal", goalId, "--node", "SRC-0001", "--to", "superseded",
    "--reason", "recorded in error"]);
  assert.equal(statusOf().get("WORK-0001"), "Not Started", "a retired claim still reported work as in progress");
});

// verifies: B-82843dda
test("invisibility is tested by the property for it, not by naming categories", () => {
  const root = workspace();
  const goalId = startGoal(root, "ignorable-goal");
  // Naming Cc/Cf/Zl/Zp was still an enumeration, one level up: U+034F and U+FE00
  // are Mn, U+3164 and U+115F are Lo, and all four rendered as the honest path
  // while matching nothing. Default_Ignorable_Code_Point is the property for
  // "renders as nothing", which is what the rule is about.
  const ignorable = [0x034f, 0x3164, 0x115f, 0xffa0, 0xfe00, 0x1160, 0x200b, 0xe0041];
  // And a space-lookalike is the same failure one step less invisible.
  const spaceLike = [0x00a0, 0x202f, 0x3000, 0x2800, 0x0009];
  let index = 1;
  for (const codepoint of [...ignorable, ...spaceLike]) {
    const node = `WORK-${String(index).padStart(4, "0")}`;
    const outcome = doWork(root, goalId, `case ${index}`, node,
      ["--changed", `docs/my${String.fromCodePoint(codepoint)}file.md`]);
    assert.equal(outcome.ok, false, `U+${codepoint.toString(16).toUpperCase()} was accepted`);
    assert.equal(outcome.code, "invalid_value");
    index += 1;
  }
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);
});

// verifies: B-82843dda
test("an ordinary space and ordinary non-ASCII filenames are still recordable", () => {
  const root = workspace();
  const goalId = startGoal(root, "legitimate-goal");
  const fine = ["docs/my file.md", "lib/café.mjs".normalize("NFC"), "lib/日本語.mjs",
    "assets/🙂.png", "app/routes/[id].mjs", "lib/...rc.mjs", "lib/Ω.mjs"];
  let index = 1;
  for (const path of fine) {
    const node = `WORK-${String(index).padStart(4, "0")}`;
    const outcome = doWork(root, goalId, `ok ${index}`, node, ["--changed", path]);
    assert.equal(outcome.ok, true, `${path} was refused: ${outcome.message}`);
    index += 1;
  }
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, fine.length);
});

// verifies: B-82843dda
test("a bare --changed asserts a change and must not record silently", () => {
  const root = workspace();
  const goalId = startGoal(root, "bare-flag-goal");
  const bare = doWork(root, goalId, "build it", "WORK-0001", ["--changed"]);
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "missing_argument");
});

// verifies: B-82843dda
test("node add stores the paths it validated, not the spelling it was handed", () => {
  const root = workspace();
  const goalId = startGoal(root, "stored-form-goal");
  const added = gdd(root, ["node", "add", "--goal", goalId, "--type", "source_change",
    "--title", "lib/limiter.mjs", "--status", "done",
    "--attr", `paths=["  lib/${"café".normalize("NFD")}.mjs  "]`]);
  assert.equal(added.ok, true, JSON.stringify(added));
  // Keeping the raw spelling beside a validated copy is how the padded path
  // survived round two: the graph held one string and the close matched another.
  const stored = graphOf(root, goalId).nodes.find((node) => node.type === "source_change");
  assert.deepEqual(stored.attributes.paths, [`lib/${"café".normalize("NFC")}.mjs`]);
  assert.equal(stored.attributes.path, undefined);
});

// verifies: B-82843dda
test("a bare --changed is refused at close as well as at work done", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const goalId = startGoal(root, "bare-at-close-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);

  // The flag asserts a change. Dropping it silently closed the goal with no
  // changed payload, which is the one gesture that looked like an honest close
  // and was not.
  const bare = gdd(root, ["goal", "close", "--goal", goalId, "--changed"]);
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "missing_argument");

  // A real path still reaches the check.
  const honest = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "lib/limiter.mjs"]);
  assert.equal(honest.code, "behavior_overlap_unaddressed");
});

// verifies: B-82843dda
test("trimming a changed path strips ASCII padding only, not the Unicode whitespace the rule refuses", () => {
  const root = workspace();
  const goalId = startGoal(root, "ascii-trim-goal");
  // `String.prototype.trim()` treats U+FEFF and U+00A0 as whitespace, so
  // trimming with it before validating quietly deleted the very character
  // `validChangedPath` exists to catch: `src/a.mjs<FEFF>` became the honest
  // `src/a.mjs` before the check ever ran. Leading or trailing, either one must
  // still be refused.
  const spoofed = ["lib/limiter.mjs﻿", "﻿lib/limiter.mjs", "lib/limiter.mjs ", " lib/limiter.mjs"];
  let index = 1;
  for (const path of spoofed) {
    const node = `WORK-${String(index).padStart(4, "0")}`;
    const outcome = doWork(root, goalId, `spoof ${index}`, node, ["--changed", path]);
    assert.equal(outcome.ok, false, `${JSON.stringify(path)} was accepted`);
    assert.equal(outcome.code, "invalid_value");
    index += 1;
  }
  assert.equal(graphOf(root, goalId).nodes.filter((node) => node.type === "source_change").length, 0);

  // An ordinary ASCII space or a shell's trailing newline is still trimmed away
  // and the resulting path is still recordable — only the Unicode lookalikes
  // are refused.
  const trailingSpace = doWork(root, goalId, "ascii space", "WORK-0005", ["--changed", "lib/limiter.mjs "]);
  assert.equal(trailingSpace.ok, true, JSON.stringify(trailingSpace));
  assert.deepEqual(trailingSpace.event.payload.changed, ["lib/limiter.mjs"]);

  const trailingNewline = doWork(root, goalId, "ascii newline", "WORK-0006", ["--changed", "lib/other.mjs\n"]);
  assert.equal(trailingNewline.ok, true, JSON.stringify(trailingNewline));
  assert.deepEqual(trailingNewline.event.payload.changed, ["lib/other.mjs"]);
});

// verifies: B-82843dda
test("goal close refuses the same Unicode-whitespace-padded path a trim would otherwise hide", () => {
  const root = workspace();
  gdd(root, ["behavior", "capture", "--statement", "The limiter rejects a tenant over its ceiling",
    "--applies-to", "lib/limiter.mjs"]);
  const goalId = startGoal(root, "close-ascii-trim-goal");
  doWork(root, goalId, "build it", "WORK-0001");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "rejects in the suite"]);

  // Validating a naively-trimmed copy would have let this closing `--changed`
  // slip past as `lib/limiter.mjs`, exactly the path that overlaps the
  // behaviour above — the goal must never reach `behavior_overlap_unaddressed`
  // here, because the path itself is refused first.
  const trailingBom = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "lib/limiter.mjs﻿"]);
  assert.equal(trailingBom.ok, false);
  assert.equal(trailingBom.code, "invalid_value");

  const leadingNbsp = gdd(root, ["goal", "close", "--goal", goalId, "--changed", " lib/limiter.mjs"]);
  assert.equal(leadingNbsp.ok, false);
  assert.equal(leadingNbsp.code, "invalid_value");

  // The same path with only an ordinary trailing space still reaches the
  // overlap check, as before.
  const honestlyPadded = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "lib/limiter.mjs "]);
  assert.equal(honestlyPadded.code, "behavior_overlap_unaddressed");
});
