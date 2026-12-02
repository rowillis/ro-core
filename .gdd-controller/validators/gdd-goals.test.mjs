// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import { FIXTURE_NONE, controller, gdd, workspace, GOAL, IDEA, IDEA_NOW, fixtureDefectBehavior, startGoal, satisfyCertificationCloseChecks, draft, captureBehavior, findingNode } from "./gdd-fixture.mjs";
import { fixtureControllerArgs } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { latestCurrentEvidence, requiredRepairs } from "../lib/audit.mjs";
import { FINDING_CLOSED } from "../lib/transitions.mjs";
import { fingerprint } from "../lib/core.mjs";

// verifies: B-9d1b5da9, B-c5d4f6f1
test("invalidation retires evidence and revalidation returns claims to live", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--subject", "WORK-0001", "--kind", "test", "--verdict", "pass", "--summary", "429 on the third request"]);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "integration suite asserts the limit"]);

  const invalidated = gdd(root, ["invalidate", "--node", "SC-0001", "--reason", "criterion restated"]);
  assert.equal(invalidated.ok, true);
  const stale = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(stale.nodes.find((node) => node.id === "SC-0001").status, "invalidated");
  const retired = stale.nodes.filter((node) => node.type === "evidence" && node.status === "superseded");
  assert.ok(retired.length > 0);
  assert.ok(retired.every((node) => node.attributes.admissible === false));
  assert.ok(
    retired.every((node) => invalidated.changes.includes(`~node ${node.id} verified -> superseded`)),
    "evidence is retired through the transition table, not by writing the status directly",
  );

  const restored = gdd(root, ["revalidate", "--justification", "criterion re-measured against the new statement"]);
  assert.equal(restored.ok, true);
  const live = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(live.nodes.find((node) => node.id === "SC-0001").status, "pending");
  assert.equal(live.nodes.find((node) => node.id === "WORK-0001").status, "ready");
  assert.equal(live.nodes.find((node) => node.id === "FIND-0001").status, "resolved");
});

// verifies: B-d31cc2c2
test("amending a constraint's statement in place stales its evidence but leaves it demanding fresh evidence", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "no new dependency in the lockfile diff"]);
  const before = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(before.constraints[0].statement, "no new external dependency");

  const amended = gdd(root, ["goal", "amend", "--amend-constraint", "CON-0001=no new external dependency, prospectively", "--approved-by", "rodney"]);
  assert.equal(amended.ok, true);
  assert.deepEqual(amended.event.payload.amended, ["CON-0001"]);

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.constraints[0].statement, "no new external dependency, prospectively");
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((item) => item.id === "CON-0001");
  assert.equal(node.title, "no new external dependency, prospectively");
  assert.equal(node.attributes.statement, "no new external dependency, prospectively");

  const audit = gdd(root, ["audit"]);
  assert.ok(audit.goals[0].checks.find((item) => item.id === "constraint_evidence").errors.includes("CON-0001 lacks current passing evidence"));

  const unknown = gdd(root, ["goal", "amend", "--amend-constraint", "CON-9999=rewritten", "--approved-by", "rodney"]);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "unknown_constraint");
});

// verifies: B-2fd33dd3
test("retiring a constraint withdraws it from the goal and supersedes its node without blocking completion", () => {
  const root = workspace();
  startGoal(root);

  const retired = gdd(root, ["goal", "amend", "--retire-constraint", "CON-0001", "--approved-by", "rodney"]);
  assert.equal(retired.ok, true);
  assert.deepEqual(retired.event.payload.retired, ["CON-0001"]);

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.constraints.length, 0);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((item) => item.id === "CON-0001").status, "superseded");

  const audit = gdd(root, ["audit"]);
  assert.equal(audit.goals[0].checks.find((item) => item.id === "constraint_evidence").applicable, false);

  const again = gdd(root, ["goal", "amend", "--retire-constraint", "CON-0001", "--approved-by", "rodney"]);
  assert.equal(again.ok, false);
  assert.equal(again.code, "unknown_constraint");
});

// verifies: B-743e7ac6
test("goal amend --preserves binds a promise post-creation, shaped exactly like one bound at goal start", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "A rate-limited client receives 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"]);

  // Before this fix, a behavior discovered mid-flight had no door onto a
  // goal's preservation promise (B-743e7ac6): `--constraint` adds a bare
  // statement with no `behavior_id`, and binding was possible only at
  // `goal start`.
  const withoutApproval = gdd(root, ["goal", "amend", "--preserves", behavior.behavior_id]);
  assert.equal(withoutApproval.code, "human_authorization_required");

  const amended = gdd(root, ["goal", "amend", "--preserves", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(amended.event.payload.added, ["CON-0002"]);
  assert.deepEqual(amended.event.payload.preserved, [behavior.behavior_id]);

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  const bound = goal.constraints.find((item) => item.id === "CON-0002");
  assert.deepEqual(bound, { id: "CON-0002", statement: behavior.behavior.statement, behavior_id: behavior.behavior_id });
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  const node = graph.nodes.find((item) => item.id === "CON-0002");
  assert.equal(node.type, "constraint");
  assert.equal(node.status, "pending");
  assert.equal(node.attributes.behavior_id, behavior.behavior_id);

  const audit = gdd(root, ["audit"]);
  assert.ok(audit.goals[0].checks.find((item) => item.id === "constraint_evidence").errors.includes("CON-0002 lacks current passing evidence"));
});

// verifies: B-743e7ac6
test("goal amend --preserves refuses preserve_and_retire against a behavior the goal already promises to retire", () => {
  const root = workspace();
  const retiring = captureBehavior(root, "The old redirect handler serves unauthenticated requests.",
    ["--applies-to", "src/auth/login.ts"]);
  startGoal(root, ["--retires", retiring.behavior_id]);

  const conflict = gdd(root, ["goal", "amend", "--preserves", retiring.behavior_id, "--approved-by", "rodney"]);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "preserve_and_retire");
  assert.equal(conflict.details.behavior_id, retiring.behavior_id);
});

// verifies: B-743e7ac6
test("goal amend --preserves refuses already_preserved rather than adding a second constraint for the same behavior", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "A rate-limited client receives 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"]);
  gdd(root, ["goal", "amend", "--preserves", behavior.behavior_id, "--approved-by", "rodney"]);

  const again = gdd(root, ["goal", "amend", "--preserves", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(again.ok, false);
  assert.equal(again.code, "already_preserved");
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal(goal.constraints.filter((item) => item.behavior_id === behavior.behavior_id).length, 1);
});

// verifies: B-743e7ac6
test("goal amend --preserves refuses a retired behavior, the same PRESERVE_REFUSAL goal start already enforces", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "A rate-limited client receives 429 within three requests.",
    ["--applies-to", "src/api/limiter.ts"]);
  gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id,
    "--reason", "the limiter was removed", "--approved-by", "rodney"]);

  const refused = gdd(root, ["goal", "amend", "--preserves", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "behavior_not_active");
});

// verifies: B-392ee308
test("goal amend --retires binds a retirement promise post-creation, mirroring goal start's flat-array treatment (B-392ee308)", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);

  // Before this fix, `goal.retires` was writable only at `goal start`: a
  // goal that discovered mid-flight it had to replace a behavior, not merely
  // preserve it, had no door onto the promise.
  const withoutApproval = gdd(root, ["goal", "amend", "--retires", behavior.behavior_id]);
  assert.equal(withoutApproval.code, "human_authorization_required");

  const amended = gdd(root, ["goal", "amend", "--retires", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(amended.event.payload.retires, [behavior.behavior_id]);
  // No constraint node and no evidence demanded -- matching `goal start`'s
  // own flat-array treatment of retires, unlike preserves' constraint-node one.
  assert.deepEqual(amended.event.payload.added, []);

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.deepEqual(goal.retires, [behavior.behavior_id]);
  assert.equal(goal.constraints.length, 1, "goal.json's constraints array is unchanged by a bare --retires promise");
  assert.equal(goal.constraints.some((item) => item.behavior_id === behavior.behavior_id), false);

  // goal.constraints above is a different array from the constraint *nodes*
  // graph.json holds (a stray tx.addNode('constraint', ...) in the retires
  // loop would leave goal.constraints untouched but still add a node no
  // completion predicate reads and no other assertion here names, since
  // constraint_evidence reads goal.constraints, not graph nodes -- FIND-0008),
  // so this checks the graph directly rather than only goal.json.
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.filter((node) => node.type === "constraint").length, 1, "no constraint node is created for a bare --retires promise");
  assert.equal(graph.nodes.some((node) => node.attributes?.behavior_id === behavior.behavior_id), false);

  // No new constraint means no new evidence demand: constraint_evidence still
  // names only startGoal's own CON-0001, not a second constraint for the
  // retired behavior (a constraint_evidence error is always "<CON id> lacks
  // current passing evidence", so it can never name a B- id either way --
  // the discriminating check is the error count staying at one).
  const audit = gdd(root, ["audit"]);
  const errors = audit.goals[0].checks.find((item) => item.id === "constraint_evidence").errors;
  assert.deepEqual(errors, ["CON-0001 lacks current passing evidence"]);
});

// verifies: B-392ee308
test("goal amend --retires still requires --approved-by even alongside --trigger, because retires is not in TIGHTENING_FLAGS", () => {
  // amendNarrowsAuthorityOnly (gdd.mjs:2284-2295) waives the approver only
  // when every touched flag is in TIGHTENING_FLAGS (gdd.mjs:2282) and at
  // least one of --trigger/--risk is present; "retires" is deliberately
  // absent from that set, because binding a retirement promise is a
  // substantive commitment, not a narrowing of authority the way declaring a
  // trigger or raising risk is. This asserts the combination that a mutation
  // adding "retires" to TIGHTENING_FLAGS would slip past: --retires plus
  // --trigger, with no --approved-by, must still refuse
  // human_authorization_required rather than binding the promise with
  // payload.tightened_without_approval (FIND-0007).
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);

  const refused = gdd(root, ["goal", "amend",
    "--retires", behavior.behavior_id, "--trigger", "material_intent_change"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "human_authorization_required");

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal("retires" in goal, false);
});

// verifies: B-392ee308
test("goal amend --retires refuses preserve_and_retire against a behavior the goal already preserves", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);
  gdd(root, ["goal", "amend", "--preserves", behavior.behavior_id, "--approved-by", "rodney"]);

  const conflict = gdd(root, ["goal", "amend", "--retires", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "preserve_and_retire");
  assert.equal(conflict.details.behavior_id, behavior.behavior_id);
});

// verifies: B-743e7ac6
test("goal amend --preserves still refuses preserve_and_retire against a behavior a prior, separate amend already bound to --retires", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);
  gdd(root, ["goal", "amend", "--retires", behavior.behavior_id, "--approved-by", "rodney"]);

  const conflict = gdd(root, ["goal", "amend", "--preserves", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "preserve_and_retire");
});

// verifies: B-7c613880
test("goal amend naming both --preserves and --retires for the same behavior in one call refuses preserve_and_retire and writes neither promise", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);

  // The preserves loop runs before the retires loop in source order
  // (gdd.mjs:2341 then gdd.mjs:2370) regardless of the order the flags were
  // typed in, so the preserves loop is the one that must catch this: it
  // precomputes the full set of behaviors named on --retires *in this same
  // call* (retiresNamedThisCall, gdd.mjs) and refuses before creating any
  // constraint. Without that precomputed set, the preserves loop would
  // create a constraint for the behavior and the retires loop below would
  // then refuse over that freshly allocated, never-committed constraint id
  // (FIND-0004) — so this asserts the message names no constraint at all,
  // not merely that the refusal code matches.
  const combined = gdd(root, ["goal", "amend",
    "--preserves", behavior.behavior_id, "--retires", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(combined.ok, false);
  assert.equal(combined.code, "preserve_and_retire");
  assert.equal(combined.message, `${behavior.behavior_id} cannot be both preserved and retired by the same goal; pass only one of --preserves ${behavior.behavior_id} or --retires ${behavior.behavior_id} in this amend`);
  assert.equal("constraint_id" in combined.details, false, "no constraint was ever created, so the refusal must not name one");

  const reordered = gdd(root, ["goal", "amend",
    "--retires", behavior.behavior_id, "--preserves", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(reordered.ok, false);
  assert.equal(reordered.code, "preserve_and_retire");
  assert.equal(reordered.message, combined.message);

  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal("retires" in goal, false);
  assert.equal(goal.constraints.some((item) => item.behavior_id === behavior.behavior_id), false);
});

// verifies: B-392ee308
test("goal amend --retires refuses already_retired rather than adding the same promise twice", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);
  gdd(root, ["goal", "amend", "--retires", behavior.behavior_id, "--approved-by", "rodney"]);

  const again = gdd(root, ["goal", "amend", "--retires", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(again.ok, false);
  assert.equal(again.code, "already_retired");
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.deepEqual(goal.retires, [behavior.behavior_id]);
});

// verifies: B-392ee308
test("goal amend --retires refuses a retired behavior, the same RETIRE_REFUSAL goal start already enforces", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);
  gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id,
    "--reason", "the export endpoint was removed", "--approved-by", "rodney"]);

  const refused = gdd(root, ["goal", "amend", "--retires", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "behavior_not_active");
  // The refusal code alone does not distinguish RETIRE_REFUSAL from its
  // preserves-side sibling PRESERVE_REFUSAL (gdd.mjs:644-645) -- both raise
  // behavior_not_active. The message text is the only difference, so pin it
  // to actually hold the title's "same RETIRE_REFUSAL" claim (FIND-0010).
  assert.equal(refused.message, `${behavior.behavior_id} is retired; only an active behavior can be scheduled for retirement`);
});

// verifies: B-d5e97540
test("a retirement promise bound post-creation with goal amend --retires can later be withdrawn with --withdraw-retires", () => {
  const root = workspace();
  startGoal(root);
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);
  gdd(root, ["goal", "amend", "--retires", behavior.behavior_id, "--approved-by", "rodney"]);

  const withdrawn = gdd(root, ["goal", "amend", "--withdraw-retires", behavior.behavior_id, "--approved-by", "rodney"]);
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  assert.deepEqual(withdrawn.event.payload.withdrawn_retires, [behavior.behavior_id]);
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.equal("retires" in goal, false);
});

// verifies: B-15831227
test("human authority is required where the policy reserves it", () => {
  const root = workspace();
  startGoal(root);
  const cancelled = gdd(root, ["goal", "cancel", "--reason", "no longer needed"]);
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.code, "human_authorization_required");

  gdd(root, ["decide", "request", "--question", "Cut over during business hours?", "--trigger", "destructive_or_irreversible_effect", "--option", "off-hours", "--option", "business-hours"]);
  const invented = gdd(root, ["decide", "answer", "--node", "DEC-0001", "--choice", "weekend", "--rationale", "safer", "--approved-by", "rodney"]);
  assert.equal(invented.ok, false);
  assert.equal(invented.code, "invalid_choice");
});

// verifies: B-1de3f85c
test("a waiver requires a decision raised under the waiver trigger", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--classification", "risk", "--summary", "no rehearsal for the refund path"]);
  gdd(root, ["decide", "request", "--question", "Cut over during business hours?", "--trigger", "destructive_or_irreversible_effect", "--option", "off-hours", "--option", "business-hours"]);
  gdd(root, ["decide", "answer", "--node", "DEC-0001", "--choice", "off-hours", "--rationale", "smaller blast radius", "--approved-by", "rodney"]);

  const wrong = gdd(root, ["finding", "waive", "--node", "FIND-0001", "--decision", "DEC-0001", "--approved-by", "rodney"]);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "wrong_authorization");

  gdd(root, ["decide", "request", "--question", "Accept the missing rehearsal?", "--trigger", "risk_acceptance_or_control_waiver", "--option", "accept", "--option", "reject"]);
  gdd(root, ["decide", "answer", "--node", "DEC-0002", "--choice", "accept", "--rationale", "negligible volume", "--approved-by", "rodney"]);
  const withoutPerson = gdd(root, ["finding", "waive", "--node", "FIND-0001", "--decision", "DEC-0002"]);
  assert.equal(withoutPerson.ok, false);
  assert.equal(withoutPerson.code, "human_authorization_required");

  const waived = gdd(root, ["finding", "waive", "--node", "FIND-0001", "--decision", "DEC-0002", "--approved-by", "rodney"]);
  assert.equal(waived.ok, true);
  assert.equal(waived.event.payload.approved_by, "rodney");
});

// verifies: B-c268e6e9
test("a dry run previews a human-gated command without naming an approver, and changes nothing", () => {
  const root = workspace();
  startGoal(root);

  const cancelled = gdd(root, ["goal", "cancel", "--reason", "no longer needed", "--dry-run"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.equal(cancelled.applied, false);
  assert.equal(cancelled.dry_run, true);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).status, "active");

  // Another of the thirteen command-reachable gates, through the same function.
  gdd(root, ["decide", "request", "--question", "Cut over when?", "--trigger", "destructive_or_irreversible_effect",
    "--option", "off-hours", "--option", "business-hours"]);
  const answered = gdd(root, ["decide", "answer", "--node", "DEC-0001", "--choice", "off-hours",
    "--rationale", "smaller blast radius", "--dry-run"]);
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.equal(answered.applied, false);
  let graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((item) => item.id === "DEC-0001").status, "pending");

  gdd(root, ["decide", "answer", "--node", "DEC-0001", "--choice", "off-hours",
    "--rationale", "smaller blast radius", "--approved-by", "rodney"]);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the third request returns 429", "--reference", "test/limiter"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "the dependency manifest is unchanged", "--reference", "test/deps"]);
  satisfyCertificationCloseChecks(root, GOAL);
  assert.equal(gdd(root, ["goal", "close"]).ok, true);

  const accepted = gdd(root, ["goal", "accept", "--dry-run"]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.applied, false);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).status, "satisfied");
});

// verifies: B-c268e6e9
test("a dry run previews the gated commands that write the approver into a validated record", () => {
  const root = workspace();
  startGoal(root);

  // goal.schema.json requires granted_by on every recorded grant, so an
  // unnamed preview must not push a half-built one into the goal.
  const preauthorized = gdd(root, ["goal", "preauthorize", "--action", "deploy to staging",
    "--limit", "one region at a time", "--environment", "staging",
    "--recovery", "roll back to the previous release", "--observability", "the deploy dashboard", "--dry-run"]);
  assert.equal(preauthorized.ok, true, JSON.stringify(preauthorized));
  assert.equal(preauthorized.applied, false);
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8"));
  assert.deepEqual(goal.authority.preauthorized_actions, []);

  // behavior.schema.json requires approved_by inside the retirement record.
  const behavior = captureBehavior(root, "The legacy export endpoint streams unbounded rows.",
    ["--applies-to", "src/api/export.ts"]);
  const removed = gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id,
    "--reason", "superseded by paging", "--dry-run"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(removed.applied, false);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behavior.behavior_id}.json`), "utf8")).status, "active");

  // A reason is still required: the dry run excuses the approver, nothing else.
  assert.equal(gdd(root, ["behavior", "remove", "--behavior", behavior.behavior_id, "--dry-run"]).code, "missing_argument");

  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["work", "block", "--node", "WORK-0001"]);
  const waivedWork = gdd(root, ["work", "waive", "--node", "WORK-0001", "--reason", "descoped for now", "--dry-run"]);
  assert.equal(waivedWork.ok, true, JSON.stringify(waivedWork));
  assert.equal(waivedWork.applied, false);

  const configured = gdd(root, ["certify", "configure", "--reviewer", "grok", "--invoke", "grok -p {brief}", "--dry-run"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  assert.equal(configured.applied, false);
  assert.equal(existsSync(join(root, ".gdd/certification.json")), false);
});

// verifies: B-15831227
test("a real run still names a person, trimmed, whatever --dry-run would have excused", () => {
  const root = workspace();
  startGoal(root);

  assert.equal(gdd(root, ["goal", "cancel", "--reason", "no longer needed"]).code, "human_authorization_required");
  assert.equal(gdd(root, ["goal", "cancel", "--reason", "no longer needed", "--approved-by", "   "]).code,
    "human_authorization_required");
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).status, "active");

  const cancelled = gdd(root, ["goal", "cancel", "--reason", "no longer needed", "--approved-by", "  rodney  "]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.equal(cancelled.event.payload.approved_by, "rodney");
});

// verifies: B-15831227, B-c268e6e9
test("an approver supplied on a dry run is validated rather than ignored", () => {
  const root = workspace();
  startGoal(root);

  const blank = gdd(root, ["goal", "cancel", "--reason", "no longer needed", "--approved-by", "   ", "--dry-run"]);
  assert.equal(blank.ok, false);
  assert.equal(blank.code, "human_authorization_required");

  const bare = gdd(root, ["goal", "cancel", "--reason", "no longer needed", "--approved-by", "--dry-run"]);
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "human_authorization_required");

  const named = gdd(root, ["goal", "cancel", "--reason", "no longer needed", "--approved-by", "  rodney  ", "--dry-run"]);
  assert.equal(named.ok, true, JSON.stringify(named));
  assert.equal(named.applied, false);
  assert.equal(named.event.payload.approved_by, "rodney");
});

// verifies: B-929d9a60
test("closing refuses until every applicable predicate passes", () => {
  const root = workspace();
  startGoal(root);
  const refused = gdd(root, ["goal", "close"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "completion_not_satisfied");
  assert.ok(refused.details.failing.some((check) => check.id === "criterion_evidence"));

  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "integration suite asserts the limit"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "independent_review", "--verdict", "pass", "--summary", "no new modules in the manifest"]);
  satisfyCertificationCloseChecks(root, GOAL);
  const closed = gdd(root, ["goal", "close"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const again = gdd(root, ["goal", "close"]);
  assert.equal(again.ok, false);
  assert.equal(again.code, "already_closed");
});

// verifies: B-f25ea975
test("a later fail on the same criterion withdraws the earlier pass from the close audit", () => {
  const root = workspace();
  startGoal(root);
  gdd(root, ["work", "add", "--title", "Implement token bucket", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "integration suite asserts the limit"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "no new modules in the manifest"]);
  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "fail", "--summary", "the third request is not a 429"]);
  gdd(root, ["finding", "resolve", "--node", "FIND-0001", "--resolution", "flaky"]);

  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/graph.json`), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === "SC-0001").status, "failed");
  assert.equal(graph.nodes.find((node) => node.id === "EVD-0001").attributes.verdict, "pass");
  assert.equal(graph.nodes.find((node) => node.id === "EVD-0003").attributes.verdict, "fail");

  const criterion = gdd(root, ["audit"]).goals[0].checks.find((item) => item.id === "criterion_evidence");
  assert.equal(criterion.passed, false, "an earlier pass cannot cover a criterion whose latest current verdict is fail");
  assert.ok(criterion.errors.includes("SC-0001 lacks current passing evidence"));

  const refused = gdd(root, ["goal", "close"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "completion_not_satisfied");
  assert.ok(refused.details.failing.some((check) => check.id === "criterion_evidence"));

  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the third request is a 429 after the reset"]);
  satisfyCertificationCloseChecks(root, GOAL);
  const closed = gdd(root, ["goal", "close"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-f25ea975
test("current evidence recency compares instants, then identifiers, while filtering stale observations", () => {
  const subject = { id: "SC-0001", type: "success_criterion", status: "verified", attributes: { statement: "observed rule" } };
  const pairs = [
    ["2026-10-13T10:00:00Z", "2026-10-13T10:00:00.500Z"],
    ["2026-10-13T10:00:00.0001Z", "2026-10-13T10:00:00.0009Z"],
    ["2026-10-13T10:00:00.00010Z", "2026-10-13T10:00:00.0001001Z"],
    ["2026-10-13T10:00:00.1Z", "2026-10-13T10:00:00.11Z"],
    ["2026-10-13T10:30:00Z", "2026-10-13T07:00:00-04:00"],
    ["2026-10-13T10:00:00+02:00", "2026-10-13T09:00:00Z"],
    ["2026-10-13T10:00:00Z", "2026-10-13T10:00:00.000Z"],
    ["2026-10-13T10:00:00Z", "2026-10-13T06:00:00-04:00"],
    ["unrecognized timestamp", "2026-10-13T10:00:00Z"],
  ];
  for (const [older, newer] of pairs) {
    for (const verdict of ["pass", "fail"]) {
      const observations = [older, newer].map((observed_at, index) => ({
        id: `EVD-000${index + 1}`, type: "evidence", status: "verified", created_at: "2026-10-13T00:00:00Z",
        attributes: { subject_id: subject.id, fingerprint: fingerprint(subject.attributes), observed_at, verdict: index ? verdict : verdict === "pass" ? "fail" : "pass" },
      }));
      const rejected = [
        { ...observations[1], id: "EVD-0003", attributes: { ...observations[1].attributes, admissible: false } },
        { ...observations[1], id: "EVD-0004", attributes: { ...observations[1].attributes, fingerprint: "stale" } },
        { ...observations[1], id: "EVD-0005", status: "superseded" },
      ];
      const edges = [...observations, ...rejected].map(node => ({ source: node.id, target: subject.id, relation: "verifies" }));
      for (const ordered of [observations, observations.toReversed()]) {
        const nodes = [subject, ...ordered, ...rejected];
        const selected = latestCurrentEvidence(subject.id, nodes, new Map(nodes.map(node => [node.id, node])), edges);
        assert.equal(selected.id, "EVD-0002", `${older} / ${newer}`);
        assert.equal(selected.attributes.verdict, verdict);
      }
      delete observations[0].attributes.observed_at;
      delete observations[1].attributes.observed_at;
      observations[0].created_at = older;
      observations[1].created_at = newer;
      const nodes = [subject, ...observations];
      assert.equal(latestCurrentEvidence(subject.id, nodes, new Map(nodes.map(node => [node.id, node])), edges).id, "EVD-0002");
    }
  }
});

// verifies: B-f25ea975
test("audit criterion, constraint and certification evidence uses chronological recency", () => {
  const root = workspace();
  startGoal(root);
  for (const [subject, kind, check] of [["SC-0001", "test", "criterion_evidence"], ["CON-0001", "test", "constraint_evidence"], [GOAL, "certification", "certification_required"]]) {
    const certification = kind === "certification" ? ["--producer", "fixture coder", "--certifier", "fixture reviewer", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--repro-command", "fixture failure"] : [];
    for (const [verdict, now] of [["fail", "2026-10-13T10:00:00Z"], ["pass", "2026-10-13T10:00:00.500Z"], ["fail", "2026-10-13T06:00:00.750-04:00"]]) {
      const recorded = gdd(root, ["evidence", "record", "--subject", subject, "--kind", kind, "--verdict", verdict, "--summary", "recency fixture", ...certification], { now });
      assert.equal(recorded.ok, true, JSON.stringify(recorded));
      const result = gdd(root, ["audit"]).goals[0].checks.find(item => item.id === check);
      assert.equal(result.passed, verdict === "pass", `${subject} ${verdict}: ${JSON.stringify(result)}`);
    }
  }
});

// verifies: B-e9f7a55d, B-c90c9fc0
test("required repair regression evidence uses chronological recency and renewed assessment binding", () => {
  const work = { id: "WORK-0001", type: "work_item", status: "done", attributes: { required_repair: { subject_id: "GOAL-fixture", finding_id: "FIND-0001" } } };
  const finding = { id: "FIND-0001", type: "finding", attributes: { independent_assessment: { repair_evidence_id: "EVD-0002" } } };
  const change = { id: "SRC-0001", type: "source_change", status: "done", attributes: { paths: ["lib/repair.mjs"] } };
  const observations = ["2026-10-13T10:00:00Z", "2026-10-13T06:00:00.500-04:00"].map((observed_at, index) => ({
    id: `EVD-000${index + 1}`, type: "evidence", status: "verified",
    attributes: { subject_id: work.id, kind: "test", fingerprint: fingerprint(work.attributes), observed_at, verdict: index ? "pass" : "fail" },
  }));
  const graph = { nodes: [work, finding, change, ...observations], edges: [
    { source: work.id, target: change.id, relation: "implements" },
    ...observations.map(node => ({ source: node.id, target: work.id, relation: "verifies" })),
  ] };
  let repair = requiredRepairs(graph, "GOAL-fixture")[0];
  assert.equal(repair.evidence.id, "EVD-0002");
  assert.equal(repair.ready, true);
  assert.equal(repair.assessed, true);
  const newest = { ...observations[1], id: "EVD-0003", attributes: { ...observations[1].attributes, observed_at: "2026-10-13T10:00:00.750Z" } };
  graph.nodes.push(newest);
  graph.edges.push({ source: newest.id, target: work.id, relation: "verifies" });
  repair = requiredRepairs(graph)[0];
  assert.equal(repair.ready, true);
  assert.equal(repair.assessed, false);
  newest.attributes.verdict = "fail";
  assert.equal(requiredRepairs(graph)[0].ready, false);
});

// verifies: B-137e6fbf, B-ec06ee18
test("legacy import is recorded on the goal and sealing closes the migration", () => {
  const root = workspace();
  const imported = gdd(root, [
    "goal", "start", "--title", "Release 2025.04 checkout",
    "--outcome", "The checkout revamp is shipped",
    "--success", "orders complete end to end",
    "--legacy-source", "project/releases/release-2025.04",
    "--approved-by", "Test Approver",
    "--legacy-status", "migrated",
    "--legacy-info", "branch=release/2025.04",
  ]);
  assert.equal(imported.ok, true);
  assert.equal(imported.goal.status, "migrated");
  assert.equal(imported.goal.legacy.source, "project/releases/release-2025.04");
  assert.equal(existsSync(join(root, ".gdd/context.json")), true);
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/context.json"), "utf8")).active_goal, null);

  const duplicate = gdd(root, [
    "goal", "start", "--title", "Release 2025.04 checkout again",
    "--outcome", "The checkout revamp is shipped",
    "--success", "orders complete end to end",
    "--legacy-source", "project/releases/release-2025.04",
  ]);
  assert.equal(duplicate.code, "duplicate_legacy_source");

  const sealed = gdd(root, ["migrate", "seal", "--source-root", "project/releases"]);
  assert.equal(sealed.ok, true);
  assert.equal(sealed.ledger.entries.length, 1);
  const afterSeal = gdd(root, [
    "goal", "start", "--title", "Release 2025.05",
    "--outcome", "The next release is shipped",
    "--success", "orders complete end to end",
    "--legacy-source", "project/releases/release-2025.05",
  ]);
  assert.equal(afterSeal.code, "migration_sealed");
});

// verifies: B-4ae4d9f3
test("goal resume refuses anything that is not paused", () => {
  const root = workspace();
  startGoal(root);
  assert.equal(gdd(root, ["goal", "resume", "--reason", "already live"]).code, "not_paused");

  gdd(root, ["evidence", "record", "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  satisfyCertificationCloseChecks(root, GOAL);
  assert.equal(gdd(root, ["goal", "close"]).ok, true);
  const fromSatisfied = gdd(root, ["goal", "resume", "--reason", "reopen"]);
  assert.equal(fromSatisfied.ok, false);
  assert.equal(fromSatisfied.code, "not_paused");
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).status, "satisfied");

  // The shared fixture defect was just resolved closing the goal above, so a
  // fresh one is needed here - it stays open, since this goal never closes.
  const pauseDefect = gdd(root, ["behavior", "capture", "--statement", "Pause me fixture behaviour.",
    "--applies-to", "test/pause-me.ts", "--defect", "fixture defect for this goal only"], { now: "2026-08-19T18:00:00Z" });
  const other = gdd(root, [
    "goal", "start", "--title", "Pause me", "--outcome", "paused work can resume",
    "--success", "the criterion holds", ...FIXTURE_NONE, "--from-defect", pauseDefect.behavior_id,
  ], { now: "2026-08-19T18:00:00Z" });
  gdd(root, ["goal", "pause", "--goal", other.goal_id, "--reason", "waiting"]);
  const resumed = gdd(root, ["goal", "resume", "--goal", other.goal_id, "--reason", "ready again"]);
  assert.equal(resumed.ok, true, resumed.message);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${other.goal_id}/goal.json`), "utf8")).status, "active");
});

// verifies: B-2fd009e5
test("a failed close does not leave a verified stamp on a preserved behavior", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  const behavior = captureBehavior(root, "Checkout holds inventory for fifteen minutes.", ["--applies-to", "src/checkout/**"]);
  const goal = gdd(root, [
    "goal", "start", "--title", "Speed up checkout", "--outcome", "checkout completes faster",
    "--success", "p95 under one second", "--preserves", behavior.behavior_id,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-16T11:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "p95 measured at 780ms"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "the hold is still fifteen minutes"]);

  const eventsPath = join(root, `.gdd/goals/${goal.goal_id}/events.jsonl`);
  chmodSync(eventsPath, 0o444);
  const result = spawnSync(process.execPath, fixtureControllerArgs([
    controller, "--workspace", root, "--actor", "tester", "goal", "close", "--goal", goal.goal_id,
  ]), { encoding: "utf8" });
  chmodSync(eventsPath, 0o644);
  assert.notEqual(result.status, 0);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${goal.goal_id}/goal.json`), "utf8")).status, "active");
  const record = JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${behavior.behavior_id}.json`), "utf8"));
  assert.equal(record.verified, undefined);
  assert.equal(existsSync(join(root, ".gdd/behaviors/verifications.jsonl")), false);
});

// verifies: B-9530f83c
test("goal start's root check requires --from-plan or --from-defect, refuses both together, and exempts --legacy-source", () => {
  const root = workspace();

  const bare = gdd(root, ["goal", "start", "--title", "No root", "--outcome", "x", "--success", "y"]);
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "missing_root");

  const clean = gdd(root, ["behavior", "capture", "--statement", "The export writes one header row.", "--applies-to", "src/export.ts"]);
  const both = gdd(root, [
    "goal", "start", "--title", "Both roots", "--outcome", "an unrelated import", "--success", "it is recorded",
    ...FIXTURE_NONE, "--from-defect", clean.behavior_id, "--legacy-source", "irrelevant", "--approved-by", "Test Approver",
  ]);
  // --legacy-source bypasses the check entirely, so a --from-defect naming a
  // behaviour with no defect is never even reached here - both_roots_given
  // is specifically about --from-plan and --from-defect together.
  assert.equal(both.ok, true);
  assert.equal(both.goal.certification_required, false);

  const noDefect = gdd(root, [
    "goal", "start", "--title", "Claims a fix", "--outcome", "x", "--success", "y",
    ...FIXTURE_NONE, "--from-defect", clean.behavior_id,
  ]);
  assert.equal(noDefect.ok, false);
  assert.equal(noDefect.code, "no_defect");

  const real = gdd(root, ["behavior", "capture", "--statement", "The export writes the header row twice.",
    "--applies-to", "src/export2.ts", "--defect", "every export has a duplicated header"]);
  const fixed = gdd(root, [
    "goal", "start", "--title", "Fix the export header", "--outcome", "the header appears once",
    "--success", "the export has exactly one header row", ...FIXTURE_NONE, "--from-defect", real.behavior_id,
  ]);
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  assert.equal(fixed.goal.origin.defect_behavior_id, real.behavior_id);
  assert.equal(fixed.goal.certification_required, true);

  const plan = gdd(root, ["plan", "new", "--name", "and a defect", "--concept", "x"]);
  const bothRoots = gdd(root, [
    "goal", "start", "--title", "Named twice", "--outcome", "x", "--success", "y",
    ...FIXTURE_NONE, "--from-plan", plan.plan, "--from-defect", real.behavior_id,
  ]);
  assert.equal(bothRoots.ok, false);
  assert.equal(bothRoots.code, "both_roots_given");
});

// verifies: B-78a4ecc5
test("--from-defect refuses a retired behaviour even though behavior remove clears .defect on retirement", () => {
  const root = workspace();
  const defective = gdd(root, ["behavior", "capture", "--statement", "The export writes the header row twice.",
    "--applies-to", "src/export3.ts", "--defect", "every export has a duplicated header"]);
  gdd(root, ["behavior", "remove", "--behavior", defective.behavior_id, "--reason", "removed entirely", "--approved-by", "rodney"]);
  const retiredRecord = JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${defective.behavior_id}.json`), "utf8"));
  assert.equal(retiredRecord.status, "retired");
  assert.equal(retiredRecord.defect, undefined, "behavior remove clears .defect along with the status change");

  // A retired behaviour is no longer a falsifiable claim about the running
  // application, so naming it would let new work claim the bug-fix exemption
  // for free — both the root and its close obligation pre-satisfied at
  // creation, against a behaviour nobody is fixing. The refusal fires on
  // status alone, so it holds regardless of .defect having been cleared.
  const stale = gdd(root, ["goal", "start", "--title", "Brand new feature disguised as a bug fix",
    "--outcome", "an entirely new capability with no bug behind it",
    "--success", "the new capability is observable", ...FIXTURE_NONE, "--from-defect", defective.behavior_id]);
  assert.equal(stale.ok, false, JSON.stringify(stale));
  assert.equal(stale.code, "behavior_not_active");
});

// verifies: B-c724cbb5
test("--from-plan requires a live, fully-drafted plan, and the named idea's own plan_ids when an idea is also given", () => {
  const root = workspace();

  const missing = gdd(root, ["goal", "start", "--title", "x", "--outcome", "x", "--success", "y", ...FIXTURE_NONE, "--from-plan", "no-such-plan"]);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "unknown_plan");

  const created = gdd(root, ["plan", "new", "--name", "token exchange", "--concept", "Services exchange short-lived tokens."]);
  const stub = gdd(root, ["goal", "start", "--title", "x", "--outcome", "x", "--success", "y", ...FIXTURE_NONE, "--from-plan", created.plan]);
  assert.equal(stub.ok, false);
  assert.equal(stub.code, "plan_not_drafted");

  const path = join(root, created.plan);
  draft(path, "Workflows", "A caller asks the broker for a token, then presents it to the callee.");
  draft(path, "Specifications", "Tokens are ES256 JWTs that expire in ten minutes.");
  const planOnly = gdd(root, [
    "goal", "start", "--title", "Ship token exchange", "--outcome", "no shared secret",
    "--success", "every call carries a token", ...FIXTURE_NONE, "--from-plan", created.plan,
  ]);
  assert.equal(planOnly.ok, true, JSON.stringify(planOnly));
  assert.equal(planOnly.goal.origin.plan, created.plan);
  assert.equal(planOnly.goal.certification_required, true);
  assert.equal(planOnly.goal.origin.idea_id, undefined);

  // A live, drafted plan that is not this idea's own does not qualify.
  gdd(root, ["idea", "capture", "--title", "onboarding drop-off", "--need", "New teams abandon setup at the credentials step"], IDEA_NOW);
  const mismatch = gdd(root, [
    "goal", "start", "--title", "Wrong plan for this idea", "--outcome", "x", "--success", "y",
    "--from-idea", IDEA, ...FIXTURE_NONE, "--from-plan", created.plan,
  ]);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "plan_not_on_idea");

  // A plan drawn from the idea, drafted the same way, does.
  const ownPlan = gdd(root, ["idea", "to-plan", "--idea", IDEA], IDEA_NOW);
  const ownPath = join(root, ownPlan.plan);
  draft(ownPath, "Workflows", "A new team signs up and issues a credential.");
  draft(ownPath, "Specifications", "The credential endpoint returns a scoped key.");
  const matched = gdd(root, [
    "goal", "start", "--title", "Fix drop-off from its own plan", "--outcome", "setup completes",
    "--success", "median time under ten minutes", "--from-idea", IDEA, ...FIXTURE_NONE, "--from-plan", ownPlan.plan,
  ], IDEA_NOW);
  assert.equal(matched.ok, true, JSON.stringify(matched));
  assert.equal(matched.goal.origin.idea_id, IDEA);
  assert.equal(matched.goal.origin.plan, ownPlan.plan);
});

// verifies: B-03dc88cd, B-c724cbb5
test("a plan_ids entry backfilled by idea migrate-shape satisfies the root check exactly like one plan to-goal would have written", () => {
  const root = workspace();
  // A dlc-era idea, written directly the way it looked before the v2 remainder
  // shape existed - CON-0017's own concern, sitting right next to the root
  // check's --from-idea/--from-plan cross-check.
  const dlcIdeaId = "IDEA-2026-08-legacy-shaped-idea";
  const dlcDir = join(root, ".gdd/ideas", dlcIdeaId);
  mkdirSync(dlcDir, { recursive: true });
  writeFileSync(join(dlcDir, "idea.json"), `${JSON.stringify({
    schema_version: "1.0", id: dlcIdeaId, title: "legacy shaped idea", status: "promoted", revision: 1,
    need: "A need long enough to pass the schema, written before plan_ids existed.",
    beneficiaries: [], desired_outcomes: ["Something observable lands."], signals: [], assumptions: [],
    open_questions: [], constraints: [], risks: [], solution_options: [], evaluations: [], specifications: [],
    promoted_goal_ids: [], source: "unspecified",
    next_sequences: { SIG: 1, ASM: 1, Q: 1, OPT: 1, EVAL: 1, SPEC: 1, PLAN: 1 },
    created_at: "2026-08-01T09:00:00Z", updated_at: "2026-08-01T09:00:00Z",
  }, null, 2)}\n`);
  writeFileSync(join(dlcDir, "events.jsonl"), `${JSON.stringify({
    schema_version: "1.0", id: "EVT-000001", idea_id: dlcIdeaId, type: "idea.captured",
    timestamp: "2026-08-01T09:00:00Z", actor: "tester", operation_id: `capture-${dlcIdeaId.toLowerCase()}`,
    payload: { title: "legacy shaped idea" },
  })}\n`);

  // A plan document from the same era, already fully drafted, naming the idea
  // only through its own hand-editable "> Idea:" line - the same line
  // migrate-shape reads to backfill plan_ids, and the root check itself never
  // trusts directly.
  const planFile = ".gdd/plans/2026-08-legacy-shaped-plan.md";
  mkdirSync(join(root, ".gdd/plans"), { recursive: true });
  writeFileSync(join(root, planFile), [
    "Plan: Legacy Shaped Plan",
    "=".repeat(79),
    "",
    "> Status: Specifying",
    `> Idea: ${dlcIdeaId}`,
    "> Created: 2026-08-01",
    "",
    "## Concept",
    "",
    "A concept long enough to count as drafted.",
    "",
    "## Workflows",
    "",
    "A caller asks for the thing, then receives it.",
    "",
    "## Specifications",
    "",
    "The thing is returned within one second.",
    "",
  ].join("\n"));

  const migrated = gdd(root, ["idea", "migrate-shape"]);
  assert.equal(migrated.ok, true, JSON.stringify(migrated));
  assert.deepEqual(migrated.migrated[0].plan_ids, [planFile]);
  const record = JSON.parse(readFileSync(join(dlcDir, "idea.json"), "utf8"));
  assert.equal(record.status, "open");
  assert.deepEqual(record.plan_ids, [planFile]);

  // The backfilled entry is exactly as usable as one plan to-goal would have
  // written itself.
  const started = gdd(root, [
    "goal", "start", "--title", "Ship the legacy-shaped plan", "--outcome", "the thing is returned within one second",
    "--success", "a caller receives the thing within one second",
    "--from-idea", dlcIdeaId, ...FIXTURE_NONE, "--from-plan", planFile,
  ], { now: "2026-08-01T10:00:00Z" });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.goal.origin.idea_id, dlcIdeaId);
  assert.equal(started.goal.origin.plan, planFile);
  assert.equal(started.goal.certification_required, true);
});

// verifies: B-d673d935
test("goal start from-idea links the idea and refuses a parked one", () => {
  const root = workspace();
  gdd(root, ["idea", "capture", "--title", "onboarding drop-off", "--need", "New teams abandon setup at the credentials step"], IDEA_NOW);
  const started = gdd(root, [
    "goal", "start", "--title", "Fix drop-off", "--outcome", "setup completes",
    "--success", "median time under ten minutes", "--from-idea", IDEA,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-19T10:00:00Z" });
  assert.equal(started.ok, true, started.message);
  const idea = JSON.parse(readFileSync(join(root, ".gdd/ideas", IDEA, "idea.json"), "utf8"));
  assert.deepEqual(idea.goal_ids, [started.goal_id]);
  gdd(root, ["idea", "park", "--idea", IDEA, "--reason", "later"]);
  const parked = gdd(root, [
    "goal", "start", "--title", "Another try", "--outcome", "setup completes",
    "--success", "still under ten minutes", "--from-idea", IDEA,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now: "2026-08-19T11:00:00Z" });
  assert.equal(parked.code, "idea_parked");
});

// verifies: B-d4cdeb49
test("goal close requires the named defect retired or cleared, and treats retirement as satisfying it without --resolves-defect", () => {
  const root = workspace();
  const stillOpen = gdd(root, ["behavior", "capture", "--statement", "Export writes one header row.",
    "--applies-to", "src/export.ts", "--defect", "every export duplicates the header"]);
  const goal = gdd(root, ["goal", "start", "--title", "Fix the export bug", "--outcome", "the header appears once",
    "--success", "one header row per export", ...FIXTURE_NONE, "--from-defect", stillOpen.behavior_id], { now: "2026-08-20T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", goal.goal_id, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified"]);

  const stillDefective = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(stillDefective.ok, false);
  assert.equal(stillDefective.code, "completion_not_satisfied");
  const defectCheck = stillDefective.details.failing.find((check) => check.id === "from_defect_resolution");
  assert.ok(defectCheck, "from_defect_resolution should be a failing check");

  // Retiring the behaviour outright - a fix by removing the capability rather
  // than correcting it - satisfies the obligation with no --resolves-defect
  // step at all: from_defect_resolution treats a retired named behaviour as
  // resolved regardless of whether .defect happens to still be set, and
  // behavior remove clears it anyway.
  gdd(root, ["behavior", "remove", "--behavior", stillOpen.behavior_id, "--reason", "capability removed entirely", "--approved-by", "rodney"]);
  const behaviorAfterRemove = JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${stillOpen.behavior_id}.json`), "utf8"));
  assert.equal(behaviorAfterRemove.status, "retired");
  assert.equal(behaviorAfterRemove.defect, undefined, "behavior remove clears .defect along with the status change");

  const closedByRetirement = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(closedByRetirement.ok, true, JSON.stringify(closedByRetirement));
});

// verifies: B-4e10433c
test("from_defect_resolution does not re-apply to an already-closed goal when a later, unrelated defect is reported against the same behaviour", () => {
  const root = workspace();
  const behavior = gdd(root, ["behavior", "capture", "--statement", "Export writes one header row.",
    "--applies-to", "src/export5.ts", "--defect", "every export duplicates the header"]);
  const goal = gdd(root, ["goal", "start", "--title", "Fix the export bug once", "--outcome", "the header appears once",
    "--success", "one header row per export", ...FIXTURE_NONE, "--from-defect", behavior.behavior_id], { now: "2026-08-21T09:00:00Z" });
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", goal.goal_id, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified"]);
  // Resolved while still active, not retired, so the same behaviour can later
  // carry a genuinely new defect.
  gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"]);
  const closed = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(closed.ok, true, JSON.stringify(closed));

  gdd(root, ["behavior", "report-defect", "--behavior", behavior.behavior_id,
    "--report", "a different regression, unrelated to the fix this goal made"]);

  // The completion audit reads current state and would otherwise flag this
  // already-satisfied goal all over again for a defect it never claimed to
  // fix — from_defect_resolution has to stop applying once the goal is no
  // longer live, the same as preserved_behavior_defects already does.
  const reaudited = gdd(root, ["audit", "--goal", goal.goal_id]).goals[0];
  const defectCheck = reaudited.checks.find((item) => item.id === "from_defect_resolution");
  assert.equal(defectCheck.applicable, false, JSON.stringify(defectCheck));
  assert.equal(reaudited.passed, true, JSON.stringify(reaudited));
});

// --- A goal answers for every defect it owes (GOAL-2026-09-a-goal-answers-for-every-defect) ---

// verifies: B-aa4bf960
test("goal.resolves is written by --from-defect implicitly and by --resolves explicitly, and --resolves is legal alongside --from-plan", () => {
  const root = workspace();

  // --from-defect implies the promise, and origin is unchanged.
  const implied = gdd(root, ["behavior", "capture", "--statement", "The export writes the header row twice.",
    "--applies-to", "src/resolves-a.ts", "--defect", "duplicated header"]);
  const viaFromDefect = gdd(root, ["goal", "start", "--title", "Fix header dup", "--outcome", "the header appears once",
    "--success", "one header row per export", ...FIXTURE_NONE, "--from-defect", implied.behavior_id]);
  assert.equal(viaFromDefect.ok, true, JSON.stringify(viaFromDefect));
  assert.deepEqual(viaFromDefect.goal.resolves, [implied.behavior_id]);
  assert.equal(viaFromDefect.goal.origin.defect_behavior_id, implied.behavior_id, "origin is unchanged");
  assert.equal(Object.keys(viaFromDefect.goal.origin).length, 1, "origin gains no new property");

  // --resolves is legal alongside --from-plan: no root conflict, two defects
  // named explicitly rather than implied by a single --from-defect root.
  const explicitA = gdd(root, ["behavior", "capture", "--statement", "The exporter drops the trailing newline.",
    "--applies-to", "src/resolves-b.ts", "--defect", "missing trailing newline"]);
  const explicitB = gdd(root, ["behavior", "capture", "--statement", "The exporter mis-escapes commas.",
    "--applies-to", "src/resolves-c.ts", "--defect", "commas break the csv"]);
  const plan = gdd(root, ["plan", "new", "--name", "csv batch", "--concept", "A pile of small csv export bugs."]);
  const planPath = join(root, plan.plan);
  draft(planPath, "Workflows", "The exporter is called once per report and streams rows to disk.");
  draft(planPath, "Specifications", "Every row ends with a single newline and no unescaped comma.");
  const viaResolves = gdd(root, [
    "goal", "start", "--title", "Fix the csv batch", "--outcome", "the csv export round-trips cleanly",
    "--success", "no trailing newline is dropped", "--success", "commas never break a row",
    ...FIXTURE_NONE, "--from-plan", plan.plan, "--resolves", explicitA.behavior_id, "--resolves", explicitB.behavior_id,
  ]);
  assert.equal(viaResolves.ok, true, JSON.stringify(viaResolves));
  assert.deepEqual([...viaResolves.goal.resolves].sort(), [explicitA.behavior_id, explicitB.behavior_id].sort());
  assert.equal(viaResolves.goal.origin.plan, plan.plan);
  assert.equal(viaResolves.goal.origin.defect_behavior_id, undefined, "--resolves names no root");

  // A goal with no defect obligation at all still omits the field entirely,
  // exactly as --retires does when nothing is retired.
  assert.equal(planOnlyGoal(root).goal.resolves, undefined);
});

/** A plan-rooted goal naming no --resolves at all, for the negative case above. */
function planOnlyGoal(root) {
  const plan = gdd(root, ["plan", "new", "--name", "no defects here", "--concept", "An ordinary feature."]);
  const planPath = join(root, plan.plan);
  draft(planPath, "Workflows", "A user opens the page and sees the new widget.");
  draft(planPath, "Specifications", "The widget renders within 200ms.");
  const goal = gdd(root, ["goal", "start", "--title", "Ship the widget", "--outcome", "the widget renders",
    "--success", "it renders within 200ms", ...FIXTURE_NONE, "--from-plan", plan.plan]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  return { goal };
}

// verifies: B-d4cdeb49
test("--resolves refuses a retired or defect-free behavior by name, the same way --from-defect does", () => {
  const root = workspace();
  const plan = gdd(root, ["plan", "new", "--name", "resolves refusals", "--concept", "x"]);
  const planPath = join(root, plan.plan);
  draft(planPath, "Workflows", "x");
  draft(planPath, "Specifications", "x");

  const clean = gdd(root, ["behavior", "capture", "--statement", "The report totals reconcile.",
    "--applies-to", "src/resolves-d.ts"]);
  const noDefect = gdd(root, [
    "goal", "start", "--title", "Claims a fix with no defect", "--outcome", "x", "--success", "y",
    ...FIXTURE_NONE, "--from-plan", plan.plan, "--resolves", clean.behavior_id,
  ]);
  assert.equal(noDefect.ok, false);
  assert.equal(noDefect.code, "no_defect");
  assert.equal(noDefect.details.behavior_id, clean.behavior_id, "the refusal names which behavior failed");

  const defective = gdd(root, ["behavior", "capture", "--statement", "The report totals double-count refunds.",
    "--applies-to", "src/resolves-e.ts", "--defect", "refunds are counted twice"]);
  gdd(root, ["behavior", "remove", "--behavior", defective.behavior_id, "--reason", "removed entirely", "--approved-by", "rodney"]);
  const retired = gdd(root, [
    "goal", "start", "--title", "Claims a fix on a retired behavior", "--outcome", "x", "--success", "y",
    ...FIXTURE_NONE, "--from-plan", plan.plan, "--resolves", defective.behavior_id,
  ]);
  assert.equal(retired.ok, false);
  assert.equal(retired.code, "behavior_not_active");
  assert.equal(retired.details.behavior_id, defective.behavior_id, "the refusal names which behavior failed");
});

// verifies: B-4e10433c
test("from_defect_resolution reads goal.resolves and reports every unresolved behavior in one refusal", () => {
  const root = workspace();
  const first = gdd(root, ["behavior", "capture", "--statement", "The exporter drops the trailing newline.",
    "--applies-to", "src/resolves-f.ts", "--defect", "missing trailing newline"]);
  const second = gdd(root, ["behavior", "capture", "--statement", "The exporter mis-escapes commas.",
    "--applies-to", "src/resolves-g.ts", "--defect", "commas break the csv"]);
  const plan = gdd(root, ["plan", "new", "--name", "csv batch two", "--concept", "x"]);
  const planPath = join(root, plan.plan);
  draft(planPath, "Workflows", "x");
  draft(planPath, "Specifications", "x");
  const goal = gdd(root, [
    "goal", "start", "--title", "Fix the csv batch, take two", "--outcome", "the csv export round-trips cleanly",
    "--success", "no trailing newline is dropped", "--success", "commas never break a row",
    ...FIXTURE_NONE, "--from-plan", plan.plan, "--resolves", first.behavior_id, "--resolves", second.behavior_id,
  ]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0002", "--kind", "test", "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", goal.goal_id, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified"]);

  // Neither defect is resolved yet: one refusal names both, not just the first.
  const blocked = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "completion_not_satisfied");
  const check = blocked.details.failing.find((item) => item.id === "from_defect_resolution");
  assert.ok(check, "from_defect_resolution should be a failing check");
  assert.equal(check.errors.length, 2, `expected one error per unresolved behavior: ${JSON.stringify(check.errors)}`);
  assert.ok(check.errors.some((line) => line.includes(first.behavior_id)));
  assert.ok(check.errors.some((line) => line.includes(second.behavior_id)));

  // Resolving only one still leaves the other named.
  gdd(root, ["behavior", "amend", "--behavior", first.behavior_id, "--resolves-defect"]);
  const stillOne = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(stillOne.ok, false);
  const stillCheck = stillOne.details.failing.find((item) => item.id === "from_defect_resolution");
  assert.equal(stillCheck.errors.length, 1);
  assert.ok(stillCheck.errors[0].includes(second.behavior_id));

  gdd(root, ["behavior", "amend", "--behavior", second.behavior_id, "--resolves-defect"]);
  const closed = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-888543cc
test("--withdraw-resolves of a --from-defect goal's own root stays owed even with another --resolves entry left in the list, and the payload says so", () => {
  const root = workspace();
  const rootBehaviour = gdd(root, ["behavior", "capture",
    "--statement", "The importer accepts a header row and skips it",
    "--applies-to", "lib/import-both.mjs", "--defect", "the header row is left in the output"]).behavior_id;
  const extraBehaviour = gdd(root, ["behavior", "capture",
    "--statement", "The importer normalizes line endings",
    "--applies-to", "lib/import-both.mjs", "--defect", "line endings are left mixed"]).behavior_id;

  // --resolves is legal alongside --from-defect too, not only --from-plan:
  // the root implies one entry and --resolves adds a second.
  const created = gdd(root, ["goal", "start", "--title", "Importer rework, both defects", "--slug", "importer-rework-both",
    "--outcome", "The importer reads the newer format without losing the older one",
    "--success", "Both formats round-trip",
    ...FIXTURE_NONE, "--from-defect", rootBehaviour, "--resolves", extraBehaviour]);
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.deepEqual([...created.goal.resolves].sort(), [rootBehaviour, extraBehaviour].sort());
  assert.equal(created.goal.origin.defect_behavior_id, rootBehaviour);

  // Withdraw the root's own resolves entry while the other survives, so
  // goal.resolves ends up non-empty ([extraBehaviour]) — exactly the case a
  // fallback keyed on an empty list would miss, and the union must still
  // catch.
  const withdrawn = gdd(root, ["goal", "amend", "--goal", created.goal_id,
    "--approved-by", "Rodney Willis", "--withdraw-resolves", rootBehaviour]);
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
  assert.deepEqual(withdrawn.event.payload.withdrawn_resolves, [rootBehaviour]);
  // The payload must not let the caller believe the root obligation is gone.
  assert.deepEqual(withdrawn.event.payload.still_owed_via_origin, [rootBehaviour]);

  const afterWithdraw = JSON.parse(readFileSync(join(root, `.gdd/goals/${created.goal_id}/goal.json`), "utf8"));
  assert.deepEqual(afterWithdraw.resolves, [extraBehaviour]);
  assert.equal(afterWithdraw.origin.defect_behavior_id, rootBehaviour);

  gdd(root, ["work", "add", "--goal", created.goal_id, "--title", "build it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", created.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "both formats round-trip in the suite"]);
  gdd(root, ["evidence", "record", "--goal", created.goal_id, "--subject", created.goal_id, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified"]);

  // Only extraBehaviour's defect was ever cleared. If the union had a hole,
  // this close would wrongly succeed with the root's own defect still open.
  gdd(root, ["behavior", "amend", "--behavior", extraBehaviour, "--resolves-defect"]);
  const stillBlocked = gdd(root, ["goal", "close", "--goal", created.goal_id]);
  assert.equal(stillBlocked.ok, false, JSON.stringify(stillBlocked));
  const check = stillBlocked.details.failing.find((item) => item.id === "from_defect_resolution");
  assert.ok(check, "from_defect_resolution should still be failing on the root behaviour");
  assert.ok(check.errors.some((line) => line.includes(rootBehaviour)), "the root's own defect must still be named");
  assert.ok(!check.errors.some((line) => line.includes(extraBehaviour)), "the already-resolved entry must not be named again");

  // Resolving the root behaviour's own defect finally clears the obligation.
  gdd(root, ["behavior", "amend", "--behavior", rootBehaviour, "--resolves-defect"]);
  const closed = gdd(root, ["goal", "close", "--goal", created.goal_id]);
  assert.equal(closed.ok, true, JSON.stringify(closed.details ?? closed));
});

// verifies: B-4e10433c
test("from_defect_resolution falls back to origin.defect_behavior_id when goal.resolves is absent, matching every pre-existing snapshot", () => {
  const root = workspace();
  const behavior = gdd(root, ["behavior", "capture", "--statement", "Export writes one header row.",
    "--applies-to", "src/resolves-h.ts", "--defect", "every export duplicates the header"]);
  const goal = gdd(root, ["goal", "start", "--title", "Fix the export bug pre-resolves", "--outcome", "the header appears once",
    "--success", "one header row per export", ...FIXTURE_NONE, "--from-defect", behavior.behavior_id], { now: "2026-08-22T09:00:00Z" });

  // Strip goal.resolves to reproduce the shape every snapshot written before
  // this field existed actually has on disk: origin.defect_behavior_id alone.
  const path = join(root, ".gdd/goals", goal.goal_id, "goal.json");
  const snapshot = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(snapshot.resolves, [behavior.behavior_id], "goal start should still set resolves implicitly");
  delete snapshot.resolves;
  writeFileSync(path, JSON.stringify(snapshot, null, 2));

  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "observed"]);
  gdd(root, ["evidence", "record", "--goal", goal.goal_id, "--subject", goal.goal_id, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified"]);

  const stillOpen = gdd(root, ["audit", "--goal", goal.goal_id]).goals[0];
  const defectCheck = stillOpen.checks.find((check) => check.id === "from_defect_resolution");
  assert.equal(defectCheck.applicable, true, "the fallback to origin.defect_behavior_id must still apply");
  assert.equal(defectCheck.passed, false);

  gdd(root, ["behavior", "amend", "--behavior", behavior.behavior_id, "--resolves-defect"]);
  const closed = gdd(root, ["goal", "close", "--goal", goal.goal_id]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

/* a person's waiver of the goal test requirement, against close's other refusals and its failures */

const TEST_WAIVER = "CI run 42 passed on the merge, see https://ci.example/42";

// A preload (`node --import`): once the goal's events log holds goal.satisfied,
// every read of the named file throws -- a post-commit output step failing.
const SATISFIED_READ_FAULT = `data:text/javascript,${encodeURIComponent(`
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { GDD_FIXTURE_THROW_READ: target, GDD_FIXTURE_THROW_EVENTS: events } = process.env;
const original = fs.readFileSync;
fs.readFileSync = function readFileSync(path, ...rest) {
  if (String(path) === target && original(events, "utf8").includes('"type":"goal.satisfied"')) throw new Error("injected post-commit read failure");
  return original.call(this, path, ...rest);
};
syncBuiltinESMExports();
`)}`;

/**
 * A registry goal whose only unmet close predicate is its missing test
 * registry. Close runs through `waivedClose`, not `gdd`, because the fixture
 * `gdd` strips the test gate before every close and a waiver would answer nothing.
 */
function goalNeedingOnlyATestWaiver(root) {
  startGoal(root);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${GOAL}/goal.json`), "utf8")).test_registry_required, true);
  for (const subject of ["SC-0001", "CON-0001"]) {
    gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", subject, "--kind", "test", "--verdict", "pass", "--summary", `${subject} observed for the waiver fixture`]);
  }
  satisfyCertificationCloseChecks(root, GOAL);
}

function waivedClose(root, flags = ["--waive-test-run", TEST_WAIVER, "--approved-by", "A Person"], env = {}) {
  const preload = env.GDD_FIXTURE_THROW_READ ? ["--import", SATISFIED_READ_FAULT] : [];
  const result = spawnSync(process.execPath, fixtureControllerArgs([...preload, controller, "--workspace", root, "--actor", "tester", "goal", "close", "--goal", GOAL, "--json", ...flags]), {
    encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1", ...env },
  });
  assert.ok(result.stdout, `no output from goal close\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status, stderr: result.stderr };
}

function goalFiles(root) {
  return Object.fromEntries(["goal.json", "graph.json", "events.jsonl", "goal.md"].map((name) => [name, readFileSync(join(root, `.gdd/goals/${GOAL}`, name), "utf8")]));
}

// verifies: B-2f5b07fa, B-eb36f252
test("a waived close whose write fails leaves no partial waiver and no satisfaction", { skip: process.getuid?.() === 0 }, () => {
  const root = workspace();
  goalNeedingOnlyATestWaiver(root);
  assert.equal(waivedClose(root, ["--dry-run", "--waive-test-run", TEST_WAIVER, "--approved-by", "A Person"]).ok, true, "the fixture is closable with the waiver");
  const before = goalFiles(root);
  const eventsPath = join(root, `.gdd/goals/${GOAL}/events.jsonl`);
  chmodSync(eventsPath, 0o444);
  let refused;
  try {
    refused = waivedClose(root);
  } finally {
    chmodSync(eventsPath, 0o644);
  }
  assert.equal(refused.ok, false, JSON.stringify(refused).slice(0, 1500));
  assert.notEqual(refused.status, 0);
  assert.deepEqual(goalFiles(root), before, "goal, graph, events and projection are as they were");
  const status = gdd(root, ["status", "--goal", GOAL]);
  assert.equal(JSON.parse(before["goal.json"]).status, "active");
  assert.equal(Object.hasOwn(status, "test_run_waiver"), false);
  assert.ok(!status.before_you_accept?.entries?.some((row) => row.kind === "test_waiver"));
  // Nothing half-written stands in the way: the same waived close then succeeds once.
  const closed = waivedClose(root);
  assert.equal(closed.ok, true, JSON.stringify(closed).slice(0, 1500));
  assert.equal(goalFiles(root)["events.jsonl"].split("\n").filter((line) => line.includes('"type":"goal.satisfied"')).length, 1);
});

// verifies: B-2f5b07fa, B-053e78d2
test("a waived close whose post-commit output fails stays committed, and status still shows the waiver", () => {
  const root = workspace();
  goalNeedingOnlyATestWaiver(root);
  const closed = waivedClose(root, undefined, {
    GDD_FIXTURE_THROW_READ: join(root, `.gdd/goals/${GOAL}/graph.json`),
    GDD_FIXTURE_THROW_EVENTS: join(root, `.gdd/goals/${GOAL}/events.jsonl`),
  });
  assert.equal(closed.ok, true, JSON.stringify(closed).slice(0, 1500));
  assert.equal(closed.status, 0);
  const failed = closed.warnings.find((row) => row.code === "before_you_accept_failed");
  assert.ok(failed, JSON.stringify(closed.warnings));
  assert.match(failed.message, /is committed, but .*injected post-commit read failure/);
  assert.equal(closed.before_you_accept, undefined);
  assert.equal(closed.test_run_waiver.reason, TEST_WAIVER);
  const satisfied = goalFiles(root)["events.jsonl"].trim().split("\n").map((line) => JSON.parse(line)).filter((event) => event.type === "goal.satisfied");
  assert.equal(satisfied.length, 1);
  assert.deepEqual(satisfied[0].payload.test_run_waiver, closed.test_run_waiver);
  // A later reader recovers the committed waiver whole.
  const status = gdd(root, ["status", "--goal", GOAL]);
  assert.equal(JSON.parse(goalFiles(root)["goal.json"]).status, "satisfied");
  const { warnings, ...recorded } = status.test_run_waiver;
  assert.deepEqual(recorded, satisfied[0].payload.test_run_waiver);
  assert.ok(warnings.length > 0);
  const row = status.before_you_accept.entries.at(-1);
  assert.equal(row.kind, "test_waiver");
  assert.equal(row.source, satisfied[0].id);
  assert.ok(row.text.includes(JSON.stringify(TEST_WAIVER)));
});

// verifies: B-2f5b07fa
test("a waiver passes over no blocking finding, failed certification, or unreadable goal or catalog state", () => {
  const root = workspace();
  goalNeedingOnlyATestWaiver(root);
  const goalDir = join(root, `.gdd/goals/${GOAL}`);
  const refusedUnchanged = (label) => {
    const before = goalFiles(root);
    const refused = waivedClose(root);
    assert.equal(refused.ok, false, `${label}: ${JSON.stringify(refused).slice(0, 1500)}`);
    assert.deepEqual(goalFiles(root), before, `${label}: nothing written`);
    assert.doesNotMatch(before["events.jsonl"], /"type":"goal\.satisfied"/, label);
    return refused;
  };

  const finding = gdd(root, ["finding", "add", "--goal", GOAL, "--why", "the limiter resets its counter, so the criterion does not hold", "--classification", "defect",
    "--summary", "counter resets on deploy", "--affects", "SC-0001", "--blocking"]);
  assert.equal(finding.ok, true, JSON.stringify(finding));
  assert.equal(findingNode(root, GOAL, finding.event.payload.node_id).attributes.blocking, true, JSON.stringify(finding).slice(0, 1500));
  const blocked = refusedUnchanged("blocking finding");
  assert.equal(blocked.code, "completion_not_satisfied");
  assert.deepEqual(blocked.details.failing.map((row) => row.id), ["blocking_findings"]);
  assert.equal(gdd(root, ["finding", "resolve", "--goal", GOAL, "--node", finding.event.payload.node_id, "--resolution", "the counter now survives a deploy"]).ok, true);

  const failedCertification = gdd(root, ["evidence", "record", "--goal", GOAL, "--subject", GOAL, "--kind", "certification", "--verdict", "fail", "--producer", "opus/reasoning",
    "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--repro-command", "node --test test/limiter.test.mjs", "--summary", "certification failed for the waiver fixture"]);
  assert.equal(failedCertification.ok, true, JSON.stringify(failedCertification).slice(0, 1500));
  const uncertified = refusedUnchanged("failed certification");
  assert.equal(uncertified.code, "completion_not_satisfied");
  assert.ok(uncertified.details.failing.some((row) => row.id === "certification_required"), JSON.stringify(uncertified.details));
  satisfyCertificationCloseChecks(root, GOAL);
  // The failed certification filed its own blocking finding; the repair answers it.
  const graph = JSON.parse(goalFiles(root)["graph.json"]);
  for (const node of graph.nodes.filter((item) => item.type === "finding" && !FINDING_CLOSED.includes(item.status))) {
    assert.equal(gdd(root, ["finding", "resolve", "--goal", GOAL, "--node", node.id, "--resolution", "certification passed again after the repair"]).ok, true);
  }

  for (const name of ["graph.json", "goal.json"]) {
    const path = join(goalDir, name);
    const bytes = readFileSync(path, "utf8");
    writeFileSync(path, "{ not json");
    const refused = waivedClose(root);
    assert.equal(refused.code, "unreadable_state", `${name}: ${JSON.stringify(refused).slice(0, 1500)}`);
    assert.equal(readFileSync(path, "utf8"), "{ not json", `${name}: left for repair, not overwritten`);
    writeFileSync(path, bytes);
    assert.doesNotMatch(readFileSync(join(goalDir, "events.jsonl"), "utf8"), /"type":"goal\.satisfied"/, name);
  }

  const behaviorPath = join(root, `.gdd/behaviors/${fixtureDefectBehavior(root)}.json`);
  const behaviorBytes = readFileSync(behaviorPath, "utf8");
  writeFileSync(behaviorPath, "{ not json");
  const unreadableCatalog = refusedUnchanged("unreadable catalog");
  assert.equal(unreadableCatalog.code, "completion_not_satisfied", JSON.stringify(unreadableCatalog).slice(0, 1500));
  assert.deepEqual(unreadableCatalog.details.failing.map((row) => row.id), ["from_defect_resolution"]);
  assert.match(unreadableCatalog.details.failing[0].errors[0], /could not be read/);
  assert.deepEqual(waivedClose(root, ["--dry-run"]).details.failing, unreadableCatalog.details.failing, "a close without the waiver refuses the same way");
  writeFileSync(behaviorPath, behaviorBytes);

  // With every non-test predicate repaired, the same waiver closes the goal.
  const closed = waivedClose(root);
  assert.equal(closed.ok, true, JSON.stringify(closed).slice(0, 1500));
  assert.deepEqual(closed.test_run_waiver.unmet.map((row) => row.refusal_code), ["registry_missing"]);
});

