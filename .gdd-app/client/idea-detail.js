// Process designer: Rodney Willis
// Ports IdeaScreen's peeled plans and goals, desired outcomes, and six tabs
// (signals, assumptions, questions, options, evaluations, constraints &
// risks) from the prototype, read-only: Park, Reopen, Discard, and every
// write modal the prototype offered alongside them (evaluate, refine,
// answer-question) are deliberately absent.
//
// The need and every signal and assumption statement render as inline
// markdown through formatting.js; without the libraries they are the
// escaped text they always were, under formatting.js's one-line note.
import { escapeHtml, statusChip, itemReference, routeIdentity } from "./render.js";
import { formattingNote, renderMarkdown } from "./formatting.js";
import { tabsScreen } from "./tabs.js";

// governs: B-ebc4596e
function refusal(data) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(data.code || "refused")}</p>`
    + `<p>${escapeHtml(data.message || "the controller refused this read")}</p></div>`;
}

// governs: none
function badge(tone, text) {
  if (!text) return "";
  return tone
    ? `<span class="chip chip-${tone}" data-status="${escapeHtml(text)}">${escapeHtml(text)}</span>`
    : `<span class="meta">${escapeHtml(text)}</span>`;
}

// governs: none
const STRENGTH_TONE = { strong: "good", indicative: "live" };
// governs: none
const ASSESS_TONE = { supported: "good", uncertain: "held", contradicted: "critical" };
// governs: none
const QUESTION_TONE = { open: "live", answered: "good" };
// governs: none
const OPTION_TONE = { preferred: "good", rejected: "critical" };
// governs: none
const RECOMMEND_TONE = { continue: "good", refine: "held", park: "held", discard: "critical" };

// For an array of plain strings — each item is escaped, matching the empty
// case's own escaping.
// governs: B-a8fde27f, B-cfcbdd1c
function list(items, empty) {
  if (!items.length) return `<p class="empty">${escapeHtml(empty)}</p>`;
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

// For an array of already-built HTML fragments (each item's own fields are
// escaped by its caller) — items are NOT escaped again here, or every tag
// and entity in them would double-escape into visible source text.
// governs: B-200d1033, B-cfcbdd1c
function htmlRows(items, empty) {
  if (!items.length) return `<p class="empty">${escapeHtml(empty)}</p>`;
  return `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
}

// governs: B-102732a5
function idList(ids, kind, empty, references = {}) {
  if (!ids.length) return `<p class="empty">${escapeHtml(empty)}</p>`;
  return `<ul class="rows">${ids.map((id) => `
    <li class="row"><a href="#/${kind}/${routeIdentity(kind, id)}">${itemReference(id, references[id]?.title, { source: "ideas peeled " + kind + " link" })}</a></li>`).join("")}</ul>`;
}

// governs: B-bf743fc8, B-635a1443, B-200d1033, B-cfcbdd1c
function signalsTab(idea) {
  return htmlRows(
    idea.signals.map((s) => `${itemReference(s.id, s.statement, { owner: { id: idea.idea_id, title: idea.title }, source: "ideas.signals", renderLabel: text => renderMarkdown(text, { inline: true }) })}`
      + ` <span class="meta">${escapeHtml(s.reference)}</span> ${badge(STRENGTH_TONE[s.strength], s.strength)}`),
    "No signals recorded.",
  );
}

// governs: B-bf743fc8, B-635a1443, B-200d1033, B-cfcbdd1c
function assumptionsTab(idea) {
  return htmlRows(
    idea.assumptions.map((a) => `${itemReference(a.id, a.statement, { owner: { id: idea.idea_id, title: idea.title }, source: "ideas.assumptions", renderLabel: text => renderMarkdown(text, { inline: true }) })}${badge(ASSESS_TONE[a.assessment], a.assessment)}`),
    "No assumptions recorded.",
  );
}

// governs: B-635a1443, B-200d1033, B-cfcbdd1c
function questionsTab(idea) {
  return htmlRows(
    idea.open_questions.map((q) => `${itemReference(q.id, q.question, { owner: { id: idea.idea_id, title: idea.title }, source: "ideas.open_questions" })} ${badge(QUESTION_TONE[q.status], q.status)}`
      + (q.answer ? ` <span class="meta">${escapeHtml(q.answer)}</span>` : "")),
    "No questions recorded.",
  );
}

// governs: B-635a1443, B-200d1033, B-cfcbdd1c
function optionsTab(idea) {
  return htmlRows(
    idea.solution_options.map((o) => `${itemReference(o.id, o.title, { owner: { id: idea.idea_id, title: idea.title }, source: "ideas.solution_options" })}`
      + ` ${badge(OPTION_TONE[o.assessment], o.assessment)} — ${escapeHtml(o.description)}`),
    "No solution options recorded.",
  );
}

// governs: B-635a1443, B-cfcbdd1c, B-17690080
function evaluationsTab(idea) {
  if (!idea.evaluations.length) return `<p class="empty">Never pressure-tested.</p>`;
  return idea.evaluations.map((ev) => {
    const stale = ev.idea_revision !== idea.revision ? " — stale; the idea has moved on" : "";
    const dimensions = ev.dimensions.map((d) => `<li><code>${escapeHtml(d.name)}</code> `
      + `${badge(ASSESS_TONE[d.assessment], d.assessment)} ${escapeHtml(d.rationale)}</li>`).join("");
    return `<div class="idea-eval">
      <div>${itemReference(ev.id, ev.focus || ev.summary, { owner: { id: idea.idea_id, title: idea.title }, source: "ideas.evaluations" })} ${badge(RECOMMEND_TONE[ev.recommendation], ev.recommendation)}
        <span class="meta">at revision ${ev.idea_revision}${escapeHtml(stale)}</span></div>
      <p><strong>Focus.</strong> ${escapeHtml(ev.focus)}</p>
      <ul>${dimensions}</ul>
      <p><strong>Summary.</strong> ${escapeHtml(ev.summary)}</p>
    </div>`;
  }).join("");
}

// governs: B-635a1443, B-cfcbdd1c
function boundsTab(idea) {
  return `<h3>Constraints</h3>${list(idea.constraints, "None.")}<h3>Risks</h3>${list(idea.risks, "None recorded.")}`;
}

// governs: B-bf743fc8, B-ebc4596e, B-a8fde27f, B-102732a5, B-635a1443, B-4c3b0594
export function ideaDetailScreen(data) {
  if (!data.ok) return `<h1>Idea</h1>${refusal(data)}`;
  const idea = (data.ideas || [])[0];
  if (!idea) return `<h1>Idea</h1>${refusal({ code: "not_found", message: "This idea was not found." })}`;
  const tabs = tabsScreen([
    { id: "signals", label: `Signals (${idea.signals.length})`, html: signalsTab(idea) },
    { id: "assumptions", label: `Assumptions (${idea.assumptions.length})`, html: assumptionsTab(idea) },
    { id: "questions", label: `Questions (${idea.open_questions.length})`, html: questionsTab(idea) },
    { id: "options", label: `Options (${idea.solution_options.length})`, html: optionsTab(idea) },
    { id: "evaluations", label: `Evaluations (${idea.evaluations.length})`, html: evaluationsTab(idea) },
    { id: "bounds", label: "Constraints & risks", html: boundsTab(idea) },
  ]);
  return `${formattingNote()}<p><a href="#/pipeline">&larr; Pipeline</a></p>
    <h1>${itemReference(idea.idea_id, idea.title, { source: "ideas" })}</h1>
    <p class="lede">${renderMarkdown(idea.need, { inline: true })}</p>
    <p>${statusChip(idea.status)} <span class="meta">revision ${Number(idea.revision)}</span></p>
    <h2>Desired outcomes</h2>
    ${list(idea.desired_outcomes, "None stated. The need carries the intent for now.")}
    <h2>Peeled from this idea</h2>
    <h3>Plans</h3>${idList(idea.plan_ids, "plan", "No plans peeled yet.", data.references)}
    <h3>Goals</h3>${idList(idea.goal_ids, "goal", "No goals peeled yet.", data.references)}
    ${tabs}`;
}
