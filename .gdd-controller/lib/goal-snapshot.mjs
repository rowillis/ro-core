// Process designer: Rodney Willis
// Pure goal projection, outcome lookup, plan-slice, byte-restore, and
// acceptance-summary helpers shared by the controller entrypoint and commands/.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BEHAVIOR_ID_PATTERN, ControllerError, existsSync, fail, fingerprint, loadEvents, paths, readJson, readText, relative, slashPath,
} from "./core.mjs";
import { ENVELOPE_HEADING, INPUT_FORMS_HEADING, fsErrorCode, parseInputForms, parseOperatingEnvelope, parsePlan, parseWorkList, planApprovalState, readSliceLedger, renderInputFormRow, sliceReminder, sliceSummary } from "./plans.mjs";
import { CAPABILITY_ROLE, GOAL_TERMINAL } from "./transitions.mjs";
import { recordedOutOfEnvelopeNotes } from "./envelope.mjs";
import { acceptancePresentation, literal, literalProse, workspaceReferences } from "./presentation.mjs";
import { duration } from "./cost.mjs";
import { readIdeasLocal } from "./ideastore.mjs";
import { LINK_REASON_MINIMUM, goalOutcomeReport, loadCatalogRecord, outcomeText, validCatalogRecord } from "./outcomes.mjs";
import { gitProcessEnv } from "./refstore.mjs";
import { listBehaviors, readBehavior, readableBehaviors, closedTestRunWaiver, testRunWaiverText } from "./audit.mjs";
import { readRegistry, registryDisclosures } from "./test-registry.mjs";

// governs: none
const DEFAULT_PROCESS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The behaviors this goal preserves that now carry a reported defect.
 *
 * A record that will not parse is skipped for the same reason
 * `governingBehaviors` skips one: this runs inside `writeGoalSnapshot`, on
 * every commit, and a projection must not take the workspace down over a file
 * it cannot read. `unreadableBehaviors` names the file beside the projection,
 * and the audit still fails on it.
 */
// governs: none
export function defectiveBehaviors(workspace, goal) {
  const found = new Set();
  for (const constraint of goal.constraints || []) {
    const behaviorId = constraint.behavior_id;
    if (!behaviorId || !existsSync(paths.behavior(workspace, behaviorId))) continue;
    try {
      if (readBehavior(workspace, behaviorId).defect) found.add(behaviorId);
    } catch { /* reported by unreadableBehaviors */ }
  }
  return found;
}

/**
 * The preservation constraints of a closed goal -- satisfied, accepted,
 * cancelled or migrated -- whose behavior's statement in the catalog is no
 * longer the one the constraint kept. A closed goal keeps the wording it
 * closed on and nothing compares it with the catalog; this only lets its
 * projection say the catalog has moved since. A goal in flight returns none:
 * `behavior amend` reconciles its constraints instead. A record that will not
 * parse is skipped, as `defectiveBehaviors` skips one.
 */
// governs: B-df3289b9
export function catalogChangedSince(workspace, goal) {
  if (!GOAL_TERMINAL.includes(goal.status)) return [];
  const changed = [];
  for (const constraint of goal.constraints || []) {
    const behaviorId = constraint.behavior_id;
    if (!behaviorId || !existsSync(paths.behavior(workspace, behaviorId))) continue;
    try {
      if (readBehavior(workspace, behaviorId).statement !== constraint.statement) changed.push(constraint.id);
    } catch { /* reported by unreadableBehaviors */ }
  }
  return changed;
}

/** A goal's outcome report (`goalOutcomeReport`), over the readable behavior catalog. */
// governs: B-da91c53b, B-3723384b
export function goalOutcomes(workspace, goal) {
  return goalOutcomeReport(workspace, goal, () => readableBehaviors(workspace).records);
}

/**
 * The fields `status` and `next` carry beside `outcome`: `outcomes` as
 * `{ id, statement, status, area_id, relation, supporting }` rows (every
 * active behavior supporting or protecting each), `outcomes_awaiting_review`
 * while a proposal waits on a person, or `technical` with its reason. Nothing
 * for a goal from before outcomes existed.
 */
// governs: B-3723384b
export function goalOutcomesForReads(workspace, goal) {
  const report = goalOutcomes(workspace, goal);
  if (!report) return {};
  if (report.technical) return { technical: report.technical };
  return {
    outcomes: report.outcomes.map(({ id, statement, status, area_id, relation, supporting }) => ({ id, statement, status, area_id, relation, supporting })),
    ...(report.awaiting_review.length ? { outcomes_awaiting_review: report.awaiting_review } : {}),
    ...(report.unreadable_outcomes ? { unreadable_outcomes: report.unreadable_outcomes } : {}),
  };
}

/** `unreadable_goals` on a command result, present only when there are any. */
// governs: B-1ede1e12
export const unreadableGoals = (failed) => (failed.length ? { unreadable_goals: failed } : {});

// governs: B-fc68591f
export function readBytesIfPresent(path) {
  return existsSync(path) ? readFileSync(path) : null;
}

// governs: B-fc68591f
export function restoreBytes(path, previous) {
  if (previous === null) {
    rmSync(path, { force: true });
    return;
  }
  writeFileSync(path, previous);
}

/** A goal's stored status, or null when no goal.json exists for it. */
// governs: none
export function storedGoalStatus(workspace, goalId) {
  const path = paths.goal(workspace, goalId);
  return existsSync(path) ? readJson(path).status ?? null : null;
}

/** A plan document's slice ledger, with goal statuses read from the workspace. */
// governs: B-5e7c89e4
export function planSliceLedger(workspace, text, parsed) {
  const list = parseWorkList(text, { capabilities: Object.keys(CAPABILITY_ROLE) });
  return readSliceLedger(text, parsed, { goalStatus: (goalId) => storedGoalStatus(workspace, goalId), workItems: list.items, workProblems: list.problems });
}

/**
 * The goal's own plan's pending slices, for `goal close` and `goal accept`:
 * `{ summary, reminder }`; `{ unreadable }` when the plan is gone
 * (`plan_missing`) or its ledger cannot be read; null when the goal names no
 * plan or nothing is pending.
 */
// governs: B-9027953f, B-67003c84
export function goalPlanSlices(workspace, goal) {
  const planName = goal?.origin?.plan;
  if (!planName) return null;
  const path = resolve(workspace, planName);
  if (!existsSync(path)) return { unreadable: planMissing(planName) };
  const read = readPlanForSlices(path, planName);
  if (read.unreadable) return { unreadable: read.unreadable };
  const { text, parsed } = read;
  let ledger;
  try {
    ledger = planSliceLedger(workspace, text, parsed);
  } catch (error) {
    const code = error instanceof ControllerError && ["state_file_conflicted", "unreadable_state"].includes(error.code)
      ? error.code : fsErrorCode(error);
    if (!code) throw error;
    return { unreadable: { plan: planName, problems: [{ line: null, text: planName, expected: `readable emitted goal records (${code})` }] } };
  }
  if (ledger.problems.length) return { unreadable: { plan: planName, problems: ledger.problems } };
  const summary = sliceSummary(planName, parsed, ledger);
  if (!summary.pending.length) return null;
  return { summary, reminder: sliceReminder(summary) };
}

/**
 * A goal's origin plan read for its slice ledger. A file that cannot be read
 * or does not parse as a plan is reported as unreadable -- the goal's own
 * close, accept, status and cancel never refuse because of it -- while an
 * error carrying no refusal code is a controller bug and still throws.
 */
// governs: B-9027953f, B-b8add536
export function readPlanForSlices(path, planName) {
  try {
    const text = readText(path);
    return { text, parsed: parsePlan(text) };
  } catch (error) {
    const code = error.code || fsErrorCode(error);
    if (!code) throw error;
    return { unreadable: { plan: planName, problems: [{ line: null, text: planName, expected: `a readable plan document (${code})` }] } };
  }
}

/** A goal's origin plan that is no longer on disk, as a `plan_slices_unreadable` element. */
// governs: B-9027953f
export function planMissing(planName) {
  return { plan: planName, code: "plan_missing", problems: [{ line: null, text: planName, expected: "the goal's origin plan document (plan_missing)" }] };
}

/**
 * Every decision the agent made under the goal's autonomous grant: each
 * event carrying one, then each behavior it retired. What the autonomy
 * report lists and Before you accept lists again.
 */
// governs: B-9af66546, B-67003c84
export function agentDecisionEvents(workspace, goalId, events) {
  return [...events.filter((event) => event.payload?.decision), ...agentRetirements(workspace, goalId)];
}

/**
 * **Before you accept**: everything a goal changed or let through without a
 * round, for a person to read before acceptance, in the plan's order --
 * decisions answered (a person's, then the agent's), deviations stated at
 * close, minor findings with the behavior each was filed against, carried
 * findings with the goal or behavior each was carried to, and the
 * reviewers' notes, out-of-envelope notes included. `digest` is a SHA-256
 * over the entries, NFC-normalized as a plan approval digest is, so any
 * change to the list changes it. `pendingEvent` is an event about to be
 * appended by the commit rendering this.
 */
// governs: B-67003c84, B-5ee48c5d
// governs: B-67003c84, B-ae66fe4b
// governs: B-1d2d9ff1
// governs: B-514f5598
// governs: B-2f5b07fa, B-48bb2bf9
export function beforeYouAccept(workspace, goal, graph, events, { pendingEvent = null, processRoot = DEFAULT_PROCESS_ROOT } = {}) {
  const all = pendingEvent ? [...events, pendingEvent] : events;
  const entries = [];
  const entryReferences = new Map();
  const add = (kind, source, text, related = []) => {
    const entry = { kind, source, text: String(text).normalize("NFC") };
    entries.push(entry);
    entryReferences.set(entry, related.filter(id => typeof id === "string" && id));
  };
  // First, so an exit-only warning is the first thing a person reads.
  if (goal.test_registry_required === true) {
    for (const row of registryDisclosures(goal.id, readRegistry(workspace, processRoot, goal.id, all))) add(row.kind, row.source, row.text);
  }
  for (const event of all.filter((item) => item.type === "goal.amended" && item.payload?.correction)) {
    const correction = event.payload.correction;
    add("wording_correction", event.id, `${correction.id} read "${correction.old}" and now reads "${correction.new}", corrected as same meaning by ${correction.round ? `answered round ${correction.round}, ` : ""}${correction.from_round}`, [correction.id, correction.from_round]);
  }
  for (const node of (graph.nodes || []).filter((item) => item.type === "decision" && item.status === "resolved" && !item.attributes?.agent_resolution)) {
    const attributes = node.attributes || {};
    add("decision", node.id, `${attributes.question || node.title} — answered "${attributes.choice}" by ${attributes.answered_by || "unrecorded"}${Number.isInteger(attributes.rounds_granted) ? `, granting ${attributes.rounds_granted} rounds` : ""}`);
  }
  for (const node of (graph.nodes || []).filter((item) => item.type === "decision" && item.status === "resolved" && item.attributes?.agent_resolution)) {
    const attributes = node.attributes;
    const r = attributes.agent_resolution;
    add("agent_decision", node.id, `${attributes.question || node.title} — agent ${r.actor} chose "${r.selected}" — ${r.rationale}; rejected ${JSON.stringify(r.rejected)}; proposal ${r.proposal_id}, assessment ${r.assessment}`, [r.proposal_id, r.assessment]);
  }
  for (const event of agentDecisionEvents(workspace, goal.id, all)) {
    const decision = event.payload.decision;
    add("agent_decision", event.id, `${decision.action || event.type}: the agent chose "${decision.chose || decision.selected}" under ${decision.authorized_by_grant || `proposal ${decision.proposal_id}, assessment ${decision.assessment}`} — ${decision.reason || decision.rationale}`, [decision.authorized_by_grant, decision.proposal_id, decision.assessment]);
  }
  let timingHistory;
  try {
    timingHistory = loadEvents(paths.sessionEvents(workspace));
  } catch (error) {
    if (error instanceof ControllerError && ["state_file_conflicted", "unreadable_state"].includes(error.code)) {
      timingHistory = { events: [], errors: [error.message] };
    } else {
      throw error;
    }
  }
  for (const event of timingHistory.events.filter(event => event.payload?.record?.goal_ids?.includes(goal.id) && (["session.started", "session.resumed"].includes(event.type) || event.payload.record.state === "checkpoint_wait" && event.payload.result?.goals))) {
    add("checkpoint", `${event.payload.record.id}/${event.id}`, checkpointAgreementLine(event.type, event.payload.record));
  }
  for (const error of timingHistory.errors) add("checkpoint", ".gdd/sessions/events.jsonl", `Unreadable checkpoint history: ${slashPath(error.replaceAll(workspace, "."))}`);
  const satisfied = all.filter((event) => event.type === "goal.satisfied").at(-1);
  for (const line of satisfied?.payload?.deviation || []) add("deviation", satisfied.id, line);
  for (const node of (graph.nodes || []).filter((item) => item.type === "finding" && item.attributes?.blocking === false)) {
    add("minor_finding", node.id, `${node.attributes.summary || node.title} — ${minorFindingDisposition(node)}`, [node.attributes.behavior_id, node.attributes.carried_to, node.attributes.waived_by_decision, node.attributes.waived_by_agent]);
  }
  // A finding this goal ships past rather than fixes, and where it went.
  for (const node of (graph.nodes || []).filter((item) => item.type === "finding" && item.status === "carried")) {
    add("carried_finding", node.id, `${node.attributes?.summary || node.title} — ${carriedFindingDestination(node.attributes?.carried_to)}`, [node.attributes?.carried_to]);
  }
  const evidence = (graph.nodes || []).filter((node) => node.type === "evidence" && Array.isArray(node.attributes?.notes))
    .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)));
  for (const node of evidence) for (const line of node.attributes.notes) add("note", node.id, line);
  for (const note of recordedOutOfEnvelopeNotes(graph)) add("out_of_envelope", note.evidence_id, `${note.entry_id ? `${note.entry_id}: ` : ""}${note.text}`, [note.entry_id]);
  // The plan this goal was emitted from, while it still has slices neither
  // emitted nor dropped: part of the digest, so a slice decided after the
  // person read the list makes `--reviewed` stale.
  const planSlices = goalPlanSlices(workspace, goal);
  if (planSlices?.reminder) add("plan_slices", planSlices.summary.plan, planSlices.reminder);
  // Last, after every existing entry: the person's waiver of the goal test
  // requirement this close used, with its warnings, so the digest covers it.
  const waived = closedTestRunWaiver(goal, all);
  if (waived) add("test_waiver", satisfied.id, testRunWaiverText(goal.id, waived));
  const fromFile = (kind) => kind === "checkpoint" || kind === "plan_slices" || kind.startsWith("tests");
  const sourceFile = (entry) => entry.kind === "checkpoint" ? ".gdd/sessions/events.jsonl"
    : fromFile(entry.kind) ? entry.source : `.gdd/goals/${goal.id}/graph.json or events.jsonl`;
  const extraRecords = entries.map(entry => ({ item: { id: entry.source }, owner: fromFile(entry.kind) ? null : goal, source: sourceFile(entry) }));
  const ref = controllerReferences(workspace, { goal, graph, extraRecords });
  // Which identifiers actually carry a sentence of their own. One that does
  // not is named by its identifier alone: ref() would otherwise spend a line
  // saying it has no description before the text that holds the meaning. The
  // question goes to ref itself, whose records reach past this goal's graph
  // to the plans, sessions and catalogs an entry can name.
  const text = `${ref(goal.id)}\n\n${beforeYouAcceptText(entries, ref, goal.id, entryReferences, planSlices?.summary)}`;
  return acceptancePresentation(entries, text);
}

/**
 * What became of a non-blocking finding, as Before you accept states it: a
 * resolved finding reads `resolved: <resolution>`, a waived one names what
 * waived it, a carried or behavior-filed one names where it was filed, and a
 * pending one with none of those reads `not filed`. Any other status reads as
 * itself, so a finding is never shown as open or filed when it is neither.
 */
// governs: B-67003c84
export function minorFindingDisposition(node) {
  const attributes = node.attributes || {};
  const parts = [];
  if (node.status === "resolved") parts.push(typeof attributes.resolution === "string" && attributes.resolution.trim() ? `resolved: ${attributes.resolution.trim()}` : "resolved");
  else if (node.status === "waived") {
    const by = attributes.waived_by_decision || attributes.waived_by_agent;
    parts.push(by ? `waived by ${by}` : "waived");
  }
  const filed = attributes.carried_to || attributes.behavior_id;
  if (filed) parts.push(`filed against ${filed}`);
  else if (node.status !== "resolved" && node.status !== "waived") parts.push(node.status === "pending" ? "not filed" : `${node.status}, not filed`);
  return parts.join("; ");
}

/**
 * Where a carried finding went, as Before you accept states it: `finding
 * carry --to-behavior` writes a behavior identifier and `--to` a goal one.
 * Any other stored value names itself without a kind, and an absent one says
 * the destination is unrecorded, so a finding is never shown filed on
 * something it was not.
 */
// governs: B-67003c84
export function carriedFindingDestination(to) {
  if (typeof to !== "string" || !to.trim()) return "carried, destination unrecorded";
  if (BEHAVIOR_ID_PATTERN.test(to)) return `carried to behavior ${to}`;
  if (to.startsWith("GOAL-")) return `carried to goal ${to}`;
  return `carried to ${to}`;
}

/** The list as a person reads it, one heading per kind present. */
// governs: B-67003c84, B-5ee48c5d
// governs: B-514f5598
export const BEFORE_YOU_ACCEPT_KINDS = [
  ["tests", "Tests"], ["tests_exit_only", "Exit code only"], ["tests_empty", "Empty registry"], ["tests_human_run", "Human-run"],
  ["wording_correction", "Wording corrections applied"], ["decision", "Decisions answered"], ["agent_decision", "Decisions the agent made"], ["deviation", "Deviations stated at close"],
  ["checkpoint", "Checkpoint agreements"], ["minor_finding", "Minor findings"], ["carried_finding", "Carried findings"], ["note", "Notes"], ["out_of_envelope", "Out-of-envelope notes"],
  ["plan_slices", "Plans with slices not emitted"], ["test_waiver", "Test requirement waived"],
];

// governs: B-67003c84
// governs: B-1d2d9ff1
export function beforeYouAcceptText(entries, ref, ownerId, entryReferences = new Map(), planSummary = null) {
  if (!entries.length) return "Nothing was changed or let through without a round.";
  // An identifier with no description of its own is printed as itself. The
  // row's own text is the sentence a person reads; a hundred characters of
  // "Description unavailable … no usable description recorded" in front of it
  // is noise, and it was in front of nearly every row.
  const name = (id) => ref.describes?.(id, ownerId) === false ? literal(id) : ref(id, ownerId);
  const blocks = [];
  for (const [kind, heading] of BEFORE_YOU_ACCEPT_KINDS) {
    const rows = entries.filter((entry) => entry.kind === kind);
    if (rows.length) blocks.push(`${heading} (${rows.length}):\n${rows.map((entry) => {
      const slices = entry.kind === "plan_slices" && entry.source === planSummary?.plan
        ? `; pending slices: ${planSummary.pending.map(row => ref(String(row.slice), planSummary.plan)).join("; ")}` : "";
      return `- ${name(entry.source)}${slices}${entryReferences.get(entry)?.length ? `; related: ${entryReferences.get(entry).map(id => name(id)).join("; ")}` : ""}: ${literalProse(entry.text)}`;
    }).join("\n")}`);
  }
  return blocks.join("\n\n");
}

/**
 * A checkpoint row as a person reads it: how long the agreed stretch runs,
 * when it began and when it is due, and who agreed it. The row used to print
 * raw milliseconds and an internal stretch number, which told a reader
 * nothing they could act on.
 */
// governs: B-67003c84
export function checkpointAgreementLine(type, record) {
  const began = Date.parse(record.agreed_at);
  const length = Number(record.interval_ms);
  // A date out of range would throw, so an unrepresentable instant says so.
  const clock = (ms) => { try { return new Date(ms).toISOString().replace("T", " ").slice(0, 16); } catch { return "out of range"; } };
  const opened = type === "session.started" ? "Stretch started" : type === "session.resumed" ? "Stretch resumed" : type;
  const span = Number.isFinite(length) ? duration(length) : "length unrecorded";
  const window = Number.isFinite(began) && Number.isFinite(length) ? `${clock(began)} to ${clock(began + length)} UTC`
    : Number.isFinite(began) ? `from ${clock(began)} UTC` : "times unrecorded";
  return `${opened}: ${span}, ${window}, agreed by ${record.approved_by || "unrecorded"}`;
}

/** Read local idea refs without fetching; presentation cannot alter queue eligibility or storage. */
// governs: B-1d2d9ff1
// governs: B-f97cdf12
export function controllerReferences(workspace, options = {}) {
  let held;
  let unavailableIdeas = null;
  // Each stored idea is read once per process, not once per goal (readIdeasLocal).
  try { held = readIdeasLocal(workspace); }
  catch (error) {
    // This lookup supplies optional labels only. Canonical command/selection reads remain outside it.
    if (!(error instanceof ControllerError)) throw error;
    held = [];
    unavailableIdeas = `${error.code}: ${error.message}`;
  }
  const ideas = held.map(({ id, read, error }) => (error ? { id, unavailable: error.message } : read.idea));
  const ref = workspaceReferences(workspace, { ...options, ideas, unavailableIdeas });
  ref.unavailableIdeas = unavailableIdeas;
  return ref;
}

/** Before you accept from the events on disk plus the one being committed. */
// governs: B-67003c84
export function snapshotBeforeYouAccept(workspace, goal, graph, pendingEvent, processRoot = DEFAULT_PROCESS_ROOT) {
  const loaded = loadEvents(paths.goalEvents(workspace, goal.id));
  if (loaded.errors.length) fail("unreadable_state", `cannot read events for ${goal.id}`, { goal_id: goal.id, errors: loaded.errors });
  return beforeYouAccept(workspace, goal, graph, loaded.events, { pendingEvent, processRoot });
}

/** Before you accept for a goal as stored now. */
// governs: B-67003c84
export function currentBeforeYouAccept(workspace, goalId, processRoot = DEFAULT_PROCESS_ROOT) {
  const loaded = loadEvents(paths.goalEvents(workspace, goalId));
  if (loaded.errors.length) fail("unreadable_state", `cannot read events for ${goalId}`, { goal_id: goalId, errors: loaded.errors });
  return beforeYouAccept(workspace, readJson(paths.goal(workspace, goalId)), readJson(paths.graph(workspace, goalId)), loaded.events, { processRoot });
}

// governs: B-9af66546
export function agentRetirements(workspace, goalId) {
  return listBehaviors(workspace)
    .map((id) => { try { return readBehavior(workspace, id); } catch { return null; } })
    .filter((record) => (record?.retired?.decision?.goal_id || record?.retired?.proposal_action?.goal_id) === goalId)
    .map((record) => ({ id: record.id, type: "behavior.retired", payload: { behavior_id: record.id, decision: record.retired.decision } }));
}

/**
 * The agent's behavior retirements for a goal, shaped like the decision
 * events beside them. A retirement lives on the behavior record, not the
 * goal's events, and each agent decision names its goal, so both the
 * autonomy report and the certification brief find this goal's there.
 */
// governs: B-9af66546
export function agentRetirementDecisions(context, goalId) {
  return agentRetirements(context.workspace, goalId);
}

// governs: none
export { correctableItem } from "./certification-report.mjs";

/**
 * The correction a wording decision asks about. A decision raised since the
 * correction was stored on it carries it; one raised earlier carries only
 * the correction's text and the round's evidence id, so the correction is
 * the one that round recorded under that exact text. A decision naming no
 * such round, or a round with no readable correction of that text, names
 * nothing to rewrite.
 */
// governs: B-4ad0cdab
export function answeredCorrection(tx, node) {
  const stored = node.attributes?.correction;
  if (stored) return stored;
  const text = node.attributes?.wording_correction;
  const evidenceId = node.attributes?.evidence_id;
  if (typeof text !== "string" || typeof evidenceId !== "string") return null;
  const round = tx.node(evidenceId, { required: false });
  const recorded = Array.isArray(round?.attributes?.wording_corrections) ? round.attributes.wording_corrections : [];
  const match = recorded.find((item) => item && item.text === text && item.readable === true && typeof item.proposed === "string");
  return match ? { subject_id: match.subject_id, proposed: match.proposed, as_it_stands: match.as_it_stands ?? null } : null;
}

// governs: B-79881a88, B-9eb0f797
export function selectedDispatchNode(result) {
  const candidate = result.node_ids?.length === 1 ? result.node_ids[0] : null;
  return typeof candidate === "string" && /^(?:WORK|FIND|DEC|SC|CON)-[0-9]+$/.test(candidate) ? candidate : null;
}

/** A `--technical` reason: at least twenty characters after trimming, or `invalid_value`. */
// governs: B-8b33abc7, B-2839f798
export function technicalReason(given) {
  const reason = String(given).trim();
  if (reason.length < LINK_REASON_MINIMUM) {
    fail("invalid_value", `--technical must give a reason of at least ${LINK_REASON_MINIMUM} characters`, { flag: "--technical", minimum: LINK_REASON_MINIMUM });
  }
  return reason;
}

/**
 * The catalog writes that record a goal naming outcomes: each outcome whose
 * `source.goal_ids` does not yet hold the goal gets it appended (never
 * removed; plan §1.1). Returns the file entries and change lines.
 */
// governs: B-8b33abc7, B-2839f798
export function outcomeSourceWrites(context, goalId, outcomeIds) {
  const entries = [];
  const changes = [];
  for (const outcomeId of outcomeIds) {
    const outcome = loadCatalogRecord(context, "outcome", outcomeId);
    if (outcome.source.goal_ids.includes(goalId)) continue;
    const linked = validCatalogRecord(context, "outcome.schema.json", {
      ...outcome, source: { ...outcome.source, goal_ids: [...outcome.source.goal_ids, goalId] }, updated_at: context.now,
    }, "outcome");
    entries.push({ path: paths.outcome(context.workspace, outcomeId), text: outcomeText(linked) });
    changes.push(`~outcome ${outcomeId} source +${goalId}`);
  }
  return { entries, changes };
}

/* Legacy import. A migrated goal carries the folder it came from, so "already
   migrated" is a fact about state rather than a note someone remembered to make.
   Sealing the migration writes the ledger and closes the door. */
// governs: B-137e6fbf
export const LEGACY_STATUSES = ["active", "paused", "cancelled", "migrated"];
// governs: none
export const GOAL_NODE_STATUS = { active: "active", paused: "active", cancelled: "superseded", migrated: "superseded" };


/**
 * Adding a risk trigger or raising the risk level only ever narrows what may
 * happen without asking a person: both switch on completion predicates and
 * neither switches one off. Requiring an approver to tighten a goal would price
 * the safe correction at the same rate as widening its scope, and the predicate
 * that goes un-declared is the one that goes un-run — so an amendment made
 * entirely of those two flags needs an actor and no approver. Naming a further
 * outcome the goal delivers (`--outcome-id`) is additive in the same way: it
 * widens what the goal answers for and loosens nothing. Every other
 * amendment, including lowering the risk level, still needs one.
 */
// governs: B-392ee308, B-2839f798, B-fa94bf3e
export const TIGHTENING_FLAGS = new Set(["trigger", "risk", "outcome-id", "goal", "actor", "workspace", "process-root", "now", "operation-id", "dry-run", "json"]);

/** The only flags `goal amend --correct` takes: the correction and the global ones. */
// governs: B-5ee48c5d
export const CORRECT_FLAGS = new Set(["correct", "statement", "from-round", "goal", "actor", "workspace", "process-root", "now", "operation-id", "dry-run", "json"]);

// governs: B-4358f541
export const SESSION_JOURNAL = ".gdd/sessions/events.jsonl";

// governs: none
export function checkoutGit(cwd, ...args) {
  return spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: gitProcessEnv() });
}

/** Only an explicit `filter: lfs` attribute means LFS owns the journal; any other value is ordinary Git content. */
// governs: B-4358f541
export function journalTrackedByLfs(workspace) {
  const result = checkoutGit(workspace, "check-attr", "filter", "--", SESSION_JOURNAL);
  if (result.status !== 0) fail("git_state_unreadable", "cannot read the session journal's attributes");
  return result.stdout.trim() === `${SESSION_JOURNAL}: filter: lfs`;
}

// governs: B-4358f541
export function journalIsLfsPointer(path) {
  if (!existsSync(path)) return false;
  return readFileSync(path, "utf8").startsWith("version https://git-lfs.github.com/spec/v1\n");
}

// governs: B-4358f541
export function samePath(a, b) {
  const real = path => { try { return realpathSync.native(path); } catch { return resolve(path); } };
  return real(a) === real(b);
}

/**
 * What a goal's autonomous grant stands in for a person on (S4). Anything not
 * named here keeps requiring --approved-by on every goal.
 */
// governs: B-73d00976
export const AUTONOMOUS_COVERS = [
  "behavior amend", "behavior remove", "behavior report-defect", "behavior capture --defect",
  "work add --kind defect", "finding waive", "goal amend (criteria, constraints, promises)",
];

/**
 * The goal amend fields an agent decision never changes (S4): what the goal
 * is for and how far it reaches. A new goal amend flag of that kind belongs
 * here; criteria, constraints, promises and triggers are the agent's.
 */
// governs: B-9af66546
export const PERSON_AMEND_FLAGS = new Set(["outcome", "title", "risk", "in", "out"]);


/**
 * The one shape of an autonomous grant, whichever route writes it: goal start
 * --autonomous at creation, or goal grant on a goal that already exists.
 */
// governs: B-73d00976, B-7bc7ebf9
export function autonomousGrantRecord({ grantedBy, repositoryGrant, autonomousPlan, at }) {
  return {
    id: "AUT-0001",
    granted_by: grantedBy,
    repository_grant: repositoryGrant,
    plan: autonomousPlan ? autonomousPlan.plan : null,
    plan_approved_by: autonomousPlan ? autonomousPlan.approved_by : null,
    plan_digest: autonomousPlan ? autonomousPlan.digest : null,
    covers: [...AUTONOMOUS_COVERS],
    at,
  };
}

/**
 * Whether a plan approval covers an autonomous run: the approval state when
 * current, otherwise plan_not_approved saying whether it is missing or stale.
 * goal start --autonomous and goal grant ask the same question.
 */
// governs: B-73d00976, B-7bc7ebf9
export function requireCurrentApproval(plan, parsed) {
  const approval = planApprovalState(parsed);
  if (approval.state !== "current") {
    fail("plan_not_approved", approval.state === "stale"
      ? `${plan.name} approval is stale (${approval.reason}); run plan approve again`
      : `${plan.name} has no approval; a person runs plan approve --approved-by before an autonomous run`,
    { plan: plan.name, approval });
  }
  return approval;
}

/* ------------------------------------------------------------ plan envelope & input forms */

/**
 * The delta a plan's `### Operating envelope` subsection states, or null when
 * it has none; an unreadable subsection refuses `envelope_unreadable` naming
 * each line, before any goal is written, as an unreadable `### Work` does.
 */
// governs: B-72cb174a
export function planEnvelopeDelta(plan) {
  const parsed = parseOperatingEnvelope(plan.text);
  if (parsed.state === "unreadable") {
    fail("envelope_unreadable", `${plan.name}'s ### ${ENVELOPE_HEADING} subsection could not be read; no goal was created: `
      + parsed.problems.map((problem) => `line ${problem.line}: ${problem.text} (expected ${problem.expected})`).join("; "), {
      plan: plan.name, problems: parsed.problems,
    });
  }
  return parsed.state === "authored" ? parsed.delta : null;
}

/** The explicit none recorded when an authored subsection states no row and no departure. */
// governs: B-2ad140d5
export const PLAN_INPUT_FORMS_NONE_FALLBACK = "none stated in the plan";

/**
 * What a plan's `### Input forms` subsection states, as `{ rows, none }`:
 * its rows as `goal.json` stores them, or, for an authored subsection with
 * no row, `none` - the first item under **Departs from the obvious**, or
 * `none stated in the plan` when there is none. A row not in the house
 * form, or a second subsection, refuses `input_forms_unreadable` naming each
 * line; a subsection still the stub refuses `input_forms_unauthored`, unless
 * `requireAuthored` is false because `--input-form` flags replace it. Both
 * before any goal is written.
 */
// governs: B-cb38097d, B-29c49d21, B-2ad140d5
export function planInputFormRows(plan, { requireAuthored = true } = {}) {
  const parsed = parseInputForms(plan.text);
  if (parsed.problems.length) {
    fail("input_forms_unreadable", `${plan.name}'s ### ${INPUT_FORMS_HEADING} subsection could not be read; no goal was created: `
      + parsed.problems.map((problem) => `line ${problem.line}: ${problem.text} (expected ${problem.expected})`).join("; "), {
      plan: plan.name, problems: parsed.problems,
    });
  }
  if (parsed.state === "stub" && requireAuthored) {
    fail("input_forms_unauthored", `${plan.name}'s ### ${INPUT_FORMS_HEADING} subsection is still the stub; no goal was created. `
      + "Write one row per input the work reads and does not control, in the house form "
      + `'${renderInputFormRow({ input: "<input>", usage: "<type or usage>", accepts: "<forms>", because: "<reason>", otherwise: "<refusal code or fallback>" })}', `
      + "or replace the placeholder with **Departs from the obvious** and the line '_None: every input follows its type's convention._'", {
      plan: plan.name, subsection: INPUT_FORMS_HEADING,
    });
  }
  if (parsed.rows.length) return { rows: parsed.rows, none: null };
  return { rows: [], none: parsed.departure_items.find(Boolean) || PLAN_INPUT_FORMS_NONE_FALLBACK };
}

/** The two forms `--input-form` recognizes, as a refusal names them. */
// governs: B-cc05b553, B-d5995473
export const INPUT_FORM_FLAG_FORMS = ["<input>|<usage>|<accepts>|<because>|<otherwise>", "none|<why>"];

/**
 * `--input-form`, in exactly two forms, as `{ rows, none }`: repeatable
 * `'<input>|<usage>|<accepts>|<because>|<otherwise>'`, five parts none empty
 * once trimmed; or one `'none|<why>'`, `none` lowercase, saying the work
 * reads no input it does not control, with a reason that trims to twenty
 * characters or more (else `input_forms_unjustified`). A none beside a row,
 * or two nones, contradict each other and refuse `invalid_value`; any other
 * value - `none` alone, `None|...`, six parts - refuses `invalid_value`
 * naming it. Nothing is split any other way.
 */

/** Writes an `{ rows, none }` statement onto a goal: rows, or the none, never both. */
// governs: B-cb38097d, B-beadb5aa
export function applyInputForms(goal, forms) {
  if (forms.rows?.length && forms.none) {
    fail("invalid_value", "input_forms and input_forms_none cannot both be set", {});
  }
  delete goal.input_forms;
  delete goal.input_forms_none;
  if (forms.rows.length) goal.input_forms = forms.rows;
  else if (forms.none) goal.input_forms_none = forms.none;
}
