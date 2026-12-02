// Process designer: Rodney Willis
// Three prototype passes each found a status the controller can write that a
// hand-copied table could not name, and every one was a silent miscount rather
// than an error — the status simply rendered as nothing in particular. This is
// the check that makes that impossible: the app reads the controller's tables
// at runtime and fails when its own table cannot name something they produce.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { TONES, assertTonesMatchController, controllerStatuses, toneDrift } from "../lib/statuses.mjs";
import { buildTones, ungrouped } from "../lib/tones.mjs";

// verifies: B-94c9b8c2
test("no status name is written literally in the app — the keys are the controller's", () => {
  // CON-0002 says the vocabulary is imported at runtime, never transcribed. A
  // checked copy is still a copy: the table's KEYS now come from
  // controllerStatuses(), and only the tone assignment is authored.
  const table = buildTones(["satisfied", "blocked", "failed", "invalidated", "a_status_from_the_future"]);
  assert.deepEqual(Object.keys(table).sort(),
    ["a_status_from_the_future", "blocked", "failed", "invalidated", "satisfied"],
    "the tone table did not take its keys from the vocabulary it was given");
  // A status nobody has named yet renders as live work rather than as nothing.
  assert.equal(table.a_status_from_the_future, "live");
  // And the shipped table covers exactly the controller's vocabulary.
  assert.deepEqual(Object.keys(TONES).sort(), controllerStatuses().sort());
});

// verifies: B-94c9b8c2
test("the tone table is checked against the controller in both directions, at startup", () => {
  // The tone VALUES cannot be derived — "satisfied is good" is a presentation
  // decision that appears nowhere in transitions.mjs. What can be removed is
  // the table's authority over the VOCABULARY: the controller decides which
  // statuses exist, and this runs at import so a drifted table stops the app
  // rather than rendering a status as nothing in particular.
  assert.doesNotThrow(() => assertTonesMatchController(),
    "the shipped tone table has drifted from the controller's vocabulary");

  // And it is a real check, not a tautology: it catches both directions.
  const vocabulary = new Set(controllerStatuses());
  assert.ok([...Object.keys(TONES)].every((status) => vocabulary.has(status)),
    "the app names a status the controller cannot write");
  const drift = toneDrift([...vocabulary, "a_status_invented_tomorrow"]);
  assert.equal(drift.length, 1, "a status the controller gains tomorrow would not be caught");
  assert.match(drift[0], /a_status_invented_tomorrow/);
});

// verifies: B-94c9b8c2
test("the app reads the controller's own tables rather than a copy", () => {
  const statuses = controllerStatuses();
  // Sampled across the tables the controller actually keeps: goals, work items,
  // claims, findings, decisions, releases and ideas.
  for (const status of ["satisfied", "accepted", "cancelled", "migrated", "invalidated",
    "superseded", "waived", "resolved", "verified", "done", "ready", "proposed",
    "blocked", "failed", "rejected", "pending", "deployed", "parked", "discarded"]) {
    assert.ok(statuses.includes(status), `${status} is not reachable from the controller's tables`);
  }
  assert.ok(statuses.length >= 20, `only ${statuses.length} statuses found`);
});

// verifies: B-94c9b8c2
test("every status the controller can write has a tone", () => {
  assert.deepEqual(toneDrift(), [], "a status the controller can write has no tone in the app");
});

// verifies: B-94c9b8c2
test("no tone names a status the controller cannot write", () => {
  const statuses = new Set(controllerStatuses());
  const stale = Object.keys(TONES).filter((status) => !statuses.has(status));
  assert.deepEqual(stale, [], "the app names a status the controller cannot produce");
});

// verifies: B-94c9b8c2
test("a status the controller gains is reported until the app names it", () => {
  // Against the REBUILT table, not the old one. Asking `toneDrift` whether the
  // current table has a key for a status it was never built with proves only
  // that the key is missing — which is true and beside the point. What the
  // constraint is about is the table as it would actually be built: the new
  // status IS there, with the catch-all tone, and nothing about the key's
  // presence reveals that nobody judged what it means.
  const gained = [...controllerStatuses(), "quarantined"];
  const rebuilt = buildTones(gained);
  assert.equal(Object.hasOwn(rebuilt, "quarantined"), true,
    "deriving the keys is what makes this silent — the key is present");
  assert.equal(rebuilt.quarantined, "live",
    "and it takes the catch-all, which is indistinguishable from a judged live status");

  // So the check that catches it is the grouping one, not the key one.
  assert.deepEqual(ungrouped(gained), ["quarantined"],
    "a status no grouping claims was not reported");
  assert.throws(() => assertTonesMatchController(gained), /quarantined/,
    "startup accepted a status nobody had judged");

  // The real vocabulary has none outstanding.
  assert.deepEqual(ungrouped(), [], `these statuses have no authored tone: ${ungrouped()}`);
});

// verifies: B-e9333cb7
test("invalidated is its own tone, neither finished nor pending", () => {
  // The controller treats invalidated as still owed; the app shows it as its own
  // outcome rather than folding it into either neighbour. Drawing it is the
  // app's decision, which is why the tone lives here and not in the controller.
  assert.ok(TONES.invalidated, "invalidated has no tone");
  assert.notEqual(TONES.invalidated, TONES.done);
  assert.notEqual(TONES.invalidated, TONES.ready);
  assert.notEqual(TONES.invalidated, TONES.blocked);
});
