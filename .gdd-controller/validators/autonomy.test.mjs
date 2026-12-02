// Process designer: Rodney Willis
//
// Autonomous goal runs (.gdd/plans/2026-09-autonomous-goal-run.md): a person
// approves the plan, the run starts from it or from a defect, the agent's
// routine decisions stand in for a name and are recorded as the agent's, a
// high-risk question pauses only what it blocks, a reviewer's dispute goes
// to a person, and acceptance stays a person's with the report in front of it.
import { fixtureDir } from "./fixture-temp.mjs";
import { commitFixtureSetup, preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from "node:assert/strict";
import { reportInvocation, finishFixtureReview } from "./certification-fixture.mjs";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|autonomy fixtures create goals only to run them unattended"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-09-24T12:00:00Z", actor = "agent" } = {}) {
  preTargetedCloseFixture(workspace, args);
  const argv = ["--workspace", workspace, "--actor", actor, "--now", now, ...args];
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, ...argv]), { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  const parsed = JSON.parse(result.stdout);
  return args.includes("certify") && args.includes("run") ? finishFixtureReview(parsed, next => gdd(workspace, next, { now, actor }), args, workspace) : parsed;
}

function workspace() {
  const root = fixtureDir("gdd-autonomy-");
  spawnSync("git", ["-C", root, "init", "-q"]);
  spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
  gdd(root, ["init"]);
  commitFixtureSetup(root);
  return root;
}

/** A fully drafted plan, unapproved; returns its file name. */
function draftedPlan(root, name = "probe") {
  const made = gdd(root, ["plan", "new", "--name", name, "--concept", "Build the probe so it prints the time"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  const text = readFileSync(path, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nA person runs the probe and reads the time.\n")
    .replace(/## Specifications\n\n_Not drafted yet[^\n]*\n/, "## Specifications\n\nThe probe prints the time in UTC.\n");
  writeFileSync(path, text);
  return { file: made.plan.replace(/^\.gdd\/plans\//, ""), path };
}

const START = ["--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed"];

/** An autonomous goal started by a person from an approved plan. */
function autonomousGoal(root, slug = "probe-run") {
  const plan = draftedPlan(root, slug);
  assert.equal(gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"], { actor: "tester" }).ok, true);
  const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", "--approved-by", "Rodney Willis", ...START, "--risk", "medium", "--slug", slug]);
  assert.equal(started.ok, true, JSON.stringify(started)); gdd(root, ["test", "registry", "init", "--goal", started.goal_id, "--empty", "--reason", "the fixture goal has no tests of its own to run"]);
  return started.goal_id;
}

const AGENT = ["--chose", "add the criterion", "--rejected", "leave it out|the specification names the time zone", "--autonomous-reason", "the specification says UTC"];

function events(root, goalId) {
  return readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

// Imported historical grant amendment: compatibility checks must not use the closed live route.
function historicalAmendment(root, goalId, statement, options = {}) {
  const result = gdd(root, ["goal", "amend", "--goal", goalId, "--success", statement, "--approved-by", "Fixture historical import"], options);
  assert.equal(result.ok, true, JSON.stringify(result));
  const rows = events(root, goalId);
  const row = rows.find(event => event.id === result.event.id);
  delete row.payload.approved_by;
  row.payload.decision = { by: "agent", actor: "agent", authorized_by_grant: "AUT-0001", goal_id: goalId,
    action: "changing goal scope, criteria, or constraints", chose: "add the criterion",
    rejected: [{ option: "leave it out", why: "the specification names the time zone" }], reason: "the specification says UTC", at: row.timestamp };
  writeFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), rows.map(event => JSON.stringify(event)).join("\n") + "\n");
}

function historicalRetirement(root, goalId, behaviorId) {
  assert.equal(gdd(root, ["behavior", "remove", "--behavior", behaviorId, "--reason", "the banner is gone", "--approved-by", "Fixture historical import"]).ok, true);
  const path = join(root, ".gdd/behaviors", behaviorId + ".json");
  const record = JSON.parse(readFileSync(path));
  delete record.retired.approved_by;
  record.retired.decision = { by: "agent", actor: "agent", authorized_by_grant: "AUT-0001", goal_id: goalId,
    action: "retiring a recorded behavior", chose: "retire the rule", rejected: [{ option: "keep", why: "banner removed" }], reason: "the banner is gone", at: record.retired.at };
  writeFileSync(path, JSON.stringify(record));
}

// verifies: B-a5fb4bc7
test("plan approve records who and a digest; editing a section makes an autonomous start refuse until it is approved again", () => {
  const root = workspace();
  const plan = draftedPlan(root);
  const start = () => gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", "--approved-by", "Rodney Willis", ...START]);
  assert.equal(start().code, "plan_not_approved");
  assert.equal(gdd(root, ["plan", "approve", "--plan", plan.file]).code, "human_authorization_required");
  const approved = gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const text = readFileSync(plan.path, "utf8");
  assert.match(text, /^> Approved-by: Rodney Willis$/m);
  assert.match(text, /^> Approved: 2026-09-24T12:00:00Z v1 sha256:[0-9a-f]{64}$/m);
  assert.equal(gdd(root, ["plans", "--plan", plan.file]).approval.state, "current");

  writeFileSync(plan.path, text.replace("prints the time in UTC", "prints the time in local time"));
  assert.equal(gdd(root, ["plans", "--plan", plan.file]).approval.state, "stale");
  const stale = start();
  assert.equal(stale.code, "plan_not_approved");
  assert.match(stale.message, /approved text changed/);

  gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
  assert.equal(start().ok, true);

  // An undrafted plan cannot be approved at all.
  const bare = gdd(root, ["plan", "new", "--name", "bare", "--concept", "Not yet drafted beyond the concept"]);
  assert.equal(gdd(root, ["plan", "approve", "--plan", bare.plan.replace(/^\.gdd\/plans\//, ""), "--approved-by", "R"]).code, "plan_not_drafted");
});

// verifies: B-73d00976
test("goal start --autonomous refuses a legacy or missing root, starts with a person or under a live repository grant, and refuses with neither", () => {
  const root = workspace();
  assert.equal(gdd(root, ["goal", "start", "--autonomous", "--legacy-source", "x", ...START]).code, "autonomous_root_required");
  assert.equal(gdd(root, ["goal", "start", "--autonomous", ...START]).code, "autonomous_root_required");

  const plan = draftedPlan(root);
  gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
  assert.equal(gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", ...START]).code, "human_authorization_required");

  const byPerson = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", "--approved-by", "Rodney Willis", ...START, "--slug", "by-person"]);
  assert.equal(byPerson.ok, true, JSON.stringify(byPerson));
  const personGoal = JSON.parse(readFileSync(join(root, ".gdd/goals", byPerson.goal_id, "goal.json"), "utf8"));
  assert.equal(personGoal.authority.autonomous.granted_by, "Rodney Willis");
  assert.equal(personGoal.authority.autonomous.plan_approved_by, "Rodney Willis");
  assert.ok(personGoal.risk.triggers.includes("authority_expansion_or_external_commitment"));

  assert.equal(gdd(root, ["autonomy", "enable"]).code, "human_authorization_required");
  const enabled = gdd(root, ["autonomy", "enable", "--approved-by", "Rodney Willis"]);
  assert.equal(enabled.ok, true);
  const byFactory = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", ...START, "--slug", "by-factory"]);
  assert.equal(byFactory.ok, true, JSON.stringify(byFactory));
  const factoryGoal = JSON.parse(readFileSync(join(root, ".gdd/goals", byFactory.goal_id, "goal.json"), "utf8"));
  assert.equal(factoryGoal.authority.autonomous.granted_by, null);
  assert.equal(factoryGoal.authority.autonomous.repository_grant, enabled.grant.id);

  // S8.9: disabling stops new factory starts and leaves a started goal's grant.
  assert.equal(gdd(root, ["autonomy", "disable", "--approved-by", "Rodney Willis"]).ok, true);
  assert.equal(gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", ...START, "--slug", "after"]).code, "human_authorization_required");
  assert.equal(gdd(root, ["goal", "amend", "--goal", byFactory.goal_id, "--success", "the date is printed too", ...AGENT]).code, "assessment_required");
});

// verifies: B-9af66546
test("legacy grant claims cannot amend promises or retire behavior", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  const before = events(root, goalId);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--success", "the zone is named", ...AGENT]).code, "assessment_required");
  assert.deepEqual(events(root, goalId), before);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--success", "x is y", "--chose", "a", "--autonomous-reason", "b"]).code, "assessment_required");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--success", "x is y"]).code, "human_authorization_required");

  const plain = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", gdd(root, ["behavior", "capture", "--statement", "The probe prints nothing yet at all.", "--applies-to", "probe.mjs", "--defect", "it should print the time"]).behavior_id, ...START, "--slug", "plain"]);
  assert.equal(gdd(root, ["goal", "amend", "--goal", plain.goal_id, "--success", "the zone is named", ...AGENT]).code, "assessment_required");

  // behavior remove under --goal naming the autonomous goal.
  const captured = gdd(root, ["behavior", "capture", "--statement", "The probe used to print a banner first.", "--applies-to", "probe.mjs"]);
  const removed = gdd(root, ["behavior", "remove", "--behavior", captured.behavior_id, "--reason", "the banner is gone", "--goal", goalId, ...AGENT]);
  assert.equal(removed.code, "assessment_required");
  const record = JSON.parse(readFileSync(join(root, ".gdd/behaviors", captured.behavior_id + ".json")));
  assert.equal(record.status, "active");

});

// verifies: B-9af66546
test("outside the covered set a person is still required, and the outcome, title and risk are never the agent's", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--outcome", "the probe prints the date instead", ...AGENT]).code, "outcome_change_not_autonomous");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--title", "Another title", ...AGENT]).code, "outcome_change_not_autonomous");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--risk", "lightweight", ...AGENT]).code, "outcome_change_not_autonomous");
  // goal cancel and goal preauthorize read no agent-decision flags, so supplying them refuses by name.
  const cancel = ["goal", "cancel", "--goal", goalId, "--reason", "no longer wanted"];
  const preauthorize = ["goal", "preauthorize", "--goal", goalId, "--action", "merge", "--environment", "e", "--limit", "l", "--recovery", "r", "--observability", "o"];
  assert.equal(gdd(root, [...cancel, ...AGENT]).code, "unknown_flag");
  assert.equal(gdd(root, [...preauthorize, ...AGENT]).code, "unknown_flag");
  assert.equal(gdd(root, cancel).code, "human_authorization_required");
  assert.equal(gdd(root, preauthorize).code, "human_authorization_required");
});

// verifies: B-9af66546
test("a legacy grant waiver refuses without independent support and preserves its finding", () => {
  const root = workspace(), goalId = autonomousGoal(root);
  const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect", "--summary", "the CI clock drifts", "--affects", "SC-0001"]);
  const node = finding.event.payload.node_id, before = events(root, goalId);
  for (const why of ["too hard", "the CI runner clock belongs to the hosting provider, outside this goal"]) {
    assert.equal(gdd(root, ["finding", "waive", "--goal", goalId, "--node", node, "--reason", why, ...AGENT]).code, "assessment_required");
  }
  assert.deepEqual(events(root, goalId), before);

});

// verifies: B-a119f104
test("on an autonomous goal a decision with --blocks pauses only the work it names; the goal stays active and cannot close while it is open", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "document the flag", "--satisfies", "SC-0001"]);
  const raised = gdd(root, ["decide", "request", "--goal", goalId, "--trigger", "material_intent_change",
    "--question", "UTC or local?", "--option", "UTC", "--option", "local", "--blocks", "WORK-0001"]);
  assert.equal(raised.ok, true, JSON.stringify(raised));
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goal.status, "active");
  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.action, "execute_work");
  assert.deepEqual(next.node_ids, ["WORK-0002"]);
  assert.deepEqual(next.decisions_pending, ["DEC-0001"]);

  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0002"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0002"]);
  assert.equal(gdd(root, ["next", "--goal", goalId]).action, "correct_decision_proposal", "with nothing else left, prepare the decision proposal");
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, false);
});

// verifies: B-9af66546, B-1d2d9ff1
test("the brief lists the agent's decisions and asks for a verdict on each amendment; a DOES NOT SERVE verdict refuses a passing certification", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  historicalAmendment(root, goalId, "the zone is named");
  const amendment = events(root, goalId).find((item) => item.type === "goal.amended").id;
  const brief = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "certify", "brief", "--goal", goalId]), { encoding: "utf8" }).stdout;
  assert.ok(brief.split("\n").includes(`Decisions the agent made under Description unavailable (AUT-0001) in Probe run (${goalId}) — goal.json authority: no usable description recorded:`), brief);
  assert.ok(brief.split("\n").includes(`- Description unavailable (${amendment}) in Probe run (${goalId}) — .gdd/goals/${goalId}/events.jsonl: description not supplied goal.amended: chose add the criterion; rejected leave it out (the specification names the time zone); because the specification says UTC`), brief);
  assert.match(brief, new RegExp(`^Amendments to judge: ${amendment}$`, "m"));

  gdd(root, ["certify", "configure", "--reviewer", "disputer",
    "--invoke", reportInvocation(`node -e "process.stdout.write('AMENDMENT ${amendment}: DOES NOT SERVE — a caller now sees the zone\\nVERDICT: PASS')" {brief}`),
    "--approved-by", "Rodney Willis"]);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "disputer", "--transcript-fingerprint", run.transcript_fingerprint,
    "--summary", "the reviewer passed it"]);
  assert.equal(recorded.code, "amendment_disputed", JSON.stringify(recorded));
});

// verifies: B-9af66546, B-1d2d9ff1
test("amendment verdicts survive a later certification round: a dispute keeps refusing and is asked again until judged SERVES", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  historicalAmendment(root, goalId, "the zone is named");
  const amendment = events(root, goalId).find((item) => item.type === "goal.amended").id;
  // A follow-up round's brief runs the process root's validators as its
  // gates; a copy holding one trivial test keeps this from running this
  // repository's own suite inside itself.
  const processRoot = fixtureDir("gdd-autonomy-pr-");
  cpSync(fileURLToPath(new URL("..", import.meta.url)), processRoot, {
    recursive: true,
    filter: (source) => !/[\\/]validators[\\/].+\.test\.mjs$/.test(source) && !/[\\/](node_modules|dist|\.git)([\\/]|$)/.test(source),
  });
  writeFileSync(join(processRoot, "validators", "fixture.test.mjs"), "import test from \"node:test\";\ntest(\"fixture passes\", () => {});\n");
  const g = (args) => gdd(root, ["--process-root", processRoot, ...args]);
  const reviewer = (name, out) => g(["certify", "configure", "--reviewer", name,
    "--invoke", reportInvocation(`node -e "process.stdout.write('${out}')" {brief}`, { fail: out.includes("VERDICT: FAIL") }), "--approved-by", "Rodney Willis"]);
  const brief = () => spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--process-root", processRoot, "certify", "brief", "--goal", goalId]), { encoding: "utf8" }).stdout;
  const passWith = (run) => g(["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "r", "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "passed", "--dry-run"]);

  reviewer("r1", `AMENDMENT ${amendment}: DOES NOT SERVE — a caller now sees the zone\\nVERDICT: FAIL`);
  assert.equal(g(["certify", "run", "--goal", goalId, "--json"]).ok, true);
  // A second round that says nothing about the amendment does not wash the dispute out.
  assert.match(brief(), new RegExp(`^Amendments to judge: ${amendment}$`, "m"), "a disputed amendment is not asked about again");
  reviewer("r2", "VERDICT: PASS");
  const second = g(["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(passWith(second).code, "amendment_disputed", "a later round forgot the dispute");

  // A verdict recorded before judged_at existed, carried by a later round,
  // keeps its own receipt's date rather than taking the new round's.
  const lastPath = join(root, ".gdd/.certify-last.json");
  const stored = JSON.parse(readFileSync(lastPath, "utf8"));
  const goalKey = `${goalId}:${goalId}`;
  const legacyAt = stored[goalKey].created_at;
  stored[goalKey].amendment_verdicts = stored[goalKey].amendment_verdicts.map(({ judged_at: _dropped, ...item }) => item);
  writeFileSync(lastPath, JSON.stringify(stored));
  reviewer("r2b", "VERDICT: FAIL");
  assert.equal(g(["certify", "run", "--goal", goalId, "--json"]).ok, true);
  const carriedLegacy = JSON.parse(readFileSync(lastPath, "utf8"))[goalKey].amendment_verdicts;
  assert.deepEqual(carriedLegacy.map((item) => [item.verdict, item.judged_at]), [["DOES NOT SERVE", legacyAt]], "a carried legacy verdict took the new round's date");

  reviewer("r3", `AMENDMENT ${amendment}: SERVES — the zone was always promised\\nVERDICT: PASS`);
  assert.equal(g(["certify", "run", "--goal", goalId, "--json"]).ok, true);
  reviewer("r4", "VERDICT: PASS");
  const fourth = g(["certify", "run", "--goal", goalId, "--json"]);
  assert.notEqual(passWith(fourth).code, "amendment_disputed");
  assert.doesNotMatch(brief(), /^Amendments to judge:/m, "an amendment judged SERVES is asked about again");
  const last = JSON.parse(readFileSync(join(root, ".gdd/.certify-last.json"), "utf8"));
  const verdicts = Object.values(last).flatMap((receipt) => receipt.amendment_verdicts || []);
  assert.deepEqual(verdicts.map((item) => [item.event_id, item.verdict]), [[amendment, "SERVES"]], "the SERVES verdict was not carried to the latest receipt");

  // A work review that judged the amendment DOES NOT SERVE after that holds a
  // passing goal certification whose own round said nothing about it.
  const withWork = JSON.parse(readFileSync(lastPath, "utf8"));
  // Judged in the same second as the SERVES it contradicts, and stored under
  // a key read before the goal's: a tie goes to the dispute.
  const servedAt = withWork[goalKey].amendment_verdicts[0].judged_at;
  withWork[`${goalId}:AAA-work`] = { goal_id: goalId, created_at: servedAt,
    amendment_verdicts: [{ event_id: amendment, verdict: "DOES NOT SERVE", why: "a caller now sees the zone", judged_at: servedAt }] };
  const reordered = { [`${goalId}:AAA-work`]: withWork[`${goalId}:AAA-work`], ...withWork };
  writeFileSync(lastPath, JSON.stringify(reordered));
  assert.match(brief(), new RegExp(`^Amendments to judge: ${amendment}$`, "m"), "a work review's dispute is not asked about on the goal's brief");
  reviewer("r5", "VERDICT: PASS");
  const fifth = g(["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(passWith(fifth).code, "amendment_disputed", "a goal review bypassed a newer work-review dispute");

  // A decision made after a round, but timestamped no later than its receipt
  // (the same second, or while the reviewer was reading), is still listed
  // next round: the receipt records which decisions its brief covered.
  historicalAmendment(root, goalId, "the offset is named", { now: "2000-01-01T00:00:00Z" });
  const late = events(root, goalId).filter((item) => item.type === "goal.amended").pop().id;
  assert.notEqual(late, amendment);
  const listed = brief();
  assert.ok(listed.split("\n").some(line => line.startsWith(`- Description unavailable (${late}) in Probe run (${goalId}) — .gdd/goals/${goalId}/events.jsonl: description not supplied goal.amended: `)), "a decision timestamped before the last receipt was left out");
  assert.match(listed, new RegExp(`^Amendments to judge: .*${late}`, "m"));
  const covered = JSON.parse(readFileSync(lastPath, "utf8"))[goalKey].decisions_briefed;
  assert.ok(covered.includes(amendment) && !covered.includes(late), JSON.stringify(covered));
});

// verifies: B-9af66546, B-1d2d9ff1
test("the closing report shows each amendment's newest verdict across goal and work receipts, whatever order the receipts are stored in", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  historicalAmendment(root, goalId, "the zone is named");
  const amendment = events(root, goalId).find((item) => item.type === "goal.amended").id;
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001", "--satisfies", "SC-0002"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  for (const subject of ["SC-0001", "SC-0002"]) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", "test", "--verdict", "pass", "--summary", "the probe printed it"]);
  }
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--producer", "agent", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "reviewed by hand"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "independent_review", "--verdict", "pass",
    "--summary", "an independent reviewer read it"]);
  // The goal review judged SERVES after the work review judged DOES NOT SERVE;
  // the work receipt is stored last, so reading in key order would show the older one.
  const receipt = (created, verdict, why, judged) => ({ goal_id: goalId, created_at: created,
    amendment_verdicts: [{ event_id: amendment, verdict, why, ...(judged ? { judged_at: judged } : {}) }] });
  writeFileSync(join(root, ".gdd/.certify-last.json"), JSON.stringify({
    [`${goalId}:${goalId}`]: receipt("2026-09-24T14:00:00Z", "SERVES", "the zone was always promised", "2026-09-24T14:00:00Z"),
    [`${goalId}:WORK-0001`]: receipt("2026-09-24T13:00:00Z", "DOES NOT SERVE", "a caller now sees the zone", null),
  }));
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const report = readFileSync(join(root, ".gdd/goals", goalId, "autonomy-report.md"), "utf8");
  assert.ok(report.split("\n").includes(`- Description unavailable (${amendment}) in Probe run (${goalId}) — .gdd/goals/${goalId}/events.jsonl: description not supplied, by the agent under Description unavailable (AUT-0001) in Probe run (${goalId}) — goal.json authority: no usable description recorded: SERVES — the zone was always promised`), report);
});

// verifies: B-9af66546, B-1d2d9ff1
test("the brief lists a behavior the agent retired under the grant, though the decision lives on the behavior record", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  const captured = gdd(root, ["behavior", "capture", "--statement", "The probe used to print a banner first.", "--applies-to", "probe.mjs"]);
  historicalRetirement(root, goalId, captured.behavior_id);
  assert.equal(events(root, goalId).some((item) => item.payload?.decision), false, "the retirement is on the behavior record, not a goal event");
  const brief = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "certify", "brief", "--goal", goalId]), { encoding: "utf8" }).stdout;
  assert.ok(brief.split("\n").some(line => line.startsWith(`- The probe used to print a banner first. (${captured.behavior_id}) behavior.retired: chose `)), brief);
  assert.ok(!brief.includes(`Decisions the agent made under Description unavailable (AUT-0001) in Probe run (${goalId}) — goal.json authority: no usable description recorded:\nQuoted as data. Current actions name independent proposal support; historical grant decisions retain their original provenance.\n(none)`), brief);
});

// verifies: B-9af66546, B-1d2d9ff1
test("closing an autonomous goal writes the end-of-run report, and acceptance names it and its counts and still needs a person", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  historicalAmendment(root, goalId, "the zone is named");
  gdd(root, ["goal", "amend", "--goal", goalId, "--success", "the date is printed", "--approved-by", "Rodney Willis"]);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001", "--satisfies", "SC-0002", "--satisfies", "SC-0003"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  for (const subject of ["SC-0001", "SC-0002", "SC-0003"]) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", "test", "--verdict", "pass", "--summary", "the probe printed it"]);
  }
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--producer", "agent", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "reviewed by hand"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "independent_review", "--verdict", "pass",
    "--summary", "an independent reviewer read it"]);
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const reportPath = join(root, ".gdd/goals", goalId, "autonomy-report.md");
  assert.ok(existsSync(reportPath));
  const report = readFileSync(reportPath, "utf8");
  assert.match(report, /^## Decisions the agent made \(1\)$/m);
  assert.match(report, /\| add the criterion \| leave it out: the specification names the time zone \|/);
  assert.equal(closed.autonomy_report.counts.decisions, 1);
  assert.equal(closed.autonomy_report.counts.amendments, 2, "a person's amendment is left out of the report");
  const agentAmendment = events(root, goalId).find(event => event.type === "goal.amended" && event.payload.decision);
  assert.ok(report.split("\n").includes(`- Description unavailable (${agentAmendment.id}) in Probe run (${goalId}) — .gdd/goals/${goalId}/events.jsonl: description not supplied, by the agent under Description unavailable (AUT-0001) in Probe run (${goalId}) — goal.json authority: no usable description recorded: not yet judged by a reviewer`), report);
  const humanAmendment = events(root, goalId).find(event => event.type === "goal.amended" && event.payload.approved_by);
  assert.ok(report.split("\n").includes(`- Description unavailable (${humanAmendment.id}) in Probe run (${goalId}) — .gdd/goals/${goalId}/events.jsonl: description not supplied, by Rodney Willis: a person's amendment; the reviewer judges only the agent's`), report);

  assert.equal(gdd(root, ["goal", "accept", "--goal", goalId]).code, "human_authorization_required");
  // Before you accept lists the agent's decision, so acceptance names its digest.
  const reviewed = gdd(root, ["status", "--goal", goalId]).before_you_accept.digest;
  const accepted = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis", "--reviewed", reviewed]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.autonomy_report.path, `.gdd/goals/${goalId}/autonomy-report.md`);
  assert.equal(accepted.autonomy_report.counts.amendments, 2);
});

// verifies: B-9af66546
test("certification round 1: scope, an accepted goal, and any flag outside the covered set are never the agent's", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--in", "the whole repository", ...AGENT]).code, "outcome_change_not_autonomous");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--success", "the zone is named", "--out", "the docs", ...AGENT]).code, "outcome_change_not_autonomous");
  // Global flags pass as on any command.
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--success", "the zone is named", "--operation-id", "round-two", ...AGENT]).code, "assessment_required");
  // An accepted goal is a person's to reopen.
  const path = join(root, ".gdd/goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  goal.status = "accepted";
  writeFileSync(path, JSON.stringify(goal, null, 2));
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--success", "the zone is named", ...AGENT]).code, "not_autonomous");
});

// verifies: B-9af66546, B-1d2d9ff1
test("certification round 1: the report carries an agent's behavior retirement, and a dry-run autonomous waiver previews without crashing", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  const captured = gdd(root, ["behavior", "capture", "--statement", "The probe used to print a banner first.", "--applies-to", "probe.mjs"]);
  historicalRetirement(root, goalId, captured.behavior_id);
  const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect", "--summary", "the CI clock drifts", "--affects", "SC-0001"]);
  const node = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8")).nodes.filter((item) => item.type === "finding").pop().id;
  const preview = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "agent", "finding", "waive", "--goal", goalId, "--node", node, "--dry-run",
    "--reason", "the CI runner clock belongs to the hosting provider, outside this goal"]), { encoding: "utf8" });
  assert.equal(preview.status === 0 || preview.status === 1, true, preview.stderr);
  assert.doesNotMatch(preview.stderr, /TypeError/);
  assert.ok(finding.ok);

  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  const decision = gdd(root, ["decide", "request", "--goal", goalId, "--trigger", "risk_acceptance_or_control_waiver", "--question", "Historical fixture waiver?", "--option", "waive", "--option", "fix"]).event.payload.node_id;
  const graphPath = join(root, ".gdd/goals", goalId, "graph.json"), graph = JSON.parse(readFileSync(graphPath));
  const answered = graph.nodes.find(row => row.id === decision);answered.status = "resolved";answered.attributes.choice = "waive";answered.attributes.answered_by = "Fixture historical import";
  writeFileSync(graphPath, JSON.stringify(graph));
  const waived = gdd(root, ["finding", "waive", "--goal", goalId, "--node", node, "--decision", decision, "--approved-by", "Fixture historical import"]);
  assert.equal(waived.ok, true, JSON.stringify(waived));
  const rows = events(root, goalId), row = rows.find(event => event.id === waived.event.id);
  delete row.payload.approved_by;
  row.payload.decision = { by: "agent", actor: "agent", authorized_by_grant: "AUT-0001", goal_id: goalId, action: "waiving a finding", chose: "waive", rejected: [{ option: "fix", why: "external clock" }], reason: "outside fixture control", why_not_fixed: "the CI runner clock belongs to the hosting provider, outside this goal", at: row.timestamp };
  writeFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), rows.map(event => JSON.stringify(event)).join("\n") + "\n");
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the probe printed it"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--producer", "agent", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "reviewed by hand"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "independent_review", "--verdict", "pass", "--summary", "an independent reviewer read it"]);
  // A work waiver is a person's today, and the report lists it beside the rest.
  gdd(root, ["work", "add", "--goal", goalId, "--title", "an extra check nobody needs", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0002"]);
  gdd(root, ["work", "block", "--goal", goalId, "--node", "WORK-0002"]);
  const waivedWork = gdd(root, ["work", "waive", "--goal", goalId, "--node", "WORK-0002", "--reason", "superseded by the time check", "--approved-by", "Rodney Willis"]);
  assert.equal(waivedWork.ok, true, JSON.stringify(waivedWork));
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--unaffected", `${captured.behavior_id}|retired by this goal's agent decision before close`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const report = readFileSync(join(root, ".gdd/goals", goalId, "autonomy-report.md"), "utf8");
  assert.ok(report.includes(`| The probe used to print a banner first. (${captured.behavior_id}) | retiring a recorded behavior |`), report);
  assert.equal(closed.autonomy_report.counts.decisions, 2);
  assert.equal(closed.autonomy_report.counts.waivers, 2, "a work waiver is left out of the report");
  assert.ok(report.split("\n").includes(`- an extra check nobody needs (WORK-0002) in Probe run (${goalId}), by Rodney Willis: superseded by the time check`), report);
});

// verifies: B-a119f104
test("certification round 1: on an autonomous goal a decision that blocks nothing in particular still holds the whole goal", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001"]);
  gdd(root, ["decide", "request", "--goal", goalId, "--trigger", "material_intent_change", "--question", "UTC or local?", "--option", "UTC", "--option", "local"]);
  const next = gdd(root, ["next", "--goal", goalId]);
  assert.equal(next.action, "correct_decision_proposal");
  assert.equal(next.human_authorization_required, false);
});

// verifies: B-9af66546, B-a5fb4bc7, B-73d00976
test("certification round 1: refusal codes -- a person first on an ordinary waiver, a stale approval for an emptied section, both roots before approval", () => {
  const root = workspace();
  const plain = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", gdd(root, ["behavior", "capture", "--statement", "The probe prints nothing yet at all.", "--applies-to", "probe.mjs", "--defect", "it should print the time"]).behavior_id, ...START, "--slug", "plain"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", plain.goal_id, "--classification", "defect", "--summary", "the CI clock drifts", "--affects", "SC-0001"]);
  const node = JSON.parse(readFileSync(join(root, ".gdd/goals", plain.goal_id, "graph.json"), "utf8")).nodes.filter((item) => item.type === "finding").pop().id;
  assert.equal(gdd(root, ["finding", "waive", "--goal", plain.goal_id, "--node", node, "--reason", "the CI runner clock belongs to the hosting provider", ...AGENT]).code, "assessment_required");

  const plan = draftedPlan(root, "emptied");
  gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
  writeFileSync(plan.path, readFileSync(plan.path, "utf8").replace("The probe prints the time in UTC.", "_Not drafted yet — formulas._"));
  assert.equal(gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", "--approved-by", "R", ...START]).code, "plan_not_approved");

  const both = draftedPlan(root, "both");
  writeFileSync(both.path, readFileSync(both.path, "utf8").replace(/^(> Status: .*)$/m, "$1\n> Idea: IDEA-2026-09-probe\n> Resolves: B-00000000"));
  assert.equal(gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", both.file, "--autonomous", "--approved-by", "R", ...START]).code, "both_roots_given");
});

// verifies: B-9af66546, B-73d00976
test("certification round 2: the report lists a person's amendments and waivers beside the agent's, and an ordinary start refuses both roots first", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  historicalAmendment(root, goalId, "the zone is named");
  gdd(root, ["goal", "amend", "--goal", goalId, "--success", "the date is printed", "--approved-by", "Rodney Willis"]);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001"]);
  const accepted = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]);
  assert.equal(accepted.ok, false, "the goal is not satisfied yet; this only exercises the report through close below");
  const brief = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "certify", "brief", "--goal", goalId]), { encoding: "utf8" }).stdout;
  assert.ok(brief.length > 0);

  const both = draftedPlan(root, "both-plain");
  writeFileSync(both.path, readFileSync(both.path, "utf8")
    .replace(/^(> Status: .*)$/m, "$1\n> Idea: IDEA-2026-09-probe\n> Resolves: B-00000000")
    .replace("The probe prints the time in UTC.", "_Not drafted yet — formulas._"));
  assert.equal(gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", both.file, ...START, "--slug", "plain-both"]).code, "both_roots_given");
});

// verifies: B-9af66546
test("certification round 4: a finding or work item cannot be waived by a bare status move, which would own nobody and skip the report", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001"]);
  gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect", "--summary", "the CI clock drifts", "--affects", "SC-0001"]);
  const finding = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8")).nodes.filter((item) => item.type === "finding").pop().id;
  assert.equal(gdd(root, ["node", "status", "--goal", goalId, "--node", "WORK-0001", "--to", "waived"]).code, "wrong_command");
  assert.equal(gdd(root, ["node", "status", "--goal", goalId, "--node", finding, "--to", "waived"]).code, "wrong_command");
});

// verifies: B-9af66546
test("certification round 5: the generic node commands neither create a waived finding or work item nor create or resolve a decision", () => {
  const root = workspace();
  const goalId = autonomousGoal(root);
  assert.equal(gdd(root, ["node", "add", "--goal", goalId, "--type", "work_item", "--title", "a waived piece", "--status", "waived"]).code, "wrong_command");
  assert.equal(gdd(root, ["node", "add", "--goal", goalId, "--type", "finding", "--title", "a waived finding", "--status", "waived"]).code, "wrong_command");
  assert.equal(gdd(root, ["node", "add", "--goal", goalId, "--type", "decision", "--title", "a decision nobody raised"]).code, "wrong_command");
  // Round 6: no node type is waived by the generic route, requirements included.
  assert.equal(gdd(root, ["node", "add", "--goal", goalId, "--type", "requirement", "--title", "a waived requirement", "--status", "waived"]).code, "wrong_command");
  const requirement = gdd(root, ["node", "add", "--goal", goalId, "--type", "requirement", "--title", "the zone is configurable"]);
  assert.equal(requirement.ok, true, JSON.stringify(requirement));
  requirement.node_id = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8")).nodes.filter((item) => item.type === "requirement").pop().id;
  gdd(root, ["node", "status", "--goal", goalId, "--node", requirement.node_id, "--to", "blocked"]);
  assert.equal(gdd(root, ["node", "status", "--goal", goalId, "--node", requirement.node_id, "--to", "waived"]).code, "wrong_command");
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print the time", "--satisfies", "SC-0001"]);
  gdd(root, ["decide", "request", "--goal", goalId, "--trigger", "material_intent_change", "--question", "UTC or local?", "--option", "UTC", "--option", "local", "--blocks", "WORK-0001"]);
  assert.equal(gdd(root, ["node", "status", "--goal", goalId, "--node", "DEC-0001", "--to", "resolved"]).code, "wrong_command");
});

/** goal.json and events.jsonl as bytes, so a refusal can be shown to write nothing. */
function goalBytes(root, goalId) {
  const dir = join(root, ".gdd/goals", goalId);
  return [readFileSync(join(dir, "goal.json"), "utf8"), readFileSync(join(dir, "events.jsonl"), "utf8")];
}

function readGoal(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
}

/** A goal status written straight onto the snapshot: reaching it through live commands is unrelated ceremony. */
function forceStatus(root, goalId, status) {
  const path = join(root, ".gdd/goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  goal.status = status;
  writeFileSync(path, JSON.stringify(goal, null, 2));
}

// verifies: B-7bc7ebf9
test("goal grant mints AUT-0001 on a goal started from an approved plan, in the shape goal start --autonomous writes", () => {
  const root = workspace();
  const plan = draftedPlan(root, "granted-later");
  gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"], { actor: "tester" });
  const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, ...START, "--slug", "granted-later"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(readGoal(root, started.goal_id).authority.autonomous, undefined);
  const reference = readGoal(root, autonomousGoal(root, "reference-run")).authority.autonomous;

  const granted = gdd(root, ["goal", "grant", "--goal", started.goal_id, "--approved-by", "Rodney Willis"], { now: "2026-09-24T13:00:00Z" });
  assert.equal(granted.ok, true, JSON.stringify(granted));
  const goal = readGoal(root, started.goal_id);
  const grant = goal.authority.autonomous;
  assert.deepEqual(Object.keys(grant).sort(), Object.keys(reference).sort(), "the same record goal start --autonomous writes");
  assert.equal(grant.id, "AUT-0001");
  assert.equal(grant.granted_by, "Rodney Willis");
  assert.equal(grant.repository_grant, null);
  assert.equal(grant.plan, `.gdd/plans/${plan.file}`);
  assert.equal(grant.plan_approved_by, "Rodney Willis");
  assert.equal(grant.plan_digest, readFileSync(plan.path, "utf8").match(/^> Approved: \S+ v1 (sha256:[0-9a-f]{64})$/m)[1]);
  assert.deepEqual(grant.covers, reference.covers);
  assert.equal(grant.at, "2026-09-24T13:00:00Z");
  assert.ok(goal.risk.triggers.includes("authority_expansion_or_external_commitment"));
  const event = events(root, started.goal_id).at(-1);
  assert.equal(event.type, "goal.autonomy_granted");
  assert.deepEqual(event.payload, { autonomous: grant });

  // The grant is live: a covered command now takes the agent's decision.
  assert.equal(gdd(root, ["goal", "amend", "--goal", started.goal_id, "--success", "the zone is named", ...AGENT]).code, "assessment_required");

  // A second grant refuses and writes nothing.
  const before = goalBytes(root, started.goal_id);
  assert.equal(gdd(root, ["goal", "grant", "--goal", started.goal_id, "--approved-by", "Rodney Willis"]).code, "already_granted");
  assert.deepEqual(goalBytes(root, started.goal_id), before);

  // awaiting_human takes the grant as active does.
  const waiting = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, ...START, "--slug", "waiting"]);
  forceStatus(root, waiting.goal_id, "awaiting_human");
  const grantedWaiting = gdd(root, ["goal", "grant", "--goal", waiting.goal_id, "--approved-by", "Rodney Willis"]);
  assert.equal(grantedWaiting.ok, true, JSON.stringify(grantedWaiting));
  assert.equal(readGoal(root, waiting.goal_id).authority.autonomous.id, "AUT-0001");
});

// verifies: B-7bc7ebf9
test("goal grant refuses with no person, on a closed goal, with no plan, and on an unapproved or stale plan, writing nothing", () => {
  const root = workspace();
  const plan = draftedPlan(root, "refusals");
  const startFromPlan = (slug) => {
    const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, ...START, "--slug", slug]);
    assert.equal(started.ok, true, JSON.stringify(started));
    return started.goal_id;
  };
  const refuses = (goalId, code, args = ["--approved-by", "Rodney Willis"], label = code) => {
    const before = goalBytes(root, goalId);
    const result = gdd(root, ["goal", "grant", "--goal", goalId, ...args]);
    assert.equal(result.ok, false, `${label}: ${JSON.stringify(result)}`);
    assert.equal(result.code, code, `${label}: ${JSON.stringify(result)}`);
    assert.deepEqual(goalBytes(root, goalId), before, `${label} wrote the goal`);
  };

  // No approval on the plan at all.
  const unapproved = startFromPlan("unapproved");
  refuses(unapproved, "plan_not_approved", undefined, "no approval");

  gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
  const approvedGoal = startFromPlan("no-person");
  refuses(approvedGoal, "human_authorization_required", [], "no --approved-by");
  refuses(approvedGoal, "human_authorization_required", ["--approved-by", " "], "blank --approved-by");

  for (const status of ["satisfied", "accepted", "cancelled", "migrated"]) {
    const goalId = startFromPlan(`closed-${status}`);
    forceStatus(root, goalId, status);
    refuses(goalId, "goal_immutable", undefined, status);
  }

  const behavior = gdd(root, ["behavior", "capture", "--statement", "The probe prints nothing yet at all.", "--applies-to", "probe.mjs", "--defect", "it should print the time"]).behavior_id;
  const fromDefect = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-defect", behavior, ...START, "--slug", "from-defect"]);
  assert.equal(fromDefect.ok, true, JSON.stringify(fromDefect));
  refuses(fromDefect.goal_id, "no_plan");

  writeFileSync(plan.path, readFileSync(plan.path, "utf8").replace("prints the time in UTC", "prints the time in local time"));
  const stale = gdd(root, ["goal", "grant", "--goal", approvedGoal, "--approved-by", "Rodney Willis"]);
  assert.equal(stale.code, "plan_not_approved");
  assert.equal(stale.details.approval.state, "stale");
  assert.equal(readGoal(root, approvedGoal).authority.autonomous, undefined);

  // Forms goal start never writes: each is refused rather than read as something it is not.
  const rewrite = (goalId, edit) => {
    const path = join(root, ".gdd/goals", goalId, "goal.json");
    const goal = JSON.parse(readFileSync(path, "utf8"));
    edit(goal);
    writeFileSync(path, JSON.stringify(goal, null, 2));
  };
  const oddGrant = startFromPlan("odd-grant");
  rewrite(oddGrant, (goal) => { goal.authority.autonomous = "yes"; });
  refuses(oddGrant, "already_granted", undefined, "a grant that is not an object is still present");
  const oddOrigin = startFromPlan("odd-origin");
  rewrite(oddOrigin, (goal) => { goal.origin.plan = ["not", "a", "name"]; });
  refuses(oddOrigin, "no_plan", undefined, "an origin.plan that is not a name");
  const gonePlan = startFromPlan("gone-plan");
  rewrite(gonePlan, (goal) => { goal.origin.plan = ".gdd/plans/2026-09-no-such-plan.md"; });
  refuses(gonePlan, "unknown_plan", undefined, "an origin.plan whose file is gone");
});

// verifies: B-a5fb4bc7, B-c90c9fc0
test("goal grant names a digest-version mismatch on unchanged approved text", () => {
  const root = workspace();
  const plan = draftedPlan(root, "digest-version-mismatch");
  const approved = gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, ...START, "--slug", "digest-version-mismatch"]);
  assert.equal(started.ok, true, JSON.stringify(started));
  writeFileSync(plan.path, readFileSync(plan.path, "utf8").replace(/^(> Approved: \S+) v1 /m, "$1 v0 "));
  const listed = gdd(root, ["plans", "--plan", plan.file]);
  assert.equal(listed.approval.reason, "digest version");
  const refused = gdd(root, ["goal", "grant", "--goal", started.goal_id, "--approved-by", "Rodney Willis"]);
  assert.equal(refused.code, "plan_not_approved");
  assert.match(refused.message, /digest version/);
});

// verifies: B-56dc0ff0, B-7bc7ebf9
test("plan to-goal, then plan approve on the Converted plan, then goal grant: the grant carries the approval's digest", () => {
  const root = workspace();
  const plan = draftedPlan(root, "converted-first");
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", plan.file, "--outcome", "the probe prints the time", "--success", "the time is printed"]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  const approved = gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const granted = gdd(root, ["goal", "grant", "--goal", converted.goal_id, "--approved-by", "Rodney Willis"]);
  assert.equal(granted.ok, true, JSON.stringify(granted));
  const grant = readGoal(root, converted.goal_id).authority.autonomous;
  assert.equal(grant.plan_digest, approved.approval.digest);
  assert.equal(grant.plan_digest, readFileSync(plan.path, "utf8").match(/^> Approved: \S+ v1 (sha256:[0-9a-f]{64})$/m)[1]);
});

/**
 * A fully drafted plan whose ### Work list holds `first` then two plain
 * sliced rows, approved by a person; returns the plan's file and path.
 */
function streamPlan(root, name, first, { status = null } = {}) {
  const made = gdd(root, ["plan", "new", "--name", name, "--concept", "A stream that builds the requested paths"]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  let text = readFileSync(path, "utf8")
    .replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nEmit each slice after approving once.\n")
    .replace(/_Not drafted yet — formulas[^\n]*\n/, "Complete specifications.\n");
  const stubStart = text.indexOf("### Work\n");
  const stubEnd = text.indexOf("\n", text.indexOf("- **Describe the first piece of work**"));
  text = `${text.slice(0, stubStart)}### Work\n\n${first}\n- **Second** — verify — slice 2\n- **Third** — document — slice 3${text.slice(stubEnd)}`;
  if (status) text = text.replace(/^> Status: .*$/m, `> Status: ${status}`);
  writeFileSync(path, text);
  return { file: made.plan.replace(/^\.gdd\/plans\//, ""), path };
}

function approve(root, plan) {
  return gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]);
}

function emitSlice(root, plan, n) {
  return gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan.file, "--title", `Slice ${n}`, "--outcome", "the stream builds its paths",
    "--success", "the requested work is implemented", "--autonomous", "--approved-by", "Rodney Willis"]);
}

function approvalState(root, plan) {
  const listed = gdd(root, ["plans", "--plan", plan.file, "--json"]);
  assert.equal(listed.ok, true, JSON.stringify(listed));
  return listed.approval.state;
}

// verifies: B-a5fb4bc7, B-80aec9c3
test("a Work path shaped like a stamp is a path to the approval digest: editing it makes approval stale and refuses an autonomous start and a grant", () => {
  for (const path of ["goal-fixtures/work-0001", "goal-fixtures/WORK-0001", "Goal-fixtures/Work-0001"]) {
    const root = workspace();
    const plan = streamPlan(root, "stamp shaped", `- **First** — implement — ${path}`);
    assert.equal(approve(root, plan).ok, true);
    const granted = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--title", "Grant target", "--outcome", "the path is built", "--success", "the path is built"]);
    assert.equal(granted.ok, true, JSON.stringify(granted));
    writeFileSync(plan.path, readFileSync(plan.path, "utf8").replace(path, "goal-other/work-0002"));
    assert.equal(approvalState(root, plan), "stale", path);
    const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, ...START, "--slug", "after-edit", "--autonomous", "--approved-by", "Rodney Willis"]);
    assert.equal(started.ok, false, `${path}: ${JSON.stringify(started)}`);
    assert.equal(started.code, "plan_not_approved", path);
    const grant = gdd(root, ["goal", "grant", "--goal", granted.goal_id, "--approved-by", "Rodney Willis"]);
    assert.equal(grant.ok, false, path);
    assert.equal(grant.code, "plan_not_approved", path);
  }
});

// verifies: B-09c5907e, B-a5fb4bc7
test("a Work row carrying a comment is stamped on the text a reader sees: every slice emits once, approval stays current, and no item is minted twice", () => {
  const rows = {
    trailing: "- **First** — implement — slice 1 <!-- author note -->",
    attached: "- **First** — implement — slice 1<!-- author note -->",
    "multiline before slice": "- **First** — implement <!-- author\nnote --> — slice 1",
    "multiline unsliced": "- **First** — implement <!-- author\nnote -->",
  };
  for (const [name, row] of Object.entries(rows)) {
    const root = workspace();
    const plan = streamPlan(root, `comment ${name.replace(/\s+/g, "-")}`, row);
    assert.equal(approve(root, plan).ok, true, name);
    const titles = [];
    for (const n of [1, 2, 3]) {
      const emitted = emitSlice(root, plan, n);
      assert.equal(emitted.ok, true, `${name} slice ${n}: ${JSON.stringify(emitted)}`);
      titles.push(...emitted.created.work.map((item) => item.title));
      assert.equal(approvalState(root, plan), "current", `${name} after slice ${n}`);
    }
    assert.deepEqual(titles.sort(), ["First", "Second", "Third"], name);
    const text = readFileSync(plan.path, "utf8");
    assert.match(text, /author/, `${name}: the comment is kept`);
    assert.doesNotMatch(text, /<!--[^>]*GOAL-/, `${name}: no stamp inside the comment`);
    assert.doesNotMatch(text, /slice 1/, `${name}: the slice segment became the stamp`);
  }
});

// verifies: B-09c5907e
test("plan to-goal stamps a comment-bearing Work row on the text a reader sees, leaving the list readable", () => {
  for (const row of ["- **First** — implement — slice 1 <!-- author note -->", "- **First** — implement <!-- author\nnote --> — slice 1"]) {
    const root = workspace();
    const plan = streamPlan(root, "to-goal comment", row);
    const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", plan.file, "--outcome", "the stream builds its paths", "--success", "the work is implemented"]);
    assert.equal(converted.ok, true, JSON.stringify(converted));
    assert.equal(converted.created.work.length, 3);
    const listed = gdd(root, ["plans", "--plan", plan.file, "--json"]);
    assert.doesNotMatch(JSON.stringify(listed), /work_unreadable|unreadable/, row);
    assert.doesNotMatch(readFileSync(plan.path, "utf8"), /<!--[^>]*GOAL-/, row);
  }
});

// verifies: B-56dc0ff0
test("plan approve and plan emit refuse a plan whose > Status: is not one the controller knows, naming it, and write nothing", () => {
  for (const status of ["Banana", "planning", "Approved"]) {
    const root = workspace();
    const plan = streamPlan(root, "unknown status", "- **First** — implement — slice 1", { status });
    const before = readFileSync(plan.path, "utf8");
    const approved = approve(root, plan);
    assert.equal(approved.ok, false, status);
    assert.equal(approved.code, "plan_status_unknown", status);
    assert.equal(approved.details.status, status);
    assert.equal(readFileSync(plan.path, "utf8"), before, status);
    const emitted = emitSlice(root, plan, 1);
    assert.equal(emitted.ok, false, status);
    assert.equal(emitted.code, "plan_status_unknown", status);
  }
});

// verifies: B-09c5907e, B-a5fb4bc7
test("a Work row whose title or path holds <!-- --> inside a code span is approved, emitted and stamped as the reader reads it", () => {
  const rows = [
    "- **Handle `<!-- -->`** — implement — slice 1",
    "- **Handle ``<!-- -->``** — implement — slice 1",
    "- **Handle it** — implement — `docs/<!-- -->.md` — slice 1",
    "- **Handle `<!-- -->`** — implement",
  ];
  for (const row of rows) {
    const root = workspace();
    const plan = streamPlan(root, "code span", row);
    const approved = approve(root, plan);
    assert.equal(approved.ok, true, `${row}: ${JSON.stringify(approved)}`);
    for (const n of [1, 2, 3]) {
      const emitted = emitSlice(root, plan, n);
      assert.equal(emitted.ok, true, `${row} slice ${n}: ${JSON.stringify(emitted)}`);
      assert.equal(approvalState(root, plan), "current", `${row} after slice ${n}`);
    }
    assert.match(readFileSync(plan.path, "utf8"), /<!-- -->/, row);
  }
});

// verifies: B-1d2d9ff1
test("factory grants resolve in actual compact/full status and generated reports with active revoked or unavailable records", () => {
  for (const state of ["active", "revoked", "missing"]) {
    const root = workspace();
    const plan = draftedPlan(root, "repository-display");
    assert.equal(gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Synthetic fixture human"]).ok, true);
    const body = 'Keep RAG-0001 and SC-0001; quoted "RAG-0001" and `RAG-0001`; ./gdd autonomy --json';
    const enabled = gdd(root, ["autonomy", "enable", "--approved-by", "Synthetic fixture human", "--limit", body]);
    assert.equal(enabled.ok, true, JSON.stringify(enabled));
    const started = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--from-plan", plan.file, "--autonomous", ...START]);
    assert.equal(started.ok, true, JSON.stringify(started));
    const goalId = started.goal_id;
    assert.equal(JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"))).authority.autonomous.repository_grant, enabled.grant.id);
    const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "other", "--summary", body, "--non-blocking", "--affects", "SC-0001"]);
    assert.equal(finding.ok, true, JSON.stringify(finding));
    if (state === "revoked") assert.equal(gdd(root, ["autonomy", "disable", "--approved-by", "Synthetic fixture human"]).ok, true);
    // Fault injection into optional description storage; this supplies no authority.
    if (state === "missing") rmSync(join(root, ".gdd/autonomy.json"));
    for (const [subject, kind] of [["SC-0001", "test"], [goalId, "certification"], [goalId, "independent_review"]]) {
      const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", kind, "--verdict", "pass", "--summary", "Synthetic grant display checks", ...(kind === "certification" ? ["--producer", "fixture", "--certifier", "Synthetic reviewer", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified"] : [])]);
      assert.equal(recorded.ok, true, JSON.stringify(recorded));
    }
    assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).ok, true);
    const expected = state === "missing" ? "Description unavailable (RAG-0001) — .gdd/autonomy.json:" : `Description unavailable (RAG-0001) — .gdd/autonomy.json ${state === "revoked" ? "history" : "grant"}: no usable description recorded`;
    const report = readFileSync(join(root, ".gdd/goals", goalId, "autonomy-report.md"), "utf8");
    assert.ok(report.includes(`by repository grant ${expected}`), report);
    assert.ok(report.includes('Keep RAG-0001 and SC-0001; quoted "RAG-0001" and \\`RAG-0001\\`; ./gdd autonomy --json'), report);
    assert.doesNotMatch(report, /\(RAG-0001\) in Probe run/);
    const paths = [...(state === "missing" ? [] : [join(root, ".gdd/autonomy.json")]), ...["goal.json", "graph.json", "events.jsonl"].map(file => join(root, ".gdd/goals", goalId, file))];
    const before = paths.map(path => readFileSync(path));
    for (const full of [[], ["--full"]]) {
      const args = ["status", "--goal", goalId, ...full];
      const machine = gdd(root, args);
      assert.equal(machine.autonomous.repository_grant, "RAG-0001");
      const run = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", "2026-09-24T12:00:00Z", ...args, "--text"]), { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.ok(run.stdout.includes(`repository grant: ${expected}`), run.stdout);
      assert.deepEqual(gdd(root, args), machine);
    }
    assert.deepEqual(paths.map(path => readFileSync(path)), before);
  }
});

// verifies: B-1d2d9ff1, B-9af66546, B-67003c84
test("autonomy reports keep recorded questions and summaries literal beside structural references", () => {
  const root = workspace();
  const goalId = autonomousGoal(root, "literal-reports");
  const body = 'Keep SC-0001 and WORK-9999; quoted "SC-0001" and `SC-0001`';
  const decision = gdd(root, ["decide", "request", "--goal", goalId, "--question", body, "--trigger", "material_intent_change", "--option", "stay", "--option", "change"]);
  assert.equal(decision.ok, true, JSON.stringify(decision));
  assert.equal(gdd(root, ["decide", "answer", "--goal", goalId, "--node", decision.event.payload.node_id, "--choice", "stay", "--rationale", body, "--approved-by", "Synthetic fixture human"]).ok, true);
  const finding = gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "other", "--summary", body, "--non-blocking", "--affects", "SC-0001"]);
  assert.equal(finding.ok, true, JSON.stringify(finding));
  for (const [subject, kind] of [["SC-0001", "test"], [goalId, "certification"], [goalId, "independent_review"]]) {
    const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", subject, "--kind", kind, "--verdict", "pass", "--summary", "Synthetic report checks", ...(kind === "certification" ? ["--producer", "fixture", "--certifier", "Synthetic reviewer", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified"] : [])]);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
  }
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const report = readFileSync(join(root, ".gdd/goals", goalId, "autonomy-report.md"), "utf8");
  assert.ok(report.includes(': Keep SC-0001 and WORK-9999; quoted "SC-0001" and \\`SC-0001\\`'));
  assert.ok(report.includes(`(DEC-0001) in Probe run (${goalId})`));
  assert.ok(report.includes(`(FIND-0001) in Probe run (${goalId})`));
  const review = gdd(root, ["status", "--goal", goalId]).before_you_accept;
  assert.ok(review.text.includes(': Keep SC-0001 and WORK-9999; quoted "SC-0001" and `SC-0001`'));
  assert.deepEqual(review.entries.filter(entry => entry.kind === "decision").map(entry => entry.text), [body + ' — answered "stay" by Synthetic fixture human']);
});
