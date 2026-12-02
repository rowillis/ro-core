// Process designer: Rodney Willis
// A list of settled statuses decides whether work is finished. An entry no
// transition table can produce is dead, and a dead entry in a completion
// predicate is a silent miscount rather than an error — the predicate simply
// never matches, and nothing says so. These assert the lists agree with the
// tables that produce the statuses they name.
import "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { SETTLED_SETS, settledDrift } from "../lib/transitions.mjs";

// verifies: B-246674da
test("every settled list is checked against the tables that can produce its statuses", () => {
  assert.ok(SETTLED_SETS.length >= 4, "the four settled lists must all be covered");
  const names = SETTLED_SETS.map((set) => set.name).sort();
  assert.deepEqual(names, ["FINDING_CLOSED", "GOAL_TERMINAL", "IMPLEMENTATION_SETTLED", "WORK_SETTLED"]);
  for (const set of SETTLED_SETS) {
    assert.ok(Object.keys(set.tables).length >= 1, `${set.name} names no transition table`);
    assert.ok(set.statuses.length >= 1, `${set.name} is empty`);
  }
});

// verifies: B-246674da
test("the checked-in constants agree with the transition tables", () => {
  assert.deepEqual(settledDrift(), [], "a settled list names a status no transition table can produce");
});

// verifies: B-246674da, B-10a9c7e9
test("a list serving several node kinds is satisfied by any one of them", () => {
  // IMPLEMENTATION_SETTLED is applied to work items and to claim nodes, so
  // `resolved` is live for one kind and unreachable for the other by design.
  const shared = SETTLED_SETS.find((set) => Object.keys(set.tables).length > 1);
  assert.ok(shared, "no list serves more than one node kind");
  assert.ok(shared.statuses.includes("resolved"));
  const tables = Object.values(shared.tables);
  assert.equal(tables.some((table) => "resolved" in table), true);
  assert.equal(tables.every((table) => "resolved" in table), false, "the union rule would be untested if every table had it");
});

// verifies: B-246674da
test("a status no table can produce is reported, naming the list and the tables considered", () => {
  const drift = settledDrift([{
    name: "MADE_UP", statuses: ["done", "not_a_status"], tables: { WORK_TRANSITIONS: { done: [] } },
  }]);
  assert.equal(drift.length, 1, JSON.stringify(drift));
  assert.match(drift[0], /MADE_UP/);
  assert.match(drift[0], /not_a_status/);
  assert.match(drift[0], /WORK_TRANSITIONS/);
});

// verifies: B-246674da
test("a status reachable in only one of several tables is accepted", () => {
  const drift = settledDrift([{
    name: "SHARED",
    statuses: ["only_here"],
    tables: { A: { something: [] }, B: { only_here: [] } },
  }]);
  assert.deepEqual(drift, []);
});
