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


// verifies: B-8f1e1c37, B-eeb1f9f4, B-cb5aaf7e

// Markdown's other spelling of a heading. The scan that splits a plan into
// sections and a subsection out of one read `#` alone, so a heading a reader
// plainly sees was invisible to both — and the block under it was read as more
// of the bucket above.
test("a heading underlined with dashes is a heading to the section and subsection splits", () => {
  const plan = [
    "Plan: setext headings", "=====================", "", "> Idea: IDEA-2026-09-something", "",
    "Concept", "-------", "", "A thing worth working out first.", "",
    "## Workflows", "", "An operator runs the export and sees the rows.", "",
    "Specifications", "--------------", "", "One row per record, ordered by id.", "",
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "",
    "Appendix", "--------", "", "**Establish** — the exporter gains rules we cannot name yet", "",
  ].join("\n");

  // The section split sees both underlined headings, and the body under one
  // starts below its underline rather than on it.
  const parsed = parsePlan(plan);
  assert.equal(parsed.sections.concept.drafted, true);
  assert.equal(parsed.sections.specifications.drafted, true);
  assert.ok(parsed.sections.specifications.body.startsWith("One row per record"),
    parsed.sections.specifications.body);

  // And the subsection ends at the underlined heading below it, so the block
  // under that heading is not the Establish bucket's. Read the old way it was,
  // and a bucket that forecast zero turned loose and forgave every capture.
  const delta = parseBehaviorDelta(plan);
  assert.equal(delta.authored, true);
  assert.deepEqual(delta.buckets.establish, { ids: [], entries: 0, unnamed: 0, owners: {} });
  // The heading is read correctly and the bucket under it is still lost, which
  // is the document's mistake and not the parser's — and that is the reason to
  // say so rather than a reason for silence. An `**Establish**` outside the
  // subsection is read by nobody: it forecasts nothing, `forecast_unmet` can
  // never fire for it, and the close would pass with no record at all. So the
  // parse is not confident, and it names the bucket rather than the dashes.
  assert.equal(delta.confident, false, JSON.stringify(delta.unreadable));
  assertReasons(delta.unreadable, [strandedRefusal("Establish", 27)]);

  // A run of dashes with no paragraph over it is still a thematic break, not a
  // heading — which is a shape the bucket reader has no rule for, and says so.
  const broken = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — new facts.", "", "- `B-00000008`", "", "---", "",
  ].join("\n"));
  assert.deepEqual(broken.unreadable, ["establish holds a thematic break or setext underline"]);
});


// verifies: B-eeb1f9f4, B-918607a4

// The setext scan reads a paragraph under a run of dashes as a heading, which
// is markdown's rule — but only for a paragraph. A blockquote, a table row and
// a lazy list continuation are not one, and CommonMark reads the dashes under
// each of them as a thematic break. Accumulating them invented headings the
// rendered plan does not show, and an invented heading truncates the
// subsection with every bucket below the cut: `forecast_unmet` silently never
// fired for the promise written there. Telling the three apart exactly is a
// markdown implementation, so the answer is unsure.
test("a run of dashes this reader will not underline is unsure, not an invented heading", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const below = "**Amend** — `B-00000009` is stale as written";
  const cut = "a run of dashes or equals signs this reader cannot place";
  for (const above of ["> an aside about the exporter", "| column | column |\n| --- | --- |"]) {
    const read = delta(`**Establish** — _None._\n\n${above}\n---\n\n${below}`);
    assert.equal(read.confident, false, `${above}\n${JSON.stringify(read)}`);
    assert.ok(read.unreadable.includes(cut), JSON.stringify(read.unreadable));
    // And the bucket below the cut is read rather than lost, which is what the
    // invented heading was throwing away.
    assert.deepEqual(read.buckets.amend.ids, ["B-00000009"], JSON.stringify(read.buckets.amend));
  }
  // A continuation inside a list item is placed by its content column. The
  // margin rule beneath it is a break, and the following bucket remains read.
  const continued = delta(`**Establish** — _None._\n\n- an item\n  lazily continued\n---\n\n${below}`);
  assert.ok(!continued.unreadable.includes(cut), JSON.stringify(continued.unreadable));
  assert.deepEqual(continued.buckets.amend.ids, ["B-00000009"]);
  // The doubt lasts as long as the run does. A plain line under a blockquote
  // is a lazy continuation of the quote, not a paragraph of its own, so a run
  // this scan will not underline stays that way until a blank line ends it.
  const lazy = delta(`**Establish** — _None._\n\n> an aside\na continuation of it\n---\n\n${below}`);
  assert.equal(lazy.confident, false, JSON.stringify(lazy));
  assert.ok(lazy.unreadable.includes(cut), JSON.stringify(lazy.unreadable));
  assert.deepEqual(lazy.buckets.amend.ids, ["B-00000009"], JSON.stringify(lazy.buckets.amend));
  // A bullet is the shape CommonMark settles: a run of dashes under a list
  // item closes the list and is a break, so it is not this new reason.
  const bulleted = delta("**Establish** — new facts.\n\n- `B-00000008`\n\n---\n");
  assert.deepEqual(bulleted.unreadable, ["establish holds a thematic break or setext underline"]);
  // And an ordinary paragraph under dashes is still the heading it renders as
  // — the dashes are placed, so this reason is not the one it gets. The Amend
  // bucket below it is outside the subsection, which is the other one.
  const heading = delta("**Establish** — _None._\n\nAppendix\n--------\n\n**Amend** — `B-00000009`");
  assert.ok(!heading.unreadable.includes(cut), JSON.stringify(heading.unreadable));
  assertReasons(heading.unreadable, [strandedRefusal("Amend", 8)]);
  assert.deepEqual(heading.buckets.amend.ids, []);

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "dashes under an aside",
    `**Establish** — _None._\n\n> an aside about the exporter\n---\n\n**Amend** — \`${promised}\` is stale as written\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.ok(refused.details.unreadable.includes(cut), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// The same invented heading, reached from a line that is not prose at all. A
// run of asterisks, underscores, dashes or equals signs is a thematic break
// and a `[ref]: /url` line is a link reference definition; markdown underlines
// neither of them, but this scan opened a paragraph on each and the run of
// dashes on the next line turned that paragraph into a level-1 or level-2
// heading nobody reading the plan sees. The heading truncated the subsection,
// and the Amend promise below the cut was lost with `confident: true` — the
// false pass that leaves no trace. A line with no letter or digit in it opens
// no paragraph here, so the underline under it is unplaceable instead.
test("two runs of punctuation invent no heading, they are unsure", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const below = "**Amend** — `B-00000009` is stale as written";
  const cut = "a run of dashes or equals signs this reader cannot place";
  const shapes = ["***\n---", "___\n---", "---\n---", "***\n===", "[ref]: https://example.com/spec\n---"];
  for (const above of shapes) {
    const read = delta(`**Establish** — _None._\n\n${above}\n\n${below}`);
    assert.equal(read.confident, false, `${above}\n${JSON.stringify(read)}`);
    assert.ok(read.unreadable.includes(cut), `${above}\n${JSON.stringify(read.unreadable)}`);
    // And the promise below the invented cut is read rather than thrown away.
    assert.deepEqual(read.buckets.amend.ids, ["B-00000009"], `${above}\n${JSON.stringify(read.buckets.amend)}`);
  }
  // A single rule with blank lines around it is the control: it is the shape
  // the bucket reader already had a reason for, and it does not gain this one.
  const single = delta(`**Establish** — _None._\n\n---\n\n${below}`);
  assert.ok(!single.unreadable.includes(cut), JSON.stringify(single.unreadable));
  // A paragraph of prose under a run of dashes is still the heading it renders
  // as, punctuation inside it and all — so the dashes are placed and this
  // reason is not the one it gets. The Amend bucket stranded below it is.
  const heading = delta("**Establish** — _None._\n\nAppendix — notes (2026)\n--------\n\n**Amend** — `B-00000009`");
  assert.ok(!heading.unreadable.includes(cut), JSON.stringify(heading.unreadable));
  assertReasons(heading.unreadable, [strandedRefusal("Amend", 8)]);
  assert.deepEqual(heading.buckets.amend.ids, []);

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "dashes under a thematic break",
    `**Establish** — _None._\n\n***\n---\n\n**Amend** — \`${promised}\` is stale as written\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.ok(refused.details.unreadable.includes(cut), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// `#### Amend` is a bucket this reader has no rule for and says so. The same
// label one heading level up ends the subsection instead, so the line never
// reaches the segmenter and the label check never sees it — Amend read empty,
// confidently, and the promise under it was never held to the goal. The
// heading that ends the subsection is asked the same question as the ones
// inside it, whatever level markdown gives it.
test("a bucket named by the heading that ends the subsection is unsure", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const spellings = [
    "### Amend\n\n- `B-00000009` is stale as written",
    "Amend\n-----\n\n- `B-00000009` is stale as written",
    "## Amend\n\n- `B-00000009` is stale as written",
    // A heading whose title merely opens with a bucket's name is the same
    // bucket to a reader of the rendered plan, and the promise is on the
    // heading line itself. Requiring the whole title let this one through.
    "#### Amend — `B-00000009` is stale as written",
    "### Amend: `B-00000009` is stale as written",
  ];
  for (const spelling of spellings) {
    const read = delta(`**Establish** — _None._\n\n${spelling}`);
    assert.equal(read.confident, false, `${spelling}\n${JSON.stringify(read)}`);
    assert.ok(read.unreadable.some((reason) => reason.includes(houseFormRefusal("Amend", 5))),
      `${spelling}\n${JSON.stringify(read.unreadable)}`);
  }
  // A heading that is not a bucket's name still ends the subsection quietly,
  // which is the boundary rule this does not disturb.
  const ordinary = delta("**Establish** — _None._\n\n### Follow-up\n\n- `B-00000009` is stale");
  assert.equal(ordinary.confident, true, JSON.stringify(ordinary.unreadable));
  // The bound on the name is a word boundary, so an ordinary word that merely
  // starts with one is prose.
  for (const title of ["Amendments to the exporter", "Established rules", "Keeper of the ids"]) {
    const word = delta(`**Establish** — _None._\n\n#### ${title}\n\n- \`B-00000009\` is stale`);
    assert.equal(word.confident, true, `${title}\n${JSON.stringify(word.unreadable)}`);
  }
  // And a `## Keep` in some later section of the document is not this
  // subsection's business: the scan stops at the section boundary.
  const later = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "",
    "## Appendix", "", "notes", "", "## Keep", "", "more notes", "",
  ].join("\n"));
  assert.equal(later.confident, true, JSON.stringify(later.unreadable));

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "amend as a heading",
    `**Establish** — _None._\n\nAmend\n-----\n\n- \`${promised}\` is stale as written\n`);
  const refused = gdd(root, ["plan", "to-goal", "--plan", plan]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "work_unreadable");
  assert.ok(refused.details.problems.some((problem) => problem.text === "-----"), JSON.stringify(refused.details));
});


// verifies: B-eeb1f9f4, B-918607a4

// `authored: false` with `confident: true` is a stronger bypass than unsure:
// `planForecast` returns null, so nothing is measured, nothing is refused and
// nothing rides the close event. A subsection nobody wrote has earned that; a
// subsection whose own first paragraph became the title of the heading that
// ends it has not, and one line of dashes moves a document from the first
// state to the second.
test("a subsection emptied by a heading made of its own text is unsure, not unwritten", () => {
  const emptied = "a Behavior delta subsection ended by an underlined heading made of its own text";
  const swallowed = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "**Amend** — `B-00000009`", "---", "",
  ].join("\n"));
  assert.equal(swallowed.authored, false);
  assert.equal(swallowed.confident, false, JSON.stringify(swallowed));
  // The bucket label swallowed into the heading's title is a second true
  // reason for the same edit, and both are stated.
  assertReasons(swallowed.unreadable, [houseFormRefusal("Establish", 3), emptied]);

  // A subsection genuinely followed by nothing, and one still on the template
  // stub, are unwritten as before — no forecast, and no refusal.
  const nothing = parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n## Appendix\n\nnotes\n`);
  assert.equal(nothing.authored, false);
  assert.equal(nothing.confident, true, JSON.stringify(nothing.unreadable));

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "subsection swallowed whole",
    `**Establish** — _None._\n**Amend** — \`${promised}\` is stale as written\n---\n`);
  const refused = gdd(root, ["plan", "to-goal", "--plan", plan]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "work_unreadable");
  assert.ok(refused.details.problems.some((problem) => problem.text === "---"), JSON.stringify(refused.details));
});


// verifies: B-eeb1f9f4, B-918607a4

// `BULLET_LINE` wants whitespace behind a list marker, so a line that is only
// `1.` is no bullet — and while a digit counted as a word, it was prose the
// scan opened a paragraph on, which the `---` under it turned into a level-2
// heading. The Behavior delta subsection was truncated there and every bucket
// below the cut vanished: `forecast_unmet` silently never fired. The fix is
// the doubt already written for `***` and `---`, said once about a wider
// class — a line with no letter in it is not prose a run of dashes underlines.
test("a bare list marker invents no heading, it is unsure", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const below = "**Amend** — `B-00000009` is stale as written";
  const cut = "a run of dashes or equals signs this reader cannot place";
  for (const marker of ["1.", "1)", "  1.", "1.\n2.", "12.", "2026", "42 — 43"]) {
    for (const rule of ["---", "==="]) {
      const read = delta(`**Establish** — _None._\n\n${marker}\n${rule}\n\n${below}`);
      assert.equal(read.confident, false, `${marker}\n${rule}\n${JSON.stringify(read)}`);
      assert.ok(read.unreadable.includes(cut), `${marker}\n${JSON.stringify(read.unreadable)}`);
      // And the promise below the invented cut is read rather than thrown away.
      assert.deepEqual(read.buckets.amend.ids, ["B-00000009"], JSON.stringify(read.buckets.amend));
    }
  }
  // A marker with an item behind it is a list, which CommonMark settles: the
  // run of dashes under it closes the list and is a break. That shape keeps
  // the answer it already had and does not gain this reason.
  const listed = delta("**Establish** — new facts.\n\n1. `B-00000008`\n\n---\n");
  assert.deepEqual(listed.unreadable, ["establish holds a thematic break or setext underline"]);
  // Prose carrying a digit is prose, and the heading it renders as is read.
  const heading = delta("**Establish** — _None._\n\nAppendix 2\n----------\n\n**Amend** — `B-00000009`");
  assert.ok(!heading.unreadable.includes(cut), JSON.stringify(heading.unreadable));

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "dashes under a list marker",
    `**Establish** — _None._\n\n1.\n---\n\n**Amend** — \`${promised}\` is stale as written\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised]);
  assert.ok(refused.details.unreadable.includes(cut), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// A genuine heading between `### Behavior delta` and a bucket ends the
// subsection, and the bucket written below it is read by nobody: its ids never
// reach a bucket, `forecast_unmet` cannot fire for the promise it makes, and
// the close passes with nothing on its event. The parser is reading the
// document correctly and the document is wrong — which is the reason to speak,
// not a reason for silence. Everywhere else here an ambiguous document costs
// one `--deviation` line, and a bucket stranded outside the subsection is an
// ambiguous document. It costs the same one line.
test("a bucket lead-in stranded outside the subsection is unsure, not silence", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const enders = ["## Follow-up", "### Notes", "# Postscript", "Appendix\n--------", "Notes\n====="];
  const spellings = [
    "**Amend** — `B-00000009` is stale as written",
    "__Establish__ — the exporter gains a rule",
    "Replace: `B-00000009`",
    "> **Keep** — `B-00000009`",
    "#### Amend",
  ];
  for (const ender of enders) {
    for (const spelling of spellings) {
      const read = delta(`**Establish** — _None._\n\n${ender}\n\n${spelling}\n`);
      assert.equal(read.confident, false, `${ender}\n${spelling}\n${JSON.stringify(read)}`);
      assert.ok(read.unreadable.some(anyStrandedRefusal),
        `${ender}\n${spelling}\n${JSON.stringify(read.unreadable)}`);
      // The bucket really is outside: nothing under the heading reaches one.
      assert.deepEqual(read.buckets.amend.ids, [], JSON.stringify(read.buckets.amend));
    }
  }
  // An ordinary heading with no bucket under it still ends the subsection
  // quietly, which is the boundary rule this does not disturb.
  const quiet = delta("**Establish** — _None._\n\n## Follow-up\n\nnotes about the exporter\n");
  assert.equal(quiet.confident, true, JSON.stringify(quiet.unreadable));
  // A bucket shown inside a fenced sample below the subsection forecasts
  // nothing by being shown, the rule that holds everywhere else here.
  const sample = delta("**Establish** — _None._\n\n## Follow-up\n\n```\n**Amend** — `B-00000009`\n```\n");
  assert.equal(sample.confident, true, JSON.stringify(sample.unreadable));
  // And one section boundary is the bound: a `**Keep**` two boundaries down
  // belongs to a part of the document that has plainly moved on.
  const far = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "",
    "## Appendix", "", "notes", "", "## Elsewhere", "", "**Keep** — `B-00000009`", "",
  ].join("\n"));
  assert.equal(far.confident, true, JSON.stringify(far.unreadable));

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a bucket below the subsection",
    `**Establish** — _None._\n\n## Follow-up\n\n**Amend** — \`${promised}\` is stale as written\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some((reason) => reason.includes(strandedRefusal("Amend", 27))),
    JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// The one heading exempted from the stranding scan is a *second* `### Behavior
// delta` subsection, because a bucket under that one is inside a subsection
// and which of the two the plan forecast from is the question `more than one
// Behavior delta subsection` already asks. Exempting on the title's words
// alone let `# Behavior delta`, `## Behavior delta` and `Behavior delta`
// underlined with dashes end the subsection, strand every bucket below them,
// and raise nothing — while the level filter that asks the other question
// looks at level 3 only, so neither reason fired and the close sailed through.
// Nothing forecasts from a heading at those levels, so a bucket below one is
// as lost as a bucket below `# Postscript`.
test("only a second level-3 Behavior delta heading is exempt from the stranding scan", () => {
  const delta = (ender) => parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "", ender, "",
    "**Amend** — `B-00000009` is stale as written", "", "## Elsewhere", "", "notes", "",
  ].join("\n"));
  for (const ender of [
    `# ${BEHAVIOR_DELTA_HEADING}`,
    `## ${BEHAVIOR_DELTA_HEADING}`,
    `## **${BEHAVIOR_DELTA_HEADING}**`,
    `# ${BEHAVIOR_DELTA_HEADING}.`,
    `${BEHAVIOR_DELTA_HEADING}\n--------------`,
    `${BEHAVIOR_DELTA_HEADING}\n==============`,
  ]) {
    const read = delta(ender);
    assert.equal(read.confident, false, `${ender}\n${JSON.stringify(read)}`);
    assert.ok(read.unreadable.some((reason) => reason.includes("labels Amend outside the")),
      `${ender}\n${JSON.stringify(read.unreadable)}`);
    assert.equal(read.unreadable.length, 1, `${ender}\n${JSON.stringify(read.unreadable)}`);
    assert.deepEqual(read.buckets.amend.ids, [], `${ender}\n${JSON.stringify(read.buckets.amend)}`);
  }
  // A second `### Behavior delta` is still the exception, and the reason it
  // gets is the one that asks which of the two the plan forecast from.
  const second = delta(`### ${BEHAVIOR_DELTA_HEADING}`);
  assertReasons(second.unreadable, [`more than one ${BEHAVIOR_DELTA_HEADING} subsection, on lines `],
    JSON.stringify(second.unreadable));
  // And a `#### Behavior delta` never ends the subsection at all: it is inside
  // it, so the bucket under it is read exactly as before.
  const deeper = delta(`#### ${BEHAVIOR_DELTA_HEADING}`);
  assert.equal(deeper.confident, true, JSON.stringify(deeper.unreadable));
  assert.deepEqual(deeper.buckets.amend.ids, ["B-00000009"], JSON.stringify(deeper.buckets.amend));

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a bucket under a second-level delta heading",
    `**Establish** — _None._\n\n## ${BEHAVIOR_DELTA_HEADING}\n\n**Amend** — \`${promised}\` is stale as written\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some((reason) => reason.includes("labels Amend outside the")),
    JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// A bucket's name written as a **list item** is a bucket to every reader of
// the rendered plan and an entry of the list it stands in to markdown. Neither
// reading is provably the author's, so the answer is unsure — the id under it
// used to be harvested into the bucket above (Keep, which nothing measures) or
// dropped into no bucket at all, with the promise confidently lost.
test("a bucket lead-in written as a list item is unsure", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const shapes = [
    ["under Keep", "**Keep** — `B-00000001`\n\n- **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["first, then Establish", "- **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["numbered", "1. **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["numbered with a paren", "1) **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["an asterisk marker", "* **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["inside Keep's own list", "**Keep**\n\n- `B-00000001`\n- **Replace** — `B-00000009` becomes false\n\n**Establish** — _None._"],
    ["nothing after the label", "**Keep** — `B-00000001`\n\n- **Amend**\n\n- `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a bare label in an item", "**Keep** — `B-00000001`\n\n- Amend: `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a bare label with a dash", "**Keep** — `B-00000001`\n\n- Amend — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a bare label with two hyphens", "**Keep** — `B-00000001`\n\n- Amend -- `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a bare label with a full stop", "**Keep** — `B-00000001`\n\n- Amend. `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["inside a blockquote", "**Keep** — `B-00000001`\n\n> - **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a blockquote inside the item", "**Keep** — `B-00000001`\n\n- > **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
    // The separator inside the run rather than after it. These are the
    // spellings the head-of-line rule opens a bucket from, one list marker
    // away — an item is still an item, and an enumerated separator read only
    // after the closing markers left every one of them confidently lost.
    ["a dash inside the run", "**Keep** — `B-00000001`\n\n- **Amend —** `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a full stop inside the run", "**Keep** — `B-00000001`\n\n- **Amend.** `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a bracketed aside inside the run", "**Keep** — `B-00000001`\n\n- **Amend (this slice)** `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["bold-italic", "**Keep** — `B-00000001`\n\n- **_Amend_** `B-00000009` is stale as written\n\n**Establish** — _None._"],
    // A separator this rule never enumerated, which is the whole reason it no
    // longer enumerates any of them.
    ["an arrow after the run", "**Keep** — `B-00000001`\n\n- **Amend** -> `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a pipe after the run", "**Keep** — `B-00000001`\n\n- **Amend** | `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a bracket after the run", "**Keep** — `B-00000001`\n\n- **Amend** (`B-00000009` is stale as written)\n\n**Establish** — _None._"],
    ["a slash after the run", "**Keep** — `B-00000001`\n\n- **Amend** / `B-00000009` is stale as written\n\n**Establish** — _None._"],
    // A task list draws a box between the marker and the label; the slip is
    // the same one with a box beside it.
    ["a task list box", "**Keep** — `B-00000001`\n\n- [ ] **Amend** - `B-00000009` is stale as written\n\n**Establish** — _None._"],
    ["a ticked task list box", "**Keep** — `B-00000001`\n\n- [x] **Amend** — `B-00000009` is stale as written\n\n**Establish** — _None._"],
  ];
  for (const [name, body] of shapes) {
    const parsed = delta(body);
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
    assert.deepEqual(parsed.buckets.replace.ids, [], `${name}: ${JSON.stringify(parsed.buckets.replace)}`);
  }

  // An item whose first word is a bucket's name and runs straight on into a
  // sentence is refused with every other spelling of the name at the head of a
  // line. It is an entry about the `amend` command to one reader and a bucket
  // written a marker too low to another, and the document does not settle it —
  // which is exactly the class the closure answers the same way every time
  // rather than guessing at. An author who meant the sentence writes "The
  // `amend` command now takes a flag"; an author who meant the bucket writes
  // the lead at the head of a line. Either is one edit.
  for (const body of [
    "**Keep** — `B-00000001`\n\n**Establish**\n\n- **Amend** now takes a --resolves-defect flag",
    "**Keep**\n\n- **Keep** the exporter fast is the point\n\n**Establish** — _None._",
    "**Keep** — `B-00000001`\n\n**Establish**\n\n- Amend, replace, or keep a behavior in one command",
    "**Keep** — `B-00000001`\n\n**Establish**\n\n- Keep (and amend) the docs beside the code",
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, false, `${body}\n${JSON.stringify(parsed.unreadable)}`);
    assert.ok(parsed.unreadable.every(anyHouseFormRefusal), `${body}\n${JSON.stringify(parsed.unreadable)}`);
  }

  // The bound, and it is the word boundary: an item that opens with a longer
  // word, or with anything else at all, is an ordinary entry and stays
  // confident — otherwise an Establish list naming what a command now does
  // would be unreadable.
  for (const body of [
    "**Keep** — `B-00000001`\n\n**Establish**\n\n- The `amend` command now takes a --resolves-defect flag",
    "**Keep** — `B-00000001`\n\n**Establish**\n\n- Amendments to the exporter are out of scope",
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, true, `${body}\n${JSON.stringify(parsed.unreadable)}`);
  }

  // The same item below the heading that ended the subsection: stranded, and
  // said so by the scan that already reads that region.
  const strandedItem = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "",
    "## Follow-up", "", "- **Amend** — `B-00000009` is stale as written", "",
  ].join("\n"));
  assert.equal(strandedItem.confident, false, JSON.stringify(strandedItem));
  assertReasons(strandedItem.unreadable, [strandedRefusal("Amend", 7)]);

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a bulleted amend bucket",
    `**Keep** — still true.\n\n- **Amend** — \`${promised}\` is stale as written\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some(label), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// Where the closing markers fall around the name is exactly the difference the
// house form fixes. Every one of these renders as a bold label and none of
// them is the house form, so each is refused by name and by line rather than
// read — and the one shape the controller writes is read.
test("the closing markers fall where the house form puts them, or the line is refused", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const shapes = [
    ["a dash inside the run", "**Amend —** `B-00000009` is stale as written"],
    ["a full stop inside the run", "**Amend.** `B-00000009` is stale as written"],
    ["a bracketed aside inside the run", "**Amend (this slice)** — `B-00000009` is stale as written"],
    ["a comma inside the run", "**Amend,** `B-00000009` is stale as written"],
    ["bold-italic, asterisks outside", "**_Amend_** — `B-00000009` is stale as written"],
    ["bold-italic, underscores outside", "_**Amend**_ — `B-00000009` is stale as written"],
    ["triple markers with a dash inside", "***Amend —*** `B-00000009` is stale as written"],
    ["underscores with a dash inside", "__Amend —__ `B-00000009` is stale as written"],
  ];
  for (const [name, lead] of shapes) {
    const parsed = delta(`**Keep** — \`B-00000001\`\n\n${lead}\n\n**Establish** — _None._`);
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assertReasons(parsed.unreadable, [houseFormRefusal("Amend", 5)], name);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
  }

  // The house form, and the two tails it admits: a separator with the author's
  // words behind it, and an aside outside the run.
  for (const lead of [
    "**Amend** — `B-00000009` is stale as written",
    "**Amend**: `B-00000009` is stale as written",
    "**Amend** (this slice) — `B-00000009` is stale as written",
  ]) {
    const parsed = delta(`**Keep** — \`B-00000001\`\n\n${lead}\n\n**Establish** — _None._`);
    assert.equal(parsed.confident, true, `${lead}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, ["B-00000009"], lead);
    assert.deepEqual(parsed.buckets.keep.ids, ["B-00000001"], lead);
  }

  // A word after the name still opens no bucket — the tail's first character
  // is a letter, so the emphasis is on a word of a sentence rather than on a
  // label — but the line is now refused rather than read as the bucket above
  // it. This repository's own plan writes that sentence, in a section the
  // reader never looks at; written inside the subsection it costs one
  // `--deviation` line and one rewording, and the promised ids stay where they
  // were written.
  for (const line of [
    "**Amend is a fourth bucket**, not folded into Replace.",
    "**Keep 3 promises out of the delta**",
    // A run markdown never closes renders as the characters a reader sees, and
    // its first word is still the name.
    "**Amend — `B-00000009` is stale",
  ]) {
    const parsed = delta(`**Keep** — \`B-00000001\`\n\n${line}\n\n**Establish** — _None._`);
    assert.equal(parsed.confident, false, `${line}: ${JSON.stringify(parsed.unreadable)}`);
    assert.ok(parsed.unreadable.every(anyHouseFormRefusal), `${line}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${line}: ${JSON.stringify(parsed.buckets.amend)}`);
    // The ids stand where they were written — inside the bucket the line falls
    // in, which is Keep here. Nothing is moved and nothing is lost; the cost is
    // the deviation line.
    assert.ok(parsed.buckets.keep.ids.includes("B-00000001"), line);
  }
  // A hyphen joining the name to another word is one word, not a separator, so
  // the line opens with a word that is not a direction and is left alone.
  const joined = delta("**Amend-related work**\n\n**Establish** — _None._");
  assert.equal(joined.confident, true, JSON.stringify(joined.unreadable));
  assert.deepEqual(joined.buckets.amend.ids, [], JSON.stringify(joined.buckets.amend));

  // Stranded below the heading that ended the subsection, the same spelling is
  // a bucket outside the subsection.
  const stranded = parseBehaviorDelta([
    `### ${BEHAVIOR_DELTA_HEADING}`, "", "**Establish** — _None._", "",
    "### Notes", "", "**Amend —** `B-00000009` is stale as written", "",
  ].join("\n"));
  assert.equal(stranded.confident, false, JSON.stringify(stranded));
  assertReasons(stranded.unreadable, [strandedRefusal("Amend", 7)]);

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "an amend bucket with the dash inside the run",
    `**Keep** — still true.\n\n**Amend —** \`${promised}\` is stale as written\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some((reason) => reason.includes(houseFormRefusal("Amend", 25))),
    JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// The far side of that rule. A run that runs on past the name into words of
// its own is a label to one reader and a sentence to another, and opening a
// bucket from it is the worst answer available: `**Keep, …**` standing inside
// an open Amend bucket took every id below it into Keep, the one direction
// `planDivergence` never measures, and the close that should have refused
// passed in silence. Unsure is the answer, and it is loud.
test("an emphasis run holding words past the bucket's name is unsure", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const shapes = [
    ["a bolded sentence opening with a comma", "**Keep, in the sense above, is unchanged.**"],
    ["a bolded sentence opening with a colon", "**Keep: nothing here changes.**"],
    ["the whole line bolded", "**Keep, and everything under it stands**"],
    ["a bracketed aside and then words", "**Keep (mostly) the same set as before**"],
    ["italics rather than bold", "_Keep — the set below is unchanged for now_"],
  ];
  for (const [name, line] of shapes) {
    const parsed = delta(`**Amend** — the set below moves\n\n${line}\n\n- \`B-00000009\` is stale as written`);
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    // The line opened nothing, so the ids under it stay in the bucket that was
    // open — the promise is still measured, as well as being said aloud.
    assert.deepEqual(parsed.buckets.amend.ids, ["B-00000009"], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
    assert.deepEqual(parsed.buckets.keep.ids, [], `${name}: ${JSON.stringify(parsed.buckets.keep)}`);
  }

  // A whole bolded line carrying the label and its forecast together is the
  // same shape read the other way round, and it gets the same answer: the
  // reader who sees a bucket there and the reader who sees a bolded sentence
  // are both looking at the document, so it says it cannot be read rather than
  // choosing. The promise is not dropped in silence, which is the whole point.
  const wholeLine = delta("**Keep** — `B-00000001`\n\n**Amend — `B-00000009` is stale as written**\n\n**Establish** — _None._");
  assert.equal(wholeLine.confident, false, JSON.stringify(wholeLine));
  assert.ok(wholeLine.unreadable.some(label), JSON.stringify(wholeLine.unreadable));

  // The bound on the other side: a run holding only the name and its dressing
  // opens the bucket as before. The name straight into a word opens nothing —
  // the tail's first character is a letter — and is refused with every other
  // spelling at the head of a line.
  const prose = delta("**Amend is a fourth bucket**, not folded into Replace.\n\n**Keep** — `B-00000001`\n\n**Establish** — _None._");
  assert.equal(prose.confident, false, JSON.stringify(prose.unreadable));
  assert.ok(prose.unreadable.every(label), JSON.stringify(prose.unreadable));
  assert.deepEqual(prose.buckets.amend.ids, [], JSON.stringify(prose.buckets.amend));
  const opened = delta("**Amend** (this slice) — `B-00000009` is stale\n\n**Establish** — _None._");
  assert.equal(opened.confident, true, JSON.stringify(opened.unreadable));
  assert.deepEqual(opened.buckets.amend.ids, ["B-00000009"], JSON.stringify(opened.buckets.amend));

  // End to end: the goal amends nothing, and the plan's promise is neither
  // stolen into Keep nor read past. Both reasons ride the refusal.
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a bolded sentence inside an open bucket",
    `**Amend** — the set below moves\n\n**Keep, in the sense above, is unchanged.**\n\n- \`${promised}\` is stale as written\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised], JSON.stringify(refused.details));
  assert.ok(refused.details.unreadable.some(label), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-95c348cb, B-eeb1f9f4

// The judgement on the sibling shapes: an id standing in no bucket while
// buckets are present is dropped, confidently, and that is the answer. This
// one pins a decision rather than a repair — it passes before the two above
// were fixed and after — and it is here so the next reader of the "only when
// nothing opened" condition finds the reasoning instead of re-deriving it.
test("an id outside every bucket, with buckets present, forecasts nothing and stays confident", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  // `#### Follow-up` exists precisely so its list is not donated to the bucket
  // above as forecasts. Nothing there names a direction, so no promise is
  // lost, and firing unsure on it would make the supported shape unreadable.
  const followUp = delta("**Keep** — `B-00000001`\n\n**Establish** — _None._\n\n#### Follow-up\n\n- `B-00000009` some day");
  assert.equal(followUp.confident, true, JSON.stringify(followUp.unreadable));
  assert.deepEqual(followUp.buckets.amend.ids, []);
  // It is not a forecast, and it is not discarded either: see
  // `noted_not_forecast` below.
  assert.deepEqual(followUp.noted_not_forecast, ["B-00000009"]);
  // A preamble bullet is the same: it names no bucket, and every spelling that
  // does name one is now caught where it stands.
  const preamble = delta("- `B-00000009` is in play\n\n**Keep** — `B-00000001`\n\n**Establish** — _None._");
  assert.equal(preamble.confident, true, JSON.stringify(preamble.unreadable));
  assert.deepEqual(preamble.noted_not_forecast, ["B-00000009"]);
  // The rule that does fire is the one for a subsection where no bucket opened
  // at all: there, a bucket in a spelling nobody has enumerated is the likely
  // reading, and with buckets present it is not.
  const nothingOpened = delta("The set moves like this:\n\n- `B-00000009` is stale as written");
  assert.equal(nothingOpened.confident, false);
  assert.deepEqual(nothingOpened.unreadable, ["a subsection with no bucket in it"]);
});


// verifies: B-eeb1f9f4, B-918607a4

// `>>` and `> > ` are the same nested blockquote and render identically, and
// the spaced spelling is the canonical CommonMark one — what a formatter
// writes. Cutting the markers in a single pass handled the run-together
// spelling and left the spaced one starting with a `>` that no rule below
// matched: Amend read empty, confidently, and `forecast_unmet` silently never
// fired for the promise on that line. How deep the nesting goes is not a
// difference the author of a stray blockquote meant.
test("a bucket label inside a nested blockquote is unsure at every depth", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;
  const shapes = [
    ["one marker", "> **Amend** — `B-00000009` is stale as written"],
    ["two run together", ">> **Amend** — `B-00000009` is stale as written"],
    ["two spaced", "> > **Amend** — `B-00000009` is stale as written"],
    ["three spaced", "> > > **Amend** — `B-00000009` is stale as written"],
    ["spaced then run together", "> >> **Amend** — `B-00000009` is stale as written"],
    ["run together then spaced", ">> > **Amend** — `B-00000009` is stale as written"],
    ["no space after the last marker", "> >**Amend** — `B-00000009` is stale as written"],
    ["a tab between the markers", ">\t> **Amend** — `B-00000009` is stale as written"],
    ["indented, then nested", "  > > **Amend** — `B-00000009` is stale as written"],
    ["a bare label", "> > Amend: `B-00000009` is stale as written"],
    ["a list item", "> > - **Amend** — `B-00000009` is stale as written"],
    ["a heading", "> > #### Amend\n>\n> - `B-00000009` is stale as written"],
    ["a nested quote inside a list item", "- > > **Amend** — `B-00000009` is stale as written"],
    // A plain line under a quote is a lazy continuation of it, so this is one
    // blockquote with a nested one opening on its second line.
    ["a lazy continuation into a nested quote",
      "> an aside about the exporter\n> > **Amend** — `B-00000009` is stale as written"],
  ];
  for (const [name, snippet] of shapes) {
    const parsed = delta(frame(snippet));
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
  }

  // The bound. A nested quote holding an ordinary aside is still an aside, and
  // cutting one marker more than before must not make a quoted sentence a
  // label: the answer comes from what is left after the markers, which is the
  // same question at every depth.
  const aside = delta("**Establish** — new facts.\n\n> > Both land in the same commit.\n\n- `B-00000008`");
  assert.equal(aside.confident, true, JSON.stringify(aside.unreadable));
  assert.deepEqual(aside.buckets.establish.ids, ["B-00000008"], JSON.stringify(aside.buckets.establish));

  // A quoted sentence that opens with a direction is refused with every other
  // one: what is left after the markers is asked the same question a line at
  // the margin is asked, which is what "the same question at every depth"
  // means. The ids beneath it still land in the bucket they were written
  // under.
  for (const body of [
    "**Establish** — new facts.\n\n> > Amend, replace, or keep a behavior in one command\n\n- `B-00000008`",
    "**Establish** — new facts.\n\n> > Keep (and amend) the docs beside the code\n\n- `B-00000008`",
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, false, `${body}\n${JSON.stringify(parsed.unreadable)}`);
    assert.ok(parsed.unreadable.every(label), `${body}\n${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.establish.ids, ["B-00000008"], JSON.stringify(parsed.buckets.establish));
  }

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a nested quoted amend bucket",
    `**Keep** — still true.\n\n> > **Amend** — \`${promised}\` is stale as written\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some(label), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// The four buckets written as a grid rather than as four paragraphs. A cell
// naming a direction is a bucket to every reader of the rendered plan and was
// nothing at all to this one: the ids beside it reached no bucket and the
// parse stayed confident.
//
// Unsure, not a fifth way to open a bucket, and the reason is the rule beside
// it: a table standing *inside* an open bucket is read today as part of that
// bucket's one prose forecast, so opening from a cell would take the rest of
// such a table away from the bucket above it the moment any cell said Amend.
// A cell's meaning comes from its row and its column, and this reader models
// neither, so which was meant is exactly the question the document leaves open.
test("a bucket label in a table cell is unsure, and opens no bucket", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;
  const shapes = [
    ["a row of its own", "| **Amend** | `B-00000009` is stale as written |"],
    ["a row under a header",
      "| Direction | Behavior |\n| --- | --- |\n| **Amend** | `B-00000009` is stale as written |"],
    ["a bare label in the cell", "| Amend: | `B-00000009` is stale as written |"],
    ["a bare label with a dash", "| Amend — | `B-00000009` is stale as written |"],
    // Which column carries the direction is the author's choice, and it is not
    // in the document, so every cell is asked rather than the first.
    ["the second column", "| `B-00000009` | **Amend** |"],
    ["no leading pipe on the row", "| `B-00000009` is stale as written | **Amend**"],
    ["a list marker inside the cell", "| - **Amend** | `B-00000009` is stale as written |"],
    ["a quote marker inside the cell", "| > **Amend** | `B-00000009` is stale as written |"],
    ["the whole row quoted", "> | **Amend** | `B-00000009` is stale as written |"],
    ["the label run holding its own separator", "| **Amend —** | `B-00000009` is stale as written |"],
  ];
  for (const [name, snippet] of shapes) {
    const parsed = delta(frame(snippet));
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
    assert.deepEqual(parsed.buckets.replace.ids, [], `${name}: ${JSON.stringify(parsed.buckets.replace)}`);
  }

  // The bound, and it is the rule this one must not disturb: a table of ids
  // inside an open bucket is that bucket's forecast, named and counted, and no
  // cell of it says a direction. A cell that is prose about amending is prose
  // for the same reason an item that runs on into a sentence is.
  const named = { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} };
  const bucket = (body) => delta(body).buckets.establish;
  for (const [name, body] of [
    ["a table of ids", "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | lands |"],
    ["a note under it",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | lands |\n\nBoth land together."],
    ["a cell about amending that does not open with the word",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | amended later if it is slow |"],
  ]) {
    assert.equal(delta(body).confident, true, `${name}: ${JSON.stringify(delta(body).unreadable)}`);
    assert.deepEqual(bucket(body), named, name);
  }

  // And the cost of asking every cell: a cell whose own first word is a
  // direction is refused, wherever in the row it stands. Which column carries
  // the direction is the author's choice and is not in the document, so a
  // direction column two cells in is a whole bucket nobody reads — the loss
  // this scan exists to stop — while a prose cell that happens to open with
  // the word costs one `--deviation` line and one rewording, with the row's
  // ids still counted in the bucket the table stands in.
  for (const [name, body] of [
    ["a cell that is prose about amending",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | Amend later if it is slow |"],
    ["a cell naming the command",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | **Amend** now takes a flag |"],
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.ok(parsed.unreadable.every(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.establish.ids, ["B-00000008"], name);
  }

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a tabulated amend bucket",
    `**Keep** — still true.\n\n| Direction | Behavior |\n| --- | --- |\n| **Amend** | \`${promised}\` is stale |\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some(label), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// The same cell with the emphasis taken off it, which is the likelier of the
// two spellings rather than a rarer one: a column already sets its cells off,
// so an author who has drawn the grid does not punctuate inside it. The
// enumerated separator a bare label needs everywhere else is there because at
// the head of a line or in a list item the word runs on into what follows it;
// inside a cell the pipes close the word the way a colon would. Reading
// `| **Amend** |` and losing `| Amend |` confidently was the worse half of
// that pair: the promise was gone, its id filed into whichever bucket stood
// above the table, and `forecast_unmet` never fired for it.
test("a bucket's bare name alone in a table cell is unsure too", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;
  const shapes = [
    ["a row of its own", "| Amend | `B-00000009` is stale as written |"],
    ["a row under a header",
      "| Direction | Behavior |\n| --- | --- |\n| Amend | `B-00000009` is stale as written |"],
    ["the whole grid", "| Direction | Behavior |\n| --- | --- |\n| Keep | `B-00000001` |"
      + "\n| Amend | `B-00000009` |\n| Replace | _None._ |\n| Establish | _None._ |"],
    ["the second column", "| `B-00000009` | Amend |"],
    ["the third column", "| 1 | `B-00000009` | Amend |"],
    ["no leading pipe on the row", "Amend | `B-00000009` is stale as written"],
    ["no trailing pipe on the row", "| Amend | `B-00000009` is stale as written"],
    ["the whole row quoted", "> | Amend | `B-00000009` is stale as written |"],
    ["a cell with no padding", "|Amend|`B-00000009` is stale as written|"],
    ["a cell padded wide", "|   Amend   | `B-00000009` is stale as written |"],
    ["the row indented three", "   | Amend | `B-00000009` is stale as written |"],
    ["the name in backticks", "| `Amend` | `B-00000009` is stale as written |"],
    ["the name struck through", "| ~~Amend~~ | `B-00000009` is stale as written |"],
    ["the name lower case", "| amend | `B-00000009` is stale as written |"],
    ["the name upper case", "| AMEND | `B-00000009` is stale as written |"],
    // The wrappers the label rules already take off, asked of the bare cell:
    // a look-alike name folds and a link is its text, here as everywhere else.
    ["a look-alike name", "| \u{1D400}\u{1D426}\u{1D41E}\u{1D427}\u{1D41D} | `B-00000009` |"],
    ["a link-wrapped name", "| [Amend](#amend) | `B-00000009` is stale as written |"],
  ];
  for (const [name, snippet] of shapes) {
    const parsed = delta(frame(snippet));
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
    assert.deepEqual(parsed.buckets.replace.ids, [], `${name}: ${JSON.stringify(parsed.buckets.replace)}`);
  }

  // The bound is the word boundary, the same one every other container gets: a
  // cell whose first word is longer than the name, or is not a direction at
  // all, is prose in a box and the table of ids inside an open bucket still
  // reads as that bucket's one forecast. A cell that opens with the name and
  // runs on is refused with every other spelling of it — see the emphasised
  // twin of this test for why asking every cell is worth that.
  const named = { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} };
  const bucket = (body) => delta(body).buckets.establish;
  for (const [name, body] of [
    ["a cell holding a longer word",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | Amendments are out of scope |"],
    ["a delimiter row",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | lands |"],
  ]) {
    assert.equal(delta(body).confident, true, `${name}: ${JSON.stringify(delta(body).unreadable)}`);
    assert.deepEqual(bucket(body), named, name);
  }
  for (const [name, body] of [
    ["a cell that is prose about amending",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | Amend later if it is slow |"],
    ["a cell naming the command",
      "**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | Amend now takes a flag |"],
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.ok(parsed.unreadable.every(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.establish.ids, ["B-00000008"], name);
  }

  // End to end: the grid an author actually writes, one character different
  // from the emphasised one that already refuses.
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "an unemphasised amend cell",
    `**Keep** — still true.\n\n| Direction | Behavior |\n| --- | --- |\n| Amend | \`${promised}\` is stale |\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some(label), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// A markdown document may write its emphasis as raw HTML, and `<b>Amend</b>`
// renders to the very pixels `**Amend**` does. It is not the house form, so it
// is refused — everywhere, including the head of a line. The reader still
// *notices* it, which is what keeps the promise on it from being absorbed into
// the bucket above in silence.
test("a bucket label emphasised with raw HTML is noticed and refused", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;
  for (const tag of ["b", "strong", "i", "em", "B", "STRONG"]) {
    // At the head of a line, where `**Amend** — …` would have opened Amend.
    const opened = delta(frame(`<${tag}>Amend</${tag}> — \`B-00000009\` is stale as written`));
    assert.equal(opened.confident, false, `${tag}: ${JSON.stringify(opened.unreadable)}`);
    assert.ok(opened.unreadable.some(label), `${tag}: ${JSON.stringify(opened.unreadable)}`);
    assert.deepEqual(opened.buckets.amend.ids, [], `${tag}: ${JSON.stringify(opened.buckets.amend)}`);

    for (const [name, snippet] of [
      ["a list item", `- <${tag}>Amend</${tag}> — \`B-00000009\` is stale as written`],
      ["a task list item", `- [ ] <${tag}>Amend</${tag}> — \`B-00000009\` is stale as written`],
      ["a blockquote", `> <${tag}>Amend</${tag}> — \`B-00000009\` is stale as written`],
      ["a heading", `#### <${tag}>Amend</${tag}>\n\n- \`B-00000009\` is stale as written`],
      ["a table cell", `| <${tag}>Amend</${tag}> | \`B-00000009\` is stale as written |`],
      ["the whole line inside the run", `<${tag}>Amend — \`B-00000009\` is stale as written</${tag}>`],
    ]) {
      const parsed = delta(frame(snippet));
      assert.equal(parsed.confident, false, `${tag} ${name}: ${JSON.stringify(parsed)}`);
      assert.ok(parsed.unreadable.some(label), `${tag} ${name}: ${JSON.stringify(parsed.unreadable)}`);
      assert.deepEqual(parsed.buckets.amend.ids, [], `${tag} ${name}: ${JSON.stringify(parsed.buckets.amend)}`);
    }
  }

  // The bound. Only the four tags that mean emphasis are read as emphasis: a
  // line opening with any other one is still the raw HTML this reader says it
  // has no rule for, and HTML emphasis on a word that is not a bucket's name
  // is ordinary text.
  const other = delta("**Establish** — new facts.\n\n<details>\n\n- `B-00000008`");
  assert.deepEqual(other.unreadable, ["establish holds raw HTML"], JSON.stringify(other.unreadable));
  const prose = delta("**Establish** — new facts.\n\n- <b>The exporter</b> writes one row per record\n- `B-00000008`");
  assert.equal(prose.confident, true, JSON.stringify(prose.unreadable));
  assert.deepEqual(prose.buckets.establish.ids, ["B-00000008"], JSON.stringify(prose.buckets.establish));
  // A run that never closes is no label in either spelling.
  const unclosed = delta("**Keep** — `B-00000001`\n\n<b>Amend — `B-00000009` is stale as written\n\n**Establish** — _None._");
  assert.deepEqual(unclosed.buckets.amend.ids, [], JSON.stringify(unclosed.buckets.amend));

  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "an html emphasised amend bucket",
    `**Keep** — still true.\n\n- <b>Amend</b> — \`${promised}\` is stale as written\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some(label), JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// A table of contents, an anchor beside each bucket, or an editor that
// auto-links a heading reference wraps the label in a link. It renders to the
// same word with a rule under it, and every one of these was confidently lost:
// no rule matched a line opening with `[`, so the bucket read empty and
// `forecast_unmet` silently never fired for the promise on it.
test("a bucket label wrapped in a markdown link is noticed and refused", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;

  // At the head of a line, where the house form would have opened Amend.
  // Every spelling of a link: inline, inline with a title, full reference,
  // collapsed reference, the emphasis outside the brackets, HTML emphasis.
  for (const [name, snippet] of [
    ["inline", "[**Amend**](#amend) — `B-00000009` is stale as written"],
    ["inline with a title", '[**Amend**](#amend "the amend bucket") — `B-00000009` is stale as written'],
    ["a full reference", "[**Amend**][delta] — `B-00000009` is stale as written"],
    ["a collapsed reference", "[**Amend**][] — `B-00000009` is stale as written"],
    ["emphasis outside the brackets", "**[Amend](#amend)** — `B-00000009` is stale as written"],
    ["HTML emphasis inside", "[<b>Amend</b>](#amend) — `B-00000009` is stale as written"],
  ]) {
    const opened = delta(frame(snippet));
    assert.equal(opened.confident, false, `${name}: ${JSON.stringify(opened.unreadable)}`);
    assert.ok(opened.unreadable.some(label), `${name}: ${JSON.stringify(opened.unreadable)}`);
    assert.deepEqual(opened.buckets.amend.ids, [], `${name}: ${JSON.stringify(opened.buckets.amend)}`);
  }

  // Everywhere the unwrapped label is unsure, the wrapped one is unsure too:
  // the wrapper is not a fifth way to open a bucket, it is a wrapper.
  for (const [name, snippet] of [
    ["a list item", "- [**Amend**](#amend) — `B-00000009` is stale as written"],
    ["a bare label", "[Amend](#amend): `B-00000009` is stale as written"],
    ["a heading", "#### [Amend](#amend)\n\n- `B-00000009` is stale as written"],
    ["a table cell", "| [**Amend**](#amend) | `B-00000009` is stale as written |"],
    ["a blockquote", "> [**Amend**](#amend) — `B-00000009` is stale as written"],
  ]) {
    const parsed = delta(frame(snippet));
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
  }

  // The bound. A link in an ordinary sentence is an ordinary sentence: the
  // wrapper coming off can only reveal a label, never invent one, and a link
  // whose text is prose about the directions stays prose.
  const prose = delta("**Establish** — new facts.\n\n- See [the amend command](#amend) for the flag\n- `B-00000008`");
  assert.equal(prose.confident, true, JSON.stringify(prose.unreadable));
  assert.deepEqual(prose.buckets.establish.ids, ["B-00000008"], JSON.stringify(prose.buckets.establish));
  // A link whose text opens with a direction is refused with every other
  // spelling of one, because taking the wrapper off is exactly what makes the
  // answer the same as the unwrapped line's — and the unwrapped `- Keep and
  // amend the docs beside the code` is refused too.
  const clause = delta("**Establish** — new facts.\n\n- [Keep and amend the docs](#docs) beside the code\n- `B-00000008`");
  assert.equal(clause.confident, false, JSON.stringify(clause.unreadable));
  assert.ok(clause.unreadable.every(label), JSON.stringify(clause.unreadable));
  assert.deepEqual(clause.buckets.establish.ids, ["B-00000008"], JSON.stringify(clause.buckets.establish));
  // A task list's checkbox is not a link and is not eaten as one.
  const boxed = delta("**Establish** — new facts.\n\n- [ ] `B-00000008` lands with the exporter");
  assert.equal(boxed.confident, true, JSON.stringify(boxed.unreadable));
  assert.deepEqual(boxed.buckets.establish.ids, ["B-00000008"], JSON.stringify(boxed.buckets.establish));

  // And the promise a linked lead-in makes is held against the goal at close.
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a linked amend bucket",
    `**Keep** — still true.\n\n[**Amend**](#amend) — \`${promised}\` is stale as written\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some(anyHouseFormRefusal), JSON.stringify(refused.details));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// A name pasted out of a styled document, or typed on a keyboard whose colon
// is the fullwidth one. The characters differ; the word a reader sees does
// not. NFKC is the standard's own answer to "is this the same character", so
// every look-alike gets exactly the answer its ASCII twin gets rather than
// being lost in silence.
test("a bucket name in look-alike characters gets its ASCII twin's answer", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;
  const BOLD = "\u{1D400}\u{1D426}\u{1D41E}\u{1D427}\u{1D41D}";

  // The head of a line is refused: the characters are not the house form's,
  // and the fold is what lets the reader notice the name at all.
  const opened = delta(frame(`**${BOLD}** — \`B-00000009\` is stale as written`));
  assert.equal(opened.confident, false, JSON.stringify(opened.unreadable));
  assert.ok(opened.unreadable.some(label), JSON.stringify(opened.unreadable));
  assert.deepEqual(opened.buckets.amend.ids, [], JSON.stringify(opened.buckets.amend));

  // And every place the ASCII spelling is unsure, the look-alike is unsure.
  for (const [name, snippet] of [
    ["a bare label", `${BOLD}: \`B-00000009\` is stale as written`],
    ["a list item", `- **${BOLD}** — \`B-00000009\` is stale as written`],
    ["a heading", `#### ${BOLD}\n\n- \`B-00000009\` is stale as written`],
    ["a table cell", `| **${BOLD}** | \`B-00000009\` |`],
    ["a blockquote", `> **${BOLD}** — \`B-00000009\` is stale as written`],
    ["a fullwidth colon", "Amend： `B-00000009` is stale as written"],
    ["a fullwidth colon in an item", "- Amend： `B-00000009` is stale as written"],
    ["a fullwidth full stop", "Amend． `B-00000009` is stale as written"],
    ["a fullwidth name and colon", "Ａｍｅｎｄ： `B-00000009` is stale as written"],
  ]) {
    const parsed = delta(frame(snippet));
    assert.equal(parsed.confident, false, `${name}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.buckets.amend.ids, [], `${name}: ${JSON.stringify(parsed.buckets.amend)}`);
  }

  // The bound travels with the fold: the rule that keeps `Amendments` prose is
  // applied to the folded word too, and a fullwidth comma carries the name on
  // into its clause exactly as an ASCII one does.
  const word = delta(`**Establish** — new facts.\n\n- ${BOLD}ments to the exporter are out of scope\n- \`B-00000008\``);
  assert.equal(word.confident, true, JSON.stringify(word.unreadable));
  assert.deepEqual(word.buckets.establish.ids, ["B-00000008"], JSON.stringify(word.buckets.establish));
  // And the fold travels the other way too: a fullwidth comma after the name
  // leaves the name still the line's first word, so the item is refused
  // exactly as its ASCII twin `- Amend, replace, or keep a behavior` is.
  const clause = delta("**Establish** — new facts.\n\n- Amend，replace, or keep a behavior\n- `B-00000008`");
  assert.equal(clause.confident, false, JSON.stringify(clause.unreadable));
  assert.ok(clause.unreadable.every(label), JSON.stringify(clause.unreadable));
  assert.deepEqual(clause.buckets.establish.ids, ["B-00000008"], JSON.stringify(clause.buckets.establish));

  // The fold is for recognition. The id is harvested from the line as written.
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "a look-alike amend bucket",
    `**Keep** — still true.\n\n**${BOLD}** — \`${promised}\` is stale as written\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.ok(refused.details.unreadable.some(anyHouseFormRefusal), JSON.stringify(refused.details));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4

// `**Am` is a run markdown never closes and `end** — …` is a sentence, so
// neither line was a label and the promise landed in whichever bucket was open
// above it — Keep, the one direction nothing measures. The rendered document
// says `Am end`, so no reading is available from the text either: unsure.
test("a bucket's name broken across a line break is unsure, not lost", () => {
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;
  for (const [head, tail] of [["A", "mend"], ["Am", "end"], ["Amen", "d"], ["Amend", ""]]) {
    const parsed = delta(frame(`**${head}\n${tail}** — \`B-00000009\` is stale as written`));
    assert.equal(parsed.confident, false, `${head}|${tail}: ${JSON.stringify(parsed)}`);
    assert.ok(parsed.unreadable.some(label), `${head}|${tail}: ${JSON.stringify(parsed.unreadable)}`);
    // The id still falls into Keep's lines, as any unruled line's does — what
    // changed is that the parse now says so out loud instead of letting the
    // Amend promise disappear into the one direction nothing measures.
    assert.deepEqual(parsed.buckets.amend.ids, [], `${head}|${tail}: ${JSON.stringify(parsed.buckets.amend)}`);
  }
  const italic = delta(frame("_Am\nend_ — `B-00000009` is stale as written"));
  assert.ok(italic.unreadable.some(label), JSON.stringify(italic.unreadable));

  // The bound. The whole line has to be the opener and its text, and the join
  // has to read as a label under the ordinary rules, so a run opened mid-line
  // is not a candidate at all. A sentence in bold wrapped across two lines is
  // not a candidate for the join either — but its own first line still opens
  // with a direction, so the line is refused where it stands, on line 5 rather
  // than on the join.
  const sentence = delta("**Keep** — `B-00000001`\n\n**Keep the exporter\nfast** is the whole of it.\n\n**Establish** — _None._");
  assert.equal(sentence.confident, false, JSON.stringify(sentence.unreadable));
  assert.ok(sentence.unreadable.every((reason) => label(reason) && String(reason).includes("on line 5")),
    JSON.stringify(sentence.unreadable));
  const midline = delta("**Establish** — new facts.\n\n- `B-00000008`, which the **exporter\nrewrite** lands");
  assert.equal(midline.confident, true, JSON.stringify(midline.unreadable));
  assert.deepEqual(midline.buckets.establish.ids, ["B-00000008"], JSON.stringify(midline.buckets.establish));
});


// verifies: B-95c348cb, B-841accc7, B-918607a4

// The dead letter. A behavior id written inside the subsection and inside no
// bucket names no direction, so it promises nothing and is neither a refusal
// nor part of any divergence set — the rule above is right about that. What
// was wrong was what happened next: the parser computed the id and threw it
// away, so an author who wrote deferred behavior work in the one place they
// would naturally write it got silence from every command that reads a plan.
// "Put it in a bucket" is not the answer, because every bucket is a promise
// about this stream and a follow-up is by definition work this stream is not
// doing. It is carried out instead.
test("a behavior id in no bucket is carried out as noted_not_forecast", () => {
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Amend** — \`B-00000002\`\n\n${snippet}`;

  for (const [name, body, expected] of [
    ["a follow-up list", frame("#### Follow-up\n\n- `B-00000009` once the exporter lands"), ["B-00000009"]],
    ["an id on the follow-up heading itself", frame("#### Follow-up — `B-00000009`"), ["B-00000009"]],
    ["two ids in one list", frame("#### Follow-up\n\n- `B-00000009`\n- `B-0000000a`"), ["B-00000009", "B-0000000a"]],
    ["a preamble bullet", "The exporter slice.\n\n- `B-00000009` is deferred\n\n**Amend** — `B-00000002`", ["B-00000009"]],
    // Everything a sample or a comment holds is already gone before these
    // lines are collected — the rule that holds everywhere else here.
    ["a fenced sample", frame("#### Follow-up\n\n```\n- `B-00000009`\n```"), []],
    ["an HTML comment", frame("#### Follow-up\n\n<!-- - `B-00000009` -->"), []],
    // An id a bucket did forecast was claimed, so repeating it here would say
    // the opposite of what the field means.
    ["an id a bucket forecast", "**Amend** — `B-00000009`\n\n#### Follow-up\n\n- `B-00000009` again", []],
    ["nothing outside a bucket", frame("- `B-00000002` and nothing else"), []],
  ]) {
    const parsed = delta(body);
    assert.equal(parsed.confident, true, `${name}: ${JSON.stringify(parsed.unreadable)}`);
    assert.deepEqual(parsed.noted_not_forecast, expected, `${name}: ${JSON.stringify(parsed.noted_not_forecast)}`);
  }

  // It changes no verdict. The same subsection with and without the follow-up
  // list forecasts identically, and the close is refused for the promise it
  // made rather than for the note it left.
  const root = workspace();
  const promised = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const deferred = capture(root, "The importer reads one row per record.", "lib/importer.mjs");
  const plan = planWith(root, "a deferred follow-up", [
    "**Amend** — stale as written.",
    "",
    `- \`${promised}\` — reworded once the exporter lands`,
    "",
    "**Establish** — _None._",
    "",
    "#### Follow-up",
    "",
    `- \`${deferred}\` once the importer slice is scheduled`,
    "",
  ].join("\n"));

  // The listing is where a person looks for what a plan still has outstanding,
  // so the row carries it — and an ordinary plan's row is unchanged.
  const listed = gdd(root, ["plans"]).plans.find((row) => row.plan === plan);
  assert.deepEqual(listed.noted_not_forecast, [deferred], JSON.stringify(listed));
  assert.deepEqual(gdd(root, ["plans", "--plan", plan]).noted_not_forecast, [deferred]);

  const goalId = toGoal(root, plan);
  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  // The refusal is the unmet promise. The note rides beside it and asks for
  // nothing.
  assert.deepEqual(refused.details.forecast_unmet, [promised], JSON.stringify(refused.details));
  assert.deepEqual(refused.details.noted_not_forecast, [deferred], JSON.stringify(refused.details));
  assert.ok(!refused.message.includes(deferred), refused.message);

  const closed = close(root, goalId, ["--deviation", WHY]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.plan_divergence.noted_not_forecast, [deferred],
    JSON.stringify(closed.event.payload.plan_divergence));
});


// verifies: B-95c348cb

// A note is not a reason to refuse. A plan whose only oddity is a follow-up
// list closes exactly as it did before the field existed.
test("noted_not_forecast alone is not a divergence", () => {
  const root = workspace();
  const deferred = capture(root, "The importer reads one row per record.", "lib/importer.mjs");
  const plan = planWith(root, "only a follow-up", [
    "**Establish** — _None._ Nothing in the set becomes wholly false.",
    "",
    "#### Follow-up",
    "",
    `- \`${deferred}\` once the importer slice is scheduled`,
    "",
  ].join("\n"));
  const goalId = toGoal(root, plan);
  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.event.payload.plan_divergence, undefined,
    "a note is not a difference to state");

  // Which is what makes `gdd plans` the surface that actually answers. Both
  // close-time call sites are gated on a divergence, so a goal that did
  // exactly what its plan forecast carries the note nowhere — and the plan's
  // own row still holds it afterwards, which is where a reader of the plan
  // looks and is the only claim the policy makes without a condition on it.
  assert.deepEqual(gdd(root, ["plans", "--plan", plan]).noted_not_forecast, [deferred]);
});


// verifies: B-eeb1f9f4

// Every rule above this one answers a **spelling** of a bucket's label, and
// every round of this goal added one more: asterisks, then HTML emphasis, then
// a link around either. The next round found the one outside the list — a code
// span, a strikethrough, and the two of them nested inside the emphasis — and
// there is no reason to expect that to stop, because markdown's inline
// vocabulary is open. `<mark>`, `==highlight==`, a quotation mark and whatever
// a renderer adds next year are all one line away from a promise silently
// filed into whichever bucket stood above.
//
// So the rule under test is not a list. Take the line's first word with every
// leading markup character off it, whatever those characters are; if that word
// is one of the four directions and the line names a behavior, the line is a
// label or it is ambiguous, and it is never prose. The dressings below are
// built from the character classes rather than from anything the parser
// enumerates, which is why the assertion is over their cross product and not
// over a list of shapes anybody has already fixed.
test("a bucket's name at the head of a line is never prose, under any dressing", () => {
  const ID = "B-00000009";
  const label = anyHouseFormRefusal;
  const delta = (body) => parseBehaviorDelta(`### ${BEHAVIOR_DELTA_HEADING}\n\n${body}\n`);
  const frame = (snippet) => `**Keep** — \`B-00000001\`\n\n${snippet}\n\n**Establish** — _None._`;
  const bold = "\u{1D400}\u{1D426}\u{1D41E}\u{1D427}\u{1D41D}";

  // Wrappers by construct, not by which of them any rule knows about.
  const dressings = [
    (s) => s,
    (s) => `*${s}*`,
    (s) => `**${s}**`,
    (s) => `***${s}***`,
    (s) => `_${s}_`,
    (s) => `__${s}__`,
    (s) => "`" + s + "`",
    (s) => "``" + s + "``",
    (s) => "**`" + s + "`**",
    (s) => "*`" + s + "`*",
    (s) => `~~${s}~~`,
    (s) => `~${s}~`,
    (s) => `**~~${s}~~**`,
    (s) => "~~`" + s + "`~~",
    (s) => `[${s}](#x)`,
    (s) => `[${s}][x]`,
    (s) => "[**`" + s + "`**](#x)",
    (s) => `<b>${s}</b>`,
    (s) => `<u>${s}</u>`,
    (s) => `<mark>${s}</mark>`,
    (s) => `<span class="d">${s}</span>`,
    // A tag whose attribute holds the very bracket that closes a tag. A rule
    // that scans to the first `>` reads this one as ending inside the quotes
    // and hands the line a first word of `b`.
    (s) => `<span title="a > b">${s}</span>`,
    (s) => `<span title='a > b'>${s}</span>`,
    (s) => `<span data-x="a>b" title='c>d'>${s}</span>`,
    (s) => `**<u>${s}</u>**`,
    (s) => `==${s}==`,
    (s) => `"${s}"`,
    (s) => `«${s}»`,
    (s) => `${s}[^1]`,
    (s) => `<sup>*</sup>${s}`,
    (s) => "**[~~`" + s + "`~~](#x)**",
    // Character references: markup that spells a character, in front of the
    // name and standing in for a letter of it. Neither is a letter or a digit
    // to a rule that reads characters, and both render as the word.
    (s) => `&nbsp;**${s}**`,
    (s) => `&emsp;${s}`,
    (s) => `&ldquo;${s}&rdquo;`,
    (s) => `&#65;${s.slice(1)}`,
    (s) => `&#x41;${s.slice(1)}`,
    (s) => `**&#65;${s.slice(1)}**`,
    () => bold,
    () => "`" + bold + "`",
  ];
  // Including the empty one: no separator at the line head is the shape that
  // survived every previous round, because each rule that reads a bare name
  // demands punctuation the emphasised spelling does not.
  const separators = ["", " ", ": ", " — ", " - ", ". ", ", ", " | ", " -> "];
  const containers = [
    (run, tail) => `${run}${tail}`,
    (run, tail) => `- ${run}${tail}`,
    (run, tail) => `1. ${run}${tail}`,
    (run, tail) => `- [ ] ${run}${tail}`,
    (run, tail) => `> ${run}${tail}`,
    (run, tail) => `#### ${run}${tail}`,
    (run, tail) => `| ${run} |${tail} |`,
  ];
  // The two containers whose answer is read off the line itself. At the head
  // of a line the name is the whole evidence; a **heading**'s title is read
  // whole, and neither consults where the ids stand.
  const atLineHead = containers[0];
  const asAHeading = containers[5];

  // Where the ids stand relative to the label. `beneath` is the half a whole
  // round missed: the label alone on its line with its forecasts listed under
  // it, which is this repository's own plan's house form and is one line break
  // away from the same dressing on the same line.
  const layouts = [
    (wrap, run, tail) => wrap(run, tail),
    (wrap, run, tail) => `${wrap(run, "")}\n${tail.trimStart()}`,
    (wrap, run, tail) => `${wrap(run, "")}\n\n${tail.trimStart()}`,
    (wrap, run, tail) => `${wrap(run, "")}\n- ${tail.trimStart()}`,
  ];

  // The aside behind the name — a qualifier of a label and still only a label.
  // In the house form it costs nothing: `readLeadIn` accepts any tail that
  // opens on a separator, meaning any character that is neither a letter nor a
  // digit, so `**Amend** (this slice) — …` opens the bucket exactly as a bare
  // `**Amend** — …` does. In every other spelling the aside is beside the
  // point: the line is refused for the dressing around the name, by name and
  // by line, and what trails the name never comes up.
  //
  // An **aside** is asserted everywhere, in every container and at every
  // distance, because it is answered by a rule about the name — the dressing
  // closing back out around it and nothing of the author's own past it — and
  // that rule does not consult where the ids stand at all. A label written as
  // an item of the list its ids are on, and a quoted label over an unquoted
  // list, are inside it for the same reason: their entries never reached those
  // ids and never had to.
  const asides = [" (this slice)", " [this slice]", " (retired)"];
  // Words of the author's own past the name are not an aside, and the document
  // does not say whether `Amend and why` is a qualified label or a fragment.
  // Where the ids are the label's own entry it is still read; beyond that it
  // stays prose, and it stays prose under the **plain** spelling too — `-
  // **Amend** and why` over a list of ids is lost identically. That is the
  // property this whole test is about: the answer does not turn on which
  // wrapper was written.
  const wordy = [" and why", " bucket"];
  const qualifiers = ["", ...asides, ...wordy];

  // The layouts a wordy qualifier is asserted over, and the one it is not. A
  // label above a **list** hangs that list off itself — that is what a bucket
  // with its forecasts beneath it looks like, and `readBucket` sends it to
  // `readListBucket`, whose entries are those list items. A label above a
  // blank line and then a bare *paragraph* has no list item under it at all,
  // so `readBucket` sends it to `readProseBucket`, which reads two blocks at
  // one level as two things and not one.
  const listed = [0, 1, 3];

  const verdict = (snippet) => {
    const read = delta(frame(snippet));
    // Either the label was read and the promise landed where it says, or the
    // parse says it could not be read. What must never happen is the third
    // thing: confident, and the id filed into Keep or into nothing.
    const placed = read.buckets.amend.ids.includes(ID);
    assert.ok(placed || !read.confident,
      `confidently lost: ${JSON.stringify({ snippet, keep: read.buckets.keep.ids, amend: read.buckets.amend.ids })}`);
    // And when it was not read, the reason names the label rather than some
    // other oddity of the line, so the deviation says what to fix.
    if (!placed) assert.ok(read.unreadable.some(label), `${snippet}: ${JSON.stringify(read.unreadable)}`);
  };

  // What is asserted about a **wordy** qualifier instead, and everywhere. Since
  // the document does not say whether `Amend and why` is a qualified label or a
  // fragment of a sentence, no reading of it can be demanded — but the reading
  // must not turn on which wrapper was written, which is this test's whole
  // claim, and that can be demanded of every spelling at once: wherever it
  // stands, the promised id lands in the bucket `**Amend**` lands it in.
  //
  // Until `readLeadIn` was asked what follows the closing marker, `**Amend**
  // and why` was the one spelling that opened a bucket from a fragment —
  // `` **`Amend`** and why ``, `~~Amend~~ and why`, `<u>Amend</u> and why` and
  // the bare `Amend and why` all filed the promise into Keep instead, so the
  // answer turned on one asterisk. Reverting that test fails here, on the
  // first dressing that is not the plain emphasised one.
  const agrees = (snippet, reference) => {
    const read = delta(frame(snippet));
    const plainly = delta(frame(reference));
    for (const bucket of ["keep", "replace", "amend", "establish"]) {
      assert.deepEqual(read.buckets[bucket].ids, plainly.buckets[bucket].ids,
        `${JSON.stringify(snippet)} files ${bucket} differently from ${JSON.stringify(reference)}`);
    }
  };

  for (const dress of dressings) {
    for (const qualifier of qualifiers) {
      for (const separator of separators) {
        for (const wrap of containers) {
          for (const [index, lay] of layouts.entries()) {
            // A label qualified by an aside is asserted everywhere. One
            // qualified by words of the author's own is asserted wherever the
            // ids share its line, at the head of a line when they are listed
            // beneath it, and in a **heading** at every distance — a heading's
            // title is read whole, so where the ids stand never entered into
            // it and `#### <u>Amend</u> and why` must answer what `#### Amend
            // and why` and `#### **Amend** and why` answer. Past that the
            // document stops saying which of a label and a fragment was
            // written, and it stops saying it for the plain spelling in the
            // same breath — which is the point at which `agrees` is what there
            // is to assert, and it is asserted in every one of these cells,
            // including the ones the `continue` below skips.
            const tail = `${separator}\`${ID}\` is stale as written`;
            const snippet = lay(wrap, `${dress("Amend")}${qualifier}`, tail);
            if (wordy.includes(qualifier)) {
              agrees(snippet, lay(wrap, `**Amend**${qualifier}`, tail));
            }
            if (qualifier && !asides.includes(qualifier) && index > 0
              && wrap !== asAHeading
              && (wrap !== atLineHead || !listed.includes(index))) continue;
            verdict(snippet);
          }
        }
      }
    }
  }

  // The same claim on the other side of the name: a **marker** hung off it.
  // A footnote number, a reference letter, a dagger — the thing a document
  // puts after a word to point somewhere else. It has as many spellings as the
  // dressing does, and the rule underneath them is the same one: what a reader
  // of the rendered plan sees decides the answer, and how it was spelled does
  // not.
  //
  // The two groups below are grouped by what the rendered document **shows**,
  // because that is the boundary the claim is about. Inside a group the
  // spellings must agree — that is the assertion. Between them they may
  // differ, and they do: a raised marker is set apart from the name, and a
  // digit on the line is welded to it and makes a different word, the way
  // `Amendments` does.
  const markers = [
    // Raised out of the line: `Amend¹`, however it is written.
    [
      (s) => `${s}[^1]`,
      (s) => `${s}<sup>1</sup>`,
      (s) => `${s}<SUP>1</SUP>`,
      (s) => `${s}<sup class="fn">1</sup>`,
      (s) => `${s}<sub>1</sub>`,
      (s) => `${s}¹`,
      (s) => `${s}₁`,
      (s) => `${s}ᵃ`,
      (s) => `${s}&#185;`,
    ],
    // On the line, welded to the name: `Amend1`, however it is written.
    [
      (s) => `${s}1`,
      (s) => `${s}&#49;`,
      (s) => `${s}&#x31;`,
      (s) => `${s}[1](#f1)`,
      (s) => `${s}<a href="#f1">1</a>`,
    ],
  ];
  // Three dressings rather than every one: the marker axis is crossed with the
  // whole container and layout product already, and what it is asking about is
  // the marker, with the dressing there only to put the name inside a run as
  // well as outside one.
  const marked = [(s) => s, (s) => `**${s}**`, (s) => "`" + s + "`"];
  for (const group of markers) {
    const [reference, ...rest] = group;
    for (const mark of rest) {
      for (const dress of marked) {
        for (const qualifier of qualifiers) {
          for (const separator of ["", " — "]) {
            for (const wrap of containers) {
              for (const lay of layouts) {
                const tail = `${separator}\`${ID}\` is stale as written`;
                agrees(
                  lay(wrap, `${dress(mark("Amend"))}${qualifier}`, tail),
                  lay(wrap, `${dress(reference("Amend"))}${qualifier}`, tail),
                );
              }
            }
          }
        }
      }
    }
  }

  // And what that agreement is worth: a marker never turns a label into prose.
  // `Amend<sup>1</sup> (this slice)` and `Amend1 (this slice)` over a list of
  // ids are the label they look like or the document does not say — never
  // Keep's own sentence with the promise quietly inside it. Both groups, so
  // the marker cut is asserted and not only the agreement it produces: the
  // welded spellings agree with each other whether they are read as a marker
  // or as a word, and it is this that says which.
  for (const group of markers) {
    for (const mark of group) {
      for (const qualifier of ["", ...asides]) {
        for (const separator of ["", " — "]) {
          for (const wrap of containers) {
            for (const [index, lay] of layouts.entries()) {
              if (qualifier && index > 0 && wrap !== asAHeading
                && (wrap !== atLineHead || !listed.includes(index))) continue;
              verdict(lay(wrap, `${mark("Amend")}${qualifier}`,
                `${separator}\`${ID}\` is stale as written`));
            }
          }
        }
      }
    }
  }

  // Inside a **blockquote** the wordy qualifier is asserted too, and the
  // reason is a property of the container rather than of the qualifier: no
  // spelling of a bucket opens one inside a quote, so `> **Amend** and why`
  // has only the two answers `> <u>Amend</u> and why` has, and it already
  // gives the first of them. Where the answers can agree they must, whatever
  // the wrapper — which is this whole test's claim, asked where it is
  // reachable.
  //
  // The dressings below are the ones that **close back out around the name**,
  // built from the same construct classes as the list above: an emphasis run,
  // a tag, a character reference, a visible mark. A name with nothing around
  // it is not one of them and is not asserted here, but not because it is
  // invisible to the reader: `headBucket` takes a line's first word with every
  // leading markup character off the front, so `> Keep reading the section
  // above` is noticed as a bucket label and refused like any other spelling
  // that is not the house form. It is left out of this list because this list
  // is about wrappers, and a bare name has none to vary.
  const enclosings = [
    (s) => `*${s}*`,
    (s) => `**${s}**`,
    (s) => `***${s}***`,
    (s) => `_${s}_`,
    (s) => `__${s}__`,
    (s) => "`" + s + "`",
    (s) => "``" + s + "``",
    (s) => "**`" + s + "`**",
    (s) => "*`" + s + "`*",
    (s) => `~~${s}~~`,
    (s) => `~${s}~`,
    (s) => `**~~${s}~~**`,
    (s) => "~~`" + s + "`~~",
    (s) => `<b>${s}</b>`,
    (s) => `<u>${s}</u>`,
    (s) => `<mark>${s}</mark>`,
    (s) => `<span class="d">${s}</span>`,
    (s) => `<span title="a > b">${s}</span>`,
    (s) => `<span title='a > b'>${s}</span>`,
    (s) => `<span data-x="a>b" title='c>d'>${s}</span>`,
    (s) => `**<u>${s}</u>**`,
    (s) => `==${s}==`,
    (s) => `"${s}"`,
    (s) => `«${s}»`,
    (s) => `&ldquo;${s}&rdquo;`,
    (s) => `&nbsp;**${s}**`,
    (s) => "**[~~`" + s + "`~~](#x)**",
  ];
  const quoted = containers[4];
  for (const dress of enclosings) {
    for (const qualifier of wordy) {
      for (const separator of separators) {
        for (const lay of layouts) {
          const tail = `${separator}\`${ID}\` is stale as written`;
          verdict(lay(quoted, `${dress("Amend")}${qualifier}`, tail));
        }
      }
    }
  }

  // The other half of the rule, and the half that keeps prose safe: the four
  // names are read as **words**, so a sentence that merely contains one, or
  // opens with a longer word that starts the same way, is not asked about at
  // all and still reads as the Keep bucket's own prose.
  for (const prose of [
    "Amendments to the exporter are out of scope",
    "Established rules stay put",
    "Keeping the exporter fast is the point",
    "Amend-the-exporter is not a word",
    "&nbsp;Amendments are out of scope",
    "The `amend` command now takes a flag",
    "Nothing here replaces anything",
  ]) {
    const read = delta(`**Keep** — \`B-00000001\`, \`B-00000002\`\n\n${prose}\n\n**Establish** — _None._`);
    assert.equal(read.confident, true, `${prose}: ${JSON.stringify(read.unreadable)}`);
    assert.deepEqual(read.buckets.keep.ids, ["B-00000001", "B-00000002"], prose);
  }

  // And the price of the closure, stated rather than discovered. A line inside
  // the subsection whose first word **is** one of the four directions is
  // refused, by name and by line, whatever it is dressed in and whatever
  // stands under it — including the sentences a bucket's prose used to be
  // allowed to open with. The rule is one sentence an author can hold: inside
  // the Behavior delta subsection, a line may not begin with a direction
  // unless it is the house form.
  //
  // The three grounds that used to keep these lines prose — the entry names a
  // behavior, the name is the only word on the line, nothing past the name is
  // the author's own words — are gone with the enumeration they guarded.
  // Each was a place the answer turned on which wrapper was written or on
  // where a list item happened to fall, and each existed only because
  // noticing a label used to **open** a bucket. Noticing refuses now, so the
  // guards protect against a cost that no longer exists.
  //
  // What the refusal costs is one `--deviation` line and one reworded
  // sentence. What it must never cost is a promise: the ids stand where they
  // were written, in the bucket they were written under, in every one of
  // these.
  for (const prose of [
    "**Amend is a fourth bucket**, not folded into Replace.",
    "Keep the exporter fast",
    "Keep (and amend) the docs beside the code",
    "`Amend` is the command that does it",
    "~~Amend~~ was the old plan",
    "[Amend](#x) is the command name",
    "**Amend** now takes a flag",
    "Keep, replace, amend: the three directions we use",
    "- Amend, replace, or keep a behavior",
    "> > Amend, replace, or keep a behavior in one command",
    "> Keep (and amend) the docs beside the code",
  ]) {
    const read = delta(`**Keep** — \`B-00000001\`, \`B-00000002\`\n\n${prose}\n\n**Establish** — _None._`);
    assert.equal(read.confident, false, `${prose}: ${JSON.stringify(read.unreadable)}`);
    assert.ok(read.unreadable.some(label), `${prose}: ${JSON.stringify(read.unreadable)}`);
    assert.deepEqual(read.buckets.keep.ids, ["B-00000001", "B-00000002"], prose);
  }

  // A sample and a comment still hold no forecast, which is the rule that
  // holds everywhere else in this reader: a plan showing the form a bucket
  // takes has forecast nothing by showing it. Asserted with a sentence the
  // closure leaves alone, so what is being read is the sample and not the
  // line above it.
  for (const hide of [
    (head) => `${head}\n\`\`\`markdown\n- \`B-00000008\` is stale\n\`\`\``,
    (head) => `${head}\n\n\`\`\`markdown\n- \`B-00000008\` is stale\n\`\`\``,
    (head) => `${head}\n<!-- \`B-00000008\` later -->`,
    (head) => `${head}\n\n<!-- \`B-00000008\` later -->`,
    (head) => `${head}\n\n    - \`B-00000008\` is stale`,
  ]) {
    const snippet = hide("The exporter stays fast");
    const read = delta(`**Establish** — the new facts.\n\n${snippet}\n`);
    assert.equal(read.confident, true, `${snippet}: ${JSON.stringify(read.unreadable)}`);
    assert.deepEqual(read.buckets.establish.ids, [], snippet);
  }

  // And the bound the whole subsection is built around: a table of ids inside
  // an open bucket is still that bucket's one forecast. Its rows carry ids and
  // no cell of them opens with a direction, so nothing here moves.
  const tabulated = delta("**Establish** — the new facts.\n\n| Behavior | Note |\n| --- | --- |\n| `B-00000008` | lands |");
  assert.equal(tabulated.confident, true, JSON.stringify(tabulated.unreadable));
  assert.deepEqual(tabulated.buckets.establish, { ids: ["B-00000008"], entries: 1, unnamed: 0, owners: {} });

  // And the shape the whole rule is measured against: the undressed label
  // alone on its line, with the forecasts listed beneath it, still opens its
  // bucket confidently and still holds the goal to what it promised.
  const housed = delta("**Keep** — `B-00000001`\n\n**Amend**\n\n- `B-00000009` is stale as written\n\n**Establish** — _None._");
  assert.equal(housed.confident, true, JSON.stringify(housed.unreadable));
  assert.deepEqual(housed.buckets.amend.ids, [ID]);
});


// verifies: B-eeb1f9f4, B-918607a4

// The same class through the real close, on the shape that closed clean with
// nothing on the event one dressing away from the control that refused: a code
// span inside the emphasis, at the head of a plain line, with no separator.
test("a dressed bucket name at a line head refuses the close until --deviation states it", () => {
  const root = workspace();
  const kept = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const promised = capture(root, "The exporter orders rows by id.", "lib/exporter.mjs");
  const plan = planWith(root, "a code-spanned amend label",
    `**Keep** — \`${kept}\`\n\n**\`Amend\`** \`${promised}\` is stale\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some((reason) => reason.includes(houseFormRefusal("Amend", 25))),
    JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-eeb1f9f4, B-918607a4

// And the half a line break away from it: the dressed label standing alone on
// its own line with its forecasts listed beneath, which is the house form this
// repository's own plan writes and which closed clean with nothing on the
// event while the same dressing on the same line as the id refused.
test("a dressed bucket label alone on its line refuses the close until --deviation states it", () => {
  const root = workspace();
  const kept = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const promised = capture(root, "The exporter orders rows by id.", "lib/exporter.mjs");
  const plan = planWith(root, "a code-spanned amend label on its own line",
    `**Keep** — \`${kept}\`\n\n**\`Amend\`**\n\n- \`${promised}\` is stale\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.ok(refused.details.unreadable.some((reason) => reason.includes(houseFormRefusal("Amend", 25))),
    JSON.stringify(refused.details.unreadable));
  assert.equal(close(root, goalId, ["--deviation", WHY]).ok, true);
});


// verifies: B-8f1e1c37, B-918607a4

// The control it must not swallow: the same plan with the label undressed
// still opens the Amend bucket, so the promise is held to the goal rather than
// turned into a deviation line.
test("an undressed bucket label alone on its line still opens its bucket", () => {
  const root = workspace();
  const kept = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const promised = capture(root, "The exporter orders rows by id.", "lib/exporter.mjs");
  const plan = planWith(root, "an amend label on its own line",
    `**Keep** — \`${kept}\`\n\n**Amend**\n\n- \`${promised}\` is stale\n\n**Establish** — _None._\n`);
  const goalId = toGoal(root, plan);

  const refused = close(root, goalId);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated");
  assert.deepEqual(refused.details.forecast_unmet, [promised], JSON.stringify(refused.details));
});


// verifies: B-de320a62, B-39e04aee
test("goal close does not refuse on a line the heading scan cannot place in a later Notes section", () => {
  for (const notes of ["- a note\n # an aside\n", "> an aside\n---\n"]) {
    const root = workspace();
    const kept = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
    const plan = planWith(root, "later notes", `**Keep**\n\n- \`${kept}\`\n\n**Establish** — _None._\n\n## Notes\n\n${notes}`);
    const goalId = toGoal(root, plan, ["--preserves", kept]);
    const closed = close(root, goalId);
    assert.equal(closed.ok, true, `${JSON.stringify(notes)}: ${JSON.stringify(closed)}`);
    assert.equal(closed.event.payload.plan_divergence, undefined);
  }
  // Inside Specifications the same line never reaches goal close: plan
  // to-goal already refuses it by name (work_unreadable), as before.
  const root = workspace();
  const kept = capture(root, "The exporter writes one row per record.", "lib/exporter.mjs");
  const plan = planWith(root, "inside specifications", `**Keep**\n\n- \`${kept}\`\n\n**Establish** — _None._\n\n- a note\n # an aside\n`);
  const refused = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", plan, "--outcome", "The export is one row per record and observably so", "--success", "the exporter writes one row per record"]);
  assert.equal(refused.code, "work_unreadable", JSON.stringify(refused));
});
