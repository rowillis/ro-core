// Process designer: Rodney Willis
// Preferences are per browser and must never be able to break a screen. Every
// reader here is handed a storage that throws, a value from a different
// version of this app, or a value a person could not have typed, and must
// still answer something a screen can render.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  readChoice,
  KEYS, STORAGE_PREFIX, readApprover, readFlag, readSet,
  readRaw, removeRaw, writeApprover, writeFlag, writeRaw, writeSet,
} from "../client/store.js";
import { fakeStorage } from "./dom-fake.mjs";

// verifies: B-9bdd9705
test("every key is namespaced, so another app on this origin cannot collide", () => {
  const store = fakeStorage();
  writeFlag(KEYS.showFinished, true, store);
  assert.deepEqual([...store.map.keys()], [`${STORAGE_PREFIX}${KEYS.showFinished}`]);
  assert.equal(STORAGE_PREFIX, "gdd-app.");
});

// verifies: B-9bdd9705
test("a flag round-trips and an absent flag takes the caller's default", () => {
  const store = fakeStorage();
  assert.equal(readFlag(KEYS.needsCollapsed, true, store), true);
  assert.equal(readFlag(KEYS.needsCollapsed, false, store), false);
  writeFlag(KEYS.needsCollapsed, false, store);
  assert.equal(readFlag(KEYS.needsCollapsed, true, store), false);
  writeFlag(KEYS.needsCollapsed, true, store);
  assert.equal(readFlag(KEYS.needsCollapsed, false, store), true);
});

// verifies: B-9bdd9705
test("a flag value this app did not write is not guessed at", () => {
  // The one unrecognised form a flag can be handed: anything but "1" or "0".
  for (const stored of ["true", "yes", "", "01", "null", "{}"]) {
    const store = fakeStorage({ seed: { [`${STORAGE_PREFIX}${KEYS.showFinished}`]: stored } });
    assert.equal(readFlag(KEYS.showFinished, true, store), true, stored);
    assert.equal(readFlag(KEYS.showFinished, false, store), false, stored);
  }
});

// verifies: B-9bdd9705
test("storage that throws on every call still answers the default", () => {
  const store = fakeStorage({ fail: true });
  assert.equal(readFlag(KEYS.showFinished, true, store), true);
  assert.deepEqual([...readSet(KEYS.threadsCollapsed, store)], []);
  assert.equal(readApprover(store), "");
  assert.equal(readRaw(KEYS.release, null, store), null);
  // A write that cannot be stored is not an error a screen has to handle.
  writeFlag(KEYS.showFinished, false, store);
  writeSet(KEYS.threadsCollapsed, new Set(["a"]), store);
  writeApprover("Rodney Willis", store);
  removeRaw(KEYS.release, store);
});

// verifies: B-9bdd9705
test("a collapsed set round-trips and a non-array is discarded", () => {
  const store = fakeStorage();
  writeSet(KEYS.threadsCollapsed, new Set(["IDEA-a", "GOAL-b"]), store);
  assert.deepEqual([...readSet(KEYS.threadsCollapsed, store)].sort(), ["GOAL-b", "IDEA-a"]);
  // The unrecognised forms: anything that is not a JSON array reads as the
  // empty set rather than collapsing every thread or throwing on a screen.
  for (const stored of ['{"not":"array"}', "not json at all", "[1,2,3]", "null", '"IDEA-a"', "[}"]) {
    const bad = fakeStorage({ seed: { [`${STORAGE_PREFIX}${KEYS.threadsCollapsed}`]: stored } });
    assert.deepEqual([...readSet(KEYS.threadsCollapsed, bad)], [], stored);
  }
  // A mixed array keeps the ids it can use; a number was never a thread id.
  const mixed = fakeStorage({ seed: { [`${STORAGE_PREFIX}${KEYS.threadsCollapsed}`]: '["IDEA-a",7]' } });
  assert.deepEqual([...readSet(KEYS.threadsCollapsed, mixed)], ["IDEA-a"]);
});

// verifies: B-f6516d05, B-9bdd9705
test("the remembered name is trimmed, capped, and refused if it holds a control character", () => {
  const store = fakeStorage();
  writeApprover("  Rodney Willis  ", store);
  assert.equal(readApprover(store), "Rodney Willis");
  // This value reaches the controller as --approved-by. A name that could
  // carry a newline is not a name, and the app refuses to remember it.
  const nasty = fakeStorage({ seed: { [`${STORAGE_PREFIX}${KEYS.approver}`]: "Rod\u0007ney" } });
  assert.equal(readApprover(nasty), "");
  const newline = fakeStorage({ seed: { [`${STORAGE_PREFIX}${KEYS.approver}`]: "Rodney\nWillis" } });
  assert.equal(readApprover(newline), "");
  // Over the cap is refused, not silently truncated: half a person's name
  // prefilled into --approved-by would be worse than an empty field.
  const long = fakeStorage({ seed: { [`${STORAGE_PREFIX}${KEYS.approver}`]: "R".repeat(400) } });
  assert.equal(readApprover(long), "");
  assert.equal(writeApprover("R".repeat(400), fakeStorage()), false);
});

// verifies: B-f6516d05
test("writing an empty name forgets the old one rather than storing a blank", () => {
  const store = fakeStorage();
  writeApprover("Rodney Willis", store);
  writeApprover("   ", store);
  assert.equal(readApprover(store), "");
  assert.equal(store.map.get(`${STORAGE_PREFIX}${KEYS.approver}`) ?? null, null);
});

// verifies: B-9bdd9705
test("the selected release is remembered as itself and can be cleared", () => {
  const store = fakeStorage();
  writeRaw(KEYS.release, "REL-2026-11-bug-bash", store);
  assert.equal(readRaw(KEYS.release, null, store), "REL-2026-11-bug-bash");
  removeRaw(KEYS.release, store);
  assert.equal(readRaw(KEYS.release, null, store), null);
});

// verifies: B-9bdd9705
test("a remembered choice must be in the caller's set, or the default stands", () => {
  const store = fakeStorage();
  const allowed = ["open", "unclaimed", "all"];
  assert.equal(readChoice(KEYS.defectFilter, allowed, "open", store), "open");
  writeRaw(KEYS.defectFilter, "unclaimed", store);
  assert.equal(readChoice(KEYS.defectFilter, allowed, "open", store), "unclaimed");
  // A value an older version of this app wrote, or a value typed in by hand.
  writeRaw(KEYS.defectFilter, "fixed-recently", store);
  assert.equal(readChoice(KEYS.defectFilter, allowed, "open", store), "open");
  // An empty set keeps nothing, which is the caller's problem to notice, not
  // a reason to invent a choice.
  assert.equal(readChoice(KEYS.defectFilter, [], "open", store), "open");
  assert.equal(readChoice(KEYS.defectFilter, undefined, "open", store), "open");
  assert.equal(readChoice(KEYS.defectFilter, allowed, "open", fakeStorage({ fail: true })), "open");
});
