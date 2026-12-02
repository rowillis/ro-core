// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BEHAVIOR_DELTA_HEADING, BEHAVIOR_DELTA_STUB, behaviorDeltaBody, opensWithPlaceholder, parseBehaviorDelta, parseOperatingEnvelope, parsePlan, parseWorkList, visibleScanner } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { FIXTURE_NONE, controller, WHY, gdd, workspace, capture, draft, draftSpecs, authorDelta, fillBucket, planWith, redraftDelta, houseFormRefusal, anyHouseFormRefusal, anyStrandedRefusal, strandedRefusal, doubledSubsection, assertReasons, toGoal, emit, close } from "./plan-divergence-fixture.mjs";


// verifies: B-918607a4, B-2a5b5e7a

test("a capture the plan's Establish list does not name refuses until --deviation states it", () => {
  const root = workspace();
  const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "strict establish", `**Establish** — the new facts.\n\n- \`${forecast}\`\n`);
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.equal(refused.details.plan, plan);
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  // Only the direction that actually diverged is named.
  assert.equal(refused.details.unforecast_amended, undefined);
  assert.equal(refused.details.forecast_unmet, undefined);

  const closed = close(root, goalId, ["--deviation", WHY]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.deviation, [WHY]);
  assert.deepEqual(closed.event.payload.plan_divergence, { plan, unforecast_established: [surprise] });
});


// verifies: B-39e04aee

test("an Establish entry written as prose forecasts any capture, and nothing is refused", () => {
  const root = workspace();
  const plan = planWith(root, "prose establish",
    "**Establish** — the new facts.\n\n- the importer rejects a row with no id\n");
  const goalId = toGoal(root, plan);
  capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  capture(root, "The importer reports the first rejected row.", "lib/importer.mjs", ["--goal", goalId]);

  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);
  assert.equal(closed.event.payload.deviation, undefined);
});


// verifies: B-918607a4

test("amending a behavior the plan did not name under Amend diverges; naming it there does not", () => {
  const root = workspace();
  const named = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const unnamed = capture(root, "The exporter sorts rows by id.", "lib/exporter.mjs");
  const plan = planWith(root, "amend forecast",
    `**Amend** — no longer accurate as written.\n\n- \`${named}\`\n\n**Establish** — new facts.\n\n- whatever the work turns up\n`);
  const goalId = toGoal(root, plan);
  gdd(root, ["behavior", "amend", "--behavior", named, "--goal", goalId,
    "--statement", "The exporter writes one row per record, header excluded."]);
  gdd(root, ["behavior", "amend", "--behavior", unnamed, "--goal", goalId,
    "--statement", "The exporter sorts rows by id, descending."]);

  const refused = close(root, goalId);
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_amended, [unnamed]);
  assert.equal(refused.details.forecast_unmet, undefined, "the amend the plan named was made");

  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-75257aab

test("sharpening a sentence the same goal captured is not an unforecast amendment", () => {
  const root = workspace();
  const inherited = capture(root, "The exporter sorts rows by id.", "lib/exporter.mjs");
  const plan = planWith(root, "capture then sharpen",
    "**Establish** — new facts.\n\n- the importer gets a rule, id unknown until it lands\n");
  const goalId = toGoal(root, plan);
  const mine = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  // The reviewer wanted a sharper sentence, so the goal amends its own capture.
  const amended = gdd(root, ["behavior", "amend", "--behavior", mine, "--goal", goalId,
    "--statement", "The importer rejects a row whose id is missing or empty."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));

  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined, "no direction diverged");

  // The exclusion is scoped to what this goal established: a behavior it
  // inherited and amended without the plan naming it still diverges.
  const second = toGoal(root, planWith(root, "capture then sharpen, inherited too",
    "**Establish** — new facts.\n\n- a further rule, id unknown until it lands\n"));
  gdd(root, ["behavior", "amend", "--behavior", inherited, "--goal", second,
    "--statement", "The exporter sorts rows by id, descending."]);
  const refused = close(root, second);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_amended, [inherited]);
});


// verifies: B-39e04aee, B-918607a4

test("an Establish bucket that forecasts nothing forgives no capture, however it is spelled", () => {
  // `- _None._` is the house form for an empty bucket — the form this
  // repository's own plan uses under Replace — and reading it as a sentence
  // that names no id made it forgive every capture instead.
  for (const nothing of ["- _None._", "- None", "_None._", "- **N/A**", "- —"]) {
    const root = workspace();
    const plan = planWith(root, `establish nothing ${nothing}`, `**Establish** — new facts.\n\n${nothing}\n`);
    const goalId = toGoal(root, plan);
    const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

    const refused = close(root, goalId);
    assert.equal(refused.ok, false, `${nothing}: ${JSON.stringify(refused)}`);
    assert.equal(refused.code, "plan_divergence_unstated");
    assert.deepEqual(refused.details.unforecast_established, [surprise]);
    assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
  }

  // The same "nothing" written on the lead-in agrees, as it always did.
  const root = workspace();
  const plan = planWith(root, "establish nothing inline", "**Establish** — _None._\n");
  const goalId = toGoal(root, plan);
  capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  assert.equal(close(root, goalId).code, "plan_divergence_unstated");
});


// verifies: B-39e04aee

test("an Establish forecast written as prose is loose wherever it is written", () => {
  // A bullet, the bucket's own lead-in line, and a paragraph under it are
  // three spellings of one forecast, and they cannot give different answers.
  const written = [
    "**Establish** — the importer gets a validation rule whose id does not exist yet.\n",
    "**Establish**\n\nThe importer gets a validation rule whose id does not exist yet.\n",
    "**Establish** — new facts.\n\n- the importer gets a validation rule\n",
  ];
  for (const delta of written) {
    const root = workspace();
    const plan = planWith(root, `prose establish ${written.indexOf(delta)}`, delta);
    const goalId = toGoal(root, plan);
    capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

    const closed = close(root, goalId);
    assert.equal(closed.ok, true, `${delta}: ${JSON.stringify(closed)}`);
    assert.equal(closed.event.payload.plan_divergence, undefined);
  }
});


// verifies: B-87541d3f

test("a goal id on an entry owns it only when the plan produced that goal", () => {
  // A prose mention of another goal is ordinary writing, not an assignment.
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "prose mention",
    `**Amend** — no longer accurate as written.\n\n- \`${promised}\` — stale since \`GOAL-2026-08-something-else\` landed\n`);
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);

  // Nor does a fragment of a real goal id, which identifies a goal everywhere
  // else in the process but cannot own an entry it does not name.
  const stream = workspace();
  const mine = capture(stream, "The exporter writes one row per record.", "lib/exporter.mjs");
  const streamPlan = planWith(stream, "fragment owner", "**Establish** — new facts.\n\n- whatever the work turns up\n");
  const exporter = emit(stream, streamPlan, "Rework the exporter", ["--preserves", mine]);
  emit(stream, streamPlan, "Rework the importer");
  const fragment = exporter.slice(0, -4);
  assert.match(fragment, /^GOAL-[0-9]{4}-[0-9]{2}-[a-z0-9][a-z0-9-]*[a-z0-9]$/,
    "the fragment is still goal-id-shaped, so it is a token an owner could be read from");
  redraftDelta(join(stream, streamPlan), [
    "**Amend** — no longer accurate as written.",
    "",
    `- \`${mine}\` — amended by \`${fragment}\``,
    "",
  ].join("\n"));

  const scoped = close(stream, exporter);
  assert.equal(scoped.ok, false, JSON.stringify(scoped));
  assert.deepEqual(scoped.details.forecast_unmet, [mine], "unassigned, so read against what the goal was bound to");
});


// verifies: B-918607a4, B-2a5b5e7a

test("a behavior the plan named under Amend and the goal never touched is forecast_unmet", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "unmet amend",
    `**Amend** — no longer accurate as written.\n\n- \`${promised}\`\n`);
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised]);

  const closed = close(root, goalId, ["--deviation", WHY, "--deviation", "the second reason, stated separately from the first"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.deviation.length, 2);
  assert.deepEqual(closed.event.payload.plan_divergence, { plan, forecast_unmet: [promised] });
});


// verifies: B-918607a4

test("retiring a behavior the plan did not name under Replace diverges", () => {
  const root = workspace();
  const doomed = capture(root, "The exporter writes a trailing summary row.", "lib/exporter.mjs");
  const plan = planWith(root, "silent replace", "**Establish** — new facts.\n\n- whatever the work turns up\n");
  const goalId = toGoal(root, plan, ["--retires", doomed]);
  gdd(root, ["behavior", "remove", "--behavior", doomed, "--reason", "the summary row is gone",
    "--approved-by", "Rodney Willis"]);

  const refused = close(root, goalId);
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_retired, [doomed]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-855d337b

test("a goal with no origin.plan is never measured against a forecast", () => {
  const root = workspace();
  const rooted = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs",
    ["--defect", "it writes two rows for a record with a null id"]);
  const started = gdd(root, ["goal", "start", "--title", "fix the exporter", "--slug", "no-plan-goal",
    "--outcome", "The exporter writes one row per record again",
    "--success", "a record with a null id produces one row",
    ...FIXTURE_NONE, "--from-defect", rooted]);
  assert.equal(started.ok, true, JSON.stringify(started));
  gdd(root, ["behavior", "amend", "--behavior", rooted, "--goal", started.goal_id,
    "--statement", "The exporter writes one row per record, null id included.", "--resolves-defect"]);
  capture(root, "The exporter logs a record with a null id.", "lib/exporter.mjs", ["--goal", started.goal_id]);

  const closed = close(root, started.goal_id);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);
});


// verifies: B-855d337b

test("a plan with no Behavior delta subsection, or one still on the stub, computes nothing", () => {
  const root = workspace();
  const bare = gdd(root, ["plan", "new", "--name", "no delta at all", "--concept", "Worth working out."]);
  const barePath = join(root, bare.plan);
  draft(barePath, "Workflows", "An operator runs the export.");
  gdd(root, ["plan", "specify", "--plan", bare.plan]);
  draft(barePath, "Specifications", "One row per record.");
  const bareGoal = toGoal(root, bare.plan);
  capture(root, "The exporter writes one row per record.", "lib/exporter.mjs", ["--goal", bareGoal]);
  assert.equal(close(root, bareGoal).ok, true);

  // The stub the template writes is a forecast nobody has made yet.
  const stub = planWith(root, "delta still a stub",
    "_Not drafted yet — run `gdd behaviors --applies-to <path>` over the paths this stream will touch._\n");
  const stubGoal = toGoal(root, stub);
  capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", stubGoal]);
  const closed = close(root, stubGoal);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);
});


// verifies: B-855d337b

test("a plan the workspace can no longer read leaves the goal closeable", () => {
  const root = workspace();
  const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "vanishing plan", `**Establish**\n\n- \`${forecast}\`\n`);
  const goalId = toGoal(root, plan);
  capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  assert.equal(close(root, goalId).code, "plan_divergence_unstated");

  writeFileSync(join(root, plan), "this is no longer a plan document\n");
  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);
});


// verifies: B-87541d3f

test("a stream plan's Amend list is read against the slice the goal was bound to", () => {
  const root = workspace();
  const mine = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const theirs = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs");
  const plan = planWith(root, "two slices",
    `**Amend** — no longer accurate as written.\n\n- \`${mine}\` — by the exporter goal\n- \`${theirs}\` — by the importer goal\n`);
  const exporter = emit(root, plan, "Rework the exporter", ["--preserves", mine]);
  const importer = emit(root, plan, "Rework the importer", ["--preserves", theirs]);
  assert.notEqual(exporter, importer);

  // The exporter goal does its own half and is not asked about the importer's.
  gdd(root, ["behavior", "amend", "--behavior", mine, "--goal", exporter,
    "--statement", "The exporter writes one row per record, header excluded."]);
  const closed = close(root, exporter);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);

  // The importer goal leaves its own half undone, and that is its divergence.
  const refused = close(root, importer);
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [theirs]);
});


// verifies: B-87541d3f

test("a stream plan that has emitted only its first goal is still a stream", () => {
  const root = workspace();
  const mine = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const theirs = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs");
  const plan = planWith(root, "mid emit",
    `**Amend** — no longer accurate as written.\n\n- \`${mine}\` — by the exporter goal\n- \`${theirs}\` — by the importer goal\n`);
  // Only the first slice exists yet: the `> Goals:` callout names one goal and
  // the plan is still Specifying, which is the window a goal count cannot tell
  // from a 1:1 conversion.
  const exporter = emit(root, plan, "Rework the exporter", ["--preserves", mine]);
  assert.deepEqual(parsePlan(readFileSync(join(root, plan), "utf8")).goals, [exporter]);

  gdd(root, ["behavior", "amend", "--behavior", mine, "--goal", exporter,
    "--statement", "The exporter writes one row per record, header excluded."]);
  // The importer's entry belongs to a slice not emitted yet, so it is not the
  // exporter's to meet and no deviation line is demanded for it.
  const closed = close(root, exporter);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);
});


// verifies: B-87541d3f

test("a plan a goal was started against directly is scoped, since it can still emit", () => {
  const root = workspace();
  const bound = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const loose = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs");
  const plan = planWith(root, "started against",
    `**Amend** — no longer accurate as written.\n\n- \`${bound}\`\n- \`${loose}\`\n`);
  const started = gdd(root, ["goal", "start", "--title", "Rework the exporter", "--slug", "started-from-plan",
    "--outcome", "The export is one row per record and observably so",
    "--success", "the exporter writes one row per record",
    ...FIXTURE_NONE, "--from-plan", plan, "--preserves", bound]);
  assert.equal(started.ok, true, JSON.stringify(started));
  // `goal start --from-plan` never writes the `> Goals:` callout, and the plan
  // is still Specifying, so the entry this goal was not bound to is not its own.
  gdd(root, ["behavior", "amend", "--behavior", bound, "--goal", started.goal_id,
    "--statement", "The exporter writes one row per record, header excluded."]);
  const closed = close(root, started.goal_id);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);
});


// verifies: B-8f1e1c37, B-918607a4

test("an entry written on the bucket's own lead-in line is forecast, not lost", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "inline amend", `**Amend** — \`${promised}\` is stale as written.\n`);
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.code, "plan_divergence_unstated", JSON.stringify(refused));
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-87541d3f

test("a stream plan's Amend entry naming its goal is that goal's, bound or not", () => {
  const root = workspace();
  const mine = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const theirs = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs");
  const plan = planWith(root, "assigned slices", "**Establish** — new facts.\n\n- whatever the work turns up\n");
  const exporter = emit(root, plan, "Rework the exporter");
  const importer = emit(root, plan, "Rework the importer");
  // Written after the emit, because that is when the goal ids exist. Neither
  // behavior is bound to either goal: an amendment binds to nothing at all.
  redraftDelta(join(root, plan), [
    "**Amend** — no longer accurate as written.",
    "",
    `- \`${mine}\` — amended by \`${exporter}\``,
    `- \`${theirs}\` — amended by \`${importer}\``,
    "",
  ].join("\n"));

  // The exporter goal owes its own entry and nothing of the importer's.
  const refused = close(root, exporter);
  assert.equal(refused.code, "plan_divergence_unstated", JSON.stringify(refused));
  assert.deepEqual(refused.details.forecast_unmet, [mine]);

  gdd(root, ["behavior", "amend", "--behavior", mine, "--goal", exporter,
    "--statement", "The exporter writes one row per record, header excluded."]);
  const closed = close(root, exporter);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined);

  // The importer's own entry is still owed by the importer goal alone.
  assert.deepEqual(close(root, importer).details.forecast_unmet, [theirs]);
});


// verifies: B-f2cef3bf

test("--deviation must say something, and a bare flag is a refusal", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "short deviation", `**Amend**\n\n- \`${promised}\`\n`);
  const goalId = toGoal(root, plan);

  const short = close(root, goalId, ["--deviation", "changed my mind"]);
  assert.equal(short.ok, false);
  assert.equal(short.code, "invalid_value");
  assert.deepEqual(short.details.given, ["changed my mind"]);

  const bare = close(root, goalId, ["--deviation"]);
  assert.equal(bare.ok, false);
  assert.equal(bare.code, "missing_argument");

  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4

// The mechanism this round adds: the parser says when it is unsure, and unsure
// is a forecast of zero rather than a forecast of whatever its rules happened
// to produce.
test("a subsection the parser cannot read with confidence says so, and names why", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);

  assert.deepEqual(delta([
    "**Establish** — new facts.",
    "",
    "```markdown",
    "**Establish** — whatever the work turns up",
  ].join("\n")).unreadable, ["unterminated fence"]);

  assert.deepEqual(delta([
    "**Establish** — new facts.",
    "",
    "- `B-00000008`",
    "",
    "<!-- more to come",
  ].join("\n")).unreadable, ["unterminated HTML comment"]);

  assert.deepEqual(delta([
    "**Establish** — new facts.",
    "",
    "<details>",
    "",
    "- `B-00000008`",
  ].join("\n")).unreadable, ["establish holds raw HTML"]);

  // Under a paragraph a run of dashes is a setext heading, which would end the
  // subsection somewhere the heading scan never looked; standing alone it is a
  // thematic break, which is chrome. Which one it is depends on what is above
  // it, and this reader does not decide.
  assert.deepEqual(delta([
    "**Establish** — new facts.",
    "",
    "- `B-00000008`",
    "",
    "---",
  ].join("\n")).unreadable, ["establish holds a thematic break or setext underline"]);

  // A list that starts nested inside something that is not there: every deeper
  // bullet folds into the entry above it, and here there is no entry above it.
  assert.deepEqual(delta([
    "**Establish** — new facts.",
    "",
    "  - `B-00000008`",
    "",
    "- `B-00000009`",
  ].join("\n")).unreadable, ["establish holds a sub-bullet with no entry above it"]);

  // Confidence is a property of the whole subsection: a shape with no rule in
  // Keep means the segmenter's rules are in question, not that Keep is odd.
  const elsewhere = delta([
    "**Keep** — still true.",
    "",
    "<details>",
    "",
    "- `B-00000008`",
    "",
    "**Establish** — new facts.",
    "",
    "- `B-00000009`",
  ].join("\n"));
  assert.equal(elsewhere.confident, false);
  assert.deepEqual(elsewhere.unreadable, ["keep holds raw HTML"]);
});


// verifies: B-eeb1f9f4, B-39e04aee, B-918607a4

test("an Establish bucket the parser cannot read forecasts zero, not anything", () => {
  const root = workspace();
  const plan = planWith(root, "unreadable establish", [
    "**Establish** — new facts.",
    "",
    "```markdown",
    "**Establish** — whatever the work turns up",
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

  // Read as loose prose — what an unterminated fence used to leave behind —
  // this bucket forgave the capture in silence. Read as unsure, it forecasts
  // zero and the capture has to be stated.
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.deepEqual(refused.details.unreadable, ["unterminated fence"],
    "the refusal names what the parser could not read, so the deviation line can answer it");

  const closed = close(root, goalId, ["--deviation", WHY]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.plan_divergence, {
    plan, unreadable: ["unterminated fence"], unforecast_established: [surprise],
  });
});


// verifies: B-eeb1f9f4, B-918607a4

test("an unterminated fence that hides the whole subsection is unsure, not absent", () => {
  const root = workspace();
  const plan = planWith(root, "hidden subsection", "**Establish** — new facts.\n\n- _None._\n");
  const path = join(root, plan);
  // The fence opens above the subsection, so the `### Behavior delta` heading
  // is inside it and the parser finds no subsection at all. "It looks absent"
  // and "I cannot tell" are opposite claims, and reading the second as the
  // first is what let a broken document forgive every capture.
  const text = readFileSync(path, "utf8");
  writeFileSync(path, text.replace(`### ${BEHAVIOR_DELTA_HEADING}`,
    `\`\`\`markdown\n### ${BEHAVIOR_DELTA_HEADING}`));
  const hidden = parseBehaviorDelta(readFileSync(path, "utf8"));
  assert.equal(hidden.present, false, "the heading is inside the fence");
  assert.equal(hidden.confident, false);

  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-8f1e1c37

// The other half of the rule, and the one that keeps it honest: a plan written
// the way plans are written is still read confidently and still measured the
// way it was. "Unsure" that fired on everything would be the same vacuous
// forecast in the opposite direction.
test("a normally written plan is read confidently and measured as before", () => {
  const root = workspace();
  const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "ordinary plan", [
    "Computed from `behaviors --applies-to` over `lib/exporter.mjs`.",
    "",
    "**Keep** — still true when this lands.",
    "",
    "- `B-00000001` — the exporter opens the file once",
    "",
    "**Replace** — made false by this work.",
    "",
    "- _None._ Nothing in the set becomes wholly false.",
    "",
    "**Amend** — stale as written.",
    "",
    "- _None._",
    "",
    "**Establish** — new facts, captured after the code lands.",
    "",
    `- \`${forecast}\``,
    "",
  ].join("\n"));
  const path = join(root, plan);
  const parsed = parseBehaviorDelta(readFileSync(path, "utf8"));
  assert.equal(parsed.confident, true, JSON.stringify(parsed.unreadable));
  assert.deepEqual(parsed.unreadable, []);
  assert.deepEqual(parsed.buckets.establish, { ids: [forecast], entries: 1, unnamed: 0, owners: {} });
  assert.deepEqual(parsed.buckets.replace, { ids: [], entries: 0, unnamed: 0, owners: {} });

  // Strict against the id it named: the forecast capture closes clean, and a
  // second one does not.
  const goalId = toGoal(root, plan);
  assert.equal(close(root, goalId).ok, true, "a plan that forecast nothing new is not refused");
});


// verifies: B-34b30cc0, B-eeb1f9f4, B-8f1e1c37

test("this repository's own plan for this mechanism is read confidently", () => {
  const planPath = fileURLToPath(new URL("../../.gdd/plans/2026-09-behaviors-don-t-yet-prevent-regressions.md",
    import.meta.url));
  // The document lives in this repository's `.gdd/`, which a repository that
  // installed the process does not have (B-34b30cc0 records that the shipped
  // suite still passes there). Where it is present it is the
  // fixture that matters most: the real plan this mechanism was built for,
  // 48KB of prose, tables, mermaid fences, and prose *about* HTML comments and
  // fences written inside code spans.
  if (!existsSync(planPath) || repoKind(fileURLToPath(new URL("../../", import.meta.url))).kind !== "process_source") return;
  const parsed = parseBehaviorDelta(readFileSync(planPath, "utf8"));
  assert.deepEqual(parsed.unreadable, [], "the real plan carries no shape the parser cannot read");
  assert.equal(parsed.confident, true);
  assert.equal(parsed.authored, true);
  // Measured exactly as it was before confidence existed: Establish is eight
  // sentences naming no id — one per OPT- option this stream forecast, the
  // eighth being OPT-0009 — so it is loose; Keep and Amend name theirs.
  assert.deepEqual(parsed.buckets.establish, { ids: [], entries: 8, unnamed: 8, owners: {} });
  assert.equal(parsed.buckets.keep.ids.length, 10);
  assert.deepEqual(parsed.buckets.amend.ids, ["B-32f943f0", "B-d673d935"]);
  assert.deepEqual(parsed.buckets.replace, { ids: [], entries: 0, unnamed: 0, owners: {} });

  // The line that used to break it: `<!--` inside a code span is text a reader
  // sees, not markup, so it opens no comment and swallows no headings.
  assert.deepEqual(parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "**Amend** — no longer accurate as written.",
    "",
    "- `B-00000008` — the row saying an unterminated `<!--` in a sample is not markup",
    "",
  ].join("\n")).buckets.amend.ids, ["B-00000008"]);
});


// What one plan document must satisfy to stand in the corpus, judged against
// its own text rather than a pinned filename. The subsection is located by the
// controller's own `behaviorDeltaBody`, so fences, comments and heading
// spellings are decided exactly as the parser decides them. A subsection the
// parser, reading through its placeholder, finds anything written in has been
// written, so it must read authored whatever its opening paragraph says.
function assertPlanReadsAsWritten(file, text) {
  const parsed = parseBehaviorDelta(text);
  assert.deepEqual(parsed.unreadable, [], `${file} carries a shape the reader will not settle`);
  assert.equal(parsed.confident, true, file);
  const body = behaviorDeltaBody(text);
  assert.equal(Boolean(parsed.present), body !== null, `${file}: whether a Behavior delta subsection is present`);
  if (body === null) return parsed;
  // Whether the placeholder still opens it is read off the text a reader sees
  // — the parser's own `opensWithPlaceholder` — so a comment or a wrap in or
  // before the placeholder decides nothing.
  const opened = body.length > 0 && !opensWithPlaceholder(body.split(/\r?\n/));
  // Whether anything was written under the placeholder is the parser's own
  // question, asked through it: `throughPlaceholder` reads the buckets by the
  // same rules `goal close` uses — fences, samples and comments decided by the
  // one visible-text pass — where an ordinary parse stops at the placeholder.
  // Written means a bucket holding an entry or an id, anything the parser
  // cannot read, a behavior id it found outside every bucket (the placeholder
  // paragraph included), or a lead-in carrying a forecast on its own line.
  // This test reads nothing itself.
  const through = parseBehaviorDelta(text, { throughPlaceholder: true });
  const filled = through.unreadable.length > 0
    || Object.values(through.buckets).some((bucket) => bucket.entries > 0 || bucket.ids.length > 0)
    || through.noted_not_forecast.length > 0
    || through.leads.some((lead) => lead.forecast);
  assert.equal(parsed.authored, opened || filled,
    `${file} reads ${parsed.authored ? "authored" : "stub"} against its own text${filled ? " (it fills a bucket)" : ""}`);
  return parsed;
}


// The shapes a certifier used to slip past the corpus case: seven documents
// that keep the placeholder paragraph but fill a bucket in a spelling the old
// hand-rolled scan missed, and three well-formed documents its own heading and
// fence scan misread. Siblings of each are included.
// verifies: B-eeb1f9f4
test("a plan is judged against its own text: a filled bucket must read authored, a parser-read heading is found", () => {
  const preface = "# Scratch\n\n## Specifications\n\n";
  const stub = "_Not drafted yet — placeholder._\n\n";
  const written = "**Establish** — The exporter writes one row per record.\n";
  const mustFail = {
    colon: "**Amend**: B-12345678\n",
    nospace: "**Amend** —B-12345678\n",
    tab: "**Amend**\t— B-12345678\n",
    paren: "**Amend** (this slice) — B-12345678\n",
    list: "**Amend**\n\n- B-12345678\n",
    noneSuffix: "**Amend** — _None yet._ B-12345678\n",
    noneList: "**Amend** — _None yet._\n\n- B-12345678\n",
    enDash: "**Keep** – the exporter stays fast\n",
    hyphen: "**Establish** - a new rule\n",
    lowercaseId: "**Replace** — b-12345678 and B-abcdef01\n",
    houseKeep: "**Keep** — the exporter stays fast\n",
    houseReplace: "**Replace** — the old exporter row format\n",
    houseAmend: "**Amend** — the exporter statement is stale\n",
    houseEstablish: "**Establish** — The exporter writes one row per record.\n",
    houseList: "**Establish** — new facts.\n\n- The exporter writes one row per record.\n",
    // Beyond the house form: the parser, re-reading without the placeholder,
    // refuses these labels as unreadable, and that counts as written too.
    lower: "**establish** — The exporter writes one row per record.\n",
    upper: "**ESTABLISH** — The exporter writes one row per record.\n",
    underscore: "__Establish__ — The exporter writes one row per record.\n",
    html: "<b>Establish</b> — The exporter writes one row per record.\n",
    entity: "**Est&#97;blish** — The exporter writes one row per record.\n",
    fullwidth: "**Ｅｓｔａｂｌｉｓｈ** — The exporter writes one row per record.\n",
    tableSecond: "| Direction | Establish | The exporter writes one row per record. |\n",
    taskChecked: "- [x] **Establish** — The exporter writes one row per record.\n",
    noneListKeep: "**Keep** — _None yet._\n\n- The exporter writes one row per record.\n",
    noneListReplace: "**Replace** — _None yet._\n\n- The exporter writes one row per record.\n",
    noneListAmend: "**Amend** — _None yet._\n\n- The exporter writes one row per record.\n",
    noneListEstablish: "**Establish** — _None yet._\n\n- The exporter writes one row per record.\n",
    leadComment: "**Establish** — The exporter writes one row per record.\n\n<!-- explanation -->\n",
    idInPreamble: "Touches B-12345678 only.\n\n**Keep** — _None yet._\n",
    stubPlusMore: "**Keep** — _None yet._ Still true when this work lands; bind the at-risk subset with `--preserves`. Also B-12345678.\n",
  };
  for (const [name, bucket] of Object.entries(mustFail)) {
    const text = `${preface}### Behavior delta\n\n${stub}${bucket}`;
    assert.throws(() => assertPlanReadsAsWritten(name, text), /fills a bucket|reads stub/, name);
  }
  // The placeholder is only its own lines, and every copy of it goes: a lead
  // written straight under it, with no blank between, is still a bucket, and
  // a second placeholder paragraph does not hide the bucket below it.
  for (const name of ["Keep", "Replace", "Amend", "Establish"]) {
    const text = `${preface}### Behavior delta\n\n_Not drafted yet — placeholder._\n**${name}** — The exporter writes one row per record.\n`;
    assert.throws(() => assertPlanReadsAsWritten(`noBlank${name}`, text), /fills a bucket|reads stub/, name);
  }
  // The placeholder ends where its emphasis closes, whatever follows on its
  // line; and a lead-in carrying content counts as written even where a
  // sample or an aside under it makes the parser read it as a label.
  const filledLead = (name) => `**${name}** — The exporter writes one row per record.`;
  for (const name of ["Keep", "Replace", "Amend", "Establish"]) {
    for (const [shape, text] of Object.entries({
      placeholderComment: `_Not drafted yet — placeholder._ <!-- note -->\n${filledLead(name)}\n`,
      placeholderProse: `_Not drafted yet — placeholder._ trailing note.\n${filledLead(name)}\n`,
      placeholderMultiline: `_Not drafted yet — placeholder._ <!-- a\nb -->\n${filledLead(name)}\n`,
      placeholderWrapped: `_Not drafted yet — a placeholder\nwrapped over two lines._\n${filledLead(name)}\n`,
      placeholderCodeSpan: `_Not drafted yet — replace every \`_None yet._\` here._\n${filledLead(name)}\n`,
      leadFence: `${stub}${filledLead(name)}\n\n\`\`\`\nsample\n\`\`\`\n`,
      leadIndent: `${stub}${filledLead(name)}\n\n    sample\n`,
      leadQuote: `${stub}${filledLead(name)}\n\n> an aside\n`,
      leadComment: `${stub}${filledLead(name)}\n\n<!-- a\nb -->\n`,
      splitLeadFence: `${stub}**${name}** — The exporter <!-- a\nb -->writes one row per record.\n\n\`\`\`\nsample\n\`\`\`\n`,
      splitLeadIndent: `${stub}**${name}** — The exporter <!-- a\nb -->writes one row per record.\n\n    sample\n`,
      splitLeadQuote: `${stub}**${name}** — The exporter <!-- a\nb -->writes one row per record.\n\n> an aside\n`,
    })) {
      assert.throws(() => assertPlanReadsAsWritten(`${shape}${name}`, `${preface}### Behavior delta\n\n${text}`),
        /fills a bucket|reads stub/, `${shape} ${name}`);
    }
  }
  // An id a reader sees anywhere counts, placeholder paragraphs included; a
  // fenced example is not text, whatever it holds.
  for (const [shape, text] of Object.entries({
    placeholderId: "_Not drafted yet — B-12345678 is at risk._\n\n**Keep** — _None yet._\n",
    placeholderIdWrapped: "_Not drafted yet — a placeholder\nnaming B-12345678._\n\n**Keep** — _None yet._\n",
    placeholderIdSecond: `${stub}_Not drafted yet — B-12345678._\n\n**Keep** — _None yet._\n`,
    placeholderIdIndented: "_Not drafted yet — a placeholder\n    naming B-12345678._\n\n**Keep** — _None yet._\n",
    placeholderIdTabbed: "_Not drafted yet — a placeholder\n\tnaming B-12345678._\n\n**Keep** — _None yet._\n",
    // A placeholder holding a comment that spans lines hides nothing below it.
    commentedPlaceholderBullets: "_Not drafted yet — placeholder <!-- example\ncomment --> text._\n\n**Establish** —\n\n- The exporter writes a row.\n",
    commentedPlaceholderOrdered: "_Not drafted yet — placeholder <!-- a\nb --> text._\n\n**Establish** —\n\n1. The exporter writes a row.\n",
    commentedPlaceholderTask: "_Not drafted yet — placeholder <!-- a\nb --> text._\n\n**Establish** —\n\n- [x] The exporter writes a row.\n",
    commentedPlaceholderNoneList: "_Not drafted yet — placeholder <!-- a\nb --> text._\n\n**Keep** — _None yet._\n\n- The exporter writes a row.\n",
    commentedPlaceholderProse: "_Not drafted yet — placeholder <!-- a\nb --> text._\n\n**Establish** —\n\nThe exporter writes a row.\n",
    commentSplitPrefix: "_Not drafted yet<!-- a\nb --> — placeholder._\n\n**Establish** —\n\n- The exporter writes a row.\n",
  })) {
    assert.throws(() => assertPlanReadsAsWritten(shape, `${preface}### Behavior delta\n\n${text}`), /fills a bucket|reads stub/, shape);
  }
  for (const [shape, text] of Object.entries({
    emptyFencedComment: `${stub}**Keep** — _None yet._\n\n\`\`\`\n<!-- a literal comment opener\n\`\`\`\n`,
    emptyFencedLead: `${stub}**Keep** — _None yet._\n\n\`\`\`\n**Establish** — The exporter writes one row per record.\n\`\`\`\n`,
    emptyFencedId: `${stub}**Keep** — _None yet._\n\n\`\`\`\n- B-12345678\n\`\`\`\n`,
    commentBeforeSample: `${stub}**Keep** — _None yet._\n<!-- c -->\n    <!-- a literal sample\n`,
    fencedPlaceholder: `${stub}**Keep** — _None yet._\n\n\`\`\`\n_Not drafted yet — an example never closed\n\`\`\`\n`,
    tildeFencedPlaceholder: `${stub}**Keep** — _None yet._\n\n~~~\n_Not drafted yet — an example never closed\n~~~\n`,
    commentedPlaceholder: `${stub}**Keep** — _None yet._\n\n<!--\n_Not drafted yet — an example never closed\n-->\n`,
    sampledPlaceholder: `${stub}**Keep** — _None yet._\n\n    _Not drafted yet — an example never closed\n`,
    // An indented example directly under a heading or a lead-in is a sample:
    // the ids in it are no one's.
    headingSample: `${stub}**Keep** — _None yet._\n\n#### Example\n    - B-12345678\n`,
    headingSampleTab: `${stub}**Keep** — _None yet._\n\n###### Example\n\t- B-12345678\n`,
    leadSample: `${stub}**Keep** — _None yet._\n    - B-12345678\n`,
    leadSampleTab: `${stub}**Keep** — _None yet._\n\t- B-12345678\n`,
  })) {
    assert.doesNotThrow(() => assertPlanReadsAsWritten(shape, `${preface}### Behavior delta\n\n${text}`), shape);
  }
  // The placeholder is recognised on the text a reader sees: a comment before
  // it or inside it, or a wrap within it, still reads as the placeholder — so
  // a filled bucket under it fails, and a bare one stays a stub.
  for (const opening of [
    "<!-- note -->\n\n_Not drafted yet — placeholder._\n\n",
    "_Not draf<!-- x -->ted yet — placeholder._\n\n",
    "_Not draf<!-- x\ny -->ted yet — placeholder._\n\n",
    "_Not drafted\nyet — placeholder._\n\n",
  ]) {
    for (const name of ["Keep", "Replace", "Amend", "Establish"]) {
      for (const content of [filledLead(name), `**${name}** —\n\n- The exporter writes a row.`, `**${name}** — _None yet._\n\n#### Follow-up\n\n- B-12345678`]) {
        const text = `${preface}### Behavior delta\n\n${opening}${content}\n`;
        assert.equal(parseBehaviorDelta(text).authored, false, `${JSON.stringify(opening)} is still the placeholder`);
        assert.throws(() => assertPlanReadsAsWritten(`${name}`, text), /fills a bucket|reads stub/, `${JSON.stringify(opening)} ${content}`);
      }
    }
    assert.doesNotThrow(() => assertPlanReadsAsWritten("bare", `${preface}### Behavior delta\n\n${opening}**Keep** — _None yet._\n`), opening);
  }
  const repeated = `${preface}### Behavior delta\n\n${stub}${stub}${written}`;
  assert.throws(() => assertPlanReadsAsWritten("repeatedPlaceholder", repeated), /fills a bucket|reads stub/);
  const mustPass = {
    headingComment: `${preface}### Behavior delta <!-- note -->\n\n${written}`,
    headingEmphasisSpace: `${preface}### ** Behavior delta **\n\n${written}`,
    fenceInfo: `${preface}\`\`\`markdown\n\`\`\`not-a-close\n### Behavior delta\n\n_Not drafted yet — example._\n\`\`\`\n\n### Behavior delta\n\n${written}`,
    headingColon: `${preface}### Behavior delta:\n\n${written}`,
    headingClosed: `${preface}### Behavior delta ###\n\n${written}`,
    tildeFence: `${preface}~~~\n### Behavior delta\n~~~\n\n### Behavior delta\n\n${written}`,
    untouchedStub: `${preface}${BEHAVIOR_DELTA_STUB}\n`,
    noneSingle: `${preface}### Behavior delta\n\n${stub}**Establish** — _None yet._\n`,
    noneAll: `${preface}### Behavior delta\n\n${stub}**Keep** — _None yet._\n\n**Replace** — _None yet._\n\n**Amend** — _None yet._\n\n**Establish** — _None yet._\n`,
    hiddenExample: `${preface}### Behavior delta\n\n${stub}**Establish** — _None yet._\n\n<!-- e.g.\n**Establish** — The exporter writes one row per record.\n-->\n`,
    hiddenInline: `${preface}### Behavior delta\n\n${stub}**Keep** — _None yet._ <!-- B-12345678 later -->\n`,
    multiLinePlaceholder:`${preface}### Behavior delta\n\n_Not drafted yet — a placeholder\nwrapped over two lines._\n\n**Keep** — _None yet._\n`,
    noSubsection: `${preface}Nothing forecast.\n`,
  };
  for (const [name, text] of Object.entries(mustPass)) {
    assert.doesNotThrow(() => assertPlanReadsAsWritten(name, text), name);
  }
  assert.equal(assertPlanReadsAsWritten("untouchedStub", mustPass.untouchedStub).authored, false);
  assert.equal(assertPlanReadsAsWritten("headingComment", mustPass.headingComment).authored, true);
});


// The migration measurement, kept as a test rather than run once by hand: the
// closed recognition has to be a rule this repository's own documents already
// satisfy, or it is a rule that arrived by breaking the corpus it governs.
// Every document under `.gdd/plans` is read, and none of them may carry a
// reason the reader cannot settle; whether each reads authored or stub is
// judged against its own text, never against a pinned list of filenames.
// verifies: B-34b30cc0, B-eeb1f9f4
test("every plan document in this repository is read without a reason against it", (t) => {
  const plans = fileURLToPath(new URL("../../.gdd/plans", import.meta.url));
  // The count and the authored set below are this process-source repository's
  // own; a repository that installed the process rather than building it has
  // its own plans, or none, so the case does not apply there.
  if (!existsSync(plans) || repoKind(fileURLToPath(new URL("../../", import.meta.url))).kind !== "process_source") return;
  const files = readdirSync(plans).filter((name) => name.endsWith(".md")).sort();
  assert.ok(files.length >= 19, `${files.length} plan documents found`);
  const authored = [];
  for (const file of files) {
    const parsed = assertPlanReadsAsWritten(file, readFileSync(join(plans, file), "utf8"));
    if (parsed.authored) authored.push(file);
  }
  // Regression anchors that must stay in the corpus and keep their reading:
  // the queue peel, the stream this mechanism was built for, and the diagrams
  // plan read authored; plans predating the template read `present: false`,
  // the shape `planForecast` returns null for — a plan that never forecast is
  // never measured against one.
  for (const file of [
    "2026-09-a-queue-names-the-next-ready-work.md",
    "2026-09-behaviors-don-t-yet-prevent-regressions.md",
    "2026-09-plans-carry-diagrams.md",
  ]) {
    assert.ok(files.includes(file), `authored specimen ${file} is still in the corpus`);
    assert.ok(authored.includes(file), `authored specimen ${file} reads authored`);
  }
  for (const file of ["2026-08-adversarial-certification.md", "2026-09-bulk-build-a-release.md"]) {
    assert.ok(files.includes(file), `stub specimen ${file} is still in the corpus`);
    assert.ok(!authored.includes(file), `stub specimen ${file} reads stub`);
  }
  t.diagnostic(`${files.length} plan documents read, ${authored.length} with an authored delta`);
});


// verifies: B-eeb1f9f4, B-918607a4

// A forecast the parser could not read is itself the difference to state.
// Zeroing Establish alone charged only a goal that captured something: a goal
// that captured nothing paid nothing at all, and the three directions read off
// the untrusted parse went on being measured as though it were trustworthy.
// goal close reads the bucket through the same parser, so a list under a
// lead-in claiming emptiness is refused by name at close, and a forecast
// written above a comment is measured rather than dropped.
// verifies: B-39e04aee, B-55f606c0
test("goal close refuses a list under an emptiness lead-in and keeps a forecast above a comment", () => {
  const root = workspace();
  const listed = planWith(root, "list under none", [
    "**Establish** — _None yet._",
    "",
    "- The exporter writes one row per record.",
    "",
  ].join("\n"));
  const listedGoal = toGoal(root, listed);
  const refused = close(root, listedGoal);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some((reason) => /says it forecasts nothing/.test(reason)),
    JSON.stringify(refused.details));

  const other = workspace();
  const commented = planWith(other, "forecast over comment", [
    "**Establish** — The exporter writes one row per record.",
    "",
    "<!-- explanation -->",
    "",
  ].join("\n"));
  const commentedGoal = toGoal(other, commented);
  capture(other, "The exporter writes one row per record.", "lib/exporter.mjs", ["--goal", commentedGoal]);
  const closed = close(other, commentedGoal);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined, "the loose Establish forecast covers the capture");
});


// verifies: B-eeb1f9f4, B-918607a4
test("an unreadable forecast is stated at close even when the goal did nothing", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "swallowed promise", [
    "**Establish** — new facts.",
    "",
    "- _None._",
    "",
    "```text",
    "a sample whose fence is never closed",
    "",
    "**Amend** — no longer accurate as written.",
    "",
    `- \`${promised}\` — stale once the exporter is rewritten`,
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);

  // The fence swallows the Amend bucket, so `amend.ids` is empty and the
  // promise is invisible: nothing was captured, nothing amended, nothing
  // retired, and every direction comes back empty. The close used to return
  // ok with no plan_divergence and no reason recorded anywhere.
  const parsed = parseBehaviorDelta(readFileSync(join(root, plan), "utf8"));
  assert.equal(parsed.confident, false);
  assert.deepEqual(parsed.buckets.amend.ids, [], "the fence hid the promise from the parser");

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unreadable, ["unterminated fence"]);
  assert.ok(refused.message.includes("could not be read"), refused.message);
  for (const direction of ["unforecast_established", "unforecast_amended", "unforecast_retired", "forecast_unmet"]) {
    assert.equal(refused.details[direction], undefined, `${direction} is empty; the refusal is the unreadable forecast itself`);
  }

  const closed = close(root, goalId, ["--deviation", WHY]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.plan_divergence, { plan, unreadable: ["unterminated fence"] });

  // The same document with the fence closed is read confidently again, and
  // the promise it carries is held against the goal in the ordinary way.
  redraftDelta(join(root, plan), [
    "**Establish** — new facts.",
    "",
    "- _None._",
    "",
    "```text",
    "a sample whose fence is closed",
    "```",
    "",
    "**Amend** — no longer accurate as written.",
    "",
    `- \`${promised}\` — stale once the exporter is rewritten`,
    "",
  ].join("\n"));
  const readable = parseBehaviorDelta(readFileSync(join(root, plan), "utf8"));
  assert.equal(readable.confident, true, JSON.stringify(readable.unreadable));
  assert.deepEqual(readable.buckets.amend.ids, [promised]);
});


// verifies: B-eeb1f9f4

// The closure, stated as one test. Every emphasis spelling a reader cannot
// tell apart from the house form used to open a bucket, and each widening
// that made one of them open was falsified by the next cell of markdown's
// unbounded inline vocabulary. Now exactly one spelling opens a bucket and
// every other one is refused by name and by line — the same answer for all of
// them, so no wrapper decides between "read" and "silently absorbed".
test("only the house form opens a bucket; every other spelling is refused by name and line", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const spellings = [
    "__Amend__", "***Amend***", "_Amend_", "*Amend*", "**Amend:**", "__Amend:__",
    "**_Amend_**", "_**Amend**_", "**Amend —**", "**Amend (this slice)**",
    "<b>Amend</b>", "<strong>Amend</strong>", "[**Amend**](#amend)", "**`Amend`**",
    "~~Amend~~", "==Amend==", "&#65;mend", "**amend**", "**AMEND**", "**Amend1**",
    "__Amend1__", "**Ａｍｅｎｄ**", "Amend",
  ];
  for (const label of spellings) {
    const parsed = delta([
      "**Establish** — new facts.",
      "",
      "- `B-00000008` — the exporter rule",
      "",
      `${label} — no longer accurate as written.`,
      "",
      "- `B-00000009` — stale as written",
    ].join("\n"));
    assert.equal(parsed.confident, false, `${label} is refused, not read`);
    assert.ok(parsed.unreadable.some((reason) => reason.includes(houseFormRefusal("Amend", 7))),
      `${label}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${label} opens no bucket`);
  }
  // And the one spelling that does open it, in the same document.
  const house = delta([
    "**Establish** — new facts.",
    "",
    "- `B-00000008` — the exporter rule",
    "",
    "**Amend** — no longer accurate as written.",
    "",
    "- `B-00000009` — stale as written",
  ].join("\n"));
  assert.equal(house.confident, true, JSON.stringify(house.unreadable));
  assert.deepEqual(house.buckets.amend.ids, ["B-00000009"]);
  assert.deepEqual(house.buckets.establish.ids, ["B-00000008"]);
});


// verifies: B-eeb1f9f4, B-855d337b

// The closure is only fair if the controller's own document survives it, so
// this drives a plan the controller wrote from `plan new` through `plan
// specify` to `goal close` with nothing an author had to know about the
// spelling rule. A controller that emitted a document its own reader refused
// would be the worst outcome available here.
test("a plan the controller wrote is read, specified and closed with no author intervention", () => {
  const root = workspace();
  const created = gdd(root, ["plan", "new", "--name", "the exporter rewrite",
    "--concept", "Every record leaves as one row."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);

  // As emitted: the subsection is there with all four buckets in the house
  // form, it reads unauthored because the paragraph above them is the
  // placeholder, and there is nothing the reader will not read.
  const stub = parseBehaviorDelta(readFileSync(path, "utf8"));
  assert.deepEqual(stub.unreadable, [], "the emitted document holds nothing the reader refuses");
  assert.equal(stub.present, true);
  assert.equal(stub.authored, false);
  assert.equal(stub.confident, true);

  // `plan specify` writes the status and the callouts and leaves the
  // subsection where `plan new` put it, so the same is true afterwards.
  draft(path, "Workflows", "An operator runs the export and sees the rows.");
  assert.equal(gdd(root, ["plan", "specify", "--plan", created.plan]).ok, true);
  const specified = parseBehaviorDelta(readFileSync(path, "utf8"));
  assert.deepEqual(specified.unreadable, [], "specify leaves a document the reader accepts");
  assert.equal(specified.authored, false);

  // Drafting Specifications means replacing its own placeholder line. The
  // subsection under it is untouched — this is the author who never learns the
  // spelling rule, because they never write a bucket lead themselves.
  draftSpecs(path, "One row per record, ordered by id.");
  const goalId = toGoal(root, created.plan);
  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined,
    "a subsection still on the stub forecasts nothing and refuses nothing");
});


// verifies: B-eeb1f9f4, B-39e04aee, B-918607a4

// The same document one edit further on: the placeholder paragraph replaced
// and the four leads left exactly as the controller wrote them. The subsection
// is authored now, so it is read as it stands — and every bucket opens
// `_None yet._`, which forecasts zero. Zero is the loud direction in all four:
// the capture is named at close instead of being forgiven in silence.
test("a controller-written subsection an author half-filled forecasts zero, loudly", () => {
  const root = workspace();
  const created = gdd(root, ["plan", "new", "--name", "the exporter rewrite",
    "--concept", "Every record leaves as one row."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An operator runs the export and sees the rows.");
  gdd(root, ["plan", "specify", "--plan", created.plan]);
  draftSpecs(path, "One row per record, ordered by id.");
  authorDelta(path, "Computed over `lib/exporter.mjs`.");

  const half = parseBehaviorDelta(readFileSync(path, "utf8"));
  assert.deepEqual(half.unreadable, [], "the four leads the controller wrote are the house form");
  assert.equal(half.authored, true);
  for (const name of ["keep", "replace", "amend", "establish"]) {
    assert.deepEqual(half.buckets[name], { ids: [], entries: 0, unnamed: 0, owners: {} }, name);
  }

  const goalId = toGoal(root, created.plan);
  const surprise = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs", ["--goal", goalId]);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(refused.details.unreadable, undefined, "nothing about the document is unreadable");
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-39e04aee

// And the same document filled in: the author replaces `_None yet._` under
// Establish with the id the work will make true, and the close is clean.
test("a controller-written subsection an author filled in closes with no deviation", () => {
  const root = workspace();
  const created = gdd(root, ["plan", "new", "--name", "the exporter rewrite",
    "--concept", "Every record leaves as one row."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "An operator runs the export and sees the rows.");
  gdd(root, ["plan", "specify", "--plan", created.plan]);
  draftSpecs(path, "One row per record, ordered by id.");
  authorDelta(path, "Computed over `lib/exporter.mjs`.");
  fillBucket(path, "Establish", "the exporter writes one row per record");

  const goalId = toGoal(root, created.plan);
  capture(root, "The exporter writes one row per record.", "lib/exporter.mjs", ["--goal", goalId]);
  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined, JSON.stringify(closed.event.payload));
});


// verifies: B-8f1e1c37

// The other half of the closure, and the half that makes it fair rather than
// merely strict: the one accepted spelling is accepted **wherever a plan puts
// it**. A closed recognition that were also positional would be a second rule
// to learn, and every position below is one a real plan writes a bucket in.
test("the house form opens its bucket in every position a plan writes one in", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  // Each entry places `**Amend** — …` differently and must land `B-00000009`
  // in Amend, confidently, with `B-00000001` still Keep's.
  const positions = [
    ["first line of the subsection", "**Amend** — `B-00000009` is stale\n\n**Keep** — `B-00000001`"],
    ["after a preamble paragraph", "The set moves like this.\n\n**Keep** — `B-00000001`\n\n**Amend** — `B-00000009` is stale"],
    ["after another bucket's prose", "**Keep** — `B-00000001`\n\n**Amend** — `B-00000009` is stale"],
    ["after another bucket's list", "**Keep**\n\n- `B-00000001`\n\n**Amend** — `B-00000009` is stale"],
    ["last line of the subsection", "**Keep** — `B-00000001`\n\n**Establish** — _None._\n\n**Amend** — `B-00000009` is stale"],
    ["with no blank line above it", "**Keep** — `B-00000001`\n**Amend** — `B-00000009` is stale"],
    ["under a heading inside the subsection", "**Keep** — `B-00000001`\n\n#### The moving set\n\n**Amend** — `B-00000009` is stale"],
    ["indented one space", "**Keep** — `B-00000001`\n\n **Amend** — `B-00000009` is stale"],
    ["indented three spaces", "**Keep** — `B-00000001`\n\n   **Amend** — `B-00000009` is stale"],
    ["bare, over a list", "**Keep** — `B-00000001`\n\n**Amend**\n\n- `B-00000009` is stale"],
    ["bare, over a list with no blank line", "**Keep** — `B-00000001`\n\n**Amend**\n- `B-00000009` is stale"],
    ["over a paragraph", "**Keep** — `B-00000001`\n\n**Amend**\n\n`B-00000009` is stale as written"],
    ["over a table", "**Keep** — `B-00000001`\n\n**Amend**\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000009` | stale |"],
    ["with a colon separator", "**Keep** — `B-00000001`\n\n**Amend**: `B-00000009` is stale"],
    ["with a full stop separator", "**Keep** — `B-00000001`\n\n**Amend**. `B-00000009` is stale"],
    ["with a bracketed qualifier", "**Keep** — `B-00000001`\n\n**Amend** (this slice) — `B-00000009` is stale"],
    ["with no separator at all", "**Keep** — `B-00000001`\n\n**Amend** `B-00000009` is stale"],
    ["wrapped onto a second line", "**Keep** — `B-00000001`\n\n**Amend** — the exporter statement,\nnamely `B-00000009`, is stale"],
    ["after a fenced sample", "**Keep** — `B-00000001`\n\n```markdown\n**Amend** — `B-00000002`\n```\n\n**Amend** — `B-00000009` is stale"],
  ];
  for (const [name, body] of positions) {
    const parsed = delta(body);
    assert.deepEqual(parsed.unreadable, [], name);
    assert.equal(parsed.confident, true, name);
    assert.deepEqual(parsed.buckets.amend.ids, ["B-00000009"], name);
    assert.deepEqual(parsed.buckets.keep.ids, ["B-00000001"], name);
  }

  // And all four names, in the plainest position, so the rule is not one
  // bucket's.
  const all = delta([
    "**Keep** — `B-00000001`", "",
    "**Replace** — `B-00000002`", "",
    "**Amend** — `B-00000003`", "",
    "**Establish** — `B-00000004`",
  ].join("\n"));
  assert.deepEqual(all.unreadable, []);
  assert.deepEqual(all.buckets.keep.ids, ["B-00000001"]);
  assert.deepEqual(all.buckets.replace.ids, ["B-00000002"]);
  assert.deepEqual(all.buckets.amend.ids, ["B-00000003"]);
  assert.deepEqual(all.buckets.establish.ids, ["B-00000004"]);
});


// verifies: B-eeb1f9f4

// The whole refusal string, pinned once: an author reading it learns which
// bucket the reader thinks the line was meant for, which line to go to, and
// what to type there. Every other test matches on the two halves.
test("the refusal names the bucket, the line, and what to write instead", () => {
  const parsed = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "**Establish** — new facts.",
    "",
    "- `B-00000008`",
    "",
    "__Amend__ — no longer accurate as written.",
    "",
    "- `B-00000009`",
    "",
  ].join("\n"));
  assert.deepEqual(parsed.unreadable, [
    "__Amend__ — no longer accurate as written. on line 7 is not the house form "
      + "for Amend; write `**Amend** — …` at the start of a line",
  ]);
});


// verifies: B-eeb1f9f4, B-918607a4

// The promise under a non-canonical lead is still held against the goal. It
// is held a different way — the subsection reads unsure, which forecasts zero
// and refuses on its own — but the close does not sail through, which is the
// property the sixteen rounds were about.
test("a promise under a lead-in spelled __Amend__ still refuses the close", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "underscore lead in", [
    "**Establish** — new facts.",
    "",
    "- _None._",
    "",
    "__Amend__ — no longer accurate as written.",
    "",
    `- \`${promised}\` — stale once the exporter is rewritten`,
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assertReasons(refused.details.unreadable, [houseFormRefusal("Amend", 27)],
    "the refusal names the bucket and the line in the plan document");
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37

test("a heading ends the bucket above it, and its list is not that bucket's", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const parsed = delta([
    "**Establish** — new facts.",
    "",
    "- `B-00000008` — the exporter writes one row per record",
    "",
    "#### Follow-up",
    "",
    "- whether the header row counts as a record",
    `- \`B-00000009\` might need a look`,
  ].join("\n"));
  // The follow-up list is a block of its own to every reader of the rendered
  // plan. Read as more of Establish, its first bullet was an entry naming no
  // id, which turned a bucket that named exactly one loose and forgave every
  // capture there would ever be.
  assert.deepEqual(parsed.buckets.establish, { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} });
  assert.equal(parsed.confident, true, JSON.stringify(parsed.unreadable));
});


// verifies: B-eeb1f9f4

test("a labelled block whose bullets name nothing is unsure, not loose", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  // `**Open questions**` and `These become facts once the code lands:` are the
  // same line to a parser: one groups the list below it, the other opens a
  // block that is not the bucket at all. Where the list names its ids both
  // readings measure the same thing; where it names none they are opposite —
  // loose, forgiving every capture, against not a forecast at all. So that is
  // where the bucket says it cannot tell.
  for (const label of ["**Open questions**", "**Notes**", "**Risks:** the header row may not be a record", "Still open:"]) {
    const parsed = delta([
      "**Establish** — new facts.",
      "",
      "- `B-00000008` — the exporter writes one row per record",
      "",
      label,
      "",
      "- whether the header row counts as a record",
    ].join("\n"));
    assert.equal(parsed.confident, false, label);
    assert.deepEqual(parsed.unreadable, ["establish holds a list under a line with no rule for it"], label);
  }

  // A list under a label that names its ids is measured as it always was: an
  // id that already exists forgives no capture, because a capture mints a new
  // one, so the two readings do not disagree about anything observable.
  const named = delta([
    "**Establish** — new facts.",
    "",
    "These become facts once the code lands:",
    "",
    "- `B-00000008` — the exporter writes one row per record",
  ].join("\n"));
  assert.equal(named.confident, true, JSON.stringify(named.unreadable));
  assert.deepEqual(named.buckets.establish, { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} });
});


// verifies: B-eeb1f9f4, B-918607a4

test("a labelled block does not forgive a capture at close", () => {
  const root = workspace();
  const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "open questions", [
    "**Establish** — new facts.",
    "",
    `- \`${forecast}\` — the exporter writes one row per record`,
    "",
    "**Open questions**",
    "",
    "- whether the header row counts as a record",
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unreadable, ["establish holds a list under a line with no rule for it"]);
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37, B-cb5aaf7e

test("the delta heading is matched on the words a reader sees, not the characters", () => {
  const parsed = (heading) => parseBehaviorDelta([
    heading,
    "",
    "**Establish** — new facts.",
    "",
    "- `B-00000008` — the exporter writes one row per record",
    "",
  ].join("\n"));
  // Every one of these renders as the same heading. Matching the raw text
  // read them as no subsection at all — `present: false`, `confident: true` —
  // which disengaged the mechanism entirely and forgave every capture. The
  // controller writes this heading nowhere, so it is typed by hand in every
  // plan that has one, which is where spelling drift lives.
  for (const heading of [
    `### ${BEHAVIOR_DELTA_HEADING} ###`,
    `### ${BEHAVIOR_DELTA_HEADING}:`,
    `### *${BEHAVIOR_DELTA_HEADING}*`,
    `### **${BEHAVIOR_DELTA_HEADING}**`,
    `### ${BEHAVIOR_DELTA_HEADING.toUpperCase()}`,
  ]) {
    const read = parsed(heading);
    assert.equal(read.present, true, heading);
    assert.equal(read.authored, true, heading);
    assert.deepEqual(read.buckets.establish.ids, ["B-00000008"], heading);
  }
  // A different heading is still a different heading: the words have to match.
  assert.equal(parsed(`### ${BEHAVIOR_DELTA_HEADING} rules`).present, false);

  // The same cut one level up, where `parsePlan` slices sections: a closing
  // sequence on a section heading is markdown's, not part of the name.
  const document = [
    "Plan: Closed Headings",
    "=====================",
    "",
    "> Idea: IDEA-2026-09-something",
    "",
    "## Concept ##",
    "",
    "The exporter writes one row per record.",
    "",
    "## Workflows ##",
    "",
    "An operator runs the export and sees the rows.",
    "",
    "## Specifications ##",
    "",
    "One row per record, ordered by id.",
    "",
  ].join("\n");
  const sections = parsePlan(document).sections;
  assert.equal(sections.concept.drafted, true);
  assert.equal(sections.workflows.drafted, true);
  assert.equal(sections.specifications.drafted, true);
});


// verifies: B-8f1e1c37, B-918607a4

test("a heading spelled with a closing sequence still measures the goal", () => {
  const root = workspace();
  const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "closed heading", `**Establish** — new facts.\n\n- \`${forecast}\`\n`);
  const path = join(root, plan);
  writeFileSync(path, readFileSync(path, "utf8")
    .replace(`### ${BEHAVIOR_DELTA_HEADING}`, `### ${BEHAVIOR_DELTA_HEADING} ###`));
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(refused.details.unreadable, undefined, "the heading is read, not guessed at");
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-8f1e1c37

// The other half of every rule this round added. "Unsure" is safe because it
// costs one deviation line, which is only true while it stays rare: a reader
// unsure of everything is the same vacuous forecast in the opposite direction,
// and it would be indistinguishable from working.
test("the shapes plans are actually written in are still read confidently", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const shapes = [
    ["the template's four buckets",
      "**Keep** — still true.\n\n- `B-00000001`\n\n**Replace** — made false.\n\n- _None._\n\n**Amend** — stale as written.\n\n- `B-00000002`\n\n**Establish** — new facts.\n\n- `B-00000003`"],
    ["a bucket written inline", "**Establish** — `B-00000003` lands with the exporter."],
    ["a bucket written as prose", "**Establish**\n\nThe importer gets a rule whose id does not exist yet."],
    ["a label above a named list", "**Establish** — new facts.\n\nThese land once the code does:\n\n- `B-00000003`"],
    ["a note under a list", "**Establish** — new facts.\n\n- `B-00000003`\n\nBoth land in the same commit."],
    ["a wrapped bullet", "**Establish** — new facts.\n\n- `B-00000003` — the exporter writes one row per\n  record, ordered by id"],
    ["nested sub-bullets", "**Establish** — new facts.\n\n- `B-00000003`\n  - captured after it lands"],
    ["an ordered list", "**Establish** — new facts.\n\n1. `B-00000003`\n2. `B-00000004`"],
    ["a fenced sample", "**Establish** — new facts.\n\n```markdown\n- `B-00000009` an example\n```\n\n- `B-00000003`"],
    ["an indented sample", "**Establish** — new facts.\n\nA bucket looks like:\n\n    - `B-00000009` an example\n\n- `B-00000003`"],
    ["a comment", "**Establish** — new facts.\n\n<!-- decided in review -->\n\n- `B-00000003`"],
    ["a blockquote aside", "**Establish** — new facts.\n\n> Both land in the same commit.\n\n- `B-00000003`"],
    ["a table", "**Establish** — new facts.\n\n| id | rule |\n| --- | --- |\n| `B-00000003` | one row per record |"],
    ["a goal-assigned entry", "**Amend** — stale as written.\n\n- `B-00000002` — corrected by GOAL-2026-09-the-exporter-rewrite"],
    ["a heading under the subsection", "**Establish** — new facts.\n\n- `B-00000003`\n\n#### Follow-up\n\n- whether the header row counts"],
    ["a bare lead over its list", "**Establish**\n\n- `B-00000003`"],
    ["a none marker and its reason, wrapped",
      "**Establish** — _None._ No behavior in the set becomes wholly false, so nothing\nnew is captured by this slice."],
    ["a none marker with its reason below it", "**Establish** — _None._\n\nNothing here becomes wholly false."],
    ["a preamble sentence above the buckets",
      "Computed from `behaviors --applies-to` over `lib/exporter.mjs`.\n\n**Establish** — new facts.\n\n- `B-00000003`"],
    ["a bucket whose lead-in names the area it covers",
      "**Amend** — stale as written once the exporter lands.\n\n- `B-00000002`"],
  ];
  for (const [name, body] of shapes) {
    const parsed = delta(body);
    assert.equal(parsed.confident, true, `${name}: ${JSON.stringify(parsed.unreadable)}`);
  }

  // And every plan document this repository actually holds, which is the
  // fixture that cannot be written to suit the parser. Only the process
  // source's plans are that fixture; an adopter's plans are its own drafts.
  const plans = fileURLToPath(new URL("../../.gdd/plans/", import.meta.url));
  if (!existsSync(plans) || repoKind(fileURLToPath(new URL("../../", import.meta.url))).kind !== "process_source") return;
  for (const name of readdirSync(plans).filter((entry) => entry.endsWith(".md"))) {
    const parsed = parseBehaviorDelta(readFileSync(join(plans, name), "utf8"));
    assert.deepEqual(parsed.unreadable, [], `${name} carries no shape the parser cannot read`);
  }
});


// verifies: B-8f1e1c37, B-918607a4

// The house form for an empty bucket is a marker and its reason, and a
// paragraph renders the same whether or not it wraps. Reading the reason on
// its own — which is what discarding a lead-in that names no id came to — gave
// the two spellings opposite answers, and the wrapped one forgave every
// capture.
test("a none marker on the lead-in line forecasts zero however the line wraps", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const reason = "No behavior in the set becomes wholly false, so nothing";
  const unwrapped = delta(`**Establish** — _None._ ${reason} new is captured by this slice.`);
  const wrapped = delta(`**Establish** — _None._ ${reason}\nnew is captured by this slice.`);
  assert.deepEqual(wrapped.buckets.establish, unwrapped.buckets.establish);
  assert.deepEqual(wrapped.buckets.establish, { ids: [], entries: 0, unnamed: 0, owners: {} });
  assert.equal(wrapped.confident, true, JSON.stringify(wrapped.unreadable));

  // The reason written as the paragraph below the marker is the same forecast
  // again, and so is a marker whose reason names an id.
  assert.deepEqual(delta("**Establish** — _None._\n\nNothing in the set becomes wholly false.").buckets.establish,
    { ids: [], entries: 0, unnamed: 0, owners: {} });

  const root = workspace();
  const plan = planWith(root, "wrapped none marker",
    `**Establish** — _None._ ${reason}\nnew is captured by this slice.\n`);
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});
