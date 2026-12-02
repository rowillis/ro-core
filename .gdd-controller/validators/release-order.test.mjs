// Process designer: Rodney Willis
// Ordering inside a release: `release order` records "B starts only after
// A" on the release record and on B's stream alone, refuses a cycle with the
// shortest path that closes it, and `gdd queue` holds B back until A is done.
import { fixtureDir } from "./fixture-temp.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import { fullRunReleaseFixture } from "./legacy-release-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateAgainst } from "../lib/schema.mjs";
import { coveredTargetedRuns, readTestRun } from "../lib/testruns.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const processRoot = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE_NONE = ["--input-form", "none|release order fixtures start goals only to order them"];

function gdd(root, args, { now = "2026-10-02T12:00:00Z" } = {}) {
  args = fullRunReleaseFixture(root, args, now);
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", now, ...args], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function workspace(t) {
  const root = fixtureDir("gdd-release-order-");
  t.after(() => spawnSync("rm", ["-rf", root]));
  gdd(root, ["init"]);
  return root;
}

let counter = 0;
/** A goal rooted at a freshly captured defect, with one work item ready. */
function startGoal(root, slug) {
  counter += 1;
  const captured = gdd(root, ["behavior", "capture", "--statement", `Fixture behaviour ${counter} for a release-order goal.`,
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect; resolved when the goal closes"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const started = gdd(root, ["goal", "start", "--title", `Goal ${slug}`, "--slug", slug,
    "--outcome", "The fixture goal reaches its outcome", "--success", "The fixture criterion holds",
    "--from-defect", captured.behavior_id, ...FIXTURE_NONE]);
  assert.equal(started.ok, true, JSON.stringify(started));
  gdd(root, ["work", "add", "--goal", started.goal_id, "--title", "do it", "--satisfies", "SC-0001"]);
  return { goalId: started.goal_id, behavior: captured.behavior_id };
}

function satisfy(root, { goalId, behavior }) {
  preTargetedCloseFixture(root, ["goal", "close", "--goal", goalId]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001", "--kind", "test", "--verdict", "pass", "--summary", "fixture evidence"]);
  gdd(root, ["behavior", "amend", "--behavior", behavior, "--resolves-defect", "--statement", `Fixture behaviour for ${goalId}, now correct.`]);
  const goal = JSON.parse(readFileSync(join(root, ".gdd", "goals", goalId, "goal.json"), "utf8"));
  if (goal.certification_required) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification", "--verdict", "pass",
      "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified", "--summary", "certified for fixture purposes"]);
  }
  const closed = gdd(root, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
}

const releaseText = (root, id) => readFileSync(join(root, ".gdd", "releases", `${id}.json`), "utf8");
const eventLines = (root, goalId) => readFileSync(join(root, ".gdd", "goals", goalId, "events.jsonl"), "utf8").split("\n").filter(Boolean);

function retainedRun(root, goals, id, kind = "targeted", version = "2.0") {
  const directory = join(root, ".gdd/test-runs");
  mkdirSync(directory, { recursive: true });
  const record = { schema_version: version, id, kind, goal: goals[0], commit: "a".repeat(40), dirty: false,
    started_at: "2026-10-02T12:00:00Z", duration_ms: 0, groups: [], unconfigured: [],
    ...(version === "1.0" ? { tests: [] } : { static_annotation_coverage: {
      declarations: 0, annotated: 0, unannotated: 0, explicit_none: 0, diagnostics: [],
    } }) };
  writeFileSync(join(directory, `${id}.json`), JSON.stringify(record));
  writeFileSync(join(directory, `${id}.log`), "retained log");
  for (const goal of goals) {
    const path = join(root, ".gdd/goals", goal, "graph.json");
    const graph = JSON.parse(readFileSync(path));
    graph.nodes.push({ id: `EVD-${String(graph.next_sequences.EVD++).padStart(4, "0")}`, type: "evidence",
      title: "Retained run", status: "verified", created_at: record.started_at, updated_at: record.started_at,
      attributes: { kind: "test_run", run_id: id, summary: "Retained targeted summary", verdict: "pass" } });
    writeFileSync(path, JSON.stringify(graph));
  }
  return join(directory, `${id}.json`);
}

// verifies: B-70f2f880
test("release deploy and cancel purge covered targeted records and logs while preserving evidence", t => {
  for (const terminal of ["deploy", "cancel"]) {
    const root = workspace(t);
    const a = startGoal(root, terminal);
    satisfy(root, a);
    const rel = gdd(root, ["release", "create", "--name", "Retention", "--goal", a.goalId]).release_id;
    const id = "RUN-20261002T120000Z-aaaaaaaa";
    const path = retainedRun(root, [a.goalId], id);
    const graphPath = join(root, ".gdd/goals", a.goalId, "graph.json");
    if (terminal === "deploy") {
      assert.equal(gdd(root, ["evidence", "record", "--goal", a.goalId, "--subject", a.goalId,
        "--kind", "deployment", "--verdict", "pass", "--summary", "fixture deployed"]).ok, true);
      assert.equal(gdd(root, ["release", "ready", "--release", rel]).ok, true);
    }
    const before = readFileSync(graphPath, "utf8");
    const args = ["release", terminal, "--release", rel, ...(terminal === "deploy" ? ["--approved-by", "tester"] : [])];
    const eventBefore = eventLines(root, a.goalId);
    assert.equal(gdd(root, [...args, "--dry-run"]).ok, true);
    assert.equal(existsSync(path), true);
    assert.deepEqual(eventLines(root, a.goalId), eventBefore);
    const result = gdd(root, args);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(existsSync(path), false);
    assert.equal(existsSync(path.replace(/\.json$/, ".log")), false);
    assert.equal(readFileSync(graphPath, "utf8"), before);
    // A deploy also accepts the defect-fix member, appending goal.accepted after the release event.
    const event = eventLines(root, a.goalId).map(line => JSON.parse(line)).findLast(item => item.payload?.purged_test_runs);
    assert.deepEqual(event.payload.purged_test_runs, [id]);
    assert.equal(readTestRun(root, processRoot, id, { purged: event.payload.purged_test_runs.includes(id) }).status, "purged");
    assert.equal(gdd(root, args).code, "already_in_status");
  }
});

// verifies: B-70f2f880
test("release cleanup retains shared uncovered runs, full runs and unreadable records", t => {
  const root = workspace(t);
  const a = startGoal(root, "owner");
  const b = startGoal(root, "uncovered");
  const rel = gdd(root, ["release", "create", "--name", "Retention", "--goal", a.goalId]).release_id;
  const shared = "RUN-20261002T120000Z-aaaaaaaa";
  const full = "RUN-20261002T120000Z-bbbbbbbb";
  const bad = "RUN-20261002T120000Z-cccccccc";
  const paths = [retainedRun(root, [a.goalId, b.goalId], shared, "targeted", "1.0"), retainedRun(root, [a.goalId], full, "all"), retainedRun(root, [a.goalId], bad)];
  writeFileSync(paths[2], JSON.stringify({ kind: "targeted", id: bad, schema_version: "unknown" }));
  assert.equal(gdd(root, ["release", "cancel", "--release", rel]).ok, true);
  for (const path of paths) assert.equal(existsSync(path), true);
  const other = gdd(root, ["release", "create", "--name", "Other", "--goal", b.goalId]).release_id;
  assert.equal(gdd(root, ["release", "cancel", "--release", other]).ok, true);
  assert.equal(existsSync(paths[0]), false);
  assert.equal(existsSync(paths[1]), true);
  assert.equal(existsSync(paths[2]), true);
});

// verifies: B-70f2f880
test("release cleanup preserves runs when goal or release coverage cannot be read", t => {
  const root = workspace(t);
  const a = startGoal(root, "owner");
  const b = startGoal(root, "other");
  const rel = gdd(root, ["release", "create", "--name", "Retention", "--goal", a.goalId]).release_id;
  const path = retainedRun(root, [a.goalId], "RUN-20261002T120000Z-aaaaaaaa");
  const release = JSON.parse(releaseText(root, rel));
  const graphPath = join(root, ".gdd/goals", b.goalId, "graph.json");
  const before = readFileSync(graphPath);
  writeFileSync(graphPath, "unrecognized graph");
  assert.deepEqual(coveredTargetedRuns(root, processRoot, release), []);
  writeFileSync(graphPath, before);
  const releasePath = join(root, ".gdd/releases", `${rel}.json`);
  writeFileSync(releasePath, JSON.stringify({ id: rel, goal_ids: [a.goalId], status: "unknown" }));
  assert.deepEqual(coveredTargetedRuns(root, processRoot, release), []);
  assert.equal(existsSync(path), true);
});

// verifies: B-70f2f880
test("release cleanup refuses unreadable deletion bytes without changing the release or events", t => {
  const root = workspace(t);
  const a = startGoal(root, "owner");
  const rel = gdd(root, ["release", "create", "--name", "Retention", "--goal", a.goalId]).release_id;
  const path = retainedRun(root, [a.goalId], "RUN-20261002T120000Z-aaaaaaaa");
  const log = path.replace(/\.json$/, ".log");
  rmSync(log);
  mkdirSync(log);
  const before = releaseText(root, rel);
  const events = eventLines(root, a.goalId);
  assert.equal(gdd(root, ["release", "cancel", "--release", rel]).code, "unreadable_state");
  assert.equal(releaseText(root, rel), before);
  assert.deepEqual(eventLines(root, a.goalId), events);
  assert.equal(existsSync(path), true);
});

function threeGoalRelease(t) {
  const root = workspace(t);
  const [a, b, c] = ["alpha", "beta", "gamma"].map((slug) => startGoal(root, slug));
  const created = gdd(root, ["release", "create", "--name", "Ordered release", "--goal", a.goalId, "--goal", b.goalId, "--goal", c.goalId]);
  assert.equal(created.ok, true, JSON.stringify(created));
  return { root, a, b, c, rel: created.release_id };
}

// verifies: B-0771809e
test("release order writes the edge to the release and one release.ordered event to the waiting goal's stream alone", (t) => {
  const { root, a, b, c, rel } = threeGoalRelease(t);
  const before = { a: eventLines(root, a.goalId).length, b: eventLines(root, b.goalId).length, c: eventLines(root, c.goalId).length };
  const ordered = gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId]);
  assert.equal(ordered.ok, true, JSON.stringify(ordered));
  const record = JSON.parse(releaseText(root, rel));
  assert.deepEqual(record.order, [{ goal: b.goalId, after: a.goalId, recorded_by: "tester", recorded_at: "2026-10-02T12:00:00Z" }]);
  assert.deepEqual(validateAgainst(processRoot, "release.schema.json", record, "release"), []);
  assert.equal(eventLines(root, b.goalId).length, before.b + 1);
  assert.equal(JSON.parse(eventLines(root, b.goalId).at(-1)).type, "release.ordered");
  assert.deepEqual(JSON.parse(eventLines(root, b.goalId).at(-1)).payload, { release_id: rel, goal: b.goalId, after: a.goalId, removed: false, order: record.order });
  assert.equal(eventLines(root, a.goalId).length, before.a);
  assert.equal(eventLines(root, c.goalId).length, before.c);
});

// verifies: B-0771809e
test("release order refuses a cycle with the shortest path that closes it, and writes nothing", (t) => {
  const { root, a, b, c, rel } = threeGoalRelease(t);
  gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId]);
  const text = releaseText(root, rel);
  const two = gdd(root, ["release", "order", "--release", rel, "--goal", a.goalId, "--after", b.goalId]);
  assert.equal(two.code, "release_order_cycle");
  assert.deepEqual(two.details.cycle, [b.goalId, a.goalId, b.goalId]);
  assert.equal(releaseText(root, rel), text);
  gdd(root, ["release", "order", "--release", rel, "--goal", c.goalId, "--after", b.goalId]);
  const three = gdd(root, ["release", "order", "--release", rel, "--goal", a.goalId, "--after", c.goalId]);
  assert.equal(three.code, "release_order_cycle");
  assert.deepEqual(three.details.cycle, [c.goalId, b.goalId, a.goalId, c.goalId]);
});

// verifies: B-0771809e
test("release order refuses a non-member, self-order, a repeat, an absent removal and a finished release", (t) => {
  const { root, a, b, rel } = threeGoalRelease(t);
  const outsider = startGoal(root, "outsider");
  assert.equal(gdd(root, ["release", "order", "--release", rel, "--goal", outsider.goalId, "--after", a.goalId]).code, "not_a_member");
  assert.equal(gdd(root, ["release", "order", "--release", rel, "--goal", a.goalId, "--after", outsider.goalId]).code, "not_a_member");
  assert.equal(gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", b.goalId]).code, "invalid_value");
  assert.equal(gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId, "--remove"]).code, "no_such_order");
  gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId]);
  assert.equal(gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId]).code, "already_ordered");
  assert.equal(gdd(root, ["release", "order", "--release", rel]).code, "missing_argument");
  // --remove takes no value; one given is refused, not read as a removal.
  assert.equal(gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId, "--remove", "yes"]).code, "invalid_value");
  assert.equal(gdd(root, ["release", "cancel", "--release", rel]).ok, true);
  assert.equal(gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId, "--remove"]).code, "release_finished");
});

// verifies: B-0771809e
test("--remove restores the release record byte for byte", (t) => {
  const { root, a, b, c, rel } = threeGoalRelease(t);
  const original = releaseText(root, rel);
  gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId]);
  gdd(root, ["release", "order", "--release", rel, "--goal", c.goalId, "--after", a.goalId]);
  const withOne = JSON.parse(releaseText(root, rel)).order.length;
  assert.equal(withOne, 2);
  gdd(root, ["release", "order", "--release", rel, "--goal", c.goalId, "--after", a.goalId, "--remove"]);
  const removed = gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId, "--remove"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(releaseText(root, rel), original);
  assert.equal(JSON.parse(eventLines(root, b.goalId).at(-1)).payload.removed, true);
});

// verifies: B-0771809e, B-8d4fc5be
test("a release without order validates and verifies as before", (t) => {
  const { root, rel } = threeGoalRelease(t);
  const record = JSON.parse(releaseText(root, rel));
  assert.equal("order" in record, false);
  assert.deepEqual(validateAgainst(processRoot, "release.schema.json", record, "release"), []);
  // An order element with an unknown key, or an empty order array, is refused by the schema.
  assert.notDeepEqual(validateAgainst(processRoot, "release.schema.json", { ...record, order: [] }, "release"), []);
  assert.notDeepEqual(validateAgainst(processRoot, "release.schema.json", { ...record, order: [{ goal: record.goal_ids[1], after: record.goal_ids[0], recorded_by: "x", recorded_at: "2026-10-02T12:00:00Z", extra: 1 }] }, "release"), []);
  const verified = gdd(root, ["release", "verify", "--release", rel]);
  assert.notEqual(verified.code, "schema_violation", JSON.stringify(verified));
});

// verifies: B-01638939
test("ro-run states the startable, queued and held rule, worktrees after predecessors merge, topological merges and the hold decision's three options", () => {
  const text = readFileSync(join(processRoot, "interfaces", "commands", "ro-run.md"), "utf8");
  for (const phrase of [
    "**Startable** when every A ∈ pred(B) is `satisfied` or `accepted` **and has been merged**",
    "**Held** when any A ∈ pred(B), transitively,",
    "**Queued** otherwise",
    "a successor's worktree is created only after its predecessors merge",
    "in a topological order of `order` with ties broken by `goal_ids` position",
    '--option "wait: keep B held until A is satisfied or accepted"',
    '--option "reorder: release order --release R --goal B --after A --remove, then B is re-scheduled"',
    '--option "drop: goal cancel --goal B --approved-by <person>"',
  ]) assert.ok(text.includes(phrase), phrase);
});

// verifies: B-306e825c
test("gdd queue never selects a member ordered after an unfinished goal, and selects it once that goal is satisfied", (t) => {
  const { root, a, b, c, rel } = threeGoalRelease(t);
  gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId]);
  gdd(root, ["goal", "pause", "--goal", c.goalId, "--reason", "keep the fixture queue small"]);
  const held = gdd(root, ["queue"]);
  assert.equal(held.ok, true, JSON.stringify(held));
  assert.notEqual(held.selected?.id, b.goalId);
  assert.deepEqual(held.exclusions.find((row) => row.id === b.goalId), { id: b.goalId, reason: "ordered_after", after: [a.goalId] });
  satisfy(root, a);
  const free = gdd(root, ["queue"]);
  assert.equal(free.exclusions.some((row) => row.id === b.goalId), false, JSON.stringify(free.exclusions));
  assert.equal(free.selected?.id, b.goalId, JSON.stringify(free));
});

// verifies: B-306e825c, B-0771809e
test("a release record whose order is malformed makes its members unreadable to queue and is refused by release order", (t) => {
  const { root, a, b, c, rel } = threeGoalRelease(t);
  gdd(root, ["goal", "pause", "--goal", c.goalId, "--reason", "keep the fixture queue small"]);
  const path = join(root, ".gdd", "releases", `${rel}.json`);
  const record = JSON.parse(releaseText(root, rel));
  for (const order of [null, "B after A", [{ goal: b.goalId }], [{ goal: b.goalId, after: a.goalId, recorded_by: "x", recorded_at: "2026-10-02T12:00:00Z", extra: true }], []]) {
    writeFileSync(path, JSON.stringify({ ...record, order }, null, 2));
    const queue = gdd(root, ["queue"]);
    assert.equal(queue.incomplete, true, JSON.stringify({ order, queue }));
    for (const member of [a.goalId, b.goalId]) {
      assert.deepEqual(queue.exclusions.find((row) => row.id === member), { id: member, reason: "unreadable" }, JSON.stringify({ order, exclusions: queue.exclusions }));
    }
    const before = releaseText(root, rel);
    const refused = gdd(root, ["release", "order", "--release", rel, "--goal", c.goalId, "--after", a.goalId]);
    assert.equal(refused.code, "schema_violation", JSON.stringify({ order, refused }));
    assert.equal(releaseText(root, rel), before);
  }
});

// verifies: B-306e825c
test("a release file that does not parse leaves every goal's ordering unknown, so queue selects none of them", (t) => {
  const { root, a, b, rel } = threeGoalRelease(t);
  gdd(root, ["release", "order", "--release", rel, "--goal", b.goalId, "--after", a.goalId]);
  writeFileSync(join(root, ".gdd", "releases", `${rel}.json`), "<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> main\n");
  const queue = gdd(root, ["queue"]);
  assert.equal(queue.incomplete, true);
  assert.equal(queue.selected, null, JSON.stringify(queue.selected));
  for (const member of [a.goalId, b.goalId]) {
    assert.deepEqual(queue.exclusions.find((row) => row.id === member), { id: member, reason: "unreadable" });
  }
});
