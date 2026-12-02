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


// verifies: B-8f1e1c37

test("parseBehaviorDelta reads the buckets, the stub, and nothing inside a fence", () => {
  const absent = parseBehaviorDelta("Plan: X\n===\n\n## Specifications\n\nNo delta here.\n");
  assert.deepEqual(absent, {
    present: false,
    authored: false,
    // A document with no subsection is read confidently: there is nothing in it
    // the parser could not settle, which is what tells "absent" from "unsure".
    confident: true,
    unreadable: [],
    // A subsection that is not there noted nothing either, under no heading.
    noted_not_forecast: [],
    noted_under: {},
    buckets: {
      keep: { ids: [], entries: 0, unnamed: 0, owners: {} },
      replace: { ids: [], entries: 0, unnamed: 0, owners: {} },
      amend: { ids: [], entries: 0, unnamed: 0, owners: {} },
      establish: { ids: [], entries: 0, unnamed: 0, owners: {} },
    },
  });

  const fenced = parseBehaviorDelta("## Specifications\n\n```\n### Behavior delta\n\n**Amend**\n\n- `B-00000001`\n```\n");
  assert.equal(fenced.present, false, "a subsection inside a fence is sample text");

  const parsed = parseBehaviorDelta([
    "## Specifications",
    "",
    "### Behavior delta",
    "",
    "Computed from `behaviors --applies-to`.",
    "",
    "**Keep** — still true.",
    "",
    "- `B-00000001`, `B-00000002` — two on one line",
    "",
    "**Replace** — made false.",
    "",
    "- _None._",
    "",
    "**Amend** — stale as written.",
    "",
    "- `B-00000003` — reworded by `GOAL-2026-09-rework-the-exporter`",
    "",
    "**Establish** — new facts.",
    "",
    "- a sentence, because the id does not exist yet",
    "- `B-00000004` — one that does",
    "",
    "## Non-goals",
    "",
    "- `B-00000009` is beyond the subsection.",
    "",
  ].join("\n"));
  assert.equal(parsed.authored, true);
  assert.deepEqual(parsed.buckets.keep,
    { ids: ["B-00000001", "B-00000002"], entries: 1, unnamed: 0, owners: {} });
  // `- _None._` is a bucket saying it forecasts nothing, not an entry that
  // happens to name no id.
  assert.deepEqual(parsed.buckets.replace, { ids: [], entries: 0, unnamed: 0, owners: {} });
  assert.deepEqual(parsed.buckets.amend, {
    ids: ["B-00000003"],
    entries: 1,
    unnamed: 0,
    owners: { "B-00000003": ["GOAL-2026-09-rework-the-exporter"] },
  });
  assert.deepEqual(parsed.buckets.establish, { ids: ["B-00000004"], entries: 2, unnamed: 1, owners: {} });

  // An id on the lead-in line belongs to the bucket it opens, and a lead-in
  // with nothing under it is the bucket's one entry rather than none.
  const inline = parseBehaviorDelta([
    "### Behavior delta",
    "",
    "**Amend** — `B-00000005` is stale as written, by `GOAL-2026-09-rework-the-importer`.",
    "",
    "**Replace** — `B-00000006`.",
    "",
    "- `B-00000007` too",
    "",
  ].join("\n"));
  assert.deepEqual(inline.buckets.amend, {
    ids: ["B-00000005"],
    entries: 1,
    unnamed: 0,
    owners: { "B-00000005": ["GOAL-2026-09-rework-the-importer"] },
  });
  assert.deepEqual(inline.buckets.replace,
    { ids: ["B-00000006", "B-00000007"], entries: 1, unnamed: 0, owners: {} });
});


// verifies: B-8f1e1c37

test("a bucket's forecast is what it says, not how it is spelled", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;

  // Every spelling of nothing forecasts zero, so none of them forgives a capture.
  for (const nothing of ["**Establish** — _None._", "**Establish**\n\n- _None._",
    "**Establish** — new facts.\n\n- None", "**Establish**\n\nn/a", "**Establish** — nothing.",
    "**Establish** — new facts.\n\n- **NONE.**", "**Establish**\n\n- —", "**Establish**"]) {
    assert.deepEqual(bucket(nothing), { ids: [], entries: 0, unnamed: 0, owners: {} }, nothing);
  }

  // Prose is a forecast wherever it is written, and the lead-in's own label is
  // not one when a list follows it.
  for (const prose of ["**Establish** — the importer gets a rule whose id does not exist yet.",
    "**Establish**\n\nThe importer gets a rule whose id does not exist yet.",
    "**Establish** — new facts.\n\n- the importer gets a rule",
    "**Establish** — new facts.\n\nThe importer gets a rule.",
    "**Establish** — new facts.\n\n- none of the exporter's rules survive"]) {
    assert.equal(bucket(prose).unnamed, 1, prose);
  }

  // A bucket naming ids and nothing else is measured against them: the label
  // that opens a list is a heading, not an entry that forecasts anything.
  assert.deepEqual(bucket("**Establish** — new facts.\n\n- `B-00000008`"),
    { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} });

  // A fenced sample is not a forecast, the same rule the heading scan holds:
  // showing the form a bucket takes must not turn the real bucket loose.
  assert.deepEqual(
    bucket([
      "**Establish** — new facts.",
      "",
      "- `B-00000008`",
      "",
      "```markdown",
      "**Establish** — whatever the work turns up, `B-00000009`",
      "```",
    ].join("\n")),
    { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} });
});


// verifies: B-8f1e1c37

test("an entry is what starts one, not every line under the lead-in", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;
  const named = { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} };

  // A bullet wrapped at 80 columns is one forecast, and reading its
  // continuation as a second entry naming no id turned the bucket loose.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "- `B-00000008` — the exporter writes one row per record, ordered by",
    "  id, and nothing else",
  ].join("\n")), named, "a wrapped bullet");

  // A nested sub-bullet is nested inside the entry, not beside it.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "- `B-00000008`",
    "  - captured after it lands",
    "    - and re-read at close",
  ].join("\n")), named, "nested sub-bullets");

  // A blank line between a bullet and its sub-bullet is loose-list markdown,
  // and so is a paragraph continuing a list item.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "- `B-00000008`",
    "",
    "  - captured after it lands",
    "",
    "  and read again at close",
  ].join("\n")), named, "a loose list");

  // The whole bucket indented one level is the same bucket: the level is the
  // shallowest bullet in it, not column zero.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "  - `B-00000008` — the exporter writes one row per record,",
    "    ordered by id",
  ].join("\n")), named, "an indented bucket");

  // The label above a list forecasts nothing by itself; a sentence that is
  // not one is still a forecast, and two paragraphs are two of them.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "These become facts once the code lands:",
    "",
    "- `B-00000008`",
  ].join("\n")), named, "a list label");
  // A bucket that enumerates nothing has not told its forecasts apart, so
  // neither does its reader: all of its prose is one forecast. Splitting it
  // at the blank line let an aside beside the ids read as a second entry
  // naming none — the same false pass the list rule closes, in the half of
  // the space that rule does not cover.
  assert.equal(bucket("**Establish**\n\nThe importer gets a rule.\n\nThe exporter gets another.").entries, 1,
    "two paragraphs with no list are one forecast");
  assert.equal(bucket("**Establish**\n\nThe importer gets a rule whose id\ndoes not exist yet.").entries, 1,
    "a wrapped paragraph is one entry");

  // An id on a continuation line belongs to the entry it continues, so the
  // entry is not unnamed.
  assert.deepEqual(bucket("**Establish** — new facts.\n\n- the exporter rule, once it lands as\n  `B-00000008`"),
    named, "an id on a continuation line");
});


// verifies: B-8f1e1c37

test("a none marker forecasts nothing with a justification behind it, and prose does not", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;
  const zero = { ids: [], entries: 0, unnamed: 0, owners: {} };

  // The house form as this repository's own plan writes it: the marker, then
  // the sentence saying why the bucket is empty.
  for (const nothing of [
    "**Establish**\n\n- _None._ No behavior in the set becomes wholly new.",
    "**Establish**\n\n- _None yet._ The ids cannot exist until the code lands.",
    "**Establish**\n\n- (none)",
    "**Establish**\n\n- No new behaviors.",
    "**Establish**\n\n- None expected. The importer already has every rule it needs.",
    "**Establish** — none — the importer already has every rule it needs.",
    "**Establish**\n\nN/A — this slice is documentation only.",
    "**Establish**\n\n- Nothing yet; the exporter goal establishes them all.",
    "**Establish**\n\n- _None._ No behavior in the set becomes wholly new,\n  and none is expected to.",
  ]) {
    assert.deepEqual(bucket(nothing), zero, nothing);
  }

  // A forecast that merely opens with the word is a forecast, and reading it
  // as nothing would refuse a capture the plan did predict.
  for (const prose of [
    "**Establish**\n\n- None of the exporter's rules survive the rewrite.",
    "**Establish**\n\n- Nothing about the importer changes until the exporter lands.",
    "**Establish**\n\n- No new behaviors are needed for the exporter, but the importer gains one.",
    "**Establish**\n\n- None-of-the-above handling becomes a rule of its own.",
  ]) {
    assert.equal(bucket(prose).unnamed, 1, prose);
  }
});


// verifies: B-39e04aee, B-918607a4

test("a wrapped bullet leaves a strict Establish bucket strict at close", () => {
  const root = workspace();
  const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "wrapped establish", [
    "**Establish** — the new facts.",
    "",
    `- \`${forecast}\` — the exporter writes one row per record, ordered by`,
    "  id, and nothing else",
    "  - captured after it lands",
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-39e04aee, B-918607a4

test("a justified _None._ forgives no capture at close", () => {
  const root = workspace();
  const plan = planWith(root, "justified none",
    "**Establish** — the new facts.\n\n- _None._ No behavior in the set becomes wholly new.\n");
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37

test("a numbered list, a labelled lead-in, and a bucket holding only a sample", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;

  // A numbered list is a list. Running its items together into one entry
  // would let an id on the first hide that the second names none.
  assert.deepEqual(bucket("**Establish** — new facts.\n\n1. `B-00000008`\n2. the importer gets a rule"),
    { ids: ["B-00000008"], entries: 2, unnamed: 1, owners: {} });

  // A bucket opened by the bare house form, with its forecast on the list
  // under it, is the shape this repository's own plan writes.
  assert.deepEqual(bucket("**Amend**\n\n- `B-00000003`\n\n**Establish**\n\n- `B-00000008`"),
    { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} });

  // A bucket whose only content is a fenced sample has forecast nothing: the
  // sample says nothing, and the label above it is not a forecast either.
  assert.deepEqual(
    bucket(["**Establish** — new facts.", "", "```markdown", "- whatever the work turns up", "```"].join("\n")),
    { ids: [], entries: 0, unnamed: 0, owners: {} });
});


// The one visible-text pass every plan reader consumes: what it calls text,
// and what it hides, is the whole rule for fences, samples and comments.
// verifies: B-55f606c0
test("the visible-text pass cuts fences, samples and comments once, for every reader", () => {
  const steps = (text, options = {}) => {
    const scan = visibleScanner();
    const out = text.split("\n").map((line) => scan.step(line, options));
    const open = scan.finish();
    if (open.pending) out.push(open.pending);
    return { out, open, text: out.filter((step) => step.kind === "text").map((step) => step.visible) };
  };
  assert.deepEqual(steps("a <!-- x\ny --> b").text, ["a  b"], "a comment spanning lines joins its sides");
  assert.deepEqual(steps("N<!-- a\nb -->o<!-- c\nd -->ne.").text, ["None."], "successive comments keep the text between");
  assert.deepEqual(steps("```\n<!-- literal\n```\nafter").text, ["after"], "a comment marker in a fence is sample text");
  assert.equal(steps("```\n<!-- literal\n```").open.comment, null, "and never opens a comment");
  assert.deepEqual(steps("    <!-- literal\nafter").text, ["after"], "a comment marker in an indented sample is sample text");
  assert.deepEqual(steps("<!-- a\nb -->### x").out.find((step) => step.kind === "text").block, false,
    "text trailing a comment block opens no heading");
  assert.equal(steps("para <!-- a\nb -->### x").out.find((step) => step.kind === "text").block, true,
    "a run begun by visible text keeps its own block");
  assert.equal(steps("<!-- c -->").out[0].kind, "hidden", "a comment-only line is hidden");
  assert.deepEqual(steps("a <!-- never closed").text, ["a "], "an unterminated comment shows what precedes it");
  assert.equal(steps("a <!-- never closed").open.comment, 0, "and is named by the line it opened on");
  // With the lines ahead in view, an inline opener with no `-->` before its
  // paragraph ends is literal text; one heading a line is a block comment.
  const ahead = (text) => {
    const lines = text.split("\n");
    const scan = visibleScanner({ lines });
    let paragraph = false;
    const out = lines.map((line) => {
      const step = scan.step(line, { paragraph });
      if (step.kind === "text") paragraph = true;
      else if (step.kind === "blank") paragraph = false;
      return step;
    });
    return { text: out.filter((step) => step.kind === "text").map((step) => step.visible), open: scan.finish() };
  };
  assert.deepEqual(ahead("a <!-- never closed\n\nb").text, ["a <!-- never closed", "b"], "an unclosed inline opener is text");
  assert.equal(ahead("a <!-- never closed\n\nb").open.comment, null, "and opens no comment");
  assert.deepEqual(ahead("a <!-- closes\nlater --> b").text, ["a  b"], "a closed inline comment is still cut");
  assert.deepEqual(ahead("para\n    <!-- literal").text, ["para", "    <!-- literal"], "an indented continuation's opener is inline");
  assert.equal(ahead("<!-- a block\n\nnever closed").open.comment, 0, "a block comment runs on and is unterminated");
  assert.equal(ahead("### Work <!-- opened here\n\n- row").open.comment, 0,
    "an opener on a heading line opens a comment, so what it hides is loudly unreadable rather than silently dropped");
  assert.equal(steps("```\nnever closed").open.fence, 0, "an open fence is named by its line");
  assert.equal(steps("para\n    indented", { paragraph: true }).out[1].kind, "text", "indented under a paragraph is not a sample");
});


// The readers that consume the pass agree with it: a comment-only line is as
// though it were not there, and a literal `<!--` a reader sees — in a sample,
// or inline with no close before its paragraph ends — opens no comment; ids
// and rows split by comments read whole; and a heading marker trailing a
// comment is never a boundary.
// verifies: B-55f606c0, B-39e04aee, B-80aec9c3, B-72cb174a, B-a3ada527
test("every plan reader reads through the one visible-text pass", () => {
  const read = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`);
  for (const comment of ["<!-- c -->", "<!-- a\nb -->"]) {
    const parsed = read(`**Establish** — The exporter writes one row per record.\n${comment}\n    <!-- a literal sample`);
    assert.equal(parsed.confident, true, `${comment} before an indented sample: ${parsed.unreadable}`);
  }
  // A comment-only line reads as though absent, wherever it stands.
  for (const [withComment, without, label] of [
    ["prose\n<!-- c -->\n---", "prose\n---", "between a paragraph and an underline"],
    ["- `B-00000008`\n<!-- c -->\n  `B-00000009`", "- `B-00000008`\n  `B-00000009`", "between an item and its continuation"],
    ["- None\n<!-- c -->\nof the exporter rules survive.", "- None\nof the exporter rules survive.", "between a marker and its run-on"],
    ["prose\n<!-- a\nb -->\n    B-00000009", "prose\n    B-00000009", "between prose and an indented continuation"],
  ]) {
    const body = (tail) => `### ${BEHAVIOR_DELTA_HEADING}\n\n**Keep** — kept.\n\n- \`B-00000007\`\n\n**Amend** — stale.\n\n${tail}\n\n**Establish** — _None._\n`;
    const a = parseBehaviorDelta(body(withComment));
    const b = parseBehaviorDelta(body(without));
    // The same reading, up to the line numbers the removed line shifts.
    const unnumbered = (reasons) => reasons.map((reason) => reason.replace(/line \d+/g, "line N"));
    assert.deepEqual({ buckets: a.buckets, unreadable: unnumbered(a.unreadable) },
      { buckets: b.buckets, unreadable: unnumbered(b.unreadable) }, label);
  }
  // A heading resets the bucket's indentation: an indented example under a
  // heading following an indented bucket is a sample, whatever it holds.
  for (const indent of [" ", "  ", "   "]) {
    for (const level of ["####", "#####", "######"]) {
      for (const sample of ["    - B-12345678", "\t- B-12345678", "    <!-- literal", "    ```", "    **Amend** — B-12345678"]) {
        const parsed = read(`${indent}**Keep** — kept.\n\n${indent}- \`B-00000008\`\n\n${level} Example\n${sample}\n\n**Establish** — _None._`);
        assert.equal(parsed.confident, true, `${JSON.stringify(indent)} ${level} ${sample}: ${parsed.unreadable}`);
        assert.deepEqual(parsed.noted_not_forecast, [], `${JSON.stringify(indent)} ${level} ${sample}`);
      }
    }
  }
  // The work list and the envelope read through the same pass.
  const plan = (sub) => `## Specifications\n\n${sub}\n`;
  const work = parseWorkList(plan("### Work\n\n- **Build it** — implement — lib/a<!-- x\ny -->.mjs\n"));
  assert.equal(work.state, "authored", JSON.stringify(work.problems));
  assert.deepEqual(work.items[0].paths, ["lib/a.mjs"], "a path split by a comment is one path");
  const fenced = parseWorkList(plan("### Work\n\n```\n<!-- literal\n```\n\n- **Build it** — implement\n"));
  assert.equal(fenced.state, "authored", JSON.stringify(fenced.problems));
  const trailing = parseWorkList(plan("### Work\n\n- **Build it** — implement\n<!-- a\nb -->### not a heading\n- **Test it** — verify\n"));
  assert.equal(trailing.items.length, 2, "a heading marker after a comment ends nothing");
  const literal = parseWorkList(plan("### Work\n\n- **Build it** — implement — lib/<!--odd.mjs\n"));
  assert.deepEqual(literal.problems, [], "an unclosed inline opener in a row is literal text, not an open comment");
  for (const stubbed of [
    "<!-- note -->\n\n_Not drafted yet — list the work._\n",
    "_Not draf<!-- x -->ted yet — list the work._\n",
    "_Not drafted\nyet — list the work._\n",
  ]) {
    assert.equal(parseWorkList(plan(`### Work\n\n${stubbed}`)).state, "stub", stubbed);
  }
  const envelope = parseOperatingEnvelope(plan("### Operating envelope\n\n<!-- c -->\n    <!-- a literal sample\n"));
  assert.deepEqual(envelope.problems, [], "a comment line before a sample opens no comment");
  // Each reader, each of the three shapes a line-by-line cut got wrong: a
  // token split by a comment spanning lines, text between successive
  // comments, and a heading marker trailing a comment that closed later.
  const successive = parseWorkList(plan("### Work\n\n- **Build it** — impl<!-- a\nb -->em<!-- c\nd -->ent\n"));
  assert.deepEqual([successive.state, successive.items[0].capability], ["authored", "implement"], "work: successive comments");
  const envSplit = parseOperatingEnvelope(plan("### Operating envelope\n\n- **remove** — ENV-00<!-- x\ny -->01\n"));
  assert.deepEqual(envSplit.delta.remove, ["ENV-0001"], "envelope: an id split by a comment");
  const envSuccessive = parseOperatingEnvelope(plan("### Operating envelope\n\n- **re<!-- a\nb -->mo<!-- c\nd -->ve** — ENV-0001\n"));
  assert.deepEqual([envSuccessive.state, envSuccessive.delta.remove], ["authored", ["ENV-0001"]], "envelope: successive comments");
  const envHeading = parseOperatingEnvelope(plan("### Operating envelope\n\n- **remove** — ENV-0001\n<!-- a\nb -->### not a heading\n- **remove** — ENV-0002\n"));
  assert.deepEqual([envHeading.problems, envHeading.delta.remove], [[], ["ENV-0001", "ENV-0002"]], "envelope: a trailing heading marker");
  const workHeading = parseWorkList(plan("### Work\n\n- **Build it** — implement\n<!-- a\nb -->### not a heading\n- **Test it** — verify\n"));
  assert.deepEqual(workHeading.problems, [], "work: a closed comment is not reported unterminated");
  // The stranded-bucket check reads through the same pass: a bucket lead-in
  // below the subsection inside a fence or a comment strands nothing.
  const below = (tail) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n**Keep** — kept.\n\n- \`B-00000008\`\n\n### Notes\n\n${tail}\n`);
  assert.equal(below("```\n**Amend** — `B-00000009`\n```").confident, true, "a fenced example strands nothing");
  assert.equal(below("<!-- a\n**Amend** — `B-00000009`\n-->").confident, true, "a commented example strands nothing");
  assert.equal(below("**Amend** — `B-00000009`").confident, false, "a real lead-in below is stranded");
  assert.equal(below("**Am<!-- x\ny -->end** — `B-00000009`").confident, false, "stranded: a label split by a comment");
  assert.equal(below("**A<!-- a\nb -->me<!-- c\nd -->nd** — `B-00000009`").confident, false, "stranded: successive comments");
  assert.equal(below("<!-- a\nb -->### x\n**Amend** — `B-00000009`").confident, false, "stranded: a trailing heading marker");
});


// A lead-in that says the bucket forecasts nothing, with a list under it, is
// unsure rather than silently zero, whatever stands between the two; prose
// under it is still its reason. And a comment is invisible to every reading.
// verifies: B-39e04aee, B-55f606c0
test("a list under a lead-in claiming emptiness is unsure, and a comment never changes a bucket", () => {
  const read = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`);
  const unsure = (delta, label) => {
    const parsed = read(delta);
    assert.equal(parsed.confident, false, label);
    assert.ok(parsed.unreadable.some((reason) => /says it forecasts nothing/.test(reason)), label);
  };
  for (const marker of ["_None yet._", "_None._", "None.", "n/a", "Nothing new."]) {
    unsure(`**Establish** — ${marker}\n\n- The exporter writes one row per record.`, `list under ${marker}`);
  }
  unsure("**Amend** — _None yet._\n- `B-00000008` is stale", "no blank line between lead and list");
  unsure("**Amend** — _None yet._\n\n\n\n- `B-00000008` is stale", "several blank lines");
  unsure("**Keep** — _None yet._\n\n<!-- aside -->\n\n- `B-00000008`", "a comment between lead and list");
  unsure("**Keep** — _None yet._\n\nThe reason is below.\n\n- `B-00000008`", "a reason paragraph, then a list");
  unsure("**Replace** — _None yet._\n\n1. `B-00000008`", "an ordered list");
  unsure("**Establish** — _None yet._\n\n- [ ] a task item", "a task list");
  // Not lists: prose, a sample, and a comment under the marker stay its reason.
  for (const [delta, label] of [
    ["**Establish** — _None yet._\n\nNothing here survives the rewrite as a new fact.", "a reason paragraph"],
    ["**Establish** — _None yet._\n\n```\n- a bullet inside a sample\n```", "a fenced sample holding a bullet"],
    ["**Establish** — _None yet._\n\n    - an indented sample", "an indented sample"],
    ["**Establish** — _None yet._\n\n<!--\n- a bullet inside a comment\n-->", "a comment holding a bullet"],
    ["**Establish** — _None yet._\n\n> - a quoted bullet", "a blockquote"],
  ]) {
    const parsed = read(delta);
    assert.equal(parsed.confident, true, label);
    assert.equal(parsed.buckets.establish.entries, 0, label);
  }
  // A comment anywhere in a bucket reads as though it were not there.
  const same = (withComment, without, label) => assert.deepEqual(read(withComment).buckets, read(without).buckets, label);
  same("**Establish** — The exporter writes one row per record.\n\n<!-- why -->",
    "**Establish** — The exporter writes one row per record.", "a comment paragraph after a prose lead");
  same("**Establish** — The exporter writes one row per record.\n\n<!--\nmulti\nline\n-->",
    "**Establish** — The exporter writes one row per record.", "a multi-line comment after a prose lead");
  same("**Establish** — The exporter writes one row per record. <!-- inline -->",
    "**Establish** — The exporter writes one row per record.", "an inline comment on the lead");
  same("**Establish** — new facts.\n\n<!-- x -->\n\nThe exporter writes one row per record.",
    "**Establish** — new facts.\n\nThe exporter writes one row per record.", "a comment before the prose");
  same("**Amend** — stale.\n\n- `B-00000008`\n\n<!-- x -->", "**Amend** — stale.\n\n- `B-00000008`", "a comment after a list of ids");
  // A comment spanning lines is cut as one piece: the text either side of it
  // is one run, so it can split no word, id or marker.
  same("**Establish** — N<!-- x\ny -->one.", "**Establish** — None.", "a marker split by a multi-line comment");
  same("**Establish** — _N<!-- x\ny -->one yet._", "**Establish** — _None yet._", "an emphasised marker split");
  same("**Establish** — <!-- x\ny -->_None yet._", "**Establish** — _None yet._", "a comment before the marker");
  same("**Amend** — `B-0000<!-- x\ny -->0008` is stale", "**Amend** — `B-00000008` is stale", "an id split on the lead");
  same("**Amend** — stale.\n\n- B-0000<!-- x\ny -->0008", "**Amend** — stale.\n\n- B-00000008", "an id split in a list item");
  same("**Keep** — kept.\n\n- `B-00000008` <!-- a\n\nb -->\n- `B-00000009`",
    "**Keep** — kept.\n\n- `B-00000008` \n- `B-00000009`", "a comment holding a blank line between items");
  // Successive comments: every visible piece between them joins the run.
  same("**Establish** — N<!-- a\nb -->o<!-- c\nd -->ne.", "**Establish** — None.", "a marker split by two comments");
  same("**Establish** — N<!-- a -->o<!-- c\nd -->ne.", "**Establish** — None.", "one inline comment, then one spanning lines");
  same("**Amend** — B-00<!-- a\nb -->00<!-- c\nd -->0008", "**Amend** — B-00000008", "an id split by two comments on the lead");
  same("**Amend** — stale.\n\n- B-00<!-- a\nb -->00<!-- c\nd -->0008", "**Amend** — stale.\n\n- B-00000008",
    "an id split by two comments in an item");
  unsure("**Keep** — N<!-- a\nb -->o<!-- c\nd -->ne.\n\n- `B-00000008`", "a marker split twice over a list");
  unsure("**Keep** — _N<!-- a\nb -->o<!-- c\nd -->ne yet._\n\n- `B-00000008`", "an emphasised marker split twice over a list");
  // What trails a comment that closed on a later line continues the line the
  // comment opened on: `###` there is no heading, and nothing is unterminated.
  same("**Establish** — rows.<!-- a\nb -->### literal suffix", "**Establish** — rows.### literal suffix",
    "a heading marker after a comment closing mid-run");
  assert.equal(read("**Establish** — rows.<!-- a\nb -->### literal suffix").confident, true, "no false boundary");
  assert.deepEqual(read("<!-- a\nb -->### not a heading\n\n**Establish** — _None._").buckets.establish.entries, 0,
    "a comment block's trailing text opens no heading");
  unsure("**Keep** — N<!-- x\ny -->one.\n\n- `B-00000008`", "a split marker over a list");
  unsure("**Keep** — _N<!-- x\ny -->one yet._\n\n- `B-00000008`", "a split emphasised marker over a list");
  unsure("**Keep** — <!-- x\ny -->_None yet._\n\n- prose item", "a comment before the marker, over a list");
});


// verifies: B-8f1e1c37

test("a bucket that enumerates forecasts in its items, and prose beside them is chrome", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;
  const named = { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} };

  // A bucket that names every one of its ids and writes a sentence beside the
  // list has not forecast something it could not name. Reading that sentence
  // as an entry naming no id turned the bucket loose and forgave every
  // capture — silently, on an aside.
  assert.deepEqual(bucket([
    "**Establish** — the new facts.",
    "",
    "- `B-00000008`",
    "",
    "Both land in the same commit.",
  ].join("\n")), named, "a note under the list");

  // The label above a list is a label whether or not it ends in a colon; the
  // colon was doing work no author could be expected to know about.
  assert.deepEqual(bucket([
    "**Establish** — the new facts.",
    "",
    "The new one",
    "",
    "- `B-00000008`",
  ].join("\n")), named, "a label with no colon");

  // A bucket grouping its ids by area is still a bucket naming its ids.
  assert.deepEqual(bucket([
    "**Establish** — the new facts.",
    "",
    "**Exporter**",
    "",
    "- `B-00000008`",
    "",
    "**Importer**",
    "",
    "- `B-00000009`",
  ].join("\n")), { ids: ["B-00000008", "B-00000009"], entries: 2, unnamed: 0, owners: {} },
  "bold sub-headings");

  // A blockquote is an aside, and text nobody reading the plan can see is not
  // a forecast at all — comment included, and the id inside one with it.
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n- `B-00000008`\n\n> Both land in the same commit."),
    named, "a blockquote note");
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n- `B-00000008`\n\n<!-- more to come -->"),
    named, "an HTML comment");
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n- `B-00000008`\n\n<!-- and maybe `B-00000042` -->"),
    named, "an id inside a comment is not forecast");
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n- `B-00000008`\n\n<!-- unterminated\n\nand a note"),
    named, "an unterminated comment swallows the rest, as markdown does");

  // A table is prose, not a list: its rows are one entry together, so a table
  // of ids is a bucket naming ids.
  assert.deepEqual(bucket([
    "**Establish** — the new facts.",
    "",
    "| Behavior | Note |",
    "| --- | --- |",
    "| `B-00000008` | lands with the exporter |",
  ].join("\n")), named, "a table of ids");

  // The reason a bucket is empty gives the same answer wherever it is
  // written: trailing the marker, or as the paragraph below it.
  const zero = { ids: [], entries: 0, unnamed: 0, owners: {} };
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n- _None._ No behavior becomes wholly new."),
    zero, "a reason trailing the marker");
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n- _None._\n\nNo behavior becomes wholly new."),
    zero, "the same reason one blank line below");

  // A bucket whose whole content is chrome has forecast nothing, the same
  // answer as one holding only a fenced sample: the label above an aside is
  // not a forecast either, and falling back to it turned the bucket loose on
  // the strength of its own heading.
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n> Both land in the same commit."),
    zero, "only a blockquote");
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n> _None._"), zero, "only a blockquoted marker");
  // A comment is not an aside: nobody reading the rendered plan sees it, so a
  // bucket reads exactly as it would without it. The lead-in alone is one
  // entry, and so is the lead-in over nothing but a comment — which is what
  // keeps `**Establish** — <a real forecast>` over a comment from being
  // dropped to zero on the strength of text nobody can see.
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n<!-- to be written once the goals exist -->"),
    bucket("**Establish** — the new facts."), "only a comment reads as the lead-in alone");
  assert.equal(bucket("**Establish** — The exporter writes one row per record.\n\n<!-- explanation -->").entries, 1,
    "written content above a comment is kept");
  // An unterminated one reads as the lead-in alone too, and the subsection is
  // unsure because of it, which is what `planDivergence` reads as zero.
  const unterminated = "**Establish** — the new facts.\n\n<!-- unterminated, so the rest is comment too";
  assert.deepEqual(bucket(unterminated), bucket("**Establish** — the new facts."), "only an unterminated comment");
  assert.equal(parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${unterminated}\n`).confident, false,
    "an unterminated comment leaves the subsection unsure");

  // A bucket that enumerates nothing has no chrome to tell apart: prose alone
  // under a lead-in is the forecast, and that looseness is deliberate.
  assert.equal(bucket("**Establish**\n\nThe importer gets a rule whose id does not exist yet.").unnamed, 1,
    "prose with no list beside it is still a forecast");
  assert.equal(bucket("**Establish** — the new facts.").unnamed, 1,
    "a lead-in with nothing at all under it is still the bucket's entry");
});


// verifies: B-8f1e1c37

test("a claim of emptiness is a fragment, and a sentence that runs on is a forecast", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;
  const zero = { ids: [], entries: 0, unnamed: 0, owners: {} };

  // The word list these used to be measured against drew a line no author
  // could predict: `No new behaviors.` read as zero and `No behaviors.` as
  // prose, `None expected.` as zero and `None needed.` as prose. Two
  // spellings of one forecast cannot give opposite answers.
  for (const nothing of ["None needed.", "Nothing new.", "Nothing to establish.", "Nothing here.",
    "No behaviors.", "No new rules.", "None for this slice.", "Not applicable.", "Nil.",
    "_None_ (this slice only retires).", "None [this slice only retires].",
    "_None._", "None", "(none)", "n/a", "N/A.", "No new behaviors.", "None expected.",
    "NONE", "NoNe Yet", "Nothing yet; the importer work lands later."]) {
    assert.deepEqual(bucket(`**Establish**\n\n- ${nothing}`), zero, nothing);
  }

  // The other direction, and the reason the bound is four words: a clause
  // that runs on past a fragment is making a further claim, which is a
  // forecast, and reading it as nothing would refuse a capture the plan did
  // predict. `None-of-the-above` is one word, and that word is not `none`.
  for (const prose of ["None of the exporter's rules survive the rewrite.",
    "Nothing about the importer changes until the exporter lands.",
    "No new behaviors are needed for the exporter, but the importer gains one.",
    "None-of-the-above handling becomes a rule of its own.",
    "No id exists for the exporter rule until the code lands."]) {
    assert.equal(bucket(`**Establish**\n\n- ${prose}`).unnamed, 1, prose);
  }
});


// verifies: B-8f1e1c37, B-918607a4

test("a note beside a list of ids forgives no capture at close", () => {
  const root = workspace();
  const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "note beside the list", [
    "**Establish** — the new facts.",
    "",
    `- \`${forecast}\``,
    "",
    "Both land in the same commit.",
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37, B-918607a4

test("a reflowed reason and an unlisted spelling of nothing still forgive no capture", () => {
  // The justification one blank line below its marker, and a spelling of
  // nothing the old word list did not carry: both used to close clean.
  for (const delta of ["**Establish** — the new facts.\n\n- _None._\n\nNo behavior in the set becomes wholly new.\n",
    "**Establish** — the new facts.\n\n- No behaviors.\n",
    "**Establish** — the new facts.\n\n- _None_ (this slice only retires).\n"]) {
    const root = workspace();
    const plan = planWith(root, `nothing ${delta.length}`, delta);
    const goalId = toGoal(root, plan);
    const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

    const refused = close(root, goalId);
    assert.equal(refused.ok, false, `${delta}: ${JSON.stringify(refused)}`);
    assert.equal(refused.code, "plan_divergence_unstated");
    assert.deepEqual(refused.details.unforecast_established, [surprise]);
    assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
  }
});


// verifies: B-8f1e1c37

test("a bucket that names its ids without a list forgives no capture", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;
  const named = { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} };

  // A bucket that named every one of its ids and wrote one editorial sentence
  // beside them read that sentence as an entry naming none, turned loose, and
  // forgave every capture — the same false pass the list rule closes, in the
  // half of the space that rule does not cover, because `enumerates` is set
  // only by a markdown list item. A bucket that enumerates nothing has not
  // told its forecasts apart, so its prose is one forecast together.
  assert.deepEqual(bucket([
    "**Establish** — `B-00000008` lands with the exporter.",
    "",
    "Both land in the same commit.",
  ].join("\n")), named, "an id on the lead-in with a note under it");
  assert.deepEqual(bucket([
    "**Establish** — the new facts.",
    "",
    "| Behavior | Note |",
    "| --- | --- |",
    "| `B-00000008` | lands with the exporter |",
    "",
    "Both land in the same commit.",
  ].join("\n")), named, "a note under a table of ids");
  assert.deepEqual(bucket([
    "**Establish** — the new facts.",
    "",
    "`B-00000008` lands with the exporter.",
    "",
    "Both land in the same commit.",
  ].join("\n")), named, "a note under an id paragraph");

  // The lead-in joins the prose only when it names an id. A label that names
  // none stays a heading, or it would run in front of the `_None._` below and
  // turn a bucket forecasting zero into one forecasting prose.
  assert.deepEqual(bucket("**Establish** — the new facts.\n\n_None._ No behavior becomes wholly new."),
    { ids: [], entries: 0, unnamed: 0, owners: {} }, "a label above a marker");
  assert.equal(bucket("**Establish** — the new facts.\n\nThe importer gets a rule whose id does not exist yet.")
    .unnamed, 1, "a label above prose is still a forecast the plan could not name");
});


// verifies: B-8f1e1c37, B-918607a4

test("an aside beside ids named without a list forgives no capture at close", () => {
  for (const shape of [
    (id) => `**Establish** — \`${id}\` lands with the exporter.\n\nBoth land in the same commit.\n`,
    (id) => `**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| \`${id}\` | lands |\n\nBoth land in the same commit.\n`,
    (id) => `**Establish** — the new facts.\n\n\`${id}\` lands with the exporter.\n\nBoth land in the same commit.\n`,
  ]) {
    const root = workspace();
    const forecast = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
    const plan = planWith(root, `aside ${shape(forecast).length}`, shape(forecast));
    const goalId = toGoal(root, plan);
    const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

    const refused = close(root, goalId);
    assert.equal(refused.ok, false, `${shape(forecast)}: ${JSON.stringify(refused)}`);
    assert.equal(refused.code, "plan_divergence_unstated");
    assert.deepEqual(refused.details.unforecast_established, [surprise]);
    assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
  }
});


// verifies: B-8f1e1c37

test("an indented sample is dropped the way its fenced twin is", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;
  const zero = { ids: [], entries: 0, unnamed: 0, owners: {} };

  // Markdown spells a sample two ways. The fenced one was dropped and the
  // indented one read as a prose forecast, so the same bucket gave opposite
  // answers depending on which spelling the author reached for.
  assert.deepEqual(bucket("**Establish** — new facts.\n\n    - whatever the work turns up"),
    zero, "a bucket holding only an indented sample");
  assert.deepEqual(bucket("**Establish** — new facts.\n\n    - `B-00000042` is what one looks like"),
    zero, "an id inside an indented sample is not forecast");
  assert.deepEqual(bucket("**Establish** — new facts.\n\n    a sample\n\n    with a blank line in it"),
    zero, "a sample runs on through its blank lines");

  // The whole bucket indented reads the same: a sample is four spaces past
  // the lead-in's own column, not past the margin.
  assert.deepEqual(parseBehaviorDelta(
    `### ${BEHAVIOR_DELTA_HEADING}\n\n  **Establish** — new facts.\n\n  The importer gets a rule.\n`,
  ).buckets.establish.unnamed, 1, "prose indented with its bucket is prose");

  // A sample cannot interrupt a paragraph: four spaces under a sentence is
  // that sentence wrapped, and reading it as code would drop a forecast.
  assert.equal(bucket("**Establish**\n\nThe importer gets a rule\n    whose id does not exist yet.").unnamed, 1,
    "a wrapped line indented four spaces is not a sample");
  // Under a list, four spaces is the item's own paragraph, which is what
  // markdown reads there too.
  assert.deepEqual(bucket("**Establish** — new facts.\n\n- `B-00000008`\n\n    ordered by id"),
    { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} }, "a loose-list paragraph is not a sample");
});


// verifies: B-8f1e1c37, B-918607a4

test("a bucket holding only an indented sample forgives no capture at close", () => {
  const root = workspace();
  const plan = planWith(root, "indented sample",
    "**Establish** — new facts.\n\n    - whatever the work turns up\n");
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37

test("a comment opener inside a fenced sample is sample text, not markup", () => {
  const delta = [
    "**Amend** — no longer accurate as written.",
    "",
    "```markdown",
    "<!-- an unterminated opener, shown as a sample",
    "```",
    "",
    "- `B-00000008`",
    "",
    "**Replace** — retired by this slice.",
    "",
    "- `B-00000009`",
  ].join("\n");
  const parsed = parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`);
  // Scanning for comments before fences let the opener eat the closing fence
  // and every bucket after it, so the ids below vanished: the strict
  // directions fired spuriously and `forecast_unmet` silently never fired at
  // all for promises the plan had made.
  assert.deepEqual(parsed.buckets.amend.ids, ["B-00000008"], "the Amend id survives the sample");
  assert.deepEqual(parsed.buckets.replace.ids, ["B-00000009"], "so does the bucket after it");
  // A fence inside a comment opens nothing, because no reader of the plan
  // sees it.
  assert.deepEqual(parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "",
    "<!-- a note holding a ``` fence -->", "",
    "**Amend** — no longer accurate as written.", "", "- `B-00000008`", "",
  ].join("\n")).buckets.amend.ids, ["B-00000008"], "a fence inside a comment opens nothing");
});


// verifies: B-8f1e1c37, B-918607a4

test("a promise below a fenced sample holding a comment opener is still forecast_unmet", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "commented sample", [
    "**Amend** — no longer accurate as written.",
    "",
    "```markdown",
    "<!-- an unterminated opener, shown as a sample",
    "```",
    "",
    `- \`${promised}\``,
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37

// A fence closes on a run of the same character, at least as long as the one
// that opened it, with nothing but whitespace behind it. Comparing only the
// marker's first character read a shorter run and an info-string line as
// closes, cut the sample in half, and read the text below the cut as a prose
// forecast that turned the Establish bucket loose.
test("a fence closes only on a marker markdown would close it with", () => {
  const bucket = (delta) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${delta}\n`).buckets.establish;
  const zero = { ids: [], entries: 0, unnamed: 0, owners: {} };

  // A sample that shows a fenced block is itself opened with four backticks.
  // The inner ``` is too short to close it, so the whole thing is one sample
  // and the bucket holding nothing but it forecasts zero.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "````markdown",
    "```",
    "whatever the work turns up",
    "```",
    "````",
  ].join("\n")), zero, "a four-backtick fence is not closed by three");

  // An info string is what opens a fence, never what closes one.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "```",
    "a sample",
    "```js",
    "whatever the work turns up",
    "```",
  ].join("\n")), zero, "a marker carrying an info string closes nothing");

  // Tildes and backticks are different fences, so neither closes the other.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "~~~markdown",
    "```",
    "whatever the work turns up",
    "```",
    "~~~",
  ].join("\n")), zero, "a backtick run does not close a tilde fence");

  // Indented four spaces past the bucket, a marker is sample text rather than
  // a fence, so it opens nothing that could swallow the bucket below it.
  assert.deepEqual(bucket([
    "**Establish** — new facts.",
    "",
    "A sample looks like:",
    "",
    "    ```markdown",
    "    whatever the work turns up",
    "",
    "- `B-00000008`",
  ].join("\n")), { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} },
  "a marker inside an indented sample opens no fence");
});


// verifies: B-8f1e1c37, B-918607a4

test("an Establish bucket holding only a sample the old fence rule cut in half forecasts zero", () => {
  const root = workspace();
  const plan = planWith(root, "four backtick sample", [
    "**Establish** — new facts.",
    "",
    "````markdown",
    "```",
    "whatever the work turns up",
    "```",
    "````",
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37

// The indented spelling of a sample outranks the comment scan for the same
// reason the fenced spelling does. Cutting comments while the lines were still
// being grouped let an opener inside an indented sample swallow every bucket
// below it, and `forecast_unmet` then silently never fired for the ids that
// went with them.
test("a comment opener inside an indented sample is sample text, not markup", () => {
  const parsed = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "**Amend** — no longer accurate as written.",
    "",
    "A bucket looks like:",
    "",
    "    <!-- an unterminated opener, shown as a sample",
    "",
    "- `B-00000008`",
    "",
    "**Replace** — retired by this slice.",
    "",
    "- `B-00000009`",
    "",
  ].join("\n"));
  assert.deepEqual(parsed.buckets.amend.ids, ["B-00000008"], "the Amend id survives the sample");
  assert.deepEqual(parsed.buckets.replace.ids, ["B-00000009"], "so does the bucket after it");
  assert.equal(parsed.confident, true, "an indented sample is a shape with a rule, not an unsure one");
});


// verifies: B-8f1e1c37, B-918607a4

test("a promise below an indented sample holding a comment opener is still forecast_unmet", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "indented commented sample", [
    "**Amend** — no longer accurate as written.",
    "",
    "A bucket looks like:",
    "",
    "    <!-- an unterminated opener, shown as a sample",
    "",
    `- \`${promised}\``,
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37, B-cb5aaf7e

// `documentHeadings` decides where the subsection ends, and every reader below
// it sees only what it cut. A heading nobody reading the plan sees as a heading
// truncated the subsection and every bucket under the cut vanished. This is
// wider than the delta: the same scan splits a plan's `##` sections, so a
// commented-out or indented heading mis-slices any plan document.
test("a heading no reader of the plan sees does not end the subsection", () => {
  const commented = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "**Amend** — no longer accurate as written.",
    "",
    "<!--",
    "## a note that looks like a heading",
    "-->",
    "",
    "- `B-00000008`",
    "",
  ].join("\n"));
  assert.deepEqual(commented.buckets.amend.ids, ["B-00000008"], "a heading inside a comment is not a heading");
  assert.equal(commented.confident, true);

  const indented = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "**Amend** — no longer accurate as written.",
    "",
    "A subsection looks like:",
    "",
    `    ## ${BEHAVIOR_DELTA_HEADING}`,
    "",
    "- `B-00000008`",
    "",
  ].join("\n"));
  assert.deepEqual(indented.buckets.amend.ids, ["B-00000008"], "a heading in an indented sample is not a heading");
  assert.equal(indented.confident, true);

  const listed = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`,
    "", "**Keep** — unchanged.", "", "- `B-11111111`", "  # note", "  `B-22222222`", "",
  ].join("\n"));
  assert.deepEqual(listed.buckets.keep.ids, ["B-11111111", "B-22222222"]);
  assert.deepEqual(listed.noted_not_forecast, []);

  // The same cut, one level up: a plan's own `##` sections. A commented-out
  // heading between two sections used to start a section of its own and end
  // the one above it at a line no reader sees.
  const document = [
    "Plan: Hidden Headings",
    "=====================",
    "",
    "> Idea: IDEA-2026-09-something",
    "",
    "## Concept",
    "",
    "The exporter writes one row per record.",
    "",
    "<!-- ## Workflows was drafted here and then commented out -->",
    "",
    "Still the concept, and still drafted.",
    "",
    "## Workflows",
    "",
    "An operator runs the export and sees the rows.",
    "",
    "## Specifications",
    "",
    "One row per record, ordered by id.",
    "",
  ].join("\n");
  const parsed = parsePlan(document);
  assert.equal(parsed.sections.concept.drafted, true);
  assert.ok(parsed.sections.concept.body.includes("Still the concept"),
    "the commented heading does not end the section above it");
  assert.equal(parsed.sections.workflows.drafted, true);
  assert.equal(parsed.sections.specifications.drafted, true);
});


// verifies: B-8f1e1c37, B-918607a4

test("a promise below a heading no reader sees is still forecast_unmet", () => {
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "commented heading", [
    "**Amend** — no longer accurate as written.",
    "",
    "<!--",
    "## a note that looks like a heading",
    "-->",
    "",
    `- \`${promised}\``,
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// Which of two subsections under the same heading is the plan's forecast is not
// decidable from the document, and taking the first one silently discarded
// everything written in the second.
test("two Behavior delta subsections are unsure, not the first one", () => {
  const parsed = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "",
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Amend** — `B-00000008` is stale as written", "",
  ].join("\n"));
  assert.equal(parsed.confident, false);
  assert.deepEqual(parsed.unreadable, [doubledSubsection(1, 5)]);

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "two subsections", "**Establish** — _None._\n");
  const path = join(root, plan);
  writeFileSync(path, `${readFileSync(path, "utf8")}\n### ${BEHAVIOR_DELTA_HEADING}\n\n`
    + `**Amend** — \`${promised}\` is stale as written\n`);
  const goalId = toGoal(root, plan);

  // The goal amends nothing. Read as the first subsection alone, the promise
  // below never reaches `amend.ids` and `forecast_unmet` never fires: the goal
  // closed clean with no divergence recorded anywhere.
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assertReasons(refused.details.unreadable, [`more than one ${BEHAVIOR_DELTA_HEADING} subsection, on lines `]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// A bucket whose name is written where no lead-in can open one opens no bucket
// at all, and four empty buckets read as a plan that promised nothing.
test("a bucket spelled as a heading, a bare label, or inside a blockquote is unsure", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const shapes = [
    ["a heading", "#### Amend\n\n- `B-00000008` is stale as written\n\n#### Establish\n\n- _None._"],
    ["a bare label", "Amend: `B-00000008` is stale as written\n\nEstablish: _None._"],
    // The separator is what closes the word, and no emphasis means the
    // separator is the only evidence there is. A colon, a dash of any length
    // and a full stop each close it; the line reads as a label to anyone.
    // Paired with a lead-in this reader does open, so the bare label is the
    // only line that can make the answer unsure.
    ["a bare label with an em dash", "Amend — `B-00000008` is stale as written\n\n**Establish** — _None._"],
    ["a bare label with two hyphens", "Amend -- `B-00000008` is stale as written\n\n**Establish** — _None._"],
    ["a bare label with a full stop", "Amend. `B-00000008` is stale as written\n\n**Establish** — _None._"],
    ["a blockquote", "> **Amend** — `B-00000008` is stale as written\n>\n> **Establish** — _None._"],
  ];
  for (const [name, body] of shapes) {
    const parsed = delta(body);
    assert.equal(parsed.confident, false, name);
    assert.ok(parsed.unreadable.some((reason) => reason.includes(houseFormRefusal("Amend", 3))),
      `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend, { ids: [], entries: 0, unnamed: 0, owners: {} },
      `${name}: the ids under a bucket nobody opened are dropped, which is why the answer is unsure`);
  }

  // The same label one line over: written under a bucket that did open, it is
  // chrome to this reader and a bucket to every reader of the rendered plan,
  // and the promise under it never reaches `amend.ids` either.
  for (const body of [
    "**Keep** — still true.\n\n- `B-00000001`\n\nAmend: `B-00000002` is stale as written",
    "**Keep** — still true.\n\n- `B-00000001`\n\n> **Amend** — `B-00000002` is stale as written",
  ]) {
    const parsed = delta(body);
    assertReasons(parsed.unreadable, [houseFormRefusal("Amend", 7)], body);
    assert.deepEqual(parsed.buckets.amend, { ids: [], entries: 0, unnamed: 0, owners: {} }, body);
  }

  // A sentence that opens with a direction is refused with the rest of them.
  // The word is read as a word and nothing else is asked: whether a comma or a
  // bracket carries it on into a clause was the enumerated bound the closure
  // replaced, and the enumeration is what kept being short by one. Inside this
  // subsection a line begins with the house form or it begins with something
  // that is not a direction.
  for (const body of [
    "**Keep** — `B-00000001`\n\n**Establish**\n\n- Amend, replace, or keep a behavior in one command\n- Keep (and amend) the docs beside the code",
    "**Keep** — `B-00000001`\n\nAmend, replace and retire all write through the controller.\n\n**Establish** — _None._",
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, false, `${body}\n${JSON.stringify(parsed.unreadable)}`);
    assert.ok(parsed.unreadable.every(anyHouseFormRefusal), `${body}\n${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.keep.ids, ["B-00000001"], body);
  }

  // And the bound that keeps ordinary prose safe: the direction has to be the
  // line's own first **word**. A longer word that merely starts the same way,
  // and a sentence that names a direction anywhere but at its head, are not
  // asked about at all.
  for (const body of [
    "**Keep** — `B-00000001`\n\nThe controller writes every amend, replace and retire.\n\n**Establish** — _None._",
    "**Keep** — `B-00000001`\n\nAmendments to the exporter are out of scope.\n\n**Establish** — _None._",
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, true, `${body}\n${JSON.stringify(parsed.unreadable)}`);
  }

  // A subsection holding forecasts and no bucket at all says so on its own,
  // whether or not any line looked like a label.
  const unlabelled = delta("The set moves like this:\n\n- `B-00000008` is stale as written");
  assert.equal(unlabelled.confident, false);
  assert.deepEqual(unlabelled.unreadable, ["a subsection with no bucket in it"]);

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "heading buckets",
    `#### Amend\n\n- \`${promised}\` is stale as written\n\n#### Establish\n\n- _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assertReasons(refused.details.unreadable, [
    houseFormRefusal("Amend", 23), houseFormRefusal("Establish", 27),
    "a subsection with no bucket in it",
  ]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37, B-918607a4

// A sample is a sample wherever it stands. Joining the subsection's lines and
// trimming them stripped the indentation off the first one, so the top of the
// subsection was the one place an indented sample read as live markdown.
test("an indented sample at the top of the subsection is still a sample", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const sample = "    **Establish** — the exporter gains rules we cannot name yet";
  const atTop = delta(sample);
  const lower = delta(`A sentence above it.\n\n${sample}`);
  assert.deepEqual(atTop.buckets.establish, lower.buckets.establish);
  assert.deepEqual(atTop.buckets.establish, { ids: [], entries: 0, unnamed: 0, owners: {} });
  assert.equal(atTop.confident, true, JSON.stringify(atTop.unreadable));

  const root = workspace();
  const plan = planWith(root, "sample at the top", `${sample}\n`);
  const goalId = toGoal(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "lib/importer.mjs", ["--goal", goalId]);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});
