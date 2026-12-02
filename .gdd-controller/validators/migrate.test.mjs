// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { ideaNeedsShapeMigration, migrateIdeaShape } from "../lib/ideamigration.mjs";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const validator = fileURLToPath(new URL("./validate.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-08-19T16:00:00Z" } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace() {
  const root = fixtureDir("gdd-migrate-");
  gdd(root, ["init"]);
  return root;
}

function dlcIdea(overrides = {}) {
  return {
    schema_version: "1.0",
    id: "IDEA-2026-08-bug-report-scope",
    title: "bug-report scope",
    status: "promoted",
    revision: 3,
    need: "A bug is a claim that a recorded behavior is false and must name it.",
    beneficiaries: [],
    desired_outcomes: ["A defect is filed against the behavior it falsifies."],
    signals: [],
    assumptions: [],
    open_questions: [],
    constraints: [],
    risks: [],
    solution_options: [],
    evaluations: [],
    specifications: [],
    promoted_goal_ids: ["GOAL-2026-08-bug-report-scope"],
    source: "unspecified",
    next_sequences: { SIG: 1, ASM: 1, Q: 1, OPT: 1, EVAL: 1, SPEC: 1, PLAN: 1 },
    created_at: "2026-08-17T19:04:28Z",
    updated_at: "2026-08-17T20:51:48Z",
    ...overrides,
  };
}

function writeDlcIdea(root, idea) {
  const dir = join(root, ".gdd/ideas", idea.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "idea.json"), `${JSON.stringify(idea, null, 2)}\n`);
  writeFileSync(join(dir, "events.jsonl"), `${JSON.stringify({
    schema_version: "1.0", id: "EVT-000001", idea_id: idea.id, type: "idea.captured",
    timestamp: idea.created_at, actor: "tester", operation_id: `capture-${idea.id}`,
    payload: { title: idea.title },
  })}\n`);
}

function writePlan(root, file, { idea, status = "Converted", goal = null }) {
  const dir = join(root, ".gdd/plans");
  mkdirSync(dir, { recursive: true });
  const meta = [`> Status: ${status}`, `> Idea: ${idea}`, ...(goal ? [`> Goal: ${goal}`] : []), "> Created: 2026-08-17"];
  writeFileSync(join(dir, file), [
    `Plan: ${file.replace(/\.md$/, "")}`,
    "=".repeat(79),
    "",
    ...meta,
    "",
    "## Concept",
    "",
    "A concept long enough to count as drafted.",
    "",
    "## Workflows",
    "",
    "_Not drafted yet — the user journeys._",
    "",
    "## Specifications",
    "",
    "_Not drafted yet — formulas._",
    "",
  ].join("\n"));
}

function writeGoalOrigin(root, goalId, ideaId) {
  const dir = join(root, ".gdd/goals", goalId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "goal.json"), `${JSON.stringify({
    schema_version: "1.0", id: goalId, title: "Imported", outcome: "An observable outcome lives here.",
    success: [{ id: "SC-0001", statement: "a measurable criterion" }],
    constraints: [], scope: { in: [], out: [] },
    risk: { level: "lightweight", triggers: [] },
    authority: { autonomous_repairs: true, scope_change: "human", final_acceptance: "computed", preauthorized_actions: [] },
    status: "satisfied", branch: `goal/${goalId.toLowerCase()}`,
    origin: { idea_id: ideaId },
    created_at: "2026-08-17T20:00:00Z", updated_at: "2026-08-17T20:00:00Z",
  }, null, 2)}\n`);
}

// verifies: B-03dc88cd
test("migrateIdeaShape turns promoted into open and renames the goal list", () => {
  const { idea, from_status, to_status, dropped_promoted_goal_ids } = migrateIdeaShape(dlcIdea(), {
    planIds: [".gdd/plans/2026-08-bug-report-scope.md"],
  });
  assert.equal(from_status, "promoted");
  assert.equal(to_status, "open");
  assert.equal(dropped_promoted_goal_ids, true);
  assert.equal(idea.status, "open");
  assert.deepEqual(idea.goal_ids, ["GOAL-2026-08-bug-report-scope"]);
  assert.deepEqual(idea.plan_ids, [".gdd/plans/2026-08-bug-report-scope.md"]);
  assert.equal(Object.prototype.hasOwnProperty.call(idea, "promoted_goal_ids"), false);
});

// verifies: B-03dc88cd
test("a parked dlc idea stays parked", () => {
  const { idea } = migrateIdeaShape(dlcIdea({
    status: "parked", id: "IDEA-2026-08-circuit-breaker-for-long-lived-goals",
    promoted_goal_ids: [],
  }));
  assert.equal(idea.status, "parked");
  assert.deepEqual(idea.goal_ids, []);
  assert.equal(ideaNeedsShapeMigration(idea), false);
});

// verifies: B-03dc88cd
test("an already-v2 idea is not flagged", () => {
  assert.equal(ideaNeedsShapeMigration({
    status: "open", plan_ids: [], goal_ids: ["GOAL-2026-08-x"],
  }), false);
});

// verifies: B-03dc88cd
test("idea migrate-shape rewrites a dlc workspace and then refine works", () => {
  const root = workspace();
  const idea = dlcIdea();
  writeDlcIdea(root, idea);
  writePlan(root, "2026-08-bug-report-scope.md", {
    idea: idea.id, goal: "GOAL-2026-08-bug-report-scope",
  });
  writeGoalOrigin(root, "GOAL-2026-08-bug-report-scope", idea.id);
  writeFileSync(join(root, ".gdd/behaviors", "B-deadbeef.json"), `${JSON.stringify({ keep: true }, null, 2)}\n`);
  const beforeGoal = readFileSync(join(root, ".gdd/goals/GOAL-2026-08-bug-report-scope/goal.json"), "utf8");
  const beforePlan = readFileSync(join(root, ".gdd/plans/2026-08-bug-report-scope.md"), "utf8");
  const beforeBehavior = readFileSync(join(root, ".gdd/behaviors/B-deadbeef.json"), "utf8");

  const dry = gdd(root, ["idea", "migrate-shape", "--dry-run"]);
  assert.equal(dry.ok, true, dry.message);
  assert.equal(dry.applied, false);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/ideas/${idea.id}/idea.json`), "utf8")).status, "promoted");

  const migrated = gdd(root, ["idea", "migrate-shape"]);
  assert.equal(migrated.ok, true, migrated.message);
  assert.equal(migrated.migrated.length, 1);
  assert.equal(migrated.migrated[0].from_status, "promoted");
  assert.equal(migrated.migrated[0].to_status, "open");
  assert.deepEqual(migrated.migrated[0].goal_ids, ["GOAL-2026-08-bug-report-scope"]);
  assert.deepEqual(migrated.migrated[0].plan_ids, [".gdd/plans/2026-08-bug-report-scope.md"]);

  const record = JSON.parse(readFileSync(join(root, `.gdd/ideas/${idea.id}/idea.json`), "utf8"));
  assert.equal(record.status, "open");
  assert.deepEqual(record.goal_ids, ["GOAL-2026-08-bug-report-scope"]);
  assert.deepEqual(record.plan_ids, [".gdd/plans/2026-08-bug-report-scope.md"]);
  assert.equal(record.promoted_goal_ids, undefined);
  assert.ok(existsSync(join(root, `.gdd/ideas/${idea.id}/idea.md`)));

  const checked = spawnSync(process.execPath, [
    validator, "--process-root", fileURLToPath(new URL("../", import.meta.url)),
    "--workspace", root, "--idea", idea.id,
  ], { encoding: "utf8" });
  const checkJson = JSON.parse(checked.stdout);
  assert.equal(checkJson.ideas[0].passed, true, JSON.stringify(checkJson.ideas[0].errors));

  const refined = gdd(root, ["idea", "refine", "--idea", "bug-report-scope", "--question", "what remains after the goal shipped?"]);
  assert.equal(refined.ok, true, refined.message);
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/ideas/${idea.id}/idea.json`), "utf8")).status, "open");

  assert.equal(readFileSync(join(root, ".gdd/goals/GOAL-2026-08-bug-report-scope/goal.json"), "utf8"), beforeGoal);
  assert.equal(readFileSync(join(root, ".gdd/plans/2026-08-bug-report-scope.md"), "utf8"), beforePlan);
  assert.equal(readFileSync(join(root, ".gdd/behaviors/B-deadbeef.json"), "utf8"), beforeBehavior);

  const again = gdd(root, ["idea", "migrate-shape"]);
  assert.equal(again.ok, true);
  assert.deepEqual(again.migrated, []);
  assert.equal(again.skipped[0].reason, "already_v2_shape");
});

// verifies: B-03dc88cd
test("an already-v2 workspace is a no-op", () => {
  const root = workspace();
  gdd(root, ["idea", "capture", "--title", "native v2", "--need", "A need long enough to pass the schema."]);
  const before = readFileSync(join(root, ".gdd/ideas/IDEA-2026-08-native-v2/idea.json"), "utf8");
  const result = gdd(root, ["idea", "migrate-shape"]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.migrated, []);
  assert.equal(result.skipped[0].reason, "already_v2_shape");
  assert.equal(readFileSync(join(root, ".gdd/ideas/IDEA-2026-08-native-v2/idea.json"), "utf8"), before);
});

// verifies: B-03dc88cd
test("open dlc ideas with empty promoted_goal_ids still get plan_ids from the document", () => {
  const root = workspace();
  const idea = dlcIdea({
    id: "IDEA-2026-08-detect-behavior-rewrite-staleness",
    title: "detect rewrite staleness",
    status: "open",
    promoted_goal_ids: [],
  });
  writeDlcIdea(root, idea);
  writePlan(root, "2026-08-detect-behavior-rewrite-staleness.md", {
    idea: idea.id, status: "Specifying",
  });
  const result = gdd(root, ["idea", "migrate-shape"]);
  assert.equal(result.ok, true, result.message);
  const record = JSON.parse(readFileSync(join(root, `.gdd/ideas/${idea.id}/idea.json`), "utf8"));
  assert.equal(record.status, "open");
  assert.deepEqual(record.plan_ids, [".gdd/plans/2026-08-detect-behavior-rewrite-staleness.md"]);
  assert.deepEqual(record.goal_ids, []);
});
