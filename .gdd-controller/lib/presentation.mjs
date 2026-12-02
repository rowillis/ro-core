// Process designer: Rodney Willis
// Read-only presentation. Exact identities, commands and canonical records are never rewritten.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parsePlan, readSliceContracts } from "./plans.mjs";
// governs: none
import { idPattern } from "./core.mjs";
import { ENVELOPE_ID } from "./envelope.mjs";
// governs: none
import { subjectHasCurrentPass, UNDISPOSED_REASONS, VALIDATORS } from "./audit.mjs";
// governs: none
import { isCloseAttemptFileName } from "./close-attempts.mjs";
// governs: none
import { compareInstants } from "./timestamp.mjs";
// governs: none
import { WORK_SETTLED } from "./transitions.mjs";

/**
 * A goal's work items as counts, derived from the graph and stored nowhere.
 * `after_start` counts items created after `startedAt` that plan conversion
 * did not mint (`provenance: "plan"` with a `plan_row`), and is null when
 * `startedAt` is unreadable. A `criterion_claim` is recognized only as an
 * object whose `scope` is `in` or `out`; an item carrying anything else is
 * counted `unclaimed` with the items that carry none, never as claimed.
 */
// governs: B-a53e80a8
export function workCounts(nodes, startedAt) {
  const items = nodes.filter((node) => node.type === "work_item");
  const scopeOf = (node) => {
    const claim = node.attributes?.criterion_claim;
    const recognized = claim && typeof claim === "object" && !Array.isArray(claim) && ["in", "out"].includes(claim.scope);
    return recognized ? claim.scope : null;
  };
  const forecast = (node) => node.attributes?.provenance === "plan" && node.attributes?.plan_row != null;
  const startKnown = compareInstants(startedAt, startedAt) !== null;
  return {
    total: items.length,
    open: items.filter((node) => !WORK_SETTLED.includes(node.status)).length,
    after_start: startKnown ? items.filter((node) => !forecast(node) && compareInstants(node.created_at, startedAt) > 0).length : null,
    out_of_scope: items.filter((node) => scopeOf(node) === "out").length,
    unclaimed: items.filter((node) => scopeOf(node) === null).length,
  };
}

/**
 * A goal's live criteria as counts: those neither superseded nor rejected,
 * and of them the ones with no current passing evidence -- the same test
 * `finding add` computes blocking from, so node status alone never counts a
 * criterion verified.
 */
// governs: B-e437602f
export function criterionCounts(nodes, edges) {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const live = nodes.filter((node) => node.type === "success_criterion" && !["superseded", "rejected"].includes(node.status));
  return { total: live.length, unverified: live.filter((node) => !subjectHasCurrentPass(node, nodes, nodeMap, edges)).length };
}

/**
 * How often a goal's recorders disagreed with the blocking the controller
 * computed: every finding whose `blocking_claim` is an object carrying
 * `overridden` or `escalated`. A claim in any other form is counted in
 * neither.
 */
// governs: B-e437602f
export function blockingClaimCounts(nodes) {
  const agreement = (node) => {
    const claim = node.attributes?.blocking_claim;
    return claim && typeof claim === "object" && !Array.isArray(claim) ? claim.agreement : null;
  };
  const findings = nodes.filter((node) => node.type === "finding");
  return {
    overridden: findings.filter((node) => agreement(node) === "overridden").length,
    escalated: findings.filter((node) => agreement(node) === "escalated").length,
  };
}

/** Escape recorded text, including markup that could create a link, heading or code fence. */
// governs: B-1d2d9ff1
export function literal(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_[\]{}|#~]/g, "\\$&").replace(/\r\n?/g, "\n");
}

/** Recorded inline code stays copyable; the surrounding recorded prose is literal text. */
// governs: B-1d2d9ff1
export function literalProse(value) {
  return String(value ?? "").split(/(`[^`\n]+`)/g).map(part => /^`[^`\n]+`$/.test(part) ? part : literal(part)).join("");
}

/** The item's own descriptive fields, in the order appropriate to its stored type. */
// governs: B-1d2d9ff1
export function description(item, full = false) {
  const a = item?.attributes || item || {};
  const fields = item?.type === "evidence" ? [item?.title, a.summary]
    : item?.type === "finding" ? [item?.title, a.summary]
      : item?.type === "decision" ? [a.question, item?.title]
        : [a.statement, a.question, item?.title, item?.name, a.summary, a.first_line, item?.focus, item?.action];
  const value = fields.find(value => typeof value === "string" && value.trim());
  return value ? full ? value : value.trim().split(/\r?\n/)[0] : null;
}

/** Build an owner-keyed catalog; a duplicated local ID never resolves through a different owner. */
// governs: B-1d2d9ff1, B-a9fee9b0
export function references(records = [], unavailableIdeas = null, missingSource = null) {
  const rows = new Map();
  for (const { item, owner = null, source = "unknown source" } of records) {
    if (typeof item?.id !== "string") continue;
    rows.set(JSON.stringify([owner?.id || null, item.id]), { item, owner, source });
  }
  // The row an identifier resolves to, and the slice owner that row was found
  // through. Both the rendered reference and `ref.describes` read this, so a
  // caller asking whether an identifier carries a sentence of its own is
  // answered from the same records that would render it.
  const lookup = (id, ownerId = null) => {
    const sliceOwner = typeof ownerId === "string" && PLAN_FILE_ID.test(ownerId) && /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id))
      ? rows.get(JSON.stringify([null, ownerId])) : null;
    const row = rows.get(JSON.stringify([ownerId, id])) || rows.get(JSON.stringify([null, id]))
      || (sliceOwner ? { item: { id, unavailable: sliceOwner.item.unavailable || "slice description not recorded" }, owner: sliceOwner.item, source: ownerId } : null)
      || (/^IDEA-/.test(id) && unavailableIdeas ? { item: { id, unavailable: unavailableIdeas }, source: "local idea storage (.gdd/storage.json or shared Git config/refs)" } : null);
    return { row, sliceOwner };
  };
  const ref = (id, ownerId = null, labelLimit = Infinity, contextOwnerId = null, sourceNotes = null, labelContext = null, labelBytes = Infinity) => {
    if (typeof id !== "string" || !id) return "Description unavailable — identifier and source unknown";
    const { row, sliceOwner } = lookup(id, ownerId);
    const label = description(row?.item);
    const clip = value => {
      const characters = [...value].slice(0, labelLimit);
      while (characters.length > 1 && Buffer.byteLength(literal(characters.join(""))) > labelBytes) characters.pop();
      if (Number.isFinite(labelBytes) && characters.length < [...value].length) {
        const suffix = [...value].slice(-Math.max(1, Math.floor(characters.length / 3)));
        // Keep the first source word when it fits. Escaped decoration at the
        // end must not consume that word's bytes; exact IDs still distinguish
        // descriptions whose condensed forms happen to collide.
        const wordLength = [...value.match(/^\S+/)[0]].length;
        const word = [...value].slice(0, wordLength).join("");
        const minimum = Buffer.byteLength(literal(word + "…")) <= labelBytes ? wordLength : 1;
        const prefix = characters.slice(0, Math.max(minimum, characters.length - suffix.length - 1));
        while (Buffer.byteLength(literal(prefix.join("") + "…" + suffix.join(""))) > labelBytes && (prefix.length > 1 || suffix.length)) {
          if (prefix.length > minimum) prefix.pop();
          else if (suffix.length) suffix.shift();
          else prefix.pop();
        }
        return prefix.join("") + "…" + suffix.join("");
      }
      return characters.join("");
    };
    const text = `${label ? literal(clip(label)) : "Description unavailable"} (${literal(id)})`;
    const eventSource = /^EVT-[A-Za-z0-9]+$/.test(id) && ownerId ? `.gdd/goals/${ownerId}/events.jsonl` : null;
    let missing = label ? "" : ` — ${literal(row?.source || missingSource?.(id, ownerId) || eventSource || (/^SESSION-[a-f0-9]{24}$/.test(id) ? `.gdd/sessions/${id}/session.json` : "source unknown"))}: ${row?.item?.unavailable ? literal(row.item.unavailable) : row ? "no usable description recorded" : eventSource ? "description not supplied" : "record unavailable"}`;
    if (missing && sourceNotes instanceof Map) {
      if (sliceOwner && row?.source === contextOwnerId) {
        // The enclosing plan row already supplies this exact source pointer.
        missing = ` — ${literal(row.item.unavailable || "no usable description recorded")}`;
      } else {
        if (!sourceNotes.has(missing)) sourceNotes.set(missing, sourceNotes.size + 1);
        missing = ` — source ${sourceNotes.get(missing)}`;
      }
    }
    const recordedOwner = row ? row.owner : (ownerId && LOCAL_IDENTITY.test(id) ? rows.get(JSON.stringify([null, ownerId]))?.item : null);
    const owner = description(recordedOwner) ? recordedOwner : rows.get(JSON.stringify([null, recordedOwner?.id]))?.item || recordedOwner;
    const ownership = owner && owner.id !== contextOwnerId ? ` in ${description(owner) ? literal(clip(description(owner))) : "Description unavailable"} (${literal(owner.id)})` : "";
    if (labelContext instanceof Map) {
      // Compare resolved source fields, never rendered or clipped prose.
      const identity = JSON.stringify([label, owner?.id || null, row?.source || null, row?.item?.unavailable || null, missing]);
      const repeated = labelContext.get("previous") === identity;
      labelContext.set("previous", identity);
      if (repeated) return `(${literal(id)})`;
    }
    return `${text}${ownership}${missing}`;
  };
  // Whether this identifier carries a sentence of its own. A caller that
  // names an undescribed identifier by itself asks here first, rather than
  // printing a reference whose only content is that it has no description.
  ref.describes = (id, ownerId = null) => typeof id === "string" && Boolean(id) && Boolean(description(lookup(id, ownerId).row?.item));
  return ref;
}

/** Unsupported containers contribute no descriptions; canonical readers enforce their own contracts. */
// governs: B-1d2d9ff1
function descriptiveRows(value) {
  return Array.isArray(value) ? value.filter(item => item && typeof item === "object" && !Array.isArray(item)) : [];
}

/** Flatten only recognized canonical containers; unknown attributes are never inferred as identities. */
// governs: B-1d2d9ff1
export function referenceRecords(goal = null, graph = null, idea = null, extras = []) {
  const result = [...extras];
  if (goal) {
    result.push({ item: goal, source: goal.unavailable ? `.gdd/goals/${goal.id}/goal.json` : "goal.json" });
    for (const item of [...descriptiveRows(goal.success), ...descriptiveRows(goal.constraints)]) result.push({ item, owner: goal, source: "goal.json" });
    for (const item of descriptiveRows(graph?.nodes)) if (item.id !== goal.id && !/^PAU-/.test(item.id)) result.push({ item, owner: goal, source: /^DEC-/.test(item.id) ? `.gdd/goals/${goal.id}/graph.json` : "graph.json" });
    for (const grant of descriptiveRows(goal.authority?.preauthorized_actions)) result.push({ item: { id: grant.id, action: grant.action }, owner: goal, source: `.gdd/goals/${goal.id}/goal.json authority.preauthorized_actions` });
    if (goal.authority?.autonomous) result.push({ item: goal.authority.autonomous, owner: goal, source: "goal.json authority" });
    for (const item of [...descriptiveRows(goal.envelope?.narrow), ...descriptiveRows(goal.envelope?.widen)]) result.push({ item, owner: goal, source: "goal.json envelope" });
  }
  if (idea) {
    result.push({ item: idea, source: idea.unavailable ? `.gdd/ideas/${idea.id}/idea.json` : "idea.json" });
    for (const key of ["signals", "assumptions", "open_questions", "solution_options", "evaluations", "specifications"]) {
      for (const item of descriptiveRows(idea[key])) {
        result.push({ item, owner: idea, source: `idea.json ${key}` });
        for (const work of descriptiveRows(item.major_work)) result.push({ item: work, owner: idea, source: "idea.json specifications.major_work" });
      }
    }
  }
  return result;
}

/** Closed structural fields; arbitrary attributes and extensions remain recorded data. */
// governs: B-1d2d9ff1
const REFERENCE_FIELDS = new Set(["id", "authorization", "repository_grant", "grant_id", "merge_grant", "session_id", "session_ids", "goal_id", "idea_id", "release_id", "area_id", "outcome_id", "behavior_id", "subject_id", "node_id", "work_id", "decision_id", "finding_id", "evidence_id", "constraint_id", "success_id", "question_id", "option_id", "evaluation_id", "assumption_id", "entry_id", "event_id", "proposal_id", "target_id", "repair_work_id", "repair_evidence_id", "defect_behavior_id", "contest_decision_id", "subject", "source", "target", "node", "assessment", "proposal", "goal", "idea", "behavior", "established_by", "amended_by", "carried_to", "cancelled_goal", "selected_option_id", "unresolved_question_ids", "evidence_refs", "resolves", "protects", "supporting", "unlinked", "unlinked_behaviors", "unresolved_defects", "relinked", "claimed_by_plans", "unreadable_plans", "claimed_by_goals", "in_flight", "outcomes_awaiting_review", "awaiting_review", "missing_outcomes", "not_in_this_checkout", "after", "merged_into", "via_outcome", "supersedes", "superseded_by", "with", "resolved_by_goal", "preserves", "retires", "depends_on", "supports", "not_verified", "not_met", "affected_node_ids", "node_ids", "goal_ids", "idea_ids", "release_ids", "outcome_ids", "behavior_ids", "decision_ids", "finding_ids", "evidence_ids", "work_ids", "constraint_ids", "plan_ids", "promoted_goal_ids", "former_ids", "minor_finding_ids", "envelope_ids"]);

/** Only report containers can supply descriptive rows or structural identity fields. */
// governs: B-1d2d9ff1
const RECORD_CONTAINERS = new Set(["goal", "graph", "idea", "release", "area", "outcome", "behavior", "goals", "ideas", "releases", "areas", "outcomes", "behaviors", "supporting", "plumbing", "plans", "order", "unreadable_goals", "unreadable_areas", "conflict", "conflicts", "resolved_conflicts", "nodes", "success", "constraints", "work", "findings", "pending_decisions", "criteria", "signals", "assumptions", "open_questions", "solution_options", "evaluations", "specifications", "major_work", "groups", "children", "rows", "items", "governing_behaviors", "established", "amended", "preserved", "retired", "goal_behaviors", "outcome_records", "authority", "autonomous", "preauthorized_actions", "envelope", "entries", "effective", "narrow", "widen", "planned_diff", "result", "planned", "added", "plumbing_share", "proposed_retirements", "runs", "by_node", "by_rung", "work_item_span", "human_wait", "decisions", "reviewer_rounds", "related", "plan_slices_pending", "plan_slices_unreadable", "pending", "next", "active_action", "decision_digest", "unresolved_obligations", "ignored_findings", "criterion_changes", "checkpoint", "unreadable_behaviors", "unreadable_outcomes", "out_of_envelope", "grant", "revoked", "scoped_merge_grants", "scoped_merge_history", "merge_authority", "required_repairs", "required_repair", "session", "sessions", "checks", "failing", "details"]);

/** Audited listing/report arrays; unknown extensions and non-record forms remain literal. */
// governs: B-1d2d9ff1
const DISPLAY_RECORD_LISTS = new Set(["defects", "stale_behaviors", "peels", "tasks", "anchored", "reaching", "preserving_goals", "regression_findings", "carried_findings", "behavior_evidence", "by_outcome", "unsupported_outcomes", "single_support_outcomes", "proposed_outcomes", "proposed_areas", "emitted", "slices", "work_rows", "not_inherited", "dropped", "dropped_callouts", "constraints_not_inherited", "unkept_forecast", "deferred_behavior_work", "dropped_promises", "also_governing", "exclusions", "unclassified", "unanchored", "candidates", "dangling"]);

/** Singular provenance/report records with structural fields, distinct from literal history/source. */
// governs: B-1d2d9ff1
const DISPLAY_RECORD_OBJECTS = new Set(["origin", "defect", "outcomes_audit", "selected", "slices", "counterpart"]);

/** Producer result containers audited independently of the adapter's existing vocabulary. */
// governs: B-1d2d9ff1
const PRODUCER_CONTAINERS = new Set(["outcome_delta", "reconciled", "closed_carried", "counterparts", "created"]);

/** Canonical plan pointers are workspace-relative files, separate from paths and authored prose. */
// governs: B-1d2d9ff1
export const PLAN_FILE_ID = /^\.gdd\/plans\/[a-z0-9][a-z0-9-]*\.md$/;

/**
 * A `goal close` refusal's details without the close-attempt companion it may
 * carry: a written record's path, or "unwritten" with its reason. Any other
 * form of that companion is unsupported and yields null.
 */
// governs: B-1d2d9ff1
function withoutAttemptRecord(details) {
  const { attempt_record: path, attempt_record_reason: reason, ...rest } = details;
  const hasPath = Object.hasOwn(details, "attempt_record"), hasReason = Object.hasOwn(details, "attempt_record_reason");
  if (!hasPath) return hasReason ? null : details;
  if (path === "unwritten") return hasReason && typeof reason === "string" ? rest : null;
  return !hasReason && typeof path === "string" && path.startsWith(".gdd/close-attempts/")
    && isCloseAttemptFileName(path.slice(".gdd/close-attempts/".length)) ? rest : null;
}

/** Explicit refusal producer forms in gdd.mjs; diagnostics are never description sources. */
// governs: B-1d2d9ff1
function supportedPlanRefusal(code, details) {
  if (!details || typeof details !== "object" || Array.isArray(details)) return false;
  details = withoutAttemptRecord(details);
  if (!details) return false;
  const string = value => typeof value === "string";
  const strings = value => Array.isArray(value) && value.every(string);
  const number = value => Number.isSafeInteger(value) && value > 0;
  const numbers = value => Array.isArray(value) && value.every(number);
  const rows = value => Array.isArray(value) && value.every(row => row && typeof row === "object" && !Array.isArray(row));
  const goal = value => string(value) && idPattern("GOAL").test(value);
  const idea = value => string(value) && idPattern("IDEA").test(value);
  const behavior = value => string(value) && /^B-[a-f0-9]{8}$/.test(value);
  const goals = value => Array.isArray(value) && value.every(goal);
  const behaviors = value => Array.isArray(value) && value.every(behavior);
  if (code === "idea_peeled") return Object.keys(details).length === 3 && idea(details.idea_id)
    && Array.isArray(details.plan_ids) && details.plan_ids.every(id => string(id) && PLAN_FILE_ID.test(id))
    && Array.isArray(details.goal_ids) && details.goal_ids.every(goal);
  if (typeof details.plan !== "string" || !PLAN_FILE_ID.test(details.plan)) return false;
  if (code === "plan_divergence_unstated") {
    const reasons = ["unreadable", "unforecast_established", "unforecast_amended", "unforecast_retired", "forecast_unmet", "outcome_unreadable", "outcome_forecast_unmet"];
    return goal(details.goal_id) && reasons.some(key => Object.hasOwn(details, key))
      && Object.entries(details).every(([key, value]) => ["plan", "goal_id"].includes(key)
        || [...reasons, "noted_not_forecast"].includes(key) && Array.isArray(value) && value.length > 0
          && (["unreadable", "outcome_unreadable"].includes(key) ? strings(value)
            : key === "outcome_forecast_unmet" ? value.every(id => string(id) && /^O-[a-f0-9]{4,8}$/.test(id)) : behaviors(value)));
  }
  const forms = {
    unknown_plan: [{ plans_root: string }], plan_outside_root: [{ plans_root: string }],
    plan_unreadable: [{ code: string }], duplicate_plan: [{}],
    plan_not_drafted: [{ section: string }], workflows_not_drafted: [{}],
    plan_converted: [{}, { goal_id: goal }], plan_closed: [{ goals }],
    plan_emitting: [{ goals }], plan_dropped: [{}], plan_has_no_goals: [{}],
    plan_status_unknown: [{ status: value => value === null || string(value), expected: strings }],
    plan_terminal: [{ status: string }], plan_not_alive: [{ disposition: string }],
    both_roots_given: [{ behavior_id: behavior }, { idea_id: idea, behavior_ids: behaviors }],
    plan_not_on_idea: [{ idea_id: idea }], no_such_defect: [{ behavior_id: behavior }],
    duplicate_prototype: [{ prototype: string }],
    grant_mismatch: [{}, { mismatches: strings }, { dropped: value => Array.isArray(value) && value.every(row => row && typeof row === "object" && !Array.isArray(row)
      && behavior(row.behavior_id) && (["preserves", "retires"].includes(row.callout)
        ? Object.keys(row).length === 2
        : row.callout === "resolves" && ["resolved", "retired"].includes(row.reason) && Object.keys(row).length === 3)
      && Object.keys(row).every(key => ["behavior_id", "callout", "reason"].includes(key))) }],
    plan_callout_duplicate: [{ problems: rows }], slice_ledger_unreadable: [{ problems: rows }],
    slice_unknown: [{ slice: number }, { slice: number, emitting: numbers }],
    slice_emitted: [{ slice: number, goal_id: goal }],
    slice_dropped: [{ slice: number, reason: string }], slice_not_dropped: [{ slice: number, state: string }],
    slice_contract_unreadable: [{ problems: rows }], slice_contract_missing: [{ slices: rows }],
    nothing_to_emit: [{ slices: rows }], invalid_value: [{ slice: value => value === Number.MAX_SAFE_INTEGER + 1 }, { slices: numbers }],
    no_such_constraint: [{ slice: number, line: number, fragment: string }, { idea_id: idea, slice: number, line: number, fragment: string }],
    ambiguous_constraint: [{ idea_id: idea, slice: number, line: number, fragment: string, matched: strings }],
    outcome_delta_unreadable: [{ problems: strings }], outcome_delta_unproposed: [{ unproposed: strings }],
    outcome_or_technical_required: [{ flags: strings }],
    plan_not_approved: [{ approval: value => value && typeof value === "object" && !Array.isArray(value) }],
    envelope_unreadable: [{ problems: rows }], input_forms_unreadable: [{ problems: rows }],
    input_forms_unauthored: [{ subsection: string }],
  };
  return (Object.hasOwn(forms, code) ? forms[code] : []).some(form => Object.keys(details).length === Object.keys(form).length + 1
    && Object.entries(form).every(([key, accepts]) => Object.hasOwn(details, key) && accepts(details[key])));
}

/** Replacement links and conflict records have closed canonical shapes, never prose containers. */
// governs: B-1d2d9ff1
function supportedDisplayField(key, value) {
  const goalId = item => typeof item === "string" && idPattern("GOAL").test(item);
  const behaviorId = item => typeof item === "string" && /^B-[a-f0-9]{8}$/.test(item);
  const record = item => item && typeof item === "object" && !Array.isArray(item);
  // Command-specific envelopes prevent unrelated active/revoked and report attrs
  // from acquiring structural meaning. Bodies are deliberately not label sources.
  if (key === "authorizations") {
    const grantKeys = ["id", "action", "environment", "limits", "recovery", "observability", "granted_by", "granted_at", "revoked_at", "revoked_by", "revocation_reason"];
    return record(value) && value.command === key && typeof value.ok === "boolean" && goalId(value.goal_id)
      && Object.keys(value).every(name => ["ok", "command", "code", "goal_id", "action", "active", "revoked", "malformed"].includes(name))
      && (value.code === undefined || value.code === "not_preauthorized") && (value.action === undefined || typeof value.action === "string")
      && Array.isArray(value.active) && value.active.every(item => record(item) && /^PAU-[0-9]{4,}$/.test(item.id)
        && Object.keys(item).every(name => grantKeys.includes(name))
        && ["environment", "recovery", "observability", "granted_by", "granted_at"].every(name => typeof item[name] === "string")
        && Array.isArray(item.limits) && item.limits.every(limit => typeof limit === "string")
        && ["revoked_at", "revoked_by", "revocation_reason"].every(name => !Object.hasOwn(item, name) || item[name] === null || typeof item[name] === "string"))
      && Array.isArray(value.revoked) && value.revoked.every(id => typeof id === "string" && /^PAU-[0-9]{4,}$/.test(id))
      && Array.isArray(value.malformed) && value.malformed.every(index => Number.isSafeInteger(index) && index >= 0);
  }
  if (key === "decide reassess") return record(value) && value.command === key && value.ok === true
    && Object.keys(value).length === 6 && Object.keys(value).every(name => ["ok", "command", "resolved", "retained", "assessment_needed", "unreadable"].includes(name))
    && ["resolved", "retained", "assessment_needed", "unreadable"].every(name => Array.isArray(value[name]) && value[name].every(item => {
      if (!record(item) || !goalId(item.goal_id)) return false;
      const decision = typeof item.decision_id === "string" && /^DEC-[0-9]{4,}$/.test(item.decision_id);
      const proposal = typeof item.proposal_id === "string" && /^PROP-[0-9]{4,}$/.test(item.proposal_id);
      const keys = allowed => Object.keys(item).every(key => allowed.includes(key));
      if (name === "unreadable") return keys(["goal_id", "decision_id", "reason"]) && typeof item.reason === "string" && (item.decision_id === undefined || decision);
      if (!decision) return false;
      if (name === "resolved") return keys(["goal_id", "decision_id", "proposal_id", "applied"]) && proposal && typeof item.applied === "boolean";
      if (name === "retained") return keys(["goal_id", "decision_id", "proposal_id", "effects"]) && proposal && Array.isArray(item.effects)
        && item.effects.length > 0 && item.effects.every(effect => ["outcome_scope", "destructive_irreversible", "trust_regulated_data", "breaking"].includes(effect));
      return keys(["goal_id", "decision_id", "proposal_id", "action", "reason"])
        && (item.proposal_id === undefined || proposal) && (item.reason === undefined || typeof item.reason === "string")
        && (item.action === "decide propose" && item.proposal_id === undefined && item.reason === undefined || item.action === "proposal assess");
    }));
  if (key === "created") return record(value) && value.ok === true && typeof value.applied === "boolean"
    && goalId(value.goal_id) && typeof value.operation_id === "string"
    && Array.isArray(value.changes) && value.changes.every(item => typeof item === "string")
    && Object.keys(value).every(name => ["ok", "command", "goal_id", "operation_id", "applied", "dry_run", "changes", "branch", "goal", "graph", "dropped_callouts", "unreadable_behaviors", "work", "event"].includes(name))
    && (value.dry_run === undefined || value.dry_run === true)
    && (value.command === "goal start" ? record(value.goal) && value.goal.id === value.goal_id
      : value.command === "idea.goal-created" && supportedDisplayField("created", value.goal) && value.goal.goal_id === value.goal_id);
  if (key === "outcome_delta") return record(value)
    && Object.keys(value).length === 6 && Object.keys(value).every(name => ["state", "deliver", "change", "propose", "unproposed", "problems"].includes(name))
    && ["stub", "authored", "unreadable"].includes(value.state)
    && ["deliver", "change", "propose"].every(name => Array.isArray(value[name]) && value[name].every(id => typeof id === "string" && /^O-[a-f0-9]{4,8}$/.test(id)))
    && Number.isSafeInteger(value.unproposed) && value.unproposed >= 0
    && Array.isArray(value.problems) && value.problems.every(problem => typeof problem === "string");
  if (key === "reconciled" || key === "closed_carried") {
    const local = key === "reconciled" ? "constraint_id" : "finding_id";
    const pattern = key === "reconciled" ? /^CON-[0-9]{4,}$/ : /^FIND-[0-9]{4,}$/;
    return Array.isArray(value) && value.every(item => record(item) && Object.keys(item).length === 2
      && goalId(item.goal_id) && typeof item[local] === "string" && pattern.test(item[local]));
  }
  if (key === "counterpart") return record(value) && behaviorId(value.id) && typeof value.statement === "string"
    && ["active", "retired"].includes(value.status) && Array.isArray(value.applies_to)
    && Object.keys(value).every(name => ["schema_version", "id", "statement", "status", "applies_to", "source", "created_at", "updated_at", "supports", "plumbing", "reclassified", "superseded_by", "amended_by", "last_amended", "verified", "defect", "acknowledged", "retired", "conflicts", "resolved_conflicts", "creation"].includes(name));
  if (key === "counterparts") return Array.isArray(value) && value.every(item => supportedDisplayField("counterpart", item));
  if (key === "slices" && record(value)) return ["pending", "emitted", "dropped", "problems"].every(name => Array.isArray(value[name]) && value[name].every(record))
    && Object.keys(value).every(name => ["pending", "emitted", "dropped", "problems", "reminder", "commands"].includes(name))
    && [...value.pending, ...value.emitted, ...value.dropped].every(item => Number.isInteger(item.slice) && item.slice > 0)
    && value.emitted.every(item => goalId(item.goal_id));
  if (key === "plan_slices_unreadable") return Array.isArray(value) && value.every(item => record(item) && typeof item.plan === "string" && PLAN_FILE_ID.test(item.plan) && Array.isArray(item.problems));
  if (key === "details") {
    const rest = record(value) && withoutAttemptRecord(value);
    return Boolean(rest) && Array.isArray(rest.failing) && Object.keys(rest).length === 1;
  }
  if (["checks", "failing"].includes(key)) return Array.isArray(value) && value.every(item => record(item) && typeof item.id === "string" && Array.isArray(item.errors));
  if (DISPLAY_RECORD_LISTS.has(key)) return Array.isArray(value) && value.every(record);
  if (DISPLAY_RECORD_OBJECTS.has(key)) return record(value);
  const conflict = item => record(item)
    && (Object.hasOwn(item, "with") ? behaviorId(item.with)
      : Array.isArray(item.behaviors) && item.behaviors.length === 2 && item.behaviors.every(behaviorId))
    && (!Object.hasOwn(item, "goal_id") || goalId(item.goal_id))
    && (!Object.hasOwn(item, "resolved_by_goal") || goalId(item.resolved_by_goal));
  switch (key) {
    case "authorization": return typeof value === "string" && /^PAU-[0-9]{4,}$/.test(value);
    case "grant": return record(value) && typeof value.id === "string" && (REPOSITORY_GRANT_ID.test(value.id) || SCOPED_MERGE_GRANT_ID.test(value.id));
    case "revoked": return record(value) && typeof value.id === "string" && (REPOSITORY_GRANT_ID.test(value.id) || SCOPED_MERGE_GRANT_ID.test(value.id));
    case "scoped_merge_grants": case "scoped_merge_history": return Array.isArray(value) && value.every(item => record(item) && typeof item.id === "string" && SCOPED_MERGE_GRANT_ID.test(item.id));
    case "merge_authority": return record(value);
    case "plan_ids": case "claimed_by_plans": case "unreadable_plans": return Array.isArray(value) && value.every(item => typeof item === "string" && PLAN_FILE_ID.test(item));
    case "plans": return Array.isArray(value) && (value.every(record) || value.every(item => typeof item === "string" && PLAN_FILE_ID.test(item)));
    case "repository_grant": return typeof value === "string" && REPOSITORY_GRANT_ID.test(value);
    case "supersedes": return Array.isArray(value) && value.every(goalId);
    case "superseded_by": return Array.isArray(value) ? value.every(goalId)
      : typeof value === "string" && /^(?:[BO]-[a-f0-9]{8}|WORK-[0-9]{4,})$/.test(value);
    case "conflict": return conflict(value);
    case "conflicts": case "resolved_conflicts": return Array.isArray(value) && value.every(conflict);
    case "with": return behaviorId(value);
    case "resolved_by_goal": return goalId(value);
    case "supporting": case "plumbing": return Array.isArray(value) ? value.every(behaviorId) || value.every(record) : record(value) || Number.isInteger(value);
    case "goals": return !Array.isArray(value) || value.every(goalId) || value.every(record);
    case "behaviors": return Array.isArray(value) && (value.every(behaviorId) || value.every(record));
    case "outcomes": return Array.isArray(value)
      ? value.every(item => typeof item === "string" && /^O-[a-f0-9]{8}$/.test(item)) || value.every(record)
      : record(value);
    default: return true;
  }
}

/** Repository autonomy allocates four-or-more digits; grants have no descriptive field or local owner. */
// governs: B-1d2d9ff1
export const REPOSITORY_GRANT_ID = /^RAG-[0-9]{4,}$/;
/** Scoped merge/push grants allocate four-or-more digits; grants have no descriptive field or local owner. */
// governs: B-1d2d9ff1
export const SCOPED_MERGE_GRANT_ID = /^SMG-[0-9]{4,}$/;
// governs: B-1d2d9ff1
const AUTONOMY_GRANT_COMMANDS = new Set([
  "autonomy", "autonomy enable", "autonomy disable",
  "autonomy merge", "autonomy merge grant", "autonomy merge revoke", "autonomy merge complete-push",
]);

/** Local report identities share the canonical goal/idea ownership rules, including grants. */
// governs: B-1d2d9ff1
const LOCAL_IDENTITY = new RegExp(`^(?:(?:SC|CON|WORK|EVD|FIND|DEC|ASM|SIG|Q|OPT|EVAL|SPEC|AUT|PRE|EVT|PROP)-[A-Za-z0-9]+|(?:PLAN|PAU|RISK|HYP|REQ|ARCH|SRC|TEST|REV)-[0-9]{4,}|${ENVELOPE_ID.source.slice(1, -1)})$`);

/** A source-plan pointer describes provenance; only explicit goal/idea identities change ownership. */
// governs: B-1d2d9ff1
function recordOwnerId(value, inherited = null) {
  if (typeof value.goal_id === "string" && /^GOAL-[A-Za-z0-9][A-Za-z0-9-]*$/.test(value.goal_id)) return value.goal_id;
  if (typeof value.idea_id === "string" && /^IDEA-[A-Za-z0-9][A-Za-z0-9-]*$/.test(value.idea_id)) return value.idea_id;
  if (typeof value.id === "string" && /^(?:GOAL|IDEA)-[A-Za-z0-9][A-Za-z0-9-]*$/.test(value.id)) return value.id;
  return inherited;
}

/** Descriptive rows already returned by the command, including effective envelope entries and dry runs. */
// governs: B-1d2d9ff1
export function responseRecords(value, owner = null, source = "command response") {
  if (Array.isArray(value)) return value.flatMap(item => responseRecords(item, owner, source));
  if (!value || typeof value !== "object") return [];
  const id = value.id || value.goal_id || value.idea_id || value.outcome_id || value.behavior_id || value.area_id || value.release_id;
  const item = { ...value, id, ...(/^(?:GOAL|IDEA)-/.test(id || "") ? { action: undefined, focus: undefined } : {}) };
  const ownerId = recordOwnerId(value, owner?.id);
  const identityOwner = ownerId === id && description(item) ? item : ownerId === owner?.id ? owner : ownerId ? { id: ownerId, title: value.goal_title || value.idea_title } : null;
  const local = typeof id === "string" && LOCAL_IDENTITY.test(id);
  const rows = typeof id === "string" && !REPOSITORY_GRANT_ID.test(id) && !SCOPED_MERGE_GRANT_ID.test(id) && (id.match(IDENTITY)?.[0] === id || PLAN_FILE_ID.test(id)) && description(item) ? [{ item, owner: local ? identityOwner : null, source }] : [];
  // These containers are literal source, not descriptive report rows. Unknown attributes cannot create identities.
  const raw = new Set(["attributes", "recorded_context", "event", "events", "history", "resolution", "disagreement", "render", "before_you_accept"]);
  for (const [key, child] of Object.entries(value)) if (!raw.has(key) && (RECORD_CONTAINERS.has(key) || DISPLAY_RECORD_LISTS.has(key) || DISPLAY_RECORD_OBJECTS.has(key) || PRODUCER_CONTAINERS.has(key)) && supportedDisplayField(key, child) && child && typeof child === "object") {
    if (key === "reconciled" || key === "closed_carried") {
      const local = key === "reconciled" ? "constraint_id" : "finding_id";
      for (const row of child) rows.push({ item: { id: row[local], unavailable: "record unavailable" }, owner: { id: row.goal_id }, source: `.gdd/goals/${row.goal_id}/graph.json` });
    }
    if (key === "required_repairs" && !Array.isArray(child) || key === "required_repair" && Array.isArray(child)) continue;
    if (key === "grant" || key === "revoked") {
      if (AUTONOMY_GRANT_COMMANDS.has(value.command) && typeof child.id === "string") {
        if (REPOSITORY_GRANT_ID.test(child.id)) rows.push({ item: { id: child.id }, source: `.gdd/autonomy.json ${key === "grant" ? "grant" : "history"}` });
        else if (SCOPED_MERGE_GRANT_ID.test(child.id)) {
          const isHistory = key === "revoked" || (typeof child.status === "string" && child.status !== "active");
          rows.push({ item: { id: child.id }, source: `.gdd/autonomy.json ${isHistory ? "scoped_merge_history" : "scoped_merge_grants"}` });
        }
      }
      continue;
    }
    if (key === "scoped_merge_grants" || key === "scoped_merge_history") {
      if (AUTONOMY_GRANT_COMMANDS.has(value.command) && Array.isArray(child)) {
        for (const row of child) {
          if (row && typeof row === "object" && !Array.isArray(row) && typeof row.id === "string" && SCOPED_MERGE_GRANT_ID.test(row.id)) {
            rows.push({ item: { id: row.id }, source: `.gdd/autonomy.json ${key}` });
          }
        }
      }
      continue;
    }
    rows.push(...responseRecords(child, identityOwner, `${source}.${key}`));
  }
  return rows;
}

/** Presentation reads never repair a record. Missing/unreadable rows resolve with an honest fallback. */
// governs: B-1d2d9ff1, B-e5cfcea3
export function workspaceReferences(workspace, { goal = null, graph = null, idea = null, ideas = [], extraRecords = [], unavailableIdeas = null } = {}) {
  const records = [...extraRecords];
  const read = path => {
    try { return JSON.parse(readFileSync(path, "utf8")); }
    catch (error) { return { id: basename(path).replace(/\.json$/, ""), unavailable: error.message }; }
  };
  const files = path => {
    try { return readdirSync(path, { withFileTypes: true }); }
    catch (error) {
      records.push({ item: { id: path, unavailable: error.message }, source: path });
      return [];
    }
  };
  for (const entry of files(join(workspace, ".gdd/goals"))) {
    if (!entry.isDirectory()) continue;
    const dir = join(workspace, ".gdd/goals", entry.name);
    const loaded = goal?.id === entry.name ? goal : read(join(dir, "goal.json"));
    const g = loaded?.id === entry.name ? loaded : { id: entry.name, unavailable: loaded?.unavailable || "record does not identify its owning goal" };
    const gr = graph?.goal_id === entry.name ? graph : read(join(dir, "graph.json"));
    records.push(...referenceRecords(g, gr));
  }
  const sessionIdsSeen = new Set();
  const journalRecords = new Map();
  const sessionEventsPath = join(workspace, ".gdd/sessions/events.jsonl");
  if (existsSync(sessionEventsPath)) {
    try {
      const retired = new Set();
      for (const line of readFileSync(sessionEventsPath, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        if (event?.type === "session.reconciled") {
          for (const id of event.payload?.result?.reconciliation?.retired_sessions || []) retired.add(id);
        }
        if (typeof event?.session_id === "string" && /^SESSION-[a-f0-9]{24}$/.test(event.session_id) && event.payload?.record) {
          journalRecords.set(event.session_id, event.payload.record);
        }
      }
      for (const id of retired) journalRecords.delete(id);
    } catch {
      // Presentation reads never repair or throw on malformed session logs.
    }
  }
  for (const entry of files(join(workspace, ".gdd/sessions"))) {
    if (!entry.isDirectory() || !/^SESSION-[a-f0-9]{24}$/.test(entry.name)) continue;
    sessionIdsSeen.add(entry.name);
    const source = `.gdd/sessions/${entry.name}/session.json`;
    const diskPath = join(workspace, source);
    if (existsSync(diskPath) || !journalRecords.has(entry.name)) {
      records.push({ item: { ...read(diskPath), id: entry.name }, source });
    } else {
      records.push({ item: { ...journalRecords.get(entry.name), id: entry.name }, source });
    }
  }
  for (const [id, record] of journalRecords) {
    if (sessionIdsSeen.has(id)) continue;
    const source = `.gdd/sessions/${id}/session.json`;
    records.push({ item: { ...record, id }, source });
  }
  for (const family of ["behaviors", "outcomes", "areas", "releases"]) {
    for (const entry of files(join(workspace, ".gdd", family))) {
      const path = join(workspace, ".gdd", family, entry.name);
      const source = path.replace(/\\/g, "/");
      if (entry.isFile() && entry.name.endsWith(".json")) records.push({ item: read(path), source });
      if (entry.isDirectory() && family === "releases") records.push({ item: read(join(path, "release.json")), source });
    }
  }
  for (const entry of files(join(workspace, ".gdd/ideas"))) {
    if (!entry.isDirectory()) continue;
    const loaded = read(join(workspace, ".gdd/ideas", entry.name, "idea.json"));
    records.push(...referenceRecords(null, null, loaded?.id === entry.name ? loaded
      : { id: entry.name, unavailable: loaded?.unavailable || "record does not identify its owning idea" }));
  }
  for (const entry of files(join(workspace, ".gdd/plans"))) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const path = join(workspace, ".gdd/plans", entry.name);
    try {
      const text = readFileSync(path, "utf8");
      const plan = parsePlan(text);
      const aliases = [entry.name, entry.name.replace(/\.md$/, ""), `.gdd/plans/${entry.name}`];
      for (const id of aliases) {
        const owner = { id, title: plan.title };
        records.push({ item: owner, source: path });
        for (const slice of readSliceContracts(text).groups.values()) {
          records.push({ item: { id: String(slice.slice), title: slice.label }, owner, source: path });
        }
      }
    } catch (error) {
      for (const id of [entry.name, entry.name.replace(/\.md$/, ""), `.gdd/plans/${entry.name}`]) records.push({ item: { id, unavailable: error.message }, source: path });
    }
  }
  for (const i of [...ideas, ...(idea ? [idea] : [])]) records.push(...referenceRecords(null, null, i));
  records.push(...referenceRecords(goal, graph));
  const autonomy = read(join(workspace, ".gdd/autonomy.json"));
  // Repository and scoped merge grants have no description field and never inherit a goal owner.
  for (const [key, items] of [["history", descriptiveRows(autonomy.history)], ["grant", descriptiveRows([autonomy.grant])]]) {
    for (const item of items) if (typeof item.id === "string" && REPOSITORY_GRANT_ID.test(item.id)) {
      records.push({ item: { id: item.id }, source: `.gdd/autonomy.json ${key}` });
    }
  }
  for (const [key, items] of [["scoped_merge_history", descriptiveRows(autonomy.scoped_merge_history)], ["scoped_merge_grants", descriptiveRows(autonomy.scoped_merge_grants)]]) {
    for (const item of items) if (typeof item.id === "string" && SCOPED_MERGE_GRANT_ID.test(item.id)) {
      records.push({ item: { id: item.id }, source: `.gdd/autonomy.json ${key}` });
    }
  }
  for (const { item } of [...records]) {
    const id = item?.repository_grant;
    if (typeof id === "string" && REPOSITORY_GRANT_ID.test(id) && !records.some(row => row.item?.id === id && !row.owner)) {
      records.push({ item: { id, unavailable: autonomy.unavailable || "record unavailable" }, source: ".gdd/autonomy.json" });
    }
    for (const field of ["grant_id", "merge_grant"]) {
      const scopedId = item?.[field];
      if (typeof scopedId === "string" && SCOPED_MERGE_GRANT_ID.test(scopedId) && !records.some(row => row.item?.id === scopedId && !row.owner)) {
        records.push({ item: { id: scopedId, unavailable: autonomy.unavailable || "record unavailable" }, source: ".gdd/autonomy.json" });
      }
    }
  }
  // Outcome delta's parser also emits four-to-seven-digit fragments. Only a unique
  // catalog match supplies a label; an ambiguous fragment never picks a statement.
  const outcomes = new Map(records.filter(row => !row.owner && /^O-[a-f0-9]{8}$/.test(row.item?.id)).map(row => [row.item.id, row]));
  const fragments = new Map();
  for (const [id, row] of outcomes) for (let length = 6; length < id.length; length++) {
    const fragment = id.slice(0, length);
    fragments.set(fragment, [...(fragments.get(fragment) || []), row]);
  }
  for (const [id, matches] of fragments) records.push(matches.length === 1
    ? { ...matches[0], item: { ...matches[0].item, id } }
    : { item: { id, unavailable: "fragment matches multiple outcome records" }, source: ".gdd/outcomes" });
  return references(records, unavailableIdeas, (id, ownerId) => {
    if (ownerId && idPattern("GOAL").test(ownerId) && /^(?:PAU|DEC)-[0-9]{4,}$/.test(id)) return `.gdd/goals/${ownerId}/${/^PAU-/.test(id) ? "goal.json authority.preauthorized_actions" : "graph.json"}`;
    if (idPattern("GOAL").test(id)) return `.gdd/goals/${id}/goal.json`;
    if (idPattern("IDEA").test(id)) return "local idea storage (.gdd/storage.json or shared Git config/refs)";
    if (/^[BO]-[a-f0-9]{8}$/.test(id)) return `.gdd/${id[0] === "B" ? "behaviors" : "outcomes"}/${id}.json`;
    if (/^O-[a-f0-9]{4,7}$/.test(id)) return ".gdd/outcomes (outcome fragment)";
    if (/^AREA-[a-z0-9][a-z0-9-]*$/.test(id)) return `.gdd/areas/${id}.json`;
    if (idPattern("REL").test(id)) return `.gdd/releases/${id}.json`;
    if (PLAN_FILE_ID.test(id)) return id;
    return null;
  });
}

/** Closed identity forms used in prose; ordinary paths, models and technical literals are excluded. */
// governs: B-1d2d9ff1
export const IDENTITY = new RegExp(`^(?:GOAL-[A-Za-z0-9][A-Za-z0-9-]*|IDEA-[A-Za-z0-9][A-Za-z0-9-]*|REL-[A-Za-z0-9][A-Za-z0-9-]*|AREA-[A-Za-z0-9][A-Za-z0-9-]*|[BO]-[a-f0-9]{8}|SESSION-[a-f0-9]{24}|${REPOSITORY_GRANT_ID.source.slice(1, -1)}|${SCOPED_MERGE_GRANT_ID.source.slice(1, -1)}|${LOCAL_IDENTITY.source.slice(1, -1)})$`);

/** Legacy fixture compatibility only. Runtime builders resolve structural fields before assembling bodies. */
// governs: B-1d2d9ff1
export function readableProse(text, ref, ownerId = null) {
  let fence = null;
  let sourceIndent = null;
  let reviewerFence = null;
  return String(text).split("\n").map(line => {
    if (reviewerFence) {
      if (line === reviewerFence) reviewerFence = null;
      return line;
    }
    const reviewerOpening = line.match(/^(-----+) previous reviewer stdout begins \(.*\) (-----+)$/);
    if (reviewerOpening && reviewerOpening[1] === reviewerOpening[2]) {
      reviewerFence = `${reviewerOpening[1]} previous reviewer stdout ends ${reviewerOpening[1]}`;
      return line;
    }
    const opening = line.match(/^\s*(```|~~~)(\w*)/);
    if (opening) { fence = fence ? null : opening[2] || "code"; return line; }
    if (sourceIndent !== null) {
      if (new RegExp(`^ {${sourceIndent}}[}\\]]\\s*$`).test(line)) sourceIndent = null;
      return line;
    }
    const raw = line.match(/^( *)[\[{]/);
    if (raw) { sourceIndent = raw[1].length; return line; }
    if (/\bline \d+: /.test(line)) return line;
    if (fence || /^\s*(?:Goal identifier \(technical source\):|Impact targets:|Amendments to judge:|Run:|Would run|Would review|(?:\.\/)?gdd\s|\$ |[+\-@] ?(?:diff|@@)|[\[{])/.test(line)) return line;
    // Executable text anywhere on a line is retained. Adjacent prose belongs on its own line.
    const command = line.search(/(?:\.\/)?gdd\s+[a-z]|--[a-z][a-z-]*(?:[=\s]|$)/);
    const head = command < 0 ? line : line.slice(0, command);
    const tail = command < 0 ? "" : line.slice(command);
    return head.replace(/`[^`]*`|\[[^\]]*\]\([^)]*\)|(?:\.?\.?\/|[A-Za-z0-9_.-]+\/)[^\s,;]+|\b(?:GOAL|IDEA|REL|AREA|SESSION|SC|CON|WORK|EVD|FIND|DEC|ASM|SIG|Q|OPT|EVAL|SPEC|PLAN|PAU|RISK|HYP|REQ|ARCH|SRC|TEST|REV|ENV|AUT|PRE|EVT|PROP|RAG|SMG|B|O)-[^\s,;"'`()[\]]+/g, (token, offset) => {
      if (head[offset - 1] === "(") return token;
      if (/^`[^`]+`$/.test(token)) {
        const id = token.slice(1, -1);
        IDENTITY.lastIndex = 0;
        return IDENTITY.test(id) && !id.includes("/") && !/\s/.test(id) ? ref(id, ownerId) : token;
      }
      IDENTITY.lastIndex = 0;
      if (!IDENTITY.test(token) || token.includes("/") || token.startsWith("`") || token.startsWith("[")) return token;
      return ref(token, ownerId);
    }) + tail;
  }).join("\n");
}

/** One rule decides whether a stored recommendation is supported advice: an allowed choice with a recorded reason. */
// governs: B-780a72d0
export function supportedRecommendation(attributes) {
  const a = attributes || {};
  const options = Array.isArray(a.options) ? a.options.filter(option => typeof option === "string") : [];
  const reason = typeof a.recommendation_reason === "string" ? a.recommendation_reason : typeof a.rationale === "string" ? a.rationale : null;
  if (typeof a.recommendation !== "string" || !options.includes(a.recommendation) || !reason) return null;
  return { choice: a.recommendation, reason };
}

/** Recorded decision context is evidence of what was recorded, never independent advice. */
// governs: B-780a72d0
export function decisionExplanation(node, owner, source, ref) {
  const a = node.attributes || {};
  const options = Array.isArray(a.options) ? a.options.filter(option => typeof option === "string") : [];
  const impacts = Array.isArray(a.consequences) ? a.consequences.filter(pair => pair && typeof pair.choice === "string" && typeof pair.impact === "string" && options.includes(pair.choice)) : [];
  const lines = [ref(node.id, owner.id), `Recorded context: ${literal(source)}; updated ${literal(node.updated_at || "unknown")}.`];
  for (const option of options) {
    const impact = impacts.find(pair => pair.choice === option)?.impact;
    lines.push(`- ${literal(option)}: ${impact ? `recorded consequence — ${literal(impact)}` : "consequence unknown; no supported option-specific impact recorded"}`);
  }
  if (typeof a.consequences === "string") lines.push(`Recorded consequences: ${literal(a.consequences)}`);
  const supported = supportedRecommendation(a);
  lines.push(supported
    ? `Recorded recommendation: ${literal(supported.choice)} — ${literal(supported.reason)}. Independent confirmation unknown.`
    : "No supported recommendation is available; an allowed recorded choice and its reason are missing or unsupported.");
  lines.push("Full recorded attributes (literal technical source):", "```json", JSON.stringify(a, null, 2).replace(/`/g, "\\u0060"), "```");
  return lines.join("\n");
}

/** The semantic entries and the one complete canonical presentation form the live review token. */
// governs: B-67003c84
export function acceptancePresentation(entries, canonicalText) {
  const normalized = entries.map(entry => ({ ...entry, text: entry.text.normalize("NFC") }));
  const text = canonicalText.normalize("NFC");
  const digest = `sha256:${createHash("sha256").update(JSON.stringify(["acceptance-presentation-v2", normalized.map(e => [e.kind, e.source, e.text]), text]), "utf8").digest("hex")}`;
  return { digest, entries: normalized, text };
}

/** A readable view of a command response; the response object and all machine fields remain untouched. */
// governs: B-1d2d9ff1
export function readableResult(result, ref, ownerId = null, completionSubjects = new Map()) {
  const report = supportedDisplayField(result.command, result) && ["authorizations", "decide reassess"].includes(result.command) ? result.command : null;
  const exact = new Set(["run", "command", "path", "full_record", "graph_record", "branch", "fingerprint", "digest", "route", "url", "operation_id", "schema_version"]);
  const source = new Set(["attributes", "recorded_context", "event", "events", "history", "resolution", "disagreement"]);
  const walk = (value, key, indent, owner, structural = true, field = key) => {
    if (indent && !supportedDisplayField(key, value)) structural = false;
    if (key === "required_repairs" && !Array.isArray(value) || key === "required_repair" && (!value || typeof value !== "object" || Array.isArray(value))) structural = false;
    IDENTITY.lastIndex = 0;
    const label = structural && key.match(IDENTITY)?.[0] === key ? ref(key, owner) : literal(key.replace(/_/g, " "));
    if (structural && key === "pending_decisions" && Array.isArray(value) && value.every(row => row?.recorded_context)) {
      return `${indent}Pending decisions: ${value.length}\n${value.map(row => decisionExplanation({ id: row.id, attributes: row.recorded_context.attributes, updated_at: row.recorded_context.updated_at }, { id: row.recorded_context.goal_id }, row.recorded_context.graph_path, ref)).join("\n\n")}`;
    }
    if (structural && key === "before_you_accept") return `${indent}Before you accept\n${value.text}\n${indent}Digest: \`${value.digest}\``;
    if (structural && key === "outcomes" && Array.isArray(value) && value.every(item => typeof item === "string")) {
      return `${indent}${label}: ${value.length}\n${value.map(id => `${indent}  item: ${ref(id)}`).join("\n")}`;
    }
    if (structural && key === "outcome_delta") return `${indent}${label}:\n${Object.entries(value).map(([name, item]) => ["deliver", "change", "propose"].includes(name)
      ? `${indent}  ${name}: ${item.length}\n${item.map(id => `${indent}    item: ${ref(id)}`).join("\n")}`
      : walk(item, name, indent + "  ", owner)).join("\n")}`;
    if (source.has(key)) return `${structural && key === "event" && value?.payload ? Object.entries(value.payload).filter(([name, item]) => REFERENCE_FIELDS.has(name) && typeof item === "string" && item.match(IDENTITY)?.[0] === item).map(([name, item]) => `${indent}${literal(name.replace(/_/g, " "))}: ${ref(item, value.goal_id || owner)}`).join("\n") + "\n" : ""}${indent}${label} (literal technical source):\n\n\`\`\`json\n${JSON.stringify(value, null, 2).replace(/`/g, "\\u0060")}\n\`\`\``;
    if (Array.isArray(value)) return `${indent}${label}: ${value.length}\n${value.map(item => walk(item, "item", indent + "  ", owner, structural, field)).join("\n")}`;
    if (value && typeof value === "object") {
      const actualOwner = recordOwnerId(value, owner);
      const planOwner = typeof value.plan === "string" && PLAN_FILE_ID.test(value.plan) ? value.plan : owner;
      const supplied = structural && ["checks", "failing"].includes(field) && VALIDATORS.includes(value.id)
        && Object.keys(value).every(key => ["id", "applicable", "passed", "errors"].includes(key))
        && Array.isArray(value.errors) && value.errors.every(error => typeof error === "string")
        && (value.applicable === undefined || typeof value.applicable === "boolean")
        && (value.passed === undefined || typeof value.passed === "boolean")
        && completionSubjects instanceof Map ? completionSubjects.get(JSON.stringify([actualOwner, value.id])) : null;
      const subjects = Array.isArray(supplied) && supplied.every(id => typeof id === "string" && IDENTITY.test(id)) ? supplied : null;
      const context = subjects?.length ? subjects.map(id => `${indent}  Check subject: ${ref(id, actualOwner)}\n`).join("") : "";
      const entries = Object.entries(value).filter(([name]) => !structural || name !== "render");
      return `${indent}${label}:\n${context}${entries.map(([name, item]) => {
        // Closed producers distinguish structural companions from literal diagnostics.
        if (!indent && result.ok === false && (["work_unreadable", "behavior_overlap_unaddressed"].includes(result.code) || supportedPlanRefusal(result.code, item))
          && name === "details" && item && typeof item === "object" && !Array.isArray(item)) {
          return `${indent}  details:\n${Object.entries(item).map(([field, body]) => {
            if ((result.code === "work_unreadable" || supportedPlanRefusal(result.code, item)) && field === "plan" && typeof body === "string" && PLAN_FILE_ID.test(body)) return `${indent}    plan: ${ref(body)}`;
            if (supportedPlanRefusal(result.code, item)) {
              if (field === "dropped") return `${indent}    dropped: ${body.length}\n${body.map(row => `${indent}      item:\n${Object.entries(row).map(([key, value]) => key === "behavior_id"
                ? `${indent}        behavior id: ${ref(value)}` : walk(value, key, indent + "        ", actualOwner, false)).join("\n")}`).join("\n")}`;
              if (["goal_id", "idea_id", "behavior_id"].includes(field)) return `${indent}    ${field.replace(/_/g, " ")}: ${ref(body)}`;
              if (["plan_ids", "goals", "goal_ids", "behavior_ids", "unforecast_established", "unforecast_amended", "unforecast_retired", "forecast_unmet", "noted_not_forecast", "outcome_forecast_unmet"].includes(field)) {
                return `${indent}    ${field.replace(/_/g, " ")}: ${body.length}\n${body.map(id => `${indent}      item: ${ref(id)}`).join("\n")}`;
              }
            }
            if (result.code === "behavior_overlap_unaddressed" && field === "unaddressed" && Array.isArray(body)) {
              return `${indent}    unaddressed: ${body.length}\n${body.map(row => {
                const supported = row && typeof row === "object" && !Array.isArray(row)
                  && typeof row.behavior_id === "string" && /^B-[a-f0-9]{8}$/.test(row.behavior_id) && typeof row.statement === "string" && typeof row.matched_path === "string"
                  && (row.added_by === undefined || ["verified_by_changed_test", "in_conflict_with"].includes(row.added_by))
                  && (row.reason === undefined || UNDISPOSED_REASONS.includes(row.reason))
                  && (row.head_commit === undefined || row.head_commit === null || /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(row.head_commit))
                  && ["stored_digest", "current_digest"].every(key => row[key] === undefined || row[key] === null || typeof row[key] === "string")
                  && ["subject", "pulled_by", "changed_anchors"].every(key => row[key] === undefined || row[key] === null || (Array.isArray(row[key]) && row[key].every(item => typeof item === "string")))
                  && Object.keys(row).every(key => ["behavior_id", "statement", "matched_path", "added_by", "reason", "head_commit", "stored_digest", "current_digest", "subject", "pulled_by", "changed_anchors"].includes(key));
                if (!supported) return walk(row, "item", indent + "      ", actualOwner, false);
                return `${indent}      item:\n${Object.entries(row).map(([key, value]) => key === "behavior_id"
                  ? `${indent}        behavior id: ${ref(value)}`
                  : walk(value, key, indent + "        ", actualOwner, false)).join("\n")}`;
              }).join("\n")}`;
            }
            return walk(body, field, indent + "    ", actualOwner, false);
          }).join("\n")}`;
        }
        if (!indent && name === "event" && ["goal.preauthorized", "goal.authorization_revoked"].includes(result.command)
          && item?.type === result.command && item.goal_id === result.goal_id && idPattern("GOAL").test(item.goal_id)
          && supportedDisplayField("authorization", item.payload?.authorization) && typeof item.payload.action === "string"
          && Object.keys(item.payload).length === 3 && Object.keys(item.payload).every(key => ["authorization", "action", result.command === "goal.preauthorized" ? "granted_by" : "reason"].includes(key))) return walk(item, name, indent + "  ", actualOwner, true);
        if (!indent && result.command === "authorizations" && !report && ["active", "revoked"].includes(name)) return walk(item, name, indent + "  ", actualOwner, false);
        if (!indent && report === "authorizations" && ["active", "revoked"].includes(name)) {
          return `${indent}  ${name}: ${item.length}\n${item.map(row => name === "revoked"
            ? `${indent}    item: ${ref(row, actualOwner)}`
            : `${indent}    item: ${ref(row.id, actualOwner)}\n${Object.entries(row).filter(([key]) => key !== "id").map(([key, value]) => walk(value, key, indent + "      ", actualOwner, false)).join("\n")}`).join("\n")}`;
        }
        if (!indent && report === "decide reassess" && ["resolved", "retained", "assessment_needed", "unreadable"].includes(name)) return walk(item, name, indent + "  ", actualOwner, true);
        if (structural && name === "id" && typeof item === "string" && (REPOSITORY_GRANT_ID.test(item) || SCOPED_MERGE_GRANT_ID.test(item))) return `${indent}  id: ${ref(item)}`;
        if (structural && name === "id" && typeof item === "string" && (item.match(IDENTITY)?.[0] === item || PLAN_FILE_ID.test(item)) && description(value)) {
          const own = /^(?:GOAL|IDEA)-/.test(item) && !description({ ...value, action: undefined, focus: undefined })
            ? ref(item) : references([{ item: value, source: "command response" }])(item);
          const local = LOCAL_IDENTITY.test(item);
          return `${indent}  item: ${own}${local && actualOwner ? ` in ${ref(actualOwner)}` : ""}`;
        }
        return `${subjects && name === "errors" ? `${indent}  Original diagnostics (literal technical source):\n` : ""}${walk(item, name, indent + "  ", ["slice", "slices", "pending", "emitted", "dropped"].includes(name) ? planOwner : actualOwner, structural && (name !== "id" || typeof item === "string") && (typeof item !== "object" || REFERENCE_FIELDS.has(name) || RECORD_CONTAINERS.has(name) || DISPLAY_RECORD_LISTS.has(name) || DISPLAY_RECORD_OBJECTS.has(name) || PRODUCER_CONTAINERS.has(name)), name)}`;
      }).join("\n")}`;
    }
    if (structural && typeof value === "string" && ["id", "plan_ids", "plans", "claimed_by_plans", "unreadable_plans"].includes(field) && PLAN_FILE_ID.test(value)) return `${indent}${label}: ${ref(value)}`;
    if (structural && key === "slice" && Number.isInteger(value)) return `${indent}${label}: ${ref(String(value), owner)}`;
    if (structural && key === "plan" && typeof value === "string") return `${indent}${label}: ${ref(value)}`;
    if (structural && exact.has(key)) return `${indent}${label}: ${String(value ?? "unknown")}`;
    if (typeof value !== "string") return `${indent}${label}: ${literal(value === null ? "unknown" : String(value))}`;
    IDENTITY.lastIndex = 0;
    if (structural && (REFERENCE_FIELDS.has(field) || ["behaviors", "goals", "unreadable_goals", "unreadable_areas"].includes(field)) && value.match(IDENTITY)?.[0] === value) return `${indent}${label}: ${ref(value, (key === "repository_grant" || REPOSITORY_GRANT_ID.test(value) || SCOPED_MERGE_GRANT_ID.test(value)) ? null : owner)}`;
    return `${indent}${label}: ${literal(value)}`;
  };
  return `${walk(result, result.command || "Result", "", ownerId)}\n`;
}
