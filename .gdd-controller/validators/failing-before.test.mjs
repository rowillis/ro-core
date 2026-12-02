// Process designer: Rodney Willis
//
// Coverage for the failing-before precheck: certify run refuses while a
// criterion claims its tests failed before the change and a test it names has
// no failing run on a clean commit whose non-test changed files match base.
import { reportInvocation } from "./certification-fixture.mjs";
import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const FIXTURE_NONE = ["--input-form", "none|failing-before fixtures start goals only to certify them"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const CLAIM = "the helper returns two, as `test/a.test.mjs` and `test/b.test.mjs` check, and each check fails without the change";

function gdd(root, args) {
  const env = { ...process.env, GDD_GATES_RUNNING: "1" };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-31T12:00:00Z", ...args]),
    { encoding: "utf8", env });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  try { return JSON.parse(result.stdout); } catch { assert.fail(`not JSON from: ${args.join(" ")}\n${result.stdout}\n${result.stderr}`); }
}

function commitAll(root, message) {
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", "commit", "--quiet", "--allow-empty", "-m", message]);
}

function write(root, path, text) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

let HELPER = "// governs: none\nexport function helper() {\n  return 1;\n}\n";
let verifiesLine = "";
const testOf = (name) => `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { helper } from '../src/c.mjs';\n${verifiesLine}test('${name} returns two', () => assert.equal(helper(), 2));\n`;

/**
 * A git goal whose criterion is `success`, with a configured node test
 * command, a reviewer that passes, and work recorded on `changed`.
 */
function claimGoal(success, changed) {
  const root = fixtureDir("gdd-failing-before-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  assert.equal(gdd(root, ["init"]).ok, true);
  write(root, "src/c.mjs", HELPER);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]).ok, true);
  const reviewer = join(root, "reviewer.mjs");
  writeFileSync(reviewer, `process.stdout.write("Read " + process.argv[2] + "\\nVERDICT: PASS\\n");\n`);
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node ${reviewer.replace(/\\/g, "/")} {brief}`), "--approved-by", "Rodney Willis"]).ok, true);
  const defect = gdd(root, ["behavior", "capture", "--statement", "The helper returns one.", "--applies-to", "src/c.mjs", "--defect", "it should return two"]);
  assert.equal(defect.ok, true, JSON.stringify(defect));
  // The behavior the goal amends is anchored where it is decided and verified by the tests, so the gates ahead of certification find a complete delta.
  HELPER = HELPER.replace("governs: none", `governs: ${defect.behavior_id}`);
  verifiesLine = `// verifies: ${defect.behavior_id}\n`;
  write(root, "src/c.mjs", HELPER);
  commitAll(root, "baseline");
  const started = gdd(root, ["goal", "start", "--title", "Return two", "--outcome", "The helper returns two and observably so",
    "--success", success, ...FIXTURE_NONE, "--from-defect", defect.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  targetedRunGoal(root, started.goal_id);
  const goalId = started.goal_id;
  const work = gdd(root, ["work", "add", "--goal", goalId, "--title", "Return two"]);
  const workId = work.node_id ?? "WORK-0001";
  assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", workId]).ok, true);
  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, ...changed.flatMap((path) => ["--changed", path])]);
  assert.equal(done.ok, true, JSON.stringify(done));
  // The change amends the behavior it fixes, so the close gates certify run now runs first have a delta to find.
  const amended = gdd(root, ["behavior", "amend", "--behavior", defect.behavior_id, "--statement", "The helper returns two.", "--resolves-defect", "--goal", goalId]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  commitAll(root, "goal started");
  return { root, goalId };
}

/** A goal test run at the current tree; `failing` is the test files it must show failing. */
function testRun(root, goalId, { dirty, failing }) {
  const ran = gdd(root, ["test", "run", "--goal", goalId]);
  assert.equal(ran.dirty, dirty, JSON.stringify(ran));
  assert.deepEqual(ran.groups.flatMap((group) => group.invocations).filter((item) => item.verdict === "fail").flatMap((item) => item.files).sort(), failing);
}

/** A goal whose `test/a.test.mjs` already has a clean failing run at a commit that adds only that test. */
function aCovered() {
  const fixture = claimGoal(CLAIM, ["src/c.mjs", "test/a.test.mjs", "test/b.test.mjs"]);
  write(fixture.root, "test/a.test.mjs", testOf("a"));
  commitAll(fixture.root, "add test a alone");
  testRun(fixture.root, fixture.goalId, { dirty: false, failing: ["test/a.test.mjs"] });
  return fixture;
}

function certify(root, goalId) {
  return gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
}

// verifies: B-3b6c2a21, B-7d943de1
test("certify run refuses while a named test's only failing run was on a dirty tree, and proceeds once both tests have clean pre-change failing runs", () => {
  const { root, goalId } = aCovered();
  write(root, "test/b.test.mjs", testOf("b"));
  commitAll(root, "add test b alone");
  write(root, "notes.txt", "uncommitted\n");
  testRun(root, goalId, { dirty: true, failing: ["test/a.test.mjs", "test/b.test.mjs"] });

  const refused = certify(root, goalId);
  assert.equal(refused.code, "failing_before_unrecorded", JSON.stringify(refused));
  assert.deepEqual(refused.details.missing, [{ success_id: "SC-0001", file: "test/b.test.mjs" }]);
  assert.match(refused.details.next, /adds only the named test/);

  rmSync(join(root, "notes.txt"));
  testRun(root, goalId, { dirty: false, failing: ["test/a.test.mjs", "test/b.test.mjs"] });
  write(root, "src/c.mjs", HELPER.replace("return 1;", "return 2;"));
  commitAll(root, "the fix");
  const certified = certify(root, goalId);
  assert.notEqual(certified.code, "failing_before_unrecorded", JSON.stringify(certified));
  assert.equal(certified.ok, true, JSON.stringify(certified));
});

// verifies: B-3b6c2a21, B-7d943de1
test("certify run refuses when a named test's only failing run is at a commit whose non-test changed file differs from base by a comment", () => {
  const { root, goalId } = aCovered();
  write(root, "test/b.test.mjs", testOf("b"));
  write(root, "src/c.mjs", `// a comment\n${HELPER}`);
  commitAll(root, "add test b with a comment in the helper");
  testRun(root, goalId, { dirty: false, failing: ["test/a.test.mjs", "test/b.test.mjs"] });

  const refused = certify(root, goalId);
  assert.equal(refused.code, "failing_before_unrecorded", JSON.stringify(refused));
  assert.deepEqual(refused.details.missing, [{ success_id: "SC-0001", file: "test/b.test.mjs" }]);
});

// verifies: B-3b6c2a21
test("certify run does not check a goal whose changed set is tests only", () => {
  const { root, goalId } = claimGoal(CLAIM, ["test/a.test.mjs", "test/b.test.mjs"]);
  write(root, "test/a.test.mjs", testOf("a").replace("2)", "1)"));
  write(root, "test/b.test.mjs", testOf("b").replace("2)", "1)"));
  commitAll(root, "tests only");
  const certified = certify(root, goalId);
  assert.notEqual(certified.code, "failing_before_unrecorded", JSON.stringify(certified));
});
