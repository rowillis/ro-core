// Process designer: Rodney Willis
// The pieces every screen is built from: escaping, the reference a reader
// needs to name an item, and the status chips. Pure so that what a screen says
// about state can be asserted without a browser, and so that nothing here can
// reach the controller — a renderer that fetched would be a second place state
// comes from.
//
// The list screens that used to live here — Goals, Ideas, Plans, Behaviors and
// Waiting on you — are gone: Pipeline shows the threads and what needs a
// person's OK, Outcomes shows the behaviors by the outcome each supports, and
// Defects shows the false ones. Their private helpers went with them.

// governs: B-7d8a5ec9
export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Keep slashes readable, but encode percent signs along with filename text:
// otherwise a literal %20 filename collides with a filename containing a space.
// governs: B-9d062e37, B-8ce7683f
export function routeIdentity(kind, value) {
  const id = String(value ?? "");
  return escapeHtml(kind === "plan" ? encodeURIComponent(id).replaceAll("%2F", "/") : id);
}

/**
 * How the app draws each status, and the only such table in the app.
 * `lib/statuses.mjs` re-exports it and fails the suite when a status the
 * controller can write has no tone here — so the table that is checked is the
 * one the page renders with, not a copy of it.
 *
 * Five roles, and the fifth exists on purpose: `invalidated` is neither
 * finished nor pending. The work happened and the claim was voided, so `done`
 * overstates and `ready` understates. The controller keeps it outside every
 * completion predicate; this is only how it is shown.
 *
 * Four roles already sit at the colour-vision separation floor, so no role is
 * carried by hue alone — `statusChip` ships the word with every chip.
 */
// governs: B-df19dd19
export function itemReference(id, label, { owner, source = "controller response", renderLabel = escapeHtml } = {}) {
  const known = typeof label === "string" && label.trim();
  const identity = `<span>${known ? renderLabel(label) : "Description unavailable"}</span> (<code>${escapeHtml(id)}</code>)`;
  const gap = known ? "" : ` <span class="meta">— ${escapeHtml(source)}: no usable description in this response</span>`;
  return identity + gap + (owner ? ` <span class="meta">in ${itemReference(owner.id, owner.title, { source: owner.source || source })}</span>` : "");
}

// Recorded attributes are context, never independently verified advice.
// governs: B-6b1e11a2
export function decisionDetails(decision, owner) {
  const context = decision.recorded_context;
  if (!context || context.decision_id !== decision.id || context.goal_id !== owner.id || !context.attributes || typeof context.attributes !== "object" || Array.isArray(context.attributes)) {
    return '<p class="meta">Decision details unavailable: exact selected identity and complete recorded attributes could not be verified from the controller response.</p>';
  }
  const a = context.attributes;
  const options = Array.isArray(a.options) ? a.options : [];
  const choices = options.map(choice => {
    const pairs = Array.isArray(a.consequences) ? a.consequences.filter(pair => pair && pair.choice === choice) : [];
    const impacts = pairs.filter(pair => typeof pair.impact === "string" && pair.impact.trim()).map(pair => pair.impact);
    const supported = typeof choice === "string" && pairs.length === 1 && impacts.length === 1;
    return `<li><strong>${escapeHtml(typeof choice === "string" ? choice : JSON.stringify(choice))}</strong>: ${supported ? `recorded consequence — ${escapeHtml(impacts[0])}` : "consequence unknown; no single supported option-specific impact recorded"}</li>`;
  }).join("");
  const reasons = [a.recommendation_reason, a.rationale].filter(value => typeof value === "string" && value.trim());
  const reason = reasons[0] || "";
  const conflictingReason = reasons.some(value => value !== reason);
  const recommendation = !conflictingReason && typeof a.recommendation === "string" && options.includes(a.recommendation) && reason.trim()
    ? `Recorded recommendation: ${escapeHtml(a.recommendation)} — ${escapeHtml(reason)}. Independent confirmation unknown.`
    : "No supported recommendation is available; an allowed recorded choice and its reason are missing or unsupported.";
  return `<div class="decision-details"><p>Recorded context: <code>${escapeHtml(context.graph_path || "source unavailable")}</code>; updated ${escapeHtml(context.updated_at || "unknown")}. Current truth and independent confirmation are unknown.</p><h3>Allowed choices and practical consequences</h3>${choices ? `<ul>${choices}</ul>` : '<p>Complete allowed options unavailable; no choices inferred.</p>'}<p>${recommendation}</p>${typeof a.consequences === "string" && a.consequences.trim() ? `<p>Recorded general consequences: ${escapeHtml(a.consequences)}. Option-specific implications remain unknown unless recorded above.</p>` : ""}<details><summary>Full recorded attributes (literal technical source)</summary><pre>${escapeHtml(JSON.stringify(a, null, 2))}</pre></details></div>`;
}

// governs: B-94c9b8c2
import { TONES } from "./tones.js";

export { TONES };

/** Colour is never the only carrier: the word ships with every chip. */
// governs: B-d73c1362
export function statusChip(status) {
  const tone = TONES[status] || "unknown";
  return `<span class="chip chip-${tone}" data-status="${escapeHtml(status)}">${escapeHtml(status)}</span>`;
}

// dashboardForGoal projects each work item into one of six human-readable
// statuses (lib/audit.mjs, DASHBOARD_STATUSES), a different vocabulary from
// the lifecycle statuses TONES above covers. The goal screen's work-item
// rows read it through taskChip below.
// governs: B-4b7c0ae2
export const BUCKET_ROLE = {
  Verified: "good",
  "Code Complete": "live",
  "In Testing": "live",
  "In Progress": "live",
  Blocked: "held",
  "Not Started": "held",
};

/** Same tone semantics as statusChip, for a dashboard task's bucket status
 *  rather than a lifecycle status. */
// governs: B-4b7c0ae2
export function taskChip(status) {
  const tone = BUCKET_ROLE[status] || "critical";
  return `<span class="chip chip-${tone}" data-status="${escapeHtml(status)}">${escapeHtml(status)}</span>`;
}

// A plan document's own `> Status:` line — parsed markdown, not a graph-node
// lifecycle status, so it belongs in its own table rather than TONES (whose
// own test asserts every key names a status the controller can actually
// write to a node). Planning/Specifying are in flight; Converted/Closed are
// done. The disposition overlay (Parked/Dropped) is a separate field,
// rendered as its own chip where it appears.
// governs: B-7d7ad441
export const PLAN_STATUS_ROLE = {
  Planning: "live", Specifying: "live", Converted: "good", Closed: "good",
};

/** Same tone semantics as statusChip, for a plan document's own status. */
// governs: B-7d7ad441
export function planStatusChip(status) {
  const tone = PLAN_STATUS_ROLE[status] || "unknown";
  return `<span class="chip chip-${tone}" data-status="${escapeHtml(status)}">${escapeHtml(status)}</span>`;
}
