// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readTimestamp } from "../lib/timestamp.mjs";
import { roleFor, transitionAllowed, transitionsFor } from "../lib/transitions.mjs";

// verifies: B-741b00b7, B-84fc6aea
test("inherited object names are not capability or node names", () => {
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    assert.equal(roleFor(name), null);
    assert.equal(transitionsFor(name), null);
    assert.equal(transitionAllowed({}, name, "ready"), false);
  }
  assert.equal(roleFor("missing-capability"), null);
  assert.equal(transitionsFor("missing-kind"), null);
  assert.equal(transitionsFor("success_criterion"), transitionsFor("constraint"));
});

// verifies: B-5bd1287f
test("date-time reader rejects impossible fields", () => {
  for (const value of ["2026-02-30T00:00:00Z", "2026-13-01T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:00:00+25:00"]) assert.equal(readTimestamp(value), null);
  assert.notEqual(readTimestamp("2028-02-29T00:00:00Z"), null);
});

const runner = fileURLToPath(new URL("./validate.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("../", import.meta.url));
const timestamp = "2026-08-07T00:00:00Z";

function baseWorkspace() {
  const workspace = fixtureDir("gdd-validator-");
  const goalRoot = join(workspace, ".gdd/goals/GOAL-0001");
  mkdirSync(goalRoot, { recursive: true });
  const goal = {
    schema_version: "1.0", id: "GOAL-0001", title: "Verify validator",
    outcome: "Every applicable predicate is executed deterministically.",
    success: [{ id: "SC-0001", statement: "The validator reports the expected result." }],
    constraints: [{ id: "CON-0001", statement: "No Python runtime is used." }],
    scope: { in: ["validator", "user interface"], out: [] },
    risk: { level: "high", triggers: ["trust_boundary_or_regulated_data_change", "stateful_or_high_consequence_delivery", "user_facing_interaction_change"] },
    authority: { autonomous_repairs: true, scope_change: "human", final_acceptance: "computed", preauthorized_actions: [] },
    status: "active", branch: "goal/goal-0001-verify-validator", created_at: timestamp, updated_at: timestamp,
  };
  const node = (id, type, title, status, attributes) => ({ id, type, title, status, attributes, created_at: timestamp, updated_at: timestamp });
  const graph = {
    schema_version: "1.0", goal_id: "GOAL-0001",
    nodes: [
      node("GOAL-0001", "goal", goal.title, "active", { outcome: goal.outcome }),
      node("SC-0001", "success_criterion", goal.success[0].statement, "pending", { statement: goal.success[0].statement }),
      node("CON-0001", "constraint", goal.constraints[0].statement, "pending", { statement: goal.constraints[0].statement }),
    ],
    edges: [
      { source: "SC-0001", target: "GOAL-0001", relation: "derived_from", created_at: timestamp },
      { source: "CON-0001", target: "GOAL-0001", relation: "derived_from", created_at: timestamp },
    ],
    next_sequences: { WORK: 1, EVD: 1, FIND: 1, DEC: 1 },
  };
  writeFileSync(join(goalRoot, "goal.json"), JSON.stringify(goal, null, 2) + "\n");
  writeFileSync(join(goalRoot, "graph.json"), JSON.stringify(graph, null, 2) + "\n");
  writeFileSync(join(goalRoot, "events.jsonl"), JSON.stringify({ schema_version: "1.0", id: "EVT-000001", goal_id: "GOAL-0001", type: "goal.created", timestamp, actor: "test", operation_id: "test-create-0001", payload: {} }) + "\n");
  writeFileSync(join(workspace, ".gdd/context.json"), JSON.stringify({ schema_version: "1.0", active_goal: "GOAL-0001", updated_at: timestamp }, null, 2) + "\n");
  return { workspace, goalRoot, goal, graph, node };
}

function run(workspace) {
  return spawnSync(process.execPath, [runner, "--process-root", processRoot, "--workspace", workspace, "--goal", "GOAL-0001"], { encoding: "utf8" });
}

function writeIdea(workspace, id, overrides = {}) {
  const root = join(workspace, ".gdd/ideas", id);
  mkdirSync(root, { recursive: true });
  const idea = {
    schema_version: "1.0", id, title: `Idea ${id}`, status: "open", revision: 1,
    need: "A real need should be evaluated before goal commitment.",
    beneficiaries: [], desired_outcomes: [], signals: [], assumptions: [], open_questions: [],
    constraints: [], risks: [], solution_options: [], evaluations: [], specifications: [],
    plan_ids: [], goal_ids: [], source: "test",
    next_sequences: { SIG: 1, ASM: 1, Q: 1, OPT: 1, EVAL: 1, SPEC: 1, PLAN: 1 },
    created_at: timestamp, updated_at: timestamp,
    ...overrides,
  };
  const event = { schema_version: "1.0", id: "EVT-000001", idea_id: id, type: "idea.captured", timestamp, actor: "test", operation_id: `capture-${id.toLowerCase()}`, payload: { title: idea.title } };
  writeFileSync(join(root, "idea.json"), JSON.stringify(idea, null, 2) + "\n");
  writeFileSync(join(root, "events.jsonl"), JSON.stringify(event) + "\n");
  return { root, idea, event };
}

test("process package and canonical examples validate", () => {
  const result = spawnSync(process.execPath, [runner, "--process-root", processRoot, "--workspace", fixtureDir("gdd-empty-"), "--all", "--allow-empty"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

// verifies: B-b53a0244
test("all applicable evidence predicates fail then pass", () => {
  const fixture = baseWorkspace();
  let result = run(fixture.workspace);
  assert.equal(result.status, 1);
  const failed = JSON.parse(result.stdout).goals[0].checks.filter((item) => item.applicable && !item.passed).map((item) => item.id);
  for (const id of ["criterion_evidence", "constraint_evidence", "independent_review", "trust_boundary", "recovery", "accessibility"]) assert.ok(failed.includes(id), id);

  const fingerprintFor = (subject) => execFileSync(process.execPath, [runner, "--workspace", fixture.workspace, "--goal", "GOAL-0001", "--fingerprint", subject], { encoding: "utf8" }).trim();
  const kinds = [
    ["SC-0001", "test"], ["CON-0001", "compatibility"], ["SC-0001", "specialist_review"],
    ["SC-0001", "security_review"], ["SC-0001", "recovery"], ["SC-0001", "accessibility"],
  ];
  for (const [subject, kind] of kinds) {
    const id = `EVD-${String(fixture.graph.next_sequences.EVD++).padStart(4, "0")}`;
    fixture.graph.nodes.push(fixture.node(id, "evidence", `${kind}: ${subject}`, "verified", { subject_id: subject, verdict: "pass", kind, reference: `test/${kind}`, fingerprint: fingerprintFor(subject), observed_at: timestamp, admissible: true }));
    fixture.graph.edges.push({ source: id, target: subject, relation: "verifies", created_at: timestamp });
  }
  fixture.graph.nodes.find((node) => node.id === "SC-0001").status = "verified";
  fixture.graph.nodes.find((node) => node.id === "CON-0001").status = "verified";
  writeFileSync(join(fixture.goalRoot, "graph.json"), JSON.stringify(fixture.graph, null, 2) + "\n");
  result = run(fixture.workspace);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  // 18, not 15: certification_required, from_defect_resolution and usage_recorded
  // all run (usage_recorded inapplicable with no run.finished) on this
  // hand-built fixture, which names no plan or defect and carries no
  // certification_required stamp; the 15 include preserved_behavior_conflicts
  // beside preserved_behavior_defects.
  assert.equal(JSON.parse(result.stdout).goals[0].checks.length, 18);
});

// verifies: B-4f8b095e, B-8b523c8d
test("invalidation and deployed-release evidence are enforced", () => {
  const fixture = baseWorkspace();
  fixture.goal.risk = { level: "lightweight", triggers: [] };
  fixture.goal.constraints = [];
  fixture.graph.nodes = fixture.graph.nodes.filter((node) => node.id !== "CON-0001");
  fixture.graph.edges = fixture.graph.edges.filter((edge) => edge.source !== "CON-0001" && edge.target !== "CON-0001");
  writeFileSync(join(fixture.goalRoot, "goal.json"), JSON.stringify(fixture.goal, null, 2) + "\n");
  const hash = execFileSync(process.execPath, [runner, "--workspace", fixture.workspace, "--goal", "GOAL-0001", "--fingerprint", "SC-0001"], { encoding: "utf8" }).trim();
  fixture.graph.nodes.find((node) => node.id === "SC-0001").status = "verified";
  fixture.graph.nodes.push(fixture.node("EVD-0001", "evidence", "test", "verified", { subject_id: "SC-0001", verdict: "pass", kind: "test", reference: "test/result", fingerprint: hash, observed_at: timestamp, admissible: true }));
  fixture.graph.edges.push({ source: "EVD-0001", target: "SC-0001", relation: "verifies", created_at: timestamp });
  fixture.graph.nodes.find((node) => node.id === "SC-0001").status = "invalidated";
  writeFileSync(join(fixture.goalRoot, "graph.json"), JSON.stringify(fixture.graph, null, 2) + "\n");
  let result = run(fixture.workspace);
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).goals[0].checks.find((item) => item.id === "invalidation_closure").passed, false);

  fixture.graph.nodes.find((node) => node.id === "SC-0001").status = "verified";
  mkdirSync(join(fixture.workspace, ".gdd/releases"), { recursive: true });
  writeFileSync(join(fixture.workspace, ".gdd/releases/REL-0001.json"), JSON.stringify({ schema_version: "1.0", id: "REL-0001", name: "deployed", goal_ids: ["GOAL-0001"], status: "deployed", created_at: timestamp, deployed_at: timestamp }, null, 2) + "\n");
  writeFileSync(join(fixture.goalRoot, "graph.json"), JSON.stringify(fixture.graph, null, 2) + "\n");
  result = run(fixture.workspace);
  assert.equal(JSON.parse(result.stdout).goals[0].checks.find((item) => item.id === "deployment").passed, false);
});

// verifies: B-c44e7521
test("dashboard deterministically reports all six task statuses", () => {
  const fixture = baseWorkspace();
  fixture.goal.success.push({ id: "SC-0002", statement: "Future work remains visible before decomposition." });
  fixture.graph.nodes.push(fixture.node("SC-0002", "success_criterion", fixture.goal.success[1].statement, "pending", { statement: fixture.goal.success[1].statement }));
  fixture.graph.edges.push({ source: "SC-0002", target: "GOAL-0001", relation: "derived_from", created_at: timestamp });
  const work = [
    ["WORK-0001", "Future task", "ready"],
    ["WORK-0002", "Active task", "active"],
    ["WORK-0003", "Implemented task", "done"],
    ["WORK-0004", "Testing task", "done"],
    ["WORK-0005", "Tested task", "done"],
    ["WORK-0006", "Blocked task", "blocked"],
    ["WORK-0007", "Internal hidden step", "ready"],
  ];
  for (const [id, title, status] of work) {
    fixture.graph.nodes.push(fixture.node(id, "work_item", title, status, { description: title, dashboard: id !== "WORK-0007" }));
    fixture.graph.edges.push({ source: id, target: "SC-0001", relation: "satisfies", created_at: timestamp });
  }
  fixture.graph.nodes.push(fixture.node("TEST-0001", "test", "Tests in progress", "active", { command: "test:in-progress" }));
  fixture.graph.nodes.push(fixture.node("TEST-0002", "test", "Passing tests", "verified", { command: "test:passing" }));
  fixture.graph.edges.push({ source: "WORK-0004", target: "TEST-0001", relation: "tested_by", created_at: timestamp });
  fixture.graph.edges.push({ source: "WORK-0005", target: "TEST-0002", relation: "tested_by", created_at: timestamp });
  writeFileSync(join(fixture.goalRoot, "goal.json"), JSON.stringify(fixture.goal, null, 2) + "\n");
  writeFileSync(join(fixture.goalRoot, "graph.json"), JSON.stringify(fixture.graph, null, 2) + "\n");

  const hash = execFileSync(process.execPath, [runner, "--workspace", fixture.workspace, "--goal", "GOAL-0001", "--fingerprint", "TEST-0002"], { encoding: "utf8" }).trim();
  fixture.graph.nodes.push(fixture.node("EVD-0001", "evidence", "Passing test result", "verified", { subject_id: "TEST-0002", verdict: "pass", kind: "test", reference: "test/passing", fingerprint: hash, observed_at: timestamp, admissible: true }));
  fixture.graph.edges.push({ source: "EVD-0001", target: "TEST-0002", relation: "verifies", created_at: timestamp });
  writeFileSync(join(fixture.goalRoot, "graph.json"), JSON.stringify(fixture.graph, null, 2) + "\n");

  const result = spawnSync(process.execPath, [runner, "--process-root", processRoot, "--workspace", fixture.workspace, "--dashboard"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const tasks = new Map(JSON.parse(result.stdout).goals[0].tasks.map((task) => [task.id, task]));
  assert.equal(tasks.get("WORK-0001").status, "Not Started");
  assert.equal(tasks.get("WORK-0002").status, "In Progress");
  assert.equal(tasks.get("WORK-0003").status, "Code Complete");
  assert.equal(tasks.get("WORK-0004").status, "In Testing");
  assert.equal(tasks.get("WORK-0005").status, "Verified");
  assert.equal(tasks.get("WORK-0006").status, "Blocked");
  assert.equal(tasks.has("WORK-0007"), false);
  assert.equal(tasks.get("SC-0002").status, "Not Started");
  assert.equal(tasks.get("SC-0002").provisional, true);
  assert.deepEqual(new Set([...tasks.values()].map((task) => task.horizon)), new Set(["Past", "Present", "Future"]));
});

// verifies: B-28031a31
test("idea portfolio computes confidence and next actions without gates", () => {
  const workspace = fixtureDir("gdd-ideas-");
  writeIdea(workspace, "IDEA-0001");
  writeIdea(workspace, "IDEA-0002", {
    evaluations: [{ id: "EVAL-0001", idea_revision: 1, focus: "value", dimensions: [{ name: "problem evidence", assessment: "contradicted", rationale: "The available signal does not support the claim.", references: [] }], recommendation: "refine", summary: "Revise the problem statement.", conducted_at: timestamp }],
    next_sequences: { SIG: 1, ASM: 1, Q: 1, OPT: 1, EVAL: 2, SPEC: 1, PLAN: 1 },
  });
  writeIdea(workspace, "IDEA-0003", {
    desired_outcomes: ["Users can move from an uncertain need to a measurable goal."],
    solution_options: [{ id: "OPT-0001", title: "Thin idea record", description: "Store a small pre-goal snapshot.", benefits: ["Durable context"], costs: ["One more record type"], risks: ["Ceremony"], assessment: "preferred" }],
    evaluations: [{ id: "EVAL-0001", idea_revision: 1, focus: "full", dimensions: [{ name: "problem evidence", assessment: "supported", rationale: "The current process begins at goal creation.", references: ["goal-contract.md"] }], recommendation: "continue", summary: "The need is supported.", conducted_at: timestamp }],
    specifications: [{ id: "SPEC-0001", status: "current", idea_revision: 1, selected_option_id: "OPT-0001", summary: "Add an optional idea layer.", major_work: [{ id: "PLAN-0001", statement: "Define canonical idea state.", kind: "engineering", priority: 1, depends_on: [] }], validation_strategy: ["Validate schema and lifecycle"], rollout: ["Ship in unified bundle"], recovery: ["Remove optional idea records"], unresolved_question_ids: [], created_at: timestamp }],
    next_sequences: { SIG: 1, ASM: 1, Q: 1, OPT: 2, EVAL: 2, SPEC: 2, PLAN: 2 },
  });
  writeIdea(workspace, "IDEA-0004", { status: "parked" });
  writeIdea(workspace, "IDEA-0005", { status: "discarded", goal_ids: ["GOAL-0007"] });

  const result = spawnSync(process.execPath, [runner, "--process-root", processRoot, "--workspace", workspace, "--ideas"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const ideas = new Map(JSON.parse(result.stdout).ideas.map((idea) => [idea.id, idea]));
  assert.deepEqual([ideas.get("IDEA-0001").confidence, ideas.get("IDEA-0001").next_action], ["Unassessed", "Pressure-test"]);
  assert.deepEqual([ideas.get("IDEA-0002").confidence, ideas.get("IDEA-0002").next_action], ["Low", "Refine"]);
  assert.deepEqual([ideas.get("IDEA-0003").confidence, ideas.get("IDEA-0003").next_action], ["High", "Plan"]);
  assert.equal(ideas.get("IDEA-0004").next_action, "Reopen");
  assert.equal(ideas.get("IDEA-0005").next_action, "None");

  const validation = spawnSync(process.execPath, [runner, "--process-root", processRoot, "--workspace", workspace, "--idea", "IDEA-0003"], { encoding: "utf8" });
  assert.equal(validation.status, 0, validation.stderr || validation.stdout);
  assert.equal(JSON.parse(validation.stdout).ideas[0].passed, true);
});

// verifies: B-98945e1a
test("idea validation rejects duplicate mutation operation IDs", () => {
  const workspace = fixtureDir("gdd-idea-invalid-");
  const fixture = writeIdea(workspace, "IDEA-0001");
  const duplicate = { ...fixture.event, id: "EVT-000002", type: "idea.refined" };
  writeFileSync(join(fixture.root, "events.jsonl"), `${JSON.stringify(fixture.event)}\n${JSON.stringify(duplicate)}\n`);
  const result = spawnSync(process.execPath, [runner, "--process-root", processRoot, "--workspace", workspace, "--idea", "IDEA-0001"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.ok(JSON.parse(result.stdout).ideas[0].errors.includes("duplicate idea operation IDs"));
});
