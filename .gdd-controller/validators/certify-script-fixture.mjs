// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { populateToolBin, windowsGitBash, withPath } from "./fakegit-fixture.mjs";
import { childRunning, hostSandboxSkip } from "./process-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { createServer } from "node:http";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

// governs: none
let interrupting = false;

// governs: none
export function registerChildTeardown(afterEachFn, afterFn) {
  afterEachFn(terminateChildren);
  afterFn(terminateChildren);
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
}

// governs: none
export const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

// governs: none
export const processRoot = fileURLToPath(new URL("../", import.meta.url));

// governs: none
export const script = fileURLToPath(new URL("../scripts/certify.sh", import.meta.url));

// Only ChildProcess objects returned by our launches confer teardown authority.
// governs: none
const launchedChildren = new Set();

// governs: none
const childExits = new WeakMap();

// governs: none
export function launch(command, args, options = {}) {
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

// governs: none
export async function terminate(child) {
  if (launchedChildren.has(child) && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  await childExits.get(child);
}

// governs: none
export async function terminateChildren() {
  await Promise.all([...launchedChildren].map(terminate));
}

// governs: none
export function collect(child) {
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
// governs: none
export const CERTIFIER_WALK = [
  "codex gpt-5.6-sol high",
  "claude claude-fable-5-2 low",
  "grok grok-4.6 high",
  "copilot gpt-5.6-sol high",
];

// governs: none
export function fixture(bodies, canonicalLog = false) {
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
  const pathDirs = populateToolBin(bin, ["node", "bash", "sh", "sleep", "tee", "rm", "mkdir", "git"].filter((tool) => !bodies[tool]));
  const pathEnv = pathDirs.join(delimiter);
  // The script reads the brief's first line to pick the prompt, so the
  // legacy transport fixtures use a sweep; goal protocol cases set their own brief.
  const brief = join(root, "brief.md");
  writeFileSync(brief, "Consistency sweep brief: GOAL-2026-09-fixture, batch 1 of 1\n");
  const f = { root, bin, log, brief, home, pathEnv };
  if (process.platform === "win32" && bodies && Object.hasOwn(bodies, "codex")) helperOnPosix(f);
  return f;
}

/**
 * Make certify-permissions.mjs (and only it) run under POSIX platform/paths
 * on win32 so Codex gddreview-profile fixture tests execute natively.
 */
// governs: none
export function helperOnPosix(f) {
  if (process.platform !== "win32") return;
  const nodePosix = process.execPath.replace(/\\/g, "/");
  const preload = join(f.root, "posix-permissions-preload.mjs");
  writeFileSync(preload, [
    'import fs from "node:fs";',
    'import path from "node:path";',
    'import { syncBuiltinESMExports } from "node:module";',
    'Object.defineProperty(process, "platform", { value: "linux" });',
    'const origRealpath = fs.realpathSync;',
    'const origNative = typeof origRealpath.native === "function" ? origRealpath.native : origRealpath;',
    'const wrapRealpath = (fn) => function (p, opts) {',
    '  const out = fn.call(this, p, opts);',
    '  return typeof out === "string" ? out.replace(/\\\\/g, "/") : out;',
    '};',
    'fs.realpathSync = wrapRealpath(origRealpath);',
    'if (typeof origRealpath.native === "function") fs.realpathSync.native = wrapRealpath(origNative);',
    'const origRelative = path.relative;',
    'path.relative = function (from, to) {',
    '  return origRelative.call(this, from, to).replace(/\\\\/g, "/");',
    '};',
    'syncBuiltinESMExports();',
  ].join("\n"));
  const preloadUrl = pathToFileURL(preload).href;
  writeFileSync(join(f.bin, "node"), `#!/bin/sh\ncase "$1" in *certify-permissions.mjs) exec "${nodePosix}" --import '${preloadUrl}' "$@" ;; esac\nexec "${nodePosix}" "$@"\n`);
}

/** Write a fake CLI at `path` that logs its argv the way the bin-dir fakes do. */
// governs: none
export function fakeAt(f, path, name, body) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "${f.log.replace(/\\/g, "/")}"\n${body}\n`);
  chmodSync(path, 0o755);
}

/** Replace the fixture's certifier ladder with the rungs given. */
// governs: none
export function setLadder(f, rungs) {
  const set = spawnSync(process.execPath, [controller, "--workspace", f.root, "models", "set", "--role", "certifier",
    ...rungs.flatMap((rung) => ["--rung", rung]), "--approved-by", "tester"], { encoding: "utf8" });
  assert.equal(JSON.parse(set.stdout).ok, true, set.stdout);
}

/** Start without blocking so readiness checks and interrupt handlers can run. */
// governs: none
export function run(fixture, env = {}) {
  const pathValue = Object.prototype.hasOwnProperty.call(env, "PATH") ? env.PATH : fixture.pathEnv;
  return collect(launch(windowsGitBash(), [script, fixture.brief, fixture.root], {
    // Undefined omits the inherited timeout; explicit test overrides win.
    env: withPath({ ...process.env, GDD_CERTIFY_RUNG_TIMEOUT: undefined, HOME: fixture.home, ...env }, pathValue),
  }));
}

// A watchdog is wall-clock by nature: a test whose fake must print, log or
// fork before the watchdog fires cannot be made race-free, only given room.
// One second let a fake on a loaded machine be killed before it started, so
// those tests allow this much.
// governs: none
export const RACE_TIMEOUT = "5";

// Wait indefinitely while the fixture exists, so self-exit cannot mask the
// watchdog or rung cleanup. Removing the fixture also releases orphaned fakes.
// governs: none
export const HANG = 'while [ ! -e "${0%/*}/never" ]; do [ -d "${0%/*}" ] || exit 0; sleep 1; done';

// governs: none
export function calls(fixtureDir) {
  try { return readFileSync(fixtureDir.log, "utf8").trim().split(/\r?\n/); } catch { return []; }
}
