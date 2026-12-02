// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleBundle, repoKind } from "../lib/bundle.mjs";
import { writeZip } from "../lib/zip.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = dirname(processRoot);

// verifies: B-1024a138
test("ro-run sends role-null landing to the driver before recording it", () => {
  const text = readFileSync(".gdd-controller/interfaces/commands/ro-run.md", "utf8");
  assert.match(text, /land_goal/);
  assert.match(text, /role.*null/);
  assert.match(text, /next\.git/);
  assert.match(text, /\.\/gdd goal land --goal <goal>/);
  assert.match(text, /next\.record/);
  assert.match(text, /branch_not_merged.*branch_present.*worktree_present/s);
});

// verifies: B-01638939
test("ro-run lands members then verifies composition before release landing", () => {
  const text = readFileSync(".gdd-controller/interfaces/commands/ro-run.md", "utf8");
  assert.match(text, /next\.git/);
  assert.match(text, /\.\/gdd goal land --goal <id>/);
  assert.match(text, /\.\/gdd release land --release <REL-ID>/);
  assert.match(text, /\.\/gdd cleanup/);
  assert.doesNotMatch(text, /remove them only once the release deploys or is cancelled/);
  assert.doesNotMatch(text, /Merge into the goal's own worktree first, then fast-forward/);
  assert.ok(text.indexOf("7. Merge `release/<REL-ID>` into `main`") > text.indexOf("6. Once all members are satisfied and merged"));
  assert.doesNotMatch(text, /--(?:full-run|ci-run|ci-commit|ci-verdict)\b/);
  assert.doesNotMatch(text, /it does not execute tests|supply exactly one source|full_run_required/);
  assert.match(text, /release verify --release <REL-ID> --summary/);
});

// verifies: B-1024a138, B-34b30cc0
test("one-job explains driver cleanup without treating stale artifacts as safe to delete", (t) => {
  checkOneJobGuide(t, repoRoot);
});

// docs/one-job.md is process-source documentation the bundle does not ship, so an adopter skips it.
function checkOneJobGuide(t, root) {
  if (repoKind(root).kind !== "process_source") {
    t.skip("docs/one-job.md ships only with the process source, and this checkout has no .gdd-source.json");
    return "skipped";
  }
  const text = readFileSync(join(root, "docs/one-job.md"), "utf8");
  for (const command of ["land_goal", "next.git", "goal land", "release land", "./gdd cleanup"]) {
    assert.ok(text.includes(command), command);
  }
  assert.match(text, /unmerged.*ownerless.*stash/s);
  assert.match(text, /stale.*permission/s);
  return "checked";
}

// verifies: B-34b30cc0
test("the one-job guide check skips in an adopter and still reads the guide in a process source", () => {
  const root = fixtureDir("gdd-landing-surfaces-");
  const skipped = [];
  assert.equal(checkOneJobGuide({ skip: (reason) => skipped.push(reason) }, root), "skipped");
  assert.match(skipped[0], /\.gdd-source\.json/);
  writeFileSync(join(root, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  assert.throws(() => checkOneJobGuide({ skip: () => assert.fail("a process source must not skip") }, root), { code: "ENOENT" });
});

// verifies: B-34b30cc0
test("in a fresh install the one-job guide case skips with its reason and the assessment case passes", () => {
  const target = fixtureDir("gdd-landing-install-");
  assert.equal(spawnSync("git", ["init", "-q", target]).status, 0);
  const zipPath = join(fixtureDir("gdd-landing-bundle-"), "bundle.zip");
  writeZip(zipPath, assembleBundle(processRoot));
  const installed = spawnSync(process.execPath, [join(processRoot, "gdd.mjs"), "--workspace", target, "install", "--target", target, "--from", zipPath], { encoding: "utf8" });
  assert.equal(JSON.parse(installed.stdout).ok, true, installed.stdout + installed.stderr);
  const { NODE_TEST_CONTEXT: nested, ...env } = process.env;
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=one-job explains|assessment event records",
    ".gdd-controller/validators/landing-surfaces.test.mjs", ".gdd-controller/validators/proposals.test.mjs"], { cwd: target, env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ok \d+ - one-job explains driver cleanup[^\n]*# SKIP [^\n]*\.gdd-source\.json/);
  assert.match(run.stdout, /\nok \d+ - assessment event records fingerprints/);
  assert.match(run.stdout, /# pass 1\n/);
  assert.match(run.stdout, /# skipped 1\n/);
});
