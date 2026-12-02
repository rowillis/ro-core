/* Process designer: Rodney Willis */
// Tests for base-relative anchor delta auditing (`gdd audit --anchors --base <commit>`)
// and informational full-repository `anchor_delta` reporting in `gdd preflight --goal`.
import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ALL_DELTA_CATEGORIES, DEBT_CATEGORIES, anchorAuditReport } from "../lib/anchor-audit.mjs";
import { makeContext, collectPreflight } from "../commands/_runtime.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CONTROLLER = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const FIXTURE_NONE = ["--input-form", "none|anchor-delta fixtures accept no external input forms"];

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  }).trim();
}

function initRepo(prefix) {
  const workspace = fixtureDir(prefix);
  git(workspace, "init", "-q", "-b", "main");
  return workspace;
}

function write(workspace, relPath, text) {
  const absolute = join(workspace, relPath);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

function commit(workspace, message) {
  git(workspace, "add", "-A");
  git(workspace, "commit", "-qm", message);
  return git(workspace, "rev-parse", "HEAD");
}

function gddRaw(workspace, args, { now = "2026-11-27T01:00:00Z", useSessionFixture = false } = {}) {
  const baseArgs = [CONTROLLER, "--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const fullArgs = useSessionFixture ? fixtureControllerArgs(baseArgs) : baseArgs;
  return spawnSync(process.execPath, fullArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function gddJson(workspace, args, opts = {}) {
  const res = gddRaw(workspace, [...args, "--json"], opts);
  assert.ok(res.stdout, `no stdout for ${args.join(" ")}: ${res.stderr}`);
  return { status: res.status, stderr: res.stderr, data: JSON.parse(res.stdout) };
}

function treeHash(root) {
  const rows = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "" || entry === "." || entry === "..") continue;
      const absolute = join(dir, entry);
      const stat = statSync(absolute);
      if (stat.isDirectory()) { walk(absolute); continue; }
      if (stat.isSymbolicLink()) continue;
      const rel = absolute.slice(root.length + 1);
      rows.push(`${rel}\0${createHash("sha256").update(readFileSync(absolute)).digest("hex")}`);
    }
  };
  walk(root);
  rows.sort();
  return createHash("sha256").update(rows.join("\n")).digest("hex");
}

function assertDeltaIdentity(audit) {
  const { counts, base_delta: delta } = audit;
  assert.ok(delta, "expected base_delta");
  assert.ok(Array.isArray(delta.unreadable_behaviors_delta?.introduced));
  assert.ok(Array.isArray(delta.unreadable_behaviors_delta?.resolved));
  for (const cat of ALL_DELTA_CATEGORIES) {
    assert.equal(
      delta.baseline_counts[cat] + delta.delta_counts.introduced[cat] - delta.delta_counts.resolved[cat],
      counts[cat],
      `identity failed for category ${cat}`,
    );
    assert.equal(delta.introduced[cat].length, delta.delta_counts.introduced[cat]);
    assert.equal(delta.resolved[cat].length, delta.delta_counts.resolved[cat]);
    assert.equal(delta.delta_counts.net[cat], delta.delta_counts.introduced[cat] - delta.delta_counts.resolved[cat]);
  }
  const expectedIntroTotal = DEBT_CATEGORIES.reduce((s, c) => s + delta.delta_counts.introduced[c], 0);
  const expectedResTotal = DEBT_CATEGORIES.reduce((s, c) => s + delta.delta_counts.resolved[c], 0);
  assert.equal(delta.delta_counts.introduced.total, expectedIntroTotal);
  assert.equal(delta.delta_counts.resolved.total, expectedResTotal);
  assert.equal(delta.delta_counts.net.total, expectedIntroTotal - expectedResTotal);
}

// verifies: B-f43ba032, B-ce4255b0
test("audit --anchors --base computes exact multiset deltas across all 9 categories while keeping full repo counts and excluding test_verifies_none from debt totals", () => {
  const workspace = initRepo("gdd-delta-9cats-");
  assert.equal(gddJson(workspace, ["init"]).data.ok, true);
  const bActive = gddJson(workspace, ["behavior", "capture", "--statement", "Active behavior A.", "--applies-to", "src/a.mjs"]).data.behavior_id;
  const bRetire = gddJson(workspace, ["behavior", "capture", "--statement", "Behavior to retire.", "--applies-to", "src/r.mjs"]).data.behavior_id;
  const bCorruptRev = gddJson(workspace, ["behavior", "capture", "--statement", "Behavior conflicted at REV.", "--applies-to", "src/c.mjs"]).data.behavior_id;

  // Baseline has pre-existing debt across categories + test_verifies_none + a conflicted behavior blob at REV
  write(workspace, "src/legacy.mjs", "function legacyBare() { return 1; }\n");
  write(workspace, "src/a.mjs", "export function a() { return 1; }\n");
  write(workspace, "src/r.mjs", `// governs: ${bRetire}\nexport function r() { return 2; }\n`);
  write(workspace, "src/c.mjs", `// governs: ${bCorruptRev}\nexport function c() { return 3; }\n`);
  write(workspace, "src/mal.mjs", "// governs: bad-id\nexport function mal() { return 4; }\n");
  write(workspace, "src/unspl.jsx", "export const View = () => <div/>;\n");
  write(workspace, "tests/base.test.mjs", [
    "import test from 'node:test';",
    "// governs: B-deadbeef",
    "// verifies: none -- baseline explained test case reason",
    "test('explained baseline', () => {});",
    "test('unverified baseline', () => {});",
    "",
  ].join("\n"));
  // Simulate a conflicted/corrupt behavior blob committed at REV (later fixed at HEAD)
  const corruptText = "<<<<<<< HEAD\n{\"id\":\"" + bCorruptRev + "\"}\n=======\n{}\n>>>>>>> other\n";
  write(workspace, `.gdd/behaviors/${bCorruptRev}.json`, corruptText);
  const baseSha = commit(workspace, "baseline with legacy debt and corrupt behavior");

  // Fix corrupt behavior at HEAD, retire bRetire without removing its anchor (dangling!),
  // fix malformed in mal.mjs, add new debt in new files + new test_verifies_none
  write(workspace, `.gdd/behaviors/${bCorruptRev}.json`, JSON.stringify({
    schema_version: "1.0",
    id: bCorruptRev,
    statement: "Behavior conflicted at REV.",
    status: "active",
    applies_to: ["src/c.mjs"],
  }, null, 2));
  assert.equal(gddJson(workspace, ["behavior", "remove", "--behavior", bRetire, "--reason", "retired for delta test", "--approved-by", "Rodney Willis"]).data.ok, true);
  write(workspace, "src/mal.mjs", "// governs: none\nexport function mal() { return 4; }\n");
  write(workspace, "src/new.mjs", "export function newBare() { return 5; }\n");
  write(workspace, "src/unscannable.test.mjs", "import test from 'node:test';\nconst x = '\u00e9';\ntest('nonascii', () => {});\n");
  write(workspace, "tests/base.test.mjs", [
    "import test from 'node:test';",
    "// verifies: none -- baseline explained test case reason",
    "test('explained baseline', () => {});",
    "// verifies: none -- newly added explained test case reason",
    "test('explained new', () => {});",
    "test('unverified baseline', () => {});",
    "",
  ].join("\n"));
  git(workspace, "add", "-A");

  const withoutBase = gddJson(workspace, ["audit", "--anchors"]);
  const withBase = gddJson(workspace, ["audit", "--anchors", "--base", baseSha]);
  assert.equal(withBase.status, 0);
  assert.equal(withBase.data.ok, true);
  assert.deepEqual(withBase.data.counts, withoutBase.data.counts, "top-level counts must stay identical to full repo totals");
  assert.deepEqual(withBase.data.unclassified, withoutBase.data.unclassified);
  assert.deepEqual(withBase.data.unanchored, withoutBase.data.unanchored);

  const delta = withBase.data.base_delta;
  assert.equal(delta.base_commit, baseSha);
  assertDeltaIdentity(withBase.data);

  // Baseline corrupt behavior did not abort audit and shows up in unreadable_behaviors_delta.resolved
  assert.deepEqual(delta.unreadable_behaviors_delta, { introduced: [], resolved: [bCorruptRev] });
  // Newly introduced: src/new.mjs (unclassified), src/r.mjs (dangling retired), src/unscannable.test.mjs (test_unverified + test_file_unscannable)
  assert.deepEqual(delta.introduced.unclassified.map((r) => r.path), ["src/new.mjs"]);
  assert.equal(delta.resolved.malformed.length, 1);
  assert.equal(delta.resolved.governs_in_test_file.length, 1);
  assert.equal(delta.introduced.dangling.some((r) => r.behavior_id === bRetire && r.why === "retired"), true);
  // test_verifies_none is tracked per-category (+1 introduced) but excluded from delta_counts.introduced.total
  assert.equal(delta.delta_counts.introduced.test_verifies_none, 1);
  const manualDebtSum = DEBT_CATEGORIES.reduce((s, c) => s + delta.delta_counts.introduced[c], 0);
  assert.equal(delta.delta_counts.introduced.total, manualDebtSum);
});

// verifies: B-f43ba032, B-ce4255b0
test("audit --anchors --base ignores line-number-only shifts while catching duplicate nameless additions", () => {
  const workspace = initRepo("gdd-delta-lineshift-");
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function alpha() { return 1; }",
    "function legacyBare() { return 2; }",
    "// governs: bad-anchor",
    "function malFn() { return 3; }",
    "// governs: B-deadbeef",
    "function dangFn() { return 4; }",
    "(function () { return 5; })();",
    "",
  ].join("\n"));
  const baseSha = commit(workspace, "base");

  // Shift lines by inserting header comments and another classified function, WITHOUT touching existing debt,
  // and add a SECOND nameless IIFE in the same file.
  write(workspace, "src/a.mjs", [
    "// Header line 1",
    "// Header line 2",
    "// governs: none",
    "function inserted() { return 0; }",
    "// governs: none",
    "function alpha() { return 1; }",
    "function legacyBare() { return 2; }",
    "// governs: bad-anchor",
    "function malFn() { return 3; }",
    "// governs: B-deadbeef",
    "function dangFn() { return 4; }",
    "(function () { return 5; })();",
    "(function () { return 6; })();",
    "",
  ].join("\n"));

  const res = gddJson(workspace, ["audit", "--anchors", "--base", baseSha]);
  assert.equal(res.status, 0);
  assertDeltaIdentity(res.data);
  const delta = res.data.base_delta;
  assert.deepEqual(delta.introduced.unclassified, [{ path: "src/a.mjs", line: 13, name: "(nameless)" }]);
  assert.deepEqual(delta.resolved.unclassified, []);
  assert.deepEqual(delta.introduced.malformed, []);
  assert.deepEqual(delta.resolved.malformed, []);
  assert.deepEqual(delta.introduced.dangling, []);
  assert.deepEqual(delta.resolved.dangling, []);
  assert.equal(delta.delta_counts.introduced.total, 1);
  assert.equal(delta.delta_counts.resolved.total, 0);
});

// verifies: B-f43ba032, B-ce4255b0
test("unchanged-blob reuse matches naive full-tree baseline audit across changed test-paths, S8 files, duplicate nameless rows, and globs", () => {
  const workspace = initRepo("gdd-delta-equiv-");
  assert.equal(gddJson(workspace, ["init"]).data.ok, true);
  gddJson(workspace, ["behavior", "capture", "--statement", "Glob behavior.", "--applies-to", "src/*.mjs", "--file-grain", "src/*.mjs|glob spans every module in src"]).data;
  gddJson(workspace, ["behavior", "capture", "--statement", "Python script rule.", "--applies-to", "scripts/check.py"]).data;
  write(workspace, "src/keep.mjs", "function keepBare() { return 1; }\n(function () { return 1; })();\n(function () { return 2; })();\n");
  write(workspace, "src/helper-turned-test.mjs", "import test from 'node:test';\ntest('now a test', () => {});\n");
  write(workspace, "scripts/check.py", "print('ok')\n");
  const baseSha = commit(workspace, "base");

  // Change .gdd/test-paths.json so src/helper-turned-test.mjs changes test classification between REV and HEAD!
  assert.equal(gddJson(workspace, ["test-paths", "set", "--add", "src/*-turned-test.mjs", "--approved-by", "Rodney Willis"]).data.ok, true);
  // Modify S8 file and add another duplicate nameless declaration in src/keep.mjs
  write(workspace, "scripts/check.py", "# governs: B-00000000\nprint('ok')\n");
  write(workspace, "src/keep.mjs", "function keepBare() { return 1; }\n(function () { return 1; })();\n(function () { return 2; })();\n(function () { return 3; })();\n");
  git(workspace, "add", "-A");

  const flags = new Map([["anchors", [true]], ["base", [baseSha]]]);
  const ctx = makeContext("audit", flags);
  ctx.workspace = workspace;
  const optimized = anchorAuditReport(ctx, { baseCommit: baseSha, prefixes: [], reuseUnchanged: true });
  const naive = anchorAuditReport(ctx, { baseCommit: baseSha, prefixes: [], reuseUnchanged: false });
  assert.deepEqual(optimized, naive, "unchanged-blob optimization must equal naive full-tree baseline audit");
  assertDeltaIdentity(optimized);
});

// verifies: B-f43ba032, B-ce4255b0
test("audit --anchors --base respects --path prefixes identically across baseline and working tree", () => {
  const workspace = initRepo("gdd-delta-path-");
  write(workspace, "keep/a.mjs", "function baseKeep() { return 1; }\n");
  write(workspace, "skip/b.mjs", "function baseSkip() { return 2; }\n");
  const baseSha = commit(workspace, "base");

  write(workspace, "keep/c.mjs", "function newKeep() { return 3; }\n");
  write(workspace, "skip/d.mjs", "function newSkip() { return 4; }\n");
  git(workspace, "add", "-A");

  const res = gddJson(workspace, ["audit", "--anchors", "--base", baseSha, "--path", "./keep/"]);
  assert.equal(res.status, 0);
  assertDeltaIdentity(res.data);
  assert.deepEqual(res.data.base_delta.baseline_counts.unclassified, 1);
  assert.deepEqual(res.data.base_delta.introduced.unclassified.map((r) => r.path), ["keep/c.mjs"]);
  assert.equal(res.data.counts.unclassified, 2);
});

// verifies: B-f43ba032, B-ce4255b0
test("audit --anchors --base rejects invalid flags, mode conflicts, leading dashes, bare values, and bad commits with invalid_value", () => {
  const workspace = initRepo("gdd-delta-invalid-");
  assert.equal(gddJson(workspace, ["init"]).data.ok, true);
  write(workspace, "src/a.mjs", "// governs: none\nexport const x = 1;\n");
  commit(workspace, "init");

  const cases = [
    ["audit", "--base", "HEAD"],
    ["audit", "--behavior-evidence", "--base", "HEAD"],
    ["audit", "--outcomes", "--base", "HEAD"],
    ["audit", "--all", "--base", "HEAD"],
    ["audit", "--ci", "--base", "HEAD"],
    ["audit", "--anchors", "--behavior-evidence", "--base", "HEAD"],
    ["audit", "--anchors", "--outcomes", "--base", "HEAD"],
    ["audit", "--anchors", "--all", "--base", "HEAD"],
    ["audit", "--anchors", "--ci", "--base", "HEAD"],
    ["audit", "--anchors", "--goal", "GOAL-2026-11-none", "--base", "HEAD"],
    ["audit", "--anchors", "--base"],
    ["audit", "--anchors", "--base", ""],
    ["audit", "--anchors", "--base", "   "],
    ["audit", "--anchors", "--base", "-foo"],
    ["audit", "--anchors", "--base=--amend"],
    ["audit", "--anchors", "--base", "HEAD", "--base", "HEAD"],
    ["audit", "--anchors", "--base", "deadbeef00000000"],
  ];

  for (const args of cases) {
    const res = gddJson(workspace, args);
    assert.equal(res.status, 1, `expected non-zero exit for ${JSON.stringify(args)}`);
    assert.equal(res.data.ok, false);
    assert.equal(res.data.code, "invalid_value", `expected invalid_value for ${JSON.stringify(args)}: ${JSON.stringify(res.data)}`);
  }

  // Outside a git repository -> invalid_value
  const nonGit = fixtureDir("gdd-delta-nongit-");
  const outside = gddJson(nonGit, ["audit", "--anchors", "--base", "HEAD"]);
  assert.equal(outside.status, 1);
  assert.equal(outside.data.code, "invalid_value");
});

// verifies: B-473384e9
test("gdd preflight --goal reports full-repo informational anchor_delta in close mode, renders summary line, skips certify mode, and never blocks on introduced debt", () => {
  const workspace = initRepo("gdd-delta-preflight-");
  assert.equal(gddJson(workspace, ["init"]).data.ok, true);
  // Pre-existing legacy debt at base
  write(workspace, "src/mod.mjs", "// governs: none\nexport function mod() { return 0; }\n");
  write(workspace, "src/legacy.mjs", "export function legacy() { return 1; }\n");
  const baseFns = Array.from({ length: 12 }, (_, i) => `// governs: none\nexport function extra${i}() { return ${i}; }`).join("\n");
  write(workspace, "src/extra.mjs", `${baseFns}\n`);
  write(workspace, "src/base-test.test.mjs", "import test from 'node:test';\n// verifies: none -- baseline compliant non-debt explanation\ntest('base ok', () => {});\n");
  const baseSha = commit(workspace, "base");

  const defect = gddJson(workspace, ["behavior", "capture", "--statement", "Preflight delta rule.", "--applies-to", "src/mod.mjs", "--defect", "needs file grain"]).data.behavior_id;
  const goal = gddJson(workspace, ["goal", "start", "--title", "Delta preflight", "--outcome", "Delta visible", "--success", "Delta renders", "--from-defect", defect, ...FIXTURE_NONE, "--technical", "Preflight anchor_delta fixture"]).data.goal_id;
  assert.equal(gddJson(workspace, ["test", "registry", "init", "--goal", goal, "--empty", "--reason", "Fixture goal uses empty registry for preflight delta test"]).data.ok, true);
  assert.equal(gddJson(workspace, ["behavior", "amend", "--behavior", defect, "--goal", goal, "--statement", "Preflight delta rule holds.", "--file-grain", "src/mod.mjs|Fixture rule spans the whole module cleanly", "--resolves-defect"]).data.ok, true);
  commit(workspace, "goal metadata");

  // Introduce >10 unclassified declarations in tracked src/extra.mjs + a new compliant verifies: none (uncommitted so behavior_gates stays pass and dirty stays warn)
  const manyFns = Array.from({ length: 12 }, (_, i) => `export function extra${i}() { return ${i}; }`).join("\n");
  write(workspace, "src/extra.mjs", `${manyFns}\n`);
  write(workspace, "src/base-test.test.mjs", [
    "import test from 'node:test';",
    "// verifies: none -- baseline compliant non-debt explanation",
    "test('base ok', () => {});",
    "// verifies: none -- newly added compliant non-debt explanation",
    "test('new ok', () => {});",
    "",
  ].join("\n"));

  const beforeHash = treeHash(workspace);
  const pf = gddJson(workspace, ["preflight", "--goal", goal], { useSessionFixture: true });
  const afterHash = treeHash(workspace);
  assert.equal(afterHash, beforeHash, "preflight must not mutate workspace");
  assert.equal(pf.status, 0, JSON.stringify(pf.data));
  assert.equal(pf.data.ok, true, "introduced_total > 0 must never block preflight");
  assert.equal(pf.data.checks.anchor_delta, "pass");
  assert.ok(pf.data.anchor_delta, "expected anchor_delta in close mode");
  assert.equal(pf.data.anchor_delta.base_commit, baseSha);
  assert.equal(pf.data.anchor_delta.introduced_total, 12);
  assert.equal(pf.data.anchor_delta.resolved_total, 0);
  assert.equal(pf.data.anchor_delta.repo_total, 13);
  assert.equal(pf.data.anchor_delta.sample_truncated, true);
  assert.equal(pf.data.anchor_delta.introduced_sample.length, 10);
  assert.equal(pf.data.anchor_delta.introduced_counts.test_verifies_none, undefined, "test_verifies_none must be excluded from 8 debt categories");

  const textRes = gddRaw(workspace, ["preflight", "--goal", goal], { useSessionFixture: true });
  assert.equal(textRes.status, 0);
  assert.match(textRes.stdout, new RegExp(`Anchor delta vs ${baseSha.slice(0, 7)}: introduced=12, resolved=0, repo_total=13`));

  // Verify mode === "certify" skips anchor_delta and does not populate it
  const certifyCtx = makeContext("preflight", new Map());
  certifyCtx.workspace = workspace;
  const certResult = collectPreflight(certifyCtx, { goalId: goal, mode: "certify", sessionAdmitted: true });
  assert.equal(certResult.checks.anchor_delta, "skipped");
  assert.equal(certResult.anchor_delta, undefined);
});

// verifies: B-473384e9
test("gdd preflight --goal emits non-blocking anchor_delta_base_unavailable and anchor_delta_unavailable warnings without blocking", () => {
  const workspace = initRepo("gdd-delta-preflight-warn-");
  assert.equal(gddJson(workspace, ["init"]).data.ok, true);
  write(workspace, "src/mod.mjs", "// governs: none\nexport const x = 1;\n");
  commit(workspace, "base");

  const defect = gddJson(workspace, ["behavior", "capture", "--statement", "Warn rule.", "--applies-to", "src/mod.mjs", "--defect", "warn"]).data.behavior_id;
  const goal = gddJson(workspace, ["goal", "start", "--title", "Warn preflight", "--outcome", "Warns cleanly", "--success", "Non-blocking warnings", "--from-defect", defect, ...FIXTURE_NONE, "--technical", "Preflight warning fixture"]).data.goal_id;
  assert.equal(gddJson(workspace, ["test", "registry", "init", "--goal", goal, "--empty", "--reason", "Fixture goal uses empty registry for preflight warn test"]).data.ok, true);
  assert.equal(gddJson(workspace, ["behavior", "amend", "--behavior", defect, "--goal", goal, "--statement", "Warn rule holds.", "--file-grain", "src/mod.mjs|Fixture rule covers the whole module", "--resolves-defect"]).data.ok, true);
  commit(workspace, "fix");

  // Case 1: unresolvable base_commit (shallow clone simulation) -> anchor_delta_base_unavailable (no anchor_delta blocker)
  const goalPath = join(workspace, ".gdd/goals", goal, "goal.json");
  const goalObj = JSON.parse(readFileSync(goalPath, "utf8"));
  writeFileSync(goalPath, JSON.stringify({ ...goalObj, base_commit: "0123456789abcdef0123456789abcdef01234567" }, null, 2));
  const shallowPf = gddJson(workspace, ["preflight", "--goal", goal], { useSessionFixture: true });
  assert.equal(shallowPf.data.blockers.every((b) => b.gate !== "anchor_delta"), true, JSON.stringify(shallowPf.data.blockers));
  assert.equal(shallowPf.data.checks.anchor_delta, "warn");
  assert.equal(shallowPf.data.anchor_delta, undefined);
  assert.equal(shallowPf.data.warnings.some((w) => w.gate === "anchor_delta" && w.code === "anchor_delta_base_unavailable"), true);

  // Case 2: historical REV has invalid .gdd/test-paths.json while HEAD is valid -> exits 0 with anchor_delta_unavailable
  writeFileSync(goalPath, JSON.stringify(goalObj, null, 2));
  write(workspace, ".gdd/test-paths.json", "{ invalid json\n");
  const badBaseSha = commit(workspace, "bad test-paths at rev");
  rmSync(join(workspace, ".gdd/test-paths.json"));
  commit(workspace, "remove bad test-paths at head");
  writeFileSync(goalPath, JSON.stringify({ ...goalObj, base_commit: badBaseSha }, null, 2));
  const corruptRevPf = gddJson(workspace, ["preflight", "--goal", goal], { useSessionFixture: true });
  assert.equal(corruptRevPf.status, 0, JSON.stringify(corruptRevPf.data));
  assert.equal(corruptRevPf.data.ok, true);
  assert.equal(corruptRevPf.data.checks.anchor_delta, "warn");
  assert.equal(corruptRevPf.data.anchor_delta, undefined);
  assert.equal(corruptRevPf.data.warnings.some((w) => w.gate === "anchor_delta" && w.code === "anchor_delta_unavailable" && w.details?.source_code === "test_paths_invalid"), true);

  // Case 2b: invalid .gdd/test-paths.json at HEAD also keeps anchor_delta non-blocking (no anchor_delta blocker)
  writeFileSync(goalPath, JSON.stringify(goalObj, null, 2));
  write(workspace, ".gdd/test-paths.json", "{ invalid json\n");
  const corruptTpPf = gddJson(workspace, ["preflight", "--goal", goal], { useSessionFixture: true });
  assert.equal(corruptTpPf.data.blockers.every((b) => b.gate !== "anchor_delta"), true, JSON.stringify(corruptTpPf.data.blockers));
  assert.equal(corruptTpPf.data.checks.anchor_delta, "warn");
  assert.equal(corruptTpPf.data.anchor_delta, undefined);
  assert.equal(corruptTpPf.data.warnings.some((w) => w.gate === "anchor_delta" && w.code === "anchor_delta_unavailable" && w.details?.source_code === "test_paths_invalid"), true);

  // Case 3: goal with no base_commit -> checks.anchor_delta === "skipped"
  rmSync(join(workspace, ".gdd/test-paths.json"));
  const { base_commit: _omit, ...noBaseObj } = goalObj;
  writeFileSync(goalPath, JSON.stringify(noBaseObj, null, 2));
  const noBasePf = gddJson(workspace, ["preflight", "--goal", goal], { useSessionFixture: true });
  assert.equal(noBasePf.status, 0, JSON.stringify(noBasePf.data));
  assert.equal(noBasePf.data.checks.anchor_delta, "skipped");
  assert.equal(noBasePf.data.anchor_delta, undefined);
});

// verifies: B-f43ba032, B-ce4255b0
test("audit --anchors --base HEAD on clean process-source checkout returns zero introduced and resolved debt without mutating git status", (t) => {
  const status = execFileSync("git", ["-C", REPO_ROOT, "status", "--short"], { encoding: "utf8" }).trim();
  if (status.length > 0) {
    t.skip("requires clean checkout to verify zero dirty delta on HEAD");
    return;
  }
  const res = gddJson(REPO_ROOT, ["audit", "--anchors", "--base", "HEAD"]);
  assert.equal(res.status, 0);
  assert.equal(res.data.ok, true);
  assertDeltaIdentity(res.data);
  assert.equal(res.data.base_delta.delta_counts.introduced.total, 0);
  assert.equal(res.data.base_delta.delta_counts.resolved.total, 0);
  const afterStatus = execFileSync("git", ["-C", REPO_ROOT, "status", "--short"], { encoding: "utf8" }).trim();
  assert.equal(afterStatus, "");
});
