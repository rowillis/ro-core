// Process designer: Rodney Willis
//
// `release accept` accepts every unaccepted goal of a deployed release in one
// step: no approver lists each member's Before you accept and one digest and
// writes nothing; an approver and the current digest accept them all; a stale
// digest, a not-deployed release and a batch refuse and accept none.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fullRunReleaseFixture } from "./legacy-release-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args) {
  preTargetedCloseFixture(root, args);
  args = fullRunReleaseFixture(root, args);
  const result = spawnSync(process.execPath, [controller, "--workspace", root, ...args],
    { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const answer = JSON.parse(result.stdout);
  preTargetedCloseFixture(root, args, answer);
  return answer;
}

function ok(root, args) {
  const result = gdd(root, [...args, "--actor", "tester"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function satisfiedGoal(root, title, { defectFix = false, resolvesOnly = false, afterStart = null } = {}) {
  const resolvesDefect = resolvesOnly ? ok(root, ["behavior", "capture", "--statement", `Fixture behaviour for ${title}.`,
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect"]).behavior_id : null;
  const defect = defectFix ? ok(root, ["behavior", "capture", "--statement", `Fixture behaviour for ${title}.`,
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect"]).behavior_id : null;
  const goalId = ok(root, ["goal", "start", "--title", title,
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests", "--constraint", "no new external dependency",
    ...(defect ? ["--from-defect", defect] : ["--legacy-source", `fixture ${title}`, "--approved-by", "Test Approver"]),
    ...(resolvesDefect ? ["--resolves", resolvesDefect] : []),
    "--input-form", "none|controller fixtures create goals only to drive other commands",
    "--now", "2026-08-04T09:00:00Z"]).goal_id;
  if (afterStart) afterStart(goalId);
  for (const subject of ["SC-0001", "CON-0001"]) {
    ok(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  }
  for (const fixed of [defect, resolvesDefect]) if (fixed) ok(root, ["behavior", "amend", "--behavior", fixed, "--resolves-defect"]);
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  if (goal.certification_required) {
    ok(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"]);
  }
  ok(root, ["goal", "close", "--goal", goalId]);
  return goalId;
}

function fixture() {
  const root = fixtureDir("gdd-release-accept-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const goals = [satisfiedGoal(root, "Ship the rate limiter"), satisfiedGoal(root, "Ship the retry budget")];
  const releaseId = ok(root, ["release", "create", "--name", "Accept probe", ...goals.flatMap((goal) => ["--goal", goal])]).release_id;
  return { root, goals, releaseId };
}

const goalStatus = (root, goalId) => JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8")).status;

// verifies: B-9ad43a09, B-5bd9a1c4
test("release accept refuses a release that is not deployed, naming its status, and writes nothing", () => {
  const { root, goals, releaseId } = fixture();
  const refused = gdd(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis"]);
  assert.equal(refused.code, "release_not_deployed");
  assert.equal(refused.details.status, "planned");
  assert.ok(refused.message.includes(releaseId));
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "satisfied");
});

// verifies: B-9ad43a09, B-5bd9a1c4
test("release accept refuses a batch, naming its kind and status, and writes nothing", () => {
  const { root, goals } = fixture();
  const batchId = ok(root, ["release", "create", "--name", "Accept batch probe", "--kind", "batch", "--goal", goals[0]]).release_id;
  const refused = gdd(root, ["release", "accept", "--release", batchId, "--approved-by", "Rodney Willis"]);
  assert.equal(refused.code, "release_not_deployed");
  assert.equal(refused.details.kind, "batch");
  assert.equal(refused.details.status, "planned");
  assert.ok(refused.message.includes("batch"));
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "satisfied");
});

// verifies: B-9ad43a09, B-67003c84, B-5bd9a1c4
test("release accept lists every member whole with one digest, then accepts all of them, then reports nothing remained", () => {
  const { root, goals, releaseId } = fixture();
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);

  const listed = gdd(root, ["release", "accept", "--release", releaseId]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.applied, false);
  assert.deepEqual(listed.members.map((member) => member.goal_id), goals);
  for (const member of listed.members) assert.ok(member.before_you_accept.text.length > 0 && member.before_you_accept.digest === member.digest);
  assert.match(listed.digest, /^sha256:[0-9a-f]{64}$/);
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "satisfied");

  const stale = gdd(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis", "--reviewed", `sha256:${"0".repeat(64)}`]);
  assert.equal(stale.code, "review_stale");
  assert.deepEqual(stale.details.changed, []);
  assert.equal(stale.details.changed_unknown, true);
  assert.ok(listed.accept.includes(`--member-reviewed ${goals[0]}=${listed.members[0].digest}`));
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "satisfied");

  const accepted = gdd(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis", "--reviewed", listed.digest]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.deepEqual(accepted.accepted, goals);
  for (const goalId of goals) {
    assert.equal(goalStatus(root, goalId), "accepted");
    const events = readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events.at(-1).type, "goal.accepted");
    assert.equal(events.at(-1).payload.approved_by, "Rodney Willis");
  }

  const again = gdd(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis"]);
  assert.equal(again.ok, true);
  assert.equal(again.applied, false);
  assert.deepEqual(again.accepted, []);
});

// verifies: B-67003c84, B-5bd9a1c4
test("release accept without --reviewed accepts and records reviewed null on each member, not a digest the person never gave", () => {
  const { root, goals, releaseId } = fixture();
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);
  const listed = gdd(root, ["release", "accept", "--release", releaseId]);
  const accepted = gdd(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis"]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  for (const goalId of goals) {
    const events = readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events.at(-1).payload.reviewed, null);
  }
  const withDigest = listed.members.map((member) => member.digest);
  assert.equal(withDigest.length, goals.length);
});

// verifies: B-64917d8c, B-879bc4d8
test("goals shows the release and its status for a goal awaiting acceptance", () => {
  const { root, goals, releaseId } = fixture();
  const listed = gdd(root, ["goals"]);
  const row = listed.goals.find((item) => item.id === goals[0]);
  assert.equal(row.release, releaseId);
  assert.equal(row.release_status, "planned");
});

// verifies: B-9ad43a09, B-474faa28
test("release deploy accepts a defect-fix member, naming the approver and the deploy, and leaves other members untouched", () => {
  const root = fixtureDir("gdd-release-accept-defect-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const fix = satisfiedGoal(root, "Fix the retry budget", { defectFix: true });
  const other = satisfiedGoal(root, "Ship the rate limiter");
  const releaseId = ok(root, ["release", "create", "--name", "Defect probe", "--goal", fix, "--goal", other]).release_id;
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  const deployed = ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);
  assert.deepEqual(deployed.defect_fix_accepted.map((item) => item.goal_id), [fix]);
  assert.ok(deployed.defect_fix_accepted[0].before_you_accept.text.length > 0);
  assert.deepEqual(deployed.defect_fix_waiting, []);
  assert.equal(goalStatus(root, fix), "accepted");
  assert.equal(goalStatus(root, other), "satisfied");
  const events = readFileSync(join(root, `.gdd/goals/${fix}/events.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const accepted = events.findLast((event) => event.type === "goal.accepted");
  assert.equal(accepted.payload.approved_by, "Rodney Willis");
  assert.equal(accepted.payload.basis, `release ${releaseId} deployed`);
  assert.equal(accepted.payload.reviewed, deployed.defect_fix_accepted[0].digest);
});

// verifies: B-9ad43a09, B-c66eee6c, B-474faa28
test("release deploy leaves a defect-fix member with an unreviewed proposed outcome satisfied and names it in defect_fix_waiting", () => {
  const root = fixtureDir("gdd-release-accept-waiting-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const fix = satisfiedGoal(root, "Fix the retry budget", { defectFix: true });
  ok(root, ["area", "propose", "--name", "Fixture area", "--slug", "fixture"]);
  ok(root, ["area", "confirm", "--area", "fixture", "--approved-by", "Rodney Willis"]);
  const proposed = gdd(root, ["outcome", "propose", "--goal", fix, "--statement", "Clients see a clear retry budget.", "--area", "fixture", "--actor", "tester"]);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  const releaseId = ok(root, ["release", "create", "--name", "Waiting probe", "--goal", fix]).release_id;
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  const deployed = ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);
  assert.deepEqual(deployed.defect_fix_accepted, []);
  assert.deepEqual(deployed.defect_fix_waiting.map((item) => [item.goal_id, item.reason]), [[fix, "outcome_unreviewed"]]);
  assert.equal(goalStatus(root, fix), "satisfied");
});

// verifies: B-9ad43a09, B-474faa28
test("release deploy accepts a member that is defect-fix only through a --resolves entry, with no origin defect", () => {
  const root = fixtureDir("gdd-release-accept-resolves-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const fix = satisfiedGoal(root, "Fix the retry budget", { resolvesOnly: true });
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${fix}/goal.json`), "utf8"));
  assert.ok(!goal.origin?.defect_behavior_id);
  const releaseId = ok(root, ["release", "create", "--name", "Resolves probe", "--goal", fix]).release_id;
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  const deployed = ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);
  assert.deepEqual(deployed.defect_fix_accepted.map((item) => item.goal_id), [fix]);
  assert.equal(goalStatus(root, fix), "accepted");
});

// verifies: B-9ad43a09
test("goal accept still accepts a goal that is in no release", () => {
  const root = fixtureDir("gdd-release-accept-solo-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const goalId = satisfiedGoal(root, "Ship the rate limiter");
  const accepted = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(goalStatus(root, goalId), "accepted");
});

function deployedFixture() {
  const { root, goals, releaseId } = fixture();
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);
  return { root, goals, releaseId };
}

// verifies: B-9ad43a09, B-5bd9a1c4
test("release accept refuses outcome_unreviewed naming only the members with a proposed outcome, and accepts none", () => {
  const { root, goals, releaseId } = deployedFixture();
  ok(root, ["area", "propose", "--name", "Fixture area", "--slug", "fixture"]);
  ok(root, ["area", "confirm", "--area", "fixture", "--approved-by", "Rodney Willis"]);
  const proposed = gdd(root, ["outcome", "propose", "--goal", goals[1], "--statement", "Clients see a clear retry budget.", "--area", "fixture", "--actor", "tester"]);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  const refused = gdd(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis"]);
  assert.equal(refused.code, "outcome_unreviewed");
  assert.deepEqual(refused.details.goal_ids, [goals[1]]);
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "satisfied");
});

// verifies: B-67003c84, B-5bd9a1c4
test("release accept review_stale names only the members whose lists changed since --member-reviewed", () => {
  const { root, goals, releaseId } = deployedFixture();
  const listed = gdd(root, ["release", "accept", "--release", releaseId]);
  const [first, second] = listed.members;
  const stale = gdd(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis",
    "--reviewed", `sha256:${"0".repeat(64)}`,
    "--member-reviewed", `${first.goal_id}=${first.digest}`,
    "--member-reviewed", `${second.goal_id}=sha256:${"1".repeat(64)}`]);
  assert.equal(stale.code, "review_stale");
  assert.deepEqual(stale.details.changed, [second.goal_id]);
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "satisfied");
});

// verifies: B-67003c84, B-5bd9a1c4
test("release accept refuses --member-reviewed keys naming no single member or digests of the wrong form, and resolves a unique fragment", () => {
  const { root, goals, releaseId } = deployedFixture();
  const listed = gdd(root, ["release", "accept", "--release", releaseId]);
  const [first, second] = listed.members;
  const base = ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis", "--reviewed", `sha256:${"0".repeat(64)}`];
  assert.equal(gdd(root, [...base, "--member-reviewed", `no-such-goal=${first.digest}`]).code, "invalid_value");
  assert.equal(gdd(root, [...base, "--member-reviewed", `${first.goal_id}=nothex`]).code, "invalid_value");
  const fragment = first.goal_id.slice(-12);
  const stale = gdd(root, [...base, "--member-reviewed", `${fragment}=${first.digest}`, "--member-reviewed", `${second.goal_id}=${second.digest}`]);
  assert.equal(stale.code, "review_stale");
  assert.deepEqual(stale.details.changed, []);
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "satisfied");
});

// verifies: B-9ad43a09, B-5bd9a1c4
test("release accept commits each member from fresh state: a finding an earlier member resolves stays resolved on the later one", () => {
  const root = fixtureDir("gdd-release-accept-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  let later = null;
  let findingId = null;
  const first = satisfiedGoal(root, "Ship the rate limiter", { afterStart: (target) => {
    later = satisfiedGoal(root, "Ship the retry budget");
    const added = ok(root, ["finding", "add", "--why", "cosmetic; no criterion depends on it", "--goal", later, "--classification", "defect",
      "--summary", "retry budget log line is noisy", "--non-blocking", "--affects", "SC-0001"]);
    findingId = added.event.payload.node_id;
    ok(root, ["finding", "carry", "--goal", later, "--node", findingId, "--to", target]);
  } });
  const goals = [first, later];
  const releaseId = ok(root, ["release", "create", "--name", "Accept probe", ...goals.flatMap((goal) => ["--goal", goal])]).release_id;
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);
  const accepted = ok(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis"]);
  assert.deepEqual(accepted.accepted, goals);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${later}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === findingId).status, "resolved");
  const events = readFileSync(join(root, `.gdd/goals/${later}/events.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const ids = events.map((event) => event.id);
  assert.equal(new Set(ids).size, ids.length, "event ids are unique");
  assert.equal(goalStatus(root, later), "accepted", events.map((e) => e.id + " " + e.type).join("; "));
});

// verifies: B-9ad43a09, B-474faa28
test("release deploy accepts every defect-fix member even when accepting an earlier one resolves a finding carried from a later one", () => {
  const root = fixtureDir("gdd-release-deploy-carry-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  let later = null;
  const first = satisfiedGoal(root, "Fix the rate limiter", { defectFix: true, afterStart: (target) => {
    later = satisfiedGoal(root, "Fix the retry budget", { defectFix: true });
    const added = ok(root, ["finding", "add", "--why", "cosmetic; no criterion depends on it", "--goal", later, "--classification", "defect",
      "--summary", "retry budget log line is noisy", "--non-blocking", "--affects", "SC-0001"]);
    ok(root, ["finding", "carry", "--goal", later, "--node", added.event.payload.node_id, "--to", target]);
  } });
  const goals = [first, later];
  const releaseId = ok(root, ["release", "create", "--name", "Deploy carry probe", ...goals.flatMap((goal) => ["--goal", goal])]).release_id;
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  const deployed = ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1"]);
  assert.deepEqual(deployed.defect_fix_accepted.map((item) => item.goal_id).sort(), [...goals].sort());
  for (const goalId of goals) assert.equal(goalStatus(root, goalId), "accepted");
});

// verifies: B-9ad43a09, B-474faa28, B-5bd9a1c4
test("release deploy and release accept with an explicit --operation-id accept every member",() => {
  const root = fixtureDir("gdd-release-opid-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  ok(root, ["init"]);
  const fixA = satisfiedGoal(root, "Fix the rate limiter", { defectFix: true });
  const fixB = satisfiedGoal(root, "Fix the retry budget", { defectFix: true });
  const plain = satisfiedGoal(root, "Ship the queue");
  const releaseId = ok(root, ["release", "create", "--name", "Opid probe", ...[fixA, fixB, plain].flatMap((goal) => ["--goal", goal])]).release_id;
  ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
  ok(root, ["release", "ready", "--release", releaseId]);
  const deployed = ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1", "--operation-id", "opid-deploy-1"]);
  assert.deepEqual(deployed.defect_fix_accepted.map((item) => item.goal_id).sort(), [fixA, fixB].sort());
  for (const goalId of [fixA, fixB]) assert.equal(goalStatus(root, goalId), "accepted");
  const accepted = ok(root, ["release", "accept", "--release", releaseId, "--approved-by", "Rodney Willis", "--operation-id", "opid-accept-1"]);
  assert.deepEqual(accepted.accepted, [plain]);
  assert.equal(goalStatus(root, plain), "accepted");
});

// verifies: B-9ad43a09, B-474faa28, B-5bd9a1c4
test("release deploy and release accept with an explicit --operation-id accept every member when a carried finding is resolved by an earlier one", () => {
  const run = (prefix, defectFix) => {
    const root = fixtureDir(prefix);
    spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
    ok(root, ["init"]);
    let later = null;
    const first = satisfiedGoal(root, defectFix ? "Fix the rate limiter" : "Ship the rate limiter", { defectFix, afterStart: (target) => {
      later = satisfiedGoal(root, defectFix ? "Fix the retry budget" : "Ship the retry budget", { defectFix });
      const added = ok(root, ["finding", "add", "--why", "cosmetic; no criterion depends on it", "--goal", later, "--classification", "defect",
        "--summary", "retry budget log line is noisy", "--non-blocking", "--affects", "SC-0001"]);
      ok(root, ["finding", "carry", "--goal", later, "--node", added.event.payload.node_id, "--to", target]);
    } });
    const goals = [first, later];
    const releaseId = ok(root, ["release", "create", "--name", "Opid carry probe", ...goals.flatMap((goal) => ["--goal", goal])]).release_id;
    ok(root, ["release", "verify", "--release", releaseId, "--summary", "Fixture full suite observed"]);
    ok(root, ["release", "ready", "--release", releaseId]);
    const deployed = ok(root, ["release", "deploy", "--release", releaseId, "--approved-by", "Rodney Willis", "--record-deployment", "--reference", "run-1", "--operation-id", "opid-carry-deploy"]);
    return { root, goals, releaseId, deployed };
  };
  const d = run("gdd-opid-deploy-carry-", true);
  assert.deepEqual(d.deployed.defect_fix_accepted.map((item) => item.goal_id).sort(), [...d.goals].sort());
  for (const goalId of d.goals) assert.equal(goalStatus(d.root, goalId), "accepted");
  const a = run("gdd-opid-accept-carry-", false);
  const accepted = ok(a.root, ["release", "accept", "--release", a.releaseId, "--approved-by", "Rodney Willis", "--operation-id", "opid-carry-accept"]);
  assert.deepEqual(accepted.accepted, a.goals);
  for (const goalId of a.goals) assert.equal(goalStatus(a.root, goalId), "accepted");
});
