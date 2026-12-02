// Process designer: Rodney Willis
// Coverage for GOAL-2026-11-neon-efficiency-shared-clean-commit-test (SC-0001..SC-0003,
// B-2f5b07fa, B-8d8eff85): shared clean-commit <git-common-dir>/gdd/test-runs/ mirroring,
// dirty-tree exclusion, missing_from_checkout vs test_run_unreadable diagnostics across
// close-check / goal close / preflight / test registry show, cleanup warnings, goal close
// clean mirroring, goal land missing run surfacing, test_run_unauthenticated resets, and
// position-keyed registration_digest + test_registration_changed invalidation.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { validateAgainst } from "../lib/schema.mjs";
import { parseTestRunRecord, readTestRun, sharedTestRunPath, sharedTestRunsDir, shellQuote, testRegistrationsIn } from "../lib/testruns.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const validateScript = fileURLToPath(new URL("./validate.mjs", import.meta.url));
const NOW = "2026-11-20T12:00:00Z";
const REPORTED = `node --test --test-reporter=${shellQuote(new URL("../lib/node-test-reporter.mjs", import.meta.url).href)} --test-name-pattern={names} {files}`;
const ALL_COMMAND = REPORTED;

function gdd(workspace, args, now = NOW) {
  const env = { ...process.env, GDD_HOME: join(workspace, ".gdd-home") };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  delete env.GDD_GATES_RUNNING;
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", now, ...args], { encoding: "utf8", env });
  let body;
  try { body = JSON.parse(result.stdout); } catch { assert.fail(`not json from ${args.join(" ")}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`); }
  return { status: result.status, body };
}

function ok(workspace, args, now = NOW) {
  const res = gdd(workspace, args, now);
  assert.equal(res.status, 0, `${args.join(" ")}: ${JSON.stringify(res.body).slice(0, 1500)}`);
  return res.body;
}

function git(workspace, ...args) {
  const res = spawnSync("git", ["-C", workspace, "-c", "user.name=A", "-c", "user.email=a@b.com", ...args], { encoding: "utf8" });
  assert.equal(res.status, 0, `${args.join(" ")}: ${res.stderr}`);
  return res.stdout.trim();
}

function write(workspace, rel, text) {
  const abs = join(workspace, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, text);
}

function commit(workspace, message) {
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "--allow-empty", "-m", message);
  return git(workspace, "rev-parse", "HEAD");
}

function snapshotTree(root) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) files[abs] = readFileSync(abs).toString("base64");
    }
  };
  walk(root);
  return files;
}

function setupRepo(t, prefix = "gdd-shared-runs-") {
  const root = fixtureDir(prefix);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "--quiet", "--initial-branch=main");
  ok(root, ["init"]);
  write(root, ".gitignore", ".gdd-home/\n.gdd/runs/\n.gdd/reviews/\n.gdd/.certify-receipts.json\n");
  ok(root, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "A Person"]);
  ok(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", "echo {brief}", "--approved-by", "A Person"]);
  const behavior = ok(root, ["behavior", "capture", "--statement", "The alpha check holds.", "--applies-to", "src/a.mjs", "--defect", "alpha defect"]).behavior_id;
  write(root, "src/a.mjs", `// governs: ${behavior}\nexport const val = 1;\n`);
  write(root, "test/a.test.mjs", `import assert from "node:assert/strict";\nimport test from "node:test";\n\n// verifies: ${behavior}\ntest("alpha", () => { assert.equal(1, 1); });\n`);
  commit(root, "baseline");
  const goal = ok(root, [
    "goal", "start", "--title", "Shared run slice", "--outcome", "Tests pass cleanly across worktrees",
    "--success", "all required tests pass", "--from-defect", behavior,
    "--input-form", "none|Fixture reads no external input forms", "--technical", "Controller regression fixture",
  ]).goal_id;
  const branch = JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "goal.json"), "utf8")).branch;
  ok(root, ["behavior", "amend", "--behavior", behavior, "--resolves-defect", "--goal", goal]);
  ok(root, ["work", "add", "--goal", goal, "--title", "fix alpha", "--capability", "implement", "--satisfies", "SC-0001"]);
  ok(root, ["work", "start", "--goal", goal, "--node", "WORK-0001"]);
  ok(root, ["work", "done", "--goal", goal, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", "implemented alpha fix for fixture testing"]);
  ok(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "alpha verified"]);
  ok(root, ["evidence", "record", "--goal", goal, "--subject", goal, "--kind", "certification", "--producer", "opus/high", "--certifier", "Ada", "--manual", "--approved-by", "A Person", "--basis", "verified", "--summary", "certified fixture"]);
  ok(root, ["session", "start", "--goal", goal, "--approved-by", "A Person"]);
  commit(root, "goal setup on main");
  return { root, goal, branch, behavior };
}

// verifies: B-2f5b07fa
test("SC-0001: clean test run & test all mirror RUN-*.json into <git-common-dir>/gdd/test-runs/, authenticating sibling worktrees, close-check, preflight, and test registry show; corrupt vs missing are distinct", (t) => {
  const { root, goal, branch } = setupRepo(t, "gdd-sc0001-");
  const wt = fixtureDir("gdd-sc0001-wt-");
  t.after(() => {
    try { git(root, "worktree", "remove", "--force", wt); } catch {}
    rmSync(wt, { recursive: true, force: true });
  });
  rmSync(wt, { recursive: true, force: true });
  git(root, "worktree", "add", "-b", branch, wt, "HEAD");
  ok(wt, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(wt, "init registry in sibling");

  // Clean commit test run mirrors into shared cache.
  const run = ok(wt, ["test", "run", "--goal", goal]);
  assert.equal(run.dirty, false);
  const sharedPath = sharedTestRunPath(wt, run.id);
  const canonRoot = typeof realpathSync.native === "function" ? realpathSync.native(root) : realpathSync(root);
  assert.ok(sharedPath && sharedPath.startsWith(sharedTestRunsDir(canonRoot)), sharedPath);
  assert.equal(existsSync(sharedPath), true, "clean RUN-*.json mirrored to <git-common-dir>/gdd/test-runs/");
  commit(wt, "registry run recorded");
  const tip = git(wt, "rev-parse", "HEAD");

  // Sibling checkout without local .gdd/test-runs/<run.id>.json authenticates cleanly.
  const wt2 = fixtureDir("gdd-sc0001-wt2-");
  t.after(() => {
    try { git(root, "worktree", "remove", "--force", wt2); } catch {}
    rmSync(wt2, { recursive: true, force: true });
  });
  rmSync(wt2, { recursive: true, force: true });
  git(root, "worktree", "add", "--detach", wt2, tip);
  assert.equal(existsSync(join(wt2, ".gdd/test-runs", `${run.id}.json`)), false);
  assert.equal(readTestRun(wt2, processRoot, run.id).status, "available");

  const shown = ok(wt2, ["test", "registry", "show", "--goal", goal]);
  assert.equal(shown.active[0].run_authenticated, true);
  assert.equal(shown.active[0].run_auth_status, "authenticated");
  assert.equal(shown.run_authentication.authenticated, 1);

  const pf = ok(wt2, ["preflight", "--goal", goal, "--json"]);
  assert.equal(pf.ok, true, JSON.stringify(pf));

  const cc = gdd(root, ["close-check", "--head", tip, "--branch", branch, "--json"]);
  assert.equal(cc.status, 0, JSON.stringify(cc.body));
  assert.equal(cc.body.outcome, "permitted");

  // Corrupt JSON in shared cache refuses test_run_unreadable on close and close-check.
  const sharedBytes = readFileSync(sharedPath, "utf8");
  writeFileSync(sharedPath, "{corrupt json");
  const corruptClose = gdd(wt2, ["goal", "close", "--goal", goal, "--dry-run"]);
  assert.equal(corruptClose.body.code, "test_run_unreadable");
  const corruptCC = gdd(root, ["close-check", "--head", tip, "--branch", branch, "--json"]);
  assert.equal(corruptCC.body.code, "test_run_unreadable");
  const shownCorrupt = ok(wt2, ["test", "registry", "show", "--goal", goal]);
  assert.equal(shownCorrupt.active[0].run_authenticated, false);
  assert.equal(shownCorrupt.active[0].run_auth_status, "test_run_unreadable");

  // Missing run refuses missing_from_checkout distinctly with run_ids.
  unlinkSync(sharedPath);
  const missingClose = gdd(wt2, ["goal", "close", "--goal", goal, "--dry-run"]);
  assert.equal(missingClose.body.code, "missing_from_checkout");
  assert.deepEqual(missingClose.body.details.run_ids, [run.id]);
  const missingCC = gdd(root, ["close-check", "--head", tip, "--branch", branch, "--json"]);
  assert.equal(missingCC.body.code, "missing_from_checkout");
  assert.deepEqual(missingCC.body.details.run_ids, [run.id]);
  const shownMissing = ok(wt2, ["test", "registry", "show", "--goal", goal]);
  assert.equal(shownMissing.active[0].run_authenticated, false);
  assert.equal(shownMissing.active[0].run_auth_status, "missing_from_checkout");
  assert.deepEqual(shownMissing.run_authentication.missing_run_ids, [run.id]);

  // Restore shared file and verify test all on clean tree also mirrors.
  writeFileSync(sharedPath, sharedBytes);
  const closed = ok(wt2, ["goal", "close", "--goal", goal, "--json"]);
  assert.equal(closed.ok, true);

  // Also verify clean test all mirrors into shared dir.
  const humanAll = ok(wt, ["test", "all"]);
  assert.equal(humanAll.dirty, false);
  assert.equal(existsSync(sharedTestRunPath(wt, humanAll.id)), true, "clean test all mirrors into shared dir");
});

// verifies: B-2f5b07fa
test("SC-0001 & SC-0002: dirty-tree runs never write to or read from shared dir; cleanup warns read-only with copy commands; goal close mirrors cited clean local runs; goal land surfaces missing run_ids", (t) => {
  const { root, goal, branch } = setupRepo(t, "gdd-sc0002-");
  const wt = fixtureDir("gdd-sc0002-wt-");
  t.after(() => {
    try { git(root, "worktree", "remove", "--force", wt); } catch {}
    rmSync(wt, { recursive: true, force: true });
  });
  rmSync(wt, { recursive: true, force: true });
  git(root, "worktree", "add", "-b", branch, wt, "HEAD");
  ok(wt, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(wt, "init registry");

  // Dirty-tree run: make working tree dirty with an untracked non-bookkeeping file.
  write(wt, "notes-dirty.txt", "dirty worktree\n");
  const dirtyRun = ok(wt, ["test", "run", "--goal", goal]);
  assert.equal(dirtyRun.dirty, true);
  const dirtyLocal = join(wt, dirtyRun.path);
  const dirtyShared = sharedTestRunPath(wt, dirtyRun.id);
  assert.equal(existsSync(dirtyLocal), true);
  assert.equal(existsSync(dirtyShared), false, "dirty-tree run is never written to shared directory");

  // Even if manually placed in shared directory, dirty-tree run is never read from shared.
  mkdirSync(dirname(dirtyShared), { recursive: true });
  writeFileSync(dirtyShared, readFileSync(dirtyLocal, "utf8"));
  const readFromRoot = readTestRun(root, processRoot, dirtyRun.id);
  assert.equal(readFromRoot.status, "missing");
  assert.equal(readFromRoot.shared_rejected, "dirty_run_not_shareable");
  unlinkSync(dirtyShared);

  // cleanup stays strictly read-only while warning with copy commands for unshared local run.
  const beforeSnap = snapshotTree(wt);
  const beforeSharedExists = existsSync(sharedTestRunsDir(root));
  const cleanReport = ok(root, ["cleanup"]);
  assert.deepEqual(snapshotTree(wt), beforeSnap);
  assert.equal(existsSync(sharedTestRunsDir(root)), beforeSharedExists);
  assert.ok(cleanReport.warnings.length >= 1, JSON.stringify(cleanReport));
  const warn = cleanReport.warnings.find((w) => w.run_id === dirtyRun.id);
  assert.ok(warn, JSON.stringify(cleanReport.warnings));
  assert.equal(warn.code, "unshared_local_test_run");
  assert.match(warn.copy_command, /^mkdir -p .* && cp /);
  assert.ok(!warn.destination_path.includes(sharedTestRunsDir(root)), "dirty-tree copy warning targets primary checkout, not shared cache");

  // Now simulate clean local-only run (not yet mirrored) and verify cleanup warns toward shared dir and goal close mirrors it.
  rmSync(join(wt, "notes-dirty.txt"), { force: true });
  ok(wt, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", "force a clean commit test run on fixture"]);
  commit(wt, "clean pending");
  const cleanRun = ok(wt, ["test", "run", "--goal", goal]);
  assert.equal(cleanRun.dirty, false);
  const cleanShared = sharedTestRunPath(wt, cleanRun.id);
  unlinkSync(cleanShared); // simulate older unshared clean local run
  const cleanWarn = ok(root, ["cleanup"]).warnings.find((w) => w.run_id === cleanRun.id);
  assert.ok(cleanWarn, "cleanup warns for unshared clean local run");
  assert.ok(cleanWarn.destination_path.endsWith(`${cleanRun.id}.json`));
  assert.match(cleanWarn.copy_command, /^mkdir -p .* && cp /);

  commit(wt, "record clean pass");
  const closed = ok(wt, ["goal", "close", "--goal", goal, "--json"]);
  assert.equal(existsSync(cleanShared), true, "goal close mirrors cited clean local runs");
  assert.ok(closed.mirrored_runs.includes(cleanRun.id));
  commit(wt, "close goal");

  // Merge into main, remove worktree & branch, remove cleanShared + dirtyLocal so dirtyRun is missing at goal land.
  git(root, "merge", "--no-ff", branch, "-m", "merge goal");
  git(root, "worktree", "remove", "--force", wt);
  git(root, "branch", "-d", branch);
  const landed = ok(root, ["goal", "land", "--goal", goal]);
  assert.ok(landed.missing_run_ids.includes(dirtyRun.id), JSON.stringify(landed));
  assert.equal(landed.warnings[0].code, "missing_from_checkout");
});

// verifies: B-2f5b07fa
test("SC-0002 (B-2f5b07fa defect): test run --goal G resets an unauthenticated PASS entry (test_run_unauthenticated) and re-runs it cleanly instead of skipping", (t) => {
  const { root, goal } = setupRepo(t, "gdd-unauth-rerun-");
  ok(root, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(root, "init registry");
  const first = ok(root, ["test", "run", "--goal", goal]);
  assert.equal(first.executed, true);
  assert.equal(first.registry.pass, 1);

  // Corrupt/delete both local and shared copies so PASS cites an unauthenticated run.
  rmSync(join(root, first.path), { force: true });
  rmSync(sharedTestRunPath(root, first.id), { force: true });
  assert.equal(gdd(root, ["goal", "close", "--goal", goal, "--dry-run"]).body.code, "missing_from_checkout");

  // Re-running gdd test run --goal G resets PASS (test_run_unauthenticated) and executes cleanly.
  const second = ok(root, ["test", "run", "--goal", goal]);
  assert.equal(second.executed, true, JSON.stringify(second));
  assert.equal(second.passed, true);
  assert.equal(second.registry.pass, 1);
  const reg = JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "registry.json"), "utf8"));
  assert.deepEqual(reg.entries[0].history.map((h) => h.cause), ["selected", "run_pass", "test_run_unauthenticated", "run_pass"]);
  commit(root, "rerun pass");
  assert.equal(ok(root, ["goal", "close", "--goal", goal, "--json"]).ok, true);
});

// verifies: B-8d8eff85
test("SC-0003 (B-8d8eff85 defect): position-keyed entry stores registration_digest outside identity; inserting a test above shifts and resets via test_registration_changed; remove passes schema validation", (t) => {
  const { root, goal } = setupRepo(t, "gdd-pos-digest-");
  write(root, "test/pos.test.mjs", [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'const label = (n) => `case ${n}`;',
    '// verifies: none — fixture case A positioned regression check',
    'test(label("old-1"), () => { assert.equal(1, 1); });',
    '// verifies: none — fixture case B positioned regression check',
    'test(label("old-2"), () => { assert.equal(2, 2); });',
  ].join("\n") + "\n");
  commit(root, "add positioned test file");

  // Line 5 is old-1; line 7 is old-2.
  ok(root, ["test", "registry", "init", "--goal", goal, "--test", "test/pos.test.mjs::#5"]);
  const regPath = join(root, ".gdd/goals", goal, "registry.json");
  let reg = JSON.parse(readFileSync(regPath, "utf8"));
  const origId = reg.entries[0].entry_id;
  const origDigest = reg.entries[0].registration_digest;
  assert.equal(Object.hasOwn(reg.entries[0].identity, "registration_digest"), false);
  assert.match(origDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(validateAgainst(processRoot, "test-registry.schema.json", reg, "registry"), []);

  ok(root, ["test", "run", "--goal", goal]);
  reg = JSON.parse(readFileSync(regPath, "utf8"));
  assert.equal(reg.entries[0].status, "PASS");
  assert.equal(reg.entries[0].entry_id, origId);
  assert.equal(reg.entries[0].registration_digest, origDigest);

  // Insert a new dynamic test ABOVE line 5 so line 5 now holds a DIFFERENT 2-line test!
  write(root, "test/pos.test.mjs", [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'const label = (n) => `case ${n}`;',
    '// verifies: none — newly inserted dynamic test above line 5',
    'test(label("new-inserted"), () => { assert.equal(42, 42); });',
    '// verifies: none — fixture case A positioned regression check',
    'test(label("old-1"), () => { assert.equal(1, 1); });',
    '// verifies: none — fixture case B positioned regression check',
    'test(label("old-2"), () => { assert.equal(2, 2); });',
  ].join("\n") + "\n");

  // gdd test run resets via test_registration_changed and updates registration_digest to the new registration before scoring.
  const rerun = ok(root, ["test", "run", "--goal", goal]);
  assert.equal(rerun.executed, true);
  reg = JSON.parse(readFileSync(regPath, "utf8"));
  assert.equal(reg.entries[0].entry_id, origId);
  assert.notEqual(reg.entries[0].registration_digest, origDigest);
  assert.deepEqual(reg.entries[0].history.map((h) => h.cause), ["selected", "run_pass", "test_registration_changed", "run_pass"]);

  // Removing the positioned entry with registration_digest keeps schema validity and validate.mjs passes.
  ok(root, ["test", "registry", "remove", "--goal", goal, "--test", `test/pos.test.mjs::#5:${reg.entries[0].identity.column}`, "--reason", "retire shifted positioned test cleanly"]);
  reg = JSON.parse(readFileSync(regPath, "utf8"));
  assert.equal(reg.entries.length, 0);
  assert.equal(reg.removed.length, 1);
  assert.match(reg.removed[0].registration_digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(validateAgainst(processRoot, "test-registry.schema.json", reg, "registry"), []);
  const val = spawnSync(process.execPath, [validateScript, "--process-root", processRoot, "--workspace", root, "--all", "--allow-empty"], { encoding: "utf8" });
  assert.equal(val.status, 0, val.stdout + val.stderr);
});

// verifies: B-d4e38aa0, B-2f5b07fa
test("Rule 17 closed-form checks: invalid RUN id refuses test_run_unreadable and null/bad schema fails cleanly", (t) => {
  const { root } = setupRepo(t, "gdd-rule17-run-");
  assert.equal(readTestRun(root, processRoot, "RUN-not-a-valid-id").code, "test_run_unreadable");
  assert.equal(readTestRun(root, processRoot, 42).code, "test_run_unreadable");
  assert.equal(parseTestRunRecord(null, processRoot).code, "test_run_unreadable");
  assert.equal(parseTestRunRecord({ schema_version: "99.0" }, processRoot).code, "test_run_unreadable");
  // Also validate nullable registration_digest in schema for both entry and removed_entry.
  const base = {
    schema_version: "1.0",
    goal_id: "GOAL-2026-11-rule17",
    revision: 1,
    digest: "a".repeat(64),
    created_at: NOW,
    updated_at: NOW,
    initial_selection: { by: "agent", at: NOW, kind: "agent", reason: null, imported_run_id: null },
    entries: [{
      entry_id: "T-0a1b2c3d",
      identity: { kind: "test", file: "test/pos.test.mjs", line: 5, column: 1 },
      status: "PENDING",
      selection_source: "agent",
      verifies: [],
      test_digest: "b".repeat(64),
      registration_digest: null,
      history: [{ at: NOW, from: null, to: "PENDING", cause: "selected", by: "agent", run: null, detail: { reason: null, behaviors: [], paths: [], attribution: null } }],
    }],
    removed: [{
      entry_id: "T-1a1b2c3d",
      identity: { kind: "test", file: "test/pos.test.mjs", line: 7, column: 1 },
      status: "REMOVED",
      selection_source: "agent",
      verifies: [],
      test_digest: "b".repeat(64),
      registration_digest: null,
      history: [
        { at: NOW, from: null, to: "PENDING", cause: "selected", by: "agent", run: null, detail: { reason: null, behaviors: [], paths: [], attribution: null } },
        { at: NOW, from: "PENDING", to: "REMOVED", cause: "removed", by: "agent", run: null, detail: { reason: "retired positioned fixture entry", behaviors: [], paths: [], attribution: null } },
      ],
    }],
  };
  assert.deepEqual(validateAgainst(processRoot, "test-registry.schema.json", base, "registry"), []);
});

// verifies: B-70f2f880, B-88f2f5a5
test("FIND-0001 regression: release cancel and test prune delete mirrored RUN-*.json in shared test-runs dir", (t) => {
  const { root, goal } = setupRepo(t, "gdd-find0001-");
  ok(root, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(root, "registry init");
  const run3 = ok(root, ["test", "run", "--goal", goal]).id;
  assert.equal(existsSync(sharedTestRunPath(root, run3)), true);
  const release = ok(root, ["release", "create", "--name", "R1", "--goal", goal]).release_id;
  ok(root, ["release", "cancel", "--release", release]);
  assert.equal(existsSync(sharedTestRunPath(root, run3)), false, "release cancel purges mirrored shared run");
  assert.equal(readTestRun(root, processRoot, run3, { purged: true }).status, "purged");
  assert.equal(readTestRun(root, processRoot, run3).status, "missing");

  // Clean non-registry repo: run1 superseded by run2, then test prune deletes run1 from both local and shared dirs.
  const pruneRoot = fixtureDir("gdd-find0001-prune-");
  t.after(() => rmSync(pruneRoot, { recursive: true, force: true }));
  git(pruneRoot, "init", "--quiet", "--initial-branch=main");
  ok(pruneRoot, ["init"]);
  write(pruneRoot, ".gitignore", ".gdd-home/\n.gdd/runs/\n.gdd/reviews/\n");
  ok(pruneRoot, ["test", "configure", "--pattern", "test/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "A Person"]);
  const b2 = ok(pruneRoot, ["behavior", "capture", "--statement", "The beta check holds.", "--applies-to", "src/b.mjs", "--defect", "beta defect"]).behavior_id;
  write(pruneRoot, "src/b.mjs", `// governs: ${b2}\nexport const b = 1;\n`);
  write(pruneRoot, "test/b.test.mjs", `import assert from "node:assert/strict";\nimport test from "node:test";\n\n// verifies: ${b2}\ntest("beta", () => { assert.equal(1, 1); });\n`);
  commit(pruneRoot, "prune baseline");
  const legacyGoal = ok(pruneRoot, [
    "goal", "start", "--title", "Legacy prune fixture", "--outcome", "Superseded clean mirrors prune cleanly",
    "--success", "all beta tests pass", "--legacy-source", "fixture", "--approved-by", "Test Approver",
  ]).goal_id;
  const run1 = ok(pruneRoot, ["test", "run", "--goal", legacyGoal]).id;
  assert.equal(existsSync(sharedTestRunPath(pruneRoot, run1)), true);
  write(pruneRoot, "test/b.test.mjs", `import assert from "node:assert/strict";\nimport test from "node:test";\n\n// verifies: ${b2}\ntest("beta", () => { assert.equal(2, 2); });\n`);
  commit(pruneRoot, "modify test to supersede run1");
  const run2 = ok(pruneRoot, ["test", "run", "--goal", legacyGoal]).id;
  assert.notEqual(run2, run1);
  assert.equal(existsSync(sharedTestRunPath(pruneRoot, run2)), true);

  ok(pruneRoot, ["test", "prune", "--goal", legacyGoal]);
  assert.equal(existsSync(sharedTestRunPath(pruneRoot, run1)), false, "prune deletes unreferenced superseded shared mirror");
  assert.equal(existsSync(sharedTestRunPath(pruneRoot, run2)), true, "newest run mirror stays on disk after prune");
});

// verifies: B-2f5b07fa, B-1d059360
test("FIND-0002 regression: double pre-run transitions (reach_recovered + test_run_unauthenticated) increment started count instead of superseding PASS", (t) => {
  const { root, goal, behavior } = setupRepo(t, "gdd-find0002-");
  ok(root, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(root, "registry");
  const run1 = ok(root, ["test", "run", "--goal", goal]);
  assert.equal(run1.passed, true);

  ok(root, ["work", "add", "--goal", goal, "--title", "touch protected source", "--capability", "implement", "--satisfies", "SC-0001"]);
  ok(root, ["work", "start", "--goal", goal, "--node", "WORK-0002"]);
  write(root, "src/a.mjs", `// governs: ${behavior}\nexport const val = 2;\n`);
  ok(root, ["work", "done", "--goal", goal, "--node", "WORK-0002", "--satisfies", "SC-0001", "--changed", "src/a.mjs", "--claim", "temporarily adjust src/a.mjs to trigger controller_affected"]);

  const regAffected = ok(root, ["test", "registry", "show", "--goal", goal]);
  assert.equal(regAffected.active[0].last_cause, "controller_affected");
  assert.equal(regAffected.active[0].status, "PENDING");

  // Revert src/a.mjs back to RUN-1 bytes and delete RUN-1 from both stores to simulate an unshared dirty/missing run.
  write(root, "src/a.mjs", `// governs: ${behavior}\nexport const val = 1;\n`);
  commit(root, "revert src/a.mjs without running");
  rmSync(join(root, run1.path), { force: true });
  rmSync(sharedTestRunPath(root, run1.id), { force: true });

  const rerun = ok(root, ["test", "run", "--goal", goal]);
  assert.equal(rerun.passed, true, JSON.stringify(rerun));
  assert.deepEqual(rerun.superseded_results, []);
  assert.equal(rerun.registry.pass, 1);
  const regAfter = ok(root, ["test", "registry", "show", "--goal", goal]);
  assert.equal(regAfter.active[0].status, "PASS");
});

// verifies: B-f5cabed5, B-2f5b07fa
test("FIND-0003 regression: cleanup skips primary checkout dirty runs (no self-copy) and clears linked-worktree warnings after copy", (t) => {
  const { root, goal } = setupRepo(t, "gdd-find0003-");
  ok(root, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(root, "registry");
  // Dirty primary checkout run must NOT warn on primary checkout itself.
  write(root, "untracked.txt", "dirty\n");
  const dirtyPrimary = ok(root, ["test", "run", "--goal", goal]);
  assert.equal(dirtyPrimary.dirty, true);
  rmSync(join(root, "untracked.txt"), { force: true });
  const cleanPrimaryCleanup = ok(root, ["cleanup"]);
  const primaryWarnings = cleanPrimaryCleanup.worktrees.flatMap((w) => w.warnings || []);
  assert.equal(primaryWarnings.filter((w) => w.code === "unshared_local_test_run").length, 0);

  // Linked worktree with dirty run (distinct commit -> unique run_id) warns once, then clears once copied to primary checkout.
  const wt = fixtureDir("gdd-find0003-wt-");
  t.after(() => rmSync(wt, { recursive: true, force: true }));
  const wtBranch = `goal/${goal}-find0003-wt`;
  git(root, "worktree", "add", "-b", wtBranch, wt, "HEAD");
  write(wt, "wt-branch-note.txt", "distinct commit\n");
  commit(wt, "advance linked worktree commit");
  write(wt, "dirty-wt.txt", "dirty\n");
  const dirtyWt = ok(wt, ["test", "run", "--goal", goal]);
  assert.equal(dirtyWt.dirty, true);
  assert.notEqual(dirtyWt.id, dirtyPrimary.id);
  const beforeCopy = ok(root, ["cleanup"]);
  const wtWarn = beforeCopy.worktrees.flatMap((w) => w.warnings || []).filter((w) => w.code === "unshared_local_test_run" && w.run_id === dirtyWt.id);
  assert.equal(wtWarn.length, 1);
  assert.notEqual(wtWarn[0].local_path, wtWarn[0].destination_path);

  mkdirSync(dirname(wtWarn[0].destination_path), { recursive: true });
  writeFileSync(wtWarn[0].destination_path, readFileSync(wtWarn[0].local_path));
  const afterCopy = ok(root, ["cleanup"]);
  const remainingWarn = afterCopy.worktrees.flatMap((w) => w.warnings || []).filter((w) => w.code === "unshared_local_test_run" && w.run_id === dirtyWt.id);
  assert.equal(remainingWarn.length, 0, "cleanup clears warning once local run exists at destination_path");
});

// verifies: B-8d8eff85, B-947c5e1e
test("FIND-0004 & minor regression: test all and PENDING positioned entries record test_registration_changed on shift; body verifies changes digest", (t) => {
  const { root, goal } = setupRepo(t, "gdd-find0004-");
  const labelCode = 'function label(x) { return x; }\n';
  write(root, "test/pos.test.mjs", [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    labelCode.trimEnd(),
    '// verifies: none — fixture positioned test without behavior claim',
    'test(label("old-1"), () => { assert.equal(1, 1); });',
  ].join("\n") + "\n");
  commit(root, "pos test");

  // Repro Path 2: starts PENDING -> insert new test above -> test run must record test_registration_changed in history.
  ok(root, ["test", "registry", "init", "--goal", goal, "--test", "test/pos.test.mjs::#5"]);
  commit(root, "init pending pos");
  write(root, "test/pos.test.mjs", [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    labelCode.trimEnd(),
    '// verifies: none — newly inserted fixture test above registered line',
    'test(label("new-inserted"), () => { assert.equal(9, 9); });',
    '// verifies: none — old-1 shifted down',
    'test(label("old-1"), () => { assert.equal(1, 1); });',
  ].join("\n") + "\n");
  commit(root, "shift pending line 5");
  ok(root, ["test", "run", "--goal", goal]);
  const regPath2 = JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "registry.json"), "utf8"));
  assert.ok(regPath2.entries[0].history.some((h) => h.cause === "test_registration_changed"), JSON.stringify(regPath2.entries[0].history));

  // Repro Path 1: PASS -> insert another test above line 5 -> test all --goal G leaves PENDING with test_registration_changed (no run_pass).
  assert.equal(regPath2.entries[0].status, "PASS");
  write(root, "test/pos.test.mjs", [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    labelCode.trimEnd(),
    '// verifies: none — third inserted test shifting line 5 again',
    'test(label("newer-inserted"), () => { assert.equal(8, 8); });',
    '// verifies: none — previously shifted line',
    'test(label("new-inserted"), () => { assert.equal(9, 9); });',
  ].join("\n") + "\n");
  commit(root, "shift pass line 5");
  ok(root, ["test", "all", "--goal", goal]);
  const regPath1 = JSON.parse(readFileSync(join(root, ".gdd/goals", goal, "registry.json"), "utf8"));
  assert.equal(regPath1.entries[0].status, "PENDING", "test all --goal G must not silently pass shifted entry");
  assert.equal(regPath1.entries[0].history.at(-1).cause, "test_registration_changed");

  // Minor 2: body-level // verifies: inside single-registration declaration updates registration_digest.
  write(root, "test/body-a.test.mjs", 'import test from "node:test";\ntest("one", () => {});\n');
  write(root, "test/body-b.test.mjs", 'import test from "node:test";\ntest("one", () => {\n  // verifies: B-00000001\n});\n');
  const [siteA] = testRegistrationsIn(root, ["test/body-a.test.mjs"]).registrations;
  const [siteB] = testRegistrationsIn(root, ["test/body-b.test.mjs"]).registrations;
  assert.notEqual(siteA.registration_digest, siteB.registration_digest);
});

// verifies: B-a3849bce, B-b7d67e23
test("FIND-0005 & minor regression: close-check ignores stale historical goal.satisfied waivers; failed close does not mirror", (t) => {
  const { root, goal, branch } = setupRepo(t, "gdd-find0005-");
  ok(root, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(root, "registry");

  // Minor 1: closing while open work remains must fail BEFORE mirroring clean runs.
  ok(root, ["work", "add", "--goal", goal, "--title", "leave open", "--capability", "implement", "--satisfies", "SC-0001"]);
  ok(root, ["work", "start", "--goal", goal, "--node", "WORK-0002"]);
  const runClean = ok(root, ["test", "run", "--goal", goal]);
  rmSync(sharedTestRunPath(root, runClean.id), { force: true });
  const failedClose = gdd(root, ["goal", "close", "--goal", goal]);
  assert.notEqual(failedClose.status, 0);
  assert.equal(existsSync(sharedTestRunPath(root, runClean.id)), false, "refused close must not mirror clean run into shared dir");

  // Finish work cleanly, run clean PASS test, close first WITH --waive-test-run, then test both malformed and historical-superseded waivers in close-check.
  ok(root, ["work", "done", "--goal", goal, "--node", "WORK-0002", "--satisfies", "SC-0001", "--claim", "completed work item cleanly for close refusal check"]);
  ok(root, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", "put back to pending for historical waiver test"]);
  ok(root, ["goal", "close", "--goal", goal, "--waive-test-run", "First waived close for reopen regression check", "--approved-by", "A Person", "--json"]);
  commit(root, "first waived close");

  // Mutate the recorded waiver to an unrecognized form (version 2): close-check must refuse rather than trusting truthiness.
  const eventsPath = join(root, ".gdd/goals", goal, "events.jsonl");
  const lines = readFileSync(eventsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const satIdx = lines.findLastIndex((event) => event.type === "goal.satisfied");
  const validWaived = structuredClone(lines[satIdx]);
  lines[satIdx] = { ...validWaived, payload: { ...validWaived.payload, test_run_waiver: { version: 2, reason: "unsupported" } } };
  writeFileSync(eventsPath, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  commit(root, "malformed waiver payload");
  const malformedCheck = gdd(root, ["close-check", "--head", "HEAD", "--branch", branch]);
  assert.equal(malformedCheck.status, 1);
  assert.equal(malformedCheck.body.code, "tests_pending");

  // Historical waived close followed by a later non-waived goal.satisfied event: close-check must enforce registry runs again.
  const laterClose = structuredClone(validWaived);
  laterClose.id = `EVT-${String(lines.length + 1).padStart(6, "0")}`;
  delete laterClose.payload.test_run_waiver;
  lines[satIdx] = validWaived;
  lines.push(laterClose);
  writeFileSync(eventsPath, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  rmSync(join(root, runClean.path), { force: true });
  rmSync(sharedTestRunPath(root, runClean.id), { force: true });
  commit(root, "re-closed without waiver");
  const check = gdd(root, ["close-check", "--head", "HEAD", "--branch", branch]);
  assert.equal(check.status, 1);
  assert.equal(check.body.code, "tests_pending");
});
