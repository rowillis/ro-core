// Process designer: Rodney Willis
// Ports BehaviorDetail's defect report, reporter, and the list of goals
// preserving the behavior — read-only: Amend and Report-a-defect, the two
// write actions the prototype offered alongside them, are deliberately
// absent.
import { escapeHtml, statusChip, itemReference } from "./render.js";
import { chipHtml, displayFor } from "./status-vocab.js";

// governs: B-ebc4596e
function refusal(data) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(data.code || "refused")}</p>`
    + `<p>${escapeHtml(data.message || "the controller refused this read")}</p></div>`;
}

/**
 * The behavior, with the area and outcome it is filed under.
 *
 * The read nests a behavior inside its area group and its outcome group, so
 * the outcome it supports is not a field on the record — it is where the
 * record was found. Carried down the recursion rather than looked up after,
 * because the same id can only be found in one place.
 *
 * Exported because the Outcomes screen places a defect the same way: it has a
 * behavior id from `bugs` and needs the outcome the catalog files it under.
 */
// governs: B-0a60ea52, B-e87316b2
export function locate(groups, id, area = null, outcome = null) {
  for (const group of groups || []) {
    const here = {
      area: group.area_id ? { id: group.area_id, name: group.name } : area,
      outcome: group.outcome_id ? { id: group.outcome_id, name: group.name, status: group.outcome_status } : outcome,
    };
    const direct = (group.behaviors || []).find((b) => !id || b.id === id);
    if (direct) return { behavior: direct, ...here };
    const nested = locate(group.children, id, here.area, here.outcome);
    if (nested) return nested;
  }
  return null;
}

/**
 * The outcome's own statement. The read labels an outcome group
 * `<id> — <statement>`, which puts the identifier first; a person reads the
 * statement first, so the prefix comes off and itemReference puts the id back
 * where it belongs.
 */
// governs: B-e87316b2
function outcomeStatement(outcome) {
  const name = String(outcome.name || "");
  const prefix = `${outcome.id} — `;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

// governs: B-ebc4596e, B-e3c29776, B-7d4870d5, B-ff1d9a72, B-373b7cdd, B-e1a66bd2, B-e87316b2
export function behaviorDetailScreen(data) {
  if (!data.ok) return `<h1>Behavior</h1>${refusal(data)}`;
  const found = locate(data.groups);
  const behavior = found && found.behavior;
  if (!behavior) return `<h1>Behavior</h1>${refusal({ code: "not_found", message: "This behavior was not found." })}`;

  const defect = behavior.defect
    ? `<div class="refusal">
        <p><span class="chip chip-critical">open defect</span> <span class="meta">reported by ${escapeHtml(behavior.defect.reported_by)} on ${escapeHtml(behavior.defect.at)}</span></p>
        <p>${escapeHtml(behavior.defect.report)}</p>
        <p class="meta">A behavior carrying a defect is a description, not a requirement. Changing it is the point; leaving it alone is not the safe default.</p>
      </div>`
    : `<p class="empty">No open defect.</p>`;

  const stale = behavior.stale
    ? `<p class="meta">Stale since <code>${escapeHtml(behavior.stale.since_commit)}</code> (${escapeHtml(behavior.stale.since_date)}) touched <code>${escapeHtml(behavior.stale.path)}</code>. The sentence may no longer be true.</p>`
    : "";

  const preserving = (behavior.preserving_goals || []).length
    ? `<ul class="rows">${behavior.preserving_goals.map((p) => `
        <li class="row"><a href="#/goal/${escapeHtml(p.goal_id)}">${itemReference(p.goal_id, p.title || data.references?.[p.goal_id]?.title, { source: "behavior.preserving_goals" })}</a>
          <span class="meta">${itemReference(p.constraint_id, p.statement, { owner: { id: p.goal_id, title: p.title || data.references?.[p.goal_id]?.title }, source: "behavior.preserving_goals.constraint" })}</span></li>`).join("")}</ul>`
    : `<p class="empty">No goal currently preserves this behavior.</p>`;

  // Where the rule sits in the product: the outcome it supports, which is the
  // group it was found under rather than a field on the record. A behavior
  // filed under no outcome says so instead of showing a blank line.
  const outcomeLine = found.outcome
    ? `<a class="behavior-outcome" href="#/outcomes"><span class="meta">Supports</span>
        <span>${escapeHtml(outcomeStatement(found.outcome))}</span>
        <span class="meta"><code>${escapeHtml(String(found.outcome.id))}</code>${
          found.area ? ` · ${escapeHtml(found.area.name)}` : ""}</span></a>`
    : `<p class="meta">No outcome in the catalog names this behavior.</p>`;

  // Both ways in. A defect on this record was reached from Defects; a rule
  // being read on its own was reached from Outcomes, where the catalog lists it.
  const back = `<p><a href="#/outcomes">&larr; Outcomes</a>${
    behavior.defect ? ` · <a href="#/defects">Defects</a>` : ""}</p>`;

  // The prototype leads with the identifier row, then the statement as a
  // paragraph a person actually reads, then splits the rest in two: what the
  // rule is and where it lives on the left, what is happening to it on the
  // right. The old single column buried "Preserved by" below a defect report
  // long enough to push it off the screen.
  const files = (behavior.applies_to || []).length
    ? `<ul class="behavior-files">${behavior.applies_to.map((path) =>
      `<li><code>${escapeHtml(String(path))}</code></li>`).join("")}</ul>`
    : `<p class="empty">No paths recorded.</p>`;

  return `${back}
    <p class="behavior-ident"><code>${escapeHtml(String(behavior.id))}</code>
      ${chipHtml(displayFor(behavior.status, { defect: Boolean(behavior.defect) }))} ${statusChip(behavior.status)}</p>
    <p class="behavior-statement">${escapeHtml(String(behavior.statement || "Statement unavailable"))}</p>
    <div class="behavior-split">
      <div class="behavior-main">
        <section>
          <h2>Defect</h2>
          ${defect}
        </section>
        <section>
          <h2>Why it exists</h2>
          ${outcomeLine}
        </section>
        <section>
          <h2>Where it lives</h2>
          ${files}
        </section>
      </div>
      <aside class="behavior-aside">
        <section class="panel">
          <h2>Goals touching it now</h2>
          ${preserving}
        </section>
        ${stale ? `<section class="panel"><h2>History</h2>${stale}</section>` : ""}
      </aside>
    </div>`;
}
