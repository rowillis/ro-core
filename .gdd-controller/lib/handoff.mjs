// Process designer: Rodney Willis
// A compact, read-only projection of a goal for a fresh coordinating session.

import { IDENTITY, literal, references, responseRecords } from "./presentation.mjs";

// governs: B-398a9ed8
const MAX_ITEMS = 10;

// governs: B-398a9ed8
function short(value, limit = 200) {
  return [...String(value ?? "")].slice(0, limit).join("");
}

// governs: B-398a9ed8
function checks(items, graph) {
  const statuses = new Map(graph.nodes.map((node) => [node.id, node.status]));
  const counts = {};
  const notVerified = [];
  for (const item of items || []) {
    const status = statuses.get(item.id) || "unknown";
    counts[status] = (counts[status] || 0) + 1;
    if (status !== "verified") notVerified.push(item.id);
  }
  return { counts, not_verified: notVerified };
}

// governs: B-398a9ed8, B-11c2cd37
export function handoffReport(goal, graph, events, findings, next, planSlices) {
  const decisions = graph.nodes.filter((node) => node.type === "decision" && node.status === "pending")
    .map((node) => ({ id: node.id, summary: short(node.attributes?.question ?? node.title) }));
  const rounds = events.filter((event) => event.type === "certification.answered");
  const last = rounds.at(-1);
  return {
    ok: true, command: "handoff", goal_id: goal.id, title: goal.title, status: goal.status, outcome: goal.outcome,
    criteria: checks(goal.success, graph), constraints: checks(goal.constraints, graph),
    open_findings: findings.map((finding) => ({ id: finding.id, status: finding.status, summary: short(finding.summary) })),
    pending_decisions: decisions,
    certification: last ? { round: last.payload?.round ?? null, verdict: last.payload?.verdict ?? null, not_met: last.payload?.not_met ?? [] } : null,
    plan_slices_pending: planSlices,
    next: { action: next.action, reason: next.reason, node_ids: next.node_ids, run: next.run, session: next.session,
      ...(next.unreadable_behaviors?.length ? { unreadable_behaviors: next.unreadable_behaviors } : {}) },
    event_count: events.length,
    events: events.slice(-MAX_ITEMS).map((event) => ({ type: event.type, timestamp: event.timestamp, node_id: event.payload?.node_id ?? event.payload?.node ?? event.payload?.subject_id ?? null })),
  };
}

// governs: B-398a9ed8
// governs: B-ae66fe4b
// governs: B-11c2cd37
// governs: B-1d2d9ff1
// governs: B-59b7515c
export function renderHandoff(report, reference = references(responseRecords(report))) {
  let contextual = false;
  let sourceNotes = null;
  let sharedDescriptions = false;
  let sharedItems = false;
  let contextualLabelLimit = 24;
  const render = (summaryLimit) => {
    sourceNotes?.clear();
    const labelLimit = Math.max(contextual ? contextualLabelLimit : 12, summaryLimit);
    const ref = (id, owner = report.goal_id, descriptionContext = null) => typeof id === "string" && id.match(IDENTITY)?.[0] === id ? reference(id, owner, labelLimit, contextual ? report.goal_id : null, sourceNotes, descriptionContext, contextual ? labelLimit : Infinity) : (descriptionContext?.clear(), literal(id));
    const lines = [
      `${literal(short(report.title, contextualLabelLimit < 24 ? contextualLabelLimit : 120))} (${report.goal_id}) (${report.status})`,
      `Outcome: ${literal(short(report.outcome, 240))}`,
      `Next: ${report.next.action}; ${literal(short(report.next.reason, 200))}`,
      ...(report.next.run ? [`Run: ${report.next.run}`] : []),
      `Session: ${report.next.session.end ? `end — ${literal(short(report.next.session.reason, 200))}` : "continue"}`,
    ];
    if (report.checkpoint) {
      const clock = report.checkpoint;
      lines.push(`Checkpoint: ${clock.session_id ? ref(clock.session_id, null) : "unknown"}, interval ${clock.interval_ms ?? "unknown"}ms (${clock.interval_source || "unknown"}), elapsed ${clock.elapsed_working_ms ?? "unknown"}ms, remaining ${clock.remaining_ms ?? "unknown"}ms; ${clock.wait_reason || "running"}`);
      lines.push(`Decision digest: ./gdd status --goal ${report.goal_id}; full record ${report.decision_digest.full_record}`);
    }
    if (report.acceptance_available) lines.push("Voluntary named acceptance is available.");
    if (sharedDescriptions) lines.push("Adjacent IDs share the preceding identical description, owner and source within each section or plan row.");
    for (const [label, check] of [["Criteria", report.criteria], ["Constraints", report.constraints]]) {
      const descriptionContext = sharedItems ? new Map() : null;
      lines.push(`${label}: ${Object.entries(check.counts).map(([status, count]) => `${status} ${count}`).join(", ") || "none"}; not verified: ${check.not_verified.slice(0, MAX_ITEMS).map(id => ref(id, report.goal_id, descriptionContext)).join(", ") || "none"}`);
      if (check.not_verified.length > MAX_ITEMS) lines.push(`  ${check.not_verified.length - MAX_ITEMS} more; ./gdd status --goal ${report.goal_id} --full`);
    }
    if (report.tests && report.tests.state !== "missing") lines.push(`Tests: ${report.tests.state === "available" ? `${report.tests.entries} required, ${report.tests.pass} passed, ${report.tests.exit_only} by exit code only, ${report.tests.pending} pending, ${report.tests.fail} failed; registry revision ${report.tests.revision}, digest ${report.tests.digest}` : `registry unreadable: ${literal(short(report.tests.reason, 200))}`}`);
    const certificationContext = sharedItems ? new Map() : null;
    lines.push(`Certification: ${report.certification ? `round ${report.certification.round}, ${report.certification.verdict}, not met: ${report.certification.not_met.slice(0, MAX_ITEMS).map(id => ref(id, report.goal_id, certificationContext)).join(", ") || "none"}` : "none"}`);
    if (report.certification?.not_met.length > MAX_ITEMS) lines.push(`  ${report.certification.not_met.length - MAX_ITEMS} more; ./gdd status --goal ${report.goal_id}`);
    const list = (label, items, format) => {
      lines.push(`${label}: ${items.length}`);
      const descriptionContext = sharedItems ? new Map() : null;
      for (const item of items.slice(0, MAX_ITEMS)) lines.push(`  ${format(item, descriptionContext)}`);
      // The rows past the first ten are behind --full; the default status answers counts.
      if (items.length > MAX_ITEMS) lines.push(`  ${items.length - MAX_ITEMS} more; ./gdd status --goal ${report.goal_id} --full`);
    };
    list("Next node IDs", report.next.node_ids || [], (item, context) => ref(item, report.goal_id, context));
    list("Open findings", report.open_findings, (item, context) => `${ref(item.id, report.goal_id, context)} ${item.status}: ${literal(short(item.summary, summaryLimit))}`);
    list("Pending decisions", report.pending_decisions, (item) => `${ref(item.id)}: ${literal(short(item.summary, summaryLimit))}`);
    list("Pending plan slices", report.plan_slices_pending, (item) => {
      const pending = item.pending || [];
      const labelContext = new Map();
      const shown = pending.slice(0, MAX_ITEMS).map((entry) => reference(String(entry.slice), item.plan, labelLimit, contextual ? item.plan : null, sourceNotes, sharedDescriptions ? labelContext : null, contextual ? labelLimit : Infinity)).join(", ") || "none";
      const overflow = pending.length > MAX_ITEMS
        ? `\n    ${pending.length - MAX_ITEMS} more; ./gdd status --goal ${report.goal_id}` : "";
      return `${reference(item.plan, null, labelLimit, null, sourceNotes, null, contextual ? labelLimit : Infinity)}: ${shown}${overflow}`;
    });
    lines.push(`Latest events: ${report.event_count}`);
    const eventContext = sharedItems ? new Map() : null;
    for (const item of report.events) lines.push(`  ${item.timestamp} ${item.type}${item.node_id ? ` ${ref(item.node_id, report.goal_id, eventContext)}` : (eventContext?.clear(), "")}`);
    if (report.event_count > MAX_ITEMS) lines.push(`  ${report.event_count - MAX_ITEMS} more; ./gdd status --goal ${report.goal_id}`);
    if (sourceNotes?.size) lines.push("Description sources:", ...[...sourceNotes].map(([source, number]) => `  source ${number}${source}`));
    return `${lines.join("\n")}\n`;
  };
  let low = 0;
  let high = 200;
  let result = render(0);
  // The heading identifies this goal, and each slice row identifies its plan.
  // Reuse that context when repeated owner labels exhaust the byte budget.
  if (Buffer.byteLength(result) >= 6000) {
    contextual = true;
    result = render(0);
  }
  if (Buffer.byteLength(result) >= 6000) {
    sourceNotes = new Map();
    result = render(0);
  }
  // Share only identical adjacent slice descriptions in their immediate plan row.
  if (Buffer.byteLength(result) >= 6000) {
    sharedDescriptions = true;
    result = render(0);
  }
  if (Buffer.byteLength(result) >= 6000) {
    sharedItems = true;
    result = render(0);
  }
  // Distinct descriptions cannot share context. Spend only the bytes actually
  // available, retaining source-derived beginnings/endings through the resolver.
  while (Buffer.byteLength(result) >= 6000 && contextualLabelLimit > 1) {
    contextualLabelLimit--;
    result = render(0);
  }
  if (Buffer.byteLength(result) >= 6000) throw new Error("handoff fixed content exceeds 6000 bytes");
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = render(middle);
    if (Buffer.byteLength(candidate) < 6000) {
      result = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return result;
}
