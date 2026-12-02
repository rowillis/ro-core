// Process designer: Rodney Willis
// How a status is DRAWN. What statuses exist belongs to the controller; which
// of six tones each one carries is a presentation decision that appears
// nowhere in transitions.mjs and cannot be imported from it.
//
// So the vocabulary is derived and only the tone assignment is authored. The
// table's KEYS come from the controller's own tables at runtime — a status it
// gains tomorrow arrives here automatically rather than being silently absent.
// The groupings below do name statuses, because which tone a status carries is
// a judgement about meaning that no import produces; they are checked against
// the derived vocabulary at startup, so a name that stops being a status, or a
// status that stops being grouped, fails loudly instead of rendering as
// nothing in particular.
import {
  CLAIM_TRANSITIONS, DECISION_TRANSITIONS, EVIDENCE_TRANSITIONS, FINDING_TRANSITIONS,
  GOAL_STATUSES, GOAL_TRANSITIONS, IDEA_TRANSITIONS, NODE_STATUSES, RELEASE_TRANSITIONS,
  WORK_TRANSITIONS,
} from "../../.gdd-controller/lib/transitions.mjs";

/**
 * Every status the controller can write, from its own tables and status lists.
 *
 * Lives here rather than in statuses.mjs because the tone table is built from
 * it at import, and statuses.mjs re-exports that table — putting the reduction
 * there would be a cycle. statuses.mjs imports this one.
 */
// governs: B-94c9b8c2
export function controllerStatuses() {
  const found = new Set([...GOAL_STATUSES, ...NODE_STATUSES]);
  for (const table of [
    GOAL_TRANSITIONS, WORK_TRANSITIONS, CLAIM_TRANSITIONS, FINDING_TRANSITIONS,
    EVIDENCE_TRANSITIONS, DECISION_TRANSITIONS, RELEASE_TRANSITIONS, IDEA_TRANSITIONS,
  ]) {
    for (const [from, to] of Object.entries(table)) {
      found.add(from);
      for (const target of to) found.add(target);
    }
  }
  return [...found].sort();
}

/**
 * The six tones, each with the predicate that decides which statuses carry it.
 * Ordered: the first match wins, so `UNRESOLVED` can be the catch-all without
 * swallowing the terminal states above it.
 *
 * The predicates are deliberately written against meaning rather than against
 * a list — "a status that ends the thing having succeeded" — because that is
 * the actual design rule, and it extends to a status nobody has invented yet.
 */
// governs: B-94c9b8c2, B-e9333cb7
const TONE_RULES = [
  // Ended, and the thing it describes came out right.
  ["good", new Set(["done", "verified", "satisfied", "accepted", "resolved", "deployed"])],
  // Ended, and the thing it describes did not come out at all.
  ["struck", new Set(["superseded", "waived", "cancelled", "migrated", "rejected", "discarded", "ignored"])],
  // Ended because the record itself turned out to be wrong.
  ["void", new Set(["invalidated"])],
  // Ended badly, and somebody has to look.
  ["critical", new Set(["failed"])],
  // Not ended, and waiting on somebody rather than on work.
  ["held", new Set(["blocked", "awaiting_human", "paused", "parked"])],
  // Not ended, and moving under its own steam. Named explicitly rather than
  // left to the catch-all: an unnamed status is one nobody has judged, and
  // `ungrouped()` turns that into a startup failure. The tone happens to match
  // DEFAULT_TONE, which is what makes leaving it implicit so easy to miss.
  ["live", new Set(["draft", "proposed", "planned", "ready", "active", "open", "pending", "carried"])],
];

// Everything else is in flight. A catch-all at RENDER time, so a status that
// somehow reaches the screen draws as ordinary live work rather than as
// nothing — but never a substitute for grouping it: `ungrouped()` below makes
// a status the controller gains fail at startup, because silently guessing
// "live" for `quarantined` is exactly the drift the constraint forbids.
// governs: B-94c9b8c2
const DEFAULT_TONE = "live";

/**
 * Build the tone table from the controller's vocabulary. Called once at import,
 * with the statuses the controller can actually write.
 */
// governs: B-94c9b8c2
export function buildTones(statuses = controllerStatuses()) {
  const table = {};
  for (const status of statuses) {
    const rule = TONE_RULES.find(([, members]) => members.has(status));
    table[status] = rule ? rule[0] : DEFAULT_TONE;
  }
  return table;
}

/**
 * Every status named in a grouping that the controller cannot write. The
 * groupings are authored, so they can go stale in the direction the key
 * derivation cannot catch: a status that is renamed or removed leaves a name
 * here pointing at nothing.
 */
// governs: B-94c9b8c2
/**
 * Every status the controller can write that no grouping claims.
 *
 * The other direction from `groupingDrift`, and the one the default tone hides:
 * a status the controller GAINS lands in the table automatically, takes the
 * catch-all, and renders as plausible live work while nobody has judged what it
 * means. Deriving the keys cannot catch that — the key is there and correct.
 */
// governs: B-94c9b8c2
export function ungrouped(statuses = controllerStatuses()) {
  const grouped = new Set(TONE_RULES.flatMap(([, members]) => [...members]));
  return statuses.filter((status) => !grouped.has(status));
}

// governs: B-94c9b8c2
export function groupingDrift(statuses = controllerStatuses()) {
  const vocabulary = new Set(statuses);
  const stale = [];
  for (const [tone, members] of TONE_RULES) {
    for (const status of members) {
      if (!vocabulary.has(status)) stale.push(`${status} is grouped as ${tone} but the controller cannot write it`);
    }
  }
  return stale;
}

/** Colour is never the only carrier: the word ships with every chip. */
// governs: B-94c9b8c2
export const TONES = buildTones();
