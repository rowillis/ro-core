// Process designer: Rodney Willis
// The Defects screen (journey 4, "what is broken?").
//
// One read behind it — `bugs` — plus the behaviors catalog beside it, because
// `bugs` names the behavior a defect falsifies but not the outcome that
// behavior supports, and the row's whole claim is Outcome -> Behavior ->
// Defect -> Fix: a defect shown against the thing it falsifies rather than
// against whichever goal happens to be active.
//
// Reads only. Nothing here files, claims or resolves a defect; the next action
// a row offers is a link to the behavior or to the goal already fixing it.
import { escapeHtml } from "./render.js";
import { chipHtml, displayFor } from "./status-vocab.js";

/**
 * The three filters, in the prototype's own order. `key` is what is stored
 * per browser, so a value outside this set falls back to `open` rather than
 * filtering to nothing.
 */
// governs: B-ba2a2b4f
export const DEFECT_FILTERS = [
  { key: "open", label: "Open" },
  { key: "unclaimed", label: "Nobody fixing" },
  { key: "all", label: "All" },
];

// governs: B-ba2a2b4f
export const DEFECT_FILTER_KEYS = DEFECT_FILTERS.map((filter) => filter.key);

/**
 * behavior id -> the outcome and area the catalog read filed it under.
 *
 * The catalog nests area -> outcome -> behaviors, with outcome groups allowed
 * to nest further, so this walks `children` as well as `behaviors`. A catalog
 * that refused, or that does not hold the behavior, yields no entry — and the
 * row then says the outcome is not known rather than inventing one.
 */
// governs: B-84361de4
export function outcomeIndex(catalog) {
  const index = new Map();
  if (!catalog || catalog.ok === false) return index;
  const walk = (groups, area, outcome) => {
    for (const group of Array.isArray(groups) ? groups : []) {
      const nextArea = group.area_id ? { id: group.area_id, name: group.name } : area;
      const nextOutcome = group.outcome_id
        ? { id: group.outcome_id, name: group.name, status: group.outcome_status }
        : outcome;
      for (const behavior of Array.isArray(group.behaviors) ? group.behaviors : []) {
        if (behavior && typeof behavior.id === "string" && !index.has(behavior.id)) {
          index.set(behavior.id, { area: nextArea, outcome: nextOutcome });
        }
      }
      walk(group.children, nextArea, nextOutcome);
    }
  };
  walk(catalog.groups, null, null);
  return index;
}

/** The defects a filter keeps. Every row `bugs` returns is an open defect. */
// governs: B-ba2a2b4f
export function filterDefects(defects, filter) {
  const rows = Array.isArray(defects) ? defects : [];
  if (filter === "unclaimed") return rows.filter((row) => !row.claimed);
  return rows;
}

// governs: B-ba2a2b4f
function filterBar(active) {
  const buttons = DEFECT_FILTERS.map((filter) => `<button type="button" class="filter-choice${
    filter.key === active ? " current" : ""}" data-defect-filter="${escapeHtml(filter.key)}"${
    filter.key === active ? ' aria-current="true"' : ""}>${escapeHtml(filter.label)}</button>`).join("");
  return `<p class="filter-bar" role="group" aria-label="Which defects to show">${buttons}</p>`;
}

/**
 * The outcome end of a row. Named as unknown when the catalog could not be
 * read or does not file this behavior anywhere: the chain is the claim, and a
 * guessed first link would make the rest of it untrustworthy.
 */
/**
 * The outcome's own statement. The catalog labels an outcome group
 * `<id> — <statement>`, which puts the identifier first; a person reads the
 * statement first, so the prefix comes off and the id is shown after it.
 */
// governs: B-84361de4
function outcomeStatement(outcome) {
  const name = String(outcome.name || "");
  const prefix = `${outcome.id} — `;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

// governs: B-84361de4
function outcomeCell(entry, catalog) {
  if (!entry || !entry.outcome) {
    const why = !catalog || catalog.ok === false
      ? "the behaviors catalog could not be read"
      : "no outcome in the catalog names this behavior";
    return `<span class="meta">Outcome unknown — ${escapeHtml(why)}</span>`;
  }
  const { outcome, area } = entry;
  // An outcome a person has not confirmed yet is still shown — it is the best
  // the catalog has — but labelled, so the chain is not read as settled.
  const proposed = outcome.status && outcome.status !== "confirmed"
    ? ` <span class="meta">(${escapeHtml(outcome.status)})</span>` : "";
  return `<span class="defect-outcome">${escapeHtml(outcomeStatement(outcome))}${proposed}</span>`
    + `<span class="meta"><code>${escapeHtml(String(outcome.id))}</code>${
      area ? ` in ${escapeHtml(area.name)}` : ""}</span>`;
}

/** The fix end: who is fixing it, or the statement that nobody is. */
// governs: B-84361de4
function fixCell(row) {
  const goals = Array.isArray(row.claimed_by_goals) ? row.claimed_by_goals : [];
  const plans = Array.isArray(row.claimed_by_plans) ? row.claimed_by_plans : [];
  if (!goals.length && !plans.length) {
    return `<p class="defect-fix defect-unclaimed"><strong>Nobody is fixing this.</strong>`
      + ` <span class="meta">No goal and no plan claims this behavior.</span></p>`;
  }
  const goalLinks = goals.map((id) => `<a href="#/goal/${escapeHtml(String(id))}"><code>${escapeHtml(String(id))}</code></a>`).join(", ");
  const planLinks = plans.map((id) => `<a href="#/plan/${encodeURIComponent(String(id))}"><code>${escapeHtml(String(id))}</code></a>`).join(", ");
  const parts = [];
  if (goalLinks) parts.push(`fixed by ${goalLinks}`);
  if (planLinks) parts.push(`planned in ${planLinks}`);
  return `<p class="defect-fix">${parts.join("; ")}</p>`;
}

/**
 * The column headings the rows line up under. The prototype draws the chain
 * once, across the top, and lets each row's four cells sit under their own
 * heading -- the chain is the shape of the table, not a sentence repeated on
 * every card.
 */
// governs: B-84361de4
function chainHeader() {
  return `<p class="defect-head" aria-hidden="true">`
    + `<span>Outcome</span><span class="defect-arrow">&rarr;</span>`
    + `<span>Behavior</span><span class="defect-arrow">&rarr;</span>`
    + `<span>Defect</span><span class="defect-arrow">&rarr;</span>`
    + `<span>Fix</span></p>`;
}

// governs: B-84361de4, B-6efda46b
function defectRow(row, index, catalog) {
  const entry = index.get(row.behavior_id);
  const id = escapeHtml(String(row.behavior_id || ""));
  const when = escapeHtml(String(row.at || "").replace("T", " ").replace(/\.\d+Z$/, "Z"));
  const paths = (Array.isArray(row.applies_to) ? row.applies_to : [])
    .map((path) => `<code>${escapeHtml(String(path))}</code>`).join(" · ");
  const carried = Array.isArray(row.carried_findings) ? row.carried_findings : [];
  const arrow = `<span class="defect-arrow" aria-hidden="true">&rarr;</span>`;
  return `<li class="row defect-row" data-behavior="${id}">
    <div class="defect-cell">${outcomeCell(entry, catalog)}</div>${arrow}
    <div class="defect-cell"><a href="#/behavior/${id}">${escapeHtml(String(row.statement || "Statement unavailable"))}</a>
      <span class="meta"><code>${id}</code> ${chipHtml(displayFor(row.status, { defect: true }))}</span>
      ${paths ? `<span class="meta defect-paths">${paths}</span>` : ""}</div>${arrow}
    <div class="defect-cell"><span class="defect-report">${escapeHtml(String(row.report || "No report text was recorded."))}</span>
      <span class="meta">reported by ${escapeHtml(String(row.reported_by || "unknown"))}${when ? ` on ${when}` : ""}${
      row.established_by ? ` · established by <a href="#/goal/${escapeHtml(String(row.established_by))}"><code>${escapeHtml(String(row.established_by))}</code></a>` : ""}</span></div>${arrow}
    <div class="defect-cell">${fixCell(row)}
      ${carried.length ? `<span class="meta">${carried.length} finding${carried.length === 1 ? "" : "s"} carries this defect</span>` : ""}</div>
  </li>`;
}

/**
 * How many defect-classified findings the All view draws. `bugs` returns every
 * finding on every goal, and in a real workspace that is hundreds — a wall of
 * rows nobody reads. The newest are shown and the rest are COUNTED, in words,
 * so the number is never hidden by the cap.
 */
// governs: B-37c6b8eb
const FINDINGS_SHOWN = 25;

/** The other two channels `bugs` reports beside the defect list. */
// governs: B-37c6b8eb
function otherChannels(data) {
  const conflicts = Array.isArray(data.conflicts) ? data.conflicts : [];
  const findings = (Array.isArray(data.findings) ? data.findings : [])
    .filter((finding) => ["defect", "behavior_regression"].includes(finding.classification));
  const stale = Array.isArray(data.stale_behaviors) ? data.stale_behaviors : [];
  // A conflict is a property of a PAIR, so the read lists it once with both
  // ids in `behaviors` rather than once per side.
  const conflictRows = conflicts.map((pair) => {
    const ids = (Array.isArray(pair.behaviors) ? pair.behaviors : [])
      .map((id) => `<a href="#/behavior/${escapeHtml(String(id))}"><code>${escapeHtml(String(id))}</code></a>`);
    return `<li class="row">
      <p>${escapeHtml(String(pair.kind || "conflict"))} between ${ids.join(" and ") || "behaviors unnamed"}${
        pair.goal_id ? ` · held open on <a href="#/goal/${escapeHtml(String(pair.goal_id))}"><code>${escapeHtml(String(pair.goal_id))}</code></a>` : ""}</p>
      <p class="defect-report">${escapeHtml(String(pair.report || "No report text was recorded."))}</p>
    </li>`;
  }).join("");
  const shown = findings.slice(0, FINDINGS_SHOWN);
  const findingRows = shown.map((finding) => `<li class="row">
    <p><code>${escapeHtml(String(finding.id || ""))}</code> ${escapeHtml(String(finding.summary || "Description unavailable"))}
      ${chipHtml(displayFor(finding.status))}</p>
    <p class="meta">on <a href="#/goal/${escapeHtml(String(finding.goal_id || ""))}"><code>${escapeHtml(String(finding.goal_id || ""))}</code></a>${
      finding.blocking ? " · blocking" : ""}</p>
  </li>`).join("");
  return `<h2>Conflicts</h2>${conflictRows
    ? `<ul class="rows">${conflictRows}</ul>`
    : `<p class="empty">No two recorded behaviors are in conflict.</p>`}
    <h2>Defect findings on goals</h2>${findingRows
    ? `<p class="meta">${findings.length} finding${findings.length === 1 ? "" : "s"} across every goal ${
        findings.length === 1 ? "is" : "are"} classified a defect or a regression${
        findings.length > shown.length ? `; the ${shown.length} newest are below` : ""}.</p>`
      + `<ul class="rows">${findingRows}</ul>`
      + (findings.length > shown.length
        ? `<p class="meta">${findings.length - shown.length} more are not shown here. These are findings on goals, not defects filed against a behavior; the list above this one is the defects.</p>`
        : "")
    : `<p class="empty">No open finding on any goal is classified a defect or a regression.</p>`}
    <p class="meta">${stale.length} behavior${stale.length === 1 ? "" : "s"} ${
    stale.length === 1 ? "is" : "are"} flagged possibly stale — a later commit touched the path, which is not a defect and is not counted here.</p>`;
}

/**
 * The Defects screen. `filter` is one of DEFECT_FILTER_KEYS; anything else is
 * shown as `open`, which is what a stored value from an older version of this
 * app degrades to.
 */
// governs: B-84361de4, B-ba2a2b4f, B-6efda46b, B-37c6b8eb
export function defectsScreen(data, filter = "open") {
  const active = DEFECT_FILTER_KEYS.includes(filter) ? filter : "open";
  if (!data.ok) {
    return `<h1>Defects</h1><div class="refusal"><p class="refusal-code">${escapeHtml(data.code || "refused")}</p>`
      + `<p>${escapeHtml(data.message || "the bugs read was refused")}</p></div>`;
  }
  const index = outcomeIndex(data.catalog);
  const all = Array.isArray(data.defects) ? data.defects : [];
  const rows = filterDefects(all, active);
  const unclaimed = all.filter((row) => !row.claimed).length;
  const lede = `${all.length} open defect${all.length === 1 ? "" : "s"}, ${unclaimed} with nobody fixing `
    + `${unclaimed === 1 ? "it" : "them"}. Every defect is filed against the behavior it falsifies.`;
  const unreadable = Array.isArray(data.unreadable_behaviors) ? data.unreadable_behaviors : [];
  const body = rows.length
    ? `${chainHeader()}<ul class="rows defects">${rows.map((row) => defectRow(row, index, data.catalog)).join("")}</ul>`
    : `<p class="empty">${active === "unclaimed"
      ? "Every open defect has a goal or a plan claiming it."
      : "No behavior carries an open defect."}</p>`;
  return `<div class="screen-head"><h1>Defects</h1>${filterBar(active)}</div>
    <p class="meta">${escapeHtml(lede)}</p>
    ${unreadable.length ? `<p class="refusal-code">${unreadable.length} behavior record${
      unreadable.length === 1 ? "" : "s"} could not be read, so ${
      unreadable.length === 1 ? "it is" : "they are"} absent from this list.</p>` : ""}
    ${body}
    ${active === "all" ? otherChannels(data) : ""}`;
}
