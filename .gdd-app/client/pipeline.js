// Process designer: Rodney Willis
// The Pipeline home (section 3.2) and the Thread screen (section 3.3): the
// release summary, what is waiting on the person reading, and one row per
// thread across Idea, Plan, Goals and Accepted.
//
// Everything here is drawn from the four reads the route already has in hand.
// No count is computed from a record this screen did not read, and a refused
// read costs its own column rather than the screen.
import { escapeHtml, itemReference, routeIdentity } from "./render.js";
import { chipHtml, dotHtml, displayFor, collapsedCounts, COLLAPSED_ORDER } from "./status-vocab.js";
import { buildThreads, sortThreads } from "./threads.js";
import { chevronHtml, chevronMark } from "./help.js";
import { buildBranch, branchHtml, columnsHtml, legendHtml, COLS, THREAD } from "./branch-map.js";

// governs: none
function refusal(code, message) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(code || "refused")}</p>`
    + `<p>${escapeHtml(message || "the controller refused this read")}</p></div>`;
}

/** The view state this screen keeps between repaints. */
// governs: B-ce50bda3
export function emptyPipelineState({ release = null, needsCollapsed = false, showFinished = false, collapsed = [] } = {}) {
  return { release, needsCollapsed, showFinished, collapsed: new Set(collapsed), showAllNeeds: false, showAllThreads: false, openNeeds: new Set() };
}

/** A list of rows, or the sentence that says there are none. */
// governs: none
function rows(list, empty) {
  return list.length ? list.join("") : `<p class="empty">${escapeHtml(empty)}</p>`;
}

/**
 * The release summary card. Drawn only when a release is selected, from the
 * `releases` read alone: this app does not have the merged-suite verdict yet,
 * and says so rather than leaving a blank where a verdict belongs.
 */
// governs: B-ce50bda3
function releaseCard(releases, state, threads) {
  if (!state.release) return "";
  const list = (releases && releases.releases) || [];
  const found = list.find((r) => r.id === state.release);
  if (!found) {
    return `<section class="release-card"><p class="empty">The selected release ${escapeHtml(state.release)} was not in the releases read. Showing every thread.</p></section>`;
  }
  const members = threads.flatMap((t) => t.goals).filter((g) => g.release === state.release);
  const counts = collapsedCounts(members.map((g) => displayFor(g.status)));
  const segments = COLLAPSED_ORDER.filter((key) => counts[key]).map((key) => {
    const display = displayFor(key === "accepted" ? "accepted" : key === "running" ? "active" : key === "queued" ? "ready" : key === "satisfied" ? "satisfied" : "failed");
    return `<span class="seg" style="flex:${counts[key]};background:${display.color}" title="${escapeHtml(`${counts[key]} ${display.label}`)}"></span>`;
  }).join("");
  const tally = COLLAPSED_ORDER.filter((key) => counts[key])
    .map((key) => `<li>${counts[key]} ${escapeHtml(key)}</li>`).join("");
  return `<section class="release-card">
    <h2>${itemReference(found.id, found.title || found.id, { source: "releases" })}</h2>
    <p>${chipHtml(displayFor(found.status))} <span class="meta">${members.length} ${members.length === 1 ? "goal" : "goals"}</span></p>
    <div class="seg-bar">${segments}</div>
    <ul class="tally">${tally}</ul>
    <p class="meta">No merged-suite verdict is shown: no read this app is allowed to make returns one.</p>
  </section>`;
}

/**
 * The Needs-you strip. Every card here is something that cannot move without
 * the person reading it: a satisfied goal waiting for their OK, a slice
 * nobody has decided.
 */
// governs: B-744c357b
function needsYou(threads, state) {
  const satisfied = threads.flatMap((t) => t.goals.filter((g) => g.status === "satisfied"));
  const slices = threads.flatMap((t) => t.slices.map((s) => ({ ...s, thread: t })));
  const total = satisfied.length + slices.length;
  if (state.needsCollapsed) {
    return `<section class="needs">
      <button type="button" class="needs-head" data-needs-toggle aria-expanded="false">
        ${chevronMark()} Needs you
        ${total ? `<span class="needs-badge">${total}</span>` : ""}
      </button>
    </section>`;
  }
  const byRelease = new Map();
  for (const goal of satisfied) {
    const key = goal.release || "";
    if (!byRelease.has(key)) byRelease.set(key, []);
    byRelease.get(key).push(goal);
  }
  // One card per thing to decide, colour-banded along its top edge by the
  // display state it is in — the band is what makes a wall of cards scannable
  // before any of their words are read.
  const card = ({ display, kind, title, why, href, action, open, goals }) => `<li class="need-card" style="--need-color:${escapeHtml(display.color)}">
      <span class="need-kind">${escapeHtml(kind)}</span>
      <span class="need-title">${escapeHtml(title)}</span>
      <span class="need-why">${escapeHtml(why)}</span>
      <span class="need-act">${open === undefined
        ? `<a class="need-btn" href="${escapeHtml(href)}">${escapeHtml(action)}</a>`
        : `<button type="button" class="need-btn" data-need-open="${escapeHtml(open)}" aria-expanded="${Boolean(goals)}">${escapeHtml(action)}</button>`}</span>
      ${goals ? `<ul class="need-goals">${goals.map((goal) => `<li><a href="#/goal/${routeIdentity("goal", goal.id)}">${escapeHtml(goal.title || goal.id)}</a></li>`).join("")}</ul>` : ""}
    </li>`;
  const cards = [
    // Accepting happens on a goal's own screen, where the controller's
    // "Before you accept" list is printed: the card opens the group so each
    // goal can be reached, rather than accepting a pile of them from here.
    ...[...byRelease.entries()].map(([release, group]) => {
      const key = release || "";
      const open = state.openNeeds.has(key);
      return card({
        display: displayFor("satisfied"),
        kind: "Needs your OK",
        title: `Accept ${group.length} ${group.length === 1 ? "goal" : "goals"}`,
        why: `${release || "In no release"} — ${group.slice(0, 3).map((g) => g.title || g.id).join(" · ")}${group.length > 3 ? " …" : ""}`,
        open: key,
        goals: open ? group : null,
        action: open ? "Hide" : "Review & accept",
      });
    }),
    ...[...new Map(slices.map((s) => [s.plan, s])).values()].map((slice) => {
      const count = slices.filter((s) => s.plan === slice.plan).length;
      return card({
        display: displayFor("unemitted"),
        kind: "Not a goal yet",
        title: `${count} ${count === 1 ? "slice" : "slices"} undecided`,
        why: slice.planTitle || slice.plan,
        href: `#/thread/${encodeURIComponent(slice.thread.key)}`,
        action: "Decide",
      });
    }),
  ];
  const shown = state.showAllNeeds ? cards : cards.slice(0, 6);
  const more = cards.length > shown.length
    ? `<p><button type="button" data-needs-all>Show all ${cards.length}</button></p>` : "";
  return `<section class="needs">
    <button type="button" class="needs-head" data-needs-toggle aria-expanded="true">
      ${chevronMark()} Needs you
    </button>
    <p class="meta">${satisfied.length} satisfied ${satisfied.length === 1 ? "goal waits" : "goals wait"} for your OK · ${slices.length} plan ${slices.length === 1 ? "slice is" : "slices are"} not a goal yet</p>
    <ul class="need-cards">${rows(shown, "Nothing is waiting on you.")}</ul>
    ${more}
  </section>`;
}

/**
 * A collapsed row: number-only pills under each column heading, at the same x
 * the open row's stops sit at, so the shape of a thread survives collapsing.
 */
// governs: B-beebf84b, B-a1b6075a
function collapsedPills(thread) {
  const pill = (key, count) => `<span class="pill pill-${key}">${count}</span>`;
  const counts = collapsedCounts((thread.goals || []).filter((g) => g.status !== "accepted").map((g) => displayFor(g.status))
    .concat((thread.slices || []).map(() => displayFor("unemitted"))));
  const groups = [
    thread.idea ? pill(displayFor(thread.idea.lifecycle || "open").key, 1) : "",
    (thread.plans || []).length ? pill(displayFor(thread.plans[0].status).key, thread.plans.length) : "",
    COLLAPSED_ORDER.filter((key) => counts[key]).map((key) => pill(key, counts[key])).join(""),
    (() => {
      const done = (thread.goals || []).filter((g) => g.status === "accepted").length;
      return done ? pill("accepted", done) : "";
    })(),
  ];
  const drawn = groups.map((pills, i) => (pills
    ? `<span class="pill-group" style="left:${COLS[i].x}px">${pills}</span>`
    : "")).join("");
  return `<div class="thread-pills">${drawn || `<span class="meta">nothing yet</span>`}</div>`;
}

/**
 * One thread as a row of the branch map: its name and next step on the left,
 * its graph on the right. Collapsed, the graph is replaced by pills under the
 * same four columns.
 */
// governs: B-beebf84b
function threadRow(thread, state) {
  const dimmed = state.release && !thread.releases.has(state.release);
  const open = !state.collapsed.has(thread.key);
  // A header over the row, not a column beside it. As a column it was a rail
  // of its own width that held one link and one line of next-step text, while
  // the map to its right ran out of room for the titles that actually differ
  // row to row. The next-step line went with it: the map already says which
  // goal is waiting, with the dot that is waiting.
  const name = `<div class="bm-head">
      ${chevronHtml({
        expanded: open,
        label: `${open ? "Collapse" : "Expand"} this thread`,
        attrs: `data-thread="${escapeHtml(thread.key)}" title="${open ? "Collapse" : "Expand"} this thread"`,
      })}
      ${dotHtml(thread.rollup)}
      <a class="bm-thread-title" href="#/thread/${encodeURIComponent(thread.key)}">${escapeHtml(thread.title)}</a>
      ${dimmed ? `<span class="meta">Not in this release</span>` : ""}
    </div>`;
  const body = open ? branchHtml(buildBranch(thread)) : collapsedPills(thread);
  return `<li class="thread${dimmed ? " dimmed" : ""}">${name}<div class="bm-body">${body}</div></li>`;
}

/**
 * The Pipeline home.
 *
 * `data` carries the `goals` read the route fetched plus the companions:
 * `ideaList`, `planList` and `releaseList`. A refused companion is reported
 * where it would have been drawn, because a thread map missing its ideas is
 * worth saying out loud rather than drawing as though no idea existed.
 */
// governs: B-ce50bda3, B-beebf84b, B-744c357b
export function pipelineScreen(data, state = emptyPipelineState()) {
  if (!data.ok) return `<h1>Pipeline</h1>${refusal(data.code, data.message)}`;
  const ideas = data.ideaList && data.ideaList.ok ? data.ideaList.ideas || [] : [];
  const plans = data.planList && data.planList.ok ? data.planList.plans || [] : [];
  const unread = [
    data.ideaList && data.ideaList.ok === false ? "ideas" : null,
    data.planList && data.planList.ok === false ? "plans" : null,
  ].filter(Boolean);
  const threads = buildThreads({ ideas, plans, goals: data.goals || [] });
  const visible = state.showFinished
    ? threads
    : threads.filter((t) => !(t.goals.length && t.goals.every((g) => g.status === "accepted")));
  const ordered = sortThreads(visible, state.release);
  const shown = state.showAllThreads ? ordered : ordered.slice(0, 15);
  const more = ordered.length > shown.length
    ? `<p><button type="button" data-threads-all>Show all ${ordered.length} threads</button></p>` : "";
  const allCollapsed = Boolean(ordered.length) && ordered.every((t) => state.collapsed.has(t.key));
  const note = unread.length
    ? `<div class="refusal"><p>The ${escapeHtml(unread.join(" and "))} read was refused, so these rows are built from goals alone and a thread may be split that is really one.</p></div>`
    : "";
  return `<h1>Pipeline</h1>
    ${note}
    ${releaseCard(data.releaseList, state, threads)}
    ${needsYou(threads, state)}
    <section class="map">
      <div class="map-controls">
        <h2>Pipeline</h2>
        <button type="button" class="switch${state.showFinished ? " on" : ""}" data-show-finished
          role="switch" aria-checked="${state.showFinished}">
          <span class="switch-track"><span class="switch-knob"></span></span>
          <span>Show finished work</span>
        </button>
        <button type="button" class="ghost" data-collapse-all aria-expanded="${!allCollapsed}">
          ${chevronMark()}
          ${allCollapsed ? "Expand all" : "Collapse all"}
        </button>
      </div>
      ${legendHtml()}
      <div class="bm-scroll"><div class="bm-min">
        ${columnsHtml()}
        <ul class="threads">${rows(shown.map((t) => threadRow(t, state)), "No thread to show. Turn on “Show finished work” to include accepted threads.")}</ul>
      </div></div>
      ${more}
    </section>`;
}

/**
 * What the idea still carries, in words, from the `remainder` the ideas read
 * now gives. A read that carried none says so rather than reading as settled,
 * because "nothing left to settle" and "we did not ask" are different claims.
 */
// governs: B-9be220f7
export function remainderLine(remainder) {
  if (!remainder || typeof remainder !== "object") return "the read carried no remainder";
  const parts = [
    [remainder.open_questions, "open question", "open questions"],
    [remainder.unsettled_assumptions, "unsettled assumption", "unsettled assumptions"],
    [remainder.unweighed_options, "unweighed option", "unweighed options"],
  ].filter(([count]) => Number.isFinite(count) && count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  if (!parts.length) return "nothing left to settle";
  return escapeHtml(parts.join(", "));
}

/**
 * The Thread screen: one thread's whole lineage, plus what it is waiting on.
 *
 * Reached from the branch map. It reads the same four reads the Pipeline
 * does, so opening a thread costs nothing the home screen did not already pay.
 */
// governs: B-41c4452d, B-9be220f7
export function threadScreen(data, key, state = emptyPipelineState()) {
  if (!data.ok) return `<h1>Thread</h1>${refusal(data.code, data.message)}`;
  const ideas = data.ideaList && data.ideaList.ok ? data.ideaList.ideas || [] : [];
  const plans = data.planList && data.planList.ok ? data.planList.plans || [] : [];
  const threads = buildThreads({ ideas, plans, goals: data.goals || [] });
  const thread = threads.find((t) => t.key === key);
  if (!thread) return `<h1>Thread</h1>${refusal("not_found", `No thread in this workspace is rooted at ${key}.`)}`;
  const waiting = thread.goals.filter((g) => g.status === "satisfied").map((g) => `
    <li class="row">${dotHtml(displayFor("satisfied"))} <a href="#/goal/${encodeURIComponent(g.id)}">${escapeHtml(g.title || g.id)}</a>
      <span class="meta">Review &amp; accept</span></li>`);
  const slices = thread.slices.map((s) => `
    <li class="row">${dotHtml(displayFor("unemitted"))} Slice ${escapeHtml(String(s.slice))}
      <span class="meta">${escapeHtml(s.state)}${s.reason ? ` — ${escapeHtml(s.reason)}` : ""} · ${escapeHtml(s.planTitle || s.plan)}</span></li>`);
  const goals = thread.goals.map((g) => `
    <li class="row">${chipHtml(displayFor(g.status))} <a href="#/goal/${encodeURIComponent(g.id)}">${escapeHtml(g.title || g.id)}</a>
      ${g.release ? `<span class="meta">${escapeHtml(g.release)}</span>` : ""}</li>`);
  const need = thread.idea
    ? `${thread.idea.need
        ? `<p>${escapeHtml(thread.idea.need)}</p>`
        : `<p class="empty">The ideas read carried no need for this idea.</p>`}
       <p class="meta">${escapeHtml(thread.idea.lifecycle || "")} · ${remainderLine(thread.idea.remainder)}</p>`
    : `<p class="empty">This thread has no idea behind it: it starts at ${escapeHtml(thread.kind === "plan" ? "a plan" : "a goal")}.</p>`;
  const branch = buildBranch(thread, { geom: THREAD });
  return `<p><a href="#/pipeline">&larr; Pipeline</a></p>
    <h1>${escapeHtml(thread.title)}</h1>
    <p>${chipHtml(thread.rollup)} <span class="next-step rank-${thread.next.rank}">${escapeHtml(thread.next.text)}</span></p>
    <h2>The need</h2>
    ${need}
    ${legendHtml()}
    <div class="bm-scroll"><div class="bm-min bm-min-thread">
      ${columnsHtml(THREAD)}
      <div class="bm-thread-row">${branchHtml(branch)}</div>
    </div></div>
    <h2>Waiting for your OK</h2>
    <ul class="rows">${rows(waiting, "No goal on this thread is waiting for your OK.")}</ul>
    <h2>Not a goal yet</h2>
    <ul class="rows">${rows(slices, "Every slice of this thread's plans has been emitted.")}</ul>
    <h2>Goals</h2>
    <ul class="rows">${rows(goals, "No goal has been peeled from this thread yet.")}</ul>
    <h2>Plans</h2>
    <ul class="rows">${rows(thread.plans.map((p) => `
      <li class="row"><a href="#/plan/${encodeURIComponent(p.plan)}">${escapeHtml(p.title || p.plan)}</a>
        <span class="meta">${escapeHtml(p.status || "")}</span></li>`), "No plan was drafted for this thread.")}</ul>`;
}
