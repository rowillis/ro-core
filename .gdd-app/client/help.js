// Process designer: Rodney Willis
// Learn mode, and the one keyed help table behind it (section 4.1).
//
// Help copy lives here and nowhere else: a screen marks an element
// `data-help="key"` and writes no explanation of its own, so the screens stay
// short and the long legends are one click away instead of permanently on the
// page. The copy below is the prototype's own table, carried over as the
// starting text rather than rewritten.
//
// Each entry is [title, ...paragraphs]. One to three paragraphs; the popover
// renders them in order.

import { escapeHtml } from "./render.js";

// governs: B-4de1164e
export const HELP = {
  nav: ["Screens", "Pipeline is home. Outcomes lists what the product does for users by area. Defects lists false behaviors and their fixes. Cost shows token spend."],
  release: ["Release filter", "Scope Needs you and the pipeline to one release, and see its goal counts and suite status."],
  running: ["Running now", "The goal the agent is working on and the time left before the next checkpoint. Click to open the goal."],
  read: ["Last read", "When the app last read this repository's records."],
  scope: ["All, with history", "Off, the screens show work still in flight. On, they also show what is accepted, closed, parked or cancelled."],
  relSummary: ["Release summary", "Goal status for the selected release, and whether its test suite passes."],
  needs: ["Needs you", "Decisions only you can make. Satisfied goals are grouped by release so you can accept them together. Plan slices need to become goals, be deferred with a reason, or be dropped.", "Click the heading to collapse or expand. When collapsed, the badge shows how many items wait for you."],
  needCard: ["Decision group", "The title opens the details. The buttons act on the whole group."],
  pipeline: ["Pipeline", "One row per thread: an idea, the plans made from it, and the goals that implement them, left to right through ideation, planning and implementation.", "Click a thread name, a goal or a dashed slice to open it."],
  legend: ["Dot and line colors", "Blue: running. Orange: satisfied, needs your OK. Green: accepted or finished. Hollow: queued. Dashed: a plan slice or unplanned item that is not a goal yet. Red: open defect; a fixed defect takes its fix goals' color.", "A line takes the color of the dot it ends in. Plan and idea dots roll up their goals: needs your OK, then running, then queued, then accepted."],
  history: ["Show finished work", "Includes threads whose goals are all accepted or finished."],
  toggleAll: ["Expand or collapse all", "Opens or folds every thread's branch map at once."],
  threadToggle: ["Expand or collapse", "Shows or hides this thread's branch map. When collapsed, pills under each column count the ideas, plans and goals in each state, colored like the legend."],
  thread: ["Thread", "The thread name and its next step. Click to open the thread."],
  stage: ["Idea or plan", "An idea or plan on this thread. Its dot rolls up the goals beneath it. Click to open the thread."],
  threadOk: ["Waiting for your OK", "Goals on this thread whose success criteria are met. Review and accept each one."],
  slices: ["Plan slices", "Parts of the plan that are not goals yet. Make each one a goal, defer it with a reason, or drop it."],
  whatUsersGet: ["What users get", "The outcomes this thread serves, in present tense, with their area."],
  track: ["Where this goal stands", "Progress through ideation, planning and implementation."],
  checkpoint: ["Checkpoint", "Time left in the current session interval. When it runs out, work pauses until you grant a fresh interval."],
  run: ["Run", "How and when this goal ran."],
  tabs: ["Goal tabs", "Progress, outcomes, findings and decisions, evidence, and cost for this goal."],
  criteria: ["Success criteria", "What must be true for the goal to be satisfied. Each criterion shows the evidence behind it."],
  work: ["Work items", "The tasks this goal breaks into, with their status."],
  accept: ["Accept this goal", "Accepting says the outcome is what you wanted. It does not re-run anything. Refusing sends it back with your reason."],
  goalOutcomes: ["Outcomes", "What this goal does for users. Pick one to see the behaviors that support it."],
  resolves: ["Behaviors it resolves", "Rules in the code that this goal adds or fixes."],
  keeps: ["Behaviors it must keep", "Rules this goal must not break while it works."],
  supports: ["Supporting behaviors", "Rules in the code that make the outcome true. Pick one to see where it lives and what verifies it."],
  findings: ["Findings", "Problems or observations raised while the goal ran, and how each was resolved."],
  decisions: ["Decisions", "Questions that came up during the goal, who answered them, and the answer. Pending ones wait for you."],
  evidence: ["Evidence", "Records that back each criterion. Stale means the subject changed after the evidence was recorded. Stale evidence counts for nothing until it is re-run."],
  goalCost: ["Goal cost", "Tokens and cost for this goal, from the usage records the controller kept."],
  tokenTypes: ["Tokens by type", "Input, output and cache tokens for this goal."],
  roles: ["By role", "Spend split by agent role and model."],
  byWork: ["By work item", "Spend per work item."],
  unmeasured: ["Not measured", "Spend the records do not capture."],
  behPartial: ["Partial record", "Statement taken from a goal's preservation constraint. The full behavior record could not be read."],
  behDefect: ["Defect status", "Whether an open defect says this behavior is false, and the state of its fix."],
  behWhy: ["Why it exists", "The outcomes this behavior supports."],
  behWhere: ["Where it lives", "Files where the behavior is implemented."],
  behChecks: ["What checks it", "Tests that carry a verifies marker for this behavior."],
  behGoals: ["Goals touching it now", "Live goals that change or preserve this behavior."],
  behHistory: ["History", "When the behavior was created and last changed."],
  defFilters: ["Filter defects", "Open, fixed but not accepted, or all."],
  defectRow: ["Reading a defect", "Left to right: the outcome users get, the behavior (the rule) that supports it, the defect (what is false), and the fix. A fixed defect stays listed until its fix goals are accepted."],
  areas: ["Areas", "Product areas. A red dot means the area has an open defect."],
  area: ["Outcomes", "What the product does for its users here, in present tense. Open one to see the live goals working on it, then the behaviors that support it."],
  outcomeRow: ["Outcome", "Click to expand. Shows how many goals work on it, open defects, and when it last changed."],
  outcomeRule: ["Goal or behavior row", "Goal rows: > running, ! satisfied and needs your OK, / accepted. Click to open the goal.", "Behavior rows (B-…): / no open defect, x open defect, O no live goal."],
  costStats: ["Totals", "Spend for the selected period."],
  costChart: ["Spend over time", "Each bar stacks spend by role. Below each bar: cost per accepted goal."],
  costTop: ["Most expensive goals", "Goals ranked by cost, compared with the median goal."],
  learn: ["Learn mode", "Point at anything on the screen to read what it is. Clicks do nothing while this is on. Press Esc or click Done to leave."],
  willRun: ["Will run", "The exact command this button hands the controller. Nothing else runs, and the app adds no flags of its own."],
  approver: ["Your name", "The controller records who authorized this. The app never fills it in for you."],
};

/** Keys carried by elements on screen that have no entry above. */
// governs: B-4de1164e
export function missingHelp(root) {
  const missing = new Set();
  for (const el of root.querySelectorAll("[data-help]")) {
    const key = el.getAttribute("data-help");
    if (!Object.hasOwn(HELP, key)) missing.add(key);
  }
  return [...missing].sort();
}

/** Entries no element on screen asks for. Dead copy, not an error on its own. */
// governs: none
export function unusedHelp(root) {
  const asked = new Set([...root.querySelectorAll("[data-help]")].map((el) => el.getAttribute("data-help")));
  return Object.keys(HELP).filter((key) => !asked.has(key)).sort();
}

/**
 * Learn mode.
 *
 * `doc` is passed in rather than reached for. The returned handle is what the
 * "?" button and the Esc key drive; nothing else touches the state.
 *
 * While on:
 *  - `data-learn="on"` sits on the root element, which is what the cursor, the
 *    hover outline and the pointer suppression hang off in CSS;
 *  - a capturing click listener opens the popover for the nearest `[data-help]`
 *    ancestor and stops the click, so the element's own action never fires;
 *  - Esc leaves, as does the "?" button and the bar's Done.
 */
// governs: B-4de1164e
export function learnMode(doc, { table = HELP } = {}) {
  let on = false;
  let bar = null;
  let popover = null;

  const close = () => {
    if (popover) popover.remove();
    popover = null;
  };

  // A click anywhere while Learn mode is on: explain, and suppress.
  const onClick = (event) => {
    if (!on) return;
    const target = event.target && event.target.closest ? event.target.closest("[data-help]") : null;
    // Done and the "?" button are the way out; they keep working.
    if (event.target && event.target.closest && event.target.closest("[data-learn-exit]")) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    if (!target) return;
    const key = target.getAttribute("data-help");
    popover = popoverFor(doc, key, table, target);
    doc.body.append(popover);
  };

  const onKey = (event) => {
    if (on && event.key === "Escape") off();
  };

  const root = doc.documentElement;

  function on_() {
    if (on) return;
    on = true;
    root.setAttribute("data-learn", "on");
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("keydown", onKey, true);
    bar = learnBar(doc, () => off());
    doc.body.append(bar);
  }

  function off() {
    if (!on) return;
    on = false;
    root.removeAttribute("data-learn");
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("keydown", onKey, true);
    close();
    if (bar) bar.remove();
    bar = null;
  }

  return {
    get on() { return on; },
    enable: on_,
    disable: off,
    toggle() { if (on) off(); else on_(); },
  };
}

// governs: B-573f4ed3
function learnBar(doc, done) {
  const div = doc.createElement("div");
  div.className = "learn-bar";
  div.setAttribute("role", "status");
  const label = doc.createElement("span");
  label.textContent = "Learn mode — point at anything. Clicks are off.";
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "learn-done";
  button.setAttribute("data-learn-exit", "");
  button.textContent = "Done";
  button.addEventListener("click", (event) => { event.stopPropagation(); done(); });
  div.append(label, button);
  return div;
}

/**
 * The popover for one key.
 *
 * A key with no entry is the one unrecognised form this module can be handed:
 * a screen marked an element with a key the table does not carry. It says so
 * on the screen, naming the key, rather than opening an empty box or silently
 * doing nothing — the missing copy is then visible to whoever is looking at it.
 */
// governs: B-4de1164e
export function popoverFor(doc, key, table, anchor) {
  const div = doc.createElement("div");
  div.className = "help-pop";
  div.setAttribute("role", "dialog");
  const entry = Object.hasOwn(table, key) ? table[key] : null;
  const title = doc.createElement("h4");
  const body = [];
  if (Array.isArray(entry) && entry.length) {
    title.textContent = entry[0];
    for (const para of entry.slice(1, 4)) body.push(para);
  } else {
    div.classList.add("help-pop-missing");
    title.textContent = "No help written yet";
    body.push(`This element asks for help key "${key}", which the help table does not carry.`);
  }
  div.append(title);
  for (const para of body) {
    const p = doc.createElement("p");
    p.textContent = para;
    div.append(p);
  }
  if (anchor && anchor.getBoundingClientRect) {
    const box = anchor.getBoundingClientRect();
    // Below the element, or above it when there is no room below.
    const below = box.bottom + 8;
    const height = 160;
    const viewport = doc.defaultView ? doc.defaultView.innerHeight : 800;
    div.style.left = `${Math.max(8, Math.round(box.left))}px`;
    div.style.top = below + height > viewport
      ? `${Math.max(8, Math.round(box.top - height - 8))}px`
      : `${Math.round(below)}px`;
  }
  return div;
}

// governs: B-3d33f6c3
const CHEVRON_SVG = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5l5 5-5 5"/></svg>';

/** The one chevron (section 4.4): 20px stroke, rotated 90 degrees when open. */
// governs: B-3d33f6c3
export function chevron(doc, { expanded = false, label = "Expand or collapse", help = null } = {}) {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "sc-chevron";
  button.setAttribute("aria-expanded", expanded ? "true" : "false");
  button.setAttribute("aria-label", label);
  if (help) button.setAttribute("data-help", help);
  button.innerHTML = CHEVRON_SVG;
  return button;
}

/**
 * The same chevron as markup, for screens drawn as strings. `attrs` is
 * trusted, already-escaped attribute text the caller adds to the button.
 */
// governs: B-3d33f6c3
export function chevronHtml({ expanded = false, label = "Expand or collapse", attrs = "" } = {}) {
  return `<button type="button" class="sc-chevron" aria-expanded="${expanded ? "true" : "false"}" aria-label="${escapeHtml(label)}"${attrs ? ` ${attrs}` : ""}>${CHEVRON_SVG}</button>`;
}

/**
 * The chevron inside a toggle that already carries its own words and
 * `aria-expanded`: decorative, turned by that toggle's state.
 */
// governs: B-3d33f6c3
export function chevronMark() {
  return `<span class="sc-chevron" aria-hidden="true">${CHEVRON_SVG}</span>`;
}
