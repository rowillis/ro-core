// Process designer: Rodney Willis
// Tests for decoupled behavior verification stamps (verifications.jsonl),
// anchor selection / statement_changed staleness, and true 3-way %O record merge.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  behaviorCatalog, buildBehaviorVerificationEntry, readBehaviorVerifications,
  statementFingerprint, validateBehaviors,
} from "../lib/audit.mjs";
import { installMergeBoundary } from "../lib/bundle.mjs";
import { ControllerError } from "../lib/core.mjs";
import { mergeBehavior3Way, mergeOutcome3Way } from "../lib/reconcile-records.mjs";
import { behaviorAnchor, staleBehaviors, staleFlag } from "../lib/staleness.mjs";
import { FIXTURE_NONE, captureBehavior, gdd, satisfyCertificationCloseChecks, workspace } from "./gdd-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const controller = join(processRoot, "gdd.mjs");
const NOW = "2026-11-27T12:00:00Z";

function git(dir, args, { allowFail = false } = {}) {
  const res = spawnSync(
    "git",
    ["-C", dir, "-c", "user.name=tester", "-c", "user.email=tester@example.invalid", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8" },
  );
  if (!allowFail && res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
  return res;
}

function commitAll(dir, message) {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "--quiet", "-m", message]);
}

function initGitWorkspace() {
  const root = fixtureDir("gdd-verif-git-");
  git(root, ["init", "--quiet", "--initial-branch=main"]);
  assert.equal(gdd(root, ["init"], { now: NOW }).ok, true);
  for (const sub of ["gdd.mjs", "commands", "lib", "manifests", "schemas"]) {
    cpSync(join(processRoot, sub), join(root, ".gdd-controller", sub), { recursive: true });
  }
  installMergeBoundary(root);
  return root;
}

function closeablePreservingGoal(root, behaviorId, title, now) {
  const defectBeh = captureBehavior(root, `Defect anchor for ${title} fixture`, [], now);
  gdd(root, ["behavior", "report-defect", "--behavior", defectBeh.behavior_id, "--report", "fixture defect for close"], { now });
  const started = gdd(root, [
    "goal", "start",
    "--title", title,
    "--outcome", `${title} outcome`,
    "--success", `${title} passes`,
    "--preserves", behaviorId,
    ...FIXTURE_NONE,
    "--from-defect", defectBeh.behavior_id,
  ], { now });
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  gdd(root, ["work", "add", "--goal", goalId, "--title", "Do work", "--satisfies", "SC-0001", "--kind", "engineering"], { now });
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"], { now });
  gdd(root, ["work", "done", "--goal", goalId, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", "delivered criterion in fixture"], { now });
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "criterion passed"], { now });
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "preserved behavior passed"], { now });
  gdd(root, ["behavior", "amend", "--behavior", defectBeh.behavior_id, "--resolves-defect"], { now });
  satisfyCertificationCloseChecks(root, goalId, { now });
  return goalId;
}

// verifies: B-8773b1d7, B-2fd009e5
test("goal close leaves preserved B-*.json untouched, appends deterministic VER-* entry with commit and statement_fingerprint, and rolls back verifications.jsonl on failed close", { skip: process.getuid?.() === 0 }, () => {
  const root = initGitWorkspace();
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/feature.mjs"), "export const x = 1;\n");
  const beh = gdd(root, ["behavior", "capture", "--statement", "Feature keeps invariant intact.", "--applies-to", "src/feature.mjs"], { now: "2026-11-27T10:00:00Z" });
  assert.equal(beh.ok, true, JSON.stringify(beh));
  const behPath = join(root, ".gdd/behaviors", `${beh.behavior_id}.json`);
  const behBytesBefore = readFileSync(behPath, "utf8");

  const goal1 = closeablePreservingGoal(root, beh.behavior_id, "First close goal", "2026-11-27T11:00:00Z");
  commitAll(root, "setup goal 1");
  const head1 = git(root, ["rev-parse", "HEAD"]).stdout.trim();

  const closed1 = gdd(root, ["goal", "close", "--goal", goal1], { now: "2026-11-27T11:30:00Z" });
  assert.equal(closed1.ok, true, JSON.stringify(closed1));
  assert.equal(readFileSync(behPath, "utf8"), behBytesBefore, "preserved B-*.json must remain byte-identical");

  const verPath = join(root, ".gdd/behaviors/verifications.jsonl");
  const preFailureBytes = readFileSync(verPath);
  const firstLines = preFailureBytes.toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(firstLines.length, 1);
  assert.match(firstLines[0].id, /^VER-[0-9a-f]{16}$/);
  assert.equal(firstLines[0].commit, head1);
  assert.equal(firstLines[0].statement_fingerprint, statementFingerprint("Feature keeps invariant intact."));
  assert.equal(validateBehaviors(processRoot, root).length, 0);

  // Now fail a second goal close commit and assert pre-close verifications.jsonl bytes are restored verbatim.
  const goal2 = closeablePreservingGoal(root, beh.behavior_id, "Failed close goal", "2026-11-27T12:00:00Z");
  const eventsPath = join(root, `.gdd/goals/${goal2}/events.jsonl`);
  chmodSync(eventsPath, 0o444);
  const failed = spawnSync(
    process.execPath,
    fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "--now", "2026-11-27T12:30:00Z", "goal", "close", "--goal", goal2]),
    { encoding: "utf8" },
  );
  chmodSync(eventsPath, 0o644);
  assert.notEqual(failed.status, 0);
  assert.deepEqual(readFileSync(verPath), preFailureBytes, "failed close must restore pre-close verifications.jsonl bytes");
  assert.equal(readFileSync(behPath, "utf8"), behBytesBefore);
});

// verifies: B-8773b1d7, B-f7b0ea14
test("verifications.jsonl merges across branches via merge=union, deduplicates identical entries, and surfaces chronological history with legacy git commits", () => {
  const root = initGitWorkspace();
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/shared.mjs"), "export const v = 1;\n");
  const beh = gdd(root, ["behavior", "capture", "--statement", "Shared behavior holds across branches.", "--applies-to", "src/shared.mjs"], { now: "2026-11-27T09:00:00Z" });
  const behPath = join(root, ".gdd/behaviors", `${beh.behavior_id}.json`);
  // Seed one historical embedded verified commit in git history, then strip embedded verified cleanly.
  const baseRec = JSON.parse(readFileSync(behPath, "utf8"));
  writeFileSync(behPath, JSON.stringify({
    ...baseRec,
    verified: { goal_id: "GOAL-2026-10-legacy", evidence_id: "EVD-0001", fingerprint: "a".repeat(64), at: "2026-10-01T00:00:00Z" },
  }, null, 2) + "\n");
  commitAll(root, "legacy embedded verified");
  writeFileSync(behPath, JSON.stringify(baseRec, null, 2) + "\n");
  const goalA = closeablePreservingGoal(root, beh.behavior_id, "Branch A goal", "2026-11-27T10:00:00Z");
  const goalB = closeablePreservingGoal(root, beh.behavior_id, "Branch B goal", "2026-11-27T10:05:00Z");
  commitAll(root, "base goals");

  git(root, ["checkout", "-q", "-b", "branch-a"]);
  assert.equal(gdd(root, ["goal", "close", "--goal", goalA], { now: "2026-11-27T10:30:00Z" }).ok, true);
  commitAll(root, "close goalA");

  git(root, ["checkout", "-q", "main"]);
  assert.equal(gdd(root, ["goal", "close", "--goal", goalB], { now: "2026-11-27T11:00:00Z" }).ok, true);
  commitAll(root, "close goalB");

  const merged = git(root, ["merge", "--no-edit", "branch-a"]);
  assert.equal(merged.status, 0, merged.stderr);

  const verPath = join(root, ".gdd/behaviors/verifications.jsonl");
  const rawVer = readFileSync(verPath, "utf8");
  assert.doesNotMatch(rawVer, /^<{7} /m);
  // Simulate duplicate lines emitted by merge=union on converging merges.
  writeFileSync(verPath, rawVer + rawVer);
  const loaded = readBehaviorVerifications(root, { processRoot });
  assert.equal(loaded.entries.length, 2, "identical (id, payload) duplicates must deduplicate cleanly");
  assert.deepEqual(validateBehaviors(processRoot, root), []);

  const full = gdd(root, ["behaviors", "--behavior", beh.behavior_id, "--full"]);
  assert.equal(full.ok, true, JSON.stringify(full));
  const entry = full.groups[0].behaviors[0];
  assert.equal(entry.verified.goal_id, goalB, "newest matching JSONL entry wins");
  const verHistory = entry.history.filter((h) => h.event === "verified");
  assert.deepEqual(verHistory.map((h) => h.goal_id), ["GOAL-2026-10-legacy", goalA, goalB]);
});

// verifies: B-8773b1d7
test("verifications.jsonl reader and validateBehaviors fail closed on conflicts, markers, partial lines, invalid UTF-8, and schema errors (Rule 17)", () => {
  const root = workspace(NOW);
  const beh = captureBehavior(root, "Reader fails closed on invalid verifications log.", ["src/a.mjs"], NOW);
  const valid = buildBehaviorVerificationEntry({
    behaviorId: beh.behavior_id,
    goalId: "GOAL-2026-11-test",
    evidenceId: "EVD-0001",
    evidenceFingerprint: "a".repeat(64),
    commit: "b".repeat(40),
    statement: "Reader fails closed on invalid verifications log.",
    at: NOW,
  });
  const verPath = join(root, ".gdd/behaviors/verifications.jsonl");

  // 1. Same id with differing payload -> verification_log_conflict
  const colliding = { ...valid, fingerprint: "c".repeat(64) };
  writeFileSync(verPath, `${JSON.stringify(valid)}\n${JSON.stringify(colliding)}\n`);
  assert.throws(
    () => readBehaviorVerifications(root, { processRoot }),
    (err) => err instanceof ControllerError && err.code === "verification_log_conflict",
  );
  assert.ok(validateBehaviors(processRoot, root).some((e) => e.includes("verification_log_conflict")));

  // 2. Git conflict markers -> state_file_conflicted
  writeFileSync(verPath, `<<<<<<< ours\n${JSON.stringify(valid)}\n=======\n${JSON.stringify(colliding)}\n>>>>>>> theirs\n`);
  assert.throws(
    () => readBehaviorVerifications(root, { processRoot }),
    (err) => err instanceof ControllerError && err.code === "state_file_conflicted",
  );

  // 3. Unrecognized/invalid forms -> unreadable_state
  const badBytes = [
    ["incomplete last line", Buffer.from(JSON.stringify(valid), "utf8")],
    ["blank line", Buffer.from(`${JSON.stringify(valid)}\n\n`, "utf8")],
    ["invalid json", Buffer.from("{not-json\n", "utf8")],
    ["invalid utf-8", Buffer.from([0xff, 0xfe, 0x0a])],
    ["unknown schema_version", Buffer.from(`${JSON.stringify({ ...valid, schema_version: "2.0" })}\n`, "utf8")],
    ["invalid id prefix", Buffer.from(`${JSON.stringify({ ...valid, id: "BAD-1234" })}\n`, "utf8")],
    ["bad commit length", Buffer.from(`${JSON.stringify({ ...valid, commit: "abc" })}\n`, "utf8")],
    ["unexpected property", Buffer.from(`${JSON.stringify({ ...valid, extra: true })}\n`, "utf8")],
  ];
  for (const [label, buf] of badBytes) {
    writeFileSync(verPath, buf);
    assert.throws(
      () => readBehaviorVerifications(root, { processRoot }),
      (err) => err instanceof ControllerError && err.code === "unreadable_state",
      label,
    );
    assert.ok(validateBehaviors(processRoot, root).some((e) => e.includes("unreadable_state")), label);
  }
});

// verifies: B-0d1811d8
test("behaviorCatalog, behaviorAnchor, and staleFlag handle statement_fingerprint matching, newer verification vs older acknowledge, legacy fallback, and statement_changed", () => {
  const root = initGitWorkspace();
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/mod.mjs"), "export const n = 1;\n");
  const beh = gdd(root, ["behavior", "capture", "--statement", "Original invariant statement.", "--applies-to", "src/mod.mjs"], { now: "2026-11-27T08:00:00Z" });
  const behPath = join(root, ".gdd/behaviors", `${beh.behavior_id}.json`);
  commitAll(root, "c0");
  const c0 = git(root, ["rev-parse", "HEAD"]).stdout.trim();

  // Commit c1 edits src/mod.mjs, then acknowledged at c1 (at 09:00).
  writeFileSync(join(root, "src/mod.mjs"), "export const n = 2;\n");
  commitAll(root, "c1");
  const c1 = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const rec0 = JSON.parse(readFileSync(behPath, "utf8"));
  writeFileSync(behPath, JSON.stringify({
    ...rec0,
    acknowledged: { commit: c1, at: "2026-11-27T09:00:00Z", by: "Rodney Willis" },
    // Seed legacy verified too: JSONL entries must override it once present.
    verified: { goal_id: "GOAL-2026-10-old", evidence_id: "EVD-0001", fingerprint: "f".repeat(64), at: "2026-11-27T08:30:00Z" },
  }, null, 2) + "\n");
  commitAll(root, "ack at c1");

  // Without verifications.jsonl, behaviorCatalog falls back to legacy verified and behaviorAnchor uses acknowledged c1.
  const legacyCat = behaviorCatalog(root, { behavior: beh.behavior_id }).groups[0].behaviors[0];
  assert.equal(legacyCat.verified.goal_id, "GOAL-2026-10-old");
  assert.equal(behaviorAnchor(root, JSON.parse(readFileSync(behPath, "utf8"))), c1);

  // Commit c2 edits src/mod.mjs, then verifications.jsonl records a newer verification at c2 (10:00 > ack 09:00).
  writeFileSync(join(root, "src/mod.mjs"), "export const n = 3;\n");
  commitAll(root, "c2");
  const c2 = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const verPath = join(root, ".gdd/behaviors/verifications.jsonl");
  const vNew = buildBehaviorVerificationEntry({
    behaviorId: beh.behavior_id,
    goalId: "GOAL-2026-11-new",
    evidenceId: "EVD-0002",
    evidenceFingerprint: "a".repeat(64),
    commit: c2,
    statement: "Original invariant statement.",
    at: "2026-11-27T10:00:00Z",
  });
  writeFileSync(verPath, `${JSON.stringify(vNew)}\n`);

  const recNow = JSON.parse(readFileSync(behPath, "utf8"));
  // Newer verification (10:00) beats older acknowledge (09:00): anchor is c2, so NOT stale!
  assert.equal(behaviorAnchor(root, recNow), c2);
  assert.equal(staleFlag(root, recNow), null);
  const catNew = behaviorCatalog(root, { behavior: beh.behavior_id }).groups[0].behaviors[0];
  assert.equal(catNew.verified.goal_id, "GOAL-2026-11-new");
  assert.equal(catNew.verified.commit, c2);

  // Commit c3 edits src/mod.mjs after c2 -> stale points to c3 on src/mod.mjs!
  writeFileSync(join(root, "src/mod.mjs"), "export const n = 4;\n");
  commitAll(root, "c3");
  const c3 = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const staleAfterC2 = staleFlag(root, recNow);
  assert.equal(staleAfterC2.since_commit, c3);
  assert.equal(staleAfterC2.path, "src/mod.mjs");

  // Amending statement invalidates verification: catalog omits verified, staleFlag returns statement_changed!
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", beh.behavior_id, "--statement", "Amended invariant statement."], { now: "2026-11-27T11:00:00Z" }).ok, true);
  const amendedRec = JSON.parse(readFileSync(behPath, "utf8"));
  const catAmended = behaviorCatalog(root, { behavior: beh.behavior_id }).groups[0].behaviors[0];
  assert.equal(catAmended.verified, undefined, "mismatched statement_fingerprint must omit verified and ignore legacy verified");
  assert.deepEqual(staleFlag(root, amendedRec), {
    reason: "statement_changed",
    since_commit: c2,
    since_date: "2026-11-27T11:00:00Z",
    path: `.gdd/behaviors/${beh.behavior_id}.json`,
  });
  assert.equal(staleBehaviors(root).some((row) => row.id === beh.behavior_id && row.stale.reason === "statement_changed"), true);

  // Acknowledge clears statement_changed and re-anchors to HEAD.
  assert.equal(gdd(root, ["behavior", "acknowledge", "--behavior", beh.behavior_id], { now: "2026-11-27T11:30:00Z" }).ok, true);
  assert.equal(staleFlag(root, JSON.parse(readFileSync(behPath, "utf8"))), null);

  // Outside git (since_commit: null): goal close records commit: null and statement_changed still surfaces cleanly without graph.json!
  const nonGit = fixtureDir("gdd-nongit-");
  assert.equal(gdd(nonGit, ["init"], { now: "2026-11-27T10:00:00Z" }).ok, true);
  const ngBeh = captureBehavior(nonGit, "Initial non-git rule.", ["src/a.mjs"], "2026-11-27T10:00:00Z");
  const ngDefect = captureBehavior(nonGit, "Non-git defect root.", [], "2026-11-27T10:00:00Z");
  gdd(nonGit, ["behavior", "report-defect", "--behavior", ngDefect.behavior_id, "--report", "fixture defect"], { now: "2026-11-27T10:00:00Z" });
  const ngGoal = gdd(nonGit, [
    "goal", "start", "--title", "Non-git close", "--outcome", "closes outside git", "--success", "passes",
    "--preserves", ngBeh.behavior_id, ...FIXTURE_NONE, "--from-defect", ngDefect.behavior_id,
  ], { now: "2026-11-27T10:10:00Z" });
  gdd(nonGit, ["work", "add", "--goal", ngGoal.goal_id, "--title", "Work", "--satisfies", "SC-0001", "--kind", "engineering"], { now: "2026-11-27T10:15:00Z" });
  gdd(nonGit, ["work", "start", "--goal", ngGoal.goal_id, "--node", "WORK-0001"], { now: "2026-11-27T10:15:00Z" });
  gdd(nonGit, ["work", "done", "--goal", ngGoal.goal_id, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", "delivered outside git"], { now: "2026-11-27T10:20:00Z" });
  gdd(nonGit, ["evidence", "record", "--goal", ngGoal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "ok"], { now: "2026-11-27T10:25:00Z" });
  gdd(nonGit, ["evidence", "record", "--goal", ngGoal.goal_id, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "ok"], { now: "2026-11-27T10:25:00Z" });
  gdd(nonGit, ["behavior", "amend", "--behavior", ngDefect.behavior_id, "--resolves-defect"], { now: "2026-11-27T10:25:00Z" });
  satisfyCertificationCloseChecks(nonGit, ngGoal.goal_id, { now: "2026-11-27T10:26:00Z" });
  const ngClosed = gdd(nonGit, ["goal", "close", "--goal", ngGoal.goal_id], { now: "2026-11-27T10:30:00Z" });
  assert.equal(ngClosed.ok, true, JSON.stringify(ngClosed));
  const ngVer = JSON.parse(readFileSync(join(nonGit, ".gdd/behaviors/verifications.jsonl"), "utf8").trim());
  assert.equal(ngVer.commit, null);
  assert.equal(gdd(nonGit, ["behavior", "amend", "--behavior", ngBeh.behavior_id, "--statement", "Changed non-git rule."], { now: "2026-11-27T11:00:00Z" }).ok, true);
  const ngFlag = staleBehaviors(nonGit).find((row) => row.id === ngBeh.behavior_id)?.stale;
  assert.deepEqual(ngFlag, {
    reason: "statement_changed",
    since_commit: null,
    since_date: "2026-11-27T11:00:00Z",
    path: `.gdd/behaviors/${ngBeh.behavior_id}.json`,
  });
});

// verifies: B-631fc0a0, B-2d94f13b, B-4a415a3b
test("3-way %O behavior/outcome merge handles legacy verified stripping, stage :1: base reconcile, and all 3 cross-field guards", () => {
  const baseBeh = {
    schema_version: "1.0",
    id: "B-11223344",
    statement: "Base behavior statement",
    status: "active",
    applies_to: ["src/a.mjs"],
    supports: ["O-11223344"],
    source: { captured_by: "implementation", goal_id: "GOAL-2026-11-base" },
    verified: { goal_id: "GOAL-2026-11-old", evidence_id: "EVD-0001", fingerprint: "a".repeat(64), at: "2026-11-20T00:00:00Z" },
    created_at: "2026-11-10T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
  };

  // 1. Legacy verified stripping converges cleanly when one side strips verified and other keeps it.
  const oursStripped = { ...baseBeh, updated_at: "2026-11-21T00:00:00Z" };
  delete oursStripped.verified;
  const theirsKept = { ...baseBeh, applies_to: ["src/a.mjs", "src/b.mjs"], updated_at: "2026-11-22T00:00:00Z" };
  const strippedRes = mergeBehavior3Way(baseBeh, oursStripped, theirsKept);
  assert.deepEqual(strippedRes.conflicts, []);
  assert.equal(strippedRes.merged.verified, undefined);
  assert.deepEqual(strippedRes.merged.applies_to, ["src/a.mjs", "src/b.mjs"]);

  // 2. Guard 1 (behavior): status/retired vs semantic field (defect, statement, applies_to, etc.)
  const oursRetired = {
    ...baseBeh, status: "retired",
    retired: { reason: "obsolete behavior", approved_by: "Rodney Willis", at: "2026-11-21T00:00:00Z" },
  };
  const theirsDefect = {
    ...baseBeh,
    defect: { report: "broken on edge case", reported_by: "tester", at: "2026-11-22T00:00:00Z" },
  };
  const g1Beh = mergeBehavior3Way(baseBeh, oursRetired, theirsDefect);
  assert.ok(g1Beh.conflicts.includes("status"));
  assert.ok(g1Beh.conflicts.includes("defect"));

  // 3. Guard 1 (outcome): status/retired vs area_id
  const baseOut = {
    schema_version: "1.0",
    id: "O-11223344",
    statement: "Outcome statement for guard",
    area_id: "AREA-alpha",
    status: "confirmed",
    kind: "delivered",
    source: { goal_ids: ["GOAL-2026-11-base"], idea_ids: [], plans: [] },
    proposed_by: { actor: "tester", goal_id: "GOAL-2026-11-base", at: "2026-11-10T00:00:00Z" },
    amended_by: [],
    approvals: [],
    history: [{ at: "2026-11-10T00:00:00Z", actor: "tester", action: "propose" }],
    created_at: "2026-11-10T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
  };
  const outRetired = {
    ...baseOut, status: "retired",
    retired: { reason: "retired outcome reason", at: "2026-11-21T00:00:00Z" },
  };
  const outArea = { ...baseOut, area_id: "AREA-beta" };
  const g1Out = mergeOutcome3Way(baseOut, outRetired, outArea);
  assert.ok(g1Out.conflicts.includes("status"));
  assert.ok(g1Out.conflicts.includes("area_id"));

  // 4. Guard 2: statement vs acknowledged (or legacy verified)
  const oursStmt = { ...baseBeh, statement: "Updated behavior statement" };
  delete oursStmt.verified;
  const theirsAck = { ...baseBeh, acknowledged: { commit: "c".repeat(40), at: "2026-11-22T00:00:00Z", by: "Rodney Willis" } };
  const g2Beh = mergeBehavior3Way(baseBeh, oursStmt, theirsAck);
  assert.ok(g2Beh.conflicts.includes("statement"));
  assert.ok(g2Beh.conflicts.includes("acknowledged"));

  // 5. Guard 3: link kind switch (supports vs plumbing) vs modifying either link field (even from unlinked base)
  const unlinkedBase = { ...baseBeh };
  delete unlinkedBase.supports;
  const oursSup = { ...unlinkedBase, supports: ["O-11223344"] };
  const theirsPlumb = { ...unlinkedBase, plumbing: { protects: "O-11223344", reason: "plumbing protecting outcome cleanly" } };
  const g3Beh = mergeBehavior3Way(unlinkedBase, oursSup, theirsPlumb);
  assert.ok(g3Beh.conflicts.includes("supports"));
  assert.ok(g3Beh.conflicts.includes("plumbing"));

  // 6. Real git merge conflict without custom driver uses stage :1: base in `behavior reconcile` and `reconcile --all`!
  const root = fixtureDir("gdd-reconcile-stage1-");
  git(root, ["init", "--quiet", "--initial-branch=main"]);
  assert.equal(gdd(root, ["init"], { now: NOW }).ok, true);
  const behPath = join(root, ".gdd/behaviors/B-11223344.json");
  const cleanBase = { ...baseBeh };
  delete cleanBase.verified;
  writeFileSync(behPath, JSON.stringify(cleanBase, null, 2) + "\n");
  commitAll(root, "base");

  // Branch A changes statement, Branch B changes applies_to (creates 2-way conflict markers in git without gdd-behavior driver).
  git(root, ["checkout", "-q", "-b", "side-b"]);
  writeFileSync(behPath, JSON.stringify({ ...cleanBase, applies_to: ["src/a.mjs", "src/b.mjs"], updated_at: "2026-11-22T00:00:00Z" }, null, 2) + "\n");
  commitAll(root, "side-b applies_to");

  git(root, ["checkout", "-q", "main"]);
  writeFileSync(behPath, JSON.stringify({ ...cleanBase, statement: "Main updated behavior statement", updated_at: "2026-11-21T00:00:00Z" }, null, 2) + "\n");
  commitAll(root, "main statement");

  // Force plain 2-way conflict by merging without .gitattributes gdd-behavior driver.
  const mergeRes = git(root, ["merge", "--no-commit", "side-b"], { allowFail: true });
  if (mergeRes.status === 0) {
    // Even if git auto-merged lines, simulate 2-way conflict markers while stage :1: exists in index!
    writeFileSync(behPath, `<<<<<<< HEAD\n${JSON.stringify({ ...cleanBase, statement: "Main updated behavior statement", updated_at: "2026-11-21T00:00:00Z" }, null, 2)}\n=======\n${JSON.stringify({ ...cleanBase, applies_to: ["src/a.mjs", "src/b.mjs"], updated_at: "2026-11-22T00:00:00Z" }, null, 2)}\n>>>>>>> side-b\n`);
  }
  const rec = gdd(root, ["behavior", "reconcile", "--behavior", "B-11223344"], { now: NOW });
  assert.equal(rec.ok, true, JSON.stringify(rec));
  assert.equal(rec.resolution, "auto_merged");
  assert.equal(rec.behavior.statement, "Main updated behavior statement");
  assert.deepEqual(rec.behavior.applies_to, ["src/a.mjs", "src/b.mjs"]);
});

// verifies: B-0d1811d8, B-8773b1d7
test("parallel branches touching governed applies_to code and closing preserving goals report stale after merge", () => {
  const root = initGitWorkspace();
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/shared.mjs"), "// base\nexport function alpha() { return 1; }\n\n\n\n\nexport function beta() { return 2; }\n");
  const cap = captureBehavior(root, "Shared module keeps alpha and beta", ["--applies-to", "src/shared.mjs"], NOW);
  assert.equal(cap.ok, true, JSON.stringify(cap));
  writeFileSync(join(root, "src/shared.mjs"), `// governs: ${cap.behavior_id}\nexport function alpha() { return 1; }\n\n\n\n\nexport function beta() { return 2; }\n`);
  commitAll(root, "base shared module");

  git(root, ["checkout", "-q", "-b", "branch-a"]);
  writeFileSync(join(root, "src/shared.mjs"), `// governs: ${cap.behavior_id}\nexport function alpha() { return 10; }\n\n\n\n\nexport function beta() { return 2; }\n`);
  commitAll(root, "branch-a change");
  const branchACodeCommit = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const goalA = closeablePreservingGoal(root, cap.behavior_id, "Branch A stale goal", "2026-11-27T13:00:00Z");
  commitAll(root, "setup branch-a goal");
  const closeA = gdd(root, ["goal", "close", "--goal", goalA], { now: "2026-11-27T13:05:00Z" });
  assert.equal(closeA.ok, true, JSON.stringify(closeA));
  commitAll(root, "close branch-a goal");

  git(root, ["checkout", "-q", "main"]);
  const ctxPath = join(root, ".gdd/context.json");
  const ctx = JSON.parse(readFileSync(ctxPath, "utf8"));
  ctx.active_goal = null;
  writeFileSync(ctxPath, JSON.stringify(ctx, null, 2) + "\n");
  writeFileSync(join(root, "src/shared.mjs"), `// governs: ${cap.behavior_id}\nexport function alpha() { return 1; }\n\n\n\n\nexport function beta() { return 20; }\n`);
  commitAll(root, "main change");
  const goalMain = closeablePreservingGoal(root, cap.behavior_id, "Main stale goal", "2026-11-27T14:00:00Z");
  commitAll(root, "setup main goal");
  const closeMain = gdd(root, ["goal", "close", "--goal", goalMain], { now: "2026-11-27T14:05:00Z" });
  assert.equal(closeMain.ok, true, JSON.stringify(closeMain));
  commitAll(root, "close main goal");

  const merged = git(root, ["merge", "--no-edit", "branch-a"], { allowFail: true });
  assert.equal(merged.status, 0, merged.stderr);
  const mergeHead = git(root, ["rev-parse", "HEAD"]).stdout.trim();

  const mergedBeh = behaviorCatalog(root, { behavior: cap.behavior_id }).groups[0].behaviors[0];
  assert.equal(mergedBeh.verified.goal_id, goalMain);
  const flag = staleFlag(root, mergedBeh);
  assert.ok(flag, "merged behavior must report stale when parallel branch touched governed applies_to");
  assert.equal(flag.reason, undefined);
  assert.ok([branchACodeCommit, mergeHead].includes(flag.since_commit), `expected since_commit to match branch-a or merge HEAD, got ${flag.since_commit}`);
  const staleList = staleBehaviors(root, { behavior: cap.behavior_id });
  assert.ok(staleList.some((item) => item.id === cap.behavior_id));
});

// verifies: B-8773b1d7, B-2fd009e5
test("stampVerifiedBehaviors records newest current passing evidence after constraint restatement and fail-then-pass", () => {
  const root = initGitWorkspace();
  mkdirSync(join(root, "src"), { recursive: true });
  const cap = captureBehavior(root, "Original wording before restatement", ["--applies-to", "src/a.mjs"], NOW);
  assert.equal(cap.ok, true, JSON.stringify(cap));
  const defectBeh = captureBehavior(root, "Defect anchor for restatement stamp fixture", [], NOW);
  gdd(root, ["behavior", "report-defect", "--behavior", defectBeh.behavior_id, "--report", "fixture defect for stamp"], { now: NOW });
  writeFileSync(join(root, "src/a.mjs"), `// governs: ${cap.behavior_id}\nexport const a = 1;\n`);
  commitAll(root, "base behavior");

  const started = gdd(root, [
    "goal", "start",
    "--title", "Restate constraint stamp test",
    "--outcome", "Check stamp picks latest current pass",
    "--success", "Stamp matches latest pass evidence",
    "--preserves", cap.behavior_id,
    ...FIXTURE_NONE,
    "--from-defect", defectBeh.behavior_id,
  ], { now: "2026-11-27T12:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  assert.equal(gdd(root, ["work", "add", "--goal", goalId, "--title", "Do work", "--satisfies", "SC-0001", "--kind", "engineering"], { now: "2026-11-27T12:00:10Z" }).ok, true);
  assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"], { now: "2026-11-27T12:00:20Z" }).ok, true);
  assert.equal(gdd(root, ["work", "done", "--goal", goalId, "--node", "WORK-0001", "--satisfies", "SC-0001", "--claim", "delivered criterion in fixture"], { now: "2026-11-27T12:00:30Z" }).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", defectBeh.behavior_id, "--resolves-defect"], { now: "2026-11-27T12:00:40Z" }).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Criterion pass"], { now: "2026-11-27T12:01:00Z" }).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Initial pass"], { now: "2026-11-27T12:02:00Z" }).ok, true);

  const amended = gdd(root, [
    "behavior", "amend", "--behavior", cap.behavior_id,
    "--statement", "Restated wording for stamp check",
    "--approved-by", "Rodney Willis",
  ], { now: "2026-11-27T12:03:00Z" });
  assert.equal(amended.ok, true, JSON.stringify(amended));

  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "fail", "--summary", "Intermediate fail"], { now: "2026-11-27T12:04:00Z" }).ok, true);
  const freshPass = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fresh pass after restatement"], { now: "2026-11-27T12:05:00Z" });
  assert.equal(freshPass.ok, true, JSON.stringify(freshPass));
  const freshEvidenceId = freshPass.event.payload.node_id;
  assert.equal(gdd(root, ["finding", "resolve", "--goal", goalId, "--node", "FIND-0001", "--resolution", "Re-verified restated constraint with passing test evidence", "--evidence", freshEvidenceId], { now: "2026-11-27T12:05:30Z" }).ok, true);
  commitAll(root, "commit before close");
  satisfyCertificationCloseChecks(root, goalId, { now: "2026-11-27T12:06:00Z" });

  const closed = gdd(root, ["goal", "close", "--goal", goalId], { now: "2026-11-27T12:07:00Z" });
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const entries = readBehaviorVerifications(root, { processRoot }).entries.filter((entry) => entry.behavior_id === cap.behavior_id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].evidence_id, freshEvidenceId);
  assert.equal(entries[0].statement_fingerprint, statementFingerprint("Restated wording for stamp check"));
});

// verifies: B-0d53ce6a, B-8773b1d7
test("gdd survey checks statement_fingerprint and JSONL-overrides-legacy when counting verified behaviors", () => {
  const target = fixtureDir("gdd-survey-verif-target-");
  assert.equal(gdd(target, ["init"], { now: NOW }).ok, true);
  const b1 = captureBehavior(target, "Survey verified matching JSONL", ["--applies-to", "src/b1.mjs"], NOW);
  const b2 = captureBehavior(target, "Survey amended after JSONL", ["--applies-to", "src/b2.mjs"], NOW);
  const b3 = captureBehavior(target, "Survey legacy verified only", ["--applies-to", "src/b3.mjs"], NOW);

  // Embed legacy verified on all three to confirm JSONL overrides embedded verified on b2.
  for (const id of [b1.behavior_id, b2.behavior_id, b3.behavior_id]) {
    const p = join(target, ".gdd/behaviors", `${id}.json`);
    const rec = JSON.parse(readFileSync(p, "utf8"));
    rec.verified = { goal_id: "GOAL-2026-11-legacy", evidence_id: "EVD-0001", fingerprint: "a".repeat(64), commit: null, at: NOW };
    writeFileSync(p, JSON.stringify(rec, null, 2) + "\n");
  }
  const v1 = buildBehaviorVerificationEntry({
    behaviorId: b1.behavior_id, goalId: "GOAL-2026-11-s1", evidenceId: "EVD-0001",
    evidenceFingerprint: "b".repeat(64), commit: null, statement: "Survey verified matching JSONL", at: NOW,
  });
  const v2 = buildBehaviorVerificationEntry({
    behaviorId: b2.behavior_id, goalId: "GOAL-2026-11-s2", evidenceId: "EVD-0001",
    evidenceFingerprint: "c".repeat(64), commit: null, statement: "Old pre-amend statement", at: NOW,
  });
  writeFileSync(join(target, ".gdd/behaviors/verifications.jsonl"), `${JSON.stringify(v1)}\n${JSON.stringify(v2)}\n`);

  const res = gdd(target, ["survey", "--json"], { now: NOW });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.workspaces[0].readings.behaviors.verified, 2);
});

// verifies: B-2d94f13b, B-4a415a3b
test("behavior reconcile resolves stage :1: base when workspace is a subdirectory of git root", () => {
  const repo = fixtureDir("gdd-subws-reconcile-");
  const sub = join(repo, "app");
  mkdirSync(sub, { recursive: true });
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  assert.equal(gdd(sub, ["init"], { now: NOW }).ok, true);
  const baseBeh = {
    schema_version: "1.0",
    id: "B-11223344",
    statement: "Subdirectory base rule",
    status: "active",
    applies_to: ["src/a.mjs"],
    source: { captured_by: "manual" },
    created_at: "2026-11-10T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
  };
  const behPath = join(sub, ".gdd/behaviors/B-11223344.json");
  writeFileSync(behPath, JSON.stringify(baseBeh, null, 2) + "\n");
  commitAll(repo, "base in sub");

  git(repo, ["checkout", "-q", "-b", "side-b"]);
  writeFileSync(behPath, JSON.stringify({ ...baseBeh, applies_to: ["src/a.mjs", "src/b.mjs"], updated_at: "2026-11-22T00:00:00Z" }, null, 2) + "\n");
  commitAll(repo, "side-b applies_to");

  git(repo, ["checkout", "-q", "main"]);
  writeFileSync(behPath, JSON.stringify({ ...baseBeh, statement: "Main updated subdirectory rule", updated_at: "2026-11-21T00:00:00Z" }, null, 2) + "\n");
  commitAll(repo, "main statement");

  git(repo, ["merge", "--no-commit", "side-b"], { allowFail: true });
  writeFileSync(behPath, `<<<<<<< HEAD\n${JSON.stringify({ ...baseBeh, statement: "Main updated subdirectory rule", updated_at: "2026-11-21T00:00:00Z" }, null, 2)}\n=======\n${JSON.stringify({ ...baseBeh, applies_to: ["src/a.mjs", "src/b.mjs"], updated_at: "2026-11-22T00:00:00Z" }, null, 2)}\n>>>>>>> side-b\n`);

  const rec = gdd(sub, ["behavior", "reconcile", "--behavior", "B-11223344"], { now: NOW });
  assert.equal(rec.ok, true, JSON.stringify(rec));
  assert.equal(rec.resolution, "auto_merged");
  assert.equal(rec.behavior.statement, "Main updated subdirectory rule");
  assert.deepEqual(rec.behavior.applies_to, ["src/a.mjs", "src/b.mjs"]);
});
