// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { withPath } from "./fakegit-fixture.mjs";
import { controller, fixture, fake, git, gdd, setLadder, calls, events, SESSION_WRITER, ledgerRecords, mockAgyBody } from "./run-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repositoryRevision } from "../lib/testruns.mjs";

// verifies: B-aa788c33, B-e90af5b0, B-b65aa9ac
test("explicit plan advisor dry-run works without a goal, refuses mixed subjects and preserves unrelated goals", () => {
  const f = fixture({ codex: "echo should-not-run" });
  setLadder(f, "advisor", ["codex plan-model high"]);
  const plan = ".gdd/plans/review.md";
  writeFileSync(join(f.root, plan), "Plan: Review\n===========\n> Status: Specifying\n\n## Concept\nA person sees the time.\n\n## Workflows\nRun the time command.\n\n## Specifications\nThe output shows the time.\n");
  const before = events(f);
  const dry = gdd(f, ["run", "--role", "advisor", "--plan", plan, "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.subject, plan);
  assert.equal(dry.goal_id, undefined);
  assert.deepEqual(calls(f), []);
  assert.deepEqual(events(f), before);
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", plan, "--goal", f.goalId]).code, "both_subjects_given");
  assert.equal(gdd(f, ["run", "--role", "coder", "--plan", plan]).code, "invalid_value");
  rmSync(join(f.root, ".gdd/context.json"));
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", plan, "--dry-run"]).ok, true);
  rmSync(join(f.root, ".gdd/goals"), { recursive: true });
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", plan, "--dry-run"]).code, "session_time_unknown");
});

const PLAN_CHECKS = ["origin_scope", "outcome_fulfillment", "repository_claims", "acceptance_observability", "input_contracts", "behavior_promises", "downstream_ambiguities"];
const PLAN_SUBJECT = ".gdd/plans/review.md";
const PLAN_NEED = "A person sees the time.";
const PLAN_REVIEWER = { provider: "codex", model: "plan-model", reasoning: "high" };

function planFixture(bodies = { codex: 'cat "$GDD_REPORT_FILE"' }) {
  const f = fixture(bodies);
  writeFileSync(join(f.root, PLAN_SUBJECT), `Plan: Review\n===========\n> Status: Specifying\n\n## Concept\n${PLAN_NEED}\n\n## Workflows\nRun the time command.\n\n## Specifications\nThe output shows the time.\n`);
  setLadder(f, "advisor", ["codex plan-model high", "claude fallback-model high"]);
  return f;
}

function planReport(overrides = {}) {
  return { schema_version: "1.0", subject: PLAN_SUBJECT, reviewed_content: "Time display plan and scope", origin: { kind: "need", statement: PLAN_NEED }, reviewer: PLAN_REVIEWER,
    checks: PLAN_CHECKS.map((id) => ({ id, status: "checked", summary: `Reviewed ${id}` })), findings: [], prior_findings: [], complete: true, ...overrides };
}

function planFinding(id = "F1", classification = "readiness") {
  return { id, classification, affected: ["Specifications"], explanation: "Timezone is not defined", evidence: ["The output clause omits timezone"], suggestion: "Specify timezone or ask the person" };
}

function reportFile(f, report) {
  const path = join(f.root, "report.txt");
  writeFileSync(path, `GDD_PLAN_REVIEW_BEGIN\n${typeof report === "string" ? report : JSON.stringify(report)}\nGDD_PLAN_REVIEW_END\n`);
  return { GDD_REPORT_FILE: path };
}

// verifies: B-e90af5b0, B-945a9ac6, B-5e54199d
test("plan advisor catalog sources exclude comments and fenced or indented examples", () => {
  const f = planFixture();
  const path = join(f.root, PLAN_SUBJECT);
  const base = readFileSync(path, "utf8");
  for (const example of [
    "<!-- O-deadbeef and B-deadbeef -->",
    "<!--\nO-deadbeef and B-deadbeef\n-->",
    "```text\nO-deadbeef and B-deadbeef\n```",
    "~~~text\nO-deadbeef and B-deadbeef\n~~~",
    "    O-deadbeef and B-deadbeef",
  ]) {
    writeFileSync(path, `${base}\n${example}\n`);
    const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport()));
    assert.equal(result.status, "complete", JSON.stringify(result));
    assert.equal(result.review.ready, true);
    assert.deepEqual(result.review.diagnostics, []);
  }
});

// verifies: B-e90af5b0, B-945a9ac6, B-5e54199d
test("plan advisor catalog sources recognize visible comment-split references and diagnose missing records", () => {
  const f = planFixture();
  const path = join(f.root, PLAN_SUBJECT);
  const base = readFileSync(path, "utf8");
  const outcome = gdd(f, ["area", "propose", "--name", "Clock"]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(gdd(f, ["area", "confirm", "--area", outcome.area_id, "--approved-by", "tester"]).ok, true);
  const proposed = gdd(f, ["outcome", "propose", "--area", outcome.area_id, "--statement", "A person sees the time with the UTC offset.", "--standing"]);
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  const captured = gdd(f, ["behavior", "capture", "--statement", "The clock displays the UTC offset.", "--supports", proposed.outcome_id, "--applies-to", "src/clock.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  for (const comment of ["<!--note-->", "<!--\nnote\n-->"]) {
    const split = (id) => `${id.slice(0, 6)}${comment}${id.slice(6)}`;
    writeFileSync(path, `${base}\n### Outcome delta\n- **Deliver** — ${split(proposed.outcome_id)}\n### Behavior delta\n- **Keep** — ${split(captured.behavior_id)}\n`);
    let result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport()));
    assert.equal(result.status, "complete", JSON.stringify(result));
    assert.match(calls(f).at(-1), /A person sees the time with the UTC offset/);
    assert.match(calls(f).at(-1), /The clock displays the UTC offset/);
    writeFileSync(path, `${base}\n### Outcome delta\n- **Deliver** — ${split("O-deadbeef")}\n### Behavior delta\n- **Keep** — ${split("B-deadbeef")}\n`);
    result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport()));
    assert.equal(result.status, "incomplete", JSON.stringify(result));
    assert.equal(result.review.ready, false);
    for (const id of ["O-deadbeef", "B-deadbeef"]) assert.ok(result.review.diagnostics.some((reason) => reason.includes(`source_unavailable: ${id}:`)), JSON.stringify(result));
  }
});

// verifies: B-e90af5b0, B-945a9ac6, B-5e54199d
test("plan advisor catalog sources resolve outcome fragments and diagnose unavailable fragments", () => {
  const f = planFixture();
  const path = join(f.root, PLAN_SUBJECT);
  const base = readFileSync(path, "utf8");
  const area = gdd(f, ["area", "propose", "--name", "Clock"]);
  assert.equal(area.ok, true, JSON.stringify(area));
  assert.equal(gdd(f, ["area", "confirm", "--area", area.area_id, "--approved-by", "tester"]).ok, true);
  const outcome = gdd(f, ["outcome", "propose", "--area", area.area_id, "--statement", "A person sees the time with the UTC offset.", "--standing"]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  for (let length = 4; length <= 8; length++) {
    const id = outcome.outcome_id.slice(0, length + 2);
    writeFileSync(path, `${base}\n### Outcome delta\n- **Deliver** — ${id} and ${outcome.outcome_id}\n`);
    let result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport()));
    assert.equal(result.status, "complete", JSON.stringify(result));
    const prompt = calls(f).at(-1);
    assert.match(prompt, /A person sees the time with the UTC offset/);
    assert.equal(prompt.split('"statement": "A person sees the time with the UTC offset."').length - 1, 1);
    const absent = `O-${"0".repeat(length)}`;
    writeFileSync(path, `${base}\n### Outcome delta\n- **Deliver** — ${absent}\n`);
    result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport()));
    assert.equal(result.status, "incomplete", JSON.stringify(result));
    assert.equal(result.review.ready, false);
    assert.ok(result.review.diagnostics.some((reason) => reason.includes(`source_unavailable: ${absent}:`)), JSON.stringify(result));
  }
});

// verifies: B-e90af5b0, B-945a9ac6, B-5e54199d
test("plan advisor catalog sources retain paragraph and list continuation references", () => {
  const f = planFixture();
  const path = join(f.root, PLAN_SUBJECT);
  const base = readFileSync(path, "utf8");
  const area = gdd(f, ["area", "propose", "--name", "Clock"]);
  assert.equal(gdd(f, ["area", "confirm", "--area", area.area_id, "--approved-by", "tester"]).ok, true);
  const outcome = gdd(f, ["outcome", "propose", "--area", area.area_id, "--statement", "A person sees the time with the UTC offset.", "--standing"]);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const behavior = gdd(f, ["behavior", "capture", "--statement", "The clock displays the UTC offset.", "--supports", outcome.outcome_id, "--applies-to", "src/clock.mjs"]);
  assert.equal(behavior.ok, true, JSON.stringify(behavior));
  for (const [kind, id, statement, bucket] of [
    ["Outcome", outcome.outcome_id, "A person sees the time with the UTC offset.", "Deliver"],
    ["Behavior", behavior.behavior_id, "The clock displays the UTC offset.", "Keep"],
  ]) {
    for (const layout of [
      (ref) => `Required catalog intent:\n    ${ref}`,
      (ref) => `- Required catalog intent:\n    ${ref}`,
      (ref) => `Required catalog intent:\n\t${ref}`,
      (ref) => `### ${kind} delta\n\n**${bucket}** — required catalog intent.\n\n- Required rule:\n    ${ref}`,
      (ref) => `1. Required catalog intent:\n\n    ${ref}`,
      (ref) => `- Required catalog intent:\n  - Nested rule:\n      ${ref}`,
      (ref) => `Required catalog intent:\n<!-- hidden note -->\n    ${ref}`,
    ]) {
      writeFileSync(path, `${base}\n${layout(id)}\n`);
      let result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport()));
      assert.equal(result.status, "complete", JSON.stringify(result));
      assert.ok(calls(f).at(-1).includes(statement), layout(id));
      const missing = `${id.slice(0, 2)}deadbeef`;
      writeFileSync(path, `${base}\n${layout(missing)}\n`);
      result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport()));
      assert.equal(result.status, "incomplete", layout(missing));
      assert.equal(result.review.ready, false);
      assert.ok(result.review.diagnostics.some((reason) => reason.includes(`source_unavailable: ${missing}:`)), JSON.stringify(result));
    }
  }
});

// verifies: B-21d3241c
test("every role opens with its mapped one-job sentence", () => {
  const map = readFileSync(new URL("../controller/one-job.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const role of ["tasker", "coder", "planner", "advisor", "certifier"]) {
    const sentence = map.split("\n").find(line => line.startsWith(`- **${role}:** `))?.split(":** ")[1];
    assert.ok(sentence, `${role} must have a mapped sentence`);
    const instructions = readFileSync(new URL(`../controller/roles/${role}.md`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    assert.equal(instructions.split("\n\n")[1], sentence, `${role} must open with its exact mapped sentence`);
  }
});

// verifies: B-26ab1999, B-945a9ac6, B-9eb0f797, B-33a37252
test("plan review retains the mapped advisor one-job sentence, protocol and reports without goal mutations", () => {
  const map = readFileSync(new URL("../controller/one-job.md", import.meta.url), "utf8");
  const sentence = map.match(/^- \*\*advisor:\*\* (.+)$/m)[1];
  for (const findings of [[], [planFinding()]]) {
    const f = planFixture({ codex: 'cat "$GDD_REPORT_FILE"; exit 7', claude: 'echo unexpected-fallback' });
    const before = events(f);
    const goal = readFileSync(join(f.root, ".gdd/goals", f.goalId, "goal.json"));
    const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport({ findings })));
    assert.equal(result.status, "complete", JSON.stringify(result));
    assert.equal(result.review.ready, findings.length === 0);
    assert.equal(result.exit_status, 7);
    assert.equal(result.tried.length, 1);
    assert.deepEqual(result.review.findings, findings);
    assert.deepEqual(events(f), before);
    assert.deepEqual(readFileSync(join(f.root, ".gdd/goals", f.goalId, "goal.json")), goal);
    assert.match(result.stdout_path, /^\.gdd\/runs\/plans\/review\//);
    assert.equal(existsSync(join(f.root, ".gdd/certification")), false);
    assert.match(calls(f)[0], /origin_scope/);
    assert.match(calls(f)[0], /Drafter identity: unknown/);
    const brief = readFileSync(join(f.root, result.stdout_path, "..", "brief-1-codex.md"), "utf8");
    assert.ok(brief.includes(`\n\n${sentence}\n\n`), "plan brief must carry the exact mapped advisor one-job sentence");
    assert.match(brief, /Read and report only; do not repair the draft or run goal work, evidence, finding or certification commands/);
    assert.match(brief, /Return exactly one JSON object between whole-line GDD_PLAN_REVIEW_BEGIN and GDD_PLAN_REVIEW_END markers/);
    assert.match(brief, /Do not assert implementation PASS or FAIL/);
  }
});

// verifies: B-26ab1999, B-945a9ac6
test("only transport failures fall through; attempted invalid or partial plan reports and empty zero exits stop", () => {
  const malformed = planReport(); malformed.checks[0].status = "unknown";
  for (const output of ["", "unframed prose", "GDD_PLAN_REVIEW_BEGIN\n{}\n", `GDD_PLAN_REVIEW_BEGIN\n${JSON.stringify(malformed)}\nGDD_PLAN_REVIEW_END\n`]) {
    const f = planFixture({ codex: 'cat "$GDD_REPORT_FILE"', claude: "echo unexpected" });
    const path = join(f.root, "out.txt"); writeFileSync(path, output);
    const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], { GDD_REPORT_FILE: path });
    assert.equal(result.status, "incomplete", JSON.stringify(result));
    assert.equal(result.review.ready, false);
    assert.equal(result.tried.length, 1);
  }
  const f = planFixture({ codex: "exit 7", claude: 'cat "$GDD_REPORT_FILE"' });
  const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport({ reviewer: { provider: "claude", model: "fallback-model", reasoning: "high" } })));
  assert.equal(result.status, "complete", JSON.stringify(result));
  assert.equal(result.rung.provider, "claude");
  assert.equal(result.tried.length, 2);
  setLadder(f, "advisor", ["codex plan-model high"]);
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT]).status, "unavailable");
});

// verifies: B-aa788c33, B-e90af5b0
test("plan invalid flags, lifecycle, sections and recheck context refuse before writes or launch", () => {
  const f = planFixture();
  for (const args of [["--node", "SC-0001"], ["--timeout", "0"], ["--round", "0"], ["--round", "9007199254740992"], ["--recheck", "absent.json"]]) {
    const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT, ...args]);
    assert.equal(result.ok, false, JSON.stringify(result));
  }
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", "absent"]).code, "unknown_plan");
  const text = readFileSync(join(f.root, PLAN_SUBJECT), "utf8");
  writeFileSync(join(f.root, PLAN_SUBJECT), text.replace("The output shows the time.", "_Not drafted yet"));
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT]).code, "plan_not_drafted");
  writeFileSync(join(f.root, PLAN_SUBJECT), text.replace("> Status: Specifying", "> Status: Specifying\n> Disposition: Parked"));
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT]).code, "plan_not_alive");
  assert.deepEqual(calls(f), []);
  assert.equal(existsSync(join(f.root, ".gdd/runs")), false);
});

// verifies: B-26ab1999, B-945a9ac6
test("plan reports refuse closed-form violations and preserve partial valid findings without resolutions", async () => {
  const { parsePlanReview } = await import("../lib/run.mjs");
  const binding = { subject: PLAN_SUBJECT, origin: { kind: "need", statement: PLAN_NEED }, reviewer: PLAN_REVIEWER };
  const framed = (value) => `GDD_PLAN_REVIEW_BEGIN\n${typeof value === "string" ? value : JSON.stringify(value)}\nGDD_PLAN_REVIEW_END`;
  assert.equal(parsePlanReview(framed(planReport()), binding).status, "complete");
  const invalid = [planReport({ extra: true }), planReport({ subject: "other" }), planReport({ origin: { kind: "other" } }), planReport({ reviewer: { ...PLAN_REVIEWER, model: "other" } }), planReport({ checks: [] }), planReport({ complete: false }), planReport({ findings: [planFinding(), planFinding()] }), planReport({ findings: [{ ...planFinding(), classification: "other" }] }), planReport({ findings: [{ ...planFinding(), extra: true }] })];
  for (const report of invalid) assert.equal(parsePlanReview(framed(report), binding).status, "incomplete", JSON.stringify(report));
  const duplicate = JSON.stringify(planReport()).replace('"kind":"need"', '"kind":"need","kind":"need"');
  for (const text of [framed(duplicate), framed(planReport()) + "\n" + framed(planReport()), framed(JSON.stringify(planReport()) + " {}"), "{}"]) assert.equal(parsePlanReview(text, binding).status, "incomplete");
  const partial = parsePlanReview(framed(planReport({ complete: false, findings: [planFinding()] })), binding);
  assert.deepEqual(partial.findings, [planFinding()]);
  assert.deepEqual(partial.prior_findings, []);
});

// verifies: B-26ab1999, B-945a9ac6
test("plan rechecks carry the whole inventory, require dispositions and preserve readiness through replacement chains", async () => {
  const { validatePlanReview, planReviewContext } = await import("../lib/run.mjs");
  const binding = { subject: PLAN_SUBJECT, origin: { kind: "need", statement: PLAN_NEED }, reviewer: PLAN_REVIEWER };
  const initial = planReport({ findings: [planFinding()] });
  const row = (finding, disposition, target = null) => ({ id: finding.id, finding, disposition, explanation: "Checked repair against time display requirement", evidence: ["Specified timezone verified"], superseded_by: target });
  const resolved = planReport({ prior_findings: [row(planFinding(), "resolved")] });
  assert.equal(validatePlanReview(resolved, { ...binding, prior: initial }).ready, true);
  assert.equal(validatePlanReview(planReport(), { ...binding, prior: initial }).status, "incomplete");
  const replacement = planFinding("F2", "advisory");
  const replaced = planReport({ findings: [replacement], prior_findings: [row(planFinding(), "superseded", "F2")] });
  assert.equal(validatePlanReview(replaced, { ...binding, prior: initial }).ready, false);
  const next = planReport({ prior_findings: [row(planFinding(), "superseded", "F2"), row(replacement, "resolved")] });
  assert.equal(validatePlanReview(next, { ...binding, prior: replaced }).ready, true);
  for (const target of ["missing", "F1"]) assert.equal(validatePlanReview(planReport({ prior_findings: [row(planFinding(), "superseded", target)] }), { ...binding, prior: initial }).status, "incomplete");
  const cycle = planReport({ prior_findings: [row(planFinding(), "superseded", "F2"), row(replacement, "superseded", "F1")] });
  assert.equal(validatePlanReview(cycle, { ...binding, prior: replaced }).status, "incomplete");
  const context = { schema_version: "1.0", subject: PLAN_SUBJECT, prior_report_utf8: JSON.stringify(next), repairs: [] };
  assert.equal(planReviewContext(JSON.stringify(context), binding).prior.prior_findings.length, 2);
  assert.throws(() => planReviewContext(JSON.stringify({ ...context, subject: "other" }), binding), /context/);
  assert.throws(() => planReviewContext(JSON.stringify({ ...context, repairs: [{ finding_id: "unknown", summary: "repair", affected: ["Specifications"] }] }), binding), /repair/);
});

// verifies: B-76e1f2f8
test("plan recheck history admits an earlier revision of the same idea and refuses every other origin change", async () => {
  const { validatePlanReview, planReviewContext } = await import("../lib/run.mjs");
  const idea = (revision, idea_id = "IDEA-2026-10-select-blocks") => ({ kind: "idea", idea_id, revision });
  const prior = (origin) => planReport({ origin, findings: [planFinding()] });
  const context = (report, subject = PLAN_SUBJECT) => JSON.stringify({ schema_version: "1.0", subject, prior_report_utf8: JSON.stringify(report), repairs: [] });
  for (const [then, now] of [[3, 5], [3, 4], [3, 3]]) {
    const report = prior(idea(then));
    const text = context(report);
    const admitted = planReviewContext(text, { subject: PLAN_SUBJECT, origin: idea(now) });
    assert.deepEqual(admitted.prior, report, `${then}->${now}`);
    assert.equal(admitted.prior.origin.revision, then);
  }
  for (const [label, report, origin, subject] of [
    ["future historical revision", prior(idea(6)), idea(5), PLAN_SUBJECT],
    ["different idea", prior(idea(3, "IDEA-2026-10-other")), idea(5), PLAN_SUBJECT],
    ["different root kind", prior({ kind: "need", statement: PLAN_NEED }), idea(5), PLAN_SUBJECT],
    ["idea to need", prior(idea(3)), { kind: "need", statement: PLAN_NEED }, PLAN_SUBJECT],
    ["zero revision", prior(idea(0)), idea(5), PLAN_SUBJECT],
    ["negative revision", prior(idea(-1)), idea(5), PLAN_SUBJECT],
    ["fractional revision", prior(idea(2.5)), idea(5), PLAN_SUBJECT],
    ["invalid current revision", prior(idea(3)), idea(0), PLAN_SUBJECT],
    ["different subject", { ...prior(idea(3)), subject: ".gdd/plans/other.md" }, idea(5), PLAN_SUBJECT],
    ["different context subject", prior(idea(3)), idea(5), ".gdd/plans/other.md"],
    ["invalid report", { ...prior(idea(3)), complete: false }, idea(5), PLAN_SUBJECT],
  ]) assert.throws(() => planReviewContext(context(report, subject), { subject: PLAN_SUBJECT, origin }), /context/, label);
  // A new answering report is bound to the current origin exactly, never a historical one.
  const historical = prior(idea(3));
  const answered = (origin, rows) => planReport({ origin, prior_findings: rows });
  const row = (finding) => ({ id: finding.id, finding, disposition: "resolved", explanation: "Checked repair against time display requirement", evidence: ["Specified timezone verified"], superseded_by: null });
  const binding = { subject: PLAN_SUBJECT, origin: idea(5), reviewer: PLAN_REVIEWER, prior: historical };
  assert.equal(validatePlanReview(answered(idea(5), [row(planFinding())]), binding).ready, true);
  for (const stale of [idea(3), idea(4)]) assert.deepEqual(validatePlanReview(answered(stale, [row(planFinding())]), binding).diagnostics, ["origin_mismatch"]);
  assert.match(validatePlanReview(answered(idea(5), []), binding).diagnostics.join(), /omitted_prior_finding: F1/);
  assert.match(validatePlanReview(answered(idea(5), [row({ ...planFinding(), explanation: "Altered" })]), binding).diagnostics.join(), /changed_or_unknown_prior: F1/);
});

// verifies: B-76e1f2f8
test("an idea-rooted recheck reaches the reviewer with the unchanged historical report and the current origin", () => {
  const f = planFixture();
  const captured = gdd(f, ["idea", "capture", "--title", "Select editor blocks", "--need", "A person selects text across editor blocks."]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  for (const risk of ["first", "second", "third", "fourth"]) assert.equal(gdd(f, ["idea", "refine", "--idea", captured.idea_id, "--risk", `${risk} risk`]).ok, true);
  const current = { kind: "idea", idea_id: captured.idea_id, revision: 5 };
  writeFileSync(join(f.root, PLAN_SUBJECT), `Plan: Review\n===========\n> Status: Specifying\n> Idea: ${captured.idea_id}\n\n## Concept\n${PLAN_NEED}\n\n## Workflows\nRun the time command.\n\n## Specifications\nThe output shows the time.\n`);
  const historical = planReport({ origin: { ...current, revision: 3 }, findings: [planFinding()] });
  const priorText = JSON.stringify(historical);
  writeFileSync(join(f.root, "context.json"), JSON.stringify({ schema_version: "1.0", subject: PLAN_SUBJECT, prior_report_utf8: priorText, repairs: [{ finding_id: "F1", summary: "Named timezone", affected: ["Specifications"] }] }));
  const report = planReport({ origin: current, prior_findings: [{ id: "F1", finding: planFinding(), disposition: "resolved", explanation: "The repair explicitly defines timezone", evidence: ["Specifications names timezone"], superseded_by: null }] });
  const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT, "--recheck", "context.json"], reportFile(f, report));
  assert.equal(result.review?.status, "complete", JSON.stringify(result));
  assert.equal(calls(f).length, 1);
  const brief = readdirSync(join(f.root, result.stdout_path, "..")).filter((name) => name.startsWith("brief-")).map((name) => readFileSync(join(f.root, result.stdout_path, "..", name), "utf8")).join("\n");
  assert.ok(brief.includes(`Origin: ${JSON.stringify(current)}`), brief);
  assert.ok(brief.includes('"revision": 3'), brief);
  assert.equal(JSON.parse(readFileSync(join(f.root, "context.json"), "utf8")).prior_report_utf8, priorText);
  const stale = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT, "--recheck", "context.json"], reportFile(f, { ...report, origin: historical.origin }));
  assert.equal(stale.review?.status, "incomplete", JSON.stringify(stale));
  assert.ok(stale.review.diagnostics.includes("origin_mismatch"));
});

// verifies: B-aa788c33, B-e90af5b0
test("goal dispatch selects the active goal implicitly and names its absence", () => {
  const f = fixture({ codex: "echo done" });
  setLadder(f, "coder", ["codex goal-model high"]);
  const result = gdd(f, ["run", "--role", "coder", "--dry-run"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.goal_id, f.goalId);
  rmSync(join(f.root, ".gdd/context.json"), { force: true });
  assert.equal(gdd(f, ["run", "--role", "coder", "--dry-run"]).code, "no_active_goal");
});

// verifies: B-e90af5b0, B-945a9ac6
test("explicit plan recheck binds repairs and retained findings into a complete focused report", () => {
  const f = planFixture();
  const prior = planReport({ findings: [planFinding()] });
  const context = { schema_version: "1.0", subject: PLAN_SUBJECT, prior_report_utf8: JSON.stringify(prior), repairs: [{ finding_id: "F1", summary: "Named timezone", affected: ["Specifications"] }] };
  writeFileSync(join(f.root, "context.json"), JSON.stringify(context));
  const report = planReport({ prior_findings: [{ id: "F1", finding: planFinding(), disposition: "resolved", explanation: "The repair explicitly defines timezone", evidence: ["Specifications names timezone"], superseded_by: null }] });
  const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT, "--recheck", "context.json"], reportFile(f, report));
  assert.equal(result.review.ready, true, JSON.stringify(result));
  assert.match(calls(f)[0], /Named timezone/);
  assert.match(calls(f)[0], /Timezone is not defined/);
  const before = calls(f).length;
  writeFileSync(join(f.root, "context.json"), JSON.stringify(context).replace('"subject":', '"subject":"wrong","subject":'));
  assert.equal(gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT, "--recheck", "context.json"]).code, "review_context_invalid");
  assert.equal(calls(f).length, before);
});

// verifies: B-945a9ac6
test("invalid UTF-8 cannot establish a complete plan report or valid recheck context", async () => {
  const { parsePlanReview, planReviewContext } = await import("../lib/run.mjs");
  const binding = { subject: PLAN_SUBJECT, origin: { kind: "need", statement: PLAN_NEED }, reviewer: PLAN_REVIEWER };
  const bytes = Buffer.concat([Buffer.from("GDD_PLAN_REVIEW_BEGIN\n"), Buffer.from([0xff]), Buffer.from("\nGDD_PLAN_REVIEW_END")]);
  assert.equal(parsePlanReview(bytes, binding).status, "incomplete");
  assert.throws(() => planReviewContext(Buffer.from([0xff]), binding), /context/);
});

// verifies: B-e90af5b0, B-351761cb
test("plan hosted usage is attributed to its plan ledger without goal run events", () => {
  const f = planFixture({ claude: 'node "$GDD_SESSION_WRITER"; cat "$GDD_REPORT_FILE"' });
  setLadder(f, "advisor", ["claude probe-model high"]);
  const writer = join(f.root, "write-session.mjs"); writeFileSync(writer, SESSION_WRITER);
  const sessions = join(f.root, "claude-sessions"); mkdirSync(sessions);
  const env = { ...reportFile(f, planReport({ reviewer: { provider: "claude", model: "probe-model", reasoning: "high" } })), GDD_SESSION_WRITER: writer, GDD_TEST_WS: f.root, GDD_CLAUDE_SESSION_ROOT: sessions, GDD_SESSION_MODE: "claude" };
  const before = events(f);
  const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], env);
  assert.equal(result.status, "complete", JSON.stringify(result));
  const [usage] = ledgerRecords(f.root);
  assert.deepEqual(usage.subject, { kind: "plan", id: "review" });
  assert.equal(usage.role, "advisor");
  assert.deepEqual(events(f), before);
});

// verifies: B-e90af5b0, B-945a9ac6
test("unavailable plan origin or all unreachable rungs returns named reasons without launch or writes", () => {
  const f = planFixture();
  const text = readFileSync(join(f.root, PLAN_SUBJECT), "utf8");
  writeFileSync(join(f.root, PLAN_SUBJECT), text.replace("> Status: Specifying", "> Status: Specifying\n> Idea: IDEA-2026-10-absent"));
  const absent = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT]);
  assert.equal(absent.status, "unavailable", JSON.stringify(absent));
  assert.match(absent.review.diagnostics.join(" "), /absent/);
  writeFileSync(join(f.root, PLAN_SUBJECT), text);
  setLadder(f, "advisor", ["grok absent-model high"]);
  const none = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT]);
  assert.equal(none.status, "unavailable", JSON.stringify(none));
  assert.equal(none.tried.length, 1);
  assert.deepEqual(calls(f), []);
  assert.equal(existsSync(join(f.root, ".gdd/runs")), false);
});

// This harness plays the instruction-driven drafter, not a new controller gate.
// Human messages below are simulated scenario inputs, not repository approvals.
// Provider replies are controlled recheck fixtures; actual advisor judgment is
// retained separately in docs/reviews/2026-10-work0005-plan-advisor.md.
// verifies: B-d61d1e62, B-945a9ac6
test("plan specification workflow persists two automatic repairs, returns the third, and accepts individual human continuations", () => {
  const f = planFixture({ codex: 'cat "$GDD_REPORT_FILE"', claude: "echo must-not-skip-to-another-family" });
  const planPath = join(f.root, PLAN_SUBJECT);
  const seed = readFileSync(new URL("fixtures/plan-advisor/combined-deficiency.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  writeFileSync(planPath, seed);
  const obligations = [
    { ...planFinding("OFFSET"), explanation: "Output contract omits the UTC offset required by Concept", suggestion: "Add the UTC offset to the output contract" },
    { ...planFinding("OFFSET-ACCEPTANCE"), explanation: "Exact acceptance output omits the required offset", suggestion: "Correct the observable expected output" },
    { ...planFinding("LATENCY"), explanation: "Responds quickly has no observable bound", suggestion: "Use the confirmed 500 millisecond bound" },
  ];
  let result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], reportFile(f, planReport({ origin: { kind: "need", statement: seed.split("## Concept\n")[1].split("\n\n## Workflows")[0].trim() }, findings: obligations })));
  assert.equal(result.review.status, "complete", JSON.stringify(result));
  assert.equal(result.review.findings.length, 3);
  const history = [{ cycle: 0, initiator: "initial review", status: result.status, remaining: result.review.unresolved_readiness,
    drafter: "scenario drafter", reviewer: result.rung, scope: "offline time display specifications", origin: result.origin,
    diversity: "Controlled providers; no independent model judgment is claimed", findings: result.review.findings }];
  writeFileSync(planPath, `${seed}\n### Review record\n${JSON.stringify(history)}\n`);
  const current = () => JSON.parse(readFileSync(planPath, "utf8").split("### Review record\n")[1].trim());
  // Resuming the same drafting request rereads its durable plan record.
  const cycle = (repair, humanRequest = null, incomplete = false) => {
    const record = current();
    if (!humanRequest && (record.filter((row) => row.initiator === "automatic").length >= 2 || record.some((row) => row.status !== "complete"))) {
      return { returned: true, draft: readFileSync(planPath, "utf8"), remaining: result.review.unresolved_readiness, diagnostics: result.review.diagnostics };
    }
    const prior = result.review.report;
    const number = record.length;
    record.push({ cycle: number, initiator: humanRequest ?? "automatic", status: "dispatched", repair });
    let text = readFileSync(planPath, "utf8").split("### Review record\n")[0];
    if (number === 1) text = text.replace("HH:mm:ss, a newline", "HH:mm:ss followed by a space and UTC offset ±HH:mm, a newline");
    if (number === 2) text = text.replace("03:04:05\\n", "03:04:05 +00:00\\n");
    if (number === 3) text = text.replace("The command responds quickly.", "The command exits within 500 milliseconds of invocation.");
    writeFileSync(planPath, `${text}### Review record\n${JSON.stringify(record)}\n`);
    const context = join(f.root, `cycle-${number}.json`);
    writeFileSync(context, JSON.stringify({ schema_version: "1.0", subject: PLAN_SUBJECT, prior_report_utf8: JSON.stringify(prior), repairs: repair ? [{ finding_id: repair, summary: `Applied repair ${number}`, affected: ["Specifications"] }] : [] }));
    const checked = planReport({ origin: prior.origin, findings: [], complete: !incomplete, prior_findings: obligations.map((finding, i) => ({ id: finding.id, finding, disposition: i < number ? "resolved" : "unresolved", explanation: i < number ? "Checked corrected contract and acceptance requirement" : "Requirement still needs its stated repair", evidence: [i < number ? "Current specification contains the repaired clause" : "Current specification retains the deficient clause"], superseded_by: null })) });
    if (incomplete) checked.prior_findings.pop(); // omission of previously resolved LATENCY must still refuse
    const reply = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT, "--recheck", context], reportFile(f, checked));
    assert.equal(reply.tried.length, 1);
    record.at(-1).status = reply.status;
    record.at(-1).remaining = reply.review.unresolved_readiness;
    record.at(-1).diagnostics = reply.review.diagnostics;
    record.at(-1).reviewer = reply.rung;
    record.at(-1).dispositions = reply.review.prior_findings;
    record.at(-1).ready = reply.review.ready;
    writeFileSync(planPath, `${text}### Review record\n${JSON.stringify(record)}\n`);
    result = reply;
    return reply;
  };
  assert.equal(cycle("OFFSET").review.ready, false);
  assert.equal(cycle("OFFSET-ACCEPTANCE").review.ready, false);
  assert.deepEqual(result.review.unresolved_readiness, ["LATENCY"]);
  const launches = calls(f).length;
  const stopped = cycle("LATENCY");
  assert.equal(stopped.returned, true);
  assert.deepEqual(stopped.remaining, ["LATENCY"]);
  assert.match(stopped.draft, /responds quickly/);
  writeFileSync(planPath, readFileSync(planPath, "utf8").replace("No diagrams:", "Unreviewed editorial edit. No diagrams:"));
  for (let i = 0; i < 2; i++) assert.equal(gdd(f, ["plan", "specify", "--plan", PLAN_SUBJECT]).ok, true);
  assert.equal(current().filter((row) => row.initiator === "automatic").length, 2);
  assert.equal(cycle("LATENCY").returned, true);
  assert.equal(calls(f).length, launches);
  assert.equal(cycle("LATENCY", "Scenario person: please perform the third repair and recheck").review.ready, true);
  assert.equal(cycle(null, "Scenario person: please recheck the later edit").review.ready, true);
  assert.equal(current().length, 5); // no lifetime cap; each extra cycle had its own request
  assert.equal(cycle(null).returned, true);
  const incomplete = cycle(null, "Scenario person: please assess this new edit", true);
  assert.equal(incomplete.status, "incomplete");
  assert.equal(incomplete.review.ready, false);
  const beforeRetry = calls(f).length;
  const returned = cycle(null);
  assert.equal(returned.returned, true);
  assert.match(returned.diagnostics.join(" "), /review_not_complete/);
  assert.match(returned.diagnostics.join(" "), /omitted_prior_finding: LATENCY/);
  assert.equal(calls(f).length, beforeRetry); // incomplete attempts have no automatic retry budget
  assert.equal(current().at(-1).status, "incomplete");
});

// verifies: B-d61d1e62, B-945a9ac6
test("seeded combined-deficiency actual advisor assessment reports outcome omission and ambiguous acceptance together", async () => {
  const { validatePlanReview } = await import("../lib/run.mjs");
  const record = JSON.parse(readFileSync(new URL("fixtures/plan-advisor/actual-assessment.json", import.meta.url), "utf8"));
  const report = record.report;
  const seed = readFileSync(new URL("fixtures/plan-advisor/combined-deficiency.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(report.origin.statement, seed.split("## Concept\n")[1].split("\n\n## Workflows")[0].trim());
  const assessed = validatePlanReview(report, { subject: PLAN_SUBJECT, origin: report.origin, reviewer: record.answering_rung });
  assert.equal(record.status, "complete");
  assert.equal(assessed.status, "complete");
  assert.equal(assessed.ready, false);
  assert.deepEqual(record.answering_rung, record.configured_ladder[0]);
  assert.equal(record.tried.length, 1);
  const omitted = report.findings.find((finding) => finding.classification === "readiness" && /exclude.*UTC offset/.test(finding.explanation));
  const ambiguous = report.findings.find((finding) => finding.classification === "readiness" && /500.*millisecond/.test(finding.explanation) && finding.evidence.some((fact) => /responds quickly/i.test(fact)));
  assert.ok(omitted, "actual advisor reported omitted outcome requirement");
  assert.ok(ambiguous, "same actual assessment reported ambiguous acceptance criterion");
  assert.notEqual(omitted.id, ambiguous.id);
  // Replay validates the retained live assessment; it does not launch a model
  // or pretend that today's deterministic test performs independent judgment.
});

// verifies: B-b7618055
test("finished run output is sealed, so it leaves the checkout clean while edited, added and product files stay dirty", () => {
  const f = fixture({ claude: "echo done; echo note >&2" });
  setLadder(f, "advisor", ["claude some-model high"]);
  git(f.root, "add", "-A");
  git(f.root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "fixture");
  const clean = (label) => assert.equal(repositoryRevision(f.root, true).dirty, false, label);
  const dirty = (label) => assert.equal(repositoryRevision(f.root, true).dirty, true, label);
  const result = gdd(f, ["run", "--role", "advisor", "--goal", f.goalId]);
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  rmSync(f.log); // The fake provider's own call log is fixture output, not the controller's.
  const runDir = join(f.root, result.stdout_path, "..");
  assert.deepEqual(readdirSync(runDir).sort(), ["1-claude.stderr", "1-claude.stdout", "brief.md"]);
  clean("an advisor run's brief, stdout and stderr");
  assert.equal(repositoryRevision(f.root).dirty, true, "a whole-suite check still sees the run output");
  const stdout = join(f.root, result.stdout_path);
  writeFileSync(stdout, "edited\n");
  dirty("edited run stdout");
  writeFileSync(stdout, "done\n");
  clean("restored run stdout");
  for (const name of ["extra.txt", "nested/extra.txt"]) {
    mkdirSync(join(runDir, "nested"), { recursive: true });
    writeFileSync(join(runDir, name), "added\n");
    dirty(`unsealed ${name} in the run directory`);
    rmSync(join(runDir, "nested"), { recursive: true, force: true });
    rmSync(join(runDir, "extra.txt"), { force: true });
    clean(`without ${name}`);
  }
  const unsealedRun = join(f.root, ".gdd/runs", f.goalId, "20261002T120000Z-coder");
  mkdirSync(unsealedRun, { recursive: true });
  writeFileSync(join(unsealedRun, "1-claude.stdout"), "done\n");
  dirty("a run directory the controller never sealed");
  rmSync(unsealedRun, { recursive: true });
  writeFileSync(join(f.root, "product.mjs"), "export const changed = true;\n");
  dirty("product change beside the run output");
  rmSync(join(f.root, "product.mjs"));
  clean("product change removed");
});

// verifies: B-b7618055
test("a finished plan advisor run's output is sealed and leaves the checkout clean", () => {
  const f = planFixture();
  const env = reportFile(f, planReport());
  git(f.root, "add", "-A");
  git(f.root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "fixture");
  const result = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], env);
  assert.equal(result.status, "complete", JSON.stringify(result));
  assert.match(result.stdout_path, /^\.gdd\/runs\/plans\/review\//);
  rmSync(f.log); // The fake provider's own call log is fixture output, not the controller's.
  const status = spawnSync("git", ["-C", f.root, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" }).stdout;
  const unrelated = status.split("\n").filter((line) => line && !line.includes(".gdd/runs/") && !line.includes(".gdd/usage/") && !line.includes(".gdd/sessions/"));
  assert.deepEqual(unrelated, [], status);
  assert.equal(repositoryRevision(f.root, true).dirty, false, status);
  writeFileSync(join(f.root, result.stdout_path), "edited\n");
  assert.equal(repositoryRevision(f.root, true).dirty, true, "edited plan run output");
});

// verifies: B-26ab1999
test("plan advisor delivers >162 KB plan briefs without argv overflow on dry-run and across codex, claude, gemini and correction retries", async () => {
  const { walkLadder } = await import("../lib/run.mjs");
  const { fileURLToPath } = await import("node:url");
  const probeBody = [
    'const fs = require("node:fs");',
    'const kind = process.argv[2];',
    'const args = process.argv.slice(3);',
    'const maxArg = args.reduce((m, a) => Math.max(m, Buffer.byteLength(a, "utf8")), 0);',
    'const totalArgv = args.reduce((s, a) => s + Buffer.byteLength(a, "utf8"), 0);',
    'const stdin = fs.readFileSync(0, "utf8");',
    'const log = JSON.parse(fs.existsSync(process.env.GDD_PLAN_PROBE) ? fs.readFileSync(process.env.GDD_PLAN_PROBE, "utf8") : "[]");',
    'log.push({ kind, args, maxArg, totalArgv, stdinLen: Buffer.byteLength(stdin, "utf8"), stdinHasSpec: stdin.includes("SPEC-SENTINEL-165KB"), promptEnvLen: Buffer.byteLength(process.env.GDD_RUN_PROMPT || "", "utf8") });',
    'fs.writeFileSync(process.env.GDD_PLAN_PROBE, JSON.stringify(log));',
    'if (process.env.GDD_FAIL_FIRST === "1" && log.length === 1) { process.stdout.write("unframed attempt 1\\n"); }',
    'else { process.stdout.write(fs.readFileSync(process.env.GDD_REPORT_FILE, "utf8")); }',
  ].join("\n");
  const probe = (kind) => `node "$GDD_PROBE_SCRIPT" ${kind} "$@"`;
  const specBlock = `SPEC-SENTINEL-165KB ${"Specify endpoint validation and bounds. ".repeat(4400)}\n`;
  assert.ok(Buffer.byteLength(specBlock, "utf8") > 165000);
  for (const [provider, rung] of [["codex", "codex plan-model high"], ["claude", "claude plan-model high"], ["agy", "gemini gemini-4-neon-high high"]]) {
    const aux = provider === "agy" ? fixtureDir("gdd-plan-agy-165k-") : null;
    const f = planFixture({ [provider]: provider === "agy" ? mockAgyBody(aux) : probe(provider) });
    const probeScriptPath = join(f.root, "plan-probe.cjs");
    writeFileSync(probeScriptPath, probeBody);
    const text = readFileSync(join(f.root, PLAN_SUBJECT), "utf8");
    writeFileSync(join(f.root, PLAN_SUBJECT), `${text}\n${specBlock}`);
    setLadder(f, "advisor", [rung]);
    const dry = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT, "--dry-run"]);
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.ok(Buffer.byteLength(dry.command_line, "utf8") < 4096, `${provider} dry-run len=${dry.command_line.length}`);
    const probePath = join(f.root, "plan-probe.json");
    const reviewer = { provider: provider === "agy" ? "gemini" : provider, model: provider === "agy" ? "gemini-4-neon-high" : "plan-model", reasoning: "high" };
    const env = {
      ...reportFile(f, planReport({ reviewer })),
      GDD_PLAN_PROBE: probePath,
      GDD_PROBE_SCRIPT: probeScriptPath,
      ...(provider === "agy" ? { GDD_MOCK_AGY_PROBE_OUT: probePath, GDD_MOCK_AGY_USE_REPORT_FILE: "1" } : {}),
    };
    const res = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT], env);
    assert.equal(res.status, "complete", JSON.stringify(res));
    if (provider === "agy") {
      const entry = JSON.parse(readFileSync(probePath, "utf8"));
      assert.ok(entry.totalArgv < 4096, `agy totalArgv=${entry.totalArgv}`);
      assert.ok(entry.maxArg < 1024, `agy maxArg=${entry.maxArg}`);
      assert.ok(entry.promptEnvLen < 1024, `agy envLen=${entry.promptEnvLen}`);
      assert.ok(Buffer.byteLength(entry.promptText, "utf8") > 165000 && entry.promptText.includes("SPEC-SENTINEL-165KB"), "agy ACP stdin JSON-RPC missing >165 KB plan brief");
      assert.doesNotMatch(entry.promptText, /Run marker:/);
      continue;
    }
    const entries = JSON.parse(readFileSync(probePath, "utf8"));
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.ok(entry.totalArgv < 4096, `${provider} totalArgv=${entry.totalArgv}`);
    assert.ok(entry.maxArg < 1024, `${provider} maxArg=${entry.maxArg}`);
    assert.ok(entry.promptEnvLen < 1024, `${provider} envLen=${entry.promptEnvLen}`);
    assert.ok(entry.stdinLen > 165000 && entry.stdinHasSpec, `${provider} missing stdin brief`);
  }
  // Direct walkLadder correction-round retry also delivers >165 KB brief + correction via brief file without argv overflow.
  const retryFixture = planFixture({ codex: probe("codex") });
  const retryScriptPath = join(retryFixture.root, "plan-probe.cjs");
  writeFileSync(retryScriptPath, probeBody);
  const retryProbe = join(retryFixture.root, "retry-probe.json");
  const retryDir = join(retryFixture.root, ".gdd/runs/retry-165kb");
  let attemptCount = 0;
  const walked = walkLadder({
    processRoot: fileURLToPath(new URL("../", import.meta.url)),
    workspace: retryFixture.root,
    rungs: [{ provider: "codex", model: "plan-model", reasoning: "high", reachable: true }],
    sandbox: "read-only",
    prompt: specBlock,
    timeout: null,
    dir: retryDir,
    env: withPath({ ...process.env, HOME: retryFixture.home, ...reportFile(retryFixture, planReport()), GDD_PLAN_PROBE: retryProbe, GDD_PROBE_SCRIPT: retryScriptPath, GDD_FAIL_FIRST: "1" }, `${retryFixture.bin}${delimiter}${process.env.PATH}`),
    validate: () => { attemptCount += 1; return attemptCount === 1 ? { diagnostics: ["unframed"] } : null; },
  });
  assert.ok(walked.answered, JSON.stringify(walked));
  const retryEntries = JSON.parse(readFileSync(retryProbe, "utf8"));
  assert.equal(retryEntries.length, 2);
  for (const entry of retryEntries) {
    assert.ok(entry.totalArgv < 4096, `retry totalArgv=${entry.totalArgv}`);
    assert.ok(entry.stdinLen > 165000 && entry.stdinHasSpec);
  }
});

// verifies: B-3e73074f
test("planRunBrief, plan-policy.md, and rendered ro-plan surfaces forbid pre-close post-close release criteria", async () => {
  const { planRunBrief } = await import("../lib/run.mjs");
  const { renderSurfaces } = await import("../lib/surfaces.mjs");
  const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
  const brief = planRunBrief({
    plan: { name: ".gdd/plans/sample.md", text: "Plan: Sample\n===\n> Status: Specifying\n\n## Concept\nNeed.\n\n## Workflows\nFlow.\n\n## Specifications\nSpec.\n" },
    origin: { kind: "need", statement: "Need." },
    sources: {},
    context: null,
    rung: { provider: "codex", model: "plan-model", reasoning: "high" },
  });
  for (const cmd of ["release verify", "release ready", "release land", "release deploy"]) {
    assert.ok(brief.includes(cmd), `planRunBrief missing ${cmd}`);
  }
  assert.match(brief, /acceptance_observability/);
  assert.match(brief, /readiness/i);
  const policy = readFileSync(join(processRoot, "controller/plan-policy.md"), "utf8");
  for (const cmd of ["release verify", "release ready", "release land", "release deploy"]) {
    assert.ok(policy.includes(cmd), `plan-policy.md missing ${cmd}`);
  }
  assert.match(policy, /post_close_criteria_risk/);
  const surfaces = Object.entries(renderSurfaces(processRoot)).filter(([path]) => /\/ro-plan(?:\/|\.)/.test(path) && !path.endsWith(".yaml"));
  assert.ok(surfaces.length >= 5);
  for (const [path, body] of surfaces) {
    for (const cmd of ["release verify", "release ready", "release land", "release deploy"]) {
      assert.ok(body.includes(cmd), `${path} missing ${cmd}`);
    }
    assert.ok(body.includes("post_close_criteria_risk"), `${path} missing post_close_criteria_risk`);
  }
});

// verifies: B-68498174
test("readAcceptanceCriteriaLines and plan commands emit non-blocking post_close_criteria_risk warnings while respecting exemptions and Rule 17", async () => {
  const { readAcceptanceCriteriaLines } = await import("../lib/plans.mjs");
  // Rule 17: empty/absent subsection, fenced blocks, HTML comments, and non-list prose return [] cleanly.
  assert.deepEqual(readAcceptanceCriteriaLines("Plan: Empty\n===\n> Status: Planning\n\n## Concept\nX\n"), []);
  assert.deepEqual(readAcceptanceCriteriaLines([
    "Plan: Commented",
    "===",
    "> Status: Specifying",
    "",
    "## Concept",
    "X",
    "",
    "## Workflows",
    "Y",
    "",
    "## Specifications",
    "### Acceptance criteria",
    "Plain prose mentioning release verify without a list marker.",
    "<!-- - Run gdd release verify before closing -->",
    "```bash",
    "- Run gdd release deploy before closing",
    "```",
  ].join("\n")), []);

  const f = fixture({ codex: "echo done" });
  // Ensure repository is outcome-enabled so plan emit/to-goal can run cleanly with --technical
  // 1. Stream plan: plan specify & plan emit (single + --all) detect slice criteria and exempt qualifiers
  const streamPlan = ".gdd/plans/stream-risk.md";
  const streamText = [
    "Plan: Stream Risk",
    "=================",
    "> Status: Planning",
    "",
    "## Concept",
    "Detect risky criteria.",
    "",
    "## Workflows",
    "Run plan commands.",
    "",
    "## Specifications",
    "### Input forms",
    "- **criteria** — lines — accepts: list items — because: check — otherwise: warn",
    "",
    "**Departs from the obvious**",
    "- None.",
    "",
    "### Work",
    "- **Do slice 1** — implement — src/s1.mjs — slice 1",
    "- **Do slice 2** — implement — src/s2.mjs — slice 2",
    "",
    "### Acceptance criteria",
    "**Slice 1: First**",
    "Outcome: First outcome holds",
    "1. Run `gdd release verify` on the batch before closing",
    "2. Refuses `release verify` in a fixture test suite without touching real state",
    "",
    "**Slice 2: Second**",
    "Outcome: Second outcome holds",
    "1. Execute `gdd release deploy` after `goal close` (post-close) or in a dry-run validator",
    "2. Ship via `gdd release land` right away",
    "",
    "### Behavior delta",
    "Partition.",
    "**Keep** — _None yet._",
    "**Replace** — _None yet._",
    "**Amend** — _None yet._",
    "**Establish** — _None yet._",
    "",
  ].join("\n");
  writeFileSync(join(f.root, streamPlan), streamText);
  const specStream = gdd(f, ["plan", "specify", "--plan", streamPlan]);
  assert.equal(specStream.ok, true, JSON.stringify(specStream));
  assert.equal(specStream.warnings?.length, 2, JSON.stringify(specStream.warnings));
  assert.deepEqual(
    specStream.warnings.map((w) => [w.code, w.scope, w.index]),
    [
      ["post_close_criteria_risk", "slice 1", 1],
      ["post_close_criteria_risk", "slice 2", 2],
    ],
  );
  assert.match(specStream.warnings[0].criterion, /release verify/);
  assert.match(specStream.warnings[1].criterion, /release land/);

  const emitAllDry = gdd(f, ["plan", "emit", "--plan", streamPlan, "--all", "--new-batch", "Risk Batch", "--technical", "Fixture technical stream", "--dry-run"]);
  assert.equal(emitAllDry.ok, true, JSON.stringify(emitAllDry));
  assert.equal(emitAllDry.warnings?.length, 2, JSON.stringify(emitAllDry.warnings));

  // Override slice 1 with exempt wording in single plan emit -> warnings omitted!
  const emitClean = gdd(f, ["plan", "emit", "--plan", streamPlan, "--slice", "1", "--outcome", "First outcome holds", "--success", "Fixture test suite verifies release verify refusal", "--technical", "Fixture technical slice", "--dry-run"]);
  assert.equal(emitClean.ok, true, JSON.stringify(emitClean));
  assert.equal(emitClean.warnings, undefined, JSON.stringify(emitClean.warnings));

  // Explicit --success flag with risky wording on single plan emit -> emits warning
  const emitRiskyFlag = gdd(f, ["plan", "emit", "--plan", streamPlan, "--slice", "2", "--outcome", "Second outcome holds", "--success", "Run release ready before goal close", "--technical", "Fixture technical slice", "--dry-run"]);
  assert.equal(emitRiskyFlag.ok, true, JSON.stringify(emitRiskyFlag));
  assert.ok(emitRiskyFlag.warnings?.some((w) => w.code === "post_close_criteria_risk" && /release ready/.test(w.criterion)), JSON.stringify(emitRiskyFlag.warnings));

  // 2. Non-stream plan: plan specify & plan to-goal scan readAcceptanceCriteriaLines + --success
  const singlePlan = ".gdd/plans/single-risk.md";
  const singleText = [
    "Plan: Single Risk",
    "=================",
    "> Status: Planning",
    "",
    "## Concept",
    "Check non-stream criteria.",
    "",
    "## Workflows",
    "Run plan to-goal.",
    "",
    "## Specifications",
    "### Input forms",
    "- **criteria** — lines — accepts: list items — because: check — otherwise: warn",
    "",
    "**Departs from the obvious**",
    "- None.",
    "",
    "### Work",
    "- **Do work** — implement — src/single.mjs",
    "",
    "### Acceptance criteria",
    "- Verify `gdd release ready` passes",
    "  and check stdout",
    "- Verify `release verify` fails in mock temp error path",
    "",
    "### Behavior delta",
    "Partition.",
    "**Keep** — _None yet._",
    "**Replace** — _None yet._",
    "**Amend** — _None yet._",
    "**Establish** — _None yet._",
    "",
  ].join("\n");
  writeFileSync(join(f.root, singlePlan), singleText);
  const parsedLines = readAcceptanceCriteriaLines(singleText);
  assert.equal(parsedLines.length, 2, JSON.stringify(parsedLines));
  assert.equal(parsedLines[0], "Verify `gdd release ready` passes and check stdout");

  const specSingle = gdd(f, ["plan", "specify", "--plan", singlePlan]);
  assert.equal(specSingle.ok, true, JSON.stringify(specSingle));
  assert.equal(specSingle.warnings?.length, 1, JSON.stringify(specSingle.warnings));
  assert.equal(specSingle.warnings[0].code, "post_close_criteria_risk");
  assert.equal(specSingle.warnings[0].scope, "acceptance_criteria");
  assert.equal(specSingle.warnings[0].index, 1);

  const toGoalRisky = gdd(f, ["plan", "to-goal", "--plan", singlePlan, "--outcome", "Outcome holds", "--success", "Run release verify right now", "--technical", "Fixture technical goal", "--dry-run"]);
  assert.equal(toGoalRisky.ok, true, JSON.stringify(toGoalRisky));
  assert.ok(toGoalRisky.warnings?.some((w) => w.code === "post_close_criteria_risk" && w.scope === "acceptance_criteria"), JSON.stringify(toGoalRisky.warnings));
  assert.ok(toGoalRisky.warnings?.some((w) => w.code === "post_close_criteria_risk" && /release verify right now/.test(w.criterion)), JSON.stringify(toGoalRisky.warnings));

  // Clean non-stream plan with no risky criteria -> warnings omitted
  writeFileSync(join(f.root, singlePlan), singleText.replace("Verify `gdd release ready` passes", "Verify clean command output passes"));
  const specClean = gdd(f, ["plan", "specify", "--plan", singlePlan]);
  assert.equal(specClean.ok, true, JSON.stringify(specClean));
  assert.equal(specClean.warnings, undefined, JSON.stringify(specClean.warnings));

  // 3. FIND-0001: refusal/failure/test/inflected qualifiers and backticked `after `goal close`` exempt cleanly
  const qualifierPlan = ".gdd/plans/qualifier-exempt.md";
  writeFileSync(join(f.root, qualifierPlan), [
    "Plan: Qualifier Exemptions",
    "==========================",
    "> Status: Planning",
    "",
    "## Concept",
    "Check qualifier exemptions.",
    "",
    "## Workflows",
    "Specify qualified criteria.",
    "",
    "## Specifications",
    "### Input forms",
    "- **criteria** — lines — accepts: list items — because: check — otherwise: warn",
    "",
    "**Departs from the obvious**",
    "- None.",
    "",
    "### Work",
    "- **Do work** — implement — src/qual.mjs",
    "",
    "### Acceptance criteria",
    "- Confirm refusal code when `gdd release verify` runs on a dirty tree",
    "- Verify failure handling when `gdd release verify` sees a corrupt run",
    "- Run `gdd release deploy` only after `goal close`",
    "- Unit test checks `gdd release ready` is refused on open members",
    "- Validator fixtures reject invalid errors and failed dry-run mocks",
    "",
    "### Behavior delta",
    "Partition.",
    "**Keep** — _None yet._",
    "**Replace** — _None yet._",
    "**Amend** — _None yet._",
    "**Establish** — _None yet._",
    "",
  ].join("\n"));
  const specQual = gdd(f, ["plan", "specify", "--plan", qualifierPlan]);
  assert.equal(specQual.ok, true, JSON.stringify(specQual));
  assert.equal(specQual.warnings, undefined, JSON.stringify(specQual.warnings));

  // 4. FIND-0002: HTML comments & 4-space fences inside list items are stripped, while multiline comment visible tails keep warnings
  const commentLeakPlan = ".gdd/plans/comment-leak.md";
  writeFileSync(join(f.root, commentLeakPlan), [
    "Plan: Comment And Fence Handling",
    "================================",
    "> Status: Planning",
    "",
    "## Concept",
    "Check comments and indented fences.",
    "",
    "## Workflows",
    "Specify criteria.",
    "",
    "## Specifications",
    "### Input forms",
    "- **criteria** — lines — accepts: list items — because: check — otherwise: warn",
    "",
    "**Departs from the obvious**",
    "- None.",
    "",
    "### Work",
    "- **Do work** — implement — src/comment.mjs",
    "",
    "### Acceptance criteria",
    "- Verify `gdd status` output",
    "    and JSON fields <!-- TODO: run gdd release verify later -->",
    "- Verify CLI help output:",
    "    ```bash",
    "    gdd release verify",
    "    ```",
    "",
    "Note: run `gdd release land` outside the criteria list.",
    "",
    "### Behavior delta",
    "Partition.",
    "**Keep** — _None yet._",
    "**Replace** — _None yet._",
    "**Amend** — _None yet._",
    "**Establish** — _None yet._",
    "",
  ].join("\n"));
  const specLeak = gdd(f, ["plan", "specify", "--plan", commentLeakPlan]);
  assert.equal(specLeak.ok, true, JSON.stringify(specLeak));
  assert.equal(specLeak.warnings, undefined, JSON.stringify(specLeak.warnings));

  const multilineCommentPlan = ".gdd/plans/multiline-comment.md";
  const multilineText = [
    "Plan: Multiline Comment Visible Tail",
    "====================================",
    "> Status: Planning",
    "",
    "## Concept",
    "Check multiline comment visible text.",
    "",
    "## Workflows",
    "Specify criteria.",
    "",
    "## Specifications",
    "### Input forms",
    "- **criteria** — lines — accepts: list items — because: check — otherwise: warn",
    "",
    "**Departs from the obvious**",
    "- None.",
    "",
    "### Work",
    "- **Do work** — implement — src/multi.mjs",
    "",
    "### Acceptance criteria",
    "- Verify `gdd status` output",
    "  and check <!-- note",
    "  spanning lines --> `gdd release verify` before closing",
    "",
    "### Behavior delta",
    "Partition.",
    "**Keep** — _None yet._",
    "**Replace** — _None yet._",
    "**Amend** — _None yet._",
    "**Establish** — _None yet._",
    "",
  ].join("\n");
  writeFileSync(join(f.root, multilineCommentPlan), multilineText);
  const multiParsed = readAcceptanceCriteriaLines(multilineText);
  assert.equal(multiParsed.length, 1, JSON.stringify(multiParsed));
  assert.match(multiParsed[0], /`gdd release verify` before closing/);
  const specMulti = gdd(f, ["plan", "specify", "--plan", multilineCommentPlan]);
  assert.equal(specMulti.ok, true, JSON.stringify(specMulti));
  assert.equal(specMulti.warnings?.length, 1, JSON.stringify(specMulti.warnings));
  assert.equal(specMulti.warnings[0].code, "post_close_criteria_risk");
});

// verifies: B-945a9ac6, B-9eb0f797, B-bdadafc5
test("plan advisor stops with incomplete on empty-stdout gemini ACP exit 0 and does not fall through", () => {
  const agyAux = fixtureDir("gdd-plan-agy-empty-");
  const claudeOkBody = [
    "#!/bin/sh",
    "echo 'GDD_REPORT_BEGIN'",
    "echo '{\"protocol\":\"gdd-plan-review/1\"}'",
    "echo 'GDD_REPORT_END'",
  ].join("\n");
  const f = planFixture({ agy: mockAgyBody(agyAux, { envPrefix: "GDD_MOCK_AGY_EMPTY=1 " }), claude: claudeOkBody });
  setLadder(f, "advisor", ["gemini gemini-4-neon-high high", "claude m1 high"]);
  const res = gdd(f, ["run", "--role", "advisor", "--plan", PLAN_SUBJECT]);
  assert.equal(res.status, "incomplete", JSON.stringify(res));
  assert.equal(res.tried?.length, 1, `expected no fallthrough after empty gemini plan advisor exit 0: ${JSON.stringify(res.tried)}`);
  assert.equal(res.tried[0].rung.provider, "gemini");
});
