// Process designer: Rodney Willis
// Verifies automatic external per-user NODE_COMPILE_CACHE propagation via the OS/user
// cache directory in testSuiteEnv, runShell, and runShells alongside caller opt-outs,
// Rule 17 negative forms, cross-platform win32 containment, TMPDIR scratch non-pollution,
// and testInputSnapshot invariance.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { readTestRun, runShell, runShells, shellQuote, testSuiteEnv } from "../lib/testruns.mjs";
import { compareTestInputs, testInputSnapshot } from "../lib/test-reruns.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
const REPORTED = `node --test --test-reporter=${shellQuote(reporter)} --test-name-pattern={names} {files}`;
const NOW = "2026-11-25T19:00:00Z";

function git(workspace, ...args) {
  return execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" });
}

function writeRepoFile(workspace, relPath, content) {
  const full = join(workspace, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

function gdd(workspace, args, extraEnv = {}, includeBaseEnv = true) {
  const base = includeBaseEnv ? { ...process.env } : { PATH: process.env.PATH };
  const env = { ...base, GDD_HOME: join(workspace, ".gdd-home"), ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  if ("XDG_CACHE_HOME" in extraEnv && !("LOCALAPPDATA" in extraEnv)) delete env.LOCALAPPDATA;
  if (!("NODE_COMPILE_CACHE" in extraEnv)) delete env.NODE_COMPILE_CACHE;
  if (!("NODE_DISABLE_COMPILE_CACHE" in extraEnv)) delete env.NODE_DISABLE_COMPILE_CACHE;
  if (!("FORCE_COLOR" in extraEnv)) delete env.FORCE_COLOR;
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args], {
    encoding: "utf8",
    env,
  });
  let body = null;
  try {
    body = JSON.parse(result.stdout);
  } catch {
    assert.fail(`expected JSON from ${args.join(" ")}, status=${result.status}\nstdout:\n${result.stdout}\n${result.stderr}`);
  }
  return { status: result.status, body };
}

function ok(workspace, args, extraEnv = {}) {
  const res = gdd(workspace, args, extraEnv);
  assert.equal(res.status, 0, `${args.join(" ")}: ${JSON.stringify(res.body).slice(0, 1500)}`);
  return res.body;
}

function cleanBaseEnv(overrides = {}) {
  const env = { ...process.env, ...overrides };
  if ("XDG_CACHE_HOME" in overrides && !("LOCALAPPDATA" in overrides)) delete env.LOCALAPPDATA;
  if (!("NODE_COMPILE_CACHE" in overrides)) delete env.NODE_COMPILE_CACHE;
  if (!("NODE_DISABLE_COMPILE_CACHE" in overrides)) delete env.NODE_DISABLE_COMPILE_CACHE;
  if (!("FORCE_COLOR" in overrides)) delete env.FORCE_COLOR;
  return env;
}

function initTestRepo(t, prefix) {
  const workspace = fixtureDir(prefix);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  git(workspace, "init", "-b", "main");
  git(workspace, "config", "user.name", "Tester");
  git(workspace, "config", "user.email", "tester@example.com");
  writeRepoFile(workspace, ".gitignore", ".gdd-home/\n");
  ok(workspace, ["init"]);
  git(workspace, "add", ".");
  git(workspace, "commit", "-m", "init repo");
  return workspace;
}

function hasCacheArtifactsInTree(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith("gdd-node-compile-cache")) return true;
    if (entry.isDirectory()) {
      if (hasCacheArtifactsInTree(join(dir, entry.name))) return true;
    }
  }
  return false;
}

function expectedCacheLeafName(uidOverride = undefined) {
  const uid = uidOverride !== undefined
    ? uidOverride
    : (process.platform !== "win32" && typeof process.getuid === "function" ? process.getuid() : null);
  return uid !== null && uid !== undefined ? `gdd-node-compile-cache-${uid}` : "gdd-node-compile-cache";
}

function expectedXdgCacheDir(cacheRoot) {
  return join(realpathSync(cacheRoot), expectedCacheLeafName());
}

// verifies: B-4f4fdb6e, B-fb64c266, B-c8117655, B-a5c2e4cd
test("SC-0001: testSuiteEnv, runShell, runShells, and gdd test all/run inject per-user OS compile cache outside TMPDIR and strip FORCE_COLOR", (t) => {
  const workspace = initTestRepo(t, "gdd-cc-sc1-");
  const extCache = fixtureDir("gdd-cc-ext-cache-");
  const extTmp = fixtureDir("gdd-cc-ext-tmp-");
  const extHome = fixtureDir("gdd-cc-ext-home-");
  t.after(() => {
    rmSync(extCache, { recursive: true, force: true });
    rmSync(extTmp, { recursive: true, force: true });
    rmSync(extHome, { recursive: true, force: true });
  });
  writeFileSync(join(extTmp, "sentinel"), "keep clean");
  const tmpBefore = readdirSync(extTmp);
  const expectedCache = expectedXdgCacheDir(extCache);

  const callerEnv = {
    PATH: process.env.PATH,
    TMPDIR: extTmp,
    XDG_CACHE_HOME: extCache,
    HOME: extHome,
    FORCE_COLOR: "1",
    PHANTOM_UNDEF: undefined,
  };
  const callerSnapshot = { ...callerEnv };
  const processCompileBefore = process.env.NODE_COMPILE_CACHE;
  const processDisableBefore = process.env.NODE_DISABLE_COMPILE_CACHE;

  const derived = testSuiteEnv(callerEnv, workspace);
  assert.deepEqual(callerEnv, callerSnapshot, "caller env object must never be mutated");
  assert.equal(process.env.NODE_COMPILE_CACHE, processCompileBefore);
  assert.equal(process.env.NODE_DISABLE_COMPILE_CACHE, processDisableBefore);
  assert.equal(Object.hasOwn(derived, "FORCE_COLOR"), false);
  assert.equal(Object.hasOwn(derived, "PHANTOM_UNDEF"), false);
  assert.equal(derived.NODE_COMPILE_CACHE, expectedCache);

  const outDir = fixtureDir("gdd-cc-logs-");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const nodeScript = `import "node:module"; console.log(JSON.stringify({ cache: process.env.NODE_COMPILE_CACHE ?? null, hasForceColor: "FORCE_COLOR" in process.env }));`;
  const modFile = join(outDir, "probe.mjs");
  writeFileSync(modFile, nodeScript);

  // Direct runShell invocation
  const shellOut = join(outDir, "shell.out");
  const shellErr = join(outDir, "shell.err");
  const shellRes = runShell(workspace, `node ${shellQuote(modFile)}`, shellOut, shellErr, callerEnv);
  assert.equal(shellRes.exit_code, 0, readFileSync(shellErr, "utf8"));
  assert.deepEqual(JSON.parse(readFileSync(shellOut, "utf8").trim()), { cache: expectedCache, hasForceColor: false });
  assert.equal(existsSync(expectedCache), true, "child Node process should populate external compile cache dir");

  // Single-job (limit=1) and pooled (limit=2) runShells invocations
  const pooledJobs = [0, 1].map((idx) => ({
    command: `node ${shellQuote(modFile)}`,
    stdoutPath: join(outDir, `pool-${idx}.out`),
    stderrPath: join(outDir, `pool-${idx}.err`),
  }));
  const limit1Res = runShells(workspace, [pooledJobs[0]], 1, callerEnv);
  assert.deepEqual(limit1Res, [{ exit_code: 0, signal: null }]);
  assert.deepEqual(JSON.parse(readFileSync(pooledJobs[0].stdoutPath, "utf8").trim()), { cache: expectedCache, hasForceColor: false });

  const limit2Res = runShells(workspace, pooledJobs, 2, callerEnv);
  assert.deepEqual(limit2Res, [{ exit_code: 0, signal: null }, { exit_code: 0, signal: null }]);
  for (const job of pooledJobs) {
    assert.deepEqual(JSON.parse(readFileSync(job.stdoutPath, "utf8").trim()), { cache: expectedCache, hasForceColor: false });
  }

  // HOME/USERPROFILE fallback creates nested ~/Library/Caches, AppData/Local, or ~/.cache automatically on first child spawn (XDG_CACHE_HOME unset or "")
  const homeExpected = join(
    realpathSync(extHome),
    process.platform === "win32" ? "AppData/Local" : process.platform === "darwin" ? "Library/Caches" : ".cache",
    expectedCacheLeafName(),
  );
  const homeFallbackOut = join(outDir, "home-fallback.out");
  const homeFallbackErr = join(outDir, "home-fallback.err");
  const homeEnv = { PATH: process.env.PATH, TMPDIR: extTmp, XDG_CACHE_HOME: "", ...(process.platform === "win32" ? { USERPROFILE: extHome } : { HOME: extHome }) };
  assert.equal(runShell(workspace, `node ${shellQuote(modFile)}`, homeFallbackOut, homeFallbackErr, homeEnv).exit_code, 0);
  assert.deepEqual(JSON.parse(readFileSync(homeFallbackOut, "utf8").trim()), { cache: homeExpected, hasForceColor: false });
  assert.equal(existsSync(homeExpected), true);

  // End-to-end CLI gdd test all & gdd test run (GDD_TEST_JOBS=1 and GDD_TEST_JOBS=2)
  const testProbeSource = (name) => `import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
// verifies: B-4f4fdb6e
test(${JSON.stringify(name)}, () => {
  assert.equal("FORCE_COLOR" in process.env, false);
  assert.equal(process.env.NODE_COMPILE_CACHE, ${JSON.stringify(expectedCache)});
  writeFileSync(join(process.env.PROBE_OUT, ${JSON.stringify(name + ".json")}), JSON.stringify({ cache: process.env.NODE_COMPILE_CACHE, force: "FORCE_COLOR" in process.env }));
});
`;
  writeRepoFile(workspace, "test/alpha.test.mjs", testProbeSource("alpha"));
  writeRepoFile(workspace, "test/beta.test.mjs", testProbeSource("beta"));
  git(workspace, "add", ".");
  git(workspace, "commit", "-m", "add probe tests");
  ok(workspace, ["test", "configure", "--pattern", "test/**/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "Rodney Willis"]);
  git(workspace, "add", ".gdd/tests.json");
  git(workspace, "commit", "-m", "configure tests");

  const cliEnv = cleanBaseEnv({ TMPDIR: extTmp, XDG_CACHE_HOME: extCache, HOME: extHome, FORCE_COLOR: "1", PROBE_OUT: outDir });
  const allRes = ok(workspace, ["test", "all"], cliEnv);
  assert.equal(allRes.passed, true);
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, "alpha.json"), "utf8")), { cache: expectedCache, force: false });
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, "beta.json"), "utf8")), { cache: expectedCache, force: false });
  assert.deepEqual(readdirSync(extTmp), tmpBefore, "TMPDIR scratch must remain free of compile-cache directories");

  const started = ok(workspace, ["goal", "start", "--title", "SC1 compile cache check", "--outcome", "Compile cache active", "--success", "Both tests run", "--input-form", "none|synthetic test probe fixture needs no external input", "--legacy-source", "fixture", "--approved-by", "Test Approver"]);
  ok(workspace, [
    "test", "registry", "init", "--goal", started.goal_id,
    "--test", "test/alpha.test.mjs::alpha",
    "--test", "test/beta.test.mjs::beta",
  ]);
  git(workspace, "add", ".gdd");
  git(workspace, "commit", "-m", "init goal and registry");

  rmSync(join(outDir, "alpha.json"), { force: true });
  rmSync(join(outDir, "beta.json"), { force: true });
  const run1 = ok(workspace, ["test", "run", "--goal", started.goal_id], { ...cliEnv, GDD_TEST_JOBS: "1" });
  assert.equal(run1.executed, true);
  assert.equal(run1.passed, true);
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, "alpha.json"), "utf8")), { cache: expectedCache, force: false });
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, "beta.json"), "utf8")), { cache: expectedCache, force: false });

  ok(workspace, [
    "test", "registry", "pending", "--goal", started.goal_id,
    "--test", "test/alpha.test.mjs::alpha",
    "--test", "test/beta.test.mjs::beta",
    "--reason", "exercise multi-job CLI test run",
  ]);
  git(workspace, "add", ".gdd");
  git(workspace, "commit", "-m", "return probe entries to pending");
  rmSync(join(outDir, "alpha.json"), { force: true });
  rmSync(join(outDir, "beta.json"), { force: true });

  const run2 = ok(workspace, ["test", "run", "--goal", started.goal_id], { ...cliEnv, GDD_TEST_JOBS: "2" });
  assert.equal(run2.executed, true);
  assert.equal(run2.passed, true);
  assert.equal(run2.registry.pass, 2);
  assert.equal(run2.registry.pending, 0);
  assert.equal(run2.groups[0].invocations.length, 2);
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, "alpha.json"), "utf8")), { cache: expectedCache, force: false });
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, "beta.json"), "utf8")), { cache: expectedCache, force: false });
  assert.deepEqual(readdirSync(extTmp), tmpBefore, "TMPDIR scratch must stay clean after test run");
  assert.equal(hasCacheArtifactsInTree(workspace), false, "zero compile cache files may be written in workspace or .gdd");
});

// verifies: B-4f4fdb6e, B-fb64c266, B-c8117655
test("SC-0002: caller-defined NODE_COMPILE_CACHE and NODE_DISABLE_COMPILE_CACHE suppress default injection verbatim including empty strings and win32 casing", (t) => {
  const workspace = initTestRepo(t, "gdd-cc-sc2-");
  const extCache = fixtureDir("gdd-cc-sc2-cache-");
  const customCache = fixtureDir("gdd-cc-custom-");
  const outDir = fixtureDir("gdd-cc-sc2-logs-");
  t.after(() => {
    rmSync(extCache, { recursive: true, force: true });
    rmSync(customCache, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  });

  const cases = [
    { key: "NODE_COMPILE_CACHE", value: customCache },
    { key: "NODE_COMPILE_CACHE", value: "" },
    { key: "NODE_DISABLE_COMPILE_CACHE", value: "" },
    { key: "NODE_DISABLE_COMPILE_CACHE", value: "0" },
    { key: "NODE_DISABLE_COMPILE_CACHE", value: "1" },
  ];

  const inspectFile = join(outDir, "env-dump.mjs");
  writeFileSync(inspectFile, `console.log(JSON.stringify({
    hasCache: "NODE_COMPILE_CACHE" in process.env,
    cache: process.env.NODE_COMPILE_CACHE ?? null,
    hasDisable: "NODE_DISABLE_COMPILE_CACHE" in process.env,
    disable: process.env.NODE_DISABLE_COMPILE_CACHE ?? null,
    hasForce: "FORCE_COLOR" in process.env,
  }));`);

  for (const [idx, c] of cases.entries()) {
    const env = { PATH: process.env.PATH, XDG_CACHE_HOME: extCache, FORCE_COLOR: "1", [c.key]: c.value };
    const derived = testSuiteEnv(env, workspace);
    assert.equal(Object.hasOwn(derived, "FORCE_COLOR"), false);
    assert.equal(derived[c.key], c.value);
    if (c.key === "NODE_DISABLE_COMPILE_CACHE") {
      assert.equal(Object.hasOwn(derived, "NODE_COMPILE_CACHE"), false);
    }

    const out1 = join(outDir, `single-${idx}.out`);
    const err1 = join(outDir, `single-${idx}.err`);
    const r1 = runShell(workspace, `node ${shellQuote(inspectFile)}`, out1, err1, env);
    assert.equal(r1.exit_code, 0, readFileSync(err1, "utf8"));
    const dumped1 = JSON.parse(readFileSync(out1, "utf8").trim());
    assert.equal(dumped1.hasForce, false);
    assert.equal(dumped1[c.key === "NODE_COMPILE_CACHE" ? "cache" : "disable"], c.value);
    if (c.key === "NODE_DISABLE_COMPILE_CACHE") assert.equal(dumped1.hasCache, false);

    const pOut0 = join(outDir, `pool-${idx}-0.out`);
    const pErr0 = join(outDir, `pool-${idx}-0.err`);
    const pOut1 = join(outDir, `pool-${idx}-1.out`);
    const pErr1 = join(outDir, `pool-${idx}-1.err`);
    const rp = runShells(workspace, [
      { command: `node ${shellQuote(inspectFile)}`, stdoutPath: pOut0, stderrPath: pErr0 },
      { command: `node ${shellQuote(inspectFile)}`, stdoutPath: pOut1, stderrPath: pErr1 },
    ], 2, env);
    assert.deepEqual(rp, [{ exit_code: 0, signal: null }, { exit_code: 0, signal: null }]);
    for (const f of [pOut0, pOut1]) {
      const dumpedP = JSON.parse(readFileSync(f, "utf8").trim());
      assert.equal(dumpedP.hasForce, false);
      assert.equal(dumpedP[c.key === "NODE_COMPILE_CACHE" ? "cache" : "disable"], c.value);
      if (c.key === "NODE_DISABLE_COMPILE_CACHE") assert.equal(dumpedP.hasCache, false);
    }
  }

  // CLI gdd test all preserves opt-out
  writeRepoFile(workspace, "test/optout.test.mjs", `import test from "node:test";
import assert from "node:assert/strict";
// verifies: B-4f4fdb6e
test("optout preserved", () => {
  assert.equal("NODE_COMPILE_CACHE" in process.env, false);
  assert.equal(process.env.NODE_DISABLE_COMPILE_CACHE, "0");
  assert.equal("FORCE_COLOR" in process.env, false);
});
`);
  git(workspace, "add", ".");
  git(workspace, "commit", "-m", "add optout test");
  ok(workspace, ["test", "configure", "--pattern", "test/**/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "Rodney Willis"]);
  git(workspace, "add", ".gdd/tests.json");
  git(workspace, "commit", "-m", "configure optout test");
  const allRes = ok(workspace, ["test", "all"], cleanBaseEnv({ XDG_CACHE_HOME: extCache, FORCE_COLOR: "1", NODE_DISABLE_COMPILE_CACHE: "0" }));
  assert.equal(allRes.passed, true);

  // win32 mixed-case env key suppression and FORCE_COLOR casing strip
  const winProbe = {
    platform: "win32",
    path: win32,
    realpath: (p) => p,
    stat: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
    uid: null,
  };
  const winOptCache = testSuiteEnv({ Force_Color: "1", node_compile_cache: "", LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" }, "C:\\Repo", winProbe);
  assert.deepEqual(winOptCache, { node_compile_cache: "", LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" });
  const winOptDisable = testSuiteEnv({ FORCE_color: "1", Node_Disable_Compile_Cache: "0", LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" }, "C:\\Repo", winProbe);
  assert.deepEqual(winOptDisable, { Node_Disable_Compile_Cache: "0", LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" });
  const winCustomCache = testSuiteEnv({ force_color: "yes", Node_Compile_Cache: "D:\\Custom", LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" }, "C:\\Repo", winProbe);
  assert.deepEqual(winCustomCache, { Node_Compile_Cache: "D:\\Custom", LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" });
});

// verifies: B-4f4fdb6e, B-fb64c266, B-c8117655, B-a3a1a8a4, B-a5f20cf6, B-a5c2e4cd
test("SC-0003: testInputSnapshot remains invariant across compile cache runs and in-workspace cache roots leave zero cache files", (t) => {
  const workspace = initTestRepo(t, "gdd-cc-sc3-");
  const extCache = fixtureDir("gdd-cc-sc3-cache-");
  const extTmp = fixtureDir("gdd-cc-sc3-tmp-");
  t.after(() => {
    rmSync(extCache, { recursive: true, force: true });
    rmSync(extTmp, { recursive: true, force: true });
  });

  writeRepoFile(workspace, "test/snap.test.mjs", `import test from "node:test";
import assert from "node:assert/strict";
// verifies: B-4f4fdb6e
test("snap runs cleanly", () => {
  assert.equal(1 + 1, 2);
});
`);
  git(workspace, "add", ".");
  git(workspace, "commit", "-m", "add snap test");
  ok(workspace, ["test", "configure", "--pattern", "test/**/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "Rodney Willis"]);
  git(workspace, "add", ".gdd/tests.json");
  git(workspace, "commit", "-m", "configure snap test");
  const started = ok(workspace, ["goal", "start", "--title", "SC3 snapshot invariance", "--outcome", "Snapshots stay stable", "--success", "Snap passes", "--input-form", "none|synthetic snapshot probe fixture needs no external input", "--legacy-source", "fixture", "--approved-by", "Test Approver"]);
  ok(workspace, ["test", "registry", "init", "--goal", started.goal_id, "--test", "test/snap.test.mjs::snap runs cleanly"]);
  git(workspace, "add", ".gdd");
  git(workspace, "commit", "-m", "init snap goal");

  writeFileSync(join(extTmp, "sentinel"), "keep clean");
  const tmpBefore = readdirSync(extTmp);

  const snapBefore = testInputSnapshot(workspace, (p) => p.startsWith(".gdd/"));
  assert.ok(snapBefore && snapBefore.environment && snapBefore.files);

  const envBefore = { ...process.env };
  const cliEnv = cleanBaseEnv({ TMPDIR: extTmp, XDG_CACHE_HOME: extCache, FORCE_COLOR: "1" });
  const run1 = ok(workspace, ["test", "run", "--goal", started.goal_id], cliEnv);
  assert.equal(run1.executed, true);
  assert.equal(run1.passed, true);
  assert.deepEqual(run1.inputs_unstable, []);
  assert.deepEqual(readdirSync(extTmp), tmpBefore, "TMPDIR scratch must stay clean after first snapshot run");

  const rec1 = readTestRun(workspace, processRoot, run1.id);
  assert.equal(rec1.status, "available");
  assert.ok(rec1.record.inputs?.environment && rec1.record.inputs?.files);
  assert.equal(Object.hasOwn(rec1.record.inputs.variables || {}, "NODE_COMPILE_CACHE"), false);

  const snapAfterRun1 = testInputSnapshot(workspace, (p) => p.startsWith(".gdd/"));
  assert.deepEqual(snapAfterRun1, snapBefore);
  assert.deepEqual({ ...process.env }, envBefore);

  ok(workspace, [
    "test", "registry", "pending", "--goal", started.goal_id,
    "--test", "test/snap.test.mjs::snap runs cleanly",
    "--reason", "verify repeat-run recorded snapshot invariance",
  ]);
  git(workspace, "add", ".gdd");
  git(workspace, "commit", "-m", "pending snap entry for repeat run");

  const run2 = ok(workspace, ["test", "run", "--goal", started.goal_id], cliEnv);
  assert.equal(run2.executed, true);
  assert.equal(run2.passed, true);
  assert.deepEqual(run2.inputs_unstable, []);
  assert.deepEqual(readdirSync(extTmp), tmpBefore, "TMPDIR scratch must stay clean after repeat snapshot run");

  const rec2 = readTestRun(workspace, processRoot, run2.id);
  assert.equal(rec2.status, "available");
  assert.deepEqual(compareTestInputs(rec1.record.inputs, rec2.record.inputs), { reason: "same" });
  assert.equal(rec2.record.inputs.environment, rec1.record.inputs.environment);

  // When XDG_CACHE_HOME or HOME resolves inside workspace or .gdd, runShell & runShells skip injection and create zero in-repo cache files
  const inWorkspaceCache = join(workspace, "local-cache");
  const inGddCache = join(workspace, ".gdd", "local-cache");
  mkdirSync(inWorkspaceCache, { recursive: true });
  mkdirSync(inGddCache, { recursive: true });

  const outDir = fixtureDir("gdd-cc-sc3-out-");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const checkCmd = `node -e ${shellQuote(`process.stdout.write(JSON.stringify({ hasCache: "NODE_COMPILE_CACHE" in process.env, hasForce: "FORCE_COLOR" in process.env }))`)}`;

  for (const [idx, badCacheEnv] of [
    { XDG_CACHE_HOME: workspace },
    { XDG_CACHE_HOME: inWorkspaceCache },
    { XDG_CACHE_HOME: inGddCache },
    { HOME: workspace, USERPROFILE: workspace },
  ].entries()) {
    const subEnv = { PATH: process.env.PATH, TMPDIR: extTmp, FORCE_COLOR: "1", ...badCacheEnv };
    const sOut = join(outDir, `single-${idx}.out`);
    const sErr = join(outDir, `single-${idx}.err`);
    assert.equal(runShell(workspace, checkCmd, sOut, sErr, subEnv).exit_code, 0);
    assert.deepEqual(JSON.parse(readFileSync(sOut, "utf8")), { hasCache: false, hasForce: false });

    const pOut0 = join(outDir, `p0-${idx}.out`);
    const pErr0 = join(outDir, `p0-${idx}.err`);
    const pOut1 = join(outDir, `p1-${idx}.out`);
    const pErr1 = join(outDir, `p1-${idx}.err`);
    assert.deepEqual(runShells(workspace, [
      { command: checkCmd, stdoutPath: pOut0, stderrPath: pErr0 },
      { command: checkCmd, stdoutPath: pOut1, stderrPath: pErr1 },
    ], 2, subEnv), [{ exit_code: 0, signal: null }, { exit_code: 0, signal: null }]);
    assert.deepEqual(JSON.parse(readFileSync(pOut0, "utf8")), { hasCache: false, hasForce: false });
    assert.deepEqual(JSON.parse(readFileSync(pOut1, "utf8")), { hasCache: false, hasForce: false });
  }

  rmSync(inWorkspaceCache, { recursive: true, force: true });
  rmSync(inGddCache, { recursive: true, force: true });
  assert.equal(hasCacheArtifactsInTree(workspace), false);
  assert.deepEqual(readdirSync(extTmp), tmpBefore, "TMPDIR scratch must remain untouched across all bad-cache loops");
  const snapAfterAll = testInputSnapshot(workspace, (p) => p.startsWith(".gdd/"));
  assert.deepEqual(snapAfterAll, snapBefore);
});

// verifies: B-4f4fdb6e, B-fb64c266, B-c8117655
test("Rule 17 negative and cross-platform cache forms skip default injection safely without failing", (t) => {
  const root = fixtureDir("gdd-cc-neg-");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const workspace = join(root, "repo");
  const gddDir = join(workspace, ".gdd");
  const siblingPrefixCache = join(root, "repo-sibling-cache");
  const externalCache = join(root, "external-cache");
  const externalSymlinkAlias = join(root, "external-alias");
  const externalizedGddTarget = join(root, "external-gdd-state");
  const workspaceLink = join(root, "link-to-repo");
  const brokenLink = join(root, "broken-link");
  const fileCache = join(root, "regular-file");
  const missingCache = join(root, "does-not-exist");

  mkdirSync(gddDir, { recursive: true });
  mkdirSync(siblingPrefixCache, { recursive: true });
  mkdirSync(externalCache, { recursive: true });
  mkdirSync(externalizedGddTarget, { recursive: true });
  writeFileSync(fileCache, "not a directory");
  const dirLinkType = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(externalCache, externalSymlinkAlias, dirLinkType);
  symlinkSync(workspace, workspaceLink, dirLinkType);
  symlinkSync(join(root, "nonexistent-target"), brokenLink, dirLinkType);

  const negativeForms = [
    ".gdd",
    "relative/cache",
    missingCache,
    fileCache,
    brokenLink,
    `${externalCache}\0bad`,
    `${externalCache}\nbad`,
    workspace,
    join(workspace, "sub"),
    gddDir,
    workspaceLink,
  ];
  for (const badCache of negativeForms) {
    const out = testSuiteEnv({ PATH: "/usr/bin", XDG_CACHE_HOME: badCache, FORCE_COLOR: "1" }, workspace);
    assert.equal(Object.hasOwn(out, "NODE_COMPILE_CACHE"), false, `expected skip for ${JSON.stringify(badCache)}, got ${out.NODE_COMPILE_CACHE}`);
    assert.equal(Object.hasOwn(out, "FORCE_COLOR"), false);
  }

  // Invalid non-empty XDG_CACHE_HOME does NOT fall back to a healthy HOME
  const xdgNoFallback = testSuiteEnv({ PATH: "/usr/bin", XDG_CACHE_HOME: "relative/xdg", HOME: externalCache }, workspace);
  assert.equal(Object.hasOwn(xdgNoFallback, "NODE_COMPILE_CACHE"), false);

  // Externalized .gdd symlink blocks external cache pointing inside it
  const wsExtGdd = join(root, "repo-ext-gdd");
  mkdirSync(wsExtGdd, { recursive: true });
  symlinkSync(externalizedGddTarget, join(wsExtGdd, ".gdd"), dirLinkType);
  const insideExtGdd = testSuiteEnv({ PATH: "/usr/bin", XDG_CACHE_HOME: externalizedGddTarget }, wsExtGdd);
  assert.equal(Object.hasOwn(insideExtGdd, "NODE_COMPILE_CACHE"), false);

  // Uncanonicalizable workspace or broken .gdd symlink fails closed
  assert.equal(Object.hasOwn(testSuiteEnv({ XDG_CACHE_HOME: externalCache }, missingCache), "NODE_COMPILE_CACHE"), false);
  const wsBrokenGdd = join(root, "repo-broken-gdd");
  mkdirSync(wsBrokenGdd, { recursive: true });
  symlinkSync(join(root, "absent-gdd"), join(wsBrokenGdd, ".gdd"), dirLinkType);
  assert.equal(Object.hasOwn(testSuiteEnv({ XDG_CACHE_HOME: externalCache }, wsBrokenGdd), "NODE_COMPILE_CACHE"), false);

  // Colliding regular file or symlink-into-workspace or broken symlink at intermediate (.cache) or target leaf skips safely
  const cacheName = expectedCacheLeafName();
  const collidingFileRoot = join(root, "colliding-file-cache");
  mkdirSync(collidingFileRoot, { recursive: true });
  writeFileSync(join(collidingFileRoot, cacheName), "file collision");
  assert.equal(Object.hasOwn(testSuiteEnv({ XDG_CACHE_HOME: collidingFileRoot }, workspace), "NODE_COMPILE_CACHE"), false);

  const collidingLinkRoot = join(root, "colliding-link-cache");
  mkdirSync(collidingLinkRoot, { recursive: true });
  symlinkSync(gddDir, join(collidingLinkRoot, cacheName), dirLinkType);
  assert.equal(Object.hasOwn(testSuiteEnv({ XDG_CACHE_HOME: collidingLinkRoot }, workspace), "NODE_COMPILE_CACHE"), false);

  const hostPathProbe = process.platform === "win32" ? win32 : undefined;

  const collidingHomeDotCacheFile = join(root, "home-dotcache-file");
  mkdirSync(collidingHomeDotCacheFile, { recursive: true });
  writeFileSync(join(collidingHomeDotCacheFile, ".cache"), "file collision");
  assert.equal(Object.hasOwn(testSuiteEnv({ HOME: collidingHomeDotCacheFile }, workspace, { platform: "linux", path: hostPathProbe, realpath: realpathSync, stat: lstatSync }), "NODE_COMPILE_CACHE"), false);

  const collidingHomeBrokenLink = join(root, "home-broken-link");
  mkdirSync(collidingHomeBrokenLink, { recursive: true });
  symlinkSync(join(root, "missing-dotcache"), join(collidingHomeBrokenLink, ".cache"), dirLinkType);
  assert.equal(Object.hasOwn(testSuiteEnv({ HOME: collidingHomeBrokenLink }, workspace, { platform: "linux", path: hostPathProbe, realpath: realpathSync, stat: lstatSync }), "NODE_COMPILE_CACHE"), false);

  const collidingHomeWorkspaceLink = join(root, "home-ws-link");
  mkdirSync(collidingHomeWorkspaceLink, { recursive: true });
  symlinkSync(workspace, join(collidingHomeWorkspaceLink, ".cache"), dirLinkType);
  assert.equal(Object.hasOwn(testSuiteEnv({ HOME: collidingHomeWorkspaceLink }, workspace, { platform: "linux", path: hostPathProbe, realpath: realpathSync, stat: lstatSync }), "NODE_COMPILE_CACHE"), false);

  // Sibling prefix (/.../repo-sibling-cache vs /.../repo) and external symlink alias ARE accepted
  assert.equal(testSuiteEnv({ XDG_CACHE_HOME: siblingPrefixCache }, workspace).NODE_COMPILE_CACHE, expectedXdgCacheDir(siblingPrefixCache));
  assert.equal(testSuiteEnv({ XDG_CACHE_HOME: externalSymlinkAlias }, workspace).NODE_COMPILE_CACHE, expectedXdgCacheDir(externalCache));

  // POSIX platform path segments & probe.homedir fallback (darwin vs linux)
  const darwinFallback = testSuiteEnv(
    { PATH: "/usr/bin", XDG_CACHE_HOME: "", LOCALAPPDATA: externalCache },
    workspace,
    { platform: "darwin", path: hostPathProbe, homedir: () => siblingPrefixCache, uid: 1001, realpath: realpathSync, stat: lstatSync },
  );
  assert.equal(darwinFallback.NODE_COMPILE_CACHE, join(realpathSync(siblingPrefixCache), "Library", "Caches", "gdd-node-compile-cache-1001"));

  const linuxFallback = testSuiteEnv(
    { PATH: "/usr/bin", XDG_CACHE_HOME: "", TMPDIR: externalCache },
    workspace,
    { platform: "linux", path: hostPathProbe, homedir: () => siblingPrefixCache, uid: 1001, realpath: realpathSync, stat: lstatSync },
  );
  assert.equal(linuxFallback.NODE_COMPILE_CACHE, join(realpathSync(siblingPrefixCache), ".cache", "gdd-node-compile-cache-1001"));

  // Cross-platform win32 containment and precedence via probe seam
  const winProbe = {
    platform: "win32",
    path: win32,
    realpath: (p) => (p === "C:\\LinkToRepo" ? "C:\\Repo" : p),
    stat: (p) => {
      if (p === "C:\\Users\\Alice\\AppData" || p === "C:\\Users\\Alice\\AppData\\Local") {
        const err = new Error("ENOENT");
        err.code = "ENOENT";
        throw err;
      }
      return { isDirectory: () => p !== "C:\\NotADir", isSymbolicLink: () => false };
    },
    homedir: () => "C:\\Users\\Fallback",
    uid: null,
  };
  // Case-insensitive workspace containment blocks c:\repo\cache under C:\Repo and c:\REPO\.gdd
  assert.equal(Object.hasOwn(testSuiteEnv({ LOCALAPPDATA: "c:\\repo\\cache" }, "C:\\Repo", winProbe), "NODE_COMPILE_CACHE"), false);
  assert.equal(Object.hasOwn(testSuiteEnv({ XDG_CACHE_HOME: "c:\\REPO\\.gdd\\cache" }, "C:\\Repo", winProbe), "NODE_COMPILE_CACHE"), false);
  assert.equal(Object.hasOwn(testSuiteEnv({ LOCALAPPDATA: "C:\\LinkToRepo" }, "C:\\Repo", winProbe), "NODE_COMPILE_CACHE"), false);
  // Drive-relative C:rel and file-target root blocked
  assert.equal(Object.hasOwn(testSuiteEnv({ LOCALAPPDATA: "C:rel" }, "C:\\Repo", winProbe), "NODE_COMPILE_CACHE"), false);
  assert.equal(Object.hasOwn(testSuiteEnv({ LOCALAPPDATA: "C:\\NotADir" }, "C:\\Repo", winProbe), "NODE_COMPILE_CACHE"), false);
  // Sibling prefix & cross-drive allowed with gdd-node-compile-cache when uid is null
  assert.equal(testSuiteEnv({ LOCALAPPDATA: "C:\\Repo2\\cache" }, "C:\\Repo", winProbe).NODE_COMPILE_CACHE, "C:\\Repo2\\cache\\gdd-node-compile-cache");
  assert.equal(testSuiteEnv({ LOCALAPPDATA: "D:\\Cache" }, "C:\\Repo", winProbe).NODE_COMPILE_CACHE, "D:\\Cache\\gdd-node-compile-cache");
  // Windows LOCALAPPDATA > XDG_CACHE_HOME > USERPROFILE\AppData\Local > homedir()\AppData\Local (case-insensitive, skipping "")
  assert.equal(
    testSuiteEnv({ localappdata: "", xdg_cache_home: "D:\\FromXdg", USERPROFILE: "C:\\Users\\Alice" }, "C:\\Repo", winProbe).NODE_COMPILE_CACHE,
    "D:\\FromXdg\\gdd-node-compile-cache",
  );
  assert.equal(
    testSuiteEnv({ LOCALAPPDATA: "", XDG_CACHE_HOME: "", userprofile: "C:\\Users\\Alice" }, "C:\\Repo", winProbe).NODE_COMPILE_CACHE,
    "C:\\Users\\Alice\\AppData\\Local\\gdd-node-compile-cache",
  );
  assert.equal(
    testSuiteEnv({ LOCALAPPDATA: "", XDG_CACHE_HOME: "", USERPROFILE: "" }, "C:\\Repo", winProbe).NODE_COMPILE_CACHE,
    "C:\\Users\\Fallback\\AppData\\Local\\gdd-node-compile-cache",
  );
  assert.equal(
    testSuiteEnv({ LOCALAPPDATA: "D:\\WithUid" }, "C:\\Repo", { ...winProbe, uid: 42 }).NODE_COMPILE_CACHE,
    "D:\\WithUid\\gdd-node-compile-cache-42",
  );

  // Throwing homedir() / probe.homedir() (e.g., ERR_SYSTEM_ERROR) skips NODE_COMPILE_CACHE safely across darwin, linux, and win32
  const throwingHomedir = () => {
    const err = new Error("homedir unavailable");
    err.code = "ERR_SYSTEM_ERROR";
    throw err;
  };
  for (const platform of ["darwin", "linux", "win32"]) {
    const out = testSuiteEnv(
      { PATH: "/usr/bin", FORCE_COLOR: "1", XDG_CACHE_HOME: "", HOME: "", LOCALAPPDATA: "", USERPROFILE: "" },
      platform === "win32" ? "C:\\Repo" : workspace,
      { platform, path: platform === "win32" ? win32 : undefined, homedir: throwingHomedir },
    );
    assert.equal(Object.hasOwn(out, "NODE_COMPILE_CACHE"), false, `throwing homedir must skip cache on ${platform}`);
    assert.equal(Object.hasOwn(out, "FORCE_COLOR"), false);
  }
});
