// Process designer: Rodney Willis
// `goal close` and `work done` judge the paths the goal's own commits changed
// (base_commit..HEAD), not only the paths a command was told about, and refuse
// `changed_set_underivable` when that range cannot be read.
import { fixtureDir } from "./fixture-temp.mjs";
import { createFakeGit } from "./fakegit-fixture.mjs";
import { removeGitObject } from "../test-support/git-object-fixture.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here records its own, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function write(workspace, path, text) {
  const absolute = join(workspace, path);
  mkdirSync(join(absolute, ".."), { recursive: true });
  writeFileSync(absolute, text);
}

function commit(workspace, message) {
  execFileSync("git", ["-C", workspace, "add", "-A"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message]);
  return execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function gdd(workspace, args, env = process.env) {
  preTargetedCloseFixture(workspace, args);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", "2026-11-10T12:00:00Z", ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", env });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/** The goal's canonical records, to show a refusal wrote nothing. */
function goalRecords(workspace, goalId) {
  return ["graph.json", "goal.json", "events.jsonl", "goal.md"]
    .map((name) => readFileSync(join(workspace, ".gdd/goals", goalId, name), "utf8"));
}

/**
 * A repository with two anchored source files, each governed by its own
 * behavior, and an active goal started over them whose criterion already has
 * passing evidence. `src/a.mjs` changes in a commit after the goal starts; no
 * command is ever told about it.
 */
function fixture(prefix, slug) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction alpha() { return 1; }\n");
  write(workspace, "src/b.mjs", "// governs: none\nfunction beta() { return 1; }\n");
  const committed = gdd(workspace, ["behavior", "capture", "--statement", "alpha returns a fixed value.", "--applies-to", "src/a.mjs"]);
  assert.equal(committed.ok, true, JSON.stringify(committed));
  const named = gdd(workspace, ["behavior", "capture", "--statement", "beta returns a fixed value.", "--applies-to", "src/b.mjs"]);
  assert.equal(named.ok, true, JSON.stringify(named));
  write(workspace, "src/a.mjs", `// governs: ${committed.behavior_id}\nfunction alpha() { return 1; }\n`);
  write(workspace, "src/b.mjs", `// governs: ${named.behavior_id}\nfunction beta() { return 1; }\n`);
  const base = commit(workspace, "init source");

  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour for a --from-defect root (${slug}).`,
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect; resolved before close"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    "--input-form", "none|derived changed set fixtures read no outside input",
    "--from-defect", defectRoot.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  assert.equal(JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8")).base_commit, base);
  gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  gdd(workspace, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  return { workspace, goalId, base, defectRoot, committed, named };
}

/** Commits a change to `src/a.mjs` that no command names. */
function commitUnnamedChange(workspace, behaviorId) {
  write(workspace, "src/a.mjs", `// governs: ${behaviorId}\nfunction alpha() { return 2; }\n`);
  return commit(workspace, "change alpha, unnamed");
}

/** Resolves the root and certifies at the current HEAD, so close reaches its behavior gates. */
function readyToClose(workspace, goalId, defectRoot) {
  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
}

const WORK_DONE = ["work", "done", "--node", "WORK-0001", "--satisfies", "SC-0001",
  "--claim", "fixture work delivering the criterion this test asserts on"];

// verifies: B-86942264, B-7d152660, B-fe63d168
test("work done asks about a behavior on a path the goal committed but no command named, and writes nothing", () => {
  const { workspace, goalId, committed } = fixture("gdd-derived-wd-", "derived-work-done");
  commitUnnamedChange(workspace, committed.behavior_id);
  const before = goalRecords(workspace, goalId);

  // No --changed at all: the committed path alone is the changed set.
  const bare = gdd(workspace, [...WORK_DONE, "--goal", goalId]);
  assert.equal(bare.ok, false, JSON.stringify(bare));
  assert.equal(bare.code, "behavior_overlap_unaddressed", JSON.stringify(bare));
  assert.deepEqual(bare.details.unaddressed.map((row) => row.behavior_id), [committed.behavior_id]);

  // Naming a different path does not narrow the set to that path.
  const other = gdd(workspace, [...WORK_DONE, "--goal", goalId, "--changed", "src/b.mjs"]);
  assert.equal(other.ok, false, JSON.stringify(other));
  assert.equal(other.code, "behavior_overlap_unaddressed", JSON.stringify(other));
  assert.deepEqual(other.details.unaddressed.map((row) => row.behavior_id), [committed.behavior_id], JSON.stringify(other));
  assert.deepEqual(other.details.changed, ["src/a.mjs", "src/b.mjs"]);

  assert.deepEqual(goalRecords(workspace, goalId), before, "a refused work done changed the goal's records");

  // A waiver for the committed path's behavior is the remedy, and then it records.
  const waived = gdd(workspace, [...WORK_DONE, "--goal", goalId,
    "--unaffected", `${committed.behavior_id}|the fixture change keeps alpha's fixed return`,
    "--statement-read", `${committed.behavior_id}|alpha still returns a fixed value after the fixture change`]);
  assert.equal(waived.ok, true, JSON.stringify(waived));
});

// verifies: B-86942264, B-7d152660, B-fe63d168
test("work done asks whether a behavior lost its anchor on a path the goal committed but no command named, and writes nothing", () => {
  const { workspace, goalId, committed } = fixture("gdd-derived-lost-", "derived-subject-lost");
  // The commit drops alpha's anchor; no other file anchors it.
  write(workspace, "src/a.mjs", "// governs: none\nfunction alpha() { return 2; }\n");
  commit(workspace, "drop alpha's anchor, unnamed");
  const before = goalRecords(workspace, goalId);

  for (const extra of [[], ["--changed", "src/b.mjs"]]) {
    const refused = gdd(workspace, [...WORK_DONE, "--goal", goalId, ...extra]);
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.code, "behavior_subject_lost", JSON.stringify(refused));
    assert.deepEqual(refused.details.behaviors.map((row) => [row.behavior_id, row.lost_from]),
      [[committed.behavior_id, ["src/a.mjs"]]], JSON.stringify(refused));
  }
  assert.deepEqual(goalRecords(workspace, goalId), before, "a refused work done changed the goal's records");
});

// verifies: B-86942264, B-7d152660, B-fe63d168
test("work done asks about plan divergence when the goal's only change is a committed path no command named, and writes nothing", () => {
  const workspace = fixtureDir("gdd-derived-divergence-");
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  gdd(workspace, ["init"]);
  const created = gdd(workspace, ["plan", "new", "--name", "derived divergence", "--concept", "A thing worth working out first."]);
  assert.equal(created.ok, true, JSON.stringify(created));
  const draft = (heading, body) => {
    const path = join(workspace, created.plan);
    writeFileSync(path, readFileSync(path, "utf8").replace(
      new RegExp(`## ${heading}\\n\\n_Not drafted yet[\\s\\S]*?(?=\\n## |$)`), `## ${heading}\n\n${body}\n`));
  };
  draft("Workflows", "An operator runs the export and sees the rows.");
  assert.equal(gdd(workspace, ["plan", "specify", "--plan", created.plan]).ok, true);
  // The plan forecasts no new behavior.
  draft("Specifications", "One row per record, ordered by id.\n\n### Behavior delta\n\n**Establish** — _None._\n");
  commit(workspace, "plan");
  const converted = gdd(workspace, ["plan", "to-goal", "--plan", created.plan,
    "--input-form", "none|derived changed set fixtures read no outside input",
    "--outcome", "The export is one row per record and observably so",
    "--success", "the exporter writes one row per record"]);
  assert.equal(converted.ok, true, JSON.stringify(converted));
  const goalId = converted.goal_id;
  assert.ok(JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8")).base_commit);
  gdd(workspace, ["work", "add", "--goal", goalId, "--title", "build it"]);
  gdd(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);

  // An unforecast behavior, anchored in a file only a commit carries.
  write(workspace, "src/c.mjs", "// governs: none\nfunction importer() { return 1; }\n");
  const surprise = gdd(workspace, ["behavior", "capture", "--statement", "The importer rejects a row with no id.",
    "--applies-to", "src/c.mjs", "--goal", goalId]);
  assert.equal(surprise.ok, true, JSON.stringify(surprise));
  write(workspace, "src/c.mjs", `// governs: ${surprise.behavior_id}\nfunction importer() { return 1; }\n`);
  commit(workspace, "add the importer, unnamed");
  const before = goalRecords(workspace, goalId);

  const refused = gdd(workspace, [...WORK_DONE, "--goal", goalId]);
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(refused.code, "plan_divergence_unstated", JSON.stringify(refused));
  assert.deepEqual(refused.details.unforecast_established, [surprise.behavior_id], JSON.stringify(refused));
  assert.deepEqual(goalRecords(workspace, goalId), before, "a refused work done changed the goal's records");
});

// verifies: B-86942264
test("goal close refuses an unaddressed behavior on a derived-only path and leaves the goal active", () => {
  const { workspace, goalId, defectRoot, committed, named } = fixture("gdd-derived-close-", "derived-close");
  // Done before the commit, so work done has nothing committed to ask about.
  const done = gdd(workspace, [...WORK_DONE, "--goal", goalId]);
  assert.equal(done.ok, true, JSON.stringify(done));
  commitUnnamedChange(workspace, committed.behavior_id);
  readyToClose(workspace, goalId, defectRoot);

  for (const args of [["--dry-run"], []]) {
    const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/b.mjs",
      "--unaffected", `${named.behavior_id}|beta is untouched by this fixture goal`, ...args]);
    assert.equal(blocked.ok, false, JSON.stringify(blocked));
    assert.equal(blocked.code, "behavior_overlap_unaddressed", JSON.stringify(blocked));
    assert.deepEqual(blocked.details.unaddressed.map((row) => row.behavior_id), [committed.behavior_id], JSON.stringify(blocked));
  }
  assert.equal(JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8")).status, "active");
});

// verifies: B-86942264
test("an unreadable goal range refuses changed_set_underivable naming the range at work done and goal close", () => {
  const { workspace, goalId, base, defectRoot, committed } = fixture("gdd-derived-unreadable-", "derived-unreadable");
  const first = gdd(workspace, [...WORK_DONE, "--goal", goalId]);
  assert.equal(first.ok, true, JSON.stringify(first));
  commitUnnamedChange(workspace, committed.behavior_id);
  readyToClose(workspace, goalId, defectRoot);
  // The base commit object is gone, so git cannot diff the goal's range.
  removeGitObject(workspace, base);

  const closed = gdd(workspace, ["goal", "close", "--goal", goalId]);
  assert.equal(closed.ok, false, JSON.stringify(closed));
  assert.equal(closed.code, "changed_set_underivable", JSON.stringify(closed));
  assert.equal(closed.details.range, `${base}..HEAD`);
  assert.equal(closed.details.base_commit, base);
  assert.match(closed.message, new RegExp(`${base}\\.\\.HEAD`));
  assert.equal(JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8")).status, "active");

  gdd(workspace, ["work", "add", "--goal", goalId, "--title", "more of it"]);
  gdd(workspace, ["work", "start", "--goal", goalId, "--node", "WORK-0002"]);
  const before = goalRecords(workspace, goalId);
  const done = gdd(workspace, [...WORK_DONE.map((arg) => (arg === "WORK-0001" ? "WORK-0002" : arg)), "--goal", goalId]);
  assert.equal(done.ok, false, JSON.stringify(done));
  assert.equal(done.code, "changed_set_underivable", JSON.stringify(done));
  assert.equal(done.details.range, `${base}..HEAD`);
  assert.equal(done.details.base_commit, base);
  assert.deepEqual(goalRecords(workspace, goalId), before, "a refused work done changed the goal's records");
});

/** A `git` look-alike ahead of the real one on PATH, for a spawned controller. */
function fakeGitEnv(script) {
  return createFakeGit(script, { prefix: "gdd-derived-fakegit-" }).env;
}

// Legal filenames a person may not record as a changed path, but that git
// lists for a range: glob characters, a backslash, a zero-width joiner and a
// non-breaking space (Windows NTFS forbids '*', '?', and '\\' in filenames).
const ODD_NAMES = process.platform === "win32"
  ? ["src/zw‍j.mjs", "src/nb sp.mjs"]
  : ["src/we?ird*.mjs", "src/back\\slash.mjs", "src/zw‍j.mjs", "src/nb sp.mjs"];

// verifies: B-86942264
test("a committed file whose legal name is not a recordable path is derived as itself, so work done records and goal close judges it", () => {
  const { workspace, goalId, defectRoot, committed } = fixture("gdd-derived-oddname-", "derived-odd-names");
  for (const name of ODD_NAMES) write(workspace, name, "// governs: none\nconst odd = 1;\n");
  commitUnnamedChange(workspace, committed.behavior_id);

  const bare = gdd(workspace, [...WORK_DONE, "--goal", goalId]);
  assert.equal(bare.ok, false, JSON.stringify(bare));
  assert.equal(bare.code, "behavior_overlap_unaddressed", JSON.stringify(bare));
  assert.deepEqual(bare.details.changed, ["src/a.mjs", ...ODD_NAMES].sort(), JSON.stringify(bare));

  const waived = gdd(workspace, [...WORK_DONE, "--goal", goalId,
    "--unaffected", `${committed.behavior_id}|the fixture change keeps alpha's fixed return`,
    "--statement-read", `${committed.behavior_id}|alpha still returns a fixed value after the fixture change`]);
  assert.equal(waived.ok, true, JSON.stringify(waived));
  readyToClose(workspace, goalId, defectRoot);
  // Close derives the same set and carries it into its behavior gates; this
  // fixture records no delta, so the delta gate is the one that answers.
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--dry-run",
    "--statement-read", `${committed.behavior_id}|alpha still returns a fixed value, so the statement still describes the declaration`]);
  assert.equal(closed.code, "no_behavior_delta", JSON.stringify(closed));
  assert.deepEqual(closed.details.changed, ["src/a.mjs", ...ODD_NAMES].sort(), JSON.stringify(closed));

  // close-check replays the changed set a close recorded. A close that stored
  // these derived names must not be refused invalid_value for them later: the
  // stored names are judged as themselves, as close judged them.
  const goalFile = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  const eventsPath = join(workspace, ".gdd/goals", goalId, "events.jsonl");
  const recordClose = (changed, message) => {
    const events = readFileSync(eventsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    writeFileSync(eventsPath, `${readFileSync(eventsPath, "utf8")}${JSON.stringify({
      ...events.at(-1), id: `EVT-${String(events.length + 1).padStart(6, "0")}`, type: "goal.satisfied", operation_id: `op-fixture-${message.length}`,
      payload: { changed },
    })}\n`);
    return commit(workspace, message);
  };
  const tip = recordClose(["src/a.mjs", ...ODD_NAMES].sort(), "record the close");
  const checked = gdd(workspace, ["close-check", "--head", tip, "--branch", goalFile.branch]);
  assert.notEqual(checked.code, "invalid_value", JSON.stringify(checked));
  assert.equal(checked.code, "no_behavior_delta", JSON.stringify(checked));
  assert.deepEqual(checked.details.changed, ["src/a.mjs", ...ODD_NAMES].sort(), JSON.stringify(checked));

  // A recorded entry no close could have stored is not read as a path.
  const forged = recordClose(["../outside.mjs"], "record a close no controller wrote");
  const refused = gdd(workspace, ["close-check", "--head", forged, "--branch", goalFile.branch]);
  assert.equal(refused.code, "invalid_value", JSON.stringify(refused));
  assert.equal(refused.details.path, "../outside.mjs", JSON.stringify(refused));
});

// verifies: B-86942264
test("a git path list holding an entry that is not repository-relative refuses changed_set_underivable and writes nothing", () => {
  const { workspace, goalId, base } = fixture("gdd-derived-badlist-", "derived-bad-list");
  const env = fakeGitEnv(`case "$*" in *"diff --relative --no-renames --name-only -z"*) printf 'src/a.mjs\\000../outside.mjs\\000'; exit 0;; esac`);
  const before = goalRecords(workspace, goalId);
  const done = gdd(workspace, [...WORK_DONE, "--goal", goalId], env);
  assert.equal(done.ok, false, JSON.stringify(done));
  assert.equal(done.code, "changed_set_underivable", JSON.stringify(done));
  assert.equal(done.details.range, `${base}..HEAD`);
  assert.match(done.details.reason, /\.\.\/outside\.mjs/);
  assert.deepEqual(goalRecords(workspace, goalId), before, "a refused work done changed the goal's records");
});
