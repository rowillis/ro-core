// Process designer: Rodney Willis
// A plan's `### Behavior delta` names behavior ids. The goals the plan emits
// claim some of them — captured, amended, or retired. The rest used to vanish:
// no goal inherited them, `plan close` never mentioned them, `gdd next` never
// named them. `plan close` now reports them, in two lists, because the two
// kinds are answered differently: an id filed under a bucket carried a
// direction and was not acted on (an unkept forecast), while an id noted
// outside every bucket carried none (deferred work). **Keep** is in neither:
// it forecasts that no goal claims the id, so an unclaimed Keep id is the
// forecast holding. Informational, beside `unresolved_defects` and modelled on
// it — a report, not a gate.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BEHAVIOR_DELTA_BUCKETS, BEHAVIOR_DELTA_CLAIM_BUCKETS, BEHAVIOR_DELTA_HEADING,
  bucketTitle, parseBehaviorDelta, parsePlan,
} from "../lib/plans.mjs";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|remainder fixtures emit goals only to track unclaimed behaviors"];


const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));


function gdd(root, args, { now = "2026-09-08T12:00:00Z" } = {}) {
  const result = spawnSync(
    process.execPath,
    [controller, "--workspace", root, "--actor", "tester", "--now", now, ...args],
    { encoding: "utf8" },
  );
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}


function workspace(t) {
  const root = fixtureDir("gdd-plan-remainder-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  gdd(root, ["init"]);
  return root;
}


/** An active behavior with no defect on it. */
function behavior(root, statement, appliesTo = "src/fixture.ts") {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}


/** A fresh active behavior carrying a defect, ready for `--defect` / `--resolves`. */
function defectBehavior(root, statement) {
  const captured = gdd(root, ["behavior", "capture",
    "--statement", statement, "--applies-to", "src/fixture.ts", "--defect", `${statement} (defect)`]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}


/** Replace an undrafted section's placeholder with real prose, by heading. */
function draft(path, heading) {
  const text = readFileSync(path, "utf8");
  const next = text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[^\\n]*\\n`),
    `## ${heading}\n\nDrafted for the fixture.\n`,
  );
  assert.notEqual(next, text, `no undrafted ## ${heading} in:\n${text}`);
  writeFileSync(path, next);
}


/**
 * Draft the specifications section and write the delta subsection's body,
 * leaving the rest of the document alone. The specifications placeholder sits
 * above the subsection, so both have to move for the section to read drafted.
 */
function specify(path, deltaBody) {
  const text = readFileSync(path, "utf8");
  const at = text.indexOf(`### ${BEHAVIOR_DELTA_HEADING}`);
  assert.notEqual(at, -1, `no delta subsection in:\n${text}`);
  const head = text.slice(0, at).replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications, in full.\n");
  const body = deltaBody === null ? text.slice(at) : `### ${BEHAVIOR_DELTA_HEADING}\n\n${deltaBody}\n`;
  writeFileSync(path, `${head}${body}`);
}


/** An idea-rooted stream plan with every section drafted and the given delta. */
function streamPlan(root, name, deltaBody) {
  const created = gdd(root, ["plan", "new", "--name", name, "--concept", "A stream worth peeling."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  draft(path, "Workflows");
  specify(path, deltaBody);
  return { plan: created.plan, path };
}


/**
 * One slice off a plan, returning the emitted goal id. The goal id is minted
 * from the title, which defaults to the plan's own, so a plan peeled twice
 * needs `--title` on the second slice.
 */
function emit(root, plan, extra = []) {
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan,
    "--outcome", "the slice lands", "--success", "it is observably done", ...extra]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  return emitted.goal_id;
}


const ids = (rows) => (rows || []).map((row) => row.behavior_id);

// verifies: B-0117a540

test("plan close reports nothing when the plan's goals claimed every id it named", (t) => {
  const root = workspace(t);
  const amended = behavior(root, "The exporter writes a header row.");
  const retired = behavior(root, "The exporter writes a trailing blank line.");
  const { plan, path } = streamPlan(root, "fully claimed", [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${amended}\` — the wording stops being accurate.`,
    "",
    "**Replace** — made false by this stream.",
    "",
    `- \`${retired}\` — ends here.`,
  ].join("\n"));

  const goalId = emit(root, plan, ["--retires", retired]);
  const wasAmended = gdd(root, ["behavior", "amend", "--behavior", amended,
    "--statement", "The exporter writes a header row on every sheet.", "--goal", goalId]);
  assert.equal(wasAmended.ok, true, JSON.stringify(wasAmended));
  const removed = gdd(root, ["behavior", "remove", "--behavior", retired, "--reason", "the stream ended it", "--approved-by", "tester"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("unkept_forecast" in closed, false, JSON.stringify(closed));
  assert.equal("deferred_behavior_work" in closed, false, JSON.stringify(closed));
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-0117a540

test("plan close counts a behavior captured with --goal by an emitted goal as claimed", (t) => {
  const root = workspace(t);
  const { plan, path } = streamPlan(root, "capture claims", "**Establish** — new facts.\n\n- a rule the stream makes true");
  const goalId = emit(root, plan);
  const captured = gdd(root, ["behavior", "capture", "--statement", "The exporter paginates at fifty rows.",
    "--applies-to", "src/fixture.ts", "--goal", goalId]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  // The forecast is edited to name the id the goal actually minted, which is
  // the ordinary case: an Establish entry is prose until the capture exists.
  specify(path, `**Establish** — new facts.\n\n- \`${captured.behavior_id}\` — pagination.`);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("unkept_forecast" in closed, false, JSON.stringify(closed));
});

// verifies: B-0117a540

test("plan close reports an id forecast in a bucket and never acted on as an unkept forecast", (t) => {
  const root = workspace(t);
  const missed = behavior(root, "The exporter quotes every field.");
  const { plan, path } = streamPlan(root, "unkept forecast", [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${missed}\` — the wording was supposed to change.`,
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [{ behavior_id: missed, bucket: "Amend" }]);
  assert.equal("deferred_behavior_work" in closed, false, JSON.stringify(closed));
  // A report, not a gate: the status still landed on disk.
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-0117a540

test("a --retires promise the goal never kept is still an unkept forecast", (t) => {
  const root = workspace(t);
  const promised = behavior(root, "The exporter emits a BOM.");
  const { plan } = streamPlan(root, "unkept retirement", `**Replace** — made false.\n\n- \`${promised}\` — ends here.`);
  emit(root, plan, ["--retires", promised]);

  // The goal promised it and did not do it; the behavior is still active.
  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [{ behavior_id: promised, bucket: "Replace" }]);
});

// verifies: B-0117a540

test("plan close reports an id noted outside every bucket as deferred work, with the heading it sat under", (t) => {
  const root = workspace(t);
  const later = behavior(root, "The importer accepts semicolons.");
  const { plan } = streamPlan(root, "deferred work", [
    "**Keep** — still true.",
    "",
    "- nothing in this stream's paths.",
    "",
    "#### Follow-up",
    "",
    `- \`${later}\` — worth a look once the stream lands.`,
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: later, noted_under: "Follow-up" }]);
  assert.equal("unkept_forecast" in closed, false, JSON.stringify(closed));
});

// verifies: B-0117a540

test("an id loose in the subsection's preamble is deferred work with no heading", (t) => {
  const root = workspace(t);
  const loose = behavior(root, "The importer trims trailing whitespace.");
  const { plan } = streamPlan(root, "loose preamble", [
    `Computed over the stream's paths; ${loose} came up and is not part of this stream.`,
    "",
    "**Keep** — still true.",
    "",
    "- nothing else.",
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: loose }]);
});

// verifies: B-0117a540

// `noted_under` is the heading standing over the id, not the first heading in
// the subsection: the variable is reassigned at every `#### `, so each id
// carries the one it was actually written under. Every other `#### ` fixture in
// this file writes exactly one heading, which cannot tell the two apart —
// making `under` first-wins leaves the whole suite green while `plan close`
// sends the reader to a heading the id was never under, which is worse than
// omitting the field.
test("each deferred id carries the heading it was written under, not the first one in the subsection", (t) => {
  const root = workspace(t);
  const soon = behavior(root, "The importer accepts semicolons.");
  const parked = behavior(root, "The importer accepts pipes.");
  const { plan } = streamPlan(root, "two headings", [
    "**Keep** — still true.",
    "",
    "- nothing in this stream's paths.",
    "",
    "#### Follow-up",
    "",
    `- \`${soon}\` — worth a look once the stream lands.`,
    "",
    "#### Parked until the exporter lands",
    "",
    `- \`${parked}\` — nobody is doing this yet.`,
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.deferred_behavior_work, [
    { behavior_id: soon, noted_under: "Follow-up" },
    { behavior_id: parked, noted_under: "Parked until the exporter lands" },
  ]);
});

// verifies: B-0117a540

// The forecast list is keyed by id *and bucket*, which is the difference from
// the noted list below: a bucket that names the same id in two entries made one
// forecast and gets one row, while the same id under two buckets is two
// forecasts written about one behavior — a plan that cannot both be kept — and
// collapsing them would hide half of what the reader has to reconcile.
test("a bucket names a repeated id once, and an id forecast in two buckets is two rows", (t) => {
  const root = workspace(t);
  const repeated = behavior(root, "The exporter quotes every field.");
  const both = behavior(root, "The exporter writes a header row.");
  const { plan } = streamPlan(root, "repeated forecast", [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${repeated}\` — the wording was supposed to change.`,
    `- \`${repeated}\` — and it is worth saying twice.`,
    `- \`${both}\` — corrected here.`,
    "",
    "**Replace** — made false by this stream.",
    "",
    `- \`${both}\` — and ended here, which cannot also be true.`,
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [
    { behavior_id: both, bucket: "Replace" },
    { behavior_id: repeated, bucket: "Amend" },
    { behavior_id: both, bucket: "Amend" },
  ]);
});

// verifies: B-0117a540

// One row per behavior, the same rule `dropped_promises` states beside it: the
// list answers a question about a behavior, not about a line of the document,
// so an id written twice outside every bucket is one piece of deferred work
// reported once. Two identical rows say two distinct things were left behind.
test("an id noted twice outside every bucket is one row, not two", (t) => {
  const root = workspace(t);
  const twice = behavior(root, "The importer accepts semicolons.");
  const { plan } = streamPlan(root, "noted twice", [
    "**Keep** — still true.",
    "",
    "- nothing in this stream's paths.",
    "",
    "#### Follow-up",
    "",
    `- \`${twice}\` — worth a look once the stream lands.`,
    `- \`${twice}\` — and it is worth saying twice.`,
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: twice, noted_under: "Follow-up" }]);
});

// verifies: B-0117a540

test("the two lists are reported side by side and never mixed", (t) => {
  const root = workspace(t);
  const missed = behavior(root, "The exporter sorts by key.");
  const claimed = behavior(root, "The exporter writes UTF-8.");
  const later = behavior(root, "The importer accepts tabs.");
  const { plan } = streamPlan(root, "both kinds", [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${missed}\` — was supposed to change and did not.`,
    `- \`${claimed}\` — did change.`,
    "",
    "#### Follow-up",
    "",
    `- \`${later}\` — noted, no direction given.`,
  ].join("\n"));
  const goalId = emit(root, plan);
  const wasAmended = gdd(root, ["behavior", "amend", "--behavior", claimed,
    "--statement", "The exporter writes UTF-8 without a BOM.", "--goal", goalId]);
  assert.equal(wasAmended.ok, true, JSON.stringify(wasAmended));

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [{ behavior_id: missed, bucket: "Amend" }]);
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: later, noted_under: "Follow-up" }]);
});

// verifies: B-0117a540

// "That no emitted goal captured, amended, or retired" is half of SC-0001, and
// it applies to *both* lists. Every other test here proves it on the forecast
// list; this one proves it on the noted one. Two ids under the same `####`
// heading, one of them amended by an emitted goal: the claimed one is answered
// for and is not outstanding remainder, and only its neighbour is reported.
// Without this, deleting the `claimed` filter from `deferred` leaves the whole
// suite green while `plan close` reports work somebody already did.
test("a noted id an emitted goal claimed is not deferred work, and the one beside it still is", (t) => {
  const root = workspace(t);
  const answered = behavior(root, "The importer accepts commas.");
  const outstanding = behavior(root, "The importer accepts semicolons.");
  const { plan } = streamPlan(root, "noted and claimed", [
    "**Keep** — still true.",
    "",
    "- nothing in this stream's paths.",
    "",
    "#### Follow-up",
    "",
    `- \`${answered}\` — noted, no direction given.`,
    `- \`${outstanding}\` — noted, no direction given.`,
  ].join("\n"));
  const goalId = emit(root, plan);
  const wasAmended = gdd(root, ["behavior", "amend", "--behavior", answered,
    "--statement", "The importer accepts commas and semicolons.", "--goal", goalId]);
  assert.equal(wasAmended.ok, true, JSON.stringify(wasAmended));

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: outstanding, noted_under: "Follow-up" }]);
});

// verifies: B-0117a540

test("an unclaimed Keep id is the forecast holding and is reported as nothing at all", (t) => {
  const root = workspace(t);
  const kept = behavior(root, "The exporter writes one row per record.");
  const { plan, path } = streamPlan(root, "keep holds", [
    "**Keep** — still true after this stream.",
    "",
    `- \`${kept}\` — nothing in this stream touches it.`,
  ].join("\n"));
  emit(root, plan);

  // Keep forecasts that no goal claims the id. Nothing claimed it, so the
  // forecast held exactly as written; calling that an unkept forecast inverts
  // the bucket and buries the actionable rows under the ones that went right.
  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("unkept_forecast" in closed, false, JSON.stringify(closed));
  assert.equal("deferred_behavior_work" in closed, false, JSON.stringify(closed));
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-0117a540

test("a Keep id an emitted goal amended anyway is not reported either -- goal close already caught it", (t) => {
  const root = workspace(t);
  const kept = behavior(root, "The exporter writes one row per record.");
  const { plan } = streamPlan(root, "keep broken", [
    "**Keep** — still true after this stream.",
    "",
    `- \`${kept}\` — the plan said leave it alone.`,
  ].join("\n"));
  const goalId = emit(root, plan);
  const wasAmended = gdd(root, ["behavior", "amend", "--behavior", kept,
    "--statement", "The exporter writes one row per record, header excluded.", "--goal", goalId]);
  assert.equal(wasAmended.ok, true, JSON.stringify(wasAmended));

  // The forecast was broken here, and this report is not where that surfaces:
  // `goal close` computes `unforecast_amended` against the same delta and
  // refuses `plan_divergence_unstated` until the goal states why. Repeating it
  // at plan close under a field named for a remainder would put a question a
  // person already answered a second time, in the wrong words.
  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("unkept_forecast" in closed, false, JSON.stringify(closed));
  assert.equal("deferred_behavior_work" in closed, false, JSON.stringify(closed));
});

// verifies: B-0117a540

test("preserving a behavior is not claiming it, so an Amend id only preserved is still an unkept forecast", (t) => {
  const root = workspace(t);
  const missed = behavior(root, "The exporter names the sheet after the query.");
  const { plan } = streamPlan(root, "preserve is not claim", [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${missed}\` — the wording was supposed to change.`,
  ].join("\n"));
  // `--preserves` is stored as a behavior-linked constraint on the goal, not
  // as a field beside `retires`; the goal kept the promise and the behavior is
  // still active and unamended, which is the plan's forecast unmet.
  const goalId = emit(root, plan, ["--preserves", missed]);
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(
    (goal.constraints || []).some((constraint) => constraint.behavior_id === missed),
    true,
    JSON.stringify(goal.constraints),
  );

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [{ behavior_id: missed, bucket: "Amend" }]);
});

// verifies: B-0117a540

test("an emitted goal whose goal.json will not parse is skipped, not turned into a refusal plan close never had", (t) => {
  const root = workspace(t);
  const missed = behavior(root, "The exporter streams rows to disk.");
  const retired = behavior(root, "The exporter buffers the whole sheet.");
  const { plan, path } = streamPlan(root, "unreadable goal", [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${missed}\` — was supposed to change and did not.`,
    "",
    "**Replace** — made false by this stream.",
    "",
    `- \`${retired}\` — ends here.`,
  ].join("\n"));
  const broken = emit(root, plan);
  const kept = emit(root, plan, ["--retires", retired, "--title", "the second slice of the unreadable stream"]);
  const removed = gdd(root, ["behavior", "remove", "--behavior", retired,
    "--reason", "the second slice ended it", "--approved-by", "tester"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  writeFileSync(join(root, ".gdd/goals", broken, "goal.json"), "{ not json");

  // An informational field must not gate. `unclaimedDefects` beside it reads
  // no goal at all on an idea-rooted plan, so before this report existed the
  // same close returned ok; a broken snapshot must not change that.
  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [{ behavior_id: missed, bucket: "Amend" }]);
  // The readable goal's kept retirement is still counted, so the skip drops
  // only what it could not read.
  assert.equal(ids(closed.unkept_forecast).includes(retired), false, JSON.stringify(closed));
  assert.equal(kept.length > 0, true);
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});


// verifies: B-0117a540
test("a defect-rooted plan with an unreadable goal snapshot refuses exactly as it did before the report existed", (t) => {
  const root = workspace(t);
  const abandonedDefect = defectBehavior(root, "The exporter mangles wide characters.");
  const claimedDefect = defectBehavior(root, "The exporter drops the trailing row.");
  const created = gdd(root, ["plan", "new", "--name", "defect unreadable goal",
    "--defect", claimedDefect, "--defect", abandonedDefect]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  draft(path, "Diagnosis");
  draft(path, "Fix");
  specify(path, "**Amend** — corrected by this batch.\n\n- nothing named yet.");
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "the trailing row survives", "--success", "a ten-row export writes ten rows",
    "--resolves", claimedDefect]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  writeFileSync(join(root, ".gdd/goals", emitted.goal_id, "goal.json"), "{ not json");

  // `unclaimedDefects` reads the goal to answer the defect question and always
  // has; that refusal is not this goal's to change, and the new report must not
  // move it in either direction.
  const closed = gdd(root, ["plan", "close", "--plan", created.plan]);
  assert.equal(closed.ok, false, JSON.stringify(closed));
  assert.doesNotMatch(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-0117a540

test("a plan whose delta subsection is still the stub reports neither list", (t) => {
  const root = workspace(t);
  const { plan, path } = streamPlan(root, "stub delta", null);
  // Left exactly as `plan new` wrote it: the section reads drafted because the
  // prose above the subsection is, and the unwritten subsection forecasts
  // nothing rather than being read for the ids its own instructions mention.
  const parsed = parsePlan(readFileSync(path, "utf8"));
  assert.equal(parsed.sections.specifications.drafted, true);
  assert.equal(parseBehaviorDelta(readFileSync(path, "utf8")).authored, false);
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("unkept_forecast" in closed, false, JSON.stringify(closed));
  assert.equal("deferred_behavior_work" in closed, false, JSON.stringify(closed));
});

// verifies: B-0117a540

test("a plan that emitted no goals is refused before either list is computed", (t) => {
  const root = workspace(t);
  const named = behavior(root, "The exporter escapes newlines.");
  const { plan, path } = streamPlan(root, "no goals", `**Amend** — corrected.\n\n- \`${named}\` — never got a slice.`);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, false, JSON.stringify(closed));
  assert.equal(closed.code, "plan_has_no_goals", JSON.stringify(closed));
  // Nowhere in the refusal, details included: with no goal to have claimed
  // anything, every id the plan named would read as outstanding, which says
  // nothing a reader can use and is not what this refusal is about.
  assert.equal(JSON.stringify(closed).includes(named), false, JSON.stringify(closed));
  assert.match(readFileSync(path, "utf8"), /^> Status: Planning$/m);
});

// verifies: B-0117a540

test("plan close still refuses a plan that is already terminal, and the report changes nothing about that", (t) => {
  const root = workspace(t);
  const named = behavior(root, "The exporter writes CRLF.");
  const { plan } = streamPlan(root, "already closed", `**Amend** — corrected.\n\n- \`${named}\` — never got a slice.`);
  emit(root, plan);
  const first = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(ids(first.unkept_forecast), [named]);

  const again = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(again.ok, false, JSON.stringify(again));
  assert.equal(again.code, "plan_closed", JSON.stringify(again));
});

// verifies: B-4266ddc4, B-0117a540

test("on a defect-rooted plan unresolved_defects and the behavior remainder are reported together, neither disturbing the other", (t) => {
  const root = workspace(t);
  const claimedDefect = defectBehavior(root, "The exporter drops the trailing row.");
  const abandonedDefect = defectBehavior(root, "The exporter mangles wide characters.");
  const missed = behavior(root, "The exporter reads the whole file into memory.");
  const later = behavior(root, "The importer accepts pipes.");

  const created = gdd(root, ["plan", "new", "--name", "export bug bash", "--defect", claimedDefect, "--defect", abandonedDefect]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  draft(path, "Diagnosis");
  draft(path, "Fix");
  // The delta lives under Verification on a defect-rooted plan; the parse
  // reaches it through the same `specifications` key either way.
  specify(path, [
    "**Amend** — corrected by this batch.",
    "",
    `- \`${missed}\` — was supposed to change and did not.`,
    "",
    "#### Follow-up",
    "",
    `- \`${later}\` — noted, no direction given.`,
  ].join("\n"));

  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "the trailing row survives", "--success", "a ten-row export writes ten rows",
    "--resolves", claimedDefect]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));

  const closed = gdd(root, ["plan", "close", "--plan", created.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unresolved_defects, [abandonedDefect]);
  assert.deepEqual(closed.unkept_forecast, [{ behavior_id: missed, bucket: "Amend" }]);
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: later, noted_under: "Follow-up" }]);
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});


// --- The `> Preserves:` half of the same question -----------------------------
// The delta half above asks what the plan said would change and nothing
// changed. This half asks the other kind of promise the same document makes:
// a behavior bound with `--preserves`, which `plan emit` copies onto every
// slice by default and a per-slice `--preserves` override *replaces*. Every
// override is a chance to drop one, and a dropped one vanishes whole — no
// goal carries the constraint, so `constraint_evidence` demands nothing, and
// where no goal's changed paths overlap the behavior `enforceBehaviorOverlap`
// never asks either. Constraint membership is the test, not evidence: a goal
// carrying the constraint is answering for the promise whatever its evidence
// says.

/** Write the plan's `> Preserves:` callout through the command that owns it. */
function preserve(root, plan, ids) {
  const specified = gdd(root, ["plan", "specify", "--plan", plan, ...ids.flatMap((id) => ["--preserves", id])]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  assert.deepEqual(specified.preserves, ids);
}


/** The behavior ids one emitted goal carries as constraints. */
function constraintIds(root, goalId) {
  const goal = JSON.parse(readFileSync(join(root, ".gdd/goals", goalId, "goal.json"), "utf8"));
  return (goal.constraints || []).map((constraint) => constraint.behavior_id).filter(Boolean);
}


/** Force one emitted goal's snapshot to a status, the way the fixture needs it. */
function setStatus(root, goalId, status) {
  const path = join(root, ".gdd/goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...goal, status }, null, 2));
}

// verifies: B-13c37aac

test("a promise every emitted goal inherited is not a dropped promise", (t) => {
  const root = workspace(t);
  const first = behavior(root, "The exporter writes one header row.");
  const second = behavior(root, "The exporter closes the file handle.");
  const { plan, path } = streamPlan(root, "promises inherited", "**Keep** — still true.\n\n- both of them.");
  preserve(root, plan, [first, second]);
  const one = emit(root, plan);
  const two = emit(root, plan, ["--title", "the second slice of the inherited stream"]);

  // Inheritance is the default: neither slice named a flag, so both carry the
  // whole callout and both answer for both promises.
  assert.deepEqual(constraintIds(root, one), [first, second]);
  assert.deepEqual(constraintIds(root, two), [first, second]);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("dropped_promises" in closed, false, JSON.stringify(closed));
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-13c37aac

test("a promise a per-slice --preserves override dropped is reported, and the one it kept is not", (t) => {
  const root = workspace(t);
  const kept = behavior(root, "The exporter writes one header row.");
  const dropped = behavior(root, "The exporter closes the file handle.");
  const { plan, path } = streamPlan(root, "promise dropped by override", "**Keep** — still true.\n\n- both of them.");
  preserve(root, plan, [kept, dropped]);
  // The override replaces rather than adds, so naming one of the two silently
  // leaves the other on no goal at all. This is the whole failure mode.
  const goalId = emit(root, plan, ["--preserves", kept]);
  assert.deepEqual(constraintIds(root, goalId), [kept]);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.dropped_promises, [{ behavior_id: dropped }]);
  // A report, not a gate: the status still landed on disk.
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-13c37aac

test("one live goal carrying the constraint answers for the promise, however many slices narrowed past it", (t) => {
  const root = workspace(t);
  const wide = behavior(root, "The exporter writes one header row.");
  const narrow = behavior(root, "The exporter closes the file handle.");
  const { plan } = streamPlan(root, "one carrier is enough", "**Keep** — still true.\n\n- both of them.");
  preserve(root, plan, [wide, narrow]);
  const first = emit(root, plan);
  emit(root, plan, ["--preserves", narrow, "--title", "the narrowed second slice"]);
  emit(root, plan, ["--preserves", narrow, "--title", "the narrowed third slice"]);
  assert.deepEqual(constraintIds(root, first), [wide, narrow]);

  // The release this mechanism came out of looked exactly like this: seven of
  // nine slices overrode, and every promise survived only because the first
  // slice emitted inherited them all.
  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("dropped_promises" in closed, false, JSON.stringify(closed));
});

// verifies: B-13c37aac

test("a promise only a cancelled goal carries is a dropped promise", (t) => {
  const root = workspace(t);
  const promised = behavior(root, "The exporter writes one header row.");
  const other = behavior(root, "The exporter closes the file handle.");
  const { plan } = streamPlan(root, "cancelled carrier", "**Keep** — still true.\n\n- the header row.");
  preserve(root, plan, [promised]);
  const cancelled = emit(root, plan);
  emit(root, plan, ["--preserves", other, "--title", "the surviving slice of the cancelled stream"]);
  const wasCancelled = gdd(root, ["goal", "cancel", "--goal", cancelled,
    "--reason", "the slice was abandoned before it started", "--approved-by", "tester"]);
  assert.equal(wasCancelled.ok, true, JSON.stringify(wasCancelled));
  // The constraint is still written on the snapshot; what changed is that the
  // goal will never close again, so `constraint_evidence` will never demand
  // anything for it.
  assert.deepEqual(constraintIds(root, cancelled), [promised]);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.dropped_promises, [{ behavior_id: promised }]);
});

// verifies: B-13c37aac

test("a satisfied or accepted goal answers for its promise; a cancelled or migrated one never does", (t) => {
  const root = workspace(t);
  const promised = behavior(root, "The exporter writes one header row.");
  const { plan } = streamPlan(root, "carrier statuses", "**Keep** — still true.\n\n- the header row.");
  preserve(root, plan, [promised]);
  const goalId = emit(root, plan);
  assert.deepEqual(constraintIds(root, goalId), [promised]);

  // A goal that reached `satisfied` or `accepted` is the strongest answer
  // there is: it passed `constraint_evidence` with current passing evidence
  // for this behavior at its own close. `cancelled` and `migrated` are the
  // pair `lib/audit.mjs` treats as abandoned, and answer for nothing.
  for (const [status, answers] of [
    ["active", true], ["paused", true], ["satisfied", true], ["accepted", true],
    ["cancelled", false], ["migrated", false],
  ]) {
    setStatus(root, goalId, status);
    const closed = gdd(root, ["plan", "close", "--plan", plan, "--dry-run"]);
    assert.equal(closed.ok, true, `${status}: ${JSON.stringify(closed)}`);
    assert.equal("dropped_promises" in closed, !answers, `${status}: ${JSON.stringify(closed)}`);
  }
});

// verifies: B-13c37aac

test("a promise whose behavior has since been retired is not a dropped promise", (t) => {
  const root = workspace(t);
  const promised = behavior(root, "The exporter writes one header row.");
  const other = behavior(root, "The exporter closes the file handle.");
  const { plan } = streamPlan(root, "retired promise", "**Keep** — still true.\n\n- the header row.");
  preserve(root, plan, [promised]);
  emit(root, plan, ["--preserves", other]);
  const removed = gdd(root, ["behavior", "remove", "--behavior", promised,
    "--reason", "the rule stopped being true", "--approved-by", "tester"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  // The callout still names it — the document is not rewritten by a
  // retirement — so the report has to decide, and a rule the catalog no longer
  // carries as active cannot be kept or broken. Naming it would send a reader
  // after a behavior with nothing left to preserve.
  assert.equal(JSON.parse(readFileSync(join(root, ".gdd/behaviors", `${promised}.json`), "utf8")).status, "retired");

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("dropped_promises" in closed, false, JSON.stringify(closed));
});

// verifies: B-13c37aac

test("a plan with no Preserves callout reports no dropped promises", (t) => {
  const root = workspace(t);
  const { plan, path } = streamPlan(root, "no preserves callout", "**Keep** — still true.\n\n- nothing bound.");
  emit(root, plan);
  assert.doesNotMatch(readFileSync(path, "utf8"), /^> Preserves:/m);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("dropped_promises" in closed, false, JSON.stringify(closed));
});

// verifies: B-13c37aac

test("a plan that emitted no goals is refused before dropped promises are computed either", (t) => {
  const root = workspace(t);
  const promised = behavior(root, "The exporter writes one header row.");
  const { plan, path } = streamPlan(root, "no goals to preserve", "**Keep** — still true.\n\n- the header row.");
  preserve(root, plan, [promised]);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, false, JSON.stringify(closed));
  assert.equal(closed.code, "plan_has_no_goals", JSON.stringify(closed));
  // With no goal to have carried anything, every promise would read as
  // dropped, which says nothing a reader can use and is not what this refusal
  // is about.
  assert.equal(JSON.stringify(closed).includes(promised), false, JSON.stringify(closed));
  assert.match(readFileSync(path, "utf8"), /^> Status: Specifying$/m);
});

// verifies: B-0117a540, B-13c37aac

test("the three lists are one report: a plan can leave all three kinds behind at once", (t) => {
  const root = workspace(t);
  const missed = behavior(root, "The exporter sorts by key.");
  const later = behavior(root, "The importer accepts tabs.");
  const kept = behavior(root, "The exporter writes one header row.");
  const dropped = behavior(root, "The exporter closes the file handle.");
  const { plan } = streamPlan(root, "all three kinds", [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${missed}\` — was supposed to change and did not.`,
    "",
    "**Keep** — still true.",
    "",
    `- \`${kept}\`, \`${dropped}\` — both bound below.`,
    "",
    "#### Follow-up",
    "",
    `- \`${later}\` — noted, no direction given.`,
  ].join("\n"));
  preserve(root, plan, [kept, dropped]);
  emit(root, plan, ["--preserves", kept]);

  // Three questions with three answers: what the plan said would change and
  // nothing did, what it wrote down without a direction, and what it promised
  // to keep that no goal was asked to keep. A reader who gets one lump gets
  // the wrong answer to two of them.
  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [{ behavior_id: missed, bucket: "Amend" }]);
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: later, noted_under: "Follow-up" }]);
  assert.deepEqual(closed.dropped_promises, [{ behavior_id: dropped }]);
  // A Keep id no goal claimed is still in neither delta list; the promise half
  // is a different question about the same id, answered by the constraint.
  assert.equal(ids(closed.unkept_forecast).includes(kept), false, JSON.stringify(closed));
});


// --- One reader, and what it refuses ----------------------------------------
// `parseBehaviorDelta` is the only thing in this repository that reads a
// bucket lead. `plan close`'s three lists are a second report off the one
// parse `goal close` already makes, so the two commands cannot disagree about
// a line — the defect that made this section necessary was a second, narrower
// vocabulary standing beside the first.
//
// Recognition is closed. `**Keep** — …` at the head of a line is the one
// spelling that opens a bucket, `plan new` writes all four of them, and every
// other spelling of a bucket's name at the head of a line is refused by name
// and by line with the house form quoted back. The tests below are the
// fixtures this goal's own findings and certification passes were written
// from, asked again under that rule: each either classifies exactly as it did,
// or is refused with the line and the fix named, which is the answer a
// non-house-form spelling now gets.

/** One id filed under `lead`, as a whole plan-shaped document. */
const underLead = (lead) => `## Specifications\n\n### ${BEHAVIOR_DELTA_HEADING}\n\n${lead}\n\n- \`B-1234abcd\` — the id under this lead.\n`;


/** The subsection with `body` under one house-form Amend lead. */
const underAmend = (...body) => [
  "## Specifications",
  "",
  `### ${BEHAVIOR_DELTA_HEADING}`,
  "",
  "**Amend** — corrected.",
  "",
  ...body,
].join("\n");


/** Which bucket each id landed in, as `{ "B-…": "amend" }`. */
function filed(parsed) {
  const rows = {};
  for (const name of BEHAVIOR_DELTA_BUCKETS) for (const id of parsed.buckets[name].ids) rows[id] = name;
  return rows;
}


/** Every line number a refusal names, so a fixture's refusal is checked by line. */
const refusedLines = (parsed) => parsed.unreadable
  .map((reason) => /on line (\d+)/.exec(reason))
  .filter(Boolean)
  .map((match) => Number(match[1]));

// verifies: B-8f1e1c37

// What closes a bucket, now that recognition is closed: the next house-form
// lead, a `#### ` heading, or the end of the subsection — and nothing else. A
// bolded closing paragraph is not a lead, so it neither opens a bucket nor
// ends the one above it, and an id it names is filed there. The plan document
// says exactly this at
// `.gdd/plans/2026-09-behaviors-don-t-yet-prevent-regressions.md:398`; this is
// the test that keeps the two from drifting again.
test("only a house-form lead or a #### heading closes a bucket, and a closing paragraph does neither", () => {
  const closing = "**Deviation from this list** is expected, and it names `B-99999abc`.";

  const swallowed = parseBehaviorDelta(underAmend("- `B-11111abc` — goes stale.", "", closing));
  assert.deepEqual(swallowed.unreadable, []);
  assert.deepEqual(filed(swallowed), { "B-11111abc": "amend", "B-99999abc": "amend" });
  assert.deepEqual(swallowed.noted_not_forecast, []);

  // The two things that do close it. A `#### ` heading puts the id outside
  // every bucket, which is where a closing note naming one belongs.
  const heading = parseBehaviorDelta(underAmend(
    "- `B-11111abc` — goes stale.", "", "#### Follow-up", "", closing,
  ));
  assert.deepEqual(heading.unreadable, []);
  assert.deepEqual(filed(heading), { "B-11111abc": "amend" });
  assert.deepEqual(heading.noted_not_forecast, ["B-99999abc"]);
  assert.deepEqual(heading.noted_under, { "B-99999abc": "Follow-up" });

  const lead = parseBehaviorDelta(underAmend(
    "- `B-11111abc` — goes stale.", "", "**Establish** — new facts.", "", closing,
  ));
  assert.deepEqual(lead.unreadable, []);
  assert.deepEqual(filed(lead), { "B-11111abc": "amend", "B-99999abc": "establish" });
});

// verifies: B-8f1e1c37

test("the house form opens a bucket, and nothing else at the head of a line does", () => {
  for (const [lead, bucket] of [
    ["**Keep** — must still be true.", "keep"],
    ["**Replace** — this work is *for* making these sentences false.", "replace"],
    ["**Amend** — still about the same subject.", "amend"],
    ["**Establish** — new facts this work will make true.", "establish"],
    ["**Replace**", "replace"],
    ["**Replace**: the exporter.", "replace"],
    ["**Replace** (this slice) — the exporter.", "replace"],
  ]) {
    const parsed = parseBehaviorDelta(underLead(lead));
    assert.deepEqual(parsed.unreadable, [], lead);
    assert.deepEqual(filed(parsed), { "B-1234abcd": bucket }, lead);
    assert.deepEqual(parsed.noted_not_forecast, [], lead);
  }
});

// verifies: B-8f1e1c37

// FIND-0006. Three of this repository's own plans write `**Replace:** none.`,
// and `plan-policy.md` used to render all four buckets as list items. The old
// reader guessed at them; the closed one refuses them by name and by line,
// which is the visible direction — one edit, with the fix quoted back.
test("the spellings FIND-0006 found in this repository's plans are refused by name and line", () => {
  for (const [lead, bucket] of [
    ["**Replace:** none. The current dashboard JSON shape was never captured as a behavior.", "Replace"],
    ["**Keep:** none. Every behavior that governed `.gdd-app` is retired.", "Keep"],
    ["- **Keep** — must still be true. Bound with `--preserves`.", "Keep"],
    ["- **Replace** — this work is *for* making these sentences false.", "Replace"],
    ["- **Amend** — still about the same subject, no longer accurate as written.", "Amend"],
    ["- **Establish** — new facts this work will make true.", "Establish"],
    ["* **Replace** — the other bullet character.", "Replace"],
    ["1. **Amend** — a numbered list.", "Amend"],
  ]) {
    const parsed = parseBehaviorDelta(underLead(lead));
    assert.equal(parsed.unreadable.length > 0, true, lead);
    assert.match(parsed.unreadable[0], new RegExp(`is not the house form for ${bucket}`), lead);
    assert.match(parsed.unreadable[0], /on line 5/, lead);
    assert.match(parsed.unreadable[0], /write `\*\*\w+\*\* — …` at the start of a line/, lead);
    // No bucket opened, so the id is a remainder rather than a forecast — and
    // the refusal stands beside it saying where the split could not be made.
    assert.deepEqual(filed(parsed), {}, lead);
    assert.deepEqual(parsed.noted_not_forecast, ["B-1234abcd"], lead);
  }
});

// verifies: B-8f1e1c37

// The `unsure` shapes the earlier reader answered by name: a drifted case, a
// name carrying more text inside the emphasis, a hedge. All still unread, and
// now unread with the line and the fix named rather than as a bare lead.
test("the leads the old reader called unsure are refused with the line and the fix", () => {
  for (const lead of [
    "**replace:** the case drifted.",
    "**Replace: the four ids below** — the name carries more text inside the emphasis.",
    "**Replace (none)** — nothing to end this time.",
    "**Amend [see OPT-0007]** — deferred to the option.",
    "**Replace?** — the author was not sure.",
    "**Replace!**",
    "**Replace…** — trailing off.",
    "**Replace...** — the same mark, spelled with three dots.",
    "**Replace? see below** — the hedge in the middle of the run.",
    "**Replace.**",
    "**Replace:**",
  ]) {
    const parsed = parseBehaviorDelta(underLead(lead));
    assert.equal(parsed.unreadable.length > 0, true, lead);
    assert.match(parsed.unreadable[0], /is not the house form for Replace|is not the house form for Amend/, lead);
    assert.deepEqual(refusedLines(parsed), [5], lead);
    assert.deepEqual(filed(parsed), {}, lead);
  }
});

// verifies: B-8f1e1c37

// The other side of the closure, and what it costs: a sentence inside the
// subsection whose first word is a direction is refused too. `**Deviation from
// this list** …` opens on a word that is no direction, so it stays prose.
test("a sentence opening with a direction is refused, and one that does not is prose", () => {
  const prose = parseBehaviorDelta(underLead("**Deviation from this list** is expected; see the note below."));
  assert.deepEqual(refusedLines(prose), []);
  const refused = parseBehaviorDelta(underLead("**Keep is in neither of the first two, claimed or not.** The reason is above."));
  assert.match(refused.unreadable[0], /is not the house form for Keep/);
  assert.deepEqual(refusedLines(refused), [5]);
});

// verifies: B-8f1e1c37

// FIND-0007. A list item cannot close the bucket it stands in: a bolded id or
// a bolded `Note:` at the head of an entry is ordinary markdown, and reading it
// as a paragraph that ends the bucket files every id from there on into the
// wrong list. The closed reader keeps that answer, and keeps it for a bold run
// at column one too, since only a heading or another lead closes a bucket now.
test("a bolded id or note at the head of an entry stays in the bucket it stands in", () => {
  const parsed = parseBehaviorDelta(underAmend(
    "- **B-1234abcd** — the exporter sorts by key.",
    "- **Note:** B-0000ffff also ends.",
    "- and B-2222bbbb, after both of them.",
  ));
  assert.deepEqual(parsed.unreadable, []);
  assert.deepEqual(filed(parsed), {
    "B-1234abcd": "amend", "B-0000ffff": "amend", "B-2222bbbb": "amend",
  });
  assert.deepEqual(parsed.noted_not_forecast, []);
  for (const marker of ["", "- ", "* ", "1. "]) {
    const one = parseBehaviorDelta(underAmend(`${marker}**Note:** B-0000ffff also ends.`));
    assert.deepEqual(one.unreadable, [], marker);
    assert.deepEqual(filed(one), { "B-0000ffff": "amend" }, marker);
  }
});

// verifies: B-8f1e1c37

// FIND-0008 and the separator rounds after it. A bucket word used as a verb
// at the head of an entry kept its ids in the bucket the entry stood in, and
// it still does — the ids are unmoved. What changed is that the line is now
// also refused, because the document does not say which of a label and a
// sentence its author meant. Both halves matter: the ids stay put, and the
// ambiguity is stated instead of guessed at.
test("a bucket word used as a verb keeps its ids in the bucket above, and is refused as well", () => {
  const parsed = parseBehaviorDelta(underAmend(
    "- **Keep** the sort order for B-1234abcd.",
    "- **Replace** the header row of B-0000ffff.",
    "- **Establish** nothing for B-2222bbbb.",
  ));
  assert.deepEqual(filed(parsed), {
    "B-1234abcd": "amend", "B-0000ffff": "amend", "B-2222bbbb": "amend",
  });
  assert.deepEqual(refusedLines(parsed), [7, 8, 9]);
  for (const entry of [
    "- **replace** the header row of B-1234abcd.",
    "- **Keep** the order and **Replace** the header of B-1234abcd.",
    "- **Amend** now takes a flag; see B-1234abcd.",
    "**Keep** the sort order for B-1234abcd.",
  ]) {
    const one = parseBehaviorDelta(underAmend(entry));
    assert.deepEqual(filed(one), { "B-1234abcd": "amend" }, entry);
    assert.deepEqual(refusedLines(one), [7], entry);
  }
});

// verifies: B-8f1e1c37

// The bound the closure keeps: a word that merely begins with a direction is
// prose, confidently, hyphenated straight through. Every one of these was a
// fixture of the round that found `Keep-alive` read as a dressed `Keep`.
test("a bucket's spelling inside a longer word names no bucket and is not refused", () => {
  for (const word of ["Keep-alive", "Replace-with", "Amend-only", "Keepsake", "Establishment"]) {
    const parsed = parseBehaviorDelta(underAmend(
      `- **${word}** rows for B-1234abcd.`,
      "- B-0000ffff loses its second clause.",
    ));
    assert.deepEqual(parsed.unreadable, [], word);
    assert.deepEqual(filed(parsed), { "B-1234abcd": "amend", "B-0000ffff": "amend" }, word);
  }
  // `Keep/Replace` is the one that parts company with the old reader: a slash
  // is not a hyphen, so the head word is `Keep` and the line is refused. The
  // ids are unmoved either way — only the caveat beside them is new.
  const slashed = parseBehaviorDelta(underAmend(
    "- **Keep/Replace** rows for B-1234abcd.",
    "- B-0000ffff loses its second clause.",
  ));
  assert.deepEqual(filed(slashed), { "B-1234abcd": "amend", "B-0000ffff": "amend" });
  assert.deepEqual(refusedLines(slashed), [7]);
});

// verifies: B-8f1e1c37

// The three certification passes that followed FIND-0008 each found one more
// mark the separator gate read wrongly: an opener that opens a word, a mark
// standing apart, two marks, a nesting bracket, a mark longer than one code
// point. Every one of those fixtures is a list item whose bold run is a bucket
// name, so under the closed recognition every one of them gets the same answer
// — the ids stay in the bucket the entry stands in, and the line is refused by
// name and by line. The whole class the three passes were narrowing is gone.
test("every mark the certification passes disagreed about now gets one answer", () => {
  for (const entry of [
    '- **Keep** "the sort order" for B-1234abcd.',
    "- **Keep** *the sort order* for B-1234abcd.",
    "- **Keep** `sortOrder` ordering for B-1234abcd.",
    "- **Keep** (2) the sort order for B-1234abcd.",
    "- **Keep**-alive connections for B-1234abcd.",
    "- **Keep** (unbalanced for B-1234abcd",
    "- **Keep** `B-1234abcd`",
    "- **Keep** (bound on the Preserves callout): B-1234abcd",
    "- **Keep,** the sort order for B-1234abcd.",
    "- **Keep.** B-1234abcd",
    "- **Keep:** B-1234abcd",
    "- **Keep —** B-1234abcd",
    "- **Keep** „die Reihenfolge\" für B-1234abcd.",
    "- **Keep** ¿el orden? para B-1234abcd.",
    "- **Keep** 🔒the sort order for B-1234abcd.",
    "- **Keep** 🔒 B-1234abcd",
    "- **Keep** → B-1234abcd",
    "- **Keep** | B-1234abcd",
    '- **Keep** ("the sort order") for B-1234abcd.',
    "- **Keep** ( the sort order ) for B-1234abcd.",
    '- **Keep** ("B-1234abcd")',
    "- **Keep** ((the sort order)) for B-1234abcd.",
    "- **Keep** (a (nested) aside) for B-1234abcd.",
    "- **Keep** ->the sort order for B-1234abcd.",
    "- **Keep** -> B-1234abcd",
    "- **Keep** -- B-1234abcd",
  ]) {
    const parsed = parseBehaviorDelta(underAmend(entry));
    // The id never leaves the bucket it was written under, whichever way the
    // old gate read the mark. That is the answer all three passes were after.
    assert.deepEqual(filed(parsed), { "B-1234abcd": "amend" }, entry);
    assert.deepEqual(refusedLines(parsed), [7], entry);
    assert.match(parsed.unreadable[0], /is not the house form for Keep/, entry);
  }
});

// verifies: B-8f1e1c37

// The structural reads, unchanged by the closure: a bucket runs to the next
// heading or lead, an id named in a bucket and again outside one is a forecast
// once, and nothing inside a fence is any of it.
test("an id named in a bucket and again outside one is a forecast, reported once", () => {
  const parsed = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "Both mentions point at B-1234abcd.",
    "",
    "**Amend** — corrected.",
    "",
    "- `B-1234abcd` — the one that carries a direction.",
  ].join("\n"));
  assert.deepEqual(filed(parsed), { "B-1234abcd": "amend" });
  assert.deepEqual(parsed.noted_not_forecast, []);
});

// verifies: B-8f1e1c37

test("ids quoted inside a fenced code block are an example, not a forecast", () => {
  const parsed = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "**Amend** — corrected.",
    "",
    "- `B-1234abcd` — the real one.",
    "",
    "```markdown",
    "**Replace** — B-deadbeef",
    "```",
  ].join("\n"));
  assert.deepEqual(filed(parsed), { "B-1234abcd": "amend" });
  assert.deepEqual(parsed.noted_not_forecast, []);
});

// verifies: B-8f1e1c37

test("an unwritten delta forecasts nothing", () => {
  const parsed = parseBehaviorDelta("## Specifications\n\nNo subsection here.");
  assert.equal(parsed.authored, false);
  assert.deepEqual(filed(parsed), {});
  assert.deepEqual(parsed.noted_not_forecast, []);
});

// verifies: B-841accc7

test("the claim buckets are the three that forecast a claim, Keep excluded", () => {
  assert.deepEqual(BEHAVIOR_DELTA_CLAIM_BUCKETS, ["replace", "amend", "establish"]);
  // Every claim bucket is a bucket the parser keys, so the parse and the
  // report cannot drift apart without this failing.
  for (const bucket of BEHAVIOR_DELTA_CLAIM_BUCKETS) assert.ok(BEHAVIOR_DELTA_BUCKETS.includes(bucket));
  assert.equal(BEHAVIOR_DELTA_CLAIM_BUCKETS.includes("keep"), false);
  // And the report says the bucket back in the spelling the plan writes it.
  assert.deepEqual(BEHAVIOR_DELTA_CLAIM_BUCKETS.map(bucketTitle), ["Replace", "Amend", "Establish"]);
});

// verifies: B-0117a540, B-8f1e1c37

// --- The report, end to end, over a lead that is not the house form ---------

test("plan close names a lead that is not the house form, and still closes", (t) => {
  const root = workspace(t);
  const unread = behavior(root, "The exporter sorts by key.");
  const lead = "**Replace: the two ids below** — a lead this parse cannot read.";
  const { plan, path } = streamPlan(root, "unreadable delta lead", `${lead}\n\n- \`${unread}\` — under it.`);
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.match(closed.unreadable_behavior_delta[0], /is not the house form for Replace/);
  assert.match(closed.unreadable_behavior_delta[0], /on line \d+/);
  // The lead opened nothing, so the subsection holds a forecast and no bucket,
  // which is the second thing the reader says it could not settle.
  assert.deepEqual(closed.unreadable_behavior_delta.slice(1), ["a subsection with no bucket in it"]);
  // No bucket opened, so the id is a remainder — reported, with the caveat
  // beside it saying the split could not be made.
  assert.deepEqual(closed.deferred_behavior_work, [{ behavior_id: unread }]);
  assert.equal("unkept_forecast" in closed, false, JSON.stringify(closed));
  // Informational like the three beside it: the transition still happened.
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-0117a540, B-8f1e1c37

test("plan close files a bolded id under an open bucket as an unkept forecast, not deferred work", (t) => {
  const root = workspace(t);
  const first = behavior(root, "The exporter sorts by key.");
  const second = behavior(root, "The exporter writes one header row.");
  const { plan, path } = streamPlan(root, "bolded entries", [
    "**Replace** — these end.",
    "",
    `- **${first}** — the exporter sorts by key.`,
    `- **Note:** ${second} also ends.`,
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unkept_forecast, [
    { behavior_id: first, bucket: "Replace" },
    { behavior_id: second, bucket: "Replace" },
  ]);
  assert.equal("deferred_behavior_work" in closed, false, JSON.stringify(closed));
  assert.equal("unreadable_behavior_delta" in closed, false, JSON.stringify(closed));
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-0117a540, B-8f1e1c37

test("plan close reports the Amend forecast a bolded verb used to hide, and names the line", (t) => {
  const root = workspace(t);
  const first = behavior(root, "The exporter sorts by key.");
  const second = behavior(root, "The exporter writes one header row.");
  const { plan, path } = streamPlan(root, "bolded verbs", [
    "**Amend** — corrected.",
    "",
    `- **Keep** the sort order for ${first}.`,
    `- **Replace** the header row of ${second}.`,
  ].join("\n"));
  emit(root, plan);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  // The forecast is the answer the bolded verb used to hide, unchanged.
  assert.deepEqual(closed.unkept_forecast, [
    { behavior_id: first, bucket: "Amend" },
    { behavior_id: second, bucket: "Amend" },
  ]);
  assert.equal("deferred_behavior_work" in closed, false, JSON.stringify(closed));
  // And the two ambiguous lines are named rather than read one way in silence.
  assert.equal(closed.unreadable_behavior_delta.length, 2, JSON.stringify(closed));
  assert.match(closed.unreadable_behavior_delta[0], /is not the house form for Keep/);
  assert.match(closed.unreadable_behavior_delta[1], /is not the house form for Replace/);
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});

// verifies: B-13c37aac

test("a hand-edited Preserves callout naming a behavior twice reports one dropped promise", (t) => {
  const root = workspace(t);
  const dropped = behavior(root, "The exporter closes the file handle.");
  const kept = behavior(root, "The exporter writes one header row.");
  const { plan, path } = streamPlan(root, "duplicated promise", "**Keep** — still true.\n\n- both of them.");
  preserve(root, plan, [kept, dropped]);
  // `plan specify` binds a set, so a repeat can only come from a hand edit.
  // The list answers a question about a behavior — was any goal asked to keep
  // it — not about a line of the document, so it answers once.
  const text = readFileSync(path, "utf8");
  const doubled = text.replace(`> Preserves: ${kept}, ${dropped}`, `> Preserves: ${kept}, ${dropped}, ${dropped}`);
  assert.notEqual(doubled, text, text);
  writeFileSync(path, doubled);
  assert.deepEqual(parsePlan(doubled).preserves, [kept, dropped, dropped]);
  emit(root, plan, ["--preserves", kept]);

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.dropped_promises, [{ behavior_id: dropped }]);
});

// verifies: B-8f1e1c37

// FIND-0011, the three families the sixth certification pass found in the
// deleted vocabulary. Each was one line spelled two ways that the old reader
// answered with two different confident buckets: a bare id after the name
// against the same id behind a dash, a hedge honoured only when a separator
// followed it, and an emphasis run closed one character later. Two spellings
// of one line cannot give opposite answers, and under the closed recognition
// none of the six opens a bucket at all — the ids stay in the bucket the entry
// stands in, and every one of the six lines is refused by name and by line.
test("the pairs FIND-0011 found answering two ways now answer one way", () => {
  const withEntry = (entry) => parseBehaviorDelta(underAmend(entry, "- B-0000ffff, the entry below it."));
  for (const [left, right] of [
    ["- **Replace** B-1234abcd", "- **Replace** — B-1234abcd"],
    ["- **Replace?** B-1234abcd", "- **Replace?** — B-1234abcd"],
    ["- **Keep** *the sort order for B-1234abcd.*", "- **Keep** *the sort order* for B-1234abcd."],
    ['- **Keep** "the sort order for B-1234abcd."', '- **Keep** "the sort order" for B-1234abcd.'],
    ["- **Keep** (the sort order for B-1234abcd.)", "- **Keep** (the sort order) for B-1234abcd."],
  ]) {
    for (const entry of [left, right]) {
      const parsed = withEntry(entry);
      // Neither spelling opens a bucket, so neither takes the forecast above
      // it away nor swallows the entry below it.
      assert.deepEqual(filed(parsed), { "B-1234abcd": "amend", "B-0000ffff": "amend" }, entry);
      assert.deepEqual(refusedLines(parsed), [7], entry);
    }
    assert.deepEqual(filed(withEntry(left)), filed(withEntry(right)), `${left} !== ${right}`);
  }
});

// verifies: B-0117a540, B-13c37aac, B-4266ddc4

// The informational property, proved over *every* way `plan close` refuses
// rather than over the two the report happens to sit near. Each refusal is
// reached on a plan whose delta names ids under a bucket and outside every
// one, carries a lead the reader will not open a bucket from, and binds a
// Preserves promise no goal carries — the state that produces all four fields
// on a close that succeeds, unreadable included — so a refusal carrying none
// of them is the report declining to speak, not an empty case. And each is the
// refusal the command gave before the report existed: the report adds no code
// of its own.
test("no plan close refusal carries the report, and none is caused by it", (t) => {
  const root = workspace(t);
  const missed = behavior(root, "The exporter sorts by key.");
  const later = behavior(root, "The importer accepts tabs.");
  const dropped = behavior(root, "The exporter closes the file handle.");
  const kept = behavior(root, "The exporter writes one header row.");
  const delta = [
    "**Amend** — corrected by this stream.",
    "",
    `- \`${missed}\` — was supposed to change and did not.`,
    "",
    "#### Follow-up",
    "",
    // Not the house form, so it opens no bucket and is refused by name and by
    // line. It is here so the fourth field is non-empty on the close below,
    // and every refusal above is proved silent against a report that had
    // something to say in all four.
    "**Establish:** — new facts, one day.",
    "",
    `- \`${later}\` — noted, no direction given.`,
  ].join("\n");

  /** Every field the report can add to a `plan close` result. */
  const reportFields = [
    "unkept_forecast", "deferred_behavior_work", "unreadable_behavior_delta", "dropped_promises",
  ];
  const refusesCleanly = (result, code, why) => {
    assert.equal(result.ok, false, `${why}: ${JSON.stringify(result)}`);
    assert.equal(result.code, code, `${why}: ${JSON.stringify(result)}`);
    for (const field of reportFields) {
      assert.equal(field in result, false, `${why} carried ${field}: ${JSON.stringify(result)}`);
    }
  };

  // No plan named, a name that resolves to nothing, and a file that is not a
  // plan: three refusals reached before a delta is ever read.
  refusesCleanly(gdd(root, ["plan", "close"]), "missing_argument", "no --plan");
  refusesCleanly(gdd(root, ["plan", "close", "--plan", "2026-09-no-such-plan"]), "unknown_plan", "unknown plan");
  const strayPath = join(root, ".gdd/plans/2026-09-not-a-plan-at-all.md");
  writeFileSync(strayPath, "This file is not a plan document.\n");
  refusesCleanly(gdd(root, ["plan", "close", "--plan", "2026-09-not-a-plan-at-all"]), "not_a_plan", "not a plan");

  // A real plan document standing outside `.gdd/plans`. Resolution finds it —
  // the third candidate is workspace-relative — and refuses on where it lives,
  // still before any delta is read.
  const { path: exemplar } = streamPlan(root, "the document copied out of the plans directory", delta);
  const outsidePath = join(root, "plan-outside-the-plans-directory.md");
  writeFileSync(outsidePath, readFileSync(exemplar, "utf8"));
  refusesCleanly(
    gdd(root, ["plan", "close", "--plan", "plan-outside-the-plans-directory.md"]),
    "plan_outside_root",
    "plan outside the plans root",
  );

  // A plan that named everything and emitted nothing: the one refusal that
  // stands between a full delta and the report being computed at all.
  const { plan: unpeeled } = streamPlan(root, "refusal with no goals", delta);
  preserve(root, unpeeled, [kept, dropped]);
  refusesCleanly(gdd(root, ["plan", "close", "--plan", unpeeled]), "plan_has_no_goals", "no goals emitted");

  // Dropped, and then closed twice: the dead-plan refusals, each on a plan
  // whose report was non-empty the moment before.
  const { plan: abandoned } = streamPlan(root, "refusal when dropped", delta);
  preserve(root, abandoned, [kept, dropped]);
  emit(root, abandoned, ["--preserves", kept, "--title", "the slice of the dropped stream"]);
  const wasDropped = gdd(root, ["plan", "drop", "--plan", abandoned, "--reason", "the stream is not worth finishing"]);
  assert.equal(wasDropped.ok, true, JSON.stringify(wasDropped));
  refusesCleanly(gdd(root, ["plan", "close", "--plan", abandoned]), "plan_not_alive", "dropped plan");

  const { plan: twice } = streamPlan(root, "refusal when already closed", delta);
  preserve(root, twice, [kept, dropped]);
  emit(root, twice, ["--preserves", kept, "--title", "the slice of the twice-closed stream"]);
  const first = gdd(root, ["plan", "close", "--plan", twice]);
  assert.equal(first.ok, true, JSON.stringify(first));
  // The state really did produce all four fields, so the refusals above are
  // silence rather than an empty report.
  assert.deepEqual(ids(first.unkept_forecast), [missed], JSON.stringify(first));
  assert.deepEqual(ids(first.deferred_behavior_work), [later], JSON.stringify(first));
  assert.deepEqual(ids(first.dropped_promises), [dropped], JSON.stringify(first));
  assert.deepEqual(first.unreadable_behavior_delta.length, 1, JSON.stringify(first));
  assert.match(first.unreadable_behavior_delta[0], /is not the house form for Establish/);
  refusesCleanly(gdd(root, ["plan", "close", "--plan", twice]), "plan_closed", "already closed");

  // Converted 1:1 into a goal instead of peeled: the last of the three
  // dead-plan refusals, and the one this test used to miss.
  const { plan: converted } = streamPlan(root, "refusal when converted", delta);
  preserve(root, converted, [kept, dropped]);
  const toGoal = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", converted,
    "--outcome", "the whole stream lands at once", "--success", "it is observably done"]);
  assert.equal(toGoal.ok, true, JSON.stringify(toGoal));
  refusesCleanly(gdd(root, ["plan", "close", "--plan", converted]), "plan_converted", "converted plan");
});
