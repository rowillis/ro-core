// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { processRoot, nodeReporterCommand, controller, SCANNED, initRepo, write, commit, run, reportedTests, testsPath, readTests, scannedRepo, configure, auditCases, readRun, headCommit, PASSING_TEST, bindCompleteResults } from "./testruns-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { testPathMatcher } from "../lib/anchors.mjs";
import { fingerprint } from "../lib/core.mjs";
import { createPlatformAdapter } from "../lib/platform.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { bindRuntimeResults, nativeRuntimeReport, testRegistrationsIn, testCasesIn, assignParsedResults, expandCommand, injectNodeTestConcurrency, parseJunitReport, parseTapReport, runAllTests, sharedTestRunPath, testJobs } from "../lib/testruns.mjs";
import { testShell } from "../lib/run.mjs";

// verifies: B-406fadd1
test('explicit runner file placeholders preserve literal and regex path semantics', () => {
  const files = ["/tmp/repo (copy)/a[1].spec.cjs", "/tmp/repo (copy)/b(2).spec.cjs"];
  const regexCommand = expandCommand('runner {file_regex}', { files, titles: [] });
  const sh = testShell('printf "%s\\n" ' + regexCommand.slice(7));
  const args = spawnSync(sh.file, sh.args, { encoding: 'utf8' }).stdout.trim().split('\n');
  assert.equal(args.length, 2);
  for (let index = 0; index < files.length; index++) {
    const filter = new RegExp(args[index]);
    assert.equal(filter.test(files[index]), true);
    assert.equal(filter.test(files[index] + '.backup'), false);
    assert.equal(filter.test(files[index].replace('[1]', '1').replace('(2)', '2')), false);
  }
  assert.equal(expandCommand('runner {literal_files}', { files, titles: [] }), expandCommand('runner {files}', { files, titles: [] }));
});

// verifies: B-406fadd1, B-fb64c266
test('unproved legacy file semantics refuse before any execution or recording', (t) => {
  const workspace = initRepo(t, 'gdd-ambiguous-files-');
  write(workspace, 'safe/plain.test.cjs', 'module.exports = true;\n');
  write(workspace, 'unsafe/a[1].test.cjs', 'module.exports = true;\n');
  write(workspace, 'runner.cjs', "require('node:fs').writeFileSync('executed', 'yes');\n");
  commit(workspace, 'files');
  for (const pattern of ['safe', 'unsafe']) assert.equal(configure(workspace, ['--pattern', pattern, '--command', 'node runner.cjs {files}']).status, 0);
  for (const flags of [[], ['--dry-run']]) {
    const refused = run(workspace, ['test', 'all', ...flags]);
    assert.equal(refused.body.code, 'test_selection_unavailable', JSON.stringify(refused.body));
    assert.equal(existsSync(join(workspace, 'executed')), false);
    assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
  }
});

// verifies: B-406fadd1, B-fb64c266
test('ordinary Node file arguments remain supported and ambiguous glob paths refuse', (t) => {
  const workspace = initRepo(t, 'gdd-node-(copy)-');
  for (const file of ['cases/a.test.mjs', 'cases/b.test.mjs']) write(workspace, file, "import test from 'node:test'; test('works', () => {});\n");
  commit(workspace, 'tests');
  assert.equal(configure(workspace, ['--pattern', 'cases', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  const result = run(workspace, ['test', 'all']);
  assert.equal(result.body.passed, true, JSON.stringify(result.body));
  assert.equal(reportedTests(result.body).length, 2);
  write(workspace, 'cases/a[1].test.mjs', "import test from 'node:test'; test('must execute', () => { throw Error('omitted'); });\n");
  commit(workspace, 'glob-sensitive filename');
  assert.equal(run(workspace, ['test', 'all']).body.code, 'test_selection_unavailable');
});

// verifies: B-64c869dd, B-406fadd1
test('real npm workspace Vitest keeps coarse absolute file arguments', { skip: !process.env.GDD_VITEST_CLI }, (t) => {
  const cli = process.env.GDD_VITEST_CLI;
  const workspace = initRepo(t, 'gdd-vitest-workspace-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'workspace Vitest', '--outcome', 'workspace suite executes', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'package.json', JSON.stringify({ private: true, workspaces: ['packages/web'] }));
  const script = expandCommand('node {files}', { files: [cli], titles: [] }) + ' run --maxWorkers=1';
  write(workspace, 'packages/web/package.json', JSON.stringify({ name: 'web', type: 'module', scripts: { test: script } }));
  const vitest = join(cli, '..', 'dist/index.js');
  write(workspace, 'packages/web/src/catalog.test.mjs', `import { test, expect } from ${JSON.stringify(vitest)}; test('workspace', () => { expect(process.env.VITEST_FIXTURE_FAIL).not.toBe('yes'); });\n`);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', 'npm test --workspace packages/web -- {files}']).status, 0);
  commit(workspace, 'workspace configured');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const passed = run(workspace, args);
  assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
  const failed = run(workspace, args, { VITEST_FIXTURE_FAIL: 'yes' });
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
});

// verifies: B-64c869dd, B-fb64c266, B-406fadd1, B-53ccee58
test('real Playwright coarse and all runs retain metacharacter files and workspace paths', { skip: !process.env.GDD_PLAYWRIGHT_CLI }, (t) => {
  const cli = process.env.GDD_PLAYWRIGHT_CLI;
  const workspace = initRepo(t, 'gdd-playwright-(copy)-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'regex file filters', '--outcome', 'all configured tests execute', '--success', 'no omitted failing tests', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const playwrightTest = join(cli, '..', 'test.js');
  write(workspace, 'playwright.config.cjs', 'module.exports = { testDir: "./cases", outputDir: "./.gdd/playwright-output" };\n');
  write(workspace, 'cases/plain.spec.cjs', `const { test } = require(${JSON.stringify(playwrightTest)}); test('pass', () => {});\n`);
  for (const file of ['cases/a[1].spec.cjs', 'cases/b(2).spec.cjs']) {
    write(workspace, file, `const { test, expect } = require(${JSON.stringify(playwrightTest)}); test('failure', () => { expect(process.env.PW_FIXTURE_PASS).toBe('yes'); });\n`);
  }
  const base = expandCommand('node {files}', { files: [cli], titles: [] }) + ' test --workers=1 --reporter=line ';
  assert.equal(configure(workspace, ['--pattern', '**/*.spec.cjs', '--command', base + '{files}', '--results', 'exit']).status, 0);
  commit(workspace, 'configured Playwright');
  for (const args of [['test', 'all'], ['test', 'run', '--goal', goal, '--mode', 'coarse']]) {
    const refused = run(workspace, args);
    assert.equal(refused.body.code, 'test_selection_unavailable', JSON.stringify(refused.body));
    assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
  }
  assert.equal(configure(workspace, ['--pattern', '**/*.spec.cjs', '--command', base + '{file_regex}', '--results', 'exit']).status, 0);
  commit(workspace, 'explicit regex filters');
  for (const args of [['test', 'all'], ['test', 'run', '--goal', goal, '--mode', 'coarse']]) {
    const failed = run(workspace, args);
    assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
    assert.match(readFileSync(join(workspace, failed.body.log), 'utf8'), /2 failed/);
    const passed = run(workspace, args, { PW_FIXTURE_PASS: 'yes' });
    assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
    assert.match(readFileSync(join(workspace, passed.body.log), 'utf8'), /3 passed/);
  }
});

function testrunsCase1(path, pattern, t) {
    const workspace = initRepo(t, "gdd-configured-layout-");
    write(workspace, path, "ordinary stack test\n");
    commit(workspace, "stack test");
    assert.equal(configure(workspace, ["--pattern", pattern, "--command", "printf '%s\\n' {files} > executed.txt; exit 1"]).status, 0);
    const dry = run(workspace, ["test", "all", "--dry-run"]);
    assert.equal(dry.status, 0, JSON.stringify(dry.body));
    assert.deepEqual(dry.body.groups.flatMap(group => group.invocations.map(invocation => invocation.files)), [[path]]);
    assert.equal(existsSync(join(workspace, "executed.txt")), false);
    const listed = run(workspace, ["test", "configure"]);
    assert.deepEqual(listed.body.entries[0].files, [path]);
    const result = run(workspace, ["test", "all"]);
    assert.equal(result.status, 1, JSON.stringify(result.body));
    assert.equal(result.body.passed, false);
    assert.equal(result.body.groups[0].invocations[0].exit_code, 1);
    assert.equal(readFileSync(join(workspace, "executed.txt"), "utf8"), path + "\n");
  }

// verifies: B-87de8d7f, B-fb64c266
test("configured suite selects test_math.py without an anchor test-path pattern", (t) => testrunsCase1("test_math.py", "**/*.py", t));

// verifies: B-87de8d7f, B-fb64c266
test("configured suite selects src/lib.rs without an anchor test-path pattern", (t) => testrunsCase1("src/lib.rs", "**/*.rs", t));

// verifies: B-87de8d7f, B-fb64c266
test("configured suite selects math_test.go without an anchor test-path pattern", (t) => testrunsCase1("math_test.go", "**/*_test.go", t));

// verifies: B-87de8d7f, B-fb64c266
test("configured suite selects Tests/MathTests.swift without an anchor test-path pattern", (t) => testrunsCase1("Tests/MathTests.swift", "**/*.swift", t));

// verifies: B-87de8d7f, B-fb64c266
test("configured suite selects checks/math.custom without an anchor test-path pattern", (t) => testrunsCase1("checks/math.custom", "checks", t));

// verifies: B-87de8d7f, B-fb64c266
test("configured patterns retain first-match, tracking, distribution and prefix boundaries", (t) => {
  const workspace = initRepo(t, "gdd-configured-boundaries-");
  for (const path of ["test_math.py", "nested/test_math.py", "gone.py", ".gdd-controller/ignored.py", "outside.test.mjs", "note.txt"]) {
    write(workspace, path, "fixture\n");
  }
  commit(workspace, "boundaries");
  rmSync(join(workspace, "gone.py"));
  write(workspace, "untracked.py", "untracked\n");
  assert.equal(configure(workspace, ["--pattern", "test_math.py", "--command", "echo first {files}"]).status, 0);
  assert.equal(configure(workspace, ["--pattern", "**/*.py", "--command", "echo rest {files}"]).status, 0);
  const listed = run(workspace, ["test", "configure"]);
  assert.deepEqual(listed.body.entries.map(entry => entry.files), [["test_math.py"], ["nested/test_math.py"]]);
  assert.deepEqual(listed.body.unconfigured, ["outside.test.mjs"]);
  const dry = run(workspace, ["test", "all", "--dry-run"]);
  assert.deepEqual(dry.body.groups.map(group => group.invocations[0].files), [["test_math.py"], ["nested/test_math.py"]]);
  assert.deepEqual(dry.body.unconfigured, ["outside.test.mjs"]);
  const filtered = run(workspace, ["test", "all", "--path", "nested"]);
  assert.equal(filtered.status, 0, JSON.stringify(filtered.body));
  assert.deepEqual(filtered.body.groups.map(group => group.invocations[0].files), [["nested/test_math.py"]]);
  assert.deepEqual(filtered.body.unconfigured, []);
});

// verifies: B-913da929
test("configure without --approved-by refuses missing_approval and writes nothing", (t) => {
  const workspace = scannedRepo(t);
  const refused = run(workspace, ["test", "configure", "--pattern", "src", "--command", "node --test {files}"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.code, "missing_approval");
  assert.equal(existsSync(testsPath(workspace)), false);

  const created = configure(workspace, ["--pattern", "src", "--command", "node --test {files}"]);
  assert.equal(created.status, 0, JSON.stringify(created.body));
  const before = readFileSync(testsPath(workspace));
  for (const args of [
    ["--pattern", "other", "--command", "node --test {files}"],
    ["--pattern", "other", "--command", "node --test {files}", "--approved-by", "   "],
    ["--pattern", "other", "--command", "node --test {files}", "--approved-by"],
  ]) {
    const again = run(workspace, ["test", "configure", ...args]);
    assert.equal(again.body.code, "missing_approval", args.join(" "));
    assert.equal(again.status, 1);
  }
  assert.deepEqual(readFileSync(testsPath(workspace)), before);
});

// verifies: B-913da929
test("configure with --approved-by records the entry and does not store the approver or run the command", (t) => {
  const workspace = scannedRepo(t);
  const command = "  node -e \"require('node:fs').writeFileSync('ran.txt','x')\" {files}  ";
  const written = configure(workspace, ["--pattern", "  src  ", "--command", command]);
  assert.equal(written.status, 0, JSON.stringify(written.body));
  assert.equal(written.body.applied, true);
  assert.equal(written.body.approved_by, "Ada");
  assert.deepEqual(written.body.changes, ["+.gdd/tests.json src"]);
  const stored = readTests(workspace);
  assert.deepEqual(stored, {
    schema_version: "1.0",
    entries: [{ pattern: "src", command: "node -e \"require('node:fs').writeFileSync('ran.txt','x')\" {files}", results: "exit" }],
  });
  assert.equal(Object.hasOwn(stored, "approved_by"), false);
  assert.equal(existsSync(join(workspace, "ran.txt")), false);
});

// verifies: B-87de8d7f
test("a no-flag configure lists every scanned test file as unconfigured and writes nothing", (t) => {
  const workspace = scannedRepo(t);
  const listed = run(workspace, ["test", "configure"]);
  assert.equal(listed.status, 0, JSON.stringify(listed.body));
  assert.equal(listed.body.command, "test configure");
  assert.deepEqual(listed.body.entries, []);
  assert.deepEqual(listed.body.unconfigured, SCANNED);
  assert.equal(existsSync(testsPath(workspace)), false);
  const switchedOff = run(workspace, ["test", "configure", "--remove=false"]);
  assert.equal(switchedOff.status, 0, JSON.stringify(switchedOff.body));
  assert.deepEqual(switchedOff.body.unconfigured, SCANNED);
  assert.equal(existsSync(testsPath(workspace)), false);
});

// verifies: B-87de8d7f, B-913da929
test("a file belongs to the first matching entry, and a directory pattern matches beneath it", (t) => {
  const workspace = scannedRepo(t);
  assert.equal(configure(workspace, ["--pattern", "src/a.test.mjs", "--command", "echo first {files}"]).status, 0);
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "echo dir {files}"]).status, 0);
  assert.equal(configure(workspace, ["--pattern", "other", "--command", "echo other {files}"]).status, 0);
  const listed = run(workspace, ["test", "configure"]);
  assert.equal(listed.status, 0, JSON.stringify(listed.body));
  assert.deepEqual(listed.body.entries.map((entry) => ({ pattern: entry.pattern, files: entry.files })), [
    { pattern: "src/a.test.mjs", files: ["src/a.test.mjs"] },
    { pattern: "src", files: ["src/b.test.mjs", "src/nested/c.test.mjs"] },
    { pattern: "other", files: ["other/d.test.mjs"] },
  ]);
  assert.deepEqual(listed.body.unconfigured, ["top.test.mjs"]);
  const flat = listed.body.entries.flatMap((entry) => entry.files).concat(listed.body.unconfigured);
  assert.equal(flat.includes("lib/note.mjs"), false);
  assert.equal(flat.includes("src/gone.test.mjs"), false);
  assert.equal(flat.includes("src/untracked.test.mjs"), false);
});

// verifies: B-0a5a789e, B-f35d6733, B-87de8d7f, B-fb64c266
test('whole-suite discovery excludes unconfigured fixture data and retained reports but keeps anchor scope', async (t) => {
  for (const files of [
    ['fixtures/sample.json', 'nested/fixtures/readme.md'],
    ['docs/reviews/saved.test.mjs.tap', 'saved.spec.ts.txt', 'fixtures/saved.test.cjs.txt'],
  ]) {
    // verifies: B-0a5a789e, B-f35d6733, B-87de8d7f, B-fb64c266
    await t.test(files[0], () => {
      const workspace = initRepo(t, 'gdd-suite-data-');
      for (const file of files) write(workspace, file, 'data, not executable source\n');
      write(workspace, 'fixtures/real.test.mjs', "import test from 'node:test'; test('fixture executable', () => {});\n");
      write(workspace, 'docs/reviews/real.spec.mjs', "import test from 'node:test'; test('review executable', () => {});\n");
      commit(workspace, 'data and executable tests');
      assert.equal(configure(workspace, ['--pattern', '**/*.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
      const listed = run(workspace, ['test', 'configure']);
      assert.deepEqual(listed.body.unconfigured, []);
      assert.deepEqual(listed.body.entries[0].files, ['docs/reviews/real.spec.mjs', 'fixtures/real.test.mjs']);
      for (const file of files) assert.equal(testPathMatcher()(file), true, 'anchor classification: ' + file);
      const all = run(workspace, ['test', 'all']);
      assert.equal(all.body.passed, true, JSON.stringify(all.body));
      assert.deepEqual(all.body.unconfigured, []);
      assert.equal(reportedTests(all.body).length, 2);
      write(workspace, 'unknown.test.mjs.weird', 'unknown source form\n');
      write(workspace, 'fixtures/explicit.test.json', '{}\n');
      write(workspace, 'fixtures/explicit.spec.md', 'explicit test form\n');
      commit(workspace, 'unknown and explicit fixture forms');
      const unknown = run(workspace, ['test', 'configure']);
      assert.deepEqual(unknown.body.unconfigured, ['fixtures/explicit.spec.md', 'fixtures/explicit.test.json', 'unknown.test.mjs.weird']);
    });
  }
});

// verifies: B-0a5a789e, B-f35d6733, B-87de8d7f, B-fb64c266
test('whole-suite discovery preserves explicit runner matches for fixture data and retained reports', (t) => {
  const workspace = initRepo(t, 'gdd-suite-explicit-data-');
  const files = ['fixtures/sample.json', 'nested/fixtures/readme.md', 'docs/reviews/saved.test.mjs.tap', 'saved.spec.ts.txt'];
  for (const file of files) write(workspace, file, 'invalid validation input\n');
  write(workspace, 'validate.cjs', "const fs = require('node:fs'); for (const file of process.argv.slice(2)) { if (fs.readFileSync(file, 'utf8') !== 'valid\\n') process.exit(1); }\n");
  commit(workspace, 'explicit validation inputs');
  for (const file of files) assert.equal(configure(workspace, ['--pattern', file, '--command', 'node validate.cjs {files}']).status, 0);
  const listed = run(workspace, ['test', 'configure']);
  assert.deepEqual(listed.body.unconfigured, []);
  assert.deepEqual(listed.body.entries.map(entry => entry.files), files.map(file => [file]));
  const failed = run(workspace, ['test', 'all']);
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  assert.equal(failed.body.groups.length, files.length);
  assert.ok(failed.body.groups.every(group => group.verdict === 'fail'));
  for (const file of files) write(workspace, file, 'valid\n');
  const passed = run(workspace, ['test', 'all']);
  assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
  assert.equal(passed.body.groups.length, files.length);
});

// verifies: B-913da929
test("an empty pattern or command, an unknown placeholder, a missing {files}, and junit without {junit} refuse invalid_value", (t) => {
  const workspace = scannedRepo(t);
  const cases = [
    [["--pattern", "   ", "--command", "node --test {files}"], "pattern"],
    [["--pattern", "///", "--command", "node --test {files}"], "pattern"],
    [["--pattern", "src", "--command", "   "], "command"],
    [["--pattern", "src", "--command", "echo hello"], "files"],
    [["--pattern", "src", "--command", "echo {foo} {files}"], "foo"],
    [["--pattern", "src", "--command", "echo {not-a-placeholder} {files}"], "not-a-placeholder"],
    [["--pattern", "src", "--command", "node --test {files}", "--results", "junit"], "junit"],
    [["--pattern", "src", "--command", "node --test {files}", "--results", "xml"], "results"],
    [["--pattern", "src", "--command", "node --test {files}", "--results", "tap", "--remove"], "remove"],
  ];
  for (const [args, needle] of cases) {
    const refused = configure(workspace, args);
    assert.equal(refused.body.code, "invalid_value", `${args.join(" ")} -> ${JSON.stringify(refused.body)}`);
    assert.equal(refused.status, 1);
    assert.match(refused.body.message, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.equal(existsSync(testsPath(workspace)), false);
  const created = configure(workspace, ["--pattern", "src", "--command", "node --test {files}"]);
  assert.equal(created.status, 0);
  const before = readFileSync(testsPath(workspace));
  const removed = configure(workspace, ["--pattern", "src", "--remove", "--command", "node --test {files}"]);
  assert.equal(removed.body.code, "invalid_value");
  assert.deepEqual(readFileSync(testsPath(workspace)), before);
});

// verifies: B-913da929
test("tap, junit, {names}, and {junit} with exit are stored as given", (t) => {
  const workspace = scannedRepo(t);
  const tap = configure(workspace, ["--pattern", "src", "--command", "node --test --test-reporter=tap {files}", "--results", "tap"]);
  assert.equal(tap.status, 0, JSON.stringify(tap.body));
  assert.equal(tap.body.tests.entries[0].results, "tap");
  const junit = configure(workspace, ["--pattern", "other", "--command", "runner {files} --out {junit}", "--results", "junit"]);
  assert.equal(junit.status, 0, JSON.stringify(junit.body));
  const named = configure(workspace, ["--pattern", "top.test.mjs", "--command", "node --test {files} --test-name-pattern {names}"]);
  assert.equal(named.status, 0, JSON.stringify(named.body));
  const exitWithJunit = configure(workspace, ["--pattern", "lib/note.mjs", "--command", "runner {files} {junit}", "--results", "exit"]);
  assert.equal(exitWithJunit.status, 0, JSON.stringify(exitWithJunit.body));
  assert.deepEqual(readTests(workspace).entries.map((entry) => [entry.pattern, entry.results]), [
    ["src", "tap"],
    ["other", "junit"],
    ["top.test.mjs", "exit"],
    ["lib/note.mjs", "exit"],
  ]);
});

// verifies: B-913da929
test("reconfigure updates the same pattern in place, and an identical one does not rewrite", (t) => {
  const workspace = scannedRepo(t);
  configure(workspace, ["--pattern", "src/a.test.mjs", "--command", "echo first {files}"]);
  configure(workspace, ["--pattern", "src", "--command", "echo dir {files}"]);
  const updated = configure(workspace, ["--pattern", "src/a.test.mjs", "--command", "echo changed {files}", "--results", "tap"]);
  assert.deepEqual(updated.body.changes, ["~.gdd/tests.json src/a.test.mjs"]);
  assert.deepEqual(readTests(workspace).entries.map((entry) => entry.pattern), ["src/a.test.mjs", "src"]);
  assert.equal(readTests(workspace).entries[0].command, "echo changed {files}");
  assert.equal(readTests(workspace).entries[0].results, "tap");
  const before = statSync(testsPath(workspace));
  const same = configure(workspace, ["--pattern", "src/a.test.mjs", "--command", "echo changed {files}", "--results", "tap"]);
  assert.deepEqual(same.body.changes, []);
  assert.equal(same.body.applied, true);
  assert.equal(statSync(testsPath(workspace)).mtimeMs, before.mtimeMs);
  assert.equal(readTests(workspace).entries.length, 2);
});

// verifies: B-913da929
test("--remove drops the named pattern, and an unknown pattern refuses no_such_pattern", (t) => {
  const workspace = scannedRepo(t);
  configure(workspace, ["--pattern", "src", "--command", "node --test {files}"]);
  configure(workspace, ["--pattern", "other", "--command", "node --test {files}"]);
  const before = readFileSync(testsPath(workspace));
  const missing = configure(workspace, ["--pattern", "top.test.mjs", "--remove"]);
  assert.equal(missing.status, 1);
  assert.equal(missing.body.code, "no_such_pattern");
  assert.deepEqual(readFileSync(testsPath(workspace)), before);
  const removed = configure(workspace, ["--pattern", "src", "--remove"]);
  assert.equal(removed.status, 0, JSON.stringify(removed.body));
  assert.deepEqual(removed.body.changes, ["-.gdd/tests.json src"]);
  assert.deepEqual(readTests(workspace).entries.map((entry) => entry.pattern), ["other"]);
  const last = configure(workspace, ["--pattern", "other", "--remove"]);
  assert.equal(last.status, 0, JSON.stringify(last.body));
  assert.deepEqual(readTests(workspace), { schema_version: "1.0", entries: [] });
  const bare = configure(workspace, ["--remove"]);
  assert.equal(bare.body.code, "missing_argument");
  const swallowed = configure(workspace, ["--remove", "hello", "--pattern", "other"]);
  assert.equal(swallowed.status, 1);
  assert.equal(swallowed.body.code, "invalid_value");
  assert.equal(swallowed.body.details.value, "hello");
  assert.deepEqual(readTests(workspace), { schema_version: "1.0", entries: [] });
});

// verifies: B-913da929
test("a file that is not the accepted form is unreadable_state and is not overwritten", (t) => {
  const workspace = scannedRepo(t);
  const bad = [
    ["{", ".gdd/tests.json does not parse"],
    ["[]", "expected object, got array"],
    ['{"entries":[]}', "missing required property 'schema_version'"],
    ['{"schema_version":"1.0","entries":[],"extra":1}', "unexpected property 'extra'"],
    [JSON.stringify({
      schema_version: "1.0",
      entries: [{ pattern: "src", command: "node --test {files}", results: "exit", extra: true }],
    }), "entries[0]: unexpected property 'extra'"],
    [JSON.stringify({
      schema_version: "1.0",
      entries: [
        { pattern: "src", command: "node --test {files}", results: "exit" },
        { pattern: "other", command: "echo hello", results: "exit" },
      ],
    }), "entries[1]: a test command must contain {files}"],
    [JSON.stringify({
      schema_version: "1.0",
      entries: [
        { pattern: "src", command: "node --test {files}", results: "exit" },
        { pattern: "src", command: "node --test {files}", results: "tap" },
      ],
    }), "entries[1]: pattern src is already configured"],
    [JSON.stringify({
      schema_version: "1.0",
      entries: [{ pattern: "   ", command: "node --test {files}", results: "exit" }],
    }), "entries[0]: a test pattern may not be empty"],
  ];
  for (const [text, needle] of bad) {
    write(workspace, ".gdd/tests.json", text);
    const before = readFileSync(testsPath(workspace));
    const refused = configure(workspace, ["--pattern", "top.test.mjs", "--command", "node --test {files}"]);
    assert.equal(refused.body.code, "unreadable_state", text);
    assert.match(refused.body.message, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.equal(refused.status, 1);
    assert.deepEqual(readFileSync(testsPath(workspace)), before);
  }
});

// verifies: B-913da929
test("a dry run is excused without --approved-by and writes nothing", (t) => {
  const workspace = scannedRepo(t);
  const preview = run(workspace, ["test", "configure", "--dry-run", "--pattern", "src", "--command", "node --test {files}"]);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(preview.body.applied, false);
  assert.equal(preview.body.dry_run, true);
  assert.equal(preview.body.approved_by, "(dry run: nobody authorized this)");
  assert.deepEqual(preview.body.changes, ["+.gdd/tests.json src"]);
  assert.equal(existsSync(testsPath(workspace)), false);
  const blank = run(workspace, ["test", "configure", "--dry-run", "--approved-by", " ", "--pattern", "src", "--command", "node --test {files}"]);
  assert.equal(blank.body.code, "missing_approval");
  assert.equal(existsSync(testsPath(workspace)), false);
});

// verifies: B-87de8d7f
test("a corrupt test-paths file refuses test_paths_invalid and does not create tests.json", (t) => {
  const workspace = scannedRepo(t);
  write(workspace, ".gdd/test-paths.json", "[]");
  const listed = run(workspace, ["test", "configure"]);
  assert.equal(listed.status, 1);
  assert.equal(listed.body.code, "test_paths_invalid");
  assert.match(listed.body.message, /test-paths\.json/);
  assert.equal(existsSync(testsPath(workspace)), false);
});

// verifies: B-87de8d7f
test("an adopter omits a distribution test file, and a process source lists it", (t) => {
  const workspace = initRepo(t, "gdd-testruns-kind-");
  write(workspace, "src/a.test.mjs", "test\n");
  write(workspace, ".gdd-controller/owned.test.mjs", "test\n");
  commit(workspace, "tests");
  const adopter = run(workspace, ["test", "configure"]);
  assert.equal(adopter.status, 0, JSON.stringify(adopter.body));
  assert.deepEqual(adopter.body.unconfigured, ["src/a.test.mjs"]);
  write(workspace, ".gdd-source.json", JSON.stringify({ process_source: ".gdd-controller" }));
  const source = run(workspace, ["test", "configure"]);
  assert.equal(source.status, 0, JSON.stringify(source.body));
  assert.deepEqual(source.body.unconfigured, [".gdd-controller/owned.test.mjs", "src/a.test.mjs"]);
});

// verifies: B-fb64c266, B-5c6dfed9
test("parseTapReport accepts TAP 13 and 14 and refuses a stream that matches no form", () => {
  const parsed = parseTapReport([
    "TAP version 13",
    "# Subtest: adds one",
    "ok 1 - adds one",
    "  ---",
    "  duration_ms: 0.2",
    "  ...",
    "not ok 2 - subtracts badly",
    "  ---",
    "  location: '/tmp/a.test.mjs:4:1'",
    "  error: |-",
    "    0 !== 2",
    "  ...",
    "ok 3 - skipped case # SKIP",
    "1..3",
    "# tests 3",
  ].join("\n"));
  assert.equal(parsed.ok, true, parsed.reason);
  assert.deepEqual(parsed.points.map((point) => [point.title, point.result, point.file]), [
    ["adds one", "pass", null],
    ["subtracts badly", "fail", "/tmp/a.test.mjs"],
    ["skipped case", "skip", null],
  ]);
  assert.equal(parseTapReport("TAP version 14\nok 1 - only\n1..1\n").ok, true);
  const escaped = parseTapReport("TAP version 13\nok 1 - title \\# marker\nok 2 - title \\\\u escape\n1..2\n");
  assert.equal(escaped.ok, true, escaped.reason);
  assert.deepEqual(escaped.points.map((point) => point.title), ["title # marker", "title \\u escape"]);
  const nested = parseTapReport([
    "TAP version 13",
    "# Subtest: parent",
    "    ok 1 - child",
    "    1..1",
    "ok 1 - parent",
    "1..1",
  ].join("\n"));
  assert.equal(nested.ok, true, nested.reason);
  assert.deepEqual(nested.points.map((point) => point.title), ["child", "parent"]);
  const childDiagnostic = parseTapReport([
    "TAP version 13",
    "ok 1 - first",
    "  ---",
    "  duration_ms: 0.2",
    "  ...",
    "    not ok 1 - child",
    "      ---",
    "      location: '/tmp/a.test.mjs:3:39'",
    "      ...",
    "    1..1",
    "not ok 2 - parent",
    "  ---",
    "  location: '/tmp/a.test.mjs:3:1'",
    "  ...",
    "1..2",
  ].join("\n"));
  assert.equal(childDiagnostic.ok, true, childDiagnostic.reason);
  assert.deepEqual(childDiagnostic.points.map((point) => [point.title, point.result, point.file, point.line]), [
    ["first", "pass", null, null],
    ["child", "fail", "/tmp/a.test.mjs", 3],
    ["parent", "fail", "/tmp/a.test.mjs", 3],
  ]);
  const openDiagnostic = parseTapReport("TAP version 13\nok 1 - same\n  ---\n  message: incomplete\n");
  assert.equal(openDiagnostic.ok, false);
  assert.match(openDiagnostic.reason, /unclosed diagnostic block/);
  const nestedValue = parseTapReport([
    "TAP version 13",
    "not ok 1 - same",
    "  ---",
    "  location: '/tmp/a.test.mjs:3:1'",
    "  expected:",
    "    file: 'b.test.mjs'",
    "  actual:",
    "    file: 'actual.txt'",
    "  ...",
    "1..1",
  ].join("\n"));
  assert.equal(nestedValue.ok, true, nestedValue.reason);
  assert.deepEqual(nestedValue.points.map((point) => [point.title, point.result, point.file, point.line]), [
    ["same", "fail", "/tmp/a.test.mjs", 3],
  ]);
  const noPlan = parseTapReport("TAP version 13\nok 1 - same\n");
  assert.equal(noPlan.ok, false);
  assert.match(noPlan.reason, /no plan/);
  const lower = parseTapReport("TAP version 13\nok 1 - same # skip disabled\nnot ok 2 - later # todo pending\n1..2\n");
  assert.equal(lower.ok, true, lower.reason);
  assert.deepEqual(lower.points.map((point) => [point.title, point.result]), [
    ["same", "skip"],
    ["later", "skip"],
  ]);
  const badNumber = parseTapReport("TAP version 13\nok 2 - same\n1..1\n");
  assert.equal(badNumber.ok, false);
  assert.match(badNumber.reason, /point 2 is not 1/);
  const badNested = parseTapReport("TAP version 13\n# Subtest: parent\n    ok 2 - child\n    1..1\nok 1 - parent\n1..1\n");
  assert.equal(badNested.ok, false);
  assert.match(badNested.reason, /point 2 is not 1/);
  for (const text of [
    "hello", "", "TAP version 12\n1..0\n", "TAP version 13\nhello\n", "{}", "TAP version 13\nTAP version 13\n",
    "TAP version 13\nok 1 - same\n1..2\n",
    "TAP version 13\nok 1 - same\nBail out! broken\n",
  ]) {
    const refused = parseTapReport(text);
    assert.equal(refused.ok, false, JSON.stringify(text));
    assert.equal(typeof refused.reason, "string");
  }
});

// verifies: B-fb64c266, B-5c6dfed9
test("parseJunitReport reads a closed document and refuses an unrecognized form", () => {
  const good = parseJunitReport(`<?xml version="1.0"?>
<testsuites>
  <testsuite>
    <testcase name="fine" file="src/a.test.mjs"><failure>a &lt; b</failure></testcase>
    <testcase name="open" file="src/b.test.mjs"/>
    <testcase name="aside" classname="src/c.test.mjs"><skipped/></testcase>
  </testsuite>
</testsuites>`);
  assert.equal(good.ok, true, good.reason);
  assert.deepEqual(good.points.map((point) => [point.title, point.result, point.file]), [
    ["fine", "fail", "src/a.test.mjs"],
    ["open", "pass", "src/b.test.mjs"],
    ["aside", "skip", null],
    ["", "fail", null],
  ]);
  assert.deepEqual(parseJunitReport("<testsuites></testsuites>"), { ok: true, completion: "complete", report_validity: "valid", points: [] });
  const refused = [
    ["{not xml", "text outside an element"],
    ["<mystery/>", "unrecognized element mystery"],
    ["<testsuite><testcase name='a'><weird/></testcase></testsuite>", "unrecognized element weird"],
    ["<testcase name='a'/>", "root testcase is not testsuites or testsuite"],
    ["<!DOCTYPE suite><testsuite></testsuite>", "a tag with no name"],
    ["", "an empty document"],
    ["<testsuites><testcase name='&nbsp;'></testcase></testsuites>", "unrecognized entity"],
    ['<testsuite><testcase name="same" name="same"/></testsuite>', "attribute name is repeated"],
    ['<testsuite><testcase name="same"file="a.test.mjs"/></testsuite>', "attribute file is not separated"],
    ['<testsuite><testcase name="same"></testcase ignored="yes"></testsuite>', "a closing tag carries an attribute"],
    ['<testsuite><testcase name="same" note="<"/></testsuite>', "attribute note contains <"],
    ['<testsuite><testcase name="same"><system-out>&undefined;</system-out></testcase></testsuite>', "an unrecognized entity"],
  ];
  const className = parseJunitReport('<testsuite><testcase name="same" classname="sample.TestClass"/></testsuite>');
  assert.equal(className.ok, true, className.reason);
  assert.deepEqual(className.points.map((point) => [point.title, point.result, point.file]), [
    ["same", "pass", null],
    ["", "pass", null],
  ]);
  for (const [text, reason] of refused) {
    const parsed = parseJunitReport(text);
    assert.equal(parsed.ok, false, text);
    assert.match(parsed.reason, new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

// verifies: B-3a4c8236
test("runtime binding never uses titles, order, loop emissions or enclosing ranges", (t) => {
  const workspace = initRepo(t, "gdd-runtime-binding-");
  write(workspace, "src/a.test.mjs", [
    'import test from "node:test";',
    'const title = String("computed");',
    '// verifies: B-aaaaaaaa',
    'test(title, () => {});',
    '// verifies: B-bbbbbbbb',
    'for (const row of [1,2]) test(title, () => {});',
    '// verifies: B-cccccccc',
    'for (const row of []) test("absent", () => {});',
    '// verifies: B-dddddddd',
    'test("parent", async (t) => { await t.test("child", () => {}); });',
  ].join('\n'));
  write(workspace, "src/b.test.mjs", '// verifies: B-eeeeeeee\ntest("computed", () => {});\n');
  const files = ['src/a.test.mjs','src/b.test.mjs'];
  const { registrations, diagnostics } = testRegistrationsIn(workspace, files);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(registrations.map((r) => r.line), [4,6,8,10,10,2]);
  assert.deepEqual(registrations.slice(3,5).map((r) => r.column), [1,39]);
  const location = (index) => ({file:registrations[index].path,line:registrations[index].line,column:registrations[index].column});
  const points = [
    {instance_id:'i:1', title:'computed', outcome:'pass', location:location(0)},
    {instance_id:'i:2', title:'computed', outcome:'pass', location:location(1)},
    {instance_id:'i:3', title:'computed', outcome:'fail', location:location(1)},
    {instance_id:'i:4', title:'computed', outcome:'fail', location:location(5)},
    {instance_id:'i:5', title:'computed', outcome:'fail', location:null},
    {instance_id:'i:6', title:'child', outcome:'fail', location:{file:files[0],line:10,column:40}},
    {instance_id:'i:7', title:'child', outcome:'fail', location:location(4)},
  ];
  const bound = bindCompleteResults(workspace, files, registrations, points);
  assert.deepEqual(bound.map((p) => p.binding.status), ['bound','bound','bound','bound','unavailable','unavailable','bound']);
  assert.deepEqual(bound.slice(0,4).map((p) => p.binding.source.verifies), [['B-aaaaaaaa'],['B-bbbbbbbb'],['B-bbbbbbbb'],['B-eeeeeeee']]);
  assert.deepEqual(bound.map(({binding,...p}) => p), points);
  assert.deepEqual(points.map((p) => Object.hasOwn(p,'binding')), points.map(() => false));
  assert.equal(bound.length, 7); // Empty source loop emitted no instance or skip.
  assert.deepEqual(bindCompleteResults(workspace, files, registrations, []), []);
  assert.deepEqual(bindCompleteResults(workspace, files, registrations, points.toReversed()).map((p) => p.binding), bound.toReversed().map((p) => p.binding));
  assert.equal(bound[4].binding.source, null);
  assert.equal(bound[5].binding.source, null);
  assert.equal(bound[6].binding.source.annotation, 'unannotated');
  assert.deepEqual(bound[6].binding.source.verifies, []); // No parent annotation inheritance.
});

// verifies: B-3a4c8236
test("runtime binding refuses incomplete, ambiguous, external and inconsistent locations", (t) => {
  const workspace = initRepo(t, 'gdd-runtime-paths-');
  write(workspace, 'src/a.test.mjs', '// verifies: B-aaaaaaaa\ntest("same", () => {});\n');
  write(workspace, 'other/a.test.mjs', '// verifies: B-bbbbbbbb\ntest("same", () => {});\n');
  const files = ['src/a.test.mjs'];
  const {registrations} = testRegistrationsIn(workspace, files);
  const point = {title:'same',outcome:'fail',location:{file:files[0],line:2,column:1}};
  const bind = (p = point, rs = registrations, options) => bindCompleteResults(workspace, files, rs, [p], options)[0].binding;
  assert.equal(bind().status,'bound');
  assert.equal(bindRuntimeResults(workspace, files, registrations, [point])[0].binding.status, 'invalid');
  assert.equal(bind({...point,location:{...point.location,file:join(workspace,files[0])}}).status,'bound');
  for (const loc of [null,{file:files[0]},{file:files[0],line:2},{line:2,column:1}]) {
    assert.equal(bind({...point,location:loc}).status,'unavailable');
  }
  for (const loc of [
    {...point.location,file:'other/a.test.mjs'},
    {...point.location,file:'/missing/checkout/src/a.test.mjs'},
    {...point.location,line:0}, {...point.location,column:-1},
    {...point.location,line:1.5}, {...point.location,column:NaN},
    {...point.location,line:Number.MAX_SAFE_INTEGER+1},
    {...point.location,line:null}, {...point.location,column:null},
  ]) assert.equal(bind({...point,location:loc}).status,'invalid',JSON.stringify(loc));
  for (const options of [{completion:'incomplete'}, {completion:'unreadable'}, {report_validity:'invalid'}, {completion:'unknown'}]) {
    assert.equal(bind(point,registrations,options).status,'invalid');
    assert.equal(bind({...point,source_registration:false},registrations,options).status,'invalid');
  }
  assert.equal(bind({...point,source_registration:false}).status,'unavailable');
  assert.equal(bind(point,[...registrations,...registrations]).status,'ambiguous');
  assert.equal(bind({...point,location:{...point.location,column:7}}).status,'unavailable');
  const outside = fixtureDir('gdd-runtime-outside-');
  t.after(() => rmSync(outside,{recursive:true,force:true}));
  write(outside,'src/a.test.mjs','test("same",()=>{});');
  let escapeRel = 'escape.test.mjs';
  if (process.platform === 'win32') {
    symlinkSync(join(outside, 'src'), join(workspace, 'escape-dir'), 'junction');
    escapeRel = 'escape-dir/a.test.mjs';
  } else {
    symlinkSync(join(outside, 'src/a.test.mjs'), join(workspace, escapeRel));
  }
  const escaped = bindCompleteResults(workspace,[escapeRel],[{...registrations[0],path:escapeRel}],[{...point,location:{file:escapeRel,line:2,column:1}}]);
  assert.equal(escaped[0].binding.status,'invalid');
  assert.equal(bind({...point,location:{...point.location,file:join(outside,'src/a.test.mjs')}}).status,'invalid');
});

// verifies: B-3a4c8236
test("registration scanning preserves annotations without evaluating JavaScript or inheriting a container", (t) => {
  const workspace = initRepo(t,'gdd-runtime-metadata-');
  write(workspace,'a.test.mjs',[
    'import test from "node:test";',
    '// verifies: none -- Exercises registration infrastructure without a product behavior',
    'test.skip(String("skip"), () => {});',
    'test("unannotated", () => {});',
    '// verifies: B-aaaaaaaa',
    'test("parent", () => {',
    '  // verifies: B-bbbbbbbb',
    '  test("nested", () => {});',
    '});',
    '// verifies: B-cccccccc',
    'for (const x of [1]) { test("one",()=>{}); test("two",()=>{}); }',
    'test.mystery("unknown",()=>{});',
  ].join('\n'));
  const files = ['a.test.mjs'];
  const {registrations} = testRegistrationsIn(workspace,files);
  const bound = bindCompleteResults(workspace,files,registrations,registrations.map((r) => ({title:'ignored',location:{file:r.path,line:r.line,column:r.column}})));
  assert.deepEqual(registrations.map((r) => r.line),[3,4,6,8,11,11]);
  assert.deepEqual(registrations.map((r) => r.annotation),['none','unannotated','behaviors','behaviors','behaviors','unannotated']);
  assert.equal(registrations[0].none_reason, bound[0].binding.source.none_reason);
  assert.deepEqual(registrations.slice(1).map((r) => r.none_reason),[null,null,null,null,null]);
  assert.deepEqual(bound.map((p) => p.binding.status),['bound','bound','bound','bound','invalid','invalid']);
  assert.equal(bound[0].binding.source.annotation,'none');
  assert.match(bound[0].binding.source.none_reason,/infrastructure/);
  assert.equal(bound[1].binding.source.annotation,'unannotated');
  assert.deepEqual(bound[2].binding.source.verifies,['B-aaaaaaaa']);
  assert.deepEqual(bound[3].binding.source.verifies,['B-bbbbbbbb']); // Only its own annotation.
  assert.equal(testCasesIn(workspace,files).some((c) => Object.hasOwn(c,'emissions')),false);
  write(workspace,'broken.test.mjs','test("broken", () => {');
  assert.equal(testRegistrationsIn(workspace,['broken.test.mjs']).diagnostics.length,1);
  assert.equal(testRegistrationsIn(workspace,['missing.test.mjs']).diagnostics[0].reason,'missing_from_working_tree');
});

// verifies: B-3a4c8236
test("legacy projection cannot assign a computed pass or failure without a registration location", (t) => {
  const workspace = initRepo(t,'gdd-runtime-legacy-');
  write(workspace,'a.test.mjs','// verifies: B-aaaaaaaa\ntest(String("computed"),()=>{});');
  const cases = testCasesIn(workspace,['a.test.mjs']);
  for (const result of ['pass','fail']) {
    const projected = assignParsedResults(workspace,cases,[{title:'computed',result,file:null}]);
    assert.deepEqual(projected,[{path:'(unattributed)',title:'computed',verifies:[],result}]);
  }
  assert.deepEqual(assignParsedResults(workspace,cases,[]),[]);
});

// verifies: B-fb64c266
test("exit mode records a coarse group verdict separately from static annotation coverage", (t) => {
  const workspace = initRepo(t, "gdd-test-all-count-");
  write(workspace, "src/a.test.mjs", PASSING_TEST);
  write(workspace, "src/b.test.mjs", "import test from \"node:test\";\ntest(\"three\", () => {});\n");
  write(workspace, "top.test.mjs", "import test from \"node:test\";\ntest(\"outside\", () => {});\n");
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test {files}", "--results", "exit"]).status, 0);
  const before = readFileSync(testsPath(workspace));
  commit(workspace, "configure");
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.equal(result.body.ok, true);
  assert.equal(result.body.command, "test all");
  assert.equal(result.body.passed, true);
  assert.equal(result.body.process_exit, 0);
  assert.equal(result.body.dirty, false);
  assert.equal(result.body.commit, headCommit(workspace));
  assert.match(result.body.id, /^RUN-20261007T000000Z-[0-9a-f]{8}$/);
  assert.equal(result.body.path, `.gdd/test-runs/${result.body.id}.json`);
  assert.equal(result.body.static_annotation_coverage.declarations, auditCases(workspace, ["src/a.test.mjs", "src/b.test.mjs", "top.test.mjs"]));
  assert.deepEqual(reportedTests(result.body), []);
  assert.equal(result.body.groups[0].completion, "coarse");
  assert.equal(result.body.groups[0].invocations[0].report_validity, "unavailable");
  assert.deepEqual(result.body.unconfigured, ["top.test.mjs"]);
  assert.equal(result.body.groups.length, 1);
  assert.equal(result.body.groups[0].invocations[0].exit_code, 0);
  assert.equal(result.body.groups[0].results, "exit");
  assert.equal(result.body.defects_filed.length, 0);
  const record = readRun(workspace, result.body);
  assert.deepEqual(validateAgainst(processRoot, "test-run.schema.json", record, result.body.path), []);
  assert.equal(existsSync(join(workspace, result.body.log)), true);
  assert.match(readFileSync(join(workspace, result.body.log), "utf8"), /^# src\n/);
  assert.equal(existsSync(join(workspace, `.gdd/test-runs/${result.body.id}.scratch`)), false);
  assert.deepEqual(readFileSync(testsPath(workspace)), before);

  const filtered = run(workspace, ["test", "all", "--path", "src/a.test.mjs", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(filtered.status, 0, JSON.stringify(filtered.body));
  assert.deepEqual(reportedTests(filtered.body), []);
  assert.deepEqual(filtered.body.unconfigured, []);
});

// verifies: B-fb64c266
test("a deliberate Node failure files one defect, names an unannotated failure, and a second run files none", (t) => {
  const workspace = initRepo(t, "gdd-test-all-defect-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const failing = run(workspace, ["behavior", "capture", "--statement", "the sample subtracts one from a number."]);
  assert.equal(failing.status, 0, JSON.stringify(failing.body));
  const passing = run(workspace, ["behavior", "capture", "--statement", "the sample adds one to a number.", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(passing.status, 0, JSON.stringify(passing.body));
  const failId = failing.body.behavior_id;
  const passId = passing.body.behavior_id;
  write(workspace, "src/a.test.mjs", `import test from "node:test";
import assert from "node:assert/strict";

// verifies: ${passId}
test("adds one", () => { assert.equal(1 + 1, 2); });

// verifies: ${failId}
test("subtracts badly", () => { assert.equal(1 - 1, 2); });

test("no annotation", () => { assert.equal(true, false); });
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", nodeReporterCommand, "--results", "node"]).status, 0);
  commit(workspace, "configure");
  const first = run(workspace, ["test", "all"]);
  assert.equal(first.status, 1, JSON.stringify(first.body));
  assert.equal(first.body.ok, true);
  assert.equal(first.body.passed, false);
  assert.equal(first.body.process_exit, 1);
  assert.equal(first.body.groups[0].results, "node");
  assert.equal(first.body.groups[0].invocations[0].exit_code, 1);
  const byTitle = Object.fromEntries(reportedTests(first.body).map((item) => [item.title, item]));
  assert.equal(byTitle["adds one"].result, "pass");
  assert.deepEqual(byTitle["adds one"].verifies, [passId]);
  assert.equal(byTitle["subtracts badly"].result, "fail");
  assert.equal(byTitle["no annotation"].result, "fail");
  assert.deepEqual(first.body.defects_filed, [{ behavior_id: failId, path: "src/a.test.mjs", title: "subtracts badly" }]);
  assert.deepEqual(first.body.defects_already_reported, []);
  assert.deepEqual(first.body.unannotated_failures.map(({path,title,result}) => ({path,title,result})), [{ path: "src/a.test.mjs", title: "no annotation", result: "fail" }]);
  const defect = JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${failId}.json`), "utf8")).defect;
  assert.equal(defect.reported_by, "gdd test all");
  assert.equal(defect.at, "2026-10-07T00:00:00Z");
  assert.equal(defect.report, `Failed in ${first.body.id} at ${first.body.commit}: ${byTitle["subtracts badly"].instance_id} src/a.test.mjs:8:1 — subtracts badly`);
  assert.equal(JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${passId}.json`), "utf8")).defect, undefined);

  const second = run(workspace, ["test", "all", "--now", "2026-10-07T01:00:00Z"]);
  assert.equal(second.status, 1, JSON.stringify(second.body));
  assert.deepEqual(second.body.defects_filed, []);
  assert.deepEqual(second.body.defects_already_reported, [{
    behavior_id: failId, reported_at: "2026-10-07T00:00:00Z", path: "src/a.test.mjs", title: "subtracts badly",
  }]);
  assert.equal(JSON.parse(readFileSync(join(workspace, ".gdd/behaviors", `${failId}.json`), "utf8")).defect.at, "2026-10-07T00:00:00Z");
});

// verifies: B-fb64c266
test("duplicate titles, escaped titles, and a computed title keep the failure on the test that failed", (t) => {
  const workspace = initRepo(t, "gdd-test-all-identity-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const failing = run(workspace, ["behavior", "capture", "--statement", "the second same-named sample fails on purpose."]);
  const passing = run(workspace, ["behavior", "capture", "--statement", "the first same-named sample passes.", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(failing.status, 0, JSON.stringify(failing.body));
  assert.equal(passing.status, 0, JSON.stringify(passing.body));
  const failId = failing.body.behavior_id;
  const passId = passing.body.behavior_id;
  write(workspace, "src/a.test.mjs", `import test from "node:test";
// verifies: ${passId}
test("same", () => {});
// verifies: ${failId}
test("same", () => { throw new Error("deliberate"); });
// verifies: ${passId}
test("title # marker", () => {});
// verifies: ${passId}
test("title \\\\u escape", () => {});
// verifies: ${passId}
for (const name of ["first", "second"]) test(\`case \${name}\`, () => {});
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", nodeReporterCommand, "--results", "node"]).status, 0);
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 1, JSON.stringify(result.body));
  assert.equal(result.body.groups[0].results, "node");
  const byKey = reportedTests(result.body).map((item) => [item.title, item.result]);
  assert.deepEqual(byKey, [
    ["same", "pass"],
    ["same", "fail"],
    ["title # marker", "pass"],
    ["title \\u escape", "pass"],
    ["case first", "pass"],
    ["case second", "pass"],
  ]);
  assert.deepEqual(result.body.defects_filed, [{ behavior_id: failId, path: "src/a.test.mjs", title: "same" }]);
});

// verifies: B-fb64c266
test("a nested subtest failure remains a reported child without filing a parent defect", (t) => {
  const workspace = initRepo(t, "gdd-test-all-nested-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const failing = run(workspace, ["behavior", "capture", "--statement", "the parent sample fails when its child fails."]);
  const passing = run(workspace, ["behavior", "capture", "--statement", "the sample before a nested failure passes.", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(failing.status, 0, JSON.stringify(failing.body));
  assert.equal(passing.status, 0, JSON.stringify(passing.body));
  const failId = failing.body.behavior_id;
  const passId = passing.body.behavior_id;
  write(workspace, "src/a.test.mjs", `import test from "node:test";
// verifies: ${passId}
test("first", () => {});
// verifies: ${failId}
test("parent", async (t) => { await t.test("child", () => { throw new Error("deliberate"); }); });
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test --test-reporter=tap {files}", "--results", "tap"]).status, 0);
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 1, JSON.stringify(result.body));
  assert.deepEqual(reportedTests(result.body).map((item) => [item.title, item.result]), [
    ["first", "pass"],
    ["child", "fail"],
  ]);
  assert.deepEqual(result.body.defects_filed, []);
});

// verifies: B-fb64c266
test("an assertion that names another file stays on the test that failed", (t) => {
  const workspace = initRepo(t, "gdd-test-all-assert-file-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const failing = run(workspace, ["behavior", "capture", "--statement", "the sample assertion fails on its own test."]);
  const passing = run(workspace, ["behavior", "capture", "--statement", "the unrelated sample test passes.", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(failing.status, 0, JSON.stringify(failing.body));
  assert.equal(passing.status, 0, JSON.stringify(passing.body));
  const failId = failing.body.behavior_id;
  const passId = passing.body.behavior_id;
  write(workspace, "src/a.test.mjs", `import test from "node:test";
import assert from "node:assert/strict";
// verifies: ${failId}
test("same", () => assert.deepEqual({ file: "b.test.mjs", n: 1 }, { file: "b.test.mjs", n: 2 }));
`);
  write(workspace, "src/b.test.mjs", `import test from "node:test";
// verifies: ${passId}
test("other", () => {});
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", nodeReporterCommand, "--results", "node"]).status, 0);
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 1, JSON.stringify(result.body));
  assert.deepEqual(reportedTests(result.body).map((item) => [item.path, item.title, item.result]), [
    ["src/a.test.mjs", "same", "fail"],
    ["src/b.test.mjs", "other", "pass"],
  ]);
  assert.deepEqual(result.body.defects_filed, [{ behavior_id: failId, path: "src/a.test.mjs", title: "same" }]);
});

// verifies: B-fb64c266
test("two computed titles keep their own skip and pass, and an empty loop does not take the other pass", (t) => {
  const workspace = initRepo(t, "gdd-test-all-computed-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const recorded = run(workspace, ["behavior", "capture", "--statement", "the computed sample returns the correct result."]);
  assert.equal(recorded.status, 0, JSON.stringify(recorded.body));
  const id = recorded.body.behavior_id;
  write(workspace, "src/a.test.mjs", `import test from "node:test";
const a = "skipped", b = "passed";
// verifies: ${id}
test(a, { skip: true }, () => {});
// verifies: ${id}
test(b, () => {});
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test --test-reporter=tap {files}", "--results", "tap"]).status, 0);
  const mixed = run(workspace, ["test", "all"]);
  assert.equal(mixed.status, 0, JSON.stringify(mixed.body));
  assert.deepEqual(reportedTests(mixed.body).map((item) => [item.title, item.result]), [
    ["skipped", "skip"],
    ["passed", "pass"],
  ]);
  assert.deepEqual(mixed.body.defects_filed, []);

  write(workspace, "src/a.test.mjs", `import test from "node:test";
const a = "absent", b = "passed";
// verifies: ${id}
for (const title of []) test(title, () => {});
// verifies: ${id}
test(b, () => {});
`);
  const empty = run(workspace, ["test", "all", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(empty.status, 0, JSON.stringify(empty.body));
  assert.deepEqual(reportedTests(empty.body).map((item) => [item.title, item.result]), [
    ["passed", "pass"],
  ]);
  assert.deepEqual(empty.body.defects_filed, []);
});

// verifies: B-fb64c266
test("a const string is the title, and a loop takes only the results it emitted", (t) => {
  const workspace = initRepo(t, "gdd-test-all-bindings-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const recorded = run(workspace, ["behavior", "capture", "--statement", "the bound sample returns the correct result."]);
  assert.equal(recorded.status, 0, JSON.stringify(recorded.body));
  const id = recorded.body.behavior_id;
  const sources = [
    ["reassigned", `import test from "node:test";\nlet title = "old";\ntitle = "new";\n// verifies: ${id}\ntest(title, () => {});\n`, ["pass"]],
    ["concatenated", `import test from "node:test";\nconst title = "prefix" + " suffix";\n// verifies: ${id}\ntest(title, () => {});\n`, ["pass"]],
    ["comment", `import test from "node:test";\n// const title = "example";\nconst title = "actual";\n// verifies: ${id}\ntest(title, () => {});\n`, ["pass"]],
    ["empty-dynamic", `import test from "node:test";\nconst title = String("passed");\n// verifies: ${id}\nfor (const name of []) test(name, () => {});\n// verifies: ${id}\ntest(title, () => {});\n`, ["pass"]],
    ["repeated", `import test from "node:test";\n// verifies: ${id}\nfor (const name of ["one", "two"]) test(name, () => {});\n// verifies: ${id}\nfor (const name of ["skip"]) test(name, { skip: true }, () => {});\n`, ["pass", "pass", "skip"]],
    ["static-empty", `import test from "node:test";\n// verifies: ${id}\nfor (const name of []) test("absent", () => {});\n`, ["pass"]],
  ];
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test --test-reporter=tap {files}", "--results", "tap"]).status, 0);
  sources.forEach(([name, source, results], index) => {
    write(workspace, "src/a.test.mjs", source);
    if (index === 0) commit(workspace, "tests");
    const result = run(workspace, ["test", "all", "--now", `2026-10-07T00:00:${String(index).padStart(2, "0")}Z`]);
    assert.equal(result.status, 0, `${name} ${JSON.stringify(result.body)}`);
    assert.deepEqual(reportedTests(result.body).map((item) => item.result), results, name);
    assert.deepEqual(result.body.defects_filed, [], name);
  });
  write(workspace, "src/a.test.mjs", `import test from "node:test";\nconst title = String("first");\n// verifies: ${id}\ntest(title, () => {});\n`);
  write(workspace, "src/b.test.mjs", `import test from "node:test";\nconst title = String("second");\n// verifies: ${id}\ntest(title, () => {});\n`);
  commit(workspace, "both");
  const across = run(workspace, ["test", "all", "--now", "2026-10-07T00:01:00Z"]);
  assert.equal(across.status, 0, JSON.stringify(across.body));
  assert.deepEqual(reportedTests(across.body).map((item) => [item.path, item.result]), [
    [null, "pass"],
    [null, "pass"],
  ]);
  assert.deepEqual(across.body.defects_filed, []);
});

// verifies: B-fb64c266, B-5c6dfed9
test("TAP or JUnit that matches no accepted form fails the group as results_unreadable and files nothing", (t) => {
  const workspace = initRepo(t, "gdd-test-all-unreadable-");
  write(workspace, "src/a.test.mjs", `// verifies: B-aaaaaaaa
test("named", () => {});
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node -e \"console.log('hello')\" {files}", "--results", "tap"]).status, 0);
  const tap = run(workspace, ["test", "all"]);
  assert.equal(tap.status, 1, JSON.stringify(tap.body));
  assert.equal(tap.body.ok, true);
  assert.equal(tap.body.groups[0].completion, "unreadable");
  assert.match(tap.body.groups[0].invocations[0].reasons[0], /results_unreadable/);
  assert.deepEqual(reportedTests(tap.body), []);
  assert.deepEqual(tap.body.defects_filed, []);
  assert.deepEqual(tap.body.defects_unfiled, []);
  assert.equal(existsSync(join(workspace, ".gdd/behaviors")), false);

  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node -e \"require('node:fs').writeFileSync(process.argv[1],'hello')\" {junit} {files}", "--results", "junit"]).status, 0);
  const junit = run(workspace, ["test", "all", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(junit.status, 1, JSON.stringify(junit.body));
  assert.equal(junit.body.groups[0].completion, "unreadable");
  assert.deepEqual(reportedTests(junit.body), []);
  assert.deepEqual(junit.body.defects_filed, []);
});

// verifies: B-fb64c266
test("a JUnit failure with exit zero fails the group without inventing an absent case", (t) => {
  const workspace = initRepo(t, "gdd-test-all-junit-");
  write(workspace, "src/a.test.mjs", "import test from \"node:test\";\ntest(\"fine\", () => {});\ntest(\"absent\", () => {});\n");
  write(workspace, "write-junit.mjs", `import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2], \`<testsuites><testsuite><testcase name="fine" file="\${process.argv[3]}"><failure>no</failure></testcase></testsuite></testsuites>\`);
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node write-junit.mjs {junit} {files}", "--results", "junit"]).status, 0);
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 1, JSON.stringify(result.body));
  assert.equal(result.body.ok, true);
  assert.equal(result.body.groups[0].invocations[0].exit_code, 0);
  assert.equal(result.body.groups[0].results, "junit");
  const byTitle = Object.fromEntries(reportedTests(result.body).map((item) => [item.title, item.result]));
  assert.deepEqual(byTitle, { fine: "fail" });
  assert.deepEqual(result.body.unannotated_failures.map((item) => item.title).sort(), ["", "fine"]);
  assert.deepEqual(result.body.defects_filed, []);
});

// verifies: B-fb64c266
test("nonzero exit fails the group while reported passes retain their outcomes", (t) => {
  const workspace = initRepo(t, "gdd-test-all-overlay-");
  write(workspace, "src/a.test.mjs", "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\ntest(\"stays green\", () => { assert.equal(1, 1); });\ntest(\"goes red\", () => { assert.equal(1, 2); });\n");
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test --test-reporter=tap {files}", "--results", "tap"]).status, 0);
  const sibling = run(workspace, ["test", "all"]);
  assert.equal(sibling.status, 1, JSON.stringify(sibling.body));
  const siblingByTitle = Object.fromEntries(reportedTests(sibling.body).map((item) => [item.title, item.result]));
  assert.deepEqual(siblingByTitle, { "stays green": "pass", "goes red": "fail" });

  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test --test-reporter=tap {files}; exit 1", "--results", "tap"]).status, 0);
  write(workspace, "src/a.test.mjs", "import test from \"node:test\";\ntest(\"looks fine\", () => {});\n");
  const unexplained = run(workspace, ["test", "all", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(unexplained.status, 1, JSON.stringify(unexplained.body));
  assert.equal(unexplained.body.groups[0].invocations[0].exit_code, 1);
  assert.equal(unexplained.body.groups[0].results, "tap");
  assert.equal(reportedTests(unexplained.body)[0].result, "pass");
  assert.deepEqual(unexplained.body.defects_filed, []);
});

// verifies: B-fb64c266
test("a skipped test exits 0 and files no defect", (t) => {
  const workspace = initRepo(t, "gdd-test-all-skip-");
  write(workspace, "src/a.test.mjs", "import test from \"node:test\";\ntest(\"skipped case\", { skip: true }, () => { throw new Error(\"ran\"); });\n");
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test --test-reporter=tap {files}", "--results", "tap"]).status, 0);
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.equal(result.body.passed, true);
  assert.equal(reportedTests(result.body)[0].result, "skip");
  assert.deepEqual(result.body.defects_filed, []);
});

// verifies: B-406fadd1
test("command expansion substitutes once and preserves placeholder tokens in inserted shell arguments", () => {
  const files = ["src/a{names}{junit}{files} '$&`.test.mjs", "src/other test.mjs"];
  const titles = ["a{junit}{names}{files}'$&`+", "other"];
  const junitPath = "reports/{files}{names}{junit} '$&`.xml";
  const command = expandCommand("printf '%s\\n' {junit} {files} {names} {files} {junit} {names}", { files, titles, junitPath });
  const sh = testShell(command);
  const result = spawnSync(sh.file, sh.args, { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    junitPath, ...files, "a\\{junit\\}\\{names\\}\\{files\\}'\\$&`\\+|other",
    ...files, junitPath, "a\\{junit\\}\\{names\\}\\{files\\}'\\$&`\\+|other",
  ]);
  assert.equal(expandCommand("{files} {names} {junit} {unknown}", { files: [], titles: [] }), " '' '' {unknown}");
});

// verifies: B-406fadd1
test("command expansion passes each listed id as one quoted argument and refuses {ids} without a list", () => {
  const ids = ["tests/test_a.py::test_one[x {ids} y]", "tests/test_a.py::Case::test_two{files}'$&`"];
  const command = expandCommand("printf '%s\\n' {ids} {junit}", { files: ["tests/test_a.py"], titles: [], junitPath: "out.xml", ids });
  const sh = testShell(command);
  const result = spawnSync(sh.file, sh.args, { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [...ids, "out.xml"]);
  assert.equal(expandCommand("{files}", { files: ["a.mjs"], titles: [] }), "'a.mjs'");
  for (const missing of [undefined, null, "tests/test_a.py::test_one"]) {
    assert.throws(() => expandCommand("python -m pytest {ids}", { files: ["tests/test_a.py"], titles: [], ids: missing }),
      error => error.code === "test_selection_unavailable" && error.details.placeholder === "ids");
  }
});

// verifies: B-fb64c266
test("groups run in configuration order and whole-suite names never guess source titles", (t) => {
  const workspace = initRepo(t, "gdd-test-all-quote-");
  write(workspace, "src/a.test.mjs", "import test from \"node:test\";\ntest(\"a+b\", () => {});\n");
  write(workspace, "src/b.test.mjs", "test\n");
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src/a.test.mjs", "--command", "node -e \"require('node:fs').appendFileSync('order.txt','A')\" {files}"]).status, 0);
  assert.equal(configure(workspace, ["--pattern", "src/b.test.mjs", "--command", "node -e \"require('node:fs').appendFileSync('order.txt','B')\" {files}"]).status, 0);
  const ordered = run(workspace, ["test", "all"]);
  assert.equal(ordered.status, 0, JSON.stringify(ordered.body));
  assert.deepEqual(ordered.body.groups.map((group) => group.pattern), ["src/a.test.mjs", "src/b.test.mjs"]);
  assert.equal(readFileSync(join(workspace, "order.txt"), "utf8"), "AB");

  write(workspace, "src/a b.test.mjs", "import test from \"node:test\";\ntest(\"a+b\", () => {});\n");
  commit(workspace, "space");
  assert.equal(configure(workspace, ["--pattern", "src/a b.test.mjs", "--command", "node --test --test-name-pattern {names} {files}", "--results", "exit"]).status, 0);
  const quoted = run(workspace, ["test", "all", "--path", "src/a b.test.mjs", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(quoted.status, 0, JSON.stringify(quoted.body));
  assert.match(quoted.body.groups[0].invocations[0].command, /'src\/a b\.test\.mjs'/);
  assert.match(quoted.body.groups[0].invocations[0].command, /--test-name-pattern '\.\*'/);
  assert.deepEqual(reportedTests(quoted.body), []);
});

// verifies: B-fb64c266
test("test all records a dirty tree, writes an empty configuration, and refuses an empty --path", (t) => {
  const workspace = initRepo(t, "gdd-test-all-state-");
  write(workspace, "src/a.test.mjs", PASSING_TEST);
  commit(workspace, "tests");
  const empty = run(workspace, ["test", "all"]);
  assert.equal(empty.status, 0, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.groups, []);
  assert.deepEqual(reportedTests(empty.body), []);
  assert.deepEqual(empty.body.unconfigured, ["src/a.test.mjs"]);
  assert.equal(empty.body.log, null);
  assert.equal(empty.body.passed, true);
  assert.equal(existsSync(join(workspace, empty.body.path)), true);

  write(workspace, "src/extra.test.mjs", "import test from \"node:test\";\ntest(\"later\", () => {});\n");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test {files}"]).status, 0);
  const dirty = run(workspace, ["test", "all", "--now", "2026-10-07T00:00:01Z"]);
  assert.equal(dirty.status, 0, JSON.stringify(dirty.body));
  assert.equal(dirty.body.dirty, true);

  const blank = run(workspace, ["test", "all", "--path", ""]);
  assert.equal(blank.status, 1);
  assert.equal(blank.body.code, "invalid_value");
  const bare = run(workspace, ["test", "all", "--path"]);
  assert.equal(bare.status, 1);
  assert.equal(bare.body.code, "missing_argument");
});

// verifies: B-fb64c266
test("a dry run writes nothing and does not claim the suite passed", (t) => {
  const workspace = initRepo(t, "gdd-test-all-dry-");
  write(workspace, "src/a.test.mjs", PASSING_TEST);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node -e \"require('node:fs').writeFileSync('ran.txt','x')\" {files}"]).status, 0);
  const preview = run(workspace, ["test", "all", "--dry-run"]);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(preview.body.dry_run, true);
  assert.equal(preview.body.passed, null);
  assert.equal(preview.body.process_exit, 0);
  assert.equal(preview.body.path, null);
  assert.equal(preview.body.log, null);
  assert.equal(preview.body.groups[0].invocations[0].exit_code, null);
  assert.deepEqual(reportedTests(preview.body), []);
  assert.equal(existsSync(join(workspace, "ran.txt")), false);
  assert.equal(existsSync(join(workspace, ".gdd/test-runs")), false);
  assert.deepEqual(preview.body.defects_filed, []);
});

// verifies: B-fb64c266
test("a workspace with no commit refuses git_command_failed", (t) => {
  const workspace = initRepo(t, "gdd-test-all-nocommit-");
  const refused = run(workspace, ["test", "all"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.body.code, "git_command_failed");
});

// verifies: B-fb64c266
test("a corrupt test-paths file refuses test_paths_invalid before a run is written", (t) => {
  const workspace = initRepo(t, "gdd-test-all-paths-");
  write(workspace, ".gdd/test-paths.json", "[]");
  const refused = run(workspace, ["test", "all"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.body.code, "test_paths_invalid");
  assert.equal(existsSync(join(workspace, ".gdd/test-runs")), false);
});

// verifies: B-fb64c266, B-69856dc1
test("an uncited kind all run older than 30 days is deleted, and a cited, targeted, recent, or unreadable one is left", (t) => {
  const workspace = initRepo(t, "gdd-test-all-retain-");
  write(workspace, "src/a.test.mjs", PASSING_TEST);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test {files}"]).status, 0);
  commit(workspace, "configure");
  // A real packed record to derive old ones from: same content, another identity and date.
  const seed = run(workspace, ["test", "all"]);
  assert.equal(seed.status, 0, JSON.stringify(seed.body));
  const seedText = readFileSync(join(workspace, seed.body.path), "utf8");
  const packedLike = (id, startedAt, change = () => {}) => {
    const file = JSON.parse(seedText.replaceAll(seed.body.id, id));
    assert.equal(file.storage, "packed-1");
    file.body.kind = "all";
    file.body.started_at = startedAt;
    change(file.body);
    return file;
  };
  const planted = [
    ["RUN-20260801T000000Z-aaaaaaaa", { schema_version: "1.0", id: "RUN-20260801T000000Z-aaaaaaaa", kind: "all", started_at: "2026-08-01T00:00:00Z" }],
    ["RUN-20260906T235959Z-bbbbbbbb", { schema_version: "1.0", id: "RUN-20260906T235959Z-bbbbbbbb", kind: "all", started_at: "2026-09-06T23:59:59Z" }],
    ["RUN-20260907T000000Z-cccccccc", { schema_version: "1.0", id: "RUN-20260907T000000Z-cccccccc", kind: "all", started_at: "2026-09-07T00:00:00Z" }],
    ["RUN-20261001T000000Z-dddddddd", { schema_version: "1.0", id: "RUN-20261001T000000Z-dddddddd", kind: "all", started_at: "2026-10-01T00:00:00Z" }],
    ["RUN-20260101T000000Z-eeeeeeee", { schema_version: "1.0", id: "RUN-20260101T000000Z-eeeeeeee", kind: "all", started_at: "2026-01-01T00:00:00Z" }],
    ["RUN-20260102T000000Z-ffffffff", { schema_version: "1.0", id: "RUN-20260102T000000Z-ffffffff", kind: "targeted", started_at: "2026-01-02T00:00:00Z" }],
    ["RUN-20260103T000000Z-11111111", { schema_version: "1.0", id: "RUN-20260103T000000Z-11111111", kind: "all" }],
    // Packed records derived from a real one keep these top-level fields in their body.
    ["RUN-20260802T000000Z-22222222", packedLike("RUN-20260802T000000Z-22222222", "2026-08-02T00:00:00Z")],
    // A file the reader would refuse is unreadable to the sweep too, however old its metadata says it is.
    ["RUN-20260803T000000Z-33333333", { ...packedLike("RUN-20260803T000000Z-33333333", "2026-08-03T00:00:00Z"), storage: "packed-99" }],
    ["RUN-20260804T000000Z-44444444", { ...packedLike("RUN-20260804T000000Z-44444444", "2026-08-04T00:00:00Z"), extra: 1 }],
    ["RUN-20260805T000000Z-55555555", packedLike("RUN-20260805T000000Z-55555555", "2026-08-05T00:00:00Z", body => { body.schema_version = "99.0"; })],
  ];
  for (const [id, value] of planted) write(workspace, `.gdd/test-runs/${id}.json`, JSON.stringify(value));
  write(workspace, ".gdd/test-runs/garbage.json", "not json");
  write(workspace, ".gdd/test-runs/note.txt", "leave me");
  mkdirSync(join(workspace, ".gdd/test-runs/weird.json"));
  write(workspace, ".gdd/releases/REL-2026-08-keep.json", "{\"keeps\":\"RUN-20260101T000000Z-eeeeeeee\"}\n");
  commit(workspace, "planted");
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.deepEqual(result.body.purged, ["RUN-20260801T000000Z-aaaaaaaa", "RUN-20260802T000000Z-22222222", "RUN-20260906T235959Z-bbbbbbbb"]);
  const root = join(workspace, ".gdd/test-runs");
  for (const id of result.body.purged) assert.equal(existsSync(join(root, `${id}.json`)), false);
  for (const id of ["RUN-20260907T000000Z-cccccccc", "RUN-20261001T000000Z-dddddddd", "RUN-20260101T000000Z-eeeeeeee", "RUN-20260102T000000Z-ffffffff", "RUN-20260103T000000Z-11111111", "RUN-20260803T000000Z-33333333", "RUN-20260804T000000Z-44444444", "RUN-20260805T000000Z-55555555", seed.body.id]) {
    assert.equal(existsSync(join(root, `${id}.json`)), true, id);
  }
  assert.equal(readFileSync(join(root, "garbage.json"), "utf8"), "not json");
  assert.equal(readFileSync(join(root, "note.txt"), "utf8"), "leave me");
  assert.equal(statSync(join(root, "weird.json")).isDirectory(), true);
  assert.equal(existsSync(join(root, `${result.body.id}.json`)), true);
});

// verifies: B-fb64c266
test("an unreadable release refuses unreadable_state and leaves the old run in place", (t) => {
  const workspace = initRepo(t, "gdd-test-all-release-");
  write(workspace, "src/a.test.mjs", PASSING_TEST);
  commit(workspace, "tests");
  const old = "RUN-20260101T000000Z-aaaaaaaa";
  write(workspace, `.gdd/test-runs/${old}.json`, JSON.stringify({ id: old, kind: "all", started_at: "2026-01-01T00:00:00Z" }));
  mkdirSync(join(workspace, ".gdd/releases/REL-2026-08-bad.json"), { recursive: true });
  const refused = run(workspace, ["test", "all"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.body.code, "unreadable_state");
  assert.match(refused.body.message, /REL-2026-08-bad\.json/);
  assert.equal(existsSync(join(workspace, `.gdd/test-runs/${old}.json`)), true);
  assert.equal(readdirSync(join(workspace, ".gdd/test-runs")).includes(`${old}.json`), true);
  assert.equal(readdirSync(join(workspace, ".gdd/test-runs")).filter((name) => name.endsWith(".json")).length, 1);
});

// verifies: B-fb64c266
test("the same timestamp twice writes a second run with the -2 suffix", (t) => {
  const workspace = initRepo(t, "gdd-test-all-collide-");
  write(workspace, "src/a.test.mjs", PASSING_TEST);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node --test {files}"]).status, 0);
  const first = run(workspace, ["test", "all"]);
  assert.equal(first.status, 0, JSON.stringify(first.body));
  const second = run(workspace, ["test", "all"]);
  assert.equal(second.status, 0, JSON.stringify(second.body));
  assert.equal(second.body.id, `${first.body.id}-2`);
  assert.equal(existsSync(join(workspace, second.body.path)), true);
});

// verifies: B-fb64c266, B-b7618055
test("gdd test all snapshots inputs on clean checkouts (with bookkeeping exemptions), skips snapshots when dirty, and nulls mutated inputs", (t) => {
  const workspace = initRepo(t, "gdd-test-all-snapshot-");
  assert.equal(run(workspace, ["init"]).status, 0);
  write(workspace, "src/app.mjs", "export const ok = true;\n");
  write(workspace, "src/a.test.mjs", "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ok } from './app.mjs';\n// verifies: none\ntest('passes', () => { assert.equal(ok, true); });\n");
  assert.equal(configure(workspace, ["--pattern", "src/**", "--command", nodeReporterCommand, "--results", "node"]).status, 0);
  commit(workspace, "baseline");

  // Clean untracked .gdd/session-todo.md is ignored per B-b7618055 bookkeeping exemptions.
  write(workspace, ".gdd/session-todo.md", "# Session Todo\n- Item\n");
  const clean = run(workspace, ["test", "all"], {}, undefined, "2026-11-28T10:00:00Z");
  assert.equal(clean.status, 0, JSON.stringify(clean.body));
  assert.equal(clean.body.dirty, false);
  const cleanRec = readRun(workspace, clean.body);
  assert.ok(cleanRec.inputs && cleanRec.inputs.files["src/app.mjs"], "clean test all persists input snapshot");
  assert.equal(cleanRec.inputs.files[".gdd/session-todo.md"], undefined, "bookkeeping todo is excluded from inputs");
  assert.equal(existsSync(sharedTestRunPath(workspace, clean.body.id)), true, "clean test all mirrors to shared dir");

  // --path filtered test all is not narrowable and omits inputs.
  const filtered = run(workspace, ["test", "all", "--path", "src"], {}, undefined, "2026-11-28T10:01:00Z");
  assert.equal(filtered.status, 0, JSON.stringify(filtered.body));
  const filteredRec = readRun(workspace, filtered.body);
  assert.equal(Object.hasOwn(filteredRec, "inputs"), false);

  // Mid-run mutation sets inputs: null and records unstable_inputs diagnostics.
  write(workspace, "src/mutator.test.mjs", "import test from 'node:test';\nimport { writeFileSync } from 'node:fs';\n// verifies: none\ntest('mutates', () => { writeFileSync('generated.txt', 'changed'); });\n");
  commit(workspace, "add mutator");
  const mutated = run(workspace, ["test", "all"], {}, undefined, "2026-11-28T10:02:00Z");
  assert.equal(mutated.status, 0, JSON.stringify(mutated.body));
  const mutatedRec = readRun(workspace, mutated.body);
  assert.equal(mutatedRec.inputs, null);
  assert.deepEqual(mutated.body.unstable_inputs, { total: 1, paths: ["generated.txt"] });
  assert.match(readFileSync(join(workspace, mutated.body.log), "utf8"), /# inputs changed while the run executed \(1\)/);
  rmSync(join(workspace, "generated.txt"), { force: true });

  // Dirty checkout skips snapshotting and persists inputs: null without mirroring to shared dir.
  write(workspace, "dirty-untracked.txt", "dirty\n");
  const dirtyRun = run(workspace, ["test", "all"], {}, undefined, "2026-11-28T10:03:00Z");
  assert.equal(dirtyRun.status, 0, JSON.stringify(dirtyRun.body));
  assert.equal(dirtyRun.body.dirty, true);
  const dirtyRec = readRun(workspace, dirtyRun.body);
  assert.equal(dirtyRec.inputs, null);
  assert.equal(existsSync(sharedTestRunPath(workspace, dirtyRun.body.id)), false, "dirty run is never mirrored to shared dir");
});

// verifies: B-fb64c266, B-a5f20cf6, B-7cd683c7, B-b16a6272, B-4a48f0b2, B-bc95f54c
test("gdd test all --rerun-failed narrows isolated failures, retains unchanged passes, falls back to shared storage, and enforces corrupt/dirty/env gates", (t) => {
  const workspace = initRepo(t, "gdd-test-all-rerun-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const flakeMarker = join(tmpdir(), `gdd-test-all-flake-${Math.random().toString(36).slice(2)}`);
  const passMarker = join(tmpdir(), `gdd-test-all-pass-${Math.random().toString(36).slice(2)}`);
  t.after(() => { rmSync(flakeMarker, { force: true }); rmSync(passMarker, { force: true }); });

  write(workspace, "src/good.test.mjs", `import test from 'node:test';\nimport { appendFileSync } from 'node:fs';\n// verifies: none -- unaffected good fixture test\ntest('good', () => { appendFileSync(${JSON.stringify(passMarker)}, 'ran\\n'); });\n`);
  write(workspace, "src/flake.test.mjs", `import test from 'node:test';\nimport { existsSync, appendFileSync } from 'node:fs';\n// verifies: none -- unaffected stable fixture test\ntest('stable', () => { appendFileSync(${JSON.stringify(passMarker)}, 'stable\\n'); });\n// verifies: none -- transient flake fixture test\ntest('flaky', () => { if (!existsSync(${JSON.stringify(flakeMarker)})) throw Error('transient flake'); });\n`);
  const reporter = process.platform === "win32"
    ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href
    : expandCommand("{files}", { files: [join(processRoot, "lib/node-test-reporter.mjs")], titles: [] });
  const cmd = `node --test --test-reporter=${process.platform === "win32" ? `'${reporter}'` : reporter} --test-name-pattern={names} {files}`;
  assert.equal(configure(workspace, ["--pattern", "src/**", "--command", cmd, "--results", "node"]).status, 0);
  commit(workspace, "suite");

  // --rerun-failed + --path refuses invalid_value.
  const withPath = run(workspace, ["test", "all", "--path", "src", "--rerun-failed"], {}, undefined, "2026-11-28T11:00:00Z");
  assert.equal(withPath.status, 1);
  assert.equal(withPath.body.code, "invalid_value");

  // No previous kind: "all" run refuses test_rerun_stale (no_previous_run, run_id: null).
  const noPrev = run(workspace, ["test", "all", "--rerun-failed"], {}, undefined, "2026-11-28T11:00:05Z");
  assert.equal(noPrev.status, 1);
  assert.equal(noPrev.body.code, "test_rerun_stale");
  assert.equal(noPrev.body.details.reason, "no_previous_run");
  assert.equal(noPrev.body.details.run_id, null);

  // Full run fails on the flaky test.
  const run1 = run(workspace, ["test", "all"], {}, undefined, "2026-11-28T11:01:00Z");
  assert.equal(run1.status, 1);
  assert.equal(run1.body.passed, false);
  const countBefore = readFileSync(passMarker, "utf8").trim().split("\n").length;
  assert.equal(countBefore, 2);

  // Dirty checkout refuses full_run_unreadable before scanning or executing.
  write(workspace, "uncommitted.txt", "dirty\n");
  const dirtyRefused = run(workspace, ["test", "all", "--rerun-failed"], {}, undefined, "2026-11-28T11:02:00Z");
  assert.equal(dirtyRefused.status, 1);
  assert.equal(dirtyRefused.body.code, "full_run_unreadable");
  rmSync(join(workspace, "uncommitted.txt"), { force: true });

  // Newer corrupt RUN-*.json refuses full_run_unreadable; older corrupt RUN-*.json is ignored.
  write(workspace, ".gdd/test-runs/RUN-20261128T105900Z-aaaaaaaa.json", "{older corrupt");
  const dryPreview = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:02:10Z");
  assert.equal(dryPreview.status, 0, JSON.stringify(dryPreview.body));
  assert.equal(dryPreview.body.narrowed_preview.parent_run, run1.body.id);
  assert.equal(dryPreview.body.narrowed_preview.groups[0].rerun_invocations[0].node_selected.length, 1);
  assert.deepEqual(dryPreview.body.narrowed_preview.groups[0].rerun_invocations[0].node_selected[0], {
    file: "src/flake.test.mjs",
    mode: "names",
    names: ["flaky"],
  });

  write(workspace, ".gdd/test-runs/RUN-20261128T110205Z-bbbbbbbb.json", "{newer corrupt");
  const corruptRefused = run(workspace, ["test", "all", "--rerun-failed"], {}, undefined, "2026-11-28T11:02:15Z");
  assert.equal(corruptRefused.status, 1);
  assert.equal(corruptRefused.body.code, "full_run_unreadable");
  rmSync(join(workspace, ".gdd/test-runs/RUN-20261128T110205Z-bbbbbbbb.json"), { force: true });

  // Same-second corrupt RUN-*.json sorting after newestAll also refuses full_run_unreadable.
  write(workspace, ".gdd/test-runs/RUN-20261128T110100Z-00000000.json", "{same-second corrupt");
  const sameSecondCorrupt = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:02:18Z");
  assert.equal(sameSecondCorrupt.status, 1);
  assert.equal(sameSecondCorrupt.body.code, "full_run_unreadable");
  rmSync(join(workspace, ".gdd/test-runs/RUN-20261128T110100Z-00000000.json"), { force: true });

  // Environment change (non-ANTIGRAVITY) refuses test_rerun_stale; ANTIGRAVITY_* is ignored.
  const envFail = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], { GDD_EXTRA_NON_VOLATILE: "changed" }, undefined, "2026-11-28T11:02:20Z");
  assert.equal(envFail.status, 1);
  assert.equal(envFail.body.code, "test_rerun_stale");
  assert.equal(envFail.body.details.reason, "environment_changed");

  const envOk = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], { ANTIGRAVITY_SESSION_TOKEN: "volatile-123" }, undefined, "2026-11-28T11:02:25Z");
  assert.equal(envOk.status, 0, JSON.stringify(envOk.body));

  // Clear the flake and remove local RUN-1 copy so shared fallback in <git-common-dir> is exercised.
  const run1Path = join(workspace, run1.body.path);
  const run1Shared = sharedTestRunPath(workspace, run1.body.id);
  const run1Rec = readRun(workspace, run1.body);
  const run1Orig = readFileSync(run1Path, "utf8");
  writeFileSync(flakeMarker, "pass now\n");
  rmSync(run1Path, { force: true });
  const run2 = run(workspace, ["test", "all", "--rerun-failed"], { ANTIGRAVITY_TRACE: "1" }, undefined, "2026-11-28T11:03:00Z");
  assert.equal(run2.status, 0, JSON.stringify(run2.body));
  assert.equal(run2.body.passed, true);
  assert.equal(readFileSync(passMarker, "utf8").trim().split("\n").length, countBefore, "passing tests did not re-execute");
  const run2Rec = readRun(workspace, run2.body);
  assert.equal(run2Rec.groups[0].invocations[0].rerun_of.run_id, run1.body.id);
  assert.equal(run2Rec.groups[0].invocations[0].narrowing_basis, "unchanged-inputs");
  assert.equal(run2Rec.selected_tests, 3);
  assert.equal(run2Rec.total_tests, 3);
  assert.ok(run2Rec.inputs && run2Rec.inputs.files["src/good.test.mjs"]);

  // Subsequent --rerun-failed on an already passing parent retains zero-execution pass.
  const dryRetain = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:04:00Z");
  assert.equal(dryRetain.status, 0, JSON.stringify(dryRetain.body));
  assert.equal(dryRetain.body.narrowed_preview.groups[0].reused_invocations.length, 1);
  assert.equal(dryRetain.body.narrowed_preview.groups[0].rerun_invocations.length, 0);

  const run3 = run(workspace, ["test", "all", "--rerun-failed"], {}, undefined, "2026-11-28T11:05:00Z");
  assert.equal(run3.status, 0, JSON.stringify(run3.body));
  assert.equal(run3.body.passed, true);
  assert.equal(readFileSync(passMarker, "utf8").trim().split("\n").length, countBefore, "retained pass executed zero tests");
  const run3Rec = readRun(workspace, run3.body);
  assert.equal(run3Rec.groups[0].invocations[0].reused_from.run_id, run2.body.id);

  // Tampered reused_from ancestor inputs (environment or files) refuse full_run_unreadable.
  const run2Path = join(workspace, run2.body.path);
  const run2Shared = sharedTestRunPath(workspace, run2.body.id);
  const run2Orig = readFileSync(run2Path, "utf8");
  const writeBothRun2 = (rec) => {
    const text = JSON.stringify(rec);
    writeFileSync(run2Path, text);
    if (run2Shared) writeFileSync(run2Shared, text);
  };
  writeBothRun2({ ...run2Rec, inputs: { ...run2Rec.inputs, environment: "tampered-env-digest" } });
  const badAncEnv = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:05:10Z");
  assert.equal(badAncEnv.status, 1);
  assert.equal(badAncEnv.body.code, "full_run_unreadable");

  writeBothRun2({ ...run2Rec, inputs: { ...run2Rec.inputs, files: { ...run2Rec.inputs.files, "src/good.test.mjs": "tampered" } } });
  const badAncFile = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:05:20Z");
  assert.equal(badAncFile.status, 1);
  assert.equal(badAncFile.body.code, "full_run_unreadable");

  // Tampered non-test ancestor input on closed-local-imports Node rerun_of refuses full_run_unreadable.
  const writeBothRun1 = (rec) => {
    const text = JSON.stringify(rec);
    writeFileSync(run1Path, text);
    if (run1Shared) writeFileSync(run1Shared, text);
  };
  writeBothRun1({ ...run1Rec, inputs: { ...run1Rec.inputs, files: { ...run1Rec.inputs.files, "non-test-tampered.txt": "0".repeat(64) } } });
  writeBothRun2({
    ...run2Rec,
    groups: [{
      ...run2Rec.groups[0],
      invocations: [{ ...run2Rec.groups[0].invocations[0], narrowing_basis: "closed-local-imports" }],
    }],
  });
  const run3Path = join(workspace, run3.body.path);
  const run3Shared = sharedTestRunPath(workspace, run3.body.id);
  const run3Orig = readFileSync(run3Path, "utf8");
  const badClosedLocal = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:05:25Z");
  assert.equal(badClosedLocal.status, 1);
  assert.equal(badClosedLocal.body.code, "full_run_unreadable");

  // Tampered non-test ancestor input on reused_from sibling of an isolated Node retry refuses full_run_unreadable.
  writeFileSync(run1Path, run1Orig);
  if (run1Shared) writeFileSync(run1Shared, run1Orig);
  writeBothRun2({
    ...run2Rec,
    inputs: { ...run2Rec.inputs, files: { ...run2Rec.inputs.files, "non-test-tampered.txt": "0".repeat(64) } },
  });
  const basePassRun3 = run3Rec.groups[0].invocations[0];
  const nodeRetryChild = {
    ...run2Rec.groups[0].invocations[0],
    invocation_id: `${run3Rec.id}:inv-2`,
    narrowing_basis: "test-file-only",
    node_selected: [{ file: "src/flake.test.mjs", mode: "file" }],
    instances: run2Rec.groups[0].invocations[0].instances.map((inst, idx) => ({ ...inst, instance_id: `${run3Rec.id}:inv-2:${idx + 1}` })),
  };
  const writeBothRun3 = (rec) => {
    const text = JSON.stringify(rec);
    writeFileSync(run3Path, text);
    if (run3Shared) writeFileSync(run3Shared, text);
  };
  writeBothRun3({
    ...run3Rec,
    groups: [
      { ...run3Rec.groups[0], invocations: [{ ...basePassRun3, scope_fingerprint: run3Rec.groups[0].invocations[0].scope_fingerprint }] },
      { ...run2Rec.groups[0], invocations: [nodeRetryChild] },
    ],
    selected_tests: basePassRun3.runtime_counts.outcomes.pass + nodeRetryChild.runtime_counts.outcomes.pass,
    total_tests: basePassRun3.runtime_counts.outcomes.pass + nodeRetryChild.runtime_counts.outcomes.pass,
  });
  const badSiblingNonTest = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:05:30Z");
  assert.equal(badSiblingNonTest.status, 1);
  assert.equal(badSiblingNonTest.body.code, "full_run_unreadable");

  // Tampered non-test ancestor input on Vitest rerun_of (group.results === "vitest") refuses full_run_unreadable.
  const vitestAncId = `RUN-20261128T110540Z-${headCommit(workspace).slice(0, 8)}`;
  const vitestChildId = `RUN-20261128T110541Z-${headCommit(workspace).slice(0, 8)}`;
  const vLeafBase = { cwd: workspace, cli: "vitest", args: ["run"] };
  const leafId = fingerprint(vLeafBase);
  const vitestObs = (complete, tests) => ({
    plan: [{ id: leafId, ...vLeafBase }],
    file_inventory_complete: true,
    full_files: [{ leaf: leafId, file: "src/good.test.mjs", project: "default" }],
    complete,
    tests,
  });
  const vTestIdentity = { leaf: leafId, file: "src/good.test.mjs", project: "default", name: "good" };
  const vTestId = fingerprint(vTestIdentity);
  const vTest = (outcome) => ({ id: vTestId, ...vTestIdentity, outcome, isolated: true });
  const vAncObs = vitestObs(true, [vTest("fail")]);
  const vAncPt = nativeRuntimeReport(vAncObs).points[0];
  const vChildObs = vitestObs(true, [vTest("pass")]);
  const vChildPt = nativeRuntimeReport(vChildObs, { retried: true }).points[0];
  const mkVInst = (invId, pt) => ({
    instance_id: `${invId}:1`,
    ordinal: 1,
    title: pt.title,
    outcome: pt.outcome,
    kind: "test",
    parent_id: null,
    context: pt.context,
    native_id: pt.result_id,
    diagnostic: null,
    location: pt.location,
    binding: { status: "unavailable", reason: "runner reported a result without a source registration", candidates: [], source: null },
  });
  const vAnc = {
    schema_version: "2.0",
    id: vitestAncId,
    kind: "all",
    commit: headCommit(workspace),
    dirty: false,
    started_at: "2026-11-28T11:05:40.000Z",
    duration_ms: 10,
    unconfigured: [],
    static_annotation_coverage: { declarations: 0, annotated: 0, unannotated: 0, explicit_none: 0, diagnostics: [] },
    inputs: { ...run1Rec.inputs, files: { ...run1Rec.inputs.files, "non-test-tampered.txt": "0".repeat(64) } },
    selected_tests: 1,
    total_tests: 1,
    total_from_run: null,
    groups: [{
      pattern: "src/**",
      command: "npm test",
      results: "vitest",
      completion: "complete",
      verdict: "fail",
      invocations: [{
        invocation_id: `${vitestAncId}:inv-1`,
        files: ["src/good.test.mjs"],
        command: "npm test",
        scope_fingerprint: basePassRun3.scope_fingerprint,
        exit_code: 1,
        signal: null,
        completion: "complete",
        report_validity: "valid",
        reasons: [],
        verdict: "fail",
        instances: [mkVInst(`${vitestAncId}:inv-1`, vAncPt)],
        runtime_counts: { leaves: 1, containers: 0, outcomes: { pass: 0, fail: 1, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 1, ambiguous: 0, invalid: 0 } },
        native_observation: vAncObs,
      }],
    }],
  };
  const vChild = {
    ...vAnc,
    id: vitestChildId,
    started_at: "2026-11-28T11:05:41.000Z",
    inputs: run2Rec.inputs,
    groups: [{
      ...vAnc.groups[0],
      verdict: "pass",
      invocations: [{
        ...vAnc.groups[0].invocations[0],
        invocation_id: `${vitestChildId}:inv-1`,
        exit_code: 0,
        verdict: "pass",
        instances: [mkVInst(`${vitestChildId}:inv-1`, vChildPt)],
        runtime_counts: { leaves: 1, containers: 0, outcomes: { pass: 1, fail: 0, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 1, ambiguous: 0, invalid: 0 } },
        rerun_of: { run_id: vitestAncId, invocation_id: `${vitestAncId}:inv-1` },
        native_selected: [vTestId],
        native_fresh: vChildObs,
        native_observation: vChildObs,
      }],
    }],
  };
  for (const [rid, rec] of [[vitestAncId, vAnc], [vitestChildId, vChild]]) {
    writeFileSync(join(workspace, `.gdd/test-runs/${rid}.json`), JSON.stringify(rec));
    const sp = sharedTestRunPath(workspace, rid);
    if (sp) writeFileSync(sp, JSON.stringify(rec));
  }
  const badVitestNonTest = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:05:45Z");
  assert.equal(badVitestNonTest.status, 1);
  assert.equal(badVitestNonTest.body.code, "full_run_unreadable");
  rmSync(join(workspace, `.gdd/test-runs/${vitestAncId}.json`), { force: true });
  rmSync(join(workspace, `.gdd/test-runs/${vitestChildId}.json`), { force: true });
  if (sharedTestRunPath(workspace, vitestAncId)) rmSync(sharedTestRunPath(workspace, vitestAncId), { force: true });
  if (sharedTestRunPath(workspace, vitestChildId)) rmSync(sharedTestRunPath(workspace, vitestChildId), { force: true });

  writeFileSync(run2Path, run2Orig);
  if (run2Shared) writeFileSync(run2Shared, run2Orig);
  writeFileSync(run3Path, run3Orig);
  if (run3Shared) writeFileSync(run3Shared, run3Orig);

  // Multi-invocation diamond-to-cycle ancestor chain (A -> B, A -> C, B <-> C) refuses full_run_unreadable.
  const head = headCommit(workspace);
  const head8 = head.slice(0, 8);
  const basePass = run3Rec.groups[0].invocations[0];
  const makeCycleInv = (id, refRun, refInv, extraFiles) => ({
    ...basePass,
    invocation_id: id,
    files: extraFiles,
    instances: basePass.instances.map((inst, idx) => ({ ...inst, instance_id: `${id}:${idx + 1}` })),
    reused_from: { run_id: refRun, invocation_id: refInv },
  });
  const idB = `RUN-20261128T110601Z-${head8}`;
  const idC = `RUN-20261128T110602Z-${head8}`;
  const idATop = `RUN-20261128T110603Z-${head8}`;
  const mkCycleRec = (id, invs) => ({
    ...run3Rec,
    id,
    groups: [{ ...run3Rec.groups[0], invocations: invs }],
    selected_tests: invs.reduce((sum, inv) => sum + inv.runtime_counts.outcomes.pass, 0),
    total_tests: invs.reduce((sum, inv) => sum + inv.runtime_counts.outcomes.pass, 0),
  });
  const recB = mkCycleRec(idB, [makeCycleInv(`${idB}:inv-1`, idC, `${idC}:inv-1`, basePass.files)]);
  const recC = mkCycleRec(idC, [makeCycleInv(`${idC}:inv-1`, idB, `${idB}:inv-1`, basePass.files)]);
  const recA = mkCycleRec(idATop, [
    makeCycleInv(`${idATop}:inv-1`, idB, `${idB}:inv-1`, basePass.files),
    makeCycleInv(`${idATop}:inv-2`, idC, `${idC}:inv-1`, basePass.files),
  ]);
  for (const [rid, rec] of [[idB, recB], [idC, recC], [idATop, recA]]) {
    writeFileSync(join(workspace, `.gdd/test-runs/${rid}.json`), JSON.stringify(rec));
    const sp = sharedTestRunPath(workspace, rid);
    if (sp) writeFileSync(sp, JSON.stringify(rec));
  }
  const cycleRefused = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-28T11:06:10Z");
  assert.equal(cycleRefused.status, 1);
  assert.equal(cycleRefused.body.code, "full_run_unreadable");
  assert.match(cycleRefused.body.message, /cyclic parent chain/);
});

// verifies: B-c8117655, B-a3669d30, B-e66944f0, B-bddad7c3
test("testJobs and injectNodeTestConcurrency enforce Win32 cap, explicit GDD_TEST_JOBS overrides, and dry-run/rerun parity without drifting scope_fingerprint", (t) => {
  const posixAdapter = createPlatformAdapter("linux");
  const winAdapter = createPlatformAdapter("win32");
  const hostCpus = availableParallelism();

  assert.equal(testJobs(undefined, { adapter: posixAdapter }), Math.max(1, hostCpus - 1));
  assert.equal(testJobs("", { adapter: posixAdapter }), Math.max(1, hostCpus - 1));
  assert.equal(testJobs(undefined, { adapter: winAdapter }), Math.max(1, Math.min(8, hostCpus - 1)));
  assert.equal(testJobs("", { adapter: winAdapter }), Math.max(1, Math.min(8, hostCpus - 1)));
  assert.equal(testJobs("5", { adapter: winAdapter }), 5);

  for (const bad of ["0", "08", "-1", "1.5", "abc", "99999999999999999"]) {
    assert.throws(() => testJobs(bad, { adapter: posixAdapter }), (err) => err?.code === "invalid_value");
    assert.throws(() => testJobs(bad, { adapter: winAdapter }), (err) => err?.code === "invalid_value");
  }

  const nodeEntry = { pattern: "test/**/*.test.mjs", command: "node --test --test-reporter=./rep.mjs {files}", results: "node" };
  const nodeWithConcurrency = { pattern: "test/**/*.test.mjs", command: "node --test --test-concurrency=4 --test-reporter=./rep.mjs {files}", results: "node" };
  const tapEntry = { pattern: "test/**/*.test.mjs", command: "node --test --test-reporter=tap {files}", results: "tap" };
  const nativeEntry = { pattern: "test/**/*.test.mjs", command: "npm test", results: "node", native_suite: true };

  // Unset GDD_TEST_JOBS: POSIX untouched, Win32 injects default cap, explicit template flag preserved on both
  const winCap = winAdapter.defaultTestConcurrency();
  assert.equal(
    injectNodeTestConcurrency("node --test --test-reporter=./rep.mjs 'test/a.test.mjs'", { entry: nodeEntry, adapter: posixAdapter, testJobs: undefined }),
    "node --test --test-reporter=./rep.mjs 'test/a.test.mjs'",
  );
  assert.equal(
    injectNodeTestConcurrency("node --test --test-reporter=./rep.mjs 'test/a.test.mjs'", { entry: nodeEntry, adapter: winAdapter, testJobs: undefined }),
    `node --test --test-concurrency=${winCap} --test-reporter=./rep.mjs 'test/a.test.mjs'`,
  );
  assert.equal(
    injectNodeTestConcurrency("node.exe --test --test-reporter=./rep.mjs 'test/a.test.mjs'", { entry: nodeEntry, adapter: winAdapter, testJobs: "" }),
    `node.exe --test --test-concurrency=${winCap} --test-reporter=./rep.mjs 'test/a.test.mjs'`,
  );
  assert.equal(
    injectNodeTestConcurrency("node --test --test-concurrency=4 --test-reporter=./rep.mjs 'test/a.test.mjs'", { entry: nodeWithConcurrency, adapter: winAdapter, testJobs: undefined }),
    "node --test --test-concurrency=4 --test-reporter=./rep.mjs 'test/a.test.mjs'",
  );

  // Explicit GDD_TEST_JOBS: injects or replaces right after --test on both POSIX and Win32
  assert.equal(
    injectNodeTestConcurrency("node --test --test-reporter=./rep.mjs 'test/a.test.mjs'", { entry: nodeEntry, adapter: posixAdapter, testJobs: "3" }),
    "node --test --test-concurrency=3 --test-reporter=./rep.mjs 'test/a.test.mjs'",
  );
  assert.equal(
    injectNodeTestConcurrency("node --test --test-reporter=./rep.mjs --test-concurrency=4 'test/a.test.mjs'", { entry: nodeWithConcurrency, adapter: winAdapter, testJobs: "2" }),
    "node --test --test-concurrency=2 --test-reporter=./rep.mjs 'test/a.test.mjs'",
  );
  // Non-node results, native suites, non-direct commands, and malformed --test-concurrency flags remain untouched
  assert.equal(
    injectNodeTestConcurrency("node --test --test-reporter=tap 'test/a.test.mjs'", { entry: tapEntry, adapter: winAdapter, testJobs: "3" }),
    "node --test --test-reporter=tap 'test/a.test.mjs'",
  );
  assert.equal(
    injectNodeTestConcurrency("npm test", { entry: nativeEntry, adapter: winAdapter, testJobs: "3" }),
    "npm test",
  );
  for (const badFlag of [
    "--test-concurrency=0",
    "--test-concurrency=08",
    "--test-concurrency=-1",
    "--test-concurrency=abc",
    "--test-concurrency=",
    "--test-concurrency",
  ]) {
    const cmd = `node --test ${badFlag} --test-reporter=./rep.mjs 'test/a.test.mjs'`;
    assert.equal(
      injectNodeTestConcurrency(cmd, { entry: { pattern: "test/**/*.test.mjs", command: `node --test ${badFlag} --test-reporter=./rep.mjs {files}`, results: "node" }, adapter: winAdapter, testJobs: "2" }),
      cmd,
    );
  }

  // End-to-end runAllTests --dry-run, test all, and test all --rerun-failed with GDD_TEST_JOBS
  const workspace = initRepo(t, "gdd-test-concurrency-");
  write(workspace, "test/a.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency fail test\ntest('alpha', () => { throw new Error('boom'); });\n");
  write(workspace, "test/b.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency pass test\ntest('beta', () => {});\n");
  assert.equal(configure(workspace, ["--pattern", "test/**/*.test.mjs", "--command", nodeReporterCommand.replace(" {files}", " --test-name-pattern={names} {files}"), "--results", "node"]).status, 0);
  commit(workspace, "fixture");

  const winDry = runAllTests(workspace, processRoot, { dryRun: true, now: "2026-11-29T00:00:00Z", platform: "win32" });
  assert.match(winDry.record.groups[0].invocations[0].command, new RegExp(`--test --test-concurrency=${winCap} `));

  const dryExplicit = run(workspace, ["test", "all", "--dry-run"], { GDD_TEST_JOBS: "2" }, undefined, "2026-11-29T00:00:01Z");
  assert.equal(dryExplicit.status, 0, JSON.stringify(dryExplicit.body));
  assert.match(dryExplicit.body.groups[0].invocations[0].command, /--test --test-concurrency=2 /);

  const failed = run(workspace, ["test", "all"], { GDD_TEST_JOBS: "2" }, undefined, "2026-11-29T00:00:02Z");
  assert.equal(failed.status, 1);
  const failedRec = readRun(workspace, failed.body);
  assert.match(failedRec.groups[0].invocations[0].command, /--test --test-concurrency=2 /);
  const expectedScopeFp = fingerprint({ pattern: "test/**/*.test.mjs", command: readTests(workspace).entries[0].command, results: "node", files: ["test/a.test.mjs", "test/b.test.mjs"], names: ".*" });
  assert.equal(failedRec.groups[0].invocations[0].scope_fingerprint, expectedScopeFp);

  write(workspace, "test/a.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency fixed test\ntest('alpha', () => {});\n");
  commit(workspace, "fix a");

  const dryRerun = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], { GDD_TEST_JOBS: "2" }, undefined, "2026-11-29T00:00:03Z");
  assert.equal(dryRerun.status, 0, JSON.stringify(dryRerun.body));
  assert.match(dryRerun.body.groups[0].invocations[0].command, /--test --test-concurrency=2 /);

  const rerun = run(workspace, ["test", "all", "--rerun-failed"], { GDD_TEST_JOBS: "2" }, undefined, "2026-11-29T00:00:04Z");
  assert.equal(rerun.status, 0, JSON.stringify(rerun.body));
  assert.equal(rerun.body.passed, true);
  const rerunRec = readRun(workspace, rerun.body);
  assert.equal(rerunRec.groups[0].invocations[0].scope_fingerprint, expectedScopeFp);
  assert.match(rerunRec.groups[0].invocations[0].command, /--test --test-concurrency=2 /);
  const logText = readFileSync(join(workspace, rerun.body.log), "utf8");
  assert.match(logText, /--test --test-concurrency=2 /);

  // Adapter is forwarded from runAllTests -> prepareNodeSuiteRerun -> nodeTestRerunPlan -> injectNodeTestConcurrency
  write(workspace, "test/a.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency fail for win32 rerun\ntest('alpha', () => { throw new Error('boom-win'); });\n");
  commit(workspace, "fail a for win32 rerun");
  const prevEnvJobs = process.env.GDD_TEST_JOBS;
  const prevWorkerId = process.env.NODE_TEST_WORKER_ID;
  delete process.env.GDD_TEST_JOBS;
  delete process.env.NODE_TEST_WORKER_ID;
  try {
    const winParent = runAllTests(workspace, processRoot, { narrowable: true, now: "2026-11-29T00:00:04Z" });
    assert.equal(winParent.passed, false);
    write(workspace, "test/a.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency fixed for win32 rerun\ntest('alpha', () => {});\n");
    commit(workspace, "fix a for win32 rerun");
    const winDryRerun = runAllTests(workspace, processRoot, {
      rerunFailed: true,
      narrowable: true,
      dryRun: true,
      previous: winParent.record,
      platform: "win32",
      now: "2026-11-29T00:00:05Z",
    });
    assert.match(winDryRerun.record.groups[0].invocations[0].command, new RegExp(`--test --test-concurrency=${winCap} `));
  } finally {
    if (prevEnvJobs !== undefined) process.env.GDD_TEST_JOBS = prevEnvJobs;
    if (prevWorkerId !== undefined) process.env.NODE_TEST_WORKER_ID = prevWorkerId;
  }

  // Valid --test-concurrency=4 is admitted by nodeTestRerunPlan across test all --rerun-failed --dry-run
  write(workspace, "test/a.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency fail again\ntest('alpha', () => { throw new Error('boom2'); });\n");
  assert.equal(configure(workspace, ["--pattern", "test/**/*.test.mjs", "--command", nodeReporterCommand.replace(" {files}", " --test-concurrency=4 --test-name-pattern={names} {files}"), "--results", "node"]).status, 0);
  commit(workspace, "configured concurrency=4");
  const failed4 = run(workspace, ["test", "all"], {}, undefined, "2026-11-29T00:00:05Z");
  assert.equal(failed4.status, 1);
  write(workspace, "test/a.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency fixed 2\ntest('alpha', () => {});\n");
  commit(workspace, "fix a again");
  const dryRerun4 = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-29T00:00:06Z");
  assert.equal(dryRerun4.status, 0, JSON.stringify(dryRerun4.body));
  assert.match(dryRerun4.body.groups[0].invocations[0].command, /--test-concurrency=4/);

  // Malformed --test-concurrency=0 refuses startup even when GDD_TEST_JOBS=2 (never masked by injection)
  // and startup advice includes --test-concurrency=<N>
  const unsupported = configure(workspace, ["--pattern", "test/**/*.test.mjs", "--command", "node --test --test-concurrency=0 {files}", "--results", "node"]);
  assert.equal(unsupported.status, 0);
  commit(workspace, "bad concurrency flag");
  const goal = run(workspace, ["goal", "start", "--title", "Advice check", "--outcome", "Check startup advice", "--success", "Advice names concurrency", "--legacy-source", "fixture", "--approved-by", "Test Approver"]).body.goal_id;
  const legacyPath = join(workspace, ".gdd/goals", goal, "goal.json");
  const legacyGoal = JSON.parse(readFileSync(legacyPath, "utf8"));
  delete legacyGoal.test_registry_required;
  legacyGoal.targeted_run_required = true;
  writeFileSync(legacyPath, JSON.stringify(legacyGoal, null, 2) + "\n");
  write(workspace, "test/b.test.mjs", "import test from 'node:test';\n// verifies: none -- concurrency changed test\ntest('beta', () => {});\n");
  commit(workspace, "touch b");
  const refused = run(workspace, ["test", "run", "--goal", goal, "--dry-run"], { GDD_TEST_JOBS: "2" });
  assert.equal(refused.status, 1);
  assert.equal(refused.body.code, "test_selection_unavailable");
  assert.equal(refused.body.details.check, "runner_flag_unsupported");
  assert.match(refused.body.details.supported, /--test-concurrency=<N>/);
  for (const badRerunFlag of ["--test-concurrency=0", "--test-concurrency=08", "--test-concurrency=-1", "--test-concurrency=abc", "--test-concurrency"]) {
    assert.equal(configure(workspace, ["--pattern", "test/**/*.test.mjs", "--command", nodeReporterCommand.replace(" {files}", ` ${badRerunFlag} --test-name-pattern={names} {files}`), "--results", "node"]).status, 0);
    commit(workspace, `bad rerun flag ${badRerunFlag}`);
    const badRerun = run(workspace, ["test", "all", "--rerun-failed", "--dry-run"], {}, undefined, "2026-11-29T00:00:07Z");
    assert.equal(badRerun.status, 1, `${badRerunFlag}: ${JSON.stringify(badRerun.body)}`);
    assert.equal(badRerun.body.code, "test_rerun_stale");
    assert.equal(badRerun.body.details?.reason, "unsupported_options");
  }
});
