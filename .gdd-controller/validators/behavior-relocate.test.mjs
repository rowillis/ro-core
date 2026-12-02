/* Process designer: Rodney Willis */
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { literalRelocatePath, normalizeStoredLiteralPath } from "../lib/anchors.mjs";
import { ControllerError } from "../lib/core.mjs";
import {
  COUNTERPART_FAULT_PRELOAD,
  FIXTURE_NONE,
  captureBehavior,
  controller,
  emptyRegistry,
  gdd,
  satisfyCertificationCloseChecks,
  startGoal,
  workspace,
} from "./gdd-fixture.mjs";

function gddWithStdin(root, args, stdinText, { now = "2026-11-26T12:00:00Z" } = {}) {
  const argv = ["--workspace", root, "--actor", "tester", ...(now ? ["--now", now] : []), ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], {
    encoding: "utf8",
    input: stdinText,
    maxBuffer: 20 * 1024 * 1024,
    env: { ...process.env, GDD_GATES_RUNNING: "1" },
  });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function stateDigest(root) {
  const hash = createHash("sha256");
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else hash.update(full).update("\0").update(readFileSync(full)).update("\0");
    }
  };
  walk(join(root, ".gdd"));
  return hash.digest("hex");
}

function writeRepoFile(root, relPath, content = "// file\n") {
  const full = join(root, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function git(root, ...args) {
  const res = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

// verifies: B-b33e9fe3, B-e5cfcea3
test("literalRelocatePath normalizes relative and Windows backslash paths and rejects invalid forms", () => {
  const root = fixtureDir("gdd-relocate-path-");
  assert.equal(literalRelocatePath("src/a.mjs", root), "src/a.mjs");
  assert.equal(literalRelocatePath("  ./src//sub/a.mjs  ", root), "src/sub/a.mjs");
  assert.equal(literalRelocatePath("src\\sub\\a.mjs", root), "src/sub/a.mjs");
  assert.equal(literalRelocatePath("src/sub/../a.mjs", root), "src/a.mjs");
  assert.equal(literalRelocatePath("..dotted/file.mjs", root), "..dotted/file.mjs");
  assert.equal(literalRelocatePath(".gdd-controller/lib/anchors.mjs", root), ".gdd-controller/lib/anchors.mjs");

  const invalidCases = [
    "",
    "   ",
    null,
    123,
    ".",
    "./",
    "./.",
    "..",
    "../outside.mjs",
    "..\\outside.mjs",
    "a/../../outside.mjs",
    "/abs/path.mjs",
    "//server/share/file.mjs",
    "\\abs\\path.mjs",
    "\\\\server\\share\\file.mjs",
    "C:\\repo\\file.mjs",
    "c:file.mjs",
    "D:/repo/file.mjs",
    "src/*.mjs",
    "src/a?.mjs",
    "src/[id].mjs",
    "src/{a,b}.mjs",
    "src/a.mjs:fn",
    ".git",
    ".git/config",
    ".gdd",
    ".gdd/behaviors/B-12345678.json",
    "src/a\0b.mjs",
  ];
  for (const bad of invalidCases) {
    assert.throws(
      () => literalRelocatePath(bad, root),
      (err) => err instanceof ControllerError && err.code === "invalid_value",
      `expected invalid_value for ${JSON.stringify(bad)}`,
    );
  }
});

// verifies: B-b33e9fe3, B-e5cfcea3
test("normalizeStoredLiteralPath returns null without throwing on stored globs and non-literal entries", () => {
  assert.equal(normalizeStoredLiteralPath("src/a.mjs"), "src/a.mjs");
  assert.equal(normalizeStoredLiteralPath("src\\a.mjs"), "src/a.mjs");
  assert.equal(normalizeStoredLiteralPath("./src//b.mjs"), "src/b.mjs");
  assert.equal(normalizeStoredLiteralPath("lib/*.mjs"), null);
  assert.equal(normalizeStoredLiteralPath("src/**"), null);
  assert.equal(normalizeStoredLiteralPath("src/[id].mjs"), null);
  assert.equal(normalizeStoredLiteralPath(".gdd/foo.json"), null);
  assert.equal(normalizeStoredLiteralPath("../escape.mjs"), null);
  assert.equal(normalizeStoredLiteralPath("C:\\abs\\a.mjs"), null);
  assert.equal(normalizeStoredLiteralPath(""), null);
});

// verifies: B-b33e9fe3, B-e5cfcea3, B-22b90412
test("behavior relocate --from/--to updates applies_to and file_grain, echoes --why only in JSON, preserves metadata, refreshes goal.md, and omits group", () => {
  const root = workspace();
  writeRepoFile(root, "src/old.mjs", "// governs: none\nexport function oldFn() { return 1; }\n");
  writeRepoFile(root, "src/globs/keep.mjs", "export const k = 1;\n");
  writeRepoFile(root, "src/other.mjs", "// governs: none\nexport function otherFn() { return 2; }\n");
  writeRepoFile(root, "src/new-a.mjs", "// governs: none\nexport function aFn() { return 1; }\n");
  writeRepoFile(root, "src/new-b.mjs", "// governs: none\nexport function bFn() { return 2; }\n");

  const b1 = captureBehavior(root, "Old module validates inputs strictly before storing.", [
    "--applies-to", "src/old.mjs",
    "--applies-to", "src/globs/*.mjs",
    "--file-grain", "src/old.mjs|old module shared validation rule across exports",
    "--file-grain", "src/globs/*.mjs|glob rule covering every module in globs dir",
  ], "2026-08-16T09:00:00Z");
  assert.equal(b1.ok, true, JSON.stringify(b1));

  const b2 = captureBehavior(root, "Old module delegates helper calls cleanly.", [
    "--applies-to", "src/old.mjs",
    "--applies-to", "src/other.mjs",
  ], "2026-08-16T09:01:00Z");
  assert.equal(b2.ok, true, JSON.stringify(b2));

  // Stamp verified/amended_by/last_amended on B1 and legacy group on B2 to verify preservation and group stripping.
  const b1Path = join(root, `.gdd/behaviors/${b1.behavior_id}.json`);
  const b1Before = JSON.parse(readFileSync(b1Path, "utf8"));
  b1Before.amended_by = ["GOAL-2026-08-prior"];
  b1Before.last_amended = { at: "2026-08-17T00:00:00Z", goal_id: "GOAL-2026-08-prior" };
  b1Before.verified = { goal_id: "GOAL-2026-08-prior", evidence_id: "EVD-0001", fingerprint: "a".repeat(64), at: "2026-08-17T00:00:00Z" };
  writeFileSync(b1Path, `${JSON.stringify(b1Before, null, 2)}\n`);

  const b2Path = join(root, `.gdd/behaviors/${b2.behavior_id}.json`);
  const b2Before = JSON.parse(readFileSync(b2Path, "utf8"));
  b2Before.group = ["legacy/core"];
  writeFileSync(b2Path, `${JSON.stringify(b2Before, null, 2)}\n`);

  // Anchor B2 only on new-a.mjs so new-b.mjs shows in missing_anchors_advisory while non-relocated other.mjs does not.
  writeRepoFile(root, "src/new-a.mjs", `// governs: ${b2.behavior_id}\nexport function aFn() { return 1; }\n`);

  const oldGoal = startGoal(root, ["--title", "Old scope goal", "--slug", "old-scope", "--in", "src/old.mjs"]);
  assert.equal(oldGoal.ok, true, JSON.stringify(oldGoal));
  const newGoal = startGoal(root, ["--title", "New scope goal", "--slug", "new-scope", "--in", "src/new-a.mjs"]);
  assert.equal(newGoal.ok, true, JSON.stringify(newGoal));

  const oldDocBefore = readFileSync(join(root, `.gdd/goals/${oldGoal.goal_id}/goal.md`), "utf8");
  const newDocBefore = readFileSync(join(root, `.gdd/goals/${newGoal.goal_id}/goal.md`), "utf8");
  assert.ok(oldDocBefore.includes(b1.behavior_id) && oldDocBefore.includes(b2.behavior_id));
  assert.ok(!newDocBefore.includes(b1.behavior_id) && !newDocBefore.includes(b2.behavior_id));

  // Delete source file to verify --from does not need to exist on disk.
  rmSync(join(root, "src/old.mjs"));

  const why = "Split monolithic module into focused modules";
  const res = gdd(root, [
    "behavior", "relocate",
    "--from", "src\\old.mjs",
    "--to", "src\\new-a.mjs",
    "--to", "./src//new-b.mjs",
    "--why", why,
  ], { now: "2026-11-26T12:00:00Z" });

  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.command, "behavior relocate");
  assert.equal(res.applied, true);
  assert.equal(res.dry_run, undefined);
  assert.equal(res.why, why);
  assert.equal(res.relocated_count, 2);
  assert.deepEqual(res.unreadable_goals, []);

  const b1After = JSON.parse(readFileSync(b1Path, "utf8"));
  assert.deepEqual(b1After.applies_to, ["src/new-a.mjs", "src/new-b.mjs", "src/globs/*.mjs"]);
  assert.deepEqual(b1After.file_grain, [
    { path: "src/new-a.mjs", why: "old module shared validation rule across exports" },
    { path: "src/new-b.mjs", why: "old module shared validation rule across exports" },
    { path: "src/globs/*.mjs", why: "glob rule covering every module in globs dir" },
  ]);
  assert.equal(b1After.statement, b1Before.statement);
  assert.deepEqual(b1After.source, b1Before.source);
  assert.deepEqual(b1After.verified, b1Before.verified);
  assert.deepEqual(b1After.amended_by, b1Before.amended_by);
  assert.deepEqual(b1After.last_amended, b1Before.last_amended);
  assert.equal(b1After.why, undefined, "--why must never be written onto behavior JSON");

  const b2After = JSON.parse(readFileSync(b2Path, "utf8"));
  assert.deepEqual(b2After.applies_to, ["src/new-a.mjs", "src/new-b.mjs", "src/other.mjs"]);
  assert.deepEqual(b2After.group, ["legacy/core"], "existing group stays on disk per B-22b90412");
  assert.equal(b2After.amended_by, undefined);
  assert.equal(b2After.last_amended, undefined);

  const b2Returned = res.relocated.find((item) => item.behavior_id === b2.behavior_id);
  assert.ok(b2Returned);
  assert.equal(b2Returned.path, `.gdd/behaviors/${b2.behavior_id}.json`);
  assert.deepEqual(b2Returned.before_applies_to, ["src/old.mjs", "src/other.mjs"]);
  assert.deepEqual(b2Returned.after_applies_to, ["src/new-a.mjs", "src/new-b.mjs", "src/other.mjs"]);
  assert.equal(b2Returned.behavior.group, undefined, "shownBehavior must omit deprecated group");

  // missing_anchors_advisory scans only relocated destination paths (new-a, new-b), not other.mjs.
  assert.deepEqual(res.missing_anchors_advisory, [
    {
      behavior_id: b2.behavior_id,
      path: `.gdd/behaviors/${b2.behavior_id}.json`,
      missing_anchors: [{ path: "src/new-b.mjs", needs: "anchor" }],
    },
  ]);

  const oldDocAfter = readFileSync(join(root, `.gdd/goals/${oldGoal.goal_id}/goal.md`), "utf8");
  const newDocAfter = readFileSync(join(root, `.gdd/goals/${newGoal.goal_id}/goal.md`), "utf8");
  assert.ok(!oldDocAfter.includes(b1.behavior_id) && !oldDocAfter.includes(b2.behavior_id), "goal.md losing coverage must drop relocated behaviors");
  assert.ok(newDocAfter.includes(b1.behavior_id) && newDocAfter.includes(b2.behavior_id), "goal.md gaining coverage must include relocated behaviors");
});

// verifies: B-b33e9fe3, B-19479a64, B-e5cfcea3
test("behavior relocate --stdin-json applies swaps, subset behavior_ids, and destination file_grain preservation, and rolls back on write fault", () => {
  const root = workspace();
  writeRepoFile(root, "src/a.mjs", "// file a\n");
  writeRepoFile(root, "src/b.mjs", "// file b\n");
  writeRepoFile(root, "src/c.mjs", "// file c\n");
  writeRepoFile(root, "src/d.mjs", "// file d\n");
  writeRepoFile(root, "src/e.mjs", "// file e\n");

  const swapBehavior = captureBehavior(root, "Swap behavior covers both modules with distinct grain reasons.", [
    "--applies-to", "src/a.mjs",
    "--applies-to", "src/b.mjs",
    "--file-grain", "src/a.mjs|original grain reason for module a",
    "--file-grain", "src/b.mjs|original grain reason for module b",
  ], "2026-08-16T09:00:00Z");
  const subset1 = captureBehavior(root, "Subset behavior one moves from c to d while keeping existing d grain.", [
    "--applies-to", "src/c.mjs",
    "--applies-to", "src/d.mjs",
    "--file-grain", "src/c.mjs|source c grain reason that yields to existing d",
    "--file-grain", "src/d.mjs|preexisting destination d grain reason preserved",
  ], "2026-08-16T09:01:00Z");
  const subset2 = captureBehavior(root, "Subset behavior two moves independently from c to e.", [
    "--applies-to", "src/c.mjs",
  ], "2026-08-16T09:02:00Z");
  assert.ok(swapBehavior.ok && subset1.ok && subset2.ok);

  const payload = JSON.stringify({
    mappings: [
      { from: "src\\a.mjs", to: "src/b.mjs" },
      { from: "src/b.mjs", to: "src\\a.mjs" },
      { from: "src/c.mjs", to: ["src/d.mjs"], behavior_ids: [subset1.behavior_id] },
      { from: "src/c.mjs", to: ["src/e.mjs"], behavior_ids: [subset2.behavior_id] },
    ],
  });

  // 1. Write-fault on second record restores first record byte-for-byte with relocate_write_incomplete.
  const targetIds = [swapBehavior.behavior_id, subset1.behavior_id, subset2.behavior_id].sort();
  const file = (id) => join(root, `.gdd/behaviors/${id}.json`);
  const beforeBytes = Object.fromEntries(targetIds.map((id) => [id, readFileSync(file(id), "utf8")]));

  // Verify fault-injection via spawnSync directly with COUNTERPART_FAULT_PRELOAD.
  const faulted = spawnSync(
    process.execPath,
    [
      "--import",
      COUNTERPART_FAULT_PRELOAD,
      controller,
      "--workspace", root,
      "--actor", "tester",
      "--now", "2026-11-26T12:00:00Z",
      "behavior", "relocate", "--stdin-json",
    ],
    {
      encoding: "utf8",
      input: payload,
      env: { ...process.env, GDD_GATES_RUNNING: "1", GDD_FIXTURE_FAIL_RENAME_TO: file(targetIds[1]) },
    },
  );
  const faultJson = JSON.parse(faulted.stdout);
  assert.equal(faultJson.ok, false, JSON.stringify(faultJson));
  assert.equal(faultJson.code, "relocate_write_incomplete");
  assert.deepEqual(faultJson.details.written, []);
  for (const id of targetIds) {
    assert.equal(readFileSync(file(id), "utf8"), beforeBytes[id], `${id} must be restored byte-identically on rollback`);
  }

  // 2. Unrestored rollback truthfully names the file in details.written and details.restore_failed.
  const unrestored = spawnSync(
    process.execPath,
    [
      "--import",
      COUNTERPART_FAULT_PRELOAD,
      controller,
      "--workspace", root,
      "--actor", "tester",
      "--now", "2026-11-26T12:00:00Z",
      "behavior", "relocate", "--stdin-json",
    ],
    {
      encoding: "utf8",
      input: payload,
      env: {
        ...process.env,
        GDD_GATES_RUNNING: "1",
        GDD_FIXTURE_FAIL_RENAME_TO: file(targetIds[1]),
        GDD_FIXTURE_FAIL_RENAME_AFTER_TO: file(targetIds[0]),
      },
    },
  );
  const unrestoredJson = JSON.parse(unrestored.stdout);
  assert.equal(unrestoredJson.ok, false);
  assert.equal(unrestoredJson.code, "relocate_write_incomplete");
  assert.deepEqual(unrestoredJson.details.written, [`.gdd/behaviors/${targetIds[0]}.json`]);
  assert.equal(unrestoredJson.details.restore_failed[0].path, `.gdd/behaviors/${targetIds[0]}.json`);
  // Restore clean bytes before running live relocation.
  writeFileSync(file(targetIds[0]), beforeBytes[targetIds[0]], "utf8");

  // 3. Clean live batch run succeeds atomically.
  const applied = gddWithStdin(root, ["behavior", "relocate", "--stdin-json"], payload);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.relocated_count, 3);

  const swapAfter = JSON.parse(readFileSync(file(swapBehavior.behavior_id), "utf8"));
  assert.deepEqual(swapAfter.applies_to, ["src/b.mjs", "src/a.mjs"]);
  assert.deepEqual(swapAfter.file_grain, [
    { path: "src/b.mjs", why: "original grain reason for module a" },
    { path: "src/a.mjs", why: "original grain reason for module b" },
  ]);

  const subset1After = JSON.parse(readFileSync(file(subset1.behavior_id), "utf8"));
  assert.deepEqual(subset1After.applies_to, ["src/d.mjs"]);
  assert.deepEqual(subset1After.file_grain, [
    { path: "src/d.mjs", why: "preexisting destination d grain reason preserved" },
  ]);

  const subset2After = JSON.parse(readFileSync(file(subset2.behavior_id), "utf8"));
  assert.deepEqual(subset2After.applies_to, ["src/e.mjs"]);
});

// verifies: B-b33e9fe3, B-e5cfcea3
test("behavior relocate --dry-run returns full preview without mutating behavior records or goal.md", () => {
  const root = workspace();
  writeRepoFile(root, "src/old.mjs", "// old\n");
  writeRepoFile(root, "src/new.mjs", "// new\n");
  const b = captureBehavior(root, "Dry run preview behavior governs old module.", ["--applies-to", "src/old.mjs"], "2026-08-16T09:00:00Z");
  const goal = startGoal(root, ["--title", "Preview goal", "--slug", "preview", "--in", "src/old.mjs"]);
  assert.ok(b.ok && goal.ok);

  const beforeDigest = stateDigest(root);
  const res = gdd(root, ["behavior", "relocate", "--from", "src/old.mjs", "--to", "src/new.mjs", "--dry-run"], { now: "2026-11-26T12:00:00Z" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.applied, false);
  assert.equal(res.dry_run, true);
  assert.equal(res.relocated_count, 1);
  assert.deepEqual(res.unreadable_goals, []);
  assert.deepEqual(res.missing_anchors_advisory, [
    {
      behavior_id: b.behavior_id,
      path: `.gdd/behaviors/${b.behavior_id}.json`,
      missing_anchors: [{ path: "src/new.mjs", needs: "anchor" }],
    },
  ]);
  assert.equal(stateDigest(root), beforeDigest, "--dry-run must leave .gdd byte-identical");
});

// verifies: B-b33e9fe3, B-73358733, B-e5cfcea3
test("behavior relocate refuses invalid forms, --goal, missing targets, retired IDs, 0-match, and unreadable state with zero disk writes", () => {
  const root = workspace();
  writeRepoFile(root, "src/a.mjs", "// a\n");
  writeRepoFile(root, "src/b.mjs", "// b\n");
  writeRepoFile(root, "src/dir/nested.mjs", "// nested\n");

  const activeB = captureBehavior(root, "Active behavior on a.mjs.", ["--applies-to", "src/a.mjs"], "2026-08-16T09:00:00Z");
  const retiredB = captureBehavior(root, "Retired behavior on a.mjs.", ["--applies-to", "src/a.mjs"], "2026-08-16T09:01:00Z");
  const ret = gdd(root, ["behavior", "remove", "--behavior", retiredB.behavior_id, "--reason", "retired for test", "--approved-by", "Rodney Willis"]);
  assert.equal(ret.ok, true, JSON.stringify(ret));
  const goal = startGoal(root);
  assert.equal(goal.ok, true);

  const digestBefore = stateDigest(root);
  const checkRefusal = (args, expectedCode, stdin = null) => {
    const res = stdin === null ? gdd(root, args, { now: "2026-11-26T12:00:00Z" }) : gddWithStdin(root, args, stdin);
    assert.equal(res.ok, false, `expected refusal ${expectedCode} for ${args.join(" ")}: ${JSON.stringify(res)}`);
    assert.equal(res.code, expectedCode, `${args.join(" ")} -> ${JSON.stringify(res)}`);
    assert.equal(stateDigest(root), digestBefore, `${args.join(" ")} mutated .gdd`);
    return res;
  };

  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/b.mjs", "--goal", goal.goal_id], "unknown_flag");
  checkRefusal(["behavior", "relocate", "extra", "--from", "src/a.mjs", "--to", "src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/b.mjs", "--why", "too short"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/b.mjs", "--why"], "missing_argument");
  checkRefusal(["behavior", "relocate"], "missing_argument");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs"], "missing_argument");
  checkRefusal(["behavior", "relocate", "--to", "src/b.mjs"], "missing_argument");
  checkRefusal(["behavior", "relocate", "--from", "--to", "src/b.mjs"], "missing_argument");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to"], "missing_argument");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--from", "src/b.mjs", "--to", "src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--stdin-json", "--from", "src/a.mjs", "--to", "src/b.mjs"], "invalid_value", "{}");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/a.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/b.mjs", "--to", "./src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", "src/*.mjs", "--to", "src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", "src/a.mjs:fn", "--to", "src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", "../outside.mjs", "--to", "src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", "/abs/a.mjs", "--to", "src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", ".git/config", "--to", "src/b.mjs"], "invalid_value");
  checkRefusal(["behavior", "relocate", "--from", ".gdd/state.json", "--to", "src/b.mjs"], "invalid_value");

  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", "");
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", "{not-json");
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", "[]");
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({ mappings: [], extra: true }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({ mappings: [] }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({ mappings: [{ from: "src/a.mjs", to: "src/b.mjs", extra: 1 }] }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({ mappings: [{ from: "src/a.mjs", to: "src/b.mjs", behavior_ids: [] }] }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({ mappings: [{ from: "src/a.mjs", to: "src/b.mjs", behavior_ids: ["bad-id"] }] }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({ mappings: [{ from: "src/a.mjs", to: "src/b.mjs", behavior_ids: [activeB.behavior_id, activeB.behavior_id] }] }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({
    mappings: [
      { from: "src/a.mjs", to: "src/b.mjs" },
      { from: "src/a.mjs", to: "src/dir/nested.mjs" },
    ],
  }));

  const missingTo = checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/missing.mjs"], "applies_to_unresolved");
  assert.equal(missingTo.details.reason, "no_file");
  const dirTo = checkRefusal(["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/dir"], "applies_to_unresolved");
  assert.equal(dirTo.details.reason, "is_directory");

  checkRefusal(["behavior", "relocate", "--stdin-json"], "unknown_behavior", JSON.stringify({ mappings: [{ from: "src/a.mjs", to: "src/b.mjs", behavior_ids: ["B-00000000"] }] }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "behavior_retired", JSON.stringify({ mappings: [{ from: "src/a.mjs", to: "src/b.mjs", behavior_ids: [retiredB.behavior_id] }] }));
  checkRefusal(["behavior", "relocate", "--stdin-json"], "invalid_value", JSON.stringify({ mappings: [{ from: "src/b.mjs", to: "src/dir/nested.mjs", behavior_ids: [activeB.behavior_id] }] }));
  checkRefusal(["behavior", "relocate", "--from", "src/never-matched.mjs", "--to", "src/b.mjs"], "no_change");
  checkRefusal(["behavior", "relocate", "--stdin-json"], "no_change", JSON.stringify({
    mappings: [
      { from: "src/a.mjs", to: "src/b.mjs" },
      { from: "src/never-matched.mjs", to: "src/dir/nested.mjs" },
    ],
  }));

  // Unreadable behavior JSON refuses behavior_state_unreadable before any write.
  writeFileSync(join(root, ".gdd/behaviors/B-deadbeef.json"), "{corrupt\n", "utf8");
  const unreadable = gdd(root, ["behavior", "relocate", "--from", "src/a.mjs", "--to", "src/b.mjs"]);
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.code, "behavior_state_unreadable");
  rmSync(join(root, ".gdd/behaviors/B-deadbeef.json"));
  assert.equal(stateDigest(root), digestBefore);
});

// verifies: B-b33e9fe3, B-ac492e48, B-bcddb8c8
test("close-check and goal close permit pre-existing unanchored relocated behaviors while still enforcing behavior_unanchored on goal-captured/amended behaviors", () => {
  const root = workspace();
  writeRepoFile(root, "src/mono.mjs", "// governs: none\nexport function mono() { return 1; }\n");
  // Pre-existing unanchored behavior on src/mono.mjs (captured outside any goal).
  const legacy = captureBehavior(root, "Pre-existing rule over monolithic module.", ["--applies-to", "src/mono.mjs"], "2026-08-16T09:00:00Z");
  assert.equal(legacy.ok, true);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "initial unanchored catalog");

  // Start refactor goal with an owned captured behavior (anchored + verified) so goal has a valid delta.
  const goal = startGoal(root, ["--title", "Split mono module", "--slug", "split-mono"]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  const goalId = goal.goal_id;

  // Split src/mono.mjs -> src/part1.mjs + src/part2.mjs (with governs: none, leaving legacy unanchored!).
  rmSync(join(root, "src/mono.mjs"));
  writeRepoFile(root, "src/part1.mjs", "// governs: none\nexport function part1() { return 1; }\n");
  writeRepoFile(root, "src/part2.mjs", "// governs: none\nexport function part2() { return 2; }\n");

  const relocated = gdd(root, ["behavior", "relocate", "--from", "src/mono.mjs", "--to", "src/part1.mjs", "--to", "src/part2.mjs"]);
  assert.equal(relocated.ok, true, JSON.stringify(relocated));

  // Add a tiny anchored + verified behavior for the goal itself so close has a behavior delta and passing test.
  writeRepoFile(root, "src/owned.mjs", "export function owned() { return 42; }\n");
  const owned = captureBehavior(root, "Owned module returns forty-two.", ["--applies-to", "src/owned.mjs", "--goal", goalId], "2026-08-16T09:05:00Z");
  assert.equal(owned.ok, true, JSON.stringify(owned));
  writeRepoFile(root, "src/owned.mjs", `// governs: ${owned.behavior_id}\nexport function owned() { return 42; }\n`);
  writeRepoFile(
    root,
    "test/owned.test.mjs",
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { owned } from "../src/owned.mjs";\n// verifies: ${owned.behavior_id}\ntest("owned returns 42", () => { assert.equal(owned(), 42); });\n`,
  );
  writeFileSync(
    join(root, ".gdd/tests.json"),
    `${JSON.stringify({
      schema_version: "1.0",
      entries: [{ pattern: "test/**/*.test.mjs", command: "node --test {files}", results: "tap" }],
    }, null, 2)}\n`,
  );

  const w = gdd(root, ["work", "add", "--goal", goalId, "--title", "Split module", "--capability", "implement", "--satisfies", "SC-0001"]);
  const workId = w.changes[0].match(/WORK-\d+/)[0];
  assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", workId]).ok, true);
  const done = gdd(root, [
    "work", "done",
    "--goal", goalId, "--node", workId,
    "--changed", "src/part1.mjs",
    "--changed", "src/part2.mjs",
    "--changed", "src/owned.mjs",
    "--changed", "test/owned.test.mjs",
    "--satisfies", "SC-0001",
    "--claim", "Split mono module and relocated legacy behavior without attaching it to the goal.",
    "--reused", "none|split module into independent declarations with no shared helper to extend",
    "--unaffected", `${legacy.behavior_id}|refactor only split mono.mjs files without altering the relocated rule`,
  ]);
  assert.equal(done.ok, true, JSON.stringify(done));

  satisfyCertificationCloseChecks(root, goalId);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Split verified"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Constraint verified"]).ok, true);

  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "split mono and relocate");

  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  delete cleanEnv.NODE_TEST_WORKER_ID;

  const regInit = gdd(root, ["test", "registry", "init", "--goal", goalId, "--test", "test/owned.test.mjs::owned returns 42"], { env: cleanEnv });
  assert.equal(regInit.ok, true, JSON.stringify(regInit));
  const testRun = gdd(root, ["test", "run", "--goal", goalId], { env: cleanEnv });
  assert.equal(testRun.ok, true, JSON.stringify(testRun));
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "record registry and test run");

  const closeCheck = gdd(root, ["close-check", "--head", "HEAD", "--branch", `goal/${goalId}`]);
  assert.equal(closeCheck.ok, true, `pre-existing unanchored relocated behavior must not fail close-check: ${JSON.stringify(closeCheck)}`);

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, `goal close must succeed without behavior_unanchored on relocated legacy behavior: ${JSON.stringify(closed)}`);

  // Negative checks: newly captured OR substantively amended behaviors under a goal still refuse behavior_unanchored.
  const d2 = captureBehavior(root, "Defect two for negative unanchored capture test.", ["--applies-to", "src/part1.mjs", "--defect", "defect two for negative unanchored test"], "2026-08-16T09:08:00Z");
  assert.equal(d2.ok, true, JSON.stringify(d2));
  const g2 = startGoal(root, ["--title", "Unanchored capture check", "--slug", "unanchored-check", "--from-defect", d2.behavior_id]);
  assert.equal(g2.ok, true, JSON.stringify(g2));
  emptyRegistry(gdd, root, g2.goal_id);
  const unanchored = captureBehavior(root, "Goal-captured rule lacking a governs anchor.", ["--applies-to", "src/part1.mjs", "--goal", g2.goal_id], "2026-08-16T09:10:00Z");
  assert.equal(unanchored.ok, true, JSON.stringify(unanchored));
  satisfyCertificationCloseChecks(root, g2.goal_id);
  assert.equal(gdd(root, ["evidence", "record", "--goal", g2.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "pass"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", g2.goal_id, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "pass"]).ok, true);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "second goal unanchored capture");
  const blockedClose = gdd(root, ["goal", "close", "--goal", g2.goal_id, "--changed", "src/part1.mjs"]);
  assert.equal(blockedClose.ok, false);
  assert.equal(blockedClose.code, "behavior_unanchored");
  assert.equal(blockedClose.details.behaviors[0].behavior_id, unanchored.behavior_id);

  // Also verify behavior amend --goal on an unanchored behavior triggers behavior_unanchored.
  const d3 = captureBehavior(root, "Defect three for negative unanchored amend test.", ["--applies-to", "src/part1.mjs", "--defect", "defect three for negative unanchored test"], "2026-08-16T09:12:00Z");
  assert.equal(d3.ok, true, JSON.stringify(d3));
  const g3 = startGoal(root, ["--title", "Unanchored amend check", "--slug", "unanchored-amend", "--from-defect", d3.behavior_id]);
  assert.equal(g3.ok, true, JSON.stringify(g3));
  emptyRegistry(gdd, root, g3.goal_id);
  const amendedUnanchored = gdd(root, [
    "behavior", "amend",
    "--behavior", legacy.behavior_id,
    "--statement", "Amended rule over split part1 module still unanchored.",
    "--goal", g3.goal_id,
  ]);
  assert.equal(amendedUnanchored.ok, true, JSON.stringify(amendedUnanchored));
  satisfyCertificationCloseChecks(root, g3.goal_id);
  assert.equal(gdd(root, ["evidence", "record", "--goal", g3.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "pass"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", g3.goal_id, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "pass"]).ok, true);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "third goal unanchored amend");
  const blockedAmendClose = gdd(root, ["goal", "close", "--goal", g3.goal_id, "--changed", "src/part1.mjs"]);
  assert.equal(blockedAmendClose.ok, false);
  assert.equal(blockedAmendClose.code, "behavior_unanchored");
  assert.equal(blockedAmendClose.details.behaviors[0].behavior_id, legacy.behavior_id);
});

// verifies: B-b33e9fe3, B-1ede1e12, B-e5cfcea3
test("behavior relocate reports unreadable_goals without failing when an affected goal state file is corrupt", () => {
  const root = workspace();
  writeRepoFile(root, "src/old.mjs", "// old\n");
  writeRepoFile(root, "src/new.mjs", "// new\n");
  const b = captureBehavior(root, "Behavior whose affected goal is unreadable.", ["--applies-to", "src/old.mjs"], "2026-08-16T09:00:00Z");
  const goal = startGoal(root, ["--title", "Unreadable goal", "--slug", "unreadable-goal", "--in", "src/old.mjs"]);
  assert.ok(b.ok && goal.ok);

  const corruptPath = join(root, `.gdd/goals/${goal.goal_id}/goal.json`);
  writeFileSync(corruptPath, "{broken-json\n", "utf8");

  const dry = gdd(root, ["behavior", "relocate", "--from", "src/old.mjs", "--to", "src/new.mjs", "--dry-run"], { now: "2026-11-26T12:00:00Z" });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.applied, false);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.relocated_count, 1);
  assert.equal(dry.unreadable_goals.length, 1);
  assert.equal(dry.unreadable_goals[0].goal_id, goal.goal_id);
  assert.equal(dry.unreadable_goals[0].path, `.gdd/goals/${goal.goal_id}/goal.json`);
  assert.ok(dry.unreadable_goals[0].error.length > 0);

  const res = gdd(root, ["behavior", "relocate", "--from", "src/old.mjs", "--to", "src/new.mjs"], { now: "2026-11-26T12:00:00Z" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.applied, true);
  assert.equal(res.relocated_count, 1);
  assert.equal(res.unreadable_goals.length, 1);
  assert.equal(res.unreadable_goals[0].goal_id, goal.goal_id);
  assert.equal(res.unreadable_goals[0].path, `.gdd/goals/${goal.goal_id}/goal.json`);
  assert.ok(res.unreadable_goals[0].error.length > 0);
});
