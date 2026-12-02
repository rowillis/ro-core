// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function environment(home, extra = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_SUITE_LOCK_HELD;
  delete env.GDD_SUITE_WAIT_SECONDS;
  return { ...env, GDD_HOME: home, ...extra };
}

function parsed(stdout, stderr) {
  try { return JSON.parse(stdout); } catch { assert.fail(`not json:\n${stdout}\n${stderr}`); }
}

function gdd(workspace, home, args, extra = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", ...args], { encoding: "utf8", env: environment(home, extra) });
  return { status: result.status, body: parsed(result.stdout, result.stderr), stderr: result.stderr };
}

function gddAsync(workspace, home, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", ...args], { env: environment(home) });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, body: parsed(stdout, stderr), stderr }));
  });
}

function git(workspace, ...args) {
  return execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
}

/** A repository whose one configured suite sleeps, so two runs started together would overlap without the lock. */
function suiteRepo(t, prefix, sleep = "1") {
  const workspace = fixtureDir(prefix);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  git(workspace, "init", "--quiet");
  git(workspace, "config", "user.email", "a@b.com");
  git(workspace, "config", "user.name", "A");
  mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(join(workspace, "src/a.test.mjs"), "test\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "-m", "tests");
  const home = gddHome(t);
  const configured = gdd(workspace, home, ["test", "configure", "--approved-by", "Ada", "--pattern", "src", "--command", `sleep ${sleep} && true {files}`, "--results", "exit"]);
  assert.equal(configured.status, 0, JSON.stringify(configured.body));
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "-m", "configure tests");
  return workspace;
}

function gddHome(t) {
  const home = fixtureDir("gdd-home-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function storedRun(workspace, relativePath) {
  const stored = JSON.parse(readFileSync(join(workspace, relativePath), "utf8"));
  return isPackedFile(stored) ? unpackRecord(stored) : stored;
}

function runRecords(workspace) {
  const dir = join(workspace, ".gdd/test-runs");
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : [];
}

function holderRecord(overrides = {}) {
  return { host: hostname(), pid: process.pid, workspace: "/elsewhere/repo", goal_id: null, run_id: null,
    command: "test all", started_at: "2026-10-29T00:00:00.000Z", ...overrides };
}

function writeLock(home, value) {
  writeFileSync(join(home, "suite.lock"), typeof value === "string" ? value : JSON.stringify(value) + "\n");
}

/** Two runs started together, sharing one GDD_HOME, run one after the other; the later one waited. */
async function assertSerialized(first, second, home) {
  const [a, b] = await Promise.all([gddAsync(first, home, ["test", "all"]), gddAsync(second, home, ["test", "all"])]);
  assert.equal(a.status, 0, JSON.stringify(a.body));
  assert.equal(b.status, 0, JSON.stringify(b.body));
  const runs = [[first, a], [second, b]].map(([workspace, result]) => ({ result, record: storedRun(workspace, result.body.path) }))
    .sort((x, y) => Date.parse(x.record.started_at) - Date.parse(y.record.started_at));
  const [earlier, later] = runs;
  const earlierEnd = Date.parse(earlier.record.started_at) + earlier.record.duration_ms;
  assert.ok(earlierEnd <= Date.parse(later.record.started_at), `runs overlap: ${JSON.stringify(runs.map(run => [run.record.started_at, run.record.duration_ms]))}`);
  assert.ok(later.record.queued_ms > 0, JSON.stringify(later.record));
  assert.equal(later.result.body.queued_ms, later.record.queued_ms);
  assert.match(later.result.stderr, /waiting for the suite lock .* held by test all/);
  assert.equal(existsSync(join(home, "suite.lock")), false, "the lock is released once the run is recorded");
}

// verifies: B-4062f738
test("two test all runs in two worktrees sharing GDD_HOME run one after the other", async (t) => {
  const workspace = suiteRepo(t, "gdd-suite-worktree-");
  const other = fixtureDir("gdd-suite-worktree-b-");
  rmSync(other, { recursive: true, force: true });
  git(workspace, "worktree", "add", "--quiet", other);
  t.after(() => rmSync(other, { recursive: true, force: true }));
  await assertSerialized(workspace, other, gddHome(t));
});

// verifies: B-4062f738
test("a suite run from a second repository sharing GDD_HOME waits for the first", async (t) => {
  await assertSerialized(suiteRepo(t, "gdd-suite-repo-a-"), suiteRepo(t, "gdd-suite-repo-b-"), gddHome(t));
});

// verifies: B-4062f738
test("test all --no-wait refuses suite_busy naming the live holder and writes no run record", (t) => {
  const workspace = suiteRepo(t, "gdd-suite-busy-", "0");
  const home = gddHome(t);
  const holder = holderRecord();
  writeLock(home, holder);
  const refused = gdd(workspace, home, ["test", "all", "--no-wait"]);
  assert.notEqual(refused.status, 0);
  assert.equal(refused.body.code, "suite_busy", JSON.stringify(refused.body));
  for (const key of ["host", "pid", "workspace", "command"]) assert.equal(refused.body.details.holder[key], holder[key]);
  assert.deepEqual(runRecords(workspace), []);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "suite.lock"), "utf8")), holder, "a live holder's lock is left in place");
});

// verifies: B-4062f738
test("a lock whose holder pid on this host is gone is reclaimed and the run records the old holder", (t) => {
  const workspace = suiteRepo(t, "gdd-suite-reclaim-", "0");
  const home = gddHome(t);
  const gone = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const holder = holderRecord({ pid: Number(gone.stdout), goal_id: "GOAL-2026-10-crashed", run_id: "RUN-20261029T000000Z-0000abcd" });
  writeLock(home, holder);
  const ran = gdd(workspace, home, ["test", "all", "--no-wait"]);
  assert.equal(ran.status, 0, JSON.stringify(ran.body));
  const record = storedRun(workspace, ran.body.path);
  assert.deepEqual(record.reclaimed.holder, holder);
  assert.ok(Date.parse(record.reclaimed.at) > 0);
  assert.deepEqual(ran.body.reclaimed, record.reclaimed);
  assert.equal(existsSync(join(home, "suite.lock")), false);
});

// verifies: B-4062f738
test("a lock naming another host is never reclaimed and refuses suite_busy at the wait limit", (t) => {
  const workspace = suiteRepo(t, "gdd-suite-host-", "0");
  const home = gddHome(t);
  const holder = holderRecord({ host: `${hostname()}-elsewhere`, pid: 999999 });
  writeLock(home, holder);
  const refused = gdd(workspace, home, ["test", "all"], { GDD_SUITE_WAIT_SECONDS: "1" });
  assert.equal(refused.body.code, "suite_busy", JSON.stringify(refused.body));
  assert.deepEqual(refused.body.details.holder, holder);
  assert.match(refused.stderr, /waiting for the suite lock/);
  assert.deepEqual(runRecords(workspace), []);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "suite.lock"), "utf8")), holder);
});

// verifies: B-4062f738
test("a lock file that is not a holder record refuses suite_lock_unreadable naming its path and is left alone", (t) => {
  const workspace = suiteRepo(t, "gdd-suite-unreadable-", "0");
  const home = gddHome(t);
  const forms = ["{not json", "", "[]", JSON.stringify({ ...holderRecord(), extra: true }), JSON.stringify({ ...holderRecord(), pid: "12" }),
    JSON.stringify({ ...holderRecord(), started_at: "yesterday" })];
  for (const form of forms) {
    writeLock(home, form);
    const refused = gdd(workspace, home, ["test", "all", "--no-wait"]);
    assert.equal(refused.body.code, "suite_lock_unreadable", `${form}: ${JSON.stringify(refused.body)}`);
    assert.equal(refused.body.details.path, join(home, "suite.lock"));
    assert.equal(readFileSync(join(home, "suite.lock"), "utf8"), form);
  }
  assert.deepEqual(runRecords(workspace), []);
});

// verifies: B-4062f738
test("GDD_HOME and GDD_SUITE_WAIT_SECONDS outside their forms refuse invalid_value", (t) => {
  const workspace = suiteRepo(t, "gdd-suite-env-", "0");
  const home = gddHome(t);
  for (const value of ["relative/home", ""]) {
    const refused = gdd(workspace, value, ["test", "all"]);
    assert.equal(refused.body.code, "invalid_value", JSON.stringify(refused.body));
    assert.equal(refused.body.details.variable, "GDD_HOME");
  }
  for (const value of ["0", "1.5", "soon", "-3"]) {
    const refused = gdd(workspace, home, ["test", "all"], { GDD_SUITE_WAIT_SECONDS: value });
    assert.equal(refused.body.code, "invalid_value", JSON.stringify(refused.body));
    assert.equal(refused.body.details.variable, "GDD_SUITE_WAIT_SECONDS");
  }
  assert.deepEqual(runRecords(workspace), []);
});

// verifies: B-4062f738
test("a run started beneath the lock holder is part of that run and takes no lock", (t) => {
  const workspace = suiteRepo(t, "gdd-suite-nested-", "0");
  const home = gddHome(t);
  const holder = holderRecord();
  writeLock(home, holder);
  const ran = gdd(workspace, home, ["test", "all", "--no-wait"], { GDD_SUITE_LOCK_HELD: join(home, "suite.lock") });
  assert.equal(ran.status, 0, JSON.stringify(ran.body));
  assert.equal(storedRun(workspace, ran.body.path).queued_ms, undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "suite.lock"), "utf8")), holder, "the holder's lock is untouched");
});
