// Process designer: Rodney Willis
// Idea capture, refinement, renaming, pressure-testing, disposition,
// conversion, and migration commands.
import { join } from "node:path";
import { IDEA_TAG_PATTERN, ideaPortfolioItem, ideaShapeErrors, ideaTags, listIdeas, validateIdea } from "../lib/audit.mjs";
import { existsSync, fail, hasSlug, mintId, nextEventId, paths, posixRelative, readJson, relative, writeTextAtomic } from "../lib/core.mjs";
import { deleteGrant } from "../lib/grant.mjs";
import { collectIdeaLinks, ideaNeedsShapeMigration, migrateIdeaShape, planIdFor } from "../lib/ideamigration.mjs";
import {
  enableRefStorage, ideaAliases, ideaFilesFromWorkspace, listIdeaIds, listLocalIdeaIds,
  migrateIdeaToRef, readIdea, readIdeas, readIdeaRef, remoteSuccessors, removeIdeaFromFilesystem,
  renameIdea, sameIdeaFiles, sharedStorageMarkerExists, sharedStorageMarkerMatches,
  storageConfig, successorCarries, writeIdea, writeSharedStorageMarker,
} from "../lib/ideastore.mjs";
import { mintUnusedId, requireIdeaList } from "../lib/plan-helpers.mjs";
import { PLAN_TERMINAL, parsePlan, planFiles, readPlan, withMeta, withoutMeta } from "../lib/plans.mjs";
import { parseBand } from "../lib/priority.mjs";
import { assertSafeRemote } from "../lib/refstore.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { IDEA_TRANSITIONS, transitionAllowed } from "../lib/transitions.mjs";
import {
  IdeaTx, bool, commands, define, fields, historyEcho, idName, linkableOutcomeIds,
  many, one, oneOf, operationIdFor, optionalValue, renamedTo, replayCheck,
  required, requiredIdeaId, resolveIdea,
} from "./_runtime.mjs";

/* ideas ----------------------------------------------------------------- */

/**
 * A tag is a label for people. ASCII upper case is lowered and nothing else
 * is transformed; the result must be 1 to 50 characters of a-z and 0-9 with
 * single hyphens between them. Any other value refuses `invalid_value`
 * naming the flag, the value as given, and the rule.
 */
// governs: B-0020eda7
const TAG_RULE = "lowercase letters a-z, digits and single inner hyphens, 1 to 50 characters";

// governs: B-0020eda7
const TAG_LIMIT = 10;

// governs: B-0020eda7, B-7f705dac
function readTags(flags, flag) {
  const tags = [];
  for (const value of many(flags, flag)) {
    const tag = String(value).replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    if (tag.length > 50 || !IDEA_TAG_PATTERN.test(tag)) {
      fail("invalid_value", `--${flag} ${JSON.stringify(value)} is not a tag: use ${TAG_RULE}`, { flag, value, rule: TAG_RULE });
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

// governs: B-0020eda7
function refuseOverTagLimit(count) {
  if (count > TAG_LIMIT) {
    fail("invalid_value", `an idea carries at most ${TAG_LIMIT} tags; this would leave ${count}`, { limit: TAG_LIMIT, would_carry: count });
  }
}

// governs: B-f80ac8e0, B-b42083b5, B-0020eda7
define("idea capture", (context) => {
  const { workspace } = context;
  const title = String(required(context.flags, "title"));
  const known = listIdeas(workspace);
  // a name an idea was renamed from stays taken, so it never names a second idea
  const ideaId = mintUnusedId("IDEA", "idea", context, idName(context.flags, title), [...known, ...Object.keys(ideaAliases(workspace, known))]);
  const now = context.now;
  const signals = many(context.flags, "signal").map((entry, index) => {
    const [statement, reference, strength] = fields(entry, 3);
    return {
      id: `SIG-${String(index + 1).padStart(4, "0")}`,
      statement: statement || fail("invalid_value", "--signal needs 'statement|reference|strength'"),
      reference: reference || "",
      strength: oneOf(strength || "anecdotal", ["anecdotal", "indicative", "strong"], "signal strength"),
    };
  });
  const assumptions = many(context.flags, "assumption").map((entry, index) => {
    const [statement, assessment] = fields(entry, 2);
    return {
      id: `ASM-${String(index + 1).padStart(4, "0")}`,
      statement: statement || fail("invalid_value", "--assumption needs 'statement|assessment'"),
      assessment: oneOf(assessment || "uncertain", ["supported", "uncertain", "contradicted"], "assumption assessment"),
      evidence_refs: [],
    };
  });
  const questions = many(context.flags, "question").map((question, index) => ({
    id: `Q-${String(index + 1).padStart(4, "0")}`, question, status: "open", answer: null,
  }));
  const idea = {
    schema_version: "1.0",
    id: ideaId,
    title,
    status: "open",
    revision: 1,
    need: String(required(context.flags, "need")),
    beneficiaries: many(context.flags, "beneficiary"),
    desired_outcomes: many(context.flags, "outcome"),
    signals,
    assumptions,
    open_questions: questions,
    constraints: many(context.flags, "constraint"),
    risks: many(context.flags, "risk"),
    solution_options: [],
    evaluations: [],
    specifications: [],
    plan_ids: [],
    goal_ids: [],
    source: String(one(context.flags, "source", "unspecified")),
    next_sequences: {
      SIG: signals.length + 1, ASM: assumptions.length + 1, Q: questions.length + 1,
      OPT: 1, EVAL: 1, SPEC: 1, PLAN: 1,
    },
    created_at: now,
    updated_at: now,
  };
  // An idea with no tags omits the field, so no idea ever stores `tags: []`.
  const tags = readTags(context.flags, "tag");
  refuseOverTagLimit(tags.length);
  if (tags.length) idea.tags = tags;
  const errors = validateAgainst(context.processRoot, "idea.schema.json", idea, "idea.json");
  if (errors.length) fail("schema_violation", "the new idea would not conform to the schema", { errors });
  const payload = { title, need: idea.need };
  const operationId = operationIdFor(context, ideaId);
  const event = {
    schema_version: "1.0", id: "EVT-000001", idea_id: ideaId, type: "idea.captured",
    timestamp: now, actor: context.actor, operation_id: operationId, payload,
  };
  const changes = [`+idea ${ideaId} ${title}`];
  if (context.dryRun) return { ok: true, command: "idea capture", idea_id: ideaId, operation_id: operationId, applied: false, dry_run: true, changes, idea };
  writeIdea(workspace, ideaId, { idea, events: [], newEvent: event, base: null }, { actor: context.actor, now });
  return { ok: true, command: "idea capture", idea_id: ideaId, operation_id: operationId, applied: true, changes, idea };
});

// governs: B-1377ab26, B-a8b4b041
// governs: B-aa2dcc0b, B-6beec482
// governs: B-2d40dec6, B-92068e6f
// governs: B-0020eda7
define("idea refine", (context) => {
  const ideaId = requiredIdeaId(context);
  const tx = new IdeaTx(context, ideaId);
  /**
   * Every idea status answers here, not just `open`.
   *
   * An idea that has already emitted a goal stays `open` — the remainder
   * still takes information. `parked` can be reopened, so saying so is
   * actionable. `discarded` cannot, so saying it would be a dead end.
   * `promoted` is not a status; run `idea migrate-shape` on dlc-era files.
   */
  if (tx.idea.status === "discarded") {
    fail("idea_discarded", `${ideaId} was discarded; reopening is not possible`, { idea_id: ideaId, status: tx.idea.status });
  }
  if (tx.idea.status !== "open") {
    fail("idea_not_open", `${ideaId} is ${tx.idea.status}; reopen it before refining`, { idea_id: ideaId, status: tx.idea.status });
  }
  const payload = { added: [], answered: [] };

  // A title is a label, not a claim an evaluation judged: it is set here,
  // beside --need, and never enters MATERIAL below, so it bumps nothing.
  const titleFlag = optionalValue(context.flags, "title");
  if (titleFlag !== null) {
    const title = String(titleFlag).trim();
    if (title.length < 2) fail("invalid_value", "--title needs at least two characters", { flag: "title", value: titleFlag });
    if (title !== tx.idea.title) {
      tx.idea.title = title;
      tx.changes.push(`~idea title -> ${title}`);
      payload.title = title;
    }
  }
  const need = one(context.flags, "need");
  if (need && need !== true) { tx.idea.need = String(need); tx.changes.push("~idea need"); }
  for (const item of many(context.flags, "beneficiary")) { tx.idea.beneficiaries.push(item); tx.changes.push(`+beneficiary ${item}`); }
  // `--outcome` and `--constraint` append. `--clear-outcomes` and
  // `--clear-constraints` replace that list with the values supplied in the
  // same command, empty when none are. A clear that leaves the list identical
  // records nothing, so it does not bump the revision.
  const outcomesGiven = many(context.flags, "outcome");
  const constraintsGiven = many(context.flags, "constraint");
  let outcomesReplaced = false;
  let constraintsReplaced = false;
  if (context.flags.has("clear-outcomes")) {
    const current = tx.idea.desired_outcomes;
    const same = current.length === outcomesGiven.length && current.every((item, index) => item === outcomesGiven[index]);
    if (!same) {
      tx.idea.desired_outcomes = [...outcomesGiven];
      tx.changes.push(outcomesGiven.length ? "~idea desired_outcomes replaced" : "~idea desired_outcomes cleared");
      outcomesReplaced = true;
    }
  } else {
    for (const item of outcomesGiven) { tx.idea.desired_outcomes.push(item); tx.changes.push(`+outcome ${item}`); }
  }
  if (context.flags.has("clear-constraints")) {
    const current = tx.idea.constraints;
    const same = current.length === constraintsGiven.length && current.every((item, index) => item === constraintsGiven[index]);
    if (!same) {
      tx.idea.constraints = [...constraintsGiven];
      tx.changes.push(constraintsGiven.length ? "~idea constraints replaced" : "~idea constraints cleared");
      constraintsReplaced = true;
    }
  } else {
    for (const item of constraintsGiven) { tx.idea.constraints.push(item); tx.changes.push(`+constraint ${item}`); }
  }
  for (const item of many(context.flags, "risk")) { tx.idea.risks.push(item); tx.changes.push(`+risk ${item}`); }
  for (const entry of many(context.flags, "signal")) {
    const [statement, reference, strength] = fields(entry, 3);
    const id = tx.allocate("SIG", tx.idea.signals.map((item) => item.id));
    tx.idea.signals.push({ id, statement, reference: reference || "", strength: oneOf(strength || "anecdotal", ["anecdotal", "indicative", "strong"], "signal strength") });
    tx.changes.push(`+signal ${id}`);
    payload.added.push(id);
  }
  for (const entry of many(context.flags, "assumption")) {
    const [statement, assessment] = fields(entry, 2);
    const id = tx.allocate("ASM", tx.idea.assumptions.map((item) => item.id));
    tx.idea.assumptions.push({ id, statement, assessment: oneOf(assessment || "uncertain", ["supported", "uncertain", "contradicted"], "assumption assessment"), evidence_refs: [] });
    tx.changes.push(`+assumption ${id}`);
    payload.added.push(id);
  }
  for (const entry of many(context.flags, "assess")) {
    const [id, assessment, rationale] = fields(entry, 3);
    const assumption = tx.idea.assumptions.find((item) => item.id === id);
    if (!assumption) fail("unknown_assumption", `no such assumption: ${id}`, { assumption_id: id });
    assumption.assessment = oneOf(assessment, ["supported", "uncertain", "contradicted"], "assumption assessment");
    if (rationale) assumption.evidence_refs = [...new Set([...(assumption.evidence_refs || []), rationale])];
    tx.changes.push(`~assumption ${id} -> ${assessment}`);
  }
  for (const question of many(context.flags, "question")) {
    const id = tx.allocate("Q", tx.idea.open_questions.map((item) => item.id));
    tx.idea.open_questions.push({ id, question, status: "open", answer: null });
    tx.changes.push(`+question ${id}`);
    payload.added.push(id);
  }
  for (const entry of many(context.flags, "answer")) {
    const [id, answer] = fields(entry, 2);
    const question = tx.idea.open_questions.find((item) => item.id === id);
    if (!question) fail("unknown_question", `no such question: ${id}`, { question_id: id });
    if (!answer) fail("missing_argument", `--answer needs '${id}|answer text'`);
    question.status = "answered";
    question.answer = answer;
    tx.changes.push(`~question ${id} answered`);
    payload.answered.push(id);
  }
  for (const entry of many(context.flags, "option")) {
    const [optionTitle, description] = fields(entry, 2);
    const id = tx.allocate("OPT", tx.idea.solution_options.map((item) => item.id));
    tx.idea.solution_options.push({
      id, title: optionTitle, description: description || optionTitle,
      benefits: [], costs: [], risks: [], assessment: "unassessed",
    });
    tx.changes.push(`+option ${id}`);
    payload.added.push(id);
  }
  for (const entry of many(context.flags, "option-assessment")) {
    const [id, assessment] = fields(entry, 2);
    const option = tx.idea.solution_options.find((item) => item.id === id);
    if (!option) fail("unknown_option", `no such option: ${id}`, { option_id: id });
    option.assessment = oneOf(assessment, ["unassessed", "viable", "preferred", "rejected"], "option assessment");
    tx.changes.push(`~option ${id} -> ${assessment}`);
  }
  const priorityFlag = one(context.flags, "priority");
  if (context.flags.has("clear-priority")) {
    if (priorityFlag && priorityFlag !== true) {
      fail("invalid_value", "--clear-priority and --priority say opposite things; supply one", { flag: "priority" });
    }
    if (tx.idea.priority) {
      delete tx.idea.priority;
      tx.changes.push("~idea priority cleared");
    }
  } else if (priorityFlag && priorityFlag !== true) {
    tx.idea.priority = parseBand(priorityFlag);
    tx.changes.push(`~idea priority -> ${tx.idea.priority.band}`);
  }
  // The catalog outcomes the idea would deliver or change (plan §1.6):
  // `--outcome-id` replaces the set, `--clear-outcome-ids` empties it. New
  // outcome statements not yet in the catalog stay on `--outcome`.
  const outcomeIdsGiven = many(context.flags, "outcome-id");
  if (context.flags.has("clear-outcome-ids")) {
    if (outcomeIdsGiven.length) {
      fail("invalid_value", "--clear-outcome-ids and --outcome-id say opposite things; supply one", { flag: "outcome-id" });
    }
    if ((tx.idea.outcome_ids || []).length) {
      tx.idea.outcome_ids = [];
      tx.changes.push("~idea outcome_ids cleared");
    }
  } else if (outcomeIdsGiven.length) {
    tx.idea.outcome_ids = linkableOutcomeIds(context, outcomeIdsGiven);
    tx.changes.push(`~idea outcome_ids -> ${tx.idea.outcome_ids.join(", ")}`);
  }
  // Tags are labels: they never enter MATERIAL below, so they bump nothing.
  // Every value is checked before the idea changes; a tag already carried
  // adds nothing, and an --untag the idea does not carry is refused so a
  // typo is never taken as done.
  const tagsGiven = readTags(context.flags, "tag");
  const untagsGiven = readTags(context.flags, "untag");
  const contradicted = tagsGiven.find((tag) => untagsGiven.includes(tag));
  if (contradicted) {
    fail("invalid_value", `--tag and --untag both name ${contradicted}; supply one`, { flag: "tag", value: contradicted });
  }
  // A stored tags field that is not the rule's form was written outside the
  // controller; refuse rather than guess which entries were meant.
  if ((tagsGiven.length || untagsGiven.length) && tx.idea.tags !== undefined && ideaTags(tx.idea).length === 0) {
    fail("unreadable_state", `${ideaId} stores a tags field that is not a list of valid tags; repair idea.json first`, { idea_id: ideaId, field: "tags" });
  }
  const carried = ideaTags(tx.idea);
  const notCarried = untagsGiven.find((tag) => !carried.includes(tag));
  if (notCarried) {
    fail("unknown_tag", `${ideaId} does not carry the tag ${notCarried}`, { tag: notCarried, carried });
  }
  const tagsAdded = tagsGiven.filter((tag) => !carried.includes(tag));
  const tags = [...carried.filter((tag) => !untagsGiven.includes(tag)), ...tagsAdded];
  refuseOverTagLimit(tags.length);
  if (tagsAdded.length || untagsGiven.length) {
    if (tags.length) tx.idea.tags = tags;
    else delete tx.idea.tags;
    for (const tag of tagsAdded) tx.changes.push(`+tag ${tag}`);
    for (const tag of untagsGiven) tx.changes.push(`-tag ${tag}`);
    if (tagsAdded.length) payload.tags_added = tagsAdded;
    if (untagsGiven.length) payload.tags_removed = untagsGiven;
  }
  if (!tx.changes.length) fail("no_change", "idea refine requires at least one change");
  /**
   * `idea-refine.md` says the revision increments when the need, outcomes,
   * constraints, risks, or material assumptions change — the things that make an
   * earlier evaluation stale. Bumping for everything meant answering the very
   * question a pressure test raised superseded that pressure test, so the
   * documented path defeated itself one command later than it used to.
   *
   * Questions count: a new open question is a material change to what the idea
   * still has to settle, and `idea evaluate` already bumps for its own.
   */
  const MATERIAL = ["beneficiary", "outcome", "outcome-id", "constraint", "risk", "signal", "assumption", "assess", "question", "option", "option-assessment", "priority"];
  const materialChange = MATERIAL.some((flag) => {
    // Values supplied with a clear are material only when the list changed.
    // An identical replacement must not bump beside a non-material edit.
    if (flag === "outcome" && context.flags.has("clear-outcomes")) return false;
    if (flag === "constraint" && context.flags.has("clear-constraints")) return false;
    return many(context.flags, flag).some((value) => String(value).trim());
  })
    // `need` is single-valued, and a bare `--need` arrives as `true` while an
    // empty one applies nothing — neither is a material change, and bumping for
    // them would supersede a current evaluation over malformed input.
    || Boolean(need && need !== true && String(need).trim())
    || context.flags.has("clear-priority") || context.flags.has("clear-outcome-ids")
    || outcomesReplaced || constraintsReplaced;
  if (materialChange) tx.bumpRevision();
  payload.revision = tx.idea.revision;
  return tx.commit("idea.refined", payload);
});

/**
 * Give an open, unpeeled idea a new identifier: the same month it was
 * captured in, a new slug. The new identifier is written before the old is
 * removed, `idea.renamed` is appended to the unchanged event log, and the old
 * identifier is kept in `former_ids` so every `--idea` naming it still finds
 * this idea. Once a plan or goal points at the idea its identifier is
 * settled; the title stays amendable through `idea refine --title`.
 */
// governs: B-cb76ae55, B-ed7470ab
define("idea rename", (context) => {
  const ideaId = requiredIdeaId(context);
  const tx = new IdeaTx(context, ideaId);
  // An identical rerun of a rename that landed resolves the old name to the
  // new idea, whose last event is this very operation: that is a replay,
  // checked before any refusal could call it no_change.
  const { operationId, replayed } = replayCheck(context, tx.events);
  if (replayed) {
    return {
      ok: true, command: "idea rename", idea_id: ideaId, former_id: tx.events.at(-1)?.payload?.from ?? null,
      operation_id: operationId, applied: false, replayed: true, changes: [],
    };
  }
  if (tx.idea.status !== "open") {
    fail("idea_not_open", `${ideaId} is ${tx.idea.status}; only an open idea can be renamed`, { idea_id: ideaId, status: tx.idea.status });
  }
  for (const field of ["plan_ids", "goal_ids"]) requireIdeaList(tx.idea, ideaId, field);
  if (tx.idea.plan_ids.length || tx.idea.goal_ids.length) {
    fail("idea_peeled", `${ideaId} has plans or goals pointing at it; its identifier is settled (the title can still change with idea refine --title)`, {
      idea_id: ideaId, plan_ids: tx.idea.plan_ids, goal_ids: tx.idea.goal_ids,
    });
  }
  const words = one(context.flags, "slug", null);
  if (words === null || words === true || !hasSlug(words)) {
    fail("invalid_value", `--slug needs words an identifier can be built from, received ${JSON.stringify(words === true ? "" : words)}`, { flag: "slug", value: words });
  }
  const target = mintId("IDEA", tx.idea.created_at, String(words));
  if (target === ideaId) fail("no_change", `${ideaId} is already named ${target}`, { idea_id: ideaId });
  const known = listIdeas(context.workspace);
  const aliases = ideaAliases(context.workspace, known);
  const holder = known.includes(target) ? target : aliases[target];
  // A target that is this idea's own former identifier is a rename back:
  // it leaves former_ids and the current identifier is appended.
  if (holder && holder !== ideaId) {
    fail("duplicate_idea", `${target} is already ${holder === target ? "an idea" : `a former identifier of ${holder}`}; name this one differently`, { idea_id: target, held_by: holder });
  }
  const idea = { ...tx.idea, id: target, former_ids: [...(tx.idea.former_ids || []).filter((formerId) => formerId !== target), ideaId], updated_at: context.now };
  const errors = validateAgainst(context.processRoot, "idea.schema.json", idea, "idea.json");
  if (errors.length) fail("schema_violation", "the renamed idea would not conform to the schema", { errors });
  const event = {
    schema_version: "1.0", id: nextEventId(tx.events), idea_id: target, type: "idea.renamed",
    timestamp: context.now, actor: context.actor, operation_id: operationId, payload: { from: ideaId, to: target },
  };
  const eventErrors = validateAgainst(context.processRoot, "idea-event.schema.json", event, "event");
  if (eventErrors.length) fail("schema_violation", "the event would not conform to the schema", { errors: eventErrors });
  const changes = [`~idea ${ideaId} -> ${target}`];
  const result = { ok: true, command: "idea rename", idea_id: target, former_id: ideaId, operation_id: operationId };
  if (context.dryRun) return { ...result, applied: false, dry_run: true, changes, event };
  renameIdea(context.workspace, ideaId, target, { idea, events: tx.events, newEvent: event, base: tx.base }, { actor: context.actor, now: context.now });
  return { ...result, applied: true, changes, event };
});

// governs: B-28031a31
define("idea evaluate", (context) => {
  const ideaId = requiredIdeaId(context);
  const tx = new IdeaTx(context, ideaId);
  const dimensions = many(context.flags, "dimension").map((entry) => {
    const [name, assessment, rationale] = fields(entry, 3);
    if (!name || !rationale) fail("invalid_value", "--dimension needs 'name|assessment|rationale'");
    return {
      name,
      assessment: oneOf(assessment || "uncertain", ["supported", "uncertain", "contradicted"], "dimension assessment"),
      rationale,
      references: [],
    };
  });
  if (!dimensions.length) fail("missing_argument", "an evaluation needs at least one --dimension");
  const id = tx.allocate("EVAL", tx.idea.evaluations.map((item) => item.id));
  const evaluation = {
    id,
    idea_revision: tx.idea.revision,
    focus: String(required(context.flags, "focus")),
    dimensions,
    recommendation: oneOf(required(context.flags, "recommendation"), ["continue", "refine", "park", "discard"], "--recommendation"),
    summary: String(required(context.flags, "summary")),
    conducted_at: context.now,
  };
  tx.idea.evaluations.push(evaluation);
  tx.changes.push(`+evaluation ${id}`);
  // A pressure test's open questions live on the idea, the same as one raised by
  // refine, so a later refine can answer it without caring which command asked it.
  const questionsRaised = [];
  for (const question of many(context.flags, "question")) {
    const qid = tx.allocate("Q", tx.idea.open_questions.map((item) => item.id));
    tx.idea.open_questions.push({ id: qid, question, status: "open", answer: null });
    tx.changes.push(`+question ${qid}`);
    questionsRaised.push(qid);
  }
  /**
   * The evaluation is stamped with the revision the idea holds *after* this
   * command's own questions land. Stamping before the bump orphaned it from the
   * portfolio, which counts only evaluations matching the current revision — so
   * a pressure test that recorded questions, exactly as the skill instructs, was
   * discarded from the view it existed to inform and `/ideas` went on
   * recommending a pressure test that had already run.
   *
   * A later `idea refine` that changes the need still supersedes it. That is the
   * filter doing its job: the idea moved on. Orphaning an evaluation with its own
   * questions was not.
   */
  if (questionsRaised.length) {
    tx.bumpRevision();
    evaluation.idea_revision = tx.idea.revision;
  }
  return tx.commit("idea.evaluated", { evaluation_id: id, idea_revision: tx.idea.revision, questions_raised: questionsRaised });
});

// governs: none
define("idea specify", (context) => {
  fail("retired_command", "idea specify is retired; write specifications on the plan with `plan specify`", {
    replacement: "plan specify",
    ...(context.command ? { was: context.command } : {}),
  });
});

// governs: B-5f38df88, B-8aa821e5
const ideaStatusCommand = (to, eventType) => (context) => {
  const ideaId = requiredIdeaId(context);
  const tx = new IdeaTx(context, ideaId);
  const from = tx.idea.status;
  if (from === to) fail("no_change", `${ideaId} is already ${to}`);
  if (!transitionAllowed(IDEA_TRANSITIONS, from, to)) {
    fail("illegal_transition", `${ideaId} cannot move from ${from} to ${to}`, { idea_id: ideaId, from, to, allowed: IDEA_TRANSITIONS[from] || [] });
  }
  tx.idea.status = to;
  tx.changes.push(`~idea ${ideaId} ${from} -> ${to}`);
  const reason = one(context.flags, "reason");
  const result = tx.commit(eventType, { status: to, ...(reason && reason !== true ? { reason: String(reason) } : {}) });
  if (!context.dryRun && result.applied !== false) {
    const disposition = to === "parked" ? "Parked" : to === "discarded" ? "Dropped" : null;
    const notes = applyIdeaDisposition(context, ideaId, disposition, tx.idea.plan_ids || []);
    if (notes.length) result.changes = [...(result.changes || []), ...notes];
  }
  return result;
};

// governs: B-5f38df88
define("idea park", ideaStatusCommand("parked", "idea.parked"));

// governs: B-5f38df88
define("idea discard", ideaStatusCommand("discarded", "idea.discarded"));

// governs: B-5f38df88
define("idea reopen", ideaStatusCommand("open", "idea.reopened"));

/**
 * An idea has two destinations, and the command says which. Going to a plan
 * is the ordinary one: the plan is where an outcome is argued about before
 * anything is committed to, and criteria written over an outcome nobody has
 * worked through measure a guess. Going straight to a goal stays available
 * for the idea whose contract was already clear — it is a shortcut, not a
 * violation, and nothing refuses because a plan is absent.
 */
// governs: B-48db3341, B-5afc877c
define("idea to-plan", (context) => {
  requiredIdeaId(context);
  return { ...commands["plan new"](context), command: "idea to-plan" };
});

// governs: B-412ff7b7, B-4ef1f502, B-788c8b46
define("idea to-goal", (context) => {
  const ideaId = requiredIdeaId(context);
  const tx = new IdeaTx(context, ideaId);
  if (tx.idea.status === "discarded") fail("idea_discarded", `${ideaId} was discarded; reopening is not possible`, { idea_id: ideaId });
  if (tx.idea.status === "parked") fail("idea_parked", `${ideaId} is parked; reopen it before emitting a goal`, { idea_id: ideaId });

  const ideaErrors = validateAgainst(context.processRoot, "idea.schema.json", tx.idea, "idea.json");
  if (ideaErrors.length) {
    fail("schema_violation", "the resulting idea would not conform to the schema", { errors: ideaErrors });
  }

  // The goal is created first; the idea records the ID and stays open so later
  // slices can still be planned. The remainder is the idea. Emitting a goal
  // does not consume it. The idea is validated first so a schema refusal
  // cannot leave an orphan goal; if the idea write then fails, the goal is
  // removed so the command still writes nothing.
  const goalFlags = new Map(context.flags);
  if (!goalFlags.has("title")) goalFlags.set("title", [tx.idea.title]);
  if (!goalFlags.has("outcome")) {
    const outcome = tx.idea.desired_outcomes[0] || tx.idea.need;
    goalFlags.set("outcome", [outcome]);
  }
  goalFlags.set("from-idea", [ideaId]);
  goalFlags.delete("idea");
  const goalContext = { ...context, flags: goalFlags };
  const goalResult = commands["goal start"](goalContext);
  const { events } = readIdea(context.workspace, ideaId);
  return {
    ...goalResult,
    command: "idea.goal-created",
    event: events.at(-1),
    goal: goalResult,
  };
});

// governs: B-f9ceb140
define("idea promote", renamedTo("idea to-goal"));

/**
 * Rewrite idea snapshots written by the previous join layer. `promoted`
 * becomes `open`, `promoted_goal_ids` becomes `goal_ids`, and `plan_ids` is
 * filled from the plan documents that name the idea. Already-v2 ideas are
 * skipped. Goals, behaviors, and plan documents are not touched.
 */
// governs: B-03dc88cd
define("idea migrate-shape", (context) => {
  const { workspace } = context;
  const links = collectIdeaLinks(workspace);
  const ideaIds = listIdeaIds(workspace);
  const migrated = [];
  const skipped = [];
  const pending = [];
  for (const ideaId of ideaIds) {
    const { idea, events, base } = readIdea(workspace, ideaId, { fetch: true });
    if (!ideaNeedsShapeMigration(idea)) {
      skipped.push({ idea_id: ideaId, reason: "already_v2_shape" });
      continue;
    }
    const result = migrateIdeaShape(idea, {
      planIds: [...(links.plans[ideaId] || [])],
      extraGoalIds: [...(links.goals[ideaId] || [])],
    });
    result.idea.updated_at = context.now;
    const errors = ideaShapeErrors(context.processRoot, result.idea, "idea.json");
    if (errors.length) {
      fail("shape_migration_invalid", `${ideaId} would not be a valid v2 idea after migration`, {
        idea_id: ideaId, errors,
      });
    }
    const event = {
      schema_version: "1.0",
      id: nextEventId(events),
      idea_id: ideaId,
      type: "idea.shape-migrated",
      timestamp: context.now,
      actor: context.actor,
      operation_id: operationIdFor(context, events.at(-1)?.id || "EVT-000000"),
      payload: {
        from_status: result.from_status,
        to_status: result.to_status,
        goal_ids: result.idea.goal_ids,
        plan_ids: result.idea.plan_ids,
      },
    };
    const eventErrors = validateAgainst(context.processRoot, "idea-event.schema.json", event, "event");
    if (eventErrors.length) fail("schema_violation", "the event would not conform to the schema", { errors: eventErrors });
    pending.push({ ideaId, idea: result.idea, events, base, event, from_status: result.from_status, to_status: result.to_status });
    migrated.push({
      idea_id: ideaId,
      from_status: result.from_status,
      to_status: result.to_status,
      goal_ids: result.idea.goal_ids,
      plan_ids: result.idea.plan_ids,
    });
  }
  const changes = pending.map((item) => `~idea ${item.ideaId} ${item.from_status} -> ${item.to_status}`);
  if (context.dryRun) {
    return {
      ok: true, command: "idea migrate-shape", applied: false, dry_run: true,
      changes, migrated, skipped, unreadable_plans: links.unreadable_plans,
    };
  }
  for (const item of pending) {
    writeIdea(workspace, item.ideaId, {
      idea: item.idea, events: item.events, newEvent: item.event, base: item.base,
    }, { actor: context.actor, now: context.now });
  }
  return {
    ok: true, command: "idea migrate-shape", applied: pending.length > 0,
    changes, migrated, skipped, unreadable_plans: links.unreadable_plans,
  };
});

/**
 * The `changes` line items `idea migrate-storage` reports for one run.
 * `refCreates` are ideas whose ref genuinely gets written; `refKeeps` are
 * ones already resting on a matching ref, whose only change is their
 * working-tree copy disappearing -- reporting either as `+ref` would claim a
 * write that never happens for `refKeeps`. `local`/`shared` each describe one
 * half of the storage markers: `changed: false` means it is left alone
 * entirely, and `existed` distinguishes a create from a modify for the half
 * that does change.
 */
// governs: B-eb54d7c0
function migrateStorageChanges({ refCreates, refKeeps, renamedKeeps = [], local, shared }) {
  const halfChange = ({ changed, existed }, label) => (changed ? [`${existed ? "~" : "+"}${label}`] : []);
  return [
    ...refCreates.map((id) => `+ref refs/gdd/ideas/${id}`),
    ...refKeeps.map((id) => `-.gdd/ideas/${id} (kept: already matches refs/gdd/ideas/${id})`),
    ...renamedKeeps.map(({ id, successor }) => `-.gdd/ideas/${id} (kept: carried by refs/gdd/ideas/${successor}, renamed from it)`),
    ...halfChange(local, ".gdd/storage.json"),
    ...halfChange(shared, "shared git config gdd.idea-storage.mode/.remote"),
  ];
}

/**
 * A working-tree idea only survives as long as the branch that captured it
 * does; a ref survives independently of every branch, once pushed. This is a
 * one-time move, the same shape as `migrate seal` for legacy AI-DLC state.
 * Every idea's ref is written and confirmed before that idea's working-tree
 * copy is deleted, so a failure partway through is safe to repair by just
 * running the command again — not that the workspace is left exactly as it
 * was: a crash after some working-tree copies are already deleted but
 * before either marker below is written leaves a portfolio-wide read
 * undercounting ideas relative to what either storage mode alone would
 * report, for as long as it takes a clean re-run to reach the markers. An
 * idea whose working copy still matches the ref an earlier, interrupted
 * attempt already wrote is skipped rather than refused; a re-run that
 * instead refuses on a genuine `idea_ref_conflict` -- that same idea, if
 * edited since, or any other genuine mismatch -- or fails writing a newly
 * captured idea, refuses before either marker is written.
 */
// governs: B-03a81eed, B-653a6aac, B-bec84069, B-d7f8b63d, B-eb54d7c0
define("idea migrate-storage", (context) => {
  const { workspace } = context;
  const effective = storageConfig(workspace);

  if (effective.mode === "ref") {
    // Ref mode is effective here, but that alone does not mean there is no
    // idea left to move: this checkout may have inherited it purely from the
    // shared marker a sibling worktree wrote, while its own working tree
    // still holds idea directories nothing has ever migrated -- `listIdeaIds`
    // cannot see them once ref mode is effective, so they would otherwise be
    // stranded on disk with no ref, invisible to every ordinary read
    // (B-53499658, reopened). Find and reconcile those before treating the
    // two storage markers as the only thing left to bring into agreement.
    const remote = assertSafeRemote(String(one(context.flags, "remote", effective.remote || "origin")));
    const localPath = join(workspace, ".gdd/storage.json");
    const localExists = existsSync(localPath);
    const localFile = localExists ? readJson(localPath) : null;
    const localMatches = Boolean(localFile) && localFile.mode === "ref" && localFile.remote === remote;
    const sharedExists = sharedStorageMarkerExists(workspace);
    const sharedMatches = sharedStorageMarkerMatches(workspace, remote);

    const strayIds = listLocalIdeaIds(workspace);
    const conflicts = [];
    const strayPending = [];
    const strayAlready = [];
    const straySuccessors = strayIds.length ? remoteSuccessors(workspace, remote) : {};
    const strayRenamed = [];
    for (const ideaId of strayIds) {
      const remoteState = readIdeaRef(workspace, remote, ideaId);
      const local = ideaFilesFromWorkspace(workspace, ideaId);
      if (!remoteState.commit && straySuccessors[ideaId]) {
        if (successorCarries(local, straySuccessors[ideaId].files)) strayRenamed.push({ id: ideaId, successor: straySuccessors[ideaId].idea_id });
        else conflicts.push(ideaId);
        continue;
      }
      if (!remoteState.commit) { strayPending.push(ideaId); continue; }
      if (!sameIdeaFiles(local, remoteState.files)) { conflicts.push(ideaId); continue; }
      strayAlready.push(ideaId);
    }
    if (conflicts.length) {
      fail("idea_ref_conflict", "an existing idea ref does not match the local idea; refusing to delete the working-tree copy", {
        remote, conflicts,
      });
    }

    if (localMatches && sharedMatches && strayIds.length === 0) {
      return { ok: true, command: "idea migrate-storage", applied: false, already_ref_storage: true, changes: [] };
    }
    const changes = migrateStorageChanges({
      refCreates: strayPending,
      refKeeps: strayAlready,
      renamedKeeps: strayRenamed,
      local: { changed: !localMatches, existed: localExists },
      shared: { changed: !sharedMatches, existed: sharedExists },
    });
    if (context.dryRun) {
      return {
        ok: true, command: "idea migrate-storage", applied: false, dry_run: true, changes,
        moved: strayIds, pending: strayPending, already: strayAlready,
      };
    }
    for (const ideaId of strayPending) {
      migrateIdeaToRef(workspace, ideaId, remote, { actor: context.actor, now: context.now });
    }
    for (const ideaId of strayIds) removeIdeaFromFilesystem(workspace, ideaId);
    if (!localMatches) enableRefStorage(workspace, remote);
    if (!sharedMatches) writeSharedStorageMarker(workspace, remote);
    return {
      ok: true, command: "idea migrate-storage", applied: true, changes,
      moved: strayIds, pending: strayPending, already: strayAlready,
    };
  }

  const remote = assertSafeRemote(String(one(context.flags, "remote", "origin")));
  const ideaIds = listIdeaIds(workspace);
  const conflicts = [];
  const pending = [];
  const already = [];
  const successors = ideaIds.length ? remoteSuccessors(workspace, remote) : {};
  const renamed = [];
  for (const ideaId of ideaIds) {
    const remoteState = readIdeaRef(workspace, remote, ideaId);
    const local = ideaFilesFromWorkspace(workspace, ideaId);
    if (!remoteState.commit && successors[ideaId]) {
      if (successorCarries(local, successors[ideaId].files)) renamed.push({ id: ideaId, successor: successors[ideaId].idea_id });
      else conflicts.push(ideaId);
      continue;
    }
    if (!remoteState.commit) {
      pending.push(ideaId);
      continue;
    }
    if (!sameIdeaFiles(local, remoteState.files)) {
      conflicts.push(ideaId);
      continue;
    }
    already.push(ideaId);
  }
  if (conflicts.length) {
    fail("idea_ref_conflict", "an existing idea ref does not match the local idea; refusing to delete the working-tree copy", {
      remote, conflicts,
    });
  }
  const localPath = join(workspace, ".gdd/storage.json");
  const changes = migrateStorageChanges({
    refCreates: pending,
    refKeeps: already,
    renamedKeeps: renamed,
    local: { changed: true, existed: existsSync(localPath) },
    shared: { changed: true, existed: sharedStorageMarkerExists(workspace) },
  });
  if (context.dryRun) {
    return {
      ok: true, command: "idea migrate-storage", applied: false, dry_run: true,
      changes, moved: ideaIds, pending, already,
    };
  }
  for (const ideaId of pending) {
    migrateIdeaToRef(workspace, ideaId, remote, { actor: context.actor, now: context.now });
  }
  for (const ideaId of ideaIds) removeIdeaFromFilesystem(workspace, ideaId);
  enableRefStorage(workspace, remote);
  writeSharedStorageMarker(workspace, remote);
  return { ok: true, command: "idea migrate-storage", applied: true, changes, moved: ideaIds, pending, already };
});

// governs: B-5f38df88, B-8aa821e5
function applyIdeaDisposition(context, ideaId, disposition, planIds = []) {
  const root = paths.plansRoot(context.workspace);
  const linked = new Set(planIds);
  const notes = [];
  for (const file of planFiles(root)) {
    const path = join(root, file);
    let text;
    let parsed;
    try {
      text = readPlan(root, file);
      parsed = parsePlan(text);
    } catch (error) {
      if (linked.has(planIdFor(file))) {
        notes.push(`!plan ${posixRelative(context.workspace, path)} unreadable (${error.code || error.message}); disposition not written`);
      }
      continue;
    }
    if (parsed.idea !== ideaId) continue;
    if (PLAN_TERMINAL.includes(parsed.status)) continue;
    let next = text;
    if (disposition) {
      if (parsed.disposition === "Dropped") continue;
      next = withMeta(text, "Disposition", disposition);
      if (disposition === "Parked" || disposition === "Dropped") deleteGrant(path);
    } else if (parsed.disposition === "Parked") {
      next = withoutMeta(text, "Disposition");
    } else {
      continue;
    }
    if (next !== text) {
      writeTextAtomic(path, next);
      notes.push(`~plan ${posixRelative(context.workspace, path)} disposition -> ${disposition || "cleared"}`);
    }
  }
  return notes;
}

// governs: B-3a6c9ab7, B-adc57807, B-28031a31, B-7f705dac, B-5ec44923
define("ideas", (context) => {
  const explicit = one(context.flags, "idea");
  const includeHistory = bool(context.flags, "history");
  // Several --tag values match ideas carrying all of them. --idea answers one
  // record rather than a list, so a filter beside it says nothing.
  const tags = readTags(context.flags, "tag");
  if (tags.length && explicit) {
    fail("invalid_value", "--tag filters the idea list; --idea answers one idea, so give one or the other", { flag: "tag", value: tags[0] });
  }
  if (explicit && explicit !== true) {
    return {
      ok: true, command: "ideas",
      ideas: [validateIdea(context.processRoot, context.workspace, resolveIdea(context, explicit))],
      ...historyEcho(context.flags),
    };
  }
  const ideas = readIdeas(context.workspace)
    .map(({ id, read }) => ideaPortfolioItem(context.workspace, id, read))
    .filter((item) => includeHistory || item.lifecycle === "open")
    .filter((item) => tags.every((tag) => item.tags.includes(tag)));
  return { ok: true, command: "ideas", ideas, ...historyEcho(context.flags) };
});

