// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import { testShell } from "../lib/run.mjs";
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


// verifies: B-de320a62, B-34b30cc0
test("repository plan corpus keeps its section, Work, slice and delta readings", async (t) => {
  if (repoKind(fileURLToPath(new URL("../../", import.meta.url))).kind !== "process_source") {
    t.skip("judges the process source's own plans; this repository has no .gdd-source.json");
    return;
  }
  const { parseBehaviorDelta } = await import("../lib/plans.mjs");
  const directory = fileURLToPath(new URL("../../.gdd/plans/", import.meta.url));
  const files = readdirSync(directory).filter((file) => file.endsWith(".md") && !file.endsWith(".manual-tests.md"));
  const call = (fn, value) => {
    try { return JSON.parse(JSON.stringify(fn(value), (_key, item) => item instanceof Map ? [...item] : item)); }
    catch (error) { return { error: error.code ?? error.message }; }
  };
  const records = files.map((file) => {
    const source = readFileSync(join(directory, file), "utf8");
    return { file, plan: call(parsePlan, source), work: call(parseWorkList, source), slices: call(readSliceContracts, source), delta: call(parseBehaviorDelta, source) };
  });
  assert.ok(records.length > 0, "repository has plan specimens");
  for (const record of records) {
    for (const reader of ["plan", "work", "slices", "delta"]) {
      assert.equal(record[reader].error, undefined, `${record.file}: ${reader} reader failed`);
    }
  }
});


// verifies: B-5e7c89e4, B-cb5aaf7e, B-03eb1908
test("duplicate header callouts are reported by readers and refused by writers", (t) => {
  const root = workspace(t);
  const made = gdd(root, ["plan", "new", "--name", "duplicate callouts", "--concept", "A duplicate reader probe."]);
  const path = join(root, made.plan);
  const original = readFileSync(path, "utf8");
  for (const [key, value] of [
    ["Goals", "GOAL-2026-10-one"], ["Status", "Planning"],
    ["Approved", "2026-10-01T00:00:00Z v1 sha256:abc"],
    ["Approved-by", "Reader"], ["Disposition", "Parked"],
    ["Slice 2", "deferred — waiting for another delivery"],
  ]) {
    const text = original.replace(/^(> Status: .*)$/m, `$1\n> ${key}: ${value}\n> ${key.toLowerCase()}: ${value}`);
    writeFileSync(path, text);
    const parsed = parsePlan(text);
    assert.equal(parsed.calloutProblems?.[0].key, key.toLowerCase());
    assert.equal(parsed.calloutProblems?.[0].lines.length, 2);
    const detail = gdd(root, ["plans", "--plan", made.plan]);
    assert.ok(detail.slices.problems.some((problem) => problem.key === key.toLowerCase()));
    assert.throws(() => withMeta(text, "Goals", "GOAL-2026-10-two"), { code: "plan_callout_duplicate" });
    assert.throws(() => withoutMeta(text, key), { code: "plan_callout_duplicate" });
    assert.equal(readFileSync(path, "utf8"), text);
  }
  writeFileSync(path, original);
  assert.equal(parsePlan(original).calloutProblems, undefined);
  assert.equal(gdd(root, ["plans", "--plan", made.plan]).slices.problems.length, 0);
});


// verifies: B-5e7c89e4, B-cb5aaf7e, B-03eb1908
test("visible indented header callouts participate in duplicate checking before any writer changes the plan", (t) => {
  const root = workspace(t);
  const made = gdd(root, ["plan", "new", "--name", "indented duplicate callouts", "--concept", "An indented duplicate reader probe."]);
  const path = join(root, made.plan);
  const original = readFileSync(path, "utf8");
  for (const indent of [" ", "  ", "   ", "    ", "\t"]) {
    for (const [key, first, second] of [
      ["Status", "Planning", "Closed"], ["Priority", "now", "later"],
      ["Approved-by", "Reader", "Other reader"],
      ["Slice 2", "deferred — waiting for delivery", "dropped — conflicting decision"],
    ]) {
      const text = original.replace(/^> Status: .*$/m,
        `${key === "Status" ? "" : "> Status: Planning\n"}> ${key}: ${first}\n${indent}> ${key.toLowerCase()}: ${second}`);
      writeFileSync(path, text);
      const parsed = parsePlan(text);
      const firstIndex = text.split("\n").findIndex((line) => line === `> ${key}: ${first}`);
      assert.deepEqual(parsed.calloutProblems?.map((problem) => ({ key: problem.key, lines: problem.lines })),
        [{ key: key.toLowerCase(), lines: [firstIndex + 1, firstIndex + 2] }], `${JSON.stringify(indent)} ${key}`);
      const detail = gdd(root, ["plans", "--plan", made.plan]);
      assert.ok(detail.slices.problems.some((problem) => problem.key === key.toLowerCase()));
      assert.throws(() => withMeta(text, "Goals", "GOAL-2026-10-two"), { code: "plan_callout_duplicate" });
      assert.throws(() => withoutMeta(text, key), { code: "plan_callout_duplicate" });
      assert.throws(() => withSliceLine(text, parsed, 1, "deferred — waiting for delivery"), { code: "plan_callout_duplicate" });
      const dropped = gdd(root, ["plan", "drop", "--plan", made.plan, "--reason", "Conflicting metadata must refuse before writing"]);
      assert.equal(dropped.code, "plan_callout_duplicate", JSON.stringify(dropped));
      assert.equal(readFileSync(path, "utf8"), text);
    }
  }
  const unique = original.replace(/^> Status:/m, "   > Status:");
  assert.equal(parsePlan(unique).status, "Planning");
  assert.equal(parsePlan(unique).calloutProblems, undefined);
  assert.equal(parsePlan(withMeta(unique, "Status", "Specifying")).status, "Specifying");
  assert.equal(parsePlan(withoutMeta(unique, "Status")).status, null);
  const unknown = original.replace(/^> Status: .*$/m, "$&\n   > 123: unrecognized\n   ordinary prose");
  assert.equal(parsePlan(unknown).calloutProblems, undefined);
  assert.equal(withoutMeta(unknown, "123"), unknown);
});


// verifies: B-cb5aaf7e, B-03eb1908, B-5e7c89e4
test("blank-separated indented header examples stay inert for readers and writers", () => {
  for (const indent of ["    ", "\t"]) {
    for (const ending of ["\n", "\r\n"]) {
      const examples = [
        `${indent}> Status: Closed`, `${indent}> Disposition: Parked`,
        `${indent}> Priority: later`, `${indent}> Resolves: B-aaaaaaaa`,
        `${indent}> Approved-by: Example`, `${indent}> Slice 2: unrecognized`,
        `${indent}<!-- literal sample comment`,
      ].join(ending);
      const source = ["Plan: examples", "==============", "", "> Status: Planning", "",
        "Metadata examples:", "", examples, "", "> Priority: now", "",
        "## Concept", "Written concept.", "## Workflows", "Written workflows.",
        "## Specifications", "Written specifications."].join(ending);
      const parsed = parsePlan(source);
      assert.equal(parsed.status, "Planning");
      assert.equal(parsed.disposition, null);
      assert.equal(parsed.priority, "now");
      assert.deepEqual(parsed.resolves, []);
      assert.equal(parsed.approvedBy, null);
      assert.equal(parsed.calloutProblems, undefined);
      assert.ok(Object.values(parsed.sections).every((section) => section.present && section.drafted));
      assert.deepEqual(readSliceLedger(source, parsed).problems, []);
      const changed = withMeta(source, "Approved-by", "Actual reader");
      assert.ok(changed.includes(examples));
      assert.equal(parsePlan(changed).approvedBy, "Actual reader");
      const replaced = withMeta(source, "Status", "Specifying");
      assert.ok(replaced.includes(examples));
      assert.equal(parsePlan(replaced).status, "Specifying");
      assert.equal(withoutMeta(source, "Approved-by"), source);
      const removed = withoutMeta(source, "Status");
      assert.ok(removed.includes(examples));
      assert.equal(parsePlan(removed).status, null);
    }
  }
});


// verifies: B-cb5aaf7e, B-a5fb4bc7, B-03eb1908
test("plans and plan approve preserve blank-separated indented metadata examples", (t) => {
  const root = workspace(t);
  const made = gdd(root, ["plan", "new", "--name", "metadata examples", "--concept", "Written concept."]);
  assert.equal(made.ok, true, JSON.stringify(made));
  const path = join(root, made.plan);
  const original = readFileSync(path, "utf8");
  const baseline = gdd(root, ["plans", "--plan", made.plan]);
  for (const indent of ["    ", "\t"]) {
    const examples = ["", "Metadata examples:", "", `${indent}> Disposition: Parked`,
      `${indent}> Priority: later`, `${indent}> Resolves: B-aaaaaaaa`,
      `${indent}> Approved-by: Example`, ""].join("\n");
    const source = original.slice(0, original.indexOf("## Concept")) + examples +
      "\n## Concept\nWritten concept.\n\n## Workflows\nWritten workflows.\n\n## Specifications\nWritten specifications.\n";
    writeFileSync(path, source);
    const detail = gdd(root, ["plans", "--plan", made.plan]);
    assert.equal(detail.ok, true, JSON.stringify(detail));
    assert.equal(detail.disposition, null);
    assert.deepEqual(detail.priority, baseline.priority);
    assert.deepEqual(detail.resolves, baseline.resolves);
    const approved = gdd(root, ["plan", "approve", "--plan", made.plan, "--approved-by", "tester"]);
    assert.equal(approved.ok, true, JSON.stringify(approved));
    const written = readFileSync(path, "utf8");
    assert.ok(written.includes(examples));
    assert.equal(parsePlan(written).approvedBy, "tester");
    assert.equal(planApprovalState(parsePlan(written)).state, "current");
  }
});


// verifies: B-8430366d
test("each emitted slice inherits only path-reaching plan promises", (t) => {
  const root = workspace(t);
  const a = scopedBehavior(root, "Fixture behavior A stays true.", "lib/a.mjs");
  const b = scopedBehavior(root, "Fixture behavior B stays true.", "lib/b.mjs");
  const directory = scopedBehavior(root, "Fixture directory behavior stays true.", "lib/");
  const glob = scopedBehavior(root, "Fixture glob behavior stays true.", "lib/**");
  const retired = scopedBehavior(root, "Fixture behavior B is replaced.", "lib/b.mjs");
  const plan = streamPlan(root, "path promises", { rows: [
    "- **First** — implement — lib/b.mjs — slice 1",
    "- **Second** — implement — lib/a.mjs — slice 2",
    "- **Third** — implement — lib/** — slice 3",
  ] });
  const specified = gdd(root, ["plan", "specify", "--plan", plan.plan,
    "--preserves", a, "--preserves", b, "--preserves", directory, "--preserves", glob, "--retires", retired]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  const second = emit(root, plan, ["--slice", "2"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const goal = JSON.parse(read(join(root, ".gdd", "goals", second.goal_id, "goal.json")));
  assert.deepEqual(goal.constraints.map((item) => item.behavior_id), [a, directory, glob]);
  assert.deepEqual(goal.retires || [], []);
  assert.deepEqual(second.not_inherited, [
    { callout: "preserves", behavior_id: b, reason: "outside slice paths" },
    { callout: "retires", behavior_id: retired, reason: "outside slice paths" },
  ]);
  assert.ok(second.changes.some((line) => line.includes(`!preserves ${b} outside slice paths`)));
  const third = emit(root, plan, ["--slice", "3"]);
  assert.equal(third.ok, true, JSON.stringify(third));
  const thirdGoal = JSON.parse(read(join(root, ".gdd", "goals", third.goal_id, "goal.json")));
  assert.ok(thirdGoal.constraints.some((item) => item.behavior_id === a));
});


// verifies: B-8430366d
test("overlapping glob prefixes retain promises for one slice and --all", (t) => {
  for (const all of [false, true]) {
    const root = workspace(t);
    const keep = scopedBehavior(root, `Overlapping keep ${all}.`, "lib/*.mjs");
    const replace = scopedBehavior(root, `Overlapping replace ${all}.`, "lib/**/a.mjs");
    const plan = streamPlan(root, `overlapping paths ${all}`, { rows: [
      "- **First** — implement — lib/a.* — slice 1",
      "- **Second** — implement — other/b.mjs — slice 2",
    ] });
    assert.equal(gdd(root, ["plan", "specify", "--plan", plan.plan, "--preserves", keep, "--retires", replace]).ok, true);
    const result = emit(root, plan, all ? ["--all", "--new-release", `overlap-${all}`] : ["--slice", "1"]);
    assert.equal(result.ok, true, JSON.stringify(result));
    const ids = all ? result.goals.map((entry) => entry.goal_id) : [result.goal_id];
    const first = JSON.parse(read(join(root, ".gdd", "goals", ids[0], "goal.json")));
    assert.deepEqual(first.constraints.map((item) => item.behavior_id), [keep]);
    assert.deepEqual(first.retires, [replace]);
    if (all) {
      const second = JSON.parse(read(join(root, ".gdd", "goals", ids[1], "goal.json")));
      assert.deepEqual(second.constraints, []);
      assert.deepEqual(second.retires || [], []);
    }
  }
});


// verifies: B-8430366d
test("an unreadable callout behavior refuses emission without creating a goal", (t) => {
  for (const callout of ["preserves", "retires"]) {
    const root = workspace(t);
    const id = scopedBehavior(root, `Unreadable ${callout} fixture.`, "lib/a.mjs");
    const plan = streamPlan(root, `unreadable ${callout}`, { rows: ["- **First** — implement — lib/a.mjs — slice 1"] });
    assert.equal(gdd(root, ["plan", "specify", "--plan", plan.plan, `--${callout}`, id]).ok, true);
    const before = read(plan.path);
    writeFileSync(join(root, ".gdd", "behaviors", `${id}.json`), "{broken json");
    const result = emit(root, plan, ["--slice", "1"]);
    assert.equal(result.ok, false);
    assert.equal(result.code, "behavior_state_unreadable");
    assert.match(JSON.stringify(result), new RegExp(id));
    assert.equal(read(plan.path), before);
    assert.deepEqual(readdirSync(join(root, ".gdd", "goals")), []);
  }
});


// verifies: B-8430366d
test("pathless slices keep all promises and an explicit preserve overrides narrowing", (t) => {
  const root = workspace(t);
  const a = scopedBehavior(root, "Pathless fixture A remains true.", "lib/a.mjs");
  const b = scopedBehavior(root, "Pathless fixture B remains true.", "lib/b.mjs");
  const plan = streamPlan(root, "pathless promises", { rows: [
    "- **First** — implement — slice 1",
    "- **Second** — implement — lib/a.mjs — slice 2",
  ] });
  assert.equal(gdd(root, ["plan", "specify", "--plan", plan.plan, "--preserves", a, "--preserves", b]).ok, true);
  const first = emit(root, plan, ["--slice", "1"]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(first.narrowing, { state: "skipped", reason: "no work paths" });
  assert.deepEqual(first.not_inherited, []);
  const firstGoal = JSON.parse(read(join(root, ".gdd", "goals", first.goal_id, "goal.json")));
  assert.deepEqual(firstGoal.constraints.map((item) => item.behavior_id), [a, b]);
  const second = emit(root, plan, ["--slice", "2", "--preserves", b]);
  assert.equal(second.ok, true, JSON.stringify(second));
  const secondGoal = JSON.parse(read(join(root, ".gdd", "goals", second.goal_id, "goal.json")));
  assert.deepEqual(secondGoal.constraints.map((item) => item.behavior_id), [b]);
  assert.deepEqual(second.not_inherited, []);
});


// verifies: B-cb5aaf7e, B-5e7c89e4
test("a callout ending in a spanning comment is read and rewritten in place without losing the comment", () => {
  const source = ["Plan: Callouts", "===", "", "> Status: Specifying", "> Goals: GOAL-old <!-- revisit", "the plan later -->", "", "## Concept", "", "Drafted."].join("\n");
  assert.deepEqual(parsePlan(source).goals, ["GOAL-old"]);
  const changed = withMeta(source, "Goals", "GOAL-new");
  assert.match(changed, /^> Goals: GOAL-new <!-- revisit$/m);
  assert.match(changed, /^the plan later -->$/m);
  assert.equal(changed.split("> Goals:").length, 2);
  assert.deepEqual(parsePlan(changed).goals, ["GOAL-new"]);
});


// verifies: B-cb5aaf7e, B-5e7c89e4
test("callout writers share the reader's key spelling and complete comment spans", () => {
  const base = ["Plan: Callouts", "===", "", "> Status: Specifying", "", "## Concept", "Drafted."].join("\n");
  for (const callout of ["> goals: GOAL-old", "> Goals:<!-- c -->GOAL-old"]) {
    const source = base.replace("> Status: Specifying", `> Status: Specifying\n${callout}`);
    const changed = withMeta(source, "Goals", "NEW");
    assert.deepEqual(parsePlan(changed).goals, ["NEW"]);
    assert.equal(changed.split(/> goals:/i).length, 2);
  }
  const spanning = base.replace("> Status: Specifying", "> Status: Specifying\n> Goals: GOAL-old <!-- keep\ncomment -->");
  const approved = "2026-10-05T12:00:00Z v1 sha256:abc";
  const changed = withMeta(spanning, "Approved", approved);
  assert.equal(parsePlan(changed).approved, approved);
  assert.match(changed, /comment -->\n> Approved:/);
});


// verifies: B-cb5aaf7e, B-5e7c89e4
test("Goals, Slice and Approved insertions stay visible after a spanning Status comment", () => {
  const source = ["Plan: Callouts", "===", "", "> Status: Specifying <!-- keep", "comment -->", "", "## Concept", "", "Drafted."].join("\n");
  let changed = withMeta(source, "Goals", "GOAL-2026-10-review");
  changed = withSliceLine(changed, parsePlan(changed), 2, "deferred — Waiting for the next delivery window");
  changed = withMeta(changed, "Approved", "2026-10-05T12:00:00Z v1 sha256:abc");
  const parsed = parsePlan(changed);
  assert.deepEqual(parsed.goals, ["GOAL-2026-10-review"]);
  assert.equal(readSliceLedger(changed, parsed).explicit, true);
  assert.equal(parsed.approved, "2026-10-05T12:00:00Z v1 sha256:abc");
  assert.match(changed, /comment -->\n> /);
});


// verifies: B-cb5aaf7e, B-5e7c89e4
test("a comment between callouts remains whole when a new line is inserted", () => {
  const source = ["Plan: Callouts", "===", "", "> Status: Specifying", "<!-- keep", "> Goals: example", "-->", "> Goals: GOAL-2026-10-real", "", "## Concept", "", "Drafted."].join("\n");
  const changed = withSliceLine(source, parsePlan(source), 1, "deferred — Waiting for the next delivery window");
  const parsed = parsePlan(changed);
  assert.deepEqual(parsed.goals, ["GOAL-2026-10-real"]);
  assert.equal(readSliceLedger(changed, parsed).explicit, true);
  assert.match(changed, /<!-- keep\n> Goals: example\n-->/);
});


// verifies: B-cb5aaf7e, B-5e7c89e4
test("a blank inside a separate header comment does not hide inserted callouts", () => {
  const source = ["Plan: Callouts", "===", "", "> Status: Specifying", "<!-- keep", "", "comment -->", "", "## Concept", "Drafted."].join("\n");
  let changed = withMeta(source, "Goals", "GOAL-new");
  changed = withMeta(changed, "Approved", "2026-10-05T12:00:00Z v1 sha256:abc");
  changed = withSliceLine(changed, parsePlan(changed), 2, "deferred — Waiting for the next delivery window");
  const parsed = parsePlan(changed);
  assert.deepEqual(parsed.goals, ["GOAL-new"]);
  assert.equal(parsed.approved, "2026-10-05T12:00:00Z v1 sha256:abc");
  assert.equal(readSliceLedger(changed, parsed).explicit, true);
  assert.ok(changed.includes("<!-- keep\n\ncomment -->"));
  assert.equal(changed.split("\n").filter((line) => line.startsWith("> Goals:")).length, 1);
});


// verifies: B-cb5aaf7e, B-5e7c89e4
test("callout replacements discard visible text after comments and treat code markers as text", () => {
  const source = ["Plan: Callouts", "===", "", "> Status: Specifying", "> Goals: GOAL-a <!-- n -->, GOAL-b", "> Slice 2: deferred — old <!-- revisit --> reason", "", "## Concept", "Drafted."].join("\n");
  let changed = withMeta(source, "Goals", "NEW");
  changed = withSliceLine(changed, parsePlan(changed), 2, "dropped — new reason");
  assert.match(changed, /^> Goals: NEW <!-- n -->$/m);
  assert.match(changed, /^> Slice 2: dropped — new reason <!-- revisit -->$/m);
  assert.doesNotMatch(changed, /GOAL-b|old .* reason/);
  const code = source.replace("GOAL-a <!-- n -->, GOAL-b", "GOAL-a `<!--` GOAL-b");
  assert.match(withMeta(code, "Goals", "NEW"), /^> Goals: NEW$/m);
});


// verifies: B-5e7c89e4
test("slice replacement keeps trailing comments and CRLF line endings", () => {
  const source = ["Plan: Callouts", "===", "", "> Status: Specifying", "> Slice 2: deferred — twenty characters of waiting <!-- revisit -->", "", "## Concept", "", "Drafted."].join("\r\n");
  const changed = withSliceLine(source, parsePlan(source), 2, "dropped — twenty characters of waiting");
  assert.match(changed, /> Slice 2: dropped — twenty characters of waiting <!-- revisit -->/);
  assert.ok(changed.includes("<!-- revisit -->\r\n"));
  assert.equal(changed.replace(/\r\n/g, "").includes("\n"), false);
  assert.equal(changed.replace(/\r\n/g, "").includes("\r"), false);
});


// verifies: B-cb5aaf7e, B-5e7c89e4
test("callout writers edit whole comment spans in source coordinates", () => {
  const source = ["Plan: Callouts", "===", "", "> Status: Specifying", "> Goals: GOAL-a <!-- note", "continues -->, GOAL-b", "> Slice 2: deferred — old <!-- revisit -->", "", "## Concept", "Drafted."].join("\r\n");
  const changed = withMeta(source, "Goals", "NEW");
  assert.deepEqual(parsePlan(changed).goals, ["NEW"]);
  assert.match(changed, /<!-- note\r\ncontinues -->/);
  assert.doesNotMatch(changed, /GOAL-b/);
  const dropped = withSliceLine(changed, parsePlan(changed), 2, "dropped — new");
  assert.match(dropped, /> Slice 2: dropped — new <!-- revisit -->/);
  assert.equal(dropped.replace(/\r\n/g, "").includes("\n"), false);
  const tabbed = source.replace("> Goals: GOAL-a <!-- note", "> Goals: GOAL-a\t<!-- note").replace("continues -->, GOAL-b", "continues -->\tGOAL-b");
  const tabbedChanged = withMeta(tabbed, "Goals", "NEW");
  assert.deepEqual(parsePlan(tabbedChanged).goals, ["NEW"]);
  assert.match(tabbedChanged, /<!-- note\r\ncontinues -->/);
  const disposition = source.replace("> Goals: GOAL-a <!-- note\r\ncontinues -->, GOAL-b", "> Disposition: Parked <!-- n\r\n-->");
  assert.doesNotMatch(withoutMeta(disposition, "Disposition"), /Parked|<!-- n|^-->$/m);
});


// verifies: B-5e7c89e4, B-c90c9fc0
test("an emitted slice naming no stored goal is a ledger problem in plans and next", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "orphan emitted slice");
  writeFileSync(plan.path, withSliceLine(read(plan.path), parsePlan(read(plan.path)), 1, "emitted GOAL-2026-10-absent"));
  const active = streamPlan(root, "active companion");
  const first = emit(root, active, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const listed = gdd(root, ["plans", "--plan", plan.file]);
  const next = gdd(root, ["next", "--goal", first.goal_id]);
  assert.ok(listed.slices.problems.some((problem) => problem.text === "GOAL-2026-10-absent"));
  assert.deepEqual(next.plan_slices_unreadable?.[0]?.problems, listed.slices.problems);
});


// verifies: B-5e7c89e4, B-09c5907e
test("plan emit preserves a CRLF plan while stamping Work and writing callouts", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "crlf emitted slice");
  writeFileSync(plan.path, read(plan.path).replace(/\n/g, "\r\n"));
  const result = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const changed = read(plan.path);
  assert.equal(changed.replace(/\r\n/g, "").includes("\n"), false);
  assert.equal(changed.replace(/\r\n/g, "").includes("\r"), false);
});


// verifies: B-a5fb4bc7
test("an approval reports digest version separately from edited text", () => {
  const source = ["Plan: Approval", "===", "", "> Status: Specifying", "> Approved-by: Rodney Willis", "> Approved: 2026-10-05T12:00:00Z v0 sha256:abc", "", "## Concept", "", "Drafted.", "", "## Workflows", "", "Drafted.", "", "## Specifications", "", "Drafted."].join("\n");
  assert.deepEqual(planApprovalState(parsePlan(source)), { state: "stale", approved_by: "Rodney Willis", approved_at: "2026-10-05T12:00:00Z", reason: "digest version" });
});


// verifies: B-09c5907e, B-88a9367f, B-5e7c89e4
test("plan emit --slice N mints that slice's rows and the unsliced ones, reads its contract from the plan, and records the ledger", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "ledger stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.slice, 1);
  assert.deepEqual(titles(first), ["First part", "Shared docs"]);
  const second = emit(root, plan, ["--slice", "2"]);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.slice, 2);
  assert.deepEqual(titles(second), ["Second part", "Second part tests"]);
  const goal = JSON.parse(read(join(root, ".gdd", "goals", second.goal_id, "goal.json")));
  assert.equal(goal.outcome, "the second part is observable.");
  assert.equal(goal.title, "Ledger Stream: the second part");
  const criteria = goal.success.map((item) => item.statement);
  assert.deepEqual(criteria, [
    "The second part answers when asked twice:; once with a flag;; nested under it;; once without.",
    "The second part stays quiet.",
  ]);
  assert.deepEqual(sliceLines(plan.path), [`> Slice 1: emitted ${first.goal_id}`, `> Slice 2: emitted ${second.goal_id}`]);
  assert.deepEqual(second.plan_slices_pending[0].pending, [{ slice: 3, state: "unemitted", work_rows: 1 }]);
});


// verifies: B-09c5907e, B-f03835e5
test("a bare plan emit on an unsliced plan mints the same rows and the same Goals callout as before", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "unsliced", { rows: ["- **Only row** — implement"], contract: null });
  const first = emit(root, plan, ["--outcome", "The only row is done.", "--success", "One criterion."]);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.deepEqual(titles(first), ["Only row"]);
  const second = emit(root, plan, ["--title", "Again", "--outcome", "Nothing new is done.", "--success", "Two criterion."]);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(titles(second), []);
  assert.match(read(plan.path), new RegExp(`^> Goals: ${first.goal_id}, ${second.goal_id}$`, "m"));
  assert.equal(second.plan_slices_pending, undefined);
});


// verifies: B-7c5aa89b, B-5e7c89e4
test("plan slice defers, drops and undrops with a reason, writing only the slice line", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "decided stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const approvalBefore = gdd(root, ["plans", "--plan", plan.plan]).approval;
  const before = read(plan.path);
  const deferred = gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "waits on slice 2's usage ledger"]);
  assert.equal(deferred.ok, true, JSON.stringify(deferred));
  const after = read(plan.path);
  assert.deepEqual(after.split("\n").filter((line) => !before.split("\n").includes(line)), ["> Slice 3: deferred — waits on slice 2's usage ledger"]);
  assert.equal(after.split("\n").length, before.split("\n").length + 1);
  assert.deepEqual(gdd(root, ["plans", "--plan", plan.plan]).approval, approvalBefore);
  // A replay with the same reason writes nothing.
  const again = gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "waits on slice 2's usage ledger"]);
  assert.equal(again.replayed, true);
  assert.equal(read(plan.path), after);

  const dropped = gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "3", "--reason", "superseded by another release"]);
  assert.equal(dropped.ok, true, JSON.stringify(dropped));
  assert.ok(sliceLines(plan.path).includes("> Slice 3: dropped — superseded by another release"));
  assert.equal(emit(root, plan, ["--slice", "3"]).code, "slice_dropped");
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "twenty characters ok"]).code, "slice_dropped");

  const undropped = gdd(root, ["plan", "slice", "--plan", plan.file, "--undrop", "3", "--reason", "needed after all for audit"], { actor: "Rodney Willis" });
  assert.equal(undropped.ok, true, JSON.stringify(undropped));
  assert.ok(sliceLines(plan.path).includes("> Slice 3: deferred — needed after all for audit (undropped by Rodney Willis on 2026-10-01)"));
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--undrop", "3", "--reason", "needed after all for audit"]).code, "slice_not_dropped");
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "1", "--reason", "twenty characters ok"]).code, "slice_emitted");
  assert.ok(first.ok);
});


// verifies: B-7c5aa89b, B-09c5907e
test("plan slice refuses a short reason, a line break, two verbs, and an unknown slice", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "refusing stream");
  emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  for (const verb of ["--defer", "--drop"]) {
    const short = gdd(root, ["plan", "slice", "--plan", plan.file, verb, "3", "--reason", "nineteen characters"]);
    assert.equal(short.code, "slice_reason_unjustified");
    assert.equal(short.details.minimum, 20);
  }
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "2", "--reason", "twenty characters ok"]);
  const shortUndrop = gdd(root, ["plan", "slice", "--plan", plan.file, "--undrop", "2", "--reason", "nineteen characters"]);
  assert.equal(shortUndrop.code, "slice_reason_unjustified");
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "twenty characters ok"]).ok, true);
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--drop", "3", "--reason", "twenty characters ok"]).code, "invalid_value");
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "twenty characters\nok"]).code, "invalid_value");
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "9", "--reason", "twenty characters ok"]).code, "slice_unknown");
  assert.equal(emit(root, plan, ["--slice", "9"]).code, "slice_unknown");
  assert.equal(emit(root, plan, ["--slice", "1"]).code, "slice_emitted");
  assert.equal(emit(root, plan, ["--slice", "0"]).code, "invalid_value");
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--reason", "twenty characters ok"]).code, "missing_argument");
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3"]).code, "missing_argument");
});


// verifies: B-b8add536, B-5e7c89e4, B-32eec546, B-c90c9fc0
test("a cancelled slice's goal is annotated and its slice reads pending until emitted again", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "cancelled stream");
  emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const second = emit(root, plan, ["--slice", "2"]);
  const cancelled = gdd(root, ["goal", "cancel", "--goal", second.goal_id, "--approved-by", "Rodney Willis", "--reason", "fixture"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.ok(sliceLines(plan.path).includes(`> Slice 2: emitted ${second.goal_id} (cancelled)`));
  const pending = gdd(root, ["plans"]).plans.find((row) => row.plan === plan.plan).slices.pending;
  assert.deepEqual(pending[0], { slice: 2, state: "unemitted", cancelled_goal: second.goal_id, work_rows: 0 });
  const next = gdd(root, ["next", "--goal", second.goal_id]);
  assert.equal(next.action, "emit_plan_slice");
  assert.equal(next.plan_slices_pending[0].pending[0].cancelled_goal, second.goal_id);
  // A goal id is never suffixed to dodge a collision (mintUnusedId), so the re-emit names itself.
  const again = emit(root, plan, ["--slice", "2", "--slug", "second-part-again", "--outcome", "The second part is done again.", "--success", "Again criterion."]);
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.ok(sliceLines(plan.path).includes(`> Slice 2: emitted ${again.goal_id}`));
  assert.equal(sliceLines(plan.path).some((line) => line.includes(second.goal_id)), false);

  // A legacy line cancelled before the annotation existed reads pending too.
  const text = read(plan.path).replace(`> Slice 2: emitted ${again.goal_id}`, `> Slice 2: emitted ${second.goal_id}`);
  const ledger = readSliceLedger(text, parsePlan(text), { goalStatus: (id) => (id === second.goal_id ? "cancelled" : "active") });
  assert.equal(ledger.slices.find((entry) => entry.slice === 2).state, "unemitted");
});


// verifies: B-5e7c89e4, B-7c5aa89b, B-09c5907e, B-c90c9fc0
test("an unreadable ledger refuses every writer and is reported, not guessed, by readers", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "unreadable stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  writeFileSync(plan.path, read(plan.path).replace(/^(> Slice 1: .*)$/m, "$1\n> Slice 2: maybe later"));
  const line = read(plan.path).split("\n").indexOf("> Slice 2: maybe later") + 1;
  for (const result of [
    gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "twenty characters ok"]),
    emit(root, plan, ["--slice", "3"]),
  ]) {
    assert.equal(result.code, "slice_ledger_unreadable");
    assert.equal(result.details.problems[0].line, line);
  }
  const next = gdd(root, ["next", "--goal", first.goal_id]);
  assert.equal(next.ok, true);
  assert.equal(next.plan_slices_unreadable[0].plan, plan.plan);
  assert.equal(next.plan_slices_pending, undefined);
});


// verifies: B-c90c9fc0, B-5e7c89e4
test("next answers emit_plan_slice with no goal selected, never for a deferred slice, and rides beside a goal's own action", (t) => {
  const root = workspace(t);
  const quiet = streamPlan(root, "never emitted");
  const plan = streamPlan(root, "next stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  writeFileSync(join(root, ".gdd", "context.json"), JSON.stringify({ schema_version: "1.0", active_goal: null }));
  const next = gdd(root, ["next"]);
  assert.equal(next.ok, true, JSON.stringify(next));
  assert.equal(next.action, "emit_plan_slice");
  assert.equal(next.slice, 2);
  assert.equal(next.goal_id, null);
  assert.equal(next.human_authorization_required, true);
  assert.deepEqual(next.plan_slices_pending.map((entry) => entry.plan), [plan.plan], "a plan that emitted nothing is never listed");
  assert.deepEqual(next.plan_slices_pending[0].pending.map((entry) => entry.slice), [2, 3]);
  assert.deepEqual(Object.keys(next.commands), ["emit", "defer", "drop"]);
  assert.ok(quiet.plan);

  const own = gdd(root, ["next", "--goal", first.goal_id]);
  assert.notEqual(own.action, "emit_plan_slice");
  assert.deepEqual(own.plan_slices_pending[0].pending.map((entry) => entry.slice), [2, 3]);

  gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "2", "--reason", "twenty characters ok"]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "twenty characters ok"]);
  const deferred = gdd(root, ["next"]);
  assert.equal(deferred.code, "no_active_goal");
  assert.deepEqual(deferred.details.plan_slices_pending[0].pending.map((entry) => entry.state), ["deferred", "deferred"]);

  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "2", "--reason", "twenty characters ok"]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "3", "--reason", "twenty characters ok"]);
  assert.equal(gdd(root, ["next"]).code, "no_active_goal");
  assert.equal(gdd(root, ["next", "--goal", first.goal_id]).plan_slices_pending, undefined);
});


// verifies: B-5e7c89e4, B-32eec546
test("a terminal or dispositioned plan never has pending slices", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "closing stream");
  emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const live = read(plan.path);
  assert.equal(readSliceLedger(live, parsePlan(live)).contributes, true);
  for (const dead of [
    live.replace(/^(> Status: .*)$/m, "$1\n> Disposition: Parked"),
    live.replace(/^(> Status: .*)$/m, "$1\n> Disposition: Dropped"),
    live.replace(/^> Status: .*$/m, "> Status: Converted"),
    live.replace(/^> Status: .*$/m, "> Status: Closed"),
  ]) assert.equal(readSliceLedger(dead, parsePlan(dead)).contributes, false);
  const other = streamPlan(root, "dropped stream");
  emit(root, other, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  assert.equal(gdd(root, ["plans", "--plan", other.plan]).slices.pending.length, 2);
  const dropped = gdd(root, ["plan", "drop", "--plan", other.plan, "--reason", "fixture drops the plan"]);
  assert.equal(dropped.ok, true, JSON.stringify(dropped));
  assert.deepEqual(gdd(root, ["plans", "--plan", other.plan]).slices.pending, []);
  const closed = gdd(root, ["plan", "close", "--plan", plan.plan]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(gdd(root, ["plans", "--plan", plan.plan]).slices.pending, []);
});


// verifies: B-9027953f, B-67003c84
test("goal close and goal accept carry the reminder and the Before you accept entry until every slice is settled", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "reminding stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "waits on slice 2's usage ledger"]);
  const closed = satisfy(root, first.goal_id);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const sentence = `Plan ${plan.plan} still has slices 2, 3 not emitted (slice 3 deferred: waits on slice 2's usage ledger)`;
  assert.equal(closed.reminder, sentence);
  assert.equal(closed.plan_slices_pending[0].plan, plan.plan);
  assert.ok(closed.before_you_accept.text.includes(`Plans with slices not emitted (1):\n- Reminding Stream (${plan.plan}); pending slices: the second part (2) in Reminding Stream (${plan.plan}); the third part (3) in Reminding Stream (${plan.plan}): ${sentence}`), closed.before_you_accept.text);
  const digest = closed.before_you_accept.digest;

  gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "2", "--reason", "twenty characters ok"]);
  const stale = gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Rodney Willis", "--reviewed", digest]);
  assert.equal(stale.code, "review_stale");
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "2", "--reason", "twenty characters ok"]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "3", "--reason", "twenty characters ok"]);
  const fresh = gdd(root, ["status", "--goal", first.goal_id]).before_you_accept;
  assert.equal(fresh.entries.some((entry) => entry.kind === "plan_slices"), false);
  const accepted = gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Rodney Willis", "--reviewed", fresh.digest]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.reminder, undefined);
  assert.equal(accepted.plan_slices_pending, undefined);
});


// verifies: B-9027953f, B-67003c84, B-c90c9fc0
test("goal accept succeeds against the digest taken at close while the ledger is unchanged", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "accepting stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const closed = satisfy(root, first.goal_id);
  assert.equal(closed.reminder, `Plan ${plan.plan} still has slices 2, 3 not emitted`);
  const accepted = gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Rodney Willis", "--reviewed", closed.before_you_accept.digest]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.reminder, closed.reminder);
  const next = gdd(root, ["next", "--goal", first.goal_id]);
  assert.equal(next.action, "emit_plan_slice");
  emit(root, plan, ["--slice", "2"]);
  emit(root, plan, ["--slice", "3"]);
  const settled = gdd(root, ["next", "--goal", first.goal_id]);
  assert.equal(settled.action, "none");
  assert.equal(settled.plan_slices_pending, undefined);
});


// verifies: B-88a9367f
test("the acceptance-criteria reader keeps every line or refuses", () => {
  const doc = (lines) => ["## Specifications", "", "### Acceptance criteria", "", ...lines, "", "### Work", ""].join("\n");
  const read2 = readSliceContracts(doc(CONTRACT));
  assert.deepEqual(read2.problems, []);
  assert.deepEqual(read2.groups.get(2).success, [
    "The second part answers when asked twice:; once with a flag;; nested under it;; once without.",
    "The second part stays quiet.",
  ]);
  for (const stray of [
    ["**Slice 1: a**", "Outcome: x", "1. y", "", "Stray prose."],
    ["**Slice 1: a**", "Outcome: x", "Outcome: z", "1. y"],
    ["**Slice 1: a**", "Outcome: x", "  wrapped outcome", "1. y"],
    ["Prose before any group.", "**Slice 1: a**", "Outcome: x", "1. y"],
    ["**Slice 1: a**", "Outcome: x", "1. y", "**Slice 1: again**", "Outcome: x", "1. y"],
    ["**Slice 1: a**", "Outcome:", "1. y"],
    ["**Slice 1: a**", "Outcome: x", "1. "],
  ]) {
    const result = readSliceContracts(doc(stray));
    assert.ok(result.problems.length >= 1, JSON.stringify({ stray, problems: result.problems }));
    const strayAt = stray.findIndex((line, index) => index > 0 && line !== "" && !["**Slice 1: a**", "Outcome: x", "1. y"].includes(line)) ;
    assert.equal(result.problems[0].line, 5 + (strayAt === -1 ? 0 : strayAt), JSON.stringify({ stray, problems: result.problems }));
  }
});


// verifies: B-88a9367f
test("plan emit --slice refuses a missing or unreadable contract before any goal is created", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "contract stream", { contract: ["**Slice 1: the first part**", "", "Outcome: first.", "", "1. First."] });
  emit(root, plan, ["--slice", "1"]);
  const missing = emit(root, plan, ["--slice", "2"]);
  assert.equal(missing.code, "slice_contract_missing");
  assert.deepEqual(missing.details.slices, [{ slice: 2, lacks: ["group"] }]);
  writeFileSync(plan.path, read(plan.path).replace("1. First.", "1. First.\n\nA stray line."));
  const stray = emit(root, plan, ["--slice", "2", "--outcome", "Two.", "--success", "Two criterion."]);
  assert.equal(stray.code, "slice_contract_unreadable");
  assert.equal(gdd(root, ["goals"]).goals.length, 1);
});


// verifies: B-5e7c89e4, B-c90c9fc0, B-32eec546, B-9027953f
test("an unreadable Work row makes the ledger unreadable for every reader instead of a silently shorter pending list", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "broken rows");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  writeFileSync(plan.path, read(plan.path).replace("— implement — slice 2", "— implement — slice two"));
  const row = gdd(root, ["plans", "--plan", plan.plan]);
  assert.ok(row.slices.problems.length > 0, JSON.stringify(row.slices));
  assert.deepEqual(row.slices.pending, []);
  const next = gdd(root, ["next", "--goal", first.goal_id]);
  assert.equal(next.plan_slices_pending, undefined);
  assert.equal(next.plan_slices_unreadable[0].plan, plan.plan);
  const closed = satisfy(root, first.goal_id);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.reminder, undefined);
  assert.equal(closed.plan_slices_unreadable[0].plan, plan.plan);
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "twenty characters ok"]).code, "slice_ledger_unreadable");
});


// verifies: B-7c5aa89b, B-09c5907e, B-5e7c89e4, B-88a9367f
test("a slice number past the safe-integer bound is refused, never rounded onto another slice", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "huge numbers", { rows: [...ROWS, "- **Far slice** — implement — slice 9007199254740992"] });
  // The Work row itself is unreadable, so nothing downstream rounds it.
  const listed = gdd(root, ["plans", "--plan", plan.plan]);
  assert.equal(listed.work.state, "unreadable");
  const fine = streamPlan(root, "fine numbers");
  emit(root, fine, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  for (const flag of ["--defer", "--drop", "--undrop"]) {
    const refused = gdd(root, ["plan", "slice", "--plan", fine.file, flag, "9007199254740993", "--reason", "twenty characters ok"]);
    assert.equal(refused.code, "invalid_value", flag);
  }
  assert.equal(emit(root, fine, ["--slice", "9007199254740993"]).code, "invalid_value");
  const before = read(fine.path);
  writeFileSync(fine.path, before.replace(/^(> Slice 1: .*)$/m, "$1\n> Slice 9007199254740993: dropped — a reason long enough here"));
  assert.equal(gdd(root, ["plan", "slice", "--plan", fine.file, "--defer", "3", "--reason", "twenty characters ok"]).code, "slice_ledger_unreadable");
  const doc = ["## Specifications", "", "### Acceptance criteria", "", "**Slice 9007199254740993: far**", "Outcome: x", "1. y", "", "### Work", ""].join("\n");
  assert.equal(readSliceContracts(doc).problems[0].line, 5);
  assert.equal(readSliceContracts(doc).groups.size, 0);
});


// verifies: B-32eec546, B-c90c9fc0
test("a plan file name holding a space is quoted in every suggested command, and the quoted command runs", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "spaced stream");
  const spaced = join(root, ".gdd", "plans", "2026-10 spaced stream.md");
  writeFileSync(spaced, read(plan.path));
  rmSync(plan.path);
  const first = gdd(root, ["plan", "emit", ...FIXTURE_NONE, "--plan", "2026-10 spaced stream.md", "--outcome", "The first part is done.", "--success", "First criterion."]);
  assert.equal(first.ok, true, JSON.stringify(first));
  const commands = gdd(root, ["plans"]).plans.find((row) => row.plan === ".gdd/plans/2026-10 spaced stream.md").slices.commands;
  assert.deepEqual(commands.slice(0, 1), ["./gdd plan emit --plan '2026-10 spaced stream.md' --slice 2"]);
  // The shell reading the suggested command hands the controller one --plan value.
  const sh = testShell(`printf '%s\\n' ${commands[1].replace("./gdd ", "").replace(" --reason …", "")}`);
  const shell = spawnSync(sh.file, sh.args, { encoding: "utf8" });
  assert.deepEqual(shell.stdout.trim().split("\n"), ["plan", "slice", "--plan", "2026-10 spaced stream.md", "--defer", "2"]);
});


// verifies: B-7c5aa89b, B-5e7c89e4
test("deferring on a legacy plan backfills its emitted lines and otherwise leaves the document and approval unchanged", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "legacy stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  // A plan emitted before the ledger existed: Goals, and no Slice line.
  writeFileSync(plan.path, read(plan.path).split("\n").filter((line) => !line.startsWith("> Slice ")).join("\n"));
  const before = read(plan.path);
  const approval = gdd(root, ["plans", "--plan", plan.plan]).approval;
  const deferred = gdd(root, ["plan", "slice", "--plan", plan.file, "--defer", "3", "--reason", "waits on slice 2's usage ledger"]);
  assert.equal(deferred.ok, true, JSON.stringify(deferred));
  const added = read(plan.path).split("\n").filter((line) => !before.split("\n").includes(line));
  assert.deepEqual(added, [`> Slice 1: emitted ${first.goal_id}`, "> Slice 3: deferred — waits on slice 2's usage ledger"]);
  assert.equal(read(plan.path).split("\n").length, before.split("\n").length + 2);
  assert.deepEqual(gdd(root, ["plans", "--plan", plan.plan]).approval, approval);
});


// verifies: B-9027953f, B-b8add536, B-67003c84
test("a goal whose origin plan no longer parses still shows status, closes, accepts and cancels, reporting the plan as unreadable", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "broken plan");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const second = emit(root, plan, ["--slice", "2"]);
  writeFileSync(plan.path, "this is no longer a plan document\n");
  const status = gdd(root, ["status", "--goal", first.goal_id]);
  assert.equal(status.ok, true, JSON.stringify(status));
  const closed = satisfy(root, first.goal_id);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.reminder, undefined);
  assert.equal(closed.plan_slices_unreadable[0].plan, plan.plan);
  const accepted = gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Rodney Willis"]);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  const cancelled = gdd(root, ["goal", "cancel", "--goal", second.goal_id, "--approved-by", "Rodney Willis", "--reason", "fixture"]);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.ok(cancelled.changes.some((line) => line.startsWith(`!plan ${plan.plan} could not be read`)), JSON.stringify(cancelled.changes));
  assert.equal(JSON.parse(read(join(root, ".gdd", "goals", second.goal_id, "goal.json"))).status, "cancelled");
});


// verifies: B-c90c9fc0, B-5e7c89e4
test("a never-emitted plan with a malformed Work row is reported by plans and next", (t) => {
  const root = workspace(t);
  const drafting = streamPlan(root, "drafting typo", { rows: ["- **Typo row** — implement — slice two"] });
  const plan = streamPlan(root, "live stream");
  const first = emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  const listed = gdd(root, ["plans", "--plan", drafting.plan]);
  const next = gdd(root, ["next", "--goal", first.goal_id]);
  assert.deepEqual(next.plan_slices_unreadable?.[0]?.problems, listed.slices.problems);
  assert.deepEqual(next.plan_slices_pending.map((entry) => entry.plan), [plan.plan]);
  assert.ok(drafting.plan);
});


// verifies: B-5e7c89e4, B-7c5aa89b, B-09c5907e
test("a slice callout in any other spelling — indented, nested, lower-case — is an unreadable line, never skipped", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "spelling stream");
  emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "2", "--reason", "twenty characters ok"]);
  const original = read(plan.path);
  for (const variant of ["  > Slice 2: dropped — twenty characters ok", ">> Slice 2: dropped — twenty characters ok", "> slice 2: dropped — twenty characters ok", ">Slice 2: dropped — twenty characters ok"]) {
    writeFileSync(plan.path, original.replace("> Slice 2: dropped — twenty characters ok", variant));
    const listed = gdd(root, ["plans", "--plan", plan.plan]);
    assert.ok(listed.slices.problems.some((problem) => problem.text === variant), JSON.stringify({ variant, slices: listed.slices }));
    assert.equal(emit(root, plan, ["--slice", "2"]).code, "slice_ledger_unreadable", variant);
  }
  writeFileSync(plan.path, original);
});


// verifies: B-7c5aa89b, B-09c5907e
test("a reason that reads as an undrop attribution is refused, and automatic numbering never passes the safe-integer bound", (t) => {
  const root = workspace(t);
  const plan = streamPlan(root, "edge stream");
  emit(root, plan, ["--outcome", "The first part is done.", "--success", "First criterion."]);
  for (const verb of ["--defer"]) {
    const refused = gdd(root, ["plan", "slice", "--plan", plan.file, verb, "3", "--reason", "Wait (undropped by Rodney Willis on 2026-10-01)"]);
    assert.equal(refused.code, "invalid_value");
  }
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "3", "--reason", "twenty characters ok"]);
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.file, "--undrop", "3", "--reason", "Wait (undropped by Rodney Willis on 2026-10-01)"]).code, "invalid_value");
  gdd(root, ["plan", "slice", "--plan", plan.file, "--drop", "2", "--reason", "twenty characters ok"]);
  writeFileSync(plan.path, read(plan.path).replace(/^(> Slice 3: .*)$/m, "$1\n> Slice 9007199254740991: dropped — twenty characters ok"));
  const overflow = emit(root, plan, ["--outcome", "Past the end.", "--success", "Never emitted."]);
  assert.equal(overflow.code, "invalid_value", JSON.stringify(overflow));
});


// verifies: B-1d2d9ff1, B-32eec546, B-9027953f, B-67003c84
test("actual object slice ledgers describe populated pending, emitted and dropped rows and sibling reminders", t => {
  const root = workspace(t);
  const plan = streamPlan(root, "readable ledger");
  const first = emit(root, plan);
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.plan, "--defer", "2", "--reason", "Synthetic deferred row naming WORK-0001 literally"]).ok, true);
  assert.equal(gdd(root, ["plan", "slice", "--plan", plan.plan, "--drop", "3", "--reason", "Synthetic dropped row with WORK-0001 and quoted `SC-0001` retained"]).ok, true);
  const before = read(plan.path);
  const machine = gdd(root, ["plans", "--plan", plan.plan]);
  assert.deepEqual(machine.slices.emitted, [{ slice: 1, goal_id: first.goal_id }]);
  for (const args of [["plans", "--plan", plan.plan], ["plans"]]) {
    const text = gdd(root, args, { text: true });
    for (const [number, name] of [[1, "the first part"], [2, "the second part"], [3, "the third part"]]) assert.ok(text.includes(`slice: ${name} (${number}) in Readable Ledger (${plan.plan})`), text);
    assert.ok(text.includes(`goal id: Readable Ledger: the first part (${first.goal_id})`), text);
    for (const command of machine.slices.commands) assert.ok(text.includes(command), text);
    assert.ok(text.includes("WORK-0001 and quoted \\`SC-0001\\` retained"), text);
    assert.ok(text.includes(machine.slices.reminder), text);
  }
  assert.equal(read(plan.path), before, "display retains authored plan sections and slice source");
  assert.deepEqual(gdd(root, ["plans", "--plan", plan.plan]), machine);
  const closed = satisfy(root, first.goal_id, { text: true });
  assert.ok(closed.includes(`slice: the second part (2) in Readable Ledger (${plan.plan})`), closed);
  const status = gdd(root, ["status", "--goal", first.goal_id]);
  assert.ok(status.before_you_accept.text.includes(`pending slices: the second part (2) in Readable Ledger (${plan.plan})`));
  const next = gdd(root, ["next", "--goal", first.goal_id], { text: true });
  assert.ok(next.includes("the second part (2)"), next);
  const source = read(plan.path);
  writeFileSync(plan.path, source.replace("**Slice 2: the second part**", "**Slice 2: renamed pending delivery**"));
  assert.equal(gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Synthetic fixture human", "--reviewed", status.before_you_accept.digest]).code, "review_stale");
  writeFileSync(plan.path, source);
  const accepted = gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Synthetic fixture human", "--reviewed", status.before_you_accept.digest], { text: true });
  assert.ok(accepted.includes(`slice: the second part (2) in Readable Ledger (${plan.plan})`), accepted);
  assert.ok(accepted.includes(status.before_you_accept.text), "accept shows the complete reviewed list unchanged");
});


// verifies: B-1d2d9ff1, B-c90c9fc0
test("next displays a populated unreadable ledger beside its unchanged selected command", t => {
  const root = workspace(t);
  const plan = streamPlan(root, "unreadable next ledger");
  const first = emit(root, plan);
  writeFileSync(plan.path, "Not a plan document\nWORK-0001 `SC-0001`\n");
  const machine = gdd(root, ["next", "--goal", first.goal_id]);
  // not_a_plan files are intentionally skipped by the canonical workspace scan.
  assert.equal(machine.plan_slices_unreadable, undefined);
  const source = streamPlan(root, "invalid slice source");
  emit(root, source);
  writeFileSync(source.path, read(source.path).replace("> Slice 1: emitted", "> Slice 1: unknown"));
  const populated = gdd(root, ["next", "--goal", first.goal_id]);
  assert.equal(populated.plan_slices_unreadable[0].plan, source.plan);
  const text = gdd(root, ["next", "--goal", first.goal_id], { text: true });
  assert.ok(text.includes(`plan: Invalid Slice Source (${source.plan})`), text);
  assert.ok(text.includes(populated.run), text);
  for (const problem of populated.plan_slices_unreadable[0].problems) assert.ok(text.includes(literal(problem.text)), text);
  assert.deepEqual(gdd(root, ["next", "--goal", first.goal_id]), populated);
});


// verifies: B-1d2d9ff1, B-9027953f, B-b8add536
test("actual missing plan consumers retain diagnostics and show the known-source fallback", t => {
  const root = workspace(t);
  const plan = streamPlan(root, "missing readable ledger");
  const first = emit(root, plan);
  const second = emit(root, plan, ["--slice", "2"]);
  rmSync(plan.path);
  const expected = `plan: Description unavailable (${plan.plan}) — ${plan.plan}: record unavailable`;
  for (const args of [["status", "--goal", first.goal_id]]) {
    const machine = gdd(root, args);
    const before = read(join(root, ".gdd/goals", first.goal_id, "events.jsonl"));
    const text = gdd(root, args, { text: true });
    assert.ok(text.includes(expected), text);
    assert.ok(text.includes("code: plan\\_missing"), text);
    assert.ok(text.includes("the goal's origin plan document (plan\\_missing)"), text);
    assert.deepEqual(gdd(root, args), machine);
    assert.equal(read(join(root, ".gdd/goals", first.goal_id, "events.jsonl")), before);
  }
  const closed = satisfy(root, first.goal_id, { text: true });
  assert.ok(closed.includes(expected), closed);
  const accepted = gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Synthetic fixture human"], { text: true });
  assert.ok(accepted.includes(expected), accepted);
  const cancelled = gdd(root, ["goal", "cancel", "--goal", second.goal_id, "--approved-by", "Synthetic fixture human", "--reason", "Synthetic missing-plan cancellation"], { text: true });
  assert.ok(cancelled.includes(expected), cancelled);
});


// verifies: B-1d2d9ff1
test("actual completion refusal and audit views add predicate subjects without rewriting machine diagnostics", t => {
  const root = workspace(t);
  const plan = streamPlan(root, "readable completion");
  const first = emit(root, plan);
  const args = ["goal", "close", "--goal", first.goal_id];
  const before = ["goal.json", "graph.json", "events.jsonl"].map(file => read(join(root, ".gdd/goals", first.goal_id, file)));
  const machine = gdd(root, args);
  assert.equal(machine.code, "completion_not_satisfied");
  const subjects = new Map();
  const processRoot = fileURLToPath(new URL("../", import.meta.url));
  const originalAudit = validateGoal(processRoot, root, first.goal_id);
  assert.deepEqual(validateGoal(processRoot, root, first.goal_id, false, (check, ids) => subjects.set(check, ids)), originalAudit);
  assert.deepEqual(subjects.get("work_terminal"), ["WORK-0001", "WORK-0002"]);
  assert.deepEqual(subjects.get("criterion_evidence"), ["SC-0001"]);
  assert.deepEqual(Object.keys(machine.details), ["failing", "attempt_record"]);
  // Each close call writes its own close-attempt record, so only that path differs between repeats.
  const attempt = /^\.gdd\/close-attempts\/\d{8}T\d{9}Z-[0-9a-f]{8}\.json$/;
  assert.match(machine.details.attempt_record, attempt);
  for (const [command, exit] of [[args, 1], [["status", "--goal", first.goal_id], 0], [["audit", "--goal", first.goal_id], 1], [["audit", "--all"], 1]]) {
    const text = gdd(root, command, { text: true, exit });
    assert.ok(text.includes(`Readable Completion: the first part (${first.goal_id})`), text);
    assert.ok(text.includes("Check subject: First part (WORK-0001) in Readable Completion: the first part"), text);
    assert.ok(text.includes("Check subject: The first part answers. (SC-0001) in Readable Completion: the first part"), text);
    assert.ok(text.includes("work in flight: WORK-0001 (ready)"), text);
    assert.ok(text.includes("SC-0001 lacks current passing evidence"), text);
  }
  const repeat = gdd(root, args);
  assert.match(repeat.details.attempt_record, attempt);
  assert.deepEqual({ ...repeat, details: { ...repeat.details, attempt_record: machine.details.attempt_record } }, machine);
  assert.deepEqual(["goal.json", "graph.json", "events.jsonl"].map(file => read(join(root, ".gdd/goals", first.goal_id, file))), before);
  const acceptance = gdd(root, ["goal", "accept", "--goal", first.goal_id, "--approved-by", "Synthetic fixture human"], { text: true, exit: 1 });
  assert.ok(acceptance.includes(`goal id: Readable Completion: the first part (${first.goal_id})`), acceptance);
});
