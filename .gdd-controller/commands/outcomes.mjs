// Process designer: Rodney Willis
// Functional area, outcome lifecycle, and catalog seeding handlers.
import { isAbsolute, join } from "node:path";
import { existsSync, fail, paths, readJson, readText } from "../lib/core.mjs";
import { literal, responseRecords } from "../lib/presentation.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { GOAL_TERMINAL } from "../lib/transitions.mjs";
import { behaviorReadFailure, listGoals, plumbingShareOf, readableBehaviors } from "../lib/audit.mjs";
import {
  AREA_ID_PATTERN, LINK_REASON_MINIMUM, areaIdFor, areaText, behaviorLink, behaviorText, decidingOutcomes, firstLine, loadCatalogRecord, outcomeIdFor, outcomeSupport, outcomeText, readableAreas, readableOutcomes, relinkBehavior, validCatalogRecord, writeCatalogFiles,
} from "../lib/outcomes.mjs";
import { controllerReferences } from "../lib/goal-snapshot.mjs";
import {
  DRY_RUN_APPROVER, approvalExcusedByDryRun, bool, define, humanApproval, linkableOutcome, many, one, oneOf, optionalValue, required, resolveAreaId, resolveGoal, resolveIdea, resolveOutcomeId,
} from "./_runtime.mjs";
import { planRecordReconcile, recordReconcilePayload } from "../lib/reconcile-records.mjs";
import { validBehavior } from "../lib/behavior-gates.mjs";

/* outcomes and areas ------------------------------------------------------- */

/**
 * Outcomes say what the product does for its users; areas are the functional
 * groupings a person confirmed for them. An agent may propose either; each
 * counts only once a person confirms it with --approved-by, and every change a
 * person must own (confirm, rename, merge, retire, amending a confirmed
 * outcome, seeding) names them. An autonomous grant never stands in for that
 * name. See controller/outcome-rules.md.
 */

/** A trimmed text flag within [minimum, maximum] characters, or `invalid_value` naming the flag. */
// governs: B-47de81c7, B-ac250e12
function boundedText(value, flag, minimum, maximum) {
  const text = String(value).trim();
  if (text.length < minimum || text.length > maximum) {
    fail("invalid_value", `--${flag} must be ${minimum}–${maximum} characters after trimming (got ${text.length})`, { flag: `--${flag}`, minimum, maximum, length: text.length });
  }
  return text;
}

/** Non-merged areas whose name matches, case-insensitively, other than `exceptId`. */
// governs: B-ac250e12
function refuseDuplicateAreaName(context, name, exceptId = null) {
  const clash = readableAreas(context.workspace).records
    .find((area) => area.id !== exceptId && area.status !== "merged" && String(area.name).toLowerCase() === name.toLowerCase());
  if (clash) fail("duplicate_area_name", `an area named "${clash.name}" already exists: ${clash.id}`, { area_id: clash.id, name: clash.name });
}

/** A confirmed area an outcome may be filed under, or `area_unconfirmed`. */
// governs: B-47de81c7, B-ac250e12
function confirmedArea(context, areaId) {
  const area = loadCatalogRecord(context, "area", areaId);
  if (area.status !== "confirmed") {
    fail("area_unconfirmed", `${areaId} is ${area.status}${area.merged_into ? ` into ${area.merged_into}` : ""}; an outcome is filed only under an area a person has confirmed (area confirm --approved-by)`, {
      area_id: areaId, status: area.status, ...(area.merged_into ? { merged_into: area.merged_into } : {}),
    });
  }
  return area;
}

/** Writes each record, or returns the dry-run answer; both carry `changes`. */
// governs: B-ac250e12, B-d27634fd
function commitCatalog(context, command, entries, result) {
  if (context.dryRun) return { ok: true, command, applied: false, dry_run: true, ...result };
  writeCatalogFiles(context.workspace, entries);
  return { ok: true, command, applied: true, ...result };
}

// governs: B-ac250e12
define("area propose", (context) => {
  const name = boundedText(required(context.flags, "name"), "name", 3, 80);
  const descriptionGiven = optionalValue(context.flags, "description");
  const description = descriptionGiven === null ? "" : boundedText(descriptionGiven, "description", 0, 400);
  const slugGiven = optionalValue(context.flags, "slug");
  if (slugGiven !== null && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(String(slugGiven))) {
    fail("invalid_value", "--slug is lowercase letters, digits and hyphens, starting with a letter or digit, at most 40 characters", { flag: "--slug", value: slugGiven });
  }
  const areaId = slugGiven !== null ? `AREA-${slugGiven}` : areaIdFor(name);
  if (!AREA_ID_PATTERN.test(areaId) || (areaId === "AREA-untitled" && slugGiven === null)) {
    fail("invalid_value", `--name "${name}" yields no usable slug; give --slug`, { flag: "--slug" });
  }
  if (existsSync(paths.area(context.workspace, areaId))) fail("duplicate_area", `area already exists: ${areaId}`, { area_id: areaId });
  refuseDuplicateAreaName(context, name);
  const area = validCatalogRecord(context, "area.schema.json", {
    schema_version: "1.0", id: areaId, name, description, status: "proposed",
    approvals: [], history: [{ at: context.now, actor: context.actor, action: "propose" }],
    created_at: context.now, updated_at: context.now,
  }, "area");
  return commitCatalog(context, "area propose", [{ path: paths.area(context.workspace, areaId), text: areaText(area) }], {
    area_id: areaId, changes: [`+area ${areaId} (proposed)`], area,
  });
});

// governs: B-ac250e12
define("area confirm", (context) => {
  const areaId = resolveAreaId(context, required(context.flags, "area"));
  const approver = humanApproval(context, "area confirm");
  const area = loadCatalogRecord(context, "area", areaId);
  if (area.status === "merged") fail("area_merged", `${areaId} was merged into ${area.merged_into}`, { area_id: areaId, merged_into: area.merged_into });
  if (area.status === "confirmed") fail("already_in_status", `${areaId} is already confirmed`, { area_id: areaId, status: area.status });
  const confirmed = validCatalogRecord(context, "area.schema.json", {
    ...area, status: "confirmed", updated_at: context.now,
    approvals: [...area.approvals, { action: "confirm", approved_by: approver, at: context.now }],
    history: [...area.history, { at: context.now, actor: context.actor, action: "confirm", approved_by: approver }],
  }, "area");
  return commitCatalog(context, "area confirm", [{ path: paths.area(context.workspace, areaId), text: areaText(confirmed) }], {
    area_id: areaId, changes: [`~area ${areaId} proposed -> confirmed`], area: confirmed,
  });
});

// governs: B-ac250e12
define("area rename", (context) => {
  const areaId = resolveAreaId(context, required(context.flags, "area"));
  const approver = humanApproval(context, "area rename");
  const name = boundedText(required(context.flags, "name"), "name", 3, 80);
  const descriptionGiven = optionalValue(context.flags, "description");
  const area = loadCatalogRecord(context, "area", areaId);
  if (area.status === "merged") fail("area_merged", `${areaId} was merged into ${area.merged_into}`, { area_id: areaId, merged_into: area.merged_into });
  const description = descriptionGiven === null ? area.description : boundedText(descriptionGiven, "description", 0, 400);
  if (name === area.name && description === area.description) fail("no_change", `${areaId} already reads that way`, { area_id: areaId });
  if (name.toLowerCase() !== String(area.name).toLowerCase()) refuseDuplicateAreaName(context, name, areaId);
  const renamed = validCatalogRecord(context, "area.schema.json", {
    ...area, name, description, updated_at: context.now,
    approvals: [...area.approvals, { action: "rename", approved_by: approver, at: context.now }],
    history: [...area.history, { at: context.now, actor: context.actor, action: "rename", approved_by: approver, from: area.name, to: name }],
  }, "area");
  return commitCatalog(context, "area rename", [{ path: paths.area(context.workspace, areaId), text: areaText(renamed) }], {
    area_id: areaId, changes: [`~area ${areaId} renamed "${area.name}" -> "${name}"`], area: renamed,
  });
});

/**
 * Merging moves every outcome filed under A to B, each with an
 * `area_merged` history row, and leaves A `merged` with `merged_into: B` so
 * the history that names A still resolves. One transaction: every outcome
 * and both areas are written, or none is.
 */
// governs: B-ac250e12
define("area merge", (context) => {
  const areaId = resolveAreaId(context, required(context.flags, "area"));
  const intoId = resolveAreaId(context, required(context.flags, "into"));
  const approver = humanApproval(context, "area merge");
  if (areaId === intoId) fail("same_area", "an area cannot be merged into itself", { area_id: areaId });
  const { outcomes } = decidingOutcomes(context.workspace);
  const area = loadCatalogRecord(context, "area", areaId);
  if (area.status === "merged") fail("area_merged", `${areaId} was already merged into ${area.merged_into}`, { area_id: areaId, merged_into: area.merged_into });
  const into = loadCatalogRecord(context, "area", intoId);
  if (into.status === "merged") fail("area_merged", `${intoId} was merged into ${into.merged_into}`, { area_id: intoId, merged_into: into.merged_into });
  if (into.status !== "confirmed") fail("area_unconfirmed", `${intoId} is ${into.status}; outcomes move only into a confirmed area`, { area_id: intoId, status: into.status });
  const moved = outcomes.filter((outcome) => outcome.area_id === areaId).map((outcome) => validCatalogRecord(context, "outcome.schema.json", {
    ...outcome, area_id: intoId, updated_at: context.now,
    history: [...outcome.history, { at: context.now, actor: context.actor, action: "area_merged", approved_by: approver, from: areaId, to: intoId }],
  }, "outcome"));
  const merged = validCatalogRecord(context, "area.schema.json", {
    ...area, status: "merged", merged_into: intoId, updated_at: context.now,
    approvals: [...area.approvals, { action: "merge", approved_by: approver, at: context.now }],
    history: [...area.history, { at: context.now, actor: context.actor, action: "merge", approved_by: approver, to: intoId }],
  }, "area");
  const entries = [
    ...moved.map((outcome) => ({ path: paths.outcome(context.workspace, outcome.id), text: outcomeText(outcome) })),
    { path: paths.area(context.workspace, areaId), text: areaText(merged) },
  ];
  return commitCatalog(context, "area merge", entries, {
    area_id: areaId, into: intoId, moved: moved.map((outcome) => outcome.id),
    changes: [...moved.map((outcome) => `~outcome ${outcome.id} area ${areaId} -> ${intoId}`), `~area ${areaId} -> merged into ${intoId}`],
    area: merged,
  });
});

/** Outcome counts per status, by area id. */
// governs: B-ac250e12
function outcomeCountsByArea(outcomes) {
  const counts = new Map();
  for (const outcome of outcomes) {
    if (!counts.has(outcome.area_id)) counts.set(outcome.area_id, { proposed: 0, confirmed: 0, retired: 0 });
    counts.get(outcome.area_id)[outcome.status] += 1;
  }
  return counts;
}

// governs: B-ac250e12, B-67b1770b
define("areas", (context) => {
  const history = bool(context.flags, "history");
  const areas = readableAreas(context.workspace);
  const outcomes = readableOutcomes(context.workspace);
  const counts = outcomeCountsByArea(outcomes.records);
  const rows = areas.records
    .filter((area) => history || area.status !== "merged")
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((area) => ({
      id: area.id, name: area.name, description: area.description, status: area.status,
      ...(area.merged_into ? { merged_into: area.merged_into } : {}),
      outcomes: counts.get(area.id) || { proposed: 0, confirmed: 0, retired: 0 },
    }));
  return {
    ok: true, command: "areas", count: rows.length, areas: rows,
    ...(areas.unreadable.length ? { unreadable_areas: areas.unreadable } : {}),
    ...(outcomes.unreadable.length ? { unreadable_outcomes: outcomes.unreadable } : {}),
  };
});

// governs: B-47de81c7
define("outcome propose", (context) => {
  const statement = boundedText(required(context.flags, "statement"), "statement", 10, 400);
  const areaId = resolveAreaId(context, required(context.flags, "area"));
  confirmedArea(context, areaId);
  const standing = bool(context.flags, "standing");
  const goalGiven = optionalValue(context.flags, "goal");
  const goalId = goalGiven === null ? null : resolveGoal(context, String(goalGiven));
  const sourceGoals = many(context.flags, "source-goal").map((given) => resolveGoal(context, String(given)));
  const sourceIdeas = many(context.flags, "source-idea").map((given) => resolveIdea(context, String(given)));
  const sourcePlans = many(context.flags, "source-plan").map((given) => String(given).trim());
  const goalIds = [...new Set([...(goalId ? [goalId] : []), ...sourceGoals])];
  // A standing outcome is one no goal stated: the constitution, architecture
  // or instructions imply it. A goal linking it later appends to its sources
  // without changing its kind.
  if (standing && goalIds.length) {
    fail("standing_with_sources", "a standing outcome is one no goal delivered; it takes no --goal or --source-goal at propose", { goal_ids: goalIds });
  }
  decidingOutcomes(context.workspace);
  const outcomeId = outcomeIdFor(statement, context.now, context.actor);
  if (existsSync(paths.outcome(context.workspace, outcomeId))) {
    fail("duplicate_outcome", `outcome already exists: ${outcomeId}`, { outcome_id: outcomeId });
  }
  const outcome = validCatalogRecord(context, "outcome.schema.json", {
    schema_version: "1.0", id: outcomeId, statement, area_id: areaId, status: "proposed",
    kind: standing ? "standing" : "delivered",
    source: { goal_ids: goalIds, idea_ids: [...new Set(sourceIdeas)], plans: [...new Set(sourcePlans)] },
    proposed_by: { actor: context.actor, goal_id: goalId, at: context.now },
    amended_by: [], approvals: [],
    history: [{ at: context.now, actor: context.actor, action: "propose", ...(goalId ? { goal_id: goalId } : {}) }],
    created_at: context.now, updated_at: context.now,
  }, "outcome");
  return commitCatalog(context, "outcome propose", [{ path: paths.outcome(context.workspace, outcomeId), text: outcomeText(outcome) }], {
    outcome_id: outcomeId, changes: [`+outcome ${outcomeId} (proposed) in ${areaId}`], outcome,
  });
});

/**
 * A person confirms a proposal, optionally in their own words (plan §12 Q4):
 * `--statement` restates it as it is confirmed. The id never changes -- it was
 * derived once, at proposal -- and the proposer's wording stays in the
 * record's history as the `from` of the confirm entry.
 */
// governs: B-d27634fd, B-227ff758
define("outcome confirm", (context) => {
  const outcomeId = resolveOutcomeId(context, required(context.flags, "outcome"));
  const approver = humanApproval(context, "outcome confirm");
  const statementGiven = optionalValue(context.flags, "statement");
  const outcome = loadCatalogRecord(context, "outcome", outcomeId);
  if (outcome.status === "retired") fail("outcome_retired", `${outcomeId} is retired`, { outcome_id: outcomeId });
  if (outcome.status === "confirmed") fail("already_in_status", `${outcomeId} is already confirmed`, { outcome_id: outcomeId, status: outcome.status });
  confirmedArea(context, outcome.area_id);
  const statement = statementGiven === null ? outcome.statement : boundedText(statementGiven, "statement", 10, 400);
  const restated = statement !== outcome.statement;
  const confirmed = validCatalogRecord(context, "outcome.schema.json", {
    ...outcome, statement, status: "confirmed", updated_at: context.now,
    approvals: [...outcome.approvals, { action: "confirm", approved_by: approver, at: context.now }],
    history: [...outcome.history, {
      at: context.now, actor: context.actor, action: "confirm", approved_by: approver,
      ...(restated ? { from: outcome.statement, to: statement } : {}),
    }],
  }, "outcome");
  return commitCatalog(context, "outcome confirm", [{ path: paths.outcome(context.workspace, outcomeId), text: outcomeText(confirmed) }], {
    outcome_id: outcomeId,
    changes: [`~outcome ${outcomeId} proposed -> confirmed${restated ? " (restated)" : ""}`],
    ...(restated ? { restated: { from: outcome.statement, to: statement } } : {}),
    outcome: confirmed,
  });
});

/**
 * A person rejects a proposal (plan §12 Q4): the outcome retires with the
 * recorded reason, and every active behavior that supported or protected it
 * loses that link -- the rest of a behavior's `supports` stays -- so no
 * behavior keeps claiming a purpose a person said the product does not have.
 * Every behavior that lost the link is recorded on the outcome's
 * `retired.unlinked_behaviors` (the result also names `now_unlinked`, those
 * left with no link at all); `goal accept` refuses
 * `outcome_unlinked_behaviors` while any of them supports no confirmed
 * outcome and is not plumbing, read against the catalog at acceptance, so a
 * second rejection that strands one is caught too. Only a proposal can be rejected: a confirmed outcome is retired
 * (`outcome retire`), which asks for its support to be relinked first.
 */
// governs: B-227ff758
define("outcome reject", (context) => {
  const outcomeId = resolveOutcomeId(context, required(context.flags, "outcome"));
  const reason = boundedText(required(context.flags, "reason"), "reason", LINK_REASON_MINIMUM, 2000);
  const approver = humanApproval(context, "outcome reject");
  decidingOutcomes(context.workspace);
  const outcome = loadCatalogRecord(context, "outcome", outcomeId);
  if (outcome.status !== "proposed") {
    fail("outcome_not_proposed", `${outcomeId} is ${outcome.status}; only a proposal is rejected (a confirmed outcome is retired with outcome retire)`, {
      outcome_id: outcomeId, status: outcome.status,
    });
  }
  const behaviors = readableBehaviors(context.workspace);
  if (behaviors.unreadable.length || behaviors.misnamed.length) {
    const broken = behaviors.unreadable.map((id) => behaviorReadFailure(context.workspace, id)).filter(Boolean).concat(behaviors.misnamed);
    fail("unreadable_state", "the behavior catalog has unreadable records; rejecting an outcome must see every behavior that links it", { unreadable_behaviors: broken });
  }
  const relinked = [];
  const unlinked = [];
  for (const record of behaviors.records) {
    if (record.status !== "active" || !behaviorLink(record).ids.includes(outcomeId)) continue;
    const { supports, plumbing, ...rest } = record;
    const remaining = (supports || []).filter((id) => id !== outcomeId);
    const next = { ...rest, ...(remaining.length ? { supports: remaining } : {}), updated_at: context.now };
    if (!remaining.length) unlinked.push(record.id);
    relinked.push(validBehavior(context, next, "unlinked"));
  }
  const rejected = validCatalogRecord(context, "outcome.schema.json", {
    ...outcome, status: "retired", updated_at: context.now,
    // Every behavior that lost this link, not only those left with none: a
    // later rejection of its other outcome can strand it, and acceptance
    // re-checks each against the catalog as it then stands.
    retired: { reason, at: context.now, ...(relinked.length ? { unlinked_behaviors: relinked.map((record) => record.id).sort() } : {}) },
    approvals: [...outcome.approvals, { action: "reject", approved_by: approver, at: context.now }],
    history: [...outcome.history, { at: context.now, actor: context.actor, action: "reject", reason, approved_by: approver }],
  }, "outcome");
  const entries = [
    ...relinked.map((record) => ({ path: paths.behavior(context.workspace, record.id), text: behaviorText(record) })),
    { path: paths.outcome(context.workspace, outcomeId), text: outcomeText(rejected) },
  ];
  return commitCatalog(context, "outcome reject", entries, {
    outcome_id: outcomeId,
    changes: [...relinked.map((record) => `~behavior ${record.id} -${outcomeId}${unlinked.includes(record.id) ? " (now unlinked)" : ""}`), `~outcome ${outcomeId} proposed -> retired (rejected)`],
    ...(relinked.length ? { unlinked_behaviors: relinked.map((record) => record.id).sort() } : {}),
    ...(unlinked.length ? { now_unlinked: unlinked } : {}),
    outcome: rejected,
  });
});

/**
 * Rewrites the statement and/or the area; the id never changes. A proposed
 * outcome is the proposer's to reword; a confirmed one says what a person
 * agreed the product does, so changing it needs that person's name.
 */
// governs: B-d27634fd
define("outcome amend", (context) => {
  const outcomeId = resolveOutcomeId(context, required(context.flags, "outcome"));
  const statementGiven = optionalValue(context.flags, "statement");
  const areaGiven = optionalValue(context.flags, "area");
  const goalGiven = optionalValue(context.flags, "goal");
  const goalId = goalGiven === null ? null : resolveGoal(context, String(goalGiven));
  if (statementGiven === null && areaGiven === null) fail("no_change", "outcome amend requires --statement or --area", { outcome_id: outcomeId });
  const outcome = loadCatalogRecord(context, "outcome", outcomeId);
  if (outcome.status === "retired") fail("outcome_retired", `${outcomeId} is retired; its statement records what the product used to do`, { outcome_id: outcomeId });
  const approverNamed = one(context.flags, "approved-by", null) !== null;
  const approver = outcome.status === "confirmed" || approverNamed ? humanApproval(context, "outcome amend on a confirmed outcome") : null;
  const statement = statementGiven === null ? outcome.statement : boundedText(statementGiven, "statement", 10, 400);
  const areaId = areaGiven === null ? outcome.area_id : resolveAreaId(context, areaGiven);
  if (statement === outcome.statement && areaId === outcome.area_id) fail("no_change", `${outcomeId} already reads that way`, { outcome_id: outcomeId });
  if (areaId !== outcome.area_id) confirmedArea(context, areaId);
  const history = [...outcome.history];
  const changes = [];
  if (statement !== outcome.statement) {
    history.push({ at: context.now, actor: context.actor, action: "amend", from: outcome.statement, to: statement, ...(approver ? { approved_by: approver } : {}), ...(goalId ? { goal_id: goalId } : {}) });
    changes.push(`~outcome ${outcomeId} statement amended`);
  }
  if (areaId !== outcome.area_id) {
    history.push({ at: context.now, actor: context.actor, action: "amend", from: outcome.area_id, to: areaId, ...(approver ? { approved_by: approver } : {}), ...(goalId ? { goal_id: goalId } : {}) });
    changes.push(`~outcome ${outcomeId} area ${outcome.area_id} -> ${areaId}`);
  }
  const amended = validCatalogRecord(context, "outcome.schema.json", {
    ...outcome, statement, area_id: areaId, updated_at: context.now, history,
    amended_by: goalId && !outcome.amended_by.includes(goalId) ? [...outcome.amended_by, goalId] : outcome.amended_by,
    approvals: approver ? [...outcome.approvals, { action: "amend", approved_by: approver, at: context.now }] : outcome.approvals,
  }, "outcome");
  return commitCatalog(context, "outcome amend", [{ path: paths.outcome(context.workspace, outcomeId), text: outcomeText(amended) }], {
    outcome_id: outcomeId, changes, outcome: amended,
  });
});

/** In-flight goals whose `outcomes` name the outcome. */
// governs: B-d27634fd
function inFlightGoalsNaming(context, outcomeId) {
  const naming = [];
  for (const goalId of listGoals(context.workspace)) {
    const goal = readJson(paths.goal(context.workspace, goalId));
    if (GOAL_TERMINAL.includes(goal.status)) continue;
    if ((goal.outcomes || []).includes(outcomeId)) naming.push(goalId);
  }
  return naming;
}

/**
 * Retiring says the product no longer does this. Every active behavior that
 * supports or protects the outcome must be relinked first, or `--reassign-to`
 * rewrites each link to the replacement in the same transaction. A person
 * approves it — except that an agent may withdraw its own still-proposed
 * outcome when no behavior and no goal links it.
 */
// governs: B-d27634fd
define("outcome retire", (context) => {
  const outcomeId = resolveOutcomeId(context, required(context.flags, "outcome"));
  const reason = boundedText(required(context.flags, "reason"), "reason", LINK_REASON_MINIMUM, 2000);
  const supersededGiven = optionalValue(context.flags, "superseded-by");
  const reassignGiven = optionalValue(context.flags, "reassign-to");
  const { outcomes } = decidingOutcomes(context.workspace);
  const outcome = outcomes.find((record) => record.id === outcomeId);
  if (outcome.status === "retired") fail("already_in_status", `${outcomeId} is already retired`, { outcome_id: outcomeId, status: outcome.status });
  const replacement = (given, flag) => {
    if (given === null) return null;
    const id = linkableOutcome(context, String(given));
    if (id === outcomeId) fail("invalid_value", `${flag} names the outcome being retired`, { flag });
    return id;
  };
  const supersededBy = replacement(supersededGiven, "--superseded-by");
  const reassignTo = replacement(reassignGiven, "--reassign-to");
  const behaviors = readableBehaviors(context.workspace);
  if (behaviors.unreadable.length || behaviors.misnamed.length) {
    const broken = behaviors.unreadable.map((id) => behaviorReadFailure(context.workspace, id)).filter(Boolean).concat(behaviors.misnamed);
    fail("unreadable_state", "the behavior catalog has unreadable records; retiring an outcome must see every behavior that links it", { unreadable_behaviors: broken });
  }
  const support = outcomeSupport(behaviors.records, outcomeId);
  const linking = [...support.supporting, ...support.plumbing];
  const goals = inFlightGoalsNaming(context, outcomeId);
  const approverNamed = one(context.flags, "approved-by", null) !== null;
  const ownProposal = outcome.status === "proposed" && outcome.proposed_by.actor === context.actor && !linking.length && !goals.length;
  const approver = ownProposal && !approverNamed ? null : humanApproval(context, "outcome retire");
  if (goals.length) {
    fail("outcome_linked_by_open_goal", `${outcomeId} is named by in-flight goals: ${goals.join(", ")}`, { outcome_id: outcomeId, goals });
  }
  if (linking.length && !reassignTo) {
    fail("outcome_has_support", `${linking.length} active behavior(s) link ${outcomeId}; relink them first or pass --reassign-to`, { outcome_id: outcomeId, behaviors: linking });
  }
  const relinked = reassignTo
    ? behaviors.records.filter((record) => linking.includes(record.id)).map((record) => validBehavior(context, { ...relinkBehavior(record, outcomeId, reassignTo), updated_at: context.now }, "relinked"))
    : [];
  const retired = validCatalogRecord(context, "outcome.schema.json", {
    ...outcome, status: "retired", updated_at: context.now,
    retired: { reason, ...(supersededBy ? { superseded_by: supersededBy } : {}), at: context.now },
    approvals: approver ? [...outcome.approvals, { action: "retire", approved_by: approver, at: context.now }] : outcome.approvals,
    history: [...outcome.history, { at: context.now, actor: context.actor, action: "retire", reason, ...(approver ? { approved_by: approver } : {}) }],
  }, "outcome");
  const entries = [
    ...relinked.map((record) => ({ path: paths.behavior(context.workspace, record.id), text: behaviorText(record) })),
    { path: paths.outcome(context.workspace, outcomeId), text: outcomeText(retired) },
  ];
  return commitCatalog(context, "outcome retire", entries, {
    outcome_id: outcomeId,
    changes: [...relinked.map((record) => `~behavior ${record.id} ${outcomeId} -> ${reassignTo}`), `~outcome ${outcomeId} ${outcome.status} -> retired`],
    relinked: relinked.map((record) => record.id), outcome: retired,
  });
});

// governs: B-67b1770b
define("outcome show", (context) => {
  const outcomeId = resolveOutcomeId(context, required(context.flags, "outcome"));
  const outcome = loadCatalogRecord(context, "outcome", outcomeId);
  const areaPath = paths.area(context.workspace, outcome.area_id);
  const area = existsSync(areaPath) ? loadCatalogRecord(context, "area", outcome.area_id) : null;
  const behaviors = readableBehaviors(context.workspace);
  const byId = new Map(behaviors.records.map((record) => [record.id, record]));
  const support = outcomeSupport(behaviors.records, outcomeId);
  return {
    ok: true, command: "outcome show", outcome,
    area: area ? { id: area.id, name: area.name, status: area.status } : null,
    supporting: support.supporting.map((id) => ({ id, first_line: firstLine(byId.get(id).statement) })),
    plumbing: support.plumbing.map((id) => ({ id, first_line: firstLine(byId.get(id).statement), reason: byId.get(id).plumbing.reason })),
    goals: { source: outcome.source.goal_ids, in_flight: inFlightGoalsNaming(context, outcomeId) },
    ...(outcome.seed_label ? { seed_label: outcome.seed_label } : {}),
    ...(behaviors.unreadable.length ? { unreadable_behaviors: behaviors.unreadable.map((id) => behaviorReadFailure(context.workspace, id)).filter(Boolean) } : {}),
  };
});

// governs: B-67b1770b
define("outcomes", (context) => {
  const areaGiven = optionalValue(context.flags, "area");
  const areaId = areaGiven === null ? null : resolveAreaId(context, areaGiven);
  const goalGiven = optionalValue(context.flags, "goal");
  const goalId = goalGiven === null ? null : resolveGoal(context, String(goalGiven));
  const statusGiven = optionalValue(context.flags, "status");
  const status = statusGiven === null ? null : oneOf(String(statusGiven), ["proposed", "confirmed", "retired"], "--status");
  const history = bool(context.flags, "history");
  const outcomes = readableOutcomes(context.workspace);
  const areas = readableAreas(context.workspace);
  const behaviors = readableBehaviors(context.workspace);
  const goalNames = goalId ? new Set(readJson(paths.goal(context.workspace, goalId)).outcomes || []) : null;
  const rows = outcomes.records
    .filter((outcome) => (status ? outcome.status === status : history || outcome.status !== "retired"))
    .filter((outcome) => !areaId || outcome.area_id === areaId)
    // --goal: the outcomes that goal names plus those it proposed or sourced.
    .filter((outcome) => !goalId || goalNames.has(outcome.id) || outcome.proposed_by.goal_id === goalId || outcome.source.goal_ids.includes(goalId))
    .map((outcome) => {
      const support = outcomeSupport(behaviors.records, outcome.id);
      return {
        id: outcome.id, statement: outcome.statement, area_id: outcome.area_id, status: outcome.status, kind: outcome.kind,
        supports: support.supporting.length, plumbing: support.plumbing.length, goals: outcome.source.goal_ids,
      };
    });
  const areaById = new Map(areas.records.map((area) => [area.id, area]));
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.area_id)) grouped.set(row.area_id, []);
    grouped.get(row.area_id).push(row);
  }
  const byArea = [...grouped.entries()].map(([id, list]) => ({
    area_id: id, name: areaById.get(id)?.name || null, status: areaById.get(id)?.status || null,
    outcomes: list.sort((a, b) => a.statement.localeCompare(b.statement)),
  })).sort((a, b) => String(a.name ?? a.area_id).localeCompare(String(b.name ?? b.area_id)));
  return {
    ok: true, command: "outcomes", count: rows.length, areas: byArea,
    ...(outcomes.unreadable.length ? { unreadable_outcomes: outcomes.unreadable } : {}),
    ...(areas.unreadable.length ? { unreadable_areas: areas.unreadable } : {}),
  };
});

/**
 * The seed file, read and checked beyond its schema: labels resolve within
 * the file, every link names an existing active behavior once, and each link
 * carries exactly one of supports, plumbing or retire.
 */
// governs: B-5c75299e
function readSeedFile(context, given) {
  const path = isAbsolute(String(given)) ? String(given) : join(context.workspace, String(given));
  let seed;
  try {
    seed = JSON.parse(readText(path));
  } catch (error) {
    fail("seed_invalid", `cannot read the seed file ${given}: ${error.message}`, { path: String(given), errors: [error.message] });
  }
  const errors = validateAgainst(context.processRoot, "outcome-seed.schema.json", seed, "seed");
  // The file rules below walk the shape the schema promises, so a file that
  // fails the schema refuses here, before anything dereferences it.
  if (errors.length) fail("seed_invalid", `the seed file ${given} does not conform: ${errors[0]}`, { path: String(given), errors });
  const areaKeys = new Map();
  const slugs = new Set();
  for (const area of seed.areas || []) {
    if (areaKeys.has(area.key)) errors.push(`seed.areas: key ${area.key} is defined twice`);
    // The slug names the file; two keys sharing one would write one record.
    if (slugs.has(area.slug)) errors.push(`seed.areas: slug ${area.slug} is used twice`);
    areaKeys.set(area.key, area);
    slugs.add(area.slug);
  }
  const labels = new Map();
  for (const outcome of seed.outcomes || []) {
    if (labels.has(outcome.label)) errors.push(`seed.outcomes: label ${outcome.label} is defined twice`);
    labels.set(outcome.label, outcome);
    if (!areaKeys.has(outcome.area)) errors.push(`seed.outcomes ${outcome.label}: area ${outcome.area} is not a seed area key`);
    if (outcome.kind === "standing" && (outcome.sources?.goal_ids || []).length) errors.push(`seed.outcomes ${outcome.label}: a standing outcome names no source goal`);
  }
  const seen = new Set();
  for (const link of seed.links || []) {
    const forms = ["supports", "plumbing", "retire"].filter((key) => link[key] !== undefined);
    if (forms.length !== 1) errors.push(`seed.links ${link.behavior}: exactly one of supports, plumbing or retire (got ${forms.join(", ") || "none"})`);
    if (seen.has(link.behavior)) errors.push(`seed.links ${link.behavior}: linked twice`);
    seen.add(link.behavior);
  }
  if (errors.length) fail("seed_invalid", `the seed file ${given} does not conform: ${errors[0]}`, { path: String(given), errors });
  const unknownLabels = (seed.links || []).flatMap((link) => [...(link.supports || []), ...(link.plumbing ? [link.plumbing.protects] : [])])
    .filter((label) => !labels.has(label));
  if (unknownLabels.length) {
    fail("seed_label_unknown", `the seed links name outcome labels the file does not define: ${[...new Set(unknownLabels)].join(", ")}`, { labels: [...new Set(unknownLabels)] });
  }
  return { seed, areaKeys, labels };
}

/**
 * The one-time seeding of a repository's outcome catalog from a reviewed
 * study (plan §8). A dry run reports what would be written — areas, outcome
 * ids minted from the file's own `created_at` and `actor` so every branch
 * mints the same ones, links per class, active behaviors the file does not
 * mention, the proposed retirements, and the plumbing share per area — and
 * refuses nothing about completeness, because it is the review document.
 * Applying needs a person's name and a file that mentions every active
 * behavior; it writes every area and outcome confirmed and every link in one
 * transaction. Retirements are never applied here: each goes through
 * `behavior remove --approved-by` so a person approves it by name.
 */
// governs: B-5c75299e
define("outcome seed", (context) => {
  const from = String(required(context.flags, "from"));
  const approver = humanApproval(context, "outcome seed");
  const { seed, areaKeys, labels } = readSeedFile(context, from);
  const { outcomes: existingOutcomes } = decidingOutcomes(context.workspace);
  const applied = existingOutcomes.find((outcome) => outcome.seed && outcome.seed.repository === seed.repository && outcome.seed.study === seed.study);
  if (applied) {
    fail("seed_already_applied", `outcomes seeded from ${seed.repository} / ${seed.study} already exist (${applied.id}, ${applied.seed_label})`, { outcome_id: applied.id, repository: seed.repository, study: seed.study });
  }
  const catalog = readableBehaviors(context.workspace);
  if (catalog.unreadable.length || catalog.misnamed.length) {
    const broken = catalog.unreadable.map((id) => behaviorReadFailure(context.workspace, id)).filter(Boolean).concat(catalog.misnamed);
    fail("unreadable_state", "the behavior catalog has unreadable records; a seed must see every behavior", { unreadable_behaviors: broken });
  }
  const behaviorsById = new Map(catalog.records.map((record) => [record.id, record]));
  for (const link of seed.links) {
    const record = behaviorsById.get(link.behavior);
    if (!record) fail("seed_unknown_behavior", `the seed links ${link.behavior}, which is not in the catalog`, { behavior_id: link.behavior });
    if (record.status !== "active") fail("seed_behavior_retired", `the seed links ${link.behavior}, which is retired`, { behavior_id: link.behavior });
  }

  // Areas: minted from the slug, confirmed by this approval. An area that
  // already exists under that id is confirmed in place rather than duplicated.
  const areaIdByKey = new Map();
  const areaRecords = [];
  for (const area of seed.areas) {
    const areaId = `AREA-${area.slug}`;
    areaIdByKey.set(area.key, areaId);
    const path = paths.area(context.workspace, areaId);
    const current = existsSync(path) ? loadCatalogRecord(context, "area", areaId) : null;
    if (current && current.status === "merged") {
      fail("seed_invalid", `seed area ${area.key} maps to ${areaId}, which was merged into ${current.merged_into}`, { area_id: areaId, errors: [`${areaId} is merged`] });
    }
    // An area already confirmed keeps its status but still records that this
    // seed's approval covers it, like every area and outcome the seed writes.
    const base = current || {
      schema_version: "1.0", id: areaId, name: area.name, description: area.description || "", status: "proposed",
      approvals: [], history: [], created_at: seed.created_at, updated_at: seed.created_at,
    };
    areaRecords.push({
      key: area.key, existing: Boolean(current), write: true, was: current ? current.status : null,
      record: validCatalogRecord(context, "area.schema.json", {
        ...base, status: "confirmed", updated_at: context.now,
        approvals: [...base.approvals, { action: "seed", approved_by: approver, at: context.now }],
        history: [...base.history, { at: context.now, actor: context.actor, action: "seed", approved_by: approver }],
      }, "area"),
    });
  }

  // Outcomes: each id from the seed file's own instant and actor.
  const idByLabel = new Map();
  const outcomeRecords = [];
  for (const entry of seed.outcomes) {
    const statement = entry.statement.trim();
    const outcomeId = outcomeIdFor(statement, seed.created_at, seed.actor);
    if (existsSync(paths.outcome(context.workspace, outcomeId)) || outcomeRecords.some((record) => record.id === outcomeId)) {
      fail("duplicate_outcome", `seed outcome ${entry.label} mints ${outcomeId}, which already exists`, { outcome_id: outcomeId, label: entry.label });
    }
    idByLabel.set(entry.label, outcomeId);
    outcomeRecords.push(validCatalogRecord(context, "outcome.schema.json", {
      schema_version: "1.0", id: outcomeId, statement, area_id: areaIdByKey.get(entry.area), status: "confirmed", kind: entry.kind,
      source: { goal_ids: entry.sources?.goal_ids || [], idea_ids: entry.sources?.idea_ids || [], plans: entry.sources?.plans || [] },
      seed_label: entry.label, seed: { repository: seed.repository, study: seed.study },
      proposed_by: { actor: seed.actor, goal_id: null, at: seed.created_at },
      amended_by: [],
      approvals: [{ action: "seed", approved_by: approver, at: context.now }],
      history: [{ at: context.now, actor: context.actor, action: "seed", approved_by: approver }],
      created_at: seed.created_at, updated_at: context.now,
    }, "outcome"));
  }

  // Links: the deprecated group stays on disk untouched.
  const linked = [];
  const proposedRetirements = [];
  const counts = { supports: 0, plumbing: 0, retire: 0 };
  const share = new Map();
  // A behavior counts once per area, even when it supports two outcomes there.
  const tally = (outcomeId, kind, behaviorId) => {
    const areaId = outcomeRecords.find((record) => record.id === outcomeId).area_id;
    if (!share.has(areaId)) share.set(areaId, { supporting: new Set(), plumbing: new Set() });
    share.get(areaId)[kind].add(behaviorId);
  };
  for (const link of seed.links) {
    const record = behaviorsById.get(link.behavior);
    if (link.retire !== undefined) {
      counts.retire += 1;
      proposedRetirements.push({ behavior_id: link.behavior, reason: link.retire });
      continue;
    }
    const kind = link.supports ? "supports" : "plumbing";
    counts[kind] += 1;
    const fields = link.supports
      ? { supports: [...new Set(link.supports.map((label) => idByLabel.get(label)))] }
      : { plumbing: { protects: idByLabel.get(link.plumbing.protects), reason: link.plumbing.reason.trim() } };
    for (const outcomeId of link.supports ? fields.supports : [fields.plumbing.protects]) {
      tally(outcomeId, link.supports ? "supporting" : "plumbing", link.behavior);
    }
    const before = behaviorLink(record).kind;
    const next = { ...record, updated_at: context.now };
    delete next.supports;
    delete next.plumbing;
    Object.assign(next, fields);
    if (before && before !== kind) {
      next.reclassified = [...(record.reclassified || []), {
        at: context.now, actor: context.actor, from: before, to: kind,
        ...(kind === "plumbing" ? { reason: `outcome seed: ${fields.plumbing.reason}` } : {}),
      }];
    }
    linked.push(validBehavior(context, next, "seeded"));
  }
  const mentioned = new Set(seed.links.map((link) => link.behavior));
  const unassigned = catalog.records.filter((record) => record.status === "active" && !mentioned.has(record.id)).map((record) => record.id).sort();
  const plumbingShare = [...share.entries()].map(([areaId, sets]) => {
    const supporting = sets.supporting.size;
    const plumbing = sets.plumbing.size;
    return { area_id: areaId, supporting, plumbing, plumbing_share: plumbingShareOf(plumbing, supporting + plumbing) };
  }).sort((a, b) => a.area_id.localeCompare(b.area_id));

  const report = {
    repository: seed.repository, study: seed.study,
    areas: areaRecords.map(({ key, record, existing }) => ({ key, area_id: record.id, name: record.name, ...(existing ? { existing: true } : {}) })),
    outcomes: seed.outcomes.map((entry) => ({ label: entry.label, outcome_id: idByLabel.get(entry.label), area_id: areaIdByKey.get(entry.area), kind: entry.kind, statement: entry.statement.trim() })),
    links: counts,
    unassigned,
    proposed_retirements: proposedRetirements,
    plumbing_share: plumbingShare,
  };
  if (!context.dryRun && unassigned.length) {
    fail("seed_incomplete", `${unassigned.length} active behavior(s) are not mentioned by the seed file; every active behavior is linked or proposed for retirement before the seed applies`, { unassigned });
  }
  const entries = [
    ...areaRecords.filter((area) => area.write).map(({ record }) => ({ path: paths.area(context.workspace, record.id), text: areaText(record) })),
    ...outcomeRecords.map((record) => ({ path: paths.outcome(context.workspace, record.id), text: outcomeText(record) })),
    ...linked.map((record) => ({ path: paths.behavior(context.workspace, record.id), text: behaviorText(record) })),
  ];
  const changes = [
    ...areaRecords.filter((area) => area.write).map(({ record, existing }) => `${existing ? "~" : "+"}area ${record.id} (confirmed, seed approval)`),
    ...outcomeRecords.map((record) => `+outcome ${record.id} (confirmed) ${record.seed_label}`),
    ...linked.map((record) => `~behavior ${record.id} ${record.supports ? `supports ${record.supports.join(", ")}` : `plumbing protects ${record.plumbing.protects}`}`),
  ];
  const result = commitCatalog(context, "outcome seed", entries, { changes, ...report, ...(context.dryRun ? {} : { approved_by: approver }) });
  return { ...result, render: renderSeedReport(result, labels, controllerReferences(context.workspace, { extraRecords: responseRecords(result) })) };
});

/** The dry run as a person reads it: the review document for the seed. */
// governs: B-5c75299e
// governs: B-1d2d9ff1
function renderSeedReport(result, labels, ref) {
  const lines = [`outcome seed ${result.dry_run ? "(dry run — nothing written)" : "applied"}: ${result.repository} / ${result.study}`, ""];
  const byArea = new Map();
  for (const outcome of result.outcomes) {
    if (!byArea.has(outcome.area_id)) byArea.set(outcome.area_id, []);
    byArea.get(outcome.area_id).push(outcome);
  }
  for (const area of result.areas) {
    lines.push(`${literal(area.name)} (${area.area_id})${area.existing ? " (exists)" : ""}`);
    for (const outcome of byArea.get(area.area_id) || []) {
      lines.push(`  ${literal(outcome.statement)} (${outcome.outcome_id}) [${outcome.label}${labels.get(outcome.label)?.kind === "standing" ? ", standing" : ""}]`);
    }
  }
  lines.push("", `Links: ${result.links.supports} supporting, ${result.links.plumbing} plumbing, ${result.links.retire} proposed for retirement`);
  for (const row of result.plumbing_share) lines.push(`  ${ref(row.area_id)}: ${row.supporting} supporting, ${row.plumbing} plumbing (${Math.round(row.plumbing_share * 100)}%)`);
  lines.push("", result.unassigned.length ? `Unassigned active behaviors (${result.unassigned.length}): ${result.unassigned.map(id => ref(id)).join(", ")}` : "Unassigned active behaviors: none");
  if (result.proposed_retirements.length) {
    lines.push("", "Proposed retirements (each needs behavior remove --approved-by):");
    for (const row of result.proposed_retirements) lines.push(`  ${ref(row.behavior_id)} — ${literal(row.reason)}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Reconcile a git merge-conflicted outcome file. Auto-merges strictly additive
 * provenance and history arrays when substantive fields agree; substantive divergence
 * refuses `outcome_history_forked` without `--select-from` and requires human `--approved-by`.
 */
// governs: B-2d94f13b
define("outcome reconcile", (context) => {
  const outcomeId = resolveOutcomeId(context, required(context.flags, "outcome"));
  const selectFrom = optionalValue(context.flags, "select-from");
  const approvedRaw = one(context.flags, "approved-by", null);
  const dryRunExcused = approvalExcusedByDryRun(context) ? DRY_RUN_APPROVER : null;
  const plan = planRecordReconcile(context, {
    kind: "outcome",
    targetId: outcomeId,
    selectFrom,
    approvedRaw,
    dryRunExcused,
  });

  if (plan.status === "not_needed") {
    fail("outcome_reconcile_not_needed", `${outcomeId} has no git conflict markers`, {
      outcome_id: outcomeId,
      path: plan.path,
    });
  }
  if (plan.status === "forked") {
    fail("outcome_history_forked", `${outcomeId} diverged substantively on ${plan.conflictingFields.join(", ")}; pass --select-from ours|theirs|LABEL and --approved-by WHO`, {
      outcome_id: outcomeId,
      path: plan.path,
      conflicting_fields: plan.conflictingFields,
      sides: plan.sides,
    });
  }

  const changes = [`~outcome ${outcomeId} reconciled (${plan.status} via ${plan.selectedSide})`];
  return commitCatalog(context, "outcome reconcile", [{ path: paths.outcome(context.workspace, outcomeId), text: outcomeText(plan.record) }], {
    ...recordReconcilePayload("outcome", outcomeId, plan, changes),
    outcome: plan.record,
  });
});
