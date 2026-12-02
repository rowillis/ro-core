// Process designer: Rodney Willis
// One repository with four test runners: pytest under backend/tests, vitest
// and Playwright under apps/web, all three runner-listed, and node --test
// under packages, read from source. A goal's targeted run selects only new
// tests and tests verifying reached behaviors across all four, binds each
// listed test to its JUnit testcase, and counts itself against the suite.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runAllTests, runTargetedTests, selectCoarseTests, selectTargetedTests } from "../lib/testruns.mjs";

// Direct runs model an ordinary controller process, as in testruns.test.mjs.
delete process.env.NODE_TEST_CONTEXT;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const REPORTER = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
const NOW = "2026-10-28T00:00:00Z";
const PYTEST = "backend/tests/test_core.py";
const VITEST = "apps/web/src/sum.test.ts";
const PLAYWRIGHT = "apps/web/e2e/home.spec.ts";
const NODE = "packages/lib/index.test.mjs";

// A stand-in for pytest, vitest and Playwright: `<kind> list` prints
// <kind>/list.out and exits with <kind>/list.exit; `<kind> run <junit> ...`
// records its arguments and writes a JUnit report holding each case in
// <kind>/cases.json that an argument names by id or file (and, after `-t`,
// whose name the pattern matches -- for vitest, its suite path joined by
// spaces, as vitest's own name filter reads it; vitest reports the rest as
// skipped), minus <kind>/omit.json, then exits with <kind>/run.exit. A case
// marked `ignores_filter` runs whatever the name filter says.
const RUNNER = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const [kind, mode, ...rest] = process.argv.slice(2);
const dir = join(dirname(fileURLToPath(import.meta.url)), kind);
const read = (name, fallback) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : fallback;
if (mode === "list") { process.stdout.write(read("list.out", "")); process.exit(Number(read("list.exit", "0"))); }
const [junit, ...args] = rest;
writeFileSync(join(dir, "ran.json"), JSON.stringify(args));
const flag = args.indexOf("-t");
const names = flag < 0 ? null : new RegExp(args[flag + 1]);
const targets = flag < 0 ? args : args.slice(0, flag);
const omit = new Set(JSON.parse(read("omit.json", "[]")));
const matches = item => item.ignores_filter || !names || names.test(kind === "vitest" ? item.name.replaceAll(" > ", " ") : item.name);
const cases = JSON.parse(read("cases.json", "[]")).filter(item => !omit.has(item.id)
  && targets.some(arg => {
    const norm = arg.replaceAll("\\\\", "/");
    return arg === item.id || norm === item.file || norm.endsWith("/" + item.file);
  }) && (kind === "vitest" || matches(item)));
const xml = cases.map(item => '<testcase classname="' + item.classname + '" name="' + item.title + '">' + (matches(item) ? "" : "<skipped/>") + "</testcase>").join("");
writeFileSync(junit, '<?xml version="1.0" encoding="utf-8"?>\\n<testsuites><testsuite name="' + kind + '">' + xml + "</testsuite></testsuites>\\n");
process.exit(Number(read("run.exit", "0")));
`;

function write(root, path, text) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

function run(workspace, args) {
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args], { encoding: "utf8" });
  return { status: result.status, body: JSON.parse(result.stdout) };
}

function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
}

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    return { code: error.code, details: error.details };
  }
  assert.fail("expected a refusal");
}

function capture(workspace, statement, appliesTo) {
  const captured = run(workspace, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo]);
  assert.equal(captured.status, 0, JSON.stringify(captured.body));
  return captured.body.behavior_id;
}

function configure(workspace, args) {
  const configured = run(workspace, ["test", "configure", "--approved-by", "Ada", ...args]);
  assert.equal(configured.status, 0, JSON.stringify(configured.body));
}

/** The stand-in's list output and cases for vitest and Playwright, from their current tests. */
function listWeb(workspace, control, vitest, playwright) {
  const real = realpathSync(workspace);
  writeFileSync(join(control, "vitest", "list.out"), JSON.stringify(vitest.map(([file, name]) => ({ name, file: join(real, file) }))));
  writeFileSync(join(control, "vitest", "cases.json"), JSON.stringify(vitest.map(([file, name]) => ({ id: `${file}::${name}`, file, name, title: name, classname: file.replace(/^apps\/web\//, "") }))));
  writeFileSync(join(control, "playwright", "list.out"), JSON.stringify({ config: { rootDir: join(real, "apps/web/e2e") }, errors: [],
    suites: [{ title: "e2e", specs: playwright.map(([file, title, line]) => ({ title, file: file.replace(/^apps\/web\/e2e\//, ""), line })) }] }));
  writeFileSync(join(control, "playwright", "cases.json"), JSON.stringify(playwright.map(([file, title, line]) => ({ id: `${file}:${line}`, file, name: title, title, classname: file.replace(/^apps\/web\/e2e\//, "") }))));
}

const WEB_VITEST = [[VITEST, "sums"], [VITEST, "left > repeats"], [VITEST, "right > repeats"]];
const WEB_PLAYWRIGHT = [[PLAYWRIGHT, "home shows the total", 4], [PLAYWRIGHT, "lost spec", 99]];

/**
 * Four configured entries over a repository whose behaviors are governed by
 * backend/app/core.py, apps/web/src/sum.ts and packages/lib/index.mjs, each
 * verified by its runner's tests, plus tests that are unannotated, explicitly
 * exempt, defined twice or missing from their file. A baseline whole-suite
 * run gives targeted runs their suite total.
 */
function fixture(t) {
  const workspace = fixtureDir("gdd-four-runners-");
  const control = fixtureDir("gdd-four-runners-control-");
  t.after(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(control, { recursive: true, force: true }); });
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  assert.equal(run(workspace, ["init"]).status, 0);
  const py = capture(workspace, "Adding two numbers returns their sum.", "backend/app/core.py");
  const web = capture(workspace, "The web total is the sum of its parts.", "apps/web/src/sum.ts");
  const pkg = capture(workspace, "Doubling a number returns twice it.", "packages/lib/index.mjs");
  write(workspace, "backend/app/core.py", `# governs: ${py}\ndef add(a, b):\n    return a + b\n`);
  write(workspace, PYTEST, [
    `# verifies: ${py}`, "def test_add():", "    pass", "",
    "# verifies: none — fixture case checks nothing a behavior states", "def test_misc():", "    pass", "",
  ].join("\n"));
  write(workspace, "apps/web/src/sum.ts", `// governs: ${web}\nexport function sum(a: number, b: number): number {\n  return a + b;\n}\n`);
  write(workspace, VITEST, [
    'import { describe, expect, test } from "vitest";', 'import { sum } from "./sum";', "",
    `// verifies: ${web}`, 'test("sums", () => {', "  expect(sum(1, 2)).toBe(3);", "});", "",
    'describe("left", () => {', '  test("repeats", () => {});', "});", 'describe("right", () => {', '  test("repeats", () => {});', "});", "",
  ].join("\n"));
  write(workspace, PLAYWRIGHT, [
    'import { test } from "@playwright/test";', "", `// verifies: ${web}`, 'test("home shows the total", async () => {});', "",
  ].join("\n"));
  write(workspace, "packages/lib/index.mjs", `// governs: ${pkg}\nexport function double(n) {\n  return n * 2;\n}\n`);
  write(workspace, NODE, [
    'import test from "node:test";', 'import assert from "node:assert/strict";', 'import { double } from "./index.mjs";', "",
    `// verifies: ${pkg}`, 'test("doubles a number", () => {', "  assert.equal(double(2), 4);", "});", "",
    "// verifies: none — fixture case checks nothing a behavior states", 'test("runs without a behavior", () => {});', "",
  ].join("\n"));
  write(control, "runner.mjs", RUNNER);
  for (const kind of ["pytest", "vitest", "playwright"]) mkdirSync(join(control, kind));
  writeFileSync(join(control, "pytest", "list.out"), ["add", "misc", "gone"].map(name => `${PYTEST}::test_${name}`).join("\n") + "\n\n3 tests collected in 0.01s\n");
  writeFileSync(join(control, "pytest", "cases.json"), JSON.stringify(["add", "misc"].map(name =>
    ({ id: `${PYTEST}::test_${name}`, file: PYTEST, name: `test_${name}`, title: `test_${name}`, classname: "backend.tests.test_core" }))));
  listWeb(workspace, control, WEB_VITEST, WEB_PLAYWRIGHT);
  const runner = join(control, "runner.mjs");
  configure(workspace, ["--pattern", "backend/tests/**/test_*.py", "--list-command", `node '${runner}' pytest list {files}`, "--list-format", "pytest-collect",
    "--comment", "#", "--command", `node '${runner}' pytest run {junit} {ids}`, "--results", "junit"]);
  configure(workspace, ["--pattern", "apps/web/src/**/*.test.ts", "--list-command", `node '${runner}' vitest list {files}`, "--list-format", "vitest-json",
    "--comment", "//", "--command", `node '${runner}' vitest run {junit} {files} -t {names}`, "--results", "junit"]);
  configure(workspace, ["--pattern", "apps/web/e2e/**/*.spec.ts", "--list-command", `node '${runner}' playwright list {files}`, "--list-format", "playwright-json",
    "--comment", "//", "--command", `node '${runner}' playwright run {junit} {ids}`, "--results", "junit"]);
  configure(workspace, ["--pattern", "packages/**/*.test.mjs", "--command", `node --test --test-reporter='${REPORTER}' --test-name-pattern={names} {files}`, "--results", "node"]);
  commit(workspace, "baseline");
  const base_commit = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const suite = runAllTests(workspace, processRoot, { now: NOW });
  assert.equal(suite.passed, true, JSON.stringify(suite.record.groups.map(group => group.invocations.map(item => item.reasons))));
  return { workspace, control, behaviors: { py, web, pkg }, goal: { id: "GOAL-2026-10-four-runners", base_commit }, total: suite.record.total_tests };
}

/** The listed id each selected-test instance of a run bound to, by runner pattern. */
function boundIds(result) {
  return result.record.groups.map(group => [group.pattern, group.invocations.flatMap(item => item.instances)
    .filter(item => item.kind === "test" && item.binding.status === "bound").map(item => [item.binding.source.listed_id, item.outcome])]);
}

// verifies: B-94be1e29, B-e5e42871
test("changing one Python source selects only the pytest test verifying its behavior, and the run counts fewer selected than the suite", (t) => {
  const { workspace, control, behaviors, goal, total } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behaviors.py}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "change the governed Python source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => [site.path, site.title]), [[PYTEST, "test_add"]]);
  assert.deepEqual(selection.listing.map(row => [row.pattern, row.listed, row.selected]), [
    ["backend/tests/**/test_*.py", 3, 1], ["apps/web/src/**/*.test.ts", 3, 0], ["apps/web/e2e/**/*.spec.ts", 2, 0]]);
  for (const kind of ["vitest", "playwright"]) rmSync(join(control, kind, "ran.json"), { force: true });
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(result.record.groups.map(group => group.pattern), ["backend/tests/**/test_*.py"]);
  assert.deepEqual(JSON.parse(readFileSync(join(control, "pytest", "ran.json"), "utf8")), [`${PYTEST}::test_add`]);
  assert.deepEqual(boundIds(result), [["backend/tests/**/test_*.py", [[`${PYTEST}::test_add`, "pass"]]]]);
  assert.equal(result.record.selected_tests, 1);
  assert.equal(result.record.total_tests, total);
  assert.ok(result.record.selected_tests < result.record.total_tests);
});

// verifies: B-94be1e29
test("adding a vitest test and a Playwright test selects exactly those, binds each to its JUnit testcase, and a reached behavior adds the tests verifying it", (t) => {
  const { workspace, control, behaviors, goal } = fixture(t);
  write(workspace, "apps/web/src/extra.test.ts", ['import { test } from "vitest";', "", "// verifies: none — added case checks nothing a behavior states", 'test("adds extra", () => {});', ""].join("\n"));
  write(workspace, "apps/web/e2e/extra.spec.ts", ['import { test } from "@playwright/test";', "", "// verifies: none — added case checks nothing a behavior states", 'test("extra page loads", async () => {});', ""].join("\n"));
  listWeb(workspace, control, [...WEB_VITEST, ["apps/web/src/extra.test.ts", "adds extra"]], [...WEB_PLAYWRIGHT, ["apps/web/e2e/extra.spec.ts", "extra page loads", 4]]);
  commit(workspace, "add a vitest and a Playwright test");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => site.listed_id), ["apps/web/src/extra.test.ts::adds extra", "apps/web/e2e/extra.spec.ts:4"]);
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(JSON.parse(readFileSync(join(control, "vitest", "ran.json"), "utf8")).slice(1), ["-t", "^(?:adds extra)$"]);
  assert.deepEqual(JSON.parse(readFileSync(join(control, "playwright", "ran.json"), "utf8")), ["apps/web/e2e/extra.spec.ts:4"]);
  assert.deepEqual(boundIds(result), [
    ["apps/web/src/**/*.test.ts", [["apps/web/src/extra.test.ts::adds extra", "pass"]]],
    ["apps/web/e2e/**/*.spec.ts", [["apps/web/e2e/extra.spec.ts:4", "pass"]]],
  ]);
  assert.deepEqual(result.tests.map(site => [site.listed_id, site.result]), [["apps/web/src/extra.test.ts::adds extra", "pass"], ["apps/web/e2e/extra.spec.ts:4", "pass"]]);
  write(workspace, "apps/web/src/sum.ts", `// governs: ${behaviors.web}\nexport function sum(a: number, b: number): number {\n  return b + a;\n}\n`);
  commit(workspace, "change the governed web source");
  assert.deepEqual(selectTargetedTests(workspace, processRoot, goal).tests.map(site => site.listed_id), [
    `${VITEST}::sums`, "apps/web/src/extra.test.ts::adds extra", `${PLAYWRIGHT}:4`, "apps/web/e2e/extra.spec.ts:4"]);
});

// verifies: B-94be1e29
test("an added vitest test nested in a describe runs under the space-joined name vitest filters on and binds to its JUnit testcase", (t) => {
  const { workspace, control, goal } = fixture(t);
  write(workspace, "apps/web/src/nested.test.ts", ['import { describe, test } from "vitest";', "", 'describe("totals", () => {',
    "  // verifies: none — added case checks nothing a behavior states", '  test("adds nested", () => {});', "});", ""].join("\n"));
  listWeb(workspace, control, [...WEB_VITEST, ["apps/web/src/nested.test.ts", "totals > adds nested"]], WEB_PLAYWRIGHT);
  commit(workspace, "add a nested vitest test");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => site.listed_id), ["apps/web/src/nested.test.ts::totals > adds nested"]);
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(JSON.parse(readFileSync(join(control, "vitest", "ran.json"), "utf8")).slice(1), ["-t", "^(?:totals(?: | > )adds nested)$"]);
  assert.deepEqual(boundIds(result), [["apps/web/src/**/*.test.ts", [["apps/web/src/nested.test.ts::totals > adds nested", "pass"]]]]);
});

// verifies: B-94be1e29, B-b2f81460
test("a selected vitest test runs alone under an anchored name filter, and an unselected testcase the runner still executes fails the run", (t) => {
  const { workspace, control, goal } = fixture(t);
  const file = "apps/web/src/twice.test.ts";
  write(workspace, file, ['import { describe, test } from "vitest";', "", "// verifies: none — added case checks nothing a behavior states", 'test("sums", () => {});', "",
    'describe("again", () => {', "  // verifies: none — added case checks nothing a behavior states", '  test("sums twice", () => {});', "});", ""].join("\n"));
  listWeb(workspace, control, [...WEB_VITEST, [file, "sums"], [file, "again > sums twice"]], WEB_PLAYWRIGHT);
  commit(workspace, "add two vitest tests");
  // Both are new; keep one so the other is an unselected test whose name holds the selected one's.
  const selection = { ...selectTargetedTests(workspace, processRoot, goal) };
  assert.deepEqual(selection.tests.map(site => site.listed_id), [`${file}::sums`, `${file}::again > sums twice`]);
  selection.tests = selection.tests.filter(site => site.listed_id === `${file}::sums`);
  assert.deepEqual(selection.tests.map(site => site.listed_id), [`${file}::sums`]);
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(JSON.parse(readFileSync(join(control, "vitest", "ran.json"), "utf8")).slice(1), ["-t", "^(?:sums)$"]);
  const instances = result.record.groups.flatMap(group => group.invocations).flatMap(item => item.instances).filter(item => item.kind === "test");
  assert.deepEqual(instances.map(item => [item.title, item.outcome, item.binding.status]), [["sums", "pass", "bound"], ["again > sums twice", "skip", "unavailable"]]);
  const cases = JSON.parse(readFileSync(join(control, "vitest", "cases.json"), "utf8"));
  cases.at(-1).ignores_filter = true;
  writeFileSync(join(control, "vitest", "cases.json"), JSON.stringify(cases));
  const extra = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:02Z" });
  assert.equal(extra.passed, false);
  assert.deepEqual(extra.record.groups.flatMap(group => group.invocations).flatMap(item => item.reasons),
    ["unselected_ran: the JUnit report has testcases that ran without binding one selected id: again > sums twice"]);
});

// verifies: B-94be1e29
test("a change reaching a behavior in every runner selects and passes one test from each of the four", (t) => {
  const { workspace, behaviors, goal, total } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behaviors.py}\ndef add(a, b):\n    return b + a\n`);
  write(workspace, "apps/web/src/sum.ts", `// governs: ${behaviors.web}\nexport function sum(a: number, b: number): number {\n  return b + a;\n}\n`);
  write(workspace, "packages/lib/index.mjs", `// governs: ${behaviors.pkg}\nexport function double(n) {\n  return n + n;\n}\n`);
  commit(workspace, "change every governed source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => [site.path, site.title]), [
    [NODE, "doubles a number"], [PYTEST, "test_add"], [VITEST, "sums"], [PLAYWRIGHT, "home shows the total"]]);
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(result.tests.map(site => site.result), ["pass", "pass", "pass", "pass"]);
  assert.equal(result.record.selected_tests, 4);
  assert.ok(result.record.selected_tests < total);
});

// verifies: B-94be1e29
test("unlocated tests in every listed runner are reported with their reason and never selected", (t) => {
  const { workspace, behaviors, goal } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behaviors.py}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "change the governed Python source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  const unlocated = selection.untraced_skipped.filter(row => row.reason).map(row => [row.listed_id, row.reason]);
  assert.deepEqual(unlocated, [
    [`${PYTEST}::test_gone`, "definition_not_found"],
    [`${VITEST}::left > repeats`, "definition_ambiguous"],
    [`${VITEST}::right > repeats`, "definition_ambiguous"],
    [`${PLAYWRIGHT}:99`, "definition_not_found"],
  ]);
  assert.ok(selection.tests.every(site => !unlocated.some(([id]) => id === site.listed_id)));
});

// verifies: B-94be1e29, B-64c869dd
test("a vitest or Playwright list failure refuses its reason, and coarse mode still runs all four configured suites", (t) => {
  const { workspace, control, behaviors, goal, total } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behaviors.py}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "change the governed Python source");
  const vitestOut = readFileSync(join(control, "vitest", "list.out"), "utf8");
  const playwrightOut = readFileSync(join(control, "playwright", "list.out"), "utf8");
  const real = realpathSync(workspace);
  const cases = [
    ["vitest", "list.exit", "1", "list_failed"],
    ["vitest", "list.out", JSON.stringify([{ name: "sums" }]), "list_unreadable"],
    ["playwright", "list.out", JSON.stringify({ suites: [{ specs: [{ title: "x", file: join(real, "elsewhere/x.spec.ts"), line: 1 }] }] }), "list_outside_pattern"],
    ["vitest", "list.out", JSON.stringify([{ name: "sums", file: join(real, VITEST) }, { name: "sums", file: join(real, VITEST) }]), "id_duplicate"],
  ];
  for (const [kind, file, text, reason] of cases) {
    writeFileSync(join(control, "vitest", "list.out"), vitestOut);
    writeFileSync(join(control, "playwright", "list.out"), playwrightOut);
    rmSync(join(control, "vitest", "list.exit"), { force: true });
    writeFileSync(join(control, kind, file), text);
    const refused = refusal(() => selectTargetedTests(workspace, processRoot, goal));
    assert.equal(refused.code, "test_selection_unavailable", reason);
    assert.equal(refused.details.reason, reason);
    assert.deepEqual(selectCoarseTests(workspace, processRoot, goal).files, [PYTEST, VITEST, PLAYWRIGHT, NODE]);
  }
  const suite = runAllTests(workspace, processRoot, { now: "2026-10-28T00:00:01Z", goal: goal.id, coarse: true });
  assert.equal(suite.passed, true, JSON.stringify(suite.record.groups));
  assert.deepEqual(suite.record.groups.map(group => group.pattern), ["backend/tests/**/test_*.py", "apps/web/src/**/*.test.ts", "apps/web/e2e/**/*.spec.ts", "packages/**/*.test.mjs"]);
  assert.equal(suite.record.total_tests, total);
});

// verifies: B-94be1e29
test("a selected Playwright id missing from its JUnit report fails result_missing, and a vitest exit failure with every id passing fails runner_failed", (t) => {
  const { workspace, control, behaviors, goal } = fixture(t);
  write(workspace, "apps/web/src/sum.ts", `// governs: ${behaviors.web}\nexport function sum(a: number, b: number): number {\n  return b + a;\n}\n`);
  commit(workspace, "change the governed web source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  writeFileSync(join(control, "playwright", "omit.json"), JSON.stringify([`${PLAYWRIGHT}:4`]));
  writeFileSync(join(control, "vitest", "run.exit"), "1");
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, false);
  assert.deepEqual(result.record.groups.map(group => [group.pattern, group.invocations.flatMap(item => item.reasons)]), [
    ["apps/web/src/**/*.test.ts", ["runner_failed: the runner exited 1 with every selected id passing"]],
    ["apps/web/e2e/**/*.spec.ts", [`result_missing: the JUnit report has no testcase for ${PLAYWRIGHT}:4`]],
  ]);
  assert.deepEqual(result.tests.map(site => [site.listed_id, site.result]), [[`${VITEST}::sums`, "pass"], [`${PLAYWRIGHT}:4`, "not_reported"]]);
});

// verifies: B-94be1e29, B-a8e486b2
test("an added Playwright spec nested in a describe binds to the JUnit testcase named by its describe title path", (t) => {
  const { workspace, control, goal } = fixture(t);
  const spec = "apps/web/e2e/checkout.spec.ts";
  write(workspace, spec, ['import { test } from "@playwright/test";', "", 'test.describe("checkout", () => {',
    "  // verifies: none — added case checks nothing a behavior states", '  test("pays", async () => {});', "});", ""].join("\n"));
  const listed = JSON.parse(readFileSync(join(control, "playwright", "list.out"), "utf8"));
  listed.suites.push({ title: "checkout.spec.ts", file: "checkout.spec.ts", line: 0,
    suites: [{ title: "checkout", file: "checkout.spec.ts", line: 3, specs: [{ title: "pays", file: "checkout.spec.ts", line: 5 }] }] });
  writeFileSync(join(control, "playwright", "list.out"), JSON.stringify(listed));
  const cases = JSON.parse(readFileSync(join(control, "playwright", "cases.json"), "utf8"));
  cases.push({ id: `${spec}:5`, file: spec, name: "checkout › pays", title: "checkout › pays", classname: "checkout.spec.ts" });
  writeFileSync(join(control, "playwright", "cases.json"), JSON.stringify(cases));
  commit(workspace, "add a describe-nested Playwright spec");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => [site.listed_id, site.title]), [[`${spec}:5`, "checkout › pays"]]);
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(boundIds(result), [["apps/web/e2e/**/*.spec.ts", [[`${spec}:5`, "pass"]]]]);
});

// A stand-in for `python -m pytest` in a project whose pytest config sits in
// backend/: node ids and JUnit classnames are relative to backend/ unless
// `--rootdir=.` moves the root to the repository.
const PYTHON = `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const rooted = args.includes("--rootdir=.");
const id = file => rooted ? file : file.replace(/^backend\\//, "");
const ids = ["add", "misc"].map(name => "backend/tests/test_core.py::test_" + name);
if (args.includes("--collect-only")) {
  process.stdout.write(ids.map(id).join("\\n") + "\\n\\n2 tests collected in 0.01s\\n");
} else {
  const junit = args.find(arg => arg.startsWith("--junitxml=")).slice("--junitxml=".length);
  const xml = args.filter(arg => ids.includes(arg)).map(arg => {
    const [file, name] = id(arg).split("::");
    return '<testcase classname="' + file.replace(/\\.py$/, "").replaceAll("/", ".") + '" name="' + name + '"/>';
  }).join("");
  writeFileSync(junit, '<?xml version="1.0" encoding="utf-8"?>\\n<testsuites><testsuite name="pytest">' + xml + "</testsuite></testsuites>\\n");
}
`;

// verifies: B-94be1e29, B-913da929
test("the pytest preset lists and runs from the repository root when pytest's config sits in a subfolder, so its ids and JUnit testcases match the pattern", (t) => {
  const { workspace, control, behaviors, goal } = fixture(t);
  write(control, "bin/pytest.mjs", PYTHON);
  write(control, "bin/python", `#!/bin/sh\nexec '${process.execPath.replaceAll("\\", "/")}' '${join(control, "bin/pytest.mjs").replaceAll("\\", "/")}' "$@"\n`);
  chmodSync(join(control, "bin/python"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${join(control, "bin")}${delimiter}${path}`;
  t.after(() => { process.env.PATH = path; });
  configure(workspace, ["--pattern", "backend/tests/**/test_*.py", "--preset", "pytest"]);
  write(workspace, "backend/app/core.py", `# governs: ${behaviors.py}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "use the pytest preset and change the governed Python source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => site.listed_id), [`${PYTEST}::test_add`]);
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(boundIds(result), [["backend/tests/**/test_*.py", [[`${PYTEST}::test_add`, "pass"]]]]);
});
