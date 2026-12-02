// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlan, withMeta } from "../lib/plans.mjs";
import { fileURLToPath } from "node:url";
import { FIXTURE_NONE, controller, gdd, workspace, defectBehavior, plainBehavior, retire, goalFromDisk, draft, defectPlan } from "./defect-plan-fixture.mjs";


// verifies: B-278b034b
test("plan new --defect writes a Resolves callout and defect-shaped headings", (t) => {
  const root = workspace(t);
  const b1 = defectBehavior(root, "The parser trims a trailing flag value.");
  const created = gdd(root, ["plan", "new", "--name", "flag-fix", "--defect", b1, "--diagnosis", "The trimmer runs twice."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const text = readFileSync(join(root, created.plan), "utf8");
  assert.ok(text.includes(`> Resolves: ${b1}`), text);
  assert.ok(!text.includes("> Idea:"), text);
  assert.match(text, /^## Diagnosis$/m);
  assert.match(text, /^## Fix$/m);
  assert.match(text, /^## Verification$/m);
  assert.ok(!/^## Concept$/m.test(text), text);
  assert.ok(!/^## Workflows$/m.test(text), text);
  assert.ok(!/^## Specifications$/m.test(text), text);
  assert.match(text, /## Diagnosis\n\nThe trimmer runs twice\./);
  assert.match(created.next, /Fix/);
});


// verifies: B-278b034b
test("plan new --defect refuses an unknown, retired, defect-free, or duplicated behavior", (t) => {
  const root = workspace(t);
  const unknown = gdd(root, ["plan", "new", "--name", "bad", "--defect", "B-doesnotexist"]);
  assert.equal(unknown.code, "no_such_behavior", JSON.stringify(unknown));

  const retiredId = defectBehavior(root, "A retired defect claim.");
  retire(root, retiredId);
  const retired = gdd(root, ["plan", "new", "--name", "bad", "--defect", retiredId]);
  assert.equal(retired.code, "behavior_not_active", JSON.stringify(retired));

  const cleanId = plainBehavior(root, "A behavior nobody has falsified.");
  const clean = gdd(root, ["plan", "new", "--name", "bad", "--defect", cleanId]);
  assert.equal(clean.code, "no_defect", JSON.stringify(clean));

  const dupId = defectBehavior(root, "A defect named twice by mistake.");
  const dup = gdd(root, ["plan", "new", "--name", "bad", "--defect", dupId, "--defect", dupId]);
  assert.equal(dup.code, "invalid_value", JSON.stringify(dup));
});


// verifies: B-278b034b
test("plan new --defect is mutually exclusive with the idea-rooted form", (t) => {
  const root = workspace(t);
  const id = defectBehavior(root, "A defect that should not mix roots.");
  const idea = gdd(root, ["idea", "capture", "--title", "unrelated idea", "--need", "something else entirely"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));

  const withIdea = gdd(root, ["plan", "new", "--name", "mixed", "--defect", id, "--idea", idea.idea_id]);
  assert.equal(withIdea.code, "both_roots_given", JSON.stringify(withIdea));

  const withConcept = gdd(root, ["plan", "new", "--name", "mixed", "--defect", id, "--concept", "a concept too"]);
  assert.equal(withConcept.code, "both_roots_given", JSON.stringify(withConcept));
});


// verifies: B-cb5aaf7e
test("parsePlan selects the heading set from the root callout it has already harvested, not from which headings happen to be present", () => {
  const defectDoc = [
    "Plan: Fix It",
    "=".repeat(79),
    "",
    "> Status: Planning",
    "> Resolves: B-aaaaaaaa",
    "> Created: 2026-09-04",
    "",
    "## Diagnosis",
    "",
    "Root cause, in prose.",
    "",
    "## Fix",
    "",
    "_Not drafted yet — x._",
    "",
    "## Verification",
    "",
    "_Not drafted yet — y._",
    "",
  ].join("\n");
  const parsed = parsePlan(defectDoc);
  assert.deepEqual(parsed.resolves, ["B-aaaaaaaa"]);
  assert.equal(parsed.idea, null);
  assert.equal(parsed.sections.concept.drafted, true);
  assert.equal(parsed.sections.concept.body, "Root cause, in prose.");
  assert.equal(parsed.sections.workflows.drafted, false);
  assert.equal(parsed.sections.specifications.drafted, false);

  // With `> Resolves:` present, a heading spelled the idea-plan way is not a
  // section heading in this document at all — it is just a line of body
  // text, and the section it would have started reads undrafted.
  const mislabeled = defectDoc.replace("## Diagnosis", "## Concept");
  assert.equal(parsePlan(mislabeled).sections.concept.drafted, false);

  // No `> Resolves:` at all still means the idea-plan heading set, same as
  // before this change existed.
  const ideaDoc = defectDoc.replace(/^> Resolves: .*\n/m, "").replace("## Diagnosis", "## Concept")
    .replace("## Fix", "## Workflows").replace("## Verification", "## Specifications");
  const parsedIdea = parsePlan(ideaDoc);
  assert.deepEqual(parsedIdea.resolves, []);
  assert.equal(parsedIdea.sections.concept.drafted, true);
});


// verifies: B-6c2e91c1
test("parsePlan's header ends at a setext level-2 section heading, so a callout under it is body text, not header metadata", () => {
  // A plan whose first section heading is a paragraph underlined with dashes:
  // the same level-2 heading documentHeadings reads for the section bodies.
  const doc = [
    "Plan: Setext Sections",
    "=".repeat(79),
    "",
    "> Status: Planning",
    "> Resolves: B-aaaaaaaa",
    "",
    "Diagnosis",
    "---------",
    "",
    "> Status: Closed",
    "> Goals: GOAL-2026-01-an-old-example",
    "> Resolves: B-bbbbbbbb",
    "",
    "Root cause, in prose.",
    "",
    "## Fix",
    "",
    "Each defect gets its own slice.",
    "",
    "## Verification",
    "",
    "Each fix is proven by a regression test.",
    "",
  ].join("\n");
  const parsed = parsePlan(doc);
  assert.equal(parsed.status, "Planning", "a > Status: under the setext heading is not the header's");
  assert.deepEqual(parsed.goals, []);
  assert.deepEqual(parsed.resolves, ["B-aaaaaaaa"]);
  assert.equal(parsed.calloutProblems, undefined, "the quoted lines under the heading are not duplicate header callouts");
  assert.equal(parsed.sections.concept.present, true);
  assert.match(parsed.sections.concept.body, /^> Status: Closed\n> Goals: GOAL-2026-01-an-old-example\n> Resolves: B-bbbbbbbb\n\nRoot cause, in prose\.$/);
  // The writers read the same header: the visible header line is replaced
  // and the body's quoted example is left exactly as written.
  const moved = withMeta(doc, "Status", "Specifying");
  assert.ok(moved.includes("> Status: Specifying\n> Resolves: B-aaaaaaaa\n"), moved);
  assert.ok(moved.includes("---------\n\n> Status: Closed\n"), moved);

  // A root callout standing only under a setext heading roots nothing: the
  // plan has no header Resolves, so it keeps the idea heading set.
  const unrooted = [
    "Plan: Setext Concept",
    "=".repeat(79),
    "",
    "> Status: Planning",
    "",
    "Concept",
    "-------",
    "",
    "> Resolves: B-cccccccc",
    "",
    "The concept, in prose.",
    "",
  ].join("\n");
  const idea = parsePlan(unrooted);
  assert.deepEqual(idea.resolves, []);
  assert.equal(idea.sections.concept.present, true);
  assert.match(idea.sections.concept.body, /The concept, in prose\./);
});


function assertIndentedHeadingHeader(lookalike) {
  const doc = [
    "Plan: Indented Sample",
    "=".repeat(79),
    "",
    "> Status: Planning",
    "",
    lookalike,
    "",
    "> Resolves: B-aaaaaaaa",
    "> Created: 2026-09-04",
    "",
    "## Diagnosis",
    "",
    "Root cause, in prose.",
    "",
    "## Fix",
    "",
    "Each defect gets its own slice.",
    "",
    "## Verification",
    "",
    "Each fix is proven by a regression test.",
    "",
  ].join("\n");
  const parsed = parsePlan(doc);
  assert.deepEqual(parsed.resolves, ["B-aaaaaaaa"], "the Resolves callout below the indented sample is header metadata");
  assert.equal(parsed.created, "2026-09-04");
  // The defect heading set follows from that harvested root.
  assert.equal(parsed.sections.concept.present, true);
  assert.equal(parsed.sections.concept.body, "Root cause, in prose.");
  assert.equal(parsed.sections.workflows.body, "Each defect gets its own slice.");
  assert.equal(parsed.sections.specifications.body, "Each fix is proven by a regression test.");
  // The writers see the same header: a new callout lands after Created,
  // below the sample, not above it.
  const approved = withMeta(doc, "Approved-By", "Rodney Willis");
  assert.ok(approved.includes("> Created: 2026-09-04\n> Approved-By: Rodney Willis\n"), approved);
}


// verifies: B-6c2e91c1
test("an indented code line indented by four spaces that looks like a level-2 heading does not end parsePlan's header, so a > Resolves: below it is still harvested", () => {
  assertIndentedHeadingHeader("    ## Fix");
});


// verifies: B-6c2e91c1
test("an indented code line indented by a tab that looks like a level-2 heading does not end parsePlan's header, so a > Resolves: below it is still harvested", () => {
  assertIndentedHeadingHeader("\t## Fix");
});


// verifies: B-cb5aaf7e
test("plan specify drafts a defect plan under Fix and Verification, and its refusal and next message name those headings", (t) => {
  const root = workspace(t);
  const id = defectBehavior(root, "Diagnosis needed before a fix.");
  const created = gdd(root, ["plan", "new", "--name", "needs-fix", "--defect", id]);
  const path = join(root, created.plan);

  const tooSoon = gdd(root, [
    "plan", "specify", "--plan", created.plan,
  ]);
  assert.equal(tooSoon.code, "workflows_not_drafted", JSON.stringify(tooSoon));
  assert.match(tooSoon.message, /Fix section yet/);
  assert.match(tooSoon.message, /Verification/);

  draft(path, "Fix", "State what will change and the slicing.");
  const specified = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  assert.match(specified.next, /Verification/);
});


// verifies: B-2ba3bf78
test("a document carrying both an Idea and a Resolves root is refused by plan specify, plan emit, plan to-goal, and goal start --from-plan directly, but plan drop can still retire it", (t) => {
  const root = workspace(t);
  const id = defectBehavior(root, "A defect on a doubly-rooted plan.");
  const { plan, path } = defectPlan(root, "double-rooted", [id]);
  const idea = gdd(root, ["idea", "capture", "--title", "stray idea", "--need", "an idea that should not be here"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  // Hand-editing in a second root simulates a malformed document — the kind
  // both_roots_given exists to catch on the commands that consume a root.
  writeFileSync(path, readFileSync(path, "utf8").replace(
    /^> Resolves: .*$/m,
    (line) => `${line}\n> Idea: ${idea.idea_id}`,
  ));

  const specified = gdd(root, ["plan", "specify", "--plan", plan]);
  assert.equal(specified.code, "both_roots_given", JSON.stringify(specified));

  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "x", "--success", "y"]);
  assert.equal(emitted.code, "both_roots_given", JSON.stringify(emitted));

  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", plan, "--outcome", "x", "--success", "y"]);
  assert.equal(converted.code, "both_roots_given", JSON.stringify(converted));

  // The fourth door: typing --from-plan straight at `goal start`, bypassing
  // both `emitGoalFromPlan` and `plan specify`. A both-roots document that is
  // fully drafted would otherwise become a goal here with no inherited
  // `> Resolves:` at all.
  const startedDirect = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", plan,
    "--title", "Fix it", "--outcome", "The defect stops happening", "--success", "it no longer reproduces",
  ]);
  assert.equal(startedDirect.code, "both_roots_given", JSON.stringify(startedDirect));

  const dropped = gdd(root, ["plan", "drop", "--plan", plan, "--reason", "malformed"]);
  assert.equal(dropped.ok, true, JSON.stringify(dropped));
  assert.equal(dropped.disposition, "Dropped");
});


// verifies: B-2ba3bf78
test("idea to-goal --from-plan closes the same back door by delegating to goal start", (t) => {
  const root = workspace(t);
  const id = defectBehavior(root, "A defect behind an idea-funneled plan root.");
  const { plan, path } = defectPlan(root, "double-rooted-idea-funnel", [id]);
  const idea = gdd(root, ["idea", "capture", "--title", "funnel idea", "--need", "an idea funneling a doubly-rooted plan"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  writeFileSync(path, readFileSync(path, "utf8").replace(
    /^> Resolves: .*$/m,
    (line) => `${line}\n> Idea: ${idea.idea_id}`,
  ));

  const startedViaIdea = gdd(root, [
    "idea", "to-goal", "--idea", idea.idea_id, ...FIXTURE_NONE, "--from-plan", plan,
    "--title", "Fix it", "--outcome", "The defect stops happening", "--success", "it no longer reproduces",
  ]);
  assert.equal(startedViaIdea.code, "both_roots_given", JSON.stringify(startedViaIdea));
});


// verifies: B-aa4bf960
test("goal start --from-plan on a well-formed defect plan inherits the whole live Resolves set, not an empty one", (t) => {
  const root = workspace(t);
  const a = defectBehavior(root, "Defect A behind a direct goal start.");
  const b = defectBehavior(root, "Defect B behind a direct goal start.");
  const { plan } = defectPlan(root, "direct-from-plan", [a, b]);

  // Closing both_roots_given at this door (a separate fix) is not enough on
  // its own: a well-formed, single-rooted, fully drafted defect plan must
  // not mint a goal owing nothing just because it went through goal start
  // directly instead of plan emit / plan to-goal.
  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", plan,
    "--title", "Fix both directly", "--outcome", "Both defects stop happening",
    "--success", "A is fixed", "--success", "B is fixed",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(started.goal.resolves.sort(), [a, b].sort());
  assert.deepEqual(goalFromDisk(root, started.goal_id).resolves.sort(), [a, b].sort());
});


// verifies: B-aa4bf960
test("goal start --from-plan drops a stale Resolves entry rather than staying silent about it", (t) => {
  const root = workspace(t);
  const resolved = defectBehavior(root, "Resolved before a direct goal start claims the plan.");
  const retiredOne = defectBehavior(root, "Retired before a direct goal start claims the plan.");
  const live = defectBehavior(root, "Still open when a direct goal start claims the plan.");
  const { plan } = defectPlan(root, "direct-from-plan-stale", [resolved, retiredOne, live]);

  gdd(root, ["behavior", "amend", "--behavior", resolved, "--resolves-defect"]);
  retire(root, retiredOne);

  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", plan,
    "--title", "Fix the live one directly", "--outcome", "The live defect stops happening",
    "--success", "it no longer reproduces",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(started.goal.resolves, [live]);
  assert.deepEqual(
    [...started.dropped_callouts].sort((x, y) => x.behavior_id.localeCompare(y.behavior_id)),
    [
      { behavior_id: resolved, callout: "resolves", reason: "resolved" },
      { behavior_id: retiredOne, callout: "resolves", reason: "retired" },
    ].sort((x, y) => x.behavior_id.localeCompare(y.behavior_id)),
  );
  assert.ok(started.changes.includes(`!resolves ${resolved} was resolved and was not inherited`), JSON.stringify(started.changes));
  assert.ok(started.changes.includes(`!resolves ${retiredOne} is retired and was not inherited`), JSON.stringify(started.changes));
});


// verifies: B-aa4bf960
test("goal start --from-plan --resolves on a defect plan adds to the inherited set rather than replacing it", (t) => {
  const root = workspace(t);
  const onPlan = defectBehavior(root, "The plan's own defect, inherited automatically.");
  const extra = defectBehavior(root, "A defect named directly, not on the plan at all.");
  const { plan } = defectPlan(root, "direct-from-plan-extra", [onPlan]);

  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-plan", plan, "--resolves", extra,
    "--title", "Fix both", "--outcome", "Both defects stop happening",
    "--success", "the plan's defect is fixed", "--success", "the extra one is fixed",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(started.goal.resolves.sort(), [onPlan, extra].sort());
});


// verifies: B-4a8889fb, B-bdc25c97
test("plan emit --resolves is not widened back to the plan's whole set by goal start's own inheritance", (t) => {
  const root = workspace(t);
  const a = defectBehavior(root, "Defect A, claimed by this slice.");
  const b = defectBehavior(root, "Defect B, left for a later slice.");
  const { plan } = defectPlan(root, "emit-not-widened", [a, b]);

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "A stops happening", "--success", "A is fixed",
    "--resolves", a,
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  // The whole point of --resolves narrowing: b must not leak in just because
  // goal start's own defect-plan inheritance also runs on the same plan.
  assert.deepEqual(emitted.created.goal.resolves, [a]);
  assert.deepEqual(goalFromDisk(root, emitted.goal_id).resolves, [a]);
  assert.equal(emitted.dropped_callouts, undefined);
});


// verifies: B-bdc25c97
test("plan emit --resolves assigns a subset of the plan's defects to one slice and defaults to all", (t) => {
  const root = workspace(t);
  const a = defectBehavior(root, "Defect A in the shared file.");
  const b = defectBehavior(root, "Defect B in the shared file.");
  const c = defectBehavior(root, "Defect C in the shared file.");
  const { plan } = defectPlan(root, "three-defects", [a, b, c]);

  const first = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--title", "Slice One",
    "--outcome", "A and B stop happening", "--success", "A is fixed", "--success", "B is fixed",
    "--resolves", a, "--resolves", b,
  ]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.created.goal.resolves, [a, b]);
  // The payload is an in-memory echo; the write is what actually matters.
  assert.deepEqual(goalFromDisk(root, first.goal_id).resolves, [a, b]);

  const second = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--title", "Slice Two",
    "--outcome", "Everything named on the plan is answered for",
    "--success", "every defect is resolved or retired",
  ]);
  assert.equal(second.ok, true, JSON.stringify(second));
  // Defaulting to the whole set, not just what the first slice left alone.
  assert.deepEqual(second.created.goal.resolves.sort(), [a, b, c].sort());
  assert.deepEqual(goalFromDisk(root, second.goal_id).resolves.sort(), [a, b, c].sort());
});


// verifies: B-bdc25c97
test("plan emit --resolves refuses a defect not on the plan's own callout", (t) => {
  const root = workspace(t);
  const a = defectBehavior(root, "The plan's only defect.");
  const stray = defectBehavior(root, "A defect this plan never named.");
  const { plan } = defectPlan(root, "one-defect", [a]);

  const refused = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "x", "--success", "y", "--resolves", stray,
  ]);
  assert.equal(refused.code, "no_such_defect", JSON.stringify(refused));
});


/**
 * A plan with no Resolves callout at all (idea-rooted, or a plain plan with
 * neither root) declares no defect set for --resolves to be a subset of.
 * Deliberate choice, not an accident of the subset-checking implementation:
 * --resolves there is not a narrowing, so it is not checked against a
 * declared set at all — it behaves exactly as it already does directly on
 * `goal start --from-plan`, which is what emitGoalFromPlan calls underneath.
 * `main` (before plan emit / plan to-goal had any --resolves-specific
 * handling) forwarded the flag verbatim to that same call; these two tests
 * are the two doors this decision keeps agreeing.
 */
// verifies: B-0d7e3c74
test("plan emit --resolves on a plan with no Resolves callout adds a promise rather than refusing, matching goal start --from-plan --resolves", (t) => {
  const root = workspace(t);
  const extra = defectBehavior(root, "A defect named directly on plan emit, unrelated to any plan callout.");
  const created = gdd(root, ["plan", "new", "--name", "plain-plan-emit", "--concept", "An ordinary plan with no defects of its own."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "A user does the thing.");
  draft(path, "Specifications", "The thing is measurable.");

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", created.plan, "--outcome", "the extra defect is fixed", "--success", "it no longer reproduces",
    "--resolves", extra,
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.deepEqual(emitted.created.goal.resolves, [extra]);
  assert.deepEqual(goalFromDisk(root, emitted.goal_id).resolves, [extra]);
});


// verifies: B-0d7e3c74
test("plan to-goal --resolves on a plan with no Resolves callout adds a promise rather than silently dropping it", (t) => {
  const root = workspace(t);
  const extra = defectBehavior(root, "A defect named directly on plan to-goal, unrelated to any plan callout.");
  const created = gdd(root, ["plan", "new", "--name", "plain-plan-to-goal", "--concept", "An ordinary plan with no defects of its own."]);
  const path = join(root, created.plan);
  draft(path, "Workflows", "A user does the thing.");
  draft(path, "Specifications", "The thing is measurable.");

  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan, "--outcome", "the extra defect is fixed", "--success", "it no longer reproduces",
    "--resolves", extra,
  ]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(converted.created.goal.resolves, [extra]);
  assert.deepEqual(goalFromDisk(root, converted.goal_id).resolves, [extra]);
});


// verifies: B-bdc25c97
test("plan emit drops a stale Resolves entry under dropped_callouts, naming why, and a name given directly still refuses", (t) => {
  const root = workspace(t);
  const resolved = defectBehavior(root, "This defect gets fixed before the slice is cut.");
  const retiredOne = defectBehavior(root, "This behavior gets retired before the slice is cut.");
  const live = defectBehavior(root, "This defect is still open when the slice is cut.");
  const { plan } = defectPlan(root, "stale-entries", [resolved, retiredOne, live]);

  gdd(root, ["behavior", "amend", "--behavior", resolved, "--resolves-defect"]);
  retire(root, retiredOne);

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "the live defect is fixed", "--success", "it no longer reproduces",
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));
  assert.deepEqual(
    [...emitted.dropped_callouts].sort((x, y) => x.behavior_id.localeCompare(y.behavior_id)),
    [
      { behavior_id: resolved, callout: "resolves", reason: "resolved" },
      { behavior_id: retiredOne, callout: "resolves", reason: "retired" },
    ].sort((x, y) => x.behavior_id.localeCompare(y.behavior_id)),
  );
  assert.deepEqual(emitted.created.goal.resolves, [live]);
  assert.deepEqual(goalFromDisk(root, emitted.goal_id).resolves, [live]);
  assert.ok(emitted.changes.includes(`!resolves ${resolved} was resolved and was not inherited`), JSON.stringify(emitted.changes));
  assert.ok(emitted.changes.includes(`!resolves ${retiredOne} is retired and was not inherited`), JSON.stringify(emitted.changes));

  // Naming a stale defect directly on --resolves is still a mistake worth
  // seeing, the same as --preserves and --retires already behave.
  const namedResolved = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "x", "--success", "y", "--resolves", resolved,
  ]);
  assert.equal(namedResolved.code, "no_defect", JSON.stringify(namedResolved));
  const namedRetired = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "x", "--success", "y", "--resolves", retiredOne,
  ]);
  assert.equal(namedRetired.code, "behavior_not_active", JSON.stringify(namedRetired));
});


// verifies: B-bdc25c97
test("plan to-goal always takes the plan's whole Resolves set, ignoring any --resolves narrowing", (t) => {
  const root = workspace(t);
  const a = defectBehavior(root, "Defect A for a 1:1 conversion.");
  const b = defectBehavior(root, "Defect B for a 1:1 conversion.");
  const { plan } = defectPlan(root, "to-goal-both", [a, b]);

  const converted = gdd(root, [
    "plan", "to-goal", ...FIXTURE_NONE, "--plan", plan,
    "--outcome", "Both defects stop happening",
    "--success", "A is fixed", "--success", "B is fixed",
    "--resolves", a,
  ]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.deepEqual(converted.created.goal.resolves.sort(), [a, b].sort());
  assert.deepEqual(goalFromDisk(root, converted.goal_id).resolves.sort(), [a, b].sort());
});


// verifies: B-4266ddc4
test("plan close reports unclaimed defects as unresolved_defects without refusing", (t) => {
  const root = workspace(t);
  const claimed = defectBehavior(root, "This defect gets picked up by a slice.");
  const abandoned = defectBehavior(root, "This defect never gets a slice.");
  const { plan, path } = defectPlan(root, "partial-batch", [claimed, abandoned]);

  const emitted = gdd(root, [
    "plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "the claimed defect is fixed", "--success", "it no longer reproduces",
    "--resolves", claimed,
  ]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unresolved_defects, [abandoned]);
  // The report is not the write: confirm the status actually landed on disk.
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});


// verifies: B-4266ddc4
test("plan close reports nothing when every defect was claimed", (t) => {
  const root = workspace(t);
  const only = defectBehavior(root, "The only defect in a fully-claimed batch.");
  const { plan, path } = defectPlan(root, "full-batch", [only]);
  const emitted = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", plan, "--outcome", "the only defect is fixed", "--success", "it no longer reproduces"]);
  assert.equal(emitted.ok, true, JSON.stringify(emitted));

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal("unresolved_defects" in closed, false, JSON.stringify(closed));
  assert.match(readFileSync(path, "utf8"), /^> Status: Closed$/m);
});


// verifies: B-4266ddc4
test("plan close counts a goal.resolves-less snapshot claimed through origin.defect_behavior_id alone", (t) => {
  const root = workspace(t);
  const claimed = defectBehavior(root, "This defect is claimed by a pre-resolves goal snapshot.");
  const abandoned = defectBehavior(root, "This defect is never claimed by anything.");
  const { plan, path } = defectPlan(root, "origin-only-claim", [claimed, abandoned]);

  // The single-defect fast path, not plan emit: this is the shape that
  // actually carries origin.defect_behavior_id. (plan emit's goals root on
  // the plan instead and carry only goal.resolves — origin.defect_behavior_id
  // is exclusively --from-defect's.)
  const started = gdd(root, [
    "goal", "start", ...FIXTURE_NONE, "--from-defect", claimed,
    "--title", "Fix the claimed defect directly",
    "--outcome", "The claimed defect stops happening",
    "--success", "it no longer reproduces",
  ]);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(goalFromDisk(root, started.goal_id).origin.defect_behavior_id, claimed);

  // `goal.resolves` is new; the 9 pre-existing snapshots the spec accounts for
  // carry only `origin.defect_behavior_id`, with `resolves` absent entirely.
  // --from-defect itself always sets both identically now, so that shape is
  // simulated by hand — this is exactly what those 9 snapshots look like —
  // to prove unclaimedDefects reads the same union from_defect_resolution
  // does, not one that only fires when resolves is empty.
  const goalPath = join(root, ".gdd/goals", started.goal_id, "goal.json");
  const legacyGoal = JSON.parse(readFileSync(goalPath, "utf8"));
  assert.deepEqual(legacyGoal.resolves, [claimed]);
  delete legacyGoal.resolves;
  writeFileSync(goalPath, JSON.stringify(legacyGoal, null, 2));

  // This goal never went through plan emit, so the plan's own `> Goals:`
  // record — what plan close actually reads to find it — is written by hand.
  writeFileSync(path, readFileSync(path, "utf8").replace(
    /^> Status: .*$/m,
    (line) => `${line}\n> Goals: ${started.goal_id}`,
  ));

  const closed = gdd(root, ["plan", "close", "--plan", plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.unresolved_defects, [abandoned]);
});


// verifies: B-2c50b5aa, B-519b4faf
test("renderPrototype labels a defect plan's stub with Diagnosis, not the hard-coded Concept, and still escapes hostile Diagnosis text", (t) => {
  const root = workspace(t);
  const id = defectBehavior(root, "A defect worth prototyping around.");
  const { plan } = defectPlan(root, "proto-defect", [id], {
    diagnosis: "The root cause --> <script>alert(1)</script> in prose.",
  });
  const made = gdd(root, ["plan", "prototype", "--plan", plan]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const html = readFileSync(join(root, made.prototype), "utf8");
  assert.match(html, /^ {2}Diagnosis$/m);
  assert.doesNotMatch(html, /^ {2}Concept$/m);
  assert.match(html, /The root cause/);
  // The same escaping an idea plan's Concept gets (prototype.test.mjs): had
  // the "-->" closed the comment early, this tag would appear unescaped.
  assert.doesNotMatch(html, /<script>/);
  // The guarantee that actually matters lives in commentSafe's hyphen-
  // breaking (plans.mjs), not in the <script> absence above — `<` alone
  // becoming `&lt;` would already hide the tag even with the comment closed
  // early. There must be exactly one "-->" in the whole document: the real
  // terminator. A second one, from the hostile text's own "-->", would mean
  // the comment closed early and everything after it — including "-->"
  // itself — spilled onto the page as literal markup.
  assert.equal((html.match(/-->/g) || []).length, 1, html);
});


// verifies: B-08b1243d, B-f6c1eb0b
test("an idea-rooted plan document is byte-identical to what the controller produces today", (t) => {
  const root = workspace(t);
  const created = gdd(root, [
    "plan", "new", "--name", "page authoring", "--concept", "Authors write a page once and publish it everywhere.",
  ], { now: "2026-08-23T12:00:00Z" });
  assert.equal(created.ok, true, JSON.stringify(created));
  const expected = [
    "Plan: Page Authoring",
    "=".repeat(79),
    "",
    "> Status: Planning",
    "> Created: 2026-08-23",
    "",
    "## Concept",
    "",
    "Authors write a page once and publish it everywhere.",
    "",
    "## Workflows",
    "",
    "_Not drafted yet — the user journeys, actors, visible outcomes, access boundaries, approvals, handoffs, and next actions, drawn as Mermaid workflow and sequence diagrams (or one line saying why none helps)._",
    "",
    "## Specifications",
    "",
    "_Not drafted yet — formulas, scoring rules, source and evidence inventories, data contracts, integrations, API behaviour, detailed permissions, retention, SLOs, acceptance criteria, state, data-flow, or entity diagrams where they clarify, and the Keep / Replace / Amend / Establish behavior buckets in the subsection below._",
    "",
    // The Input forms subsection: what the work accepts of each input it
    // does not control. Its placeholder keeps it a stub until a person
    // replaces it.
    "### Input forms",
    "",
    "_Not drafted yet — one row for every input this work reads and does not control, in the",
    "house form",
    "`- **<input>** — <type or usage> — accepts: <forms> — because: <reason> — otherwise: <refusal code or fallback>`,",
    "then a line reading **Departs from the obvious** and under it one item per place where what",
    "you accept is narrower or wider than a person would assume from the type alone, or",
    "`_None: every input follows its type's convention._`. Replace this paragraph._",
    "",
    // The Work subsection: the rows plan to-goal and plan emit mint as work
    // items on the goal they create. Its placeholder keeps the list a stub, so
    // conversion mints nothing until a person replaces it.
    "### Work",
    "",
    "_Not drafted yet — list the bounded pieces of work this stream needs, one per line in the",
    "house form below; `plan to-goal` and `plan emit` mint each row as a work item on the goal they",
    "create. A bold title, an em-dash, a capability word (architecture, clarify, deliver, design,",
    "document, implement, operate, plan or verify), then optionally an em-dash and the paths the",
    "work touches, comma-separated, and on a stream plan an em-dash and `slice N`. Replace this",
    "paragraph and the example row._",
    "",
    "- **Describe the first piece of work** — implement — `src/**`",
    "",
    // The Outcome delta, directly above the Behavior delta it drives: a
    // placeholder paragraph and three buckets already in the house form.
    "### Outcome delta",
    "",
    "_Not drafted yet — name the outcomes this work delivers or changes, and propose the new",
    "ones it needs; write this subsection before the Behavior delta below, which follows from it.",
    "Replace this paragraph and every `_None yet._`, and leave each bucket's first line as it",
    "stands: `**Deliver** — …` at the head of a line is the one spelling the reader accepts._",
    "",
    "**Deliver** — _None yet._ Existing outcomes this work delivers without changing what they say.",
    "",
    "**Change** — _None yet._ Existing outcomes whose statement this work changes; give the new statement.",
    "",
    "**Propose** — _None yet._ New outcomes this work creates; `outcome propose` each and write its id here before conversion.",
    "",
    // The Behavior delta subsection, emitted with all four buckets already in
    // the house form, so an author who never learns the spelling rule is never
    // asked to. Pinned byte for byte because it is the input half of the
    // closed recognition: the reader accepts `**Keep** — …` at the head of a
    // line and refuses every other spelling, and these are the lines that make
    // that fair. The leading paragraph opens with the placeholder prefix, so
    // the subsection reads unauthored and nothing is measured until a person
    // replaces it; each bucket opens `_None yet._`, so a half-authored
    // subsection forecasts zero in all four directions rather than turning
    // Establish loose.
    "### Behavior delta",
    "",
    "_Not drafted yet — run `gdd behaviors --applies-to <path>` over the paths this stream",
    "will touch and partition the result into the four buckets below. Replace this paragraph and",
    "every `_None yet._`, and leave each bucket's first line as it stands: `**Keep** — …` at the",
    "head of a line is the one spelling the reader accepts, and every other one is refused._",
    "",
    "**Keep** — _None yet._ Still true when this work lands; bind the at-risk subset with `--preserves`.",
    "",
    "**Replace** — _None yet._ This work makes them false; bind with `--retires`.",
    "",
    "**Amend** — _None yet._ Still about the same subject, no longer accurate as written.",
    "",
    "**Establish** — _None yet._ New facts, captured after the code lands.",
    "",
  ].join("\n");
  assert.equal(readFileSync(join(root, created.plan), "utf8"), expected);
});
