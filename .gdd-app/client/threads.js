// Process designer: Rodney Willis
// The thread join, section 3.2. A thread is one piece of work followed from
// where it started to where it ended: an idea, the plans peeled from it, the
// goals emitted from those plans, and the slices that are not goals yet.
//
// The controller has no one read that returns this. `dashboard` comes closest
// and takes about eighteen seconds against this repository, because it walks
// every goal's graph to reach its work items — which the branch map does not
// draw. The three reads this module joins instead (`ideas`, `plans`, `goals`)
// are each under half a second and together carry the whole lineage: a plan
// names its idea, a goal names its plan and idea, and both name their goals
// back. Joining them in the browser is the app's own work, not a controller
// gap.
import { displayFor, rollup } from "./status-vocab.js";

/** The urgency order section 3.2 fixes for a row's next-step line. */
// governs: none
export const NEXT_STEPS = [
  "needs your OK",
  "slices undecided",
  "idea still open",
  "plan being written",
  "not planned",
  "running",
  "queued",
  "all accepted",
];

/** A plan whose own text is still being written, rather than waiting on a person. */
// governs: none
const DRAFTING = new Set(["Concept", "Drafting", "Workflows", "Specifying"]);

/**
 * One row's next step, and where it sorts.
 *
 * The rank is the position in NEXT_STEPS, so a caller colours and orders by
 * one number rather than re-deriving the order it already read here.
 */
// governs: B-f23919ee
export function nextStep(thread) {
  const satisfied = thread.goals.filter((g) => g.status === "satisfied").length;
  const running = thread.goals.filter((g) => g.status === "running" || g.status === "active").length;
  const slices = thread.slices.length;
  if (satisfied) return { rank: 0, text: `${satisfied} ${satisfied === 1 ? "goal needs" : "goals need"} your OK` };
  if (slices) return { rank: 1, text: `${slices} ${slices === 1 ? "slice" : "slices"} not a goal yet` };
  if (thread.idea && thread.idea.lifecycle === "open" && thread.plans.length) {
    return { rank: 2, text: "idea still open — more may be peeled" };
  }
  if (thread.plans.some((p) => DRAFTING.has(p.status))) return { rank: 3, text: "plan being written" };
  if (!thread.plans.length && !thread.goals.length) return { rank: 4, text: "not planned" };
  if (running) return { rank: 5, text: `${running} running` };
  if (thread.goals.every((g) => g.status === "accepted") && thread.goals.length) {
    return { rank: 7, text: "all accepted" };
  }
  return { rank: 6, text: "queued" };
}

/**
 * The display states hanging beneath a thread: one per goal, one per slice
 * that is not a goal yet. The slices are what stop an idea with three
 * undecided slices and no goals rolling up green.
 */
// governs: B-09aca9db
export function threadDisplays(thread) {
  return [
    ...thread.goals.map((g) => displayFor(g.status)),
    ...thread.slices.map(() => displayFor("unemitted")),
  ];
}

/**
 * How hard a thread pulls to the top. Section 3.2: satisfied ×100, running
 * ×50, a slice nobody has decided ×10. Release membership is applied by the
 * caller, which sorts the selected release's threads above all of these.
 */
// governs: B-79f67828
export function threadWeight(thread) {
  let weight = 0;
  for (const goal of thread.goals) {
    if (goal.status === "satisfied") weight += 100;
    else if (goal.status === "running" || goal.status === "active") weight += 50;
  }
  return weight + thread.slices.length * 10;
}

/** Every slice of a plan that is not a goal yet. */
// governs: B-877a267d
function pendingSlices(plan) {
  const rows = (plan.slices && plan.slices.pending) || [];
  return rows.map((row) => ({ plan: plan.plan, planTitle: plan.title, slice: row.slice, state: row.state || "unemitted", reason: row.reason || null }));
}

/**
 * Join the three reads into threads.
 *
 * Rooted on an idea where there is one. A plan drafted with no idea behind it
 * is its own thread, and so is a goal started from a defect or from legacy
 * work with neither — the point of the screen is that nothing is unreachable,
 * so every record lands in exactly one row.
 */
// governs: B-877a267d
export function buildThreads({ ideas = [], plans = [], goals = [] } = {}) {
  const goalById = new Map(goals.map((g) => [g.id, g]));
  const planByPath = new Map(plans.map((p) => [p.plan, p]));
  const usedGoals = new Set();
  const usedPlans = new Set();
  const threads = [];

  const goalsOfPlan = (plan) => (plan.goals || []).map((id) => goalById.get(id)).filter(Boolean);

  for (const idea of ideas) {
    const own = plans.filter((p) => p.idea === idea.id);
    const direct = (idea.goal_ids || []).map((id) => goalById.get(id)).filter(Boolean);
    const fromPlans = own.flatMap(goalsOfPlan);
    const seen = new Map();
    for (const goal of [...fromPlans, ...direct]) seen.set(goal.id, goal);
    own.forEach((p) => usedPlans.add(p.plan));
    seen.forEach((_, id) => usedGoals.add(id));
    threads.push(thread({
      key: idea.id, kind: "idea", title: idea.title || idea.id,
      idea, plans: own, goals: [...seen.values()],
    }));
  }

  for (const plan of plans) {
    if (usedPlans.has(plan.plan)) continue;
    const own = goalsOfPlan(plan);
    own.forEach((g) => usedGoals.add(g.id));
    threads.push(thread({ key: plan.plan, kind: "plan", title: plan.title || plan.plan, idea: null, plans: [plan], goals: own }));
  }

  for (const goal of goals) {
    if (usedGoals.has(goal.id)) continue;
    const planPath = goal.origin && goal.origin.plan;
    const known = planPath ? planByPath.get(planPath) : null;
    threads.push(thread({
      key: goal.id, kind: "goal", title: goal.title || goal.id,
      idea: null, plans: known ? [known] : [], goals: [goal],
    }));
  }

  return threads;
}

// governs: B-877a267d
function thread(base) {
  const row = { ...base, slices: base.plans.flatMap(pendingSlices) };
  row.displays = threadDisplays(row);
  row.rollup = rollup(row.displays);
  row.next = nextStep(row);
  row.releases = new Set(row.goals.map((g) => g.release).filter(Boolean));
  return row;
}

/**
 * The threads in the order the branch map draws them: the selected release
 * first, then by weight, then by title so the order never wobbles between two
 * reads that scored the same.
 */
// governs: B-79f67828
export function sortThreads(threads, release = null) {
  return [...threads].sort((a, b) => {
    if (release) {
      const ina = a.releases.has(release) ? 0 : 1;
      const inb = b.releases.has(release) ? 0 : 1;
      if (ina !== inb) return ina - inb;
    }
    const weight = threadWeight(b) - threadWeight(a);
    if (weight) return weight;
    return String(a.title).localeCompare(String(b.title));
  });
}
