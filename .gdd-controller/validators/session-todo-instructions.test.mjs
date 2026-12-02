/* Process designer: Rodney Willis */
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { assembleBundle } from "../lib/bundle.mjs";
import { INSTRUCTION_LIMIT_BYTES, renderSurfaces } from "../lib/surfaces.mjs";
import { repositoryRevision, runAllTests } from "../lib/testruns.mjs";

const processRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"];
const FIXTURE_GOAL = "GOAL-2026-11-session-todo-learnings-and-rsi";

function git(dir, ...args) {
  return execFileSync("git", [
    "-C", dir,
    "-c", "user.name=tester",
    "-c", "user.email=tester@example.invalid",
    "-c", "commit.gpgsign=false",
    ...args,
  ], { encoding: "utf8" });
}

function initRepo(prefix) {
  const dir = fixtureDir(prefix);
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "base.txt"), "base\n");
  mkdirSync(join(dir, ".gdd"), { recursive: true });
  writeFileSync(join(dir, ".gdd/tests.json"), `${JSON.stringify({
    schema_version: "1.0",
    entries: [
      {
        pattern: "**/*.test.mjs",
        command: "node --test --test-reporter=./.gdd-controller/lib/node-test-reporter.mjs --test-name-pattern={names} {files}",
        results: "node",
      },
    ],
  }, null, 2)}\n`);
  git(dir, "add", "base.txt", ".gdd/tests.json");
  git(dir, "commit", "-qm", "base");
  return dir;
}

function realGoalSnapshot(workspace) {
  return runAllTests(workspace, processRoot, {
    goal: FIXTURE_GOAL,
    selection: { tests: [], whole_files: [] },
    now: "2026-11-26T21:00:00.000Z",
    dryRun: true,
  }).record;
}

function sourceRoot() {
  const dir = fixtureDir("session-todo-src-");
  writeFileSync(join(dir, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  return dir;
}

// verifies: B-be873c7f, B-a7973e2a, B-2a7c6476, B-65cb75dd
test("process_source rendered instruction surfaces stay within 12288 bytes and link to session-rsi-policy.md", () => {
  const rendered = renderSurfaces(processRoot, sourceRoot());
  for (const path of INSTRUCTION_FILES) {
    const content = rendered[path];
    assert.ok(content, `${path} rendered`);
    const bytes = Buffer.byteLength(content, "utf8");
    assert.ok(bytes <= INSTRUCTION_LIMIT_BYTES, `${path} is ${bytes} bytes > ${INSTRUCTION_LIMIT_BYTES}`);
    assert.match(content, /\.gdd-controller\/controller\/session-rsi-policy\.md/);
    assert.match(content, /<ArtifactDir>\/session_todo\.md/);
    assert.match(content, /\.gdd\/session-todo\.md/);
    assert.match(content, /never a shadow tracker over `\.gdd\/`/);
    assert.match(content, /`plan approve` and `goal accept` ALWAYS require human `--approved-by`/);
    assert.match(content, /`goal start --autonomous` needs human `--approved-by` or active `autonomy enable`/);
    assert.doesNotMatch(content, /session-todo-policy\.md/);
    assert.doesNotMatch(content, /Cut before sending:/);
    assert.match(content, /<!-- constitution: sha256:[0-9a-f]{64} -->\n$/);
  }
  const handoffSkill = rendered[".claude/skills/ro-run/SKILL.md"];
  assert.match(handoffSkill, /Cut before sending:/);
  assert.match(handoffSkill, /If the meaning survives, it was packaging\./);
});

// verifies: B-be873c7f, B-38dc0d7d, B-65cb75dd
test("adopter rendered instruction surfaces stay within 12288 bytes, reference session-todo-policy.md without RSI leakage, and bundle ships both policy sheets", () => {
  const rendered = renderSurfaces(processRoot);
  for (const path of INSTRUCTION_FILES) {
    const content = rendered[path];
    assert.ok(content, `${path} rendered`);
    const bytes = Buffer.byteLength(content, "utf8");
    assert.ok(bytes <= INSTRUCTION_LIMIT_BYTES, `${path} is ${bytes} bytes > ${INSTRUCTION_LIMIT_BYTES}`);
    assert.match(content, /\.gdd-controller\/controller\/session-todo-policy\.md/);
    assert.match(content, /<ArtifactDir>\/session_todo\.md/);
    assert.match(content, /\.gdd\/session-todo\.md/);
    assert.match(content, /product-only Learnings/);
    assert.match(content, /docs\/learnings\.md/);
    assert.match(content, /never a shadow tracker over `\.gdd\/`/);
    assert.doesNotMatch(content, /session-rsi-policy\.md/);
    assert.doesNotMatch(content, /\bRSI\b/);
    assert.doesNotMatch(content, /_runtime\.mjs/);
    assert.doesNotMatch(content, /autonomy enable/);
    assert.doesNotMatch(content, /Cut before sending:/);
  }
  const bundle = assembleBundle(processRoot);
  assert.ok(bundle[".gdd-controller/controller/session-rsi-policy.md"]);
  assert.ok(bundle[".gdd-controller/controller/session-todo-policy.md"]);
  for (const path of INSTRUCTION_FILES) {
    assert.equal(bundle[path].toString("utf8"), rendered[path]);
  }
});

// verifies: B-cded3c78, B-65cb75dd
test("session-rsi-policy.md and session-todo-policy.md carry designer headers and required scoped guidance", () => {
  const rsi = readFileSync(join(processRoot, "controller/session-rsi-policy.md"), "utf8");
  const todo = readFileSync(join(processRoot, "controller/session-todo-policy.md"), "utf8");
  for (const [name, text] of [["session-rsi-policy.md", rsi], ["session-todo-policy.md", todo]]) {
    assert.match(text, /^<!-- Process designer: Rodney Willis -->\r?\n/, `${name} designer header`);
    assert.match(text, /<ArtifactDir>\/session_todo\.md/, `${name} primary artifact path`);
    assert.match(text, /\.gdd\/session-todo\.md/, `${name} fallback path`);
    assert.match(text, /Calibration Factor = Observed \/ Estimate/, `${name} calibration formula`);
    assert.match(text, /shadow tracker/i, `${name} shadow tracker prohibition`);
  }
  assert.match(rsi, /read-only A\/B/i);
  assert.match(rsi, /`plan approve` and `goal accept` ALWAYS require named human `--approved-by`/);
  assert.match(rsi, /`goal start --autonomous`/);
  assert.match(rsi, /`_runtime\.mjs`/);
  assert.match(rsi, /\.gdd-controller\/` and `\.gdd-app\//);
  assert.match(todo, /exclusively on the product/i);
  assert.match(todo, /docs\/learnings\.md/);
  assert.doesNotMatch(todo, /_runtime\.mjs/);
  assert.doesNotMatch(todo, /A\/B benchmark/i);
});

// verifies: B-b7618055, B-fb64c266, B-a3a1a8a4
test("untracked regular .gdd/session-todo.md stays clean in targeted repositoryRevision and excluded from testInputSnapshot, while root .gitignore ignores it", () => {
  const rootIgnore = readFileSync(join(repoRoot, ".gitignore"), "utf8").split(/\r?\n/).map((line) => line.trim());
  assert.ok(rootIgnore.includes(".gdd/session-todo.md"), "root .gitignore lists .gdd/session-todo.md");

  for (const gitignored of [false, true]) {
    const workspace = initRepo(`session-todo-clean-${gitignored ? "ignored" : "unignored"}-`);
    if (gitignored) {
      writeFileSync(join(workspace, ".gitignore"), ".gdd/session-todo.md\n");
      git(workspace, "add", ".gitignore");
      git(workspace, "commit", "-qm", "ignore session todo");
    }
    mkdirSync(join(workspace, ".gdd"), { recursive: true });
    writeFileSync(join(workspace, ".gdd/session-todo.md"), "# Todo\n");
    assert.equal(repositoryRevision(workspace, true).dirty, false, `targeted dirty=${gitignored}`);
    if (gitignored) {
      assert.equal(repositoryRevision(workspace, false).dirty, false, "coarse ignores gitignored session-todo.md");
    } else {
      assert.equal(repositoryRevision(workspace, false).dirty, true, "coarse treats unignored session-todo.md as dirty");
    }

    const run1 = realGoalSnapshot(workspace);
    writeFileSync(join(workspace, ".gdd/session-todo.md"), "# Todo\n- updated\n");
    const run2 = realGoalSnapshot(workspace);
    assert.equal(run1.dirty, false);
    assert.equal(run2.dirty, false);
    assert.ok(run1.inputs && run2.inputs);
    assert.equal(Object.hasOwn(run1.inputs.files, ".gdd/session-todo.md"), false);
    assert.deepEqual(run1.inputs.files, run2.inputs.files);
  }
});

// verifies: B-b7618055, B-fb64c266, B-a3a1a8a4
test("Rule 17 negative checks: symlink, directory, staged, and adjacent .gdd/session-todo.json stay dirty and unexcluded", () => {
  for (const gitignored of [false, true]) {
    const workspace = initRepo(`session-todo-neg-${gitignored ? "ignored" : "unignored"}-`);
    if (gitignored) {
      writeFileSync(join(workspace, ".gitignore"), ".gdd/session-todo.md\n");
      git(workspace, "add", ".gitignore");
      git(workspace, "commit", "-qm", "ignore session todo");
    }
    mkdirSync(join(workspace, ".gdd"), { recursive: true });

    // 1. Symlink at .gdd/session-todo.md (pointing to target, then broken)
    const todoPath = join(workspace, ".gdd/session-todo.md");
    if (process.platform === "win32") {
      const linkTarget = join(workspace, "link-target");
      mkdirSync(linkTarget, { recursive: true });
      symlinkSync(linkTarget, todoPath, "junction");
      assert.equal(repositoryRevision(workspace, true).dirty, true, "junction symlink is dirty");
      rmSync(linkTarget, { recursive: true, force: true });
      assert.equal(repositoryRevision(workspace, true).dirty, true, "broken junction symlink is dirty");
      rmSync(todoPath);
    } else {
      symlinkSync(join(workspace, "base.txt"), todoPath);
      assert.equal(repositoryRevision(workspace, true).dirty, true, "symlink to file is dirty");
      rmSync(todoPath);
      symlinkSync(join(workspace, "missing.txt"), todoPath);
      assert.equal(repositoryRevision(workspace, true).dirty, true, "broken symlink is dirty");
      rmSync(todoPath);
    }

    // 2. Directory at .gdd/session-todo.md
    mkdirSync(todoPath);
    assert.equal(repositoryRevision(workspace, true).dirty, true, "empty directory is dirty");
    writeFileSync(join(todoPath, "note.txt"), "nested\n");
    assert.equal(repositoryRevision(workspace, true).dirty, true, "non-empty directory is dirty");
    rmSync(todoPath, { recursive: true });

    // 3. Staged .gdd/session-todo.md
    writeFileSync(todoPath, "# Staged todo\n");
    git(workspace, "add", "-f", ".gdd/session-todo.md");
    assert.equal(repositoryRevision(workspace, true).dirty, true, "staged session-todo.md is dirty");
    const stagedRun = realGoalSnapshot(workspace);
    assert.equal(stagedRun.dirty, true);
    assert.equal(Object.hasOwn(stagedRun.inputs.files, ".gdd/session-todo.md"), true, "staged session-todo.md stays unexcluded");

    // 4. Cleanly committed .gdd/session-todo.md stays dirty:false in repositoryRevision and unexcluded in inputs
    git(workspace, "commit", "-qm", "commit session-todo");
    const committedRun = realGoalSnapshot(workspace);
    assert.equal(committedRun.dirty, false, "cleanly committed session-todo.md is clean");
    assert.equal(Object.hasOwn(committedRun.inputs.files, ".gdd/session-todo.md"), true, "committed session-todo.md stays unexcluded");
    git(workspace, "rm", "-q", ".gdd/session-todo.md");
    git(workspace, "commit", "-qm", "remove committed session-todo");

    // 5. Unignored adjacent filename .gdd/session-todo.json
    mkdirSync(join(workspace, ".gdd"), { recursive: true });
    const adjacentPath = join(workspace, ".gdd/session-todo.json");
    writeFileSync(adjacentPath, "{}\n");
    assert.equal(repositoryRevision(workspace, true).dirty, true, "adjacent .gdd/session-todo.json is dirty");
    const adjRun = realGoalSnapshot(workspace);
    assert.equal(adjRun.dirty, true);
    assert.equal(Object.hasOwn(adjRun.inputs.files, ".gdd/session-todo.json"), true, "adjacent .gdd/session-todo.json stays unexcluded");
    rmSync(adjacentPath);
    assert.equal(repositoryRevision(workspace, true).dirty, false);

    // 6. Symlinked .gdd directory containing session-todo.md
    rmSync(join(workspace, ".gdd"), { recursive: true });
    const targetDir = join(workspace, "real-gdd");
    mkdirSync(targetDir);
    writeFileSync(join(targetDir, "session-todo.md"), "# Through symlink\n");
    symlinkSync(targetDir, join(workspace, ".gdd"), process.platform === "win32" ? "junction" : "dir");
    assert.equal(repositoryRevision(workspace, true).dirty, true, "symlinked .gdd is dirty");
  }
});
