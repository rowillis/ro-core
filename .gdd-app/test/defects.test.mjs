// Process designer: Rodney Willis
// WORK-0004: the Defects screen. What these hold is the chain — a defect shown
// against the behavior it falsifies and the outcome that behavior supports —
// and the honesty of each end of it: an outcome the catalog cannot supply is
// named as unknown, and a defect with no goal and no plan says so in words.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFECT_FILTERS, DEFECT_FILTER_KEYS, defectsScreen, filterDefects, outcomeIndex,
} from "../client/defects.js";

const CATALOG = {
  ok: true,
  groups: [{
    name: "Control surface (.gdd-app)",
    area_id: "AREA-control-surface",
    behaviors: [],
    children: [{
      name: "O-9eea3ac4 — The app changes state only through a shown controller command.",
      outcome_id: "O-9eea3ac4",
      outcome_status: "confirmed",
      children: [],
      behaviors: [{ id: "B-claimed", statement: "x" }, { id: "B-orphan-outcome", statement: "y" }],
    }],
  }],
};

const CLAIMED = {
  behavior_id: "B-claimed",
  statement: "The screen draws a goal with no work items as finished.",
  applies_to: [".gdd-app/client/render.js"],
  established_by: "GOAL-2026-10-earlier",
  claimed_by_goals: ["GOAL-2026-11-fixing-it"],
  claimed_by_plans: [],
  claimed: true,
  carried_findings: ["F-0001"],
  report: "An empty goal is not a finished goal.",
  reported_by: "Rodney Willis",
  at: "2026-11-01T10:00:00.000Z",
  status: "active",
};

const UNCLAIMED = {
  behavior_id: "B-nobody",
  statement: "The cost sheet counts a turn twice when a rung falls through.",
  applies_to: [".gdd-controller/lib/cost.mjs"],
  claimed_by_goals: [],
  claimed_by_plans: [],
  claimed: false,
  carried_findings: [],
  report: "Double counted.",
  reported_by: "Rodney Willis",
  at: "2026-11-02T10:00:00.000Z",
  status: "active",
};

const READ = {
  ok: true,
  command: "bugs",
  defects: [CLAIMED, UNCLAIMED],
  conflicts: [],
  findings: [],
  stale_behaviors: [],
  catalog: CATALOG,
};

// verifies: B-84361de4
test("every row reads as the chain, with the outcome the behavior supports", () => {
  const html = defectsScreen(READ, "open");
  assert.match(html, /<span>Outcome<\/span>.*<span>Behavior<\/span>.*<span>Defect<\/span>.*<span>Fix<\/span>/);
  // The outcome end comes from the catalog group the behavior was found under.
  assert.match(html, /The app changes state only through a shown controller command\./);
  // The behavior end links to the behavior, not to a goal.
  assert.match(html, /href="#\/behavior\/B-claimed"/);
  assert.match(html, /The screen draws a goal with no work items as finished\./);
  // The defect end is the report, with who filed it.
  assert.match(html, /An empty goal is not a finished goal\./);
  assert.match(html, /reported by Rodney Willis/);
  // The fix end is the goal already claiming it.
  assert.match(html, /fixed by <a href="#\/goal\/GOAL-2026-11-fixing-it"/);
});

// verifies: B-84361de4
test("a defect no goal and no plan claims says nobody is fixing it", () => {
  const html = defectsScreen(READ, "open");
  assert.match(html, /<strong>Nobody is fixing this\.<\/strong>/);
  assert.match(html, /No goal and no plan claims this behavior\./);
});

// verifies: B-ba2a2b4f
test("the three filters are the prototype's, and Nobody fixing keeps only unclaimed rows", () => {
  assert.deepEqual(DEFECT_FILTER_KEYS, ["open", "unclaimed", "all"]);
  assert.deepEqual(DEFECT_FILTERS.map((f) => f.label), ["Open", "Nobody fixing", "All"]);
  assert.deepEqual(filterDefects([CLAIMED, UNCLAIMED], "unclaimed"), [UNCLAIMED]);
  // Every row the read returns is already an open defect, so Open and All
  // keep the same rows; All differs by what it shows BESIDE them.
  assert.deepEqual(filterDefects([CLAIMED, UNCLAIMED], "open"), [CLAIMED, UNCLAIMED]);
  assert.deepEqual(filterDefects([CLAIMED, UNCLAIMED], "all"), [CLAIMED, UNCLAIMED]);
  const html = defectsScreen(READ, "unclaimed");
  assert.match(html, /data-behavior="B-nobody"/);
  assert.equal(html.includes('data-behavior="B-claimed"'), false);
  assert.match(html, /class="filter-choice current" data-defect-filter="unclaimed" aria-current="true"/);
});

// verifies: B-ba2a2b4f
test("a filter value this app does not have falls back to Open rather than to nothing", () => {
  const html = defectsScreen(READ, "whatever-an-older-version-stored");
  assert.match(html, /class="filter-choice current" data-defect-filter="open"/);
  assert.match(html, /data-behavior="B-claimed"/);
  assert.match(html, /data-behavior="B-nobody"/);
});

// verifies: B-84361de4
test("an outcome the catalog cannot supply is named as unknown, not guessed", () => {
  const refused = defectsScreen({ ...READ, catalog: { ok: false, code: "read_failed" } }, "open");
  assert.match(refused, /Outcome unknown — the behaviors catalog could not be read/);
  const missing = defectsScreen({ ...READ, defects: [UNCLAIMED] }, "open");
  assert.match(missing, /Outcome unknown — no outcome in the catalog names this behavior/);
});

// verifies: B-84361de4
test("the outcome index walks nested outcome groups and ignores a refused catalog", () => {
  const index = outcomeIndex(CATALOG);
  assert.equal(index.get("B-claimed").outcome.id, "O-9eea3ac4");
  assert.equal(index.get("B-claimed").area.id, "AREA-control-surface");
  assert.equal(outcomeIndex({ ok: false }).size, 0);
  assert.equal(outcomeIndex(undefined).size, 0);
});

// verifies: B-37c6b8eb
test("All shows the read's other channels, and says the stale count is not a defect", () => {
  const data = {
    ...READ,
    conflicts: [{
      behaviors: ["B-one", "B-two"], kind: "contradiction",
      report: "Both cannot hold.", reported_by: "Rodney Willis",
      at: "2026-11-03T10:00:00.000Z", goal_id: "GOAL-2026-11-holding-it",
    }],
    findings: [
      { id: "F-0001", goal_id: "GOAL-2026-11-fixing-it", summary: "A real defect", classification: "defect", status: "open", blocking: true },
      { id: "F-0002", goal_id: "GOAL-2026-11-fixing-it", summary: "Structural debt", classification: "structural_debt", status: "open" },
    ],
    stale_behaviors: [{ id: "B-stale" }, { id: "B-also-stale" }],
  };
  const all = defectsScreen(data, "all");
  // A conflict is a property of the PAIR: one row, both ids.
  assert.match(all, /contradiction between <a href="#\/behavior\/B-one"[\s\S]*?B-two/);
  assert.match(all, /held open on <a href="#\/goal\/GOAL-2026-11-holding-it"/);
  // Only defect-classified findings; structural debt is not a defect.
  assert.match(all, /A real defect/);
  assert.equal(all.includes("Structural debt"), false);
  assert.match(all, /2 behaviors are flagged possibly stale — a later commit touched the path, which is not a defect and is not counted here\./);
  // And none of that appears under the other two filters.
  assert.equal(defectsScreen(data, "open").includes("contradiction between"), false);
  assert.equal(defectsScreen(data, "unclaimed").includes("Conflicts"), false);
});

// verifies: B-6efda46b
test("the screen offers no control that files, claims or resolves a defect", () => {
  const html = defectsScreen(READ, "all");
  // The only buttons are the three filters.
  const buttons = html.match(/<button/g) || [];
  assert.equal(buttons.length, 3);
  for (const word of ["Report a defect", "Resolve", "Ignore", "Amend", "<form", "<input"]) {
    assert.equal(html.includes(word), false, word);
  }
});

// verifies: B-84361de4
test("a refused bugs read renders as the controller's own answer", () => {
  const html = defectsScreen({ ok: false, code: "behaviors_unreadable", message: "a record could not be parsed" });
  assert.match(html, /behaviors_unreadable/);
  assert.match(html, /a record could not be parsed/);
  assert.equal(html.includes("filter-choice"), false);
});

// verifies: B-84361de4
test("behavior records the read could not open are counted rather than dropped silently", () => {
  const html = defectsScreen({ ...READ, unreadable_behaviors: ["B-broken"] }, "open");
  assert.match(html, /1 behavior record could not be read, so it is absent from this list\./);
});

// verifies: B-84361de4
test("the lede counts the open defects and the unclaimed ones", () => {
  assert.match(defectsScreen(READ, "open"), /2 open defects, 1 with nobody fixing it\./);
  assert.match(defectsScreen({ ...READ, defects: [CLAIMED] }, "open"), /1 open defect, 0 with nobody fixing them\./);
  assert.match(defectsScreen({ ...READ, defects: [] }, "open"), /No behavior carries an open defect\./);
  assert.match(defectsScreen(READ, "unclaimed").includes("B-claimed") ? "" : "x", /x/);
  assert.match(defectsScreen({ ...READ, defects: [CLAIMED] }, "unclaimed"), /Every open defect has a goal or a plan claiming it\./);
});

// verifies: B-84361de4
test("a report, a statement and a path reach the page as text, not as markup", () => {
  const nasty = {
    ...UNCLAIMED,
    statement: '<img src=x onerror="alert(1)">',
    report: "</p><script>alert(2)</script>",
    applies_to: ['a"b/<c>.js'],
    reported_by: "<b>who</b>",
  };
  const html = defectsScreen({ ...READ, defects: [nasty] }, "open");
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img src=x"), false);
  assert.match(html, /&lt;img src=x/);
  assert.match(html, /&lt;script&gt;alert\(2\)/);
  assert.match(html, /&lt;b&gt;who/);
});

// verifies: B-84361de4
test("the outcome reads as its statement, with the identifier after it", () => {
  const html = defectsScreen(READ, "open");
  assert.match(html, /The app changes state only through a shown controller command\./);
  assert.match(html, /O-9eea3ac4/);
  // The catalog's own "O-… — " group-label prefix is not shown twice.
  assert.equal(html.includes("O-9eea3ac4 — The app changes"), false);
});

// verifies: B-37c6b8eb
test("the findings channel is bounded, and says in words how many it did not draw", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    id: `F-${String(i).padStart(4, "0")}`, goal_id: "GOAL-2026-11-fixing-it",
    summary: `Finding ${i}`, classification: "defect", status: "open",
  }));
  const html = defectsScreen({ ...READ, findings: many }, "all");
  assert.match(html, /60 findings across every goal are classified a defect or a regression; the 25 newest are below\./);
  assert.match(html, /35 more are not shown here\./);
  assert.match(html, /Finding 0/);
  assert.equal(html.includes("Finding 30"), false);
  // Under the cap, nothing is said about anything being left out.
  const few = defectsScreen({ ...READ, findings: many.slice(0, 3) }, "all");
  assert.match(few, /3 findings across every goal are classified a defect or a regression\./);
  assert.equal(few.includes("more are not shown here"), false);
});
