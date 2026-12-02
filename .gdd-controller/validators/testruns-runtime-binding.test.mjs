// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { processRoot, nodeReporterCommand, controller, initRepo, write, commit, run, reportedTests, testsPath, readTests, scannedRepo, configure, readRun, bindCompleteResults } from "./testruns-fixture.mjs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { validateAgainst } from "../lib/schema.mjs";
import { fingerprint } from "../lib/core.mjs";
import { writeZip } from "../lib/zip.mjs";
import { shareNativeSuites, parseNodeReport, testRegistrationsIn, expandCommand, parseJunitReport, parseTapReport, parseTestRunRecord, readTestRun } from "../lib/testruns.mjs";
import { syncBuiltinESMExports } from "node:module";
if (process.platform === "win32") { const o = childProcess.spawnSync; childProcess.spawnSync = function(c, a, op) { return o.call(this, c, Array.isArray(a) ? a.map(x => typeof x === "string" && x.startsWith("--test-reporter=") && isAbsolute(x.slice(16)) ? `--test-reporter=${pathToFileURL(x.slice(16)).href}` : x) : a, op); }; syncBuiltinESMExports(); }
const NODE_ENTRY = { pattern: "**/*.test.*", command: "npm test -- {files}", results: "exit" };

const PYTHON_ENTRY = { pattern: "**/*.py", command: "python -m pytest {files}", results: "exit" };

const SWIFT_ENTRY = { pattern: "**/*.swift", command: "set -- {files}; swift test", results: "exit" };

const XCODE_ENTRY = { pattern: "**/*.swift", command: "set -- {files}; xcodebuild test", results: "exit" };

const GO_ENTRY = { pattern: "**/*_test.go", command: "set -- {files}; go test ./...", results: "exit" };

const RUST_ENTRY = { pattern: "**/*.rs", command: "set -- {files}; cargo test", results: "exit" };

/** A tiny archive. Detection runs in this controller, against the target, so the zip is only a legal `--from`. */
function bundleZip(t) {
  const workspace = fixtureDir("gdd-detect-src-");
  const zip = join(workspace, "bundle.zip");
  writeZip(zip, { "README.md": "bundle\n" });
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  return { workspace, zip };
}

function targetDir(t, prefix) {
  const target = fixtureDir(prefix);
  t.after(() => rmSync(target, { recursive: true, force: true }));
  return target;
}

function installAt(workspace, target, zip, extra = []) {
  return run(workspace, ["install", "--target", target, "--from", zip, ...extra]);
}

// verifies: B-231035fe
test("install writes one node entry and names the actor, and the file does not store the approver", (t) => {
  const { workspace, zip } = bundleZip(t);
  const target = targetDir(t, "gdd-detect-node-");
  write(target, "package.json", JSON.stringify({ scripts: { test: "  node --test  " } }));
  const installed = installAt(workspace, target, zip);
  assert.equal(installed.status, 0, JSON.stringify(installed.body));
  assert.equal(installed.body.ok, true);
  assert.equal(installed.body.tests.applied, true);
  assert.equal(installed.body.tests.kept, false);
  assert.equal(installed.body.tests.approved_by, "tester");
  assert.deepEqual(installed.body.tests.detected, [NODE_ENTRY]);
  const stored = JSON.parse(readFileSync(join(target, ".gdd/tests.json"), "utf8"));
  assert.deepEqual(stored, { schema_version: "1.0", entries: [NODE_ENTRY] });
  assert.equal(Object.hasOwn(stored, "approved_by"), false);
  assert.equal(existsSync(join(target, ".gdd/context.json")), true);
});

// verifies: B-231035fe
test("install writes no tests.json when no stack marker is at the root", (t) => {
  const { workspace, zip } = bundleZip(t);
  const target = targetDir(t, "gdd-detect-none-");
  write(target, "README.md", "app\n");
  const installed = installAt(workspace, target, zip);
  assert.equal(installed.status, 0, JSON.stringify(installed.body));
  assert.deepEqual(installed.body.tests.detected, []);
  assert.equal(installed.body.tests.applied, false);
  assert.equal(installed.body.tests.kept, false);
  assert.equal(Object.hasOwn(installed.body.tests, "approved_by"), false);
  assert.equal(existsSync(join(target, ".gdd/tests.json")), false);
});

// verifies: B-231035fe
test("a package.json that is not a non-empty scripts.test string does not detect node", (t) => {
  const forms = [
    "not json",
    "[]",
    "null",
    JSON.stringify({ name: "app" }),
    JSON.stringify({ scripts: null }),
    JSON.stringify({ scripts: [] }),
    JSON.stringify({ scripts: { test: 1 } }),
    JSON.stringify({ scripts: { test: "" } }),
    JSON.stringify({ scripts: { test: "   " } }),
    JSON.stringify({ scripts: { test: { watch: "node --test" } } }),
  ];
  for (const text of forms) {
    const { workspace, zip } = bundleZip(t);
    const target = targetDir(t, "gdd-detect-bad-pkg-");
    write(target, "package.json", text);
    const installed = installAt(workspace, target, zip);
    assert.equal(installed.status, 0, `${text}\n${JSON.stringify(installed.body)}`);
    assert.deepEqual(installed.body.tests.detected, [], text);
    assert.equal(existsSync(join(target, ".gdd/tests.json")), false, text);
  }

  const { workspace, zip } = bundleZip(t);
  const target = targetDir(t, "gdd-detect-pkg-link-");
  const real = join(target, "real-package.json");
  writeFileSync(real, JSON.stringify({ scripts: { test: "node --test" } }));
  mkdirSync(join(target, "package-dir"));
  symlinkSync(process.platform === "win32" ? join(target, "package-dir") : real, join(target, "package.json"), process.platform === "win32" ? "junction" : "file");
  const linked = installAt(workspace, target, zip);
  assert.equal(linked.status, 0, JSON.stringify(linked.body));
  assert.deepEqual(linked.body.tests.detected, []);
  assert.equal(existsSync(join(target, ".gdd/tests.json")), false);

  const fileProj = targetDir(t, "gdd-detect-xcode-file-");
  write(fileProj, "App.xcodeproj", "not a bundle\n");
  const xcodeFile = installAt(workspace, fileProj, zip);
  assert.equal(xcodeFile.status, 0, JSON.stringify(xcodeFile.body));
  assert.deepEqual(xcodeFile.body.tests.detected, []);
  assert.equal(existsSync(join(fileProj, ".gdd/tests.json")), false);
});

// verifies: B-231035fe
test("install writes one entry per detected stack, and pyproject.toml plus pytest.ini are one python entry", (t) => {
  const { workspace, zip } = bundleZip(t);
  const target = targetDir(t, "gdd-detect-all-");
  write(target, "package.json", JSON.stringify({ scripts: { test: "vitest" } }));
  write(target, "pyproject.toml", "[project]\nname='app'\n");
  write(target, "pytest.ini", "[pytest]\n");
  write(target, "Package.swift", "// swift\n");
  mkdirSync(join(target, "App.xcodeproj"));
  mkdirSync(join(target, "Other.xcodeproj"));
  write(target, "go.mod", "module example.com/app\n");
  write(target, "Cargo.toml", "[package]\nname='app'\n");
  const installed = installAt(workspace, target, zip);
  assert.equal(installed.status, 0, JSON.stringify(installed.body));
  assert.deepEqual(installed.body.tests.detected, [
    NODE_ENTRY, PYTHON_ENTRY, SWIFT_ENTRY, GO_ENTRY, RUST_ENTRY,
  ]);
  execFileSync("git", ["-C", target, "init", "--quiet"]);
  const listed = run(target, ["test", "configure"]);
  assert.equal(listed.status, 0, JSON.stringify(listed.body));
  assert.equal(listed.body.ok, true);
  const xcodeOnly = targetDir(t, "gdd-detect-xcode-only-");
  mkdirSync(join(xcodeOnly, "App.xcodeproj"));
  const xcode = installAt(workspace, xcodeOnly, zip);
  assert.equal(xcode.status, 0, JSON.stringify(xcode.body));
  assert.deepEqual(xcode.body.tests.detected, [XCODE_ENTRY]);
  assert.deepEqual(JSON.parse(readFileSync(join(xcodeOnly, ".gdd/tests.json"), "utf8")).entries, [XCODE_ENTRY]);
  assert.deepEqual(JSON.parse(readFileSync(join(target, ".gdd/tests.json"), "utf8")).entries, installed.body.tests.detected);
});

// verifies: B-231035fe
test("an existing tests.json is never overwritten, on the first install or a later upgrade", (t) => {
  const { workspace, zip } = bundleZip(t);
  const target = targetDir(t, "gdd-detect-keep-");
  write(target, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
  const custom = "{\n  \"schema_version\": \"1.0\",\n  \"entries\": []\n}\n";
  write(target, ".gdd/tests.json", custom);
  const first = installAt(workspace, target, zip);
  assert.equal(first.status, 0, JSON.stringify(first.body));
  assert.equal(first.body.tests.kept, true);
  assert.equal(first.body.tests.applied, false);
  assert.equal(Object.hasOwn(first.body.tests, "approved_by"), false);
  assert.equal(readFileSync(join(target, ".gdd/tests.json"), "utf8"), custom);

  write(target, "Cargo.toml", "[package]\nname='later'\n");
  const upgrade = installAt(workspace, target, zip);
  assert.equal(upgrade.status, 0, JSON.stringify(upgrade.body));
  assert.equal(upgrade.body.tests.kept, true);
  assert.equal(readFileSync(join(target, ".gdd/tests.json"), "utf8"), custom);

  const corrupt = targetDir(t, "gdd-detect-corrupt-");
  write(corrupt, "package.json", JSON.stringify({ scripts: { test: "node --test" } }));
  write(corrupt, ".gdd/tests.json", "{");
  const left = installAt(workspace, corrupt, zip);
  assert.equal(left.status, 0, JSON.stringify(left.body));
  assert.equal(left.body.tests.kept, true);
  assert.equal(readFileSync(join(corrupt, ".gdd/tests.json"), "utf8"), "{");
});

// verifies: B-231035fe
test("a later install writes the default when the first install found nothing to detect", (t) => {
  const { workspace, zip } = bundleZip(t);
  const target = targetDir(t, "gdd-detect-upgrade-");
  const first = installAt(workspace, target, zip);
  assert.equal(first.status, 0, JSON.stringify(first.body));
  assert.equal(existsSync(join(target, ".gdd/tests.json")), false);
  write(target, "go.mod", "module example.com/app\n");
  const upgrade = installAt(workspace, target, zip);
  assert.equal(upgrade.status, 0, JSON.stringify(upgrade.body));
  assert.equal(upgrade.body.tests.applied, true);
  assert.equal(upgrade.body.tests.approved_by, "tester");
  assert.deepEqual(JSON.parse(readFileSync(join(target, ".gdd/tests.json"), "utf8")).entries, [GO_ENTRY]);
});

// verifies: B-231035fe
test("a dry run names the detected entry and writes no tests.json", (t) => {
  const { workspace, zip } = bundleZip(t);
  const target = targetDir(t, "gdd-detect-dry-");
  write(target, "Cargo.toml", "[package]\nname='app'\n");
  const preview = installAt(workspace, target, zip, ["--dry-run"]);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(preview.body.applied, false);
  assert.equal(preview.body.tests.applied, false);
  assert.equal(preview.body.tests.dry_run, true);
  assert.equal(preview.body.tests.approved_by, "tester");
  assert.deepEqual(preview.body.tests.detected, [RUST_ENTRY]);
  assert.equal(existsSync(join(target, ".gdd/tests.json")), false);
  assert.equal(existsSync(join(target, ".gdd/context.json")), false);
});

// verifies: B-fb64c266
test("a missing source title cannot turn an unlocated pass into a defect", (t) => {
  const workspace = initRepo(t, "gdd-test-all-unknown-");
  write(workspace, "src/a.test.mjs", `// verifies: B-aaaaaaaa
test("named", () => {});
`);
  commit(workspace, "tests");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", "node -e \"console.log('TAP version 13');console.log('ok 1 - other');console.log('1..1')\" {files}", "--results", "tap"]).status, 0);
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.equal(result.body.ok, true);
  assert.equal(reportedTests(result.body)[0].result, "pass");
  assert.deepEqual(result.body.defects_unfiled, []);
  assert.deepEqual(result.body.defects_filed, []);
});

// verifies: B-913da929
test("results node is additive configuration without rewriting existing entries", (t) => {
  const workspace = initRepo(t, "gdd-node-config-");
  assert.equal(run(workspace, ["test", "configure", "--pattern", "a/**", "--command", "node --test {files}", "--results", "tap", "--approved-by", "tester"]).status, 0);
  const result = run(workspace, ["test", "configure", "--pattern", "b/**", "--command", "node --test --test-reporter=./.gdd-controller/lib/node-test-reporter.mjs {files}", "--results", "node", "--approved-by", "tester"]);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.deepEqual(readTests(workspace).entries.map((entry) => entry.results), ["tap", "node"]);
});

// verifies: B-dfe5af0a, B-4e9647e9
test("Node reporter preserves terminal runtime instances on the executing runtime", async (t) => {
  const { parseNodeReport } = await import("../lib/testruns.mjs");
  const workspace = fixtureDir("gdd-node-reporter-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const file = join(workspace, "runtime.test.mjs");
  writeFileSync(file, `import {test, describe, it} from 'node:test';
for (const n of [1,2]) test('same', () => {});
for (const n of []) test('never', () => {});
const title = 'computed λ'; test(title, () => {});
describe('suite', () => { it('same', () => {}); it.skip('skip', () => {}); it.todo('todo'); });
test('parent', async t => { await t.test('child', () => {}); });
`);
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const reporter = pathToFileURL(join(processRoot, "lib/node-test-reporter.mjs")).href;
  const result = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, file], { encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  const report = parseNodeReport(result.stdout);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.points.length, 9);
  assert.equal(new Set(report.points.map(p => p.instance_id)).size, 9);
  const duplicates = report.points.filter(p => p.title === "same");
  assert.equal(duplicates.length, 3);
  assert.equal(duplicates[0].location.line, duplicates[1].location.line);
  assert.equal(report.points.some(p => p.title === "never"), false);
  const suite = report.points.find(p => p.title === "suite");
  assert.equal(suite.kind, "container");
  assert.equal(duplicates[2].parent_id, suite.result_id);
  assert.equal(report.points.find(p => p.title === "child").parent_id, report.points.find(p => p.title === "parent").result_id);
  assert.deepEqual(report.points.filter(p => ["skip", "todo"].includes(p.title)).map(p => p.outcome), ["skip", "todo"]);
  assert.equal(report.totals.tests, 8);
  const frames = result.stdout.trimEnd().split("\n").map(JSON.parse);
  const encode = frames => frames.map(f => JSON.stringify(f)).join("\n") + "\n";
  for (const mutate of [
    f => { f[0].protocol = "gdd-node-results/2"; },
    f => { f[1].event = "unknown"; },
    f => { f[2].result_id = f[1].result_id; },
    f => { f[2].ordinal = 1; },
    f => { f[1].location.line = -1; },
    f => { f[1].parent_id = "missing"; },
    f => { f[1].invocation_id = "other"; },
    f => { f.at(-1).totals.passed++; },
    f => { f.at(-1).totals.tests++; },
    f => { f.push(f.at(-1)); },
    f => { f[1].outcome = "unknown"; },
    f => { f[1].extra = true; },
    f => { f[1].source_registration = "unknown"; },
    f => { f[1].source_registration = true; },
  ]) {
    const changed = structuredClone(frames); mutate(changed);
    assert.equal(parseNodeReport(encode(changed)).ok, false, JSON.stringify(changed));
  }
  assert.equal(parseNodeReport(encode(frames.slice(0, -1))).completion, "incomplete");
  assert.equal(parseNodeReport(result.stdout.slice(0, -2)).ok, false);
  assert.equal(parseNodeReport(result.stdout.slice(0, -2)).points.length, 9);
  const missingLocation = structuredClone(frames); missingLocation[1].location = null;
  assert.equal(parseNodeReport(encode(missingLocation)).ok, true);
  const invalid = parseNodeReport(encode(frames.slice(0, -1)));
  assert.equal(invalid.report_validity, "invalid");
  assert.equal(invalid.points.length, 9);
});

// verifies: B-dfe5af0a, B-4e9647e9
test("Node reporter records failures, zero tests, and incomplete streams conservatively", async (t) => {
  const { parseNodeReport } = await import("../lib/testruns.mjs");
  const { default: reporter } = await import("../lib/node-test-reporter.mjs");
  const workspace = fixtureDir("gdd-node-outcomes-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  for (const [source, expected, outcomes] of [
    ["import {test} from 'node:test'; test('fail',()=>{throw Error('broken')});", false, ["fail"]],
    ["import {test} from 'node:test'; test.todo('todo',()=>{throw Error('later')});", true, ["todo"]],
    ["import {test} from 'node:test'; test.skip('skip',()=>{});", true, ["skip"]],
    ["import {test} from 'node:test'; for(const x of []) test('empty',()=>{});", true, ["pass"]],
  ]) {
    const file = join(workspace, "outcome.test.mjs"); writeFileSync(file, source);
    const result = spawnSync(process.execPath, ["--test", `--test-reporter=${pathToFileURL(join(processRoot, "lib/node-test-reporter.mjs")).href}`, file], { encoding: "utf8", env });
    const parsed = parseNodeReport(result.stdout);
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.equal(parsed.success, expected);
    assert.deepEqual(parsed.points.map(p => p.outcome), outcomes);
  }
  async function* partial() {
    yield { type: "test:start", data: { nesting: 0, name: "pass" } };
    yield { type: "test:pass", data: { nesting: 0, name: "pass" } };
  }
  let text = ""; for await (const chunk of reporter(partial())) text += chunk;
  async function* empty() {
    yield { type: "test:summary", data: { success: true, counts: { tests: 0, suites: 0, topLevel: 0, passed: 0, failed: 0, cancelled: 0, skipped: 0, todo: 0 } } };
  }
  let emptyText = ""; for await (const chunk of reporter(empty())) emptyText += chunk;
  assert.equal(parseNodeReport(emptyText).ok, true);
  assert.deepEqual(parseNodeReport(emptyText).points, []);
  const parsed = parseNodeReport(text);
  assert.equal(parsed.ok, false); assert.equal(parsed.completion, "incomplete"); assert.equal(parsed.points[0].location, null);
});

// verifies: B-dfe5af0a, B-4e9647e9, B-35d0eb2d
test("Node reporter completes root hook failures without inventing registrations", async (t) => {
  const workspace = fixtureDir("gdd-node-root-hooks-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const reporterPath = join(processRoot, "lib/node-test-reporter.mjs");
  for (const [tests, hook] of [
    ["test('pass',()=>{});", "after(()=>{throw Error('cleanup')});"],
    ["test('pass',()=>{});", "after(async()=>{throw Error('cleanup')});"],
    ["", "after(()=>{throw Error('cleanup')});"],
    ["test('pass',()=>{}); test('pass',()=>{});", "after(()=>{throw Error('cleanup')});"],
    ["test('pass',()=>{});", "before(()=>{throw Error('cleanup')});"],
    ["test('pass',()=>{});", "afterEach(()=>{throw Error('cleanup')});"],
    ["describe('suite',()=>{test('pass',()=>{}); after(()=>{throw Error('cleanup')});});", ""],
  ]) {
    const file = join(workspace, "hook.test.mjs");
    writeFileSync(file, `import {test,describe,before,after,afterEach} from 'node:test';\n${tests}\n${hook}\n`);
    const result = spawnSync(process.execPath, ["--test", `--test-reporter=${reporterPath}`, file], { encoding: "utf8", env });
    assert.equal(result.stderr, "");
    const report = parseNodeReport(result.stdout);
    // Node 22 reports suite cleanup failure with success:true and exit zero.
    // Preserve its events, but never accept that contradictory completion.
    if (tests.startsWith("describe") && result.status === 0) {
      assert.equal(report.ok, false);
      assert.equal(report.reason, "contradictory completion totals");
      assert.equal(report.points.at(-1).outcome, "fail");
      assert.equal(JSON.parse(result.stdout.trimEnd().split("\n").at(-1)).event, "complete");
      continue;
    }
    assert.equal(result.status, 1, result.stderr);
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.success, false);
    assert.equal(report.completion, "complete");
    assert.equal(new Set(report.points.map(p => p.result_id)).size, report.points.length);
    assert.ok(report.points.some(p => p.outcome === "fail"));
    if (hook.startsWith("after(")) {
      const failure = report.points.at(-1);
      assert.ok(failure.diagnostic.includes("cleanup"));
      assert.equal(failure.parent_id, null);
      assert.equal(failure.nesting, 0);
      assert.equal(failure.location.file, realpathSync(file));
      assert.equal(failure.location.line, 3);
      assert.equal(failure.native_id, null);
      assert.equal(failure.source_registration, false);
      assert.equal(report.totals.passed, (tests.match(/test\(/g) ?? []).length);
    }
  }
  const { default: reporter } = await import("../lib/node-test-reporter.mjs");
  for (const data of [
    { name: "unknown", nesting: 0, details: { error: { failureType: "unrecognized" } } },
    { name: "unknown", nesting: 1, details: { error: { failureType: "hookFailed" } } },
  ]) {
    async function* source() { yield { type: "test:fail", data }; }
    await assert.rejects(async () => { for await (const chunk of reporter(source())) { void chunk; } }, /no start/);
  }
});

// verifies: B-dfe5af0a, B-4e9647e9, B-3a4c8236, B-35d0eb2d
test("test all stores a complete root cleanup failure without binding it to a passing test", (t) => {
  const workspace = initRepo(t, "gdd-root-hook-run-");
  assert.equal(run(workspace, ["init"]).status, 0);
  write(workspace, "src/hook.test.mjs", `import {test,after} from 'node:test';
// verifies: none — fixture checks root cleanup reporting
test('pass',()=>{});
after(()=>{throw Error('cleanup')});
`);
  commit(workspace, "hook fixture");
  assert.equal(configure(workspace, ["--pattern", "src", "--command", nodeReporterCommand, "--results", "node"]).status, 0);
  const result = run(workspace, ["test", "all"]);
  assert.equal(result.status, 1, JSON.stringify(result.body));
  const invocation = result.body.groups[0].invocations[0];
  assert.equal(invocation.completion, "complete");
  assert.equal(invocation.report_validity, "valid");
  assert.deepEqual(invocation.instances.map(p => p.outcome), ["pass", "fail"]);
  assert.equal(invocation.instances[1].binding.source, null);
  assert.deepEqual(result.body.defects_filed, []);
  assert.equal(readTestRun(workspace, processRoot, result.body.id).status, "available");
});

// verifies: B-35d0eb2d, B-3a4c8236, B-fb64c266
test("test all leaves root cleanup aliases unavailable even at an annotated test callee", (t) => {
  const workspace = initRepo(t, "gdd-root-hook-alias-");
  assert.equal(run(workspace, ["init"]).status, 0);
  const captured = run(workspace, ["behavior", "capture", "--statement", "The fixture exports a true ready flag."]);
  assert.equal(captured.status, 0);
  const id = captured.body.behavior_id;
  for (const source of [
    `import { after as test } from 'node:test';\n// verifies: ${id}\ntest(() => { throw new Error('cleanup failed'); });\n`,
    `import { after as test, test as check } from 'node:test';\ncheck('pass', () => {});\n// verifies: ${id}\ntest(async () => { throw new Error('cleanup failed'); });\n`,
  ]) {
    write(workspace, "src/hook.test.mjs", source);
    commit(workspace, "root cleanup alias");
    assert.equal(configure(workspace, ["--pattern", "src", "--command", nodeReporterCommand, "--results", "node"]).status, 0);
    const result = run(workspace, ["test", "all"]);
    assert.equal(result.status, 1);
    const invocation = result.body.groups[0].invocations[0];
    assert.equal(invocation.completion, "complete");
    assert.equal(invocation.report_validity, "valid");
    const failure = invocation.instances.at(-1);
    assert.equal(failure.outcome, "fail");
    assert.match(failure.diagnostic, /cleanup failed/);
    assert.equal(failure.location.file, realpathSync(join(workspace, "src/hook.test.mjs")));
    assert.equal(failure.location.line, source.trimEnd().split("\n").length);
    assert.equal(failure.binding.status, "unavailable");
    assert.equal(failure.binding.source, null);
    assert.deepEqual(result.body.defects_filed, []);
    assert.equal(JSON.parse(readFileSync(join(workspace, `.gdd/behaviors/${id}.json`), "utf8")).defect, undefined);
    assert.equal(readTestRun(workspace, processRoot, result.body.id).status, "available");
  }
});

function runtimeRunFixture() {
  return {
    schema_version: "2.0", id: "RUN-20261008T000000Z-12345678", kind: "all",
    commit: "12345678".repeat(5), dirty: false, started_at: "2026-10-08T00:00:00Z", duration_ms: 1,
    groups: [{ pattern: "**/*.test.mjs", command: "node --test {files}", results: "node", completion: "complete", verdict: "pass", invocations: [{
      invocation_id: "inv-1", files: ["a.test.mjs"], command: "node --test a.test.mjs",
      exit_code: 0, signal: null, completion: "complete", report_validity: "valid", reasons: [], verdict: "pass",
      instances: [1, 2].map((ordinal) => ({
        instance_id: `inv-1:${ordinal}`, ordinal, title: "same computed title", outcome: "pass", kind: "test",
        parent_id: null, context: [], native_id: null, diagnostic: null, location: { file: "a.test.mjs", line: 3, column: 1 },
        binding: { status: "unavailable", reason: "Source binding has not been established", candidates: [], source: null },
      })),
      runtime_counts: { leaves: 2, containers: 0, outcomes: { pass: 2, fail: 0, skip: 0, todo: 0 }, attribution: { bound: 0, unavailable: 2, ambiguous: 0, invalid: 0 } },
    }] }],
    static_annotation_coverage: { declarations: 1, annotated: 1, unannotated: 0, explicit_none: 0, diagnostics: [] },
    unconfigured: [],
  };
}

// verifies: B-d4e38aa0
test("run schema separates repeated runtime instances from static declaration counts", () => {
  const record = runtimeRunFixture();
  assert.deepEqual(validateAgainst(processRoot, "test-run.schema.json", record, "run"), []);
  for (const mutate of [
    (r) => { r.schema_version = "3.0"; },
    (r) => { delete r.static_annotation_coverage; },
    (r) => { delete r.groups[0].invocations[0].report_validity; },
    (r) => { r.groups[0].invocations[0].instances[0].binding.status = "guessed"; },
    (r) => { r.groups[0].invocations[0].instances[0].outcome = "not_reported"; },
    (r) => { r.tests = []; },
  ]) {
    const invalid = structuredClone(record);
    mutate(invalid);
    assert.notDeepEqual(validateAgainst(processRoot, "test-run.schema.json", invalid, "run"), []);
  }
});

// verifies: B-d4e38aa0
test("historical reader preserves legacy bytes and references without promoting claims", (t) => {
  const workspace = initRepo(t, "gdd-legacy-run-");
  const runtime = runtimeRunFixture();
  const legacy = {
    schema_version: "1.0", id: runtime.id, kind: "targeted", goal: "GOAL-2026-10-example", commit: runtime.commit,
    dirty: true, started_at: runtime.started_at, duration_ms: 0,
    groups: [{ pattern: "**/*.test.mjs", command: "node --test a.test.mjs", exit: 0, results: "tap" }],
    tests: [{ path: "a.test.mjs", title: "source title", verifies: ["B-12345678"], result: "pass" }], unconfigured: [],
  };
  const path = `.gdd/test-runs/${legacy.id}.json`;
  const bytes = JSON.stringify(legacy, null, 4) + "\n";
  write(workspace, path, bytes);
  const result = readTestRun(workspace, processRoot, legacy.id);
  assert.equal(result.status, "available");
  assert.equal(result.interpretation, "legacy/source-inferred");
  assert.equal(result.targeted_eligible, false);
  assert.deepEqual(result.record, legacy);
  assert.equal(result.record.groups[0].completion, undefined);
  assert.equal(result.record.tests[0].instance_id, undefined);
  assert.equal(readFileSync(join(workspace, path), "utf8"), bytes);
  rmSync(join(workspace, path));
  assert.equal(readTestRun(workspace, processRoot, legacy.id).status, "missing");
  assert.equal(readTestRun(workspace, processRoot, legacy.id, { purged: true }).status, "purged");
  for (const value of ["{broken", JSON.stringify({ ...legacy, schema_version: "3.0" }), JSON.stringify({ ...legacy, id: "RUN-20261008T000000Z-87654321" })]) {
    write(workspace, path, value);
    assert.equal(readTestRun(workspace, processRoot, legacy.id).status, "unreadable");
  }
  assert.equal(readTestRun(workspace, processRoot, "../../etc/passwd").status, "unreadable");
});

// verifies: B-d4e38aa0
test("runtime reader refuses inconsistent identity, counts, completion and binding claims", () => {
  const record = runtimeRunFixture();
  const result = parseTestRunRecord(record, processRoot);
  assert.equal(result.status, "available");
  assert.equal(result.interpretation, "runtime");
  assert.deepEqual(result.record, record);
  const mutations = [
    (r, i) => { r.groups.push(structuredClone(r.groups[0])); },
    (r, i) => { i.instances[1].instance_id = i.instances[0].instance_id; },
    (r, i) => { i.instances[1].ordinal = 3; },
    (r, i) => { i.instances[0].parent_id = "unknown"; },
    (r, i) => { i.instances[0].parent_id = i.instances[0].instance_id; },
    (r, i) => { i.instances.forEach((p, j) => { p.kind = "container"; p.parent_id = i.instances[1-j].instance_id; }); },
    (r, i) => { i.runtime_counts.outcomes.pass = 1; },
    (r, i) => { i.runtime_counts.attribution.bound = 2; },
    (r, i) => { r.static_annotation_coverage.declarations = 2; },
    (r, i) => { i.exit_code = 1; },
    (r, i) => { i.signal = "SIGTERM"; },
    (r, i) => { i.instances[0].outcome = "fail"; i.runtime_counts.outcomes = {pass:1,fail:1,skip:0,todo:0}; },
    (r, i) => { i.completion = "incomplete"; },
    (r, i) => { i.report_validity = "invalid"; },
    (r, i) => { i.completion = "incomplete"; i.report_validity = "unavailable"; i.verdict = r.groups[0].verdict = "fail"; r.groups[0].completion = "incomplete"; },
    (r, i) => { r.duration_ms = Number.MAX_SAFE_INTEGER + 1; },
    (r, i) => { r.groups[0].verdict = "fail"; },
    (r, i) => { r.groups[0].results = "exit"; },
    (r, i) => { i.instances[0].binding = { status: "bound", reason: "one candidate", candidates: [], source: null }; },
  ];
  for (const mutate of mutations) {
    const invalid = structuredClone(record);
    mutate(invalid, invalid.groups[0].invocations[0]);
    assert.equal(parseTestRunRecord(invalid, processRoot).status, "unreadable", mutate.toString());
  }
  for (const unknown of [null, [], {}, {...record,schema_version:"future"}, {...record,schema_version:undefined}]) {
    assert.equal(parseTestRunRecord(unknown, processRoot).code, "test_run_unreadable");
  }
});

// verifies: B-d4e38aa0
test("runtime reader keeps coarse exits, incomplete reports, and containers distinct", () => {
  const record = runtimeRunFixture();
  const group = record.groups[0];
  const invocation = group.invocations[0];
  invocation.instances[1].kind = "container";
  invocation.instances[0].parent_id = invocation.instances[1].instance_id;
  invocation.runtime_counts = {leaves:1,containers:1,outcomes:{pass:1,fail:0,skip:0,todo:0},attribution:{bound:0,unavailable:1,ambiguous:0,invalid:0}};
  assert.equal(parseTestRunRecord(record, processRoot).status, "available");
  invocation.completion = group.completion = "incomplete";
  invocation.verdict = group.verdict = "fail";
  invocation.report_validity = "invalid";
  invocation.reasons = ["missing completion frame"];
  assert.equal(parseTestRunRecord(record, processRoot).status, "available");
  invocation.instances = [];
  invocation.runtime_counts = {leaves:0,containers:0,outcomes:{pass:0,fail:0,skip:0,todo:0},attribution:{bound:0,unavailable:0,ambiguous:0,invalid:0}};
  invocation.completion = group.completion = "coarse";
  invocation.verdict = group.verdict = "pass";
  invocation.report_validity = "unavailable";
  invocation.reasons = [];
  group.results = "exit";
  assert.equal(parseTestRunRecord(record, processRoot).status, "available");
  invocation.exit_code = null; invocation.signal = "SIGTERM";
  invocation.verdict = group.verdict = "fail";
  assert.equal(parseTestRunRecord(record, processRoot).status, "available");
});

// verifies: B-d4e38aa0
test("runtime reader validates bound metadata and preserves skip and todo outcomes", () => {
  const record = runtimeRunFixture();
  const invocation = record.groups[0].invocations[0];
  const point = invocation.instances[0];
  point.binding = { status: "bound", reason: "unique registration range", candidates: ["a.test.mjs:3:1"], source: {path:"a.test.mjs",line:3,column:1,verifies:["B-12345678"],annotation:"behaviors",none_reason:null} };
  invocation.runtime_counts.attribution = {bound:1,unavailable:1,ambiguous:0,invalid:0};
  assert.equal(parseTestRunRecord(record, processRoot).status, "available");
  for (const mutate of [
    (i, p) => { p.location = null; },
    (i, p) => { p.location.column = undefined; },
    (i, p) => { p.binding.source.path = "outside.test.mjs"; },
    (i, p) => { p.binding.source.verifies = []; },
    (i, p) => { p.binding.source.annotation = "none"; },
    (i, p) => { i.completion = "incomplete"; i.report_validity = "invalid"; i.reasons = ["truncated"]; i.verdict = "fail"; },
  ]) {
    const invalid = structuredClone(record);
    const i = invalid.groups[0].invocations[0];
    mutate(i, i.instances[0]);
    assert.equal(parseTestRunRecord(invalid, processRoot).status, "unreadable");
  }
  point.binding.source.annotation = "none";
  point.binding.source.verifies = [];
  point.binding.source.none_reason = "Tests infrastructure with no behavior assertion";
  assert.equal(parseTestRunRecord(record, processRoot).status, "available");
  point.outcome = "skip";
  invocation.instances[1].outcome = "todo";
  invocation.runtime_counts.outcomes = {pass:0,fail:0,skip:1,todo:1};
  assert.equal(parseTestRunRecord(record, processRoot).status, "available");
  assert.deepEqual(record.static_annotation_coverage, {declarations:1,annotated:1,unannotated:0,explicit_none:0,diagnostics:[]});
});

// verifies: B-3a4c8236
test("real runtime registration binding preserves repeated computed instances and nested annotations", (t) => {
  const workspace = initRepo(t, "gdd-runtime-real-binding-");
  const file = "runtime.test.mjs";
  write(workspace, file, [
    'import test from "node:test";',
    '// verifies: B-aaaaaaaa',
    'for (const row of [1,2]) test(String("same"), () => { if (row === 2) throw Error("fixture"); });',
    '// verifies: B-bbbbbbbb',
    'test("same", async () => {',
    '  // verifies: B-cccccccc',
    '  test("same", () => {});',
    '});',
    '// verifies: B-dddddddd',
    'for (const row of []) test("absent", () => {});',
  ].join('\n'));
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter='+reporter, join(workspace,file)], {encoding:'utf8', env});
  assert.equal(result.status,1,result.stderr);
  // Imported through the public adapter so this exercise uses its validated report.
  const parsed = parseNodeReport(result.stdout);
  assert.equal(parsed.ok,true,JSON.stringify(parsed));
  const {registrations} = testRegistrationsIn(workspace,[file]);
  const bound = bindCompleteResults(workspace,[file],registrations,parsed.points,parsed);
  assert.equal(bound.length,4);
  assert.equal(new Set(bound.map((p) => p.instance_id)).size,4);
  assert.deepEqual(bound.map((p) => [p.title,p.outcome,p.binding.source?.verifies]),[
    ['same','pass',['B-aaaaaaaa']], ['same','fail',['B-aaaaaaaa']],
    ['same','pass',['B-cccccccc']], ['same','pass',['B-bbbbbbbb']],
  ]);
  assert.equal(bound[0].binding.source.line,bound[1].binding.source.line);
  assert.equal(bound[0].binding.source.column,bound[1].binding.source.column);
  assert.deepEqual(bound.map(({binding,...point}) => point),parsed.points);
});

// verifies: B-5c6dfed9
test("TAP retains duplicate nested instances and refuses incomplete nested plans", () => {
  const report = parseTapReport("TAP version 13\n# Subtest: suite\n    ok 1 - same\n    not ok 2 - same\n      ---\n      location: 'src/a.test.mjs:9:3'\n      ...\n    1..2\nnot ok 1 - suite\n1..1\n");
  assert.equal(report.ok, true, report.reason);
  assert.equal(report.completion, "complete");
  assert.equal(report.points.length, 3);
  assert.deepEqual(report.points.map(p => p.outcome), ["pass", "fail", "fail"]);
  assert.equal(report.points[0].parent_id, report.points[2].result_id);
  assert.equal(report.points[2].kind, "container");
  assert.deepEqual(report.points[1].location, { file: "src/a.test.mjs", line: 9, column: 3 });
  assert.notEqual(report.points[0].result_id, report.points[1].result_id);
  for (const text of [
    "TAP version 13\n    ok 1 - child\nok 1 - parent\n1..1\n",
    "TAP version 13\n    ok 1 - child\n    1..1\n1..0\n",
    "TAP version 13\nok 1 - first\n1..1\nok 2 - late\n",
    "TAP version 13\n    ok 1 - first\n    1..1\n    ok 2 - late\nok 1 - parent\n1..1\n",
  ]) {
    const invalid = parseTapReport(text);
    assert.equal(invalid.ok, false, text);
    assert.equal(invalid.report_validity, "invalid");
  }
});

// verifies: B-5c6dfed9
test("JUnit retains duplicate instances and hierarchy and rejects misplaced outcomes or contradictory totals", () => {
  const report = parseJunitReport('<testsuites tests="2" failures="1"><testsuite name="suite" tests="2" failures="1"><testcase name="same" file="src/a.test.mjs" line="9" column="3"/><testcase name="same"><failure/></testcase></testsuite></testsuites>');
  assert.equal(report.ok, true, report.reason);
  assert.equal(report.completion, "complete");
  assert.equal(report.points.length, 3);
  assert.deepEqual(report.points.map(p => p.outcome), ["pass", "fail", "fail"]);
  assert.equal(report.points[0].parent_id, report.points[2].result_id);
  assert.deepEqual(report.points[0].location, { file: "src/a.test.mjs", line: 9, column: 3 });
  for (const text of [
    '<testsuite><failure/><testcase name="same"/></testsuite>',
    '<testsuite><testcase name="same"><system-out><failure/></system-out></testcase></testsuite>',
    '<testsuite tests="2"><testcase name="same"/></testsuite>',
    '<testsuite failures="1"><testcase name="same"/></testsuite>',
    '<testsuite skipped="0"><testsuite skipped="1"><testcase name="same"><skipped/></testcase></testsuite></testsuite>',
    '<testsuite><testcase name="same"><testcase name="nested"/></testcase></testsuite>',
    '<testsuite><testcase name="same"/></testsuite><![CDATA[garbage]]>',
    '<testsuite><testcase name="same"/><',
  ]) {
    const invalid = parseJunitReport(text);
    assert.equal(invalid.ok, false, text);
    assert.equal(invalid.report_validity, "invalid");
  }
});

// verifies: B-5c6dfed9
test("JUnit refuses invalid XML scalars, comments and conflicting testcase outcomes", () => {
  for (const body of [
    '<testcase name="&#1114112;"/>', '<testcase name="&#0;"/>',
    '<!-- invalid -- comment --><testcase name="same"/>',
    '<testcase name="same"><failure/><skipped/></testcase>',
    '<testcase name="same"><error/><failure/></testcase>',
    '<testcase name="same\u0000"/>',
  ]) {
    const report = parseJunitReport(`<testsuite>${body}</testsuite>`);
    assert.equal(report.ok, false, body);
    assert.equal(report.code, "results_unreadable");
  }
});

// verifies: B-5c6dfed9
test("TAP supports leading plans, multiple nesting levels, TODO and safe missing locations", () => {
  const report = parseTapReport("TAP version 14\n1..1\n    1..1\n        ok 1 - missing # TODO later\n        1..1\n    ok 1 - inner\nok 1 - outer\n");
  assert.equal(report.ok, true, report.reason);
  assert.deepEqual(report.points.map(p => [p.title, p.outcome, p.kind, p.context]), [
    ["missing", "todo", "test", ["outer", "inner"]],
    ["inner", "pass", "container", ["outer"]],
    ["outer", "pass", "container", []],
  ]);
  assert.equal(report.points[0].location, null);
  const partial = parseTapReport("TAP version 13\nok 1 - same\n");
  assert.equal(partial.completion, "incomplete");
  assert.equal(partial.points[0].outcome, "pass");
  assert.equal(partial.report_validity, "invalid");
});

// verifies: B-5c6dfed9
test("JUnit rejects prototype-named entities and keeps classname out of file identity", () => {
  for (const entity of ['constructor', '__proto__', 'toString']) {
    assert.equal(parseJunitReport(`<testsuite><testcase name="&${entity};"/></testsuite>`).ok, false, entity);
  }
  const report = parseJunitReport('<testsuite name="outer"><testsuite name="inner"><testcase name="same" classname="src/a.test.mjs"/></testsuite></testsuite>');
  assert.equal(report.ok, true, report.reason);
  assert.equal(report.points[0].location, null);
  assert.deepEqual(report.points[0].context, ['outer', 'inner']);
});

// verifies: B-5c6dfed9
test("TAP and JUnit execute each selected file separately without merging equal titles", (t) => {
  for (const mode of ['tap', 'junit']) {
    const workspace = initRepo(t, `gdd-interchange-isolation-${mode}-`);
    write(workspace, 'src/a.test.mjs', 'test("same", () => {});\n');
    write(workspace, 'src/b.test.mjs', 'test("same", () => {});\n');
    write(workspace, 'runner.mjs', `import {appendFileSync,writeFileSync} from 'node:fs';
const files = process.argv.slice(${mode === 'tap' ? 2 : 3});
appendFileSync('calls.jsonl', JSON.stringify(files)+'\\n');
${mode === 'tap' ? "console.log('TAP version 13\\nok 1 - same\\n1..1');" : "writeFileSync(process.argv[2], '<testsuite><testcase name=\"same\"/></testsuite>');"}
`);
    commit(workspace, 'files');
    assert.equal(configure(workspace, ['--pattern', 'src', '--command', `node runner.mjs ${mode === 'junit' ? '{junit} ' : ''}{files}`, '--results', mode]).status, 0);
    const result = run(workspace, ['test', 'all']);
    assert.equal(result.status, 0, JSON.stringify(result.body));
    assert.deepEqual(readFileSync(join(workspace,'calls.jsonl'),'utf8').trim().split('\n').map(JSON.parse), [['src/a.test.mjs'], ['src/b.test.mjs']]);
    assert.equal(reportedTests(result.body).filter(p => p.title === 'same').length, 2);
    assert.deepEqual(result.body.defects_filed, []);
  }
});

// verifies: B-5c6dfed9
test("real TAP and JUnit runners preserve nested duplicate failures and skips", (t) => {
  const workspace = initRepo(t, 'gdd-real-interchange-');
  const file = join(workspace, 'runtime.test.mjs');
  writeFileSync(file, `import {test,describe} from 'node:test';
describe('suite', () => {
  for (const n of [0,1]) test('same 🧪', () => { if(n) throw new Error('deliberate'); });
  describe('inner', () => { test('child', () => {}); });
  test.skip('skipped', () => {});
});\n`);
  const env = {...process.env}; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  for (const [mode, parser] of [['tap', parseTapReport], ['junit', parseJunitReport]]) {
    const child = spawnSync(process.execPath, ['--test', `--test-reporter=${mode}`, file], {encoding:'utf8',env});
    assert.equal(child.status, 1, child.stderr);
    const report = parser(child.stdout);
    assert.equal(report.ok, true, report.reason);
    assert.equal(report.completion, 'complete');
    assert.deepEqual(report.points.map(p => [p.title,p.outcome,p.kind]), [
      ['same 🧪','pass','test'], ['same 🧪','fail','test'], ['child','pass','test'],
      ['inner','pass','container'], ['skipped','skip','test'], ['suite','fail','container'],
    ]);
    assert.equal(new Set(report.points.map(p=>p.result_id)).size,6);
    assert.deepEqual(report.points[2].context,['suite','inner']);
  }
});

// verifies: B-5c6dfed9
test("streamed TAP preserves Unicode titles split across the read buffer", (t) => {
  const workspace = initRepo(t, 'gdd-tap-utf8-boundary-');
  write(workspace, 'src/a.test.mjs', 'test("placeholder", () => {});\n');
  write(workspace, 'runner.mjs', `const head='TAP version 13\\n# '; const suffix='\\nok 1 - ';
process.stdout.write(head+'x'.repeat(65535-Buffer.byteLength(head+suffix))+suffix+'🧪λ\\n1..1\\n');\n`);
  commit(workspace, 'stream');
  assert.equal(configure(workspace, ['--pattern', 'src', '--command', 'node runner.mjs {files}', '--results', 'tap']).status, 0);
  const result = run(workspace, ['test', 'all']);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.deepEqual(reportedTests(result.body).map(p => p.title), ['🧪λ']);
});

// verifies: B-5c6dfed9
test("TAP refuses an announced subtest with no terminal result", () => {
  const report = parseTapReport('TAP version 13\n# Subtest: unfinished\n1..0\n');
  assert.equal(report.ok, false);
  assert.equal(report.completion, 'incomplete');
});

// verifies: B-5c6dfed9
test("JUnit refuses malformed, repeated or misplaced XML declarations", () => {
  for (const text of [
    '<??><testsuite/>', '<?xml bogus?><testsuite/>',
    '<?xml version="1.0"?><?xml version="1.0"?><testsuite/>',
    '<testsuite><?xml version="1.0"?><testcase name="a"/></testsuite>',
    '<testsuite><testcase name="a"><system-out>illegal ]]></system-out></testcase></testsuite>',
  ]) assert.equal(parseJunitReport(text).ok, false, text);
});

// verifies: B-fb64c266, B-3a4c8236
test("runtime Node records retain repeated registrations and file only exact failed leaf behaviors once", (t) => {
  const workspace = initRepo(t, 'gdd-runtime-defects-');
  assert.equal(run(workspace, ['init']).status, 0);
  const red = run(workspace, ['behavior', 'capture', '--statement', 'the repeated red cases fail deliberately.']).body.behavior_id;
  const green = run(workspace, ['behavior', 'capture', '--statement', 'the green sibling remains correct.']).body.behavior_id;
  const parent = run(workspace, ['behavior', 'capture', '--statement', 'the parent is only a container.']).body.behavior_id;
  write(workspace, 'runtime.test.mjs', `import {test, describe} from 'node:test';
// verifies: ${red}
for (const name of ['🧪 same', '🧪 same']) test(name, () => { throw Error('red'); });
// verifies: ${green}
test('🧪 same', () => {});
// verifies: ${parent}
describe('parent', () => {
  // verifies: ${red}
  test('computed' + ' red', () => { throw Error('nested'); });
});
// verifies: ${green}
for (const name of []) test(name, () => {});
test.todo('later');
`);
  commit(workspace, 'runtime cases');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  const first = run(workspace, ['test', 'all']);
  assert.equal(first.status, 1, JSON.stringify(first.body));
  const receipt = readRun(workspace, first.body);
  assert.equal(receipt.schema_version, '2.0');
  assert.equal(Object.hasOwn(receipt, 'tests'), false);
  assert.equal(parseTestRunRecord(receipt, processRoot).status, 'available');
  const invocation = receipt.groups[0].invocations[0];
  assert.equal(invocation.completion, 'complete');
  assert.equal(invocation.runtime_counts.leaves, 5);
  assert.equal(invocation.runtime_counts.containers, 1);
  assert.deepEqual(invocation.runtime_counts.outcomes, {pass: 1, fail: 3, skip: 0, todo: 1});
  assert.equal(new Set(invocation.instances.map(item => item.instance_id)).size, 6);
  assert.equal(invocation.instances.filter(item => item.title === '🧪 same').length, 3);
  assert.deepEqual(first.body.defects_filed.map(item => item.behavior_id), [red]);
  for (const id of [green, parent]) assert.equal(JSON.parse(readFileSync(join(workspace, '.gdd/behaviors', id + '.json'))).defect, undefined);
  const second = run(workspace, ['test', 'all']);
  assert.deepEqual(second.body.defects_filed, []);
  assert.deepEqual(second.body.defects_already_reported.map(item => item.behavior_id), [red]);
});

// verifies: B-fb64c266, B-5c6dfed9
test("unattributed failures, partial reports, exit-zero failures and signals cannot create behavior defects", (t) => {
  const workspace = initRepo(t, 'gdd-runtime-invalid-');
  assert.equal(run(workspace, ['init']).status, 0);
  const id = run(workspace, ['behavior', 'capture', '--statement', 'a located failure alone can falsify this behavior.']).body.behavior_id;
  write(workspace, 'runtime.test.mjs', `// verifies: ${id}\ntest('same', () => {});\n`);
  commit(workspace, 'test');
  const scenarios = [
    ['tap', "printf 'TAP version 13\\nnot ok 1 - same\\n1..1\\n' {files}", 'complete', 1],
    ['tap', "printf 'TAP version 13\\nnot ok 1 - same\\n' {files}", 'incomplete', 1],
    ['tap', "printf 'TAP version 13\\nok 1 - same\\n1..1\\n'; kill -TERM $$ # {files}", 'complete', 1],
    ['exit', 'false {files}', 'coarse', 0],
    ['exit', 'true {files}', 'coarse', 0],
    ['node', 'node --test --test-reporter=tap {files}', 'unreadable', 0],
    ['junit', "printf '<testsuite><testcase name=\"same\"><failure/></testcase></testsuite>' > {junit} # {files}", 'complete', 1],
  ];
  for (const [mode, command, completion, leaves] of scenarios) {
    assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', command, '--results', mode]).status, 0);
    const result = run(workspace, ['test', 'all']);
    assert.equal(result.status, command.startsWith('true') ? 0 : 1, JSON.stringify(result.body));
    const invocation = result.body.groups[0].invocations[0];
    assert.equal(invocation.completion, completion);
    assert.equal(invocation.runtime_counts.leaves, leaves);
    assert.deepEqual(result.body.defects_filed, []);
    assert.equal(parseTestRunRecord(readRun(workspace, result.body), processRoot).status, 'available');
    if (command.includes('kill')) {
      if (process.platform === 'win32') {
        assert.equal(invocation.signal, null);
        assert.notEqual(invocation.exit_code, 0);
      } else {
        assert.equal(invocation.signal, 'SIGTERM');
        assert.equal(invocation.exit_code, null);
      }
      assert.equal(invocation.instances[0].outcome, 'pass');
    }
    if (completion === 'incomplete') assert.equal(invocation.instances[0].binding.status, 'invalid');
  }
  assert.equal(JSON.parse(readFileSync(join(workspace, '.gdd/behaviors', id + '.json'))).defect, undefined);
});

// verifies: B-fb64c266, B-3a4c8236
test("located JUnit failures with exit zero file exact defects and preserve unknown-behavior diagnostics", (t) => {
  const workspace = initRepo(t, 'gdd-junit-located-');
  assert.equal(run(workspace, ['init']).status, 0);
  const id = run(workspace, ['behavior', 'capture', '--statement', 'the located duplicate case fails.']).body.behavior_id;
  write(workspace, 'runtime.test.mjs', `// verifies: ${id}\ntest('same', () => {});\n// verifies: B-aaaaaaaa\ntest('same', () => {});\n`);
  write(workspace, 'runner.mjs', `import {writeFileSync} from 'node:fs';
writeFileSync(process.argv[2], '<testsuite name="suite"><testcase name="same" file="runtime.test.mjs" line="2" column="1"><failure/></testcase><testcase name="same" file="runtime.test.mjs" line="4" column="1"><failure/></testcase></testsuite>');
`);
  commit(workspace, 'test');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', 'node runner.mjs {junit} {files}', '--results', 'junit']).status, 0);
  const result = run(workspace, ['test', 'all']);
  assert.equal(result.status, 1, JSON.stringify(result.body));
  assert.equal(result.body.groups[0].invocations[0].exit_code, 0);
  assert.deepEqual(result.body.defects_filed.map(item => item.behavior_id), [id]);
  assert.deepEqual(result.body.defects_unfiled, [{behavior_id: 'B-aaaaaaaa', code: 'no_such_behavior', path: 'runtime.test.mjs', title: 'same'}]);
  assert.equal(reportedTests(result.body)[0].binding.source.line, 2);
  assert.equal(reportedTests(result.body)[1].binding.source.line, 4);
});

// verifies: B-08bf4e79, B-0a5a789e, B-87de8d7f, B-fb64c266, B-f35d6733, B-af027a1d
test("targeted dry run narrows reached behaviors and adds only changed test declarations", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-selection-');
  assert.equal(run(workspace, ['init']).status, 0);
  const a = run(workspace, ['behavior','capture','--statement','the first operation returns a value.','--applies-to','src/code.mjs']).body.behavior_id;
  const b = run(workspace, ['behavior','capture','--statement','the second operation returns a value.','--applies-to','src/code.mjs']).body.behavior_id;
  write(workspace, 'src/code.mjs', `// governs: ${a}\nexport function first() { return 1; }\n// governs: ${b}\nexport function second() { return 2; }\n`);
  write(workspace, 'src/a.test.mjs', `import test from 'node:test';\n// verifies: ${a}\ntest('first', () => {});\n// verifies: ${b}\ntest('second', () => {});\ntest('untraced', () => {});\n// verifies: none — Infrastructure check without a behavior assertion\ntest('explicit none', () => {});\n`);
  const fixtures = ['actual-assessment.json', 'combined-deficiency.md'].map(name => `fixtures/plan-advisor/${name}`);
  for (const path of fixtures) write(workspace, path, readFileSync(join(processRoot, 'validators', path), 'utf8'));
  const reports = ['archived.test.mjs.txt', 'reviews/archived.test.mjs.tap', 'fixtures/archived.spec.mjs.txt', 'tests/archived.spec.mjs.tap'];
  for (const path of reports) write(workspace, path, 'TAP version 13\n1..1\nok 1 - archived report\n');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace(' {files}', ' --test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal','start','--title','targeted fixture','--outcome','targeted tests run','--success','the selected tests pass','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  assert.ok(goal);
  write(workspace, 'src/code.mjs', readFileSync(join(workspace,'src/code.mjs'),'utf8').replace('return 1','return 3'));
  write(workspace, 'src/new.test.mjs', "import test from 'node:test';\ntest('new own', () => {});\n");
  for (const path of fixtures) write(workspace, path, readFileSync(join(workspace, path), 'utf8') + '\n');
  write(workspace, 'fixtures/new.json', '{"example":"test(does not register a case)"}\n');
  write(workspace, 'fixtures/own.test.mjs', "import test from 'node:test';\ntest('fixture executable', () => {});\n");
  write(workspace, 'src/report.txt.test.mjs', "import test from 'node:test';\ntest('text named executable', () => {});\n");
  write(workspace, 'src/report.tap.test.mjs', "import test from 'node:test';\ntest('tap named executable', () => {});\n");
  const retained = ['docs/reviews/old.test.mjs.tap', 'docs/reviews/new.test.mjs.txt', 'saved.spec.ts.tap'];
  for (const path of retained) write(workspace, path, 'retained runner output\n');
  commit(workspace, 'change');
  const result = run(workspace, ['test','run','--goal',goal,'--dry-run']);
  assert.equal(result.body.ok, true, JSON.stringify(result.body));
  assert.deepEqual(result.body.tests.map(item => item.title), ['fixture executable','first','new own','tap named executable','text named executable']);
  assert.deepEqual(result.body.untraced_skipped.map(item => item.title), ['untraced']);
  assert.match(result.body.fingerprint, /^sha256:[0-9a-f]{64}$/);
  const executed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(executed.status, 0, JSON.stringify(executed.body));
  assert.equal(executed.body.passed, true, JSON.stringify(executed.body));
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--remove']).status, 0);
  const listed = run(workspace, ['test', 'configure']);
  const all = run(workspace, ['test', 'all', '--dry-run']);
  assert.equal(listed.body.ok, true, JSON.stringify(listed.body));
  assert.equal(all.body.ok, true, JSON.stringify(all.body));
  for (const path of [...fixtures, ...reports, 'fixtures/new.json', ...retained]) {
    assert.equal(listed.body.unconfigured.includes(path), false, path);
    assert.equal(all.body.unconfigured.includes(path), false, path);
  }
  assert.ok(listed.body.unconfigured.includes('fixtures/own.test.mjs'));
  assert.ok(all.body.unconfigured.includes('fixtures/own.test.mjs'));
  // The dry run prepares the run as the real one does, so a partly selected file needs a {names} filter here too.
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace(' {files}', ' --test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  write(workspace, 'docs/reviews/real.test.mjs', "import test from 'node:test';\ntest('review directory executable', () => {});\n");
  commit(workspace, 'executable review test');
  const real = run(workspace, ['test', 'run', '--goal', goal, '--dry-run']);
  assert.equal(real.body.ok, true, JSON.stringify(real.body));
  assert.ok(real.body.tests.some(item => item.title === 'review directory executable'), JSON.stringify(real.body));
  assert.equal(configure(workspace, ['--pattern', 'docs/reviews/new.test.mjs.txt', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--dry-run']).body.code, 'test_selection_unavailable');
  assert.equal(configure(workspace, ['--pattern', 'docs/reviews/new.test.mjs.txt', '--remove']).status, 0);
  write(workspace, 'unknown.test.mjs.weird', 'unrecognized form\n');
  commit(workspace, 'unknown test source');
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--dry-run']).body.code, 'test_selection_unavailable');
});

// verifies: B-b2f81460
test("targeted run records bound coverage, refuses unconfigured files, and fails coarse coverage", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-runtime-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace,'base.mjs','export const base = 1;\n');
  commit(workspace,'baseline');
  const goal = run(workspace, ['goal','start','--title','targeted runtime','--outcome','targeted tests run','--success','coverage passes','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  write(workspace,'own.test.mjs', "import test from 'node:test';\ntest('own', () => {});\n");
  commit(workspace,'new test');
  assert.equal(run(workspace,['test','run','--goal',goal,'--dry-run']).body.code,'test_command_unconfigured');
  assert.equal(run(workspace,['test','run','--goal',goal]).body.code,'test_command_unconfigured');
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand,'--results','node']).status,0);
  commit(workspace,'configuration');
  const result = run(workspace,['test','run','--goal',goal]);
  assert.equal(result.status,0,JSON.stringify(result.body));
  assert.equal(result.body.passed,true);
  assert.equal(result.body.tests[0].result,'pass');
  assert.equal(readRun(workspace,result.body).kind,'targeted');
  const graph = JSON.parse(readFileSync(join(workspace,'.gdd/goals',goal,'graph.json')));
  assert.equal(graph.nodes.filter(n=>n.attributes.kind==='test_run').length,1);
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand,'--results','exit']).status,0);
  const coarse = run(workspace,['test','run','--goal',goal]);
  assert.equal(coarse.status,1,JSON.stringify(coarse.body));
  assert.equal(coarse.body.tests[0].result,'not_reported');
});

/** `run` at a chosen clock, so runs in one test start in a known order. */
function runAt(workspace, now, args) {
  return run(workspace, args, {}, undefined, now);
}

// verifies: B-e5e42871
test("each run records the tests it executed and the suite total from the newest ancestor whole-suite run", (t) => {
  const workspace = initRepo(t, 'gdd-selection-counts-');
  assert.equal(run(workspace, ['init']).status, 0);
  const a = run(workspace, ['behavior','capture','--statement','the first operation returns a value.','--applies-to','src/code.mjs']).body.behavior_id;
  write(workspace, 'src/code.mjs', `// governs: ${a}\nexport function first() { return 1; }\n`);
  write(workspace, 'src/a.test.mjs', `import test from 'node:test';\n// verifies: ${a}\ntest('first', () => {});\ntest('second', () => {});\ntest('third', () => {});\ntest('skipped', (t) => { t.skip(); });\n`);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace(' {files}', ' --test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal','start','--title','selection counts','--outcome','runs count tests','--success','counts recorded','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  write(workspace, 'src/code.mjs', readFileSync(join(workspace, 'src/code.mjs'), 'utf8').replace('return 1', 'return 2'));
  commit(workspace, 'change');
  const counts = (record) => [record.selected_tests, record.total_tests, record.total_from_run];

  // No whole-suite run yet: the targeted run counts what it executed and has no total.
  const alone = runAt(workspace, '2026-10-07T00:00:01Z', ['test', 'run', '--goal', goal]);
  assert.equal(alone.body.passed, true, JSON.stringify(alone.body));
  assert.deepEqual(counts(readRun(workspace, alone.body)), [1, null, null]);

  // A whole-suite run is its own total; the skipped case did not execute.
  const all = runAt(workspace, '2026-10-07T00:00:02Z', ['test', 'all']);
  assert.equal(all.body.passed, true, JSON.stringify(all.body));
  assert.deepEqual(counts(readRun(workspace, all.body)), [3, 3, null]);

  // A whole-suite run on a commit that is not an ancestor is never the total's source.
  execFileSync('git', ['-C', workspace, 'checkout', '--quiet', '-b', 'side']);
  write(workspace, 'src/b.test.mjs', "import test from 'node:test';\ntest('side', () => {});\n");
  commit(workspace, 'side test');
  const side = runAt(workspace, '2026-10-07T00:00:03Z', ['test', 'all']);
  assert.deepEqual(counts(readRun(workspace, side.body)), [4, 4, null]);
  execFileSync('git', ['-C', workspace, 'checkout', '--quiet', '-']);
  const later = runAt(workspace, '2026-10-07T00:00:04Z', ['test', 'run', '--goal', goal]);
  assert.deepEqual(counts(readRun(workspace, later.body)), [1, 3, all.body.id]);
  const evidence = newestTestRunEvidence(workspace, goal).attributes;
  assert.deepEqual(counts(evidence), [1, 3, all.body.id]);

  // On a descendant commit the newest ancestor whole-suite run supplies the total.
  write(workspace, 'src/c.test.mjs', "import test from 'node:test';\ntest('fourth', () => {});\ntest('fifth', () => {});\n");
  commit(workspace, 'more tests');
  const grown = runAt(workspace, '2026-10-07T00:00:05Z', ['test', 'all']);
  assert.deepEqual(counts(readRun(workspace, grown.body)), [5, 5, null]);
  write(workspace, 'notes.txt', 'descendant\n');
  commit(workspace, 'descendant');
  const descendant = runAt(workspace, '2026-10-07T00:00:06Z', ['test', 'run', '--goal', goal]);
  assert.deepEqual(counts(readRun(workspace, descendant.body)), [3, 5, grown.body.id]);

  // Counts are all present or all absent, and agree with the run kind.
  const record = readRun(workspace, descendant.body);
  const partial = { ...record };
  delete partial.total_tests;
  assert.equal(parseTestRunRecord(partial, processRoot).reason, 'selection counts are partial');
  assert.equal(parseTestRunRecord({ ...record, total_from_run: null }, processRoot).reason, 'selection counts contradict the run kind');
  assert.equal(parseTestRunRecord({ ...readRun(workspace, grown.body), total_tests: 4 }, processRoot).reason, 'selection counts contradict the run kind');
  const legacy = { ...record };
  for (const key of ['selected_tests', 'total_tests', 'total_from_run']) delete legacy[key];
  assert.equal(parseTestRunRecord(legacy, processRoot).status, 'available');
});

// verifies: B-e5e42871
test("a run with an invocation that reported no instances has no selected count", (t) => {
  const workspace = initRepo(t, 'gdd-selection-uncounted-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'a.test.mjs', "import test from 'node:test';\ntest('one', () => {});\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'exit']).status, 0);
  commit(workspace, 'baseline');
  const all = run(workspace, ['test', 'all']);
  assert.equal(all.body.passed, true, JSON.stringify(all.body));
  const record = readRun(workspace, all.body);
  assert.deepEqual([record.selected_tests, record.total_tests, record.total_from_run], [null, null, null]);
});

/** Capture a behavior over `path` and return its id. */
function captureBehavior(workspace, statement, path) {
  const captured = run(workspace, ['behavior', 'capture', '--statement', statement, '--applies-to', path]);
  assert.equal(captured.body.ok, true, JSON.stringify(captured.body));
  return captured.body.behavior_id;
}

function newestTestRunEvidence(workspace, goal) {
  const graph = JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json')));
  return graph.nodes.findLast(node => node.attributes?.kind === 'test_run');
}

// verifies: B-501953cd
test('targeted test_run evidence names the behaviors whose selected verifying tests passed', (t) => {
  const workspace = initRepo(t, 'gdd-passed-behaviors-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'baseline');
  const kept = captureBehavior(workspace, 'The audit log records the client IP of every rejected request.', 'src/audit.mjs');
  const broken = captureBehavior(workspace, 'The audit log rotates daily.', 'src/rotation.mjs');
  const goal = run(workspace, ['goal', 'start', '--title', 'passed behaviors', '--outcome', 'runs name passed behaviors', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'audit.test.mjs', `import test from 'node:test';\n\n// verifies: ${kept}\ntest('records the IP', () => {});\n\n// verifies: ${broken}\ntest('rotates', () => { throw new Error('not rotated'); });\n\ntest('unannotated', () => {});\n`);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'tests');
  const failed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  assert.deepEqual(newestTestRunEvidence(workspace, goal).attributes.passed_behaviors, [kept]);
  write(workspace, 'audit.test.mjs', `import test from 'node:test';\n\n// verifies: ${kept}\ntest('records the IP', () => {});\n\n// verifies: ${broken}, ${kept}\ntest('rotates', () => {});\n`);
  commit(workspace, 'fixed');
  const passed = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
  assert.deepEqual(newestTestRunEvidence(workspace, goal).attributes.passed_behaviors, [kept, broken].sort());
});

// verifies: B-64c869dd
test('coarse test_run evidence names every behavior verified in the files it executed only when the run passed', (t) => {
  const workspace = initRepo(t, 'gdd-coarse-passed-behaviors-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'baseline');
  const first = captureBehavior(workspace, 'The audit log records the client IP of every rejected request.', 'src/audit.ts');
  const second = captureBehavior(workspace, 'The audit log rotates daily.', 'src/rotation.ts');
  const outside = captureBehavior(workspace, 'The audit log is compressed weekly.', 'src/compress.ts');
  // A verifying test in a file outside the configured suite passes nothing.
  write(workspace, 'compress.spec.ts', `import { test } from 'vitest';\n\n// verifies: ${outside}\ntest('compresses', () => {});\n`);
  commit(workspace, 'unconfigured test');
  const goal = run(workspace, ['goal', 'start', '--title', 'coarse passed behaviors', '--outcome', 'coarse runs name passed behaviors', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'audit.test.ts', `import { test } from 'vitest';\n\n// verifies: ${second}\ntest('rotates', () => {});\n\n// verifies: ${first}\ntest('records the IP', () => {});\n`);
  write(workspace, 'runner.cjs', "process.exit(Number(process.env.FIXTURE_EXIT || 0));\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', '--command', 'node runner.cjs {files}', '--results', 'exit']).status, 0);
  commit(workspace, 'unsupported suite');
  const failed = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], { FIXTURE_EXIT: '3' });
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  assert.deepEqual(newestTestRunEvidence(workspace, goal).attributes.passed_behaviors, []);
  const passed = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
  assert.deepEqual(newestTestRunEvidence(workspace, goal).attributes.passed_behaviors, [first, second].sort());
});

// verifies: B-64c869dd, B-913da929, B-406fadd1, B-fb64c266
test('native whole-suite commands preserve workspace projects without file or name arguments', (t) => {
  const workspace = initRepo(t, 'gdd-native-(workspace)-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'native suite', '--outcome', 'native projects execute', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  for (const project of ['node', 'jsdom']) {
    write(workspace, `packages/web/${project}.test.cjs`, `module.exports = ${JSON.stringify(project)};\n`);
  }
  write(workspace, 'package.json', JSON.stringify({ private: true, workspaces: ['packages/web'] }));
  write(workspace, 'packages/web/package.json', JSON.stringify({ name: 'web', scripts: { test: 'node runner.cjs' } }));
  write(workspace, 'packages/web/runner.cjs', `
    const assert = require('node:assert/strict');
    assert.deepEqual(process.argv.slice(2), [], 'native project discovery must receive zero filters');
    assert.equal(require('./node.test.cjs'), 'node');
    assert.equal(require('./jsdom.test.cjs'), 'jsdom');
    console.log('node and jsdom projects executed');
    process.exit(Number(process.env.FIXTURE_EXIT || 0));
  `);
  const command = 'npm test --workspace packages/web';
  const configured = configure(workspace, ['--pattern', '**/*.test.cjs', '--coarse-command', command]);
  assert.equal(configured.status, 0, JSON.stringify(configured.body));
  assert.deepEqual(readTests(workspace).entries, [{ pattern: '**/*.test.cjs', coarse_command: command, results: 'exit' }]);
  commit(workspace, 'native suite');
  assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.code, 'test_selection_unavailable');
  assert.equal(run(workspace, ['test', 'all', '--path', 'packages/web']).body.code, 'test_selection_unavailable');
  for (const args of [['test', 'all'], ['test', 'run', '--goal', goal, '--mode', 'coarse']]) {
    const preview = run(workspace, [...args, '--dry-run']);
    assert.equal(preview.status, 0, JSON.stringify(preview.body));
    assert.equal(preview.body.groups[0].invocations.length, 1);
    assert.equal(preview.body.groups[0].invocations[0].command, command);
    assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
    const passed = run(workspace, args);
    assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
    const record = readRun(workspace, passed.body);
    assert.equal(record.groups[0].command, command);
    assert.equal(record.groups[0].invocations[0].command, command);
    assert.deepEqual(record.groups[0].invocations[0].instances, []);
    assert.match(readFileSync(join(workspace, passed.body.log), 'utf8'), /node and jsdom projects executed/);
    const failed = run(workspace, args, { FIXTURE_EXIT: '7' });
    assert.equal(failed.body.passed, false);
    assert.equal(failed.body.groups[0].invocations[0].exit_code, 7);
    rmSync(join(workspace, '.gdd/test-runs'), { recursive: true });
  }
  const originalScope = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--dry-run']).body.fingerprint;
  assert.equal(configure(workspace, ['--pattern', '**/*.test.cjs', '--coarse-command', command + ' --changed']).status, 0);
  const changedScope = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--dry-run']).body.fingerprint;
  assert.notEqual(originalScope, changedScope, 'native command identity participates in scope freshness');
});

// verifies: B-64c869dd, B-fb64c266
test('entries sharing one native whole-suite command run it once and still cover every entry', (t) => {
  const workspace = initRepo(t, 'gdd-shared-suite-');
  const logs = fixtureDir('gdd-shared-suite-log-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'shared suite', '--outcome', 'the suite runs once', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  for (const file of ['a.test.cjs', 'helpers/test/keys.cjs', 'helpers/edit.test-support.cjs', 'docs/a.spec.cjs']) write(workspace, file, 'module.exports = 1;\n');
  write(workspace, 'runner.cjs', "require('node:fs').appendFileSync(process.env.RUN_LOG, process.argv.slice(2).join(' ') + '\\n');\n");
  for (const pattern of ['**/*.test.cjs', '**/test/**', '**/*.test-support.*']) {
    assert.equal(configure(workspace, ['--pattern', pattern, '--coarse-command', 'node runner.cjs whole']).status, 0);
  }
  assert.equal(configure(workspace, ['--pattern', '**/*.spec.cjs', '--coarse-command', 'node runner.cjs other']).status, 0);
  commit(workspace, 'native suite');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const preview = run(workspace, [...args, '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.groups.map(group => group.pattern), ['**/*.test.cjs + **/test/** + **/*.test-support.*', '**/*.spec.cjs']);
  assert.deepEqual(preview.body.groups.map(group => group.invocations.length), [1, 1]);
  const env = { RUN_LOG: join(logs, 'runs.log') };
  const passed = run(workspace, args, env);
  assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
  assert.deepEqual(readFileSync(env.RUN_LOG, 'utf8').trim().split('\n').sort(), ['other', 'whole'], 'the shared command ran once, the different one once');
  const record = readRun(workspace, passed.body);
  assert.deepEqual(record.groups[0].invocations[0].files, ['a.test.cjs', 'helpers/edit.test-support.cjs', 'helpers/test/keys.cjs']);
  assert.deepEqual(record.groups[1].invocations[0].files, ['docs/a.spec.cjs']);
  // An entry with no files of its own still refuses a coarse run, merged or not.
  assert.equal(configure(workspace, ['--pattern', '**/*.nothing.cjs', '--coarse-command', 'node runner.cjs whole']).status, 0);
  assert.equal(run(workspace, [...args, '--dry-run']).body.code, 'test_scope_empty');
});

// verifies: B-64c869dd, B-fb64c266
test('shareNativeSuites merges only native entries whose command and results match exactly', () => {
  const native = (pattern, command, results, files) => ({ pattern, command, results, files, native_suite: true });
  const plain = { pattern: 'p', command: 'node --test {files}', results: 'node', files: ['z.test.mjs'] };
  const shared = shareNativeSuites([
    native('a', 'npm test', 'exit', ['b.js']),
    plain,
    native('b', 'npm test', 'exit', ['a.js']),
    native('c', 'npm test ', 'exit', ['c.js']),
    native('d', 'npm  test', 'exit', ['d.js']),
    native('e', 'npm test', 'junit', ['e.js']),
    native('f', 'npm test', 'exit', []),
  ]);
  assert.deepEqual(shared.map(entry => [entry.pattern, entry.files]), [
    ['a + b + f', ['a.js', 'b.js']], ['p', ['z.test.mjs']], ['c', ['c.js']], ['d', ['d.js']], ['e', ['e.js']],
  ]);
  const twin = { ...plain, pattern: 'q' };
  assert.deepEqual(shareNativeSuites([plain, twin]).map(entry => entry.pattern), ['p', 'q'], 'file-aware entries run per file and are never merged');
});

// verifies: B-913da929, B-64c869dd
test('native whole-suite configuration validates closed forms and preserves targeted settings', (t) => {
  const workspace = scannedRepo(t);
  assert.equal(run(workspace, ['test', 'configure', '--pattern', 'src', '--coarse-command', 'npm test']).body.code, 'missing_approval');
  for (const command of ['', '   ', 'npm test {files}', 'npm test {literal_files}', 'npm test {file_regex}', 'npm test {names}', 'npm test {unknown}']) {
    assert.equal(configure(workspace, ['--pattern', 'src', '--coarse-command', command]).body.code, 'invalid_value');
  }
  assert.equal(configure(workspace, ['--pattern', 'src', '--coarse-command']).body.code, 'missing_argument');
  assert.equal(configure(workspace, ['--pattern', 'src', '--coarse-command', 'npm test', '--coarse-command', 'npm run other']).body.code, 'invalid_value');
  assert.equal(configure(workspace, ['--pattern', 'src', '--coarse-command', 'npm test', '--remove']).body.code, 'invalid_value');
  assert.equal(configure(workspace, ['--pattern', 'src', '--coarse-command', 'npm test', '--results', 'junit']).body.code, 'invalid_value');
  assert.equal(existsSync(testsPath(workspace)), false);
  const preview = configure(workspace, ['--pattern', 'src', '--coarse-command', 'npm test', '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(existsSync(testsPath(workspace)), false);
  assert.equal(configure(workspace, ['--pattern', 'src', '--command', 'runner {files} --out {junit}', '--results', 'junit']).status, 0);
  const before = readTests(workspace).entries[0];
  assert.equal(configure(workspace, ['--pattern', 'src', '--coarse-command', 'npm test -- --out {junit}']).status, 0);
  assert.deepEqual(readTests(workspace).entries[0], { ...before, coarse_command: 'npm test -- --out {junit}' });
  const bytes = readFileSync(testsPath(workspace), 'utf8');
  const mtime = statSync(testsPath(workspace)).mtimeMs;
  assert.deepEqual(configure(workspace, ['--pattern', 'src', '--coarse-command', 'npm test -- --out {junit}']).body.changes, []);
  assert.equal(statSync(testsPath(workspace)).mtimeMs, mtime);
  assert.equal(configure(workspace, ['--pattern', 'src', '--coarse-command', 'npm test']).body.code, 'invalid_value', 'preserved JUnit mode requires an output path');
  assert.equal(readFileSync(testsPath(workspace), 'utf8'), bytes);
  for (const entry of [
    { pattern: 'src', results: 'exit' },
    { pattern: 'src', results: 'exit', coarse_command: 42 },
    { pattern: 'src', results: 'exit', coarse_command: null },
    { pattern: 'src', results: 'exit', coarse_command: 'npm test {unknown}' },
    { pattern: 'src', results: 'exit', coarse_command: 'npm test', surprise: true },
    { pattern: 'src', results: 'junit', coarse_command: 'npm test' },
  ]) {
    writeFileSync(testsPath(workspace), JSON.stringify({ schema_version: '1.0', entries: [entry] }));
    assert.equal(run(workspace, ['test', 'configure']).body.code, 'unreadable_state', JSON.stringify(entry));
  }
});

// verifies: B-64c869dd, B-fb64c266, B-5c6dfed9
test('native whole-suite reports run once and mixed entries retain Node targeted obligations', (t) => {
  const workspace = initRepo(t, 'gdd-native-reports-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'native reports', '--outcome', 'whole reports checked', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  for (const file of ['cases/a.test.ts', 'cases/b.test.ts']) write(workspace, file, "import { test } from 'vitest'; test('external', () => {});\n");
  write(workspace, 'node.test.mjs', "import test from 'node:test';\n// verifies: none -- Independent Node fixture operation\ntest('supported', () => {});\n");
  write(workspace, 'report.cjs', `
    const fs = require('node:fs');
    const assert = require('node:assert/strict');
    const mode = process.argv[2];
    assert.equal(process.argv.length, mode === 'junit' ? 4 : 3);
    if (process.env.BAD_REPORT) console.log('unknown report');
    else if (mode === 'tap') console.log('TAP version 13\\nok 1 - first\\nok 2 - second\\n1..2');
    else fs.writeFileSync(process.argv[3], '<testsuite tests="2"><testcase name="first"/><testcase name="second"/></testsuite>');
  `);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  for (const mode of ['tap', 'junit']) {
    const command = `node report.cjs ${mode}` + (mode === 'junit' ? ' {junit}' : '');
    assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', '--coarse-command', command, '--results', mode]).status, 0);
    commit(workspace, 'native ' + mode);
    const result = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
    assert.equal(result.body.passed, true, JSON.stringify(result.body));
    assert.equal(result.body.groups.length, 2);
    assert.equal(result.body.groups[1].invocations.length, 1, 'whole report runs once for both configured files');
    assert.equal(result.body.groups[1].invocations[0].instances.filter(instance => instance.kind === 'test').length, 2);
    assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.code, 'test_selection_unavailable');
    assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], { BAD_REPORT: '1' }).body.passed, false);
  }
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', '--remove']).status, 0);
  rmSync(join(workspace, 'cases'), { recursive: true });
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--coarse-command', nodeReporterCommand.replace(' {files}', '')]).status, 0);
  commit(workspace, 'only supported Node configuration');
  const targeted = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(targeted.body.passed, true, JSON.stringify(targeted.body));
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']).body.code, 'coarse_run_unnecessary');
});

// verifies: B-64c869dd, B-f35d6733
test('explicit coarse goal runs execute unsupported configured suites without targeted claims', (t) => {
  const workspace = initRepo(t, 'gdd-coarse-goal-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, 'old.test.ts', "import { test } from 'vitest';\ntest('old', () => {});\n");
  write(workspace, 'node.test.mjs', "import test from 'node:test';\ntest('Node group', () => {});\n");
  write(workspace, 'fixtures/vendor/old.spec.ts', "import { test } from 'vitest';\ntest('vendored', () => {});\n");
  write(workspace, 'fixtures/sample.json', '{}\n');
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'unsupported runner', '--outcome', 'configured tests execute', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'cases.test.ts', "import { test } from 'vitest';\ntest('case', () => {});\n");
  write(workspace, 'fixtures/new.json', '{}\n');
  write(workspace, 'docs/reviews/retained.test.mjs.tap', 'retained TAP report\n');
  write(workspace, 'saved.test.ts.txt', 'retained text report\n');
  // A local executable models the runner process without requiring its package.
  write(workspace, 'runner.cjs', "require('node:fs').writeFileSync('executed.txt', JSON.stringify(process.argv.slice(2))); process.exit(Number(process.env.FIXTURE_EXIT || 0));\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', '--command', 'node runner.cjs {files}', '--results', 'exit']).status, 0);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'unsupported suite');
  assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.code, 'test_selection_unavailable');
  const preview = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(preview.body.mode, 'coarse');
  assert.deepEqual(preview.body.unconfigured, ['fixtures/new.json', 'fixtures/sample.json', 'fixtures/vendor/old.spec.ts']);
  assert.equal(preview.body.passed, null);
  assert.equal(existsSync(join(workspace, 'executed.txt')), false);
  assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
  const result = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.equal(result.body.passed, true);
  assert.equal(result.body.mode, 'coarse');
  assert.equal(result.body.tests, undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(workspace, 'executed.txt'))), ['cases.test.ts', 'old.test.ts'].map(file => join(realpathSync(workspace), file)));
  const record = readRun(workspace, result.body);
  assert.equal(record.kind, 'coarse');
  assert.equal(record.goal, goal);
  assert.deepEqual(record.unconfigured, preview.body.unconfigured);
  assert.equal(record.groups[0].completion, 'coarse');
  assert.deepEqual(record.groups[0].invocations[0].instances, []);
  assert.equal(record.groups.length, 2);
  assert.equal(record.groups[1].verdict, 'pass');
  assert.equal(record.groups[1].invocations[0].instances.some(instance => instance.title === 'Node group' && instance.outcome === 'pass'), true);
  const graph = JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json')));
  const evidence = graph.nodes.find(node => node.attributes.kind === 'test_run');
  assert.equal(evidence.attributes.mode, 'coarse');
  assert.match(evidence.title, /Coarse/);
  assert.equal(evidence.attributes.tests, undefined);
  assert.equal(parseTestRunRecord({ ...record, kind: 'unknown' }, processRoot).status, 'unreadable');
  for (const replacement of [{ goal: undefined }, { groups: [] }]) {
    assert.equal(parseTestRunRecord({ ...record, ...replacement }, processRoot).status, 'unreadable');
  }
  const failed = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], { FIXTURE_EXIT: '7' });
  assert.equal(failed.status, 1, JSON.stringify(failed.body));
  assert.equal(failed.body.passed, false);
  assert.equal(failed.body.groups[0].invocations[0].exit_code, 7);
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--mode', 'unknown']).body.code, 'invalid_value');
  for (const command of ['npm --workspace packages/web test -- {files}', 'npx vitest run {files}', 'npx jest --runInBand {files}', 'npx playwright test {files}']) {
    assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', '--command', command, '--results', 'exit']).status, 0);
    const dry = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--dry-run']);
    assert.equal(dry.status, 0, JSON.stringify(dry.body));
    assert.equal(dry.body.groups[0].invocations[0].command, expandCommand(command, { files: ['cases.test.ts', 'old.test.ts'].map(file => join(realpathSync(workspace), file)), titles: [] }));
  }
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--path', 'cases.test.ts']).body.code, 'invalid_value');
  assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--mode', 'targeted']).body.code, 'invalid_value');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', '--command', 'node runner.cjs {files}', '--results', 'tap']).status, 0);
  const malformed = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  assert.equal(malformed.status, 1, JSON.stringify(malformed.body));
  assert.equal(malformed.body.passed, false);
  assert.equal(malformed.body.groups[0].completion, 'unreadable');
});

// verifies: B-64c869dd, B-406fadd1
test('coarse file arguments survive workspace directory changes without rewriting configuration', (t) => {
  const workspace = initRepo(t, 'gdd-coarse-directory-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'workspace directory', '--outcome', 'configured files execute', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const files = ["packages/fonts/src/a space's {names} $file.test.cjs", 'packages/fonts/src/second.test.cjs'];
  for (const file of files) write(workspace, file, 'module.exports = "executed";\n');
  write(workspace, 'packages/fonts/runner.cjs', `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    assert.equal(process.cwd(), __dirname);
    const files = process.argv.slice(2);
    assert.equal(files.length, 2);
    for (const file of files) {
      assert.equal(path.isAbsolute(file), true, 'file arguments must survive a directory change');
      assert.equal(require(file), 'executed');
    }
    process.exit(Number(process.env.FIXTURE_EXIT || 0));
  `);
  const command = 'cd packages/fonts && node runner.cjs {literal_files}';
  assert.equal(configure(workspace, ['--pattern', '**/*.test.cjs', '--command', command, '--results', 'exit']).status, 0);
  commit(workspace, 'configured workspace suite');
  const configuration = readFileSync(testsPath(workspace), 'utf8');
  const preview = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(preview.body.passed, null);
  assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
  const result = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.equal(result.body.passed, true);
  const record = readRun(workspace, result.body);
  assert.equal(record.kind, 'coarse');
  assert.deepEqual(record.groups[0].invocations[0].files, files);
  assert.equal(record.groups[0].invocations[0].command, preview.body.groups[0].invocations[0].command);
  assert.deepEqual(record.groups[0].invocations[0].instances, []);
  const all = run(workspace, ['test', 'all']);
  assert.equal(all.body.passed, true, JSON.stringify(all.body));
  const failed = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], { FIXTURE_EXIT: '7' });
  assert.equal(failed.status, 1, JSON.stringify(failed.body));
  assert.equal(failed.body.passed, false);
  assert.equal(failed.body.groups[0].invocations[0].exit_code, 7);
  assert.equal(readFileSync(testsPath(workspace), 'utf8'), configuration);
});

// verifies: B-64c869dd
test('coarse goal preflight refuses empty, unconfigured and supported Node scopes', (t) => {
  const workspace = initRepo(t, 'gdd-coarse-preflight-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'coarse preflight', '--outcome', 'unsafe runs refuse', '--success', 'no empty pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  assert.equal(run(workspace, args).body.code, 'test_command_unconfigured');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  assert.equal(run(workspace, args).body.code, 'test_scope_empty');
  write(workspace, 'own.test.mjs', "import test from 'node:test';\ntest('own', () => {});\n");
  commit(workspace, 'Node suite');
  assert.equal(run(workspace, args).body.code, 'coarse_run_unnecessary');
  write(workspace, 'other.test.ts', "import { test } from 'vitest';\ntest('other', () => {});\n");
  commit(workspace, 'unconfigured suite');
  assert.equal(run(workspace, args).body.code, 'test_command_unconfigured');
  rmSync(join(workspace, 'other.test.ts'));
  write(workspace, 'fixtures/executable.test.json', '{}\n');
  commit(workspace, 'explicit executable fixture');
  assert.equal(run(workspace, args).body.code, 'test_command_unconfigured');
  assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
});

// verifies: B-64c869dd, B-b2f81460, B-48bb2bf9, B-53ccee58
test('coarse Node goals require unprovable registration selection and retain honest evidence', (t) => {
  const workspace = initRepo(t, 'gdd-coarse-node-source-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'baseline');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Fixture selection is unavailable.', '--defect', 'Fixture needs explicit suite evidence']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'Node registration fallback', '--outcome', 'unproved selection runs the suite explicitly', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Test gate regression fixture']).body.goal_id;
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Fixture criterion checked']).status, 0);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  const args = ['test', 'run', '--goal', goal];
  // An unproved registration form now runs whole (B-53ccee58); a bare carriage
  // return still keeps the file outside the scanner, so selection stays unavailable.
  const unproved = "import test from 'node:test';\nconst name = 'node:test';\nawait import(name);\ntest('actual case', () => {});\n";
  write(workspace, 'own.test.mjs', unproved);
  commit(workspace, 'unproved dynamic module load');
  const whole = run(workspace, [...args, '--dry-run']);
  assert.deepEqual(whole.body.whole_files?.map(row => row.path), ['own.test.mjs'], JSON.stringify(whole.body));
  assert.equal(run(workspace, [...args, '--mode', 'coarse', '--dry-run']).body.code, 'coarse_run_unnecessary');
  const source = "import test from 'node:test';\nconst marker = 1;\rtest('actual case', () => { if (process.env.FIXTURE_EXIT) throw Error('expected failure'); });\n";
  write(workspace, 'own.test.mjs', source);
  commit(workspace, 'unsplittable line terminator');
  assert.equal(run(workspace, [...args, '--dry-run']).body.code, 'test_selection_unavailable');
  const preview = run(workspace, [...args, '--mode', 'coarse', '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(preview.body.mode, 'coarse');
  assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
  const passed = run(workspace, [...args, '--mode', 'coarse']);
  assert.equal(passed.status, 0, JSON.stringify(passed.body));
  assert.equal(passed.body.passed, true);
  const record = readRun(workspace, passed.body);
  assert.equal(record.kind, 'coarse');
  assert.equal(record.dirty, false);
  const graph = JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json')));
  const evidence = graph.nodes.find(node => node.attributes?.run_id === passed.body.id);
  assert.equal(evidence.attributes.mode, 'coarse');
  assert.equal(evidence.attributes.tests, undefined);
  const close = () => run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json']);
  assert.equal(close().body.code, 'completion_not_satisfied');
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture independently checked']).status, 0);
  assert.equal(close().status, 0, JSON.stringify(close().body));
  const failed = run(workspace, [...args, '--mode', 'coarse'], { FIXTURE_EXIT: '1' });
  assert.equal(failed.status, 1, JSON.stringify(failed.body));
  assert.equal(failed.body.passed, false);
  assert.equal(close().body.code, 'targeted_run_failed');
  // A proved source switches back to targeted-only rather than retaining a waiver.
  write(workspace, 'own.test.mjs', "import test from 'node:test';\ntest('actual case', () => {});\n");
  commit(workspace, 'provable registrations');
  assert.equal(run(workspace, [...args, '--mode', 'coarse', '--dry-run']).body.code, 'coarse_run_unnecessary');
  assert.equal(run(workspace, args).body.passed, true);
  // Malformed metadata is a separate refusal, not selection uncertainty.
  write(workspace, 'own.test.mjs', "import test from 'node:test';\n// verifies: B-not-an-id\ntest('actual case', () => {});\n");
  commit(workspace, 'malformed metadata');
  assert.equal(run(workspace, [...args, '--mode', 'coarse']).body.code, 'anchor_malformed');
});
