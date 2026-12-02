// Process designer: Rodney Willis
// Read-only audit, projection, and selection logic.
// This module never writes. Mutations belong to gdd.mjs.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants, lstatSync, readFileSync } from "node:fs";
import { gitProcessEnv } from "./refstore.mjs";
import { committedChangesOutsideBookkeeping, shellQuote } from "./testruns.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BEHAVIOR_ID_PATTERN, existsSync, fail, fingerprint, idPattern, lf, loadEvents,
  paths, posixRelative, readJson, readText, readdirSync, refuseConflictedState, relative, slashPath, stable, walk, withinRoot,
} from "./core.mjs";
import { checkStaticIntegrity } from "./static-integrity.mjs";
import { validateAgainst } from "./schema.mjs";
import { docSurfaceDrift, nestedSurfaces, surfaceDrift, surfaceManifest, surfaceOrphans } from "./surfaces.mjs";
import { PROCESS_DESIGNER_SLUG } from "./attribution.mjs";
import { listIdeaIds, readIdea, readIdeas } from "./ideastore.mjs";
import { parsePlan, planFiles, readPlan } from "./plans.mjs";
import { planIdFor } from "./ideamigration.mjs";
import { narrowBehaviorOverlap, narrowingBase, narrowedFromFields, prefetchBaseVersions } from "./narrowing.mjs";
import { openConflictCounterparts } from "./conflicts.mjs";
import { behaviorLink, readableAreas, readableOutcomes } from "./outcomes.mjs";
import {
  CAPABILITY_ROLE, EDGE_TYPES, FINDING_CLOSED, GOAL_TERMINAL, IDEA_TRANSITIONS,
  IMPLEMENTATION_SETTLED, INVALIDATION_RELATIONS, NODE_STATUSES, NODE_TYPES, WORK_SETTLED, settledDrift,
} from "./transitions.mjs";
// The one list of evidence kinds produced by someone other than the party
// whose claim is being checked. Imported rather than restated: a second copy
// would drift, and the survey's reading of a foreign workspace and this
// workspace's own behavior-evidence audit must mean the same thing by
// "independent". survey.mjs imports nothing from this controller, so the
// dependency runs one way only.
import { INDEPENDENT_EVIDENCE_KINDS } from "./survey.mjs";
import { readTimePriority } from "./priority.mjs";
import { compareInstants, compareTimestamps, readTimestamp } from "./timestamp.mjs";
// governs: none
import { decodeWithoutLoss, differsOnlyByAnchorLines } from "./declarations.mjs";
import { roleAndLadder, resolveRotatedLadder } from "./models.mjs";
import { digestFormOf, listTrackedFiles, readTestPaths, scanTestFile, testPathMatcher } from "./anchors.mjs";
import { isDistributionPath, repoKind } from "./bundle.mjs";
import { readUsageRecords } from "./usage.mjs";
// governs: none
import { certificationRoundFor, pendingAdjudications, certificationReviewState, outstandingReviewErrors, supersedingGoalAssessment } from "./certification-report.mjs";

// governs: B-b53a0244
export const VALIDATORS = [
  "graph_integrity", "work_terminal", "criterion_evidence", "constraint_evidence",
  "blocking_findings", "pending_decisions", "invalidation_closure",
  "preserved_behavior_defects", "preserved_behavior_conflicts", "from_defect_resolution", "retry_exhaustion",
  "independent_review", "certification_required", "trust_boundary",
  "recovery", "accessibility", "deployment", "usage_recorded",
];

// governs: none
const IDEA_ASSESSMENTS = new Set(["supported", "uncertain", "contradicted"]);

/* -------------------------------------------------------------- shape */

// governs: none
export function goalShapeErrors(processRoot, goal, label = "goal") {
  return validateAgainst(processRoot, "goal.schema.json", goal, label);
}

// governs: none
export function graphShapeErrors(processRoot, graph, label = "graph") {
  return validateAgainst(processRoot, "graph.schema.json", graph, label);
}

/** Idea rules the JSON Schema cannot express: cross-references and counters. */
// governs: none
export function ideaSemanticErrors(idea, label = "idea") {
  const errors = [];
  for (const item of idea.open_questions || []) {
    if ((item.status === "open" && item.answer !== null) || (item.status === "answered" && (typeof item.answer !== "string" || !item.answer))) {
      errors.push(`${label}: inconsistent question answer ${item.id}`);
    }
  }
  for (const evaluation of idea.evaluations || []) {
    if (!Number.isInteger(evaluation.idea_revision) || evaluation.idea_revision < 1 || evaluation.idea_revision > idea.revision) {
      errors.push(`${label}: invalid evaluation revision ${evaluation.id}`);
    }
    for (const dimension of evaluation.dimensions || []) {
      if (!IDEA_ASSESSMENTS.has(dimension.assessment)) errors.push(`${label}: invalid dimension assessment ${evaluation.id}`);
    }
  }
  const currentSpecifications = (idea.specifications || []).filter((item) => item.status === "current");
  if (currentSpecifications.length > 1) errors.push(`${label}: more than one current specification`);
  const optionIds = new Set((idea.solution_options || []).map((item) => item.id));
  const questionIds = new Set((idea.open_questions || []).map((item) => item.id));
  const allPlanIds = (idea.specifications || []).flatMap((item) => item.major_work || []).map((item) => item.id);
  if (new Set(allPlanIds).size !== allPlanIds.length) errors.push(`${label}: duplicate plan IDs`);
  for (const specification of idea.specifications || []) {
    if (specification.status === "current" && specification.idea_revision !== idea.revision) {
      errors.push(`${label}: current specification revision differs from idea`);
    }
    if (specification.selected_option_id !== null && specification.selected_option_id !== undefined && !optionIds.has(specification.selected_option_id)) {
      errors.push(`${label}: unknown selected option ${specification.id}`);
    }
    for (const questionId of specification.unresolved_question_ids || []) {
      if (!questionIds.has(questionId)) errors.push(`${label}: unknown specification question ${specification.id}->${questionId}`);
    }
    const planIds = new Set((specification.major_work || []).map((item) => item.id));
    for (const item of specification.major_work || []) {
      for (const dependency of item.depends_on || []) {
        if (!planIds.has(dependency) || dependency === item.id) errors.push(`${label}: invalid plan dependency ${item.id}->${dependency}`);
      }
    }
  }
  const collections = [
    [idea.signals, "signal"], [idea.assumptions, "assumption"], [idea.open_questions, "question"],
    [idea.solution_options, "option"], [idea.evaluations, "evaluation"], [idea.specifications, "specification"],
  ];
  for (const [items = [], kind] of collections) {
    const ids = items.map((item) => item.id);
    if (new Set(ids).size !== ids.length) errors.push(`${label}: duplicate ${kind} IDs`);
  }
  if (!IDEA_TRANSITIONS[idea.status]) errors.push(`${label}: unknown lifecycle ${idea.status}`);
  const sequenceItems = {
    SIG: idea.signals, ASM: idea.assumptions, Q: idea.open_questions, OPT: idea.solution_options,
    EVAL: idea.evaluations, SPEC: idea.specifications,
    PLAN: (idea.specifications || []).flatMap((item) => item.major_work || []),
  };
  for (const [prefix, items = []] of Object.entries(sequenceItems)) {
    const highest = items.reduce((value, item) => Math.max(value, Number(String(item.id || "").split("-")[1]) || 0), 0);
    if (Number.isInteger(idea.next_sequences?.[prefix]) && idea.next_sequences[prefix] <= highest) {
      errors.push(`${label}: next sequence ${prefix} does not exceed existing IDs`);
    }
  }
  return errors;
}

// governs: none
export function ideaShapeErrors(processRoot, idea, label = "idea") {
  return [...validateAgainst(processRoot, "idea.schema.json", idea, label), ...ideaSemanticErrors(idea, label)];
}

/* ------------------------------------------------------------ process */

// governs: B-246674da, B-741b00b7, B-84fc6aea, B-2f2d2596, B-9a76b3c7, B-b04dbc21
export function processErrors(processRoot, installRoot) {
  const errors = [];
  const required = [
    "README.md", "INSTALL.md", "constitution.md", "process-guide.md",
    "gdd.mjs", "lib/core.mjs", "lib/schema.mjs", "lib/transitions.mjs", "lib/audit.mjs",
    "controller/goal-contract.md", "controller/work-graph.md",
    "controller/idea-contract.md", "controller/command-contract.md",
    "controller/state-and-events.md", "controller/selection-policy.md",
    "controller/dashboard-policy.md",
    "controller/human-control-policy.md", "controller/completion-policy.md",
    "controller/model-assignment-policy.md",
    "controller/plan-policy.md",
    "lib/surfaces.mjs", "lib/plans.mjs", "lib/render.mjs", "lib/zip.mjs", "lib/bundle.mjs",
    "lib/ideamigration.mjs", "lib/attribution.mjs",
    "interfaces/instructions.md", "docs/using-gdd.html",
    "manifests/capabilities.json", "manifests/variants.json",
    "controller/file-operation-protocol.md", "validators/catalog.json",
    "schemas/goal.schema.json", "schemas/graph.schema.json",
    "schemas/event.schema.json", "schemas/idea.schema.json",
    "schemas/idea-event.schema.json", "schemas/release.schema.json",
    "schemas/behavior.schema.json", "controller/behavior-policy.md",
  ];
  for (const item of required) if (!existsSync(join(processRoot, item))) errors.push(`process: missing ${item}`);
  for (const path of walk(processRoot)) {
    if (path.endsWith(".py")) errors.push(`process: Python file is not allowed: ${relative(processRoot, path)}`);
    if (/\.(mjs|md|html)$/.test(path)) {
      const head = readText(path).split(/\r?\n/).slice(0, 20).join("\n");
      if (!head.includes(PROCESS_DESIGNER_SLUG)) {
        errors.push(`process: missing designer slug in ${relative(processRoot, path)}`);
      }
    }
    if (path.endsWith(".json")) {
      try { readJson(path); } catch (error) { errors.push(`process: invalid JSON ${relative(processRoot, path)}: ${error.message}`); }
    }
    if (path.endsWith(".md")) {
      const text = readText(path);
      for (const stale of ["migrate_legacy.py", "python3 goal-process-files/tools", "Do not invoke a script", "no state-changing controller executable"]) {
        if (text.includes(stale)) errors.push(`process: stale instruction '${stale}' in ${relative(processRoot, path)}`);
      }
    }
  }
  for (const path of walk(join(processRoot, "examples/goals")).filter((item) => item.endsWith(".json"))) {
    try { errors.push(...goalShapeErrors(processRoot, readJson(path), `example ${relative(processRoot, path)}`)); }
    catch { /* JSON parse error already reported above. */ }
  }
  for (const path of walk(join(processRoot, "examples/ideas")).filter((item) => item.endsWith(".json"))) {
    try { errors.push(...ideaShapeErrors(processRoot, readJson(path), `example ${relative(processRoot, path)}`)); }
    catch { /* JSON parse error already reported above. */ }
  }
  try {
    const ids = readJson(join(processRoot, "validators/catalog.json")).validators.map((item) => item.id);
    if (stable(ids) !== stable(VALIDATORS)) errors.push("process: validator catalog and executable implementations differ");
  } catch { /* missing/invalid is already reported. */ }
  try {
    for (const item of readJson(join(processRoot, "manifests/capabilities.json")).capabilities) {
      if (!Object.hasOwn(CAPABILITY_ROLE, item.id)) errors.push(`process: capability ${item.id} has no role`);
    }
  } catch { /* missing/invalid is already reported. */ }

  // A settled list naming a status its node kinds cannot hold never matches, so
  // the predicate reading it counts one fewer state as finished and says
  // nothing. Checked here beside the other two comparisons that hold the
  // controller's declarations against its executable truth.
  for (const message of settledDrift()) errors.push(`process: ${message}`);

  try {
    const declared = readJson(join(processRoot, "manifests/variants.json")).variants.unified;
    if (stable(declared) !== stable(surfaceManifest())) {
      errors.push("process: manifests/variants.json and the surface table in lib/surfaces.mjs differ");
    }
  } catch { /* missing/invalid is already reported. */ }

  // Client surfaces are generated. A surface that differs from the interface
  // source is a drifted copy, and only one of the two can be the truth.
  if (existsSync(join(processRoot, "interfaces/commands"))) {
    for (const item of surfaceDrift(processRoot, installRoot)) {
      errors.push(`process: surface ${item.path} is ${item.reason}; run \`gdd surfaces build\``);
    }
    for (const item of docSurfaceDrift(processRoot, installRoot)) {
      errors.push(`process: doc surface ${item.path} is ${item.reason}; run \`gdd surfaces build\``);
    }
    for (const path of surfaceOrphans(processRoot, installRoot)) {
      errors.push(`process: surface ${path} has no interface source`);
    }
  }
  // A generated client file inside the process tree ships in the bundle, and
  // the drift comparison above only looks under the install root.
  for (const path of nestedSurfaces(processRoot, installRoot)) {
    errors.push(`process: generated surface ${path} lies inside the process root; delete it`);
  }
  return errors;
}

/* --------------------------------------------------------------- idea */

// governs: B-98945e1a, B-3a6c9ab7
export function validateIdea(processRoot, workspace, ideaId) {
  const { idea, events, errors } = readIdea(workspace, ideaId);
  const resultErrors = [...ideaShapeErrors(processRoot, idea), ...errors];
  if (idea.id !== ideaId) resultErrors.push("idea ID and folder differ");
  const eventIds = events.map((event) => event.id);
  const operationIds = events.map((event) => event.operation_id);
  if (!events.length) resultErrors.push("idea event stream is empty");
  if (new Set(eventIds).size !== eventIds.length) resultErrors.push("duplicate idea event IDs");
  if (new Set(operationIds).size !== operationIds.length) resultErrors.push("duplicate idea operation IDs");
  for (const event of events) {
    const eventErrors = validateAgainst(processRoot, "idea-event.schema.json", event, `event ${event.id}`);
    if (eventErrors.length) resultErrors.push(`invalid idea event ${event.id}`);
    // an event written before a rename keeps the identifier it was written under
    if (event.idea_id !== ideaId && !(Array.isArray(idea.former_ids) && idea.former_ids.includes(event.idea_id))) {
      resultErrors.push(`event ${event.id} has wrong idea ID`);
    }
  }
  return {
    idea_id: ideaId,
    status: idea.status,
    passed: resultErrors.length === 0,
    errors: resultErrors,
    // The idea's own record, for a caller that wants the full remainder
    // rather than only whether it is well-formed — the detail screens'
    // six tabs (signals, assumptions, questions, options, evaluations,
    // constraints/risks) and the outcomes it was captured for.
    title: idea.title,
    revision: idea.revision,
    need: idea.need,
    beneficiaries: idea.beneficiaries,
    desired_outcomes: idea.desired_outcomes,
    signals: idea.signals,
    assumptions: idea.assumptions,
    open_questions: idea.open_questions,
    constraints: idea.constraints,
    risks: idea.risks,
    solution_options: idea.solution_options,
    evaluations: idea.evaluations,
    plan_ids: idea.plan_ids,
    goal_ids: idea.goal_ids,
    tags: idea.tags,
    created_at: idea.created_at,
    updated_at: idea.updated_at,
    priority: readTimePriority(idea.priority),
  };
}

/** The tag rule `idea.schema.json` states, shared by every reader and writer of tags. */
// governs: B-0020eda7, B-7f705dac
export const IDEA_TAG_PATTERN = /^[a-z0-9](?:-?[a-z0-9])*$/;

/**
 * The tags an idea carries, for display and filtering. Only the stored form
 * the schema admits counts; any other value of `tags` (not an array, an
 * upper-case or rule-breaking entry, a duplicate, more than ten) reads as no
 * tags here and is reported by `validateIdea` instead.
 */
// governs: B-28031a31, B-7f705dac, B-d984aafe
export function ideaTags(idea) {
  const tags = idea?.tags;
  if (!Array.isArray(tags) || tags.length > 10 || new Set(tags).size !== tags.length) return [];
  return tags.every((tag) => typeof tag === "string" && tag.length <= 50 && IDEA_TAG_PATTERN.test(tag)) ? [...tags] : [];
}

/**
 * What an idea still carries that nothing has taken up yet — the remainder
 * the process names when it says an idea is a remainder rather than a ticket
 * that dies when work starts. Every count is read from the stored record, so
 * an idea whose questions are answered, assumptions settled and options
 * weighed reads `settled: true` rather than a row of zeros a reader has to
 * add up. Peeling a plan or a goal does not empty it: only answering,
 * assessing and weighing do.
 */
// governs: B-4ec15de4
export function ideaRemainder(idea) {
  const open_questions = (idea.open_questions || []).filter((item) => item.status === "open").length;
  const unsettled_assumptions = (idea.assumptions || []).filter((item) => item.assessment !== "supported").length;
  const unweighed_options = (idea.solution_options || []).filter((item) => item.assessment === "unassessed").length;
  return {
    open_questions,
    unsettled_assumptions,
    unweighed_options,
    constraints: (idea.constraints || []).length,
    risks: (idea.risks || []).length,
    settled: open_questions === 0 && unsettled_assumptions === 0 && unweighed_options === 0,
  };
}

// governs: B-28031a31, B-7f705dac, B-4ec15de4, B-5ec44923
export function ideaPortfolioItem(workspace, ideaId, prefetched = null) {
  const { idea } = prefetched ?? readIdea(workspace, ideaId);
  const currentEvaluations = (idea.evaluations || []).filter((item) => item.idea_revision === idea.revision);
  const latest = currentEvaluations.at(-1);
  const assessments = (latest?.dimensions || []).map((item) => item.assessment);
  const confidence = !latest ? "Unassessed"
    : assessments.includes("contradicted") ? "Low"
    : assessments.length > 0 && assessments.every((item) => item === "supported") ? "High"
    : "Medium";
  let next_action = "None";
  if (idea.status === "parked") next_action = "Reopen";
  else if (idea.status === "open" && !latest) next_action = "Pressure-test";
  else if (idea.status === "open" && (latest.recommendation !== "continue" || assessments.includes("contradicted"))) next_action = "Refine";
  // An idea that survived its evaluation goes to a plan. Specify lives on
  // the plan, not on the idea. `idea to-goal` remains available when the
  // contract is already clear.
  else if (idea.status === "open") next_action = "Plan";
  const goalIds = idea.goal_ids || idea.promoted_goal_ids || [];
  const goals = goalIds.map((goalId) => {
    if (!existsSync(paths.goal(workspace, goalId))) {
      return { id: goalId, status: "not_in_this_checkout" };
    }
    return { id: goalId, status: readJson(paths.goal(workspace, goalId)).status };
  });
  return {
    id: idea.id,
    title: idea.title,
    // The need the idea was captured for, so a reader of the list is not
    // left guessing it from the title.
    need: idea.need,
    lifecycle: idea.status,
    confidence,
    open_questions: (idea.open_questions || []).filter((item) => item.status === "open").length,
    plan_ids: idea.plan_ids || [],
    goal_ids: goalIds,
    goals,
    next_action,
    remainder: ideaRemainder(idea),
    priority: readTimePriority(idea.priority),
    tags: ideaTags(idea),
  };
}


/** Historical human amendments carry affected IDs; require the exact current after value too. */
// governs: B-b3fdbbf3
function humanAmendmentMatches(operation, payload, goal, usedAdditions) {
  if (operation === null || typeof operation !== "object" || typeof operation.operation !== "string") return false;
  const { operation: kind, target, after } = operation;
  const rows = kind.endsWith("success") ? goal.success : goal.constraints;
  switch (kind) {
    case "amend_success": case "amend_constraint":
      return payload.amended?.includes(target) && rows?.some(row => row.id === target && row.statement === after);
    case "retire_success": case "retire_constraint":
      return after === null && payload.retired?.includes(target) && !rows?.some(row => row.id === target);
    case "add_success": case "add_constraint": {
      const row = rows?.find(row => payload.added?.includes(row.id) && row.statement === after && !usedAdditions.has(row.id));
      if (!row) return false;
      usedAdditions.add(row.id);
      return true;
    }
    case "input_forms_replace":
      return Array.isArray(after) && payload.input_forms === after.length && !payload.input_forms_none
        && !goal.input_forms_none && stable(goal.input_forms) === stable(after);
    case "input_forms_clear":
      return after === null && payload.input_forms === 0 && !payload.input_forms_none && !goal.input_forms && !goal.input_forms_none;
    case "preserves":
      return payload.preserved?.includes(target) && goal.constraints?.some(row => row.behavior_id === target && row.statement === after);
    case "retires":
      return after === target && payload.retires?.includes(target) && goal.retires?.includes(target);
    case "withdraw_retires":
      return after === null && payload.withdrawn_retires?.includes(target) && !goal.retires?.includes(target);
    case "withdraw_resolves":
      return after === null && payload.withdrawn_resolves?.includes(target) && !goal.resolves?.includes(target);
    default:
      return false;
  }
}

/** The resolution's position and its immutable proposal's operations, or null when any binding fails. */
// governs: B-b3fdbbf3
function boundAmendment(node, graph, events) {
  const resolution = node.attributes.agent_resolution;
  const resolvedAt = events.findIndex(event => event.type === "decision.resolved" && event.payload.node_id === node.id
    && fingerprint(event.payload.resolution) === fingerprint(resolution));
  const proposed = events.find(event => event.type === "decision.proposed" && event.payload.proposal_id === resolution.proposal_id)?.payload.proposal;
  const proposal = graph.nodes.find(row => row.id === resolution.proposal_id)?.attributes;
  if (resolvedAt < 0 || !proposal || !proposed || fingerprint(proposal) !== fingerprint(proposed)
    || proposal.decision_id !== node.id || proposal.revision !== resolution.revision || proposal.digest !== resolution.digest
    || !proposal.payload.amendment?.length || fingerprint(proposal.payload.amendment) !== resolution.amendment_digest) return null;
  return { resolvedAt, operations: proposal.payload.amendment };
}

/** Human application discharges only a bound proposal whose complete result still stands. */
// governs: B-b3fdbbf3
function humanAppliedAmendment(node, graph, goal, events) {
  if (!goal) return false;
  const bound = boundAmendment(node, graph, events);
  if (!bound) return false;
  const amendments = events.slice(bound.resolvedAt + 1).filter(event => event.type === "goal.amended"
    && typeof event.payload.approved_by === "string" && event.payload.approved_by.trim());
  const usedAdditions = new Set();
  return bound.operations.every(operation => amendments.some(event => humanAmendmentMatches(operation, event.payload, goal, usedAdditions)));
}

/** The only operation kinds a later change of the same single row can supersede. */
// governs: B-b3fdbbf3
const SUPERSEDABLE_OPERATIONS = { amend_success: "success", amend_constraint: "constraints", retire_success: "success", retire_constraint: "constraints" };

/**
 * Who applied a later goal.amended event: the other decision whose node carries
 * the event's exact application, or the event id of a person's amendment.
 * Anything else, including an application naming this decision, does not count.
 */
// governs: B-b3fdbbf3
function laterAmender(event, node, graph) {
  const application = event.payload?.proposal_application;
  if (application !== undefined) {
    const other = typeof application?.decision_id === "string" && application.decision_id !== node.id
      ? graph.nodes.find(row => row.id === application.decision_id && row.type === "decision") : null;
    return other?.attributes?.proposal_application && fingerprint(other.attributes.proposal_application) === fingerprint(application)
      ? { by: application.decision_id, human: false } : null;
  }
  return typeof event.payload?.approved_by === "string" && event.payload.approved_by.trim() ? { by: event.id, human: true } : null;
}

/**
 * A resolved amendment is superseded when every operation is a rewrite or
 * retirement of one row that a later applied amendment changed the same way
 * (a person's retirement also covers a rewrite) and whose before-wording no
 * longer stands. Returns what superseded it, or null when any operation is uncovered.
 */
// governs: B-b3fdbbf3
function supersededAmendment(node, graph, goal, events) {
  if (!goal) return null;
  const bound = boundAmendment(node, graph, events);
  if (!bound) return null;
  const later = events.slice(bound.resolvedAt + 1).filter(event => event.type === "goal.amended")
    .map(event => ({ event, amender: laterAmender(event, node, graph) })).filter(row => row.amender);
  const listed = (payload, field, target) => Array.isArray(payload[field]) && payload[field].includes(target);
  const covering = new Set();
  for (const operation of bound.operations) {
    const field = Object.hasOwn(SUPERSEDABLE_OPERATIONS, operation?.operation) ? SUPERSEDABLE_OPERATIONS[operation.operation] : null;
    if (!field || typeof operation.target !== "string") return null;
    const rows = goal[field] ?? [];
    if (!Array.isArray(rows)) return null;
    const current = rows.find(row => row?.id === operation.target);
    if (current && (typeof current.statement !== "string" || current.statement === operation.before)) return null;
    const rewrite = operation.operation.startsWith("amend_");
    const changed = later.filter(({ event, amender }) => rewrite
      ? listed(event.payload, "amended", operation.target) || (amender.human && listed(event.payload, "retired", operation.target))
      : listed(event.payload, "retired", operation.target));
    if (!changed.length) return null;
    for (const row of changed) covering.add(row);
  }
  const supersededBy = [...new Set(later.filter(row => covering.has(row)).map(row => row.amender.by))];
  return { decision_id: node.id, superseded_by: supersededBy, targets: bound.operations.map(operation => operation.target) };
}

/**
 * Resolution records a choice; an assessed amendment still owes its exact
 * application unless later applied amendments superseded it, which is
 * reported in `superseded` rather than as an obligation.
 */
// governs: B-b3fdbbf3, B-1d2d9ff1
export function pendingDecisionObligations(graph, subjects = null, goal = null, events = [], superseded = null) {
  return graph.nodes.filter(node => node.type === "decision").flatMap(node => {
    if (node.status === "pending") { subjects?.push(node.id); return [`pending decision ${node.id}`]; }
    const resolution = node.attributes?.agent_resolution;
    if (resolution?.amendment_digest && !node.attributes.proposal_application && !humanAppliedAmendment(node, graph, goal, events)) {
      const supersession = supersededAmendment(node, graph, goal, events);
      if (supersession) { superseded?.push(supersession); return []; }
      subjects?.push(node.id); return [`unapplied assessed amendment ${node.id}`];
    }
    return [];
  });
}

/** Nodes reached in the dependent direction of semantic invalidation edges. */
// governs: B-9d1b5da9
export function graphDependents(graph, id) {
  const found = new Set();
  const queue = [id];
  while (queue.length) {
    const current = queue.shift();
    for (const edge of graph.edges) {
      if (edge.target !== current || !INVALIDATION_RELATIONS.includes(edge.relation)) continue;
      if (found.has(edge.source) || edge.source === id) continue;
      found.add(edge.source);
      queue.push(edge.source);
    }
  }
  return [...found];
}

/** A repair binds its resolved human or independently supported agent choice. */
// governs: B-79881a88, B-e9f7a55d
export function authenticatedRepair(graph, work) {
  const repair = work?.type === "work_item" && work.attributes?.required_repair;
  if (!repair) return false;
  const decision = graph.nodes.find(node => node.id === repair.decision_id && node.type === "decision");
  const dispute = decision?.attributes?.ignore_disagreement;
  return decision?.status === "resolved" && (decision.attributes.choice === "require a fix" || decision.attributes.agent_resolution?.selected === "require a fix")
    && decision.attributes.repair_work_id === work.id && dispute?.finding_id === repair.finding_id
    && dispute.subject_id === repair.subject_id && dispute.transcript_fingerprint === repair.transcript_fingerprint;
}

/** Repair premises share selection scope; every dependent repair must carry authority. */
// governs: B-79881a88, B-e9f7a55d, B-9d1b5da9
export function repairRecoveryScope(graph) {
  const repairs = graph.nodes.filter(node => node.type === "work_item" && node.attributes?.required_repair);
  const scope = new Map();
  for (const node of graph.nodes) {
    const dependents = new Set([node.id, ...graphDependents(graph, node.id)]);
    const related = repairs.filter(work => dependents.has(work.id));
    if (related.length) scope.set(node.id, related.every(work => authenticatedRepair(graph, work)));
  }
  return scope;
}

/** Required repair is work plus an attributable change and current passing regression observation. */
// governs: B-e9f7a55d, B-c90c9fc0
export function requiredRepairs(graph, subject = null) {
  const map = new Map(graph.nodes.map(node => [node.id, node]));
  return graph.nodes.filter(node => node.type === "work_item" && node.attributes?.required_repair
    && (!subject || node.attributes.required_repair.subject_id === subject)).map(work => {
    const tests = graph.nodes.filter(node => node.type === "evidence" && node.attributes?.subject_id === work.id && node.attributes.kind === "test")
      .sort((a, b) => evidenceRecency(b, a));
    const evidence = tests.find(node => currentEvidence(node, map, graph.edges));
    const changed = graph.edges.some(edge => edge.source === work.id && edge.relation === "implements"
      && map.get(edge.target)?.type === "source_change" && ["done", "verified"].includes(map.get(edge.target).status) && map.get(edge.target).attributes?.paths?.length);
    const ready = ["done", "verified"].includes(work.status) && changed && evidence?.attributes.verdict === "pass";
    const assessed = ready && map.get(work.attributes.required_repair.finding_id)?.attributes?.independent_assessment?.repair_evidence_id === evidence.id;
    return { work, evidence, changed, ready, assessed };
  });
}
/* ---------------------------------------------------------- dashboard */

// governs: none
export const DASHBOARD_STATUSES = {
  NOT_STARTED: "Not Started",
  IN_PROGRESS: "In Progress",
  CODE_COMPLETE: "Code Complete",
  IN_TESTING: "In Testing",
  VERIFIED: "Verified",
  BLOCKED: "Blocked",
};

/**
 * Whether evidence fingerprinted `given` still speaks for a subject whose
 * attributes are now `attributes`: it does when the fingerprints are equal,
 * and when an unbroken chain of same-meaning wording corrections runs from
 * exactly that fingerprint to its attributes now, the applied pairs aside.
 */
// governs: B-5ee48c5d, B-f25ea975
export function fingerprintSpeaksFor(given, attributes = {}) {
  if (given === fingerprint(attributes || {})) return true;
  const pairs = attributes?.wording_corrections_applied;
  if (!Array.isArray(pairs) || !pairs.length || typeof given !== "string") return false;
  const { wording_corrections_applied: _pairs, ...rest } = attributes;
  // Walked in the order applied: each pair carries whatever the pairs before
  // it reached, from its own starting wording with or without the pairs, to
  // the wording it wrote. Any other change breaks the chain.
  const reached = new Set([given]);
  for (const pair of pairs) {
    if (pair && (reached.has(pair.from) || reached.has(pair.from_bare))) reached.add(pair.to);
  }
  return reached.has(fingerprint(rest));
}

// governs: B-f25ea975, B-5ee48c5d
export function currentEvidence(node, nodeMap, edges) {
  if (node.type !== "evidence" || node.status !== "verified" || node.attributes?.admissible === false) return false;
  const subject = nodeMap.get(node.attributes?.subject_id);
  return Boolean(subject)
    && fingerprintSpeaksFor(node.attributes?.fingerprint, subject.attributes || {})
    && edges.some((edge) => edge.source === node.id && edge.target === subject.id && edge.relation === "verifies");
}

// governs: B-f25ea975
function evidenceRecency(left, right) {
  const leftTime = left.attributes?.observed_at || left.created_at || "";
  const rightTime = right.attributes?.observed_at || right.created_at || "";
  return (compareInstants(leftTime, rightTime) ?? compareTimestamps(leftTime, rightTime))
    || byId(left, right);
}

/** The latest fingerprint-current observation of a subject is the current belief. */
// governs: B-f25ea975
export function latestCurrentEvidence(subjectId, nodes, nodeMap, edges) {
  let latest = null;
  for (const node of nodes) {
    if (node.type !== "evidence" || node.attributes?.subject_id !== subjectId) continue;
    if (!currentEvidence(node, nodeMap, edges)) continue;
    if (!latest || evidenceRecency(node, latest) > 0) {
      latest = node;
    }
  }
  return latest;
}

/**
 * Whether goal close credits a preservation constraint: its newest current
 * observation (`latestCurrentEvidence`, so verified, admissible and still
 * speaking for the constraint) is a pass whose `declarations_digest` equals
 * `headDigest`, the digest of the behavior's anchored code at HEAD. Evidence
 * recorded without the field, and a `headDigest` that is not a string (no
 * HEAD to bind to), never credit.
 */
// governs: B-32f943f0
export function preservationCredited(constraintId, nodes, nodeMap, edges, headDigest) {
  if (typeof headDigest !== "string") return false;
  const newest = latestCurrentEvidence(constraintId, nodes, nodeMap, edges);
  return newest?.attributes?.verdict === "pass" && newest.attributes.declarations_digest === headDigest;
}

/**
 * The `DIGEST_FORMS` key the HEAD digest for a preservation constraint is
 * computed under, so each stored digest is compared under its own form: the
 * form of the `declarations_digest` on the constraint's newest current
 * observation (`latestCurrentEvidence`, the one `preservationCredited`
 * compares). Evidence with no digest, and no evidence at all, take `legacy`,
 * which is what close computed before the forms existed, so such evidence
 * reads exactly as before. A digest string whose tag is outside
 * `DIGEST_FORMS` (or a stored value that is not a string) gives null: no form
 * is guessed for it, the caller computes no HEAD digest, and the evidence
 * never credits.
 */
// governs: B-32f943f0, B-951317f9
export function preservationDigestForm(constraintId, nodes, nodeMap, edges) {
  const newest = latestCurrentEvidence(constraintId, nodes, nodeMap, edges);
  if (!newest || !Object.hasOwn(newest.attributes || {}, "declarations_digest")) return "legacy";
  return digestFormOf(newest.attributes.declarations_digest);
}

/**
 * The seven reasons a refused close gives for a behavior it found undisposed, in
 * the order `undisposedReason` tries them: the first that holds is the one
 * named, so one entry carries one reason.
 */
// governs: B-d3f53dd7
export const UNDISPOSED_REASONS = ["waiver_too_short", "waiver_unverified", "open_defect", "superseded", "stale", "self_graded", "absent"];

/**
 * Why a behavior is still undisposed at close, as one of `UNDISPOSED_REASONS`.
 * Pure over what the caller read, so the overlap check and any later reader
 * name the same reason.
 *
 *   shortWaiver  an `--unaffected` value named the behavior with a reason
 *                under the minimum; that waiver is not credited.
 *   waiverUnverified  an `--unaffected` value named a behavior a tracked test
 *                verifies, and the goal's newest admissible controller-run
 *                test result at HEAD did not pass it; that waiver is not
 *                credited.
 *   behavior     the record; one carrying a `defect` is `open_defect`.
 *   constraint   the goal's preserving constraint node (`{ id, attributes }`),
 *                or null when none binds the behavior.
 *   evidence     the graph's evidence nodes; only those whose subject is the
 *                constraint are read, and a node of a shape no rule below
 *                recognizes is ignored rather than guessed at.
 *   selfGraded   the behavior has a verifying test and no controller-run test
 *                result passed it, so evidence the agent recorded does not
 *                preserve it.
 *   headDigest   the behavior's `declarations_digest` recomputed at HEAD, or
 *                null when there is no HEAD to compute it at.
 *
 * `superseded`: the newest observation of the constraint is a failing verdict,
 * whether over every observation or over those still current, or every
 * passing one has been withdrawn. `stale`: a passing admissible observation
 * exists and none still speaks for the constraint as it reads now, or the
 * newest current one carries no `declarations_digest` equal to `headDigest`
 * -- recorded before the anchored code last changed, or before the field
 * existed. `self_graded` needs a current passing observation: without one
 * the first thing to fix is that evidence, which is `absent`.
 */
// governs: B-d3f53dd7
export function undisposedReason({ behavior = null, shortWaiver = false, waiverUnverified = false, constraint = null, evidence = [], selfGraded = false, headDigest = null } = {}) {
  if (shortWaiver === true) return "waiver_too_short";
  if (waiverUnverified === true) return "waiver_unverified";
  if (behavior && typeof behavior === "object" && behavior.defect) return "open_defect";
  if (!constraint || typeof constraint !== "object" || typeof constraint.id !== "string") return "absent";
  const observed = (Array.isArray(evidence) ? evidence : []).filter((node) => node && typeof node === "object"
    && node.type === "evidence" && node.attributes?.subject_id === constraint.id
    && ["pass", "fail"].includes(node.attributes?.verdict));
  if (!observed.length) return "absent";
  const newest = observed.reduce((best, node) => (evidenceRecency(node, best) > 0 ? node : best));
  if (newest.attributes.verdict === "fail") return "superseded";
  const passing = observed.filter((node) => node.attributes.verdict === "pass");
  const admissible = passing.filter((node) => node.status !== "superseded" && node.attributes.admissible !== false);
  if (!admissible.length) return passing.some((node) => node.status === "superseded") ? "superseded" : "absent";
  const subject = constraint.attributes || {};
  if (!admissible.some((node) => fingerprintSpeaksFor(node.attributes.fingerprint, subject))) return "stale";
  const current = observed.filter((node) => node.status !== "superseded" && node.attributes.admissible !== false
    && fingerprintSpeaksFor(node.attributes.fingerprint, subject));
  const newestCurrent = current.reduce((best, node) => (evidenceRecency(node, best) > 0 ? node : best));
  if (newestCurrent.attributes.verdict === "fail") return "superseded";
  if (typeof headDigest !== "string" || newestCurrent.attributes.declarations_digest !== headDigest) return "stale";
  return selfGraded === true ? "self_graded" : "absent";
}

/**
 * The `declarations_digest` on the newest evidence observing preservation
 * constraint `constraintId`, as a refused close reports it: `null` when that
 * evidence carries none, `undefined` when no evidence observes the constraint.
 */
// governs: B-d3f53dd7
export function storedPreservationDigest(constraintId, nodes) {
  const observed = (Array.isArray(nodes) ? nodes : []).filter((node) => node && typeof node === "object"
    && node.type === "evidence" && node.attributes?.subject_id === constraintId);
  if (!observed.length) return undefined;
  const newest = observed.reduce((best, node) => (evidenceRecency(node, best) > 0 ? node : best));
  const digest = newest.attributes?.declarations_digest;
  return typeof digest === "string" ? digest : null;
}

// governs: B-f25ea975, B-8f479642
export function subjectHasCurrentPass(subject, nodes, nodeMap, edges) {
  if (!subject || subject.status === "failed") return false;
  return latestCurrentEvidence(subject.id, nodes, nodeMap, edges)?.attributes?.verdict === "pass";
}

/**
 * Whether a finding naming `affectedIds` blocks its goal, as the controller
 * works it out: non-blocking only when the ids name at least one success
 * criterion and every criterion named already carries a current pass
 * (`subjectHasCurrentPass`, so an invalidated or stale pass does not count).
 * Constraints, work items and the goal named beside them never reach it, and
 * naming no criterion at all leaves the finding blocking.
 */
// governs: B-3d106709
export function computedFindingBlocking(affectedIds, nodes, edges) {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const criteria = affectedIds.map((id) => nodeMap.get(id)).filter((node) => node?.type === "success_criterion");
  if (!criteria.length) return true;
  return !criteria.every((criterion) => subjectHasCurrentPass(criterion, nodes, nodeMap, edges));
}

// governs: B-13171f05, B-c44e7521
export function isBlocked(subjectId, nodeMap, edges) {
  const subject = nodeMap.get(subjectId);
  if (["blocked", "failed", "invalidated"].includes(subject?.status)) return true;
  return [...nodeMap.values()].some((node) => {
    if (node.type !== "finding" || !node.attributes?.blocking || FINDING_CLOSED.includes(node.status)) return false;
    const affected = node.attributes?.affected_node_ids || node.attributes?.affected || [];
    return node.attributes?.subject_id === subjectId
      || (Array.isArray(affected) && affected.includes(subjectId))
      || edges.some((edge) => edge.relation === "blocked_by"
        && ((edge.source === subjectId && edge.target === node.id) || (edge.target === subjectId && edge.source === node.id)));
  });
}

// governs: B-c44e7521
function relatedTests(workId, nodes, edges) {
  const testIds = new Set();
  for (const edge of edges) {
    if (edge.relation !== "tested_by") continue;
    if (edge.source === workId) testIds.add(edge.target);
    if (edge.target === workId) testIds.add(edge.source);
  }
  return nodes.filter((node) => node.type === "test" && testIds.has(node.id));
}

// governs: B-74adcaf1, B-c44e7521
function hasImplementation(workId, nodes, edges) {
  const changes = new Set(nodes
    // A retired claim is not evidence of implementation, the same way it no
    // longer counts toward the overlap check.
    .filter((node) => node.type === "source_change" && !["superseded", "invalidated"].includes(node.status))
    .map((node) => node.id));
  return edges.some((edge) => ["implements", "implemented_by"].includes(edge.relation)
    && ((edge.source === workId && changes.has(edge.target)) || (edge.target === workId && changes.has(edge.source))));
}

// governs: B-13171f05, B-10a9c7e9, B-c44e7521
export function workDashboardStatus(work, nodes, nodeMap, edges) {
  if (isBlocked(work.id, nodeMap, edges)) return DASHBOARD_STATUSES.BLOCKED;
  if (["superseded", "waived"].includes(work.status)) return DASHBOARD_STATUSES.VERIFIED;
  const implementationDone = IMPLEMENTATION_SETTLED.includes(work.status);
  if (!implementationDone) {
    if (work.status === "active" || hasImplementation(work.id, nodes, edges)) return DASHBOARD_STATUSES.IN_PROGRESS;
    return DASHBOARD_STATUSES.NOT_STARTED;
  }
  const tests = relatedTests(work.id, nodes, edges);
  const subjects = new Set([work.id, ...tests.map((test) => test.id)]);
  const evidence = nodes.filter((node) => node.type === "evidence"
    && node.attributes?.kind === "test"
    && subjects.has(node.attributes?.subject_id));
  if (!tests.length && !evidence.length) return DASHBOARD_STATUSES.CODE_COMPLETE;

  const current = evidence.filter((node) => currentEvidence(node, nodeMap, edges));
  const passingSubjects = new Set(current.filter((node) => node.attributes?.verdict === "pass").map((node) => node.attributes.subject_id));
  const failed = current.some((node) => node.attributes?.verdict === "fail")
    || tests.some((test) => ["active", "pending", "ready", "failed", "blocked", "invalidated"].includes(test.status));
  const allFormalTestsPass = tests.length > 0
    && tests.every((test) => IMPLEMENTATION_SETTLED.includes(test.status) && passingSubjects.has(test.id));
  const directPass = tests.length === 0 && passingSubjects.has(work.id);
  return !failed && (allFormalTestsPass || directPass)
    ? DASHBOARD_STATUSES.VERIFIED
    : DASHBOARD_STATUSES.IN_TESTING;
}

// governs: B-c44e7521
export function criterionDashboardStatus(criterionId, nodes, nodeMap, edges) {
  if (isBlocked(criterionId, nodeMap, edges)) return DASHBOARD_STATUSES.BLOCKED;
  const subject = nodeMap.get(criterionId);
  return subjectHasCurrentPass(subject, nodes, nodeMap, edges)
    ? DASHBOARD_STATUSES.VERIFIED
    : DASHBOARD_STATUSES.NOT_STARTED;
}

// governs: none
export function rollupDashboardStatus(statuses) {
  if (!statuses.length || statuses.every((status) => status === DASHBOARD_STATUSES.NOT_STARTED)) return DASHBOARD_STATUSES.NOT_STARTED;
  if (statuses.includes(DASHBOARD_STATUSES.BLOCKED)) return DASHBOARD_STATUSES.BLOCKED;
  if (statuses.every((status) => status === DASHBOARD_STATUSES.VERIFIED)) return DASHBOARD_STATUSES.VERIFIED;
  if (statuses.includes(DASHBOARD_STATUSES.IN_TESTING)
    && statuses.every((status) => [DASHBOARD_STATUSES.CODE_COMPLETE, DASHBOARD_STATUSES.IN_TESTING, DASHBOARD_STATUSES.VERIFIED].includes(status))) return DASHBOARD_STATUSES.IN_TESTING;
  if (statuses.every((status) => [DASHBOARD_STATUSES.CODE_COMPLETE, DASHBOARD_STATUSES.VERIFIED].includes(status))) return DASHBOARD_STATUSES.CODE_COMPLETE;
  return DASHBOARD_STATUSES.IN_PROGRESS;
}

// governs: B-5155e31c, B-c44e7521
export function dashboardForGoal(workspace, goalId) {
  const goal = readJson(paths.goal(workspace, goalId));
  const graph = readJson(paths.graph(workspace, goalId));
  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const work = nodes.filter((node) => node.type === "work_item" && node.attributes?.dashboard !== false);
  const tasks = work.map((node) => ({
    id: node.id,
    title: node.title,
    status: workDashboardStatus(node, nodes, nodeMap, edges),
    raw_status: node.status,
  }));
  const coveredCriteria = new Set();
  for (const edge of edges) {
    if (edge.relation === "satisfies" && work.some((node) => node.id === edge.source)) coveredCriteria.add(edge.target);
  }
  for (const criterion of goal.success || []) {
    if (!coveredCriteria.has(criterion.id)) tasks.push({
      id: criterion.id,
      title: criterion.statement,
      status: criterionDashboardStatus(criterion.id, nodes, nodeMap, edges),
      provisional: true,
    });
  }
  for (const task of tasks) {
    task.horizon = task.status === DASHBOARD_STATUSES.VERIFIED ? "Past"
      : task.status === DASHBOARD_STATUSES.NOT_STARTED ? "Future" : "Present";
  }
  const order = { Past: 0, Present: 1, Future: 2 };
  tasks.sort((a, b) => order[a.horizon] - order[b.horizon] || a.id.localeCompare(b.id));
  return { id: goal.id, title: goal.title, status: rollupDashboardStatus(tasks.map((task) => task.status)), tasks };
}

// governs: none
function byId(left, right) {
  return String(left.id).localeCompare(String(right.id));
}

// governs: B-5155e31c
function peelContainsGoal(peel, goalId) {
  if (peel.id === goalId) return true;
  if ((peel.goals || []).some((goal) => goal.id === goalId)) return true;
  return (peel.plans || []).some((plan) => (plan.goals || []).some((goal) => goal.id === goalId));
}

/**
 * The dashboard projection: open ideas nested into plans and goals, then
 * plans and goals whose parent idea is not open, each carrying dashboardForGoal
 * tasks under the goal.
 */
// governs: B-5155e31c, B-d984aafe, B-5ec44923
export function dashboardPeels(workspace, { goalId = null } = {}) {
  const ideas = readIdeas(workspace).map(({ read }) => read.idea);
  const goals = listGoals(workspace).map((id) => {
    const goal = readJson(paths.goal(workspace, id));
    return { id, title: goal.title, status: goal.status, origin: goal.origin || {} };
  });
  const root = paths.plansRoot(workspace);
  const plans = [];
  for (const file of planFiles(root)) {
    try {
      const parsed = parsePlan(readPlan(root, file));
      plans.push({
        id: planIdFor(file),
        title: parsed.title,
        status: parsed.status,
        disposition: parsed.disposition || null,
        idea: parsed.idea || null,
      });
    } catch {
      // A stray markdown file is reported by `plans`, not fatal to the dashboard.
    }
  }

  const placedGoals = new Set();
  const placedPlans = new Set();

  const goalPeel = (goal) => {
    const dash = dashboardForGoal(workspace, goal.id);
    return {
      id: goal.id,
      title: goal.title,
      status: goal.status,
      rollup: dash.status,
      tasks: dash.tasks,
    };
  };

  const goalsForPlan = (planId) => {
    const nested = goals.filter((goal) => goal.origin.plan === planId).sort(byId);
    for (const goal of nested) placedGoals.add(goal.id);
    return nested.map(goalPeel);
  };

  const planPeel = (plan) => {
    placedPlans.add(plan.id);
    return {
      id: plan.id,
      title: plan.title,
      status: plan.status,
      ...(plan.disposition ? { disposition: plan.disposition } : {}),
      goals: goalsForPlan(plan.id),
    };
  };

  const ideaPeels = ideas.filter((idea) => idea.status === "open").sort(byId).map((idea) => {
    const named = new Set([...(idea.plan_ids || []), ...plans.filter((plan) => plan.idea === idea.id).map((plan) => plan.id)]);
    const planNodes = plans.filter((plan) => named.has(plan.id)).sort(byId).map(planPeel);
    const direct = goals
      .filter((goal) => goal.origin.idea_id === idea.id && !goal.origin.plan && !placedGoals.has(goal.id))
      .sort(byId);
    for (const goal of direct) placedGoals.add(goal.id);
    return {
      kind: "idea",
      id: idea.id,
      title: idea.title,
      status: idea.status,
      tags: ideaTags(idea),
      plans: planNodes,
      goals: direct.map(goalPeel),
    };
  });

  const planPeels = plans.filter((plan) => !placedPlans.has(plan.id)).sort(byId)
    .map((plan) => ({ kind: "plan", ...planPeel(plan) }));
  const goalPeels = goals.filter((goal) => !placedGoals.has(goal.id)).sort(byId)
    .map((goal) => ({ kind: "goal", ...goalPeel(goal) }));

  let peels = [...ideaPeels, ...planPeels, ...goalPeels];
  if (goalId) peels = peels.filter((peel) => peelContainsGoal(peel, goalId));
  return peels;
}

/** Most urgent first, whether sorting one goal's findings or every goal's at once: open and blocking, then open, then closed. */
// governs: B-84b24d4a, B-b4b3b0ac
export function sortFindings(findings) {
  const rank = (finding) => (FINDING_CLOSED.includes(finding.status) ? 2 : finding.blocking ? 0 : 1);
  return findings.sort((a, b) => rank(a) - rank(b)
    || (compareInstants(a.created_at, b.created_at) ?? compareTimestamps(a.created_at, b.created_at))
    || a.id.localeCompare(b.id));
}

/** Every finding recorded against one goal, most-urgent first. */
// governs: B-84b24d4a, B-b4b3b0ac, B-716f8768
export function findingsForGoal(workspace, goalId) {
  const goal = readJson(paths.goal(workspace, goalId));
  const graph = readJson(paths.graph(workspace, goalId));
  const findings = (graph.nodes || []).filter((node) => node.type === "finding").map((node) => ({
    id: node.id,
    goal_id: goalId,
    goal_title: goal.title,
    summary: node.attributes?.summary ?? node.title,
    classification: node.attributes?.classification ?? null,
    status: node.status,
    blocking: Boolean(node.attributes?.blocking),
    subject_id: node.attributes?.subject_id ?? null,
    // Only a behavior_regression finding carries one; every other row reads
    // null, which is what lets `bugs` count them without reopening each graph.
    behavior_id: node.attributes?.behavior_id ?? null,
    affected_node_ids: node.attributes?.affected_node_ids ?? [],
    resolution: node.attributes?.resolution ?? null,
    carried_to: node.attributes?.carried_to ?? null,
    created_at: node.created_at,
  }));
  return sortFindings(findings);
}

/** Cut cleanly rather than mid-word, for a value shown in a compact list. */
// governs: B-4421fd23
export function excerpt(text, limit = 80) {
  const value = String(text);
  return value.length > limit ? `${value.slice(0, limit - 1).trimEnd()}…` : value;
}

/**
 * A goal's own open findings, straight from its graph rather than re-read
 * from disk -- so a caller mid-transaction sees exactly what it is about to
 * write, before it writes anything.
 */
// governs: B-4421fd23, B-c90c9fc0
export function openFindingsSummary(graph) {
  return (graph.nodes || [])
    .filter((node) => node.type === "finding" && !FINDING_CLOSED.includes(node.status))
    .map((node) => ({
      id: node.id,
      summary: excerpt(node.attributes?.summary ?? node.title),
      blocking: Boolean(node.attributes?.blocking),
      ...(node.attributes?.carried_to ? { carried_to: node.attributes.carried_to } : {}),
    }));
}

/**
 * What a goal's open findings do to it: `blocking` counts each one that holds
 * the goal open, and `carried` each non-blocking one it carries rather than
 * fixes -- filed on another goal or behavior, or still pending here.
 */
// governs: B-b8b000a3
export function findingCounts(graph) {
  const counts = { blocking: 0, carried: 0 };
  for (const node of graph.nodes || []) {
    if (node.type !== "finding" || FINDING_CLOSED.includes(node.status)) continue;
    if (node.attributes?.blocking) counts.blocking += 1;
    else if (["pending", "carried"].includes(node.status)) counts.carried += 1;
  }
  return counts;
}

/* -------------------------------------------------------------- audit */

/**
 * The statement each preservation constraint of a `satisfied` or `accepted`
 * goal held when it closed, by constraint id, from the latest `goal.satisfied`
 * event's `preserved_statements`. `behavior amend` never restates a closed
 * goal, but a worktree that branched before the close still sees the goal in
 * flight and restates it there; merged, the closed goal carries wording it
 * never had evidence for, and its evidence would go stale for a catalog change
 * the exemption says it does not follow. Judging the closed goal on the wording
 * it closed on keeps its evidence current through that merge.
 *
 * The event is written by the controller but can be merged by hand, so only
 * the form `goal close` writes is read: an array of objects holding only
 * `constraint_id`, `behavior_id` and a string `statement`, with valid ids
 * identifying the goal's preserved constraint. Unsupported or duplicate
 * entries contribute nothing, and that constraint is judged on its
 * wording now, as before. A goal in flight, cancelled or migrated returns none.
 */
// governs: B-df3289b9
export function closedOnStatements(goal, events) {
  const kept = new Map();
  if (!["satisfied", "accepted"].includes(goal?.status)) return kept;
  const recorded = (events || []).filter((event) => event?.type === "goal.satisfied").at(-1)?.payload?.preserved_statements;
  if (!Array.isArray(recorded)) return kept;
  for (const item of recorded) {
    if (!item || typeof item !== "object" || Array.isArray(item)
      || Object.keys(item).length !== 3
      || typeof item.constraint_id !== "string" || !/^CON-[0-9]{4,}$/.test(item.constraint_id)
      || typeof item.behavior_id !== "string" || !BEHAVIOR_ID_PATTERN.test(item.behavior_id)
      || typeof item.statement !== "string") continue;
    if (!(goal.constraints || []).some((constraint) => constraint.id === item.constraint_id && constraint.behavior_id === item.behavior_id)) continue;
    if (recorded.filter((other) => other?.constraint_id === item.constraint_id).length !== 1) continue;
    kept.set(item.constraint_id, item.statement);
  }
  return kept;
}

/**
 * The person's test waiver a `satisfied` or `accepted` goal closed on: the
 * `test_run_waiver` of its latest `goal.satisfied` event, so a waiver belongs
 * to the closure that used it and to no earlier or later one. Null when that
 * close waived nothing or the goal is not closed. The event can be merged by
 * hand, so only version 1 as `goal close` writes it is read; any other form
 * is `{ form: "unrecognized" }` and says nothing about the tests.
 */
// governs: B-2f5b07fa, B-48bb2bf9
export function closedTestRunWaiver(goal, events) {
  if (!["satisfied", "accepted"].includes(goal?.status)) return null;
  const payload = (events || []).filter((event) => event?.type === "goal.satisfied").at(-1)?.payload;
  if (!payload || !Object.hasOwn(payload, "test_run_waiver")) return null;
  const waiver = payload.test_run_waiver;
  const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const recognized = record(waiver) && waiver.version === 1
    && typeof waiver.approved_by === "string" && waiver.approved_by.trim()
    && typeof waiver.reason === "string"
    && (waiver.closed_commit === null || typeof waiver.closed_commit === "string")
    && ["registry", "targeted_run"].includes(waiver.gate)
    && Array.isArray(waiver.scope) && waiver.scope.every((item) => typeof item === "string")
    && Array.isArray(waiver.unmet) && waiver.unmet.length > 0
    && waiver.unmet.every((row) => record(row) && typeof row.refusal_code === "string" && typeof row.status === "string")
    && ["none", "verified", "unverified"].includes(waiver.observation_status)
    && (waiver.newest_attempt === null || record(waiver.newest_attempt))
    && (waiver.known_failure === null || record(waiver.known_failure));
  return recognized ? { form: "v1", waiver } : { form: "unrecognized" };
}

/**
 * The warnings a waived close carries: that tests failed, when a component
 * failed or the known failure stands current, and that the outcome is not
 * known, when the newest attempt is not verified or there was none. The
 * waiver itself is never a pass.
 */
// governs: B-2f5b07fa, B-48bb2bf9
export function testRunWaiverWarnings(goalId, waiver) {
  const warnings = [];
  if (waiver.known_failure?.standing === "current" || waiver.unmet.some((component) => component.status === "failed")) {
    warnings.push({ code: "waived_tests_failed", message: `${goalId} closed on a person's waiver while its goal tests FAILED; nothing here says they pass` });
  }
  if (waiver.observation_status !== "verified") {
    warnings.push({ code: "waived_tests_unverified", message: waiver.observation_status === "none"
      ? `${goalId} closed on a person's waiver with no goal test attempt observed; whether its tests pass is unknown`
      : `${goalId} closed on a person's waiver while its newest goal test attempt is unverified; whether its tests pass is unknown` });
  }
  return warnings;
}

/**
 * Recorded text quoted so it reads as text: JSON string escaping, which keeps
 * a newline or a terminal control from starting a line of its own, plus the
 * C1 controls JSON leaves as they are.
 */
// governs: none
function quotedText(text) {
  return JSON.stringify(String(text)).replace(/[\u007f-\u009f]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * The Before you accept sentence for a waived close, from `closedTestRunWaiver`:
 * who waived and why, the commit and gate it closed on, each unmet component
 * with the registry entries it names, the newest attempt's facts with every
 * field not authenticated said to be unknown or unverified, the known
 * failure and its standing, and each warning. A record in a form this
 * controller does not read says so and asserts nothing about the tests.
 */
// governs: B-2f5b07fa, B-48bb2bf9
export function testRunWaiverText(goalId, closed) {
  if (closed.form !== "v1") return "WARNING: this close recorded a test waiver in a form this controller does not read; nothing is known about the goal's tests from it.";
  const { waiver } = closed;
  const fact = (item) => item && typeof item === "object" && item.trust === "authenticated" ? String(item.value)
    : item && typeof item === "object" && item.trust === "unverified" ? "unverified" : "unknown";
  const named = (details) => Array.isArray(details?.entries) && details.entries.length
    ? `: ${details.entries.map((row) => `${row?.entry_id ?? "unknown entry"} ${row?.test ?? ""}`.trim()).join(", ")}${Number.isInteger(details.total) && details.total > details.entries.length ? ` and ${details.total - details.entries.length} more` : ""}` : "";
  const attempt = waiver.newest_attempt;
  const failure = waiver.known_failure;
  return [
    `Waived by ${waiver.approved_by}${waiver.simulated === true ? " (simulated: a dry run named nobody)" : ""} at commit ${waiver.closed_commit ?? "unknown"}, under the ${waiver.gate} gate, for the reason ${quotedText(waiver.reason)}.`,
    `Unmet and waived: ${waiver.unmet.map((row) => `${row.refusal_code} (${row.status})${named(row.details)}`).join("; ")}.`,
    attempt ? `Newest test attempt ${attempt.source_event ?? "unknown"}${attempt.evidence_id ? ` (${attempt.evidence_id})` : ""}, ${waiver.observation_status}: verdict ${fact(attempt.verdict)}, commit ${fact(attempt.commit)}, run ${fact(attempt.run_id)}, completion ${fact(attempt.completion)}${attempt.admissible === false ? `, ruled inadmissible${attempt.inadmissible_reason ? `: ${quotedText(attempt.inadmissible_reason)}` : ""}` : ""}.`
      : "No goal test attempt was observed.",
    failure ? `Known failure: ${failure.source_event ?? "unknown"}${failure.run_id ? `, run ${failure.run_id}` : ""}, ${failure.standing === "current" ? "current" : "historical, superseded by a later pass"}.` : "No known failure.",
    ...testRunWaiverWarnings(goalId, waiver).map((warning) => `WARNING: ${warning.message}.`),
    "The waiver is not a pass and covers only this close.",
  ].join(" ");
}

// governs: B-4e10433c, B-c4c745a2, B-d4cdeb49, B-d6dc2ed2, B-d99231aa, B-fb55e428
// governs: B-2e64662c, B-11c2cd37, B-b53a0244, B-5ee48c5d, B-f25ea975, B-929d9a60, B-4f8b095e, B-8b523c8d, B-e50e5bee, B-d31cc2c2, B-2fd33dd3, B-351761cb, B-7b5636b7, B-e9f7a55d, B-a1038377, B-cc86ebf2
// governs: B-1d2d9ff1, B-b3fdbbf3
export function validateGoal(processRoot, workspace, goalId, ciMode = false, describeCheck = null) {
  const goal = readJson(paths.goal(workspace, goalId));
  const graph = readJson(paths.graph(workspace, goalId));
  const { events, errors: eventErrors } = loadEvents(paths.goalEvents(workspace, goalId));
  const nodes = graph.nodes || [];
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const edges = graph.edges || [];
  const graphSubjects = [goalId];
  const graphErrors = [
    ...goalShapeErrors(processRoot, goal),
    ...graphShapeErrors(processRoot, graph),
    ...eventErrors,
  ];
  if (goal.id !== goalId || graph.goal_id !== goalId) graphErrors.push("goal ID, folder, and graph goal_id differ");
  if (new Set(nodes.map((node) => node.id)).size !== nodes.length) {
    graphErrors.push("duplicate node IDs");
    graphSubjects.push(...nodes.filter((node, index) => nodes.findIndex(other => other.id === node.id) !== index).map(node => node.id));
  }
  for (const node of nodes) {
    if (!NODE_TYPES.includes(node.type)) { graphErrors.push(`invalid node type ${node.id}:${node.type}`); graphSubjects.push(node.id); }
    if (!NODE_STATUSES.includes(node.status)) { graphErrors.push(`invalid node status ${node.id}:${node.status}`); graphSubjects.push(node.id); }
  }
  const edgeKeys = new Set();
  for (const edge of edges) {
    const key = `${edge.source}|${edge.target}|${edge.relation}`;
    if (edgeKeys.has(key)) { graphErrors.push(`duplicate edge ${key}`); graphSubjects.push(edge.source, edge.target); }
    edgeKeys.add(key);
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) { graphErrors.push(`missing edge endpoint ${key}`); graphSubjects.push(edge.source, edge.target); }
    if (edge.source === edge.target) { graphErrors.push(`self edge ${key}`); graphSubjects.push(edge.source); }
    if (!EDGE_TYPES.includes(edge.relation)) { graphErrors.push(`invalid edge relation ${key}`); graphSubjects.push(edge.source, edge.target); }
  }
  const eventIds = events.map((event) => event.id);
  if (new Set(eventIds).size !== eventIds.length) {
    graphErrors.push("duplicate event IDs");
    graphSubjects.push(...eventIds.filter((id, index) => eventIds.indexOf(id) !== index));
  }
  const operationIds = events.map((event) => event.operation_id);
  if (new Set(operationIds).size !== operationIds.length) {
    graphErrors.push("duplicate event operation IDs");
    graphSubjects.push(...events.filter((event, index) => operationIds.indexOf(event.operation_id) !== index).map(event => event.id));
  }
  for (const event of events) {
    const invalid = validateAgainst(processRoot, "event.schema.json", event, `event ${event.id}`);
    if (invalid.length) { graphErrors.push(`invalid event ${event.id}: ${invalid[0]}`); graphSubjects.push(event.id); }
    if (event.goal_id !== goalId) { graphErrors.push(`event ${event.id} has wrong goal ID`); graphSubjects.push(event.id); }
  }
  const nonterminal = nodes.filter((node) => node.type === "work_item" && !WORK_SETTLED.includes(node.status));

  const staleEvidence = [];
  // A closed goal is judged on the wording it closed on (`closedOnStatements`);
  // every other subject, and every goal in flight, on its attributes now.
  const closedOn = closedOnStatements(goal, events);
  const judgedNodes = closedOn.size
    ? nodes.map((node) => (node.type === "constraint" && closedOn.has(node.id)
      ? { ...node, attributes: { ...node.attributes, statement: closedOn.get(node.id) } }
      : node))
    : nodes;
  const judgedMap = closedOn.size ? new Map(judgedNodes.map((node) => [node.id, node])) : nodeMap;
  const passing = nodes.filter((node) => {
    if (node.type !== "evidence" || node.status !== "verified" || node.attributes?.verdict !== "pass" || node.attributes?.admissible === false) return false;
    const subject = judgedMap.get(node.attributes?.subject_id);
    if (!subject || !fingerprintSpeaksFor(node.attributes?.fingerprint, subject.attributes || {})) {
      staleEvidence.push(node.id);
      return false;
    }
    if (!edges.some((edge) => edge.source === node.id && edge.target === subject.id && edge.relation === "verifies")) return false;
    // Same rule as composition evidence: a later current fail on this subject
    // is the current belief. An earlier fingerprint-current pass must not cover it.
    return subjectHasCurrentPass(subject, judgedNodes, judgedMap, edges);
  });
  const covered = new Set(passing.map((node) => node.attributes.subject_id));
  const kinds = new Set(passing.map((node) => node.attributes.kind));
  const triggers = new Set(goal.risk?.triggers || []);
  const releasesRoot = paths.releasesRoot(workspace);
  let deployed = false;
  if (existsSync(releasesRoot)) {
    for (const name of readdirSync(releasesRoot).filter((item) => item.endsWith(".json"))) {
      try {
        const release = readJson(join(releasesRoot, name));
        if (release.status === "deployed" && (release.goal_ids || []).includes(goalId)) deployed = true;
      } catch (error) {
        graphErrors.push(`unreadable release ${name}: ${error.message}`);
      }
    }
  }

  const checks = [];
  /**
   * A goal that was given up on is not expected to have proved anything. Once it
   * is `cancelled` or `migrated`, every completion predicate becomes
   * inapplicable, so refusing a goal does not leave a permanently red audit
   * behind it — and the errors are dropped rather than reported against a claim
   * nobody is making any more.
   *
   * `graph_integrity` is exempt from the exemption. Corrupt state is corrupt
   * whatever the goal's status, and every other check reads the same nodes, so
   * silencing it would hide the one failure that means the rest are unreliable.
   */
  const abandoned = ["cancelled", "migrated"].includes(goal.status);
  const check = (id, applicable, errors, subjects = [goalId]) => {
    const exempt = abandoned && id !== "graph_integrity";
    const effective = applicable && !exempt;
    checks.push({ id, applicable: effective, passed: !effective || errors.length === 0, errors: exempt ? [] : errors });
    if (typeof describeCheck === "function" && effective && errors.length) {
      // Display is optional: a broken hook cannot alter validation or its inputs.
      try { describeCheck(id, [...new Set(subjects.filter(subject => typeof subject === "string"))]); } catch { /* retain the canonical check */ }
    }
  };
  check("graph_integrity", true, graphErrors, graphSubjects);
  check("work_terminal", true, nonterminal.map((node) => `work in flight: ${node.id} (${node.status})`), nonterminal.map(node => node.id));
  check("criterion_evidence", true, (goal.success || []).filter((item) => !covered.has(item.id)).map((item) => `${item.id} lacks current passing evidence`), (goal.success || []).filter(item => !covered.has(item.id)).map(item => item.id));
  check("constraint_evidence", (goal.constraints || []).length > 0, (goal.constraints || []).filter((item) => !covered.has(item.id)).map((item) => `${item.id} lacks current passing evidence`), (goal.constraints || []).filter(item => !covered.has(item.id)).map(item => item.id));
  const blockingFindings = nodes.filter((node) => node.type === "finding" && !FINDING_CLOSED.includes(node.status) && node.attributes?.blocking);
  check("blocking_findings", true, blockingFindings.map((node) => `blocking finding ${node.id}`), blockingFindings.map(node => node.id));
  const decisionSubjects = [];
  const supersededAmendments = [];
  check("pending_decisions", true, pendingDecisionObligations(graph, decisionSubjects, goal, events, supersededAmendments), decisionSubjects);
  supersededAmendments.sort((left, right) => left.decision_id.localeCompare(right.decision_id));
  check("invalidation_closure", true, [
    ...nodes.filter((node) => node.status === "invalidated").map((node) => `invalidated node ${node.id}`),
  ], nodes.filter(node => node.status === "invalidated").map(node => node.id));
  /**
   * A goal that preserved a behavior cannot close while an open bug says that
   * behavior is false. `stampVerifiedBehaviors` matches the constraint's wording
   * against the behavior's, so closing here would skip the stamp silently and
   * leave the behavior neither verified nor corrected. Refusing names the amend
   * that clears it instead of letting the goal close into that gap.
   *
   * A record that will not parse is a failed check, not a thrown command: the
   * question "does this behavior carry a defect" cannot be answered, so the
   * goal must not close — but `validateGoal` is what `gdd status` calls, and
   * throwing here made a corrupt file take the goal's whole status view down
   * with it, leaving no way to see what the check was even complaining about.
   * The check keeps refusing; it just says why now.
   */
  const defective = [];
  const defectiveSubjects = [];
  for (const constraint of goal.constraints || []) {
    if (!constraint.behavior_id || !existsSync(paths.behavior(workspace, constraint.behavior_id))) continue;
    let record;
    try {
      record = readBehavior(workspace, constraint.behavior_id);
    } catch {
      // The parse error itself is reported by `unreadableBehaviors`, which
      // `status` prints beside this check.
      defectiveSubjects.push(constraint.behavior_id);
      defective.push(`${constraint.behavior_id} could not be read, so whether it carries a defect is unknown; `
        + `repair ${relative(workspace, paths.behavior(workspace, constraint.behavior_id))}`);
      continue;
    }
    if (record.defect) {
      defectiveSubjects.push(constraint.behavior_id);
      defective.push(`${constraint.behavior_id} carries a reported defect; correct it and clear the mark with `
        + `\`behavior amend --behavior ${constraint.behavior_id} --statement "…" --resolves-defect\``);
    }
  }
  const liveGoal = !["satisfied", "accepted", "cancelled", "migrated"].includes(goal.status);
  check("preserved_behavior_defects", liveGoal && (defective.length > 0 || (goal.constraints || []).some((item) => item.behavior_id)), liveGoal ? defective : [], defectiveSubjects);
  /**
   * The same shape for a conflict (S9): a goal preserving a behavior that is
   * in open contradiction with, or duplicates, another cannot close until
   * the pair is resolved -- it would be promising to keep a rule the catalog
   * itself says may be wrong. The message names the three resolution
   * commands and the goal the conflict was recorded under, since that goal,
   * not this one, is where the resolution belongs. An unreadable record is
   * already reported by `preserved_behavior_defects` above, so it is not
   * repeated here.
   */
  const conflicted = [];
  const conflictSubjects = [];
  // Read from either side of the pair (`openConflictCounterparts`): a
  // preserved behavior whose own entry was edited away is still in open
  // conflict when the other record names it, and this check must not be the
  // one place that reads a single side.
  const preservedIds = (goal.constraints || []).map((item) => item.behavior_id).filter(Boolean);
  const catalogRecords = preservedIds.length ? readableBehaviors(workspace).records : [];
  for (const constraint of goal.constraints || []) {
    if (!constraint.behavior_id || !existsSync(paths.behavior(workspace, constraint.behavior_id))) continue;
    let record;
    try {
      record = readBehavior(workspace, constraint.behavior_id);
    } catch {
      continue;
    }
    for (const entry of openConflictCounterparts(catalogRecords, record.id)) {
      conflictSubjects.push(constraint.behavior_id, entry.with, entry.goal_id);
      conflicted.push(`${constraint.behavior_id} is in open ${entry.kind} with ${entry.with}, recorded under ${entry.goal_id}; resolve it with `
        + `\`behavior amend --behavior <the wrong record> --statement "…" --resolves-conflict <the other> --goal ${entry.goal_id}\`, `
        + `\`behavior report-defect --behavior <the wrong record> --report "…" --resolves-conflict <the other> --goal ${entry.goal_id}\`, or `
        + `\`behavior remove --behavior <the duplicate> --superseded-by <the other> --reason "…" --approved-by … --goal ${entry.goal_id}\``);
    }
  }
  check("preserved_behavior_conflicts", liveGoal && (conflicted.length > 0 || (goal.constraints || []).some((item) => item.behavior_id)), liveGoal ? conflicted : [], conflictSubjects);
  /**
   * A goal owes every defect it started to fix something at close, not only
   * at start: each behaviour in goal.resolves must be retired outright, or
   * active with no .defect block. goal.resolves is the promise; a --from-defect
   * root is owed unconditionally, so origin.defect_behavior_id is unioned into
   * the list every time rather than only as a fallback when resolves is empty
   * — union, deduplicated, not a fallback. A --resolves entry that duplicates
   * the root contributes nothing extra either way, but a fallback that fired
   * only on an empty list had a hole: --from-defect B-x --resolves B-y sets
   * resolves: [B-x, B-y], and withdrawing B-x alone left [B-y] non-empty, so
   * the fallback never ran and the root's own obligation silently dropped out
   * — exactly the case B-d4cdeb49 exists to forbid. Unioning closes it: B-x
   * stays owed regardless of what else is in or out of goal.resolves. A goal
   * written before `resolves` existed carries only origin.defect_behavior_id
   * with resolves absent, so the same union still produces the one-item list
   * those 9 snapshots always audited against. Every unresolved behaviour
   * contributes its own error line, so one close attempt names them all
   * rather than stopping at the first. Checked against current state at the
   * close attempt itself - not whether this goal's own work resolved it,
   * since the promise only records which behaviours were named, not a
   * fingerprint of the defect text - and, like preserved_behavior_defects
   * above, inapplicable once the goal is no longer live: a defect reported
   * against a resolved behaviour after this goal already closed is not this
   * goal's claim to answer for.
   */
  const resolvesList = [...new Set([
    ...(goal.resolves || []),
    ...(goal.origin?.defect_behavior_id ? [goal.origin.defect_behavior_id] : []),
  ])];
  const defectErrors = [];
  const defectSubjects = [];
  for (const behaviorId of resolvesList) {
    if (!existsSync(paths.behavior(workspace, behaviorId))) {
      defectSubjects.push(behaviorId);
      defectErrors.push(`${behaviorId} no longer exists`);
      continue;
    }
    /**
     * Same shape as the preserved-behavior loop above, for the same reason: a
     * `goal.resolves` record that will not parse cannot answer "is the defect
     * it named actually gone", so the check fails honestly instead of a parse
     * error taking `validateGoal` — and with it `gdd status` and `gdd next` —
     * down with it. `unreadableBehaviors` already folds `resolvesList` into
     * its own id sweep, so the corrupt file is named there too; this is not a
     * second channel for the same fact.
     */
    let namedBehavior;
    try {
      namedBehavior = readBehavior(workspace, behaviorId);
    } catch {
      defectSubjects.push(behaviorId);
      defectErrors.push(`${behaviorId} could not be read, so whether its defect is resolved is unknown; `
        + `repair ${relative(workspace, paths.behavior(workspace, behaviorId))}`);
      continue;
    }
    if (namedBehavior.status !== "retired" && namedBehavior.defect) {
      defectSubjects.push(behaviorId);
      defectErrors.push(`${behaviorId} is still active and carries a defect; resolve it with `
        + `\`behavior amend --resolves-defect\` or retire it with \`behavior remove\``);
    }
  }
  check("from_defect_resolution", liveGoal && resolvesList.length > 0, liveGoal ? defectErrors : [], defectSubjects);
  const exhaustedWork = nodes.filter((node) => node.type === "work_item"
    && node.status === "failed"
    && Number(node.attributes?.retry_count || 0) >= Number(node.attributes?.retry_limit ?? 3));
  check("retry_exhaustion", true, exhaustedWork.map((node) => `retry exhausted ${node.id}`), exhaustedWork.map(node => node.id));
  const independentApplies = ["medium", "high"].includes(goal.risk?.level)
    || triggers.has("authority_expansion_or_external_commitment")
    || triggers.has("breaking_contract_or_high_blast_radius_migration");
  const independentErrors = [];
  if (independentApplies && ![...kinds].some((kind) => ["independent_review", "specialist_review"].includes(kind))) independentErrors.push("missing independent review evidence");
  if (goal.risk?.level === "high" && !kinds.has("specialist_review")) independentErrors.push("missing specialist review evidence");
  if (triggers.has("breaking_contract_or_high_blast_radius_migration") && ![...kinds].some((kind) => ["compatibility", "migration_rehearsal"].includes(kind))) independentErrors.push("missing compatibility or migration rehearsal evidence");
  check("independent_review", independentApplies, independentErrors);
  // Every goal created once this ships carries the requirement (--legacy-source
  // imports and goals created before this field existed never do), reading by
  // kind alone - the same shape independent_review's own check already has.
  const reviewEvents = loadEvents(paths.goalEvents(workspace, goalId)).events;
  const reviewDiagnosticSubjects = new Map();
  const reviewErrors = outstandingReviewErrors(reviewEvents, goalId, reviewDiagnosticSubjects).filter(error => {
    const assessment = reviewEvents.findLast(event => event.type === "certification.assessed"
      && error === `disputed ignores pending for ${event.payload.subject_id}: ${event.payload.disputed.join(', ')}`);
    if (!assessment?.payload.decision_ids?.length) return true;
    return !assessment.payload.decision_ids.every(id => {
      const decision = graph.nodes.find(node => node.id === id && node.type === "decision");
      return decision?.status === "resolved" && decision.attributes.ignore_disagreement?.subject_id === assessment.payload.subject_id
        && ["accept the ignore", "require a fix"].includes(decision.attributes.choice);
    });
  });
  const reviewSubjects = reviewErrors.flatMap(error => reviewDiagnosticSubjects.get(error) || []);
  for (const evidence of nodes.filter(node => node.type === "evidence" && node.attributes?.kind === "certification")) {
    const provenance = evidence.attributes.certification_provenance;
    const issued = reviewEvents.find(event => event.type === "certification.receipted" && (event.id === provenance?.receipt_event_id
      || (event.payload.subject_id === evidence.attributes.subject_id && event.payload.provenance.transcript_fingerprint === evidence.attributes.transcript_fingerprint)));
    const { receipt_event_id, receipt_fingerprint, ...bound } = provenance || {};
    if ((provenance || issued) && (!provenance || !issued || issued.payload.subject_id !== evidence.attributes.subject_id
      || issued.payload.receipt_fingerprint !== receipt_fingerprint || fingerprint(issued.payload.provenance) !== fingerprint(bound)
      || bound.transcript_fingerprint !== evidence.attributes.transcript_fingerprint
      || typeof bound.effective_verdict !== "string" || bound.effective_verdict.toLowerCase() !== evidence.attributes.verdict)) {
      reviewErrors.push(`certification authentication failed for ${evidence.id}`);
      reviewSubjects.push(evidence.id, evidence.attributes.subject_id);
    }
  }
  for (const subject of new Set(reviewEvents.filter(event => event.type === "certification.receipted").map(event => event.payload.subject_id))) {
    const latest = reviewEvents.findLast(event => event.type === "certification.answered" && event.payload.subject_id === subject);
    if (latest?.payload.assessment && latest.payload.verdict === "FAIL"
      && !supersedingGoalAssessment(reviewEvents, latest, goalId)) {
      reviewErrors.push(`current effective certification failed for ${subject}`);
      reviewSubjects.push(subject);
    }
  }
  for (const subject of new Set(reviewEvents.filter(event => event.type === "certification.report-obsolete").map(event => event.payload.subject_id))) {
    const last = reviewEvents.findLast(event => event.payload?.subject_id === subject && ["certification.report-obsolete", "certification.reviewed", "certification.assessed", "certification.answered"].includes(event.type));
    if (last?.type === "certification.report-obsolete") {
      reviewErrors.push(`current review required for ${subject}`);
      reviewSubjects.push(subject);
    }
  }
  for (const row of requiredRepairs(graph)) {
    if (!row.assessed) {
      reviewErrors.push(`required repair ${row.work.id} needs changes, regression evidence and independent assessment`);
      reviewSubjects.push(row.work.id, row.work.attributes.required_repair.finding_id, row.work.attributes.required_repair.subject_id);
      if (row.work.attributes.required_repair.decision_id) reviewSubjects.push(row.work.attributes.required_repair.decision_id);
      if (row.evidence) reviewSubjects.push(row.evidence.id);
    }
  }
  check("certification_required", goal.certification_required === true || reviewErrors.length > 0,
    [...(goal.certification_required === true && !kinds.has("certification") ? ["missing certification evidence"] : []), ...reviewErrors],
    [...(goal.certification_required === true && !kinds.has("certification") ? [goalId] : []), ...reviewSubjects]);
  const trustApplies = triggers.has("trust_boundary_or_regulated_data_change");
  check("trust_boundary", trustApplies, trustApplies && ![...kinds].some((kind) => ["security_review", "privacy_review"].includes(kind)) ? ["missing security or privacy review evidence"] : []);
  const recoveryApplies = triggers.has("destructive_or_irreversible_effect") || triggers.has("stateful_or_high_consequence_delivery");
  check("recovery", recoveryApplies, recoveryApplies && ![...kinds].some((kind) => ["recovery", "rollback"].includes(kind)) ? ["missing recovery or rollback evidence"] : []);
  const accessibilityApplies = triggers.has("user_facing_interaction_change");
  check("accessibility", accessibilityApplies, accessibilityApplies && !kinds.has("accessibility") ? ["missing accessibility evidence"] : []);
  check("deployment", deployed, deployed && !kinds.has("deployment") ? ["deployed release lacks deployment evidence"] : []);
  // A live goal that launched a rung and has no usage record cannot say what
  // that work cost. Satisfied and accepted goals are left as they were: a
  // historical run is not re-opened by this check.
  const runsFinished = events.filter((event) => event?.type === "run.finished");
  const usageErrors = [];
  const usageSubjects = [];
  if (liveGoal && runsFinished.length) {
    try {
      const recorded = readUsageRecords(processRoot, workspace, [{ kind: "goal", id: goalId }]);
      if (!recorded.records.length) {
        for (const event of runsFinished) {
          const runRole = event.payload?.role ?? "unknown role";
          const node = event.payload?.node ?? "goal";
          usageErrors.push(`run.finished ${event.id} (${runRole} ${node}) has no usage record for this goal`);
          usageSubjects.push(event.id);
          if (event.payload?.node) usageSubjects.push(event.payload.node);
        }
      }
    } catch (error) {
      usageErrors.push(`the usage ledger could not be read: ${error instanceof Error ? error.message : String(error)}`);
      usageSubjects.push(goalId);
    }
  }
  check("usage_recorded", liveGoal && runsFinished.length > 0, usageErrors, usageSubjects);

  // CI asserts structural integrity for work in flight, and full completion only
  // once a goal claims to be finished.
  const effective = ciMode && !["satisfied", "accepted"].includes(goal.status)
    ? checks.filter((item) => item.id === "graph_integrity")
    : checks;
  return { goal_id: goalId, status: goal.status, passed: effective.every((item) => item.passed), checks,
    ...(supersededAmendments.length ? { superseded_amendments: supersededAmendments } : {}) };
}

/* ---------------------------------------------------------- selection */

/** Deterministic next action. Mirrors controller/selection-policy.md exactly. */
/**
 * The trimmed governing set `status` and `next` answer with by default: one
 * entry per grain row -- the changed or scoped path and the grain it was
 * asked at -- holding the behaviors that row kept, each with what `goal
 * close` reasons over: the id, the matched `applies_to` pattern, the
 * disposition, and `added_by` when an addition put it there. The statement
 * and the rest of the grain (affected declarations, per-file reason and
 * counts) ride only under `--full`, which returns the flat rows unchanged.
 *
 * Grouped rather than flat because sixty governing behaviors at two thousand
 * characters each made the default answer a quarter of a megabyte for a
 * reader who needed the ids, and even trimmed, sixty pretty-printed flat rows
 * repeating the same path and grain do not fit the 12,000-character ceiling
 * the plan sets on `status --json` beside the rest of the answer.
 */
// governs: B-b5e5245c, B-88029476
export function governingBehaviorsSummary(rows) {
  const groups = new Map();
  for (const row of rows) {
    const { statement, grain, also_grains: also = [], ...rest } = row;
    // A behavior kept through several paths is listed under each of them,
    // with the pattern that matched that path.
    for (const [kept, matched] of [[grain, rest.matched_path], ...also.map((item) => [item.grain, item.matched_path])]) {
      const key = `${kept?.path ?? ""}\u0000${kept?.grain ?? ""}`;
      if (!groups.has(key)) groups.set(key, { path: kept?.path, grain: kept?.grain, behaviors: [] });
      groups.get(key).behaviors.push({ ...rest, matched_path: matched });
    }
  }
  return [...groups.values()];
}

/**
 * The round a rotating role is on for this goal: one more than the evidence
 * of any kind but certification already recorded anywhere in its graph. Every
 * verify action records evidence, so successive reviews alternate even when
 * each names a different work item or finding. Certification evidence counts
 * toward the certifier's own round (`certify run`), not this one.
 */
// governs: B-a1eb75bb
function reviewRound(graph) {
  return (graph.nodes || []).filter((node) => node.type === "evidence" && node.attributes?.kind !== "certification").length + 1;
}

/** Retained selected-consequence stops precede supported resolutions and routine corrections. */
// governs: B-a119f104, B-11c2cd37, B-df5a75f5
function pendingDecisionSelection(pendingDecisions, decisionAction, unblockedWork, done) {
  if (!decisionAction || !pendingDecisions.length) return null;
  const routes = pendingDecisions.map(node => ({ node, route: decisionAction(node) }));
  const selected = (!unblockedWork && routes.find(row => row.route.human)) || routes.find(row => row.route.run)
    || (!unblockedWork ? routes[0] : null);
  if (!selected) return null;
  const { route, node } = selected;
  return { ...done(route, route.capability, [node.id], route.human), ...(route.run ? { run: route.run } : {}),
    ...(route.propose ? { propose: route.propose } : {}),
    ...(route.withdraw ? { withdraw: route.withdraw } : {}),
    ...(route.unreadable_behaviors?.length ? { unreadable_behaviors: route.unreadable_behaviors } : {}) };
}

/** Unscoped requests hold the goal; scoped requests hold their dependent subjects. */
// governs: B-a119f104
export function decisionBlocksSubject(graph, decisionId, subjectId) {
  if (!subjectId || !graph.edges.some(edge => edge.relation === "blocked_by" && edge.target === decisionId)) return true;
  const pending = [subjectId];
  const seen = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (id === decisionId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    pending.push(...graph.edges.filter(edge => edge.source === id && ["depends_on", "blocked_by"].includes(edge.relation)).map(edge => edge.target));
  }
  return false;
}

/**
 * The work items repeat-cause rounds still owe a replacement for, in the
 * order first owed: each distinct `work_item` of an answered round's
 * `repeat_cause` until a `work add --derived-from` it is recorded after that
 * round. A later round owes afresh; a discharged round never owes again.
 */
// governs: B-589274ed
export function repeatCauseOwed(events, graph) {
  const owed = [];
  events.forEach((event, index) => {
    if (event.type !== "certification.answered" || !Array.isArray(event.payload?.repeat_cause)) return;
    const items = new Set(event.payload.repeat_cause.map((entry) => entry?.work_item).filter((id) => typeof id === "string"));
    for (const item of items) {
      const replaced = events.slice(index + 1).some((later) => later.type === "work.added"
        && (graph.edges || []).some((edge) => edge.source === later.payload?.node_id && edge.target === item && edge.relation === "derived_from"));
      if (!replaced && !owed.includes(item)) owed.push(item);
    }
  });
  return owed;
}

/** Where `certify run` records that every certifier rung stayed unreadable for one subject. */
// governs: none
export function reviewerExhaustionPath(workspace, goalId, subject) {
  return join(paths.reviewsRoot(workspace, goalId), `${subject}.exhausted.json`);
}

/** The ladder file's digest and the head commit: what must change before a spent ladder is asked again. */
// governs: none
export function reviewerExhaustionBasis(workspace) {
  const head = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8", env: gitProcessEnv() });
  return {
    models_fingerprint: existsSync(paths.models(workspace)) ? fingerprint(readJson(paths.models(workspace))) : null,
    head: head.status === 0 ? head.stdout.trim() || null : null,
  };
}

/** Certification uses its configured entry point, never an advisor wrapper. */
// governs: B-fe00ae05, B-741b00b7, B-a1eb75bb
function certificationSelection(processRoot, workspace, graph, selected, subject = selected.goal_id) {
  const goalId = selected.goal_id;
  const exhaustedPath = reviewerExhaustionPath(workspace, goalId, subject);
  if (existsSync(exhaustedPath)) {
    let marker = null;
    try { marker = readJson(exhaustedPath); } catch { marker = null; }
    const basis = reviewerExhaustionBasis(workspace);
    if (marker && marker.models_fingerprint === basis.models_fingerprint && marker.head === basis.head) {
      return { ...selected, action: "no_eligible_reviewer", capability: null, role: null, human: true,
        text: "no_eligible_reviewer: every certifier rung returned an unreadable report; change the ladder in .gdd/models.json or commit to the subject before certifying again" };
    }
  }
  const metadata = existsSync(paths.models(workspace))
    // A report: status and next never send a local rung's key (B-6ed246ee).
    ? resolveRotatedLadder(processRoot, workspace, "certifier", certificationRoundFor(graph, subject), process.env, { sendKey: false })
    : null;
  return { ...selected, capability: null, role: "certifier", ladder: metadata?.rungs || [],
    ...(metadata?.rotation ? { rotation: metadata.rotation } : {}),
    ...(metadata ? {} : { ladder_unconfigured: true }),
    run: `./gdd certify run --goal ${goalId}${subject === goalId ? "" : ` --work ${subject}`}` };
}

/**
 * The receipt `certify run` left for this subject when it is still the
 * pending step: an answered PASS or FAIL, unexpired at `now`, and not yet
 * consumed by `evidence record`. Recording it is what certification still
 * needs, so selection names that instead of paying for another certifier run.
 * The receipts file is read in its closed form only; an unreadable file or an
 * entry of any other shape is no live receipt, and selection falls back to
 * `certify run`, which reads the same file and refuses on it loudly.
 * Recorded certification does not settle it unless that record is the newer:
 * a later answer is what the certifier last said, and it may disagree.
 * A receipt that cannot be placed after that record, or a PASS for product code
 * that has since changed, answers `{ recertify: true }`: a certifier must look
 * again. A FAIL stays pending at any commit, because its gaps must be recorded.
 */
// governs: B-fe00ae05
function liveCertificationReceipt(workspace, goalId, subject, now, graph) {
  const path = paths.certifyReceipts(workspace);
  if (!existsSync(path)) return null;
  let receipts;
  try { receipts = readJson(path); } catch { return null; }
  const receipt = receipts && typeof receipts === "object" ? receipts[`${goalId}:${subject}`] : null;
  if (!receipt || typeof receipt !== "object" || receipt.consumed_by_operation_id) return null;
  if (!["PASS", "FAIL"].includes(receipt.verdict)) return null;
  if (typeof receipt.transcript_fingerprint !== "string" || !/^sha256:[0-9a-f]{64}$/.test(receipt.transcript_fingerprint)) return null;
  const expires = typeof receipt.expires_at === "string" ? Date.parse(receipt.expires_at) : NaN;
  if (!Number.isFinite(expires) || expires <= Date.parse(now)) return null;
  const recorded = (graph.nodes || []).filter(node => node.type === "evidence"
    && node.attributes?.kind === "certification" && node.attributes.subject_id === subject)
    .map(node => Date.parse(node.created_at));
  if (recorded.length) {
    const created = typeof receipt.created_at === "string" ? Date.parse(receipt.created_at) : NaN;
    if (!Number.isFinite(created)) return { recertify: true };
    if (!recorded.every(at => created > at)) return null;
  }
  return receipt.verdict === "PASS" && receiptPredatesProduct(workspace, receipt.head_commit) ? { recertify: true } : receipt;
}

/**
 * True when product code changed after the commit a receipt names. Outside git
 * a receipt names null and nothing can move; any other form, or a commit git
 * cannot compare, describes no code known to be current. A receipt carrying no
 * `head_commit` key at all names nothing: the writer always records the key,
 * null outside git, so its absence is a shape this controller never wrote and
 * is not read as the outside-git form.
 */
// governs: B-fe00ae05
function receiptPredatesProduct(workspace, commit) {
  if (commit === null) return false;
  if (typeof commit !== "string" || !/^[0-9a-f]{40,64}$/.test(commit)) return true;
  try { return committedChangesOutsideBookkeeping(workspace, commit, "HEAD").length > 0; } catch { return true; }
}

/**
 * A repair goes to the coder, the role that can change the repository; a
 * reviewer gap asks only for an independent check (the advisor) and an
 * unreadable owner waits for a person. A reviewer gap whose latest advisor
 * run on it ended no_progress goes to the coder instead: the check changed
 * nothing, so what is left needs a change.
 */
// governs: B-68fdf4ef, B-f5eaf13e
function findingRepairRoute(finding, events) {
  const owner = finding.attributes.owner;
  if (owner === "person") return { capability: null, human: true };
  if (owner !== "reviewer") return { capability: "implement", human: false };
  const latest = events.findLast(event => event.type === "run.finished"
    && event.payload?.role === "advisor" && event.payload.node === finding.id);
  if (latest?.payload.status === "no_progress") {
    return { capability: "implement", human: false, details: { reason: "reviewer_no_progress", run_event_id: latest.id } };
  }
  return { capability: "verify", human: false };
}

// governs: B-a744a67d
export const GIT_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The commit the goal's own certification judged, from committed records
 * only: the `head_commit` on the `certification.answered` round a
 * receipt-backed evidence was recorded from (matched by subject and
 * transcript fingerprint), or the `manual_head_commit` a manual record was
 * stamped with. Certifications of work items or sweep batches never count.
 * Returns null when the goal has no passing goal-level certification, and
 * `{ evidence, head, legacy }` otherwise; `legacy` marks manual evidence
 * recorded before the stamp existed, which has no head at all.
 */
// governs: B-a744a67d
function goalCertificationHead(graph, events, goalId) {
  const evidence = (graph.nodes || []).filter((node) => node.type === "evidence" && node.status === "verified"
    && node.attributes?.kind === "certification" && node.attributes.verdict === "pass"
    && node.attributes.admissible !== false && node.attributes.subject_id === goalId).at(-1);
  if (!evidence) return null;
  const attributes = evidence.attributes;
  if (attributes.manual === true) {
    if (!Object.hasOwn(attributes, "manual_head_commit")) return { evidence, head: null, legacy: true };
    return { evidence, head: attributes.manual_head_commit, legacy: false };
  }
  const transcript = attributes.certification_provenance?.transcript_fingerprint ?? attributes.transcript_fingerprint;
  const answered = typeof transcript === "string" ? events.findLast((event) => event.type === "certification.answered"
    && event.payload?.subject_id === attributes.subject_id && event.payload.transcript_fingerprint === transcript) : null;
  return { evidence, head: answered ? answered.payload.head_commit ?? null : null, legacy: false };
}

/**
 * Every workspace path `from..to` changes, relative to the workspace, or null
 * when git cannot diff the pair (an unknown or unreachable commit): a head
 * close cannot compare is not one it may pass. A workspace below the
 * repository root neither names its `.gdd/` from the root nor answers for
 * files outside it.
 */
// governs: B-a744a67d, B-399112e4
export function pathsChangedBetween(workspace, from, to) {
  const diff = spawnSync("git", ["-C", workspace, "diff", "--relative", "--name-only", "-z", "--no-renames", from, to, "--"], {
    encoding: "utf8", env: gitProcessEnv(), maxBuffer: 1 << 28,
  });
  return diff.status === 0 ? diff.stdout.split("\0").filter(Boolean) : null;
}

/** Whether `path` differs between two commits only by `governs:`/`verifies:` comment lines. */
// governs: B-a744a67d
function anchorOnlyChange(workspace, from, to, path) {
  const show = (rev) => {
    const out = spawnSync("git", ["-C", workspace, "show", `${rev}:./${path}`], { env: gitProcessEnv(), maxBuffer: 1 << 28 });
    return out.status === 0 ? decodeWithoutLoss(out.stdout) : null;
  };
  return differsOnlyByAnchorLines(path, show(from), show(to));
}

/**
 * Where the goal's own certification stands against HEAD, read once for both
 * `goal close` and `gdd next` so the two never disagree. `{ mismatch }` names
 * the certified head, the current head and the evidence when the certified
 * head is not a git object id or differs from HEAD by any path outside
 * `.gdd/`; `{ advanced }` lists the paths of a head moved by controller state
 * alone; `{ unbound }` names legacy manual evidence with no stamp; `{}` means
 * nothing to compare (no goal certification, the same head, or outside git).
 */
// governs: B-a744a67d, B-fe00ae05
export function certificationHeadStanding(workspace, graph, events, goalId) {
  const head = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8", env: gitProcessEnv() });
  const closing = head.status === 0 ? head.stdout.trim() || null : null;
  const certified = goalCertificationHead(graph, events, goalId);
  if (!closing || !certified) return {};
  if (certified.legacy) return { unbound: certified.evidence.id };
  const mismatch = { mismatch: { certified_head: certified.head, closing_head: closing, evidence_id: certified.evidence.id } };
  if (typeof certified.head !== "string" || !GIT_OBJECT_ID.test(certified.head)) return mismatch;
  if (certified.head === closing) return {};
  const changed = pathsChangedBetween(workspace, certified.head, closing);
  if (!changed) return mismatch;
  const source = changed.filter((path) => path !== ".gdd" && !path.startsWith(".gdd/"));
  if (source.some((path) => !anchorOnlyChange(workspace, certified.head, closing, path))) return mismatch;
  return { advanced: changed };
}

/** The commits that keep a goal's certification, in words, for `status`, `next` and `close-check`. */
// governs: B-a744a67d
export const CERTIFICATION_KEEPING_RULE = "A commit keeps the certification when it changes only .gdd/ records or whole-line `governs:`/`verifies:` comments in .js, .mjs, .cjs, .ts, .mts and .cts files; any other change to the code needs certifying again.";

/**
 * Whether the goal's certification still holds at the workspace's HEAD, and
 * which commits would keep it: `{ standing: "holds"|"stale"|"unbound",
 * certified_head, head, keeps, changed_paths? }`, or null when the goal has
 * no certification or there is no git HEAD. `changed_paths` names the paths
 * that make a certification stale. Reads the same standing `goal close` does.
 */
// governs: B-a744a67d
export function certificationKeeping(workspace, graph, events, goalId) {
  const certified = goalCertificationHead(graph, events, goalId);
  if (!certified) return null;
  const head = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8", env: gitProcessEnv() });
  const current = head.status === 0 ? head.stdout.trim() || null : null;
  if (!current) return null;
  const standing = certificationHeadStanding(workspace, graph, events, goalId);
  const base = { certified_head: certified.legacy ? null : certified.head, head: current, keeps: CERTIFICATION_KEEPING_RULE };
  if (standing.unbound) return { standing: "unbound", ...base };
  if (!standing.mismatch) return { standing: "holds", ...base, ...(standing.advanced ? { advanced: standing.advanced } : {}) };
  const changed = typeof certified.head === "string" && GIT_OBJECT_ID.test(certified.head) ? pathsChangedBetween(workspace, certified.head, current) : null;
  const offending = changed ? changed.filter((path) => path !== ".gdd" && !path.startsWith(".gdd/") && !anchorOnlyChange(workspace, certified.head, current, path)) : null;
  return { standing: "stale", ...base, ...(offending ? { changed_paths: offending } : {}) };
}

/**
 * Route unapplied, non-superseded resolved agent amendment decisions to fresh
 * assessment when support is stale/expired or directly to `goal amend --decision --proposal`.
 */
// governs: B-7c72902f
function resolvedAmendmentSelection(owedResolved, amendmentAction, done) {
  if (!amendmentAction || !owedResolved.length) return null;
  const routes = owedResolved.map((node) => ({ node, route: amendmentAction(node) })).filter((row) => row.route);
  const selected = routes.find((row) => !row.route.human) || routes[0];
  if (!selected) return null;
  const { node, route } = selected;
  return { ...done(route, route.capability, [node.id], Boolean(route.human)), ...(route.run ? { run: route.run } : {}) };
}

/**
 * The single bounded action a coordinator should take next for one goal, in priority order.
 */
// governs: B-fe00ae05
// governs: B-c90c9fc0
// governs: B-87f5274c
// governs: B-7c72902f
// governs: B-f03835e5, B-b5e5245c, B-a119f104, B-a1eb75bb, B-27abf4e6, B-293c85b6, B-7b5636b7, B-08aedf05, B-e9f7a55d, B-79881a88, B-9d1b5da9, B-589274ed, B-ea2306b3
export function selectNextAction(processRoot, workspace, goalId, { full = false, governingRows = null, decisionAction = null, amendmentAction = null, now = new Date().toISOString() } = {}) {
  const goal = readJson(paths.goal(workspace, goalId));
  const graph = readJson(paths.graph(workspace, goalId));
  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const audit = validateGoal(processRoot, workspace, goalId);
  /**
   * `governing_behaviors` rides on every answer, because the question it
   * answers — what rules govern the code this goal is touching — is one an
   * agent needs before the edit, not only at the action that happens to be
   * next. Omitted when empty, the same convention `open_findings` follows
   * below. Computed here rather than at the top: `done` is called exactly
   * once per selection, so the catalog is read once per command.
   */
  /**
   * Catalog records this selection tried to read and could not, from a sweep
   * `unreadableBehaviors` would not otherwise reach: the capture-or-close
   * advisory below reads the whole catalog whether or not this goal touches any
   * path, and a goal with settled work but no recorded diff scans nothing else.
   */
  const skippedBehaviors = [];
  const deferredDecisions = [];
  const done = (reason, capability, nodeIds = [], human = false) => {
    // A caller that already computed this goal's rows in the same read (status)
    // hands them in, so the reach analysis runs once per command, not twice.
    const rows = governingRows ?? governingBehaviors(workspace, goal, graph);
    const governing = full ? rows : governingBehaviorsSummary(rows);
    // The records that list could not read, so a shorter list than the catalog
    // would give is visible as such rather than passing for the whole answer.
    const unreadable = unreadableBehaviors(workspace, goal, graph, skippedBehaviors);
    return {
      goal_id: goalId, action: reason.action, reason: reason.text, capability,
      ...roleAndLadder(processRoot, workspace, capability, process.env, reviewRound(graph)),
      node_ids: nodeIds, human_authorization_required: human,
      ...(deferredDecisions.length ? { decisions_pending: [...deferredDecisions] } : {}),
      ...(governing.length ? { governing_behaviors: governing } : {}),
      ...(unreadable.length ? { unreadable_behaviors: unreadable } : {}),
    };
  };

  if (["paused", "cancelled", "migrated"].includes(goal.status)) {
    return done({ action: "none", text: `goal is ${goal.status}` }, null);
  }
  const completed = ["satisfied", "accepted"].includes(goal.status);
  const adjudications = pendingAdjudications(graph);
  const pendingDecisions = nodes.filter((node) => node.type === "decision" && node.status === "pending");
  const repairs = requiredRepairs(graph);
  const integrity = audit.checks.find((item) => item.id === "graph_integrity");
  if (!integrity.passed) {
    return done({ action: "repair_state", text: "canonical state is inconsistent" }, "clarify", integrity.errors.slice(0, 10));
  }
  const recoveryScope = completed ? repairRecoveryScope(graph) : null;
  const invalidated = nodes.filter((node) => node.status === "invalidated"
    && (!completed || recoveryScope.has(node.id)));
  if (invalidated.length) {
    return done({ action: "revalidate", text: "an invalidated premise blocks progress" }, "verify", invalidated.map((node) => node.id));
  }
  /**
   * A scoped request pauses its subjects and dependents on any eligible goal.
   * Other ready or active work remains eligible, with the decision visible
   * as decisions_pending; pending_decisions still holds completion.
   */
  const pendingIds = new Set(pendingDecisions.map((node) => node.id));
  const waitsOnDecision = (node) => pendingDecisions.some(decision => decisionBlocksSubject(graph, decision.id, node.id));
  // Only a decision that names what it blocks is scoped; one blocking
  // nothing in particular holds the whole goal, autonomous or not.
  const scoped = (decision) => edges.some((edge) => edge.relation === "blocked_by" && edge.target === decision.id);
  const unblockedWork = pendingDecisions.length && pendingDecisions.every(scoped)
    && nodes.some((node) => node.type === "work_item" && ["ready", "active"].includes(node.status) && !waitsOnDecision(node));
  const decisionSelection = pendingDecisionSelection(pendingDecisions, decisionAction, unblockedWork, done);
  if (decisionSelection) return decisionSelection;
  if (pendingDecisions.length && !unblockedWork) {
    return done({ action: "answer_decision", text: "a human decision is pending" }, "clarify", pendingDecisions.map((node) => node.id), true);
  }
  if (unblockedWork) deferredDecisions.push(...pendingIds);
  const events = loadEvents(paths.goalEvents(workspace, goalId)).events;
  if (!completed && amendmentAction) {
    const owedIds = [];
    pendingDecisionObligations(graph, owedIds, goal, events);
    const owedResolved = owedIds
      .map((id) => nodeMap.get(id))
      .filter((node) => node?.type === "decision" && node.status === "resolved");
    const amendmentSelection = resolvedAmendmentSelection(owedResolved, amendmentAction, done);
    if (amendmentSelection) return amendmentSelection;
  }
  const subjects = [...new Set(events.filter(event => event.type === "certification.report-returned").map(event => event.payload.subject_id))];
  const correction = subjects.map(subject => certificationReviewState(events, subject).pending).find(Boolean);
  if (correction) {
    const selected = done({ action: "correct_certification_report", text: "The retained report needs focused correction" }, null, []);
    const routed = certificationSelection(processRoot, workspace, graph, selected, correction.subject_id);
    if (routed.action === "no_eligible_reviewer") return routed;
    return { ...routed, correction, run:`${routed.run} --correct-report ${correction.transcript_fingerprint}` };
  }
  // A second FAIL for the same cause is re-planned before the coder fixes it
  // again. The items ride on work_items, not node_ids: the planner's progress
  // is a new derived item, never a change to the one it replaces.
  const owed = completed ? [] : repeatCauseOwed(events, graph);
  if (owed.length) {
    return { ...done({ action: "replan_work", text: `certification failed twice for the same cause on ${owed.join(", ")}: add a replacement for each with work add --derived-from` }, "plan", []), work_items: owed };
  }
  if (adjudications.length) return done({ action: "adjudicate_finding", text: "Record a fix or ignore with rationale and evidence, or use finding recover for a historical disposition with recorded carry or waiver history" }, "implement", [adjudications[0].id]);
  const repair = repairs.find(row => !row.assessed
    && !waitsOnDecision(row.work) && !["failed", "invalidated"].includes(row.work.status));
  if (repair) {
    if (repair.ready) {
      const subject = repair.work.attributes.required_repair.subject_id;
      const selected = done({ action: "produce_evidence", text: `required repair ${repair.work.id} needs independent assessment` }, null, [repair.work.id]);
      return certificationSelection(processRoot, workspace, graph, selected, subject);
    }
    const evidenceOwed = ["done", "verified"].includes(repair.work.status);
    return done({ action: evidenceOwed ? "produce_evidence" : repair.work.status === "active" ? "finish_work" : "execute_work", text: `required repair ${repair.work.id}` }, evidenceOwed ? "verify" : "implement", [repair.work.id]);
  }
  // Completed goals permit review recovery, not unrelated work or fresh claims
  // about their ordinary completion predicates. Select the supported review
  // obligations first; only then return the human/terminal fallback.
  if (completed) {
    const failedRepair = repairs.find(row => !row.assessed && row.work.status === "failed");
    if (failedRepair) {
      const exhausted = Number(failedRepair.work.attributes?.retry_count || 0) >= Number(failedRepair.work.attributes?.retry_limit ?? 3);
      return done({ action: exhausted ? "record_finding" : "produce_evidence", text: `required repair ${failedRepair.work.id} failed`, }, "verify", [failedRepair.work.id], exhausted);
    }
    const reviewSubjects = [...new Set(events.filter(event => ["certification.reviewed", "certification.report-obsolete"].includes(event.type)).map(event => event.payload.subject_id))];
    const assessmentSubject = reviewSubjects.find(subject => {
      const latest = events.findLast(event => event.payload?.subject_id === subject
        && ["certification.reviewed", "certification.assessed", "certification.answered", "certification.report-obsolete"].includes(event.type));
      const superseding = supersedingGoalAssessment(events, latest, goalId);
      const assessment = superseding || events.findLast(event => event.type === "certification.assessed" && event.payload.subject_id === subject);
      if (!superseding && ["certification.reviewed", "certification.report-obsolete"].includes(latest.type)) return true;
      // Matching adjudications do not settle an independent residual failure.
      // A superseding goal assessment owns the next review of nested findings.
      if (!superseding && (assessment?.payload.failing?.length || latest.payload.verdict === "FAIL")) return true;
      // A returned transfer or changed disposition needs assessment again even
      // when an older complete assessment remains in the event history.
      return nodes.some(node => node.type === "finding" && node.attributes?.review_id
        && !node.attributes?.post_budget_routed
        && node.attributes.subject_id === subject && node.attributes.adjudication
        && !assessment?.payload.adjudication_bindings?.some(row => row.id === node.id && row.fingerprint === fingerprint(node.attributes.adjudication)));
    });
    if (assessmentSubject) {
      const selected = done({ action: "produce_evidence", text: `independent review required for ${assessmentSubject}` }, null, []);
      return certificationSelection(processRoot, workspace, graph, selected, assessmentSubject);
    }
    return completedGoalAction(workspace, goal, graph, done);
  }
  const blocking = nodes.filter((node) => node.type === "finding" && node.attributes?.blocking && !FINDING_CLOSED.includes(node.status));
  if (blocking.length) {
    const upstream = blocking.slice().sort((a, b) => a.id.localeCompare(b.id))[0];
    const route = findingRepairRoute(upstream, events);
    const selected = done({ action: "repair_finding", text: `blocking finding ${upstream.id}` }, route.capability, [upstream.id], route.human);
    return route.details ? { ...selected, details: route.details } : selected;
  }
  const exhausted = nodes.filter((node) => node.type === "work_item"
    && node.status === "failed"
    && Number(node.attributes?.retry_count || 0) >= Number(node.attributes?.retry_limit ?? 3));
  if (exhausted.length) {
    return done({ action: "record_finding", text: `retry limit exhausted for ${exhausted[0].id}` }, "verify", [exhausted[0].id], true);
  }
  const activeWork = nodes.filter((node) => node.type === "work_item" && node.status === "active" && !waitsOnDecision(node));
  if (activeWork.length) {
    return done({ action: "finish_work", text: `work ${activeWork[0].id} is in progress` }, "implement", [activeWork[0].id]);
  }
  const readyWork = nodes.filter((node) => node.type === "work_item" && node.status === "ready")
    .sort((a, b) => (Number(a.attributes?.priority ?? 99) - Number(b.attributes?.priority ?? 99))
      || (compareInstants(a.created_at, b.created_at) ?? compareTimestamps(a.created_at, b.created_at))
      || a.id.localeCompare(b.id));
  const blockedByDependency = (node) => edges.some((edge) => edge.relation === "depends_on"
    && edge.source === node.id
    && !WORK_SETTLED.includes(nodeMap.get(edge.target)?.status));
  const runnable = readyWork.find((node) => !blockedByDependency(node) && !waitsOnDecision(node));
  const uncovered = [
    ...audit.checks.find((item) => item.id === "criterion_evidence").errors,
    ...audit.checks.find((item) => item.id === "constraint_evidence").errors,
  ].map((text) => text.split(" ")[0]);
  /**
   * A graph with no work at all is a different state from one whose work is
   * finished, and the evidence branch below answers for both. A goal converted
   * from a plan arrives with criteria and constraints and nothing else, so
   * asking for evidence first points at verifying something nobody has built.
   *
   * Advisory in the same way `capture_behavior` is: a goal whose criteria are
   * genuinely met by state that already exists can record evidence without
   * decomposing anything, and no completion predicate consults this.
   */
  if (uncovered.length && !nodes.some((node) => node.type === "work_item")) {
    return done({ action: "decompose_work", text: "the goal has no work items yet" }, "plan", uncovered);
  }
  if (uncovered.length && !runnable) {
    return done({ action: "produce_evidence", text: `${uncovered[0]} lacks current passing evidence` }, "verify", uncovered);
  }
  if (runnable) {
    return done({ action: "execute_work", text: `work ${runnable.id} is ready` }, runnable.attributes?.capability || "implement", [runnable.id]);
  }
  if (uncovered.length) {
    return done({ action: "produce_evidence", text: `${uncovered[0]} lacks current passing evidence` }, "verify", uncovered);
  }
  const failing = audit.checks.filter((item) => item.applicable && !item.passed);
  const receipt = liveCertificationReceipt(workspace, goalId, goalId, now, graph);
  if (receipt?.recertify) {
    const selected = done({ action: "certify_goal", text: "a live certification receipt cannot stand for the current code" }, null);
    return certificationSelection(processRoot, workspace, graph, selected);
  }
  if (receipt) {
    const verdict = receipt.verdict.toLowerCase();
    return { ...done({ action: "record_certification", text: `certify run answered ${receipt.verdict}; its live receipt is not yet recorded` }, null),
      verdict: receipt.verdict, transcript_fingerprint: receipt.transcript_fingerprint, expires_at: receipt.expires_at,
      record: `./gdd evidence record --goal ${goalId} --subject ${goalId} --kind certification --verdict ${verdict} --transcript-fingerprint ${receipt.transcript_fingerprint} --producer <who did the work> --certifier <who answered> --summary <one line>${verdict === "pass" ? " --basis <verified|unfalsified>" : " --repro-command <command>"}` };
  }
  /**
   * The audit passes certification on any recorded certification, while
   * `goal close` also refuses one that judged an older head. With nothing
   * else failing, a moved head is the certification still owed, so it routes
   * the same way the sole `certification_required` failure does. A live
   * receipt is already answered above, so reaching here means there is none.
   */
  const headMismatch = !failing.length && certificationHeadStanding(workspace, graph, events, goalId).mismatch;
  if (headMismatch || (failing.length === 1 && failing[0].id === "certification_required")) {
    const selected = done({ action: "certify_goal", text: headMismatch
      ? `${goalId} was certified at ${headMismatch.certified_head ?? "no recorded head"}, not the current head ${headMismatch.closing_head}` : failing[0].errors[0] }, null);
    return certificationSelection(processRoot, workspace, graph, selected);
  }
  if (failing.length) {
    return done({ action: "produce_evidence", text: `${failing[0].id}: ${failing[0].errors[0]}` }, "verify", []);
  }
  if (readyWork.length) {
    return done({ action: "blocked_on_dependency", text: `all remaining work depends on unfinished work` }, "plan", readyWork.map((node) => node.id));
  }
  /**
   * Everything else passes, so this is the last moment before the goal closes
   * and its graph freezes. If implementation work landed and nothing recorded
   * what rule it established, say so now, while the change is still in hand.
   *
   * Advisory, not a gate: `goal close` does not check this, because plenty of
   * goals legitimately establish no new rule and a completion predicate would
   * only teach people to capture noise to get past it.
   */
  const implemented = nodes.some((node) => node.type === "work_item"
    && IMPLEMENTATION_SETTLED.includes(node.status)
    && ["engineering", "product", "defect", "design"].includes(node.attributes?.kind));
  /**
   * Read through `readableBehaviors` for the same reason `governingBehaviors`
   * is: this is the last read before the goal closes, it runs on `gdd next` and
   * on `gdd status` (which embeds this selection), and an unparseable record
   * three directories away is not a reason to stop answering what to do next.
   * The skipped ids ride out on `unreadable_behaviors`, so an advisory computed
   * over a short catalog never passes for one computed over the whole of it.
   */
  if (implemented) {
    const { records, unreadable } = readableBehaviors(workspace);
    skippedBehaviors.push(...unreadable);
    /**
     * The same three records `enforceBehaviorDelta` counts at close, and for
     * the same reason: a capture with `--goal`, an amendment with `--goal`, or
     * a promise to retire that has been kept. Asking only about captures made
     * the advice contradict the gate — a goal whose honest delta was a
     * correction was told it had recorded no behavior, and the only way to
     * quiet the loop was a redundant capture, which is the noise the advisory
     * exists to avoid. A retirement counts here only once the behavior is
     * actually `retired`, because that is what close checks; an outstanding
     * `--retires` promise is not yet a delta.
     */
    const retired = new Set(records.filter((record) => record.status === "retired").map((record) => record.id));
    const delta = records.some((record) => record.source?.goal_id === goalId
      || (record.amended_by || []).includes(goalId))
      || (goal.retires || []).some((id) => retired.has(id));
    if (!delta) {
      return done({ action: "capture_behavior", text: "this goal changed the application and recorded no behavior delta: capture what it established, amend a statement it made inaccurate, or retire a behavior it removed" }, "document", []);
    }
  }
  return done({ action: "close_goal", text: "every completion predicate passes" }, "verify", []);
}

/** Canonical tracked goal files besides `goal.json` whose presence marks a goal directory rather than a leftover projection. */
// governs: B-1ede1e12
const CANONICAL_GOAL_ARTIFACTS = new Set(["graph.json", "events.jsonl", "registry.json"]);

/**
 * Goal identifiers whose directory under `.gdd/goals` holds canonical goal state.
 *
 * Switching branches away from a goal branch deletes git-tracked goal files
 * while leaving gitignored `goal.md` on disk, so a `GOAL-*` directory lacking
 * `goal.json` and any canonical sibling artifact is skipped instead of crashing
 * callers with `ENOENT`. Unreadable directories and directories with a present
 * `goal.json` (even malformed, conflicted, or symlinked) or canonical sibling
 * artifacts are never swallowed.
 */
// governs: B-1ede1e12
export function listGoals(workspace) {
  const root = paths.goalsRoot(workspace);
  if (!existsSync(root)) {
    try { lstatSync(root); } catch (error) { if (error?.code === "ENOENT") return []; throw error; }
  }
  const entries = readdirSync(root, { withFileTypes: true });
  accessSync(root, fsConstants.R_OK | fsConstants.X_OK);
  const pattern = idPattern("GOAL");
  const goalIds = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !pattern.test(entry.name)) continue;
    const goalDir = paths.goalRoot(workspace, entry.name);
    const goalFile = paths.goal(workspace, entry.name);
    try {
      lstatSync(goalFile);
      goalIds.push(entry.name);
      continue;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (readdirSync(goalDir).some((name) => CANONICAL_GOAL_ARTIFACTS.has(name))) {
      goalIds.push(entry.name);
    }
  }
  return goalIds.sort();
}

// governs: none
export function listIdeas(workspace) {
  return listIdeaIds(workspace);
}

/* ---------------------------------------------------------- behaviors */

// governs: none
export function listBehaviors(workspace) {
  const root = paths.behaviorsRoot(workspace);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => name.endsWith(".json") && BEHAVIOR_ID_PATTERN.test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort();
}

/**
 * Every `.gdd/behaviors/*.json` entry whose stem is not a behavior id: a
 * stray `notes.json` left beside the catalog, or a real record renamed to
 * something like `B-0213321a (copy).json`. `listBehaviors` filters these out
 * before any parse, which is right for its own contract — every caller builds
 * `paths.behavior(workspace, id)` from what it returns, so it must return only
 * ids — but a filter with no report is a silent drop: the record behind such a
 * file is neither refused nor named, just absent from the catalog. B-73358733
 * and B-11c2cd37 both say an unreadable record is reported, and a misnamed
 * file is exactly as unreadable as one that exists under its id and fails to
 * parse, so this is the sibling read that folds it into the same guarantee —
 * shaped like `behaviorReadFailure`'s rows so every consumer of those can
 * concatenate this in without a second shape to handle.
 */
// governs: B-73358733, B-11c2cd37
export function misnamedBehaviorFiles(workspace) {
  const root = paths.behaviorsRoot(workspace);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => name.endsWith(".json") && !BEHAVIOR_ID_PATTERN.test(name.slice(0, -5)))
    .sort()
    .map((name) => ({
      behavior_id: null,
      path: posixRelative(workspace, join(root, name)),
      error: `"${name}" is not a behavior id (expected B-xxxxxxxx.json)`,
    }));
}

// governs: none
const DEFAULT_PROCESS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Lower-hex SHA-256 of UTF-8 bytes of LF-normalized behavior statement text. */
// governs: B-8773b1d7, B-0d1811d8
export function statementFingerprint(statement) {
  return createHash("sha256").update(Buffer.from(lf(String(statement ?? "")), "utf8")).digest("hex");
}

/** Construct a deterministic schema-valid `.gdd/behaviors/verifications.jsonl` entry. */
// governs: B-8773b1d7
export function buildBehaviorVerificationEntry({ behaviorId, goalId, evidenceId, evidenceFingerprint, commit, statement, at }) {
  const statement_fingerprint = statementFingerprint(statement);
  const core = {
    behavior_id: behaviorId,
    goal_id: goalId,
    evidence_id: evidenceId,
    fingerprint: evidenceFingerprint,
    commit: commit ?? null,
    statement_fingerprint,
    at,
  };
  return {
    schema_version: "1.0",
    id: `VER-${fingerprint(core).slice(0, 16)}`,
    ...core,
  };
}

/**
 * Load and validate `.gdd/behaviors/verifications.jsonl`, deduplicating identical `(id, payload)` entries
 * emitted by `merge=union` and failing closed on conflicts, markers, partial lines, invalid UTF-8, or schema errors.
 */
// governs: B-8773b1d7
export function readBehaviorVerifications(workspace, { processRoot = DEFAULT_PROCESS_ROOT } = {}) {
  const filePath = paths.behaviorVerifications(workspace);
  if (!existsSync(filePath)) return { exists: false, entries: [], byBehavior: new Map() };
  const relPath = slashPath(relative(workspace, filePath));
  const bytes = readFileSync(filePath);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    fail("unreadable_state", `cannot read ${relPath}: invalid UTF-8 (${error.message})`, {
      path: relPath, reason: "invalid_utf8",
    });
  }
  refuseConflictedState(filePath, text, "verifications.jsonl contains git conflict markers");
  if (/^\|{7}(?: |$)/m.test(lf(text))) {
    fail("state_file_conflicted", `${relPath} holds a git diff3 conflict marker`, {
      path: relPath, reason: "diff3_conflict_marker",
    });
  }
  if (bytes.length === 0) return { exists: true, entries: [], byBehavior: new Map() };
  if (bytes[bytes.length - 1] !== 10) {
    fail("unreadable_state", `${relPath} has an incomplete last line (missing trailing newline)`, {
      path: relPath, reason: "incomplete_last_line",
    });
  }
  const rawLines = lf(text).slice(0, -1).split("\n");
  const seenById = new Map();
  const entries = [];
  const byBehavior = new Map();
  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index];
    const lineNo = index + 1;
    if (!line.trim()) {
      fail("unreadable_state", `${relPath}:${lineNo} is blank; verifications.jsonl must contain one JSON object per line`, {
        path: relPath, line: lineNo, reason: "blank_line",
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      fail("unreadable_state", `${relPath}:${lineNo} is not valid JSON: ${error.message}`, {
        path: relPath, line: lineNo, reason: "invalid_json",
      });
    }
    const schemaErrors = validateAgainst(processRoot, "behavior-verification.schema.json", parsed, `${relPath}:${lineNo}`);
    if (schemaErrors.length) {
      fail("unreadable_state", `${relPath}:${lineNo} fails behavior-verification.schema.json: ${schemaErrors.join("; ")}`, {
        path: relPath, line: lineNo, reason: "schema_violation", errors: schemaErrors,
      });
    }
    const existing = seenById.get(parsed.id);
    if (existing) {
      if (stable(existing) === stable(parsed)) continue;
      fail("verification_log_conflict", `${relPath}:${lineNo} reuses ${parsed.id} with differing payload`, {
        path: relPath, line: lineNo, verification_id: parsed.id, behavior_id: parsed.behavior_id,
      });
    }
    seenById.set(parsed.id, parsed);
    entries.push(parsed);
    if (!byBehavior.has(parsed.behavior_id)) byBehavior.set(parsed.behavior_id, []);
    byBehavior.get(parsed.behavior_id).push(parsed);
  }
  return { exists: true, entries, byBehavior };
}

/**
 * Resolve the effective `verified` object for `behavior` from `verifications.jsonl` entries
 * (newest matching `statement_fingerprint` by `Date.parse(at)`, tie-broken lexicographically by `id`),
 * falling back to legacy embedded `behavior.verified` only when zero JSONL entries exist for `behavior.id`.
 */
// governs: B-0d1811d8
export function resolveBehaviorVerification(behavior, entries = []) {
  if (!entries.length) {
    return behavior.verified ? { ...behavior.verified } : null;
  }
  const stmtFp = statementFingerprint(behavior.statement);
  const matching = entries
    .filter((entry) => entry.statement_fingerprint === stmtFp)
    .sort((a, b) => (Date.parse(b.at) - Date.parse(a.at)) || a.id.localeCompare(b.id));
  if (!matching.length) return null;
  const best = matching[0];
  return {
    goal_id: best.goal_id,
    evidence_id: best.evidence_id,
    fingerprint: best.fingerprint,
    at: best.at,
    commit: best.commit,
    statement_fingerprint: best.statement_fingerprint,
  };
}

// governs: none
export function readBehavior(workspace, behaviorId) {
  return readJson(paths.behavior(workspace, behaviorId));
}

/**
 * The whole catalog, for the readers that are projections rather than gates:
 * every record that parses, and the ids of the ones that did not.
 *
 * One helper rather than a `try` at each sweep, because the first repair of
 * this fault guarded `governingBehaviors` and missed the identical read three
 * hundred lines away in `selectNextAction` — a shape that is easy to guard
 * once and easy to forget twice. Every whole-catalog read on a command path
 * that must survive a bad merge goes through here; a reader that must refuse
 * instead calls `readBehavior` directly and lets it throw.
 *
 * The skipped ids are returned, never swallowed: `unreadableBehaviors` turns
 * them into the file names a caller can act on, and `validateBehaviors` still
 * fails the audit on the same file.
 *
 * `misnamed` rides alongside as a parallel field rather than folded into
 * `unreadable`: that list is ids a caller re-derives a path from (via
 * `behaviorReadFailure`), and a misnamed file has no id to give back. Every
 * caller of `unreadable` already has to keep working when this field is
 * absent from older call shapes, so adding to it here is safe; changing what
 * `unreadable` itself holds would not be.
 */
// governs: B-11c2cd37, B-73358733
export function readableBehaviors(workspace) {
  const records = [];
  const unreadable = [];
  for (const behaviorId of listBehaviors(workspace)) {
    try {
      records.push(readBehavior(workspace, behaviorId));
    } catch {
      unreadable.push(behaviorId);
    }
  }
  return { records, unreadable, misnamed: misnamedBehaviorFiles(workspace) };
}

/**
 * The catalog, filtered then nested under the outcomes its behaviors support:
 * area, then outcome, then the behaviors linked to it. A behavior sits under
 * the first outcome it names (its first `supports` id, or the outcome its
 * plumbing protects) so every listing walks each behavior once; the entry
 * carries its whole `supports` list or `plumbing` mark. A behavior with no
 * link sits under `Unlinked`, last. The deprecated `group` is never read here.
 *
 * `outcome` scopes to the supporters and protectors of one outcome and
 * `applies_to` to one code path, because the whole catalog is the wrong
 * answer to "what governs the part I am changing" — which is the question
 * the catalog exists to answer.
 */
// governs: B-8295f54f
// governs: B-73358733, B-11c2cd37, B-0a21398b, B-b36ebd5b, B-0d1811d8
export function behaviorCatalog(workspace, { outcome = null, appliesTo = null, anchoredIds = new Set(), status = null, behavior = null, goal = null, amendedBy = null, skipUnreadable = false } = {}) {
  const root = { name: null, children: [], behaviors: [] };
  const matching = [];
  const allRecords = [];
  const unreadable = [];
  const misnamed = misnamedBehaviorFiles(workspace);
  /**
   * A misnamed file never reaches the loop below — `listBehaviors` already
   * filtered it out — so without this check a deciding caller (skipUnreadable
   * false) would see a catalog quietly short of a record instead of the same
   * refusal an unparseable one under its own id produces. Thrown before the
   * loop rather than folded into it, for the same reason `readBehavior` never
   * runs on these paths: there is no id here to read one of them by.
   */
  if (misnamed.length && !skipUnreadable) {
    throw new Error(`${misnamed[0].path}: ${misnamed[0].error}`);
  }
  for (const behaviorId of listBehaviors(workspace)) {
    /**
     * Throwing is the default because the callers that decide something —
     * `behaviorsEstablishedBy` and `behaviorsAmendedBy`, which tell `goal
     * close` whether this goal produced a delta and whether it addressed an
     * overlap — must not be handed a catalog quietly short of a record.
     * `skipUnreadable` is for the listing itself, which decides nothing: the
     * one command CLAUDE.md tells an agent to run before touching code should
     * still name what governs the path when a merge has broken a neighbouring
     * file, and say which file it could not read.
     */
    let record;
    try {
      record = readBehavior(workspace, behaviorId);
    } catch (error) {
      if (!skipUnreadable) throw error;
      unreadable.push(behaviorId);
      continue;
    }
    // Every readable record, filtered or not: a row's open conflicts are read
    // from either side of the pair, so the counterpart must be in hand even
    // when the filters leave it out of the listing.
    allRecords.push(record);
    if (behavior && record.id !== behavior) continue;
    if (status && record.status !== status) continue;
    // The goal that established the behavior, from `behavior capture --goal`.
    // A behavior captured manually or by backfill has no goal and is never
    // returned by this filter, which is the point: it asks what one goal made true.
    if (goal && (record.source || {}).goal_id !== goal) continue;
    // The goals that corrected the behavior's record, from `behavior amend
    // --goal`. Append-only, unlike `source.goal_id`, because more than one
    // goal can genuinely amend the same behavior over its lifetime.
    if (amendedBy && !(record.amended_by || []).includes(amendedBy)) continue;
    if (outcome && !behaviorLink(record).ids.includes(outcome)) continue;
    // A behavior a `// governs:` anchor in the asked-about file names is
    // answered whether or not its glob reaches the path: the file's own
    // declaration says the rule is decided there, and a glob that has since
    // drifted is a record to correct, not a reason to hide the rule from
    // the reader about to change that declaration.
    if (appliesTo && !anchoredIds.has(record.id) && !(record.applies_to || []).some((path) => pathMatches(path, appliesTo))) continue;
    matching.push(record);
  }
  // Outcome and area records are read tolerantly: a listing names what it
  // could not read (`unreadableOutcomes`) and files an outcome it cannot
  // resolve under its bare id rather than dropping its behaviors.
  const outcomes = matching.some((record) => behaviorLink(record).kind) ? readableOutcomes(workspace) : { records: [], unreadable: [] };
  const areas = outcomes.records.length ? readableAreas(workspace) : { records: [], unreadable: [] };
  const outcomeById = new Map(outcomes.records.map((record) => [record.id, record]));
  const areaById = new Map(areas.records.map((record) => [record.id, record]));
  const unlinked = { name: "Unlinked", children: [], behaviors: [] };
  const nodeFor = (outcomeId) => {
    const record = outcomeById.get(outcomeId);
    const areaId = record ? record.area_id : null;
    const areaName = areaId ? (areaById.get(areaId)?.name || areaId) : "Unresolved outcomes";
    let areaNode = root.children.find((item) => item.area_id === areaId && item.name === areaName);
    if (!areaNode) {
      areaNode = { name: areaName, area_id: areaId, children: [], behaviors: [] };
      root.children.push(areaNode);
    }
    let outcomeNode = areaNode.children.find((item) => item.outcome_id === outcomeId);
    if (!outcomeNode) {
      outcomeNode = {
        name: record ? `${outcomeId} — ${record.statement}` : outcomeId,
        outcome_id: outcomeId,
        ...(record ? { outcome_status: record.status } : {}),
        children: [], behaviors: [],
      };
      areaNode.children.push(outcomeNode);
    }
    return outcomeNode;
  };
  const verifications = readBehaviorVerifications(workspace).byBehavior;
  for (const record of matching) {
    const link = behaviorLink(record);
    const node = link.kind ? nodeFor(link.ids[0]) : unlinked;
    const resolvedVerified = resolveBehaviorVerification(record, verifications.get(record.id) ?? []);
    node.behaviors.push({
      id: record.id,
      statement: record.statement,
      status: record.status,
      applies_to: record.applies_to,
      ...(record.supports && record.supports.length ? { supports: record.supports } : {}),
      ...(record.plumbing ? { plumbing: record.plumbing } : {}),
      ...(resolvedVerified ? { verified: resolvedVerified } : {}),
      // Carried on every listing rather than only on the record. This is the
      // query an agent runs before editing a path, and a behavior it must not
      // defend has to say so here — the agent reading it never sees the report.
      ...(record.defect ? { defect: record.defect } : {}),
      ...(record.superseded_by ? { superseded_by: record.superseded_by } : {}),
      // Open conflicts ride on the listing for the same reason the defect
      // does: an agent about to edit the path must see that two rules over it
      // disagree, and which goal is on the hook to resolve them. Read from
      // either side of the pair, omitted when empty, like the record (S9).
      ...(openConflictCounterparts(allRecords, record.id).length
        ? { conflicts: openConflictCounterparts(allRecords, record.id) } : {}),
    });
  }
  root.children.sort((a, b) => (a.area_id === null) - (b.area_id === null) || a.name.localeCompare(b.name));
  for (const areaNode of root.children) areaNode.children.sort((a, b) => a.name.localeCompare(b.name));
  if (unlinked.behaviors.length) root.children.push(unlinked);
  return {
    count: matching.length, groups: root.children, unreadable, misnamed,
    unreadableOutcomes: [...outcomes.unreadable, ...areas.unreadable],
  };
}

/**
 * A recorded `applies_to` entry is a path or a glob over one: `**` spans
 * directories, `*` stays within one segment, `?` is a single character.
 *
 * Built by scanning the pattern once rather than by chained replacements over
 * the whole string, because each replacement pass can also rewrite text an
 * earlier pass produced — which is how an unescaped `?` previously survived
 * into the expression as a quantifier, silently matching the wrong paths and,
 * when a pattern began with one, throwing a raw SyntaxError that disabled path
 * lookup for the entire catalog.
 */
// governs: B-178af942
export function globToRegExp(pattern) {
  let expression = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*"
      && (index === 0 || pattern[index - 1] === "/")
      && (index + 2 === pattern.length || pattern[index + 2] === "/")) {
      if (pattern[index + 2] === "/") {
        expression += "(?:[^/]+/)*";
        index += 2;
      } else {
        if (expression.endsWith("/")) expression = expression.slice(0, -1);
        expression += "(?:/(?:[^/]+(?:/[^/]+)*))?";
        index += 1;
      }
    } else if (character === "*") {
      expression += "[^/]*";
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += /[.+^${}()|[\]\\]/.test(character) ? `\\${character}` : character;
    }
  }
  return new RegExp(`^${expression}$`);
}

/** One file has one path however it is spelled: `./a/b`, `/a/b`, `a/b/` are all `a/b`. */
// governs: B-178af942
function normalizePath(value) {
  // NFC on both sides, so one filename spelled two ways compares equal: macOS
  // hands back the decomposed form for a name a repository stores composed.
  return String(value).normalize("NFC").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
}

// governs: B-178af942
export function pathMatches(pattern, candidate) {
  const cleanPattern = normalizePath(pattern);
  const cleanCandidate = normalizePath(candidate);
  if (!cleanPattern || !cleanCandidate) return false;
  // A directory names everything beneath it, in both directions: asking about
  // `src/api` finds a behavior scoped to `src/api/limiter.ts`, and asking about
  // `src/api/limiter.ts` finds one scoped to `src/api`.
  if (cleanCandidate === cleanPattern) return true;
  if (cleanCandidate.startsWith(`${cleanPattern}/`) || cleanPattern.startsWith(`${cleanCandidate}/`)) return true;
  try {
    return globToRegExp(cleanPattern).test(cleanCandidate);
  } catch {
    return false; // an uncompilable pattern names nothing; validateBehaviors reports it
  }
}

// governs: B-8430366d
export function pathsMayOverlap(left, right) {
  const literalPrefix = (value) => {
    const segments = normalizePath(value).split("/");
    const firstWildcard = segments.findIndex((segment) => /[?*]/.test(segment));
    return firstWildcard < 0 ? segments : segments.slice(0, firstWildcard);
  };
  const a = literalPrefix(left);
  const b = literalPrefix(right);
  const contains = (short, long) => short.every((segment, index) => segment === long[index]);
  return contains(a, b) || contains(b, a);
}

/**
 * The paths a goal has recorded as changed, harvested from its own graph.
 *
 * Read here, in the read-only query layer, rather than in `staleness.mjs`
 * where it used to live: `selectNextAction` needs it to answer what governs
 * the code a goal is working in, and `staleness.mjs` already imports this
 * module, so the other direction would be a cycle. `staleness.mjs` re-exports
 * it, so every caller keeps the import it had.
 */
// governs: B-74adcaf1
// governs: B-4320ae4e
export function sourceChangePaths(graph) {
  const found = [];
  for (const node of graph.nodes || []) {
    // Defensive at the point of dereference: this also reads the cancelled
    // goal's own graph, where a malformed node would crash the command whose
    // refusals are its safety mechanism.
    if (!node || typeof node !== "object") continue;
    if (node.type !== "source_change") continue;
    // A retired node is not a claim about what changed any more. Without this a
    // node recorded in error could never be taken back: `goal close` reads these
    // and there is no command that deletes a node.
    if (["superseded", "invalidated"].includes(node.status)) continue;
    const attrs = node.attributes || {};
    /**
     * Only what was actually asserted as a path. The title used to be harvested
     * whenever it contained a `.` or a `/`, which turned an ordinary descriptive
     * title — "Rewrote lib/limiter.mjs for speed" — into a claim that the goal
     * changed a file of that name. It passes every format rule, matches nothing,
     * and so closes the goal over the behaviours governing the file it names.
     * A title is a label; only `paths` and `path` are assertions.
     *
     * Non-strings are dropped rather than coerced: `String({...})` is
     * "[object Object]", which is a valid-looking path that hides whatever was
     * inside it.
     */
    for (const entry of [].concat(attrs.path || [], attrs.paths || [])) {
      if (typeof entry === "string") found.push(entry);
    }
  }
  return found;
}

/**
 * What a goal has so far done about a behavior governing its paths. The order
 * is the precedence `governingBehaviors` applies: a behavior this goal
 * established or amended is addressed by that fact whatever else is recorded,
 * a promised retirement outranks a preservation, and `undisposed` is what is
 * left when the goal has said nothing about it yet.
 *
 * `unaffected` is the one value that cannot be read from goal state: it is a
 * close-time flag, recorded on the `goal.satisfied` event, so it appears only
 * once the goal is closed.
 */
// governs: B-88029476
export const BEHAVIOR_DISPOSITIONS = ["established", "amended", "retired", "preserved", "unaffected", "undisposed"];

/**
 * The code a goal is working in: what it has recorded as changed, plus what it
 * declared in `scope.in`. One definition, because two consumers ask the same
 * question from opposite ends — `governingBehaviors` asks which behaviors match
 * this goal's paths, and `goalsGovernedByBehavior` asks which goals' paths a
 * behavior matches. A second copy would let the fan-out miss exactly the goals
 * the projection would have shown.
 */
// governs: B-88029476
function goalTouchedPaths(goal, graph) {
  return [...new Set([...sourceChangePaths(graph), ...(goal.scope?.in || [])]
    .filter((value) => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean))];
}

/**
 * Both event shapes: a plain id, and the object form carrying its reason.
 *
 * `pendingEvent` is the `goal.satisfied` event a commit is about to append but
 * has not appended yet. The projection is written inside that same commit,
 * before the event line reaches disk, so reading only the log there would
 * render every waiver as `undisposed` — the one word the mechanism uses to mean
 * "this goal never said anything about this rule" — for the whole
 * satisfied-but-not-accepted window a person reads the document in.
 */
// governs: B-88029476, B-947e5c4c, B-67c7817e
function unaffectedBehaviorIds(workspace, goalId, pendingEvent = null) {
  const { events } = loadEvents(paths.goalEvents(workspace, goalId));
  // behavior id -> the outcome whose waiver answered it, or null for a
  // per-behavior `--unaffected` waiver.
  const found = new Map();
  for (const event of pendingEvent ? [...events, pendingEvent] : events) {
    if (event.type !== "goal.satisfied") continue;
    for (const entry of event.payload?.unaffected || []) {
      if (typeof entry === "string") found.set(entry, null);
      else if (entry && typeof entry.behavior_id === "string") found.set(entry.behavior_id, null);
    }
    // `--unaffected-outcome` waivers: each records the behaviors it answered.
    for (const entry of event.payload?.unaffected_outcomes || []) {
      for (const behaviorId of entry?.behavior_ids || []) {
        if (typeof behaviorId === "string" && !found.has(behaviorId)) found.set(behaviorId, entry.outcome_id || null);
      }
    }
  }
  return found;
}

/**
 * The `grain` rows the closing goal recorded (S6): one per changed path,
 * naming whether close narrowed onto declarations or reasoned about the whole
 * file. Same `pendingEvent` convention as `unaffectedBehaviorIds`, for the
 * same reason -- `goal.md` is rewritten inside the commit that appends the
 * `goal.satisfied` event, before that event reaches disk.
 *
 * The most recent `goal.satisfied` event wins rather than every event's rows
 * being unioned: a later close reasoned about the paths as they stood at that
 * close, and a stale row from an earlier one before this goal was reopened
 * would misdescribe the code as it is now.
 *
 * Guarded the same way `unaffectedBehaviorIds` is guarded inside
 * `governingBehaviors`: the log is read only while a close is being committed
 * (`pendingEvent`) or the goal is `satisfied`/`accepted`. Without this, a goal
 * `work add --kind defect` reopened to `active` kept rendering its previous
 * close's Grain table as though it still described the code, and every
 * commit and every `gdd next` paid an event-log scan this row never needed
 * outside the satisfied/accepted window.
 */
// governs: B-501953cd
export function grainRows(workspace, goal, pendingEvent = null) {
  const closing = pendingEvent?.type === "goal.satisfied";
  if (!closing && !["satisfied", "accepted"].includes(goal.status)) return [];
  const { events } = loadEvents(paths.goalEvents(workspace, goal.id));
  let rows = [];
  for (const event of closing ? [...events, pendingEvent] : events) {
    if (event.type !== "goal.satisfied") continue;
    if (Array.isArray(event.payload?.grain)) rows = event.payload.grain;
  }
  return rows;
}

/**
 * The `applies_to` pattern of `record` that matches `path`, the same
 * "directory names everything beneath it, in both directions" reading
 * `pathMatches` implements — or `null` if none does. Kept separate from
 * `pathMatches` itself (a boolean) because callers here need the pattern text
 * for `matched_path`, not just whether one exists.
 */
// governs: none
function matchingPattern(record, path) {
  return (record.applies_to || []).find((pattern) => pathMatches(pattern, path)) || null;
}

/**
 * `narrowBehaviorOverlap`'s `perFileCandidates` and `lookupActiveBehavior`
 * inputs, built from the same active-record set `governingBehaviors` has
 * always read — defect-carrying records included. This is the one deliberate
 * difference from `enforceBehaviorOverlap`'s inputs at close (which exclude a
 * defect-carrying record via `overlappingBehaviors`/`lookupActiveBehaviorForNarrowing`):
 * a behavior with an open bug still governs the path until the bug is fixed,
 * and an agent reading `gdd status` before an edit needs to see that it does.
 * Everything else about the narrowing this drives is identical to close's.
 */
// governs: none
function activeCandidateSet(workspace) {
  return readableBehaviors(workspace).records.filter((record) => record.status === "active");
}

/**
 * The per-file marker `grainRows`/`narrowBehaviorOverlap` would produce, for a
 * path this projection never hands to the narrowing at all — see
 * `governingBehaviors`' `reason` argument for why.
 */
// governs: none
function perFileGrainRow(path, candidates, reason) {
  return { path, grain: "file", reason, per_file: candidates.length, asked: candidates.length };
}

/**
 * The behaviors governing the code this goal is working in, and what the goal
 * has so far done about each — the question `goal close` asks at the end,
 * answered from the beginning, while there is still time to act on it.
 *
 * Paths come from the goal's recorded `source_change` nodes and its declared
 * `scope.in`. Scope matters most at the start, when a goal has changed nothing
 * yet and a recorded diff would say nothing; recorded changes matter most
 * later, when they are what close will actually read.
 *
 * A recorded `source_change` path runs through `narrowBehaviorOverlap`, over
 * `goal.base_commit`, exactly the way `enforceBehaviorOverlap` narrows it at
 * close (S7): `gdd status` and `gdd next` are meant to report the same kept
 * set close would ask about, not a wider per-file one that only gets narrowed
 * down at the end. A path that appears only in `scope.in` — declared but not
 * yet touched — stays at file grain: there is no diff yet for anything to
 * narrow onto, and the behaviors governing an area are exactly what an agent
 * needs to read before making one.
 *
 * A genuine git or filesystem failure from the narrowing (`git_failed` /
 * `read_failed`) does not refuse here the way it does at close: this is a
 * projection, not a gate, and a corrupt object three commits back is not a
 * reason for `gdd status` to stop answering. The affected path falls back to
 * file grain with `reason: "git_failed"` and every other path keeps going —
 * each recorded path is narrowed on its own rather than as one batch, so one
 * path's failure cannot swallow another path's result.
 *
 * Computed live on every call rather than read from a snapshot, which is what
 * makes it apply to a goal that was already active before this existed. It
 * decides nothing and refuses nothing: every consumer is a projection.
 *
 * `pendingEvent` lets the writer of a `goal.satisfied` event hand it in before
 * it is appended, so the projection written in that same commit shows the
 * waivers the close actually recorded rather than reading them back from a log
 * line that does not exist yet.
 */
// governs: B-2eb7f810, B-88029476, B-947e5c4c, B-67c7817e, B-18abff70
export function governingBehaviors(workspace, goal, graph, { pendingEvent = null } = {}) {
  const touched = goalTouchedPaths(goal, graph);
  if (!touched.length) return [];
  const preserved = new Set((goal.constraints || []).map((item) => item.behavior_id).filter(Boolean));
  const retires = new Set(goal.retires || []);
  // Only read once the goal has closed, because that is the only point at
  // which a `goal.satisfied` event exists to read. A goal still in flight is
  // spared the event-log scan on every `gdd next`.
  const closing = pendingEvent?.type === "goal.satisfied";
  const waived = closing || ["satisfied", "accepted"].includes(goal.status)
    ? unaffectedBehaviorIds(workspace, goal.id, closing ? pendingEvent : null) : new Map();

  /**
   * A record that will not parse is skipped rather than thrown from. This is a
   * projection, and it is now read on the hot paths — every `GoalTx.commit`,
   * `status`, `next`, `goal start --in`, `gdd render` — so a single unparseable
   * file (a merge conflict in `.gdd/behaviors/*.json` is the realistic way it
   * happens) would otherwise refuse `unreadable_state` on every command in the
   * workspace, `gdd render` included: the one tool that repairs projections,
   * and the documented route out. Fail-open matches the rest of the mechanism —
   * behavior-policy.md says this surface is visibility only and refuses
   * nothing.
   *
   * Silence would be the wrong kind of open, so the skipped ids are reported
   * beside these rows by `unreadableBehaviors` below, and `validateBehaviors`
   * still fails the audit on the same file.
   */
  const active = activeCandidateSet(workspace);
  const perFileCandidates = (path) => active
    .filter((record) => matchingPattern(record, path))
    .map((record) => ({ ...record, matched_path: matchingPattern(record, path) }));
  const lookupActiveBehavior = (id) => active.find((record) => record.id === id) || null;

  const sourceChanged = [...new Set(sourceChangePaths(graph)
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .filter(Boolean))];
  const sourceChangedSet = new Set(sourceChanged);
  const scopeOnly = [...new Set((goal.scope?.in || [])
    .filter((value) => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean))].filter((path) => !sourceChangedSet.has(path));

  const kept = new Map(); // behavior id -> { ...record, matched_path, changed_path, added_by?, grain }
  // One row per behavior, kept through the first path that kept it; every
  // further path that also keeps it is remembered on the row (`also_grains`)
  // so the per-path summary can list it under each of them.
  const keepFrom = (behaviors, grainRow) => {
    for (const behavior of behaviors) {
      const held = kept.get(behavior.id);
      if (!held) {
        kept.set(behavior.id, { ...behavior, grain: grainRow, also: [] });
      } else if (held.grain?.path !== grainRow?.path && !held.also.some((item) => item.grain?.path === grainRow?.path)) {
        held.also.push({ matched_path: behavior.matched_path, grain: grainRow });
      }
    }
  };

  // One git process for every base version this goal's recorded paths will
  // need, ahead of the per-path loop below -- narrowing each path on its own
  // (so one path's failure can't swallow another's result, per this
  // function's own docstring) would otherwise mean one `git show` per path.
  // The same base `goal close` narrows from (B-18abff70): the merge base with
  // the integration branch, or base_commit with the reason it fell back.
  const base = sourceChanged.length ? narrowingBase(workspace, goal) : { commit: goal.base_commit };
  prefetchBaseVersions(workspace, base.commit, sourceChanged);
  for (const path of sourceChanged) {
    try {
      const result = narrowBehaviorOverlap(workspace, base.commit, [path], perFileCandidates, lookupActiveBehavior,
        (record) => openConflictCounterparts(active, record.id));
      const grainRow = result.grain[0] ? { ...result.grain[0], ...narrowedFromFields(base) }
        : perFileGrainRow(path, perFileCandidates(path), "no_grain_reported");
      keepFrom(result.behaviors, grainRow);
    } catch (error) {
      if (!(error && ["git_failed", "read_failed"].includes(error.code))) throw error;
      const candidates = perFileCandidates(path);
      keepFrom(candidates, perFileGrainRow(path, candidates, "git_failed"));
    }
  }
  for (const path of scopeOnly) {
    const candidates = perFileCandidates(path);
    keepFrom(candidates, perFileGrainRow(path, candidates, "scope_in"));
  }

  const rows = [];
  for (const behavior of kept.values()) {
    const disposition = (behavior.source || {}).goal_id === goal.id ? "established"
      : (behavior.amended_by || []).includes(goal.id) ? "amended"
        : retires.has(behavior.id) ? "retired"
          : preserved.has(behavior.id) ? "preserved"
            : waived.has(behavior.id) ? "unaffected"
              : "undisposed";
    rows.push({
      behavior_id: behavior.id, statement: behavior.statement, matched_path: behavior.matched_path, disposition,
      // Waived by a per-outcome answer rather than one naming the behavior.
      ...(disposition === "unaffected" && waived.get(behavior.id) ? { via_outcome: waived.get(behavior.id) } : {}),
      grain: behavior.grain,
      ...(behavior.also.length ? { also_grains: behavior.also } : {}),
      ...(behavior.added_by ? { added_by: behavior.added_by } : {}),
    });
  }
  return rows;
}

/**
 * The catalog records the projection for this goal tried to read and could not
 * parse — the visible half of `governingBehaviors` skipping them. Without it a
 * corrupt record would make a governing behavior disappear from `status` and
 * from `goal.md` with nothing said, which reads as "no rule governs this path".
 *
 * Scoped to what the projection actually reads, so it says nothing a caller
 * cannot act on: the whole catalog when the goal has touched paths (the case
 * `governingBehaviors` scans), the behaviors this goal's constraints name in
 * every case, since `defectiveBehaviors` reads those whether or not the goal
 * has touched anything, and — for the same reason — the ids `validateGoal`'s
 * `from_defect_resolution` check reads: `goal.resolves` unioned with
 * `origin.defect_behavior_id`. `alsoIds` is how a caller adds the ids of a
 * sweep of its own — `selectNextAction` reads the whole catalog for the
 * capture-or-close advisory even when the goal touches no path, and what that
 * read skipped has to reach the caller too.
 *
 * Parsed here rather than through `readBehavior` so the reported reason is the
 * JSON error itself, and the path is workspace-relative: a message carrying an
 * absolute path ends up in a committed `goal.md`.
 *
 * A misnamed file carries no id, so it cannot be scoped by constraint,
 * `resolves`, or `alsoIds` the way an unparseable-but-correctly-named record
 * is — there is nothing to match those lists against. It is appended
 * unconditionally instead: `misnamedBehaviorFiles` is one cheap directory
 * read, and every caller of this function is a whole-workspace projection
 * (`status`, `next`, `goal.md`) that must not read a catalog quietly short of
 * a record any more than it may over one that fails to parse.
 */
// governs: B-11c2cd37, B-73358733
export function unreadableBehaviors(workspace, goal, graph, alsoIds = []) {
  const ids = new Set([
    ...(goal.constraints || []).map((item) => item.behavior_id).filter(Boolean),
    ...(goal.resolves || []),
    ...(goal.origin?.defect_behavior_id ? [goal.origin.defect_behavior_id] : []),
    ...alsoIds,
  ]);
  // A goal that touched paths is asked about the whole catalog -- through
  // `readableBehaviors`, one of the two whole-catalog sweeps CON-0012 names,
  // whose `unreadable` list is exactly the ids that failed to read, rather
  // than a third `listBehaviors` sweep of this function's own. Every id it
  // hands back is then re-derived into the file-and-error row by
  // `behaviorReadFailure`, the same as an id that arrived by constraint.
  if (goalTouchedPaths(goal, graph).length) for (const id of readableBehaviors(workspace).unreadable) ids.add(id);
  return [...ids].sort().map((id) => behaviorReadFailure(workspace, id)).filter(Boolean)
    .concat(misnamedBehaviorFiles(workspace));
}

/**
 * One catalog record's parse failure, in the shape every caller reports it in,
 * or `null` when the record reads fine. Shared so `status`, `next`, `goal.md`,
 * `behavior capture` and the close-time gate all name the same file the same
 * way, rather than each inventing a field name for it.
 *
 * A behavior that is simply not there is a different fact, already reported by
 * the audit; this is about files that exist and will not parse.
 */
// governs: B-11c2cd37, B-73358733
export function behaviorReadFailure(workspace, behaviorId) {
  const path = paths.behavior(workspace, behaviorId);
  if (!existsSync(path)) return null;
  try {
    JSON.parse(readText(path));
    return null;
  } catch (error) {
    return { behavior_id: behaviorId, path: posixRelative(workspace, path), error: error.message };
  }
}

/**
 * Every goal still in flight whose rendered `goal.md` this behavior appears in —
 * the reverse of `governingBehaviors`, and the whole fan-out a catalog write
 * needs. A goal qualifies two ways, and neither implies the other: its paths
 * match the behavior's `applies_to`, or one of its constraints preserves the
 * behavior by id.
 *
 * `governingBehaviors` is computed live, so `gdd status` is current the moment a
 * behavior is captured, amended, or retired. The rendered `goal.md` is not:
 * nothing rewrites it until the goal's own next state change, and a catalog
 * write is not one. Without this, a live goal's document silently lags the
 * catalog it is supposed to be showing.
 *
 * Matching is by path, not by active status, so a retirement still reaches the
 * goals whose documents are carrying the row that has to disappear.
 *
 * A terminal goal is rewritten only when it preserved this behavior, so its
 * document can say the catalog's statement has moved from the one the goal
 * closed on. Its documents otherwise record what was true when it closed, and
 * rewriting every accepted goal in the repository on every capture would churn
 * history to no one's benefit; `gdd render` rebuilds those on demand.
 *
 * A goal whose own state will not parse is reported, not thrown from, and the
 * shape is `goalsCarryingTo`'s: `{ goals, unreadable }`. This runs *after* the
 * catalog write it exists to publish, so a throw here reported a failure for a
 * record already on disk and sent the caller into a retry that refused
 * `duplicate_behavior`. The write is the fact; refreshing somebody else's
 * document is a courtesy, and a courtesy that cannot be paid is named rather
 * than fatal. Callers that must *decide* something about other goals — whether
 * one preserves this behavior, whether one carries a finding to it — use
 * `goalsPreservingBehavior` and `goalsCarryingTo`, which still refuse.
 */
// governs: B-1ede1e12, B-df3289b9, B-758476b7, B-2d94f13b
export function goalsAffectedByBehavior(workspace, behaviorId, extraPatterns = []) {
  let patterns = [...new Set(extraPatterns)];
  if (existsSync(paths.behavior(workspace, behaviorId))) {
    // The behavior's own record may be the unparseable one. Its paths are then
    // unknown, which leaves the constraint half of the answer still worth
    // having; `unreadableBehaviors` is what reports the record itself.
    try {
      patterns = [...new Set([...patterns, ...(readBehavior(workspace, behaviorId).applies_to || [])])];
    } catch { patterns = [...new Set(patterns)]; }
  }
  const goals = [];
  const unreadable = [];
  for (const goalId of listGoals(workspace)) {
    if (!existsSync(paths.goal(workspace, goalId)) || !existsSync(paths.graph(workspace, goalId))) continue;
    const parsed = [];
    let failure = null;
    for (const file of [paths.goal(workspace, goalId), paths.graph(workspace, goalId)]) {
      try {
        parsed.push(readJson(file));
      } catch (error) {
        failure = { goal_id: goalId, path: posixRelative(workspace, file), error: error.message };
        break;
      }
    }
    if (failure) { unreadable.push(failure); continue; }
    const [goal, graph] = parsed;
    /**
     * Parseable is not usable, the same distinction `goalsCarryingTo` draws:
     * a `graph.json` holding `[]` or `{}` parses and then renders to nothing —
     * or throws inside the renderer, which after the catalog write is the
     * failure this function exists to stop reporting. Unusable is reported the
     * same way unparseable is, because the caller's answer is the same: that
     * goal's document is stale until its own state is repaired.
     */
    const usable = goal && typeof goal === "object" && !Array.isArray(goal) && typeof goal.status === "string"
      && graph && typeof graph === "object" && !Array.isArray(graph) && Array.isArray(graph.nodes);
    if (!usable) {
      unreadable.push({
        goal_id: goalId,
        path: relative(workspace, paths.graph(workspace, goalId)),
        error: "goal state parsed but is not a usable goal.json / graph.json pair",
      });
      continue;
    }
    /**
     * The shape checks above cannot enumerate every field a matcher walks —
     * `constraints: {}`, a `null` constraint, a `scope.in` that is not an
     * array all parse and pass them. Whatever the matching itself throws on is
     * the same answer: this goal's state is not usable, so it is reported,
     * never allowed to fail a catalog write that has already landed.
     */
    try {
      const preserving = (goal.constraints || []).some((item) => item.behavior_id === behaviorId);
      // A closed goal is rewritten only for a behavior it preserved: its projection
      // says when the catalog's statement has moved from the one it closed on.
      if (GOAL_TERMINAL.includes(goal.status)) {
        if (preserving) goals.push(goalId);
        continue;
      }
      const touched = patterns.length ? goalTouchedPaths(goal, graph) : [];
      const governed = patterns.some((pattern) => touched.some((path) => pathMatches(pattern, path)));
      if (preserving || governed) goals.push(goalId);
    } catch (error) {
      unreadable.push({ goal_id: goalId, path: relative(workspace, paths.goal(workspace, goalId)), error: `goal state is not usable: ${error.message}` });
    }
  }
  return { goals: goals.sort(), unreadable };
}

/**
 * Every goal still in flight that copied this behavior into one of its
 * constraints via `goal start --preserves`. The link is stored on the
 * constraint (`behavior_id`) rather than on the behavior, so this is the
 * reverse index: without it, changing a behavior cannot see the goals that
 * are protecting it, and the two records drift apart silently.
 *
 * `{ terminal: true }` answers the other half instead: the finished goals
 * whose constraints still name it, each with its status, so a caller that
 * skips them can say which it skipped.
 */
// governs: B-758476b7, B-8918baba
export function goalsPreservingBehavior(workspace, behaviorId, { terminal = false } = {}) {
  const preserving = [];
  for (const goalId of listGoals(workspace)) {
    const goal = readJson(paths.goal(workspace, goalId));
    if (GOAL_TERMINAL.includes(goal.status) !== terminal) continue;
    // Callers decide on this answer before they write (retire, restate), so a
    // goal whose constraints are not a list of objects refuses by name rather
    // than crashing or being skipped as though it preserved nothing.
    const constraints = goal.constraints || [];
    if (!Array.isArray(constraints) || constraints.some((item) => !item || typeof item !== "object")) {
      fail("goal_state_unreadable", `${goalId}'s goal.json carries constraints that are not a list of constraint records`, {
        goal_id: goalId, path: relative(workspace, paths.goal(workspace, goalId)),
      });
    }
    for (const constraint of constraints) {
      if (constraint.behavior_id === behaviorId) {
        preserving.push({ goal_id: goalId, constraint_id: constraint.id, statement: constraint.statement, ...(terminal ? { status: goal.status } : {}) });
      }
    }
  }
  return preserving;
}

/**
 * Every open `behavior_regression` finding naming this behavior, across every
 * goal. The link lives on the finding, so this is the reverse index the detail
 * view needs to answer "how often did this rule fail to hold" — the same
 * question `bugs` answers in aggregate, asked of one behavior.
 *
 * Closed findings are left out for the reason `bugs` leaves them out: a
 * resolved regression is history, and a detail screen showing a growing
 * lifetime total says nothing about whether the rule holds now.
 */
// governs: B-5e5d2b32
export function regressionFindingsAgainst(workspace, behaviorId) {
  return sortFindings(listGoals(workspace)
    .flatMap((goalId) => findingsForGoal(workspace, goalId))
    .filter((finding) => finding.classification === "behavior_regression"
      && finding.behavior_id === behaviorId
      && !FINDING_CLOSED.includes(finding.status)))
    .map((finding) => ({
      id: finding.id, goal_id: finding.goal_id, status: finding.status,
      blocking: finding.blocking, summary: finding.summary,
    }));
}

/**
 * Every constraint that preserves a behavior and is currently satisfied by
 * passing evidence, with the kind of evidence that satisfied it and whether
 * that kind is one a party other than the claimant produced.
 *
 * Read-only, and deliberately no more than that: it computes nothing the
 * completion audit consults, refuses nothing, and never invokes a certifier.
 * `constraint_evidence` already gates a close on *some* current passing
 * evidence and says nothing about its kind, so a preserved behavior proved by
 * the implementing agent's own test is indistinguishable from one an
 * independent reviewer checked. This is the difference, listed. Acting on a
 * `meets_bar: false` row -- re-verifying that claim, or leaving it -- is a
 * judgement a person makes from the list, which is why the bar is a report
 * here and not a close-time refusal: making independent review mandatory for
 * every preserved behavior would multiply certifier spend, which this
 * process's own constraint forbids.
 *
 * Goals are read whatever their status. A satisfied or accepted goal is the
 * interesting case, not an excluded one: its graph is frozen, its constraints
 * were proved by whatever kind of evidence was recorded at the time, and it
 * is exactly that accumulated history the worklist exists to survey. A
 * constraint carrying no `behavior_id` preserves no behavior and is not a
 * row; one with no current passing evidence has not been satisfied yet and is
 * not a row either -- the question "what kind of evidence satisfied this" has
 * no answer until something did.
 */
// governs: B-06d43d7c, B-eeff2123
export function behaviorEvidenceRows(workspace, goalIds) {
  const rows = [];
  for (const goalId of goalIds) {
    const goal = readJson(paths.goal(workspace, goalId));
    const preserving = (goal.constraints || []).filter((constraint) => constraint.behavior_id);
    if (!preserving.length) continue;
    const graph = readJson(paths.graph(workspace, goalId));
    const nodes = graph.nodes || [];
    const edges = graph.edges || [];
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    for (const constraint of preserving) {
      // The same "latest fingerprint-current observation is the current
      // belief" rule constraint_evidence closes on, so a row can never claim
      // an earlier pass that a later fail has since overturned.
      const evidence = latestCurrentEvidence(constraint.id, nodes, nodeMap, edges);
      if (!evidence || evidence.attributes?.verdict !== "pass") continue;
      const kind = evidence.attributes?.kind ?? null;
      rows.push({
        goal_id: goalId,
        behavior_id: constraint.behavior_id,
        constraint_id: constraint.id,
        evidence_id: evidence.id,
        kind,
        meets_bar: INDEPENDENT_EVIDENCE_KINDS.includes(kind),
        digest: preservationDigestState(evidence.attributes),
      });
    }
  }
  return rows.sort((a, b) => a.goal_id.localeCompare(b.goal_id) || a.constraint_id.localeCompare(b.constraint_id));
}

/**
 * What a preservation observation's `declarations_digest` says, as one of a
 * closed set: `recorded` (a digest string), `no_subject` (null: the
 * behavior's paths matched no file when it was recorded), `missing` (no field
 * at all: recorded outside a git repository, or before the field existed),
 * or `unrecognized` for any other stored value, which is named rather than
 * read as one of the others. None of the last three credits at close.
 */
// governs: B-27287810
function preservationDigestState(attributes) {
  if (!attributes || !Object.hasOwn(attributes, "declarations_digest")) return "missing";
  const stored = attributes.declarations_digest;
  if (typeof stored === "string") return "recorded";
  return stored === null ? "no_subject" : "unrecognized";
}

/**
 * Every goal, other than the receiving one, currently holding a finding
 * carried to `targetId` — a goal accepting or cancelling its own carried
 * findings, or a behavior a finding was carried to via `finding carry
 * --to-behavior` — the reverse index either closure path needs to resolve
 * those findings or return them to pending. `targetId` is opaque here: a
 * goal id and a behavior id never collide (`GOAL-` vs `B-`), and the finding
 * side already tells them apart the same way. A cancelled or migrated source
 * is skipped: those refuse graph mutations with goal_immutable, and
 * reopening a struck goal's ledger to touch a finding would be writing to a
 * goal nobody stands behind.
 *
 * A goal whose own state cannot be read, or parses to something unusable, is
 * not a goal with no carried findings — the same distinction
 * partitionRecordedPaths draws for reversal, and for the same reason: skipping
 * it would silently decide it carries nothing, when the truth is unknown.
 * Callers refuse on a non-empty `unreadable` rather than guess. Cancellation
 * includes resolved transfers to revoke the target-resolution claim as well;
 * acceptance and behavior resolution still select only open carries.
 */
// governs: B-7a5f84b4, B-82e2795b, B-1b0a366b, B-7b5636b7
export function goalsCarryingTo(workspace, targetId, { includeResolved = false } = {}) {
  const carrying = [];
  const unreadable = [];
  const findingStatuses = includeResolved ? ["carried", "resolved"] : ["carried"];
  for (const goalId of listGoals(workspace)) {
    if (goalId === targetId) continue;
    let goal = null;
    let graph = null;
    try {
      goal = readJson(paths.goal(workspace, goalId));
      graph = readJson(paths.graph(workspace, goalId));
    } catch { unreadable.push(goalId); continue; }
    const usable = goal && typeof goal === "object" && typeof goal.status === "string"
      && graph && typeof graph === "object" && Array.isArray(graph.nodes)
      && graph.nodes.every((node) => node && typeof node === "object");
    if (!usable) { unreadable.push(goalId); continue; }
    if (["cancelled", "migrated"].includes(goal.status)) continue;
    const findingIds = graph.nodes
      .filter((node) => node.type === "finding" && findingStatuses.includes(node.status) && node.attributes?.carried_to === targetId)
      .map((node) => node.id);
    if (findingIds.length) carrying.push({ goal_id: goalId, finding_ids: findingIds });
  }
  return { sources: carrying.sort((a, b) => a.goal_id.localeCompare(b.goal_id)), unreadable };
}

/**
 * `validate.mjs --ci`'s whole-tree check (plan §7): every tracked test file
 * carrying a `governs:` comment of any form, one error per comment naming
 * path and line. A test file matches a built-in test pattern or one the
 * repository added to `.gdd/test-paths.json`; an unreadable test-paths file
 * is itself an error, since without it which files are tests is unknown. In
 * an adopter the files the distribution installs are skipped (B-154c1b4f):
 * their annotations answer to the process-source repository, not this one.
 * A workspace that is not a git checkout has no tracked tree and reports
 * nothing.
 */
// governs: B-647ba0be
export function testFileGovernsErrors(processRoot, workspace) {
  const testPaths = readTestPaths(workspace);
  if (testPaths.error) return [`governs_in_test_file: ${testPaths.error}`];
  const isTest = testPathMatcher(testPaths.patterns);
  const isAdopter = repoKind(workspace).kind !== "process_source";
  if (!existsSync(join(workspace, ".git"))) return [];
  const errors = [];
  for (const path of listTrackedFiles(workspace, [])) {
    if (!isTest(path)) continue;
    if (isAdopter && isDistributionPath(path, processRoot)) continue;
    const absolute = join(workspace, path);
    if (!existsSync(absolute)) continue;
    const scan = scanTestFile(readText(absolute), path);
    for (const row of scan.rows) {
      errors.push(`governs_in_test_file: ${path}:${row.line} carries "${row.text}"; a test file carries // verifies: on test cases and nothing on helpers`);
    }
    if (scan.unscannable) {
      errors.push(`test_file_unscannable: ${path}:${scan.unscannable.line} ${scan.unscannable.construct}; the comment scanner refuses what its rules do not decide`);
    }
  }
  return errors;
}

/**
 * Check lexical scopes and relative ESM imports/exports across production `.mjs`
 * modules in `processRoot` and any shipped `.gdd-app` under `installRoot`.
 */
// governs: B-c9227fd3
export function staticIntegrityErrors(processRoot, installRoot) {
  const roots = [];
  if (processRoot && existsSync(join(processRoot, "gdd.mjs"))) roots.push(processRoot);
  const appRoot = installRoot ? join(installRoot, ".gdd-app") : null;
  const hasApp = Boolean(appRoot && existsSync(appRoot));
  if (hasApp) roots.push(appRoot);
  if (!roots.length) return [];
  const resolvedInstall = installRoot ? resolve(installRoot) : null;
  const allUnderInstall = Boolean(
    resolvedInstall && roots.every((root) => withinRoot(resolvedInstall, resolve(root))),
  );
  const options = allUnderInstall && hasApp ? { baseRoot: resolvedInstall } : {};
  return checkStaticIntegrity(roots, options).errors;
}

/**
 * Behaviors are validated here rather than nowhere: a catalog CI never reads is
 * a catalog a bad merge can corrupt silently. Checks the schema, that the
 * filename and the record agree on the identifier, and that no record points at
 * a behavior that does not exist.
 */
// governs: B-73358733, B-11c2cd37, B-4b7ca233, B-8773b1d7
export function validateBehaviors(processRoot, workspace) {
  const errors = [];
  // A file the directory holds but `listBehaviors` will not return — a stray
  // note, or a record renamed off its id — never reaches the loop below by
  // construction. Unlike a record that merely fails to parse, this file is
  // not even a candidate: the audit still has to fail on it, or a misnamed
  // record could sit in the catalog forever with `gdd audit` silent.
  for (const { path, error } of misnamedBehaviorFiles(workspace)) errors.push(`${path}: ${error}`);
  const known = new Set(listBehaviors(workspace));
  for (const behaviorId of known) {
    const path = paths.behavior(workspace, behaviorId);
    let record;
    try {
      record = readJson(path);
    } catch (error) {
      errors.push(`behavior ${behaviorId}: unreadable (${error.message})`);
      continue;
    }
    for (const problem of validateAgainst(processRoot, "behavior.schema.json", record, `behavior ${behaviorId}`)) {
      errors.push(problem);
    }
    if (record.id !== behaviorId) errors.push(`behavior ${behaviorId}: file name and id differ (${record.id})`);
    if (record.superseded_by && !known.has(record.superseded_by)) {
      errors.push(`behavior ${behaviorId}: superseded_by names a behavior that does not exist (${record.superseded_by})`);
    }
    if (record.status === "retired" && !record.retired) errors.push(`behavior ${behaviorId}: retired without a recorded reason and approver`);
    if (record.superseded_by === behaviorId) errors.push(`behavior ${behaviorId}: superseded_by names itself`);
    for (const pattern of record.applies_to || []) {
      try {
        globToRegExp(normalizePath(pattern));
      } catch {
        errors.push(`behavior ${behaviorId}: applies_to pattern cannot be compiled (${pattern})`);
      }
    }
  }
  for (const issue of preservationWordingIssues(workspace)) {
    const { goal_id: goalId, constraint_id: constraintId, behavior_id: behaviorId } = issue;
    if (issue.kind === "missing") errors.push(`goal ${goalId}: ${constraintId} preserves ${behaviorId}, which no longer exists`);
    else if (issue.kind === "inactive") errors.push(`goal ${goalId}: ${constraintId} preserves ${behaviorId}, which is ${issue.status}`);
    else errors.push(`goal ${goalId}: ${constraintId} restates ${behaviorId} differently from the catalog`);
  }
  try {
    readBehaviorVerifications(workspace, { processRoot });
  } catch (error) {
    errors.push(`verifications.jsonl: ${error.code ? `${error.code}: ` : ""}${error.message}`);
  }
  // Two live behaviors asserting the same sentence is what a clean merge of two
  // branches that captured the same rule produces. Neither is wrong, but the
  // pair is: a reader cannot tell which is current.
  const byStatement = new Map();
  for (const behaviorId of known) {
    const record = readJson(paths.behavior(workspace, behaviorId));
    if (record.status !== "active") continue;
    const key = String(record.statement).trim().toLowerCase();
    if (byStatement.has(key)) {
      errors.push(`behavior ${behaviorId}: states the same rule as ${byStatement.get(key)}; retire one or amend it to say what differs`);
    } else {
      byStatement.set(key, behaviorId);
    }
  }
  return errors;
}

/**
 * A goal preserving a behavior copied its sentence. A merge can delete the
 * behavior, retire it, or leave the copy behind after the original moved on --
 * and the copy is what the completion audit gates on, so a silent divergence
 * would close a goal against a rule the catalog no longer states. Closed goals
 * keep the wording they closed against, so only in-flight goals are compared.
 * Each issue is one of three kinds: missing, inactive (with status), differs
 * (with the catalog statement and the goals that amended the behavior).
 * goalIds narrows which goals are read; it defaults to every goal directory.
 */
// governs: B-df3289b9, B-a8eeb99f
function differsWordingIssue(base, record) {
  const issue = {
    ...base,
    kind: "differs",
    statement: record.statement,
    amended_by: Array.isArray(record.amended_by) ? record.amended_by : [],
  };
  if (!Object.hasOwn(record, "last_amended")) return issue;
  const raw = record.last_amended;
  const valid = raw && typeof raw === "object" && !Array.isArray(raw);
  return { ...issue, last_amended: valid ? raw : null };
}

// governs: B-df3289b9, B-a8eeb99f
export function preservationWordingIssues(workspace, goalIds = listGoals(workspace)) {
  const issues = [];
  const known = new Set(listBehaviors(workspace));
  for (const goalId of goalIds) {
    const goal = readJson(paths.goal(workspace, goalId));
    if (GOAL_TERMINAL.includes(goal.status)) continue;
    for (const constraint of goal.constraints || []) {
      if (!constraint.behavior_id) continue;
      const base = { goal_id: goalId, constraint_id: constraint.id, behavior_id: constraint.behavior_id };
      if (!known.has(constraint.behavior_id)) {
        issues.push({ ...base, kind: "missing" });
        continue;
      }
      const record = readJson(paths.behavior(workspace, constraint.behavior_id));
      if (record.status !== "active") issues.push({ ...base, kind: "inactive", status: record.status });
      else if (record.statement !== constraint.statement) issues.push(differsWordingIssue(base, record));
    }
  }
  return issues;
}

/** Releases are single files rather than directories, but they are named the same way. */
// governs: none
export function listReleases(workspace) {
  const root = paths.releasesRoot(workspace);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => name.endsWith(".json") && idPattern("REL").test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort();
}

/* ---------------------------------------------------- outcomes audit */

/** An area whose plumbing share exceeds this is flagged (plan §4.4). */
// governs: B-c4746963
export const AREA_PLUMBING_FLAG = 0.25;
/** A goal whose plumbing share exceeds this, over at least GOAL_PLUMBING_FLOOR behaviors, is flagged. */
// governs: B-aeab802d
export const GOAL_PLUMBING_FLAG = 0.5;
// governs: B-aeab802d
export const GOAL_PLUMBING_FLOOR = 3;

/**
 * plumbing / (supporting + plumbing), rounded to three places, 0 for an empty
 * whole: the one share formula the audit, the brief and outcome seed's
 * review report all use.
 */
// governs: B-c4746963, B-aeab802d
export const plumbingShareOf = (part, whole) => (whole ? Number((part / whole).toFixed(3)) : 0);

/**
 * One goal's plumbing figures over every classification the goal made: the
 * active behaviors whose `source.goal_id` is the goal (`captured`); the
 * other active behaviors carrying a reclassified entry to plumbing that names
 * the goal (`reclassified`); and the rest of the active behaviors the goal
 * amended (`amended_by`) that are plumbing now (`amended`) -- a goal that
 * marks an unlinked behavior plumbing with `behavior amend --goal` records no
 * reclassified entry, since there was no link to move from, yet the
 * classification is still the goal's. `plumbing` counts the members of that
 * set that are plumbing now. `flagged` when the set holds at least three and
 * the unrounded plumbing ratio is more than half; `share` is that ratio
 * rounded for display. `behaviors` lists the set's plumbing members by id,
 * each with how the goal classified it and the latest reclassify reason it gave.
 */
// governs: B-aeab802d
export function goalPlumbingShare(behaviorRecords, goalId) {
  const active = behaviorRecords.filter((record) => record.status === "active");
  const isPlumbing = (record) => behaviorLink(record).kind === "plumbing";
  const reclassifiedBy = (record) => (record.reclassified || []).filter((entry) => entry.to === "plumbing" && entry.goal_id === goalId);
  const how = new Map();
  for (const record of active) {
    if ((record.source || {}).goal_id === goalId) how.set(record.id, "captured");
    else if (reclassifiedBy(record).length) how.set(record.id, "reclassified");
    else if ((record.amended_by || []).includes(goalId) && isPlumbing(record)) how.set(record.id, "amended");
  }
  const count = (kind) => [...how.values()].filter((value) => value === kind).length;
  const plumbing = active.filter((record) => how.has(record.id) && isPlumbing(record)).sort((a, b) => a.id.localeCompare(b.id));
  const total = how.size;
  return {
    goal_id: goalId, captured: count("captured"), reclassified: count("reclassified"), amended: count("amended"),
    plumbing: plumbing.length, share: plumbingShareOf(plumbing.length, total),
    flagged: total >= GOAL_PLUMBING_FLOOR && plumbing.length / total > GOAL_PLUMBING_FLAG,
    behaviors: plumbing.map((record) => {
      const reasons = reclassifiedBy(record).map((entry) => entry.reason).filter(Boolean);
      return { record, how: how.get(record.id), reclassify_reason: reasons.length ? reasons[reasons.length - 1] : null };
    }),
  };
}

/**
 * `gdd audit --outcomes` (plan §4.4): read-only figures that make plumbing
 * drift visible. Per area, the active behaviors supporting or protecting an
 * outcome in it -- a behavior counts once per area however many of its
 * outcomes sit there -- and the plumbing share, flagged above 25%. Per goal
 * that is in flight or satisfied and not yet accepted, `goalPlumbingShare`.
 * Then the active behaviors linked to nothing, the live outcomes with no
 * supporting behavior and with exactly one, and the outcomes and areas still
 * proposed. Nothing here refuses; unreadable records are named, not fatal.
 */
// governs: B-c4746963
export function outcomesAudit(workspace) {
  const behaviors = readableBehaviors(workspace);
  const outcomes = readableOutcomes(workspace);
  const areas = readableAreas(workspace);
  const active = behaviors.records.filter((record) => record.status === "active");
  const outcomeById = new Map(outcomes.records.map((record) => [record.id, record]));
  const perArea = new Map();
  const tally = (areaId) => {
    if (!perArea.has(areaId)) perArea.set(areaId, { supporting: new Set(), plumbing: new Set() });
    return perArea.get(areaId);
  };
  for (const area of areas.records) if (area.status !== "merged") tally(area.id);
  const supporters = new Map();
  const unlinked = [];
  for (const record of active) {
    const link = behaviorLink(record);
    if (!link.kind) { unlinked.push(record.id); continue; }
    for (const outcomeId of link.ids) {
      const outcome = outcomeById.get(outcomeId);
      if (!outcome) continue;
      if (link.kind === "supports") {
        tally(outcome.area_id).supporting.add(record.id);
        supporters.set(outcomeId, (supporters.get(outcomeId) || 0) + 1);
      } else {
        tally(outcome.area_id).plumbing.add(record.id);
      }
    }
  }
  const areaRows = [...perArea.entries()].map(([areaId, sets]) => {
    const supporting = sets.supporting.size;
    const plumbing = sets.plumbing.size;
    // Flag on the unrounded ratio: 126 of 503 is above a quarter even though it rounds to 0.25.
    const flagged = supporting + plumbing > 0 && plumbing / (supporting + plumbing) > AREA_PLUMBING_FLAG;
    return { area_id: areaId, supporting, plumbing, plumbing_share: plumbingShareOf(plumbing, supporting + plumbing), flagged };
  }).sort((a, b) => a.area_id.localeCompare(b.area_id));
  const goalRows = [];
  const unreadableGoals = [];
  for (const goalId of listGoals(workspace)) {
    let goal;
    try {
      goal = readJson(paths.goal(workspace, goalId));
    } catch (error) {
      unreadableGoals.push({ goal_id: goalId, error: error.message });
      continue;
    }
    if (GOAL_TERMINAL.includes(goal.status) && goal.status !== "satisfied") continue;
    const { behaviors: _members, ...row } = goalPlumbingShare(behaviors.records, goalId);
    if (row.captured + row.reclassified + row.amended) goalRows.push(row);
  }
  const live = outcomes.records.filter((record) => record.status !== "retired").sort((a, b) => a.id.localeCompare(b.id));
  const outcomeRow = (record) => ({ outcome_id: record.id, statement: record.statement, area_id: record.area_id, status: record.status });
  return {
    areas: areaRows,
    goals: goalRows,
    unlinked: unlinked.sort(),
    unsupported_outcomes: live.filter((record) => !supporters.get(record.id)).map(outcomeRow),
    single_support_outcomes: live.filter((record) => supporters.get(record.id) === 1).map(outcomeRow),
    proposed_outcomes: live.filter((record) => record.status === "proposed").map(outcomeRow),
    proposed_areas: areas.records.filter((area) => area.status === "proposed")
      .map((area) => ({ area_id: area.id, name: area.name })).sort((a, b) => a.area_id.localeCompare(b.area_id)),
    thresholds: { area_plumbing_share: AREA_PLUMBING_FLAG, goal_plumbing_share: GOAL_PLUMBING_FLAG, goal_minimum: GOAL_PLUMBING_FLOOR },
    ...(behaviors.unreadable.length ? { unreadable_behaviors: behaviors.unreadable } : {}),
    ...(outcomes.unreadable.length ? { unreadable_outcomes: outcomes.unreadable } : {}),
    ...(areas.unreadable.length ? { unreadable_areas: areas.unreadable } : {}),
    ...(unreadableGoals.length ? { unreadable_goals: unreadableGoals } : {}),
  };
}

/** Read Git's NUL-delimited checkout records; paths remain literal. */
// governs: B-f3c7556c
export function landingWorktrees(workspace) {
  const result = spawnSync("git", ["-C", workspace, "worktree", "list", "--porcelain", "-z"], { encoding: "utf8", env: gitProcessEnv() });
  if (result.status !== 0) fail("git_state_unreadable", "cannot read repository worktrees");
  return result.stdout.split("\0\0").filter(Boolean).map(block => {
    const fields = block.split("\0");
    const path = fields.find(field => field.startsWith("worktree "))?.slice(9);
    if (!path) fail("git_state_unreadable", "unrecognized worktree record");
    return { path, branch: fields.find(field => field.startsWith("branch "))?.slice(7) || null };
  });
}

/** Commands are instructions for the driver; the controller never runs them. */
// governs: B-f3c7556c, B-86bee9e5
export function landingCommands(workspace, branch, integration) {
  return landingSteps(workspace, branch, integration).map(step =>
    ["git", "-C", { value: step.cwd }, ...step.args].map(token => typeof token === "string" ? token : shellQuote(token.value)).join(" "));
}

/**
 * The landing as Git invocations: each step runs `git -C <cwd> <args>`, and an
 * argument written `{ value }` is data the rendered command quotes. `merge`
 * marks the step that merges the owned branch.
 */
// governs: B-f3c7556c, B-86bee9e5
export function landingSteps(workspace, branch, integration) {
  validateLandingBranches(branch, integration);
  const present = landingBranchExists(workspace, branch);
  const trees = landingWorktrees(workspace);
  const source = trees.filter(tree => tree.branch === `refs/heads/${branch}`);
  const primary = trees[0];
  const target = trees.find(tree => tree.branch === `refs/heads/${integration}`);
  const cwd = target?.path || primary.path;
  const steps = [];
  if (!target) steps.push({ cwd, args: landingBranchExists(workspace, integration)
    ? ["switch", { value: integration }]
    : ["switch", "-c", { value: integration }, "refs/heads/main"] });
  if (present) steps.push({ cwd, args: ["merge", "--no-edit", { value: `refs/heads/${branch}` }], merge: true });
  steps.push(...landingRemovalSteps(source, { primary, target, cwd }));
  if (present) steps.push({ cwd, args: ["branch", "-d", { value: branch }] });
  return steps;
}

// governs: B-0acebc93, B-6ea99994
export const SCOPED_MERGE_GRANT_ID_PATTERN = /^SMG-[0-9]{4,}$/;
// governs: B-0acebc93, B-6ea99994
export const SCOPED_MERGE_TIERS = ["manual", "integration_only", "local_main", "push_main"];
// governs: B-0acebc93, B-6ea99994
export const SCOPED_MERGE_SCOPE_KINDS = ["batch", "goal"];
// governs: B-0acebc93, B-6ea99994
export const SCOPED_MERGE_STATUSES = ["active", "expired", "revoked"];
// governs: B-0acebc93, B-6ea99994
export const SCOPED_MERGE_REQUIRED_GATES = ["close-check", "release verify"];

/**
 * Expected `(scope_kind, tier)` integration and target branch rules for a scoped merge/push grant.
 */
// governs: B-0acebc93, B-6ea99994
export function scopedMergeBranches(scopeKind, targetId, tier) {
  const integrationBranch = scopeKind === "batch" ? `release/${String(targetId).toLowerCase()}` : "main";
  const targetBranch = scopeKind === "batch" && tier === "integration_only" ? integrationBranch : "main";
  return { integrationBranch, targetBranch };
}

/**
 * Resolve the committed tip SHA of `refs/heads/<integration>` regardless of the invoking checkout's HEAD.
 */
// governs: B-0acebc93, B-6ea99994
export function integrationBranchCommit(workspace, integration = "main") {
  const ref = `refs/heads/${integration}`;
  const res = spawnSync("git", ["-C", workspace, "rev-parse", "--verify", "--quiet", ref], {
    encoding: "utf8",
    env: gitProcessEnv(),
  });
  const sha = res.status === 0 ? res.stdout.trim() : "";
  if (res.status !== 0 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
    fail("git_state_unreadable", `cannot inspect integration branch ${integration}`, { branch: integration, ref });
  }
  return sha;
}

/**
 * Validate one scoped merge/push grant entry fail-closed.
 * Any malformed field or mismatched `(scope_kind, tier)` branch/remote shape refuses `unreadable_state`.
 */
// governs: B-0acebc93, B-6ea99994
function validateScopedMergeGrantEntry(entry, { activeArray, path, seenIds, seenActiveTargets }) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    fail("unreadable_state", `${path} holds a scoped merge grant entry that is not an object`, { path, entry });
  }
  if (entry.schema_version !== "1.0") {
    fail("unreadable_state", `${path} holds a scoped merge grant with unsupported schema_version`, { path, grant_id: entry.id ?? null });
  }
  if (typeof entry.id !== "string" || !SCOPED_MERGE_GRANT_ID_PATTERN.test(entry.id)) {
    fail("unreadable_state", `${path} holds a scoped merge grant with invalid id`, { path, grant_id: entry.id ?? null });
  }
  if (seenIds.has(entry.id)) {
    fail("unreadable_state", `${path} holds duplicate scoped merge grant id ${entry.id}`, { path, grant_id: entry.id });
  }
  seenIds.add(entry.id);
  if (!SCOPED_MERGE_SCOPE_KINDS.includes(entry.scope_kind)) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid scope_kind`, { path, grant_id: entry.id, scope_kind: entry.scope_kind ?? null });
  }
  const targetPattern = entry.scope_kind === "batch" ? idPattern("REL") : idPattern("GOAL");
  if (typeof entry.target_id !== "string" || !targetPattern.test(entry.target_id)) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid target_id for ${entry.scope_kind}`, { path, grant_id: entry.id, target_id: entry.target_id ?? null });
  }
  if (!SCOPED_MERGE_TIERS.includes(entry.tier) || (entry.scope_kind === "goal" && entry.tier === "integration_only")) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid tier for ${entry.scope_kind}`, { path, grant_id: entry.id, tier: entry.tier ?? null });
  }
  const { integrationBranch, targetBranch } = scopedMergeBranches(entry.scope_kind, entry.target_id, entry.tier);
  if (entry.integration_branch !== integrationBranch || entry.target_branch !== targetBranch) {
    fail("unreadable_state", `${path} holds ${entry.id} with mismatched branches`, { path, grant_id: entry.id, integration_branch: entry.integration_branch ?? null, target_branch: entry.target_branch ?? null });
  }
  if (entry.tier === "push_main") {
    if (typeof entry.remote !== "string" || !entry.remote || entry.remote.startsWith("-")) {
      fail("unreadable_state", `${path} holds ${entry.id} with invalid remote for push_main`, { path, grant_id: entry.id, remote: entry.remote ?? null });
    }
  } else if (entry.remote !== null) {
    fail("unreadable_state", `${path} holds ${entry.id} with non-null remote on non-push tier`, { path, grant_id: entry.id, remote: entry.remote });
  }
  if (entry.force_push !== false) {
    fail("unreadable_state", `${path} holds ${entry.id} without force_push: false`, { path, grant_id: entry.id, force_push: entry.force_push });
  }
  if (!Array.isArray(entry.requires_passing_gates)
    || entry.requires_passing_gates.length !== SCOPED_MERGE_REQUIRED_GATES.length
    || SCOPED_MERGE_REQUIRED_GATES.some((gate, index) => entry.requires_passing_gates[index] !== gate)) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid requires_passing_gates`, { path, grant_id: entry.id });
  }
  if (typeof entry.approved_by !== "string" || !entry.approved_by.trim()) {
    fail("unreadable_state", `${path} holds ${entry.id} without approved_by`, { path, grant_id: entry.id });
  }
  if (typeof entry.actor !== "string" || !entry.actor.trim()) {
    fail("unreadable_state", `${path} holds ${entry.id} without actor`, { path, grant_id: entry.id });
  }
  if (typeof entry.at !== "string" || readTimestamp(entry.at) === null) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid at timestamp`, { path, grant_id: entry.id, at: entry.at ?? null });
  }
  if (entry.land_commit !== null && (typeof entry.land_commit !== "string" || !GIT_OBJECT_ID.test(entry.land_commit))) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid land_commit`, { path, grant_id: entry.id, land_commit: entry.land_commit });
  }
  if (entry.pushed_commit !== undefined && entry.pushed_commit !== null
    && (typeof entry.pushed_commit !== "string" || !GIT_OBJECT_ID.test(entry.pushed_commit))) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid pushed_commit`, { path, grant_id: entry.id, pushed_commit: entry.pushed_commit });
  }
  if (!SCOPED_MERGE_STATUSES.includes(entry.status)) {
    fail("unreadable_state", `${path} holds ${entry.id} with invalid status`, { path, grant_id: entry.id, status: entry.status ?? null });
  }
  if (activeArray && entry.status !== "active") {
    fail("unreadable_state", `${path} holds non-active ${entry.id} in scoped_merge_grants`, { path, grant_id: entry.id, status: entry.status });
  }
  if (!activeArray && entry.status === "active") {
    fail("unreadable_state", `${path} holds active ${entry.id} in scoped_merge_history`, { path, grant_id: entry.id, status: entry.status });
  }
  if (activeArray) {
    if (seenActiveTargets.has(entry.target_id)) {
      fail("unreadable_state", `${path} holds multiple active scoped merge grants for ${entry.target_id}`, { path, target_id: entry.target_id });
    }
    seenActiveTargets.add(entry.target_id);
  }
}

/**
 * The repository's standing merge grant from `autonomy merge enable`, or null.
 * It covers merging satisfied goals into their integration branch locally and
 * nothing else: pushing and deploying stay separate grants. A merge_grant that
 * is neither null nor a grant record refuses, so a damaged file neither grants
 * nor withholds authority silently.
 */
// governs: B-0acebc93
export function readMergeGrant(workspace) {
  const path = paths.autonomy(workspace);
  if (!existsSync(path)) return null;
  const state = readAutonomy(workspace);
  const grant = state?.merge_grant ?? null;
  if (grant === null) return null;
  if (typeof grant !== "object" || Array.isArray(grant) || typeof grant.id !== "string" || typeof grant.approved_by !== "string") {
    fail("unreadable_state", `${path} holds a merge_grant that is not a grant record`, { path, merge_grant: grant });
  }
  return grant;
}

/**
 * Whether a landed `push_main` grant's `land_commit` is already reachable from
 * `refs/remotes/<remote>/<target_branch>` in Git. Read-only check.
 */
// governs: B-0acebc93, B-6ea99994
function pushMainAlreadyOnRemote(workspace, grant) {
  if (grant.tier !== "push_main" || grant.land_commit === null) return false;
  const remoteRef = `refs/remotes/${grant.remote}/${grant.target_branch}`;
  const res = spawnSync("git", ["-C", workspace, "merge-base", "--is-ancestor", grant.land_commit, remoteRef], {
    encoding: "utf8",
    env: gitProcessEnv(),
  });
  return res.status === 0;
}

/**
 * Read active and historical scoped merge grants from `.gdd/autonomy.json`,
 * failing closed on corrupt records and treating landed `push_main` grants
 * whose `land_commit` is already on `refs/remotes/<remote>/<target_branch>`
 * as non-active on read without mutating disk.
 */
// governs: B-0acebc93, B-6ea99994
export function readScopedMergeGrants(workspace) {
  const state = readAutonomy(workspace);
  const storedActive = state.scoped_merge_grants || [];
  const history = state.scoped_merge_history || [];
  const active = storedActive.filter((grant) => !pushMainAlreadyOnRemote(workspace, grant));
  return { active, history };
}

/**
 * Find the active (non-deployed, non-cancelled, non-joined) release or batch
 * currently owning `goalId`, or null.
 */
// governs: B-0acebc93, B-6ea99994
export function activeGoalRelease(workspace, goalId) {
  const releases = listReleases(workspace)
    .map((id) => readJson(paths.release(workspace, id)))
    .filter((release) => !["deployed", "cancelled", "joined"].includes(release.status))
    .sort((left, right) => String(left.created_at).localeCompare(String(right.created_at)) || left.id.localeCompare(right.id));
  let owner = null;
  for (const release of releases) {
    if ((release.goal_ids || []).includes(goalId)) owner = release;
  }
  return owner;
}

/**
 * Effective merge/push authority for a goal or release/batch.
 * Precedence: goal-scoped SMG > owning-batch-scoped SMG > repo-wide RMG-NNNN.
 * An active scoped `manual` grant narrows repo-wide RMG-NNNN back to manual.
 */
// governs: B-0acebc93, B-6ea99994
export function resolveEffectiveMergeAuthority(workspace, { goalId = null, releaseId = null } = {}) {
  const rmg = readMergeGrant(workspace);
  const { active } = readScopedMergeGrants(workspace);
  if (goalId) {
    const goal = readJson(paths.goal(workspace, goalId));
    const owning = releaseId ? readJson(paths.release(workspace, releaseId)) : activeGoalRelease(workspace, goalId);
    const goalGrant = active.find((grant) => grant.scope_kind === "goal" && grant.target_id === goalId) || null;
    const batchGrant = owning ? active.find((grant) => grant.scope_kind === "batch" && grant.target_id === owning.id) || null : null;
    const scoped = goalGrant || batchGrant;
    if (scoped) {
      const tier = scoped.tier;
      return {
        target_id: goalId,
        scope_kind: scoped.scope_kind,
        tier,
        grant_id: scoped.id,
        source: scoped.scope_kind === "goal" ? "goal_scoped" : "batch_scoped",
        remote: scoped.remote,
        integration_branch: scoped.integration_branch,
        target_branch: scoped.target_branch,
        allows_integration_merge: ["integration_only", "local_main", "push_main"].includes(tier),
        allows_local_main: ["local_main", "push_main"].includes(tier),
        allows_push_main: tier === "push_main",
        land_commit: scoped.land_commit,
      };
    }
    const integration = goal.integration_branch || "main";
    if (rmg) {
      return {
        target_id: goalId,
        scope_kind: "goal",
        tier: "local_main",
        grant_id: rmg.id,
        source: "repository",
        remote: null,
        integration_branch: integration,
        target_branch: "main",
        allows_integration_merge: true,
        allows_local_main: true,
        allows_push_main: false,
        land_commit: null,
      };
    }
    return {
      target_id: goalId,
      scope_kind: "goal",
      tier: null,
      grant_id: null,
      source: "none",
      remote: null,
      integration_branch: integration,
      target_branch: "main",
      allows_integration_merge: false,
      allows_local_main: false,
      allows_push_main: false,
      land_commit: null,
    };
  }
  const release = readJson(paths.release(workspace, releaseId));
  const integration = release.branch || `release/${releaseId.toLowerCase()}`;
  const batchGrant = active.find((grant) => grant.scope_kind === "batch" && grant.target_id === releaseId) || null;
  if (batchGrant) {
    const tier = batchGrant.tier;
    return {
      target_id: releaseId,
      scope_kind: "batch",
      tier,
      grant_id: batchGrant.id,
      source: "batch_scoped",
      remote: batchGrant.remote,
      integration_branch: batchGrant.integration_branch,
      target_branch: batchGrant.target_branch,
      allows_integration_merge: ["integration_only", "local_main", "push_main"].includes(tier),
      allows_local_main: ["local_main", "push_main"].includes(tier),
      allows_push_main: tier === "push_main",
      land_commit: batchGrant.land_commit,
    };
  }
  if (rmg) {
    return {
      target_id: releaseId,
      scope_kind: "batch",
      tier: "local_main",
      grant_id: rmg.id,
      source: "repository",
      remote: null,
      integration_branch: integration,
      target_branch: "main",
      allows_integration_merge: true,
      allows_local_main: true,
      allows_push_main: false,
      land_commit: null,
    };
  }
  return {
    target_id: releaseId,
    scope_kind: "batch",
    tier: null,
    grant_id: null,
    source: "none",
    remote: null,
    integration_branch: integration,
    target_branch: "main",
    allows_integration_merge: false,
    allows_local_main: false,
    allows_push_main: false,
    land_commit: null,
  };
}

/**
 * Pure check for whether a goal's current `land_goal` step is authorized by
 * effective merge authority (without human `--approved-by`).
 */
// governs: B-0acebc93, B-db2faf51, B-6ea99994
export function goalLandingAuthorized(workspace, goal, { releaseId = null } = {}) {
  const authority = resolveEffectiveMergeAuthority(workspace, { goalId: goal.id, releaseId });
  const integration = goal.integration_branch || "main";
  const authorized = integration !== "main" ? authority.allows_integration_merge : authority.allows_local_main;
  return { authority, authorized };
}

/**
 * Pure state computation for scoped merge grant lifecycle updates on landing.
 * Local/manual grants expire immediately; `push_main` records `land_commit` and stays active.
 */
// governs: B-0acebc93, B-6ea99994
export function computeScopedMergeLandingUpdate(state, { scopeKind, targetId, headCommit, now, reason }) {
  const active = state.scoped_merge_grants || [];
  const history = state.scoped_merge_history || [];
  let changed = false;
  const nextActive = [];
  const nextHistory = [...history];
  const changes = [];
  for (const grant of active) {
    if (grant.scope_kind === scopeKind && grant.target_id === targetId) {
      changed = true;
      if (grant.tier === "push_main") {
        nextActive.push({ ...grant, land_commit: headCommit });
        changes.push(`~scoped merge grant ${grant.id} land_commit -> ${headCommit.slice(0, 12)}`);
      } else {
        nextHistory.push({ ...grant, status: "expired", expired_at: now, expired_reason: reason });
        changes.push(`~scoped merge grant ${grant.id} expired (${reason})`);
      }
    } else {
      nextActive.push(grant);
    }
  }
  if (!changed) return { changed: false, nextState: state, changes };
  return {
    changed: true,
    changes,
    nextState: {
      schema_version: "1.0",
      grant: null,
      history: [],
      merge_grant: null,
      merge_history: [],
      ...state,
      scoped_merge_grants: nextActive,
      scoped_merge_history: nextHistory,
    },
  };
}

/**
 * Pure state computation for expiring all matching scoped merge grants (including `push_main`).
 */
// governs: B-0acebc93, B-6ea99994
export function computeScopedMergeExpiryUpdate(state, { scopeKind, targetIds, now, reason }) {
  const targets = new Set(targetIds);
  const active = state.scoped_merge_grants || [];
  const history = state.scoped_merge_history || [];
  let changed = false;
  const nextActive = [];
  const nextHistory = [...history];
  const changes = [];
  for (const grant of active) {
    if (grant.scope_kind === scopeKind && targets.has(grant.target_id)) {
      changed = true;
      nextHistory.push({ ...grant, status: "expired", expired_at: now, expired_reason: reason });
      changes.push(`~scoped merge grant ${grant.id} expired (${reason})`);
    } else {
      nextActive.push(grant);
    }
  }
  if (!changed) return { changed: false, nextState: state, changes };
  return {
    changed: true,
    changes,
    nextState: {
      schema_version: "1.0",
      grant: null,
      history: [],
      merge_grant: null,
      merge_history: [],
      ...state,
      scoped_merge_grants: nextActive,
      scoped_merge_history: nextHistory,
    },
  };
}

// governs: B-f3c7556c, B-c90c9fc0, B-0acebc93, B-6ea99994
function completedGoalAction(workspace, goal, graph, done) {
  if (["satisfied", "accepted"].includes(goal.status) && goalNeedsLanding(workspace, goal)) {
    // Landing merges into the integration branch: a person's step unless an
    // active scoped grant or standing merge grant covers this target locally.
    const { authority, authorized } = goalLandingAuthorized(workspace, goal);
    const grantId = authorized ? authority.grant_id : null;
    return { ...done({ action: "land_goal", text: authorized
      ? `merge the goal and remove its branch and checkout under merge grant ${grantId}`
      : "merge the goal and remove its branch and checkout; a person merges, or grants autonomy merge enable" }, null, [], !authorized),
    merge_grant: grantId,
    merge_tier: authority.tier,
    git: landingCommands(workspace, goal.branch, goal.integration_branch || "main"),
    record: `./gdd goal land --goal ${goal.id}` };
  }
  if (goal.status === "accepted") return done({ action: "none", text: "goal is accepted" }, null);
  const result = done({ action: "none", text: "satisfied; voluntary named acceptance is available" }, null, [], false);
  result.acceptance_available = true;
  const openFindings = openFindingsSummary(graph);
  if (openFindings.length) result.open_findings = openFindings;
  return result;
}

// governs: B-f3c7556c
function landingBranchExists(workspace, branch) {
  const result = spawnSync("git", ["-C", workspace, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { encoding: "utf8", env: gitProcessEnv() });
  if (![0, 1].includes(result.status)) fail("git_state_unreadable", `cannot inspect branch ${branch}`);
  return result.status === 0;
}

/** A past landing observation cannot discharge recreated owned artifacts. */
// governs: B-f3c7556c
export function goalNeedsLanding(workspace, goal) {
  if (!goal.landed_at) return true;
  validateLandingBranches(goal.branch, goal.integration_branch || "main");
  return landingBranchExists(workspace, goal.branch)
    || landingWorktrees(workspace).some(tree => tree.branch === `refs/heads/${goal.branch}`);
}

// governs: B-f3c7556c
function landingRemovalSteps(source, { primary, target, cwd }) {
  return source.flatMap(tree => {
    if (tree.path !== primary.path) return [{ cwd, args: ["worktree", "remove", { value: tree.path }] }];
    if (target && target.path !== tree.path) return [{ cwd: tree.path, args: ["switch", "--detach"] }];
    return [];
  });
}

// governs: B-f3c7556c, B-0565c26a
export function validateLandingBranches(branch, integration) {
  if (!/^(goal|release)\/[a-z0-9][a-z0-9-]*$/.test(branch || "") || !/^(main|release\/[a-z0-9][a-z0-9-]*)$/.test(integration || "")) {
    fail("invalid_landing_branch", "landing requires an owned goal/release branch and a main/release integration branch");
  }
}

/** The repository's autonomy file, or an empty one, validated fail-closed for scoped merge grants. */
// governs: B-73d00976, B-0acebc93
export function readAutonomy(workspace) {
  const path = paths.autonomy(workspace);
  if (!existsSync(path)) return { schema_version: "1.0", grant: null, history: [], merge_grant: null, merge_history: [], scoped_merge_grants: [], scoped_merge_history: [] };
  const state = readJson(path);
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    fail("unreadable_state", `${path} is not a JSON object`, { path });
  }
  const seenIds = new Set();
  const seenActiveTargets = new Set();
  if (state.scoped_merge_grants !== undefined) {
    if (!Array.isArray(state.scoped_merge_grants)) {
      fail("unreadable_state", `${path} holds scoped_merge_grants that is not an array`, { path });
    }
    for (const entry of state.scoped_merge_grants) {
      validateScopedMergeGrantEntry(entry, { activeArray: true, path, seenIds, seenActiveTargets });
    }
  }
  if (state.scoped_merge_history !== undefined) {
    if (!Array.isArray(state.scoped_merge_history)) {
      fail("unreadable_state", `${path} holds scoped_merge_history that is not an array`, { path });
    }
    for (const entry of state.scoped_merge_history) {
      validateScopedMergeGrantEntry(entry, { activeArray: false, path, seenIds, seenActiveTargets });
    }
  }
  return state;
}
