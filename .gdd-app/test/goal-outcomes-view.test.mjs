// Process designer: Rodney Willis
// The goal detail and the batch-accept form show each goal's outcomes, read
// from status, with proposed ones highlighted; neither writes.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { goalDetailScreen, outcomesList } from "../client/goal-detail.js";
import { acceptForm, acceptOutcomes } from "../client/accept.js";

const STATUS = {
  ok: true, goal_id: "GOAL-a", title: "A", status: "satisfied", risk: { level: "lightweight" },
  outcomes: [
    { id: "O-7d21e0a4", statement: "People see <it>.", status: "proposed", area_id: "AREA-x", relation: "delivered", supporting: ["B-1"] },
    { id: "O-11111111", statement: "Goals close honestly.", status: "confirmed", area_id: "AREA-y", relation: "changed", supporting: [] },
  ],
};

// verifies: B-31c84012
test("goal detail lists each outcome with statement, area, status and relation, and highlights a proposed one with the review commands", () => {
  const html = goalDetailScreen(STATUS);
  assert.match(html, /<h2>Outcomes<\/h2>/);
  // Both are on the screen. They are no longer in that order: the V2 Goal
  // screen puts Next action in the Progress tab and Outcomes in the tab beside
  // it, so the Progress panel is emitted first. B-31c84012 says the outcomes a
  // goal names are readable on its screen, which this still holds; it never
  // said where on the screen they sit.
  assert.ok(html.includes("<h2>Outcomes</h2>"));
  assert.ok(html.includes("<h2>Next action</h2>"));
  assert.match(html, /<li class="row outcome outcome-proposed" data-outcome="O-7d21e0a4" data-outcome-status="proposed">/);
  assert.match(html, /People see &lt;it&gt;\./);
  assert.match(html, /AREA-x · delivered/);
  assert.match(html, /awaiting your review/);
  assert.match(html, /<li class="row outcome" data-outcome="O-11111111" data-outcome-status="confirmed">/);
  assert.match(html, /AREA-y · changed/);
  assert.match(html, /gdd outcome confirm --outcome O --approved-by NAME/);
  assert.match(html, /gdd outcome reject --outcome O --reason WHY --approved-by NAME/);
  // No control on the screen reviews an outcome.
  assert.doesNotMatch(html, /data-outcome-action|<button[^>]*outcome/);
});

// verifies: B-31c84012
test("a technical goal shows its reason, a goal with none says so, and an unread status says it could not be read", () => {
  assert.equal(outcomesList({ technical: "internal cleanup with no user change" }), '<p class="outcome-technical">Technical — internal cleanup with no user change</p>');
  assert.match(outcomesList({ ok: true, outcomes: [] }), /names no outcome/);
  assert.match(outcomesList({ ok: false, code: "no_such_goal", message: "gone" }), /could not be read: no_such_goal gone/);
  assert.doesNotMatch(outcomesList({ ok: true, outcomes: [STATUS.outcomes[1]] }), /outcome-review/);
});

// verifies: B-31c84012
test("the batch-accept form lists each eligible goal's outcomes, reading until they land, and skips ineligible rows", () => {
  const goals = [{ id: "GOAL-a", status: "satisfied" }, { id: "GOAL-b", status: "active" }];
  const loading = acceptForm({ goals, goalIds: ["GOAL-a", "GOAL-b"], from: "list" });
  assert.match(loading, /<div id="accept-outcomes"><h3>What these goals are for<\/h3><div class="accept-outcomes-goal" data-goal="GOAL-a">/);
  assert.match(loading, /Reading outcomes…/);
  assert.doesNotMatch(loading, /accept-outcomes-goal" data-goal="GOAL-b"/);
  const read = acceptForm({ goals, goalIds: ["GOAL-a", "GOAL-b"], from: "list", outcomes: { "GOAL-a": STATUS } });
  assert.match(read, /outcome-proposed" data-outcome="O-7d21e0a4"/);
  assert.doesNotMatch(read, /Reading outcomes…/);
  assert.equal(acceptOutcomes([], {}), "");
});
