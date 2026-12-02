// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { validateGoal } from "../lib/audit.mjs";
import { literal } from "../lib/presentation.mjs";
import { WORK_HEADING, WORK_STUB, parsePlan, parseWorkList, planApprovalDigest, planApprovalState, readSliceContracts, readSliceLedger, withMeta, withoutMeta, withSliceLine } from "../lib/plans.mjs";
import { FIXTURE_NONE, controller, gdd, workspace, CONTRACT, ROWS, streamPlan, read, sliceLines, titles, scopedBehavior, emit, satisfy, goalJson, releaseJson, goalStatus } from "./plan-slices-fixture.mjs";


// verifies: B-e8f8c220
test("plan emit --all emits every remaining slice with its own rows and contract into one ordered release", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "all stream");
  const first = emit(root, plan, ["--slice", "1"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  const all = emit(root, plan, ["--all", "--new-release", "cost-tracking"]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(all.goals.map((item) => item.slice), [2, 3]);
  const [two, three] = all.goals;
  assert.deepEqual(two.work.map((item) => item.title), ["Second part", "Second part tests"]);
  assert.deepEqual(three.work.map((item) => item.title), ["Third part"]);
  assert.equal(goalJson(root, two.goal_id).outcome, "the second part is observable.");
  assert.equal(goalJson(root, three.goal_id).outcome, "the third part is observable.");
  assert.deepEqual(goalJson(root, three.goal_id).success.map((item) => item.statement), ["The third part answers."]);
  const release = releaseJson(root, all.release_id);
  assert.deepEqual(release.goal_ids, [two.goal_id, three.goal_id]);
  assert.deepEqual(release.order.map(({ goal, after }) => ({ goal, after })), [{ goal: three.goal_id, after: two.goal_id }]);
  assert.ok(sliceLines(plan.path).includes(`> Slice 2: emitted ${two.goal_id}`));
  assert.ok(sliceLines(plan.path).includes(`> Slice 3: emitted ${three.goal_id}`));
});


// verifies: B-e8f8c220, B-19be614b
test("plan emit --all --new-batch emits every remaining slice into one batch in slice order, and releases lists it as a batch", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "batch stream");
  const all = emit(root, plan, ["--all", "--new-batch", "Batch stream"]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(all.goals.map((item) => item.slice), [1, 2, 3]);
  const release = releaseJson(root, all.release_id);
  assert.equal(release.kind, "batch");
  assert.equal(release.name, "Batch stream");
  assert.deepEqual(release.goal_ids, all.goals.map((item) => item.goal_id));
  assert.deepEqual(release.order.map(({ goal, after }) => ({ goal, after })),
    [{ goal: all.goals[1].goal_id, after: all.goals[0].goal_id }, { goal: all.goals[2].goal_id, after: all.goals[1].goal_id }]);
  const listed = gdd(root, ["releases"]);
  assert.deepEqual(listed.releases.map(({ id, kind, status }) => [id, kind, status]), [[all.release_id, "batch", "planned"]]);
});


// verifies: B-19be614b
test("after plan approve on a specified stream plan, next selects plan emit --all --new-batch named after the plan's title, then each member's work, none needing a person", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "chain stream");
  writeFileSync(join(root, ".gdd", "context.json"), JSON.stringify({ schema_version: "1.0", active_goal: null }));
  // Unapproved, the slice waits for a person as before.
  assert.equal(gdd(root, ["next"]).code, "no_active_goal");
  assert.equal(gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]).ok, true);
  const title = parsePlan(read(plan.path)).title;
  const next = gdd(root, ["next"]);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.action, "emit_plan_batch");
  assert.equal(next.human_authorization_required, false);
  assert.equal(next.session.end, false);
  assert.equal(next.run, `./gdd plan emit --plan ${plan.file} --all --new-batch '${title}'`);
  const all = emit(root, plan, ["--all", "--new-batch", title]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.equal(releaseJson(root, all.release_id).kind, "batch");
  for (const { goal_id: goalId } of all.goals) {
    const member = gdd(root, ["next", "--goal", goalId]);
    assert.equal(member.ok, true, JSON.stringify(member));
    assert.notEqual(member.action, "emit_plan_batch");
    assert.equal(member.human_authorization_required, false, JSON.stringify(member));
  }
  // Every slice emitted: nothing is left to emit.
  writeFileSync(join(root, ".gdd", "context.json"), JSON.stringify({ schema_version: "1.0", active_goal: null }));
  const after = gdd(root, ["next"]);
  assert.equal(after.code, "no_active_goal", JSON.stringify(after));
});


// verifies: B-19be614b
test("an approved stream plan whose slice 1 is already in a planned batch adds the rest to that batch; a stale approval waits for a person", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "held stream");
  const first = emit(root, plan, ["--slice", "1"]);
  const batch = gdd(root, ["release", "create", "--name", "Held batch", "--kind", "batch", "--goal", first.goal_id]).release_id;
  assert.equal(gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]).ok, true);
  writeFileSync(join(root, ".gdd", "context.json"), JSON.stringify({ schema_version: "1.0", active_goal: null }));
  const next = gdd(root, ["next"]);
  assert.equal(next.action, "emit_plan_batch", JSON.stringify(next));
  assert.equal(next.run, `./gdd plan emit --plan ${plan.file} --all --release ${batch}`);
  writeFileSync(plan.path, read(plan.path).replace("Drafted for the fixture.", "Drafted again after approval."));
  const stale = gdd(root, ["next"]);
  assert.equal(stale.action, "emit_plan_slice", JSON.stringify(stale));
  assert.equal(stale.human_authorization_required, true);
});


// verifies: B-e8f8c220, B-19be614b
test("when a release already holds the id the plan title mints, next names a free --slug and plan emit --all refuses duplicate_release before any goal", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "taken stream");
  const title = parsePlan(read(plan.path)).title;
  // Another stream's goal sits in a release named exactly as this plan is titled.
  const other = streamPlan(root, "other stream");
  const held = emit(root, other, ["--slice", "1"]);
  const taken = gdd(root, ["release", "create", "--name", title, "--goal", held.goal_id]);
  assert.equal(taken.ok, true, JSON.stringify(taken));
  const refused = emit(root, plan, ["--all", "--new-batch", title]);
  assert.equal(refused.code, "duplicate_release", JSON.stringify(refused));
  assert.equal(refused.details.release_id, taken.release_id);
  assert.equal(refused.details.emitted, undefined, JSON.stringify(refused));
  assert.deepEqual(parsePlan(read(plan.path)).goals, [], "no goal is emitted or recorded in the plan");
  assert.equal(gdd(root, ["plan", "approve", "--plan", plan.file, "--approved-by", "Rodney Willis"]).ok, true);
  writeFileSync(join(root, ".gdd", "context.json"), JSON.stringify({ schema_version: "1.0", active_goal: null }));
  const next = gdd(root, ["next"]);
  assert.equal(next.action, "emit_plan_batch", JSON.stringify(next));
  const slug = `${taken.release_id.replace(/^REL-\d{4}-\d{2}-/, "")}-2`;
  assert.equal(next.run, `./gdd plan emit --plan ${plan.file} --all --new-batch '${title}' --slug ${slug}`);
  const all = emit(root, plan, ["--all", "--new-batch", title, "--slug", slug]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.notEqual(all.release_id, taken.release_id);
  assert.equal(releaseJson(root, all.release_id).name, title);
  assert.equal(releaseJson(root, all.release_id).kind, "batch");
});


// verifies: B-e8f8c220, B-19be614b
test("plan emit --all refuses any destination but exactly one of --release, --new-release and --new-batch, and a one-character batch name, creating no goal", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "batch refusals");
  for (const flags of [["--all"], ["--all", "--new-batch", "x1", "--new-release", "x2"], ["--all", "--new-batch"]]) {
    const refused = emit(root, plan, flags);
    assert.equal(refused.code, "missing_argument", JSON.stringify(refused));
    assert.deepEqual(refused.details.flags, ["--release", "--new-release", "--new-batch"]);
  }
  const short = emit(root, plan, ["--all", "--new-batch", "x"]);
  assert.equal(short.code, "invalid_value", JSON.stringify(short));
  assert.equal(short.details.flag, "--new-batch");
  assert.deepEqual(gdd(root, ["releases"]).releases, []);
  assert.equal(sliceLines(plan.path).some((line) => line.includes("emitted")), false);
});


// verifies: B-e8f8c220
test("--outcome N= and --success N= replace one slice's contract and leave the others as the plan states them", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "override stream");
  emit(root, plan, ["--slice", "1"]);
  const all = emit(root, plan, ["--all", "--new-release", "overrides", "--outcome", "3=The third part is replaced.", "--success", "3=First replaced criterion.", "--success", "3=Second replaced criterion."]);
  assert.equal(all.ok, true, JSON.stringify(all));
  const [two, three] = all.goals;
  assert.equal(goalJson(root, three.goal_id).outcome, "The third part is replaced.");
  assert.deepEqual(goalJson(root, three.goal_id).success.map((item) => item.statement), ["First replaced criterion.", "Second replaced criterion."]);
  assert.equal(goalJson(root, two.goal_id).outcome, "the second part is observable.");
  assert.equal(goalJson(root, two.goal_id).success.length, 2);
  assert.equal(emit(root, streamPlan(root, "bad override"), ["--all", "--new-release", "x", "--outcome", "The third part."]).code, "invalid_value");
});


// verifies: B-e8f8c220
test("--release R on a planned release holding slice 1 adds the new goals and orders slice 2 after slice 1", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "joining stream");
  const first = emit(root, plan, ["--slice", "1"]);
  const created = gdd(root, ["release", "create", "--name", "Joined release", "--goal", first.goal_id]);
  const all = emit(root, plan, ["--all", "--release", created.release_id]);
  assert.equal(all.ok, true, JSON.stringify(all));
  const [two, three] = all.goals;
  const release = releaseJson(root, created.release_id);
  assert.deepEqual(release.goal_ids, [first.goal_id, two.goal_id, three.goal_id]);
  assert.deepEqual(release.order.map(({ goal, after }) => ({ goal, after })).sort((a, b) => a.goal.localeCompare(b.goal)),
    [{ goal: two.goal_id, after: first.goal_id }, { goal: three.goal_id, after: two.goal_id }].sort((a, b) => a.goal.localeCompare(b.goal)));
  gdd(root, ["release", "ready", "--release", created.release_id]);
});


// verifies: B-e8f8c220
test("--all skips deferred and dropped slices and refuses nothing_to_emit when none is left", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "skipping stream");
  emit(root, plan, ["--slice", "1"]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "2", "--reason", "twenty characters ok"]);
  const all = emit(root, plan, ["--all", "--new-release", "skips"]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(all.goals.map((item) => item.slice), [3]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "2", "--reason", "twenty characters ok"]);
  assert.equal(emit(root, plan, ["--all", "--new-release", "again"]).code, "nothing_to_emit");
});


// verifies: B-e8f8c220, B-88a9367f
test("--all refuses before any goal is created: missing contract, two groups for a slice, --slice with --all, no release flag", (t) => {
  const root = workspace(t);
  const goals = () => gdd(root, ["goals"]).goals.length;
  const short = streamPlan(root, "short stream", { contract: CONTRACT.slice(0, CONTRACT.indexOf("**Slice 3: the third part**")) });
  emit(root, short, ["--slice", "1"]);
  const before = goals();
  const missing = emit(root, short, ["--all", "--new-release", "x"]);
  assert.equal(missing.code, "slice_contract_missing");
  assert.deepEqual(missing.details.slices, [{ slice: 3, lacks: ["group", "outcome", "success"] }]);
  const noOutcome = streamPlan(root, "no outcome", { contract: CONTRACT.filter((line) => line !== "Outcome: the third part is observable.") });
  emit(root, noOutcome, ["--slice", "1"]);
  assert.deepEqual(emit(root, noOutcome, ["--all", "--new-release", "x"]).details.slices, [{ slice: 3, lacks: ["outcome"] }]);
  const twice = streamPlan(root, "twice stream", { contract: [...CONTRACT, "**Slice 3: again**", "", "Outcome: again.", "", "9. Again."] });
  // Its own slice-1 emit refuses too: the subsection is read whole, so a second group for slice 3 blocks every slice.
  assert.equal(emit(root, twice, ["--slice", "1"]).code, "slice_contract_unreadable");
  assert.equal(emit(root, twice, ["--all", "--new-release", "x"]).code, "slice_contract_unreadable");
  assert.equal(emit(root, twice, ["--all", "--slice", "2", "--new-release", "x"]).code, "invalid_value");
  assert.equal(emit(root, twice, ["--all"]).code, "missing_argument");
  assert.equal(emit(root, twice, ["--all", "--release", "REL-x", "--new-release", "y"]).code, "missing_argument");
  assert.equal(goals(), before + 1, "only the no-outcome plan's --slice 1 emit created a goal");
});


/** The text of every non-blank line of a slice group, as the reader keeps it. */
function groupLineTexts(contract, slice) {
  const start = contract.findIndex((line) => line.startsWith(`**Slice ${slice}:`));
  const end = contract.findIndex((line, index) => index > start && line.startsWith("**Slice "));
  return contract.slice(start, end === -1 ? contract.length : end).filter((line) => line.trim()).map((line) => line
    .replace(/^\*\*Slice \d+: (.*)\*\*$/, "$1").replace(/^Outcome: /, "").replace(/^\d+\. /, "").trim().replace(/^(?:[-*]|\d+\.)\s+/, "").replace(/\s+/g, " "));
}


// verifies: B-e8f8c220, B-88a9367f
test("a wrapped criterion with nested sub-bullets reaches the goal whole through --slice and --all", (t) => {
  const root = workspace(t);
  const expected = "The second part answers when asked twice:; once with a flag;; nested under it;; once without.";
  const viaSlice = streamPlan(root, "via slice");
  emit(root, viaSlice, ["--slice", "1"]);
  const sliced = emit(root, viaSlice, ["--slice", "2"]);
  assert.equal(goalJson(root, sliced.goal_id).success[0].statement, expected);
  const viaAll = streamPlan(root, "via all");
  emit(root, viaAll, ["--slice", "1"]);
  const all = emit(root, viaAll, ["--all", "--new-release", "via-all"]);
  assert.equal(goalJson(root, all.goals[0].goal_id).success[0].statement, expected);
});


// verifies: B-e8f8c220, B-88a9367f
test("a stray left-margin line inside a slice group refuses with its line number, with or without overrides", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "stray stream", { contract: [...CONTRACT.slice(0, CONTRACT.indexOf("3. The second part stays quiet.")), "", "Stray prose at the margin.", ...CONTRACT.slice(CONTRACT.indexOf("3. The second part stays quiet."))] });
  const line = read(plan.path).split("\n").indexOf("Stray prose at the margin.") + 1;
  emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const before = gdd(root, ["goals"]).goals.length;
  for (const extra of [[], ["--outcome", "2=Overridden.", "--success", "2=Overridden criterion."]]) {
    const refused = emit(root, plan, ["--all", "--new-release", "stray", ...extra]);
    assert.equal(refused.code, "slice_contract_unreadable", JSON.stringify(refused));
    assert.equal(refused.details.plan, plan.plan);
    assert.ok(refused.details.problems.some((problem) => problem.line === line), JSON.stringify(refused.details.problems));
  }
  const viaSlice = emit(root, plan, ["--slice", "2", "--outcome", "Overridden.", "--success", "Overridden criterion."]);
  assert.equal(viaSlice.code, "slice_contract_unreadable");
  assert.equal(gdd(root, ["goals"]).goals.length, before);
});


// verifies: B-e8f8c220, B-88a9367f
test("every fixture plan's emitted slice groups reach their goals line for line, unless the emit refused", (t) => {
  const root = workspace(t);
  const fixtures = [
    CONTRACT,
    CONTRACT.map((line) => line.replace("   - once with a flag;", "\t* once with a flag;")),
    [...CONTRACT.slice(0, -1), "5. A criterion that wraps", "      over two lines and", "        1. holds a numbered sub-item.", ""],
    CONTRACT.map((line) => line.replace("Outcome: the third part is observable.", "Outcome:   the third   part, spaced out.")),
  ];
  let emittedAny = 0;
  fixtures.forEach((contract, index) => {
    const plan = streamPlan(root, `fixture ${index}`, { contract });
    const results = [emit(root, plan, ["--slice", "1"])];
    const all = emit(root, plan, ["--all", "--new-release", `fixture-${index}`]);
    if (all.ok) results.push(...all.goals.map((item) => ({ ok: true, goal_id: item.goal_id, slice: item.slice })));
    for (const [position, result] of results.entries()) {
      if (!result.ok) continue;
      const slice = result.slice ?? position + 1;
      const goal = goalJson(root, result.goal_id);
      const haystack = [goal.title, goal.outcome, ...goal.success.map((item) => item.statement)].join("\n");
      for (const text of groupLineTexts(contract, slice)) assert.ok(haystack.includes(text), `fixture ${index} slice ${slice} dropped "${text}"\n${haystack}`);
      emittedAny += 1;
    }
  });
  assert.ok(emittedAny >= 8, `only ${emittedAny} slices emitted`);
});


// verifies: B-88a9367f, B-09c5907e
test("a bare plan emit on a plan written in slice groups reads the chosen slice's group, and numbering after a re-emitted cancelled slice skips nothing", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "bare stream");
  const first = emit(root, plan, []);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(goalJson(root, first.goal_id).outcome, "the first part is observable.");
  assert.equal(goalJson(root, first.goal_id).title, "Bare Stream: the first part");
  const second = emit(root, plan, []);
  gdd(root, ["goal", "cancel", "--goal", second.goal_id, "--approved-by", "Rodney Willis", "--reason", "fixture"]);
  const again = emit(root, plan, ["--slug", "second-again"]);
  assert.equal(again.slice, 2, JSON.stringify(again));
  const third = emit(root, plan, []);
  assert.equal(third.slice, 3);
  // A slice past the last the plan names gets the next number, not one more.
  const fourth = emit(root, plan, ["--title", "Fourth", "--outcome", "A fourth part is done.", "--success", "Fourth criterion."]);
  assert.equal(fourth.slice, 4, JSON.stringify(fourth));
});


// verifies: B-e8f8c220
test("ro-goal offers plan emit --all first for a multi-slice plan, single-slice emission as the exception", () => {
  const surface = (name) => readFileSync(fileURLToPath(new URL(`../interfaces/commands/${name}.md`, import.meta.url)), "utf8");
  const goalDoc = surface("ro-goal");
  const all = goalDoc.indexOf("--all --new-batch");
  assert.ok(all !== -1 && all < goalDoc.indexOf("--slice 2"), "ro-goal shows --all before a single-slice emit");
  assert.match(goalDoc, /Emitting one slice at a time is the deliberate exception/);
  assert.match(goalDoc, /offer `plan emit --plan P --all --new-release NAME` first/);
  assert.match(goalDoc, /Emitting a single slice with `plan emit --slice N` is the deliberate exception/);
});


// verifies: B-19be614b
test("ro-bug creates its grouping with release create --kind batch, and ro-bug and ro-run say batch for a grouping and release for what ships", () => {
  const surface = (name) => readFileSync(fileURLToPath(new URL(`../interfaces/commands/${name}.md`, import.meta.url)), "utf8");
  const bash = surface("ro-bug");
  assert.match(bash, /\.\/gdd release create --name "<batch name>" --kind batch --goal <goal-id>/);
  assert.match(bash, /grouped in a batch — a release of kind `batch`, which ships nothing — not a release, which ships/);
  assert.match(bash, /A batch is a grouping that ships nothing/);
  assert.match(bash, /once `release create --kind batch` has run/);
  const run = surface("ro-run");
  assert.match(run, /A \*\*batch\*\* is a grouping of goals that ships nothing: a release record of kind `batch`, created by `plan emit --all --new-batch` or `release create --kind batch`/);
  assert.match(run, /A \*\*release\*\* is something that ships/);
  assert.match(run, /both refuse `batch_ships_nothing`/);
});


// verifies: B-de320a62, B-88a9367f
test("list item headings remain content and later Work rows are read", (t) => {
  const root = workspace(t);
  const contract = CONTRACT.flatMap((line) => line === "3. The second part stays quiet." ? [line, "   ## nested note", "", "   continued", "   ### more detail"] : [line]);
  const plan = streamPlan(root, "list headings", { contract });
  const listed = gdd(root, ["plans", "--plan", plan.plan]);
  assert.equal(listed.work.state, "authored", JSON.stringify(listed.work));
  assert.equal(readSliceContracts(read(plan.path)).groups.size, 3);
  assert.equal(parseWorkList(read(plan.path)).items.length, 5);
});


// verifies: B-e8f8c220
test("--all emits a slice whose contract comes wholly from overrides, titled after the plan and slice", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "override only", { contract: CONTRACT.slice(0, CONTRACT.indexOf("**Slice 3: the third part**")) });
  emit(root, plan, ["--slice", "1"]);
  const dry = emit(root, plan, ["--all", "--new-release", "override-only", "--outcome", "3=The third part is done.", "--success", "3=Third criterion.", "--dry-run"]);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  const all = emit(root, plan, ["--all", "--new-release", "override-only", "--outcome", "3=The third part is done.", "--success", "3=Third criterion."]);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.equal(goalJson(root, all.goals[1].goal_id).title, "Override Only: slice 3");
  assert.deepEqual(dry.goals.map((item) => item.title), all.goals.map((item) => goalJson(root, item.goal_id).title));
});


// verifies: B-de320a62
test("indented Work heading outside a list is a subsection", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "indented work");
  writeFileSync(plan.path, read(plan.path).replace('### ' + WORK_HEADING, ' ### ' + WORK_HEADING));
  assert.equal(gdd(root, ["plans", "--plan", plan.plan]).work.state, "authored");
});


// verifies: B-e8f8c220
test("--all refuses a one-character release name and two slices that would mint one identifier, before any goal", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "name stream");
  emit(root, plan, ["--slice", "1"]);
  const before = gdd(root, ["goals"]).goals.length;
  assert.equal(emit(root, plan, ["--all", "--new-release", "r"]).code, "invalid_value");
  const same = emit(root, plan, ["--all", "--new-release", "same", "--title", "2=Same title", "--title", "3=Same title"]);
  assert.equal(same.code, "invalid_value", JSON.stringify(same));
  assert.deepEqual(same.details.slices, [2, 3]);
  const taken = emit(root, plan, ["--all", "--new-release", "taken", "--title", "2=Name Stream: the first part"]);
  assert.equal(taken.code, "duplicate_goal", JSON.stringify(taken));
  assert.equal(gdd(root, ["goals"]).goals.length, before);
});


// A preload (`node --import`): once the goal's events log holds the named
// event, every read of the named plan file throws an Error with no code --
// the codeless reader failure a post-commit step must survive.
const FAULT_PRELOAD = `data:text/javascript,${encodeURIComponent(`
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { GDD_FIXTURE_THROW_PLAN: plan, GDD_FIXTURE_THROW_EVENTS: events, GDD_FIXTURE_THROW_AFTER: type } = process.env;
const original = fs.readFileSync;
fs.readFileSync = function readFileSync(path, ...rest) {
  if (String(path) === plan && original(events, "utf8").includes('"type":"' + type + '"')) throw new Error("injected codeless plan reader failure");
  return original.call(this, path, ...rest);
};
syncBuiltinESMExports();
`)}`;


/** Runs the controller with a plan reader that throws codelessly once `after` is committed. */
function gddFaulting(root, args, plan, goalId, after) {
  preTargetedCloseFixture(root, args);
  const result = spawnSync(process.execPath, ["--import", FAULT_PRELOAD, controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-01T12:00:00Z", ...args], {
    encoding: "utf8",
    env: { ...process.env, GDD_FIXTURE_THROW_PLAN: plan.path, GDD_FIXTURE_THROW_EVENTS: join(root, ".gdd", "goals", goalId, "events.jsonl"), GDD_FIXTURE_THROW_AFTER: after },
  });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), stderr: result.stderr };
}

const eventTypes = (root, goalId) => read(join(root, ".gdd", "goals", goalId, "events.jsonl")).trim().split("\n").map((line) => JSON.parse(line).type);


// verifies: B-053e78d2
test("a post-commit step that throws codelessly leaves cancel, close and accept committed and reports a named warning", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "faulting stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const second = emit(root, plan, ["--slice", "2"]);
  const planBefore = read(plan.path);

  const cancelled = gddFaulting(root, ["goal", "cancel", "--goal", second.goal_id, "--approved-by", "Rodney Willis", "--reason", "fixture"], plan, second.goal_id, "goal.cancelled");
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.equal(cancelled.applied, true);
  assert.equal(goalStatus(root, second.goal_id), "cancelled");
  assert.equal(eventTypes(root, second.goal_id).at(-1), "goal.cancelled");
  const annotation = cancelled.warnings.find((warning) => warning.code === "slice_annotation_failed");
  assert.ok(annotation, JSON.stringify(cancelled));
  assert.match(annotation.message, /is committed, but .*injected codeless plan reader failure/);
  assert.match(cancelled.stderr, /warning: .*slice line was not marked cancelled/);
  assert.equal(read(plan.path), planBefore, "the plan is left for the next reader, not half-written");
  // The next ledger read finds the unannotated line and reads the slice pending.
  const pending = gdd(root, ["plans"]).plans.find((row) => row.plan === plan.plan).slices.pending;
  assert.equal(pending.find((entry) => entry.slice === 2).cancelled_goal, second.goal_id);

  // goal close: the satisfied transition stays committed and nothing is restored.
  const graph = JSON.parse(read(join(root, ".gdd", "goals", first.goal_id, "graph.json")));
  for (const node of graph.nodes.filter((item) => item.type === "work_item")) {
    gdd(root, ["work", "start", "--goal", first.goal_id, "--node", node.id]);
    gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", first.goal_id, "--node", node.id]);
  }
  for (const node of graph.nodes.filter((item) => ["success_criterion", "constraint"].includes(item.type))) {
    gdd(root, ["evidence", "record", "--goal", first.goal_id, "--subject", node.id, "--kind", "test", "--verdict", "pass", "--summary", "fixture evidence"]);
  }
  gdd(root, ["evidence", "record", "--goal", first.goal_id, "--subject", first.goal_id, "--kind", "certification", "--verdict", "pass",
    "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "certified for fixture purposes"]);
  const closed = gddFaulting(root, ["goal", "close", "--goal", first.goal_id], plan, first.goal_id, "goal.satisfied");
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.applied, true);
  assert.equal(goalStatus(root, first.goal_id), "satisfied");
  assert.equal(eventTypes(root, first.goal_id).at(-1), "goal.satisfied");
  assert.ok(closed.warnings.some((warning) => warning.code === "slice_reminder_failed"), JSON.stringify(closed.warnings));
  assert.equal(closed.reminder, undefined);

  const accepted = gddFaulting(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Rodney Willis"], plan, first.goal_id, "goal.accepted");
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.applied, true);
  assert.equal(goalStatus(root, first.goal_id), "accepted");
  assert.equal(eventTypes(root, first.goal_id).at(-1), "goal.accepted");
  assert.ok(accepted.warnings.some((warning) => warning.code === "slice_reminder_failed"), JSON.stringify(accepted.warnings));
});


function planSlicesCase1(label, hidden, t) {
    const root = workspace(t);
    const plan = streamPlan(root, `hidden heading stream ${label.split(" ").at(-1)}`);
    const text = read(plan.path);
    const underline = text.indexOf("\n=");
    const lineEnd = text.indexOf("\n", underline + 1);
    writeFileSync(plan.path, `${text.slice(0, lineEnd + 1)}\n${hidden.join("\n")}\n${text.slice(lineEnd + 1)}`);
    assert.equal(parsePlan(read(plan.path)).status, parsePlan(text).status);
    const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
    assert.equal(first.ok, true, JSON.stringify(first));
    gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "waits on slice 2's usage ledger"]);
    const closed = satisfy(root, first.goal_id);
    assert.equal(closed.reminder, `Plan ${plan.plan} still has slices 2, 3 not emitted (slice 3 deferred: waits on slice 2's usage ledger)`);
    gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "2", "--reason", "twenty characters ok"]);
    const refused = emit(root, plan, ["--slice", "2"]);
    assert.equal(refused.code, "slice_dropped", JSON.stringify(refused));
    const pending = gdd(root, ["plans"]).plans.find((row) => row.plan === plan.plan).slices;
    assert.deepEqual(pending.dropped.map((entry) => entry.slice), [2]);
    assert.deepEqual(pending.pending.map((entry) => entry.slice), [3]);
  }


// verifies: B-5e7c89e4, B-cb5aaf7e, B-9027953f
test("a section heading inside an HTML comment in the header never ends the slice ledger", (t) => planSlicesCase1("an HTML comment", ["<!--","## not a section","-->"], t));


// verifies: B-5e7c89e4, B-cb5aaf7e, B-9027953f
test("a section heading inside a fenced block in the header never ends the slice ledger", (t) => planSlicesCase1("a fenced block", ["```","## a sample heading","```"], t));


function planSlicesCase2(label, open, close, t) {
    const root = workspace(t);
    const plan = streamPlan(root, `hidden callout stream ${label.split(" ").at(-1)}`);
    const text = read(plan.path);
    const underline = text.indexOf("\n=");
    const lineEnd = text.indexOf("\n", underline + 1);
    const example = [open, "> Status: Closed", "> Disposition: Dropped", "> Goals: GOAL-2026-01-an-old-example", "> Slice 2: dropped — This is only an old example", close];
    writeFileSync(plan.path, `${text.slice(0, lineEnd + 1)}\n${example.join("\n")}\n${text.slice(lineEnd + 1)}`);
    const parsed = parsePlan(read(plan.path));
    assert.equal(parsed.status, parsePlan(text).status);
    assert.equal(parsed.disposition, parsePlan(text).disposition);
    const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
    assert.equal(first.ok, true, JSON.stringify(first));
    const slices = gdd(root, ["plans"]).plans.find((row) => row.plan === plan.plan).slices;
    assert.deepEqual(slices.pending.map((entry) => entry.slice), [2, 3]);
    assert.deepEqual(slices.dropped, []);
    const second = emit(root, plan, ["--slice", "2"]);
    assert.equal(second.ok, true, JSON.stringify(second));
    const after = read(plan.path);
    assert.ok(after.includes(example.join("\n")), "the example is left exactly as written");
    assert.deepEqual(parsePlan(after).goals, [first.goal_id, second.goal_id]);
    assert.ok(sliceLines(plan.path).includes(`> Slice 2: emitted ${second.goal_id}`));
    const closed = gdd(root, ["plan", "close", "--plan", plan.file]);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.ok(Array.isArray(closed.unminted_work), JSON.stringify(closed));
    assert.deepEqual(closed.unminted_work.filter((row) => [1, 2].includes(row.slice)).filter((row) => [1, 2].includes(row.slice)), [], JSON.stringify(closed));
  }


// verifies: B-5e7c89e4, B-cb5aaf7e, B-f698eb95
test("callouts inside an HTML comment in the header are examples: never read as metadata or slice decisions, never rewritten", (t) => planSlicesCase2("an HTML comment", "<!--", "-->", t));


// verifies: B-5e7c89e4, B-cb5aaf7e, B-f698eb95
test("callouts inside a fenced block in the header are examples: never read as metadata or slice decisions, never rewritten", (t) => planSlicesCase2("a fenced block", "```", "```", t));


// verifies: B-9027953f, B-b8add536
test("a missing origin plan is reported as plan_missing by status, close, accept and cancel, and refuses none of them", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "vanishing stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const second = emit(root, plan, ["--slice", "2"]);
  spawnSync("rm", [plan.path]);
  const missing = (result) => {
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.plan_slices_unreadable?.[0]?.code, "plan_missing", JSON.stringify(result));
    assert.equal(result.plan_slices_unreadable[0].plan, plan.plan);
  };
  missing(gdd(root, ["status", "--goal", first.goal_id]));
  missing(satisfy(root, first.goal_id));
  missing(gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Rodney Willis"]));
  missing(gdd(root, ["goal", "cancel", "--goal", second.goal_id, "--approved-by", "Rodney Willis", "--reason", "fixture"]));
  assert.equal(goalStatus(root, second.goal_id), "cancelled");
});


// verifies: B-9027953f
test("status reports an origin plan that no longer parses under plan_slices_unreadable", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "unparsable stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  writeFileSync(plan.path, "this is no longer a plan document\n");
  const status = gdd(root, ["status", "--goal", first.goal_id]);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.plan_slices_unreadable[0].plan, plan.plan);
});


// verifies: B-5e7c89e4
test("plan slice refuses an --actor or --reason holding a line break or another control character, writing nothing", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "control stream");
  emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "3", "--reason", "twenty characters ok"]);
  const before = read(plan.path);
  for (const actor of ["Rodney\nWillis", "Rodney\rWillis", "Rodney\tWillis", "Rodney\u2028Willis", "Rodney\u0085Willis"]) {
    const refused = gdd(root, ["plan", "slice", "--plan", plan.file, "--undrop", "3", "--reason", "twenty characters ok"], { actor });
    assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
    assert.equal(refused.details?.flag ?? refused.flag, "--actor", JSON.stringify(refused));
  }
  for (const reason of ["twenty characters\tok here", "twenty characters ok\u0007 here", "twenty characters\u2029ok here"]) {
    const refused = gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "2", "--reason", reason]);
    assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
  }
  assert.equal(read(plan.path), before);
  const undropped = gdd(root, ["plan", "slice", "--plan", plan.file, "--undrop", "3", "--reason", "twenty characters ok"], { actor: "Rodney Willis" });
  assert.equal(undropped.ok, true, JSON.stringify(undropped));
});


// verifies: B-de320a62, B-39e04aee
test("a nested heading inside a Behavior delta list stays in the bucket", async () => {
  const { parseBehaviorDelta } = await import("../lib/plans.mjs");
  const doc = ["## Specifications", "", "### Behavior delta", "", "**Keep**", "", "- B-11111111 one", "   # note", "  - B-22222222 two", "", "**Replace** — _None yet._", "", "**Amend** — _None yet._", "", "**Establish** — _None yet._", ""].join("\n");
  assert.equal(parseBehaviorDelta(doc).confident, true);
});


// verifies: B-de320a62, B-39e04aee
test("lazy list continuations keep indented headings inside every plan subsection", async () => {
  const { parseBehaviorDelta, parseOutcomeDelta } = await import("../lib/plans.mjs");
  for (const hash of ["#", "##", "###", "####"]) for (const gap of [[], [""]]) {
    const note = ["lazy continuation", ...gap, `  ${hash} nested note`, "  second entry continues"];
    const criterionNote = [" lazy continuation", ...gap, `   ${hash} nested note`, "   second entry continues"];
    const criteria = ["## Specifications", "", "### Acceptance criteria", "", "**Slice 1: first**", "Outcome: x", "1. first", ...criterionNote, "", "**Slice 2: second**", "Outcome: y", "1. second", "", "### Work", "", "- **Row** — implement — slice 1"].join("\n");
    const slices = readSliceContracts(criteria);
    assert.deepEqual([...slices.groups.keys()], [1, 2], `${hash} gap ${gap.length}`);
    assert.deepEqual(slices.problems, []);
    assert.equal(parseWorkList(criteria).items.length, 1);

    const behavior = ["## Specifications", "", "### Behavior delta", "", "**Keep**", "", "- B-11111111 first", ...note, "  B-22222222 second"].join("\n");
    const forecast = parseBehaviorDelta(behavior);
    assert.deepEqual(forecast.buckets.keep.ids, ["B-11111111", "B-22222222"], `${hash} gap ${gap.length}`);
    assert.deepEqual(forecast.unreadable, []);

    const outcome = ["## Specifications", "", "### Outcome delta", "", "**Deliver**", "", "- O-11111111 first", ...note, "  O-22222222 second"].join("\n");
    assert.deepEqual(parseOutcomeDelta(outcome).deliver, ["O-11111111", "O-22222222"], `${hash} gap ${gap.length}`);
  }
});


// verifies: B-de320a62, B-39e04aee, B-88a9367f
test("empty ATX lines stay in lists and end subsections at the margin", async () => {
  const { parseBehaviorDelta, parseOutcomeDelta } = await import("../lib/plans.mjs");
  for (const hash of ["#", "##", "###", "####", "#####", "######"]) for (const suffix of ["", " ", " ###"]) {
    const note = `  ${hash}${suffix}`;
    const behavior = ["## Specifications", "### Behavior delta", "**Keep**", "- B-11111111 first", note, "  B-22222222 second"].join("\n");
    assert.deepEqual(parseBehaviorDelta(behavior).buckets.keep.ids, ["B-11111111", "B-22222222"], `${hash}${suffix} behavior`);
    const outcome = behavior.replace("Behavior delta", "Outcome delta").replace("**Keep**", "**Deliver**").replaceAll("B-", "O-");
    assert.deepEqual(parseOutcomeDelta(outcome).deliver, ["O-11111111", "O-22222222"], `${hash}${suffix} outcome`);
    const work = ["## Specifications", "### Work", "- **First** — implement — slice 1", note, "- **Second** — implement — slice 2"].join("\n");
    assert.equal(parseWorkList(work).items.length, 2, `${hash}${suffix} Work`);
    const criteria = ["## Specifications", "### Acceptance criteria", "**Slice 1: first**", "Outcome: x", "1. first", `   ${hash}${suffix}`, "   continuation", "**Slice 2: second**", "Outcome: y", "1. second"].join("\n");
    const slices = readSliceContracts(criteria);
    assert.deepEqual([...slices.groups.keys()], [1, 2], `${hash}${suffix} criteria`);
    assert.deepEqual(slices.problems, []);
  }
  for (const empty of ["###", "### ", "### ###"]) {
    const work = ["## Specifications", "### Work", "- **First** — implement — slice 1", empty, "- **Second** — implement — slice 2"].join("\n");
    assert.equal(parseWorkList(work).items.length, 1, `${empty} Work boundary`);
    const behavior = ["## Specifications", "### Behavior delta", "**Keep**", "- B-11111111 first", empty, "- B-22222222 second"].join("\n");
    assert.deepEqual(parseBehaviorDelta(behavior).buckets.keep.ids, ["B-11111111"], `${empty} behavior boundary`);
    const outcome = behavior.replace("Behavior delta", "Outcome delta").replace("**Keep**", "**Deliver**").replaceAll("B-", "O-");
    assert.deepEqual(parseOutcomeDelta(outcome).deliver, ["O-11111111"], `${empty} outcome boundary`);
    const criteria = ["## Specifications", "### Acceptance criteria", "**Slice 1: first**", "Outcome: x", "1. first", empty, "**Slice 2: second**", "Outcome: y", "1. second"].join("\n");
    assert.deepEqual([...readSliceContracts(criteria).groups.keys()], [1], `${empty} criteria boundary`);
  }
  for (const plain of ["#5", "#hashtag"]) {
    const work = ["## Specifications", "### Work", "- **First** — implement — slice 1", plain, "- **Second** — implement — slice 2"].join("\n");
    assert.equal(parseWorkList(work).items.length, 2, `${plain} is not a heading`);
  }
});


// verifies: B-de320a62
test("indented heading outside a list opens a section boundary", () => {
  const doc = ["## Specifications", "", "  ## Notes", "", "### Acceptance criteria", "", "**Slice 1: a**", "", "Outcome: x", "", "1. y", ""].join("\n");
  assert.equal(readSliceContracts(doc).present, false);
});


// verifies: B-de320a62, B-39e04aee, B-88a9367f
test("partly dedented heading-like list lines are named by every plan reader", async () => {
  const { parseBehaviorDelta, parseOutcomeDelta } = await import("../lib/plans.mjs");
  for (const [item, indent] of [["-", 1], ["1.", 2], ["10.", 2], ["10.", 3]]) for (const hash of ["#", "##", "###", "####", "#####", "######"]) {
    const line = `${" ".repeat(indent)}${hash} ${hash === "###" ? "Work" : "note"}`;
    const criteria = ["## Specifications", "### Acceptance criteria", "**Slice 1: first**", "Outcome: x", `${item} first`, line, "### Work", "- **Row** — implement — slice 1"].join("\n");
    assert.ok(readSliceContracts(criteria).problems.some((p) => p.line === 6), `${item} ${indent} ${hash} criteria`);
    assert.ok(parseWorkList(criteria).problems.some((p) => p.line === 6), `${item} ${indent} ${hash} Work`);
    for (const [heading, read, prefix, bucket] of [["Behavior delta", parseBehaviorDelta, "B", "Keep"], ["Outcome delta", parseOutcomeDelta, "O", "Deliver"]]) {
      const delta = ["## Specifications", `### ${heading}`, `**${bucket}**`, `${item} ${prefix}-11111111 first`, `${" ".repeat(indent)}### ${heading}`, `- ${prefix}-22222222 second`].join("\n");
      const problems = read(delta).unreadable ?? read(delta).problems;
      assert.ok(problems.some((p) => String(p).includes("line 5")), `${heading} ${item} ${indent}`);
    }
  }
  const underBehavior = ["## Specifications", "### Behavior delta", "**Keep**", "- B-11111111 first", " ### Work", "- B-22222222 second"].join("\n");
  assert.ok(parseBehaviorDelta(underBehavior).unreadable.some((p) => p.includes("line 5")));
  assert.equal(parseWorkList(underBehavior).state, "unreadable");
  const underWork = ["## Specifications", "### Work", "- **First** — implement — slice 1", " ### Behavior delta", "- **Second** — implement — slice 2"].join("\n");
  assert.ok(parseWorkList(underWork).problems.some((p) => p.line === 4));
  assert.equal(parseBehaviorDelta(underWork).confident, false);
});


// verifies: B-de320a62, B-88a9367f
test("returning from a nested item to its parent content keeps parent headings inside the list", () => {
  const doc = ["## Specifications", "", "### Acceptance criteria", "", "**Slice 1: first**", "Outcome: x", "1. first", "   - nested", "   ## parent note", "   parent continuation", "", "**Slice 2: second**", "Outcome: y", "1. second", "", "### Work", "", "- **Row** — implement — slice 1"].join("\n");
  const slices = readSliceContracts(doc);
  assert.deepEqual([...slices.groups.keys()], [1, 2]);
  assert.deepEqual(slices.problems, []);
  assert.equal(parseWorkList(doc).items.length, 1);
});


// verifies: B-de320a62, B-88a9367f
test("numeric and symbol lazy continuations retain following indented headings", async () => {
  const { parseBehaviorDelta, parseOutcomeDelta } = await import("../lib/plans.mjs");
  for (const value of ["2026", "123.45", "✓"]) for (const hash of ["#", "##", "###", "####"]) {
    const note = [value, `  ${hash} note`, "  continuation"];
    const work = ["## Specifications", "### Work", "- **First** — implement — slice 1", ...note, "- **Second** — implement — slice 2"].join("\n");
    assert.equal(parseWorkList(work).items.length, 2, `${value} ${hash} Work`);
    assert.deepEqual(parseWorkList(work).problems, []);
    const behavior = ["## Specifications", "### Behavior delta", "**Keep**", "- B-11111111 first", ...note, "  B-22222222 second"].join("\n");
    assert.deepEqual(parseBehaviorDelta(behavior).buckets.keep.ids, ["B-11111111", "B-22222222"], `${value} ${hash} Behavior`);
    const outcome = behavior.replace("Behavior delta", "Outcome delta").replace("**Keep**", "**Deliver**").replaceAll("B-", "O-");
    assert.deepEqual(parseOutcomeDelta(outcome).deliver, ["O-11111111", "O-22222222"], `${value} ${hash} Outcome`);
  }
});


// verifies: B-de320a62, B-88a9367f
test("setext-looking continuations inside a list do not end Specifications", (t) => {
  const root = workspace(t);
  for (const underline of ["---", "==="]) {
    const contract = CONTRACT.flatMap((line) => line === "4. The third part answers." ? [line, "", "   continued after a blank line", underline, "5. The third part stays quiet."] : [line]);
    const plan = streamPlan(root, 'setext ' + (underline === '---' ? 'dash' : 'equals'), { contract });
    const listed = gdd(root, ["plans", "--plan", plan.plan]);
    assert.equal(listed.work.state, "authored", JSON.stringify(listed.work));
    const slices = readSliceContracts(read(plan.path));
    assert.deepEqual(slices.problems, []);
    assert.equal(slices.groups.size, 3);
    assert.match(slices.groups.get(3).success[0], new RegExp(underline));
  }
});


// verifies: B-de320a62, B-88a9367f
test("margin setext headings anywhere in Specifications refuse without truncating Work", () => {
  for (const section of ["Specifications", "Verification"]) for (const underline of ["---", "==="]) for (const gap of [[], [""], ["", "prose before", ""]]) for (const position of ["before group", "in group", "after group"]) {
    const pair = ["", ...gap, "margin prose", underline, ""];
    const group = ["**Slice 1: a**", "", "Outcome: x", "", "1. y"];
    const criteria = position === "before group" ? [...pair, ...group] : position === "in group" ? [...group, ...pair] : [...group, "", ...pair];
    const doc = [`## ${section}`, "", "### Acceptance criteria", "", ...criteria, "", "### Work", "", "- **Row** — implement — slice 1"].join("\n");
    const slices = readSliceContracts(doc);
    const underlineLine = doc.split("\n").indexOf(underline) + 1;
    assert.ok(slices.problems.some((problem) => problem.line === underlineLine), JSON.stringify(slices));
    assert.equal(parseWorkList(doc).items.length, 1);
  }
});


// verifies: B-de320a62, B-88a9367f
test("accepted Specifications heading spellings also guard margin setext headings", () => {
  for (const heading of ["## specifications", "## **Specifications**:", "## Verification:", "Specifications\n--------------"]) {
    const doc = [heading, "", "### Acceptance criteria", "", "**Slice 1: a**", "", "Outcome: x", "", "margin prose", "---", "1. y", "", "### Work", "", "- **Row** — implement — slice 1"].join("\n");
    const slices = readSliceContracts(doc);
    assert.ok(slices.problems.some((problem) => problem.line === doc.split("\n").indexOf("---") + 1), `${heading}: ${JSON.stringify(slices)}`);
    assert.equal(parseWorkList(doc).items.length, 1, heading);
  }
});


// verifies: B-de320a62, B-39e04aee
test("lines the heading scan cannot place outside a delta's own section leave the delta confident", async () => {
  const { parseBehaviorDelta, parseOutcomeDelta } = await import("../lib/plans.mjs");
  const shapes = {
    "dedented # under a bullet": ["- a note", " # an aside"],
    "dedented ## under a long ordered marker": ["10. a note", "  ## an aside"],
    "dedented ### under a long ordered marker": ["10. a note", "   ### an aside"],
    "blockquote over a rule": ["> an aside", "---"],
    "table row over a rule": ["| a | b |", "---"],
    "no-letter line over a rule": ["***", "==="],
  };
  const behavior = ["## Specifications", "", "### Behavior delta", "", "**Keep**", "", "- B-11111111 one", "", "**Establish** — _None._", ""];
  const outcome = ["## Specifications", "", "### Outcome delta", "", "**Deliver**", "", "- O-11111111 one", ""];
  for (const [name, shape] of Object.entries(shapes)) {
    for (const [where, place] of [["later Notes", (delta) => [...delta, "## Notes", "", ...shape, ""]], ["earlier Workflows", (delta) => ["## Workflows", "", ...shape, "", ...delta]], ["later level-1 heading", (delta) => [...delta, "# Appendix", "", ...shape, ""]]]) {
      const read = parseBehaviorDelta(place(behavior).join("\n"));
      assert.equal(read.confident, true, `${name}, ${where}: ${JSON.stringify(read.unreadable)}`);
      assert.deepEqual(read.buckets.keep.ids, ["B-11111111"], `${name}, ${where}`);
      const delivered = parseOutcomeDelta(place(outcome).join("\n"));
      assert.deepEqual(delivered.problems ?? [], [], `${name}, ${where} outcome`);
      assert.deepEqual(delivered.deliver, ["O-11111111"], `${name}, ${where} outcome`);
    }
    // The same line inside the section holding the subsection still unsettles it.
    const inside = parseBehaviorDelta([...behavior, "### Work", "", ...shape, ""].join("\n"));
    assert.equal(inside.confident, false, `${name} inside Specifications`);
  }
});


// verifies: B-de320a62
test("an unplaced line that could open a second delta subsection is doubt wherever it stands", async () => {
  const { parseBehaviorDelta, parseOutcomeDelta } = await import("../lib/plans.mjs");
  const behavior = ["## Specifications", "", "### Behavior delta", "", "**Keep**", "", "- B-11111111 one", "", "## Notes", "", "- a note", " ### Behavior delta", "- B-22222222 two", ""].join("\n");
  const read = parseBehaviorDelta(behavior);
  assert.equal(read.confident, false);
  assert.ok(read.unreadable.some((reason) => reason.includes("line 12")), JSON.stringify(read.unreadable));
  const outcome = ["## Specifications", "", "### Outcome delta", "", "**Deliver**", "", "- O-11111111 one", "", "## Notes", "", "- a note", " ### Outcome delta", ""].join("\n");
  assert.ok(parseOutcomeDelta(outcome).problems.some((reason) => String(reason).includes("line 12")));
  // With no subsection anywhere, the third section is the one asked about,
  // as it is for the Work and acceptance-criteria readers.
  const absentOutside = ["## Workflows", "", "- a step", " # an aside", "", "## Specifications", "", "Prose only.", ""].join("\n");
  assert.equal(parseBehaviorDelta(absentOutside).confident, true);
  const absentInside = ["## Specifications", "", "- a step", " # an aside", ""].join("\n");
  assert.equal(parseBehaviorDelta(absentInside).confident, false);
});


/** An idea with three constraints and a stream plan linked to it, two slices, `claims` written into the groups. */
function ownedConstraintPlan(root, name, claims = { 1: ["Brief cache"], 2: ["Churn guard"] }) {
  const idea = gdd(root, ["idea", "capture", "--title", name, "--need", "Certification should cost fewer rounds",
    "--constraint", "Brief cache is invalidated on every plan edit",
    "--constraint", "Churn guard stops a third identical round",
    "--constraint", "Every write is audited"]);
  assert.equal(idea.ok, true, JSON.stringify(idea));
  const created = gdd(root, ["idea", "to-plan", "--idea", idea.idea_id, "--name", name, "--concept", "A stream in two slices."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  const own = (slice) => (claims[slice] || []).map((fragment) => `Constraint: ${fragment}\n\n`).join("");
  let text = readFileSync(path, "utf8");
  text = text.replace(/## Workflows\n\n_Not drafted yet[^\n]*\n/, "## Workflows\n\nDrafted for the fixture.\n");
  text = text.replace(/_Not drafted yet — formulas[^\n]*\n/, "The specifications, in full.\n");
  const at = text.indexOf(WORK_STUB);
  assert.notEqual(at, -1);
  const acceptance = "### Acceptance criteria\n\n"
    + `**Slice 1: brief cache**\n\nOutcome: the brief is cached.\n\n${own(1)}1. The brief is reused.\n\n`
    + `**Slice 2: churn guard**\n\nOutcome: churn stops.\n\n${own(2)}2. A third identical round stops.\n`;
  text = text.slice(0, at) + acceptance + `### ${WORK_HEADING}\n\n- **Cache** — implement — slice 1\n- **Guard** — implement — slice 2\n` + text.slice(at + WORK_STUB.length + 1);
  writeFileSync(path, text);
  assert.equal(gdd(root, ["plan", "specify", "--plan", created.plan]).ok, true);
  return { plan: created.plan, path, idea: idea.idea_id };
}


const goalConstraints = (root, goalId) =>
  JSON.parse(read(join(root, ".gdd", "goals", goalId, "goal.json"))).constraints.map((item) => item.statement);


// verifies: B-4ef1f502, B-88a9367f, B-e8f8c220
test("a slice inherits the idea constraints it owns and the ones no slice owns, never a sibling's", (t) => {
  for (const all of [false, true]) {
    const root = workspace(t);
    const plan = ownedConstraintPlan(root, `owned constraints ${all}`);
    const results = all
      ? [emit(root, plan, ["--all", "--new-release", `owned-${all}`])]
      : [emit(root, plan, ["--slice", "1"]), emit(root, plan, ["--slice", "2"])];
    for (const result of results) assert.equal(result.ok, true, JSON.stringify(result));
    const goals = all ? results[0].goals : results.map((result) => ({ ...result, constraints_not_inherited: result.constraints_not_inherited }));
    assert.deepEqual(goalConstraints(root, goals[0].goal_id), ["Brief cache is invalidated on every plan edit", "Every write is audited"]);
    assert.deepEqual(goalConstraints(root, goals[1].goal_id), ["Churn guard stops a third identical round", "Every write is audited"]);
    assert.deepEqual(goals[0].constraints_not_inherited, [{ constraint: "Churn guard stops a third identical round", owned_by: [2] }]);
    assert.deepEqual(goals[1].constraints_not_inherited, [{ constraint: "Brief cache is invalidated on every plan edit", owned_by: [1] }]);
    const changes = all ? results[0].changes : results.flatMap((result) => result.changes);
    assert.ok(changes.includes(`!constraint "Churn guard stops a third identical round" is owned by slice 2 and was not inherited`), JSON.stringify(changes));
    // The idea keeps the stream's whole set.
    assert.equal(JSON.parse(read(join(root, ".gdd", "ideas", plan.idea, "idea.json"))).constraints.length, 3);
  }
});


// verifies: B-4ef1f502, B-88a9367f, B-e8f8c220
test("a Constraint: line that claims nothing, or claims several, refuses before any goal is created", (t) => {
  for (const [fragment, code] of [["nothing says this", "no_such_constraint"], ["e", "ambiguous_constraint"]]) {
    for (const all of [false, true]) {
      const root = workspace(t);
      const plan = ownedConstraintPlan(root, `bad claim ${code} ${all}`, { 1: ["Brief cache"], 2: [fragment] });
      const before = read(plan.path);
      const result = emit(root, plan, all ? ["--all", "--new-release", `bad-${all}`] : ["--slice", "1"]);
      assert.equal(result.code, code, JSON.stringify(result));
      assert.equal(result.details.slice, 2);
      assert.equal(result.details.fragment, fragment);
      assert.equal(read(plan.path), before);
      assert.deepEqual(readdirSync(join(root, ".gdd", "goals")), []);
    }
  }
  const root = workspace(t);
  const plan = streamPlan(root, "no idea claims", { contract: [...CONTRACT.slice(0, 4), "Constraint: anything", "", ...CONTRACT.slice(4)] });
  const result = emit(root, plan, ["--slice", "1"]);
  assert.equal(result.code, "no_such_constraint", JSON.stringify(result));
});


// verifies: B-4ef1f502
test("--constraint still replaces a slice's share outright and --without-constraint takes one out of it", (t) => {
  const root = workspace(t);
  const plan = ownedConstraintPlan(root, "owned overrides");
  const replaced = emit(root, plan, ["--slice", "1", "--constraint", "Only this one"]);
  assert.equal(replaced.ok, true, JSON.stringify(replaced));
  assert.deepEqual(goalConstraints(root, replaced.goal_id), ["Only this one"]);
  assert.equal(replaced.constraints_not_inherited, undefined);
  const declined = emit(root, plan, ["--slice", "2", "--without-constraint", "audited"]);
  assert.equal(declined.ok, true, JSON.stringify(declined));
  assert.deepEqual(goalConstraints(root, declined.goal_id), ["Churn guard stops a third identical round"]);
  const unclaimed = workspace(t);
  const open = ownedConstraintPlan(unclaimed, "owned none", {});
  const first = emit(unclaimed, open, ["--slice", "1"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(goalConstraints(unclaimed, first.goal_id).length, 3);
  assert.equal(first.constraints_not_inherited, undefined);
});


/* plan drift ---------------------------------------------------------------- */

const goalRecord = (root, goalId) => JSON.parse(read(join(root, ".gdd", "goals", goalId, "goal.json")));

const digestOf = (path) => planApprovalDigest(parsePlan(read(path)));


// verifies: B-f03835e5
test("plan emit, plan to-goal and goal start --from-plan record the plan's section digest on the goal", (t) => {
  const root = workspace(t);
  const emitted = streamPlan(root, "emitted digest");
  const before = digestOf(emitted.path);
  const first = emit(root, emitted, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  assert.equal(goalRecord(root, first.goal_id).origin.plan_digest, before);

  const converted = streamPlan(root, "converted digest", { contract: null, rows: ["- **Only part** — implement"] });
  const expected = digestOf(converted.path);
  const goal = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", converted.plan, "--outcome", "It converts.", "--success", "It converted."]);
  assert.equal(goal.ok, true, JSON.stringify(goal));
  assert.equal(goalRecord(root, goal.goal_id).origin.plan_digest, expected);

  const started = streamPlan(root, "started digest", { contract: null, rows: ["- **Only part** — implement"] });
  const direct = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--title", "Started directly", "--outcome", "It starts.", "--success", "It started.", "--from-plan", started.plan]);
  assert.equal(direct.ok, true, JSON.stringify(direct));
  assert.equal(goalRecord(root, direct.goal_id).origin.plan_digest, digestOf(started.path));
});


// verifies: B-f03835e5
test("a replacement goal retaining a plan root records the plan as it reads now", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "replaced digest", { contract: null, rows: ["- **Only part** — implement"] });
  const first = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--title", "Replaced", "--outcome", "It starts.", "--success", "It started.", "--from-plan", plan.plan]);
  const emitted = goalRecord(root, first.goal_id).origin.plan_digest;
  writeFileSync(plan.path, read(plan.path).replace("A stream in three slices.", "A stream edited before replacing."));
  const cancelled = gdd(root, ["goal", "cancel", "--goal", first.goal_id, "--reason", "replaced by a narrower goal in this fixture", "--approved-by", "Rodney Willis"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  const second = gdd(root, ["goal", "start", ...FIXTURE_NONE, "--title", "Replacement", "--outcome", "It restarts.", "--success", "It restarted.", "--supersedes", first.goal_id, "--from-plan", plan.plan]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const recorded = goalRecord(root, second.goal_id).origin.plan_digest;
  assert.notEqual(recorded, emitted);
  assert.equal(recorded, digestOf(plan.path));
  assert.equal(gdd(root, ["status", "--goal", second.goal_id]).plan_changed_after_emission, undefined);
});


// verifies: B-cb23d5ef
test("editing the plan's Concept after emission is reported by status and at close, and close still succeeds", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "edited concept");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const emitted = goalRecord(root, first.goal_id).origin.plan_digest;
  assert.equal(gdd(root, ["status", "--goal", first.goal_id]).plan_changed_after_emission, undefined);

  writeFileSync(plan.path, read(plan.path).replace("A stream in three slices.", "A stream with a different concept."));
  const report = { plan: plan.plan, emitted_digest: emitted, current_digest: digestOf(plan.path) };
  assert.notEqual(report.current_digest, emitted);
  const status = gdd(root, ["status", "--goal", first.goal_id]);
  assert.equal(status.ok, true);
  assert.deepEqual(status.plan_changed_after_emission, report);

  const closed = satisfy(root, first.goal_id);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(goalRecord(root, first.goal_id).status, "satisfied");
  assert.deepEqual(closed.plan_changed_after_emission, report);
});


// verifies: B-cb23d5ef
test("the satisfied report a person reads says the plan changed or could not be compared", (t) => {
  const root = workspace(t);
  gdd(root, ["area", "propose", "--name", "Goal lifecycle", "--slug", "goal-lifecycle"]);
  gdd(root, ["area", "confirm", "--area", "goal-lifecycle", "--approved-by", "Pat Person"]);
  const outcome = gdd(root, ["outcome", "propose", "--statement", "A reviewer sees a plan change.", "--area", "goal-lifecycle"]).outcome_id;
  gdd(root, ["outcome", "confirm", "--outcome", outcome, "--approved-by", "Pat Person"]);
  for (const [name, edit, line] of [
    ["changed", (path) => writeFileSync(path, read(path).replace("A stream in three slices.", "A different concept.")), (plan) => `Plan ${plan.plan} changed after this goal was emitted`],
    ["gone", (path) => rmSync(path), (plan) => `Plan ${plan.plan} could not be compared with what this goal was emitted from (plan_missing)`],
    ["unchanged", () => {}, () => null],
  ]) {
    const plan = streamPlan(root, `rendered ${name}`);
    const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion.", "--outcome-id", outcome]);
    assert.equal(first.ok, true, JSON.stringify(first));
    edit(plan.path);
    const closed = satisfy(root, first.goal_id, { text: true });
    assert.match(closed, /A reviewer sees a plan change/);
    const expected = line(plan);
    if (expected) assert.ok(closed.includes(expected), closed);
    else assert.equal(/changed after this goal|could not be compared/.test(closed), false, closed);
  }
});


// verifies: B-cb23d5ef
test("a second emission, a header callout and CRLF line endings do not read as a plan change", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "second slice");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  assert.match(goalRecord(root, first.goal_id).origin.plan_digest, /^sha256:[0-9a-f]{64}$/);
  const quiet = () => {
    const status = gdd(root, ["status", "--goal", first.goal_id]);
    assert.equal(status.plan_changed_after_emission, undefined, JSON.stringify(status.plan_changed_after_emission));
    assert.equal(status.plan_unavailable, undefined, JSON.stringify(status.plan_unavailable));
  };
  const beforeSecond = read(plan.path);
  const second = emit(root, plan, ["--slice", "2"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.notEqual(read(plan.path), beforeSecond);
  quiet();
  writeFileSync(plan.path, withMeta(read(plan.path), "Priority", "later"));
  quiet();
  writeFileSync(plan.path, read(plan.path).replace(/\n/g, "\r\n"));
  quiet();
  const closed = satisfy(root, first.goal_id);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.plan_changed_after_emission, undefined);
  assert.equal(closed.plan_unavailable, undefined);
});


// verifies: B-cb23d5ef
test("a plan that is gone, is not a plan or lacks a section heading reports plan_unavailable and refuses nothing", (t) => {
  const root = workspace(t);
  const edits = [
    ["missing", (path) => rmSync(path), "plan_missing"],
    ["not a plan", (path) => writeFileSync(path, "Just some notes, no title block.\n"), "not_a_plan"],
    ["no workflows", (path) => writeFileSync(path, read(path).replace("## Workflows", "## Flows")), "section_missing"],  ];
  for (const [name, edit, reason] of edits) {
    const plan = streamPlan(root, `unavailable ${name}`);
    const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
    edit(plan.path);
    const status = gdd(root, ["status", "--goal", first.goal_id]);
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(status.plan_unavailable.plan, plan.plan);
    assert.equal(status.plan_unavailable.reason, reason);
    assert.equal(status.plan_changed_after_emission, undefined);
    const closed = satisfy(root, first.goal_id);
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.deepEqual(closed.plan_unavailable, status.plan_unavailable);
  }
});


// verifies: B-cb23d5ef
test("a goal with no recorded plan digest reports nothing, whatever its plan now reads", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "predates the digest");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const goalPath = join(root, ".gdd", "goals", first.goal_id, "goal.json");
  const goal = goalRecord(root, first.goal_id);
  assert.match(goal.origin.plan_digest, /^sha256:[0-9a-f]{64}$/);
  delete goal.origin.plan_digest;
  writeFileSync(goalPath, `${JSON.stringify(goal, null, 2)}\n`);
  for (const edit of [
    () => writeFileSync(plan.path, read(plan.path).replace("A stream in three slices.", "A stream with a different concept.")),
    () => rmSync(plan.path),
  ]) {
    edit();
    const status = gdd(root, ["status", "--goal", first.goal_id]);
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(status.plan_changed_after_emission, undefined);
    assert.equal(status.plan_unavailable, undefined);
  }
});
