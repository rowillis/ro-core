// Process designer: Rodney Willis
//
// Coverage for human-arbitrated acceptance: a person accepts, always, and a
// goal written before the authority field was retired still behaves that way.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|acceptance fixtures create goals only to accept them"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];

/**
 * These goals exist to test acceptance, not the root check or certification.
 * A bare "goal start" gets the cheapest valid root (--from-defect, freshly
 * minted per call — several tests satisfy more than one goal per workspace,
 * and a shared defect would refuse no_defect on the second once the first
 * goal's close resolved it). A "goal close" call gets that defect resolved
 * and a manual certification pass recorded first, whether or not the close
 * itself is expected to succeed — otherwise a test expecting a different
 * refusal (e.g. retire_not_completed) would see completion_not_satisfied
 * instead, since the completion audit runs before the retires/overlap checks.
 */
const fixtureDefectCounters = new Map();
function fixtureDefectBehavior(workspace) {
  const count = (fixtureDefectCounters.get(workspace) || 0) + 1;
  fixtureDefectCounters.set(workspace, count);
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour ${count} for tests that need a --from-defect root.`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

function satisfyCertificationCloseChecks(workspace, goalId, now) {
  const goal = JSON.parse(readFileSync(join(workspace, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const defectId = goal.origin?.defect_behavior_id;
  if (defectId) {
    const behavior = JSON.parse(readFileSync(join(workspace, `.gdd/behaviors/${defectId}.json`), "utf8"));
    if (behavior.defect) gdd(workspace, ["behavior", "amend", "--behavior", defectId, "--resolves-defect"], { now });
  }
  if (goal.certification_required) {
    gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"], { now });
  }
}

function gdd(workspace, args, { now = "2026-08-23T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  let finalArgs = args;
  if ((args[0] === "goal" && args[1] === "start") || (args[0] === "idea" && args[1] === "to-goal")) {
    if (!args.some((flag) => ROOT_FLAGS.includes(flag))) {
      finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(workspace)];
    }
  } else if (args[0] === "goal" && args[1] === "close") {
    satisfyCertificationCloseChecks(workspace, args[args.indexOf("--goal") + 1], now);
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-accept-");
  gdd(root, ["init"]);
  return root;
}

/** Drive a goal to `satisfied` through the ordinary loop. */
function satisfyGoal(root, slug) {
  const created = gdd(root, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint"]);
  assert.equal(created.ok, true, JSON.stringify(created));
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "the endpoint answered in the suite"]);
  assert.equal(gdd(root, ["goal", "close", "--goal", created.goal_id]).ok, true);
  return created.goal_id;
}

// verifies: B-80fe525c, B-9ad43a09
test("a goal written before the authority field was retired still requires a person", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "legacy-authority");

  // Rewrite the snapshot the way every goal created before this change looks,
  // including the value that used to exempt acceptance from naming anyone.
  const path = join(root, ".gdd", "goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  goal.authority.final_acceptance = "human";
  writeFileSync(path, JSON.stringify(goal, null, 2));
  assert.equal(gdd(root, ["audit", "--goal", goalId]).goals[0].checks
    .find((check) => check.id === "graph_integrity").passed, true, "a legacy snapshot must still validate");

  assert.equal(gdd(root, ["goal", "accept", "--goal", goalId]).code, "human_authorization_required");
  const accepted = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.event.payload.approved_by, "Rodney Willis");

  // The same holds for the other value the schema still permits.
  const second = satisfyGoal(root, "legacy-computed");
  const secondPath = join(root, ".gdd", "goals", second, "goal.json");
  const secondGoal = JSON.parse(readFileSync(secondPath, "utf8"));
  secondGoal.authority.final_acceptance = "computed";
  writeFileSync(secondPath, JSON.stringify(secondGoal, null, 2));
  assert.equal(gdd(root, ["goal", "accept", "--goal", second]).code, "human_authorization_required");
});

// verifies: B-80fe525c, B-9ad43a09
test("a goal created now carries no final_acceptance and still requires a person", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "no-authority-field");

  const goal = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  assert.equal("final_acceptance" in goal.authority, false, "the retired field must not be written");
  assert.deepEqual(Object.keys(goal.authority).sort(), ["autonomous_repairs", "preauthorized_actions", "scope_change"]);

  assert.equal(gdd(root, ["goal", "accept", "--goal", goalId]).code, "human_authorization_required");
  assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]).ok, true);
});

// verifies: B-80fe525c
test("the removed --final-acceptance flag is named rather than ignored", () => {
  const root = workspace();
  // Every other unknown flag is accepted in silence, so a removed one that an
  // adopter is still scripting has to say so or it becomes a silent no-op.
  const refused = gdd(root, ["goal", "start", "--title", "Legacy invocation", "--slug", "legacy-call",
    "--outcome", "An adopter script still passes the old flag",
    "--success", "it is told the flag went away", "--final-acceptance", "human"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "removed_flag");
  assert.match(refused.message, /--approved-by/);
});

// verifies: B-80fe525c
test("goal.md no longer renders a field that means nothing", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "projection-goal");
  const projection = readFileSync(join(root, ".gdd", "goals", goalId, "goal.md"), "utf8");
  assert.equal(projection.includes("Final acceptance"), false);
  // The rest of the authority table is untouched.
  assert.ok(projection.includes("Autonomous repairs"));
  assert.ok(projection.includes("Scope change"));
});

// verifies: B-c90c9fc0
test("next advertises voluntary acceptance without ending the coordinating session", () => {
  const root = workspace();
  const waiting = satisfyGoal(root, "waiting-goal");

  const asked = gdd(root, ["next", "--goal", waiting]);
  assert.equal(asked.action, "none");
  assert.equal(asked.acceptance_available, true);
  assert.equal(asked.session.end, false);
  assert.equal(asked.human_authorization_required, false);
  assert.match(asked.reason, /voluntary named acceptance/);
  // No agent may take this action, so it names no capability and no role.
  assert.equal(asked.capability, null);
  assert.equal(asked.role, null);
  assert.deepEqual(asked.ladder, []);
  assert.equal(asked.run, null);
  assert.equal(asked.session.end, false);

  assert.equal(gdd(root, ["goal", "accept", "--goal", waiting, "--approved-by", "Rodney Willis"]).ok, true);
  const accepted = gdd(root, ["next", "--goal", waiting]);
  assert.equal(accepted.action, "none");
  assert.equal(accepted.human_authorization_required, false);
  assert.equal(accepted.session.end, false);

  const refused = satisfyGoal(root, "refused-goal");
  gdd(root, ["goal", "cancel", "--goal", refused, "--approved-by", "Rodney Willis", "--reason", "not wanted"]);
  const cancelled = gdd(root, ["next", "--goal", refused]);
  assert.equal(cancelled.action, "none");
  assert.equal(cancelled.session.end, false);

  const paused = gdd(root, ["goal", "start", "--title", "paused thing", "--slug", "paused-goal",
    "--outcome", "An outcome that is observable", "--success", "it responds"]);
  gdd(root, ["goal", "pause", "--goal", paused.goal_id]);
  const pausedNext = gdd(root, ["next", "--goal", paused.goal_id]);
  assert.equal(pausedNext.action, "none");
  assert.equal(pausedNext.session.end, false);

  // The criterion names migrated too, and nothing else in the suite has one.
  const imported = gdd(root, ["goal", "start", "--legacy-source", "project/releases/release-9", "--approved-by", "Test Approver",
    "--legacy-status", "migrated", "--title", "legacy thing", "--slug", "legacy-next",
    "--outcome", "The legacy release is represented in canonical state",
    "--success", "Its history is readable"]);
  assert.equal(imported.ok, true, JSON.stringify(imported));
  const migrated = gdd(root, ["next", "--goal", imported.goal_id]);
  assert.equal(migrated.action, "none");
  assert.equal(migrated.human_authorization_required, false);
});

// verifies: B-64917d8c
test("goals lists what is awaiting judgement by default and flags each row", () => {
  const root = workspace();
  const first = satisfyGoal(root, "queue-one");
  const second = satisfyGoal(root, "queue-two");
  const done = satisfyGoal(root, "queue-done");
  gdd(root, ["goal", "accept", "--goal", done, "--approved-by", "Rodney Willis"]);
  const live = gdd(root, ["goal", "start", "--title", "still going", "--slug", "queue-live",
    "--outcome", "An outcome that is observable", "--success", "it responds"]);

  const listed = gdd(root, ["goals"]).goals;
  const ids = listed.map((row) => row.id).sort();
  // Satisfied goals are owed a decision, so they are in flight to a person even
  // though the loop is done with them. Accepted ones are finished.
  assert.deepEqual(ids, [first, second, live.goal_id].sort());
  assert.deepEqual(
    listed.filter((row) => row.awaiting_judgement).map((row) => row.id).sort(),
    [first, second].sort(),
  );
  assert.equal(listed.find((row) => row.id === live.goal_id).awaiting_judgement, undefined);

  // --history still adds the genuinely finished rather than replacing the default.
  assert.equal(gdd(root, ["goals", "--history"]).goals.length, 4);
});

// verifies: B-79881a88
test("the autonomous path to satisfied is unchanged, and a waiting goal can still be worked on", () => {
  const root = workspace();
  // satisfyGoal drives start -> work -> evidence -> close with no approver
  // anywhere. If this slice had put a human step before satisfied, it would fail.
  const goalId = satisfyGoal(root, "autonomous-goal");
  assert.equal(gdd(root, ["audit", "--goal", goalId]).goals[0].status, "satisfied");

  // A finding can be raised and resolved while it waits.
  const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect",
    "--summary", "the health endpoint answers but reports a stale queue depth"]);
  assert.equal(finding.ok, true);
  assert.equal(gdd(root, ["finding", "resolve", "--goal", goalId, "--node", finding.event.payload.node_id,
    "--resolution", "the depth is read after the drain rather than before"]).ok, true);

  // And a criterion can be amended, which legitimately reopens the goal: the
  // amended claim needs evidence the old wording never proved.
  const amended = gdd(root, ["goal", "amend", "--goal", goalId, "--approved-by", "Rodney Willis",
    "--amend-success", "SC-0001=The endpoint responds and reports the live queue depth"]);
  assert.equal(amended.ok, true);
  assert.equal(gdd(root, ["audit", "--goal", goalId]).goals[0].status, "active");
});

// verifies: B-28031a31
test("an evaluation recorded with --question counts toward the portfolio it informs", () => {
  const root = workspace();
  gdd(root, ["idea", "capture", "--title", "probe idea", "--slug", "probe-idea",
    "--need", "Something needs doing and nobody can say what yet"]);
  gdd(root, ["idea", "evaluate", "--idea", "probe-idea", "--focus", "first look",
    "--dimension", "value|supported|it is worth doing", "--recommendation", "continue",
    "--summary", "worth continuing", "--question", "what happens at scale?"]);

  const [idea] = gdd(root, ["ideas"]).ideas;
  assert.notEqual(idea.confidence, "Unassessed", "the evaluation orphaned itself from its own portfolio");
  assert.equal(idea.confidence, "High");
  assert.equal(idea.next_action, "Plan");
  assert.equal(idea.open_questions, 1);

  // A later refine that changes the need still supersedes it — that filter is
  // doing its job; orphaning an evaluation with its own questions was not.
  gdd(root, ["idea", "refine", "--idea", "probe-idea", "--need", "A materially different need, restated"]);
  assert.equal(gdd(root, ["ideas"]).ideas[0].confidence, "Unassessed");
});

// verifies: B-d5e97540
test("a retires promise can be withdrawn, so a mis-specified binding does not wedge a goal", () => {
  const root = workspace();
  // A behaviour that exists before the goal, so the goal can promise to retire it.
  const behaviourId = gdd(root, ["behavior", "capture",
    "--statement", "The importer accepts a header row and skips it",
    "--applies-to", "lib/import.mjs"]).behavior_id;
  // A second, real behaviour this goal never promises to retire, so the
  // "not promised" case below resolves through the catalog (unlike a
  // nonexistent id, which would refuse no_such_behavior first) and actually
  // reaches the unknown_retires_promise guard.
  const otherBehaviourId = gdd(root, ["behavior", "capture",
    "--statement", "The exporter writes a trailer row after the last record",
    "--applies-to", "lib/export.mjs"]).behavior_id;

  const created = gdd(root, ["goal", "start", "--title", "importer rework", "--slug", "importer-rework",
    "--outcome", "The importer reads the newer format without losing the older one",
    "--success", "Both formats round-trip", "--retires", behaviourId]);
  assert.equal(created.ok, true, JSON.stringify(created));
  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "both formats round-trip in the suite"]);

  // The promise blocks the close while the behaviour is still active.
  const blocked = gdd(root, ["goal", "close", "--goal", created.goal_id]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "retire_not_completed");

  // Withdrawing loosens the obligation, so it needs a person.
  const unapproved = gdd(root, ["goal", "amend", "--goal", created.goal_id, "--withdraw-retires", behaviourId]);
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.code, "human_authorization_required");

  // And it must actually be a promise this goal made -- refusing
  // unknown_retires_promise, not merely failing because the id is unknown to
  // the catalog at all.
  const notPromised = gdd(root, ["goal", "amend", "--goal", created.goal_id,
    "--approved-by", "Rodney Willis", "--withdraw-retires", otherBehaviourId]);
  assert.equal(notPromised.ok, false);
  assert.equal(notPromised.code, "unknown_retires_promise", JSON.stringify(notPromised));
  assert.deepEqual(
    JSON.parse(readFileSync(join(root, `.gdd/goals/${created.goal_id}/goal.json`), "utf8")).retires,
    [behaviourId],
    "the real promise must survive a refused withdrawal of an unrelated behaviour");

  const withdrawn = gdd(root, ["goal", "amend", "--goal", created.goal_id,
    "--approved-by", "Rodney Willis", "--withdraw-retires", behaviourId]);
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  assert.deepEqual(withdrawn.event.payload.withdrawn_retires, [behaviourId]);

  // Withdrawing does not retire anything — it says this goal no longer promises to.
  assert.equal(gdd(root, ["behaviors", "--behavior", behaviourId, "--status", "active"]).count, 1);

  // Amending reopened the goal, so the criterion needs its evidence again.
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "both formats round-trip in the suite"]);
  const closed = gdd(root, ["goal", "close", "--goal", created.goal_id]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
});

// verifies: B-d5e97540
test("--withdraw-retires matches the promise list before the catalog, so a promised behaviour with no record can still be withdrawn", () => {
  const root = workspace();
  const behaviourId = gdd(root, ["behavior", "capture",
    "--statement", "The exporter writes a trailer row after the last record",
    "--applies-to", "lib/export.mjs"]).behavior_id;
  const created = gdd(root, ["goal", "start", "--title", "exporter rework retires", "--slug", "exporter-rework-retires",
    "--outcome", "The exporter always writes a trailer row",
    "--success", "every export ends with a trailer row", "--retires", behaviourId]);
  assert.equal(created.ok, true, JSON.stringify(created));

  // Behaviours are working-tree files; an unmerged branch takes one with it.
  // A goal that promised to retire an id whose record is gone must still be
  // able to withdraw the promise, so the match happens against goal.retires
  // itself before it is ever resolved against the catalog.
  rmSync(join(root, ".gdd/behaviors", `${behaviourId}.json`));

  const withdrawn = gdd(root, ["goal", "amend", "--goal", created.goal_id,
    "--approved-by", "Rodney Willis", "--withdraw-retires", behaviourId]);
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  assert.deepEqual(withdrawn.event.payload.withdrawn_retires, [behaviourId]);
});

/** Write one section of a plan document, replacing whatever placeholder is there. */
function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  const placeholder = new RegExp(`(## ${heading}\\n\\n)_Not drafted yet[^_]*_`);
  assert.match(text, placeholder);
  writeFileSync(path, text.replace(placeholder, `$1${body}`), "utf8");
}

// verifies: B-4e10433c, B-888543cc
test("a resolves promise can be withdrawn, so a mis-specified defect binding does not wedge a goal", () => {
  const root = workspace();
  // Plan-rooted, so the withdrawal is meaningful: origin carries no
  // defect_behavior_id of its own for from_defect_resolution to fall back to
  // once the promise is gone, unlike a --from-defect root, where B-d4cdeb49
  // means the goal still owes its own root's defect no matter what --resolves
  // says.
  const behaviourId = gdd(root, ["behavior", "capture",
    "--statement", "The importer accepts a header row and skips it",
    "--applies-to", "lib/import.mjs", "--defect", "the header row is left in the output"]).behavior_id;
  const plan = gdd(root, ["plan", "new", "--name", "importer rework resolves", "--concept", "x"]);
  const planPath = join(root, plan.plan);
  draft(planPath, "Workflows", "x");
  draft(planPath, "Specifications", "x");

  const created = gdd(root, ["goal", "start", "--title", "importer rework resolves", "--slug", "importer-rework-resolves",
    "--outcome", "The importer reads the newer format without losing the older one",
    "--success", "Both formats round-trip", ...FIXTURE_NONE, "--from-plan", plan.plan, "--resolves", behaviourId]);
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.deepEqual(created.goal.resolves, [behaviourId]);
  assert.equal(created.goal.origin.defect_behavior_id, undefined, "a plan root names no defect of its own");

  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "both formats round-trip in the suite"]);

  // The promise blocks the close while the named behaviour is still active
  // and carries a defect.
  const blocked = gdd(root, ["goal", "close", "--goal", created.goal_id]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "completion_not_satisfied");

  // Withdrawing loosens the obligation, so it needs a person.
  const unapproved = gdd(root, ["goal", "amend", "--goal", created.goal_id, "--withdraw-resolves", behaviourId]);
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.code, "human_authorization_required");

  // And it must actually be a promise this goal made.
  const notPromised = gdd(root, ["goal", "amend", "--goal", created.goal_id,
    "--approved-by", "Rodney Willis", "--withdraw-resolves", "B-00000000"]);
  assert.equal(notPromised.ok, false);

  const withdrawn = gdd(root, ["goal", "amend", "--goal", created.goal_id,
    "--approved-by", "Rodney Willis", "--withdraw-resolves", behaviourId]);
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  assert.deepEqual(withdrawn.event.payload.withdrawn_resolves, [behaviourId]);

  // Withdrawing does not resolve anything — it says this goal no longer promises to.
  assert.equal(gdd(root, ["behaviors", "--behavior", behaviourId, "--status", "active"]).count, 1);
  assert.ok(JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${behaviourId}.json`), "utf8")).defect,
    "the defect itself is untouched by withdrawal");

  const afterWithdraw = JSON.parse(readFileSync(join(root, `.gdd/goals/${created.goal_id}/goal.json`), "utf8"));
  assert.equal(afterWithdraw.resolves, undefined);

  // Amending reopened the goal, so the criterion needs its evidence again.
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "both formats round-trip in the suite"]);
  const closed = gdd(root, ["goal", "close", "--goal", created.goal_id]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
});

// verifies: B-888543cc
test("--withdraw-resolves matches the promise list before the catalog, so a promised behaviour with no record can still be withdrawn", () => {
  const root = workspace();
  const behaviourId = gdd(root, ["behavior", "capture",
    "--statement", "The exporter writes a trailer row after the last record",
    "--applies-to", "lib/export.mjs", "--defect", "the trailer row is missing"]).behavior_id;
  const plan = gdd(root, ["plan", "new", "--name", "exporter rework resolves", "--concept", "x"]);
  const planPath = join(root, plan.plan);
  draft(planPath, "Workflows", "x");
  draft(planPath, "Specifications", "x");
  const created = gdd(root, ["goal", "start", "--title", "exporter rework resolves", "--slug", "exporter-rework-resolves",
    "--outcome", "The exporter always writes a trailer row",
    "--success", "every export ends with a trailer row", ...FIXTURE_NONE, "--from-plan", plan.plan, "--resolves", behaviourId]);
  assert.equal(created.ok, true, JSON.stringify(created));

  // Behaviours are working-tree files; an unmerged branch takes one with it.
  // A goal that inherited a --resolves id whose record is gone must still be
  // able to withdraw the promise, so the match happens against goal.resolves
  // itself before it is ever resolved against the catalog.
  rmSync(join(root, ".gdd/behaviors", `${behaviourId}.json`));

  const withdrawn = gdd(root, ["goal", "amend", "--goal", created.goal_id,
    "--approved-by", "Rodney Willis", "--withdraw-resolves", behaviourId]);
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  assert.deepEqual(withdrawn.event.payload.withdrawn_resolves, [behaviourId]);
});
