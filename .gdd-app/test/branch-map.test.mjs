// Process designer: Rodney Willis
// The branch map's geometry, asserted without a browser.
//
// The point of separating geometry from markup is that a later edit which
// moves a lane breaks a test rather than a screen nobody reopened. The
// numbers started as the prototype's own `homeBX`; the map is wider now,
// because the thread's name became a header over the row instead of a column
// beside it and that width went to the columns whose text was being cut.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HOME, THREAD, TOP, buildBranch, forkPath, branchHtml, columnsHtml, legendHtml,
} from "../client/branch-map.js";

const thread = (over = {}) => ({
  key: "I-1", kind: "idea", title: "A thread",
  idea: { id: "I-1", title: "An idea", lifecycle: "open" },
  plans: [{ plan: "p.md", title: "A plan", status: "Specifying" }],
  goals: [], slices: [], ...over,
});

const goal = (id, status, over = {}) => ({ id, title: id, status, release: "REL-1", ...over });

// verifies: B-beebf84b
test("the home geometry leaves the goal label clear of the Accepted column", () => {
  assert.deepEqual(HOME.bx, { idea: 18, plan: 220, goal: 450, acc: 1240 });
  assert.equal(HOME.lh, 44);
  assert.equal(HOME.gw, 660);
  assert.equal(TOP, 62);
  assert.equal(HOME.labelEnd, 1126);
  // "Your OK" is drawn at acc - 98, so a goal label running past that would
  // sit under it. The gap is the one number holding the two apart.
  assert.ok(HOME.labelEnd <= HOME.bx.acc - 104, "the goal label ends before the Your OK label starts");
  assert.ok(THREAD.labelEnd <= THREAD.bx.acc - 104);
});

// verifies: B-beebf84b
test("a thread screen draws the same map at its own, roomier geometry", () => {
  assert.deepEqual(THREAD.bx, { idea: 18, plan: 240, goal: 470, acc: 1300 });
  assert.equal(THREAD.lh, 48);
  assert.equal(THREAD.gw, 700);
});

// verifies: B-beebf84b
test("lane n sits at TOP + n * the lane height, at either size", () => {
  assert.equal(HOME.laneY(0), 62);
  assert.equal(HOME.laneY(3), 62 + 3 * 44);
  assert.equal(THREAD.laneY(3), 62 + 3 * 48);
});

// verifies: B-beebf84b
test("a fork into the same lane is a straight line; into another it turns once", () => {
  assert.equal(forkPath(220, 0, 0, 450), "M220 62 L450 62");
  assert.equal(forkPath(220, 0, 1, 450), "M220 62 L220 96 Q220 106 230 106 L450 106");
});

// verifies: B-beebf84b
test("a fork at the thread geometry uses that geometry's lanes", () => {
  assert.equal(forkPath(240, 0, 1, 470, THREAD), "M240 62 L240 100 Q240 110 250 110 L470 110");
});

// verifies: B-beebf84b
test("a satisfied goal runs a dashed line to a dashed stop in the Accepted column", () => {
  const branch = buildBranch(thread({ goals: [goal("G-1", "satisfied")] }));
  const toAccepted = branch.paths.find((p) => p.d.startsWith("M1130"));
  assert.ok(toAccepted, "a satisfied goal draws a path from the label's right edge");
  assert.equal(toAccepted.dashed, true);
  const stop = branch.stops.find((s) => s.cx === HOME.bx.acc);
  assert.equal(stop.dashed, true);
  assert.equal(stop.hollow, true);
  assert.ok(branch.labels.some((l) => l.text === "Your OK"));
});

// verifies: B-beebf84b
test("an accepted goal runs a solid line to a filled stop, and asks for nothing", () => {
  const branch = buildBranch(thread({ goals: [goal("G-1", "accepted")] }));
  const toAccepted = branch.paths.find((p) => p.d.startsWith("M1130"));
  assert.equal(toAccepted.dashed, false);
  const stop = branch.stops.find((s) => s.cx === HOME.bx.acc);
  assert.equal(stop.hollow, false);
  assert.equal(branch.labels.some((l) => l.text === "Your OK"), false);
});

// verifies: B-beebf84b
test("a queued goal reaches no Accepted column at all", () => {
  const branch = buildBranch(thread({ goals: [goal("G-1", "ready")] }));
  assert.equal(branch.stops.some((s) => s.cx === HOME.bx.acc), false);
});

// verifies: B-beebf84b
test("an open idea with a plan keeps a dashed remainder lane below its goals", () => {
  const branch = buildBranch(thread({ goals: [goal("G-1", "accepted"), goal("G-2", "accepted")] }));
  assert.equal(branch.lanes, 3);
  assert.ok(branch.labels.some((l) => l.text === "the rest of the idea"));
});

// verifies: B-beebf84b
test("a closed idea has no remainder, and nor does a thread asked to omit it", () => {
  const closed = buildBranch(thread({ idea: { id: "I-1", title: "An idea", lifecycle: "parked" }, goals: [goal("G-1", "accepted")] }));
  assert.equal(closed.labels.some((l) => l.text === "the rest of the idea"), false);
  const hidden = buildBranch(thread({ goals: [goal("G-1", "accepted")] }), { showRemainder: false });
  assert.equal(hidden.labels.some((l) => l.text === "the rest of the idea"), false);
});

// verifies: B-beebf84b
test("a thread that starts at a goal forks from nothing and still draws its lanes", () => {
  const branch = buildBranch({ key: "G-1", kind: "goal", title: "G-1", idea: null, plans: [], goals: [goal("G-1", "running")], slices: [] });
  assert.equal(branch.paths.length, 0);
  assert.equal(branch.stops.length, 1);
  assert.equal(branch.stops[0].cx, HOME.bx.goal);
});

// verifies: B-beebf84b
test("the canvas is as tall as its lanes, at whichever geometry drew it", () => {
  const goals = [goal("G-1", "running"), goal("G-2", "running")];
  const home = buildBranch(thread({ goals, idea: null }));
  const wide = buildBranch(thread({ goals, idea: null }), { geom: THREAD });
  assert.equal(home.height, 62 + 44 + 22);
  assert.equal(wide.height, 62 + 48 + 22);
  assert.equal(home.width, 1420);
  assert.equal(wide.width, 1480);
});

// verifies: B-beebf84b
test("the rendered SVG carries the branch's own width, not the home one", () => {
  const html = branchHtml(buildBranch(thread({ goals: [goal("G-1", "running")] }), { geom: THREAD }));
  assert.match(html, /<svg class="bm-svg" width="1480"/);
});

// verifies: B-beebf84b
test("column headings follow the geometry that drew them", () => {
  assert.match(columnsHtml(), /left:1210px">Accepted/);
  assert.match(columnsHtml(THREAD), /left:1270px">Accepted/);
});

// verifies: B-beebf84b
test("the legend names all six dot treatments the map uses", () => {
  const html = legendHtml();
  for (const word of ["Running", "Needs your OK", "Accepted", "Queued", "Not a goal yet", "Open defect"]) {
    assert.ok(html.includes(word), `the legend names ${word}`);
  }
});

// verifies: B-beebf84b
test("a title with markup in it is escaped, not rendered", () => {
  const html = branchHtml(buildBranch(thread({ goals: [goal("G-1", "running", { title: "<img src=x>" })] })));
  assert.equal(html.includes("<img src=x>"), false);
  assert.ok(html.includes("&lt;img src=x&gt;"));
});

// verifies: B-beebf84b
test("a goal's second line is its release alone, not the status the dot already carries", () => {
  const branch = buildBranch(thread({ goals: [goal("G-1", "satisfied")] }));
  const lane = branch.labels.find((l) => l.text === "G-1");
  assert.equal(lane.sub, "REL-1");
  const loose = buildBranch(thread({ goals: [goal("G-2", "satisfied", { release: null })] }));
  assert.equal(loose.labels.find((l) => l.text === "G-2").sub, "");
});
