// Process designer: Rodney Willis
// gdd cost --goal: the time a goal's own log can account for, read without
// writing, with every measure it cannot compute named as unknown.

import { fixtureDir } from "./fixture-temp.mjs";
import { fixtureControllerArgs } from './session-fixture.mjs';
import assert from "node:assert/strict";
import { reportInvocation, finishFixtureReview } from "./certification-fixture.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { tokenSheet, costSheet, costRow, costTotals, renderCostSheet, renderCostRows } from "../lib/cost.mjs";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|cost sheet fixtures create goals only to read their logs"];

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

const NOW = "2026-09-29T12:00:00Z";

function gdd(root, args, { now = NOW, env = {} } = {}) {
  const childEnv = { ...process.env, GDD_GATES_RUNNING: "1", ...env };
  // A developer's shell must not point a fixture at the real session home.
  // Nor may it point a fixture at the developer's reviewer config, which outranks the fixture's own.
  for (const name of ["GDD_CLAUDE_SESSION_ROOT", "GDD_CODEX_SESSION_ROOT", "GDD_GROK_SESSION_ROOT", "GDD_GEMINI_SESSION_ROOT", "GDD_CERTIFICATION_CONFIG"]) {
    if (!(name in env)) delete childEnv[name];
  }
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--actor", "agent", "--now", now, ...args]),
    { encoding: "utf8", env: childEnv });
  const out = result.stdout || result.stderr;
  let parsed;
  try { parsed = JSON.parse(out); } catch { return { ok: false, raw: out, stderr: result.stderr }; }
  return args.includes("certify") && args.includes("run") ? finishFixtureReview(parsed, next => gdd(root, next, { now, env }), args, root) : parsed;
}

function git(root, ...args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

/** A fresh repository with one lightweight goal rooted in a defect, started at `created`. */
function fixtureGoal(created = "2026-09-29T08:00:00Z") {
  const root = fixtureDir("gdd-cost-");
  git(root, "init", "-q");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(gdd(root, ["init"]).ok, true);
  git(root, "add", "gdd", "gdd.cmd");
  git(root, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  const captured = gdd(root, ["behavior", "capture", "--statement", "The probe prints nothing.", "--applies-to", "src/probe.mjs", "--defect", "it should print the time"], { now: created });
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const started = gdd(root, ["goal", "start", "--title", "Probe run", "--outcome", "the probe prints the time", "--success", "the time is printed",
    "--slug", "probe", ...FIXTURE_NONE, "--from-defect", captured.behavior_id], { now: created });
  assert.equal(started.ok, true, JSON.stringify(started));
  // Certification runs close's gates first (test registry included), so the fixture goal states that it has no tests.
  const registry = gdd(root, ["test", "registry", "init", "--goal", started.goal_id, "--empty", "--reason", "Fixture goal has no tests to run"], { now: created });
  assert.equal(registry.ok, true, JSON.stringify(registry));
  return { root, goalId: started.goal_id };
}

const eventsPath = (root, goalId) => join(root, ".gdd/goals", goalId, "events.jsonl");
const graphPath = (root, goalId) => join(root, ".gdd/goals", goalId, "graph.json");

/** Appends one event line, numbered after the last, as the controller would have written it. */
function appendEvent(root, goalId, type, timestamp, payload = {}) {
  const lines = readFileSync(eventsPath(root, goalId), "utf8").trim().split("\n");
  const id = `EVT-${String(lines.length + 1).padStart(6, "0")}`;
  const event = { schema_version: "1.0", id, goal_id: goalId, type, timestamp, actor: "controller", operation_id: `op-fixture-${id}`, payload };
  writeFileSync(eventsPath(root, goalId), `${lines.join("\n")}\n${JSON.stringify(event)}\n`);
  return id;
}

function addNode(root, goalId, node) {
  const graph = JSON.parse(readFileSync(graphPath(root, goalId), "utf8"));
  graph.nodes.push(node);
  writeFileSync(graphPath(root, goalId), `${JSON.stringify(graph, null, 2)}\n`);
}

function setStatus(root, goalId, status) {
  const path = join(root, ".gdd/goals", goalId, "goal.json");
  const goal = JSON.parse(readFileSync(path, "utf8"));
  goal.status = status;
  writeFileSync(path, `${JSON.stringify(goal, null, 2)}\n`);
}

function cost(root, goalId, extra = []) {
  const result = gdd(root, ["cost", "--goal", goalId, ...extra]);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

const unknownNamed = (sheet, measure) => sheet.unknown.filter((entry) => entry.measure === measure);

// verifies: B-421f0921
test("a run with missing measurements leaves grouped totals unknown", () => {
  const rung = { provider: "codex", model: "probe", reasoning: "high" };
  const sheet = costSheet({ events: [{ type: "run.finished", timestamp: NOW, payload: {
    role: "coder", node: "WORK-0001", rung, status: "succeeded", duration_ms: null, tokens: null,
  } }], nodes: [], now: NOW });
  assert.equal(sheet.runs.items[0].duration_ms, null);
  assert.equal(sheet.runs.by_node[0].duration_ms, null);
  assert.equal(sheet.runs.by_rung[0].duration_ms, null);
  assert.equal(sheet.runs.by_node[0].tokens, null);
  assert.equal(unknownNamed(sheet, "run_duration").length, 1);
  assert.equal(unknownNamed(sheet, "run_tokens").length, 1);
});

// verifies: B-351761cb
test("a run on a harness with no usage reader is named unknown with its reason, and a covered harness is not", () => {
  const served = (harness) => ({ provider: "served", harness, format: "openai", endpoint: "https://openrouter.ai/api", model: "gpt-4.1", api_key_env: "OPENROUTER_KEY" });
  const run = (node, rung) => ({ type: "run.finished", timestamp: NOW, payload: { role: "coder", node, rung, status: "succeeded", duration_ms: 1, tokens: null } });
  const providers = { pi: { usage: "none" }, hermes: { usage: "codex" } };
  const sheet = costSheet({ events: [
    run("WORK-0001", served("codex")),
    run("WORK-0002", served("copilot")),
    run("WORK-0003", { provider: "copilot", model: "gpt-5", reasoning: "medium" }),
    run("WORK-0004", { provider: "pi", model: "m", reasoning: "medium" }),
    run("WORK-0005", { provider: "hermes", model: "m", reasoning: "medium" }),
    run("WORK-0006", { provider: "omp", model: "m", reasoning: "medium" }),
    run("WORK-0002", served("copilot")),
  ], nodes: [], now: NOW, providers });
  const named = unknownNamed(sheet, "run_usage");
  assert.deepEqual(named.map((entry) => [entry.subject, entry.harness]),
    [["WORK-0002", "copilot"], ["WORK-0003", "copilot"], ["WORK-0004", "pi"], ["WORK-0006", "omp"]]);
  assert.match(named[0].reason, /copilot.*no session record.*tokens/);
  assert.match(named[2].reason, /usage none/);
  assert.match(named[3].reason, /not described in \.gdd\/models\.json/);
  assert.match(renderCostSheet({ ...sheet, goal_id: "GOAL-test", status: "active" }), /- run_usage WORK-0002: .*copilot/);
  const unread = costSheet({ events: [run("WORK-0004", { provider: "pi", model: "m", reasoning: "medium" })], nodes: [], now: NOW, providers: null });
  assert.match(unknownNamed(unread, "run_usage")[0].reason, /\.gdd\/models\.json could not be read/);
});

// verifies: B-7351557c
test("a cost sheet names each unpriced model under unpriced_lines by provider and model", () => {
  const record = (provider, model) => ({ source: "read", provider, model, reasoning: null, role: "coder", node_id: null, round: null,
    ended_at: "2026-09-29T10:00:00Z", tokens: { input: 10, output: 5 }, time_ms: {} });
  const prices = ["input", "output"].map((type) => ({ provider: "claude", model: "sonnet", type, per_million: 1, currency: "USD", effective_from: "2026-09-01" }));
  const sheet = costSheet({ events: [], nodes: [], now: NOW, usage: { ledger: true, records: [record("claude", "sonnet"), record("codex", "deepseek-v3"), record("codex", "deepseek-v3")] }, prices: { entries: prices } });
  assert.deepEqual(sheet.unpriced_lines, [{ provider: "codex", model: "deepseek-v3", lines: 2, tokens: { input: 20, output: 10 } }]);
  assert.equal(sheet.worker_tokens.dollars.unpriced_lines, 2);
  assert.match(renderCostSheet({ ...sheet, goal_id: "GOAL-test", status: "active" }), /unpriced codex deepseek-v3\s+2 line\(s\), input=20, output=10/);
  assert.equal(costSheet({ events: [], nodes: [], now: NOW, usage: { ledger: true, records: [] } }).unpriced_lines, null);
});

// verifies: B-7351557c, B-6040138b
test("cache re-writes use the cache-write price and aggregate across goal rows", () => {
  const record = (rewrite) => ({ source: "read", provider: "claude", model: "sonnet", reasoning: null,
    role: "coder", node_id: null, round: null, ended_at: "2026-09-29T10:00:00Z",
    tokens: { cache_write_5m: 100, cache_write_1h: 40 }, ...(rewrite === undefined ? {} : { cache_rewrite: rewrite }) });
  const prices = ["cache_write_5m", "cache_write_1h"].map((type) => ({ provider: "claude", model: "sonnet", type,
    per_million: 1000000, currency: "USD", effective_from: "2026-09-01" }));
  const tokens = tokenSheet([record({ cache_write_5m: 25, cache_write_1h: 10 }), record(undefined)], prices);
  assert.equal(tokens.cache_rewrite.records_without, 1);
  assert.deepEqual(tokens.cache_rewrite.totals, { cache_write_5m: 25, cache_write_1h: 10, unjudged: 0 });
  assert.deepEqual(tokens.cache_rewrite.by_type.cache_write_5m, { rewrite: { USD: 25 }, all: { USD: 100 } });
  assert.deepEqual(tokens.cache_rewrite.dollars.amounts, { USD: 35 });
  assert.equal(tokens.cache_rewrite.lines[0].reasoning, null);
  const unpriced = tokenSheet([record({ cache_write_5m: 5 })], []).cache_rewrite;
  assert.equal(unpriced.lines[0].price, null);
  assert.deepEqual(unpriced.dollars,
    { amounts: {}, priced_lines: 0, unpriced_lines: 1 });
  const base = { goal_id: "GOAL-test", status: "active", elapsed_to_last_satisfied: null,
    human_wait: { total_ms: 0 }, reviewer_rounds: [], worker_tokens: tokens, unknown: [] };
  const row = costRow(base);
  assert.equal(row.cache_rewrite_tokens.cache_write_5m, 25);
  assert.equal(row.cache_rewrite_dollars.partial, true);
  const unknownRow = costRow({ ...base, goal_id: "GOAL-old", worker_tokens: tokenSheet([record(undefined)], prices) });
  assert.equal(unknownRow.cache_rewrite_tokens, null);
  const totals = costTotals([row, unknownRow]);
  assert.equal(totals.cache_rewrite.unknown, 1);
  assert.equal(totals.cache_rewrite.partial, 1);
  assert.deepEqual(totals.cache_rewrite.dollars.by_type.cache_write_5m.rewrite, { USD: 25 });
  assert.match(renderCostRows({ scope: "all", rows: [row, unknownRow], totals }), /cache re-write 25 5m/);
  const unjudged = tokenSheet([record({ cache_write_5m: 0, cache_write_1h: 0, unjudged: 1 })], prices);
  const unjudgedSheet = costSheet({ events: [], nodes: [], now: NOW,
    usage: { ledger: true, records: [{ ...record({ cache_write_5m: 0, cache_write_1h: 0, unjudged: 1 }), time_ms: {} }] },
    prices: { entries: prices } });
  const unjudgedRow = costRow(unjudgedSheet);
  assert.equal(unjudgedRow.cache_rewrite_dollars.partial, true);
  assert.equal(costTotals([unjudgedRow]).cache_rewrite.partial, 1);
  assert.match(renderCostSheet(unjudgedSheet), /cache_rewrite\s+0 5m, 0 1h, 1 unjudged; partial:/);
  assert.match(renderCostRows({ scope: "all", rows: [unjudgedRow], totals: costTotals([unjudgedRow]) }), /cache re-write 0 5m, 0 1h, .* partial/);
});

// verifies: B-7351557c, B-6040138b
test("repository and release goal rows disclose partially missing token types", () => {
  const record = (missing) => ({ source: "read", provider: "claude", model: "sonnet", reasoning: null,
    role: "coder", node_id: null, round: null, ended_at: NOW, time_ms: {},
    tokens: { input: 10, reasoning: 5 }, ...(missing ? { tokens_missing: { reasoning: 1 } } : {}) });
  const sheet = costSheet({ events: [], nodes: [], now: NOW,
    usage: { ledger: true, records: [record(false), record(true)] }, prices: { entries: [] } });
  const row = costRow({ ...sheet, goal_id: "GOAL-partial", status: "active" });
  assert.equal(row.tokens_missing.reasoning, 1);
  for (const scope of ["all", "release"]) {
    const rendered = renderCostRows({ scope, rows: [row], totals: costTotals([row]) });
    assert.match(rendered, /reasoning=10[^\n]*partial[^\n]*1 record/);
  }
});

// verifies: B-a4c59b58
test("cache re-write is null with an exact reason when no read record was measured", () => {
  const base = { events: [], nodes: [], now: NOW, prices: { entries: [] } };
  const record = { source: "read", provider: "claude", model: "sonnet", reasoning: null,
    role: "coder", node_id: null, round: null, ended_at: NOW, time_ms: {}, tokens: { cache_write_5m: 10 } };
  const before = costSheet({ ...base, usage: { ledger: true, records: [record] } });
  assert.equal(before.worker_tokens.cache_rewrite, null);
  assert.deepEqual(unknownNamed(before, "cache_rewrite"), [{ measure: "cache_rewrite", reason: "read before re-writes were counted; re-read with usage backfill" }]);
  const other = costSheet({ ...base, usage: { ledger: true, records: [{ ...record, provider: "codex" }] } });
  assert.equal(other.worker_tokens.cache_rewrite, null);
  assert.deepEqual(unknownNamed(other, "cache_rewrite"), [{ measure: "cache_rewrite", reason: "no Claude read record" }]);
});

// verifies: B-4f8fe7b3
test("elapsed to the first and to the last goal.satisfied are the differences of the event timestamps, and differ on a reopened goal", () => {
  const { root, goalId } = fixtureGoal("2026-09-29T08:00:00Z");
  appendEvent(root, goalId, "goal.satisfied", "2026-09-29T09:30:00Z");
  appendEvent(root, goalId, "goal.reopened", "2026-09-29T09:40:00Z");
  appendEvent(root, goalId, "goal.satisfied", "2026-09-29T11:00:00Z");
  const sheet = cost(root, goalId);
  assert.deepEqual(sheet.elapsed_to_first_satisfied, { from: "2026-09-29T08:00:00Z", to: "2026-09-29T09:30:00Z", ms: 90 * 60000 });
  assert.deepEqual(sheet.elapsed_to_last_satisfied, { from: "2026-09-29T08:00:00Z", to: "2026-09-29T11:00:00Z", ms: 180 * 60000 });
  assert.equal(unknownNamed(sheet, "elapsed_to_first_satisfied").length, 0);
});

// verifies: B-4f8fe7b3
test("a goal with one goal.satisfied has equal first and last elapsed; a goal never satisfied has both unknown by name", () => {
  const once = fixtureGoal("2026-09-29T08:00:00Z");
  appendEvent(once.root, once.goalId, "goal.satisfied", "2026-09-29T08:45:00Z");
  const sheet = cost(once.root, once.goalId);
  assert.equal(sheet.elapsed_to_first_satisfied.ms, 45 * 60000);
  assert.deepEqual(sheet.elapsed_to_last_satisfied, sheet.elapsed_to_first_satisfied);

  const never = fixtureGoal();
  const open = cost(never.root, never.goalId);
  assert.equal(open.elapsed_to_first_satisfied, null);
  assert.equal(open.elapsed_to_last_satisfied, null);
  assert.equal(unknownNamed(open, "elapsed_to_first_satisfied").length, 1);
  assert.equal(unknownNamed(open, "elapsed_to_last_satisfied").length, 1);
  assert.match(unknownNamed(open, "elapsed_to_first_satisfied")[0].reason, /goal\.satisfied/);
});

// verifies: B-0369d457
test("one human_wait line per decision: raised, answered and their difference; a total over answered decisions; an open decision reported with its age, not a wait", () => {
  const { root, goalId } = fixtureGoal();
  addNode(root, goalId, { id: "DEC-0001", type: "decision", title: "q1", status: "resolved", created_at: "2026-09-29T09:00:00Z", updated_at: "2026-09-29T09:30:00Z", attributes: { question: "q1", answered_at: "2026-09-29T09:30:00Z" } });
  addNode(root, goalId, { id: "DEC-0002", type: "decision", title: "q2", status: "resolved", created_at: "2026-09-29T10:00:00Z", updated_at: "2026-09-29T10:05:00Z", attributes: { question: "q2", answered_at: "2026-09-29T10:05:00Z" } });
  addNode(root, goalId, { id: "DEC-0003", type: "decision", title: "q3", status: "pending", created_at: "2026-09-29T11:00:00Z", updated_at: "2026-09-29T11:00:00Z", attributes: { question: "q3" } });
  const sheet = cost(root, goalId);
  assert.deepEqual(sheet.human_wait.decisions, [
    { decision_id: "DEC-0001", raised_at: "2026-09-29T09:00:00Z", answered_at: "2026-09-29T09:30:00Z", ms: 30 * 60000 },
    { decision_id: "DEC-0002", raised_at: "2026-09-29T10:00:00Z", answered_at: "2026-09-29T10:05:00Z", ms: 5 * 60000 },
    { decision_id: "DEC-0003", raised_at: "2026-09-29T11:00:00Z", open: true, age_ms: 60 * 60000 },
  ]);
  assert.equal(sheet.human_wait.total_ms, 35 * 60000);
  assert.equal(sheet.human_wait.answered, 2);
  assert.equal(sheet.human_wait.open, 1);
  assert.equal("ms" in sheet.human_wait.decisions[2], false, "an open decision has no wait");
});

// verifies: B-8ae10b03
test("one work_item_span per work item from its work.started and work.completed events, unknown by name for an item missing either", () => {
  const { root, goalId } = fixtureGoal();
  for (const id of ["WORK-0001", "WORK-0002", "WORK-0003"]) {
    addNode(root, goalId, { id, type: "work_item", title: id, status: "ready", attributes: {}, created_at: "2026-09-29T08:00:00Z", updated_at: "2026-09-29T08:00:00Z" });
  }
  appendEvent(root, goalId, "work.started", "2026-09-29T08:10:00Z", { node_id: "WORK-0001", status: "active" });
  appendEvent(root, goalId, "work.completed", "2026-09-29T08:40:00Z", { node_id: "WORK-0001", status: "done" });
  appendEvent(root, goalId, "work.started", "2026-09-29T08:20:00Z", { node_id: "WORK-0002", status: "active" });
  const sheet = cost(root, goalId);
  assert.deepEqual(sheet.work_item_span, [
    { node_id: "WORK-0001", started_at: "2026-09-29T08:10:00Z", completed_at: "2026-09-29T08:40:00Z", ms: 30 * 60000 },
    { node_id: "WORK-0002", started_at: "2026-09-29T08:20:00Z", completed_at: null, ms: null },
    { node_id: "WORK-0003", started_at: null, completed_at: null, ms: null },
  ]);
  const unknown = unknownNamed(sheet, "work_item_span").map((entry) => entry.subject);
  assert.deepEqual(unknown, ["WORK-0002", "WORK-0003"]);
  assert.match(unknownNamed(sheet, "work_item_span")[0].reason, /work\.completed/);
  assert.match(unknownNamed(sheet, "work_item_span")[1].reason, /work\.started/);
});

// verifies: B-a4c59b58
test("with no usage ledger the unknown list names worker_tokens, active_work, blocked and idle, and no unknown measure is printed as 0", () => {
  const { root, goalId } = fixtureGoal();
  const sheet = cost(root, goalId);
  for (const measure of ["worker_tokens", "active_work", "blocked", "idle"]) {
    assert.equal(unknownNamed(sheet, measure).length, 1, `${measure} is named unknown`);
    assert.notEqual(sheet[measure], 0, `${measure} is not printed as 0`);
    assert.equal(sheet[measure], null);
  }
  for (const entry of sheet.unknown) {
    assert.equal(typeof entry.reason, "string");
    assert.ok(entry.reason.length > 0);
  }
  assert.equal(JSON.stringify(sheet).includes("\"dollars\""), false, "no dollar figure");
});

// verifies: B-855bc18c
test("gdd cost appends nothing to any goal log and changes no goal's status, on active, satisfied, accepted and cancelled goals", () => {
  const snapshot = (root) => {
    const files = {};
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else files[path] = readFileSync(path, "utf8");
      }
    };
    walk(join(root, ".gdd"));
    return files;
  };
  for (const status of ["active", "satisfied", "accepted", "cancelled"]) {
    const { root, goalId } = fixtureGoal();
    appendEvent(root, goalId, "goal.satisfied", "2026-09-29T09:00:00Z");
    if (status !== "active") setStatus(root, goalId, status);
    const before = snapshot(root);
    const sheet = cost(root, goalId);
    assert.equal(sheet.status, status);
    assert.deepEqual(snapshot(root), before, `cost wrote nothing on a ${status} goal`);
  }
});

// verifies: B-5bd1287f
test("an event whose timestamp does not parse, a decision with no created_at, and an unparseable log line make only the measures that needed them unknown, each named, and the rest still print", () => {
  const { root, goalId } = fixtureGoal("2026-09-29T08:00:00Z");
  for (const id of ["WORK-0001", "WORK-0002"]) {
    addNode(root, goalId, { id, type: "work_item", title: id, status: "done", attributes: {}, created_at: "2026-09-29T08:00:00Z", updated_at: "2026-09-29T08:00:00Z" });
  }
  appendEvent(root, goalId, "work.started", "2026-09-29T08:10:00Z", { node_id: "WORK-0001" });
  const bad = appendEvent(root, goalId, "work.completed", "yesterday afternoon", { node_id: "WORK-0001" });
  appendEvent(root, goalId, "work.started", "2026-09-29T08:10:00Z", { node_id: "WORK-0002" });
  appendEvent(root, goalId, "work.completed", "2026-09-29T08:25:00Z", { node_id: "WORK-0002" });
  appendEvent(root, goalId, "goal.satisfied", "2026-09-29T09:00:00Z");
  writeFileSync(eventsPath(root, goalId), `${readFileSync(eventsPath(root, goalId), "utf8")}{not json\n`);
  addNode(root, goalId, { id: "DEC-0001", type: "decision", title: "q1", status: "resolved", updated_at: "2026-09-29T09:30:00Z", attributes: { question: "q1", answered_at: "2026-09-29T09:30:00Z" } });
  addNode(root, goalId, { id: "DEC-0002", type: "decision", title: "q2", status: "resolved", created_at: "2026-09-29T10:00:00Z", updated_at: "2026-09-29T10:05:00Z", attributes: { question: "q2", answered_at: "2026-09-29T10:05:00Z" } });
  const sheet = cost(root, goalId);

  const span = unknownNamed(sheet, "work_item_span");
  assert.equal(span.length, 1);
  assert.equal(span[0].subject, "WORK-0001");
  assert.match(span[0].reason, new RegExp(bad));
  assert.equal(sheet.work_item_span.find((row) => row.node_id === "WORK-0002").ms, 15 * 60000);

  const wait = unknownNamed(sheet, "human_wait");
  assert.equal(wait.length, 1);
  assert.equal(wait[0].subject, "DEC-0001");
  assert.match(wait[0].reason, /created_at/);
  assert.equal(sheet.human_wait.decisions.find((row) => row.decision_id === "DEC-0002").ms, 5 * 60000);
  assert.equal(sheet.human_wait.total_ms, null, "a total over a wait it cannot compute is unknown, not the sum of the rest");
  assert.equal(unknownNamed(sheet, "human_wait_total").length, 1);

  assert.equal(sheet.elapsed_to_first_satisfied.ms, 60 * 60000);
  assert.ok(sheet.unreadable.some((entry) => entry.source === bad && /timestamp/.test(entry.reason)));
  assert.ok(sheet.unreadable.some((entry) => /line \d+/.test(entry.source)));
  assert.ok(sheet.unreadable.some((entry) => entry.source === "DEC-0001"));
});

// verifies: B-5bd1287f
test("a timestamp without a zone is not a timestamp the cost sheet reads", () => {
  const { root, goalId } = fixtureGoal("2026-09-29T08:00:00Z");
  const bad = appendEvent(root, goalId, "goal.satisfied", "2026-09-29 09:00:00");
  const sheet = cost(root, goalId);
  assert.equal(sheet.elapsed_to_first_satisfied, null);
  assert.match(unknownNamed(sheet, "elapsed_to_first_satisfied")[0].reason, new RegExp(bad));
});

// verifies: B-26109b60
test("certify run appends certify.started, certification.answered carries rung and tokens, and the sheet prints reviewer_wait, rung and tokens per round", () => {
  const { root, goalId } = fixtureGoal();
  const script = join(fixtureDir("gdd-cost-rev-"), "reviewer.mjs");
  writeFileSync(script, [
    "process.stderr.write('certify.sh: answered by codex gpt-test high\\n');",
    "process.stdout.write('SC-0001: NOT MET -- no time\\nrepro: node probe.mjs\\nVERDICT: FAIL\\ntokens used\\n1,234\\n');",
  ].join("\n"));
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${script.replaceAll("\\", "/")}' {brief}`, { fail: true }), "--approved-by", "Rodney Willis"]).ok, true);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  const events = readFileSync(eventsPath(root, goalId), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const startedAt = events.findLastIndex((event) => event.type === "certify.started");
  const answeredAt = events.findIndex((event) => event.type === "certification.answered");
  assert.ok(startedAt >= 0, "certify.started is in the log");
  assert.ok(startedAt < answeredAt, "it precedes the answer");
  const started = events[startedAt];
  const answered = events[answeredAt];
  assert.equal(started.payload.subject_id, goalId);
  assert.equal(started.payload.round, 1);
  assert.equal("rung_planned" in started.payload, true);
  assert.deepEqual(answered.payload.rung, { provider: "codex", model: "gpt-test", reasoning: "high" });
  assert.equal(answered.payload.tokens, 1234);

  const sheet = cost(root, goalId);
  assert.equal(sheet.reviewer_rounds.length, 1);
  const round = sheet.reviewer_rounds[0];
  assert.equal(round.subject_id, goalId);
  assert.equal(round.round, 1);
  assert.equal(round.verdict, "FAIL");
  assert.equal(round.started_at, started.timestamp);
  assert.equal(round.answered_at, answered.timestamp);
  assert.equal(round.reviewer_wait_ms, Date.parse(answered.timestamp) - Date.parse(started.timestamp));
  assert.deepEqual(round.rung, { provider: "codex", model: "gpt-test", reasoning: "high" });
  assert.equal(round.tokens, 1234);
  assert.equal(unknownNamed(sheet, "reviewer_wait").length, 0);
  assert.equal(unknownNamed(sheet, "reviewer_tokens").length, 0);
});

// verifies: B-351761cb
test("certify run records the agy transcript named by its GDD_CERTIFY_ACP_META_DIR sidecar sessionId (ignoring unrelated sessions), and falls back to sidecar tokens when transcript is absent", () => {
  const { root, goalId } = fixtureGoal();
  const aux = fixtureDir("gdd-cost-agy-");
  const sessions = join(aux, "gemini-brain");
  mkdirSync(sessions);
  const script = join(aux, "reviewer.mjs");
  writeFileSync(script, [
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "const write = (id, content) => {",
    "  const dir = join(process.env.GDD_GEMINI_SESSION_ROOT, id, '.system_generated', 'logs');",
    "  mkdirSync(dir, { recursive: true });",
    "  const rows = [",
    "    { type: 'USER_INPUT', created_at: '2026-09-29T11:00:00Z', content },",
    "    { type: 'PLANNER_RESPONSE', created_at: '2026-09-29T11:00:02Z', model: 'gemini-4-neon-high', input_tokens: 30, cache_read_tokens: 10, output_tokens: 6 },",
    "  ];",
    "  writeFileSync(join(dir, 'transcript.jsonl'), rows.map((row) => JSON.stringify(row)).join('\\n') + '\\n');",
    "};",
    "if (process.env.GDD_TEST_SKIP_TRANSCRIPT !== '1') {",
    "  write('conv-cert', 'You are an adversarial certifier');",
    "  write('conv-foreign', 'Run brief: GOAL-2026-11-someone-else');",
    "}",
    "const sidecarId = process.env.GDD_TEST_SKIP_TRANSCRIPT === '1' ? 'conv-cert-fallback' : 'conv-cert';",
    "writeFileSync(join(process.env.GDD_CERTIFY_ACP_META_DIR, '1-gemini.acp.json'), JSON.stringify({",
    "  protocol: 'acp', provider: 'gemini', sessionId: sidecarId, model: 'gemini-4-neon-high', reasoning: 'high', stopReason: 'end_turn',",
    "  usage: { inputTokens: 18, cachedReadTokens: 4, outputTokens: 5 }, startedAt: '2026-09-29T11:00:00Z', endedAt: '2026-09-29T11:00:02Z',",
    "}));",
    "process.stderr.write('certify.sh: answered by gemini gemini-4-neon-high high\\n');",
    "process.stdout.write('SC-0001: NOT MET -- no time\\nrepro: node probe.mjs\\nVERDICT: FAIL\\n');",
  ].join("\n"));
  const env = { GDD_GEMINI_SESSION_ROOT: sessions };
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${script.replaceAll("\\", "/")}' {brief}`, { fail: true }), "--approved-by", "Rodney Willis"], { env }).ok, true);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { env });
  assert.equal(run.ok, true, JSON.stringify(run));
  const records = ledgerRecords(root).filter((record) => record.provider === "gemini");
  assert.deepEqual(records.map((record) => record.worker.session_id), ["conv-cert"], "only the transcript named by the ACP sidecar sessionId is recorded");
  const [record] = records;
  assert.equal(record.role, "certifier");
  assert.deepEqual(record.subject, { kind: "goal", id: goalId });
  assert.equal(record.round, 1);
  assert.equal(record.model, "gemini-4-neon-high");
  assert.deepEqual(record.tokens, { input: 30, cache_read: 10, output: 6 });

  // When no transcript.jsonl exists under GDD_GEMINI_SESSION_ROOT, certify run falls back to sidecar token counts.
  const fbRun = gdd(root, ["certify", "run", "--goal", goalId, "--json"], { env: { ...env, GDD_TEST_SKIP_TRANSCRIPT: "1" } });
  assert.equal(fbRun.ok, true, JSON.stringify(fbRun));
  const fbRecords = ledgerRecords(root).filter((rec) => rec.worker?.session_id === "conv-cert-fallback");
  assert.equal(fbRecords.length, 1);
  assert.equal(fbRecords[0].source, "read");
  assert.deepEqual(fbRecords[0].tokens, { input: 18, cache_read: 4, output: 5 });
});

// verifies: B-26109b60
test("certify.started and certification.answered for one invocation carry the same round, before any evidence is recorded", () => {
  const { root, goalId } = fixtureGoal();
  const script = join(fixtureDir("gdd-cost-rev-"), "reviewer.mjs");
  writeFileSync(script, "process.stdout.write('SC-0001: NOT MET -- no time\\nrepro: node probe.mjs\\nVERDICT: FAIL\\n');\n");
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${script.replaceAll("\\", "/")}' {brief}`, { fail: true }), "--approved-by", "Rodney Willis"]).ok, true);
  for (let i = 0; i < 2; i += 1) {
    const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
    assert.equal(run.ok, true, JSON.stringify(run));
  }
  const events = readFileSync(eventsPath(root, goalId), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  // Each answer's own invocation is the certify.started for its subject just before it.
  const pairs = [];
  let started = null;
  for (const event of events.filter((entry) => entry.payload?.subject_id === goalId)) {
    if (event.type === "certify.started") started = event;
    if (event.type === "certification.answered") pairs.push([started?.payload.round, event.payload.round]);
  }
  assert.deepEqual(pairs.map(([, answered]) => answered), [1, 2]);
  assert.deepEqual(pairs.map(([start]) => start), [1, 2], "each invocation's certify.started names the round its certification.answered records");
  assert.deepEqual(cost(root, goalId).reviewer_rounds.map((row) => row.round), [1, 2]);
});

// verifies: B-26109b60
test("a round with no certify.started, or with no tokens or rung, prints unknown for what it lacks and the rest of the round", () => {
  const { root, goalId } = fixtureGoal();
  appendEvent(root, goalId, "certification.answered", "2026-09-29T09:00:00Z", { subject_id: goalId, round: 1, verdict: "FAIL", head_commit: null, transcript_fingerprint: "sha256:a", not_met: [] });
  appendEvent(root, goalId, "certify.started", "2026-09-29T09:10:00Z", { subject_id: goalId, round: 2, rung_planned: null });
  appendEvent(root, goalId, "certification.answered", "2026-09-29T09:14:00Z", { subject_id: goalId, round: 2, verdict: "PASS", head_commit: null, transcript_fingerprint: "sha256:b", not_met: [], rung: { provider: "claude", model: "sonnet", reasoning: "high" }, tokens: null });
  const sheet = cost(root, goalId);
  assert.deepEqual(sheet.reviewer_rounds.map((round) => [round.round, round.reviewer_wait_ms, round.tokens, round.rung?.provider ?? null]),
    [[1, null, null, null], [2, 4 * 60000, null, "claude"]]);
  assert.deepEqual(unknownNamed(sheet, "reviewer_wait").map((entry) => entry.subject), [`${goalId} round 1`]);
  assert.match(unknownNamed(sheet, "reviewer_wait")[0].reason, /certify\.started/);
  assert.deepEqual(unknownNamed(sheet, "reviewer_tokens").map((entry) => entry.subject), [`${goalId} round 1`, `${goalId} round 2`]);
  assert.deepEqual(unknownNamed(sheet, "reviewer_rung").map((entry) => entry.subject), [`${goalId} round 1`]);
});

// verifies: B-26109b60
test("a rung or tokens value outside its form is unknown, never read as a number or a rung", () => {
  const { root, goalId } = fixtureGoal();
  appendEvent(root, goalId, "certify.started", "2026-09-29T09:10:00Z", { subject_id: goalId, round: 1, rung_planned: null });
  appendEvent(root, goalId, "certification.answered", "2026-09-29T09:14:00Z", { subject_id: goalId, round: 1, verdict: "PASS", rung: "codex", tokens: "1,234" });
  const sheet = cost(root, goalId);
  assert.equal(sheet.reviewer_rounds[0].tokens, null);
  assert.equal(sheet.reviewer_rounds[0].rung, null);
  assert.equal(unknownNamed(sheet, "reviewer_tokens").length, 1);
  assert.equal(unknownNamed(sheet, "reviewer_rung").length, 1);
});

// verifies: B-26109b60
test("a local rung on a round is read as a rung, reasoning optional, and printed as its model, format and endpoint; a local rung missing its endpoint is unknown", () => {
  const { root, goalId } = fixtureGoal();
  const local = { provider: "local", format: "openai", endpoint: "http://127.0.0.1:11234", model: "qwen-test" };
  appendEvent(root, goalId, "certify.started", "2026-09-29T09:10:00Z", { subject_id: goalId, round: 1, rung_planned: local });
  appendEvent(root, goalId, "certification.answered", "2026-09-29T09:14:00Z", { subject_id: goalId, round: 1, verdict: "PASS", rung: local, tokens: 10 });
  appendEvent(root, goalId, "certify.started", "2026-09-29T09:20:00Z", { subject_id: goalId, round: 2, rung_planned: null });
  appendEvent(root, goalId, "certification.answered", "2026-09-29T09:24:00Z", { subject_id: goalId, round: 2, verdict: "PASS", rung: { provider: "local", format: "openai", model: "qwen-test" }, tokens: 10 });
  const sheet = cost(root, goalId);
  assert.deepEqual(sheet.reviewer_rounds[0].rung, local);
  assert.equal(sheet.reviewer_rounds[1].rung, null);
  assert.deepEqual(unknownNamed(sheet, "reviewer_rung").map((entry) => entry.subject), [`${goalId} round 2`]);
  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", NOW, "cost", "--goal", goalId, "--text"]), { encoding: "utf8" }).stdout;
  assert.match(text, /local qwen-test openai http:\/\/127\.0\.0\.1:11234, 10 tokens/);
});

// verifies: B-4f8fe7b3, B-a4c59b58
test("--text prints the sheet as lines, each unknown measure under its name", () => {
  const { root, goalId } = fixtureGoal();
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", NOW, "cost", "--goal", goalId, "--text"]), { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /elapsed_to_first_satisfied\s+unknown/);
  assert.match(result.stdout, /active_work\s+unknown/);
  assert.doesNotMatch(result.stdout, /^\s*\{/);
});

// verifies: B-0369d457
test("--text prints each decision's raised and answered times beside its wait, and an open one's raised time beside its age", () => {
  const { root, goalId } = fixtureGoal();
  addNode(root, goalId, { id: "DEC-0001", type: "decision", title: "q1", status: "resolved", created_at: "2026-09-29T09:00:00Z", updated_at: "2026-09-29T09:30:00Z", attributes: { question: "q1", answered_at: "2026-09-29T09:30:00Z" } });
  addNode(root, goalId, { id: "DEC-0002", type: "decision", title: "q2", status: "pending", created_at: "2026-09-29T11:00:00Z", updated_at: "2026-09-29T11:00:00Z", attributes: { question: "q2" } });
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", NOW, "cost", "--goal", goalId, "--text"]), { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /human_wait q1 \(DEC-0001\) in Probe run \(GOAL-2026-09-probe\)\s+2026-09-29T09:00:00Z -> 2026-09-29T09:30:00Z = 0h30m00s/);
  assert.match(result.stdout, /human_wait q2 \(DEC-0002\) in Probe run \(GOAL-2026-09-probe\)\s+2026-09-29T11:00:00Z -> open, age 1h00m00s/);
});

// verifies: B-855bc18c
test("--text renders a negative wait with one leading minus and non-negative h/m/s groups", () => {
  const { root, goalId } = fixtureGoal();
  addNode(root, goalId, { id: "DEC-0001", type: "decision", title: "q1", status: "resolved", created_at: "2026-09-29T11:00:00Z", updated_at: "2026-09-29T11:00:00Z", attributes: { question: "q1", answered_at: "2026-09-29T10:58:30Z" } });
  addNode(root, goalId, { id: "DEC-0002", type: "decision", title: "q2", status: "resolved", created_at: "2026-09-29T11:00:00Z", updated_at: "2026-09-29T11:00:00Z", attributes: { question: "q2", answered_at: "2026-09-29T10:00:00Z" } });
  const result = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", NOW, "cost", "--goal", goalId, "--text"]), { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /human_wait q1 \(DEC-0001\) in Probe run \(GOAL-2026-09-probe\)\s+2026-09-29T11:00:00Z -> 2026-09-29T10:58:30Z = -0h01m30s\n/);
  assert.match(result.stdout, /human_wait q2 \(DEC-0002\) in Probe run \(GOAL-2026-09-probe\)\s+2026-09-29T11:00:00Z -> 2026-09-29T10:00:00Z = -1h00m00s\n/);
  assert.match(result.stdout, /human_wait total\s+-1h01m30s over 2 answered/);
  assert.doesNotMatch(result.stdout, /\dh-|\dm-/);
  assert.deepEqual(cost(root, goalId).human_wait.decisions.map((item) => item.ms), [-90000, -3600000]);
});

// verifies: B-0369d457
test("an unanswered decision with no readable created_at stays open with an unknown age, and counts as open, not answered", () => {
  const { root, goalId } = fixtureGoal();
  addNode(root, goalId, { id: "DEC-0001", type: "decision", title: "q1", status: "pending", attributes: { question: "q1" } });
  addNode(root, goalId, { id: "DEC-0002", type: "decision", title: "q2", status: "pending", attributes: { question: "q2", answered_at: null } });
  const sheet = cost(root, goalId);
  assert.deepEqual(sheet.human_wait.decisions, [
    { decision_id: "DEC-0001", raised_at: null, open: true, age_ms: null },
    { decision_id: "DEC-0002", raised_at: null, open: true, age_ms: null },
  ]);
  assert.equal(sheet.human_wait.answered, 0);
  assert.equal(sheet.human_wait.open, 2);
  assert.equal(sheet.human_wait.total_ms, 0);
  assert.deepEqual(unknownNamed(sheet, "human_wait_age").map((entry) => entry.subject), ["DEC-0001", "DEC-0002"]);
  const text = spawnSync(process.execPath, fixtureControllerArgs([controller, "--workspace", root, "--now", NOW, "cost", "--goal", goalId, "--text"]), { encoding: "utf8" }).stdout;
  assert.match(text, /human_wait q1 \(DEC-0001\) in Probe run \(GOAL-2026-09-probe\)\s+unknown -> open, age unknown/);
});

// verifies: B-6b8902cc
test("a tokens used trailer whose count is not digits in thousands groups is not a count: stdout's malformed one is passed over for stderr's", () => {
  const { root, goalId } = fixtureGoal();
  const script = join(fixtureDir("gdd-cost-rev-"), "reviewer.mjs");
  writeFileSync(script, "process.stdout.write('VERDICT: PASS\\ntokens used\\n1,5\\n');process.stderr.write('tokens used\\n99\\n');");
  assert.equal(gdd(root, ["certify", "configure", "--reviewer", "fixture", "--invoke", reportInvocation(`node '${script.replaceAll("\\", "/")}' {brief}`), "--approved-by", "Rodney Willis"]).ok, true);
  const run = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.tokens, 99);
  assert.equal(cost(root, goalId).reviewer_rounds[0].tokens, 99);
  writeFileSync(script, "process.stdout.write('VERDICT: PASS\\ntokens used\\n12,34\\n');");
  const second = gdd(root, ["certify", "run", "--goal", goalId, "--json"]);
  assert.equal(second.tokens, null);
});

// verifies: B-5bd1287f
test("an event or decision time the calendar does not have is unreadable, never rolled over into the next month", () => {
  const { root, goalId } = fixtureGoal();
  appendEvent(root, goalId, "goal.satisfied", "2026-09-31T10:00:00Z");
  addNode(root, goalId, { id: "DEC-0009", type: "decision", status: "answered", title: "d", created_at: "2026-02-30T08:00:00Z", attributes: { answered_at: "2026-09-29T09:00:00Z" } });
  const sheet = cost(root, goalId);
  assert.equal(sheet.elapsed_to_first_satisfied, null);
  assert.ok(sheet.unreadable.some((entry) => /2026-09-31T10:00:00Z/.test(entry.reason)));
  assert.ok(sheet.unreadable.some((entry) => entry.source === "DEC-0009"));
  assert.equal(sheet.human_wait.decisions.find((row) => row.decision_id === "DEC-0009").ms, null);
});

// verifies: B-5bd1287f
test("a timestamp in the RFC 3339 shape whose calendar or clock fields are out of range is unreadable, never rolled over", async () => {
  const { readTimestamp, costSheet } = await import(new URL("../lib/cost.mjs", import.meta.url).href);
  for (const value of ["2026-02-30T00:00:00Z", "2025-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-00-10T00:00:00Z", "2026-04-31T00:00:00Z",
    "2026-01-00T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:60Z", "2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00+05:60"]) {
    assert.equal(readTimestamp(value), null, value);
  }
  assert.equal(readTimestamp("2024-02-29T23:59:59.5+05:30"), Date.parse("2024-02-29T23:59:59.5+05:30"));
  assert.equal(readTimestamp("2000-02-29T00:00:00Z"), Date.parse("2000-02-29T00:00:00Z"));
  assert.equal(readTimestamp("1900-02-29T00:00:00Z"), null);
  assert.equal(readTimestamp("2026-12-31T00:00:00-23:59"), Date.parse("2026-12-31T00:00:00-23:59"));
  const bad = "2026-02-30T00:00:00Z", good = "2026-03-02T00:00:00Z";
  for (const [created_at, answered_at, now] of [[bad, good, good], [good, bad, good], [bad, undefined, good], [good, undefined, bad]]) {
    const sheet = costSheet({ events: [], nodes: [{ id: "DEC-0001", type: "decision", created_at, attributes: { answered_at } }], now });
    const row = sheet.human_wait.decisions[0];
    assert.equal(row.open ? row.age_ms : row.ms, null, JSON.stringify(row));
  }
  const events = [["goal.created", bad], ["goal.satisfied", good], ["work.started", bad], ["work.completed", good], ["certify.started", bad], ["certification.answered", good]]
    .map(([type, timestamp], i) => ({ id: `E${i}`, type, timestamp, payload: { node_id: "WORK-0001", subject_id: "G", round: 1 } }));
  const sheet = costSheet({ events, nodes: [{ id: "WORK-0001", type: "work_item" }], now: good });
  assert.equal(sheet.elapsed_to_first_satisfied, null);
  assert.equal(sheet.work_item_span[0].ms, null);
  assert.equal(sheet.reviewer_rounds[0].reviewer_wait_ms, null);
  assert.ok(sheet.unreadable.length >= 3, JSON.stringify(sheet.unreadable));
});

const priced = (type) => ({ provider: "claude", model: "probe-model", type, per_million: 1000000, currency: "USD", effective_from: "2026-01-01" });

/** One read record with two turns. `per_million: 1000000` prices each token at one dollar. */
function grainRecord(overrides = {}) {
  return {
    source: "read", provider: "claude", model: "probe-model", reasoning: "high",
    role: "coder", node_id: null, round: null,
    started_at: "2026-09-29T10:00:00.000Z", ended_at: "2026-09-29T10:00:03.000Z",
    tokens: { input: 10, output: 4 }, time_ms: { model: 3000 }, worker: { session_id: "sess-1" },
    turn_lines: [
      { n: 1, tokens: { input: 6, output: 1 }, started_at: "2026-09-29T10:00:00.000Z", ended_at: "2026-09-29T10:00:01.000Z", duration_ms: 1000 },
      { n: 2, tokens: { input: 4, output: 3 }, started_at: "2026-09-29T10:00:01.000Z", ended_at: "2026-09-29T10:00:03.000Z", duration_ms: 2000 },
    ],
    ...overrides,
  };
}

// verifies: B-351761cb
test("a cost sheet prices tokens at the goal, the role, the rung and each turn, and keeps the undivided run total", () => {
  const prices = [priced("input"), priced("output")];
  const record = grainRecord();
  const finished = { type: "run.finished", timestamp: "2026-09-29T10:00:30Z", payload: {
    role: "coder", node: "WORK-0001", rung: { provider: "claude", model: "probe-model", reasoning: "high" },
    status: "succeeded", duration_ms: 60000, tokens: 11,
  } };
  const sheet = costSheet({ events: [finished], nodes: [], now: NOW, usage: { ledger: true, records: [record] }, prices: { entries: prices } });
  assert.equal(sheet.runs.by_rung[0].tokens, 11);
  assert.equal("dollars" in sheet.runs.items[0], false);
  assert.equal(sheet.worker_tokens.dollars.amounts.USD, 14);
  assert.equal(sheet.worker_tokens.roles[0].role, "coder");
  assert.equal(sheet.worker_tokens.roles[0].time_ms, 3000);
  assert.equal(sheet.worker_tokens.roles[0].time_unknown, false);
  assert.equal(sheet.worker_tokens.roles[0].dollars.amounts.USD, 14);
  assert.equal(sheet.worker_tokens.roles[0].turns, 2);
  assert.deepEqual(sheet.worker_tokens.rungs[0], {
    ...sheet.worker_tokens.rungs[0],
    provider: "claude", model: "probe-model", reasoning: "high",
  });
  assert.equal(sheet.worker_tokens.rungs[0].dollars.amounts.USD, 14);
  assert.equal(sheet.worker_tokens.turns.lines.length, 2);
  assert.equal(sheet.worker_tokens.turns.unknown_records, 0);
  assert.equal(sheet.worker_tokens.turns.lines[0].dollars.amounts.USD, 7);
  assert.equal(sheet.worker_tokens.turns.lines[0].duration_ms, 1000);
  assert.equal(sheet.worker_tokens.turns.lines[1].dollars.amounts.USD, 7);
  const text = renderCostSheet({ ...sheet, goal_id: "GOAL-test", status: "active" });
  assert.match(text, /goal\s+time unknown, input=10, output=4, 14 USD/);
  assert.match(text, /role coder\s+0h00m03s, input=10, output=4, 14 USD/);
  assert.match(text, /rung claude probe-model high\s+0h00m03s, input=10, output=4, 14 USD/);
  assert.match(text, /turn 1 coder claude probe-model\s+0h00m01s, input=6, output=1, 7 USD/);
  assert.match(text, /turn 2 coder claude probe-model\s+0h00m02s, input=4, output=3, 7 USD/);
  assert.match(text, /runs on claude probe-model high\s+1 run\(s\), 0h01m00s, 11 tokens/);
});

// verifies: B-351761cb
test("a record with no per-turn lines is unknown at that grain and is not split into equal turns", () => {
  const prices = [priced("input")];
  const hidden = grainRecord({ turn_lines: undefined, turns: 3, tokens: { input: 9 }, time_ms: {}, role: "coder" });
  const sheet = tokenSheet([hidden], prices);
  assert.equal(sheet.turns.lines.length, 0);
  assert.equal(sheet.turns.unknown_records, 1);
  assert.equal(sheet.grain_unknown.find((entry) => entry.measure === "turn_tokens").reason, "1 usage record(s) have no per-turn lines; re-read the session");
  assert.equal(sheet.roles[0].tokens.input, 9);
  assert.equal(sheet.roles[0].dollars.amounts.USD, 9);
  assert.equal(sheet.roles[0].time_ms, null);
  assert.equal(sheet.roles[0].time_unknown, true);
  assert.equal(sheet.rungs[0].tokens.input, 9);
  const one = grainRecord({ turn_lines: undefined, turns: 1, tokens: { input: 4 }, time_ms: { model: 1500 } });
  const shown = tokenSheet([one], prices);
  assert.equal(shown.turns.lines.length, 1);
  assert.equal(shown.turns.lines[0].n, 1);
  assert.equal(shown.turns.lines[0].tokens.input, 4);
  assert.equal(shown.turns.lines[0].duration_ms, 1500);
  assert.equal(shown.turns.unknown_records, 0);
  const unpriced = tokenSheet([grainRecord()], []);
  assert.deepEqual(unpriced.roles[0].dollars.amounts, {});
  assert.equal(unpriced.roles[0].dollars.priced_lines, 0);
  assert.equal(unpriced.turns.lines[0].dollars.priced_lines, 0);
  assert.match(renderCostSheet({ ...costSheet({ events: [], nodes: [], now: NOW, usage: { ledger: true, records: [hidden] }, prices: { entries: [] } }), goal_id: "GOAL-test", status: "active" }), /no price/);
});

// verifies: B-351761cb
test("a usage record with no role takes the one run whose window holds it, and two roles leave it unknown", () => {
  const record = grainRecord({ role: null, reasoning: null });
  const run = (role, extra = {}) => ({ role, node_id: "WORK-0001", finished_at: "2026-09-29T10:00:30Z", duration_ms: 60000,
    rung: { provider: "claude", model: "probe-model", reasoning: "high" }, ...extra });
  const joined = tokenSheet([record], [priced("input"), priced("output")], { runs: { items: [run("coder")] } });
  assert.equal(joined.by_role[0].role, null, "by_role keeps the role stored on the record");
  assert.equal(joined.roles[0].role, "coder");
  assert.equal(joined.turns.lines[0].role, "coder");
  assert.equal(joined.grain_unknown.some((entry) => entry.measure === "role_tokens"), false);
  const split = tokenSheet([record], [], { runs: { items: [run("coder"), run("advisor")] } });
  assert.equal(split.roles[0].role, null);
  assert.equal(split.grain_unknown.find((entry) => entry.measure === "role_tokens").reason,
    "a usage record names no role and does not fall inside exactly one run of one role");
  const local = tokenSheet([record], [], { runs: { items: [run("planner", { rung: { provider: "local", model: "other", reasoning: "low" } })] } });
  assert.equal(local.roles[0].role, "planner");
});

// verifies: B-4a1e4758
test("each role carries its own priced lines, folding to its dollars, beside unchanged top-level lines", () => {
  // probe-model is priced, a second entry taking over input from 2026-09-30;
  // other-model has no price, so the planner role's lines are all unpriced.
  const prices = [priced("input"), priced("output"), { ...priced("input"), per_million: 2000000, effective_from: "2026-09-30" }];
  const coderEarly = grainRecord({ turn_lines: undefined, turns: 1, tokens: { input: 3, output: 1 } });
  const coderLate = grainRecord({ turn_lines: undefined, turns: 1, tokens: { input: 2 }, started_at: "2026-09-30T13:00:00.000Z", ended_at: "2026-09-30T13:00:01.000Z" });
  const advisor = grainRecord({ role: "advisor", turn_lines: undefined, turns: 1, tokens: { input: 5 } });
  const planner = grainRecord({ role: "planner", model: "other-model", turn_lines: undefined, turns: 1, tokens: { input: 7, output: 2 } });
  const records = [coderEarly, coderLate, advisor, planner];
  const sheet = tokenSheet(records, prices);
  const role = (name) => sheet.roles.find((row) => row.role === name);
  const keys = ["provider", "model", "reasoning", "type", "source", "count", "price", "amount"];
  for (const row of sheet.roles) {
    assert.ok(Array.isArray(row.lines), `${row.role} has lines`);
    for (const line of row.lines) assert.deepEqual(Object.keys(line).sort(), [...keys].sort());
    const folded = {};
    for (const line of row.lines) if (line.price) folded[line.price.currency] = (folded[line.price.currency] || 0) + line.amount;
    assert.deepEqual(row.dollars.amounts, folded, `${row.role} lines fold to its dollars`);
    assert.equal(row.dollars.priced_lines, row.lines.filter((line) => line.price).length);
    assert.equal(row.dollars.unpriced_lines, row.lines.filter((line) => !line.price).length);
  }
  const coder = role("coder");
  assert.deepEqual(coder.lines.map((line) => [line.type, line.count, line.price.per_million, line.amount]),
    [["input", 3, 1000000, 3], ["output", 1, 1000000, 1], ["input", 2, 2000000, 4]]);
  assert.deepEqual(coder.dollars.amounts, { USD: 8 });
  assert.deepEqual(role("advisor").lines.map((line) => [line.type, line.count, line.amount]), [["input", 5, 5]]);
  const plannerRow = role("planner");
  assert.deepEqual(plannerRow.lines.map((line) => [line.model, line.type, line.count, line.price, line.amount]),
    [["other-model", "input", 7, null, null], ["other-model", "output", 2, null, null]]);
  assert.deepEqual(plannerRow.dollars.amounts, {});
  assert.equal(plannerRow.dollars.priced_lines, 0);
  assert.equal(plannerRow.dollars.unpriced_lines, 2);
  // Top-level lines keep their grain: no role key, and coder and advisor share the probe-model lines.
  assert.deepEqual(sheet.lines.map((line) => [line.model, line.type, line.count, line.amount]),
    [["probe-model", "input", 8, 8], ["probe-model", "output", 1, 1], ["probe-model", "input", 2, 4], ["other-model", "input", 7, null], ["other-model", "output", 2, null]]);
  for (const line of sheet.lines) assert.deepEqual(Object.keys(line).sort(), [...keys].sort());
  assert.deepEqual(sheet.dollars, { amounts: { USD: 13 }, priced_lines: 3, unpriced_lines: 2 });
});

/** Claude session lines whose tool-call window holds the fixture goal's created event. */
function claudeSession(cwd) {
  const assistant = (timestamp, id, input, output, tool) => JSON.stringify({
    type: "assistant", timestamp, cwd, sessionId: "sess-1",
    message: { id, model: "probe-model", usage: { input_tokens: input, output_tokens: output },
      content: tool ? [{ type: "tool_use", id: tool, name: "Bash", input: { command: "echo" } }] : [{ type: "text", text: "x" }] },
  });
  const result = JSON.stringify({ type: "user", timestamp: "2026-09-29T08:00:00.900Z", cwd, sessionId: "sess-1",
    message: { content: [{ type: "tool_result", tool_use_id: "tool-1" }] } });
  return [
    assistant("2026-09-29T08:00:00.100Z", "m1", 10, 4, "tool-1"),
    result,
    assistant("2026-09-29T08:00:02.000Z", "m2", 7, 3),
  ].join("\n") + "\n";
}

function ledgerRecords(root) {
  const dir = join(root, ".gdd/usage");
  const found = [];
  const walk = (current) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".json")) found.push(JSON.parse(readFileSync(path, "utf8")));
    }
  };
  if (statSync(dir, { throwIfNoEntry: false })) walk(dir);
  return found;
}

// verifies: B-351761cb
test("gdd cost records a newer Claude session for this repository and prices every grain, then leaves the file alone", () => {
  const { root, goalId } = fixtureGoal("2026-09-29T08:00:00Z");
  appendEvent(root, goalId, "run.finished", "2026-09-29T08:00:30Z", {
    role: "coder", node: "goal", rung: { provider: "claude", model: "probe-model", reasoning: "high" },
    status: "succeeded", duration_ms: 60000, tokens: 11,
  });
  const sessions = join(root, "claude-sessions");
  const project = join(sessions, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "session.jsonl"), claudeSession(root));
  writeFileSync(join(project, "garbage.jsonl"), "{\"type\":\"not-a-session\"}\n");
  const env = { GDD_CLAUDE_SESSION_ROOT: sessions };
  const later = "2099-01-01T00:00:00Z";
  for (const type of ["input", "output"]) {
    const set = gdd(root, ["prices", "set", "--provider", "claude", "--model", "probe-model", "--type", type,
      "--per-million", "1000000", "--currency", "USD", "--effective", "2026-01-01", "--approved-by", "tester"], { now: later, env });
    assert.equal(set.ok, true, JSON.stringify(set));
  }
  const sheet = gdd(root, ["cost", "--goal", goalId, "--text", "--json"], { now: later, env });
  assert.equal(sheet.ok, true, JSON.stringify(sheet));
  assert.equal(sheet.usage_recorded, 1, JSON.stringify(sheet));
  assert.equal(sheet.usage_unreadable, undefined);
  assert.equal(sheet.runs.by_rung[0].tokens, 11);
  assert.equal(sheet.worker_tokens.dollars.amounts.USD, 24);
  assert.equal(sheet.worker_tokens.roles[0].role, "coder");
  assert.equal(sheet.worker_tokens.roles[0].dollars.amounts.USD, 24);
  assert.deepEqual(sheet.worker_tokens.roles[0].lines.map((line) => [line.provider, line.model, line.type, line.source, line.count, line.price.per_million, line.amount]),
    [["claude", "probe-model", "input", "read", 17, 1000000, 17], ["claude", "probe-model", "output", "read", 7, 1000000, 7]]);
  assert.equal(sheet.worker_tokens.rungs[0].model, "probe-model");
  assert.equal(sheet.worker_tokens.rungs[0].dollars.amounts.USD, 24);
  assert.equal(sheet.worker_tokens.turns.lines.length, 2);
  assert.equal(sheet.worker_tokens.turns.unknown_records, 0);
  const text = gdd(root, ["cost", "--goal", goalId, "--text"], { now: later, env });
  assert.match(text.raw, /goal\s+time unknown, input=17, output=7, 24 USD/);
  assert.match(text.raw, /role coder/);
  assert.match(text.raw, /rung claude probe-model/);
  assert.match(text.raw, /turn 1 coder claude probe-model/);
  assert.match(text.raw, /turn 2 coder claude probe-model/);
  const records = ledgerRecords(root);
  assert.equal(records.length, 1);
  assert.equal(records[0].tokens.input, 17);
  assert.equal(records[0].turn_lines.length, 2);
  assert.equal(records[0].subject.id, goalId);
  const again = gdd(root, ["cost", "--goal", goalId, "--json"], { now: later, env });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.usage_recorded, undefined);
  assert.equal(ledgerRecords(root).length, 1);
});

const opus = { provider: "claude", model: "claude-opus-5-5", reasoning: "medium" };
const opusHigh = { provider: "claude", model: "claude-opus-5-5", reasoning: "high" };
const sonnet = { provider: "claude", model: "claude-sonnet-5-5", reasoning: "medium" };

/** A work item whose criterion_claim is `claim`, as work done binds it. */
const claimedWork = (id, claim) => ({ id, type: "work_item", status: "verified", attributes: { criterion_claim: claim } });
const bound = (criterion) => ({ criterion, claim: "the change is what the criterion asks for", scope: "in", at: NOW, by: "agent" });
const coderFinished = (node, rung) => ({ type: "run.finished", timestamp: NOW, payload: { role: "coder", node, rung, status: "succeeded", duration_ms: 1, tokens: 1 } });
const answered = (round, notMet) => ({ type: "certification.answered", timestamp: NOW, payload: { subject_id: "GOAL-x", round, verdict: notMet.length ? "FAIL" : "PASS", not_met: notMet } });

// verifies: B-f1785842
test("claims.rejected counts one entry per claiming work item a NOT MET round names, under that item's latest coder rung before the round, grouped as runs.by_rung groups", () => {
  const nodes = [
    claimedWork("WORK-0001", bound("SC-0001")),
    claimedWork("WORK-0002", bound("SC-0001")),
    claimedWork("WORK-0003", bound("SC-0002")),
    claimedWork("WORK-0004", { ...bound("SC-0001"), provisional: "true" }),
    claimedWork("WORK-0005", { scope: "out", reason: "housekeeping that serves no criterion at all" }),
    { id: "WORK-0006", type: "work_item", status: "verified", attributes: {} },
  ];
  const events = [
    coderFinished("WORK-0001", sonnet),
    coderFinished("WORK-0001", opus),
    coderFinished("WORK-0002", opusHigh),
    answered(1, ["SC-0001", "SC-0002", "CON-0001"]),
    // After the round: never the rung of a rejection already made.
    coderFinished("WORK-0003", sonnet),
    answered(2, []),
  ];
  const sheet = costSheet({ events, nodes, now: NOW });
  const rejected = sheet.claims.rejected;
  assert.equal(rejected.total, 3);
  assert.deepEqual(rejected.entries.map((entry) => [entry.work_item, entry.criterion, entry.round, entry.rung === "unknown" ? "unknown" : entry.rung.reasoning, entry.kind]), [
    ["WORK-0001", "SC-0001", 1, "medium", "claim_not_met"],
    ["WORK-0002", "SC-0001", 1, "high", "claim_not_met"],
    ["WORK-0003", "SC-0002", 1, "unknown", "claim_not_met"],
  ]);
  // Two rungs that differ only in reasoning stay apart, as in runs.by_rung.
  assert.deepEqual(rejected.by_rung.map((row) => [row.rung, row.count]), [[opus, 1], [opusHigh, 1], ["unknown", 1]]);
  assert.deepEqual(unknownNamed(sheet, "rejected_claim_rung").map((entry) => entry.subject), ["WORK-0003 round 1"]);
});

// verifies: B-f1785842
test("a claim naming a criterion whose scope is anything but in is never counted rejected, whatever the round names", () => {
  const { scope: _scope, ...unscoped } = bound("SC-0001");
  const nodes = [
    claimedWork("WORK-0001", { ...bound("SC-0001"), scope: "sideways" }),
    claimedWork("WORK-0002", { ...bound("SC-0001"), scope: "out" }),
    claimedWork("WORK-0003", { ...bound("SC-0001"), scope: "In" }),
    claimedWork("WORK-0004", { ...bound("SC-0001"), scope: ["in"] }),
    claimedWork("WORK-0005", unscoped),
  ];
  const events = nodes.map((node) => coderFinished(node.id, opus)).concat(answered(1, ["SC-0001"]));
  const sheet = costSheet({ events, nodes, now: NOW });
  assert.deepEqual(sheet.claims.rejected, { total: 0, by_rung: [], entries: [] });
  assert.deepEqual(unknownNamed(sheet, "rejected_claim_rung"), []);
});

// verifies: B-f1785842
test("a NOT MET round whose not_met is not a list, or whose coder run's rung does not read, is named unknown and never dropped", () => {
  const nodes = [claimedWork("WORK-0001", bound("SC-0001"))];
  const events = [
    coderFinished("WORK-0001", "claude"),
    answered(1, ["SC-0001"]),
    { type: "certification.answered", timestamp: NOW, payload: { subject_id: "GOAL-x", round: 2, verdict: "FAIL", not_met: "SC-0001" } },
  ];
  const sheet = costSheet({ events, nodes, now: NOW });
  assert.deepEqual(sheet.claims.rejected.by_rung, [{ rung: "unknown", kind: "claim_not_met", count: 1 }]);
  assert.match(unknownNamed(sheet, "rejected_claim_rung")[0].reason, /does not read/);
  assert.deepEqual(unknownNamed(sheet, "rejected_claims").map((entry) => entry.subject), ["GOAL-x round 2"]);
});

/** A finding carrying a blocking_claim with `agreement` and `producer`. */
const stanced = (id, agreement, producer) => ({ id, type: "finding", status: "pending", attributes: { blocking_claim: {
  reason: "the recorder's sentence about why it blocks", stance: agreement === "escalated" ? "blocking" : "non_blocking",
  computed: agreement === "overridden" ? "blocking" : "non_blocking", agreement, producer, at: NOW, by: "agent" } } });

// verifies: B-f1785842
test("findings.overridden and findings.escalated count by the stamped producer's model, a null producer under coordinator, and leave agreed and unclaimed findings out", () => {
  const nodes = [
    stanced("FIND-0001", "overridden", { run_id: "EVT-000010", role: "coder", rung: opus }),
    stanced("FIND-0002", "overridden", { run_id: "EVT-000011", role: "advisor", rung: opusHigh }),
    stanced("FIND-0003", "overridden", null),
    stanced("FIND-0004", "escalated", { run_id: "EVT-000012", role: "certifier", rung: sonnet }),
    stanced("FIND-0005", "agreed", { run_id: "EVT-000013", role: "coder", rung: opus }),
    stanced("FIND-0006", "overridden", { run_id: "EVT-000014", role: "coder", rung: "claude" }),
    { id: "FIND-0007", type: "finding", status: "pending", attributes: {} },
  ];
  const sheet = costSheet({ events: [], nodes, now: NOW });
  assert.deepEqual(sheet.findings.overridden, { total: 4, by_model: [
    { model: "claude-opus-5-5", count: 2 }, { model: "coordinator", count: 1 }, { model: "unknown", count: 1 },
  ] });
  assert.deepEqual(sheet.findings.escalated, { total: 1, by_model: [{ model: "claude-sonnet-5-5", count: 1 }] });
  assert.deepEqual(unknownNamed(sheet, "overridden_model").map((entry) => entry.subject), ["FIND-0006"]);
});

// verifies: B-f1785842
test("an agreement outside overridden, escalated and agreed, or one naming an inherited key, counts in neither and touches no prototype; a model named __proto__ still counts", () => {
  const nodes = ["__proto__", "constructor", "toString", "hasOwnProperty", "Overridden", ""].map((agreement, index) =>
    stanced(`FIND-001${index}`, agreement, { run_id: "EVT-000020", role: "coder", rung: opus }));
  nodes.push(stanced("FIND-0020", "overridden", { run_id: "EVT-000021", role: "coder", rung: { provider: "claude", model: "__proto__", reasoning: "high" } }));
  const sheet = costSheet({ events: [], nodes, now: NOW });
  assert.deepEqual(sheet.findings.overridden, { total: 1, by_model: [{ model: "__proto__", count: 1 }] });
  assert.deepEqual(sheet.findings.escalated, { total: 0, by_model: [] });
  assert.equal(Object.prototype["claude-opus-5-5"], undefined);
  assert.equal(typeof Object.prototype.toString, "function");
});

// verifies: B-f1785842
test("a goal holding only findings and work from before claims reports zero rejected, overridden and escalated, and --text says so", () => {
  const nodes = [{ id: "FIND-0001", type: "finding", status: "pending", attributes: {} }, { id: "WORK-0001", type: "work_item", status: "verified", attributes: {} }];
  const sheet = costSheet({ events: [answered(1, ["SC-0001"])], nodes, now: NOW });
  assert.deepEqual(sheet.claims, { rejected: { total: 0, by_rung: [], entries: [] } });
  assert.deepEqual(sheet.findings, { overridden: { total: 0, by_model: [] }, escalated: { total: 0, by_model: [] } });
  const text = renderCostSheet({ goal_id: "GOAL-x", status: "active", ...sheet });
  assert.match(text, /claims rejected\s+0/);
  assert.match(text, /findings overridden\s+0/);
  assert.match(text, /findings escalated\s+0/);
});

// verifies: B-f1785842
test("gdd cost --goal returns claims.rejected and the two finding counts beside runs", () => {
  const { root, goalId } = fixtureGoal();
  const graph = JSON.parse(readFileSync(graphPath(root, goalId), "utf8"));
  const criterion = graph.nodes.find((node) => node.type === "success_criterion").id;
  addNode(root, goalId, claimedWork("WORK-0099", bound(criterion)));
  addNode(root, goalId, stanced("FIND-0099", "overridden", { run_id: "EVT-000001", role: "coder", rung: opus }));
  appendEvent(root, goalId, "run.finished", "2026-09-29T09:00:00Z", { role: "coder", node: "WORK-0099", rung: opus, status: "succeeded", duration_ms: 5, tokens: 5 });
  appendEvent(root, goalId, "certification.answered", "2026-09-29T09:10:00Z", { subject_id: goalId, round: 1, verdict: "FAIL", not_met: [criterion] });
  const sheet = cost(root, goalId);
  assert.deepEqual(sheet.claims.rejected.by_rung, [{ rung: opus, kind: "claim_not_met", count: 1 }]);
  assert.deepEqual(sheet.findings.overridden.by_model, [{ model: "claude-opus-5-5", count: 1 }]);
  assert.equal(sheet.findings.escalated.total, 0);
  const text = gdd(root, ["cost", "--goal", goalId, "--text"]);
  assert.match(text.raw, /claims rejected on claude claude-opus-5-5 medium\s+1 claim_not_met/);
  assert.match(text.raw, /findings overridden by claude-opus-5-5\s+1/);
});

// verifies: B-c6d58b95, B-351761cb, B-7351557c, B-42d061a7, B-dbffe079
test("cost covers described protocol:acp usage:acp runs without unknown:run_usage while usage:none still flags unknown", () => {
  const { root, goalId } = fixtureGoal();
  const modelsPath = join(root, ".gdd/models.json");
  const models = JSON.parse(readFileSync(modelsPath, "utf8"));
  models.providers = {
    "my-acp": {
      protocol: "acp",
      command: "my-acp",
      permissions: { read_only: "plan", workspace_write: "accept-edits" },
      usage: "acp",
    },
    "quiet-acp": {
      protocol: "acp",
      command: "quiet-acp",
      permissions: { read_only: "deny-all", workspace_write: "allow-all" },
      usage: "none",
    },
  };
  writeFileSync(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
  appendEvent(root, goalId, "run.finished", "2026-09-29T09:00:00Z", {
    role: "coder",
    node: "WORK-0001",
    rung: { provider: "my-acp", model: "acp-1", reasoning: "high" },
    status: "succeeded",
    duration_ms: 10,
    tokens: null,
  });
  assert.equal(gdd(root, [
    "prices", "set", "--provider", "my-acp", "--model", "acp-1", "--type", "input",
    "--per-million", "10", "--currency", "USD", "--effective", "2026-09-01", "--approved-by", "Tester",
  ]).ok, true);
  assert.equal(cost(root, goalId).unknown.some((entry) => entry.measure === "run_usage"), false);
  appendEvent(root, goalId, "run.finished", "2026-09-29T09:05:00Z", {
    role: "coder",
    node: "WORK-0002",
    rung: { provider: "quiet-acp", model: "acp-2", reasoning: "low" },
    status: "succeeded",
    duration_ms: 10,
    tokens: null,
  });
  const sheetAfterQuiet = cost(root, goalId);
  assert.ok(sheetAfterQuiet.unknown.some((entry) => entry.measure === "run_usage"), JSON.stringify(sheetAfterQuiet.unknown));
});
