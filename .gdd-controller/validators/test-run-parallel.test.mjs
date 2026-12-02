// Process designer: Rodney Willis
// A goal test run's per-file invocations run side by side: the same record,
// registry moves and log as a one-at-a-time run, in a fraction of the wall time,
// and a concurrency it cannot read refuses before any test runs.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runShells, shellQuote, testJobs } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const pool = fileURLToPath(new URL("../lib/run-pool.mjs", import.meta.url));
const NOW = "2026-11-20T00:00:00Z";
const REPORTED = `node --test --test-reporter=${new URL("../lib/node-test-reporter.mjs", import.meta.url).href} --test-name-pattern={names} {files}`;
const FILES = ["one", "two", "three", "four"];
const SLEEP_MS = 1500;

function gdd(workspace, args, extraEnv = {}) {
  const env = { ...process.env, GDD_HOME: join(workspace, ".gdd-home"), ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  if (!("GDD_TEST_JOBS" in extraEnv)) delete env.GDD_TEST_JOBS;
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args], { encoding: "utf8", env });
  let body;
  try { body = JSON.parse(result.stdout); } catch { assert.fail(`not json from ${args.join(" ")}\n${result.stdout}\n${result.stderr}`); }
  return { status: result.status, body };
}

function ok(workspace, args, extraEnv) {
  const result = gdd(workspace, args, extraEnv);
  assert.equal(result.status, 0, `${args.join(" ")}: ${JSON.stringify(result.body).slice(0, 1500)}`);
  return result.body;
}

function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

function git(workspace, ...args) {
  return execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" });
}

function commit(workspace, message) {
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "-m", message);
}

/** Each file sleeps, passes "<name> passes" and fails "<name> fails", optionally recording timing intervals. */
function testFile(name) {
  return `import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const pause = () => new Promise((resolve) => setTimeout(resolve, ${SLEEP_MS}));
test("${name} passes", async () => {
  const started = Date.now();
  await pause();
  const finished = Date.now();
  if (process.env.GDD_PARALLEL_TIMING_DIR) {
    writeFileSync(join(process.env.GDD_PARALLEL_TIMING_DIR, "${name}.json"), JSON.stringify({ started, finished }));
  }
  assert.equal(1, 1);
});
test("${name} fails", () => { assert.equal("${name}", "nothing"); });
`;
}

/** A registry goal over four test files, every case PENDING and committed. */
function registryFixture(t) {
  const workspace = fixtureDir("gdd-parallel-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  git(workspace, "init", "--quiet", "--initial-branch=main");
  git(workspace, "config", "user.email", "a@b.com");
  git(workspace, "config", "user.name", "A");
  ok(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nexport const value = 1;\n");
  for (const name of FILES) write(workspace, `test/${name}.test.mjs`, testFile(name));
  write(workspace, ".gitignore", ".gdd-home/\n");
  ok(workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "A Person"]);
  commit(workspace, "base");
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture has a defect.", "--defect", "fixture defect"]).behavior_id;
  const goal = ok(workspace, ["goal", "start", "--title", "parallel fixture", "--outcome", "the registry runs", "--success", "it runs", "--from-defect", behavior,
    "--input-form", "none|Fixture accepts no external input forms", "--technical", "Controller regression fixture without a user-facing outcome"]).goal_id;
  const path = join(workspace, ".gdd/goals", goal, "goal.json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.test_registry_required = true;
  delete record.targeted_run_required;
  writeFileSync(path, JSON.stringify(record, null, 2) + "\n");
  const tests = FILES.flatMap((name) => ["--test", `test/${name}.test.mjs::${name} passes`, "--test", `test/${name}.test.mjs::${name} fails`]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, ...tests]);
  commit(workspace, "selection");
  return { workspace, goal };
}

function statuses({ workspace, goal }) {
  const registry = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "registry.json"), "utf8"));
  return Object.fromEntries(registry.entries.map((item) => [item.identity.title, [item.status, item.history.at(-1).cause]]));
}

/** The files the run log names, in the order it names them. */
function loggedFiles({ workspace }, runId) {
  const log = readFileSync(join(workspace, ".gdd/test-runs", `${runId}.log`), "utf8");
  return [...log.matchAll(/^# .*?test\/(\w+)\.test\.mjs/gm)].map((match) => match[1]);
}

/** What a run record says about each invocation: its files, exit, verdict and every instance's title and outcome. */
function recordedInvocations({ workspace }, runId) {
  const stored = JSON.parse(readFileSync(join(workspace, ".gdd/test-runs", `${runId}.json`), "utf8"));
  const record = stored.body ?? stored;
  return record.groups.flatMap((group) => group.invocations).map((item) => ({ files: item.files, exit_code: item.exit_code, signal: item.signal,
    verdict: item.verdict, instances: item.instances.map((instance) => [instance.title, instance.outcome, instance.kind]) }));
}

function runFiles({ workspace }) {
  const folder = join(workspace, ".gdd/test-runs");
  return existsSync(folder) ? readdirSync(folder).filter((name) => /^RUN-.*\.json$/.test(name)) : [];
}

// verifies: B-c8117655
test("a registry run's per-file invocations run side by side and record what a one-at-a-time run records", (t) => {
  const serial = registryFixture(t);
  const parallel = registryFixture(t);
  const serialTimingDir = fixtureDir("gdd-parallel-timing-");
  const parallelTimingDir = fixtureDir("gdd-parallel-timing-");
  t.after(() => {
    rmSync(serialTimingDir, { recursive: true, force: true });
    rmSync(parallelTimingDir, { recursive: true, force: true });
  });

  const serialStart = Date.now();
  const one = gdd(serial.workspace, ["test", "run", "--goal", serial.goal], { GDD_TEST_JOBS: "1", GDD_PARALLEL_TIMING_DIR: serialTimingDir });
  const serialMs = Date.now() - serialStart;
  const many = gdd(parallel.workspace, ["test", "run", "--goal", parallel.goal], { GDD_TEST_JOBS: String(FILES.length), GDD_PARALLEL_TIMING_DIR: parallelTimingDir });

  // Each file has a failing case, so both runs fail and score the same way.
  assert.equal(one.body.passed, false, JSON.stringify(one.body).slice(0, 800));
  assert.equal(many.body.passed, false, JSON.stringify(many.body).slice(0, 800));
  const expected = Object.fromEntries(FILES.flatMap((name) => [[`${name} passes`, ["PASS", "run_pass"]], [`${name} fails`, ["FAIL", "run_fail"]]]));
  assert.deepEqual(statuses(serial), expected);
  assert.deepEqual(statuses(parallel), expected);

  // The log lists the invocations in the same sequence order either way.
  assert.deepEqual(loggedFiles(serial, one.body.id), FILES);
  assert.deepEqual(loggedFiles(parallel, many.body.id), FILES);

  // The run records agree on every invocation's files, exit, verdict and instances.
  const serialRecorded = recordedInvocations(serial, one.body.id);
  const parallelRecorded = recordedInvocations(parallel, many.body.id);
  assert.equal(serialRecorded.length, FILES.length);
  assert.ok(serialRecorded.every((item) => item.verdict === "fail" && item.instances.length === 2), JSON.stringify(serialRecorded).slice(0, 800));
  assert.deepEqual(parallelRecorded, serialRecorded);

  // Four files that each sleep finish in about one sleep side by side, not four.
  const readIntervals = (dir) => FILES.map((name) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")));
  const span = (rows) => Math.max(...rows.map((row) => row.finished)) - Math.min(...rows.map((row) => row.started));
  const maxConcurrent = (rows) => {
    const events = [];
    for (const row of rows) events.push([row.started, 1], [row.finished, -1]);
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let active = 0;
    let peak = 0;
    for (const [, delta] of events) {
      active += delta;
      if (active > peak) peak = active;
    }
    return peak;
  };
  const serialRows = readIntervals(serialTimingDir);
  const parallelRows = readIntervals(parallelTimingDir);
  const serialSpan = span(serialRows);
  const parallelSpan = span(parallelRows);
  assert.ok(serialMs >= FILES.length * SLEEP_MS, `one at a time took ${serialMs} ms`);
  assert.ok(serialSpan >= FILES.length * SLEEP_MS - 100, `serial invocation span took ${serialSpan} ms`);
  assert.equal(maxConcurrent(serialRows), 1, `expected strictly serial execution: ${JSON.stringify(serialRows)}`);
  assert.ok(maxConcurrent(parallelRows) >= 2, `expected concurrent execution: ${JSON.stringify(parallelRows)}`);
  assert.ok(parallelSpan < serialSpan - (FILES.length - 2) * SLEEP_MS, `side by side invocation span took ${parallelSpan} ms against ${serialSpan} ms serial`);
});

// verifies: B-c8117655
test("a GDD_TEST_JOBS that is not a positive whole number refuses before any test runs", (t) => {
  const fixture = registryFixture(t);
  for (const value of ["0", "04", "-1", "1.5", "two", " 2", "2 "]) {
    const refused = gdd(fixture.workspace, ["test", "run", "--goal", fixture.goal], { GDD_TEST_JOBS: value });
    assert.equal(refused.body.code, "invalid_value", `${JSON.stringify(value)}: ${JSON.stringify(refused.body).slice(0, 400)}`);
    assert.equal(refused.body.details.variable, "GDD_TEST_JOBS");
  }
  assert.deepEqual(runFiles(fixture), []);
  assert.ok(Object.values(statuses(fixture)).every(([status]) => status === "PENDING"));

  assert.equal(testJobs("3"), 3);
  assert.ok(testJobs(undefined) >= 1);
  assert.equal(testJobs(""), testJobs(undefined));
});

// verifies: B-c8117655
test("a malformed GDD_TEST_JOBS refuses test run, test all, and release verify including --dry-run before execution", (t) => {
  const fixture = registryFixture(t);
  const rel = ok(fixture.workspace, ["release", "create", "--name", "Parallel release", "--goal", fixture.goal]);
  commit(fixture.workspace, "release");
  for (const value of ["0", "04", "-1", "1.5", "two", " 2", "2 ", "99999999999999999"]) {
    for (const args of [
      ["test", "run", "--goal", fixture.goal, "--dry-run"],
      ["test", "run", "--goal", fixture.goal],
      ["test", "all"],
      ["test", "all", "--dry-run"],
      ["test", "all", "--rerun-failed", "--dry-run"],
      ["release", "verify", "--release", rel.release_id, "--summary", "check", "--dry-run"],
      ["release", "verify", "--release", rel.release_id, "--summary", "check"],
    ]) {
      const refused = gdd(fixture.workspace, args, { GDD_TEST_JOBS: value });
      assert.equal(refused.status, 1, `${args.join(" ")} GDD_TEST_JOBS=${value}: ${JSON.stringify(refused.body)}`);
      assert.equal(refused.body.code, "invalid_value", `${args.join(" ")} GDD_TEST_JOBS=${value}: ${JSON.stringify(refused.body)}`);
      assert.equal(refused.body.details?.variable, "GDD_TEST_JOBS");
    }
  }
  assert.deepEqual(runFiles(fixture), []);

  // Also verify fail-fast happens before list_command execution on a non-registry goal
  const marker = join(fixture.workspace, ".gdd-test-jobs-list-marker");
  const listScript = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); console.log("suite::1::listed");`;
  const listCmd = `${shellQuote(process.execPath)} -e ${shellQuote(listScript)} {files}`;
  ok(fixture.workspace, ["test", "configure", "--pattern", "test/*.test.mjs", "--list-command", listCmd, "--list-format", "gdd-list", "--comment", "//", "--command", `${shellQuote(process.execPath)} -e "process.exit(0)" {junit} {ids}`, "--results", "junit", "--approved-by", "A Person"]);
  commit(fixture.workspace, "list command config");
  const listedGoal = ok(fixture.workspace, ["goal", "start", "--title", "listed fixture", "--outcome", "listed goal runs", "--success", "it runs", "--legacy-source", "fixture", "--approved-by", "A Person"]).goal_id;
  const listedGoalPath = join(fixture.workspace, ".gdd/goals", listedGoal, "goal.json");
  const listedGoalJson = JSON.parse(readFileSync(listedGoalPath, "utf8"));
  delete listedGoalJson.test_registry_required;
  listedGoalJson.targeted_run_required = true;
  writeFileSync(listedGoalPath, JSON.stringify(listedGoalJson, null, 2) + "\n");
  commit(fixture.workspace, "listed goal");
  const listRefused = gdd(fixture.workspace, ["test", "run", "--goal", listedGoal, "--dry-run"], { GDD_TEST_JOBS: "0" });
  assert.equal(listRefused.status, 1);
  assert.equal(listRefused.body.code, "invalid_value");
  assert.equal(listRefused.body.details?.variable, "GDD_TEST_JOBS");
  assert.equal(existsSync(marker), false, "list_command must not execute when GDD_TEST_JOBS is malformed");
});

// verifies: B-c8117655
test("runShells runs commands side by side, each into its own files, and returns their ends in the order given", (t) => {
  const workspace = fixtureDir("gdd-run-shells-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const nodeBin = shellQuote(process.execPath);
  const jobs = [0, 3, 0].map((code, index) => {
    const timingPath = join(workspace, `${index}.timing.json`);
    const script = `const fs = require("node:fs"); const started = Date.now(); process.stdout.write("out ${index}"); process.stderr.write("err ${index}"); setTimeout(() => { fs.writeFileSync(${JSON.stringify(timingPath)}, JSON.stringify({ started, finished: Date.now() })); process.exit(${code}); }, 1500);`;
    return {
      command: `${nodeBin} -e ${shellQuote(script)}`,
      stdoutPath: join(workspace, `${index}.out`),
      stderrPath: join(workspace, `${index}.err`),
      timingPath,
    };
  });
  const ends = runShells(workspace, jobs, 3);
  const rows = jobs.map((job) => JSON.parse(readFileSync(job.timingPath, "utf8")));
  const events = rows.flatMap((row) => [[row.started, 1], [row.finished, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0;
  let peak = 0;
  for (const [, delta] of events) {
    active += delta;
    if (active > peak) peak = active;
  }
  const span = Math.max(...rows.map((row) => row.finished)) - Math.min(...rows.map((row) => row.started));
  assert.ok(peak >= 2, `expected concurrent runShells execution, got peak=${peak}: ${JSON.stringify(rows)}`);
  assert.ok(span < 3 * 1500 - 1000, `three 1.5s commands ran one at a time (span=${span}ms): ${JSON.stringify(rows)}`);
  assert.deepEqual(ends, [{ exit_code: 0, signal: null }, { exit_code: 3, signal: null }, { exit_code: 0, signal: null }]);
  jobs.forEach((job, index) => {
    assert.equal(readFileSync(job.stdoutPath, "utf8"), `out ${index}`);
    assert.equal(readFileSync(job.stderrPath, "utf8"), `err ${index}`);
  });
});

// verifies: B-c8117655
test("run-pool runs nothing and exits 2 on a request it does not recognize", (t) => {
  const workspace = fixtureDir("gdd-run-pool-");
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const marker = join(workspace, "ran");
  const job = { file: process.execPath, args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`], stdout: join(workspace, "o"), stderr: join(workspace, "e") };
  for (const request of ["not json", "[]", JSON.stringify({ cwd: workspace, limit: 0, jobs: [job] }),
    JSON.stringify({ cwd: workspace, limit: 2, jobs: [{ ...job, args: "-c touch" }] }), JSON.stringify({ limit: 2, jobs: [job] })]) {
    const result = spawnSync(process.execPath, [pool], { input: request, encoding: "utf8" });
    assert.equal(result.status, 2, `${request}: ${result.stderr}`);
    assert.equal(result.stdout, "");
  }
  assert.equal(existsSync(marker), false);
});

// verifies: B-c8117655
test("a later invocation that refuses before anything runs leaves no earlier invocation's scratch folder behind", async (t) => {
  const fixture = registryFixture(t);
  const processRoot = dirname(controller);
  const copy = fixtureDir("gdd-parallel-code-");
  const scratch = fixtureDir("gdd-parallel-scratch-");
  t.after(() => { rmSync(copy, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); });
  cpSync(join(processRoot, "lib"), join(copy, "lib"), { recursive: true });
  const path = join(copy, "lib/testruns.mjs");
  const guard = '      if (selection && !listed && !(selection.registry && entry.results === "exit")) {';
  const code = readFileSync(path, "utf8");
  assert.ok(code.includes(guard));
  // The second invocation's pre-run recheck refuses, after the first was prepared and deferred.
  writeFileSync(path, code.replace(guard, `      if (++globalThis.__parallelPrepared === 2) throw Object.assign(new Error("refused"), { code: "test_selection_unavailable" });\n${guard}`));
  const { runAllTests, testRegistrationsIn } = await import(pathToFileURL(path));
  const saved = { TMPDIR: process.env.TMPDIR, GDD_TEST_JOBS: process.env.GDD_TEST_JOBS, NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT };
  process.env.TMPDIR = scratch;
  process.env.GDD_TEST_JOBS = "4";
  delete process.env.NODE_TEST_CONTEXT;
  globalThis.__parallelPrepared = 0;
  try {
    const selection = { tests: testRegistrationsIn(fixture.workspace, FILES.map((name) => `test/${name}.test.mjs`)).registrations };
    assert.throws(() => runAllTests(fixture.workspace, processRoot, { selection, now: new Date().toISOString() }), { code: "test_selection_unavailable" });
    assert.equal(globalThis.__parallelPrepared, 2);
    assert.deepEqual(readdirSync(scratch).filter((name) => name.startsWith("gdd-test-output-")), []);
  } finally {
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    delete globalThis.__parallelPrepared;
  }
});
