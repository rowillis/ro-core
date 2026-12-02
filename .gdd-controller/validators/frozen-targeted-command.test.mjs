// Process designer: Rodney Willis
// The public `gdd test run --goal` command over test files written in the
// forms the frozen main baseline holds: a proved file runs only its selected
// registrations, through a targeted goal and through a test-registry goal,
// and a file holding a form the analyzer does not recognize runs whole.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import { shellQuote } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-11-16T00:00:00Z";
const REPORTED = `node --test --test-reporter=${new URL("../lib/node-test-reporter.mjs", import.meta.url).href} --test-name-pattern={names} {files}`;

function gdd(workspace, args) {
  const env = { ...process.env, GDD_HOME: join(workspace, ".gdd-home") };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args], { encoding: "utf8", env });
  let body;
  try { body = JSON.parse(result.stdout); } catch { assert.fail(`not json from ${args.join(" ")}\n${result.stdout}\n${result.stderr}`); }
  return { status: result.status, body };
}

function ok(workspace, args) {
  const result = gdd(workspace, args);
  assert.equal(result.status, 0, `${args.join(" ")}: ${JSON.stringify(result.body).slice(0, 2000)}`);
  return result.body;
}

function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
}

/**
 * A test file in the frozen corpus's shapes: two complete imports on one line,
 * Date and Buffer.from over literals, Promise.all over a closed sequence,
 * termination-signal handlers and a hook read from the default runner import.
 * `extra` appends a top-level statement; `reached` is the reached test's body.
 */
function frozenForms(reachedId, otherId, { extra = "", reached = "assert.equal(value, 1);" } = {}) {
  return `import test from "node:test"; import assert from "node:assert/strict";
import { value } from "../src/a.mjs";
const NOW = Date.parse("2026-11-08T12:00:00Z");
const stamp = { now: new Date(NOW).toISOString() };
const bytes = Buffer.from("ab", "utf8");
const children = new Set();
async function stop(child) { return child; }
async function stopAll() { const done = await Promise.all([...children].map(stop)); return done.length; }
for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.on(signal, async () => { try { await stopAll(); process.exit(status); } catch (error) { console.error(error); process.exit(1); } });
}
function reset() {}
test.afterEach(() => reset());
${extra}
// verifies: ${reachedId}
test("reached", () => { ${reached} assert.ok(stamp.now.startsWith("2026")); assert.equal(bytes.length, 2); });

// verifies: ${otherId}
test("unrelated", () => { throw new Error("unrelated is not selected"); });
`;
}

/** A repository whose one Node runner owns test/*.test.mjs, with src/a.mjs governed by a behavior. */
function repo(t) {
  const workspace = fixtureDir("gdd-frozen-command-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  execFileSync("git", ["-C", workspace, "init", "--quiet", "--initial-branch=main"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  ok(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 1;\n");
  write(workspace, "src/b.mjs", "// governs: none\nexport const other = 2;\n");
  write(workspace, ".gitignore", ".gdd-home/\n");
  ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "A Person"]);
  commit(workspace, "base");
  const reached = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  const other = ok(workspace, ["behavior", "capture", "--statement", "The other fixture value is two.", "--applies-to", "src/b.mjs"]).behavior_id;
  return { workspace, reached, other };
}

/** A goal in flight from before registries, which selects tests by reach. */
function targetedGoal(fixture) {
  const goal = ok(fixture.workspace, ["goal", "start", "--title", "frozen forms", "--outcome", "frozen forms select", "--success", "tests pass", "--legacy-source", "fixture", "--approved-by", "Test Approver"]).goal_id;
  targetedRunGoal(fixture.workspace, goal);
  return goal;
}

/** The titles a run's report holds, across its invocations. */
function ranTitles(run) {
  return run.groups.flatMap((group) => group.invocations).flatMap((invocation) => invocation.instances ?? []).filter((item) => item.kind === "test").map((item) => item.title).sort();
}

function newestTestRun(workspace, goal) {
  const graph = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "graph.json"), "utf8"));
  return graph.nodes.findLast((node) => node.attributes?.kind === "test_run");
}

// verifies: B-53ccee58, B-08bf4e79, B-b2f81460
test("a goal test run over the frozen forms executes only the test verifying the reached behavior and records it passing", (t) => {
  const fixture = repo(t);
  const { workspace, reached, other } = fixture;
  write(workspace, "test/a.test.mjs", frozenForms(reached, other));
  commit(workspace, "frozen forms");
  const goal = targetedGoal(fixture);
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 1; // touched\n");
  commit(workspace, "goal change");

  const preview = ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]);
  assert.deepEqual(preview.tests.map((row) => row.title), ["reached"], JSON.stringify(preview));
  assert.deepEqual([preview.whole_files ?? [], preview.unproved_skipped ?? []], [[], []], JSON.stringify(preview));

  const run = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.passed, true, JSON.stringify(run).slice(0, 2000));
  assert.deepEqual(ranTitles(run), ["reached"]);
  assert.match(run.groups[0].invocations[0].command, /\^\(\?:reached\)\$/);
  const evidence = newestTestRun(workspace, goal);
  assert.equal(evidence.attributes.verdict, "pass");
  assert.deepEqual(evidence.attributes.passed_behaviors, [reached]);
});

// verifies: B-53ccee58, B-b2f81460
test("a selected test over the frozen forms that fails makes the goal run fail", (t) => {
  const fixture = repo(t);
  const { workspace, reached, other } = fixture;
  write(workspace, "test/a.test.mjs", frozenForms(reached, other, { reached: "assert.equal(value, 2);" }));
  commit(workspace, "frozen forms");
  const goal = targetedGoal(fixture);
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 1; // touched\n");
  commit(workspace, "goal change");
  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.body.passed, false, JSON.stringify(run.body).slice(0, 2000));
  assert.equal(run.status, 1);
  assert.deepEqual(ranTitles(run.body), ["reached"]);
  assert.deepEqual(newestTestRun(workspace, goal).attributes.passed_behaviors, []);
});

// verifies: B-53ccee58, B-08bf4e79
test("a goal test run over a file that also holds an unrecognized form runs that file whole and names why", (t) => {
  const fixture = repo(t);
  const { workspace, reached, other } = fixture;
  write(workspace, "test/a.test.mjs", frozenForms(reached, other, { extra: 'process.on("message", () => {});' }));
  commit(workspace, "unknown form");
  const goal = targetedGoal(fixture);
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 1; // touched\n");
  commit(workspace, "goal change");
  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual((run.body.whole_files ?? []).map((row) => [row.path, row.proved ?? false]), [["test/a.test.mjs", false]], JSON.stringify(run.body).slice(0, 2000));
  assert.deepEqual(ranTitles(run.body), ["reached", "unrelated"]);
  assert.equal(run.body.passed, false);
});

/** A test-registry goal over the same repository. */
function registryGoal(fixture) {
  const { workspace } = fixture;
  const defect = ok(workspace, ["behavior", "capture", "--statement", "The fixture has a defect.", "--defect", "fixture defect"]).behavior_id;
  const goal = ok(workspace, ["goal", "start", "--title", "frozen registry", "--outcome", "the registry selects", "--success", "it works", "--from-defect", defect,
    "--input-form", "none|Fixture accepts no external input forms", "--technical", "Controller regression fixture without a user-facing outcome"]).goal_id;
  const path = join(workspace, ".gdd/goals", goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.test_registry_required = true;
  delete record.targeted_run_required;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  return goal;
}

// verifies: B-464107c4, B-08bf4e79
test("a registry goal touching one file of frozen forms runs only its pending registration there", (t) => {
  const fixture = repo(t);
  const { workspace, reached, other } = fixture;
  write(workspace, "test/a.test.mjs", frozenForms(reached, other));
  commit(workspace, "frozen forms");
  const goal = registryGoal(fixture);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::reached"]);
  commit(workspace, "registry");
  const run = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.passed, true, JSON.stringify(run).slice(0, 2000));
  assert.deepEqual(ranTitles(run), ["reached"]);
  assert.match(run.groups[0].invocations[0].command, /\^\(\?:reached\)\$/);
  assert.deepEqual(run.whole_files ?? [], []);
});

// verifies: B-464107c4, B-08bf4e79
test("a registry goal runs a file whole, naming the refusal, when its registrations cannot be proved", (t) => {
  const fixture = repo(t);
  const { workspace, reached, other } = fixture;
  write(workspace, "test/a.test.mjs", frozenForms(reached, other, { extra: 'process.on("message", () => {});' }));
  commit(workspace, "unknown form");
  const goal = registryGoal(fixture);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::reached"]);
  commit(workspace, "registry");
  const preview = ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]);
  assert.deepEqual(preview.whole_files.map((row) => [row.path, row.proved ?? false]), [["test/a.test.mjs", false]], JSON.stringify(preview));
  assert.equal(typeof preview.whole_files[0].reason, "string");
  assert.equal(preview.whole_files[0].code, "test_selection_unavailable");
  const run = gdd(workspace, ["test", "run", "--goal", goal]);
  assert.deepEqual(ranTitles(run.body), ["reached", "unrelated"], JSON.stringify(run.body).slice(0, 2000));
  assert.match(run.body.groups[0].invocations[0].command, /--test-name-pattern=\.\*|--test-name-pattern='\.\*'/);
});
