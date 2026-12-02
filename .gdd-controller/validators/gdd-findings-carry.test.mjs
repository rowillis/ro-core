// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import { controller, gdd, workspace, GOAL, startGoal, captureBehavior, receivingGoal, gddCounterpartFaulting, satisfyAndClose } from "./gdd-fixture.mjs";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { FINDING_CLOSED, FINDING_TRANSITIONS } from "../lib/transitions.mjs";

// --- Carrying a finding forward (GOAL-2026-08-carrying-a-finding-forward) ---

// verifies: B-82e2795b
test("carried joins the finding transition table without joining FINDING_CLOSED -- the work moved, it did not finish", () => {
  assert.ok(FINDING_TRANSITIONS.pending.includes("carried"), "pending must be able to move to carried");
  assert.deepEqual([...FINDING_TRANSITIONS.carried].sort(), ["pending", "resolved", "superseded"]);
  assert.ok(!FINDING_CLOSED.includes("carried"), "carried must stay open in every FINDING_CLOSED call site");
});

// verifies: B-82e2795b
test("a carried finding passes graph_integrity -- NODE_STATUSES recognizes it, not only the JSON schema", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root);
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  const audited = gdd(root, ["audit", "--goal", GOAL]);
  const integrity = audited.goals[0].checks.find((check) => check.id === "graph_integrity");
  assert.equal(integrity.passed, true, JSON.stringify(integrity));
});

// verifies: B-fbaab17b
test("finding add refuses carried_to and carried_at as --attr keys, the same as every other controller-owned finding attribute", () => {
  const root = workspace();
  startGoal(root);
  const withCarriedTo = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--attr", "carried_to=GOAL-nope"]);
  assert.equal(withCarriedTo.ok, false);
  assert.equal(withCarriedTo.code, "reserved_attribute");
  const withCarriedAt = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--attr", "carried_at=2020-01-01T00:00:00Z"]);
  assert.equal(withCarriedAt.ok, false);
  assert.equal(withCarriedAt.code, "reserved_attribute");
});

// verifies: B-82e2795b
test("finding carry moves a pending finding to carried, records carried_to and carried_at, and is readable from both ends", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "out of scope for this goal", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root);

  const carried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id, "--reason", "belongs elsewhere"]);
  assert.equal(carried.ok, true, JSON.stringify(carried));

  const sourceGoal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = sourceGoal.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried");
  assert.equal(node.attributes.carried_to, receiver.goal_id);
  assert.ok(node.attributes.carried_at, "carried_at must be recorded");

  // Readable from the receiving end too: a scan for carried_to = receiver.goal_id
  // across every goal in the workspace finds this one. (goal accept's own fan-out
  // does this scan for real; here we just prove the data supports it.)
  const goalsDir = join(root, ".gdd/goals");
  const allNodes = readdirSync(goalsDir).flatMap((dir) => {
    const graph = JSON.parse(readFileSync(join(goalsDir, dir, "graph.json"), "utf8"));
    return graph.nodes.filter((n) => n.type === "finding" && n.attributes?.carried_to === receiver.goal_id);
  });
  assert.equal(allNodes.length, 1);
  assert.equal(allNodes[0].id, "FIND-0001");
});

// verifies: B-82e2795b
test("finding carry refuses a goal that does not exist", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const refused = gdd(root, ["finding", "carry", "--node", "FIND-0001", "--to", "GOAL-2026-08-does-not-exist"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "no_such_goal");
});

// verifies: B-82e2795b
test("finding carry refuses a receiving goal that is satisfied, accepted, cancelled, or migrated", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);

  const satisfiedReceiver = receivingGoal(root, "Satisfied receiver");
  gdd(root, ["evidence", "record", "--goal", satisfiedReceiver.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["goal", "close", "--goal", satisfiedReceiver.goal_id]);
  const refusedSatisfied = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", satisfiedReceiver.goal_id]);
  assert.equal(refusedSatisfied.ok, false);
  assert.equal(refusedSatisfied.code, "goal_not_open");

  const cancelledReceiver = receivingGoal(root, "Cancelled receiver");
  gdd(root, ["goal", "cancel", "--goal", cancelledReceiver.goal_id, "--approved-by", "rodney", "--reason", "stopped"]);
  const refusedCancelled = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", cancelledReceiver.goal_id]);
  assert.equal(refusedCancelled.ok, false);
  assert.equal(refusedCancelled.code, "goal_not_open");
});

// verifies: B-82e2795b
test("finding carry refuses the finding's own goal as the destination", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const refused = gdd(root, ["finding", "carry", "--node", "FIND-0001", "--to", GOAL]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "invalid_value");
});

// verifies: B-82e2795b
test("finding carry refuses a finding that is already closed", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "resolve", "--node", "FIND-0001", "--resolution", "fixed in place"]);
  const receiver = receivingGoal(root);
  const refused = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "finding_closed");
});

// verifies: B-82e2795b
test("finding carry refuses a blocking finding outright -- it stays on the goal that raised it", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "blocks this goal"]);
  const receiver = receivingGoal(root);
  const refused = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "finding_blocking");
});

// verifies: B-82e2795b
test("finding carry can move a finding a second time, to a different goal, updating carried_to", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const firstReceiver = receivingGoal(root, "First receiver");
  const secondReceiver = receivingGoal(root, "Second receiver");
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", firstReceiver.goal_id]);
  const recarried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", secondReceiver.goal_id]);
  assert.equal(recarried.ok, true, JSON.stringify(recarried));

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried");
  assert.equal(node.attributes.carried_to, secondReceiver.goal_id);
});

// verifies: B-e88c3c03
test("finding uncarry returns a carried finding to pending and clears both recorded attributes", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root);
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);

  const uncarried = gdd(root, ["finding", "uncarry", "--goal", GOAL, "--node", "FIND-0001", "--reason", "wrong destination"]);
  assert.equal(uncarried.ok, true, JSON.stringify(uncarried));
  assert.equal(uncarried.defect_left_open, undefined, "a goal target files no defect, so there is nothing to report left open");

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "pending");
  assert.equal(node.attributes.carried_to, undefined, "carried_to must be cleared, not merely nulled");
  assert.equal(node.attributes.carried_at, undefined, "carried_at must be cleared, not merely nulled");
});

// verifies: B-e88c3c03
test("finding uncarry refuses a finding that is not carried", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const refused = gdd(root, ["finding", "uncarry", "--node", "FIND-0001"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "not_carried");
});

// verifies: B-82e2795b
test("finding carry and uncarry take no --approved-by -- a carry is a scope judgement, not a decision to abandon something", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root);
  const carried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id]);
  assert.equal(carried.ok, true);
  assert.equal(carried.event.payload.approved_by, undefined);
});

/* -------------------------------------------- finding carry --to-behavior */

// verifies: B-80e857c9
test("finding carry --to-behavior files the defect and carries the finding, and reuses an already-open defect on a second carry", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "checkout total drops the discount", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Checkout applies the discount code to the total.", ["--applies-to", "src/checkout.ts"], "2026-08-16T09:10:00Z");

  const carried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id, "--reason", "falsifies a recorded behavior"]);
  assert.equal(carried.ok, true, JSON.stringify(carried));
  assert.equal(carried.defect_already_open, undefined);
  assert.equal(carried.event.payload.to, behavior.behavior_id);

  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried");
  assert.equal(node.attributes.carried_to, behavior.behavior_id);
  assert.ok(node.attributes.carried_at);

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.ok(behaviorAfter.defect, "carrying to an active behavior must file a defect on it");
  assert.equal(behaviorAfter.defect.report, "checkout total drops the discount", "absent --report, the finding's own summary is used verbatim");
  assert.equal(behaviorAfter.defect.reported_by, "tester");

  // A second finding, same defect: nothing new is filed, and the carry still succeeds.
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "a second, differently worded report of the same bug", "--non-blocking", "--affects", "SC-0001"]);
  const secondCarry = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0002", "--to-behavior", behavior.behavior_id]);
  assert.equal(secondCarry.ok, true, JSON.stringify(secondCarry));
  assert.equal(secondCarry.defect_already_open, "checkout total drops the discount");

  // The carry itself, not just the informational field, must have actually
  // gone through: FIND-0002 is carried on disk too.
  const secondNode = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0002");
  assert.equal(secondNode.status, "carried");
  assert.equal(secondNode.attributes.carried_to, behavior.behavior_id);

  const behaviorStillSame = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.equal(behaviorStillSame.defect.report, "checkout total drops the discount", "the second carry must not overwrite the already-filed defect");
});

// verifies: B-aedf3af2
test("gdd bugs lists a finding carried to a defect, reusing the same lookup goalsCarryingTo already does for a goal target", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "the coupon stacks with the discount", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "The cart applies at most one coupon.", ["--applies-to", "src/cart.ts"], "2026-08-16T09:10:00Z");

  // Before the carry, the behavior carries no .defect yet -- carrying is what
  // files it -- so it is not on the defects list to check at all.
  assert.equal(gdd(root, ["bugs"]).defects.find((row) => row.behavior_id === behavior.behavior_id), undefined);

  const carried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(carried.ok, true, JSON.stringify(carried));

  const after = gdd(root, ["bugs"]);
  const afterRow = after.defects.find((row) => row.behavior_id === behavior.behavior_id);
  assert.deepEqual(afterRow.carried_findings, [{ finding_id: "FIND-0001", goal_id: GOAL }]);
  // A finding carried to a behavior claims nothing on a plan or a goal --
  // carrying and claiming are different exits for a defect, and a bug bash's
  // "unclaimed" set is still everything nobody has rooted a plan or a goal at.
  assert.equal(afterRow.claimed, false, JSON.stringify(afterRow));
  assert.deepEqual(afterRow.claimed_by_plans, []);
  assert.deepEqual(afterRow.claimed_by_goals, []);
});

// verifies: B-80e857c9
test("finding carry --to-behavior uses --report when given, over the finding's own summary", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "session cookie never expires", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Session cookies expire after 24 hours.", ["--applies-to", "src/session.ts"], "2026-08-16T09:50:00Z");

  const carried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id, "--report", "the cookie is issued with no Max-Age"]);
  assert.equal(carried.ok, true, JSON.stringify(carried));
  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.equal(behaviorAfter.defect.report, "the cookie is issued with no Max-Age");
});

// verifies: B-80e857c9
test("finding carry refuses both_targets_given for --to and --to-behavior together, and missing_argument for neither", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const receiver = receivingGoal(root);

  const both = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to", receiver.goal_id, "--to-behavior", "B-deadbeef"]);
  assert.equal(both.ok, false);
  assert.equal(both.code, "both_targets_given");

  const neither = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001"]);
  assert.equal(neither.ok, false);
  assert.equal(neither.code, "missing_argument");

  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "pending", "neither refusal should have carried the finding");
});

// verifies: B-80e857c9
test("finding carry --to-behavior refuses a blocking finding, the same as --to", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "defect", "--summary", "blocks this goal"]);
  const behavior = captureBehavior(root, "Uploads are limited to 10 megabytes.", ["--applies-to", "src/uploads.ts"], "2026-08-16T09:45:00Z");
  const refused = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "finding_blocking");
});

// verifies: B-80e857c9
test("finding carry --to-behavior refuses a retired behavior, and files nothing on it", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "search results skip page two", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Search results are paginated at 20 per page.", ["--applies-to", "src/search.ts"], "2026-08-16T09:40:00Z");
  gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id, "--approved-by", "rodney", "--reason", "search was rewritten"]);

  const refused = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "behavior_not_active");

  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "pending");
  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.equal(behaviorAfter.defect, undefined, "a refused carry must file nothing");
});

// verifies: B-80e857c9
test("finding carry --to-behavior files the defect before carrying, so a failure in between leaves a filed defect and a re-runnable carry", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "the export drops the header row", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "The export writes a header row first.", ["--applies-to", "src/export.ts"], "2026-08-16T09:12:00Z");

  const eventsPath = join(root, `.gdd/goals/${GOAL}/events.jsonl`);
  chmodSync(eventsPath, 0o444);
  const refused = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  chmodSync(eventsPath, 0o644);
  assert.equal(refused.ok, false, JSON.stringify(refused));

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.ok(behaviorAfter.defect, "the defect must be filed even though the finding's own carry could not be committed");
  assert.equal(behaviorAfter.defect.report, "the export drops the header row");

  const nodeAfterFailure = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(nodeAfterFailure.status, "pending", "the finding must still be pending; it was never carried");

  // Re-running the same command is the entire retry: the defect is already
  // open, so nothing is re-filed, and the finding carries this time.
  const retried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.defect_already_open, "the export drops the header row");
  const nodeAfterRetry = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(nodeAfterRetry.status, "carried");
  assert.equal(nodeAfterRetry.attributes.carried_to, behavior.behavior_id);
});

// verifies: B-e88c3c03
test("finding uncarry against a behavior target leaves the defect it filed open, and reports it rather than retracting it", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "pagination drops the last row", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Pagination returns every row on the final page.", ["--applies-to", "src/pagination.ts"], "2026-08-16T09:30:00Z");
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);

  const uncarried = gdd(root, ["finding", "uncarry", "--goal", GOAL, "--node", "FIND-0001", "--reason", "wrong behavior"]);
  assert.equal(uncarried.ok, true, JSON.stringify(uncarried));
  assert.equal(uncarried.defect_left_open.behavior_id, behavior.behavior_id);
  assert.equal(uncarried.defect_left_open.report, "pagination drops the last row");
  assert.match(uncarried.defect_left_open.note, /behavior amend --resolves-defect/);

  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "pending");
  assert.equal(node.attributes.carried_to, undefined);

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.ok(behaviorAfter.defect, "the defect must still be on the behavior; uncarry does not retract it");
  assert.equal(behaviorAfter.defect.report, "pagination drops the last row");
});

// verifies: B-716f8768
test("bugs --stranded surfaces a finding carried to a behavior the same as one carried to a goal", () => {
  const root = workspace();
  const source = receivingGoal(root, "Cancelled with a behavior-carried finding");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", source.goal_id, "--classification", "risk", "--summary", "rate limiter allows a burst over the cap", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "The rate limiter rejects the fourth request within a second.", ["--applies-to", "src/limiter.ts"], "2026-08-16T10:00:00Z");
  gdd(root, ["finding", "carry", "--goal", source.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  gdd(root, ["goal", "cancel", "--goal", source.goal_id, "--approved-by", "rodney", "--reason", "stopped"]);

  const stranded = gdd(root, ["bugs", "--stranded"]);
  assert.equal(stranded.ok, true, JSON.stringify(stranded));
  const entry = stranded.findings.find((f) => f.goal_id === source.goal_id);
  assert.ok(entry, "the behavior-carried finding must still surface as stranded on its source goal's status");
  assert.equal(entry.carried_to, behavior.behavior_id);
  assert.equal(entry.goal_status, "cancelled");
});

/* ------------------------------ closure: behavior amend / behavior remove */

// verifies: B-7a5f84b4
test("behavior amend --resolves-defect resolves every finding carried to it, across goals, before clearing the defect", () => {
  const root = workspace();
  const sourceA = receivingGoal(root, "Source A reporting the same bug");
  const sourceB = receivingGoal(root, "Source B reporting the same bug");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", sourceA.goal_id, "--classification", "risk", "--summary", "discount code silently dropped, seen at checkout", "--non-blocking", "--affects", "SC-0001"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", sourceB.goal_id, "--classification", "risk", "--summary", "discount code silently dropped, seen at cart review", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Checkout applies every valid discount code to the total.", ["--applies-to", "src/checkout.ts"], "2026-08-16T09:11:00Z");

  const firstCarry = gdd(root, ["finding", "carry", "--goal", sourceA.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id, "--report", "the discount code is silently dropped"]);
  assert.equal(firstCarry.ok, true, JSON.stringify(firstCarry));
  const secondCarry = gdd(root, ["finding", "carry", "--goal", sourceB.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(secondCarry.ok, true, JSON.stringify(secondCarry));
  assert.equal(secondCarry.defect_already_open, "the discount code is silently dropped");

  const resolved = gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.deepEqual(resolved.closed_carried.slice().sort((a, b) => a.goal_id.localeCompare(b.goal_id)), [
    { goal_id: sourceA.goal_id, finding_id: "FIND-0001" },
    { goal_id: sourceB.goal_id, finding_id: "FIND-0001" },
  ]);
  assert.equal(resolved.behavior.defect, undefined);

  for (const source of [sourceA, sourceB]) {
    const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${source.goal_id}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
    assert.equal(node.status, "resolved");
    assert.equal(node.attributes.resolution, `carried to ${behavior.behavior_id}, defect resolved`);
  }
});

// verifies: B-7a5f84b4
test("behavior remove resolves every finding carried to it, naming the retirement rather than a resolved defect", () => {
  const root = workspace();
  const source = receivingGoal(root, "Reports a behavior about to retire");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", source.goal_id, "--classification", "risk", "--summary", "legacy export still runs nightly", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "The legacy export job runs nightly.", ["--applies-to", "src/legacy-export.ts"], "2026-08-16T09:20:00Z");
  gdd(root, ["finding", "carry", "--goal", source.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);

  const removed = gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id, "--approved-by", "rodney", "--reason", "the export was decommissioned"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.deepEqual(removed.closed_carried, [{ goal_id: source.goal_id, finding_id: "FIND-0001" }]);

  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${source.goal_id}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "resolved");
  assert.equal(node.attributes.resolution, `carried to ${behavior.behavior_id}, behavior retired`);
});

// verifies: B-7a5f84b4
test("behavior amend --resolves-defect refuses goal_state_unreadable when a sibling goal cannot be read, naming it, and clears nothing", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "stale cache header outlives its ttl", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Cache headers expire one hour after being set.", ["--applies-to", "src/cache.ts"], "2026-08-16T09:13:00Z");
  const carried = gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(carried.ok, true, JSON.stringify(carried));

  const sibling = receivingGoal(root, "Unreadable sibling blocking defect resolution");
  writeFileSync(join(root, `.gdd/goals/${sibling.goal_id}/graph.json`), "not json");

  const refused = gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "goal_state_unreadable");
  assert.deepEqual(refused.details.goals, [sibling.goal_id]);

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.ok(behaviorAfter.defect, "the defect must remain -- nothing was resolved while a sibling's state is unreadable");
  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried", "the finding must remain carried -- nothing was resolved");
});

// verifies: B-7a5f84b4
test("behavior remove refuses goal_state_unreadable when a sibling goal cannot be read, naming it, and retires nothing", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "footer link 404s on the pricing page", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "The footer links all resolve without a 404.", ["--applies-to", "src/footer.ts"], "2026-08-16T09:14:00Z");
  gdd(root, ["finding", "carry", "--goal", GOAL, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);

  const sibling = receivingGoal(root, "Another unreadable sibling");
  writeFileSync(join(root, `.gdd/goals/${sibling.goal_id}/graph.json`), "not json");

  const refused = gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id, "--approved-by", "rodney", "--reason", "footer was redesigned"]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "goal_state_unreadable");
  assert.deepEqual(refused.details.goals, [sibling.goal_id]);

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.equal(behaviorAfter.status, "active", "retirement must not proceed while a sibling's state is unreadable");
  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried", "the finding must remain carried -- nothing was resolved");
});

// verifies: B-4421fd23
test("goal accept and openFindingsSummary leave a finding carried to a behavior alone: reported as still open here, never swept into this goal's own closed_carried", () => {
  const root = workspace();
  const receiver = receivingGoal(root, "Receiver carrying its own finding to a behavior");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", receiver.goal_id, "--classification", "risk", "--summary", "cache stampede under load", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Cache reads are coalesced under concurrent misses.", ["--applies-to", "src/cache.ts"], "2026-08-16T09:18:00Z");
  gdd(root, ["finding", "carry", "--goal", receiver.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  satisfyAndClose(root, receiver.goal_id);

  // The receiver's own open finding is listed in Before you accept.
  const reviewed = gdd(root, ["status", "--goal", receiver.goal_id]).before_you_accept.digest;
  const accepted = gdd(root, ["goal", "accept", "--goal", receiver.goal_id, "--approved-by", "rodney", "--reviewed", reviewed]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  // A B- id can never equal this goal's own GOAL- id, so carryingSourcesOrRefuse
  // (scanning for findings carried to *this* goal) must not pick it up.
  assert.equal(accepted.event.payload.closed_carried, undefined, "a finding carried to a behavior is not something this goal's own acceptance closes");
  assert.equal(accepted.event.payload.open_findings_at_acceptance, 1);
  assert.equal(accepted.open_findings.length, 1);
  assert.equal(accepted.open_findings[0].id, "FIND-0001");
  assert.equal(accepted.open_findings[0].carried_to, behavior.behavior_id, "openFindingsSummary must pass a behavior id through unchanged");

  // Accepting the goal that raised it changes the goal's own status, not the
  // finding: still carried, still pointed at the behavior, not resolved.
  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${receiver.goal_id}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried");
  assert.equal(node.attributes.carried_to, behavior.behavior_id);
});

/**
 * SC-0006 is a claim about write ORDER, and a test only checking that both
 * writes eventually happened cannot fail if the order were reversed
 * (independent review's finding) -- a clean rollback leaves no trace of
 * which write ran first, and both goal.json/graph.json's rename-based write
 * and events.jsonl's append-based write are symmetric between a forward
 * attempt and a later restore of the same file: nothing static can make one
 * succeed and the other fail on the identical path, and this codebase does
 * not add production-code hooks purely to make a test possible (nothing
 * else here does either). So instead of interrupting a rollback mid-flight,
 * this makes the FAN-OUT ITSELF fail -- deterministically, via a
 * pre-existing chmod, the same technique the carry-side test already uses
 * -- and checks the one thing that distinguishes the two orders without any
 * race: if the fan-out runs first and fails, `writeBehavior` is never
 * reached and the defect survives; if the order were reversed (clear the
 * defect, then fan out), this exact failure would have already cleared it
 * before the fan-out ever ran. The assertion on `behaviorAfter.defect` is
 * the one a reversed order cannot pass.
 */
// verifies: B-7a5f84b4
test("behavior amend --resolves-defect: a fan-out failure leaves the defect uncleared, which only holds because the fan-out runs before the defect is cleared", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  const source = receivingGoal(root, "Source whose own fan-out write will fail");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", source.goal_id, "--classification", "risk", "--summary", "invoice total rounds the wrong way", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Invoice totals round to the nearest cent using banker's rounding.", ["--applies-to", "src/invoice.ts"], "2026-08-16T09:21:00Z");
  const carried = gdd(root, ["finding", "carry", "--goal", source.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(carried.ok, true, JSON.stringify(carried));

  const eventsPath = join(root, `.gdd/goals/${source.goal_id}/events.jsonl`);
  chmodSync(eventsPath, 0o444);
  const refused = gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"]);
  chmodSync(eventsPath, 0o644);

  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.ok(["carried_close_failed", "carried_rollback_incomplete"].includes(refused.code), refused.code);

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.ok(behaviorAfter.defect, "the defect must remain: reversing the order would have cleared it before this same failure ever happened");

  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${source.goal_id}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried", "the source's own fan-out write never completed, so its finding was never resolved");
});

/** The same deterministic order proof, on `behavior remove`'s own fan-out. */
// verifies: B-7a5f84b4
test("behavior remove: a fan-out failure leaves the behavior active, which only holds because the fan-out runs before it is retired", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  const source = receivingGoal(root, "Source whose own fan-out write will fail during a remove");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", source.goal_id, "--classification", "risk", "--summary", "legacy export drops the last row", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "The legacy export includes every row up to and including the last.", ["--applies-to", "src/legacy-export.ts"], "2026-08-16T09:23:00Z");
  const carried = gdd(root, ["finding", "carry", "--goal", source.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(carried.ok, true, JSON.stringify(carried));

  const eventsPath = join(root, `.gdd/goals/${source.goal_id}/events.jsonl`);
  chmodSync(eventsPath, 0o444);
  const refused = gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id, "--approved-by", "rodney", "--reason", "export was decommissioned"]);
  chmodSync(eventsPath, 0o644);

  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.ok(["carried_close_failed", "carried_rollback_incomplete"].includes(refused.code), refused.code);

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.equal(behaviorAfter.status, "active", "retirement must not have happened: reversing the order would have retired it before this same failure ever happened");

  const node = JSON.parse(readFileSync(join(root, `.gdd/goals/${source.goal_id}/graph.json`), "utf8")).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried");
});

/**
 * `writeBehaviorOrRollbackSources` had no test at all: this exercises its
 * ordinary path deterministically -- the fan-out resolves a real source,
 * `writeBehavior` then fails (its directory made unwritable, which blocks
 * creating its temp file regardless of when the failure is reached, so no
 * timing is involved), and the guarded rollback restores that source
 * byte-for-byte and names it in `rolled_back`.
 */
// verifies: B-df169aee
test("behavior amend --resolves-defect: when the behavior write fails after the fan-out succeeded, writeBehaviorOrRollbackSources rolls the resolved finding back and names the source it restored", () => {
  const root = workspace();
  const source = receivingGoal(root, "Source whose fan-out succeeds but the behavior write then fails");
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", source.goal_id, "--classification", "risk", "--summary", "avatar upload accepts files over the size cap", "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, "Avatar uploads are rejected past 5 megabytes.", ["--applies-to", "src/avatar.ts"], "2026-08-16T09:22:00Z");
  const carried = gdd(root, ["finding", "carry", "--goal", source.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]);
  assert.equal(carried.ok, true, JSON.stringify(carried));

  const behaviorsDir = join(root, ".gdd/behaviors");
  const beforeGraph = readFileSync(join(root, `.gdd/goals/${source.goal_id}/graph.json`), "utf8");
  // writeBehavior can never succeed, whenever it is attempted: creating its
  // temp file needs write permission on the directory, which renaming a
  // 0444 file does not (that is why the order test above uses events.jsonl,
  // not the behavior file itself, to fail a write).
  let refused;
  if (process.platform === "win32") {
    const preload = join(root, "behaviors-dir-fault.mjs");
    writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
      const prefix=${JSON.stringify(behaviorsDir + sep)};const write=fs.writeFileSync,open=fs.openSync,rename=fs.renameSync;
      const deny=(p)=>{if(String(p).startsWith(prefix)&&!fs.existsSync(p))throw Object.assign(new Error('EPERM: operation not permitted, open \\''+String(p)+'\\''),{code:'EPERM'});};
      const isWrite=(f)=>typeof f==='number'?(f&3)!==0:typeof f==='string'&&/[wa+]/.test(f);
      fs.writeFileSync=function(p,...r){deny(p);return write.call(this,p,...r);};
      fs.openSync=function(p,...r){if(isWrite(r[0]))deny(p);return open.call(this,p,...r);};
      fs.renameSync=function(a,b,...r){deny(a);deny(b);return rename.call(this,a,b,...r);};syncBuiltinESMExports();`);
    refused = gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"], { env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } });
  } else {
    chmodSync(behaviorsDir, 0o555);
    refused = gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"]);
    chmodSync(behaviorsDir, 0o755);
  }

  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "carried_close_failed", "the fan-out and its rollback both ran, and both fully succeeded");
  assert.equal(refused.details.behavior_id, behavior.behavior_id);
  assert.deepEqual(refused.details.rolled_back, [source.goal_id]);

  // The rollback put the source back exactly as it was, not merely to
  // "carried" by coincidence of some other field.
  const afterGraph = readFileSync(join(root, `.gdd/goals/${source.goal_id}/graph.json`), "utf8");
  assert.equal(afterGraph, beforeGraph, "the source goal must be restored byte-for-byte to what it was before the fan-out ran");
  const node = JSON.parse(afterGraph).nodes.find((n) => n.id === "FIND-0001");
  assert.equal(node.status, "carried");
  assert.equal(node.attributes.resolution, undefined, "no resolution should survive a rollback that undid it");

  const behaviorAfter = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8"));
  assert.ok(behaviorAfter.defect, "writeBehavior never completed, so the defect is exactly where it was");
  assert.equal(behaviorAfter.defect.report, "avatar upload accepts files over the size cap");
});

const COUNTERPART_REPORT = "A says avatar uploads stop at five megabytes; B says uploads of any size are accepted.";

/**
 * A behavior carrying a defect (from a finding carried to it) in open
 * conflict with each of `others` counterparts, under a recorder goal: the
 * shape where `behavior amend --resolves-defect --resolves-conflict` and
 * `behavior remove` write a carried source, then the receiving record,
 * then the counterparts.
 */
function carriedBehaviorInConflict(root, label, others = 1) {
  const recorder = receivingGoal(root, `Recorder for ${label}`);
  const source = receivingGoal(root, `Source for ${label}`);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", source.goal_id, "--classification", "risk", "--summary", `${label}: avatar upload accepts files over the size cap`, "--non-blocking", "--affects", "SC-0001"]);
  const behavior = captureBehavior(root, `${label}: avatar uploads are rejected past 5 megabytes.`, ["--applies-to", "src/avatar.ts"], "2026-08-16T09:30:00Z");
  assert.equal(gdd(root, ["finding", "carry", "--goal", source.goal_id, "--node", "FIND-0001", "--to-behavior", behavior.behavior_id]).ok, true);
  const counterparts = [];
  for (let i = 0; i < others; i++) {
    const other = captureBehavior(root, `${label}: avatar uploads of any size are accepted (${i}).`, ["--applies-to", "src/upload.ts"], `2026-08-16T09:3${i + 1}:00Z`);
    const reported = gdd(root, ["behavior", "report-conflict", "--behavior", behavior.behavior_id, "--with", other.behavior_id, "--kind", "contradiction", "--report", COUNTERPART_REPORT, "--goal", recorder.goal_id]);
    assert.equal(reported.ok, true, JSON.stringify(reported));
    counterparts.push(other.behavior_id);
  }
  const file = (id) => join(root, `.gdd/behaviors/${id}.json`);
  const sourceGraph = join(root, `.gdd/goals/${source.goal_id}/graph.json`);
  const snapshot = () => ({
    graph: readFileSync(sourceGraph, "utf8"),
    behavior: readFileSync(file(behavior.behavior_id), "utf8"),
    counterparts: counterparts.map((id) => readFileSync(file(id), "utf8")),
  });
  const findingStatus = () => JSON.parse(readFileSync(sourceGraph, "utf8")).nodes.find((n) => n.id === "FIND-0001").status;
  return { recorder: recorder.goal_id, source: source.goal_id, behavior: behavior.behavior_id, counterparts, file, sourceGraph, snapshot, findingStatus };
}

const amendResolvingBoth = (fx) => ["behavior", "amend", "--behavior", fx.behavior, "--statement", "Avatar uploads are rejected past 5 megabytes, with a message naming the cap.",
  "--resolves-defect", "--resolves-conflict", fx.counterparts[0], "--goal", fx.recorder];

const removeResolvingAll = (fx) => ["behavior", "remove", "--behavior", fx.behavior, "--approved-by", "rodney", "--reason", "avatar uploads were redesigned", "--goal", fx.recorder];

// verifies: B-df169aee
test("behavior amend --resolves-defect --resolves-conflict: when the counterpart write fails after the carried-source write, the carried findings are rolled back with the amended record", () => {
  const root = workspace();
  const fx = carriedBehaviorInConflict(root, "amend counterpart");
  const before = fx.snapshot();

  const refused = gddCounterpartFaulting(root, amendResolvingBoth(fx), { failRenameTo: fx.file(fx.counterparts[0]) });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(fx.findingStatus(), "carried", "the counterpart write failed, so the finding must not stay resolved against a defect the restored record still carries");
  assert.equal(refused.code, "conflict_write_incomplete", JSON.stringify(refused));
  assert.deepEqual(refused.details.written, [], "the amended record was restored");
  assert.deepEqual(refused.details.rolled_back, [fx.source], "the carried source is named as rolled back");
  assert.match(refused.message, /every carried source has been rolled back/);

  const after = fx.snapshot();
  assert.equal(after.behavior, before.behavior, "the amended record is back byte-for-byte: defect and conflict both still open");
  assert.deepEqual(after.counterparts, before.counterparts, "the counterpart was never written");
  assert.equal(after.graph, before.graph, "the source goal is restored byte-for-byte, not left with its finding resolved against a defect that is still open");
  assert.equal(fx.findingStatus(), "carried");

  // The residue is re-runnable: the same command, unfaulted, does everything.
  const retried = gdd(root, amendResolvingBoth(fx));
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.deepEqual(retried.closed_carried, [{ goal_id: fx.source, finding_id: "FIND-0001" }]);
  assert.equal(fx.findingStatus(), "resolved");
});

// verifies: B-df169aee
test("behavior amend --resolves-conflict: a carried rollback that cannot restore a source after the counterpart write fails refuses carried_rollback_incomplete naming the goal and file", () => {
  const root = workspace();
  const fx = carriedBehaviorInConflict(root, "amend unrestored");
  const before = fx.snapshot();

  const refused = gddCounterpartFaulting(root, amendResolvingBoth(fx), { failRenameTo: fx.file(fx.counterparts[0]), failWriteAfter: fx.sourceGraph });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "carried_rollback_incomplete", JSON.stringify(refused));
  assert.equal(refused.details.behavior_id, fx.behavior);
  assert.equal(refused.details.cause, "conflict_write_incomplete");
  assert.deepEqual(refused.details.restored, []);
  assert.deepEqual(refused.details.unrestored.map((entry) => [entry.goal_id, entry.file]), [[fx.source, "graph"]]);
  assert.match(refused.details.unrestored[0].error, /injected source restore failure/);
  assert.equal(fx.snapshot().behavior, before.behavior, "the behavior records were still restored");
});

// verifies: B-df169aee
test("behavior amend --resolves-conflict: when the amended record itself cannot be restored after the counterpart write fails, the carried findings stay resolved with it and the refusal says so", () => {
  const root = workspace();
  const fx = carriedBehaviorInConflict(root, "amend kept");
  const ownPath = fx.file(fx.behavior);

  const refused = gddCounterpartFaulting(root, amendResolvingBoth(fx), { failRenameTo: fx.file(fx.counterparts[0]), failRenameAfterTo: ownPath });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "conflict_write_incomplete", JSON.stringify(refused));
  assert.deepEqual(refused.details.written, [`.gdd/behaviors/${fx.behavior}.json`]);
  assert.deepEqual(refused.details.carried_kept, [{ goal_id: fx.source, finding_id: "FIND-0001" }]);
  assert.match(refused.message, /carried findings stay resolved/);
  // The amended record is on disk with its defect cleared, so rolling the
  // findings back would strand them carried to a behavior with no defect
  // left for --resolves-defect to resolve.
  assert.equal(JSON.parse(readFileSync(ownPath, "utf8")).defect, undefined);
  assert.equal(fx.findingStatus(), "resolved");
});

// verifies: B-df169aee
test("behavior remove: when a counterpart write fails after the carried-source write, the carried findings are rolled back with the retired record", () => {
  const root = workspace();
  const fx = carriedBehaviorInConflict(root, "remove counterpart");
  const before = fx.snapshot();

  const refused = gddCounterpartFaulting(root, removeResolvingAll(fx), { failRenameTo: fx.file(fx.counterparts[0]) });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(fx.findingStatus(), "carried", "the counterpart write failed, so the finding must not stay resolved against a defect the restored record still carries");
  assert.equal(refused.code, "conflict_write_incomplete", JSON.stringify(refused));
  assert.deepEqual(refused.details.written, []);
  assert.deepEqual(refused.details.rolled_back, [fx.source]);

  const after = fx.snapshot();
  assert.equal(after.behavior, before.behavior, "the behavior is active again, defect and conflict intact");
  assert.equal(JSON.parse(after.behavior).status, "active");
  assert.deepEqual(after.counterparts, before.counterparts);
  assert.equal(after.graph, before.graph, "the source goal is restored byte-for-byte");
  assert.equal(fx.findingStatus(), "carried");

  const retried = gdd(root, removeResolvingAll(fx));
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(fx.findingStatus(), "resolved");
});

// verifies: B-df169aee
test("behavior remove: when the second of two counterpart writes fails, both behavior records written so far and the carried source are all restored", () => {
  const root = workspace();
  const fx = carriedBehaviorInConflict(root, "remove second", 2);
  const before = fx.snapshot();

  const refused = gddCounterpartFaulting(root, removeResolvingAll(fx), { failRenameTo: fx.file(fx.counterparts[1]) });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(fx.findingStatus(), "carried", "the counterpart write failed, so the finding must not stay resolved against a defect the restored record still carries");
  assert.equal(refused.code, "conflict_write_incomplete", JSON.stringify(refused));
  assert.deepEqual(refused.details.rolled_back, [fx.source]);
  assert.deepEqual(fx.snapshot(), before, "retired record, first counterpart and source goal all back byte-for-byte");
  assert.equal(fx.findingStatus(), "carried");
});

// verifies: B-df169aee
test("behavior remove: a carried rollback that cannot restore a source after a counterpart write fails refuses carried_rollback_incomplete instead of conflict_write_incomplete", () => {
  const root = workspace();
  const fx = carriedBehaviorInConflict(root, "remove unrestored");
  const before = fx.snapshot();

  const refused = gddCounterpartFaulting(root, removeResolvingAll(fx), { failRenameTo: fx.file(fx.counterparts[0]), failWriteAfter: fx.sourceGraph });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "carried_rollback_incomplete", JSON.stringify(refused));
  assert.equal(refused.details.cause, "conflict_write_incomplete");
  assert.deepEqual(refused.details.unrestored.map((entry) => [entry.goal_id, entry.file]), [[fx.source, "graph"]]);
  assert.equal(fx.snapshot().behavior, before.behavior);
});

// verifies: B-df169aee
test("behavior remove: when the retired record's own write fails with counterparts pending, the carried rollback is reported on the refusal rather than folded into it", () => {
  const root = workspace();
  const fx = carriedBehaviorInConflict(root, "remove own");
  const before = fx.snapshot();

  const refused = gddCounterpartFaulting(root, removeResolvingAll(fx), { failRenameTo: fx.file(fx.behavior) });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "conflict_write_incomplete", JSON.stringify(refused));
  assert.deepEqual(refused.details.rolled_back, [fx.source]);
  assert.doesNotMatch(refused.message, /carried_close_failed|every source has been rolled back\)/, "the carried rollback is stated once, by the caller, not nested inside the conflict message");
  assert.deepEqual(fx.snapshot(), before);
});
