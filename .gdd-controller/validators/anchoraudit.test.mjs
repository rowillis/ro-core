// Process designer: Rodney Willis
// `gdd audit --anchors` and `gdd anchors propose` -- the migration aids S11
// describes in .gdd/plans/2026-09-every-behavior-anchored-and-consistent-and-
// close.md. Both commands are read-only over the whole repository (or the
// `--path` prefixes given): they report the gaps a migrating repository still
// owes the catalog, and rank candidates for an agent to judge by hand, but
// never write anything themselves.
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { repoKind } from "../lib/bundle.mjs";

/* ------------------------------------------------------- shared fixtures */

function initRepo(prefix) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "a@b.com"]);
  execFileSync("git", ["-C", workspace, "config", "user.name", "A"]);
  return workspace;
}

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

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-09-11T12:00:00Z" } = {}) {
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  // The full-repository smoke tests below can produce a multi-megabyte
  // payload (every unclassified declaration, times up to 5 candidates each),
  // well past spawnSync's 1MB default maxBuffer.
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

/**
 * Every file's repository-relative path paired with a hash of its content,
 * across the whole workspace including `.git` (a write leaking into git's
 * own internals is exactly as much a violation as one leaking into the
 * working tree), joined and hashed once more into a single digest. Two
 * digests taken before and after a command differ if the command created,
 * removed, renamed, or edited a single byte anywhere in the tree.
 */
function treeHash(root) {
  const rows = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "" || entry === "." || entry === "..") continue;
      const absolute = join(dir, entry);
      const stat = statSync(absolute);
      const relativePath = relative(root, absolute);
      if (stat.isDirectory()) { walk(absolute); continue; }
      if (stat.isSymbolicLink()) continue;
      const content = readFileSync(absolute);
      rows.push(`${relativePath}\0${createHash("sha256").update(content).digest("hex")}`);
    }
  };
  walk(root);
  rows.sort();
  return createHash("sha256").update(rows.join("\n")).digest("hex");
}

function assertWritesNothing(workspace, action) {
  const before = treeHash(workspace);
  action();
  const after = treeHash(workspace);
  assert.equal(after, before);
}

// verifies: B-d9fd1ddf, B-f43ba032
test("read-only observation detects edits to already untracked records", () => {
  const workspace = initRepo("gdd-anchor-observation-edit-");
  write(workspace, "record.json", "before");
  assert.throws(() => assertWritesNothing(workspace, () => {
    write(workspace, "record.json", "after");
  }), { code: "ERR_ASSERTION" });
  assert.throws(() => assertWritesNothing(workspace, () => {
    rmSync(join(workspace, "record.json"));
  }), { code: "ERR_ASSERTION" });
  assert.throws(() => assertWritesNothing(workspace, () => {
    write(workspace, "new-record.json", "created");
  }), { code: "ERR_ASSERTION" });
  const otherWorkspace = initRepo("gdd-anchor-observation-outside-");
  assertWritesNothing(workspace, () => {
    write(otherWorkspace, "unrelated.json", "concurrent activity");
  });
});

/**
 * A behavior with a statement carrying tokens a declaration can be scored
 * against: a refusal-code-shaped word (`fixture_refusal_code`) and a
 * command-name-shaped phrase (`fixture command name`), both distinctive
 * enough that a real repository's catalog cannot accidentally supply a
 * better-scoring match.
 */
function captureFixtureBehavior(workspace, appliesTo) {
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", "When fixture_refusal_code fires, the fixture command name explains why.",
    "--applies-to", appliesTo]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured.behavior_id;
}

/* ============================================================= audit --anchors */

// verifies: B-f43ba032
test("audit --anchors: unclassified is populated by a fixture with a bare declaration, empty when classified", () => {
  const workspace = initRepo("gdd-anchoraudit-unclassified-");
  write(workspace, "src/bare.mjs", "function bare() {\n  return 1;\n}\n");
  commit(workspace, "add an unclassified declaration");

  const before = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.deepEqual(before.unclassified, [{ path: "src/bare.mjs", line: 1, name: "function bare" }]);
  assert.equal(before.counts.unclassified, 1);

  write(workspace, "src/bare.mjs", "// governs: none\nfunction bare() {\n  return 1;\n}\n");
  commit(workspace, "classify it");
  const after = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.deepEqual(after.unclassified, []);
  assert.equal(after.counts.unclassified, 0);
});

// verifies: B-f43ba032
test("audit --anchors: unclassified exempts import, reexport and exports", () => {
  const workspace = initRepo("gdd-anchoraudit-exempt-");
  write(workspace, "src/lib.mjs", "// governs: none\nexport const x = 1;\n");
  write(workspace, "src/reexport.mjs", "export { x } from \"./lib.mjs\";\n");
  write(workspace, "src/imports.mjs", "import { x } from \"./lib.mjs\";\nexport { x };\n");
  commit(workspace, "add exempt-kind declarations only");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.unclassified, []);
});

// verifies: B-f43ba032
test("audit --anchors: unanchored is populated by an active behavior with no anchor, empty once anchored", () => {
  const workspace = initRepo("gdd-anchoraudit-unanchored-");
  write(workspace, "src/target.mjs", "function target() {\n  return 1;\n}\n");
  commit(workspace, "add the file a behavior will apply to");
  const behaviorId = captureFixtureBehavior(workspace, "src/target.mjs");

  const before = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.deepEqual(before.unanchored, [{ behavior_id: behaviorId, path: "src/target.mjs", needs: "anchor" }]);

  write(workspace, "src/target.mjs", `// governs: ${behaviorId}\nfunction target() {\n  return 1;\n}\n`);
  commit(workspace, "anchor it");
  const after = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.deepEqual(after.unanchored.filter((row) => row.behavior_id === behaviorId), []);
});

// verifies: B-f43ba032
test("audit --anchors: malformed is populated by a bad governs comment, empty when fixed", () => {
  const workspace = initRepo("gdd-anchoraudit-malformed-");
  write(workspace, "src/bad.mjs", "// governs: not-a-behavior-id\nfunction bad() {\n  return 1;\n}\n");
  commit(workspace, "add a malformed anchor comment");

  const before = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.deepEqual(before.malformed, [{ path: "src/bad.mjs", line: 1, text: "// governs: not-a-behavior-id" }]);

  write(workspace, "src/bad.mjs", "// governs: none\nfunction bad() {\n  return 1;\n}\n");
  commit(workspace, "fix it");
  const after = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.deepEqual(after.malformed, []);
});

// verifies: B-f43ba032
test("audit --anchors: dangling reports an anchor naming an unknown id, and one naming a retired behavior", () => {
  const workspace = initRepo("gdd-anchoraudit-dangling-");
  write(workspace, "src/unknown.mjs", "// governs: B-deadbeef\nfunction unknown() {\n  return 1;\n}\n");
  commit(workspace, "anchor a behavior id that does not exist");

  const withUnknown = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(withUnknown.ok, true, JSON.stringify(withUnknown));
  assert.deepEqual(withUnknown.dangling,
    [{ path: "src/unknown.mjs", line: 1, behavior_id: "B-deadbeef", why: "unknown" }]);

  const behaviorId = captureFixtureBehavior(workspace, "src/retired.mjs");
  write(workspace, "src/retired.mjs", `// governs: ${behaviorId}\nfunction retired() {\n  return 1;\n}\n`);
  commit(workspace, "add and anchor a behavior that will be retired");
  const removed = gdd(workspace, ["behavior", "remove", "--behavior", behaviorId,
    "--reason", "superseded by a later fixture behaviour", "--approved-by", "tester"]);
  assert.equal(removed.ok, true, JSON.stringify(removed));

  const withBoth = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(withBoth.ok, true, JSON.stringify(withBoth));
  assert.deepEqual(withBoth.dangling.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: "src/retired.mjs", line: 1, behavior_id: behaviorId, why: "retired" },
    { path: "src/unknown.mjs", line: 1, behavior_id: "B-deadbeef", why: "unknown" },
  ]);

  write(workspace, "src/unknown.mjs", "// governs: none\nfunction unknown() {\n  return 1;\n}\n");
  write(workspace, "src/retired.mjs", "// governs: none\nfunction retired() {\n  return 1;\n}\n");
  commit(workspace, "drop the dangling anchors");
  const fixed = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  assert.deepEqual(fixed.dangling, []);
});

// verifies: B-f43ba032
test("audit --anchors: unsplittable reports a jsx file and a lex failure, empty when the file splits or is removed", () => {
  const workspace = initRepo("gdd-anchoraudit-unsplittable-");
  write(workspace, "src/comp.jsx", "export default function Comp() { return <div/>; }\n");
  write(workspace, "src/broken.mjs", "function broken() {\n  const s = \"unterminated;\n}\n");
  commit(workspace, "add files that cannot split");

  const before = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(before.ok, true, JSON.stringify(before));
  const byPath = Object.fromEntries(before.unsplittable.map((row) => [row.path, row.reason]));
  assert.equal(byPath["src/comp.jsx"], "jsx_not_checkable");
  assert.equal(byPath["src/broken.mjs"], "lex_failed");

  write(workspace, "src/broken.mjs", "// governs: none\nfunction broken() {\n  return 1;\n}\n");
  commit(workspace, "fix the lex failure");
  const afterFix = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(afterFix.unsplittable.some((row) => row.path === "src/broken.mjs"), false);
});

// verifies: B-f43ba032
test("audit --anchors: groups counts a governs set shared by two or more declarations, deduplicated by id set", () => {
  const workspace = initRepo("gdd-anchoraudit-groups-");
  const first = captureFixtureBehavior(workspace, "src/pair.mjs");
  const secondCaptured = gdd(workspace, ["behavior", "capture",
    "--statement", "A second fixture behaviour sharing a declaration with the first.",
    "--applies-to", "src/pair.mjs"]);
  assert.equal(secondCaptured.ok, true, JSON.stringify(secondCaptured));
  const second = secondCaptured.behavior_id;
  const ids = [first, second].sort().join(", ");
  write(workspace, "src/pair.mjs",
    `// governs: ${ids}\nfunction one() {\n  return 1;\n}\n\n// governs: ${ids}\nfunction two() {\n  return 2;\n}\n`);
  commit(workspace, "two declarations sharing one governs set");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.groups, { count: 1, largest_group_size: 2 });
});

// verifies: B-f43ba032
test("audit --anchors: --path narrows every list to the given prefixes", () => {
  const workspace = initRepo("gdd-anchoraudit-path-");
  write(workspace, "keep/bare.mjs", "function bare() {\n  return 1;\n}\n");
  write(workspace, "skip/bare.mjs", "function bare() {\n  return 1;\n}\n");
  commit(workspace, "two identical unclassified declarations under different prefixes");

  const narrowed = gdd(workspace, ["audit", "--anchors", "--path", "keep"]);
  assert.equal(narrowed.ok, true, JSON.stringify(narrowed));
  assert.deepEqual(narrowed.unclassified, [{ path: "keep/bare.mjs", line: 1, name: "function bare" }]);

  const whole = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(whole.unclassified.length, 2);
});

// verifies: B-f43ba032
test("audit --anchors: unanchored lists a tracked applies_to file and leaves out an untracked one", () => {
  const workspace = initRepo("gdd-anchoraudit-untracked-");
  const behaviorId = captureFixtureBehavior(workspace, "src/tracked.mjs");
  const appended = gdd(workspace, ["behavior", "amend", "--behavior", behaviorId,
    "--applies-to", "src/tracked.mjs", "--applies-to", "src/untracked.mjs"]);
  assert.equal(appended.ok, true, JSON.stringify(appended));
  write(workspace, "src/tracked.mjs", "// governs: none\nfunction tracked() {\n  return 1;\n}\n");
  write(workspace, "src/untracked.mjs", "// governs: none\nfunction untracked() {\n  return 1;\n}\n");
  execFileSync("git", ["-C", workspace, "add", "src/tracked.mjs"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", "track one of the two files"]);

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.unanchored, [{ behavior_id: behaviorId, path: "src/tracked.mjs", needs: "anchor" }]);
  assert.equal(result.counts.unanchored, 1);
});

// verifies: B-f43ba032
test("audit --anchors: equivalent tracked applies_to spellings retain diagnostics", () => {
  const workspace = initRepo("gdd-anchoraudit-equivalent-");
  const files = ["src/tracked.mjs", "./src/tracked.mjs", "././src/tracked.mjs",
    "src/./tracked.mjs", "src//tracked.mjs", "src/../src/tracked.mjs"];
  const directories = ["src", "./src", "src/", "./src/", "././src//", "src/.", "src/../src", ".", "./", "./."];
  const entries = [...files, ...directories];
  const behaviorId = captureFixtureBehavior(workspace, entries[0]);
  const amended = gdd(workspace, ["behavior", "amend", "--behavior", behaviorId,
    ...entries.flatMap((entry) => ["--applies-to", entry])]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  write(workspace, "src/tracked.mjs", "// governs: none\nfunction tracked() {\n  return 1;\n}\n");
  commit(workspace, "tracked content with equivalent behavior paths");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.unanchored, entries.map((path) => ({
    behavior_id: behaviorId, path, needs: files.includes(path) ? "anchor" : "file_grain_reason",
  })));
  assert.equal(result.counts.unanchored, entries.length);
});

// verifies: B-f43ba032, B-d9fd1ddf
test("audit and proposals: equivalent applies_to spellings survive scoped prefix filtering", () => {
  const workspace = initRepo("gdd-anchor-scoped-equivalent-");
  const files = ["src/tracked.mjs", "./src/tracked.mjs", "src/./tracked.mjs",
    "src//tracked.mjs", "src/../src/tracked.mjs"];
  const entries = [...files, "src/", "./src/", "src/.", "src/*.mjs", "./src/*.mjs", "src/*/../*.mjs", "skip/tracked.mjs"];
  const behaviorId = captureFixtureBehavior(workspace, files[0]);
  const amended = gdd(workspace, ["behavior", "amend", "--behavior", behaviorId,
    ...entries.flatMap((entry) => ["--applies-to", entry])]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  write(workspace, "src/tracked.mjs", "// governs: none\nfunction tracked() { return 'fixture_refusal_code'; }\n");
  write(workspace, "skip/tracked.mjs", "// governs: none\nfunction tracked() { return 2; }\n");
  commit(workspace, "equivalent paths inside and outside the requested prefix");
  const before = treeHash(workspace);
  for (const prefix of ["src", "./src/", "src/.", "src/../src", "src//"]) {
    const audit = gdd(workspace, ["audit", "--anchors", "--path", prefix]);
    assert.equal(audit.ok, true, JSON.stringify(audit));
    assert.deepEqual(audit.unanchored, entries.slice(0, -1).map((path) => ({
      behavior_id: behaviorId, path, needs: files.includes(path) ? "anchor" : "file_grain_reason",
    })), prefix);
    const proposals = gdd(workspace, ["anchors", "propose", "--path", prefix]);
    assert.equal(proposals.ok, true, JSON.stringify(proposals));
    assert.deepEqual(proposals.unanchored.map((row) => row.path), files, prefix);
    assert.ok(proposals.unanchored.every((row) => row.candidates.length > 0), prefix);
  }
  const exact = gdd(workspace, ["audit", "--anchors", "--path", "src/tracked.mjs"]);
  assert.deepEqual(exact.unanchored.map((row) => row.path), files);
  assert.equal(treeHash(workspace), before);
});

// verifies: B-f43ba032, B-d9fd1ddf, B-154c1b4f
test("audit and proposals: equivalent distribution paths stay excluded only in adopters", () => {
  const workspace = initRepo("gdd-anchor-equivalent-distribution-");
  const entries = [".gdd-controller/lib/fixture.mjs", "./.gdd-controller/lib/fixture.mjs",
    ".gdd-controller//lib/fixture.mjs", ".gdd-controller/lib/../lib/fixture.mjs",
    ".claude/skills/ro/SKILL.md", "./.claude/skills/ro/SKILL.md",
    "./.claude/skills/my-own-skill/run.mjs"];
  const behaviorId = captureFixtureBehavior(workspace, entries[0]);
  const amended = gdd(workspace, ["behavior", "amend", "--behavior", behaviorId,
    ...entries.flatMap((entry) => ["--applies-to", entry])]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  write(workspace, entries[0], "// governs: none\nfunction tracked() { return 1; }\n");
  write(workspace, entries[4], "shipped skill\n");
  write(workspace, entries[6], "// governs: none\nfunction tracked() { return 1; }\n");
  commit(workspace, "installed files and an adopter-owned file");
  const before = treeHash(workspace);
  for (const args of [["audit", "--anchors"], ["anchors", "propose"]]) {
    const result = gdd(workspace, args);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.unanchored.map((row) => row.path), [entries[6]]);
  }
  assert.equal(treeHash(workspace), before);
  write(workspace, ".gdd-source.json", `${JSON.stringify({ process_source: ".gdd-controller" })}\n`);
  for (const args of [["audit", "--anchors"], ["anchors", "propose"]]) {
    const result = gdd(workspace, args);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.unanchored.map((row) => row.path), entries);
  }
});

// verifies: B-f43ba032
test("audit --anchors: equivalent untracked paths stay excluded while globs and missing paths retain their behavior", () => {
  const workspace = initRepo("gdd-anchoraudit-equivalent-exclusions-");
  const entries = ["loose/file.mjs", "./loose/file.mjs", "loose/./file.mjs", "loose//file.mjs", "loose/../loose/file.mjs",
    "loose", "./loose", "loose/", "./loose/", "loose/.",
    "src/*.mjs", "./src/*.mjs", "missing.mjs", "./missing.mjs", "missing/", "./missing/"];
  const behaviorId = captureFixtureBehavior(workspace, entries[0]);
  const amended = gdd(workspace, ["behavior", "amend", "--behavior", behaviorId,
    ...entries.flatMap((entry) => ["--applies-to", entry])]);
  assert.equal(amended.ok, true, JSON.stringify(amended));
  write(workspace, "src/tracked.mjs", "// governs: none\nfunction tracked() {\n  return 1;\n}\n");
  commit(workspace, "tracked content outside the untracked directory");
  write(workspace, "loose/file.mjs", "// governs: none\nfunction loose() {\n  return 1;\n}\n");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.unanchored, ["src/*.mjs", "./src/*.mjs"].map((path) => ({
    behavior_id: behaviorId, path, needs: "file_grain_reason",
  })));
  assert.equal(result.counts.unanchored, 2);
});

// verifies: B-f43ba032
test("audit --anchors: --path . and ./ match the whole repository, and ./keep matches keep", () => {
  const workspace = initRepo("gdd-anchoraudit-dot-path-");
  write(workspace, "keep/bare.mjs", "function bare() {\n  return 1;\n}\n");
  write(workspace, "skip/bare.mjs", "function bare() {\n  return 1;\n}\n");
  const behaviorId = captureFixtureBehavior(workspace, "keep/bare.mjs");
  commit(workspace, "two unclassified declarations and a behavior applying to one of them");

  const whole = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(whole.ok, true, JSON.stringify(whole));
  assert.equal(whole.unclassified.length, 2);
  for (const prefix of [".", "./", "./."]) {
    const dotted = gdd(workspace, ["audit", "--anchors", "--path", prefix]);
    assert.equal(dotted.ok, true, JSON.stringify(dotted));
    assert.deepEqual(dotted.unclassified, whole.unclassified, `--path ${prefix}`);
    assert.deepEqual(dotted.unanchored, [{ behavior_id: behaviorId, path: "keep/bare.mjs", needs: "anchor" }], `--path ${prefix}`);
  }
  const keep = gdd(workspace, ["audit", "--anchors", "--path", "./keep/"]);
  assert.equal(keep.ok, true, JSON.stringify(keep));
  assert.deepEqual(keep.unclassified, [{ path: "keep/bare.mjs", line: 1, name: "function bare" }]);
  assert.deepEqual(keep.unanchored, [{ behavior_id: behaviorId, path: "keep/bare.mjs", needs: "anchor" }]);
});

// verifies: B-f43ba032
test("audit --anchors: a tracked JS file missing from the working tree is reported as unsplittable, not skipped", () => {
  const workspace = initRepo("gdd-anchoraudit-missing-");
  write(workspace, "src/gone.mjs", "// governs: none\nfunction gone() {\n  return 1;\n}\n");
  write(workspace, "src/here.mjs", "// governs: none\nfunction here() {\n  return 1;\n}\n");
  commit(workspace, "two classified files");
  rmSync(join(workspace, "src/gone.mjs"));

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.unsplittable, [{ path: "src/gone.mjs", reason: "missing_from_working_tree" }]);
  assert.equal(result.counts.unsplittable, 1);
});

// verifies: B-f43ba032
test("audit --anchors: an anchor naming an unparseable behavior record is a dangling row, and the audit still answers", () => {
  const workspace = initRepo("gdd-anchoraudit-unreadable-");
  write(workspace, "src/bad.mjs", "// governs: B-0badf00d\nfunction bad() {\n  return 1;\n}\n");
  write(workspace, "src/null.mjs", "// governs: B-0000f00d\nfunction nil() {\n  return 1;\n}\n");
  write(workspace, "src/bare.mjs", "function bare() {\n  return 1;\n}\n");
  write(workspace, ".gdd/behaviors/B-0badf00d.json", "{ not json\n");
  write(workspace, ".gdd/behaviors/B-0000f00d.json", "null\n");
  commit(workspace, "anchor two behaviors whose records will not parse into a behavior");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.dangling.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: "src/bad.mjs", line: 1, behavior_id: "B-0badf00d", why: "unreadable" },
    { path: "src/null.mjs", line: 1, behavior_id: "B-0000f00d", why: "unreadable" },
  ]);
  assert.deepEqual(result.unclassified, [{ path: "src/bare.mjs", line: 1, name: "function bare" }]);
  assert.equal(result.counts.dangling, 2);
  assert.deepEqual(result.unreadable_behaviors, ["B-0badf00d"]);
});

// verifies: B-f43ba032, B-382b77b1
test("audit --anchors: a behavior record holding conflict markers refuses state_file_conflicted, anchored or not", () => {
  const conflicted = "{\n<<<<<<< HEAD\n  \"status\": \"active\"\n=======\n  \"status\": \"retired\"\n>>>>>>> other-branch\n}\n";
  for (const anchored of [true, false]) {
    const workspace = initRepo(`gdd-anchoraudit-conflicted-${anchored ? "named" : "unnamed"}-`);
    write(workspace, "src/here.mjs", `// governs: ${anchored ? "B-0badf00d" : "none"}\nfunction here() {\n  return 1;\n}\n`);
    write(workspace, ".gdd/behaviors/B-0badf00d.json", conflicted);
    commit(workspace, "a behavior record a merge left conflicted");

    const result = gdd(workspace, ["audit", "--anchors"]);
    assert.equal(result.code, "state_file_conflicted", JSON.stringify(result));
    assert.equal(result.details.path, ".gdd/behaviors/B-0badf00d.json");
    assert.equal(result.details.line, 2);
  }
});

// verifies: B-f43ba032
test("audit --anchors: writes nothing -- a tree hash taken before and after is unchanged", () => {
  const workspace = initRepo("gdd-anchoraudit-writes-nothing-");
  write(workspace, "src/bare.mjs", "function bare() {\n  return 1;\n}\n");
  commit(workspace, "seed a repository with something to report");
  captureFixtureBehavior(workspace, "src/target.mjs");

  const before = treeHash(workspace);
  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const after = treeHash(workspace);
  assert.equal(after, before);
});

/* ============================================================= anchors propose */

// verifies: B-d9fd1ddf
test("anchors propose: unclassified lists candidates for a bare declaration, empty once classified", () => {
  const workspace = initRepo("gdd-anchorpropose-unclassified-");
  const behaviorId = captureFixtureBehavior(workspace, "src/target.mjs");
  write(workspace, "src/target.mjs",
    "function handleFixtureRefusalCode() {\n  throw new Error(\"fixture_refusal_code\");\n}\n");
  commit(workspace, "add an unclassified declaration containing the refusal code literal");

  const before = gdd(workspace, ["anchors", "propose"]);
  assert.equal(before.ok, true, JSON.stringify(before));
  const row = before.unclassified.find((entry) => entry.path === "src/target.mjs");
  assert.ok(row, JSON.stringify(before.unclassified));
  assert.equal(row.candidates[0].behavior_id, behaviorId);
  assert.ok(row.candidates[0].score > 0);
  assert.ok(row.candidates.length <= 5);

  write(workspace, "src/target.mjs",
    `// governs: ${behaviorId}\nfunction handleFixtureRefusalCode() {\n  throw new Error("fixture_refusal_code");\n}\n`);
  commit(workspace, "classify it");
  const after = gdd(workspace, ["anchors", "propose"]);
  assert.equal(after.unclassified.some((entry) => entry.path === "src/target.mjs"), false);
});

// verifies: B-d9fd1ddf
test("anchors propose: unanchored lists candidate declarations in the behavior's own applies_to file", () => {
  const workspace = initRepo("gdd-anchorpropose-unanchored-");
  const behaviorId = captureFixtureBehavior(workspace, "src/target.mjs");
  write(workspace, "src/target.mjs",
    "function unrelated() {\n  return 1;\n}\n\nfunction fixtureCommandName() {\n  return \"fixture command name\";\n}\n");
  commit(workspace, "add candidate declarations for the unanchored behavior");

  const result = gdd(workspace, ["anchors", "propose"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const row = result.unanchored.find((entry) => entry.behavior_id === behaviorId);
  assert.ok(row, JSON.stringify(result.unanchored));
  assert.equal(row.path, "src/target.mjs");
  assert.ok(row.candidates.length >= 1);
  assert.ok(row.candidates.length <= 5);
});

// verifies: B-d9fd1ddf
test("anchors propose: ranks a declaration containing the behavior's refusal-code literal first", () => {
  const workspace = initRepo("gdd-anchorpropose-ranking-");
  const behaviorId = captureFixtureBehavior(workspace, "src/target.mjs");
  write(workspace, "src/target.mjs", [
    "function unrelatedNoise() {",
    "  return 42;",
    "}",
    "",
    "function handlesTheRefusal() {",
    "  throw new Error(\"fixture_refusal_code\");",
    "}",
    "",
  ].join("\n"));
  commit(workspace, "one declaration carries the refusal-code literal, one carries nothing relevant");

  const result = gdd(workspace, ["anchors", "propose"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const row = result.unanchored.find((entry) => entry.behavior_id === behaviorId);
  assert.ok(row, JSON.stringify(result.unanchored));
  assert.equal(row.candidates[0].name, "function handlesTheRefusal");
  assert.ok(row.candidates[0].matched.includes("fixture_refusal_code"));
  if (row.candidates.length > 1) assert.ok(row.candidates[0].score > row.candidates[1].score);
});

// verifies: B-d9fd1ddf
test("anchors propose: a quoted phrase inside a comment is not a string literal", () => {
  const workspace = initRepo("gdd-anchorpropose-comment-quote-");
  const behaviorId = captureFixtureBehavior(workspace, "src/target.mjs");
  write(workspace, "src/target.mjs", [
    "function plainOne() {",
    "  // see \"fixture command name\" and 'fixture_refusal_code' for why",
    "  /* also \"fixture command name\" */",
    "  return 1;",
    "}",
    "",
    "function realOne() {",
    "  return \"fixture command name\";",
    "}",
    "",
  ].join("\n"));
  commit(workspace, "one declaration quotes the literals only in comments, one returns a real literal");

  const result = gdd(workspace, ["anchors", "propose"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const row = result.unanchored.find((entry) => entry.behavior_id === behaviorId);
  assert.ok(row, JSON.stringify(result.unanchored));
  assert.deepEqual(row.candidates.map((candidate) => candidate.name), ["function realOne"], JSON.stringify(row));
  assert.deepEqual(row.candidates[0].matched, ["fixture command name"]);
  assert.equal(row.candidates[0].score, 4);
});

// verifies: B-d9fd1ddf
test("anchors propose: a hyphenated command-name literal such as plan to-goal scores 4", () => {
  const workspace = initRepo("gdd-anchorpropose-hyphen-command-");
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", "Running plan to-goal turns the plan into a goal.",
    "--applies-to", "src/target.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  write(workspace, "src/target.mjs", "function q() {\n  return \"plan to-goal\";\n}\n");
  commit(workspace, "a declaration whose only shared token is a hyphenated command name");

  const result = gdd(workspace, ["anchors", "propose"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const row = result.unanchored.find((entry) => entry.behavior_id === captured.behavior_id);
  assert.ok(row, JSON.stringify(result.unanchored));
  assert.equal(row.candidates.length, 1, JSON.stringify(row));
  assert.deepEqual(row.candidates[0].matched, ["plan to-goal"]);
  assert.equal(row.candidates[0].score, 4);
});

// verifies: B-d9fd1ddf
test("anchors propose: --path . is the whole repository and ./keep/ is keep", () => {
  const workspace = initRepo("gdd-anchorpropose-path-normalized-");
  captureFixtureBehavior(workspace, "keep/target.mjs");
  write(workspace, "keep/target.mjs", "function keepBare() {\n  return 1;\n}\n");
  write(workspace, "skip/bare.mjs", "function skipBare() {\n  return 1;\n}\n");
  commit(workspace, "one file under keep, one under skip");

  const whole = gdd(workspace, ["anchors", "propose"]);
  assert.equal(whole.ok, true, JSON.stringify(whole));
  assert.ok(whole.unclassified.length >= 2 && whole.unanchored.length >= 1, JSON.stringify(whole));
  for (const root of [".", "./", "./."]) {
    const rooted = gdd(workspace, ["anchors", "propose", "--path", root]);
    assert.deepEqual(rooted, whole, `--path ${root}`);
  }
  const keep = gdd(workspace, ["anchors", "propose", "--path", "keep"]);
  assert.ok(keep.unclassified.length >= 1 && keep.unanchored.length >= 1, JSON.stringify(keep));
  for (const spelled of ["./keep", "keep/", "./keep/"]) {
    assert.deepEqual(gdd(workspace, ["anchors", "propose", "--path", spelled]), keep, `--path ${spelled}`);
  }
});

// verifies: B-d9fd1ddf
test("anchors propose: --path narrows both unclassified and unanchored candidates", () => {
  const workspace = initRepo("gdd-anchorpropose-path-");
  const behaviorId = captureFixtureBehavior(workspace, "keep/target.mjs");
  write(workspace, "keep/target.mjs", "function keepBare() {\n  return 1;\n}\n");
  write(workspace, "skip/bare.mjs", "function skipBare() {\n  return 1;\n}\n");
  commit(workspace, "one file under the kept prefix, one under the skipped prefix");

  const narrowed = gdd(workspace, ["anchors", "propose", "--path", "keep"]);
  assert.equal(narrowed.ok, true, JSON.stringify(narrowed));
  assert.equal(narrowed.unclassified.some((entry) => entry.path === "skip/bare.mjs"), false);
  assert.ok(narrowed.unclassified.some((entry) => entry.path === "keep/target.mjs"));
  assert.ok(narrowed.unanchored.every((entry) => entry.path.startsWith("keep/")));
  assert.ok(narrowed.unanchored.some((entry) => entry.behavior_id === behaviorId));

  const whole = gdd(workspace, ["anchors", "propose"]);
  assert.ok(whole.unclassified.some((entry) => entry.path === "skip/bare.mjs"));
});

// verifies: B-d9fd1ddf
test("anchors propose: writes nothing -- a tree hash taken before and after is unchanged", () => {
  const workspace = initRepo("gdd-anchorpropose-writes-nothing-");
  captureFixtureBehavior(workspace, "src/target.mjs");
  write(workspace, "src/target.mjs", "function bare() {\n  return 1;\n}\n");
  commit(workspace, "seed a repository with something to propose against");

  const before = treeHash(workspace);
  const result = gdd(workspace, ["anchors", "propose"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  const after = treeHash(workspace);
  assert.equal(after, before);
});

/* ============================================================= distribution-owned paths */

// verifies: B-f43ba032, B-154c1b4f
test("audit --anchors: a distribution-owned file's dangling anchor is excluded in an adopter, and counted as distribution_skipped", () => {
  const workspace = initRepo("gdd-anchoraudit-distribution-adopter-");
  write(workspace, ".gdd-controller/lib/fixture.mjs",
    "// governs: B-deadbeef\nfunction shipped() {\n  return 1;\n}\n");
  commit(workspace, "add a distribution file anchored to a behavior id this workspace never captured");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.dangling.filter((row) => row.path.startsWith(".gdd-controller/")), []);
  assert.ok(result.distribution_skipped > 0, JSON.stringify(result));
  assert.equal(result.counts.distribution_skipped, result.distribution_skipped);
});

// verifies: B-f43ba032, B-154c1b4f
test("audit --anchors: the same distribution file's dangling anchor IS reported in a process-source repository", () => {
  const workspace = initRepo("gdd-anchoraudit-distribution-process-source-");
  write(workspace, ".gdd-controller/lib/fixture.mjs",
    "// governs: B-deadbeef\nfunction shipped() {\n  return 1;\n}\n");
  write(workspace, ".gdd-source.json", `${JSON.stringify({ process_source: "gdd-fixture" })}\n`);
  commit(workspace, "mark this workspace as the process-source repository");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.dangling,
    [{ path: ".gdd-controller/lib/fixture.mjs", line: 1, behavior_id: "B-deadbeef", why: "unknown" }]);
  assert.equal(result.distribution_skipped, 0);
});

/**
 * `.claude/skills/`, `.claude/agents/`, and their siblings are shared
 * directories -- the distribution writes specific named files into them, but
 * an adopter also keeps their own skills and agents there. WORK-0027: before
 * this fix `distributionPathPrefixes` skipped the whole directory, so an
 * adopter's own code there silently escaped both `unclassified` and
 * `unanchored`. These check the exact-file distinction holds for
 * `audit --anchors` and `anchors propose` too, not only for `goal close`
 * (covered in validators/anchors.test.mjs).
 */

// verifies: B-f43ba032, B-154c1b4f
test("audit --anchors: a shipped skill file the distribution installs under .claude/skills/ is distribution_skipped in an adopter", () => {
  const workspace = initRepo("gdd-anchoraudit-shipped-skill-adopter-");
  // A real path this process ships (see
  // .gdd-controller/interfaces/commands/ro.md), carrying a
  // dangling anchor the process-source catalog would recognise but this
  // adopter's `.gdd/behaviors` never will.
  write(workspace, ".claude/skills/ro/SKILL.md",
    "---\nname: ro\ndescription: fixture\n---\n\n<!-- governs: B-deadbeef -->\nfixture body\n");
  commit(workspace, "add a shipped skill file anchored to a behavior id this workspace never captured");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.dangling.filter((row) => row.path.startsWith(".claude/skills/")), []);
  assert.ok(result.distribution_skipped > 0, JSON.stringify(result));
});

// verifies: B-f43ba032, B-154c1b4f
test("audit --anchors: an adopter's OWN file under .claude/skills/ is NOT distribution_skipped and its unclassified declaration is reported", () => {
  const workspace = initRepo("gdd-anchoraudit-adopter-own-skill-");
  write(workspace, ".claude/skills/my-own-skill/run.mjs",
    "// governs: none\nfunction seed() { return 1; }\nfunction totallyUnclassified() { return 2; }\n");
  commit(workspace, "add the adopter's own skill script, with one unclassified declaration");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(
    result.unclassified.some((row) => row.path === ".claude/skills/my-own-skill/run.mjs" && row.name === "function totallyUnclassified"),
    JSON.stringify(result.unclassified),
  );
});

// verifies: B-f43ba032, B-154c1b4f
test("audit --anchors: an adopter's OWN file under .claude/agents/ is NOT distribution_skipped and its unanchored behavior is reported", () => {
  const workspace = initRepo("gdd-anchoraudit-adopter-own-agent-");
  write(workspace, ".claude/agents/helper.mjs", "// governs: none\nfunction seed() { return 1; }\n");
  commit(workspace, "add the adopter's own agent script");
  const captured = gdd(workspace, ["behavior", "capture",
    "--statement", "The helper script exposes a seed entry point.",
    "--applies-to", ".claude/agents/helper.mjs"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(
    result.unanchored.some((row) => row.behavior_id === captured.behavior_id && row.path === ".claude/agents/helper.mjs"),
    JSON.stringify(result.unanchored),
  );
});

// verifies: B-f43ba032, B-154c1b4f
test("audit --anchors: the process-source repository still reports an unclassified declaration under .claude/skills/", () => {
  const workspace = initRepo("gdd-anchoraudit-process-source-own-skill-");
  write(workspace, ".claude/skills/my-own-skill/run.mjs",
    "// governs: none\nfunction seed() { return 1; }\nfunction totallyUnclassified() { return 2; }\n");
  write(workspace, ".gdd-source.json", `${JSON.stringify({ process_source: "gdd-fixture" })}\n`);
  commit(workspace, "mark this workspace as the process-source repository");

  const result = gdd(workspace, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(
    result.unclassified.some((row) => row.path === ".claude/skills/my-own-skill/run.mjs" && row.name === "function totallyUnclassified"),
    JSON.stringify(result.unclassified),
  );
  assert.equal(result.distribution_skipped, 0);
});

// verifies: B-d9fd1ddf, B-154c1b4f
test("anchors propose: an adopter's OWN file under .claude/skills/ is proposed against, not skipped", () => {
  const workspace = initRepo("gdd-anchorpropose-adopter-own-skill-");
  captureFixtureBehavior(workspace, ".claude/skills/my-own-skill/run.mjs");
  write(workspace, ".claude/skills/my-own-skill/run.mjs", "function bare() {\n  return 1;\n}\n");
  commit(workspace, "seed the adopter's own skill script with something to propose against");

  const result = gdd(workspace, ["anchors", "propose"]);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.ok(result.unclassified.some((entry) => entry.path === ".claude/skills/my-own-skill/run.mjs"));
});

/* ============================================================= smoke tests against this repository */

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// The smoke tests judge the process source's own tree and use its git status;
// an adopter's tree (which need not even be a git repository) is not theirs to
// judge, so without the process-source marker they skip with this reason.
function skipOutsideProcessSource(t, root) {
  if (repoKind(root).kind === "process_source") return false;
  t.skip("smoke test of the process source's own tree; this repository has no .gdd-source.json");
  return true;
}

// verifies: B-f43ba032
test("audit --anchors: smoke test against this repository is ok:true with numeric counts", (t) => {
  if (skipOutsideProcessSource(t, REPO_ROOT)) return;
  const result = gdd(REPO_ROOT, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 2000));
  assert.equal(result.command, "audit");
  for (const list of ["unclassified", "unanchored", "malformed", "dangling", "unsplittable"]) {
    assert.ok(Array.isArray(result[list]), `${list} is not an array`);
    assert.equal(typeof result.counts[list], "number");
    assert.equal(result.counts[list], result[list].length);
  }
  assert.equal(typeof result.groups.count, "number");
  assert.equal(typeof result.groups.largest_group_size, "number");
});

// verifies: B-f43ba032
test("audit --anchors: process-source repository reports zero unclassified, unanchored, malformed, dangling, and unsplittable declarations", (t) => {
  if (skipOutsideProcessSource(t, REPO_ROOT)) return;
  const result = gdd(REPO_ROOT, ["audit", "--anchors"]);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 2000));
  for (const list of ["unclassified", "unanchored", "malformed", "dangling", "unsplittable"]) {
    assert.equal(result.counts[list], 0, `${list}: ${JSON.stringify(result[list])}`);
    assert.deepEqual(result[list], [], list);
  }
});

// verifies: B-73038586
test("audit --anchors: process-source repository keeps exact six intentional test_unverified cases with zero malformed or test-file dangling anchors", (t) => {
  if (skipOutsideProcessSource(t, REPO_ROOT)) return;
  const result = gdd(REPO_ROOT, ["audit", "--anchors", "--json"]);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 2000));
  assert.equal(result.counts.test_unverified, 6, JSON.stringify(result.test_unverified));
  assert.deepEqual(
    result.test_unverified.map((row) => row.path).sort(),
    [
      ".gdd-app/test/nowrite.test.mjs",
      ".gdd-app/test/server.test.mjs",
      ".gdd-app/test/server.test.mjs",
      ".gdd-controller/validators/gdd.test.mjs",
      ".gdd-controller/validators/models-local.test.mjs",
      ".gdd-controller/validators/validate.test.mjs",
    ],
  );
  assert.deepEqual(result.malformed, []);
  assert.equal(result.counts.malformed, 0);
  assert.deepEqual(result.governs_in_test_file, []);
  assert.equal(result.counts.governs_in_test_file, 0);
  assert.equal(result.counts.test_file_unscannable, 0);
  assert.deepEqual(
    result.dangling.filter(
      (row) => row.path.startsWith(".gdd-controller/validators/") || row.path.startsWith(".gdd-app/test/"),
    ),
    [],
  );
});

// verifies: B-d9fd1ddf
test("anchors propose: smoke test against this repository is ok:true with array shapes", (t) => {
  if (skipOutsideProcessSource(t, REPO_ROOT)) return;
  const result = gdd(REPO_ROOT, ["anchors", "propose"]);
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 2000));
  assert.equal(result.command, "anchors propose");
  assert.ok(Array.isArray(result.unclassified));
  assert.ok(Array.isArray(result.unanchored));
  for (const row of result.unclassified.slice(0, 20)) {
    assert.equal(typeof row.path, "string");
    assert.equal(typeof row.line, "number");
    assert.equal(typeof row.name, "string");
    assert.ok(Array.isArray(row.candidates));
    assert.ok(row.candidates.length <= 5);
  }
  for (const row of result.unanchored.slice(0, 20)) {
    assert.equal(typeof row.behavior_id, "string");
    assert.equal(typeof row.path, "string");
    assert.ok(Array.isArray(row.candidates));
    assert.ok(row.candidates.length <= 5);
  }
});

// verifies: B-d9fd1ddf, B-f43ba032
test("audit --anchors and anchors propose: isolated process-source smoke preserves test-run records and all bytes", () => {
  // The active checkout can change while sibling tests or a coordinator run.
  // Observe a private tree so a difference belongs to these commands. Keep
  // the two real-repository shape smoke tests above, without attributing
  // unrelated checkout activity to them.
  const workspace = initRepo("gdd-anchor-smoke-readonly-");
  write(workspace, ".gdd-source.json", JSON.stringify({ process_source: ".gdd-controller" }));
  write(workspace, "src/target.mjs", "function bare() { return 1; }\n");
  commit(workspace, "seed process-source smoke");
  captureFixtureBehavior(workspace, "src/target.mjs");
  for (const stamp of ["151717", "160821", "164922"]) {
    const id = `RUN-20261019T${stamp}Z-717f43ed`;
    write(workspace, `.gdd/test-runs/${id}.json`, JSON.stringify({ id, kind: "all", started_at: `2026-10-19T${stamp.slice(0, 2)}:${stamp.slice(2, 4)}:${stamp.slice(4)}Z` }));
    write(workspace, `.gdd/test-runs/${id}.log`, "retained test output\n");
  }
  for (const args of [["audit", "--anchors"], ["anchors", "propose"]]) {
    assertWritesNothing(workspace, () => {
      const result = gdd(workspace, args);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.ok(result.unclassified.some(row => row.path === "src/target.mjs"));
    });
  }
});

// verifies: B-34b30cc0
test("the smoke tests skip in an adopter that is not a git repository and has no .gdd-source.json", () => {
  const adopter = fixtureDir("gdd-anchoraudit-adopter-");
  let skipped = null;
  assert.equal(skipOutsideProcessSource({ skip: (reason) => { skipped = reason; } }, adopter), true);
  assert.match(skipped, /\.gdd-source\.json/);
  // A marker in no recognized form -- not JSON, or JSON without process_source -- is no marker.
  for (const text of ["not json", "{}", JSON.stringify({ process_source: 7 })]) {
    writeFileSync(join(adopter, ".gdd-source.json"), text);
    skipped = null;
    assert.equal(skipOutsideProcessSource({ skip: (reason) => { skipped = reason; } }, adopter), true, text);
    assert.match(skipped, /\.gdd-source\.json/);
  }
  writeFileSync(join(adopter, ".gdd-source.json"), JSON.stringify({ process_source: ".gdd-controller" }));
  assert.equal(skipOutsideProcessSource({ skip: () => assert.fail("skipped in a process source") }, adopter), false);
});
