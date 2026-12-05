// Process designer: Rodney Willis
// Two branches that both amended a behavior a goal preserves leave that goal's
// event history forked: the same event ids hold different events on each side.
// `goal reconcile` puts one side's tail first, renumbers the other after it and
// rebuilds the goal's snapshot, or refuses when only a person can choose.
import { fixtureDir } from "./fixture-temp.mjs";
import { createFakeGit } from "./fakegit-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { goalSnapshotSide, reconcileGoalCore } from "../lib/goal-reconcile.mjs";
import { committedReleasePaths, verifyLanding } from "../lib/releases.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

/** The controller on the fixture, parsed. */
function gdd(root, ...command) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "reconcile-tester", ...command], { encoding: "utf8", env: { ...process.env, GDD_GATES_RUNNING: "1" } });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

function git(root, ...args) {
  return spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
}

function commitAll(root, message) {
  git(root, "add", "-A");
  assert.equal(git(root, "commit", "--quiet", "-m", message).status, 0);
}

/**
 * One active goal preserving two behaviors. `side` amends the first and `main`
 * the second, each appending its own EVT-000002 to the goal; the merge leaves
 * events.jsonl and goal.json conflicted. `sideExtra` runs more on `side` first;
 * `sameBehavior` makes `main` restate the first behavior differently instead.
 */
function merged({ sideExtra = null, sameBehavior = false } = {}) {
  const root = fixtureDir("goal-reconcile-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, "init").ok, true);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.mjs"), "export const a = 1;\n");
  const first = gdd(root, "behavior", "capture", "--statement", "A is one", "--applies-to", "src/a.mjs").behavior_id;
  const second = gdd(root, "behavior", "capture", "--statement", "A is not two", "--applies-to", "src/a.mjs").behavior_id;
  const goal = gdd(root, "goal", "start", "--title", "Merged goal", "--outcome", "It merges", "--success", "It merges", "--legacy-source", "reconcile fixture", "--approved-by", "Test Approver", "--preserves", first, "--preserves", second).goal_id;
  commitAll(root, "base");
  git(root, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(root, "behavior", "amend", "--behavior", first, "--statement", "A is exactly one").ok, true);
  if (sideExtra) sideExtra(root, goal);
  commitAll(root, "side");
  git(root, "checkout", "--quiet", "main");
  assert.equal(gdd(root, "behavior", "amend", "--behavior", sameBehavior ? first : second, "--statement", sameBehavior ? "A is one and only one" : "A is never two").ok, true);
  commitAll(root, "main");
  git(root, "merge", "--no-commit", "side");
  const dir = join(root, ".gdd/goals", goal);
  return { root, goal, dir, journal: join(dir, "events.jsonl") };
}

const reconcile = (f, ...extra) => gdd(f.root, "goal", "reconcile", "--goal", f.goal, ...extra);
const events = (f) => readFileSync(f.journal, "utf8").trim().split("\n").map((line) => JSON.parse(line));
const files = (f) => ["events.jsonl", "goal.json", "graph.json", "goal.md"].map((name) => readFileSync(join(f.dir, name), "utf8"));

// verifies: B-930548bf
test("a forked goal history is rebuilt: the selected side keeps its ids, the other is renumbered after it, and the snapshot carries both", () => {
  const f = merged();
  assert.match(readFileSync(f.journal, "utf8"), /^<<<<<<< /m);
  const ours = JSON.parse(git(f.root, "show", `HEAD:.gdd/goals/${f.goal}/events.jsonl`).stdout.trim().split("\n").at(-1));
  const theirs = JSON.parse(git(f.root, "show", `MERGE_HEAD:.gdd/goals/${f.goal}/events.jsonl`).stdout.trim().split("\n").at(-1));
  assert.equal(ours.id, theirs.id, "the fixture reproduces the collision");
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.applied, true);
  for (const text of files(f)) assert.doesNotMatch(text, /^(<{7} .*|={7}|>{7} .*)$/m);
  const stream = events(f);
  assert.deepEqual(stream.map((event) => event.id), ["EVT-000001", "EVT-000002", "EVT-000003", "EVT-000004"]);
  assert.equal(stream[1].operation_id, ours.operation_id, "the selected side keeps its id");
  assert.deepEqual({ ...stream[2], id: null }, { ...theirs, id: null }, "the other side's event is kept whole under a new id");
  const recorded = stream[3];
  assert.equal(recorded.type, "goal.reconciled");
  assert.deepEqual(recorded.payload.renumbered, [{ side: "theirs", from: theirs.id, to: "EVT-000003", operation_id: theirs.operation_id }]);
  assert.deepEqual(recorded.payload.kept.map((row) => row.id), ["EVT-000002", "EVT-000003"]);
  assert.deepEqual(recorded.payload.dropped, []);
  assert.deepEqual(result.event, recorded);
  const goal = JSON.parse(files(f)[1]);
  assert.deepEqual(goal.constraints.map((item) => item.statement), ["A is exactly one", "A is never two"]);
  const graph = JSON.parse(files(f)[2]);
  assert.deepEqual(graph.nodes.filter((node) => node.type === "constraint").map((node) => node.attributes.statement), ["A is exactly one", "A is never two"]);
  assert.match(files(f)[3], /A is exactly one/);
  assert.match(files(f)[3], /A is never two/);
  const status = gdd(f.root, "status", "--goal", f.goal);
  assert.equal(status.ok, true, JSON.stringify(status));
  const again = reconcile(f, "--select-from", "ours");
  assert.equal(again.ok, true);
  assert.equal(again.replayed, true);
  assert.equal(events(f).length, 4, "a rerun writes no second event");
  git(f.root, "add", "-A");
  assert.equal(git(f.root, "commit", "--quiet", "-m", "merge").status, 0);
});

// verifies: B-930548bf
test("selecting the other side by its merge label puts that side first", () => {
  const f = merged();
  const result = reconcile(f, "--select-from", "side");
  assert.equal(result.ok, true, JSON.stringify(result));
  const stream = events(f);
  assert.equal(stream[1].payload.behavior_id, JSON.parse(git(f.root, "show", `MERGE_HEAD:.gdd/goals/${f.goal}/events.jsonl`).stdout.trim().split("\n").at(-1)).payload.behavior_id);
  assert.equal(stream.at(-1).payload.selected.side, "theirs");
  assert.deepEqual(JSON.parse(files(f)[1]).constraints.map((item) => item.statement), ["A is exactly one", "A is never two"]);
});

// verifies: B-930548bf
test("colliding ids with no --select-from refuse goal_history_forked naming both tails, and nothing is written", () => {
  const f = merged();
  const before = files(f);
  const result = reconcile(f);
  assert.equal(result.code, "goal_history_forked", JSON.stringify(result));
  assert.deepEqual(result.details.tails.map((tail) => tail.side), ["ours", "theirs"]);
  assert.deepEqual(result.details.tails.map((tail) => tail.events.map((event) => event.id)), [["EVT-000002"], ["EVT-000002"]]);
  assert.deepEqual(result.details.tails.map((tail) => tail.label), ["HEAD", "side"]);
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf
test("a losing side that changed the goal in a way a restatement cannot replay refuses goal_history_forked even with a side selected", () => {
  const f = merged({ sideExtra: (root, goal) => assert.equal(gdd(root, "work", "add", "--goal", goal, "--title", "Side work", "--capability", "implement").ok, true) });
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.code, "goal_history_forked", JSON.stringify(result));
  assert.deepEqual(result.details.unreplayable.map((event) => event.type), ["work.added"]);
  assert.deepEqual(result.details.tails.map((tail) => tail.side), ["ours", "theirs"]);
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf
test("two sides sharing no common prefix refuse goal_history_forked", () => {
  const f = merged();
  const lines = readFileSync(f.journal, "utf8").split("\n");
  const first = JSON.parse(lines[0]);
  writeFileSync(f.journal, ["<<<<<<< HEAD", lines[0], "=======", JSON.stringify({ ...first, operation_id: "op-elsewhere-000000" }), ">>>>>>> side", ""].join("\n"));
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.code, "goal_history_forked", JSON.stringify(result));
  assert.equal(result.details.common_prefix, 0);
  assert.deepEqual(result.details.tails.map((tail) => tail.events.length), [1, 1]);
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf
test("an event the other side also recorded is dropped as a duplicate and reported", () => {
  const f = merged();
  const lines = readFileSync(f.journal, "utf8").split(/\r?\n/);
  const at = lines.indexOf("=======");
  const copy = JSON.parse(lines[at - 1]);
  lines.splice(at + 2, 0, JSON.stringify({ ...copy, id: "EVT-000003" }));
  writeFileSync(f.journal, lines.join("\n"));
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.event.payload.dropped, [{ side: "theirs", id: "EVT-000003", type: "goal.amended", operation_id: copy.operation_id, duplicate_of: "EVT-000002" }]);
  assert.deepEqual(events(f).map((event) => event.id), ["EVT-000001", "EVT-000002", "EVT-000003", "EVT-000004"]);
});

// verifies: B-930548bf
test("a line that is neither a conflict marker nor an event refuses goal_journal_malformed naming it, and nothing is written", () => {
  const f = merged();
  writeFileSync(f.journal, readFileSync(f.journal, "utf8").replace("=======", "=======\nnot an event"));
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.code, "goal_journal_malformed", JSON.stringify(result));
  assert.equal(result.details.text, "not an event");
  assert.equal(typeof result.details.line, "number");
  assert.deepEqual(files(f), before);
  writeFileSync(f.journal, readFileSync(f.journal, "utf8").replace("not an event", JSON.stringify({ id: "EVT-1" })));
  assert.equal(reconcile(f, "--select-from", "ours").code, "goal_journal_malformed");
});

// verifies: B-930548bf
test("both sides restating the same constraint differently refuse goal_history_forked naming both statements, and nothing is written", () => {
  const f = merged({ sameBehavior: true });
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.code, "goal_history_forked", JSON.stringify(result));
  assert.deepEqual(result.details.conflicting, [{ constraint_id: "CON-0001", ours: "A is one and only one", theirs: "A is exactly one" }]);
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf
test("an event on the other side reusing an operation id the selected side recorded refuses goal_history_forked as unreplayable", () => {
  const f = merged();
  const lines = readFileSync(f.journal, "utf8").split(/\r?\n/);
  const at = lines.indexOf("=======");
  const ours = JSON.parse(lines[at - 1]);
  const theirs = JSON.parse(lines[at + 1]);
  lines[at + 1] = JSON.stringify({ ...theirs, operation_id: ours.operation_id });
  writeFileSync(f.journal, lines.join("\n"));
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.code, "goal_history_forked", JSON.stringify(result));
  assert.deepEqual(result.details.unreplayable.map((event) => [event.id, event.operation_id]), [[theirs.id, ours.operation_id]]);
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf
test("a goal snapshot git no longer holds as unmerged and that does not parse refuses goal_snapshot_unreadable, and nothing is written", () => {
  const f = merged();
  git(f.root, "add", `.gdd/goals/${f.goal}/goal.json`);
  assert.match(files(f)[1], /^<<<<<<< /m, "the staged goal.json still carries conflict markers");
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.code, "goal_snapshot_unreadable", JSON.stringify(result));
  assert.equal(result.details.path, `.gdd/goals/${f.goal}/goal.json`);
  assert.equal(result.details.side, "ours");
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf
test("a conflict marker out of order refuses goal_journal_malformed naming its line, and nothing is written", () => {
  const f = merged();
  writeFileSync(f.journal, readFileSync(f.journal, "utf8").replace("=======", "=======\n======="));
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.code, "goal_journal_malformed", JSON.stringify(result));
  assert.match(result.message, /out of order/);
  assert.equal(result.details.text, "=======");
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf
test("a diff3 base section is kept in neither history", () => {
  const f = merged();
  const lines = readFileSync(f.journal, "utf8").split(/\r?\n/);
  const at = lines.indexOf("=======");
  const base = { ...JSON.parse(lines[at - 1]), operation_id: "op-base-only-000000" };
  lines.splice(at, 0, "||||||| base", JSON.stringify(base));
  writeFileSync(f.journal, lines.join("\n"));
  const result = reconcile(f, "--select-from", "ours");
  assert.equal(result.ok, true, JSON.stringify(result));
  const stream = events(f);
  assert.deepEqual(stream.map((event) => event.id), ["EVT-000001", "EVT-000002", "EVT-000003", "EVT-000004"]);
  assert.equal(stream.some((event) => event.operation_id === base.operation_id), false, "the base section's event is in neither history");
  assert.deepEqual(result.event.payload.dropped, []);
});

// verifies: B-930548bf
test("an unknown --select-from and an unconflicted history both refuse", () => {
  const f = merged();
  assert.equal(reconcile(f, "--select-from", "nowhere").code, "invalid_value");
  git(f.root, "merge", "--abort");
  assert.equal(reconcile(f).code, "goal_reconcile_not_needed");
});

// verifies: B-930548bf
test("a dry run reports the reconciliation and writes nothing", () => {
  const f = merged();
  const before = files(f);
  const result = reconcile(f, "--select-from", "ours", "--dry-run");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.applied, false);
  assert.equal(result.event.type, "goal.reconciled");
  assert.deepEqual(files(f), before);
});

// verifies: B-2d94f13b
test("conflicted catalog records refuse state_file_conflicted while goal reconcile reports no goal journal conflict", () => {
  const f = merged();
  git(f.root, "merge", "--abort");
  const behaviorId = gdd(f.root, "behavior", "capture", "--statement", "Conflicted behavior record", "--applies-to", "src/a.mjs").behavior_id;
  const behaviorPath = join(f.root, ".gdd", "behaviors", `${behaviorId}.json`);
  writeFileSync(behaviorPath, `<<<<<<< HEAD\n${readFileSync(behaviorPath, "utf8")}\n=======\n{}\n>>>>>>> side\n`);
  const listed = gdd(f.root, "audit", "--anchors");
  assert.equal(listed.ok, false);
  assert.equal(listed.code, "state_file_conflicted");
  assert.equal(reconcile(f).code, "goal_reconcile_not_needed");
});

function gddWithEnv(root, extraEnv, ...command) {
  const env = { ...process.env, GDD_GATES_RUNNING: "1", ...extraEnv };
  if (!Object.hasOwn(extraEnv, "GDD_RUN_SANDBOX")) delete env.GDD_RUN_SANDBOX;
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "reconcile-tester", ...command], { encoding: "utf8", env });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

// verifies: B-930548bf
test("goal reconcile --select-from --approved-by overrides divergent histories, keeps chosen side, drops unselected tail events, and records approved_by and override", () => {
  const f = merged({
    sideExtra: (root, goal) => {
      assert.equal(gdd(root, "work", "add", "--goal", goal, "--title", "Side work", "--capability", "implement").ok, true);
    },
  });
  const oursJournal = git(f.root, "show", `HEAD:.gdd/goals/${f.goal}/events.jsonl`).stdout.trim().split("\n").map((l) => JSON.parse(l));
  const theirsJournal = git(f.root, "show", `MERGE_HEAD:.gdd/goals/${f.goal}/events.jsonl`).stdout.trim().split("\n").map((l) => JSON.parse(l));
  const theirsTail = theirsJournal.slice(1);

  // Without --approved-by, existing goal_history_forked refusal still holds.
  const withoutApprover = reconcile(f, "--select-from", "ours");
  assert.equal(withoutApprover.code, "goal_history_forked", JSON.stringify(withoutApprover));

  // Dry run with --approved-by previews override without writing.
  const beforeDry = files(f);
  const dry = reconcile(f, "--select-from", "ours", "--approved-by", "Rodney Willis", "--dry-run");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.applied, false);
  assert.equal(dry.dry_run, true);
  assert.equal(dry.event.payload.approved_by, "Rodney Willis");
  assert.equal(dry.event.payload.override, true);
  assert.deepEqual(files(f), beforeDry);

  // Real override keeps ours journal and snapshots, drops theirs tail events.
  const applied = reconcile(f, "--select-from", "ours", "--approved-by", "  Rodney Willis  ");
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applied, true);
  for (const text of files(f)) assert.doesNotMatch(text, /^(<{7} .*|={7}|>{7} .*)$/m);

  const stream = events(f);
  assert.equal(stream.length, oursJournal.length + 1);
  assert.deepEqual(stream.slice(0, oursJournal.length), oursJournal);
  const recorded = stream.at(-1);
  assert.equal(recorded.type, "goal.reconciled");
  assert.equal(recorded.payload.approved_by, "Rodney Willis");
  assert.equal(recorded.payload.override, true);
  assert.deepEqual(recorded.payload.renumbered, []);
  assert.deepEqual(recorded.payload.restated, []);
  assert.deepEqual(recorded.payload.kept, oursJournal.slice(1).map((e) => ({ side: "ours", id: e.id, type: e.type, operation_id: e.operation_id })));
  assert.deepEqual(
    recorded.payload.dropped.map((d) => ({ side: d.side, id: d.id, type: d.type, operation_id: d.operation_id })),
    theirsTail.map((e) => ({ side: "theirs", id: e.id, type: e.type, operation_id: e.operation_id })),
  );

  // Rebuilt snapshots come from ours (no Side work from theirs, ours constraint only).
  const goal = JSON.parse(files(f)[1]);
  assert.deepEqual(goal.constraints.map((c) => c.statement), ["A is one", "A is never two"]);
  const graph = JSON.parse(files(f)[2]);
  assert.equal(graph.nodes.some((n) => n.type === "work_item" && n.title === "Side work"), false);
  assert.match(files(f)[3], /A is never two/);
  assert.doesNotMatch(files(f)[3], /Side work/);

  const status = gdd(f.root, "status", "--goal", f.goal);
  assert.equal(status.ok, true, JSON.stringify(status));

  // Replay after override succeeds without writing another event.
  const again = reconcile(f, "--select-from", "ours", "--approved-by", "Rodney Willis");
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.replayed, true);
  assert.equal(events(f).length, stream.length);
});

// verifies: B-930548bf
test("goal reconcile --select-from --approved-by overrides conflicting constraint restatements, zero common prefix, and one-sided graph changes", () => {
  // 1. Conflicting constraint restatements resolved by choosing theirs (via merge label "side").
  const conflicting = merged({ sameBehavior: true });
  assert.equal(reconcile(conflicting, "--select-from", "side").code, "goal_history_forked");
  const resolved = reconcile(conflicting, "--select-from", "side", "--approved-by", "Rodney Willis");
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(resolved.event.payload.approved_by, "Rodney Willis");
  assert.equal(resolved.event.payload.override, true);
  assert.equal(resolved.event.payload.selected.side, "theirs");
  assert.equal(resolved.event.payload.dropped.length, 1);
  assert.equal(resolved.event.payload.dropped[0].side, "ours");
  const goal = JSON.parse(files(conflicting)[1]);
  assert.equal(goal.constraints[0].statement, "A is exactly one");
  assert.match(files(conflicting)[3], /A is exactly one/);
  assert.doesNotMatch(files(conflicting)[3], /A is one and only one/);

  // 2. Zero common prefix (prefix === 0) overridden by human choice.
  const zeroPrefix = merged();
  const lines = readFileSync(zeroPrefix.journal, "utf8").split("\n");
  const first = JSON.parse(lines[0]);
  writeFileSync(zeroPrefix.journal, ["<<<<<<< HEAD", lines[0], "=======", JSON.stringify({ ...first, operation_id: "op-elsewhere-000000" }), ">>>>>>> side", ""].join("\n"));
  assert.equal(reconcile(zeroPrefix, "--select-from", "ours").code, "goal_history_forked");
  const zeroOverride = reconcile(zeroPrefix, "--select-from", "ours", "--approved-by", "Rodney Willis");
  assert.equal(zeroOverride.ok, true, JSON.stringify(zeroOverride));
  assert.equal(zeroOverride.event.payload.override, true);
  assert.equal(zeroOverride.event.payload.common_prefix, 0);
  assert.equal(zeroOverride.event.payload.dropped.length, 1);
  assert.equal(events(zeroPrefix).length, 2);

  // 3. One-sided graph change (ours paused goal, theirs added work item so git auto-merged graph.json to theirs).
  const oneSided = fixtureDir("goal-reconcile-onesided-");
  git(oneSided, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(oneSided, "init").ok, true);
  const g = gdd(oneSided, "goal", "start", "--title", "One sided", "--outcome", "It works", "--success", "It works", "--legacy-source", "one-sided fixture", "--approved-by", "Test Approver").goal_id;
  commitAll(oneSided, "base");
  git(oneSided, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(oneSided, "work", "add", "--goal", g, "--title", "Side only work", "--capability", "implement").ok, true);
  commitAll(oneSided, "side");
  git(oneSided, "checkout", "--quiet", "main");
  assert.equal(gdd(oneSided, "goal", "pause", "--goal", g, "--reason", "Wait for review").ok, true);
  commitAll(oneSided, "main");
  git(oneSided, "merge", "--no-commit", "side");
  // Confirm git auto-merged graph.json without conflict markers while events.jsonl conflicted.
  assert.equal(git(oneSided, "ls-files", "-u", "--", `.gdd/goals/${g}/graph.json`).stdout.trim(), "");
  const pausedOverride = gdd(oneSided, "goal", "reconcile", "--goal", g, "--select-from", "ours", "--approved-by", "Rodney Willis");
  assert.equal(pausedOverride.ok, true, JSON.stringify(pausedOverride));
  const rebuiltGoal = JSON.parse(readFileSync(join(oneSided, `.gdd/goals/${g}/goal.json`), "utf8"));
  const rebuiltGraph = JSON.parse(readFileSync(join(oneSided, `.gdd/goals/${g}/graph.json`), "utf8"));
  assert.equal(rebuiltGoal.status, "paused");
  assert.equal(rebuiltGraph.nodes.some((n) => n.type === "work_item"), false, "dropped side's work item must not leak via auto-merged graph.json");
});

// verifies: B-930548bf
test("goal reconcile --approved-by requires --select-from, non-empty approver, and distinct --actor (Rule 17)", () => {
  const f = merged({
    sideExtra: (root, goal) => assert.equal(gdd(root, "work", "add", "--goal", goal, "--title", "Side work", "--capability", "implement").ok, true),
  });
  const before = files(f);

  // Missing --select-from refuses invalid_value (even on a non-divergent conflict too).
  const missingSelect = reconcile(f, "--approved-by", "Rodney Willis");
  assert.equal(missingSelect.code, "invalid_value", JSON.stringify(missingSelect));
  assert.match(missingSelect.message, /--select-from/);

  const nonDivergent = merged();
  const missingSelectPlain = reconcile(nonDivergent, "--approved-by", "Rodney Willis");
  assert.equal(missingSelectPlain.code, "invalid_value", JSON.stringify(missingSelectPlain));

  // Empty or bare --select-from refuses invalid_value / missing_argument.
  assert.equal(reconcile(f, "--select-from", "", "--approved-by", "Rodney Willis").code, "invalid_value");
  assert.equal(reconcile(f, "--select-from", "--approved-by", "Rodney Willis").code, "missing_argument");

  // Blank or bare --approved-by refuses approval_required (including under --dry-run).
  for (const extra of [["--approved-by"], ["--approved-by", ""], ["--approved-by", "   "], ["--approved-by", "   ", "--dry-run"]]) {
    const blank = reconcile(f, "--select-from", "ours", ...extra);
    assert.equal(blank.code, "approval_required", JSON.stringify({ extra, blank }));
  }

  // Self-approval refuses self_approval_refused (trimmed/case-folded, inside or outside GDD_RUN_SANDBOX, and under --dry-run).
  for (const [actor, approver] of [["reconcile-tester", "reconcile-tester"], ["Alice", "  ALICE "]]) {
    const outside = gddWithEnv(f.root, {}, "goal", "reconcile", "--goal", f.goal, "--select-from", "ours", "--actor", actor, "--approved-by", approver);
    assert.equal(outside.code, "self_approval_refused", JSON.stringify({ actor, approver, outside }));

    const inside = gddWithEnv(f.root, { GDD_RUN_SANDBOX: "workspace-write" }, "goal", "reconcile", "--goal", f.goal, "--select-from", "ours", "--actor", actor, "--approved-by", approver);
    assert.equal(inside.code, "self_approval_refused", JSON.stringify({ actor, approver, inside }));

    const dry = gddWithEnv(f.root, {}, "goal", "reconcile", "--goal", f.goal, "--select-from", "ours", "--actor", actor, "--approved-by", approver, "--dry-run");
    assert.equal(dry.code, "self_approval_refused", JSON.stringify({ actor, approver, dry }));
  }

  // Blank --actor refuses invalid_value cleanly.
  const blankActor = reconcile(f, "--select-from", "ours", "--actor", "   ", "--approved-by", "Rodney Willis");
  assert.equal(blankActor.code, "invalid_value", JSON.stringify(blankActor));

  assert.deepEqual(files(f), before, "refusals write nothing");
});

// verifies: B-930548bf
test("goal reconcile --select-from --approved-by discards dropped branch changes when git cleanly 3-way auto-merges disjoint edits in graph.json", () => {
  // 1. Disjoint work items started on main (WORK-0001) and side (WORK-0002): git 3-way auto-merges graph.json.
  const workDir = fixtureDir("goal-reconcile-3way-work-");
  git(workDir, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(workDir, "init").ok, true);
  const g1 = gdd(workDir, "goal", "start", "--title", "3-way work", "--outcome", "It works", "--success", "It works", "--legacy-source", "3way-work fixture", "--approved-by", "Test Approver").goal_id;
  assert.equal(gdd(workDir, "work", "add", "--goal", g1, "--title", "Work one", "--capability", "implement").ok, true);
  assert.equal(gdd(workDir, "work", "add", "--goal", g1, "--title", "Work two", "--capability", "implement").ok, true);
  commitAll(workDir, "base");
  git(workDir, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(workDir, "work", "start", "--goal", g1, "--node", "WORK-0002").ok, true);
  commitAll(workDir, "side");
  git(workDir, "checkout", "--quiet", "main");
  assert.equal(gdd(workDir, "work", "start", "--goal", g1, "--node", "WORK-0001").ok, true);
  commitAll(workDir, "main");
  git(workDir, "merge", "--no-commit", "side");
  assert.equal(git(workDir, "ls-files", "-u", "--", `.gdd/goals/${g1}/graph.json`).stdout.trim(), "", "git auto-merged graph.json cleanly");
  const workReconciled = gdd(workDir, "goal", "reconcile", "--goal", g1, "--select-from", "ours", "--approved-by", "Rodney Willis");
  assert.equal(workReconciled.ok, true, JSON.stringify(workReconciled));
  const workGraph = JSON.parse(readFileSync(join(workDir, `.gdd/goals/${g1}/graph.json`), "utf8"));
  assert.equal(workGraph.nodes.find((n) => n.id === "WORK-0001").status, "active");
  assert.equal(workGraph.nodes.find((n) => n.id === "WORK-0002").status, "ready", "dropped side's work.started must not leak via 3-way auto-merged graph.json");

  // 2. Disjoint constraint amendments (CON-0001 on side, CON-0002 on main): goal.json conflicts while graph.json 3-way auto-merges.
  const amendDir = fixtureDir("goal-reconcile-3way-amend-");
  git(amendDir, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(amendDir, "init").ok, true);
  mkdirSync(join(amendDir, "src"), { recursive: true });
  writeFileSync(join(amendDir, "src/a.mjs"), "export const a = 1;\n");
  const b1 = gdd(amendDir, "behavior", "capture", "--statement", "A is one", "--applies-to", "src/a.mjs").behavior_id;
  const b2 = gdd(amendDir, "behavior", "capture", "--statement", "A is not two", "--applies-to", "src/a.mjs").behavior_id;
  const g2 = gdd(amendDir, "goal", "start", "--title", "3-way amend", "--outcome", "It works", "--success", "It works", "--legacy-source", "3way-amend fixture", "--approved-by", "Test Approver", "--preserves", b1, "--preserves", b2).goal_id;
  commitAll(amendDir, "base");
  git(amendDir, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(amendDir, "behavior", "amend", "--behavior", b1, "--statement", "A is exactly one").ok, true);
  commitAll(amendDir, "side");
  git(amendDir, "checkout", "--quiet", "main");
  assert.equal(gdd(amendDir, "behavior", "amend", "--behavior", b2, "--statement", "A is never two").ok, true);
  commitAll(amendDir, "main");
  git(amendDir, "merge", "--no-commit", "side");
  assert.equal(git(amendDir, "ls-files", "-u", "--", `.gdd/goals/${g2}/graph.json`).stdout.trim(), "", "git auto-merged graph.json cleanly");
  const amendReconciled = gdd(amendDir, "goal", "reconcile", "--goal", g2, "--select-from", "ours", "--approved-by", "Rodney Willis");
  assert.equal(amendReconciled.ok, true, JSON.stringify(amendReconciled));
  const amendGoal = JSON.parse(readFileSync(join(amendDir, `.gdd/goals/${g2}/goal.json`), "utf8"));
  const amendGraph = JSON.parse(readFileSync(join(amendDir, `.gdd/goals/${g2}/graph.json`), "utf8"));
  assert.equal(amendGoal.constraints.find((c) => c.id === "CON-0001").statement, "A is one");
  assert.equal(amendGraph.nodes.find((n) => n.id === "CON-0001").attributes.statement, "A is one", "graph.json CON-0001 must match goal.json and selected ours side");
  assert.equal(amendGoal.constraints.find((c) => c.id === "CON-0002").statement, "A is never two");
  assert.equal(amendGraph.nodes.find((n) => n.id === "CON-0002").attributes.statement, "A is never two");
});

// verifies: B-930548bf
test("goal reconcile, committedReleasePaths, and verifyLanding handle >20 MiB snapshots without ENOBUFS across unmerged and auto-merged merges", () => {
  const over20MiB = 21 * 1024 * 1024;
  const pad = "x".repeat(over20MiB);

  // Case 1: unmerged >20 MiB graph.json (git ls-files -u hits :2: and :3: stages).
  const unmergedRoot = fixtureDir("goal-reconcile-large-unmerged-");
  git(unmergedRoot, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(unmergedRoot, "init").ok, true);
  mkdirSync(join(unmergedRoot, "src"), { recursive: true });
  writeFileSync(join(unmergedRoot, "src/a.mjs"), "export const a = 1;\n");
  const uFirst = gdd(unmergedRoot, "behavior", "capture", "--statement", "A is one", "--applies-to", "src/a.mjs").behavior_id;
  const uSecond = gdd(unmergedRoot, "behavior", "capture", "--statement", "A is not two", "--applies-to", "src/a.mjs").behavior_id;
  const uGoal = gdd(unmergedRoot, "goal", "start", "--title", "Large unmerged", "--outcome", "It merges", "--success", "It merges", "--legacy-source", "large fixture", "--approved-by", "Test Approver", "--preserves", uFirst, "--preserves", uSecond).goal_id;
  const uGraphPath = join(unmergedRoot, `.gdd/goals/${uGoal}/graph.json`);
  const uGraph = JSON.parse(readFileSync(uGraphPath, "utf8"));
  uGraph.nodes[0].attributes.padding = `base-${pad}`;
  writeFileSync(uGraphPath, JSON.stringify(uGraph, null, 2) + "\n");
  assert.ok(statSync(uGraphPath).size > 20 * 1024 * 1024);
  commitAll(unmergedRoot, "base");

  git(unmergedRoot, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(unmergedRoot, "behavior", "amend", "--behavior", uFirst, "--statement", "A is exactly one").ok, true);
  const sideGraph = JSON.parse(readFileSync(uGraphPath, "utf8"));
  sideGraph.nodes[0].attributes.padding = `side-${pad}`;
  writeFileSync(uGraphPath, JSON.stringify(sideGraph, null, 2) + "\n");
  commitAll(unmergedRoot, "side");

  git(unmergedRoot, "checkout", "--quiet", "main");
  assert.equal(gdd(unmergedRoot, "behavior", "amend", "--behavior", uSecond, "--statement", "A is never two").ok, true);
  const mainGraph = JSON.parse(readFileSync(uGraphPath, "utf8"));
  mainGraph.nodes[0].attributes.padding = `main-${pad}`;
  writeFileSync(uGraphPath, JSON.stringify(mainGraph, null, 2) + "\n");
  commitAll(unmergedRoot, "main");

  git(unmergedRoot, "merge", "--no-commit", "side");
  assert.notEqual(git(unmergedRoot, "ls-files", "-u", "--", `.gdd/goals/${uGoal}/graph.json`).stdout.trim(), "", "graph.json must stay unmerged (>20 MiB stage test)");
  const unmergedRes = gdd(unmergedRoot, "goal", "reconcile", "--goal", uGoal, "--select-from", "ours");
  assert.equal(unmergedRes.ok, true, JSON.stringify(unmergedRes));
  assert.deepEqual(JSON.parse(readFileSync(join(unmergedRoot, `.gdd/goals/${uGoal}/goal.json`), "utf8")).constraints.map((c) => c.statement), ["A is exactly one", "A is never two"]);
  commitAll(unmergedRoot, "merge large unmerged");

  // committedReleasePaths must read the committed >20 MiB graph.json without ENOBUFS.
  assert.deepEqual(committedReleasePaths({ workspace: unmergedRoot }, "HEAD", uGoal), []);

  // verifyLanding must read a committed >20 MiB events witness without ENOBUFS.
  const witness = `{"id":"EVT-999999","summary":"${pad}"}`;
  const witnessPath = `.gdd/goals/${uGoal}/large-witness.jsonl`;
  const landingBranch = `goal/${uGoal.toLowerCase()}`;
  git(unmergedRoot, "checkout", "--quiet", "-b", landingBranch);
  writeFileSync(join(unmergedRoot, witnessPath), witness + "\n");
  commitAll(unmergedRoot, "add >20 MiB landing witness");
  const codeCommit = git(unmergedRoot, "rev-parse", "HEAD").stdout.trim();
  git(unmergedRoot, "checkout", "--quiet", "main");
  assert.equal(git(unmergedRoot, "merge", "--no-ff", "-m", "land witness", landingBranch).status, 0);
  assert.equal(git(unmergedRoot, "branch", "-d", landingBranch).status, 0);
  verifyLanding({ workspace: unmergedRoot }, { branch: landingBranch, integration: "main", witnessPath, witness, codeCommit });

  // Case 2: active merge where >20 MiB graph.json auto-merges cleanly (HEAD vs MERGE_HEAD path).
  const autoRoot = fixtureDir("goal-reconcile-large-automerge-");
  git(autoRoot, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(autoRoot, "init").ok, true);
  mkdirSync(join(autoRoot, "src"), { recursive: true });
  writeFileSync(join(autoRoot, "src/a.mjs"), "export const a = 1;\n");
  const aFirst = gdd(autoRoot, "behavior", "capture", "--statement", "B is one", "--applies-to", "src/a.mjs").behavior_id;
  const aSecond = gdd(autoRoot, "behavior", "capture", "--statement", "B is not two", "--applies-to", "src/a.mjs").behavior_id;
  const aGoal = gdd(autoRoot, "goal", "start", "--title", "Large automerged", "--outcome", "It merges", "--success", "It merges", "--legacy-source", "large automerge fixture", "--approved-by", "Test Approver", "--preserves", aFirst, "--preserves", aSecond).goal_id;
  const aGraphPath = join(autoRoot, `.gdd/goals/${aGoal}/graph.json`);
  const aGraph = JSON.parse(readFileSync(aGraphPath, "utf8"));
  aGraph.nodes[0].attributes.padding = pad;
  writeFileSync(aGraphPath, JSON.stringify(aGraph, null, 2) + "\n");
  commitAll(autoRoot, "base");

  git(autoRoot, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(autoRoot, "behavior", "amend", "--behavior", aFirst, "--statement", "B is exactly one").ok, true);
  commitAll(autoRoot, "side");

  git(autoRoot, "checkout", "--quiet", "main");
  assert.equal(gdd(autoRoot, "behavior", "amend", "--behavior", aSecond, "--statement", "B is never two").ok, true);
  commitAll(autoRoot, "main");

  git(autoRoot, "merge", "--no-commit", "side");
  assert.equal(git(autoRoot, "ls-files", "-u", "--", `.gdd/goals/${aGoal}/graph.json`).stdout.trim(), "", "graph.json must 3-way auto-merge cleanly");
  const autoRes = gdd(autoRoot, "goal", "reconcile", "--goal", aGoal, "--select-from", "ours");
  assert.equal(autoRes.ok, true, JSON.stringify(autoRes));
  assert.deepEqual(JSON.parse(readFileSync(join(autoRoot, `.gdd/goals/${aGoal}/goal.json`), "utf8")).constraints.map((c) => c.statement), ["B is exactly one", "B is never two"]);
});

// verifies: B-930548bf
test("goalSnapshotSide reports the underlying spawn error message when git produces no stderr output", () => {
  const f = merged();
  // Create a clean auto-merged graph.json fixture (unrelated disjoint node modification or clean graph during active merge).
  const autoGraphDir = fixtureDir("goal-reconcile-spawn-autograph-");
  git(autoGraphDir, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(autoGraphDir, "init").ok, true);
  mkdirSync(join(autoGraphDir, "src"), { recursive: true });
  writeFileSync(join(autoGraphDir, "src/a.mjs"), "export const a = 1;\n");
  const first = gdd(autoGraphDir, "behavior", "capture", "--statement", "A is one", "--applies-to", "src/a.mjs").behavior_id;
  const second = gdd(autoGraphDir, "behavior", "capture", "--statement", "A is not two", "--applies-to", "src/a.mjs").behavior_id;
  const agGoal = gdd(autoGraphDir, "goal", "start", "--title", "Spawn error fixture", "--outcome", "It works", "--success", "It works", "--legacy-source", "spawn error fixture", "--approved-by", "Test Approver", "--preserves", first, "--preserves", second).goal_id;
  commitAll(autoGraphDir, "base");
  git(autoGraphDir, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(autoGraphDir, "behavior", "amend", "--behavior", first, "--statement", "A is exactly one").ok, true);
  commitAll(autoGraphDir, "side");
  git(autoGraphDir, "checkout", "--quiet", "main");
  assert.equal(gdd(autoGraphDir, "behavior", "amend", "--behavior", second, "--statement", "A is never two").ok, true);
  commitAll(autoGraphDir, "main");
  git(autoGraphDir, "merge", "--no-commit", "side");
  assert.equal(git(autoGraphDir, "ls-files", "-u", "--", `.gdd/goals/${agGoal}/graph.json`).stdout.trim(), "", "graph.json auto-merged cleanly");

  const prevPath = process.env.PATH;
  const fakeShow = createFakeGit('for arg in "$@"; do\n  if [ "$arg" = "show" ]; then exit 1; fi\ndone', { prefix: "fake-git-show-" });
  const fakeRev = createFakeGit('for arg in "$@"; do\n  if [ "$arg" = "rev-parse" ]; then exit 128; fi\ndone', { prefix: "fake-git-revparse-" });

  try {
    // Case A: ls-files -u spawn ENOENT (PATH="") on both conflicted goal.json and auto-merged graph.json.
    process.env.PATH = "";
    assert.throws(
      () => goalSnapshotSide({ workspace: f.root }, join(f.dir, "goal.json"), "ours"),
      (err) => err?.code === "goal_snapshot_unreadable" && /ENOENT/i.test(err?.details?.error) && !/Unexpected token|JSON/i.test(err?.details?.error),
    );
    assert.throws(
      () => goalSnapshotSide({ workspace: autoGraphDir }, join(autoGraphDir, `.gdd/goals/${agGoal}/graph.json`), "ours"),
      (err) => err?.code === "goal_snapshot_unreadable" && /ENOENT/i.test(err?.details?.error) && !/Unexpected token|JSON/i.test(err?.details?.error),
    );

    // Case B & C: git show exits 1 with empty stderr on unmerged stage (goal.json) and active-merge ref (graph.json).
    process.env.PATH = prevPath;
    const restoreShow = fakeShow.installInProcess();
    try {
      assert.throws(
        () => goalSnapshotSide({ workspace: f.root }, join(f.dir, "goal.json"), "ours"),
        (err) => err?.code === "goal_snapshot_unreadable" && /exited with status 1/i.test(err?.details?.error) && !/Unexpected token|JSON/i.test(err?.details?.error),
      );
      assert.throws(
        () => goalSnapshotSide({ workspace: autoGraphDir }, join(autoGraphDir, `.gdd/goals/${agGoal}/graph.json`), "ours"),
        (err) => err?.code === "goal_snapshot_unreadable" && /exited with status 1/i.test(err?.details?.error) && !/Unexpected token|JSON/i.test(err?.details?.error),
      );
    } finally {
      restoreShow();
    }

    // Case D: git rev-parse MERGE_HEAD exits 128 with empty stderr on auto-merged graph.json.
    const restoreRev = fakeRev.installInProcess();
    try {
      assert.throws(
        () => goalSnapshotSide({ workspace: autoGraphDir }, join(autoGraphDir, `.gdd/goals/${agGoal}/graph.json`), "ours"),
        (err) => err?.code === "goal_snapshot_unreadable" && /exited with status 128/i.test(err?.details?.error) && !/Unexpected token|JSON/i.test(err?.details?.error),
      );
    } finally {
      restoreRev();
    }
  } finally {
    process.env.PATH = prevPath;
  }
});

/**
 * Close (and optionally accept) a goal on `main` after amending `second`, while
 * `side` amends `first`, leaving `events.jsonl` conflicted across branches.
 */
function mergedClosed({ accept = false } = {}) {
  const root = fixtureDir("goal-reconcile-closed-");
  git(root, "init", "--quiet", "--initial-branch=main");
  assert.equal(gdd(root, "init").ok, true);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.mjs"), "export const a = 1;\n");
  const first = gdd(root, "behavior", "capture", "--statement", "A is one", "--applies-to", "src/a.mjs").behavior_id;
  const second = gdd(root, "behavior", "capture", "--statement", "A is not two", "--applies-to", "src/a.mjs").behavior_id;
  const extra = gdd(root, "behavior", "capture", "--statement", "A stays numeric", "--applies-to", "src/a.mjs").behavior_id;
  const goal = gdd(root, "goal", "start", "--title", "Closed merged goal", "--outcome", "It closes", "--success", "A passes", "--legacy-source", "reconcile fixture", "--approved-by", "Test Approver", "--preserves", first, "--preserves", second).goal_id;
  commitAll(root, "base");

  git(root, "checkout", "--quiet", "-b", "side");
  assert.equal(gdd(root, "behavior", "amend", "--behavior", first, "--statement", "A is exactly one").ok, true);
  commitAll(root, "side");

  git(root, "checkout", "--quiet", "main");
  assert.equal(gdd(root, "behavior", "amend", "--behavior", second, "--statement", "A is never two").ok, true);
  const work = gdd(root, "work", "add", "--goal", goal, "--title", "Update A", "--capability", "implement", "--satisfies", "SC-0001");
  assert.equal(work.ok, true, JSON.stringify(work));
  const workId = work.event.payload.node_id;
  assert.equal(gdd(root, "work", "start", "--goal", goal, "--node", workId).ok, true);
  writeFileSync(join(root, "src/a.mjs"), "export const a = 2;\n");
  const done = gdd(root, "work", "done", "--goal", goal, "--node", workId, "--changed", "src/a.mjs", "--claim", "Updated exported constant A cleanly for SC-0001", "--note", "Closed fixture verification note", "--unaffected", `${extra}|A remains a numeric export on a.mjs.`);
  assert.equal(done.ok, true, JSON.stringify(done));
  const cap = gdd(root, "behavior", "capture", "--goal", goal, "--statement", "A exports two after update", "--applies-to", "src/a.mjs");
  assert.equal(cap.ok, true, JSON.stringify(cap));
  writeFileSync(join(root, "src/a.mjs"), `// governs: ${cap.behavior_id}\nexport const a = 2;\n`);
  writeFileSync(join(root, "src/a.test.mjs"), `import test from "node:test";\n// verifies: ${cap.behavior_id}\ntest("a exports two", () => {});\n`);
  assert.equal(gdd(root, "evidence", "record", "--goal", goal, "--subject", "SC-0001", "--subject", "CON-0001", "--subject", "CON-0002", "--kind", "test", "--verdict", "pass", "--summary", "Verified updated A passes").ok, true);
  commitAll(root, "commit src/a.mjs before close");
  const closed = gdd(root, "goal", "close", "--goal", goal, "--changed", "src/a.mjs", "--deviation", "Closed fixture deviation note", "--unaffected", `${extra}|A remains a numeric export on a.mjs.`);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  if (accept) {
    commitAll(root, "commit closed goal before landing");
    const landed = gdd(root, "goal", "land", "--goal", goal);
    assert.equal(landed.ok, true, JSON.stringify(landed));
    const accepted = gdd(root, "goal", "accept", "--goal", goal, "--approved-by", "Test Approver");
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
  }
  commitAll(root, "main");
  git(root, "merge", "--no-commit", "side");
  const dir = join(root, ".gdd/goals", goal);
  return { root, goal, dir, journal: join(dir, "events.jsonl") };
}

// verifies: B-930548bf
test("goal reconcile rebuilds conflicted satisfied and accepted goals without unreadable_state and matches --dry-run", () => {
  for (const accept of [false, true]) {
    const expectedStatus = accept ? "accepted" : "satisfied";
    const f = mergedClosed({ accept });
    assert.match(readFileSync(f.journal, "utf8"), /^<{7} /m);
    const beforeDry = files(f);
    const dry = reconcile(f, "--select-from", "ours", "--dry-run");
    assert.equal(dry.ok, true, JSON.stringify(dry));
    assert.equal(dry.applied, false);
    assert.equal(dry.dry_run, true);
    assert.deepEqual(files(f), beforeDry);

    const applied = reconcile(f, "--select-from", "ours");
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.applied, true);
    for (const text of files(f)) assert.doesNotMatch(text, /^(<{7} .*|={7}|>{7} .*)$/m);

    const stream = events(f);
    const reconciledEvents = stream.filter((event) => event.type === "goal.reconciled");
    assert.equal(reconciledEvents.length, 1);
    assert.equal(stream.at(-1).type, "goal.reconciled");

    const goal = JSON.parse(files(f)[1]);
    assert.equal(goal.status, expectedStatus);
    assert.deepEqual(goal.constraints.map((item) => item.statement), ["A is exactly one", "A is never two"]);
    assert.match(files(f)[3], /A is exactly one/);
    if (!accept) {
      assert.match(files(f)[3], /## Before you accept/);
      assert.match(files(f)[3], /Closed fixture deviation note/);
      assert.equal(files(f)[3].split("Closed fixture deviation note").length - 1, 1);
    }

    const status = gdd(f.root, "status", "--goal", f.goal);
    assert.equal(status.ok, true, JSON.stringify(status));
    assert.equal(status.status, expectedStatus);

    const again = reconcile(f, "--select-from", "ours");
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.replayed, true);
    assert.equal(events(f).length, stream.length);
  }
});

// verifies: B-930548bf
test("reconcileGoalCore writes events.jsonl before writeGoalSnapshot and rolls back all four files on snapshot failure", () => {
  const f = mergedClosed({ accept: false });
  const before = files(f);
  assert.match(before[0], /^<{7} /m);
  let sawCleanJournalDuringRender = false;
  assert.throws(
    () => reconcileGoalCore(
      { workspace: f.root, command: "goal reconcile", actor: "reconcile-tester", now: "2026-12-04T00:00:00Z", dryRun: false, processRoot: fileURLToPath(new URL("../", import.meta.url)) },
      {
        goalId: f.goal,
        selectFrom: "ours",
        operationIdFor: () => "op-rollback-test-0001",
        writeGoalSnapshot: () => {
          const onDisk = readFileSync(f.journal, "utf8");
          assert.doesNotMatch(onDisk, /^<{7} /m);
          const parsed = onDisk.trim().split("\n").map((line) => JSON.parse(line));
          assert.equal(parsed.at(-1).type, "goal.reconciled");
          sawCleanJournalDuringRender = true;
          writeFileSync(join(f.dir, "goal.json"), "{\"partial\":true}\n");
          writeFileSync(join(f.dir, "graph.json"), "{\"partial\":true}\n");
          writeFileSync(join(f.dir, "goal.md"), "# partial\n");
          throw new Error("simulated writeGoalSnapshot failure");
        },
      },
    ),
    /simulated writeGoalSnapshot failure/,
  );
  assert.equal(sawCleanJournalDuringRender, true);
  assert.deepEqual(files(f), before);
});

// verifies: B-930548bf, B-ae66fe4b
test("goal reconcile succeeds on a conflicted satisfied goal when .gdd/sessions/events.jsonl also holds conflict markers", () => {
  const f = mergedClosed({ accept: false });
  mkdirSync(join(f.root, ".gdd/sessions"), { recursive: true });
  writeFileSync(
    join(f.root, ".gdd/sessions/events.jsonl"),
    "<<<<<<< HEAD\n{\"type\":\"session.started\"}\n=======\n{\"type\":\"session.resumed\"}\n>>>>>>> side\n",
  );
  const beforeDry = files(f);
  const dry = reconcile(f, "--select-from", "ours", "--dry-run");
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.applied, false);
  assert.equal(dry.dry_run, true);
  assert.deepEqual(files(f), beforeDry);

  const applied = reconcile(f, "--select-from", "ours");
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applied, true);
  for (const text of files(f)) assert.doesNotMatch(text, /^(<{7} .*|={7}|>{7} .*)$/m);
  const goalJson = JSON.parse(files(f)[1]);
  assert.equal(goalJson.status, "satisfied");
  const goalMd = files(f)[3];
  assert.match(goalMd, /Unreadable checkpoint history: .*\.gdd\/sessions\/events\.jsonl/);
  assert.equal(goalMd.includes(f.root), false, "checkpoint diagnostic in goal.md must stay workspace-relative");
});
