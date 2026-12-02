// Process designer: Rodney Willis
// Ports PlanScreen's three-level tabs (Concept, Workflows, Specifications) —
// read-only: Scaffold prototype, Specify, and Close the stream, the write
// actions the prototype offered alongside them, are deliberately absent.
//
// A plan's prose is hand-edited markdown, Mermaid fences included. It renders
// through formatting.js's renderMarkdown in block mode; when the libraries
// could not load, that falls back to the escaped paragraphs this screen
// always showed, and the screen carries formatting.js's one-line note.
import { escapeHtml, planStatusChip, itemReference } from "./render.js";
import { formattingNote, renderMarkdown } from "./formatting.js";
import { tabsScreen } from "./tabs.js";

// governs: B-ebc4596e
function refusal(data) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(data.code || "refused")}</p>`
    + `<p>${escapeHtml(data.message || "the controller refused this read")}</p></div>`;
}

// governs: B-3ff8e058
function behaviorChips(ids, references = {}) {
  if (!ids.length) return `<span class="meta">none bound</span>`;
  return ids.map((id) => `<a href="#/behavior/${escapeHtml(id)}">${itemReference(id, references[id]?.statement, { source: "plans behavior link" })}</a>`).join(" ");
}

// The prototype distinguishes an undrafted Workflows level, which blocks
// `plan specify`, from any other undrafted level, which blocks nothing —
// the empty state says which is true rather than treating both the same.
// governs: B-bf743fc8, B-72099ac6, B-d9993958
function levelPanel(level, section) {
  if (section.drafted && section.body) return renderMarkdown(section.body);
  const body = level === "workflows"
    ? "plan specify refuses while Workflows is undrafted. Prototyping to find the workflows is a legitimate order of work — the prototype comes first and the section follows."
    : "Not drafted yet. This is a hand-edited document: write it in the file, and the controller leaves the prose alone.";
  return `<p class="empty">${escapeHtml(`${level[0].toUpperCase()}${level.slice(1)} is still on its placeholder. ${body}`)}</p>`;
}

// governs: B-bf743fc8, B-ebc4596e, B-4c3b0594, B-3ff8e058, B-72099ac6
export function planDetailScreen(data) {
  if (!data.ok) return `<h1>Plan</h1>${refusal(data)}`;
  const goals = data.goals && data.goals.length ? data.goals : (data.goal ? [data.goal] : []);
  const tabs = tabsScreen(["concept", "workflows", "specifications"].map((level) => ({
    id: level, label: `${level[0].toUpperCase()}${level.slice(1)}`, html: levelPanel(level, data.sections[level]),
  })));
  return `${formattingNote()}<p><a href="#/pipeline">&larr; Pipeline</a></p>
    <h1>${itemReference(data.plan, data.title, { source: "plans" })}</h1>
    <p>${planStatusChip(data.status)}
      ${data.disposition ? `<span class="chip chip-held" data-status="${escapeHtml(data.disposition)}">${escapeHtml(data.disposition)}</span>` : ""}
      ${data.idea ? `<a href="#/idea/${escapeHtml(data.idea)}">${itemReference(data.idea, data.references?.[data.idea]?.title, { source: "plans.idea" })}</a>` : ""}
      ${goals.map((id) => `<a href="#/goal/${escapeHtml(id)}">${itemReference(id, data.references?.[id]?.title, { source: "plans.goals" })}</a>`).join(" ")}
    </p>
    <h2>Preserves</h2>
    <p>${behaviorChips(data.preserves || [], data.references)}</p>
    <h2>Retires</h2>
    <p>${behaviorChips(data.retires || [], data.references)}</p>
    ${tabs}`;
}
