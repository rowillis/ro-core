// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import { fileURLToPath } from "node:url";
import { FIXTURE_NONE, controller, gdd, workspace, GOAL, fixtureDefectBehavior, startGoal, receivingGoal, gddCounterpartFaulting, satisfyAndClose } from "./gdd-fixture.mjs";
const runtimeSource = fileURLToPath(new URL("../commands/_runtime.mjs", import.meta.url));
import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { latestCurrentEvidence, requiredRepairs } from "../lib/audit.mjs";
import { fingerprint } from "../lib/core.mjs";

// verifies: B-b9d90901
test("evidence moves its subject and a failure raises a blocking finding", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);

  const failed = gdd(root, ["evidence", "record", "--subject", "WORK-0001", "--kind", "test", "--verdict", "fail", "--summary", "429 never returned"]);
  assert.equal(failed.ok, true);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === "WORK-0001").status, "failed");
  assert.equal(graph.nodes.find((node) => node.id === "FIND-0001").status, "blocked");
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).status, "blocked");
});

// verifies: B-47475e64
test("closing the last blocking finding returns the goal to active", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--subject", "WORK-0001", "--kind", "test", "--verdict", "fail", "--summary", "429 never returned"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "no rehearsal for the refund path"]);

  const goalPath = join(root, `.gdd/goals/${GOAL}/goal.json`);
  gdd(root, ["finding", "resolve", "--node", "FIND-0001", "--resolution", "counter reset was inverted; fixed"]);
  assert.equal(JSON.parse(readFileSync(goalPath, "utf8")).status, "blocked");

  const last = gdd(root, ["finding", "resolve", "--node", "FIND-0002", "--resolution", "rehearsal recorded"]);
  assert.equal(last.ok, true);
  assert.equal(JSON.parse(readFileSync(goalPath, "utf8")).status, "active");
});

// verifies: B-b4b3b0ac
test("bugs surfaces every goal's findings in one portfolio view, open and blocking first", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "counter resets on deploy", "--non-blocking", "--affects", "SC-0001"], { now: "2026-08-04T09:05:00Z" });
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "429 fires on the second request, not the third"], { now: "2026-08-04T09:06:00Z" });

  const second = gdd(root, [
    "goal", "start", "--title", "Add refund webhook", "--outcome", "refunds notify downstream",
    "--success", "a refund emits a webhook within one minute",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-05T09:00:00Z" });
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", second.goal_id, "--classification", "risk", "--summary", "no rehearsal for the refund path"], { now: "2026-08-05T09:05:00Z" });

  const portfolio = gdd(root, ["bugs"]);
  assert.equal(portfolio.ok, true);
  assert.deepEqual(portfolio.findings.map((finding) => finding.id), ["FIND-0002", "FIND-0001", "FIND-0001"]);
  assert.deepEqual(portfolio.findings.map((finding) => finding.goal_id), [GOAL, second.goal_id, GOAL]);
  assert.deepEqual(portfolio.findings.map((finding) => finding.blocking), [true, true, false]);

  const scoped = gdd(root, ["bugs", "--goal", GOAL]);
  assert.deepEqual(scoped.findings.map((finding) => finding.id), ["FIND-0002", "FIND-0001"]);

  gdd(root, ["finding", "resolve", "--goal", GOAL, "--node", "FIND-0002", "--resolution", "counter reset was inverted; fixed"]);
  const afterResolve = gdd(root, ["bugs", "--goal", GOAL]);
  assert.deepEqual(afterResolve.findings.map((finding) => finding.id), ["FIND-0001", "FIND-0002"]);
  assert.equal(afterResolve.findings[1].status, "resolved");
});

// verifies: B-716f8768
test("bugs --stranded lists every open finding whose goal is terminal, and only those", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "live goal, not stranded", "--non-blocking", "--affects", "SC-0001"]);

  const satisfiedGoal = receivingGoal(root, "Satisfied with a stray finding");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", satisfiedGoal.goal_id, "--classification", "risk", "--summary", "left pending here", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", satisfiedGoal.goal_id, "--classification", "risk", "--summary", "already closed here", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "resolve", "--goal", satisfiedGoal.goal_id, "--node", "FIND-0002", "--resolution", "fixed"]);
  gdd(root, ["evidence", "record", "--goal", satisfiedGoal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  assert.equal(gdd(root, ["goal", "close", "--goal", satisfiedGoal.goal_id]).ok, true);

  const cancelledGoal = receivingGoal(root, "Cancelled with a carried finding");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", cancelledGoal.goal_id, "--classification", "risk", "--summary", "orphaned by cancellation", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root, "Receiver for the carried stray");
  gdd(root, ["finding", "carry", "--goal", cancelledGoal.goal_id, "--node", "FIND-0001", "--to", receiver.goal_id]);
  assert.equal(gdd(root, ["goal", "cancel", "--goal", cancelledGoal.goal_id, "--approved-by", "rodney", "--reason", "stopped"]).ok, true);

  const stranded = gdd(root, ["bugs", "--stranded"]);
  assert.equal(stranded.ok, true, JSON.stringify(stranded));
  assert.equal(stranded.stranded, true);
  assert.deepEqual(stranded.findings.map((f) => f.goal_id).sort(), [cancelledGoal.goal_id, satisfiedGoal.goal_id]);

  const onSatisfied = stranded.findings.find((f) => f.goal_id === satisfiedGoal.goal_id);
  assert.equal(onSatisfied.id, "FIND-0001");
  assert.equal(onSatisfied.goal_status, "satisfied");
  assert.equal(onSatisfied.classification, "risk");
  assert.equal(onSatisfied.blocking, false);
  assert.equal(onSatisfied.carried_to, undefined);

  const onCancelled = stranded.findings.find((f) => f.goal_id === cancelledGoal.goal_id);
  assert.equal(onCancelled.goal_status, "cancelled");
  assert.equal(onCancelled.carried_to, receiver.goal_id);

  // Writes nothing: a second call sees the same state, byte for byte.
  const graphBefore = readFileSync(join(root, `.gdd/goals/${satisfiedGoal.goal_id}/graph.json`), "utf8");
  gdd(root, ["bugs", "--stranded"]);
  assert.equal(readFileSync(join(root, `.gdd/goals/${satisfiedGoal.goal_id}/graph.json`), "utf8"), graphBefore);
});

// verifies: B-82e2795b
test("accepting the receiving goal resolves every finding carried to it, naming each finding and the goal it came from", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "out of scope", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root);
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  satisfyAndClose(root, receiver.goal_id);

  // The receiver's own open finding is listed in Before you accept.
  const reviewed = gdd(root, ["status", "--goal", receiver.goal_id]).before_you_accept.digest;
  const accepted = gdd(root, ["goal", "accept", "--goal", receiver.goal_id, "--approved-by", "rodney", "--reviewed", reviewed]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.deepEqual(accepted.event.payload.closed_carried, [{ goal_id: GOAL, finding_id: "FIND-0001" }]);
  assert.equal(accepted.event.payload.open_findings_at_acceptance, undefined, "the receiver has no findings of its own");

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "resolved");
  assert.ok(node.attributes.resolution?.includes(receiver.goal_id), "the resolution should name the receiving goal");
});

// verifies: B-4421fd23
test("accepting reports its own open findings at the moment of acceptance, separately from what it closed by carry", () => {
  const root = workspace();
  const receiver = receivingGoal(root, "Receiver with its own finding");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", receiver.goal_id, "--classification", "risk", "--summary", "still open here", "--non-blocking", "--affects", "SC-0001"]);
  satisfyAndClose(root, receiver.goal_id);

  // The receiver's own open finding is listed in Before you accept.
  const reviewed = gdd(root, ["status", "--goal", receiver.goal_id]).before_you_accept.digest;
  const accepted = gdd(root, ["goal", "accept", "--goal", receiver.goal_id, "--approved-by", "rodney", "--reviewed", reviewed]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.event.payload.open_findings_at_acceptance, 1);
  assert.equal(accepted.event.payload.closed_carried, undefined, "nothing was carried to this goal");

  // The pre-write report itself, on the response rather than only the count
  // on the event -- a person accepted having actually been shown this.
  assert.equal(accepted.open_findings.length, 1);
  assert.equal(accepted.open_findings[0].summary, "still open here");
  assert.equal(accepted.open_findings[0].blocking, false);
  assert.equal(accepted.open_findings[0].carried_to, undefined);
});

// verifies: B-c90c9fc0
test("gdd next widens voluntary acceptance with the acting goal's own open findings", () => {
  const root = workspace();
  const goal = receivingGoal(root, "Awaiting judgement with a finding");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal.goal_id, "--classification", "risk",
    "--summary", "a summary long enough that it should be cut with an ellipsis rather than shown in full here", "--non-blocking", "--affects", "SC-0001"]);
  satisfyAndClose(root, goal.goal_id);

  const next = gdd(root, ["next", "--goal", goal.goal_id]);
  assert.equal(next.action, "none");
  assert.equal(next.acceptance_available, true);
  assert.equal(next.open_findings.length, 1);
  assert.equal(next.open_findings[0].id, "FIND-0001");
  assert.ok(next.open_findings[0].summary.endsWith("…"), "a long summary should be excerpted");
  assert.ok(next.open_findings[0].summary.length < 82);
});

// verifies: B-c90c9fc0
test("gdd next omits open_findings from voluntary acceptance when there is nothing open", () => {
  const root = workspace();
  const goal = receivingGoal(root, "Awaiting judgement with nothing open");
  satisfyAndClose(root, goal.goal_id);
  const next = gdd(root, ["next", "--goal", goal.goal_id]);
  assert.equal(next.action, "none");
  assert.equal(next.acceptance_available, true);
  assert.equal(next.open_findings, undefined);
});

// verifies: B-82e2795b
test("accepting skips a cancelled source, leaving its carried finding untouched", () => {
  const root = workspace();
  const source = receivingGoal(root, "Cancelled-before-acceptance source");
  const receiver = receivingGoal(root, "Receiver after a source is cancelled");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", source.goal_id, "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "carry", "--goal", source.goal_id, "--node", "FIND-0001", "--to", receiver.goal_id]);
  const cancelledSource = gdd(root, ["goal", "cancel", "--goal", source.goal_id, "--approved-by", "rodney", "--reason", "abandoned"]);
  assert.equal(cancelledSource.ok, true, JSON.stringify(cancelledSource));
  satisfyAndClose(root, receiver.goal_id);

  // The receiver's own open finding is listed in Before you accept.
  const reviewed = gdd(root, ["status", "--goal", receiver.goal_id]).before_you_accept.digest;
  const accepted = gdd(root, ["goal", "accept", "--goal", receiver.goal_id, "--approved-by", "rodney", "--reviewed", reviewed]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.event.payload.closed_carried, undefined, "a cancelled source is skipped, not written");

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${source.goal_id}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((n) => n.id === "FIND-0001").status, "carried");
});

// verifies: B-df169aee
test("accepting rolls back every source already written when a later source cannot be written, and the receiving goal stays satisfied", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  const sourceA = receivingGoal(root, "Aaa source");
  const sourceB = receivingGoal(root, "Bbb source");
  const receiver = receivingGoal(root, "Receiver of two sources");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", sourceA.goal_id, "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", sourceB.goal_id, "--classification", "risk", "--summary", "y", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "carry", "--goal", sourceA.goal_id, "--node", "FIND-0001", "--to", receiver.goal_id]);
  gdd(root, ["finding", "carry", "--goal", sourceB.goal_id, "--node", "FIND-0001", "--to", receiver.goal_id]);
  satisfyAndClose(root, receiver.goal_id);

  const eventsPathB = join(root, `.gdd/goals/${sourceB.goal_id}/events.jsonl`);
  const beforeGraphA = readFileSync(join(root, `.gdd/goals/${sourceA.goal_id}/graph.json`), "utf8");
  const paths = [sourceA.goal_id, sourceB.goal_id, receiver.goal_id].flatMap(id =>
    ['goal.json', 'graph.json', 'events.jsonl', 'goal.md'].map(name => join(root, '.gdd/goals', id, name)));
  const before = paths.map(path => readFileSync(path, 'utf8'));
  chmodSync(eventsPathB, 0o444);
  const refused = gdd(root, ["goal", "accept", "--goal", receiver.goal_id, "--approved-by", "rodney"]);
  chmodSync(eventsPathB, 0o644);

  assert.equal(refused.ok, false);
  assert.equal(refused.code, "carried_rollback_incomplete", JSON.stringify(refused));
  assert.equal(refused.details.cause, "rollback_incomplete");
  assert.deepEqual(refused.details.restored, [sourceA.goal_id]);
  const writeError = `${process.platform === "win32" ? "EPERM: operation not permitted" : "EACCES: permission denied"}, open '${eventsPathB}'`;
  assert.deepEqual(refused.details.unrestored, [{
    goal_id: sourceB.goal_id, file: 'events', path: eventsPathB, error: writeError,
  }]);
  assert.deepEqual(refused.details.cause_details, {
    goal_id: sourceB.goal_id, write_error: writeError, restored: ['goal', 'graph', 'document'],
    unrestored: [{ file: 'events', path: eventsPathB, error: writeError }],
  });
  paths.forEach((path, i) => assert.equal(readFileSync(path, 'utf8'), before[i], path));
  assert.equal(refused.details.goal_id, sourceB.goal_id);

  // sourceA, written first, was rolled back byte-for-byte -- its finding is
  // still carried, not left half-resolved by a fan-out that could not finish.
  assert.equal(readFileSync(join(root, `.gdd/goals/${sourceA.goal_id}/graph.json`), "utf8"), beforeGraphA);
  assert.equal(JSON.parse(beforeGraphA).nodes.find((n) => n.id === "FIND-0001").status, "carried");
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${receiver.goal_id}/goal.json`), "utf8")).status, "satisfied");
});

// verifies: B-1b0a366b
test("cancelling a satisfied receiving goal returns every finding carried to it back to pending", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "out of scope", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root, "Receiver to be refused");
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  satisfyAndClose(root, receiver.goal_id);

  const cancelled = gdd(root, ["goal", "cancel", "--goal", receiver.goal_id, "--approved-by", "rodney", "--reason", "refused"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.deepEqual(cancelled.event.payload.carried_returned, [{ goal_id: GOAL, finding_id: "FIND-0001" }]);

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "pending");
  assert.equal(node.attributes.carried_to, undefined, "carried_to must be cleared, not merely nulled");
  assert.equal(node.attributes.carried_at, undefined, "carried_at must be cleared, not merely nulled");
});

// verifies: B-1b0a366b
test("cancelling a goal that never reached satisfied returns findings carried to it to pending", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "out of scope", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root, "Live receiver, never accepted or refused");
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);

  const cancelled = gdd(root, ["goal", "cancel", "--goal", receiver.goal_id, "--approved-by", "rodney", "--reason", "changed course"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.deepEqual(cancelled.event.payload.carried_returned, [{ goal_id: GOAL, finding_id: "FIND-0001" }]);

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "pending");
  assert.equal(node.attributes.carried_to, undefined);
  assert.equal(node.attributes.carried_at, undefined);
});

/**
 * Independent review found this: writeCarriedSources' own rollback only
 * covers a failure inside its own loop. If the fan-out succeeds and the
 * receiving goal's own commit fails afterward, the sources it already wrote
 * were, until this fix, left permanently ahead of a goal that was never
 * actually accepted or cancelled -- a false claim recorded on the source's
 * own finding. Corrupting the receiving goal's schema (dropping a required
 * field, --title-- here) fails its commit cleanly with schema_violation,
 * after the fan-out has already committed, without touching the separate
 * question of whether GoalTx.commit's own rollback survives an unwritable
 * file -- isolating just the ordering bug this test is for.
 */
// verifies: B-df169aee
test("accepting rolls back a successful fan-out too, when the receiving goal's own commit fails afterward", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root, "Receiver whose own commit will fail");
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  satisfyAndClose(root, receiver.goal_id);

  const receiverGoalPath = join(root, `.gdd/goals/${receiver.goal_id}/goal.json`);
  const receiverGoal = JSON.parse(readFileSync(receiverGoalPath, "utf8"));
  delete receiverGoal.title;
  writeFileSync(receiverGoalPath, JSON.stringify(receiverGoal, null, 2));

  const refused = gdd(root, ["goal", "accept", "--goal", receiver.goal_id, "--approved-by", "rodney"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "carried_close_failed");
  assert.equal(refused.details.goal_id, receiver.goal_id);
  assert.deepEqual(refused.details.rolled_back, [GOAL]);

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried", "the source must not be left resolved when the receiver was never accepted");
  assert.equal(node.attributes.carried_to, receiver.goal_id);
  assert.equal(node.attributes.resolution, undefined, "no resolution should be recorded for a carry that never completed");
});

// verifies: B-df169aee, B-053e78d2
test("cancelling rolls back a successful fan-out too, when the receiving goal's own commit fails afterward", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root, "Refused receiver whose own commit will fail");
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  satisfyAndClose(root, receiver.goal_id);

  const receiverGoalPath = join(root, `.gdd/goals/${receiver.goal_id}/goal.json`);
  const receiverGoal = JSON.parse(readFileSync(receiverGoalPath, "utf8"));
  delete receiverGoal.title;
  writeFileSync(receiverGoalPath, JSON.stringify(receiverGoal, null, 2));

  const refused = gdd(root, ["goal", "cancel", "--goal", receiver.goal_id, "--approved-by", "rodney", "--reason", "won't do"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  // goal cancel already passes a structured refusal through untouched rather
  // than rewrapping it; the carried-sources rollback is a side effect of
  // handling this failure, not a reason to change which code is reported.
  assert.equal(refused.code, "schema_violation");

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried", "the source must not be left pending when the receiver was never cancelled");
  assert.equal(node.attributes.carried_to, receiver.goal_id, "carried_to must not be stripped when the cancel never completed");
});

function carriedSourceFailureCase(caller, failure) {
  const root = workspace();
  const receiver = receivingGoal(root, `Internal ${caller} receiver`).goal_id;
  const behaviors = ["first", "second"].map(name => {
    const result = gdd(root, ["behavior", "capture", "--goal", receiver, "--statement", `Internal ${caller} ${name} rule`, "--applies-to", `src/${name}.ts`]);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.behavior_id;
  });
  const sources = ["a", "b", "c"].map(name => receivingGoal(root, `Internal ${caller} source ${name}`).goal_id).sort();
  for (const id of sources) {
    for (let i = 0; i < 2; i++) {
      const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", id, "--classification", "risk", "--summary", `Internal source problem ${i}`, "--non-blocking", "--affects", "SC-0001"]);
      assert.equal(finding.ok, true, JSON.stringify(finding));
      const carry = gdd(root, ["finding", "carry", "--goal", id, "--node", finding.event.payload.node_id,
        ...(["return", "accept"].includes(caller) ? ["--to", receiver] : ["--to-behavior", behaviors[caller === "retirement" ? i : 0]])]);
      assert.equal(carry.ok, true, JSON.stringify(carry));
    }
  }
  if (["retirement", "accept"].includes(caller)) satisfyAndClose(root, receiver);
  const file = (id, name) => join(root, ".gdd/goals", id, name);
  const names = ["goal.json", "graph.json", "goal.md", "events.jsonl"];
  const files = [...sources, receiver].flatMap(id => names.map(name => file(id, name)))
    .concat(behaviors.map(id => join(root, ".gdd/behaviors", id + ".json")));
  const before = new Map(files.map(path => [path, readFileSync(path, "utf8")]));
  const failed = sources[2];
  const blocked = ["current", "both"].includes(failure) ? [file(failed, "graph.json")] : [];
  if (["earlier", "both"].includes(failure)) blocked.push(file(sources[1], "events.jsonl"));
  const command = caller === "amend" ? ["behavior", "amend", "--behavior", behaviors[0], "--resolves-defect"]
    : caller === "remove" ? ["behavior", "remove", "--behavior", behaviors[0], "--reason", "Withdraw fixture rule", "--approved-by", "fixture owner"]
    : ["goal", caller === "accept" ? "accept" : "cancel", "--goal", receiver, "--approved-by", "fixture owner"];
  const refused = gddCounterpartFaulting(root, command, { failRenameTo: file(failed, "goal.md"), failWriteAfter: blocked });
  assert.equal(refused.code, failure === "clean" ? "carried_close_failed" : "carried_rollback_incomplete", JSON.stringify(refused));
  const report = refused.details.cause === "carried_rollback_incomplete" ? refused.details.cause_details : refused.details;
  assert.deepEqual(failure === "clean" ? report.rolled_back : report.restored, ["earlier", "both"].includes(failure) ? [sources[0]] : [sources[1], sources[0]]);
  if (failure !== "clean") {
    assert.deepEqual(report.unrestored, blocked.map(path => ({ goal_id: path === file(failed, "graph.json") ? failed : sources[1], file: path.endsWith("graph.json") ? "graph" : "events", path, error: "injected source restore failure" })));
    assert.match(report.error, /injected counterpart write failure/);
    assert.equal(report.cause, ["current", "both"].includes(failure) ? "rollback_incomplete" : "carried_close_failed");
    if (["current", "both"].includes(failure)) assert.equal(report.cause_details.write_error, "injected counterpart write failure");
    for (const path of blocked) assert.notEqual(readFileSync(path, "utf8"), before.get(path));
  }
  for (const [path, bytes] of before) if (!blocked.includes(path)) assert.equal(readFileSync(path, "utf8"), bytes, path);
}

// verifies: B-df169aee, B-7a5f84b4
test("retirement: clean", () => {
  carriedSourceFailureCase("retirement", "clean");
});

// verifies: B-df169aee, B-7a5f84b4
test("retirement: current", () => {
  carriedSourceFailureCase("retirement", "current");
});

// verifies: B-df169aee, B-7a5f84b4
test("retirement: earlier", () => {
  carriedSourceFailureCase("retirement", "earlier");
});

// verifies: B-df169aee, B-7a5f84b4
test("retirement: both", () => {
  carriedSourceFailureCase("retirement", "both");
});

// verifies: B-df169aee, B-7a5f84b4
test("return: clean", () => {
  carriedSourceFailureCase("return", "clean");
});

// verifies: B-df169aee, B-7a5f84b4
test("return: current", () => {
  carriedSourceFailureCase("return", "current");
});

// verifies: B-df169aee, B-7a5f84b4
test("return: earlier", () => {
  carriedSourceFailureCase("return", "earlier");
});

// verifies: B-df169aee, B-7a5f84b4
test("return: both", () => {
  carriedSourceFailureCase("return", "both");
});

// verifies: B-df169aee, B-7a5f84b4
test("accept: clean", () => {
  carriedSourceFailureCase("accept", "clean");
});

// verifies: B-df169aee, B-7a5f84b4
test("accept: current", () => {
  carriedSourceFailureCase("accept", "current");
});

// verifies: B-df169aee, B-7a5f84b4
test("accept: earlier", () => {
  carriedSourceFailureCase("accept", "earlier");
});

// verifies: B-df169aee, B-7a5f84b4
test("accept: both", () => {
  carriedSourceFailureCase("accept", "both");
});

// verifies: B-df169aee, B-7a5f84b4
test("amend: clean", () => {
  carriedSourceFailureCase("amend", "clean");
});

// verifies: B-df169aee, B-7a5f84b4
test("amend: current", () => {
  carriedSourceFailureCase("amend", "current");
});

// verifies: B-df169aee, B-7a5f84b4
test("amend: earlier", () => {
  carriedSourceFailureCase("amend", "earlier");
});

// verifies: B-df169aee, B-7a5f84b4
test("amend: both", () => {
  carriedSourceFailureCase("amend", "both");
});

// verifies: B-df169aee, B-7a5f84b4
test("remove: clean", () => {
  carriedSourceFailureCase("remove", "clean");
});

// verifies: B-df169aee, B-7a5f84b4
test("remove: current", () => {
  carriedSourceFailureCase("remove", "current");
});

// verifies: B-df169aee, B-7a5f84b4
test("remove: earlier", () => {
  carriedSourceFailureCase("remove", "earlier");
});

// verifies: B-df169aee, B-7a5f84b4
test("remove: both", () => {
  carriedSourceFailureCase("remove", "both");
});

// Run the complete matrix here too, so exact selection never depends on siblings.
// verifies: B-df169aee, B-7a5f84b4
test("internal carried-source failure retains current residue and restores earlier sources across callers", () => {
  for (const caller of ["retirement", "return", "accept", "amend", "remove"]) {
    for (const failure of ["clean", "current", "earlier", "both"]) {
      carriedSourceFailureCase(caller, failure);
    }
  }
});

// verifies: B-df169aee
test("internal carried-source rollback treats unknown transaction reports as incomplete", () => {
  const source = readFileSync(runtimeSource, "utf8");
  const start = source.indexOf('function writeCarriedSources(');
  const end = source.indexOf('\n/**', start);
  class FixtureError extends Error { constructor(details) { super("fixture rollback"); this.code = "rollback_incomplete"; this.details = details; } }
  const paths = Object.fromEntries(["goal", "graph", "goalDocument", "goalEvents"].map(name => [name, (root, id) => join(root, id, name)]));
  for (const details of [undefined, {}, { goal_id: "source", unrestored: [] }, { goal_id: "source", unrestored: [null] },
    { goal_id: "other", unrestored: [{ file: "graph", path: "/synthetic/source/graph", error: "EIO" }] },
    { goal_id: "source", unrestored: [{ file: "unknown", path: "/unknown", error: "EIO" }] }]) {
    const run = new Function("paths", "readBytesIfPresent", "restoreBytes", "GoalTx", "ControllerError", "fail", source.slice(start, end) + '; return writeCarriedSources;')(
      paths, () => null, () => assert.fail("no earlier source"), class {
        goal = { status: "active" };
        node() { return { type: "finding", status: "carried", attributes: { carried_to: "receiver" } }; }
        commit() { throw new FixtureError(details); }
      }, FixtureError,
      (code, message, report) => { throw Object.assign(new Error(message), { code, report }); });
    assert.throws(() => run({ workspace: "/synthetic" }, [{ goal_id: "source", finding_ids: ["FIND-0001"] }], "fixture", () => {}, { targetIds: ["receiver"] }), error => {
      assert.equal(error.code, "carried_rollback_incomplete");
      assert.deepEqual(error.report.unrestored.map(item => item.file), ["goal", "graph", "document", "events"]);
      for (const item of error.report.unrestored) { assert.equal(item.goal_id, "source"); assert.match(item.error, /Unrecognized/); }
      return true;
    });
  }
});

// verifies: B-b4b3b0ac
test("finding display chronology compares instants within urgency groups and keeps identifier ties", async () => {
  const { sortFindings } = await import('../lib/audit.mjs');
  const pairs = [
    ['2026-10-13T10:00:00Z', '2026-10-13T10:00:00.500Z'],
    ["2026-10-13T10:00:00.0001Z", "2026-10-13T10:00:00.0009Z"],
    ["2026-10-13T10:00:00.00010Z", "2026-10-13T10:00:00.0001001Z"],
    ['2026-10-13T10:00:00.1Z', '2026-10-13T10:00:00.11Z'],
    ['2026-10-13T10:30:00Z', '2026-10-13T07:00:00-04:00'],
    ['2026-10-13T10:00:00+02:00', '2026-10-13T09:00:00Z'],
    ['2026-10-13T10:00:00Z', '2026-10-13T10:00:00.000Z'],
    ['2026-10-13T10:00:00Z', '2026-10-13T06:00:00-04:00'],
    ['unrecognized timestamp', '2026-10-13T10:00:00Z'],
    ['2026-02-30T10:00:00Z', '2026-10-13T10:00:00Z'],
  ];
  for (const [older, newer] of pairs) {
    const rows = [
      { id: 'FIND-0002', status: 'pending', blocking: true, created_at: newer },
      { id: 'FIND-0001', status: 'pending', blocking: true, created_at: older },
      { id: 'FIND-0003', status: 'pending', blocking: false, created_at: older },
      { id: 'FIND-0004', status: 'resolved', blocking: true, created_at: older },
    ];
    for (const ordered of [rows, rows.toReversed()]) assert.deepEqual(sortFindings([...ordered]).map(row => row.id), ['FIND-0001', 'FIND-0002', 'FIND-0003', 'FIND-0004'], older + ' / ' + newer);
  }
  const root = workspace();
  startGoal(root);
  for (const [summary, now] of [['older finding', '2026-08-11T10:00:00Z'], ['newer finding', '2026-08-11T10:00:00.500Z']]) {
    assert.equal(gdd(root, ['finding', 'add', '--why', 'fixture finding whose blocking the test decides', '--classification', 'defect', '--summary', summary], { now }).ok, true);
  }
  const listed = gdd(root, ['bugs', '--goal', GOAL]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.findings.map(row => row.summary), ['older finding', 'newer finding']);
});

// verifies: B-f25ea975, B-b4b3b0ac, B-e9f7a55d, B-c90c9fc0
test('fractional evidence and findings order distinct instants before semantic identifier ties', async () => {
  const { sortFindings } = await import('../lib/audit.mjs');
  const subject = { id: 'SC-0001', type: 'success_criterion', attributes: { statement: 'current' } };
  const observations = [['EVD-0002', '00010', 'pass'], ['EVD-0001', '0001001', 'fail']].map(([id, fraction, verdict]) => ({
    id, type: 'evidence', status: 'verified', created_at: `2026-10-13T10:00:00.${fraction}Z`,
    attributes: { subject_id: subject.id, kind: 'test', fingerprint: fingerprint(subject.attributes), verdict },
  }));
  for (const ordered of [observations, observations.toReversed()]) {
    const nodes = [subject, ...ordered];
    const edges = observations.map(node => ({ source: node.id, target: subject.id, relation: 'verifies' }));
    assert.equal(latestCurrentEvidence(subject.id, nodes, new Map(nodes.map(node => [node.id, node])), edges).id, 'EVD-0001');
    const findings = ordered.map(node => ({ id: node.id.replace('EVD', 'FIND'), created_at: node.created_at, status: 'pending', blocking: true }));
    assert.deepEqual(sortFindings(findings).map(node => node.id), ['FIND-0002', 'FIND-0001']);
  }
  const work = { id: 'WORK-0001', type: 'work_item', status: 'done', attributes: { required_repair: { subject_id: 'GOAL-fixture', finding_id: 'FIND-0001' } } };
  const finding = { id: 'FIND-0001', type: 'finding', attributes: { independent_assessment: { repair_evidence_id: 'EVD-0002' } } };
  const change = { id: 'SRC-0001', type: 'source_change', status: 'done', attributes: { paths: ['lib/repair.mjs'] } };
  for (const ordered of [observations, observations.toReversed()]) {
    const evidence = ordered.map(node => ({ ...node, attributes: { ...node.attributes, subject_id: work.id, fingerprint: fingerprint(work.attributes) } }));
    const graph = { nodes: [work, finding, change, ...evidence], edges: [
      { source: work.id, target: change.id, relation: 'implements' },
      ...evidence.map(node => ({ source: node.id, target: work.id, relation: 'verifies' })),
    ] };
    const repair = requiredRepairs(graph, 'GOAL-fixture')[0];
    assert.equal(repair.evidence.id, 'EVD-0001');
    assert.equal(repair.ready, false);
    assert.equal(repair.assessed, false);
  }
});

// verifies: B-2509674a, B-1d2d9ff1
test("composed reviewer notes retain exact chronology and readable literal references", async () => {
  const { renderGoal } = await import("../lib/render.mjs");
  const goal = { id: "GOAL-2026-10-composed-notes", title: "Composed notes", status: "active", outcome: "Readable notes", scope: { in: [], out: [] }, risk: { level: "low", triggers: [] }, authority: { preauthorized_actions: [] }, success: [], constraints: [] };
  const graph = { goal_id: goal.id, edges: [], nodes: [
    { id: "EVD-0001", type: "evidence", title: "Later observation", created_at: "2026-10-13T10:00:00.0001001Z", attributes: { subject_id: goal.id, notes: ["later | `literal`"] } },
    { id: "EVD-0002", type: "evidence", title: "Earlier observation", created_at: "2026-10-13T10:00:00.00010Z", attributes: { subject_id: goal.id, notes: ["earlier | `literal`"] } },
  ] };
  for (const nodes of [graph.nodes, graph.nodes.toReversed()]) {
    const rendered = renderGoal(goal, { ...graph, nodes });
    const notes = rendered.split("## Reviewer notes (2)\n\n")[1].split("\n## ")[0];
    assert.ok(notes.indexOf("Earlier observation (EVD-0002)") < notes.indexOf("Later observation (EVD-0001)"), notes);
    assert.ok(notes.includes("earlier &#124; \\`literal\\`"), notes);
    assert.ok(notes.includes("Composed notes (GOAL-2026-10-composed-notes)"), notes);
  }
});
