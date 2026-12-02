// Process designer: Rodney Willis
//
// Coverage for refusing a completed goal: the behaviors a goal established must
// be enumerable before a refusal can retire them.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|refusal fixtures create goals only to refuse them"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

const ROOT_FLAGS = ["--from-plan", "--from-defect", "--legacy-source"];

/**
 * This file inspects the behavior catalog exhaustively (exact --status and
 * --goal listings), so a bare "goal start" cannot use --from-defect — a
 * fixture defect is itself a captured behavior, and would show up in every
 * unscoped or --status-filtered listing these tests assert against.
 * --legacy-source sidesteps that: it creates no behavior, needs no
 * resolution at close, and (with no --legacy-status) starts the goal
 * "active" exactly like an ordinary one — certification_required is simply
 * false, which a cancel or close never needed to satisfy anyway.
 */
const legacySourceCounters = new Map();
function fixtureLegacySource(workspace) {
  const count = (legacySourceCounters.get(workspace) || 0) + 1;
  legacySourceCounters.set(workspace, count);
  return `test/fixture-source-${count}`;
}

function gdd(workspace, args, { now = "2026-08-23T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  let finalArgs = args;
  if ((args[0] === "goal" && args[1] === "start") || (args[0] === "idea" && args[1] === "to-goal")) {
    if (!args.some((flag) => ROOT_FLAGS.includes(flag))) {
      finalArgs = [...args, "--legacy-source", fixtureLegacySource(workspace), "--approved-by", "Test Approver"];
    }
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  preTargetedCloseFixture(workspace, args, JSON.parse(result.stdout));
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-refusal-");
  gdd(root, ["init"]);
  return root;
}

function startGoal(root, slug) {
  const created = gdd(root, [
    "goal", "start", "--title", "ship the thing", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
  ]);
  assert.equal(created.ok, true);
  return created.goal_id;
}

/** Every id the catalog returned, flattened out of the group tree. */
/** Every id a `behaviors` answer names, in either shape: the grouped tree (--full, --goal, --behavior) or the default id list. */
function ids(catalog) {
  const found = [];
  const walk = (groups) => {
    for (const group of groups || []) {
      for (const behavior of group.behaviors || []) found.push(behavior.id);
      walk(group.children);
    }
  };
  walk(catalog.groups);
  for (const row of catalog.behaviors || []) found.push(row.id);
  return found.sort();
}

// verifies: B-8295f54f
test("behaviors --goal returns only what that goal established", () => {
  const root = workspace();
  const first = startGoal(root, "first-goal");
  const second = startGoal(root, "second-goal");

  const owned = gdd(root, [
    "behavior", "capture", "--statement", "The health endpoint returns 200 when the queue is drained",
    "--applies-to", "lib/health.mjs", "--goal", first,
  ]);
  const other = gdd(root, [
    "behavior", "capture", "--statement", "The worker retries a poisoned message three times before parking it",
    "--applies-to", "lib/worker.mjs", "--goal", second,
  ]);
  // Captured by hand, so it belongs to no goal and no --goal filter may return it.
  const manual = gdd(root, [
    "behavior", "capture", "--statement", "The CLI prints its version and exits zero",
    "--applies-to", "lib/cli.mjs",
  ]);
  for (const created of [owned, other, manual]) assert.equal(created.ok, true);

  assert.deepEqual(ids(gdd(root, ["behaviors", "--goal", first])), [owned.behavior_id]);
  assert.deepEqual(ids(gdd(root, ["behaviors", "--goal", second])), [other.behavior_id]);

  // Without the flag the catalog is unnarrowed, including the manual behavior.
  assert.deepEqual(
    ids(gdd(root, ["behaviors"])),
    [owned.behavior_id, other.behavior_id, manual.behavior_id].sort(),
  );
});

// verifies: B-8295f54f
test("behaviors --goal accepts an identifier fragment and refuses an unmatched one", () => {
  const root = workspace();
  const goalId = startGoal(root, "fragment-goal");
  const created = gdd(root, [
    "behavior", "capture", "--statement", "The importer rejects a row whose id is blank",
    "--applies-to", "lib/import.mjs", "--goal", goalId,
  ]);

  assert.deepEqual(ids(gdd(root, ["behaviors", "--goal", "fragment-goal"])), [created.behavior_id]);

  const refused = gdd(root, ["behaviors", "--goal", "no-such-goal-anywhere"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "no_such_goal");
});

// verifies: B-8295f54f
test("behaviors --goal composes with --status rather than replacing it", () => {
  const root = workspace();
  const goalId = startGoal(root, "status-goal");
  const kept = gdd(root, [
    "behavior", "capture", "--statement", "The report is written as UTF-8 with a trailing newline",
    "--applies-to", "lib/report.mjs", "--goal", goalId,
  ]);
  const dropped = gdd(root, [
    "behavior", "capture", "--statement", "The report is also mirrored to the legacy share",
    "--applies-to", "lib/report.mjs", "--goal", goalId,
  ]);
  const removed = gdd(root, [
    "behavior", "remove", "--behavior", dropped.behavior_id,
    "--reason", "the legacy share was decommissioned", "--approved-by", "Rodney Willis",
  ]);
  assert.equal(removed.ok, true);

  assert.deepEqual(ids(gdd(root, ["behaviors", "--goal", goalId, "--status", "active"])), [kept.behavior_id]);
  assert.deepEqual(ids(gdd(root, ["behaviors", "--goal", goalId, "--status", "retired"])), [dropped.behavior_id]);
  assert.deepEqual(
    ids(gdd(root, ["behaviors", "--goal", goalId])),
    [kept.behavior_id, dropped.behavior_id].sort(),
  );
});

// verifies: B-8295f54f
test("a goal that established nothing returns an empty catalog rather than every behavior", () => {
  const root = workspace();
  const withBehaviors = startGoal(root, "productive-goal");
  const barren = startGoal(root, "barren-goal");
  gdd(root, [
    "behavior", "capture", "--statement", "The scheduler skips a job whose window has closed",
    "--applies-to", "lib/schedule.mjs", "--goal", withBehaviors,
  ]);

  const catalog = gdd(root, ["behaviors", "--goal", barren]);
  assert.equal(catalog.ok, true);
  assert.equal(catalog.count, 0);
  assert.deepEqual(ids(catalog), []);
});

/** Drive a goal to `satisfied` through the ordinary loop. */
function satisfyGoal(root, slug) {
  const goalId = startGoal(root, slug);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "the health endpoint answered in the suite"]);
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  return goalId;
}

function establish(root, goalId, statement, appliesTo) {
  const created = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo, "--goal", goalId]);
  assert.equal(created.ok, true);
  return created.behavior_id;
}

function auditOf(root, goalId) {
  return gdd(root, ["audit", "--goal", goalId]).goals[0];
}

// verifies: B-1b0a366b
test("goal cancel is legal from satisfied and from accepted and records previous_status", () => {
  const root = workspace();

  const fromSatisfied = satisfyGoal(root, "satisfied-goal");
  const refusedSatisfied = gdd(root, ["goal", "cancel", "--goal", fromSatisfied,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"]);
  assert.equal(refusedSatisfied.ok, true);
  assert.equal(refusedSatisfied.event.payload.previous_status, "satisfied");

  const fromAccepted = satisfyGoal(root, "accepted-goal");
  assert.equal(gdd(root, ["goal", "accept", "--goal", fromAccepted, "--approved-by", "Rodney Willis"]).ok, true);
  const refusedAccepted = gdd(root, ["goal", "cancel", "--goal", fromAccepted,
    "--approved-by", "Rodney Willis", "--reason", "judgement changed after the fact"]);
  assert.equal(refusedAccepted.ok, true);
  assert.equal(refusedAccepted.event.payload.previous_status, "accepted");

  // Abandonment while in flight still works and is distinguishable by the same field.
  const live = startGoal(root, "live-goal");
  const abandoned = gdd(root, ["goal", "cancel", "--goal", live,
    "--approved-by", "Rodney Willis", "--reason", "superseded"]);
  assert.equal(abandoned.ok, true);
  assert.equal(abandoned.event.payload.previous_status, "active");
});

// verifies: B-1b0a366b
test("goal cancel without --approved-by is refused from every status", () => {
  const root = workspace();
  const satisfied = satisfyGoal(root, "no-approval-satisfied");
  const accepted = satisfyGoal(root, "no-approval-accepted");
  gdd(root, ["goal", "accept", "--goal", accepted, "--approved-by", "Rodney Willis"]);
  const active = startGoal(root, "no-approval-active");

  for (const goalId of [satisfied, accepted, active]) {
    const refused = gdd(root, ["goal", "cancel", "--goal", goalId, "--reason", "no approver supplied"]);
    assert.equal(refused.ok, false, `${goalId} was cancelled without an approver`);
    assert.equal(refused.code, "human_authorization_required");
  }
});

// verifies: B-d6dc2ed2
test("a cancelled goal stops being audited for completion, but not for graph integrity", () => {
  const root = workspace();
  const goalId = startGoal(root, "audit-exempt-goal");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "never finished"]);

  const before = auditOf(root, goalId);
  assert.equal(before.passed, false);
  assert.ok(before.checks.some((check) => check.id === "work_terminal" && check.applicable && !check.passed));

  assert.equal(gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "not wanted"]).ok, true);

  const after = auditOf(root, goalId);
  assert.equal(after.status, "cancelled");
  assert.equal(after.passed, true);
  assert.deepEqual(after.checks.filter((check) => check.applicable).map((check) => check.id), ["graph_integrity"]);
  // Errors are dropped rather than reported against a claim nobody is making.
  assert.deepEqual(after.checks.filter((check) => check.errors.length).map((check) => check.id), []);
});

// verifies: B-d6dc2ed2
test("graph integrity is still enforced on a cancelled goal", () => {
  const root = workspace();
  const goalId = startGoal(root, "corrupt-goal");
  assert.equal(gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "not wanted"]).ok, true);
  assert.equal(auditOf(root, goalId).passed, true);

  const graphPath = join(root, ".gdd", "goals", goalId, "graph.json");
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  graph.nodes.push({ ...graph.nodes[graph.nodes.length - 1] });   // duplicate id
  writeFileSync(graphPath, JSON.stringify(graph));

  const corrupted = auditOf(root, goalId);
  assert.equal(corrupted.passed, false);
  const integrity = corrupted.checks.find((check) => check.id === "graph_integrity");
  assert.equal(integrity.applicable, true);
  assert.equal(integrity.passed, false);
  assert.ok(integrity.errors.includes("duplicate node IDs"));
});

// verifies: B-8967e21d
test("refusing a completed goal retires the behaviors it established and nothing else", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "establishing-goal");
  const other = satisfyGoal(root, "bystander-goal");
  const mine = [
    establish(root, goalId, "The health endpoint answers within 50ms", "lib/health.mjs"),
    establish(root, goalId, "A drained queue reports zero depth", "lib/queue.mjs"),
  ];
  const theirs = establish(root, other, "The bystander writes its log as JSON lines", "lib/bystander.mjs");
  const manual = gdd(root, ["behavior", "capture",
    "--statement", "The CLI prints its version and exits zero", "--applies-to", "lib/cli.mjs"]).behavior_id;

  const refused = gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"]);
  assert.equal(refused.ok, true);
  assert.deepEqual([...refused.event.payload.retired_behaviors].sort(), [...mine].sort());

  assert.equal(gdd(root, ["behaviors", "--goal", goalId, "--status", "active"]).count, 0);
  assert.deepEqual(ids(gdd(root, ["behaviors", "--goal", goalId, "--status", "retired"])), [...mine].sort());
  // Everything the refusal did not establish is untouched.
  assert.deepEqual(
    ids(gdd(root, ["behaviors", "--status", "active"])),
    [theirs, manual].sort(),
  );
});

// verifies: B-78a4ecc5
test("refusing a completed goal drops the defect field on retirement, so gdd bugs stops listing it", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "establishing-defective-goal");
  const defective = gdd(root, ["behavior", "capture",
    "--statement", "The exporter writes the header row twice.",
    "--applies-to", "lib/export-defect.mjs", "--goal", goalId,
    "--defect", "every export has a duplicated header"]).behavior_id;
  assert.ok(
    gdd(root, ["bugs"]).defects.some((entry) => entry.behavior_id === defective),
    "the fixture actually carries a defect before the goal is refused",
  );

  const refused = gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "the outcome was not wanted"]);
  assert.equal(refused.ok, true, JSON.stringify(refused));
  assert.deepEqual(refused.event.payload.retired_behaviors, [defective]);

  const retiredRecord = gdd(root, ["behaviors", "--behavior", defective]).groups
    .flatMap((g) => g.behaviors).find((entry) => entry.id === defective);
  assert.equal(retiredRecord.status, "retired");

  const path = join(root, ".gdd", "behaviors", `${defective}.json`);
  const onDisk = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(onDisk.defect, undefined, "the persisted retired record omits .defect");

  assert.ok(
    !gdd(root, ["bugs"]).defects.some((entry) => entry.behavior_id === defective),
    "gdd bugs no longer lists a behavior retired by goal cancel's refusal path",
  );
});

// verifies: B-8967e21d
test("abandoning a goal in flight retires nothing", () => {
  const root = workspace();
  const goalId = startGoal(root, "abandoned-goal");
  const behaviorId = establish(root, goalId, "A partial feature answers on its stub path", "lib/stub.mjs");

  const abandoned = gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "superseded by another approach"]);
  assert.equal(abandoned.ok, true);
  assert.equal(abandoned.event.payload.retired_behaviors, undefined);
  assert.deepEqual(ids(gdd(root, ["behaviors", "--status", "active"])), [behaviorId]);
});

// verifies: B-8967e21d
test("refusal refuses rather than stranding a goal that preserves one of the behaviors", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "preserved-goal");
  const behaviorId = establish(root, goalId, "The exporter emits a trailing newline", "lib/export.mjs");

  const dependent = gdd(root, ["goal", "start", "--title", "depends on it", "--slug", "dependent-goal",
    "--outcome", "The exporter grows a second format without losing the first",
    "--success", "Both formats round-trip", "--preserves", behaviorId]);
  assert.equal(dependent.ok, true);

  const refused = gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "not wanted"]);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "preserved_by_open_goal");
  // Nothing half-applied: the behavior is untouched and the goal is not cancelled.
  assert.equal(gdd(root, ["behaviors", "--behavior", behaviorId, "--status", "active"]).count, 1);
  assert.equal(auditOf(root, goalId).status, "satisfied");

  // Withdrawing the constraint deliberately clears the way.
  assert.equal(gdd(root, ["goal", "amend", "--goal", dependent.goal_id,
    "--approved-by", "Rodney Willis", "--retire-constraint", "CON-0001"]).ok, true);
  const second = gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "not wanted"]);
  assert.equal(second.ok, true);
  assert.deepEqual(second.event.payload.retired_behaviors, [behaviorId]);
});

// verifies: B-8967e21d
test("refusal from accepted retires the behaviors too, not only from satisfied", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "accepted-retirement");
  assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]).ok, true);
  const behaviorId = establish(root, goalId, "The reconciler settles within one cycle", "lib/reconcile.mjs");

  const refused = gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "judgement changed once we saw it running"]);
  assert.equal(refused.ok, true);
  assert.equal(refused.event.payload.previous_status, "accepted");
  assert.deepEqual(refused.event.payload.retired_behaviors, [behaviorId]);
  assert.equal(gdd(root, ["behaviors", "--goal", goalId, "--status", "active"]).count, 0);
});

// verifies: B-8967e21d
test("a dry-run refusal writes nothing and still previews the retirements", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "dry-run-goal");
  const behaviorId = establish(root, goalId, "The exporter writes one row per record", "lib/export.mjs");

  // `--dry-run` is in BOOLEAN_FLAGS, so its position in argv does not matter
  // (gdd.mjs:69-73; gdd.test.mjs's "every boolean flag reaches the command
  // it precedes" locks this for every flag in the set, including leading it).
  // It sits at the end here only because that is where a caller would
  // naturally type it, alongside the other flags.
  const preview = gdd(root, ["goal", "cancel", "--goal", goalId,
    "--approved-by", "Rodney Willis", "--reason", "not wanted", "--dry-run"]);
  assert.equal(preview.ok, true);
  assert.equal(preview.applied, false);
  // The largest thing the command does must appear in the preview, not only the event.
  assert.ok(preview.changes.some((line) => line.includes(behaviorId) && line.includes("retired")),
    `dry run hid the retirement: ${JSON.stringify(preview.changes)}`);
  assert.deepEqual(preview.event.payload.retired_behaviors, [behaviorId]);

  // Nothing actually changed.
  assert.equal(auditOf(root, goalId).status, "satisfied");
  assert.equal(gdd(root, ["behaviors", "--behavior", behaviorId, "--status", "active"]).count, 1);
});

// verifies: B-d6dc2ed2
test("a migrated goal is exempt from completion predicates the same way a cancelled one is", () => {
  const root = workspace();
  const imported = gdd(root, ["goal", "start", "--legacy-source", "project/releases/release-7",
    "--approved-by", "Test Approver",
    "--legacy-status", "migrated", "--title", "legacy thing", "--slug", "legacy-thing",
    "--outcome", "The legacy release is represented in canonical state",
    "--success", "Its history is readable"]);
  assert.equal(imported.ok, true, JSON.stringify(imported));

  const audited = auditOf(root, imported.goal_id);
  assert.equal(audited.status, "migrated");
  assert.equal(audited.passed, true);
  assert.deepEqual(audited.checks.filter((check) => check.applicable).map((check) => check.id), ["graph_integrity"]);
});

// verifies: B-8295f54f
test("behaviors --goal intersects with --applies-to rather than overriding it", () => {
  const root = workspace();
  const goalId = satisfyGoal(root, "intersect-goal");
  const other = satisfyGoal(root, "intersect-bystander");
  const wanted = establish(root, goalId, "The cart totals include tax", "lib/cart.mjs");
  establish(root, goalId, "The invoice is numbered sequentially", "lib/invoice.mjs");
  establish(root, other, "The bystander also touches the cart", "lib/cart.mjs");

  assert.deepEqual(ids(gdd(root, ["behaviors", "--goal", goalId, "--applies-to", "lib/cart.mjs"])), [wanted]);
  // Each filter alone is broader, so the intersection is doing real work.
  assert.equal(gdd(root, ["behaviors", "--goal", goalId]).count, 2);
  assert.equal(gdd(root, ["behaviors", "--applies-to", "lib/cart.mjs"]).count, 2);
});

// verifies: B-97c805f9
test("retiring established behaviors inside goal cancel updates other live goal documents", () => {
  const root = workspace();
  const establishedBy = satisfyGoal(root, "establishing-cancel-goal");
  const behaviorId = establish(root, establishedBy, "The exporter escapes delimiter characters", "lib/export.mjs");
  const observer = gdd(root, [
    "goal", "start", "--title", "observer goal", "--slug", "observer-goal",
    "--outcome", "The exporter documents escaping rules", "--success", "escaping is documented",
    "--in", "lib/export.mjs",
  ]);
  assert.equal(observer.ok, true, JSON.stringify(observer));
  const observerDoc = join(root, ".gdd", "goals", observer.goal_id, "goal.md");
  assert.equal(readFileSync(observerDoc, "utf8").includes(behaviorId), true);

  const cancelled = gdd(root, ["goal", "cancel", "--goal", establishedBy,
    "--approved-by", "Rodney Willis", "--reason", "withdrawn after completion"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.equal(readFileSync(observerDoc, "utf8").includes(behaviorId), false);
});
