/* Process designer: Rodney Willis */
// Cross-platform git merge drivers (gdd-behavior, gdd-outcome, gdd-events),
// installMergeBoundary / ensureMergeDriver multi-driver semantics, and unified
// `gdd reconcile --all` tests.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BEHAVIOR_MERGE_DECLARATION, BEHAVIOR_VERIFICATIONS_MERGE_DECLARATION, GOAL_EVENTS_MERGE_DECLARATION, MERGE_DECLARATION,
  OUTCOME_MERGE_DECLARATION, SESSION_MERGE_DECLARATION, ensureMergeDriver, installMergeBoundary,
} from "../lib/bundle.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const controller = join(processRoot, "gdd.mjs");
const ROOT_WORKSPACE = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");

function gdd(workspace, ...args) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", workspace, "--actor", "reconcile-tester", ...args],
    { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } },
  );
  assert.ok(result.stdout, `missing stdout for ${args.join(" ")}: ${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function gddRaw(workspace, ...args) {
  return spawnSync(
    process.execPath,
    [controller, "--workspace", workspace, "--actor", "reconcile-tester", ...args],
    { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } },
  );
}

function mergeDriver(cwd, ...args) {
  return spawnSync(process.execPath, [controller, "merge-driver", ...args], { cwd, encoding: "utf8" });
}

function git(dir, ...args) {
  return spawnSync(
    "git",
    ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8" },
  );
}

function commitAll(dir, message) {
  assert.equal(git(dir, "add", "-A").status, 0);
  const res = git(dir, "commit", "--quiet", "-m", message);
  assert.equal(res.status, 0, res.stderr);
}

function gitConfigGet(dir, key) {
  const res = git(dir, "config", "--local", "--get", key);
  return res.status === 0 ? res.stdout.trim() : null;
}

function initRepo(prefix) {
  const root = fixtureDir(prefix);
  assert.equal(git(root, "init", "--quiet", "--initial-branch=main").status, 0);
  assert.equal(gdd(root, "init").ok, true);
  return root;
}

function makeBehavior({
  id = "B-11223344",
  statement = "Behavior statement is clear and testable",
  applies_to = ["src/a.mjs"],
  file_grain,
  amended_by,
  supports = ["O-11223344"],
  plumbing,
  updated_at = "2026-11-20T00:00:00Z",
} = {}) {
  const record = {
    schema_version: "1.0",
    id,
    statement,
    status: "active",
    applies_to,
    source: { captured_by: "implementation", goal_id: "GOAL-2026-11-base" },
    ...(plumbing ? { plumbing } : { supports }),
    ...(file_grain !== undefined ? { file_grain } : {}),
    ...(amended_by !== undefined ? { amended_by } : {}),
    created_at: "2026-11-10T00:00:00Z",
    updated_at,
  };
  return record;
}

function makeOutcome({
  id = "O-11223344",
  statement = "Outcome statement for parallel worktree users",
  goal_ids = ["GOAL-2026-11-base"],
  idea_ids = ["IDEA-2026-11-base"],
  plans = ["plan-a.md"],
  amended_by = [],
  approvals = [],
  history = [{ at: "2026-11-10T00:00:00Z", actor: "tester", action: "propose" }],
  updated_at = "2026-11-20T00:00:00Z",
} = {}) {
  return {
    schema_version: "1.0",
    id,
    statement,
    area_id: "AREA-test-area",
    status: "confirmed",
    kind: "delivered",
    source: { goal_ids, idea_ids, plans },
    proposed_by: { actor: "tester", goal_id: "GOAL-2026-11-base", at: "2026-11-10T00:00:00Z" },
    amended_by,
    approvals,
    history,
    created_at: "2026-11-10T00:00:00Z",
    updated_at,
  };
}

// verifies: B-aeafff2c, B-87833ded, B-5d6fadee
test("installMergeBoundary configures all gdd-* drivers and ensureMergeDriver checks declared drivers independently", () => {
  const root = initRepo("gdd-drivers-install-");
  const first = installMergeBoundary(root);
  assert.equal(first.gitattributes, "appended");
  assert.equal(first.merge_driver, "defined");

  const attrs = readFileSync(join(root, ".gitattributes"), "utf8").split("\n");
  for (const decl of [
    MERGE_DECLARATION,
    SESSION_MERGE_DECLARATION,
    BEHAVIOR_VERIFICATIONS_MERGE_DECLARATION,
    BEHAVIOR_MERGE_DECLARATION,
    OUTCOME_MERGE_DECLARATION,
    GOAL_EVENTS_MERGE_DECLARATION,
  ]) {
    assert.ok(attrs.includes(decl), `missing .gitattributes entry: ${decl}`);
  }

  assert.equal(gitConfigGet(root, "merge.ours.driver"), "true");
  assert.equal(gitConfigGet(root, "merge.gdd-behavior.driver"), "node .gdd-controller/gdd.mjs merge-driver behavior %O %A %B %P");
  assert.equal(gitConfigGet(root, "merge.gdd-outcome.driver"), "node .gdd-controller/gdd.mjs merge-driver outcome %O %A %B %P");
  assert.equal(gitConfigGet(root, "merge.gdd-events.driver"), "node .gdd-controller/gdd.mjs merge-driver events %O %A %B %P");
  assert.equal(gitConfigGet(root, "merge.union.driver"), null, "never invent local config for built-in merge=union");

  const second = installMergeBoundary(root);
  assert.equal(second.gitattributes, "unchanged");
  assert.equal(second.merge_driver, "unchanged");

  // Checkout declaring only the three gdd-* drivers (like process_source root .gitattributes).
  const sourceStyle = initRepo("gdd-drivers-source-style-");
  writeFileSync(
    join(sourceStyle, ".gitattributes"),
    `${SESSION_MERGE_DECLARATION}\n${BEHAVIOR_MERGE_DECLARATION}\n${OUTCOME_MERGE_DECLARATION}\n${GOAL_EVENTS_MERGE_DECLARATION}\n`,
  );
  const beforeAttrs = readFileSync(join(sourceStyle, ".gitattributes"), "utf8");
  assert.equal(ensureMergeDriver(sourceStyle), "defined");
  assert.equal(readFileSync(join(sourceStyle, ".gitattributes"), "utf8"), beforeAttrs, "ensureMergeDriver never mutates .gitattributes");
  assert.equal(gitConfigGet(sourceStyle, "merge.ours.driver"), null, "undeclared merge=ours must not be configured");
  assert.equal(gitConfigGet(sourceStyle, "merge.gdd-behavior.driver"), "node .gdd-controller/gdd.mjs merge-driver behavior %O %A %B %P");
  assert.equal(ensureMergeDriver(sourceStyle), "unchanged");

  // Ordinary command re-asserts declared drivers; early merge-driver skips ensureMergeDriver.
  assert.equal(git(sourceStyle, "config", "--local", "--unset", "merge.gdd-events.driver").status, 0);
  const repoRes = gdd(sourceStyle, "repo");
  assert.equal(repoRes.ok, true, JSON.stringify(repoRes));
  assert.equal(gitConfigGet(sourceStyle, "merge.gdd-events.driver"), "node .gdd-controller/gdd.mjs merge-driver events %O %A %B %P");

  assert.equal(git(sourceStyle, "config", "--local", "--unset", "merge.gdd-events.driver").status, 0);
  const badDriver = mergeDriver(sourceStyle, "invalid-kind");
  assert.equal(badDriver.status, 2);
  assert.equal(gitConfigGet(sourceStyle, "merge.gdd-events.driver"), null, "early merge-driver must not run ensureMergeDriver");

  // Verify root process_source .gitattributes declares all three gdd-* drivers and verifications.jsonl merge=union.
  const rootAttrs = readFileSync(join(ROOT_WORKSPACE, ".gitattributes"), "utf8").split(/\r?\n/);
  assert.ok(rootAttrs.includes(BEHAVIOR_VERIFICATIONS_MERGE_DECLARATION));
  assert.ok(rootAttrs.includes(BEHAVIOR_MERGE_DECLARATION));
  assert.ok(rootAttrs.includes(OUTCOME_MERGE_DECLARATION));
  assert.ok(rootAttrs.includes(GOAL_EVENTS_MERGE_DECLARATION));
});

// verifies: B-87833ded
test("ensureMergeDriver returns unwritable when local git config cannot be written", () => {
  const root = initRepo("gdd-driver-unwritable-");
  writeFileSync(join(root, ".gitattributes"), `${BEHAVIOR_MERGE_DECLARATION}\n`);
  const gitDir = join(root, ".git");
  chmodSync(gitDir, 0o555);
  try {
    // Only assert unwritable when running as non-root where 0o555 on .git blocks lockfile creation.
    if (process.getuid && process.getuid() !== 0) {
      assert.equal(ensureMergeDriver(root), "unwritable");
    }
  } finally {
    chmodSync(gitDir, 0o755);
  }
});

// verifies: B-631fc0a0
test("merge-driver exits 2 on stderr without touching %A for invalid kind or fewer than 4 args (Rule 17)", () => {
  const dir = fixtureDir("gdd-driver-bad-args-");
  const o = join(dir, "base.json");
  const a = join(dir, "ours.json");
  const b = join(dir, "theirs.json");
  writeFileSync(o, "{}\n");
  writeFileSync(a, "{\"keep\":\"untouched\"}\n");
  writeFileSync(b, "{}\n");

  const badKind = mergeDriver(dir, "unknown-kind", o, a, b, ".gdd/behaviors/B-11223344.json");
  assert.equal(badKind.status, 2);
  assert.match(badKind.stderr, /Usage: gdd merge-driver/);
  assert.equal(readFileSync(a, "utf8"), "{\"keep\":\"untouched\"}\n");

  const tooFew = mergeDriver(dir, "behavior", o, a);
  assert.equal(tooFew.status, 2);
  assert.match(tooFew.stderr, /Usage: gdd merge-driver/);
  assert.equal(readFileSync(a, "utf8"), "{\"keep\":\"untouched\"}\n");
});

// verifies: B-631fc0a0, B-e5cfcea3
test("merge-driver behavior handles 3-way %O deletion, CRLF inputs, remove-vs-edit conflicts, and disjoint-line substantive fallback", () => {
  const root = initRepo("gdd-driver-behavior-unit-");
  const tmp = fixtureDir("gdd-driver-behavior-tmp-");
  const o = join(tmp, "O.json");
  const a = join(tmp, "A.json");
  const b = join(tmp, "B.json");

  // 1. 3-way %O deletion preservation + disjoint addition + CRLF input -> exit 0, LF JSON.
  const baseRec = makeBehavior({
    applies_to: ["src/keep.mjs", "src/remove-in-ours.mjs", "src/remove-in-theirs.mjs"],
    file_grain: [
      { path: "src/keep.mjs", why: "Keep this existing file grain explanation long enough" },
      { path: "src/remove-in-theirs.mjs", why: "Remove this entry deliberately on theirs side" },
    ],
    updated_at: "2026-11-20T00:00:00Z",
  });
  const oursRec = makeBehavior({
    applies_to: ["src/keep.mjs", "src/remove-in-theirs.mjs", "src/added-ours.mjs"],
    file_grain: [
      { path: "src/keep.mjs", why: "Keep this existing file grain explanation long enough" },
      { path: "src/remove-in-theirs.mjs", why: "Remove this entry deliberately on theirs side" },
    ],
    updated_at: "2026-11-21T00:00:00Z",
  });
  const theirsRec = makeBehavior({
    applies_to: ["src/keep.mjs", "src/remove-in-ours.mjs", "src/added-theirs.mjs"],
    file_grain: [
      { path: "src/keep.mjs", why: "Keep this existing file grain explanation long enough" },
      { path: "src/added-grain.mjs", why: "Added new file grain entry on theirs branch cleanly" },
    ],
    updated_at: "2026-11-22T00:00:00Z",
  });
  writeFileSync(o, JSON.stringify(baseRec, null, 2).replace(/\n/g, "\r\n") + "\r\n");
  writeFileSync(a, JSON.stringify(oursRec, null, 2).replace(/\n/g, "\r\n") + "\r\n");
  writeFileSync(b, JSON.stringify(theirsRec, null, 2).replace(/\n/g, "\r\n") + "\r\n");

  const okMerge = mergeDriver(root, "behavior", o, a, b, ".gdd/behaviors/B-11223344.json");
  assert.equal(okMerge.status, 0, okMerge.stderr);
  const mergedRaw = readFileSync(a, "utf8");
  assert.equal(mergedRaw.includes("\r"), false, "output must be normalized LF");
  const merged = JSON.parse(mergedRaw);
  assert.deepEqual(merged.applies_to, ["src/keep.mjs", "src/added-ours.mjs", "src/added-theirs.mjs"]);
  assert.deepEqual(merged.file_grain, [
    { path: "src/keep.mjs", why: "Keep this existing file grain explanation long enough" },
    { path: "src/added-grain.mjs", why: "Added new file grain entry on theirs branch cleanly" },
  ]);
  assert.equal(merged.updated_at, "2026-11-22T00:00:00Z");

  // 2. Remove-vs-edit on file_grain -> must refuse & write conflict markers, exit 1.
  const baseEdit = makeBehavior({
    file_grain: [{ path: "src/shared.mjs", why: "Original file grain explanation for shared module" }],
  });
  const oursRemoved = makeBehavior({ file_grain: [] });
  const theirsEdited = makeBehavior({
    file_grain: [{ path: "src/shared.mjs", why: "Edited file grain explanation for shared module!" }],
  });
  writeFileSync(o, JSON.stringify(baseEdit, null, 2) + "\n");
  writeFileSync(a, JSON.stringify(oursRemoved, null, 2) + "\n");
  writeFileSync(b, JSON.stringify(theirsEdited, null, 2) + "\n");
  const rve = mergeDriver(root, "behavior", o, a, b, ".gdd/behaviors/B-11223344.json");
  assert.equal(rve.status, 1);
  assert.match(readFileSync(a, "utf8"), /^<{7} ours/m);

  // 3a. Disjoint single-field semantic change against %O (ours changed statement, theirs added applies_to) -> auto-merges cleanly (exit 0).
  const baseDisjoint = makeBehavior({ statement: "Base behavior statement", applies_to: ["src/a.mjs"] });
  const oursDisjoint = makeBehavior({ statement: "Ours changed statement", applies_to: ["src/a.mjs"], updated_at: "2026-11-21T00:00:00Z" });
  const theirsDisjoint = makeBehavior({ statement: "Base behavior statement", applies_to: ["src/a.mjs", "src/b.mjs"], updated_at: "2026-11-22T00:00:00Z" });
  writeFileSync(o, JSON.stringify(baseDisjoint, null, 2) + "\n");
  writeFileSync(a, JSON.stringify(oursDisjoint, null, 2) + "\n");
  writeFileSync(b, JSON.stringify(theirsDisjoint, null, 2) + "\n");
  const disjoint = mergeDriver(root, "behavior", o, a, b, ".gdd/behaviors/B-11223344.json");
  assert.equal(disjoint.status, 0, disjoint.stderr);
  const disjointMerged = JSON.parse(readFileSync(a, "utf8"));
  assert.equal(disjointMerged.statement, "Ours changed statement");
  assert.deepEqual(disjointMerged.applies_to, ["src/a.mjs", "src/b.mjs"]);

  // 3b. Cross-field incompatibility on disjoint lines (ours changed statement, theirs added acknowledged, identical updated_at) ->
  //     git merge-file would exit 0, so driver must write whole-file conflict block and exit 1.
  const baseGuard = makeBehavior({ statement: "Base behavior statement", applies_to: ["src/a.mjs"], updated_at: "2026-11-20T00:00:00Z" });
  const oursGuard = makeBehavior({ statement: "Ours changed statement", applies_to: ["src/a.mjs"], updated_at: "2026-11-20T00:00:00Z" });
  const theirsAck = {
    ...baseGuard,
    acknowledged: { commit: "a".repeat(40), at: "2026-11-22T00:00:00Z", by: "Rodney Willis" },
  };
  writeFileSync(o, JSON.stringify(baseGuard, null, 2) + "\n");
  writeFileSync(a, JSON.stringify(oursGuard, null, 2) + "\n");
  writeFileSync(b, JSON.stringify(theirsAck, null, 2) + "\n");
  const crossField = mergeDriver(root, "behavior", o, a, b, ".gdd/behaviors/B-11223344.json");
  assert.equal(crossField.status, 1);
  const crossFieldOut = readFileSync(a, "utf8");
  assert.match(crossFieldOut, /^<{7} ours\n[\s\S]*\n=======\n[\s\S]*\n>>>>>>> theirs\n$/);

  // 4. Filename ID mismatch (%P mismatch) -> exit 1 with markers.
  writeFileSync(o, JSON.stringify(baseRec, null, 2) + "\n");
  writeFileSync(a, JSON.stringify(oursRec, null, 2) + "\n");
  writeFileSync(b, JSON.stringify(theirsRec, null, 2) + "\n");
  const badName = mergeDriver(root, "behavior", o, a, b, ".gdd/behaviors/B-ffffffff.json");
  assert.equal(badName.status, 1);
  assert.match(readFileSync(a, "utf8"), /^<{7} ours/m);
});

// verifies: B-631fc0a0, B-e5cfcea3
test("merge-driver outcome preserves %O deletions on provenance sets and rejects disjoint substantive changes", () => {
  const root = initRepo("gdd-driver-outcome-unit-");
  const tmp = fixtureDir("gdd-driver-outcome-tmp-");
  const o = join(tmp, "O.json");
  const a = join(tmp, "A.json");
  const b = join(tmp, "B.json");

  const baseOut = makeOutcome({ goal_ids: ["GOAL-2026-11-base", "GOAL-2026-11-drop"], plans: ["p1.md"] });
  const oursOut = makeOutcome({
    goal_ids: ["GOAL-2026-11-base", "GOAL-2026-11-ours"],
    plans: ["p1.md"],
    history: [...baseOut.history, { at: "2026-11-21T00:00:00Z", actor: "a", action: "amend", goal_id: "GOAL-2026-11-ours" }],
  });
  const theirsOut = makeOutcome({
    goal_ids: ["GOAL-2026-11-base", "GOAL-2026-11-drop", "GOAL-2026-11-theirs"],
    plans: ["p1.md", "p2.md"],
    history: [...baseOut.history, { at: "2026-11-22T00:00:00Z", actor: "b", action: "amend", goal_id: "GOAL-2026-11-theirs" }],
  });
  writeFileSync(o, JSON.stringify(baseOut, null, 2) + "\n");
  writeFileSync(a, JSON.stringify(oursOut, null, 2) + "\n");
  writeFileSync(b, JSON.stringify(theirsOut, null, 2) + "\n");

  const okRes = mergeDriver(root, "outcome", o, a, b, ".gdd/outcomes/O-11223344.json");
  assert.equal(okRes.status, 0, okRes.stderr);
  const merged = JSON.parse(readFileSync(a, "utf8"));
  assert.deepEqual(merged.source.goal_ids, ["GOAL-2026-11-base", "GOAL-2026-11-ours", "GOAL-2026-11-theirs"]);
  assert.deepEqual(merged.source.plans, ["p1.md", "p2.md"]);
  assert.equal(merged.history.length, 3);

  // Single-sided semantic edit (only theirs changed statement) auto-merges cleanly in 3-way %O merge.
  const substantiveTheirs = makeOutcome({ statement: "Different outcome statement changed on theirs" });
  writeFileSync(a, JSON.stringify(baseOut, null, 2) + "\n");
  writeFileSync(b, JSON.stringify(substantiveTheirs, null, 2) + "\n");
  const singleSidedRes = mergeDriver(root, "outcome", o, a, b, ".gdd/outcomes/O-11223344.json");
  assert.equal(singleSidedRes.status, 0, singleSidedRes.stderr);
  assert.equal(JSON.parse(readFileSync(a, "utf8")).statement, "Different outcome statement changed on theirs");

  // Concurrent same-field edit (ours and theirs both changed statement) rejects with conflict markers.
  const substantiveOurs = makeOutcome({ statement: "Different outcome statement changed on ours" });
  writeFileSync(a, JSON.stringify(substantiveOurs, null, 2) + "\n");
  writeFileSync(b, JSON.stringify(substantiveTheirs, null, 2) + "\n");
  const badRes = mergeDriver(root, "outcome", o, a, b, ".gdd/outcomes/O-11223344.json");
  assert.equal(badRes.status, 1);
  assert.match(readFileSync(a, "utf8"), /^<{7} ours/m);
});

// verifies: B-631fc0a0, B-e5cfcea3
test("merge-driver events auto-merges LF/CRLF identical streams and rejects diverged events with diff3-aware markers", () => {
  const root = initRepo("gdd-driver-events-unit-");
  const tmp = fixtureDir("gdd-driver-events-tmp-");
  const o = join(tmp, "O.jsonl");
  const a = join(tmp, "A.jsonl");
  const b = join(tmp, "B.jsonl");

  const evt1 = {
    schema_version: "1.0",
    id: "EVT-000001",
    goal_id: "GOAL-2026-11-test",
    type: "goal.started",
    timestamp: "2026-11-20T00:00:00Z",
    actor: "tester",
    operation_id: "op-11111111",
    payload: {},
  };
  const evt2 = {
    schema_version: "1.0",
    id: "EVT-000002",
    goal_id: "GOAL-2026-11-test",
    type: "work.added",
    timestamp: "2026-11-21T00:00:00Z",
    actor: "tester",
    operation_id: "op-22222222",
    payload: { node_id: "WORK-0001" },
  };
  const evt3 = {
    schema_version: "1.0",
    id: "EVT-000003",
    goal_id: "GOAL-2026-11-test",
    type: "work.started",
    timestamp: "2026-11-22T00:00:00Z",
    actor: "tester",
    operation_id: "op-33333333",
    payload: { node_id: "WORK-0001" },
  };

  writeFileSync(o, `${JSON.stringify(evt1)}\n`);
  writeFileSync(a, `${JSON.stringify(evt1)}\n${JSON.stringify(evt2)}\n`);
  writeFileSync(b, `${JSON.stringify(evt1)}\r\n${JSON.stringify(evt2)}\r\n`);
  const sameRes = mergeDriver(root, "events", o, a, b, ".gdd/goals/GOAL-2026-11-test/events.jsonl");
  assert.equal(sameRes.status, 0, sameRes.stderr);
  assert.equal(readFileSync(a, "utf8").includes("\r"), false);

  // Diverged: ours did nothing beyond base, theirs appended evt2 -> disjoint lines in git merge-file,
  // MUST still write markers and exit 1 (snapshot split-brain guard).
  assert.equal(git(root, "config", "--local", "merge.conflictStyle", "diff3").status, 0);
  writeFileSync(o, `${JSON.stringify(evt1)}\n`);
  writeFileSync(a, `${JSON.stringify(evt1)}\n`);
  writeFileSync(b, `${JSON.stringify(evt1)}\n${JSON.stringify(evt2)}\n${JSON.stringify(evt3)}\n`);
  const divRes = mergeDriver(root, "events", o, a, b, ".gdd/goals/GOAL-2026-11-test/events.jsonl");
  assert.equal(divRes.status, 1);
  const conflicted = readFileSync(a, "utf8");
  assert.match(conflicted, /^<{7} ours/m);
  assert.match(conflicted, /^\|{7} base/m);
  assert.match(conflicted, /^>>>>>>> theirs/m);
});

// verifies: B-aeafff2c, B-631fc0a0, B-4a415a3b, B-930548bf, B-2d94f13b, B-700d3fde
test("real git merge with installed drivers auto-merges additive catalog files and gdd reconcile --all converges remaining additive goals, behaviors, outcomes, and sessions", () => {
  const root = initRepo("gdd-reconcile-all-e2e-");
  for (const sub of ["gdd.mjs", "commands", "lib", "manifests", "schemas"]) {
    cpSync(join(processRoot, sub), join(root, ".gdd-controller", sub), { recursive: true });
  }
  installMergeBoundary(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.mjs"), "export const a = 1;\n");
  writeFileSync(join(root, "src/b.mjs"), "export const b = 1;\n");
  writeFileSync(join(root, "src/c.mjs"), "export const c = 1;\n");

  // Setup area + outcome + behaviors + goal + session on main.
  const area = gdd(root, "area", "propose", "--name", "Parallel Merge Area", "--slug", "parallel-merge");
  assert.equal(area.ok, true);
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Parallel branches merge catalog metadata safely");
  assert.equal(out.ok, true);
  assert.equal(gdd(root, "outcome", "confirm", "--outcome", out.outcome_id, "--approved-by", "Rodney Willis").ok, true);

  const behA = gdd(root, "behavior", "capture", "--statement", "Behavior A stays unchanged", "--supports", out.outcome_id, "--applies-to", "src/a.mjs").behavior_id;
  const behB = gdd(root, "behavior", "capture", "--statement", "Behavior B stays unchanged", "--supports", out.outcome_id, "--applies-to", "src/b.mjs").behavior_id;
  const behAdd = gdd(root, "behavior", "capture", "--statement", "Additive behavior merges via git driver", "--supports", out.outcome_id, "--applies-to", "src/a.mjs").behavior_id;

  const goal = gdd(root, "goal", "start", "--title", "Parallel Goal", "--outcome", "It converges", "--success", "All checks pass", "--legacy-source", "e2e", "--approved-by", "Rodney Willis", "--preserves", behA, "--preserves", behB).goal_id;
  const sess = gdd(root, "session", "start", "--goal", goal, "--approved-by", "Rodney Willis", "--now", "2026-11-26T00:00:00Z");
  assert.equal(sess.ok, true, JSON.stringify(sess));
  const sessionId = sess.session.session_id;
  commitAll(root, "base");

  // Branch side: amends behA (mints EVT-000002 on goal), adds applies_to on behAdd, starts side goal (enrolling in session).
  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behA, "--statement", "Behavior A amended on side").ok, true);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behAdd, "--applies-to", "src/a.mjs", "--applies-to", "src/c.mjs").ok, true);
  const goalSide = gdd(root, "goal", "start", "--title", "Side Goal", "--outcome", "Side outcome", "--success", "Side ok", "--legacy-source", "side", "--approved-by", "Rodney Willis", "--now", "2026-11-26T00:05:00Z").goal_id;
  commitAll(root, "side");

  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behB, "--statement", "Behavior B amended on main").ok, true);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behAdd, "--applies-to", "src/a.mjs", "--applies-to", "src/b.mjs").ok, true);
  const goalMain = gdd(root, "goal", "start", "--title", "Main Goal", "--outcome", "Main outcome", "--success", "Main ok", "--legacy-source", "main", "--approved-by", "Rodney Willis", "--now", "2026-11-26T00:06:00Z").goal_id;
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-commit", "side");
  assert.equal(merged.status, 1, "goal events.jsonl conflict must halt git merge");
  // session.json is a gitignored disposable local projection (merge=union keeps both session events in .gdd/sessions/events.jsonl).
  assert.equal(git(root, "ls-files", "--", `.gdd/sessions/${sessionId}/session.json`).stdout.trim(), "");

  // behAdd was auto-merged by git's gdd-behavior driver!
  const behAddRecord = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behAdd}.json`), "utf8"));
  assert.deepEqual(behAddRecord.applies_to.sort(), ["src/a.mjs", "src/b.mjs", "src/c.mjs"]);

  // Also simulate conflicted additive behavior + outcome (e.g. cloned without driver before first gdd run)
  // so `reconcile --all` exercises ALL FOUR phases: goal -> behavior -> outcome -> session.
  const behExtra = makeBehavior({ id: "B-aabbccdd", applies_to: ["src/a.mjs"], supports: [out.outcome_id] });
  const behExtraOurs = { ...behExtra, applies_to: ["src/a.mjs", "src/b.mjs"] };
  const behExtraTheirs = { ...behExtra, applies_to: ["src/a.mjs", "src/c.mjs"] };
  writeFileSync(
    join(root, ".gdd/behaviors/B-aabbccdd.json"),
    `<<<<<<< HEAD\n${JSON.stringify(behExtraOurs, null, 2)}\n=======\n${JSON.stringify(behExtraTheirs, null, 2)}\n>>>>>>> side\n`,
  );

  const outExtraOurs = makeOutcome({ id: "O-aabbccdd", goal_ids: ["GOAL-2026-11-base", "GOAL-2026-11-ours"] });
  const outExtraTheirs = makeOutcome({ id: "O-aabbccdd", goal_ids: ["GOAL-2026-11-base", "GOAL-2026-11-theirs"] });
  writeFileSync(
    join(root, ".gdd/outcomes/O-aabbccdd.json"),
    `<<<<<<< HEAD\n${JSON.stringify(outExtraOurs, null, 2)}\n=======\n${JSON.stringify(outExtraTheirs, null, 2)}\n>>>>>>> side\n`,
  );

  // Dry-run preview first: zero disk writes, exit 0.
  const dry = gdd(root, "reconcile", "--all", "--dry-run", "--json");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.applied, false);
  assert.equal(dry.dry_run, true);
  assert.deepEqual(dry.resolved.map((r) => [r.kind, r.id, r.disposition]), [
    ["goal", goal, "would_auto_merge"],
    ["behavior", "B-aabbccdd", "would_auto_merge"],
    ["outcome", "O-aabbccdd", "would_auto_merge"],
    ["session", sessionId, "would_auto_merge"],
  ]);
  assert.match(readFileSync(join(root, `.gdd/goals/${goal}/events.jsonl`), "utf8"), /^<<<<<<< /m);

  // Live run: auto-merges all four phases without --approved-by!
  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.ok, true, JSON.stringify(live));
  assert.equal(live.applied, true);
  assert.deepEqual(live.resolved.map((r) => [r.kind, r.id, r.resolution]), [
    ["goal", goal, "auto_merged"],
    ["behavior", "B-aabbccdd", "auto_merged"],
    ["outcome", "O-aabbccdd", "auto_merged"],
    ["session", sessionId, "auto_merged"],
  ]);

  const goalJson = JSON.parse(readFileSync(join(root, `.gdd/goals/${goal}/goal.json`), "utf8"));
  assert.deepEqual(goalJson.constraints.map((c) => c.statement).sort(), [
    "Behavior A amended on side",
    "Behavior B amended on main",
  ]);
  const goalMd = readFileSync(join(root, `.gdd/goals/${goal}/goal.md`), "utf8");
  assert.match(goalMd, /Behavior A amended on side/);
  assert.match(goalMd, /Behavior B amended on main/);

  const sessionSnap = JSON.parse(readFileSync(join(root, `.gdd/sessions/${sessionId}/session.json`), "utf8"));
  assert.ok(sessionSnap.goal_ids.includes(goalSide));
  assert.ok(sessionSnap.goal_ids.includes(goalMain));

  // Re-running on now-clean workspace returns nothing_to_reconcile: true, exit 0.
  const clean = gdd(root, "reconcile", "--all", "--json");
  assert.equal(clean.ok, true);
  assert.equal(clean.nothing_to_reconcile, true);
  assert.deepEqual(clean.resolved, []);
});

// verifies: B-4a415a3b, B-700d3fde
test("reconcile --all handles partial additive + substantive/snapshot-only/session.json/malformed conflicts with reconcile_needs_selection", () => {
  const root = initRepo("gdd-reconcile-all-refusal-");
  const goal = gdd(root, "goal", "start", "--title", "Snapshot Conflict Goal", "--outcome", "Outcome", "--success", "Passes", "--legacy-source", "test", "--approved-by", "Rodney Willis").goal_id;
  commitAll(root, "base");

  // Clean workspace -> nothing_to_reconcile: true.
  const clean = gdd(root, "reconcile", "--all", "--json");
  assert.equal(clean.ok, true);
  assert.equal(clean.nothing_to_reconcile, true);

  // 1. Additive behavior (will auto-merge).
  const bAdd1 = makeBehavior({ id: "B-10000001", applies_to: ["src/a.mjs", "src/b.mjs"] });
  const bAdd2 = makeBehavior({ id: "B-10000001", applies_to: ["src/a.mjs", "src/c.mjs"] });
  writeFileSync(
    join(root, ".gdd/behaviors/B-10000001.json"),
    `<<<<<<< HEAD\n${JSON.stringify(bAdd1, null, 2)}\n=======\n${JSON.stringify(bAdd2, null, 2)}\n>>>>>>> side\n`,
  );

  // 2. Substantive behavior conflict (left untouched).
  const bSub1 = makeBehavior({ id: "B-20000002", statement: "Statement one" });
  const bSub2 = makeBehavior({ id: "B-20000002", statement: "Statement two" });
  const bSubConflict = `<<<<<<< HEAD\n${JSON.stringify(bSub1, null, 2)}\n=======\n${JSON.stringify(bSub2, null, 2)}\n>>>>>>> side\n`;
  writeFileSync(join(root, ".gdd/behaviors/B-20000002.json"), bSubConflict);

  // 3. Malformed JSON behavior (unreadable).
  writeFileSync(join(root, ".gdd/behaviors/B-30000003.json"), "{not valid json\n");

  // 4. goal.json conflicted while events.jsonl has NO markers -> goal_snapshot_conflicted.
  const goalText = readFileSync(join(root, `.gdd/goals/${goal}/goal.json`), "utf8");
  const goalConflicted = `<<<<<<< HEAD\n${goalText}=======\n${goalText}>>>>>>> side\n`;
  writeFileSync(join(root, `.gdd/goals/${goal}/goal.json`), goalConflicted);

  // 5. Conflicted working-tree session.json -> session_manual_reconcile_required.
  const sessDir = join(root, ".gdd/sessions/SESSION-111111111111111111111111");
  mkdirSync(sessDir, { recursive: true });
  const sessConflicted = "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> side\n";
  writeFileSync(join(sessDir, "session.json"), sessConflicted);

  // Dry-run previews all categories with exit 0 and zero writes.
  const dry = gdd(root, "reconcile", "--all", "--dry-run", "--json");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.status, 0);
  assert.equal(dry.applied, false);
  assert.equal(dry.resolved.length, 1);
  assert.equal(dry.resolved[0].disposition, "would_auto_merge");
  assert.equal(dry.unresolved.length, 3);
  assert.ok(dry.unresolved.every((item) => item.disposition === "needs_selection"));
  assert.equal(dry.unreadable.length, 1);
  assert.equal(dry.unreadable[0].disposition, "unreadable");
  assert.match(readFileSync(join(root, ".gdd/behaviors/B-10000001.json"), "utf8"), /^<<<<<<< HEAD/m);

  // Live run commits additive fix and refuses reconcile_needs_selection (exit 1).
  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.status, 1);
  assert.equal(live.ok, false);
  assert.equal(live.code, "reconcile_needs_selection");
  assert.equal(live.details.resolved.length, 1);
  assert.equal(live.details.resolved[0].id, "B-10000001");
  assert.deepEqual(
    JSON.parse(readFileSync(join(root, ".gdd/behaviors/B-10000001.json"), "utf8")).applies_to,
    ["src/a.mjs", "src/b.mjs", "src/c.mjs"],
  );
  assert.equal(readFileSync(join(root, ".gdd/behaviors/B-20000002.json"), "utf8"), bSubConflict);
  assert.equal(readFileSync(join(root, `.gdd/goals/${goal}/goal.json`), "utf8"), goalConflicted);
  assert.equal(readFileSync(join(sessDir, "session.json"), "utf8"), sessConflicted);
  assert.ok(live.details.unresolved.some((u) => u.code === "goal_snapshot_conflicted" && /git checkout/.test(u.suggested_command)));
  assert.ok(live.details.unresolved.some((u) => u.code === "behavior_history_forked" && /behavior reconcile/.test(u.suggested_command)));
  assert.ok(live.details.unresolved.some((u) => u.code === "session_manual_reconcile_required" && /git checkout HEAD/.test(u.suggested_command)));
  assert.ok(live.details.unreadable.some((u) => u.id === "B-30000003" && u.code === "unreadable_state"));
});

// verifies: B-4a415a3b, B-5eda26cb, B-42eaa03c, B-e998c944, B-fa2ad83d, B-77407c06
test("reconcile closed input validation, --text rendering, help --json, and mcp exposure (Rule 17)", () => {
  const root = initRepo("gdd-reconcile-cli-gates-");

  // Missing --all -> missing_argument
  const missingAll = gdd(root, "reconcile");
  assert.equal(missingAll.status, 1);
  assert.equal(missingAll.code, "missing_argument");

  // --all=false -> invalid_value
  const allFalse = gdd(root, "reconcile", "--all=false");
  assert.equal(allFalse.status, 1);
  assert.equal(allFalse.code, "invalid_value");

  // Positional operand -> invalid_value
  const extraOp = gdd(root, "reconcile", "--all", "extra");
  assert.equal(extraOp.status, 1);
  assert.equal(extraOp.code, "invalid_value");

  // --approved-by / --select-from -> unknown_flag
  const approvedBy = gdd(root, "reconcile", "--all", "--approved-by", "Rodney Willis");
  assert.equal(approvedBy.status, 1);
  assert.equal(approvedBy.code, "unknown_flag");

  const selectFrom = gdd(root, "reconcile", "--all", "--select-from", "ours");
  assert.equal(selectFrom.status, 1);
  assert.equal(selectFrom.code, "unknown_flag");

  // --text mode prints human-readable output (status 0)
  const textOut = gddRaw(root, "reconcile", "--all", "--text");
  assert.equal(textOut.status, 0, textOut.stderr);
  assert.ok(textOut.stdout.trim().length > 0);
  assert.throws(() => JSON.parse(textOut.stdout), "--text should not emit raw JSON");

  // help --json includes reconcile and excludes merge-driver
  const helpRun = spawnSync(process.execPath, [controller, "help", "--json"], { encoding: "utf8" });
  assert.equal(helpRun.status, 0, helpRun.stderr);
  const helpJson = JSON.parse(helpRun.stdout);
  assert.ok(helpJson.commands.includes("reconcile"));
  assert.equal(helpJson.commands.includes("merge-driver"), false);

  // gdd mcp exposes reconcile without --approved-by and excludes merge-driver
  const reqs = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  ].join("\n") + "\n";
  const mcpRes = spawnSync(
    process.execPath,
    [controller, "--workspace", root, "mcp"],
    { input: reqs, encoding: "utf8" },
  );
  assert.equal(mcpRes.status, 0, mcpRes.stderr);
  const lines = mcpRes.stdout.trim().split("\n").map((l) => JSON.parse(l));
  const tools = lines[1].result.tools;
  const reconcileTool = tools.find((t) => t.name === "reconcile");
  assert.ok(reconcileTool, "reconcile must be exposed via gdd mcp");
  assert.equal(Object.hasOwn(reconcileTool.inputSchema.properties, "all"), true);
  assert.equal(Object.hasOwn(reconcileTool.inputSchema.properties, "approved-by"), false);
  assert.equal(Object.hasOwn(reconcileTool.inputSchema.properties, "select-from"), false);
  assert.equal(tools.some((t) => t.name === "merge-driver" || t.name === "merge_driver"), false);
});

// verifies: B-4a415a3b
test("reconcile --all selects theirs when ours holds replayable restatements and theirs holds work events", () => {
  const root = initRepo("gdd-reconcile-all-theirs-replay-");
  const area = gdd(root, "area", "propose", "--name", "Core", "--slug", "core");
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Core works cleanly");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(gdd(root, "outcome", "confirm", "--outcome", out.outcome_id, "--approved-by", "Rodney Willis").ok, true);
  const behA = gdd(root, "behavior", "capture", "--statement", "Behavior A original", "--supports", out.outcome_id, "--applies-to", "src/a.mjs").behavior_id;
  const goalRes = gdd(root, "goal", "start", "--title", "Asymmetric Merge Goal", "--outcome", "It converges", "--success", "All checks pass", "--legacy-source", "e2e", "--approved-by", "Rodney Willis", "--preserves", behA);
  assert.equal(goalRes.ok, true, JSON.stringify(goalRes));
  const goal = goalRes.goal_id;
  commitAll(root, "base");

  // Branch side (theirs): records work events on the goal (non-restatement).
  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  const work = gdd(root, "work", "add", "--goal", goal, "--title", "Goal branch work", "--satisfies", "SC-0001");
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.event.payload.node_id;
  assert.equal(gdd(root, "work", "start", "--goal", goal, "--node", workId).ok, true);
  commitAll(root, "side");

  // Main branch (ours): records a replayable behavior-amend restatement on the same goal.
  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behA, "--statement", "Behavior A amended on main").ok, true);
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-commit", "side");
  assert.equal(merged.status, 1, "goal events.jsonl conflict must halt git merge");

  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.ok, true, JSON.stringify(live));
  assert.equal(live.applied, true);
  assert.deepEqual(live.resolved.map((r) => [r.kind, r.id, r.resolution]), [
    ["goal", goal, "auto_merged"],
  ]);

  const goalJson = JSON.parse(readFileSync(join(root, `.gdd/goals/${goal}/goal.json`), "utf8"));
  assert.equal(goalJson.constraints[0].statement, "Behavior A amended on main");
  const graphJson = JSON.parse(readFileSync(join(root, `.gdd/goals/${goal}/graph.json`), "utf8"));
  assert.ok(graphJson.nodes.some((n) => n.id === workId && n.status === "active"));
});

// verifies: B-4a415a3b
test("reconcile --all reports malformed .gdd/sessions/events.jsonl outside active merge as unreadable", () => {
  const root = initRepo("gdd-reconcile-all-malformed-session-");
  const sessDir = join(root, ".gdd/sessions");
  mkdirSync(sessDir, { recursive: true });
  const broken = "{broken-session-json\n";
  writeFileSync(join(sessDir, "events.jsonl"), broken);

  const dry = gdd(root, "reconcile", "--all", "--dry-run", "--json");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.applied, false);
  assert.equal(dry.unreadable.length, 1);
  assert.equal(dry.unreadable[0].path, ".gdd/sessions/events.jsonl");
  assert.equal(dry.unreadable[0].code, "unreadable_state");
  assert.equal(dry.unreadable[0].disposition, "unreadable");

  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.status, 1);
  assert.equal(live.ok, false);
  assert.equal(live.code, "reconcile_needs_selection");
  assert.equal(live.details.unreadable.length, 1);
  assert.equal(live.details.unreadable[0].path, ".gdd/sessions/events.jsonl");
  assert.equal(live.details.unreadable[0].code, "unreadable_state");
  assert.equal(readFileSync(join(sessDir, "events.jsonl"), "utf8"), broken);
});

// verifies: B-4a415a3b
test("reconcile --all refreshes Phase-1 goal.md projections after Phases 2 and 3 resolve behaviors and outcomes", () => {
  const root = initRepo("gdd-reconcile-all-goal-md-refresh-");
  const area = gdd(root, "area", "propose", "--name", "Core", "--slug", "core");
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Clean outcome statement");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(gdd(root, "outcome", "confirm", "--outcome", out.outcome_id, "--approved-by", "Rodney Willis").ok, true);
  const behA = gdd(root, "behavior", "capture", "--statement", "Behavior A", "--supports", out.outcome_id, "--applies-to", "src/mine.mjs").behavior_id;
  const behB = gdd(root, "behavior", "capture", "--statement", "Behavior B", "--supports", out.outcome_id, "--applies-to", "src/mine.mjs").behavior_id;
  const behOther = gdd(root, "behavior", "capture", "--statement", "Unrelated behavior", "--supports", out.outcome_id, "--applies-to", "src/other.mjs").behavior_id;
  const goalRes = gdd(root, "goal", "start", "--title", "Projection Refresh Goal", "--outcome", "Clean projection", "--outcome-id", out.outcome_id, "--in", "src/mine.mjs", "--success", "No stale diagnostics", "--legacy-source", "e2e", "--approved-by", "Rodney Willis", "--preserves", behA, "--preserves", behB);
  assert.equal(goalRes.ok, true, JSON.stringify(goalRes));
  const goal = goalRes.goal_id;
  commitAll(root, "base");

  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behA, "--statement", "Behavior A updated").ok, true);
  commitAll(root, "side");

  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behB, "--statement", "Behavior B updated").ok, true);
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-commit", "side");
  assert.equal(merged.status, 1);

  // Inject additive conflicts into an unrelated behavior and the linked outcome before running reconcile --all.
  const otherBeh = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behOther}.json`), "utf8"));
  const otherBehOurs = { ...otherBeh, applies_to: ["src/other.mjs", "src/other-1.mjs"] };
  const otherBehTheirs = { ...otherBeh, applies_to: ["src/other.mjs", "src/other-2.mjs"] };
  writeFileSync(
    join(root, `.gdd/behaviors/${behOther}.json`),
    `<<<<<<< HEAD\n${JSON.stringify(otherBehOurs, null, 2)}\n=======\n${JSON.stringify(otherBehTheirs, null, 2)}\n>>>>>>> side\n`,
  );

  const outRec = JSON.parse(readFileSync(join(root, `.gdd/outcomes/${out.outcome_id}.json`), "utf8"));
  const outOurs = { ...outRec, source: { ...outRec.source, goal_ids: [...(outRec.source?.goal_ids || []), "GOAL-2026-11-ours"] } };
  const outTheirs = { ...outRec, source: { ...outRec.source, goal_ids: [...(outRec.source?.goal_ids || []), "GOAL-2026-11-theirs"] } };
  writeFileSync(
    join(root, `.gdd/outcomes/${out.outcome_id}.json`),
    `<<<<<<< HEAD\n${JSON.stringify(outOurs, null, 2)}\n=======\n${JSON.stringify(outTheirs, null, 2)}\n>>>>>>> side\n`,
  );

  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.ok, true, JSON.stringify(live));
  const goalMd = readFileSync(join(root, `.gdd/goals/${goal}/goal.md`), "utf8");
  assert.match(goalMd, /Clean outcome statement/);
  assert.doesNotMatch(goalMd, /unreadable/i);
});

// verifies: B-4a415a3b
test("reconcile --all defers Phase-2 goal.md refreshes and refreshes outcome proposed_by.goal_id projections", () => {
  const root = initRepo("gdd-reconcile-all-phase2-proposed-by-");
  const area = gdd(root, "area", "propose", "--name", "Core", "--slug", "core");
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const goalRes = gdd(root, "goal", "start", "--title", "Proposer Goal", "--outcome", "Clean proposer projection", "--in", "src/mine.mjs", "--success", "No stale diagnostics", "--legacy-source", "e2e", "--approved-by", "Rodney Willis");
  assert.equal(goalRes.ok, true, JSON.stringify(goalRes));
  const goal = goalRes.goal_id;
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Outcome proposed by goal", "--goal", goal);
  assert.equal(out.ok, true, JSON.stringify(out));
  const behMine = gdd(root, "behavior", "capture", "--statement", "Behavior for mine", "--supports", out.outcome_id, "--applies-to", "src/mine.mjs").behavior_id;
  const behLater = makeBehavior({ id: "B-ffffffff", applies_to: ["src/other.mjs"], supports: [out.outcome_id] });
  writeFileSync(join(root, ".gdd/behaviors/B-ffffffff.json"), JSON.stringify(behLater, null, 2) + "\n");
  commitAll(root, "base");

  // Conflicted Phase-2 behavior matching goal's --in path, a later conflicted unrelated behavior,
  // and a conflicted additive outcome linked via proposed_by.goal_id (while goal.json itself is clean).
  const mineRec = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behMine}.json`), "utf8"));
  writeFileSync(
    join(root, `.gdd/behaviors/${behMine}.json`),
    `<<<<<<< HEAD\n${JSON.stringify({ ...mineRec, applies_to: ["src/mine.mjs", "src/mine-a.mjs"] }, null, 2)}\n=======\n${JSON.stringify({ ...mineRec, applies_to: ["src/mine.mjs", "src/mine-b.mjs"] }, null, 2)}\n>>>>>>> side\n`,
  );
  writeFileSync(
    join(root, ".gdd/behaviors/B-ffffffff.json"),
    `<<<<<<< HEAD\n${JSON.stringify({ ...behLater, applies_to: ["src/other.mjs", "src/other-a.mjs"] }, null, 2)}\n=======\n${JSON.stringify({ ...behLater, applies_to: ["src/other.mjs", "src/other-b.mjs"] }, null, 2)}\n>>>>>>> side\n`,
  );
  const outRec = JSON.parse(readFileSync(join(root, `.gdd/outcomes/${out.outcome_id}.json`), "utf8"));
  writeFileSync(
    join(root, `.gdd/outcomes/${out.outcome_id}.json`),
    `<<<<<<< HEAD\n${JSON.stringify({ ...outRec, source: { ...outRec.source, goal_ids: [...(outRec.source?.goal_ids || []), "GOAL-2026-11-ours"] } }, null, 2)}\n=======\n${JSON.stringify({ ...outRec, source: { ...outRec.source, goal_ids: [...(outRec.source?.goal_ids || []), "GOAL-2026-11-theirs"] } }, null, 2)}\n>>>>>>> side\n`,
  );

  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.ok, true, JSON.stringify(live));
  const goalMd = readFileSync(join(root, `.gdd/goals/${goal}/goal.md`), "utf8");
  assert.match(goalMd, /Outcome proposed by goal/);
  assert.doesNotMatch(goalMd, /unreadable/i);
});

// verifies: B-631fc0a0, B-4a415a3b
test("gdd-events refuses diverged goal histories and reconcile --all refuses semantic and same-constraint forks cleanly", () => {
  const root = initRepo("gdd-reconcile-goal-semantic-fork-");
  for (const sub of ["gdd.mjs", "commands", "lib", "manifests", "schemas"]) {
    cpSync(join(processRoot, sub), join(root, ".gdd-controller", sub), { recursive: true });
  }
  installMergeBoundary(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.mjs"), "export const a = 1;\n");

  const area = gdd(root, "area", "propose", "--name", "Core", "--slug", "core");
  assert.equal(area.ok, true);
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Goal forks refuse cleanly");
  assert.equal(out.ok, true);
  assert.equal(gdd(root, "outcome", "confirm", "--outcome", out.outcome_id, "--approved-by", "Rodney Willis").ok, true);
  const beh = gdd(root, "behavior", "capture", "--statement", "Original rule", "--supports", out.outcome_id, "--applies-to", "src/a.mjs").behavior_id;

  const conflictGoalRes = gdd(root, "goal", "start", "--title", "Same-Constraint Fork", "--outcome", "Outcome", "--success", "Passes", "--legacy-source", "test-conflict", "--approved-by", "Rodney Willis", "--preserves", beh);
  assert.equal(conflictGoalRes.ok, true, JSON.stringify(conflictGoalRes));
  const conflictGoal = conflictGoalRes.goal_id;
  const semanticGoalRes = gdd(root, "goal", "start", "--title", "Semantic Work Fork", "--outcome", "Outcome", "--success", "Passes", "--legacy-source", "test-semantic", "--approved-by", "Rodney Willis");
  assert.equal(semanticGoalRes.ok, true, JSON.stringify(semanticGoalRes));
  const semanticGoal = semanticGoalRes.goal_id;
  commitAll(root, "base");

  // Side branch: amends beh AND adds work on semanticGoal.
  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  const sideBeh = gdd(root, "behavior", "amend", "--behavior", beh, "--statement", "Side amended rule");
  assert.equal(sideBeh.ok, true, JSON.stringify(sideBeh));
  const sideWork = gdd(root, "work", "add", "--goal", semanticGoal, "--title", "Side work", "--satisfies", "SC-0001", "--capability", "implement");
  assert.equal(sideWork.ok, true, JSON.stringify(sideWork));
  commitAll(root, "side");

  // Main branch: amends beh differently AND adds work on semanticGoal.
  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  const mainBeh = gdd(root, "behavior", "amend", "--behavior", beh, "--statement", "Main amended rule");
  assert.equal(mainBeh.ok, true, JSON.stringify(mainBeh));
  const mainWork = gdd(root, "work", "add", "--goal", semanticGoal, "--title", "Main work", "--satisfies", "SC-0001", "--capability", "implement");
  assert.equal(mainWork.ok, true, JSON.stringify(mainWork));
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-commit", "side");
  assert.equal(merged.status, 1, "gdd-events must refuse diverged goal journals");

  const conflictEventsBefore = readFileSync(join(root, `.gdd/goals/${conflictGoal}/events.jsonl`), "utf8");
  const semanticEventsBefore = readFileSync(join(root, `.gdd/goals/${semanticGoal}/events.jsonl`), "utf8");
  assert.match(conflictEventsBefore, /^<{7} /m);
  assert.match(semanticEventsBefore, /^<{7} /m);

  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.status, 1);
  assert.equal(live.ok, false);
  assert.equal(live.code, "reconcile_needs_selection");
  assert.ok(live.details.unresolved.some((u) => u.kind === "goal" && u.id === conflictGoal && u.code === "goal_history_forked"));
  assert.ok(live.details.unresolved.some((u) => u.kind === "goal" && u.id === semanticGoal && u.code === "goal_history_forked"));
  assert.equal(readFileSync(join(root, `.gdd/goals/${conflictGoal}/events.jsonl`), "utf8"), conflictEventsBefore);
  assert.equal(readFileSync(join(root, `.gdd/goals/${semanticGoal}/events.jsonl`), "utf8"), semanticEventsBefore);
});

// verifies: B-aeafff2c, B-87833ded
test("unquoted managed merge-driver placeholders prevent shell expansion on %P filenames containing spaces and $()", () => {
  const root = initRepo("gdd-driver-shell-injection-");
  for (const sub of ["gdd.mjs", "commands", "lib", "manifests", "schemas"]) {
    cpSync(join(processRoot, sub), join(root, ".gdd-controller", sub), { recursive: true });
  }
  const marker = join(root, "pwned");
  const weirdRel = ".gdd/behaviors/sub $(touch pwned)/B-a1b2c3d4.json";
  mkdirSync(join(root, ".gdd/behaviors/sub $(touch pwned)"), { recursive: true });
  writeFileSync(join(root, ".gitattributes"), ".gdd/behaviors/B-*.json merge=gdd-behavior\n.gdd/behaviors/*/B-*.json merge=gdd-behavior\n");
  assert.equal(ensureMergeDriver(root), "defined");
  assert.equal(gitConfigGet(root, "merge.gdd-behavior.driver"), "node .gdd-controller/gdd.mjs merge-driver behavior %O %A %B %P");

  const baseObj = {
    schema_version: "1.0",
    id: "B-a1b2c3d4",
    statement: "Base statement",
    status: "active",
    applies_to: ["a.mjs", "b.mjs", "c.mjs", "d.mjs", "e.mjs"],
    source: { captured_by: "manual" },
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
  writeFileSync(join(root, weirdRel), `${JSON.stringify(baseObj, null, 2)}\n`);
  commitAll(root, "base");

  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  writeFileSync(join(root, weirdRel), `${JSON.stringify({ ...baseObj, statement: "Side statement" }, null, 2)}\n`);
  commitAll(root, "side");

  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  writeFileSync(join(root, weirdRel), `${JSON.stringify({ ...baseObj, applies_to: ["a.mjs", "b.mjs", "c.mjs", "d.mjs", "e.mjs", "main.mjs"] }, null, 2)}\n`);
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-edit", "side");
  assert.equal(merged.status, 0, `${merged.stdout}\n${merged.stderr}`);
  assert.equal(existsSync(marker), false, "git merge must never execute $() command substitution inside %P");
  const after = JSON.parse(readFileSync(join(root, weirdRel), "utf8"));
  assert.equal(after.statement, "Side statement");
  assert.deepEqual(after.applies_to, ["a.mjs", "b.mjs", "c.mjs", "d.mjs", "e.mjs", "main.mjs"]);
});

// verifies: B-631fc0a0
test("runMergeDriver returns 2 on unknown kind or missing args, and returns 1 with conflict fallback on invalid UTF-8 inputs", async () => {
  const { runMergeDriver } = await import("../lib/merge-driver.mjs");
  const { fileURLToPath } = await import("node:url");
  const procRoot = fileURLToPath(new URL("../", import.meta.url));
  assert.equal(runMergeDriver(["bogus", "b", "o", "t"], procRoot), 2);
  assert.equal(runMergeDriver(["behavior", "b", "o"], procRoot), 2);

  const dir = fixtureDir("gdd-merge-driver-fallback-");
  const basePath = join(dir, "base.json");
  const oursPath = join(dir, "ours.json");
  const theirsPath = join(dir, "theirs.json");
  writeFileSync(basePath, Buffer.from([0xff, 0xfe]));
  writeFileSync(oursPath, "{\"id\":\"B-1\"}\n");
  writeFileSync(theirsPath, "{\"id\":\"B-1\"}\n");
  assert.equal(runMergeDriver(["behavior", basePath, oursPath, theirsPath, ".gdd/behaviors/B-1.json"], procRoot), 1);
  const conflicted = readFileSync(oursPath, "utf8");
  assert.match(conflicted, /<<<<<<< ours/);
  assert.match(conflicted, />>>>>>> theirs/);
});

// verifies: B-4a415a3b, B-930548bf
test("reconcile --all auto-merges conflicted satisfied and accepted goals and agrees with --dry-run", () => {
  const root = initRepo("gdd-reconcile-all-closed-goals-");
  for (const sub of ["gdd.mjs", "commands", "lib", "manifests", "schemas"]) {
    cpSync(join(processRoot, sub), join(root, ".gdd-controller", sub), { recursive: true });
  }
  installMergeBoundary(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.mjs"), "export const a = 1;\n");

  const area = gdd(root, "area", "propose", "--name", "Core", "--slug", "core");
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Closed goals auto-reconcile");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(gdd(root, "outcome", "confirm", "--outcome", out.outcome_id, "--approved-by", "Rodney Willis").ok, true);
  const behA = gdd(root, "behavior", "capture", "--statement", "A starts at 1", "--supports", out.outcome_id, "--applies-to", "src/a.mjs", "--applies-to", "src/b.mjs").behavior_id;
  const behExtra = gdd(root, "behavior", "capture", "--statement", "A stays finite", "--supports", out.outcome_id, "--applies-to", "src/a.mjs").behavior_id;

  const satRes = gdd(root, "goal", "start", "--title", "Satisfied Goal", "--outcome", "Satisfied closes cleanly", "--success", "A works", "--legacy-source", "closed-merge-sat", "--approved-by", "Rodney Willis", "--preserves", behA);
  assert.equal(satRes.ok, true, JSON.stringify(satRes));
  const satGoal = satRes.goal_id;
  const accRes = gdd(root, "goal", "start", "--title", "Accepted Goal", "--outcome", "Accepted closes cleanly", "--success", "A works", "--legacy-source", "closed-merge-acc", "--approved-by", "Rodney Willis", "--preserves", behA);
  assert.equal(accRes.ok, true, JSON.stringify(accRes));
  const accGoal = accRes.goal_id;
  commitAll(root, "base");

  // Side branch: replayable behavior-amend restatement against both open goals.
  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behA, "--statement", "A stays positive").ok, true);
  commitAll(root, "side");

  // Main branch: complete and close satGoal (satisfied) and complete/close/accept accGoal (accepted).
  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  for (const [goalId, accept, fileRel] of [[satGoal, false, "src/a.mjs"], [accGoal, true, "src/b.mjs"]]) {
    const work = gdd(root, "work", "add", "--goal", goalId, "--title", "Deliver closed goal", "--capability", "implement", "--satisfies", "SC-0001");
    assert.equal(work.ok, true, JSON.stringify(work));
    const workId = work.event.payload.node_id;
    assert.equal(gdd(root, "work", "start", "--goal", goalId, "--node", workId).ok, true);
    writeFileSync(join(root, fileRel), "export const val = 2;\n");
    const doneArgs = ["--changed", fileRel, "--claim", "Completed closed-goal update for SC-0001", "--note", `Note for ${goalId}`];
    const closeArgs = ["--changed", fileRel];
    if (fileRel === "src/a.mjs") {
      doneArgs.push("--unaffected", `${behExtra}|Stays finite on a.mjs.`);
      closeArgs.push("--unaffected", `${behExtra}|Stays finite on a.mjs.`);
    }
    assert.equal(gdd(root, "work", "done", "--goal", goalId, "--node", workId, ...doneArgs).ok, true);
    const cap = gdd(root, "behavior", "capture", "--goal", goalId, "--statement", `Closed ${goalId} establishes val=2`, "--supports", out.outcome_id, "--applies-to", fileRel);
    assert.equal(cap.ok, true, JSON.stringify(cap));
    writeFileSync(join(root, fileRel), `// governs: ${cap.behavior_id}\nexport const val = 2;\n`);
    writeFileSync(join(root, fileRel.replace(/\.mjs$/, ".test.mjs")), `import test from "node:test";\n// verifies: ${cap.behavior_id}\ntest("verifies", () => {});\n`);
    assert.equal(gdd(root, "evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified closed goal check").ok, true);
    commitAll(root, `main src change for ${goalId}`);
    const closed = gdd(root, "goal", "close", "--goal", goalId, ...closeArgs);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    if (accept) {
      commitAll(root, `commit closed ${goalId} before landing`);
      const landed = gdd(root, "goal", "land", "--goal", goalId);
      assert.equal(landed.ok, true, JSON.stringify(landed));
      const accepted = gdd(root, "goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis");
      assert.equal(accepted.ok, true, JSON.stringify(accepted));
    }
  }
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-commit", "side");
  assert.equal(merged.status, 1, "conflicting goal histories must leave events.jsonl conflicted");
  for (const goalId of [satGoal, accGoal]) {
    assert.match(readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8"), /^<{7} /m);
  }

  const dry = gdd(root, "reconcile", "--all", "--dry-run", "--json");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.applied, false);
  assert.deepEqual(
    dry.resolved.map((r) => [r.kind, r.id, r.disposition]).sort((x, y) => x[1].localeCompare(y[1])),
    [satGoal, accGoal].sort().map((id) => ["goal", id, "would_auto_merge"]),
  );
  assert.deepEqual(dry.unresolved, []);
  assert.deepEqual(dry.unreadable, []);

  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.ok, true, JSON.stringify(live));
  assert.equal(live.applied, true);
  assert.deepEqual(
    live.resolved.map((r) => [r.kind, r.id, r.resolution]).sort((x, y) => x[1].localeCompare(y[1])),
    [satGoal, accGoal].sort().map((id) => ["goal", id, "auto_merged"]),
  );

  for (const [goalId, expectedStatus] of [[satGoal, "satisfied"], [accGoal, "accepted"]]) {
    const dir = join(root, `.gdd/goals/${goalId}`);
    for (const file of ["events.jsonl", "goal.json", "graph.json", "goal.md"]) {
      assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /^(<{7} .*|={7}|>{7} .*)$/m);
    }
    const evts = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(evts.filter((e) => e.type === "goal.reconciled").length, 1);
    const goalJson = JSON.parse(readFileSync(join(dir, "goal.json"), "utf8"));
    assert.equal(goalJson.status, expectedStatus);
    assert.equal(goalJson.constraints[0].statement, "A stays positive");
    const status = gdd(root, "status", "--goal", goalId);
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(JSON.parse(status.stdout).status, expectedStatus);
  }
});

// verifies: B-4a415a3b, B-930548bf, B-ae66fe4b
test("reconcile --all auto-merges a conflicted satisfied goal when .gdd/sessions/events.jsonl also holds conflict markers", () => {
  const root = initRepo("gdd-reconcile-all-session-conflict-");
  for (const sub of ["gdd.mjs", "commands", "lib", "manifests", "schemas"]) {
    cpSync(join(processRoot, sub), join(root, ".gdd-controller", sub), { recursive: true });
  }
  installMergeBoundary(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.mjs"), "export const a = 1;\n");

  const area = gdd(root, "area", "propose", "--name", "Core", "--slug", "core");
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Session conflicts do not block goal reconcile");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(gdd(root, "outcome", "confirm", "--outcome", out.outcome_id, "--approved-by", "Rodney Willis").ok, true);
  const behA = gdd(root, "behavior", "capture", "--statement", "A starts at 1", "--supports", out.outcome_id, "--applies-to", "src/a.mjs", "--applies-to", "src/b.mjs").behavior_id;

  const satRes = gdd(root, "goal", "start", "--title", "Satisfied With Conflicted Session", "--outcome", "Goal converges independently", "--success", "A works", "--legacy-source", "session-conflict-fixture", "--approved-by", "Rodney Willis", "--preserves", behA);
  assert.equal(satRes.ok, true, JSON.stringify(satRes));
  const satGoal = satRes.goal_id;
  commitAll(root, "base");

  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behA, "--statement", "A stays positive").ok, true);
  commitAll(root, "side");

  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  const work = gdd(root, "work", "add", "--goal", satGoal, "--title", "Update A", "--capability", "implement", "--satisfies", "SC-0001");
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.event.payload.node_id;
  assert.equal(gdd(root, "work", "start", "--goal", satGoal, "--node", workId).ok, true);
  writeFileSync(join(root, "src/a.mjs"), "export const a = 2;\n");
  assert.equal(gdd(root, "work", "done", "--goal", satGoal, "--node", workId, "--changed", "src/a.mjs", "--claim", "Updated A cleanly for SC-0001").ok, true);
  const cap = gdd(root, "behavior", "capture", "--goal", satGoal, "--statement", "A exports 2", "--supports", out.outcome_id, "--applies-to", "src/a.mjs");
  assert.equal(cap.ok, true, JSON.stringify(cap));
  writeFileSync(join(root, "src/a.mjs"), `// governs: ${cap.behavior_id}\nexport const a = 2;\n`);
  writeFileSync(join(root, "src/a.test.mjs"), `import test from "node:test";\n// verifies: ${cap.behavior_id}\ntest("verifies", () => {});\n`);
  assert.equal(gdd(root, "evidence", "record", "--goal", satGoal, "--subject", "SC-0001", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified A passes").ok, true);
  commitAll(root, "main src");
  assert.equal(gdd(root, "goal", "close", "--goal", satGoal, "--changed", "src/a.mjs").ok, true);
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-commit", "side");
  assert.equal(merged.status, 1);
  mkdirSync(join(root, ".gdd/sessions"), { recursive: true });
  writeFileSync(
    join(root, ".gdd/sessions/events.jsonl"),
    "<<<<<<< HEAD\n{\"type\":\"session.started\"}\n=======\n{\"type\":\"session.resumed\"}\n>>>>>>> side\n",
  );

  const dry = gdd(root, "reconcile", "--all", "--dry-run", "--json");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual(dry.resolved.map((r) => [r.kind, r.id, r.disposition]), [["goal", satGoal, "would_auto_merge"]]);
  assert.equal(dry.unresolved.length, 1);
  assert.equal(dry.unresolved[0].kind, "session");
  assert.equal(dry.unresolved[0].code, "session_manual_reconcile_required");

  const live = gdd(root, "reconcile", "--all", "--json");
  assert.equal(live.status, 1);
  assert.equal(live.code, "reconcile_needs_selection", JSON.stringify(live));
  assert.deepEqual(live.details.resolved.map((r) => [r.kind, r.id, r.resolution]), [["goal", satGoal, "auto_merged"]]);
  assert.equal(live.details.unresolved.length, 1);
  assert.equal(live.details.unresolved[0].kind, "session");
  assert.equal(live.details.unreadable.length, 0);

  const dir = join(root, `.gdd/goals/${satGoal}`);
  for (const file of ["events.jsonl", "goal.json", "graph.json", "goal.md"]) {
    assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /^(<{7} .*|={7}|>{7} .*)$/m);
  }
  assert.match(readFileSync(join(dir, "goal.md"), "utf8"), /Unreadable checkpoint history: .*\.gdd\/sessions\/events\.jsonl/);
  assert.equal(JSON.parse(readFileSync(join(dir, "goal.json"), "utf8")).status, "satisfied");
});

// verifies: B-4a415a3b, B-930548bf, B-9027953f
test("reconcile --all and goal reconcile succeed without deadlock when sibling satisfied goals from a multi-slice plan are both conflicted", () => {
  const root = initRepo("gdd-reconcile-sibling-plan-");
  for (const sub of ["gdd.mjs", "commands", "lib", "manifests", "schemas"]) {
    cpSync(join(processRoot, sub), join(root, ".gdd-controller", sub), { recursive: true });
  }
  installMergeBoundary(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.mjs"), "export const v = 1;\n");
  writeFileSync(join(root, "src/b.mjs"), "export const v = 1;\n");

  const area = gdd(root, "area", "propose", "--name", "Core", "--slug", "core");
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(gdd(root, "area", "confirm", "--area", area.area_id, "--approved-by", "Rodney Willis").ok, true);
  const out = gdd(root, "outcome", "propose", "--area", area.area_id, "--statement", "Multi-slice siblings converge cleanly");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(gdd(root, "outcome", "confirm", "--outcome", out.outcome_id, "--approved-by", "Rodney Willis").ok, true);
  const behA = gdd(root, "behavior", "capture", "--statement", "A starts at 1", "--supports", out.outcome_id, "--applies-to", "src/a.mjs", "--applies-to", "src/b.mjs").behavior_id;

  const planRes = gdd(root, "plan", "new", "--name", "Multi slice", "--concept", "Two slices.");
  assert.equal(planRes.ok, true, JSON.stringify(planRes));
  const planPath = join(root, planRes.plan);
  let planText = readFileSync(planPath, "utf8")
    .replace(/^> Status: .*$/m, `> Status: Planning\n> Preserves: ${behA}`)
    .replace(/## Workflows\r?\n\r?\n_Not drafted yet[^\n]*\r?\n/, "## Workflows\n\nTwo sibling goals.\n")
    .replace(/_Not drafted yet — formulas[^\n]*\r?\n/, "The specifications, in full.\n")
    .replace(/### Input forms[\s\S]*$/, [
      "### Acceptance criteria",
      "",
      "**Slice 1: Alpha slice**",
      "Outcome: Alpha delivers",
      "1. Alpha passes",
      "",
      "**Slice 2: Beta slice**",
      "Outcome: Beta delivers",
      "1. Beta passes",
      "",
      "### Input forms",
      "",
      "**Departs from the obvious**",
      "- _None: every input follows its type's convention._",
      "",
      "### Work",
      "",
      "- **Do alpha** — implement — src/a.mjs — slice 1",
      "- **Do beta** — implement — src/b.mjs — slice 2",
      "",
      "### Outcome delta",
      "",
      `**Deliver** — ${out.outcome_id}`,
      "**Change** — _None._",
      "**Propose** — _None._",
      "",
      "### Behavior delta",
      "",
      `**Keep** — ${behA}`,
      "**Replace** — _None._",
      "**Amend** — _None._",
      "**Establish** — New behavior per slice.",
      "",
    ].join("\n"));
  writeFileSync(planPath, planText);
  const specified = gdd(root, "plan", "specify", "--plan", planRes.plan);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  const approved = gdd(root, "plan", "approve", "--plan", planRes.plan, "--approved-by", "Rodney Willis");
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const g1Res = gdd(root, "plan", "emit", "--plan", planRes.plan, "--slice", "1", "--outcome-id", out.outcome_id, "--input-form", "none|multi-slice fixture emits goals only for reconcile tests", "--approved-by", "Rodney Willis");
  assert.equal(g1Res.ok, true, JSON.stringify(g1Res));
  const g2Res = gdd(root, "plan", "emit", "--plan", planRes.plan, "--slice", "2", "--outcome-id", out.outcome_id, "--input-form", "none|multi-slice fixture emits goals only for reconcile tests", "--approved-by", "Rodney Willis");
  assert.equal(g2Res.ok, true, JSON.stringify(g2Res));
  const g1 = g1Res.goal_id;
  const g2 = g2Res.goal_id;
  commitAll(root, "base");

  assert.equal(git(root, "checkout", "--quiet", "-b", "side").status, 0);
  assert.equal(gdd(root, "behavior", "amend", "--behavior", behA, "--statement", "A stays positive").ok, true);
  commitAll(root, "side");

  assert.equal(git(root, "checkout", "--quiet", "main").status, 0);
  for (const [goalId, fileRel] of [[g1, "src/a.mjs"], [g2, "src/b.mjs"]]) {
    assert.equal(gdd(root, "work", "start", "--goal", goalId, "--node", "WORK-0001").ok, true);
    writeFileSync(join(root, fileRel), "export const v = 2;\n");
    assert.equal(gdd(root, "work", "done", "--goal", goalId, "--node", "WORK-0001", "--satisfies", "SC-0001", "--changed", fileRel, "--claim", "Completed slice update for SC-0001 cleanly").ok, true);
    const cap = gdd(root, "behavior", "capture", "--goal", goalId, "--statement", `Slice ${fileRel} exports 2`, "--supports", out.outcome_id, "--applies-to", fileRel);
    assert.equal(cap.ok, true, JSON.stringify(cap));
    writeFileSync(join(root, fileRel), `// governs: ${cap.behavior_id}\nexport const v = 2;\n`);
    writeFileSync(join(root, fileRel.replace(/\.mjs$/, ".test.mjs")), `import test from "node:test";\n// verifies: ${cap.behavior_id}\ntest("verifies", () => {});\n`);
    const evdTest = gdd(root, "evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Verified slice check passes");
    assert.equal(evdTest.ok, true, JSON.stringify(evdTest));
    commitAll(root, `main src for ${goalId}`);
    const evdCert = gdd(root, "evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "Fixture manual certification");
    assert.equal(evdCert.ok, true, JSON.stringify(evdCert));
    const closed = gdd(root, "goal", "close", "--goal", goalId, "--changed", fileRel, "--waive-test-run", "Fixture waives controller test run to test sibling close reconciliation", "--approved-by", "Rodney Willis", "--json");
    assert.equal(closed.ok, true, JSON.stringify(closed));
  }
  commitAll(root, "main");

  const merged = git(root, "merge", "--no-commit", "side");
  assert.equal(merged.status, 1);
  assert.match(readFileSync(join(root, `.gdd/goals/${g1}/events.jsonl`), "utf8"), /^<{7} /m);
  assert.match(readFileSync(join(root, `.gdd/goals/${g2}/events.jsonl`), "utf8"), /^<{7} /m);

  // Clone pre-reconcile workspace so both standalone `goal reconcile` (while sibling is conflicted)
  // and `reconcile --all` (no deadlock across both sibling goals) are directly verified.
  const copy = fixtureDir("gdd-reconcile-sibling-single-");
  cpSync(root, copy, { recursive: true });

  const singleDry = gdd(copy, "goal", "reconcile", "--goal", g1, "--select-from", "ours", "--dry-run", "--json");
  assert.equal(singleDry.ok, true, JSON.stringify(singleDry));
  assert.equal(singleDry.dry_run, true);

  const singleLive = gdd(copy, "goal", "reconcile", "--goal", g1, "--select-from", "ours", "--json");
  assert.equal(singleLive.ok, true, JSON.stringify(singleLive));
  assert.equal(singleLive.applied, true);
  assert.match(readFileSync(join(copy, `.gdd/goals/${g2}/goal.json`), "utf8"), /^<{7} /m);
  for (const file of ["events.jsonl", "goal.json", "graph.json", "goal.md"]) {
    assert.doesNotMatch(readFileSync(join(copy, `.gdd/goals/${g1}/${file}`), "utf8"), /^(<{7} .*|={7}|>{7} .*)$/m);
  }

  const allDry = gdd(root, "reconcile", "--all", "--dry-run", "--json");
  assert.equal(allDry.ok, true, JSON.stringify(allDry));
  assert.deepEqual(
    allDry.resolved.map((r) => [r.kind, r.id, r.disposition]).sort((x, y) => x[1].localeCompare(y[1])),
    [g1, g2].sort().map((id) => ["goal", id, "would_auto_merge"]),
  );

  const allLive = gdd(root, "reconcile", "--all", "--json");
  assert.equal(allLive.ok, true, JSON.stringify(allLive));
  assert.equal(allLive.applied, true);
  assert.deepEqual(
    allLive.resolved.map((r) => [r.kind, r.id, r.resolution]).sort((x, y) => x[1].localeCompare(y[1])),
    [g1, g2].sort().map((id) => ["goal", id, "auto_merged"]),
  );

  for (const goalId of [g1, g2]) {
    const dir = join(root, `.gdd/goals/${goalId}`);
    for (const file of ["events.jsonl", "goal.json", "graph.json", "goal.md"]) {
      assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /^(<{7} .*|={7}|>{7} .*)$/m);
    }
    const status = gdd(root, "status", "--goal", goalId);
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(JSON.parse(status.stdout).status, "satisfied");
  }
});
