// Process designer: Rodney Willis
// One-time rewrite of idea snapshots written by the previous join layer
// (gdd-dlc): `promoted` is gone, `promoted_goal_ids` becomes `goal_ids`, and
// `plan_ids` is filled from the plan documents that name the idea. Goals,
// behaviors, and plan prose are already v2-shaped and are not touched here.
import {
  ControllerError, existsSync, idPattern, listDirectories, paths, readJson,
} from "./core.mjs";
import { fsErrorCode, parsePlan, planFiles, readPlan } from "./plans.mjs";

// governs: none
export const PLAN_ID_PREFIX = ".gdd/plans/";

// governs: none
export function planIdFor(file) {
  return `${PLAN_ID_PREFIX}${file}`;
}

// governs: none
export function uniqueIds(values) {
  return [...new Set(values.filter(Boolean))];
}

// governs: B-03dc88cd
export function ideaNeedsShapeMigration(idea) {
  if (!idea || typeof idea !== "object") return false;
  if (idea.status === "promoted") return true;
  if (Object.prototype.hasOwnProperty.call(idea, "promoted_goal_ids")) return true;
  if (!Array.isArray(idea.plan_ids) || !Array.isArray(idea.goal_ids)) return true;
  return false;
}

/**
 * Plans and goals that name an idea, keyed by the idea identifier written on
 * them. Used to fill `plan_ids` / `goal_ids` when the idea still only has
 * `promoted_goal_ids`, or when that list is empty but a child already exists.
 */
// governs: B-03dc88cd, B-0eb88b94
export function collectIdeaLinks(workspace) {
  const plans = {};
  const goals = {};
  const unreadable_plans = [];
  const add = (map, key, value) => {
    if (!key) return;
    if (!map[key]) map[key] = [];
    if (!map[key].includes(value)) map[key].push(value);
  };
  for (const file of planFiles(paths.plansRoot(workspace))) {
    try {
      const parsed = parsePlan(readPlan(paths.plansRoot(workspace), file));
      add(plans, parsed.idea, planIdFor(file));
    } catch (error) {
      // A filesystem refusal (EISDIR for a directory named *.md, EACCES, ...)
      // makes the entry unreadable exactly as a parse refusal does; anything
      // else is a controller bug and still surfaces.
      if (error instanceof ControllerError || fsErrorCode(error)) {
        unreadable_plans.push({ path: planIdFor(file), code: error.code, message: error.message });
        continue;
      }
      throw error;
    }
  }
  const goalsRoot = paths.goalsRoot(workspace);
  if (existsSync(goalsRoot)) {
    for (const goalId of listDirectories(goalsRoot, idPattern("GOAL"))) {
      const ideaId = readJson(paths.goal(workspace, goalId)).origin?.idea_id;
      add(goals, ideaId, goalId);
    }
  }
  return { plans, goals, unreadable_plans };
}

// governs: B-03dc88cd
export function migrateIdeaShape(idea, { planIds = [], extraGoalIds = [] } = {}) {
  const next = { ...idea };
  const fromStatus = next.status;
  const goalIds = uniqueIds([
    ...(Array.isArray(next.goal_ids) ? next.goal_ids : []),
    ...(Array.isArray(next.promoted_goal_ids) ? next.promoted_goal_ids : []),
    ...extraGoalIds,
  ]);
  const plans = uniqueIds([
    ...(Array.isArray(next.plan_ids) ? next.plan_ids : []),
    ...planIds,
  ]);
  delete next.promoted_goal_ids;
  next.goal_ids = goalIds;
  next.plan_ids = plans;
  if (next.status === "promoted") next.status = "open";
  return {
    idea: next,
    from_status: fromStatus,
    to_status: next.status,
    dropped_promoted_goal_ids: Object.prototype.hasOwnProperty.call(idea, "promoted_goal_ids"),
  };
}
