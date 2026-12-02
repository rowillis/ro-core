// Process designer: Rodney Willis
// `scripts/certify.sh` driven with fake `codex`/`claude`/`grok`/`copilot`
// executables on PATH (or a fake copilot at the `gh copilot` download path
// under a scratch HOME): the ladder is walked in order, a rung that exits
// non-zero is passed over, a rung that answers -- PASS or FAIL -- ends the
// search, and no rung answering exits 1.
import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import { helperOnPosix } from "./certify-script-fixture.mjs";
import { childRunning, hostSandboxSkip } from "./process-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { createServer } from "node:http";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostPlatformAdapter } from "../lib/platform.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const script = fileURLToPath(new URL("../scripts/certify.sh", import.meta.url));

// A marker file a child writes exists before its bytes land, so every
// readiness wait here asks for size instead of existence: a reader that takes
// first sight as readiness gets "", and "" is neither a path nor a pid.
function holdsBytes(path) {
  try {
    return statSync(path).size > 0;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// Only ChildProcess objects returned by our launches confer teardown authority.
const launchedChildren = new Set();
const childExits = new WeakMap();

function launch(command, args, options = {}) {
  assert.equal(interrupting, false, "Cannot launch after interruption begins");
  const child = spawn(command, args, options);
  launchedChildren.add(child);
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (status, signal) => resolve({ status, signal }));
  });
  childExits.set(child, exited);
  // Polling callers may not await the result until their readiness assertion.
  exited.catch(() => {});
  child.once("exit", () => launchedChildren.delete(child));
  child.once("error", () => launchedChildren.delete(child));
  return child;
}

async function terminate(child) {
  if (launchedChildren.has(child) && child.exitCode === null && child.signalCode === null) {
    if (process.platform === "win32") {
      spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  }
  await childExits.get(child);
}

async function terminateChildren() {
  await Promise.all([...launchedChildren].map(terminate));
}

afterEach(terminateChildren);
after(terminateChildren);
let interrupting = false;
for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143]]) {
  process.on(signal, async () => {
    if (interrupting) return;
    interrupting = true;
    try {
      await terminateChildren();
      process.exit(status);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  });
}

function collect(child) {
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const result = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
  result.catch(() => {});
  return result;
}

// Child runs always exclude this prefix, including harness checks themselves.
const CHILD_REGRESSION = "certify child-runner regression:";

// Refuse unavailable or malformed inspection rather than claiming no leaks.
function childProcessRows(inspect = spawnSync) {
  if (process.platform === "win32" && inspect === spawnSync) {
    const script = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{N='CreationDate';E={if($_.CreationDate){$_.CreationDate.ToString('o')}else{''}}},CommandLine | ConvertTo-Json -Compress";
    const result = inspect("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    const parsed = result.stdout.trim() ? JSON.parse(result.stdout) : [];
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((row) => ({
      pid: Number(row.ProcessId),
      parent: Number(row.ParentProcessId),
      group: Number(row.ProcessId),
      state: "R",
      started: String(row.CreationDate || "win32"),
      command: String(row.CommandLine || ""),
    }));
  }
  const result = inspect("ps", ["-axo", "pid=,ppid=,pgid=,stat=,lstart=,command="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split("\n").filter((row) => row.trim()).map((row) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/.exec(row);
    assert.ok(match, `Unrecognized ps row: ${row}`);
    return { pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), state: match[4], started: match[5].replace(/\s+/g, " "), command: match[6] };
  });
}

function childProcessOwnership(rootPid, inspect = childProcessRows, kill = process.kill, matchCommand = null) {
  const groups = new Set();
  const descendants = new Map();
  let initialized = false;
  const observe = () => {
    const rows = inspect();
    const current = new Map(rows.map((row) => [row.pid, row]));
    if (!initialized) {
      const root = current.get(rootPid);
      if (root) descendants.set(root.pid, root.started);
      initialized = true;
    }
    // A numeric PID is not durable ownership. Drop missing/reused identities
    // before discovering children so an unrelated replacement cannot qualify.
    for (const [pid, started] of descendants) {
      if (current.get(pid)?.started !== started) descendants.delete(pid);
    }
    if (process.platform === "win32" && matchCommand) {
      for (const row of rows) {
        if (!descendants.has(row.pid) && !row.state.startsWith("Z") && matchCommand(row.command)) {
          descendants.set(row.pid, row.started);
        }
      }
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const row of rows) {
        if (!descendants.has(row.pid) && descendants.has(row.parent) && !current.get(row.parent).state.startsWith("Z")) {
          descendants.set(row.pid, row.started);
          changed = true;
        }
      }
    }
    for (const row of rows) {
      if (descendants.has(row.pid) && row.pid === row.group) groups.add(row.group);
    }
    return rows;
  };
  observe();
  const signalGroups = (signal) => {
    // Refresh for *each* signal: TERM may have reaped everything before KILL.
    const rows = observe();
    const live = rows.filter((row) => !row.state.startsWith("Z"));
    const protectedGroups = new Set(rows.filter((row) => row.pid === process.pid || row.pid === process.ppid).map((row) => row.group));
    const signaled = new Set();
    for (const row of live.filter((entry) => descendants.has(entry.pid))) {
      assert.ok(row.pid > 0 && row.pid !== process.pid && row.pid !== process.ppid);
      if (process.platform === "win32" && kill === process.kill && signal === "SIGKILL") {
        if (signaled.has(row.pid)) continue;
        signaled.add(row.pid);
        spawnSync("taskkill.exe", ["/PID", String(row.pid), "/T", "/F"], { stdio: "ignore" });
        continue;
      }
      const wholeGroup = row.group > 0 && row.group !== process.pid && row.group !== process.ppid
        && groups.has(row.group) && !protectedGroups.has(row.group)
        && live.filter((entry) => entry.group === row.group).every((entry) => descendants.has(entry.pid));
      const target = wholeGroup ? -row.group : row.pid;
      if (signaled.has(target)) continue;
      signaled.add(target);
      try { kill(target, signal); } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
  };
  return { observe, signalGroups, descendants };
}

/**
 * Removes `path` while another process may still be writing into it. rmSync's own retries repeat only
 * the final rmdir and never delete entries added after its first pass, so a writer that outlives that
 * pass defeats all of them; this repeats the whole removal until it succeeds or ten seconds pass.
 */
async function removeWhileWritten(path, limit = 10_000) {
  const deadline = Date.now() + limit;
  for (;;) {
    try { return rmSync(path, { recursive: true, force: true }); }
    catch (error) {
      if (!["ENOTEMPTY", "EBUSY", "EPERM"].includes(error.code) || Date.now() >= deadline) throw error;
      await delay(50);
    }
  }
}

// Assertions precede cleanup, even on failure or stall. Observed descendants
// support assertions; only the registered runner PID grants signal authority.
// `timeout` is a stall window, not a wall-clock limit: it restarts whenever the
// child writes output (each finished test reports), so a slow but progressing
// suite under full-suite load passes while a silent, hung child still fails.
// The window is wide because the child spawns real shells: its slowest test
// takes about twelve seconds on an idle machine, and the whole suite runs this
// file beside eight other test processes all doing the same, so a single child
// test can take minutes of wall clock while still progressing. A genuinely hung
// child writes nothing at all, so it still fails -- only later.
async function withChildRunner({ args = [], env = {}, timeout = 300_000,
  file = fileURLToPath(import.meta.url) } = {}, action) {
  // Refuse before provoking a process tree we cannot observe for cleanup.
  childProcessRows();
  const tmp = fixtureDir("gdd-certify-child-");
  const childEnv = { ...process.env, ...env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, GDD_CERTIFY_CHILD_RUN: "1" };
  delete childEnv.NODE_TEST_CONTEXT;
  const child = launch(process.execPath, ["--test", ...args, "--test-skip-pattern", `^${CHILD_REGRESSION}`, file], {
    env: childEnv, detached: true, windowsHide: true,
  });
  const { observe, descendants } = childProcessOwnership(child.pid);
  let stdout = "", stderr = "";
  let progress = () => {};
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; progress(); });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; progress(); });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    // Exit does not wait for pipes inherited by leaked descendants to close.
    child.once("exit", (status, signal) => resolve({ status, signal }));
  });
  // A spawn failure must remain handled even when the callback is polling.
  exited.catch(() => {});
  const processes = () => {
    const rows = observe();
    const needles = [tmp.replace(/\\/g, "/").toLowerCase()];
    try {
      const ready = readFileSync(join(tmp, "probe.ready"), "utf8").trim().replace(/\\/g, "/").toLowerCase();
      if (ready) needles.push(ready, ready.split("/").pop());
    } catch {}
    return rows.filter((row) => {
      if (row.state.startsWith("Z")) return false;
      const cmd = row.command.replace(/\\/g, "/").toLowerCase();
      return needles.some((needle) => needle && cmd.includes(needle));
    });
  };
  const pollMs = process.platform === "win32" ? 50 : 20;
  const waitForProbe = async () => {
    // probe.ready names the fixture root the caller reads; existsSync turns
    // true the moment the file is created, so wait for its bytes.
    while (!holdsBytes(join(tmp, "probe.ready"))) {
      abort.signal.throwIfAborted();
      if (process.platform !== "win32") processes();
      assert.equal(child.exitCode, null, `Child exited before probe readiness: ${stderr}`);
      assert.equal(child.signalCode, null, "Child was signaled before probe readiness");
      await delay(pollMs);
    }
    const rows = processes();
    for (const name of ["provider", "grandchild"]) {
      const text = readFileSync(join(tmp, `${name}.pid`), "utf8").trim();
      assert.match(text, /^[1-9]\d*$/);
      const pid = Number(text);
      if (process.platform !== "win32") {
        assert.ok(descendants.has(pid), `${name} is not an observed child of this runner`);
        assert.ok(rows.some((row) => row.pid === pid), `${name} is absent from the isolated TMPDIR`);
      } else if (name === "provider") {
        assert.ok(rows.some((row) => row.pid === pid), `${name} is absent from the isolated TMPDIR`);
      }
      assert.ok(childRunning(pid), `${name} did not start`);
    }
  };
  let deadline;
  const expired = new Promise((_, reject) => {
    const arm = () => {
      clearTimeout(deadline);
      // The stdout tail names the last test the child reported before the stall.
      deadline = setTimeout(() => reject(new Error(`Child runner stalled for ${timeout}ms with no output: ${stderr}\nlast stdout: ${stdout.slice(-2_000)}`)), timeout);
    };
    progress = arm;
    arm();
  });
  const abort = new AbortController();
  let result, failed = false, failure;
  try {
    result = await Promise.race([action({ child, tmp, exited, processes, waitForProbe,
      signal: abort.signal, output: () => ({ stdout, stderr }) }), expired]);
  } catch (error) {
    failed = true;
    failure = error;
  }
  // Late output must not re-arm the stall timer after teardown begins.
  progress = () => {};
  clearTimeout(deadline);
  abort.abort();
  let teardownFailed = false, teardownFailure;
  // Signal the recorded runner only; its file process reaps certify.sh.
  try {
    await terminate(child);
  } catch (error) {
    teardownFailed = true;
    teardownFailure = error;
  }
  try {
    await removeWhileWritten(tmp);
  } catch (error) {
    if (!teardownFailed) { teardownFailed = true; teardownFailure = error; }
  }
  child.stdout.destroy();
  child.stderr.destroy();
  // An assertion failure from the action names a surviving stand-in; a teardown
  // error must not mask it.
  if (failed) throw failure;
  if (teardownFailed) throw teardownFailure;
  return result;
}

// verifies: none -- Checks the test harness's recorded ChildProcess lifecycle.
test(`${CHILD_REGRESSION} registered launches await TERM cleanup and forget exited children`, async () => {
  const child = launch(process.execPath, ["-e", `
    process.on('SIGTERM', () => setTimeout(() => { console.log('reaped'); process.exit(0); }, 100));
    console.log('ready');
    setInterval(() => {}, 1000);
  `]);
  const result = collect(child);
  await new Promise((resolve) => child.stdout.once("data", resolve));
  assert.ok(launchedChildren.has(child));
  await terminate(child);
  assert.equal(launchedChildren.has(child), false);
  const done = await result;
  if (process.platform === "win32") assert.ok(done.signal === "SIGTERM" || done.status === 1);
  else assert.match(done.stdout, /reaped/);
  // A repeated teardown has no authority to signal an exited/reused PID.
  child.kill = () => assert.fail("Exited child was signaled again");
  await terminate(child);
});

// verifies: none -- Checks that spawn failures remain observable and leave no registry entry.
test(`${CHILD_REGRESSION} registered launches report spawn errors and nonzero exits`, async () => {
  const missing = launch(join(fixtureDir("gdd-child-harness-"), "absent"), []);
  await assert.rejects(collect(missing), { code: "ENOENT" });
  assert.equal(launchedChildren.has(missing), false);
  const failed = launch(process.execPath, ["-e", "console.error('failed'); process.exit(7)"]);
  const result = await collect(failed);
  assert.equal(result.status, 7);
  assert.match(result.stderr, /failed/);
  assert.equal(launchedChildren.has(failed), false);
});

// verifies: none -- Checks the child-runner harness environment and recursion guard.
test(`${CHILD_REGRESSION} isolates the native runner and excludes regression cases`, async () => {
  const source = join(fixtureDir("gdd-child-harness-"), "runner.test.mjs");
  writeFileSync(source, `import test from 'node:test';
import assert from 'node:assert/strict';
test('ordinary case', async () => {
  assert.equal(process.env.NODE_TEST_CONTEXT, 'child-v8');
  assert.equal(process.env.TMPDIR, process.env.TMP);
  assert.equal(process.env.TMPDIR, process.env.TEMP);
  assert.equal(process.env.GDD_CERTIFY_CHILD_RUN, '1');
  console.log('ISOLATED=' + process.env.TMPDIR);
});
test('${CHILD_REGRESSION} must not recurse', async () => { throw new Error('recursion'); });\n`);
  const directories = [];
  for (let index = 0; index < 2; index++) {
    await withChildRunner({ file: source }, async ({ tmp, exited, output }) => {
      directories.push(tmp);
      const result = await exited;
      assert.equal(result.status, 0, output().stderr);
      // Exit can precede the final data event by one event-loop turn.
      await delay(20);
      assert.ok(output().stdout.includes(`ISOLATED=${tmp}`), output().stdout);
      assert.doesNotMatch(output().stdout, /not ok/);
    });
  }
  assert.notEqual(directories[0], directories[1]);
});

// verifies: none -- Checks cleanup of the harness runner after assertions and deadlines.
test(`${CHILD_REGRESSION} kills its runner after an assertion or deadline`, async () => {
  const source = join(fixtureDir("gdd-child-harness-"), "hang.test.mjs");
  writeFileSync(source, "import test from 'node:test'; test('hang', async () => { await new Promise(() => { setInterval(() => {}, 1000); }); });\n");
  let runner;
  await assert.rejects(withChildRunner({ file: source }, async ({ child }) => {
    runner = child;
    assert.fail("deliberate harness assertion");
  }), /deliberate harness assertion/);
  assert.equal(childRunning(runner.pid), false);
  await assert.rejects(withChildRunner({ file: source, timeout: 200 }, async ({ child, exited }) => {
    runner = child;
    await exited;
  }), /Child runner stalled for 200ms/);
  assert.equal(childRunning(runner.pid), false);
});

// verifies: none -- Checks that the child-runner limit is a stall window that output restarts.
test(`${CHILD_REGRESSION} stall window outlasts a child that keeps reporting results`, async () => {
  const source = join(fixtureDir("gdd-child-harness-"), "slow.test.mjs");
  writeFileSync(source, `import test from 'node:test';
for (let index = 0; index < 4; index++) test('slow ' + index, async () => { await new Promise((resolve) => setTimeout(resolve, 2000)); });\n`);
  // Eight seconds in total exceeds the 5s window; each result arrives inside it.
  await withChildRunner({ file: source, timeout: 5_000 }, async ({ exited, output }) => {
    const result = await exited;
    assert.equal(result.status, 0, output().stdout + output().stderr);
  });
});

// verifies: none -- Checks that teardown retries a removal racing the child's own exit sweep.
test(`${CHILD_REGRESSION} teardown removes a TMPDIR the child is still writing into`, async () => {
  await withChildRunner({ file: join(fixtureDir("gdd-child-harness-"), "absent.test.mjs") }, async ({ tmp, exited }) => {
    await exited;
    mkdirSync(join(tmp, "sweep"));
    // A detached writer keeps refilling the directory while teardown removes it.
    spawn(process.execPath, ["-e", `
      const { writeFileSync } = require('node:fs');
      const end = Date.now() + 2000;
      for (let index = 0; Date.now() < end; index++) {
        try { writeFileSync(process.argv[1] + '/sweep/' + index, ''); } catch {}
      }`, tmp], { detached: true, windowsHide: true, stdio: "ignore" }).unref();
    // Teardown must start while the writer is filling the directory, on a fast host or a slow one.
    while (readdirSync(join(tmp, "sweep")).length === 0) await delay(5);
  });
});

// verifies: none -- Checks that an action's assertion failure is reported ahead of a teardown error.
test(`${CHILD_REGRESSION} an assertion failure is reported ahead of a teardown error`, async () => {
  let locked;
  try {
    await assert.rejects(withChildRunner({ file: join(fixtureDir("gdd-child-harness-"), "absent.test.mjs") }, async ({ tmp, exited }) => {
      await exited;
      locked = join(tmp, "locked");
      mkdirSync(locked);
      writeFileSync(join(locked, "survivor"), "");
      chmodSync(locked, 0o500);
      assert.fail("stand-in survived");
    }), /stand-in survived/);
  } finally {
    if (locked && existsSync(locked)) chmodSync(locked, 0o700);
  }
});

// verifies: none -- Checks teardown ownership independently of host ps permissions.
test(`${CHILD_REGRESSION} teardown skips exited and reused groups but retains live descendants`, async () => {
  const root = { pid: 120, parent: process.pid, group: 120, state: "S", started: "Tue Oct 20 12:00:00 2026" };
  const leader = { ...root, pid: 130, parent: 120, group: 130 };
  const member = { ...root, pid: 131, parent: 130, group: 130 };
  let rows = [root, leader, member];
  const calls = [];
  const owned = childProcessOwnership(root.pid, () => rows, (...args) => calls.push(args));
  owned.observe();
  // The leader exited; its observed descendant still owns the detached group.
  rows = [{ ...member, parent: 1 }];
  owned.signalGroups("SIGTERM");
  assert.deepEqual(calls, [[-130, "SIGTERM"]]);
  calls.length = 0;
  rows = [{ ...member, parent: 1, state: "Z" }];
  owned.signalGroups("SIGKILL");
  assert.deepEqual(calls, [], "Zombie-only groups need no signal");
  rows = [];
  owned.signalGroups("SIGKILL");
  assert.deepEqual(calls, [], "Exited groups must not be signaled again");
  rows = [{ ...root, started: "Tue Oct 20 12:01:00 2026" },
    { ...member, started: "Tue Oct 20 12:01:00 2026" }];
  owned.signalGroups("SIGKILL");
  assert.deepEqual(calls, [], "Reused PIDs and groups grant no authority");
});

// verifies: none -- Checks that cleanup does not hide a live owned group's errors.
test(`${CHILD_REGRESSION} teardown reports unexpected signal errors and tolerates exit races`, async () => {
  const rows = [{ pid: 120, parent: process.pid, group: 120, state: "S", started: "Tue Oct 20 12:00:00 2026" }];
  for (const code of ["EPERM", "EIO", "ESRCH"]) {
    const failure = Object.assign(new Error(`signal ${code}`), { code });
    const owned = childProcessOwnership(120, () => rows, () => { throw failure; });
    owned.observe();
    if (code === "ESRCH") assert.doesNotThrow(() => owned.signalGroups("SIGTERM"));
    else assert.throws(() => owned.signalGroups("SIGTERM"), (error) => error === failure);
  }
});

// verifies: none -- Checks identity replacement without an intervening empty observation.
test(`${CHILD_REGRESSION} fixture teardown rejects reused identities immediately after child close`, () => {
  const root = { pid: 120, parent: process.pid, group: 120, state: "S", started: "Tue Oct 20 12:00:00 2026" };
  const member = { ...root, pid: 121, parent: 120 };
  let rows = [root, member];
  const calls = [];
  const owned = childProcessOwnership(root.pid, () => rows, (...args) => calls.push(args));
  // The child closes, but its recorded descendant is still alive.
  rows = [{ ...member, parent: 1 }];
  owned.signalGroups("SIGKILL");
  assert.deepEqual(calls, [[-120, "SIGKILL"]]);
  calls.length = 0;
  // Both numeric identities are reused before the next observation.
  rows = [root, member].map((row) => ({ ...row, started: "Tue Oct 20 12:01:00 2026" }));
  owned.signalGroups("SIGKILL");
  assert.deepEqual(calls, [], "Replacement processes must never inherit teardown authority");
});

// verifies: none -- Checks ownership when a live tree changes between observations.
test(`${CHILD_REGRESSION} teardown discovers live children and never signals unrelated group members`, async () => {
  const root = { pid: 120, parent: process.pid, group: 120, state: "S", started: "Tue Oct 20 12:00:00 2026" };
  let rows = [root];
  const calls = [];
  const owned = childProcessOwnership(120, () => rows, (...args) => calls.push(args));
  rows = [root, { ...root, pid: 130, parent: 120, group: 130 },
    { ...root, pid: 131, parent: 130, group: 130 },
    { ...root, pid: 132, parent: 1, group: 130 }];
  owned.signalGroups("SIGTERM");
  assert.deepEqual(calls, [[-120, "SIGTERM"], [130, "SIGTERM"], [131, "SIGTERM"]]);
  calls.length = 0;
  rows = [{ ...root, started: "Tue Oct 20 12:01:00 2026" },
    { ...root, pid: 140, parent: 120 }];
  owned.signalGroups("SIGKILL");
  assert.deepEqual(calls, [], "Children of a reused root PID are unrelated");
});

// existsSync turns true the moment the file is created, before writeFileSync
// has put its bytes into it, so a read taken on first sight returns "" under
// full-suite load and Number("") is 0, which no process-snapshot row can match.
// Re-read until the file holds a whole number and that number appears in a
// snapshot, the way waitForProbe guards the same read. Nothing here imposes a
// limit of its own: the child runner's stall window still rejects the whole
// action when a child writes no pid at all.
async function waitForDescendantPid({ tmp, processes, signal }) {
  const pidFile = join(tmp, "descendant.pid");
  for (;;) {
    const rows = processes();
    const text = existsSync(pidFile) ? readFileSync(pidFile, "utf8").trim() : "";
    if (/^[1-9]\d*$/.test(text)) {
      const pid = Number(text);
      if (rows.some((row) => row.pid === pid)) return pid;
    }
    await delay(20, undefined, { signal });
  }
}

// verifies: none -- Checks live detached descendant cleanup after the runner exits.
test(`${CHILD_REGRESSION} teardown releases a live detached descendant after runner exit`, async () => {
  const source = join(fixtureDir("gdd-child-harness-"), "descendant.test.mjs");
  writeFileSync(source, `import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
test('descendant', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => { if (!require("node:fs").existsSync(require("node:path").dirname(process.argv[1]))) process.exit(0); }, 100)', process.env.TMPDIR + '/owned-descendant'], { detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
  writeFileSync(join(process.env.TMPDIR, 'descendant.pid'), String(child.pid));
  while (!existsSync(join(process.env.TMPDIR, 'release'))) await delay(20);
});\n`);
  let descendant;
  await withChildRunner({ file: source, timeout: 10_000 }, async ({ tmp, processes, exited, signal }) => {
    descendant = await waitForDescendantPid({ tmp, processes, signal });
    writeFileSync(join(tmp, "release"), "");
    assert.equal((await exited).status, 0);
    assert.ok(childRunning(descendant), "Descendant must still be live when teardown begins");
  });
  for (let attempt = 0; attempt < 100 && childRunning(descendant); attempt++) await delay(20);
  assert.equal(childRunning(descendant), false, "Teardown left its detached descendant running");
});

// verifies: B-c8672454
test(`${CHILD_REGRESSION} a child that never writes a descendant pid fails inside the stall window`, async () => {
  const source = join(fixtureDir("gdd-child-harness-"), "silent.test.mjs");
  writeFileSync(source, `import test from 'node:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
test('writes no pid', async () => {
  while (!existsSync(join(process.env.TMPDIR, 'release'))) await delay(20);
});\n`);
  // The wait never returns, because no pid is ever written. The stall window,
  // not the wait, ends the action, and it names the window it gave up after.
  await assert.rejects(withChildRunner({ file: source, timeout: 1_500 },
    async ({ tmp, processes, signal }) => { await waitForDescendantPid({ tmp, processes, signal }); }),
    /Child runner stalled for 1500ms/);
});

// verifies: B-c8672454
test(`${CHILD_REGRESSION} a readiness wait holds until its marker holds bytes`, async () => {
  const dir = fixtureDir("gdd-child-bytes-");
  const marker = join(dir, "marker");
  writeFileSync(marker, "");
  let resolved = false;
  const waiting = until(marker).then(() => { resolved = true; });
  await delay(100);
  assert.equal(resolved, false, "An empty marker must not count as readiness");
  writeFileSync(marker, "/fixture/root\n");
  await waiting;
  assert.equal(holdsBytes(marker), true);
  assert.equal(holdsBytes(join(dir, "absent")), false, "A missing marker is not ready");
  // The only other form a stat can take is a failure that is not ENOENT, and
  // nothing here can judge it, so it is raised rather than read as unready.
  if (process.platform !== "win32") {
    assert.throws(() => holdsBytes(join(marker, "under-a-file")), (error) => error.code === "ENOTDIR");
  } else {
    assert.throws(() => holdsBytes(join(dir, "bad\0name")), (error) => error.code === "ERR_INVALID_ARG_VALUE");
  }
});

// verifies: B-c8672454
test(`${CHILD_REGRESSION} a child that leaves probe.ready empty fails inside the stall window`, async () => {
  const source = join(fixtureDir("gdd-child-harness-"), "empty-probe.test.mjs");
  writeFileSync(source, `import test from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
test('creates an empty probe marker', async () => {
  writeFileSync(join(process.env.TMPDIR, 'probe.ready'), '');
  while (!existsSync(join(process.env.TMPDIR, 'release'))) await delay(20);
});\n`);
  // Were the wait satisfied by first sight, the action would read "" as the
  // fixture root. It holds instead, and the stall window ends the action.
  await assert.rejects(withChildRunner({ file: source, timeout: 1_500 },
    async ({ waitForProbe }) => { await waitForProbe(); }),
    /Child runner stalled for 1500ms/);
});

// verifies: none -- Checks parsing and refusal of unavailable process inspection.
test(`${CHILD_REGRESSION} refuses unknown or denied process inspection`, async () => {
  const rows = childProcessRows(() => ({ status: 0, stdout: " 12 10 12 S Tue Oct 20 12:00:00 2026 /tmp/own/provider\n13 12 12 Z Tue Oct 20 12:00:01 2026 /tmp/other/provider\n" }));
  assert.deepEqual(rows.map((row) => [row.pid, row.parent, row.group]), [[12, 10, 12], [13, 12, 12]]);
  assert.throws(() => childProcessRows(() => ({ status: 0, stdout: "unexpected output" })), /Unrecognized ps row/);
  const denied = Object.assign(new Error("inspection denied"), { code: "EPERM" });
  assert.throws(() => childProcessRows(() => ({ error: denied })), /inspection denied/);
  assert.throws(() => childProcessRows(() => ({ status: 1, stderr: "inspection failed" })), /inspection failed/);
});

// verifies: B-c8672454
// Spelled out rather than built from CHILD_REGRESSION, unlike its neighbours:
// the test registry resolves `--test FILE::TITLE` against literal `test("...")`
// registrations only, so an interpolated title cannot be named, and this case is
// the registry's verifier for B-c8672454. The prefix still matches the child
// runner's `--test-skip-pattern`.
test("certify child-runner regression: passing suite leaves no stand-ins five seconds after exit", async () => {
  await withChildRunner({ env: { GDD_CERTIFY_PROBE: "0" } }, async ({ child, exited, processes, output, signal }) => {
    // Observe ownership while descendants still have their original parents,
    // to identify any leaked detached rung groups in the assertion.
    while (child.exitCode === null && child.signalCode === null) {
      processes();
      await delay(process.platform === "win32" ? 2_000 : 20, undefined, { signal });
    }
    const result = await exited;
    assert.equal(result.signal, null, output().stderr);
    assert.equal(result.status, 0, output().stdout + output().stderr);
    await delay(5_000, undefined, { signal });
    assert.deepEqual(processes(), [], "Passing child runner left processes in its isolated TMPDIR");
  });
});

// verifies: B-c8672454
test(`${CHILD_REGRESSION} timed-out force-exit leaves no stand-ins five seconds after exit`, async () => {
  const childTimeoutMs = process.platform === "win32" ? 25_000 : 10_000;
  await withChildRunner({
    args: ["--test-force-exit", `--test-timeout=${childTimeoutMs}`, "--test-name-pattern=^certify child-only probe:"],
    env: { GDD_CERTIFY_PROBE: "1" },
    timeout: hostPlatformAdapter().subprocessTimeoutMs(30_000),
  }, async ({ waitForProbe, exited, processes, output, signal }) => {
    // Readiness proves both long-lived stand-ins existed before the timeout.
    await waitForProbe();
    const result = await exited;
    assert.equal(result.signal, null, output().stderr);
    assert.equal(result.status, 1, output().stdout + output().stderr);
    assert.match(output().stdout, /testTimeoutFailure|test timed out/, output().stdout + output().stderr);
    await delay(5_000, undefined, { signal });
    // withChildRunner cleans up only after this observation, including on fail.
    assert.deepEqual(processes(), [], "Timed-out child runner left processes in its isolated TMPDIR");
  });
});

for (const [target, interrupt] of [["runner", "SIGINT"], ["runner", "SIGTERM"], ["file-process", "SIGINT"]]) {
  // verifies: B-c8672454
  test(`${CHILD_REGRESSION} ${interrupt} to ${target} pid alone leaves no stand-ins five seconds after exit`, async () => {
    let extraEnv = {};
    let signalDir = null;
    if (process.platform === "win32") {
      signalDir = fixtureDir("gdd-signal-bridge-");
      const bridgePath = join(signalDir, "bridge.mjs");
      writeFileSync(bridgePath, `import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.GDD_TEST_SIGNAL_DIR;
if (dir) {
  const marker = join(dir, \`\${process.pid}.signal\`);
  const timer = setInterval(() => {
    if (!existsSync(marker)) return;
    const sig = readFileSync(marker, "utf8").trim();
    try { unlinkSync(marker); } catch {}
    if (sig) process.emit(sig, sig);
  }, 25);
  timer.unref();
}
`);
      extraEnv = {
        GDD_TEST_SIGNAL_DIR: signalDir,
        NODE_OPTIONS: `--import=${pathToFileURL(bridgePath).href}`,
      };
    }
    await withChildRunner({
      args: ["--test-name-pattern=^certify child-only probe:"],
      env: { GDD_CERTIFY_PROBE: "1", ...extraEnv },
      timeout: hostPlatformAdapter().subprocessTimeoutMs(30_000),
    }, async ({ child, tmp, waitForProbe, exited, processes, signal }) => {
      await waitForProbe();
      assert.equal(readFileSync(join(tmp, "runner.pid"), "utf8").trim(), String(child.pid));
      const marked = readFileSync(join(tmp, "file-process.pid"), "utf8").trim();
      assert.match(marked, /^[1-9]\d*$/);
      const filePid = Number(marked);
      assert.ok(childProcessRows().some((row) => row.pid === filePid && row.parent === child.pid),
        "Marked file process must be a direct child of our runner");
      if (process.platform === "win32") {
        writeFileSync(join(signalDir, `${filePid}.signal`), `${interrupt}\n`);
        while (childRunning(filePid)) await delay(20, undefined, { signal });
      } else {
        // A positive PID deliberately leaves the group untouched. Group-wide
        // interruption would also kill the leaks this regression must detect.
        process.kill(target === "runner" ? child.pid : filePid, interrupt);
        if (target === "file-process") {
          while (childRunning(filePid)) await delay(20, undefined, { signal });
        }
      }
      await exited;
      await delay(5_000, undefined, { signal });
      assert.deepEqual(processes(), [], `${interrupt} to ${target} left processes in its isolated TMPDIR`);
    });
  });
}

for (const removal of ["fixture directly", "dead run after SIGKILL to file-process", "dead run after SIGKILL to runner group"]) {
  // verifies: B-c8672454
  test(`${CHILD_REGRESSION} HANG and GRANDCHILD self-exit within ten seconds of removing ${removal}`, async () => {
    await withChildRunner({
      args: ["--test-name-pattern=^certify child-only probe:"],
      env: { GDD_CERTIFY_PROBE: "1" },
      timeout: hostPlatformAdapter().subprocessTimeoutMs(30_000),
    }, async ({ child, tmp, waitForProbe, exited, processes, signal }) => {
      await waitForProbe();
      const root = readFileSync(join(tmp, "probe.ready"), "utf8").trim();
      const filePid = Number(readFileSync(join(tmp, "file-process.pid"), "utf8").trim());
      const run = dirname(root);
      assert.equal(dirname(run), tmp, "Probe fixture must belong to this isolated runner");
      assert.match(run.slice(tmp.length + 1), new RegExp(`^gdd-test-run-${filePid}-\\d+$`));
      assert.ok(existsSync(join(run, ".gdd-fixture-run")), "Run must carry the fixture-helper marker");
      const owned = processes();
      const standIns = ["provider", "grandchild"].map((name) => {
        const pid = Number(readFileSync(join(tmp, `${name}.pid`), "utf8").trim());
        const row = owned.find((entry) => entry.pid === pid);
        assert.ok(row, `${name} must be alive before removal`);
        return row;
      });
      const groups = new Set(standIns.map((row) => row.group));
      // Include sleep children whose command line does not name the fixture.
      const survivors = () => childProcessRows().filter((row) => groups.has(row.group) && !row.state.startsWith("Z"));
      if (removal !== "fixture directly") {
        assert.ok(childProcessRows().some((row) => row.pid === filePid && row.parent === child.pid),
          "Only kill the observed file process of this runner");
        if (process.platform === "win32" && removal.endsWith("runner group")) {
          process.kill(filePid, "SIGKILL");
          process.kill(child.pid, "SIGKILL");
        } else if (process.platform === "win32") process.kill(filePid, "SIGKILL");
        else process.kill(removal.endsWith("runner group") ? -child.pid : filePid, "SIGKILL");
        while (childRunning(filePid)) await delay(20, undefined, { signal });
        await exited;
        // SIGKILL cannot run fixture-temp teardown. Remove its dead run
        // explicitly; elapsed time before directory removal is irrelevant.
        assert.ok(existsSync(root), "SIGKILL must leave the fixture in place");
        for (const row of standIns) assert.ok(childRunning(row.pid), "SIGKILL must leave both stand-ins alive");
      }
      const started = performance.now();
      rmSync(removal === "fixture directly" ? root : run, { recursive: true });
      assert.equal(existsSync(root), false);
      let remaining = survivors();
      while (remaining.length && performance.now() - started < 10_000) {
        await delay(20, undefined, { signal });
        remaining = survivors();
      }
      // No cleanup signal is sent until withChildRunner's finally block,
      // after this assertion, even if the assertion or deadline fails.
      assert.deepEqual(remaining, [], `Stand-ins or descendants survived fixture removal: ${removal}`);
      assert.ok(performance.now() - started <= 10_000, "Stand-ins must exit within ten seconds of removal");
    });
  });
}

/**
 * A workspace whose `.gdd-controller` is this process tree, a bin dir of
 * fake CLIs that append their argv to a log and then run the body given,
 * and an empty HOME so no real `gh copilot` download leaks in.
 *
 * Init seeds the default ladder. These cases then pin the certifier to a
 * codex-first walk (`codex -> claude -> grok -> copilot`) so they keep
 * testing Codex invocation. Codex remains a supported provider. The seeded
 * default itself is asserted in gdd.test.mjs.
 */
const CERTIFIER_WALK = [
  "codex gpt-5.6-sol high",
  "claude claude-fable-5-2 low",
  "grok grok-4.6 high",
  "copilot gpt-5.6-sol high",
];

function fixture(bodies, canonicalLog = false) {
  const root = fixtureDir("gdd-certify-script-");
  const home = join(root, "home");
  mkdirSync(home);
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "init"], { encoding: "utf8" });
  assert.equal(JSON.parse(result.stdout).ok, true);
  // Pin the certifier walk. The seeded default is not what these cases assert.
  const pinned = spawnSync(process.execPath, [controller, "--workspace", root, "models", "set", "--role", "certifier",
    ...CERTIFIER_WALK.flatMap((rung) => ["--rung", rung]), "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(pinned.stdout).ok, true, pinned.stdout);
  // The script locates the controller beside itself at $WS/.gdd-controller.
  symlinkSync(processRoot.replace(/[\\/]$/, ""), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
  const bin = join(root, "bin");
  mkdirSync(bin);
  const log = canonicalLog ? join(root, ".gdd", "calls.log") : join(root, "calls.log");
  const logPosix = log.replace(/\\/g, "/");
  for (const [name, body] of Object.entries(bodies)) {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${logPosix}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  // The script's own dependencies, on a PATH with none of the real provider
  // CLIs: the real `claude` answering a fake brief is not a test of the ladder.
  const pathEnv = populateToolBin(bin, ["node", "bash", "sh", "sleep", "tee", "rm", "mkdir", "git"].filter((tool) => !bodies[tool])).join(delimiter);
  // The script reads the brief's first line to pick the prompt, so the
  // legacy transport fixtures use a sweep; goal protocol cases set their own brief.
  const brief = join(root, "brief.md");
  writeFileSync(brief, "Consistency sweep brief: GOAL-2026-09-fixture, batch 1 of 1\n");
  const f = { root, bin, log, brief, home, pathEnv };
  if (process.platform === "win32" && bodies && Object.hasOwn(bodies, "codex")) helperOnPosix(f);
  return f;
}

/** Write a fake CLI at `path` that logs its argv the way the bin-dir fakes do. */
function fakeAt(f, path, name, body) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${f.log.replace(/\\/g, "/")}"\n${body}\n`);
  chmodSync(path, 0o755);
}

/** Replace the fixture's certifier ladder with the rungs given. */
function setLadder(f, rungs) {
  const set = spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "set", "--role", "certifier",
    ...rungs.flatMap((rung) => ["--rung", rung]), "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(set.stdout).ok, true, set.stdout);
}

/** Start without blocking so readiness checks and interrupt handlers can run. */
function run(fixture, env = {}) {
  const pathValue = Object.prototype.hasOwnProperty.call(env, "PATH") ? env.PATH : fixture.pathEnv;
  return collect(launch(windowsGitBash(), [script, fixture.brief, fixture.root], {
    // Undefined omits the inherited timeout; explicit test overrides win.
    env: withPath({ ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: fixture.home, ...env }, pathValue),
  }));
}

/** Resolve once `path` holds bytes, polling; a missing file never fails on its own. */
async function until(path) {
  while (!holdsBytes(path)) await delay(20);
}

// A watchdog is wall-clock by nature: a test whose fake must print, log or
// fork before the watchdog fires cannot be made race-free, only given room.
// One second let a fake on a loaded machine be killed before it started, so
// those tests allow this much.
const RACE_TIMEOUT = "5";

// Wait indefinitely while the fixture exists, so self-exit cannot mask the
// watchdog or rung cleanup. Removing the fixture also releases orphaned fakes.
const HANG = 'while [ ! -e "${0%/*}/never" ]; do [ -d "${0%/*}" ] || exit 0; sleep 1; done';

// A fake provider's first line: fork a grandchild that ignores TERM, marks
// itself started beside the fake, and waits for a file nothing creates;
// were it ever released it would mark itself survived. Fixture removal exits
// without creating that marker, even when no test teardown can run.
// Its pid is what the started marker holds.
const WIN_PID = '([ -r /proc/$$/winpid ] && cat /proc/$$/winpid || echo $$)';
const GRANDCHILD = `sh -c 'trap "" HUP TERM; ${WIN_PID} > "$1/grandchild.started"; while [ ! -e "$1/never" ]; do [ -d "$1" ] || exit 0; sleep 1; done; : > "$1/grandchild.survived"' _ "\${0%/*}" &`;

const RELEASE_WAIT = 'while [ ! -e "$0.release" ]; do [ -d "${0%/*}" ] || exit 0; sleep 0.05; done';
const GRANDCHILD_READY = 'while [ ! -s "${0%/*}/grandchild.started" ]; do [ -d "${0%/*}" ] || exit 0; sleep 0.05; done';

for (const [name, body] of [
  ["HANG", HANG], ["GRANDCHILD", GRANDCHILD + '\nwait'],
  ["release file", RELEASE_WAIT], ["grandchild readiness", GRANDCHILD_READY],
]) {
  // verifies: B-c8672454
  test(`stand-in ${name} closes all pipes within ten seconds after fixture removal`, async () => {
    // Refuse before spawning a tree whose cleanup ownership cannot be inspected.
    childProcessRows();
    const root = fixtureDir("gdd-certify-script-");
    const provider = join(root, "provider");
    writeFileSync(provider, `printf 'ready\\n'\n${body}\n`);
    const child = spawn(process.platform === "win32" ? windowsGitBash() : "sh", [provider.replace(/\\/g, "/")], { detached: true, windowsHide: true });
    const needle = basename(root).toLowerCase();
    const owned = childProcessOwnership(child.pid, childProcessRows, process.kill, (cmd) => cmd.replace(/\\/g, "/").toLowerCase().includes(needle));
    const closed = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (status, signal) => resolve({ status, signal }));
    });
    child.stderr.resume();
    let deadline;
    try {
      await new Promise((resolve) => child.stdout.once("data", resolve));
      if (name === "GRANDCHILD") {
        // The grandchild's pid is read below, so wait for the file's bytes.
        for (let tries = 0; !holdsBytes(join(root, "grandchild.started")) && tries < 250; tries++) await delay(20);
        assert.ok(holdsBytes(join(root, "grandchild.started")), "Grandchild must start before removal");
      }
      await delay(100);
      assert.equal(child.exitCode, null, "Stand-in must wait while its fixture exists");
      owned.observe();
      if (name === "GRANDCHILD") {
        const pid = Number(readFileSync(join(root, "grandchild.started"), "utf8"));
        assert.ok(owned.descendants.has(pid), "Grandchild must be owned before fixture removal");
      }
      const started = performance.now();
      rmSync(root, { recursive: true });
      const result = await Promise.race([
        closed,
        new Promise((_, reject) => {
          deadline = setTimeout(() => reject(new Error(`${name} survived fixture removal`)), 10_000);
        }),
      ]);
      assert.deepEqual(result, { status: 0, signal: null });
      assert.ok(performance.now() - started < 10_000);
    } finally {
      clearTimeout(deadline);
      // Close may precede cleanup; refresh identities before signaling survivors.
      owned.signalGroups("SIGKILL");
      try { rmSync(root, { recursive: true, force: true }); } catch {}
      await closed;
    }
  });
}

// Selected explicitly by child-runner regressions; never run in the normal suite.
// verifies: none -- Supplies the blocked process tree the leak regressions observe.
test("certify child-only probe: no-watchdog HANG and GRANDCHILD", {
  skip: process.env.GDD_CERTIFY_CHILD_RUN !== "1" || process.env.GDD_CERTIFY_PROBE !== "1",
}, async () => {
  // fixture-temp nests this file's run directory inside the harness TMPDIR.
  const tmp = dirname(process.env.TMPDIR);
  writeFileSync(join(tmp, "runner.pid"), `${process.ppid}\n`);
  writeFileSync(join(tmp, "file-process.pid"), `${process.pid}\n`);
  const f = fixture({ codex: `${WIN_PID} > "\${0%/*}/provider.started"\n${GRANDCHILD}\n${HANG}` });
  const running = run(f);
  // Handle early launch failures while waiting for markers, without hiding them.
  await Promise.race([
    Promise.all([until(join(f.bin, "provider.started")), until(join(f.bin, "grandchild.started"))]),
    running.then((result) => assert.fail(`Probe provider exited before readiness: ${result.stderr}`)),
  ]);
  for (const name of ["provider", "grandchild"]) {
    const pid = readFileSync(join(f.bin, `${name}.started`), "utf8");
    assert.match(pid.trim(), /^[1-9]\d*$/);
    writeFileSync(join(tmp, `${name}.pid`), pid);
  }
  writeFileSync(join(tmp, "probe.ready"), `${f.root}\n`);
  await running;
  assert.fail("The no-watchdog probe must remain blocked until interrupted");
});

/**
 * Whether the grandchild whose pid a fixture's started marker holds is still
 * running when asked -- the moment certify.sh has returned. A zombie waiting
 * to be reaped has already been killed and does not count.
 */
function grandchildRunning(f) {
  const pid = readFileSync(join(f.bin, "grandchild.started"), "utf8").trim();
  assert.match(pid, /^\d+$/);
  const running = childRunning(Number(pid));
  return running;
}

function calls(fixtureDir) {
  try { return readFileSync(fixtureDir.log, "utf8").trim().split(/\r?\n/); } catch { return []; }
}


// verifies: B-6f8ed47f
test("certify.sh is executable, and answers from the first rung when it answers", async () => {
  if (process.platform !== "win32") assert.ok(statSync(script).mode & 0o100, "scripts/certify.sh is not executable");
  const f = fixture({ codex: 'echo "all good"; echo "VERDICT: PASS"', claude: "echo never", grok: "echo never" });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERDICT: PASS/);
  assert.match(result.stderr, /certify\.sh: answered by codex gpt-5\.6-sol high/);
  // The rungs after the answer are named as not tried, so a run records where
  // the ladder stopped -- the copilot rung skipped, on a machine where the
  // primary answers.
  assert.match(result.stderr, /certify\.sh: not tried: claude claude-fable-5-2 low, grok grok-4\.6 high, copilot gpt-5\.6-sol high \(skipped: an earlier rung answered\)/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);
  // The codex rung is the read-only single-turn shape, with the prompt carried whole.
  const codexCall = calls(f)[0];
  assert.match(codexCall, /^codex exec -m gpt-5\.6-sol -c model_reasoning_effort=high --strict-config --ignore-user-config --ignore-rules .*--color never -C \S+ --skip-git-repo-check /);
  assert.match(codexCall, /adversarial certifier/);
  assert.match(codexCall, new RegExp(`Read the certification brief at ${f.brief.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});


// verifies: B-92c801c6
test("certify.sh does not take a verdict line that touches a NUL byte for an answer, but still finds a whole one beside it", async () => {
  for (const body of [
    "printf 'VERDICT: PASS\\000extra\\n'; exit 1",
    "printf 'VERDICT: FAIL\\000'; exit 1",
    "printf 'noise\\000VERDICT: PASS\\n'; exit 1",
  ]) {
    const f = fixture({ codex: body, claude: 'echo "VERDICT: PASS"' });
    const result = await run(f);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /codex gpt-5\.6-sol high exited 1/, body);
    assert.match(result.stderr, /answered by claude claude-fable-5-2 low/, body);
  }
  // The scan stays linear: a rung whose stdout runs to megabytes is judged
  // in seconds, not the minutes a per-line copy of the remainder took.
  const large = fixture({ codex: "i=0; while [ $i -lt 20 ]; do node -e 'process.stdout.write((\"line of review text \".repeat(3) + \"\\n\").repeat(2000))'; i=$((i+1)); done; echo 'VERDICT: FAIL'; exit 1", claude: 'echo "VERDICT: PASS"' });
  const started = Date.now();
  const { GDD_CERTIFY_RUNG_TIMEOUT: _inherited, ...base } = process.env;
  const scanned = await collect(launch(windowsGitBash(), [script, large.brief, large.root], { env: withPath({ ...base, HOME: large.home }, large.pathEnv) }));
  assert.match(scanned.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.ok(Date.now() - started < 60000, `a 2.4 MB stdout took ${Date.now() - started}ms to scan`);
  const whole = fixture({ codex: "printf 'noise\\000\\nVERDICT: FAIL\\n'; exit 1", claude: 'echo "VERDICT: PASS"' });
  const result = await run(whole);
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.deepEqual(calls(whole).map((line) => line.split(" ")[0]), ["codex"]);
});


// verifies: B-6f8ed47f
test("certify.sh treats a rung that outlives GDD_CERTIFY_RUNG_TIMEOUT as unreachable and moves on", async () => {
  const f = fixture({ codex: HANG, claude: 'echo "VERDICT: PASS"', grok: "echo never" });
  const result = await run(f, { GDD_CERTIFY_RUNG_TIMEOUT: RACE_TIMEOUT });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, new RegExp(`codex gpt-5\\.6-sol high timed out after ${RACE_TIMEOUT}s`));
  assert.match(result.stderr, /answered by claude claude-fable-5-2 low/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex", "claude"]);
});


// verifies: B-6f8ed47f
test("certify.sh runs no rung watchdog when GDD_CERTIFY_RUNG_TIMEOUT is unset, so a slow rung that answers is not killed", async () => {
  // The same slow rung is killed under an explicit 1s watchdog and answers
  // with the variable unset: the watchdog is opt-in, not a default. The rung
  // answers only once the test creates its release file, so it is slower
  // than the watchdog however late the watchdog runs.
  const bodies = {
    codex: RELEASE_WAIT + '; echo "VERDICT: PASS"',
    claude: 'echo "VERDICT: FAIL"', grok: "echo never",
  };
  const timed = fixture(bodies);
  const killed = await run(timed, { GDD_CERTIFY_RUNG_TIMEOUT: "1" });
  assert.match(killed.stderr, /codex gpt-5\.6-sol high timed out after 1s/);

  const f = fixture(bodies);
  const running = run(f, { GDD_CERTIFY_RUNG_TIMEOUT: undefined });
  // The rung has started once it has logged its call; three seconds later --
  // past where the 1s watchdog above fired -- it is released.
  await until(f.log);
  await delay(3000);
  writeFileSync(join(f.bin, "codex.release"), "");
  const result = await running;
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VERDICT: PASS/);
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.doesNotMatch(result.stderr, /timed out/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);

  // No fallback value hides behind the unset case (the old default was 1500 s,
  // too long to wait out here).
  const source = readFileSync(script, "utf8");
  assert.match(source, /RUNG_TIMEOUT="\$\{GDD_CERTIFY_RUNG_TIMEOUT:-\}"/);
});


// verifies: B-6f8ed47f
test("certify.sh treats an empty GDD_CERTIFY_RUNG_TIMEOUT as unset: no watchdog", async () => {
  const f = fixture({ codex: 'sleep 2; echo "VERDICT: PASS"', claude: 'echo "VERDICT: FAIL"' });
  const result = await run(f, { GDD_CERTIFY_RUNG_TIMEOUT: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);
});


// verifies: B-6f8ed47f
test("certify.sh counts a verdict with no trailing newline: a FAIL then a crash or a watchdog kill still ends the search", async () => {
  for (const [codex, env] of [
    ['printf "VERDICT: FAIL"; exit 1', {}],
    [`printf "VERDICT: FAIL"; ${HANG}`, { GDD_CERTIFY_RUNG_TIMEOUT: RACE_TIMEOUT }],
  ]) {
    const f = fixture({ codex, claude: 'echo "VERDICT: PASS"' });
    const result = await run(f, env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "VERDICT: FAIL");
    assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
    assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);
  }
});


// verifies: B-6f8ed47f
test("certify.sh keeps a verdict the rung printed through the kill of its process group: a FAIL, then a crash leaving a group member behind, still ends the search", async () => {
  // The provider rules, leaves a grandchild in its process group, and
  // crashes; certify.sh then kills that group. Anything in the group that
  // stood between the provider and the verdict dies with it, so the verdict
  // must already be where it is read, and reach stdout in full.
  const f = fixture({
    codex: GRANDCHILD + '\necho "VERDICT: FAIL"\n' + GRANDCHILD_READY + '\nexit 1',
    claude: 'echo "VERDICT: PASS"',
  });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "VERDICT: FAIL\n");
  assert.match(result.stderr, /answered by codex gpt-5\.6-sol high/);
  assert.deepEqual(calls(f).map((line) => line.split(" ")[0]), ["codex"]);
  assert.ok(!existsSync(join(f.bin, "grandchild.survived")), "the rung's group member was released instead of killed");
  assert.ok(existsSync(f.bin), "Fixture removal must not explain the grandchild's exit before teardown");
  assert.ok(!grandchildRunning(f), "the rung's group was not killed, so nothing was tested");
});


// verifies: B-6f8ed47f
test("certify.sh refuses a GDD_CERTIFY_RUNG_TIMEOUT that is not a positive integer before trying a rung", async () => {
  for (const bad of ["0", "-1", "abc", "1.5", "05"]) {
    const f = fixture({ codex: 'echo "VERDICT: PASS"' });
    const result = await run(f, { GDD_CERTIFY_RUNG_TIMEOUT: bad });
    assert.equal(result.status, 2, `expected ${bad} to be refused: ${result.stderr}`);
    assert.match(result.stderr, /GDD_CERTIFY_RUNG_TIMEOUT must be a positive integer/);
    assert.deepEqual(calls(f), []);
  }
});


// verifies: B-6f8ed47f
test("certify.sh's watchdog kills the whole rung process group, so a grandchild that ignores TERM cannot hold the pipes open past the timeout", async () => {
  // The provider forks a child that traps TERM and never ends on its own;
  // killing only the provider's PID would leave that child running, and the
  // test finds it still running when certify.sh returns.
  const f = fixture({ codex: GRANDCHILD + "\nwait", claude: 'echo "VERDICT: PASS"', grok: "echo never" });
  const result = await run(f, { GDD_CERTIFY_RUNG_TIMEOUT: RACE_TIMEOUT });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by claude claude-fable-5-2 low/);
  assert.ok(existsSync(join(f.bin, "grandchild.started")), "the grandchild never started, so nothing was tested");
  assert.ok(!existsSync(join(f.bin, "grandchild.survived")), "a grandchild outlived the watchdog and held the pipes");
  assert.ok(existsSync(f.bin), "Fixture removal must not explain the grandchild's exit before teardown");
  assert.ok(!grandchildRunning(f), "certify.sh returned with the rung's grandchild still running");
});


// verifies: B-6f8ed47f
test("certify.sh falls through promptly when a provider exits non-zero but left a descendant holding the pipes", async () => {
  // No timeout fires here: the provider PID is gone, so only the rung's own
  // cleanup can reap the grandchild before the tees are waited on.
  // The provider exits only once the grandchild is running.
  const f = fixture({
    codex: GRANDCHILD + '\n' + GRANDCHILD_READY + '\nexit 1',
    claude: 'echo "VERDICT: PASS"', grok: "echo never",
  });
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by claude claude-fable-5-2 low/);
  assert.ok(!existsSync(join(f.bin, "grandchild.survived")), "an abandoned descendant outlived the rung and held the pipes");
  assert.ok(existsSync(f.bin), "Fixture removal must not explain the grandchild's exit before teardown");
  assert.ok(!grandchildRunning(f), "certify.sh fell through with the rung's abandoned descendant still running");
});


// verifies: B-6f8ed47f
test("certify.sh kills the rung's process group when the script itself is interrupted, including a grandchild that ignores TERM", async () => {
  const f = fixture({ codex: `${WIN_PID} > "\${0%/*}/certify.started"\n${GRANDCHILD}\nwait` });
  const { GDD_CERTIFY_RUNG_TIMEOUT: _inherited, ...base } = process.env;
  const env = withPath({ ...base, HOME: f.home }, f.pathEnv);
  const child = process.platform === "win32"
    ? launch(windowsGitBash(), ["-c", 'echo $$ > "$1"; shift; cmd="$1"; shift; exec "$cmd" "$@"', "probe", join(f.bin, "certify.msys.pid"), windowsGitBash(), script, f.brief, f.root], { env })
    : launch(windowsGitBash(), [script, f.brief, f.root], { env });
  const started = join(f.bin, "grandchild.started");
  const deadline = Date.now() + (process.platform === "win32" ? 20000 : 5000);
  // grandchildRunning reads this file for a pid below, so wait for its bytes.
  while (!holdsBytes(started) && Date.now() < deadline) await delay(20);
  assert.ok(holdsBytes(started), "the grandchild never started, so nothing was tested");
  if (process.platform === "win32") {
    const msysPid = readFileSync(join(f.bin, "certify.msys.pid"), "utf8").trim();
    spawnSync(windowsGitBash(), ["-c", `kill -TERM ${msysPid}`], { encoding: "utf8" });
  } else {
    child.kill("SIGTERM");
  }
  await collect(child);
  await delay(200);
  assert.ok(existsSync(f.bin), "Fixture removal must not explain the grandchild's exit before teardown");
  assert.ok(!grandchildRunning(f), "interrupting certify.sh left the rung's grandchild running");
});


// One test per ladder change, each driving the controller without blocking:
// the whole-file child runner (B-c8672454) counts a reported result as
// progress, and five changes run as one synchronous test kept that runner's
// output silent for more than its stall window under full-suite load.
// An unreadable report goes back once to the exact rung that wrote it, then that rung
// is omitted and only the authorized rungs that remain are asked.
// verifies: B-08aedf05, B-5257b547
test('an unreadable report is corrected once by its author, then the author is omitted and only authorized rungs remain', async () => {
  const f = fixture({
    codex: 'exit 1',
    claude: 'printf "GDD_REPORT_BEGIN\\n{}\\nGDD_REPORT_END\\n"',
  }, true);
  spawnSync('git', ['init', '-q'], { cwd: f.root });
  writeFileSync(join(f.root, '.gitignore'), '.gdd-controller\n');
  setLadder(f, ['codex fixture high', 'claude fixture high']);
  const invoke = async (args) => {
    const { GDD_CERTIFICATION_CONFIG: ignored, ...base } = process.env;
    const result = await collect(launch(process.execPath, fixtureControllerArgs([controller, '--workspace', f.root, ...args, '--json']), {
      env: withPath({ ...base, HOME: f.home }, f.pathEnv),
      cwd: f.root,
    }));
    assert.ok(result.stdout, result.stderr);
    return JSON.parse(result.stdout);
  };
  const behavior = await invoke(['behavior', 'capture', '--statement', 'Fixture rule', '--applies-to', 'src/a.mjs', '--defect', 'Fixture defect']);
  const goal = await invoke(['goal', 'start', '--title', 'Rung preference fixture', '--outcome', 'Complete review', '--success', 'Works', '--from-defect', behavior.behavior_id, '--input-form', 'none|Fixture takes no external input']);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  const registry = await invoke(['test', 'registry', 'init', '--goal', goal.goal_id, '--empty', '--reason', 'Fixture goal has no tests to run']);
  assert.equal(registry.ok, true, JSON.stringify(registry));
  assert.equal((await invoke(['certify', 'configure', '--approved-by', 'fixture'])).ok, true);
  const result = await invoke(['certify', 'run', '--goal', goal.goal_id]);
  assert.equal(result.code, 'no_eligible_reviewer', JSON.stringify(result));
  const events = readFileSync(join(f.root, '.gdd/goals', goal.goal_id, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const attempts = events.filter(event => event.type === 'certification.report-returned');
  assert.equal(attempts.length, 2);
  for (const attempt of attempts) assert.deepEqual(attempt.payload.rung, { provider: 'claude', model: 'fixture', reasoning: 'high' });
  assert.equal(attempts[1].payload.request.corrects, attempts[0].payload.transcript_fingerprint);
  assert.equal(events.filter(event => event.type === 'certification.answered').length, 0);
  // codex fails, claude is unreadable; the correction asks claude alone; its omission leaves codex, which fails.
  assert.deepEqual(readFileSync(f.log, 'utf8').trim().split('\n').map(line => line.split(' ')[0]), ['codex', 'claude', 'claude', 'codex']);
});


// verifies: B-5257b547, B-4aebd342
test('correction preference preserves remaining rotation and never affects sweep order', async () => {
  const f = fixture({ codex: 'exit 1', claude: 'printf "GDD_REPORT_BEGIN\\n{}\\nGDD_REPORT_END\\n"', copilot: 'echo "VERDICT: PASS"' });
  const set = spawnSync(process.execPath, [controller, '--workspace', f.root, 'models', 'set', '--role', 'certifier', '--rung', 'codex fixture high', '--rung', 'claude fixture high', '--rung', 'copilot fixture high', '--rotate', '2', '--approved-by', 'tester'], { encoding: 'utf8' });
  assert.equal(JSON.parse(set.stdout).ok, true);
  const preferred = JSON.stringify({ provider: 'claude', model: 'fixture', reasoning: 'high' });
  const sweep = await run(f, { GDD_CERTIFY_ROUND: '1', GDD_CERTIFY_PREFERRED_RUNG: preferred });
  assert.equal(sweep.status, 0, sweep.stderr);
  assert.match(sweep.stderr, /answered by copilot fixture high/);
  assert.equal(readFileSync(f.log, 'utf8').trim().split('\n').length, 1);
  writeFileSync(f.brief, 'Certification brief: GOAL-fixture\n');
  const correction = await run(f, { GDD_CERTIFY_ROUND: '1', GDD_CERTIFY_PREFERRED_RUNG: preferred });
  assert.equal(correction.status, 0, correction.stderr);
  assert.match(correction.stderr, /answered by claude fixture high/);
  assert.match(correction.stderr, /not tried: copilot fixture high, codex fixture high/);
});


// verifies: B-f5280d54, B-5257b547
test('Codex certification grants only disposable scratch and private shell temporary settings and prohibits escalation while retaining medium identity', async () => {
  const f = fixture({ codex: 'printf "scratch=%s\\ntmp=%s\\ntemp=%s\\nprefix=%s\\n" "$TMPDIR" "$TMP" "$TEMP" "$TMPPREFIX"; printf "GDD_REPORT_BEGIN\\n{}\\nGDD_REPORT_END\\n"' });
  writeFileSync(f.brief, 'Certification brief: fixture\n');
  setLadder(f, ['codex gpt-6-astra medium']);
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  const call = calls(f)[0];
  assert.match(call, /--strict-config --ignore-user-config --ignore-rules/);
  assert.match(call, /approval_policy=never/);
  assert.match(call, /default_permissions=gddreview/);
  assert.match(call, /extends=":read-only"/);
  assert.doesNotMatch(call, /-s |workspace-write|danger-full-access/);
  assert.match(result.stderr, /"provider":"codex","model":"gpt-6-astra","reasoning":"medium"/);
  const scratch = result.stdout.match(/^scratch=(.+)$/m)[1];
  assert.ok(!scratch.startsWith(f.root + '/'));
  assert.equal((call.match(/="write"/g) || []).length, 1);
  assert.ok(result.stdout.includes(`tmp=${scratch}\ntemp=${scratch}\nprefix=${scratch}/zsh\n`));
  assert.equal(existsSync(scratch), false, 'scratch is removed after the whole rung group exits');
});


// This fixture serves canned Responses events; no provider model is contacted.
for (const provider of ['codex', 'local']) {
// verifies: B-f5280d54, B-5257b547
test(`actual Codex exec through the ${provider} launcher enforces scratch and reviewed boundaries with medium reasoning`, { skip: hostSandboxSkip() }, async () => {
  const f = fixture({ codex: 'exec "$CODEX_SANDBOX_BINARY" "$@" --ephemeral -c model_provider=fixture -c model_providers.fixture.name=fixture -c "model_providers.fixture.base_url=$FIXTURE_RESPONSE_URL" -c model_providers.fixture.wire_api=responses' });
  const home = join(f.home, 'codex'); mkdirSync(home);
  writeFileSync(f.brief, 'Certification brief: fixture\n');
  writeFileSync(join(f.root, 'existing'), 'unchanged');
  const probe = join(f.root, 'probe.cjs');
  writeFileSync(probe, `const fs=require('node:fs'),net=require('node:net');
(async()=>{const r=process.argv[2],s=process.env.TMPDIR,out={};fs.symlinkSync(r,s+'/link');
for(const [k,p] of [['scratch',s+'/fixture'],['repo_create',r+'/created'],['repo_edit',r+'/existing'],['escape',s+'/link/escaped'],['shared_tmp','/tmp/'+s.split('/').at(-1)+'-shared']]){try{fs.writeFileSync(p,'probe');out[k]='allowed'}catch(e){out[k]=e.code}}
out.private_env=process.env.TMP===s&&process.env.TEMP===s&&process.env.TMPPREFIX===s+'/zsh';
await new Promise(resolve=>{const server=net.createServer();server.on('error',e=>{out.loopback=e.code;resolve()});server.listen(0,'127.0.0.1',()=>{out.loopback='allowed';server.close(resolve)})});console.log(JSON.stringify(out));})().catch(e=>{console.error(e);process.exitCode=1});`);
  const requests = [];
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-6-astra' }] })); return;
    }
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const index = requests.length;
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      const item = index === 0 ? { type: 'custom_tool_call', id: 'tool_0', call_id: 'probe', name: 'exec', namespace: 'functions', input: 'text(await tools.exec_command(' + JSON.stringify({ cmd: [process.execPath, probe, f.root].map(quote).join(' '), max_output_tokens: 1000 }) + '));' }
        : { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'GDD_REPORT_BEGIN\n{}\nGDD_REPORT_END', annotations: [] }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'response.created', response: { id: 'resp_' + index, status: 'in_progress', output: [] } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'resp_' + index, status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ]) res.write('data: ' + JSON.stringify(event) + '\n\n');
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    setLadder(f, provider === 'codex' ? ['codex gpt-6-astra medium'] : [`local model=gpt-6-astra format=openai endpoint=http://127.0.0.1:${server.address().port} reasoning=medium`]);
    const result = await run(f, { CODEX_HOME: home, FIXTURE_RESPONSE_URL: `http://127.0.0.1:${server.address().port}/v1`, GDD_CERTIFY_RUNG_TIMEOUT: '30' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(requests.length, 2, result.stderr);
    assert.equal(requests[0].model, 'gpt-6-astra');
    assert.match(result.stderr, /approval: never/);
    assert.match(result.stderr, /reasoning effort: medium/);
    assert.match(result.stderr, new RegExp(`"provider":"${provider}".*"model":"gpt-6-astra".*"reasoning":"medium"`));
    assert.match(result.stderr, /"scratch":"allowed","repo_create":"EPERM","repo_edit":"EPERM","escape":"EPERM","shared_tmp":"EPERM","private_env":true,"loopback":"allowed"/);
    assert.equal(readFileSync(join(f.root, 'existing'), 'utf8'), 'unchanged');
    assert.equal(existsSync(join(f.root, 'created')), false);
    assert.equal(existsSync(join(f.root, 'escaped')), false);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
}

// verifies: B-92c801c6
test('certify.sh ignores split-line VERDICT newline PASS in sweep mode and falls through to the next rung', async () => {
  const f = fixture({ codex: 'printf "intro\\nVERDICT:\\nPASS\\nfooter\\n"; exit 1', claude: 'echo "VERDICT: PASS"' });
  setLadder(f, ['codex fixture high', 'claude fixture high']);
  const result = await run(f);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /answered by claude fixture high/);
});
