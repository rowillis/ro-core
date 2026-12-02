// Process designer: Rodney Willis
// The Outcomes screen (journey 5, "what does this product do?").
//
// Three reads, each paid for only when it is needed. `outcomes` groups every
// outcome under its area and is the whole first paint. `areas` arrives beside
// it for the rail's descriptions, which the grouped read does not carry.
// `outcome show` is fetched per row, when a person opens one — 0.13s each, so
// expanding is free, where reading all 105 up front would not be.
//
// The defect marks are the one thing this screen cannot know at first paint:
// `bugs` costs ~19s in a real workspace and its rows name the behavior a
// defect falsifies, not the outcome. So they fill in afterwards, and until
// they do the screen says the count is not known yet rather than showing a
// zero it has not earned.
//
// Reads only. Nothing here confirms, restates or rejects an outcome.
import { escapeHtml, itemReference } from "./render.js";
import { chipHtml, displayFor } from "./status-vocab.js";
import { chevronMark } from "./help.js";

// governs: none
function refusal(code, message) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(code || "refused")}</p>`
    + `<p>${escapeHtml(message || "the controller refused this read")}</p></div>`;
}

/**
 * The state the screen keeps between renders. Held by the shell, not here, so
 * a re-render after a lazy read does not lose which row is open.
 */
// governs: B-279b6e2a, B-e36799bc
export function emptyOutcomesState(area = null) {
  return {
    area,
    open: null,
    details: new Map(),
    loading: new Set(),
    defects: null,
    defectsStatus: "idle",
  };
}

/**
 * The area whose outcomes are shown. A stored id that the live read no longer
 * groups anything under falls back to the first area, rather than showing an
 * empty pane for an area that has gone.
 */
// governs: B-279b6e2a
export function selectedArea(groups, stored) {
  const rows = Array.isArray(groups) ? groups : [];
  if (!rows.length) return null;
  const found = rows.find((group) => group.area_id === stored);
  return (found || rows[0]).area_id;
}

/**
 * outcome id -> open defect count, and area id -> the same, from the `bugs`
 * read plus one `behaviors --behavior` read per defect.
 *
 * `bugs.defects` names the behavior and nothing above it, so each defect's
 * outcome comes from locating that behavior in the catalog. A defect whose
 * behavior could not be located is counted nowhere and reported as unplaced:
 * the mark is a claim about which outcome is broken, and a guess would make
 * every other mark on the screen untrustworthy.
 */
// governs: B-e36799bc
export function defectTally(placements) {
  const byOutcome = new Map();
  const byArea = new Map();
  let unplaced = 0;
  for (const placement of Array.isArray(placements) ? placements : []) {
    const outcome = placement && placement.outcome && placement.outcome.id;
    const area = placement && placement.area && placement.area.id;
    if (!outcome) {
      unplaced += 1;
      continue;
    }
    byOutcome.set(outcome, (byOutcome.get(outcome) || 0) + 1);
    if (area) byArea.set(area, (byArea.get(area) || 0) + 1);
  }
  return { byOutcome, byArea, unplaced };
}

/** The rail: one row per area, the selected one marked, a dot where a defect is. */
// governs: B-279b6e2a, B-e36799bc
function rail(groups, state, descriptions) {
  const rows = groups.map((group) => {
    const id = String(group.area_id || "");
    const count = (group.outcomes || []).length;
    const defects = state.defects ? state.defects.byArea.get(id) || 0 : 0;
    const current = id === state.area;
    const description = descriptions.get(id);
    const status = description && description.status && description.status !== "confirmed"
      ? ` <span class="meta">(${escapeHtml(description.status)})</span>` : "";
    return `<button type="button" class="rail-row${current ? " current" : ""}" data-area="${escapeHtml(id)}"${
      current ? ' aria-current="true"' : ""}>
      <span class="rail-name">${escapeHtml(String(group.name || id))}${status}</span>
      ${defects ? `<span class="rail-dot" title="${defects} open defect${defects === 1 ? "" : "s"}"></span>` : ""}
      <span class="rail-count">${count}</span>
    </button>`;
  }).join("");
  return `<nav class="rail" aria-label="Functional areas"><p class="rail-label">Areas</p>${rows}</nav>`;
}

/** The defect cell. Never a zero the screen has not earned. */
// governs: B-e36799bc
function defectCell(id, state) {
  if (!state.defects) {
    const label = state.defectsStatus === "failed" ? "defects unread" : "counting…";
    return `<span class="meta">${escapeHtml(label)}</span>`;
  }
  const count = state.defects.byOutcome.get(id) || 0;
  if (!count) return `<span class="meta">no defect</span>`;
  return `<a class="outcome-defects" href="#/defects">${count} defect${count === 1 ? "" : "s"}</a>`;
}

/** The body of an expanded row, from its own `outcome show` read. */
// governs: B-279b6e2a
function expansion(id, state) {
  if (state.loading.has(id)) return `<div class="outcome-body"><p class="meta">Reading…</p></div>`;
  const detail = state.details.get(id);
  if (!detail) return `<div class="outcome-body"><p class="meta">Reading…</p></div>`;
  if (detail.ok === false) {
    return `<div class="outcome-body">${refusal(detail.code, detail.message)}</div>`;
  }
  const goals = detail.goals || {};
  const live = Array.isArray(goals.in_flight) ? goals.in_flight : [];
  const source = Array.isArray(goals.source) ? goals.source : [];
  const supporting = Array.isArray(detail.supporting) ? detail.supporting : [];
  const plumbing = Array.isArray(detail.plumbing) ? detail.plumbing : [];

  const goalRows = live.map((goal) => {
    const goalId = String(goal.goal_id || goal.id || "");
    return `<p class="outcome-rule"><a href="#/goal/${escapeHtml(goalId)}"><code>${escapeHtml(goalId)}</code></a>
      <span>${escapeHtml(String(goal.title || "Description unavailable"))}</span>
      ${goal.status ? chipHtml(displayFor(goal.status)) : ""}</p>`;
  }).join("");

  const ruleRow = (behavior, kind) => `<p class="outcome-rule">
    <a href="#/behavior/${escapeHtml(String(behavior.id || ""))}"><code>${escapeHtml(String(behavior.id || ""))}</code></a>
    <span>${escapeHtml(String(behavior.first_line || behavior.statement || "Statement unavailable"))}</span>
    <span class="meta">${escapeHtml(kind)}</span></p>`;
  const rules = supporting.map((b) => ruleRow(b, "supports")).join("")
    + plumbing.map((b) => ruleRow(b, "plumbing")).join("");

  const noLive = !live.length
    ? `<p class="meta">No live goal touches this outcome.${source.length
      ? ` Its ${source.length} contributing goal${source.length === 1 ? " is" : "s are"} finished.`
      : ""}</p>`
    : "";

  return `<div class="outcome-body">
    ${goalRows}${noLive}
    ${rules || `<p class="empty">No behavior in the catalog supports this outcome.</p>`}
  </div>`;
}

/** One outcome row: chevron, statement, goal count, defect cell. */
// governs: B-279b6e2a, B-e36799bc
function outcomeRow(outcome, state) {
  const id = String(outcome.id || "");
  const open = state.open === id;
  const goals = Array.isArray(outcome.goals) ? outcome.goals.length : 0;
  // An outcome a person has not confirmed yet is still shown — it is what the
  // catalog holds — but labelled in its own words. The status vocabulary is
  // about work, and reading an unconfirmed outcome as "queued" would be wrong.
  const status = outcome.status && outcome.status !== "confirmed"
    ? ` <span class="meta">(${escapeHtml(String(outcome.status))})</span>` : "";
  return `<li class="row outcome-row${open ? " open" : ""}">
    <button type="button" class="outcome-head" data-outcome="${escapeHtml(id)}" aria-expanded="${open}">
      ${chevronMark()}
      <span class="outcome-statement">${itemReference(id, outcome.statement, { source: "outcomes" })}${status}</span>
      <span class="meta">${goals} goal${goals === 1 ? "" : "s"}</span>
      <span class="outcome-defect-cell">${defectCell(id, state)}</span>
    </button>
    ${open ? expansion(id, state) : ""}
  </li>`;
}

/**
 * The Outcomes screen. `data` is the `outcomes` read with the `areas` read
 * beside it as `areaList`; `state` is what emptyOutcomesState() returns, with
 * whatever the shell has filled in since.
 */
// governs: B-279b6e2a, B-e36799bc
export function outcomesScreen(data, state = emptyOutcomesState()) {
  if (!data.ok) return `<h1>Outcomes</h1>${refusal(data.code, data.message || "the outcomes read was refused")}`;
  const groups = Array.isArray(data.areas) ? data.areas : [];
  if (!groups.length) {
    return `<h1>Outcomes</h1><p class="empty">No outcome is recorded yet. An outcome states what the product does for its users.</p>`;
  }
  const areaId = state.area && groups.some((g) => g.area_id === state.area)
    ? state.area
    : selectedArea(groups, state.area);
  const view = { ...state, area: areaId };
  const group = groups.find((g) => g.area_id === areaId) || groups[0];

  const descriptions = new Map();
  const areaList = data.areaList;
  if (areaList && areaList.ok !== false) {
    for (const area of Array.isArray(areaList.areas) ? areaList.areas : []) {
      descriptions.set(String(area.id), area);
    }
  }
  const described = descriptions.get(String(group.area_id));
  const outcomes = Array.isArray(group.outcomes) ? group.outcomes : [];
  const total = groups.reduce((sum, g) => sum + (g.outcomes || []).length, 0);
  const unplaced = state.defects && state.defects.unplaced
    ? `<p class="meta">${state.defects.unplaced} open defect${state.defects.unplaced === 1 ? "" : "s"} could not be placed under an outcome, so ${
      state.defects.unplaced === 1 ? "it is" : "they are"} not counted on any row. They are on the Defects screen.</p>`
    : "";

  return `<div class="outcomes-layout">
    ${rail(groups, view, descriptions)}
    <section class="outcomes-pane">
      <div class="outcomes-head">
        <h1>${escapeHtml(String(group.name || group.area_id || "Outcomes"))}</h1>
        <p class="meta">${outcomes.length} outcome${outcomes.length === 1 ? "" : "s"} of ${total} across ${groups.length} area${
          groups.length === 1 ? "" : "s"}${described && described.description ? ` · ${escapeHtml(String(described.description))}` : ""}</p>
      </div>
      ${unplaced}
      ${outcomes.length
        ? `<ul class="rows outcomes">${outcomes.map((outcome) => outcomeRow(outcome, view)).join("")}</ul>`
        : `<p class="empty">No outcome is filed under this area yet.</p>`}
    </section>
  </div>`;
}
