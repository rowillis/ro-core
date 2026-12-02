// Process designer: Rodney Willis
// WORK-0005: the Outcomes screen. What these hold is the honesty of the
// screen's three claims — which area is shown when the stored one has gone,
// what an expanded row says before and after its own read lands, and that a
// defect count is never shown as zero before the defect reads have answered.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  defectTally, emptyOutcomesState, outcomesScreen, selectedArea,
} from "../client/outcomes.js";

const READ = {
  ok: true,
  command: "outcomes",
  count: 3,
  areas: [
    {
      area_id: "AREA-control-surface",
      name: "Control surface",
      status: "confirmed",
      outcomes: [
        {
          id: "O-aaa", statement: "A person sees what the process is doing.",
          status: "confirmed", goals: ["GOAL-1", "GOAL-2"],
        },
        { id: "O-bbb", statement: "A person reads what the product does.", status: "proposed", goals: [] },
      ],
    },
    {
      area_id: "AREA-controller",
      name: "Controller",
      status: "confirmed",
      outcomes: [{ id: "O-ccc", statement: "State changes only through a command.", status: "confirmed", goals: [] }],
    },
  ],
  areaList: {
    ok: true,
    areas: [
      { id: "AREA-control-surface", name: "Control surface", description: "The app a person reads.", status: "confirmed" },
      { id: "AREA-controller", name: "Controller", description: "The command surface.", status: "confirmed" },
    ],
  },
};

// verifies: B-279b6e2a
test("a refused outcomes read shows the refusal, not an empty screen", () => {
  const html = outcomesScreen({ ok: false, code: "unknown_command", message: "no such read" });
  assert.match(html, /unknown_command/);
  assert.match(html, /no such read/);
});

// verifies: B-279b6e2a
test("no outcomes at all says so in words", () => {
  const html = outcomesScreen({ ok: true, areas: [] });
  assert.match(html, /No outcome is recorded yet/);
});

// verifies: B-279b6e2a
test("the stored area is shown, and a stored area that has gone falls back to the first", () => {
  assert.equal(selectedArea(READ.areas, "AREA-controller"), "AREA-controller");
  assert.equal(selectedArea(READ.areas, "AREA-deleted"), "AREA-control-surface");
  assert.equal(selectedArea(READ.areas, null), "AREA-control-surface");
  assert.equal(selectedArea([], "AREA-controller"), null);

  const html = outcomesScreen(READ, emptyOutcomesState("AREA-deleted"));
  assert.match(html, /<h1>Control surface<\/h1>/);
  assert.match(html, /The app a person reads\./);
  assert.match(html, /2 outcomes of 3 across 2 areas/);
});

// verifies: B-279b6e2a, B-e36799bc
test("every area is a rail row, the shown one marked, and each carries its count", () => {
  const html = outcomesScreen(READ, emptyOutcomesState("AREA-controller"));
  assert.match(html, /data-area="AREA-control-surface"/);
  assert.match(html, /class="rail-row current" data-area="AREA-controller"/);
  assert.match(html, /aria-current="true"/);
  assert.match(html, /<h1>Controller<\/h1>/);
});

// verifies: B-279b6e2a
test("an unconfirmed outcome is shown and labelled, never hidden", () => {
  const html = outcomesScreen(READ, emptyOutcomesState("AREA-control-surface"));
  assert.match(html, /A person reads what the product does\./);
  assert.match(html, /proposed/);
});

// verifies: B-e36799bc
test("before the defect reads answer, a row says it is counting — not zero", () => {
  const html = outcomesScreen(READ, emptyOutcomesState("AREA-control-surface"));
  assert.match(html, /counting…/);
  assert.doesNotMatch(html, /0 defects/);
});

// verifies: B-e36799bc
test("a failed defect read says the defects are unread", () => {
  const state = { ...emptyOutcomesState("AREA-control-surface"), defectsStatus: "failed" };
  assert.match(outcomesScreen(READ, state), /defects unread/);
});

// verifies: B-e36799bc
test("a placed defect marks its outcome and its area; an unplaced one is counted nowhere and reported", () => {
  const tally = defectTally([
    { outcome: { id: "O-aaa" }, area: { id: "AREA-control-surface" } },
    { outcome: { id: "O-aaa" }, area: { id: "AREA-control-surface" } },
    {},
  ]);
  assert.equal(tally.byOutcome.get("O-aaa"), 2);
  assert.equal(tally.byArea.get("AREA-control-surface"), 2);
  assert.equal(tally.unplaced, 1);

  const html = outcomesScreen(READ, { ...emptyOutcomesState("AREA-control-surface"), defects: tally, defectsStatus: "ready" });
  assert.match(html, /2 defects/);
  assert.match(html, /class="rail-dot"/);
  assert.match(html, /no defect/);
  assert.match(html, /1 open defect could not be placed under an outcome/);
});

// verifies: B-279b6e2a
test("an open row reads its own detail: reading first, then the live goals and the rules", () => {
  const opening = { ...emptyOutcomesState("AREA-control-surface"), open: "O-aaa", loading: new Set(["O-aaa"]) };
  assert.match(outcomesScreen(READ, opening), /Reading…/);

  const state = emptyOutcomesState("AREA-control-surface");
  state.open = "O-aaa";
  state.details.set("O-aaa", {
    ok: true,
    goals: { in_flight: [{ goal_id: "GOAL-2026-11-live", title: "Ship the rail", status: "active" }], source: ["GOAL-old"] },
    supporting: [{ id: "B-1111", first_line: "The rail lists every confirmed area." }],
    plumbing: [{ id: "B-2222", first_line: "The read is cached per expansion." }],
  });
  const html = outcomesScreen(READ, state);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /GOAL-2026-11-live/);
  assert.match(html, /Ship the rail/);
  assert.match(html, /The rail lists every confirmed area\./);
  assert.match(html, /plumbing/);
  assert.doesNotMatch(html, /No live goal touches this outcome/);
});

// verifies: B-279b6e2a
test("an outcome with no live goal says so and counts its finished ones", () => {
  const state = emptyOutcomesState("AREA-control-surface");
  state.open = "O-bbb";
  state.details.set("O-bbb", { ok: true, goals: { in_flight: [], source: ["GOAL-a", "GOAL-b"] }, supporting: [], plumbing: [] });
  const html = outcomesScreen(READ, state);
  assert.match(html, /No live goal touches this outcome\./);
  assert.match(html, /Its 2 contributing goals are finished\./);
  assert.match(html, /No behavior in the catalog supports this outcome\./);
});

// verifies: B-279b6e2a
test("a refused expansion shows that refusal inside the row", () => {
  const state = emptyOutcomesState("AREA-control-surface");
  state.open = "O-aaa";
  state.details.set("O-aaa", { ok: false, code: "unknown_outcome", message: "no such outcome" });
  const html = outcomesScreen(READ, state);
  assert.match(html, /unknown_outcome/);
  assert.match(html, /no such outcome/);
});

// verifies: B-279b6e2a
test("a refused areas companion read costs the description, not the screen", () => {
  const html = outcomesScreen({ ...READ, areaList: { ok: false, code: "read_failed" } }, emptyOutcomesState());
  assert.match(html, /<h1>Control surface<\/h1>/);
  assert.doesNotMatch(html, /The app a person reads\./);
});

// verifies: B-3d33f6c3
test("each outcome toggle draws the one shared 20px chevron, not a private triangle", () => {
  for (const open of [null, "O-aaa"]) {
    const state = emptyOutcomesState("AREA-control-surface");
    state.open = open;
    const html = outcomesScreen(READ, state);
    assert.equal(/&#9656;|▸|outcome-chevron/.test(html), false);
    const heads = [...html.matchAll(/<button[^>]*class="outcome-head"[^>]*>[\s\S]*?<\/button>/g)];
    assert.ok(heads.length);
    for (const [whole] of heads) {
      assert.match(whole, /aria-expanded="(?:true|false)"/);
      assert.match(whole, /class="sc-chevron"[^>]*>\s*<svg width="20" height="20"/);
    }
  }
});
