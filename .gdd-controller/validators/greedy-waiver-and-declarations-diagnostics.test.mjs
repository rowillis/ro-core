/* Process designer: Rodney Willis */
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { declarationsHiddenSources, formatDeclarationsHiddenSources } from "../lib/behavior-gates.mjs";
import { declarationGrain } from "../lib/narrowing.mjs";
import { validateAgainst } from "../lib/schema.mjs";
import { greedyWaiverCover } from "../lib/test-registry.mjs";
import { shellQuote } from "../lib/testruns.mjs";

const PROCESS_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CONTROLLER = join(PROCESS_ROOT, "gdd.mjs");
const REPORTER = fileURLToPath(new URL("../lib/node-test-reporter.mjs", import.meta.url));
const REPORTED = `node --test --test-reporter=${shellQuote(REPORTER)} --test-name-pattern={names} {files}`;
const NOW = "2026-11-26T21:10:00Z";

function gdd(workspace, args, now = NOW) {
  const env = { ...process.env, GDD_HOME: join(workspace, ".gdd-home") };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  delete env.GDD_GATES_RUNNING;
  const result = spawnSync(process.execPath, [CONTROLLER, "--workspace", workspace, "--actor", "tester", "--now", now, ...args], { encoding: "utf8", env });
  let body;
  try {
    body = JSON.parse(result.stdout);
  } catch {
    assert.fail(`expected JSON output from ${args.join(" ")}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  return { status: result.status, body };
}

function withStatementReads(workspace, args, now, result) {
  if (args[0] !== "work" || args[1] !== "done" || result.body.code !== "statement_unread") return result;
  const reads = result.body.details.unread.flatMap((row) => [
    "--statement-read",
    `${row.behavior_id}|the fixture change leaves this statement accurate for its declaration`,
  ]);
  return gdd(workspace, [...args, ...reads], now);
}

function ok(workspace, args, now = NOW) {
  const result = withStatementReads(workspace, args, now, gdd(workspace, args, now));
  assert.equal(result.status, 0, `${args.join(" ")}: ${JSON.stringify(result.body).slice(0, 1500)}`);
  return result.body;
}

function write(workspace, relPath, text) {
  const abs = join(workspace, relPath);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, text);
}

function git(workspace, ...args) {
  return execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
}

function commit(workspace, message) {
  git(workspace, "add", "-A");
  git(workspace, "commit", "--quiet", "-m", message);
  return git(workspace, "rev-parse", "HEAD");
}

function makeWorkspace(t, prefix = "gdd-greedy-diag-") {
  const workspace = fixtureDir(prefix);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  git(workspace, "init", "--quiet", "--initial-branch=main");
  git(workspace, "config", "user.email", "tester@example.invalid");
  git(workspace, "config", "user.name", "Tester");
  ok(workspace, ["init"]);
  write(workspace, ".gitignore", ".gdd-home/\n");
  ok(workspace, ["test", "configure", "--pattern", "test/**/*.test.mjs", "--command", REPORTED, "--results", "node", "--approved-by", "A Person"]);
  return workspace;
}

function addOutcome(workspace, statement = "Diagnostics and test selection remain reliable.") {
  const area = ok(workspace, ["area", "propose", "--name", "Diagnostics"]).area_id;
  ok(workspace, ["area", "confirm", "--area", area, "--approved-by", "A Person"]);
  const outcome = ok(workspace, ["outcome", "propose", "--statement", statement, "--area", area]).outcome_id;
  ok(workspace, ["outcome", "confirm", "--outcome", outcome, "--approved-by", "A Person"]);
  return outcome;
}

function captureBehavior(workspace, outcome, statement, appliesTo, opts = {}) {
  const args = [
    "behavior", "capture",
    "--statement", statement,
    "--supports", outcome,
    "--applies-to", appliesTo,
    ...(opts.defect ? ["--defect", opts.defect] : []),
  ];
  return ok(workspace, args).behavior_id;
}

function startActiveGoal(workspace, outcome, { slug = "test-goal", defect = null, legacy = false } = {}) {
  const args = [
    "goal", "start",
    "--slug", slug,
    "--title", "Fixture diagnostic goal",
    "--outcome", "Fix diagnostic fixture behavior cleanly",
    "--success", "Fixture diagnostics pass verification",
    "--input-form", "none|Fixture goal takes no external input forms",
    "--outcome-id", outcome,
    ...(defect ? ["--from-defect", defect] : legacy ? ["--legacy-source", "fixture", "--approved-by", "A Person"] : []),
  ];
  const goalId = ok(workspace, args).goal_id;
  const workId = ok(workspace, ["work", "add", "--goal", goalId, "--title", "Implement fixture change", "--satisfies", "SC-0001"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goalId, "--node", workId]);
  return { goalId, workId };
}

// verifies: B-6dc34a72, B-bf86bcf8
test("declarationGrain collects sorted, deduplicated 1-based offending_lines across base and head", (t) => {
  const workspace = makeWorkspace(t, "gdd-hidden-lines-");
  write(workspace, "src/mod.mjs", [
    "// governs: none",
    "if (true) {",
    "  var baseLeak = 1;",
    "}",
    "// governs: none",
    "function stay() { return baseLeak; }",
    "",
  ].join("\n"));
  const base = commit(workspace, "base with baseLeak");
  write(workspace, "src/mod.mjs", [
    "// governs: none",
    "if (true) {",
    "  var baseLeak = 1;",
    "}",
    "// governs: none",
    "function stay() { return baseLeak; } function hiddenLater() { return 2; }",
    "",
  ].join("\n"));
  commit(workspace, "head adds second hidden declaration");

  const decision = declarationGrain(workspace, base, "src/mod.mjs", "head");
  assert.equal(decision.grain, "file");
  assert.equal(decision.reason, "declarations_hidden");
  assert.deepEqual(decision.offending_lines, [
    { side: "head", line: 1, end_line: 4, kind: "nameless", detail: "(nameless)" },
    { side: "base", line: 1, end_line: 4, kind: "nameless", detail: "(nameless)" },
    { side: "head", line: 5, end_line: 7, kind: "function", detail: "function stay" },
  ]);

  // Working-tree only hidden line is captured when headSource is worktree.
  write(workspace, "src/mod.mjs", [
    "// governs: none",
    "if (true) {",
    "  var baseLeak = 1;",
    "}",
    "// governs: none",
    "function stay() { return baseLeak; } function wtHidden() { return 3; }",
    "",
  ].join("\n"));
  const wtDecision = declarationGrain(workspace, base, "src/mod.mjs", "worktree");
  assert.equal(wtDecision.reason, "declarations_hidden");
  assert.deepEqual(wtDecision.offending_lines[2], {
    side: "head", line: 5, end_line: 7, kind: "function", detail: "function stay",
  });
});

// verifies: B-6dc34a72, B-bf86bcf8
test("goal.schema.json accepts grain.offending_lines and rejects malformed offending_lines items", () => {
  const validGoal = {
    schema_version: "1.0",
    id: "GOAL-2026-11-schema-check",
    title: "Schema Check",
    outcome: "Validate offending_lines in goal.schema.json",
    success: [{ id: "SC-0001", statement: "Validates cleanly" }],
    constraints: [],
    scope: { in: ["src/a.mjs"], out: [] },
    risk: { level: "lightweight", triggers: [] },
    authority: { autonomous_repairs: false, scope_change: "human", preauthorized_actions: [] },
    status: "active",
    branch: "goal/goal-2026-11-schema-check",
    created_at: NOW,
    updated_at: NOW,
    governing_behaviors: [{
      behavior_id: "B-1234abcd",
      statement: "Sample behavior.",
      matched_path: "src/a.mjs",
      disposition: "undisposed",
      grain: {
        path: "src/a.mjs",
        grain: "file",
        reason: "declarations_hidden",
        per_file: 1,
        asked: 1,
        offending_lines: [{ side: "head", line: 1, end_line: 4, kind: "nameless", detail: "(nameless)" }],
      },
    }],
  };
  assert.deepEqual(validateAgainst(PROCESS_ROOT, "goal.schema.json", validGoal, "goal.json"), []);

  const badGoal = structuredClone(validGoal);
  badGoal.governing_behaviors[0].grain.offending_lines = [
    { side: "working", line: 0, end_line: 1, kind: "", detail: "x", extra: true },
  ];
  const errors = validateAgainst(PROCESS_ROOT, "goal.schema.json", badGoal, "goal.json");
  assert.ok(errors.length > 0, "malformed offending_lines must fail schema validation");
});

// verifies: B-d3f53dd7, B-473384e9, B-bf86bcf8
test("declarationsHiddenSources and formatDeclarationsHiddenSources enforce closed input forms and 10-item cap", () => {
  // Rule 17: unrecognized or malformed inputs fall back safely without crashing or inferring.
  assert.deepEqual(declarationsHiddenSources(null), []);
  assert.deepEqual(declarationsHiddenSources("bad"), []);
  assert.deepEqual(declarationsHiddenSources([
    null,
    { path: "a.mjs", grain: "declaration", reason: "declarations_hidden", offending_lines: [{ side: "head", line: 1, end_line: 2, kind: "nameless", detail: "(nameless)" }] },
    { path: "a.mjs", grain: "file", reason: "header_changed", offending_lines: [{ side: "head", line: 1, end_line: 2, kind: "nameless", detail: "(nameless)" }] },
    {
      path: "b.mjs",
      grain: "file",
      reason: "declarations_hidden",
      offending_lines: [
        { side: "invalid_side", line: 1, end_line: 2, kind: "nameless", detail: "(nameless)" },
        { side: "head", line: 0, end_line: 2, kind: "nameless", detail: "(nameless)" },
        { side: "head", line: 5, end_line: 3, kind: "nameless", detail: "(nameless)" },
        { side: "base", line: 3, end_line: 4, kind: "", detail: "(nameless)" },
        { side: "base", line: 2, end_line: 4, kind: "function", detail: "function foo" },
        { side: "head", line: 2, end_line: 4, kind: "function", detail: "function foo" },
        { side: "head", line: 2, end_line: 4, kind: "function", detail: "function foo" },
      ],
    },
    {
      path: "a.mjs",
      grain: "file",
      reason: "declarations_hidden",
      offending_lines: [{ side: "head", line: 1, end_line: 1, kind: "nameless", detail: "(nameless)" }],
    },
  ]), [
    { path: "a.mjs", side: "head", line: 1, end_line: 1, kind: "nameless", detail: "(nameless)" },
    { path: "b.mjs", side: "head", line: 2, end_line: 4, kind: "function", detail: "function foo" },
    { path: "b.mjs", side: "base", line: 2, end_line: 4, kind: "function", detail: "function foo" },
  ]);

  const twelve = Array.from({ length: 12 }, (_, idx) => ({
    path: `src/f${String(idx).padStart(2, "0")}.mjs`,
    side: "head",
    line: idx + 1,
    end_line: idx + 2,
    kind: "nameless",
    detail: "(nameless)",
  }));
  const formatted = formatDeclarationsHiddenSources(twelve);
  assert.match(formatted, /\(\+2 more\)$/);
  assert.ok(!formatted.includes("f10.mjs"));
  assert.equal(formatDeclarationsHiddenSources([]), "");
});

// verifies: B-6dc34a72, B-d3f53dd7, B-473384e9, B-bf86bcf8
test("work done, preflight, close-check, and goal close surface declarations_hidden diagnostics and preflight warn", (t) => {
  const workspace = makeWorkspace(t, "gdd-hidden-e2e-");
  const outcome = addOutcome(workspace);
  write(workspace, "src/hidden.mjs", [
    "// governs: none",
    "export function okFn() { return 1; }",
    "",
  ].join("\n"));
  commit(workspace, "add hidden.mjs");
  const overlapped = captureBehavior(workspace, outcome, "Hidden module returns one.", "src/hidden.mjs");
  const defectBehavior = captureBehavior(workspace, outcome, "Goal fixture defect.", "src/other.mjs", { defect: "fixture defect to fix" });
  write(workspace, "src/hidden.mjs", [
    `// governs: ${overlapped}`,
    "export function okFn() { return 1; }",
    "",
  ].join("\n"));
  write(workspace, "src/other.mjs", "// governs: none\nexport const v = 1;\n");
  commit(workspace, "anchor overlapped");

  const { goalId, workId } = startActiveGoal(workspace, outcome, { defect: defectBehavior });

  // Committed change to okFn puts overlapped in question; uncommitted working-tree hidden line adds live declarations_hidden.
  write(workspace, "src/hidden.mjs", [
    `// governs: ${overlapped}`,
    "export function okFn() { return 2; }",
    "",
  ].join("\n"));
  commit(workspace, "commit okFn change");
  write(workspace, "src/hidden.mjs", [
    `// governs: ${overlapped}`,
    "export function okFn() { return 2; }",
    "// governs: none",
    "if (true) { var leaked = 2; }",
    "",
  ].join("\n"));
  const wdRefused = gdd(workspace, [
    "work", "done", "--goal", goalId, "--node", workId,
    "--changed", "src/hidden.mjs",
    "--claim", "Updated hidden module with fixture logic",
  ]);
  assert.equal(wdRefused.status, 1);
  assert.equal(wdRefused.body.code, "behavior_overlap_unaddressed");
  assert.deepEqual(wdRefused.body.details.declarations_hidden_sources, [
    { path: "src/hidden.mjs", side: "head", line: 3, end_line: 5, kind: "nameless", detail: "(nameless)" },
  ]);
  assert.match(wdRefused.body.message, /src\/hidden\.mjs:3-5/);

  // Commit the hidden change and waive the overlapped behavior so work done succeeds,
  // while preflight reports declarations_hidden informational warning (checks.behavior_gates === "warn").
  ok(workspace, [
    "behavior", "amend", "--behavior", defectBehavior,
    "--resolves-defect", "--statement", "Goal fixture defect resolved.",
    "--goal", goalId,
  ]);
  write(workspace, "src/other.mjs", `// governs: ${defectBehavior}\nexport const v = 2;\n`);
  write(workspace, "test/other.test.mjs", [
    "import test from 'node:test';",
    `// verifies: ${defectBehavior}`,
    "test('defect resolved', () => {});",
    "",
  ].join("\n"));
  commit(workspace, "commit hidden change and defect fix");
  ok(workspace, [
    "work", "done", "--goal", goalId, "--node", workId,
    "--changed", "src/hidden.mjs",
    "--changed", "src/other.mjs",
    "--unaffected", `${overlapped}|the added conditional block leaves okFn behavior intact`,
    "--claim", "Updated hidden module while preserving okFn contract",
  ]);
  ok(workspace, ["test", "registry", "init", "--goal", goalId, "--empty", "--reason", "Fixture checks preflight warning without running tests"]);
  commit(workspace, "record work and registry");

  const preflight = gdd(workspace, ["preflight", "--goal", goalId, "--json"]);
  assert.equal(preflight.body.checks.behavior_gates, "warn", JSON.stringify(preflight.body));
  const hiddenWarn = preflight.body.warnings.find((w) => w.code === "declarations_hidden");
  assert.ok(hiddenWarn, `expected declarations_hidden warning: ${JSON.stringify(preflight.body.warnings)}`);
  assert.deepEqual(hiddenWarn.details.declarations_hidden_sources, [
    { path: "src/hidden.mjs", side: "head", line: 3, end_line: 5, kind: "nameless", detail: "(nameless)" },
  ]);
  const env = { ...process.env, GDD_HOME: join(workspace, ".gdd-home") };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  delete env.GDD_CERTIFICATION_CONFIG;
  delete env.GDD_GATES_RUNNING;
  const textPreflight = spawnSync(process.execPath, [CONTROLLER, "--workspace", workspace, "--actor", "tester", "--now", NOW, "preflight", "--goal", goalId], { encoding: "utf8", env });
  assert.match(textPreflight.stdout, /Warnings \(\d+\):[\s\S]*declarations_hidden: .*src\/hidden\.mjs:3-5/);
});

// verifies: B-d3f53dd7, B-473384e9, B-bf86bcf8
test("preflight, close-check, and goal close surface declarations_hidden_sources on behavior_overlap_unaddressed blocker/refusal", (t) => {
  const workspace = makeWorkspace(t, "gdd-hidden-close-");
  const outcome = addOutcome(workspace);
  write(workspace, "src/hidden.mjs", [
    "// governs: none",
    "export function okFn() { return 1; }",
    "",
  ].join("\n"));
  commit(workspace, "base hidden.mjs");
  const overlapped = captureBehavior(workspace, outcome, "Hidden module returns one.", "src/hidden.mjs");
  write(workspace, "src/hidden.mjs", [
    `// governs: ${overlapped}`,
    "export function okFn() { return 1; }",
    "",
  ].join("\n"));
  commit(workspace, "anchor hidden.mjs");

  const { goalId, workId } = startActiveGoal(workspace, outcome, { legacy: true });
  ok(workspace, ["work", "done", "--goal", goalId, "--node", workId, "--claim", "Fixture sets up committed hidden file without overlap waiver"]);
  ok(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "Fixture criterion passes"]);
  write(workspace, "src/hidden.mjs", [
    `// governs: ${overlapped}`,
    "export function okFn() { return 1; }",
    "// governs: none",
    "if (true) { var leaked = 2; }",
    "",
  ].join("\n"));
  commit(workspace, "commit hidden line without work done");

  // Preflight surfaces behavior_overlap_unaddressed blocker with declarations_hidden_sources.
  const preflight = gdd(workspace, ["preflight", "--goal", goalId, "--json"]);
  assert.equal(preflight.status, 1);
  assert.equal(preflight.body.checks.behavior_gates, "fail");
  const overlapBlocker = preflight.body.blockers.find((b) => b.code === "behavior_overlap_unaddressed");
  assert.ok(overlapBlocker, `expected overlap blocker: ${JSON.stringify(preflight.body.blockers)}`);
  assert.deepEqual(overlapBlocker.details.declarations_hidden_sources, [
    { path: "src/hidden.mjs", side: "head", line: 3, end_line: 5, kind: "nameless", detail: "(nameless)" },
  ]);
  assert.match(overlapBlocker.message, /src\/hidden\.mjs:3-5/);

  // close-check and goal close both surface declarations_hidden_sources on behavior_overlap_unaddressed.
  const cc = gdd(workspace, ["close-check", "--head", "HEAD", "--branch", `goal/${goalId.toLowerCase()}`]);
  assert.equal(cc.status, 1);
  assert.equal(cc.body.code, "behavior_overlap_unaddressed");
  assert.deepEqual(cc.body.details.declarations_hidden_sources, [
    { path: "src/hidden.mjs", side: "head", line: 3, end_line: 5, kind: "nameless", detail: "(nameless)" },
  ]);
  assert.match(cc.body.message, /src\/hidden\.mjs:3-5/);

  const gc = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/hidden.mjs"]);
  assert.equal(gc.status, 1);
  assert.equal(gc.body.code, "behavior_overlap_unaddressed");
  assert.deepEqual(gc.body.details.declarations_hidden_sources, [
    { path: "src/hidden.mjs", side: "head", line: 3, end_line: 5, kind: "nameless", detail: "(nameless)" },
  ]);
  assert.match(gc.body.message, /src\/hidden\.mjs:3-5/);
});

// verifies: B-e7ec0f67, B-eb64b1d0
test("greedyWaiverCover selects minimum files, breaks ties by weight then ASCII path, and handles all identity kinds", (t) => {
  const workspace = makeWorkspace(t, "gdd-greedy-unit-");
  const outcome = addOutcome(workspace);
  const b1 = captureBehavior(workspace, outcome, "Behavior one holds.", "test");
  const b2 = captureBehavior(workspace, outcome, "Behavior two holds.", "test");
  const b3 = captureBehavior(workspace, outcome, "Behavior three holds.", "test");
  const b4 = captureBehavior(workspace, outcome, "Behavior four holds.", "test");
  const b5 = captureBehavior(workspace, outcome, "Behavior five holds.", "test");
  const b6 = captureBehavior(workspace, outcome, "Behavior six holds.", "test");
  const bUncov = captureBehavior(workspace, outcome, "Behavior seven has no test.", "test");

  // Configure multiple suites: Node AST/source, exit-only group, list_command, and coarse-only (excluded).
  ok(workspace, ["test", "configure", "--pattern", "checks/*.sh", "--command", "sh {files}", "--results", "exit", "--approved-by", "A Person"]);
  ok(workspace, ["test", "configure", "--pattern", "coarse/*.test.mjs", "--coarse-command", "echo coarse", "--results", "exit", "--approved-by", "A Person"]);

  // Big covering file covering b1, b2, b3 in a single test + extra unpicked test.
  write(workspace, "test/big.test.mjs", [
    "import test from 'node:test';",
    `// verifies: ${b1}, ${b2}, ${b3}`,
    "test('covers three', () => {});",
    "// verifies: none | unrelated fixture helper test",
    "test('unrelated', () => {});",
    "",
  ].join("\n"));
  // Smaller individual files that each cover only 1 behavior (should not be picked over big.test.mjs).
  write(workspace, "test/only-b1.test.mjs", `import test from 'node:test';\n// verifies: ${b1}\ntest('one', () => {});\n`);
  write(workspace, "test/only-b2.test.mjs", `import test from 'node:test';\n// verifies: ${b2}\ntest('two', () => {});\n`);

  // Tie-break on gain=1 for b4:
  // test/Z-small.test.mjs has 1 registration; test/a-big.test.mjs has 2 registrations -> Z-small wins by weight=1 < 2.
  write(workspace, "test/Z-small.test.mjs", `import test from 'node:test';\n// verifies: ${b4}\ntest('z small', () => {});\n`);
  write(workspace, "test/a-big.test.mjs", [
    "import test from 'node:test';",
    `// verifies: ${b4}`,
    "test('a big 1', () => {});",
    "// verifies: none | extra registration increasing file weight",
    "test('a big 2', () => {});",
    "",
  ].join("\n"));

  // Tie-break on gain=1 and weight=1 for b5: ASCII '-' (45) < '_' (95), 'A' (65) < 'a' (97).
  write(workspace, "test/tie-A.test.mjs", `import test from 'node:test';\n// verifies: ${b5}\ntest('tie A', () => {});\n`);
  write(workspace, "test/tie_a.test.mjs", `import test from 'node:test';\n// verifies: ${b5}\ntest('tie a', () => {});\n`);

  // Duplicate literal title + computed title -> positioned_test identities.
  write(workspace, "test/pos.test.mjs", [
    "import test from 'node:test';",
    `// verifies: ${b6}`,
    "test('dup', () => {});",
    "test('dup', () => {});",
    "const dyn = 'computed';",
    `// verifies: ${b6}`,
    "test(`${dyn}`, () => {});",
    "",
  ].join("\n"));

  // Exit-only group covering a behavior via S8 anchor comment.
  const bExit = captureBehavior(workspace, outcome, "Exit group behavior holds.", "checks");
  write(workspace, "checks/run.sh", `# governs: ${bExit}\nexit 0\n`);

  // Coarse-only owner must be excluded, so a behavior verified ONLY there stays uncovered.
  const bCoarseOnly = captureBehavior(workspace, outcome, "Coarse only behavior holds.", "coarse");
  write(workspace, "coarse/only.test.mjs", `import test from 'node:test';\n// verifies: ${bCoarseOnly}\ntest('coarse only', () => {});\n`);

  commit(workspace, "add suite files");

  const cover = greedyWaiverCover(workspace, PROCESS_ROOT, [bUncov, b6, b5, b4, b3, b2, b1, bExit, bCoarseOnly]);
  assert.equal(cover.algorithm, "greedy-min-file");
  assert.deepEqual(cover.target_behaviors, [b1, b2, b3, b4, b5, b6, bExit, bCoarseOnly, bUncov].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.deepEqual(cover.uncovered_behaviors, [bCoarseOnly, bUncov].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.deepEqual(cover.selected_files, [
    "test/big.test.mjs",
    "checks/run.sh",
    "test/Z-small.test.mjs",
    "test/tie-A.test.mjs",
    "test/pos.test.mjs",
  ]);

  // Verify exact keys on every selected_entries element.
  for (const item of cover.selected_entries) {
    assert.deepEqual(Object.keys(item).sort(), ["covered_behaviors", "entry_id", "identity", "selection_source", "verifies"]);
    assert.equal(item.selection_source, "controller");
  }
  const groupItem = cover.selected_entries.find((e) => e.identity.kind === "group");
  assert.deepEqual(groupItem.verifies, []);
  assert.deepEqual(groupItem.covered_behaviors, [bExit]);

  const posItem = cover.selected_entries.find((e) => e.identity.file === "test/pos.test.mjs");
  assert.equal(posItem.identity.kind, "test");
  assert.equal(typeof posItem.identity.line, "number");
  assert.equal(typeof posItem.identity.column, "number");
  assert.equal(posItem.identity.title, undefined);

  // Rule 17: unrecognized / malformed targetBehaviors inputs refuse invalid_value.
  assert.throws(() => greedyWaiverCover(workspace, PROCESS_ROOT, "not-an-array"), (err) => err.code === "invalid_value");
  assert.throws(() => greedyWaiverCover(workspace, PROCESS_ROOT, ["not-a-behavior"]), (err) => err.code === "invalid_value");
});

// verifies: B-e7ec0f67, B-eb64b1d0
test("greedyWaiverCover skips failing list_command owners cleanly and supports working list_command owners", (t) => {
  const workspace = makeWorkspace(t, "gdd-greedy-listed-");
  const outcome = addOutcome(workspace);
  const bListed = captureBehavior(workspace, outcome, "Listed behavior holds.", "listed");
  const bBroken = captureBehavior(workspace, outcome, "Broken listed behavior holds.", "broken-listed");

  write(workspace, "listed/one.py", `# verifies: ${bListed}\ndef test_one(): pass\n`);
  write(workspace, "broken-listed/two.py", `# verifies: ${bBroken}\ndef test_two(): pass\n`);
  write(workspace, "scripts/list-ok.mjs", [
    "console.log(JSON.stringify({ id: 'listed/one.py::test_one', file: 'listed/one.py', name: 'test_one', line: 2 }));",
  ].join("\n"));

  ok(workspace, [
    "test", "configure",
    "--pattern", "listed/*.py",
    "--command", "echo junit > {junit} && echo {ids}",
    "--results", "junit",
    "--list-command", `node scripts/list-ok.mjs {files}`,
    "--list-format", "gdd-list",
    "--comment", "#",
    "--approved-by", "A Person",
  ]);
  ok(workspace, [
    "test", "configure",
    "--pattern", "broken-listed/*.py",
    "--command", "echo junit > {junit} && echo {ids}",
    "--results", "junit",
    "--list-command", "node -e process.exit(2) {files}",
    "--list-format", "gdd-list",
    "--comment", "#",
    "--approved-by", "A Person",
  ]);
  commit(workspace, "add listed suites");

  const cover = greedyWaiverCover(workspace, PROCESS_ROOT, [bListed, bBroken]);
  assert.deepEqual(cover.covered_behaviors, [bListed]);
  assert.deepEqual(cover.uncovered_behaviors, [bBroken]);
  assert.equal(cover.selected_entries.length, 1);
  assert.deepEqual(cover.selected_entries[0].identity, {
    kind: "test",
    file: "listed/one.py",
    listed_id: "listed/one.py::test_one",
  });
});

// verifies: B-e7ec0f67, B-eb64b1d0
test("gdd test registry init defaults to greedy minimum-file cover, honors --dry-run, and refuses 100% uncovered", (t) => {
  const workspace = makeWorkspace(t, "gdd-init-greedy-");
  const outcome = addOutcome(workspace);
  write(workspace, "src/a.mjs", "// governs: none\nexport const val = 1;\n");
  commit(workspace, "add src/a.mjs");
  const bCovered = captureBehavior(workspace, outcome, "Covered behavior holds.", "src/a.mjs");
  const bUncov = captureBehavior(workspace, outcome, "Uncovered behavior holds.", "src/a.mjs");
  const bDefect = captureBehavior(workspace, outcome, "Goal fixture defect.", "src/other.mjs", { defect: "fixture defect to fix" });
  write(workspace, "src/a.mjs", `// governs: ${bCovered}, ${bUncov}\nexport const val = 1;\n`);
  write(workspace, "src/other.mjs", "// governs: none\nexport const other = 1;\n");
  write(workspace, "test/a.test.mjs", [
    "import test from 'node:test';",
    `// verifies: ${bCovered}`,
    "test('covers a', () => {});",
    "",
  ].join("\n"));
  commit(workspace, "anchor and add test");

  // Unknown goal refuses no_such_goal.
  assert.equal(gdd(workspace, ["test", "registry", "init", "--goal", "missing-goal"]).body.code, "no_such_goal");

  // Case 1: 100% uncovered goal -> dry-run previews uncovered_behaviors without writing; live refuses missing_argument.
  const { goalId: uncovGoal, workId: uncovWork } = startActiveGoal(workspace, outcome, { slug: "uncov-goal", defect: bDefect });
  write(workspace, "src/a.mjs", `// governs: ${bCovered}, ${bUncov}\nexport const val = 2;\n`);
  ok(workspace, [
    "work", "done", "--goal", uncovGoal, "--node", uncovWork,
    "--changed", "src/a.mjs",
    "--unaffected", `${bCovered}|not needed for this subcase`,
    "--unaffected", `${bUncov}|recorded waiver with no verifying test`,
    "--claim", "Adjusted val for uncovered behavior test",
  ]);
  // Re-test with ONLY bUncov waived and no undisposed overlap on bCovered (preserve bCovered first).
  const { goalId: onlyUncovGoal, workId: onlyUncovWork } = startActiveGoal(workspace, outcome, { slug: "only-uncov", defect: bDefect });
  ok(workspace, ["goal", "amend", "--goal", onlyUncovGoal, "--preserves", bCovered, "--approved-by", "A Person"]);
  ok(workspace, [
    "work", "done", "--goal", onlyUncovGoal, "--node", onlyUncovWork,
    "--changed", "src/a.mjs",
    "--unaffected", `${bUncov}|recorded waiver with no verifying test`,
    "--claim", "Adjusted val leaving only uncovered waiver",
  ]);
  commit(workspace, "commit onlyUncov work");

  const dryUncov = ok(workspace, ["test", "registry", "init", "--goal", onlyUncovGoal, "--dry-run"]);
  assert.equal(dryUncov.dry_run, true);
  assert.equal(dryUncov.applied, false);
  assert.equal(dryUncov.algorithm, "greedy-min-file");
  assert.deepEqual(dryUncov.target_behaviors, [bUncov]);
  assert.deepEqual(dryUncov.selected_files, []);
  assert.deepEqual(dryUncov.selected_entries, []);
  assert.deepEqual(dryUncov.covered_behaviors, []);
  assert.deepEqual(dryUncov.uncovered_behaviors, [bUncov]);
  assert.deepEqual(dryUncov.registry, { entries: 0, pass: 0, pending: 0, fail: 0, exit_only: 0, revision: 0, digest: null });
  assert.equal(existsSync(join(workspace, ".gdd/goals", onlyUncovGoal, "registry.json")), false);

  const liveUncov = gdd(workspace, ["test", "registry", "init", "--goal", onlyUncovGoal]);
  assert.equal(liveUncov.status, 1);
  assert.equal(liveUncov.body.code, "missing_argument");
  assert.deepEqual(liveUncov.body.details.uncovered_behaviors, [bUncov]);
  assert.equal(existsSync(join(workspace, ".gdd/goals", onlyUncovGoal, "registry.json")), false);

  // Case 2: Mixed covered + uncovered via uncovGoal (both bCovered and bUncov in U).
  const dryMixed = ok(workspace, ["test", "registry", "init", "--goal", uncovGoal, "--dry-run"]);
  assert.equal(dryMixed.dry_run, true);
  assert.equal(dryMixed.applied, false);
  assert.equal(dryMixed.algorithm, "greedy-min-file");
  assert.deepEqual(dryMixed.covered_behaviors, [bCovered]);
  assert.deepEqual(dryMixed.uncovered_behaviors, [bUncov]);
  assert.equal(dryMixed.registry.entries, 1);
  assert.equal(dryMixed.registry.pending, 1);
  assert.equal(dryMixed.registry.revision, 1);
  assert.equal(existsSync(join(workspace, ".gdd/goals", uncovGoal, "registry.json")), false);

  const liveMixed = ok(workspace, ["test", "registry", "init", "--goal", uncovGoal]);
  assert.equal(liveMixed.applied, true);
  assert.equal(liveMixed.algorithm, "greedy-min-file");
  assert.deepEqual(liveMixed.covered_behaviors, [bCovered]);
  assert.deepEqual(liveMixed.uncovered_behaviors, [bUncov]);
  assert.deepEqual(liveMixed.selected_files, ["test/a.test.mjs"]);

  const storedRegistry = JSON.parse(readFileSync(join(workspace, ".gdd/goals", uncovGoal, "registry.json"), "utf8"));
  assert.deepEqual(validateAgainst(PROCESS_ROOT, "test-registry.schema.json", storedRegistry, "registry.json"), []);
  assert.equal(storedRegistry.initial_selection.by, "agent");
  assert.equal(storedRegistry.initial_selection.kind, "agent");
  assert.equal(storedRegistry.entries[0].selection_source, "controller");
  assert.deepEqual(storedRegistry.entries[0].history[0], {
    at: NOW,
    from: null,
    to: "PENDING",
    cause: "selected",
    by: "controller",
    run: null,
    detail: {
      reason: "greedy minimum-file tested-waiver cover",
      behaviors: [bCovered],
      paths: [],
      attribution: null,
    },
  });

  // Case 3: Missing .gdd/tests.json refuses test_command_unconfigured when U is non-empty.
  rmSync(join(workspace, ".gdd/tests.json"));
  const missingCfg = gdd(workspace, ["test", "registry", "init", "--goal", onlyUncovGoal]);
  assert.equal(missingCfg.status, 1);
  assert.equal(missingCfg.body.code, "test_command_unconfigured");
});

// verifies: B-d3f53dd7, B-bf86bcf8
test("work done --changed detects uncommitted declarations_hidden edits in working tree with live grain and offending_lines", (t) => {
  const workspace = makeWorkspace(t, "gdd-worktree-hidden-");
  const outcome = addOutcome(workspace);
  const bOne = captureBehavior(workspace, outcome, "exported fn returns 1.", "src/mod.mjs");
  const bDefect = captureBehavior(workspace, outcome, "defect placeholder.", "src/other.mjs", { defect: "seed defect" });
  write(workspace, "src/mod.mjs", `// governs: ${bOne}\nexport function fn() {\n  return 1;\n}\n`);
  write(workspace, "src/other.mjs", "// governs: none\nexport const other = 1;\n");
  commit(workspace, "baseline");

  const { goalId, workId } = startActiveGoal(workspace, outcome, { slug: "worktree-hidden", defect: bDefect });
  // Edit ONLY in the working tree (not committed to HEAD) introducing a declarations_hidden construct.
  write(
    workspace,
    "src/mod.mjs",
    `// governs: ${bOne}\nexport function fn() {\n  return 1;\n}\n// governs: none\nif (true) { var leaked = 2; }\n`,
  );

  const refused = gdd(workspace, [
    "work", "done", "--goal", goalId, "--node", workId,
    "--changed", "src/mod.mjs",
    "--claim", "Edited fn in working tree to verify declarations_hidden diagnostics",
  ]);
  assert.equal(refused.status, 1, JSON.stringify(refused.body));
  assert.equal(refused.body.code, "behavior_overlap_unaddressed");
  assert.deepEqual(refused.body.details.grain, [{
    path: "src/mod.mjs",
    grain: "file",
    reason: "declarations_hidden",
    offending_lines: [{ side: "head", line: 5, end_line: 7, kind: "nameless", detail: "(nameless)" }],
    per_file: 1,
    asked: 1,
    narrowed_from: "base_commit",
    narrowed_from_commit: git(workspace, "merge-base", "HEAD", "main"),
    narrowing_fallback: "head_in_integration_branch",
  }]);
  assert.deepEqual(refused.body.details.declarations_hidden_sources, [
    { path: "src/mod.mjs", side: "head", line: 5, end_line: 7, kind: "nameless", detail: "(nameless)" },
  ]);
  assert.match(refused.body.message, /src\/mod\.mjs:5-7/);
});

// verifies: B-e7ec0f67, B-eb64b1d0
test("computeGreedyWaiverCover and gdd test registry init fall back to positioned_test for empty-string literal test titles", (t) => {
  const workspace = makeWorkspace(t, "gdd-empty-title-");
  const outcome = addOutcome(workspace);
  const bOne = captureBehavior(workspace, outcome, "a equals one.", "src/a.mjs");
  const bDefect = captureBehavior(workspace, outcome, "defect placeholder.", "src/b.mjs", { defect: "seed defect" });
  write(workspace, "src/a.mjs", `// governs: ${bOne}\nexport const a = 1;\n`);
  write(workspace, "src/b.mjs", "// governs: none\nexport const b = 1;\n");
  write(workspace, "test/empty-title.test.mjs", `import test from "node:test";\n// verifies: ${bOne}\ntest("", () => {});\n`);
  commit(workspace, "baseline");

  const { goalId, workId } = startActiveGoal(workspace, outcome, { slug: "empty-title", defect: bDefect });
  write(workspace, "src/a.mjs", `// governs: ${bOne}\nexport const a = 2;\n`);
  commit(workspace, "touch a");
  ok(workspace, [
    "work", "done", "--goal", goalId, "--node", workId,
    "--changed", "src/a.mjs",
    "--unaffected", `${bOne}|value change preserves behavior for empty-title fixture`,
    "--claim", "Adjusted a while preserving existing behavior for empty-title fixture",
  ]);
  commit(workspace, "record work");

  const dry = ok(workspace, ["test", "registry", "init", "--goal", goalId, "--dry-run"]);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.selected_files, ["test/empty-title.test.mjs"]);
  assert.deepEqual(dry.selected_entries.map((entry) => entry.identity), [
    { kind: "test", file: "test/empty-title.test.mjs", line: 3, column: 1 },
  ]);

  const live = ok(workspace, ["test", "registry", "init", "--goal", goalId]);
  assert.equal(live.applied, true);
  const stored = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "registry.json"), "utf8"));
  assert.deepEqual(validateAgainst(PROCESS_ROOT, "test-registry.schema.json", stored, "registry.json"), []);
  assert.deepEqual(stored.entries[0].identity, { kind: "test", file: "test/empty-title.test.mjs", line: 3, column: 1 });
  assert.match(stored.entries[0].registration_digest, /^[0-9a-f]{64}$/);
});

// verifies: B-e7ec0f67, B-eb64b1d0
test("gdd test registry init defaults to greedy-min-file from undisposed overlapping behaviors alone with zero waivers", (t) => {
  const workspace = makeWorkspace(t, "gdd-overlap-only-init-");
  const outcome = addOutcome(workspace);
  const bOne = captureBehavior(workspace, outcome, "a equals one.", "src/a.mjs");
  const bOther = captureBehavior(workspace, outcome, "other equals one.", "src/other.mjs");
  const bDefect = captureBehavior(workspace, outcome, "defect placeholder.", "src/b.mjs", { defect: "seed defect" });
  write(workspace, "src/a.mjs", `// governs: ${bOne}\nexport const a = 1;\n`);
  write(workspace, "src/other.mjs", `// governs: ${bOther}\nexport const other = 1;\n`);
  write(workspace, "src/b.mjs", "// governs: none\nexport const b = 1;\n");
  write(workspace, "test/overlap.test.mjs", `import test from "node:test";\n// verifies: ${bOne}\ntest("a holds", () => {});\n`);
  write(workspace, "test/other.test.mjs", `import test from "node:test";\n// verifies: ${bOther}\ntest("other holds", () => {});\n`);
  commit(workspace, "baseline");

  git(workspace, "checkout", "-q", "-b", "goal/overlap-only-init");
  const { goalId } = startActiveGoal(workspace, outcome, { slug: "overlap-only", defect: bDefect });
  // Commit a change to src/a.mjs with NO work done and NO --unaffected waivers recorded.
  write(workspace, "src/a.mjs", `// governs: ${bOne}\nexport const a = 2;\n`);
  commit(workspace, "touch a without work done");

  const dry = ok(workspace, ["test", "registry", "init", "--goal", goalId, "--dry-run"]);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.applied, false);
  assert.equal(dry.algorithm, "greedy-min-file");
  assert.deepEqual(dry.target_behaviors, [bOne]);
  assert.deepEqual(dry.selected_files, ["test/overlap.test.mjs"]);
  assert.deepEqual(dry.covered_behaviors, [bOne]);
  assert.deepEqual(dry.uncovered_behaviors, []);
  assert.equal(existsSync(join(workspace, ".gdd/goals", goalId, "registry.json")), false);

  const live = ok(workspace, ["test", "registry", "init", "--goal", goalId]);
  assert.equal(live.applied, true);
  assert.equal(live.algorithm, "greedy-min-file");
  assert.deepEqual(live.target_behaviors, [bOne]);
  assert.deepEqual(live.selected_files, ["test/overlap.test.mjs"]);
  assert.deepEqual(live.covered_behaviors, [bOne]);
  assert.deepEqual(live.uncovered_behaviors, []);

  const stored = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "registry.json"), "utf8"));
  assert.deepEqual(validateAgainst(PROCESS_ROOT, "test-registry.schema.json", stored, "registry.json"), []);
  assert.equal(stored.entries.length, 1);
  assert.deepEqual(stored.entries[0].identity, { kind: "test", file: "test/overlap.test.mjs", title: "a holds" });
});
