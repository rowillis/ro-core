// Process designer: Rodney Willis
// Goal lifecycle, amendment, landing, checkout, claiming, and autonomous grant commands.
import { readdirSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { computeScopedMergeExpiryUpdate, computeScopedMergeLandingUpdate, goalNeedsLanding, goalsPreservingBehavior, governingBehaviors, integrationBranchCommit, landingWorktrees, listGoals, listReleases, readAutonomy, readBehavior, readableBehaviors, validateLandingBranches } from "../lib/audit.mjs";
import { enforceOutcomesReviewed, loadBehavior, validBehavior } from "../lib/behavior-gates.mjs";
import { correctableItem, correctionAppliable, statementFingerprint } from "../lib/certification-report.mjs";
import { behaviorsEstablishedBy, citedGoalRunIds } from "../lib/close-gates.mjs";
import { openConflictCounterparts, withoutConflictWith } from "../lib/conflicts.mjs";
import { ControllerError, allocateId, appendEventLine, existsSync, fail, fingerprint, mkdirSync, paths, posixRelative, readJson, writeJsonAtomic, writeTextAtomic } from "../lib/core.mjs";
import { readTimestamp } from "../lib/cost.mjs";
import { envelopeFingerprintOf } from "../lib/envelope.mjs";
import { CORRECT_FLAGS, GOAL_NODE_STATUS, INPUT_FORM_FLAG_FORMS, LEGACY_STATUSES, PERSON_AMEND_FLAGS, SESSION_JOURNAL, TIGHTENING_FLAGS, applyInputForms, autonomousGrantRecord, beforeYouAccept, checkoutGit, journalIsLfsPointer, journalTrackedByLfs, outcomeSourceWrites, planEnvelopeDelta, planInputFormRows, planMissing, readBytesIfPresent, readPlanForSlices, requireCurrentApproval, restoreBytes, samePath, technicalReason } from "../lib/goal-snapshot.mjs";
import { deleteGrant, nfc, readGrant, refuseMalformedAuthority } from "../lib/grant.mjs";
import { readIdea } from "../lib/ideastore.mjs";
import { outcomeEnabled, writeCatalogFiles } from "../lib/outcomes.mjs";
import { liveResolves, mintUnusedId, refuseDroppedGrantPromises, requireDraftedSections, requireLiveDraftedPlan, requireSingleRoot } from "../lib/plan-helpers.mjs";
import { fsErrorCode, parseInputForms, parseOutcomeDelta, parsePlan, planAlive, planApprovalDigest, resolvePlanAt } from "../lib/plans.mjs";
import { parseBand, planEffectivePriority } from "../lib/priority.mjs";
import { validateProposal } from "../lib/proposals.mjs";
import { assertSafeRemote, readGoalClaim, writeGoalClaim } from "../lib/refstore.mjs";
import { planGoalRestatements, verifyLanding } from "../lib/releases.mjs";
import { reversalPlan, rolledBackSummary } from "../lib/reversal.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { goalSessionWrites, withSessionAction, withSessionWrite } from "../lib/sessions.mjs";
import { currentHead, staleFlag } from "../lib/staleness.mjs";
import { readTestRun, shellQuote } from "../lib/testruns.mjs";
import { FINDING_CLOSED, GOAL_TERMINAL, RISK_TRIGGERS, SEQUENCE_PREFIXES } from "../lib/transitions.mjs";
import { GoalTx, IdeaTx, PRESERVE_REFUSAL, RETIRE_REFUSAL, DRY_RUN_APPROVER, afterCommit, amendSuccessStatements, amendedGoalEnvelope, applyGrantToFlags, approvalExcusedByDryRun, bindBehaviorCallouts, bool, boundProposal, carryingSourcesOrRefuse, commands, commitAcceptance, commitGoalRestatements, define, envelopeDeltaFromFlags, existing, goalEnvelopeDelta, humanApproval, idAndText, idName, linkableOutcomeIds, many, one, oneOf, operationIdFor, optionalValue, proposalAmendFlags, proposalSupport, replayCheck, requireActiveBehavior, requireDefectBehavior, requireSupportedResolution, required, requiredGoalId, resolveBehavior, resolveGoal, resolveGoalId, resolveIdea, resolveOutcomeId, rewriteAffectedGoalDocuments, writeBehavior, writeCarriedSources, writeContext, writeGoalSnapshot } from "./_runtime.mjs";

/**
 * The outcomes a plan's `### Outcome delta` hands the goal converted from it
 * (plan §1.5): Deliver ∪ Change ∪ Propose, each fragment resolved. A delta the
 * reader cannot read refuses `outcome_delta_unreadable` naming its lines; a
 * Propose item that carries no id refuses `outcome_delta_unproposed` naming
 * each one, because the outcome it describes does not exist yet and the goal
 * cannot link it. A stub delta hands down nothing.
 */
// governs: B-f6c1eb0b
function planDeltaOutcomes(context, plan) {
  const delta = parseOutcomeDelta(plan.text);
  if (delta.state === "unreadable") {
    fail("outcome_delta_unreadable", `${plan.name}'s ### Outcome delta could not be read: ${delta.problems.join("; ")}`, {
      plan: plan.name, problems: delta.problems,
    });
  }
  if (delta.unproposed.length) {
    fail("outcome_delta_unproposed", `${plan.name}'s Outcome delta proposes ${delta.unproposed.length} outcome(s) with no id; run outcome propose for each and write its id on the item: ${delta.unproposed.map((item) => `"${item}"`).join("; ")}`, {
      plan: plan.name, unproposed: delta.unproposed,
    });
  }
  const outcomes = linkableOutcomeIds(context, [...delta.deliver, ...delta.change, ...delta.propose]);
  return { outcomes, change: linkableOutcomeIds(context, delta.change) };
}

/**
 * What a new goal says it is for, in outcome terms (plan §1.4, §3.4): the
 * outcomes it delivers or changes (`--outcome-id`, repeatable), or a technical
 * declaration with a reason (`--technical`), never both
 * (`outcome_and_technical`). With neither flag, a plan root hands down its
 * Outcome delta; an explicit flag replaces that inherited set, as
 * `--preserves` replaces a plan's callout. In an outcome-enabled repository a
 * goal left with neither refuses `outcome_or_technical_required`; before
 * enablement, and for a `--legacy-source` import of work that predates the
 * process, nothing is required. Returns the fields to set on goal.json.
 */
// governs: B-8b33abc7, B-f6c1eb0b
function goalOutcomeDeclaration(context, { plan = null, legacy = false } = {}) {
  const idsGiven = many(context.flags, "outcome-id");
  const technicalGiven = optionalValue(context.flags, "technical");
  if (idsGiven.length && technicalGiven !== null) {
    fail("outcome_and_technical", "a goal names the outcomes it delivers or changes, or declares itself technical -- never both", {
      flags: ["--outcome-id", "--technical"],
    });
  }
  if (technicalGiven !== null) return { technical: { reason: technicalReason(technicalGiven) } };
  if (idsGiven.length) return { outcomes: linkableOutcomeIds(context, idsGiven) };
  if (plan) {
    const inherited = planDeltaOutcomes(context, plan);
    if (inherited.outcomes.length) return { outcomes: inherited.outcomes };
  }
  if (!legacy && outcomeEnabled(context.workspace, { strict: true })) {
    fail("outcome_or_technical_required", `this repository is outcome-enabled: name the outcomes the goal delivers or changes with --outcome-id${plan ? ` (or in ${plan.name}'s ### Outcome delta)` : ""}, or declare it --technical with a reason`, {
      flags: ["--outcome-id", "--technical"], ...(plan ? { plan: plan.name } : {}),
    });
  }
  return {};
}

// governs: B-137e6fbf, B-ec06ee18, B-0a37d694
function legacyOrigin(context) {
  const source = optionalValue(context.flags, "legacy-source");
  if (source === null) return null;
  if (!String(source).trim()) {
    fail("invalid_value", "--legacy-source must name a non-empty legacy source", { flag: "legacy-source", value: source });
  }
  if (existsSync(paths.ledger(context.workspace))) {
    fail("migration_sealed", "the legacy migration is sealed; import once, then work in .gdd", { ledger: paths.ledger(context.workspace) });
  }
  for (const goalId of listGoals(context.workspace)) {
    const existing = readJson(paths.goal(context.workspace, goalId));
    if (existing.legacy?.source === source) {
      fail("duplicate_legacy_source", `${source} was already imported as ${goalId}`, { goal_id: goalId, source });
    }
  }
  if (bool(context.flags, "autonomous")) {
    fail("autonomous_root_required", "goal start --autonomous starts only --from-plan (an approved plan) or --from-defect", {});
  }
  if (context.actor === true || !String(context.actor).trim()) {
    fail("invalid_value", "--actor must be a non-empty actor name when importing a legacy source", { actor: context.actor });
  }
  const approvedByRaw = one(context.flags, "approved-by", null);
  let approvedBy;
  if (approvedByRaw === null && approvalExcusedByDryRun(context)) {
    approvedBy = DRY_RUN_APPROVER;
  } else if (approvedByRaw === null || approvedByRaw === true || !String(approvedByRaw).trim()) {
    fail("approval_required", "goal start --legacy-source requires --approved-by naming the person who authorized the legacy import", { source: String(source) });
  } else {
    approvedBy = String(approvedByRaw).trim();
    if (approvedBy.toLowerCase() === String(context.actor).trim().toLowerCase()) {
      fail("self_approval_refused", "--approved-by must name a person distinct from --actor on goal start --legacy-source", {
        approved_by: approvedBy,
        actor: context.actor,
      });
    }
  }
  const release_info = {};
  for (const pair of many(context.flags, "legacy-info")) {
    const [key, ...rest] = String(pair).split("=");
    if (!rest.length) fail("invalid_value", `--legacy-info expects key=value, received ${pair}`);
    release_info[key] = rest.join("=");
  }
  return {
    source: String(source),
    release_info,
    status: oneOf(one(context.flags, "legacy-status", "active"), LEGACY_STATUSES, "--legacy-status"),
    approved_by: approvedBy,
  };
}

/** `{ run_id, role, rung }` for an open `run.started`, the rung its latest `run.rung-entered`; null for no run. */

// governs: B-b3fdbbf3
// governs: B-b65aa9ac
function applyProposalAmendment(context, tx) {
  const allowed = new Set(["goal","decision","proposal","actor","workspace","process-root","now","operation-id","dry-run","json"]);
  const extra = [...context.flags.keys()].filter(key=>!allowed.has(key));
  if (extra.length) fail("invalid_value","Bound amendment takes no mutable flags or approved-by",{flags:extra});
  if (GOAL_TERMINAL.includes(tx.goal.status)) fail("goal_immutable","Agent application does not reopen terminal work");
  const decisionId = String(required(context.flags,"decision"));
  const proposalId = String(required(context.flags,"proposal"));
  const decision = tx.node(decisionId);
  const event = tx.events.find(event=>event.type === "decision.resolved" && event.payload.node_id === decisionId);
  const resolution = decision.attributes.agent_resolution;
  if (!event || decision.status !== "resolved" || fingerprint(resolution) !== fingerprint(event.payload.resolution)
    || resolution.proposal_id !== proposalId || !resolution.amendment_digest) fail("assessment_mismatch","Expected a bound agent amendment resolution");
  const applied = tx.events.find(event=>event.type === "goal.amended" && event.payload.proposal_application?.decision_id === decisionId);
  if (applied) {
    if (replayCheck(context,tx.events).replayed) return {ok:true,command:"goal amend",applied:false,replayed:true,application:applied.payload.proposal_application};
    fail("amendment_already_applied","This amendment authorization was already applied");
  }
  return withSessionAction(context, tx.goalId, { command: "goal amend", subject: decisionId }, () => {
  // Reassessment renews support for application, never the immutable resolution.
  // Use the latest assessment even when it rejected the proposal: an older
  // positive report cannot override a current unsuccessful independent check.
  const latest = tx.events.findLast(event => event.type === "proposal.assessed" && event.payload.proposal_id === proposalId);
  const support = proposalSupport(context,tx,proposalId,latest ? latest.payload.evidence_id : resolution.assessment,decisionId);
  const proposal = boundProposal(tx,proposalId);
  if (proposal.revision !== resolution.revision || proposal.digest !== resolution.digest
    || fingerprint(proposal.payload.amendment) !== resolution.amendment_digest) fail("assessment_mismatch","Resolution must retain its exact proposal revision and amendment");
  // A constraint retired since resolution no longer binds; it must not strand the amendment.
  validateProposal(context.processRoot,proposal.payload,tx.goal,tx.graph,{retired:true});
  requireSupportedResolution(tx, decision, proposal);
  const mappings = {};
  const application = {decision_id:decisionId,proposal_id:proposalId,proposal_digest:proposal.digest,amendment_digest:resolution.amendment_digest,
    resolution,assessment:support.evidence_id,reviewed_fingerprint:support.request.reviewed_fingerprint,
    mappings,coverage_before:proposal.payload.coverage_before,coverage_after:proposal.payload.coverage_after};
  let result;
  // Each intermediate amendment uses the shared in-memory transaction and validates
  // as a dry run. Only the final operation commits, including every prior change.
  for (const [index,operation] of proposal.payload.amendment.entries()) {
    const planned = proposalAmendFlags(context,tx,{payload:{amendment:[operation]}});
    Object.assign(mappings,planned.mappings);
    planned.flags.set("goal",[tx.goalId]);
    const dryRun = context.dryRun || index < proposal.payload.amendment.length - 1;
    const inner = {...context,flags:planned.flags,dryRun,amendmentTx:tx,proposalApplication:application};
    tx.context = inner;
    result = commands["goal amend"](inner);
  }
  return result;
  });
}

/** Reassess individually; no inference from a legacy trigger supplies an answer. */

// governs: B-f0c2f8f6
function replacementRoot(context, supersedes, plan, defect) {
  if (plan && defect) return null; // The ordinary both-roots refusal owns this case.
  const candidates = supersedes.map((id) => readJson(paths.goal(context.workspace, id)))
    .filter((goal) => goal.status === "cancelled" && Boolean(goal.origin?.plan) !== Boolean(goal.origin?.defect_behavior_id));
  const matches = candidates.filter((goal) => {
    if (plan) return goal.origin.plan && resolvePlanAt(context, String(plan)).path === resolvePlanAt(context, goal.origin.plan).path;
    if (defect) return goal.origin.defect_behavior_id === resolveBehavior(context, defect);
    return true;
  });
  const roots = new Set(matches.map((goal) => goal.origin.plan
    ? `plan:${resolvePlanAt(context, goal.origin.plan).path}` : `defect:${goal.origin.defect_behavior_id}`));
  if (roots.size > 1) fail("ambiguous_replacement_root", "cancelled predecessors have different roots; name --from-plan or --from-defect", { goals: matches.map((goal) => goal.id) });
  if (!matches.length) return null;
  const predecessor = matches[0];
  // Existence is still checkable; only the original root's live disposition is exempt.
  if (predecessor.origin.plan) resolvePlanAt(context, predecessor.origin.plan);
  else readBehavior(context.workspace, resolveBehavior(context, predecessor.origin.defect_behavior_id));
  return { ...predecessor, resolves: [...new Set(matches.flatMap((goal) => goal.resolves || []))] };
}

// governs: B-03d66881, B-4a8889fb, B-80fe525c, B-9530f83c, B-aa4bf960, B-c724cbb5, B-cb47574e, B-d4cdeb49, B-d673d935, B-d78ab0bb, B-f0c2f8f6, B-f3f59051
// governs: B-f7798f4f
// governs: B-11c2cd37, B-73d00976, B-3968c610, B-72cb174a, B-cb38097d, B-8b33abc7, B-f6c1eb0b
// governs: B-29c49d21, B-2ad140d5, B-cc05b553, B-d5995473, B-beadb5aa, B-dd61f87b, B-0bb1f2bb, B-788c8b46, B-ff75096a, B-b42083b5, B-137e6fbf, B-bfc7685c
// governs: B-48bb2bf9, B-43b04114, B-4ef1f502
// governs: B-0565c26a, B-f03835e5
// governs: B-1ffb7a6c, B-0a37d694
define("goal start", (context) => withSessionWrite(context, () => {
  if (context.flags.has("final-acceptance")) {
    fail("removed_flag", "--final-acceptance was removed: acceptance always requires --approved-by, whatever a goal declares", {
      flag: "--final-acceptance", replacement: "goal accept --approved-by",
    });
  }
  const { flags, workspace } = context;
  let consumeGrantPath = null;
  const earlyPlan = one(flags, "from-plan");
  if (earlyPlan && earlyPlan !== true && !context.planCalloutsAlreadyBound) {
    const resolvedPlan = resolvePlanAt(context, String(earlyPlan));
    const parsedPlan = parsePlan(resolvedPlan.text);
    if (applyGrantToFlags(context, resolvedPlan, parsedPlan)) consumeGrantPath = resolvedPlan.path;
  }
  const title = required(flags, "title");
  // Stored in the same canonical form `flagsMatchSlice` compares in, so a
  // goal never records an outcome its grant did not authorize (CON-0009).
  const outcome = nfc(required(flags, "outcome"));
  const success = many(flags, "success");
  if (!success.length) fail("missing_argument", "at least one --success criterion is required");
  let constraints = many(flags, "constraint");
  const level = oneOf(one(flags, "risk", "lightweight"), ["lightweight", "medium", "high"], "--risk");
  const triggers = many(flags, "trigger");
  for (const trigger of triggers) oneOf(trigger, RISK_TRIGGERS, "--trigger");
  const goalId = one(flags, "id", null) && one(flags, "id") !== true
    ? String(one(flags, "id"))
    : mintUnusedId("GOAL", "goal", context, idName(flags, title), listGoals(workspace));
  if (existsSync(paths.goal(workspace, goalId))) fail("duplicate_goal", `goal already exists: ${goalId}`, { goal_id: goalId });
  const legacy = legacyOrigin(context);

  const now = context.now;
  const criteria = success.map((statement, index) => ({ id: `SC-${String(index + 1).padStart(4, "0")}`, statement }));
  const baseCommit = currentHead(workspace) || null;
  const supersedes = many(flags, "supersedes").map((given) => {
    const superseded = resolveGoal(context, given);
    if (superseded === goalId) fail("invalid_value", "a goal cannot supersede itself", { goal_id: goalId });
    /**
     * A supersedes link says "this goal replaces one that finished" — the
     * refused attempt and its retry read as one history. A goal still in flight
     * has not finished, so the link asserts something that is not true yet and
     * becomes false in a different way if that goal later satisfies. Stop the
     * one in flight first, then start the goal that replaces it.
     */
    const replacedStatus = readJson(paths.goal(workspace, superseded)).status;
    if (!GOAL_TERMINAL.includes(replacedStatus)) {
      fail("goal_not_terminal", `${superseded} is ${replacedStatus}, not finished; a goal supersedes one that has completed or been cancelled, not one still in flight`, {
        goal_id: superseded, status: replacedStatus,
      });
    }
    return superseded;
  });
  const explicitIdeaId = one(flags, "from-idea");
  const planOrigin = one(flags, "from-plan");
  const defectId = one(flags, "from-defect");
  const autonomous = bool(flags, "autonomous");
  const retainedRoot = !legacy && !autonomous ? replacementRoot(context, supersedes, planOrigin, defectId) : null;
  if (autonomous && (legacy || !(planOrigin && planOrigin !== true) && !(defectId && defectId !== true))) {
    fail("autonomous_root_required", "goal start --autonomous starts only --from-plan (an approved plan) or --from-defect", {});
  }
  /**
   * A behavior this goal must not break becomes one of the goal's own
   * constraints, carrying the behavior's current sentence and its identifier.
   * Nothing new enforces it: `constraint_evidence` already refuses to close a
   * goal whose constraints lack current passing evidence, and `gdd next`
   * already routes an uncovered constraint to `produce_evidence`. So naming a
   * behavior here converts "please don't regress this" into a completion
   * predicate the audit computes.
   *
   * Both start from flags alone. A plan root below can replace either with
   * what the plan itself declares, through the same door `bindBehaviorCallouts`
   * already gives `plan specify` and `emitGoalFromPlan` for these callouts.
   */
  let preserved = many(flags, "preserves").map((given) => {
    const id = resolveBehavior(context, given);
    const behavior = requireActiveBehavior(workspace, id, PRESERVE_REFUSAL);
    return { statement: behavior.statement, behavior_id: id };
  });
  let retires = many(flags, "retires").map((given) => resolveBehavior(context, given));
  const ideaId = explicitIdeaId || retainedRoot?.origin.idea_id;
  let linkedIdeaId = null;
  let linkedIdea = null;
  if (ideaId && ideaId !== true) {
    linkedIdeaId = resolveIdea(context, ideaId);
    const fetched = readIdea(workspace, linkedIdeaId, { fetch: true });
    linkedIdea = fetched.idea;
    if (linkedIdea.status === "discarded") fail("idea_discarded", `${linkedIdea.id} was discarded; reopening is not possible`, { idea_id: linkedIdea.id });
    if (linkedIdea.status === "parked") fail("idea_parked", `${linkedIdea.id} is parked; reopen it before emitting a goal`, { idea_id: linkedIdea.id });
    const ideaErrors = validateAgainst(context.processRoot, "idea.schema.json", linkedIdea, "idea.json");
    if (ideaErrors.length) fail("schema_violation", "the resulting idea would not conform to the schema", { errors: ideaErrors });
  }

  /**
   * The idea's constraints are the stream's, and every slice used to get all of
   * them. Dropping one meant restating every other on `--constraint`, which
   * silently loses whichever the author forgets — so a slice that could not
   * satisfy an inherited constraint had them retired by hand with
   * `goal amend --retire-constraint --approved-by` after the fact.
   *
   * `--without-constraint` names one to leave behind, by any fragment that
   * matches exactly one of them, the way an identifier fragment works
   * everywhere else here. It changes what this goal inherits and never touches
   * the idea: the remainder is still the stream's record.
   */
  const declined = many(context.flags, "without-constraint").map((given) => String(given).trim());
  if (context.flags.has("without-constraint") && flags.has("constraint")) {
    fail("invalid_value", "--constraint replaces the inherited set outright, so --without-constraint has nothing to take out of it", {});
  }
  if (!flags.has("constraint") && (linkedIdea?.constraints || []).length) {
    // `plan emit` hands down the slice's share when the plan says which
    // constraints its slices own; exclusions still match the idea's whole set.
    let kept = [...(context.sliceConstraints ?? (linkedIdea?.constraints || []))];
    for (const fragment of declined) {
      if (!fragment) fail("invalid_value", "--without-constraint needs the text to match", {});
      // Each fragment is matched against the idea's whole set, not against
      // what earlier exclusions left: a fragment ambiguous on the idea stays
      // ambiguous however the flags are ordered.
      const matched = (linkedIdea?.constraints || []).filter((item) => item.includes(fragment));
      if (!matched.length) {
        fail("no_such_constraint", `no constraint on ${linkedIdeaId} matches ${fragment}`, { idea_id: linkedIdeaId, fragment });
      }
      if (matched.length > 1) {
        fail("ambiguous_constraint", `${fragment} matches ${matched.length} of ${linkedIdeaId}'s constraints; name enough to pick one`, { idea_id: linkedIdeaId, fragment, matched });
      }
      kept = kept.filter((item) => item !== matched[0]);
    }
    constraints = kept;
  } else if (declined.length) {
    fail("no_such_constraint", `${linkedIdeaId} has no constraints to leave behind`, { idea_id: linkedIdeaId });
  }

  /**
   * The root of a goal is checkable, never self-declared: --legacy-source
   * imports pre-existing work and is exempt (there is neither a plan nor a
   * falsifiable behaviour behind already-finished external work); everything
   * else names a live, fully-drafted plan or a behaviour currently carrying a
   * defect. When an idea is also in play - always, for idea to-goal, direct
   * or funneled - the plan must actually be that idea's own, checked against
   * its plan_ids rather than the plan document's hand-editable `> Idea:` line.
   */
  const hasPlanRoot = planOrigin && planOrigin !== true;
  const hasDefectRoot = defectId && defectId !== true;
  let defectBehaviorId = null;
  let inheritedResolves = [];
  let droppedResolves = [];
  let droppedPreserveRetire = [];
  let autonomousPlan = null;
  let planEnvelope = null;
  let planInputForms = { rows: [], none: null };
  // Parsed before any root check so a malformed value is refused the same
  // way on every root.
  const flagInputForms = flags.has("input-form") ? inputFormsFromFlags(context) : null;
  let rootPlan = null;
  if (retainedRoot) {
    if (linkedIdea && retainedRoot.origin.plan && !linkedIdea.plan_ids.includes(resolvePlanAt(context, retainedRoot.origin.plan).name)) {
      fail("plan_not_on_idea", "the retained root is not on the named idea's plan_ids", { idea_id: linkedIdeaId });
    }
    defectBehaviorId = retainedRoot.origin.defect_behavior_id || null;
    // Keep the predecessor's obligations, including already resolved ones. This
    // does not fabricate new defects or copy its autonomous authority.
    inheritedResolves = retainedRoot.resolves || [];
    planInputForms = { rows: retainedRoot.input_forms || [], none: retainedRoot.input_forms_none || null };
  }
  if (!legacy) {
    if (hasPlanRoot && hasDefectRoot) {
      fail("both_roots_given", "goal start accepts --from-plan or --from-defect, not both", {
        plan: String(planOrigin), behavior_id: String(defectId),
      });
    }
    if (hasPlanRoot || retainedRoot?.origin.plan) {
      const requestedPlan = String(planOrigin || retainedRoot.origin.plan);
      const resolvedPlan = resolvePlanAt(context, requestedPlan);
      const parsedPlan = parsePlan(resolvedPlan.text);
      // Root shape first, so a plan naming both roots is refused
      // both_roots_given whatever else is wrong with it; then, under
      // --autonomous, the approval, so any edit to an approved plan --
      // including one that empties a section -- reads as the approval
      // going stale; then the drafting check every plan start has.
      requireSingleRoot(resolvedPlan, parsedPlan);
      if (autonomous) {
        const approval = requireCurrentApproval(resolvedPlan, parsedPlan);
        autonomousPlan = { plan: resolvedPlan.name, approved_by: approval.approved_by, digest: planApprovalDigest(parsedPlan) };
      }
      if (retainedRoot) requireDraftedSections(resolvedPlan, parsedPlan);
      else requireLiveDraftedPlan(resolvedPlan, parsedPlan);
      planEnvelope = planEnvelopeDelta(resolvedPlan);
      const currentPlanForms = planInputFormRows(resolvedPlan, { requireAuthored: !flagInputForms && !retainedRoot });
      // Historical forms fill an unauthored plan; authored rows and malformed
      // rows still go through the ordinary parser, even with explicit flags.
      if (!retainedRoot || parseInputForms(resolvedPlan.text).state === "authored") planInputForms = currentPlanForms;
      rootPlan = resolvedPlan;
      const effPriority = planEffectivePriority(parsedPlan);
      if (!flags.has("goal-priority")) {
        flags.set("goal-priority", [effPriority.band]);
        flags.set("goal-priority-source", [effPriority.source]);
      }
      /**
       * `goal start --from-plan` is a fourth door onto the same root a plan
       * document names, alongside `plan specify`, `plan emit`, and `plan
       * to-goal` (the latter two through `emitGoalFromPlan`). `idea to-goal`
       * takes a plan root only by delegating here, so this one check closes
       * the door for both call shapes at once.
       */
      requireSingleRoot(resolvedPlan, parsedPlan);
      if (linkedIdea && !linkedIdea.plan_ids.includes(resolvedPlan.name)) {
        fail("plan_not_on_idea", `${resolvedPlan.name} is not on ${linkedIdeaId}'s plan_ids`, {
          plan: resolvedPlan.name, idea_id: linkedIdeaId,
        });
      }
      /**
       * A defect-rooted plan's whole purpose is the obligation it names. This
       * is the same low-level primitive `plan to-goal` calls after doing this
       * exact inheritance itself (`emitGoalFromPlan` / `bindResolvesCallout`,
       * `convert: true` — always the whole live set, staleness dropped rather
       * than refused); without it here, calling this primitive directly on a
       * fully drafted defect plan minted a goal owing nothing, silently,
       * through the one door that skipped it. `--resolves` can still name
       * additional behaviors beyond the plan's own set, same as it always
       * could alongside `--from-plan` on an idea-rooted plan.
       *
       * Skipped when `emitGoalFromPlan` is the caller (`plan emit` / `plan
       * to-goal`): it already ran this exact inheritance — narrower for
       * `plan emit --resolves`, per `bindResolvesCallout` — and doing it again
       * here would silently widen a narrowed slice back out to the whole set.
       */
      if (parsedPlan.resolves.length && !context.planCalloutsAlreadyBound) {
        const inherited = liveResolves(parsedPlan, context);
        inheritedResolves = [...new Set([...inheritedResolves, ...inherited.live])];
        droppedResolves = inherited.dropped.filter((entry) => !inheritedResolves.includes(entry.behavior_id));
      }
      /**
       * Preserves and Retires are bound through the exact function `plan
       * specify` and `emitGoalFromPlan` already use for the same callouts —
       * not a second copy of their replace-not-add, drop-stale logic. An
       * explicit --preserves/--retires flag on this call still wins over the
       * plan's own callout: that is `bindBehaviorCallouts`'s own semantics,
       * unchanged, now reachable from this fourth door too.
       *
       * Skipped under the same `planCalloutsAlreadyBound` marker as Resolves,
       * sharing one reason with it: `emitGoalFromPlan` only sets a concrete
       * --preserves/--retires flag when the bound result is non-empty
       * (`if (bound.preserves.length) goalFlags.set(...)`, mirrored for
       * Resolves by `if (resolved.resolves.length) goalFlags.set(...)`), so
       * a callout narrowed to nothing leaves no flag for any of the three to
       * see. Without this guard, that case falls through to reading the
       * plan's own callout directly — still carrying the stale entry, since
       * `emitGoalFromPlan` bound it with `write: false` and never rewrote
       * the document — and reports the drop a second time, confirmed by
       * running this without the guard: `plan to-goal` on a plan whose sole
       * Retires entry had since been retired produced a `!retires ... was
       * not inherited` change line of its own, which `plan to-goal` must
       * never narrate as a change line — of the two `emitGoalFromPlan`
       * wrappers, only `plan emit` does that (`goal start --from-plan` used
       * directly narrates its own drops the same way; see the guard's own
       * JSDoc on `emitGoalFromPlan` below).
       *
       * Resolves needs the guard for a second, harsher reason Preserves and
       * Retires do not share: a `--resolves` flag given directly to `goal
       * start` ADDS to what the plan inherits rather than replacing it (the
       * final `resolves` list unions `inheritedResolves` with the flag's own
       * value, below), so re-deriving `inheritedResolves` from the plan a
       * second time here would union the plan's *whole* live Resolves set
       * back in even when `emitGoalFromPlan` had already narrowed it to a
       * non-empty subset (`plan emit --resolves B-one` on a plan whose
       * Resolves also names `B-two`) — silently widening the slice back out,
       * not merely duplicating a drop report. Preserves/Retires cannot widen
       * the same way: `bindBehaviorCallouts`'s flag path *replaces* rather
       * than adds, so recomputing it with the same --preserves/--retires
       * flag still present returns that same supplied set again, never the
       * plan's larger one.
       */
      if (!context.planCalloutsAlreadyBound) {
        // `--clear-preserves`/`--clear-retires` reach `bindBehaviorCallouts`
        // through this door too (its `clear-${flag}` check reads `context.flags`
        // directly, with no notion of which command is calling), so the same
        // opposite-things refusal `plan specify` already gives the combination
        // applies here, rather than the supplied list silently winning.
        for (const flag of ["preserves", "retires"]) {
          if (context.flags.has(`clear-${flag}`) && context.flags.has(flag)) {
            fail("invalid_value", `--clear-${flag} and --${flag} say opposite things; supply one`, { flag });
          }
        }
        const boundCallouts = bindBehaviorCallouts(resolvedPlan.text, parsedPlan, context, { write: false });
        preserved = boundCallouts.preserves.map((id) => ({ statement: readBehavior(workspace, id).statement, behavior_id: id }));
        retires = boundCallouts.retires;
        droppedPreserveRetire = boundCallouts.dropped;
      }
    } else if (hasDefectRoot && !retainedRoot) {
      defectBehaviorId = requireDefectBehavior(context, defectId, "--from-defect");
      if (!flagInputForms) {
        fail("input_forms_required", "goal start --from-defect states what the work accepts of each input it does not control: "
          + `--input-form '${INPUT_FORM_FLAG_FORMS[0]}' per input, or --input-form '${INPUT_FORM_FLAG_FORMS[1]}' when it reads none`, {
          forms: INPUT_FORM_FLAG_FORMS,
        });
      }
    } else if (!retainedRoot) {
      fail("missing_root", "goal start requires --from-plan or --from-defect, unless --legacy-source is given", {});
    }
  }
  for (const id of retires) {
    if (preserved.some((item) => item.behavior_id === id)) {
      fail("preserve_and_retire", `${id} cannot be both preserved and retired by the same goal`, { behavior_id: id });
    }
    requireActiveBehavior(workspace, id, RETIRE_REFUSAL);
  }
  const autonomousGrant = autonomous ? autonomousGrantAtStart(context, autonomousPlan) : null;
  if (autonomousGrant && !triggers.includes("authority_expansion_or_external_commitment")) {
    triggers.push("authority_expansion_or_external_commitment");
  }
  const constraintItems = [...constraints.map((statement) => ({ statement })), ...preserved]
    .map((item, index) => ({ ...item, id: `CON-${String(index + 1).padStart(4, "0")}` }));
  const goal = {
    schema_version: "1.0",
    id: goalId,
    title,
    outcome,
    success: criteria,
    constraints: constraintItems,
    scope: { in: many(flags, "in"), out: many(flags, "out") },
    risk: { level, triggers },
    authority: {
      autonomous_repairs: !bool(flags, "no-autonomous-repairs"),
      scope_change: "human",
      preauthorized_actions: [],
      ...(autonomousGrant ? { autonomous: autonomousGrant } : {}),
    },
    /**
     * Where this goal started, so a refusal can restore its paths without
     * guessing which commits were its own. `goal.branch` cannot answer that —
     * it is a naming convention, and neither the goal this stream exists
     * because of nor this one has a branch of the name it declares. Absent
     * outside a git repository and on every goal that already exists, and an
     * absent base is a refusal rather than a fallback.
     */
    ...(baseCommit ? { base_commit: baseCommit } : {}),
    /**
     * What this goal replaces. A refused attempt and the goal taking it on again
     * are one history, and without the link they are two goals with similar
     * names and no way to tell which came first or why.
     */
    ...(supersedes.length ? { supersedes } : {}),
    ...(one(flags, "goal-priority") && one(flags, "goal-priority") !== true
      ? { priority: { ...parseBand(one(flags, "goal-priority"), "--goal-priority"), source: oneOf(one(flags, "goal-priority-source", "idea-copy"), ["idea-copy", "plan-override", "goal-stored", "read-time-default"], "--goal-priority-source") } }
      : {}),
    status: legacy ? legacy.status : "active",
    // The identifier already carries the name, so the branch is just the identifier.
    branch: `goal/${goalId.toLowerCase()}`,
    integration_branch: "main",
    created_at: now,
    updated_at: now,
  };

  /**
   * goal.resolves is the promise a goal owes a resolution for; the root is
   * where it came from. --from-defect implies the promise (the root behaviour
   * is exactly the one thing this goal must answer for), a defect-rooted
   * --from-plan implies the plan's whole live Resolves set (above), and
   * --resolves states a promise directly, legally alongside --from-plan since
   * a plan root names no single defect of its own. All three validate through
   * the same rule as the root check above, and all three can name the same
   * behaviour without conflict — the array is deduplicated, and the schema
   * requires uniqueItems.
   */
  const resolvesGiven = many(flags, "resolves").map((given) => requireDefectBehavior(context, given, "--resolves"));
  const resolves = [...new Set([
    ...(defectBehaviorId ? [defectBehaviorId] : []),
    ...inheritedResolves,
    ...resolvesGiven,
  ])];

  // The plan's sections as this goal starts from them, so a later edit reads as
  // drift; a replacement goal is held to the plan as it reads now.
  const planDigest = rootPlan ? { plan_digest: planApprovalDigest(parsePlan(rootPlan.text)) } : {};
  if (linkedIdeaId || (hasPlanRoot && !legacy) || defectBehaviorId) {
    goal.origin = {
      ...(linkedIdeaId ? { idea_id: linkedIdeaId } : {}),
      ...(hasPlanRoot && !legacy ? { plan: String(planOrigin), ...planDigest } : {}),
      ...(defectBehaviorId ? { defect_behavior_id: defectBehaviorId } : {}),
    };
  }
  if (retainedRoot) goal.origin = { ...retainedRoot.origin, ...planDigest, ...(linkedIdeaId ? { idea_id: linkedIdeaId } : {}) };
  goal.certification_required = !legacy;
  // A new goal keeps its required tests in a registry; a legacy import keeps its old contract.
  if (legacy) goal.targeted_run_required = false;
  else goal.test_registry_required = true;
  // The goal's envelope delta: the --envelope-* flags when any is given,
  // otherwise the plan's own `### Operating envelope` subsection. Either way
  // it needs a person's --approved-by, autonomous grant or not.
  const envelopeDelta = goalEnvelopeDelta(context, envelopeDeltaFromFlags(context) || planEnvelope);
  if (envelopeDelta) goal.envelope = envelopeDelta;
  // What the work accepts of each input it does not control: the
  // --input-form flags when any is given, otherwise the plan's own
  // `### Input forms` subsection - rows, or an explicit none. Neither on a
  // --legacy-source goal given no flag.
  applyInputForms(goal, flagInputForms || planInputForms);
  if (retires.length) goal.retires = retires;
  if (resolves.length) goal.resolves = resolves;
  // What the goal is for, in outcome terms: --outcome-id, --technical, or the
  // plan root's Outcome delta; required once the repository is outcome-enabled.
  Object.assign(goal, goalOutcomeDeclaration(context, { plan: rootPlan, legacy: Boolean(legacy) }));
  /**
   * What the catalog already says about the paths this goal declared in scope,
   * recorded once at creation so the first thing anyone reads about the goal
   * names the rules it is working inside.
   *
   * A convenience, never the source of truth: `status`, `next`, and `goal.md`
   * recompute the same set live from the catalog and the goal's own state,
   * which is what makes the mechanism reach goals that were already active
   * before this field existed. There is no graph yet at this point, so
   * `scope.in` is the only source of paths — a goal that declared no scope
   * gets no snapshot and loses nothing by it.
   */
  const governingAtStart = governingBehaviors(workspace, goal, { nodes: [] });
  // The snapshot keeps each behavior once, as goal.schema.json records it.
  if (governingAtStart.length) goal.governing_behaviors = governingAtStart.map(({ also_grains: _also, ...row }) => row);
  if (legacy) goal.legacy = { source: legacy.source, release_info: legacy.release_info, imported_at: now, approved_by: legacy.approved_by };

  const node = (id, type, title2, status, attributes) => ({ id, type, title: title2, status, attributes, created_at: now, updated_at: now });
  const nodes = [
    node(goalId, "goal", title, legacy ? GOAL_NODE_STATUS[legacy.status] : "active", { outcome, ...(goal.envelope ? { envelope: envelopeFingerprintOf(goal.envelope) } : {}) }),
    ...criteria.map((item) => node(item.id, "success_criterion", item.statement, "pending", { statement: item.statement })),
    ...constraintItems.map((item) => node(item.id, "constraint", item.statement, "pending", {
      statement: item.statement,
      ...(item.behavior_id ? { behavior_id: item.behavior_id } : {}),
    })),
  ];
  const edges = [...criteria, ...constraintItems].map((item) => ({ source: item.id, target: goalId, relation: "derived_from", created_at: now }));
  const nextSequences = Object.fromEntries(SEQUENCE_PREFIXES.map((prefix) => [prefix, 1]));
  nextSequences.SC = criteria.length + 1;
  nextSequences.CON = constraintItems.length + 1;
  const graph = { schema_version: "1.0", goal_id: goalId, nodes, edges, next_sequences: nextSequences };

  const goalErrors = validateAgainst(context.processRoot, "goal.schema.json", goal, "goal.json");
  const graphErrors = validateAgainst(context.processRoot, "graph.schema.json", graph, "graph.json");
  if (goalErrors.length || graphErrors.length) fail("schema_violation", "the new goal would not conform to the schemas", { errors: [...goalErrors, ...graphErrors] });

  const payload = {
    title, branch: goal.branch, risk: goal.risk,
    ...(legacy ? { legacy_source: legacy.source, status: goal.status, approved_by: legacy.approved_by } : {}),
    ...(autonomousGrant ? { autonomous: autonomousGrant } : {}),
    ...(goal.outcomes || goal.technical ? { outcomes_set: { ...(goal.outcomes ? { outcomes: goal.outcomes } : { technical: goal.technical.reason }) } } : {}),
  };
  const sourceWrites = outcomeSourceWrites(context, goalId, goal.outcomes || []);
  const operationId = operationIdFor(context, goalId);
  const event = {
    schema_version: "1.0", id: "EVT-000001", goal_id: goalId, type: legacy ? "legacy.imported" : "goal.created",
    timestamp: now, actor: context.actor, operation_id: operationId, payload,
  };
  // Resolves, Preserves, and Retires can each drop a stale entry inherited
  // from the plan; combined here so every drop this command makes is said
  // out loud the same way, the same as `plan emit` already says its own.
  const droppedEntries = [...droppedResolves, ...droppedPreserveRetire];
  // `plan emit` is not the only door that emits under a grant: this one does
  // too, through --from-plan, and a promise that went stale between the grant
  // and here must refuse identically rather than narrow the goal in silence.
  if (consumeGrantPath) {
    refuseDroppedGrantPromises(String(one(flags, "from-plan")), (readGrant(consumeGrantPath) || {}).grant, droppedEntries);
  }
  const changes = [
    `+goal ${goalId} ${title}`,
    ...nodes.map((item) => `+node ${item.id} (${item.type}, ${item.status})`),
    ...edges.map((edge) => `+edge ${edge.source} -${edge.relation}-> ${edge.target}`),
    ...(goal.status === "active" ? [`~context active_goal -> ${goalId}`] : []),
    ...droppedEntries.map((item) => `!${item.callout} ${item.behavior_id} `
      + `${item.reason === "resolved" ? "was resolved" : "is retired"} and was not inherited`),
    ...sourceWrites.changes,
  ];
  const droppedCallouts = droppedEntries.length ? { dropped_callouts: droppedEntries } : {};
  if (context.dryRun) {
    return { ok: true, command: "goal start", goal_id: goalId, operation_id: operationId, applied: false, dry_run: true, changes, goal, graph, ...droppedCallouts };
  }

  // The outcomes the goal names record it as a source first (all or none);
  // anything after that fails puts their bytes back, so a refused start
  // leaves no outcome naming a goal that does not exist.
  const previousOutcomes = sourceWrites.entries.map(({ path }) => ({ path, bytes: readBytesIfPresent(path) }));
  const previousContext = readBytesIfPresent(paths.context(workspace));
  const enrollmentWrites = goal.status === "active" ? goalSessionWrites(context, goalId) : [];
  writeCatalogFiles(workspace, sourceWrites.entries);
  let unreadable;
  try {
    mkdirSync(paths.goalRoot(workspace, goalId), { recursive: true });
    unreadable = writeGoalSnapshot(workspace, goalId, goal, graph);
    appendEventLine(paths.goalEvents(workspace, goalId), event);
    // An imported goal that is not active must not steal the active-goal pointer.
    if (goal.status === "active") writeContext(context, goalId);
    if (linkedIdeaId) {
      try {
        const ideaTx = new IdeaTx(context, linkedIdeaId);
        ideaTx.idea.goal_ids = ideaTx.idea.goal_ids || [];
        if (!ideaTx.idea.goal_ids.includes(goalId)) ideaTx.idea.goal_ids.push(goalId);
        ideaTx.changes.push(`+goal ${goalId} from ${linkedIdeaId}`);
        ideaTx.commit("idea.goal-created", { goal_id: goalId });
        changes.push(`~idea ${linkedIdeaId} +goal ${goalId}`);
      } catch (error) {
        rmSync(paths.goalRoot(workspace, goalId), { recursive: true, force: true });
        restoreBytes(paths.context(workspace), previousContext);
        throw error;
      }
    }
  } catch (error) {
    for (const { path, bytes } of previousOutcomes) restoreBytes(path, bytes);
    rmSync(paths.goalRoot(workspace, goalId), { recursive: true, force: true });
    restoreBytes(paths.context(workspace), previousContext);
    for (const item of enrollmentWrites) restoreBytes(item.path, item.before);
    throw error;
  }
  if (consumeGrantPath) deleteGrant(consumeGrantPath);
  return {
    ok: true, command: "goal start", goal_id: goalId, operation_id: operationId, applied: true, changes, branch: goal.branch, goal, ...droppedCallouts,
    // Reused from the snapshot this same call just wrote (B-11c2cd37): a
    // fresh goal declaring `--in` scope reads the catalog before it has a
    // graph, and that read can hit the same unreadable record every other
    // mutation reports.
    ...(unreadable.length ? { unreadable_behaviors: unreadable } : {}),
  };
}));

// governs: B-77f56d7e
const goalStatusCommand = (to, eventType) => (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const reason = one(context.flags, "reason", null);
  tx.setGoalStatus(to);
  return tx.commit(eventType, { status: to, ...(reason && reason !== true ? { reason } : {}) });
};

// governs: none
define("goal pause", goalStatusCommand("paused", "goal.paused"));

/**
 * Restate preservation constraints on an in-flight goal whose catalog wording
 * was amended by a `satisfied`/`accepted` goal already landed in `HEAD`
 * ancestry or by an open release co-member, without `--approved-by`.
 */
// governs: B-a8eeb99f, B-e4934d29
define("goal restate", (context) => {
  const goalId = resolveGoalId(context);
  const goalPath = paths.goal(context.workspace, goalId);
  if (!existsSync(goalPath)) fail("unknown_goal", `no such goal: ${goalId}`, { goal_id: goalId });
  const goal = readJson(goalPath);
  if (GOAL_TERMINAL.includes(goal.status)) {
    fail("already_closed", `${goalId} is ${goal.status}; terminal goals keep their quoted wording`, {
      goal_id: goalId, status: goal.status,
    });
  }
  const openReleases = listReleases(context.workspace)
    .map(id => readJson(paths.release(context.workspace, id)))
    .filter(release => !["deployed", "cancelled", "joined"].includes(release.status) && (release.goal_ids || []).includes(goalId));
  const mergedRelease = openReleases.length
    ? { id: openReleases[0].id, goal_ids: [...new Set(openReleases.flatMap(release => release.goal_ids || []))] }
    : null;
  const planned = planGoalRestatements(context, [goalId], { release: mergedRelease, refuseUnrestatable: true });
  if (!planned.length) {
    return {
      ok: true,
      command: "goal restate",
      goal_id: goalId,
      ...(context.dryRun ? { dry_run: true } : {}),
      applied: false,
      changes: [],
      restated: [],
    };
  }
  const memberAmender = planned.find(item => item.provenance === "release_member")?.amended_by;
  const effectiveRelease = memberAmender
    ? openReleases.find(release => (release.goal_ids || []).includes(memberAmender)) || null
    : null;
  const { committed, restated } = commitGoalRestatements(context, goalId, planned, effectiveRelease, "goal restate");
  return {
    ...committed,
    command: "goal restate",
    restated,
  };
});

// governs: B-053e78d2, B-1b0a366b, B-7b5636b7, B-eb36f252, B-99a078cb, B-8967e21d, B-d673d935, B-7a5f84b4, B-df169aee
// governs: B-419d989c, B-6ea99994
define("goal cancel", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const approver = humanApproval(context, "cancelling a goal");
  const reason = one(context.flags, "reason", null);
  const previousStatus = tx.startedStatus;
  /**
   * Refusing a goal that completed makes every behavior it established false:
   * the work that made those sentences true is being withdrawn. Leaving them
   * active would serve them to the next goal on those paths as binding
   * requirements. Cancelling from a live status retires nothing either way —
   * not because a goal abandoned in flight established nothing (`behavior
   * capture --goal` works on any goal regardless of status, and is routinely
   * used mid-flight), but because abandonment does not attempt to withdraw
   * the work the way a refusal does.
   */
  const refused = ["satisfied", "accepted"].includes(previousStatus);
  const established = refused ? behaviorsEstablishedBy(context, goalId) : [];
  // A cancelled goal no longer owns the transfer, including findings its
  // acceptance previously resolved. Return them on abandonment and refusal.
  const carryingSources = carryingSourcesOrRefuse(context, goalId, { includeResolved: true });
  // Retirement discharges behavior transfers, unlike transfers to the goal
  // being withdrawn. Discover every source before writing any of them.
  const behaviorSources = new Map();
  for (const behaviorId of established) {
    for (const source of carryingSourcesOrRefuse(context, behaviorId)) {
      if (source.goal_id === goalId) continue;
      const findingIds = behaviorSources.get(source.goal_id) || [];
      behaviorSources.set(source.goal_id, [...findingIds, ...source.finding_ids]);
    }
  }
  // Another goal in flight may be preserving one of these. Retiring it under
  // that goal would gate it on a constraint the catalog now denies, so refuse
  // and name it rather than break it quietly — the same rule `behavior remove`
  // enforces, applied where the retirement is a side effect.
  // `goalsPreservingBehavior` already skips terminal goals, and this path runs
  // only from `satisfied` or `accepted` — both terminal — so the goal being
  // cancelled can never appear in its own result. No self-filter is needed.
  const stranded = established.flatMap((behaviorId) => goalsPreservingBehavior(context.workspace, behaviorId)
    .map((item) => ({ behavior_id: behaviorId, ...item })));
  if (stranded.length) {
    fail("preserved_by_open_goal", `${goalId} established behaviors preserved by ${[...new Set(stranded.map((item) => item.goal_id))].join(", ")}; retire those constraints first`, {
      goal_id: goalId, preserved_by: stranded,
    });
  }
  const restorationIds = new Set(established);
  if (!context.dryRun && established.length) {
    const records = readableBehaviors(context.workspace).records;
    for (const behaviorId of established) {
      for (const entry of openConflictCounterparts(records, behaviorId)) restorationIds.add(entry.with);
    }
  }
  const snapshots = context.dryRun ? [] : [...restorationIds].map((behaviorId) => {
    const path = paths.behavior(context.workspace, behaviorId);
    return { behavior_id: behaviorId, file: "behavior", path, bytes: readBytesIfPresent(path) };
  });
  // Projection snapshots belong to the retirement write, after source admission.
  // A failed fan-out has changed no catalog documents and must restore none.
  const documentSnapshots = new Map();
  /**
   * Refusing a completed goal undoes the code it produced, not only the claims
   * about it. Computed before the transaction commits and before anything is
   * written, so a plan that cannot act safely refuses with the goal untouched.
   */
  const reversal = refused ? reversalPlan(context, tx) : null;
  if (reversal?.refusal) {
    fail(reversal.refusal.code, reversal.refusal.message, reversal.refusal.details);
  }
  if (reversal?.declined) tx.changes.push(`!reversal declined: ${reversal.declined}`);
  const autonomy = readAutonomy(context.workspace);
  const expiry = computeScopedMergeExpiryUpdate(autonomy, {
    scopeKind: "goal",
    targetIds: [goalId],
    now: context.now,
    reason: "goal.cancelled",
  });
  const receivingSnapshots = context.dryRun ? new Map() : new Map([
    paths.goal(context.workspace, goalId), paths.graph(context.workspace, goalId),
    paths.goalDocument(context.workspace, goalId), paths.goalEvents(context.workspace, goalId),
    ...(expiry.changed ? [paths.autonomy(context.workspace)] : []),
  ].map(path => [path, readBytesIfPresent(path)]));
  if (expiry.changed) tx.changes.push(...expiry.changes);
  tx.setGoalStatus("cancelled");
  let written = null;
  let carriedWrite = null;
  let behaviorWrite = null;
  let committed = null;
  try {
    // A source can also carry to this goal. Give retirement its own intent
    // so the later return fan-out cannot replay this different mutation.
    const retirementContext = { ...context, intent: `${context.intent} behavior-retirement`,
      explicitOperationId: context.explicitOperationId ? `${context.explicitOperationId}:behavior-retirement` : null };
    behaviorWrite = writeCarriedSources(retirementContext,
      [...behaviorSources].map(([goal_id, finding_ids]) => ({ goal_id, finding_ids: finding_ids.sort() })).sort((a, b) => a.goal_id.localeCompare(b.goal_id)),
      "finding.carry_resolved", (sourceTx, findingId) => {
        const node = sourceTx.node(findingId);
        node.attributes = { ...node.attributes, resolution: `carried to ${node.attributes.carried_to}, behavior retired` };
        sourceTx.setStatus(findingId, "resolved");
      }, { targetIds: established });
    // Sources first, same as accepting: a failure here leaves this goal
    // exactly as it was, and re-running the command is the entire retry.
    carriedWrite = writeCarriedSources(context, carryingSources, "finding.carry_returned", (sourceTx, findingId) => {
      const node = sourceTx.node(findingId);
      const { carried_to: _carriedTo, carried_at: _carriedAt, carry_reason: _carryReason, resolution: _resolution, ...rest } = node.attributes || {};
      node.attributes = rest;
      sourceTx.setStatus(findingId, "pending");
    }, { targetIds: [goalId], includeResolved: true });
    // A dry run still reports what it would retire, so the preview does not
    // hide the largest thing the command does.
    if (context.dryRun) for (const behaviorId of established) tx.changes.push(`~behavior ${behaviorId} active -> retired`);
    for (const entry of reversal?.revert || []) tx.changes.push(`~file ${entry.path} ${entry.action}d to ${reversal.base_commit.slice(0, 12)}`);
    for (const entry of reversal?.shared || []) {
      // Both reasons a path is shared, because a path claimed only by another
      // goal's recorded change has no behaviour to name and rendered as "()".
      const why = [
        ...entry.governed_by.map((governing) => governing.behavior_id),
        ...(entry.also_recorded_by || []),
      ];
      tx.changes.push(`!file ${entry.path} left alone (${why.join(", ")})`);
    }
    const retired = context.dryRun ? established : retireEstablishedBehaviors(context, tx, established, { approver, reason, documentSnapshots });
    // Written only once the transaction is about to commit, and never on a dry
    // run: the files are the one part of this that git cannot take back.
    written = reversal?.apply && !context.dryRun ? reversal.apply() : null;
    const reverted = written ? written.applied : (reversal?.revert || []);
    committed = tx.commit("goal.cancelled", {
      status: "cancelled",
      previous_status: previousStatus,
      approved_by: approver,
      ...(reason && reason !== true ? { reason } : {}),
      ...(retired.length ? { retired_behaviors: retired } : {}),
      ...(reversal?.declined ? { reversal_declined: reversal.declined } : {}),
      ...(reversal && !reversal.declined ? { base_commit: reversal.base_commit, reverted } : {}),
      ...(reversal?.shared.length ? { left_alone: reversal.shared } : {}),
      ...(carriedWrite.affected.length ? { carried_returned: carriedWrite.affected } : {}),
      ...(behaviorWrite.affected.length ? { closed_carried: behaviorWrite.affected } : {}),
    }, [], { retainGoalLock: true });
    if (expiry.changed && !context.dryRun && committed.applied !== false) {
      writeJsonAtomic(paths.autonomy(context.workspace), expiry.nextState);
    }
  } catch (error) {
    // The working tree first, and independently of the behaviour records: it is
    // the only part git cannot give back, and a behaviour restore that throws
    // must not be what stops it from happening.
    // Guarded, and each part independent. An unguarded rollback that threw
    // took the behaviour restore below it with it and replaced the error that
    // brought us here — losing both the recovery and the reason for it.
    let undone = null;
    if (typeof written?.rollback === "function") {
      try { undone = written.rollback(); } catch (rollbackError) { undone = { threw: rollbackError.message }; }
    }
    const restored = new Set();
    const unrestored = [];
    // A fan-out may already have failed its own guarded rollback.
    if (error instanceof ControllerError && ["carried_rollback_incomplete", "rollback_incomplete"].includes(error.code)) {
      for (const item of error.details.unrestored) {
        // A refused restore of an unchanged file is not residual state.
        let unchanged = false;
        if (error.code === "rollback_incomplete" && receivingSnapshots.has(item.path)) {
          try {
            const before = receivingSnapshots.get(item.path);
            const after = readBytesIfPresent(item.path);
            unchanged = before === null ? after === null : after !== null && before.equals(after);
          } catch { /* unreadable is not verified restored */ }
        }
        if (!unchanged) unrestored.push({ goal_id: error.details.goal_id, ...item });
      }
    }
    // governs: B-df169aee, B-7a5f84b4
    const undoSources = (handle) => {
      if (!handle) return;
      try {
        const result = handle.rollback();
        if (!result || !Array.isArray(result.restored) || !Array.isArray(result.unrestored)
          || !result.restored.every(id => typeof id === "string")
          || !result.unrestored.every(item => item && ["goal", "graph", "document", "events"].includes(item.file)
            && [item.goal_id, item.path, item.error].every(value => typeof value === "string"))) {
          throw new Error("Unrecognized carried-source rollback report");
        }
        for (const id of result.restored) restored.add(id);
        unrestored.push(...result.unrestored);
      } catch (rollbackError) {
        // Unknown completion is never a clean rollback. Name all potentially
        // affected files while continuing the earlier fan-out's restoration.
        for (const goal_id of new Set(handle.affected.map(item => item.goal_id))) {
          for (const [file, path] of [["goal", paths.goal(context.workspace, goal_id)],
            ["graph", paths.graph(context.workspace, goal_id)], ["document", paths.goalDocument(context.workspace, goal_id)],
            ["events", paths.goalEvents(context.workspace, goal_id)]]) {
            unrestored.push({ goal_id, file, path, error: rollbackError.message });
          }
        }
      }
    };
    // Undo retirement's projections before source rollback: their snapshots
    // may include a fan-out that source rollback must then undo itself.
    // Source rollback owns its documents already; restore those only once.
    const sourceGoals = new Set([...(carriedWrite?.affected || []), ...(behaviorWrite?.affected || [])].map(item => item.goal_id));
    for (const item of [...documentSnapshots.values()].reverse()) {
      if (sourceGoals.has(item.goal_id)) continue;
      try { restoreBytes(item.path, item.bytes); }
      catch (restoreError) {
        const { bytes: _bytes, ...entry } = item;
        unrestored.push({ ...entry, error: restoreError.message });
      }
    }
    undoSources(carriedWrite);
    undoSources(behaviorWrite);
    // Catalog ownership remains held through all refusal recovery.
    for (const item of snapshots) {
      try { restoreBytes(item.path, item.bytes); }
      catch (restoreError) {
        const { bytes: _bytes, ...entry } = item;
        unrestored.push({ ...entry, error: restoreError.message });
      }
    }
    if (unrestored.length) {
      fail("carried_rollback_incomplete", `${tx.goalId} could not be cancelled: ${error.message}; cancellation rollback could not fully restore its records -- see details.unrestored`, {
        goal_id: tx.goalId, error: error.message,
        cause: error instanceof ControllerError ? error.code : "cancel_failed",
        ...(error instanceof ControllerError ? { cause_details: error.details } : {}),
        restored: [...restored].filter(id => !unrestored.some(item => item.goal_id === id)), unrestored,
        ...(undone ? { working_tree: undone } : {}),
      });
    }
    /**
     * Say what happened to the working tree. Guarding the rollback kept it from
     * swallowing the error and then dropped its answer: a transaction that
     * fails after `apply()` has already written left a raw stack on stderr and
     * an empty stdout, which is the one thing this command must never do —
     * a caller could not tell a clean rollback from a crash mid-write. That was
     * fixed inside `apply()` and survived one level up, on the single path
     * where the tree has definitely been written.
     *
     * Canonical residue was reported above. With none remaining, a refusal
     * that is already structured says it better than this can, so it
     * is passed through untouched -- except `rollback_incomplete`, which is
     * GoalTx.commit's own account of its own snapshot files and knows nothing
     * of the working tree this handler just rolled back; passing it through
     * would silently drop that rollback's outcome.
     */
    if (error instanceof ControllerError && error.code !== "rollback_incomplete") throw error;
    if (!undone) {
      fail("cancel_failed", `${tx.goalId} could not be cancelled: ${error.message}; the goal is unchanged and no working-tree reversal was applied`, {
        goal_id: tx.goalId, error: error.message,
      });
    }
    fail("cancel_failed", `${tx.goalId} could not be cancelled: ${error.message}. The working tree was put back${undone.threw ? `, except that the rollback itself failed: ${undone.threw}` : undone.failures.length || undone.untouched.length || undone.abandoned.length ? rolledBackSummary(undone) : " and nothing was left half-reverted"}, and the goal is unchanged`, {
      goal_id: tx.goalId,
      error: error.message,
      ...(undone.threw ? { rollback_error: undone.threw } : {
        rollback_failures: undone.failures,
        left_alone: undone.untouched,
        ...(undone.abandoned.length ? { left_at_base_commit: undone.abandoned } : {}),
      }),
    });
  }
  // Outside the rollback scope: the cancellation is committed, and nothing
  // past this line may undo or misreport it.
  return afterCommit(committed, "slice_annotation_failed", "the plan's slice line was not marked cancelled", () => annotateCancelledSlice(context, tx.goal, committed));
});

/** Retire each behavior, recording the refusal that withdrew it. */
// governs: B-78a4ecc5, B-8967e21d
// governs: B-97c805f9, B-19479a64
// governs: B-419d989c
function retireEstablishedBehaviors(context, tx, behaviorIds, { approver, reason, documentSnapshots }) {
  const retired = [];
  for (const behaviorId of behaviorIds) {
    const current = loadBehavior(context, behaviorId);
    if (current.status === "retired") continue;
    // Validated before writing, the same as `behavior remove`. Writing straight
    // through would land a schema-invalid catalog record that only the next CI
    // run notices, after the cancel has already committed.
    // `defect` is dropped rather than spread forward: retirement already ends
    // any claim the record makes about what the application currently does,
    // defect claims included, so a stale one never lingers for `gdd bugs` to
    // keep surfacing against a behaviour nothing can act on any more.
    // `conflicts` is dropped the same way (S9): the refused goal's behavior
    // is gone, so nothing is left for the other side to contradict or
    // duplicate. Each counterpart's entry naming this behavior is removed
    // too -- removed, not resolved, since no goal resolved anything -- so
    // the pair does not linger half-open on the record that stays.
    const { defect: _defect, conflicts: _conflicts, ...withoutDefect } = current;
    // Counterparts from either side of the pair, not only this record's own
    // entries: a half pair whose entry sits on the other record is dropped too.
    const openConflicts = openConflictCounterparts(readableBehaviors(context.workspace).records, behaviorId);
    writeBehavior(context, validBehavior(context, {
      ...withoutDefect,
      status: "retired",
      updated_at: context.now,
      retired: {
        reason: reason && reason !== true
          ? `the goal that established this behavior was refused: ${reason}`
          : "the goal that established this behavior was refused",
        approved_by: approver,
        at: context.now,
      },
    }, "retired"));
    for (const entry of openConflicts) {
      const counterpart = loadBehavior(context, entry.with);
      const dropped = withoutConflictWith(counterpart, behaviorId, context.now);
      if (dropped === counterpart) continue;
      writeBehavior(context, validBehavior(context, dropped, "counterpart"));
      rewriteAffectedGoalDocuments(context.workspace, entry.with, [], documentSnapshots);
      tx.changes.push(`~behavior ${entry.with} conflict with ${behaviorId} dropped`);
    }
    // The same fan-out `behavior remove` runs, for the same reason: retirement
    // changes a field `goal.md` renders, and a catalog write is not a goal
    // state change, so without this a live goal over the same code keeps a row
    // reading "undisposed" — a binding rule still to deal with — for a behavior
    // the catalog no longer has.
    rewriteAffectedGoalDocuments(context.workspace, behaviorId, [], documentSnapshots);
    tx.changes.push(`~behavior ${behaviorId} ${current.status} -> retired`);
    retired.push(behaviorId);
  }
  return retired;
}
/**
 * `goal resume` is the way back from both holds a person or agent can put on a
 * goal by hand: `goal pause` and `goal block`. A blocked goal is only resumed
 * when nothing but the hand-placed block holds it -- an open blocking finding
 * is lifted by resolving it (`releaseBlock` returns the goal on its own), never
 * by resume, so resume refuses `blocking_finding_open` and names the findings.
 * A blocked goal with a pending person's decision returns to `awaiting_human`,
 * the same place `releaseBlock` sends it.
 */
// governs: B-4ae4d9f3, B-e86f51c7
define("goal resume", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  if (!["paused", "blocked"].includes(tx.goal.status)) {
    fail("not_paused", `${goalId} is ${tx.goal.status}; only a paused or blocked goal can be resumed`, {
      goal_id: goalId, status: tx.goal.status,
    });
  }
  let to = "active";
  if (tx.goal.status === "blocked") {
    const findings = tx.nodesOfType("finding")
      .filter((node) => node.attributes?.blocking && !FINDING_CLOSED.includes(node.status)).map((node) => node.id);
    if (findings.length) {
      fail("blocking_finding_open", `${goalId} is blocked by open blocking finding${findings.length === 1 ? "" : "s"} ${findings.join(", ")}; resolve ${findings.length === 1 ? "it" : "them"} with finding resolve, which returns the goal to active, rather than goal resume`, {
        goal_id: goalId, status: tx.goal.status, findings,
      });
    }
    if (tx.hasPendingDecision()) to = "awaiting_human";
  }
  const reason = one(context.flags, "reason", null);
  tx.setGoalStatus(to);
  return tx.commit("goal.resumed", { status: to, ...(reason && reason !== true ? { reason } : {}) });
});
// governs: none
define("goal block", goalStatusCommand("blocked", "goal.blocked"));
// governs: B-9ad43a09, B-82e2795b, B-9af66546, B-67003c84, B-455236ae, B-c66eee6c, B-4421fd23, B-053e78d2
// governs: B-1d2d9ff1
// governs: B-f3c7556c
define("goal accept", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  if (!bool(context.flags, "json") && bool(context.flags, "text")) context.completionPresentation = { goal_id: goalId, subjects: new Map() };
  if (tx.goal.status !== "satisfied") fail("not_satisfied", `${goalId} must be satisfied before acceptance (it is ${tx.goal.status})`);
  /**
   * Always a named person, whatever the goal's authority says. `satisfied` is
   * computed from criterion and constraint evidence, so it is exactly as good as
   * the criteria were: they may have been mis-specified, or met while the
   * outcome nobody wanted arrived anyway. Neither is a failed claim, so no
   * predicate catches it — only someone who has seen the result working can.
   *
   * `completion-policy.md` and `human-control-policy.md` both said this before
   * the code did; acceptance was gated on `authority.final_acceptance` being
   * `human`, which was never the default, so goals reached `accepted` with an
   * empty payload and nobody's name on them.
   */
  if (goalNeedsLanding(context.workspace, tx.goal)) fail("goal_not_landed", `${goalId} must land before acceptance`);
  const approver = humanApproval(context, "final acceptance of this goal");
  enforceOutcomesReviewed(context, tx.goal);
  const { reviewed, list: reviewList } = reviewedBeforeYouAccept(context, tx);
  const marks = shouldHaveBlockedMarks(context, tx);
  return commitAcceptance(context, tx, { approver, reviewed, marks, reviewList });
});

/**
 * `goal accept --reviewed <digest>`: the digest of Before you accept as it now
 * reads, which is `sha256:` and 64 hexadecimal characters and equal to it.
 * Without it, acceptance proceeds, recording `reviewed: null`; a digest that no
 * longer matches refuses `review_stale`, carrying the list and its digest.
 * Returns the digest to record (null when none was given) and the list.
 */
// governs: B-67003c84
function reviewedBeforeYouAccept(context, tx) {
  const list = beforeYouAccept(context.workspace, tx.goal, tx.graph, tx.events);
  const given = one(context.flags, "reviewed");
  // No digest is not a refusal (Rodney Willis's decision): the list is
  // returned whole and goal.accepted records that no digest was given.
  if (given === undefined || given === null) return { reviewed: null, list };
  const digest = String(given);
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) fail("invalid_value", "--reviewed is sha256: followed by 64 hexadecimal characters", { flag: "--reviewed", value: digest });
  if (digest !== list.digest) {
    fail("review_stale", `Before you accept for ${tx.goalId} changed after that digest; show the person the list as it now reads:\n\n${list.text}`, { given: digest, before_you_accept: list });
  }
  return { reviewed: digest, list };
}

/**
 * `goal accept --should-have-blocked "<fragment>"`, repeatable: the notes in
 * Before you accept a person says should have failed the round, for the prose
 * trial `certify trial` reports. A fragment is matched character for
 * character, letter case kept, after NFC normalization, against the text of
 * each entry under Notes, and must occur in exactly one: none refuses
 * `no_such_note`, more than one `ambiguous_note`. An empty fragment, or two
 * fragments marking the same note, refuses `invalid_value`. Returns the marks
 * to store on the `goal.accepted` event, each as {evidence_id, note, fragment}.
 */
// governs: B-455236ae
function shouldHaveBlockedMarks(context, tx) {
  const fragments = many(context.flags, "should-have-blocked");
  if (!fragments.length) return [];
  const notes = beforeYouAccept(context.workspace, tx.goal, tx.graph, tx.events).entries.filter((entry) => entry.kind === "note");
  const marks = [];
  for (const given of fragments) {
    const fragment = String(given).normalize("NFC");
    if (!fragment.trim()) fail("invalid_value", "--should-have-blocked needs a fragment of one note's text", { flag: "--should-have-blocked" });
    const matching = notes.filter((entry) => entry.text.includes(fragment));
    if (!matching.length) fail("no_such_note", `no note in Before you accept for ${tx.goalId} holds "${fragment}"`, { fragment, notes: notes.map((entry) => ({ evidence_id: entry.source, text: entry.text })) });
    if (matching.length > 1) fail("ambiguous_note", `${matching.length} notes in Before you accept for ${tx.goalId} hold "${fragment}"; give a fragment only one holds`, { fragment, matching: matching.map((entry) => ({ evidence_id: entry.source, text: entry.text })) });
    const [note] = matching;
    if (marks.some((mark) => mark.evidence_id === note.source && mark.note === note.text)) {
      fail("invalid_value", `two --should-have-blocked fragments mark the same note: "${note.text}"`, { flag: "--should-have-blocked", fragment });
    }
    marks.push({ evidence_id: note.source, note: note.text, fragment });
  }
  return marks;
}

// governs: B-2839f798, B-fa94bf3e
function amendNarrowsAuthorityOnly(context, currentLevel) {
  const RISK_ORDER = ["lightweight", "medium", "high"];
  const touched = [...context.flags.keys()];
  if (!touched.every((flag) => TIGHTENING_FLAGS.has(flag))) return false;
  if (!many(context.flags, "trigger").length && !one(context.flags, "risk") && !many(context.flags, "outcome-id").length) return false;
  const level = one(context.flags, "risk");
  if (level && level !== true) {
    const proposed = oneOf(level, RISK_ORDER, "--risk");
    if (RISK_ORDER.indexOf(proposed) < RISK_ORDER.indexOf(currentLevel)) return false;
  }
  return true;
}

/**
 * `goal amend --correct <id> --statement <wording> --from-round <evidence>`:
 * the one amendment to an accepted criterion made without a person, on the
 * reviewer's round as its authority. It applies only a correction that round
 * listed for that id marked same meaning, read from the `wording_corrections`
 * the controller copied from the receipt onto certification evidence of this
 * goal, with the statement given equal to the proposal character for
 * character; anything else refuses `correction_not_listed`. A statement
 * changed since the round read it refuses `correction_stale`. A statement
 * that already reads as proposed changes nothing and succeeds. It takes no
 * other amendment flag and no approver, so it cannot carry another change on
 * the round's authority. The pair of fingerprints, before and after, is kept
 * on the item, so evidence recorded against the old wording counts for the
 * new across an unbroken chain of such corrections; the `goal.amended` event names the round.
 */
// governs: B-5ee48c5d
function applyWordingCorrection(context, tx) {
  const goalId = tx.goalId;
  const extra = [...context.flags.keys()].filter((flag) => !CORRECT_FLAGS.has(flag));
  if (extra.length) {
    fail("invalid_value", `goal amend --correct stands alone; ${extra.map((flag) => `--${flag}`).join(", ")} goes in a separate amend`, { flags: extra });
  }
  if (["accepted", "cancelled", "migrated"].includes(tx.goal.status)) {
    fail("goal_immutable", `${goalId} is ${tx.goal.status}; changing its wording is a person's decision`, { status: tx.goal.status });
  }
  const id = String(required(context.flags, "correct"));
  const statement = required(context.flags, "statement");
  const roundId = String(required(context.flags, "from-round"));
  if (statement === true) fail("missing_argument", "--statement is required with --correct");
  const notListed = (why) => fail("correction_not_listed", `${roundId} lists no same-meaning correction of ${id} to that wording: ${why}`, {
    success_id: id, from_round: roundId,
  });
  const round = tx.node(roundId, { required: false });
  if (!round || round.type !== "evidence" || round.attributes?.kind !== "certification" || round.attributes?.admissible === false
    || typeof round.attributes?.transcript_fingerprint !== "string") {
    notListed(`${roundId} is not admissible certification evidence of a reviewer's round on ${goalId}`);
  }
  const listed = Array.isArray(round.attributes.wording_corrections) ? round.attributes.wording_corrections : [];
  const correction = listed.find((item) => item?.readable === true && item.subject_id === id && item.mark === "same meaning" && item.proposed === statement);
  if (!correction) notListed("the round listed no correction for that id marked same meaning with exactly that wording");
  if (!correctionAppliable(tx.goal, correction)) notListed(`${id} is not a criterion or constraint of ${goalId} whose wording is its own`);
  const entry = correctableItem(tx.goal, id);
  const node = tx.node(id);
  if (entry.statement === statement) {
    return { ok: true, command: "goal amend", goal_id: goalId, applied: false, already_applied: true, corrected: id };
  }
  if (statementFingerprint(entry.statement) !== correction.as_it_stands) {
    fail("correction_stale", `${id} has changed since ${roundId} read it; the correction was to wording that no longer stands`, {
      success_id: id, from_round: roundId,
    });
  }
  const old = entry.statement;
  const before = node.attributes || {};
  const from = fingerprint(before);
  const { wording_corrections_applied: pairs = [], ...rest } = before;
  const after = { ...rest, statement };
  const pair = { from, from_bare: fingerprint(rest), to: fingerprint(after), from_round: roundId, round: correction.round ?? null };
  entry.statement = statement;
  node.title = statement;
  node.attributes = { ...after, wording_corrections_applied: [...pairs, pair] };
  node.updated_at = context.now;
  tx.changes.push(`~${id} statement corrected (${roundId})`);
  if (["satisfied", "accepted"].includes(tx.startedStatus)) tx.setGoalStatus("active");
  return tx.commit("goal.amended", {
    added: [], amended: [id], retired: [],
    correction: {
      id, from_round: roundId, round: correction.round ?? null, transcript_fingerprint: round.attributes.transcript_fingerprint,
      old, new: statement,
    },
  });
}

// governs: B-392ee308, B-743e7ac6, B-7c613880, B-888543cc, B-d5e97540, B-9af66546, B-3968c610, B-cb38097d, B-5ee48c5d, B-2839f798
// governs: B-cc05b553, B-beadb5aa, B-d31cc2c2, B-2fd33dd3, B-fa94bf3e, B-1462566c, B-27abf4e6
// governs: B-b3fdbbf3
define("goal amend", (context) => {
  const goalId = resolveGoalId(context);
  const tx = context.amendmentTx || new GoalTx(context, goalId);
  if (context.flags.has("proposal")) return applyProposalAmendment(context, tx);
  if (context.flags.has("correct")) return applyWordingCorrection(context, tx);
  // An envelope change needs a person whatever else the amendment does, and
  // before an autonomous decision could be taken to cover it (decision 5).
  const envelopeAmend = amendedGoalEnvelope(context, tx.goal);
  // Declaring a late trigger on live work is the case the carve-out exists for.
  // Re-opening the audit of a goal already satisfied or accepted is not: it
  // withdraws a completion a person may have signed off, so it stays gated.
  const tightening = !GOAL_TERMINAL.includes(tx.goal.status) && amendNarrowsAuthorityOnly(context, tx.goal.risk.level);
  // Legacy grant claims supply no promise authority; reserved metadata still
  // names the human route before the assessed promise route is offered.
  const byAgent = !context.proposalApplication && !tightening && one(context.flags, "approved-by", null) === null
    && ["chose", "rejected", "autonomous-reason"].some(flag => context.flags.has(flag));
  if (byAgent) {
    if (["accepted", "cancelled", "migrated"].includes(tx.goal.status)) {
      fail("not_autonomous", `${goalId} is ${tx.goal.status}; amending it is a person's decision, not the agent's`, { status: tx.goal.status });
    }
    const reserved = [...context.flags.keys()].filter((flag) => PERSON_AMEND_FLAGS.has(flag));
    if (reserved.length) {
      fail("outcome_change_not_autonomous", `${reserved.map((flag) => `--${flag}`).join(", ")} requires actual human authorization; a legacy autonomous grant cannot authorize it`, { flags: reserved });
    }
    fail("assessment_required", "Agent promise changes require an exact independently supported proposal; use decide propose, proposal assess, decide resolve and goal amend --decision --proposal");
  }
  const authority = context.proposalApplication ? { decision: context.proposalApplication.resolution } : tightening ? null : { approved_by: humanApproval(context, "changing goal scope, criteria, or constraints") };
  const payload = { ...(authority ? authority : { tightened_without_approval: true }), added: [], amended: [], retired: [] };
  const now = context.now;
  for (const statement of many(context.flags, "success")) {
    const id = allocateId(tx.graph.next_sequences, "SC", tx.goal.success.map((item) => item.id));
    tx.goal.success.push({ id, statement });
    tx.addNode("success_criterion", statement, { id, status: "pending", attributes: { statement } });
    tx.addEdge(id, goalId, "derived_from");
    payload.added.push(id);
  }
  for (const statement of many(context.flags, "constraint")) {
    const id = allocateId(tx.graph.next_sequences, "CON", tx.goal.constraints.map((item) => item.id));
    tx.goal.constraints.push({ id, statement });
    tx.addNode("constraint", statement, { id, status: "pending", attributes: { statement } });
    tx.addEdge(id, goalId, "derived_from");
    payload.added.push(id);
  }
  /**
   * Binding a preservation promise was possible only at `goal start`: a
   * `--constraint` added here carries no `behavior_id`, and
   * `enforceBehaviorOverlap` only ever treats a constraint as preserving a
   * behavior when one is present, so a goal that discovered mid-flight that
   * it touches a behavior had no way to bind it (B-743e7ac6). This adds a
   * constraint shaped exactly like the ones `goal start --preserves` already
   * creates, so `enforceBehaviorOverlap` and evidence recorded against the
   * resulting CON- id treat it identically regardless of when it was bound.
   *
   * `retiresNamedThisCall` catches the same behavior named on both flags in
   * one call before either loop mutates anything: without it, this loop would
   * happily create a constraint for a behavior the retires loop below is
   * about to refuse over, and the refusal would then name that constraint's
   * freshly allocated id in its remediation even though `fail()` aborts the
   * whole transaction and the id is never actually written (FIND-0004) — the
   * retires loop's own `preservingConstraint` check only ever sees a
   * constraint bound by an earlier, separate amend once this check exists.
   */
  const retiresNamedThisCall = new Set(many(context.flags, "retires").map((given) => resolveBehavior(context, given)));
  for (const given of many(context.flags, "preserves")) {
    const behaviorId = resolveBehavior(context, given);
    const behavior = requireActiveBehavior(context.workspace, behaviorId, PRESERVE_REFUSAL);
    if (retiresNamedThisCall.has(behaviorId)) {
      fail("preserve_and_retire", `${behaviorId} cannot be both preserved and retired by the same goal; pass only one of --preserves ${behaviorId} or --retires ${behaviorId} in this amend`, { behavior_id: behaviorId });
    }
    if ((tx.goal.retires || []).includes(behaviorId)) {
      fail("preserve_and_retire", `${behaviorId} cannot be both preserved and retired by the same goal; withdraw the retirement promise first with \`goal amend --withdraw-retires ${behaviorId} --approved-by WHO\`, then bind --preserves in a separate amend`, { behavior_id: behaviorId });
    }
    if (tx.goal.constraints.some((item) => item.behavior_id === behaviorId)) {
      fail("already_preserved", `${goalId} already preserves ${behaviorId}`, { goal_id: goalId, behavior_id: behaviorId });
    }
    const id = allocateId(tx.graph.next_sequences, "CON", tx.goal.constraints.map((item) => item.id));
    tx.goal.constraints.push({ id, statement: behavior.statement, behavior_id: behaviorId });
    tx.addNode("constraint", behavior.statement, { id, status: "pending", attributes: { statement: behavior.statement, behavior_id: behaviorId } });
    tx.addEdge(id, goalId, "derived_from");
    payload.added.push(id);
    payload.preserved = [...(payload.preserved || []), behaviorId];
  }
  /**
   * The mirror image of `--preserves` above, on the sibling flag (B-392ee308).
   * `goal.retires` was writable only at `goal start`: a goal that discovers
   * mid-flight it must *replace* a behavior, not merely preserve it, had no
   * door onto that promise once the goal already existed. This appends to the
   * same flat array `goal start --retires` writes rather than adding a
   * constraint node — `enforceRetires` (`gdd.mjs:2008`) reads `goal.retires`
   * directly and demands no evidence, exactly as it does for a promise made
   * at creation.
   */
  for (const given of many(context.flags, "retires")) {
    const behaviorId = resolveBehavior(context, given);
    requireActiveBehavior(context.workspace, behaviorId, RETIRE_REFUSAL);
    const preservingConstraint = tx.goal.constraints.find((item) => item.behavior_id === behaviorId);
    if (preservingConstraint) {
      fail("preserve_and_retire", `${behaviorId} cannot be both preserved and retired by the same goal; retire ${preservingConstraint.id} first with \`goal amend --retire-constraint ${preservingConstraint.id} --approved-by WHO\`, then bind --retires ${behaviorId} in a separate amend`, { behavior_id: behaviorId, constraint_id: preservingConstraint.id });
    }
    if ((tx.goal.retires || []).includes(behaviorId)) {
      fail("already_retired", `${goalId} already retires ${behaviorId}`, { goal_id: goalId, behavior_id: behaviorId });
    }
    tx.goal.retires = [...(tx.goal.retires || []), behaviorId];
    tx.changes.push(`+retires ${behaviorId}`);
    payload.retires = [...(payload.retires || []), behaviorId];
  }
  // Amending rewrites the entry's statement in place, on the node too. The
  // node's attributes changed, so any evidence fingerprinted against the old
  // statement stops counting toward completion; that is intended, not a bug
  // to route around, because the amended claim is a different claim.
  payload.amended.push(...amendSuccessStatements(tx, many(context.flags, "amend-success")));
  for (const pair of many(context.flags, "amend-constraint")) {
    const [id, statement] = idAndText(pair, "amend-constraint");
    const entry = tx.goal.constraints.find((item) => item.id === id);
    if (!entry) fail("unknown_constraint", `no such constraint: ${id}`, { constraint_id: id });
    const node = tx.node(id);
    entry.statement = statement;
    node.title = statement;
    node.attributes = { ...node.attributes, statement };
    node.updated_at = now;
    tx.changes.push(`~constraint ${id} statement amended`);
    payload.amended.push(id);
  }
  // The goal's input forms: new rows append unless --clear-input-forms resets first.
  amendGoalInputForms(context, tx, payload);
  // Retiring withdraws a criterion or constraint that was simply wrong, so it
  // stops demanding evidence forever; the node moves to `superseded` and its
  // history stays in the graph, it just no longer gates completion.
  for (const id of many(context.flags, "retire-success")) {
    const index = tx.goal.success.findIndex((item) => item.id === id);
    if (index < 0) fail("unknown_success_criterion", `no such success criterion: ${id}`, { success_id: id });
    tx.goal.success.splice(index, 1);
    tx.setStatus(id, "superseded");
    tx.changes.push(`-success ${id} (retired)`);
    payload.retired.push(id);
  }
  for (const id of many(context.flags, "retire-constraint")) {
    const index = tx.goal.constraints.findIndex((item) => item.id === id);
    if (index < 0) fail("unknown_constraint", `no such constraint: ${id}`, { constraint_id: id });
    tx.goal.constraints.splice(index, 1);
    tx.setStatus(id, "superseded");
    tx.changes.push(`-constraint ${id} (retired)`);
    payload.retired.push(id);
  }
  /**
   * A `--retires` promise could be made at `goal start` and never withdrawn:
   * `goal.retires` was written once and never mutated, so a binding that turned
   * out to be wrong wedged the goal permanently. `enforceRetires` refuses close
   * while a named behaviour is still active, and the prescribed fix for a
   * behaviour carrying a defect — `behavior amend --resolves-defect` — leaves it
   * active by design, because the rule still exists and was only described
   * wrongly. A goal that bound such a behaviour could satisfy the promise or the
   * policy, never both.
   *
   * Withdrawing loosens what the goal must do, so it names an approver, exactly
   * like `--retire-constraint` next to it. Withdrawing does not retire anything:
   * it says this goal no longer promises to.
   */
  for (const given of many(context.flags, "withdraw-retires")) {
    // Match the promise list before the catalog. A promised behaviour's record
    // can be gone -- behaviours are working-tree files, so an unmerged branch
    // takes one with it -- and `enforceRetires` refuses close for a `missing`
    // entry exactly as it does for an active one. Resolving through the catalog
    // first would refuse `no_such_behavior` on the one wedge this flag exists
    // to undo.
    const promised = tx.goal.retires || [];
    const behaviorId = promised.includes(String(given)) ? String(given) : resolveBehavior(context, given);
    const index = promised.indexOf(behaviorId);
    if (index < 0) {
      fail("unknown_retires_promise", `${goalId} does not promise to retire ${behaviorId}`, {
        goal_id: goalId, behavior_id: behaviorId, retires: tx.goal.retires || [],
      });
    }
    tx.goal.retires.splice(index, 1);
    if (!tx.goal.retires.length) delete tx.goal.retires;
    tx.changes.push(`-retires ${behaviorId} (withdrawn)`);
    payload.withdrawn_retires = [...(payload.withdrawn_retires || []), behaviorId];
  }
  /**
   * `goal.resolves` reproduces the same trap `goal.retires` already had and
   * already fixed above: written once, at `goal start` or by inheritance from
   * a plan callout, and never mutated, a wrong binding would wedge the goal
   * permanently — `from_defect_resolution` refuses close while a named
   * behaviour is still active and defective, and correcting the behaviour's
   * statement leaves it active by design. A wrong `resolves` binding is, if
   * anything, more likely than a wrong `retires` one, because it can arrive by
   * inheritance rather than by being typed.
   *
   * Withdrawing loosens what the goal must do, so it names an approver,
   * exactly like `--withdraw-retires` above. Withdrawing does not resolve
   * anything: it only ever removes one entry from `goal.resolves` — it cannot
   * silence a --from-defect root that way. `from_defect_resolution` unions
   * `origin.defect_behavior_id` into the closing list unconditionally, not
   * only when `goal.resolves` happens to end up empty: a first cut fell back
   * to origin only on an empty list, and `--from-defect B-x --resolves B-y`
   * followed by withdrawing B-x alone left `[B-y]` non-empty, so the fallback
   * never ran and B-x's obligation silently dropped — exactly what B-d4cdeb49
   * forbids. The union closes that regardless of how many other entries
   * survive. So a withdrawn id that is also this goal's own root is still
   * owed after this loop, and the payload says so explicitly rather than
   * letting `ok: true` read as "this obligation is gone" when it is not.
   */
  for (const given of many(context.flags, "withdraw-resolves")) {
    // Match the promise list before the catalog, for the same reason
    // `--withdraw-retires` does: behaviours are working-tree files, and an
    // unmerged branch takes one with it, so a promised id's record can be gone.
    const promised = tx.goal.resolves || [];
    const behaviorId = promised.includes(String(given)) ? String(given) : resolveBehavior(context, given);
    const index = promised.indexOf(behaviorId);
    if (index < 0) {
      fail("unknown_resolves_promise", `${goalId} does not promise to resolve ${behaviorId}`, {
        goal_id: goalId, behavior_id: behaviorId, resolves: tx.goal.resolves || [],
      });
    }
    tx.goal.resolves.splice(index, 1);
    if (!tx.goal.resolves.length) delete tx.goal.resolves;
    tx.changes.push(`-resolves ${behaviorId} (withdrawn)`);
    payload.withdrawn_resolves = [...(payload.withdrawn_resolves || []), behaviorId];
    if (tx.goal.origin?.defect_behavior_id === behaviorId) {
      tx.changes.push(`~resolves ${behaviorId} still owed via origin.defect_behavior_id`);
      payload.still_owed_via_origin = [...(payload.still_owed_via_origin || []), behaviorId];
    }
  }
  const outcomeAmend = amendGoalOutcomes(context, tx);
  if (outcomeAmend.payload) payload.outcomes_set = outcomeAmend.payload;
  for (const item of many(context.flags, "in")) { tx.goal.scope.in.push(item); tx.changes.push(`+scope.in ${item}`); }
  for (const item of many(context.flags, "out")) { tx.goal.scope.out.push(item); tx.changes.push(`+scope.out ${item}`); }
  const outcome = one(context.flags, "outcome");
  if (outcome && outcome !== true) { tx.goal.outcome = outcome; tx.changes.push("~goal outcome"); payload.outcome = outcome; }
  const level = one(context.flags, "risk");
  if (level && level !== true) {
    const proposed = oneOf(level, ["lightweight", "medium", "high"], "--risk");
    if (proposed !== tx.goal.risk.level) {
      tx.goal.risk.level = proposed;
      tx.changes.push(`~goal risk.level -> ${proposed}`);
      // The log keeps every risk the goal held, so the round budget can be
      // drawn from the lowest of them (B-27abf4e6).
      payload.risk_level = proposed;
    }
  }
  for (const trigger of many(context.flags, "trigger")) {
    oneOf(trigger, RISK_TRIGGERS, "--trigger");
    if (!tx.goal.risk.triggers.includes(trigger)) { tx.goal.risk.triggers.push(trigger); tx.changes.push(`+risk trigger ${trigger}`); }
  }
  const title = one(context.flags, "title");
  if (title && title !== true) {
    tx.goal.title = String(title);
    tx.node(goalId).title = tx.goal.title;
    tx.changes.push("~goal title");
    payload.title = tx.goal.title;
  }
  if (envelopeAmend) {
    if (envelopeAmend.envelope) tx.goal.envelope = envelopeAmend.envelope;
    else delete tx.goal.envelope;
    tx.changes.push(envelopeAmend.envelope ? "~goal envelope" : "-goal envelope");
    payload.envelope = { approved_by: envelopeAmend.approved_by, delta: envelopeAmend.envelope || null };
  }
  if (!tx.changes.length) fail("no_change", "goal amend requires at least one change");
  // An amended premise invalidates evidence that was fingerprinted against it.
  // The goal envelope is part of that premise: certification judged inside
  // the old effective envelope stops counting once it changes.
  const goalNode = tx.node(goalId);
  const { envelope: _previousEnvelope, ...goalAttributes } = goalNode.attributes || {};
  goalNode.attributes = { ...goalAttributes, outcome: tx.goal.outcome, ...(tx.goal.envelope ? { envelope: envelopeFingerprintOf(tx.goal.envelope) } : {}) };
  goalNode.updated_at = now;
  if (["satisfied", "accepted"].includes(tx.startedStatus)) tx.setGoalStatus("active");
  // Outcomes newly named record the goal as a source; written first and put
  // back if the goal's own write fails, so neither side names the other alone.
  if (context.proposalApplication) {
    const application = { ...context.proposalApplication, operation_id: replayCheck(context, tx.events).operationId, at: context.now };
    tx.node(application.decision_id).attributes.proposal_application = application;
    payload.proposal_application = application;
  }
  if (context.dryRun || !outcomeAmend.entries.length) return tx.commit("goal.amended", payload);
  const previousOutcomes = outcomeAmend.entries.map(({ path }) => ({ path, bytes: readBytesIfPresent(path) }));
  writeCatalogFiles(context.workspace, outcomeAmend.entries);
  try {
    return tx.commit("goal.amended", payload);
  } catch (error) {
    for (const { path, bytes } of previousOutcomes) restoreBytes(path, bytes);
    throw error;
  }
});

/**
 * `goal amend`'s outcome flags (plan §3.4). `--outcome-id O…` adds outcomes the
 * goal delivers or changes -- additive, so it needs only an actor, like adding
 * a trigger -- and replaces a technical declaration. `--withdraw-outcome-id
 * O…` and `--technical R` loosen or change what the goal says it is for, so
 * they ride the amendment's approval (a person, or the live autonomous grant's
 * recorded decision). A goal left naming neither in an outcome-enabled
 * repository, having named outcomes before, refuses
 * `outcome_or_technical_required`. Mutates `tx` and returns the event payload
 * and the catalog writes that record the goal as each new outcome's source.
 */
// governs: B-2839f798
function amendGoalOutcomes(context, tx) {
  const added = many(context.flags, "outcome-id");
  const withdrawnGiven = many(context.flags, "withdraw-outcome-id");
  const technicalGiven = optionalValue(context.flags, "technical");
  if (!added.length && !withdrawnGiven.length && technicalGiven === null) return { payload: null, entries: [] };
  if (added.length && technicalGiven !== null) {
    fail("outcome_and_technical", "a goal names the outcomes it delivers or changes, or declares itself technical -- never both", {
      flags: ["--outcome-id", "--technical"],
    });
  }
  const goal = tx.goal;
  const hadOutcomes = Boolean(goal.outcomes && goal.outcomes.length);
  const payload = {};
  let outcomes = [...(goal.outcomes || [])];
  for (const given of withdrawnGiven) {
    // Matched against the goal's own list before the catalog, as
    // --withdraw-retires is: the record may be unreadable or gone.
    const outcomeId = outcomes.includes(String(given)) ? String(given) : resolveOutcomeId(context, String(given));
    if (!outcomes.includes(outcomeId)) {
      fail("outcome_not_named", `${goal.id} does not name ${outcomeId}`, { goal_id: goal.id, outcome_id: outcomeId, outcomes });
    }
    outcomes = outcomes.filter((id) => id !== outcomeId);
    tx.changes.push(`-outcome ${outcomeId} (withdrawn)`);
    (payload.withdrawn ||= []).push(outcomeId);
  }
  for (const outcomeId of linkableOutcomeIds(context, added)) {
    if (outcomes.includes(outcomeId)) continue;
    outcomes.push(outcomeId);
    tx.changes.push(`+outcome ${outcomeId}`);
    (payload.added ||= []).push(outcomeId);
  }
  if (technicalGiven !== null) {
    const reason = technicalReason(technicalGiven);
    for (const outcomeId of outcomes) {
      tx.changes.push(`-outcome ${outcomeId} (replaced by a technical declaration)`);
      (payload.withdrawn ||= []).push(outcomeId);
    }
    outcomes = [];
    goal.technical = { reason };
    tx.changes.push("~goal technical");
    payload.technical = reason;
  } else if (outcomes.length && goal.technical) {
    delete goal.technical;
    tx.changes.push("-goal technical (the goal now names outcomes)");
  }
  if (outcomes.length) goal.outcomes = outcomes;
  else delete goal.outcomes;
  if (hadOutcomes && !goal.outcomes && !goal.technical && outcomeEnabled(context.workspace, { strict: true })) {
    fail("outcome_or_technical_required", `withdrawing leaves ${goal.id} naming no outcome; name another with --outcome-id or declare it --technical with a reason`, {
      goal_id: goal.id, flags: ["--outcome-id", "--technical"],
    });
  }
  const writes = outcomeSourceWrites(context, goal.id, payload.added || []);
  tx.changes.push(...writes.changes);
  return { payload, entries: writes.entries };
}

// governs: none
define("goal switch", (context) => {
  const goalId = requiredGoalId(context);
  if (!existsSync(paths.goal(context.workspace, goalId))) fail("unknown_goal", `no such goal: ${goalId}`, { goal_id: goalId });
  writeContext(context, goalId);
  return { ok: true, command: "goal switch", goal_id: goalId, applied: !context.dryRun, changes: [`~context active_goal -> ${goalId}`] };
});

// governs: B-f3c7556c, B-e5cfcea3, B-2f5b07fa, B-6ea99994
define("goal land", (context) => {
  const tx = new GoalTx(context, resolveGoalId(context));
  if (!["satisfied", "accepted"].includes(tx.goal.status)) fail("not_satisfied", `${tx.goal.id} must be satisfied or accepted before landing`);
  const closed = tx.events.findLast(event => event.type === "goal.satisfied");
  verifyLanding(context, { branch: tx.goal.branch, integration: tx.goal.integration_branch || "main",
    witnessPath: posixRelative(context.workspace, paths.goalEvents(context.workspace, tx.goal.id)), witness: closed ? JSON.stringify(closed) : null, codeCommit: closed?.payload.head_commit });
  const missingRunIds = citedGoalRunIds(context, tx).filter((runId) => readTestRun(context.workspace, context.processRoot, runId).status === "missing");
  const missingInfo = missingRunIds.length ? {
    missing_run_ids: missingRunIds,
    warnings: [{ code: "missing_from_checkout", run_ids: missingRunIds, message: `${tx.goal.id} cites test runs missing from this checkout: ${missingRunIds.join(", ")}` }],
  } : {};
  if (tx.goal.landed_at) return { ok: true, command: "goal.landed", goal_id: tx.goal.id, applied: false, replayed: true, ...missingInfo };
  const autonomy = readAutonomy(context.workspace);
  const landCommit = integrationBranchCommit(context.workspace, tx.goal.integration_branch || "main");
  const landingUpdate = computeScopedMergeLandingUpdate(autonomy, {
    scopeKind: "goal",
    targetId: tx.goal.id,
    headCommit: landCommit,
    now: context.now,
    reason: "goal.landed",
  });
  tx.goal.landed_at = context.now;
  tx.changes.push("+landing verified", ...landingUpdate.changes);
  const landed = tx.commit("goal.landed", { branch: tx.goal.branch, integration_branch: tx.goal.integration_branch || "main" });
  if (landingUpdate.changed && !context.dryRun && landed.applied !== false) {
    writeJsonAtomic(paths.autonomy(context.workspace), landingUpdate.nextState);
  }
  return { ...landed, ...missingInfo };
});


/** One goal, one checkout: created on the goal's branch from its integration branch, its session journal fetched. */
// governs: B-4358f541
define("goal checkout", (context) => {
  const tx = new GoalTx(context, resolveGoalId(context));
  const goal = tx.goal;
  if (["satisfied", "accepted", "cancelled", "migrated"].includes(goal.status)) {
    fail("goal_immutable", `${goal.id} is ${goal.status}; it takes no new checkout`, { goal_id: goal.id, status: goal.status });
  }
  const integration = goal.integration_branch || "main";
  validateLandingBranches(goal.branch, integration);
  const trees = landingWorktrees(context.workspace);
  const rootFlag = one(context.flags, "root");
  if (rootFlag === true) fail("missing_argument", "--root needs a directory");
  const primary = trees[0].path;
  const root = resolve(context.workspace, rootFlag ?? join(dirname(primary), `${basename(primary)}-worktrees`));
  const target = join(root, goal.branch.slice(goal.branch.indexOf("/") + 1));
  const owned = trees.find(tree => tree.branch === `refs/heads/${goal.branch}`);
  if (!owned) {
    const occupant = trees.find(tree => samePath(tree.path, target));
    if (occupant || existsSync(target) && readdirSync(target).length) {
      fail("worktree_conflict", `${target} already holds ${occupant ? occupant.branch || "a detached checkout" : "files that are not this goal's checkout"}`,
        { path: target, branch: occupant?.branch ?? null, goal_branch: goal.branch });
    }
  }
  const rawPath = owned?.path || target;
  const recorded = Boolean(goal.checkout) && samePath(goal.checkout, rawPath);
  const path = recorded ? goal.checkout : rawPath;
  const journal = join(path, SESSION_JOURNAL);
  const pull = `git -C ${shellQuote(path)} lfs pull --include=${SESSION_JOURNAL}`;
  const tracked = journalTrackedByLfs(context.workspace);
  if (tracked && (!owned || journalIsLfsPointer(journal)) && checkoutGit(context.workspace, "lfs", "version").status !== 0) {
    fail("lfs_unavailable", "install Git LFS, then fetch the session journal", { path, command: pull });
  }
  const branchExists = checkoutGit(context.workspace, "rev-parse", "--verify", "--quiet", `refs/heads/${goal.branch}`);
  if (![0, 1].includes(branchExists.status)) fail("git_state_unreadable", `cannot inspect branch ${goal.branch}`);
  if (!owned && branchExists.status === 1 && checkoutGit(context.workspace, "rev-parse", "--verify", "--quiet", `refs/heads/${integration}`).status !== 0) {
    fail("integration_branch_missing", `${goal.id}'s integration branch ${integration} does not exist`, { integration_branch: integration });
  }
  if (!recorded) {
    goal.checkout = path;
    tx.changes.push(`~checkout -> ${path}`);
  }
  if (context.dryRun) {
    return { ...(recorded ? { ok: true, command: "goal.checked-out", goal_id: goal.id, applied: false, dry_run: true, changes: [] }
      : tx.commit("goal.checked-out", { path, branch: goal.branch, integration_branch: integration })), path };
  }
  if (!owned) {
    const added = branchExists.status === 0
      ? checkoutGit(context.workspace, "worktree", "add", path, goal.branch)
      : checkoutGit(context.workspace, "worktree", "add", "-b", goal.branch, path, `refs/heads/${integration}`);
    if (added.status !== 0) fail("git_command_failed", `cannot create the checkout at ${path}`, { path, stderr: added.stderr.trim() });
  }
  if (tracked && journalIsLfsPointer(journal)) {
    const pulled = checkoutGit(path, "lfs", "pull", `--include=${SESSION_JOURNAL}`);
    if (pulled.status !== 0 || journalIsLfsPointer(journal)) fail("lfs_pull_failed", "the session journal is still a Git LFS placeholder", { path, command: pull, stderr: pulled.stderr.trim() });
  }
  if (recorded) return { ok: true, command: "goal.checked-out", goal_id: goal.id, path, applied: false, replayed: true };
  return { ...tx.commit("goal.checked-out", { path, branch: goal.branch, integration_branch: integration }), path };
});

/* goal claims and the fan-in view --------------------------------------- */

/** The machine name a claim records: GDD_CLAIM_HOST, or the hostname when it is unset. */
// governs: B-3a31cffb
function claimHost() {
  const value = process.env.GDD_CLAIM_HOST;
  if (value === undefined) return hostname();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    fail("invalid_value", "GDD_CLAIM_HOST must name a machine with letters, digits, dots, dashes and underscores", { variable: "GDD_CLAIM_HOST", value });
  }
  return value;
}

// governs: B-3a31cffb
function claimTaken(goalId, holder, details = {}) {
  fail("claim_taken", `${goalId} is claimed by ${holder.host} since ${holder.at}`, { goal_id: goalId, holder, ...details });
}

/**
 * One machine works a goal: its claim is `refs/gdd/claims/<goal>` on the remote,
 * pushed leased on the value just read, so of two machines claiming at once one
 * lands and the other refuses claim_taken naming it. The holder re-claiming
 * renews `at`. Another holder's claim is replaced only with --take-over once it
 * is older than --stale-after seconds, and the new claim names the one it replaced.
 */
// governs: B-3a31cffb
define("goal claim", (context) => {
  const goalId = resolveGoalId(context);
  const goal = readJson(paths.goal(context.workspace, goalId));
  if (["satisfied", "accepted", "cancelled", "migrated"].includes(goal.status)) {
    fail("goal_immutable", `${goalId} is ${goal.status}; nobody works it`, { goal_id: goalId, status: goal.status });
  }
  const remoteFlag = one(context.flags, "remote");
  if (remoteFlag === true) fail("missing_argument", "--remote needs a remote name");
  const remote = assertSafeRemote(remoteFlag ?? "origin");
  const takeOver = context.flags.has("take-over");
  const staleFlag = one(context.flags, "stale-after");
  if (staleFlag === true || (takeOver && staleFlag === null)) fail("missing_argument", "--take-over needs --stale-after SECONDS");
  if (!takeOver && staleFlag !== null) fail("invalid_value", "--stale-after applies only with --take-over", { flag: "stale-after" });
  if (staleFlag !== null && !/^[1-9][0-9]*$/.test(String(staleFlag))) fail("invalid_value", "--stale-after must be a positive whole number of seconds", { flag: "stale-after", value: staleFlag });
  const claim = { host: claimHost(), at: context.now };
  const current = readGoalClaim(context.workspace, remote, goalId, { fetch: true });
  let takenOver = null;
  if (current.state === "held" && current.claim.host !== claim.host) {
    const holder = { host: current.claim.host, at: current.claim.at };
    if (!takeOver) claimTaken(goalId, holder);
    const ageMs = readTimestamp(context.now) - readTimestamp(holder.at);
    if (ageMs < Number(staleFlag) * 1000) claimTaken(goalId, holder, { age_ms: ageMs, stale_after_seconds: Number(staleFlag) });
    takenOver = holder;
  } else if (current.state === "unreadable") {
    if (!takeOver) fail("claim_unreadable", `refs/gdd/claims/${goalId} on ${remote} is not a claim this controller writes; only --take-over replaces it`, { goal_id: goalId, remote, commit: current.commit });
    takenOver = { commit: current.commit };
  }
  const written = takenOver ? { ...claim, taken_over: takenOver } : claim;
  const result = { ok: true, command: "goal.claimed", goal_id: goalId, remote, claim: written, renewed: current.state === "held" && !takenOver,
    ...(takenOver ? { taken_over: takenOver } : {}) };
  if (context.dryRun) return { ...result, applied: false, dry_run: true };
  try { writeGoalClaim(context.workspace, remote, goalId, written, { base: current.commit, actor: context.actor, now: context.now }); }
  catch (error) {
    // A push racing another onto the remote's ref lock is refused as a push failure, not a stale lease.
    if (!["ref_conflict", "ref_push_failed"].includes(error.code)) throw error;
    const winner = readGoalClaim(context.workspace, remote, goalId, { fetch: true });
    if (winner.state === "held" && winner.claim.host !== claim.host) claimTaken(goalId, { host: winner.claim.host, at: winner.claim.at });
    throw error;
  }
  return { ...result, applied: true };
});


/**
 * `goal cancel` on a goal a live plan records as an emitted slice appends
 * ` (cancelled)` to that `> Slice n: emitted <goal>` line, so the plan itself
 * says the slice is pending again. Readers treat an unannotated line whose
 * goal is cancelled the same way, so a plan the annotation cannot reach
 * still reads right.
 */
// governs: B-b8add536
function annotateCancelledSlice(context, goal, result) {
  const planName = goal?.origin?.plan;
  if (!planName) return;
  const path = resolve(context.workspace, planName);
  if (!existsSync(path)) {
    result.plan_slices_unreadable = [planMissing(planName)];
    (result.changes ||= []).push(`!plan ${planName} is missing; its slice line was not marked cancelled`);
    return;
  }
  const read = readPlanForSlices(path, planName);
  if (read.unreadable) {
    result.plan_slices_unreadable = [read.unreadable];
    (result.changes ||= []).push(`!plan ${planName} could not be read; its slice line was not marked cancelled`);
    return;
  }
  const { text, parsed } = read;
  if (!planAlive(parsed)) return;
  const pattern = new RegExp(`^(> Slice [1-9]\\d*: emitted ${goal.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})$`, "m");
  if (!pattern.test(text)) return;
  // Runs after the cancellation committed: a plan file that cannot be written
  // is reported on the result, never thrown into the rollback of a committed
  // event. Readers treat the unannotated line the same way.
  if (!context.dryRun) {
    try { writeTextAtomic(path, text.replace(pattern, "$1 (cancelled)")); }
    catch (error) {
      const code = fsErrorCode(error);
      if (!code) throw error;
      (result.changes ||= []).push(`!plan ${planName} could not be written (${code}); its slice line was not marked cancelled`);
      return;
    }
  }
  (result.changes ||= []).push(`~plan ${planName} slice of ${goal.id} -> cancelled`);
}


/**
 * Who authorizes an autonomous start: the person named with --approved-by,
 * or, with no name, the repository's live grant -- the software factory's
 * route. Neither refuses as any unauthorized write does. The grant records
 * the plan approval it started from, so the run's authority traces back to
 * a person twice: the plan's approver and whoever started or enabled it.
 */
// governs: B-73d00976
function autonomousGrantAtStart(context, autonomousPlan) {
  const named = one(context.flags, "approved-by", null);
  let grantedBy = null;
  let repositoryGrant = null;
  if (named !== null) {
    grantedBy = humanApproval(context, "starting an autonomous run");
  } else {
    const live = readAutonomy(context.workspace).grant;
    if (!live) {
      fail("human_authorization_required", "goal start --autonomous requires --approved-by naming the person starting the run, or a repository grant from autonomy enable", {});
    }
    repositoryGrant = live.id;
  }
  return autonomousGrantRecord({ grantedBy, repositoryGrant, autonomousPlan, at: context.now });
}

/**
 * Give an existing goal its autonomous grant from the current approval of the
 * plan in its origin.plan: the route for a goal converted or emitted before
 * its plan was approved. A person is named every time; the repository grant
 * that goal start --autonomous accepts in place of a name does not extend a
 * goal already running. The start path records the grant inside goal.created,
 * so this route appends an event of its own carrying the same record.
 */
// governs: B-73d00976, B-7bc7ebf9
define("goal grant", (context) => {
  const goalId = resolveGoalId(context);
  const tx = new GoalTx(context, goalId);
  const grantedBy = humanApproval(context, "giving a goal its autonomous grant");
  if (!["active", "awaiting_human"].includes(tx.goal.status)) {
    fail("goal_immutable", `${goalId} is ${tx.goal.status}; only an active or awaiting_human goal takes an autonomous grant`, {
      goal_id: goalId, status: tx.goal.status,
    });
  }
  refuseMalformedAuthority(tx.goal);
  if (tx.goal.authority?.autonomous !== undefined) {
    fail("already_granted", `${goalId} already carries an autonomous grant`, { goal_id: goalId, autonomous: tx.goal.authority.autonomous });
  }
  const planOrigin = tx.goal.origin?.plan;
  if (typeof planOrigin !== "string" || !planOrigin) {
    fail("no_plan", `${goalId} names no plan in origin.plan; an autonomous grant comes from an approved plan`, { goal_id: goalId });
  }
  const plan = resolvePlanAt(context, planOrigin);
  const parsed = parsePlan(plan.text);
  const approval = requireCurrentApproval(plan, parsed);
  const grant = autonomousGrantRecord({
    grantedBy,
    repositoryGrant: null,
    autonomousPlan: { plan: plan.name, approved_by: approval.approved_by, digest: planApprovalDigest(parsed) },
    at: context.now,
  });
  tx.goal.authority.autonomous = grant;
  if (!tx.goal.risk.triggers.includes("authority_expansion_or_external_commitment")) {
    tx.goal.risk.triggers.push("authority_expansion_or_external_commitment");
  }
  tx.changes.push(`+autonomous ${grant.id} granted by ${grantedBy} from ${plan.name}`);
  return tx.commit("goal.autonomy_granted", { autonomous: grant });
});

/**
 * Apply `--input-form` and `--clear-input-forms` amendments while preserving
 * existing rows unless `--clear-input-forms` resets first, and keeping
 * `input_forms` and `input_forms_none` mutually exclusive.
 */
// governs: B-cb38097d, B-cc05b553, B-beadb5aa
function amendGoalInputForms(context, tx, payload) {
  const inputFormsGiven = context.flags.has("input-form");
  const clearInputForms = bool(context.flags, "clear-input-forms");
  if (!inputFormsGiven && !clearInputForms) return;
  if (!inputFormsGiven) {
    applyInputForms(tx.goal, { rows: [], none: null });
    tx.changes.push("-input_forms");
    payload.input_forms = 0;
    return;
  }
  const forms = inputFormsFromFlags(context);
  const existingRows = clearInputForms || !Array.isArray(tx.goal.input_forms) ? [] : tx.goal.input_forms;
  if (forms.none && existingRows.length) {
    fail("invalid_value", "--input-form 'none|<why>' cannot be added while the goal already carries input_forms; pass --clear-input-forms to replace them", {
      flag: "--input-form", existing_count: existingRows.length,
    });
  }
  if (forms.none) {
    applyInputForms(tx.goal, forms);
    tx.changes.push("~input_forms -> none");
    payload.input_forms = 0;
    payload.input_forms_none = forms.none;
    return;
  }
  const mergedRows = [...existingRows, ...forms.rows];
  applyInputForms(tx.goal, { rows: mergedRows, none: null });
  tx.changes.push(clearInputForms || !existingRows.length
    ? `~input_forms -> ${mergedRows.length} rows`
    : `+input_forms -> ${mergedRows.length} rows`);
  payload.input_forms = mergedRows.length;
}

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
// governs: B-cb38097d, B-cc05b553
function inputFormsFromFlags(context) {
  const given = many(context.flags, "input-form").map((value) => (value === true ? "" : String(value)));
  // The none form is exactly two parts; a five-part row may name an input "none".
  const isNone = (text) => text.startsWith("none|") && text.split("|").length === 2;
  const nones = given.filter(isNone);
  const rowTexts = given.filter((text) => !isNone(text));
  if (nones.length && rowTexts.length) {
    fail("invalid_value", "--input-form 'none|<why>' says the work reads no input it does not control; it cannot stand beside a row", { flag: "--input-form", value: nones[0] });
  }
  if (nones.length > 1) fail("invalid_value", "--input-form 'none|<why>' is given once", { flag: "--input-form", value: nones[1] });
  if (nones.length) {
    const why = nones[0].slice("none|".length).trim();
    if (!why) {
      fail("invalid_value", `--input-form takes '${INPUT_FORM_FLAG_FORMS[0]}' or '${INPUT_FORM_FLAG_FORMS[1]}': ${nones[0]}`, { flag: "--input-form", value: nones[0] });
    }
    if (why.length < 20) {
      fail("input_forms_unjustified", "--input-form 'none|<why>' needs a reason of at least twenty characters saying why the work reads no input it does not control", { flag: "--input-form", why });
    }
    return { rows: [], none: why };
  }
  const rows = rowTexts.map((text) => {
    const parts = text.split("|").map((part) => part.trim());
    if (parts.length !== 5 || parts.some((part) => !part)) {
      fail("invalid_value", `--input-form takes '${INPUT_FORM_FLAG_FORMS[0]}', five non-empty parts, or '${INPUT_FORM_FLAG_FORMS[1]}': ${text}`, { flag: "--input-form", value: text });
    }
    const [input, usage, accepts, because, otherwise] = parts;
    return { input, usage, accepts, because, otherwise };
  });
  return { rows, none: null };
}
