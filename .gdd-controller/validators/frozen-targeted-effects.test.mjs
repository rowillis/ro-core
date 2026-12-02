// Process designer: Rodney Willis
//
// Differential coverage and negative-form refusal for targeted selection.
//
// Every assertion here is made against a workspace this file builds: a tiny
// node-only package whose one governed source file carries a real behavior
// anchor, and whose one test file holds every registration shape the census
// has to tell apart -- an annotated sibling, an unannotated sibling, a nested
// registration under a container, a computed title, and a plain helper
// function that is not a registration at all.
//
// The static census (what the controller reads out of the source) and the
// runtime census (what the runner reports it actually ran) are compared
// against each other rather than against a stored list, so a change to either
// side shows up as a disagreement instead of a stale expectation.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runAllTests, runTargetedTests, selectTargetedTests, testRegistrationsIn } from "../lib/testruns.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url));
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const REPORTER = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
const NOW = "2026-11-16T00:00:00Z";
const TEST_FILE = "packages/lib/shapes.test.mjs";
const SOURCE_FILE = "packages/lib/shapes.mjs";

// A nested run must not inherit this process's own runner context.
delete process.env.NODE_TEST_CONTEXT;
delete process.env.GDD_CERTIFICATION_CONFIG;

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    return { code: error.code, message: error.message, details: error.details ?? {} };
  }
  assert.fail("expected a refusal");
}

/**
 * A node-only workspace with one governed source file and one test file,
 * committed, configured for targeted runs, and ready to be mutated.
 */
function fixture() {
  const root = fixtureDir("gdd-effects-");
  const write = (path, text) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const commit = message => {
    git("add", "-A");
    git("commit", "--quiet", "-m", message);
    return git("rev-parse", "HEAD").trim();
  };
  const gdd = args => {
    const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", NOW, ...args],
      { encoding: "utf8", env: process.env });
    assert.equal(result.status, 0, `gdd ${args.join(" ")} failed: ${result.stderr}`);
    return JSON.parse(result.stdout || "{}");
  };
  const configure = command => gdd(["test", "configure", "--approved-by", "Ada",
    "--pattern", "packages/**/*.test.mjs", "--command", command, "--results", "node"]);
  const supportedCommand = `node --test --test-reporter='${REPORTER}' --test-name-pattern={names} {files}`;

  git("init", "--quiet");
  git("config", "user.email", "tester@example.com");
  git("config", "user.name", "Tester");
  gdd(["init"]);

  // The behavior has to be captured against a file that already exists, and
  // the anchor comment can only name the identifier the capture minted, so
  // the source file is written twice on purpose.
  write(SOURCE_FILE, "export function area(side) {\n  return side * side;\n}\n");
  const behavior = gdd(["behavior", "capture", "--statement", "The area of a square is its side squared.",
    "--applies-to", SOURCE_FILE]).behavior_id;
  write(SOURCE_FILE, `// governs: ${behavior}\nexport function area(side) {\n  return side * side;\n}\n`);
  write(TEST_FILE, [
    'import test, { describe } from "node:test";',
    'import assert from "node:assert/strict";',
    'import { area } from "./shapes.mjs";',
    "",
    "// A helper, not a registration.",
    "function twice(n) { return n * 2; }",
    "",
    `// verifies: ${behavior}`,
    'test("area of a square", () => { assert.equal(area(2), 4); });',
    "",
    "// verifies: none -- fixture case checks nothing a behavior states",
    'test("doubles", () => { assert.equal(twice(2), 4); });',
    "",
    'describe("nested", () => {',
    "  // verifies: none -- fixture case checks nothing a behavior states",
    '  test("inside", () => {});',
    "});",
    "",
    "// verifies: none -- fixture case checks nothing a behavior states",
    'test(`computed ${"title"}`, () => {});',
    "",
  ].join("\n"));
  configure(supportedCommand);
  const base_commit = commit("baseline");

  return { root, write, commit, gdd, configure, supportedCommand, behavior,
    goal: { id: "GOAL-2026-11-effects", base_commit } };
}

/** Change the governed source so the anchored registration is the one selected. */
function touchGovernedSource(fx, body) {
  fx.write(SOURCE_FILE, `// governs: ${fx.behavior}\nexport function area(side) {\n  return ${body};\n}\n`);
  fx.commit("change the governed source");
}

// verifies: B-08bf4e79
test("the static census names every registration shape and no helper", () => {
  const fx = fixture();
  const sites = testRegistrationsIn(fx.root, [TEST_FILE]).registrations;

  assert.deepEqual(sites.map(site => site.title), ["area of a square", "doubles", "nested", "inside", null]);
  assert.deepEqual(sites.map(site => [site.line, site.column]), [[9, 1], [12, 1], [14, 1], [16, 3], [20, 1]]);
  // The helper is not a registration, so it has no site at all.
  assert.equal(sites.some(site => site.title === "twice"), false);
  // A sibling's annotation stays on the sibling it was written above.
  assert.deepEqual(sites.find(site => site.title === "area of a square").verifies, [fx.behavior]);
  assert.deepEqual(sites.find(site => site.title === "doubles").verifies, []);
  assert.equal(sites.find(site => site.title === "doubles").annotation, "none");
  // The nested registration keeps the container it was written inside.
  assert.deepEqual(sites.find(site => site.title === "inside").parent, { line: 14, column: 1 });
  assert.equal(sites.find(site => site.title === "nested").parent, null);
  // A computed title is a registration with no literal title, not an absence.
  assert.equal(sites.at(-1).title, null);
});

// verifies: B-08bf4e79
test("the runtime census matches the static census position for position", () => {
  const fx = fixture();
  const sites = testRegistrationsIn(fx.root, [TEST_FILE]).registrations;
  const run = runAllTests(fx.root, processRoot, { now: NOW });
  assert.equal(run.passed, true);

  const instances = run.record.groups.flatMap(group => group.invocations).flatMap(invocation => invocation.instances);
  const positions = instances.map(instance => [instance.binding.source.line, instance.binding.source.column]);
  assert.deepEqual(new Set(positions.map(String)), new Set(sites.map(site => String([site.line, site.column]))));
  // Every reported instance bound to a site the census had already found.
  assert.deepEqual(instances.filter(instance => instance.binding.status !== "bound"), []);
  // The helper ran as part of a test body and is reported as no instance of its own.
  assert.equal(instances.some(instance => instance.title === "twice"), false);
  // The container is reported, and the registration inside it names it as its parent.
  const nested = instances.find(instance => instance.title === "nested");
  assert.equal(nested.kind, "container");
  assert.equal(instances.find(instance => instance.title === "inside").parent_id, nested.instance_id);
  // The computed title is reported with the title the runner saw, bound by position.
  assert.equal(instances.find(instance => instance.binding.source.line === 20).title, "computed title");
});

// verifies: B-08bf4e79, B-94be1e29
test("a changed anchor selects its registration and degrades the file it cannot isolate", () => {
  const fx = fixture();
  touchGovernedSource(fx, "side ** 2");
  const selection = selectTargetedTests(fx.root, processRoot, fx.goal);

  assert.deepEqual(selection.tests.map(site => [site.path, site.title, site.line]),
    [[TEST_FILE, "area of a square", 9]]);
  // The file holds a nested registration, so a literal-title filter cannot
  // isolate the one selected registration and the file runs whole instead.
  assert.deepEqual(selection.whole_files, [{
    path: TEST_FILE,
    reason: "nested registrations cannot be isolated by literal-title filters",
    diagnostics: 0,
    included: "holds a selected registration",
    proved: true,
  }]);
  assert.deepEqual(selection.unproved_skipped, []);
});

// verifies: B-b2f81460
test("a deliberately failing selected registration makes the targeted run fail", () => {
  const fx = fixture();
  touchGovernedSource(fx, "side + 1");
  const selection = selectTargetedTests(fx.root, processRoot, fx.goal);
  assert.deepEqual(selection.tests.map(site => site.title), ["area of a square"]);

  const run = runTargetedTests(fx.root, processRoot, fx.goal, selection, { now: NOW });
  assert.equal(run.passed, false);
  assert.equal(run.tests.find(entry => entry.title === "area of a square").result, "fail");
});

// verifies: B-a3669d30
test("unproved coercion and unknown callback origin degrade their files without executing them", () => {
  const fx = fixture();
  const sentinel = join(fx.root, "executed.txt");
  fx.write("packages/lib/coerce.test.mjs",
    'import test from "node:test";\nconst title = { toString() { return "x"; } };\ntest(`${title}`, () => {});\n');
  fx.write("packages/lib/origin.test.mjs",
    'import test from "node:test";\nconst callbacks = globalThis.pick;\ntest("unknown origin", callbacks[0]);\n');
  fx.write("packages/lib/sideeffect.test.mjs",
    'import test from "node:test";\nimport { writeFileSync } from "node:fs";\n'
    + `writeFileSync(${JSON.stringify(sentinel)}, "ran");\ntest("writes", () => {});\n`);
  fx.commit("negative forms");

  const selection = selectTargetedTests(fx.root, processRoot, fx.goal);
  const reasons = new Map(selection.whole_files.map(row => [row.path, row]));
  assert.equal(reasons.get("packages/lib/coerce.test.mjs").reason, "unproved template coercion");
  assert.equal(reasons.get("packages/lib/origin.test.mjs").reason, "Unknown receiver/property origin transfer");
  for (const path of ["packages/lib/coerce.test.mjs", "packages/lib/origin.test.mjs"]) {
    assert.equal(reasons.get(path).included, "changed by the goal");
    assert.ok(reasons.get(path).diagnostics > 0, `${path} should carry diagnostics`);
  }
  // Neither file manufactured a registration out of a form it could not prove.
  assert.deepEqual(selection.tests.filter(site => reasons.has(site.path)), []);
  // Selection inspected the third file's source and ran none of it.
  assert.equal(existsSync(sentinel), false);
});

// verifies: B-a3669d30
test("a startup command that is not the controller's own node refuses selection", () => {
  const fx = fixture();
  touchGovernedSource(fx, "side ** 2");
  // The supported control succeeds before the startup facts change.
  assert.deepEqual(selectTargetedTests(fx.root, processRoot, fx.goal).tests.map(site => site.title),
    ["area of a square"]);

  fx.configure("sh -c 'node --test {files}'");
  fx.commit("unprovable startup");
  const refused = refusal(() => selectTargetedTests(fx.root, processRoot, fx.goal));
  assert.equal(refused.code, "test_selection_unavailable");
  assert.match(refused.message, /unproved selection startup\/native identity/);
  assert.equal(refused.details.check, "executable_not_node");
  assert.equal(refused.details.diagnostics[0].executable, "sh");

  // Restoring the supported control restores selection: the refusal was about
  // the command, not about anything the goal had changed.
  fx.configure(fx.supportedCommand);
  fx.commit("supported startup again");
  assert.deepEqual(selectTargetedTests(fx.root, processRoot, fx.goal).tests.map(site => site.title),
    ["area of a square"]);
});
