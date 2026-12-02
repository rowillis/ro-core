// Process designer: Rodney Willis
// The Waiting screen asks the controller once per goal. Run one at a time on
// the thread that serves every other route, that read answered this route and
// no other until it finished — one slow screen presenting as a broken app. The
// pooled path exists to take that waiting off the thread, and it is only
// trustworthy if it is the same path: the same allowlist, the same log, the
// same refusal codes, and answers still matched to the calls that asked.
// A stand-in controller stands in for the real one so the timing is exact and
// cheap rather than depending on this workspace's own state.
import { fixtureDir } from "../../.gdd-controller/validators/fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { invokeAll, CONTROLLER } from "../lib/commands.mjs";

const ACTIVITY = ".gdd-app/.local/activity.jsonl";

// Echoes the goal it was given after a fixed wait. The wait is what makes
// concurrency observable: ten calls that overlap finish in about one wait,
// and ten that do not take ten.
function buildWorkspace(waitMs) {
  const workspace = fixtureDir("gdd-commands-pooled-");
  const controllerPath = join(workspace, CONTROLLER);
  mkdirSync(dirname(controllerPath), { recursive: true });
  writeFileSync(controllerPath, [
    "const args = process.argv.slice(2);",
    "const index = args.indexOf(\"--goal\");",
    "const goal = index >= 0 ? args[index + 1] : null;",
    `await new Promise((resolve) => setTimeout(resolve, ${waitMs}));`,
    "process.stdout.write(JSON.stringify({ ok: true, goal }));",
  ].join("\n"));
  return workspace;
}

const statusCalls = (count) => Array.from({ length: count },
  (unused, index) => ({ command: "status", args: ["--goal", `GOAL-${index}`] }));

test("invokeAll answers every call, in the order it was given, from one pool", async (t) => {
  // verifies: B-3654a219
  const workspace = buildWorkspace(400);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const started = Date.now();
  const results = await invokeAll(workspace, statusCalls(10), { concurrency: 10 });
  const elapsed = Date.now() - started;
  assert.deepEqual(results.map((result) => result.goal),
    Array.from({ length: 10 }, (unused, index) => `GOAL-${index}`));
  // Ten 400ms calls run one at a time take four seconds. The ceiling is well
  // above one wait and well below ten, so the assertion says "these
  // overlapped" without turning machine load into a failure.
  assert.ok(elapsed < 3000, `ten 400ms calls took ${elapsed}ms, so they did not overlap`);
});

test("invokeAll holds the pool to its ceiling", async (t) => {
  // verifies: B-3654a219
  const workspace = buildWorkspace(400);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const started = Date.now();
  await invokeAll(workspace, statusCalls(8), { concurrency: 2 });
  const elapsed = Date.now() - started;
  // Eight calls, two at a time, is four waits. Below two waits would mean the
  // ceiling was not applied.
  assert.ok(elapsed > 800, `eight 400ms calls two at a time took ${elapsed}ms, so the ceiling was ignored`);
});

test("invokeAll appends every pooled invocation to the activity log", async (t) => {
  // verifies: B-b0786803
  const workspace = buildWorkspace(10);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  await invokeAll(workspace, statusCalls(12), { concurrency: 6 });
  const lines = readFileSync(join(workspace, ACTIVITY), "utf8").trim().split("\n");
  assert.equal(lines.length, 12);
  const logged = lines.map((line) => JSON.parse(line));
  assert.deepEqual(new Set(logged.map((entry) => entry.argv[2])),
    new Set(Array.from({ length: 12 }, (unused, index) => `GOAL-${index}`)));
  for (const entry of logged) {
    assert.equal(entry.command, "status");
    assert.equal(entry.ok, true);
  }
});

test("invokeAll refuses a disallowed command without spawning, and still answers the rest", async (t) => {
  // verifies: B-3654a219
  const workspace = buildWorkspace(10);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const results = await invokeAll(workspace, [
    { command: "status", args: ["--goal", "GOAL-0"] },
    { command: "__proto__", args: [] },
    { command: "status", args: ["--goal", "GOAL-1"] },
  ]);
  assert.equal(results[0].goal, "GOAL-0");
  assert.equal(results[1].ok, false);
  assert.equal(results[1].code, "command_not_allowed");
  assert.equal(results[2].goal, "GOAL-1");
  // A refusal before the spawn is not an invocation that happened, so the log
  // holds the two that ran and not the one that never started.
  const lines = readFileSync(join(workspace, ACTIVITY), "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
});

test("invokeAll keeps a state change behind its approval gate", async (t) => {
  // verifies: B-02faaa06
  const workspace = buildWorkspace(10);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const results = await invokeAll(workspace, [{ command: "goal accept", args: ["--goal", "GOAL-0"] }]);
  assert.equal(results[0].ok, false);
  assert.equal(existsSync(join(workspace, ACTIVITY)), false,
    "an unapproved state change is not an invocation that happened, so nothing is logged");
});

test("invokeAll leaves a call it never started as null, not as an empty answer", async (t) => {
  // verifies: B-3654a219
  const workspace = buildWorkspace(200);
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  let started = 0;
  const results = await invokeAll(workspace, statusCalls(20), {
    concurrency: 2,
    // Stop after the first pair has been claimed. A question never asked is
    // null, so the caller can report it as unasked rather than as "nothing".
    shouldStop: () => (started += 1) > 2,
  });
  const answered = results.filter((result) => result !== null);
  assert.ok(answered.length < 20, "the stop predicate was ignored");
  assert.ok(answered.length > 0, "nothing ran at all");
  for (const result of answered) assert.equal(result.ok, true);
  for (const result of results.slice(answered.length)) assert.equal(result, null);
});
