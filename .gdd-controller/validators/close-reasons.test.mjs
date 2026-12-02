// Process designer: Rodney Willis
//
// Coverage for the reason a refused goal close names for each behavior it
// found undisposed: the seven reasons, the classifier's closed set, and the
// refusal that carries them.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture, targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { certificationKeeping, UNDISPOSED_REASONS, preservationCredited, preservationDigestForm, undisposedReason } from "../lib/audit.mjs";
import { declarationsDigest } from "../lib/anchors.mjs";
import { fingerprint } from "../lib/core.mjs";

const FIXTURE_NONE = ["--input-form", "none|close reason fixtures create goals only to close them"];

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

let defects = 0;
function gdd(workspace, args, { now = "2026-10-22T12:00:00Z", commitPaths = true } = {}) {
  preTargetedCloseFixture(workspace, args, commitPaths);
  let finalArgs = args;
  if (args[0] === "goal" && args[1] === "start" && !args.includes("--from-defect")) {
    defects += 1;
    const defect = gdd(workspace, ["behavior", "capture", "--statement", `Fixture behaviour ${defects} needing a defect root.`,
      "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]);
    finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", defect.behavior_id];
  } else if (args[0] === "goal" && args[1] === "close") {
    resolveRoot(workspace, args[args.indexOf("--goal") + 1], now);
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  const body = JSON.parse(result.stdout);
  // These reasons are about the run-at-HEAD contract a goal keeps until it migrates.
  if (args[0] === "goal" && args[1] === "start" && body.ok) targetedRunGoal(workspace, body.goal_id);
  return { ...body, status: result.status };
}

function resolveRoot(workspace, goalId, now) {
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

function workspace() {
  const root = fixtureDir("gdd-reasons-");
  spawnSync("git", ["-C", root, "init", "--quiet"]);
  gdd(root, ["init"]);
  return root;
}

function capture(root, statement, path) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", path]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** A goal that preserves each behavior given and has recorded passing evidence for every criterion and constraint it has. */
function goalPreserving(root, behaviorIds) {
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    ...behaviorIds.flatMap((id) => ["--preserves", id])]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "abusive clients are limited", "--reference", "test/limiter"]);
  for (const constraint of goal.constraints) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
      "--verdict", "pass", "--summary", "still holds", "--reference", "test/kept"]);
  }
  return goalId;
}

function constraintNode(constraintId, attributes = {}) {
  return { id: constraintId, type: "constraint", attributes };
}

function observation(id, subject, verdict, at, extra = {}) {
  return {
    id, type: "evidence", status: "verified", created_at: at,
    attributes: { kind: "test", verdict, subject_id: subject.id, fingerprint: fingerprint(subject.attributes), admissible: true, observed_at: at, ...extra },
  };
}

// verifies: B-501953cd
test("the classifier names the first of the seven reasons that holds, and its closed set is exactly those seven", () => {
  assert.deepEqual(UNDISPOSED_REASONS.slice().sort(), ["absent", "open_defect", "self_graded", "stale", "superseded", "waiver_too_short", "waiver_unverified"]);
  const constraint = constraintNode("CON-0002", { statement: "kept" });
  const pass = observation("EVD-0001", constraint, "pass", "2026-10-22T10:00:00Z");

  assert.equal(undisposedReason({ behavior: {}, constraint: null, evidence: [] }), "absent");
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [] }), "absent");
  assert.equal(undisposedReason({ behavior: { defect: "open" }, constraint, evidence: [pass] }), "open_defect");
  assert.equal(undisposedReason({ behavior: { defect: "open" }, shortWaiver: true }), "waiver_too_short");
  // An unverified waiver comes before everything but a short one.
  assert.equal(undisposedReason({ behavior: { defect: "open" }, waiverUnverified: true, constraint, evidence: [pass] }), "waiver_unverified");
  assert.equal(undisposedReason({ shortWaiver: true, waiverUnverified: true }), "waiver_too_short");
  assert.equal(undisposedReason({ waiverUnverified: "yes" }), "absent");

  // A pass followed by a later fail: the newer observation is the belief, though the pass stays admissible.
  const fail = observation("EVD-0002", constraint, "fail", "2026-10-22T11:00:00Z");
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [pass, fail] }), "superseded");
  // A pass withdrawn by invalidation.
  const withdrawn = { ...pass, status: "superseded", attributes: { ...pass.attributes, admissible: false } };
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [withdrawn] }), "superseded");
  // A pass ruled inadmissible and not withdrawn is not evidence, so nothing preserves the behavior.
  const ruled = { ...pass, attributes: { ...pass.attributes, admissible: false } };
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [ruled] }), "absent");

  // A pass recorded against wording the constraint no longer has.
  const reworded = constraintNode("CON-0002", { statement: "kept, differently" });
  assert.equal(undisposedReason({ behavior: {}, constraint: reworded, evidence: [pass] }), "stale");

  // A current pass is not enough where a test verifies the behavior and no controller run passed it.
  const bound = observation("EVD-0001", constraint, "pass", "2026-10-22T10:00:00Z", { declarations_digest: "sha256:head" });
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [bound], selfGraded: true, headDigest: "sha256:head" }), "self_graded");
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [bound], selfGraded: false, headDigest: "sha256:head" }), "absent");
});

// verifies: B-d3f53dd7
test("a current pass recorded against other anchored code than HEAD holds, or with no digest, classifies stale", () => {
  const constraint = constraintNode("CON-0002", { statement: "kept" });
  const bound = observation("EVD-0001", constraint, "pass", "2026-10-22T10:00:00Z", { declarations_digest: "sha256:before" });
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [bound], headDigest: "sha256:after" }), "stale");
  // Recorded before the field existed: never guessed current.
  const unbound = observation("EVD-0001", constraint, "pass", "2026-10-22T10:00:00Z");
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [unbound], headDigest: "sha256:after" }), "stale");
  // No HEAD to recompute the digest at.
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [bound], headDigest: null }), "stale");
  // Only the newest current observation is judged: an older pass that matches does not rescue a newer one that does not.
  const older = observation("EVD-0001", constraint, "pass", "2026-10-22T09:00:00Z", { declarations_digest: "sha256:after" });
  const newer = observation("EVD-0002", constraint, "pass", "2026-10-22T10:00:00Z", { declarations_digest: "sha256:before" });
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [older, newer], headDigest: "sha256:after" }), "stale");
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [newer, older], headDigest: "sha256:before" }), "absent");
});

// verifies: B-d3f53dd7
test("a later fail is superseded even when a still newer pass no longer speaks for the constraint", () => {
  const constraint = constraintNode("CON-0002", { statement: "kept" });
  const pass = observation("EVD-0001", constraint, "pass", "2026-10-22T09:00:00Z", { declarations_digest: "sha256:head" });
  const fail = observation("EVD-0002", constraint, "fail", "2026-10-22T10:00:00Z", { declarations_digest: "sha256:head" });
  const reworded = constraintNode("CON-0002", { statement: "kept, differently" });
  const late = observation("EVD-0003", reworded, "pass", "2026-10-22T11:00:00Z", { declarations_digest: "sha256:head" });
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [pass, fail, late], headDigest: "sha256:head" }), "superseded");
});

// verifies: B-32f943f0
test("preservationCredited credits only the newest current pass whose digest equals the one at HEAD", () => {
  const constraint = constraintNode("CON-0002", { statement: "kept" });
  const edgeFor = (node) => ({ source: node.id, target: constraint.id, relation: "verifies" });
  const credited = (evidence, headDigest) => {
    const nodes = [constraint, ...evidence];
    return preservationCredited(constraint.id, nodes, new Map(nodes.map((node) => [node.id, node])), evidence.map(edgeFor), headDigest);
  };
  const pass = observation("EVD-0001", constraint, "pass", "2026-10-22T09:00:00Z", { declarations_digest: "sha256:head" });
  assert.equal(credited([pass], "sha256:head"), true);
  assert.equal(credited([pass], "sha256:other"), false);
  assert.equal(credited([pass], null), false);
  const { declarations_digest: _dropped, ...withoutDigest } = pass.attributes;
  assert.equal(credited([{ ...pass, attributes: withoutDigest }], "sha256:head"), false);
  // A pass followed by a later fail: the pass is still admissible, and still not credited.
  const fail = observation("EVD-0002", constraint, "fail", "2026-10-22T10:00:00Z", { declarations_digest: "sha256:head" });
  assert.equal(credited([pass, fail], "sha256:head"), false);
  // Withdrawn by invalidation.
  assert.equal(credited([{ ...pass, status: "superseded" }], "sha256:head"), false);
});

// verifies: B-501953cd
test("evidence of a shape no rule recognizes classifies absent and never throws", () => {
  const constraint = constraintNode("CON-0002", { statement: "kept" });
  const unrecognized = [
    null, undefined, 7, "evidence", [], {},
    { type: "evidence" },
    { type: "evidence", attributes: null },
    { type: "evidence", attributes: { subject_id: "CON-0002", verdict: "maybe" } },
    { type: "evidence", attributes: { subject_id: "CON-0002", verdict: ["pass"] } },
    { type: "evidence", attributes: { subject_id: "CON-0009", verdict: "pass" } },
  ];
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: unrecognized }), "absent");
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: "not a list" }), "absent");
  assert.equal(undisposedReason({ behavior: {}, constraint: { statement: "no id" }, evidence: unrecognized }), "absent");
  assert.equal(undisposedReason({ behavior: null, constraint: "CON-0002", evidence: unrecognized }), "absent");
  assert.equal(undisposedReason(), "absent");
  assert.equal(undisposedReason({ shortWaiver: "yes", selfGraded: "yes" }), "absent");
});

// verifies: B-501953cd
test("a refused close gives each undisposed behavior a reason beside the fields it already had", () => {
  const root = workspace();
  const unwaived = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const goalId = goalPreserving(root, []);
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.equal(refused.details.unaddressed.length, 1);
  const [row] = refused.details.unaddressed;
  // The fields it had, in their places, then what says what is stale.
  assert.deepEqual(Object.keys(row), ["behavior_id", "statement", "matched_path", "reason", "head_commit", "current_digest", "subject", "pulled_by", "changed_anchors"]);
  assert.equal(row.behavior_id, unwaived);
  assert.equal(row.reason, "absent");
  // The declarations of its own the change rewrote. The changed path reads at
  // file grain, so the whole path counts as this behavior's changed anchor.
  assert.deepEqual(row.changed_anchors, ["src/audit-log.ts"]);
});

// verifies: B-501953cd, B-2610745a
test("a --unaffected reason of nineteen characters is refused waiver_too_short for that behavior alone, beside valid dispositions for the rest", () => {
  const root = workspace();
  const shortOne = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const waivedOne = capture(root, "The audit log rotates daily.", "src/audit-log.ts");
  const unansweredOne = capture(root, "The audit log keeps thirty days.", "src/audit-log.ts");
  const goalId = goalPreserving(root, []);
  const nineteen = "a".repeat(19);
  assert.equal(nineteen.length, 19);

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", `${shortOne}|${nineteen}`,
    "--unaffected", `${waivedOne}|the rotation code was never touched by this goal`]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const reasons = Object.fromEntries(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]));
  assert.deepEqual(reasons, { [shortOne]: "waiver_too_short", [unansweredOne]: "absent" });

  // Nothing about the short waiver changed the goal.
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  assert.equal(goal.status, "active");

  // Twenty characters credits it, leaving only the behavior nothing answered.
  const retried = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", `${shortOne}|${"a".repeat(20)}`,
    "--unaffected", `${waivedOne}|the rotation code was never touched by this goal`]);
  assert.equal(retried.code, "behavior_overlap_unaddressed", JSON.stringify(retried));
  assert.deepEqual(retried.details.unaddressed.map((row) => row.behavior_id), [unansweredOne]);
});

// verifies: B-2610745a
test("a --unaffected reason that is too short and names a behavior no overlap asks about still refuses unaffected_unjustified", () => {
  const root = workspace();
  const unrelated = capture(root, "The billing export runs nightly.", "src/billing.ts");
  capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const goalId = goalPreserving(root, []);

  const stray = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", `${unrelated}|too short`]);
  assert.equal(stray.code, "unaffected_unjustified", JSON.stringify(stray));
  assert.equal(stray.details.behavior_id, unrelated);
  assert.equal(stray.details.why, "too short");
  assert.equal(stray.details.minimum, 20);

  // With nothing changed there is no overlap to report it beside.
  const unchanged = gdd(root, ["goal", "close", "--goal", goalId, "--unaffected", `${unrelated}|too short`]);
  assert.equal(unchanged.code, "unaffected_unjustified", JSON.stringify(unchanged));
});

/**
 * Track `src/audit-log.ts`, the file the audit-log behaviors apply to, so
 * preservation evidence on them has a subject to digest: evidence recorded
 * while a behavior's paths matched no file never credits (B-27287810). One
 * declaration is anchored to every behavior in `governs`.
 */
function trackAuditLog(root, governs) {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/audit-log.ts"), `// governs: ${governs.join(", ")}\nexport const AUDIT_LOG = "audit.log";\n`);
  spawnSync("git", ["-C", root, "add", "src/audit-log.ts"]);
}

/**
 * Capture the goal's own audit-log delta and anchor it on the declaration the
 * `preserved` behaviors already govern, so the change reaches them, then
 * re-record their preservation evidence against the changed declaration.
 */
function captureAuditLogDelta(root, goalId, preserved) {
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The audit log writes one line for every rejected request.", "--applies-to", "src/audit-log.ts"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  trackAuditLog(root, [...preserved, delta.behavior_id]);
  // The captured delta carries the verifies half of the pair close asks for.
  writeFileSync(join(root, "audit-log-delta.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${delta.behavior_id}\ntest("the audit log writes one line per rejected request", () => {});\n`);
  spawnSync("git", ["-C", root, "add", "audit-log-delta.test.mjs"]);
  for (const behaviorId of preserved) {
    const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", preservingConstraint(root, goalId, behaviorId).id,
      "--kind", "test", "--verdict", "pass", "--summary", "still holds once the delta is anchored", "--reference", "test/kept"]);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
  }
  return delta.behavior_id;
}

/** Track a test file in the workspace's git index, naming one behavior in a `verifies:` comment. */
function trackTestVerifying(root, behaviorId) {
  writeFileSync(join(root, "audit-log.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${behaviorId}\ntest("the audit log records the client IP", () => {});\n`);
  spawnSync("git", ["-C", root, "add", "audit-log.test.mjs"]);
}

// verifies: B-501953cd
test("a preserved behavior a test verifies, held only by evidence the agent recorded, is refused self_graded", () => {
  const root = workspace();
  const verified = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  trackAuditLog(root, [verified]);
  trackTestVerifying(root, verified);
  const goalId = goalPreserving(root, [verified]);

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[verified, "self_graded"]]);
});

// verifies: B-501953cd
test("a controller-run targeted test that passes a behavior's verifying test clears self_graded", () => {
  const root = workspace();
  const verified = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const commitAll = (message) => {
    spawnSync("git", ["-C", root, "add", "-A"]);
    spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", "commit", "--quiet", "-m", message]);
  };
  trackAuditLog(root, [verified]);
  commitAll("baseline");
  const goalId = goalPreserving(root, [verified]);
  trackTestVerifying(root, verified);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const configured = gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  captureAuditLogDelta(root, goalId, [verified]);
  commitAll("tests");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts"]);
  assert.deepEqual(refused.details?.unaddressed?.map((row) => [row.behavior_id, row.reason]), [[verified, "self_graded"]], JSON.stringify(refused));

  // The close wrapper resolved the goal's root defect; the run must be taken on a clean checkout.
  commitAll("root resolved");
  // A configured `node --test` must not inherit this file's own test run.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const ran = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-22T12:00:00Z",
    "test", "run", "--goal", goalId], { encoding: "utf8", env });
  assert.equal(JSON.parse(ran.stdout).passed, true, ran.stdout);
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--statement-read", `${verified}|${READ_JUDGEMENT}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-501953cd
test("a preserved behavior no test verifies is still preserved by evidence the agent recorded", () => {
  const root = workspace();
  const unverified = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const other = capture(root, "The audit log rotates daily.", "src/rotation.ts");
  trackAuditLog(root, [unverified]);
  trackTestVerifying(root, other);
  const goalId = goalPreserving(root, [unverified]);
  // The delta a goal owes for having changed code at all.
  captureAuditLogDelta(root, goalId, [unverified]);

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--statement-read", `${unverified}|${READ_JUDGEMENT}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

function commitAll(root, message) {
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", "commit", "--quiet", "-m", message]);
}

/** A test case verifying the goal's own limiter delta: the verifies half of the pair close asks of a behavior it captured. */
function verifyDelta(root, deltaId) {
  writeFileSync(join(root, "limiter-delta.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${deltaId}\ntest("the limiter counts from the first request", () => {});\n`);
}

/** `src/limiter.mjs` with one declaration anchored to each behavior in `governs`. */
function writeLimiter(root, governs, body) {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/limiter.mjs"), `// governs: ${governs.join(", ")}\nexport function limit(count) {\n  return ${body};\n}\n`);
}

/**
 * A goal preserving a behavior anchored in `src/limiter.mjs`, whose evidence
 * was recorded before the anchored declaration changed, with that change and
 * the goal's own behavior delta committed.
 */
function preservedThenChanged() {
  const root = workspace();
  const kept = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  writeLimiter(root, [kept], "count > 3");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, [kept]);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter counts requests from the first one in a window.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  writeLimiter(root, [kept, delta.behavior_id], "count >= 4");
  verifyDelta(root, delta.behavior_id);
  commitAll(root, "change the anchored declaration");
  return { root, goalId, kept };
}

function preservingConstraint(root, goalId, behaviorId) {
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  return goal.constraints.find((item) => item.behavior_id === behaviorId);
}

// verifies: B-32f943f0, B-d3f53dd7
test("evidence recorded before an anchored declaration changed is refused stale, and re-recording it lets the close through", () => {
  const { root, goalId, kept } = preservedThenChanged();
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[kept, "stale"]]);
  assert.match(refused.message, /Re-record it against the committed HEAD with a new --summary/);

  const rerecorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", preservingConstraint(root, goalId, kept).id,
    "--kind", "test", "--verdict", "pass", "--summary", "still holds after the boundary moved", "--reference", "test/kept"]);
  assert.equal(rerecorded.ok, true, JSON.stringify(rerecorded));
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--statement-read", `${kept}|${READ_JUDGEMENT}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-32f943f0, B-d3f53dd7
test("preservation evidence with no declarations_digest is refused stale with a message to re-record it", () => {
  const root = workspace();
  const kept = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  writeLimiter(root, [kept], "count > 3");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, [kept]);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter counts requests from the first one in a window.", "--applies-to", "src/limiter.mjs"]);
  writeLimiter(root, [kept, delta.behavior_id], "count > 3");
  verifyDelta(root, delta.behavior_id);
  commitAll(root, "anchor the delta");
  // Evidence as it was recorded before the field existed.
  const graphPath = join(root, `.gdd/goals/${goalId}/graph.json`);
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  const bound = graph.nodes.filter((node) => node.type === "evidence" && node.attributes.declarations_digest);
  assert.equal(bound.length, 1);
  for (const node of bound) delete node.attributes.declarations_digest;
  writeFileSync(graphPath, JSON.stringify(graph, null, 2));

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[kept, "stale"]]);
  assert.match(refused.message, /without a declarations_digest\. Re-record it/);
});

// verifies: B-27287810
test("two behaviors whose applies_to match no file each record a null declarations_digest with subject none", () => {
  const root = workspace();
  const first = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  const second = capture(root, "The audit log rotates daily.", "src/rotation.ts");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, [first, second]);
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"));
  const recorded = [first, second].map((behaviorId) => {
    const constraintId = preservingConstraint(root, goalId, behaviorId).id;
    const node = graph.nodes.filter((item) => item.type === "evidence" && item.attributes.subject_id === constraintId).at(-1);
    return [Object.hasOwn(node.attributes, "declarations_digest"), node.attributes.declarations_digest, node.attributes.digest_subject];
  });
  assert.deepEqual(recorded, [[true, null, "none"], [true, null, "none"]]);
});

// verifies: B-27287810
test("evidence record refuses --attr digest_subject: only the controller writes it", () => {
  const root = workspace();
  const kept = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, [kept]);
  const refused = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "forged subject", "--attr", "digest_subject=none"]);
  assert.equal(refused.code, "reserved_attribute", JSON.stringify(refused));
});

// verifies: B-27287810, B-32f943f0, B-d3f53dd7
test("evidence recorded while a behavior matched no file is refused stale once a matching file is added", () => {
  const root = workspace();
  const kept = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, [kept]);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter counts requests from the first one in a window.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  writeLimiter(root, [kept, delta.behavior_id], "count > 3");
  verifyDelta(root, delta.behavior_id);
  commitAll(root, "add the limiter");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[kept, "stale"]]);
  assert.match(refused.message, /matched no file/);
});

// verifies: B-27287810, B-32f943f0
test("evidence with a null declarations_digest never credits preservation, even while the behavior still matches no file", () => {
  const constraint = constraintNode("CON-0001", { behavior_id: "B-1" });
  const unbound = observation("EV-1", constraint, "pass", "2026-10-22T10:00:00Z", { declarations_digest: null, digest_subject: "none" });
  const nodes = [constraint, unbound];
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const edges = [{ source: "EV-1", target: "CON-0001", relation: "verifies" }];
  assert.equal(preservationDigestForm("CON-0001", nodes, nodeMap, edges), null);
  assert.equal(preservationCredited("CON-0001", nodes, nodeMap, edges, null), false);
  assert.equal(undisposedReason({ behavior: {}, constraint, evidence: [unbound], headDigest: null }), "stale");
});

/**
 * A goal preserving a behavior anchored in `src/limiter.mjs` whose LF source,
 * with the goal's delta anchored beside it, is committed, and whose
 * preservation evidence was recorded against it after that commit.
 */
function preservedOnLf() {
  const root = workspace();
  spawnSync("git", ["-C", root, "config", "core.autocrlf", "false"]);
  const kept = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  writeLimiter(root, [kept], "count > 3");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, [kept]);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter counts requests from the first one in a window.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  writeLimiter(root, [kept, delta.behavior_id], "count > 3");
  verifyDelta(root, delta.behavior_id);
  commitAll(root, "anchor the delta");
  const constraint = preservingConstraint(root, goalId, kept);
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id,
    "--kind", "test", "--verdict", "pass", "--summary", "still holds on the LF source", "--reference", "test/kept"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const source = readFileSync(join(root, "src/limiter.mjs"), "utf8");
  return { root, goalId, kept, constraint, source };
}

/** The graph's newest evidence node on `subjectId`. */
function newestEvidenceOn(root, goalId, subjectId) {
  return JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8")).nodes
    .filter((node) => node.type === "evidence" && node.attributes.subject_id === subjectId).at(-1);
}

/** Overwrites the stored `declarations_digest` of the evidence node `evidenceId`, as a record from before the normalized form existed would read. */
function storeDigest(root, goalId, evidenceId, digest) {
  const graphPath = join(root, `.gdd/goals/${goalId}/graph.json`);
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  graph.nodes.find((node) => node.id === evidenceId).attributes.declarations_digest = digest;
  writeFileSync(graphPath, JSON.stringify(graph, null, 2));
}

const crlfWithBom = (text) => `﻿${text.replace(/\n/g, "\r\n")}`;

// verifies: B-951317f9, B-32f943f0, B-d3f53dd7
test("preservation evidence recorded on an LF file stays current at close after CRLF and a BOM, and goes stale on one changed character", () => {
  const { root, goalId, kept, constraint, source } = preservedOnLf();
  assert.match(newestEvidenceOn(root, goalId, constraint.id).attributes.declarations_digest, /^sha256\+lf:[0-9a-f]{64}$/);

  // One character inside the governed declaration, under CRLF and a BOM: stale.
  writeFileSync(join(root, "src/limiter.mjs"), crlfWithBom(source.replace("count > 3", "count > 4")));
  commitAll(root, "CRLF, a BOM, and a changed boundary");
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[kept, "stale"]]);

  // The same declaration again, still CRLF with a BOM: the LF evidence speaks for it.
  writeFileSync(join(root, "src/limiter.mjs"), crlfWithBom(source));
  commitAll(root, "boundary restored; line endings stay CRLF");
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--statement-read", `${kept}|${READ_JUDGEMENT}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-951317f9, B-32f943f0
test("legacy sha256: preservation evidence is compared with the legacy computation and reads current or stale exactly as before", () => {
  // Untouched code: legacy evidence still closes the goal.
  {
    const { root, goalId, kept: keptId, constraint, source } = preservedOnLf();
    const evidence = newestEvidenceOn(root, goalId, constraint.id);
    const legacy = declarationsDigest(keptId, ["src/limiter.mjs"], () => source);
    assert.match(legacy, /^sha256:[0-9a-f]{64}$/);
    storeDigest(root, goalId, evidence.id, legacy);
    const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
      "--statement-read", `${keptId}|${READ_JUDGEMENT}`]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
  }
  // A line-ending conversion alone: the legacy form sees the bytes, so legacy evidence is stale as it always was.
  {
    const { root, goalId, kept: keptId, constraint, source } = preservedOnLf();
    const evidence = newestEvidenceOn(root, goalId, constraint.id);
    storeDigest(root, goalId, evidence.id, declarationsDigest(keptId, ["src/limiter.mjs"], () => source, "legacy"));
    writeFileSync(join(root, "src/limiter.mjs"), source.replace(/\n/g, "\r\n"));
    commitAll(root, "CRLF only");
    const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs"]);
    assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
    assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[keptId, "stale"]]);
  }
  // A stored digest whose tag no rule recognizes is never credited, rather than guessed at.
  {
    const { root, goalId, kept: keptId, constraint } = preservedOnLf();
    const evidence = newestEvidenceOn(root, goalId, constraint.id);
    storeDigest(root, goalId, evidence.id, evidence.attributes.declarations_digest.replace("sha256+lf:", "sha256+crlf:"));
    const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs"]);
    assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
    assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[keptId, "stale"]]);
  }
});

// verifies: B-951317f9, B-32f943f0
test("preservationDigestForm reads the form of the newest current evidence, legacy when it has none, and null for an unknown tag", () => {
  const constraint = constraintNode("CON-0002", { statement: "kept" });
  const edgeFor = (node) => ({ source: node.id, target: constraint.id, relation: "verifies" });
  const formOf = (evidence) => {
    const nodes = [constraint, ...evidence];
    return preservationDigestForm(constraint.id, nodes, new Map(nodes.map((node) => [node.id, node])), evidence.map(edgeFor));
  };
  const hex = "a".repeat(64);
  const at = (id, time, digest) => observation(id, constraint, "pass", time, digest === undefined ? {} : { declarations_digest: digest });
  assert.equal(formOf([]), "legacy");
  assert.equal(formOf([at("EVD-0001", "2026-10-22T09:00:00Z")]), "legacy");
  assert.equal(formOf([at("EVD-0001", "2026-10-22T09:00:00Z", `sha256:${hex}`)]), "legacy");
  assert.equal(formOf([at("EVD-0001", "2026-10-22T09:00:00Z", `sha256+lf:${hex}`)]), "normalized");
  // The newest current one decides.
  assert.equal(formOf([at("EVD-0001", "2026-10-22T09:00:00Z", `sha256+lf:${hex}`), at("EVD-0002", "2026-10-22T10:00:00Z", `sha256:${hex}`)]), "legacy");
  for (const digest of [`sha256+crlf:${hex}`, "sha256:short", `SHA256:${hex}`, null, 7]) {
    assert.equal(formOf([at("EVD-0001", "2026-10-22T09:00:00Z", digest)]), null, `digest ${JSON.stringify(digest)}`);
  }
});

// verifies: B-32f943f0
test("a pass followed by a later fail on the preservation constraint does not close the goal", () => {
  const { root, goalId, kept } = preservedThenChanged();
  const constraint = preservingConstraint(root, goalId, kept);
  for (const [verdict, summary] of [["pass", "held at the new boundary"], ["fail", "the fourth request got through"]]) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
      "--verdict", verdict, "--summary", summary, "--reference", "test/kept"]);
  }
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs"]);
  // The completion audit already reads the newest observation, so it refuses before the overlap check.
  assert.equal(refused.code, "completion_not_satisfied", JSON.stringify(refused));
  const failing = refused.details.failing.find((check) => check.id === "constraint_evidence");
  assert.ok(failing.errors.some((error) => error.startsWith(constraint.id)), JSON.stringify(failing));
});

/** This process's environment without its own `node --test` context, for a command that proves or runs a configured `node --test`. */
function outsideTestEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  return env;
}

/** Runs `gdd test run --goal` without inheriting this file's own `node --test` context. */
function controllerRun(root, goalId, ...extra) {
  const ran = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-22T12:00:00Z",
    "test", "run", "--goal", goalId, ...extra], { encoding: "utf8", env: outsideTestEnv() });
  return JSON.parse(ran.stdout);
}

/** A goal that changed `src/audit-log.ts` and waives `waived`, which a tracked test verifies, with tests configured and committed. */
function waivingTestedBehavior() {
  const root = workspace();
  const waived = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, []);
  trackTestVerifying(root, waived);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const configured = gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The audit log writes one line for every rejected request.", "--applies-to", "src/audit-log.ts"]);
  commitAll(root, "tests");
  return { root, goalId, waived, delta: delta.behavior_id };
}

const WAIVER_REASON = "the client IP field was never touched by this goal";

// verifies: B-32f943f0, B-d3f53dd7, B-0f43e7e5
test("a waiver of a behavior a tracked test verifies is refused waiver_unverified until a controller run at HEAD passes it", () => {
  const { root, goalId, waived } = waivingTestedBehavior();
  const close = () => gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts", "--unaffected", `${waived}|${WAIVER_REASON}`]);

  const refused = close();
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[waived, "waiver_unverified"]]);
  assert.match(refused.message, new RegExp(`A tracked test verifies ${waived}, so a waiver is credited only once gdd test run --goal ${goalId}`));
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.deepEqual(record.undisposed, { [waived]: "waiver_unverified" });
  assert.deepEqual(record.unverified_waivers, [waived]);

  // The close wrapper resolved the goal's root defect; the run must be taken on a clean checkout.
  commitAll(root, "root resolved");
  const first = controllerRun(root, goalId);
  assert.equal(first.passed, true, JSON.stringify(first));
  // A run at an earlier commit does not speak for HEAD.
  writeFileSync(join(root, "notes.md"), "moved on\n");
  commitAll(root, "a later commit");
  const stale = close();
  assert.deepEqual(stale.details?.unaddressed?.map((row) => [row.behavior_id, row.reason]), [[waived, "waiver_unverified"]], JSON.stringify(stale));

  assert.equal(controllerRun(root, goalId).passed, true);
  const closed = close();
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.unverified_waivers, undefined);
  assert.deepEqual(closed.event.payload.unaffected, [{ behavior_id: waived, why: WAIVER_REASON }]);
  const permitted = JSON.parse(readFileSync(join(root, closed.attempt_record), "utf8"));
  assert.deepEqual(permitted.unverified_waivers, []);
});

// verifies: B-32f943f0, B-d3f53dd7
test("whether a waiver needs a controller run reads the test files HEAD holds, not uncommitted edits to them", () => {
  const { root, goalId, waived } = waivingTestedBehavior();
  // The fixture's own pre-close commit would commit the very edit under test.
  const close = () => gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts", "--unaffected", `${waived}|${WAIVER_REASON}`], { commitPaths: false });
  const unanchored = `import test from "node:test";\n\ntest("the audit log records the client IP", () => {});\n`;
  // HEAD's test verifies the behavior; an uncommitted edit dropping the anchor does not excuse the waiver.
  writeFileSync(join(root, "audit-log.test.mjs"), unanchored);
  const refused = close();
  assert.deepEqual(refused.details?.unaddressed?.map((row) => [row.behavior_id, row.reason]), [[waived, "waiver_unverified"]], JSON.stringify(refused));

  // Committed without the anchor, HEAD's tests verify nothing; an uncommitted edit adding it back does not count.
  commitAll(root, "drop the anchor");
  trackTestVerifying(root, waived);
  const closed = close();
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.unverified_waivers, [waived]);
});

/**
 * `src/limiter.mjs` at declaration grain: `inWindow` anchors `onHelper`, and
 * `limit`, which calls it, anchors `onCaller`. Changing `inWindow` reaches
 * `limit` -- so both behaviors are candidates -- while only `onHelper` anchors
 * a declaration the change rewrote.
 */
function limiterPair(root, onHelper, onCaller, body) {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/limiter.mjs"),
    `// governs: ${onHelper}\nexport function inWindow(count) {\n  return ${body};\n}\n\n`
    + `// governs: ${onCaller}\nexport function limit(count) {\n  return inWindow(count);\n}\n`);
}

/** A goal that rewrote `inWindow` alone, with a tracked test verifying each behavior. */
function waivingReachedAndChanged() {
  const root = workspace();
  const onHelper = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  const onCaller = capture(root, "The limiter answers every request with a verdict.", "src/limiter.mjs");
  limiterPair(root, onHelper, onCaller, "count > 3");
  writeFileSync(join(root, "limiter.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${onHelper}\ntest("the window rejects the fourth", () => {});\n\n`
    + `// verifies: ${onCaller}\ntest("every request gets a verdict", () => {});\n`);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const configured = gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, []);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter counts requests from the first one in a window.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  limiterPair(root, `${onHelper}, ${delta.behavior_id}`, onCaller, "count >= 4");
  verifyDelta(root, delta.behavior_id);
  commitAll(root, "rewrite inWindow alone");
  return { root, goalId, onHelper, onCaller };
}

const REACHED_REASON = "the verdict path was never touched by this goal";

// verifies: B-32f943f0, B-d3f53dd7
test("a waiver is refused waiver_unverified only for the behavior anchoring a declaration the change rewrote, and the reached one is credited on its reason", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  const close = (reads = []) => gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--unaffected", `${onCaller}|${REACHED_REASON}`, ...reads.flatMap((read) => ["--statement-read", read])]);

  const refused = close();
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  // `onCaller` is a candidate -- the change reached it -- and is not refused.
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[onHelper, "waiver_unverified"]]);
  const [row] = refused.details.unaddressed;
  assert.deepEqual(row.changed_anchors, ["src/limiter.mjs:function inWindow"]);

  // The attempt records which waiver its reason alone credited.
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.deepEqual(record.reached_only_credit, [onCaller]);
  assert.deepEqual(record.unverified_waivers, [onHelper, onCaller].sort());

  commitAll(root, "root resolved");
  assert.equal(controllerRun(root, goalId).passed, true);
  const unread = close();
  assert.equal(unread.code, "statement_unread", JSON.stringify(unread));
  assert.equal(close([`${onHelper}|${READ_JUDGEMENT}`]).ok, true);
});

const READ_JUDGEMENT = "inWindow still rejects the fourth request, as the sentence says";

// verifies: B-32f943f0, B-d3f53dd7
test("a behavior whose anchored declarations are byte-identical is recorded unaffected by the controller and is not asked about", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  // No waiver for `onCaller`: `limit` is untouched, and its anchor is the whole answer.
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => row.behavior_id), [onHelper]);
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.deepEqual(record.controller_unaffected, [onCaller]);
  assert.equal(record.reached_only_credit.includes(onCaller), false);

  commitAll(root, "root resolved");
  assert.equal(controllerRun(root, goalId).passed, true);
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--statement-read", `${onHelper}|${READ_JUDGEMENT}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.controller_unaffected, [onCaller]);
  assert.equal((closed.event.payload.unaffected || []).some((entry) => entry.behavior_id === onCaller), false);
});

// verifies: B-32f943f0, B-d3f53dd7
test("a behavior applying to a changed file but anchored at no declaration is still asked about, never answered by the controller", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  const unanchored = capture(root, "The limiter logs every rejected request.", "src/limiter.mjs");
  commitAll(root, "unanchored behavior recorded");
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => row.behavior_id).sort(), [onHelper, unanchored].sort());
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  // `onCaller` is anchored at an untouched declaration and answered by the controller; the unanchored one is not.
  assert.deepEqual(record.controller_unaffected, [onCaller]);
});

// verifies: B-32f943f0, B-d3f53dd7
test("a behavior anchored unchanged in one changed file but unanchored in another changed file it applies to is still asked about", () => {
  const root = workspace();
  const spread = capture(root, "The limiter answers every request with a verdict.", "src/limiter.mjs");
  const moved = gdd(root, ["behavior", "amend", "--behavior", spread, "--applies-to", "src/limiter.mjs", "--applies-to", "src/other.mjs"]);
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const onHelper = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  mkdirSync(join(root, "src"), { recursive: true });
  const write = (body) => {
    writeFileSync(join(root, "src/limiter.mjs"),
      `// governs: ${spread}\nexport function limit(count) {\n  return count;\n}\n\n// governs: ${onHelper}\nexport function inWindow(count) {\n  return ${body};\n}\n`);
    writeFileSync(join(root, "src/other.mjs"), `// governs: none\nexport const other = ${body === "count > 3" ? 1 : 2};\n`);
  };
  write("count > 3");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, []);
  write("count >= 4");
  commitAll(root, "rewrite inWindow and other");
  commitAll(root, "root resolved");
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs", "--changed", "src/other.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`]);
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => row.behavior_id), [spread]);
  assert.deepEqual(record.controller_unaffected || [], [], JSON.stringify(refused));
});

// verifies: B-d3f53dd7, B-862f9417
test("a goal that changed a governed declaration is refused statement_unread, naming the statement beside the declaration, until it passes a written judgement", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  commitAll(root, "root resolved");
  assert.equal(controllerRun(root, goalId).passed, true);
  const close = (...reads) => gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--unaffected", `${onCaller}|${REACHED_REASON}`, ...reads.flatMap((read) => ["--statement-read", read])]);

  // Only the behavior anchoring the rewritten declaration is owed a reading; the reached one is not.
  const refused = close();
  assert.equal(refused.code, "statement_unread", JSON.stringify(refused));
  assert.deepEqual(refused.details.unread, [{
    behavior_id: onHelper, statement: "The limiter rejects the fourth request in a window.", declarations: ["src/limiter.mjs:function inWindow"],
  }]);
  assert.match(refused.message, new RegExp(`governed by ${onHelper}.*--statement-read`));
  const attempt = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.equal(attempt.code, "statement_unread");
  assert.deepEqual(attempt.statement_reads, []);

  // A judgement too short to say anything is refused at the flag, with its length.
  const short = close(`${onHelper}|still true`);
  assert.equal(short.code, "statement_read_unjustified", JSON.stringify(short));
  assert.equal(close(onHelper).code, "statement_read_unjustified");

  const closed = close(`${onHelper}|${READ_JUDGEMENT}`);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const expected = [{
    behavior_id: onHelper, statement: "The limiter rejects the fourth request in a window.",
    declarations: ["src/limiter.mjs:function inWindow"], judgement: READ_JUDGEMENT,
  }];
  assert.deepEqual(closed.event.payload.statement_reads, expected);
  const onRecord = expected.map(({ statement, ...rest }) => rest);
  assert.deepEqual(JSON.parse(readFileSync(join(root, closed.attempt_record), "utf8")).statement_reads, onRecord);
});

// verifies: B-d3f53dd7, B-862f9417
test("a behavior the closing goal amended is owed no statement reading, because the goal just wrote its sentence", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  const amended = gdd(root, ["behavior", "amend", "--goal", goalId, "--behavior", onHelper,
    "--statement", "The limiter rejects the fifth request in a window."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  commitAll(root, "amend the rewritten declaration's behavior");
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onCaller}|${REACHED_REASON}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.statement_reads, undefined);
});

// verifies: B-32f943f0, B-e9e32c71
test("a waiver for a behavior the change only reached closes with no controller test run, and the event says the reason credited it", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  // The goal answers the one behavior anchored at the rewritten declaration by
  // amending it, leaving only the reached behavior to waive.
  const amended = gdd(root, ["behavior", "amend", "--goal", goalId, "--behavior", onHelper,
    "--statement", "The limiter rejects the fifth request in a window."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  commitAll(root, "amend the rewritten declaration's behavior");
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onCaller}|${REACHED_REASON}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.reached_only_credit, [onCaller]);
  const record = JSON.parse(readFileSync(join(root, closed.attempt_record), "utf8"));
  assert.deepEqual(record.reached_only_credit, [onCaller]);

  // The brief tells the certifier which of the two routes credited the waiver.
  const brief = spawnSync(process.execPath, [controller, "--workspace", root, "certify", "brief", "--goal", goalId], { encoding: "utf8" }).stdout;
  const section = brief.split("Waivers nothing tested:\n")[1].split("\n\n")[0];
  assert.match(section, new RegExp(`\\(${onCaller}\\) \\(reached-only: the change rewrote no declaration this behavior anchors`), section);
});

// verifies: B-32f943f0, B-d3f53dd7
test("a changed test case names its behavior as a changed anchor, so that waiver still needs a run even where no governing declaration changed", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  // The goal also rewrote the test case verifying the reached behavior. A
  // changed test naming a behavior is evidence about it, so the behavior now
  // anchors a declaration the change rewrote and its waiver needs a run.
  writeFileSync(join(root, "limiter.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${onHelper}\ntest("the window rejects the fourth", () => {});\n\n`
    + `// verifies: ${onCaller}\ntest("every request gets a verdict", () => { const answered = true; });\n`);
  commitAll(root, "rewrite the reached behavior's test case");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs", "--changed", "limiter.test.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--unaffected", `${onCaller}|${REACHED_REASON}`]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]).sort(),
    [[onCaller, "waiver_unverified"], [onHelper, "waiver_unverified"]].sort());
  const reached = refused.details.unaddressed.find((row) => row.behavior_id === onCaller);
  assert.ok(reached.changed_anchors.some((anchor) => anchor.startsWith("limiter.test.mjs:")),
    JSON.stringify(reached.changed_anchors));
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.deepEqual(record.reached_only_credit, []);
});

const UNANCHORED_REASON = "the configuration reader was never touched by this goal";

// verifies: B-32f943f0, B-d3f53dd7
test("a behavior anchored at no declaration in the changed file still needs a run, because the file answers nothing about it", () => {
  const root = workspace();
  const onHelper = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  const onCaller = capture(root, "The limiter answers every request with a verdict.", "src/limiter.mjs");
  // Filed against the same file, but no declaration in it names this behavior
  // in `governs` or `verifies`, so the file holds no answer about it either
  // way. Narrowing keeps it unconditionally for that reason, and its waiver
  // must not be credited for free on the strength of the same silence.
  const unanchored = capture(root, "The limiter reads its window length from configuration.", "src/limiter.mjs");
  limiterPair(root, onHelper, onCaller, "count > 3");
  writeFileSync(join(root, "limiter.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${unanchored}\ntest("the window length comes from configuration", () => {});\n`);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const configured = gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, []);
  limiterPair(root, onHelper, onCaller, "count >= 4");
  commitAll(root, "rewrite inWindow alone");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--unaffected", `${onCaller}|${REACHED_REASON}`,
    "--unaffected", `${unanchored}|${UNANCHORED_REASON}`]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]),
    [[unanchored, "waiver_unverified"]]);
  assert.deepEqual(refused.details.unaddressed[0].changed_anchors, ["src/limiter.mjs"]);
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.equal(record.reached_only_credit.includes(unanchored), false);
});


const ELSEWHERE_REASON = "the stable rule's own declaration was never touched by this goal";

// verifies: B-32f943f0, B-d3f53dd7
test("a behavior anchored only in another file of its applies_to, which did not change, has its waiver credited on its reason", () => {
  const root = workspace();
  const onHelper = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  const onCaller = capture(root, "The limiter answers every request with a verdict.", "src/limiter.mjs");
  // Filed against two files and anchored in only one of them. The goal
  // rewrites the other file, so it rewrote no declaration this behavior
  // anchors -- the written waiver stands on its reason, with no run.
  const elsewhere = gdd(root, ["behavior", "capture", "--statement", "The limiter keeps the stable rule unchanged.",
    "--applies-to", "src/limiter.mjs", "--applies-to", "src/stable.mjs"]);
  assert.equal(elsewhere.ok, true, JSON.stringify(elsewhere));
  const stable = elsewhere.behavior_id;
  limiterPair(root, onHelper, onCaller, "count > 3");
  writeFileSync(join(root, "src/stable.mjs"), `// governs: ${stable}\nexport function stableRule(count) {\n  return count;\n}\n`);
  writeFileSync(join(root, "limiter.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${stable}\ntest("the stable rule holds", () => {});\n`);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const configured = gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, []);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter counts requests from the first one in a window.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  limiterPair(root, `${onHelper}, ${delta.behavior_id}`, onCaller, "count >= 4");
  verifyDelta(root, delta.behavior_id);
  commitAll(root, "rewrite inWindow alone");

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--unaffected", `${onCaller}|${REACHED_REASON}`,
    "--unaffected", `${stable}|${ELSEWHERE_REASON}`, "--statement-read", `${onHelper}|${READ_JUDGEMENT}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.reached_only_credit, [stable]);
});

// verifies: B-32f943f0, B-d3f53dd7
test("a verifies anchor in another file does not excuse the run for a behavior no declaration governs", () => {
  const root = workspace();
  const onHelper = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  const onCaller = capture(root, "The limiter answers every request with a verdict.", "src/limiter.mjs");
  // Filed against the changed file and the test file, verified in the test
  // file and governed by no declaration anywhere. A test that checks the rule
  // says nothing about whether the change left the governing code alone, so
  // the waiver is not credited for free.
  const verifiedOnly = gdd(root, ["behavior", "capture", "--statement", "The limiter keeps the stable rule unchanged.",
    "--applies-to", "src/limiter.mjs", "--applies-to", "limiter.test.mjs"]);
  assert.equal(verifiedOnly.ok, true, JSON.stringify(verifiedOnly));
  const stable = verifiedOnly.behavior_id;
  limiterPair(root, onHelper, onCaller, "count > 3");
  writeFileSync(join(root, "limiter.test.mjs"),
    `import test from "node:test";\n\n// verifies: ${stable}\ntest("the stable rule holds", () => {});\n`);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const configured = gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, []);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The limiter counts requests from the first one in a window.", "--applies-to", "src/limiter.mjs"]);
  assert.equal(delta.ok, true, JSON.stringify(delta));
  limiterPair(root, `${onHelper}, ${delta.behavior_id}`, onCaller, "count >= 4");
  verifyDelta(root, delta.behavior_id);
  commitAll(root, "rewrite inWindow alone");

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--unaffected", `${onCaller}|${REACHED_REASON}`,
    "--unaffected", `${stable}|${ELSEWHERE_REASON}`]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason]),
    [[stable, "waiver_unverified"]]);
  assert.deepEqual(refused.details.unaddressed[0].changed_anchors, ["src/limiter.mjs"]);
});

// verifies: B-32f943f0
test("an outcome waiver does not answer a behavior whose own waiver is unverified", () => {
  const { root, goalId, waived, delta } = waivingTestedBehavior();
  assert.equal(gdd(root, ["area", "propose", "--name", "Audit", "--slug", "audit"]).ok, true);
  assert.equal(gdd(root, ["area", "confirm", "--area", "audit", "--approved-by", "Ada"]).ok, true);
  const outcome = gdd(root, ["outcome", "propose", "--statement", "Rejected requests can be traced to a client.", "--area", "audit"]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(gdd(root, ["outcome", "confirm", "--outcome", outcome.outcome_id, "--approved-by", "Ada"]).ok, true);
  for (const id of [waived, delta]) {
    const linked = gdd(root, ["behavior", "amend", "--behavior", id, "--supports", outcome.outcome_id]);
    assert.equal(linked.ok, true, JSON.stringify(linked));
  }
  commitAll(root, "link the outcome");
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", `${waived}|${WAIVER_REASON}`, "--unaffected-outcome", `${outcome.outcome_id}|tracing was never touched by this goal`]);
  assert.deepEqual(refused.details?.unaddressed?.map((row) => [row.behavior_id, row.reason]), [[waived, "waiver_unverified"]], JSON.stringify(refused));
});

// verifies: B-e9e32c71, B-16404322, B-0f43e7e5
test("a waiver of a behavior no test verifies is credited and marked unverified on the record, the event and the brief", () => {
  const root = workspace();
  const waived = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const outside = capture(root, "The billing export runs nightly.", "src/billing.ts");
  const goalId = goalPreserving(root, []);
  gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The audit log writes one line for every rejected request.", "--applies-to", "src/audit-log.ts"]);

  const brief = () => spawnSync(process.execPath, [controller, "--workspace", root, "certify", "brief", "--goal", goalId], { encoding: "utf8" }).stdout;
  assert.match(brief(), /Waivers nothing tested:\n\(no close attempt has weighed this goal's waivers yet\)\n/);

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", `${waived}|${WAIVER_REASON}`, "--unaffected", `${outside}|billing is outside everything this goal changed`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.unverified_waivers, [waived, outside].sort());
  const record = JSON.parse(readFileSync(join(root, closed.attempt_record), "utf8"));
  assert.deepEqual(record.unverified_waivers, [waived, outside].sort());

  const section = brief().split("Waivers nothing tested:\n")[1].split("\n\n")[0];
  assert.match(section, new RegExp(`^History\\. Recorded by close attempt ${record.attempt_id} at commit `));
  for (const id of [waived, outside]) assert.ok(section.includes(id), section);
});

/**
 * A goal preserving `verified`, which a tracked test verifies, beside an
 * unpreserved `unrelated` behavior on the same path, with tests configured,
 * the goal's delta captured, its root defect resolved, and everything committed.
 * `opaqueRunner` configures a command whose startup selection cannot prove, so
 * only a coarse run applies.
 */
function preservingTestedBehavior({ opaqueRunner = false } = {}) {
  const root = workspace();
  const verified = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const unrelated = capture(root, "The audit log rotates daily.", "src/audit-log.ts");
  writeFileSync(join(root, "notes.md"), "baseline\n");
  trackAuditLog(root, [verified]);
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, [verified]);
  trackTestVerifying(root, verified);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  // Committed inside the goal's range, so close classifies it like any other changed file.
  if (opaqueRunner) writeFileSync(join(root, "runner.cjs"), "// governs: none\nprocess.exit(0);\n");
  const [command, results] = opaqueRunner ? ["node runner.cjs {files}", "exit"] : [`node --test --test-reporter=${reporter} {files}`, "node"];
  const configured = gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", command, "--results", results]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  captureAuditLogDelta(root, goalId, [verified]);
  // Certified after the product and tests are committed, so the certified
  // head moves only by controller state (certification_head_advanced).
  commitAll(root, "tests");
  resolveRoot(root, goalId, "2026-10-22T12:00:00Z");
  commitAll(root, "certified");
  return { root, goalId, verified, unrelated };
}

/** `git status --porcelain` paths outside goal state the controller rewrites on every command. */
function newUntracked(root) {
  return spawnSync("git", ["-C", root, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }).stdout
    .split("\n").filter((line) => line.startsWith("?? ")).map((line) => line.slice(3));
}

// verifies: B-b7618055, B-e9e32c71
test("a second close right after a refusal is not refused targeted_run_stale for the attempt record, and a product edit still is", () => {
  const { root, goalId, unrelated } = preservingTestedBehavior();
  assert.equal(controllerRun(root, goalId).passed, true);
  // Called directly: the fixture wrapper would drop the goal's targeted-run requirement.
  const close = () => {
    const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-22T12:00:00Z",
      "goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts"], { encoding: "utf8", env: outsideTestEnv() });
    return JSON.parse(result.stdout);
  };

  assert.deepEqual(newUntracked(root), []);
  const first = close();
  assert.equal(first.code, "behavior_overlap_unaddressed", JSON.stringify(first));
  assert.deepEqual(first.details.unaddressed.map((row) => [row.behavior_id, row.reason]), [[unrelated, "absent"]]);
  const left = newUntracked(root);
  assert.equal(left.length, 1, JSON.stringify(left));
  assert.match(left[0], /^\.gdd\/close-attempts\/[^/]+\.json$/);
  assert.equal(left[0], first.details.attempt_record);

  const second = close();
  assert.notEqual(second.code, "targeted_run_stale", JSON.stringify(second));
  assert.equal(second.code, "behavior_overlap_unaddressed", JSON.stringify(second));

  writeFileSync(join(root, "notes.md"), "edited after the run\n");
  const third = close();
  assert.equal(third.code, "targeted_run_stale", JSON.stringify(third));
});

// verifies: B-d3f53dd7, B-64c869dd
test("a close with no test-run evidence is refused self_graded, and a passing coarse run clears it", () => {
  const { root, goalId, verified } = preservingTestedBehavior({ opaqueRunner: true });
  const reasons = (result) => result.details?.unaddressed?.map((row) => [row.behavior_id, row.reason]) ?? [];
  const close = () => gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts"]);

  const refused = close();
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(reasons(refused).filter(([id]) => id === verified), [[verified, "self_graded"]]);

  // The refused close's own writes are controller state; the run must see a clean checkout.
  commitAll(root, "after the refusal");
  const ran = controllerRun(root, goalId, "--mode", "coarse");
  assert.equal(ran.passed, true, JSON.stringify(ran));
  const graph = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8"));
  const run = graph.nodes.filter((node) => node.type === "evidence" && node.attributes?.kind === "test_run").at(-1);
  assert.equal(run.attributes.mode, "coarse");
  assert.equal(run.attributes.dirty, false);
  assert.ok(run.attributes.passed_behaviors.includes(verified), JSON.stringify(run.attributes));

  const after = close();
  assert.deepEqual(reasons(after).filter(([id]) => id === verified), [], JSON.stringify(after));
});

// verifies: B-e9e32c71
test("an attempt that ends before the overlap check records unverified_waivers as null", () => {
  const root = workspace();
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests"]);
  const refused = gdd(root, ["goal", "close", "--goal", started.goal_id, "--changed", "src/audit-log.ts"]);
  assert.equal(refused.code, "completion_not_satisfied", JSON.stringify(refused));
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.equal(record.unverified_waivers, null);
});

// verifies: B-a744a67d, B-862f9417
test("changing a declaration's anchor from governs none to a behavior keeps a certification and makes close ask the statement-read question for it", () => {
  const root = workspace();
  const helper = capture(root, "The limiter rejects the fourth request in a window.", "src/limiter.mjs");
  mkdirSync(join(root, "src"), { recursive: true });
  const limiter = (anchor, body) => writeFileSync(join(root, "src/limiter.mjs"), `// governs: ${anchor}\nexport function inWindow(count) {\n  return ${body};\n}\n`);
  limiter("none", "count > 3");
  commitAll(root, "baseline");
  const goalId = goalPreserving(root, []);
  // The goal rewrites a declaration no behavior governs yet, and is certified at that head.
  limiter("none", "count >= 4");
  commitAll(root, "rewrite inWindow");
  const certified = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
  const standing = () => certificationKeeping(root, JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/graph.json`), "utf8")), [], goalId);
  assert.equal(standing().standing, "holds");

  // A later commit changes only the anchor line.
  limiter(helper, "count >= 4");
  commitAll(root, "anchor inWindow");
  assert.equal(standing().standing, "holds", JSON.stringify(standing()));

  const close = (...reads) => gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${helper}|${WAIVER_REASON}`, ...reads.flatMap((read) => ["--statement-read", read])]);
  const refused = close();
  assert.equal(refused.code, "statement_unread", JSON.stringify(refused));
  assert.deepEqual(refused.details.unread.map((row) => row.behavior_id), [helper]);
});

// verifies: B-79f99dc2
test("gdd next names each statement reading goal close will owe before the close is tried, and the close given them up front passes first time", () => {
  const { root, goalId, onHelper, onCaller } = waivingReachedAndChanged();
  resolveRoot(root, goalId, "2026-10-22T12:00:00Z");
  commitAll(root, "root resolved and certified");
  assert.equal(controllerRun(root, goalId).passed, true);

  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.action, "close_goal", JSON.stringify(next));
  // Only the behavior anchoring the rewritten declaration is owed; the reached one, and the goal's own capture, are not.
  assert.deepEqual(next.statement_reads_owed, [{
    behavior_id: onHelper, statement: "The limiter rejects the fourth request in a window.", declarations: ["src/limiter.mjs:function inWindow"],
  }], JSON.stringify(next));
  assert.match(next.reason, new RegExp(`--statement-read '${onHelper}\\|<judgement>'`));

  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/limiter.mjs",
    "--unaffected", `${onHelper}|${WAIVER_REASON}`, "--unaffected", `${onCaller}|${REACHED_REASON}`,
    "--statement-read", `${onHelper}|${READ_JUDGEMENT}`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-79f99dc2
test("the goal-close skill, the instructions, behavior policy and rules, and goal close help name statement_unread and --statement-read before any close is refused", () => {
  const processRoot = fileURLToPath(new URL("..", import.meta.url));
  // The rule sheet sits at its size ceiling: it names the refusal where close runs it, and the essay beside it says the rest.
  assert.match(readFileSync(join(processRoot, "controller/behavior-rules.md"), "utf8"), /overlap → `statement_unread` → delta/);
  for (const file of ["controller/close-procedure.md", "controller/behavior-capture-guide.md", "controller/behavior-policy.md"]) {
    const text = readFileSync(join(processRoot, file), "utf8");
    assert.match(text, /statement_unread/, file);
    assert.match(text, /--statement-read '<behavior-ref>\|<judgement>'/, file);
    assert.match(text, /captured, amended or retires/, file);
    assert.match(text, /`work done` also takes `--statement-read`/, file);
  }
  const help = spawnSync(process.execPath, [controller, "goal", "close", "--help"], { encoding: "utf8" });
  const collapsed = help.stdout.replace(/\s+/g, " ");
  assert.match(collapsed, /goal close --statement-read 'B\|judgement'/);
  assert.match(collapsed, /statement_unread/);
  assert.match(collapsed, /statement_reads_owed/);
  assert.match(collapsed, /captured, amended or retires/);
  assert.match(collapsed, /work done also takes --statement-read/);
});

function rawGdd(root, args, { now = "2026-10-22T12:00:00Z", env = outsideTestEnv() } = {}) {
  const argv = ["--workspace", root, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", env });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function gitHead(root) {
  return spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
}

function writeReceiptFile(root, content) {
  writeFileSync(join(root, ".gdd/.certify-receipts.json"), content);
}

function receiptEntry(goalId, headCommit, overrides = {}) {
  return {
    goal_id: goalId,
    work_id: null,
    brief_fingerprint: `sha256:${"a".repeat(64)}`,
    transcript_fingerprint: `sha256:${"b".repeat(64)}`,
    nonce: "nonce-1",
    issued_at: "2026-10-22T12:00:00Z",
    created_at: "2026-10-22T12:00:00Z",
    expires_at: "2026-10-23T12:00:00Z",
    consumed_by_operation_id: null,
    head_commit: headCommit,
    verdict: "PASS",
    ...overrides,
  };
}

function certReceiptFixture({ withManualCert = true } = {}) {
  const root = workspace();
  const captured = rawGdd(root, ["behavior", "capture", "--statement", "Close refuses stale or unconsumed receipts.",
    "--applies-to", "src/gate.mjs", "--defect", "stale receipt lets goal close pass"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const defectId = captured.behavior_id;
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/gate.mjs"), `// governs: ${defectId}\nexport function gate() {\n  return 1;\n}\n\n// governs: none\nexport function helper() {\n  return 0;\n}\n`);
  writeFileSync(join(root, "gate.test.mjs"), `import test from "node:test";\n\n// verifies: ${defectId}\ntest("gate passes", () => {});\n`);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  const configured = rawGdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]);
  assert.equal(configured.ok, true, JSON.stringify(configured));
  commitAll(root, "baseline");
  const oldSha = gitHead(root);

  const started = rawGdd(root, ["goal", "start", "--title", "Verify live certify receipt on close",
    "--outcome", "Close and close-check verify the live certify receipt against HEAD",
    "--success", "Both gates reject stale or unconsumed receipts cleanly",
    "--from-defect", defectId, "--input-form", "none|fixture goal isolating close-gate receipt checks"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  spawnSync("git", ["-C", root, "checkout", "-q", "-b", started.branch]);

  writeFileSync(join(root, "src/gate.mjs"), `// governs: ${defectId}\nexport function gate() {\n  return 2;\n}\n\n// governs: none\nexport function helper() {\n  return 0;\n}\n`);
  const amended = rawGdd(root, ["behavior", "amend", "--behavior", defectId, "--goal", goalId, "--resolves-defect",
    "--statement", "Close and close-check refuse stale or unconsumed live certify receipts."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  commitAll(root, "code change after old commit");

  const sc = rawGdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "verified gate", "--reference", "gate.test.mjs"]);
  assert.equal(sc.ok, true, JSON.stringify(sc));
  const regInit = rawGdd(root, ["test", "registry", "init", "--goal", goalId, "--test", "gate.test.mjs::gate passes"]);
  assert.equal(regInit.ok, true, JSON.stringify(regInit));
  const tested = controllerRun(root, goalId);
  assert.equal(tested.ok, true, JSON.stringify(tested));
  if (withManualCert) {
    const cert = rawGdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
      "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis",
      "--basis", "verified", "--summary", "manual pass at current head"]);
    assert.equal(cert.ok, true, JSON.stringify(cert));
  }
  commitAll(root, "committed evidence and tests");
  const headSha = gitHead(root);
  return { root, goalId, defectId, oldSha, headSha };
}

function patchCertEvidence(root, goalId, patch) {
  const graphPath = join(root, `.gdd/goals/${goalId}/graph.json`);
  const graph = JSON.parse(readFileSync(graphPath, "utf8"));
  const evd = graph.nodes.findLast((n) => n.type === "evidence" && n.attributes?.kind === "certification");
  assert.ok(evd, "expected certification evidence node");
  Object.assign(evd.attributes, patch);
  writeFileSync(graphPath, `${JSON.stringify(graph, null, 2)}\n`);
  commitAll(root, "patch cached cert evidence");
  return gitHead(root);
}

// verifies: B-b955bf66
test("goal close and close-check refuse an unconsumed live PASS or FAIL receipt over older certification evidence and name it", () => {
  for (const verdict of ["PASS", "FAIL"]) {
    const { root, goalId, headSha } = certReceiptFixture();
    const key = `${goalId}:${goalId}`;
    const fp = `sha256:${verdict === "PASS" ? "b".repeat(64) : "c".repeat(64)}`;
    writeReceiptFile(root, `${JSON.stringify({
      [key]: receiptEntry(goalId, headSha, { verdict, transcript_fingerprint: fp, created_at: "2026-10-22T12:05:00Z" }),
    }, null, 2)}\n`);

    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"], { now: "2026-10-22T12:10:00Z" });
    assert.equal(check.ok, false, JSON.stringify(check));
    assert.equal(check.code, "review_stale", JSON.stringify(check));
    assert.match(check.message, new RegExp(key));
    assert.match(check.message, new RegExp(fp));

    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"], { now: "2026-10-22T12:10:00Z" });
    assert.equal(closed.ok, false, JSON.stringify(closed));
    assert.equal(closed.code, "review_stale", JSON.stringify(closed));
    assert.match(closed.message, new RegExp(key));
    assert.match(closed.message, new RegExp(fp));
  }

  // Consumed receipt matching latestPass transcript_fingerprint whose verdict contradicts PASS refuses review_stale.
  {
    const { root, goalId, headSha } = certReceiptFixture();
    const fp = `sha256:${"f".repeat(64)}`;
    patchCertEvidence(root, goalId, {
      transcript_fingerprint: fp,
      manual_head_commit: headSha,
      head_commit: headSha,
      round_head_commit: headSha,
    });
    const key = `${goalId}:${goalId}`;
    writeReceiptFile(root, `${JSON.stringify({
      [key]: receiptEntry(goalId, headSha, {
        verdict: "FAIL",
        transcript_fingerprint: fp,
        consumed_by_operation_id: "op-consumed-fail",
      }),
    }, null, 2)}\n`);

    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"]);
    assert.equal(check.ok, false, JSON.stringify(check));
    assert.equal(check.code, "review_stale", JSON.stringify(check));
    assert.match(check.message, new RegExp(key));

    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"]);
    assert.equal(closed.ok, false, JSON.stringify(closed));
    assert.equal(closed.code, "review_stale", JSON.stringify(closed));
    assert.match(closed.message, new RegExp(key));
  }
});

// verifies: B-b955bf66
test("goal close and close-check refuse a stale-head receipt even when cached evidence attributes claim current HEAD", () => {
  // Case A: Consumed matching-fingerprint receipt whose head_commit is oldSha while cached EVD claims current HEAD.
  {
    const { root, goalId, oldSha } = certReceiptFixture();
    const fp = `sha256:${"d".repeat(64)}`;
    const claimedHead = patchCertEvidence(root, goalId, {
      transcript_fingerprint: fp,
      manual_head_commit: gitHead(root),
      head_commit: gitHead(root),
      round_head_commit: gitHead(root),
    });
    const key = `${goalId}:${goalId}`;
    writeReceiptFile(root, `${JSON.stringify({
      [key]: receiptEntry(goalId, oldSha, {
        transcript_fingerprint: fp,
        consumed_by_operation_id: "op-consumed-1",
      }),
    }, null, 2)}\n`);

    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"]);
    assert.equal(check.ok, false, JSON.stringify(check));
    assert.equal(check.code, "review_stale", JSON.stringify(check));
    assert.match(check.message, new RegExp(oldSha));

    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"]);
    assert.equal(closed.ok, false, JSON.stringify(closed));
    assert.equal(closed.code, "certification_head_mismatch", JSON.stringify(closed));
    assert.equal(closed.details.certified_head, oldSha);
    assert.equal(closed.details.closing_head, claimedHead);
  }

  // Case B: Unconsumed live receipt at oldSha over manual EVD claiming current HEAD.
  {
    const { root, goalId, oldSha, headSha } = certReceiptFixture();
    const key = `${goalId}:${goalId}`;
    writeReceiptFile(root, `${JSON.stringify({
      [key]: receiptEntry(goalId, oldSha, { created_at: "2026-10-22T12:05:00Z" }),
    }, null, 2)}\n`);

    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"], { now: "2026-10-22T12:10:00Z" });
    assert.equal(check.ok, false, JSON.stringify(check));
    assert.equal(check.code, "review_stale", JSON.stringify(check));

    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"], { now: "2026-10-22T12:10:00Z" });
    assert.equal(closed.ok, false, JSON.stringify(closed));
    assert.equal(closed.code, "certification_head_mismatch", JSON.stringify(closed));
    assert.equal(closed.details.certified_head, oldSha);
    assert.equal(closed.details.closing_head, headSha);
  }

  // Case C: Receipt inside a git repo with null head_commit refuses head mismatch too.
  {
    const { root, goalId, headSha } = certReceiptFixture();
    const fp = `sha256:${"1".repeat(64)}`;
    patchCertEvidence(root, goalId, {
      transcript_fingerprint: fp,
      manual_head_commit: headSha,
      head_commit: headSha,
      round_head_commit: headSha,
    });
    writeReceiptFile(root, `${JSON.stringify({
      [`${goalId}:${goalId}`]: receiptEntry(goalId, null, {
        transcript_fingerprint: fp,
        consumed_by_operation_id: "op-consumed-null-head",
      }),
    }, null, 2)}\n`);

    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"]);
    assert.equal(check.ok, false, JSON.stringify(check));
    assert.equal(check.code, "review_stale", JSON.stringify(check));

    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"]);
    assert.equal(closed.ok, false, JSON.stringify(closed));
    assert.equal(closed.code, "certification_head_mismatch", JSON.stringify(closed));
    assert.equal(closed.details.certified_head, null);
  }
});

// verifies: B-b955bf66
test("goal close and close-check continue cleanly for current consumed receipts, anchor-only advances, absent files, and expired receipts", () => {
  // Consumed current receipt matching latestPass + anchor-only advance
  {
    const { root, goalId, defectId, headSha } = certReceiptFixture();
    const fp = `sha256:${"e".repeat(64)}`;
    patchCertEvidence(root, goalId, {
      transcript_fingerprint: fp,
      manual_head_commit: headSha,
      head_commit: headSha,
      round_head_commit: headSha,
    });
    // Anchor-only change on another line keeps headSha valid.
    writeFileSync(join(root, "src/gate.mjs"), `// governs: ${defectId}\nexport function gate() {\n  return 2;\n}\n\n// governs: ${defectId}\nexport function helper() {\n  return 0;\n}\n`);
    commitAll(root, "anchor-only");
    writeReceiptFile(root, `${JSON.stringify({
      [`${goalId}:${goalId}`]: receiptEntry(goalId, headSha, {
        transcript_fingerprint: fp,
        consumed_by_operation_id: "op-consumed-2",
      }),
    }, null, 2)}\n`);

    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"]);
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.goal_id, goalId, JSON.stringify(check));
    assert.equal(check.outcome, "permitted", JSON.stringify(check));
    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
  }

  // Absent key for goal and expired receipt continue cleanly
  {
    const { root, goalId } = certReceiptFixture();
    writeReceiptFile(root, `${JSON.stringify({
      "GOAL-OTHER:GOAL-OTHER": receiptEntry("GOAL-OTHER", gitHead(root)),
    }, null, 2)}\n`);
    const absentKeyCheck = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"]);
    assert.equal(absentKeyCheck.ok, true, JSON.stringify(absentKeyCheck));
    assert.equal(absentKeyCheck.goal_id, goalId, JSON.stringify(absentKeyCheck));

    writeReceiptFile(root, `${JSON.stringify({
      [`${goalId}:${goalId}`]: receiptEntry(goalId, gitHead(root), {
        expires_at: "2026-10-22T12:01:00Z",
      }),
    }, null, 2)}\n`);
    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"], { now: "2026-10-22T12:10:00Z" });
    assert.equal(check.ok, true, JSON.stringify(check));
    assert.equal(check.goal_id, goalId, JSON.stringify(check));
    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"], { now: "2026-10-22T12:10:00Z" });
    assert.equal(closed.ok, true, JSON.stringify(closed));
  }
});

// verifies: B-b955bf66
test("goal close and close-check refuse corrupt or unrecognized .certify-receipts.json shapes cleanly", () => {
  const { root, goalId, headSha } = certReceiptFixture();
  const key = `${goalId}:${goalId}`;
  const cases = [
    ["not-json{", "unreadable_state"],
    ["[]\n", "unreadable_state"],
    ["<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> branch\n", "state_file_conflicted"],
    [JSON.stringify({ [key]: "not-an-object" }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { goal_id: "GOAL-OTHER" }) }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { work_id: "WORK-0001" }) }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { transcript_fingerprint: "bad-fp" }) }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { created_at: "not-a-date" }) }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { expires_at: null }) }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { consumed_by_operation_id: "" }) }), "unreadable_state"],
    [JSON.stringify({ [key]: (() => { const r = receiptEntry(goalId, headSha); delete r.head_commit; return r; })() }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { verdict: "MAYBE" }) }), "unreadable_state"],
    [JSON.stringify({ [key]: receiptEntry(goalId, headSha, { verdict: null }) }), "unreadable_state"],
  ];

  for (const [content, expectedCode] of cases) {
    writeReceiptFile(root, content);
    const check = rawGdd(root, ["close-check", "--head", "HEAD", "--changed", "src/gate.mjs"]);
    assert.equal(check.ok, false, `expected close-check refusal for ${content}`);
    assert.equal(check.code, expectedCode, JSON.stringify({ content, check }));

    const closed = rawGdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/gate.mjs"]);
    assert.equal(closed.ok, false, `expected goal close refusal for ${content}`);
    assert.equal(closed.code, expectedCode, JSON.stringify({ content, closed }));
  }
});
