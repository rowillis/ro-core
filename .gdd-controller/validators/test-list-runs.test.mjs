// Process designer: Rodney Willis
// Targeted runs over runner-listed tests: selection from a `list_command`
// entry's records and the `verifies:` anchors above each definition, the
// unlocated and list-failure refusals, and JUnit results bound by listed id.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { passedBehaviors, runAllTests, runTargetedTests, selectCoarseTests, selectListedTests, selectTargetedTests } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const NOW = "2026-10-28T00:00:00Z";
const TESTS = "backend/tests/test_core.py";

// A stand-in runner: `list` prints list.out and exits with list.exit; `run`
// records its arguments, copies junit.xml to the report path and exits with run.exit.
const RUNNER = `import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
const read = (name, fallback) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : fallback;
const [mode, ...rest] = process.argv.slice(2);
if (mode === "list") { process.stdout.write(read("list.out", "")); process.exit(Number(read("list.exit", "0"))); }
writeFileSync(join(dir, "ran.json"), JSON.stringify(rest));
copyFileSync(join(dir, "junit.xml"), rest[0]);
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

function head(workspace) {
  return execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function refusal(fn) {
  try {
    fn();
  } catch (error) {
    return { code: error.code, details: error.details };
  }
  assert.fail("expected a refusal");
}

function junit(cases) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<testsuites><testsuite name="pytest">${cases.map(([classname, name, outcome]) =>
    outcome === "fail" ? `<testcase classname="${classname}" name="${name}"><failure message="x"/></testcase>`
      : outcome === "skip" ? `<testcase classname="${classname}" name="${name}"><skipped/></testcase>` : `<testcase classname="${classname}" name="${name}"/>`).join("")}</testsuite></testsuites>\n`;
}

/**
 * A repository with one pytest-shaped list entry, a behavior governed by
 * backend/app/core.py and a test file whose cases are anchored, explicitly
 * exempt, unannotated, duplicated and missing.
 */
function fixture(t) {
  const workspace = fixtureDir("gdd-test-list-runs-");
  const control = fixtureDir("gdd-test-list-runner-");
  t.after(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(control, { recursive: true, force: true }); });
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  assert.equal(run(workspace, ["init"]).status, 0);
  const captured = run(workspace, ["behavior", "capture", "--statement", "Adding two numbers returns their sum.", "--applies-to", "backend/app/core.py"]);
  const behavior = captured.body.behavior_id;
  write(workspace, "backend/app/core.py", `# governs: ${behavior}\ndef add(a, b):\n    return a + b\n`);
  write(workspace, TESTS, [
    `# verifies: ${behavior}`,
    "def test_add():",
    "    pass",
    "",
    "def test_other():",
    "    pass",
    "",
    "# verifies: none — fixture case checks nothing a behavior states",
    "def test_none():",
    "    pass",
    "",
    "def test_twice():",
    "    pass",
    "",
    "def test_twice():",
    "    pass",
    "",
  ].join("\n"));
  write(control, "runner.mjs", RUNNER);
  write(control, "list.out", ["add", "other", "none", "twice", "gone"].map(name => `${TESTS}::test_${name}`).join("\n") + "\n\n5 tests collected in 0.01s\n");
  const runner = join(control, "runner.mjs");
  const configured = run(workspace, ["test", "configure", "--approved-by", "Ada", "--pattern", "backend/tests/**/test_*.py",
    "--list-command", `node '${runner}' list {files}`, "--list-format", "pytest-collect", "--comment", "#",
    "--command", `node '${runner}' run {junit} {ids}`, "--results", "junit"]);
  assert.equal(configured.status, 0, JSON.stringify(configured.body));
  commit(workspace, "baseline");
  return { workspace, control, behavior, goal: { id: "GOAL-2026-10-list-runs", base_commit: head(workspace) } };
}

// verifies: B-94be1e29
test("a reached behavior selects the listed test whose anchor names it, and unlocated tests are reported, never selected", (t) => {
  const { workspace, behavior, goal } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behavior}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "change the governed source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => [site.listed_id, site.line, site.verifies]), [[`${TESTS}::test_add`, 2, [behavior]]]);
  assert.deepEqual(selection.untraced_skipped.map(row => [row.listed_id, row.reason ?? "unannotated"]), [
    [`${TESTS}::test_other`, "unannotated"],
    [`${TESTS}::test_twice`, "definition_ambiguous"],
    [`${TESTS}::test_gone`, "definition_not_found"],
  ]);
  assert.deepEqual(selection.listing, [{ pattern: "backend/tests/**/test_*.py", command: selection.listing[0].command, listed: 5, selected: 1 }]);
});

// verifies: B-94be1e29
test("a changed listed test file selects every located test in it, and malformed anchors refuse", (t) => {
  const { workspace, goal } = fixture(t);
  write(workspace, TESTS, readFileSync(join(workspace, TESTS), "utf8") + "\ndef test_added():\n    pass\n");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  assert.deepEqual(selection.tests.map(site => site.listed_id), ["add", "other", "none"].map(name => `${TESTS}::test_${name}`));
  assert.deepEqual(selection.untraced_skipped.map(row => row.reason), ["definition_ambiguous", "definition_not_found"]);
  write(workspace, TESTS, "# verifies: not-a-behavior\n" + readFileSync(join(workspace, TESTS), "utf8").replace(/^# verifies: B-[0-9a-f]{8}\n/, ""));
  const malformed = refusal(() => selectTargetedTests(workspace, processRoot, goal));
  assert.equal(malformed.code, "anchor_malformed");
  assert.deepEqual(malformed.details.rows, [{ path: TESTS, line: 1, text: "# verifies: not-a-behavior" }]);
});

// verifies: B-94be1e29, B-64c869dd
test("each list failure refuses its closed reason, and coarse mode still runs the configured suite", (t) => {
  const { workspace, control, behavior, goal } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behavior}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "change the governed source");
  const listOut = readFileSync(join(control, "list.out"), "utf8");
  const cases = [
    [() => writeFileSync(join(control, "list.exit"), "2"), "list_failed"],
    [() => writeFileSync(join(control, "list.out"), `${TESTS}::test_add\nnot a node id\n`), "list_unreadable"],
    [() => writeFileSync(join(control, "list.out"), "elsewhere/test_x.py::test_x\n"), "list_outside_pattern"],
    [() => writeFileSync(join(control, "list.out"), `${TESTS}::test_add\n${TESTS}::test_add\n`), "id_duplicate"],
  ];
  for (const [arrange, reason] of cases) {
    writeFileSync(join(control, "list.out"), listOut);
    rmSync(join(control, "list.exit"), { force: true });
    arrange();
    const refused = refusal(() => selectTargetedTests(workspace, processRoot, goal));
    assert.equal(refused.code, "test_selection_unavailable", reason);
    assert.equal(refused.details.reason, reason);
    if (reason === "list_unreadable") assert.equal(refused.details.line, 2);
    const coarse = selectCoarseTests(workspace, processRoot, goal);
    assert.deepEqual(coarse.files, [TESTS]);
  }
  writeFileSync(join(control, "junit.xml"), junit([["backend.tests.test_core", "test_add", "pass"]]));
  const suite = runAllTests(workspace, processRoot, { now: NOW, goal: goal.id, coarse: true });
  assert.equal(suite.passed, true, JSON.stringify(suite.record.groups));
  assert.deepEqual(JSON.parse(readFileSync(join(control, "ran.json"), "utf8")).slice(1), [join(realpathSync(workspace), TESTS)]);
  writeFileSync(join(control, "list.out"), listOut);
  rmSync(join(control, "list.exit"), { force: true });
  assert.equal(refusal(() => selectCoarseTests(workspace, processRoot, goal)).code, "coarse_run_unnecessary");
});

// verifies: B-94be1e29
test("a targeted listed run passes the selected ids and binds JUnit testcases by id, leaving a skipped unselected testcase unbound", (t) => {
  const { workspace, control, behavior, goal } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behavior}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "change the governed source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  writeFileSync(join(control, "junit.xml"), junit([["backend.tests.test_core", "test_add", "pass"], ["backend.tests.test_core", "test_other", "skip"]]));
  const result = runTargetedTests(workspace, processRoot, goal, selection, { now: NOW });
  assert.equal(result.passed, true, JSON.stringify(result.record.groups));
  assert.deepEqual(JSON.parse(readFileSync(join(control, "ran.json"), "utf8")).slice(1), [`${TESTS}::test_add`]);
  const [invocation] = result.record.groups.flatMap(group => group.invocations);
  assert.deepEqual(invocation.instances.filter(item => item.kind === "test").map(item => [item.title, item.binding.status, item.binding.source?.listed_id ?? null]), [
    ["test_add", "bound", `${TESTS}::test_add`],
    ["test_other", "unavailable", null],
  ]);
  assert.deepEqual(result.tests.map(site => [site.listed_id, site.result]), [[`${TESTS}::test_add`, "pass"]]);
  assert.deepEqual(passedBehaviors(workspace, result, false), [behavior]);
  assert.match(readFileSync(join(workspace, result.logPath), "utf8"), /# list backend\/tests\/\*\*\/test_\*\.py[\s\S]*5 tests collected/);
});

// verifies: B-94be1e29
test("a selected id missing from the JUnit report fails result_missing, and a failing exit with every id passing fails runner_failed", (t) => {
  const { workspace, control, behavior, goal } = fixture(t);
  write(workspace, "backend/app/core.py", `# governs: ${behavior}\ndef add(a, b):\n    return b + a\n`);
  commit(workspace, "change the governed source");
  const selection = selectTargetedTests(workspace, processRoot, goal);
  writeFileSync(join(control, "junit.xml"), junit([["backend.tests.test_core", "test_other", "pass"]]));
  const missing = runTargetedTests(workspace, processRoot, goal, selection, { now: NOW });
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.record.groups[0].invocations[0].reasons, [`result_missing: the JUnit report has no testcase for ${TESTS}::test_add`,
    "unselected_ran: the JUnit report has testcases that ran without binding one selected id: test_other"]);
  assert.deepEqual(missing.tests.map(site => site.result), ["not_reported"]);
  writeFileSync(join(control, "junit.xml"), junit([["backend.tests.test_core", "test_add", "pass"]]));
  writeFileSync(join(control, "run.exit"), "1");
  const exited = runTargetedTests(workspace, processRoot, goal, selection, { now: "2026-10-28T00:00:01Z" });
  assert.equal(exited.passed, false);
  assert.deepEqual(exited.record.groups[0].invocations[0].reasons, ["runner_failed: the runner exited 1 with every selected id passing"]);
});

// verifies: B-fb64c266
test("listed-test selection starts its list command through Git for Windows bash on win32, refuses without one, and keeps /bin/sh elsewhere", (t) => {
  const workspace = fixtureDir("gdd-test-list-shell-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const entry = { pattern: "tests/**/test_*.py", list_command: "exit 3", list_format: "pytest-collect", files: ["tests/test_a.py"] };
  const bag = probe => ({ ids: new Set(), changedSet: new Set(), tests: [], untraced_skipped: [], probe });
  const bash = "D:\\Git\\bin\\bash.exe";
  const found = refusal(() => selectListedTests(workspace, entry, bag({ platform: "win32", env: { PATH: "D:\\Git\\cmd" }, isFile: path => path === "D:\\Git\\cmd\\git.exe" || path === bash })));
  assert.equal(found.code, "test_selection_unavailable");
  assert.match(found.details.stderr, /bash\.exe/);
  const missing = refusal(() => selectListedTests(workspace, entry, bag({ platform: "win32", env: { PATH: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" }, isFile: () => false })));
  assert.equal(missing.code, "test_shell_unavailable");
  const posix = refusal(() => selectListedTests(workspace, entry, bag({ platform: process.platform, env: process.env, isFile: process.platform === "win32" ? existsSync : () => true })));
  assert.equal(posix.code, "test_selection_unavailable");
  assert.equal(posix.details.exit_code, 3);
});
