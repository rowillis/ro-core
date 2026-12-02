// Process designer: Rodney Willis
// Learn mode has one job and one trap. The job: point at anything and read
// what it is. The trap: while it is on, a click must explain rather than act —
// a Learn-mode click that also accepted a goal would be the worst possible
// bug in this app, so the suppression is asserted directly.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { HELP, chevron, learnMode, missingHelp, popoverFor, unusedHelp } from "../client/help.js";
import { fakeDocument } from "./dom-fake.mjs";

function helpful(doc, key) {
  const el = doc.createElement("button");
  el.setAttribute("data-help", key);
  doc.body.append(el);
  return el;
}

// verifies: B-4de1164e
// The prototype's table is 55 keys. `scope` is the fifty-sixth: the
// "all, with history" switch is this app's own control, not one the
// prototype had, and a control Learn mode cannot explain is a hole in it.
test("the help table is the prototype's 55 keys, plus this app's own scope switch", () => {
  assert.equal(Object.keys(HELP).length, 56);
  for (const [key, entry] of Object.entries(HELP)) {
    assert.ok(Array.isArray(entry), `${key} is not an array`);
    assert.ok(entry.length >= 2, `${key} has no body`);
    assert.ok(entry.length <= 4, `${key} has more than three paragraphs`);
    for (const part of entry) assert.equal(typeof part, "string");
  }
});

// verifies: B-573f4ed3
test("Learn mode turns on, marks the root, and turns off again", () => {
  const doc = fakeDocument();
  const learn = learnMode(doc);
  assert.equal(learn.on, false);
  learn.toggle();
  assert.equal(learn.on, true);
  assert.equal(doc.documentElement.getAttribute("data-learn"), "on");
  learn.toggle();
  assert.equal(learn.on, false);
  assert.equal(doc.documentElement.getAttribute("data-learn"), null);
});

// verifies: B-573f4ed3
test("a click while Learn mode is on explains and does not act", () => {
  const doc = fakeDocument();
  const learn = learnMode(doc);
  const el = helpful(doc, "accept");
  let prevented = false;
  let stopped = false;
  learn.enable();
  doc.dispatch("click", {
    target: el,
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, true, "the element's own action must not fire");
  assert.equal(stopped, true);
  const pop = doc.body.querySelector(".help-pop");
  assert.ok(pop, "no popover opened");
  assert.ok(pop.textContent.includes("Accept this goal"));
});

// verifies: B-573f4ed3
test("a click on empty space while Learn mode is on is still suppressed", () => {
  const doc = fakeDocument();
  const learn = learnMode(doc);
  const plain = doc.createElement("button");
  doc.body.append(plain);
  let prevented = false;
  learn.enable();
  doc.dispatch("click", { target: plain, preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true);
  assert.equal(doc.body.querySelector(".help-pop"), null);
});

// verifies: B-573f4ed3
test("Done keeps working while everything else is suppressed", () => {
  const doc = fakeDocument();
  const learn = learnMode(doc);
  learn.enable();
  const done = doc.body.querySelector(".learn-done");
  assert.ok(done, "no Done button");
  let prevented = false;
  doc.dispatch("click", { target: done, preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, false, "Done must not be suppressed by the mode it exits");
  done.dispatch("click", { stopPropagation() {} });
  assert.equal(learn.on, false);
});

// verifies: B-573f4ed3
test("Esc leaves Learn mode", () => {
  const doc = fakeDocument();
  const learn = learnMode(doc);
  learn.enable();
  doc.dispatch("keydown", { key: "Escape" });
  assert.equal(learn.on, false);
  assert.equal(doc.body.querySelector(".learn-bar"), null);
});

// verifies: B-573f4ed3
test("leaving takes the bar and the popover with it", () => {
  const doc = fakeDocument();
  const learn = learnMode(doc);
  const el = helpful(doc, "nav");
  learn.enable();
  doc.dispatch("click", { target: el, preventDefault() {}, stopPropagation() {} });
  assert.ok(doc.body.querySelector(".help-pop"));
  learn.disable();
  assert.equal(doc.body.querySelector(".help-pop"), null);
  assert.equal(doc.body.querySelector(".learn-bar"), null);
});

// verifies: B-573f4ed3
test("a click after Learn mode is off is not suppressed at all", () => {
  const doc = fakeDocument();
  const learn = learnMode(doc);
  const el = helpful(doc, "nav");
  learn.enable();
  learn.disable();
  let prevented = false;
  doc.dispatch("click", { target: el, preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, false);
});

// verifies: B-4de1164e
test("a help key with no entry says which key is missing", () => {
  const doc = fakeDocument();
  const anchor = helpful(doc, "no-such-key");
  const pop = popoverFor(doc, "no-such-key", HELP, anchor);
  assert.ok(pop.className.includes("help-pop-missing"));
  assert.ok(pop.textContent.includes("no-such-key"));
});

// verifies: B-4de1164e
test("missingHelp names every on-screen key the table does not carry", () => {
  const doc = fakeDocument();
  helpful(doc, "nav");
  helpful(doc, "ghost-one");
  helpful(doc, "ghost-two");
  assert.deepEqual(missingHelp(doc.documentElement), ["ghost-one", "ghost-two"]);
  assert.ok(unusedHelp(doc.documentElement).includes("accept"));
});

// verifies: B-4de1164e
test("the popover goes above its anchor when there is no room below", () => {
  const doc = fakeDocument({ innerHeight: 300 });
  const anchor = helpful(doc, "nav");
  anchor.rect = { top: 260, bottom: 280, left: 40, right: 100, width: 60, height: 20 };
  const pop = popoverFor(doc, "nav", HELP, anchor);
  assert.equal(pop.style.top, "92px");
  assert.equal(pop.style.left, "40px");
});

// verifies: B-3d33f6c3
test("one chevron, 20px, rotated by its own aria-expanded", () => {
  const doc = fakeDocument();
  const closed = chevron(doc, {});
  assert.equal(closed.getAttribute("aria-expanded"), "false");
  assert.equal(closed.className, "sc-chevron");
  assert.ok(closed.innerHTML.includes('width="20"'));
  const open = chevron(doc, { expanded: true, help: "threadToggle", label: "Collapse this thread" });
  assert.equal(open.getAttribute("aria-expanded"), "true");
  assert.equal(open.getAttribute("data-help"), "threadToggle");
  assert.equal(open.getAttribute("aria-label"), "Collapse this thread");
});
