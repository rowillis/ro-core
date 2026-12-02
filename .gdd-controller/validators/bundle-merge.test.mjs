// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BEHAVIOR_MERGE_DECLARATION, BEHAVIOR_VERIFICATIONS_MERGE_DECLARATION, GOAL_EVENTS_MERGE_DECLARATION, MERGE_DECLARATION, OUTCOME_MERGE_DECLARATION, PER_CHECKOUT_FILES, PER_CHECKOUT_GLOBS, SESSION_MERGE_DECLARATION, bundleVersion, ensureMergeDriver, installMergeBoundary, stampInstalledVersion,
} from "../lib/bundle.mjs";
import { conflictMarkerLine } from "../lib/merge-guard.mjs";
import { contentDigest } from "../lib/contract.mjs";
import { readShortcuts } from "../lib/shortcut.mjs";
import { writeZip } from "../lib/zip.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args) {
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function git(dir, ...args) {
  const result = spawnSync("git", ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

function repository(prefix) {
  const dir = fixtureDir(prefix);
  git(dir, "init", "-q", "-b", "main");
  return dir;
}

function bundleZip(version) {
  const path = join(fixtureDir("gdd-bundle-merge-zip-"), "GDD.zip");
  writeZip(path, {
    ".gdd-controller/manifests/bundle.json": `${JSON.stringify({ name: "gdd", version })}\n`,
    ".gdd-controller/lib/unit.mjs": `export const version = ${JSON.stringify(version)};\n`,
  });
  return path;
}

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const PROBE_PATH = ".gdd-controller/lib/refstore.mjs";

/** Every controller file but the test suite, keyed as a bundle keys it. */
function controllerTree() {
  const files = {};
  for (const rel of readdirSync(processRoot, { recursive: true })) {
    const path = join(processRoot, rel);
    if (rel === "validators" || rel.startsWith(`validators${sep}`) || !statSync(path).isFile()) continue;
    files[`.gdd-controller/${rel.split(sep).join("/")}`] = readFileSync(path);
  }
  return files;
}

/**
 * A whole distribution of this controller identified as `version`, whose
 * refstore.mjs declares `mergeProbe` once, inserted `at` the top or the
 * bottom. Two versions inserting at opposite ends line-merge cleanly into a
 * module declaring it twice, which does not load.
 */
function distribution(version, at) {
  const files = { ...controllerTree(), ...readShortcuts(processRoot) };
  if (at) {
    const lines = files[PROBE_PATH].toString("utf8").split("\n");
    const probe = `export function mergeProbe() { return ${JSON.stringify(version)}; }`;
    if (at === "top") lines.splice(1, 0, probe);
    else lines.splice(lines.length - 1, 0, probe);
    files[PROBE_PATH] = Buffer.from(lines.join("\n"));
  }
  files[".gdd-controller/manifests/bundle.json"] = Buffer.from(`${JSON.stringify({
    schema_version: "1.0", name: "gdd", version, source_commit: null, source_dirty: null,
    content_digest: { algorithm: "sha256", value: contentDigest(files) }, contract_digest: "0".repeat(64),
    previous_version: "1.0.0", contract_diff: { required_bump: "none", added: [], removed: [], changed: [] },
  }, null, 2)}\n`);
  const path = join(fixtureDir("gdd-bundle-merge-dist-"), "GDD.zip");
  writeZip(path, files);
  return path;
}

function shortcut(root, ...args) {
  const result = process.platform === "win32"
    ? spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", join(root, "gdd.cmd"), ...args], { cwd: root, encoding: "utf8" })
    : spawnSync(join(root, "gdd"), args, { cwd: root, encoding: "utf8" });
  let json = null;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    // Asserted by the caller: a run that printed no JSON fails its status check.
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

function install(target, zip) {
  const installed = gdd(target, ["install", "--target", target, "--from", zip]);
  assert.equal(installed.ok, true, installed.message);
}

/**
 * Install 24.0.0 on main, branch `other` and install 25.0.0 there, return to
 * main and install 24.1.0: each later version changes the same controller
 * files, the identity and refstore.mjs, from the common 24.0.0 install.
 */
function divergedInstalls(prefix) {
  const target = repository(prefix);
  install(target, distribution("24.0.0", null));
  git(target, "add", "-A");
  git(target, "commit", "-qm", "install 24.0.0");
  git(target, "checkout", "-qb", "other");
  install(target, distribution("25.0.0", "top"));
  git(target, "add", "-A");
  git(target, "commit", "-qm", "install 25.0.0");
  git(target, "checkout", "-q", "main");
  install(target, distribution("24.1.0", "bottom"));
  git(target, "add", "-A");
  git(target, "commit", "-qm", "install 24.1.0");
  return target;
}

function merge(target, branch) {
  return spawnSync("git", ["-C", target, "-c", "user.name=tester", "-c", "user.email=tester@example.invalid", "-c", "commit.gpgsign=false",
    "merge", "--no-edit", branch], { encoding: "utf8" });
}

function snapshot(dir) {
  return {
    attributes: readFileSync(join(dir, ".gitattributes"), "utf8"),
    ignore: readFileSync(join(dir, ".gitignore"), "utf8"),
    context: readFileSync(join(dir, ".gdd/context.json"), "utf8"),
    status: git(dir, "status", "--porcelain", "--untracked-files=all"),
    driver: git(dir, "config", "--local", "--get", "merge.ours.driver").trim(),
  };
}

// verifies: B-c8a1f609
test("install untracks and ignores the per-checkout files with their working bytes intact, and a repeated install changes nothing", () => {
  const target = repository("gdd-bundle-merge-tracked-");
  mkdirSync(join(target, ".gdd"));
  const bodies = {
    ".gdd/context.json": `${JSON.stringify({ schema_version: "1.0", active_goal: "GOAL-2026-11-kept", updated_at: "2026-11-01T00:00:00.000Z" }, null, 2)}\n`,
    ".gdd/.certify-receipts.json": "[{\"receipt\":1}]\n",
    ".gdd/.certify-last.json": "{\"last\":true}\n",
    ".gdd/session-todo.md": "# Session Todo\n",
  };
  for (const [rel, body] of Object.entries(bodies)) writeFileSync(join(target, rel), body);
  git(target, "add", "-A");
  git(target, "commit", "-qm", "tracks per-checkout state");

  const first = gdd(target, ["install", "--target", target, "--from", bundleZip("24.0.0")]);
  assert.equal(first.ok, true, first.message);
  const expectedIgnored = [...PER_CHECKOUT_FILES, ...PER_CHECKOUT_GLOBS.map((entry) => entry.pattern)];
  assert.deepEqual(first.merge_boundary.untracked, PER_CHECKOUT_FILES);
  assert.deepEqual(first.merge_boundary.ignored, expectedIgnored);
  assert.ok(PER_CHECKOUT_FILES.includes(".gdd/session-todo.md"), "PER_CHECKOUT_FILES includes .gdd/session-todo.md");
  assert.ok(first.merge_boundary.untracked.includes(".gdd/session-todo.md"), "install untracks .gdd/session-todo.md");
  assert.ok(first.merge_boundary.ignored.includes(".gdd/session-todo.md"), "install ignores .gdd/session-todo.md");
  assert.equal(git(target, "ls-files", "--", ".gdd/session-todo.md"), "");
  git(target, "check-ignore", "-q", "--", ".gdd/session-todo.md");
  assert.equal(git(target, "ls-files", "--", ...PER_CHECKOUT_FILES), "");
  for (const rel of [...PER_CHECKOUT_FILES, ...PER_CHECKOUT_GLOBS.map((entry) => entry.sample)]) git(target, "check-ignore", "-q", "--", rel);
  assert.equal(readFileSync(join(target, ".gdd/.certify-receipts.json"), "utf8"), bodies[".gdd/.certify-receipts.json"]);
  assert.equal(readFileSync(join(target, ".gdd/.certify-last.json"), "utf8"), bodies[".gdd/.certify-last.json"]);
  assert.equal(readFileSync(join(target, ".gdd/session-todo.md"), "utf8"), bodies[".gdd/session-todo.md"]);
  const context = JSON.parse(readFileSync(join(target, ".gdd/context.json"), "utf8"));
  assert.equal(context.active_goal, "GOAL-2026-11-kept");
  assert.equal(context.installed_version, "24.0.0");

  const before = snapshot(target);
  const second = gdd(target, ["install", "--target", target, "--from", bundleZip("24.0.0")]);
  assert.equal(second.ok, true, second.message);
  assert.deepEqual(second.merge_boundary, {
    gitattributes: "unchanged", merge_driver: "unchanged", untracked: [], ignored: [],
    installed_version: "24.0.0", stamp: "unchanged",
  });
  assert.deepEqual(snapshot(target), before);
});

// verifies: B-0d0d972a, B-aeafff2c
test("an installed controller changed on both sides of a merge keeps one side whole instead of line-merging", () => {
  const target = repository("gdd-bundle-merge-whole-");
  installMergeBoundary(target);
  assert.ok(readFileSync(join(target, ".gitattributes"), "utf8").split("\n").includes(MERGE_DECLARATION));
  mkdirSync(join(target, ".gdd-controller/lib"), { recursive: true });
  const unit = join(target, ".gdd-controller/lib/refstore.mjs");
  writeFileSync(unit, "a\nb\nc\n");
  git(target, "add", "-A");
  git(target, "commit", "-qm", "base");
  git(target, "checkout", "-qb", "other");
  writeFileSync(unit, "A\nb\nc\n");
  git(target, "commit", "-qam", "other version");
  git(target, "checkout", "-q", "main");
  writeFileSync(unit, "a\nb\nC\n");
  git(target, "commit", "-qam", "this version");
  git(target, "merge", "-q", "--no-edit", "other");
  assert.equal(readFileSync(unit, "utf8"), "a\nb\nC\n");
});

// verifies: B-0d0d972a, B-aeafff2c
test("merging a branch that installed another GDD version keeps this side's controller whole, and it loads and reports one version", () => {
  const target = divergedInstalls("gdd-bundle-merge-versions-");
  const before = git(target, "rev-parse", "HEAD").trim();
  const merged = merge(target, "other");
  assert.equal(merged.status, 0, `${merged.stdout}\n${merged.stderr}`);
  assert.equal(git(target, "diff", "--name-only", before, "HEAD", "--", ".gdd-controller"), "");
  const probe = readFileSync(join(target, PROBE_PATH), "utf8");
  assert.equal(probe.split("\n").filter((line) => line.startsWith("export function mergeProbe(")).length, 1);
  const version = shortcut(target, "version");
  assert.equal(version.status, 0, `${version.stdout}\n${version.stderr}`);
  assert.equal(version.json.identity.version, "24.1.0");
  const repo = shortcut(target, "repo");
  assert.equal(repo.status, 0, `${repo.stdout}\n${repo.stderr}`);
  assert.equal(repo.json.kind, "adopter");
});

// verifies: B-0d0d972a, B-aeafff2c
test("with the merge declaration removed, the same merge line-merges the controller and every command refuses controller_merge_damaged naming the damage", () => {
  const target = divergedInstalls("gdd-bundle-merge-undeclared-");
  const attributes = join(target, ".gitattributes");
  writeFileSync(attributes, readFileSync(attributes, "utf8").split("\n").filter((line) => line !== MERGE_DECLARATION).join("\n"));
  git(target, "commit", "-qam", "drop the merge declaration");
  const merged = merge(target, "other");
  assert.equal(merged.status, 1, `${merged.stdout}\n${merged.stderr}`);
  const probe = readFileSync(join(target, PROBE_PATH), "utf8");
  assert.equal(probe.split("\n").filter((line) => line.startsWith("export function mergeProbe(")).length, 2, "the line merge declared mergeProbe twice");
  assert.equal(conflictMarkerLine(probe), null, "refstore.mjs merged without a conflict");
  for (const args of [["repo"], ["status"], ["version"]]) {
    const run = shortcut(target, ...args);
    assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
    assert.equal(run.json?.code, "controller_merge_damaged", `${run.stdout}\n${run.stderr}`);
    assert.equal(run.json.details.installed_version, "24.1.0");
    assert.match(run.json.details.load_error, /already been declared/);
    assert.deepEqual(run.json.details.unparseable.map(({ path }) => path), [PROBE_PATH]);
    assert.ok(run.json.details.conflict_markers.some(({ path }) => path === ".gdd-controller/manifests/bundle.json"), run.stdout);
    assert.ok(run.json.details.files.includes(PROBE_PATH), run.stdout);
    assert.ok(run.json.details.files.includes(".gdd-controller/manifests/bundle.json"), run.stdout);
    assert.match(run.json.message, /Reinstall the GDD bundle/);
  }
});

// verifies: B-0d0d972a
test("install --from a bundle repairs a controller a line merge left unable to load, through the root shortcut", () => {
  const target = divergedInstalls("gdd-bundle-merge-repair-");
  const attributes = join(target, ".gitattributes");
  writeFileSync(attributes, readFileSync(attributes, "utf8").split("\n").filter((line) => line !== MERGE_DECLARATION).join("\n"));
  git(target, "commit", "-qam", "drop the merge declaration");
  assert.equal(merge(target, "other").status, 1);
  assert.equal(shortcut(target, "repo").json?.code, "controller_merge_damaged");
  const zip = distribution("25.0.0", null);
  const preview = shortcut(target, "install", "--target", target, "--from", zip, "--dry-run");
  assert.equal(preview.status, 0, `${preview.stdout}\n${preview.stderr}`);
  assert.equal(preview.json?.applied, false, preview.stdout);
  assert.equal(shortcut(target, "repo").json?.code, "controller_merge_damaged", "the preview wrote nothing");
  const repaired = shortcut(target, "install", "--target", target, "--from", zip);
  assert.equal(repaired.status, 0, `${repaired.stdout}\n${repaired.stderr}`);
  assert.equal(repaired.json?.ok, true, repaired.stdout);
  const probe = readFileSync(join(target, PROBE_PATH), "utf8");
  assert.equal(probe.split("\n").filter((line) => line.startsWith("export function mergeProbe(")).length, 0);
  const version = shortcut(target, "version");
  assert.equal(version.status, 0, `${version.stdout}\n${version.stderr}`);
  assert.equal(version.json.identity.version, "25.0.0");
});

// verifies: B-0d0d972a, B-aeafff2c
test("the merge declaration is appended after an adopter's own lines, unparseable ones included, and found on a second install", () => {
  const target = fixtureDir("gdd-bundle-merge-attributes-");
  const own = "*.png binary\n# a comment\n\n!!not an attribute line";
  writeFileSync(join(target, ".gitattributes"), own);
  const first = installMergeBoundary(target);
  const expectedIgnored = [...PER_CHECKOUT_FILES, ...PER_CHECKOUT_GLOBS.map((entry) => entry.pattern)];
  assert.equal(first.gitattributes, "appended");
  assert.equal(first.merge_driver, "not_a_git_repository");
  assert.deepEqual(first.ignored, expectedIgnored);
  const expectedAttributes = `${own}\n${MERGE_DECLARATION}\n${SESSION_MERGE_DECLARATION}\n${BEHAVIOR_VERIFICATIONS_MERGE_DECLARATION}\n${BEHAVIOR_MERGE_DECLARATION}\n${OUTCOME_MERGE_DECLARATION}\n${GOAL_EVENTS_MERGE_DECLARATION}\n`;
  assert.equal(readFileSync(join(target, ".gitattributes"), "utf8"), expectedAttributes);
  const ignore = readFileSync(join(target, ".gitignore"), "utf8");
  const second = installMergeBoundary(target);
  assert.equal(second.gitattributes, "unchanged");
  assert.deepEqual(second.ignored, []);
  assert.equal(readFileSync(join(target, ".gitattributes"), "utf8"), expectedAttributes);
  assert.equal(readFileSync(join(target, ".gitignore"), "utf8"), ignore);
});

// verifies: B-0d0d972a, B-aeafff2c
test("install --dry-run reports the merge boundary and stamp it would write and writes neither", () => {
  const target = repository("gdd-bundle-merge-dry-");
  const planned = gdd(target, ["install", "--target", target, "--from", bundleZip("24.0.0"), "--dry-run"]);
  assert.equal(planned.ok, true, planned.message);
  assert.equal(planned.merge_boundary.gitattributes, "appended");
  assert.equal(planned.merge_boundary.merge_driver, "defined");
  assert.equal(planned.merge_boundary.stamp, "written");
  assert.equal(spawnSync("git", ["-C", target, "config", "--local", "--get", "merge.ours.driver"]).status, 1);
  assert.equal(git(target, "status", "--porcelain", "--untracked-files=all"), "");
});

// verifies: B-0d0d972a, B-aeafff2c
test("a bundle identity that is absent, unreadable, or not <major>.<minor>.<patch> stamps nothing", () => {
  assert.equal(bundleVersion({}), null);
  assert.equal(bundleVersion({ ".gdd-controller/manifests/bundle.json": "{not json" }), null);
  assert.equal(bundleVersion({ ".gdd-controller/manifests/bundle.json": "{\"version\":\"latest\"}" }), null);
  assert.equal(bundleVersion({ ".gdd-controller/manifests/bundle.json": "{\"version\":\"24.0.0\"}" }), "24.0.0");
  const target = fixtureDir("gdd-bundle-merge-unstamped-");
  assert.deepEqual(stampInstalledVersion(target, null), { installed_version: null, stamp: "unchanged" });
  assert.equal(existsSync(join(target, ".gdd/context.json")), false);
});

// verifies: B-0d0d972a, B-aeafff2c
test("switching the active goal keeps the install version stamp", () => {
  const target = repository("gdd-bundle-merge-switch-");
  assert.equal(gdd(target, ["install", "--target", target, "--from", bundleZip("24.0.0")]).ok, true);
  const goalId = "GOAL-2026-11-stamp-survives";
  mkdirSync(join(target, ".gdd/goals", goalId), { recursive: true });
  writeFileSync(join(target, ".gdd/goals", goalId, "goal.json"), `${JSON.stringify({ id: goalId, status: "active" })}\n`);
  const switched = gdd(target, ["goal", "switch", "--goal", goalId]);
  assert.equal(switched.ok, true, switched.message);
  const context = JSON.parse(readFileSync(join(target, ".gdd/context.json"), "utf8"));
  assert.equal(context.active_goal, goalId);
  assert.equal(context.installed_version, "24.0.0");
});

/**
 * An adopter whose boundary is declared and committed, with one controller
 * file to merge, plus a clone of it. The clone's own git config carries no
 * merge driver: `git clone` copies the tree, and a merge driver is a command
 * git reads from a config file only.
 */
function adopterAndClone(prefix) {
  const target = repository(prefix);
  installMergeBoundary(target);
  mkdirSync(join(target, ".gdd-controller/lib"), { recursive: true });
  const rel = ".gdd-controller/lib/refstore.mjs";
  writeFileSync(join(target, rel), "a\nb\nc\n");
  git(target, "add", "-A");
  git(target, "commit", "-qm", "base");
  git(target, "checkout", "-qb", "other");
  writeFileSync(join(target, rel), "A\nb\nc\n");
  git(target, "commit", "-qam", "other version");
  git(target, "checkout", "-q", "main");
  writeFileSync(join(target, rel), "a\nb\nC\n");
  git(target, "commit", "-qam", "this version");
  const parent = fixtureDir(`${prefix}clone-`);
  git(parent, "clone", "-q", target, "clone");
  const clone = join(parent, "clone");
  assert.equal(spawnSync("git", ["-C", clone, "config", "--local", "--get", "merge.ours.driver"], { encoding: "utf8" }).status, 1);
  return { target, clone, rel };
}

// verifies: B-87833ded
test("defining the merge driver again gives a clone the boundary its .gitattributes declares, and says what it found", () => {
  const { clone, rel } = adopterAndClone("gdd-merge-driver-");
  assert.equal(ensureMergeDriver(clone), "defined");
  assert.equal(git(clone, "config", "--local", "--get", "merge.ours.driver").trim(), "true");
  assert.equal(ensureMergeDriver(clone), "unchanged");
  const merged = merge(clone, "origin/other");
  assert.equal(merged.status, 0, `${merged.stdout}\n${merged.stderr}`);
  assert.equal(readFileSync(join(clone, rel), "utf8").replace(/\r\n/g, "\n"), "a\nb\nC\n");

  const bare = repository("gdd-merge-driver-undeclared-");
  assert.equal(ensureMergeDriver(bare), "undeclared");
  assert.equal(spawnSync("git", ["-C", bare, "config", "--local", "--get", "merge.ours.driver"], { encoding: "utf8" }).status, 1);
  writeFileSync(join(bare, ".gitattributes"), "*.md text\n");
  assert.equal(ensureMergeDriver(bare), "undeclared");
  assert.equal(ensureMergeDriver(fixtureDir("gdd-merge-driver-nogit-")), "undeclared");
});

// verifies: B-5d6fadee
test("an ordinary command defines the merge driver for the checkout it runs against", () => {
  const { clone } = adopterAndClone("gdd-merge-driver-command-");
  const reported = gdd(clone, ["repo"]);
  assert.equal(reported.ok, true, reported.message);
  assert.equal(git(clone, "config", "--local", "--get", "merge.ours.driver").trim(), "true");
});
