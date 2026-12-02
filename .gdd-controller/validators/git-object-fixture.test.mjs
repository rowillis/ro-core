// Process designer: Rodney Willis
// test-support/git-object-fixture.mjs simulates a git failure by deleting one
// object. These cases prove it works whether git stored that object loose or
// in a pack, so a test using it never depends on whether git packed first.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { removeGitObject } from "../test-support/git-object-fixture.mjs";

function repoWithBlob() {
  const workspace = fixtureDir("gdd-git-object-");
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  writeFileSync(join(workspace, "a.mjs"), "function a() { return 1; }\n");
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", "init"]);
  const blob = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD:a.mjs"], { encoding: "utf8" }).trim();
  return { workspace, blob };
}

const present = (workspace, id) => spawnSync("git", ["-C", workspace, "cat-file", "-e", id]).status === 0;

// verifies: none -- Checks the test-support git-object fixture helper, not product behavior.
test("removes a loose object", () => {
  const { workspace, blob } = repoWithBlob();
  removeGitObject(workspace, blob);
  assert.equal(present(workspace, blob), false);
  assert.equal(present(workspace, "HEAD"), true);
});

// verifies: none -- Checks the test-support git-object fixture helper, not product behavior.
test("removes an object git had already packed, leaving every other object readable", () => {
  const { workspace, blob } = repoWithBlob();
  execFileSync("git", ["-C", workspace, "gc", "--quiet"]);
  removeGitObject(workspace, blob);
  assert.equal(present(workspace, blob), false);
  assert.equal(present(workspace, "HEAD"), true);
  assert.equal(present(workspace, "HEAD^{tree}"), true);
});

// verifies: none -- Checks the test-support git-object fixture helper, not product behavior.
test("refuses an identifier that is not a full object id", () => {
  const { workspace, blob } = repoWithBlob();
  assert.throws(() => removeGitObject(workspace, blob.slice(0, 7)), /not a full git object id/);
  assert.throws(() => removeGitObject(workspace, "../../etc"), /not a full git object id/);
  assert.equal(present(workspace, blob), true);
});
