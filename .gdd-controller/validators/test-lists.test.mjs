// Process designer: Rodney Willis
// Runner-listed tests: `gdd test configure --preset` and the list fields of a
// `.gdd/tests.json` entry, and the closed list-output parsers with their
// `test_selection_unavailable` reasons.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTestList, TEST_PRESETS } from "../lib/test-lists.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function initRepo(t) {
  const workspace = fixtureDir("gdd-test-lists-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  return workspace;
}

function run(workspace, args) {
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", "2026-10-28T00:00:00Z", ...args], { encoding: "utf8" });
  return { status: result.status, body: JSON.parse(result.stdout) };
}

function testsFile(workspace) {
  return join(workspace, ".gdd/tests.json");
}

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    return { code: error.code, details: error.details };
  }
  assert.fail("expected a refusal");
}

// verifies: B-913da929
test("each preset writes its full list entry only with --approved-by", (t) => {
  const workspace = initRepo(t);
  const cases = [
    ["pytest", "backend/tests/**/test_*.py"],
    ["vitest", "apps/web/**/*.test.ts"],
    ["playwright", "apps/web/e2e/**/*.spec.ts"],
  ];
  for (const [preset, pattern] of cases) {
    const refused = run(workspace, ["test", "configure", "--pattern", pattern, "--preset", preset]);
    assert.equal(refused.body.code, "missing_approval", JSON.stringify(refused.body));
    assert.equal(existsSync(testsFile(workspace)), false);
  }
  for (const [preset, pattern] of cases) {
    const written = run(workspace, ["test", "configure", "--pattern", pattern, "--preset", preset, "--approved-by", "Ada"]);
    assert.equal(written.status, 0, JSON.stringify(written.body));
  }
  const entries = JSON.parse(readFileSync(testsFile(workspace), "utf8")).entries;
  assert.deepEqual(entries, cases.map(([preset, pattern]) => ({ pattern, ...TEST_PRESETS[preset] })));
  const pytest = entries[0];
  assert.equal(pytest.list_format, "pytest-collect");
  assert.equal(pytest.comment, "#");
  assert.equal(pytest.results, "junit");
  assert.match(pytest.command, /\{ids\}/);
  assert.match(pytest.command, /\{junit\}/);
  assert.match(pytest.list_command, /^python -m pytest --rootdir=\. /);
  assert.match(pytest.command, /^python -m pytest --rootdir=\. /);
  assert.equal(entries[1].list_format, "vitest-json");
  assert.equal(entries[2].list_format, "playwright-json");
});

// verifies: B-913da929
test("explicit list flags override single preset fields", (t) => {
  const workspace = initRepo(t);
  const written = run(workspace, ["test", "configure", "--pattern", "tests/**/test_*.py", "--preset", "pytest", "--list-command", "./list-tests {files}", "--list-format", "gdd-list", "--comment", "--", "--approved-by", "Ada"]);
  assert.equal(written.status, 0, JSON.stringify(written.body));
  assert.deepEqual(written.body.tests.entries[0], { pattern: "tests/**/test_*.py", ...TEST_PRESETS.pytest, list_command: "./list-tests {files}", list_format: "gdd-list", comment: "--" });
});

// verifies: B-913da929
test("a list entry missing a required field refuses invalid_value naming it and writes nothing", (t) => {
  const workspace = initRepo(t);
  const base = ["test", "configure", "--pattern", "tests/**/test_*.py", "--approved-by", "Ada", "--list-command", "./list {files}"];
  const cases = [
    [["--comment", "#", "--command", "runner --junit {junit} {ids}"], "list_format"],
    [["--list-format", "gdd-list", "--command", "runner --junit {junit} {ids}"], "comment"],
    [["--list-format", "gdd-list", "--comment", "#", "--command", "runner --junit {junit} {files}"], "command", "ids"],
    [["--list-format", "gdd-list", "--comment", "#", "--command", "runner {ids}"], "command", "junit"],
    [["--list-format", "gdd-list", "--comment", "#", "--command", "runner --junit {junit} {ids}", "--results", "exit"], "results"],
  ];
  for (const [flags, field, placeholder] of cases) {
    const refused = run(workspace, [...base, ...flags]);
    assert.equal(refused.body.code, "invalid_value", JSON.stringify(refused.body));
    assert.equal(refused.body.details.field, field, JSON.stringify(refused.body));
    if (placeholder) assert.equal(refused.body.details.placeholder, placeholder);
    assert.equal(existsSync(testsFile(workspace)), false);
  }
});

// verifies: B-913da929
test("unknown presets, list formats and comment markers refuse invalid_value", (t) => {
  const workspace = initRepo(t);
  const base = ["test", "configure", "--pattern", "tests/**/test_*.py", "--approved-by", "Ada"];
  for (const flags of [["--preset", "jest"], ["--preset", "pytest", "--list-format", "junit-xml"], ["--preset", "pytest", "--comment", ";"]]) {
    const refused = run(workspace, [...base, ...flags]);
    assert.equal(refused.body.code, "invalid_value", JSON.stringify(refused.body));
    assert.equal(existsSync(testsFile(workspace)), false);
  }
});

// verifies: B-913da929
test("list fields and {ids} without list_command refuse, and ordinary entries are unchanged", (t) => {
  const workspace = initRepo(t);
  const base = ["test", "configure", "--pattern", "src/**/*.test.mjs", "--approved-by", "Ada"];
  for (const flags of [["--command", "node --test {ids}"], ["--command", "node --test {files}", "--comment", "//"], ["--command", "node --test {files}", "--list-format", "gdd-list"]]) {
    const refused = run(workspace, [...base, ...flags]);
    assert.equal(refused.body.code, "invalid_value", JSON.stringify(refused.body));
    assert.equal(refused.body.details.field, "list_command", JSON.stringify(refused.body));
  }
  const plain = run(workspace, [...base, "--command", "node --test {files}"]);
  assert.equal(plain.status, 0, JSON.stringify(plain.body));
  assert.deepEqual(plain.body.tests.entries, [{ pattern: "src/**/*.test.mjs", results: "exit", command: "node --test {files}" }]);
});

const pytestEntry = { pattern: "backend/tests/**/test_*.py", list_format: "pytest-collect" };

// verifies: B-a8e486b2
test("pytest-collect reads node ids, parameters, blank lines and one trailing summary", (t) => {
  const workspace = initRepo(t);
  const stdout = "backend/tests/test_a.py::test_one\nbackend/tests/test_a.py::TestB::test_two[x-1]\n\n3/4 tests collected (1 deselected) in 0.02s\n";
  assert.deepEqual(parseTestList(workspace, pytestEntry, stdout), [
    { id: "backend/tests/test_a.py::test_one", file: "backend/tests/test_a.py", name: "test_one", line: null },
    { id: "backend/tests/test_a.py::TestB::test_two[x-1]", file: "backend/tests/test_a.py", name: "test_two[x-1]", line: null },
  ]);
  assert.deepEqual(parseTestList(workspace, pytestEntry, "\nno tests collected in 0.01s\n"), []);
});

// verifies: B-a8e486b2
test("each list refusal names its closed reason, and the line for line forms", (t) => {
  const workspace = initRepo(t);
  const unreadable = refusal(() => parseTestList(workspace, pytestEntry, "backend/tests/test_a.py::test_one\nERROR collecting backend/tests/test_b.py\n"));
  assert.equal(unreadable.code, "test_selection_unavailable");
  assert.equal(unreadable.details.reason, "list_unreadable");
  assert.equal(unreadable.details.line, 2);
  const afterSummary = refusal(() => parseTestList(workspace, pytestEntry, "1 test collected in 0.01s\nbackend/tests/test_a.py::test_one\n"));
  assert.deepEqual([afterSummary.details.reason, afterSummary.details.line], ["list_unreadable", 2]);
  const outside = refusal(() => parseTestList(workspace, pytestEntry, "tests/test_a.py::test_one\n"));
  assert.deepEqual([outside.code, outside.details.reason], ["test_selection_unavailable", "list_outside_pattern"]);
  const escaping = refusal(() => parseTestList(workspace, pytestEntry, "backend/tests/../../x/test_a.py::test_one\n"));
  assert.equal(escaping.details.reason, "list_outside_pattern");
  const duplicate = refusal(() => parseTestList(workspace, pytestEntry, "backend/tests/test_a.py::test_one\nbackend/tests/test_a.py::test_one\n"));
  assert.deepEqual([duplicate.details.reason, duplicate.details.id, duplicate.details.line], ["id_duplicate", "backend/tests/test_a.py::test_one", 2]);
});

// verifies: B-a8e486b2
test("vitest-json reads name and file, relativizing absolute workspace paths", (t) => {
  const workspace = initRepo(t);
  const entry = { pattern: "apps/web/**/*.test.ts", list_format: "vitest-json" };
  const stdout = JSON.stringify([
    { name: "cart > adds", file: join(realpathSync(workspace), "apps/web/src/cart.test.ts"), projectName: "web" },
    { name: "adds", file: "apps/web/src/sum.test.ts" },
  ]);
  assert.deepEqual(parseTestList(workspace, entry, stdout), [
    { id: "apps/web/src/cart.test.ts::cart > adds", file: "apps/web/src/cart.test.ts", name: "cart > adds", line: null },
    { id: "apps/web/src/sum.test.ts::adds", file: "apps/web/src/sum.test.ts", name: "adds", line: null },
  ]);
  for (const bad of ["not json", "{}", JSON.stringify([{ name: "x" }])]) {
    assert.equal(refusal(() => parseTestList(workspace, entry, bad)).details.reason, "list_unreadable");
  }
  assert.equal(refusal(() => parseTestList(workspace, entry, JSON.stringify([{ name: "x", file: "/elsewhere/a.test.ts" }]))).details.reason, "list_outside_pattern");
  assert.equal(refusal(() => parseTestList(workspace, entry, JSON.stringify([{ name: "x", file: "apps/web/a.test.ts" }, { name: "x", file: "apps/web/a.test.ts" }]))).details.reason, "id_duplicate");
});

// verifies: B-a8e486b2
test("playwright-json walks nested suites, names a spec by its describe title path as its JUnit reporter does, and reads files against rootDir", (t) => {
  const workspace = initRepo(t);
  const entry = { pattern: "apps/web/e2e/**/*.spec.ts", list_format: "playwright-json" };
  const report = {
    config: { rootDir: join(workspace, "apps/web/e2e") },
    suites: [{ title: "home.spec.ts", file: "home.spec.ts", specs: [{ title: "loads", file: "home.spec.ts", line: 3 }],
      suites: [{ title: "menu", file: "home.spec.ts", specs: [{ title: "opens", file: "home.spec.ts", line: 8 }],
        suites: [{ title: "", file: "home.spec.ts", suites: [{ title: "item", file: "home.spec.ts", specs: [{ title: "closes", file: "home.spec.ts", line: 12 }] }] }] }] }],
    errors: [],
  };
  assert.deepEqual(parseTestList(workspace, entry, JSON.stringify(report)), [
    { id: "apps/web/e2e/home.spec.ts:3", file: "apps/web/e2e/home.spec.ts", name: "loads", line: 3 },
    { id: "apps/web/e2e/home.spec.ts:8", file: "apps/web/e2e/home.spec.ts", name: "menu › opens", line: 8 },
    { id: "apps/web/e2e/home.spec.ts:12", file: "apps/web/e2e/home.spec.ts", name: "menu › item › closes", line: 12 },
  ]);
  const unlined = { ...report, suites: [{ specs: [{ title: "loads", file: "home.spec.ts" }] }] };
  assert.equal(refusal(() => parseTestList(workspace, entry, JSON.stringify(unlined))).details.reason, "list_unreadable");
  const untitled = { ...report, suites: [{ suites: [{ title: 7, specs: [{ title: "opens", file: "home.spec.ts", line: 8 }] }] }] };
  assert.equal(refusal(() => parseTestList(workspace, entry, JSON.stringify(untitled))).details.reason, "list_unreadable");
  assert.equal(refusal(() => parseTestList(workspace, entry, JSON.stringify({ ...report, errors: [{ message: "boom" }] }))).details.reason, "list_unreadable");
});

// verifies: B-a8e486b2
test("gdd-list accepts exactly id, file, name and line per line", (t) => {
  const workspace = initRepo(t);
  const entry = { pattern: "tests", list_format: "gdd-list" };
  const record = { id: "t1", file: "tests/a.sh", name: "first", line: 4 };
  assert.deepEqual(parseTestList(workspace, entry, JSON.stringify(record) + "\r\n" + JSON.stringify({ ...record, id: "t2", line: null }) + "\n"),
    [record, { ...record, id: "t2", line: null }]);
  for (const bad of [{ ...record, extra: 1 }, { ...record, line: 0 }, { ...record, line: "4" }, { id: "t1", file: "tests/a.sh", name: "first" }]) {
    const refused = refusal(() => parseTestList(workspace, entry, JSON.stringify(record) + "\n" + JSON.stringify(bad) + "\n"));
    assert.deepEqual([refused.details.reason, refused.details.line], ["list_unreadable", 2]);
  }
});
