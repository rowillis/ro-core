// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { FIXTURE_NONE, controller, processRoot, gdd, workspace, GOAL, IDEA, IDEA_NOW, fixtureDefectBehavior, startGoal, satisfyCertificationCloseChecks, findingNode, twoRoundFixture } from "./gdd-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { FINDING_CLASSIFICATIONS, NODE_KINDS, SEQUENCE_PREFIXES } from "../lib/transitions.mjs";
import { allocateId, fingerprint, loadEvents, nextEventId, stable, utcNow } from "../lib/core.mjs";
import { fileURLToPath } from "node:url";

// verifies: B-6555965c
test("every declared node type carries its own transition table", () => {
  for (const [type, kind] of Object.entries(NODE_KINDS)) {
    assert.ok(kind.transitions, `${type} declares no table and would borrow the claim table's routes`);
    assert.ok(
      Object.keys(kind.transitions).includes(kind.initial),
      `${type} is created in ${kind.initial}, which its own table has no row for`,
    );
  }
});

// verifies: B-0c34c82c
test("a status change cannot move evidence out from under its criterion", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "integration suite asserts the limit"]);
  const covered = gdd(root, ["audit"]).goals[0].checks.find((item) => item.id === "criterion_evidence");
  assert.equal(covered.passed, true);

  const refused = gdd(root, ["node", "status", "--node", "EVD-0001", "--to", "failed"]);
  assert.equal(refused.ok, false, "evidence is a record of a check that ran, not a lifecycle to move");
  assert.equal(refused.code, "wrong_command");

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === "EVD-0001").status, "verified");
  const still = gdd(root, ["audit"]).goals[0].checks.find((item) => item.id === "criterion_evidence");
  assert.equal(still.passed, true, "the criterion keeps its coverage");
});

// verifies: B-f03835e5
test("a goal with no work is told to decompose rather than to verify what nobody built", () => {
  const root = workspace();
  startGoal(root);

  // A goal converted from a plan arrives with criteria and no work at all.
  assert.equal(gdd(root, ["next"]).action, "decompose_work");
  assert.equal(gdd(root, ["next"]).capability, "plan");

  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  assert.equal(gdd(root, ["next"]).action, "execute_work");

  // Once the work is finished the uncovered criterion is the real answer again.
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001"]);
  assert.equal(gdd(root, ["next"]).action, "produce_evidence");
});

// verifies: B-b42083b5
test("a name that normalizes to nothing mints a neutral identifier", () => {
  const root = workspace();
  const idea = gdd(root, ["idea", "capture", "--title", "???", "--need", "a punctuation-only title still needs an identifier"], IDEA_NOW);
  assert.equal(idea.idea_id, "IDEA-2026-08-untitled");
  const plan = gdd(root, ["plan", "new", "--name", "!!!", "--concept", "a plan whose name normalizes to nothing"], IDEA_NOW);
  assert.equal(plan.plan, ".gdd/plans/2026-08-untitled.md");
});

// verifies: B-fa94bf3e
test("amending a live goal to tighten authority needs no approver, and anything else does", () => {
  const root = workspace();
  startGoal(root);

  // The case the carve-out exists for: declaring a late trigger on live work.
  const trigger = gdd(root, ["goal", "amend", "--trigger", "destructive_or_irreversible_effect"]);
  assert.equal(trigger.ok, true, JSON.stringify(trigger));
  assert.equal(trigger.event.payload.tightened_without_approval, true);
  assert.equal(trigger.event.payload.approved_by, undefined);

  // Raising the risk level is tightening too.
  assert.equal(gdd(root, ["goal", "amend", "--risk", "medium"]).ok, true);

  // Lowering it is not, whatever else the command carries.
  assert.equal(gdd(root, ["goal", "amend", "--risk", "lightweight"]).code, "human_authorization_required");

  // Neither is touching anything outside the tightening set, even alongside a
  // trigger: the carve-out is all-or-nothing over the flags the command names.
  assert.equal(gdd(root, ["goal", "amend", "--success", "an extra criterion"]).code, "human_authorization_required");
  assert.equal(gdd(root, ["goal", "amend", "--trigger", "risk_acceptance_or_control_waiver",
    "--success", "another criterion"]).code, "human_authorization_required");

  // With an approver, the same amend goes through.
  assert.equal(gdd(root, ["goal", "amend", "--success", "an extra criterion", "--approved-by", "rodney"]).ok, true);
});

// verifies: B-fa94bf3e
test("a goal that has been satisfied is gated even for an amend that would otherwise tighten", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, GOAL);
  const closedGoal = gdd(root, ["goal", "close"]);
  assert.equal(closedGoal.ok, true, JSON.stringify(closedGoal));

  // Re-opening the audit of a finished goal withdraws a completion someone may
  // have signed off, so the carve-out does not reach it.
  assert.equal(gdd(root, ["goal", "amend", "--trigger", "destructive_or_irreversible_effect"]).code,
    "human_authorization_required");
});

// verifies: B-1759feac
test("waiving work is the only work transition that demands a person", () => {
  const root = workspace();
  startGoal(root);
  for (const title of ["Block me", "Fail me", "Finish me", "Waive me"]) {
    gdd(root, ["work", "add", "--title", title, "--satisfies", "SC-0001"]);
  }

  // Blocking, failing, and finishing work are ordinary moves.
  assert.equal(gdd(root, ["work", "block", "--node", "WORK-0001"]).ok, true);
  gdd(root, ["work", "start", "--node", "WORK-0002"]);
  assert.equal(gdd(root, ["work", "fail", "--node", "WORK-0002"]).ok, true);
  gdd(root, ["work", "start", "--node", "WORK-0003"]);
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0003"]).ok, true);

  // Waiving asserts the work will never be done and the goal closes anyway, so
  // it is the one that names a person and says why.
  gdd(root, ["work", "block", "--node", "WORK-0004"]);
  assert.equal(gdd(root, ["work", "waive", "--node", "WORK-0004", "--reason", "covered elsewhere"]).code,
    "human_authorization_required");
  assert.equal(gdd(root, ["work", "waive", "--node", "WORK-0004", "--approved-by", "rodney"]).code,
    "missing_argument");
  const waived = gdd(root, ["work", "waive", "--node", "WORK-0004",
    "--approved-by", "rodney", "--reason", "covered elsewhere"]);
  assert.equal(waived.ok, true, JSON.stringify(waived));
  assert.equal(waived.event.payload.approved_by, "rodney");
});

// verifies: B-e1c1be9d
test("retry counts up to the limit and refuses the attempt past it", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Flaky integration", "--satisfies", "SC-0001", "--retry-limit", "2"]);

  // Each retry follows a real attempt. Two identical `work retry` commands in a
  // row are one operation replayed, not two retries, so the cycle has to run
  // the way it actually runs.
  const attempt = () => {
    gdd(root, ["work", "start", "--node", "WORK-0001"]);
    gdd(root, ["work", "fail", "--node", "WORK-0001"]);
    return gdd(root, ["work", "retry", "--node", "WORK-0001"]);
  };
  const first = attempt();
  assert.equal(first.event.payload.retry_count, 1);
  assert.equal(first.event.payload.retry_limit, 2);
  const second = attempt();
  assert.equal(second.event.payload.retry_count, 2);

  // The refusal reports the count as it stands, not the attempt that was
  // refused: an off-by-one here silently grants an extra attempt.
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["work", "fail", "--node", "WORK-0001"]);
  const exhausted = gdd(root, ["work", "retry", "--node", "WORK-0001"]);
  assert.equal(exhausted.code, "retry_exhausted");
  assert.equal(exhausted.details.retry_count, 2);
  assert.equal(exhausted.details.retry_limit, 2);

  // A refused retry changes nothing: the item stays where the failure left it
  // and the count does not move, so the refusal cannot be walked past by
  // running the command again.
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((item) => item.id === "WORK-0001");
  assert.equal(node.status, "failed");
  assert.equal(node.attributes.retry_count, 2);
});

// verifies: B-80fe525c
test("accepting requires satisfied first, and always names a person whatever the authority says", () => {
  const root = workspace();
  startGoal(root);

  // Acceptance is the step after completion, not a way to reach it.
  assert.equal(gdd(root, ["goal", "accept"]).code, "not_satisfied");

  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, GOAL);
  assert.equal(gdd(root, ["goal", "close"]).ok, true);

  // `computed` is this goal's authority, and it still refuses without a person.
  // satisfied is only as good as the criteria were; whether the outcome is
  // wanted is a judgement no predicate can make.
  assert.equal(gdd(root, ["goal", "accept"]).code, "human_authorization_required");
  const accepted = gdd(root, ["goal", "accept", "--approved-by", "rodney"]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.event.payload.approved_by, "rodney");

  // The flag that used to ask for a person is gone, and says so rather than
  // being accepted in silence the way any other unknown flag would be.
  const removed = gdd(root, ["goal", "start", "--title", "Legacy invocation",
    "--outcome", "An adopter script still passes the old flag",
    "--success", "it is told the flag went away", "--final-acceptance", "human"]);
  assert.equal(removed.ok, false);
  assert.equal(removed.code, "removed_flag");

  const second = workspace();
  gdd(second, ["goal", "start", "--title", "Signed off by hand",
    "--outcome", "The result is accepted by a person rather than computed",
    "--success", "a person accepts the result",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(second)], { now: "2026-08-04T09:00:00Z" });
  gdd(second, ["evidence", "record", "--goal", "signed-off", "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "a person accepted it", "--reference", "test/accept"]);
  satisfyCertificationCloseChecks(second, "GOAL-2026-08-signed-off-by-hand");
  assert.equal(gdd(second, ["goal", "close", "--goal", "signed-off"]).ok, true);
  assert.equal(gdd(second, ["goal", "accept", "--goal", "signed-off"]).code, "human_authorization_required");
  const signed = gdd(second, ["goal", "accept", "--goal", "signed-off", "--approved-by", "rodney"]);
  assert.equal(signed.ok, true);
  assert.equal(signed.event.payload.approved_by, "rodney");
});

// verifies: B-9ab45bae
test("every work command refuses a node that is not a work item", () => {
  const root = workspace();
  startGoal(root);

  // Every work command answers a non-work-item the same way. supersede and
  // waive were the two exceptions: supersede retired a success criterion
  // outright, which goal amend --retire-constraint exists to do under an
  // approver, and waive was stopped only by the target's own table.
  for (const command of ["start", "done", "block", "unblock", "fail", "retry", "supersede"]) {
    const refused = gdd(root, ["work", command, "--node", "SC-0001"]);
    assert.equal(refused.code, "wrong_node_type", `work ${command} accepted a success criterion`);
  }
  assert.equal(gdd(root, ["work", "waive", "--node", "SC-0001",
    "--approved-by", "rodney", "--reason", "x"]).code, "wrong_node_type");

  // The guard refuses the wrong type, not the command: a real work item still
  // supersedes.
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  assert.equal(gdd(root, ["work", "supersede", "--node", "WORK-0001"]).ok, true);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === "SC-0001").status, "pending");
});

// verifies: B-dd61f87b
test("every node-kind prefix is seeded or counted lazily, and neither path reissues an identifier", () => {
  // SEQUENCE_PREFIXES seeds next_sequences when a goal is created. A prefix
  // absent from it is not a gap: allocateId supplies the counter on first use
  // and the graph schema allows the extra key. SC and CON are both.
  const lazy = Object.values(NODE_KINDS)
    .map((kind) => kind.prefix)
    .filter((prefix) => prefix && !SEQUENCE_PREFIXES.includes(prefix));
  assert.deepEqual(lazy.sort(), ["CON", "SC"]);

  // What has to hold on both paths: never hand out an identifier already in
  // use, whether the counter was seeded, missing, or left behind.
  const seeded = { WORK: 3 };
  assert.equal(allocateId(seeded, "WORK", ["WORK-0001", "WORK-0002"]), "WORK-0003");
  assert.equal(seeded.WORK, 4);

  const missing = {};
  assert.equal(allocateId(missing, "SC", ["SC-0001", "SC-0002"]), "SC-0003");
  assert.equal(missing.SC, 4);

  const behind = { WORK: 2 };
  assert.equal(allocateId(behind, "WORK", ["WORK-0001", "WORK-0007"]), "WORK-0008");

  // A goal created through the controller seeds exactly the listed prefixes,
  // and picks up SC and CON as its criteria and constraints are allocated.
  const root = workspace();
  startGoal(root);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  for (const prefix of SEQUENCE_PREFIXES) {
    assert.ok(Number.isInteger(graph.next_sequences[prefix]), `${prefix} was not seeded`);
  }
  assert.ok(Number.isInteger(graph.next_sequences.SC), "SC was never counted");
  assert.ok(Number.isInteger(graph.next_sequences.CON), "CON was never counted");
});

// verifies: B-63d3fc87
test("allocateId never hands out an identifier already in use", () => {
  // Seeded, missing, and behind are the three states a counter can be in, and
  // the identifiers already present decide the answer in all of them.
  const seeded = { WORK: 3 };
  assert.equal(allocateId(seeded, "WORK", ["WORK-0001", "WORK-0002"]), "WORK-0003");
  assert.equal(seeded.WORK, 4);

  const missing = {};
  assert.equal(allocateId(missing, "SC", ["SC-0001"]), "SC-0002");

  const behind = { WORK: 2 };
  assert.equal(allocateId(behind, "WORK", ["WORK-0001", "WORK-0009"]), "WORK-0010");

  // Identifiers under other prefixes, and ones that do not parse, are ignored
  // rather than counted.
  assert.equal(allocateId({}, "WORK", ["EVD-0007", "WORK-abc", "WORK-0002"]), "WORK-0003");
});

// verifies: B-c50b9125
test("nextEventId is one past the highest event number it can read", () => {
  assert.equal(nextEventId([]), "EVT-000001");
  assert.equal(nextEventId([{ id: "EVT-000001" }, { id: "EVT-000004" }]), "EVT-000005");
  // A malformed or absent identifier must not reset the sequence.
  assert.equal(nextEventId([{ id: "EVT-000003" }, { id: "nonsense" }, {}]), "EVT-000004");
});

// verifies: B-7276dcf1
test("utcNow refuses what is not a timestamp and normalizes what is", () => {
  assert.equal(utcNow("2026-08-04T09:00:00.123Z"), "2026-08-04T09:00:00Z");
  assert.equal(utcNow("2026-08-04T09:00:00Z"), "2026-08-04T09:00:00Z");
  assert.throws(() => utcNow("the fourth of August"), (error) => error.code === "invalid_timestamp");
});

// verifies: B-f4d65c8c
test("stable sorts keys so the same value fingerprints alike whatever order it was written in", () => {
  const one = { beta: 1, alpha: { second: [1, 2], first: "x" } };
  const other = { alpha: { first: "x", second: [1, 2] }, beta: 1 };
  assert.equal(stable(one), stable(other));
  assert.equal(fingerprint(one), fingerprint(other));
  // Array order is meaning, not formatting, so it is preserved.
  assert.notEqual(stable({ a: [1, 2] }), stable({ a: [2, 1] }));
});

// verifies: B-53633a7d
test("loadEvents reports a malformed line and keeps the rest of the stream", () => {
  const root = workspace();
  const path = join(root, "events.jsonl");
  writeFileSync(path, [
    JSON.stringify({ id: "EVT-000001" }),
    "{ not json",
    JSON.stringify({ id: "EVT-000002" }),
    "",
  ].join("\n"));

  const { events, errors } = loadEvents(path);
  assert.deepEqual(events.map((event) => event.id), ["EVT-000001", "EVT-000002"]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /line 2/);

  // A missing file is an error rather than an exception or a silent empty read.
  const absent = loadEvents(join(root, "nothing.jsonl"));
  assert.deepEqual(absent.events, []);
  assert.equal(absent.errors.length, 1);
});

// verifies: B-293c85b6
test("ready work is ordered by priority, then creation time, then identifier", () => {
  for (const [earlier, later, expected] of [
    ["2026-08-04T09:00:00Z", "2026-08-06T09:00:00Z", "WORK-0003"],
    ["2026-08-06T09:00:00Z", "2026-08-06T09:00:00.500Z", "WORK-0003"],
    ["2026-08-06T09:00:00.0001Z", "2026-08-06T09:00:00.0009Z", "WORK-0003"],
    ["2026-08-06T10:00:00.00010+01:00", "2026-08-06T09:00:00.0001001Z", "WORK-0003"],
    ["2026-08-06T13:30:00Z", "2026-08-06T10:00:00-04:00", "WORK-0003"],
    ["2026-08-06T09:00:00.000Z", "2026-08-06T09:00:00Z", "WORK-0002"],
    ["2026-08-06T05:00:00-04:00", "2026-08-06T09:00:00Z", "WORK-0002"],
  ]) {
    const root = workspace();
    startGoal(root);

    // Added out of priority order, and two of them share a priority so the later
    // tie-breakers have to decide.
    gdd(root, ["work", "add", "--title", "Third by priority", "--satisfies", "SC-0001", "--priority", "70"],
      { now: "2026-08-05T09:00:00Z" });
    gdd(root, ["work", "add", "--title", "Tied, added later", "--satisfies", "SC-0001", "--priority", "10"],
      { now: later });
    gdd(root, ["work", "add", "--title", "Tied, added earlier", "--satisfies", "SC-0001", "--priority", "10"],
      { now: earlier });

    // Historical stored spellings retain precision beyond the CLI fixture clock.
    const graphPath = join(root, ".gdd/goals", GOAL, "graph.json");
    const stored = JSON.parse(readFileSync(graphPath, "utf8"));
    stored.nodes.find(node => node.id === "WORK-0002").created_at = later;
    stored.nodes.find(node => node.id === "WORK-0003").created_at = earlier;
    writeFileSync(graphPath, JSON.stringify(stored));

    // Lowest priority number first; among equals, the one created earliest.
    assert.equal(gdd(root, ["next"]).node_ids[0], expected, `${earlier} versus ${later}`);

    // The order is a total one, so asking twice over unchanged state answers the
    // same both times.
    assert.equal(gdd(root, ["next"]).node_ids[0], expected);

    gdd(root, ["work", "start", "--node", expected]);
    gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", expected]);
    assert.equal(gdd(root, ["next"]).node_ids[0], expected === "WORK-0003" ? "WORK-0002" : "WORK-0003");
  }
});

// verifies: B-e50e5bee
test("CI mode checks only graph integrity until a goal claims to be finished", () => {
  const root = workspace();
  startGoal(root);
  const validator = fileURLToPath(new URL("./validate.mjs", import.meta.url));
  const run = () => JSON.parse(spawnSync(process.execPath, fixtureControllerArgs([
    validator, "--process-root", processRoot, "--workspace", root, "--ci", "--all", "--allow-empty",
  ]), { encoding: "utf8" }).stdout);

  // An unfinished goal is missing every piece of evidence and still passes CI:
  // work in flight is not a failure, and CI asserting otherwise would fail
  // every branch that has not finished yet.
  const live = run();
  assert.equal(live.passed, true);
  assert.ok(live.goals[0].checks.some((check) => check.id === "criterion_evidence" && !check.passed));

  // Once the goal says it is finished, the whole set applies.
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);
  gdd(root, ["goal", "close"]);
  assert.equal(run().passed, true);
});

// verifies: B-79881a88
test("a cancelled or accepted goal refuses new work, and accept from satisfied still works", () => {
  const root = workspace();
  startGoal(root);
  const cancelled = gdd(root, ["goal", "cancel", "--approved-by", "tester", "--reason", "stopped"]);
  assert.equal(cancelled.ok, true, cancelled.message);
  const afterCancel = gdd(root, ["work", "add", "--title", "should not land", "--satisfies", "SC-0001"]);
  assert.equal(afterCancel.ok, false);
  assert.equal(afterCancel.code, "goal_immutable");

  const live = gdd(root, [
    "goal", "start", "--title", "Acceptable", "--outcome", "The outcome is observable here",
    "--success", "a measurable criterion holds", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-19T18:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", live.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "observed", "--reference", "test/ok"]);
  satisfyCertificationCloseChecks(root, live.goal_id, { now: "2026-08-19T18:05:00Z" });
  assert.equal(gdd(root, ["goal", "close", "--goal", live.goal_id]).ok, true);
  assert.equal(gdd(root, ["goal", "accept", "--goal", live.goal_id, "--approved-by", "rodney"]).ok, true);
  const afterAccept = gdd(root, ["work", "add", "--goal", live.goal_id, "--title", "too late"]);
  assert.equal(afterAccept.ok, false);
  assert.equal(afterAccept.code, "goal_immutable");
});

/** Take the fixture goal from active to satisfied with a minimal honest trail. */
function satisfyGoal(root, goalId = GOAL) {
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "abusive clients receive 429 within three requests, observed", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, goalId);
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
}

// verifies: B-79881a88
test("work add --kind defect against a satisfied goal reopens it to active using only --actor, and next picks the new work up immediately", () => {
  const root = workspace();
  startGoal(root);
  satisfyGoal(root);

  const reopened = gdd(root, ["work", "add", "--title", "a genuine post-satisfaction defect", "--kind", "defect"]);
  assert.equal(reopened.ok, true, JSON.stringify(reopened));
  assert.equal(reopened.code, undefined, "no --approved-by was supplied anywhere in this command, and none should be required");

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.status, "active", "a satisfied goal must flip to active as part of the same work-add transaction");

  const workId = reopened.changes.map((line) => line.match(/^\+node (WORK-\d+)/)?.[1]).find(Boolean);
  assert.ok(workId, `no WORK-* node reported in changes: ${JSON.stringify(reopened.changes)}`);

  const next = gdd(root, ["next"]);
  assert.equal(next.action, "execute_work", `expected the reopened goal's new work to be immediately live, got: ${JSON.stringify(next)}`);
  assert.ok(next.node_ids.includes(workId), `next did not name the new work item ${workId}: ${JSON.stringify(next.node_ids)}`);
});

// verifies: B-79881a88
test("work add on a satisfied goal still refuses for every kind except defect", () => {
  const root = workspace();
  startGoal(root);
  satisfyGoal(root);

  for (const kind of ["engineering", "product", "research", "design", "architecture", "documentation", "delivery", "operations"]) {
    const refused = gdd(root, ["work", "add", "--title", "should still be refused", "--kind", kind]);
    assert.equal(refused.ok, false, `--kind ${kind} unexpectedly succeeded against a satisfied goal`);
    assert.equal(refused.code, "goal_immutable", `--kind ${kind} refused for the wrong reason: ${refused.code}`);
  }

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.status, "satisfied", "none of the refused attempts may have reopened the goal as a side effect");
});

// verifies: B-79881a88
test("work add --kind defect still refuses on an accepted goal -- the relaxation narrows the gap before acceptance only", () => {
  const root = workspace();
  startGoal(root);
  satisfyGoal(root);
  assert.equal(gdd(root, ["goal", "accept", "--approved-by", "rodney"]).ok, true);

  const refused = gdd(root, ["work", "add", "--title", "too late, even for a defect", "--kind", "defect"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "goal_immutable");

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.status, "accepted", "the refused attempt may not have reopened an accepted goal either");
});

// verifies: B-79881a88
test("work add --kind defect on a satisfied goal is idempotent: a second call against the now-active goal behaves like ordinary work add", () => {
  const root = workspace();
  startGoal(root);
  satisfyGoal(root);

  const first = gdd(root, ["work", "add", "--title", "first defect", "--kind", "defect"]);
  assert.equal(first.ok, true);
  const second = gdd(root, ["work", "add", "--title", "second defect, goal already active", "--kind", "defect"]);
  assert.equal(second.ok, true, JSON.stringify(second));

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.status, "active");
});

// verifies: B-79881a88
test("a full defect-driven reopen/close cycle does not weaken goal amend's or goal accept's approval requirement", () => {
  const root = workspace();
  startGoal(root);
  satisfyGoal(root);

  // Reopen for a genuine defect, fix it honestly, and re-close.
  const reopened = gdd(root, ["work", "add", "--title", "a genuine post-satisfaction defect", "--kind", "defect"]);
  assert.equal(reopened.ok, true);
  const workId = reopened.changes.map((line) => line.match(/^\+node (WORK-\d+)/)?.[1]).find(Boolean);
  gdd(root, ["work", "start", "--node", workId]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", workId]);
  const reclosed = gdd(root, ["goal", "close"]);
  assert.equal(reclosed.ok, true, JSON.stringify(reclosed));
  const goalAfterCycle = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goalAfterCycle.status, "satisfied");

  // goal amend on the re-satisfied goal still needs --approved-by (SC-0004:
  // adding a new success criterion stays at the higher bar; only adding a
  // work item that fixes an existing promise got the lower one).
  const amendWithoutApproval = gdd(root, ["goal", "amend", "--success", "a new criterion, added without approval"]);
  assert.equal(amendWithoutApproval.ok, false);
  assert.equal(amendWithoutApproval.code, "human_authorization_required");
  const amendWithApproval = gdd(root, ["goal", "amend", "--success", "a new criterion, added with approval", "--approved-by", "rodney"]);
  assert.equal(amendWithApproval.ok, true, JSON.stringify(amendWithApproval));
  const newCriterionId = amendWithApproval.changes.map((line) => line.match(/^\+node (SC-\d+)/)?.[1]).find(Boolean);
  assert.ok(newCriterionId, `no SC-* node reported in changes: ${JSON.stringify(amendWithApproval.changes)}`);

  // Re-close after the amendment reopened it, then confirm goal accept
  // (SC-0005) is unweakened by having gone through a defect cycle first.
  gdd(root, ["evidence", "record", "--subject", newCriterionId, "--kind", "test",
    "--verdict", "pass", "--summary", "observed", "--reference", "test/ok"]);
  satisfyCertificationCloseChecks(root, GOAL);
  assert.equal(gdd(root, ["goal", "close"]).ok, true);

  const acceptWithoutApproval = gdd(root, ["goal", "accept"]);
  assert.equal(acceptWithoutApproval.ok, false);
  assert.equal(acceptWithoutApproval.code, "human_authorization_required");
  const acceptWithApproval = gdd(root, ["goal", "accept", "--approved-by", "rodney"]);
  assert.equal(acceptWithApproval.ok, true, JSON.stringify(acceptWithApproval));

  const finalGoal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(finalGoal.status, "accepted");
});

// verifies: B-eb36f252
test("a failed event append leaves the previous snapshot in place", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  startGoal(root);
  const eventsPath = join(root, `.gdd/goals/${GOAL}/events.jsonl`);
  const beforeGraph = readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8");
  const beforeGoal = readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8");
  const beforeEvents = readFileSync(eventsPath, "utf8");
  chmodSync(eventsPath, 0o444);
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester",
    "work", "add", "--title", "must not persist", "--satisfies", "SC-0001"]), { encoding: "utf8" });
  chmodSync(eventsPath, 0o644);
  assert.notEqual(result.status, 0);
  assert.equal(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"), beforeGraph);
  assert.equal(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"), beforeGoal);
  assert.equal(readFileSync(eventsPath, "utf8"), beforeEvents);
});

/**
 * The write that fails and the rollback that follows can share the same
 * cause: an events.jsonl the process cannot write to fails the original
 * append, and restoreBytes' own write-back of the previous bytes fails for
 * the identical reason. Before this fix, that second failure was an
 * unguarded writeFileSync inside the catch block -- it threw past GoalTx.commit
 * uncaught, past main()'s ControllerError check, and out as a raw stack trace
 * on stderr with exit code 2. Each restoreBytes call is now individually
 * guarded, so this reports a clean, structured refusal instead.
 */
// verifies: B-eb36f252
test("a rollback that cannot write reports what it could and could not restore, instead of crashing", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  startGoal(root);
  const eventsPath = join(root, `.gdd/goals/${GOAL}/events.jsonl`);
  const beforeGraph = readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8");
  const beforeGoal = readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8");
  const beforeEvents = readFileSync(eventsPath, "utf8");
  chmodSync(eventsPath, 0o444);
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester",
    "work", "add", "--title", "must not persist", "--satisfies", "SC-0001"]), { encoding: "utf8" });
  chmodSync(eventsPath, 0o644);

  assert.equal(result.status, 1, `expected a clean refusal (exit 1), not a crash:\n${result.stderr}`);
  assert.equal(result.stderr, "");
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, "rollback_incomplete");
  assert.equal(payload.details.goal_id, GOAL);
  assert.deepEqual(payload.details.restored.sort(), ["document", "goal", "graph"]);
  assert.equal(payload.details.unrestored.length, 1);
  assert.equal(payload.details.unrestored[0].file, "events");

  assert.equal(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"), beforeGraph);
  assert.equal(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"), beforeGoal);
  assert.equal(readFileSync(eventsPath, "utf8"), beforeEvents);
});

// verifies: B-fbaab17b
test("an undocumented attr flag cannot override controller-owned fields", () => {
  const root = workspace();
  startGoal(root);
  const forged = gdd(root, [
    "evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "fail",
    "--summary", "x", "--attr", "verdict=pass", "--attr", "fingerprint=forged",
  ]);
  assert.equal(forged.ok, false);
  assert.equal(forged.code, "reserved_attribute");

  const work = gdd(root, ["work", "add", "--title", "W", "--attr", "kind=bogus", "--attr", "retry_count=99"]);
  assert.equal(work.ok, false);
  assert.equal(work.code, "reserved_attribute");
});

// verifies: B-fbaab17b, B-0e384311
test("decide request refuses --attr route and outcome_touched, which only resolution records", () => {
  const root = workspace();
  startGoal(root);
  const eventsPath = join(root, `.gdd/goals/${GOAL}/events.jsonl`);
  const before = readFileSync(eventsPath, "utf8");
  for (const attr of ["route=person", "outcome_touched=true"]) {
    const forged = gdd(root, ["decide", "request", "--question", "Cut over during business hours?",
      "--trigger", "destructive_or_irreversible_effect", "--option", "off-hours", "--option", "business-hours", "--attr", attr]);
    assert.equal(forged.ok, false, attr);
    assert.equal(forged.code, "reserved_attribute", attr);
  }
  assert.equal(readFileSync(eventsPath, "utf8"), before);
});

// verifies: B-a7825910, B-fbaab17b
test("certification joins the evidence kinds, certification_failure joins the finding classifications, and both stay reserved attributes", () => {
  const root = workspace();
  startGoal(root);

  const evidence = gdd(root, [
    "evidence", "record", "--subject", "SC-0001", "--kind", "certification", "--verdict", "pass",
    "--producer", "opus/reasoning", "--certifier", "a person, by name", "--manual", "--approved-by", "Rodney Willis", "--basis", "unfalsified",
    "--summary", "a cross-vendor reviewer attacked the claim and it held",
  ]);
  assert.equal(evidence.ok, true, JSON.stringify(evidence));

  const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "certification_failure", "--summary", "reviewer found a gap"]);
  assert.equal(finding.ok, true);

  for (const key of ["producer", "certifier", "diversity", "basis", "repro_command", "transcript_fingerprint", "manual"]) {
    const forged = gdd(root, [
      "evidence", "record", "--subject", "SC-0001", "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person, by name", "--manual", "--approved-by", "Rodney Willis", "--basis", "unfalsified",
      "--summary", "x", "--attr", `${key}=forged`,
    ]);
    assert.equal(forged.ok, false, `--attr ${key}=... should be reserved`);
    assert.equal(forged.code, "reserved_attribute");
  }
});

// verifies: B-b9d90901
test("evidence fail against done or verified work moves it to failed", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001"]);
  const failed = gdd(root, [
    "evidence", "record", "--subject", "WORK-0001", "--kind", "test", "--verdict", "fail", "--summary", "regressed",
  ]);
  assert.equal(failed.ok, true, failed.message);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === "WORK-0001").status, "failed");
  assert.equal(graph.nodes.find((node) => node.id === "FIND-0001").attributes.classification, "verification_failure");
});

// verifies: B-53633a7d
test("a corrupt event stream is refused and a cancelled command can be replayed", () => {
  const root = workspace();
  startGoal(root);
  const eventsPath = join(root, `.gdd/goals/${GOAL}/events.jsonl`);
  const raw = readFileSync(eventsPath, "utf8").trimEnd();
  writeFileSync(eventsPath, `${raw}\n{not json\n`);
  const refused = gdd(root, ["work", "add", "--title", "nope"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "unreadable_state");

  const live = workspace();
  startGoal(live);
  const first = gdd(live, ["goal", "cancel", "--approved-by", "rod", "--reason", "stop"]);
  assert.equal(first.ok, true);
  assert.equal(first.event.payload.approved_by, "rod");
  const again = gdd(live, ["goal", "cancel", "--approved-by", "rod", "--reason", "stop"]);
  assert.equal(again.ok, true);
  assert.equal(again.replayed, true);
});

// verifies: B-c4c745a2
test("retry-limit 0 is stored and honored, and a non-numeric limit is refused", () => {
  const root = workspace();
  startGoal(root);
  assert.equal(gdd(root, ["work", "add", "--title", "W", "--retry-limit", "abc"]).code, "invalid_value");
  const added = gdd(root, ["work", "add", "--title", "No retries", "--satisfies", "SC-0001", "--retry-limit", "0"]);
  assert.equal(added.ok, true, added.message);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === "WORK-0001").attributes.retry_limit, 0);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["work", "fail", "--node", "WORK-0001"]);
  const retried = gdd(root, ["work", "retry", "--node", "WORK-0001"]);
  assert.equal(retried.code, "retry_exhausted");
  assert.equal(retried.details.retry_limit, 0);
});

// verifies: B-c4c745a2
test("a blank or whitespace-only retry-limit is refused, not stored as zero", () => {
  const root = workspace();
  startGoal(root);
  for (const value of ["", " ", "\t"]) {
    const refused = gdd(root, ["work", "add", "--title", "Blank retries", "--satisfies", "SC-0001", "--retry-limit", value]);
    assert.equal(refused.code, "invalid_value", `--retry-limit ${JSON.stringify(value)}: ${refused.message}`);
  }
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.filter((node) => node.type === "work_item").length, 0);
});

// --- Structural debt is visible (GOAL-2026-09-structural-debt-visible) ---

/**
 * A git workspace holding an active goal with a base_commit, where `a.mjs`
 * carried `old` at the base and carries `old` and `fresh` now: one
 * declaration the goal introduced and one it did not.
 */
function structuralDebtFixture() {
  const root = fixtureDir("gdd-debt-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  spawnSync("git", ["-C", root, "config", "user.email", "a@b.com"]);
  spawnSync("git", ["-C", root, "config", "user.name", "A"]);
  gdd(root, ["init"]);
  writeFileSync(join(root, "a.mjs"), "// governs: none\nexport function old() { return 1; }\n");
  writeFileSync(join(root, "notes.txt"), "not splittable\n");
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "commit", "--quiet", "-m", "base"]);
  const started = gdd(root, [
    "goal", "start", "--title", "Debt", "--outcome", "counted", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
    "--success", "criterion one",
  ], { now: "2026-09-19T10:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", started.goal_id, "goal.json"), "utf8"));
  assert.ok(goal.base_commit, "the fixture goal recorded no base_commit");
  writeFileSync(join(root, "a.mjs"), "// governs: none\nexport function old() { return 1; }\n// governs: none\nexport function fresh() { return 2; }\n");
  return { root, goalId: started.goal_id };
}

/** An active-goal fixture with one reusable declaration at its base commit. */
function reuseProposalFixture() {
  const root = fixtureDir("gdd-reuse-propose-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  spawnSync("git", ["-C", root, "config", "user.email", "a@b.com"]);
  spawnSync("git", ["-C", root, "config", "user.name", "A"]);
  gdd(root, ["init"]);
  mkdirSync(join(root, ".gdd-controller/lib"), { recursive: true });
  writeFileSync(join(root, ".gdd-controller/lib/reuse.mjs"), [
    "// governs: none",
    "export function existingVehiclePermit() { return \"vehicle permit\"; }",
    "// governs: none",
    "export function cartOnly() { return \"cart\"; }",
    "",
  ].join("\n"));
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "commit", "--quiet", "-m", "base"]);
  const started = gdd(root, [
    "goal", "start", "--title", "Reuse", "--outcome", "reuse is proposed", ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
    "--success", "a proposal is ranked",
  ], { now: "2026-09-19T10:00:00Z" });
  writeFileSync(join(root, ".gdd-controller/lib/reuse.mjs"), [
    "// governs: none",
    "export function existingVehiclePermit() { return \"vehicle permit\"; }",
    "// governs: none",
    "export function cartOnly() { return \"cart\"; }",
    "// governs: none",
    "export function newVehiclePermit() { return \"vehicle permit\"; }",
    "",
  ].join("\n"));
  const behavior = gdd(root, ["behavior", "capture",
    "--statement", "A vehicle permit is issued for an approved vehicle.",
    "--applies-to", ".gdd-controller/lib/reuse.mjs"]);
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  writeFileSync(join(root, ".gdd-controller/lib/reuse.mjs"), [
    `// governs: ${behavior.behavior_id}`,
    "export function existingVehiclePermit() { return \"vehicle permit\"; }",
    "// governs: none",
    "export function cartOnly() { return \"cart\"; }",
    "// governs: none",
    "export function newVehiclePermit() { return \"vehicle permit\"; }",
    "",
  ].join("\n"));
  return { root, goalId: started.goal_id, behaviorId: behavior.behavior_id };
}

// verifies: B-d9fd1ddf, B-98fdb2ff
test("reuse propose requires one mode and ranks declaration-only candidates with governing behavior tokens", () => {
  const { root, behaviorId } = reuseProposalFixture();
  const missing = gdd(root, ["reuse", "propose", "--json"]);
  assert.equal(missing.ok, false, JSON.stringify(missing));
  assert.equal(missing.code, "missing_required");
  const bareFor = gdd(root, ["reuse", "propose", "--for", "--json"]);
  assert.equal(bareFor.ok, false, JSON.stringify(bareFor));
  assert.equal(bareFor.code, "missing_argument");
  const both = gdd(root, ["reuse", "propose", "--for", "vehicle permit", "--diff", "--json"]);
  assert.equal(both.ok, false, JSON.stringify(both));
  assert.equal(both.code, "invalid_value");
  const diffValue = gdd(root, ["reuse", "propose", "--diff", "no", "--json"]);
  assert.equal(diffValue.ok, false, JSON.stringify(diffValue));
  assert.equal(diffValue.code, "invalid_value");

  const proposed = gdd(root, ["reuse", "propose", "--for", "vehicle permit", "--json"]);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  assert.equal(proposed.query, "vehicle permit");
  const candidateKeys = ["path", "line", "name", "score", "shared", "governs"];
  assert.ok(proposed.candidates.some((candidate) => candidate.path === ".gdd-controller/lib/reuse.mjs"
    && candidate.name === "function existingVehiclePermit"), JSON.stringify(proposed));
  assert.ok(proposed.candidates.every((candidate) => JSON.stringify(Object.keys(candidate).sort()) === JSON.stringify([...candidateKeys].sort())), JSON.stringify(proposed));
  assert.equal(proposed.candidates.some((candidate) => Object.hasOwn(candidate, "source")
    || Object.hasOwn(candidate, "kind") || Object.hasOwn(candidate, "statement")
    || Object.hasOwn(candidate, "applies_to")), false, JSON.stringify(proposed));
  const governed = gdd(root, ["reuse", "propose", "--for", "approved", "--json"]);
  assert.ok(governed.candidates.some((candidate) => candidate.name === "function existingVehiclePermit"
    && candidate.governs.includes(behaviorId) && candidate.shared.includes("approved")), JSON.stringify(governed));
  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "reuse", "propose", "--for", "vehicle permit"]), { encoding: "utf8" });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /query: "vehicle permit"/);
  assert.match(text.stdout, /"name":"function existingVehiclePermit"/);
  assert.doesNotMatch(text.stdout, /"source":|"behavior":|"statement":|"applies_to":/);
  assert.equal(gdd(root, ["reuse", "propose", "--for", "car", "--json"]).candidates
    .some((candidate) => candidate.name === "function cartOnly"), false);
  const repeated = gdd(root, ["reuse", "propose", "--for", "vehicle permit", "--for", "cart", "--json"]);
  assert.equal(repeated.ok, true, JSON.stringify(repeated));
  assert.deepEqual(repeated.queries.map((proposal) => proposal.query), ["vehicle permit", "cart"]);
  assert.ok(repeated.queries[0].candidates.some((candidate) => candidate.name === "function existingVehiclePermit"));
  assert.ok(repeated.queries[1].candidates.some((candidate) => candidate.name === "function cartOnly"));
  writeFileSync(join(root, ".gitignore"), ".gdd-controller/lib/ignored.mjs\n");
  writeFileSync(join(root, ".gdd-controller/lib/untracked.mjs"), "// governs: none\nexport function untrackedPermit() { return 1; }\n");
  writeFileSync(join(root, ".gdd-controller/lib/ignored.mjs"), "// governs: none\nexport function ignoredPermit() { return 1; }\n");
  const untracked = gdd(root, ["reuse", "propose", "--for", "untracked permit", "--json"]);
  assert.ok(untracked.candidates.some((candidate) => candidate.name === "function untrackedPermit"), JSON.stringify(untracked));
  assert.equal(untracked.candidates.some((candidate) => candidate.name === "function ignoredPermit"), false);
});

// verifies: B-d9fd1ddf, B-98fdb2ff
test("reuse propose --diff finds every new declaration against the active goal base and writes no state", () => {
  const { root, goalId } = reuseProposalFixture();
  const events = readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8");
  const result = gdd(root, ["reuse", "propose", "--diff", "--json"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.declarations.map((entry) => ({ path: entry.path, name: entry.name })), [
    { path: ".gdd-controller/lib/reuse.mjs", name: "function newVehiclePermit" },
  ]);
  assert.ok(result.declarations[0].candidates.some((candidate) => candidate.name === "function existingVehiclePermit"), JSON.stringify(result));
  assert.ok(result.declarations[0].candidates.every((candidate) => JSON.stringify(Object.keys(candidate).sort())
    === JSON.stringify(["path", "line", "name", "score", "shared", "governs"].sort())), JSON.stringify(result));
  assert.equal(result.declarations[0].candidates.some((candidate) => candidate.name === "function newVehiclePermit"), false);
  assert.equal(readFileSync(join(root, `.gdd/goals/${goalId}/events.jsonl`), "utf8"), events);
});

// verifies: B-d9fd1ddf, B-98fdb2ff
test("reuse propose --diff compares the working tree with HEAD without an active goal and reports empty results", () => {
  const root = fixtureDir("gdd-reuse-propose-head-");
  spawnSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  spawnSync("git", ["-C", root, "config", "user.email", "a@b.com"]);
  spawnSync("git", ["-C", root, "config", "user.name", "A"]);
  mkdirSync(join(root, ".gdd-controller/lib"), { recursive: true });
  writeFileSync(join(root, ".gdd-controller/lib/sample.mjs"), "// governs: none\nexport function oldPermit() { return 1; }\n");
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "commit", "--quiet", "-m", "base"]);
  const { status, ...result } = gdd(root, ["reuse", "propose", "--diff", "--json"]);
  assert.equal(status, 0);
  assert.deepEqual(result, {
    ok: true, command: "reuse propose", declarations: [],
  });
});

// verifies: B-d9fd1ddf, B-98fdb2ff
test("reuse propose and anchors propose use the one exported ranker", () => {
  const anchors = readFileSync(join(processRoot, "lib/anchors.mjs"), "utf8");
  assert.match(anchors, /\/\/ governs:[^\n]*\bB-98fdb2ff\b[^\n]*\r?\nexport function listTrackedOrUnignoredFiles\(/);
  assert.match(anchors, /export function rankReuseCandidates\(/);
  assert.match(anchors, /scoreDeclarationAgainstBehavior[\s\S]*?rankReuseCandidates\(/);
  const controller = readFileSync(join(processRoot, "commands/reads.mjs"), "utf8");
  assert.match(controller, /define\("anchors propose"[\s\S]*?proposeForUnclassified/);
  assert.match(controller, /define\("reuse propose"[\s\S]*?rankReuseCandidates/);
});

// verifies: B-40801069
test("structural_debt is a finding classification whose blocking is computed from whether the named declaration is new since base_commit", () => {
  assert.ok(FINDING_CLASSIFICATIONS.includes("structural_debt"));
  const { root, goalId } = structuralDebtFixture();

  // Introduced by this goal: in the HEAD split, absent from the base split.
  const fresh = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt",
    "--declaration", "a.mjs:function fresh", "--summary", "fresh does what old already did"]);
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  assert.equal(fresh.event.payload.blocking, true);
  const freshNode = findingNode(root, goalId, fresh.event.payload.node_id);
  assert.equal(freshNode.attributes.blocking, true);
  assert.deepEqual(freshNode.attributes.declaration, { path: "a.mjs", name: "function fresh" });
  assert.equal(freshNode.attributes.blocking_reason, "introduced_by_goal");
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8")).status, "blocked");
  gdd(root, ["finding", "resolve", "--goal", goalId, "--node", fresh.event.payload.node_id, "--resolution", "folded into old"]);

  // Present at base: touched, not introduced.
  const old = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt",
    "--declaration", "a.mjs:function old", "--summary", "old is a second copy of a rule elsewhere"]);
  assert.equal(old.ok, true, JSON.stringify(old));
  assert.equal(old.event.payload.blocking, false);
  assert.equal(findingNode(root, goalId, old.event.payload.node_id).attributes.blocking_reason, "present_at_base");

  // A declaration in neither split is not this goal's doing either.
  const absent = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt",
    "--declaration", "a.mjs:function ghost", "--summary", "named nothing"]);
  assert.equal(absent.ok, true, JSON.stringify(absent));
  assert.equal(absent.event.payload.blocking, false);
  assert.equal(findingNode(root, goalId, absent.event.payload.node_id).attributes.blocking_reason, "not_at_head");

  // No declaration named: a number that trends, never a block.
  const none = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt",
    "--summary", "the module has two ways to do this"]);
  assert.equal(none.ok, true, JSON.stringify(none));
  assert.equal(none.event.payload.blocking, false);
  const noneNode = findingNode(root, goalId, none.event.payload.node_id);
  assert.equal(noneNode.attributes.blocking_reason, "no_declaration");
  assert.equal(Object.prototype.hasOwnProperty.call(noneNode.attributes, "declaration"), false);

  // A path the splitter cannot read: undeterminable, and not blocking.
  const unsplittable = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt",
    "--declaration", "notes.txt:function x", "--summary", "cannot be split"]);
  assert.equal(unsplittable.ok, true, JSON.stringify(unsplittable));
  assert.equal(unsplittable.event.payload.blocking, false);
  assert.equal(findingNode(root, goalId, unsplittable.event.payload.node_id).attributes.blocking_reason, "undeterminable");

  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8")).status, "active");
});

// verifies: B-40801069
test("structural_debt on a goal with no base_commit is undeterminable, and the flags that would decide blocking by hand refuse", () => {
  const root = workspace();
  startGoal(root);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).base_commit, undefined);
  const added = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "structural_debt",
    "--declaration", "src/limiter.ts:function limit", "--summary", "a second limiter"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.event.payload.blocking, false);
  assert.equal(findingNode(root, GOAL, added.event.payload.node_id).attributes.blocking_reason, "undeterminable");

  const forced = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "structural_debt", "--blocking", "--summary", "x"]);
  assert.equal(forced.ok, false, JSON.stringify(forced));
  assert.equal(forced.code, "invalid_value");
  const relaxed = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "structural_debt", "--non-blocking", "--summary", "x"]);
  assert.equal(relaxed.ok, false, JSON.stringify(relaxed));
  assert.equal(relaxed.code, "invalid_value");

  const malformed = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "structural_debt", "--declaration", "no-colon", "--summary", "x"]);
  assert.equal(malformed.ok, false, JSON.stringify(malformed));
  assert.equal(malformed.code, "invalid_value");

  const wrong = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--declaration", "src/limiter.ts:function limit", "--summary", "x"]);
  assert.equal(wrong.ok, false, JSON.stringify(wrong));
  assert.equal(wrong.code, "invalid_value");

  const forged = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "x", "--attr", "blocking_reason=introduced_by_goal"]);
  assert.equal(forged.ok, false, JSON.stringify(forged));
  assert.equal(forged.code, "reserved_attribute");

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.filter((node) => node.type === "finding").length, 1);
});

// verifies: B-1444ed97, B-84b24d4a
test("gdd bugs reports structural_debt beside behavior_regressions: open, blocking, and by goal", () => {
  const { root, goalId } = structuralDebtFixture();
  assert.deepEqual(gdd(root, ["bugs"]).structural_debt, { open: 0, blocking: 0, by_goal: [] },
    "an empty count is reported as zero, not omitted");

  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt",
    "--declaration", "a.mjs:function fresh", "--summary", "introduced"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt",
    "--declaration", "a.mjs:function old", "--summary", "touched"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "structural_debt", "--summary", "unnamed"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect", "--summary", "unrelated", "--non-blocking", "--affects", "SC-0001"]);

  const counted = gdd(root, ["bugs"]).structural_debt;
  assert.equal(counted.open, 3);
  assert.equal(counted.blocking, 1);
  assert.deepEqual(counted.by_goal, [{ goal_id: goalId, open: 3, blocking: 1, findings: ["FIND-0001", "FIND-0002", "FIND-0003"] }]);

  gdd(root, ["finding", "resolve", "--goal", goalId, "--node", "FIND-0001", "--resolution", "folded into old"]);
  const after = gdd(root, ["bugs"]).structural_debt;
  assert.deepEqual([after.open, after.blocking], [2, 0]);
  assert.deepEqual(after.by_goal, [{ goal_id: goalId, open: 2, blocking: 0, findings: ["FIND-0002", "FIND-0003"] }]);
  assert.deepEqual(gdd(root, ["bugs"]).behavior_regressions, { open: 0, by_behavior: [] });
});

/* ------------------------------------------- work done --reused (slice 2) */

function sourceChangeNodes(root, goalId) {
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"));
  return graph.nodes.filter((node) => node.type === "source_change");
}

// verifies: B-b6b0b8a2
test("work done requires --reused when a changed splittable file holds a declaration new since base_commit, verifies each named declaration at HEAD, and records the claim", () => {
  const { root, goalId } = structuralDebtFixture();
  // a.mjs at HEAD adds `function fresh`; notes.txt is not splittable; b.mjs is a new file.
  writeFileSync(join(root, "b.mjs"), "// governs: none\nexport const b = 1;\n");
  writeFileSync(join(root, "notes.txt"), "changed but not splittable\n");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  const changed = ["--changed", "a.mjs", "--changed", "b.mjs", "--changed", "notes.txt"];

  // Silence: refused, naming every new declaration by path and name.
  const silent = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed]);
  assert.equal(silent.ok, false, JSON.stringify(silent));
  assert.equal(silent.code, "reuse_unstated");
  assert.deepEqual(silent.details.new_declarations, [
    { path: "a.mjs", name: "function fresh" },
    { path: "b.mjs", name: "binding b" },
  ]);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8")).nodes.find((n) => n.id === "WORK-0001").status, "active",
    "a refusal leaves the work item where it was");

  // A named declaration that is not in the HEAD split of its path.
  const ghost = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed, "--reused", "a.mjs:function ghost"]);
  assert.equal(ghost.ok, false, JSON.stringify(ghost));
  assert.equal(ghost.code, "no_such_declaration");
  assert.deepEqual(ghost.details.declaration, { path: "a.mjs", name: "function ghost" });
  // ...or on a path the splitter cannot read, or that does not exist.
  for (const bad of ["notes.txt:function x", "missing.mjs:function old"]) {
    const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed, "--reused", bad]);
    assert.equal(refused.code, "no_such_declaration", `${bad}: ${JSON.stringify(refused)}`);
  }

  // A `none` claim needs a reason of twenty trimmed characters.
  const thin = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed, "--reused", "none|   too short      "]);
  assert.equal(thin.ok, false, JSON.stringify(thin));
  assert.equal(thin.code, "reuse_unjustified");
  const bareNone = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed, "--reused", "none"]);
  assert.equal(bareNone.code, "reuse_unjustified", JSON.stringify(bareNone));

  // Two `none` claims, or `none` beside a declaration, are contradictions.
  const both = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed,
    "--reused", "a.mjs:function old", "--reused", "none|nothing here did this before now"]);
  assert.equal(both.ok, false, JSON.stringify(both));
  assert.equal(both.code, "invalid_value");
  const twice = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed,
    "--reused", "none|nothing here did this before now", "--reused", "none|nor did anything else, honestly"]);
  assert.equal(twice.code, "invalid_value", JSON.stringify(twice));
  const malformed = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed, "--reused", "no-colon-here"]);
  assert.equal(malformed.code, "invalid_value", JSON.stringify(malformed));

  // Declarations named, each verified at HEAD (`old` in a changed path, `b` in a
  // new file; a path outside --changed is fine too as long as it splits).
  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed,
    "--reused", "a.mjs:function old", "--reused", "b.mjs:binding b"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.event.payload.new_declarations, [
    { path: "a.mjs", name: "function fresh" },
    { path: "b.mjs", name: "binding b" },
  ]);
  assert.deepEqual(done.event.payload.reused, [{ path: "a.mjs", name: "function old" }, { path: "b.mjs", name: "binding b" }]);
  const [node] = sourceChangeNodes(root, goalId);
  assert.deepEqual(node.attributes.new_declarations, done.event.payload.new_declarations);
  assert.deepEqual(node.attributes.reused, done.event.payload.reused);

  // The `none` form, on a second work item, records the reason trimmed.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build more"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0002"]);
  const none = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0002", "--changed", "a.mjs",
    "--reused", "none|  nothing in the tree computed this before  "]);
  assert.equal(none.ok, true, JSON.stringify(none));
  assert.deepEqual(none.event.payload.reused, { none: "nothing in the tree computed this before" });
  assert.deepEqual(none.event.payload.new_declarations, [{ path: "a.mjs", name: "function fresh" }]);
  const second = sourceChangeNodes(root, goalId).find((n) => n.attributes.paths.length === 1);
  assert.deepEqual(second.attributes.reused, { none: "nothing in the tree computed this before" });

  // Re-completion is a fresh observation of the same changed-path set: it
  // updates the linked source_change instead of returning stale declarations
  // and a stale claim from the first completion.
  writeFileSync(join(root, "a.mjs"), [
    "// governs: none", "export function old() { return 1; }",
    "// governs: none", "export function fresh() { return 2; }",
    "// governs: none", "export function later() { return 3; }", "",
  ].join("\n"));
  const replayed = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0002", "--changed", "a.mjs",
    "--reused", "a.mjs:function old"]);
  assert.equal(replayed.ok, true, JSON.stringify(replayed));
  assert.deepEqual(replayed.event.payload.new_declarations, [
    { path: "a.mjs", name: "function fresh" }, { path: "a.mjs", name: "function later" },
  ]);
  assert.deepEqual(replayed.event.payload.reused, [{ path: "a.mjs", name: "function old" }]);
  const current = sourceChangeNodes(root, goalId).find((n) => n.id === second.id);
  assert.deepEqual(current.attributes.new_declarations, replayed.event.payload.new_declarations);
  assert.deepEqual(current.attributes.reused, replayed.event.payload.reused);
  assert.equal(sourceChangeNodes(root, goalId).length, 2, "the replay updated its node instead of stacking a duplicate");
});

// verifies: B-b6b0b8a2
test("work done --reused takes a top-level declaration by its bare identifier, in a test file as anywhere, records it in the splitter's form, and refuses a bare name nothing or several things bind", () => {
  const { root, goalId } = structuralDebtFixture();
  // A test file whose top-level helper is the shape of the report: `function twoRoundFixture` beside test calls.
  writeFileSync(join(root, "helpers.test.mjs"), [
    'import { join } from "node:path";',
    'import test from "node:test";',
    "",
    "function twoRoundFixture({ stdout = \"VERDICT: FAIL\" } = {}) {",
    "  return { root: join(\"a\", stdout) };",
    "}",
    "",
    "var [first, twice] = [1, 2];",
    "var twice = 3;",
    "",
    "// verifies: none",
    'test("uses the fixture", () => { twoRoundFixture(); });',
    "",
  ].join("\n"));
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  const changed = ["--changed", "a.mjs"];

  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed,
    "--reused", "helpers.test.mjs:twoRoundFixture", "--reused", "a.mjs:old"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.event.payload.reused, [
    { path: "helpers.test.mjs", name: "function twoRoundFixture" },
    { path: "a.mjs", name: "function old" },
  ]);
  const [node] = sourceChangeNodes(root, goalId);
  assert.deepEqual(node.attributes.reused, done.event.payload.reused);

  gdd(root, ["work", "add", "--goal", goalId, "--title", "build more"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0002"]);
  // An imported name is not a declaration of that file; a name bound twice is not one declaration;
  // a test call is reached only by its splitter name; a name nothing binds is not there.
  for (const [bad, candidates] of [
    ["helpers.test.mjs:join", []],
    ["helpers.test.mjs:twice", ["binding first", "binding twice"]],
    ["helpers.test.mjs:uses the fixture", []],
    ["helpers.test.mjs:ghost", []],
  ]) {
    const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0002", ...changed, "--reused", bad]);
    assert.equal(refused.ok, false, `${bad}: ${JSON.stringify(refused)}`);
    assert.equal(refused.code, "no_such_declaration", `${bad}: ${JSON.stringify(refused)}`);
    assert.deepEqual(refused.details.candidates, candidates, bad);
  }
  const call = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0002", ...changed,
    "--reused", "helpers.test.mjs:call test uses the fixture"]);
  assert.equal(call.ok, true, JSON.stringify(call));
  assert.deepEqual(call.event.payload.reused, [{ path: "helpers.test.mjs", name: "call test uses the fixture" }]);
});

// verifies: B-b6b0b8a2
test("work done never asks for --reused when no changed path holds a new declaration: an edit to an existing one, an unsplittable path, no --changed, or a goal with no base_commit", () => {
  const { root, goalId } = structuralDebtFixture();
  // Put a.mjs back to only its base declarations, edited in place.
  writeFileSync(join(root, "a.mjs"), "// governs: none\nexport function old() { return 3; }\n");
  writeFileSync(join(root, "notes.txt"), "changed\n");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "edit it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  const edited = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "a.mjs", "--changed", "notes.txt"]);
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.deepEqual(edited.event.payload.new_declarations, []);
  assert.equal(Object.prototype.hasOwnProperty.call(edited.event.payload, "reused"), false);
  const [node] = sourceChangeNodes(root, goalId);
  assert.deepEqual(node.attributes.new_declarations, []);
  assert.equal(Object.prototype.hasOwnProperty.call(node.attributes, "reused"), false);

  // No --changed at all: nothing to compute, nothing recorded.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "nothing"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0002"]);
  const bare = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0002"]);
  assert.equal(bare.ok, true, JSON.stringify(bare));
  assert.equal(Object.prototype.hasOwnProperty.call(bare.event.payload, "new_declarations"), false);

  // A --reused claim with nothing new is still verified, then recorded as given.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "claims anyway"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0003"]);
  const unasked = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0003", "--changed", "notes.txt", "--reused", "a.mjs:function ghost"]);
  assert.equal(unasked.code, "no_such_declaration", JSON.stringify(unasked));

  // No base_commit: the comparison cannot be made, so the goal is never asked.
  const plain = workspace();
  startGoal(plain);
  writeFileSync(join(plain, "fresh.mjs"), "// governs: none\nexport function fresh() { return 1; }\n");
  gdd(plain, ["work", "add", "--title", "build it"]);
  gdd(plain, ["work", "start", "--node", "WORK-0001"]);
  const noBase = gdd(plain, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001", "--changed", "fresh.mjs"]);
  assert.equal(noBase.ok, true, JSON.stringify(noBase));
  assert.deepEqual(noBase.event.payload.new_declarations, []);
});

// verifies: B-b6b0b8a2, B-16404322
test("after the goal branch merges main, work done and the brief count only the goal's own declarations, not the ones the merge brought in", () => {
  const { root, goalId } = structuralDebtFixture();
  const git = (...args) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  // The goal's own change (a.mjs appends `function fresh`) is committed on a goal branch.
  git("checkout", "--quiet", "-b", "goal/debt");
  git("add", "-A");
  git("commit", "--quiet", "-m", "goal work");
  // Main moves on: a declaration at the top of the same file, and a new file.
  git("checkout", "--quiet", "main");
  writeFileSync(join(root, "a.mjs"), "// governs: none\nexport function fromMain() { return 0; }\n// governs: none\nexport function old() { return 1; }\n");
  writeFileSync(join(root, "m.mjs"), "// governs: none\nexport function mainOnly() { return 3; }\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "main moves on");
  git("checkout", "--quiet", "goal/debt");
  git("merge", "--quiet", "--no-edit", "main");

  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  const changed = ["--changed", "a.mjs", "--changed", "m.mjs"];
  const silent = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed]);
  assert.equal(silent.ok, false, JSON.stringify(silent));
  assert.equal(silent.code, "reuse_unstated");
  assert.deepEqual(silent.details.new_declarations, [{ path: "a.mjs", name: "function fresh" }],
    "only the declaration the goal added is asked about; fromMain and mainOnly came in with main");
  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", ...changed, "--reused", "a.mjs:function old"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.event.payload.new_declarations, [{ path: "a.mjs", name: "function fresh" }]);

  const brief = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "certify", "brief", "--goal", goalId]), { encoding: "utf8" }).stdout;
  const start = brief.indexOf("Declarations this goal classified:\n");
  assert.ok(start !== -1, brief);
  const rest = brief.slice(start + "Declarations this goal classified:\n".length);
  const classified = rest.slice(0, rest.indexOf("\n\n"));
  assert.match(classified, /a\.mjs:\d+ function fresh/, classified);
  assert.doesNotMatch(classified, /fromMain|m\.mjs/, classified);
});

// verifies: B-16404322, B-287c944c
test("the brief renders Reuse claimed after Declarations this goal classified: each new declaration as path:line name with its reused list or none with its reason, escaped, and (none) when nothing was claimed", () => {
  const { root, goalId } = structuralDebtFixture();
  const briefOf = () => spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "tester", "certify", "brief", "--goal", goalId]), { encoding: "utf8" }).stdout;
  const sectionOf = (text, heading) => {
    const start = text.indexOf(`${heading}\n`);
    assert.ok(start !== -1, `missing section ${heading} in:\n${text}`);
    const rest = text.slice(start + heading.length + 1);
    const end = rest.indexOf("\n\n");
    return end === -1 ? rest : rest.slice(0, end);
  };

  const empty = briefOf();
  assert.equal(sectionOf(empty, "Reuse claimed:"), "(none)");
  assert.ok(empty.indexOf("Declarations this goal classified:") < empty.indexOf("Reuse claimed:"));
  assert.ok(empty.indexOf("Reuse claimed:") < empty.indexOf("Behaviors this goal wrote, and their neighbours:"));

  writeFileSync(join(root, "b.mjs"), "// governs: none\nexport const b = 1;\n");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "a.mjs",
    "--reused", "a.mjs:function old", "--reused", "b.mjs:binding b"]).ok, true);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build more"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0002"]);
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0002", "--changed", "b.mjs",
    "--reused", "none|nothing did this\u0007 before \\ now"]).ok, true);
  // An edit-only change records no new declarations and does not appear.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "edit notes"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0003"]);
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0003", "--changed", "notes.txt"]).ok, true);

  const text = briefOf();
  const claimed = sectionOf(text, "Reuse claimed:");
  assert.equal(claimed, [
    "- a.mjs:3 function fresh",
    "  reused: a.mjs:function old, b.mjs:binding b",
    "- b.mjs:1 binding b",
    "  none \u2014 nothing did this\\u0007 before \\\\ now",
  ].join("\n"), claimed);
  assert.ok(text.indexOf("Declarations this goal classified:") < text.indexOf("Reuse claimed:"));
  assert.ok(text.indexOf("Reuse claimed:") < text.indexOf("Behaviors this goal wrote, and their neighbours:"));
  assert.doesNotMatch(claimed, /notes\.txt/);
});

/** The events and graph a refused record must leave exactly as they were. */
function goalState(root) {
  return [`.gdd/goals/${GOAL}/events.jsonl`, `.gdd/goals/${GOAL}/graph.json`].map((path) => readFileSync(join(root, path), "utf8"));
}

// verifies: B-b28d848c
test("a record refuses a line citation in either recognized shape, names the fragment, and writes nothing", () => {
  const root = workspace();
  startGoal(root);
  const before = goalState(root);
  const cited = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", "node --test passes at abc1234; the bucket refills in gdd.mjs:412"]);
  assert.equal(cited.ok, false);
  assert.equal(cited.code, "line_citation");
  assert.equal(cited.details.fragment, "gdd.mjs:412");
  assert.deepEqual(goalState(root), before);
  for (const [text, fragment] of [
    ["see lib/audit.mjs:2000-2014", "lib/audit.mjs:2000-2014"], ["Line 412 holds it", "Line 412"], ["read lines 20 to 30", "lines 20"],
    ["port at example.com:8080", "example.com:8080"], ["a.b.test.mjs:7", "a.b.test.mjs:7"],
    // A dotfile and a doubled dot are paths ending in an extension too.
    ["Checked .env:12", ".env:12"], ["Checked config/.npmrc:7", "config/.npmrc:7"], ["Checked build/bundle..mjs:12", "build/bundle..mjs:12"],
  ]) {
    const refused = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", text]);
    assert.equal(refused.code, "line_citation", text);
    assert.equal(refused.details.fragment, fragment, text);
  }
  // Neither shape: no file extension before the colon, an extension of digits
  // only or longer than eight, a comma instead of a colon, a word ending in line.
  for (const text of ["took 12:30 on the clock", "a 3:1 ratio", "version 1.2:3", "x.abcdefghij:3", "gdd.mjs, 412", "the outline 3 holds", "line-3 and lines: 4", "localhost:3000"]) {
    const kept = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", text]);
    assert.equal(kept.ok, true, `${text}: ${kept.message}`);
  }
  const clean = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", "node --test passes at abc1234; the bucket refills"]);
  assert.equal(clean.ok, true);
});

// verifies: B-b28d848c
test("a finding resolution, a revalidation and a resolution set by node add refuse a line citation", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "counter resets on deploy"]);
  const cited = gdd(root, ["finding", "resolve", "--node", "FIND-0001", "--resolution", "fixed in lines 20 to 30"]);
  assert.equal(cited.code, "line_citation");
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((node) => node.id === "FIND-0001").status, "pending");
  const resolved = gdd(root, ["finding", "resolve", "--node", "FIND-0001", "--resolution", "fixed at abc1234; locked by the test 'counter survives deploy'"]);
  assert.equal(resolved.ok, true);
  const revalidated = gdd(root, ["revalidate", "--justification", "premise restored, see gdd.mjs:9"]);
  assert.equal(revalidated.code, "line_citation");
  const added = gdd(root, ["node", "add", "--type", "finding", "--title", "stray", "--attr", "resolution=moved at line 12"]);
  assert.equal(added.code, "line_citation");
  assert.equal(added.details.flag, "--attr resolution=");
});

// verifies: B-b28d848c
test("a summary or resolution of 501 characters is refused summary_too_long and one of 500 is recorded", () => {
  const root = workspace();
  startGoal(root);
  const long = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", "a".repeat(501)]);
  assert.equal(long.code, "summary_too_long");
  assert.equal(long.details.length, 501);
  // Counted in code points, so a character outside the basic plane is one.
  assert.equal(gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", "\u{1F600}".repeat(500)]).ok, true);
  assert.equal(gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", "a".repeat(500)]).ok, true);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "counter resets on deploy"]);
  assert.equal(gdd(root, ["finding", "resolve", "--node", "FIND-0001", "--resolution", "b".repeat(501)]).code, "summary_too_long");
});

// verifies: B-b28d848c
test("the line-citation check refuses the two shapes in their variant spellings and accepts prose that only resembles them", () => {
  const root = workspace();
  startGoal(root);
  for (const [text, fragment] of [
    ["see GDD.MJS:412", "GDD.MJS:412"], ["at C:\\repo\\lib\\gdd.mjs:412", "gdd.mjs:412"], ["range gdd.mjs:20\u201330", "gdd.mjs:20"],
    ["Line 5 holds it", "Line 5"], ["LINES\t7", "LINES\t7"], ["line 5\u20139", "line 5"],
  ]) {
    const refused = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", text]);
    assert.equal(refused.code, "line_citation", text);
    assert.equal(refused.details.fragment, fragment, text);
  }
  for (const text of ["node v1.2.3: ok", "v1.2.3:4", "http://localhost:3000/x", "at 10:45, a 1.5:1 ratio", "the lineage 3 run", "underline 2", "deadline 5",
    "pipeline 3 ran", "gdd.mjs :412", "line5", "commit e9510f05, test x"]) {
    const kept = gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--summary", text]);
    assert.equal(kept.ok, true, `${text}: ${kept.message}`);
  }
  rmSync(root, { recursive: true, force: true });
});
