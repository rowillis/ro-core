// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlan, withMeta } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";
import { FIXTURE_NONE, controller, gdd, workspace, defectBehavior, plainBehavior, retire, goalFromDisk, draft, defectPlan } from "./defect-plan-fixture.mjs";


// verifies: B-fc5f9022
test("gdd bugs marks a defect claimed by a plan's Resolves callout, and unclaimed when nothing names it", (t) => {
  const root = workspace(t);
  const claimed = defectBehavior(root, "A defect a plan has already rooted itself at.");
  const unclaimed = defectBehavior(root, "A defect nothing has picked up yet.");
  const { plan } = defectPlan(root, "already-planned", [claimed]);

  const bugs = gdd(root, ["bugs"]);
  const claimedRow = bugs.defects.find((row) => row.behavior_id === claimed);
  const unclaimedRow = bugs.defects.find((row) => row.behavior_id === unclaimed);
  assert.equal(claimedRow.claimed, true, JSON.stringify(claimedRow));
  assert.deepEqual(claimedRow.claimed_by_plans, [plan]);
  assert.deepEqual(claimedRow.claimed_by_goals, []);
  assert.deepEqual(claimedRow.carried_findings, []);

  assert.equal(unclaimedRow.claimed, false, JSON.stringify(unclaimedRow));
  assert.deepEqual(unclaimedRow.claimed_by_plans, []);
  assert.deepEqual(unclaimedRow.claimed_by_goals, []);
});


// verifies: B-ee9a918c, B-64cbf58a
test("gdd bugs marks a defect claimed through a legacy origin.defect_behavior_id-only goal snapshot, with resolves absent", (t) => {
  const root = workspace(t);
  const claimed = defectBehavior(root, "A defect claimed only by a pre-resolves goal snapshot.");

  // --from-defect itself always sets both origin.defect_behavior_id and
  // resolves identically now (see the goal-close test of the same shape
  // above); the nine pre-existing snapshots completion-policy.md accounts
  // for have only the origin field, so that shape is simulated by hand to
  // prove the goals half of the join reads the union, not resolves alone.
  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", claimed,
    "--title", "Fix the claimed defect directly",
    "--outcome", "The claimed defect stops happening",
    "--success", "it no longer reproduces",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalPath = join(root, ".gdd/goals", started.goal_id, "goal.json");
  const legacyGoal = JSON.parse(readFileSync(goalPath, "utf8"));
  assert.deepEqual(legacyGoal.resolves, [claimed]);
  delete legacyGoal.resolves;
  writeFileSync(goalPath, JSON.stringify(legacyGoal, null, 2));

  const row = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === claimed);
  assert.equal(row.claimed, true, JSON.stringify(row));
  assert.deepEqual(row.claimed_by_goals, [started.goal_id]);
  assert.deepEqual(row.claimed_by_plans, []);
});


// verifies: B-ee9a918c, B-64cbf58a
test("gdd bugs' claimed_by_goals matches a --from-plan goal through goal.resolves alone, with no origin.defect_behavior_id to fall back on", (t) => {
  const root = workspace(t);
  const claimed = defectBehavior(root, "A defect a --from-plan goal owes, with no origin defect field at all.");
  const { plan } = defectPlan(root, "from-plan-only-claim", [claimed]);

  // plan emit roots the goal at the plan, not at the behavior directly: it
  // never sets origin.defect_behavior_id (only --from-defect does), so this
  // goal's only claim on `claimed` runs through goal.resolves. If the
  // `(goal.resolves || []).includes(behaviorId)` clause in defectClaims were
  // ever dropped, this is the shape that would go unnoticed -- unlike the
  // legacy-snapshot test above, there is no origin field here to catch it.
  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "the defect stops happening", "--success", "it no longer reproduces",
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const goal = goalFromDisk(root, emitted.goal_id);
  assert.deepEqual(goal.resolves, [claimed]);
  assert.equal(goal.origin?.defect_behavior_id, undefined, "a --from-plan goal must not carry origin.defect_behavior_id");

  const row = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === claimed);
  assert.deepEqual(row.claimed_by_goals, [emitted.goal_id], JSON.stringify(row));
});


// verifies: B-800256c0
test("gdd bugs marks a defect claimed: null, not false, when a genuinely unreadable plan or goal might already claim it", (t) => {
  const root = workspace(t);
  const confirmed = defectBehavior(root, "A defect a working plan already claims, regardless of unrelated broken files.");
  const uncertain = defectBehavior(root, "A defect nothing readable claims, while something unreadable might.");
  const { plan } = defectPlan(root, "confirmed-claim", [confirmed]);

  // A healthy goal, used only to scope the `bugs --goal` call below away
  // from the corrupted one -- gathering `findings` reads every goal in
  // `--goal`'s scope directly with no unreadable-goal tolerance of its own,
  // a pre-existing, separate gap this test does not exercise. The `defects`
  // list this test actually checks is never scoped by `--goal` (by design,
  // so a workspace can report defects with no live goal at all), so it
  // still scans the corrupted goal underneath.
  const driver = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", defectBehavior(root, "Unrelated fixture root, just to scope --goal."),
    "--title", "A healthy driver goal", "--outcome", "irrelevant", "--success", "irrelevant",
  ]);
  assert.equal(driver.ok, true, JSON.stringify(driver));

  // A genuinely unreadable plan and a genuinely unreadable goal, neither
  // related to either fixture defect above -- either one could, for all
  // this command knows, name `uncertain` on its own > Resolves: or
  // resolves, since it cannot be read to check. A directory with a `.md`
  // name makes readFileSync throw rather than parsePlan refuse cleanly --
  // the same fixture v2.test.mjs already uses to prove this exact case is
  // "unreadable, not a crash". This must stay a genuine failure, not a
  // not_a_plan one -- that shape is covered separately below, and must NOT
  // land here or this test would stop proving what it claims to.
  mkdirSync(join(root, ".gdd/plans/0000-stray-dir.md"));
  const corrupted = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", defectBehavior(root, "Unrelated fixture root, only here to get corrupted."),
    "--title", "A goal about to be corrupted", "--outcome", "irrelevant", "--success", "irrelevant",
  ]);
  assert.equal(corrupted.ok, true, JSON.stringify(corrupted));
  writeFileSync(join(root, ".gdd/goals", corrupted.goal_id, "goal.json"), "{ not valid json");

  const bugs = gdd(root, ["bugs", "--goal", driver.goal_id]);
  assert.equal(bugs.ok, true, JSON.stringify(bugs));
  const confirmedRow = bugs.defects.find((d) => d.behavior_id === confirmed);
  const uncertainRow = bugs.defects.find((d) => d.behavior_id === uncertain);

  // A real claim wins outright -- an unrelated broken file elsewhere cannot
  // downgrade a confirmed `true` back to unknown.
  assert.equal(confirmedRow.claimed, true, JSON.stringify(confirmedRow));
  assert.deepEqual(confirmedRow.claimed_by_plans, [plan]);

  // Nothing readable claims this one, but the unreadable plan or the
  // corrupted goal might -- neither can be ruled out, so this must not
  // read `false`.
  assert.equal(uncertainRow.claimed, null, JSON.stringify(uncertainRow));
  assert.deepEqual(uncertainRow.claimed_by_plans, []);
  assert.deepEqual(uncertainRow.claimed_by_goals, []);
  assert.deepEqual(uncertainRow.unreadable_plans, [".gdd/plans/0000-stray-dir.md"]);
  assert.ok(uncertainRow.unreadable_goals.includes(corrupted.goal_id), JSON.stringify(uncertainRow));
});


// verifies: B-800256c0
test("gdd bugs does not let a not_a_plan file -- one that opens fine and definitively is not a plan document -- make an unclaimed defect read as uncertain", (t) => {
  const root = workspace(t);
  const unclaimed = defectBehavior(root, "A defect nothing claims, sharing a workspace with an unrelated non-plan file.");

  // Reads fine; simply is not a plan document (`gdd plans --plan` on this
  // exact shape returns not_a_plan, not an error) -- unlike the mkdirSync
  // fixture above, there is nothing here readFileSync or parsePlan cannot
  // get through. It has no > Resolves: line because it is not the kind of
  // file that has one, so it must not read as "might claim this".
  writeFileSync(join(root, ".gdd/plans/manual-test-notes.md"), "Manual test script: something unrelated\n===\n\nNot a plan.\n");

  const row = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === unclaimed);
  assert.equal(row.claimed, false, JSON.stringify(row));
  assert.deepEqual(row.claimed_by_plans, []);
  assert.equal("unreadable_plans" in row, false, JSON.stringify(row));
});


// verifies: B-b61a38ea, B-ee9a918c, B-f073db3e
test("gdd bugs excludes a cancelled or migrated goal's claim from claimed_by_goals, matching the same skip goalsCarryingTo applies to the two statuses inside its own body -- a paused goal still counts, and so does a satisfied or accepted one whose last-satisfied moment is not before the defect's own at", (t) => {
  const root = workspace(t);
  const cancelledClaim = defectBehavior(root, "A defect a goal claimed before being cancelled.");
  const migratedClaim = defectBehavior(root, "A defect a goal claimed before being marked migrated.");
  const pausedClaim = defectBehavior(root, "A defect a goal still claims while merely paused.");
  const satisfiedClaim = defectBehavior(root, "A defect a goal still claims once satisfied.");
  const acceptedClaim = defectBehavior(root, "A defect a goal still claims once accepted.");

  const cancelled = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", cancelledClaim,
    "--title", "A goal about to be cancelled", "--outcome", "irrelevant", "--success", "irrelevant",
  ]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  const cancel = gdd(root, ["goal", "cancel", "--goal", cancelled.goal_id, "--approved-by", "tester", "--reason", "no longer needed"]);
  assert.equal(cancel.ok, true, JSON.stringify(cancel));

  const migrated = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", migratedClaim,
    "--title", "A goal about to be marked migrated", "--outcome", "irrelevant", "--success", "irrelevant",
  ]);
  assert.equal(migrated.ok, true, JSON.stringify(migrated));
  // `goal start --legacy-source ... --legacy-status migrated` is a live
  // command that can put a goal into this status, but reaching it that way
  // would drag the whole legacy-import path (--legacy-source, the migration
  // seal) into a fixture that only needs the status itself. Written directly
  // onto the goal's own snapshot instead -- unlike the legacy-origin test
  // above, which simulates a shape no live command produces at all, this is
  // only sidestepping an unrelated live command's extra ceremony.
  const migratedPath = join(root, ".gdd/goals", migrated.goal_id, "goal.json");
  const migratedGoal = JSON.parse(readFileSync(migratedPath, "utf8"));
  migratedGoal.status = "migrated";
  writeFileSync(migratedPath, JSON.stringify(migratedGoal, null, 2));

  const paused = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", pausedClaim,
    "--title", "A goal that pauses but keeps its claim", "--outcome", "irrelevant", "--success", "irrelevant",
  ]);
  assert.equal(paused.ok, true, JSON.stringify(paused));
  const pause = gdd(root, ["goal", "pause", "--goal", paused.goal_id]);
  assert.equal(pause.ok, true, JSON.stringify(pause));

  // satisfied and accepted are the other two GOAL_TERMINAL statuses
  // (lib/transitions.mjs) besides cancelled and migrated. Unlike cancelled
  // and migrated, these two are also subject to the currency check
  // (lastSatisfiedAt(...) < defectAt): here the goal.json is written
  // directly rather than through a command, so its event log carries no
  // goal.satisfied event and the check falls back to updated_at, which the
  // frozen clock (`now`, line 17) makes identical to defectBehavior's own
  // defect.at below -- an equal moment is not "<" the defect's at, so the
  // claim still counts. Driving a goal through its real work items just to
  // reach these statuses would drag unrelated machinery into a fixture that
  // only needs the status field, so it is written directly, the same
  // sidestep the migrated case above already takes for the same reason.
  const satisfied = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", satisfiedClaim,
    "--title", "A goal that stays satisfied but keeps its claim", "--outcome", "irrelevant", "--success", "irrelevant",
  ]);
  assert.equal(satisfied.ok, true, JSON.stringify(satisfied));
  const satisfiedPath = join(root, ".gdd/goals", satisfied.goal_id, "goal.json");
  const satisfiedGoal = JSON.parse(readFileSync(satisfiedPath, "utf8"));
  satisfiedGoal.status = "satisfied";
  writeFileSync(satisfiedPath, JSON.stringify(satisfiedGoal, null, 2));

  const accepted = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", acceptedClaim,
    "--title", "A goal that is accepted but keeps its claim", "--outcome", "irrelevant", "--success", "irrelevant",
  ]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const acceptedPath = join(root, ".gdd/goals", accepted.goal_id, "goal.json");
  const acceptedGoal = JSON.parse(readFileSync(acceptedPath, "utf8"));
  acceptedGoal.status = "accepted";
  writeFileSync(acceptedPath, JSON.stringify(acceptedGoal, null, 2));

  const bugs = gdd(root, ["bugs"]);
  const cancelledRow = bugs.defects.find((d) => d.behavior_id === cancelledClaim);
  const migratedRow = bugs.defects.find((d) => d.behavior_id === migratedClaim);
  const pausedRow = bugs.defects.find((d) => d.behavior_id === pausedClaim);
  const satisfiedRow = bugs.defects.find((d) => d.behavior_id === satisfiedClaim);
  const acceptedRow = bugs.defects.find((d) => d.behavior_id === acceptedClaim);

  assert.equal(cancelledRow.claimed, false, JSON.stringify(cancelledRow));
  assert.deepEqual(cancelledRow.claimed_by_goals, []);
  assert.equal(migratedRow.claimed, false, JSON.stringify(migratedRow));
  assert.deepEqual(migratedRow.claimed_by_goals, []);

  assert.equal(pausedRow.claimed, true, JSON.stringify(pausedRow));
  assert.deepEqual(pausedRow.claimed_by_goals, [paused.goal_id]);
  assert.equal(satisfiedRow.claimed, true, JSON.stringify(satisfiedRow));
  assert.deepEqual(satisfiedRow.claimed_by_goals, [satisfied.goal_id]);
  assert.equal(acceptedRow.claimed, true, JSON.stringify(acceptedRow));
  assert.deepEqual(acceptedRow.claimed_by_goals, [accepted.goal_id]);
});


// verifies: B-fc5f9022, B-b61a38ea, B-f073db3e
test("gdd bugs excludes a Dropped plan's Resolves callout from claimed_by_plans -- a Parked plan still counts", (t) => {
  const root = workspace(t);
  const droppedClaim = defectBehavior(root, "A defect a plan claimed before being dropped.");
  const parkedClaim = defectBehavior(root, "A defect a plan still claims while merely parked.");
  const { plan: droppedPlan } = defectPlan(root, "dropped-claim", [droppedClaim]);
  const { plan: parkedPlan, path: parkedPath } = defectPlan(root, "parked-claim", [parkedClaim]);

  const dropped = gdd(root, ["plan", "drop", "--plan", droppedPlan, "--reason", "superseded"]);
  assert.equal(dropped.ok, true, JSON.stringify(dropped));

  // idea park's cascade is the only live command that writes a plan's
  // `> Disposition: Parked` line, and only onto idea-rooted plans -- a
  // defect plan is behavior-rooted and never idea-linked. Written directly
  // with the controller's own withMeta, the same helper `plan drop` itself
  // uses to write the Dropped line above.
  writeFileSync(parkedPath, withMeta(readFileSync(parkedPath, "utf8"), "Disposition", "Parked"));
  assert.equal(parsePlan(readFileSync(parkedPath, "utf8")).disposition, "Parked");

  const bugs = gdd(root, ["bugs"]);
  const droppedRow = bugs.defects.find((d) => d.behavior_id === droppedClaim);
  const parkedRow = bugs.defects.find((d) => d.behavior_id === parkedClaim);

  assert.equal(droppedRow.claimed, false, JSON.stringify(droppedRow));
  assert.deepEqual(droppedRow.claimed_by_plans, []);

  assert.equal(parkedRow.claimed, true, JSON.stringify(parkedRow));
  assert.deepEqual(parkedRow.claimed_by_plans, [parkedPlan]);
});


// verifies: B-fc5f9022
test("gdd bugs excludes a Converted plan's Resolves callout from claimed_by_plans once the goal it converted into is cancelled -- PLAN_TERMINAL (Converted, Closed) is a dead claimant exactly like Dropped (B-fc5f9022, SC-0001)", (t) => {
  const root = workspace(t);
  const claim = defectBehavior(root, "A defect whose only resolving goal gets cancelled after conversion.");
  const { plan } = defectPlan(root, "converted-then-cancelled", [claim]);

  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", plan,
    "--outcome", "the defect stops happening", "--success", "it no longer reproduces",
  ]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.equal(parsePlan(readFileSync(join(root, plan), "utf8")).status, "Converted");

  const cancel = gdd(root, ["goal", "cancel", "--goal", converted.goal_id, "--approved-by", "tester", "--reason", "no longer pursued"]);
  assert.equal(cancel.ok, true, JSON.stringify(cancel));

  const row = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === claim);
  // The cancelled goal is excluded ...
  assert.deepEqual(row.claimed_by_goals, []);
  // ... and now (SC-0001) the plan it came from is excluded too: Converted
  // is PLAN_TERMINAL, so its own Resolves callout is a dead claimant exactly
  // like a Dropped plan's -- the goal it converted into is what actually
  // matters, and that goal is gone. Nothing live claims this defect.
  assert.deepEqual(row.claimed_by_plans, [], JSON.stringify(row));
  assert.equal(row.claimed, false, JSON.stringify(row));
});


// verifies: B-fc5f9022
test("gdd bugs excludes a Closed plan's Resolves callout from claimed_by_plans once the goal it emitted is cancelled -- PLAN_TERMINAL (Converted, Closed) is a dead claimant exactly like Dropped (B-fc5f9022, SC-0001)", (t) => {
  const root = workspace(t);
  const claim = defectBehavior(root, "A defect whose only resolving goal gets cancelled after the plan that emitted it closes.");
  const { plan } = defectPlan(root, "closed-then-cancelled", [claim]);

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan,
    "--outcome", "the defect stops happening", "--success", "it no longer reproduces",
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));

  const cancel = gdd(root, ["goal", "cancel", "--goal", emitted.goal_id, "--approved-by", "tester", "--reason", "no longer pursued"]);
  assert.equal(cancel.ok, true, JSON.stringify(cancel));

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(parsePlan(readFileSync(join(root, plan), "utf8")).status, "Closed");

  const row = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === claim);
  // The cancelled goal is excluded ...
  assert.deepEqual(row.claimed_by_goals, []);
  // ... and now (SC-0001) the plan it came from is excluded too: Closed is
  // PLAN_TERMINAL, so its own Resolves callout is a dead claimant exactly
  // like a Dropped plan's. Same fix as the Converted case above.
  assert.deepEqual(row.claimed_by_plans, [], JSON.stringify(row));
  assert.equal(row.claimed, false, JSON.stringify(row));
});


// verifies: B-fc5f9022
test("gdd bugs drops a Converted or Closed plan's own Resolves callout from claimed_by_plans while claimed stays true through the live, uncancelled goal it produced -- PLAN_TERMINAL only drops the plan's own claim, it never masks a real one (FIND-0003)", (t) => {
  const root = workspace(t);

  const convertedClaim = defectBehavior(root, "A defect a Converted plan's own still-active goal keeps claiming.");
  const { plan: convertedPlan } = defectPlan(root, "converted-goal-still-active", [convertedClaim]);
  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", convertedPlan,
    "--outcome", "the defect stops happening", "--success", "it no longer reproduces",
  ]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.equal(parsePlan(readFileSync(join(root, convertedPlan), "utf8")).status, "Converted");

  const convertedRow = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === convertedClaim);
  // The plan's own Resolves callout no longer counts (PLAN_TERMINAL) ...
  assert.deepEqual(convertedRow.claimed_by_plans, [], JSON.stringify(convertedRow));
  // ... but the live goal it converted into still claims the defect through
  // its own resolves, so claimed is still true overall.
  assert.deepEqual(convertedRow.claimed_by_goals, [converted.goal_id], JSON.stringify(convertedRow));
  assert.equal(convertedRow.claimed, true, JSON.stringify(convertedRow));

  // Same claim, the other PLAN_TERMINAL status: emitted (not converted), then
  // closed, with the emitted goal left live and uncancelled -- unlike the
  // Closed-plan test above, which cancels the goal first. plan close does
  // not require the goal it reports on to be terminal.
  const closedClaim = defectBehavior(root, "A defect a Closed plan's own still-active goal keeps claiming.");
  const { plan: closedPlan } = defectPlan(root, "closed-goal-still-active", [closedClaim]);
  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", closedPlan,
    "--outcome", "the defect stops happening", "--success", "it no longer reproduces",
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  const closed = gdd(root, ["plan", "close", "--plan", closedPlan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(parsePlan(readFileSync(join(root, closedPlan), "utf8")).status, "Closed");

  const closedRow = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === closedClaim);
  assert.deepEqual(closedRow.claimed_by_plans, [], JSON.stringify(closedRow));
  assert.deepEqual(closedRow.claimed_by_goals, [emitted.goal_id], JSON.stringify(closedRow));
  assert.equal(closedRow.claimed, true, JSON.stringify(closedRow));
});


// verifies: B-ee9a918c
test("gdd bugs excludes a satisfied or accepted goal's claim from claimed_by_goals once its last-satisfied moment -- here, updated_at, since this fixture writes no goal.satisfied event -- predates a later, unrelated defect reported against the same behavior; its claim was for an earlier, already-resolved episode (B-ee9a918c, SC-0002)", (t) => {
  const root = workspace(t);
  const early = "2026-09-01T00:00:00Z";
  const later = "2026-09-04T00:00:00Z";

  const satisfiedCapture = gdd(root, ["behavior", "capture",
    "--statement", "A behavior whose earlier defect episode a satisfied goal resolved.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(satisfiedCapture.ok, true, JSON.stringify(satisfiedCapture));
  const satisfiedBehavior = satisfiedCapture.behavior_id;
  const satisfiedGoalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", satisfiedBehavior,
    "--title", "Resolve the first episode (satisfied)", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(satisfiedGoalStart.ok, true, JSON.stringify(satisfiedGoalStart));
  const resolvedForSatisfied = gdd(root, ["behavior", "amend", "--behavior", satisfiedBehavior, "--resolves-defect"], { now: early });
  assert.equal(resolvedForSatisfied.ok, true, JSON.stringify(resolvedForSatisfied));

  // Hand-set to satisfied, the same sidestep the cancelled/migrated/satisfied
  // test above already takes for the same reason: driving the goal through
  // its real work items just to reach this status would drag unrelated
  // machinery into a fixture that only needs the status and updated_at
  // fields. Writing goal.json directly leaves no goal.satisfied event, so
  // lastSatisfiedAt (gdd.mjs:5981-5987) falls back to updated_at -- this
  // fixture exercises only that fallback branch, and updated_at must stay
  // exactly `early` to prove the point. The sibling test below (FIND-0002)
  // is the one that pins the real rule for a goal whose event log does
  // carry a goal.satisfied event: that event's own timestamp, not updated_at.
  const satisfiedPath = join(root, ".gdd/goals", satisfiedGoalStart.goal_id, "goal.json");
  const satisfiedGoal = JSON.parse(readFileSync(satisfiedPath, "utf8"));
  assert.equal(satisfiedGoal.updated_at, early, "fixture assumption: goal start must not touch updated_at again below");
  satisfiedGoal.status = "satisfied";
  writeFileSync(satisfiedPath, JSON.stringify(satisfiedGoal, null, 2));

  const acceptedCapture = gdd(root, ["behavior", "capture",
    "--statement", "A behavior whose earlier defect episode an accepted goal resolved.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(acceptedCapture.ok, true, JSON.stringify(acceptedCapture));
  const acceptedBehavior = acceptedCapture.behavior_id;
  const acceptedGoalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", acceptedBehavior,
    "--title", "Resolve the first episode (accepted)", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(acceptedGoalStart.ok, true, JSON.stringify(acceptedGoalStart));
  const resolvedForAccepted = gdd(root, ["behavior", "amend", "--behavior", acceptedBehavior, "--resolves-defect"], { now: early });
  assert.equal(resolvedForAccepted.ok, true, JSON.stringify(resolvedForAccepted));
  const acceptedPath = join(root, ".gdd/goals", acceptedGoalStart.goal_id, "goal.json");
  const acceptedGoal = JSON.parse(readFileSync(acceptedPath, "utf8"));
  assert.equal(acceptedGoal.updated_at, early, "fixture assumption: goal start must not touch updated_at again below");
  acceptedGoal.status = "accepted";
  writeFileSync(acceptedPath, JSON.stringify(acceptedGoal, null, 2));

  // A new, unrelated defect episode, reported later against each behavior --
  // report-defect refuses while a defect is already open, so the first
  // episode had to be resolved above before this second one can exist.
  const reportedSatisfied = gdd(root, ["behavior", "report-defect", "--behavior", satisfiedBehavior,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reportedSatisfied.ok, true, JSON.stringify(reportedSatisfied));
  const reportedAccepted = gdd(root, ["behavior", "report-defect", "--behavior", acceptedBehavior,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reportedAccepted.ok, true, JSON.stringify(reportedAccepted));

  const bugs = gdd(root, ["bugs"], { now: later });
  const satisfiedRow = bugs.defects.find((d) => d.behavior_id === satisfiedBehavior);
  const acceptedRow = bugs.defects.find((d) => d.behavior_id === acceptedBehavior);

  assert.equal(satisfiedRow.at, later, JSON.stringify(satisfiedRow));
  assert.deepEqual(satisfiedRow.claimed_by_goals, [], JSON.stringify(satisfiedRow));
  assert.equal(satisfiedRow.claimed, false, JSON.stringify(satisfiedRow));

  assert.equal(acceptedRow.at, later, JSON.stringify(acceptedRow));
  assert.deepEqual(acceptedRow.claimed_by_goals, [], JSON.stringify(acceptedRow));
  assert.equal(acceptedRow.claimed, false, JSON.stringify(acceptedRow));
});


// verifies: B-ee9a918c
test("gdd bugs still counts an active, paused, or blocked goal's claim in claimed_by_goals even when its updated_at predates a later, unrelated defect reported against the same behavior -- the currency check applies only to a satisfied or accepted goal (SC-0002, FIND-0011)", (t) => {
  const root = workspace(t);
  const early = "2026-09-01T00:00:00Z";
  const later = "2026-09-04T00:00:00Z";

  const activeCapture = gdd(root, ["behavior", "capture",
    "--statement", "A behavior an active goal keeps claiming across a later, unrelated defect report.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(activeCapture.ok, true, JSON.stringify(activeCapture));
  const activeBehavior = activeCapture.behavior_id;
  const activeGoalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", activeBehavior,
    "--title", "Still working the first episode", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(activeGoalStart.ok, true, JSON.stringify(activeGoalStart));
  assert.equal(activeGoalStart.goal.status, "active");

  const pausedCapture = gdd(root, ["behavior", "capture",
    "--statement", "A behavior a paused goal keeps claiming across a later, unrelated defect report.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(pausedCapture.ok, true, JSON.stringify(pausedCapture));
  const pausedBehavior = pausedCapture.behavior_id;
  const pausedGoalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", pausedBehavior,
    "--title", "Paused mid-episode", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(pausedGoalStart.ok, true, JSON.stringify(pausedGoalStart));
  const pause = gdd(root, ["goal", "pause", "--goal", pausedGoalStart.goal_id], { now: early });
  assert.equal(pause.ok, true, JSON.stringify(pause));

  // A third goal, driven to `blocked` by a blocking finding filed against it
  // (GoalTx.blockGoal, gdd.mjs:341-343) -- the third of the three statuses
  // SC-0002 and the defectClaims guard ([\"satisfied\", \"accepted\"], gdd.mjs
  // ~6103) exempt from the currency check, and the only one no test in this
  // suite exercised before FIND-0011.
  const blockedCapture = gdd(root, ["behavior", "capture",
    "--statement", "A behavior a blocked goal keeps claiming across a later, unrelated defect report.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(blockedCapture.ok, true, JSON.stringify(blockedCapture));
  const blockedBehavior = blockedCapture.behavior_id;
  const blockedGoalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", blockedBehavior,
    "--title", "Blocked mid-episode", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(blockedGoalStart.ok, true, JSON.stringify(blockedGoalStart));
  const block = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", blockedGoalStart.goal_id,
    "--classification", "risk", "--summary", "unrelated blocking finding"], { now: early });
  assert.equal(block.ok, true, JSON.stringify(block));
  const blockedGoalPath = join(root, ".gdd/goals", blockedGoalStart.goal_id, "goal.json");
  assert.equal(JSON.parse(readFileSync(blockedGoalPath, "utf8")).status, "blocked", "fixture assumption: the finding above must actually block the goal");

  // Resolve each behavior's original defect, then report a new, unrelated
  // one later -- the same staleness setup as the satisfied/accepted test
  // above, but with the goal left active/paused/blocked so this test
  // isolates the currency check from the goal's status.
  const resolvedActive = gdd(root, ["behavior", "amend", "--behavior", activeBehavior, "--resolves-defect"], { now: early });
  assert.equal(resolvedActive.ok, true, JSON.stringify(resolvedActive));
  const resolvedPaused = gdd(root, ["behavior", "amend", "--behavior", pausedBehavior, "--resolves-defect"], { now: early });
  assert.equal(resolvedPaused.ok, true, JSON.stringify(resolvedPaused));
  const resolvedBlocked = gdd(root, ["behavior", "amend", "--behavior", blockedBehavior, "--resolves-defect"], { now: early });
  assert.equal(resolvedBlocked.ok, true, JSON.stringify(resolvedBlocked));

  const reportedActive = gdd(root, ["behavior", "report-defect", "--behavior", activeBehavior,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reportedActive.ok, true, JSON.stringify(reportedActive));
  const reportedPaused = gdd(root, ["behavior", "report-defect", "--behavior", pausedBehavior,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reportedPaused.ok, true, JSON.stringify(reportedPaused));
  const reportedBlocked = gdd(root, ["behavior", "report-defect", "--behavior", blockedBehavior,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reportedBlocked.ok, true, JSON.stringify(reportedBlocked));

  const bugs = gdd(root, ["bugs"], { now: later });
  const activeRow = bugs.defects.find((d) => d.behavior_id === activeBehavior);
  const pausedRow = bugs.defects.find((d) => d.behavior_id === pausedBehavior);
  const blockedRow = bugs.defects.find((d) => d.behavior_id === blockedBehavior);

  assert.deepEqual(activeRow.claimed_by_goals, [activeGoalStart.goal_id], JSON.stringify(activeRow));
  assert.equal(activeRow.claimed, true, JSON.stringify(activeRow));
  assert.deepEqual(pausedRow.claimed_by_goals, [pausedGoalStart.goal_id], JSON.stringify(pausedRow));
  assert.equal(pausedRow.claimed, true, JSON.stringify(pausedRow));
  assert.deepEqual(blockedRow.claimed_by_goals, [blockedGoalStart.goal_id], JSON.stringify(blockedRow));
  assert.equal(blockedRow.claimed, true, JSON.stringify(blockedRow));
});


// verifies: B-ee9a918c, B-085b2d46
test("gdd bugs keeps a satisfied goal's stale claim excluded after an ordinary later write to that same goal -- the currency check reads the goal's own goal.satisfied event, not updated_at, which GoalTx.commit bumps on every write whether or not status changes (FIND-0002, B-ee9a918c)", (t) => {
  const root = workspace(t);
  const early = "2026-09-01T00:00:00Z";
  const later = "2026-09-04T00:00:00Z";
  const evenLater = "2026-09-06T00:00:00Z";

  const behavior = gdd(root, ["behavior", "capture",
    "--statement", "A behavior whose satisfied goal is later touched by an unrelated write.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  const behaviorId = behavior.behavior_id;
  const goalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", behaviorId,
    "--title", "Resolve the first episode", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(goalStart.ok, true, JSON.stringify(goalStart));
  const resolved = gdd(root, ["behavior", "amend", "--behavior", behaviorId, "--resolves-defect"], { now: early });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));

  // Hand-set to satisfied with a matching `goal.satisfied` event, the same
  // sidestep the SC-0002 test above takes to avoid dragging goal close's
  // full evidence/certification ceremony into a fixture that only needs the
  // status and the event log's own timestamp. Only this test also appends
  // the event `goal close` would have written -- without it, `lastSatisfiedAt`
  // falls back to `updated_at`, which is exactly the proxy this test exists
  // to show is unsafe.
  const goalPath = join(root, ".gdd/goals", goalStart.goal_id, "goal.json");
  const goal = JSON.parse(readFileSync(goalPath, "utf8"));
  goal.status = "satisfied";
  writeFileSync(goalPath, JSON.stringify(goal, null, 2));
  const eventsPath = join(root, ".gdd/goals", goalStart.goal_id, "events.jsonl");
  writeFileSync(eventsPath, `${readFileSync(eventsPath, "utf8")}${JSON.stringify({
    schema_version: "1.0", id: "EVT-999999", goal_id: goalStart.goal_id, type: "goal.satisfied",
    timestamp: early, actor: "tester", operation_id: "op-fixture-satisfied", payload: {},
  })}\n`);

  const reported = gdd(root, ["behavior", "report-defect", "--behavior", behaviorId,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reported.ok, true, JSON.stringify(reported));

  const beforeTouch = gdd(root, ["bugs"], { now: later }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(beforeTouch.claimed_by_goals, [], JSON.stringify(beforeTouch));
  assert.equal(beforeTouch.claimed, false, JSON.stringify(beforeTouch));

  // An ordinary, unrelated write to the still-satisfied goal -- no status
  // change, no new goal.satisfied event -- but GoalTx.commit still bumps
  // updated_at to `evenLater` (gdd.mjs:383). If the staleness check read
  // updated_at directly, this write alone would resurrect the stale claim.
  const touch = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalStart.goal_id,
    "--classification", "risk", "--summary", "unrelated finding", "--non-blocking", "--affects", "SC-0001"], { now: evenLater });
  assert.equal(touch.ok, true, JSON.stringify(touch));
  const touchedGoal = JSON.parse(readFileSync(goalPath, "utf8"));
  assert.equal(touchedGoal.status, "satisfied", "fixture assumption: finding add must not change goal status");
  assert.equal(touchedGoal.updated_at, evenLater, "fixture assumption: finding add must bump updated_at");

  const afterTouch = gdd(root, ["bugs"], { now: evenLater }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(afterTouch.claimed_by_goals, [], JSON.stringify(afterTouch));
  assert.equal(afterTouch.claimed, false, JSON.stringify(afterTouch));
});


// verifies: B-ee9a918c
test("gdd bugs reports a satisfied goal as unreadable rather than trusting updated_at when that goal's own event log cannot be parsed (FIND-0007)", (t) => {
  const root = workspace(t);
  const early = "2026-09-01T00:00:00Z";
  const later = "2026-09-04T00:00:00Z";

  const behavior = gdd(root, ["behavior", "capture",
    "--statement", "A behavior whose satisfied goal's event log is later corrupted.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  const behaviorId = behavior.behavior_id;
  const goalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", behaviorId,
    "--title", "Resolve the first episode", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(goalStart.ok, true, JSON.stringify(goalStart));
  const resolved = gdd(root, ["behavior", "amend", "--behavior", behaviorId, "--resolves-defect"], { now: early });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));

  // Hand-set to satisfied, the same sidestep the tests above take, but this
  // time the event log is corrupted rather than merely missing a
  // goal.satisfied event -- a truncated or malformed line, not a legitimate
  // "no such event" case. loadEvents (lib/core.mjs) reports that line as an
  // error, so lastSatisfiedAt must not silently fall back to updated_at.
  const goalPath = join(root, ".gdd/goals", goalStart.goal_id, "goal.json");
  const goal = JSON.parse(readFileSync(goalPath, "utf8"));
  goal.status = "satisfied";
  writeFileSync(goalPath, JSON.stringify(goal, null, 2));
  const eventsPath = join(root, ".gdd/goals", goalStart.goal_id, "events.jsonl");
  writeFileSync(eventsPath, `${readFileSync(eventsPath, "utf8")}not valid json\n`);

  const reported = gdd(root, ["behavior", "report-defect", "--behavior", behaviorId,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reported.ok, true, JSON.stringify(reported));

  const row = gdd(root, ["bugs"], { now: later }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(row.claimed_by_goals, [], JSON.stringify(row));
  assert.equal(row.claimed, null, JSON.stringify(row));
  assert.deepEqual(row.unreadable_goals, [goalStart.goal_id], JSON.stringify(row));
});


// verifies: B-ee9a918c
test("gdd bugs reports a satisfied goal as unreadable rather than trusting updated_at when that goal's own event log is missing entirely, not only when a line in it fails to parse (FIND-0012)", (t) => {
  const root = workspace(t);
  const early = "2026-09-01T00:00:00Z";
  const later = "2026-09-04T00:00:00Z";

  const behavior = gdd(root, ["behavior", "capture",
    "--statement", "A behavior whose satisfied goal's event log is later deleted outright.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  const behaviorId = behavior.behavior_id;
  const goalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", behaviorId,
    "--title", "Resolve the first episode", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(goalStart.ok, true, JSON.stringify(goalStart));
  const resolved = gdd(root, ["behavior", "amend", "--behavior", behaviorId, "--resolves-defect"], { now: early });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));

  // Hand-set to satisfied, but this time the event log is removed outright
  // rather than merely corrupted (the test above). loadEvents (lib/core.mjs)
  // reports a missing file as an error the same way it reports an
  // unparseable line, and lastSatisfiedAt (gdd.mjs) must treat both the same
  // way: unreadable, never a silent fallback to updated_at. Before this
  // test, only the corrupted-line branch of that guard was ever exercised
  // (FIND-0012) -- a mutation narrowing the guard to ignore a "missing ..."
  // error passed the whole suite.
  const goalPath = join(root, ".gdd/goals", goalStart.goal_id, "goal.json");
  const goal = JSON.parse(readFileSync(goalPath, "utf8"));
  goal.status = "satisfied";
  writeFileSync(goalPath, JSON.stringify(goal, null, 2));
  const eventsPath = join(root, ".gdd/goals", goalStart.goal_id, "events.jsonl");
  unlinkSync(eventsPath);

  const reported = gdd(root, ["behavior", "report-defect", "--behavior", behaviorId,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(reported.ok, true, JSON.stringify(reported));

  const row = gdd(root, ["bugs"], { now: later }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(row.claimed_by_goals, [], JSON.stringify(row));
  assert.equal(row.claimed, null, JSON.stringify(row));
  assert.deepEqual(row.unreadable_goals, [goalStart.goal_id], JSON.stringify(row));
});


// verifies: B-085b2d46, B-ee9a918c
test("gdd bugs' currency check reads goal.satisfied events only -- a later goal.accepted event is not a resolution moment -- and reads the last of them, not the first, so a goal satisfied twice is judged on its second satisfaction (FIND-0014)", (t) => {
  const root = workspace(t);
  const early = "2026-09-01T00:00:00Z";
  const later = "2026-09-04T00:00:00Z";
  const evenLater = "2026-09-06T00:00:00Z";

  // Half one: `goal.accepted` is deliberately not searched (gdd.mjs:5985 and
  // the docstring at :5968-5971). Accepting is a sign-off on work already
  // resolved, not a new resolution, and `goal accept` bumps updated_at to its
  // own time (GoalTx.commit, gdd.mjs:383) exactly the way the writes FIND-0002
  // caught do -- so matching goal.accepted here would repeat that bug one step
  // later. The goal below is satisfied before the new defect and accepted
  // after it, through the real command; nothing in the suite exercised that
  // ordering before, and mutating :5985 to match goal.accepted as well left
  // every test passing.
  const acceptedCapture = gdd(root, ["behavior", "capture",
    "--statement", "A behavior whose satisfied goal is accepted after a newer defect is reported.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(acceptedCapture.ok, true, JSON.stringify(acceptedCapture));
  const acceptedBehavior = acceptedCapture.behavior_id;
  const acceptedGoalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", acceptedBehavior,
    "--title", "Resolve the first episode, accepted later", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(acceptedGoalStart.ok, true, JSON.stringify(acceptedGoalStart));
  const acceptedResolved = gdd(root, ["behavior", "amend", "--behavior", acceptedBehavior, "--resolves-defect"], { now: early });
  assert.equal(acceptedResolved.ok, true, JSON.stringify(acceptedResolved));

  // Hand-set to satisfied with a matching goal.satisfied event, the same
  // sidestep the FIND-0002 test above takes for the same reason: driving the
  // goal through goal close's full evidence and certification ceremony would
  // drag unrelated machinery into a fixture that needs only the status and
  // the event log. The acceptance below is the real command, not a fixture.
  const acceptedPath = join(root, ".gdd/goals", acceptedGoalStart.goal_id, "goal.json");
  const acceptedGoal = JSON.parse(readFileSync(acceptedPath, "utf8"));
  acceptedGoal.status = "satisfied";
  acceptedGoal.landed_at = early;
  // Synthetic landing still needs readable Git state for the real acceptance guard.
  const initialized = spawnSync("git", ["-C", root, "init", "-q", "-b", "main"], { encoding: "utf8" });
  assert.equal(initialized.status, 0, initialized.stderr);
  writeFileSync(acceptedPath, JSON.stringify(acceptedGoal, null, 2));
  const acceptedEvents = join(root, ".gdd/goals", acceptedGoalStart.goal_id, "events.jsonl");
  writeFileSync(acceptedEvents, `${readFileSync(acceptedEvents, "utf8")}${JSON.stringify({
    schema_version: "1.0", id: "EVT-999998", goal_id: acceptedGoalStart.goal_id, type: "goal.satisfied",
    timestamp: early, actor: "tester", operation_id: "op-fixture-satisfied-then-accepted", payload: {},
  })}\n`);

  const acceptedReported = gdd(root, ["behavior", "report-defect", "--behavior", acceptedBehavior,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(acceptedReported.ok, true, JSON.stringify(acceptedReported));

  const beforeAccept = gdd(root, ["bugs"], { now: later }).defects.find((d) => d.behavior_id === acceptedBehavior);
  assert.deepEqual(beforeAccept.claimed_by_goals, [], JSON.stringify(beforeAccept));
  assert.equal(beforeAccept.claimed, false, JSON.stringify(beforeAccept));

  const accept = gdd(root, ["goal", "accept", "--goal", acceptedGoalStart.goal_id, "--approved-by", "tester"], { now: evenLater });
  assert.equal(accept.ok, true, JSON.stringify(accept));
  assert.equal(accept.event.type, "goal.accepted", JSON.stringify(accept.event));
  assert.equal(accept.event.timestamp, evenLater, "fixture assumption: the acceptance must be stamped after the new defect");
  const acceptedAfter = JSON.parse(readFileSync(acceptedPath, "utf8"));
  assert.equal(acceptedAfter.status, "accepted", "fixture assumption: goal accept must reach accepted");
  assert.equal(acceptedAfter.updated_at, evenLater, "fixture assumption: goal accept must bump updated_at past the new defect");

  // Still excluded: the last goal.satisfied event is `early`, and the
  // goal.accepted event at `evenLater` is not a resolution moment.
  const afterAccept = gdd(root, ["bugs"], { now: evenLater }).defects.find((d) => d.behavior_id === acceptedBehavior);
  assert.deepEqual(afterAccept.claimed_by_goals, [], JSON.stringify(afterAccept));
  assert.equal(afterAccept.claimed, false, JSON.stringify(afterAccept));

  // Half two: of the goal.satisfied events, the LAST one is the goal's
  // resolution moment, not the first (the backward walk at gdd.mjs:5984, and
  // "The last time" at :5965). A goal reaches satisfied more than once when
  // `work add --kind defect` puts a satisfied goal back to active
  // (gdd.mjs:2658) and `goal close` satisfies it again (gdd.mjs:1944); the
  // fixture writes the log shape that produces rather than driving close
  // twice. Here the second satisfaction is AFTER the new defect, so the claim
  // is live and must be counted -- reading the first event instead would drop
  // a current claim and report the defect unclaimed. Mutating the loop at
  // :5984 to walk forward left every test passing before this one.
  const twiceCapture = gdd(root, ["behavior", "capture",
    "--statement", "A behavior whose goal was satisfied, reopened by a defect, and satisfied again.",
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: early });
  assert.equal(twiceCapture.ok, true, JSON.stringify(twiceCapture));
  const twiceBehavior = twiceCapture.behavior_id;
  const twiceGoalStart = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", twiceBehavior,
    "--title", "Satisfied twice", "--outcome", "irrelevant", "--success", "irrelevant"], { now: early });
  assert.equal(twiceGoalStart.ok, true, JSON.stringify(twiceGoalStart));
  const twiceResolved = gdd(root, ["behavior", "amend", "--behavior", twiceBehavior, "--resolves-defect"], { now: early });
  assert.equal(twiceResolved.ok, true, JSON.stringify(twiceResolved));

  const twicePath = join(root, ".gdd/goals", twiceGoalStart.goal_id, "goal.json");
  const twiceGoal = JSON.parse(readFileSync(twicePath, "utf8"));
  twiceGoal.status = "satisfied";
  writeFileSync(twicePath, JSON.stringify(twiceGoal, null, 2));
  const twiceEvents = join(root, ".gdd/goals", twiceGoalStart.goal_id, "events.jsonl");
  writeFileSync(twiceEvents, `${readFileSync(twiceEvents, "utf8")}${[early, evenLater].map((timestamp, index) => JSON.stringify({
    schema_version: "1.0", id: `EVT-99999${index}`, goal_id: twiceGoalStart.goal_id, type: "goal.satisfied",
    timestamp, actor: "tester", operation_id: `op-fixture-satisfied-${index}`, payload: {},
  })).join("\n")}\n`);

  const twiceReported = gdd(root, ["behavior", "report-defect", "--behavior", twiceBehavior,
    "--report", "a new, unrelated defect episode"], { now: later });
  assert.equal(twiceReported.ok, true, JSON.stringify(twiceReported));

  const twiceRow = gdd(root, ["bugs"], { now: evenLater }).defects.find((d) => d.behavior_id === twiceBehavior);
  assert.equal(twiceRow.at, later, JSON.stringify(twiceRow));
  assert.deepEqual(twiceRow.claimed_by_goals, [twiceGoalStart.goal_id], JSON.stringify(twiceRow));
  assert.equal(twiceRow.claimed, true, JSON.stringify(twiceRow));
});


/**
 * A behavior whose first defect a goal resolved, that goal set to `status`
 * with one goal.satisfied event stamped `satisfiedAt` (or none, when
 * `satisfiedAt` is null, so lastSatisfiedAt falls back to `updatedAt`), and a
 * second defect whose defect.at reads `defectAt` exactly as given. The
 * controller itself writes every timestamp in Z form (utcNow), so an
 * offset-bearing or fractional-second spelling only reaches these files from
 * another writer -- a hand edit, a merge, an import -- which is why both are
 * written directly here rather than through --now.
 */
function staleClaimFixture(root, { status = "satisfied", satisfiedAt, updatedAt = "2026-09-01T00:00:00Z", defectAt, label }) {
  const capture = gdd(root, ["behavior", "capture",
    "--statement", `A behavior whose earlier defect a ${status} goal resolved (${label}).`,
    "--applies-to", "src/fixture.ts", "--defect", "the first episode"], { now: "2026-09-01T00:00:00Z" });
  assert.equal(capture.ok, true, JSON.stringify(capture));
  const behaviorId = capture.behavior_id;
  const start = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", behaviorId,
    "--title", `Resolve the first episode (${label})`, "--outcome", "irrelevant", "--success", "irrelevant"], { now: "2026-09-01T00:00:00Z" });
  assert.equal(start.ok, true, JSON.stringify(start));
  const resolved = gdd(root, ["behavior", "amend", "--behavior", behaviorId, "--resolves-defect"], { now: "2026-09-01T00:00:00Z" });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const reported = gdd(root, ["behavior", "report-defect", "--behavior", behaviorId,
    "--report", "a new, unrelated defect episode"], { now: "2026-09-02T00:00:00Z" });
  assert.equal(reported.ok, true, JSON.stringify(reported));

  const goalPath = join(root, ".gdd/goals", start.goal_id, "goal.json");
  const goal = JSON.parse(readFileSync(goalPath, "utf8"));
  goal.status = status;
  goal.updated_at = updatedAt;
  writeFileSync(goalPath, JSON.stringify(goal, null, 2));
  if (satisfiedAt !== null) {
    const eventsPath = join(root, ".gdd/goals", start.goal_id, "events.jsonl");
    writeFileSync(eventsPath, `${readFileSync(eventsPath, "utf8")}${JSON.stringify({
      schema_version: "1.0", id: "EVT-999999", goal_id: start.goal_id, type: "goal.satisfied",
      timestamp: satisfiedAt, actor: "tester", operation_id: `op-fixture-satisfied-${label}`, payload: {},
    })}\n`);
  }
  const behaviorPath = join(root, ".gdd/behaviors", `${behaviorId}.json`);
  const record = JSON.parse(readFileSync(behaviorPath, "utf8"));
  record.defect.at = defectAt;
  writeFileSync(behaviorPath, JSON.stringify(record, null, 2));
  return { behaviorId, goalId: start.goal_id };
}


// verifies: B-ee9a918c
test("gdd bugs keeps a satisfied goal's claim when its goal.satisfied event, written with a -04:00 offset, names an instant after a defect.at written in Z -- the currency check compares instants, not spellings (B-ee9a918c)", (t) => {
  const root = workspace(t);
  // 10:00-04:00 is 14:00Z: the goal was satisfied half an hour AFTER the
  // defect at 13:30Z, so its claim is current. As text, "…T10" sorts before
  // "…T13" and the claim was dropped as stale.
  const { behaviorId, goalId } = staleClaimFixture(root, {
    satisfiedAt: "2026-10-06T10:00:00-04:00", defectAt: "2026-10-06T13:30:00Z", label: "offset-after",
  });
  const row = gdd(root, ["bugs"], { now: "2026-10-07T00:00:00Z" }).defects.find((d) => d.behavior_id === behaviorId);
  assert.equal(row.at, "2026-10-06T13:30:00Z", JSON.stringify(row));
  assert.deepEqual(row.claimed_by_goals, [goalId], JSON.stringify(row));
  assert.equal(row.claimed, true, JSON.stringify(row));
});


// verifies: B-ee9a918c
test("gdd bugs excludes a satisfied goal's claim when its Z-form goal.satisfied event names an instant before a defect.at written with a -04:00 offset, even though the satisfied text sorts after the defect's (B-ee9a918c)", (t) => {
  const root = workspace(t);
  // 13:30Z is before 10:00-04:00 (14:00Z): the goal resolved an earlier
  // episode, so it does not claim this one. As text, "…T13" sorts after
  // "…T10" and the stale claim was counted.
  const { behaviorId } = staleClaimFixture(root, {
    satisfiedAt: "2026-10-06T13:30:00Z", defectAt: "2026-10-06T10:00:00-04:00", label: "offset-before",
  });
  const row = gdd(root, ["bugs"], { now: "2026-10-07T00:00:00Z" }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(row.claimed_by_goals, [], JSON.stringify(row));
  assert.equal(row.claimed, false, JSON.stringify(row));
});


// verifies: B-ee9a918c
test("gdd bugs counts an accepted goal's claim when its goal.satisfied event and the defect.at name the same instant in different spellings -- at or after is judged on the instant (B-ee9a918c)", (t) => {
  const root = workspace(t);
  const { behaviorId, goalId } = staleClaimFixture(root, {
    status: "accepted", satisfiedAt: "2026-10-06T10:00:00-04:00", defectAt: "2026-10-06T14:00:00Z", label: "same-instant",
  });
  const row = gdd(root, ["bugs"], { now: "2026-10-07T00:00:00Z" }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(row.claimed_by_goals, [goalId], JSON.stringify(row));
  assert.equal(row.claimed, true, JSON.stringify(row));
});


// verifies: B-ee9a918c
test("gdd bugs keeps a satisfied goal's claim when its goal.satisfied event carries fractional seconds after a whole-second defect.at -- '.500Z' sorts before 'Z' as text but is the later instant (B-ee9a918c)", (t) => {
  const root = workspace(t);
  const { behaviorId, goalId } = staleClaimFixture(root, {
    satisfiedAt: "2026-10-06T13:30:00.500Z", defectAt: "2026-10-06T13:30:00Z", label: "fractional",
  });
  const row = gdd(root, ["bugs"], { now: "2026-10-07T00:00:00Z" }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(row.claimed_by_goals, [goalId], JSON.stringify(row));
  assert.equal(row.claimed, true, JSON.stringify(row));
});


// verifies: B-ee9a918c
test("gdd bugs judges the updated_at fallback on its instant too: a satisfied goal with no goal.satisfied event whose offset-bearing updated_at is after a Z defect.at keeps its claim (B-ee9a918c)", (t) => {
  const root = workspace(t);
  const { behaviorId, goalId } = staleClaimFixture(root, {
    satisfiedAt: null, updatedAt: "2026-10-06T10:00:00-04:00", defectAt: "2026-10-06T13:30:00Z", label: "fallback",
  });
  const row = gdd(root, ["bugs"], { now: "2026-10-07T00:00:00Z" }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(row.claimed_by_goals, [goalId], JSON.stringify(row));
  assert.equal(row.claimed, true, JSON.stringify(row));
});


// verifies: B-ee9a918c
test("gdd bugs reports a satisfied goal as unreadable rather than guessing when its last-satisfied moment does not parse as a timestamp -- the currency check cannot be answered either way (B-ee9a918c)", (t) => {
  const root = workspace(t);
  const { behaviorId, goalId } = staleClaimFixture(root, {
    satisfiedAt: "yesterday", defectAt: "2026-10-06T13:30:00Z", label: "unparseable",
  });
  const row = gdd(root, ["bugs"], { now: "2026-10-07T00:00:00Z" }).defects.find((d) => d.behavior_id === behaviorId);
  assert.deepEqual(row.claimed_by_goals, [], JSON.stringify(row));
  assert.equal(row.claimed, null, JSON.stringify(row));
  assert.deepEqual(row.unreadable_goals, [goalId], JSON.stringify(row));
});


// verifies: B-ee9a918c
test("gdd bugs reports terminal claims unknown for every unrecognized defect timestamp, including empty, null and missing values", (t) => {
  for (const status of ["satisfied", "accepted"]) {
    for (const defectAt of ["", null, undefined, false, 0, {}, [], "yesterday", "2026-02-30T00:00:00Z"]) {
      const root = workspace(t);
      const { behaviorId, goalId } = staleClaimFixture(root, {
        status, satisfiedAt: "2026-10-06T14:00:00Z", defectAt,
        label: `${status}-${JSON.stringify(defectAt)}`,
      });
      const row = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === behaviorId);
      assert.deepEqual(row.claimed_by_goals, [], JSON.stringify(row));
      assert.equal(row.claimed, null, JSON.stringify(row));
      assert.deepEqual(row.unreadable_goals, [goalId], JSON.stringify(row));
    }
  }
});


// verifies: B-ee9a918c, B-b61a38ea
test("gdd bugs keeps live claims and excludes abandoned claims even with unreadable defect timestamps", (t) => {
  for (const status of ["active", "paused", "blocked", "cancelled", "migrated"]) {
    for (const defectAt of ["", null, undefined]) {
      const root = workspace(t);
      const { behaviorId, goalId } = staleClaimFixture(root, {
        status, satisfiedAt: null, defectAt, label: `${status}-${JSON.stringify(defectAt)}`,
      });
      const row = gdd(root, ["bugs"]).defects.find((d) => d.behavior_id === behaviorId);
      const live = ["active", "paused", "blocked"].includes(status);
      assert.deepEqual(row.claimed_by_goals, live ? [goalId] : [], JSON.stringify(row));
      assert.equal(row.claimed, live, JSON.stringify(row));
      assert.deepEqual(row.unreadable_goals ?? [], [], JSON.stringify(row));
    }
  }
});


// verifies: B-ee9a918c
test("gdd bugs lists defects newest first by the instant each defect.at names, not by its text, so an offset-bearing at orders correctly beside a Z one (B-ee9a918c)", (t) => {
  const root = workspace(t);
  const write = (behaviorId, at) => {
    const path = join(root, ".gdd/behaviors", `${behaviorId}.json`);
    const record = JSON.parse(readFileSync(path, "utf8"));
    record.defect.at = at;
    writeFileSync(path, JSON.stringify(record, null, 2));
  };
  const offset = defectBehavior(root, "A defect reported at 10:00-04:00 (14:00Z).");
  const zulu = defectBehavior(root, "A defect reported at 13:30Z.");
  const older = defectBehavior(root, "A defect reported the day before.");
  write(offset, "2026-10-06T10:00:00-04:00");
  write(zulu, "2026-10-06T13:30:00Z");
  write(older, "2026-10-05T23:00:00Z");
  const order = gdd(root, ["bugs"], { now: "2026-10-07T00:00:00Z" }).defects.map((d) => d.behavior_id);
  assert.deepEqual(order, [offset, zulu, older]);
});


// verifies: B-f9271694
test("gdd plans shows the Resolves callout for a defect plan, where it shows Idea for an idea plan", (t) => {
  const root = workspace(t);
  const a = defectBehavior(root, "Defect behind a plan resolves listing.");
  const { plan } = defectPlan(root, "resolves-listed", [a]);
  const idea = gdd(root, ["idea", "capture", "--title", "an ordinary idea", "--need", "something worth planning"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const ideaPlan = gdd(root, ["plan", "new", "--name", "idea-rooted", "--idea", idea.idea_id]);
  assert.equal(ideaPlan.ok, true, JSON.stringify(ideaPlan));

  const listed = gdd(root, ["plans"]);
  const defectRow = listed.plans.find((row) => row.plan === plan);
  const ideaRow = listed.plans.find((row) => row.plan === ideaPlan.plan);
  assert.deepEqual(defectRow.resolves, [a]);
  assert.equal(defectRow.idea, null);
  assert.deepEqual(ideaRow.resolves, []);
  assert.equal(ideaRow.idea, idea.idea_id);

  const detail = gdd(root, ["plans", "--plan", plan]);
  assert.deepEqual(detail.resolves, [a]);
});


// verifies: B-f0c2f8f6
test("cancelled replacements retain a closed plan root and its resolved obligations", (t) => {
  const root = workspace(t);
  const claim = defectBehavior(root, "A replacement retains a completed repair's provenance.");
  const { plan } = defectPlan(root, "replacement-closed-plan", [claim]);
  const first = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan,
    "--outcome", "Repair succeeds", "--success", "The defect stops"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", claim, "--resolves-defect"]).ok, true);
  assert.equal(gdd(root, ["goal", "cancel", "--goal", first.goal_id, "--approved-by", "tester", "--reason", "Replace the cancelled attempt"]).ok, true);
  assert.equal(gdd(root, ["plan", "close", "--plan", plan]).ok, true);
  const before = goalFromDisk(root, first.goal_id);
  const planBefore = readFileSync(join(root, plan), "utf8");
  for (const explicit of [[], ["--from-plan", plan]]) {
    const result = gdd(root, ["goal", "start", "--title", `replacement plan ${explicit.length}`,
      "--outcome", "Repair succeeds", "--success", "The defect stops", "--supersedes", first.goal_id, ...explicit]);
    assert.equal(result.ok, true, JSON.stringify(result));
    const next = goalFromDisk(root, result.goal_id);
    assert.deepEqual(next.origin, before.origin);
    assert.deepEqual(next.resolves, [claim]);
    assert.equal(next.input_forms_none, before.input_forms_none);
    assert.equal(next.certification_required, true);
    assert.equal(next.authority.autonomous, undefined);
  }
  assert.deepEqual(goalFromDisk(root, first.goal_id), before);
  assert.equal(readFileSync(join(root, plan), "utf8"), planBefore);
});


// verifies: B-f0c2f8f6
test("cancelled replacements retain resolved defect roots without inventing a new defect", (t) => {
  const root = workspace(t);
  const claim = defectBehavior(root, "A replacement retains a resolved defect root.");
  const first = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", claim,
    "--title", "original defect repair", "--outcome", "Repair succeeds", "--success", "The defect stops"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", claim, "--resolves-defect"]).ok, true);
  assert.equal(gdd(root, ["goal", "cancel", "--goal", first.goal_id, "--approved-by", "tester", "--reason", "Replace the cancelled attempt"]).ok, true);
  const behaviorBefore = readFileSync(join(root, `.gdd/behaviors/${claim}.json`), "utf8");
  for (const explicit of [[], ["--from-defect", claim]]) {
    const result = gdd(root, ["goal", "start", "--title", `replacement defect ${explicit.length}`,
      "--outcome", "Repair succeeds", "--success", "The defect stops", "--supersedes", first.goal_id, ...explicit]);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(goalFromDisk(root, result.goal_id).origin, { defect_behavior_id: claim });
    assert.deepEqual(goalFromDisk(root, result.goal_id).resolves, [claim]);
  }
  assert.equal(readFileSync(join(root, `.gdd/behaviors/${claim}.json`), "utf8"), behaviorBefore);
  assert.equal(gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", claim,
    "--title", "unrelated repair", "--outcome", "Repair succeeds", "--success", "The defect stops"]).code, "no_defect");
});


// verifies: B-f0c2f8f6, B-4ef1f502
test("cancelled defect replacements accept their named idea through every start route", (t) => {
  const root = workspace(t);
  const idea = gdd(root, ["idea", "capture", "--title", "defect repair idea", "--need", "Repair the original defect",
    "--constraint", "Every repair write is audited"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const claim = defectBehavior(root, "An idea-linked replacement retains its defect root.");
  const first = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-idea", idea.idea_id,
    "--from-defect", claim, "--title", "original idea defect repair",
    "--outcome", "Repair succeeds", "--success", "The defect stops"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(gdd(root, ["goal", "cancel", "--goal", first.goal_id,
    "--approved-by", "tester", "--reason", "Replace the cancelled attempt"]).ok, true);
  const original = goalFromDisk(root, first.goal_id);
  for (const resolved of [false, true]) {
    if (resolved) assert.equal(gdd(root, ["behavior", "amend", "--behavior", claim, "--resolves-defect"]).ok, true);
    const behaviorBefore = readFileSync(join(root, `.gdd/behaviors/${claim}.json`), "utf8");
    const routes = [
      ["goal", "start"],
      ["goal", "start", "--from-defect", claim],
      ["goal", "start", "--from-idea", idea.idea_id],
      ["goal", "start", "--from-idea", idea.idea_id, "--from-defect", claim],
      ["idea", "to-goal", "--idea", idea.idea_id, "--from-defect", claim],
    ];
    for (const [index, route] of routes.entries()) {
      const result = gdd(root, [...route, "--title", `named idea replacement ${resolved} ${index}`,
        "--outcome", "Repair succeeds", "--success", "The defect stops", "--supersedes", first.goal_id]);
      assert.equal(result.ok, true, JSON.stringify(result));
      const replacement = goalFromDisk(root, result.goal_id);
      assert.deepEqual(replacement.origin, original.origin);
      assert.deepEqual(replacement.constraints.map(c => c.statement), ["Every repair write is audited"]);
      assert.deepEqual(replacement.resolves, original.resolves);
      assert.equal(replacement.input_forms_none, original.input_forms_none);
      assert.equal(replacement.authority.autonomous, undefined);
    }
    assert.equal(readFileSync(join(root, `.gdd/behaviors/${claim}.json`), "utf8"), behaviorBefore);
  }
  assert.deepEqual(goalFromDisk(root, first.goal_id), original);
});


function defectPlanCase1(rootKind, t) {
    const root = workspace(t);
    const statements = ["Every write is audited", "Every read is authorized"];
    const idea = gdd(root, ["idea", "capture", "--title", "constrained replacement", "--need", "Keep repair constraints",
      ...statements.flatMap(s => ["--constraint", s])]);
    assert.equal(idea.ok, true, JSON.stringify(idea));
    let rootFlags;
    let plan;
    if (rootKind === "defect") {
      const claim = defectBehavior(root, "A constrained replacement repairs its original defect.");
      rootFlags = ["--from-defect", claim];
    } else {
      const created = gdd(root, ["plan", "new", "--idea", idea.idea_id, "--name", "constrained-plan",
        "--concept", "Repair while keeping the idea constraints."]);
      assert.equal(created.ok, true, JSON.stringify(created));
      plan = created.plan;
      draft(join(root, plan), "Workflows", "The user completes the repair.");
      draft(join(root, plan), "Specifications", "The repair passes its regression checks.");
      rootFlags = ["--from-plan", plan];
    }
    const first = gdd(root, [...(plan ? ["plan", "emit", "--plan", plan] : ["goal", "start", ...rootFlags]), ...FIXTURE_NONE, "--from-idea", idea.idea_id,
      "--title", "constrained predecessor", "--outcome", "Repair succeeds", "--success", "The repair works"]);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.deepEqual(goalFromDisk(root, first.goal_id).constraints.map(c => c.statement), statements);
    assert.equal(gdd(root, ["goal", "cancel", "--goal", first.goal_id, "--approved-by", "tester", "--reason", "Replace attempt"]).ok, true);
    if (plan) {
      const closed = gdd(root, ["plan", "close", "--plan", plan]);
      assert.equal(closed.ok, true, JSON.stringify(closed));
    }
    const ideaBefore = gdd(root, ["ideas", "--idea", idea.idea_id]).ideas[0];
    for (const explicit of [[], rootFlags]) {
      const args = ["goal", "start", ...explicit, "--supersedes", first.goal_id,
        "--outcome", "Repair succeeds", "--success", "The repair works"];
      for (const [index, flags, expected] of [
        [0, [], statements],
        [1, ["--without-constraint", "write"], [statements[1]]],
        [2, ["--without-constraint", "write", "--without-constraint", "read"], []],
        [3, ["--constraint", "Only this explicit constraint"], ["Only this explicit constraint"]],
      ]) {
        const result = gdd(root, [...args, "--title", `constrained ${rootKind} ${explicit.length} ${index}`, ...flags]);
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.deepEqual(goalFromDisk(root, result.goal_id).constraints.map(c => c.statement), expected);
        const check = gdd(root, ["audit", "--goal", result.goal_id]).goals[0].checks.find(c => c.id === "constraint_evidence");
        assert.equal(check.applicable, expected.length > 0);
        if (expected.length) assert.equal(check.passed, false);
      }
      const before = readdirSync(join(root, ".gdd/goals")).sort();
      for (const [flags, code] of [
        [["--without-constraint", "unknown form"], "no_such_constraint"],
        [["--without-constraint", "Every"], "ambiguous_constraint"],
        [["--constraint", "Explicit", "--without-constraint", "write"], "invalid_value"],
      ]) {
        const result = gdd(root, [...args, "--title", "invalid narrowing", ...flags]);
        assert.equal(result.code, code, JSON.stringify(result));
        assert.deepEqual(readdirSync(join(root, ".gdd/goals")).sort(), before);
      }
    }
    assert.deepEqual(gdd(root, ["ideas", "--idea", idea.idea_id]).ideas[0].constraints, ideaBefore.constraints);
  }


// verifies: B-f0c2f8f6, B-4ef1f502
test("retained defect roots inherit idea constraints and validate explicit narrowing", (t) => defectPlanCase1("defect", t));


// verifies: B-f0c2f8f6, B-4ef1f502
test("retained plan roots inherit idea constraints and validate explicit narrowing", (t) => defectPlanCase1("plan", t));


// verifies: B-f0c2f8f6, B-c724cbb5
test("retained plan roots still refuse an unrelated named idea through every start route", (t) => {
  const root = workspace(t);
  const idea = gdd(root, ["idea", "capture", "--title", "unrelated replacement idea", "--need", "A separate need"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const claim = defectBehavior(root, "A retained plan must belong to its named idea.");
  const { plan } = defectPlan(root, "idea-membership-plan", [claim]);
  const first = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan,
    "--title", "original membership repair", "--outcome", "Repair succeeds", "--success", "The defect stops"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(gdd(root, ["goal", "cancel", "--goal", first.goal_id,
    "--approved-by", "tester", "--reason", "Replace the cancelled attempt"]).ok, true);
  const before = readdirSync(join(root, ".gdd/goals")).sort();
  for (const route of [
    ["goal", "start", "--from-idea", idea.idea_id],
    ["goal", "start", "--from-idea", idea.idea_id, "--from-plan", plan],
    ["idea", "to-goal", "--idea", idea.idea_id, "--from-plan", plan],
  ]) {
    const result = gdd(root, [...route, "--title", "unrelated idea replacement",
      "--outcome", "Repair succeeds", "--success", "The defect stops", "--supersedes", first.goal_id]);
    assert.equal(result.code, "plan_not_on_idea", JSON.stringify(result));
    assert.deepEqual(readdirSync(join(root, ".gdd/goals")).sort(), before);
  }
});


// verifies: B-f0c2f8f6
test("replacement roots refuse ambiguity and active predecessors without writing", (t) => {
  const root = workspace(t);
  const claims = [defectBehavior(root, "First replacement root."), defectBehavior(root, "Second replacement root.")];
  const predecessors = claims.map((claim, index) => {
    const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", claim,
      "--title", `predecessor ${index}`, "--outcome", "Repair succeeds", "--success", "The defect stops"]);
    assert.equal(started.ok, true, JSON.stringify(started));
    return started.goal_id;
  });
  const start = ["goal", "start", "--title", "replacement refusal", "--outcome", "Repair succeeds", "--success", "The defect stops"];
  const snapshot = () => readdirSync(join(root, ".gdd"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path, readFileSync(path, "utf8")];
    }).sort(([a], [b]) => a.localeCompare(b));
  let before = snapshot();
  assert.equal(gdd(root, [...start, "--supersedes", predecessors[0]]).code, "goal_not_terminal");
  assert.deepEqual(snapshot(), before);
  for (const id of predecessors) assert.equal(gdd(root, ["goal", "cancel", "--goal", id,
    "--approved-by", "tester", "--reason", "Replace the cancelled attempt"]).ok, true);
  before = snapshot();
  assert.equal(gdd(root, [...start, ...predecessors.flatMap((id) => ["--supersedes", id])]).code, "ambiguous_replacement_root");
  assert.deepEqual(snapshot(), before);
  assert.equal(gdd(root, [...start, "--supersedes", predecessors[0], "--from-defect", claims[0], "--from-plan", "unknown"]).ok, false);
  assert.deepEqual(snapshot(), before);
  assert.equal(gdd(root, [...start, "--supersedes", predecessors[0], "--from-defect", "B-unknown"]).code, "no_such_behavior");
  assert.deepEqual(snapshot(), before);
  assert.equal(gdd(root, [...start, "--supersedes", predecessors[0], "--autonomous"]).code, "autonomous_root_required");
  assert.deepEqual(snapshot(), before);
  const selected = gdd(root, [...start, ...predecessors.flatMap((id) => ["--supersedes", id]), "--from-defect", claims[0]]);
  assert.equal(selected.ok, true, JSON.stringify(selected));
  assert.deepEqual(goalFromDisk(root, selected.goal_id).origin, { defect_behavior_id: claims[0] });
});


// verifies: B-03d66881, B-d78ab0bb, B-cb47574e, B-f0c2f8f6
test("retained plans bind promises and refuse opposite flags and conflicting callouts", (t) => {
  const root = workspace(t);
  const defect = defectBehavior(root, "The catalog probe retains original defect provenance.");
  const keep = plainBehavior(root, "The catalog probe keeps a binding preservation promise.");
  const replace = plainBehavior(root, "The catalog probe retires a separate rule.");
  const { plan, path } = defectPlan(root, "catalog-probe-plan", [defect]);
  writeFileSync(path, readFileSync(path, "utf8").replace("## Diagnosis", `> Preserves: ${keep}\n> Retires: ${replace}\n\n## Diagnosis`));
  const first = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan,
    "--title", "original catalog probe", "--outcome", "Repair succeeds", "--success", "The defect stops"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(goalFromDisk(root, first.goal_id).constraints.some((c) => c.behavior_id === keep), true);
  assert.equal(gdd(root, ["goal", "cancel", "--goal", first.goal_id,
    "--approved-by", "tester", "--reason", "Replace the cancelled probe"]).ok, true);
  const document = readFileSync(path, "utf8");
  for (const explicit of [[], ["--from-plan", plan]]) {
    writeFileSync(path, document);
    const args = ["goal", "start", "--supersedes", first.goal_id, ...explicit,
      "--outcome", "Repair succeeds", "--success", "The defect stops"];
    const second = gdd(root, [...args, "--title", `replacement catalog promise ${explicit.length}`]);
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(goalFromDisk(root, second.goal_id).constraints.some((c) => c.behavior_id === keep), true);
    assert.deepEqual(goalFromDisk(root, second.goal_id).retires, [replace]);
    for (const [flag, behavior] of [["preserves", keep], ["retires", replace]]) {
      const refused = gdd(root, [...args, "--title", `opposite ${flag} ${explicit.length}`, `--${flag}`, behavior, `--clear-${flag}`]);
      assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
    }
    const narrowed = gdd(root, [...args, "--title", `clear one callout ${explicit.length}`, "--clear-preserves"]);
    assert.equal(narrowed.ok, true, JSON.stringify(narrowed));
    assert.equal(goalFromDisk(root, narrowed.goal_id).constraints.length, 0);
    assert.deepEqual(goalFromDisk(root, narrowed.goal_id).retires, [replace]);
    writeFileSync(path, document.replace(`> Retires: ${replace}`, `> Retires: ${keep}`));
    const conflicting = gdd(root, [...args, "--title", `conflicting callouts ${explicit.length}`]);
    assert.equal(conflicting.code, "preserve_and_retire", JSON.stringify(conflicting));
  }
});


// verifies: B-29c49d21, B-2ad140d5, B-cb38097d, B-72cb174a, B-3968c610, B-8b33abc7, B-f6c1eb0b, B-f0c2f8f6
test("retained plans validate current forms and envelope and inherit current outcomes on explicit and inferred roots", (t) => {
  const root = workspace(t);
  const claim = defectBehavior(root, "A retained plan still validates current declarations.");
  const { plan, path } = defectPlan(root, "retained-declarations", [claim]);
  const first = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan,
    "--title", "original declarations", "--outcome", "Repair succeeds", "--success", "The defect stops"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(gdd(root, ["goal", "cancel", "--goal", first.goal_id, "--approved-by", "tester", "--reason", "Replace the cancelled attempt"]).ok, true);
  assert.equal(gdd(root, ["plan", "close", "--plan", plan]).ok, true);
  assert.equal(gdd(root, ["area", "propose", "--name", "Repair", "--slug", "repair"]).ok, true);
  assert.equal(gdd(root, ["area", "confirm", "--area", "repair", "--approved-by", "tester"]).ok, true);
  const proposed = gdd(root, ["outcome", "propose", "--statement", "An adopter can finish a repaired workflow.", "--area", "repair"]);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  assert.equal(gdd(root, ["outcome", "confirm", "--outcome", proposed.outcome_id, "--approved-by", "tester"]).ok, true);
  const before = readFileSync(path, "utf8");
  const forms = "### Input forms\n\n- **Plan file** — text — accepts: markdown — because: authored contract — otherwise: input_forms_unreadable\n";
  const envelope = "### Operating envelope\n\n- **widen** — ENV-repair-probe — input — Authored replacement plan files.\n";
  const outcomes = `### Outcome delta\n\n**Deliver** — ${proposed.outcome_id}\n\n**Change** — _None._\n\n**Propose** — _None._\n`;
  const document = before + '\n' + forms + '\n' + envelope + '\n' + outcomes;
  for (const explicit of [[], ["--from-plan", plan]]) {
    const args = ["goal", "start", "--title", `replacement declarations ${explicit.length}`,
      "--outcome", "Repair succeeds", "--success", "The defect stops", "--supersedes", first.goal_id, ...explicit];
    writeFileSync(path, document);
    assert.equal(gdd(root, args).code, "missing_approval");
    const made = gdd(root, [...args, "--approved-by", "tester"]);
    assert.equal(made.ok, true, JSON.stringify(made));
    const goal = goalFromDisk(root, made.goal_id);
    assert.equal(goal.input_forms[0].input, "Plan file");
    assert.deepEqual(goal.outcomes, [proposed.outcome_id]);
    assert.equal(goal.envelope.widen[0].id, "ENV-repair-probe");
    assert.equal(goal.authority.autonomous, undefined);
    writeFileSync(path, document.replace("accepts: markdown", "unknown: markdown"));
    assert.equal(gdd(root, [...args, ...FIXTURE_NONE, "--title", `invalid forms ${explicit.length}`]).code, "input_forms_unreadable");
    writeFileSync(path, document.replace("— input — Authored", "— unknown — Authored"));
    assert.equal(gdd(root, [...args, "--title", `invalid envelope ${explicit.length}`]).code, "envelope_unreadable");
    writeFileSync(path, document);
    const replaced = gdd(root, [...args, "--title", `explicit replacement ${explicit.length}`, ...FIXTURE_NONE,
      "--technical", "This fixture checks a controller parser.", "--approved-by", "tester"]);
    assert.equal(replaced.ok, true, JSON.stringify(replaced));
    assert.equal(goalFromDisk(root, replaced.goal_id).input_forms, undefined);
    assert.equal(goalFromDisk(root, replaced.goal_id).outcomes, undefined);
  }
});
