// Process designer: Rodney Willis
// The audit panel renders `gdd audit --all` unchanged. "Reproduces exactly" is
// a property of never touching the numbers between the controller and the
// screen — this file computes nothing, only marks.
import { escapeHtml, statusChip, itemReference } from "./render.js";

// governs: B-ebc4596e
function refusal(data) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(data.code || "refused")}</p>`
    + `<p>${escapeHtml(data.message || "the controller refused this read")}</p></div>`;
}

// governs: B-51ff49a4
// One line per predicate id, ported from the prototype's own CHECK_EXPLAIN
// for the 14 it already names, and written fresh for the 2 it predates
// (from_defect_resolution, certification_required — added by
// GOAL-2026-08-adversarial-certification, after the prototype was authored).
const CHECK_EXPLAIN = {
  graph_integrity: "Every node and edge in the goal graph resolves.",
  work_terminal: "No work item is still in flight.",
  criterion_evidence: "Every success criterion carries current passing evidence.",
  constraint_evidence: "Every constraint, including each preserved behavior, carries current passing evidence.",
  blocking_findings: "No blocking finding is open.",
  pending_decisions: "No decision is waiting on a person.",
  invalidation_closure: "Nothing invalidated is still being relied on.",
  preserved_behavior_defects: "No behavior this goal preserves carries an open defect. Evaluated only while the goal is live.",
  from_defect_resolution: "The behaviour this goal names as the bug it fixes is retired or cleared. Evaluated only while the goal is live.",
  retry_exhaustion: "No work item has burned through its retry limit.",
  independent_review: "Medium and high risk need review evidence, and a migration trigger needs a rehearsal.",
  certification_required: "Certification evidence is current and passing, for a goal stamped certification_required.",
  trust_boundary: "Security evidence, when the goal touches auth, secrets, or regulated data.",
  recovery: "Recovery evidence, for stateful or high-consequence delivery.",
  accessibility: "Accessibility evidence, when the change is user-facing.",
  deployment: "Deployment evidence, for stateful or high-consequence delivery.",
};

/**
 * A check's mark. Three states, not two: `applicable: false` is not the same
 * as passing, and folding it into "passed" would make a goal with nothing to
 * check look identical to one that was actually verified.
 */
// governs: B-ca4435bb
function checkMark(check) {
  if (!check.applicable) return '<span class="chip chip-held" data-audit="inapplicable">inapplicable</span>';
  return check.passed
    ? '<span class="chip chip-good" data-audit="passed">passed</span>'
    : '<span class="chip chip-critical" data-audit="failed">failed</span>';
}

// governs: B-ca4435bb, B-51ff49a4
function checkRow(check) {
  const errors = (check.errors || []).map((error) => `<li>${escapeHtml(error)}</li>`).join("");
  const explanation = CHECK_EXPLAIN[check.id] || "No explanation is recorded for this predicate yet.";
  return `<li class="audit-check" data-check="${escapeHtml(check.id)}">
    ${itemReference(check.id, CHECK_EXPLAIN[check.id], { source: "audit predicate explanation" })}
    ${checkMark(check)}
    <span class="audit-explain">${escapeHtml(explanation)}</span>
    ${errors ? `<ul class="audit-errors">${errors}</ul>` : ""}
  </li>`;
}

// governs: B-8014138a
function goalPanel(goal) {
  const verdict = goal.passed
    ? '<span class="chip chip-good">audit passes</span>'
    : '<span class="chip chip-critical">audit does not pass</span>';
  return `<section class="audit-goal" data-goal="${escapeHtml(goal.goal_id)}">
    <h2>${itemReference(goal.goal_id, goal.title, { source: "audit.goals" })} ${statusChip(goal.status)} ${verdict}</h2>
    <ul class="audit-checks">${(goal.checks || []).map(checkRow).join("")}</ul>
  </section>`;
}

// governs: B-ebc4596e, B-8014138a, B-c2e543db
export function auditScreen(data) {
  if (!data.ok && !data.goals) return `<h1>Audit</h1>${refusal(data)}`;
  const goals = data.goals || [];
  if (!goals.length) return `<h1>Audit</h1><p class="empty">No goals to audit.</p>`;
  return `<h1>Audit</h1><p class="lede">${goals.length} goals, every predicate `
    + `from \`gdd audit --all\`, unchanged.</p>${goals.map(goalPanel).join("")}`;
}
