// Process designer: Rodney Willis
//
// Coverage for the small record each `goal close` attempt that resolves a
// goal leaves under .gdd/close-attempts/.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CLOSE_PHASES, buildCloseAttempt, closeAttemptId, closeAttemptRow, closePhaseTimer } from "../lib/close-attempts.mjs";

const FIXTURE_NONE = ["--input-form", "none|close attempt fixtures create goals only to close them"];

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

let defects = 0;
function gdd(workspace, args, { now = "2026-10-22T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  let finalArgs = args;
  if (args[0] === "goal" && args[1] === "start" && !args.includes("--from-defect")) {
    defects += 1;
    const defect = gdd(workspace, ["behavior", "capture", "--statement", `Fixture behaviour ${defects} needing a defect root.`,
      "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]);
    finalArgs = [...args, ...FIXTURE_NONE, "--from-defect", defect.behavior_id];
  } else if (args[0] === "goal" && args[1] === "close") {
    resolveRoot(workspace, args[args.indexOf("--goal") + 1], now);
  }
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...finalArgs];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${finalArgs.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function resolveRoot(workspace, goalId, now) {
  const goal = JSON.parse(readFileSync(join(workspace, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  const defectId = goal.origin?.defect_behavior_id;
  if (defectId) {
    const behavior = JSON.parse(readFileSync(join(workspace, `.gdd/behaviors/${defectId}.json`), "utf8"));
    if (behavior.defect) gdd(workspace, ["behavior", "amend", "--behavior", defectId, "--resolves-defect"], { now });
  }
  if (goal.certification_required) {
    gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
      "--summary", "certified for fixture purposes"], { now });
  }
}

function git(root, ...args) {
  return spawnSync("git", ["-C", root, ...args], { encoding: "utf8" }).stdout;
}

function workspace() {
  const root = fixtureDir("gdd-attempts-");
  git(root, "init", "--quiet");
  gdd(root, ["init"]);
  return root;
}

function capture(root, statement, path) {
  const captured = gdd(root, ["behavior", "capture", "--statement", statement, "--applies-to", path]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/** A goal with passing evidence for every criterion and constraint it has; the root defect is resolved and the tree committed. */
function readyGoal(root, behaviorIds = []) {
  const started = gdd(root, ["goal", "start", "--title", "Ship the rate limiter",
    "--outcome", "Abusive traffic is rejected without harming legitimate clients",
    "--success", "abusive clients receive 429 within three requests",
    ...behaviorIds.flatMap((id) => ["--preserves", id])]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test",
    "--verdict", "pass", "--summary", "abusive clients are limited", "--reference", "test/limiter"]);
  for (const constraint of goal.constraints) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
      "--verdict", "pass", "--summary", "still holds", "--reference", "test/kept"]);
  }
  resolveRoot(root, goalId, "2026-10-22T12:00:00Z");
  preTargetedCloseFixture(root, ["goal", "close", "--goal", goalId]);
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "fixture");
  return goalId;
}

function goalBytes(root, goalId) {
  return ["goal.json", "graph.json", "events.jsonl"].map((name) => readFileSync(join(root, `.gdd/goals/${goalId}/${name}`), "utf8"));
}

function records(root) {
  const directory = join(root, ".gdd/close-attempts");
  return existsSync(directory) ? readdirSync(directory).sort().map((name) => ({ name, text: readFileSync(join(directory, name), "utf8") })) : [];
}

// verifies: B-501953cd
// verifies: B-698666a1
test("a refused close leaves one record naming the code, the commit, the overlap and a reason for each undisposed behavior, and changes nothing else", () => {
  const root = workspace();
  const first = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const second = capture(root, "The audit log rotates daily.", "src/audit-log.ts");
  const goalId = readyGoal(root);
  const head = git(root, "rev-parse", "HEAD").trim();
  const before = goalBytes(root, goalId);

  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts",
    "--unaffected", `${second}|too short`]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(goalBytes(root, goalId), before);
  const found = records(root);
  assert.equal(found.length, 1);
  assert.deepEqual(git(root, "status", "--porcelain", "--untracked-files=all").trim().split("\n"), [`?? .gdd/close-attempts/${found[0].name}`]);
  assert.equal(refused.details.attempt_record, `.gdd/close-attempts/${found[0].name}`);
  assert.match(found[0].name, /^20261022T120000000Z-[0-9a-f]{8}\.json$/);
  const record = JSON.parse(found[0].text);
  assert.equal(record.schema_version, "1.0");
  assert.equal(`${record.attempt_id}.json`, found[0].name);
  assert.equal(record.goal_id, goalId);
  assert.equal(record.outcome, "refused");
  assert.equal(record.code, "behavior_overlap_unaddressed");
  assert.equal(record.dry_run, false);
  assert.equal(record.source, "cli");
  assert.equal(record.head_commit, head);
  assert.equal(record.dirty, false);
  assert.equal(record.overlap_size, 2);
  assert.deepEqual(record.overlap_ids, [first, second].sort());
  assert.equal(record.active_behaviors >= 2, true);
  // The record says what the refusal says, behavior by behavior.
  assert.deepEqual(record.undisposed, Object.fromEntries(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason])));
  assert.deepEqual(record.undisposed, { [first]: "absent", [second]: "waiver_too_short" });
  assert.equal(record.test_run_id, null);
  assert.equal(record.selected_tests, null);
});

// verifies: B-698666a1
test("a close that is refused before the overlap is reached records no overlap and no undisposed behaviors", () => {
  const root = workspace();
  // A criterion with no passing evidence fails the completion predicate before any behavior is weighed.
  const started = gdd(root, ["goal", "start", "--title", "Export the metrics", "--outcome", "Operators can read request metrics",
    "--success", "metrics are exported"]);
  const goalId = started.goal_id;
  const refused = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(refused.code, "completion_not_satisfied", JSON.stringify(refused));
  const [found] = records(root);
  const record = JSON.parse(found.text);
  assert.equal(record.outcome, "refused");
  assert.equal(record.code, "completion_not_satisfied");
  assert.equal(record.overlap_size, null);
  assert.deepEqual(record.overlap_ids, []);
  assert.deepEqual(record.undisposed, {});
});

// verifies: B-698666a1
test("a permitted close and a dry-run close each leave a record", () => {
  const root = workspace();
  const goalId = readyGoal(root);

  const preview = gdd(root, ["goal", "close", "--goal", goalId, "--dry-run"]);
  assert.equal(preview.dry_run, true, JSON.stringify(preview));
  const [previewed] = records(root);
  assert.equal(JSON.parse(previewed.text).dry_run, true);
  assert.equal(JSON.parse(previewed.text).outcome, "permitted");
  assert.equal(preview.attempt_record, `.gdd/close-attempts/${previewed.name}`);

  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const all = records(root);
  assert.equal(all.length, 2);
  const record = JSON.parse(all.find((item) => item.name !== previewed.name).text);
  assert.equal(record.dry_run, false);
  assert.equal(record.outcome, "permitted");
  assert.equal(record.code, null);
  assert.equal(record.operation_id, closed.operation_id);
  assert.equal(closed.attempt_record, `.gdd/close-attempts/${record.attempt_id}.json`);
});

// verifies: B-698666a1
test("an attempt that never resolves a goal leaves no record", () => {
  const root = workspace();
  readyGoal(root);
  const run = spawnSync(process.execPath, [controller, "--workspace", root, "--now", "2026-10-22T12:00:00Z", "goal", "close", "--goal", "no-such-goal-anywhere"], { encoding: "utf8" });
  const refused = JSON.parse(run.stdout);
  assert.equal(refused.code, "no_such_goal", JSON.stringify(refused));
  assert.equal(refused.details.attempt_record, undefined);
  assert.deepEqual(records(root), []);
});

// verifies: B-698666a1
test("a record that cannot be written never changes the close result", () => {
  const root = workspace();
  const goalId = readyGoal(root);
  // A file where the directory belongs.
  writeFileSync(join(root, ".gdd/close-attempts"), "not a directory\n");
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.attempt_record, "unwritten");
  assert.equal(typeof closed.attempt_record_reason, "string");
  assert.equal(JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8")).status, "satisfied");
});

// verifies: B-698666a1, B-e9e32c71
test("a record for 300 undisposed behaviors carries each entry without its statement and stays under 128 KB", () => {
  const root = workspace();
  const seed = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const template = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${seed}.json`), "utf8"));
  const behaviors = join(root, ".gdd/behaviors");
  mkdirSync(behaviors, { recursive: true });
  for (let index = 1; index < 300; index += 1) {
    const id = `B-${index.toString(16).padStart(8, "0")}`;
    writeFileSync(join(behaviors, `${id}.json`), JSON.stringify({ ...template, id, statement: `The audit log writes entry ${index}.` }, null, 2));
  }
  const goalId = readyGoal(root);
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts"]);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused).slice(0, 400));
  assert.equal(refused.details.unaddressed.length, 300);
  const [found] = records(root);
  const record = JSON.parse(found.text);
  assert.equal(Object.keys(record.undisposed).length, 300);
  // The refusal's entries, head, digests, subject and pulled_by included, less the statement prose.
  assert.equal(record.unaddressed.length, 300);
  assert.deepEqual(record.unaddressed, refused.details.unaddressed.map(({ statement: _prose, ...entry }) => entry));
  assert.equal(found.text.includes("The audit log writes entry"), false);
  assert.ok(statSync(join(root, ".gdd/close-attempts", found.name)).size < 128 * 1024, `${found.text.length} bytes`);
});

// verifies: B-698666a1
test("the record builder keeps ids, counts and codes only, and drops a reason outside the six", () => {
  const record = buildCloseAttempt({
    id: closeAttemptId("2026-10-22T15:30:12.345Z", () => "3fa9c2d1"), at: "2026-10-22T15:30:12.345Z", operationId: "op-1", goalId: "GOAL-2026-10-x",
    dryRun: false, tree: { head_commit: "a".repeat(40), dirty: true }, activeBehaviors: 12, overlap: ["B-00000002", "B-00000001", "B-00000002"],
    refusal: {
      code: "behavior_overlap_unaddressed",
      details: { unaddressed: [
        { behavior_id: "B-00000001", statement: "long prose", matched_path: "src/a.ts", reason: "stale" },
        { behavior_id: "B-00000002", reason: "invented" },
        { reason: "absent" }, null, "text",
      ] },
    },
    run: { run_id: "RUN-1", selected_tests: 4, total_tests: 40, total_from_run: "RUN-0", output: "a long log" },
  });
  assert.equal(record.attempt_id, "20261022T153012345Z-3fa9c2d1");
  assert.deepEqual(record.overlap_ids, ["B-00000001", "B-00000002"]);
  assert.equal(record.overlap_size, 2);
  assert.deepEqual(record.undisposed, { "B-00000001": "stale" });
  assert.deepEqual([record.test_run_id, record.selected_tests, record.total_tests, record.total_from_run], ["RUN-1", 4, 40, "RUN-0"]);
  assert.equal(record.dirty, true);
  assert.equal(JSON.stringify(record).includes("long"), false);
});

// verifies: B-39c78501
test("a permitted close records wall and CPU time for every phase", () => {
  const root = workspace();
  const goalId = readyGoal(root);
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const record = JSON.parse(records(root)[0].text);
  assert.deepEqual(Object.keys(record.phases_ms), CLOSE_PHASES);
  assert.deepEqual(Object.keys(record.cpu_us), CLOSE_PHASES);
  for (const name of CLOSE_PHASES) {
    assert.equal(typeof record.phases_ms[name], "number", `${name} wall: ${JSON.stringify(record.phases_ms)}`);
    assert.ok(record.phases_ms[name] >= 0);
    assert.ok(Number.isInteger(record.cpu_us[name]) && record.cpu_us[name] >= 0, `${name} cpu: ${JSON.stringify(record.cpu_us)}`);
  }
  const [row] = gdd(root, ["close-attempts", "--goal", goalId]).rows;
  assert.deepEqual([row.phases_ms, row.cpu_us], [record.phases_ms, record.cpu_us]);
});

// verifies: B-39c78501
test("a close refused in its first phase times that phase and leaves the rest null", () => {
  const root = workspace();
  const started = gdd(root, ["goal", "start", "--title", "Export the metrics", "--outcome", "Operators can read request metrics",
    "--success", "metrics are exported"]);
  const refused = gdd(root, ["goal", "close", "--goal", started.goal_id]);
  assert.equal(refused.code, "completion_not_satisfied", JSON.stringify(refused));
  const record = JSON.parse(records(root)[0].text);
  assert.equal(typeof record.phases_ms.resolve, "number");
  assert.equal(typeof record.cpu_us.resolve, "number");
  for (const name of CLOSE_PHASES.slice(1)) {
    assert.equal(record.phases_ms[name], null, name);
    assert.equal(record.cpu_us[name], null, name);
  }
});

// verifies: B-39c78501
test("the phase timer charges each phase the time between entering it and the next, and adds a phase entered twice", () => {
  let now = 0;
  let user = 0;
  const timer = closePhaseTimer({ wall: () => now, cpu: () => ({ user, system: user / 2 }) });
  timer.enter("resolve");
  now = 1.5; user = 100;
  timer.enter("targeted_run");
  now = 4; user = 300;
  timer.enter("resolve");
  now = 4.25; user = 310;
  const { phases_ms, cpu_us } = timer.finish();
  assert.deepEqual(phases_ms, { resolve: 1.75, targeted_run: 2.5, catalog: null, overlap: null, delta: null, divergence: null, commit: null });
  assert.deepEqual(cpu_us, { resolve: 165, targeted_run: 300, catalog: null, overlap: null, delta: null, divergence: null, commit: null });
  assert.throws(() => closePhaseTimer().enter("lunch"), /unknown close phase: lunch/);
});

// verifies: B-39c78501
test("the record and its row keep only a finite non-negative time for each named phase", () => {
  const base = { id: "20261022T153012345Z-3fa9c2d1", at: "2026-10-22T15:30:12.345Z", operationId: "op-1", goalId: "GOAL-2026-10-x",
    dryRun: false, tree: null, activeBehaviors: 0, overlap: null, refusal: null, run: null };
  const record = buildCloseAttempt({ ...base, phases: {
    phases_ms: { resolve: 1.23456789, targeted_run: -1, catalog: "3", overlap: Infinity, delta: 0, extra: 9 },
    cpu_us: { resolve: 10.6, commit: 7, divergence: null },
  } });
  assert.deepEqual(record.phases_ms, { resolve: 1.235, targeted_run: null, catalog: null, overlap: null, delta: 0, divergence: null, commit: null });
  assert.deepEqual(record.cpu_us, { resolve: 11, targeted_run: null, catalog: null, overlap: null, delta: null, divergence: null, commit: 7 });
  const untimed = buildCloseAttempt(base);
  assert.deepEqual(untimed.phases_ms, Object.fromEntries(CLOSE_PHASES.map((name) => [name, null])));
  // A record from before phases were timed, or with a shape no controller writes, shows null.
  assert.deepEqual([closeAttemptRow({ ...record, phases_ms: undefined, cpu_us: [1, 2] }).phases_ms, closeAttemptRow({ ...record, cpu_us: [1, 2] }).cpu_us], [null, null]);
  assert.deepEqual(closeAttemptRow({ ...record, phases_ms: "fast" }).phases_ms, null);
  assert.deepEqual(closeAttemptRow(record).phases_ms, record.phases_ms);
});

// verifies: B-698666a1, B-db758490
test("close-attempts shows each attempt oldest first, with the refusal's own reasons, and writes nothing", () => {
  const root = workspace();
  const first = capture(root, "The audit log records the client IP of every rejected request.", "src/audit-log.ts");
  const second = capture(root, "The audit log rotates daily.", "src/audit-log.ts");
  const goalId = readyGoal(root);
  const head = git(root, "rev-parse", "HEAD").trim();
  const refused = gdd(root, ["goal", "close", "--goal", goalId, "--changed", "src/audit-log.ts", "--unaffected", `${second}|too short`],
    { now: "2026-10-22T12:00:00Z" });
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  const preview = gdd(root, ["goal", "close", "--goal", goalId, "--dry-run"], { now: "2026-10-22T13:00:00Z" });
  assert.equal(preview.dry_run, true, JSON.stringify(preview));
  const before = records(root);
  const status = git(root, "status", "--porcelain", "--untracked-files=all");

  const shown = gdd(root, ["close-attempts", "--goal", goalId]);
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.equal(shown.count, 2);
  assert.deepEqual(shown.unreadable, []);
  const [refusedRow, previewRow] = shown.rows;
  assert.equal(refusedRow.outcome, "refused");
  assert.equal(refusedRow.code, "behavior_overlap_unaddressed");
  assert.equal(refusedRow.head_commit, head);
  assert.equal(refusedRow.dirty, false);
  assert.equal(refusedRow.overlap_size, 2);
  assert.deepEqual(refusedRow.undisposed, Object.fromEntries(refused.details.unaddressed.map((row) => [row.behavior_id, row.reason])));
  assert.deepEqual(refusedRow.undisposed, { [first]: "absent", [second]: "waiver_too_short" });
  assert.equal(previewRow.outcome, "permitted");
  assert.equal(previewRow.dry_run, true);
  assert.equal(previewRow.code, null);
  // Reading changes nothing.
  assert.deepEqual(records(root), before);
  assert.equal(git(root, "status", "--porcelain", "--untracked-files=all"), status);
});

// verifies: B-698666a1, B-db758490
test("close-attempts filters by goal and by --since, and refuses a --since it cannot parse", () => {
  const root = workspace();
  const goalId = readyGoal(root);
  gdd(root, ["goal", "close", "--goal", goalId, "--dry-run"], { now: "2026-10-20T09:00:00Z" });
  gdd(root, ["goal", "close", "--goal", goalId, "--dry-run"], { now: "2026-10-22T09:00:00Z" });

  assert.equal(gdd(root, ["close-attempts"]).count, 2);
  assert.equal(gdd(root, ["close-attempts", "--since", "2026-10-21"]).count, 1);
  assert.equal(gdd(root, ["close-attempts", "--since", "2026-10-22T09:00:00Z"]).count, 1);
  assert.equal(gdd(root, ["close-attempts", "--since", "2026-10-22T09:00:00.001Z"]).count, 0);
  assert.equal(gdd(root, ["close-attempts", "--since", "2026-10-21T00:00:00+02:00"]).count, 1);
  const other = gdd(root, ["goal", "start", "--title", "Export the metrics", "--outcome", "Operators can read request metrics",
    "--success", "metrics are exported"]);
  assert.equal(gdd(root, ["close-attempts", "--goal", other.goal_id]).count, 0);

  for (const bad of ["yesterday", "2026-02-30", "2026-10-22T09:00:00", ""]) {
    const refused = gdd(root, ["close-attempts", "--since", bad]);
    assert.equal(refused.code, "invalid_value", `${bad}: ${JSON.stringify(refused)}`);
  }
});

// verifies: B-698666a1, B-db758490
test("close-attempts lists a file outside the record form as unreadable and still shows the rest", () => {
  const root = workspace();
  const goalId = readyGoal(root);
  gdd(root, ["goal", "close", "--goal", goalId, "--dry-run"]);
  const directory = join(root, ".gdd/close-attempts");
  writeFileSync(join(directory, "custom.json"), "{}\n");
  writeFileSync(join(directory, "20261022T000000000Z-aaaaaaaa.json"), "not json\n");
  writeFileSync(join(directory, "20261022T000000001Z-bbbbbbbb.json"), `${JSON.stringify({ schema_version: "9.9", attempt_id: "20261022T000000001Z-bbbbbbbb" })}\n`);
  // A well-formed record under a file name that is not its own id does not list.
  const [real] = records(root).filter((item) => item.text.includes('"dry_run":true'));
  writeFileSync(join(directory, "20261022T000000002Z-cccccccc.json"), real.text);

  const shown = gdd(root, ["close-attempts"]);
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.equal(shown.count, 1);
  assert.deepEqual(shown.unreadable.map((item) => item.path).sort(), [
    ".gdd/close-attempts/20261022T000000000Z-aaaaaaaa.json",
    ".gdd/close-attempts/20261022T000000001Z-bbbbbbbb.json",
    ".gdd/close-attempts/20261022T000000002Z-cccccccc.json",
    ".gdd/close-attempts/custom.json",
  ]);
});

// verifies: B-698666a1, B-db758490
test("close-attempts with no records shows none", () => {
  const root = workspace();
  const shown = gdd(root, ["close-attempts"]);
  assert.deepEqual([shown.ok, shown.count, shown.rows, shown.unreadable], [true, 0, [], []]);
});
