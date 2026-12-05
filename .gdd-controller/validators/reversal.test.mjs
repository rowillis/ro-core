// Process designer: Rodney Willis
//
// Coverage for refusal reversing the work. This is the only command that writes
// the working tree, so most of what follows is about it refusing.
import { fixtureDir } from "./fixture-temp.mjs";
import { testShell } from "../lib/run.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, watch, writeFileSync } from "node:fs";


/** A file's text, or null when it is not there — for polling a path mid-run. */
function readBytesOrNull(path) {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|reversal fixtures create goals only to reverse their work"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;


const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));


const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];


/**
 * Every goal in this file exists to test reversal, not the root check or
 * certification — so a bare "goal start"/"idea to-goal" gets the cheapest
 * valid root (--from-defect), and a "goal close" gets that defect resolved
 * and a manual certification pass recorded first, so the close these tests
 * actually care about is not the one blocked by an unrelated precondition.
 * Several tests here run two goals through the same workspace and close
 * both, so each call mints its own fresh, still-open defect rather than
 * sharing one — reusing a fixture across two closing goals would make the
 * second's --from-defect refuse no_defect once the first goal's close
 * resolved it.
 */
const fixtureDefectCounters = new Map();
function fixtureDefectBehavior(workspace) {
  const count = (fixtureDefectCounters.get(workspace) || 0) + 1;
  fixtureDefectCounters.set(workspace, count);
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour ${count} for tests that need a --from-defect root.`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}


function satisfyCertificationCloseChecks(workspace, goalId, now) {
  const goal = JSON.parse(readFileSync(join(workspace, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const defectId = goal.origin?.defect_behavior_id;
  if (defectId) {
    const behavior = JSON.parse(readFileSync(join(workspace, `.gdd/behaviors/${defectId}.json`), "utf8"));
    if (behavior.defect) gdd(workspace, ["behavior", "amend", "--behavior", defectId, "--resolves-defect"], { now });
  }
  if (goal.certification_required) {
    gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"], { now });
  }
}


function gdd(workspace, args, { now = "2026-08-24T12:00:00Z", env = {} } = {}) {
  preTargetedCloseFixture(workspace, args);
  let finalArgs = args;
  if ((args[0] === "goal" && args[1] === "start") || (args[0] === "idea" && args[1] === "to-goal")) {
    if (!args.some((flag) => ROOT_FLAGS.includes(flag))) {
      finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(workspace)];
    }
  } else if (args[0] === "goal" && args[1] === "close") {
    satisfyCertificationCloseChecks(workspace, args[args.indexOf("--goal") + 1], now);
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", env: { ...process.env, ...env } });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}


function git(workspace, args) {
  return execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
}


function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A git workspace with one committed file and GDD initialised. */
function repository() {
  const root = fixtureDir("gdd-revert-");
  git(root, ["init", "-q", "."]);
  git(root, ["config", "user.email", "t@t"]);
  git(root, ["config", "user.name", "t"]);
  git(root, ["config", "core.autocrlf", "false"]);
  write(root, "lib/keep.mjs", "// governs: none\noriginal\n");
  write(root, "lib/untouched.mjs", "never mine\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);
  gdd(root, ["init"]);
  // init writes the root shortcut; it belongs to the base, not to any goal's commit.
  git(root, ["add", "gdd", "gdd.cmd"]);
  git(root, ["commit", "-qm", "gdd shortcut"]);
  return root;
}


/** Every tracked-or-untracked file's bytes, for proving nothing else moved. */
function snapshot(root) {
  const seen = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry === ".git") continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      // Bytes, not text: a restore that corrupts a binary file must fail here.
      else seen.set(relative(root, full).replaceAll("\\", "/"), readFileSync(full).toString("base64"));
    }
  };
  walk(root);
  return seen;
}


/**
 * The behavior delta `goal close` requires of a goal with a non-empty changed
 * set. Filed against a fixture path none of these goals record, so it satisfies
 * the delta rule without joining any goal's overlap set, and keyed by goal id
 * because a behavior's identifier is hashed from its statement and these tests
 * run on a fixed clock.
 */
function recordDelta(workspace, goalId) {
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", `${goalId} records the paths it changed`,
    "--applies-to", "docs/reversal-fixture.md"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
}


/** Drive a goal to satisfied having recorded the given paths. */
function goalThatChanged(root, slug, paths, { commit = true } = {}) {
  const created = gdd(root, ["goal", "start", "--title", slug, "--slug", slug,
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  assert.equal(created.ok, true, JSON.stringify(created));
  for (const [path, content] of Object.entries(paths)) write(root, path, content);
  if (commit) {
    git(root, ["add", "-A"]);
    git(root, ["commit", "-qm", `${slug} work`]);
  }
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001",
    ...Object.keys(paths).flatMap((path) => ["--changed", path])]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds in the suite"]);
  recordDelta(root, created.goal_id);
  assert.equal(gdd(root, ["goal", "close", "--goal", created.goal_id]).ok, true);
  return created.goal_id;
}


/** A satisfied goal that recorded the given paths without creating them. */
function goalRecording(root, slug, paths) {
  const created = gdd(root, ["goal", "start", "--title", slug, "--slug", slug,
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  assert.equal(created.ok, true, JSON.stringify(created));
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001",
    ...paths.flatMap((path) => ["--changed", path])]);
  assert.equal(done.ok, true, JSON.stringify(done));
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds in the suite"]);
  recordDelta(root, created.goal_id);
  assert.equal(gdd(root, ["goal", "close", "--goal", created.goal_id]).ok, true);
  return created.goal_id;
}


const refuse = (root, goalId, extra = [], opts = {}) => gdd(root, ["goal", "cancel", "--goal", goalId,
  "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted", ...extra], opts);


/** Run without requiring JSON back — a crash is an outcome these tests care about. */
function gddRaw(workspace, args, { env = {} } = {}) {
  return spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester",
    "--now", "2026-08-24T12:00:00Z", ...args], { encoding: "utf8", env: { ...process.env, ...env } });
}

/** On win32, inject EACCES for writes/unlinks inside `dir` while `marker` exists. */
function win32LockDir(dir) {
  if (process.platform !== "win32") { chmodSync(dir, 0o555); return { env: {}, unlock: () => chmodSync(dir, 0o755) }; }
  const holder = fixtureDir("gdd-dirlock-");
  const marker = join(holder, "locked");
  const preload = join(holder, "lock-preload.mjs");
  writeFileSync(marker, "1");
  writeFileSync(preload, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
function canon(p) {
  const full = resolve(String(p));
  try { return fs.realpathSync.native(full).toLowerCase(); }
  catch {
    try { return join(fs.realpathSync.native(dirname(full)), basename(full)).toLowerCase(); }
    catch { return full.toLowerCase(); }
  }
}
const prefix = canon(${JSON.stringify(dir)}) + "\\\\";
const marker = ${JSON.stringify(marker)};
function guard(target) {
  if (!fs.existsSync(marker)) return;
  if (canon(target).startsWith(prefix)) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
}
const WRITES = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND;
const origOpen = fs.openSync;
fs.openSync = function(p, flags = "r", ...a) {
  const isWrite = typeof flags === "string" ? /[wa+x]/i.test(flags) : (flags & WRITES) !== 0;
  if (isWrite) guard(p);
  return origOpen.call(this, p, flags, ...a);
};
for (const name of ["writeFileSync", "rmSync", "unlinkSync", "mkdirSync"]) {
  const orig = fs[name];
  fs[name] = function(p, ...a) { guard(p); return orig.call(this, p, ...a); };
}
const origRename = fs.renameSync;
fs.renameSync = function(a, b, ...rest) { guard(b); return origRename.call(this, a, b, ...rest); };
syncBuiltinESMExports();
`);
  return {
    env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
    unlock: () => rmSync(marker, { force: true }),
  };
}

/** On win32 (without Developer Mode), present `linkPath` as a symlink to `targetPath` in child gdd processes. */
function win32FileSymlinkEnv(linkPath, targetPath) {
  if (process.platform !== "win32") return {};
  const preload = join(fixtureDir("gdd-symlink-"), "link-preload.mjs");
  writeFileSync(preload, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
const linkKey = fs.realpathSync.native(${JSON.stringify(linkPath)}).toLowerCase();
const realTarget = fs.realpathSync.native(${JSON.stringify(targetPath)});
const origLstat = fs.lstatSync;
const origReal = fs.realpathSync;
function sameLink(p) {
  try { return origReal.native(resolve(String(p))).toLowerCase() === linkKey; }
  catch { return resolve(String(p)).toLowerCase() === linkKey; }
}
fs.lstatSync = function(p, ...a) {
  if (sameLink(p)) {
    const s = origLstat.call(this, realTarget, ...a);
    return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false });
  }
  return origLstat.call(this, p, ...a);
};
const wrapped = Object.assign(function(p, ...a) {
  if (sameLink(p)) return realTarget;
  return origReal.call(this, p, ...a);
}, origReal, { native(p, ...a) { if (sameLink(p)) return realTarget; return origReal.native.call(this, p, ...a); } });
fs.realpathSync = wrapped;
syncBuiltinESMExports();
`);
  return { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` };
}

// verifies: B-99a078cb
test("refusal restores what the goal changed and deletes what it added", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "reverting-goal",
    { "lib/keep.mjs": "changed by the goal\n", "lib/added.mjs": "// governs: none\nnew file\n" });
  const before = snapshot(root);

  const refused = refuse(root, goalId);
  assert.equal(refused.ok, true, JSON.stringify(refused));
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
  assert.equal(snapshot(root).has("lib/added.mjs"), false);
  assert.deepEqual(
    [...refused.event.payload.reverted].sort((a, b) => a.path.localeCompare(b.path)),
    [{ path: "lib/added.mjs", action: "delete" }, { path: "lib/keep.mjs", action: "restore" }],
  );

  // Nothing outside the goal's own paths and its canonical state moved.
  const after = snapshot(root);
  for (const [path, content] of before) {
    if (path.startsWith(".gdd/") || path === "lib/keep.mjs" || path === "lib/added.mjs") continue;
    assert.equal(after.get(path), content, `${path} changed and should not have`);
  }
});

// verifies: B-99a078cb
test("a dry run says exactly what it would do and does none of it", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "dry-run-goal",
    { "lib/keep.mjs": "changed by the goal\n", "lib/added.mjs": "// governs: none\nnew file\n" });
  const before = snapshot(root);

  const preview = refuse(root, goalId, ["--dry-run"]);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.applied, false);
  const lines = preview.changes.filter((line) => line.startsWith("~file"));
  assert.equal(lines.length, 2, JSON.stringify(preview.changes));
  assert.ok(lines.some((line) => line.includes("lib/keep.mjs") && line.includes("restore")));
  assert.ok(lines.some((line) => line.includes("lib/added.mjs") && line.includes("delete")));

  assert.deepEqual([...snapshot(root).entries()].sort(), [...before.entries()].sort());
});

// verifies: B-ab891db2

test("reversal refuses on an uncommitted change to a path it would overwrite", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "dirty-goal", { "lib/keep.mjs": "changed by the goal\n" });
  write(root, "lib/keep.mjs", "someone is editing this right now\n");

  const refused = refuse(root, goalId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "working_tree_dirty");
  // Nothing written, and the goal is untouched.
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "someone is editing this right now\n");
  assert.equal(gdd(root, ["audit", "--goal", goalId]).goals[0].status, "satisfied");
});

// verifies: B-ab891db2
test("uncommitted work elsewhere does not block a reversal that would not touch it", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "other-dirt-goal", { "lib/keep.mjs": "changed by the goal\n" });
  // A concurrent session editing something this goal never recorded. A
  // whole-tree check would refuse here and make the command unusable.
  write(root, "lib/untouched.mjs", "another session is working\n");

  assert.equal(refuse(root, goalId).ok, true);
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
  assert.equal(readFileSync(join(root, "lib/untouched.mjs"), "utf8"), "another session is working\n");
});

// verifies: B-dbe51f93

test("reversal refuses when a commit touched this goal's paths and someone else's", () => {
  const root = repository();
  const created = gdd(root, ["goal", "start", "--title", "spanning", "--slug", "spanning-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  // One commit carrying this goal's file and a file it never recorded.
  write(root, "lib/keep.mjs", "changed by the goal\n");
  write(root, "lib/elsewhere.mjs", "another goal's work\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "two goals in one commit"]);
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001", "--changed", "lib/keep.mjs"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds"]);
  recordDelta(root, created.goal_id);
  gdd(root, ["goal", "close", "--goal", created.goal_id]);

  const refused = refuse(root, created.goal_id);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "commit_spans_goals");
  assert.ok(refused.details.interleaved[0].also_touched.includes("lib/elsewhere.mjs"));
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "changed by the goal\n");
});

// verifies: B-dbe51f93
test("a path another goal's behaviour governs is reported and never reverted", () => {
  const root = repository();
  const owner = gdd(root, ["goal", "start", "--title", "owner", "--slug", "owner-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  const goalId = goalThatChanged(root, "sharing-goal",
    { "lib/keep.mjs": "changed by the goal\n", "lib/shared.mjs": "also touched\n" });
  // Captured after that goal closed: while it is open, the overlap check would
  // refuse the close instead, which is a different rule doing its own job.
  const behaviourId = gdd(root, ["behavior", "capture", "--goal", owner.goal_id,
    "--applies-to", "lib/shared.mjs", "--statement", "The shared module exports a stable interface"]).behavior_id;

  const refused = refuse(root, goalId);
  assert.equal(refused.ok, true, JSON.stringify(refused));
  assert.deepEqual(refused.event.payload.reverted, [{ path: "lib/keep.mjs", action: "restore" }]);
  const left = refused.event.payload.left_alone;
  assert.equal(left.length, 1);
  assert.equal(left[0].path, "lib/shared.mjs");
  assert.equal(left[0].governed_by[0].behavior_id, behaviourId);
  assert.equal(left[0].governed_by[0].goal_id, owner.goal_id);
  // Reported, not reverted.
  assert.equal(readFileSync(join(root, "lib/shared.mjs"), "utf8"), "also touched\n");
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
});

// verifies: B-dbe51f93

test("a goal that recorded nothing is still refusable, and says why nothing was reversed", () => {
  const root = repository();
  const created = gdd(root, ["goal", "start", "--title", "unrecorded", "--slug", "unrecorded-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds"]);
  gdd(root, ["goal", "close", "--goal", created.goal_id]);

  // Every goal predating source-change recording is in this position, including
  // the one this whole stream exists because of. Refusing the cancel here would
  // withdraw the capability slice 1 shipped.
  const refused = refuse(root, created.goal_id);
  assert.equal(refused.ok, true, JSON.stringify(refused));
  assert.match(refused.event.payload.reversal_declined, /recorded no source changes/);
  assert.equal(refused.event.payload.reverted, undefined);
});

// verifies: B-dbe51f93

test("reversal refuses when the goal cannot say where it started", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "no-base-goal", { "lib/keep.mjs": "changed by the goal\n" });

  // Every goal created before base_commit existed looks like this.
  const path = join(root, ".gdd", "goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  delete goal.base_commit;
  writeFileSync(path, JSON.stringify(goal, null, 2));

  const refused = refuse(root, goalId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "no_base_commit");
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "changed by the goal\n");
});

// verifies: B-dbe51f93

test("reversal refuses when the base it records is not in this repository", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "lost-base-goal", { "lib/keep.mjs": "changed by the goal\n" });
  const path = join(root, ".gdd", "goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  goal.base_commit = "0".repeat(40);
  writeFileSync(path, JSON.stringify(goal, null, 2));

  const refused = refuse(root, goalId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "base_commit_unreachable");
});

// verifies: B-f0c2f8f6

test("a successor and the goal it replaces read as one history from either end", () => {
  const root = repository();
  const first = goalThatChanged(root, "first-try", { "lib/keep.mjs": "changed by the goal\n" });
  assert.equal(refuse(root, first).ok, true);
  const second = gdd(root, ["goal", "start", "--title", "second try", "--slug", "second-try",
    "--outcome", "An outcome that is observable in production", "--success", "It responds",
    "--supersedes", first]);
  assert.equal(second.ok, true, JSON.stringify(second));

  const rows = new Map(gdd(root, ["goals", "--history"]).goals.map((row) => [row.id, row]));
  assert.deepEqual(rows.get(second.goal_id).supersedes, [first]);
  // The refused goal is terminal and cannot be written to, so the reverse link
  // is computed rather than stored — but it has to be readable.
  assert.deepEqual(rows.get(first).superseded_by, [second.goal_id]);
  assert.equal(gdd(root, ["goal", "start", "--title", "self", "--slug", "self-goal",
    "--outcome", "An outcome that is observable", "--success", "It responds",
    "--supersedes", "no-such-goal-here"]).ok, false);
});

// verifies: B-00a55e0b
test("a reversal whose commit fails puts the working tree back", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "rollback-goal",
    { "lib/keep.mjs": "changed by the goal\n", "lib/added.mjs": "// governs: none\nnew file\n" });
  const before = snapshot(root);

  // Make the snapshot write fail after the files have been reverted: the goal
  // directory becomes unwritable, so tx.commit throws on its way to disk.
  const goalDir = join(root, ".gdd", "goals", goalId);
  const lock = win32LockDir(goalDir);
  let outcome;
  try {
    outcome = gddRaw(root, ["goal", "cancel", "--goal", goalId,
      "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"], { env: lock.env });
  } finally {
    lock.unlock();
  }
  assert.notEqual(outcome.status, 0, "the commit was expected to fail");

  // The tree is the one thing git cannot give back, so it is the first thing
  // put back: every file is exactly as it was before the attempt.
  const after = snapshot(root);
  for (const [path, content] of before) {
    assert.equal(after.get(path), content, `${path} was left changed by a failed reversal`);
  }
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  // And the goal is still satisfied, not half-cancelled.
  assert.equal(gdd(root, ["audit", "--goal", goalId]).goals[0].status, "satisfied");
});

// verifies: B-dbe51f93
test("a refused goal can be reversed only once, and the second attempt is inert", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "twice-goal", { "lib/keep.mjs": "changed by the goal\n" });
  assert.equal(refuse(root, goalId).ok, true);
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");

  // A cancelled goal is immutable, so there is no second reversal to perform.
  const again = gddRaw(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "again"]);
  assert.notEqual(again.status, 0, "a cancelled goal was cancelled twice");
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
});

// verifies: B-f7d06c20

test("a path resolving outside the repository is refused, not followed", () => {
  const outside = fixtureDir("gdd-victim-");
  writeFileSync(join(outside, "secret.txt"), "never committed anywhere\n");
  const root = repository();
  symlinkSync(outside, join(root, "data"), process.platform === "win32" ? "junction" : "dir");
  if (process.platform !== "win32") {
    git(root, ["add", "-A"]);
    git(root, ["commit", "-qm", "link"]);
  }

  // git never traverses a symlinked directory, so nothing in status or log
  // mentions these files and every other guard is blind to them.
  const goalId = goalRecording(root, "escape-goal", ["data/secret.txt"]);

  const refused = refuse(root, goalId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "unsafe_target");
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "never committed anywhere\n");
});


// verifies: B-82843dda
test("the repository's own internals are not recordable as changed paths", () => {
  const root = repository();
  const created = gdd(root, ["goal", "start", "--title", "internals", "--slug", "internals-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  for (const path of [".git/config", ".git/HEAD", ".gdd/context.json"]) {
    const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001", "--changed", path]);
    assert.equal(refused.ok, false, `${path} was accepted`);
    assert.equal(refused.code, "invalid_value");
  }
});

// verifies: B-f7d06c20
test("a path differing only in case from a real file is refused rather than resolved", () => {
  const root = repository();
  // On a case-insensitive filesystem `lib/Keep.mjs` opens `lib/keep.mjs`, so git
  // reports the recorded path absent at base, reversal decides to delete, and a
  // file the goal never touched is removed.
  const goalId = goalRecording(root, "case-goal", ["lib/Keep.mjs"]);

  const outcome = refuse(root, goalId);
  if (outcome.ok) {
    // Case-sensitive filesystem: the two are different files and lib/keep.mjs
    // is not this goal's to touch, so it must survive either way.
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
  } else {
    assert.equal(outcome.code, "unsafe_target");
    // The refusal names what the path resolves to rather than diagnosing why it
    // differs. Case is one way a spelling and a file disagree; a symlinked
    // parent is another; the guard is the same one and says the same thing.
    assert.match(outcome.message, /is not the path that was recorded/);
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
  }
});

// verifies: B-f7d06c20

test("a symbolic link is never written through", () => {
  const root = repository();
  const outside = fixtureDir("gdd-target-");
  writeFileSync(join(outside, "real.mjs"), "somebody else's file\n");
  const linkPath = join(root, "lib/link.mjs");
  if (process.platform === "win32") {
    writeFileSync(linkPath, "// governs: none\nplaceholder\n");
  } else {
    symlinkSync(join(outside, "real.mjs"), linkPath);
    git(root, ["add", "-A"]);
    git(root, ["commit", "-qm", "link file"]);
  }

  const goalId = goalRecording(root, "symlink-goal", ["lib/link.mjs"]);
  const refused = refuse(root, goalId, [], { env: win32FileSymlinkEnv(linkPath, join(outside, "real.mjs")) });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "unsafe_target");
  assert.equal(readFileSync(join(outside, "real.mjs"), "utf8"), "somebody else's file\n");
});


// verifies: B-99a078cb
test("a binary file is restored byte for byte, not decoded", () => {
  const root = repository();
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x80, 0x81, 0x0a]);
  writeFileSync(join(root, "assets.bin"), bytes);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "binary at base"]);

  const goalId = goalThatChanged(root, "binary-goal", { "assets.bin": "corrupted by the goal\n" });
  assert.equal(refuse(root, goalId).ok, true);
  // Reading git show as utf8 replaced every invalid byte with U+FFFD, so any
  // non-text file came back corrupted while the restore reported success.
  assert.deepEqual(readFileSync(join(root, "assets.bin")), bytes);
});

// verifies: B-ab891db2

test("a gitignored file the goal recorded is not deleted out from under its owner", () => {
  const root = repository();
  writeFileSync(join(root, ".gitignore"), "secrets.env\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "ignore rule"]);
  // Close judges committed HEAD and refuses an ignored changed path as
  // head_not_committed, so the goal closes before the file appears.
  const goalId = goalRecording(root, "ignored-goal", ["secrets.env"]);
  // Real work git never held: absent from the base tree, so reversal read it as
  // "did not exist" and deleted it, and nothing could bring it back.
  writeFileSync(join(root, "secrets.env"), "API_KEY=irreplaceable\n");
  const refused = refuse(root, goalId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "working_tree_dirty");
  assert.equal(readFileSync(join(root, "secrets.env"), "utf8"), "API_KEY=irreplaceable\n");
});

// verifies: B-ab891db2

test("an uncommitted rename of an owned path is seen as dirty", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "rename-goal", { "lib/keep.mjs": "changed by the goal\n" });
  // Porcelain -z writes a rename as two records; slicing three characters off
  // both mangled the origin path, so this read as a clean tree.
  git(root, ["mv", "lib/keep.mjs", "lib/renamed.mjs"]);

  const refused = refuse(root, goalId);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "working_tree_dirty");
  assert.equal(readFileSync(join(root, "lib/renamed.mjs"), "utf8"), "changed by the goal\n");
});


/**
 * What follows is the third review round turned into coverage. Every test below
 * is one reproduction from the independent or specialist review, and each one
 * destroyed real data before the run that produced them.
 *
 * They share a shape worth naming: in every case git was asked about one file
 * and the write landed on another. The guards that missed them all compared
 * strings — a lowercase prefix, an `Array.includes` against `git status`, a
 * `basename` case check. These tests exist to keep the resolution honest rather
 * than to enumerate the spellings, so a new spelling of the same mistake fails
 * here too.
 */

// verifies: B-f7d06c20
test("a directory component differing only in case is refused", () => {
  const root = repository();
  const goalId = goalRecording(root, "casedir-goal", ["LIB/keep.mjs"]);

  const outcome = refuse(root, goalId);
  if (outcome.ok) {
    // Case-sensitive filesystem: LIB/ is simply a different directory.
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
  } else {
    assert.equal(outcome.code, "unsafe_target");
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "// governs: none\noriginal\n");
  }
});

// verifies: B-f7d06c20, B-0c804fe3

test("repository internals are refused however the path is spelled", () => {
  const root = repository();
  // `.git/config` is refused as a string when it is recorded. `.GIT/config` is
  // not a string the recorder knows, and on a case-insensitive filesystem it
  // opens the same file — which reversal then deleted, taking the remotes, the
  // user identity and every branch mapping with it.
  const goalId = goalRecording(root, "gitcase-goal", [".GIT/config"]);
  const before = readFileSync(join(root, ".git/config"), "utf8");

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "unsafe_target");
  assert.equal(readFileSync(join(root, ".git/config"), "utf8"), before);
});

// verifies: B-f7d06c20

test("a symlinked directory that stays inside the repository is refused", () => {
  const root = repository();
  // The escape that was fixed led *out* of the workspace. One that stays inside
  // is the same mistake: git never traverses a symlinked directory, so nothing
  // it reports mentions the file the write actually lands on.
  symlinkSync(join(root, ".git"), join(root, "tools"), process.platform === "win32" ? "junction" : "dir");
  if (process.platform !== "win32") {
    git(root, ["add", "-A"]);
    git(root, ["commit", "-qm", "add tools link"]);
  }
  const goalId = goalRecording(root, "insidelink-goal", ["tools/config"]);
  const before = readFileSync(join(root, ".git/config"), "utf8");

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "unsafe_target");
  assert.equal(readFileSync(join(root, ".git/config"), "utf8"), before);
});

// verifies: B-9f72f273

test("a workspace below the repository root asks git about the paths it will write", () => {
  const root = fixtureDir("gdd-revert-sub-");
  git(root, ["init", "-q", "."]);
  git(root, ["config", "user.email", "t@t"]);
  git(root, ["config", "user.name", "t"]);
  git(root, ["config", "core.autocrlf", "false"]);
  // Two files of the same name at two depths. git speaks relative to the
  // repository root and a recorded path is relative to the workspace, so the
  // reversal used to ask about the root one and write over the workspace one.
  write(root, "config.json", '{"which":"root"}\n');
  write(root, "app/config.json", '{"which":"app"}\n');
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);
  const workspace = join(root, "app");
  gdd(workspace, ["init"]);

  const created = gdd(workspace, ["goal", "start", "--title", "sub", "--slug", "sub-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  assert.equal(created.ok, true, JSON.stringify(created));
  write(root, "app/config.json", '{"which":"app, changed"}\n');
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "app work"]);
  gdd(workspace, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(workspace, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001", "--changed", "config.json"]);
  gdd(workspace, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds in the suite"]);
  recordDelta(workspace, created.goal_id);
  assert.equal(gdd(workspace, ["goal", "close", "--goal", created.goal_id]).ok, true);

  const outcome = refuse(workspace, created.goal_id);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  // The workspace file goes back to its own base content, and the root file of
  // the same name is not touched at all.
  assert.equal(readFileSync(join(root, "app/config.json"), "utf8"), '{"which":"app"}\n');
  assert.equal(readFileSync(join(root, "config.json"), "utf8"), '{"which":"root"}\n');
});

// verifies: B-ab891db2

test("a file inside a gitignored directory is refused rather than deleted", () => {
  const root = repository();
  // `--ignored=matching` reports the ignore match at the directory — `build/`,
  // never `build/out.bin` — so an exact-string dirty check never saw the file,
  // and its content had never been in git.
  write(root, ".gitignore", "build/\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "ignore build"]);
  write(root, "build/out.bin", "the only copy\n");
  const goalId = goalRecording(root, "ignoreddir-goal", ["build/out.bin"]);

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "working_tree_dirty");
  assert.equal(readFileSync(join(root, "build/out.bin"), "utf8"), "the only copy\n");
});

// verifies: B-ab891db2

test("a file inside a nested repository is refused", () => {
  const root = repository();
  // The outer `git status` collapses a nested repository to one entry and never
  // names what is inside it, so the dirty check is blind there.
  const inner = join(root, "vendor", "inner");
  mkdirSync(inner, { recursive: true });
  git(inner, ["init", "-q", "."]);
  git(inner, ["config", "user.email", "t@t"]);
  git(inner, ["config", "user.name", "t"]);
  writeFileSync(join(inner, "seed.txt"), "seed\n");
  git(inner, ["add", "-A"]);
  git(inner, ["commit", "-qm", "inner base"]);
  writeFileSync(join(inner, "NOVEL.txt"), "never committed anywhere\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add nested repo"]);
  const goalId = goalRecording(root, "nested-goal", ["vendor/inner/NOVEL.txt"]);

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "working_tree_dirty");
  assert.equal(readFileSync(join(inner, "NOVEL.txt"), "utf8"), "never committed anywhere\n");
});

// verifies: B-f7d06c20

test("a nested repository's own internals are refused", () => {
  const root = repository();
  const inner = join(root, "vendor", "inner");
  // Closed first: the fixture commits product paths before close, and git
  // cannot stage a nested repository that has no commit.
  const goalId = goalRecording(root, "nestedgit-goal", ["vendor/inner/.git/HEAD"]);
  mkdirSync(inner, { recursive: true });
  git(inner, ["init", "-q", "."]);

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  // Refused as a path, at any depth — `.git` is not only a prefix.
  assert.ok(["unsafe_target", "invalid_value"].includes(outcome.code), JSON.stringify(outcome));
  assert.equal(readFileSync(join(inner, ".git/HEAD"), "utf8").length > 0, true);
});

// verifies: B-ab891db2

test("a skip-worktree local override is not overwritten", () => {
  const root = repository();
  // The standard way a team keeps a local override on a tracked path. git
  // reports nothing for it — that is the entire point of the flag — so a dirty
  // check built on status saw a clean tree and wrote the base content over a
  // file whose content was never committed.
  write(root, "conf/local.ini", "committed default\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add conf"]);
  const goalId = goalThatChanged(root, "skipworktree-goal", { "conf/local.ini": "committed second\n" });
  git(root, ["update-index", "--skip-worktree", "conf/local.ini"]);
  writeFileSync(join(root, "conf/local.ini"), "PRODUCTION SECRET override\n");
  assert.equal(git(root, ["status", "--porcelain"]).includes("conf/local.ini"), false);

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "working_tree_dirty");
  assert.equal(readFileSync(join(root, "conf/local.ini"), "utf8"), "PRODUCTION SECRET override\n");
});

// verifies: B-96a28e71

test("a hardlinked file is refused, because no path resolution can find its other names", () => {
  const root = repository();
  const outside = fixtureDir("gdd-store-");
  const goalId = goalThatChanged(root, "hardlink-goal", { "data/ledger.dat": "goal version\n" });
  // The shape a content-addressed store leaves behind: one inode, two names,
  // one of them in another project entirely.
  const external = join(outside, "ledger.dat");
  writeFileSync(external, readFileSync(join(root, "data/ledger.dat")));
  rmSync(join(root, "data/ledger.dat"), { force: true });
  linkSync(external, join(root, "data/ledger.dat"));

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "unsafe_target");
  assert.match(outcome.message, /hard link/);
  assert.equal(readFileSync(external, "utf8"), "goal version\n");
});


// verifies: B-99a078cb
test("an executable file is restored executable", () => {
  const root = repository();
  write(root, "bin/tool.sh", "#!/bin/sh\necho base\n");
  chmodSync(join(root, "bin/tool.sh"), 0o755);
  git(root, ["add", "-A"]);
  if (process.platform === "win32") git(root, ["update-index", "--chmod=+x", "bin/tool.sh"]);
  git(root, ["commit", "-qm", "add tool"]);
  const goalId = goalThatChanged(root, "mode-goal", { "bin/tool.sh": "#!/bin/sh\necho changed\n" });
  chmodSync(join(root, "bin/tool.sh"), 0o755);
  git(root, ["add", "-A"]);
  if (process.platform === "win32") git(root, ["update-index", "--chmod=+x", "bin/tool.sh"]);
  git(root, ["commit", "-qm", "keep mode"]);

  let env = {};
  let modeLog = null;
  if (process.platform === "win32") {
    const holder = fixtureDir("gdd-mode-");
    modeLog = join(holder, "mode.json");
    const preload = join(holder, "mode-preload.mjs");
    writeFileSync(preload, `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
const binDir = fs.realpathSync.native(${JSON.stringify(join(root, "bin"))}).toLowerCase() + "\\\\";
const orig = fs.chmodSync;
fs.chmodSync = function(p, mode) {
  let full;
  try { full = fs.realpathSync.native(resolve(String(p))).toLowerCase(); } catch { full = resolve(String(p)).toLowerCase(); }
  if (full.startsWith(binDir)) fs.writeFileSync(${JSON.stringify(modeLog)}, JSON.stringify({ mode }));
  return orig.call(this, p, mode);
};
syncBuiltinESMExports();
`);
    env = { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` };
  }
  const outcome = refuse(root, goalId, [], { env });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(readFileSync(join(root, "bin/tool.sh"), "utf8"), "#!/bin/sh\necho base\n");
  // The mode travels with the bytes. Restoring content at the umask default
  // brought the script back non-executable and broke something else entirely.
  const restoredMode = process.platform === "win32"
    ? JSON.parse(readFileSync(modeLog, "utf8")).mode
    : statSync(join(root, "bin/tool.sh")).mode;
  assert.equal((restoredMode & 0o111) !== 0, true);
});


// verifies: B-dbe51f93
test("a base blob git cannot read refuses rather than deleting", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "unreadable-goal", { "lib/keep.mjs": "changed by the goal\n" });
  const base = readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8");
  const baseCommit = JSON.parse(base).base_commit;
  const oid = git(root, ["rev-parse", `${baseCommit}:lib/keep.mjs`]);
  // A missing object is what a partial clone or a damaged store looks like.
  // `cat-file -e` fails identically for that and for "not in this tree", and
  // only the second means delete.
  const objectPath = join(root, ".git/objects", oid.slice(0, 2), oid.slice(2));
  chmodSync(objectPath, 0o644);
  renameSync(objectPath, `${objectPath}.moved`);

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "base_content_unreadable");
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "changed by the goal\n");
});

// verifies: B-fdab280b

test("a path another goal also recorded is left alone rather than rewound", () => {
  const root = repository();
  // CON-0003 says reversal is scoped to paths this goal alone touched.
  // Consulting behaviours alone did not deliver that: a later goal that changed
  // the same file and closed on it had its committed work silently rewound to
  // the first goal's base, and nothing reported it.
  const first = goalThatChanged(root, "first-goal", { "lib/keep.mjs": "first version\n" });
  const second = goalThatChanged(root, "second-goal", { "lib/keep.mjs": "second version\n" });
  assert.ok(second);

  const outcome = refuse(root, first);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "second version\n");
  assert.deepEqual(outcome.event.payload.reverted, []);
  const left = outcome.event.payload.left_alone || [];
  assert.equal(left.some((entry) => entry.path === "lib/keep.mjs"), true, JSON.stringify(left));
});


// verifies: B-dbe51f93
test("a recorded path that is now a directory refuses instead of crashing", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "nowdir-goal", { "lib/thing.mjs": "a file\n" });
  execFileSync("git", ["-C", root, "rm", "-q", "lib/thing.mjs"]);
  git(root, ["commit", "-qm", "remove it"]);
  mkdirSync(join(root, "lib/thing.mjs"), { recursive: true });
  writeFileSync(join(root, "lib/thing.mjs/inside.txt"), "not ours\n");

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  // A structured refusal naming the condition, not a raw filesystem error.
  assert.equal(outcome.code, "unsafe_target");
  assert.equal(readFileSync(join(root, "lib/thing.mjs/inside.txt"), "utf8"), "not ours\n");
});

// verifies: B-96a28e71, B-00a55e0b
test("a write that fails mid-apply reports a structured refusal and puts the tree back", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "midfail-goal",
    { "lib/keep.mjs": "changed by the goal\n", "sub/added.mjs": "// governs: none\nnew file\n" });
  // The delete lands in a directory that will not allow it, after the restore
  // has already written. Every other refusal here is JSON; this one used to be
  // a raw Node stack trace on stderr with nothing at all on stdout, so a caller
  // could not tell a clean rollback from a crash mid-write.
  const lock = win32LockDir(join(root, "sub"));
  try {
    const outcome = refuse(root, goalId, [], { env: lock.env });
    assert.equal(outcome.ok, false, JSON.stringify(outcome));
    assert.equal(outcome.code, "reversal_failed");
    assert.deepEqual(outcome.details.rollback_failures, []);
    // Put back, not half-reverted: both files as the goal left them.
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "changed by the goal\n");
    assert.equal(readFileSync(join(root, "sub/added.mjs"), "utf8"), "// governs: none\nnew file\n");
    const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
    assert.equal(goal.status, "satisfied");
  } finally {
    lock.unlock();
  }
});

// verifies: B-f0c2f8f6

test("a goal still in flight cannot be superseded", () => {
  const root = repository();
  const alpha = gdd(root, ["goal", "start", "--title", "alpha", "--slug", "alpha-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  assert.equal(alpha.ok, true, JSON.stringify(alpha));

  const beta = gdd(root, ["goal", "start", "--title", "beta", "--slug", "beta-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds",
    "--supersedes", alpha.goal_id]);
  assert.equal(beta.ok, false, JSON.stringify(beta));
  assert.equal(beta.code, "goal_not_terminal");

  // Once it is cancelled the link is true, and it records on both goals.
  assert.equal(gdd(root, ["goal", "cancel", "--goal", alpha.goal_id,
    "--approved-by", "Rodney Willis", "--reason", "abandoned"]).ok, true);
  const retry = gdd(root, ["goal", "start", "--title", "beta", "--slug", "beta-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds",
    "--supersedes", alpha.goal_id]);
  assert.equal(retry.ok, true, JSON.stringify(retry));
});

// verifies: B-ab891db2

/**
 * Round three. Both reviews found the same critical defect independently — the
 * accounting compared filter-cleaned content rather than bytes — and the
 * specialist found that the refusal path itself wrote the working tree. The
 * suite had no test mentioning .gitattributes, a clean filter or autocrlf,
 * which is exactly why the first one shipped.
 */

test("a clean filter cannot make an uncommitted change look accounted for", () => {
  const root = repository();
  // nbstripout is the ordinary case: the filter strips precisely the part of
  // the file that exists only in the working tree. `git hash-object` runs the
  // clean filter by default, so the stripped file hashed equal to its blob and
  // reversal deleted hours of uncommitted output while `git status` was calling
  // the file modified.
  write(root, ".gitattributes", "*.nb filter=stripout\n");
  git(root, ["config", "filter.stripout.clean", "sed -e '/^OUTPUT/d'"]);
  git(root, ["config", "filter.stripout.smudge", "cat"]);
  write(root, "notes.nb", "cell: 1+1\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add notebook"]);
  const goalId = goalThatChanged(root, "filter-goal", { "notes.nb": "cell: 2+2\n" });
  const precious = "cell: 2+2\nOUTPUT: six hours of results, never committed\n";
  writeFileSync(join(root, "notes.nb"), precious);
  // The premise: git considers the file modified, and the filtered hash lies.
  assert.equal(git(root, ["status", "--porcelain"]).includes("notes.nb"), true);
  assert.equal(git(root, ["hash-object", "--", join(root, "notes.nb")]),
    git(root, ["rev-parse", "HEAD:notes.nb"]));

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "working_tree_dirty");
  assert.deepEqual(outcome.details.paths, ["notes.nb"]);
  assert.equal(readFileSync(join(root, "notes.nb"), "utf8"), precious);
});

// verifies: B-00a55e0b

test("a failed write puts back only what it actually wrote", () => {
  const root = repository();
  // The rollback used to work from a snapshot of every target taken before
  // anything happened, which made the refusal path a writer: it wrote that
  // snapshot back over files the reversal had never touched. Three paths, and
  // the write fails on the second — so the third must be untouched, not
  // "restored". mtime is the discriminator: rewriting identical bytes still
  // stamps the file. Recorded paths are stored sorted, so the names put the
  // failing one in the middle.
  // Present at base, so reversal restores them rather than deleting them: it is
  // the write that must fail. The middle one sits in a directory that will not
  // allow writing — a read-only file no longer does it, because the write goes
  // to a temp file and renames, which needs directory permission, not file.
  write(root, "a.txt", "a.txt at base\n");
  write(root, "mid/b.txt", "b.txt at base\n");
  write(root, "z.txt", "z.txt at base\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add the three"]);
  const goalId = goalThatChanged(root, "putback-goal", {
    "a.txt": "a changed\n", "mid/b.txt": "b changed\n", "z.txt": "z changed\n",
  });
  const lock = win32LockDir(join(root, "mid"));
  const untouchedBefore = statSync(join(root, "z.txt")).mtimeMs;

  let outcome;
  try {
    outcome = refuse(root, goalId, [], { env: lock.env });
  } finally {
    lock.unlock();
  }
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "reversal_failed");
  // b.txt was never written — its write failed before any byte landed — so
  // reporting it as unrecovered would tell the operator the one thing they must
  // not be told wrongly here.
  assert.deepEqual(outcome.details.rollback_failures, []);
  // Every file as the goal left it, and the one past the failure never written.
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "a changed\n");
  assert.equal(readFileSync(join(root, "mid/b.txt"), "utf8"), "b changed\n");
  assert.equal(readFileSync(join(root, "z.txt"), "utf8"), "z changed\n");
  assert.equal(statSync(join(root, "z.txt")).mtimeMs, untouchedBefore);
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goal.status, "satisfied");
});

// verifies: B-ab891db2

test("a dirty-tree refusal names the offending path and not the innocent ones", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "named-goal",
    { "lib/keep.mjs": "changed by the goal\n", "lib/other.mjs": "also the goal\n" });
  const precious = "PRECIOUS EDIT, the only copy\n";
  writeFileSync(join(root, "lib/keep.mjs"), precious);

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "working_tree_dirty");
  assert.match(outcome.message, /lib\/keep\.mjs/);
  assert.doesNotMatch(outcome.message, /undefined/);
  // Every recorded path used to be listed here, so the structured detail did
  // not identify the file on the one code path where that matters most.
  assert.deepEqual(outcome.details.paths, ["lib/keep.mjs"]);
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), precious);
});

// verifies: B-96a28e71

test("a goal that deleted a whole directory can be reversed", () => {
  const root = repository();
  write(root, "src/sub/file.js", "base content\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add src"]);
  const created = gdd(root, ["goal", "start", "--title", "rmdir", "--slug", "rmdir-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  execFileSync("git", ["-C", root, "rm", "-rq", "src"]);
  git(root, ["commit", "-qm", "remove the directory"]);
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001", "--changed", "src/sub/file.js"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds in the suite"]);
  recordDelta(root, created.goal_id);
  assert.equal(gdd(root, ["goal", "close", "--goal", created.goal_id]).ok, true);

  // Deleting a directory of files is the most recoverable change there is;
  // refusing because neither the file nor its parent survived made the whole
  // class unreversible.
  const outcome = refuse(root, created.goal_id);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(readFileSync(join(root, "src/sub/file.js"), "utf8"), "base content\n");
});

// verifies: B-9f72f273
test("a non-ASCII path is not reported as a path the goal never recorded", () => {
  const root = repository();
  // core.quotePath defaults on, so `git show --name-only` renders the name as a
  // C-quoted octal escape. Comparing that against the recorded path made the
  // goal's own file look like another goal's work.
  const goalId = goalThatChanged(root, "utf8-goal", { "lib/café.mjs": "// governs: none\naccented\n" });

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.event.payload.reverted.length, 1);
  assert.equal(snapshot(root).has("lib/café.mjs"), false);
});

// verifies: B-fdab280b

test("a sibling goal whose state cannot be read refuses rather than claiming the path", () => {
  const root = repository();
  const first = goalThatChanged(root, "readable-goal", { "lib/keep.mjs": "first version\n" });
  const second = goalThatChanged(root, "corrupt-goal", { "lib/keep.mjs": "second version\n" });
  // Skipping an unreadable goal made its recorded paths look unclaimed, so
  // reversal rewound work another satisfied goal was standing behind with
  // nothing reported. Every other unanswerable question here refuses.
  writeFileSync(join(root, ".gdd/goals", second, "graph.json"), "not json");

  const outcome = refuse(root, first);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "goal_state_unreadable");
  assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "second version\n");
});


// verifies: B-dbe51f93
test("two recorded paths that fold to one file cannot both be reported restored", () => {
  const root = repository();
  // Distinct in git, one file on a case-insensitive filesystem. Committed via
  // plumbing so the working tree never holds either spelling — which is also
  // the state after a goal deletes both, where each resolves cleanly on its own
  // and the plan never compares them against each other.
  const upper = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"],
    { input: "UPPER at base\n", encoding: "utf8" }).trim();
  const lower = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"],
    { input: "lower at base\n", encoding: "utf8" }).trim();
  git(root, ["update-index", "--add", "--cacheinfo", `100644,${upper},Case.txt`,
    "--cacheinfo", `100644,${lower},case.txt`]);
  git(root, ["commit", "-qm", "both spellings at base"]);
  const created = gdd(root, ["goal", "start", "--title", "fold", "--slug", "fold-goal",
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  git(root, ["update-index", "--force-remove", "Case.txt", "case.txt"]);
  git(root, ["commit", "-qm", "the goal deletes both"]);
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001",
    "--changed", "Case.txt", "--changed", "case.txt"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds in the suite"]);
  recordDelta(root, created.goal_id);
  assert.equal(gdd(root, ["goal", "close", "--goal", created.goal_id]).ok, true);

  const outcome = refuse(root, created.goal_id);
  if (outcome.ok) {
    // Case-sensitive filesystem: they really are two files, and both must hold
    // their own base content.
    assert.equal(readFileSync(join(root, "Case.txt"), "utf8"), "UPPER at base\n");
    assert.equal(readFileSync(join(root, "case.txt"), "utf8"), "lower at base\n");
  } else {
    // Here they fold together, so one write would land on the other. Either
    // the per-path re-check catches it before the second write or the
    // post-write verification catches it after; what is never allowed is a
    // report claiming both were restored when the tree says otherwise.
    assert.ok(["working_tree_dirty", "reversal_unverified"].includes(outcome.code), JSON.stringify(outcome));
    assert.equal(outcome.details.rollback_failures.length, 0);
    // Rolled back to the state the goal left: the reversal wrote nothing that
    // survived, and neither spelling is present.
    assert.equal(existsSync(join(root, "Case.txt")), false);
    const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", created.goal_id, "goal.json"), "utf8"));
    assert.equal(goal.status, "satisfied");
  }
});


// verifies: B-99a078cb
test("a bracket in a filename is a filename, not a pathspec", () => {
  const root = repository();
  // `git log -- 'x[AB].txt'` matches xA.txt under default wildmatch, so the
  // reversal refused commit_spans_goals naming a commit that had never touched
  // the goal's path. validChangedPath refuses * and ? for exactly this reason;
  // [ is a legal filename character, so the pathspec is made literal instead.
  write(root, "xA.txt", "sibling\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add sibling"]);
  const goalId = goalThatChanged(root, "bracket-goal", { "x[AB].txt": "the goal's own file\n" });
  write(root, "xA.txt", "sibling edited after the goal\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "edit only the sibling"]);

  const outcome = refuse(root, goalId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(snapshot(root).has("x[AB].txt"), false);
  // The sibling the character class would have matched is untouched.
  assert.equal(readFileSync(join(root, "xA.txt"), "utf8"), "sibling edited after the goal\n");
});

// verifies: B-00a55e0b

/**
 * Round four. The suite had no test in which a second process touches the tree
 * while the command runs, and that absence is why the same defect shipped
 * twice: a refusal that writes is only visible when something else is writing
 * too. This one spawns the cancel and saves over a file the reversal has just
 * reverted, which is what an editor, formatter or watcher does.
 */
test("a rollback leaves alone a file somebody else wrote while it was running", async () => {
  const root = repository();
  // Several large files so the write loop takes long enough to interleave with.
  // The reversal fails because of the concurrent save, not because of the
  // read-only file — rmSync deletes a 0444 file quite happily.
  const paths = {};
  for (let index = 0; index < 8; index += 1) paths[`p${index}.bin`] = "x".repeat(1024 * 1024);
  paths["zz.txt"] = "goal wrote this\n";
  const goalId = goalThatChanged(root, "concurrent-goal", paths);
  chmodSync(join(root, "zz.txt"), 0o444);
  const precious = "PRECIOUS UNCOMMITTED EDIT, the only copy\n";
  const target = join(root, "p0.bin");

  const child = spawn(process.execPath, [controller, "--workspace", root, "--actor", "tester",
    "--now", "2026-08-24T12:00:00Z", "goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"], { encoding: "utf8" });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  // Save over p0.bin the moment the reversal has deleted it — from then on the
  // file on disk is this process's work, not the reversal's.
  let saved = false;
  const poll = setInterval(() => {
    if (saved || existsSync(target)) return;
    writeFileSync(target, precious);
    saved = true;
  }, 1);
  await new Promise((resolve) => child.on("close", resolve));
  clearInterval(poll);
  // Without this the whole test passes vacuously whenever the race is lost,
  // which is the failure mode that let two rounds of this defect ship green.
  assert.equal(saved, true, "the concurrent save never landed, so this proved nothing");

  const outcome = JSON.parse(out);
  assert.equal(outcome.ok, false, out);
  // Either the write fails or the post-write verification notices the file came
  // back; both remedies run the rollback, and that is what is under test.
  assert.ok(["reversal_failed", "reversal_unverified"].includes(outcome.code), out);
  {
    // The rollback must not put its own snapshot back over somebody else's
    // save. It says so rather than claiming the tree was simply put back.
    assert.equal(readFileSync(target, "utf8"), precious);
    // Somebody else's content is here and the rollback kept its hands off, which
    // is a different thing from a path the rollback declined to put back.
    assert.deepEqual(outcome.details.left_alone, ["p0.bin"]);
    assert.equal(outcome.details.left_at_base_commit, undefined);
  }
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goal.status, "satisfied");
});

// verifies: B-fdab280b
test("a sibling goal whose state parses but says nothing usable refuses", () => {
  const root = repository();
  const first = goalThatChanged(root, "usable-goal", { "lib/keep.mjs": "first version\n" });
  const second = goalThatChanged(root, "unusable-goal", { "lib/keep.mjs": "second version\n" });
  // Parseable is not usable. Each of these yields no nodes, so the sibling
  // looked like a goal claiming nothing rather than one that could not be read.
  for (const shape of ["[]", "42", '{"nodes":"x"}', "{}", "null"]) {
    writeFileSync(join(root, ".gdd/goals", second, "graph.json"), shape);
    const outcome = refuse(root, first);
    assert.equal(outcome.ok, false, `${shape}: ${JSON.stringify(outcome)}`);
    assert.equal(outcome.code, "goal_state_unreadable", `${shape}: ${JSON.stringify(outcome)}`);
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "second version\n");
  }
  // And a goal.json that parses to null refuses rather than throwing a
  // TypeError out of a command whose refusals are the safety mechanism.
  writeFileSync(join(root, ".gdd/goals", second, "graph.json"), '{"nodes":[]}');
  writeFileSync(join(root, ".gdd/goals", second, "goal.json"), "null");
  const outcome = refuse(root, first);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.code, "goal_state_unreadable");
});

// verifies: B-00a55e0b

/**
 * Round five. Both findings were raw crashes where a structured refusal was
 * promised — the command whose refusals *are* its safety mechanism dying with a
 * stack trace and an empty stdout, so a caller cannot tell a clean rollback
 * from a crash mid-write. Neither destroyed uncommitted content; both were
 * assumptions left undefended at the point of use.
 */

test("a directory appearing where a file was deleted does not crash the rollback", async () => {
  const root = repository();
  const paths = {};
  for (let index = 0; index < 8; index += 1) paths[`p${index}.bin`] = "x".repeat(1024 * 1024);
  paths["zz.txt"] = "goal wrote this\n";
  const goalId = goalThatChanged(root, "dirswap-goal", paths);
  const target = join(root, "p0.bin");

  const child = spawn(process.execPath, [controller, "--workspace", root, "--actor", "tester",
    "--now", "2026-08-24T12:00:00Z", "goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"], { encoding: "utf8" });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  // readBytesIfPresent is existsSync ? readFileSync : null, and existsSync is
  // true for a directory — so this threw EISDIR straight out of the rollback.
  // Answering "absent" instead would be worse: restoring absence is rmSync, and
  // the fix would delete the directory somebody had just created.
  let swapped = false;
  const poll = setInterval(() => {
    if (swapped || existsSync(target)) return;
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "inside.txt"), "not the reversal's\n");
    swapped = true;
  }, 1);
  await new Promise((resolve) => child.on("close", resolve));
  clearInterval(poll);
  assert.equal(swapped, true, "the directory swap never landed, so this proved nothing");

  // Structured JSON either way, never a stack trace.
  const outcome = JSON.parse(out);
  assert.equal(outcome.ok, false, out);
  assert.ok(["reversal_failed", "reversal_unverified"].includes(outcome.code), out);
  // The directory and its content are somebody else's; left alone, not deleted.
  assert.equal(readFileSync(join(target, "inside.txt"), "utf8"), "not the reversal's\n");
  assert.deepEqual(outcome.details.left_alone, ["p0.bin"]);
});

// verifies: B-fdab280b

test("a sibling graph holding a malformed node refuses rather than throwing", () => {
  const root = repository();
  const first = goalThatChanged(root, "shape-goal", { "lib/keep.mjs": "first version\n" });
  const second = goalThatChanged(root, "malformed-goal", { "lib/keep.mjs": "second version\n" });
  // The shape gate checked the container and handed the array straight to
  // sourceChangePaths, which dereferences node.type on every element. An array
  // holding a null is state that cannot be read, and it also claims fewer paths
  // than the goal really does — which is the under-reporting the gate exists
  // to stop, one layer in.
  for (const shape of ['{"nodes":[null]}', '{"nodes":[42]}', '{"nodes":["x"]}']) {
    writeFileSync(join(root, ".gdd/goals", second, "graph.json"), shape);
    const outcome = refuse(root, first);
    assert.equal(outcome.ok, false, `${shape}: ${JSON.stringify(outcome)}`);
    assert.equal(outcome.code, "goal_state_unreadable", `${shape}: ${JSON.stringify(outcome)}`);
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "second version\n");
  }
});

// verifies: B-00a55e0b

/**
 * Round five, specialist. Both of these are the rollback writing where the
 * write path would have refused — the same defect the previous two rounds were
 * about, one branch further out each time.
 */

test("the path whose write failed is compared too, not restored on faith", async () => {
  const root = repository();
  // Present at base so the reversal restores it: a delete would succeed, since
  // rmSync needs directory permission rather than file permission.
  write(root, "zz-locked/ro.txt", "base version\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add ro"]);
  const paths = {};
  const count = process.platform === "win32" ? 16 : 6;
  const chunk = "x".repeat((process.platform === "win32" ? 4 : 2) * 1024 * 1024);
  for (let index = 0; index < count; index += 1) paths[`p${index}.bin`] = chunk;
  paths["zz-locked/ro.txt"] = "goal version\n";
  const goalId = goalThatChanged(root, "inflight-goal", paths);
  // Its write fails before a byte lands — so this path is not "mid-write", it
  // is untouched, and restoring it on faith overwrites whatever arrived there
  // during the rollback of everything before it.
  const lock = win32LockDir(join(root, "zz-locked"));
  const precious = "PRECIOUS UNCOMMITTED EDIT, the only copy\n";
  const watched = join(root, "p0.bin");
  const inflight = join(root, "zz-locked/ro.txt");

  const child = spawn(process.execPath, [controller, "--workspace", root, "--actor", "tester",
    "--now", "2026-08-24T12:00:00Z", "goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"], { encoding: "utf8", env: { ...process.env, ...lock.env } });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  // p0.bin reappears only inside the rollback, so saving once it is back proves
  // the save landed after the failed write, during putBack.
  let deleted = false;
  let saved = false;
  const poll = setInterval(() => {
    if (!deleted) { deleted = !existsSync(watched); return; }
    if (saved || !existsSync(watched)) return;
    // Unlink and recreate, which is how many editors save. The reversal has
    // already failed on this path by the time p0.bin comes back, so unlocking
    // the directory cannot race its write — it only lets the save land during
    // the rollback, which is the window under test.
    lock.unlock();
    rmSync(inflight, { force: true });
    writeFileSync(inflight, precious);
    saved = true;
  }, 1);
  await new Promise((resolve) => child.on("close", resolve));
  clearInterval(poll);
  assert.equal(saved, true, "the save never landed during the rollback, so this proved nothing");

  const outcome = JSON.parse(out);
  assert.equal(outcome.ok, false, out);
  assert.equal(outcome.code, "reversal_failed");
  assert.equal(readFileSync(inflight, "utf8"), precious);
  assert.deepEqual(outcome.details.left_alone, ["zz-locked/ro.txt"]);
});

// verifies: B-96a28e71, B-00a55e0b
test("the rollback will not write through a hard link either", async () => {
  const root = repository();
  const store = fixtureDir("gdd-store-");
  const blob = join(store, "sha256-abcdef");
  writeFileSync(blob, "// governs: none\noriginal\n");
  write(root, "locked/ro.txt", "base version\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add ro"]);
  const goalId = goalThatChanged(root, "linkback-goal",
    { "lib/keep.mjs": "changed by the goal\n", "locked/ro.txt": "goal version\n" });
  // Restored, not deleted, so its write is what fails and triggers the rollback.
  const lock = win32LockDir(join(root, "locked"));
  const target = join(root, "lib/keep.mjs");

  const child = spawn(process.execPath, [controller, "--workspace", root, "--actor", "tester",
    "--now", "2026-08-24T12:00:00Z", "goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"], { encoding: "utf8", env: { ...process.env, ...lock.env } });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  // Link the store blob over the restored file — what a store-linking install or
  // a `cp -al` snapshot does. Same inode, same bytes, so the rollback's content
  // comparison passes by construction and the write goes through to the store.
  let linked = false;
  const poll = setInterval(() => {
    if (linked || readBytesOrNull(target) !== "// governs: none\noriginal\n") return;
    rmSync(target, { force: true });
    linkSync(blob, target);
    linked = true;
  }, 1);
  try {
    await new Promise((resolve) => child.on("close", resolve));
  } finally {
    lock.unlock();
  }
  clearInterval(poll);
  assert.equal(linked, true, "the hard link never landed, so this proved nothing");

  const outcome = JSON.parse(out);
  assert.equal(outcome.ok, false, out);
  assert.equal(outcome.code, "reversal_failed");
  // The store entry lives outside the repository and git has never held it.
  assert.equal(readFileSync(blob, "utf8"), "// governs: none\noriginal\n");
  // Declining to write is not the same as finding somebody else's work. This
  // path is sitting at the base commit with the goal's work out of the tree,
  // and the report has to say that rather than call it left alone.
  assert.deepEqual(outcome.details.left_at_base_commit, ["lib/keep.mjs"]);
  assert.deepEqual(outcome.details.left_alone, []);
  assert.match(outcome.message, /git --literal-pathspecs checkout HEAD -- 'lib\/keep\.mjs'/);
});

// verifies: B-00a55e0b
test("a transaction that fails after the tree was written says what happened to it", () => {
  const root = repository();
  const goalId = goalThatChanged(root, "commitfail-goal",
    { "lib/keep.mjs": "changed by the goal\n", "lib/added.mjs": "// governs: none\nnew file\n" });
  // The event log cannot be appended to, so the transaction fails after apply()
  // has already written and rolled back. This used to exit 2 with a raw Node
  // stack on stderr and an empty stdout — the one thing this command must not
  // do, since a caller cannot then tell a clean rollback from a crash mid-write.
  chmodSync(join(root, ".gdd/goals", goalId, "events.jsonl"), 0o444);
  try {
    const outcome = refuse(root, goalId);
    assert.equal(outcome.ok, false, JSON.stringify(outcome));
    assert.equal(outcome.code, "cancel_failed");
    assert.match(outcome.message, /working tree was put back/);
    assert.deepEqual(outcome.details.rollback_failures, []);
    // Put back means put back: both files as the goal left them, goal unchanged.
    assert.equal(readFileSync(join(root, "lib/keep.mjs"), "utf8"), "changed by the goal\n");
    assert.equal(readFileSync(join(root, "lib/added.mjs"), "utf8"), "// governs: none\nnew file\n");
    const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
    assert.equal(goal.status, "satisfied");
  } finally {
    chmodSync(join(root, ".gdd/goals", goalId, "events.jsonl"), 0o644);
  }
});

/** Inject one failure after restoring lib paths, replacing their parent inode. */
function restorationCommandFailure(root, goalId, boundary) {
  const preload = join(root, "restoration-fault.mjs");
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const boundary = ${JSON.stringify(boundary)};
const parent = ${JSON.stringify(join(root, "lib"))};
const events = fs.realpathSync(${JSON.stringify(join(root, ".gdd/goals", goalId, "events.jsonl"))});
let fired = false;
function failAfterParentChange() {
  fired = true;
  fs.renameSync(parent, parent + '-old');
  fs.mkdirSync(parent);
  fs.cpSync(parent + '-old', parent, { recursive: true });
  throw new Error('injected restoration parent change');
}
const write = fs.writeFileSync;
fs.writeFileSync = function(path, ...args) {
  if (!fired && boundary === 'transaction' && /[/\\\\]events\\.jsonl$/.test(String(path))
    && fs.realpathSync(String(path)) === events) failAfterParentChange();
  if (!fired && boundary === 'write' && /[/\\\\]\\.gdd-reversal-/.test(String(path))
    && !/[/\\\\]lib[/\\\\]/.test(String(path))) failAfterParentChange();
  return write.call(this, path, ...args);
};
syncBuiltinESMExports();
`);
  const result = spawnSync(process.execPath, [controller, "--workspace", root,
    "--now", "2026-08-24T12:00:00Z", "goal", "cancel", "--goal", goalId,
    "--approved-by", "fixture-author", "--reason", "disposable restoration verification"], {
    encoding: "utf8", env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

// verifies: B-00a55e0b
for (const boundary of ["write", "transaction"]) {
  for (const names of [
    ["keep.mjs"],
    ["keep space.mjs"],
    ["keep'quote.mjs"],
    ["keep$RESTORATION_EXPANSION.mjs"],
    ["[ab].mjs"],
    ["keep$(touch DOLLAR_EXPANDED).mjs", "keep`touch BACKTICK_EXPANDED`.mjs"],
    ["first space.mjs", "second'quote.mjs", "third$RESTORATION_EXPANSION.mjs"],
  ]) {
    test(`${boundary} rollback restoration command executes literal paths: ${names.join(", ")}`, () => {
      const root = repository();
      const paths = names.map(name => `lib/${name}`);
      for (const path of paths) write(root, path, `// governs: none\nbase bytes for ${path}\n`);
      write(root, "lib/a.mjs", "// governs: none\ntracked pathspec sibling\n");
      write(root, "zz.txt", "base sibling\n");
      git(root, ["add", "-A"]);
      git(root, ["commit", "-qm", "restoration base"]);
      const goalBytes = Object.fromEntries(paths.map(path => [path, `// governs: none\ngoal bytes for ${path}\n`]));
      const goalId = goalThatChanged(root, "restoration-command", { ...goalBytes, "zz.txt": "goal sibling\n" });
      const before = ["goal.json", "graph.json", "goal.md", "events.jsonl"].map(name =>
        [name, readFileSync(join(root, ".gdd/goals", goalId, name))]);
      const outcome = restorationCommandFailure(root, goalId, boundary);
      assert.equal(outcome.code, boundary === "write" ? "reversal_failed" : "cancel_failed", JSON.stringify(outcome));
      assert.match(outcome.message, /injected restoration parent change/);
      assert.deepEqual(outcome.details.left_at_base_commit, [...paths].sort());
      assert.deepEqual(outcome.details.left_alone, []);
      assert.deepEqual(outcome.details.rollback_failures, []);
      assert.equal(readFileSync(join(root, "zz.txt"), "utf8"), "goal sibling\n");
      for (const [name, bytes] of before) assert.deepEqual(readFileSync(join(root, ".gdd/goals", goalId, name)), bytes);
      for (const path of paths) assert.equal(readFileSync(join(root, path), "utf8"), `// governs: none\nbase bytes for ${path}\n`);
      write(root, "lib/a.mjs", "local sibling must survive restoration\n");
      const command = outcome.message.match(/restore with (git --literal-pathspecs checkout HEAD -- .*?)(?:, and the goal is unchanged)?$/)?.[1];
      assert.ok(command, outcome.message);
      const shell = testShell(command);
      const restore = spawnSync(shell.file, shell.args, {
        cwd: root, encoding: "utf8", env: { ...process.env, RESTORATION_EXPANSION: "WRONG_PATH" },
      });
      assert.equal(restore.status, 0, `${command}\n${restore.stderr}`);
      for (const path of paths) assert.equal(readFileSync(join(root, path), "utf8"), goalBytes[path]);
      assert.equal(existsSync(join(root, "DOLLAR_EXPANDED")), false);
      assert.equal(existsSync(join(root, "BACKTICK_EXPANDED")), false);
      assert.equal(readFileSync(join(root, "lib/untouched.mjs"), "utf8"), "never mine\n");
      assert.equal(readFileSync(join(root, "lib/a.mjs"), "utf8"), "local sibling must survive restoration\n");
    });
  }
}

// verifies: B-96a28e71

test("a hard link arriving between the check and the write is not written through", async () => {
  const root = repository();
  const store = fixtureDir("gdd-store-");
  const only = join(store, "the-only-copy.txt");
  const precious = "THE ONLY COPY. Not in git, not in any repository.\n";
  writeFileSync(only, precious);
  // The forward write path carried the same exposure the rollback was fixed
  // for: canonicalTarget checks nlink, then two git subprocesses run, then the
  // whole file is read — and only then did writeFileSync open the target by
  // name a second time. A link landing in that gap went through the shared
  // inode. The window grew with the size of the content, so a large file makes
  // it reliable rather than one-in-twenty.
  const big = "b".repeat(60 * 1024 * 1024);
  write(root, "a.txt", "a at base\n");
  write(root, "big.bin", "big at base\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "add both"]);
  const goalId = goalThatChanged(root, "forwardrace-goal", { "a.txt": "a changed\n", "big.bin": big });

  const child = spawn(process.execPath, [controller, "--workspace", root, "--actor", "tester",
    "--now", "2026-08-24T12:00:00Z", "goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"], { encoding: "utf8" });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  // a.txt sorts first, so its restore is the starting gun: the link then lands
  // while big.bin is being read, after its checks have already passed.
  let linked = false;
  const swapBig = () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(join(root, "big.bin"), { force: true }); linkSync(only, join(root, "big.bin")); return; }
      catch (err) { if (err.code !== "EBUSY" && err.code !== "EPERM") throw err; }
    }
  };
  const check = () => {
    if (linked || readBytesOrNull(join(root, "a.txt")) !== "a at base\n") return;
    linked = true;
    // Far enough after the gun that big.bin's own checks have already cleared
    // it — two git subprocesses — and its content is being read.
    setTimeout(swapBig, 30);
  };
  let watcher = null;
  try { watcher = watch(root, check); } catch {}
  const poll = setInterval(check, 1);
  try {
    await new Promise((resolve) => child.on("close", resolve));
  } finally {
    clearInterval(poll);
    watcher?.close();
  }
  assert.equal(linked, true, "the hard link never landed, so this proved nothing");

  // Whatever the command decided, the file outside the repository — which git
  // has never held and nothing else has a copy of — must be untouched.
  assert.equal(readFileSync(only, "utf8"), precious);
});


/**
 * Renaming closed the final path component. These are the segments above it:
 * `mkdir`, the temp write and the unlink all name the path, and the kernel
 * re-resolves every parent at each call, so a symlink dropped over a parent
 * directory after the checks had passed was followed. All three destroyed files
 * that had never been in any repository, and the command reported success.
 */

/** Drive a goal to satisfied, recording paths, without committing through helpers. */
function goalOverSub(root, slug, files) {
  const created = gdd(root, ["goal", "start", "--title", slug, "--slug", slug,
    "--outcome", "An outcome that is observable in production", "--success", "It responds"]);
  assert.equal(created.ok, true, JSON.stringify(created));
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", `${slug} work`]);
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001",
    ...Object.keys(files).flatMap((path) => ["--changed", path])]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "responds in the suite"]);
  recordDelta(root, created.goal_id);
  assert.equal(gdd(root, ["goal", "close", "--goal", created.goal_id]).ok, true);
  return created.goal_id;
}


/** Swap `sub/` for a symlink to `victimDir` once `a.txt` has been restored. */
async function raceParentSwap(root, goalId, victimDir, prepare) {
  const child = spawn(process.execPath, [controller, "--workspace", root, "--actor", "tester",
    "--now", "2026-08-24T12:00:00Z", "goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"], { encoding: "utf8" });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  let swapped = false;
  let exited = false;
  child.on("close", () => { exited = true; });
  const trySwap = () => {
    try {
      prepare();
      symlinkSync(victimDir, join(root, "sub"), process.platform === "win32" ? "junction" : "dir");
    } catch (err) {
      if ((err.code === "EPERM" || err.code === "EBUSY") && !exited) setTimeout(trySwap, 2);
      else if (!exited) throw err;
    }
  };
  const check = () => {
    if (swapped || readBytesOrNull(join(root, "a.txt")) !== "a at base\n") return;
    swapped = true;
    // After a.txt's restore is the gun; 30ms puts the swap past the next path's
    // own checks, which is the window rename does not cover.
    setTimeout(trySwap, 30);
  };
  let watcher = null;
  try { watcher = watch(root, check); } catch {}
  const poll = setInterval(check, 1);
  try {
    await new Promise((resolve) => child.on("close", resolve));
  } finally {
    clearInterval(poll);
    watcher?.close();
  }
  assert.equal(swapped, true, "the parent swap never landed, so this proved nothing");
  return JSON.parse(out);
}

// verifies: B-96a28e71

test("a delete does not unlink through a parent that became a symlink", async () => {
  const root = repository();
  const victimDir = fixtureDir("gdd-victim-");
  const victim = join(victimDir, "added.bin");
  const precious = "THE ONLY COPY. Never in any repository.\n";
  writeFileSync(victim, precious);
  write(root, "a.txt", "a at base\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);
  // The goal added sub/added.bin, so reversal deletes it. rmSync names the path
  // like everything else — the claim that a delete never writes through a name
  // was true of a link on the file and false of a link on its directory.
  const goalId = goalOverSub(root, "parentdel-goal",
    { "a.txt": "a changed\n", "sub/added.bin": "y".repeat(50 * 1024 * 1024) });

  const outcome = await raceParentSwap(root, goalId, victimDir,
    () => renameSync(join(root, "sub"), join(root, "sub.bak")));
  assert.equal(existsSync(victim), true, `the file outside the repository was unlinked: ${JSON.stringify(outcome)}`);
  assert.equal(readFileSync(victim, "utf8"), precious);
});

// verifies: B-96a28e71

test("a restore does not write through a parent that became a symlink", async () => {
  const root = repository();
  const victimDir = fixtureDir("gdd-victim-");
  const victim = join(victimDir, "keep.bin");
  const precious = "THE ONLY COPY. Not in git, not in any repository.\n";
  writeFileSync(victim, precious);
  write(root, "a.txt", "a at base\n");
  write(root, "sub/keep.bin", "keep at base\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "base"]);
  const goalId = goalOverSub(root, "parentres-goal",
    { "a.txt": "a changed\n", "sub/keep.bin": "z".repeat(50 * 1024 * 1024) });

  const outcome = await raceParentSwap(root, goalId, victimDir,
    () => renameSync(join(root, "sub"), join(root, "sub.bak")));
  assert.equal(readFileSync(victim, "utf8"), precious,
    `the file outside the repository was overwritten: ${JSON.stringify(outcome)}`);
});

/**
 * The third shape Grok reproduced — a parent that does not exist yet, with
 * `ln -s` dropped where the reversal is about to recreate it — is closed by
 * `makeParentDirectories`: each component is created singly and then checked,
 * where `mkdirSync(..., { recursive: true })` was satisfied by a symlink
 * pointing at a directory. It is not covered by a test here. Its window is the
 * gap between one path's re-check and its own `mkdir`, with no file read or git
 * call inside it to widen it, and every attempt to land a swap there either
 * arrived early — where the re-check catches it, unfixed as well as fixed — or
 * not at all. A test that passes against the broken commit proves nothing, and
 * two of those have already shipped in this suite.
 */
