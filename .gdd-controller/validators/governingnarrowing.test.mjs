// Process designer: Rodney Willis
// WORK-0006: `gdd status` and `gdd next` compute `governing_behaviors`
// through the same per-path narrowing `goal close` applies at close, for
// paths recorded on `source_change` nodes -- see .gdd/plans/2026-09-every-
// behavior-anchored-and-consistent-and-close.md section "S7 -- status and
// next narrow too". A `scope.in`-only path (nothing recorded as changed yet)
// stays at file grain, because there is no diff yet for a narrowing to run
// over. Unlike `goal close`, this is a projection: a genuine git failure
// narrowing a source_change path falls back to file grain for that path
// instead of refusing.
//
// Every declaration in the fixture files below carries `// governs: <id>` or
// `// governs: none`, so `goal close` reaches its overlap check rather than
// refusing on an unclassified declaration -- a concern of the concurrent
// close-time anchor work, not of this test, but its fixtures still have to
// satisfy it to exercise close at all.
import { fixtureDir } from "./fixture-temp.mjs";
import { removeGitObject } from "../test-support/git-object-fixture.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { recordChangeDirectly } from "./recorded-change-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|narrowing fixtures create goals only to report governing behaviors"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/* ------------------------------------------------------- shared fixtures */

function initRepo(prefix) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  return workspace;
}

function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
  return execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function gdd(workspace, args, { now = "2026-09-11T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/**
 * A goal ready to close on its one criterion, rooted at a fresh
 * `--from-defect` behavior so the root check never gets in the way of the
 * overlap questions these tests actually care about.
 */
function startGoal(workspace, slug, extra = []) {
  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour for a --from-defect root (${slug}).`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", defectRoot.behavior_id, ...extra]);
  assert.equal(started.ok, true, JSON.stringify(started));
  gdd(workspace, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  return { goalId: started.goal_id, defectRoot };
}

/** Resolve the `--from-defect` root and record certification, so `goal close` can reach the overlap check. */
function readyToClose(workspace, goalId, defectRoot) {
  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
}

/**
 * One workspace shared by (a), (b) and (e): two behaviors anchored to
 * src/a.mjs, one on the declaration that changes and one on a declaration
 * that does not and is never reached from it, so S4's narrowing keeps the
 * first and drops the second.
 */
function narrowedFixture(prefix, slug) {
  const workspace = initRepo(prefix);
  gdd(workspace, ["init"]);

  const kept = gdd(workspace, ["behavior", "capture",
    "--statement", "changedFn returns a fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(kept.ok, true, JSON.stringify(kept));
  const narrowedAway = gdd(workspace, ["behavior", "capture",
    "--statement", "unrelated returns a fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(narrowedAway.ok, true, JSON.stringify(narrowedAway));

  write(workspace, "src/a.mjs", [
    `// governs: ${kept.behavior_id}`,
    "function changedFn() { return 1; }",
    `// governs: ${narrowedAway.behavior_id}`,
    "function unrelated() { return 2; }",
    "",
  ].join("\n"));
  const base = commit(workspace, "init source");

  const { goalId, defectRoot } = startGoal(workspace, slug);
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, base, "the goal did not record this repository's HEAD as its base_commit");

  // The one-function change: only changedFn's text differs from base.
  write(workspace, "src/a.mjs", [
    `// governs: ${kept.behavior_id}`,
    "function changedFn() { return 100; }",
    `// governs: ${narrowedAway.behavior_id}`,
    "function unrelated() { return 2; }",
    "",
  ].join("\n"));
  gdd(workspace, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  // Committed after work done: a committed change is in the derived changed
  // set, so work done would ask about the kept behavior before close does.
  gdd(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  commit(workspace, "change changedFn");
  recordChangeDirectly(gdd, workspace, goalId, "WORK-0001", ["src/a.mjs"]);

  return { workspace, goalId, defectRoot, kept, narrowedAway, base };
}

/** The rows of a `status --full`/`next --full` answer, each with its grain row's path and grain lifted beside it. */
function grainedRows(result) {
  return (result.governing_behaviors || []).map((row) => ({ ...row, path: row.grain.path, grain: row.grain.grain }));
}

/* ------------------------------------------------------------------ (a) */

// verifies: B-88029476
test("status's governing_behaviors for a one-function change lists only the kept set", () => {
  const { workspace, goalId, kept, narrowedAway } = narrowedFixture("gdd-governing-a-", "governing-narrow-status");

  const status = gdd(workspace, ["status", "--goal", goalId, "--full"]);
  assert.equal(status.ok, true, JSON.stringify(status));
  const ids = grainedRows(status).map((row) => row.behavior_id).sort();
  assert.deepEqual(ids, [kept.behavior_id]);
  assert.notEqual(ids.includes(narrowedAway.behavior_id), true);

  const row = grainedRows(status).find((item) => item.behavior_id === kept.behavior_id);
  assert.equal(row.path, "src/a.mjs");
  assert.equal(row.grain, "declaration");

  // Each row carries its statement and the grain detail.
  const fullRow = status.governing_behaviors.find((item) => item.behavior_id === kept.behavior_id);
  assert.equal(fullRow.statement, "changedFn returns a fixed value.");
  assert.equal(fullRow.grain.path, "src/a.mjs");
  assert.equal(fullRow.grain.grain, "declaration");
  assert.deepEqual(fullRow.grain.affected, ["function changedFn"]);
  assert.equal(fullRow.grain.per_file, 2);
  assert.equal(fullRow.grain.asked, 1);
});

/* ------------------------------------------------------------------ (b) */

// verifies: B-88029476
test("the set status reports (minus defect-carrying behaviors) equals the set goal close asks about", () => {
  const { workspace, goalId, defectRoot, kept, narrowedAway } = narrowedFixture("gdd-governing-b-", "governing-narrow-parity");
  readyToClose(workspace, goalId, defectRoot);

  const status = gdd(workspace, ["status", "--goal", goalId, "--full"]);
  assert.equal(status.ok, true, JSON.stringify(status));
  const statusIds = grainedRows(status)
    .filter((row) => row.behavior_id !== defectRoot.behavior_id)
    .map((row) => row.behavior_id).sort();

  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_overlap_unaddressed");
  const closeIds = blocked.details.unaddressed.map((row) => row.behavior_id).sort();

  assert.deepEqual(statusIds, closeIds);
  assert.deepEqual(statusIds, [kept.behavior_id]);
  assert.notEqual(statusIds.includes(narrowedAway.behavior_id), true);
});

/* ------------------------------------------------------------------ (c) */

// verifies: B-88029476
test("a scope.in-only path stays per-file", () => {
  const workspace = initRepo("gdd-governing-c-");
  gdd(workspace, ["init"]);

  const behavior = gdd(workspace, ["behavior", "capture",
    "--statement", "The limiter counts requests per client IP.",
    "--applies-to", "src/limiter.ts"]);
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  write(workspace, "src/limiter.ts", "// governs: none\nfunction limit() { return true; }\n");
  commit(workspace, "init source");

  const { goalId } = startGoal(workspace, "governing-scope-only", ["--in", "src/limiter.ts"]);

  const status = gdd(workspace, ["status", "--goal", goalId, "--full"]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.deepEqual(grainedRows(status).map((row) => row.behavior_id), [behavior.behavior_id]);
  const row = grainedRows(status)[0];
  assert.equal(row.grain, "file");
  assert.equal(row.path, "src/limiter.ts");
  const full = status.governing_behaviors[0];
  assert.equal(full.grain.grain, "file");
  assert.equal(full.grain.reason, "scope_in");
  assert.equal(full.grain.path, "src/limiter.ts");
});

/* ------------------------------------------------------------------ (d) */

// verifies: B-88029476
test("a simulated git failure on a recorded path does not make status refuse", () => {
  const { workspace, goalId, base, kept, narrowedAway } = narrowedFixture("gdd-governing-d-", "governing-narrow-gitfail");

  // Remove the blob src/a.mjs held at base_commit, the same way
  // validators/narrowing.test.mjs proves a genuine git failure is never
  // folded into added_file/deleted_file: `git show <base>:<path>` then fails
  // with "bad object", not one of the "does not exist" messages that mean
  // absence.
  const blob = execFileSync("git", ["-C", workspace, "rev-parse", `${base}:src/a.mjs`], { encoding: "utf8" }).trim();
  removeGitObject(workspace, blob);

  const status = gdd(workspace, ["status", "--goal", goalId, "--full"]);
  assert.equal(status.ok, true, JSON.stringify(status));
  const ids = grainedRows(status).map((row) => row.behavior_id).sort();
  // The fallback is per-file: narrowing never ran, so nothing was narrowed
  // away -- both behaviors anchored to src/a.mjs are kept.
  assert.deepEqual(ids, [kept.behavior_id, narrowedAway.behavior_id].sort());
  for (const row of status.governing_behaviors) {
    assert.equal(row.grain.grain, "file");
    assert.equal(row.grain.reason, "git_failed");
    assert.equal(row.grain.path, "src/a.mjs");
  }

  const next = gdd(workspace, ["next", "--goal", goalId]);
  assert.equal(next.ok, true, JSON.stringify(next));
});

/* ------------------------------------------------------------------ (e) */

// verifies: B-88029476
test("next carries the same governing_behaviors rows as status", () => {
  const { workspace, goalId } = narrowedFixture("gdd-governing-e-", "governing-narrow-next");

  const status = gdd(workspace, ["status", "--goal", goalId]);
  assert.equal(status.ok, true, JSON.stringify(status));
  const next = gdd(workspace, ["next", "--goal", goalId]);
  assert.equal(next.ok, true, JSON.stringify(next));

  // By default both answer the number of rows.
  assert.equal(next.governing_behaviors, status.counts.governing_behaviors);
  // status names next rather than nesting it, from the same selection.
  assert.deepEqual(status.next, { action: next.action, node_ids: next.node_ids, human_authorization_required: next.human_authorization_required });
  assert.deepEqual(gdd(workspace, ["next", "--goal", goalId, "--full"]).governing_behaviors,
    gdd(workspace, ["status", "--goal", goalId, "--full"]).governing_behaviors);
});

/* ------------------------------------------------------------------ (f) */

// An end-to-end read of the two addition labels: a behavior filed against an
// unchanged file is pulled in by a `// verifies:` anchor on a changed test
// declaration, and another by an open conflict with a behavior already in the
// set. Removing `added_by` from `governingBehaviors` must fail here.
// verifies: B-88029476
test("status and next label each addition under --full", () => {
  const workspace = initRepo("gdd-governing-f-");
  gdd(workspace, ["init"]);

  const kept = gdd(workspace, ["behavior", "capture",
    "--statement", "changedFn returns a fixed value.", "--applies-to", "src/a.mjs"]);
  assert.equal(kept.ok, true, JSON.stringify(kept));
  const verified = gdd(workspace, ["behavior", "capture",
    "--statement", "The other module exposes one entry point.", "--applies-to", "src/other.mjs"]);
  assert.equal(verified.ok, true, JSON.stringify(verified));
  const conflicting = gdd(workspace, ["behavior", "capture",
    "--statement", "changedFn returns a value that varies by caller.", "--applies-to", "src/other.mjs"]);
  assert.equal(conflicting.ok, true, JSON.stringify(conflicting));

  const source = (value) => [`// governs: ${kept.behavior_id}`, `function changedFn() { return ${value}; }`, ""].join("\n");
  const suite = (assertion) => [
    "// governs: none",
    `test("changedFn is fixed", () => {`,
    `  // verifies: ${verified.behavior_id}`,
    `  ${assertion}();`,
    "});",
    "",
  ].join("\n");
  write(workspace, "src/a.mjs", source(1));
  write(workspace, "src/other.mjs", "// governs: none\nfunction other() { return 3; }\n");
  write(workspace, "test/a.test.mjs", suite("assertSomething"));
  commit(workspace, "init source");

  const { goalId } = startGoal(workspace, "governing-additions");
  write(workspace, "src/a.mjs", source(100));
  write(workspace, "test/a.test.mjs", suite("assertSomethingRevised"));
  commit(workspace, "change changedFn and its test");
  gdd(workspace, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  recordChangeDirectly(gdd, workspace, goalId, "WORK-0001", ["src/a.mjs", "test/a.test.mjs"]);

  const conflict = gdd(workspace, ["behavior", "report-conflict", "--behavior", conflicting.behavior_id,
    "--with", kept.behavior_id, "--kind", "contradiction", "--goal", goalId,
    "--report", "One says changedFn is fixed, the other says it varies by caller; both cannot hold."]);
  assert.equal(conflict.ok, true, JSON.stringify(conflict));

  const expected = new Map([
    [kept.behavior_id, undefined],
    [verified.behavior_id, "verified_by_changed_test"],
    [conflicting.behavior_id, "in_conflict_with"],
  ]);
  for (const command of ["status", "next"]) {
    const full = gdd(workspace, [command, "--goal", goalId, "--full"]);
    assert.equal(full.ok, true, JSON.stringify(full));
    const fullRows = new Map(full.governing_behaviors.map((row) => [row.behavior_id, row.added_by]));
    for (const [id, label] of expected) {
      assert.ok(fullRows.has(id), `${command} --full dropped ${id}`);
      assert.equal(fullRows.get(id), label, `${command} --full label for ${id}`);
    }
  }
});
