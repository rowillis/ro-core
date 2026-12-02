// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fingerprint } from "../lib/core.mjs";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|list fixtures create goals only to list them"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-08-20T12:00:00Z" } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-lists-");
  gdd(root, ["init"]);
  return root;
}

function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  const next = text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`),
    `## ${heading}\n\n${body}\n`,
  );
  writeFileSync(path, next);
}

/**
 * None of these goals close, so one fixture defect per workspace is safe to
 * reuse — --from-defect's own coarseness already allows more than one goal
 * to name the same open defect; only a later close would need it resolved.
 */
const fixtureDefects = new Map();
function fixtureDefectBehavior(root) {
  if (!fixtureDefects.has(root)) {
    const captured = gdd(root, ["behavior", "capture",
      "--statement", "Fixture behaviour for tests that need a --from-defect root.",
      "--applies-to", "test/fixture.ts",
      "--defect", "fixture defect; not meant to be resolved"]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
    fixtureDefects.set(root, captured.behavior_id);
  }
  return fixtureDefects.get(root);
}

function startGoal(root, title, now) {
  return gdd(root, [
    "goal", "start",
    "--title", title,
    "--outcome", `${title} outcome`,
    "--success", `${title} criterion`,
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ], { now });
}

// verifies: B-64917d8c
test("gdd goals defaults to in-flight statuses and --history adds terminal ones", () => {
  const root = workspace();
  const live = startGoal(root, "Keep this live", "2026-08-04T09:00:00Z");
  const gone = startGoal(root, "Cancel this one", "2026-08-04T10:00:00Z");
  const cancelled = gdd(root, ["goal", "cancel", "--goal", gone.goal_id, "--approved-by", "tester"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));

  const listed = gdd(root, ["goals"]);
  assert.equal(listed.ok, true);
  assert.equal(listed.history, undefined);
  assert.deepEqual(listed.goals.map((row) => row.id), [live.goal_id]);
  assert.equal(listed.goals[0].tasks, undefined);

  const history = gdd(root, ["goals", "--history"]);
  assert.equal(history.history, true);
  assert.deepEqual(history.goals.map((row) => row.id).sort(), [live.goal_id, gone.goal_id].sort());
  assert.ok(history.goals.every((row) => row.tasks === undefined));
});

// verifies: B-64917d8c
test("gdd goals reports an open-findings count per row, omitted when there is nothing open", () => {
  const root = workspace();
  const goal = startGoal(root, "Has an open finding", "2026-08-04T09:00:00Z");

  const before = gdd(root, ["goals"]);
  assert.equal(before.goals.find((row) => row.id === goal.goal_id).open_findings, undefined);

  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goal.goal_id, "--classification", "risk", "--summary", "x", "--non-blocking", "--affects", "SC-0001"]);
  const withOpen = gdd(root, ["goals"]);
  assert.equal(withOpen.goals.find((row) => row.id === goal.goal_id).open_findings, 1);

  gdd(root, ["finding", "resolve", "--goal", goal.goal_id, "--node", "FIND-0001", "--resolution", "fixed"]);
  const afterResolve = gdd(root, ["goals"]);
  assert.equal(afterResolve.goals.find((row) => row.id === goal.goal_id).open_findings, undefined);
});

// verifies: B-64917d8c
test("gdd goals --idea applies the same default filter after the idea's goal_ids", () => {
  const root = workspace();
  gdd(root, [
    "idea", "capture", "--title", "replace confluence",
    "--need", "The wiki is unsearchable",
  ]);
  const live = gdd(root, [
    "idea", "to-goal", "--idea", "replace-confluence",
    "--title", "SSO login",
    "--outcome", "Staff sign in with SAML",
    "--success", "unauthenticated requests redirect to the IdP",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ]);
  const gone = gdd(root, [
    "idea", "to-goal", "--idea", "replace-confluence",
    "--title", "Page authoring",
    "--outcome", "Staff can create a page",
    "--success", "a signed-in user publishes a page",
    ...FIXTURE_NONE, "--from-defect", fixtureDefectBehavior(root),
  ]);
  gdd(root, ["goal", "cancel", "--goal", gone.goal.goal_id, "--approved-by", "tester"]);

  const listed = gdd(root, ["goals", "--idea", "replace-confluence"]);
  assert.deepEqual(listed.goals.map((row) => row.id), [live.goal.goal_id]);

  const history = gdd(root, ["goals", "--idea", "replace-confluence", "--history"]);
  assert.equal(history.goals.length, 2);
});

// verifies: B-3a6c9ab7
test("gdd ideas defaults to open and --history adds parked and discarded", () => {
  const root = workspace();
  gdd(root, ["idea", "capture", "--title", "keep this open", "--need", "Still peeling"]);
  gdd(root, ["idea", "capture", "--title", "park this one", "--need", "Not now"]);
  gdd(root, ["idea", "capture", "--title", "discard this one", "--need", "Never"]);
  gdd(root, ["idea", "park", "--idea", "park-this-one", "--reason", "later"]);
  gdd(root, ["idea", "discard", "--idea", "discard-this-one", "--reason", "wont"]);

  const listed = gdd(root, ["ideas"]);
  assert.equal(listed.history, undefined);
  assert.deepEqual(listed.ideas.map((row) => row.id), ["IDEA-2026-08-keep-this-open"]);

  const history = gdd(root, ["ideas", "--history"]);
  assert.equal(history.history, true);
  assert.deepEqual(
    history.ideas.map((row) => row.id).sort(),
    ["IDEA-2026-08-discard-this-one", "IDEA-2026-08-keep-this-open", "IDEA-2026-08-park-this-one"].sort(),
  );

  const one = gdd(root, ["ideas", "--idea", "park-this-one"]);
  assert.equal(one.ideas.length, 1);
  assert.equal(one.ideas[0].idea_id, "IDEA-2026-08-park-this-one");
});

// verifies: B-3a6c9ab7
test("gdd ideas --idea returns the idea's full detail record alongside its validation fields", () => {
  const root = workspace();
  gdd(root, ["idea", "capture", "--title", "detail record idea", "--need", "A place to peel from",
    "--beneficiary", "operators", "--constraint", "no new dependency", "--risk", "scope creep",
    "--signal", "seen twice this quarter|support tickets|indicative",
  ]);
  gdd(root, ["idea", "refine", "--idea", "detail-record-idea", "--outcome", "fewer duplicate reports",
    "--assumption", "operators check this daily|uncertain", "--question", "who owns triage?",
    "--option", "Add a digest|Batch the reports into one daily message",
  ]);
  gdd(root, ["idea", "evaluate", "--idea", "detail-record-idea", "--focus", "whether this need is real",
    "--dimension", "value|supported|three operators asked for it", "--recommendation", "continue",
    "--summary", "worth pursuing",
  ]);

  const detail = gdd(root, ["ideas", "--idea", "detail-record-idea"]).ideas[0];
  // The existing validation fields must still be present — this is additive.
  assert.equal(detail.idea_id, "IDEA-2026-08-detail-record-idea");
  assert.equal(detail.passed, true);
  // The full record the four detail-screen tabs need must be present too.
  assert.equal(detail.need, "A place to peel from");
  assert.deepEqual(detail.beneficiaries, ["operators"]);
  assert.deepEqual(detail.desired_outcomes, ["fewer duplicate reports"]);
  assert.equal(detail.signals.length, 1);
  assert.equal(detail.signals[0].statement, "seen twice this quarter");
  assert.equal(detail.assumptions.length, 1);
  assert.equal(detail.assumptions[0].assessment, "uncertain");
  assert.equal(detail.open_questions.length, 1);
  assert.equal(detail.open_questions[0].question, "who owns triage?");
  assert.deepEqual(detail.constraints, ["no new dependency"]);
  assert.deepEqual(detail.risks, ["scope creep"]);
  assert.equal(detail.solution_options.length, 1);
  assert.equal(detail.solution_options[0].title, "Add a digest");
  assert.equal(detail.evaluations.length, 1);
  assert.equal(detail.evaluations[0].recommendation, "continue");
  assert.equal(detail.revision, 2);
  assert.deepEqual(detail.plan_ids, []);
  assert.deepEqual(detail.goal_ids, []);
  assert.ok(detail.created_at);
  assert.ok(detail.updated_at);
});

// verifies: B-6e6d5166
test("a file under .gdd/plans that is definitively not a plan is not listed as one", () => {
  const root = workspace();
  const live = gdd(root, ["plan", "new", "--name", "live stream", "--concept", "Still being thought through."]);
  assert.equal(live.ok, true, JSON.stringify(live));
  // A companion document that lives beside plans and is not one: it opens
  // fine and carries no `Plan: <name>` header, which is what `not_a_plan`
  // means. `defectClaims` already reads that code as "not a plan document"
  // rather than "a plan I could not read"; the listing now agrees.
  writeFileSync(join(root, ".gdd/plans/2026-09-live-stream.manual-tests.md"),
    "# Manual tests\n\nSteps a person runs by hand.\n");

  const rows = gdd(root, ["plans"]).plans;
  assert.ok(!rows.some((row) => row.plan.endsWith(".manual-tests.md")),
    `a not_a_plan file was listed as a plan: ${JSON.stringify(rows)}`);
  // The real plan beside it is untouched. Every error OTHER than not_a_plan
  // still keeps its row, so a plan that cannot be parsed never vanishes.
  assert.ok(rows.some((row) => row.plan === live.plan),
    `the real plan went missing: ${JSON.stringify(rows)}`);
});

// verifies: B-0ccf1cbe
test("gdd plans defaults to in-flight and --history adds Converted, Closed, and Dropped", () => {
  const root = workspace();
  const live = gdd(root, ["plan", "new", "--name", "live stream", "--concept", "Still being thought through."]);
  const dropped = gdd(root, ["plan", "new", "--name", "orphan stream", "--concept", "Will be dropped."]);
  gdd(root, ["plan", "drop", "--plan", dropped.plan, "--reason", "cancelled"]);

  const converting = gdd(root, ["plan", "new", "--name", "token exchange", "--concept", "Short-lived tokens."]);
  const path = join(root, converting.plan);
  draft(path, "Workflows", "A caller asks the broker for a token.");
  gdd(root, ["plan", "specify", "--plan", converting.plan]);
  draft(path, "Specifications", "Tokens expire in ten minutes.");
  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", converting.plan,
    "--outcome", "no static shared secret",
    "--success", "every call carries a short-lived token",
  ]);
  assert.equal(converted.ok, true, JSON.stringify(converted));

  const streaming = gdd(root, ["plan", "new", "--name", "page authoring", "--concept", "A stream of page goals."]);
  const streamPath = join(root, streaming.plan);
  draft(streamPath, "Workflows", "An author publishes a page.");
  gdd(root, ["plan", "specify", "--plan", streaming.plan]);
  draft(streamPath, "Specifications", "A page has one current revision.");
  gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", streaming.plan,
    "--title", "Create a page",
    "--outcome", "An author publishes a page",
    "--success", "a signed-in user can create a page",
  ]);
  const closed = gdd(root, ["plan", "close", "--plan", streaming.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));

  const listed = gdd(root, ["plans"]);
  assert.equal(listed.history, undefined);
  assert.deepEqual(listed.plans.map((row) => row.plan), [live.plan]);

  const history = gdd(root, ["plans", "--history"]);
  assert.equal(history.history, true);
  const names = history.plans.map((row) => row.plan).sort();
  assert.deepEqual(names, [converting.plan, dropped.plan, live.plan, streaming.plan].sort());
});

/** A release record as the controller stores it, written straight into the fixture. */
function writeRelease(root, id, fields) {
  mkdirSync(join(root, ".gdd/releases"), { recursive: true });
  writeFileSync(join(root, ".gdd/releases", `${id}.json`), JSON.stringify({
    schema_version: "1.0", id, name: `${id} name`, goal_ids: [], status: "planned",
    created_at: "2026-08-20T12:00:00Z", deployed_at: null, ...fields,
  }, null, 2));
}

// verifies: B-1244bc09
test("gdd releases lists in-flight releases with derived status, members and suite verdict", () => {
  const root = workspace();
  const goal = startGoal(root, "Released goal", "2026-08-20T12:00:00Z");
  writeRelease(root, "REL-2026-08-planned", { goal_ids: [goal.goal_id, "GOAL-2026-08-not-in-this-checkout"] });
  writeRelease(root, "REL-2026-08-verified", { composition_evidence: [
    { verdict: "fail", full_run: { verdict: "fail", commit: "a" } },
    { verdict: "pass", full_run: { verdict: "pass", commit: "b" } }] });
  writeRelease(root, "REL-2026-08-ready", { status: "ready", composition_evidence: [{ verdict: "pass" }] });
  writeRelease(root, "REL-2026-08-deployed", { status: "deployed", deployed_at: "2026-08-21T12:00:00Z" });
  writeRelease(root, "REL-2026-08-cancelled", { status: "cancelled" });

  const listed = gdd(root, ["releases"]);
  assert.equal(listed.status, 0);
  assert.equal(listed.command, "releases");
  assert.equal(listed.history, undefined);
  assert.deepEqual(listed.releases.map((row) => [row.id, row.status, row.suite_verdict]), [
    ["REL-2026-08-planned", "planned", null],
    ["REL-2026-08-ready", "ready", null],
    ["REL-2026-08-verified", "verified", "pass"],
  ]);
  const planned = listed.releases[0];
  assert.equal(planned.title, "REL-2026-08-planned name");
  assert.deepEqual(planned.goals, [goal.goal_id, "GOAL-2026-08-not-in-this-checkout"]);
  assert.equal(planned.members, 2);
  assert.deepEqual(planned.rollup, { satisfied: 0, accepted: 0, active: 1, blocked: 0, other: 1 });

  const history = gdd(root, ["releases", "--history"]);
  assert.equal(history.history, true);
  assert.deepEqual(history.releases.map((row) => [row.id, row.status]), [
    ["REL-2026-08-cancelled", "cancelled"], ["REL-2026-08-deployed", "deployed"],
    ["REL-2026-08-planned", "planned"], ["REL-2026-08-ready", "ready"], ["REL-2026-08-verified", "verified"],
  ]);

  const one = gdd(root, ["releases", "--release", "deployed"]);
  assert.deepEqual(one.releases.map((row) => row.id), ["REL-2026-08-deployed"]);
});

// verifies: B-1244bc09
test("gdd releases answers an empty list and exit 0 when the workspace holds no release", () => {
  const listed = gdd(workspace(), ["releases"]);
  assert.equal(listed.status, 0);
  assert.deepEqual(listed.releases, []);
});

// verifies: B-1244bc09
test("gdd releases refuses a release whose stored status it does not recognize", () => {
  const root = workspace();
  writeRelease(root, "REL-2026-08-odd", { status: "shipped" });
  const listed = gdd(root, ["releases"]);
  assert.notEqual(listed.status, 0);
  assert.equal(listed.code, "unreadable_state");
});

/** The last event id on a goal's own stream, ignoring release events, as composition baselines record it. */
function baselineFor(root, goalId) {
  const events = readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return events.filter((event) => !String(event.type).startsWith("release.")).at(-1).id;
}

// verifies: B-222c536d
test("release status carries suite from the latest release verify run, null before one, and stale once the release grows", () => {
  const root = workspace();
  const first = startGoal(root, "First member", "2026-08-20T12:00:00Z");
  const second = startGoal(root, "Second member", "2026-08-20T12:01:00Z");
  writeRelease(root, "REL-2026-08-unverified", { goal_ids: [first.goal_id] });
  const unverified = gdd(root, ["release", "status", "--release", "unverified"]);
  assert.equal(unverified.ok, true, JSON.stringify(unverified));
  assert.equal(unverified.suite, null);

  const baseline = { [first.goal_id]: baselineFor(root, first.goal_id) };
  const commit = "a".repeat(40);
  writeRelease(root, "REL-2026-08-verified", { goal_ids: [first.goal_id], composition_evidence: [{
    summary: "suite passed together", verdict: "pass", references: [],
    full_run: { source: "gdd", id_or_url: "RUN-0001", commit, verdict: "pass" },
    baseline, fingerprint: fingerprint(baseline), recorded_by: "tester", recorded_at: "2026-08-20T13:00:00Z",
  }] });
  const verified = gdd(root, ["release", "status", "--release", "REL-2026-08-verified"]);
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.deepEqual(verified.suite, { run_id: "RUN-0001", commit, verdict: "pass", at: "2026-08-20T13:00:00Z", stale: false });

  const grown = gdd(root, ["release", "add-goal", "--release", "REL-2026-08-verified", "--goal", second.goal_id]);
  assert.equal(grown.ok, true, JSON.stringify(grown));
  const after = gdd(root, ["release", "status", "--release", "REL-2026-08-verified"]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.deepEqual(after.suite, { run_id: "RUN-0001", commit, verdict: "pass", at: "2026-08-20T13:00:00Z", stale: true });
});

// verifies: B-64917d8c, B-5155e31c
test("goals and dashboard name each goal's release, null for none, and keep naming a deployed or cancelled one", () => {
  const root = workspace();
  const shipped = startGoal(root, "Shipped goal", "2026-08-20T12:00:00Z");
  const dropped = startGoal(root, "Dropped goal", "2026-08-20T12:01:00Z");
  const loose = startGoal(root, "Loose goal", "2026-08-20T12:02:00Z");
  writeRelease(root, "REL-2026-08-deployed", { status: "deployed", deployed_at: "2026-08-21T12:00:00Z", goal_ids: [shipped.goal_id] });
  writeRelease(root, "REL-2026-08-cancelled", { status: "cancelled", goal_ids: [dropped.goal_id] });
  const expected = { [shipped.goal_id]: "REL-2026-08-deployed", [dropped.goal_id]: "REL-2026-08-cancelled", [loose.goal_id]: null };

  const listed = gdd(root, ["goals"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(Object.fromEntries(listed.goals.map((row) => [row.id, row.release])), expected);
  for (const row of listed.goals) assert.ok(Object.hasOwn(row, "release"), `${row.id} carries release`);

  const dashboard = gdd(root, ["dashboard"]);
  assert.equal(dashboard.ok, true, JSON.stringify(dashboard));
  const peels = dashboard.peels.flatMap((peel) => [peel, ...(peel.goals || []), ...(peel.plans || []).flatMap((plan) => plan.goals || [])])
    .filter((peel) => Object.hasOwn(expected, peel.id));
  assert.deepEqual(Object.fromEntries(peels.map((peel) => [peel.id, peel.release])), expected);
  for (const peel of peels) assert.ok(Object.hasOwn(peel, "release"), `${peel.id} carries release`);
});

// verifies: B-64917d8c, B-5155e31c
test("goals and dashboard name the release a joined batch's goals moved to, never the joined batch, even when the batch is newer", () => {
  const root = workspace();
  const joinedGoal = startGoal(root, "Joined goal", "2026-08-20T12:00:00Z");
  const batchedGoal = startGoal(root, "Batched goal", "2026-08-20T12:01:00Z");
  writeRelease(root, "REL-2026-08-target", { created_at: "2026-08-20T12:00:00Z", goal_ids: [joinedGoal.goal_id] });
  writeRelease(root, "REL-2026-08-joined-batch", { kind: "batch", status: "joined", joined_release: "REL-2026-08-target", created_at: "2026-08-21T12:00:00Z", goal_ids: [joinedGoal.goal_id] });
  writeRelease(root, "REL-2026-08-open-batch", { kind: "batch", created_at: "2026-08-21T12:00:00Z", goal_ids: [batchedGoal.goal_id] });
  const expected = { [joinedGoal.goal_id]: "REL-2026-08-target", [batchedGoal.goal_id]: "REL-2026-08-open-batch" };

  const listed = gdd(root, ["goals"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(Object.fromEntries(listed.goals.map((row) => [row.id, row.release])), expected);

  const dashboard = gdd(root, ["dashboard"]);
  assert.equal(dashboard.ok, true, JSON.stringify(dashboard));
  const peels = dashboard.peels.flatMap((peel) => [peel, ...(peel.goals || []), ...(peel.plans || []).flatMap((plan) => plan.goals || [])])
    .filter((peel) => Object.hasOwn(expected, peel.id));
  assert.deepEqual(Object.fromEntries(peels.map((peel) => [peel.id, peel.release])), expected);
});

// verifies: B-1244bc09, B-19be614b
test("release create --kind batch writes a batch, no --kind writes a release as before, and releases names each kind", () => {
  const root = workspace();
  const goal = startGoal(root, "Batched goal", "2026-08-20T12:00:00Z");
  const batch = gdd(root, ["release", "create", "--name", "Stream batch", "--kind", "batch", "--goal", goal.goal_id]);
  assert.equal(batch.ok, true, JSON.stringify(batch));
  const plain = gdd(root, ["release", "create", "--name", "Plain release", "--goal", goal.goal_id]);
  assert.equal(plain.ok, true, JSON.stringify(plain));
  const stored = (id) => JSON.parse(readFileSync(join(root, ".gdd/releases", `${id}.json`), "utf8"));
  assert.equal(stored(batch.release_id).kind, "batch");
  assert.equal(Object.hasOwn(stored(plain.release_id), "kind"), false, "a release created without --kind is written as today");
  const listed = gdd(root, ["releases"]);
  assert.deepEqual(listed.releases.map((row) => [row.id, row.kind, row.status]).sort(), [
    [batch.release_id, "batch", "planned"], [plain.release_id, "release", "planned"]].sort());
  const explicit = gdd(root, ["release", "create", "--name", "Explicit release", "--kind", "release", "--goal", goal.goal_id]);
  assert.equal(explicit.ok, true, JSON.stringify(explicit));
  assert.equal(stored(explicit.release_id).kind, "release");
});

// verifies: B-19be614b
test("release create refuses a --kind that is neither release nor batch and writes nothing", () => {
  const root = workspace();
  const goal = startGoal(root, "Unkinded goal", "2026-08-20T12:00:00Z");
  const refused = gdd(root, ["release", "create", "--name", "Odd grouping", "--kind", "bundle", "--goal", goal.goal_id]);
  assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
  assert.deepEqual(gdd(root, ["releases", "--history"]).releases, []);
});

// verifies: B-1244bc09
test("releases reads a batch's own statuses, files a joined batch under history, and refuses an unknown kind or a status the kind does not have", () => {
  const root = workspace();
  writeRelease(root, "REL-2026-08-complete-batch", { kind: "batch", status: "complete" });
  writeRelease(root, "REL-2026-08-joined-batch", { kind: "batch", status: "joined", joined_release: "REL-2026-08-target" });
  writeRelease(root, "REL-2026-08-target", { kind: "release" });
  const listed = gdd(root, ["releases"]);
  assert.equal(listed.status, 0, JSON.stringify(listed));
  assert.deepEqual(listed.releases.map((row) => [row.id, row.kind, row.status]), [
    ["REL-2026-08-complete-batch", "batch", "complete"], ["REL-2026-08-target", "release", "planned"]]);
  assert.deepEqual(gdd(root, ["releases", "--history"]).releases.map((row) => [row.id, row.status]), [
    ["REL-2026-08-complete-batch", "complete"], ["REL-2026-08-joined-batch", "joined"], ["REL-2026-08-target", "planned"]]);

  const unknownKind = workspace();
  writeRelease(unknownKind, "REL-2026-08-shipment", { kind: "shipment" });
  const refused = gdd(unknownKind, ["releases"]);
  assert.equal(refused.code, "unreadable_state", JSON.stringify(refused));
  assert.match(refused.message, /REL-2026-08-shipment\.json/);
  assert.match(refused.message, /"shipment"/);

  const deployedBatch = workspace();
  writeRelease(deployedBatch, "REL-2026-08-deployed-batch", { kind: "batch", status: "deployed" });
  assert.equal(gdd(deployedBatch, ["releases"]).code, "unreadable_state");
  const completeRelease = workspace();
  writeRelease(completeRelease, "REL-2026-08-complete-release", { status: "complete" });
  assert.equal(gdd(completeRelease, ["releases"]).code, "unreadable_state");
});

// verifies: B-19be614b
test("release ready and release deploy on a batch refuse batch_ships_nothing, name release add-goal, and write nothing", () => {
  const root = workspace();
  const goal = startGoal(root, "Batch member", "2026-08-20T12:00:00Z");
  writeRelease(root, "REL-2026-08-a-batch", { kind: "batch", goal_ids: [goal.goal_id] });
  const path = join(root, ".gdd/releases/REL-2026-08-a-batch.json");
  const eventsPath = join(root, ".gdd/goals", goal.goal_id, "events.jsonl");
  const before = readFileSync(path, "utf8");
  const events = readFileSync(eventsPath, "utf8");
  for (const args of [["release", "ready", "--release", "a-batch"],
    ["release", "deploy", "--release", "a-batch", "--approved-by", "tester", "--record-deployment", "--reference", "run-1"]]) {
    const refused = gdd(root, args);
    assert.equal(refused.code, "batch_ships_nothing", JSON.stringify(refused));
    assert.match(refused.message, /release add-goal/);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.equal(readFileSync(eventsPath, "utf8"), events);
  }
});
