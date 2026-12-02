// Process designer: Rodney Willis
// The typed pieces a goal test assessment reads: the closed table of selection
// refusals that mean the goal's tests cannot be observed, and the read-only
// snapshot of a goal's newest test attempt with the trust of each field.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ControllerError, fingerprint } from "../lib/core.mjs";
import { goalTestObservation, selectTargetedTests, WAIVABLE_SELECTION_CAUSES, waivableSelectionCause } from "../lib/testruns.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const GOAL = "GOAL-2026-11-probe";
const RUN = "RUN-20261117T000000Z-0000abcd";

function refusal(code, details) {
  return new ControllerError(code, "probe", details);
}

function evidenceNode(id, attributes) {
  return { id, type: "evidence", attributes: { kind: "test_run", run_id: RUN, commit: "a".repeat(40), dirty: false, ...attributes } };
}

function recorded(id, node, verdict, { tamper = false } = {}) {
  const { inadmissible_reason: _reason, ...attributes } = node.attributes;
  return {
    id, type: "evidence.recorded",
    payload: { kind: "test_run", subject_id: GOAL, node_id: node.id, verdict, run_fingerprint: "f".repeat(64),
      evidence_fingerprint: tamper ? "0".repeat(64) : fingerprint({ ...attributes, admissible: true }) },
  };
}

function observe(events, nodes, goal = {}) {
  const workspace = fixtureDir("gdd-assessment-");
  return goalTestObservation({ workspace, processRoot }, { goalId: GOAL, goal: { targeted_run_required: true, ...goal }, events, graph: { nodes } });
}

// verifies: B-48bb2bf9
test("only listed code and cause pairs read as an unobservable goal test requirement", () => {
  for (const [code, causes] of Object.entries(WAIVABLE_SELECTION_CAUSES)) {
    for (const cause of causes) assert.equal(waivableSelectionCause(refusal(code, { cause })), cause);
  }
  assert.deepEqual(Object.keys(WAIVABLE_SELECTION_CAUSES).sort(), ["test_command_unconfigured", "test_selection_unavailable"]);
  assert.equal(waivableSelectionCause(refusal("test_selection_unavailable", { cause: "goal_base_commit_invalid" })), null);
  assert.equal(waivableSelectionCause(refusal("test_selection_unavailable", {})), null);
  assert.equal(waivableSelectionCause(refusal("test_selection_unavailable", { cause: "made_up" })), null);
  assert.equal(waivableSelectionCause(refusal("test_command_unconfigured", { cause: "whole_suite_only" })), null);
  assert.equal(waivableSelectionCause(refusal("test_paths_invalid", { cause: "command_unconfigured" })), null);
  assert.equal(waivableSelectionCause(refusal("test_selection_unavailable", { cause: ["command_unconfigured"] })), null);
  assert.equal(waivableSelectionCause(refusal("test_selection_unavailable", { cause: "toString" })), null);
  assert.equal(waivableSelectionCause(refusal("toString", { cause: "toString" })), null);
  const lookalike = Object.assign(new Error("probe"), { code: "test_selection_unavailable", details: { cause: "whole_suite_only" } });
  assert.equal(waivableSelectionCause(lookalike), null);
  assert.equal(waivableSelectionCause(null), null);
});

// verifies: B-48bb2bf9
test("a goal without a usable base commit refuses with a cause the waiver table excludes", () => {
  const workspace = fixtureDir("gdd-assessment-");
  execFileSync("git", ["init", "--quiet", workspace]);
  assert.throws(() => selectTargetedTests(workspace, processRoot, { base_commit: "not-a-commit" }), (error) => {
    assert.equal(error.code, "test_selection_unavailable");
    assert.equal(error.details.cause, "goal_base_commit_invalid");
    assert.equal(waivableSelectionCause(error), null);
    return true;
  });
});

// verifies: B-48bb2bf9, B-67003c84
test("a goal with no test attempt has no observation and no known failure", () => {
  const observed = observe([{ id: "E1", type: "goal.started", payload: {} }], []);
  assert.deepEqual(observed, { observation_status: "none", newest_attempt: null, known_failure: null });
});

// verifies: B-48bb2bf9, B-67003c84
test("the newest attempt is reported even when it failed after an older pass", () => {
  const passed = evidenceNode("EVID-0001", {});
  const failed = evidenceNode("EVID-0002", {});
  const observed = observe([recorded("E1", passed, "pass"), recorded("E2", failed, "fail")], [passed, failed]);
  assert.equal(observed.newest_attempt.evidence_id, "EVID-0002");
  assert.deepEqual(observed.newest_attempt.verdict, { value: "fail", trust: "authenticated" });
  assert.deepEqual(observed.newest_attempt.run_id, { value: RUN, trust: "authenticated" });
  assert.equal(observed.newest_attempt.run_record, "missing");
  assert.deepEqual(observed.newest_attempt.completion, { value: null, trust: "unknown" });
  assert.equal(observed.observation_status, "unverified");
  assert.deepEqual(observed.known_failure, { source_event: "E2", evidence_id: "EVID-0002", run_id: RUN, standing: "current" });
});

// verifies: B-48bb2bf9, B-67003c84
test("a failure followed by a pass is historical", () => {
  const failed = evidenceNode("EVID-0001", {});
  const passed = evidenceNode("EVID-0002", {});
  const observed = observe([recorded("E1", failed, "fail"), recorded("E2", passed, "pass")], [failed, passed]);
  assert.equal(observed.known_failure.standing, "historical");
  assert.equal(observed.newest_attempt.evidence_id, "EVID-0002");
});

// verifies: B-48bb2bf9, B-67003c84
test("an evidence node that no longer matches its receipt authenticates none of its run facts", () => {
  const node = evidenceNode("EVID-0001", {});
  const observed = observe([recorded("E1", node, "pass", { tamper: true })], [node]);
  for (const field of ["run_id", "commit", "dirty", "completion"]) assert.deepEqual(observed.newest_attempt[field], { value: null, trust: "unverified" });
  assert.deepEqual(observed.newest_attempt.verdict, { value: "pass", trust: "authenticated" });
  assert.equal(observed.newest_attempt.run_record, "unverified");
  const missing = observe([recorded("E1", node, "pass")], []);
  assert.deepEqual(missing.newest_attempt.run_id, { value: null, trust: "unknown" });
  assert.deepEqual(missing.newest_attempt.completion, { value: null, trust: "unknown" });
});

// verifies: B-48bb2bf9, B-67003c84
test("an inadmissible ruling is reported from the newest rejection and leaves the receipt authenticated", () => {
  const node = evidenceNode("EVID-0001", { admissible: false, inadmissible_reason: "second" });
  const observed = observe([
    recorded("E1", evidenceNode("EVID-0001", {}), "pass"),
    { id: "E2", type: "evidence.rejected", payload: { node_id: "EVID-0001", reason: "first" } },
    { id: "E3", type: "evidence.rejected", payload: { node_id: "EVID-0001", reason: "second" } },
  ], [node]);
  assert.equal(observed.newest_attempt.admissible, false);
  assert.equal(observed.newest_attempt.inadmissible_reason, "second");
  assert.equal(observed.newest_attempt.ruling_event, "E3");
  assert.deepEqual(observed.newest_attempt.run_id, { value: RUN, trust: "authenticated" });
});

// verifies: B-2f5b07fa, B-67003c84
test("a whole-suite attempt counts only on a registry goal, and missing bytes leave its verdict unknown", () => {
  const event = { id: "E1", type: "registry.updated", payload: { action: "test_all", run_id: RUN, run_fingerprint: "f".repeat(64) } };
  assert.equal(observe([event], []).observation_status, "none");
  const observed = observe([event], [], { targeted_run_required: false, test_registry_required: true });
  assert.deepEqual(observed.newest_attempt.run_id, { value: RUN, trust: "authenticated" });
  assert.deepEqual(observed.newest_attempt.verdict, { value: null, trust: "unknown" });
  assert.equal(observed.newest_attempt.run_record, "missing");
  assert.equal(observed.known_failure, null);
});

// verifies: B-48bb2bf9, B-2f5b07fa
test("attempts for other subjects, other kinds and unrecognized event forms are not goal test attempts", () => {
  const node = evidenceNode("EVID-0001", {});
  const other = recorded("E1", node, "fail");
  const observed = observe([
    { ...other, payload: { ...other.payload, subject_id: "GOAL-2026-11-other" } },
    { ...other, id: "E2", payload: { ...other.payload, kind: "review" } },
    { ...other, id: "E3", payload: { ...other.payload, node_id: 7 } },
    { id: "E4", type: "registry.updated", payload: { action: "added", run_id: RUN } },
    { id: "E5", type: "evidence.recorded" },
  ], [node], { test_registry_required: true });
  assert.equal(observed.observation_status, "none");
});
