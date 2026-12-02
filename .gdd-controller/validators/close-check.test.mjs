// Process designer: Rodney Willis
//
// Coverage for `gdd close-check` and the hooks `gdd hooks install` writes: a
// branch whose goal would be refused at close cannot reach main by a
// no-fast-forward merge or a push of main, judged at the branch's own tree.
import { fixtureDir } from "./fixture-temp.mjs";
import { windowsGitBash } from "./fakegit-fixture.mjs";
import { recordChangeDirectly } from "./recorded-change-fixture.mjs";
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parsePatchId } from "../lib/hooks.mjs";

delete process.env.GDD_CERTIFICATION_CONFIG;

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));
const FIXTURE_NONE = ["--input-form", "none|close-check fixtures create goals only to check them"];

function git(root, args, options = {}) {
  return spawnSync("git", ["-C", root, "-c", "user.name=A", "-c", "user.email=a@b.com", ...args], { encoding: "utf8", ...options });
}

function commitAll(root, message) {
  git(root, ["add", "-A"]);
  const committed = git(root, ["commit", "--quiet", "--allow-empty", "-m", message]);
  assert.equal(committed.status, 0, committed.stderr);
  return git(root, ["rev-parse", "HEAD"]).stdout.trim();
}

function gdd(root, args, { env = process.env } = {}) {
  const result = spawnSync(process.execPath, [controller, "--workspace", root, "--actor", "tester", "--now", "2026-10-24T12:00:00Z", ...args],
    { encoding: "utf8", env });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return { ...JSON.parse(result.stdout), status: result.status };
}

function write(root, path, text) {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A repository on main with GDD initialised and one behavior over docs/audit-log.md. */
function repository() {
  const root = fixtureDir("gdd-close-check-");
  execFileSync("git", ["-C", root, "init", "--quiet", "--initial-branch=main"]);
  gdd(root, ["init"]);
  const behavior = gdd(root, ["behavior", "capture", "--statement", "The audit log records the client IP of every rejected request.",
    "--applies-to", "docs/audit-log.md"]).behavior_id;
  write(root, "docs/audit-log.md", "The audit log.\n");
  commitAll(root, "baseline");
  return { root, behavior };
}

/** A goal on its own branch that changed `path`; over docs/audit-log.md it disposed of nothing, so its close would refuse. */
function goalBranch(root, { path = "docs/audit-log.md", title = "Change the audit log", establishes = null } = {}) {
  const defect = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour needing a defect root.",
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]).behavior_id;
  const started = gdd(root, ["goal", "start", "--title", title, "--outcome", "The audit log says more",
    "--success", "the audit log names the client", ...FIXTURE_NONE, "--from-defect", defect]);
  assert.equal(started.ok, true, JSON.stringify(started));
  targetedRunGoal(root, started.goal_id);
  assert.equal(git(root, ["checkout", "--quiet", "-b", started.branch]).status, 0);
  gdd(root, ["work", "add", "--goal", started.goal_id, "--title", "edit the log"]);
  gdd(root, ["work", "start", "--goal", started.goal_id, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", started.goal_id, "--node", "WORK-0001"]);
  recordChangeDirectly(gdd, root, started.goal_id, "WORK-0001", [path]);
  if (establishes) {
    const captured = gdd(root, ["behavior", "capture", "--statement", establishes, "--applies-to", path,
      "--file-grain", `${path}|a plain text file has no declaration to anchor at`, "--goal", started.goal_id]);
    assert.equal(captured.ok, true, JSON.stringify(captured));
  }
  write(root, path, "changed on the goal branch\n");
  const tip = commitAll(root, "goal work");
  assert.equal(git(root, ["checkout", "--quiet", "main"]).status, 0);
  return { goalId: started.goal_id, branch: started.branch, tip };
}

const refusedGoalBranch = (root) => goalBranch(root);

const attempts = (root) => (existsSync(join(root, ".gdd/close-attempts")) ? readdirSync(join(root, ".gdd/close-attempts")) : []);

// verifies: B-a3849bce
test("close-check refuses a REV git cannot resolve, and names the targeted-run gate not_evaluated on a permit", () => {
  const { root } = repository();
  assert.equal(gdd(root, ["close-check", "--head", "no-such-rev"]).code, "invalid_value");
  const permitted = gdd(root, ["close-check", "--head", "HEAD"]);
  assert.equal(permitted.ok, true, JSON.stringify(permitted));
  assert.equal(permitted.outcome, "no_goal");
  assert.deepEqual(permitted.gates, { targeted_run: "not_evaluated" });
});

// verifies: B-a3849bce
test("close-check judges the goal branch's tree, not the caller's checkout, and records the attempt in the caller's checkout", () => {
  const { root, behavior } = repository();
  const { goalId, tip } = refusedGoalBranch(root);
  // main holds no goal at all, so a check of the caller's tree would pass.
  assert.equal(existsSync(join(root, `.gdd/goals/${goalId}`)), false);
  const refused = gdd(root, ["close-check", "--head", tip, "--source", "ci"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.code, "behavior_overlap_unaddressed", JSON.stringify(refused));
  assert.deepEqual(refused.details.unaddressed.map((row) => row.behavior_id), [behavior]);
  assert.deepEqual(refused.details.gates, { targeted_run: "not_evaluated" });
  const record = JSON.parse(readFileSync(join(root, refused.details.attempt_record), "utf8"));
  assert.equal(record.source, "ci");
  assert.equal(record.goal_id, goalId);
  assert.equal(record.outcome, "refused");
  assert.equal(record.head_commit, tip);
  assert.equal(git(root, ["worktree", "list"]).stdout.trim().split("\n").length, 1);
});

// verifies: B-7e7fed73
test("init writes no hook; hooks install writes both, rewrites its own, and refuses hook_exists over one it did not write", () => {
  const { root } = repository();
  const hooks = join(root, ".git/hooks");
  assert.equal(existsSync(join(hooks, "pre-merge-commit")), false);
  assert.equal(existsSync(join(hooks, "pre-push")), false);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  writeFileSync(join(hooks, "pre-merge-commit"), "#!/bin/sh\nexit 0\n");
  const refused = gdd(root, ["hooks", "install"]);
  assert.equal(refused.code, "hook_exists", JSON.stringify(refused));
  assert.equal(readFileSync(join(hooks, "pre-merge-commit"), "utf8"), "#!/bin/sh\nexit 0\n");
});

/** The pre-push hook `git lfs install` writes, byte for byte, for a machine without git-lfs. */
const LFS_PRE_PUSH = [
  "#!/bin/sh",
  "command -v git-lfs >/dev/null 2>&1 || { printf >&2 \"\\n%s\\n\\n\" \"This repository is configured for Git LFS but 'git-lfs' was not found on your path. If you no longer wish to use Git LFS, remove this hook by deleting the 'pre-push' file in the hooks directory (set by 'core.hookspath'; usually '.git/hooks').\"; exit 2; }",
  "git lfs pre-push \"$@\"",
  "",
].join("\n");

// verifies: B-53b554bd
test("hooks install in a repository using Git LFS keeps the LFS pre-push hook, runs it before close-check, and a push of main still succeeds", () => {
  const { root } = repository();
  const hooks = join(root, ".git/hooks");
  const lfs = spawnSync("git", ["-C", root, "lfs", "install", "--local"], { encoding: "utf8" });
  if (lfs.status !== 0) {
    writeFileSync(join(hooks, "pre-push"), LFS_PRE_PUSH);
    chmodSync(join(hooks, "pre-push"), 0o755);
  }
  const lfsHook = readFileSync(join(hooks, "pre-push"), "utf8");
  const installed = gdd(root, ["hooks", "install"]);
  assert.equal(installed.ok, true, JSON.stringify(installed));
  assert.match(readFileSync(join(hooks, "pre-push"), "utf8"), /# gdd-managed-hook: pre-push/);
  assert.match(readFileSync(join(hooks, "pre-merge-commit"), "utf8"), /# gdd-managed-hook: pre-merge-commit/);
  assert.equal(readFileSync(join(hooks, "pre-push.chained"), "utf8"), lfsHook);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  assert.equal(readFileSync(join(hooks, "pre-push.chained"), "utf8"), lfsHook);
  if (lfs.status === 0) {
    const remote = fixtureDir("gdd-close-check-remote-");
    execFileSync("git", ["-C", remote, "init", "--quiet", "--bare", "--initial-branch=main"]);
    git(root, ["remote", "add", "origin", remote]);
    const pushed = git(root, ["push", "--quiet", "origin", "main"]);
    assert.equal(pushed.status, 0, pushed.stderr);
  }
});

// verifies: B-53b554bd
test("the pre-push hook hands a chained hook git's arguments and ref lines, stops the push when it fails, and hooks install refuses a second foreign pre-push", () => {
  const { root } = repository();
  const hooks = join(root, ".git/hooks");
  const remote = fixtureDir("gdd-close-check-remote-");
  execFileSync("git", ["-C", remote, "init", "--quiet", "--bare", "--initial-branch=main"]);
  git(root, ["remote", "add", "origin", remote]);
  const log = join(root, "..", "chained-pre-push.log");
  const logSh = log.replaceAll("\\", "/");
  const recorder = `#!/bin/sh\n{ echo "args: $*"; cat; } > '${logSh}'\n[ -f '${logSh}.fail' ] && exit 3\nexit 0\n`;
  writeFileSync(join(hooks, "pre-push"), recorder);
  chmodSync(join(hooks, "pre-push"), 0o755);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  assert.equal(git(root, ["push", "--quiet", "origin", "main"]).status, 0);
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const recorded = readFileSync(log, "utf8");
  assert.match(recorded, new RegExp(`^args: origin ${remote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n`));
  assert.match(recorded, new RegExp(`^refs/heads/main ${head} refs/heads/main 0{40}$`, "m"));
  writeFileSync(`${log}.fail`, "");
  commitAll(root, "second");
  assert.notEqual(git(root, ["push", "--quiet", "origin", "main"]).status, 0);
  writeFileSync(join(hooks, "pre-push"), "#!/bin/sh\nexit 0\n");
  const refused = gdd(root, ["hooks", "install"]);
  assert.equal(refused.code, "hook_exists", JSON.stringify(refused));
  assert.equal(readFileSync(join(hooks, "pre-push"), "utf8"), "#!/bin/sh\nexit 0\n");
  assert.equal(readFileSync(join(hooks, "pre-push.chained"), "utf8"), recorder);
});

// verifies: B-b212459c, B-a3849bce
test("after hooks install, a no-fast-forward merge of a refused goal branch into main fails, names the code and behavior, and leaves no merge commit", () => {
  const { root, behavior } = repository();
  const { branch } = refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  const before = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const merged = git(root, ["merge", "--no-ff", "--no-edit", branch]);
  assert.notEqual(merged.status, 0, merged.stdout + merged.stderr);
  const output = merged.stdout + merged.stderr;
  assert.match(output, /behavior_overlap_unaddressed/);
  assert.match(output, new RegExp(behavior));
  assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), before);
  const records = attempts(root).map((name) => JSON.parse(readFileSync(join(root, ".gdd/close-attempts", name), "utf8")));
  assert.deepEqual(records.map((record) => [record.source, record.outcome]), [["hook", "refused"]]);
});

// verifies: B-bdd10489
test("after pre-merge-commit refuses a merge into main, a plain git commit of the merge left in progress is refused too, leaving no merge commit", () => {
  const { root, behavior } = repository();
  const { branch } = refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  const before = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  assert.notEqual(git(root, ["merge", "--no-ff", "--no-edit", branch]).status, 0);
  // git leaves the merge staged, with MERGE_HEAD written, after the hook refuses.
  assert.equal(git(root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).status, 0);
  const committed = git(root, ["commit", "--no-edit"]);
  const output = committed.stdout + committed.stderr;
  assert.notEqual(committed.status, 0, output);
  assert.match(output, /behavior_overlap_unaddressed/);
  assert.match(output, new RegExp(behavior));
  assert.equal(git(root, ["rev-parse", "HEAD"]).stdout.trim(), before);
  const records = attempts(root).map((name) => JSON.parse(readFileSync(join(root, ".gdd/close-attempts", name), "utf8")));
  assert.deepEqual(records.map((record) => [record.source, record.outcome]), [["hook", "refused"], ["hook", "refused"]]);
});

// verifies: B-bdd10489
test("with the hooks installed, an ordinary commit on main and a commit completing a merge of a branch with no goal are not checked", () => {
  const { root } = repository();
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  write(root, "notes.txt", "on main\n");
  commitAll(root, "plain commit on main");
  git(root, ["checkout", "--quiet", "-b", "config-only"]);
  write(root, "config.txt", "configuration\n");
  commitAll(root, "config");
  git(root, ["checkout", "--quiet", "main"]);
  assert.equal(git(root, ["merge", "--no-ff", "--no-commit", "config-only"]).status, 0);
  const committed = git(root, ["commit", "--no-edit"]);
  assert.equal(committed.status, 0, committed.stdout + committed.stderr);
  assert.equal(git(root, ["rev-list", "--count", "--merges", "HEAD"]).stdout.trim(), "1");
  assert.deepEqual(attempts(root), []);
});

// verifies: B-b212459c, B-a3849bce
test("a branch with no goal merges into main with the hooks installed", () => {
  const { root } = repository();
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  git(root, ["checkout", "--quiet", "-b", "config-only"]);
  write(root, "notes.txt", "configuration\n");
  commitAll(root, "config");
  git(root, ["checkout", "--quiet", "main"]);
  const merged = git(root, ["merge", "--no-ff", "--no-edit", "config-only"]);
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
  assert.deepEqual(attempts(root), []);
});

// verifies: B-b212459c
test("a merge into a goal branch is not checked, only a merge into main", () => {
  const { root } = repository();
  const { branch } = refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  write(root, "other.txt", "main moved\n");
  commitAll(root, "main moved");
  git(root, ["checkout", "--quiet", branch]);
  const merged = git(root, ["merge", "--no-ff", "--no-edit", "main"]);
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
});

// verifies: B-b212459c
test("a push of main carrying a refused goal branch is refused by pre-push; pushing the goal branch itself is not", () => {
  const { root } = repository();
  const remote = fixtureDir("gdd-close-check-remote-");
  execFileSync("git", ["-C", remote, "init", "--quiet", "--bare", "--initial-branch=main"]);
  git(root, ["remote", "add", "origin", remote]);
  assert.equal(git(root, ["push", "--quiet", "origin", "main"]).status, 0);
  const { branch } = refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  const goalPush = git(root, ["push", "--quiet", "origin", branch]);
  assert.equal(goalPush.status, 0, goalPush.stderr);
  // A fast-forward runs no pre-merge-commit hook; pre-push is what catches it.
  assert.equal(git(root, ["merge", "--ff-only", "--quiet", branch]).status, 0);
  const mainPush = git(root, ["push", "origin", "main"]);
  assert.notEqual(mainPush.status, 0, mainPush.stderr);
  assert.match(mainPush.stdout + mainPush.stderr, /behavior_overlap_unaddressed/);
  assert.notEqual(git(remote, ["rev-parse", "main"]).stdout.trim(), git(root, ["rev-parse", "main"]).stdout.trim());
});

// verifies: B-17aa8227
test("the squash comparison reads only a single '<id> <sha>' patch-id line and refuses any other output", () => {
  const id = "a".repeat(40);
  assert.equal(parsePatchId(`${id} ${"0".repeat(40)}\n`), id);
  for (const output of ["", "not a patch id", `${id}`, `${id} ${id}\n${id} ${id}`, `${id.toUpperCase()} ${"0".repeat(40)}`]) {
    assert.throws(() => parsePatchId(output), (error) => error.code === "git_command_failed", JSON.stringify(output));
  }
});

/** `root` pushing to a new bare remote `origin`, main already pushed. */
function withRemote(root) {
  const remote = fixtureDir("gdd-close-check-remote-");
  execFileSync("git", ["-C", remote, "init", "--quiet", "--bare", "--initial-branch=main"]);
  git(root, ["remote", "add", "origin", remote]);
  assert.equal(git(root, ["push", "--quiet", "origin", "main"]).status, 0);
  return remote;
}

/** Squash `branch` into main as one new commit. */
function squashIntoMain(root, branch) {
  const squashed = git(root, ["merge", "--squash", "--quiet", branch]);
  assert.equal(squashed.status, 0, squashed.stdout + squashed.stderr);
  return commitAll(root, `squash ${branch}`);
}

// verifies: B-b212459c
test("a push of main carrying a squash merge of a refused goal branch is refused by pre-push, naming the goal and its code", () => {
  const { root } = repository();
  const remote = withRemote(root);
  const { goalId, branch } = refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  squashIntoMain(root, branch);
  assert.notEqual(git(root, ["merge-base", "--is-ancestor", branch, "main"]).status, 0);
  const pushed = git(root, ["push", "origin", "main"]);
  assert.notEqual(pushed.status, 0, pushed.stderr);
  assert.match(pushed.stdout + pushed.stderr, /behavior_overlap_unaddressed/);
  assert.match(pushed.stdout + pushed.stderr, new RegExp(goalId));
  assert.notEqual(git(remote, ["rev-parse", "main"]).stdout.trim(), git(root, ["rev-parse", "main"]).stdout.trim());
});

// verifies: B-b212459c
test("a push of main carrying a squash merge of a goal branch that passes, or of a branch with no goal, is pushed", () => {
  const { root } = repository();
  const remote = withRemote(root);
  const { goalId, branch } = goalBranch(root, { path: "notes/plain.txt", title: "Add a plain note",
    establishes: "The plain note says what changed on the goal branch." });
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  squashIntoMain(root, branch);
  const goalPush = git(root, ["push", "origin", "main"]);
  assert.equal(goalPush.status, 0, goalPush.stdout + goalPush.stderr);
  // The squash was recognised as carrying the goal branch, and its check passed.
  const records = attempts(root).map((name) => JSON.parse(readFileSync(join(root, ".gdd/close-attempts", name), "utf8")));
  assert.deepEqual(records.map((record) => [record.source, record.outcome, record.goal_id]), [["hook", "permitted", goalId]]);
  git(root, ["checkout", "--quiet", "-b", "config-only"]);
  write(root, "config.txt", "configuration\n");
  commitAll(root, "config");
  git(root, ["checkout", "--quiet", "main"]);
  squashIntoMain(root, "config-only");
  const plainPush = git(root, ["push", "origin", "main"]);
  assert.equal(plainPush.status, 0, plainPush.stdout + plainPush.stderr);
  assert.equal(git(remote, ["rev-parse", "main"]).stdout.trim(), git(root, ["rev-parse", "main"]).stdout.trim());
});

/** Squash `branch` into main, resolving each conflict with `resolve(path)` (a path's text) or, when it returns null, the branch's side. */
function squashResolvingConflicts(root, branch, resolve) {
  const squashed = git(root, ["merge", "--squash", "--quiet", branch]);
  assert.notEqual(squashed.status, 0, "the squash was expected to conflict");
  const conflicted = git(root, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").filter(Boolean);
  assert.ok(conflicted.length, squashed.stdout + squashed.stderr);
  for (const path of conflicted) {
    const text = resolve(path);
    if (text === null) assert.equal(git(root, ["checkout", "--theirs", "--", path]).status, 0);
    else write(root, path, text);
  }
  return commitAll(root, `squash ${branch}, conflicts resolved`);
}

// verifies: B-b040c894
test("a push of main carrying a squash merge of a refused goal branch whose conflicts were resolved is refused by pre-push", () => {
  const { root } = repository();
  const remote = withRemote(root);
  const { goalId, branch } = refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  write(root, "docs/audit-log.md", "changed on main\n");
  commitAll(root, "main changes the audit log");
  assert.equal(git(root, ["push", "--quiet", "origin", "main"]).status, 0);
  squashResolvingConflicts(root, branch, (path) => (path === "docs/audit-log.md" ? "changed on main\nchanged on the goal branch\n" : null));
  const pushed = git(root, ["push", "origin", "main"]);
  assert.notEqual(pushed.status, 0, pushed.stdout + pushed.stderr);
  assert.match(pushed.stdout + pushed.stderr, /behavior_overlap_unaddressed/);
  assert.match(pushed.stdout + pushed.stderr, new RegExp(goalId));
  assert.notEqual(git(remote, ["rev-parse", "main"]).stdout.trim(), git(root, ["rev-parse", "main"]).stdout.trim());
});

// verifies: B-b040c894
test("a push of main carrying a squash merge of a refused goal branch whose context lines changed on main is refused by pre-push", () => {
  const { root } = repository();
  const remote = withRemote(root);
  write(root, "docs/audit-log.md", "line one\nline two\nline three\nline four\nline five\nline six\nline seven\n");
  commitAll(root, "a longer audit log");
  assert.equal(git(root, ["push", "--quiet", "origin", "main"]).status, 0);
  const { goalId, branch } = refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  write(root, "docs/audit-log.md", "line one\nline two\nline three\nline four\nline five\nline six\nline seven, changed on main\n");
  commitAll(root, "main changes a context line");
  // The goal branch rewrote the whole file, so the squash conflicts; it is resolved to the branch's text.
  squashResolvingConflicts(root, branch, () => null);
  const pushed = git(root, ["push", "origin", "main"]);
  assert.notEqual(pushed.status, 0, pushed.stdout + pushed.stderr);
  assert.match(pushed.stdout + pushed.stderr, new RegExp(goalId));
  assert.notEqual(git(remote, ["rev-parse", "main"]).stdout.trim(), git(root, ["rev-parse", "main"]).stdout.trim());
});

// verifies: B-b040c894
test("a push of main that changes a refused goal branch's file to other text, carrying none of the branch, is pushed", () => {
  const { root } = repository();
  const remote = withRemote(root);
  refusedGoalBranch(root);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  write(root, "docs/audit-log.md", "changed on main only\n");
  commitAll(root, "main changes the audit log");
  const pushed = git(root, ["push", "origin", "main"]);
  assert.equal(pushed.status, 0, pushed.stdout + pushed.stderr);
  assert.deepEqual(attempts(root), []);
  assert.equal(git(remote, ["rev-parse", "main"]).stdout.trim(), git(root, ["rev-parse", "main"]).stdout.trim());
});

// verifies: B-b212459c
test("a push of main carrying a goal branch that exists only as a remote-tracking copy is checked like a local one", () => {
  const { root } = repository();
  const remote = withRemote(root);
  const { branch } = refusedGoalBranch(root);
  assert.equal(git(root, ["push", "--quiet", "origin", branch]).status, 0);
  assert.equal(git(root, ["branch", "--quiet", "-D", branch]).status, 0);
  assert.equal(git(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status, 1);
  assert.equal(gdd(root, ["hooks", "install"]).ok, true);
  assert.equal(git(root, ["merge", "--ff-only", "--quiet", `origin/${branch}`]).status, 0);
  const pushed = git(root, ["push", "origin", "main"]);
  assert.notEqual(pushed.status, 0, pushed.stderr);
  assert.match(pushed.stdout + pushed.stderr, /behavior_overlap_unaddressed/);
  assert.notEqual(git(remote, ["rev-parse", "main"]).stdout.trim(), git(root, ["rev-parse", "main"]).stdout.trim());
});

const WORKFLOW = fileURLToPath(new URL("../../.github/workflows/gdd.yml", import.meta.url));
const CI_STEP = "The goal on the branch must pass close-check";

/** The `if`, `env` and `run` of the workflow step named `name`, read from its text. */
function workflowStep(name) {
  const lines = readFileSync(WORKFLOW, "utf8").split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, `${WORKFLOW} has no step named ${name}`);
  const indent = lines[start].indexOf("-") + 2;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && line.length - line.trimStart().length < indent) break;
    body.push(line.slice(indent));
  }
  const at = (key) => body.findIndex((line) => line.startsWith(`${key}:`));
  const block = (from) => {
    const rows = [];
    for (const line of body.slice(from + 1)) {
      if (line.trim() && !line.startsWith(" ")) break;
      rows.push(line);
    }
    return rows;
  };
  const env = Object.fromEntries(block(at("env")).filter((line) => line.trim())
    .map((line) => line.trim().split(/:\s+/, 2)));
  assert.match(body[at("run")], /^run: \|$/);
  const run = block(at("run")).map((line) => line.replace(/^ {2}/, "")).join("\n");
  return { if: body[at("if")]?.slice("if:".length).trim(), env, run };
}

/** Run the CI step's script as GitHub runs it, in `root`, for a pull request from `ref` at `sha`. */
function runCiStep(root, { ref, sha }) {
  const step = workflowStep(CI_STEP);
  assert.deepEqual(step.env, { HEAD_SHA: "${{ github.event.pull_request.head.sha }}", HEAD_REF: "${{ github.head_ref }}" });
  // The workflow invokes the controller at its installed path.
  if (!existsSync(join(root, ".gdd-controller"))) symlinkSync(join(controller, ".."), join(root, ".gdd-controller"), process.platform === "win32" ? "junction" : "dir");
  return spawnSync(process.platform === "win32" ? windowsGitBash() : "bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run],
    { cwd: root, encoding: "utf8", env: { ...process.env, HEAD_SHA: sha, HEAD_REF: ref } });
}

// verifies: B-a3849bce
test("the CI step runs on every pull request, even after an earlier step failed, and fails one whose goal would be refused, naming the targeted-run gate not_evaluated", () => {
  assert.equal(workflowStep(CI_STEP).if, "${{ !cancelled() && github.event_name == 'pull_request' }}");
  const { root, behavior } = repository();
  const { branch, tip } = refusedGoalBranch(root);
  const refused = runCiStep(root, { ref: branch, sha: tip });
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  const report = JSON.parse(refused.stdout);
  assert.equal(report.code, "behavior_overlap_unaddressed");
  assert.deepEqual(report.details.unaddressed.map((row) => row.behavior_id), [behavior]);
  assert.deepEqual(report.details.gates, { targeted_run: "not_evaluated" });
  const records = attempts(root).map((file) => JSON.parse(readFileSync(join(root, ".gdd/close-attempts", file), "utf8")));
  assert.deepEqual(records.map((record) => [record.source, record.outcome]), [["ci", "refused"]]);
});

// verifies: B-a3849bce
test("the CI step passes a pull request from a branch that is not a goal branch", () => {
  const { root } = repository();
  git(root, ["checkout", "--quiet", "-b", "config-only"]);
  write(root, "notes.txt", "configuration\n");
  const tip = commitAll(root, "config");
  const passed = runCiStep(root, { ref: "config-only", sha: tip });
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.equal(JSON.parse(passed.stdout).outcome, "no_goal");
});

/** Track a test file naming `behaviorId` in a `verifies:` comment. */
function trackTestVerifying(root, behaviorId) {
  write(root, "audit-log.test.mjs", `import test from "node:test";\n\n// verifies: ${behaviorId}\ntest("the audit log records the client IP", () => {});\n`);
}

/** A goal on its branch preserving a tested behavior, with a passing controller run committed after its own commit. */
function creditedRun() {
  const { root } = repository();
  // Anchored in a committed src/limiter.ts the goal then changes: evidence
  // recorded while no file matched would never credit (B-27287810).
  const behavior = gdd(root, ["behavior", "capture", "--statement", "The rate limiter rejects the fourth request in a second.",
    "--applies-to", "src/limiter.ts"]).behavior_id;
  write(root, "src/limiter.ts", `// governs: ${behavior}\nexport const LIMIT = 3;\n`);
  commitAll(root, "limiter");
  const defect = gdd(root, ["behavior", "capture", "--statement", "Fixture behaviour needing a defect root.",
    "--applies-to", "test/fixture.ts", "--defect", "fixture defect; not meant to be resolved"]).behavior_id;
  const started = gdd(root, ["goal", "start", "--title", "Change the audit log", "--outcome", "The audit log says more",
    "--success", "the audit log names the client", "--preserves", behavior, ...FIXTURE_NONE, "--from-defect", defect]);
  assert.equal(started.ok, true, JSON.stringify(started));
  targetedRunGoal(root, started.goal_id);
  const goalId = started.goal_id;
  git(root, ["checkout", "--quiet", "-b", started.branch]);
  trackTestVerifying(root, behavior);
  const reporter = new URL("../lib/node-test-reporter.mjs", import.meta.url).href;
  assert.equal(gdd(root, ["test", "configure", "--approved-by", "Ada", "--pattern", "**/*.test.mjs",
    "--command", `node --test --test-reporter=${reporter} {files}`, "--results", "node"]).ok, true);
  const delta = gdd(root, ["behavior", "capture", "--goal", goalId,
    "--statement", "The rate limiter answers 429 to a rejected request.", "--applies-to", "src/limiter.ts"]).behavior_id;
  write(root, "src/limiter.ts", `// governs: ${behavior}, ${delta}\nexport const LIMIT = 4;\n`);
  write(root, "limiter.test.mjs", `import test from "node:test";\n\n// verifies: ${delta}\ntest("the limiter answers 429", () => {});\n`);
  gdd(root, ["work", "add", "--goal", goalId, "--title", "edit the log"]);
  gdd(root, ["work", "start", "--goal", goalId, "--node", "WORK-0001"]);
  gdd(root, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work delivering the criterion this test asserts on", "--goal", goalId, "--node", "WORK-0001", "--changed", "src/limiter.ts"]);
  commitAll(root, "goal work");
  // Preservation evidence is recorded against the committed code it speaks for.
  const goal = JSON.parse(readFileSync(join(root, `.gdd/goals/${goalId}/goal.json`), "utf8"));
  for (const constraint of goal.constraints) {
    gdd(root, ["evidence", "record", "--goal", goalId, "--subject", constraint.id, "--kind", "test",
      "--verdict", "pass", "--summary", "still holds", "--reference", "test/kept"]);
  }
  commitAll(root, "preservation evidence");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const ran = gdd(root, ["test", "run", "--goal", goalId], { env });
  assert.equal(ran.passed, true, JSON.stringify(ran));
  const recorded = commitAll(root, "record the run");
  return { root, behavior, goalId, recorded };
}

// verifies: B-9a89b952
test("close-check credits a run whose commit differs from REV only under .gdd/goals and .gdd/close-attempts, and reports self_graded once anything else changed", () => {
  const { root, behavior, recorded } = creditedRun();
  const credited = gdd(root, ["close-check", "--head", recorded]);
  assert.equal(credited.ok, true, JSON.stringify(credited));

  write(root, "docs/audit-log.md", "The audit log, changed again.\n");
  const product = commitAll(root, "product change after the run");
  const productCheck = gdd(root, ["close-check", "--head", product]);
  // The committed docs change is in the goal's range, so its own behavior is asked about too.
  assert.deepEqual(productCheck.details?.unaddressed?.filter((row) => row.behavior_id === behavior).map((row) => [row.behavior_id, row.reason]), [[behavior, "self_graded"]], JSON.stringify(productCheck));

  git(root, ["reset", "--quiet", "--hard", recorded]);
  const tests = JSON.parse(readFileSync(join(root, ".gdd/tests.json"), "utf8"));
  writeFileSync(join(root, ".gdd/tests.json"), `${JSON.stringify({ ...tests, note: "changed" }, null, 2)}\n`);
  const config = commitAll(root, "test configuration change after the run");
  const configCheck = gdd(root, ["close-check", "--head", config]);
  assert.deepEqual(configCheck.details?.unaddressed?.map((row) => [row.behavior_id, row.reason]), [[behavior, "self_graded"]], JSON.stringify(configCheck));
});
