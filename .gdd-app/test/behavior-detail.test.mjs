// Process designer: Rodney Willis
// Ports BehaviorDetail's defect report text, reporter, and the list of
// goals preserving the behavior — read-only, so Amend and Report-a-defect,
// the two write actions the prototype offered alongside them, are absent.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { behaviorDetailScreen } from "../client/behavior-detail.js";

function group(behaviors, name = "Area") {
  return { name, children: [], behaviors };
}

// verifies: B-ebc4596e
test("a refusal renders as itself, not a blank or crashing screen", () => {
  const html = behaviorDetailScreen({ ok: false, code: "no_such_behavior", message: "no behavior matches x" });
  assert.match(html, /no_such_behavior/);
});

// verifies: B-e3c29776
test("the behavior's id, statement, status, and applies_to are shown", () => {
  const html = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "A rate-limited client receives 429 within three requests.", status: "active", applies_to: ["src/api/limiter.ts"] },
  ])] });
  assert.match(html, /B-x/);
  assert.match(html, /A rate-limited client receives 429/);
  assert.match(html, /active/);
  assert.match(html, /src\/api\/limiter\.ts/);
});

// verifies: B-0a60ea52
test("a behavior found nested under a child group is still found", () => {
  const html = behaviorDetailScreen({ ok: true, groups: [{
    name: "Root", behaviors: [], children: [group([{ id: "B-nested", statement: "S", status: "active", applies_to: [] }], "Child")],
  }] });
  assert.match(html, /B-nested/);
});

// verifies: B-7d4870d5
test("a defect shows its report and reporter; a behavior with none says so", () => {
  const withDefect = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "S", status: "active", applies_to: [], defect: { report: "leaks a session token", reported_by: "Rodney Willis", at: "2026-08-20T00:00:00Z" } },
  ])] });
  assert.match(withDefect, /leaks a session token/);
  assert.match(withDefect, /Rodney Willis/);

  const withoutDefect = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-y", statement: "S", status: "active", applies_to: [] },
  ])] });
  assert.match(withoutDefect, /no (open )?defect/i);
});

// verifies: B-373b7cdd
test("every goal preserving the behavior is shown as a link; none preserving says so", () => {
  const withGoals = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "S", status: "active", applies_to: [], preserving_goals: [
      { goal_id: "GOAL-2026-08-x", constraint_id: "CON-0001", statement: "S" },
    ] },
  ])] });
  assert.match(withGoals, /href="#\/goal\/GOAL-2026-08-x"/);

  const withoutGoals = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-y", statement: "S", status: "active", applies_to: [], preserving_goals: [] },
  ])] });
  assert.match(withoutGoals, /no.*(goal|preserv)/i);
});

// verifies: B-e1a66bd2
test("no write control — nothing offering to Amend or Report a defect — is present anywhere", () => {
  const html = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "S", status: "active", applies_to: [] },
  ])] });
  for (const forbidden of ["Amend", "Report a defect"]) {
    assert.doesNotMatch(html, new RegExp(`>${forbidden}<`), `a ${forbidden} control leaked onto the read-only detail screen`);
  }
});

// verifies: B-ff1d9a72
test("a stale behavior says so, with the commit that overtook it", () => {
  const html = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "S", status: "active", applies_to: [], stale: { since_commit: "abc1234", since_date: "2026-08-20T00:00:00Z", path: "src/x.ts" } },
  ])] });
  assert.match(html, /stale/i);
  assert.match(html, /abc1234/);
});

// The V2 reshape, additive: the screen gains where the rule sits in the
// product and the display state section 2 fixes, and loses nothing it had.
// verifies: B-e87316b2
test("the outcome the behavior supports is shown, statement first", () => {
  const html = behaviorDetailScreen({ ok: true, groups: [{
    name: "Control surface (.gdd-app)", area_id: "AREA-control-surface", behaviors: [],
    children: [{
      name: "O-9eea3ac4 — The app changes state only through a shown controller command.",
      outcome_id: "O-9eea3ac4", outcome_status: "confirmed", children: [],
      behaviors: [{ id: "B-x", statement: "S", status: "active", applies_to: [] }],
    }],
  }] });
  // The statement reads before the identifier, and the area is named beside it.
  assert.match(html, /Supports[\s\S]{0,80}The app changes state only through a shown controller command\./);
  assert.match(html, /O-9eea3ac4/);
  assert.match(html, /Control surface \(\.gdd-app\)/);
  // The group label's own "O-… — " prefix is not shown twice.
  assert.equal(/O-9eea3ac4 — The app changes/.test(html), false);
});

// verifies: B-e87316b2
test("a behavior under no outcome says so rather than showing a blank line", () => {
  const html = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "S", status: "active", applies_to: [] },
  ])] });
  assert.match(html, /No outcome in the catalog names this behavior\./);
});

// verifies: B-e87316b2
test("an open defect draws the red display state whatever the record's status says", () => {
  const withDefect = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "S", status: "active", applies_to: [], defect: { report: "r", reported_by: "Rodney Willis", at: "2026-11-01T10:00:00.000Z" } },
  ])] });
  assert.match(withDefect, /Open defect/);
  // And it offers the way back to the screen that sent the reader here.
  assert.match(withDefect, /href="#\/defects"/);
  const clean = behaviorDetailScreen({ ok: true, groups: [group([
    { id: "B-x", statement: "S", status: "active", applies_to: [] },
  ])] });
  assert.equal(clean.includes("Open defect"), false);
  assert.match(clean, /Running/);
  // A rule with no defect was not reached from Defects, so that link is absent.
  assert.equal(clean.includes('href="#/defects"'), false);
});
