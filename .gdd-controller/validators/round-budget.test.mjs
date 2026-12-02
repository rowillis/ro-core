// Process designer: Rodney Willis
delete process.env.GDD_CERTIFICATION_CONFIG; // An orchestrator's config would override the fixture reviewer. Certification rounds are budgeted by risk: only a blocking failure fails a
// round, a subject's failed rounds are limited by the goal's risk with a
// person deciding what follows, and a person is shown everything a goal
// changed or let through before being asked to accept it.

import { reportInvocation, finishFixtureReview } from './certification-fixture.mjs';
import { fixtureDir } from "./fixture-temp.mjs";
import { commitFixtureSetup, fixtureToolPath, preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { minorFindings, notMetIds, reviewerNotes, reviewerVerdict } from "../lib/envelope.mjs";
import { fileURLToPath } from "node:url";
import { goalDetailScreen } from "../../.gdd-app/client/goal-detail.js";
import { escapeHtml } from "../../.gdd-app/client/render.js";
import { closedOnStatements } from "../lib/audit.mjs";
import { literalProse, references, referenceRecords } from "../lib/presentation.mjs";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|round budget fixtures create goals only to certify them"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(root, args, { now = "2026-09-25T12:00:00Z", actor = "agent" } = {}) {
  preTargetedCloseFixture(root, args);
  // A follow-up round's brief would run the whole suite as Gates at HEAD;
  // these tests judge rounds, not the gates, so the brief says it ran none.
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", actor, "--now", now, ...args]),
    { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  const out = result.stdout || result.stderr;
  let answer;
  try { answer = JSON.parse(out); } catch { return { ok: false, raw: out, stderr: result.stderr }; }
  return args[0] === "certify" && args[1] === "run" ? finishFixtureReview(answer, next => gdd(root, next, { now, actor }), args, root) : answer;
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function workspace() {
  const root = fixtureDir("gdd-budget-");
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(root, ["init"]).ok, true);
  commitFixtureSetup(root);
  return root;
}

function capture(root, statement, path, extra = []) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", path, ...extra]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** A goal rooted in a fresh defect at `risk`, with any extra flags. */
function defectGoal(root, slug, risk = "lightweight", extra = []) {
  const defect = capture(root, `The probe for ${slug} prints nothing.`, "src/probe.mjs", ["--defect", "it should print the time"]);
  const started = gdd(root, ["goal", "start", "--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed",
    "--slug", slug, ...FIXTURE_NONE, "--from-defect", defect, "--risk", risk, ...(risk === "lightweight" ? [] : ["--trigger", "authority_expansion_or_external_commitment"]), ...extra]);
  assert.equal(started.ok, true, JSON.stringify(started)); gdd(root, ["test", "registry", "init", "--goal", started.goal_id, "--empty", "--reason", "the fixture goal has no tests of its own to run"]);
  return { goalId: started.goal_id, defect };
}

function goalJson(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
}

function graphJson(root, goalId) {
  return JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "graph.json"), "utf8"));
}

function events(root, goalId, type) {
  return readFileSync(join(root, ".gdd/goals", goalId, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((event) => event.type === type);
}

/**
 * Configure a reviewer that prints `stdout` after a line naming the brief it
 * read -- a fresh path each run, so every answer is a distinct transcript --
 * and appends a line to `calls.log` each time it is invoked, so a test can
 * tell no reviewer ran.
 */
function reviewer(root, stdout) {
  const path = fixtureToolPath(root, "reviewer.mjs");
  const log = join(root, ".gdd/calls.log");
  writeFileSync(path, `import { appendFileSync } from "node:fs";\nif (process.env.GDD_FIXTURE_PHASE === "certify") appendFileSync(${JSON.stringify(log)}, "called\\n");\nprocess.stdout.write("Read " + process.argv[2] + "\\n" + ${JSON.stringify(stdout)});\n`);
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${path.replaceAll("\\", "/")}' {brief}`, { fail: /NOT MET|VERDICT: FAIL/.test(stdout), incomplete: /ran out of time/.test(stdout), failChecks: notMetIds(stdout) }), "--approved-by", "Rodney Willis"]).ok, true);
}

/**
 * Change the reviewed code, so a report on what was there before is stale. The
 * reviewer script lives outside the workspace, so rewriting it changes no code;
 * the next `certify run` commits this edit before it reviews.
 */
function changeCode(root, label, governs = "none") {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/probe.mjs"), `// governs: ${governs}\nconsole.log(${JSON.stringify(label)});\n`);
  // A governed behavior also needs a test case that verifies it before the gates ahead of certification pass.
  if (governs !== "none") writeFileSync(join(root, "src/probe.test.mjs"), `// verifies: ${governs}\ntest("probe prints the time", () => {});\n`);
}

/** Imported history, not a new spent-budget dispatch refusal. */
function historicalBudget(root, goalId, subjectId = goalId) {
  const request = gdd(root, ["decide", "request", "--goal", goalId, "--question", "Historical spent budget", "--trigger", "material_intent_change", "--option", "Narrow the criterion", "--option", "File the remainder as defects", "--option", "Continue"]);
  assert.equal(request.ok, true, JSON.stringify(request));
  const id = request.event.payload.node_id;
  const path = join(root, ".gdd/goals", goalId, "graph.json");
  const graph = graphJson(root, goalId);
  graph.nodes.find(node => node.id === id).attributes.round_budget = { subject_id: subjectId, used: 2, budget: 2 };
  writeFileSync(path, JSON.stringify(graph));
  return { details: { decision_id: id }, code: "historical_budget" };
}

function calls(root) {
  return existsSync(join(root, ".gdd/calls.log")) ? readFileSync(join(root, ".gdd/calls.log"), "utf8").trim().split("\n").length : 0;
}

const FAIL_REVIEW = "SC-0001: NOT MET -- the time is not printed\nrepro: node probe.mjs\nVERDICT: FAIL\n";

/** Run certify run and, when `record`, record its failing evidence. */
function failRound(root, goalId, { record = false, now } = {}) {
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"], now ? { now } : {});
  assert.equal(run.ok, true, JSON.stringify(run));
  if (record) {
    const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "fail",
      "--repro-command", "node probe.mjs", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint,
      "--summary", "the reviewer failed it"], now ? { now } : {});
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
  }
  return run;
}

// verifies: B-31af6fc8, B-2509674a
test("a passing answer whose defects are all minor records a pass, one non-blocking finding per line naming the round, and its notes on the evidence and in goal.md", () => {
  const root = workspace();
  const { goalId } = defectGoal(root, "minor");
  reviewer(root, [
    "SC-0001: MET",
    "",
    "## Minor findings (non-blocking)",
    "- SC-0001: the time has no zone; `node probe.mjs`",
    "- src/probe.mjs: a trailing space; `node probe.mjs | cat -A`",
    "",
    "**Notes (non-blocking)**",
    "- the message could be clearer",
    "",
    "VERDICT: PASS",
    "",
  ].join("\n"));
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.verdict, "PASS");
  assert.equal(run.answered_round, 1);
  const findings = graphJson(root, goalId).nodes.filter((node) => node.type === "finding");
  assert.equal(findings.length, 2);
  for (const node of findings) {
    assert.equal(node.attributes.blocking, false);
    assert.equal(node.attributes.classification, "defect");
    assert.deepEqual(node.attributes.round, { subject_id: goalId, round: 1, transcript_fingerprint: run.transcript_fingerprint });
    assert.match(node.title, /answered round 1/);
  }
  assert.equal(goalJson(root, goalId).status, "active");
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "passed"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const evidence = graphJson(root, goalId).nodes.find((node) => node.attributes?.kind === "certification");
  assert.deepEqual(evidence.attributes.notes, ["the message could be clearer"]);
  const document = readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8");
  assert.match(document, /## Reviewer notes \(1\)/);
  assert.match(document, /the message could be clearer/);
  const answered = events(root, goalId, "certification.answered");
  assert.equal(answered.length, 1);
  assert.equal(answered[0].payload.verdict, "PASS");
  assert.equal(answered[0].payload.budget, 2);
});

// verifies: B-27abf4e6
test("a run that ends with no verdict and a dry run leave the count of rounds used unchanged, and an identical command line answered again is a new round", () => {
  const root = workspace();
  const { goalId, defect } = defectGoal(root, "noverdict");
  // The gates that run ahead of certification need the goal's behavior delta once code changes.
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect", "--goal", goalId, "--statement", "The probe for noverdict prints the time."]).ok, true);
  reviewer(root, "SC-0001: NOT MET\nI ran out of time.\n");
  let incomplete;
  for (let index = 0; index < 3; index += 1) {
    incomplete = gdd(root, ["certify", "run", "--goal", goalId, "--json", ...(incomplete ? ["--correct-report", incomplete.details.transcript_fingerprint] : [])], { now: `2026-09-25T12:0${index}:00Z` });
    assert.equal(incomplete.code, "certification_report_incomplete", JSON.stringify(incomplete));
    assert.equal(existsSync(join(root, ".gdd/.certify-receipts.json")), false);
  }
  reviewer(root, FAIL_REVIEW);
  changeCode(root, "the code changed after the incomplete report", defect);
  assert.equal(gdd(root, ["certify", "run", "--goal", goalId, "--correct-report", incomplete.details.transcript_fingerprint]).code, "certification_report_stale");
  const dry = gdd(root, ["certify", "run", "--goal", goalId, "--json", "--dry-run"], { now: "2026-09-25T12:10:00Z" });
  assert.equal(dry.code, "certification_dry_run_unsupported", JSON.stringify(dry));
  assert.equal(events(root, goalId, "certification.answered").length, 0);
  failRound(root, goalId, { now: "2026-09-25T12:11:00Z" });
  assert.equal(events(root, goalId, "certification.answered").length, 1);
  failRound(root, goalId, { now: "2026-09-25T12:12:00Z" });
  assert.equal(events(root, goalId, "certification.answered").length, 2, "an identical command line is a new round");
});

// verifies: B-27abf4e6

// verifies: B-27abf4e6
test("--rounds and the other budget flags are refused on an answer to any other decision", () => {
  const root = workspace();
  const { goalId } = defectGoal(root, "stray");
  const requested = gdd(root, ["decide", "request", "--goal", goalId, "--question", "Which?", "--trigger", "material_intent_change", "--option", "A", "--option", "B"]);
  const answered = gdd(root, ["decide", "answer", "--goal", goalId, "--node", requested.changes ? requested.event.payload.node_id : "", "--choice", "A", "--rounds", "2",
    "--rationale", "because", "--approved-by", "Rodney Willis"]);
  assert.equal(answered.code, "invalid_value", JSON.stringify(answered));
});

// verifies: B-27abf4e6
test("File the remainder as defects files each behavior named, amends the criterion to name them, withdraws the promise by name, grants rounds, and close still needs a pass", () => {
  const root = workspace();
  const kept = capture(root, "The probe exits zero.", "src/probe.mjs");
  const { goalId } = defectGoal(root, "remainder", "lightweight", ["--preserves", kept]);
  reviewer(root, FAIL_REVIEW);
  failRound(root, goalId, { now: "2026-09-25T12:01:00Z" });
  failRound(root, goalId, { now: "2026-09-25T12:02:00Z" });
  const refused = historicalBudget(root, goalId);
  const node = refused.details.decision_id;
  const base = ["decide", "answer", "--goal", goalId, "--node", node, "--choice", "File the remainder as defects", "--rounds", "1",
    "--rationale", "file the exit code case", "--approved-by", "Rodney Willis"];
  const unnamed = gdd(root, [...base, "--defect", `${kept}|the probe exits 1 on a closed pipe`, "--amend-success", "SC-0001=the time is printed", "--withdraw-preserves", kept]);
  assert.equal(unnamed.code, "cases_not_named", JSON.stringify(unnamed));
  const unwithdrawn = gdd(root, [...base, "--defect", `${kept}|the probe exits 1 on a closed pipe`, "--amend-success", `SC-0001=the time is printed, leaving out ${kept}`]);
  assert.equal(unwithdrawn.code, "promise_not_withdrawn", JSON.stringify(unwithdrawn));
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${kept}.json`), "utf8")).defect, undefined, "a refused answer files nothing");
  const answered = gdd(root, [...base, "--defect", `${kept}|the probe exits 1 on a closed pipe`, "--amend-success", `SC-0001=the time is printed, leaving out ${kept}`, "--withdraw-preserves", kept]);
  assert.equal(answered.ok, true, JSON.stringify(answered));
  const record = JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${kept}.json`), "utf8"));
  assert.equal(record.defect.report, "the probe exits 1 on a closed pipe");
  const goal = goalJson(root, goalId);
  assert.match(goal.success[0].statement, new RegExp(`leaving out ${kept}`));
  assert.equal(goal.constraints.some((item) => item.behavior_id === kept), false);
  failRound(root, goalId, { now: "2026-09-25T12:04:00Z" });
  const spent = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T12:05:00Z" });
  assert.equal(spent.verdict, "FAIL");
  const close = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(close.ok, false, JSON.stringify(close));
});

// verifies: B-27abf4e6
test("budget remainder links an outstanding defect without rewriting its report or provenance", () => {
  const root = workspace();
  const kept = capture(root, "The probe exits zero.", "src/probe.mjs");
  const { goalId } = defectGoal(root, "existing-remainder", "lightweight", ["--preserves", kept]);
  assert.equal(gdd(root, ["behavior", "report-defect", "--behavior", kept, "--report", "the original closed pipe failure", "--goal", goalId],
    { now: "2026-09-25T12:00:30Z", actor: "original reporter" }).ok, true);
  const path = join(root, ".gdd/behaviors", `${kept}.json`);
  const original = readFileSync(path, "utf8");
  reviewer(root, FAIL_REVIEW);
  failRound(root, goalId, { now: "2026-09-25T12:01:00Z" });
  failRound(root, goalId, { now: "2026-09-25T12:02:00Z" });
  const refused = historicalBudget(root, goalId);
  const base = ["decide", "answer", "--goal", goalId, "--node", refused.details.decision_id,
    "--choice", "File the remainder as defects", "--rounds", "1", "--rationale", "retain the outstanding exit failure"];
  const scope = ["--defect", `${kept}|the same failure observed again`, "--amend-success", `SC-0001=the time is printed, leaving out ${kept}`, "--withdraw-preserves", kept];
  assert.equal(gdd(root, [...base, ...scope]).code, "human_authorization_required");
  assert.equal(gdd(root, [...base, "--approved-by", "Rodney Willis", "--defect", `${kept}|report`, "--amend-success", "SC-0001=the time is printed"]).code, "cases_not_named");
  assert.equal(gdd(root, [...base, "--approved-by", "Rodney Willis", ...scope.slice(0, 4)]).code, "promise_not_withdrawn");
  assert.equal(gdd(root, [...base, "--approved-by", "Rodney Willis", "--defect", `${kept}|`, ...scope.slice(2)]).code, "invalid_value");
  assert.equal(readFileSync(path, "utf8"), original);
  const answered = gdd(root, [...base, "--approved-by", "Rodney Willis", ...scope], { now: "2026-09-25T12:04:00Z" });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.equal(readFileSync(path, "utf8"), original, "linking changes no behavior bytes, including timestamps and provenance");
  assert.deepEqual(answered.event.payload.defects_filed, [kept]);
  const decision = graphJson(root, goalId).nodes.find((item) => item.id === refused.details.decision_id);
  assert.deepEqual(decision.attributes.defects_filed, [kept]);
  assert.equal(decision.attributes.answered_by, "Rodney Willis");
  assert.equal(decision.attributes.rounds_granted, 1);
  assert.match(goalJson(root, goalId).success[0].statement, new RegExp(kept));
  assert.equal(goalJson(root, goalId).constraints.some((item) => item.behavior_id === kept), false);
  const failing = gdd(root, ["status", "--goal", goalId]).failing.map((check) => check.id);
  assert.ok(failing.includes("certification_required"), JSON.stringify(failing));
  assert.equal(gdd(root, ["goal", "close", "--goal", goalId]).code, "completion_not_satisfied");
});

/**
 * Drive a defect goal to a certified pass with `review` as the reviewer's
 * answer, ready for goal close.
 */
function certifiedGoal(root, slug, review, extra = []) {
  const { goalId, defect } = defectGoal(root, slug, "lightweight", extra);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the probe printed the time"]);
  gdd(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect", "--statement", `The probe for ${slug} prints the time.`]);
  reviewer(root, review);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const recorded = gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--basis", "verified", "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "passed"]);
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  return goalId;
}

// verifies: B-67003c84
test("Before you accept states each minor finding's disposition: a resolved one reads resolved with its resolution, not 'not filed'", () => {
  const root = workspace();
  const goalId = certifiedGoal(root, "disposition", [
    "SC-0001: MET",
    "Minor findings (non-blocking)",
    "- SC-0001: the time has no zone; `node probe.mjs`",
    "- SC-0001: the help text is terse",
    "- SC-0001: the probe ignores NO_COLOR",
    "VERDICT: PASS",
  ].join("\n"));
  const minors = () => graphJson(root, goalId).nodes.filter((node) => node.type === "finding" && node.attributes?.blocking === false);
  const [zone, terse, color] = minors();
  const resolved = gdd(root, ["finding", "resolve", "--goal", goalId, "--node", zone.id, "--resolution", "Fixed in abc1234: the probe prints the zone"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  // A status outside the forms the list names reads as itself, never as open or filed.
  const superseded = gdd(root, ["node", "status", "--goal", goalId, "--node", color.id, "--to", "superseded"]);
  assert.equal(superseded.ok, true, JSON.stringify(superseded));
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const text = (id) => closed.before_you_accept.entries.find((entry) => entry.kind === "minor_finding" && entry.source === id)?.text;
  assert.match(text(zone.id), /the time has no zone.* — resolved: Fixed in abc1234: the probe prints the zone$/);
  assert.doesNotMatch(text(zone.id), /not filed/);
  assert.match(text(terse.id), /the help text is terse — not filed$/);
  assert.match(text(color.id), /ignores NO_COLOR — superseded, not filed$/);
  const document = readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8");
  assert.ok(document.includes("resolved: Fixed in abc1234"));
});

// verifies: B-67003c84
test("goal.md for a satisfied goal lists Before you accept -- decisions, deviations, minor findings, notes -- and goal accept needs its current digest", () => {
  const root = workspace();
  const goalId = certifiedGoal(root, "review", [
    "SC-0001: MET",
    "Minor findings (non-blocking)",
    "- SC-0001: the time has no zone; `node probe.mjs`",
    "",
    "Notes (non-blocking)",
    "- the message could be clearer",
    "",
    "Scope gaps (for decision)",
    "- a probe run from a subdirectory",
    "VERDICT: PASS",
  ].join("\n"));
  const gap = graphJson(root, goalId).nodes.find((node) => node.type === "decision" && node.status === "pending");
  assert.equal(gdd(root, ["decide", "answer", "--goal", goalId, "--node", gap.id, "--choice", "The scope stands as stated",
    "--rationale", "the outcome does not reach it", "--approved-by", "Rodney Willis"]).ok, true);
  const closed = gdd(root, ["goal", "close", "--goal", goalId, "--deviation", "printed the time in UTC rather than local time, as the plan left open"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const list = closed.before_you_accept;
  assert.match(list.digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(list.entries.map((entry) => entry.kind), ["decision", "checkpoint", "deviation", "minor_finding", "note"]);
  assert.match(list.entries[0].text, /The scope stands as stated.*Rodney Willis/);
  assert.match(list.entries.find(entry => entry.kind === "minor_finding").text, /the time has no zone.*not filed/);
  const document = readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8");
  const section = document.slice(document.indexOf("## Before you accept"), document.indexOf("## Outcome"));
  assert.ok(section.includes(list.text), "the entire canonical ordered acceptance text is shown unchanged");
  assert.ok(list.text.includes("`node probe.mjs`"), "recorded executable code remains copyable");
  assert.ok(section.includes(list.digest));
  assert.equal(gdd(root, ["status", "--goal", goalId]).before_you_accept.digest, list.digest);

  const malformed = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis", "--reviewed", "sha256:abc"]);
  assert.equal(malformed.code, "invalid_value");
  // A later change to the list makes the digest the person saw stale.
  assert.equal(gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect", "--non-blocking", "--affects", "SC-0001", "--summary", "found after close"]).ok, true);
  const stale = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis", "--reviewed", list.digest]);
  assert.equal(stale.code, "review_stale", JSON.stringify(stale));
  assert.ok(stale.message.includes("found after close"));
  const current = stale.details.before_you_accept.digest;
  const accepted = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis", "--reviewed", current]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(events(root, goalId, "goal.accepted")[0].payload.reviewed, current);
});

// verifies: B-67003c84
test("a satisfied goal retains checkpoint agreements and is accepted without an optional --reviewed digest", () => {
  const root = workspace();
  const goalId = certifiedGoal(root, "clean", "SC-0001: MET\nVERDICT: PASS\n");
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.before_you_accept.entries.map(entry => entry.kind), ["checkpoint"]);
  assert.match(closed.before_you_accept.text, /Checkpoint agreements/);
  // The row says how long the agreed stretch runs and when, not raw
  // milliseconds and an internal stretch number.
  assert.match(closed.before_you_accept.text, /Stretch started: \d+h\d\dm\d\ds, \d{4}-\d\d-\d\d \d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d UTC, agreed by /);
  assert.doesNotMatch(closed.before_you_accept.text, /ms \(session\)|no usable description recorded/);
  assert.match(readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8"), /Checkpoint agreements/);
  assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis"]).ok, true);
});

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const SHOW_WHOLE = "Before asking anyone to accept a goal, print its **Before you accept** list to them whole, as the controller gave it. Do not summarise it, reorder it, or leave out an entry you judge unimportant. Ask only after it has been shown.";

function roundBudgetCase1(inventory, order) {
    const root = workspace();
    const integration = inventory === "agent-first";
    const goalId = integration ? certifiedGoal(root, "order-" + inventory,
      "SC-0001: MET\nMinor findings (non-blocking)\n- SC-0001: retained minor\nNotes (non-blocking)\n- retained reviewer note\nVERDICT: PASS\n")
      : defectGoal(root, "order-" + inventory).goalId;
    const graphPath = join(root, ".gdd/goals", goalId, "graph.json");
    const graph = graphJson(root, goalId);
    const at = "2026-09-25T12:00:00Z";
    const expected = [];
    // Disposable historical snapshots test rendering, never resolution authority.
    // IDs follow creation order; neither IDs nor timestamps sort categories.
    for (const [index, label] of order.entries()) {
      const id = `DEC-${String(index + 1).padStart(4, "0")}`;
      const question = `Request ${label}: retain cafe\u0301 delivery`;
      const human = label.startsWith("H"), agent = label.startsWith("A");
      const attributes = { question };
      if (human) Object.assign(attributes, { choice: `human answer ${label}`, answered_by: `Fixture person ${label}`, rounds_granted: 3 });
      if (agent) attributes.agent_resolution = {
        by: "agent", actor: `fixture advisor ${label}`, proposal_id: `PROP-${label}`, revision: 1,
        digest: "fixture proposal digest", selected: `retain delivery ${label}`,
        rejected: [{ option: `drop delivery ${label}`, reason: `loses promised outcome ${label}` }],
        rationale: `Same delivery ${label}`, assessment: `EVD-${label}`, reviewed_fingerprint: "fixture fingerprint",
        outcome_ids: [], constraint_ids: [], evidence_refs: [],
        coverage_before: { delivered_behavior: "same delivery", remaining_checks: ["SC-0001"], removed_checks: [], removal_reason: "none removed" },
        coverage_after: { delivered_behavior: "same delivery", remaining_checks: ["SC-0001"], removed_checks: [], removal_reason: "none removed" },
        amendment_digest: null, at,
      };
      graph.nodes.push({ id, type: "decision", title: question, status: human || agent ? "resolved" : label.startsWith("U") ? "pending" : "superseded", attributes, created_at: at, updated_at: at });
      if (human) expected.push({ kind: "decision", source: id, text: `${question} — answered "human answer ${label}" by Fixture person ${label}, granting 3 rounds`.normalize("NFC") });
      if (agent) expected.push({ kind: "agent_decision", source: id, text: `${question} — agent fixture advisor ${label} chose "retain delivery ${label}" — Same delivery ${label}; rejected ${JSON.stringify(attributes.agent_resolution.rejected)}; proposal PROP-${label}, assessment EVD-${label}`.normalize("NFC") });
    }
    graph.next_sequences.DEC = order.length + 1;
    writeFileSync(graphPath, JSON.stringify(graph));
    const originalGraph = readFileSync(graphPath, "utf8");
    const eventPath = join(root, ".gdd/goals", goalId, "events.jsonl");
    const originalEvents = readFileSync(eventPath, "utf8");
    const status = gdd(root, ["status", "--goal", goalId]);
    assert.equal(status.ok, true, JSON.stringify(status));
    const list = status.before_you_accept;
    const ordered = [...expected.filter(entry => entry.kind === "decision"), ...expected.filter(entry => entry.kind === "agent_decision")];
    assert.deepEqual(list.entries.filter(entry => ["decision", "agent_decision"].includes(entry.kind)), ordered);
    assert.equal(list.digest, "sha256:" + createHash("sha256").update(JSON.stringify(["acceptance-presentation-v2", list.entries.map(entry => [entry.kind, entry.source, entry.text]), list.text])).digest("hex"));
    const ref = references(referenceRecords(goalJson(root, goalId), graph));
    let textPosition = -1;
    for (const entry of ordered) {
      const position = list.text.indexOf('- ' + ref(entry.source, goalId).normalize("NFC"), textPosition + 1);
      assert.ok(position > textPosition, entry.source);
      assert.ok(list.text.slice(position).split('\n')[0].includes(literalProse(entry.text)), entry.source);
      textPosition = position;
    }
    if (ordered.some(entry => entry.kind === "decision") && ordered.some(entry => entry.kind === "agent_decision")) assert.ok(list.text.indexOf("Decisions answered") < list.text.indexOf("Decisions the agent made"));
    assert.equal(readFileSync(graphPath, "utf8"), originalGraph, "status must not manufacture answers or reorder history");
    assert.equal(readFileSync(eventPath, "utf8"), originalEvents);
    if (!integration) return;

    const closed = gdd(root, ["goal", "close", "--goal", goalId, "--deviation", "retained close deviation"]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.deepEqual(closed.before_you_accept.entries.slice(0, ordered.length), ordered);
    assert.deepEqual(closed.before_you_accept.entries.map(entry => entry.kind), ["decision", "decision", "agent_decision", "agent_decision", "checkpoint", "deviation", "minor_finding", "note"]);
    assert.ok(closed.before_you_accept.entries.some(entry => entry.kind === "deviation" && entry.text === "retained close deviation"));
    assert.ok(closed.before_you_accept.entries.some(entry => entry.kind === "minor_finding" && entry.text.includes("retained minor")));
    assert.ok(closed.before_you_accept.entries.some(entry => entry.kind === "note" && entry.text === "retained reviewer note"));
    const projection = readFileSync(join(root, ".gdd/goals", goalId, "goal.md"), "utf8");
    assert.ok(projection.includes(closed.before_you_accept.text));
    assert.ok(projection.includes(closed.before_you_accept.digest));
    assert.deepEqual(gdd(root, ["status", "--goal", goalId]).before_you_accept, closed.before_you_accept);
    assert.equal(closed.before_you_accept.digest, "sha256:" + createHash("sha256").update(JSON.stringify(["acceptance-presentation-v2", closed.before_you_accept.entries.map(entry => [entry.kind, entry.source, entry.text]), closed.before_you_accept.text])).digest("hex"));
    const screen = goalDetailScreen({ ...status, status: "satisfied", before_you_accept: closed.before_you_accept });
    const section = screen.slice(screen.indexOf('class="before-accept"'), screen.indexOf("data-accept-goal"));
    assert.ok(section.includes(`data-before-you-accept="${closed.before_you_accept.digest}"`));
    assert.ok(screen.includes(`data-reviewed="${closed.before_you_accept.digest}"`));
    // The UI lays the list out as headings and rows; every line the controller
    // gave is still there, in its order, with its wording.
    let seen = 0;
    for (const line of closed.before_you_accept.text.split("\n").filter(line => line.trim())) {
      const shown = escapeHtml(line.replace(/^- /, "").replace(/ \((\d+)\):$/, ""));
      const found = section.indexOf(shown, seen);
      assert.ok(found >= 0, `UI dropped or reordered the canonical controller list at: ${line}`);
      seen = found;
    }
    const priorOrder = [...expected, ...closed.before_you_accept.entries.slice(ordered.length)];
    const priorDigest = "sha256:" + createHash("sha256").update(JSON.stringify(["acceptance-presentation-v2", priorOrder.map(entry => [entry.kind, entry.source, entry.text]), closed.before_you_accept.text])).digest("hex");
    const staleOrder = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Fixture person", "--reviewed", priorDigest]);
    assert.equal(staleOrder.code, "review_stale", JSON.stringify(staleOrder));
    assert.deepEqual(staleOrder.details.before_you_accept, closed.before_you_accept);
    assert.equal(gdd(root, ["finding", "add", "--why", "fixture finding whose blocking the test decides", "--goal", goalId, "--classification", "defect", "--non-blocking", "--affects", "SC-0001", "--summary", "retained later finding"]).ok, true);
    const staleList = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Fixture person", "--reviewed", closed.before_you_accept.digest]);
    assert.equal(staleList.code, "review_stale", JSON.stringify(staleList));
    const current = gdd(root, ["status", "--goal", goalId]).before_you_accept;
    assert.deepEqual(staleList.details.before_you_accept, current);
    assert.deepEqual(current.entries.slice(0, ordered.length), ordered);
    const accepted = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Fixture person", "--reviewed", current.digest]);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    assert.deepEqual(accepted.before_you_accept, current);
    assert.equal(events(root, goalId, "goal.accepted")[0].payload.reviewed, current.digest);
    assert.ok(readFileSync(eventPath, "utf8").startsWith(originalEvents), "historical events remain immutable");
    const after = graphJson(root, goalId);
    for (const id of ordered.map(entry => entry.source)) assert.deepEqual(after.nodes.find(node => node.id === id), graph.nodes.find(node => node.id === id));
  }

// verifies: B-67003c84, B-1d2d9ff1
test("Before you accept orders human before agent decisions for agent-first history and preserves digest-bound entries", () => roundBudgetCase1("agent-first", ["A1","A2","H1","H2"]));

// verifies: B-67003c84, B-1d2d9ff1
test("Before you accept orders human before agent decisions for human-first history and preserves digest-bound entries", () => roundBudgetCase1("human-first", ["H1","H2","A1","A2"]));

// verifies: B-67003c84, B-1d2d9ff1
test("Before you accept orders human before agent decisions for interleaved history and preserves digest-bound entries", () => roundBudgetCase1("interleaved", ["A2","H2","A1","H1"]));

// verifies: B-67003c84, B-1d2d9ff1
test("Before you accept orders human before agent decisions for unanswered history and preserves digest-bound entries", () => roundBudgetCase1("unanswered", ["U1","A1","S1","H1","U2","A2","H2"]));

// verifies: B-67003c84, B-1d2d9ff1
test("Before you accept orders human before agent decisions for human-only history and preserves digest-bound entries", () => roundBudgetCase1("human-only", ["H2","H1"]));

// verifies: B-67003c84, B-1d2d9ff1
test("Before you accept orders human before agent decisions for agent-only history and preserves digest-bound entries", () => roundBudgetCase1("agent-only", ["A2","A1"]));

// verifies: B-67003c84, B-1d2d9ff1
test("Before you accept orders human before agent decisions for empty history and preserves digest-bound entries", () => roundBudgetCase1("empty", []));

function roundBudgetCase2(surface) {
    const text = readFileSync(join(repoRoot, surface), "utf8").replace(/\s+/g, " ");
    assert.ok(text.includes(SHOW_WHOLE), surface);
  }

// verifies: B-67003c84
test(".gdd-controller/interfaces/commands/ro-run.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".gdd-controller/interfaces/commands/ro-run.md"));

// verifies: B-67003c84
test(".gdd-controller/controller/close-procedure.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".gdd-controller/controller/close-procedure.md"));

// verifies: B-67003c84
test(".claude/skills/ro-run/SKILL.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".claude/skills/ro-run/SKILL.md"));

// verifies: B-67003c84
test(".claude/commands/ro-run.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".claude/commands/ro-run.md"));

// verifies: B-67003c84
test(".codex/skills/ro-run/SKILL.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".codex/skills/ro-run/SKILL.md"));

// verifies: B-67003c84
test(".grok/skills/ro-run/SKILL.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".grok/skills/ro-run/SKILL.md"));

// verifies: B-67003c84
test(".pi/skills/ro-run/SKILL.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".pi/skills/ro-run/SKILL.md"));

// verifies: B-67003c84
test(".github/prompts/ro-run.prompt.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".github/prompts/ro-run.prompt.md"));

// verifies: B-67003c84
test("CLAUDE.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2("CLAUDE.md"));

// verifies: B-67003c84
test("AGENTS.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2("AGENTS.md"));

// verifies: B-67003c84
test(".github/copilot-instructions.md tells the agent to show Before you accept whole before asking anyone to accept", () => roundBudgetCase2(".github/copilot-instructions.md"));

// verifies: B-8af370aa, B-bf608c44
test("certify.sh asks for blocking failures only and minor findings under their heading; rule 14 carries the class rule", () => {
  const script = readFileSync(join(repoRoot, ".gdd-controller/scripts/certify.sh"), "utf8");
  assert.ok(script.includes("Mark a failure blocking only when it is an ordinary-use failure of the outcome, a loss of data, a security hole, or a silent wrong answer. Score that item NOT MET. Any other real defect is minor: score the item MET and list the defect under a heading reading exactly 'Minor findings (non-blocking)', one line each, naming the criterion, constraint or path, what is wrong, and one reproducing command. End VERDICT: FAIL only when at least one item is NOT MET."));
  const policy = readFileSync(join(repoRoot, ".gdd-controller/controller/code-quality-policy.md"), "utf8").replace(/\s+/g, " ");
  assert.ok(policy.includes("When a second finding names a root cause an earlier finding on this goal already named, stop patching. Tighten or replace the mechanism, or ask for the criterion to be narrowed."));
});

// verifies: B-27abf4e6, B-41da9943, B-31af6fc8
test("the round readers recognize their stated forms and read everything else as nothing, or as a FAIL when verdict lines disagree", () => {
  assert.equal(reviewerVerdict("x\n  VERDICT: PASS  \n"), "PASS");
  assert.equal(reviewerVerdict("VERDICT: FAIL"), "FAIL");
  assert.equal(reviewerVerdict("VERDICT: PASS\nlater\nVERDICT: FAIL\n"), "FAIL");
  for (const none of ["", "no verdict here", "VERDICT: PASS, mostly", "verdict: pass", "**VERDICT: PASS**", "VERDICT: MAYBE"]) {
    assert.equal(reviewerVerdict(none), null, none);
  }
  assert.deepEqual(notMetIds("**SC-0001** NOT MET\nCON-0004: NOT MET, and SC-0001 again\nSC-0002: MET\nWORK-0003 -- NOT  MET"), ["SC-0001", "CON-0004", "WORK-0003"]);
  assert.deepEqual(notMetIds("Outcome: NOT MET\nSC-1: NOT MET\nsc-0001 not met"), []);
  assert.deepEqual(minorFindings("## Minor finding (non-blocking)\n- misspelt, so nothing\nVERDICT: PASS"), []);
  assert.deepEqual(minorFindings("*minor findings (non-blocking)*\n- one\n(none)\n\nprose after a gap\n"), ["one"]);
  assert.deepEqual(reviewerNotes("Notes (non-blocking): inline note\n- two\nVERDICT: PASS"), ["inline note", "two"]);
});

// verifies: B-27abf4e6
test("after File the remainder as defects, goal close refuses on certification alone until a granted round passes, then closes", () => {
  const root = workspace();
  const kept = capture(root, "The probe exits zero.", "src/probe.mjs");
  const { goalId, defect } = defectGoal(root, "remainder-close", "lightweight", ["--preserves", kept]);
  reviewer(root, FAIL_REVIEW);
  failRound(root, goalId, { now: "2026-09-25T12:01:00Z" });
  failRound(root, goalId, { now: "2026-09-25T12:02:00Z" });
  const refused = historicalBudget(root, goalId);
  assert.equal(refused.code, "historical_budget", JSON.stringify(refused));
  const answered = gdd(root, ["decide", "answer", "--goal", goalId, "--node", refused.details.decision_id, "--choice", "File the remainder as defects", "--rounds", "1",
    "--rationale", "file the exit code case", "--approved-by", "Rodney Willis", "--defect", `${kept}|the probe exits 1 on a closed pipe`,
    "--amend-success", `SC-0001=the time is printed, leaving out ${kept}`, "--withdraw-preserves", kept], { now: "2026-09-25T12:04:00Z" });
  assert.equal(answered.ok, true, JSON.stringify(answered));
  gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"], { now: "2026-09-25T12:05:00Z" });
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"], { now: "2026-09-25T12:06:00Z" });
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"], { now: "2026-09-25T12:07:00Z" });
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "the probe printed the time"], { now: "2026-09-25T12:08:00Z" }).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect", "--statement", "The probe for remainder-close prints the time."], { now: "2026-09-25T12:09:00Z" }).ok, true);
  const early = gdd(root, ["goal", "close", "--goal", goalId], { now: "2026-09-25T12:10:00Z" });
  assert.equal(early.ok, false, JSON.stringify(early));
  const failing = gdd(root, ["status", "--goal", goalId], { now: "2026-09-25T12:10:30Z" }).failing.map((check) => check.id);
  assert.deepEqual(failing, ["certification_required"], "only the missing passing round holds the goal");
  reviewer(root, "SC-0001: MET\nVERDICT: PASS\n");
  const pass = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T12:11:00Z" });
  assert.equal(pass.ok, true, JSON.stringify(pass));
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass", "--basis", "verified",
    "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", pass.transcript_fingerprint, "--summary", "passed"], { now: "2026-09-25T12:12:00Z" }).ok, true);
  const closed = gdd(root, ["goal", "close", "--goal", goalId], { now: "2026-09-25T12:13:00Z" });
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-f0fa98ab
test("evidence record --kind certification refuses a verdict that differs from the receipt's, and any verdict against a receipt that carries none", () => {
  const root = workspace();
  const { goalId, defect } = defectGoal(root, "mismatch");
  // The gates that run ahead of certification need the goal's behavior delta once code changes.
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect", "--goal", goalId, "--statement", "The probe for mismatch prints the time."]).ok, true);
  const record = (run, verdict) => gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", verdict,
    ...(verdict === "pass" ? ["--basis", "verified"] : ["--repro-command", "node probe.mjs"]),
    "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "recorded"]);
  reviewer(root, FAIL_REVIEW);
  const failed = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  const passClaim = record(failed, "pass");
  assert.equal(passClaim.code, "verdict_mismatch", JSON.stringify(passClaim));
  reviewer(root, "SC-0001: MET\nI ran out of time.\n");
  changeCode(root, "the code changed after the failing report", defect);
  const silent =gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T12:01:00Z" });
  for (const verdict of ["pass", "fail"]) {
    const refused = record({transcript_fingerprint:silent.details.transcript_fingerprint}, verdict);
    assert.equal(silent.code, "certification_report_incomplete", JSON.stringify(silent));
    assert.equal(refused.code, "review_stale", `${verdict}: ${JSON.stringify(refused)}`);
  }
  reviewer(root, FAIL_REVIEW);
  changeCode(root, "the code changed after the silent report", defect);
  assert.equal(gdd(root, ["certify", "run", "--goal", goalId, "--correct-report", silent.details.transcript_fingerprint]).code, "certification_report_stale");
  const again = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T12:02:00Z" });
  assert.equal(record(again, "fail").ok, true);
});

/** A reviewer whose answer is byte-identical every run. */
function staticReviewer(root, stdout) {
  const path = fixtureToolPath(root, "static-reviewer.mjs");
  writeFileSync(path, `process.stdout.write(${JSON.stringify(stdout)});\n`);
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${path.replaceAll("\\", "/")}' {brief}`, { fail: /NOT MET|VERDICT: FAIL/.test(stdout), incomplete: /ran out of time/.test(stdout), failChecks: notMetIds(stdout) }), "--approved-by", "Rodney Willis"]).ok, true);
}

// verifies: B-41da9943, B-27abf4e6, B-31af6fc8
test("a reviewer answering byte-identical text every run still spends a round each time, for the goal and for a work item, and its minor findings are recorded per round", () => {
  // Each subject on a goal of its own: a work item first certified after the
  // goal's own budget was spent draws none of its own.
  for (const subject of [[], ["--work", "WORK-0001"]]) {
    const root = workspace();
    const { goalId } = defectGoal(root, `identical-${subject.length}`);
    gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"]);
    staticReviewer(root, `${FAIL_REVIEW}`);
    for (let index = 0; index < 2; index += 1) {
      const run = gdd(root, ["certify", "run", "--goal", goalId, ...subject, "--json"], { now: `2026-09-25T12:0${index}:00Z` });
      assert.equal(run.ok, true, JSON.stringify(run));
      assert.equal(run.answered_round, index + 1);
    }
    const refused = gdd(root, ["certify", "run", "--goal", goalId, ...subject, "--json"], { now: "2026-09-25T12:09:00Z" });
    assert.equal(refused.verdict, "FAIL", JSON.stringify(refused));
    assert.equal(refused.answered_round, 3);
    assert.equal(graphJson(root, goalId).nodes.some(node => node.attributes.round_budget), false);
  }
  const other = workspace();
  const minorGoal = defectGoal(other, "minor-repeat").goalId;
  staticReviewer(other, "SC-0001: MET\nMinor findings (non-blocking)\n- the time has no zone\nVERDICT: PASS\n");
  for (let index = 0; index < 3; index += 1) gdd(other, ["certify", "run", "--goal", minorGoal, "--json"], { now: `2026-09-25T12:0${index}:00Z` });
  assert.equal(events(other, minorGoal, "certification.answered").length, 3);
  assert.equal(graphJson(other, minorGoal).nodes.filter((node) => node.type === "finding").length, 3);
});

// verifies: B-27abf4e6, B-ae66fe4b
test("after narrowing or filing the remainder, a pass recorded before the answer does not let the goal close; a pass recorded after it does", () => {
  for (const choice of ["Narrow the criterion", "File the remainder as defects"]) {
    const root = workspace();
    const kept = capture(root, "The probe exits zero.", "src/probe.mjs");
    const { goalId, defect } = defectGoal(root, `old-pass-${choice.length}`);
    gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"]);
    gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
    gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
    gdd(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect", "--statement", "The probe prints the time."]);
    const record = (run, verdict, now) => gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", verdict,
      ...(verdict === "pass" ? ["--basis", "verified"] : ["--repro-command", "node probe.mjs"]),
      "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "recorded"], { now });
    reviewer(root, "SC-0001: MET\nVERDICT: PASS\n");
    const passed = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T12:00:00Z" });
    assert.equal(record(passed, "pass", "2026-09-25T12:00:00Z").ok, true);
    reviewer(root, FAIL_REVIEW);
    failRound(root, goalId, { now: "2026-09-25T12:01:00Z" });
    failRound(root, goalId, { now: "2026-09-25T12:02:00Z" });
    const spent = historicalBudget(root, goalId);
    const extra = choice === "Narrow the criterion"
      ? ["--amend-success", "SC-0001=the time is printed in UTC"]
      : ["--defect", `${kept}|the probe exits 1 on a closed pipe`, "--amend-success", `SC-0001=the time is printed, leaving out ${kept}`];
    const answered = gdd(root, ["decide", "answer", "--goal", goalId, "--node", spent.details.decision_id, "--choice", choice, "--rounds", "1",
      "--rationale", "narrow it", "--approved-by", "Rodney Willis", ...extra], { now: "2026-09-25T12:04:00Z" });
    assert.equal(answered.ok, true, JSON.stringify(answered));
    const mutation = events(root, goalId, 'decision.answered').at(-1);
    const expected = { id: mutation.id, timestamp: mutation.timestamp, ...mutation.payload };
    for (const args of [['status', '--full'], ['handoff', '--json']]) {
      const report = gdd(root, [...args, '--goal', goalId], { now: '2026-09-25T12:04:00Z' });
      assert.equal(report.ok, true, JSON.stringify(report));
      assert.deepEqual(report.decision_digest.criterion_changes.find(row => row.id === mutation.id), expected);
    }
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "printed"], { now: "2026-09-25T12:05:00Z" });
    const refused = gdd(root, ["goal", "close", "--goal", goalId], { now: "2026-09-25T12:06:00Z" });
    assert.equal(refused.code, "completion_not_satisfied", `${choice}: ${JSON.stringify(refused)}`);
    assert.ok(refused.details.failing.find(check=>check.id==="certification_required").errors.some(error=>error.includes("current effective certification failed")));
    reviewer(root, "SC-0001: MET\nVERDICT: PASS\n");
    const again = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T12:07:00Z" });
    assert.equal(record(again, "pass", "2026-09-25T12:07:00Z").ok, true);
    const closed = gdd(root, ["goal", "close", "--goal", goalId], { now: "2026-09-25T12:08:00Z" });
    assert.notEqual(closed.code, "pass_after_budget_required", JSON.stringify(closed));
  }
});

// verifies: B-41da9943, B-27abf4e6, B-31af6fc8

// verifies: B-27abf4e6
test("a pass answered before narrowing or filing the remainder, but recorded after it, does not let the goal or a work item close", () => {
  for (const subject of ["goal", "work"]) {
    const root = workspace();
    const { goalId, defect } = defectGoal(root, `late-${subject}`);
    gdd(root, ["work", "add", "--goal", goalId, "--title", "print it", "--satisfies", "SC-0001"]);
    gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
    gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
    gdd(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect", "--statement", "The probe prints the time."]);
    const target = subject === "goal" ? goalId : "WORK-0001";
    const on = subject === "goal" ? [] : ["--work", "WORK-0001"];
    const record = (run, now) => gdd(root, ["evidence", "record", "--goal", goalId, "--subject", target, "--kind", "certification", "--verdict", "pass", "--basis", "verified",
      "--producer", "agent", "--certifier", "fixture", "--transcript-fingerprint", run.transcript_fingerprint, "--summary", "recorded"], { now });
    reviewer(root, FAIL_REVIEW);
    for (const now of ["2026-09-25T12:01:00Z", "2026-09-25T12:02:00Z"]) assert.equal(gdd(root, ["certify", "run", "--goal", goalId, ...on, "--json"], { now }).ok, true);
    const spent = historicalBudget(root, goalId, target);
    // A person agrees round 1's only NOT MET was minor, so a round is free
    // again while the budget decision is still pending; a pass is answered
    // then, and only afterwards is the budget decision answered.
    const contest = gdd(root, ["decide", "request", "--goal", goalId, "--contest-round", "1", "--contest-item", "SC-0001", ...(subject === "work" ? ["--contest-subject", "WORK-0001"] : [])], { now: "2026-09-25T12:04:00Z" });
    assert.equal(contest.ok, true, JSON.stringify(contest));
    assert.equal(contest.routed, "person", JSON.stringify(contest));
    assert.equal(contest.next, undefined);
    assert.equal(gdd(root, ["decide", "answer", "--goal", goalId, "--node", contest.event.payload.node_id, "--choice", "The failure is minor",
      "--rationale", "cosmetic", "--approved-by", "Rodney Willis"], { now: "2026-09-25T12:05:00Z" }).ok, true);
    reviewer(root, "SC-0001: MET\nVERDICT: PASS\n");
    const early = gdd(root, ["certify", "run", "--goal", goalId, ...on, "--json"], { now: "2026-09-25T12:06:00Z" });
    assert.equal(early.verdict, "PASS", JSON.stringify(early));
    assert.equal(gdd(root, ["decide", "answer", "--goal", goalId, "--node", spent.details.decision_id, "--choice", "Narrow the criterion", "--rounds", "1",
      "--amend-success", "SC-0001=the time is printed in UTC", "--rationale", "narrow it", "--approved-by", "Rodney Willis"], { now: "2026-09-25T12:08:00Z" }).ok, true);
    // The early pass's receipt is still live; recording it now is after the answer, but it was answered before.
    const late = record(early, "2026-09-25T12:09:00Z");
    assert.equal(late.code, "review_stale", JSON.stringify(late));
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "printed"], { now: "2026-09-25T12:10:00Z" });
    const refused = gdd(root, ["goal", "close", "--goal", goalId], { now: "2026-09-25T12:11:00Z" });
    assert.equal(refused.code, "completion_not_satisfied", `${subject}: ${JSON.stringify(refused)}`);
    assert.ok(refused.details.failing.find(check=>check.id==="certification_required").errors.some(error=>error.includes("missing certification evidence")));
  }
});

// verifies: B-455236ae
test("goal accept --should-have-blocked stores the one note a fragment picks out, refuses a fragment matching none or several, and certify trial counts the cohort after the commit that brought it", () => {
  const root = workspace();
  const outside = gdd(root, ["certify", "trial"]);
  assert.equal(outside.code, "trial_boundary_unreadable", JSON.stringify(outside));
  // A goal created before the boundary commit is not in the cohort.
  const early = capture(root, "The probe for early prints nothing.", "src/probe.mjs", ["--defect", "it should print the time"]);
  assert.equal(gdd(root, ["goal", "start", "--title", "Early probe", "--outcome", "the probe prints the time", "--success", "the time is printed",
    "--slug", "early", ...FIXTURE_NONE, "--from-defect", early], { now: "2026-08-30T12:00:00Z" }).ok, true);
  cpSync(fileURLToPath(new URL("../", import.meta.url)), join(root, ".gdd-controller"), { recursive: true });
  git(root, "add", ".gdd-controller");
  const dated = spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "bring the controller"],
    { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "2026-09-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-09-01T00:00:00Z" } });
  assert.equal(dated.status, 0, dated.stderr);
  const boundary = git(root, "rev-parse", "HEAD").trim();

  const goalId = certifiedGoal(root, "trial", [
    "SC-0001: MET",
    "Notes (non-blocking)",
    "- the message could be clearer",
    "- the message could be shorter",
    "VERDICT: PASS",
  ].join("\n"));
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const reviewed = closed.before_you_accept.digest;
  const accept = (...fragments) => gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Rodney Willis", "--reviewed", reviewed,
    ...fragments.flatMap((fragment) => ["--should-have-blocked", fragment])]);
  assert.equal(accept("louder").code, "no_such_note");
  assert.equal(accept("the message could be").code, "ambiguous_note");
  assert.equal(accept("Clearer").code, "no_such_note", "letter case is kept");
  assert.equal(accept("  ").code, "invalid_value");
  assert.equal(accept("clearer", "be clearer").code, "invalid_value", "two fragments marking one note");
  assert.equal(goalJson(root, goalId).status, "satisfied", "a refused mark accepts nothing");
  const accepted = accept("clearer");
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const evidence = graphJson(root, goalId).nodes.find((node) => node.attributes?.kind === "certification");
  assert.deepEqual(events(root, goalId, "goal.accepted")[0].payload.should_have_blocked,
    [{ evidence_id: evidence.id, note: "the message could be clearer", fragment: "clearer" }]);

  const trial = spawnSync(process.execPath, fixtureControllerArgs([join(root, ".gdd-controller/gdd.mjs"), "--workspace", root, "certify", "trial"]), { encoding: "utf8" });
  const report = JSON.parse(trial.stdout);
  assert.equal(report.ok, true, trial.stdout);
  assert.equal(report.boundary.commit, boundary);
  assert.equal(report.boundary.committed_at, "2026-09-01T00:00:00Z");
  assert.equal(report.cohort_complete, false);
  assert.deepEqual(report.goals.map((goal) => goal.goal_id), [goalId]);
  assert.deepEqual(report.goals[0], {
    goal_id: goalId, created_at: goalJson(root, goalId).created_at, status: "accepted", rounds: 1, fail_rounds: 0, first_round_passed: true,
    evidence_rejected: 0, notes_listed: 2, notes_marked: 1,
  });
  assert.deepEqual(report.totals, { goals: 1, fail_rounds_per_goal: 0, first_round_passes: "1 of 1", evidence_rejected_per_goal: 0, notes_listed: 2, notes_marked: 1 });
  assert.deepEqual(report.baselines, { fail_rounds_per_goal: 1.4, first_round_passes: "7 of 17", evidence_rejected_per_goal: 1.9 });
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-455236ae
test("certify trial selects the earliest fifteen creation instants across whole seconds, fractions and offsets, breaking equal instants by goal id", (t) => {
  const root = workspace();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(fileURLToPath(new URL("../", import.meta.url)), join(root, ".gdd-controller"), { recursive: true });
  git(root, "add", ".gdd-controller");
  const dated = spawnSync("git", ["-C", root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "bring the controller"],
    { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "2026-09-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-09-01T00:00:00Z" } });
  assert.equal(dated.status, 0, dated.stderr);
  const defect = capture(root, "The trial probe prints nothing.", "src/probe.mjs", ["--defect", "it should print the time"]);
  const stamps = [
    "2026-09-01T00:00:00Z", // Exactly at the boundary: excluded.
    "2026-09-01T00:00:00.0000001Z", // After it, even below millisecond precision.
    ...Array.from({ length: 12 }, (_, i) => `2026-09-02T00:00:${String(i).padStart(2, "0")}Z`),
    "2026-09-02T00:00:12Z", // Fourteenth.
    "2026-09-02T00:00:12.1Z", // Fifteenth: tied spellings use the id.
    "2026-09-01T20:00:12.100-04:00", // Same instant, later id: excluded by the cap.
    "2026-09-02T00:00:12.1000001Z", // Later by less than a millisecond.
    "2026-09-02T00:00:12.5Z",
    "2026-09-01T00:00:00.001", // Missing zone: not a supported timestamp.
    "not-a-timestamp",
  ];
  const ids = stamps.map((created_at, i) => {
    const started = gdd(root, ["goal", "start", "--title", "Trial cohort probe", "--outcome", "the probe prints the time", "--success", "the time is printed",
      "--slug", `cohort-${String(i).padStart(2, "0")}`, ...FIXTURE_NONE, "--from-defect", defect]);
    assert.equal(started.ok, true, JSON.stringify(started));
    // Imported snapshots may retain any supported RFC 3339 spelling; --now normalizes them.
    const path = join(root, ".gdd/goals", started.goal_id, "goal.json");
    writeFileSync(path, JSON.stringify({ ...goalJson(root, started.goal_id), created_at }));
    return started.goal_id;
  });
  const before = ids.map(id => readFileSync(join(root, ".gdd/goals", id, "goal.json"), "utf8"));
  const trialRun = spawnSync(process.execPath, fixtureControllerArgs([join(root, ".gdd-controller/gdd.mjs"), "--workspace", root, "certify", "trial"]), { encoding: "utf8" });
  const trial = JSON.parse(trialRun.stdout);
  assert.equal(trial.ok, true, JSON.stringify(trial));
  assert.equal(trial.cohort_complete, true);
  assert.deepEqual(trial.goals.map(goal => goal.goal_id), ids.slice(1, 16));
  assert.deepEqual(trial.goals.map(goal => goal.created_at), stamps.slice(1, 16));
  assert.equal(trial.totals.goals, 15);
  assert.deepEqual(ids.map(id => readFileSync(join(root, ".gdd/goals", id, "goal.json"), "utf8")), before, "the report is read-only");
});

// verifies: B-df3289b9, B-1ede1e12
test("a closed goal keeps the preserved statement it closed on after the catalog is amended, the validator reports nothing for it, and goal.md says the catalog changed; a goal in flight is restated and its evidence goes stale", () => {
  const root = workspace();
  const kept = capture(root, "The probe writes its log to stderr.", "src/probe.mjs");
  const closedId = certifiedGoal(root, "kept", "SC-0001: MET\nCON-0001: MET\nVERDICT: PASS", ["--preserves", kept]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", closedId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "the log still reaches stderr"]).ok, true);
  const closed = gdd(root, ["goal", "close", "--goal", closedId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const { goalId: liveId } = defectGoal(root, "live", "lightweight", ["--preserves", kept]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", liveId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "the log still reaches stderr"]).ok, true);

  const amended = gdd(root, ["behavior", "amend", "--behavior", kept, "--statement", "The probe writes its log to stderr, one line per run."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(amended.reconciled.map((item) => item.goal_id), [liveId], "only the goal in flight is restated");
  assert.deepEqual(amended.not_notified, [{ goal_id: closedId, constraint_id: "CON-0001", status: "satisfied" }]);

  assert.equal(goalJson(root, closedId).constraints[0].statement, "The probe writes its log to stderr.");
  const document = readFileSync(join(root, ".gdd/goals", closedId, "goal.md"), "utf8");
  assert.match(document, /The probe writes its log to stderr\. \(CON-0001\).*The probe writes its log to stderr/);
  assert.ok(document.includes(`CON-0001 keeps the statement this goal held when it became satisfied; the catalog's statement of ${kept} has changed since.`), document);
  const validated = spawnSync(process.execPath, fixtureControllerArgs([fileURLToPath(new URL("./validate.mjs", import.meta.url)), "--process-root", fileURLToPath(new URL("../", import.meta.url)),
    "--workspace", root, "--ci", "--all", "--allow-empty"]), { encoding: "utf8" });
  const report = JSON.parse(validated.stdout);
  assert.deepEqual(report.behaviors.errors, []);
  assert.equal(report.goals.find((goal) => goal.goal_id === closedId).passed, true, validated.stdout);

  assert.equal(goalJson(root, liveId).constraints[0].statement, "The probe writes its log to stderr, one line per run.");
  const live = gdd(root, ["status", "--goal", liveId]);
  assert.ok(live.failing.find((check) => check.id === "constraint_evidence").errors.includes("CON-0001 lacks current passing evidence"), JSON.stringify(live.failing));
  assert.doesNotMatch(readFileSync(join(root, ".gdd/goals", liveId, "goal.md"), "utf8"), /has changed since/);
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-df3289b9, B-8918baba
test("behavior amend writes goal.amended only into the goal in flight and names the accepted goal it skipped under not_notified with its status", () => {
  const root = workspace();
  const kept = capture(root, "The probe writes its log to stderr.", "src/probe.mjs");
  const acceptedId = certifiedGoal(root, "finished", "SC-0001: MET\nCON-0001: MET\nVERDICT: PASS", ["--preserves", kept]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", acceptedId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "the log still reaches stderr"]).ok, true);
  assert.equal(gdd(root, ["goal", "close", "--goal", acceptedId]).ok, true);
  assert.equal(gdd(root, ["goal", "accept", "--goal", acceptedId, "--approved-by", "Rodney Willis"]).ok, true);
  const { goalId: liveId } = defectGoal(root, "inflight", "lightweight", ["--preserves", kept]);
  const acceptedEvents = readFileSync(join(root, ".gdd/goals", acceptedId, "events.jsonl"), "utf8");

  const amended = gdd(root, ["behavior", "amend", "--behavior", kept, "--statement", "The probe writes its log to stderr, one line per run."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(amended.reconciled, [{ goal_id: liveId, constraint_id: "CON-0001" }]);
  assert.deepEqual(amended.not_notified, [{ goal_id: acceptedId, constraint_id: "CON-0001", status: "accepted" }]);
  assert.equal(readFileSync(join(root, ".gdd/goals", acceptedId, "events.jsonl"), "utf8"), acceptedEvents, "the accepted goal's history gains no event");
  assert.equal(events(root, liveId, "goal.amended").at(-1).payload.behavior_id, kept);
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-8918baba
test("behavior amend writes goal.amended into every unfinished goal and names a cancelled and a migrated goal it skipped under not_notified with their statuses", () => {
  const root = workspace();
  const kept = capture(root, "The probe writes its log to stderr.", "src/probe.mjs");
  const { goalId: pausedId } = defectGoal(root, "paused", "lightweight", ["--preserves", kept]);
  assert.equal(gdd(root, ["goal", "pause", "--goal", pausedId]).ok, true);
  // No command parks a goal in these statuses without other side effects; the fan-out reads only goal.json's status.
  const unfinished = ["draft", "awaiting_human", "blocked"].map((status) => {
    const { goalId } = defectGoal(root, status.replace("_", "-"), "lightweight", ["--preserves", kept]);
    const path = join(root, ".gdd/goals", goalId, "goal.json");
    writeFileSync(path, JSON.stringify({ ...goalJson(root, goalId), status }, null, 2));
    return goalId;
  });
  const { goalId: cancelledId } = defectGoal(root, "cancelled", "lightweight", ["--preserves", kept]);
  assert.equal(gdd(root, ["goal", "cancel", "--goal", cancelledId, "--approved-by", "Rodney Willis"]).ok, true);
  const imported = gdd(root, ["goal", "start", "--legacy-source", "project/releases/release-9", "--approved-by", "Test Approver", "--legacy-status", "migrated", "--title", "legacy probe",
    "--slug", "migrated", "--outcome", "The legacy release is represented in canonical state", "--success", "Its history is readable", "--preserves", kept]);
  assert.equal(imported.ok, true, JSON.stringify(imported));
  const migratedId = imported.goal_id;
  assert.equal(goalJson(root, pausedId).status, "paused");
  assert.equal(goalJson(root, cancelledId).status, "cancelled");
  assert.equal(goalJson(root, migratedId).status, "migrated");
  const skippedEvents = [cancelledId, migratedId].map((id) => readFileSync(join(root, ".gdd/goals", id, "events.jsonl"), "utf8"));

  const amended = gdd(root, ["behavior", "amend", "--behavior", kept, "--statement", "The probe writes its log to stderr, one line per run."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  assert.deepEqual(amended.reconciled.map((row) => row.goal_id).sort(), [pausedId, ...unfinished].sort());
  for (const goalId of [pausedId, ...unfinished]) {
    assert.equal(events(root, goalId, "goal.amended").at(-1)?.payload.behavior_id, kept, goalId);
    assert.equal(goalJson(root, goalId).constraints[0].statement, "The probe writes its log to stderr, one line per run.", goalId);
  }
  assert.deepEqual([...amended.not_notified].sort((a, b) => a.status.localeCompare(b.status)), [
    { goal_id: cancelledId, constraint_id: "CON-0001", status: "cancelled" },
    { goal_id: migratedId, constraint_id: "CON-0001", status: "migrated" },
  ]);
  assert.equal(events(root, pausedId, "goal.amended").at(-1).payload.behavior_id, kept);
  assert.equal(goalJson(root, pausedId).constraints[0].statement, "The probe writes its log to stderr, one line per run.");
  assert.deepEqual([cancelledId, migratedId].map((id) => readFileSync(join(root, ".gdd/goals", id, "events.jsonl"), "utf8")), skippedEvents, "a skipped goal's history gains no event");
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-df3289b9
test("a closed goal is judged on the preserved wording it closed on: an amend merged in from a worktree where the goal was still in flight leaves its evidence current, and an unrecognized record of that wording falls back to the wording now", () => {
  const root = workspace();
  const kept = capture(root, "The probe writes its log to stderr.", "src/probe.mjs");
  const goalId = certifiedGoal(root, "merged", "SC-0001: MET\nCON-0001: MET\nVERDICT: PASS", ["--preserves", kept]);
  assert.equal(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "CON-0001", "--kind", "test", "--verdict", "pass", "--summary", "the log still reaches stderr"]).ok, true);
  const commit = (message) => {
    git(root, "add", "-A");
    git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", message);
  };
  commit("ready to close");
  const trunk = git(root, "rev-parse", "--abbrev-ref", "HEAD").trim();
  git(root, "branch", "amend");

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(events(root, goalId, "goal.satisfied")[0].payload.preserved_statements,
    [{ constraint_id: "CON-0001", behavior_id: kept, statement: "The probe writes its log to stderr." }]);
  commit("close the goal");

  // The other worktree branched before the close: there the goal is in flight, so amend restates it.
  git(root, "checkout", "-q", "amend");
  const amended = gdd(root, ["behavior", "amend", "--behavior", kept, "--statement", "The probe writes its log to stderr, one line per run."]);
  assert.deepEqual(amended.reconciled.map((item) => item.goal_id), [goalId], JSON.stringify(amended));
  commit("amend the kept behavior");
  git(root, "checkout", "-q", trunk);
  // The overlapping hunks (the appended events, updated_at, goal.md) keep the close; the restatement merges in.
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "-X", "ours", "--no-edit", "amend");
  assert.equal(goalJson(root, goalId).status, "satisfied");
  assert.equal(goalJson(root, goalId).constraints[0].statement, "The probe writes its log to stderr, one line per run.", "the merge carried the restatement");

  const constraintCheck = () => gdd(root, ["audit", "--goal", goalId]).goals[0].checks.find((check) => check.id === "constraint_evidence");
  assert.deepEqual(constraintCheck(), { id: "constraint_evidence", applicable: true, passed: true, errors: [] });
  const validated = spawnSync(process.execPath, fixtureControllerArgs([fileURLToPath(new URL("./validate.mjs", import.meta.url)), "--process-root", fileURLToPath(new URL("../", import.meta.url)),
    "--workspace", root, "--ci", "--all", "--allow-empty"]), { encoding: "utf8" });
  assert.equal(JSON.parse(validated.stdout).goals.find((goal) => goal.goal_id === goalId).passed, true, validated.stdout);

  // A record of the closed-on wording in any other form is not read; the constraint is judged on its wording now.
  const eventsPath = join(root, ".gdd/goals", goalId, "events.jsonl");
  const original = readFileSync(eventsPath, "utf8");
  const rewrite = (preserved) => writeFileSync(eventsPath, original.trim().split("\n").map((line) => {
    const event = JSON.parse(line);
    if (event.type === "goal.satisfied") event.payload.preserved_statements = preserved;
    return JSON.stringify(event);
  }).join("\n") + "\n");
  const valid = { constraint_id: "CON-0001", behavior_id: kept, statement: "The probe writes its log to stderr." };
  for (const preserved of ["The probe writes its log to stderr.", { "CON-0001": "The probe writes its log to stderr." }, [{ constraint_id: "CON-0001" }],
    [{ constraint_id: "CON-0001", statement: 7 }], [null],
    [{ constraint_id: valid.constraint_id, statement: valid.statement }],
    ...[7, null, [], "", "B-invalid", "B-00000000"].map((behavior_id) => [{ ...valid, behavior_id }]),
    ...[7, null, [], "", "CON-1", "CON-9999"].map((constraint_id) => [{ ...valid, constraint_id }]),
    ...[7, null, [], {}].map((statement) => [{ ...valid, statement }]),
    [{ ...valid, extra: "unsupported" }], [[valid]], [valid, valid]]) {
    rewrite(preserved);
    const audited = gdd(root, ["audit", "--goal", goalId]);
    assert.equal(audited.goals[0].passed, false, JSON.stringify(preserved));
    assert.deepEqual(audited.goals[0].checks.find((check) => check.id === "constraint_evidence").errors,
      ["CON-0001 lacks current passing evidence"], JSON.stringify(preserved));
    assert.equal(readFileSync(eventsPath, "utf8").includes(JSON.stringify(preserved)), true, "audit leaves historical input unchanged");
  }
  rewrite([null, valid]);
  assert.deepEqual(constraintCheck().errors, [], "an unrelated malformed entry does not discard a valid preservation");
  const mergedGoal = goalJson(root, goalId);
  const goalPath = join(root, ".gdd/goals", goalId, "goal.json");
  for (const status of ["accepted", "active", "cancelled", "migrated"]) {
    writeFileSync(goalPath, JSON.stringify({ ...mergedGoal, status }));
    assert.equal(closedOnStatements({ ...mergedGoal, status }, events(root, goalId, "goal.satisfied")).size,
      status === "accepted" ? 1 : 0, status);
    if (["accepted", "active"].includes(status)) {
      assert.deepEqual(constraintCheck().errors, status === "accepted" ? [] : ["CON-0001 lacks current passing evidence"], status);
    } else {
      assert.equal(constraintCheck().applicable, false, status);
    }
  }
  writeFileSync(goalPath, JSON.stringify(mergedGoal));
  const closedEvent = events(root, goalId, "goal.satisfied")[0];
  writeFileSync(eventsPath, original + JSON.stringify({ ...closedEvent, id: "EVT-999999", operation_id: "latest-close-fixture", payload: {} }) + "\n");
  assert.deepEqual(constraintCheck().errors, ["CON-0001 lacks current passing evidence"], "the latest close has no preservation; older records cannot supply it");
  rmSync(root, { recursive: true, force: true });
});

// verifies: B-27abf4e6

// verifies: B-27abf4e6

// verifies: B-27abf4e6

// verifies: B-27abf4e6

// verifies: B-27abf4e6

// verifies: B-27abf4e6

for (const [risk, budget] of [["lightweight", 2], ["medium", 3], ["high", 5]]) {
  const cap = budget * 3;
  // verifies: B-ea2306b3
  test(`on a ${risk} goal, rounds past the ${budget}-round budget are not stopped; the ${cap}th FAIL round is the hard cap, and certify run then refuses round_cap_reached and pauses for a person`, () => {
    const root = workspace();
    const { goalId } = defectGoal(root, `cap-${risk}`, risk);
    reviewer(root, FAIL_REVIEW);
    for (let index = 0; index < cap; index += 1) failRound(root, goalId, { now: `2026-09-25T12:${String(index).padStart(2, "0")}:00Z` });
    assert.equal(calls(root), cap, "below the cap no round stops");
    const refused = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T13:30:00Z" });
    assert.equal(refused.code, "round_cap_reached", JSON.stringify(refused));
    assert.equal(calls(root), cap, "no reviewer is invoked at the cap");
    assert.equal(refused.details.used, cap);
    assert.equal(refused.details.hard_cap, cap);
    assert.equal(goalJson(root, goalId).status, "awaiting_human");
    const decision = graphJson(root, goalId).nodes.find((node) => node.id === refused.details.decision_id);
    assert.deepEqual(decision.attributes.options, ["Narrow the criterion", "File the remainder as defects", "Continue"]);
    const again = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T13:31:00Z" });
    assert.equal(again.code, "round_cap_reached", JSON.stringify(again));
    assert.equal(again.details.decision_id, decision.id, "a pending decision is named again, not raised twice");
    assert.equal(calls(root), cap, "no reviewer is invoked while the decision is pending");
    assert.equal(graphJson(root, goalId).nodes.filter((node) => node.attributes?.round_cap).length, 1);
    const answered = gdd(root, ["decide", "answer", "--goal", goalId, "--node", decision.id, "--choice", "Continue", "--rounds", "1",
      "--rationale", "one more try", "--approved-by", "Rodney Willis"]);
    assert.equal(answered.ok, true, JSON.stringify(answered));
    failRound(root, goalId, { now: "2026-09-25T13:32:00Z" });
    assert.equal(gdd(root, ["certify", "run", "--goal", goalId, "--json"], { now: "2026-09-25T13:33:00Z" }).code, "round_cap_reached");
  });
}
