// Process designer: Rodney Willis
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { tabsScreen } from "../client/tabs.js";

// verifies: B-14d91126
test("every tab gets a button and a panel, in the same order given", () => {
  const html = tabsScreen([
    { id: "a", label: "A", html: "<p>content a</p>" },
    { id: "b", label: "B", html: "<p>content b</p>" },
  ]);
  assert.match(html, /data-tab="a"[^>]*>A</);
  assert.match(html, /data-tab="b"[^>]*>B</);
  assert.match(html, /data-panel="a"[^>]*>[\s\S]*content a/);
  assert.match(html, /data-panel="b"[^>]*>[\s\S]*content b/);
});

// verifies: B-14d91126
test("only the first panel is visible by default, and only the first button is marked selected", () => {
  const html = tabsScreen([
    { id: "a", label: "A", html: "first" },
    { id: "b", label: "B", html: "second" },
  ]);
  const panelA = html.match(/<div class="tab-panel" data-panel="a"([^>]*)>/)[1];
  const panelB = html.match(/<div class="tab-panel" data-panel="b"([^>]*)>/)[1];
  assert.doesNotMatch(panelA, /hidden/, "the first panel should start visible");
  assert.match(panelB, /hidden/, "every panel but the first should start hidden");
  assert.match(html, /data-tab="a" role="tab" aria-selected="true"/);
  assert.match(html, /data-tab="b" role="tab" aria-selected="false"/);
});

// verifies: B-14d91126
test("a single tab still renders a bar, visible and selected", () => {
  const html = tabsScreen([{ id: "only", label: "Only", html: "content" }]);
  assert.match(html, /aria-selected="true"/);
  assert.doesNotMatch(html, /hidden/);
});

// verifies: B-5fad42dc
test("tab content is passed through unescaped — callers are responsible for escaping their own text", () => {
  const html = tabsScreen([{ id: "a", label: "A", html: "<em>already html</em>" }]);
  assert.match(html, /<em>already html<\/em>/);
});
