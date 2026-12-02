// Process designer: Rodney Willis
// The audit panel must reproduce `gdd audit --all` exactly, per predicate, for
// every goal. It renders the controller's own audit output rather than
// recomputing anything, so "exactly" is a property of not touching the numbers
// on the way to the screen.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { auditScreen } from "../client/audit.js";
import { fileURLToPath } from "node:url";
import { invoke } from "../lib/commands.mjs";

const workspace = fileURLToPath(new URL("../../", import.meta.url)).replace(/[\\/]$/, "");

// verifies: B-8014138a
test("every goal and every predicate the controller reports appears on the panel", () => {
  const data = invoke(workspace, "audit", ["--all"]);
  assert.equal(data.command, "audit");
  const html = auditScreen(data);
  for (const goal of data.goals) {
    assert.match(html, new RegExp(goal.goal_id), `${goal.goal_id} is missing`);
    for (const check of goal.checks) {
      assert.match(html, new RegExp(check.id), `${goal.goal_id}/${check.id} is missing`);
    }
  }
});

// verifies: B-ca4435bb
test("a passed predicate and a failed one are visually distinct, and the word ships with the mark", () => {
  const html = auditScreen({
    ok: false,
    goals: [{ goal_id: "GOAL-x", status: "active", passed: false, checks: [
      { id: "graph_integrity", applicable: true, passed: true, errors: [] },
      { id: "work_terminal", applicable: true, passed: false, errors: ["work in flight: WORK-0001 (ready)"] },
      { id: "constraint_evidence", applicable: false, passed: true, errors: [] },
    ] }],
  });
  assert.match(html, /graph_integrity[\s\S]*passed/);
  assert.match(html, /work_terminal[\s\S]*failed/);
  assert.match(html, /constraint_evidence[\s\S]*(inapplicable|not applicable|n\/a)/i);
  // Every error string the controller returned must reach the page verbatim.
  assert.match(html, /work in flight: WORK-0001 \(ready\)/);
});

// verifies: B-ca4435bb
test("an inapplicable predicate is distinguished from a passed one, not folded into it", () => {
  // work_terminal at 100% and constraint_evidence with no constraints must not
  // read the same, or a goal with nothing to check looks identical to one that
  // was actually verified.
  const html = auditScreen({
    ok: true,
    goals: [{ goal_id: "GOAL-y", status: "active", passed: true, checks: [
      { id: "constraint_evidence", applicable: false, passed: true, errors: [] },
    ] }],
  });
  const passedMark = /passed/i.test(html);
  const inapplicableMark = /inapplicable|not applicable|n\/a/i.test(html);
  assert.ok(inapplicableMark, "no inapplicable marker rendered");
});

// verifies: B-8014138a
test("a goal's overall passed state is shown, and disagrees visibly when a check fails", () => {
  const data = invoke(workspace, "audit", ["--all"]);
  const html = auditScreen(data);
  const failing = data.goals.filter((goal) => goal.passed === false);
  for (const goal of failing) {
    assert.match(html, new RegExp(`${goal.goal_id}[\\s\\S]{0,400}(failed|does not pass|blocked)`, "i"));
  }
});

// verifies: B-c2e543db
test("an empty audit is a stated state", () => {
  const html = auditScreen({ ok: true, goals: [] });
  assert.match(html, /no goals|nothing to audit/i);
});

// verifies: B-ebc4596e
test("a refusal renders as itself", () => {
  const html = auditScreen({ ok: false, code: "unreadable_state", message: "cannot read the graph" });
  assert.match(html, /unreadable_state/);
});

const ALL_PREDICATE_IDS = [
  "graph_integrity", "work_terminal", "criterion_evidence", "constraint_evidence",
  "blocking_findings", "pending_decisions", "invalidation_closure", "preserved_behavior_defects",
  "from_defect_resolution", "retry_exhaustion", "independent_review", "certification_required",
  "trust_boundary", "recovery", "accessibility", "deployment",
];

// verifies: B-51ff49a4
test("every one of the sixteen predicate ids carries a one-line plain-English explanation", () => {
  const html = auditScreen({
    ok: true,
    goals: [{ goal_id: "GOAL-x", status: "active", passed: true, checks: ALL_PREDICATE_IDS.map((id) => ({ id, applicable: true, passed: true, errors: [] })) }],
  });
  for (const id of ALL_PREDICATE_IDS) {
    const row = html.match(new RegExp(`<li class="audit-check" data-check="${id}">[^]*?</li>`))[0];
    assert.ok(/audit-explain/.test(row), `${id}'s row carries no explanation`);
    const explanation = row.match(/class="audit-explain">([^<]+)</)[1];
    assert.ok(explanation.length > 10, `${id}'s explanation reads as empty or trivial: "${explanation}"`);
  }
});

// verifies: B-51ff49a4
test("the live controller audit's own predicate ids are all covered by an explanation", () => {
  const data = invoke(workspace, "audit", ["--all"]);
  const html = auditScreen(data);
  const liveIds = new Set(data.goals.flatMap((goal) => goal.checks.map((check) => check.id)));
  for (const id of liveIds) {
    const row = html.match(new RegExp(`data-check="${id}">[^]*?</li>`))[0];
    assert.ok(/audit-explain/.test(row), `${id} (seen in live audit output) carries no explanation`);
  }
});
