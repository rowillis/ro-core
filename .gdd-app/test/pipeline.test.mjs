// Process designer: Rodney Willis
// WORK-0006: the Pipeline home and the Thread screen. What these hold is the
// join — that every record lands in exactly one thread row — the urgency
// order of the next step, the sort, and that a refused companion read is
// reported rather than drawn as an absence.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { buildThreads, nextStep, sortThreads, threadWeight } from "../client/threads.js";
import { emptyPipelineState, pipelineScreen, remainderLine, threadScreen } from "../client/pipeline.js";

const IDEAS = [
  {
    id: "IDEA-a", title: "Ideas are remainders", lifecycle: "open", plan_ids: ["plans/a.md"], goal_ids: [], open_questions: 2,
    need: "A reader cannot see which thread a goal belongs to.",
    remainder: { open_questions: 2, unsettled_assumptions: 1, unweighed_options: 0, constraints: 1, risks: 0, settled: false },
  },
  { id: "IDEA-lonely", title: "Nothing peeled yet", lifecycle: "open", plan_ids: [], goal_ids: [] },
];

const PLANS = [
  {
    plan: "plans/a.md", title: "Plan A", status: "Specifying", idea: "IDEA-a",
    goals: ["GOAL-1", "GOAL-2"],
    slices: { pending: [{ slice: "3", state: "unemitted" }], emitted: [] },
  },
  {
    plan: "plans/orphan.md", title: "Plan with no idea", status: "Concept", idea: null,
    goals: ["GOAL-3"], slices: { pending: [], emitted: [] },
  },
];

const GOALS = [
  { id: "GOAL-1", title: "First goal", status: "satisfied", release: "REL-x", origin: { idea_id: "IDEA-a", plan: "plans/a.md" } },
  { id: "GOAL-2", title: "Second goal", status: "active", origin: { idea_id: "IDEA-a", plan: "plans/a.md" } },
  { id: "GOAL-3", title: "Third goal", status: "accepted", origin: { plan: "plans/orphan.md" } },
  { id: "GOAL-loose", title: "Started from a defect", status: "active", origin: {} },
];

const READ = { ok: true, command: "goals", goals: GOALS, ideaList: { ok: true, ideas: IDEAS }, planList: { ok: true, plans: PLANS }, releaseList: { ok: true, releases: [{ id: "REL-x", title: "Release X", status: "planned" }] } };

// verifies: B-877a267d
test("every idea, plan and goal lands in exactly one thread row", () => {
  const threads = buildThreads({ ideas: IDEAS, plans: PLANS, goals: GOALS });
  assert.equal(threads.length, 4);
  const goalIds = threads.flatMap((t) => t.goals.map((g) => g.id)).sort();
  assert.deepEqual(goalIds, ["GOAL-1", "GOAL-2", "GOAL-3", "GOAL-loose"]);
  const planPaths = threads.flatMap((t) => t.plans.map((p) => p.plan)).sort();
  assert.deepEqual(planPaths, ["plans/a.md", "plans/orphan.md"]);
});

// verifies: B-877a267d
test("a goal is joined to its idea through its plan, not only by a direct link", () => {
  const threads = buildThreads({ ideas: IDEAS, plans: PLANS, goals: GOALS });
  const rooted = threads.find((t) => t.key === "IDEA-a");
  assert.deepEqual(rooted.goals.map((g) => g.id), ["GOAL-1", "GOAL-2"]);
  assert.equal(rooted.plans.length, 1);
});

// verifies: B-877a267d
test("a plan with no idea, and a goal with neither, each get a row of their own", () => {
  const threads = buildThreads({ ideas: IDEAS, plans: PLANS, goals: GOALS });
  const planRow = threads.find((t) => t.key === "plans/orphan.md");
  assert.equal(planRow.kind, "plan");
  assert.equal(planRow.idea, null);
  const goalRow = threads.find((t) => t.key === "GOAL-loose");
  assert.equal(goalRow.kind, "goal");
  assert.equal(goalRow.plans.length, 0);
});

// verifies: B-877a267d
test("a pending slice is carried onto its thread with the plan it came from", () => {
  const threads = buildThreads({ ideas: IDEAS, plans: PLANS, goals: GOALS });
  const rooted = threads.find((t) => t.key === "IDEA-a");
  assert.deepEqual(rooted.slices.map((s) => [s.slice, s.plan]), [["3", "plans/a.md"]]);
});

// verifies: B-f23919ee
test("the next step is the most urgent thing true of the thread, in the fixed order", () => {
  const ok = nextStep({ goals: [{ status: "satisfied" }, { status: "active" }], slices: [{}], plans: [], idea: null });
  assert.equal(ok.rank, 0);
  assert.match(ok.text, /needs your OK/);
  const undecided = nextStep({ goals: [{ status: "active" }], slices: [{}, {}], plans: [], idea: null });
  assert.equal(undecided.rank, 1);
  assert.match(undecided.text, /2 slices not a goal yet/);
  const open = nextStep({ goals: [], slices: [], plans: [{ status: "Converted" }], idea: { lifecycle: "open" } });
  assert.equal(open.rank, 2);
  const drafting = nextStep({ goals: [], slices: [], plans: [{ status: "Specifying" }], idea: { lifecycle: "converted" } });
  assert.equal(drafting.rank, 3);
  assert.equal(nextStep({ goals: [], slices: [], plans: [], idea: { lifecycle: "open" } }).rank, 4);
  assert.equal(nextStep({ goals: [{ status: "active" }], slices: [], plans: [], idea: null }).rank, 5);
  assert.equal(nextStep({ goals: [{ status: "ready" }], slices: [], plans: [], idea: null }).rank, 6);
  assert.equal(nextStep({ goals: [{ status: "accepted" }], slices: [], plans: [], idea: null }).rank, 7);
});

// verifies: B-79f67828
test("a thread weighs satisfied goals above running ones and running above undecided slices", () => {
  assert.equal(threadWeight({ goals: [{ status: "satisfied" }], slices: [] }), 100);
  assert.equal(threadWeight({ goals: [{ status: "active" }], slices: [] }), 50);
  assert.equal(threadWeight({ goals: [], slices: [{}, {}] }), 20);
});

// verifies: B-79f67828
test("the selected release sorts first, then weight, then the title", () => {
  const threads = buildThreads({ ideas: IDEAS, plans: PLANS, goals: GOALS });
  const ordered = sortThreads(threads, "REL-x");
  assert.equal(ordered[0].key, "IDEA-a");
  const noRelease = sortThreads(threads, null).map((t) => t.key);
  assert.equal(noRelease[0], "IDEA-a");
});

// verifies: B-ce50bda3
test("a refused goals read shows the refusal, not an empty pipeline", () => {
  const html = pipelineScreen({ ok: false, code: "unknown_command", message: "the controller refused" });
  assert.match(html, /unknown_command/);
  assert.doesNotMatch(html, /Needs you/);
});

// verifies: B-ce50bda3
test("a refused ideas companion says the rows are built from goals alone", () => {
  const html = pipelineScreen({ ...READ, ideaList: { ok: false, code: "read_failed", message: "no" } });
  assert.match(html, /ideas read was refused/);
});

// verifies: B-744c357b
test("the Needs-you strip counts satisfied goals and undecided slices in one line", () => {
  const html = pipelineScreen(READ, emptyPipelineState());
  assert.match(html, /1 satisfied goal waits for your OK/);
  assert.match(html, /1 plan slice is not a goal yet/);
});

// A card whose action was a link to a screen that no longer exists looked like
// a dead button: the router falls back to the pipeline for an unknown path.
// verifies: B-744c357b
test("the accept card's action is a button that opens the group, not a link to a removed screen", () => {
  const shut = pipelineScreen(READ, emptyPipelineState());
  assert.match(shut, /<button type="button" class="need-btn" data-need-open="REL-x"/);
  assert.doesNotMatch(shut, /href="#\/goals"/);
  const state = emptyPipelineState();
  state.openNeeds.add("REL-x");
  const html = pipelineScreen(READ, state);
  assert.match(html, /need-goals/);
  assert.match(html, /href="#\/goal\/GOAL-1">First goal<\/a>/);
  assert.match(html, />Hide</);
});

// verifies: B-744c357b
test("collapsed, the strip is a badge with the count and nothing else", () => {
  const html = pipelineScreen(READ, emptyPipelineState({ needsCollapsed: true }));
  assert.match(html, /needs-badge">2</);
  assert.doesNotMatch(html, /Review &amp; accept/);
});

// verifies: B-beebf84b
test("a finished thread is hidden until Show finished work is on", () => {
  const hidden = pipelineScreen(READ, emptyPipelineState());
  assert.doesNotMatch(hidden, /Plan with no idea/);
  const shown = pipelineScreen(READ, emptyPipelineState({ showFinished: true }));
  assert.match(shown, /Plan with no idea/);
});

// verifies: B-beebf84b
test("a collapsed row draws number-only pills instead of the four columns", () => {
  const html = pipelineScreen(READ, emptyPipelineState({ collapsed: ["IDEA-a", "IDEA-lonely", "GOAL-loose"] }));
  assert.match(html, /thread-pills/);
  assert.doesNotMatch(html, /thread-grid/);
});

// verifies: B-beebf84b
test("a thread outside the selected release is dimmed and says so", () => {
  const html = pipelineScreen(READ, emptyPipelineState({ release: "REL-x", showFinished: true }));
  assert.match(html, /Not in this release/);
  assert.match(html, /class="thread dimmed"/);
});

// verifies: B-ce50bda3
test("the release card names what it cannot show rather than leaving it blank", () => {
  const html = pipelineScreen(READ, emptyPipelineState({ release: "REL-x" }));
  assert.match(html, /Release X/);
  assert.match(html, /No merged-suite verdict is shown/);
});

// verifies: B-ce50bda3
test("a selected release that is not in the releases read says so and still draws the map", () => {
  const html = pipelineScreen(READ, emptyPipelineState({ release: "REL-gone" }));
  assert.match(html, /was not in the releases read/);
  assert.match(html, /Ideas are remainders/);
});

// verifies: B-41c4452d, B-9be220f7
test("the thread screen shows the need itself, the goals waiting, and the slices not yet goals", () => {
  const html = threadScreen(READ, "IDEA-a");
  assert.match(html, /A reader cannot see which thread a goal belongs to\./);
  assert.match(html, /2 open questions, 1 unsettled assumption/);
  assert.match(html, /First goal/);
  assert.match(html, /Slice 3/);
});

// verifies: B-9be220f7
test("an idea whose read carried no need says so rather than falling back to the title", () => {
  const ideas = [{ ...IDEAS[0], need: undefined, remainder: undefined }, IDEAS[1]];
  const html = threadScreen({ ...READ, ideaList: { ok: true, ideas } }, "IDEA-a");
  assert.match(html, /The ideas read carried no need for this idea\./);
  assert.match(html, /the read carried no remainder/);
});

// verifies: B-9be220f7
test("a settled remainder reads as nothing left to settle, and only non-zero counts are named", () => {
  assert.equal(remainderLine({ open_questions: 0, unsettled_assumptions: 0, unweighed_options: 0, settled: true }), "nothing left to settle");
  assert.equal(remainderLine({ open_questions: 1, unsettled_assumptions: 0, unweighed_options: 3 }), "1 open question, 3 unweighed options");
  assert.equal(remainderLine(null), "the read carried no remainder");
  assert.equal(remainderLine("settled"), "the read carried no remainder");
});

// verifies: B-41c4452d
test("a thread key that matches nothing is a refusal naming the key", () => {
  const html = threadScreen(READ, "IDEA-nope");
  assert.match(html, /not_found/);
  assert.match(html, /IDEA-nope/);
});

// verifies: B-41c4452d
test("a thread with no idea behind it says where it starts instead of showing a blank need", () => {
  const html = threadScreen(READ, "plans/orphan.md");
  assert.match(html, /no idea behind it/);
  assert.match(html, /starts at a plan/);
});

// verifies: B-beebf84b
test("a thread's name heads the row, and the map below it is indented by the chevron alone", () => {
  const html = pipelineScreen(READ, emptyPipelineState());
  assert.match(html, /<div class="bm-head">/);
  assert.match(html, /<div class="bm-body">/);
  // The next-step line lived in the old name column. The map says the same
  // thing with the dot that is waiting, so the text went with the column.
  assert.equal(html.includes("bm-next"), false);
  assert.match(html, /class="bm-thread-title"/);
});

// verifies: B-3d33f6c3
test("every Pipeline toggle draws the one shared 20px chevron and reports open or closed", () => {
  const chevron = /class="sc-chevron"[^>]*>\s*<svg width="20" height="20"/;
  const allKeys = new Set(buildThreads({ ideas: IDEAS, plans: PLANS, goals: GOALS }).map((t) => t.key));
  const states = [
    emptyPipelineState(),
    { ...emptyPipelineState(), needsCollapsed: true, collapsed: allKeys },
  ];
  for (const state of states) {
    const html = pipelineScreen(READ, state);
    assert.equal(html.includes("›"), false, "no text-glyph chevron");
    assert.equal(/class="(?:chev|bm-chev)"/.test(html), false, "no private chevron class");
    for (const pattern of [
      /<button[^>]*data-needs-toggle[^>]*>[\s\S]*?<\/button>/g,
      /<button[^>]*data-collapse-all[^>]*>[\s\S]*?<\/button>/g,
      /<button[^>]*data-thread="[^"]*"[^>]*>[\s\S]*?<\/button>/g,
    ]) {
      const found = [...html.matchAll(pattern)];
      assert.ok(found.length, `rendered ${pattern}`);
      for (const [whole] of found) {
        assert.match(whole, /aria-expanded="(?:true|false)"/, whole);
        assert.match(whole, chevron, whole);
      }
    }
  }
  assert.match(pipelineScreen(READ, states[0]), /<button[^>]*data-collapse-all[^>]*aria-expanded="true"/);
  assert.match(pipelineScreen(READ, states[1]), /<button[^>]*data-collapse-all[^>]*aria-expanded="false"/);
});
