// Process designer: Rodney Willis
//
// `behavior_subject_lost`: a behavior whose every base-commit `governs:`
// anchor outside tests is gone -- its code deleted, only a test that verifies
// it left -- cannot close as preserved. `work done` and `goal close` both
// refuse it, naming the behavior and the two remedies, re-anchor and retire.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture, targetedRunGoal } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_NONE = ["--input-form", "none|subject-lost fixtures create goals only to close them over anchors"];
const REUSED_NONE = ["--reused", "none|the fixture moves one declaration into a new file"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-11-01T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

const KEPT = (id) => `// governs: ${id}\nexport function kept() { return 1; }\n`;
const OTHER = "// governs: none\nexport function other() { return 2; }\n";
const TEST_FILE = (id) => `import test from "node:test";\n\n// verifies: ${id}\ntest("kept returns one", () => {});\n`;

/**
 * A git workspace holding behavior B, captured over src/a.mjs, and a test
 * verifying it. `anchored` puts B's `governs:` on a declaration in src/a.mjs
 * at the base commit; otherwise src/a.mjs anchors nothing to B.
 */
function repoWithBehavior(prefix, { anchored = true } = {}) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  gdd(workspace, ["init"]);
  const captured = gdd(workspace, ["behavior", "capture", "--statement", "kept returns one.", "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const behavior = captured.behavior_id;
  write(workspace, "src/a.mjs", `${anchored ? KEPT(behavior) : "// governs: none\nexport function kept() { return 1; }\n"}\n${OTHER}`);
  write(workspace, "test/a.test.mjs", TEST_FILE(behavior));
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(workspace, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]).ok, true);
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", "base"]);
  return { workspace, behavior };
}

/** A goal over the repository, rooted on a resolved defect, with evidence on every criterion and constraint and a certification. */
function readyGoal(workspace, slug, extra) {
  const root = gdd(workspace, ["behavior", "capture", "--statement", `Fixture behaviour for the ${slug} root.`,
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(root.ok, true, JSON.stringify(root));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production", "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", root.behavior_id, ...extra]);
  assert.equal(started.ok, true, JSON.stringify(started));
  targetedRunGoal(workspace, started.goal_id);
  const goalId = started.goal_id;
  const goal = JSON.parse(readFileSync(join(workspace, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  for (const item of [...(goal.success || []), ...(goal.constraints || [])]) {
    gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", item.id,
      "--kind", "test", "--verdict", "pass", "--summary", "the suite covers it", "--reference", "test/a.test.mjs"]);
  }
  assert.equal(gdd(workspace, ["behavior", "amend", "--behavior", root.behavior_id, "--resolves-defect"]).ok, true);
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
  return goalId;
}

/** The goal's own delta: a behavior it captures for `other`, anchored on it in src/a.mjs. */
function establishOther(workspace, goalId) {
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId, "--statement", "other returns two.", "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  write(workspace, "src/a.mjs", OTHER.replace("governs: none", `governs: ${captured.behavior_id}`));
  write(workspace, "test/other.test.mjs", `import test from "node:test";\n\n// verifies: ${captured.behavior_id}\ntest("other returns two", () => {});\n`);
}

/**
 * Commit the working tree, take a controller test run there, and re-record
 * preservation evidence on every constraint against that HEAD.
 */
function commitAndReprove(workspace, goalId) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", "change"]);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const ran = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", "2026-11-01T12:00:00Z",
    "test", "run", "--goal", goalId], { encoding: "utf8", env });
  assert.equal(JSON.parse(ran.stdout).ok, true, ran.stdout);
  const goal = JSON.parse(readFileSync(join(workspace, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  for (const item of goal.constraints || []) {
    const recorded = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", item.id,
      "--kind", "test", "--verdict", "pass", "--summary", "the suite covers it at the change", "--reference", "test/a.test.mjs"]);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
  }
}

function assertSubjectLost(refused, behavior) {
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "behavior_subject_lost", JSON.stringify(refused));
  assert.match(refused.message, new RegExp(behavior));
  assert.match(refused.message, /re-anchor/);
  assert.match(refused.message, /retire/);
  assert.deepEqual(refused.details.behaviors.map((row) => row.behavior_id), [behavior]);
  assert.deepEqual(refused.details.behaviors[0].lost_from, ["src/a.mjs"]);
  assert.deepEqual(refused.details.remedies.map((row) => row.remedy), ["re-anchor", "retire"]);
}

// verifies: B-77b78409, B-bcddb8c8
test("behavior_subject_lost: deleting a preserved behavior's only governs declaration, leaving its test, refuses close until it is re-anchored on another declaration", () => {
  const { workspace, behavior } = repoWithBehavior("gdd-subject-lost-close-");
  const goalId = readyGoal(workspace, "subject-lost-close", ["--preserves", behavior]);

  write(workspace, "src/a.mjs", OTHER);
  assertSubjectLost(gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]), behavior);

  write(workspace, "src/b.mjs", KEPT(behavior));
  establishOther(workspace, goalId);
  commitAndReprove(workspace, goalId);
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs", "--changed", "src/b.mjs",
    "--statement-read", `${behavior}|the sentence still holds against the declaration moved to src/b.mjs`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-77b78409, B-bcddb8c8
test("behavior_subject_lost: work done refuses it without writing, and accepts once the behavior is re-anchored", () => {
  const { workspace, behavior } = repoWithBehavior("gdd-subject-lost-work-done-");
  const goalId = readyGoal(workspace, "subject-lost-work-done", ["--preserves", behavior]);
  const added = gdd(workspace, ["work", "add", "--goal", goalId, "--title", "Move the helper"]);
  const workId = added.node_id ?? "WORK-0001";
  assert.equal(gdd(workspace, ["work", "start", "--goal", goalId, "--node", workId]).ok, true);
  const graphPath = join(workspace, ".gdd", "goals", goalId, "graph.json");

  write(workspace, "src/a.mjs", OTHER);
  const before = readFileSync(graphPath, "utf8");
  assertSubjectLost(gdd(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/a.mjs"]), behavior);
  assert.equal(readFileSync(graphPath, "utf8"), before);

  write(workspace, "src/b.mjs", KEPT(behavior));
  const done = gdd(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId,
    "--changed", "src/a.mjs", "--changed", "src/b.mjs", ...REUSED_NONE,
    "--statement-read", `${behavior}|the sentence still holds against the declaration moved to src/b.mjs`]);
  assert.equal(done.ok, true, JSON.stringify(done));
});

// verifies: B-77b78409, B-bcddb8c8
test("behavior_subject_lost: retiring the behavior whose code is gone lets close proceed", () => {
  const { workspace, behavior } = repoWithBehavior("gdd-subject-lost-retire-");
  const goalId = readyGoal(workspace, "subject-lost-retire", ["--retires", behavior]);

  write(workspace, "src/a.mjs", OTHER);
  write(workspace, "test/a.test.mjs", `import test from "node:test";\n\ntest("other returns two", () => {});\n`);
  assertSubjectLost(gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]), behavior);

  const removed = gdd(workspace, ["behavior", "remove", "--behavior", behavior,
    "--reason", "kept was deleted", "--approved-by", "a person"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  commitAndReprove(workspace, goalId);
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-bcddb8c8
test("behavior_subject_lost: a behavior with no declaration anchor at the base commit is never refused for it", () => {
  const { workspace, behavior } = repoWithBehavior("gdd-subject-lost-unanchored-", { anchored: false });
  const goalId = readyGoal(workspace, "subject-lost-unanchored", ["--preserves", behavior]);

  establishOther(workspace, goalId);
  commitAndReprove(workspace, goalId);
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.notEqual(closed.code, "behavior_subject_lost", JSON.stringify(closed));
  assert.equal(closed.ok, true, JSON.stringify(closed));
});
