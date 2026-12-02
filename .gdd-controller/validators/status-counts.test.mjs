// Process designer: Rodney Willis
//
// Coverage for counts-first goal state: `gdd status` answers a goal's live
// state as counts by default and returns the rows only under `--full`, and
// `gdd next` answers `governing_behaviors` as a row count unless `--full`
// asks for the rows.
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const PATH = "lib/limiter.mjs";
const WHY = "the limiter must reject abusive clients for this goal to hold";
const MOVED = ["criteria", "constraints", "work", "findings", "pending_decisions", "governing_behaviors"];

function gdd(root, args) {
  const argv = ["--workspace", root, "--actor", "tester", "--now", "2026-11-09T12:00:00Z", ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function ok(root, args) {
  const result = gdd(root, args);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function startGoal(root, title, extra = []) {
  return ok(root, ["goal", "start", "--title", title,
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    "--success", "legitimate clients are never rejected",
    "--constraint", "no new runtime dependency",
    "--legacy-source", `project/releases/${title}`, "--approved-by", "Test Approver",
    "--input-form", "none|status count fixtures read no external input", ...extra]).goal_id;
}

/**
 * A goal scoped to PATH, which one behavior governs, holding one pending
 * decision, one open work item, one blocking finding, one carried finding and
 * one pending non-blocking finding the recorder overrode.
 */
function busyGoal(root) {
  ok(root, ["init"]);
  mkdirSync(join(root, "lib"), { recursive: true });
  writeFileSync(join(root, PATH), "export const limit = 3;\n");
  ok(root, ["behavior", "capture", "--statement", "The limiter rejects the fourth request.", "--applies-to", PATH]);
  const goal = startGoal(root, "Ship the rate limiter", ["--in", PATH]);
  const receiver = startGoal(root, "Tune the limiter later");
  ok(root, ["work", "add", "--goal", goal, "--title", "Implement token bucket"]);
  ok(root, ["decide", "request", "--goal", goal, "--question", "Which window length should the limiter use?",
    "--option", "one minute", "--option", "one hour", "--trigger", "material_intent_change"]);
  ok(root, ["finding", "add", "--goal", goal, "--classification", "defect", "--summary", "The bucket never refills",
    "--why", WHY, "--affects", "SC-0001"]);
  ok(root, ["evidence", "record", "--goal", goal, "--subject", "SC-0002", "--kind", "test", "--verdict", "pass",
    "--summary", "legitimate clients pass the limiter"]);
  ok(root, ["finding", "add", "--goal", goal, "--classification", "defect", "--summary", "The log line is noisy",
    "--why", "only legitimate traffic is affected and that criterion already passes", "--affects", "SC-0002"]);
  ok(root, ["finding", "carry", "--goal", goal, "--node", "FIND-0002", "--to", receiver]);
  ok(root, ["finding", "add", "--goal", goal, "--classification", "defect", "--summary", "The refill rate is a guess",
    "--why", "a guessed rate harms no criterion this goal is judged on", "--affects", "SC-0001", "--non-blocking"]);
  return goal;
}

// verifies: B-e437602f
test("gdd status answers a goal's live state as counts and leaves the rows behind --full", () => {
  const root = fixtureDir("gdd-status-counts-");
  const goal = busyGoal(root);
  const status = ok(root, ["status", "--goal", goal]);
  for (const key of MOVED) assert.equal(key in status, false, `${key} is returned by default`);
  assert.deepEqual(status.counts.criteria, { total: 2, unverified: 1 });
  assert.equal(status.counts.constraints, 1);
  assert.equal(status.counts.work.open, 1);
  // Blocking and carried are separate numbers; carried holds the finding filed
  // on the other goal and the pending non-blocking one this goal carries.
  assert.deepEqual(status.counts.findings, { blocking: 1, carried: 2, overridden: 1, escalated: 0 });
  assert.equal(status.counts.pending_decisions, 1);
  assert.equal(status.counts.governing_behaviors, 1);
  // What a person must act on or be shown stays in the default answer.
  for (const key of ["outcome", "failing", "required_repairs", "out_of_envelope", "before_you_accept", "next"]) {
    assert.equal(key in status, true, `${key} moved behind --full`);
  }

  const full = ok(root, ["status", "--goal", goal, "--full"]);
  assert.deepEqual(full.criteria.map((row) => row.id), ["SC-0001", "SC-0002"]);
  assert.equal(full.constraints.length, 1);
  assert.ok(full.work.some((row) => row.id === "WORK-0001"), JSON.stringify(full.work));
  assert.deepEqual(full.findings.map((row) => row.id).sort(), ["FIND-0001", "FIND-0002", "FIND-0003"]);
  assert.equal(full.pending_decisions.length, 1);
  // The flat rows --full already returned, each with its statement and grain.
  assert.equal(full.governing_behaviors.length, 1);
  assert.equal(full.governing_behaviors[0].statement, "The limiter rejects the fourth request.");
  assert.equal(typeof full.governing_behaviors[0].grain, "object");
  assert.deepEqual(full.counts, status.counts);
});

// verifies: B-b5e5245c
test("gdd next answers governing_behaviors as a row count, and as the flat rows under --full", () => {
  const root = fixtureDir("gdd-status-counts-");
  const goal = busyGoal(root);
  const next = ok(root, ["next", "--goal", goal]);
  assert.equal(next.governing_behaviors, 1);
  const full = ok(root, ["next", "--goal", goal, "--full"]);
  assert.equal(full.governing_behaviors.length, 1);
  assert.equal(full.governing_behaviors[0].statement, "The limiter rejects the fourth request.");
});

// verifies: B-e437602f
test("a finding whose blocking claim is in no recognized form is counted in neither overridden nor escalated", () => {
  const root = fixtureDir("gdd-status-counts-");
  const goal = busyGoal(root);
  const path = join(root, ".gdd", "goals", goal, "graph.json");
  const graph = JSON.parse(readFileSync(path, "utf8"));
  const findings = graph.nodes.filter((node) => node.type === "finding");
  findings[0].attributes.blocking_claim = { agreement: "sideways" };
  findings[2].attributes.blocking_claim = "overridden";
  writeFileSync(path, `${JSON.stringify(graph, null, 2)}\n`);
  const status = ok(root, ["status", "--goal", goal]);
  assert.equal(status.counts.findings.overridden, 0);
  assert.equal(status.counts.findings.escalated, 0);
  assert.equal(status.counts.findings.blocking, 1);
});
