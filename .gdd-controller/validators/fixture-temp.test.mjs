// Process designer: Rodney Willis
//
// Coverage for fixture-temp.mjs, and the guard that keeps every test file on it.
import { FIXTURE_RUN_MARKER, fixtureDir, removeTree, runDirectory, sweepDeadRuns } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs, { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const helperUrl = pathToFileURL(join(here, "fixture-temp.mjs")).href;
const TEST_DIRS = [here, join(here, "..", "..", ".gdd-app", "test")];
// Every .js, .cjs, and .mjs file under the two test trees is a test file.
// The helper and the validator CLI are not: loading the helper from the CLI
// would point that process at a run directory.
const NOT_A_TEST = new Set(["fixture-temp.mjs", "validate.mjs"]);
function isTestSource(name) {
  return /\.(?:mjs|cjs|js)$/.test(name) && !NOT_A_TEST.has(name);
}
function refuseUnclassified(message) {
  const error = new Error(`fixture guard: ${message}`);
  error.code = "unrecognized_call_form";
  throw error;
}

function testFiles(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch (error) {
      if (error.code === "EACCES" || error.code === "EPERM") refuseUnclassified(`unreadable test directory ${current}`);
      throw error;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        if (isTestSource(entry.name)) refuseUnclassified(`unrecognized test entry ${path}`);
        continue;
      }
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (entry.isFile()) {
        if (isTestSource(entry.name)) found.push(path);
        continue;
      }
      if (isTestSource(entry.name)) refuseUnclassified(`unrecognized test entry ${path}`);
    }
  };
  walk(dir);
  return found;
}

// A test file loads the helper before anything from node:fs, so the helper's
// mkdtemp replacement is in place before any top-level code can capture the
// real function. Comment lines are ignored; the helper may be imported for
// side effect, by name, or required.
const LOADS_HELPER = /^\s*(?:import\b[^;]*["'][^"']*fixture-temp\.mjs["']|(?:const|let|var)?[^/]*require\(\s*["'][^"']*fixture-temp\.mjs["']\s*\))/;
const LOADS_FS = /^\s*(?:import\b[^;]*["'](?:node:)?fs(?:\/promises)?["']|[^/]*require\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\))/;
function loadsHelper(source) {
  for (const line of source.split("\n")) {
    if (/^\s*\/\//.test(line)) continue;
    if (LOADS_HELPER.test(line)) return true;
    if (LOADS_FS.test(line)) return false;
  }
  return false;
}

function stamp(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, FIXTURE_RUN_MARKER), "1\n");
}

function deadPid() {
  const result = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  return Number(result.stdout);
}

// A nested `node --test` inherits NODE_TEST_CONTEXT and reports to this
// runner instead of exiting with its own status; drop it.
function childEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runs(base) {
  return readdirSync(base).filter((name) => name.startsWith("gdd-test-run-"));
}

// verifies: B-6eaf24fa
test("every test file loads fixture-temp.mjs before node:fs", () => {
  const offenders = [];
  for (const dir of TEST_DIRS) {
    for (const path of testFiles(dir)) {
      if (!loadsHelper(readFileSync(path, "utf8"))) offenders.push(path);
    }
  }
  assert.deepEqual(offenders, []);
  assert.equal(loadsHelper('import test from "node:test";\n'), false);
  assert.equal(loadsHelper('import "./fixture-temp.mjs";\n'), true);
  assert.equal(loadsHelper('import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";\n'), true);
  assert.equal(loadsHelper('require("./fixture-temp.mjs");\n'), true);
  assert.equal(loadsHelper('// require("./fixture-temp.mjs");\n'), false);
  assert.equal(loadsHelper('import { readFileSync } from "node:fs";\nimport "./fixture-temp.mjs";\n'), false);
  assert.equal(loadsHelper('import "./fixture-temp.mjs";\nimport { readFileSync } from "node:fs";\n'), true);
});

// verifies: B-6eaf24fa
test("a test that calls mkdtemp directly fails, however the function is reached", () => {
  const probe = fixtureDir("gdd-direct-");
  // [imports, statement]: the imports sit at module top, the statement runs in a try.
  const forms = {
    named: ['import { mkdtempSync } from "node:fs";', 'mkdtempSync(join(tmpdir(), "x-"));'],
    computed: ['import * as fs from "node:fs";', 'fs["mkdt" + "empSync"](join(tmpdir(), "x-"));'],
    callback: ['import fs from "node:fs";', 'fs.mkdtemp(join(tmpdir(), "x-"), () => {});'],
    promises: ['import { mkdtemp } from "node:fs/promises";', 'await mkdtemp(join(tmpdir(), "x-"));'],
    fsPromises: ['import fs from "node:fs";', 'await fs.promises.mkdtemp(join(tmpdir(), "x-"));'],
    ...(process.getBuiltinModule("node:fs").mkdtempDisposableSync ? {
      disposableSync: ['import fs from "node:fs";', 'fs.mkdtempDisposableSync(join(tmpdir(), "x-"));'],
    } : {}),
    ...(process.getBuiltinModule("node:fs/promises").mkdtempDisposable ? {
      disposablePromise: ['import * as fsPromises from "node:fs/promises";', 'await fsPromises.mkdtempDisposable(join(tmpdir(), "x-"));'],
    } : {}),
    required: ['import { createRequire } from "node:module";', 'createRequire(import.meta.url)("fs").mkdtempSync(join(tmpdir(), "x-"));'],
    builtin: ['', 'process.getBuiltinModule("node:fs").mkdtempSync(join(tmpdir(), "x-"));'],
    dynamic: ['', '(await import("node:fs")).default.mkdtempSync(join(tmpdir(), "x-"));'],
    alias: ['import { mkdtempSync as make } from "node:fs";', 'const { [["mkdtempSync"][0]]: again } = await import("node:fs"); again(join(tmpdir(), "x-")); make(join(tmpdir(), "y-"));'],
  };
  const codes = {};
  for (const [name, [imports, body]] of Object.entries(forms)) {
    const path = join(probe, `${name}.mjs`);
    writeFileSync(path, `import ${JSON.stringify(helperUrl)};\nimport { join } from "node:path";\nimport { tmpdir } from "node:os";\n${imports}\nlet outcome = "allowed";\ntry { ${body} } catch (error) { outcome = String(error.code); }\nprocess.stdout.write("<" + outcome + ">");\n`);
    const output = spawnSync(process.execPath, [path], { encoding: "utf8", env: { ...childEnv(), GDD_FIXTURE_TEST_TREE: probe } }).stdout;
    codes[name] = /<([^>]*)>/.exec(output)?.[1] ?? output;
  }
  assert.deepEqual(codes, Object.fromEntries(Object.keys(forms).map((name) => [name, "direct_mkdtemp"])));
  // A relative or empty GDD_FIXTURE_TEST_TREE adds nothing: the same probe is then outside every tree.
  for (const value of ["", "relative/dir"]) {
    const output = spawnSync(process.execPath, [join(probe, "named.mjs")], { encoding: "utf8", env: { ...childEnv(), GDD_FIXTURE_TEST_TREE: value } }).stdout;
    assert.equal(/<([^>]*)>/.exec(output)?.[1], "allowed");
  }
});

// verifies: B-6eaf24fa
test("a short ambient stack still distinguishes test and controller callers", () => {
  const probe = fixtureDir("gdd-short-stack-");
  const outside = join(runDirectory(), "..", `gdd-short-stack-${process.pid}.mjs`);
  const main = join(probe, "probe.mjs");
  writeFileSync(outside, 'import { mkdtempSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os"; export const make = () => mkdtempSync(join(tmpdir(), "lib-"));\n');
  try {
    writeFileSync(main, `import ${JSON.stringify(helperUrl)};\nimport { mkdtempSync } from "node:fs";\nimport { join } from "node:path";\nimport { tmpdir } from "node:os";\nimport { make } from ${JSON.stringify(pathToFileURL(outside).href)};\nError.stackTraceLimit = 1;\nlet code = "allowed";\ntry { mkdtempSync(join(tmpdir(), "test-")); } catch (error) { code = error.code; }\nprocess.stdout.write(JSON.stringify({ code, controller: make().startsWith(process.env.TMPDIR), limit: Error.stackTraceLimit }));\n`);
    const result = spawnSync(process.execPath, [main], { encoding: "utf8", env: { ...childEnv(), GDD_FIXTURE_TEST_TREE: probe } });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { code: "direct_mkdtemp", controller: true, limit: 1 });
  } finally {
    removeTree(outside);
  }
});

// verifies: B-6eaf24fa
test("mkdtempDisposableSync is guarded when Node provides it", () => {
  if (!process.getBuiltinModule("node:fs").mkdtempDisposableSync) return;
  const probe = fixtureDir("gdd-disposable-");
  const main = join(probe, "probe.mjs");
  writeFileSync(main, `import ${JSON.stringify(helperUrl)};\nimport { mkdtempDisposableSync } from "node:fs";\nimport { join } from "node:path";\nimport { tmpdir } from "node:os";\nlet code = "allowed";\ntry { mkdtempDisposableSync(join(tmpdir(), "test-")); } catch (error) { code = error.code; }\nprocess.stdout.write(code);\n`);
  const result = spawnSync(process.execPath, [main], { encoding: "utf8", env: { ...childEnv(), GDD_FIXTURE_TEST_TREE: probe } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "direct_mkdtemp");
});

// verifies: B-6eaf24fa
test("plain helper import prints nothing", () => {
  const result = spawnSync(process.execPath, [join(here, "fixture-temp.mjs")], { encoding: "utf8", env: childEnv() });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
});

// verifies: B-6eaf24fa
test("fixtureDir still allocates after the helper replaces mkdtemp", () => {
  const dir = fixtureDir("gdd-after-");
  assert.ok(existsSync(dir));
});

// verifies: B-6eaf24fa
test("controller code a test runs in-process keeps mkdtemp, inside the run directory", async () => {
  const probe = fixtureDir("gdd-lib-");
  const lib = join(probe, "lib.mjs");
  const main = join(probe, "probe.mjs");
  // A module outside the test trees stands in for refstore.mjs.
  const outside = join(runDirectory(), "..", `gdd-lib-probe-${process.pid}.mjs`);
  writeFileSync(outside, 'import { mkdtempSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os"; export const make = () => mkdtempSync(join(tmpdir(), "lib-"));\n');
  try {
    writeFileSync(main, `import ${JSON.stringify(helperUrl)};\nimport { make } from ${JSON.stringify(pathToFileURL(outside).href)};\nimport { runDirectory } from ${JSON.stringify(helperUrl)};\nconst made = make();\nprocess.stdout.write("<" + made.startsWith(runDirectory()) + ">");\n`);
    const output = spawnSync(process.execPath, [main], { encoding: "utf8", env: childEnv() }).stdout;
    assert.equal(/<([^>]*)>/.exec(output)?.[1], "true");
  } finally {
    removeTree(outside);
  }
  assert.ok(lib);
});

// verifies: B-6eaf24fa
test("code with no file, such as eval, is refused as a test caller", () => {
  const probe = fixtureDir("gdd-eval-");
  const main = join(probe, "eval.mjs");
  writeFileSync(main, `import ${JSON.stringify(helperUrl)};\nlet outcome = "allowed";\ntry { new Function("fs", "return fs.mkdtempSync('/tmp/e-')")(process.getBuiltinModule("node:fs")); } catch (error) { outcome = String(error.code); }\nprocess.stdout.write("<" + outcome + ">");\n`);
  const output = spawnSync(process.execPath, [main], { encoding: "utf8", env: childEnv() }).stdout;
  assert.equal(/<([^>]*)>/.exec(output)?.[1], "direct_mkdtemp");
});

// verifies: B-6eaf24fa
test("the guard sees nested test files and js or cjs files, and skips a symlink", () => {
  const root = fixtureDir("gdd-walk-");
  const nested = join(root, "nested");
  mkdirSync(nested, { recursive: true });
  const paths = [
    join(root, "a.test.mjs"),
    join(root, "probe.js"),
    join(root, "test-probe.mjs"),
    join(nested, "b.test.js"),
    join(nested, "c.test.cjs"),
    join(nested, "d.test.mjs"),
    join(nested, "probe.cjs"),
  ];
  for (const path of paths) writeFileSync(path, "");
  writeFileSync(join(root, "fixture-temp.mjs"), "");
  writeFileSync(join(root, "validate.mjs"), "");
  writeFileSync(join(nested, "readme.md"), "");
  const outside = join(root, "..", "outside-walk");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "e.test.mjs"), "");
  assert.deepEqual(testFiles(root).sort(), paths.sort());
  assert.equal(testFiles(root).some((path) => path.includes(`${sep}lib${sep}`)), false);
  if (process.platform === "win32") symlinkSync(outside, join(root, "link.test.js"), "junction");
  else symlinkSync(paths[0], join(root, "link.test.js"));
  assert.throws(() => testFiles(root), (error) => error.code === "unrecognized_call_form");
});

// verifies: B-6eaf24fa
test("fixtureDir places every fixture inside this process's run directory", () => {
  const dir = fixtureDir("gdd-probe-");
  const parent = dirname(dir);
  assert.match(parent, new RegExp(`gdd-test-run-${process.pid}-\\d+$`));
  assert.equal(dirname(fixtureDir("gdd-probe-")), parent);
});

// verifies: B-6eaf24fa
test("a process this test spawns writes its temp files inside the run directory", () => {
  const run = dirname(fixtureDir("gdd-probe-"));
  assert.equal(process.env.TMPDIR, run);
  const child = spawnSync(process.execPath, ["-e", "process.stdout.write(require('node:os').tmpdir())"], { encoding: "utf8" });
  assert.equal(child.stdout, run);
});

// verifies: B-6eaf24fa
test("the sweep removes only marked run directories whose pid is dead", () => {
  const base = fixtureDir("gdd-sweep-");
  const dead = deadPid();
  const deadRun = join(base, `gdd-test-run-${dead}-1`);
  const unmarked = join(base, `gdd-test-run-${dead}-7`);
  const strayFile = join(base, `gdd-test-run-${dead}-8`);
  const liveRun = join(base, `gdd-test-run-${process.pid}-2`);
  const parentRun = join(base, `gdd-test-run-${process.ppid}-3`);
  const unrelated = join(base, `gdd-controller-${dead}`);
  const lookalike = join(base, `gdd-test-run-${dead}-x`);
  try {
    for (const dir of [deadRun, unmarked, liveRun, parentRun, unrelated, lookalike]) {
      mkdirSync(join(dir, "inner"), { recursive: true });
      writeFileSync(join(dir, "inner", "f"), "x");
    }
    for (const dir of [deadRun, liveRun, parentRun]) stamp(dir);
    writeFileSync(strayFile, "not a directory");
    assert.deepEqual(sweepDeadRuns(base), [`gdd-test-run-${dead}-1`]);
    assert.equal(existsSync(deadRun), false);
    for (const path of [unmarked, strayFile, liveRun, parentRun, unrelated, lookalike]) assert.equal(existsSync(path), true, path);
    assert.deepEqual(sweepDeadRuns(join(base, "missing")), []);
  } finally {
    // These two names use this process's pid and its parent's. removeRunDir
    // keeps the whole run while either remains, so the exit sweep would leave it.
    removeTree(liveRun);
    removeTree(parentRun);
  }
});

// verifies: B-6eaf24fa
test("the sweep keeps a dead parent that holds a live nested run and drops one whose nested run is dead", () => {
  const base = fixtureDir("gdd-nest-");
  const dead = deadPid();
  // Not a real pid. The injected predicate is the only thing that calls it alive,
  // so this process's own exit sweep still sees a dead name and can reclaim it.
  const live = 2_000_000_001;
  const alive = (pid) => pid === live;
  const held = join(base, `gdd-test-run-${dead}-1`);
  const liveNested = join(held, "fixtures", `gdd-test-run-${live}-2`);
  stamp(held);
  stamp(liveNested);
  writeFileSync(join(liveNested, "kept"), "x");
  const unmarkedParent = join(base, `gdd-test-run-${dead}-5`);
  stamp(unmarkedParent);
  mkdirSync(join(unmarkedParent, `gdd-test-run-${live}-6`));
  assert.deepEqual(sweepDeadRuns(base, alive), []);
  assert.equal(existsSync(join(liveNested, "kept")), true);
  assert.equal(existsSync(unmarkedParent), true);

  const gone = join(base, `gdd-test-run-${dead}-3`);
  const deadNested = join(gone, `gdd-test-run-${dead}-4`);
  stamp(gone);
  stamp(deadNested);
  writeFileSync(join(deadNested, "f"), "x");
  assert.deepEqual(sweepDeadRuns(base, alive).sort(), [`gdd-test-run-${dead}-3`]);
  assert.equal(existsSync(gone), false);
  assert.equal(existsSync(held), true);
});

// verifies: B-6eaf24fa
test("the sweep keeps a dead parent when a nested run cannot be listed", () => {
  const base = fixtureDir("gdd-opaque-");
  const dead = deadPid();
  const parent = join(base, `gdd-test-run-${dead}-1`);
  const nested = join(parent, `gdd-test-run-${dead}-2`);
  stamp(parent);
  stamp(nested);
  chmodSync(nested, 0o000);
  const restoreFs = [];
  if (process.platform === "win32") {
    let locked = true;
    const realReaddirSync = fs.readdirSync;
    const realChmodSync = fs.chmodSync;
    fs.readdirSync = (path, ...rest) => {
      if (locked && path === nested) throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: "EACCES", syscall: "scandir", path });
      return realReaddirSync(path, ...rest);
    };
    fs.chmodSync = (path, mode) => {
      if (path === nested && (mode & 0o700) === 0o700) locked = false;
      return realChmodSync(path, mode);
    };
    syncBuiltinESMExports();
    restoreFs.push(() => { fs.readdirSync = realReaddirSync; fs.chmodSync = realChmodSync; syncBuiltinESMExports(); });
  }
  try {
    assert.deepEqual(sweepDeadRuns(base), []);
    assert.equal(existsSync(parent), true);
  } finally {
    chmodSync(nested, 0o700);
    for (const restore of restoreFs) restore();
  }
  assert.deepEqual(sweepDeadRuns(base), [`gdd-test-run-${dead}-1`]);
  assert.equal(existsSync(parent), false);
});

// verifies: B-6eaf24fa
test("the sweep reclaims a dead run whose unlistable directory is not a nested run", () => {
  const base = fixtureDir("gdd-mode0-");
  const dead = deadPid();
  const parent = join(base, `gdd-test-run-${dead}-1`);
  const refs = join(parent, "gdd-refstore-x", "primary", ".git", "refs");
  mkdirSync(refs, { recursive: true });
  stamp(parent);
  chmodSync(refs, 0o000);
  try {
    assert.deepEqual(sweepDeadRuns(base), [`gdd-test-run-${dead}-1`]);
    assert.equal(existsSync(parent), false);
  } finally {
    if (existsSync(refs)) chmodSync(refs, 0o700);
  }
});

// verifies: B-6eaf24fa
test("the sweep reclaims a dead run when a directory can be listed but not searched", () => {
  const base = fixtureDir("gdd-search-");
  const dead = deadPid();
  try {
    for (const [mode, suffix] of [[0o400, "400"], [0o600, "600"]]) {
      const parent = join(base, `gdd-test-run-${dead}-${suffix}`);
      const cover = join(parent, "cover");
      const inner = join(cover, "inner");
      mkdirSync(inner, { recursive: true });
      stamp(parent);
      chmodSync(inner, 0o000);
      chmodSync(cover, mode);
    }
    assert.deepEqual(sweepDeadRuns(base).sort(), [`gdd-test-run-${dead}-400`, `gdd-test-run-${dead}-600`]);
    assert.equal(existsSync(join(base, `gdd-test-run-${dead}-400`)), false);
    assert.equal(existsSync(join(base, `gdd-test-run-${dead}-600`)), false);
  } finally {
    for (const suffix of ["400", "600"]) {
      const parent = join(base, `gdd-test-run-${dead}-${suffix}`);
      const cover = join(parent, "cover");
      const inner = join(cover, "inner");
      if (existsSync(cover)) chmodSync(cover, 0o700);
      if (existsSync(inner)) chmodSync(inner, 0o700);
      if (existsSync(parent)) removeTree(parent);
    }
  }
});

// verifies: B-6eaf24fa
test("exit cleanup reclaims a run when a directory can be listed but not searched", () => {
  const sandbox = fixtureDir("gdd-search-exit-");
  try {
    for (const mode of [0o400, 0o600]) {
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
        import { runDirectory } from ${JSON.stringify(helperUrl)};
        import { chmodSync, mkdirSync } from "node:fs";
        import { join } from "node:path";
        const cover = join(runDirectory(), "cover");
        const inner = join(cover, "inner");
        mkdirSync(inner, { recursive: true });
        chmodSync(inner, 0o000);
        chmodSync(cover, ${mode});
      `], { env: { ...childEnv(), TMPDIR: sandbox, TMP: sandbox, TEMP: sandbox }, encoding: "utf8", timeout: 30_000 });
      assert.equal(result.status, 0, result.stderr);
    }
    assert.deepEqual(runs(sandbox), []);
  } finally {
    for (const name of runs(sandbox)) {
      const cover = join(sandbox, name, "cover");
      const inner = join(cover, "inner");
      if (existsSync(cover)) chmodSync(cover, 0o700);
      if (existsSync(inner)) chmodSync(inner, 0o700);
      removeTree(join(sandbox, name));
    }
  }
});

// verifies: B-6eaf24fa
test("the sweep keeps a live nested run sitting inside a directory that can be listed but not searched", () => {
  const base = fixtureDir("gdd-search-live-");
  const dead = deadPid();
  const parent = join(base, `gdd-test-run-${dead}-1`);
  const cover = join(parent, "cover");
  const nested = join(cover, `gdd-test-run-${process.pid}-2`);
  stamp(parent);
  stamp(nested);
  chmodSync(cover, 0o400);
  try {
    assert.deepEqual(sweepDeadRuns(base), []);
    if (existsSync(cover)) chmodSync(cover, 0o700);
    assert.equal(existsSync(join(nested, FIXTURE_RUN_MARKER)), true);
  } finally {
    if (existsSync(cover)) chmodSync(cover, 0o700);
    if (existsSync(nested)) removeTree(nested);
  }
});

// verifies: B-6eaf24fa
test("the sweep reclaims a dead nested run behind a directory that can be listed but not searched", () => {
  const base = fixtureDir("gdd-search-dead-");
  const dead = deadPid();
  const parent = join(base, `gdd-test-run-${dead}-1`);
  const cover = join(parent, "cover");
  const nested = join(cover, `gdd-test-run-${dead}-2`);
  stamp(parent);
  stamp(nested);
  chmodSync(cover, 0o400);
  try {
    assert.deepEqual(sweepDeadRuns(base), [`gdd-test-run-${dead}-1`]);
    assert.equal(existsSync(parent), false);
  } finally {
    if (existsSync(cover)) chmodSync(cover, 0o700);
    if (existsSync(parent)) removeTree(parent);
  }
});

// verifies: B-6eaf24fa
test("the sweep keeps an unlistable nested run behind a directory that can be listed but not searched", () => {
  const base = fixtureDir("gdd-search-opaque-");
  const dead = deadPid();
  const parent = join(base, `gdd-test-run-${dead}-1`);
  const cover = join(parent, "cover");
  const nested = join(cover, `gdd-test-run-${dead}-2`);
  stamp(parent);
  stamp(nested);
  chmodSync(nested, 0o000);
  chmodSync(cover, 0o400);
  const restoreFs = [];
  if (process.platform === "win32") {
    let coverLocked = true;
    let nestedLocked = true;
    const realReaddirSync = fs.readdirSync;
    const realLstatSync = fs.lstatSync;
    const realChmodSync = fs.chmodSync;
    fs.readdirSync = (path, ...rest) => {
      if (coverLocked && path === nested) throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: "EACCES", syscall: "scandir", path });
      if (nestedLocked && path === nested) throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: "EACCES", syscall: "scandir", path });
      return realReaddirSync(path, ...rest);
    };
    fs.lstatSync = (path, ...rest) => {
      if (coverLocked && path === nested) throw Object.assign(new Error(`EACCES: permission denied, lstat '${path}'`), { code: "EACCES", syscall: "lstat", path });
      return realLstatSync(path, ...rest);
    };
    fs.chmodSync = (path, mode) => {
      if (path === cover && (mode & 0o700) === 0o700) coverLocked = false;
      if (path === nested && (mode & 0o700) === 0o700) nestedLocked = false;
      return realChmodSync(path, mode);
    };
    syncBuiltinESMExports();
    restoreFs.push(() => { fs.readdirSync = realReaddirSync; fs.lstatSync = realLstatSync; fs.chmodSync = realChmodSync; syncBuiltinESMExports(); });
  }
  try {
    assert.deepEqual(sweepDeadRuns(base), []);
    assert.equal(existsSync(parent), true);
  } finally {
    if (existsSync(cover)) chmodSync(cover, 0o700);
    if (existsSync(nested)) chmodSync(nested, 0o700);
    for (const restore of restoreFs) restore();
  }
  assert.deepEqual(sweepDeadRuns(base), [`gdd-test-run-${dead}-1`]);
  assert.equal(existsSync(parent), false);
});

// verifies: B-6eaf24fa
test("the sweep keeps a dead run when a live nested run sits inside an unlistable directory", () => {
  const base = fixtureDir("gdd-mode0-live-");
  const dead = deadPid();
  const parent = join(base, `gdd-test-run-${dead}-1`);
  const cover = join(parent, "sealed");
  const nested = join(cover, `gdd-test-run-${process.pid}-2`);
  stamp(parent);
  stamp(nested);
  chmodSync(cover, 0o000);
  try {
    assert.deepEqual(sweepDeadRuns(base), []);
    assert.equal(existsSync(join(nested, FIXTURE_RUN_MARKER)), true);
  } finally {
    if (existsSync(cover)) chmodSync(cover, 0o700);
  }
});

// verifies: B-6eaf24fa
test("a run directory holding read-only fixture directories is still reclaimed", () => {
  const base = fixtureDir("gdd-readonly-");
  const run = join(base, `gdd-test-run-${deadPid()}-4`);
  const locked = join(run, "gdd-revert-x", "locked", "deeper");
  mkdirSync(locked, { recursive: true });
  writeFileSync(join(locked, "f"), "x");
  stamp(run);
  chmodSync(locked, 0o500);
  chmodSync(dirname(locked), 0o500);
  sweepDeadRuns(base);
  assert.equal(existsSync(run), false);
  const direct = join(base, "direct", "ro");
  mkdirSync(direct, { recursive: true });
  writeFileSync(join(direct, "f"), "x");
  chmodSync(direct, 0o500);
  removeTree(join(base, "direct"));
  assert.equal(existsSync(join(base, "direct")), false);
});

// verifies: B-6eaf24fa
test("a chmod that fails with EINVAL because another sweeper removed the entry is tolerated; one on a present entry still fails", () => {
  // macOS reports EINVAL for a chmod racing removal; Linux cannot, so the race is injected.
  const tree = () => {
    const top = join(fixtureDir("gdd-einval-"), "run");
    const locked = join(top, "gdd-x", "ro");
    mkdirSync(join(locked, "d0"), { recursive: true });
    writeFileSync(join(locked, "d0", "f"), "x");
    chmodSync(locked, 0o500);
    return { top, target: join(locked, "d0") };
  };
  const realChmodSync = fs.chmodSync;
  const realRmSync = fs.rmSync;
  const withChmod = (top, target, removeFirst, body) => {
    let calls = 0;
    let unlocked = false;
    fs.chmodSync = (path, mode) => {
      if (path === dirname(target) && (mode & 0o700) === 0o700) unlocked = true;
      if (path !== target) return realChmodSync(path, mode);
      calls += 1;
      if (removeFirst) rmSync(target, { recursive: true, force: true });
      throw Object.assign(new Error(`EINVAL: invalid argument, chmod '${target}'`), { code: "EINVAL", syscall: "chmod", path: target });
    };
    if (process.platform === "win32") {
      fs.rmSync = (path, options) => {
        if (!unlocked && path === top) {
          throw Object.assign(new Error(`EPERM: operation not permitted, rmdir '${path}'`), { code: "EPERM", syscall: "rmdir", path });
        }
        return realRmSync(path, options);
      };
    }
    syncBuiltinESMExports();
    try { body(); } finally {
      fs.chmodSync = realChmodSync;
      fs.rmSync = realRmSync;
      syncBuiltinESMExports();
    }
    return calls;
  };
  const raced = tree();
  assert.equal(withChmod(raced.top, raced.target, true, () => removeTree(raced.top)), 1);
  assert.equal(existsSync(raced.top), false);
  const present = tree();
  assert.equal(withChmod(present.top, present.target, false, () => assert.throws(() => removeTree(present.top), { code: "EINVAL" })), 5);
  assert.equal(existsSync(present.target), true);
  removeTree(present.top);
  assert.equal(existsSync(present.top), false);
});

// verifies: B-6eaf24fa
test("processes starting together can sweep the same dead run directory without failing", async () => {
  const sandbox = fixtureDir("gdd-concurrent-");
  for (let n = 0; n < 3; n += 1) {
    const run = join(sandbox, `gdd-test-run-${deadPid()}-${n}`);
    const locked = join(run, "gdd-x", "ro");
    for (let i = 0; i < 50; i += 1) mkdirSync(join(locked, `d${i}`), { recursive: true });
    stamp(run);
    chmodSync(locked, 0o500);
  }
  const load = () => new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `import ${JSON.stringify(helperUrl)};`], { env: { ...process.env, TMPDIR: sandbox, TMP: sandbox, TEMP: sandbox }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.once("exit", (code) => { clearTimeout(timer); resolve({ code, stderr }); });
  });
  const results = await Promise.all([load(), load(), load(), load()]);
  for (const result of results) assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(runs(sandbox), []);
});

// verifies: B-6eaf24fa
test("a passing and a failing test file both leave no run directory behind", () => {
  const sandbox = fixtureDir("gdd-sandbox-");
  const file = join(sandbox, "probe.test.mjs");
  writeFileSync(file, [
    `import { fixtureDir } from ${JSON.stringify(helperUrl)};`,
    `import test from "node:test";`,
    `import { writeFileSync } from "node:fs";`,
    `import { join } from "node:path";`,
    `test("pass", () => { writeFileSync(join(fixtureDir("gdd-a-"), "f"), "x"); });`,
    `test("fail", () => { fixtureDir("gdd-b-"); throw new Error("expected"); });`,
  ].join("\n"));
  const tmp = join(sandbox, "tmp");
  mkdirSync(tmp);
  const result = spawnSync(process.execPath, ["--test", file], { env: { ...childEnv(), TMPDIR: tmp, TMP: tmp, TEMP: tmp }, encoding: "utf8", timeout: 60_000 });
  assert.notEqual(result.status, 0, "the failing test must fail the run");
  assert.match(result.stdout, /pass 1\b/);
  assert.match(result.stdout, /fail 1\b/);
  assert.deepEqual(readdirSync(tmp), []);
});

// verifies: B-6eaf24fa
test("a killed run's directory is reclaimed by the next process that loads the helper", async () => {
  const sandbox = fixtureDir("gdd-killed-");
  const env = { ...process.env, TMPDIR: sandbox, TMP: sandbox, TEMP: sandbox };
  const script = `import { fixtureDir } from ${JSON.stringify(helperUrl)};\nconsole.log(fixtureDir("gdd-held-"));\nsetInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env, stdio: ["ignore", "pipe", "inherit"] });
  const fixture = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("child did not report a fixture within 30s")), 30_000);
    child.stdout.once("data", (chunk) => { clearTimeout(timer); resolve(String(chunk).trim()); });
  });
  const killed = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await killed;
  assert.equal(existsSync(fixture), true, "SIGKILL skips every cleanup hook");
  const killedName = `gdd-test-run-${child.pid}-${dirname(fixture).split("-").pop()}`;
  assert.deepEqual(runs(sandbox), [killedName]);
  const dead = deadPid();
  const unmarked = join(sandbox, `gdd-test-run-${dead}-9`);
  mkdirSync(unmarked);
  const strayFile = join(sandbox, `gdd-test-run-${dead}-8`);
  writeFileSync(strayFile, "not a directory");
  const next = spawnSync(process.execPath, ["--input-type=module", "-e", `import ${JSON.stringify(helperUrl)};`], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(existsSync(join(sandbox, killedName)), false);
  assert.equal(existsSync(unmarked), true);
  assert.equal(existsSync(strayFile), true);
});

async function waitDead(pid) {
  const start = Date.now();
  while (Date.now() - start < 5_000) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "EPERM") throw error;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`pid ${pid} was still alive after the test tried to stop it`);
}

async function assertLiveNestedSurvives(mode) {
  const sandbox = fixtureDir(`gdd-nested-${mode}-`);
  const env = { ...childEnv(), TMPDIR: sandbox, TMP: sandbox, TEMP: sandbox };
  const childCode = [
    `import { fixtureDir } from ${JSON.stringify(helperUrl)};`,
    `console.log(JSON.stringify({ pid: process.pid, fixture: fixtureDir("gdd-live-") }));`,
    `setInterval(() => {}, 1000);`,
  ].join("\n");
  const onChild = mode === "exit"
    ? `c.stdout.once("data", (b) => { process.stdout.write(b); c.unref(); setTimeout(() => process.exit(0), 50); });`
    : `c.stdout.once("data", (b) => { process.stdout.write(b); });`;
  const parentCode = [
    `import ${JSON.stringify(helperUrl)};`,
    `import { spawn } from "node:child_process";`,
    `const c = spawn(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(childCode)}], { detached: process.platform === "win32", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });`,
    onChild,
    `setInterval(() => {}, 1000);`,
  ].join("\n");
  const parent = spawn(process.execPath, ["--input-type=module", "-e", parentCode], { env, stdio: ["ignore", "pipe", "inherit"] });
  let childPid = 0;
  try {
    const raw = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("parent did not report the nested fixture")), 20_000);
      let text = "";
      let settled = false;
      parent.stdout.on("data", (chunk) => {
        text += chunk;
        const line = text.split("\n").find((item) => item.startsWith("{"));
        if (!line || settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(line);
      });
      parent.once("exit", (code) => {
        if (settled) return;
        clearTimeout(timer);
        reject(new Error(`parent exited ${code} before reporting a fixture: ${text}`));
      });
    });
    const info = JSON.parse(raw);
    childPid = info.pid;
    assert.equal(existsSync(info.fixture), true);
    if (mode === "kill") {
      const ended = new Promise((resolve) => parent.once("exit", resolve));
      parent.kill("SIGKILL");
      await ended;
    } else {
      const code = await new Promise((resolve) => parent.once("exit", resolve));
      assert.equal(code, 0);
    }
    assert.equal(existsSync(info.fixture), true, "the parent's own removal must leave the live nested run");
    let alive = true;
    try { process.kill(childPid, 0); } catch { alive = false; }
    assert.equal(alive, true);
    const sweep = spawnSync(process.execPath, ["--input-type=module", "-e", `import ${JSON.stringify(helperUrl)};`], { env, encoding: "utf8", timeout: 30_000 });
    assert.equal(sweep.status, 0, sweep.stderr);
    assert.equal(existsSync(info.fixture), true, "a later sweep must leave the live nested run");
  } finally {
    if (childPid) {
      try { process.kill(childPid, "SIGKILL"); } catch { /* already gone */ }
      await waitDead(childPid);
    }
    try { parent.kill("SIGKILL"); } catch { /* already gone */ }
  }
}

// verifies: B-6eaf24fa
test("killing a parent leaves a live nested helper run for the next sweep", async () => {
  await assertLiveNestedSurvives("kill");
});

// verifies: B-6eaf24fa
test("a parent that exits leaves a live nested helper run for the next sweep", async () => {
  await assertLiveNestedSurvives("exit");
});
