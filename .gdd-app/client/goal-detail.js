// Process designer: Rodney Willis
// The Goal screen, section 3.4 of the ratified prototype: a header that says
// what the goal is and whether anything waits on a person, a three-step track
// Running -> Satisfied -> Accepted, a checkpoint panel while the stretch is
// running (a Run card otherwise), and five tabs — Progress, Outcomes &
// behaviors, Findings & decisions, Evidence, Cost & usage.
//
// Every number on it is computed from a read the controller already answers:
// `status --goal G` for the track, the checkpoint, criteria, work, findings and
// decisions; `behaviors --goal G --full` for the catalog tab; `cost --goal G`
// for the cost tab. Where the prototype asks for something no admitted read
// returns — a per-behavior Establish/Replace/Amend/Keep bucket, a behavior's
// test results, the goal's evidence nodes — the tab says so in a sentence
// rather than drawing a plausible shape. An honest empty state is the screen
// telling the truth about the controller; a filled-in one would be this app
// inventing state it cannot read.
//
// Accept is here; Refuse and Record-session belong to later slices and are
// still absent. The button is offered on the status the controller itself uses,
// and it decides: a goal that cannot be accepted is refused by `goal accept`
// with its own code, which the card renders. The screen never predicts that
// answer.
//
// The outcome and every criterion and constraint statement render as inline
// markdown through formatting.js; without the libraries they are the
// escaped text they always were, under formatting.js's one-line note.
import { escapeHtml, statusChip, taskChip, itemReference, decisionDetails } from "./render.js";
import { formattingNote, renderMarkdown } from "./formatting.js";
import { displayFor, chipHtml, dotHtml } from "./status-vocab.js";
import { tabsScreen } from "./tabs.js";
import { checkpointDeadline, countdown } from "./chrome.js";

// governs: B-ebc4596e
function refusal(data) {
  return `<div class="refusal"><p class="refusal-code">${escapeHtml(data.code || "refused")}</p>`
    + `<p>${escapeHtml(data.message || "the controller refused this read")}</p></div>`;
}

// governs: B-d676511e
function section(items, renderRow, empty) {
  if (!items.length) return `<p class="empty">${escapeHtml(empty)}</p>`;
  return `<ul class="rows">${items.map(renderRow).join("")}</ul>`;
}

// governs: B-bf743fc8, B-4b7c0ae2
const criterionRow = (c, owner) => `<li class="row">${dotHtml(displayFor(c.status))}${itemReference(c.id, c.statement, { owner, source: "status criteria/constraints", renderLabel: text => renderMarkdown(text, { inline: true }) })}${statusChip(c.status)}</li>`;
// governs: B-bf743fc8, B-4b7c0ae2
const constraintRow = (c, owner) => `<li class="row">${dotHtml(displayFor(c.status))}${itemReference(c.id, c.statement, { owner, source: "status criteria/constraints", renderLabel: text => renderMarkdown(text, { inline: true }) })}${statusChip(c.status)}</li>`;
// The work row carries the glyph as well as the word, and the item the next
// action names is marked: "which one is moving" is the question this tab is
// most often opened to answer.
// governs: B-4b7c0ae2
const workRow = (w, owner, active) => `<li class="row work${active ? " work-active" : ""}" data-work="${escapeHtml(w.id)}">`
  + `${dotHtml(displayFor(w.raw_status || w.status))}${itemReference(w.id, w.title, { owner, source: "status.work" })}`
  + `${taskChip(w.status)}${w.horizon ? `<span class="meta">${escapeHtml(w.horizon)}</span>` : ""}`
  + `${active ? '<span class="meta">moving now</span>' : ""}</li>`;
// governs: B-4b7c0ae2
const findingRow = (f, owner) => `<li class="row">${itemReference(f.id, f.summary, { owner, source: "status.findings" })}`
  + `${statusChip(f.status)}${f.blocking ? '<span class="chip chip-critical">blocking</span>' : ""}</li>`;
// governs: B-4b7c0ae2
const decisionRow = (d, owner) => `<li class="row">${itemReference(d.id, d.question, { owner, source: "status.pending_decisions" })}`
  + `<code class="meta">${escapeHtml(d.trigger)}</code>${decisionDetails(d, owner)}</li>`;

// governs: B-ce120bce, B-9af540cc
function nextActionSection(next) {
  if (!next) return `<p class="empty">No next action.</p>`;
  const human = next.human_authorization_required ? '<span class="chip chip-critical">human</span> ' : "";
  const models = (next.models || []).length ? `<p class="meta">runs on ${escapeHtml(next.models.join(" or "))}</p>` : "";
  return `<p>${human}<strong>${escapeHtml(next.action)}</strong> — ${escapeHtml(next.reason || "")}</p>${models}`;
}

// governs: B-5dfcd159
export function completeReview(data, expectedGoal = data?.goal_id) {
  const list = data?.before_you_accept;
  return data?.ok === true && typeof expectedGoal === "string" && data.goal_id === expectedGoal
    && typeof list?.text === "string" && Boolean(list.text.trim()) && Array.isArray(list.entries)
    && typeof list.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(list.digest);
}

/**
 * The controller's list laid out as headings and rows rather than a wall of
 * terminal text. Every line it gave is shown, in its order, with its wording
 * untouched — only the shape changes. Text that does not parse as headings and
 * rows is shown verbatim instead, so an unfamiliar shape is never dropped.
 */
// governs: B-67003c84
export function reviewBody(text) {
  const lines = String(text ?? "").split("\n");
  const verbatim = `<pre class="review-text">${escapeHtml(String(text ?? ""))}</pre>`;
  const owner = lines[0]?.trim();
  if (!owner) return verbatim;
  const groups = [];
  let rows = null;
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const heading = /^(.+) \((\d+)\):$/.exec(line);
    if (heading) {
      rows = [];
      groups.push({ heading: heading[1], count: heading[2], rows });
      continue;
    }
    if (line.startsWith("- ")) {
      if (!rows) return verbatim;
      rows.push(line.slice(2));
      continue;
    }
    if (rows?.length) rows[rows.length - 1] += `\n${line}`;
    else return verbatim;
  }
  if (!groups.length) return `<p class="review-owner">${escapeHtml(owner)}</p>`;
  return `<p class="review-owner">${escapeHtml(owner)}</p>`
    + groups.map(group => `<div class="review-group"><h3>${escapeHtml(group.heading)} <span class="review-count">${escapeHtml(group.count)}</span></h3>`
      + `<ul class="review-rows">${group.rows.map(row => `<li>${escapeHtml(row)}</li>`).join("")}</ul></div>`).join("");
}

/**
 * Before you accept, as the controller gave it, above the Accept control on a
 * satisfied goal: every entry in its order, or its one sentence when there is
 * nothing. The digest shown is the one Accept sends as --reviewed.
 */
// governs: B-67003c84, B-5dfcd159
export function beforeYouAcceptSection(data) {
  const list = data.before_you_accept;
  if (data.status !== "satisfied") return "";
  const body = completeReview(data) ? reviewBody(list.text) : `<p class="refusal-code">Complete controller review unavailable. Read status again before accepting.</p>`;
  return `<section class="before-accept" data-before-you-accept="${escapeHtml(list?.digest || "")}"><h2>Before you accept</h2>${body}`
    + `<p class="meta">digest <code>${escapeHtml(list?.digest || "")}</code></p></section>`;
}


/**
 * What the goal is for, as the controller reports it on status: each outcome
 * the goal names or proposed, with its statement, area, status and whether the
 * goal delivered or changed it. A proposed outcome is highlighted and labelled
 * as awaiting a person, because goal accept refuses outcome_unreviewed until
 * it is confirmed or rejected; this screen only reads, and names the
 * controller commands that review it. A technical goal shows its reason.
 * Shared by the batch-accept form (accept.js), so both read the same way.
 */
// governs: B-31c84012
export function outcomesList(data) {
  if (!data) return `<p class="empty">Outcomes not read.</p>`;
  if (data.ok === false) return `<p class="meta">Outcomes could not be read: ${escapeHtml(data.code || "")} ${escapeHtml(data.message || "")}</p>`;
  if (data.technical) return `<p class="outcome-technical">Technical — ${escapeHtml(data.technical)}</p>`;
  const rows = data.outcomes || [];
  if (!rows.length) return `<p class="empty">This goal names no outcome.</p>`;
  const proposed = rows.filter((row) => row.status === "proposed").length;
  const note = proposed
    ? `<p class="meta outcome-review">${proposed} proposed — a person confirms or rejects each before <code>goal accept</code>: <code>gdd outcome confirm --outcome O --approved-by NAME</code> (add <code>--statement</code> to restate it) or <code>gdd outcome reject --outcome O --reason WHY --approved-by NAME</code>.</p>`
    : "";
  const item = (row) => `<li class="row outcome${row.status === "proposed" ? " outcome-proposed" : ""}" data-outcome="${escapeHtml(row.id)}" data-outcome-status="${escapeHtml(row.status || "")}">`
    + `${itemReference(row.id, row.statement, { source: "status.outcomes" })}`
    + `<span class="meta">${escapeHtml(row.area || row.area_id || "")} · ${escapeHtml(row.relation || "delivered")}</span>`
    + `${statusChip(row.status)}${row.status === "proposed" ? '<span class="chip chip-held">awaiting your review</span>' : ""}</li>`;
  return `<ul class="rows outcomes">${rows.map(item).join("")}</ul>${note}`;
}

/** How many of `rows` the vocabulary reads as finished. */
// governs: B-3851bd32
function finished(rows, key) {
  return rows.filter((row) => ["satisfied", "accepted"].includes(displayFor(row[key] || row.status).key)).length;
}

/**
 * The three-step track: Running -> Satisfied -> Accepted, each with one line
 * of its own state. The lines are counts of the controller's own rows, not a
 * percentage this app invents: "3 of 6 work items done" is checkable against
 * the Progress tab underneath it.
 *
 * `status` only returns a criterion's id, statement and status, so the middle
 * line counts criteria the controller marks verified. It does not claim to
 * have read the evidence behind them — the Evidence tab says what the reads
 * do and do not return about that.
 */
// governs: B-3851bd32
function trackSection(data) {
  const work = data.work || [];
  const criteria = data.criteria || [];
  const current = displayFor(data.status).key;
  const steps = [
    {
      key: "running", status: "active", label: "Running",
      line: work.length ? `${finished(work, "raw_status")} of ${work.length} work items done` : "no work items yet",
      done: ["satisfied", "accepted"].includes(current), here: current === "running",
    },
    {
      key: "satisfied", status: "satisfied", label: "Satisfied",
      line: criteria.length ? `${finished(criteria, "status")} of ${criteria.length} criteria verified` : "no criteria yet",
      done: current === "accepted", here: current === "satisfied",
    },
    {
      key: "accepted", status: "accepted", label: "Accepted",
      line: current === "accepted" ? "accepted" : current === "satisfied" ? "Your call" : "not yet",
      done: current === "accepted", here: current === "accepted",
    },
  ];
  const step = (s) => `<li class="track-step${s.here ? " track-here" : ""}${s.done ? " track-done" : ""}" data-step="${s.key}">`
    + `${dotHtml(displayFor(s.done || s.here ? s.status : "planned"))}<strong>${escapeHtml(s.label)}</strong>`
    + `<span class="meta">${escapeHtml(s.line)}</span></li>`;
  return `<section class="track" data-help="track"><ol class="track-steps">${steps.map(step).join("")}</ol></section>`;
}

/**
 * The checkpoint panel: how much of this stretch is left, computed from the
 * remaining time the controller's own read states rather than from a clock
 * this app starts. `read_at_ms` and `now_ms` are supplied by the shell when it
 * has them, so a panel left open keeps counting down; without them the panel
 * shows the remaining time as the read gave it.
 *
 * The control that extends it does not extend anything itself: it opens the
 * approval card for `session resume`, which is the controller's own gate and
 * needs a person's name.
 */
// governs: B-2d4e71e2, B-3bdd4d02
function checkpointPanel(data) {
  const clock = data.checkpoint;
  const left = countdown(checkpointDeadline(clock, data.read_at_ms ?? 0), data.now_ms ?? 0);
  const elapsed = Number.isFinite(clock.elapsed_working_ms) ? clock.elapsed_working_ms : null;
  const span = elapsed !== null && Number.isFinite(clock.remaining_ms) ? elapsed + clock.remaining_ms : null;
  const bar = span
    ? `<div class="bar"><div class="bar-fill" style="width: ${Math.min(100, Math.round((elapsed / span) * 100))}%"></div></div>`
    : `<p class="meta">no progress bar: the controller did not state both elapsed and remaining time</p>`;
  return `<aside class="panel checkpoint" data-help="checkpoint" data-checkpoint-tone="${escapeHtml(left.tone)}">
    <h2>Checkpoint</h2>
    <p class="clock clock-${escapeHtml(left.tone)}">${escapeHtml(left.text)}</p>
    ${bar}
    <p class="meta">started ${escapeHtml(clock.started_at || "unknown")}</p>
    <p class="meta">stretch ${escapeHtml(String(clock.stretch ?? "unknown"))} · interval from ${escapeHtml(clock.interval_source || "unknown")}</p>
    <p class="meta">${escapeHtml(clock.session_id || "")}${clock.approved_by ? ` · granted by ${escapeHtml(clock.approved_by)}` : ""}</p>
    <p class="actions"><button type="button" data-write="session resume" data-session="${escapeHtml(clock.session_id || "")}">Grant a fresh interval…</button></p>
  </aside>`;
}

/** What is known about the run when no stretch is counting down. */
// governs: B-2d4e71e2
function runPanel(data) {
  const clock = data.checkpoint;
  return `<aside class="panel run" data-help="run">
    <h2>Run</h2>
    <p>${statusChip(data.status)}</p>
    <p class="meta">risk ${escapeHtml((data.risk || {}).level || "unknown")}</p>
    <p class="meta">branch <code>${escapeHtml(data.branch || "none")}</code></p>
    <p class="meta">${(data.constraints || []).length} constraint${(data.constraints || []).length === 1 ? "" : "s"}</p>
    ${clock ? `<p class="meta">session ${escapeHtml(clock.session_id || "")} — ${escapeHtml(clock.wait_reason || clock.state || "not running")}</p>` : `<p class="meta">no session is recorded against this goal</p>`}
  </aside>`;
}

/**
 * Tab 1: what is moving, what is verified, and the Accept control.
 *
 * Decisions are not repeated here. They are rendered once, in Findings &
 * decisions, because a decision row carries the controller's own recorded
 * reasoning and two copies of it on one screen are two things to keep in
 * agreement for no gain; the header already says how many wait on a person.
 */
// governs: B-76a22449, B-d676511e, B-67003c84
function progressTab(data, owner, accept) {
  const work = data.work || [];
  const moving = new Set((data.next || {}).node_ids || []);
  return `<h2>Next action</h2>
    ${nextActionSection(data.next)}
    <h2>Success criteria</h2>
    ${section(data.criteria || [], item => criterionRow(item, owner), "No criteria.")}
    <h2>Work</h2>
    ${section(work, item => workRow(item, owner, moving.has(item.id)), "No work items.")}
    <h2>Constraints</h2>
    ${section(data.constraints || [], item => constraintRow(item, owner), "No constraints.")}
    ${accept}`;
}

/** One group of the behaviors read, and its groups underneath it. */
// governs: B-76a22449
function behaviorGroup(group) {
  const rows = (group.behaviors || []).map((behavior) => `<li class="row behavior" data-behavior="${escapeHtml(behavior.id)}">`
    + `${dotHtml(displayFor(behavior.status, { defect: Boolean(behavior.defect) }))}`
    + `${itemReference(behavior.id, behavior.statement, { source: "behaviors --goal --full" })}`
    + `${statusChip(behavior.status)}`
    + `${(behavior.applies_to || []).map((path) => `<code class="meta">${escapeHtml(path)}</code>`).join(" ")}`
    + `${behavior.defect ? `<span class="chip chip-critical">defect: ${escapeHtml(behavior.defect)}</span>` : ""}</li>`).join("");
  const children = (group.children || []).map(behaviorGroup).join("");
  return `<section class="behavior-group"><h3>${escapeHtml(group.name || group.outcome_id || group.area_id || "ungrouped")}</h3>`
    + `${rows ? `<ul class="rows">${rows}</ul>` : ""}${children}</section>`;
}

/**
 * Tab 2: the outcomes this goal serves, and the behaviors it governs as the
 * catalog reads them.
 *
 * The prototype buckets each behavior Establish / Replace / Amend / Keep and
 * shows the tests that verify it. No admitted read returns either: the plan's
 * behavior delta is written on the plan, and `behaviors --full` returns a
 * statement, a status, its paths and the outcomes it supports. The tab names
 * that gap rather than guessing a bucket from the statement.
 */
// governs: B-76a22449, B-31c84012
function catalogTab(data) {
  const catalog = data.catalog;
  const body = !catalog
    ? `<p class="empty">The behavior catalog was not read for this goal.</p>`
    : catalog.ok === false
      ? `<p class="meta">Behaviors could not be read: ${escapeHtml(catalog.code || "")} ${escapeHtml(catalog.message || "")}</p>`
      : (catalog.groups || []).length
        ? `<p class="meta">${catalog.count} behavior${catalog.count === 1 ? "" : "s"} govern this goal's paths</p>${(catalog.groups || []).map(behaviorGroup).join("")}`
        : `<p class="empty">No active behavior governs this goal's paths yet.</p>`;
  return `<h2>Outcomes</h2>
    ${outcomesList(data)}
    <h2>Behaviors it must keep</h2>
    ${body}
    <p class="meta">Establish, Replace, Amend and Keep are written on the plan's behavior delta, and no admitted read returns them per behavior; neither does any read return the tests that verify one. Read the plan for the split, and the Evidence tab for what ran.</p>`;
}

/** Tab 3: what was found, what is still a person's to answer. */
// governs: B-76a22449, B-ae66fe4b
function findingsTab(data, owner) {
  return `<h2>Findings</h2>
    ${section(data.findings || [], item => findingRow(item, owner), "No findings.")}
    <h2>Decisions</h2>
    ${section(data.pending_decisions || [], item => decisionRow(item, owner), "No decision is pending.")}
    ${oversightSection(data)}`;
}

/**
 * Tab 4: what has been run against this goal, and what the reads do not say.
 *
 * `status` returns the test registry's counts and the completion checks that
 * are failing. It does not return the goal's evidence nodes — their
 * fingerprints, files and Current/Stale state — so the tab shows the registry
 * and the checks, and says plainly that the per-evidence view the prototype
 * draws has no read behind it.
 */
// governs: B-76a22449
function evidenceTab(data) {
  const tests = data.tests;
  const registry = !tests
    ? `<p class="empty">No test registry was read for this goal.</p>`
    : `<ul class="rows">
        <li class="row"><span>state</span><code>${escapeHtml(tests.state || "unknown")}</code></li>
        <li class="row"><span>entries</span><code>${escapeHtml(String(tests.entries ?? "unknown"))}</code></li>
        <li class="row"><span>passing</span><code>${escapeHtml(String(tests.pass ?? "unknown"))}</code></li>
        <li class="row"><span>pending</span><code>${escapeHtml(String(tests.pending ?? "unknown"))}</code></li>
        <li class="row"><span>failing</span><code>${escapeHtml(String(tests.fail ?? "unknown"))}</code></li>
      </ul>`;
  const checks = (data.failing || []).filter((check) => check.applicable !== false);
  const checkRows = checks.length
    ? `<ul class="rows">${checks.map((check) => `<li class="row"><code>${escapeHtml(check.id)}</code>`
      + `<span>${escapeHtml((check.errors || []).join("; ") || "no reason given")}</span></li>`).join("")}</ul>`
    : `<p class="empty">Every completion check the controller applies is passing.</p>`;
  return `<h2>Tests</h2>
    ${registry}
    <h2>Completion checks still failing</h2>
    ${checkRows}
    <p class="meta">Stale evidence counts for nothing until it is re-run. The per-evidence list the prototype draws — fingerprint, file and Current or Stale — is returned by no admitted read, so it is not drawn here.</p>`;
}

/** A row of a cost breakdown, with the controller's own null kept as unknown. */
// governs: B-76a22449
const costRow = (label, value) => `<li class="row"><span>${escapeHtml(label)}</span><code>${escapeHtml(String(value ?? "unknown"))}</code></li>`;

/**
 * Tab 5: what this goal has spent, and every measure with no source named as
 * unknown rather than shown as a zero.
 *
 * In this repository `cost --goal`.`runs` is normally empty, because most work
 * never went through `gdd run` — so the per-work-item table says that rather
 * than drawing a row of zeros.
 */
// governs: B-76a22449
function costTab(data) {
  const cost = data.cost;
  if (!cost) return `<h2>Cost</h2><p class="empty">The cost sheet was not read for this goal.</p>`;
  if (cost.ok === false) return `<h2>Cost</h2><p class="meta">Cost could not be read: ${escapeHtml(cost.code || "")} ${escapeHtml(cost.message || "")}</p>`;
  const tokens = cost.worker_tokens || {};
  const totals = tokens.totals || {};
  const classes = Object.entries(totals).map(([name, types]) => `<section><h3>${escapeHtml(name)}</h3>`
    + `<ul class="rows">${Object.entries(types || {}).map(([type, value]) => costRow(type, value)).join("")}</ul></section>`).join("");
  const amounts = (tokens.dollars || {}).amounts || {};
  const money = Object.entries(amounts).length
    ? `<ul class="rows">${Object.entries(amounts).map(([currency, value]) => costRow(currency, value)).join("")}</ul>`
      + `<p class="meta">${escapeHtml(String((tokens.dollars || {}).priced_lines ?? "unknown"))} priced lines</p>`
    : `<p class="empty">No priced line: the token price table carries no price for what this goal spent.</p>`;
  const byNode = (tokens.by_node || []).filter((row) => row.node_id);
  const perItem = byNode.length
    ? `<ul class="rows">${byNode.map((row) => costRow(row.node_id, JSON.stringify(row.tokens ?? row))).join("")}</ul>`
    : `<p class="empty">Nothing is attributed to a work item: the usage ledger recorded these turns against the goal, not against a node, which is the normal case for work that never went through <code>gdd run</code>.</p>`;
  const unknown = (cost.unknown || []).length
    ? `<ul class="rows">${cost.unknown.map((row) => `<li class="row"><span>${escapeHtml(row.measure || "")}</span>`
      + `<span class="meta">${escapeHtml(row.reason || "")}${row.subject ? ` (${escapeHtml(row.subject)})` : ""}</span></li>`).join("")}</ul>`
    : `<p class="empty">Every measure the cost sheet reports has a source.</p>`;
  return `<h2>Tokens</h2>
    ${classes || `<p class="empty">No token total was recorded against this goal.</p>`}
    <h2>Spend</h2>
    ${money}
    <h2>By work item</h2>
    ${perItem}
    <h2>Not measured</h2>
    ${unknown}
    <p class="meta">${escapeHtml(String(cost.usage_recorded ?? "unknown"))} usage records; ${(cost.runs || {}).items?.length || 0} recorded runs</p>`;
}

// governs: B-d12c8443, B-9af66546, B-bf743fc8, B-67003c84, B-31c84012, B-ebc4596e, B-01c86835, B-4b7c0ae2, B-d676511e
// governs: B-ae66fe4b, B-3851bd32, B-76a22449, B-2d4e71e2
export function goalDetailScreen(data) {
  if (!data.ok) return `<h1>Goal</h1>${refusal(data)}`;
  // Always offered, never conditioned on status: this is the list's Accept
  // over a batch of one (accept.js), so a goal that is not satisfied comes
  // back named in the skipped bucket with its status, and one that moved
  // since the read comes back refused with the controller's own code. Hiding
  // the button would report neither.
  // An autonomous goal says so, and names its end-of-run report above the
  // Accept control: what the agent decided is read before the result is.
  const autonomy = data.autonomous
    ? `<p class="autonomy"><span class="chip chip-held">autonomous</span> <span class="meta">grant ${escapeHtml(data.autonomous.id)}${data.autonomous.granted_by ? `, started by ${escapeHtml(data.autonomous.granted_by)}` : ", started under the repository grant"}</span>`
      + (data.autonomy_report
        ? ` — read <code>${escapeHtml(data.autonomy_report)}</code> before accepting: every decision the agent made on your behalf`
        : ` <span class="meta">— the end-of-run report is written when the goal closes</span>`)
      + `</p>`
    : "";
  const reviewed = data.status === "satisfied" && completeReview(data) ? data.before_you_accept.digest : "";
  const accept = `<section class="accept" data-help="accept">${data.acceptance_available ? '<p>Voluntary named acceptance is available.</p>' : ''}${beforeYouAcceptSection(data)}<p class="actions">`
    + `<button type="button" class="primary" data-accept-goal="${escapeHtml(data.goal_id)}" data-status="${escapeHtml(data.status || "")}"${reviewed ? ` data-reviewed="${escapeHtml(reviewed)}"` : ""}>Accept this goal</button>`
    + `</p></section>`;
  const owner = { id: data.goal_id, title: data.title, source: "status" };
  const outcome = data.outcome ? `<p class="lede">${renderMarkdown(data.outcome, { inline: true })}</p>` : "";
  const waiting = (data.pending_decisions || []).length;
  // The prototype's header is a title, then a row of tinted pills, then one
  // quiet monospace line carrying the identifiers. Risk and branch are facts
  // about the run, not states to pill: they read on that line instead.
  const pills = `${chipHtml(displayFor(data.status))}`
    + `${waiting ? `<span class="chip chip-critical">${waiting} decision${waiting === 1 ? "" : "s"} needs you</span>` : ""}`;
  const identifiers = `<code>${escapeHtml(data.goal_id)}</code>`
    + ` · risk ${escapeHtml((data.risk || {}).level || "unknown")}`
    + ` · <code>${escapeHtml(data.branch || "no branch")}</code>`;
  const panel = data.checkpoint && data.checkpoint.state === "running" ? checkpointPanel(data) : runPanel(data);
  return `${formattingNote()}<p class="breadcrumb"><a href="#/pipeline">&larr; Pipeline</a></p>
    <h1>${typeof data.title === "string" && data.title.trim() ? escapeHtml(data.title) : "Description unavailable"}</h1>
    <p class="pills">${pills}</p>
    <p class="goal-identifiers">${identifiers}</p>
    ${outcome}
    ${autonomy}
    <div class="goal-split">
      ${trackSection(data)}
      ${panel}
    </div>
    <div data-help="tabs">${tabsScreen([
      { id: "progress", label: "Progress", html: progressTab(data, owner, accept) },
      { id: "catalog", label: "Outcomes & behaviors", html: catalogTab(data) },
      { id: "findings", label: "Findings & decisions", html: findingsTab(data, owner) },
      { id: "evidence", label: "Evidence", html: evidenceTab(data) },
      { id: "cost", label: "Cost & usage", html: costTab(data) },
    ])}</div>`;
}

/** Read-only checkpoint and decision provenance from the controller. */
// governs: B-ae66fe4b
function oversightSection(data) {
  const clock = data.checkpoint;
  const digest = data.decision_digest;
  if (!clock && !digest) return "";
  const value = (v) => escapeHtml(v ?? "unknown");
  const timing = clock ? '<p>Interval ' + value(clock.interval_ms) + 'ms (' + value(clock.interval_source) + '); elapsed ' + value(clock.elapsed_working_ms) + 'ms; remaining ' + value(clock.remaining_ms) + 'ms. ' + value(clock.wait_reason || clock.state) + '</p>' : '';
  const choices = (digest?.decisions || []).map(row => '<li class="row">' + itemReference(row.id, row.question, { owner: { id: data.goal_id, title: data.title }, source: 'status.decision_digest' }) + '<span>' + value(row.provenance) + ': ' + value(row.question) + '</span><pre>' + value(JSON.stringify(row.resolution)) + '</pre></li>').join('');
  const details = digest ? '<p>Full record <code>' + value(digest.full_record) + '</code>; graph <code>' + value(digest.graph_record) + '</code></p><ul class="rows">' + choices + '</ul>'
    + '<details><summary>Criterion changes, ignored findings and unresolved obligations</summary><pre>' + value(JSON.stringify({ criterion_changes: digest.criterion_changes, ignored_findings: digest.ignored_findings, unresolved_obligations: digest.unresolved_obligations, unreadable: digest.unreadable }, null, 2)) + '</pre></details>' : '';
  return '<section><h2>Checkpoint and decisions</h2>' + timing + details + '</section>';
}
