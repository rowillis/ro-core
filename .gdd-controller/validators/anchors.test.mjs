// Process designer: Rodney Willis
// lib/anchors.mjs's primitives, and the `enforceAnchors` gate they compose
// into inside `gdd goal close`, per .gdd/plans/2026-09-every-behavior-
// anchored-and-consistent-and-close.md sections "S1 -- The splitter", "S5 --
// New refusals at goal close" and "S8 -- Anchors outside JavaScript, file
// grain, and the documented convention".
import { fixtureDir } from "./fixture-temp.mjs";
import { FIXTURE_NONE, initRepo, write, commit, controller, gdd, startReadyGoal, startReadyGoalRetiring } from "./anchors-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { splitDeclarations } from "../lib/declarations.mjs";
import {
  behaviorAnchorPairGap, behaviorUnanchoredViolations, classifyAppliesToEntry, fileAnchorsBehavior, fileGrainCovers,
  isGlobPattern, readJsFallbackAnchorIds, readNonJsAnchorIds,
} from "../lib/anchors.mjs";

/* ============================================================= lib/anchors.mjs unit tests */

/* --------------------------------------------------- S8 whole-line forms */

// verifies: B-ac492e48
test("S8 forms: the hash form is accepted exactly, for every language it covers, and rejected off-line", () => {
  for (const extension of [".py", ".sh", ".rb", ".yml", ".yaml", ".toml"]) {
    assert.deepEqual(readNonJsAnchorIds("# governs: B-11111111\n", extension), new Set(["B-11111111"]),
      `${extension} did not accept the exact hash form`);
    assert.deepEqual(readNonJsAnchorIds("  # governs: B-11111111, B-22222222  \n", extension), new Set(["B-11111111", "B-22222222"]),
      `${extension} did not accept a multi-id line with surrounding whitespace`);
    assert.deepEqual(readNonJsAnchorIds("x # governs: B-11111111\n", extension), new Set(),
      `${extension} accepted a line that is not wholly the anchor form`);
    assert.deepEqual(readNonJsAnchorIds("# governs: B-11111111 extra\n", extension), new Set(),
      `${extension} accepted trailing text after the id list`);
  }
});

// verifies: B-ac492e48
test("S8 forms: the block-comment form for CSS/SCSS is accepted exactly and rejected off-line", () => {
  for (const extension of [".css", ".scss"]) {
    assert.deepEqual(readNonJsAnchorIds("/* governs: B-11111111 */\n", extension), new Set(["B-11111111"]));
    assert.deepEqual(readNonJsAnchorIds("/* governs: B-11111111 */ .rule { color: red; }\n", extension), new Set());
  }
});

// verifies: B-ac492e48
test("S8 forms: the HTML-comment form for HTML/Markdown/XML/SVG is accepted exactly and rejected off-line", () => {
  for (const extension of [".html", ".md", ".xml", ".svg"]) {
    assert.deepEqual(readNonJsAnchorIds("<!-- governs: B-11111111 -->\n", extension), new Set(["B-11111111"]));
    assert.deepEqual(readNonJsAnchorIds("text before <!-- governs: B-11111111 -->\n", extension), new Set());
  }
});

// verifies: B-ac492e48
test("S8 forms: an extension neither table names has no anchor form at all", () => {
  assert.deepEqual(readNonJsAnchorIds("# governs: B-11111111\n", ".txt"), new Set());
});

// verifies: B-ac492e48
test("JS/TS fallback: a whole `// governs:` line is read when a file does not split; the same text on a code line is not", () => {
  assert.deepEqual(readJsFallbackAnchorIds("// governs: B-11111111\nfunction f() {}\n"), new Set(["B-11111111"]));
  assert.deepEqual(readJsFallbackAnchorIds("const x = 1; // governs: B-11111111\n"), new Set());
});

/* ---------------------------------------------- classifying applies_to entries */

// verifies: B-ac492e48
test("classifyAppliesToEntry: glob, directory, json, jsts, s8 and unknown", () => {
  const workspace = fixtureDir("gdd-anchors-classify-");
  mkdirSync(join(workspace, "lib", "sub"), { recursive: true });
  write(workspace, "src/a.mjs", "function a() {}\n");

  assert.equal(classifyAppliesToEntry(workspace, "src/*.mjs"), "glob");
  assert.equal(classifyAppliesToEntry(workspace, "lib/sub"), "directory");
  assert.equal(classifyAppliesToEntry(workspace, "data/config.json"), "json");
  assert.equal(classifyAppliesToEntry(workspace, "src/a.mjs"), "jsts");
  assert.equal(classifyAppliesToEntry(workspace, "src/missing.ts"), "jsts", "extension decides jsts even when the file is absent");
  assert.equal(classifyAppliesToEntry(workspace, "docs/readme.md"), "s8");
  assert.equal(classifyAppliesToEntry(workspace, "README"), "unknown");
  assert.equal(classifyAppliesToEntry(workspace, "assets/logo.png"), "unknown");
});

// verifies: B-ac492e48
test("isGlobPattern: * and ? make a glob; a literal path does not", () => {
  assert.equal(isGlobPattern("src/*.mjs"), true);
  assert.equal(isGlobPattern("src/a?.mjs"), true);
  assert.equal(isGlobPattern("src/a.mjs"), false);
});

// verifies: B-ac492e48
test("fileGrainCovers: matches by exact recorded path only", () => {
  const behavior = { file_grain: [{ path: "lib/sub", why: "no single file owns this rule at all" }] };
  assert.equal(fileGrainCovers(behavior, "lib/sub"), true);
  assert.equal(fileGrainCovers(behavior, "lib/other"), false);
  assert.equal(fileGrainCovers({}, "lib/sub"), false);
});

/* ------------------------------------------------------- fileAnchorsBehavior */

// verifies: B-ac492e48
test("fileAnchorsBehavior: a JS file that splits is read through its declarations' governs", () => {
  const workspace = fixtureDir("gdd-anchors-file-");
  write(workspace, "src/a.mjs", [
    "// governs: B-11111111",
    "function a() { return 1; }",
    "",
  ].join("\n"));
  assert.deepEqual(fileAnchorsBehavior(workspace, "src/a.mjs", "B-11111111"), { found: true, line: 1 });
  assert.deepEqual(fileAnchorsBehavior(workspace, "src/a.mjs", "B-22222222"), { found: false, line: null });
});

// verifies: B-ac492e48
test("fileAnchorsBehavior: a JS file that does not split falls back to a whole `// governs:` line scan", () => {
  const workspace = fixtureDir("gdd-anchors-fallback-");
  // An unterminated string fails the lexer outright (S1 lex_failed), so this
  // never splits -- exactly the case the fallback exists for.
  write(workspace, "src/broken.mjs", [
    "// governs: B-11111111",
    "const s = \"unterminated;",
    "",
  ].join("\n"));
  assert.equal(splitDeclarations(readFileSync(join(workspace, "src/broken.mjs"), "utf8"), "src/broken.mjs").ok, false,
    "fixture must actually fail to split for this to test the fallback");
  assert.deepEqual(fileAnchorsBehavior(workspace, "src/broken.mjs", "B-11111111"), { found: true, line: 1 });
  assert.deepEqual(fileAnchorsBehavior(workspace, "src/broken.mjs", "B-99999999"), { found: false, line: null });
});

// verifies: B-ac492e48
test("fileAnchorsBehavior: an S8-language file is read through its whole-line form", () => {
  const workspace = fixtureDir("gdd-anchors-s8-");
  write(workspace, "docs/readme.md", [
    "# Title",
    "<!-- governs: B-11111111 -->",
    "",
  ].join("\n"));
  assert.deepEqual(fileAnchorsBehavior(workspace, "docs/readme.md", "B-11111111"), { found: true, line: 2 });
  assert.deepEqual(fileAnchorsBehavior(workspace, "docs/readme.md", "B-22222222"), { found: false, line: null });
});

// verifies: B-ac492e48
test("fileAnchorsBehavior: a template literal containing anchor-shaped text is neither an anchor nor malformed", () => {
  const workspace = fixtureDir("gdd-anchors-template-");
  write(workspace, "src/a.mjs", [
    "const s = `foo",
    "// governs: B-deadbeef",
    "bar`;",
    "",
  ].join("\n"));
  const text = readFileSync(join(workspace, "src/a.mjs"), "utf8");
  const split = splitDeclarations(text, "src/a.mjs");
  assert.equal(split.ok, true, JSON.stringify(split));
  assert.equal(split.declarations.length, 1);
  assert.equal(split.declarations[0].governs, null, "text inside a template is never a recorded comment, so it never anchors");
  assert.deepEqual(split.declarations[0].malformed, [], "and it is never reported as malformed either");
  assert.deepEqual(fileAnchorsBehavior(workspace, "src/a.mjs", "B-deadbeef"), { found: false, line: null });
});

/* ------------------------------------------------------- behaviorUnanchoredViolations */

// verifies: B-ac492e48
test("behaviorUnanchoredViolations: every kind of applies_to entry, violating and satisfied", () => {
  const workspace = fixtureDir("gdd-anchors-violations-");
  mkdirSync(join(workspace, "lib", "sub"), { recursive: true });
  write(workspace, "src/anchored.mjs", "// governs: B-11111111\nfunction a() {}\n");
  write(workspace, "src/unanchored.mjs", "function b() {}\n");
  write(workspace, "docs/readme.md", "# Title\n");
  write(workspace, "data/config.json", "{}\n");
  write(workspace, "README", "plain text\n");

  const behavior = {
    id: "B-11111111",
    applies_to: [
      "src/*.mjs", // glob -- needs file_grain
      "lib/sub", // directory -- needs file_grain
      "data/config.json", // json -- needs file_grain
      "src/anchored.mjs", // jsts, anchored -- satisfied
      "src/unanchored.mjs", // jsts, not anchored -- needs anchor
      "docs/readme.md", // s8, not anchored -- needs anchor
      "src/missing.ts", // does not exist -- skipped entirely
      "README", // unknown extension, exists -- needs file_grain
      "data/gone.json", // json, does not exist -- skipped entirely
      "notes/gone.txt", // unknown extension, does not exist -- skipped entirely
      "bin/gone", // no extension, does not exist -- skipped entirely
    ],
  };
  const violations = behaviorUnanchoredViolations(workspace, behavior);
  const byPath = Object.fromEntries(violations.map((v) => [v.path, v.needs]));
  assert.deepEqual(byPath, {
    "src/*.mjs": "file_grain_reason",
    "lib/sub": "file_grain_reason",
    "data/config.json": "file_grain_reason",
    "src/unanchored.mjs": "anchor",
    "docs/readme.md": "anchor",
    "README": "file_grain_reason",
  });
  assert.equal(violations.some((v) => v.path === "src/anchored.mjs"), false);
  for (const missing of ["src/missing.ts", "data/gone.json", "notes/gone.txt", "bin/gone"]) {
    assert.equal(violations.some((v) => v.path === missing), false, `${missing} does not exist, so it is skipped`);
  }

  const covered = {
    ...behavior,
    file_grain: [
      { path: "src/*.mjs", why: "many small modules, no one declaration owns the rule" },
      { path: "lib/sub", why: "the rule spans the whole directory, not one file" },
      { path: "data/config.json", why: "a data file carries no declarations to anchor" },
      { path: "README", why: "a plain-text file carries no anchor form at all" },
    ],
  };
  const remaining = behaviorUnanchoredViolations(workspace, covered);
  assert.deepEqual(remaining.map((v) => v.path).sort(), ["docs/readme.md", "src/unanchored.mjs"]);
});

/* ============================================================= enforceAnchors, via `gdd goal close` */

// verifies: B-825d86ac
test("anchor_malformed: a malformed governs comment in a changed, splitting file refuses close and is cleared by fixing it", () => {
  const workspace = initRepo("gdd-anchors-malformed-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "anchor-malformed");

  write(workspace, "src/a.mjs", "// governs: not-an-id\nfunction changedFn() { return 100; }\n");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "anchor_malformed");
  assert.deepEqual(blocked.details.anchors, [{ path: "src/a.mjs", line: 1, text: "// governs: not-an-id" }]);

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.notEqual(retried.code, "anchor_malformed");
});

// verifies: B-825d86ac
test("anchor_malformed: a governs: none on one class member beside ids on another says a class is one declaration, and a TypeScript interface's anchor is its own", () => {
  const workspace = initRepo("gdd-anchors-class-members-");
  gdd(workspace, ["init"]);
  write(workspace, "src/repo.ts", "// governs: none\nexport class Repo {\n  run() { return 1; }\n}\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "anchor-class-members");

  write(workspace, "src/repo.ts", "// governs: none\n"
    + "export interface Options {\n  secure: boolean;\n}\n\n"
    + "export class Repo {\n"
    + "  // governs: B-12345678\n  run() { return 2; }\n\n"
    + "  // governs: none\n  stop() { return 3; }\n"
    + "}\n");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/repo.ts"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "anchor_malformed");
  assert.deepEqual(blocked.details.anchors, [{ path: "src/repo.ts", line: 10, text: "// governs: none" }]);
  assert.match(blocked.message, /a class and its members are one declaration/);
  assert.doesNotMatch(blocked.message, /anchors nothing/);
});

// verifies: B-825d86ac
test("anchor_unknown_behavior: an anchor naming no behavior at all refuses close and is cleared", () => {
  const workspace = initRepo("gdd-anchors-unknown-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "anchor-unknown");

  write(workspace, "src/a.mjs", "// governs: B-00000000\nfunction changedFn() { return 100; }\n");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "anchor_unknown_behavior");
  assert.deepEqual(blocked.details.anchors, [{ path: "src/a.mjs", line: 1, behavior_id: "B-00000000" }]);

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.notEqual(retried.code, "anchor_unknown_behavior");
});

// verifies: B-825d86ac
test("anchor_retired_behavior: an anchor in a changed file naming an already-retired behavior refuses close and is cleared", () => {
  const workspace = initRepo("gdd-anchors-retired-changed-");
  gdd(workspace, ["init"]);
  const retiredBehavior = gdd(workspace, ["behavior", "capture",
    "--statement", "Some other rule that will be retired before close.",
    "--applies-to", "docs/other.md"]);
  assert.equal(retiredBehavior.ok, true, JSON.stringify(retiredBehavior));
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "anchor-retired-changed");

  const removed = gdd(workspace, ["behavior", "remove", "--behavior", retiredBehavior.behavior_id,
    "--reason", "the rule this described no longer applies", "--approved-by", "a person"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));

  write(workspace, "src/a.mjs", `// governs: ${retiredBehavior.behavior_id}\nfunction changedFn() { return 100; }\n`);
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "anchor_retired_behavior");
  assert.deepEqual(blocked.details.anchors, [{ path: "src/a.mjs", line: 1, behavior_id: retiredBehavior.behavior_id }]);

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.notEqual(retried.code, "anchor_retired_behavior");
});

// verifies: B-825d86ac
test("anchor_retired_behavior: a dangling anchor over a goal's own retired promise refuses close, regardless of --changed, and is cleared", () => {
  const workspace = initRepo("gdd-anchors-retired-promise-");
  gdd(workspace, ["init"]);
  const toRetire = gdd(workspace, ["behavior", "capture",
    "--statement", "b.mjs's helper returns a fixed value.",
    "--applies-to", "src/b.mjs"]);
  assert.equal(toRetire.ok, true, JSON.stringify(toRetire));
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  write(workspace, "src/b.mjs", `// governs: ${toRetire.behavior_id}\nfunction helper() { return 2; }\n`);
  commit(workspace, "init source");
  const goalId = startReadyGoalRetiring(workspace, "anchor-retired-promise", toRetire.behavior_id);

  const removed = gdd(workspace, ["behavior", "remove", "--behavior", toRetire.behavior_id,
    "--reason", "b.mjs's helper was deleted", "--approved-by", "a person"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));

  // --changed names only a.mjs; the anchor still dangling in b.mjs is caught
  // because this half of the check answers a promise (goal.retires), not a diff.
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "anchor_retired_behavior");
  assert.equal(blocked.details.anchors.length, 1);
  assert.equal(blocked.details.anchors[0].path, "src/b.mjs");
  assert.equal(blocked.details.anchors[0].behavior_id, toRetire.behavior_id);

  write(workspace, "src/b.mjs", "// governs: none\nfunction helper() { return 2; }\n");
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-825d86ac
test("anchor_malformed: a governs or verifies comment in a changed file's header, above every declaration, refuses close and is cleared by moving it onto a declaration", () => {
  const workspace = initRepo("gdd-anchors-header-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "anchor-header");

  // The indented call is not a declaration start, so the two comments above
  // it stay in the header and anchor nothing; a header-only file is the same.
  write(workspace, "src/a.mjs", "// governs: B-12345678\n  setup();\n\n// governs: none\nfunction changedFn() { return 100; }\n");
  write(workspace, "src/b.mjs", "#!/usr/bin/env node\n// verifies: not-an-id\n");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs", "--changed", "src/b.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "anchor_malformed");
  assert.deepEqual(blocked.details.anchors, [
    { path: "src/a.mjs", line: 1, text: "// governs: B-12345678", where: "header" },
    { path: "src/b.mjs", line: 2, text: "// verifies: not-an-id", where: "header" },
  ]);

  write(workspace, "src/a.mjs", "  setup();\n\n// governs: none\nfunction changedFn() { return 100; }\n");
  write(workspace, "src/b.mjs", "#!/usr/bin/env node\n");
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs", "--changed", "src/b.mjs"]);
  assert.notEqual(retried.code, "anchor_malformed", JSON.stringify(retried));
});

// verifies: B-825d86ac
test("retire promise: every unknown or retired anchor in a file the promised behavior applies to refuses close, not only its own id", () => {
  const workspace = initRepo("gdd-anchors-retired-promise-others-");
  gdd(workspace, ["init"]);
  const toRetire = gdd(workspace, ["behavior", "capture",
    "--statement", "b.mjs's helper returns a fixed value.",
    "--applies-to", "src/b.mjs"]);
  assert.equal(toRetire.ok, true, JSON.stringify(toRetire));
  const otherRetired = gdd(workspace, ["behavior", "capture",
    "--statement", "b.mjs's other helper doubles its input.",
    "--applies-to", "docs/other.md"]);
  assert.equal(otherRetired.ok, true, JSON.stringify(otherRetired));
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  write(workspace, "src/b.mjs", [
    `// governs: ${toRetire.behavior_id}`,
    "function helper() { return 2; }",
    "// governs: B-00000000",
    "function stray() { return 3; }",
    `// governs: ${otherRetired.behavior_id}`,
    "function twice(x) { return 2 * x; }",
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoalRetiring(workspace, "anchor-retired-promise-others", toRetire.behavior_id);
  for (const id of [toRetire.behavior_id, otherRetired.behavior_id]) {
    const removed = gdd(workspace, ["behavior", "remove", "--behavior", id,
      "--reason", "the helper this described was deleted", "--approved-by", "a person"]);
    assert.equal(removed.ok, true, JSON.stringify(removed));
  }
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");

  // Only the promised id's own anchor is cleared; b.mjs is never on --changed.
  const rest = [
    "// governs: none",
    "function helper() { return 2; }",
    "// governs: B-00000000",
    "function stray() { return 3; }",
    `// governs: ${otherRetired.behavior_id}`,
    "function twice(x) { return 2 * x; }",
    "",
  ];
  write(workspace, "src/b.mjs", rest.join("\n"));
  const unknown = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(unknown.ok, false, JSON.stringify(unknown));
  assert.equal(unknown.code, "anchor_unknown_behavior");
  assert.deepEqual(unknown.details.anchors, [{ path: "src/b.mjs", line: 3, behavior_id: "B-00000000" }]);

  rest[2] = "// governs: none";
  write(workspace, "src/b.mjs", rest.join("\n"));
  const retired = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(retired.ok, false, JSON.stringify(retired));
  assert.equal(retired.code, "anchor_retired_behavior");
  assert.deepEqual(retired.details.anchors, [{ path: "src/b.mjs", line: 5, behavior_id: otherRetired.behavior_id }]);

  rest[4] = "// governs: none";
  write(workspace, "src/b.mjs", rest.join("\n"));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-b8f18de9
test("declaration_unclassified: a changed, narrowed declaration with no governs/verifies refuses close and is cleared", () => {
  const workspace = initRepo("gdd-anchors-unclassified-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function changedFn() { return 1; }",
    "// governs: none",
    "function other() { return 2; }",
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-unclassified");

  write(workspace, "src/a.mjs", [
    "function changedFn() { return 100; }", // anchor dropped -- now unclassified
    "// governs: none",
    "function other() { return 2; }",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations, [{ path: "src/a.mjs", line: 1, name: "function changedFn" }]);

  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function changedFn() { return 100; }",
    "// governs: none",
    "function other() { return 2; }",
    "",
  ].join("\n"));
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.notEqual(retried.code, "declaration_unclassified");
});

// verifies: B-b8f18de9, B-f43ba032
test("declaration_unclassified: a changed TypeScript interface or type alias with no anchor is exempt, like an import", () => {
  const workspace = initRepo("gdd-anchors-type-exempt-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.ts", "// governs: none\nexport function run() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "type-exempt");

  write(workspace, "src/a.ts", "export interface Options {\n  secure: boolean;\n}\ntype Mode = \"a\" | \"b\";\n"
    + "// governs: none\nexport function run(o: Options, m: Mode) { return 2; }\n");
  const result = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.ts"]);
  assert.notEqual(result.code, "declaration_unclassified", JSON.stringify(result));
  assert.notEqual(result.code, "anchor_malformed", JSON.stringify(result));
  const audit = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(audit.ok, true, JSON.stringify(audit));
  assert.deepEqual(audit.unclassified, [], JSON.stringify(audit));
});

// verifies: B-c09c4d46
test("declaration_unclassified: a governs: anchor above a TypeScript function's overload signatures after a type declaration classifies the function", () => {
  const workspace = initRepo("gdd-anchors-overload-after-type-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.ts", "// governs: none\nexport function run() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "overload-after-type");

  // The overload signatures strip to blank lines; the anchor above them
  // belongs to the function they overload, not to the type alias before it.
  write(workspace, "src/a.ts", "type Mode = \"a\" | \"b\";\n"
    + "\n"
    + "// governs: none\n"
    + "function pick(x: string): string;\n"
    + "function pick(x: number): number;\n"
    + "function pick(x: any) { return x; }\n"
    + "\n"
    + "// governs: none\n"
    + "export function run(m: Mode) { return pick(m); }\n");
  const result = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.ts"]);
  assert.notEqual(result.code, "declaration_unclassified", JSON.stringify(result));
  assert.notEqual(result.code, "anchor_malformed", JSON.stringify(result));
  const audit = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(audit.ok, true, JSON.stringify(audit));
  assert.deepEqual(audit.unclassified, [], JSON.stringify(audit));
});

// verifies: B-b8f18de9
test("WORK-0031: appending a declaration at the end does not demand classification of the previously-last declaration, only of the appended one", () => {
  const workspace = initRepo("gdd-anchors-appended-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function fnA() { return 1; }",
    "",
    "// governs: none",
    "function fnB() { return 2; }",
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-appended");

  // fnB's own text is untouched -- only its captured trailing blank line
  // count moves because fnC now follows it. That must not demand
  // classification of fnB; only the newly appended, unclassified fnC.
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function fnA() { return 1; }",
    "",
    "// governs: none",
    "function fnB() { return 2; }",
    "",
    "function fnC() { return 3; }",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations, [{ path: "src/a.mjs", line: 6, name: "function fnC" }]);

  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function fnA() { return 1; }",
    "",
    "// governs: none",
    "function fnB() { return 2; }",
    "",
    "// governs: none",
    "function fnC() { return 3; }",
    "",
  ].join("\n"));
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.notEqual(retried.code, "declaration_unclassified");
});

// verifies: B-b8f18de9
test("declaration_unclassified: an added file demands classification of every declaration in it", () => {
  const workspace = initRepo("gdd-anchors-added-file-");
  gdd(workspace, ["init"]);
  write(workspace, "src/existing.mjs", "// governs: none\nfunction existing() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-added-file");

  write(workspace, "src/new.mjs", [
    "// governs: none",
    "function classified() { return 1; }",
    "function unclassified() { return 2; }",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/new.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations, [{ path: "src/new.mjs", line: 3, name: "function unclassified" }]);

  write(workspace, "src/new.mjs", [
    "// governs: none",
    "function classified() { return 1; }",
    "// governs: none",
    "function unclassified() { return 2; }",
    "",
  ].join("\n"));
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/new.mjs"]);
  assert.notEqual(retried.code, "declaration_unclassified");
});

// verifies: B-b8f18de9
test("declaration_unclassified: an added file whose only top-level code is an IIFE demands classifying the nameless declaration", () => {
  const workspace = initRepo("gdd-anchors-added-iife-");
  gdd(workspace, ["init"]);
  write(workspace, "src/existing.mjs", "// governs: none\nfunction existing() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-added-iife");

  write(workspace, "src/new.mjs", [
    "(function () {",
    "  console.log('side effect');",
    "})();",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/new.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations, [{ path: "src/new.mjs", line: 1, name: "(nameless)" }]);

  write(workspace, "src/new.mjs", [
    "// governs: none",
    "(function () {",
    "  console.log('side effect');",
    "})();",
    "",
  ].join("\n"));
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/new.mjs"]);
  assert.notEqual(retried.code, "declaration_unclassified");
});

// verifies: B-b8f18de9
test("declaration_unclassified: a changed `export default {...}` in an existing file refuses until classified", () => {
  const workspace = initRepo("gdd-anchors-export-default-");
  gdd(workspace, ["init"]);
  write(workspace, "src/config.mjs", [
    "// governs: none",
    "function helper() { return 1; }",
    "export default { value: 1 };",
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-export-default");

  // helper's text is untouched; only the nameless `export default` changes.
  // The path narrows (the changed nameless piece is aligned by text, not a
  // fall-back to file grain), and the changed piece carries the same
  // classification demand a changed named declaration does -- so it is the
  // only thing this test expects `declaration_unclassified` to name.
  write(workspace, "src/config.mjs", [
    "// governs: none",
    "function helper() { return 1; }",
    "export default { value: 2 };",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/config.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations, [{ path: "src/config.mjs", line: 3, name: "(nameless)" }]);

  write(workspace, "src/config.mjs", [
    "// governs: none",
    "function helper() { return 1; }",
    "// governs: none",
    "export default { value: 2 };",
    "",
  ].join("\n"));
  const retried = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/config.mjs"]);
  assert.notEqual(retried.code, "declaration_unclassified");
});

// verifies: B-b8f18de9
test("declaration_unclassified: an unchanged nameless declaration, compared as a multiset, demands nothing", () => {
  const workspace = initRepo("gdd-anchors-nameless-multiset-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function helper() { return 1; }",
    "(function () { console.log('first'); })();",
    "(function () { console.log('second'); })();",
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-nameless-multiset");

  // Only the first IIFE's text changes; the second is byte-identical to its
  // base-version text, just as helper is. The multiset comparison must match
  // the unchanged second IIFE against its base-version counterpart and
  // demand nothing for it, naming only the first.
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function helper() { return 1; }",
    "(function () { console.log('first-changed'); })();",
    "(function () { console.log('second'); })();",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations, [{ path: "src/a.mjs", line: 3, name: "(nameless)" }]);
});

// verifies: B-b8f18de9
test("declaration_unclassified: a path with no base_commit demands nothing, however unclassified its declarations are", () => {
  // No `git init` at all: `currentHead` fails silently, so `goal start`
  // records no `base_commit`, and `declarationGrain` sends the path to file
  // grain with reason `no_base_commit` before it ever reads git again.
  const workspace = fixtureDir("gdd-anchors-no-base-");
  gdd(workspace, ["init"]);
  const goalId = startReadyGoal(workspace, "declaration-no-base-commit");
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, undefined, "fixture must actually have no base_commit");

  write(workspace, "src/a.mjs", "function whollyUnclassified() { return 1; }\n");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "a.mjs's function returns a fixed value.",
    "--applies-to", "src/a.mjs",
    "--file-grain", "src/a.mjs|no base_commit means no declaration to anchor onto"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-b8f18de9
test("declaration_unclassified: reordering two already-classified declarations demands neither of them, nor a pre-existing unclassified declaration elsewhere in the file", () => {
  const workspace = initRepo("gdd-anchors-reordered-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function fnA() { return 1; }",
    "// governs: none",
    "function fnB() { return 2; }",
    "function legacy() { return 3; }", // pre-existing, unclassified, never touched
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-reordered");

  // fnA and fnB swap places; neither's own text changes, and legacy stays
  // last in both versions. declarationGrain reports declarations_reordered
  // (S2) -- both versions are known to split, so the base-comparison this
  // reuses from header_changed and the nameless alignment is exact: it
  // must demand nothing here, not even legacy, which the reorder never
  // touched.
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function fnB() { return 2; }",
    "// governs: none",
    "function fnA() { return 1; }",
    "function legacy() { return 3; }",
    "",
  ].join("\n"));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  // Some other gate may still refuse (e.g. behavior_overlap_unaddressed) --
  // the point of this test is only that declaration_unclassified is not it.
  assert.notEqual(closed.code, "declaration_unclassified", JSON.stringify(closed));
});

// verifies: B-b8f18de9
test("declaration_unclassified: a reorder that also changes one declaration's text demands only that one", () => {
  const workspace = initRepo("gdd-anchors-reordered-changed-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function fnA() { return 1; }",
    "// governs: none",
    "function fnB() { return 2; }",
    "function legacy() { return 3; }", // pre-existing, unclassified, never touched
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-reordered-changed");

  // fnA and fnB swap places, AND fnA's text changes and drops its anchor.
  // declarations_reordered still fires, but the exact base comparison must
  // demand fnA (its text differs from base) without demanding legacy
  // (untouched, still last in both versions).
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "function fnB() { return 2; }",
    "function fnA() { return 100; }",
    "function legacy() { return 3; }",
    "",
  ].join("\n"));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations, [{ path: "src/a.mjs", line: 3, name: "function fnA" }]);
});

// verifies: B-b8f18de9
test("declaration_unclassified: a declarations_hidden path demands only the declaration that actually changed, not a pre-existing unclassified declaration elsewhere in the file", () => {
  const workspace = initRepo("gdd-anchors-hidden-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", [
    "// governs: none",
    "if (true) { var leaked = 1; }", // may_hide_declarations: true -> declarations_hidden
    "// governs: id-fna",
    "function fnA() { return 1; }",
    "function legacy() { return 3; }", // pre-existing, unclassified, never touched
    "",
  ].join("\n"));
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "declaration-hidden");

  write(workspace, "src/a.mjs", [
    "// governs: none",
    "if (true) { var leaked = 1; }",
    "// governs: id-fna",
    "function fnA() { return 100; }",
    "function legacy() { return 3; }",
    "",
  ].join("\n"));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  // fnA is still classified (its governs anchor survives the text change),
  // so nothing is left to demand -- but declaration_unclassified must not be
  // the refusal, and specifically must not name legacy.
  assert.notEqual(closed.code, "declaration_unclassified", JSON.stringify(closed));
});

// verifies: B-ac492e48
test("behavior_unanchored: a behavior this goal captured with an unanchored applies_to path refuses close and is cleared by anchoring it", () => {
  const workspace = initRepo("gdd-anchors-behavior-unanchored-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "behavior-unanchored");

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn now returns a different fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));

  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_unanchored");
  assert.deepEqual(blocked.details.behaviors, [{ behavior_id: captured.behavior_id, path: "src/a.mjs", needs: "anchor" }]);

  const anchored = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(anchored.ok, true, JSON.stringify(anchored));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-ac492e48
test("behavior_unanchored: a missing .json or other-extension applies_to path does not refuse close; a glob still needs file_grain", () => {
  const workspace = initRepo("gdd-anchors-missing-non-jsts-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, "missing-non-jsts");

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn now returns a different fixed value.",
    "--applies-to", "src/a.mjs",
    "--applies-to", "data/removed.json",
    "--applies-to", "notes/removed.txt",
    "--applies-to", "bin/removed",
    "--applies-to", "src/*.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const grain = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(grain.ok, true, JSON.stringify(grain));

  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_unanchored");
  assert.deepEqual(blocked.details.behaviors, [{ behavior_id: captured.behavior_id, path: "src/*.mjs", needs: "file_grain_reason" }],
    "only the glob is left: none of the three missing paths is asked about");

  const globGrain = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "src/*.mjs|the rule spans every module under src"]);
  assert.equal(globGrain.ok, true, JSON.stringify(globGrain));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

/* -------------------------------------------- governs and verifies as a pair */

const PAIR_BEHAVIOR = { id: "B-aaaaaaaa", applies_to: ["src/a.mjs"] };
const PAIR_GOVERNS = [{ path: "src/a.mjs", line: 3, grain: "declaration", declaration: "changedFn" }];
const PAIR_VERIFIES = [{ path: "test/a.test.mjs", line: 5, test: "changedFn returns 100" }];

// verifies: B-ac492e48
test("behaviorAnchorPairGap: names where a governs anchor sits and the files looked in when no test case verifies it", () => {
  assert.deepEqual(
    behaviorAnchorPairGap(PAIR_BEHAVIOR, { anchors: PAIR_GOVERNS, verified_by: [] }, ["src/a.mjs"]),
    { behavior_id: "B-aaaaaaaa", searched: ["src/a.mjs"], needs: "verifies", governs_at: ["src/a.mjs:3"] });
});

// verifies: B-ac492e48
test("behaviorAnchorPairGap: a verifies with no governs asks for the governs unless file_grain covers every applies_to path", () => {
  const sites = { anchors: [], verified_by: PAIR_VERIFIES };
  assert.deepEqual(behaviorAnchorPairGap(PAIR_BEHAVIOR, sites, ["test/a.test.mjs"]),
    { behavior_id: "B-aaaaaaaa", searched: ["test/a.test.mjs"], needs: "governs", verified_at: ["test/a.test.mjs:5"] });
  const explained = { ...PAIR_BEHAVIOR, file_grain: [{ path: "src/a.mjs", reason: "no single declaration in this file owns this rule" }] };
  assert.equal(behaviorAnchorPairGap(explained, sites, ["test/a.test.mjs"]), null);
  const partly = { ...explained, applies_to: ["src/a.mjs", "src/b.mjs"] };
  assert.equal(behaviorAnchorPairGap(partly, sites, ["test/a.test.mjs"])?.needs, "governs", "one covered path of two explains nothing about the other");
  assert.equal(behaviorAnchorPairGap({ id: "B-aaaaaaaa" }, sites, [])?.needs, "governs", "a record applying to no path has no reason on it");
});

// verifies: B-ac492e48
test("behaviorAnchorPairGap: both kinds, or neither, is no gap", () => {
  assert.equal(behaviorAnchorPairGap(PAIR_BEHAVIOR, { anchors: PAIR_GOVERNS, verified_by: PAIR_VERIFIES }, []), null);
  assert.equal(behaviorAnchorPairGap(PAIR_BEHAVIOR, { anchors: [], verified_by: [] }, []), null);
});

/** A goal that captured a behavior over src/a.mjs, anchored on changedFn, with the behavior's id. */
function pairFixture(prefix, slug) {
  const workspace = initRepo(prefix);
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  commit(workspace, "init source");
  const goalId = startReadyGoal(workspace, slug);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn returns a fixed value.", "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const id = captured.behavior_id;
  write(workspace, "src/a.mjs", `// governs: ${id}\nfunction changedFn() { return 100; }\n`);
  return { workspace, goalId, id };
}

const verifyingTest = (id) => `import test from "node:test";\n\n// verifies: ${id}\ntest("changedFn returns a fixed value", () => {});\n`;

// verifies: B-ac492e48
test("behavior_unverified: a captured behavior with a governs anchor and no verifying test case refuses close, naming where it looked, and is cleared by a test case", () => {
  const { workspace, goalId, id } = pairFixture("gdd-anchors-pair-unverified-", "pair-unverified");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_unverified");
  assert.deepEqual(blocked.details.behaviors, [{
    behavior_id: id, searched: ["src/a.mjs"], needs: "verifies", governs_at: ["src/a.mjs:1"],
  }]);

  write(workspace, "test/a.test.mjs", verifyingTest(id));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.notEqual(closed.code, "behavior_unverified", JSON.stringify(closed));
  assert.notEqual(closed.code, "behavior_ungoverned", JSON.stringify(closed));
});

// verifies: B-ac492e48
test("behavior_ungoverned: a verifies anchor with no governs anchor anywhere refuses close unless file_grain explains every path", () => {
  const { workspace, goalId, id } = pairFixture("gdd-anchors-pair-ungoverned-", "pair-ungoverned");
  // The governs anchor goes, along with the file it sat in: applies_to now
  // names a path nothing anchors, which behavior_unanchored does not ask about.
  execFileSync("git", ["-C", workspace, "rm", "--quiet", "-f", "src/a.mjs"]);
  write(workspace, "test/a.test.mjs", verifyingTest(id));
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "test/a.test.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_ungoverned");
  assert.deepEqual(blocked.details.behaviors, [{
    behavior_id: id, searched: ["test/a.test.mjs"], needs: "governs", verified_at: ["test/a.test.mjs:4"],
  }]);

  const explained = gdd(workspace, ["behavior", "amend", "--behavior", id,
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(explained.ok, true, JSON.stringify(explained));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "test/a.test.mjs"]);
  assert.notEqual(closed.code, "behavior_ungoverned", JSON.stringify(closed));
});

/* ============================================================= distribution-owned paths, via `gdd goal close` */

// verifies: B-825d86ac, B-ac492e48, B-b8f18de9, B-154c1b4f
test("goal close: a changed distribution file carrying a dangling anchor does not refuse close in an adopter repository", () => {
  const workspace = initRepo("gdd-anchors-distribution-changed-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  // A file the distribution installs, carrying an anchor the process-source
  // catalog would recognise but this adopter's `.gdd/behaviors` never will.
  // The adopter cannot edit it -- the next `gdd install` overwrites it either
  // way -- so it must never be the reason a close refuses.
  write(workspace, ".gdd-app/shipped.mjs", "// governs: B-deadbeef\nfunction shipped() { return 1; }\n");
  commit(workspace, "init source, plus a shipped .gdd-app file anchored to a process-source-only id");
  const goalId = startReadyGoal(workspace, "adopter-distribution-changed");

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn now returns a different fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const anchored = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(anchored.ok, true, JSON.stringify(anchored));

  // Before the fix this refused anchor_unknown_behavior, naming a file this
  // repository is forbidden to edit.
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId,
    "--changed", "src/a.mjs", "--changed", ".gdd-app/shipped.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-825d86ac, B-ac492e48, B-b8f18de9, B-154c1b4f
test("goal close: a goal changing only a non-distribution file closes normally in an adopter repository that also ships a distribution file with a dangling anchor", () => {
  const workspace = initRepo("gdd-anchors-distribution-untouched-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  write(workspace, ".gdd-controller/lib/fixture.mjs", "// governs: B-deadbeef\nfunction shipped() { return 1; }\n");
  commit(workspace, "init source, plus a shipped distribution file with a dangling anchor");
  const goalId = startReadyGoal(workspace, "adopter-distribution-untouched");

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn now returns a different fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const anchored = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(anchored.ok, true, JSON.stringify(anchored));

  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

/**
 * `.claude/skills/`, `.claude/agents/`, and their siblings across other
 * clients are shared directories: the distribution writes specific files
 * into them (a shipped skill's `SKILL.md`, a shipped agent's markdown), but
 * an adopter also keeps their OWN skills and agents there. WORK-0027: before
 * this fix, `distributionPathPrefixes` treated the whole directory as
 * distribution-owned, so an adopter's own code under it silently escaped
 * `declaration_unclassified` and `behavior_unanchored` the same way code
 * under `.gdd-controller/` legitimately does. These verify the adopter's own
 * files are NOT exempt, while a file the distribution actually ships still
 * is.
 */

// verifies: B-154c1b4f
test("goal close: an adopter's own script under .claude/skills/ (a shared directory, not a distribution-owned one) still refuses declaration_unclassified", () => {
  const workspace = initRepo("gdd-anchors-adopter-own-skill-");
  gdd(workspace, ["init"]);
  write(workspace, ".claude/skills/my-own-skill/run.mjs", "// governs: none\nfunction seed() { return 1; }\n");
  commit(workspace, "init source, including the adopter's own skill script");
  const goalId = startReadyGoal(workspace, "adopter-own-skill-unclassified");

  write(workspace, ".claude/skills/my-own-skill/run.mjs",
    "// governs: none\nfunction seed() { return 1; }\nfunction totallyUnclassified() { return 2; }\n");
  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", ".claude/skills/my-own-skill/run.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations,
    [{ path: ".claude/skills/my-own-skill/run.mjs", line: 3, name: "function totallyUnclassified" }]);
});

// verifies: B-154c1b4f
test("goal close: an adopter's own script under .claude/agents/ (a shared directory, not a distribution-owned one) still refuses behavior_unanchored", () => {
  const workspace = initRepo("gdd-anchors-adopter-own-agent-");
  gdd(workspace, ["init"]);
  write(workspace, ".claude/agents/helper.mjs", "// governs: none\nfunction seed() { return 1; }\n");
  commit(workspace, "init source, including the adopter's own agent script");
  const goalId = startReadyGoal(workspace, "adopter-own-agent-unanchored");

  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "The helper script exposes a seed entry point.",
    "--applies-to", ".claude/agents/helper.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));

  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", ".claude/agents/helper.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_unanchored");
  assert.deepEqual(blocked.details.behaviors,
    [{ behavior_id: captured.behavior_id, path: ".claude/agents/helper.mjs", needs: "anchor" }]);
});

// verifies: B-154c1b4f
test("goal close: a skill file the distribution actually ships under .claude/skills/ is exempt from behavior_unanchored in an adopter", () => {
  const workspace = initRepo("gdd-anchors-adopter-shipped-skill-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  // A shipped skill file, unmodified from what `gdd install` would write, and
  // carrying no anchor comment of its own. This is a real path this process
  // ships (see .gdd-controller/interfaces/commands/ro.md),
  // not a stand-in -- so the exact-file list must recognise it by name.
  write(workspace, ".claude/skills/ro/SKILL.md", "---\nname: ro\ndescription: fixture\n---\n\nfixture body\n");
  commit(workspace, "init source, plus a shipped skill file with no anchor");
  const goalId = startReadyGoal(workspace, "adopter-shipped-skill-exempt");

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn now returns a different fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const anchored = gdd(workspace, ["behavior", "amend", "--behavior", captured.behavior_id,
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(anchored.ok, true, JSON.stringify(anchored));

  // A second behavior applying to the shipped skill file itself, with no
  // anchor: must not refuse, the same way the .gdd-app/.gdd-controller tests
  // above do not.
  const shippedBehavior = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "The shipped ro skill exists as a fixture.",
    "--applies-to", ".claude/skills/ro/SKILL.md"]);
  assert.equal(shippedBehavior.ok, true, JSON.stringify(shippedBehavior));

  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
});

// verifies: B-b6b0b8a2
test("declaration_unclassified: after the goal branch merges main, a declaration main added is not the goal's to classify, and the goal's own still is", () => {
  const workspace = initRepo("gdd-anchors-merged-main-");
  gdd(workspace, ["init"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction old() { return 1; }\n");
  commit(workspace, "init source");
  execFileSync("git", ["-C", workspace, "branch", "-M", "main"]);
  const goalId = startReadyGoal(workspace, "declaration-merged-main");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "goal/merged-main"]);
  write(workspace, "src/a.mjs", "// governs: none\nfunction old() { return 1; }\nfunction fromGoal() { return 2; }\n");
  commit(workspace, "goal work");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "main"]);
  write(workspace, "src/a.mjs", "function fromMain() { return 0; }\n// governs: none\nfunction old() { return 1; }\n");
  commit(workspace, "main moves on");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/merged-main"]);
  execFileSync("git", ["-C", workspace, "merge", "--quiet", "--no-edit", "main"]);

  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "declaration_unclassified");
  assert.deepEqual(blocked.details.declarations.map((row) => row.name), ["function fromGoal"]);
});
