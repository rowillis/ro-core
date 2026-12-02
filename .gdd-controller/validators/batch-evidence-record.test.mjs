// Process designer: Rodney Willis
// Batch `gdd evidence record`: repeatable `--subject`, `--refresh-preservation`
// across normalized/legacy/no-subject/outside-git preservation states, closed
// flag validation, upfront subject pre-validation, --dry-run, and replay.
import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { workingTreeDeclarationsDigest } from "../lib/behavior-gates.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2026-11-20T12:00:00Z";

function gdd(root, args, { now = NOW } = {}) {
  const result = spawnSync(
    process.execPath,
    fixtureControllerArgs([controller, "--workspace", root, "--actor", "agent", "--now", now, "--json", ...args]),
    { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } },
  );
  assert.ok(result.stdout, `no stdout for ${args.join(" ")}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

function commitAll(root, message) {
  git(root, "add", "-A");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", message);
}

function workspace({ initGit = true } = {}) {
  const root = fixtureDir("gdd-batch-evidence-");
  if (initGit) {
    git(root, "init", "-q");
    git(root, "config", "user.email", "t@t");
    git(root, "config", "user.name", "t");
    git(root, "config", "commit.gpgsign", "false");
  }
  assert.equal(gdd(root, ["init"]).ok, true);
  if (initGit) commitAll(root, "init");
  return root;
}

function capture(root, statement, appliesTo) {
  const res = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo]);
  assert.equal(res.ok, true, JSON.stringify(res));
  return res.behavior_id;
}

function writeSource(root, relPath, behaviorIds, body) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  const anchors = behaviorIds.length ? `// governs: ${behaviorIds.join(", ")}\n` : "";
  writeFileSync(full, `${anchors}${body}\n`);
}

function startPreservingGoal(root, behaviors) {
  const defect = gdd(root, ["behavior", "capture", "--statement", "Fixture target defect.", "--applies-to", "src/fixture-target.mjs", "--defect", "fixture needs work"]);
  assert.equal(defect.ok, true, JSON.stringify(defect));
  const args = [
    "goal", "start",
    "--title", "Batch evidence fixture",
    "--outcome", "Preservation evidence refreshes atomically",
    "--success", "All constraints stay current",
    "--input-form", "none|fixture goal exercises evidence record only",
    "--from-defect", defect.behavior_id,
    ...behaviors.flatMap((id) => ["--preserves", id]),
  ];
  const started = gdd(root, args);
  assert.equal(started.ok, true, JSON.stringify(started));
  return started.goal_id;
}

function readGraph(root, goalId) {
  return JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"));
}

function readEvents(root, goalId) {
  return readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8")
    .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function constraintFor(root, goalId, behaviorId) {
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const row = goal.constraints.find((c) => c.behavior_id === behaviorId);
  assert.ok(row, `missing constraint for ${behaviorId}`);
  return row.id;
}

// verifies: B-951317f9, B-27287810, B-5e8cc1fc, B-2c90608e
test("evidence record validates closed flag combinations, rejects unrecognized values, and aborts atomically on subject failure", () => {
  const root = workspace();
  const b1 = capture(root, "Rule one holds.", "src/one.mjs");
  const b2 = capture(root, "Rule two holds.", "src/two.mjs");
  writeSource(root, "src/one.mjs", [b1], "export function one() { return 1; }");
  writeSource(root, "src/two.mjs", [b2], "export function two() { return 2; }");
  commitAll(root, "sources");
  const goalId = startPreservingGoal(root, [b1, b2]);
  const c1 = constraintFor(root, goalId, b1);
  const c2 = constraintFor(root, goalId, b2);

  // Add an active work item and a done work item
  const wActive = gdd(root, ["work", "add", "--goal", goalId, "--title", "Active work", "--capability", "implement"]).event.payload.node_id;
  assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", wActive]).ok, true);
  const wDone = gdd(root, ["work", "add", "--goal", goalId, "--title", "Done work", "--capability", "implement"]).event.payload.node_id;
  assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", wDone]).ok, true);
  assert.equal(gdd(root, ["work", "done", "--goal", goalId, "--node", wDone, "--out-of-scope", "fixture done item for batch validation test"]).ok, true);

  const graphBefore = readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8");
  const eventsBefore = readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8");

  const cases = [
    [["evidence", "record", "--goal", goalId, "--kind", "independent_review", "--verdict", "pass", "--summary", "neither"], "missing_argument"],
    [["evidence", "record", "--goal", goalId, "--subject", c1, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "both"], "invalid_value"],
    [["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", c1, "--kind", "independent_review", "--verdict", "pass", "--summary", "dup"], "invalid_value"],
    [["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", c2, "--kind", "certification", "--verdict", "pass", "--summary", "cert multi"], "invalid_value"],
    [["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "certification", "--verdict", "pass", "--summary", "cert refresh"], "invalid_value"],
    [["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "fail", "--summary", "fail refresh"], "invalid_value"],
    [["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", c2, "--kind", "independent_review", "--verdict", "pass", "--title", "custom", "--summary", "title multi"], "invalid_value"],
    [["evidence", "record", "--goal", goalId, "--refresh-preservation=bogus", "--kind", "independent_review", "--verdict", "pass", "--summary", "bad bool"], "invalid_value"],
    [["evidence", "record", "--goal", goalId, "--subject", wDone, "--subject", wActive, "--kind", "test", "--verdict", "pass", "--summary", "mixed active"], "work_not_done"],
    [["evidence", "record", "--goal", goalId, "--subject", wDone, "--subject", "NODE-9999", "--kind", "test", "--verdict", "pass", "--summary", "mixed unknown"], "unknown_node"],
  ];

  for (const [args, expectedCode] of cases) {
    const res = gdd(root, args);
    assert.equal(res.ok, false, `expected failure for ${args.join(" ")}: ${JSON.stringify(res)}`);
    assert.equal(res.code, expectedCode, `${args.join(" ")}: ${JSON.stringify(res)}`);
    assert.equal(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"), graphBefore);
    assert.equal(readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8"), eventsBefore);
  }

  // An existing evidence node cannot be verified even as the second subject
  const singlePass = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", wDone, "--kind", "test", "--verdict", "pass", "--summary", "single done"]);
  assert.equal(singlePass.ok, true, JSON.stringify(singlePass));
  const evId = singlePass.event.payload.node_id;
  assert.equal(singlePass.event.payload.node_ids, undefined, "single explicit --subject preserves original event payload shape");
  assert.equal(singlePass.node_ids, undefined, "single explicit --subject preserves original output shape");

  const graphAfterSingle = readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8");
  const eventsAfterSingle = readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8");
  const evSubject = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", evId, "--kind", "independent_review", "--verdict", "pass", "--summary", "ev as second"]);
  assert.equal(evSubject.code, "invalid_subject", JSON.stringify(evSubject));
  assert.equal(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"), graphAfterSingle);
  assert.equal(readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8"), eventsAfterSingle);
});

// verifies: B-951317f9, B-27287810, B-2c90608e
test("repeatable --subject commits pass and fail batch evidence atomically in one event and supports --dry-run", () => {
  const root = workspace();
  const b1 = capture(root, "Rule one holds.", "src/one.mjs");
  const b2 = capture(root, "Rule two holds.", "src/two.mjs");
  writeSource(root, "src/one.mjs", [b1], "export function one() { return 1; }");
  writeSource(root, "src/two.mjs", [b2], "export function two() { return 2; }");
  commitAll(root, "sources");
  const goalId = startPreservingGoal(root, [b1, b2]);
  const c1 = constraintFor(root, goalId, b1);
  const c2 = constraintFor(root, goalId, b2);

  const dry = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", c2, "--kind", "independent_review", "--verdict", "pass", "--summary", "dry check", "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.command, "evidence record");
  assert.equal(dry.dry_run, true);
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.subject_ids, [c1, c2]);
  assert.equal(dry.subjects.length, 2);

  const countBefore = readEvents(root, goalId).length;
  const pass = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", c2, "--kind", "independent_review", "--verdict", "pass", "--summary", "batch pass"]);
  assert.equal(pass.ok, true, JSON.stringify(pass));
  assert.equal(pass.applied, true);
  assert.deepEqual(pass.subject_ids, [c1, c2]);
  assert.equal(pass.node_ids.length, 2);
  const eventsAfterPass = readEvents(root, goalId);
  assert.equal(eventsAfterPass.length, countBefore + 1, "exactly one event appended");
  const passEvt = eventsAfterPass.at(-1);
  assert.equal(passEvt.type, "evidence.recorded");
  assert.equal(passEvt.payload.node_id, pass.node_ids[0]);
  assert.equal(passEvt.payload.subject_id, c1);
  assert.deepEqual(passEvt.payload.node_ids, pass.node_ids);
  assert.deepEqual(passEvt.payload.subject_ids, [c1, c2]);

  const graphAfterPass = readGraph(root, goalId);
  for (let i = 0; i < 2; i += 1) {
    const sid = [c1, c2][i];
    const eid = pass.node_ids[i];
    const evNode = graphAfterPass.nodes.find((n) => n.id === eid);
    assert.ok(evNode && evNode.attributes.declarations_digest.startsWith("sha256+lf:"));
    assert.equal(graphAfterPass.nodes.find((n) => n.id === sid).status, "verified");
    assert.ok(graphAfterPass.edges.some((e) => e.source === eid && e.target === sid && e.relation === "verifies"));
  }

  // Batch fail creates one finding per subject in one atomic commit
  const failRes = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", "SC-0001", "--kind", "independent_review", "--verdict", "fail", "--summary", "batch fail"]);
  assert.equal(failRes.ok, true, JSON.stringify(failRes));
  assert.equal(failRes.finding_ids.length, 2);
  const eventsAfterFail = readEvents(root, goalId);
  assert.equal(eventsAfterFail.length, countBefore + 2);
  assert.deepEqual(eventsAfterFail.at(-1).payload.finding_ids, failRes.finding_ids);
  const graphAfterFail = readGraph(root, goalId);
  assert.equal(graphAfterFail.nodes.find((n) => n.id === c1).status, "failed");
});

// verifies: B-951317f9, B-27287810, B-2c90608e
test("--refresh-preservation checks each constraint under its own preservationDigestForm, skips current ones, refreshes only stale ones, and supports replay", () => {
  const root = workspace();
  const bCurrentLegacy = capture(root, "Legacy current rule.", "src/legacy.mjs");
  const bStaleNorm = capture(root, "Normalized stale rule.", "src/norm.mjs");
  const bMissingEv = capture(root, "Missing evidence rule.", "src/missing-ev.mjs");
  const bNoSubject = capture(root, "No subject rule.", "src/no-file.mjs");
  const bBecameSubject = capture(root, "Became subject rule.", "src/appeared.mjs");
  const bUnknownTag = capture(root, "Unknown tag rule.", "src/unknown-tag.mjs");

  writeSource(root, "src/legacy.mjs", [bCurrentLegacy], "export function leg() { return 1; }");
  writeSource(root, "src/norm.mjs", [bStaleNorm], "export function nrm() { return 1; }");
  writeSource(root, "src/missing-ev.mjs", [bMissingEv], "export function mis() { return 1; }");
  writeSource(root, "src/unknown-tag.mjs", [bUnknownTag], "export function unk() { return 1; }");
  commitAll(root, "baseline");

  const goalId = startPreservingGoal(root, [bCurrentLegacy, bStaleNorm, bMissingEv, bNoSubject, bBecameSubject, bUnknownTag]);
  const cLegacy = constraintFor(root, goalId, bCurrentLegacy);
  const cNorm = constraintFor(root, goalId, bStaleNorm);
  const cMissing = constraintFor(root, goalId, bMissingEv);
  const cNoSubject = constraintFor(root, goalId, bNoSubject);
  const cBecame = constraintFor(root, goalId, bBecameSubject);
  const cUnknownTag = constraintFor(root, goalId, bUnknownTag);

  // Record initial evidence for all except cMissing
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", cLegacy, "--kind", "test", "--verdict", "pass", "--summary", "init legacy"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", cNorm, "--kind", "test", "--verdict", "pass", "--summary", "init norm"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", cNoSubject, "--kind", "test", "--verdict", "pass", "--summary", "init none"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", cBecame, "--kind", "test", "--verdict", "pass", "--summary", "init none 2"]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", cUnknownTag, "--kind", "test", "--verdict", "pass", "--summary", "init unk"]).ok, true);

  // Patch cLegacy to legacy sha256: digest matching HEAD, and cUnknownTag to unrecognized tag
  const legBeh = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${bCurrentLegacy}.json`), "utf8"));
  const legDigest = workingTreeDeclarationsDigest(root, legBeh, "legacy");
  assert.ok(legDigest.startsWith("sha256:"));
  assert.throws(() => workingTreeDeclarationsDigest(root, legBeh, "bogus"), (err) => err.code === "digest_form_unknown");

  const graphPath = join(root, `.gdd/goals/${goalId}/graph.json`);
  const g = JSON.parse(readFileSync(graphPath, "utf8"));
  for (const n of g.nodes) {
    if (n.type === "evidence" && n.attributes.subject_id === cLegacy) n.attributes.declarations_digest = legDigest;
    if (n.type === "evidence" && n.attributes.subject_id === cUnknownTag) n.attributes.declarations_digest = "md5:deadbeef";
  }
  writeFileSync(graphPath, JSON.stringify(g, null, 2));

  // Mutate bStaleNorm source and create file for bBecameSubject
  writeSource(root, "src/norm.mjs", [bStaleNorm], "export function nrm() { return 2; }");
  writeSource(root, "src/appeared.mjs", [bBecameSubject], "export function app() { return 1; }");
  commitAll(root, "mutations");

  // Dry-run sees exactly the 4 stale constraints (cNorm, cMissing, cBecame, cUnknownTag), skipping cLegacy & cNoSubject
  const eventsBefore = readEvents(root, goalId).length;
  const dryPreview = gdd(root, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "refresh stale", "--dry-run"]);
  assert.equal(dryPreview.ok, true, JSON.stringify(dryPreview));
  assert.equal(dryPreview.dry_run, true);
  assert.equal(dryPreview.applied, false);
  assert.deepEqual(dryPreview.subject_ids, [cNorm, cMissing, cBecame, cUnknownTag]);
  assert.deepEqual(dryPreview.refreshed, [cNorm, cMissing, cBecame, cUnknownTag]);
  assert.equal(readEvents(root, goalId).length, eventsBefore);

  // Actual refresh writes 4 normalized evidence nodes in one atomic commit
  const refreshed = gdd(root, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "refresh stale"]);
  assert.equal(refreshed.ok, true, JSON.stringify(refreshed));
  assert.equal(refreshed.applied, true);
  assert.deepEqual(refreshed.refreshed, [cNorm, cMissing, cBecame, cUnknownTag]);
  assert.deepEqual(refreshed.subject_ids, [cNorm, cMissing, cBecame, cUnknownTag]);
  assert.equal(refreshed.node_ids.length, 4);
  assert.equal(readEvents(root, goalId).length, eventsBefore + 1);

  const gAfter = readGraph(root, goalId);
  for (let i = 0; i < 4; i += 1) {
    const ev = gAfter.nodes.find((n) => n.id === refreshed.node_ids[i]);
    assert.ok(ev.attributes.declarations_digest.startsWith("sha256+lf:"));
  }

  // Immediate replay returns replayed: true and reconstructs plural fields from the matched event
  const replayed = gdd(root, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "refresh stale"]);
  assert.equal(replayed.ok, true, JSON.stringify(replayed));
  assert.equal(replayed.applied, false);
  assert.equal(replayed.replayed, true);
  assert.deepEqual(replayed.node_ids, refreshed.node_ids);
  assert.deepEqual(replayed.subject_ids, refreshed.subject_ids);
  assert.deepEqual(replayed.refreshed, refreshed.refreshed);

  // After another event (so not a replay), zero stale preservation constraints remain -> applied: false with empty arrays
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "independent_review", "--verdict", "pass", "--summary", "intervening"]).ok, true);
  const countBeforeNoop = readEvents(root, goalId).length;
  const noop = gdd(root, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "refresh again"]);
  assert.equal(noop.ok, true, JSON.stringify(noop));
  assert.equal(noop.command, "evidence record");
  assert.equal(noop.applied, false);
  assert.equal(noop.replayed, undefined);
  assert.deepEqual(noop.changes, []);
  assert.deepEqual(noop.refreshed, []);
  assert.deepEqual(noop.node_ids, []);
  assert.deepEqual(noop.subject_ids, []);
  assert.equal(readEvents(root, goalId).length, countBeforeNoop);

  const noopDry = gdd(root, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "refresh again", "--dry-run"]);
  assert.equal(noopDry.ok, true, JSON.stringify(noopDry));
  assert.equal(noopDry.dry_run, true);
  assert.equal(noopDry.applied, false);
  assert.deepEqual(noopDry.refreshed, []);
});

// verifies: B-951317f9, B-27287810, B-2c90608e
test("--refresh-preservation outside git skips passes without declarations_digest and refuses missing/inactive/unreadable catalog behaviors", () => {
  const nonGit = workspace({ initGit: false });
  const b1 = capture(nonGit, "Non-git rule one.", "src/ng1.mjs");
  const b2 = capture(nonGit, "Non-git rule two.", "src/ng2.mjs");
  const goalId = startPreservingGoal(nonGit, [b1, b2]);
  const c1 = constraintFor(nonGit, goalId, b1);
  const c2 = constraintFor(nonGit, goalId, b2);

  // Record c1 outside git (no declarations_digest), leave c2 missing evidence
  assert.equal(gdd(nonGit, ["evidence", "record", "--goal", goalId, "--subject", c1, "--kind", "independent_review", "--verdict", "pass", "--summary", "non-git pass"]).ok, true);
  const refreshed = gdd(nonGit, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "refresh non-git"]);
  assert.equal(refreshed.ok, true, JSON.stringify(refreshed));
  assert.deepEqual(refreshed.refreshed, [c2]);
  assert.equal(refreshed.node_ids.length, 1);
  const evNode = readGraph(nonGit, goalId).nodes.find((n) => n.id === refreshed.node_ids[0]);
  assert.equal(Object.hasOwn(evNode.attributes, "declarations_digest"), false);

  // Now both have non-git pass without declarations_digest -> zero stale
  assert.equal(gdd(nonGit, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "independent_review", "--verdict", "pass", "--summary", "other"]).ok, true);
  const noop = gdd(nonGit, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "refresh non-git 2"]);
  assert.equal(noop.ok, true);
  assert.equal(noop.applied, false);
  assert.deepEqual(noop.refreshed, []);

  // Retired/inactive behavior (e.g. merged in) refuses constraint_wording_stale
  const b2Path = join(nonGit, `.gdd/behaviors/${b2}.json`);
  const b2Record = JSON.parse(readFileSync(b2Path, "utf8"));
  b2Record.status = "retired";
  writeFileSync(b2Path, JSON.stringify(b2Record, null, 2));
  const retiredRefusal = gdd(nonGit, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "retired"]);
  assert.equal(retiredRefusal.code, "constraint_wording_stale", JSON.stringify(retiredRefusal));

  // Unreadable behavior JSON refuses behavior_state_unreadable
  writeFileSync(join(nonGit, `.gdd/behaviors/${b1}.json`), "{broken json");
  const unreadableRefusal = gdd(nonGit, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "unreadable"]);
  assert.equal(unreadableRefusal.code, "behavior_state_unreadable", JSON.stringify(unreadableRefusal));

  // Missing behavior file refuses constraint_wording_stale
  rmSync(join(nonGit, `.gdd/behaviors/${b1}.json`));
  const missingRefusal = gdd(nonGit, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "missing"]);
  assert.equal(missingRefusal.code, "constraint_wording_stale", JSON.stringify(missingRefusal));
});

// verifies: B-951317f9, B-27287810, B-2c90608e, B-0d07c8d5
test("batch --dry-run validates tx transitions, unborn HEAD skips current constraints, and cancelled goals refuse goal_immutable", () => {
  const root = workspace();
  const b1 = capture(root, "Rule one holds.", "src/one.mjs");
  const b2 = capture(root, "Rule two holds.", "src/two.mjs");
  writeSource(root, "src/one.mjs", [b1], "export function one() { return 1; }");
  writeSource(root, "src/two.mjs", [b2], "export function two() { return 2; }");
  commitAll(root, "sources");
  const goalId = startPreservingGoal(root, [b1, b2]);
  const c1 = constraintFor(root, goalId, b1);
  const wReady = gdd(root, ["work", "add", "--goal", goalId, "--title", "Ready work", "--capability", "implement"]).event.payload.node_id;

  const dryIllegal = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", c1, "--subject", wReady, "--kind", "test", "--verdict", "pass", "--summary", "dry illegal", "--dry-run"]);
  assert.equal(dryIllegal.ok, false, JSON.stringify(dryIllegal));
  assert.equal(dryIllegal.code, "illegal_transition", JSON.stringify(dryIllegal));

  // Unborn HEAD git repo (git init with no commits)
  const unborn = fixtureDir("gdd-unborn-head-");
  git(unborn, "init", "-q");
  assert.equal(gdd(unborn, ["init"]).ok, true);
  const bu = capture(unborn, "Unborn rule holds.", "src/u.mjs");
  writeSource(unborn, "src/u.mjs", [bu], "export function u() { return 1; }");
  const uGoal = startPreservingGoal(unborn, [bu]);
  const firstRefresh = gdd(unborn, ["evidence", "record", "--goal", uGoal, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "initial unborn"]);
  assert.equal(firstRefresh.ok, true, JSON.stringify(firstRefresh));
  assert.equal(firstRefresh.node_ids.length, 1);
  assert.equal(gdd(unborn, ["evidence", "record", "--goal", uGoal, "--subject", "SC-0001", "--kind", "independent_review", "--verdict", "pass", "--summary", "intervening"]).ok, true);
  const secondRefresh = gdd(unborn, ["evidence", "record", "--goal", uGoal, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "second unborn"]);
  assert.equal(secondRefresh.ok, true, JSON.stringify(secondRefresh));
  assert.equal(secondRefresh.applied, false);
  assert.deepEqual(secondRefresh.refreshed, []);

  // Cancelled goal with zero stale constraints refuses goal_immutable
  const cancelled = gdd(root, ["goal", "cancel", "--goal", goalId, "--reason", "Testing immutable refusal on zero-stale refresh", "--approved-by", "Rodney Willis"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  const cancelRefresh = gdd(root, ["evidence", "record", "--goal", goalId, "--refresh-preservation", "--kind", "independent_review", "--verdict", "pass", "--summary", "cancelled refresh"]);
  assert.equal(cancelRefresh.ok, false, JSON.stringify(cancelRefresh));
  assert.equal(cancelRefresh.code, "goal_immutable", JSON.stringify(cancelRefresh));
});
