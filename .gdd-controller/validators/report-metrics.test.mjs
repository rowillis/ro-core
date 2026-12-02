// Process designer: Rodney Willis
//
// Coverage for the Metrics section and metrics.csv of `gdd report`: per month
// or release, how often goals close on the first try, how often
// certification fails, and how many decisions reached a person.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const NOW = "2027-01-15T00:00:00Z";
const A = "GOAL-2026-11-metrics-fixture-a";
const B = "GOAL-2026-11-metrics-fixture-b";
const C = "GOAL-2026-11-metrics-fixture-c";
const COMMON = ["goal_id", "goal_title", "id", "text", "at", "actor", "recorded_in", "head_commit"];

function gdd(workspace, args, { cwd = workspace } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", workspace, "--actor", "tester", "--now", NOW, ...args], { encoding: "utf8", cwd });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status, json: (() => { try { return JSON.parse(result.stdout); } catch { return null; } })() };
}

const git = (root, ...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" }).stdout;

const event = (goalId, n, type, timestamp, payload) =>
  JSON.stringify({ schema_version: "1.0", id: `EVT-${String(n).padStart(6, "0")}`, goal_id: goalId, type, timestamp, actor: "controller", operation_id: `op-${goalId}-${n}`, payload });

function writeJson(path, value) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function goal(root, id, status, nodes, events) {
  const dir = join(root, ".gdd/goals", id);
  writeJson(join(dir, "goal.json"), { schema_version: "1.0", id, title: `Metrics fixture ${id.at(-1)}`, outcome: "A fixture goal.", status, branch: `goal/${id.toLowerCase()}`,
    created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", technical: { reason: "fixture goal with no user-facing outcome" }, constraints: [] });
  writeJson(join(dir, "graph.json"), { schema_version: "1.0", goal_id: id, next_sequences: {}, edges: [], nodes: [{ id, type: "goal", title: id, status, attributes: {} }, ...nodes] });
  writeFileSync(join(dir, "events.jsonl"), `${events.map((args, index) => event(id, index + 1, ...args)).join("\n")}\n`);
}

function attempt(root, goalId, at, outcome, code, dryRun = false) {
  const id = `${at.replace(/[-:]/g, "").replace("Z", "000Z")}-0000000${goalId.at(-1)}`;
  writeJson(join(root, ".gdd/close-attempts", `${id}.json`), {
    schema_version: "1.0", attempt_id: id, operation_id: `op-${id}`, goal_id: goalId, at, source: "cli", dry_run: dryRun,
    head_commit: "abc123", dirty: false, active_behaviors: 0, overlap_size: 0, overlap_ids: [], outcome, code, undisposed: {},
    test_run_id: null, selected_tests: null, total_tests: null, total_from_run: null,
  });
}

/**
 * Goal A satisfied 2026-11-03 after a dry-run permit, a refused and then a
 * permitted close attempt, one FAIL round with reasons and one person
 * decision answered four hours after it was created. Goal B satisfied
 * 2026-12-01 with one permitted attempt and a decision whose route is in no
 * recognised form. Goal C unsatisfied with November events.
 */
function workspace() {
  const root = fixtureDir("gdd-report-metrics-");
  git(root, "init", "--quiet");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "tester");
  assert.equal(gdd(root, ["init"]).status, 0);
  goal(root, A, "satisfied", [
    { id: "DEC-0001", type: "decision", title: "Which way?", status: "resolved", created_at: "2026-11-01T10:00:00Z",
      attributes: { question: "Which way?", choice: "left", answered_by: "Rodney Willis", answered_at: "2026-11-01T14:00:00Z", route: "person", outcome_touched: "false" } },
  ], [
    ["goal.created", "2026-11-01T09:00:00Z", { title: "Metrics fixture A" }],
    ["decision.requested", "2026-11-01T10:00:00Z", { node_id: "DEC-0001", trigger: "ambiguity", options: ["left", "right"] }],
    ["decision.answered", "2026-11-01T14:00:00Z", { node_id: "DEC-0001", choice: "left", answered_by: "Rodney Willis" }],
    ["certification.answered", "2026-11-02T09:00:00Z", { subject_id: A, round: 1, verdict: "FAIL", not_met: ["SC-0001"],
      reasons: { "SC-0001": [{ text: "`lib/a.mjs` breaks parseRow", cites: [{ kind: "path", value: "lib/a.mjs" }] }] } }],
    ["certification.answered", "2026-11-03T09:00:00Z", { subject_id: A, round: 2, verdict: "PASS", not_met: [] }],
    ["goal.satisfied", "2026-11-03T12:00:00Z", { head_commit: "abc123", verified_behaviors: [], unaffected: [{ behavior_id: "B-00000001", why: "w" }, { behavior_id: "B-00000002", why: "w" }, { behavior_id: "B-00000003", why: "w" }, "B-00000009", 42, { why: "no id" }], controller_unaffected: ["B-00000004", 7, null, { behavior_id: "B-00000010" }], unaffected_outcomes: [{ outcome_id: "O-00000001", why: "w", behavior_ids: ["B-00000003", "B-00000005", 8] }, "O-junk"] }],
  ]);
  attempt(root, A, "2026-11-03T10:00:00Z", "permitted", null, true);
  attempt(root, A, "2026-11-03T11:00:00Z", "refused", "behavior_overlap_unaddressed");
  attempt(root, A, "2026-11-03T12:00:00Z", "permitted", null);
  goal(root, B, "satisfied", [
    { id: "DEC-0001", type: "decision", title: "Robot?", status: "resolved", created_at: "2026-12-01T08:30:00Z", attributes: { question: "Robot?", route: "robot" } },
  ], [
    ["goal.created", "2026-12-01T08:00:00Z", { title: "Metrics fixture B" }],
    ["decision.requested", "2026-12-01T08:30:00Z", { node_id: "DEC-0001", trigger: "ambiguity", options: ["yes", "no"] }],
    ["goal.satisfied", "2026-12-01T10:00:00Z", { head_commit: "abc123", verified_behaviors: [], unaffected: [] }],
  ]);
  attempt(root, B, "2026-12-01T10:00:00Z", "permitted", null);
  goal(root, C, "active", [], [
    ["goal.created", "2026-11-10T09:00:00Z", { title: "Metrics fixture C" }],
    ["work.started", "2026-11-11T09:00:00Z", { node_id: "WORK-0001" }],
  ]);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "fixture");
  return root;
}

const out = (root) => {
  const dir = join(root, "..", `out-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
};

/** A CSV the report wrote as its header and rows, parsed under RFC 4180 quoting. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  const [header, ...body] = rows;
  return { header, rows: body.map((values) => Object.fromEntries(header.map((name, index) => [name, values[index]]))) };
}

function report(root, args) {
  const dir = out(root);
  const result = gdd(root, ["report", ...args], { cwd: dir });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const path = result.json.files.find((file) => file.path.endsWith("-metrics.csv"))?.path;
  assert.ok(path, `no metrics.csv among ${result.json.files.map((file) => file.path).join(", ")}`);
  const markdown = readFileSync(result.json.files[0].path, "utf8");
  return { result, markdown, ...parseCsv(readFileSync(path, "utf8")) };
}

// verifies: B-7a0a7689, B-5888e86e
test("report --since prints a Metrics section and metrics.csv opening with the common columns, unique ids and aggregate provenance", () => {
  const root = workspace();
  const committed = git(root, "rev-parse", "HEAD").trim();
  // An uncommitted event on C makes January's in_flight count rest on a working-tree record.
  const events = join(root, ".gdd/goals", C, "events.jsonl");
  writeFileSync(events, `${readFileSync(events, "utf8")}${event(C, 3, "work.completed", "2027-01-02T09:00:00Z", { node_id: "WORK-0001" })}\n`);
  const { result, markdown, header, rows } = report(root, ["--since", "2026-11-01"]);
  assert.match(markdown, /^## Metrics$/m);
  assert.match(markdown, /^### Closes, certification and decisions$/m);
  assert.match(markdown, /\| first_try_close_rate \| {2}\| 2026-11 \| 0 \(0\/1\) \|/);
  assert.equal(result.json.files.length, 11);
  assert.deepEqual(header.slice(0, 8), COMMON);
  assert.deepEqual(header.slice(8), ["metric", "dimension", "period", "value", "numerator", "denominator", "not_recorded"]);
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
  for (const row of rows) {
    assert.match(row.recorded_in, /^aggregate:/, row.id);
    assert.equal(row.id, `${row.metric}:${row.dimension}:${row.period}`);
    assert.equal(row.actor, "controller");
    assert.equal(row.goal_id, "");
  }
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.deepEqual([...new Set(rows.map((row) => row.period))], ["2026-11", "2026-12", "2027-01 (partial)", "all"]);
  assert.equal(byId["in_flight::2026-11"].recorded_in, `aggregate:${committed}`);
  assert.equal(byId["in_flight::2026-11"].at, "2026-12-01T00:00:00.000Z");
  assert.equal(byId["in_flight::2027-01 (partial)"].recorded_in, "aggregate:uncommitted");
  assert.equal(byId["repeat_cause_rounds::2026-11"].recorded_in, "aggregate:none");
  assert.equal(byId["in_flight::all"].at, "2027-01-15T00:00:00.000Z");
  // A --goal report labels every metric row with that goal.
  const single = report(root, ["--goal", A]);
  assert.ok(single.rows.length && single.rows.every((row) => row.goal_id === A && row.goal_title === "Metrics fixture a"));
  assert.deepEqual([...new Set(single.rows.map((row) => row.period))], ["2026-11", "all"]);
});

// verifies: B-7a0a7689
test("on the fixed fixture November and December report the stated close, certification, decision and in-flight figures", () => {
  const root = workspace();
  const { rows } = report(root, ["--since", "2026-11-01", "--until", "2027-01-01"]);
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  const figure = (id) => {
    assert.ok(byId[id], `no row ${id}`);
    const { value, numerator, denominator, not_recorded: notRecorded } = byId[id];
    return [value, numerator, denominator, notRecorded];
  };
  assert.deepEqual(figure("first_try_close_rate::2026-11"), ["0", "0", "1", "0"]);
  assert.deepEqual(figure("close_attempts_per_goal::2026-11"), ["2", "2", "1", "0"]);
  assert.deepEqual(figure("refusals:behavior_overlap_unaddressed:2026-11"), ["1", "", "", "0"]);
  assert.deepEqual(figure("fail_rounds_per_goal:raw:2026-11"), ["1", "1", "1", "0"]);
  assert.deepEqual(figure("fail_rounds_per_goal:counted:2026-11"), ["1", "1", "1", "0"]);
  assert.deepEqual(figure("clean_certification_rate::2026-11"), ["0", "0", "1", "0"]);
  assert.deepEqual(figure("fail_reasons_recorded::2026-11"), ["1", "1", "1", "0"]);
  assert.deepEqual(figure("decisions:person:2026-11"), ["1", "", "", "0"]);
  assert.deepEqual(figure("person_decisions:false:2026-11"), ["1", "", "", "0"]);
  assert.deepEqual(figure("human_wait_hours_median::2026-11"), ["4", "", "", "0"]);
  assert.deepEqual(figure("hours_to_satisfied:median:2026-11"), ["51", "", "", "0"]);
  assert.deepEqual(figure("in_flight::2026-11"), ["1", "", "", "0"]);
  assert.deepEqual(figure("close_behaviors_answered_median::2026-11"), ["5", "", "", "0"]);
  assert.deepEqual(figure("close_behaviors_controller_median::2026-11"), ["1", "", "", "0"]);
  assert.deepEqual(figure("close_behaviors_answered_median::2026-12"), ["0", "", "", "0"]);
  assert.deepEqual(figure("close_behaviors_controller_median::2026-12"), ["0", "", "", "0"]);
  assert.deepEqual(figure("first_try_close_rate::2026-12"), ["1", "1", "1", "0"]);
  assert.deepEqual(figure("in_flight::2026-12"), ["1", "", "", "0"]);
  assert.equal(byId["refusals:behavior_overlap_unaddressed:2026-12"], undefined);
  // A route in no recognised form is not_recorded, and leaves its goal out of person_decisions_per_goal.
  assert.deepEqual(figure("decisions:not_recorded:2026-12"), ["1", "", "", "0"]);
  assert.deepEqual(figure("person_decisions_per_goal::2026-12"), ["n/a", "0", "0", "1"]);
  assert.deepEqual(figure("human_wait_hours_median::2026-12"), ["n/a", "", "", "0"]);
  assert.deepEqual(figure("first_try_close_rate::all"), ["0.5", "1", "2", "0"]);
  assert.deepEqual(figure("in_flight::all"), ["1", "", "", "0"]);
});
