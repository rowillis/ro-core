// Process designer: Rodney Willis
// Slice 2 of the outcomes stream: goals name the outcomes they deliver or
// change (or declare themselves technical), plans carry an Outcome delta that
// conversion inherits, ideas link outcomes, acceptance reviews proposed
// outcomes, close answers overlap per outcome, and the satisfied report,
// status, next and goal.md present a goal's outcomes.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { OUTCOME_DELTA_STUB, parseOutcomeDelta, renderOutcomeDelta } from "../lib/plans.mjs";
import { validateAgainst } from "../lib/schema.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const NOW = "2026-09-28T10:00:00Z";

function gdd(root, args, { now = NOW, actor = "tester", json = true } = {}) {
  preTargetedCloseFixture(root, args);
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", actor, "--now", now, ...(json ? ["--json"] : []), ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from ${args.join(" ")}\n${result.stderr}`);
  return json ? JSON.parse(result.stdout) : result.stdout;
}

function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function workspace(t) {
  const root = fixtureDir("gdd-goal-outcomes-");
  if (t) t.after(() => spawnSync("rm", ["-rf", root]));
  gdd(root, ["init"]);
  return root;
}

function confirmedArea(root) {
  ok(gdd(root, ["area", "propose", "--name", "Goal lifecycle", "--slug", "goal-lifecycle"]));
  ok(gdd(root, ["area", "confirm", "--area", "goal-lifecycle", "--approved-by", "Pat Person"]));
}

function proposed(root, statement, now = NOW, extra = []) {
  return ok(gdd(root, ["outcome", "propose", "--statement", statement, "--area", "goal-lifecycle", ...extra], { now })).outcome_id;
}

function confirmed(root, statement, now = NOW) {
  const id = proposed(root, statement, now);
  ok(gdd(root, ["outcome", "confirm", "--outcome", id, "--approved-by", "Pat Person"]));
  return id;
}

/** A repository with one confirmed outcome (so outcome-enabled) and one defect-carrying behavior to root goals on. */
function enabled(t) {
  const root = workspace(t);
  confirmedArea(root);
  const outcome = confirmed(root, "Only a named person accepts a goal.");
  const defect = ok(gdd(root, ["behavior", "capture", "--statement", "Acceptance reads the approver from the flag.", "--supports", outcome,
    "--applies-to", "src/accept.js", "--defect", "It accepts a blank approver name as a person."])).behavior_id;
  return { root, outcome, defect };
}

const record = (root, dir, id) => JSON.parse(readFileSync(join(root, ".gdd", dir, `${id}.json`), "utf8"));
const goalRecord = (root, goalId) => JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "goal.json"), "utf8"));
const START = ["goal", "start", "--title", "Fix acceptance", "--outcome", "A blank approver is refused.", "--success", "A blank approver refuses.", "--input-form", "none|the fixture reads no input it does not control"];

// verifies: B-8b33abc7
test("in an outcome-enabled repository goal start needs --outcome-id or --technical, never both, and the goal validates with exactly one", (t) => {
  const { root, outcome, defect } = enabled(t);
  const start = (extra, now = NOW) => gdd(root, [...START, "--id", `GOAL-2026-09-fix-${now.slice(14, 16)}`, "--from-defect", defect, ...extra], { now });
  assert.equal(start([]).code, "outcome_or_technical_required");
  assert.equal(start(["--outcome-id", outcome, "--technical", "A refactor with no user-facing change."]).code, "outcome_and_technical");
  assert.equal(start(["--technical", "too short"]).code, "invalid_value");
  const named = ok(start(["--outcome-id", outcome.slice(0, 6)]));
  const goal = goalRecord(root, named.goal_id);
  assert.deepEqual(goal.outcomes, [outcome]);
  assert.equal(goal.technical, undefined);
  assert.deepEqual(validateAgainst(processRoot, "goal.schema.json", goal, "goal.json"), []);
  assert.ok(record(root, "outcomes", outcome).source.goal_ids.includes(named.goal_id), "the outcome records the goal as a source");
  const technical = ok(start(["--technical", "Moves a helper between modules; nothing a user sees changes."], "2026-09-28T10:05:00Z"));
  const second = goalRecord(root, technical.goal_id);
  assert.deepEqual(second.technical, { reason: "Moves a helper between modules; nothing a user sees changes." });
  assert.equal(second.outcomes, undefined);
  assert.deepEqual(validateAgainst(processRoot, "goal.schema.json", second, "goal.json"), []);
  // The schema itself refuses a goal carrying both.
  assert.notDeepEqual(validateAgainst(processRoot, "goal.schema.json", { ...second, outcomes: [outcome] }, "goal.json"), []);
  // A dry run names the source write and writes nothing.
  const before = readFileSync(join(root, ".gdd", "outcomes", `${outcome}.json`), "utf8");
  const preview = ok(start(["--outcome-id", outcome, "--dry-run"], "2026-09-28T10:06:00Z"));
  assert.ok(preview.changes.some((line) => line.startsWith(`~outcome ${outcome} source +`)), JSON.stringify(preview.changes));
  assert.equal(readFileSync(join(root, ".gdd", "outcomes", `${outcome}.json`), "utf8"), before);
});

// verifies: B-8b33abc7
test("goal start refuses a retired or unknown outcome id, and requires nothing before the repository is outcome-enabled or for a legacy import", (t) => {
  const { root, outcome, defect } = enabled(t);
  assert.equal(gdd(root, [...START, "--from-defect", defect, "--outcome-id", "O-99999999"]).code, "no_such_outcome");
  const spare = confirmed(root, "A goal cannot close on failing evidence.", "2026-09-28T10:01:00Z");
  ok(gdd(root, ["outcome", "retire", "--outcome", spare, "--reason", "Folded into the acceptance outcome by review.", "--approved-by", "Pat Person"]));
  assert.equal(gdd(root, [...START, "--from-defect", defect, "--outcome-id", spare]).code, "outcome_retired");
  ok(gdd(root, ["goal", "start", "--title", "Imported", "--outcome", "Imported work.", "--success", "Done.", "--legacy-source", "releases/r1", "--approved-by", "Test Approver"]));
  // A fresh repository with no confirmed outcome refuses nothing.
  const fresh = workspace(t);
  confirmedArea(fresh);
  proposed(fresh, "Only a named person accepts a goal.");
  const behavior = ok(gdd(fresh, ["behavior", "capture", "--statement", "Acceptance reads the approver from the flag.", "--applies-to", "src/a.js", "--defect", "It accepts a blank approver."])).behavior_id;
  const started = ok(gdd(fresh, [...START, "--from-defect", behavior]));
  const goal = goalRecord(fresh, started.goal_id);
  assert.equal(goal.outcomes, undefined);
  assert.equal(goal.technical, undefined);
  assert.equal(outcome.length, 10);
});

// verifies: B-2839f798
test("goal amend --outcome-id adds without a person; withdrawing or declaring technical needs one; withdrawing the last outcome refuses", (t) => {
  const { root, outcome, defect } = enabled(t);
  const other = confirmed(root, "A goal cannot close on failing evidence.", "2026-09-28T10:01:00Z");
  const goalId = ok(gdd(root, [...START, "--from-defect", defect, "--outcome-id", outcome])).goal_id;
  const added = ok(gdd(root, ["goal", "amend", "--goal", goalId, "--outcome-id", other]));
  assert.deepEqual(added.event.payload.outcomes_set, { added: [other] });
  assert.deepEqual(goalRecord(root, goalId).outcomes, [outcome, other]);
  assert.ok(record(root, "outcomes", other).source.goal_ids.includes(goalId));
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--withdraw-outcome-id", other]).code, "human_authorization_required");
  ok(gdd(root, ["goal", "amend", "--goal", goalId, "--withdraw-outcome-id", other, "--approved-by", "Pat Person"]));
  assert.deepEqual(goalRecord(root, goalId).outcomes, [outcome]);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--withdraw-outcome-id", other, "--approved-by", "Pat Person"]).code, "outcome_not_named");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--withdraw-outcome-id", outcome, "--approved-by", "Pat Person"]).code, "outcome_or_technical_required");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--outcome-id", other, "--technical", "A refactor with no user-facing change.", "--approved-by", "Pat Person"]).code, "outcome_and_technical");
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--technical", "A refactor with no user-facing change."]).code, "human_authorization_required");
  const technical = ok(gdd(root, ["goal", "amend", "--goal", goalId, "--technical", "A refactor with no user-facing change.", "--approved-by", "Pat Person"]));
  assert.deepEqual(technical.event.payload.outcomes_set, { withdrawn: [outcome], technical: "A refactor with no user-facing change." });
  const goal = goalRecord(root, goalId);
  assert.equal(goal.outcomes, undefined);
  assert.equal(goal.technical.reason, "A refactor with no user-facing change.");
  // Naming an outcome again replaces the technical declaration, without a person.
  ok(gdd(root, ["goal", "amend", "--goal", goalId, "--outcome-id", outcome]));
  assert.equal(goalRecord(root, goalId).technical, undefined);
  assert.deepEqual(validateAgainst(processRoot, "goal.schema.json", goalRecord(root, goalId), "goal.json"), []);
});

// verifies: B-f6c1eb0b
test("parseOutcomeDelta reads the house form, names unproposed Propose items, and refuses nothing", () => {
  assert.equal(parseOutcomeDelta(OUTCOME_DELTA_STUB).state, "stub");
  assert.equal(parseOutcomeDelta("no subsection at all").state, "stub");
  const body = [
    "### Outcome delta", "",
    "**Deliver**", "", "- `O-3f9a1c2e` — the acceptance outcome", "",
    "**Change** — `O-8b0c11d4` → \"A goal says what it is for.\"", "",
    "**Propose**", "", "- `O-7d21e0a4` — plans carry diagrams", "- A person sees every outcome a goal proposed.", "",
    "```", "**Deliver** — `O-deadbeef` in a sample is not read", "```", "",
    "### Behavior delta", "", "Change is a word the behavior prose may open with.", "",
    "**Keep** — _None yet._",
  ].join("\n");
  const delta = parseOutcomeDelta(body);
  assert.deepEqual(delta, {
    state: "authored", deliver: ["O-3f9a1c2e"], change: ["O-8b0c11d4"], propose: ["O-7d21e0a4"],
    unproposed: ["A person sees every outcome a goal proposed."], problems: [],
  });
  // A misspelled lead is refused by name and line, as for the Behavior delta.
  const misspelled = parseOutcomeDelta(body.replace("**Deliver**\n", "Deliver:\n"));
  assert.equal(misspelled.state, "unreadable");
  assert.match(misspelled.problems[0], /line 3 is not the house form for Deliver/);
  // A house-form lead stranded below the Behavior delta heading is refused too.
  const stranded = parseOutcomeDelta(`${body}\n\n**Propose** — \`O-11112222\``);
  assert.equal(stranded.state, "unreadable");
  assert.match(stranded.problems.join(" "), /labels Propose outside the Outcome delta subsection/);
  // idea to-plan's pre-fill is the house form.
  const prefilled = renderOutcomeDelta({ deliver: ["O-3f9a1c2e"], propose: ["People see it."] }).replace(/_Not drafted yet[\s\S]*?accepts\._\n\n/, "");
  assert.deepEqual(parseOutcomeDelta(prefilled), { state: "authored", deliver: ["O-3f9a1c2e"], change: [], propose: [], unproposed: ["People see it."], problems: [] });
});

/** An outcome-enabled git repository: one confirmed outcome and a committed notes file. */
function gitEnabled(t) {
  const root = fixtureDir("gdd-goal-outcomes-git-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  execFileSync("git", ["-C", root, "init", "--quiet"]);
  execFileSync("git", ["-C", root, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", root, "config", "user.name", "A"]);
  gdd(root, ["init"]);
  confirmedArea(root);
  const outcome = confirmed(root, "Only a named person accepts a goal.");
  writeFileSync(join(root, "notes.txt"), "hello\n");
  return { root, outcome };
}

function commitAll(root) {
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "commit", "--quiet", "-m", "fixture"]);
}

/** A goal naming `outcomes` (or `--technical`), with passing criterion and certification evidence. */
function readyGoal(root, slug, link, extra) {
  const defect = ok(gdd(root, ["behavior", "capture", "--statement", `Fixture root for ${slug}.`, ...link,
    "--applies-to", `test/${slug}.ts`, "--defect", "fixture defect; resolved below"])).behavior_id;
  const goalId = ok(gdd(root, ["goal", "start", "--title", `Goal ${slug}`, "--id", `GOAL-2026-09-${slug}`,
    "--outcome", "The thing is shipped.", "--success", "It responds.", "--from-defect", defect, "--input-form", "none|the fixture reads no input it does not control", ...extra])).goal_id;
  ok(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/x"]));
  ok(gdd(root, ["behavior", "amend", "--behavior", defect, "--resolves-defect"]));
  ok(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "certified for fixture purposes"]));
  return goalId;
}

const events = (root, goalId) => readFileSync(join(root, ".gdd", "goals", goalId, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));

// verifies: B-67c7817e
test("goal close --unaffected-outcome answers every overlapping supporter and protector except one that also supports a named outcome, and records unaffected_outcomes", (t) => {
  const { root, outcome } = gitEnabled(t);
  const other = confirmed(root, "A goal cannot close on failing evidence.", "2026-09-28T10:01:00Z");
  const spare = confirmed(root, "Plans carry diagrams the app draws.", "2026-09-28T10:02:00Z");
  const capture = (statement, link) => ok(gdd(root, ["behavior", "capture", "--statement", statement, ...link, "--applies-to", "notes.txt"])).behavior_id;
  const a = capture("Notes support the evidence outcome.", ["--supports", other]);
  const b = capture("Notes support both outcomes at once.", ["--supports", other, "--supports", outcome]);
  const c = capture("Notes plumbing protects the evidence outcome.", ["--plumbing-protects", other, "--plumbing-reason", "Keeps the notes file readable for the evidence reader."]);
  commitAll(root);
  const goalId = readyGoal(root, "waive", ["--supports", outcome], ["--outcome-id", outcome, "--in", "notes.txt"]);
  writeFileSync(join(root, "notes.txt"), "hello world\n");
  ok(gdd(root, ["behavior", "capture", "--goal", goalId, "--statement", "Notes now say hello world.", "--supports", outcome,
    "--applies-to", "notes.txt", "--file-grain", "notes.txt|a text file has no declaration to anchor"]));
  const close = (extra) => gdd(root, ["goal", "close", "--goal", goalId, "--changed", "notes.txt", ...extra]);
  const why = "The notes edit does not touch what evidence does.";
  assert.equal(close([]).code, "behavior_overlap_unaddressed");
  assert.equal(close(["--unaffected-outcome", other]).code, "unaffected_unjustified");
  assert.equal(close(["--unaffected-outcome", `${other}|too short`]).code, "unaffected_unjustified");
  assert.equal(close(["--unaffected-outcome", `|${why}`]).code, "missing_argument");
  assert.equal(close(["--unaffected-outcome", `O-99999999|${why}`]).code, "no_such_outcome");
  assert.equal(close(["--unaffected-outcome", `${outcome}|${why}`]).code, "outcome_waived_but_delivered");
  const partial = close(["--unaffected-outcome", `${other}|${why}`]);
  assert.equal(partial.code, "behavior_overlap_unaddressed");
  assert.deepEqual(partial.details.unaddressed.map((item) => item.behavior_id), [b]);
  const closed = ok(close(["--unaffected-outcome", `${other}|${why}`, "--unaffected-outcome", `${spare}|${why}`, "--unaffected", `${b}|${why}`]));
  assert.deepEqual(closed.unaffected_outcomes_unused, [spare]);
  const satisfied = events(root, goalId).find((event) => event.type === "goal.satisfied");
  assert.deepEqual(satisfied.payload.unaffected_outcomes, [{ outcome_id: other, why, behavior_ids: [a, c].sort() }]);
  assert.deepEqual(satisfied.payload.unaffected, [{ behavior_id: b, why }]);
  const document = readFileSync(join(root, ".gdd", "goals", goalId, "goal.md"), "utf8");
  assert.match(document, new RegExp(`\\| [^\\n]*\\(${a}\\)[^\\n]*\\| unaffected \\([^\\n]*\\(${other}\\)\\) \\|`));
  assert.match(document, new RegExp(`\\| [^\\n]*\\(${b}\\)[^\\n]*\\| unaffected \\|`));
});

// verifies: B-12427ea6
test("goal close refuses behavior_outcome_unlinked for a behavior the goal amended that names no outcome", (t) => {
  const root = fixtureDir("gdd-goal-outcomes-unlinked-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  execFileSync("git", ["-C", root, "init", "--quiet"]);
  gdd(root, ["init"]);
  confirmedArea(root);
  // Captured before the repository is outcome-enabled, so it carries no link.
  const loose = ok(gdd(root, ["behavior", "capture", "--statement", "Notes are plain text.", "--applies-to", "other.txt"])).behavior_id;
  const outcome = confirmed(root, "Only a named person accepts a goal.");
  const goalId = readyGoal(root, "unlinked", ["--supports", outcome], ["--outcome-id", outcome]);
  ok(gdd(root, ["behavior", "amend", "--behavior", loose, "--statement", "Notes are plain UTF-8 text.", "--goal", goalId, "--file-grain", "other.txt|a text file has no declaration to anchor"]));
  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.code, "behavior_outcome_unlinked");
  assert.deepEqual(refused.details.behaviors, [loose]);
  ok(gdd(root, ["behavior", "amend", "--behavior", loose, "--supports", outcome]));
  ok(gdd(root, ["goal", "close", "--goal", goalId]));
});

/** A drafted plan whose Outcome delta is `delta` (null keeps the stub). */
function draftedPlan(root, name, delta) {
  const created = ok(gdd(root, ["plan", "new", "--name", name, "--concept", "A stream worth converting."]));
  const path = join(root, created.plan);
  let text = readFileSync(path, "utf8");
  text = text.replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nDrafted for the fixture.\n");
  text = text.replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications, in full.\n");
  if (delta !== null) text = text.replace(OUTCOME_DELTA_STUB, `### Outcome delta\n\n${delta}`);
  writeFileSync(path, text);
  return { plan: created.plan, path };
}

const CRITERIA = ["--outcome", "The fixture outcome.", "--success", "The fixture criterion is met.", "--input-form", "none|the fixture reads no input it does not control"];

// verifies: B-f6c1eb0b
test("plan specify reports the Outcome delta; conversion inherits Deliver, Change and Propose, refuses an unproposed or unreadable delta, and --outcome-id replaces it", (t) => {
  const root = workspace(t);
  confirmedArea(root);
  const deliver = confirmed(root, "Only a named person accepts a goal.");
  const change = confirmed(root, "A goal cannot close on failing evidence.", "2026-09-28T10:01:00Z");
  const propose = proposed(root, "Plans carry diagrams the app draws.", "2026-09-28T10:02:00Z");
  const body = [`**Deliver**`, "", `- \`${deliver}\``, "", `**Change** — \`${change}\` → "A goal cannot close on failing or stale evidence."`, "",
    `**Propose**`, "", `- \`${propose}\` — diagrams`].join("\n");
  const unproposed = draftedPlan(root, "unproposed", `${body}\n- People see every outcome a goal proposed.`);
  const report = ok(gdd(root, ["plan", "specify", "--plan", unproposed.plan]));
  assert.deepEqual(report.outcome_delta, { state: "authored", deliver: [deliver], change: [change], propose: [propose], unproposed: 1, problems: [] });
  const refused = gdd(root, ["plan", "to-goal", "--plan", unproposed.plan, ...CRITERIA]);
  assert.equal(refused.code, "outcome_delta_unproposed");
  assert.deepEqual(refused.details.unproposed, ["People see every outcome a goal proposed."]);
  const unreadable = draftedPlan(root, "unreadable", body.replace("**Deliver**", "Deliver:"));
  assert.equal(gdd(root, ["plan", "to-goal", "--plan", unreadable.plan, ...CRITERIA]).code, "outcome_delta_unreadable");
  const whole = draftedPlan(root, "whole", body);
  const converted = ok(gdd(root, ["plan", "to-goal", "--plan", whole.plan, ...CRITERIA]));
  assert.deepEqual(goalRecord(root, converted.goal_id).outcomes, [deliver, change, propose]);
  const narrowed = draftedPlan(root, "narrowed", body);
  const explicit = ok(gdd(root, ["plan", "to-goal", "--plan", narrowed.plan, "--outcome-id", deliver, ...CRITERIA]));
  assert.deepEqual(goalRecord(root, explicit.goal_id).outcomes, [deliver]);
  const stream = draftedPlan(root, "stream", body);
  const first = ok(gdd(root, ["plan", "emit", "--plan", stream.plan, ...CRITERIA]));
  assert.deepEqual(goalRecord(root, first.goal_id).outcomes, [deliver, change, propose]);
  const second = ok(gdd(root, ["plan", "emit", "--plan", stream.plan, "--title", "Second slice", "--outcome-id", change, ...CRITERIA]));
  assert.deepEqual(goalRecord(root, second.goal_id).outcomes, [change]);
  // A stub delta in an outcome-enabled repository needs a flag.
  const stub = draftedPlan(root, "stub", null);
  assert.equal(gdd(root, ["plan", "to-goal", "--plan", stub.plan, ...CRITERIA]).code, "outcome_or_technical_required");
  ok(gdd(root, ["plan", "to-goal", "--plan", stub.plan, "--technical", "Moves helpers; nothing a user sees changes.", ...CRITERIA]));
});

// verifies: B-99db7035
test("goal close refuses plan_divergence_unstated for a Change outcome the goal did not amend, until --deviation or outcome amend --goal", (t) => {
  const { root, outcome } = gitEnabled(t);
  const plan = draftedPlan(root, "change", `**Deliver** — _None yet._\n\n**Change** — \`${outcome}\` → "Only a named person accepts a finished goal."\n\n**Propose** — _None yet._`);
  const goalId = ok(gdd(root, ["plan", "to-goal", "--plan", plan.plan, ...CRITERIA])).goal_id;
  ok(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "met", "--reference", "test/x"]));
  ok(gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
    "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "certified for fixture purposes"]));
  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.outcome_forecast_unmet, [outcome]);
  assert.match(refused.message, /Outcome delta forecast/);
  ok(gdd(root, ["goal", "close", "--goal", goalId, "--dry-run", "--deviation", "The rewording moved to the next slice by review."]));
  ok(gdd(root, ["outcome", "amend", "--outcome", outcome, "--statement", "Only a named person accepts a finished goal.", "--goal", goalId, "--approved-by", "Pat Person"]));
  const closed = ok(gdd(root, ["goal", "close", "--goal", goalId]));
  assert.equal(closed.outcomes.outcomes[0].relation, "changed");
});

// verifies: B-c66eee6c, B-227ff758, B-da91c53b, B-3723384b
test("the satisfied report, goal.md, status and next present outcomes; goal accept refuses outcome_unreviewed until a person confirms or restates each", (t) => {
  const { root, outcome } = gitEnabled(t);
  commitAll(root);
  const goalId = readyGoal(root, "report", ["--supports", outcome], ["--outcome-id", outcome]);
  const fresh = ok(gdd(root, ["outcome", "propose", "--statement", "People see every outcome a goal proposed.", "--area", "goal-lifecycle", "--goal", goalId], { now: "2026-09-28T10:03:00Z" })).outcome_id;
  ok(gdd(root, ["goal", "amend", "--goal", goalId, "--outcome-id", fresh]));
  ok(gdd(root, ["behavior", "capture", "--goal", goalId, "--statement", "The report lists proposals first.", "--supports", fresh,
    "--applies-to", "notes.txt", "--file-grain", "notes.txt|a text file has no declaration to anchor"]));
  const status = ok(gdd(root, ["status", "--goal", goalId]));
  assert.deepEqual(status.outcomes.map((row) => [row.id, row.status]), [[fresh, "proposed"], [outcome, "confirmed"]]);
  assert.deepEqual(status.outcomes_awaiting_review, [fresh]);
  assert.equal(status.outcome, "The thing is shipped.");
  assert.deepEqual(ok(gdd(root, ["next", "--goal", goalId])).outcomes.map((row) => row.id), [fresh, outcome]);
  const text = gdd(root, ["goal", "close", "--goal", goalId], { json: false });
  assert.match(text, new RegExp(`^Goal report \\(${goalId}\\) is satisfied\\n\\nOutcomes:\\n  People see every outcome a goal proposed\\. \\(${fresh}\\) \\[proposed\\] delivered`));
  assert.match(text, /Awaiting your review:/);
  assert.match(text, new RegExp(`restate: gdd outcome confirm --outcome ${fresh} --statement "<your wording>"`));
  assert.match(text, new RegExp(`reject:  gdd outcome reject --outcome ${fresh}`));
  const document = readFileSync(join(root, ".gdd", "goals", goalId, "goal.md"), "utf8");
  assert.ok(document.indexOf("## Outcomes") < document.indexOf("## Success criteria"));
  assert.match(document, /### Awaiting your review/);
  const refused = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Pat Person"]);
  assert.equal(refused.code, "outcome_unreviewed");
  assert.equal(refused.details.outcomes[0].outcome_id, fresh);
  assert.equal(gdd(root, ["outcome", "confirm", "--outcome", fresh, "--statement", "A person sees every outcome a goal proposed."]).code, "human_authorization_required");
  const restated = ok(gdd(root, ["outcome", "confirm", "--outcome", fresh, "--statement", "A person sees every outcome a goal proposed.", "--approved-by", "Pat Person"]));
  assert.deepEqual(restated.restated, { from: "People see every outcome a goal proposed.", to: "A person sees every outcome a goal proposed." });
  assert.equal(record(root, "outcomes", fresh).id, fresh);
  ok(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Pat Person"]));
});

// verifies: B-c66eee6c, B-227ff758
test("outcome reject retires a proposal and unlinks its behaviors; goal accept refuses outcome_unlinked_behaviors until each is relinked", (t) => {
  const { root, outcome } = gitEnabled(t);
  commitAll(root);
  const goalId = readyGoal(root, "reject", ["--supports", outcome], ["--outcome-id", outcome]);
  const fresh = ok(gdd(root, ["outcome", "propose", "--statement", "Notes are a product feature people use.", "--area", "goal-lifecycle", "--goal", goalId], { now: "2026-09-28T10:03:00Z" })).outcome_id;
  const behavior = ok(gdd(root, ["behavior", "capture", "--goal", goalId, "--statement", "Notes carry a greeting.", "--supports", fresh,
    "--applies-to", "notes.txt", "--file-grain", "notes.txt|a text file has no declaration to anchor"])).behavior_id;
  ok(gdd(root, ["goal", "close", "--goal", goalId]));
  assert.equal(gdd(root, ["outcome", "reject", "--outcome", fresh, "--reason", "Notes are not something a user relies on."]).code, "human_authorization_required");
  assert.equal(gdd(root, ["outcome", "reject", "--outcome", outcome, "--reason", "Notes are not something a user relies on.", "--approved-by", "Pat Person"]).code, "outcome_not_proposed");
  const rejected = ok(gdd(root, ["outcome", "reject", "--outcome", fresh, "--reason", "Notes are not something a user relies on.", "--approved-by", "Pat Person"]));
  assert.deepEqual(rejected.unlinked_behaviors, [behavior]);
  assert.equal(record(root, "behaviors", behavior).supports, undefined);
  assert.equal(record(root, "outcomes", fresh).status, "retired");
  assert.equal(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Pat Person"]).code, "outcome_unlinked_behaviors");
  ok(gdd(root, ["behavior", "amend", "--behavior", behavior, "--supports", outcome]));
  ok(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Pat Person"]));
});

// verifies: B-da91c53b, B-3723384b
test("a technical goal's satisfied report and goal.md show its reason instead of outcomes", (t) => {
  const { root } = gitEnabled(t);
  const reason = "Moves helpers between modules; nothing a user sees changes.";
  const goalId = readyGoal(root, "technical", ["--supports", confirmed(root, "A goal cannot close on failing evidence.", "2026-09-28T10:01:00Z")], ["--technical", reason]);
  assert.equal(ok(gdd(root, ["status", "--goal", goalId])).technical, reason);
  const text = gdd(root, ["goal", "close", "--goal", goalId], { json: false });
  assert.match(text, new RegExp(`Outcomes: none — technical goal: ${reason}`));
  assert.match(readFileSync(join(root, ".gdd", "goals", goalId, "goal.md"), "utf8"), new RegExp(`## Outcomes\\n\\nTechnical — ${reason}`));
});

// verifies: B-6beec482, B-f7539502
test("idea refine --outcome-id stores outcome_ids and bumps the revision; idea to-plan pre-fills Deliver and Propose", (t) => {
  const root = workspace(t);
  confirmedArea(root);
  const outcome = confirmed(root, "Only a named person accepts a goal.");
  const ideaId = ok(gdd(root, ["idea", "capture", "--title", "Outcome review", "--need", "People review what goals propose."])).idea_id;
  const readIdea = () => ok(gdd(root, ["ideas", "--history"])) && JSON.parse(readFileSync(join(root, ".gdd", "ideas", ideaId, "idea.json"), "utf8"));
  const before = readIdea().revision;
  ok(gdd(root, ["idea", "refine", "--idea", ideaId, "--outcome-id", outcome.slice(0, 6), "--outcome", "A person sees every outcome a goal proposed."]));
  assert.deepEqual(readIdea().outcome_ids, [outcome]);
  assert.equal(readIdea().revision, before + 1);
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--outcome-id", outcome, "--clear-outcome-ids"]).code, "invalid_value");
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--outcome-id", "O-99999999"]).code, "no_such_outcome");
  const planned = ok(gdd(root, ["idea", "to-plan", "--idea", ideaId]));
  const text = readFileSync(join(root, planned.plan), "utf8").replace(/_Not drafted yet — name the outcomes[\s\S]*?accepts\._\n\n/, "");
  const delta = parseOutcomeDelta(text);
  assert.deepEqual([delta.deliver, delta.unproposed], [[outcome], ["A person sees every outcome a goal proposed."]]);
  ok(gdd(root, ["idea", "refine", "--idea", ideaId, "--clear-outcome-ids"]));
  assert.deepEqual(readIdea().outcome_ids, []);
  assert.equal(readIdea().revision, before + 2);
  mkdirSync(join(root, "unused"), { recursive: true });
});

// verifies: B-a8b4b041
test("idea refine --clear-outcomes and --clear-constraints replace those lists, and an identical clear is no change", (t) => {
  const root = workspace(t);
  const ideaId = ok(gdd(root, ["idea", "capture", "--title", "Replace lists", "--need", "The first need is long enough.",
    "--outcome", "First outcome.", "--outcome", "Second outcome.", "--constraint", "First constraint."])).idea_id;
  const readIdea = () => JSON.parse(readFileSync(join(root, ".gdd", "ideas", ideaId, "idea.json"), "utf8"));
  const before = readIdea().revision;
  const replaced = ok(gdd(root, ["idea", "refine", "--idea", ideaId, "--need", "The new need is long enough.",
    "--clear-outcomes", "--outcome", "New outcome.",
    "--clear-constraints", "--constraint", "New constraint."]));
  assert.ok(replaced.changes.includes("~idea desired_outcomes replaced"));
  assert.ok(replaced.changes.includes("~idea constraints replaced"));
  assert.deepEqual(readIdea().desired_outcomes, ["New outcome."]);
  assert.deepEqual(readIdea().constraints, ["New constraint."]);
  assert.equal(readIdea().need, "The new need is long enough.");
  assert.equal(readIdea().revision, before + 1);
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--clear-outcomes", "--outcome", "New outcome."]).code, "no_change");
  assert.equal(readIdea().revision, before + 1);
  ok(gdd(root, ["idea", "refine", "--idea", ideaId, "--outcome", "Appended outcome."]));
  assert.deepEqual(readIdea().desired_outcomes, ["New outcome.", "Appended outcome."]);
  assert.equal(readIdea().revision, before + 2);
  ok(gdd(root, ["idea", "refine", "--idea", ideaId, "--clear-constraints"]));
  assert.deepEqual(readIdea().constraints, []);
  assert.equal(readIdea().revision, before + 3);
  assert.equal(gdd(root, ["idea", "refine", "--idea", ideaId, "--clear-constraints"]).code, "no_change");
  assert.equal(readIdea().revision, before + 3);
  assert.deepEqual(readIdea().desired_outcomes, ["New outcome.", "Appended outcome."]);
});

// verifies: B-c66eee6c, B-227ff758
test("a behavior stranded by a second rejection still refuses acceptance of the goal that named or proposed the first", (t) => {
  for (const shape of ["named", "proposed"]) {
    const { root, outcome } = gitEnabled(t);
    commitAll(root);
    const goalId = readyGoal(root, `chain-${shape}`, ["--supports", outcome], ["--outcome-id", outcome]);
    const first = ok(gdd(root, ["outcome", "propose", "--statement", "Notes are a product feature people use.", "--area", "goal-lifecycle",
      ...(shape === "proposed" ? ["--goal", goalId] : [])], { now: "2026-09-28T10:03:00Z" })).outcome_id;
    const second = proposed(root, "Notes greet whoever opens them.", "2026-09-28T10:04:00Z");
    if (shape === "named") ok(gdd(root, ["goal", "amend", "--goal", goalId, "--outcome-id", first]));
    const behavior = ok(gdd(root, ["behavior", "capture", "--goal", goalId, "--statement", "Notes carry a greeting.", "--supports", first, "--supports", second,
      "--applies-to", "notes.txt", "--file-grain", "notes.txt|a text file has no declaration to anchor"])).behavior_id;
    ok(gdd(root, ["goal", "close", "--goal", goalId]));
    const reason = "Notes are not something a user relies on.";
    const one = ok(gdd(root, ["outcome", "reject", "--outcome", first, "--reason", reason, "--approved-by", "Pat Person"]));
    assert.deepEqual([one.unlinked_behaviors, one.now_unlinked], [[behavior], undefined], "still supports the second outcome");
    const two = ok(gdd(root, ["outcome", "reject", "--outcome", second, "--reason", reason, "--approved-by", "Pat Person"]));
    assert.deepEqual(two.now_unlinked, [behavior]);
    const refused = gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Pat Person"]);
    assert.equal(refused.code, "outcome_unlinked_behaviors", shape);
    assert.deepEqual(refused.details.behaviors, [{ behavior_id: behavior, rejected_outcome: first }]);
    ok(gdd(root, ["behavior", "amend", "--behavior", behavior, "--plumbing-protects", outcome, "--plumbing-reason", "Keeps the notes readable for the acceptance screen."]));
    ok(gdd(root, ["goal", "accept", "--goal", goalId, "--approved-by", "Pat Person"]));
  }
});

// verifies: B-b5e5245c, B-88029476
test("status and next count a behavior governing two paths once, scoped or recorded, and --full keeps one row", (t) => {
  const root = workspace(t);
  const shared = ok(gdd(root, ["behavior", "capture", "--statement", "Both notes files are plain text.", "--applies-to", "src/a.txt", "--applies-to", "src/b.txt"])).behavior_id;
  const defect = ok(gdd(root, ["behavior", "capture", "--statement", "Fixture root.", "--applies-to", "test/root.ts", "--defect", "fixture defect"])).behavior_id;
  const goalId = ok(gdd(root, [...START, "--from-defect", defect, "--in", "src/a.txt", "--in", "src/b.txt"])).goal_id;
  const shares = (answer) => answer.governing_behaviors.filter((row) => row.behavior_id === shared).length;
  const full = ok(gdd(root, ["status", "--goal", goalId, "--full"]));
  assert.equal(shares(full), 1);
  assert.equal(shares(ok(gdd(root, ["next", "--goal", goalId, "--full"]))), 1);
  assert.equal(ok(gdd(root, ["status", "--goal", goalId])).counts.governing_behaviors, full.governing_behaviors.length);
  assert.equal(ok(gdd(root, ["next", "--goal", goalId])).governing_behaviors, full.governing_behaviors.length);
  assert.deepEqual(validateAgainst(processRoot, "goal.schema.json", goalRecord(root, goalId), "goal.json"), []);
  // Recorded source changes rather than scope take the same path.
  const second = ok(gdd(root, [...START, "--id", "GOAL-2026-09-recorded", "--from-defect", defect])).goal_id;
  ok(gdd(root, ["work", "add", "--goal", second, "--title", "Edit both", "--kind", "engineering"]));
  ok(gdd(root, ["work", "start", "--goal", second, "--node", "WORK-0001"]));
  ok(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", second, "--node", "WORK-0001", "--changed", "src/a.txt", "--changed", "src/b.txt",
    "--unaffected", `${shared}|the edit keeps both notes files plain text`]));
  assert.equal(shares(ok(gdd(root, ["status", "--goal", second, "--full"]))), 1);
});

// verifies: B-3968c610
test("an envelope id the flags name twice refuses invalid_value on goal start and goal amend, and a cross narrow/widen amend never crashes", (t) => {
  const { root, outcome, defect } = enabled(t);
  const approve = ["--approved-by", "Pat Person"];
  const start = (extra, id) => gdd(root, [...START, "--id", id, "--from-defect", defect, "--outcome-id", outcome, ...extra, ...approve]);
  assert.equal(start(["--envelope-remove", "ENV-os-linux", "--envelope-remove", "ENV-os-linux"], "GOAL-2026-09-env-a").code, "invalid_value");
  assert.equal(start(["--envelope-narrow", "ENV-x|environment|Run from the root.", "--envelope-widen", "ENV-x|environment|Run anywhere at all."], "GOAL-2026-09-env-b").code, "invalid_value");
  assert.equal(start(["--envelope-remove", "ENV-os-linux", "--envelope-widen", "ENV-os-linux|environment|Linux in containers."], "GOAL-2026-09-env-c").code, "invalid_value");
  const goalId = ok(start(["--envelope-narrow", "ENV-root-only|environment|Run from the repository root."], "GOAL-2026-09-env-d")).goal_id;
  const amend = (extra) => gdd(root, ["goal", "amend", "--goal", goalId, ...extra, ...approve]);
  assert.equal(amend(["--envelope-remove", "ENV-os-linux", "--envelope-remove", "ENV-os-linux"]).code, "invalid_value");
  // The id already on the goal, and a fresh one, named in both narrow and widen.
  for (const id of ["ENV-root-only", "ENV-fresh"]) {
    const crossed = amend(["--envelope-narrow", `${id}|environment|Run from the root.`, "--envelope-widen", `${id}|environment|Run anywhere at all.`]);
    assert.equal(crossed.code, "invalid_value", JSON.stringify(crossed));
  }
  assert.deepEqual(goalRecord(root, goalId).envelope.narrow.map((entry) => entry.id), ["ENV-root-only"], "a refused amend changed nothing");
});
