// Process designer: Rodney Willis
// Section 2 of the prototype is one table, and these are the claims every
// screen then leans on: the six states say the right words, a status the app
// does not recognise draws as itself rather than as nothing, and the roll-up
// order puts the person's own decision first.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  BEYOND_SECTION_2,
  COLLAPSED_ORDER,
  DISPLAY_STATES,
  GLYPHS,
  chip,
  collapsedCounts,
  defectOrigin,
  displayFor,
  dot,
  rollup,
  unknownDisplay,
  dotHtml,
  chipHtml,
} from "../client/status-vocab.js";
import { fakeDocument } from "./dom-fake.mjs";
import { escapeHtml } from "../client/render.js";

// verifies: B-b61a072b
test("the six states of section 2 carry its words, colours and dot forms", () => {
  assert.equal(displayFor("active").label, "Running");
  assert.equal(displayFor("active").color, "var(--color-status-info)");
  assert.equal(displayFor("active").halo, true);

  assert.equal(displayFor("satisfied").label, "Satisfied, needs your OK");
  assert.equal(displayFor("satisfied").color, "var(--color-warning)");

  assert.equal(displayFor("accepted").label, "Accepted");
  assert.equal(displayFor("accepted").color, "var(--color-status-success)");

  assert.equal(displayFor("ready").label, "Queued");
  assert.equal(displayFor("ready").fill, "hollow");

  assert.equal(displayFor("unemitted").label, "Not a goal yet");
  assert.equal(displayFor("unemitted").fill, "dashed");

  assert.equal(displayFor("failed").label, "Open defect");
  assert.equal(displayFor("failed").color, "var(--color-caution)");
});

// verifies: B-b61a072b
test("only running carries the halo", () => {
  const haloed = Object.values(DISPLAY_STATES).filter((state) => state.halo).map((state) => state.key);
  assert.deepEqual(haloed, ["running"]);
});

// verifies: B-61fd820f
test("an open defect overrides whatever status the record carries", () => {
  assert.equal(displayFor("accepted", { defect: true }).key, "defect");
  assert.equal(displayFor("active", { defect: true }).key, "defect");
});

// verifies: B-b61a072b
test("the two states beyond section 2 are named, not slipped in", () => {
  assert.deepEqual(BEYOND_SECTION_2, ["held", "struck"]);
  assert.equal(displayFor("blocked").key, "held");
  assert.equal(displayFor("awaiting_human").key, "held");
  assert.equal(displayFor("cancelled").key, "struck");
});

// verifies: B-b61a072b
test("a status the app does not recognise draws as itself and says so", () => {
  const display = unknownDisplay("quarantined");
  assert.equal(display.unknown, true);
  assert.equal(display.label, "quarantined");
  // Not written by the controller today, so the app is not merely behind.
  assert.equal(display.controller_knows, false);

  // The same branch, reached the way a screen would reach it.
  assert.equal(displayFor("quarantined").unknown, true);
  assert.equal(displayFor(undefined).label, "no status");
  assert.equal(displayFor(42).unknown, true);
  assert.equal(displayFor("   ").label, "no status");
});

// verifies: B-b61a072b
test("a status the controller can write but this table has not mapped says the app is behind", () => {
  // `verified` IS mapped; `invalidated` is too. Pick one from the controller's
  // own vocabulary and assert the flag, not the mapping, so this stays true as
  // the table grows.
  const display = unknownDisplay("open");
  assert.equal(display.controller_knows, true);
});

// verifies: B-a1b6075a
test("the roll-up puts the person's own decision first, then running, then unfinished", () => {
  const { satisfied, running, queued, accepted, unplanned, held } = DISPLAY_STATES;
  assert.equal(rollup([accepted, running, satisfied]).key, "satisfied");
  assert.equal(rollup([accepted, running]).key, "running");
  assert.equal(rollup([accepted, queued]).key, "queued");
  assert.equal(rollup([accepted, unplanned]).key, "queued");
  assert.equal(rollup([accepted, held]).key, "queued");
  assert.equal(rollup([accepted, accepted]).key, "accepted");
});

// verifies: B-a1b6075a
test("a thread with no goals at all rolls up to queued, not to finished", () => {
  assert.equal(rollup([]).key, "queued");
  assert.equal(rollup(undefined).key, "queued");
});

// verifies: B-a1b6075a
test("an unreadable row does not roll up as finished", () => {
  assert.equal(rollup([DISPLAY_STATES.accepted, unknownDisplay("???")]).key, "queued");
});

// verifies: B-61fd820f, B-a1b6075a
test("a defect-rooted thread is red while open, then takes its fix goals' colour", () => {
  assert.equal(defectOrigin({ defectOpen: true }).key, "defect");
  assert.equal(defectOrigin({ defectOpen: true }).note, null);

  const fixing = defectOrigin({ defectOpen: false, fixDisplays: [DISPLAY_STATES.satisfied] });
  assert.equal(fixing.key, "satisfied");
  assert.equal(fixing.note, "fixed, not accepted");

  const closed = defectOrigin({ defectOpen: false, fixDisplays: [DISPLAY_STATES.accepted] });
  assert.equal(closed.key, "accepted");
  assert.equal(closed.note, "closed");
});

// verifies: B-a1b6075a
test("a collapsed row counts its pills in the order the screen draws them", () => {
  assert.deepEqual(COLLAPSED_ORDER, ["defect", "satisfied", "running", "queued", "unplanned", "accepted"]);
  const counts = collapsedCounts([
    DISPLAY_STATES.running,
    DISPLAY_STATES.running,
    DISPLAY_STATES.accepted,
    DISPLAY_STATES.held,
    unknownDisplay("???"),
  ]);
  assert.equal(counts.running, 2);
  assert.equal(counts.accepted, 1);
  // held and unknown have no pill of their own: to a reader they are left to do.
  assert.equal(counts.queued, 2);
  assert.deepEqual(Object.keys(counts), COLLAPSED_ORDER);
});

// verifies: B-b61a072b
test("the dot carries its word, not only its colour", () => {
  const doc = fakeDocument();
  const node = dot(doc, displayFor("satisfied"));
  assert.equal(node.getAttribute("aria-label"), "Satisfied, needs your OK");
  assert.equal(node.style.getPropertyValue("--dot-color"), "var(--color-warning)");
  assert.ok(node.className.includes("sc-fill-filled"));
  assert.ok(!node.className.includes("sc-halo"));
  assert.ok(dot(doc, displayFor("active")).className.includes("sc-halo"));
});

// verifies: B-b61a072b
test("the chip shows the glyph and the word together", () => {
  const doc = fakeDocument();
  const node = chip(doc, displayFor("active"));
  assert.ok(node.textContent.includes(GLYPHS.running));
  assert.ok(node.textContent.includes("Running"));
  assert.equal(node.className, "status-chip sc-running");

  // The tone chips in app.css already own .chip-held and .chip-struck with a
  // different meaning; the display chip must not land on them.
  const held = chip(doc, displayFor("blocked"));
  assert.ok(!held.className.split(/\s+/).includes("chip-held"));
});

// verifies: B-b61a072b
test("a chip can carry an extra phrase without losing its own word", () => {
  const doc = fakeDocument();
  const node = chip(doc, displayFor("satisfied"), { extra: "2 goals" });
  assert.ok(node.textContent.includes("Satisfied, needs your OK"));
  assert.ok(node.textContent.includes("2 goals"));
});

// verifies: B-cd7fdcb3
test("the string dot and chip say the same thing as the DOM pair, field by field", () => {
  const doc = fakeDocument();
  // Every display state, plus the unknown branch: a drift in one state is as
  // bad as a drift in all of them.
  const displays = [...Object.values(DISPLAY_STATES), unknownDisplay("invented_status")];
  for (const display of displays) {
    const node = dot(doc, display);
    const html = dotHtml(display);
    assert.equal(html.includes(`class="${node.className}"`), true, `${display.key} dot class`);
    assert.equal(html.includes(`--dot-color: ${node.style.getPropertyValue("--dot-color")}`), true, `${display.key} dot colour`);
    assert.equal(html.includes(`aria-label="${escapeHtml(node.attributes.get("aria-label"))}"`), true, `${display.key} dot label`);

    const chipNode = chip(doc, display, { extra: "2 goals" });
    const chipMarkup = chipHtml(display, { extra: "2 goals" });
    assert.equal(chipMarkup.includes(`class="${chipNode.className}"`), true, `${display.key} chip class`);
    assert.equal(chipMarkup.includes(`--chip-color: ${chipNode.style.getPropertyValue("--chip-color")}`), true, `${display.key} chip colour`);
    // The glyph and the word, in that order, exactly as the nodes carry them.
    const word = chipNode.children.find((child) => child.className === "sc-word");
    const glyph = chipNode.children.find((child) => child.className === "sc-glyph");
    // The string renderer escapes what it writes, so the comparison is
    // against the escaped form of the same text, not against raw markup: the
    // running glyph is ">" and must reach the page as &gt;.
    assert.equal(chipMarkup.includes(`>${escapeHtml(glyph.textContent)}</span>`), true, `${display.key} chip glyph`);
    assert.equal(chipMarkup.includes(`class="sc-word">${escapeHtml(word.textContent)}</span>`), true, `${display.key} chip word`);
  }
});

// verifies: B-cd7fdcb3
test("a display state's own text cannot inject markup through the string renderer", () => {
  const html = chipHtml({ key: "k", label: "<script>x</script>", color: "red", fill: "filled", halo: false, glyph: "<b>" });
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<b>/);
});
