// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { withPath } from "./fakegit-fixture.mjs";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isTestCaseDeclaration, splitRepoJsTsFiles } from "../lib/anchors.mjs";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";
import { bindRuntimeResults, expandCommand } from "../lib/testruns.mjs";

// Direct selection tests model an ordinary controller process, outside the test child.
// governs: none
function sanitizeTestrunsEnv() {
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.GDD_CERTIFICATION_CONFIG;
}
// governs: none
const _testrunsEnvSanitized = sanitizeTestrunsEnv();

// governs: none
export const processRoot = fileURLToPath(new URL("../", import.meta.url));

// governs: none
export const nodeReporterCommand = `node --test --test-reporter=${expandCommand("{files}", { files: [pathToFileURL(join(processRoot, "lib/node-test-reporter.mjs")).href], titles: [] })} {files}`;

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export const SCANNED = [
  "other/d.test.mjs",
  "src/a.test.mjs",
  "src/b.test.mjs",
  "src/nested/c.test.mjs",
  "top.test.mjs",
];

// governs: none
export function initRepo(t, prefix) {
  const workspace = fixtureDir(prefix);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  if (process.platform === "win32") execFileSync("git", ["-C", workspace, "config", "core.longpaths", "true"]);
  return workspace;
}

// governs: none
export function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

// governs: none
export function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
}

// governs: none
export function run(workspace, args, extraEnv = {}, cwd = undefined, now = "2026-10-07T00:00:00Z") {
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  // A configured `node --test` must not inherit this file's own test run:
  // node skips a nested test run and exits 0, which would record a pass for
  // tests that never ran.
  const env = Object.prototype.hasOwnProperty.call(extraEnv, "PATH")
    ? withPath({ ...process.env, ...extraEnv }, extraEnv.PATH)
    : { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", env, cwd });
  let body;
  try {
    body = JSON.parse(result.stdout);
  } catch {
    assert.fail(`not json from: ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  }
  // This file tests the contract a goal keeps until it migrates to a registry.
  if (args[0] === "goal" && args[1] === "start" && result.status === 0) targetedRunGoal(workspace, body.goal_id);
  return { status: result.status, body };
}

// governs: none
export function reportedTests(body) {
  return body.groups.flatMap(group => group.invocations.flatMap(invocation => (invocation.instances ?? [])
    .filter(item => item.kind === "test").map(item => ({ ...item, result: item.outcome,
      path: item.binding.source?.path ?? item.location?.file ?? null, verifies: item.binding.source?.verifies ?? [] }))));
}

// B-53ccee58: a test file whose registrations cannot be proved, or whose
// selection a title filter cannot isolate, runs whole instead of refusing every
// goal's selection. A dry run lists it and runs nothing; a real run executes it
// whole, so a failure hidden from the analysis fails the run instead of disappearing.
// governs: none
export function assertRunsWhole(result, path, dryRun, failing, label = '') {
  const body = JSON.stringify(result.body);
  assert.equal(result.body.ok, true, label + body);
  assert.ok((result.body.whole_files ?? []).some(row => row.path === path), label + body);
  if (dryRun) assert.equal(result.body.passed, null, label + body);
  else if (failing === undefined) assert.equal(typeof result.body.passed, 'boolean', label + body);
  else {
    assert.equal(result.body.passed, !failing, label + body);
    assert.equal(result.status, failing ? 1 : 0, label + body);
  }
}

/** Files the selection analysis marked unproved, whether they run whole or are skipped. */
// governs: none
export function unprovedPaths(selection) {
  return [...(selection.whole_files ?? []), ...(selection.unproved_skipped ?? [])].filter(row => !row.proved).map(row => row.path);
}

// governs: none
export function testsPath(workspace) {
  return join(workspace, ".gdd/tests.json");
}

// governs: none
export function readTests(workspace) {
  return JSON.parse(readFileSync(testsPath(workspace), "utf8"));
}

/** A git repo with tracked test files, one non-test, one deleted, and one untracked. */
// governs: none
export function scannedRepo(t) {
  const workspace = initRepo(t, "gdd-testruns-");
  write(workspace, "src/a.test.mjs", "test\n");
  write(workspace, "src/b.test.mjs", "test\n");
  write(workspace, "src/nested/c.test.mjs", "test\n");
  write(workspace, "other/d.test.mjs", "test\n");
  write(workspace, "top.test.mjs", "test\n");
  write(workspace, "lib/note.mjs", "not a test\n");
  write(workspace, "src/gone.test.mjs", "gone\n");
  commit(workspace, "tests");
  rmSync(join(workspace, "src/gone.test.mjs"));
  write(workspace, "src/untracked.test.mjs", "untracked\n");
  return workspace;
}

// governs: none
export function configure(workspace, args) {
  return run(workspace, ["test", "configure", "--approved-by", "Ada", ...args]);
}

// governs: none
export function auditCases(workspace, files) {
  const { splits } = splitRepoJsTsFiles(workspace, files);
  let count = 0;
  for (const split of splits.values()) {
    for (const decl of split.declarations) if (isTestCaseDeclaration(decl)) count += 1;
  }
  return count;
}

/** The logical record in a stored run file's text, packed or plain. */
// governs: none
export function logicalRecord(text) {
  const stored = JSON.parse(text);
  return isPackedFile(stored) ? unpackRecord(stored) : stored;
}

// governs: none
export function readRun(workspace, body) {
  const stored = JSON.parse(readFileSync(join(workspace, body.path), "utf8"));
  return isPackedFile(stored) ? unpackRecord(stored) : stored;
}

// governs: none
export function headCommit(workspace) {
  return execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

// governs: none
export const PASSING_TEST = `import test from "node:test";
test("one", () => {});
test("two", () => {});
function helper() { return 1; }
`;

// governs: none
export function bindCompleteResults(workspace, files, registrations, points, options = { report_validity: "valid", completion: "complete" }) {
  return bindRuntimeResults(workspace, files, registrations, points, options);
}

/** The stored test run ids, to show a dry run stored none. */
// governs: none
export function testRunIds(workspace) {
  const path = join(workspace, '.gdd/test-runs');
  return existsSync(path) ? readdirSync(path).sort() : [];
}
