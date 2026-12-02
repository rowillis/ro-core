// Process designer: Rodney Willis
// The goal test registry's stored form: schemas/test-registry.schema.json holds
// a record to closed forms, PASS and FAIL can only be written with a run behind
// them, and the path, goal field and contract section name the same thing.
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { generateContract } from "../lib/contract.mjs";
import { paths } from "../lib/core.mjs";
import { validateAgainst } from "../lib/schema.mjs";

const processRoot = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const SCHEMA = "test-registry.schema.json";
const NOW = "2026-11-05T03:40:00Z";
const DIGEST = "a".repeat(64);
const COMMIT = "b".repeat(40);
const RUN = {
  run_id: "RUN-20261105T034000Z-bbbbbbbb", evidence_id: "EVD-0001", invocation_id: "inv-1",
  commit: COMMIT, dirty: false, inputs_digest: DIGEST,
};
const DETAIL = { reason: null, behaviors: [], paths: [], attribution: null };
const REASON = "no tests exercise this documentation-only goal";

function transition(overrides = {}) {
  return { at: NOW, from: null, to: "PENDING", cause: "selected", by: "agent", run: null, detail: DETAIL, ...overrides };
}

function passed(overrides = {}) {
  return transition({
    from: "PENDING", to: "PASS", cause: "run_pass", by: "controller", run: RUN,
    detail: { ...DETAIL, attribution: "case" }, ...overrides,
  });
}

function entry(overrides = {}) {
  return {
    entry_id: "T-0a1b2c3d",
    identity: { kind: "test", file: "src/a.test.mjs", title: "a passes" },
    status: "PENDING",
    selection_source: "agent",
    verifies: ["B-0a1b2c3d"],
    test_digest: DIGEST,
    history: [transition()],
    ...overrides,
  };
}

function registry(overrides = {}) {
  return {
    schema_version: "1.0",
    goal_id: "GOAL-2026-11-goal-test-registry",
    revision: 1,
    digest: DIGEST,
    created_at: NOW,
    updated_at: NOW,
    initial_selection: { by: "agent", at: NOW, kind: "agent", reason: null, imported_run_id: null },
    entries: [entry()],
    removed: [],
    ...overrides,
  };
}

function accepted(record) {
  assert.deepEqual(validateAgainst(processRoot, SCHEMA, record, "registry"), []);
}

function refused(record) {
  assert.notDeepEqual(validateAgainst(processRoot, SCHEMA, record, "registry"), []);
}

// verifies: none — the stored form only; nothing in the controller writes it yet
test("a record holding every identity form and every recorded status is accepted", () => {
  accepted(registry());
  accepted(registry({ entries: [], initial_selection: { by: "agent", at: NOW, kind: "empty", reason: REASON, imported_run_id: null } }));
  accepted(registry({
    entries: [
      entry({ status: "PASS", history: [transition(), passed()] }),
      entry({
        entry_id: "T-1a1b2c3d",
        identity: { kind: "test", file: "tests/test_a.py", listed_id: "tests/test_a.py::test_a" },
        status: "FAIL",
        selection_source: "controller",
        history: [
          transition({ cause: "controller_added", by: "controller", detail: { ...DETAIL, behaviors: ["B-0a1b2c3d"], paths: ["src/a.py"] } }),
          passed({ to: "FAIL", cause: "run_fail" }),
        ],
      }),
      entry({
        entry_id: "T-2a1b2c3d",
        identity: { kind: "group", files: ["a.sh", "b.sh"], entry_pattern: "**/*.sh" },
        status: "PASS",
        selection_source: "migration",
        verifies: [],
        test_digest: null,
        history: [passed({ from: null, cause: "migrated", detail: { ...DETAIL, attribution: "group_exit" } })],
      }),
    ],
    removed: [entry({
      entry_id: "T-3a1b2c3d",
      status: "REMOVED",
      history: [transition(), transition({ from: "PENDING", to: "REMOVED", cause: "removed", detail: { ...DETAIL, reason: REASON } })],
    })],
  }));
});

// verifies: none — the stored form only; nothing in the controller writes it yet
test("an unrecognized form anywhere in a record is refused", () => {
  refused(registry({ schema_version: "2.0" }));
  refused(registry({ surprise: true }));
  refused(registry({ revision: 0 }));
  refused(registry({ digest: "short" }));
  refused(registry({ entries: [entry({ status: "SKIPPED" })] }));
  refused(registry({ entries: [entry({ status: "REMOVED" })] }));
  refused(registry({ entries: [entry({ entry_id: "0a1b2c3d" })] }));
  refused(registry({ entries: [entry({ selection_source: "scheduler" })] }));
  refused(registry({ entries: [entry({ verifies: ["WORK-0001"] })] }));
  refused(registry({ entries: [entry({ extra: 1 })] }));
  refused(registry({ entries: [entry({ history: [] })] }));
  refused(registry({ entries: [entry({ history: [transition({ cause: "because" })] })] }));
  refused(registry({ entries: [entry({ history: [transition({ by: "scheduler" })] })] }));
  refused(registry({ entries: [entry({ history: [transition({ from: "REMOVED" })] })] }));
  refused(registry({ entries: [entry({ history: [transition({ detail: { ...DETAIL, attribution: "guess" } })] })] }));
  refused(registry({ removed: [entry()] }));
});

// verifies: none — the stored form only; nothing in the controller writes it yet
test("a test or group identity has exactly one addressable form", () => {
  const identity = (value) => registry({ entries: [entry({ identity: value })] });
  refused(identity({ kind: "test", file: "a.test.mjs" }));
  refused(identity({ kind: "test", title: "a" }));
  refused(identity({ kind: "test", file: "a.test.mjs", title: "a", listed_id: "a" }));
  refused(identity({ kind: "test", file: "/abs/a.test.mjs", title: "a" }));
  refused(identity({ kind: "test", file: "../a.test.mjs", title: "a" }));
  refused(identity({ kind: "test", file: "src\\a.test.mjs", title: "a" }));
  refused(identity({ kind: "test", file: "a.test.mjs", title: "" }));
  const group = (value) => registry({ entries: [entry({ verifies: [], identity: value })] });
  accepted(group({ kind: "group", files: ["a.sh"], entry_pattern: "*" }));
  refused(group({ kind: "group", files: [], entry_pattern: "*" }));
  refused(group({ kind: "group", files: ["a.sh", "a.sh"], entry_pattern: "*" }));
  refused(group({ kind: "group", files: ["a.sh"] }));
  refused(group({ kind: "group", file: "a.sh", title: "a", files: ["a.sh"], entry_pattern: "*" }));
  refused(group({ kind: "suite", files: ["a.sh"], entry_pattern: "*" }));
  refused(registry({ entries: [entry({ identity: { kind: "group", files: ["a.sh"], entry_pattern: "*" } })] }));
});

// verifies: none — the stored form only; nothing in the controller writes it yet
test("a PASS or FAIL transition without a run behind it, or written by an agent, is refused", () => {
  const history = (last) => registry({ entries: [entry({ status: last.to, history: [transition(), last] })] });
  accepted(history(passed()));
  accepted(history(passed({ by: "human", run: { ...RUN, evidence_id: null } })));
  refused(history(passed({ run: null })));
  refused(history(passed({ by: "agent" })));
  refused(history(passed({ cause: "agent_affected" })));
  refused(history(passed({ detail: DETAIL })));
  refused(history(passed({ detail: { ...DETAIL, attribution: "none" } })));
  refused(history(transition({ from: "PENDING", to: "PENDING", cause: "run_pass" })));
  refused(history(transition({ from: "PENDING", to: "PENDING", cause: "run_fail" })));
  refused(history(passed({ run: { ...RUN, inputs_digest: "short" } })));
  refused(history(passed({ run: { ...RUN, commit: "HEAD" } })));
  refused(history(passed({ run: { ...RUN, run_id: "latest" } })));
  const { dirty: _dirty, ...withoutDirty } = RUN;
  refused(history(passed({ run: withoutDirty })));
});

// verifies: none — the stored form only; nothing in the controller writes it yet
test("the initial selection states its reason exactly when no list or no import stands behind it", () => {
  const selection = (fields) => registry({ initial_selection: { by: "agent", at: NOW, reason: null, imported_run_id: null, ...fields } });
  accepted(selection({ kind: "agent" }));
  accepted(selection({ kind: "empty", reason: REASON }));
  accepted(selection({ kind: "migrated", imported_run_id: RUN.run_id }));
  accepted(selection({ kind: "migrated_pending", reason: REASON }));
  refused(selection({ kind: "empty" }));
  refused(selection({ kind: "empty", reason: "too short" }));
  refused(selection({ kind: "migrated_pending" }));
  refused(selection({ kind: "agent", reason: REASON }));
  refused(selection({ kind: "migrated" }));
  refused(selection({ kind: "agent", imported_run_id: RUN.run_id }));
  refused(selection({ kind: "guess" }));
});

// verifies: none — the stored form only; nothing in the controller writes it yet
test("the goal snapshot declares test_registry_required as a boolean and the registry path has its contract note", () => {
  const goal = JSON.parse(readFileSync(join(processRoot, "schemas/goal.schema.json"), "utf8"));
  assert.equal(goal.properties.test_registry_required.type, "boolean");
  assert.equal(goal.required.includes("test_registry_required"), false);
  assert.equal(paths.registry("w", "GOAL-x").replaceAll("\\", "/"), "w/.gdd/goals/GOAL-x/registry.json");
  const contract = generateContract(processRoot);
  assert.equal(contract.artifacts.files.registry.schema, SCHEMA);
  assert.equal(contract.artifacts.files.registry.path, ".gdd/goals/<id>/registry.json");
  assert.ok(contract.schemas[SCHEMA]);
});

// verifies: none — the stored form only; nothing in the controller writes it yet
test("the command contract documents the registry commands, every refusal and every closed cause", () => {
  const text = readFileSync(join(processRoot, "controller/command-contract.md"), "utf8");
  const start = text.indexOf("### Goal test registry");
  assert.notEqual(start, -1, "section is present");
  const section = text.slice(start, text.indexOf("\n### ", start + 1));
  for (const word of [
    "test registry show", "test registry init", "test registry add", "test registry pending", "test registry remove",
    "registry_exists", "no_such_test", "ambiguous_test", "test_command_unconfigured", "registry_run_requires_human",
    "registry_missing", "registry_unreadable", "tests_pending", "tests_failed", "test_run_unreadable", "registry_stale",
    "no_active_goal", "branch_mismatch", "goal_not_in_flight", "superseded_results",
    "registry.updated", "test_registry_required", "test all", "release verify",
  ]) assert.ok(section.includes(word), word);
  const schema = JSON.parse(readFileSync(join(processRoot, `schemas/${SCHEMA}`), "utf8"));
  for (const cause of [...schema.$defs.observed_transition.properties.cause.enum, ...schema.$defs.unobserved_cause.enum]) assert.ok(section.includes(`\`${cause}\``), cause);
});
