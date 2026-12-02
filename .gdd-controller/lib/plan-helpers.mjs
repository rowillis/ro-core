// Process designer: Rodney Willis
// Pure plan-drift, slice-reminder, and plan-divergence helpers shared across
// goal close, preflight, status, and plan workflows.
import { ControllerError, fail, mintId, readText, withinRoot } from "./core.mjs";
import { readBehavior } from "./audit.mjs";
import { fingerprintSlice, sliceFromParsed } from "./grant.mjs";
import { readIdea } from "./ideastore.mjs";
import { behaviorsAmendedBy, behaviorsEstablishedBy } from "./close-gates.mjs";
import { goalPlanSlices } from "./goal-snapshot.mjs";
import { listOutcomeIds, loadCatalogRecord } from "./outcomes.mjs";
import {
  BEHAVIOR_DELTA_HEADING, PLAN_SECTIONS, PLAN_STATUSES, fsErrorCode, joinIds, locatePlan,
  parseBehaviorDelta, parseOutcomeDelta, parsePlan, planApprovalDigest, readSliceContracts, resolvePlanAt,
  withMeta, withoutMeta,
} from "./plans.mjs";

/** Whether a parsed plan document is rooted at defects rather than an idea. */
// governs: B-519b4faf
export function planIsDefectRooted(parsed) {
  return Boolean(parsed.resolves && parsed.resolves.length);
}

/** The heading this parsed plan actually uses for one of the three sections. */
// governs: B-519b4faf, B-cb5aaf7e
export function sectionHeadingFor(section, parsed) {
  return planIsDefectRooted(parsed) ? section.alias : section.title;
}

/** What `goal close` and `goal accept` add: the reminder sentence and the plan's element. */
// governs: B-9027953f
export function attachPlanSliceReminder(result, workspace, goal) {
  const found = goalPlanSlices(workspace, goal);
  if (!found) return result;
  if (found.unreadable) { result.plan_slices_unreadable = [found.unreadable]; return result; }
  result.reminder = found.reminder;
  result.plan_slices_pending = [found.summary];
  if (typeof result.render === "string") result.render = `${result.render.replace(/\n?$/, "\n")}${found.reminder}\n`;
  return result;
}

/**
 * Whether a goal's origin plan still reads as it did when the goal started:
 * `{ plan_changed_after_emission }` when its section digest differs,
 * `{ plan_unavailable }` when the plan cannot be compared (gone, not a plan, or
 * lacking a section heading), and nothing when it matches or the goal recorded
 * no digest. A report only: what the plan's reader refuses is said here, never
 * thrown, while an error carrying no refusal code is a controller bug.
 */
// governs: B-cb23d5ef
export function planDriftReport(context, goal) {
  const { plan, plan_digest: emitted } = goal?.origin || {};
  if (!plan || !emitted) return {};
  const { root, found } = locatePlan(context, plan);
  if (!found) return { plan_unavailable: { plan, reason: "plan_missing" } };
  if (!withinRoot(root, found)) return { plan_unavailable: { plan, reason: "plan_outside_root" } };
  try {
    const parsed = parsePlan(readText(found));
    const missing = PLAN_SECTIONS.filter((section) => !parsed.sections[section.key].present).map((section) => sectionHeadingFor(section, parsed));
    if (missing.length) return { plan_unavailable: { plan, reason: "section_missing", missing } };
    const current = planApprovalDigest(parsed);
    return current === emitted ? {} : { plan_changed_after_emission: { plan, emitted_digest: emitted, current_digest: current } };
  } catch (error) {
    const code = error.code || fsErrorCode(error);
    if (!code) throw error;
    return { plan_unavailable: { plan, reason: code } };
  }
}

/** The four directions a goal's outcome can differ from its plan's forecast. */
// governs: B-918607a4
export const DIVERGENCE_DIRECTIONS = [
  "unforecast_established", "unforecast_amended", "unforecast_retired", "forecast_unmet",
];

/**
 * The behavior delta the goal's originating plan forecast, or null when
 * there is nothing to measure the goal against.
 *
 * A plan is a default, not a gate, so every way of having no forecast reads
 * the same and refuses nothing: a goal with no `origin.plan` at all (`goal
 * start`, `idea to-goal`), a plan that no longer resolves under `.gdd/plans`,
 * a document that no longer parses as a plan, one with no `### Behavior
 * delta` subsection, and one whose subsection is still the template stub. A
 * plan that never stated a forecast is not a plan the goal broke a promise to.
 *
 * A subsection the parser could not read is a different thing, and it is the
 * one exception: `confident: false` means the document's block structure is
 * not what it appears to be — an unterminated fence or comment can hide the
 * whole subsection, which reads here exactly like a plan that never wrote one.
 * "It looks absent" and "I cannot tell" are opposite claims, so an unsure
 * parse produces a forecast (of nothing) rather than no forecast at all, and
 * `planDivergence` measures the goal against it.
 *
 * A read that fails for a reason other than the document itself — the file
 * exists and the read throws — is not caught here. That is a broken
 * workspace, and closing a goal on top of it silently would be worse than
 * refusing.
 */
// governs: B-855d337b
export function planForecast(context, goal) {
  const requested = goal.origin?.plan;
  if (!requested || requested === true) return null;
  let resolved;
  let parsed;
  try {
    resolved = resolvePlanAt(context, String(requested));
    parsed = parsePlan(resolved.text);
  } catch (error) {
    if (error instanceof ControllerError) return null;
    throw error;
  }
  const delta = parseBehaviorDelta(resolved.text);
  if (!delta.authored && delta.confident) return null;
  return { plan: resolved.name, parsed, delta };
}

/**
 * What the goal actually did to the catalog, against what its plan said it
 * would, as a set difference in both directions:
 *
 * - `unforecast_established` — captured under this goal, not named in Establish
 * - `unforecast_amended` — amended under this goal, not named under Amend, and
 *   not established by this goal either
 * - `unforecast_retired` — retired by this goal, not named under Replace
 * - `forecast_unmet` — named under Amend or Replace for this goal, untouched
 *
 * Establish is read four ways, because a forecast of nothing, a forecast that
 * cannot name what it predicts, and a bucket the parser could not read at all
 * are three different claims:
 *
 * - A bucket the parser is **not confident it read** (`delta.confident` false:
 *   an unterminated fence or HTML comment, or a construct inside a bucket the
 *   segmenter has no rule for) has forecast **zero**, exactly as an explicit
 *   `_None._` has. Markdown always has one more spelling, so the parser cannot
 *   be made complete; it can be made safe. Every hole found in it so far read
 *   an unreadable bucket as loose prose, which forgave every capture with
 *   nothing on the event — the vacuous forecast this goal's own constraint
 *   forbids. Reading it as zero puts the cost in the visible direction
 *   instead: one `--deviation` line from the closing agent, naming the
 *   captures, and a plan that is one edit away from being read confidently.
 *
 *   **An unreadable forecast is itself a difference to state**, whether or not
 *   any of the four directions came back non-empty. Zero for Establish only
 *   charges a goal that captured something; a goal that captured nothing paid
 *   nothing, and the other three directions went on being measured against a
 *   document the parser had just said it could not settle — an empty Amend
 *   bucket the parse never saw reads exactly like a plan that promised
 *   nothing, and the promise disappeared with no refusal and no record. So an
 *   unsure parse refuses on its own, and `unreadable` rides the close event
 *   beside the deviation line.
 *
 * - A bucket carrying an entry written in prose is loose, and every capture
 *   counts as forecast. Its entries describe behaviors whose ids cannot exist
 *   until the code lands, so a plan that wrote one as a sentence has forecast
 *   a capture it could not name. Prose is prose wherever it is written — a
 *   bullet, a paragraph, or the bucket's own lead-in line — and two spellings
 *   of one forecast cannot give opposite answers.
 * - A bucket that forecasts nothing — `_None._`, `None`, a bare dash, or no
 *   entries at all — has forecast zero, and any capture is unforecast.
 *   Forecasting nothing and then establishing something is precisely the
 *   divergence worth surfacing, and reading the house form for an empty list
 *   as an unnamed sentence forgave every capture instead.
 * - A bucket naming ids and nothing else is measured against those ids.
 *
 * The amend direction inherits that reasoning for the same reason: a goal that
 * captures a behavior and then sharpens its wording — the ordinary shape when
 * a reviewer asks for a better sentence — amended an id the plan could not
 * have named under Amend, because it did not exist when the plan was written.
 * Charging it there demands a deviation line that says no more than "I
 * reworded my own new sentence", which is the filler the mechanism exists to
 * keep out. Amend measures what the goal did to the catalog it inherited, so
 * an id this goal established drops out of it — the same precedent `goal
 * close` already holds in `enforceBehaviorOverlap`, where a behavior the
 * closing goal established is addressed rather than owed. A behavior the goal
 * did not establish still counts, whether the plan named it or not.
 *
 * `forecast_unmet` is the one direction that has to know which slice of the
 * plan is this goal's, and an entry says so itself when it names a goal the
 * plan produced or the goal now closing: that entry belongs to the goals it
 * names and to no others, whatever the goal was bound to. Naming the owner is what makes the direction work for
 * Amend on a stream at all — an amendment binds to nothing (`--retires` and
 * `--preserves` are Replace and Keep), so without an owner an Amend entry is
 * outside every slice and the plan can never be held to it.
 *
 * An entry naming no goal falls back to binding: a stream plan's Amend and
 * Replace lists span every goal it emits, so reading the whole list against
 * one slice would accuse each goal of failing to do the other goals' work;
 * there, the slice is what the goal was actually bound to — `--retires`, and
 * `--preserves` as a constraint. Only a plan that will never produce a second
 * goal is one goal's whole slice, and `Status: Converted` is the only thing
 * that says so: `plan to-goal` is the 1:1 door, it is the only writer of that
 * status, and `plan emit` refuses a plan already carrying it. A stream plan
 * sits at `Specifying` between emits and ends at `Closed`, and a plan a goal
 * was started against directly with `goal start --from-plan` — which never
 * writes the `> Goals:` callout at all — can still emit more slices later.
 * Counting the goals on that callout instead read a stream plan as 1:1 in the
 * window between its first and second emit, and charged that first goal with
 * every unassigned entry in the subsection, including the ones belonging to
 * slices not yet emitted.
 */
// governs: B-75257aab, B-87541d3f, B-855d337b, B-918607a4, B-39e04aee
export function planDivergence(context, tx) {
  const forecast = planForecast(context, tx.goal);
  if (!forecast) return null;
  const { establish, amend, replace } = forecast.delta.buckets;
  // A forecast the parser is not confident it read is a forecast of zero, not
  // a forecast of whatever its rules happened to produce from a document whose
  // block structure it could not settle.
  const unreadable = forecast.delta.confident ? [] : forecast.delta.unreadable;
  const establishIds = unreadable.length ? [] : establish.ids;
  const establishLoose = unreadable.length ? 0 : establish.unnamed;
  // Zeroing Establish is not the whole cost of an unreadable forecast, because
  // three of the four directions are measured against ids the parser has just
  // said it could not settle -- and a document that hid a bucket yields an
  // empty one, which reads exactly like a plan that promised nothing. A goal
  // that captured nothing was then charged for nothing at all: an unterminated
  // fence above an Amend bucket swallowed the promise, `forecast_unmet` came
  // back empty, and the close recorded no divergence and no reason. So the
  // unreadable forecast is itself the difference to state. It costs the same
  // one `--deviation` line, and it puts the reasons on the close event where
  // the next reader of the plan finds them.
  const stated = unreadable.length > 0;
  const captured = behaviorsEstablishedBy(context, tx.goalId);
  const amended = behaviorsAmendedBy(context, tx.goalId);
  const retired = tx.goal.retires || [];
  const mine = forecastSliceOf(forecast, tx.goal, tx.goalId);
  const sets = {
    unforecast_established: establishLoose
      ? []
      : captured.filter((id) => !establishIds.includes(id)).sort(),
    unforecast_amended: amended
      .filter((id) => !captured.includes(id) && !amend.ids.includes(id))
      .sort(),
    unforecast_retired: retired.filter((id) => !replace.ids.includes(id)).sort(),
    forecast_unmet: [...new Set([...amend.ids, ...replace.ids])]
      .filter(mine)
      .filter((id) => !amended.includes(id) && !retired.includes(id))
      .sort(),
  };
  return {
    plan: forecast.plan,
    unreadable,
    // Named in the subsection, claimed by no bucket, and therefore in none of
    // the four directions: a `#### Follow-up` list and a preamble bullet name
    // no direction, so they promise nothing and this changes no verdict. It
    // rides along because the alternative is what it replaced -- the parser
    // computing these ids and discarding them, so an author who wrote deferred
    // behavior work where they would naturally write it got silence from every
    // command. Reporting at `plan close` which of a plan's ids no emitted goal
    // acted on is the larger answer and is its own goal; this is only the stop
    // to the loss.
    noted_not_forecast: forecast.delta.noted_not_forecast || [],
    diverged: stated || DIVERGENCE_DIRECTIONS.some((direction) => sets[direction].length),
    ...sets,
  };
}

/**
 * Whether an Amend or Replace entry of the forecast is this goal's slice to
 * meet, as a predicate over behavior ids. `planDivergence` reads
 * `forecast_unmet` through it and `governingBuckets` reads Amend through it,
 * so the pane and the close never disagree about whose entry it is.
 */
// governs: B-87541d3f
export function forecastSliceOf(forecast, goal, goalId) {
  const { amend, replace } = forecast.delta.buckets;
  // Converted alongside more than one goal is a hand-edited document rather
  // than anything the commands can produce, and reading it as 1:1 would charge
  // each of those goals with the others' entries; the scoped reading is the
  // one that cannot manufacture a refusal, so it wins the contradiction.
  const wholeList = forecast.parsed.status === "Converted" && forecast.parsed.goals.length <= 1;
  const bound = new Set([
    ...(goal.retires || []),
    ...(goal.constraints || []).map((item) => item.behavior_id).filter(Boolean),
  ]);
  // An entry's own goal ids decide whose slice it is; only an unassigned one
  // falls back to what the goal was bound to, and only on a plan that can
  // still produce a slice this goal is not.
  //
  // A goal-id-shaped token is an assignment only when it names a goal that
  // could own the entry: one this plan produced, or the goal now closing
  // against it — `goal start --from-plan` never writes the `> Goals:`
  // callout, so a plan naming its own starter is the only record that exists.
  // Everything else that looks like a goal id is prose: a fragment of a real
  // id, or a passing mention of some other goal ("stale since
  // GOAL-2026-08-something-else landed"). Reading those as owners disowned
  // the entry for every goal that could have met it, and `forecast_unmet`
  // then silently never fired for it — the quiet direction, a false pass.
  const named = new Set([...(forecast.parsed.goals || []), goalId]);
  const owners = (id) => [...(amend.owners[id] || []), ...(replace.owners[id] || [])]
    .filter((owner) => named.has(owner));
  return (id) => {
    const assigned = owners(id);
    if (assigned.length) return assigned.includes(goalId);
    return wholeList ? true : bound.has(id);
  };
}

/**
 * Each governing row with the bucket the goal's plan forecast for its
 * behavior: `keep`, `replace`, `amend`, `establish`, or null. Plan
 * vocabulary, beside `disposition`'s close-gate vocabulary, because the two
 * answer different questions — a Keep the goal has not evidenced yet is
 * `keep` and `undisposed` at once — so the bucket is never read off the
 * disposition.
 *
 * First match wins: the goal's `--retires` promise gives `replace`, its
 * `--preserves` promise `keep`, a Replace or Amend entry that is this goal's
 * slice `replace` or `amend`, an Establish entry `establish`, and a Keep entry
 * `keep` — the plan-wide Keep a goal has not bound with `--preserves`. A goal
 * with no plan forecast, and one whose `### Behavior delta` the parser could
 * not read confidently, get null on every row and refuse nothing: this is a
 * read.
 */
// governs: B-b5e5245c
export function governingBuckets(context, goal, rows) {
  const forecast = planForecast(context, goal);
  if (!forecast?.delta.confident) return rows.map((row) => ({ ...row, bucket: null }));
  const { keep, replace, amend, establish } = forecast.delta.buckets;
  const mine = forecastSliceOf(forecast, goal, goal.id);
  const retired = new Set(goal.retires || []);
  const preserved = new Set((goal.constraints || []).map((item) => item.behavior_id).filter(Boolean));
  const bucket = (id) => {
    if (retired.has(id)) return "replace";
    if (preserved.has(id)) return "keep";
    if (replace.ids.includes(id) && mine(id)) return "replace";
    if (amend.ids.includes(id) && mine(id)) return "amend";
    if (establish.ids.includes(id)) return "establish";
    if (keep.ids.includes(id)) return "keep";
    return null;
  };
  return rows.map((row) => ({ ...row, bucket: bucket(row.behavior_id) }));
}

/**
 * The plan and the non-empty directions, for the refusal and for the event —
 * and, when the forecast could not be read, what the parser was unsure about,
 * so the closing agent's `--deviation` line is written against a stated reason
 * rather than against a refusal it cannot account for. `noted_not_forecast`
 * rides beside them when the subsection named behavior ids that no bucket
 * claimed: not a direction, not a reason, and not part of the refusal — just
 * the ids, in front of the reader the refusal and the event already have.
 */
// governs: B-2a5b5e7a, B-95c348cb, B-eeb1f9f4
export function divergencePayload(divergence) {
  return {
    plan: divergence.plan,
    ...(divergence.unreadable.length ? { unreadable: divergence.unreadable } : {}),
    // A record, never a reason: it is not in `diverged`, so it manufactures no
    // refusal and answers none. It is here because the refusal and the event
    // are where a reader of this plan already looks.
    ...(divergence.noted_not_forecast.length
      ? { noted_not_forecast: divergence.noted_not_forecast }
      : {}),
    ...Object.fromEntries(DIVERGENCE_DIRECTIONS
      .filter((direction) => divergence[direction].length)
      .map((direction) => [direction, divergence[direction]])),
    ...(divergence.outcome_unreadable?.length ? { outcome_unreadable: divergence.outcome_unreadable } : {}),
    ...(divergence.outcome_forecast_unmet?.length ? { outcome_forecast_unmet: divergence.outcome_forecast_unmet } : {}),
  };
}

/**
 * The one outcome direction a close measures (plan §1.5): a Change entry in
 * the originating plan's `### Outcome delta` is a forecast that this goal
 * rewords that outcome, which happens through `outcome amend --goal <this
 * goal>` once the code lands. A Change outcome the goal names whose record
 * carries no `amended_by` naming the goal is `outcome_forecast_unmet`. Deliver
 * is not measured -- delivering is what the goal's criteria prove -- and a
 * Change outcome a stream slice narrowed away with `--outcome-id` is not this
 * goal's to meet. A delta the reader can no longer read is itself the
 * difference to state (`outcome_unreadable`), as for the Behavior delta; a
 * goal with no plan root, a plan that no longer resolves, and a stub delta
 * measure nothing. Returns null when there is nothing to measure.
 */
// governs: B-99db7035
export function outcomeDivergence(context, tx) {
  const requested = tx.goal.origin?.plan;
  if (!requested || requested === true) return null;
  let resolved;
  try {
    resolved = resolvePlanAt(context, String(requested));
  } catch (error) {
    if (error instanceof ControllerError) return null;
    throw error;
  }
  const delta = parseOutcomeDelta(resolved.text);
  if (delta.state === "stub") return null;
  if (delta.state === "unreadable") return { plan: resolved.name, outcome_unreadable: delta.problems, outcome_forecast_unmet: [] };
  const named = new Set(tx.goal.outcomes || []);
  const unmet = [];
  for (const fragment of delta.change) {
    const matches = listOutcomeIds(context.workspace).filter((id) => id.startsWith(fragment));
    // A fragment that no longer names exactly one outcome cannot have been met.
    if (matches.length !== 1) {
      unmet.push(fragment);
      continue;
    }
    const [outcomeId] = matches;
    if (!named.has(outcomeId)) continue;
    const record = loadCatalogRecord(context, "outcome", outcomeId);
    if (!(record.amended_by || []).includes(tx.goalId)) unmet.push(outcomeId);
  }
  return { plan: resolved.name, outcome_unreadable: [], outcome_forecast_unmet: [...new Set(unmet)].sort() };
}

/**
 * The Behavior delta's divergence with the Outcome delta's folded in, so one
 * `plan_divergence_unstated` refusal and one `plan_divergence` record answer
 * for both subsections of the plan, and one `--deviation` states either.
 */
// governs: B-99db7035
export function withOutcomeDivergence(behavior, outcome) {
  if (!outcome) return behavior;
  const outcomeDiverged = outcome.outcome_unreadable.length > 0 || outcome.outcome_forecast_unmet.length > 0;
  const base = behavior || {
    plan: outcome.plan, unreadable: [], noted_not_forecast: [], diverged: false,
    ...Object.fromEntries(DIVERGENCE_DIRECTIONS.map((direction) => [direction, []])),
  };
  return {
    ...base,
    outcome_unreadable: outcome.outcome_unreadable,
    outcome_forecast_unmet: outcome.outcome_forecast_unmet,
    diverged: base.diverged || outcomeDiverged,
  };
}

// governs: none
export function enforcePlanDivergence(context, tx, deviations) {
  const divergence = withOutcomeDivergence(planDivergence(context, tx), outcomeDivergence(context, tx));
  if (divergence && divergence.diverged && !deviations.length) {
    // Two refusals, because they ask for different sentences: one says the
    // goal did something the forecast did not predict, the other says the
    // forecast could not be read at all and names what stopped it.
    const behaviorDiverged = divergence.unreadable.length > 0 || DIVERGENCE_DIRECTIONS.some((direction) => divergence[direction].length);
    const unread = !behaviorDiverged ? null : divergence.unreadable.length
      ? `${divergence.plan}'s ${BEHAVIOR_DELTA_HEADING} could not be read with confidence (${divergence.unreadable.join("; ")}), so it forecast nothing`
      : `${tx.goalId} did not do what ${divergence.plan}'s ${BEHAVIOR_DELTA_HEADING} forecast`;
    const outcomeUnread = divergence.outcome_unreadable?.length
      ? `${divergence.plan}'s Outcome delta could not be read with confidence (${divergence.outcome_unreadable.join("; ")})`
      : divergence.outcome_forecast_unmet?.length
        ? `${divergence.plan}'s Outcome delta forecast that ${tx.goalId} changes ${divergence.outcome_forecast_unmet.join(", ")}, and no outcome amend --goal ${tx.goalId} reworded ${divergence.outcome_forecast_unmet.length === 1 ? "it" : "them"}`
        : null;
    fail("plan_divergence_unstated", `${[unread, outcomeUnread].filter(Boolean).join("; and ")}; state each difference with --deviation "<why>"`, {
      goal_id: tx.goalId, ...divergencePayload(divergence),
    });
  }
  return divergence;
}

/**
 * Goals, ideas, and releases are the three things two branches can create at the
 * same moment, so their identifiers are minted from the month and a name rather
 * than counted; see `mintId`. Everything inside a goal is still counted, because
 * a goal has one writer at a time and its counters live in its own graph.
 *
 * A collision here is a real one — the same name in the same month — and it is
 * refused rather than sidestepped with a suffix. An identifier appears in commit
 * messages, branch names, and evidence records the moment it is minted, so it
 * has to be settled before it is used and never moved afterwards; the fix for a
 * collision is to say which of the two this is, not to renumber either.
 */
// governs: B-b42083b5
export function mintUnusedId(prefix, kind, context, name, taken) {
  const id = mintId(prefix, context.now, name);
  if (taken.includes(id)) {
    fail(`duplicate_${kind}`, `${id} already exists; name this one differently`, { [`${kind}_id`]: id });
  }
  return id;
}

/** The goal's success criteria a claim may name: every one not superseded or rejected. */
// governs: B-a6ef3ecd, B-0ae2e821
export function liveCriteria(tx) {
  return tx.nodesOfType("success_criterion").filter((item) => !["superseded", "rejected"].includes(item.status))
    .map((item) => ({ id: item.id, statement: item.title }));
}

/**
 * An idea's `plan_ids` or `goal_ids`, which the controller only ever writes
 * as an array. Anything else -- absent, null, a string, an object -- is a
 * corrupted or hand-edited record and refuses `unreadable_state` naming the
 * idea and the field, before any use could throw or misread it.
 */
// governs: B-ed7470ab
export function requireIdeaList(idea, ideaId, field) {
  const value = idea[field];
  if (!Array.isArray(value)) {
    fail("unreadable_state", `${ideaId} has a ${field} that is not a list`, { idea_id: ideaId, field });
  }
  return value;
}

/**
 * A live, fully-drafted plan: not Converted/Closed/dispositioned, and every
 * section actually written. The one definition every `--from-plan` caller
 * shares — `goal start`'s direct path and the plan-funnel alike — rather than
 * two copies that could drift.
 */
// governs: B-c724cbb5
export function requireLiveDraftedPlan(plan, parsed) {
  refuseDeadPlan(parsed, plan);
  requireDraftedSections(plan, parsed);
}

/**
 * Every one of the three sections actually written: the half of
 * requireLiveDraftedPlan that plan approve shares, since a Converted plan is
 * dead to conversion but its sections are still the text a person approves.
 */
// governs: B-c724cbb5, B-56dc0ff0
export function requireDraftedSections(plan, parsed) {
  for (const section of PLAN_SECTIONS) {
    if (!parsed.sections[section.key].drafted) {
      const heading = sectionHeadingFor(section, parsed);
      fail("plan_not_drafted", `${plan.name} has no ${heading} section yet`, { plan: plan.name, section: heading });
    }
  }
}

/**
 * A plan document may carry an Idea root or a Resolves root, never both.
 * Checked on `plan specify` (before a malformed document is let through to
 * Specifying), on `emitGoalFromPlan` (`plan emit` and `plan to-goal`, which
 * build a goal from the root), and on `goal start`'s own `--from-plan`
 * branch (also building a goal from the root, directly or via `idea to-goal`
 * delegating there) — never inside `parsePlan` itself: a refusal there would
 * also fire inside `plan drop` and `plan close`, leaving a malformed document
 * with no command left that could retire it.
 */
// governs: B-2ba3bf78
export function requireSingleRoot(plan, parsed) {
  if (parsed.idea && parsed.resolves.length) {
    fail("both_roots_given", `${plan.name} carries both an Idea and a Resolves root; fix the document before continuing`, {
      plan: plan.name, idea_id: parsed.idea, behavior_ids: parsed.resolves,
    });
  }
}

/**
 * A plan that can no longer produce a goal or take new content: Converted,
 * Closed, or retired (refuseRetiredPlan). Closed belongs here and not in
 * refuseRetiredPlan, because a person can still approve a Closed stream plan
 * (plan approve) so the goals it already emitted can take an autonomous grant.
 */
// governs: B-56dc0ff0, B-8ec9dfd4
export function refuseDeadPlan(parsed, plan) {
  if (parsed.status === "Converted") {
    fail("plan_converted", `${plan.name} was already converted to ${parsed.goal}`, { plan: plan.name, goal_id: parsed.goal });
  }
  if (parsed.status === "Closed") {
    fail("plan_closed", `${plan.name} is closed`, { plan: plan.name, goals: parsed.goals });
  }
  refuseRetiredPlan(parsed, plan);
}

/**
 * A plan no person can still approve: an unrecognized status, or a
 * Disposition (Parked, Dropped). Converted and Closed are not here: neither
 * changes the three sections, so such a plan can still be approved (plan
 * approve), though it can no longer be converted or emitted from
 * (refuseDeadPlan).
 */
// governs: B-56dc0ff0, B-8ec9dfd4
export function refuseRetiredPlan(parsed, plan) {
  // The statuses are a closed set the controller writes; any other value,
  // or none, is a header it cannot place in a lifecycle, and is refused by
  // name rather than read as a live plan.
  if (!PLAN_STATUSES.includes(parsed.status)) {
    fail("plan_status_unknown", `${plan.name} has > Status: ${parsed.status ?? "(none)"}; a plan's status is one of ${PLAN_STATUSES.join(", ")}`, {
      plan: plan.name, status: parsed.status, expected: PLAN_STATUSES,
    });
  }
  if (parsed.disposition) {
    fail("plan_not_alive", `${plan.name} is ${parsed.disposition}`, { plan: plan.name, disposition: parsed.disposition });
  }
}

// governs: B-8430366d
export function readPlanCalloutBehavior(workspace, id) {
  try {
    return readBehavior(workspace, id);
  } catch (error) {
    fail("behavior_state_unreadable", `${id} could not be read; no goal was created`, {
      behavior_id: id, cause: error.message,
    });
  }
}

/**
 * The plan's own `> Resolves:` defects that are still live claims — active
 * and still carrying a defect. An entry that stopped being live since the
 * plan was written (retired, or its defect resolved) is dropped rather than
 * refused, the same as `bindBehaviorCallouts` already does for Preserves and
 * Retires, and reported so the drop is never silent. Shared by every path
 * that inherits a defect plan's whole Resolves set: `bindResolvesCallout`
 * (`plan emit`'s default and `plan to-goal`) and `goal start --from-plan`
 * used directly on a defect-rooted plan.
 */
// governs: B-bdc25c97
export function liveResolves(parsed, context) {
  const dropped = [];
  const live = parsed.resolves.filter((id) => {
    const behavior = readBehavior(context.workspace, id);
    if (behavior.status === "active" && behavior.defect) return true;
    dropped.push({
      behavior_id: id, callout: "resolves",
      reason: behavior.status === "active" ? "resolved" : "retired",
    });
    return false;
  });
  return { live, dropped };
}

/**
 * A granted slice names Preserves, Retires and Resolves ids. Binding drops any
 * of them that has gone inactive -- or, for a defect, been resolved -- since
 * the grant was written. That silent drop is right for an ungranted slice,
 * where refusing would deadlock every slice after the first, and wrong under a
 * grant: the goal would carry a weaker promise than the one authorized, and
 * consuming the grant would record that as the authorized emission. Every door
 * that emits under a grant asks this, so the answer cannot differ by door.
 */
// governs: B-8423aa75
export function droppedGrantPromises(grant, dropped) {
  if (!grant || !dropped.length) return [];
  const promised = new Set([
    ...(grant.slice.preserves || []),
    ...(grant.slice.retires || []),
    ...(grant.slice.resolves || []),
  ]);
  return dropped.filter((entry) => promised.has(entry.behavior_id));
}

// governs: B-8423aa75
export function refuseDroppedGrantPromises(planName, grant, dropped) {
  const lost = droppedGrantPromises(grant, dropped);
  if (!lost.length) return;
  fail("grant_mismatch",
    `the granted slice named ${lost.map((entry) => entry.behavior_id).join(", ")}, no longer live; plan unready or plan ready again`,
    { plan: planName, dropped: lost });
}

/** `--slice N` read as a positive decimal integer, or a refusal. */
// governs: B-7c5aa89b, B-09c5907e
export function sliceNumberFlag(value, flag = "--slice") {
  if (value === true || !/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    fail("invalid_value", `${flag} takes a positive integer no larger than ${Number.MAX_SAFE_INTEGER}`, { flag, given: value === true ? null : value });
  }
  return Number(value);
}

/**
 * The slice a `plan emit` is: `--slice N` when given, refused when N is not in
 * the plan's slice set, already emitted, or dropped; otherwise the lowest
 * slice that is unemitted and not deferred, and, when there is none, the
 * number after the highest the plan knows -- which on a plan that never
 * recorded a slice out of order is the count of goals emitted plus one.
 */
// governs: B-09c5907e
export function chooseEmitSlice(planName, parsed, ledger, requested) {
  if (requested !== null) {
    const slice = sliceNumberFlag(requested);
    const entry = ledger.slices.find((item) => item.slice === slice);
    if (!entry) fail("slice_unknown", `${planName} names no slice ${slice} in its Work rows or slice ledger`, { plan: planName, slice });
    if (entry.state === "emitted") fail("slice_emitted", `${planName} already emitted slice ${slice} as ${entry.goal_id}`, { plan: planName, slice, goal_id: entry.goal_id });
    if (entry.state === "dropped") fail("slice_dropped", `${planName} dropped slice ${slice}: ${entry.reason}; undrop it first`, { plan: planName, slice, reason: entry.reason });
    return slice;
  }
  const next = ledger.slices.find((item) => item.state === "unemitted");
  if (next) return next.slice;
  // An explicit ledger names every slice it took; > Goals: still lists a
  // cancelled goal whose slice was emitted again, so counting it skips one.
  const known = ledger.explicit ? ledger.slices.map((item) => item.slice) : [parsed.goals.length, ...ledger.slices.map((item) => item.slice)];
  const after = Math.max(0, ...known) + 1;
  if (!Number.isSafeInteger(after)) {
    fail("invalid_value", `${planName} has no slice number left after ${after - 1}; name one with --slice`, { plan: planName, slice: after });
  }
  return after;
}

/**
 * Which of the linked idea's constraints a slice of a stream plan owns. Every
 * idea constraint used to reach every slice, so a slice was held to promises
 * about mechanisms its siblings build. A `Constraint: <fragment>` line in a
 * slice's `### Acceptance criteria` group claims the one idea constraint the
 * fragment matches for that slice. A claimed constraint reaches only the
 * slices that claim it; one no slice claims is the whole stream's and reaches
 * every slice. Every claim in the plan is matched, not only this slice's, so
 * the share cannot depend on which slice is emitted first: a fragment that
 * matches none of the idea's constraints refuses `no_such_constraint`, one that
 * matches several `ambiguous_constraint`, and a plan with no linked idea has
 * nothing to claim. Null when the plan claims nothing, so a plan that never
 * says hands over the idea's whole set as before. The idea is never edited.
 */
// governs: B-4ef1f502
export function sliceOwnedConstraints(context, plan, parsed, text, slice) {
  const claims = [...readSliceContracts(text).groups.values()]
    .flatMap((group) => group.constraints.map((entry) => ({ slice: group.slice, ...entry })));
  if (!claims.length) return null;
  if (!parsed.idea) {
    const [first] = claims;
    fail("no_such_constraint", `${plan.name} links no idea, so its Constraint: line ${first.line} has no constraint to claim`, {
      plan: plan.name, slice: first.slice, line: first.line, fragment: first.fragment,
    });
  }
  const { idea } = readIdea(context.workspace, parsed.idea);
  const owners = new Map();
  for (const claim of claims) {
    const matched = idea.constraints.filter((item) => item.includes(claim.fragment));
    const where = { plan: plan.name, idea_id: idea.id, slice: claim.slice, line: claim.line, fragment: claim.fragment };
    if (!matched.length) {
      fail("no_such_constraint", `${plan.name} line ${claim.line}: no constraint on ${idea.id} matches ${claim.fragment}`, where);
    }
    if (matched.length > 1) {
      fail("ambiguous_constraint", `${plan.name} line ${claim.line}: ${claim.fragment} matches ${matched.length} of ${idea.id}'s constraints; name enough to pick one`, { ...where, matched });
    }
    if (!owners.has(matched[0])) owners.set(matched[0], new Set());
    owners.get(matched[0]).add(claim.slice);
  }
  const inherited = [];
  const notInherited = [];
  for (const item of idea.constraints) {
    const by = owners.get(item);
    if (!by || by.has(slice)) inherited.push(item);
    else notInherited.push({ constraint: item, owned_by: [...by].sort((a, b) => a - b) });
  }
  return { inherited, notInherited };
}

/**
 * When `plan emit --slice N` is given no `--outcome` and no `--success`, the
 * goal's contract is read from the plan's `### Acceptance criteria` group for
 * slice N, and its title is `<plan title>: <label>` unless `--title` names
 * one. A group with any line the reader cannot read refuses
 * `slice_contract_unreadable`; a missing group, outcome or criterion refuses
 * `slice_contract_missing`. When the caller supplies the contract, a
 * subsection written in slice groups must still be readable, so an override
 * never hides a line the reader would drop.
 */
// governs: B-88a9367f
export function applySliceContract(plan, parsed, text, slice, goalFlags, titleGiven) {
  const supplied = goalFlags.has("outcome") || goalFlags.has("success");
  const contracts = readSliceContracts(text);
  const grouped = contracts.groups.size > 0;
  if (contracts.problems.length && (!supplied || grouped)) {
    fail("slice_contract_unreadable", `${plan.name}'s ### Acceptance criteria cannot be read as slice groups; no goal was created: `
      + contracts.problems.map((problem) => `line ${problem.line}: ${problem.text.trim()} (expected ${problem.expected})`).join("; "), {
      plan: plan.name, problems: contracts.problems,
    });
  }
  const group = contracts.groups.get(slice);
  if (group && !titleGiven) goalFlags.set("title", [`${parsed.title}: ${group.label}`]);
  if (supplied) return;
  const lacks = !group ? ["group"] : [...(group.outcome ? [] : ["outcome"]), ...(group.success.length ? [] : ["success"])];
  if (lacks.length) {
    fail("slice_contract_missing", `${plan.name} states no ${lacks.join(", ")} for slice ${slice} under ### Acceptance criteria; pass --outcome and --success, or write the group`, {
      plan: plan.name, slices: [{ slice, lacks }],
    });
  }
  goalFlags.set("outcome", [group.outcome]);
  goalFlags.set("success", group.success);
}

/** Rewrite a plan's Preserves and Retires callouts from bound active sets. */
// governs: B-03d66881, B-8430366d
export function rewritePlanBehaviorCallouts(text, preserves, retires) {
  let next = preserves.length ? withMeta(text, "Preserves", joinIds(preserves)) : withoutMeta(text, "Preserves");
  next = retires.length ? withMeta(next, "Retires", joinIds(retires)) : withoutMeta(next, "Retires");
  return next;
}

/** Verify a parsed plan still matches its ready-to-emit grant fingerprint. */
// governs: B-0bb1f2bb
export function verifyGrantSliceMatch(planName, parsed, liveGrant) {
  const slice = {
    ...sliceFromParsed(parsed),
    outcome: liveGrant.grant.slice.outcome,
    criteria: liveGrant.grant.slice.criteria,
    scope_in: liveGrant.grant.slice.scope_in,
    scope_out: liveGrant.grant.slice.scope_out,
  };
  if (fingerprintSlice(slice) !== liveGrant.grant.fingerprint) {
    fail("grant_mismatch", `${planName} no longer matches its ready-to-emit grant; plan unready or plan ready again`, { plan: planName });
  }
}

