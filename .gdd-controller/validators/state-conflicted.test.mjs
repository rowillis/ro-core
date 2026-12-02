// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { conflictMarkerLine, loadEvents } from "../lib/core.mjs";

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function command(root, args) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--json", ...args], { encoding: "utf8" });
  return { status: result.status, value: JSON.parse(result.stdout) };
}

function workspaceWithGoal(prefix) {
  const root = fixtureDir(prefix);
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  assert.equal(command(root, ["init"]).status, 0);
  const behavior = command(root, ["behavior", "capture", "--statement", "Fixture is broken.", "--applies-to", "src/fixture.mjs", "--defect", "Fix fixture"]).value.behavior_id;
  const goal = command(root, ["goal", "start", "--title", "Fix fixture", "--outcome", "Fixture works", "--success", "Fixture passes", "--input-form", "none|fixture has no external inputs", "--from-defect", behavior]).value.goal_id;
  return { root, goal };
}

// The shape git leaves behind: both sides of a conflicting hunk, fenced.
function conflictContext(root, goal) {
  const path = join(root, ".gdd", "context.json");
  const rest = readFileSync(path, "utf8").split("\n").slice(2).join("\n");
  writeFileSync(path, `{\n<<<<<<< HEAD\n  "active_goal": "${goal}",\n=======\n  "active_goal": null,\n>>>>>>> other-branch\n${rest}`);
}

const READERS = [["status"], ["audit"], ["test", "run"], ["goal", "close"], ["handoff"]];

// verifies: B-382b77b1
test("every reader of a conflicted context.json refuses state_file_conflicted naming the file, the marker's line and the merge", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-conflicted-merge-");
  conflictContext(root, goal);
  writeFileSync(join(root, ".git", "MERGE_HEAD"), `${"0".repeat(40)}\n`);
  for (const args of READERS) {
    const result = command(root, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.value.code, "state_file_conflicted", `${args.join(" ")}: ${JSON.stringify(result.value)}`);
    assert.equal(result.value.details.path, ".gdd/context.json");
    assert.equal(result.value.details.line, 2);
    assert.equal(result.value.details.merge_in_progress, true);
    assert.match(result.value.details.parser_message, /JSON/);
    assert.match(result.value.message, /\.gdd\/context\.json/);
    assert.match(result.value.message, /line 2/);
    assert.match(result.value.message, /merge is in progress/);
    assert.doesNotMatch(result.value.message, /position \d+/);
  }
});

// verifies: B-382b77b1
test("a conflicted context.json with nothing in progress says so and names the operations it looked for", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-conflicted-nomerge-");
  conflictContext(root, goal);
  const result = command(root, ["status"]);
  assert.equal(result.value.code, "state_file_conflicted");
  assert.equal(result.value.details.merge_in_progress, false);
  assert.equal(result.value.details.operation_in_progress, null);
  assert.match(result.value.message, /no merge, rebase, cherry-pick or revert is in progress/);
});

// A conflict is left by a rebase, a cherry-pick or a revert as readily as by a
// merge, and git records each with its own head file. Calling any of them a
// merge, or saying no merge is in progress while one is, sends the person to
// restore a file from one side in the middle of an operation they must finish.
// verifies: B-382b77b1
test("a conflicted state file during a rebase, cherry-pick or revert names that operation, not a merge", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-conflicted-operations-");
  conflictContext(root, goal);
  for (const [head, operation] of [["REBASE_HEAD", "rebase"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]]) {
    const path = join(root, ".git", head);
    writeFileSync(path, `${"0".repeat(40)}\n`);
    const result = command(root, ["status"]);
    assert.equal(result.value.code, "state_file_conflicted", JSON.stringify(result.value));
    assert.equal(result.value.details.operation_in_progress, operation);
    assert.equal(result.value.details.merge_in_progress, false, `${operation} is not a merge`);
    assert.match(result.value.message, new RegExp(`a ${operation.replace("-", "\\-")} is in progress`));
    assert.doesNotMatch(result.value.message, /no merge, rebase/);
    rmSync(path);
  }
  // An interactive rebase stopped on a conflict keeps its state directory and
  // no REBASE_HEAD of its own once the step is resolved.
  mkdirSync(join(root, ".git", "rebase-merge"), { recursive: true });
  const during = command(root, ["status"]);
  assert.equal(during.value.details.operation_in_progress, "rebase");
});

// verifies: B-382b77b1
test("an unreadable .git leaves the conflict refusal in place rather than replacing it with an IO error", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-conflicted-badgit-");
  conflictContext(root, goal);
  rmSync(join(root, ".git"), { recursive: true, force: true });
  writeFileSync(join(root, ".git"), "this is not a gitdir pointer\n");
  const result = command(root, ["status"]);
  assert.equal(result.value.code, "state_file_conflicted", JSON.stringify(result.value));
  assert.equal(result.value.details.operation_in_progress, null);
  assert.equal(result.value.details.merge_in_progress, false);
});

// verifies: B-382b77b1
test("a goal whose events.jsonl holds conflict markers refuses state_file_conflicted on the next write", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-conflicted-events-");
  const path = join(root, ".gdd", "goals", goal, "events.jsonl");
  const [first] = readFileSync(path, "utf8").split("\n");
  writeFileSync(path, `${first}\n<<<<<<< HEAD\n{"id":"EVT-000002"}\n=======\n{"id":"EVT-000002","other":true}\n>>>>>>> other-branch\n`);
  const result = command(root, ["work", "add", "--goal", goal, "--title", "Repair fixture", "--capability", "implement"]);
  assert.equal(result.value.code, "state_file_conflicted", JSON.stringify(result.value));
  assert.equal(result.value.details.path, `.gdd/goals/${goal}/events.jsonl`);
  assert.equal(result.value.details.line, 2);
});

// verifies: B-382b77b1, B-53633a7d
test("a goal whose events.jsonl holds conflict markers makes every reader refuse, not only the next write", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-conflicted-events-read-");
  const path = join(root, ".gdd", "goals", goal, "events.jsonl");
  const [first] = readFileSync(path, "utf8").split("\n");
  writeFileSync(path, `${first}\n<<<<<<< HEAD\n{"id":"EVT-000002"}\n=======\n{"id":"EVT-000002","other":true}\n>>>>>>> other-branch\n`);
  for (const args of [["status", "--goal", goal], ["report", "--goal", goal, "--out", join(root, "report")], ["certify", "brief", "--goal", goal]]) {
    const result = command(root, args);
    assert.equal(result.value.code, "state_file_conflicted", `${args.join(" ")}: ${JSON.stringify(result.value)}`);
    assert.equal(result.value.details.path, `.gdd/goals/${goal}/events.jsonl`);
    assert.equal(result.value.details.line, 2);
  }
  assert.throws(() => loadEvents(path), (error) => error.code === "state_file_conflicted" && error.details.line === 2);
});

// verifies: B-382b77b1, B-87942c6b
test("a session over a goal whose events.jsonl is conflicted refuses state_file_conflicted instead of unknown timing", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-conflicted-session-goal-");
  const started = command(root, ["session", "start", "--approved-by", "Fixture human", "--goal", goal]);
  assert.equal(started.status, 0, JSON.stringify(started.value));
  const path = join(root, ".gdd", "goals", goal, "events.jsonl");
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  writeFileSync(path, `${lines.join("\n")}\n<<<<<<< HEAD\n${lines.at(-1)}\n=======\n${lines.at(-1)}\n>>>>>>> other-branch\n`);
  const result = command(root, ["session", "status", "--session", started.value.session.session_id]);
  assert.equal(result.value.code, "state_file_conflicted", JSON.stringify(result.value));
  assert.equal(result.value.details.path, `.gdd/goals/${goal}/events.jsonl`);
});

// verifies: B-53633a7d
test("loadEvents still reports an unparseable line with no conflict marker as an error, not a refusal", () => {
  const { root, goal } = workspaceWithGoal("gdd-state-malformed-events-");
  const path = join(root, ".gdd", "goals", goal, "events.jsonl");
  const [first] = readFileSync(path, "utf8").split("\n");
  writeFileSync(path, `${first}\n{"id":\n`);
  const loaded = loadEvents(path);
  assert.equal(loaded.events.length, 1);
  assert.deepEqual(loaded.errors.map((error) => error.split(":")[0]), ["event line 2"]);
});

// verifies: B-382b77b1
test("malformed JSON with no conflict marker still refuses unreadable_state with the parser message", () => {
  const { root } = workspaceWithGoal("gdd-state-malformed-");
  writeFileSync(join(root, ".gdd", "context.json"), "{\n  \"active_goal\": \"<<<<<<< not a marker\",\n");
  const result = command(root, ["status"]);
  assert.equal(result.value.code, "unreadable_state");
  assert.match(result.value.message, /JSON/);
});

// verifies: B-382b77b1
test("a conflict marker is recognized only at the start of a line, in the three forms git writes", () => {
  assert.equal(conflictMarkerLine("{\n<<<<<<< HEAD\n"), 2);
  assert.equal(conflictMarkerLine("a\nb\n=======\n"), 3);
  assert.equal(conflictMarkerLine("a\r\n>>>>>>> theirs\r\n"), 2);
  assert.equal(conflictMarkerLine("  <<<<<<< HEAD\n"), null);
  assert.equal(conflictMarkerLine("\"<<<<<<< HEAD\"\n"), null);
  assert.equal(conflictMarkerLine("<<<<<<<<< HEAD\n"), null);
  assert.equal(conflictMarkerLine("========\n"), null);
  assert.equal(conflictMarkerLine("|||||||\n"), null);
  assert.equal(conflictMarkerLine(""), null);
});

// verifies: B-382b77b1, B-87942c6b
test("a conflicted session journal makes session status refuse state_file_conflicted instead of answering ok", () => {
  const { root } = workspaceWithGoal("gdd-state-conflicted-journal-");
  const started = command(root, ["session", "start", "--approved-by", "Fixture human"]);
  assert.equal(started.status, 0, JSON.stringify(started.value));
  const session = started.value.session.session_id;
  const path = join(root, ".gdd", "sessions", "events.jsonl");
  const [first] = readFileSync(path, "utf8").split("\n");
  writeFileSync(path, `<<<<<<< HEAD\n${first}\n=======\n${first}\n>>>>>>> other-branch\n`);
  const result = command(root, ["session", "status", "--session", session]);
  assert.equal(result.status, 1, JSON.stringify(result.value));
  assert.equal(result.value.code, "state_file_conflicted", JSON.stringify(result.value));
  assert.equal(result.value.details.path, ".gdd/sessions/events.jsonl");
  assert.equal(result.value.details.line, 1);
  assert.equal(result.value.details.merge_in_progress, false);
});

// A linked worktree's `.git` is a file naming the git directory git keeps for
// it under the main checkout, which is where that worktree's MERGE_HEAD lives.
// verifies: B-382b77b1
test("a conflicted state file in a linked worktree reads MERGE_HEAD from the git directory its .git file names", () => {
  const main = fixtureDir("gdd-state-conflicted-linked-main-");
  assert.equal(spawnSync("git", ["init", "-q", main]).status, 0);
  assert.equal(spawnSync("git", ["-C", main, "commit", "-q", "--allow-empty", "-m", "base", "--no-gpg-sign"], {
    env: { ...process.env, GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.com", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.com" },
  }).status, 0);
  const linked = fixtureDir("gdd-state-conflicted-linked-");
  assert.equal(spawnSync("git", ["-C", main, "worktree", "add", "-q", "-b", "linked", linked]).status, 0);
  const dotGit = readFileSync(join(linked, ".git"), "utf8");
  assert.match(dotGit, /^gitdir: /m, "the linked worktree's .git is a file, not a directory");
  assert.equal(command(linked, ["init"]).status, 0);
  conflictContext(linked, "GOAL-2026-11-fixture");

  const before = command(linked, ["status"]);
  assert.equal(before.value.code, "state_file_conflicted", JSON.stringify(before.value));
  assert.equal(before.value.details.merge_in_progress, false);

  const gitdir = /^gitdir: (.+)$/m.exec(dotGit)[1].trim();
  writeFileSync(join(resolve(linked, gitdir), "MERGE_HEAD"), `${"0".repeat(40)}\n`);
  const during = command(linked, ["status"]);
  assert.equal(during.value.code, "state_file_conflicted", JSON.stringify(during.value));
  assert.equal(during.value.details.merge_in_progress, true);
  assert.match(during.value.message, /merge is in progress/);
});

// A command that asked about one idea must still answer when a different
// idea's record is conflicted: the refusal belongs to the record the command
// asked for, and the conflicted sibling is reported beside the answer. The
// refusal escaping as the whole command's answer is what broke `--idea` on a
// healthy idea.
// verifies: B-382b77b1, B-f80ac8e0
test("a conflicted idea record is that idea's refusal alone, and a warning naming the conflict for every other idea", () => {
  const root = fixtureDir("gdd-state-conflicted-idea-");
  assert.equal(spawnSync("git", ["init", "-q", root]).status, 0);
  assert.equal(command(root, ["init"]).status, 0);
  const healthy = command(root, ["idea", "capture", "--title", "Healthy idea", "--need", "a need long enough to validate here"]).value.idea_id;
  const broken = command(root, ["idea", "capture", "--title", "Broken idea", "--need", "a need long enough to validate here"]).value.idea_id;
  const brokenPath = join(root, ".gdd", "ideas", broken, "idea.json");
  const record = readFileSync(brokenPath, "utf8");
  writeFileSync(brokenPath, `<<<<<<< HEAD\n${record}=======\n${record}>>>>>>> other-branch\n`);

  const answered = command(root, ["ideas", "--idea", "healthy"]);
  assert.equal(answered.status, 0, JSON.stringify(answered.value));
  assert.equal(answered.value.ok, true);
  assert.deepEqual(answered.value.ideas.map((idea) => idea.idea_id), [healthy]);
  assert.deepEqual(answered.value.warnings.map((warning) => [warning.code, warning.idea_id, warning.cause]),
    [["idea_unreadable", broken, "state_file_conflicted"]]);
  assert.match(answered.value.warnings[0].message, /holds a git conflict marker at line 1/);

  const refused = command(root, ["ideas", "--idea", "broken"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.value.code, "unreadable_state", JSON.stringify(refused.value));
  assert.equal(refused.value.details.idea_id, broken);
  assert.equal(refused.value.details.cause, "state_file_conflicted");
  assert.equal(refused.value.details.line, 1);
  assert.equal(refused.value.details.path, `.gdd/ideas/${broken}/idea.json`);
  assert.match(refused.value.message, /holds a git conflict marker at line 1/);
});
