// Process designer: Rodney Willis
// Accepting satisfied goals: eligibility, the batch, and the one result it
// produces (.gdd/plans/2026-09-accepting-satisfied-goals-in-the-ui.md).
//
// Nothing here writes. Each eligible row travels the control-surface write
// path the single-goal Accept already uses — hold a card, name it, run the
// named card — so every row is its own invocation, its own activity entry,
// and its own answer from the controller. What this module adds is the
// judgement on top: which rows are sent, how one name covers them, and how a
// partly-refused batch reads.
import { escapeHtml, statusChip, itemReference } from "./render.js";
import { argvBlock } from "./write-surface.js";
import { outcomesList, beforeYouAcceptSection, completeReview } from "./goal-detail.js";

// The one status `goal accept` takes. Evaluated against what the screen last
// read, as a courtesy: the controller's own refusal stays the authority on
// every row that is sent.
// governs: B-d12c8443
const ACCEPTABLE = "satisfied";

/**
 * S2: split a selection into what is sent and what is skipped, once, at
 * submission. The selection itself is never filtered, and a row missing from
 * what was read is skipped rather than sent — there is no status to judge it
 * by.
 */
// governs: B-d12c8443
export function planBatch(goals, goalIds) {
  const byId = new Map((goals || []).map((goal) => [goal.id, goal]));
  const eligible = [];
  const skipped = [];
  for (const id of goalIds) {
    const goal = byId.get(id);
    if (!goal) skipped.push({ goal_id: id, because: "unread" });
    else if (goal.status === ACCEPTABLE) eligible.push(id);
    else skipped.push({ goal_id: id, because: goal.status });
  }
  return { eligible, skipped };
}

// The app's own codes for a controller process that ran but whose answer
// could not be read (commands.mjs): whether it accepted is unknown.
// governs: B-ca00cb4d
const RAN_UNREADABLE = new Set(["controller_output_too_large", "controller_silent", "controller_unparseable"]);

/**
 * Phase one for a row: hold a card and name it. Neither step runs the
 * controller, so a failure here is this app's, and the row is unsent. What
 * comes back on success is a named card whose `spawn_argv` is the complete
 * line that will run, which the confirm panel shows before anything does.
 */
// governs: B-ca00cb4d, B-67003c84
async function prepareRow(post, goalId, approvedBy, reviewed) {
  const unsent = (answer) => ({ goal_id: goalId, code: answer.code || "refused", message: answer.message || "no reason given" });
  try {
    // The digest of the Before you accept list the screen displayed, when it
    // displayed one; without it the controller refuses a goal whose list has
    // entries, and the card shows that refusal.
    const held = await post("/api/invoke", { command: "goal accept", flags: { goal: goalId, ...(reviewed ? { reviewed } : {}) } });
    if (!held.ok || !held.card) return { unsent: unsent(held) };
    const named = await post("/api/approvals/approve", { card: held.card.id, approved_by: approvedBy });
    if (!named.ok || !named.card) return { unsent: unsent(named) };
    return { prepared: { goal_id: goalId, card: named.card } };
  } catch (error) {
    return { unsent: { goal_id: goalId, code: "request_failed", message: String(error && error.message || error) } };
  }
}

/**
 * A goal the controller refused `outcome_unreviewed` names the outcomes a
 * person still has to confirm, restate or reject; the refused row carries
 * their ids so the result says which, not only that some are waiting.
 */
// governs: B-64de1e1a, B-df19dd19
function unreviewedOutcomes(answer) {
  if (!answer || answer.ok || answer.code !== "outcome_unreviewed") return {};
  const listed = answer.details && Array.isArray(answer.details.outcomes) ? answer.details.outcomes : [];
  const ids = listed.map((item) => item && item.outcome_id).filter((id) => typeof id === "string");
  const statements = Object.fromEntries(listed.filter((item) => item && typeof item.outcome_id === "string")
    .map((item) => [item.outcome_id, typeof item.statement === "string" ? item.statement : null]));
  return ids.length ? { outcomes: ids, outcome_statements: statements } : {};
}

// Both supported producer forms name the selected goal. When a response
// supplies both forms, neither may contradict the other. An event also keeps
// the actual named authority of the card that was run.
// governs: B-ca00cb4d
function confirmsAcceptance(outcome, goalId, approvedBy) {
  if (outcome.goal_id !== goalId || outcome.dry_run === true) return false;
  const hasGoal = Object.hasOwn(outcome, "goal");
  const hasEvent = Object.hasOwn(outcome, "event");
  if (hasGoal && (!outcome.goal || Array.isArray(outcome.goal) || typeof outcome.goal !== "object" || outcome.goal.id !== goalId || outcome.goal.status !== "accepted")) return false;
  if (hasEvent) {
    const event = outcome.event;
    if (!event || Array.isArray(event) || typeof event !== "object" || event.type !== "goal.accepted" || event.goal_id !== goalId) return false;
    const payload = event.payload;
    if (!payload || Array.isArray(payload) || typeof payload !== "object" || typeof payload.approved_by !== "string" || !payload.approved_by.trim() || payload.approved_by !== approvedBy) return false;
  }
  return (outcome.command === "goal.accepted" && hasEvent) || (outcome.command === "goal accept" && hasGoal);
}

/**
 * Phase two for a row: run the named card, exactly the line the panel showed.
 * Refused holds only the controller's own answers (`answered_by: "controller"`);
 * a lost response, or an answer the app could not read, is an unknown outcome,
 * never "not sent"; anything else never reached a controller decision.
 */
// governs: B-ca00cb4d, B-64de1e1a
async function runPrepared(post, { goal_id: goalId, card }) {
  const argv = card.spawn_argv;
  let outcome;
  try {
    outcome = await post("/api/approvals/run", { card: card.id });
  } catch (error) {
    return { bucket: "unknown", row: { goal_id: goalId, code: "response_lost", message: String(error && error.message || error) }, argv };
  }
  if (!outcome || typeof outcome !== "object" || typeof outcome.ok !== "boolean") return { bucket: "unknown", row: { goal_id: goalId, code: "unsupported_result", message: "The run response was not a recognized controller result. Read the goal again." }, argv };
  const row = { goal_id: goalId, code: outcome.code || "refused", message: outcome.message || "no reason given", ...unreviewedOutcomes(outcome) };
  if (!outcome.ok && outcome.answered_by !== "controller" && RAN_UNREADABLE.has(outcome.code)) {
    return { bucket: "unknown", row: { ...row, message: outcome.message || "the controller's answer could not be read" }, argv };
  }
  if (!outcome.ok) return { bucket: outcome.answered_by === "controller" ? "refused" : "unsent", row, argv };
  if (!confirmsAcceptance(outcome, goalId, card.approved_by)) return { bucket: "unknown", row: { ...row, code: "unsupported_result", message: "The response did not confirm acceptance of the selected goal. Read its status again." }, argv };
  return { bucket: "succeeded", row: { goal_id: goalId, moved_to: "accepted" }, argv };
}

/**
 * S2 and phase one over the batch: judge eligibility, then hold and name each
 * eligible row in order. Nothing has run when this returns; `prepared` holds
 * the named cards the confirm panel shows, and a row that could not be
 * prepared is already unsent.
 */
// governs: B-ca00cb4d, B-67003c84
export async function prepareBatch({ post, goals, goalIds, approvedBy, from }) {
  if (typeof approvedBy !== "string" || !approvedBy.trim()) return { approved_by: approvedBy, from, skipped: [], prepared: [], unsent: goalIds.map(goal_id => ({ goal_id, code: "approval_required", message: "A person must supply their name." })) };
  const plan = planBatch(goals, goalIds);
  const reviewedBy = new Map((goals || []).filter((goal) => goal.reviewed).map((goal) => [goal.id, goal.reviewed]));
  const batch = { labels: Object.fromEntries((goals || []).map(goal => [goal.id, goal.title])), approved_by: approvedBy, from, skipped: plan.skipped, unsent: [], prepared: [] };
  for (const goalId of plan.eligible) {
    const answer = await prepareRow(post, goalId, approvedBy, reviewedBy.get(goalId));
    if (answer.prepared) batch.prepared.push(answer.prepared);
    else batch.unsent.push(answer.unsent);
  }
  return batch;
}

/**
 * W2 and phase two: run every prepared card, in order; a refusal on one does
 * not stop the rows after it. A batch of one -- the goal detail's Accept --
 * takes this same path and returns this same shape.
 */
// governs: B-ca00cb4d
export async function executeBatch({ post, batch }) {
  const result = {
    labels: batch.labels, approved_by: batch.approved_by, from: batch.from, invocations: [],
    succeeded: [], skipped: batch.skipped, refused: [], unsent: [...batch.unsent], unknown: [],
  };
  for (const prepared of batch.prepared) {
    const answer = await runPrepared(post, prepared);
    if (answer.argv) result.invocations.push(answer.argv);
    result[answer.bucket].push(answer.row);
  }
  return result;
}

/** Both phases with no confirmation between them: what the tests drive. */
// governs: B-ca00cb4d
export async function runBatch(options) {
  return executeBatch({ post: options.post, batch: await prepareBatch(options) });
}

/**
 * Between the phases: every complete line that will run, exactly as each
 * named card carries it, before any of them does. Run executes those cards
 * and nothing else; Discard drops them and nothing runs.
 */
// governs: B-ca00cb4d
export function confirmPanel(batch) {
  const n = batch.prepared.length;
  const lines = batch.prepared.map((row) => `<li><p class="meta">${itemReference(row.goal_id, batch.labels?.[row.goal_id], { source: "acceptance selection" })}</p>${argvBlock(row.card.spawn_argv)}</li>`).join("");
  const aside = [
    batch.skipped.length ? `${batch.skipped.length} skipped (not satisfied when read)` : "",
    batch.unsent.length ? `${batch.unsent.length} could not be prepared` : "",
  ].filter(Boolean).join(" · ");
  return `<section class="card" data-accept-confirm="${n}" data-tier="T2">
    <h2>Confirm — this is exactly what will run</h2>
    <p class="meta">authorized by <strong>${escapeHtml(batch.approved_by)}</strong>. Nothing has run yet. A refusal on one does not stop the rest.</p>
    <ol class="confirm-lines">${lines}</ol>
    ${aside ? `<p class="meta">${escapeHtml(aside)}; these are named in the result.</p>` : ""}
    <p class="actions">
      <button type="button" id="accept-run" class="primary">Run ${n === 1 ? "1 invocation" : `${n} invocations`}</button>
      <button type="button" id="accept-discard">Discard</button>
    </p>
  </section>`;
}

/** `partial` is the case that matters most: something worked and something did not. */
// governs: B-ca00cb4d
export function resultShape(result) {
  if (result.succeeded.length && (result.refused.length || result.skipped.length || unsentOf(result).length || unknownOf(result).length)) return "partial";
  if (result.succeeded.length) return "clean";
  return "none";
}

// governs: B-ca00cb4d
function unsentOf(result) {
  return result.unsent || [];
}

// governs: B-ca00cb4d
function unknownOf(result) {
  return result.unknown || [];
}

// governs: B-ca00cb4d
export function resultHeadline(result) {
  const unsent = unsentOf(result).length;
  const unknown = unknownOf(result).length;
  if (unknown) {
    // Never "nothing was accepted": some of these may have been.
    const n = result.succeeded.length + result.skipped.length + result.refused.length + unsent + unknown;
    const parts = [`${result.succeeded.length} of ${n} confirmed accepted`, `${unknown} outcome unknown`];
    if (result.refused.length) parts.push(`${result.refused.length} refused`);
    if (result.skipped.length) parts.push(`${result.skipped.length} skipped`);
    if (unsent) parts.push(`${unsent} could not reach the controller`);
    return parts.join(" — ");
  }
  if (unsent && !result.succeeded.length && !result.skipped.length && !result.refused.length) {
    return `Nothing was accepted — ${unsent} could not reach the controller`;
  }
  const base = threeBucketHeadline(result, unsent);
  return unsent ? `${base} — ${unsent} could not reach the controller` : base;
}

// governs: B-ca00cb4d
function threeBucketHeadline(result, unsent) {
  const shape = resultShape(result);
  const n = result.succeeded.length + result.skipped.length + result.refused.length + unsent;
  if (shape === "clean") return `${result.succeeded.length} of ${n} accepted`;
  if (shape === "partial") return `${result.succeeded.length} of ${n} accepted — the rest did not run or were refused`;
  if (result.refused.length && !result.skipped.length) return `Nothing was accepted — ${result.refused.length} refused`;
  if (!result.refused.length) return `Nothing was sent — ${result.skipped.length} skipped`;
  return `Nothing was accepted — ${result.skipped.length} skipped, ${result.refused.length} refused`;
}

// governs: none
function bucket(name, rows, why, renderRow) {
  const body = rows.length
    ? `<ul class="bucket-list">${rows.map(renderRow).join("")}</ul>`
    : `<p class="bucket-empty">Nothing in this bucket for this batch.</p>`;
  return `<div class="bucket" data-bucket="${name}">
    <h4>${escapeHtml(name)} <span class="b-n">${rows.length}</span></h4>
    <p class="bucket-why">${escapeHtml(why)}</p>
    ${body}
  </div>`;
}

/**
 * S3: one result, three buckets, always all three, with the tally above them
 * so a partial failure cannot read as a total one.
 */
// governs: B-ca00cb4d, B-64de1e1a, B-df19dd19
export function batchResultPanel(result) {
  if (!result) return "";
  const unsent = unsentOf(result);
  const unknown = unknownOf(result);
  const n = result.succeeded.length + result.skipped.length + result.refused.length + unsent.length + unknown.length;
  const sent = result.invocations.length;
  const unknownList = unknown.length
    ? `<div class="unsent" data-unknown="${unknown.length}"><h4>Outcome unknown <span class="b-n">${unknown.length}</span></h4>
      <p class="bucket-why">The controller was run for these, but its answer never arrived or could not be read, so whether it accepted them is not known. Read the goals again to see where each now stands; that is a read, not a retry.</p>
      <p class="actions"><button type="button" id="batch-reread">Read the goals again</button></p>
      <ul class="bucket-list">${unknown.map((row) => `<li>${itemReference(row.goal_id, result.labels?.[row.goal_id], { source: "acceptance selection" })} <code class="refusal-code">${escapeHtml(row.code)}</code><p>${escapeHtml(row.message)}</p></li>`).join("")}</ul></div>`
    : "";
  // Not a fourth controller bucket: these never got a controller decision,
  // so they are listed apart from the three, with this app's own reason.
  const unsentList = unsent.length
    ? `<div class="unsent" data-unsent="${unsent.length}"><h4>Could not reach the controller <span class="b-n">${unsent.length}</span></h4>
      <p class="bucket-why">This app could not get these to a controller decision. Nothing was decided for them; the code and message are this app's.</p>
      <ul class="bucket-list">${unsent.map((row) => `<li>${itemReference(row.goal_id, result.labels?.[row.goal_id], { source: "acceptance selection" })} <code class="refusal-code">${escapeHtml(row.code)}</code><p>${escapeHtml(row.message)}</p></li>`).join("")}</ul></div>`
    : "";
  const tally = ["succeeded", "skipped", "refused"].map((name) => `<div class="tally" data-bucket="${name}">`
    + `<span class="t-n">${result[name].length}</span> <span class="t-l">${name}</span></div>`).join("");
  return `<section class="result outcome" data-shape="${resultShape(result)}" role="status" aria-live="polite">
    <h2>${escapeHtml(resultHeadline(result))}</h2>
    <p class="meta">One result for one submission of ${n} selected ${n === 1 ? "row" : "rows"}, authorized by ${escapeHtml(result.approved_by)}, from the goal ${escapeHtml(result.from)}. ${sent} ${sent === 1 ? "invocation was" : "invocations were"} sent.</p>
    <div class="result-tally">${tally}</div>
    <div class="buckets">
      ${bucket("succeeded", result.succeeded, "The controller accepted these. Each moved to the status named beside it.",
        (row) => `<li>${itemReference(row.goal_id, result.labels?.[row.goal_id], { source: "acceptance selection" })} → ${statusChip(row.moved_to)}</li>`)}
      ${bucket("skipped", result.skipped, "What this screen decided not to send, because the status it had read was not satisfied. No command ran for these.",
        (row) => `<li>${itemReference(row.goal_id, result.labels?.[row.goal_id], { source: "acceptance selection" })} <span class="meta">was</span> ${statusChip(row.because)} <span class="meta">not sent</span></li>`)}
      ${bucket("refused", result.refused, "What the controller declined. These were sent, and the refusal is the controller's own, with its code.",
        (row) => `<li>${itemReference(row.goal_id, result.labels?.[row.goal_id], { source: "acceptance selection" })} <code class="refusal-code">${escapeHtml(row.code)}</code><p>${escapeHtml(row.message)}</p>`
          + `${row.outcomes && row.outcomes.length ? `<p class="meta" data-unreviewed-outcomes="${row.outcomes.length}">Awaiting your review: ${row.outcomes.map((id) => itemReference(id, row.outcome_statements?.[id], { source: "goal accept refusal details.outcomes.statement" })).join(", ")}</p>` : ""}</li>`)}
    </div>
    ${unknownList}
    ${unsentList}
    <p class="meta">Skipped is this screen's decision not to send a row; refused is the controller declining one that was sent; a row that could not reach the controller is listed apart from both. Acknowledging does not retry and does not write.</p>
    <p class="actions"><button type="button" id="batch-ack" class="primary">Acknowledge</button></p>
  </section>`;
}

/**
 * The goal accept line one eligible row will run, with the name exactly as
 * typed so far — shown on the form before anything is authorized, and
 * rewritten on every keystroke. With no eligible row there is no line.
 */
// governs: B-d12c8443
export function acceptLine(goalId, name) {
  if (!goalId) return "";
  const shown = name === "" ? "<name>" : name;
  const quoted = /[$`\\\r\n]/.test(shown) ? "'" + shown.replaceAll("'", "'\\''") + "'" : JSON.stringify(shown);
  return `gdd goal accept --goal ${goalId} --approved-by ${quoted}`;
}

/**
 * The outcomes of every row the batch will send, read from each goal's status
 * after the form opens (app.js fills `outcomes` as each read lands), so the
 * person sees what each goal is for, and which of its outcomes are still
 * proposed, before naming themselves. Reads only: reviewing a proposal stays
 * the controller's outcome confirm and outcome reject.
 */
// governs: B-31c84012, B-5dfcd159
export function acceptOutcomes(eligible, outcomes = {}) {
  if (!eligible.length) return "";
  return `<h3>What these goals are for</h3>` + eligible.map((id) => `<div class="accept-outcomes-goal" data-goal="${escapeHtml(id)}"><p>${itemReference(id, outcomes[id]?.title, { source: "goal status" })}</p>`
    + `${outcomes[id] ? outcomesList(outcomes[id]) + beforeYouAcceptSection(outcomes[id]) : '<p class="meta">Reading outcomes…</p>'}</div>`).join("");
}

/**
 * Which eligible rows still have no complete controller review. Authorization
 * waits on these: the controller refuses `goal accept --reviewed` without the
 * digest of the list the person was shown, and a status read of a real
 * workspace takes tens of seconds, so the form says it is reading rather than
 * refusing a click that was never going to work.
 */
// governs: B-5dfcd159
export function reviewState(eligible, outcomes = {}) {
  const missing = eligible.filter((id) => !completeReview(outcomes[id], id));
  // A read that came back and still does not carry a complete list failed;
  // one that has not come back at all is simply not here yet.
  const failed = missing.filter((id) => Boolean(outcomes[id]));
  return { ready: missing.length === 0, missing, failed };
}

/**
 * What the form says above the Accept control while a review is outstanding:
 * that it is still reading, or that a read failed and can be run again.
 */
// governs: B-5dfcd159
export function acceptWaitNote(state) {
  if (state.ready) return "";
  if (state.failed.length) {
    return `The controller review could not be read for ${state.failed.length === 1 ? "this goal" : `${state.failed.length} goals`}. `
      + `Accepting stays closed until it is read. <button type="button" id="accept-review-retry">Read it again</button>`;
  }
  return `Reading the controller review\u2026 Accepting opens when it lands.`;
}

/**
 * The tier-2 form for a batch: one name field, the line that will run with the
 * name as typed, and what the selection holds right now. Cancel runs nothing.
 */
// governs: B-d12c8443, B-31c84012
export function acceptForm({ goals, goalIds, from, name = "", outcomes = {} }) {
  const plan = planBatch(goals, goalIds);
  const review = reviewState(plan.eligible, outcomes);
  const more = plan.eligible.length > 1
    ? `<p class="meta">and ${plan.eligible.length - 1} more, the same command with a different --goal. A refusal on one does not stop the rest.</p>`
    : "";
  const skipped = plan.skipped.length
    ? `<ul class="meta">${plan.skipped.map((row) => `<li>${itemReference(row.goal_id, goals.find(goal => goal.id === row.goal_id)?.title, { source: "acceptance selection" })} — ${escapeHtml(row.because)}</li>`).join("")}</ul>`
    : "";
  const none = plan.eligible.length
    ? ""
    : `<p class="meta">Nothing in this selection is satisfied. Submitting sends no command and returns a result whose skipped bucket names every row.</p>`;
  const label = plan.eligible.length === 1 ? "Authorize and accept 1 goal" : `Authorize and accept ${plan.eligible.length} goals`;
  return `<section class="card" data-accept-form="${escapeHtml(from)}" data-tier="T2">
    <h2>Accept ${goalIds.length === 1 ? "this goal" : `${goalIds.length} goals`}</h2>
    <p class="gate">goal accept is tier 2: the controller refuses it without --approved-by naming the person who accepted.</p>
    <p>One name covers every row in this batch. It is written verbatim into each invocation and into the activity log, once per row.</p>
    ${plan.eligible.length ? `<pre class="accept-line"><code id="accept-line" data-goal="${escapeHtml(plan.eligible[0])}">${escapeHtml(acceptLine(plan.eligible[0], name))}</code></pre>` : ""}
    <p class="meta">After you authorize, each complete line is shown exactly as it will run, and nothing runs until you confirm it.</p>
    ${more}
    <p><strong>${plan.eligible.length}</strong> satisfied — will be sent · <strong>${plan.skipped.length}</strong> other status — will be skipped and named in the result</p>
    ${skipped}
    ${none}
    <div id="accept-outcomes">${acceptOutcomes(plan.eligible, outcomes)}</div>
    <label class="approver">Who is accepting these outcomes?
      <input type="text" id="accept-approver" autocomplete="name" value="${escapeHtml(name)}" placeholder="who is authorizing this">
    </label>
    <p class="meta" id="accept-wait">${acceptWaitNote(review)}</p>
    <p class="actions">
      <button type="button" id="accept-submit" class="primary"${review.ready ? "" : " disabled"}>${escapeHtml(label)}</button>
      <button type="button" id="accept-cancel">Cancel</button>
    </p>
    <p class="meta">Cancel stops the action and writes nothing. The controller is never called.</p>
  </section>`;
}
