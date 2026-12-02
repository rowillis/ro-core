// Process designer: Rodney Willis
// The single authority for legal state transitions and identifier allocation.
// Every mutation the controller performs is checked against these tables.
// Nothing here is advisory: an unlisted transition is refused, not interpreted.

// governs: B-a7825910
export const GOAL_STATUSES = [
  "draft", "active", "awaiting_human", "paused", "blocked",
  "satisfied", "accepted", "cancelled", "migrated",
];

/** A goal past these statuses is finished: nothing about it changes again. */
// governs: B-246674da, B-fa94bf3e
export const GOAL_TERMINAL = ["satisfied", "accepted", "cancelled", "migrated"];

// governs: B-1b0a366b
export const GOAL_TRANSITIONS = {
  draft: ["active", "cancelled"],
  active: ["awaiting_human", "paused", "blocked", "satisfied", "cancelled"],
  awaiting_human: ["active", "blocked", "paused", "cancelled"],
  paused: ["active", "cancelled", "blocked"],
  blocked: ["active", "awaiting_human", "paused", "cancelled"],
  // A completed goal can still be refused. `cancelled` from here means the work
  // was done and a person did not want it, which the event stream distinguishes
  // from abandonment by the `goal.satisfied` or `goal.accepted` that precedes it.
  satisfied: ["accepted", "active", "cancelled"],
  accepted: ["active", "cancelled"],
  cancelled: [],
  migrated: [],
};

// governs: B-82e2795b
export const NODE_STATUSES = [
  "proposed", "ready", "active", "pending", "verified", "resolved", "blocked",
  "invalidated", "superseded", "rejected", "done", "failed", "waived", "carried", "ignored",
];

/**
 * Work-item lifecycle. `verified` and `done` are both completion-terminal.
 * Started work reaches `verified` only through `done`, so `work done` and the
 * close rules it runs see every completed item.
 *
 * A failed item goes back into the work only by `failed -> ready`, and that
 * edge is the retry (`WORK_RETRY_EDGE`): only `work retry` takes it, counting
 * the attempt against the item's retry_limit. `failed -> active` and
 * `failed -> blocked` are absent because each was a way back in that counted
 * nothing -- `work start` straight from failed, or `work block` then `work
 * unblock` -- so an agent could restart a failing item without end.
 */
// governs: B-b9d90901, B-c4e62f24, B-0d07c8d5, B-5fb3b122
export const WORK_TRANSITIONS = {
  proposed: ["ready", "superseded", "invalidated"],
  ready: ["active", "blocked", "superseded", "invalidated"],
  active: ["done", "failed", "blocked", "ready", "superseded", "invalidated"],
  blocked: ["ready", "active", "superseded", "invalidated", "waived"],
  failed: ["ready", "superseded", "invalidated"],
  done: ["verified", "failed", "invalidated", "superseded"],
  verified: ["invalidated", "superseded", "failed"],
  invalidated: ["ready", "active", "superseded"],
  superseded: [],
  waived: [],
};

/** The one work-item move that is a retry, and the command that owns it. */
// governs: B-5fb3b122
export const WORK_RETRY_EDGE = Object.freeze({ from: "failed", to: "ready", command: "work retry" });

/** Claim nodes: criteria, constraints, tests, reviews, requirements, and similar. */
// governs: none
export const CLAIM_TRANSITIONS = {
  pending: ["active", "verified", "failed", "blocked", "invalidated", "superseded", "rejected"],
  proposed: ["pending", "active", "verified", "invalidated", "superseded", "rejected"],
  ready: ["active", "verified", "failed", "blocked", "invalidated", "superseded"],
  active: ["verified", "failed", "blocked", "invalidated", "superseded"],
  verified: ["invalidated", "superseded", "failed"],
  failed: ["pending", "active", "verified", "blocked", "invalidated", "superseded"],
  blocked: ["pending", "active", "verified", "invalidated", "superseded", "waived"],
  invalidated: ["pending", "active", "verified", "superseded"],
  superseded: [],
  rejected: [],
  waived: [],
  resolved: ["invalidated", "superseded"],
  done: ["verified", "invalidated", "superseded"],
};

// governs: B-82e2795b
export const FINDING_TRANSITIONS = {
  pending: ["resolved", "waived", "blocked", "superseded", "carried", "ignored"],
  ignored: [],
  carried: ["resolved", "pending", "superseded"],
  blocked: ["resolved", "waived", "superseded"],
  resolved: ["blocked", "pending"],
  waived: [],
  superseded: [],
};

/**
 * Evidence records that a check ran and how it came out; the verdict lives in
 * its attributes, so the status is not a lifecycle a person walks. The single
 * move is retirement by `invalidate`, which also marks the node inadmissible.
 * Declaring the table rather than leaving it null is what keeps `transitionsFor`
 * from lending evidence the claim table's routes, under which a status change
 * withdrew admissible evidence from the completion audit without a finding.
 */
// governs: B-9d1b5da9
export const EVIDENCE_TRANSITIONS = {
  verified: ["superseded"],
  superseded: [],
};

// governs: none
export const DECISION_TRANSITIONS = {
  pending: ["resolved", "rejected", "superseded"],
  resolved: ["superseded"],
  rejected: ["superseded"],
  superseded: [],
};

// governs: none
export const RELEASE_TRANSITIONS = {
  planned: ["ready", "cancelled"],
  ready: ["deployed", "cancelled"],
  deployed: [],
  cancelled: [],
};

// governs: none
export const IDEA_TRANSITIONS = {
  open: ["parked", "discarded"],
  parked: ["open", "discarded"],
  discarded: [],
};

/**
 * Work-item statuses that count as finished. **A completion predicate, not a
 * sink test** — `done` and `verified` both have onward transitions, and only
 * `superseded` and `waived` are sinks in `WORK_TRANSITIONS`. Read it as "this
 * work is no longer owed", never as "this status cannot change".
 *
 * Serves work items only. `invalidated` is deliberately absent: the claim was
 * voided and the route onward is `revalidate`, so the work is still owed.
 */
// governs: B-45f606bf, B-10a9c7e9, B-08e55c22
export const WORK_SETTLED = ["done", "verified", "superseded", "waived"];

/**
 * Every list of settled statuses, and the transition tables that can produce
 * the statuses it names. A list is satisfied by the **union** of its tables:
 * a list serving more than one node kind may legitimately name a status that
 * only one of those kinds can hold.
 *
 * The lists are populated after their declarations below.
 */
// governs: B-246674da
export const SETTLED_SETS = [];

/**
 * Settled lists naming a status no table for their node kinds can produce.
 *
 * A dead entry never matches, so the predicate reading the list simply counts
 * one fewer state as finished and says nothing. That is a silent miscount
 * rather than an error, which is why it is worth a check rather than a review.
 */
// governs: B-246674da
export function settledDrift(sets = SETTLED_SETS) {
  const drift = [];
  for (const set of sets) {
    const reachable = new Set(Object.values(set.tables).flatMap((table) => Object.keys(table)));
    const considered = Object.keys(set.tables).join(" or ");
    for (const status of set.statuses) {
      if (!reachable.has(status)) {
        drift.push(`${set.name} names ${status}, which no state in ${considered} can hold`);
      }
    }
  }
  return drift;
}

/**
 * Statuses that count as implementation delivered.
 *
 * **Serves two node kinds**: work items (`audit.mjs`, whether the work behind a
 * criterion is done) and claim nodes such as tests and reviews (whether the
 * check itself has landed). `resolved` is reachable only through
 * `CLAIM_TRANSITIONS`, so it is live for one kind and unreachable for the other
 * by design — which is why `settledDrift` checks a shared list against the
 * union of its tables rather than against each one.
 *
 * **Omits `superseded`, which `WORK_SETTLED` includes.** A superseded work item
 * is settled — it is no longer owed and does not hold a goal open — but it never
 * implemented anything, so it must not satisfy an implementation claim. The two
 * lists answer different questions and are meant to differ here.
 */
// governs: B-10a9c7e9
export const IMPLEMENTATION_SETTLED = ["done", "resolved", "verified", "waived"];

// governs: B-246674da, B-82e2795b
export const FINDING_CLOSED = ["resolved", "waived", "superseded", "ignored"];

/** Node type -> identifier prefix, transition table, and default creation status. */
// governs: B-6555965c
export const NODE_KINDS = {
  goal: { prefix: null, transitions: CLAIM_TRANSITIONS, initial: "active" },
  success_criterion: { prefix: "SC", transitions: CLAIM_TRANSITIONS, initial: "pending" },
  constraint: { prefix: "CON", transitions: CLAIM_TRANSITIONS, initial: "pending" },
  risk: { prefix: "RISK", transitions: CLAIM_TRANSITIONS, initial: "pending" },
  decision: { prefix: "DEC", transitions: DECISION_TRANSITIONS, initial: "pending" },
  hypothesis: { prefix: "HYP", transitions: CLAIM_TRANSITIONS, initial: "pending" },
  requirement: { prefix: "REQ", transitions: CLAIM_TRANSITIONS, initial: "pending" },
  architecture_element: { prefix: "ARCH", transitions: CLAIM_TRANSITIONS, initial: "proposed" },
  specification: { prefix: "SPEC", transitions: CLAIM_TRANSITIONS, initial: "proposed" },
  work_item: { prefix: "WORK", transitions: WORK_TRANSITIONS, initial: "ready" },
  source_change: { prefix: "SRC", transitions: CLAIM_TRANSITIONS, initial: "done" },
  test: { prefix: "TEST", transitions: CLAIM_TRANSITIONS, initial: "pending" },
  review: { prefix: "REV", transitions: CLAIM_TRANSITIONS, initial: "pending" },
  evidence: { prefix: "EVD", transitions: EVIDENCE_TRANSITIONS, initial: "verified" },
  finding: { prefix: "FIND", transitions: FINDING_TRANSITIONS, initial: "pending" },
};

// governs: none
export const NODE_TYPES = Object.keys(NODE_KINDS);

// governs: none
export const EDGE_TYPES = [
  "derived_from", "satisfies", "constrained_by", "depends_on", "implements",
  "implemented_by", "tested_by", "verifies", "reviewed_by", "blocked_by",
  "invalidated_by", "supersedes",
];

/** Edges traversed when a premise changes, in the dependent direction. */
// governs: B-9d1b5da9
export const INVALIDATION_RELATIONS = ["derived_from", "satisfies", "depends_on", "verifies", "constrained_by"];

// governs: B-84181f2e
export const HUMAN_TRIGGERS = [
  "material_intent_change",
  "destructive_or_irreversible_effect",
  "risk_acceptance_or_control_waiver",
  "trust_boundary_or_regulated_data_change",
  "breaking_contract_or_high_blast_radius_migration",
  "authority_expansion_or_external_commitment",
  "high_consequence_unresolved_ambiguity",
];

/** Triggers whose decision a person answers from the moment it opens; every other trigger opens routed to assessment. */
// governs: B-df5a75f5, B-84181f2e
export const RESERVED_TRIGGERS = [
  "destructive_or_irreversible_effect",
  "trust_boundary_or_regulated_data_change",
  "breaking_contract_or_high_blast_radius_migration",
  "authority_expansion_or_external_commitment",
];

/**
 * What an agent may do alone, what the controller sends to independent
 * assessment first, and what stops for a person. The person column is
 * RESERVED_TRIGGERS; the other two are the routes the controller already takes.
 */
// governs: B-8f81fbd0
export const ESCALATION = {
  act_alone: [
    "work add, start and done inside the goal's outcome",
    "evidence, tests and findings with --why",
    "behavior capture and anchors",
    "correcting a criterion's wording without changing its meaning",
  ],
  independent_assessment: [
    "outcome or scope changes",
    "finding and work waivers",
    "behavior retirements",
  ],
  person: [...RESERVED_TRIGGERS],
};

/** The escalation table, one row per index, rendered into every instruction surface and held by `surfaces check`. */
// governs: B-8f81fbd0
export function escalationTable() {
  const columns = [["Act alone", ESCALATION.act_alone], ["Independent assessment", ESCALATION.independent_assessment], ["Person", ESCALATION.person]];
  const rows = Math.max(...columns.map(([, list]) => list.length));
  const cell = (list, index) => (list[index] === undefined ? "" : list[index].replace(/\|/g, "\\|"));
  const lines = [`| ${columns.map(([name]) => name).join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`];
  for (let index = 0; index < rows; index += 1) lines.push(`| ${columns.map(([, list]) => cell(list, index)).join(" | ")} |`);
  return lines.join("\n");
}

/** Triggers that only switch validator predicates on; they never request approval. */
// governs: none
export const VALIDATOR_TRIGGERS = [
  "stateful_or_high_consequence_delivery",
  "user_facing_interaction_change",
];

// governs: none
export const RISK_TRIGGERS = [...HUMAN_TRIGGERS, ...VALIDATOR_TRIGGERS];

// governs: none
export const EVIDENCE_KINDS = [
  "test", "independent_review", "specialist_review", "security_review",
  "privacy_review", "recovery", "rollback", "compatibility",
  "migration_rehearsal", "accessibility", "deployment", "certification",
];

// governs: none
export const WORK_KINDS = [
  "product", "engineering", "defect", "research", "operations",
  "documentation", "delivery", "design", "architecture",
];

// governs: none
export const PROVENANCE = ["human", "product", "engineering", "defect", "research", "operations", "migration", "plan"];

/**
 * `behavior_regression` and `structural_debt` are the two classifications
 * that carry a second fact. `finding add` requires `--behavior` with the
 * first, so a regression the catalog should have prevented is a countable
 * number rather than an anecdote (controller/behavior-policy.md). The second
 * accepts an optional `--declaration <path>:<name>` and computes its own
 * `blocking` from whether that declaration is new since the goal's
 * `base_commit`: debt the goal introduced blocks it; debt it merely touched
 * is a number that trends (`gdd bugs`).
 */
// governs: B-dc8c57e5, B-66380bb5, B-40801069
export const FINDING_CLASSIFICATIONS = [
  "verification_failure", "upstream_invalidation", "defect", "contradiction",
  "risk", "policy_failure", "retry_exhaustion", "deployment_failure", "other",
  "certification_failure", "behavior_regression", "structural_debt",
];

// governs: B-dd61f87b
export const SEQUENCE_PREFIXES = ["WORK", "EVD", "FIND", "DEC", "RISK", "HYP", "REQ", "ARCH", "SPEC", "SRC", "TEST", "REV", "PAU"];

/**
 * Which role runs a capability. See controller/model-assignment-policy.md.
 * A role is a name in `.gdd/models.json`; the models that fill it are the
 * repository's ladder, never a table here.
 */
// governs: B-741b00b7
export const CAPABILITY_ROLE = {
  implement: "coder",
  deliver: "coder",
  operate: "coder",
  document: "coder",
  clarify: "planner",
  design: "planner",
  plan: "planner",
  architecture: "planner",
  verify: "advisor",
};

/** Role for a recognized capability; unknown or absent names have no role. */
// governs: B-741b00b7, B-84fc6aea
export function roleFor(capability) {
  return Object.hasOwn(CAPABILITY_ROLE, capability) ? CAPABILITY_ROLE[capability] : null;
}

// governs: B-c4e62f24
export function transitionAllowed(table, from, to) {
  if (from === to) return true;
  return Object.hasOwn(table ?? {}, from) && Array.isArray(table[from]) && table[from].includes(to);
}

// governs: B-c4e62f24, B-6555965c
export function transitionsFor(nodeType) {
  return Object.hasOwn(NODE_KINDS, nodeType) ? NODE_KINDS[nodeType].transitions : null;
}

// governs: B-246674da
SETTLED_SETS.push(
  { name: "WORK_SETTLED", statuses: WORK_SETTLED, tables: { WORK_TRANSITIONS } },
  { name: "GOAL_TERMINAL", statuses: GOAL_TERMINAL, tables: { GOAL_TRANSITIONS } },
  { name: "IMPLEMENTATION_SETTLED", statuses: IMPLEMENTATION_SETTLED, tables: { WORK_TRANSITIONS, CLAIM_TRANSITIONS } },
  { name: "FINDING_CLOSED", statuses: FINDING_CLOSED, tables: { FINDING_TRANSITIONS } },
);
