// Process designer: Rodney Willis
//
// Coverage for the close rules `work done` runs when work is recorded: the
// refusals it shares with close, the remedies it takes for them, close
// honoring what it recorded, and the warnings on the last open work item.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture, targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BEHAVIOR_DELTA_STUB, behaviorDeltaUnwritten } from "../lib/plans.mjs";

const FIXTURE_NONE = ["--input-form", "none|work-done rule fixtures emit goals only to record work on them"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const WHY = "this change only renames a local variable inside the function";
const DEVIATION = "the importer needed its own rule, decided while implementing";

function gdd(root, args, { now = "2026-10-31T12:00:00Z" } = {}) {
  preTargetedCloseFixture(root, args);
  const argv = ["--workspace", root, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function workspace({ git = false } = {}) {
  const root = fixtureDir("gdd-work-done-rules-");
  if (git) spawnSync("git", ["-C", root, "init", "--quiet"]);
  gdd(root, ["init"]);
  return root;
}

function capture(root, statement, appliesTo, extra = []) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", appliesTo, ...extra]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** One declaration anchored to `ids`, written at `path` under the root. */
function source(root, path, name, ids) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), `// governs: ${ids.length ? ids.join(", ") : "none"}\nexport function ${name}() {\n  return 1;\n}\n`);
}

/** A test case at test/b.test.mjs whose verifies: names `id`, the other half of the pair close asks of a captured behavior. */
function verifier(root, id) {
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test", "b.test.mjs"), `import test from "node:test";\n\n// verifies: ${id}\ntest("the importer rule holds", () => {});\n`);
}

function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  writeFileSync(path, text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`),
    `## ${heading}\n\n${body}\n`,
  ));
}

/** A drafted plan whose Specifications end with `delta` as its behavior delta, or with no delta at all for null. */
function planWith(root, name, delta) {
  const created = gdd(root, ["plan", "new", "--name", name, "--concept", "A thing worth working out first."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  draft(path, "Workflows", "An operator runs the export and sees the rows.");
  const specified = gdd(root, ["plan", "specify", "--plan", created.plan]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  draft(path, "Specifications", `One row per record, ordered by id.${delta === null ? "" : `\n\n### Behavior delta\n\n${delta}`}`);
  return created.plan;
}

/** A goal converted from `plan`, with one work item. */
function goalWithWork(root, plan) {
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", plan,
    "--outcome", "The export is one row per record and observably so",
    "--success", "the exporter writes one row per record"]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  const added = gdd(root, ["work", "add", "--goal", converted.goal_id, "--title", "Write the exporter"]);
  assert.equal(added.ok, true, JSON.stringify(added));
  const workId = added.node_id ?? "WORK-0001";
  assert.equal(gdd(root, ["work", "start", "--goal", converted.goal_id, "--node", workId]).ok, true);
  return { goalId: converted.goal_id, workId };
}

function close(root, goalId, extra = []) {
  const goal = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  for (const item of [...(goal.success || []), ...(goal.constraints || [])]) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", item.id,
      "--kind", "test", "--verdict", "pass", "--summary", "the suite covers it"]);
  }
  if (goal.certification_required) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId,
      "--kind", "certification", "--verdict", "pass", "--producer", "opus/reasoning",
      "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"]);
  }
  return gdd(root, ["goal", "close", "--goal", goalId, ...extra]);
}

const GOAL_FILES = ["graph.json", "goal.json", "events.jsonl", "goal.md"];
const goalBytes = (root, goalId) => GOAL_FILES.map((name) => readFileSync(join(root, ".gdd", "goals", goalId, name)));

// verifies: B-7d152660, B-263666c3
test("work done refuses an undeclared overlap without writing, takes --unaffected, and close honors it", () => {
  const root = workspace({ git: true });
  const commitAll = (message) => {
    spawnSync("git", ["-C", root, "add", "-A"]);
    spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", "commit", "--quiet", "--allow-empty", "-m", message]);
  };
  const governing = capture(root, "The exporter writes one row per record.", "src/a.txt");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.txt"), "exporter notes\n");
  commitAll("baseline");
  // Naming the behavior in the plan's Keep bucket is not a disposition.
  const plan = planWith(root, "undeclared overlap",
    `**Keep** — still true.\n\n- \`${governing}\`\n\n**Establish** — new facts.\n\n- the importer gets a rule\n`);
  const { goalId, workId } = goalWithWork(root, plan);
  const mine = capture(root, "The importer rejects a row with no id.", "src/b.mjs", ["--goal", goalId]);
  source(root, "src/b.mjs", "importer", [mine]);
  // A plain-text file has no declarations to narrow to, so the overlap stays at file grain.
  writeFileSync(join(root, "src/a.txt"), "exporter notes, revised\n");

  const before = goalBytes(root, goalId);
  const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/a.txt", "--changed", "src/b.mjs", "--reused", "none|the importer is new and nothing existed to extend"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => row.behavior_id), [governing]);
  assert.match(refused.message, /--unaffected/);
  assert.deepEqual(goalBytes(root, goalId), before, "a refusal leaves graph.json, goal.json, events.jsonl and goal.md byte-identical");

  const short = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/a.txt", "--unaffected", `${governing}|too short`]);
  assert.equal(short.code, "unaffected_unjustified", JSON.stringify(short));

  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/a.txt", "--changed", "src/b.mjs", "--reused", "none|the importer is new and nothing existed to extend",
    "--unaffected", `${governing}|${WHY}`]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.event.payload.unaffected, [{ behavior_id: governing, why: WHY }]);

  verifier(root, mine);
  commitAll("the work");
  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.unaffected, [{ behavior_id: governing, why: WHY }]);
});

// verifies: B-7d152660
test("a behavior the goal preserves, retires, resolves, captured or amended is not an undeclared overlap", () => {
  const root = workspace();
  const kept = capture(root, "The exporter writes one row per record.", "src/a.mjs");
  const reworded = capture(root, "The exporter sorts rows by id.", "src/a.mjs");
  source(root, "src/a.mjs", "exporter", [kept, reworded]);
  const plan = planWith(root, "declared overlap",
    `**Amend** — no longer accurate.\n\n- \`${reworded}\`\n\n**Establish** — new facts.\n\n- whatever turns up\n`);
  const { goalId, workId } = goalWithWork(root, plan);
  assert.equal(gdd(root, ["goal", "amend", "--goal", goalId, "--preserves", kept, "--approved-by", "Ada"]).ok, true);
  assert.equal(gdd(root, ["behavior", "amend", "--behavior", reworded, "--goal", goalId,
    "--statement", "The exporter sorts rows by id, descending."]).ok, true);

  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/a.mjs"]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.event.payload.unaffected, undefined);
});

// verifies: B-7d152660, B-ac492e48
test("work done refuses behavior_unanchored for a captured behavior with no anchor", () => {
  const root = workspace();
  const plan = planWith(root, "unanchored capture", "**Establish** — new facts.\n\n- the importer gets a rule\n");
  const { goalId, workId } = goalWithWork(root, plan);
  const mine = capture(root, "The importer rejects a row with no id.", "src/b.mjs", ["--goal", goalId]);
  source(root, "src/b.mjs", "importer", []);

  const before = goalBytes(root, goalId);
  const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/b.mjs"]);
  assert.equal(refused.code, "behavior_unanchored", JSON.stringify(refused));
  assert.deepEqual(refused.details.behaviors.map((row) => row.behavior_id), [mine]);
  assert.deepEqual(goalBytes(root, goalId), before);

  source(root, "src/b.mjs", "importer", [mine]);
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/b.mjs"]).ok, true);
});

// verifies: B-7d152660, B-263666c3
test("work done refuses an unforecast capture until --deviation, which close then records", () => {
  const root = workspace();
  const plan = planWith(root, "unforecast capture", "**Establish** — _None._\n");
  const { goalId, workId } = goalWithWork(root, plan);
  const surprise = capture(root, "The importer rejects a row with no id.", "src/b.mjs", ["--goal", goalId]);
  source(root, "src/b.mjs", "importer", [surprise]);

  const before = goalBytes(root, goalId);
  const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/b.mjs"]);
  assert.equal(refused.code, "plan_divergence_unstated", JSON.stringify(refused));
  assert.deepEqual(refused.details.unforecast_established, [surprise]);
  assert.match(refused.message, /--deviation/);
  assert.deepEqual(goalBytes(root, goalId), before);

  const done = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/b.mjs", "--deviation", DEVIATION]);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.event.payload.deviation, [DEVIATION]);

  verifier(root, surprise);
  const closed = close(root, goalId);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.deepEqual(closed.event.payload.deviation, [DEVIATION]);
  assert.deepEqual(closed.event.payload.plan_divergence, { plan, unforecast_established: [surprise] });
});

// verifies: B-4798f978
test("work done refuses plan_delta_unwritten while the originating plan's behavior delta is the stub", () => {
  const root = workspace();
  const plan = planWith(root, "stub delta", BEHAVIOR_DELTA_STUB.split("\n").slice(2).join("\n"));
  const { goalId, workId } = goalWithWork(root, plan);
  source(root, "src/c.mjs", "helper", []);

  const before = goalBytes(root, goalId);
  const refused = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId, "--changed", "src/c.mjs"]);
  assert.equal(refused.code, "plan_delta_unwritten", JSON.stringify(refused));
  assert.equal(refused.details.plan, plan);
  assert.match(refused.message, /plan specify --plan/);
  assert.deepEqual(goalBytes(root, goalId), before);

  // With nothing changed there is nothing to ask.
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", workId]).ok, true);
});

// verifies: B-4798f978
test("a behavior delta is unwritten when absent, still the placeholder, or every bucket still reads None yet", () => {
  const wrap = (delta) => `# Plan\n\n## Specifications\n\nRows.\n${delta === null ? "" : `\n${delta}\n`}`;
  const leads = BEHAVIOR_DELTA_STUB.split("\n").filter((line) => line.startsWith("**")).join("\n\n");
  assert.equal(behaviorDeltaUnwritten(wrap(null)), true);
  assert.equal(behaviorDeltaUnwritten(wrap(BEHAVIOR_DELTA_STUB)), true);
  assert.equal(behaviorDeltaUnwritten(wrap(`### Behavior delta\n\n${leads}`)), true);
  assert.equal(behaviorDeltaUnwritten(wrap(`### Behavior delta\n\n${leads.replace("**Keep** — _None yet._", "**Keep** — _None._")}`)), false);
  assert.equal(behaviorDeltaUnwritten(wrap(`### Behavior delta\n\n${leads}\n\n- \`B-12345678\``)), false);
});

/** A git workspace with a configured node test command and one goal rooted on a defect, with two work items. */
function gitGoal() {
  const root = workspace({ git: true });
  const commitAll = (message) => {
    spawnSync("git", ["-C", root, "add", "-A"]);
    spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", "commit", "--quiet", "--allow-empty", "-m", message]);
  };
  const defect = capture(root, "The fixture behaves badly.", "test/fixture.ts", ["--defect", "fixture defect; not meant to be resolved"]);
  source(root, "src/c.mjs", "helper", []);
  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test", "c.test.mjs"), "import test from 'node:test';\ntest('holds', () => {});\n");
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]).ok, true);
  commitAll("baseline");
  const started = gdd(root, ["goal", "start", "--title", "Tidy the helper", "--outcome", "The helper is tidy and observably so",
    "--success", "the helper returns one", ...FIXTURE_NONE, "--from-defect", defect]);
  assert.equal(started.ok, true, JSON.stringify(started));
  targetedRunGoal(root, started.goal_id);
  const goalId = started.goal_id;
  const first = gdd(root, ["work", "add", "--goal", goalId, "--title", "Tidy the helper"]);
  const second = gdd(root, ["work", "add", "--goal", goalId, "--title", "Tidy the helper again"]);
  const works = [first.node_id ?? "WORK-0001", second.node_id ?? "WORK-0002"];
  for (const workId of works) assert.equal(gdd(root, ["work", "start", "--goal", goalId, "--node", workId]).ok, true);
  return { root, goalId, commitAll, works };
}

function controllerTestRun(root, goalId) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const ran = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-31T12:00:00Z",
    "test", "run", "--goal", goalId], { encoding: "utf8", env });
  return JSON.parse(ran.stdout);
}

// verifies: B-9ab1b387
test("work done on the last open work item warns targeted_run_stale and head_not_committed, and records the work", () => {
  const { root, goalId, commitAll, works } = gitGoal();
  commitAll("goal started");
  const ran = controllerTestRun(root, goalId);
  assert.equal(ran.ok, true, JSON.stringify(ran));
  const edit = (from, to) => writeFileSync(join(root, "src", "c.mjs"), readFileSync(join(root, "src", "c.mjs"), "utf8").replace(from, to));
  edit("return 1;", "return 3;");
  commitAll("moved past the run");
  edit("return 3;", "return 2;");

  const notLast = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", works[0], "--changed", "src/c.mjs"]);
  assert.equal(notLast.ok, true, JSON.stringify(notLast));
  assert.equal(notLast.warnings, undefined, "an item that is not the last open one is not warned");

  const last = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", works[1], "--changed", "src/c.mjs"]);
  assert.equal(last.ok, true, JSON.stringify(last));
  assert.deepEqual(last.event.payload.warnings, ["targeted_run_stale", "head_not_committed"]);
  assert.deepEqual(last.warnings.map((item) => item.code), ["targeted_run_stale", "head_not_committed"]);
  assert.deepEqual(last.warnings[1].paths, ["src/c.mjs"]);
  const graph = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "graph.json"), "utf8"));
  assert.equal(graph.nodes.find((node) => node.id === works[1]).status, "done");
});

/**
 * The cost fixture: 10 source files of 20 declarations, 200 active behaviors
 * each anchored on one declaration, and a goal from a specified plan with 20
 * started work items. Every behavior of files 0-4 is preserved; files 5-9 each
 * leave their first behavior undeclared. The records are cloned from one the
 * controller captured, so building it costs a handful of commands, not 200.
 */
function costFixture() {
  const root = workspace();
  const template = capture(root, "A template behavior the fixture clones.", "src/template.mjs");
  const templatePath = join(root, ".gdd", "behaviors", `${template}.json`);
  const record = JSON.parse(readFileSync(templatePath, "utf8"));
  rmSync(templatePath);
  const ids = [];
  for (let file = 0; file < 10; file++) {
    const lines = [];
    for (let decl = 0; decl < 20; decl++) {
      const id = `B-cc${(file * 20 + decl).toString(16).padStart(6, "0")}`;
      ids.push({ id, file, decl });
      writeFileSync(join(root, ".gdd", "behaviors", `${id}.json`), `${JSON.stringify({
        ...record, id, statement: `Function f${file}_${decl} returns ${decl}.`, applies_to: [`src/f${file}.mjs`],
      }, null, 2)}\n`);
      lines.push(`// governs: ${id}`, `export function f${file}_${decl}() {`, `  return ${decl};`, "}", "");
    }
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", `f${file}.mjs`), lines.join("\n"));
  }
  const preserved = ids.filter((row) => row.file < 5 || row.decl > 0).map((row) => row.id);
  const created = gdd(root, ["plan", "new", "--name", "cost fixture", "--concept", "Twenty functions per file, each with its rule."]);
  const planPath = join(root, created.plan);
  draft(planPath, "Workflows", "An operator calls each function and sees its number.");
  assert.equal(gdd(root, ["plan", "specify", "--plan", created.plan, ...preserved.flatMap((id) => ["--preserves", id])]).ok, true);
  const work = Array.from({ length: 20 }, (_, index) => `- **Item ${index + 1}** — implement`).join("\n");
  draft(planPath, "Specifications", `Each function returns its index.\n\n### Work\n\n${work}\n\n### Behavior delta\n\n**Keep** — every rule the files already state.\n\n**Establish** — _None._\n`);
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan,
    "--outcome", "Each function returns its index and observably so", "--success", "every function returns its index"]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  const graph = JSON.parse(readFileSync(join(root, ".gdd", "goals", converted.goal_id, "graph.json"), "utf8"));
  const works = graph.nodes.filter((node) => node.type === "work_item").map((node) => node.id);
  assert.equal(works.length, 20, JSON.stringify(works));
  for (const workId of works) assert.equal(gdd(root, ["work", "start", "--goal", converted.goal_id, "--node", workId]).ok, true);
  return { root, goalId: converted.goal_id, works };
}

// verifies: B-7d152660
test("on the cost fixture the p90 of 20 timed whole-command work done calls is at most 6,000 ms", (t) => {
  const fixture = costFixture();
  const times = [];
  for (let call = 0; call < 20; call++) {
    const accepted = call < 10;
    const file = accepted ? call % 5 : 5 + (call % 5);
    const copy = fixtureDir("gdd-work-done-cost-");
    cpSync(fixture.root, copy, { recursive: true });
    const argv = ["--workspace", copy, "--actor", "tester", "--now", "2026-10-31T12:00:00Z",
      "work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", fixture.goalId, "--node", fixture.works[call], "--changed", `src/f${file}.mjs`];
    const started = performance.now();
    const ran = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
    times.push(performance.now() - started);
    const result = JSON.parse(ran.stdout);
    if (accepted) assert.equal(result.ok, true, JSON.stringify(result));
    else {
      assert.equal(result.code, "behavior_overlap_unaddressed", JSON.stringify(result));
      assert.deepEqual(result.details.unaddressed.map((row) => row.behavior_id), [`B-cc${(file * 20).toString(16).padStart(6, "0")}`]);
    }
  }
  const p90 = [...times].sort((a, b) => a - b)[Math.ceil(0.9 * times.length) - 1];
  t.diagnostic(`p90 ${Math.round(p90)} ms`);
  assert.ok(p90 <= 6000, `p90 ${Math.round(p90)} ms over 6,000 ms: ${times.map(Math.round).join(", ")}`);
});

// verifies: B-9ab1b387
test("a run at HEAD and a committed change set leave the last work item unwarned", () => {
  const { root, goalId, commitAll, works } = gitGoal();
  assert.equal(gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", works[0]]).ok, true);
  commitAll("first item");
  const ran = controllerTestRun(root, goalId);
  assert.equal(ran.ok, true, JSON.stringify(ran));
  // The run's own records and goal state are bookkeeping, so committing them does not stale the run.
  commitAll("record the run");
  const last = gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", works[1], "--changed", "src/c.mjs"]);
  assert.equal(last.ok, true, JSON.stringify(last));
  assert.equal(last.warnings, undefined, JSON.stringify(last.warnings));
  assert.equal(last.event.payload.warnings, undefined);
});
