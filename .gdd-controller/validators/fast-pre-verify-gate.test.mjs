/* Process designer: Rodney Willis */
// Integration tests for configurable fast pre_verify checks in .gdd/tests.json,
// fail-fast Phase 1 execution in gdd release verify, and opt-in --with-fast-gate
// in gdd preflight --release.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";
import { runPreVerifyChecks } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const reporter = process.platform === "win32" ? new URL("../lib/node-test-reporter.mjs", import.meta.url).href : fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));
const NOW = "2026-11-26T12:00:00.000Z";

function cleanEnv(home, extra = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  delete env.GDD_SUITE_LOCK_HELD;
  delete env.GDD_SUITE_WAIT_SECONDS;
  return { ...env, GDD_GATES_RUNNING: "1", ...(home ? { GDD_HOME: home } : {}), ...extra };
}

function gdd(workspace, args, { home = null, env = {} } = {}) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args],
    { encoding: "utf8", env: cleanEnv(home, env), maxBuffer: 20 * 1024 * 1024 },
  );
  let body = null;
  if (result.stdout) {
    try { body = JSON.parse(result.stdout); } catch { body = null; }
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, body };
}

function gddAsync(workspace, args, { home = null, env = {}, onStderr = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args],
      { env: cleanEnv(home, env) },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      stderr += text;
      if (onStderr) onStderr(stderr);
    });
    child.on("close", (status) => {
      let body = null;
      try { body = JSON.parse(stdout); } catch { body = null; }
      resolve({ status, stdout, stderr, body });
    });
  });
}

function git(workspace, ...args) {
  const result = spawnSync("git", ["-C", workspace, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(workspace, message = "fixture commit") {
  git(workspace, "add", ".");
  if (git(workspace, "status", "--short") !== "") git(workspace, "commit", "-qm", message);
  return git(workspace, "rev-parse", "HEAD");
}

function initRepo(t, prefix = "gdd-fast-pre-verify-") {
  const root = fixtureDir(prefix);
  const home = fixtureDir(`${prefix}home-`);
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  assert.equal(gdd(root, ["init"], { home }).body.ok, true);
  writeFileSync(join(root, "suite.test.mjs"), "import test from 'node:test';\n// verifies: none\ntest('suite ok', () => {});\n");
  commit(root, "init");
  return { root, home };
}

function releaseFixture(t, { count = 1, amendShared = false, configureSuite = true } = {}) {
  const { root, home } = initRepo(t, "gdd-fast-rel-");
  if (configureSuite) {
    const cfg = gdd(root, [
      "test", "configure",
      "--pattern", "**/*.test.mjs",
      "--command", `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`,
      "--results", "node",
      "--approved-by", "Rodney Willis",
    ], { home });
    assert.equal(cfg.status, 0, JSON.stringify(cfg.body));
  }
  const shared = amendShared
    ? gdd(root, ["behavior", "capture", "--statement", "Shared rule holds initially."], { home }).body.behavior_id
    : null;
  if (amendShared) assert.ok(shared, "expected shared behavior id");
  const members = [];
  for (let i = 0; i < count; i += 1) {
    const b = gdd(root, ["behavior", "capture", "--statement", `Rule ${i} is broken.`, "--defect", `defect ${i}`], { home }).body;
    assert.equal(b.ok, true, JSON.stringify(b));
    const started = gdd(root, [
      "goal", "start",
      "--title", `Member ${i}`,
      "--outcome", "Feature works",
      "--success", `SC ${i} holds`,
      "--slug", `member-${i}`,
      "--from-defect", b.behavior_id,
      "--input-form", "none|Fixture goal consumes no external inputs",
    ], { home }).body;
    assert.equal(started.ok, true, JSON.stringify(started));
    const goal = started.goal_id;
    assert.equal(gdd(root, ["behavior", "amend", "--behavior", b.behavior_id, "--resolves-defect", "--statement", `Rule ${i} holds.`], { home }).body.ok, true);
    assert.equal(gdd(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Passed"], { home }).body.ok, true);
    assert.equal(gdd(root, [
      "evidence", "record",
      "--goal", goal, "--subject", goal, "--kind", "certification", "--manual",
      "--approved-by", "Rodney Willis", "--basis", "verified",
      "--certifier", "fixture person", "--producer", "fixture/reasoning",
      "--verdict", "pass", "--summary", "Certified",
    ], { home }).body.ok, true);
    preTargetedCloseFixture(root, ["goal", "close", "--goal", goal]);
    const closed = gdd(root, ["goal", "close", "--goal", goal], { home }).body;
    assert.equal(closed.ok, true, JSON.stringify(closed));
    members.push({ goal, behavior: b.behavior_id });
  }
  let inFlightRestateGoal = null;
  if (amendShared && shared && members.length >= 1) {
    commit(root, "before keeper branch");
    git(root, "checkout", "-qb", "branch-keeper");
    const kDefect = gdd(root, ["behavior", "capture", "--statement", "Keeper defect.", "--defect", "keeper defect"], { home }).body;
    assert.equal(kDefect.ok, true, JSON.stringify(kDefect));
    const keeper = gdd(root, [
      "goal", "start",
      "--title", "In-flight Keeper",
      "--outcome", "Keeps shared rule",
      "--success", "Shared rule holds",
      "--slug", "keeper",
      "--from-defect", kDefect.behavior_id,
      "--preserves", shared,
      "--input-form", "none|Fixture goal consumes no external inputs",
    ], { home }).body;
    assert.equal(keeper.ok, true, JSON.stringify(keeper));
    inFlightRestateGoal = keeper.goal_id;
    commit(root, "keeper preserves original shared");
    git(root, "checkout", "-q", "main");
    assert.equal(gdd(root, ["behavior", "amend", "--behavior", shared, "--goal", members[0].goal, "--statement", "Shared rule amended cleanly."], { home }).body.ok, true);
    commit(root, "member 0 amends shared");
    git(root, "merge", "--no-ff", "-X", "ours", "-qm", "merge keeper", "branch-keeper");
    git(root, "branch", "-d", "branch-keeper");
  }
  const rel = gdd(root, ["release", "create", "--name", "Fast Gate Release", ...members.flatMap((m) => ["--goal", m.goal])], { home }).body.release_id;
  for (const { goal } of members) preTargetedCloseFixture(root, ["next", "--goal", goal]);
  const releasePath = join(root, `.gdd/releases/${rel}.json`);
  const release = JSON.parse(readFileSync(releasePath, "utf8"));
  release.landed_at = release.created_at;
  writeFileSync(releasePath, JSON.stringify(release, null, 2) + "\n");
  const head = commit(root, "release ready");
  return { root, home, members, rel, head, shared, inFlightRestateGoal };
}

function readTests(workspace) {
  return JSON.parse(readFileSync(join(workspace, ".gdd/tests.json"), "utf8"));
}

function runFiles(workspace) {
  const dir = join(workspace, ".gdd/test-runs");
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : [];
}

function storedRun(workspace, relativePath) {
  const raw = JSON.parse(readFileSync(join(workspace, relativePath), "utf8"));
  return isPackedFile(raw) ? unpackRecord(raw) : raw;
}

// verifies: B-913da929, B-87de8d7f
test("gdd test configure pre_verify CRUD enforces --approved-by, preserves entries symmetrically, omits empty key, and lists read-only", (t) => {
  const { root, home } = initRepo(t);
  const emptyList = gdd(root, ["test", "configure"], { home });
  assert.equal(emptyList.status, 0, emptyList.stdout);
  assert.deepEqual(emptyList.body.entries, []);
  assert.deepEqual(emptyList.body.pre_verify, []);
  assert.equal(existsSync(join(root, ".gdd/tests.json")), false);

  // Missing --approved-by refuses missing_approval without writing
  const unapproved = gdd(root, ["test", "configure", "--pre-verify-name", "smoke", "--pre-verify-command", "node -e 1"], { home });
  assert.equal(unapproved.status, 1);
  assert.equal(unapproved.body.code, "missing_approval");
  assert.equal(existsSync(join(root, ".gdd/tests.json")), false);

  // Dry run excuses --approved-by and writes nothing
  const dry = gdd(root, ["test", "configure", "--dry-run", "--pre-verify-name", "smoke", "--pre-verify-command", "node -e 1"], { home });
  assert.equal(dry.status, 0, dry.stdout);
  assert.equal(dry.body.applied, false);
  assert.deepEqual(dry.body.changes, ["+pre_verify smoke"]);
  assert.equal(existsSync(join(root, ".gdd/tests.json")), false);

  // Add pattern entry first, then add pre_verify checks -> preserves entries
  assert.equal(gdd(root, ["test", "configure", "--pattern", "*.test.mjs", "--command", "node --test {files}", "--approved-by", "Rodney Willis"], { home }).status, 0);
  const added1 = gdd(root, ["test", "configure", "--pre-verify-name", "  smoke  ", "--pre-verify-command", "  node -e 'process.exit(0)'  ", "--pre-verify-timeout-ms", "15000", "--approved-by", "Rodney Willis"], { home });
  assert.equal(added1.status, 0, added1.stdout);
  assert.deepEqual(added1.body.changes, ["+pre_verify smoke"]);
  const added2 = gdd(root, ["test", "configure", "--pre-verify-name", "hygiene", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], { home });
  assert.equal(added2.status, 0, added2.stdout);
  assert.deepEqual(added2.body.changes, ["+pre_verify hygiene"]);

  // Updating entries preserves pre_verify symmetrically
  const updatedEntry = gdd(root, ["test", "configure", "--pattern", "*.test.mjs", "--command", "node --test --test-reporter=tap {files}", "--results", "tap", "--approved-by", "Rodney Willis"], { home });
  assert.equal(updatedEntry.status, 0, updatedEntry.stdout);
  assert.equal(readTests(root).pre_verify.length, 2);

  // Updating smoke in place keeps list order and omits timeout_ms when omitted
  const updatedFast = gdd(root, ["test", "configure", "--pre-verify-name", "smoke", "--pre-verify-command", "node -e 0", "--approved-by", "Rodney Willis"], { home });
  assert.equal(updatedFast.status, 0, updatedFast.stdout);
  assert.deepEqual(updatedFast.body.changes, ["~pre_verify smoke"]);
  assert.deepEqual(readTests(root).pre_verify, [
    { name: "smoke", command: "node -e 0" },
    { name: "hygiene", command: "true" },
  ]);

  // Identical update is a no-op without rewriting file mtime
  const beforeStat = statSync(join(root, ".gdd/tests.json")).mtimeMs;
  const same = gdd(root, ["test", "configure", "--pre-verify-name", "smoke", "--pre-verify-command", "node -e 0", "--approved-by", "Rodney Willis"], { home });
  assert.equal(same.status, 0);
  assert.deepEqual(same.body.changes, []);
  assert.equal(statSync(join(root, ".gdd/tests.json")).mtimeMs, beforeStat);

  // Bare configure lists entries and pre_verify
  const listed = gdd(root, ["test", "configure"], { home });
  assert.equal(listed.status, 0);
  assert.equal(listed.body.entries.length, 1);
  assert.deepEqual(listed.body.pre_verify, [
    { name: "smoke", command: "node -e 0" },
    { name: "hygiene", command: "true" },
  ]);

  // Remove unknown refuses no_such_pattern; remove without approval refuses missing_approval
  assert.equal(gdd(root, ["test", "configure", "--remove-pre-verify", "smoke"], { home }).body.code, "missing_approval");
  assert.equal(gdd(root, ["test", "configure", "--remove-pre-verify", "missing", "--approved-by", "Rodney Willis"], { home }).body.code, "no_such_pattern");

  const rem1 = gdd(root, ["test", "configure", "--remove-pre-verify", "smoke", "--approved-by", "Rodney Willis"], { home });
  assert.equal(rem1.status, 0);
  assert.deepEqual(rem1.body.changes, ["-pre_verify smoke"]);
  assert.deepEqual(readTests(root).pre_verify, [{ name: "hygiene", command: "true" }]);

  // Removing last pre_verify omits pre_verify key from tests.json
  const rem2 = gdd(root, ["test", "configure", "--remove-pre-verify", "hygiene", "--approved-by", "Rodney Willis"], { home });
  assert.equal(rem2.status, 0);
  assert.deepEqual(rem2.body.changes, ["-pre_verify hygiene"]);
  assert.equal(Object.hasOwn(readTests(root), "pre_verify"), false);
  assert.equal(readTests(root).entries.length, 1);
});

// verifies: B-913da929, B-8f1acf91
test("gdd test configure refuses invalid flags, placeholders, control chars, out-of-range timeouts, and unreadable_state tests.json", (t) => {
  const { root, home } = initRepo(t);
  const badCases = [
    [["--pre-verify-name"], "missing_argument"],
    [["--pre-verify-command"], "missing_argument"],
    [["--pre-verify-timeout-ms"], "missing_argument"],
    [["--remove-pre-verify"], "missing_argument"],
    [["--pre-verify-name", "smoke", "--approved-by", "Rodney Willis"], "missing_argument"],
    [["--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "missing_argument"],
    [["--pre-verify-timeout-ms", "5000", "--approved-by", "Rodney Willis"], "missing_argument"],
    [["--pre-verify-name", "a", "--pre-verify-name", "b", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "a", "--pre-verify-command", "true", "--pre-verify-command", "false", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "a", "--pre-verify-command", "true", "--pre-verify-timeout-ms", "1000", "--pre-verify-timeout-ms", "2000", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--remove-pre-verify", "a", "--remove-pre-verify", "b", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pattern", "*.test.mjs", "--command", "node {files}", "--pre-verify-name", "a", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--remove=false", "--pre-verify-name", "a", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--remove-pre-verify", "a", "--pre-verify-name", "a", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--remove-pre-verify", "a", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--remove-pre-verify", "a", "--pre-verify-timeout-ms", "5000", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "   ", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "bad\nname", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "bad\x7fname", "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "x".repeat(81), "--pre-verify-command", "true", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "   ", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "echo {files}", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "echo {literal_files}", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "echo {file_regex}", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "echo {names}", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "echo {ids}", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "echo {junit}", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "true", "--pre-verify-timeout-ms", "999", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "true", "--pre-verify-timeout-ms", "1800001", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "true", "--pre-verify-timeout-ms", "05000", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "true", "--pre-verify-timeout-ms", "5000.5", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--pre-verify-name", "smoke", "--pre-verify-command", "true", "--pre-verify-timeout-ms", "abc", "--approved-by", "Rodney Willis"], "invalid_value"],
    [["--remove-pre-verify", "  ", "--approved-by", "Rodney Willis"], "invalid_value"],
  ];
  for (const [args, expectedCode] of badCases) {
    const res = gdd(root, ["test", "configure", ...args], { home });
    assert.equal(res.status, 1, `expected exit 1 for ${args.join(" ")}: ${res.stdout}`);
    assert.equal(res.body.code, expectedCode, `expected ${expectedCode} for ${args.join(" ")}: ${res.stdout}`);
  }
  assert.equal(existsSync(join(root, ".gdd/tests.json")), false);

  const malformedConfigs = [
    JSON.stringify({ schema_version: "1.0", entries: [], pre_verify: [{ name: "smoke", command: "true", results: "exit" }] }),
    JSON.stringify({ schema_version: "1.0", entries: [], pre_verify: [{ name: "smoke", command: "true" }, { name: " smoke ", command: "true" }] }),
    JSON.stringify({ schema_version: "1.0", entries: [], pre_verify: [{ name: "bad\x00", command: "true" }] }),
    JSON.stringify({ schema_version: "1.0", entries: [], pre_verify: [{ name: "smoke", command: "echo {junit}" }] }),
    JSON.stringify({ schema_version: "1.0", entries: [], pre_verify: [{ name: "smoke", command: "true", timeout_ms: 500 }] }),
  ];
  for (const raw of malformedConfigs) {
    writeFileSync(join(root, ".gdd/tests.json"), raw);
    const res = gdd(root, ["test", "configure"], { home });
    assert.equal(res.status, 1);
    assert.equal(res.body.code, "unreadable_state", `${raw} -> ${res.stdout}`);
  }
});

// verifies: B-473384e9, B-5e8cc1fc, B-2a495ba6
test("default gdd preflight never reads .gdd/tests.json or spawns commands, and Rule 17 validates --with-fast-gate and --no-wait", (t) => {
  const { root, home, rel } = releaseFixture(t);
  const sentinel = join(root, "should-not-run.txt");
  writeFileSync(join(root, ".gdd/tests.json"), "{corrupt json!!!");
  commit(root, "corrupt tests.json");

  // Default release preflight succeeds even with corrupt tests.json and sets checks.fast_gate = skipped
  const def = gdd(root, ["preflight", "--release", rel, "--json"], { home });
  assert.equal(def.status, 0, def.stdout);
  assert.equal(def.body.checks.fast_gate, "skipped");
  assert.equal(existsSync(sentinel), false);

  // Explicit --with-fast-gate=false also skips without reading tests.json
  const explicitFalse = gdd(root, ["preflight", "--release", rel, "--with-fast-gate=false", "--json"], { home });
  assert.equal(explicitFalse.status, 0, explicitFalse.stdout);
  assert.equal(explicitFalse.body.checks.fast_gate, "skipped");

  // --with-fast-gate=true reads corrupt tests.json and propagates unreadable_state
  const corruptOptIn = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--json"], { home });
  assert.equal(corruptOptIn.status, 1);
  assert.equal(corruptOptIn.body.code, "unreadable_state");

  // Unrecognized inline values or --no-wait without --with-fast-gate refuse invalid_value (Rule 17)
  assert.equal(gdd(root, ["preflight", "--release", rel, "--with-fast-gate=bogus", "--json"], { home }).body.code, "invalid_value");
  assert.equal(gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--no-wait=bogus", "--json"], { home }).body.code, "invalid_value");
  assert.equal(gdd(root, ["preflight", "--release", rel, "--no-wait", "--json"], { home }).body.code, "invalid_value");
  assert.equal(gdd(root, ["preflight", "--release", rel, "--with-fast-gate=false", "--no-wait", "--json"], { home }).body.code, "invalid_value");

  // Goal preflight omits checks.fast_gate and rejects --with-fast-gate (even =false) and --no-wait
  const { root: gRoot, home: gHome } = initRepo(t, "gdd-preflight-goal-fg-");
  const sess = gdd(gRoot, ["session", "start", "--approved-by", "Rodney Willis"], { home: gHome }).body;
  assert.equal(sess.ok, true, JSON.stringify(sess));
  const defectRes = gdd(gRoot, ["behavior", "capture", "--statement", "Goal rule holds.", "--defect", "goal defect"], { home: gHome }).body;
  assert.equal(defectRes.ok, true, JSON.stringify(defectRes));
  const defect = defectRes.behavior_id;
  const startedGoal = gdd(gRoot, ["goal", "start", "--title", "Goal preflight", "--outcome", "Goal preflight runs", "--success", "Preflight passes", "--from-defect", defect, "--input-form", "none|Fixture goal consumes no external inputs", "--technical", "Goal fixture for fast gate preflight"], { home: gHome }).body;
  assert.equal(startedGoal.ok, true, JSON.stringify(startedGoal));
  const goal = startedGoal.goal_id;
  const gPf = gdd(gRoot, ["preflight", "--goal", goal, "--json"], { home: gHome });
  assert.ok(gPf.body && gPf.body.checks, `unexpected goal preflight output: status=${gPf.status} stdout=${gPf.stdout} stderr=${gPf.stderr}`);
  assert.equal(Object.hasOwn(gPf.body.checks, "fast_gate"), false, gPf.stdout);
  for (const flag of ["--with-fast-gate", "--with-fast-gate=false", "--with-fast-gate=bogus", "--no-wait", "--no-wait=false"]) {
    const refused = gdd(gRoot, ["preflight", "--goal", goal, flag, "--json"], { home: gHome });
    assert.equal(refused.status, 1, flag);
    assert.equal(refused.body.code, "invalid_value", `${flag}: ${refused.stdout}`);
  }

  // BOOLEAN_FLAGS positional protection: --with-fast-gate before command does not swallow "preflight"
  const pos = gdd(root, ["--with-fast-gate=false", "preflight", "--release", rel, "--json"], { home });
  assert.equal(pos.status, 0, pos.stdout);
  assert.equal(pos.body.checks.fast_gate, "skipped");
});

// verifies: B-473384e9, B-4062f738, B-2a495ba6
test("gdd preflight --release --with-fast-gate handles not_configured, dry-run, deterministic blocker skip, suite_busy, pass, fail, and dirty worktree", (t) => {
  const { root, home, rel } = releaseFixture(t);

  // not_configured when pre_verify is empty
  const notCfg = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--json"], { home });
  assert.equal(notCfg.status, 0, notCfg.stdout);
  assert.equal(notCfg.body.checks.fast_gate, "not_configured");

  const marker = join(home, "fast-gate-ran.txt");
  assert.equal(gdd(root, ["test", "configure", "--pre-verify-name", "smoke", "--pre-verify-command", "node -e 'require(\"node:fs\").appendFileSync(process.env.PRE_VERIFY_MARKER, process.env.GDD_SUITE_LOCK_HELD + \"\\n\")'", "--approved-by", "Rodney Willis"], { home }).status, 0);
  commit(root, "add pre_verify");

  // --dry-run includes pre_verify_plan, sets fast_gate=skipped, runs zero commands
  const dry = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--dry-run", "--json"], { home, env: { PRE_VERIFY_MARKER: marker } });
  assert.equal(dry.status, 0, dry.stdout);
  assert.equal(dry.body.checks.fast_gate, "skipped");
  assert.equal(dry.body.pre_verify_plan.length, 1);
  assert.equal(dry.body.pre_verify_plan[0].name, "smoke");
  assert.equal(existsSync(marker), false);

  // Suite lock contention with --no-wait refuses suite_busy
  writeFileSync(join(home, "suite.lock"), JSON.stringify({
    host: hostname(), pid: process.pid, workspace: "/other/repo", goal_id: null, run_id: null,
    command: "test all", started_at: NOW,
  }) + "\n");
  const busy = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--no-wait", "--json"], { home, env: { PRE_VERIFY_MARKER: marker } });
  assert.equal(busy.status, 1);
  assert.equal(busy.body.code, "suite_busy");
  rmSync(join(home, "suite.lock"), { force: true });

  // Clean real run passes with GDD_SUITE_LOCK_HELD set, releases lock, writes zero RUN-*.json or composition_evidence
  const pass = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--json"], { home, env: { PRE_VERIFY_MARKER: marker } });
  assert.equal(pass.status, 0, pass.stdout);
  assert.equal(pass.body.checks.fast_gate, "pass");
  assert.equal(existsSync(join(home, "suite.lock")), false);
  assert.equal(readFileSync(marker, "utf8").trim(), join(home, "suite.lock"));
  assert.deepEqual(runFiles(root), []);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/releases/${rel}.json`), "utf8")).composition_evidence ?? undefined, undefined);

  // Deterministic blocker skips fast_gate without reading/running pre_verify
  writeFileSync(join(root, "untracked.txt"), "dirty\n");
  const blocked = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--json"], { home, env: { PRE_VERIFY_MARKER: marker } });
  assert.equal(blocked.status, 1);
  assert.equal(blocked.body.checks.fast_gate, "skipped");
  rmSync(join(root, "untracked.txt"), { force: true });

  // Failing check sets fast_gate=fail with pre_verify_failed blocker
  assert.equal(gdd(root, ["test", "configure", "--pre-verify-name", "smoke", "--pre-verify-command", "node -e 'console.error(\"boom\"); process.exit(3)'", "--approved-by", "Rodney Willis"], { home }).status, 0);
  commit(root, "failing pre_verify");
  const failRes = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--json"], { home });
  assert.equal(failRes.status, 1);
  assert.equal(failRes.body.code, "preflight_failed");
  assert.equal(failRes.body.checks.fast_gate, "fail");
  assert.equal(failRes.body.blockers.some((b) => b.gate === "fast_gate" && b.code === "pre_verify_failed" && b.details.exit_code === 3), true);
  assert.equal(existsSync(join(home, "suite.lock")), false);

  // Dirty worktree side effect sets fast_gate=fail with pre_verify_dirty_worktree blocker
  assert.equal(gdd(root, ["test", "configure", "--pre-verify-name", "smoke", "--pre-verify-command", "node -e 'require(\"node:fs\").writeFileSync(\"side-effect.txt\", \"dirty\")'", "--approved-by", "Rodney Willis"], { home }).status, 0);
  commit(root, "dirty pre_verify");
  const dirtySide = gdd(root, ["preflight", "--release", rel, "--with-fast-gate", "--json"], { home });
  assert.equal(dirtySide.status, 1);
  assert.equal(dirtySide.body.checks.fast_gate, "fail");
  assert.equal(dirtySide.body.blockers.some((b) => b.gate === "fast_gate" && b.code === "pre_verify_dirty_worktree"), true);
  rmSync(join(root, "side-effect.txt"), { force: true });
});

// verifies: B-8d4fc5be, B-4062f738
test("gdd release verify executes pre_verify fail-fast under suite lock before restatements and preserves lock continuity into Phase 2", async (t) => {
  const { root, home, rel, inFlightRestateGoal } = releaseFixture(t, { count: 1, amendShared: true });
  const orderLog = join(home, "phase-order.log");
  assert.equal(gdd(root, ["test", "configure", "--pre-verify-name", "first", "--pre-verify-command", "node -e 'require(\"node:fs\").appendFileSync(process.env.PHASE_ORDER_LOG, \"first:\" + process.env.GDD_SUITE_LOCK_HELD + \"\\n\")'", "--approved-by", "Rodney Willis"], { home }).status, 0);
  assert.equal(gdd(root, ["test", "configure", "--pre-verify-name", "second", "--pre-verify-command", "node -e 'require(\"node:fs\").appendFileSync(process.env.PHASE_ORDER_LOG, \"second\\n\"); process.exit(2)'", "--approved-by", "Rodney Willis"], { home }).status, 0);
  assert.equal(gdd(root, ["test", "configure", "--pre-verify-name", "third", "--pre-verify-command", "node -e 'require(\"node:fs\").appendFileSync(process.env.PHASE_ORDER_LOG, \"third\\n\")'", "--approved-by", "Rodney Willis"], { home }).status, 0);
  commit(root, "three pre_verify checks");

  // Dry run previews pre_verify_plan and planned restatements without running commands
  const dry = gdd(root, ["release", "verify", "--release", rel, "--summary", "dry", "--dry-run"], { home, env: { PHASE_ORDER_LOG: orderLog } });
  assert.equal(dry.status, 0, dry.stdout);
  assert.deepEqual(dry.body.pre_verify_plan.map((c) => c.name), ["first", "second", "third"]);
  assert.equal(dry.body.restated.length, 1, JSON.stringify({
    restated: dry.body.restated,
    keeper: JSON.parse(readFileSync(join(root, `.gdd/goals/${inFlightRestateGoal}/goal.json`), "utf8")),
    rel: JSON.parse(readFileSync(join(root, `.gdd/releases/${rel}.json`), "utf8")),
  }));
  assert.equal(existsSync(orderLog), false);

  // Failing Phase 1 aborts fail-fast (third never runs), writes zero RUN-*.json, zero composition_evidence, zero restatements, and releases suite lock
  const failed = gdd(root, ["release", "verify", "--release", rel, "--summary", "fail fast"], { home, env: { PHASE_ORDER_LOG: orderLog } });
  assert.equal(failed.status, 1);
  assert.equal(failed.body.code, "pre_verify_failed");
  assert.equal(failed.body.details.failed_check, "second");
  assert.equal(failed.body.details.exit_code, 2);
  assert.equal(failed.body.details.completed_checks.length, 1);
  assert.equal(existsSync(join(home, "suite.lock")), false);
  assert.deepEqual(readFileSync(orderLog, "utf8").trim().split("\n"), [
    `first:${join(home, "suite.lock")}`,
    "second",
  ]);
  assert.deepEqual(runFiles(root), []);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/releases/${rel}.json`), "utf8")).composition_evidence ?? undefined, undefined);
  const keeperEventsBefore = readFileSync(join(root, `.gdd/goals/${inFlightRestateGoal}/events.jsonl`), "utf8");
  assert.equal(keeperEventsBefore.includes("constraint.restated"), false);

  // Now fix all pre_verify checks and test suite-lock queuing continuity from Phase 1 into Phase 2
  rmSync(orderLog, { force: true });
  assert.equal(gdd(root, ["test", "configure", "--pre-verify-name", "second", "--pre-verify-command", "node -e 'require(\"node:fs\").appendFileSync(process.env.PHASE_ORDER_LOG, \"second\\n\")'", "--approved-by", "Rodney Willis"], { home }).status, 0);
  commit(root, "passing pre_verify");

  // Hold suite.lock with a live background sleeper, then launch release verify which must wait and carry queued_ms into RUN-*.json
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  t.after(() => { try { sleeper.kill("SIGKILL"); } catch {} });
  writeFileSync(join(home, "suite.lock"), JSON.stringify({
    host: hostname(), pid: sleeper.pid, workspace: "/other/repo", goal_id: null, run_id: null,
    command: "test all", started_at: NOW,
  }) + "\n");
  let releasedLock = false;
  const releaseLock = () => {
    if (releasedLock) return;
    releasedLock = true;
    rmSync(join(home, "suite.lock"), { force: true });
  };
  const fallbackLockTimer = setTimeout(releaseLock, 25000);
  const verified = await gddAsync(root, ["release", "verify", "--release", rel, "--summary", "queued pass"], {
    home,
    env: { PHASE_ORDER_LOG: orderLog },
    onStderr: (text) => {
      if (/waiting for the suite lock .* held by test all/.test(text)) releaseLock();
    },
  });
  clearTimeout(fallbackLockTimer);
  assert.equal(verified.status, 0, verified.stdout + verified.stderr);
  assert.equal(verified.body.ok, true);
  assert.match(verified.stderr, /waiting for the suite lock .* held by test all/);
  assert.equal(existsSync(join(home, "suite.lock")), false);
  const entry = verified.body.release.composition_evidence.at(-1);
  assert.equal(entry.verdict, "pass");
  const runRec = storedRun(root, `.gdd/test-runs/${entry.full_run.id_or_url}.json`);
  assert.ok(runRec.queued_ms > 0, `expected queued_ms > 0, got ${runRec.queued_ms}`);
  assert.equal(Date.parse(runRec.started_at) > Date.parse(NOW), true);
  assert.deepEqual(readFileSync(orderLog, "utf8").trim().split("\n"), [
    `first:${join(home, "suite.lock")}`,
    "second",
    "third",
  ]);
});

// verifies: B-8d4fc5be, B-0136909c, B-fb64c266, B-8f1acf91
test("gdd release verify aborts with pre_verify_failed on timeout (truncating excerpt), refuses full_run_wrong_commit on dirty/HEAD move, and propagates test_shell_unavailable", (t) => {
  const { root, home, rel } = releaseFixture(t);

  // Timeout with >4096 char output truncates deterministically to last 4096 chars and sets timed_out: true
  assert.equal(gdd(root, [
    "test", "configure",
    "--pre-verify-name", "slow",
    "--pre-verify-command", "node -e 'require(\"node:fs\").writeSync(1, \"A\".repeat(3000) + \"B\".repeat(2500)); setTimeout(() => {}, 25000)'",
    "--pre-verify-timeout-ms", "6000",
    "--approved-by", "Rodney Willis",
  ], { home }).status, 0);
  commit(root, "slow check");

  const timedOut = gdd(root, ["release", "verify", "--release", rel, "--summary", "timeout check"], { home });
  assert.equal(timedOut.status, 1);
  assert.equal(timedOut.body.code, "pre_verify_failed");
  assert.equal(timedOut.body.details.timed_out, true);
  assert.equal(timedOut.body.details.signal, "SIGKILL");
  assert.equal(timedOut.body.details.output_excerpt.length, 4096);
  assert.equal(timedOut.body.details.output_excerpt.endsWith("B".repeat(2500)), true);
  assert.equal(existsSync(join(home, "suite.lock")), false);
  assert.deepEqual(runFiles(root), []);

  // Dirty file left by Phase 1 -> refuses full_run_wrong_commit before Phase 2
  assert.equal(gdd(root, [
    "test", "configure",
    "--pre-verify-name", "slow",
    "--pre-verify-command", "node -e 'require(\"node:fs\").writeFileSync(\"dirty.txt\", \"1\")'",
    "--approved-by", "Rodney Willis",
  ], { home }).status, 0);
  commit(root, "dirty check");
  const dirtyAbort = gdd(root, ["release", "verify", "--release", rel, "--summary", "dirty phase 1"], { home });
  assert.equal(dirtyAbort.status, 1);
  assert.equal(dirtyAbort.body.code, "full_run_wrong_commit");
  assert.equal(existsSync(join(home, "suite.lock")), false);
  assert.deepEqual(runFiles(root), []);
  rmSync(join(root, "dirty.txt"), { force: true });

  // HEAD moved by Phase 1 -> refuses full_run_wrong_commit before Phase 2
  assert.equal(gdd(root, [
    "test", "configure",
    "--pre-verify-name", "slow",
    "--pre-verify-command", "git commit --allow-empty -qm 'phase1 moved head'",
    "--approved-by", "Rodney Willis",
  ], { home }).status, 0);
  commit(root, "head-moving check");
  const headMoved = gdd(root, ["release", "verify", "--release", rel, "--summary", "head moved"], { home });
  assert.equal(headMoved.status, 1);
  assert.equal(headMoved.body.code, "full_run_wrong_commit");
  assert.equal(existsSync(join(home, "suite.lock")), false);
  assert.deepEqual(runFiles(root), []);

  // testShell unavailable propagates test_shell_unavailable directly instead of wrapping in pre_verify_failed
  assert.throws(
    () => runPreVerifyChecks(root, [{ name: "win", command: "true" }], { platform: "win32", env: {}, isFile: () => false }),
    (error) => error?.code === "test_shell_unavailable",
  );
});

// verifies: B-8d4fc5be, B-7cd683c7
test("gdd release verify --rerun-failed skips Phase 1 pre_verify completely", (t) => {
  const { root, home, rel } = releaseFixture(t);
  const sentinel = join(home, "flake-once");
  const preVerifyLog = join(home, "pre-verify-rerun.log");
  writeFileSync(join(root, "suite.test.mjs"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync, writeFileSync } from 'node:fs';\n"
    + `// verifies: none\ntest('flake', () => { if (existsSync(${JSON.stringify(sentinel)})) return; writeFileSync(${JSON.stringify(sentinel)}, '1'); assert.fail('once'); });\n`);

  // Passing pre_verify for the initial full run
  assert.equal(gdd(root, [
    "test", "configure",
    "--pre-verify-name", "smoke",
    "--pre-verify-command", "node -e 'require(\"node:fs\").appendFileSync(process.env.PRE_VERIFY_RERUN_LOG, \"ran\\n\")'",
    "--approved-by", "Rodney Willis",
  ], { home }).status, 0);
  commit(root, "setup flake");

  const first = gdd(root, ["release", "verify", "--release", rel, "--summary", "initial fail"], { home, env: { PRE_VERIFY_RERUN_LOG: preVerifyLog } });
  assert.equal(first.status, 0, first.stdout);
  assert.equal(first.body.release.composition_evidence.at(-1).verdict, "fail");
  assert.equal(readFileSync(preVerifyLog, "utf8").trim().split("\n").length, 1);
  commit(root, "record initial fail");

  // On --rerun-failed --dry-run, pre_verify_plan is omitted and Phase 1 is skipped.
  const dryRerun = gdd(root, ["release", "verify", "--release", rel, "--summary", "rerun dry", "--rerun-failed", "--dry-run"], { home, env: { PRE_VERIFY_RERUN_LOG: preVerifyLog } });
  assert.equal(dryRerun.status, 0, dryRerun.stdout);
  assert.equal(Object.hasOwn(dryRerun.body, "pre_verify_plan"), false);

  const rerun = gdd(root, ["release", "verify", "--release", rel, "--summary", "rerun pass", "--rerun-failed"], { home, env: { PRE_VERIFY_RERUN_LOG: preVerifyLog } });
  assert.equal(rerun.status, 0, rerun.stdout);
  assert.equal(rerun.body.release.composition_evidence.at(-1).verdict, "pass");
  // Phase 1 ran only once (during the initial full run), NOT during --rerun-failed
  assert.equal(readFileSync(preVerifyLog, "utf8").trim().split("\n").length, 1);
});

// verifies: B-fa2ad83d, B-6d9a97d6, B-473384e9
test("help, surfaces check, and contract --json stay synchronized for preflight, test configure, and release verify", () => {
  const helpPreflight = spawnSync(process.execPath, [controller, "help", "preflight"], { encoding: "utf8" });
  assert.equal(helpPreflight.status, 0);
  assert.match(helpPreflight.stdout, /--with-fast-gate/);
  assert.match(helpPreflight.stdout, /--no-wait/);

  const helpTestCfg = spawnSync(process.execPath, [controller, "help", "test", "configure"], { encoding: "utf8" });
  assert.equal(helpTestCfg.status, 0);
  assert.match(helpTestCfg.stdout, /--pre-verify-name/);
  assert.match(helpTestCfg.stdout, /--remove-pre-verify/);

  const repoRoot = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
  const contract = spawnSync(process.execPath, [controller, "--workspace", repoRoot, "contract", "--json"], { encoding: "utf8" });
  assert.equal(contract.status, 0, contract.stderr);
  const parsed = JSON.parse(contract.stdout);
  assert.equal(parsed.stale, false);
  assert.equal(parsed.contract.commands.preflight.flags["with-fast-gate"].kind, "boolean");
  assert.equal(parsed.contract.commands.preflight.flags["no-wait"].kind, "boolean");
  assert.equal(parsed.contract.commands["test configure"].flags["pre-verify-name"].kind, "single");
  assert.equal(parsed.contract.commands["release verify"].refusal_codes.includes("pre_verify_failed"), true);
});

// verifies: B-8d4fc5be, B-fb64c266, B-8f1acf91, B-4062f738
test("gdd release verify timeout kills compound command process group including pipe-holding grandchildren and releases suite.lock promptly", (t) => {
  const { root, home, rel } = releaseFixture(t);
  const pidFile = join(home, "grandchild.pid");
  t.after(() => {
    if (!existsSync(pidFile)) return;
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0) {
      try { process.kill(pid, "SIGKILL"); } catch {}
    }
  });

  // Compound command (`&& echo after`) stops /bin/sh from exec'ing node; the node child spawns
  // a 30s grandchild inheriting stdout/stderr pipes. Timeout must kill the whole process group
  // promptly rather than blocking on pipe EOF while holding $GDD_HOME/suite.lock.
  const compoundCommand = `node -e 'const fs = require("node:fs"), { spawn } = require("node:child_process"); const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" }); fs.writeFileSync(${JSON.stringify(pidFile)}, String(g.pid)); setTimeout(() => {}, 30000);' && echo after`;
  assert.equal(gdd(root, [
    "test", "configure",
    "--pre-verify-name", "compound-timeout",
    "--pre-verify-command", compoundCommand,
    "--pre-verify-timeout-ms", "5000",
    "--approved-by", "Rodney Willis",
  ], { home }).status, 0);
  commit(root, "compound timeout check");

  const startedAt = Date.now();
  const timedOut = gdd(root, ["release", "verify", "--release", rel, "--summary", "compound timeout check"], { home });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(timedOut.status, 1);
  assert.equal(timedOut.body.code, "pre_verify_failed");
  assert.equal(timedOut.body.details.timed_out, true);
  assert.equal(timedOut.body.details.signal, "SIGKILL");
  assert.equal(elapsedMs < 20000, true, `expected prompt abort under 20s, took ${elapsedMs}ms`);
  assert.equal(existsSync(join(home, "suite.lock")), false);
  assert.deepEqual(runFiles(root), []);
  assert.equal(existsSync(pidFile), true);
  const grandchildPid = Number(readFileSync(pidFile, "utf8").trim());
  assert.equal(Number.isInteger(grandchildPid) && grandchildPid > 0, true);
  assert.throws(() => process.kill(grandchildPid, 0), (err) => err?.code === "ESRCH");
});

// verifies: B-8d4fc5be, B-fb64c266, B-8f1acf91
test("runPreVerifyChecks flushes and preserves tail output past 64 KB pipe buffers for passing, failing, and timed-out commands", (t) => {
  const { root } = releaseFixture(t);

  // Passing >200 KB output succeeds cleanly without truncating runner JSON
  const passed = runPreVerifyChecks(root, [{
    name: "verbose-pass",
    command: "node -e 'process.stdout.write(\"P\".repeat(220000))'",
  }]);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  assert.equal(passed.completed_checks.length, 1);
  assert.equal(passed.completed_checks[0].exit_code, 0);

  // Failing (exit 7) >200 KB output preserves exit code 7 and trailing 4096-char excerpt
  const failed = runPreVerifyChecks(root, [{
    name: "verbose-fail",
    command: "node -e 'process.stdout.end(\"X\".repeat(210000) + \"TAIL_FAIL\".repeat(600), () => process.exit(7))'",
  }]);
  assert.equal(failed.ok, false);
  assert.equal(failed.exit_code, 7);
  assert.equal(failed.timed_out, false);
  assert.equal(failed.output_excerpt.length, 4096);
  assert.equal(failed.output_excerpt.endsWith("TAIL_FAIL".repeat(400)), true);

  // Timed-out >200 KB output preserves timed_out: true, SIGKILL, and trailing 4096-char excerpt
  const timedOut = runPreVerifyChecks(root, [{
    name: "verbose-timeout",
    command: "node -e 'require(\"node:fs\").writeSync(1, \"Y\".repeat(210000) + \"Z\".repeat(5000)); setTimeout(() => {}, 20000)'",
    timeout_ms: 5000,
  }]);
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timed_out, true);
  assert.equal(timedOut.signal, "SIGKILL");
  assert.equal(timedOut.output_excerpt.length, 4096);
  assert.equal(timedOut.output_excerpt.endsWith("Z".repeat(4096)), true);
});
