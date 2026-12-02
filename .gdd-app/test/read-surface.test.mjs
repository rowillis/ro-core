// Process designer: Rodney Willis
// WORK-0002: the reads the prototype's screens are drawn from. A screen cannot
// be built on a command the allowlist does not name, so these tests assert the
// admission itself — each read reachable, at T1, with the flags the controller
// actually accepts and nothing more — and then that the route reaches the real
// controller rather than only agreeing with itself.
import "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  READ_COMMANDS, WRITE_COMMANDS, TIER_T1, TIER_CONTROLLER,
  invoke, planInvocation, spawnArgv, tierOf,
} from "../lib/commands.mjs";

const WORKSPACE = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The prototype's four destinations and its detail screens read these.
const ADDED_READS = {
  releases: ["--history", "--release"],
  "release status": ["--release"],
  areas: ["--history"],
  outcomes: ["--area", "--goal", "--status", "--history"],
  "outcome show": ["--outcome"],
  cost: ["--goal", "--release", "--all"],
  "close-attempts": ["--goal", "--since"],
  "session report": ["--session", "--full"],
  "session status": ["--session"],
};

test("every read the prototype's screens need is admitted at T1", () => {
  // verifies: B-3654a219
  // verifies: B-7e8782bf
  // verifies: B-6d9d1a30
  for (const [command, flags] of Object.entries(ADDED_READS)) {
    assert.deepEqual(READ_COMMANDS[command], flags, `${command} flags`);
    assert.equal(tierOf(command), TIER_T1, `${command} tier`);
    assert.equal(Object.hasOwn(WRITE_COMMANDS, command), false, `${command} is a read`);
  }
});

test("status admits --full, which is the flag the goal screen's rows are behind", () => {
  // verifies: B-67003c84
  // verifies: B-3654a219
  // A flag absent from the list cannot be passed at all, so admitting it here
  // is what lets the screen ask for the rows rather than the counts.
  assert.deepEqual(READ_COMMANDS.status, ["--goal", "--full"]);
  const planned = planInvocation("status", ["--goal", "GOAL-2026-11-x", "--full"]);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.argv.includes("--full"), true);
  // `next` moved its own rows behind --full too, but no screen reads it, so
  // the flag stays off that list until one does.
  const refusal = planInvocation("next", ["--goal", "GOAL-2026-11-x", "--full"]);
  assert.equal(refusal.ok, false);
  assert.equal(refusal.code, "argument_not_allowed");
});

test("--text is not admitted on the reads that offer it", () => {
  // verifies: B-02faaa06
  // verifies: B-6d9d1a30
  // The app renders the controller's JSON. A text answer would have to be
  // parsed back into structure, which is the one thing this surface does not
  // do, so the flag is refused before a process starts.
  for (const command of ["cost", "release status", "releases", "outcomes"]) {
    const refusal = planInvocation(command, ["--text"]);
    assert.equal(refusal.ok, false, command);
    assert.equal(refusal.code, "argument_not_allowed", command);
  }
});

test("a read reaches the real controller and comes back as its own answer", () => {
  // verifies: B-a99cd19c
  for (const command of ["releases", "areas", "outcomes", "close-attempts"]) {
    const result = invoke(WORKSPACE, command, []);
    assert.equal(result.ok, true, `${command}: ${JSON.stringify(result).slice(0, 300)}`);
  }
});

test("a read's refusal is the controller's own, carrying its code", () => {
  // verifies: B-a99cd19c
  const result = invoke(WORKSPACE, "release status", ["--release", "REL-does-not-exist"]);
  assert.equal(result.ok, false);
  assert.equal(typeof result.code, "string");
  assert.notEqual(result.code, "command_not_allowed");
});

test("session resume is gated by the controller, not by this app", () => {
  // verifies: B-7e8782bf
  // verifies: B-e8d7bc10
  // verifies: B-6d9d1a30
  assert.equal(tierOf("session resume"), TIER_CONTROLLER);
  assert.deepEqual(WRITE_COMMANDS["session resume"].flags, ["--session", "--interval-seconds", "--approved-by"]);
  const planned = planInvocation("session resume", ["--session", "S-1", "--interval-seconds", "3600"]);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  const argv = spawnArgv(WORKSPACE, planned, "Rodney Willis");
  assert.deepEqual(argv.slice(-2), ["--approved-by", "Rodney Willis"]);
  // Before a person is named the line is honestly a prefix: no placeholder
  // stands where the name will go.
  assert.equal(spawnArgv(WORKSPACE, planned).includes("--approved-by"), false);
});

test("answering a decision can carry the interval that answer restarts", () => {
  // verifies: B-3654a219
  const planned = planInvocation("decide answer", [
    "--node", "DEC-0001", "--choice", "resume", "--rationale", "the stretch continues",
    "--restart-interval", "--interval-seconds", "7200",
  ]);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  assert.equal(planned.argv.includes("--restart-interval"), true);
  assert.deepEqual(planned.argv.slice(-2), ["--interval-seconds", "7200"]);
});
