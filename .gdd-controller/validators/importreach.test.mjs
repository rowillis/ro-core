// Process designer: Rodney Willis
// WORK-0016: a changed import, reexport, or `export {...}` list seeds
// `reach`'s users expansion (lib/narrowing.mjs) with only the binds that
// differ between its before and after versions, not with every name it
// exposes -- unless the module specifier itself changed, in which case the
// splitter's own naming (`import <specifier>` / `reexport <specifier>`)
// already makes the old and new declarations "present in only one version"
// each, so the existing one-sided default already seeds with all of their
// binds. See lib/narrowing.mjs's `seedBinds` and `reach`.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { recordChangeDirectly } from "./recorded-change-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|import reach fixtures create goals only to close them"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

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

/** A minimal fake behavior record, shaped like what `overlappingBehaviors` returns. */
function fakeBehavior(id, appliesTo) {
  return { id, statement: `statement for ${id}`, status: "active", applies_to: [appliesTo] };
}

/** `perFileCandidates` that always answers with the same fixed list, regardless of path. */
function fixedCandidates(list) {
  return () => list;
}

/** `lookupActiveBehavior` that never finds anything -- none of these cases need an addition. */
function noAdditions() {
  return () => null;
}

/* ------------------------------------------------------------------ (a) */

// verifies: B-18abff70
test("import reach: adding one imported name asks about the added name's user, not an unchanged name's user", () => {
  const workspace = initRepo("gdd-importreach-add-");
  const fixture = (imported) => [
    "// governs: none",
    `import { ${imported} } from "./lib/audit.mjs";`,
    "// governs: B-a0000001",
    "function usesA() { return a(); }",
    "// governs: B-a0000002",
    "function usesB() { return b(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("b"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("a, b"));
  commit(workspace, "add a to the import");

  const perFile = [fakeBehavior("B-a0000001", "a.mjs"), fakeBehavior("B-a0000002", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-a0000001"]);
  assert.ok(result.grain[0].affected.includes("function usesA"), "usesA (added name) should be reached");
  assert.ok(!result.grain[0].affected.includes("function usesB"), "usesB (unchanged name) should not be reached");
  assert.equal(result.grain[0].per_file, 2);
  assert.equal(result.grain[0].asked, 1);
});

/* ------------------------------------------------------------------ (b) */

// verifies: B-18abff70
test("import reach: removing one imported name asks about the removed name's user, from the old version", () => {
  const workspace = initRepo("gdd-importreach-remove-");
  const fixture = (imported) => [
    "// governs: none",
    `import { ${imported} } from "./lib/audit.mjs";`,
    "// governs: B-b0000001",
    "function usesA() { return a(); }",
    "// governs: B-b0000002",
    "function usesB() { return b(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("a, b"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("a"));
  commit(workspace, "remove b from the import");

  const perFile = [fakeBehavior("B-b0000001", "a.mjs"), fakeBehavior("B-b0000002", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-b0000002"]);
  assert.ok(result.grain[0].affected.includes("function usesB"), "usesB (removed name, from the old version) should be reached");
  assert.ok(!result.grain[0].affected.includes("function usesA"), "usesA (unchanged name) should not be reached");
});

/* ------------------------------------------------------------------ (c) */

// verifies: B-18abff70
test("import reach: changing an import's module path with the same names asks about every user of those names", () => {
  const workspace = initRepo("gdd-importreach-specifier-");
  const fixture = (specifier) => [
    "// governs: none",
    `import { a, b } from "${specifier}";`,
    "// governs: B-c0000001",
    "function usesA() { return a(); }",
    "// governs: B-c0000002",
    "function usesB() { return b(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("./lib/old.mjs"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("./lib/new.mjs"));
  commit(workspace, "change the import's module path");

  const perFile = [fakeBehavior("B-c0000001", "a.mjs"), fakeBehavior("B-c0000002", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-c0000001", "B-c0000002"]);
  assert.ok(result.grain[0].affected.includes("function usesA"));
  assert.ok(result.grain[0].affected.includes("function usesB"));
});

/* ------------------------------------------------------------ (c-alias) */
// A local name that keeps its spelling while pointing at a different export
// of the module -- lib/declarations.mjs's `importEntries` and
// lib/narrowing.mjs's `importEntryDiffLocals` exist to catch exactly this;
// a bare bind-name diff sees no change at all in any of these three.

// verifies: B-18abff70
test("import reach: renaming which export a local name aliases (same local spelling) still asks about that local name's user", () => {
  const workspace = initRepo("gdd-importreach-realias-");
  const fixture = (imported) => [
    "// governs: none",
    `import { ${imported} as b } from "./lib/audit.mjs";`,
    "// governs: B-e0000001",
    "function usesB() { return b(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("a"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("c"));
  commit(workspace, "repoint b from a to c");

  const perFile = [fakeBehavior("B-e0000001", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-e0000001"]);
  assert.ok(result.grain[0].affected.includes("function usesB"),
    "b's user must be reached: b still names a local, but it aliases a different export now");
});

// verifies: B-18abff70
test("import reach: a default import turned into a namespace import under the same local name still asks about that local name's user", () => {
  const workspace = initRepo("gdd-importreach-defaulttons-");
  const fixture = (clause) => [
    "// governs: none",
    `import ${clause} from "./lib/audit.mjs";`,
    "// governs: B-f0000001",
    "function usesX() { return x(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("x"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("* as x"));
  commit(workspace, "turn the default import into a namespace import");

  const perFile = [fakeBehavior("B-f0000001", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-f0000001"]);
  assert.ok(result.grain[0].affected.includes("function usesX"),
    "x's user must be reached: x is still the local name, but it is the whole namespace now, not the default export");
});

// verifies: B-18abff70
test("import reach: `x` and `{ default as x }` are equivalent rewrites and seed nothing for x's user", () => {
  const workspace = initRepo("gdd-importreach-defaultequiv-");
  const fixture = (clause) => [
    "// governs: none",
    `import ${clause} from "./lib/audit.mjs";`,
    "// governs: B-90000001",
    "function usesX() { return x(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("x"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("{ default as x }"));
  commit(workspace, "rewrite the default import as a named default alias");

  const perFile = [fakeBehavior("B-90000001", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), []);
  assert.ok(!result.grain[0].affected.includes("function usesX"),
    "x's user must not be reached: `x` and `{ default as x }` bind the identical entry");
});

/* ------------------------------------------------------------------ (d) */

// verifies: B-18abff70
test("import reach: a changed non-import declaration still reaches its transitive users (regression guard)", () => {
  const workspace = initRepo("gdd-importreach-regression-");
  const fixture = (changedFnReturn) => [
    "// governs: none",
    'import { z } from "./lib/other.mjs";',
    "// governs: B-d0000001",
    "function helper() { return z(); }",
    "// governs: B-d0000002",
    `function changedFn() { return helper() + ${changedFnReturn}; }`,
    "// governs: B-d0000003",
    "function user() { return changedFn(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("2"));
  commit(workspace, "change changedFn");

  const perFile = [
    fakeBehavior("B-d0000001", "a.mjs"),
    fakeBehavior("B-d0000002", "a.mjs"),
    fakeBehavior("B-d0000003", "a.mjs"),
  ];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-d0000001", "B-d0000002", "B-d0000003"]);
  assert.deepEqual(result.grain[0].affected,
    ["function changedFn", "function helper", "function user"]);
});

/* ------------------------------------------------------------------ (e) */
// status (governingBehaviors, via `gdd status`) agrees with `goal close` on
// case (a) above -- both call `narrowBehaviorOverlap` and must reach the
// same kept set.

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-09-11T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function startGoal(workspace, slug) {
  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour for a --from-defect root (${slug}).`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", defectRoot.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  gdd(workspace, ["evidence", "record", "--goal", started.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  return { goalId: started.goal_id, defectRoot };
}

// verifies: B-18abff70, B-88029476
test("status's governing_behaviors for an added import name agrees with what goal close asks", () => {
  const workspace = initRepo("gdd-importreach-status-");
  gdd(workspace, ["init"]);

  const kept = gdd(workspace, ["behavior", "capture",
    "--statement", "usesA returns a value derived from the imported name a.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(kept.ok, true, JSON.stringify(kept));
  const narrowedAway = gdd(workspace, ["behavior", "capture",
    "--statement", "usesB returns a value derived from the imported name b.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(narrowedAway.ok, true, JSON.stringify(narrowedAway));

  const fixture = (imported) => [
    "// governs: none",
    `import { ${imported} } from "./lib/audit.mjs";`,
    `// governs: ${kept.behavior_id}`,
    "function usesA() { return a(); }",
    `// governs: ${narrowedAway.behavior_id}`,
    "function usesB() { return b(); }",
    "",
  ].join("\n");
  write(workspace, "src/a.mjs", fixture("b"));
  const base = commit(workspace, "init source");

  const { goalId, defectRoot } = startGoal(workspace, "importreach-status-parity");
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, base);

  write(workspace, "src/a.mjs", fixture("a, b"));
  gdd(workspace, ["work", "add", "--goal", goalId, "--title", "add a to the import"]);
  gdd(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  /**
   * The change is still uncommitted here on purpose. `work done` runs close's
   * own overlap question over the paths the goal's commits changed, so once
   * this edit is committed it would refuse there instead, and the goal would
   * never reach the close this test is about. The commit lands straight after.
   */
  const finished = gdd(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  assert.equal(finished.ok, true, JSON.stringify(finished));
  // Status and close both narrow against HEAD.
  commit(workspace, "add a to the import");
  recordChangeDirectly(gdd, workspace, goalId, "WORK-0001", ["src/a.mjs"]);

  const status = gdd(workspace, ["status", "--goal", goalId, "--full"]);
  assert.equal(status.ok, true, JSON.stringify(status));
  const statusIds = (status.governing_behaviors || []).map((row) => row.behavior_id).sort();
  assert.deepEqual(statusIds, [kept.behavior_id]);
  assert.notEqual(statusIds.includes(narrowedAway.behavior_id), true);

  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));

  // The import line is the only declaration that changed; usesA's own anchored
  // code is byte-identical, so close answers it itself instead of asking, and
  // the goal's one remaining need is a behavior delta.
  const bare = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(bare.ok, false, JSON.stringify(bare));
  assert.equal(bare.code, "no_behavior_delta", JSON.stringify(bare));
  const established = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "The module imports a and b from the audit library.", "--applies-to", "docs/imports.md"]);
  assert.equal(established.ok, true, JSON.stringify(established));

  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  // The behaviors close considered and answered are the ones status named.
  assert.deepEqual(closed.event.payload.controller_unaffected, statusIds);
});
