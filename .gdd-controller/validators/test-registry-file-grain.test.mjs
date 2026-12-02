// Process designer: Rodney Willis
import "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { isDirectoryPath } from "../lib/test-registry.mjs";
import { REASON, TESTS, commit, entry, gdd, git, ok, registryGoal, registryOf, statuses, write } from "./test-registry-fixture.mjs";


/** Start a fresh registry goal at the current HEAD so `base_commit` includes all initial fixture files. */
function startGoalAtHead(workspace, preserves = []) {
  const defect = ok(workspace, ["behavior", "capture", "--statement", "The fixture goal resolves a defect.", "--defect", "fixture defect"]).behavior_id;
  const goal = ok(workspace, [
    "goal", "start",
    "--title", "file-grain fixture",
    "--outcome", "the registry works on file-grain edits",
    "--success", "it works",
    "--from-defect", defect,
    "--input-form", "none|Fixture accepts no external input forms",
    "--technical", "Controller regression fixture without a user-facing outcome",
  ]).goal_id;
  for (const id of preserves) {
    ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", id, "--approved-by", "A Person"]);
  }
  return goal;
}


/** Setup a registry goal at HEAD with a behavior over `appliesTo`, optional file_grain, and `alpha` (PASS) + `beta` (unselected) tests. */
function fileGrainGoal(t, { appliesTo, filePath, initialContent, fileGrain = false, extraTests = "" }) {
  const base = registryGoal(t);
  const { workspace } = base;
  write(workspace, filePath, initialContent);
  const captureArgs = ["behavior", "capture", "--statement", "The file-grain fixture rule holds.", "--applies-to", appliesTo];
  if (fileGrain) captureArgs.push("--file-grain", `${appliesTo}|file-grain rule with no single declaration owner`);
  const behavior = ok(workspace, captureArgs).behavior_id;
  const testBody = TESTS
    .replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`)
    .replace('test("beta"', `// verifies: ${behavior}\ntest("beta"`) + extraTests;
  write(workspace, "test/a.test.mjs", testBody);
  commit(workspace, "file-grain fixture");

  const goal = startGoalAtHead(workspace, [behavior]);
  const fixture = { workspace, goal };
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(entry(fixture, "alpha").status, "PASS");
  const finish = (title, changed, ...extraFlags) => {
    const work = ok(workspace, ["work", "add", "--goal", goal, "--title", title, "--capability", "implement"]).event.payload.node_id;
    ok(workspace, ["work", "start", "--goal", goal, "--node", work]);
    return ok(workspace, [
      "work", "done",
      "--satisfies", "SC-0001",
      "--claim", "fixture work modifying a path for file-grain registry testing",
      "--goal", goal,
      "--node", work,
      ...changed.flatMap((p) => ["--changed", p]),
      "--reused", "none|fixture edit with no new declarations to reuse",
      ...extraFlags,
    ]);
  };
  return { ...fixture, behavior, finish };
}


// verifies: B-1d059360
test("editing a Markdown file-grain path triggers controller_affected and controller_added, and reverting restores PASS via reach_recovered", (t) => {
  const initial = "# Rules\n\nRule one.\n";
  const fixture = fileGrainGoal(t, {
    appliesTo: "docs/rules.md",
    filePath: "docs/rules.md",
    initialContent: initial,
    fileGrain: true,
  });
  const { workspace, goal, behavior, finish } = fixture;
  const passed = entry(fixture, "alpha").history.at(-1).run;

  write(workspace, "docs/rules.md", `<!-- governs: ${behavior} -->\n# Rules\n\nRule one updated.\n`);
  finish("edit markdown rules", ["docs/rules.md"]);

  const alpha = entry(fixture, "alpha");
  assert.deepEqual([alpha.status, alpha.history.at(-1).cause, alpha.history.at(-1).by], ["PENDING", "controller_affected", "controller"]);
  assert.deepEqual(alpha.history.at(-1).detail.behaviors, [behavior]);
  assert.deepEqual(alpha.history.at(-1).detail.paths, ["docs/rules.md"]);

  const beta = entry(fixture, "beta");
  assert.deepEqual([beta.status, beta.selection_source, beta.history[0].cause], ["PENDING", "controller", "controller_added"]);
  assert.deepEqual(beta.history[0].detail.behaviors, [behavior]);
  assert.deepEqual(beta.history[0].detail.paths, ["docs/rules.md"]);

  // Remove beta so test run tests pure reach_recovered on alpha with nothing executed.
  ok(workspace, ["test", "registry", "remove", "--goal", goal, "--test", "test/a.test.mjs::beta", "--reason", REASON]);
  write(workspace, "docs/rules.md", initial);
  const dry = ok(workspace, ["test", "run", "--goal", goal, "--dry-run"]);
  assert.deepEqual(dry.selected_entries, []);
  const recovered = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(recovered.executed, false);
  const alphaAfter = entry(fixture, "alpha");
  assert.deepEqual([alphaAfter.status, alphaAfter.history.at(-1).cause, alphaAfter.history.at(-1).by], ["PASS", "reach_recovered", "controller"]);
  assert.deepEqual(alphaAfter.history.at(-1).run, passed);
});


// verifies: B-1d059360
test("editing an unanchored config (.json) or shell (.sh) file-grain path triggers controller_affected, controller_added, and reach_recovered", (t) => {
  for (const spec of [
    { appliesTo: "config/settings.json", filePath: "config/settings.json", initialContent: '{"mode": "strict"}\n', editedContent: '{"mode": "loose"}\n' },
    { appliesTo: "scripts/check.sh", filePath: "scripts/check.sh", initialContent: "#!/bin/sh\nexit 0\n", editedContent: "#!/bin/sh\necho ok\nexit 0\n" },
  ]) {
    const fixture = fileGrainGoal(t, { ...spec, fileGrain: true });
    const { workspace, behavior, finish } = fixture;
    const passed = entry(fixture, "alpha").history.at(-1).run;

    write(workspace, spec.filePath, spec.editedContent);
    finish(`edit ${spec.filePath}`, [spec.filePath]);

    const alpha = entry(fixture, "alpha");
    assert.deepEqual([alpha.status, alpha.history.at(-1).cause], ["PENDING", "controller_affected"], spec.filePath);
    assert.deepEqual(alpha.history.at(-1).detail.behaviors, [behavior]);
    assert.deepEqual(alpha.history.at(-1).detail.paths, [spec.filePath]);

    const beta = entry(fixture, "beta");
    assert.deepEqual([beta.status, beta.selection_source, beta.history[0].cause], ["PENDING", "controller", "controller_added"], spec.filePath);
    assert.deepEqual(beta.history[0].detail.behaviors, [behavior]);
    assert.deepEqual(beta.history[0].detail.paths, [spec.filePath]);

    // Reverting restores alpha via reach_recovered during work done too.
    write(workspace, spec.filePath, spec.initialContent);
    finish(`revert ${spec.filePath}`, [spec.filePath]);
    const alphaRecovered = entry(fixture, "alpha");
    assert.deepEqual([alphaRecovered.status, alphaRecovered.history.at(-1).cause], ["PASS", "reach_recovered"], spec.filePath);
    assert.deepEqual(alphaRecovered.history.at(-1).run, passed);
  }
});


// verifies: B-1d059360
test("work done --unaffected waives controller_added on file-grain edits while still demoting existing PASS entries and adding unwaived verifying tests", (t) => {
  const base = registryGoal(t);
  const { workspace } = base;
  write(workspace, "docs/notes.md", "# Notes\ninitial\n");
  const waived = ok(workspace, ["behavior", "capture", "--statement", "Notes keep heading one.", "--applies-to", "docs/notes.md", "--file-grain", "docs/notes.md|markdown heading rule spans whole file"]).behavior_id;
  const unwaived = ok(workspace, ["behavior", "capture", "--statement", "Notes keep body text.", "--applies-to", "docs/notes.md", "--file-grain", "docs/notes.md|markdown body rule spans whole file"]).behavior_id;
  const testBody = TESTS
    .replace('test("alpha"', `// verifies: ${waived}\ntest("alpha"`)
    .replace('test("beta"', `// verifies: ${waived}\ntest("beta"`)
    + `// verifies: ${unwaived}\ntest("gamma", () => {});\n`;
  write(workspace, "test/a.test.mjs", testBody);
  commit(workspace, "two file-grain behaviors");

  const goal = startGoalAtHead(workspace, [unwaived]);
  const fixture = { workspace, goal };
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  write(workspace, "docs/notes.md", "# Notes\nchanged\n");
  const work = ok(workspace, ["work", "add", "--goal", goal, "--title", "edit notes", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", work]);
  ok(workspace, [
    "work", "done",
    "--satisfies", "SC-0001",
    "--claim", "fixture work updating notes with one behavior waived",
    "--goal", goal,
    "--node", work,
    "--changed", "docs/notes.md",
    "--unaffected", `${waived}|the heading one remains unchanged in docs/notes.md`,
    "--reused", "none|markdown file edit has no declarations to reuse",
  ]);

  assert.deepEqual(statuses(fixture), { alpha: "PENDING", gamma: "PENDING" });
  assert.equal(entry(fixture, "alpha").history.at(-1).cause, "controller_affected");
  assert.equal(entry(fixture, "gamma").history[0].cause, "controller_added");
  assert.equal(entry(fixture, "beta"), undefined);
});


// verifies: B-1d059360
test("file-grain JS edits (header_changed, declarations_reordered, deleted_file) trigger controller_affected and controller_added, and recover when reverted", (t) => {
  const base = registryGoal(t);
  const { workspace } = base;
  const behavior = ok(workspace, ["behavior", "capture", "--statement", "The fixture values are one and two.", "--applies-to", "src/a.mjs"]).behavior_id;
  const baseSrc = `// governs: ${behavior}\nexport const value = 1;\n// governs: ${behavior}\nexport const extra = 2;\n`;
  const reorderedSrc = `// governs: ${behavior}\nexport const extra = 2;\n// governs: ${behavior}\nexport const value = 1;\n`;
  write(workspace, "src/a.mjs", baseSrc);
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${behavior}\ntest("alpha"`).replace('test("beta"', `// verifies: ${behavior}\ntest("beta"`));
  commit(workspace, "js file-grain base");

  const goal = startGoalAtHead(workspace, [behavior]);
  const fixture = { workspace, goal };
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  const runWork = (title, changed) => {
    const w = ok(workspace, ["work", "add", "--goal", goal, "--title", title, "--capability", "implement"]).event.payload.node_id;
    ok(workspace, ["work", "start", "--goal", goal, "--node", w]);
    ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work testing file-grain JS edits", "--goal", goal, "--node", w, "--changed", changed, "--reused", "none|no new declarations added in this fixture edit"]);
  };

  // header_changed: insert header comment above first declaration
  write(workspace, "src/a.mjs", `// file header changed\n${baseSrc}`);
  runWork("header change", "src/a.mjs");
  assert.equal(entry(fixture, "alpha").status, "PENDING");
  assert.equal(entry(fixture, "alpha").history.at(-1).cause, "controller_affected");
  assert.equal(entry(fixture, "beta").history[0].cause, "controller_added");

  // Revert header change -> reach_recovered
  write(workspace, "src/a.mjs", baseSrc);
  runWork("revert header change", "src/a.mjs");
  assert.deepEqual([entry(fixture, "alpha").status, entry(fixture, "alpha").history.at(-1).cause], ["PASS", "reach_recovered"]);

  // declarations_reordered -> controller_affected
  write(workspace, "src/a.mjs", reorderedSrc);
  runWork("reorder declarations", "src/a.mjs");
  assert.deepEqual([entry(fixture, "alpha").status, entry(fixture, "alpha").history.at(-1).cause], ["PENDING", "controller_affected"]);

  // Revert reorder -> reach_recovered
  write(workspace, "src/a.mjs", baseSrc);
  runWork("revert reorder", "src/a.mjs");
  assert.deepEqual([entry(fixture, "alpha").status, entry(fixture, "alpha").history.at(-1).cause], ["PASS", "reach_recovered"]);

  // deleted file-grain path
  const delFixture = fileGrainGoal(t, {
    appliesTo: "docs/obsolete.md",
    filePath: "docs/obsolete.md",
    initialContent: "# Obsolete\n",
    fileGrain: true,
  });
  rmSync(join(delFixture.workspace, "docs/obsolete.md"));
  delFixture.finish("delete markdown file", ["docs/obsolete.md"]);
  assert.deepEqual([entry(delFixture, "alpha").status, entry(delFixture, "alpha").history.at(-1).cause], ["PENDING", "controller_affected"]);
  assert.deepEqual([entry(delFixture, "beta").status, entry(delFixture, "beta").history[0].cause], ["PENDING", "controller_added"]);
  write(delFixture.workspace, "docs/obsolete.md", "# Obsolete\n");
  delFixture.finish("restore markdown file", ["docs/obsolete.md"]);
  assert.deepEqual([entry(delFixture, "alpha").status, entry(delFixture, "alpha").history.at(-1).cause], ["PASS", "reach_recovered"]);
});


// verifies: B-1d059360
test("directory paths (existing, symlinked, or deleted) in --changed produce no reach instead of throwing EISDIR or matching prefix behaviors", (t) => {
  const base = registryGoal(t);
  const { workspace } = base;
  // Capture behaviors whose applies_to sit INSIDE generated/skills/ and generated/old/ so pathMatches prefix matching would hit if directories were not filtered.
  write(workspace, "generated/skills/demo/SKILL.md", "# Demo skill\n");
  write(workspace, "generated/old/README.md", "# Old\n");
  const insideDir = ok(workspace, ["behavior", "capture", "--statement", "Generated skill has title.", "--applies-to", "generated/skills/demo/SKILL.md", "--file-grain", "generated/skills/demo/SKILL.md|markdown rule spans whole file"]).behavior_id;
  const insideOld = ok(workspace, ["behavior", "capture", "--statement", "Old generated readme exists.", "--applies-to", "generated/old/README.md", "--file-grain", "generated/old/README.md|markdown rule spans whole file"]).behavior_id;
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${insideDir}, ${insideOld}\ntest("alpha"`).replace('test("beta"', `// verifies: ${insideDir}\ntest("beta"`));
  commit(workspace, "generated directories");

  const goal = startGoalAtHead(workspace, [insideDir, insideOld]);
  const fixture = { workspace, goal };
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  // 1. Existing directory path in --changed produces no reach.
  const w1 = ok(workspace, ["work", "add", "--goal", goal, "--title", "touch existing dir", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w1]);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work recording an existing directory in --changed", "--goal", goal, "--node", w1, "--changed", "generated/skills", "--reused", "none|directory path has no declarations to reuse"]);
  assert.deepEqual(statuses(fixture), { alpha: "PASS" });
  assert.equal(entry(fixture, "beta"), undefined);

  // 2. Deleted directory path in --changed produces no reach (neither EISDIR nor git tree text mismatch).
  rmSync(join(workspace, "generated/old"), { recursive: true, force: true });
  const w2 = ok(workspace, ["work", "add", "--goal", goal, "--title", "touch deleted dir", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w2]);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work recording a deleted directory in --changed", "--goal", goal, "--node", w2, "--changed", "generated/old", "--reused", "none|deleted directory path has no declarations to reuse"]);
  assert.deepEqual(statuses(fixture), { alpha: "PASS" });
  assert.equal(entry(fixture, "beta"), undefined);

  // 3. Symlink to directory in --changed is treated as directory (no reach, no EISDIR).
  symlinkSync(process.platform === "win32" ? resolve(workspace, "generated/skills") : "generated/skills", join(workspace, "generated-link"), process.platform === "win32" ? "junction" : "dir");
  const w3 = ok(workspace, ["work", "add", "--goal", goal, "--title", "touch symlink dir", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w3]);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work recording a symlinked directory in --changed", "--goal", goal, "--node", w3, "--changed", "generated-link", "--reused", "none|symlinked directory has no declarations to reuse"]);
  assert.deepEqual(statuses(fixture), { alpha: "PASS" });
  assert.equal(entry(fixture, "beta"), undefined);

  // 4. Editing the actual file inside generated/skills/ DOES trigger controller_affected and controller_added.
  write(workspace, "generated/skills/demo/SKILL.md", "# Demo skill v2\n");
  const w4 = ok(workspace, ["work", "add", "--goal", goal, "--title", "edit actual markdown file", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w4]);
  ok(workspace, ["work", "done", "--satisfies", "SC-0001", "--claim", "fixture work editing the real file inside directory", "--goal", goal, "--node", w4, "--changed", "generated/skills/demo/SKILL.md", "--reused", "none|markdown file has no declarations to reuse"]);
  assert.deepEqual(statuses(fixture), { alpha: "PENDING", beta: "PENDING" });
  assert.equal(entry(fixture, "alpha").history.at(-1).cause, "controller_affected");
  assert.equal(entry(fixture, "beta").history[0].cause, "controller_added");
});


// verifies: B-1d059360
test("dirty file-grain run keeps PASS on unknown impact, and isDirectoryPath falls back safely on ENOENT, ENOTDIR, and regular files", (t) => {
  const fixture = fileGrainGoal(t, {
    appliesTo: "config/app.json",
    filePath: "config/app.json",
    initialContent: '{"v": 1}\n',
    fileGrain: true,
  });
  const { workspace, goal, finish } = fixture;

  // Dirty edit on config/app.json BEFORE test run, then commit AFTER test run so run.commit does not hold what the run saw.
  write(workspace, "config/app.json", '{"v": 2}\n');
  ok(workspace, ["test", "registry", "pending", "--goal", goal, "--test", "test/a.test.mjs::alpha", "--reason", REASON]);
  ok(workspace, ["test", "run", "--goal", goal]);
  const passed = entry(fixture, "alpha").history.at(-1);
  assert.deepEqual([passed.to, passed.run.dirty], ["PASS", true]);

  commit(workspace, "commit dirty config after run");
  write(workspace, "config/app.json", '{"v": 3}\n');
  finish("edit after dirty config run", ["config/app.json"]);
  assert.deepEqual([entry(fixture, "alpha").status, entry(fixture, "alpha").history.at(-1).run.run_id], ["PASS", passed.run.run_id]);

  // Rule 17 / closed-form filesystem path check: regular file, directory, missing path (ENOENT), and file-as-parent (ENOTDIR).
  mkdirSync(join(workspace, "dir-check"), { recursive: true });
  assert.equal(isDirectoryPath(workspace, "dir-check"), true);
  assert.equal(isDirectoryPath(workspace, "config/app.json"), false);
  assert.equal(isDirectoryPath(workspace, "does-not-exist.md"), false);
  assert.equal(isDirectoryPath(workspace, "config/app.json/nested"), false);
});


// verifies: B-1d059360
test("registryRecovered includes committedChangedPaths: unreverted committed edits run and fail, and reverted ones recover without source_change", (t) => {
  // Case 1: unreverted committed file-grain edit + separate work done --changed path must NOT falsely recover to PASS.
  const base1 = registryGoal(t);
  const { workspace: w1 } = base1;
  write(w1, "docs/rules.md", "v1\n");
  write(w1, "src/other.mjs", "// governs: none\nexport const other = 1;\n");
  const b1 = ok(w1, ["behavior", "capture", "--statement", "Rules say v1.", "--applies-to", "docs/rules.md", "--file-grain", "docs/rules.md|markdown rule spans whole file"]).behavior_id;
  write(w1, "test/a.test.mjs", `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\n// verifies: ${b1}\ntest("alpha", () => { assert.equal(readFileSync("docs/rules.md", "utf8"), "v1\\n"); });\n`);
  commit(w1, "case 1 base");
  const g1 = startGoalAtHead(w1, [b1]);
  ok(w1, ["test", "registry", "init", "--goal", g1, "--test", "test/a.test.mjs::alpha"]);
  commit(w1, "selection");
  ok(w1, ["test", "run", "--goal", g1]);

  write(w1, "docs/rules.md", "BROKEN\n");
  commit(w1, "committed broken file-grain edit");
  write(w1, "src/other.mjs", "// governs: none\nexport const other = 2;\n");
  const n1 = ok(w1, ["work", "add", "--goal", g1, "--title", "edit other", "--capability", "implement"]).event.payload.node_id;
  ok(w1, ["work", "start", "--goal", g1, "--node", n1]);
  ok(w1, ["work", "done", "--goal", g1, "--node", n1, "--satisfies", "SC-0001", "--claim", "updating unrelated src/other.mjs after committed file-grain edit", "--changed", "src/other.mjs", "--reused", "none|no new declarations added"]);
  assert.deepEqual([entry({ workspace: w1, goal: g1 }, "alpha").status, entry({ workspace: w1, goal: g1 }, "alpha").history.at(-1).cause], ["PENDING", "controller_affected"]);

  const run1 = gdd(w1, ["test", "run", "--goal", g1]);
  assert.equal(run1.status, 1);
  assert.equal(run1.body.executed, true);
  assert.equal(entry({ workspace: w1, goal: g1 }, "alpha").status, "FAIL");

  // Case 2: committed file-grain edit demoted without --changed still recovers via reach_recovered once reverted.
  const base2 = registryGoal(t);
  const { workspace: w2 } = base2;
  write(w2, "docs/rules.md", "v1\n");
  const b2 = ok(w2, ["behavior", "capture", "--statement", "Rules say v1.", "--applies-to", "docs/rules.md", "--file-grain", "docs/rules.md|markdown rule spans whole file"]).behavior_id;
  write(w2, "test/a.test.mjs", `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\n// verifies: ${b2}\ntest("alpha", () => { assert.equal(readFileSync("docs/rules.md", "utf8"), "v1\\n"); });\n`);
  commit(w2, "case 2 base");
  const g2 = startGoalAtHead(w2, [b2]);
  ok(w2, ["test", "registry", "init", "--goal", g2, "--test", "test/a.test.mjs::alpha"]);
  commit(w2, "selection");
  ok(w2, ["test", "run", "--goal", g2]);

  write(w2, "docs/rules.md", "v2\n");
  commit(w2, "committed rules edit");
  const n2 = ok(w2, ["work", "add", "--goal", g2, "--title", "done without --changed", "--capability", "implement"]).event.payload.node_id;
  ok(w2, ["work", "start", "--goal", g2, "--node", n2]);
  ok(w2, ["work", "done", "--goal", g2, "--node", n2, "--satisfies", "SC-0001", "--claim", "completing work item after committed file-grain edit"]);
  assert.equal(entry({ workspace: w2, goal: g2 }, "alpha").status, "PENDING");

  write(w2, "docs/rules.md", "v1\n");
  const dry2 = ok(w2, ["test", "run", "--goal", g2, "--dry-run"]);
  assert.deepEqual(dry2.selected_entries, []);
  const run2 = ok(w2, ["test", "run", "--goal", g2]);
  assert.equal(run2.executed, false);
  assert.deepEqual([entry({ workspace: w2, goal: g2 }, "alpha").status, entry({ workspace: w2, goal: g2 }, "alpha").history.at(-1).cause], ["PASS", "reach_recovered"]);
});


// verifies: B-1d059360
test("committed directory symlinks under applies_to do not break clean-commit inputsDigest or suppress controller_affected", (t) => {
  const base = registryGoal(t);
  const { workspace } = base;
  write(workspace, "docs/rules.md", "# Rules v1\n");
  write(workspace, "shared/info.md", "info\n");
  if (process.platform === "win32") {
    symlinkSync(resolve(workspace, "shared"), join(workspace, "docs/shared-link"), "junction");
  } else {
    symlinkSync("../shared", join(workspace, "docs/shared-link"));
  }
  const b = ok(workspace, ["behavior", "capture", "--statement", "Docs rules hold.", "--applies-to", "docs/**", "--file-grain", "docs/**|docs rule spans directory"]).behavior_id;
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${b}\ntest("alpha"`));
  if (process.platform === "win32") {
    const linkHash = spawnSync("git", ["-C", workspace, "hash-object", "-w", "--stdin"], { input: "../shared", encoding: "utf8" }).stdout.trim();
    git(workspace, "add", "docs/rules.md", "shared/info.md", "test/a.test.mjs", ".gdd");
    git(workspace, "update-index", "--add", "--cacheinfo", `120000,${linkHash},docs/shared-link`);
    git(workspace, "update-index", "--assume-unchanged", "docs/shared-link");
    appendFileSync(join(workspace, ".git/info/exclude"), "docs/shared-link/\n");
    git(workspace, "commit", "--quiet", "-m", "docs with directory symlink");
  } else {
    commit(workspace, "docs with directory symlink");
  }

  const goal = startGoalAtHead(workspace, [b]);
  const fixture = { workspace, goal };
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  if (process.platform === "win32") {
    git(workspace, "add", ".gdd");
    git(workspace, "commit", "--quiet", "-m", "selection");
  } else {
    commit(workspace, "selection");
  }
  const run = ok(workspace, ["test", "run", "--goal", goal]);
  assert.equal(run.dirty, false);

  write(workspace, "docs/rules.md", "# Rules v2\n");
  const n = ok(workspace, ["work", "add", "--goal", goal, "--title", "edit docs", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", n]);
  ok(workspace, ["work", "done", "--goal", goal, "--node", n, "--satisfies", "SC-0001", "--claim", "editing docs/rules.md after clean run with symlink present", "--changed", "docs/rules.md", "--reused", "none|markdown edit has no declarations"]);
  assert.deepEqual([entry(fixture, "alpha").status, entry(fixture, "alpha").history.at(-1).cause], ["PENDING", "controller_affected"]);
});


// verifies: B-1d059360
test("deleted directories introduced on integration_branch after base_commit still produce no reach in registryAtWorkDone", (t) => {
  const base = registryGoal(t);
  const { workspace } = base;
  const defect = ok(workspace, ["behavior", "capture", "--statement", "Upstream dir defect.", "--defect", "fixture defect"]).behavior_id;
  const goal = ok(workspace, [
    "goal", "start",
    "--title", "deleted upstream dir",
    "--outcome", "deleted dirs produce no reach",
    "--success", "it works",
    "--from-defect", defect,
    "--input-form", "none|Fixture accepts no external input forms",
    "--technical", "Controller regression fixture without a user-facing outcome",
  ]).goal_id;
  const branch = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goal, "goal.json"), "utf8")).branch;
  git(workspace, "checkout", "--quiet", "-b", branch);
  write(workspace, "notes.txt", "goal branch commit\n");
  commit(workspace, "goal commit");

  git(workspace, "checkout", "--quiet", "main");
  write(workspace, "generated/upstream/README.md", "# Upstream\n");
  const b = ok(workspace, ["behavior", "capture", "--statement", "Upstream readme holds.", "--applies-to", "generated/upstream/README.md", "--file-grain", "generated/upstream/README.md|markdown rule spans whole file"]).behavior_id;
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${b}\ntest("alpha"`).replace('test("beta"', `// verifies: ${b}\ntest("beta"`));
  commit(workspace, "upstream dir on main");

  git(workspace, "checkout", "--quiet", branch);
  git(workspace, "merge", "--quiet", "--no-edit", "main");
  ok(workspace, ["goal", "amend", "--goal", goal, "--preserves", b, "--approved-by", "A Person"]);
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);

  rmSync(join(workspace, "generated/upstream"), { recursive: true, force: true });
  const n = ok(workspace, ["work", "add", "--goal", goal, "--title", "touch deleted upstream dir", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", n]);
  ok(workspace, ["work", "done", "--goal", goal, "--node", n, "--satisfies", "SC-0001", "--claim", "recording deleted upstream directory path in --changed", "--changed", "generated/upstream", "--reused", "none|deleted directory path has no declarations"]);
  const entries = registryOf({ workspace, goal }).entries;
  assert.deepEqual(entries.map((item) => ({ title: item.identity.title, status: item.status })), [{ title: "alpha", status: "PASS" }]);
});


// verifies: B-1d059360
test("declaration-grain narrowing stays intact: unreached // governs: none edits keep PASS and do not add missing tests, while governed edits trigger both", (t) => {
  const base = registryGoal(t);
  const { workspace } = base;
  const b = ok(workspace, ["behavior", "capture", "--statement", "The fixture value is one.", "--applies-to", "src/a.mjs"]).behavior_id;
  const source = (value, other) => `// governs: ${b}\nexport const value = ${value};\n// governs: none\nexport const other = ${other};\n`;
  write(workspace, "src/a.mjs", source("1", "1"));
  write(workspace, "test/a.test.mjs", TESTS.replace('test("alpha"', `// verifies: ${b}\ntest("alpha"`).replace('test("beta"', `// verifies: ${b}\ntest("beta"`));
  commit(workspace, "declaration narrowing base");

  const goal = startGoalAtHead(workspace, [b]);
  const fixture = { workspace, goal };
  ok(workspace, ["test", "registry", "init", "--goal", goal, "--test", "test/a.test.mjs::alpha"]);
  commit(workspace, "selection");
  ok(workspace, ["test", "run", "--goal", goal]);
  const passed = entry(fixture, "alpha").history.at(-1).run;

  // Unrelated declaration change: PASS stands and beta is NOT added.
  write(workspace, "src/a.mjs", source("1", "2"));
  const w1 = ok(workspace, ["work", "add", "--goal", goal, "--title", "edit ungoverned decl", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w1]);
  ok(workspace, ["work", "done", "--goal", goal, "--node", w1, "--satisfies", "SC-0001", "--claim", "editing ungoverned declaration leaves protected behavior untouched", "--changed", "src/a.mjs", "--reused", "none|no new declarations added"]);
  assert.deepEqual(statuses(fixture), { alpha: "PASS" });
  assert.equal(entry(fixture, "alpha").history.at(-1).run.run_id, passed.run_id);

  // Protected declaration change: alpha moves to PENDING (controller_affected) and beta is added (controller_added).
  write(workspace, "src/a.mjs", source("1 + 0", "2"));
  const w2 = ok(workspace, ["work", "add", "--goal", goal, "--title", "edit governed decl", "--capability", "implement"]).event.payload.node_id;
  ok(workspace, ["work", "start", "--goal", goal, "--node", w2]);
  ok(workspace, ["work", "done", "--goal", goal, "--node", w2, "--satisfies", "SC-0001", "--claim", "editing governed declaration triggers reach", "--changed", "src/a.mjs", "--reused", "none|no new declarations added"]);
  assert.deepEqual(statuses(fixture), { alpha: "PENDING", beta: "PENDING" });
  assert.equal(entry(fixture, "alpha").history.at(-1).cause, "controller_affected");
  assert.equal(entry(fixture, "beta").history[0].cause, "controller_added");
});
