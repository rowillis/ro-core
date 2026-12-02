// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs, { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listGoals } from "../lib/audit.mjs";
import {
  PER_CHECKOUT_FILES,
  PER_CHECKOUT_GLOBS,
  SESSION_MERGE_DECLARATION,
  installMergeBoundary,
} from "../lib/bundle.mjs";
import { journalSessionIds, sessionEventId, sessionIds } from "../lib/sessions.mjs";
import { repositoryRevision } from "../lib/testruns.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url));
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const validator = fileURLToPath(new URL("./validate.mjs", import.meta.url));
const T0 = "2026-11-01T10:00:00Z";
const T1 = "2026-11-01T10:05:00Z";
const T2 = "2026-11-01T10:10:00Z";
const T3 = "2026-11-01T10:15:00Z";

function git(cwd, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trim();
}

function gdd(root, args, now = T0, extraEnv = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--now", now, ...args], { encoding: "utf8", env: { ...process.env, ...extraEnv } });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

function validate(root) {
  const result = spawnSync(process.execPath, [validator, "--process-root", processRoot, "--workspace", root, "--all", "--allow-empty"], { encoding: "utf8" });
  assert.ok(result.stdout, result.stderr);
  return { status: result.status, body: JSON.parse(result.stdout) };
}

// verifies: B-1ede1e12, B-c8a1f609
test("installMergeBoundary untracks and ignores goal/idea projections, render rebuilds them, and reads leave the git index clean", () => {
  const root = fixtureDir("gdd-untracked-proj-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, ["init"]).ok, true);
  const started = gdd(root, ["goal", "start", "--title", "Projection Goal", "--outcome", "Untracked projections", "--success", "Clean status", "--legacy-source", "test", "--approved-by", "Test Approver"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const captured = gdd(root, ["idea", "capture", "--title", "Need local projection", "--need", "Need local projection", "--source", "test", "--now", T0]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const goalDocRel = `.gdd/goals/${started.goal_id}/goal.md`;
  const ideaDocRel = `.gdd/ideas/${captured.idea_id}/idea.md`;
  assert.equal(existsSync(join(root, goalDocRel)), true);
  assert.equal(existsSync(join(root, ideaDocRel)), true);

  writeFileSync(join(root, ".gdd/context.json"), `${JSON.stringify({ active_goal: started.goal_id })}\n`);
  git(root, "add", "-f", goalDocRel, ideaDocRel, ".gdd/context.json", ".gdd/goals", ".gdd/ideas");
  git(root, "commit", "-m", "track projections before install");

  const goalBytes = readFileSync(join(root, goalDocRel), "utf8");
  const ideaBytes = readFileSync(join(root, ideaDocRel), "utf8");
  const first = installMergeBoundary(root);
  assert.equal(first.gitattributes, "appended");
  assert.ok(first.untracked.includes(goalDocRel), JSON.stringify(first));
  assert.ok(first.untracked.includes(ideaDocRel), JSON.stringify(first));
  assert.equal(readFileSync(join(root, goalDocRel), "utf8"), goalBytes);
  assert.equal(readFileSync(join(root, ideaDocRel), "utf8"), ideaBytes);
  for (const { pattern, sample } of PER_CHECKOUT_GLOBS) {
    assert.ok(first.ignored.includes(pattern), JSON.stringify(first));
    git(root, "check-ignore", "-q", "--", sample);
  }
  assert.match(readFileSync(join(root, ".gitattributes"), "utf8"), new RegExp(SESSION_MERGE_DECLARATION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const second = installMergeBoundary(root);
  assert.equal(second.gitattributes, "unchanged");
  assert.deepEqual(second.untracked, []);
  assert.deepEqual(second.ignored, []);

  git(root, "add", "-A");
  git(root, "commit", "-m", "clean untracked projection baseline");
  assert.equal(git(root, "status", "--short"), "");
  assert.equal(git(root, "ls-files", "--", goalDocRel, ideaDocRel, ...PER_CHECKOUT_FILES), "");

  rmSync(join(root, goalDocRel));
  rmSync(join(root, ideaDocRel));
  const work = gdd(root, ["work", "add", "--goal", started.goal_id, "--title", "Write local doc", "--capability", "implement", "--now", T1], T1);
  assert.equal(work.ok, true, JSON.stringify(work));
  assert.equal(existsSync(join(root, goalDocRel)), true);
  assert.equal(existsSync(join(root, ideaDocRel)), false);

  const rendered = gdd(root, ["render"], T1);
  assert.equal(rendered.ok, true, JSON.stringify(rendered));
  assert.equal(existsSync(join(root, goalDocRel)), true);
  assert.equal(existsSync(join(root, ideaDocRel)), true);

  assert.equal(gdd(root, ["status"], T1).ok, true);
  assert.equal(gdd(root, ["next"], T1).ok, true);
  assert.equal(gdd(root, ["behaviors"], T1).ok, true);
  const statusLines = git(root, "status", "--short").split("\n").filter(Boolean);
  assert.equal(statusLines.some((line) => line.endsWith("/goal.md") || line.endsWith("/idea.md")), false, statusLines.join("\n"));

  const alreadyIgnoredRoot = fixtureDir("gdd-already-ignored-ideas-");
  git(alreadyIgnoredRoot, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(alreadyIgnoredRoot, ".gitignore"), ".gdd/ideas/\n");
  const installedWithBroadRule = installMergeBoundary(alreadyIgnoredRoot);
  assert.equal(installedWithBroadRule.ignored.includes(".gdd/goals/*/goal.md"), true);
  assert.equal(installedWithBroadRule.ignored.includes(".gdd/ideas/*/idea.md"), false);
});

// verifies: B-fc03ce58
test("git union-merges parallel session appends with unique EVT-h IDs and preserves prior IDs across new writes", () => {
  const root = fixtureDir("gdd-session-union-merge-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, ["init"]).ok, true);
  installMergeBoundary(root);
  const g1 = gdd(root, ["goal", "start", "--title", "Base Goal", "--outcome", "Base outcome", "--success", "Base works", "--legacy-source", "test-one", "--approved-by", "Test Approver"]);
  assert.equal(g1.ok, true, JSON.stringify(g1));
  const g2 = gdd(root, ["goal", "start", "--title", "Branch Two", "--outcome", "Two outcome", "--success", "Two works", "--legacy-source", "test-two", "--approved-by", "Test Approver"]);
  assert.equal(g2.ok, true, JSON.stringify(g2));
  git(root, "add", "-A");
  git(root, "commit", "-m", "base goals and merge boundary");

  git(root, "checkout", "--quiet", "-b", "side");
  const startedB = gdd(root, ["session", "start", "--goal", g2.goal_id, "--approved-by", "Rodney", "--now", T1], T1);
  assert.equal(startedB.ok, true, JSON.stringify(startedB));
  const sideId = startedB.event.id;
  assert.match(sideId, /^EVT-h[0-9a-f]{16}$/);
  git(root, "add", "-A");
  git(root, "commit", "-m", "side session start");

  git(root, "checkout", "--quiet", "main");
  const checkpointMain = gdd(root, ["checkpoint", "configure", "--interval-seconds", "1800", "--approved-by", "Rodney", "--now", T2], T2);
  assert.equal(checkpointMain.ok, true, JSON.stringify(checkpointMain));
  const mainId = checkpointMain.event.id;
  assert.match(mainId, /^EVT-h[0-9a-f]{16}$/);
  git(root, "add", "-A");
  git(root, "commit", "-m", "main checkpoint config");

  git(root, "merge", "--no-edit", "side");
  const journalText = readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8");
  assert.doesNotMatch(journalText, /^(?:<{7}|={7}|>{7})/m);
  const ids = journalText.trim().split("\n").map((line) => JSON.parse(line).id);
  assert.deepEqual(ids, [mainId, sideId]);

  const checked = validate(root);
  assert.equal(checked.body.sessions.passed, true, JSON.stringify(checked.body.sessions));

  const resumed = gdd(root, ["session", "resume", "--session", startedB.session.session_id, "--approved-by", "Rodney", "--now", T3], T3);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.match(resumed.event.id, /^EVT-h[0-9a-f]{16}$/);
  const afterIds = readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).id);
  assert.deepEqual(afterIds.slice(0, 2), [mainId, sideId]);
});

// verifies: B-fc03ce58
test("contiguous legacy EVT-[0-9]{6} prefixes followed by unique EVT-h IDs validate and never renumber prior events", () => {
  const root = fixtureDir("gdd-session-legacy-prefix-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, ["init"]).ok, true);
  const goal = gdd(root, ["goal", "start", "--title", "Legacy Goal", "--outcome", "Prefix compat", "--success", "Prefix stays intact", "--legacy-source", "test", "--approved-by", "Test Approver"]).goal_id;
  const started = gdd(root, ["session", "start", "--goal", goal, "--approved-by", "Rodney", "--now", T0], T0);
  assert.equal(started.ok, true, JSON.stringify(started));
  const journalPath = join(root, ".gdd/sessions/events.jsonl");
  const events = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
  events[0].id = "EVT-000001";
  writeFileSync(journalPath, `${JSON.stringify(events[0])}\n`);

  const statusBefore = gdd(root, ["session", "status", "--session", started.session.session_id, "--now", T1], T1);
  assert.equal(statusBefore.timing, "known", JSON.stringify(statusBefore));
  const beforeCheck = validate(root);
  assert.equal(beforeCheck.body.sessions.passed, true, JSON.stringify(beforeCheck.body.sessions));

  const resumed = gdd(root, ["session", "resume", "--session", started.session.session_id, "--approved-by", "Rodney", "--now", T1], T1);
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.match(resumed.event.id, /^EVT-h[0-9a-f]{16}$/);
  const updated = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(updated[0].id, "EVT-000001");
  assert.equal(updated[1].id, resumed.event.id);
  const afterCheck = validate(root);
  assert.equal(afterCheck.body.sessions.passed, true, JSON.stringify(afterCheck.body.sessions));
});

// verifies: B-fc03ce58
test("Rule 17 closed ID form validation refuses malformed, duplicate, out-of-prefix, and legacy-after-hash IDs in sessions and validate", () => {
  const root = fixtureDir("gdd-session-invalid-ids-");
  const goal = gdd(root, ["goal", "start", "--title", "Validation Goal", "--outcome", "Reject bad IDs", "--success", "Bad IDs fail", "--legacy-source", "test", "--approved-by", "Test Approver"]).goal_id;
  const started = gdd(root, ["session", "start", "--goal", goal, "--approved-by", "Rodney", "--now", T0], T0);
  assert.equal(started.ok, true, JSON.stringify(started));
  const journalPath = join(root, ".gdd/sessions/events.jsonl");
  const baseEvent = JSON.parse(readFileSync(journalPath, "utf8").trim().split("\n")[0]);
  const { id: _discard, ...body1 } = baseEvent;
  const secondRecord = { ...baseEvent.payload.record, recorded_at: T1 };
  const body2 = { ...body1, timestamp: T1, operation_id: "op-second", payload: { intent: "second", result: {}, record: secondRecord } };
  const secondEvent = { ...body2, id: sessionEventId(body2, [baseEvent.id]) };

  const invalidHistories = [
    ["unrecognized_form", [{ ...baseEvent, id: "EVT-unknown-form" }]],
    ["short_hash", [{ ...baseEvent, id: "EVT-h1234" }]],
    ["duplicate_hash", [baseEvent, { ...secondEvent, id: baseEvent.id }]],
    ["non_contiguous_legacy_prefix", [{ ...baseEvent, id: "EVT-000001" }, { ...secondEvent, id: "EVT-000003" }]],
    ["legacy_after_hash", [baseEvent, { ...secondEvent, id: "EVT-000002" }]],
  ];

  for (const [label, list] of invalidHistories) {
    writeFileSync(journalPath, `${list.map((item) => JSON.stringify(item)).join("\n")}\n`);
    const mutated = gdd(root, ["session", "resume", "--session", started.session.session_id, "--approved-by", "Rodney", "--now", T2], T2);
    assert.equal(mutated.ok, false, `${label}: session resume must refuse`);
    assert.equal(mutated.code, "invalid_value", `${label}: ${JSON.stringify(mutated)}`);
    const status = gdd(root, ["session", "status", "--session", started.session.session_id, "--now", T2], T2);
    assert.equal(status.timing, "unknown", `${label}: session status degrades safely`);
    const checked = validate(root);
    assert.equal(checked.status, 1, `${label}: validate.mjs must exit 1`);
    assert.equal(checked.body.sessions.passed, false, `${label}: sessions.passed must be false`);
  }
});

function setupUnionSessionBranches(prefix, onBranches) {
  const root = fixtureDir(prefix);
  git(root, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(root, ".gitattributes"), ".gdd/sessions/events.jsonl merge=union\n");
  assert.equal(gdd(root, ["init"]).ok, true);
  const g0Res = gdd(root, ["goal", "start", "--title", "Base Goal", "--outcome", "Base outcome", "--success", "Base works", "--legacy-source", "union-reconcile", "--approved-by", "Test Approver"]);
  assert.equal(g0Res.ok, true, JSON.stringify(g0Res));
  const g0 = g0Res.goal_id;
  const started = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Human"], T0);
  assert.equal(started.ok, true, JSON.stringify(started));
  const sid = started.session.session_id;
  git(root, "add", "-A");
  git(root, "commit", "-m", "base session");
  onBranches({ root, g0, sid });
  let mergeFailed = false;
  try {
    git(root, "merge", "--no-commit", "side");
  } catch {
    mergeFailed = true;
  }
  assert.equal(mergeFailed, true, "session.json conflict should halt merge for reconciliation");
  const unmerged = git(root, "ls-files", "--unmerged", "--", ".gdd/sessions/events.jsonl");
  assert.equal(unmerged, "", "merge=union should resolve events.jsonl cleanly without unmerged markers");
  git(root, "checkout", "HEAD", "--", `.gdd/sessions/${sid}/session.json`);
  return { root, g0, sid };
}

// verifies: B-fc03ce58, B-700d3fde
test("merge=union same-session merges reconcile HEAD and MERGE_HEAD, keep replayed_events, retain goals, and preserve known timing", () => {
  for (const [label, sideAt, mainAt] of [
    ["interleaved", T1, T2],
    ["monotonic", T3, T1],
  ]) {
    let gSide;
    let gMain;
    const { root, g0, sid } = setupUnionSessionBranches(`gdd-union-${label}-`, ({ root: dir }) => {
      git(dir, "checkout", "--quiet", "-b", "side");
      const sideRes = gdd(dir, ["goal", "start", "--title", "Side Goal", "--outcome", "Side outcome", "--success", "Side works", "--legacy-source", label, "--approved-by", "Test Approver"], sideAt);
      assert.equal(sideRes.ok, true, JSON.stringify(sideRes));
      gSide = sideRes.goal_id;
      git(dir, "add", "-A");
      git(dir, "commit", "-m", "side goal");
      git(dir, "checkout", "--quiet", "main");
      const mainRes = gdd(dir, ["goal", "start", "--title", "Main Goal", "--outcome", "Main outcome", "--success", "Main works", "--legacy-source", label, "--approved-by", "Test Approver"], mainAt);
      assert.equal(mainRes.ok, true, JSON.stringify(mainRes));
      gMain = mainRes.goal_id;
      git(dir, "add", "-A");
      git(dir, "commit", "-m", "main goal");
    });

    const reconciled = gdd(root, ["session", "reconcile", "--select", sid, "--from", "HEAD", "--from", "MERGE_HEAD"], "2026-11-01T10:20:00Z");
    assert.equal(reconciled.ok, true, `${label}: ${JSON.stringify(reconciled)}`);
    assert.ok(reconciled.reconciliation.replayed_events.length >= 1, `${label}: expected non-empty replayed_events`);
    assert.equal(reconciled.reconciliation.approved_by, null);
    const snapshot = JSON.parse(readFileSync(join(root, `.gdd/sessions/${sid}/session.json`), "utf8"));
    for (const expectedGoal of [g0, gMain, gSide]) {
      assert.ok(snapshot.goal_ids.includes(expectedGoal), `${label}: snapshot missing ${expectedGoal}`);
    }
    const status = gdd(root, ["session", "status", "--session", sid], "2026-11-01T10:20:00Z");
    assert.equal(status.timing, "known", `${label}: ${JSON.stringify(status)}`);
    const checked = validate(root);
    assert.equal(checked.body.sessions.passed, true, `${label}: ${JSON.stringify(checked.body.sessions)}`);
  }
});

// verifies: B-fc03ce58, B-700d3fde
test("merge=union still enforces session_history_forked on divergent authorizations and dead active_action guards", () => {
  const { root: forkedRoot, sid: forkedSid } = setupUnionSessionBranches("gdd-union-fork-", ({ root, sid }) => {
    git(root, "checkout", "--quiet", "-b", "side");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "7200", "--approved-by", "Side human"], T2).ok, true);
    git(root, "add", "-A");
    git(root, "commit", "-m", "side resume");
    git(root, "checkout", "--quiet", "main");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "1800", "--approved-by", "Main human"], T1).ok, true);
    git(root, "add", "-A");
    git(root, "commit", "-m", "main resume");
  });
  const forked = gdd(forkedRoot, ["session", "reconcile", "--select", forkedSid, "--from", "HEAD", "--from", "MERGE_HEAD"], "2026-11-01T10:20:00Z");
  assert.equal(forked.ok, false, JSON.stringify(forked));
  assert.equal(forked.code, "session_history_forked", JSON.stringify(forked));
  assert.equal(existsSync(join(forkedRoot, ".gdd/sessions/reconciled")), false);

  const { root: deadRoot, sid: deadSid } = setupUnionSessionBranches("gdd-union-dead-", ({ root, g0, sid }) => {
    git(root, "checkout", "--quiet", "-b", "side");
    const dead = spawnSync(process.execPath, ["-e", ""]);
    const snapPath = join(root, `.gdd/sessions/${sid}/session.json`);
    const record = JSON.parse(readFileSync(snapPath, "utf8"));
    record.recorded_at = T2;
    record.active_action = { id: "ACTION-dead", goal_id: g0, started_at: T2, owner_pid: dead.pid, command: "run", role: "coder", subject: g0, delegated: false };
    writeFileSync(snapPath, `${JSON.stringify(record, null, 2)}\n`);
    const journalPath = join(root, ".gdd/sessions/events.jsonl");
    const events = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
    const body = {
      schema_version: "1.0",
      type: "session.updated",
      timestamp: record.recorded_at,
      actor: "controller",
      operation_id: "op-dead-side-action",
      session_id: sid,
      payload: { intent: "dead side action", result: { active_action: record.active_action }, record },
    };
    events.push({ ...body, id: sessionEventId(body, events.map((e) => e.id)) });
    writeFileSync(journalPath, `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
    git(root, "add", "-A");
    git(root, "commit", "-m", "side dead action");
    git(root, "checkout", "--quiet", "main");
    const mainRes = gdd(root, ["goal", "start", "--title", "Main Goal", "--outcome", "Main outcome", "--success", "Main works", "--legacy-source", "dead-action", "--approved-by", "Test Approver"], T1);
    assert.equal(mainRes.ok, true, JSON.stringify(mainRes));
    git(root, "add", "-A");
    git(root, "commit", "-m", "main goal");
  });
  const deadRes = gdd(deadRoot, ["session", "reconcile", "--select", deadSid, "--from", "HEAD", "--from", "MERGE_HEAD"], "2026-11-01T10:20:00Z");
  assert.equal(deadRes.ok, false, JSON.stringify(deadRes));
  assert.equal(deadRes.code, "session_history_forked", JSON.stringify(deadRes));
  assert.equal(existsSync(join(deadRoot, ".gdd/sessions/reconciled")), false);
});

function setupLegacyUnionMerge(prefix, rewriteBranches) {
  const root = fixtureDir(prefix);
  git(root, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(root, ".gitattributes"), ".gdd/sessions/events.jsonl merge=union\n");
  assert.equal(gdd(root, ["init"]).ok, true);
  const g0Res = gdd(root, ["goal", "start", "--title", "Base Goal", "--outcome", "Base outcome", "--success", "Base works", "--legacy-source", `${prefix}base`, "--approved-by", "Test Approver"]);
  assert.equal(g0Res.ok, true, JSON.stringify(g0Res));
  const g0 = g0Res.goal_id;
  const started = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Human"], T0);
  assert.equal(started.ok, true, JSON.stringify(started));
  const sid = started.session.session_id;
  const journalPath = join(root, ".gdd/sessions/events.jsonl");
  const baseEv = JSON.parse(readFileSync(journalPath, "utf8").trim());
  baseEv.id = "EVT-000001";
  writeFileSync(journalPath, `${JSON.stringify(baseEv)}\n`);
  git(root, "add", "-A");
  git(root, "commit", "-m", "base legacy");
  const extra = rewriteBranches({ root, g0, sid, journalPath });
  let mergeFailed = false;
  try {
    git(root, "merge", "--no-commit", "side");
  } catch {
    mergeFailed = true;
  }
  assert.equal(mergeFailed, true, "session.json conflict should halt merge for reconciliation");
  assert.equal(git(root, "ls-files", "--unmerged", "--", ".gdd/sessions/events.jsonl"), "");
  git(root, "checkout", "HEAD", "--", `.gdd/sessions/${sid}/session.json`);
  return { root, g0, sid, journalPath, ...extra };
}

// verifies: B-fc03ce58, B-700d3fde
test("merge=union reconciles legacy-plus-EVT-h and duplicate legacy ID merges while refusing genuinely corrupt working journals", () => {
  const mixed = setupLegacyUnionMerge("gdd-union-mixed-", ({ root, journalPath }) => {
    git(root, "checkout", "--quiet", "-b", "side");
    const sideRes = gdd(root, ["goal", "start", "--title", "Side Legacy", "--outcome", "Side outcome", "--success", "Side works", "--legacy-source", "f3-mixed-side", "--approved-by", "Test Approver"], T1);
    assert.equal(sideRes.ok, true, JSON.stringify(sideRes));
    const sideEvents = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
    sideEvents[1].id = "EVT-000002";
    writeFileSync(journalPath, `${sideEvents.map((e) => JSON.stringify(e)).join("\n")}\n`);
    git(root, "add", "-A");
    git(root, "commit", "-m", "legacy side EVT-000002");
    git(root, "checkout", "--quiet", "main");
    const mainRes = gdd(root, ["goal", "start", "--title", "Main Upgraded", "--outcome", "Main outcome", "--success", "Main works", "--legacy-source", "f3-mixed-main", "--approved-by", "Test Approver"], T2);
    assert.equal(mainRes.ok, true, JSON.stringify(mainRes));
    git(root, "add", "-A");
    git(root, "commit", "-m", "upgraded main EVT-h");
    return { gSide: sideRes.goal_id, gMain: mainRes.goal_id };
  });
  const mixedRec = gdd(mixed.root, ["session", "reconcile", "--select", mixed.sid, "--from", "HEAD", "--from", "MERGE_HEAD"], "2026-11-01T10:20:00Z");
  assert.equal(mixedRec.ok, true, JSON.stringify(mixedRec));
  assert.match(mixedRec.reconciliation.conflicted_working_journal, /^[a-f0-9]{64}$/);
  assert.equal(mixedRec.reconciliation.replayed_events.length, 1);
  assert.match(mixedRec.reconciliation.replayed_events[0].id, /^EVT-h[0-9a-f]{16}$/);
  const mixedSnap = JSON.parse(readFileSync(join(mixed.root, `.gdd/sessions/${mixed.sid}/session.json`), "utf8"));
  for (const goalId of [mixed.g0, mixed.gMain, mixed.gSide]) assert.ok(mixedSnap.goal_ids.includes(goalId), goalId);
  assert.equal(gdd(mixed.root, ["session", "status", "--session", mixed.sid], "2026-11-01T10:20:00Z").timing, "known");
  assert.equal(validate(mixed.root).body.sessions.passed, true);

  const dup = setupLegacyUnionMerge("gdd-union-dup-", ({ root, journalPath }) => {
    git(root, "checkout", "--quiet", "-b", "side");
    const sideRes = gdd(root, ["goal", "start", "--title", "Side Legacy", "--outcome", "Side outcome", "--success", "Side works", "--legacy-source", "f3-dup-side", "--approved-by", "Test Approver"], T1);
    assert.equal(sideRes.ok, true, JSON.stringify(sideRes));
    const sideEvents = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
    sideEvents[1].id = "EVT-000002";
    writeFileSync(journalPath, `${sideEvents.map((e) => JSON.stringify(e)).join("\n")}\n`);
    git(root, "add", "-A");
    git(root, "commit", "-m", "legacy side EVT-000002");
    git(root, "checkout", "--quiet", "main");
    const mainRes = gdd(root, ["goal", "start", "--title", "Main Legacy", "--outcome", "Main outcome", "--success", "Main works", "--legacy-source", "f3-dup-main", "--approved-by", "Test Approver"], T2);
    assert.equal(mainRes.ok, true, JSON.stringify(mainRes));
    const mainEvents = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
    mainEvents[1].id = "EVT-000002";
    writeFileSync(journalPath, `${mainEvents.map((e) => JSON.stringify(e)).join("\n")}\n`);
    git(root, "add", "-A");
    git(root, "commit", "-m", "legacy main EVT-000002");
    return { gSide: sideRes.goal_id, gMain: mainRes.goal_id };
  });
  const dupRec = gdd(dup.root, ["session", "reconcile", "--select", dup.sid, "--from", "HEAD", "--from", "MERGE_HEAD"], "2026-11-01T10:20:00Z");
  assert.equal(dupRec.ok, true, JSON.stringify(dupRec));
  assert.equal(dupRec.reconciliation.replayed_events.length, 1);
  assert.match(dupRec.reconciliation.replayed_events[0].id, /^EVT-h[0-9a-f]{16}$/);
  const dupEvents = readFileSync(dup.journalPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(dupEvents.slice(0, 2).map((e) => e.id), ["EVT-000001", "EVT-000002"]);
  const dupSnap = JSON.parse(readFileSync(join(dup.root, `.gdd/sessions/${dup.sid}/session.json`), "utf8"));
  for (const goalId of [dup.g0, dup.gMain, dup.gSide]) assert.ok(dupSnap.goal_ids.includes(goalId), goalId);
  assert.equal(validate(dup.root).body.sessions.passed, true);

  const corrupt = setupLegacyUnionMerge("gdd-union-corrupt-", ({ root, journalPath }) => {
    git(root, "checkout", "--quiet", "-b", "side");
    assert.equal(gdd(root, ["goal", "start", "--title", "Side Legacy", "--outcome", "Side outcome", "--success", "Side works", "--legacy-source", "f3-corrupt-side", "--approved-by", "Test Approver"], T1).ok, true);
    const sideEvents = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
    sideEvents[1].id = "EVT-000002";
    writeFileSync(journalPath, `${sideEvents.map((e) => JSON.stringify(e)).join("\n")}\n`);
    git(root, "add", "-A");
    git(root, "commit", "-m", "legacy side EVT-000002");
    git(root, "checkout", "--quiet", "main");
    assert.equal(gdd(root, ["goal", "start", "--title", "Main Upgraded", "--outcome", "Main outcome", "--success", "Main works", "--legacy-source", "f3-corrupt-main", "--approved-by", "Test Approver"], T2).ok, true);
    git(root, "add", "-A");
    git(root, "commit", "-m", "upgraded main EVT-h");
    return {};
  });
  writeFileSync(corrupt.journalPath, `${readFileSync(corrupt.journalPath, "utf8")}{not-valid-json}\n`);
  const refused = gdd(corrupt.root, ["session", "reconcile", "--select", corrupt.sid, "--from", "HEAD", "--from", "MERGE_HEAD"], "2026-11-01T10:20:00Z");
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "session_journal_malformed", JSON.stringify(refused));
  assert.equal(existsSync(join(corrupt.root, ".gdd/sessions/reconciled")), false);
});

// verifies: B-1ede1e12
test("listGoals skips leftover goal.md-only and empty GOAL-* dirs plus non-GOAL entries while keeping valid goals across branch switches", () => {
  const root = fixtureDir("gdd-stale-goal-dirs-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, ["init"]).ok, true);
  installMergeBoundary(root);
  const mainGoal = gdd(root, [
    "goal", "start", "--title", "Main Valid Goal",
    "--outcome", "Valid goals keep loading",
    "--success", "Valid goal loads cleanly",
    "--legacy-source", "main-valid", "--approved-by", "Test Approver",
  ]).goal_id;
  assert.ok(mainGoal);
  writeFileSync(join(root, ".gdd/context.json"), `${JSON.stringify({ active_goal: mainGoal })}\n`);
  git(root, "add", "-A");
  git(root, "commit", "-m", "main baseline with valid goal");

  // Switching to a goal branch and back leaves gitignored goal.md behind without goal.json.
  git(root, "checkout", "--quiet", "-b", "goal/side");
  const sideGoal = gdd(root, [
    "goal", "start", "--title", "Side Branch Goal",
    "--outcome", "Branch projection stays local",
    "--success", "Side projection ignored after checkout",
    "--legacy-source", "side-stale", "--approved-by", "Test Approver",
  ], T1).goal_id;
  assert.equal(existsSync(join(root, `.gdd/goals/${sideGoal}/goal.md`)), true);
  git(root, "add", "-A");
  git(root, "commit", "-m", "side goal");

  git(root, "checkout", "--quiet", "main");
  assert.equal(existsSync(join(root, `.gdd/goals/${sideGoal}/goal.md`)), true);
  assert.equal(existsSync(join(root, `.gdd/goals/${sideGoal}/goal.json`)), false);

  // Additional non-goal and empty/goal.md-only entries under .gdd/goals.
  mkdirSync(join(root, ".gdd/goals/GOAL-2026-11-empty-stale"), { recursive: true });
  mkdirSync(join(root, ".gdd/goals/GOAL-2026-11-doc-only"), { recursive: true });
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-11-doc-only/goal.md"), "# Stale projection\n");
  mkdirSync(join(root, ".gdd/goals/notes"), { recursive: true });
  writeFileSync(join(root, ".gdd/goals/GOAL-2026-11-not-a-dir"), "plain file\n");

  assert.deepEqual(listGoals(root), [mainGoal]);

  const ciValidate = spawnSync(process.execPath, [validator, "--process-root", processRoot, "--workspace", root, "--ci", "--all", "--allow-empty"], { encoding: "utf8" });
  assert.equal(ciValidate.status, 0, `${ciValidate.stderr}\n${ciValidate.stdout}`);
  assert.equal(JSON.parse(ciValidate.stdout).passed, true);

  for (const args of [["status", "--goal", mainGoal], ["next", "--goal", mainGoal], ["goal", "switch", "--goal", mainGoal], ["status"], ["next"], ["goals"], ["audit", "--outcomes"], ["audit", "--behavior-evidence"], ["bugs"], ["dashboard"], ["render"]]) {
    const out = gdd(root, args, T2);
    assert.equal(out.ok, true, `${args.join(" ")}: ${JSON.stringify(out)}`);
  }
  const audited = gdd(root, ["audit", "--all"], T2);
  assert.deepEqual(audited.goals.map((row) => row.goal_id), [mainGoal]);
  assert.deepEqual(gdd(root, ["goals"], T2).goals.map((row) => row.id), [mainGoal]);
  assert.equal(existsSync(join(root, `.gdd/goals/${sideGoal}/goal.json`)), false);
});

// verifies: B-1ede1e12
test("listGoals and downstream readers refuse malformed or unreadable goal.json, broken canonical state, and unreadable .gdd/goals", (t) => {
  const root = fixtureDir("gdd-stale-goal-errors-");
  assert.equal(gdd(root, ["init"]).ok, true);
  const validGoal = gdd(root, [
    "goal", "start", "--title", "Valid Goal",
    "--outcome", "Valid goal works",
    "--success", "Valid goal validates",
    "--legacy-source", "valid-base", "--approved-by", "Test Approver",
  ]).goal_id;
  const brokenGoal = gdd(root, [
    "goal", "start", "--title", "Malformed Goal",
    "--outcome", "Broken goal refuses",
    "--success", "Malformed goal refuses",
    "--legacy-source", "broken-base", "--approved-by", "Test Approver",
  ], T1).goal_id;
  const brokenJsonPath = join(root, `.gdd/goals/${brokenGoal}/goal.json`);
  const validGoalBytes = readFileSync(brokenJsonPath, "utf8");

  // 1. Malformed existing goal.json is not skipped and refuses unreadable_state.
  writeFileSync(brokenJsonPath, "{not valid json\n");
  assert.deepEqual(listGoals(root), [brokenGoal, validGoal].sort());
  const malformedGoals = gdd(root, ["goals"]);
  assert.equal(malformedGoals.ok, false);
  assert.equal(malformedGoals.code, "unreadable_state");
  const malformedValidate = spawnSync(process.execPath, [validator, "--process-root", processRoot, "--workspace", root, "--ci", "--all", "--allow-empty"], { encoding: "utf8" });
  assert.equal(malformedValidate.status, 2);

  // 2. Conflicted existing goal.json refuses state_file_conflicted.
  writeFileSync(brokenJsonPath, "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> side\n");
  assert.deepEqual(listGoals(root), [brokenGoal, validGoal].sort());
  const conflictedGoals = gdd(root, ["goals"]);
  assert.equal(conflictedGoals.ok, false);
  assert.equal(conflictedGoals.code, "state_file_conflicted");

  // 3. Dangling symlink goal.json is not skipped as ENOENT and refuses unreadable_state.
  rmSync(brokenJsonPath);
  symlinkSync(join(root, "does-not-exist.json"), brokenJsonPath, process.platform === "win32" ? "junction" : undefined);
  assert.deepEqual(listGoals(root), [brokenGoal, validGoal].sort());
  const symlinkGoals = gdd(root, ["goals"]);
  assert.equal(symlinkGoals.ok, false);
  assert.equal(symlinkGoals.code, "unreadable_state");

  // 4. Missing goal.json with canonical graph.json/events.jsonl still surfaces instead of silently hiding corruption.
  rmSync(brokenJsonPath);
  assert.deepEqual(listGoals(root), [brokenGoal, validGoal].sort());

  // Restore brokenGoal so permission tests below isolate their own failure mode.
  writeFileSync(brokenJsonPath, validGoalBytes);

  if (process.getuid?.() === 0) { t.skip("root ignores directory and file permissions"); return; }

  // 5. Unreadable existing goal.json (chmod 000) is not skipped and refuses unreadable_state.
  if (process.platform === "win32") {
    const filePreload = join(root, "eacces-file.mjs");
    writeFileSync(filePreload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const t=${JSON.stringify(brokenJsonPath)};const r=fs.readFileSync;fs.readFileSync=function(p,...a){if(String(p)===t)throw Object.assign(new Error('EACCES: permission denied'),{code:'EACCES'});return r.call(this,p,...a);};syncBuiltinESMExports();`);
    assert.deepEqual(listGoals(root), [brokenGoal, validGoal].sort());
    const unreadableFile = gdd(root, ["goals"], T0, { NODE_OPTIONS: `--import=${pathToFileURL(filePreload).href}` });
    assert.equal(unreadableFile.ok, false);
    assert.equal(unreadableFile.code, "unreadable_state");
    rmSync(filePreload, { force: true });
  } else {
    chmodSync(brokenJsonPath, 0o000);
    try {
      assert.deepEqual(listGoals(root), [brokenGoal, validGoal].sort());
      const unreadableFile = gdd(root, ["goals"]);
      assert.equal(unreadableFile.ok, false);
      assert.equal(unreadableFile.code, "unreadable_state");
    } finally {
      chmodSync(brokenJsonPath, 0o644);
    }
  }

  // 6. Unreadable or non-searchable GOAL-* subdirectory throws instead of skipping.
  const brokenDir = join(root, `.gdd/goals/${brokenGoal}`);
  if (process.platform === "win32") {
    const origLstat = fs.lstatSync;
    const origReaddir = fs.readdirSync;
    const targetFile = join(brokenDir, "goal.json");
    fs.lstatSync = function(p, ...a) {
      if (String(p) === targetFile) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return origLstat.call(this, p, ...a);
    };
    fs.readdirSync = function(p, ...a) {
      if (String(p) === brokenDir) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return origReaddir.call(this, p, ...a);
    };
    syncBuiltinESMExports();
    try { assert.throws(() => listGoals(root), { code: "EACCES" }); }
    finally { fs.lstatSync = origLstat; fs.readdirSync = origReaddir; syncBuiltinESMExports(); }
  } else {
    for (const mode of [0o000, 0o600]) {
      chmodSync(brokenDir, mode);
      try {
        assert.throws(() => listGoals(root), { code: "EACCES" });
      } finally {
        chmodSync(brokenDir, 0o755);
      }
    }
  }

  // 7. Unreadable or non-searchable .gdd/goals root throws EACCES, and validate exits 2.
  const goalsRoot = join(root, ".gdd/goals");
  if (process.platform === "win32") {
    const rootPreload = join(root, "eacces-goals.mjs");
    writeFileSync(rootPreload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const t=${JSON.stringify(goalsRoot)};const d=fs.readdirSync;fs.readdirSync=function(p,...a){if(String(p)===t)throw Object.assign(new Error('EACCES: permission denied'),{code:'EACCES'});return d.call(this,p,...a);};syncBuiltinESMExports();`);
    const origReaddir = fs.readdirSync;
    fs.readdirSync = function(p, ...a) {
      if (String(p) === goalsRoot) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return origReaddir.call(this, p, ...a);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => listGoals(root), { code: "EACCES" });
      const res = spawnSync(process.execPath, [validator, "--process-root", processRoot, "--workspace", root, "--ci", "--all", "--allow-empty"], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(rootPreload).href}` } });
      assert.equal(res.status, 2);
    } finally {
      fs.readdirSync = origReaddir; syncBuiltinESMExports();
      rmSync(rootPreload, { force: true });
    }
  } else {
    for (const mode of [0o000, 0o600]) {
      chmodSync(goalsRoot, mode);
      try {
        assert.throws(() => listGoals(root), { code: "EACCES" });
        const res = spawnSync(process.execPath, [validator, "--process-root", processRoot, "--workspace", root, "--ci", "--all", "--allow-empty"], { encoding: "utf8" });
        assert.equal(res.status, 2);
      } finally {
        chmodSync(goalsRoot, 0o755);
      }
    }
  }

  // 8. Non-directory or dangling-symlink .gdd/goals throws instead of returning [].
  rmSync(goalsRoot, { recursive: true, force: true });
  writeFileSync(goalsRoot, "not a directory\n");
  assert.throws(() => listGoals(root), { code: "ENOTDIR" });
  rmSync(goalsRoot, { force: true });
  symlinkSync(join(root, "missing-goals"), goalsRoot, process.platform === "win32" ? "junction" : undefined);
  assert.throws(() => listGoals(root), { code: "ENOENT" });
});

// verifies: B-c8a1f609, B-fc03ce58
test("installMergeBoundary untracks and ignores SESSION-*/session.json and .sessions.lock while keeping reconciled/ tracked and reads in-memory", () => {
  const root = fixtureDir("gdd-disposable-session-proj-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, ["init"]).ok, true);
  const goal = gdd(root, ["goal", "start", "--title", "Session Proj", "--outcome", "Disposable session cache", "--success", "Clean reads", "--legacy-source", "test", "--approved-by", "Test Approver"]).goal_id;
  const started = gdd(root, ["session", "start", "--goal", goal, "--interval-seconds", "3600", "--approved-by", "Rodney Willis"], T0);
  assert.equal(started.ok, true, JSON.stringify(started));
  const sid = started.session.session_id;
  const snapRel = `.gdd/sessions/${sid}/session.json`;
  const lockRel = ".gdd/.sessions.lock";
  const reconciledRel = ".gdd/sessions/reconciled/RECON-0123456789abcdef01234567/manifest.json";
  mkdirSync(join(root, ".gdd/sessions/reconciled/RECON-0123456789abcdef01234567"), { recursive: true });
  writeFileSync(join(root, reconciledRel), "{}\n");
  writeFileSync(join(root, lockRel), "999999\n");
  git(root, "add", "-f", snapRel, lockRel, reconciledRel, ".gdd/sessions/events.jsonl");
  git(root, "commit", "-m", "track session snapshot and lock before install");

  const snapBytes = readFileSync(join(root, snapRel), "utf8");
  const first = installMergeBoundary(root);
  assert.ok(first.untracked.includes(snapRel), JSON.stringify(first));
  assert.ok(first.untracked.includes(lockRel), JSON.stringify(first));
  assert.equal(first.untracked.includes(reconciledRel), false);
  assert.equal(readFileSync(join(root, snapRel), "utf8"), snapBytes);
  git(root, "check-ignore", "-q", "--", snapRel);
  git(root, "check-ignore", "-q", "--", lockRel);
  assert.equal(git(root, "ls-files", "--", reconciledRel), reconciledRel);
  assert.equal(git(root, "ls-files", "--", ".gdd/sessions/events.jsonl"), ".gdd/sessions/events.jsonl");
  assert.equal(git(root, "ls-files", "--", snapRel, lockRel), "");

  rmSync(join(root, lockRel), { force: true });
  git(root, "add", "-A");
  git(root, "commit", "-m", "clean disposable baseline");

  // Simulate fresh checkout with zero local SESSION-* directories.
  rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
  for (const args of [
    ["session", "status", "--session", sid],
    ["status", "--goal", goal],
    ["next", "--goal", goal],
    ["handoff", "--goal", goal, "--json"],
    ["session", "resume", "--session", sid, "--approved-by", "Rodney Willis", "--dry-run"],
  ]) {
    const out = gdd(root, args, T1);
    assert.equal(out.ok, true, `${args.join(" ")}: ${JSON.stringify(out)}`);
    assert.equal(existsSync(join(root, snapRel)), false, `${args.join(" ")} must not write session.json`);
    assert.equal(existsSync(join(root, lockRel)), false, `${args.join(" ")} must not create .sessions.lock`);
  }
  const st = gdd(root, ["session", "status", "--session", sid], T1);
  assert.equal(st.timing, "known", JSON.stringify(st));
  assert.equal(st.elapsed_working_ms, 300_000);
  assert.equal(st.remaining_ms, 3_300_000);

  // Mutating command refreshes local session.json without polluting git status.
  const goal2 = gdd(root, ["goal", "start", "--title", "Second Goal", "--outcome", "Enrolled", "--success", "Enrolled", "--legacy-source", "test2", "--approved-by", "Test Approver"], T2).goal_id;
  assert.ok(goal2);
  assert.equal(existsSync(join(root, snapRel)), true);
  const refreshed = JSON.parse(readFileSync(join(root, snapRel), "utf8"));
  assert.deepEqual(refreshed.goal_ids, [goal, goal2]);
  assert.equal(git(root, "status", "--short").split("\n").some((l) => l.includes("session.json")), false);
});

// verifies: B-fc03ce58, B-da39e2e2
test("merge=union converges same-stretch branches without session.json conflicts, preserving interval, start, open action, and checkpoint_wait", () => {
  for (const [label, sideAt, mainAt] of [
    ["interleaved", T1, T2],
    ["monotonic", T3, T1],
  ]) {
    const root = fixtureDir(`gdd-union-disposable-${label}-`);
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"]).ok, true);
    installMergeBoundary(root);
    const g0Res = gdd(root, ["goal", "start", "--title", "Base Goal", "--outcome", "Base outcome", "--success", "Base passes", "--legacy-source", `${label}-0`, "--approved-by", "Test Approver"], T0);
    assert.equal(g0Res.ok, true, JSON.stringify(g0Res));
    const g0 = g0Res.goal_id;
    const started = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Rodney Willis"], T0);
    assert.equal(started.ok, true, JSON.stringify(started));
    const sid = started.session.session_id;
    git(root, "add", "-A");
    git(root, "commit", "-m", "base");

    git(root, "checkout", "--quiet", "-b", "side");
    const gSideRes = gdd(root, ["goal", "start", "--title", "Side Goal", "--outcome", "Side outcome", "--success", "Side passes", "--legacy-source", `${label}-s`, "--approved-by", "Test Approver"], sideAt);
    assert.equal(gSideRes.ok, true, JSON.stringify(gSideRes));
    const gSide = gSideRes.goal_id;
    git(root, "add", "-A");
    git(root, "commit", "-m", "side");

    git(root, "checkout", "--quiet", "main");
    const gMainRes = gdd(root, ["goal", "start", "--title", "Main Goal", "--outcome", "Main outcome", "--success", "Main passes", "--legacy-source", `${label}-m`, "--approved-by", "Test Approver"], mainAt);
    assert.equal(gMainRes.ok, true, JSON.stringify(gMainRes));
    const gMain = gMainRes.goal_id;
    git(root, "add", "-A");
    git(root, "commit", "-m", "main");

    // Clean git merge with zero session.json conflicts!
    git(root, "merge", "--no-edit", "side");
    rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
    const later = "2026-11-01T10:20:00.000Z";
    const status = gdd(root, ["session", "status", "--session", sid], later);
    assert.equal(status.ok, true, `${label}: ${JSON.stringify(status)}`);
    assert.equal(status.timing, "known", `${label}: ${JSON.stringify(status)}`);
    assert.equal(status.interval_ms, 3_600_000);
    assert.equal(status.started_at, "2026-11-01T10:00:00.000Z");
    assert.equal(status.remaining_ms, 3_600_000 - (Date.parse(later) - Date.parse(T0)));
    for (const gid of [g0, gMain, gSide]) assert.ok(status.goal_ids.includes(gid), `${label}: missing ${gid}`);
    assert.equal(existsSync(join(root, ".gdd/sessions", sid, "session.json")), false);
  }

  // Open active_action on main + chronologically later goal enrollment on side -> preserves active_action & unioned goals.
  const rootOpen = fixtureDir("gdd-union-open-action-");
  git(rootOpen, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(rootOpen, ["init"]).ok, true);
  installMergeBoundary(rootOpen);
  const gBaseRes = gdd(rootOpen, ["goal", "start", "--title", "Base Open", "--outcome", "Base outcome", "--success", "Base passes", "--legacy-source", "open-0", "--approved-by", "Test Approver"], T0);
  assert.equal(gBaseRes.ok, true, JSON.stringify(gBaseRes));
  const gBase = gBaseRes.goal_id;
  const gSideRes = gdd(rootOpen, ["goal", "start", "--title", "Side Enrolled", "--outcome", "Side outcome", "--success", "Side passes", "--legacy-source", "open-1", "--approved-by", "Test Approver"], T0);
  assert.equal(gSideRes.ok, true, JSON.stringify(gSideRes));
  const gSide = gSideRes.goal_id;
  const openStart = gdd(rootOpen, ["session", "start", "--goal", gBase, "--interval-seconds", "3600", "--approved-by", "Rodney Willis"], T0);
  assert.equal(openStart.ok, true, JSON.stringify(openStart));
  const sidOpen = openStart.session.session_id;
  const journalPath = join(rootOpen, ".gdd/sessions/events.jsonl");
  const baseEvents = readFileSync(journalPath, "utf8").trim().split("\n").map(JSON.parse);
  const rec0 = baseEvents[0].payload.record;
  const liveAction = { id: "ACTION-open-1", goal_id: gBase, started_at: T1, owner_pid: process.pid, command: "run", role: "coder", subject: gBase, delegated: false };
  const admitRec = { ...rec0, recorded_at: T1, active_action: liveAction };
  const admitBody = { ...baseEvents[0], type: "session.updated", timestamp: T1, operation_id: "op-admit-open", payload: { intent: "admit open", result: { active_action: liveAction }, record: admitRec } };
  delete admitBody.id;
  const admitEv = { ...admitBody, id: sessionEventId(admitBody, baseEvents.map((e) => e.id)) };
  const enrollRec = { ...rec0, goal_ids: [gBase, gSide], recorded_at: T2 };
  const enrollBody = { ...baseEvents[0], type: "session.updated", timestamp: T2, operation_id: "op-enroll-side", payload: { intent: "goal start enroll " + gSide, result: { enrolled_goal: gSide }, record: enrollRec } };
  delete enrollBody.id;
  const enrollEv = { ...enrollBody, id: sessionEventId(enrollBody, [baseEvents[0].id, admitEv.id]) };
  writeFileSync(journalPath, `${[baseEvents[0], admitEv, enrollEv].map((e) => JSON.stringify(e)).join("\n")}\n`);
  rmSync(join(rootOpen, ".gdd/sessions", sidOpen), { recursive: true, force: true });
  const openStatus = gdd(rootOpen, ["session", "status", "--session", sidOpen], T3);
  assert.equal(openStatus.timing, "known", JSON.stringify(openStatus));
  assert.equal(openStatus.active_action?.id, "ACTION-open-1");
  assert.deepEqual(openStatus.goal_ids, [gBase, gSide]);
});

// verifies: B-da39e2e2, B-fc03ce58, B-ebfa5577, B-382b77b1
test("Rule 17 closed union-merged replay refuses invalid forks, preserves single-chain recovery_wait, and preserves F-0013 session.json semantics", () => {
  const root = fixtureDir("gdd-union-closed-rules-");
  assert.equal(gdd(root, ["init"]).ok, true);
  const g0 = gdd(root, ["goal", "start", "--title", "Closed Rules", "--outcome", "Closed", "--success", "Closed", "--legacy-source", "closed-0", "--approved-by", "Test Approver"], T0).goal_id;
  const started = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "300", "--approved-by", "Rodney Willis"], T0);
  const sid = started.session.session_id;
  const journalPath = join(root, ".gdd/sessions/events.jsonl");
  const snapPath = join(root, ".gdd/sessions", sid, "session.json");
  const baseEv = JSON.parse(readFileSync(journalPath, "utf8").trim().split("\n")[0]);
  const baseRec = baseEv.payload.record;
  const makeEv = (used, ts, op, type, record, result = {}) => {
    const body = { schema_version: "1.0", type, timestamp: ts, actor: "controller", operation_id: op, session_id: sid, payload: { intent: op, result, record } };
    return { ...body, id: sessionEventId(body, used) };
  };

  // Valid single-chain recovery_wait must project timing=unknown and allow session resume (never session_history_forked).
  const recWaitRec = { ...baseRec, state: "recovery_wait", started_at: null, recorded_at: T1 };
  const recWaitEv = makeEv([baseEv.id], T1, "op-recovery-wait", "session.updated", recWaitRec);
  writeFileSync(journalPath, `${[baseEv, recWaitEv].map((e) => JSON.stringify(e)).join("\n")}\n`);
  rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
  const recStatus = gdd(root, ["session", "status", "--session", sid], T2);
  assert.equal(recStatus.timing, "unknown", JSON.stringify(recStatus));
  assert.equal(recStatus.state, "recovery_wait");
  const recResumed = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Rodney Willis"], T2);
  assert.equal(recResumed.ok, true, JSON.stringify(recResumed));
  assert.equal(recResumed.session.stretch, 2);

  // Invalid forked histories must refuse session_history_forked.
  const cw1 = { ...baseRec, state: "checkpoint_wait", recorded_at: T2, waits: [{ reason: "checkpoint", reference: `${sid}:1`, started_at: T2, ended_at: null }] };
  const cw2 = { ...baseRec, state: "checkpoint_wait", recorded_at: T3, waits: [{ reason: "checkpoint", reference: `${sid}:1`, started_at: T3, ended_at: null }] };
  const action1 = { id: "ACTION-1", goal_id: g0, started_at: T1, owner_pid: process.pid, command: "run", role: "coder", subject: g0, delegated: false };
  const action2 = { id: "ACTION-2", goal_id: g0, started_at: T1, owner_pid: process.pid, command: "run", role: "coder", subject: g0, delegated: false };

  const forkedCases = [
    ["stretch_regression", [
      makeEv([], T0, "op-r2", "session.resumed", { ...baseRec, stretch: 2, agreed_at: T0, started_at: T0, recorded_at: T0, authorization_operation: "op-r2" }),
      makeEv(["EVT-h0000000000000001"], T1, "op-s1", "session.updated", { ...baseRec, stretch: 1, recorded_at: T1 }),
    ]],
    ["distinct_stretch_auth", [
      baseEv,
      makeEv([baseEv.id], T1, "op-auth2", "session.updated", { ...baseRec, approved_by: "Someone Else", recorded_at: T1 }),
    ]],
    ["distinct_checkpoint_wait", [
      baseEv,
      makeEv([baseEv.id], T2, "op-cw1", "session.updated", cw1),
      makeEv([baseEv.id], T3, "op-cw2", "session.updated", cw2),
    ]],
    ["unrecognized_wait_shape", [
      baseEv,
      makeEv([baseEv.id], T2, "op-bad-wait", "session.updated", { ...baseRec, state: "checkpoint_wait", recorded_at: T2, waits: [{ reason: "safety", reference: "s", started_at: T2, ended_at: null }] }),
    ]],
    ["checkpoint_wait_with_active_action", [
      baseEv,
      makeEv([baseEv.id], T2, "op-cw-act", "session.updated", { ...cw1, active_action: action1 }),
    ]],
    ["open_tail_with_checkpoint_wait", [
      baseEv,
      makeEv([baseEv.id], T1, "op-open-tail", "session.updated", { ...baseRec, recorded_at: T1, active_action: action1 }, { active_action: action1 }),
      makeEv([baseEv.id], T2, "op-cw-after", "session.updated", cw1),
    ]],
    ["running_after_t_wait", [
      baseEv,
      makeEv([baseEv.id], T2, "op-cw-before", "session.updated", cw1),
      makeEv([baseEv.id], T3, "op-run-after", "session.updated", { ...baseRec, goal_ids: [g0, "GOAL-2026-11-late"], recorded_at: T3 }, { enrolled_goal: "GOAL-2026-11-late" }),
    ]],
    ["two_open_active_actions", [
      baseEv,
      makeEv([baseEv.id], T2, "op-a1", "session.updated", { ...baseRec, recorded_at: T2, active_action: { ...action1, started_at: T2 } }, { active_action: { ...action1, started_at: T2 } }),
      makeEv([baseEv.id], T1, "op-a2", "session.updated", { ...baseRec, recorded_at: T1, active_action: action2 }, { active_action: action2 }),
    ]],
    ["recovery_wait_followed_by_running", [
      baseEv,
      recWaitEv,
      makeEv([baseEv.id, recWaitEv.id], T2, "op-after-rec", "session.updated", { ...baseRec, recorded_at: T2 }),
    ]],
  ];

  for (const [label, evs] of forkedCases) {
    // Ensure unique event IDs.
    const seen = [];
    const uniqueEvs = evs.map((ev) => {
      const { id: _d, ...body } = ev;
      const id = sessionEventId(body, seen);
      seen.push(id);
      return { ...body, id };
    });
    writeFileSync(journalPath, `${uniqueEvs.map((e) => JSON.stringify(e)).join("\n")}\n`);
    rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
    const res = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Rodney Willis"], T3);
    assert.equal(res.ok, false, `${label}: expected refusal`);
    assert.equal(res.code, "session_history_forked", `${label}: ${JSON.stringify(res)}`);
  }

  // F-0013: conflicted session.json refuses state_file_conflicted; non-marker malformed '{' keeps session_time_unknown + resume recovery.
  writeFileSync(journalPath, `${JSON.stringify(baseEv)}\n`);
  mkdirSync(join(root, ".gdd/sessions", sid), { recursive: true });
  writeFileSync(snapPath, "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> side\n");
  const conflicted = gdd(root, ["session", "status", "--session", sid], T1);
  assert.equal(conflicted.code, "state_file_conflicted", JSON.stringify(conflicted));
  writeFileSync(snapPath, "{");
  const malformed = gdd(root, ["session", "status", "--session", sid], T1);
  assert.equal(malformed.timing, "unknown", JSON.stringify(malformed));
  const recovered = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Rodney Willis"], T2);
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
});

// verifies: B-fc03ce58, B-da39e2e2
test("union-merged open active_action survives enrollments and sibling actions symmetrically in both merge directions", () => {
  const T0 = "2026-11-01T10:00:00Z";
  const T1 = "2026-11-01T10:05:00Z";
  const T2 = "2026-11-01T10:07:00Z";
  const T3 = "2026-11-01T10:08:00Z";
  const T4 = "2026-11-01T10:10:00Z";
  const T5 = "2026-11-01T10:15:00Z";

  const setup = (prefix) => {
    const root = fixtureDir(prefix);
    assert.equal(gdd(root, ["init"], T0).ok, true);
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f1-0", "--approved-by", "Alice"], T0).goal_id;
    const g1 = gdd(root, ["goal", "start", "--title", "G1", "--outcome", "Side outcome", "--success", "G1 ok", "--legacy-source", "f1-1", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    const jp = join(root, ".gdd/sessions/events.jsonl");
    const ev0 = JSON.parse(readFileSync(jp, "utf8").trim());
    const mk = (used, ts, op, rec, res) => {
      const b = { schema_version: "1.0", type: "session.updated", timestamp: ts, actor: "controller", operation_id: op, session_id: sid, payload: { intent: op, result: res, record: rec } };
      return { ...b, id: sessionEventId(b, used) };
    };
    return { root, g0, g1, sid, jp, ev0, r0: ev0.payload.record, mk };
  };

  // Case 1a: open action at T1 + later merged enrollment at T2 + finish at T4
  {
    const { root, g0, g1, sid, jp, ev0, r0, mk } = setup("gdd-f1a-");
    const act = { id: "ACTION-open-1", goal_id: g0, started_at: T1, owner_pid: process.pid, command: "run", role: "coder", subject: g0, delegated: false };
    const e1 = mk([ev0.id], T1, "op-admit-1", { ...r0, recorded_at: T1, active_action: act }, { active_action: act });
    const e2 = mk([ev0.id, e1.id], T2, "op-enroll-side", { ...r0, goal_ids: [g0, g1], recorded_at: T2 }, { enrolled_goal: g1 });
    const e3 = mk([ev0.id, e1.id, e2.id], T4, "op-finish-1", { ...r0, goal_ids: [g0, g1], recorded_at: T4, active_action: null }, { finished_action: act });
    writeFileSync(jp, [ev0, e1, e2, e3].map((e) => JSON.stringify(e)).join("\n") + "\n");
    rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
    const st = gdd(root, ["session", "status", "--session", sid], T5);
    assert.equal(st.timing, "known", JSON.stringify(st));
    assert.equal(st.active_action, null);
    assert.deepEqual(st.goal_ids, [g0, g1]);
  }

  // Case 1b: open action at T2 + earlier merged enrollment at T1 + finish at T4
  {
    const { root, g0, g1, sid, jp, ev0, r0, mk } = setup("gdd-f1b-");
    const act = { id: "ACTION-open-1", goal_id: g0, started_at: T2, owner_pid: process.pid, command: "run", role: "coder", subject: g0, delegated: false };
    const e1 = mk([ev0.id], T2, "op-admit-1", { ...r0, recorded_at: T2, active_action: act }, { active_action: act });
    const e2 = mk([ev0.id, e1.id], T1, "op-enroll-early", { ...r0, goal_ids: [g0, g1], recorded_at: T1 }, { enrolled_goal: g1 });
    const e3 = mk([ev0.id, e1.id, e2.id], T4, "op-finish-1", { ...r0, goal_ids: [g0, g1], recorded_at: T4, active_action: null }, { finished_action: act });
    writeFileSync(jp, [ev0, e1, e2, e3].map((e) => JSON.stringify(e)).join("\n") + "\n");
    rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
    const st = gdd(root, ["session", "status", "--session", sid], T5);
    assert.equal(st.timing, "known", JSON.stringify(st));
  }

  // Case 1c: open certifier action at T1 + merged enrollment at T2 + delegation at T3
  {
    const { root, g0, g1, sid, jp, ev0, r0, mk } = setup("gdd-f1c-");
    const act = { id: "ACTION-cert-1", goal_id: g0, started_at: T1, owner_pid: process.pid, command: "run", role: "certifier", subject: g0, delegated: false };
    const delAct = { ...act, delegated: true, delegated_pid: process.pid };
    const e1 = mk([ev0.id], T1, "op-admit-cert", { ...r0, recorded_at: T1, active_action: act }, { active_action: act });
    const e2 = mk([ev0.id, e1.id], T2, "op-enroll-side", { ...r0, goal_ids: [g0, g1], recorded_at: T2 }, { enrolled_goal: g1 });
    const e3 = mk([ev0.id, e1.id, e2.id], T3, "op-del-cert", { ...r0, goal_ids: [g0, g1], recorded_at: T3, active_action: delAct }, { active_action: delAct });
    writeFileSync(jp, [ev0, e1, e2, e3].map((e) => JSON.stringify(e)).join("\n") + "\n");
    rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
    const st = gdd(root, ["session", "status", "--session", sid], T5);
    assert.equal(st.timing, "known", JSON.stringify(st));
    assert.equal(st.active_action?.id, "ACTION-cert-1");
    assert.equal(st.active_action?.delegated, true);
  }

  // Case 1d: open action A1 + completed action A2 judge identically in both merge orders
  {
    const { root, g0, sid, jp, ev0, r0, mk } = setup("gdd-f1d-");
    const a1 = { id: "ACTION-1", goal_id: g0, started_at: T1, owner_pid: process.pid, command: "run", role: "coder", subject: g0, delegated: false };
    const a2 = { id: "ACTION-2", goal_id: g0, started_at: T2, owner_pid: process.pid, command: "run", role: "coder", subject: g0, delegated: false };
    const e1 = mk([ev0.id], T1, "op-a1", { ...r0, recorded_at: T1, active_action: a1 }, { active_action: a1 });
    const e2 = mk([ev0.id, e1.id], T2, "op-a2-admit", { ...r0, recorded_at: T2, active_action: a2 }, { active_action: a2 });
    const e3 = mk([ev0.id, e1.id, e2.id], T3, "op-a2-fin", { ...r0, recorded_at: T3, active_action: null }, { finished_action: a2 });
    writeFileSync(jp, [ev0, e1, e2, e3].map((e) => JSON.stringify(e)).join("\n") + "\n");
    rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
    const stMainSide = gdd(root, ["session", "status", "--session", sid], T5);
    writeFileSync(jp, [ev0, e2, e3, e1].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const stSideMain = gdd(root, ["session", "status", "--session", sid], T5);
    assert.equal(stMainSide.timing, "known", JSON.stringify(stMainSide));
    assert.equal(stSideMain.timing, "known", JSON.stringify(stSideMain));
    assert.equal(stMainSide.active_action?.id, "ACTION-1");
    assert.equal(stSideMain.active_action?.id, "ACTION-1");
  }
});

// verifies: B-fc03ce58, B-ebfa5577, B-da39e2e2
test("prior-stretch forks, dropped goals across stretches, and ambiguous/retired/forked resume bypasses refuse without mutating journal", () => {
  const T0 = "2026-11-01T10:00:00Z";
  const T1 = "2026-11-01T10:05:00Z";
  const T2 = "2026-11-01T10:10:00Z";
  const T3 = "2026-11-01T10:15:00Z";
  const T4 = "2026-11-01T10:20:00Z";

  // Case 2a: higher-stretch main merged into lower-stretch side with conflicting stretch-2 authorization
  {
    const root = fixtureDir("gdd-f2a-");
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    installMergeBoundary(root);
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f2a", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "--quiet", "-m", msg); };
    commit("base");
    git(root, "checkout", "--quiet", "-b", "side");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "7200", "--approved-by", "Bob"], T1).ok, true);
    commit("side s2 bob");
    git(root, "checkout", "--quiet", "main");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "1800", "--approved-by", "Alice"], T2).ok, true);
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "1800", "--approved-by", "Alice"], T3).ok, true);
    commit("main s2+s3 alice");
    git(root, "checkout", "--quiet", "side");
    git(root, "merge", "--no-edit", "main");
    const res = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Alice"], T4);
    assert.equal(res.code, "session_history_forked", JSON.stringify(res));
  }

  // Case 2b: side enrolled gSide in stretch 1 merged with main's stretch-2 resume
  {
    const root = fixtureDir("gdd-f2b-");
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    installMergeBoundary(root);
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f2b0", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "--quiet", "-m", msg); };
    commit("base");
    git(root, "checkout", "--quiet", "-b", "side");
    assert.equal(gdd(root, ["goal", "start", "--title", "GSide", "--outcome", "Side outcome", "--success", "Side ok", "--legacy-source", "f2bs", "--approved-by", "Alice"], T3).ok, true);
    commit("side enroll");
    git(root, "checkout", "--quiet", "main");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "1800", "--approved-by", "Alice"], T2).ok, true);
    commit("main s2");
    git(root, "checkout", "--quiet", "side");
    git(root, "merge", "--no-edit", "main");
    const res = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Alice"], T4);
    assert.equal(res.code, "session_history_forked", JSON.stringify(res));
  }

  // Case 2c: prior-stretch regression 1 -> 2 -> 1 -> 3
  {
    const root = fixtureDir("gdd-f2c-");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f2c", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    const jp = join(root, ".gdd/sessions/events.jsonl");
    const ev0 = JSON.parse(readFileSync(jp, "utf8").trim());
    const r0 = ev0.payload.record;
    const mk = (used, ts, op, type, rec) => {
      const b = { schema_version: "1.0", type, timestamp: ts, actor: "controller", operation_id: op, session_id: sid, payload: { intent: op, result: {}, record: rec } };
      return { ...b, id: sessionEventId(b, used) };
    };
    const e1 = mk([ev0.id], T1, "op-s2", "session.resumed", { ...r0, stretch: 2, agreed_at: T1, started_at: T1, recorded_at: T1, authorization_operation: "op-s2" });
    const e2 = mk([ev0.id, e1.id], "2026-11-01T10:06:00Z", "op-s1-reg", "session.updated", { ...r0, stretch: 1, recorded_at: "2026-11-01T10:06:00Z" });
    const e3 = mk([ev0.id, e1.id, e2.id], T2, "op-s3", "session.resumed", { ...r0, stretch: 3, agreed_at: T2, started_at: T2, recorded_at: T2, authorization_operation: "op-s3" });
    writeFileSync(jp, [ev0, e1, e2, e3].map((e) => JSON.stringify(e)).join("\n") + "\n");
    rmSync(join(root, ".gdd/sessions", sid), { recursive: true, force: true });
    const res = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Alice"], T4);
    assert.equal(res.code, "session_history_forked", JSON.stringify(res));
  }

  // Case 3a & 3b & 3c: session resume refuses ambiguous multi-session journals, retired/foreign disk snapshots, and malformed disk masking forked history
  {
    const root = fixtureDir("gdd-f3ab-");
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    installMergeBoundary(root);
    const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "--quiet", "-m", msg); };
    commit("base");
    git(root, "checkout", "--quiet", "-b", "side");
    const sB = gdd(root, ["session", "start", "--approved-by", "Bob"], T1).session.session_id;
    commit("side session");
    git(root, "checkout", "--quiet", "main");
    const sA = gdd(root, ["session", "start", "--approved-by", "Alice"], "2026-11-01T10:06:00Z").session.session_id;
    commit("main session");
    // Case 3b: leftover foreign disk snapshot sB on main must refuse session resume cleanly
    const beforeMain = readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8");
    const resForeign = gdd(root, ["session", "resume", "--session", sB, "--approved-by", "Alice"], T2);
    assert.equal(resForeign.ok, false, JSON.stringify(resForeign));
    assert.equal(resForeign.code, "no_such_session", JSON.stringify(resForeign));
    assert.equal(readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8"), beforeMain);
    // Case 3a: merged multi-session journal must refuse session resume cleanly
    git(root, "merge", "--no-edit", "side");
    const beforeMerged = readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8");
    const resMulti = gdd(root, ["session", "resume", "--session", sA, "--approved-by", "Alice"], T2);
    assert.equal(resMulti.ok, false, JSON.stringify(resMulti));
    assert.equal(resMulti.code, "session_time_unknown", JSON.stringify(resMulti));
    assert.equal(readFileSync(join(root, ".gdd/sessions/events.jsonl"), "utf8"), beforeMerged);
  }

  // Case 3c: malformed disk session.json ('{') cannot mask session_history_forked in events.jsonl
  {
    const root = fixtureDir("gdd-f3c-");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f3c", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    const jp = join(root, ".gdd/sessions/events.jsonl");
    const ev0 = JSON.parse(readFileSync(jp, "utf8").trim());
    const b = { schema_version: "1.0", type: "session.updated", timestamp: T1, actor: "controller", operation_id: "op-fork-auth", session_id: sid, payload: { intent: "fork", result: {}, record: { ...ev0.payload.record, approved_by: "Bob", recorded_at: T1 } } };
    const ev1 = { ...b, id: sessionEventId(b, [ev0.id]) };
    writeFileSync(jp, [ev0, ev1].map((e) => JSON.stringify(e)).join("\n") + "\n");
    mkdirSync(join(root, ".gdd/sessions", sid), { recursive: true });
    writeFileSync(join(root, ".gdd/sessions", sid, "session.json"), "{");
    const res = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Alice"], T2);
    assert.equal(res.code, "session_history_forked", JSON.stringify(res));
  }
});

// verifies: B-fc03ce58, B-ebfa5577, B-da39e2e2, B-700d3fde
test("union-merged non-replay session.reconciled cannot mask earlier forks, and recovery resume preserves unioned goals and active_action", () => {
  const T0 = "2026-11-01T10:00:00Z";
  const T1 = "2026-11-01T10:05:00Z";
  const T2 = "2026-11-01T10:10:00Z";
  const T3 = "2026-11-01T10:15:00Z";
  const T4 = "2026-11-01T10:20:00Z";
  const T5 = "2026-11-01T10:25:00Z";

  // FIND-0005 Case 1a: main enrolled g1 while side ran non-replay session.reconciled without g1; merge=union must refuse session_history_forked
  {
    const root = fixtureDir("gdd-f5a-");
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    installMergeBoundary(root);
    const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "--quiet", "-m", msg); };
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f5a0", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    commit("base");

    git(root, "checkout", "--quiet", "-b", "side");
    git(root, "checkout", "--quiet", "-b", "side-other");
    const sOther = gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "7200", "--approved-by", "Bob"], T1);
    assert.equal(sOther.ok, true, JSON.stringify(sOther));
    commit("side-other");
    git(root, "checkout", "--quiet", "side");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "3600", "--approved-by", "Alice"], T1).ok, true);
    commit("side-main");
    assert.equal(gdd(root, ["session", "reconcile", "--select", sid, "--from", "side", "--from", "side-other", "--select-from", "side", "--approved-by", "Alice"], T2).ok, true);
    commit("side reconciled");

    git(root, "checkout", "--quiet", "main");
    assert.equal(gdd(root, ["goal", "start", "--title", "G1", "--outcome", "Main outcome", "--success", "G1 ok", "--legacy-source", "f5a1", "--approved-by", "Alice"], T1).ok, true);
    commit("main enroll g1");
    git(root, "merge", "--no-edit", "side");
    const st = gdd(root, ["session", "status", "--session", sid], T3);
    assert.equal(st.wait_reason, "session_history_forked", JSON.stringify(st));
    const res = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Alice"], T3);
    assert.equal(res.code, "session_history_forked", JSON.stringify(res));
  }

  // FIND-0005 Case 1b & 1c: conflicting stretch 2/3 across main and a side holding a non-replay session.reconciled
  {
    const root = fixtureDir("gdd-f5bc-");
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    installMergeBoundary(root);
    const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "--quiet", "-m", msg); };
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f5b0", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    commit("base");

    git(root, "checkout", "--quiet", "-b", "side");
    git(root, "checkout", "--quiet", "-b", "side-other");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "1800", "--approved-by", "Carol"], T1).ok, true);
    commit("side-other");
    git(root, "checkout", "--quiet", "side");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "7200", "--approved-by", "Bob"], T1).ok, true);
    commit("side s2 bob");
    assert.equal(gdd(root, ["session", "reconcile", "--select", sid, "--from", "side", "--from", "side-other", "--select-from", "side", "--approved-by", "Bob"], T2).ok, true);
    commit("side non-replay reconcile");

    git(root, "checkout", "--quiet", "main");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "1800", "--approved-by", "Alice"], T1).ok, true);
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "1800", "--approved-by", "Alice"], T3).ok, true);
    commit("main s2+s3 alice");
    // 1c: side reconciled at s2 merged onto main (s2+s3)
    git(root, "merge", "--no-edit", "side");
    const st1c = gdd(root, ["session", "status", "--session", sid], T4);
    assert.equal(st1c.wait_reason, "session_history_forked", JSON.stringify(st1c));
    // 1b: side also advances to s3 after reconcile and merges onto main
    git(root, "reset", "--hard", "--quiet", "HEAD~1");
    git(root, "checkout", "--quiet", "side");
    assert.equal(gdd(root, ["session", "resume", "--session", sid, "--interval-seconds", "7200", "--approved-by", "Bob"], T3).ok, true);
    commit("side s3 bob");
    git(root, "checkout", "--quiet", "main");
    git(root, "merge", "--no-edit", "side");
    const st1b = gdd(root, ["session", "status", "--session", sid], T4);
    assert.equal(st1b.wait_reason, "session_history_forked", JSON.stringify(st1b));
  }

  // FIND-0006 Case 2a & 2b & reconcileSessions sibling: malformed session.json recovery preserves unioned goal_ids and active_action session_busy
  {
    const root = fixtureDir("gdd-f6-");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    const g0 = gdd(root, ["goal", "start", "--title", "G0", "--outcome", "Base outcome", "--success", "G0 ok", "--legacy-source", "f6-0", "--approved-by", "Alice"], T0).goal_id;
    const g1 = gdd(root, ["goal", "start", "--title", "G1", "--outcome", "Side outcome", "--success", "G1 ok", "--legacy-source", "f6-1", "--approved-by", "Alice"], T0).goal_id;
    const sid = gdd(root, ["session", "start", "--goal", g0, "--interval-seconds", "3600", "--approved-by", "Alice"], T0).session.session_id;
    const jp = join(root, ".gdd/sessions/events.jsonl");
    const snap = join(root, ".gdd/sessions", sid, "session.json");
    const ev0 = JSON.parse(readFileSync(jp, "utf8").trim());
    const r0 = ev0.payload.record;
    const mk = (used, ts, op, rec, res) => {
      const b = { schema_version: "1.0", type: "session.updated", timestamp: ts, actor: "controller", operation_id: op, session_id: sid, payload: { intent: op, result: res, record: rec } };
      return { ...b, id: sessionEventId(b, used) };
    };
    const e1 = mk([ev0.id], T1, "op-enroll-g1", { ...r0, goal_ids: [g0, g1], recorded_at: T1 }, { enrolled_goal: g1 });
    // Case 2a: last event only holds g0 while earlier union-merged event held [g0, g1]; malformed disk session.json recovery must keep both [g0, g1]
    const e2 = mk([ev0.id, e1.id], T2, "op-other-note", { ...r0, goal_ids: [g0], recorded_at: T2 }, {});
    writeFileSync(jp, [ev0, e1, e2].map((e) => JSON.stringify(e)).join("\n") + "\n");
    writeFileSync(snap, "{");
    const resumed = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Alice"], T3);
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    assert.deepEqual(resumed.session.goal_ids, [g0, g1]);
    const afterStatus = gdd(root, ["session", "status", "--session", sid], T4);
    assert.equal(afterStatus.timing, "known", JSON.stringify(afterStatus));
    assert.deepEqual(afterStatus.goal_ids, [g0, g1]);

    // Case 2b: earlier branch event holds live active_action followed by sibling enrollment (active_action: null); malformed disk recovery must refuse session_busy
    const liveAct = { id: "ACTION-live-1", goal_id: g0, started_at: T1, owner_pid: process.pid, command: "run", role: "coder", subject: g0, delegated: false };
    const eAct = mk([ev0.id], T1, "op-act-live", { ...r0, recorded_at: T1, active_action: liveAct }, { active_action: liveAct });
    const eEnroll = mk([ev0.id, eAct.id], T2, "op-enroll-after", { ...r0, goal_ids: [g0, g1], recorded_at: T2 }, { enrolled_goal: g1 });
    writeFileSync(jp, [ev0, eAct, eEnroll].map((e) => JSON.stringify(e)).join("\n") + "\n");
    writeFileSync(snap, "{");
    const busyResume = gdd(root, ["session", "resume", "--session", sid, "--approved-by", "Alice"], T5);
    assert.equal(busyResume.code, "session_busy", JSON.stringify(busyResume));
  }
});

// verifies: B-fc03ce58, B-ebfa5577, B-b7618055
test("journal-exclusive sessionIds and gitignored leftover/retired session.json projections keep branch switches and reconciles clean without losing dirty guards", () => {
  const T0 = "2026-11-01T10:00:00Z";
  const T1 = "2026-11-01T10:05:00Z";
  const T2 = "2026-11-01T10:10:00Z";
  const T3 = "2026-11-01T10:15:00Z";
  const T4 = "2026-11-01T10:20:00Z";

  // 1. Branch switch (side sB -> main with sA): leftover sB dir never blocks mutations/admission or dirties checkout.
  {
    const root = fixtureDir("gdd-f8-branch-");
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    installMergeBoundary(root);
    const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "--quiet", "-m", msg); };
    commit("base");

    git(root, "checkout", "--quiet", "-b", "side");
    const sB = gdd(root, ["session", "start", "--approved-by", "Bob"], T0).session.session_id;
    commit("side session sB");

    git(root, "checkout", "--quiet", "main");
    const gA = gdd(root, ["goal", "start", "--title", "GA", "--outcome", "Main outcome", "--success", "GA ok", "--legacy-source", "f8-ga", "--approved-by", "Alice"], T1).goal_id;
    const sA = gdd(root, ["session", "start", "--goal", gA, "--approved-by", "Alice"], T1).session.session_id;
    commit("main session sA");

    assert.equal(existsSync(join(root, ".gdd/sessions", sB, "session.json")), true);
    assert.deepEqual(sessionIds({ workspace: root, processRoot }), [sA]);
    assert.equal(repositoryRevision(root, true).dirty, false);

    // Goal mutation and admission succeed despite leftover local SESSION-B folder.
    const gA2 = gdd(root, ["goal", "start", "--title", "GA2", "--outcome", "Second outcome", "--success", "GA2 ok", "--legacy-source", "f8-ga2", "--approved-by", "Alice"], T2);
    assert.equal(gA2.ok, true, JSON.stringify(gA2));
    const st = gdd(root, ["session", "status", "--session", sA], T2);
    assert.equal(st.timing, "known", JSON.stringify(st));
    const nxt = gdd(root, ["next", "--goal", gA2.goal_id], T2);
    assert.equal(nxt.ok, true, JSON.stringify(nxt));
    assert.notEqual(nxt.code, "session_time_unknown");
    commit("enroll gA2 on main");

    // Merging reconciled branch where sB is retired keeps sA exclusive even with local sB snapshot present.
    git(root, "checkout", "--quiet", "-b", "reconcile-other", "side");
    git(root, "merge", "--no-commit", "main");
    const rec = gdd(root, ["session", "reconcile", "--select", sA, "--from", "HEAD", "--from", "MERGE_HEAD", "--approved-by", "Alice"], T3);
    assert.equal(rec.ok, true, JSON.stringify(rec));
    const snapA = readFileSync(join(root, ".gdd/sessions", sA, "session.json"), "utf8");
    commit("reconcile retire sB elsewhere");

    git(root, "checkout", "--quiet", "main");
    git(root, "merge", "--no-edit", "reconcile-other");
    // Simulate leftover ignored retired SESSION-B projection surviving checkout/merge.
    mkdirSync(join(root, ".gdd/sessions", sB), { recursive: true });
    writeFileSync(join(root, ".gdd/sessions", sB, "session.json"), snapA.replaceAll(sA, sB));
    assert.equal(existsSync(join(root, ".gdd/sessions", sB, "session.json")), true);
    assert.deepEqual(sessionIds({ workspace: root, processRoot }), [sA]);
    assert.equal(repositoryRevision(root, true).dirty, false);
    const gA3 = gdd(root, ["goal", "start", "--title", "GA3", "--outcome", "Third outcome", "--success", "GA3 ok", "--legacy-source", "f8-ga3", "--approved-by", "Alice"], T4);
    assert.equal(gA3.ok, true, JSON.stringify(gA3));
  }

  // 2. Branch switch onto branch with NO events.jsonl: leftover sB is never resurrected and main starts fresh cleanly.
  {
    const root = fixtureDir("gdd-f8-empty-");
    git(root, "init", "--quiet", "--initial-branch=main");
    assert.equal(gdd(root, ["init"], T0).ok, true);
    installMergeBoundary(root);
    const commit = (msg) => { git(root, "add", "-A"); git(root, "commit", "--quiet", "-m", msg); };
    commit("base without session");

    git(root, "checkout", "--quiet", "-b", "side");
    const sB = gdd(root, ["session", "start", "--approved-by", "Bob"], T0).session.session_id;
    commit("side session sB");

    git(root, "checkout", "--quiet", "main");
    assert.equal(existsSync(join(root, ".gdd/sessions/events.jsonl")), false);
    assert.equal(existsSync(join(root, ".gdd/sessions", sB, "session.json")), true);
    assert.deepEqual(sessionIds({ workspace: root, processRoot }), []);
    assert.equal(repositoryRevision(root, true).dirty, false);
    assert.equal(gdd(root, ["session", "status", "--session", sB], T1).code, "no_such_session");
    assert.equal(gdd(root, ["session", "resume", "--session", sB, "--approved-by", "Alice"], T1).code, "no_such_session");
    const fresh = gdd(root, ["session", "start", "--approved-by", "Alice"], T1);
    assert.equal(fresh.ok, true, JSON.stringify(fresh));
    assert.notEqual(fresh.session.session_id, sB);
  }
});

// verifies: B-700d3fde
test("journalSessionIds ignores events lacking valid SESSION-<24hex> ids or retired_sessions while retaining live journal sessions", () => {
  const s1 = "SESSION-111111111111111111111111";
  const s2 = "SESSION-222222222222222222222222";
  const s3 = "SESSION-333333333333333333333333";
  assert.deepEqual(
    journalSessionIds([
      null,
      {},
      { id: "EVT-000001" },
      { id: "EVT-000002", session_id: null },
      { id: "EVT-000003", session_id: "SESSION-bad" },
      { id: "EVT-000004", session_id: 123 },
      { id: "EVT-000005", type: "session.reconciled", session_id: s1, payload: {} },
      { id: "EVT-000006", type: "session.started", session_id: s2 },
      { id: "EVT-000007", type: "session.started", session_id: s3 },
      { id: "EVT-000008", type: "session.reconciled", session_id: s1, payload: { result: { reconciliation: { retired_sessions: [s3] } } } },
    ]),
    [s1, s2],
  );
});
