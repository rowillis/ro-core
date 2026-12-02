// Process designer: Rodney Willis
// Plan lifecycle, slice ledger, ready-to-emit grant, queue selection, and
// remainder-inspection commands.
import { accessSync, constants as fsConstants, rmSync } from "node:fs";
import { join } from "node:path";
import {
  BEHAVIOR_ID_PATTERN, ControllerError, existsSync, fail, idPattern, lf, mintId,
  paths, readJson, readText, relative, writeTextAtomic,
} from "../lib/core.mjs";
import { listGoals, listReleases, pathsMayOverlap, readAutonomy, readBehavior, readableBehaviors } from "../lib/audit.mjs";
import { sliceCommands } from "../lib/certification-report.mjs";
import { planSliceLedger } from "../lib/goal-snapshot.mjs";
import { deleteGrant, fingerprintSlice, grantPathFor, nfc, readGrant, sliceFromParsed, writeGrant } from "../lib/grant.mjs";
import { listIdeaIdsLocal, readIdea } from "../lib/ideastore.mjs";
import { roleAndLadder } from "../lib/models.mjs";
import {
  applySliceContract, chooseEmitSlice, droppedGrantPromises, liveResolves, mintUnusedId,
  readPlanCalloutBehavior, refuseDeadPlan, refuseDroppedGrantPromises, refuseRetiredPlan,
  requireDraftedSections, requireIdeaList, requireLiveDraftedPlan, requireSingleRoot,
  sectionHeadingFor, sliceNumberFlag, sliceOwnedConstraints,
} from "../lib/plan-helpers.mjs";
import {
  BEHAVIOR_DELTA_CLAIM_BUCKETS, BEHAVIOR_DELTA_HEADING, PLANS_DIR, PLAN_APPROVAL_DIGEST_VERSION,
  PLAN_SECTIONS, PLAN_TERMINAL, SLICE_LINE_CONTROL, SLICE_REASON_MINIMUM, WORK_HEADING,
  behaviorDeltaState, bucketTitle, fsErrorCode, joinIds, parseBehaviorDelta, parseInputForms,
  parseOperatingEnvelope, parseOutcomeDelta, parsePlan, parseWorkList, planApprovalDigest,
  planApprovalState, planFileName, planFiles, prototypeFileName, readAcceptanceCriteriaLines,
  readPlan, readSliceContracts,
  renderPlan, renderPrototype, resolvePlanAt, sliceReminder, sliceSummary, stampWorkRow,
  titleCase, withMeta, withSliceLine, withStatus, withoutMeta,
} from "../lib/plans.mjs";
import { parseBand, planEffectivePriority, readTimePriority } from "../lib/priority.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { CAPABILITY_ROLE } from "../lib/transitions.mjs";
import {
  IdeaTx, PRESERVE_REFUSAL, RETIRE_REFUSAL, addWorkItem, applyGrantToFlags,
  bindBehaviorCallouts, bool, commands, define, historyEcho, humanApproval, idName,
  many, one, optionalValue, queueWaiting, renamedTo, requireActiveBehavior,
  requireDefectBehavior, required, resolveBehavior, resolveIdea, resolvePlanArgument,
  resolveRelease,
} from "./_runtime.mjs";

/* plans ----------------------------------------------------------------- */

/**
 * A plan is where an outcome is worked out before a goal exists: a concept,
 * then the workflows it implies, then the specifications those workflows need.
 * The document is markdown under `.gdd/plans/`, beside the goals and ideas it
 * feeds. It is the one thing under `.gdd` a person edits directly: a working
 * document, not canonical state, and the words in it are the author's own. The
 * controller owns the mechanical parts — the file name, the title, the status
 * callout, and the conversion into a goal — so those cannot be interpreted.
 */

/** The idea a plan is being drawn from, if the request names one. */
// governs: none
function planIdea(context) {
  const given = optionalValue(context.flags, "idea");
  if (!given) return null;
  const ideaId = resolveIdea(context, given);
  const { idea } = readIdea(context.workspace, ideaId);
  if (idea.status !== "open") {
    fail("idea_not_open", `${idea.id} is ${idea.status}; reopen it before planning it`, { idea_id: idea.id, status: idea.status });
  }
  return idea;
}

/** The idea's own words, not a paraphrase of them, as the starting concept. */
// governs: B-48db3341
function conceptFromIdea(idea) {
  const lines = [idea.need];
  if (idea.desired_outcomes.length) lines.push("", "Desired outcomes:", ...idea.desired_outcomes.map((item) => `- ${item}`));
  if (idea.constraints.length) lines.push("", "Constraints:", ...idea.constraints.map((item) => `- ${item}`));
  return lines.join("\n");
}

/**
 * Where a new plan file goes, refusing a second plan at the same path, and
 * refusing up front, as every reader does, when .gdd/plans exists but is not
 * a listable directory.
 */
// governs: B-7bbc8bd5, B-48db3341
function newPlanFile(context, name) {
  const root = paths.plansRoot(context.workspace);
  planFiles(root);
  if (existsSync(root)) {
    try { accessSync(root, fsConstants.W_OK); }
    catch (error) {
      const code = fsErrorCode(error);
      if (!code) throw error;
      fail("plans_unreadable", `${root} cannot be written (${code})`, { path: root, code });
    }
  }
  const file = planFileName(context.now, name);
  const path = join(paths.plansRoot(context.workspace), file);
  const planName = `${PLANS_DIR}/${file}`;
  if (existsSync(path)) fail("duplicate_plan", `a plan already exists at ${planName}`, { plan: planName });
  return { path, planName };
}

/**
 * `plan new --defect`: a plan rooted at the behaviors it will make true again
 * instead of an idea. Each `--defect` resolves the same way `--resolves` on
 * `goal start` does — unknown, retired, and defect-free all refuse by the
 * same codes — and a behavior named twice refuses rather than silently
 * deduplicating, because a repeated id here is a typo worth seeing, not an
 * inherited list worth tolerating.
 */
// governs: B-278b034b
function defectPlanNew(context, defectsGiven) {
  const { flags } = context;
  if (flags.has("idea") || flags.has("concept")) {
    fail("both_roots_given", "plan new accepts --defect or --idea/--concept, not both", {});
  }
  const seen = new Set();
  const resolves = defectsGiven.map((given) => {
    const id = requireDefectBehavior(context, given, "--defect");
    if (seen.has(id)) fail("invalid_value", `${id} was given to --defect more than once`, { behavior_id: id });
    seen.add(id);
    return id;
  });
  const name = String(required(flags, "name"));
  const diagnosis = one(flags, "diagnosis");
  const concept = diagnosis && diagnosis !== true ? String(diagnosis) : null;

  const { path, planName } = newPlanFile(context, name);
  const document = renderPlan({ name, concept, resolves, now: context.now });
  const result = {
    ok: true, command: "plan new", plan: planName, title: titleCase(name), status: "Planning",
    applied: !context.dryRun, changes: [`+plan ${planName}`],
    next: "draft the Fix section in the document, then run `plan specify`",
  };
  if (context.dryRun) return { ...result, dry_run: true, document };
  writeTextAtomic(path, document);
  return result;
}

// governs: B-278b034b, B-f7539502, B-ed7470ab, B-48db3341
define("plan new", (context) => {
  const { flags } = context;
  const defectsGiven = many(flags, "defect");
  if (defectsGiven.length) return defectPlanNew(context, defectsGiven);
  const idea = planIdea(context);
  const explicitName = one(flags, "name");
  const name = explicitName && explicitName !== true ? String(explicitName)
    : idea ? idea.title : String(required(flags, "name"));
  const explicitConcept = one(flags, "concept");
  const concept = explicitConcept && explicitConcept !== true ? String(explicitConcept)
    : idea ? conceptFromIdea(idea) : String(required(flags, "concept"));

  const { path, planName } = newPlanFile(context, name);
  const document = renderPlan({
    name, concept, idea: idea ? idea.id : null, now: context.now,
    priority: idea?.priority?.band || null,
    // The idea's outcomes pre-fill the Outcome delta (plan §1.6): the catalog
    // outcomes it links under Deliver, its desired outcome statements under
    // Propose, not yet proposed. The author moves any Deliver id the work
    // rewords to Change.
    outcomes: idea ? { deliver: idea.outcome_ids || [], propose: idea.desired_outcomes || [] } : null,
  });
  const changes = [`+plan ${planName}`, ...(idea ? [`~idea ${idea.id} planned as ${planName}`] : [])];
  const result = {
    ok: true, command: "plan new", plan: planName, title: titleCase(name), status: "Planning",
    applied: !context.dryRun, changes,
    next: "draft the Workflows section in the document, then run `plan specify`",
  };
  // The idea's plan_ids is checked before the dry-run return, so a dry run
  // refuses exactly what the applied command refuses.
  if (idea && idea.plan_ids != null) requireIdeaList(idea, idea.id, "plan_ids");
  if (context.dryRun) return { ...result, dry_run: true, document };
  let ideaTx = null;
  if (idea) {
    ideaTx = new IdeaTx(context, idea.id);
    ideaTx.idea.plan_ids = ideaTx.idea.plan_ids == null ? [] : requireIdeaList(ideaTx.idea, idea.id, "plan_ids");
    if (!ideaTx.idea.plan_ids.includes(planName)) ideaTx.idea.plan_ids.push(planName);
    ideaTx.changes.push(`+plan ${planName}`);
    const ideaErrors = validateAgainst(context.processRoot, "idea.schema.json", ideaTx.idea, "idea.json");
    if (ideaErrors.length) {
      fail("schema_violation", "the resulting idea would not conform to the schema", { errors: ideaErrors });
    }
  }
  writeTextAtomic(path, document);
  if (ideaTx) {
    try {
      result.idea = ideaTx.commit("idea.planned", { plan: planName });
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
  }
  return result;
});

// governs: B-8aa821e5
function requireLinkedIdeaOpen(context, parsed) {
  if (!parsed.idea) return;
  const { idea } = readIdea(context.workspace, parsed.idea);
  if (idea.status !== "open") {
    fail("idea_not_open", `${idea.id} is ${idea.status}; reopen it before advancing the plan`, {
      idea_id: idea.id, status: idea.status,
    });
  }
}

/**
 * Which of the plan's `> Resolves:` defects this emission hands to `goal
 * start --resolves`, on a plan that actually declares such a set — a
 * defect-rooted plan. `plan to-goal` is the 1:1 path and always takes the
 * whole set there, so a `--resolves` flag passed to it is not consulted;
 * `plan emit` narrows to the subset named on `--resolves`, defaulting to the
 * whole set when the flag is absent. A defect named directly still refuses
 * through `requireDefectBehavior`, and a name not on the plan's own callout
 * at all refuses `no_such_defect` — this narrows a set the plan already
 * declared, it does not add to it.
 *
 * An idea-rooted plan (or a plain plan with neither root) declares no such
 * set, so there is nothing to narrow and nothing for `--resolves` to be
 * checked against: it is treated exactly as it already is directly on `goal
 * start --from-plan` — an independent promise, added regardless of `convert`,
 * not a subset of anything. Before this file's `--resolves` handling existed,
 * `emitGoalFromPlan` forwarded every flag verbatim and `goal start` itself
 * decided what `--resolves` meant; this keeps that the same for a plan this
 * mechanism has no opinion about, rather than a plan-emit-specific refusal or
 * silent drop that never existed on `main`.
 */
// governs: B-bdc25c97, B-0d7e3c74
function bindResolvesCallout(plan, parsed, context, { convert }) {
  const { live, dropped } = liveResolves(parsed, context);
  const defectRooted = parsed.resolves.length > 0;
  const requested = (convert && defectRooted) ? [] : many(context.flags, "resolves");
  if (!requested.length) return { resolves: live, dropped };
  const resolves = requested.map((given) => {
    const id = requireDefectBehavior(context, given, "--resolves");
    if (defectRooted && !parsed.resolves.includes(id)) {
      fail("no_such_defect", `${id} is not among ${plan.name}'s Resolves defects`, { behavior_id: id, plan: plan.name });
    }
    return id;
  });
  return { resolves: [...new Set(resolves)], dropped };
}

/**
 * Every callout a grant can name, bound as emission would bind it. `queue` and
 * the emit doors ask the same question through this, so a promise that stops
 * one cannot be invisible to the other -- which is exactly how the queue came
 * to consider `preserves` and `retires` while emission also considered
 * `resolves`.
 */
// governs: B-8423aa75, B-306e825c
function grantPromiseDrops(planText, parsed, context) {
  // The question is what the plan's own callouts have lost, so the caller's
  // flags do not enter it: a --preserves or --retires handed to `queue`
  // would otherwise replace the callout and hide a promise the grant named.
  const flags = new Map([...context.flags].filter(([name]) => !["preserves", "retires", "clear-preserves", "clear-retires"].includes(name)));
  const bare = { ...context, flags };
  return [
    ...bindBehaviorCallouts(planText, parsed, bare, { write: false }).dropped,
    ...liveResolves(parsed, bare).dropped,
  ];
}

// governs: B-8430366d, B-4a8889fb, B-ce723ee9, B-2ba3bf78, B-f698eb95, B-bdc25c97, B-0d7e3c74, B-09c5907e, B-788c8b46, B-4ef1f502
function emitGoalFromPlan(context, plan, parsed, { convert }) {
  requireSingleRoot(plan, parsed);
  requireLiveDraftedPlan(plan, parsed);
  requireLinkedIdeaOpen(context, parsed);
  const liveGrant = applyGrantToFlags(context, plan, parsed);
  if (!convert && parsed.goals.length && parsed.status === "Converted") {
    fail("plan_converted", `${plan.name} was already converted`, { plan: plan.name });
  }
  if (convert && parsed.goals.length) {
    fail("plan_emitting", `${plan.name} already emitted ${parsed.goals.join(", ")}; use plan emit or plan close, not plan to-goal`, {
      plan: plan.name, goals: parsed.goals,
    });
  }
  const bound = bindBehaviorCallouts(plan.text, parsed, context, { write: false });
  /**
   * A grant snapshots Preserves and Retires, but its fingerprint covers the
   * plan's callout ids, and those do not change when one of the behaviors
   * they name is retired between `plan ready` and this emit. Binding drops an
   * inactive entry silently -- right for an ungranted slice, wrong here: the
   * goal would carry a weaker promise than the one authorized, and consuming
   * the grant would record that as the authorized emission. Refuse, so the
   * narrowing is granted deliberately rather than inherited by omission.
   */
  const resolved = bindResolvesCallout(plan, parsed, context, { convert });
  refuseDroppedGrantPromises(plan.name, (readGrant(plan.path) || {}).grant, [...bound.dropped, ...resolved.dropped]);
  const goalFlags = new Map(context.flags);
  goalFlags.delete("plan");
  goalFlags.delete("resolves");
  if (!goalFlags.has("title")) goalFlags.set("title", [parsed.title]);
  if (parsed.idea) goalFlags.set("idea", [parsed.idea]);
  goalFlags.set("from-plan", [plan.name]);
  const effPriority = planEffectivePriority(parsed);
  goalFlags.set("goal-priority", [effPriority.band]);
  goalFlags.set("goal-priority-source", [effPriority.source]);
  if (bound.preserves.length) goalFlags.set("preserves", bound.preserves);
  if (bound.retires.length) goalFlags.set("retires", bound.retires);
  if (resolved.resolves.length) goalFlags.set("resolves", resolved.resolves);
  /**
   * `bound`/`resolved` just decided this goal's Preserves, Retires, and
   * Resolves. `bindBehaviorCallouts` takes no `convert` parameter at all: a
   * supplied --preserves/--retires flag replaces the inherited set
   * identically whether the caller is `plan to-goal` or `plan emit` — not
   * merely narrows it, since `bound()` returns whatever active behaviors
   * were named with no check that they are even on the plan's own callout —
   * both a per-slice override of what this goal inherits
   * (CON-0004/B-f698eb95). Resolves is the one callout where the two
   * wrappers actually diverge —
   * `bindResolvesCallout` forces `requested = []` whenever `convert &&
   * defectRooted`, so `plan to-goal` always takes a defect-rooted plan's
   * whole live Resolves set and a `--resolves` given to it is not consulted,
   * while `plan emit --resolves` narrows to the named subset. Either way,
   * each non-empty result is passed down as a concrete flag. `goal start
   * --from-plan` also inherits every one of these callouts on its own (the
   * fix for the door this wrapper does not use), and running that
   * inheritance a second time here is not merely redundant: when a callout
   * narrows to *nothing* (its only entry retired, say), the `if (...length)`
   * guards above leave that flag unset, and `goal start`'s own inheritance
   * would then read the plan's own callout directly — still carrying the
   * stale entry, since this function bound it with `write: false` and never
   * rewrote the document — and report the very drop this function already
   * computed and reported — a duplicate, narrated as a change line, on `plan
   * to-goal`, which never narrates drops as change lines. This internal-only
   * marker (no CLI flag reaches it) tells `goal start` its caller already
   * resolved every one of the plan's callouts, so it skips its own
   * inheritance for all three, regardless of whether the decided set for any
   * one of them was empty.
   */
  const inner = { ...context, flags: goalFlags, planCalloutsAlreadyBound: true };
  // The plan's `### Work` rows are read before the goal exists: a list the
  // controller cannot read refuses here, so no goal is created carrying half
  // its work, and a stub list mints nothing. On a stream plan the rows in
  // scope are those naming this slice (the count of goals already emitted,
  // plus one) and those naming no slice; a row already stamped with a work id
  // was minted by an earlier slice and is skipped.
  const workList = parseWorkList(bound.text, { capabilities: Object.keys(CAPABILITY_ROLE) });
  if (workList.state === "unreadable") {
    fail("work_unreadable", `${plan.name}'s ### ${WORK_HEADING} list could not be read; no goal was created: `
      + workList.problems.map((problem) => `line ${problem.line}: ${problem.text} (expected ${problem.expected})`).join("; "), {
      plan: plan.name, problems: workList.problems,
    });
  }
  // Which slice this is comes from the plan's slice ledger, not from the count
  // of goals already emitted: a deferred or dropped slice no longer holds the
  // next one back, and `--slice N` names one out of order.
  const ledger = convert ? null : planSliceLedger(context.workspace, bound.text, parsed);
  if (ledger?.problems.length) refuseSliceLedger(plan.name, ledger.problems);
  const requestedSlice = one(context.flags, "slice", null);
  if (convert && requestedSlice !== null) fail("invalid_value", "`plan to-goal` converts the whole plan; --slice belongs to `plan emit`", { flag: "--slice" });
  const slice = convert ? null : chooseEmitSlice(plan.name, parsed, ledger, requestedSlice);
  goalFlags.delete("slice");
  if (!convert && (requestedSlice !== null || readSliceContracts(bound.text).groups.size > 0)) {
    applySliceContract(plan, parsed, bound.text, slice, goalFlags, context.flags.has("title"));
  }
  const emittedSlices = new Set((ledger?.slices || []).filter((entry) => entry.state === "emitted").map((entry) => entry.slice));
  const stale = convert ? [] : workList.items.filter((item) => item.slice !== null && emittedSlices.has(item.slice) && !item.work_id);
  if (stale.length) {
    fail("work_unreadable", `${plan.name}'s ### ${WORK_HEADING} list names slice ${stale.map((item) => item.slice).join(", ")} on `
      + `line ${stale.map((item) => item.line).join(", ")}, but that slice was already emitted; no goal was created`, {
      plan: plan.name, problems: stale.map((item) => ({ line: item.line, text: item.title, expected: `a slice not yet emitted, or no slice` })),
    });
  }
  const rows = workList.items.filter((item) => !item.work_id && (convert || item.slice === null || item.slice === slice));
  const workPaths = [...new Set(rows.flatMap((row) => row.paths))];
  const notInherited = [];
  if (!convert && workPaths.length) {
    for (const callout of ["preserves", "retires"]) {
      // A caller's explicit flag replaces this callout, even when its ids
      // reach none of the slice's Work paths.
      if (context.flags.has(callout) || context.flags.has(`clear-${callout}`)) continue;
      const inherited = bound[callout].filter((id) => {
        const behavior = readPlanCalloutBehavior(context.workspace, id);
        const reaches = (behavior.applies_to || []).some((pattern) =>
          workPaths.some((path) => pathsMayOverlap(pattern, path)));
        if (!reaches) notInherited.push({ callout, behavior_id: id, reason: "outside slice paths" });
        return reaches;
      });
      goalFlags.set(callout, inherited);
    }
  }
  const owned = convert ? null : sliceOwnedConstraints(context, plan, parsed, bound.text, slice);
  const constraintsNotInherited = owned && !context.flags.has("constraint") ? owned.notInherited : [];
  if (owned && !context.flags.has("constraint")) inner.sliceConstraints = owned.inherited;
  // Stamp every in-scope row on a scratch copy first: a row the stamper
  // refuses is refused here, before the goal and its work items are written,
  // not after, which left a goal no plan names and a retry refusing duplicate_goal.
  rows.reduce((scratch, row) => stampWorkRow(scratch, row.line, "GOAL-0000-00-probe/WORK-0000"), bound.text);
  const created =parsed.idea ? commands["idea to-goal"](inner) : commands["goal start"](inner);
  const goalId = created.goal_id || created.goal?.goal_id;
  const goals = [...parsed.goals, goalId];
  let document = bound.text;
  const work = [];
  if (!context.dryRun) {
    for (const row of rows) {
      // Each row is its own operation: the replay guard reads the same intent
      // twice in a row as a double submission, and these are one intent per row.
      // An explicit ID overrides intent, so give it the same row suffix too.
      const rowContext = { ...context, intent: `${context.intent} work-row:${row.line}`,
        explicitOperationId: context.explicitOperationId && context.explicitOperationId !== true
          ? `${context.explicitOperationId}:work-row:${row.line}` : null };
      const minted = addWorkItem(rowContext, goalId, {
        title: row.title, kind: "engineering", provenance: "plan", priority: 50, capability: row.capability,
        retryLimit: 3, paths: row.paths, planRow: row.line,
      });
      const workId = minted.event?.payload?.node_id;
      work.push({ work_id: workId, title: row.title, capability: row.capability, paths: row.paths, line: row.line });
      document = stampWorkRow(document, row.line, `${goalId}/${workId}`);
    }
  } else {
    for (const row of rows) work.push({ work_id: null, title: row.title, capability: row.capability, paths: row.paths, line: row.line });
  }
  created.work = work;
  document = withMeta(document, "Goals", joinIds(goals));
  document = withMeta(document, "Goal", convert ? goalId : joinIds(goals));
  if (!convert) document = withSliceLine(document, parsed, slice, `emitted ${goalId}`);
  if (convert) document = withStatus(document, "Converted");
  else if (parsed.status !== "Specifying") document = withStatus(document, "Specifying");
  return {
    created, goalId, document, goals, slice,
    dropped: [...bound.dropped, ...resolved.dropped],
    notInherited,
    constraintsNotInherited,
    ...(!convert && !workPaths.length ? { narrowing: { state: "skipped", reason: "no work paths" } } : {}),
    consumeGrant: Boolean(liveGrant),
  };
}

/**
 * Scaffold the prototype a plan is specified from. The controller writes the
 * file and records the path; it authors nothing, the same way `plan new` writes
 * a plan's headings and never its prose.
 *
 * This is an action on the plan, not a peel: the plan is unchanged apart from
 * one callout line, no identifier is minted, and no event is appended. Presence
 * on the callout is the whole record.
 */
// governs: B-519b4faf, B-8321e631, B-941895e2, B-d64c3b2b
define("plan prototype", (context) => {
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  if (parsed.disposition === "Dropped") {
    fail("plan_dropped", `${plan.name} was dropped; a dropped plan is not prototyped`, { plan: plan.name });
  }
  const file = prototypeFileName(plan.name.slice(`${PLANS_DIR}/`.length));
  const target = join(context.workspace, PLANS_DIR, file);
  if (existsSync(target)) {
    fail("duplicate_prototype", `${plan.name} already has a prototype at ${PLANS_DIR}/${file}`, {
      plan: plan.name, prototype: `${PLANS_DIR}/${file}`,
    });
  }
  const html = renderPrototype({
    title: parsed.title,
    concept: parsed.sections.concept.body,
    plan: plan.name,
    heading: sectionHeadingFor(PLAN_SECTIONS[0], parsed),
  });
  const document = withMeta(plan.text, "Prototype", file);
  if (!context.dryRun) {
    writeTextAtomic(target, html);
    writeTextAtomic(plan.path, document);
  }
  return {
    ok: true, command: "plan prototype", plan: plan.name, prototype: `${PLANS_DIR}/${file}`,
    applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}),
    changes: [`+prototype ${PLANS_DIR}/${file}`, `~plan ${plan.name} prototype -> ${file}`],
    // Reported, never refused: prototyping to *find* the workflows is a
    // supported order of work.
    workflows_drafted: parsed.sections.workflows.drafted,
    next: {
      action: "author the prototype",
      capability: "design",
      ...roleAndLadder(context.processRoot, context.workspace, "design"),
    },
  };
});

/**
 * Whether this plan's prototype has been authored yet, for `plan specify` to
 * report. Absent when the plan has no prototype; `stub` when the file is still
 * byte-identical to what `plan prototype` would write for it, `authored`
 * otherwise. The comparison needs no marker inside the file and stays correct
 * once someone deletes the placeholder and starts work.
 *
 * This is said, never refused. A scaffolded prototype must not become a gate on
 * an artifact that is optional in the first place.
 */
// governs: B-4ac7cbc2, B-e5cfcea3
function prototypeState(context, plan, parsed) {
  if (!parsed.prototype) return {};
  const target = join(context.workspace, PLANS_DIR, parsed.prototype);
  if (!existsSync(target)) return { prototype: "missing" };
  const stub = renderPrototype({
    title: parsed.title,
    concept: parsed.sections.concept.body,
    plan: plan.name,
    heading: sectionHeadingFor(PLAN_SECTIONS[0], parsed),
  });
  return { prototype: lf(readText(target)) === stub ? "stub" : "authored" };
}

/**
 * What `plan specify` and `gdd plans` say about a plan's `### Work` list:
 * its state, how many rows it holds, how many are already minted, and every
 * problem by line. Read off the whole document so line numbers match the
 * file a person opens.
 */
// governs: B-303286ea
function workListReport(text) {
  const list = parseWorkList(text, { capabilities: Object.keys(CAPABILITY_ROLE) });
  return {
    state: list.state,
    count: list.items.length,
    minted: list.items.filter((item) => item.work_id).length,
    problems: list.problems,
  };
}

/* slice ledger ------------------------------------------------------------ */

// governs: B-7c5aa89b, B-09c5907e, B-03eb1908
function refuseSliceLedger(planName, problems) {
  const duplicates = problems.filter((problem) => problem.key && problem.lines);
  if (duplicates.length) fail("plan_callout_duplicate", duplicates.map((problem) =>
    `${problem.key} appears on lines ${problem.lines.join(" and ")}`).join("; "), { plan: planName, problems: duplicates });
  fail("slice_ledger_unreadable", `${planName}'s slice ledger cannot be read: `
    + problems.map((problem) => `${problem.line ? `line ${problem.line}: ` : ""}${problem.text} (expected ${problem.expected})`).join("; "), {
    plan: planName, problems,
  });
}

/** `plan_slices_pending` (and `plan_slices_unreadable`) for one plan document, omitted when empty. */
// governs: B-09c5907e, B-7c5aa89b
function planSlicesPendingFor(workspace, planName, text) {
  const parsed = parsePlan(text);
  const ledger = planSliceLedger(workspace, text, parsed);
  if (ledger.problems.length) return { plan_slices_unreadable: [{ plan: planName, problems: ledger.problems }] };
  const summary = sliceSummary(planName, parsed, ledger);
  return summary.pending.length ? { plan_slices_pending: [summary] } : {};
}

/** What `gdd plans` reports of one plan's slice ledger: `{ pending, emitted, dropped, problems }`. */
// governs: B-32eec546
function planSlicesReport(workspace, name, text, parsed) {
  const ledger = planSliceLedger(workspace, text, parsed);
  const summary = sliceSummary(name, parsed, ledger);
  const suggested = summary.pending.length || summary.dropped.length ? sliceCommands(summary) : {};
  return {
    pending: summary.pending, emitted: summary.emitted, dropped: summary.dropped, problems: ledger.problems,
    ...(summary.pending.length ? { reminder: sliceReminder(summary) } : {}),
    commands: Object.values(suggested),
  };
}

/** What `plan specify` reports of a plan's `### Input forms` subsection. */
// governs: B-4d82bf85
function inputFormsReport(text) {
  const parsed = parseInputForms(text);
  return { state: parsed.state, count: parsed.count, departures: parsed.departures, problems: parsed.problems };
}

/** What `plan specify` reports of a plan's `### Operating envelope` subsection. */
// governs: B-72cb174a
function envelopeSubsectionReport(text) {
  const parsed = parseOperatingEnvelope(text);
  return { state: parsed.state, count: parsed.count, problems: parsed.problems };
}

/** What `plan specify` reports of the `### Outcome delta`: its state, each bucket's ids, and how many Propose items have no id yet. */
// governs: B-f6c1eb0b
function outcomeDeltaReport(text) {
  const delta = parseOutcomeDelta(text);
  return {
    state: delta.state, deliver: delta.deliver, change: delta.change, propose: delta.propose,
    unproposed: delta.unproposed.length, problems: delta.problems,
  };
}

// governs: B-68498174
const POST_CLOSE_RELEASE_COMMAND = /\brelease\s+(?:verify|ready|land|deploy)\b/i;
// governs: B-68498174
const POST_CLOSE_CRITERIA_EXEMPTION = /\b(?:fixture|fixtures|refuse|refuses|refused|refusing|refusal|refusals|fail|fails|failed|failing|failure|failures|error|errors|mock|mocks|mocked|mocking|temp|temporary|synthetic|test|tests|tested|testing|validator|validators|dry-run|post[-\s]close)\b|\bafter\s+[`'\"]?(?:gdd\s+)?goal\s+close(?:[`'\"]|\b)/i;

/**
 * Scan criteria strings against the closed post-close release-command pattern
 * and emit non-blocking `post_close_criteria_risk` warnings when unqualified.
 */
// governs: B-68498174
function collectPostCloseCriteriaWarnings(warnings, scope, criteria) {
  criteria.forEach((raw, zeroIndex) => {
    const criterion = String(raw).trim();
    if (!criterion) return;
    if (!POST_CLOSE_RELEASE_COMMAND.test(criterion) || POST_CLOSE_CRITERIA_EXEMPTION.test(criterion)) return;
    const index = zeroIndex + 1;
    warnings.push({
      code: "post_close_criteria_risk",
      scope,
      index,
      message: `Acceptance criterion (${scope} #${index}) requires a post-close release lifecycle command prior to goal close; make it observable before close or qualify it as fixture/refusal/post-close`,
      criterion,
    });
  });
}

/** Collect `post_close_criteria_risk` warnings for an array of `{ slice, success }` entries. */
// governs: B-68498174
function sliceListPostCloseWarnings(slices) {
  const warnings = [];
  for (const item of slices) collectPostCloseCriteriaWarnings(warnings, `slice ${item.slice}`, item.success);
  return warnings;
}

/** Collect `post_close_criteria_risk` warnings from a plan's parsed criteria sections. */
// governs: B-68498174
function planDocumentPostCloseWarnings(warnings, text, slice, hasExplicitSuccess) {
  const contracts = readSliceContracts(text);
  if (!contracts.groups.size) {
    collectPostCloseCriteriaWarnings(warnings, "acceptance_criteria", readAcceptanceCriteriaLines(text));
    return;
  }
  if (slice === null) {
    for (const [sliceNum, group] of contracts.groups.entries()) {
      collectPostCloseCriteriaWarnings(warnings, `slice ${sliceNum}`, group.success);
    }
    return;
  }
  if (!hasExplicitSuccess) {
    const group = contracts.groups.get(slice);
    if (group) collectPostCloseCriteriaWarnings(warnings, `slice ${slice}`, group.success);
  }
}

/**
 * Collect `post_close_criteria_risk` warnings across slice contracts, non-stream
 * acceptance criteria, and explicit CLI `--success` flags without refusing.
 */
// governs: B-68498174
function postCloseCriteriaWarnings({ text = null, slice = null, explicitSuccess = [] } = {}) {
  const warnings = [];
  if (typeof text === "string") planDocumentPostCloseWarnings(warnings, text, slice, explicitSuccess.length > 0);
  if (explicitSuccess.length) collectPostCloseCriteriaWarnings(warnings, slice !== null ? `slice ${slice}` : "success", explicitSuccess);
  return warnings;
}

// governs: B-1a5e283f, B-54692f67, B-ce723ee9, B-f698eb95, B-eca4427d
// governs: B-4d82bf85, B-f03835e5, B-303286ea, B-72cb174a, B-f6c1eb0b, B-cb5aaf7e, B-aa2dcc0b, B-8aa821e5, B-68498174
define("plan specify", (context) => {
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  for (const flag of ["preserves", "retires"]) {
    if (context.flags.has(`clear-${flag}`) && context.flags.has(flag)) {
      fail("invalid_value", `--clear-${flag} and --${flag} say opposite things; supply one`, { flag });
    }
  }
  requireSingleRoot(plan, parsed);
  requireLinkedIdeaOpen(context, parsed);
  refuseDeadPlan(parsed, plan);
  if (!parsed.sections.workflows.drafted) {
    const workflowsLabel = sectionHeadingFor(PLAN_SECTIONS[1], parsed);
    const specsLabel = sectionHeadingFor(PLAN_SECTIONS[2], parsed);
    fail("workflows_not_drafted", `${plan.name} has no ${workflowsLabel} section yet; it comes before ${specsLabel}`, { plan: plan.name });
  }
  const already = parsed.status === "Specifying";
  let specifyText = already ? plan.text : withStatus(plan.text, "Specifying");
  if (context.flags.has("clear-priority")) {
    if (one(context.flags, "priority") && one(context.flags, "priority") !== true) {
      fail("invalid_value", "--clear-priority and --priority say opposite things; supply one", { flag: "priority" });
    }
    specifyText = parsed.priorityCopied
      ? withMeta(specifyText, "Priority", parsed.priorityCopied)
      : withoutMeta(specifyText, "Priority");
  } else if (one(context.flags, "priority") && one(context.flags, "priority") !== true) {
    specifyText = withMeta(specifyText, "Priority", parseBand(one(context.flags, "priority")).band);
  }
  const bound = bindBehaviorCallouts(specifyText, parsed, context);
  // A repeated specify with nothing to rebind changes nothing and says so
  // with an empty change list: it still reports the prototype, the
  // behavior delta and the work list, which is what a person running it
  // again is asking for.
  const unchanged = already && bound.text === plan.text;
  const changes = unchanged ? []
    : already ? [`~plan ${plan.name} behavior lists`]
      : [`~plan ${plan.name} status -> Specifying`];
  if (!context.dryRun && !unchanged) writeTextAtomic(plan.path, bound.text);
  const warnings = postCloseCriteriaWarnings({ text: bound.text });
  return {
    ok: true, command: "plan specify", plan: plan.name, title: parsed.title, status: "Specifying",
    applied: !context.dryRun && !unchanged, ...(context.dryRun ? { dry_run: true } : {}), changes,
    preserves: bound.preserves, retires: bound.retires,
    ...(bound.dropped.length ? { dropped_callouts: bound.dropped } : {}),
    ...prototypeState(context, plan, parsed),
    // Said, never refused, for the same reason `plan prototype` reports
    // `workflows_drafted`: the delta is prose a person writes and reads, and a
    // predicate cannot tell a real partition from a vacuous one.
    behavior_delta: behaviorDeltaState(parsed.sections.specifications.body),
    // The work list is reported the same way: said, never refused. A stub
    // mints nothing at conversion; an unreadable list is what conversion
    // refuses, and naming its lines here is the cheaper place to learn that.
    // Read off the document as written back, so a problem's line is the line
    // the person opens: binding a callout above the list moves every row.
    work: workListReport(bound.text),
    // The optional `### Operating envelope` subsection, said the same way:
    // never refused here; an unreadable one refuses at conversion.
    envelope: envelopeSubsectionReport(bound.text),
    // The `### Input forms` subsection, said the same way: stub or
    // authored, with its rows, departures and every problem by line; an
    // unreadable row refuses at conversion.
    input_forms: inputFormsReport(bound.text),
    // The Outcome delta, said the same way: conversion inherits its ids and
    // refuses an unreadable one or a Propose item not yet proposed.
    outcome_delta: outcomeDeltaReport(bound.text),
    ...(warnings.length ? { warnings } : {}),
    next: `write the ${sectionHeadingFor(PLAN_SECTIONS[2], parsed)} section, fill its \`### Outcome delta\` first (Deliver / Change / Propose; \`outcome propose\` each new outcome and write its id), then the four buckets of its \`### ${BEHAVIOR_DELTA_HEADING}\` subsection (Keep / Replace / Amend / Establish) that follow from it, leaving each bucket's lead line as it stands, then \`plan to-goal\` or \`plan emit\``,
  };
});

/**
 * A person's go-ahead on a plan, for an autonomous run to start from (S1).
 * Refuses a plan that is not live and fully drafted, and refuses without a
 * named person. The go-ahead is two callouts: who, and when with the digest
 * of the three sections they read; editing any of those sections makes it
 * stale. Re-running it re-approves. No goal exists yet, so no event is
 * written: the callout is the record, as every plan callout is.
 */
// governs: B-a5fb4bc7, B-56dc0ff0
define("plan approve", (context) => {
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  requireSingleRoot(plan, parsed);
  // Converted and Closed are accepted: their goals take the grant afterwards through goal grant.
  refuseRetiredPlan(parsed, plan);
  requireDraftedSections(plan, parsed);
  const approver = humanApproval(context, "approving a plan for an autonomous run");
  const digest = planApprovalDigest(parsed);
  const text = withMeta(withMeta(plan.text, "Approved-by", approver), "Approved", `${context.now} ${PLAN_APPROVAL_DIGEST_VERSION} ${digest}`);
  if (!context.dryRun) writeTextAtomic(plan.path, text);
  return {
    ok: true, command: "plan approve", plan: plan.name, title: parsed.title,
    applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}),
    changes: [`~plan ${plan.name} approved by ${approver}`],
    approval: { state: "current", approved_by: approver, approved_at: context.now, digest },
  };
});

// governs: B-8430366d, B-4a8889fb, B-2ba3bf78, B-0d7e3c74, B-bdc25c97, B-ce723ee9, B-f03835e5, B-68498174
define("plan to-goal", (context) => {
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  const emitted = emitGoalFromPlan(context, plan, parsed, { convert: true });
  const changes = [...emitted.created.changes, `~plan ${plan.name} status -> Converted`, `~plan ${plan.name} goal -> ${emitted.goalId}`];
  if (!context.dryRun) {
    writeTextAtomic(plan.path, emitted.document);
    if (emitted.consumeGrant) deleteGrant(plan.path);
  }
  const warnings = postCloseCriteriaWarnings({
    text: plan.text,
    explicitSuccess: context.flags.has("success") ? many(context.flags, "success") : [],
  });
  return {
    ok: true, command: "plan to-goal", plan: plan.name, goal_id: emitted.goalId,
    applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}), changes, created: emitted.created,
    ...(emitted.dropped.length ? { dropped_callouts: emitted.dropped } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
});

/**
 * `plan emit --all`: one goal for every slice of the plan that is neither
 * emitted, deferred nor dropped, ascending, each emitted exactly as
 * `plan emit --slice N` emits it, its contract read from the plan's slice
 * group (with `--outcome N=`, `--success N=` and `--title N=` overriding one
 * slice), into one release -- created with `--new-release NAME`, created as a
 * batch with `--new-batch NAME`, or added to with `--release R` -- ordered so
 * each slice starts after the one before it.
 * Every refusal fires before the first goal is created; a failure after that
 * leaves the goals already created, recorded in the plan, and lists them under
 * `emitted` so a re-run emits only what is left.
 */
// governs: B-e8f8c220, B-4ef1f502, B-19be614b, B-6ea99994, B-68498174
function emitAllSlices(context) {
  if (context.flags.has("slice")) fail("invalid_value", "--all emits every remaining slice; --slice names one, so give one or the other", { flags: ["--all", "--slice"] });
  const releaseFlag = one(context.flags, "release", null);
  const newReleaseFlag = one(context.flags, "new-release", null);
  const newBatchFlag = one(context.flags, "new-batch", null);
  const destinations = ["--release", "--new-release", "--new-batch"];
  if ([releaseFlag, newReleaseFlag, newBatchFlag].filter((value) => value !== null).length !== 1) {
    fail("missing_argument", "plan emit --all needs exactly one of --release REL, --new-release NAME or --new-batch NAME", { flags: destinations });
  }
  if ([releaseFlag, newReleaseFlag, newBatchFlag].includes(true)) fail("missing_argument", "--release, --new-release and --new-batch take a value", { flags: destinations });
  // A batch is the same record as a release with a kind, so its name is read exactly as --new-release's.
  const batch = newBatchFlag !== null;
  const newRelease = batch ? newBatchFlag : newReleaseFlag;
  const newFlag = batch ? "--new-batch" : "--new-release";
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  requireSingleRoot(plan, parsed);
  requireLiveDraftedPlan(plan, parsed);
  const ledger = planSliceLedger(context.workspace, plan.text, parsed);
  if (ledger.problems.length) refuseSliceLedger(plan.name, ledger.problems);
  const slices = ledger.slices.filter((item) => item.state === "unemitted").map((item) => item.slice);
  if (!slices.length) fail("nothing_to_emit", `${plan.name} has no slice left to emit: every slice is emitted, deferred or dropped`, { plan: plan.name, slices: ledger.slices.map(({ slice, state }) => ({ slice, state })) });
  // Overrides are read over a closed form, `N=text`, and must name a slice being emitted.
  const overrides = { outcome: new Map(), success: new Map(), title: new Map() };
  for (const key of Object.keys(overrides)) {
    for (const raw of many(context.flags, key)) {
      const match = /^([1-9]\d*)=([\s\S]*)$/.exec(String(raw));
      if (raw === true || !match || !Number.isSafeInteger(Number(match[1]))) fail("invalid_value", `--${key} with --all takes N=TEXT, N the slice it overrides`, { flag: `--${key}`, given: raw === true ? null : raw });
      const slice = Number(match[1]);
      if (!slices.includes(slice)) fail("slice_unknown", `--${key} ${slice}= names a slice --all does not emit (it emits ${slices.join(", ")})`, { plan: plan.name, slice, emitting: slices });
      if (!match[2].trim()) fail("invalid_value", `--${key} ${slice}= is empty`, { flag: `--${key}`, slice });
      if (key === "success") overrides.success.set(slice, [...(overrides.success.get(slice) || []), match[2].trim()]);
      else if (overrides[key].has(slice)) fail("invalid_value", `--${key} ${slice}= is given twice`, { flag: `--${key}`, slice });
      else overrides[key].set(slice, match[2].trim());
    }
  }
  const contracts = readSliceContracts(plan.text);
  if (contracts.problems.length) {
    fail("slice_contract_unreadable", `${plan.name}'s ### Acceptance criteria cannot be read as slice groups; no goal was created: `
      + contracts.problems.map((problem) => `line ${problem.line}: ${String(problem.text).trim()} (expected ${problem.expected})`).join("; "), {
      plan: plan.name, problems: contracts.problems,
    });
  }
  // A Constraint: line that claims nothing refuses here, before the first goal.
  sliceOwnedConstraints(context, plan, parsed, plan.text, slices[0]);
  const plans = slices.map((slice) => {
    const group = contracts.groups.get(slice);
    const outcome = overrides.outcome.get(slice) ?? group?.outcome ?? null;
    const success = overrides.success.get(slice) ?? group?.success ?? [];
    // A slice whose contract comes wholly from overrides still needs a title,
    // and one that cannot collide with its siblings': the plan's, numbered.
    const title = overrides.title.get(slice) ?? (group ? `${parsed.title}: ${group.label}` : `${parsed.title}: slice ${slice}`);
    const lacks = [...(group || overrides.outcome.has(slice) || overrides.success.has(slice) ? [] : ["group"]), ...(outcome ? [] : ["outcome"]), ...(success.length ? [] : ["success"])];
    return { slice, outcome, success, title, lacks };
  });
  const missing = plans.filter((item) => item.lacks.length).map(({ slice, lacks }) => ({ slice, lacks }));
  if (missing.length) {
    fail("slice_contract_missing", `${plan.name} states no contract for ${missing.map((item) => `slice ${item.slice} (${item.lacks.join(", ")})`).join("; ")}; write the groups or pass --outcome N= and --success N=`, { plan: plan.name, slices: missing });
  }
  if (newRelease !== null && String(newRelease).trim().length < 2) {
    fail("invalid_value", `${newFlag} names the ${batch ? "batch" : "release"} in at least two characters`, { flag: newFlag, given: newRelease });
  }
  const titles = new Map();
  for (const item of plans) {
    // The identifier each would mint, as goal start mints it; a collision with
    // a sibling or an existing goal is refused here, before the first goal.
    const key = mintId("GOAL", context.now, item.title);
    if (existsSync(paths.goal(context.workspace, key))) fail("duplicate_goal", `${key} already exists; give slice ${item.slice} a --title N=`, { goal_id: key, slice: item.slice });
    if (titles.has(key)) fail("invalid_value", `slices ${titles.get(key)} and ${item.slice} would both be titled "${item.title}"; give one --title N=`, { plan: plan.name, slices: [titles.get(key), item.slice] });
    titles.set(key, item.slice);
  }
  let existing = null;
  if (releaseFlag !== null) {
    const releaseId = resolveRelease(context, releaseFlag);
    const path = paths.release(context.workspace, releaseId);
    if (!existsSync(path)) fail("unknown_release", `no such release: ${releaseId}`, { release_id: releaseId });
    existing = readJson(path);
    if (existing.status !== "planned") fail("release_not_planned", `${releaseId} is ${existing.status}; membership is fixed once a release leaves planned`, { release_id: releaseId, status: existing.status });
  } else {
    // The id release create would mint, refused here before the first goal rather than after the last.
    mintUnusedId("REL", "release", context, idName(context.flags, String(newRelease)), listReleases(context.workspace));
  }
  const allWarnings = sliceListPostCloseWarnings(plans);
  if (context.dryRun) {
    return {
      ok: true, command: "plan emit", plan: plan.name, all: true, applied: false, dry_run: true,
      goals: plans.map(({ slice, title, outcome, success }) => ({ slice, goal_id: null, title, outcome, success })),
      release_id: existing?.id ?? null, order: [], changes: plans.map(({ slice }) => `+goal for slice ${slice}`),
      ...(allWarnings.length ? { warnings: allWarnings } : {}),
    };
  }
  readAutonomy(context.workspace);
  const passThrough = new Map([...context.flags].filter(([key]) => !["all", "release", "new-release", "new-batch", "slug", "outcome", "success", "title", "slice", "plan"].includes(key)));
  const emitted = [];
  const changes = [];
  try {
    for (const item of plans) {
      const flags = new Map(passThrough);
      flags.set("plan", [plan.name]);
      flags.set("slice", [String(item.slice)]);
      flags.set("outcome", [item.outcome]);
      flags.set("success", item.success);
      flags.set("title", [item.title]);
      const result = commands["plan emit"]({ ...context, flags, intent: `${context.intent} emit-all:${item.slice}` });
      emitted.push({
        slice: item.slice, goal_id: result.goal_id, work: result.created?.work || [], not_inherited: result.not_inherited,
        ...(result.constraints_not_inherited ? { constraints_not_inherited: result.constraints_not_inherited } : {}),
      });
      changes.push(...result.changes);
    }
    const goalIds = emitted.map((item) => item.goal_id);
    let releaseId;
    if (existing) {
      const added = commands["release add-goal"]({ ...context, flags: new Map([["release", [existing.id]], ["goal", goalIds]]), intent: `${context.intent} emit-all:release` });
      releaseId = existing.id;
      changes.push(...added.changes);
    } else {
      const slug = one(context.flags, "slug", null);
      const created = commands["release create"]({ ...context, flags: new Map([["name", [String(newRelease)]], ["goal", goalIds], ...(batch ? [["kind", ["batch"]]] : []), ...(slug && slug !== true ? [["slug", [slug]]] : [])]), intent: `${context.intent} emit-all:release` });
      releaseId = created.release_id;
      changes.push(...(created.changes || []));
    }
    // Each new slice starts after the one before it; the first new one also
    // after the highest earlier slice of this plan the release already holds.
    const edges = [];
    for (let index = 1; index < emitted.length; index += 1) edges.push({ goal: emitted[index].goal_id, after: emitted[index - 1].goal_id });
    if (existing) {
      const first = emitted[0];
      const held = ledger.slices.filter((entry) => entry.state === "emitted" && entry.slice < first.slice && existing.goal_ids.includes(entry.goal_id)).at(-1);
      if (held) edges.unshift({ goal: first.goal_id, after: held.goal_id });
    }
    for (const edge of edges) {
      const ordered = commands["release order"]({ ...context, flags: new Map([["release", [releaseId]], ["goal", [edge.goal]], ["after", [edge.after]]]), intent: `${context.intent} emit-all:order:${edge.goal}` });
      changes.push(...ordered.changes);
    }
    const document = readText(plan.path);
    return {
      ok: true, command: "plan emit", plan: plan.name, all: true, applied: true,
      goals: emitted, release_id: releaseId, order: edges.map((edge) => ({ goal_id: edge.goal, after: edge.after })), changes,
      ...planSlicesPendingFor(context.workspace, plan.name, document),
      ...(allWarnings.length ? { warnings: allWarnings } : {}),
    };
  } catch (error) {
    if (!(error instanceof ControllerError) || !emitted.length) throw error;
    // Said with what already happened: the goals emitted stay, and the plan records them.
    throw new ControllerError(error.code, `${error.message}; already emitted: ${emitted.map((item) => `slice ${item.slice} as ${item.goal_id}`).join(", ")}`, {
      ...error.details, emitted,
    });
  }
}

// governs: B-8430366d, B-4a8889fb, B-2ba3bf78, B-0d7e3c74, B-bdc25c97, B-ce723ee9, B-4ef1f502, B-8423aa75, B-0bb1f2bb, B-e8f8c220, B-09c5907e, B-68498174
define("plan emit", (context) => {
  if (bool(context.flags, "all")) return emitAllSlices(context);
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  const emitted = emitGoalFromPlan(context, plan, parsed, { convert: false });
  const changes = [...emitted.created.changes, `~plan ${plan.name} emit ${emitted.goalId}`];
  // Said out loud: this slice was handed less than the plan's callout names.
  // `reason` is only ever set on a dropped Resolves entry — Preserves and
  // Retires have exactly two behavior states, so "not active" always means
  // retired for them; a dropped defect can also mean the defect itself was
  // resolved while the behavior stayed active, and the line must say which.
  for (const item of emitted.dropped) {
    const why = item.reason === "resolved" ? "was resolved" : "is retired";
    changes.push(`!${item.callout} ${item.behavior_id} ${why} and was not inherited`);
  }
  for (const item of emitted.notInherited) changes.push(`!${item.callout} ${item.behavior_id} outside slice paths and was not inherited`);
  for (const item of emitted.constraintsNotInherited) changes.push(`!constraint "${item.constraint}" is owned by slice ${item.owned_by.join(", ")} and was not inherited`);
  if (!context.dryRun) {
    writeTextAtomic(plan.path, emitted.document);
    if (emitted.consumeGrant) deleteGrant(plan.path);
  }
  const warnings = postCloseCriteriaWarnings({
    text: plan.text,
    slice: emitted.slice ?? null,
    explicitSuccess: context.flags.has("success") ? many(context.flags, "success") : [],
  });
  return {
    ok: true, command: "plan emit", plan: plan.name, goal_id: emitted.goalId, goals: emitted.goals,
    applied: !context.dryRun, ...(context.dryRun ? { dry_run: true } : {}), changes, created: emitted.created,
    ...(emitted.dropped.length ? { dropped_callouts: emitted.dropped } : {}),
    not_inherited: emitted.notInherited,
    ...(emitted.constraintsNotInherited.length ? { constraints_not_inherited: emitted.constraintsNotInherited } : {}),
    ...(emitted.narrowing ? { narrowing: emitted.narrowing } : {}),
    slice: emitted.slice,
    ...planSlicesPendingFor(context.workspace, plan.name, emitted.document),
    ...(warnings.length ? { warnings } : {}),
    next: "emit the next slice, or `plan close` when the stream remainder is empty",
  };
});

/**
 * Record a person's decision about one slice of a stream plan in its slice
 * ledger: defer it with a reason, drop it with a reason, or undrop a dropped
 * slice back to deferred, recording who and when. Writes only the plan's
 * `> Slice N:` callout (backfilling the legacy reading first); no goal is
 * touched and no event appended. The reason is one line of at least
 * `SLICE_REASON_MINIMUM` characters.
 */
// governs: B-7c5aa89b, B-5e7c89e4
define("plan slice", (context) => {
  const plan = resolvePlanArgument(context);
  const verbs = ["defer", "drop", "undrop"].filter((verb) => context.flags.has(verb));
  if (!verbs.length) fail("missing_argument", "plan slice needs one of --defer N, --drop N or --undrop N", { flags: ["--defer", "--drop", "--undrop"] });
  if (verbs.length > 1) fail("invalid_value", `--${verbs.join(", --")} cannot be given together; plan slice records one decision`, { flags: verbs.map((verb) => `--${verb}`) });
  const verb = verbs[0];
  const slice = sliceNumberFlag(one(context.flags, verb), `--${verb}`);
  const given = one(context.flags, "reason", null);
  if (given === null || given === true) fail("missing_argument", "--reason is required: say why this slice is deferred, dropped or undropped", { flag: "--reason" });
  if (SLICE_LINE_CONTROL.test(String(given))) fail("invalid_value", "--reason is one line of text; it holds a line break or another control character", { flag: "--reason" });
  const reason = String(given).trim();
  // A reason ending in what reads as an undrop attribution would be read back
  // as one, leaving the reason the reader measures shorter than the one given.
  if (/\(undropped by .+ on \d{4}-\d{2}-\d{2}\)$/.test(reason)) {
    fail("invalid_value", "--reason may not end with an `(undropped by <who> on <date>)` attribution; the controller writes that itself", { flag: "--reason" });
  }
  if (reason.length < SLICE_REASON_MINIMUM) {
    fail("slice_reason_unjustified", `--reason must say why in at least ${SLICE_REASON_MINIMUM} characters; "${reason}" has ${reason.length}`, {
      given: reason, minimum: SLICE_REASON_MINIMUM,
    });
  }
  const parsed = parsePlan(plan.text);
  if (PLAN_TERMINAL.includes(parsed.status)) fail("plan_terminal", `${plan.name} is ${parsed.status}; its slices are settled`, { plan: plan.name, status: parsed.status });
  if (parsed.disposition) fail("plan_not_alive", `${plan.name} is ${parsed.disposition}; reopen it before deciding its slices`, { plan: plan.name, disposition: parsed.disposition });
  const ledger = planSliceLedger(context.workspace, plan.text, parsed);
  if (ledger.problems.length) refuseSliceLedger(plan.name, ledger.problems);
  const entry = ledger.slices.find((item) => item.slice === slice);
  if (!entry) fail("slice_unknown", `${plan.name} names no slice ${slice} in its Work rows or slice ledger`, { plan: plan.name, slice });
  if (entry.state === "emitted") fail("slice_emitted", `${plan.name} already emitted slice ${slice} as ${entry.goal_id}`, { plan: plan.name, slice, goal_id: entry.goal_id });
  if (verb === "undrop" && entry.state !== "dropped") fail("slice_not_dropped", `${plan.name} slice ${slice} is ${entry.state}, not dropped`, { plan: plan.name, slice, state: entry.state });
  if (verb !== "undrop" && entry.state === "dropped") fail("slice_dropped", `${plan.name} dropped slice ${slice}: ${entry.reason}; undrop it first`, { plan: plan.name, slice, reason: entry.reason });
  const state = verb === "drop" ? "dropped" : "deferred";
  const actor = verb === "undrop" ? context.actor : null;
  // The actor is written into the plan beside the reason, so it is held to
  // the same one-line rule: a line break would end the ledger line early.
  if (actor !== null && SLICE_LINE_CONTROL.test(String(actor))) {
    fail("invalid_value", "--actor is written into the slice line; it holds a line break or another control character", { flag: "--actor" });
  }
  const value = verb === "undrop"
    ? `deferred — ${reason} (undropped by ${actor} on ${String(context.now).slice(0, 10)})`
    : `${state} — ${reason}`;
  const replayed = entry.state === state && entry.reason === reason && verb !== "undrop";
  const document = replayed ? plan.text : withSliceLine(plan.text, parsed, slice, value);
  const applied = !replayed && !context.dryRun;
  if (applied) writeTextAtomic(plan.path, document);
  return {
    ok: true, command: "plan slice", plan: plan.name, slice, state, reason,
    ...(actor ? { undropped_by: actor } : {}),
    applied, ...(replayed ? { replayed: true } : {}), ...(context.dryRun ? { dry_run: true } : {}),
    changes: replayed ? [] : [`~plan ${plan.name} slice ${slice} -> ${state}`],
    ...planSlicesPendingFor(context.workspace, plan.name, document),
  };
});

// governs: B-0bb1f2bb
define("plan ready", (context) => {
  const approvedBy = humanApproval(context, "marking a plan ready to emit");
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  requireLiveDraftedPlan(plan, parsed);
  // Canonical, like sliceFromParsed's own outcome and like what goal start
  // stores: the snapshot a grant is matched and inherited from must not be
  // the one place holding the caller's raw bytes (CON-0009, SC-0003).
  const outcome = nfc(required(context.flags, "outcome"));
  const criteria = many(context.flags, "success");
  if (!criteria.length) fail("missing_argument", "plan ready needs --success");
  const sameSet = (left, right) => [...left].sort().join("\0") === [...right].sort().join("\0");
  const named = (flag, refusal) => many(context.flags, flag).map((given) => {
    const id = resolveBehavior(context, given);
    requireActiveBehavior(context.workspace, id, refusal);
    return id;
  });
  const preservesNamed = named("preserves", PRESERVE_REFUSAL);
  const retiresNamed = named("retires", RETIRE_REFUSAL);
  if (preservesNamed.length && !sameSet(preservesNamed, parsed.preserves)) {
    fail("grant_mismatch", "plan ready --preserves must name the plan's current Preserves callout", { plan: plan.name });
  }
  if (retiresNamed.length && !sameSet(retiresNamed, parsed.retires)) {
    fail("grant_mismatch", "plan ready --retires must name the plan's current Retires callout", { plan: plan.name });
  }
  const slice = {
    ...sliceFromParsed(parsed),
    outcome,
    criteria,
    scope_in: many(context.flags, "in"),
    scope_out: many(context.flags, "out"),
  };
  const grant = {
    schema_version: "1.0",
    plan: plan.name,
    approved_by: approvedBy,
    actor: context.actor,
    at: context.now,
    fingerprint: fingerprintSlice(slice),
    slice,
  };
  const existing = readGrant(plan.path);
  if (existing && existing.grant.fingerprint === grant.fingerprint) {
    return {
      ok: true, command: "plan ready", plan: plan.name, applied: false, replayed: true,
      fingerprint: grant.fingerprint, grant: grantPathFor(plan.path),
    };
  }
  if (!context.dryRun) writeGrant(plan.path, grant);
  return {
    ok: true, command: "plan ready", plan: plan.name, applied: !context.dryRun,
    fingerprint: grant.fingerprint, grant: grantPathFor(plan.path),
    changes: [`+grant ${grantPathFor(plan.path)}`],
  };
});

// governs: B-0bb1f2bb
define("plan unready", (context) => {
  const plan = resolvePlanArgument(context);
  const removed = context.dryRun ? Boolean(readGrant(plan.path)) : deleteGrant(plan.path);
  return {
    ok: true, command: "plan unready", plan: plan.name,
    applied: Boolean(removed) && !context.dryRun,
    replayed: !removed,
    changes: removed && !context.dryRun ? [`-grant ${grantPathFor(plan.path)}`] : [],
  };
});

/**
 * The predecessors a goal still waits on: every `after` of an order edge
 * naming it in a planned or ready release whose goal is not satisfied or
 * accepted, in `goal_ids` order. A predecessor whose goal.json cannot be read
 * makes the answer unreadable rather than eligible.
 */
// governs: B-306e825c
function orderedAfterUnfinished(workspace, releases, goalId) {
  const after = [];
  for (const release of releases) {
    if (release.unreadable) return { unreadable: true, after };
    if (!["planned", "ready"].includes(release.status)) continue;
    const position = new Map(release.goal_ids.map((id, index) => [id, index]));
    const edges = (release.order || []).filter((edge) => edge.goal === goalId)
      .sort((left, right) => (position.get(left.after) ?? Infinity) - (position.get(right.after) ?? Infinity));
    for (const edge of edges) {
      const path = paths.goal(workspace, edge.after);
      if (!existsSync(path)) return { unreadable: true, after };
      let status;
      try { status = readJson(path).status; } catch { return { unreadable: true, after }; }
      if (!["satisfied", "accepted"].includes(status) && !after.includes(edge.after)) after.push(edge.after);
    }
  }
  return { after };
}

// governs: B-306e825c
define("queue", (context) => {
  const exclusions = [];
  let incomplete = false;
  const goalsRoot = paths.goalsRoot(context.workspace);
  const plansRoot = paths.plansRoot(context.workspace);
  if (!existsSync(goalsRoot) || !existsSync(plansRoot)) {
    const missing = !existsSync(goalsRoot) ? relative(context.workspace, goalsRoot) : relative(context.workspace, plansRoot);
    return {
      ok: true, command: "queue", selected: null, empty: "portfolio_unreadable", incomplete: false,
      exclusions: [{ id: missing, reason: "unreadable" }], idea_refs: "local", writes: false,
    };
  }
  let goalIds = [];
  try { goalIds = listGoals(context.workspace); }
  catch {
    return {
      ok: true, command: "queue", selected: null, empty: "portfolio_unreadable", incomplete: false,
      exclusions: [{ id: relative(context.workspace, goalsRoot), reason: "unreadable" }], idea_refs: "local", writes: false,
    };
  }
  const releases = [];
  let releasesUnreadable = false;
  try {
    for (const id of listReleases(context.workspace)) {
      const record = readJson(paths.release(context.workspace, id));
      // A record outside the schema -- an order that is not an array of
      // edges, say -- cannot say what its members wait on, so its members are
      // unreadable rather than read as unordered.
      if (validateAgainst(context.processRoot, "release.schema.json", record, "release").length) {
        incomplete = true;
        record.unreadable = true;
      }
      releases.push(record);
    }
  } catch {
    // A release file that cannot be read or parsed (a merge-conflict marker,
    // say) hides which goals it orders, so no goal can be shown free of it.
    incomplete = true;
    releasesUnreadable = true;
  }
  const membership = new Map();
  for (const rel of releases) {
    for (const gid of rel.goal_ids || []) {
      const list = membership.get(gid) || [];
      list.push(rel);
      membership.set(gid, list);
    }
  }
  const runnable = [];
  for (const goalId of goalIds) {
    const goalPath = paths.goal(context.workspace, goalId);
    if (!existsSync(goalPath)) {
      incomplete = true;
      exclusions.push({ id: goalId, reason: "unreadable" });
      continue;
    }
    let goal;
    try { goal = readJson(goalPath); }
    catch {
      incomplete = true;
      exclusions.push({ id: goalId, reason: "unreadable" });
      continue;
    }
    const wait = queueWaiting(context, goalId);
    if (wait.unreadable) {
      incomplete = true;
      exclusions.push({ id: goalId, reason: "unreadable" });
      continue;
    }
    if (wait.waiting) {
      exclusions.push({ id: goalId, reason: wait.reason === "paused" ? "paused" : "waiting" });
      continue;
    }
    const before = releasesUnreadable ? { unreadable: true } : orderedAfterUnfinished(context.workspace, membership.get(goalId) || [], goalId);
    if (before.unreadable) {
      incomplete = true;
      exclusions.push({ id: goalId, reason: "unreadable" });
      continue;
    }
    if (before.after.length) {
      exclusions.push({ id: goalId, reason: "ordered_after", after: before.after });
      continue;
    }
    const pri = readTimePriority(goal.priority);
    runnable.push({
      kind: "goal",
      id: goalId,
      action: wait.next.action,
      priority: pri,
      created_at: goal.created_at || "",
    });
  }
  let planNames = [];
  try { planNames = planFiles(plansRoot); }
  catch {
    return {
      ok: true, command: "queue", selected: null, empty: "portfolio_unreadable", incomplete: false,
      exclusions: [{ id: relative(context.workspace, plansRoot), reason: "unreadable" }], idea_refs: "local", writes: false,
    };
  }
  const granted = [];
  for (const name of planNames) {
    const planPath = join(plansRoot, name);
    let parsed;
    try { parsed = parsePlan(readPlan(plansRoot, name)); }
    catch {
      incomplete = true;
      exclusions.push({ id: `${PLANS_DIR}/${name}`, reason: "unreadable" });
      continue;
    }
    if (PLAN_TERMINAL.includes(parsed.status) || parsed.disposition === "Parked" || parsed.disposition === "Dropped") {
      exclusions.push({ id: `${PLANS_DIR}/${name}`, reason: parsed.disposition === "Parked" ? "parked" : "not_drafted" });
      continue;
    }
    const live = readGrant(planPath);
    if (!live) {
      exclusions.push({ id: `${PLANS_DIR}/${name}`, reason: "no_grant" });
      continue;
    }
    const drafted = PLAN_SECTIONS.every((section) => parsed.sections[section.key].drafted);
    if (!drafted || parsed.status !== "Specifying") {
      exclusions.push({ id: `${PLANS_DIR}/${name}`, reason: "not_drafted" });
      continue;
    }
    const slice = {
      ...sliceFromParsed(parsed),
      outcome: live.grant.slice.outcome,
      criteria: live.grant.slice.criteria,
      scope_in: live.grant.slice.scope_in,
      scope_out: live.grant.slice.scope_out,
    };
    if (fingerprintSlice(slice) !== live.grant.fingerprint) {
      exclusions.push({ id: `${PLANS_DIR}/${name}`, reason: "no_grant" });
      continue;
    }
    /**
     * The fingerprint covers the plan's callout ids, which do not change when
     * a behavior one of them names is retired, or a defect it names resolved.
     * Emission refuses `grant_mismatch` in that case, so naming this plan as
     * the next runnable work would hand back a step that cannot run. A stale
     * promise is a stale grant here, reported the same way.
     */
    let stale;
    try {
      stale = droppedGrantPromises(live.grant, grantPromiseDrops(readPlan(plansRoot, name), parsed, context)).length > 0;
    } catch {
      stale = true;
    }
    if (stale) {
      exclusions.push({ id: `${PLANS_DIR}/${name}`, reason: "no_grant" });
      continue;
    }
    const pri = planEffectivePriority(parsed);
    granted.push({
      kind: "plan",
      id: `${PLANS_DIR}/${name}`,
      action: parsed.goals.length ? "emit" : "to-goal",
      priority: pri,
      created_at: parsed.created || "",
    });
  }
  void listIdeaIdsLocal(context.workspace);
  const candidates = [
    ...runnable.map((item) => ({ ...item, tier: 0 })),
    ...granted.map((item) => ({ ...item, tier: 1 })),
  ].sort((a, b) => a.tier - b.tier
    || a.priority.rank - b.priority.rank
    || String(a.created_at).localeCompare(String(b.created_at))
    || String(a.id).localeCompare(String(b.id)));
  const selected = candidates[0] || null;
  return {
    ok: true,
    command: "queue",
    selected: selected ? {
      kind: selected.kind,
      id: selected.id,
      action: selected.action,
      priority: selected.priority,
      reason: selected.kind === "goal" ? "runnable goal outranks granted plans" : "no runnable goal; granted plan",
    } : null,
    empty: selected ? null : "nothing_eligible",
    incomplete,
    exclusions,
    idea_refs: "local",
    writes: false,
  };
});

/**
 * Which of a defect plan's `> Resolves:` behaviors no emitted goal ever
 * claimed — read from each emitted goal's own stored `resolves`, unioned with
 * `origin.defect_behavior_id` when present (the same union
 * `from_defect_resolution` reads at `lib/audit.mjs:708-711`, so a
 * `--from-defect` goal counts as claiming its root even when `resolves` is
 * absent), not from anything the plan document itself tracks per slice. An
 * idea-rooted plan has no defects to claim, so this is always empty for one.
 */
// governs: B-4266ddc4
function unclaimedDefects(context, parsed) {
  if (!parsed.resolves.length) return [];
  const claimed = new Set();
  for (const goalId of parsed.goals) {
    const goalPath = paths.goal(context.workspace, goalId);
    if (!existsSync(goalPath)) continue;
    const goal = readJson(goalPath);
    for (const id of goal.resolves || []) claimed.add(id);
    if (goal.origin?.defect_behavior_id) claimed.add(goal.origin.defect_behavior_id);
  }
  return parsed.resolves.filter((id) => !claimed.has(id));
}

/**
 * Everything the remainder report needs from the catalog and from the plan's
 * emitted goals, read once. Three sets, because the report asks the same
 * emitted goals two different questions and asks the catalog a third:
 *
 * - `claimed` — the ids the goals actually claimed: captured with `behavior
 *   capture --goal`, amended with `behavior amend --goal`, or carried on the
 *   goal's own `retires` promise. The same three records `enforceBehaviorDelta`
 *   counts as a goal's statement about what changed, for the same reason —
 *   those are the acts that move the catalog. Preserving a behavior is not one
 *   of them: it says the rule survived, not that this goal did anything to it.
 *   Goal status is deliberately not filtered here. A behavior a goal
 *   established and something later retired was still claimed by that goal, and
 *   reporting it as outstanding work would be false.
 * - `constrained` — the ids a **live** goal carries as a behavior-linked
 *   constraint, which is what answers for a `> Preserves:` promise. `cancelled`
 *   and `migrated` are excluded, the same pair `lib/audit.mjs` treats as
 *   abandoned: a goal that will never close again demands no
 *   `constraint_evidence` and answers for nothing. `satisfied` and `accepted`
 *   are included, and are in fact the strongest answer there is — such a goal
 *   already passed `constraint_evidence` with current passing evidence for that
 *   behavior at its own close.
 * - `active` — the ids the catalog currently holds as active, so a promise to
 *   keep a rule that no longer exists is not read as a promise dropped.
 *
 * `readableBehaviors` skips a record that will not parse rather than throwing.
 * A broken catalog file must not turn this report into a refusal `plan close`
 * never had — it reports, it does not gate.
 */
// governs: B-0117a540, B-13c37aac
function planRemainderInputs(context, goalIds) {
  const goals = new Set(goalIds);
  const claimed = new Set();
  const constrained = new Set();
  const active = new Set();
  const records = new Map();
  for (const record of readableBehaviors(context.workspace).records) {
    records.set(record.id, record);
    if (record.status === "active") active.add(record.id);
    if (goals.has((record.source || {}).goal_id)) claimed.add(record.id);
    if ((record.amended_by || []).some((goalId) => goals.has(goalId))) claimed.add(record.id);
  }
  for (const goalId of goals) {
    const goalPath = paths.goal(context.workspace, goalId);
    if (!existsSync(goalPath)) continue;
    let goal;
    /**
     * Same rule as the catalog read above, on the other file this function
     * touches: a goal snapshot that will not parse is skipped, not thrown on.
     * `unclaimedDefects` beside it reads no goal at all on an idea-rooted plan,
     * so letting this one throw would turn a `plan close` that succeeded before
     * the report existed into a refusal the command never had — which is the
     * one thing an informational field must not do.
     */
    try {
      goal = readJson(goalPath);
    } catch {
      continue;
    }
    for (const id of goal.retires || []) {
      /**
       * A promise to retire is not a retirement. `enforceRetires` makes a
       * goal keep the promise before it can close; while the behavior is
       * still active the work has not happened, and counting the promise
       * would report the remainder as done on the strength of an intention.
       */
      if (records.get(id) && records.get(id).status !== "active") claimed.add(id);
    }
    if (["cancelled", "migrated"].includes(goal.status)) continue;
    for (const constraint of goal.constraints || []) {
      if (constraint.behavior_id) constrained.add(constraint.behavior_id);
    }
  }
  return { claimed, constrained, active };
}

/**
 * One question, asked of the whole plan at the moment it stops producing
 * goals: what did this plan promise that nothing answered for? Until now the
 * answer was never given — no emitted goal inherits a promise the plan wrote
 * and its own slice dropped, no predicate consults the plan after `plan
 * specify`, and `gdd next` names none of it.
 *
 * Three lists, because the three are answered differently and a reader who
 * gets one lump gets the wrong answer to two of them.
 *
 * From the `### Behavior delta` subsection, where an id is unanswered when no
 * emitted goal *claimed* it:
 *
 * - an id filed under a bucket that forecast a claim — Replace, Amend,
 *   Establish — carried a direction and was not acted on: an unkept forecast,
 *   which asks whether the plan was wrong or the work was missed;
 * - an id noted outside every bucket never carried a direction: deferred work,
 *   which asks only whether it is still worth doing.
 *
 * Each row names where it was found — the bucket, or the `#### ` heading it sat
 * under — so the reader does not go back to the document to tell the two apart.
 *
 * **Keep** is in neither of those two, claimed or not, per
 * `BEHAVIOR_DELTA_CLAIM_BUCKETS`. Keep forecasts that no goal touches the id,
 * so an unclaimed Keep id is the forecast holding; reading it as unkept
 * reports every forecast that held and hides the one that was broken. The
 * broken case is `goal close`'s `unforecast_amended` / `unforecast_retired`,
 * a step earlier and against the same delta.
 *
 * From the `> Preserves:` callout, where a behavior is unanswered when no live
 * emitted goal *carries it as a constraint*:
 *
 * - `dropped` — the plan bound the behavior with `--preserves` and nothing
 *   picked it up. `plan emit` copies the whole callout onto each slice by
 *   default, but `--preserves` on the emitting command is a per-slice override
 *   that *replaces* rather than adds, so every narrowing is a chance to drop a
 *   promise the plan made. When that happens the promise disappears whole: no
 *   goal carries the constraint, so `constraint_evidence` never demands
 *   evidence for it; if no goal's `--changed` paths overlap the behavior,
 *   `enforceBehaviorOverlap` never asks about it either; and nothing else looks
 *   at a plan's Preserves callout after specify time. This list is the only
 *   place that gap is said out loud.
 *
 * Membership is the test, not evidence: a goal carrying the constraint is
 * answering for the promise whatever its evidence says, since answering for it
 * is exactly what `constraint_evidence` will hold that goal to. A behavior
 * retired since the plan named it is not a dropped promise and is not
 * reported — a rule the catalog no longer carries as active cannot be kept or
 * broken, and naming it would send the reader after a behavior with nothing
 * left to preserve.
 *
 * Beside the three, `unreadable_behavior_delta` names every reason the parse
 * gave for being unsure — a bucket label that is not the house form, quoted by
 * line with the spelling to write instead; a bucket stranded below the heading
 * that ended the subsection; a fence or an HTML comment left open; a second
 * `### Behavior delta`; a construct inside a bucket there is no rule for. It is
 * not a fourth remainder — it is the caveat on the first two, saying where the
 * split above could not be made. An id misfiled from `unkept_forecast` into
 * `deferred_behavior_work` is a wrong answer stated confidently, and a reader
 * has no way to tell it from a right one; a lead refused by name and line is
 * one they can go and fix.
 *
 * **One parser decides all of this**, and it is `parseBehaviorDelta` — the same
 * read `goal close` measures its divergence against, given the same document.
 * The three lists are a second report off that one parse: `buckets` gives the
 * forecast ids and the bucket each sat in, `noted_not_forecast` and
 * `noted_under` give the ids no bucket claimed and the `#### ` heading each was
 * written under, and `unreadable` gives the field above. Nothing here reads a
 * bucket lead of its own. A second vocabulary for one subsection drifts, and a
 * plan whose lead one parser reads and the other does not gets `goal close` and
 * `plan close` disagreeing about the same line.
 *
 * Informational, like `unclaimedDefects` beside it and for the same reason: a
 * stream can close with acknowledged leftovers, and a plan's stated delta is a
 * forecast rather than a contract.
 */
// governs: B-0117a540, B-13c37aac
function planRemainder(context, parsed, text) {
  const delta = parseBehaviorDelta(text);
  /**
   * No `authored` test here, because the parse has already made it: a
   * subsection that is missing or still the stub comes back with four empty
   * buckets and nothing noted, so a plan that has not written its forecast
   * names nothing and reports nothing, which is the answer it had before.
   *
   * **Keep** is dropped here rather than filtered later, per
   * `BEHAVIOR_DELTA_CLAIM_BUCKETS`.
   */
  const forecast = BEHAVIOR_DELTA_CLAIM_BUCKETS.flatMap((name) => delta.buckets[name].ids
    .map((behaviorId) => ({ behavior_id: behaviorId, bucket: bucketTitle(name) })));
  const noted = delta.noted_not_forecast.map((behaviorId) => ({
    behavior_id: behaviorId,
    ...(delta.noted_under[behaviorId] ? { noted_under: delta.noted_under[behaviorId] } : {}),
  }));
  const unreadable = delta.unreadable;
  /**
   * One entry per behavior, not one per callout entry. `> Preserves:` is
   * written by `plan specify`, which binds a deduplicated set, so a repeat can
   * only come from a hand-edited callout — and this list answers a question
   * about a behavior ("was any goal asked to keep it?"), not about a line of
   * the document. Reporting the same id twice tells the reader nothing the
   * first row did not and implies two distinct promises were dropped. The two
   * delta lists are already keyed by id and de-duplicate for the same reason.
   */
  const promised = [...new Set(parsed.preserves)];
  const empty = { unkept: [], deferred: [], unreadable: [], dropped: [] };
  if (!forecast.length && !noted.length && !unreadable.length && !promised.length) return empty;
  const { claimed, constrained, active } = planRemainderInputs(context, parsed.goals);
  return {
    unkept: forecast.filter((row) => !claimed.has(row.behavior_id)),
    deferred: noted.filter((row) => !claimed.has(row.behavior_id)),
    /**
     * Reported whole, unfiltered by `claimed`: filtering would state which
     * answer the lead deserved, and not knowing that is the whole content of
     * the row. A lead naming no ids is still reported — that a lead could not
     * be read is itself the thing the reader has to act on.
     */
    unreadable,
    dropped: promised
      .filter((id) => active.has(id) && !constrained.has(id))
      .map((id) => ({ behavior_id: id })),
  };
}

// governs: B-4266ddc4, B-0117a540, B-13c37aac, B-303286ea
define("plan close", (context) => {
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  refuseDeadPlan(parsed, plan);
  if (!parsed.goals.length) {
    fail("plan_has_no_goals", `${plan.name} has not emitted a goal; drop it if the stream is abandoned`, { plan: plan.name });
  }
  const document = withStatus(plan.text, "Closed");
  const changes = [`~plan ${plan.name} status -> Closed`];
  const unresolvedDefects = unclaimedDefects(context, parsed);
  const remainder = planRemainder(context, parsed, plan.text);
  // A work row no emitted goal ever minted -- a stream closed before the
  // slice it named, or a row added after the last emit -- is reported the way
  // an unkept forecast is: a remainder somebody wrote down, not a gate.
  // A stamp is believed only when the id it names is a work item on one of
  // this plan's emitted goals: a row stamped by hand with an id no goal holds
  // is as unminted as a row never stamped.
  // The item must be the one conversion minted for that row: provenance
  // plan and the row's own title, on one of this plan's goals. A hand
  // stamp naming an item added by work add, or another row's item, is not.
  // One minted item answers for one row: id, title and capability must all
  // match, and an item already claimed by an earlier row (in document order)
  // is not available to a later one, so two rows sharing a title cannot
  // share a stamp.
  const minted = [];
  for (const goalId of parsed.goals) {
    try {
      for (const node of (readJson(paths.graph(context.workspace, goalId)).nodes || [])) {
        if (node.type === "work_item" && node.attributes?.provenance === "plan") {
          minted.push({ goalId, id: node.id, title: node.title, capability: node.attributes.capability, claimed: false });
        }
      }
    } catch { /* an unreadable emitted goal mints nothing a reader can see */ }
  }
  const mintedForRow = (item) => {
    const node = minted.find((entry) => !entry.claimed && entry.goalId === item.goal_id && entry.id === item.work_id && entry.title === item.title && entry.capability === item.capability);
    if (node) node.claimed = true;
    return Boolean(node);
  };
  const workList = parseWorkList(plan.text, { capabilities: Object.keys(CAPABILITY_ROLE) });
  // An unreadable list is said, not gated, the way the behavior delta is:
  // its problems are reported beside the remainder and its rows are not
  // judged minted or unminted, because the reader could not tell.
  const unminted = (workList.state === "unreadable" ? [] : workList.items)
    .filter((item) => !item.work_id || !mintedForRow(item))
    .map((item) => ({ line: item.line, title: item.title, capability: item.capability, ...(item.slice !== null ? { slice: item.slice } : {}) }));
  if (!context.dryRun) writeTextAtomic(plan.path, document);
  return {
    ok: true, command: "plan close", plan: plan.name, status: "Closed", goals: parsed.goals,
    applied: !context.dryRun, changes,
    ...(unresolvedDefects.length ? { unresolved_defects: unresolvedDefects } : {}),
    ...(unminted.length ? { unminted_work: unminted } : {}),
    ...(workList.problems.length ? { unreadable_work: workList.problems } : {}),
    ...(remainder.unkept.length ? { unkept_forecast: remainder.unkept } : {}),
    ...(remainder.deferred.length ? { deferred_behavior_work: remainder.deferred } : {}),
    ...(remainder.unreadable.length ? { unreadable_behavior_delta: remainder.unreadable } : {}),
    ...(remainder.dropped.length ? { dropped_promises: remainder.dropped } : {}),
  };
});

// governs: B-2ba3bf78, B-8ec9dfd4
define("plan drop", (context) => {
  const plan = resolvePlanArgument(context);
  const parsed = parsePlan(plan.text);
  if (PLAN_TERMINAL.includes(parsed.status)) {
    fail("plan_terminal", `${plan.name} is ${parsed.status}; a finished plan is not dropped`, { plan: plan.name, status: parsed.status });
  }
  const reason = String(required(context.flags, "reason"));
  let document = withMeta(plan.text, "Disposition", "Dropped");
  document = withMeta(document, "Dropped because", reason);
  const changes = [`~plan ${plan.name} disposition -> Dropped`];
  if (!context.dryRun) writeTextAtomic(plan.path, document);
  return { ok: true, command: "plan drop", plan: plan.name, disposition: "Dropped", reason, applied: !context.dryRun, changes };
});

// governs: B-f9ceb140
define("plan convert", renamedTo("plan to-goal"));

/**
 * The behavior ids a plan's `### Behavior delta` names inside the subsection
 * and inside no bucket — a `#### Follow-up` list, a bullet in the preamble.
 *
 * They forecast nothing, so no predicate reads this and no listing filter
 * turns on it; it is a row on the listing because a listing is where a person
 * looks for what a plan still has outstanding, and until now the parse
 * computed these ids and dropped them. Omitted when there are none, so an
 * ordinary plan's row is unchanged. An unreadable subsection still answers,
 * because the ids it names are as noted as any others.
 */
// governs: B-95c348cb
function notedNotForecast(text) {
  const noted = parseBehaviorDelta(text).noted_not_forecast;
  return noted.length ? { noted_not_forecast: noted } : {};
}

/**
 * The descriptions a plan detail screen names beside the identifiers this
 * response carries: the idea's and each goal's title and each preserved or
 * retired behavior's statement, read from their own records without
 * fetching. `--text` already resolves these through the reference catalog;
 * without them in the JSON the app's plan screen had only identifiers. A
 * plan names these by hand, so an identifier of no recognized form, a record
 * that cannot be read, or one with no description is left out, and the
 * screen keeps the identifier and says this response held no description.
 */
// governs: B-df19dd19
function planReferences(workspace, parsed) {
  const references = {};
  const add = (id, form, field, read) => {
    if (typeof id !== "string" || !form.test(id) || Object.hasOwn(references, id)) return;
    let value;
    try { value = read(id)?.[field]; }
    catch (error) {
      if (!(error instanceof ControllerError)) throw error;
      return;
    }
    if (typeof value === "string" && value.trim()) references[id] = { [field]: value };
  };
  add(parsed.idea, idPattern("IDEA"), "title", (id) => readIdea(workspace, id).idea);
  for (const id of parsed.goals || []) add(id, idPattern("GOAL"), "title", (goalId) => readJson(paths.goal(workspace, goalId)));
  for (const id of [...(parsed.preserves || []), ...(parsed.retires || [])]) add(id, BEHAVIOR_ID_PATTERN, "statement", (behaviorId) => readBehavior(workspace, behaviorId));
  return references;
}

// governs: B-0ccf1cbe, B-f9271694, B-303286ea, B-a5fb4bc7, B-c27a79f0
define("plans", (context) => {
  const explicitPlan = one(context.flags, "plan");
  if (explicitPlan && explicitPlan !== true) {
    const resolved = resolvePlanAt(context, String(explicitPlan));
    const parsed = parsePlan(resolved.text);
    return {
      ok: true,
      command: "plans",
      plan: resolved.name,
      ...notedNotForecast(resolved.text),
      title: parsed.title,
      status: parsed.status,
      idea: parsed.idea,
      resolves: parsed.resolves,
      goal: parsed.goal,
      goals: parsed.goals,
      disposition: parsed.disposition,
      preserves: parsed.preserves,
      retires: parsed.retires,
      priority: planEffectivePriority(parsed),
      approval: planApprovalState(parsed),
      work: workListReport(resolved.text),
      slices: planSlicesReport(context.workspace, resolved.name, resolved.text, parsed),
      drafted: PLAN_SECTIONS.filter((section) => parsed.sections[section.key].drafted).map((section) => section.key),
      // Full section bodies, for a plan detail screen's three-level tabs —
      // parsePlan already computes these; the list mapper above only ever
      // discards them.
      sections: Object.fromEntries(PLAN_SECTIONS.map((section) => [section.key, parsed.sections[section.key]])),
      // --text resolves these itself, through the reference catalog.
      ...(bool(context.flags, "json") || !bool(context.flags, "text") ? { references: planReferences(context.workspace, parsed) } : {}),
    };
  }
  const root = paths.plansRoot(context.workspace);
  const includeHistory = bool(context.flags, "history");
  const plans = planFiles(root).map((file) => {
    const name = `${PLANS_DIR}/${file}`;
    try {
      const text = readPlan(root, file);
      const parsed = parsePlan(text);
      return {
        plan: name, title: parsed.title, status: parsed.status,
        ...notedNotForecast(text),
        idea: parsed.idea, resolves: parsed.resolves, goal: parsed.goal, goals: parsed.goals,
        disposition: parsed.disposition,
        preserves: parsed.preserves, retires: parsed.retires,
        priority: planEffectivePriority(parsed),
        approval: planApprovalState(parsed),
        work: workListReport(text),
        slices: planSlicesReport(context.workspace, name, text, parsed),
        drafted: PLAN_SECTIONS.filter((section) => parsed.sections[section.key].drafted).map((section) => section.key),
      };
    } catch (error) {
      // A stray markdown file in the folder is reported, not fatal to the list.
      return { plan: name, error: error.code || "unreadable_plan", message: error.message };
    }
  }).filter((row) => includeHistory || inFlightPlan(row));
  return { ok: true, command: "plans", plans, ...historyEcho(context.flags) };
});

// governs: B-6e6d5166
function inFlightPlan(row) {
  // `not_a_plan` means the file opened fine and definitively is not a plan
  // document -- the same reading `defectClaims` gives it when it keeps such a
  // file off `unreadable_plans`. Listing one as a plan with no status is not
  // an in-flight plan by any reading of the wording. Every OTHER error stays,
  // because a plan that cannot be parsed must not vanish from the listing.
  if (row.error) return row.error !== "not_a_plan";
  if (row.disposition === "Dropped") return false;
  return !PLAN_TERMINAL.includes(row.status);
}

