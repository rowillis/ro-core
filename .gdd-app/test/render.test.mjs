// Process designer: Rodney Willis
// The shared pieces in client/render.js are pure functions from controller JSON
// to HTML, so what a screen says about state can be asserted without a browser.
// The list screens that used to be tested here are gone; what remains is the
// escaping and the status chips every screen draws through.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, planStatusChip, statusChip } from "../client/render.js";

// verifies: B-7d8a5ec9
test("text from state is escaped, never interpolated", () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  assert.equal(escapeHtml("a & b"), "a &amp; b");
  // A goal title is operator-supplied text and reaches every page through here.
  const chip = statusChip("<img onerror=1>");
  assert.doesNotMatch(chip, /<img/);
  assert.match(chip, /&lt;img/);
});

// verifies: B-d73c1362
test("a status chip carries the word, not only a colour", () => {
  const chip = statusChip("invalidated");
  assert.match(chip, /invalidated/);
  assert.match(chip, /void/, "the tone is not applied");
  // Four roles already sit at the colour-vision floor, so the word is required.
  for (const status of ["done", "blocked", "cancelled", "failed"]) {
    assert.match(statusChip(status), new RegExp(status));
  }
});

// verifies: B-d73c1362
test("a status the app cannot name is still shown, and marked unknown", () => {
  const chip = statusChip("something_new");
  assert.match(chip, /something_new/);
  assert.match(chip, /unknown/);
});

// verifies: B-7d7ad441
test("a plan document's own status draws through its own table, never as unknown", () => {
  for (const status of ["Planning", "Specifying", "Converted", "Closed"]) {
    const chip = planStatusChip(status);
    assert.match(chip, new RegExp(status));
    assert.doesNotMatch(chip, /chip-unknown/, `${status} rendered as chip-unknown`);
  }
  assert.match(planStatusChip("Something else"), /chip-unknown/);
});
