// Process designer: Rodney Willis
// WORK-0003: declarationGrain reads the committed HEAD, and goal close
// refuses head_not_committed when a changed path differs from that commit.
// The refusal names each path and lists no behaviors. .gdd/ is the
// controller's own state and is not part of the comparison.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as narrowing from "../lib/narrowing.mjs";

const { declarationGrain } = narrowing;

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|head commit fixtures create goals only to close them"];

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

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

function gdd(workspace, args, { now = "2026-10-23T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args, false);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/** A goal that can close once its changed paths match HEAD. */
function readyGoal(slug) {
  const workspace = initRepo(`gdd-head-${slug}-`);
  gdd(workspace, ["init"]);
  const anchored = gdd(workspace, ["behavior", "capture",
    "--statement", "changedFn returns a fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(anchored.ok, true, JSON.stringify(anchored));
  write(workspace, "src/a.mjs", `// governs: ${anchored.behavior_id}\nfunction changedFn() { return 1; }\n`);
  write(workspace, "src/b.mjs", "// governs: none\nfunction other() { return 1; }\n");
  const base = commit(workspace, "init source");
  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour for the ${slug} root.`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", defectRoot.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, base);
  gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
  const delta = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", `${slug} establishes something about src/a.mjs.`,
    "--applies-to", "src/a.mjs",
    "--file-grain", "src/a.mjs|this fixture records a delta so the committed close is not refused for having none"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  return { workspace, goalId, anchored };
}

function closeArgs(goalId, paths, behaviorId) {
  return ["goal", "close", "--goal", goalId,
    ...paths.flatMap((path) => ["--changed", path]),
    "--unaffected", `${behaviorId}|the committed text is what close judges`,
    "--statement-read", `${behaviorId}|the sentence still holds against the committed declaration`];
}

// verifies: B-6dc34a72
test("declarationGrain: an uncommitted rewrite is invisible, and head source worktree still sees it", () => {
  const workspace = initRepo("gdd-head-grain-");
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 100; }\nfunction b() { return 2; }\n");

  const atHead = declarationGrain(workspace, base, "a.mjs");
  assert.equal(atHead.grain, "declaration");
  assert.deepEqual(atHead.changed, []);

  const atWorktree = declarationGrain(workspace, base, "a.mjs", "worktree");
  assert.equal(atWorktree.grain, "declaration");
  assert.deepEqual(atWorktree.changed, ["function a"]);
});

// verifies: B-6dc34a72
test("declarationGrain: an unrecognized head source refuses invalid_value", () => {
  const workspace = initRepo("gdd-head-source-");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  const base = commit(workspace, "init");
  assert.throws(
    () => declarationGrain(workspace, base, "a.mjs", "sideways"),
    (error) => error.code === "invalid_value",
  );
});

// verifies: B-6dc34a72, B-2eb7f810
test("declarationGrain: a later commit is not served from a cache keyed only as HEAD", () => {
  const workspace = initRepo("gdd-head-cache-");
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 100; }\nfunction b() { return 2; }\n");
  commit(workspace, "change a");
  const first = declarationGrain(workspace, base, "a.mjs");
  assert.deepEqual(first.changed, ["function a"]);

  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 200; }\n");
  commit(workspace, "change b");
  const second = declarationGrain(workspace, base, "a.mjs");
  assert.equal(second.grain, "declaration");
  assert.deepEqual(second.changed, ["function b"]);
});

// verifies: B-27cb7a86
test("goal close: an uncommitted edit refuses head_not_committed and lists no behaviors; the same close succeeds after commit", () => {
  const { workspace, goalId, anchored } = readyGoal("head-refuse");
  write(workspace, "src/a.mjs", `// governs: ${anchored.behavior_id}\nfunction changedFn() { return 100; }\n`);
  const args = closeArgs(goalId, ["src/a.mjs"], anchored.behavior_id);

  const blocked = gdd(workspace, args);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "head_not_committed");
  assert.deepEqual(blocked.details.paths, ["src/a.mjs"]);
  assert.equal(blocked.details.unaddressed, undefined);
  assert.equal(blocked.details.behaviors, undefined);
  assert.equal(blocked.details.grain, undefined);
  assert.equal(JSON.stringify(blocked).includes(anchored.behavior_id), false);
  const attempt = JSON.parse(readFileSync(join(workspace, blocked.details.attempt_record), "utf8"));
  assert.equal(attempt.code, "head_not_committed");
  assert.deepEqual(attempt.overlap_ids, []);
  assert.equal(JSON.stringify(attempt).includes(anchored.behavior_id), false);

  commit(workspace, "commit the edit");
  const closed = gdd(workspace, args);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-27cb7a86
test("goal close: a dirty changed path is named and a clean changed path is not", () => {
  const { workspace, goalId, anchored } = readyGoal("head-one-of-two");
  write(workspace, "src/a.mjs", `// governs: ${anchored.behavior_id}\nfunction changedFn() { return 100; }\n`);
  commit(workspace, "commit a");
  write(workspace, "src/b.mjs", "// governs: none\nfunction other() { return 2; }\n");

  const blocked = gdd(workspace, closeArgs(goalId, ["src/a.mjs", "src/b.mjs"], anchored.behavior_id));
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "head_not_committed");
  assert.deepEqual(blocked.details.paths, ["src/b.mjs"]);
  assert.equal(blocked.details.unaddressed, undefined);
  assert.equal(JSON.stringify(blocked).includes(anchored.behavior_id), false);
});

// verifies: B-27cb7a86
test("goal close: a dirty path that was not changed, and dirty controller state, do not refuse head_not_committed", () => {
  const { workspace, goalId, anchored } = readyGoal("head-other-dirty");
  write(workspace, "src/a.mjs", `// governs: ${anchored.behavior_id}\nfunction changedFn() { return 100; }\n`);
  commit(workspace, "commit the changed path");
  write(workspace, "src/unrelated.mjs", "// governs: none\nfunction extra() { return 1; }\n");
  write(workspace, ".gdd/close-attempts/not-a-record.txt", "controller bookkeeping\n");

  const closed = gdd(workspace, closeArgs(goalId, ["src/a.mjs"], anchored.behavior_id));
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.notEqual(closed.code, "head_not_committed");
});

// verifies: B-27cb7a86
test("parsePorcelainStatus: an unrecognized entry refuses git_failed, and known entries keep changed-path order", () => {
  assert.equal(typeof narrowing.parsePorcelainStatus, "function");
  assert.throws(
    () => narrowing.parsePorcelainStatus("X  foo\0", ["foo"]),
    (error) => error.code === "git_failed",
  );
  assert.throws(
    () => narrowing.parsePorcelainStatus("??no-space\0", ["foo"]),
    (error) => error.code === "git_failed",
  );
  assert.throws(
    () => narrowing.parsePorcelainStatus(" M foo", ["foo"]),
    (error) => error.code === "git_failed",
  );
  assert.deepEqual(narrowing.parsePorcelainStatus("", ["src/a.mjs"]), []);
  assert.deepEqual(
    narrowing.parsePorcelainStatus(" M src/a.mjs\0?? src/b.mjs\0", ["src/b.mjs", "src/a.mjs"]),
    ["src/b.mjs", "src/a.mjs"],
  );
  assert.deepEqual(
    narrowing.parsePorcelainStatus("R  dir/new.mjs\0dir/old.mjs\0", ["dir/old.mjs"]),
    ["dir/old.mjs"],
  );
});

// verifies: B-32f943f0
test("parseLsTreeBlobs: an unrecognized entry refuses git_failed, and a submodule entry is not a file", () => {
  const sha = "a".repeat(40);
  for (const output of [`100644 blob ${sha}\tsrc/a.mjs`, `100644 symlink ${sha}\tsrc/a.mjs\0`, `100644 blob ${sha} src/a.mjs\0`, "garbage\0", null]) {
    assert.throws(() => narrowing.parseLsTreeBlobs(output), (error) => error.code === "git_failed", String(output));
  }
  assert.deepEqual(narrowing.parseLsTreeBlobs(""), []);
  assert.deepEqual(
    narrowing.parseLsTreeBlobs([`100644 blob ${sha}\tsrc/a b.mjs`, `160000 commit ${sha}\tvendor/lib`, `100755 blob ${sha}\tbin/run`, ""].join("\0")),
    ["src/a b.mjs", "bin/run"],
  );
});

// verifies: B-32f943f0
test("filesAtCommit lists the committed files, not the working tree, and refuses an unknown commit", () => {
  const workspace = initRepo("gdd-files-at-commit-");
  write(workspace, "src/kept.mjs", "export const kept = 1;\n");
  const head = commit(workspace, "init");
  write(workspace, "src/new.mjs", "export const fresh = 1;\n");
  assert.deepEqual(narrowing.filesAtCommit(workspace, head), ["src/kept.mjs"]);
  assert.throws(() => narrowing.filesAtCommit(workspace, "b".repeat(40)), (error) => error.code === "git_failed");
});

// verifies: B-27cb7a86
test("pathsDifferingFromHead: staged, untracked, deleted, and ignored paths differ, and a clean committed path does not", () => {
  assert.equal(typeof narrowing.pathsDifferingFromHead, "function");
  const workspace = initRepo("gdd-head-status-");
  write(workspace, ".gitignore", "secret.txt\n");
  write(workspace, "keep.mjs", "function keep() { return 1; }\n");
  write(workspace, "staged.mjs", "function staged() { return 1; }\n");
  write(workspace, "gone.mjs", "function gone() { return 1; }\n");
  commit(workspace, "init");

  write(workspace, "staged.mjs", "function staged() { return 2; }\n");
  execFileSync("git", ["-C", workspace, "add", "staged.mjs"]);
  write(workspace, "fresh.mjs", "function fresh() { return 1; }\n");
  write(workspace, "secret.txt", "hidden\n");
  execFileSync("git", ["-C", workspace, "rm", "--quiet", "gone.mjs"]);

  const differing = narrowing.pathsDifferingFromHead(workspace, [
    "keep.mjs", "staged.mjs", "fresh.mjs", "gone.mjs", "secret.txt",
  ]);
  assert.deepEqual(differing, ["staged.mjs", "fresh.mjs", "gone.mjs", "secret.txt"]);
});

// verifies: B-6dc34a72
test("pathsDifferingFromHead: a directory that is not a git repository has no HEAD to differ from", () => {
  const workspace = fixtureDir("gdd-head-norepo-");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  assert.deepEqual(narrowing.pathsDifferingFromHead(workspace, ["a.mjs"]), []);
});
