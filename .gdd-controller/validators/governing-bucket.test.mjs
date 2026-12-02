// Process designer: Rodney Willis
//
// Coverage for the plan bucket on `governing_behaviors`: under `--full`, each
// row says which bucket the goal's plan forecast for its behavior, beside the
// close-gate `disposition`, and a goal with no readable forecast reads null.
import { fixtureDir } from "./fixture-temp.mjs";
import { recordChangeDirectly } from "./recorded-change-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const FIXTURE_NONE = ["--input-form", "none|bucket fixtures start goals only to read their governing rows"];
const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const PATH = "lib/exporter.mjs";

function gdd(root, args) {
  const argv = ["--workspace", root, "--actor", "tester", "--now", "2026-09-07T12:00:00Z", ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function capture(root, statement, extra = []) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", PATH, ...extra]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** Replace a section's placeholder with real prose, as a person editing would. */
function draft(path, heading, body) {
  const text = readFileSync(path, "utf8");
  writeFileSync(path, text.replace(
    new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`),
    `## ${heading}\n\n${body}\n`,
  ));
}

/**
 * Six behaviors on one path: one per bucket, a second Keep the plan names but
 * the goal never bound with --preserves, and one the plan never named.
 */
function catalog(root) {
  return {
    keep: capture(root, "The exporter writes one row per record."),
    forecastKeep: capture(root, "The exporter writes UTF-8."),
    replace: capture(root, "The exporter quotes every field."),
    amend: capture(root, "The exporter orders rows by id."),
    establish: capture(root, "The exporter writes a header row."),
    unnamed: capture(root, "The exporter ends each file with a newline."),
  };
}

/** A plan whose delta names each id under its bucket, converted 1:1 into a goal recording a change to PATH. */
function goalFromPlan(root, ids, delta = null) {
  const created = gdd(root, ["plan", "new", "--name", "exporter", "--concept", "A thing worth working out first."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const path = join(root, created.plan);
  draft(path, "Workflows", "An operator runs the export and sees the rows.");
  const specified = gdd(root, ["plan", "specify", "--plan", created.plan, "--preserves", ids.keep, "--retires", ids.replace]);
  assert.equal(specified.ok, true, JSON.stringify(specified));
  draft(path, "Specifications", `One row per record, ordered by id.\n\n### Behavior delta\n\n${delta ?? [
    `**Keep**\n\n- \`${ids.keep}\`\n- \`${ids.forecastKeep}\``, `**Replace** — \`${ids.replace}\``,
    `**Amend** — \`${ids.amend}\``, `**Establish** — \`${ids.establish}\``].join("\n\n")}\n`);
  const converted = gdd(root, ["plan", "to-goal", ...FIXTURE_NONE, "--plan", created.plan, "--technical", "a fixture for the bucket read",
    "--outcome", "The export is one row per record and observably so", "--success", "the exporter writes one row per record"]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  recordWork(root, converted.goal_id);
  return { goalId: converted.goal_id, plan: path };
}

function recordWork(root, goalId) {
  gdd(root, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  recordChangeDirectly(gdd, root, goalId, "WORK-0001", [PATH]);
}

function rows(root, command, goalId) {
  const answer = gdd(root, [command, "--goal", goalId, "--full"]);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  return new Map(answer.governing_behaviors.map((row) => [row.behavior_id, row]));
}

function workspace() {
  const root = fixtureDir("gdd-bucket-");
  gdd(root, ["init"]);
  return root;
}

// verifies: B-b5e5245c
test("status and next --full give each governing row the bucket its plan forecast", () => {
  const root = workspace();
  const ids = catalog(root);
  const { goalId } = goalFromPlan(root, ids);
  const status = rows(root, "status", goalId);
  const expected = { keep: "keep", forecastKeep: "keep", replace: "replace", amend: "amend", establish: "establish", unnamed: null };
  for (const [name, id] of Object.entries(ids)) assert.equal(status.get(id).bucket, expected[name], `${name} ${id}`);
  // A Keep the goal has not evidenced yet is both: the bucket is the plan's
  // answer, the disposition the close's.
  assert.equal(status.get(ids.forecastKeep).disposition, "undisposed");
  assert.equal(status.get(ids.keep).disposition, "preserved");
  assert.deepEqual(rows(root, "next", goalId), status);
});

// verifies: B-b5e5245c
test("the bucket is never read off the disposition", () => {
  const root = workspace();
  const ids = catalog(root);
  const { goalId } = goalFromPlan(root, ids);
  // Amending a behavior the plan never named makes it `amended`, not Amend.
  const amended = gdd(root, ["behavior", "amend", "--behavior", ids.unnamed, "--goal", goalId,
    "--statement", "The exporter ends each file with exactly one newline."]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  const status = rows(root, "status", goalId);
  assert.equal(status.get(ids.unnamed).disposition, "amended");
  assert.equal(status.get(ids.unnamed).bucket, null);
});

// verifies: B-b5e5245c
test("a goal with no plan reads bucket null on every row and refuses nothing", () => {
  const root = workspace();
  const ids = catalog(root);
  const started = gdd(root, ["goal", "start", "--title", "ship it", "--slug", "no-plan", "--technical", "a fixture for the bucket read",
    "--outcome", "The export is one row per record and observably so", "--success", "the exporter writes one row per record",
    ...FIXTURE_NONE, "--legacy-source", "legacy/exporter.md", "--approved-by", "Test Approver", "--preserves", ids.keep]);
  assert.equal(started.ok, true, JSON.stringify(started));
  recordWork(root, started.goal_id);
  const status = rows(root, "status", started.goal_id);
  assert.equal(status.size, Object.keys(ids).length);
  for (const row of status.values()) assert.equal(row.bucket, null, row.behavior_id);
});

// verifies: B-b5e5245c
test("a plan whose Behavior delta is unreadable reads bucket null on every row and refuses nothing", () => {
  const root = workspace();
  const ids = catalog(root);
  const { goalId, plan } = goalFromPlan(root, ids);
  // An unterminated fence: the parser cannot say what the subsection holds.
  writeFileSync(plan, `${readFileSync(plan, "utf8")}\n\`\`\`\nnever closed\n`);
  for (const command of ["status", "next"]) {
    const read = rows(root, command, goalId);
    assert.equal(read.size, Object.keys(ids).length);
    for (const row of read.values()) assert.equal(row.bucket, null, `${command} ${row.behavior_id}`);
  }
});

// verifies: B-b5e5245c
test("the default status and next answers carry no bucket, only the number of rows", () => {
  const root = workspace();
  const ids = catalog(root);
  const { goalId } = goalFromPlan(root, ids);
  const status = gdd(root, ["status", "--goal", goalId]);
  assert.equal(status.governing_behaviors, undefined);
  assert.equal(status.counts.governing_behaviors, Object.keys(ids).length);
  assert.equal(gdd(root, ["next", "--goal", goalId]).governing_behaviors, Object.keys(ids).length);
});
