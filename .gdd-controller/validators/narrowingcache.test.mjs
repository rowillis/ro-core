// Process designer: Rodney Willis
// WORK-0013: lib/narrowing.mjs memoizes a base-commit version (text and
// split) by workspace+commitish+path -- immutable once resolved -- and a
// working-tree split by the text's own content, and fetches every needed
// base version through one `git cat-file --batch` process rather than one
// `git show` per path. These tests prove the memo actually avoids repeat git
// work (rather than merely returning the same answer twice, which an
// unmemoized implementation would also do) by corrupting the git object a
// second call would need and showing the cached call never touches it, and
// prove the batch path's absence/failure classification matches `oldFileAt`'s
// own stderr-based one for a path git cat-file --batch cannot tell apart
// from a genuine failure by its "missing" line alone.
import { fixtureDir } from "./fixture-temp.mjs";
import { removeGitObject } from "../test-support/git-object-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { declarationGrain, narrowBehaviorOverlap, prefetchBaseVersions } from "../lib/narrowing.mjs";

/** A real git repository in a temp directory. */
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

/**
 * Removes the git object holding `path`'s content at `commitish` -- the same
 * technique validators/narrowing.test.mjs uses to prove a genuine git
 * failure is never folded into absence: the commit and tree objects stay
 * intact, so `commitReachable` still succeeds and the tree entry still names
 * a path, but reading the blob itself fails.
 */
function corruptBlobAt(workspace, commitish, path) {
  const blob = execFileSync("git", ["-C", workspace, "rev-parse", `${commitish}:${path}`], { encoding: "utf8" }).trim();
  removeGitObject(workspace, blob);
}

/** `perFileCandidates`/`lookupActiveBehavior` stand-ins narrowBehaviorOverlap needs but this file does not exercise. */
function noCandidates() {
  return [];
}
function noAdditions() {
  return null;
}

/* ---------------------------------------------------- declarationGrain memo */

// verifies: B-2eb7f810
test("declarationGrain: a repeated call for the same base+path returns an identical result without touching git again", () => {
  const workspace = initRepo("gdd-cache-grain-");
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 100; }\nfunction b() { return 2; }\n");
  commit(workspace, "change a");

  const first = declarationGrain(workspace, base, "a.mjs");
  assert.equal(first.grain, "declaration");
  assert.deepEqual(first.changed, ["function a"]);

  // If the second call re-read the base blob or re-split it, this would now
  // throw git_failed instead of repeating the first answer.
  corruptBlobAt(workspace, base, "a.mjs");

  const second = declarationGrain(workspace, base, "a.mjs");
  assert.deepEqual(second, first);
});

// verifies: B-2eb7f810
test("declarationGrain: a worktree source rewritten between two calls yields the new split, not the cached one", () => {
  const workspace = initRepo("gdd-cache-rewrite-");
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");

  write(workspace, "a.mjs", "function a() { return 100; }\nfunction b() { return 2; }\n");
  const first = declarationGrain(workspace, base, "a.mjs", "worktree");
  assert.equal(first.grain, "declaration");
  assert.deepEqual(first.changed, ["function a"]);

  // Rewritten again, in the working tree only -- no new commit -- the way
  // `goal cancel` restores paths and then writes `goal.md` mid-process.
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 200; }\n");
  const second = declarationGrain(workspace, base, "a.mjs", "worktree");
  assert.equal(second.grain, "declaration");
  assert.deepEqual(second.changed, ["function b"]);
});

/* --------------------------------------------------- narrowBehaviorOverlap */

// verifies: B-2eb7f810
test("narrowBehaviorOverlap: a repeated call over the same base+paths returns an identical result without touching git again", () => {
  const workspace = initRepo("gdd-cache-overlap-");
  write(workspace, "a.mjs", "// governs: B-11111111\nfunction a() { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "// governs: B-11111111\nfunction a() { return 2; }\n");
  commit(workspace, "change a");

  const perFile = [{ id: "B-11111111", statement: "s", status: "active", applies_to: ["a.mjs"] }];
  const candidates = () => perFile;

  const first = narrowBehaviorOverlap(workspace, base, ["a.mjs"], candidates, noAdditions);
  assert.deepEqual(first.behaviors.map((b) => b.id), ["B-11111111"]);

  corruptBlobAt(workspace, base, "a.mjs");

  const second = narrowBehaviorOverlap(workspace, base, ["a.mjs"], candidates, noAdditions);
  assert.deepEqual(second, first);
});

/* --------------------------------------------------------- batch prefetch */

// verifies: B-2eb7f810
test("prefetchBaseVersions: a path missing at base_commit still classifies as added_file, not a thrown failure", () => {
  const workspace = initRepo("gdd-cache-batch-missing-");
  write(workspace, "keep.mjs", "function keep() { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "new.mjs", "function created() { return 1; }\n");
  commit(workspace, "add new.mjs");

  prefetchBaseVersions(workspace, base, ["keep.mjs", "new.mjs"]);

  const result = declarationGrain(workspace, base, "new.mjs");
  assert.deepEqual(result, { path: "new.mjs", grain: "file", reason: "added_file" });
});

// verifies: B-2eb7f810
test("prefetchBaseVersions: a path deleted from the working tree still classifies as deleted_file after a batch prefetch", () => {
  const workspace = initRepo("gdd-cache-batch-deleted-");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  const base = commit(workspace, "init");
  rmSync(join(workspace, "a.mjs"));
  commit(workspace, "remove a");

  prefetchBaseVersions(workspace, base, ["a.mjs"]);

  const result = declarationGrain(workspace, base, "a.mjs");
  assert.deepEqual(result, { path: "a.mjs", grain: "file", reason: "deleted_file" });
});

// verifies: B-2eb7f810
test("prefetchBaseVersions: a corrupted base object still fails loudly with git_failed, not silently read as absence", () => {
  // `git cat-file --batch` cannot tell a path that never existed at
  // base_commit apart from one whose blob cannot be read -- both print as
  // `<spec> missing`. Proving this stays git_failed (not added_file) is the
  // one case where a batch "missing" line must never be trusted on its own.
  const workspace = initRepo("gdd-cache-batch-corrupt-");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 2; }\n");
  commit(workspace, "change a");
  corruptBlobAt(workspace, base, "a.mjs");

  prefetchBaseVersions(workspace, base, ["a.mjs"]);

  assert.throws(() => declarationGrain(workspace, base, "a.mjs"), (error) => error.code === "git_failed");
  // The failure is cached too: a second lookup rethrows the same failure
  // rather than trying git again and (say) succeeding once transient.
  assert.throws(() => declarationGrain(workspace, base, "a.mjs"), (error) => error.code === "git_failed");
});

// verifies: B-2eb7f810
test("prefetchBaseVersions: mixed existing, added, and corrupted paths in one call each classify correctly", () => {
  const workspace = initRepo("gdd-cache-batch-mixed-");
  write(workspace, "existing.mjs", "function e() { return 1; }\n");
  write(workspace, "corrupt.mjs", "function c() { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "existing.mjs", "function e() { return 2; }\n");
  write(workspace, "added.mjs", "function a() { return 1; }\n");
  commit(workspace, "change and add");
  corruptBlobAt(workspace, base, "corrupt.mjs");

  prefetchBaseVersions(workspace, base, ["existing.mjs", "added.mjs", "corrupt.mjs"]);

  const existing = declarationGrain(workspace, base, "existing.mjs");
  assert.equal(existing.grain, "declaration");
  assert.deepEqual(existing.changed, ["function e"]);

  const added = declarationGrain(workspace, base, "added.mjs");
  assert.deepEqual(added, { path: "added.mjs", grain: "file", reason: "added_file" });

  assert.throws(() => declarationGrain(workspace, base, "corrupt.mjs"), (error) => error.code === "git_failed");
});

// verifies: B-2eb7f810
test("prefetchBaseVersions: no-op for a null base_commit (nothing for declarationGrain to ever fetch)", () => {
  const workspace = initRepo("gdd-cache-batch-nobase-");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  commit(workspace, "init");
  assert.doesNotThrow(() => prefetchBaseVersions(workspace, null, ["a.mjs"]));
  assert.doesNotThrow(() => prefetchBaseVersions(workspace, null, noCandidates()));
});
