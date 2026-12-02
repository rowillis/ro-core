// Process designer: Rodney Willis
// The write surface: the approval card, the two-step confirmation, and how a
// controller outcome is rendered.
//
// The card is the whole point of the tier split being visible rather than
// collapsed (plan S2). It states which of the two authorities is stopping the
// caller, shows the exact argv that will be spawned, and runs nothing until
// the operator acts. Nothing here decides whether a command may run — the
// server issues the card and consumes it, and this module renders what comes
// back and posts the id forward.
import { escapeHtml, statusChip, itemReference } from "./render.js";

/**
 * The argv as the operator reads it, one argument per line. Rendered as a
 * block rather than a joined string because an argument containing a space is
 * indistinguishable from two arguments once joined, and "the exact argv" is
 * the claim being made.
 */
// governs: B-3654a219
export function argvBlock(argv) {
  if (!Array.isArray(argv) || !argv.length) return "";
  return `<ol class="argv" data-help="willRun">${argv.map((part) => `<li><code>${escapeHtml(String(part))}</code></li>`).join("")}</ol>`;
}

/**
 * An approval card. Three shapes, and the difference matters:
 *
 * - T1 held: nothing to type, one Run button, argv already complete.
 * - T2 held with no name yet: a name field, and the argv is honestly a prefix
 *   — `--approved-by` is not on it because nobody has been named.
 * - T2 named: the argv is COMPLETE, including the name, and the only action is
 *   to run exactly that. This is the step that makes "the exact argv shown
 *   before it runs" true rather than nearly true.
 */
// governs: B-fb3f721a, B-f6516d05
export function approvalCard(card, { awaitingConfirmation = false, references = {}, lastApprover = "" } = {}) {
  const argv = Array.isArray(card.argv) ? card.argv : [];
  const goalIndex = argv.indexOf("--goal");
  const ownerId = goalIndex >= 0 ? argv[goalIndex + 1] : null;
  const targets = argv.flatMap((flag, index) => ["--goal", "--idea", "--plan", "--release", "--behavior", "--node"].includes(flag) && typeof argv[index + 1] === "string"
    ? [itemReference(argv[index + 1], references[flag === "--node" ? ownerId + "/" + argv[index + 1] : argv[index + 1]]?.title, { source: "approval argv target", owner: flag === "--node" && ownerId ? { id: ownerId, title: references[ownerId]?.title } : undefined })] : []);
  const gate = card.gate
    ? `<p class="gate">${escapeHtml(card.gate)}</p>`
    : `<p class="gate">this command runs directly</p>`;
  const named = Boolean(card.approved_by);
  const heading = named
    ? "Confirm — this is exactly what will run"
    : (card.tier === "T1" ? "Confirm — this changes state" : "A person must authorize this");

  // Prefilled with the last name this browser used (section 5), so a person
  // authorizing a run of cards types it once. Prefilling is not asserting: the
  // name reaches the controller only when they press Authorize.
  const nameField = (!named && card.tier !== "T1")
    ? `<label class="approver" data-help="approver">Your name
         <input type="text" id="card-approver" autocomplete="name" placeholder="who is authorizing this"${
           lastApprover ? ` value="${escapeHtml(lastApprover)}"` : ""}>
       </label>`
    : "";

  const nameShown = named
    ? `<p class="meta">authorized by <strong>${escapeHtml(card.approved_by)}</strong></p>`
    : "";

  // A T2 card that has not been named yet cannot claim to show the whole
  // line, and saying so is better than quietly showing a prefix.
  const prefixNote = (!named && card.tier !== "T1")
    ? `<p class="meta">your name is appended to this before it runs; you will see the finished line first</p>`
    : "";

  const action = named || card.tier === "T1"
    ? `<button type="button" id="card-run" data-card="${escapeHtml(card.id)}" class="primary">Run it</button>`
    : `<button type="button" id="card-approve" data-card="${escapeHtml(card.id)}" class="primary">Authorize</button>`;

  return `<section class="card" data-card="${escapeHtml(card.id)}" data-tier="${escapeHtml(card.tier)}">
    <h2>${escapeHtml(heading)}</h2>
    <p><code>${escapeHtml(card.command)}</code> ${statusChip(card.tier === "T1" ? "active" : "awaiting_human")}</p>
    ${targets.length ? `<p>Applies to: ${targets.join("; ")}</p>` : ""}
    ${gate}
    ${nameShown}
    ${argvBlock(card.spawn_argv)}
    ${prefixNote}
    ${nameField}
    <p class="actions">
      ${action}
      <button type="button" id="card-discard" data-card="${escapeHtml(card.id)}">Discard</button>
    </p>
    ${awaitingConfirmation ? '<p class="meta">nothing has run yet</p>' : ""}
  </section>`;
}

/**
 * A controller outcome, refusal included. A refusal is an ordinary outcome
 * carrying its code (plan S1), so it renders as a result with its code and
 * message rather than as an error state — the operator asked a question and
 * this is the answer.
 */
// governs: B-a99cd19c
export function outcomePanel(outcome) {
  if (!outcome) return "";
  // An invocation that ran but could not be recorded. Shown above the outcome
  // itself, because "this happened and nothing wrote it down" is the more
  // urgent fact: the activity log is the only record that it ran at all.
  const targets = ["goal_id", "idea_id", "release_id", "behavior_id", "plan"].filter(key => typeof outcome[key] === "string").map(key => {
    const record = { goal_id: outcome.goal, idea_id: outcome.idea, release_id: outcome.release, behavior_id: outcome.behavior }[key];
    const label = record?.id === outcome[key] ? record.title || record.name || record.statement : undefined;
    return itemReference(outcome[key], label, { source: "controller command outcome." + key });
  }).join("; ");
  const unlogged = outcome.activity_logged === false
    ? `<p class="refusal-code">this ran but was NOT recorded in the activity log — ${escapeHtml(outcome.activity_error || "the log could not be written")}</p>`
    : "";
  if (outcome.ok) {
    return `<section class="outcome outcome-good">
      <h2>Done</h2>
      ${unlogged}
      <p><code>${escapeHtml(outcome.command || "")}</code> ${statusChip("done")}</p>
      ${targets ? `<p class="meta">${targets}</p>` : ""}
      <p class="actions"><button type="button" id="outcome-ack" class="primary">Acknowledge</button></p>
    </section>`;
  }
  return `<section class="outcome outcome-refused">
    <h2>The controller refused it</h2>
    ${unlogged}
    <p class="refusal-code"><code>${escapeHtml(outcome.code || "refused")}</code></p>
    <p>${escapeHtml(outcome.message || "no reason given")}</p>
    ${outcome.stderr ? `<pre class="stderr">${escapeHtml(String(outcome.stderr).slice(0, 2000))}</pre>` : ""}
    <p class="meta">nothing changed; the refusal is the controller's answer, not a failure of this app</p>
    <p class="actions"><button type="button" id="outcome-ack" class="primary">Acknowledge</button></p>
  </section>`;
}

/** One activity line, as the log recorded it. */
// governs: B-b0786803
function activityRow(entry) {
  const when = escapeHtml(String(entry.at || "").replace("T", " ").replace(/\.\d+Z$/, "Z"));
  const verdict = entry.ok ? statusChip("done") : statusChip("failed");
  const code = entry.code ? `<code class="meta">${escapeHtml(entry.code)}</code>` : "";
  const who = (entry.provenance || {}).approved_by
    ? `<span class="meta">${escapeHtml(entry.provenance.approved_by)}</span>`
    : "";
  return `<li class="row">
    <code class="meta">${when}</code>
    <code>${escapeHtml(entry.command || "")}</code>
    <span class="meta">${escapeHtml(entry.tier || "")}</span>
    ${verdict}${code}${who}
  </li>`;
}

/**
 * The activity screen: what this checkout has run. Reads the log the server
 * writes, so it answers "what did this app do" rather than "what does the
 * workspace look like" — which every other screen already answers.
 */
// governs: B-b0786803
export function activityScreen(data) {
  if (!data.ok) {
    return `<h1>Activity</h1><div class="refusal"><p class="refusal-code">${escapeHtml(data.code || "refused")}</p>`
      + `<p>${escapeHtml(data.message || "the activity log could not be read")}</p></div>`;
  }
  const entries = data.entries || [];
  if (!entries.length) {
    return `<h1>Activity</h1><p class="empty">Nothing has been run from this app yet.</p>`;
  }
  // Newest first: the question is almost always "what just happened".
  const rows = [...entries].reverse().map(activityRow).join("");
  return `<h1>Activity</h1>
    <p class="meta">${entries.length} invocation${entries.length === 1 ? "" : "s"} from this checkout</p>
    <ul class="rows">${rows}</ul>`;
}
