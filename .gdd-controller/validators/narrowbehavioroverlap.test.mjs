// Process designer: Rodney Willis
// lib/narrowing.mjs's `narrowBehaviorOverlap` decides which behaviors
// `goal close` should actually ask about, per .gdd/plans/2026-09-every-
// behavior-anchored-and-consistent-and-close.md sections "S3 -- Reach",
// "S4 -- The question close asks" and "S6 -- Recording the grain". The unit
// tests below drive it directly, over real git repositories, with hand-built
// candidate behaviors; the last section drives the whole `gdd goal close`
// command to prove the grain is recorded on the refusal, the `goal.satisfied`
// event, and `goal.md`.
import { fixtureDir } from "./fixture-temp.mjs";
import { removeGitObject } from "../test-support/git-object-fixture.mjs";
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { changedAnchors, narrowBehaviorOverlap, pullingDeclarations, unchangedAnchoredInChanged } from "../lib/narrowing.mjs";
import { fileURLToPath } from "node:url";

/** The explicit none a fixture goal states when a test gives no --input-form of its own. */
const FIXTURE_NONE = ["--input-form", "none|overlap fixtures create goals only to close them"];

// An orchestrator's GDD_CERTIFICATION_CONFIG pins one real certification; every
// fixture here configures its own reviewer, so it must not inherit that one.
delete process.env.GDD_CERTIFICATION_CONFIG;

/* ------------------------------------------------------- shared fixtures */

/** A real git repository in a temp directory. */
function initRepo(prefix) {
  const workspace = fixtureDir(prefix);
  execFileSync("git", ["-C", workspace, "init", "--quiet", "-b", "main"]);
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

/** A minimal fake behavior record, shaped like what `overlappingBehaviors` returns. */
function fakeBehavior(id, appliesTo) {
  return { id, statement: `statement for ${id}`, status: "active", applies_to: [appliesTo] };
}

/** `perFileCandidates` that always answers with the same fixed list, regardless of path. */
function fixedCandidates(list) {
  return () => list;
}

/** `lookupActiveBehavior` that never finds anything -- most cases never need an addition. */
function noAdditions() {
  return () => null;
}

/* --------------------------------------------------------- (a) (b) (c) */

// verifies: B-18abff70
test("narrowing: a changed function's behaviors, its direct callee's, its user's, its transitive user's, and every unanchored one are all asked -- an unrelated function's is not", () => {
  const workspace = initRepo("gdd-overlap-reach-");
  write(workspace, "a.mjs", [
    "// governs: B-11111111",
    "function helper() { return 0; }",
    "// governs: B-22222222",
    "function changedFn() { return helper() + 1; }",
    "// governs: B-33333333",
    "function user() { return changedFn(); }",
    "// governs: B-44444444",
    "function transitiveUser() { return user(); }",
    "// governs: B-55555555",
    "function unrelated() { return 42; }",
    "",
  ].join("\n"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", [
    "// governs: B-11111111",
    "function helper() { return 0; }",
    "// governs: B-22222222",
    "function changedFn() { return helper() + 2; }",
    "// governs: B-33333333",
    "function user() { return changedFn(); }",
    "// governs: B-44444444",
    "function transitiveUser() { return user(); }",
    "// governs: B-55555555",
    "function unrelated() { return 42; }",
    "",
  ].join("\n"));
  commit(workspace, "change changedFn");

  const perFile = [
    fakeBehavior("B-11111111", "a.mjs"), // helper -- direct callee
    fakeBehavior("B-22222222", "a.mjs"), // changedFn -- changed
    fakeBehavior("B-33333333", "a.mjs"), // user -- direct user
    fakeBehavior("B-44444444", "a.mjs"), // transitiveUser -- transitive user
    fakeBehavior("B-55555555", "a.mjs"), // unrelated -- narrowed away
    fakeBehavior("B-66666666", "a.mjs"), // never anchored -- always asked
  ];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  const askedIds = result.behaviors.map((b) => b.id).sort();
  assert.deepEqual(askedIds, ["B-11111111", "B-22222222", "B-33333333", "B-44444444", "B-66666666"]);
  assert.equal(result.grain.length, 1);
  assert.deepEqual(result.grain[0], {
    path: "a.mjs", grain: "declaration",
    affected: ["function changedFn", "function helper", "function transitiveUser", "function user"],
    per_file: 6, asked: 5,
  });
  // (g) kept never grows past F(p): every asked behavior without `added_by`
  // came from the candidate list this test handed in.
  const perFileIds = new Set(perFile.map((b) => b.id));
  for (const behavior of result.behaviors) {
    if (!behavior.added_by) assert.ok(perFileIds.has(behavior.id), `${behavior.id} was asked about but is not in F(p)`);
  }
});

// verifies: B-18abff70
test("narrowing: a declaration that stopped calling a helper still asks about the helper's behavior, from the old text", () => {
  const workspace = initRepo("gdd-overlap-oldtext-");
  write(workspace, "a.mjs", [
    "// governs: B-11111111",
    "function helper() { return 0; }",
    "// governs: B-22222222",
    "function handler() { return helper(); }",
    "",
  ].join("\n"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", [
    "// governs: B-11111111",
    "function helper() { return 0; }",
    "// governs: B-22222222",
    "function handler() { return 42; }",
    "",
  ].join("\n"));
  commit(workspace, "stop calling helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222"]);
  assert.deepEqual(result.grain[0].affected, ["function handler", "function helper"]);
});

/* ------------------------------------------------------------------ (d) */

// verifies: B-18abff70, B-6dc34a72
test("narrowing: a changed nameless statement narrows the file -- its own behavior is asked, an untouched function's is not", () => {
  // This is the whole point of narrowing a changed nameless piece: before,
  // the path fell back to file grain and every behavior filed against the
  // file was asked. Now the changed piece narrows like a named declaration,
  // and the untouched function's behavior drops out -- while the nameless
  // piece's own behavior is still asked, because a nameless piece is
  // affected unconditionally.
  const workspace = initRepo("gdd-overlap-nameless-narrowed-");
  const fixture = (call) => [
    "// governs: B-11111111",
    "function untouched() { return 42; }",
    "// governs: B-22222222",
    `(function () { ${call}; })();`,
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("side()"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("side(); side()"));
  commit(workspace, "change the iife");

  const perFile = [
    fakeBehavior("B-11111111", "a.mjs"), // untouched function -- narrowed away
    fakeBehavior("B-22222222", "a.mjs"), // the changed nameless piece -- asked
  ];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.equal(result.grain[0].grain, "declaration");
  assert.equal(result.grain[0].per_file, 2);
  assert.equal(result.grain[0].asked, 1);
});

// verifies: B-18abff70
test("narrowing: a destructuring declaration with incomplete binds and a nameless declaration are always asked", () => {
  const workspace = initRepo("gdd-overlap-nameless-");
  const fixture = (changedFnReturn) => [
    "// governs: B-11111111",
    "const { a, [dynamicKey]: b } = obj;", // computed key -> binds_complete: false
    "// governs: B-22222222",
    "(function () { doSomething(); })();", // nameless
    "// governs: B-33333333",
    `function changedFn() { return ${changedFnReturn}; }`,
    "// governs: B-44444444",
    "function unrelated() { return 2; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("100"));
  commit(workspace, "change changedFn");

  const perFile = [
    fakeBehavior("B-11111111", "a.mjs"), // incomplete-binds destructuring -- always asked
    fakeBehavior("B-22222222", "a.mjs"), // nameless -- always asked
    fakeBehavior("B-33333333", "a.mjs"), // changed -- asked
    fakeBehavior("B-44444444", "a.mjs"), // unrelated, but the file still goes per-file (see below)
  ];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  // WORK-0017 gave `lib/declarations.mjs` a `may_hide_declarations` field,
  // and WORK-0018 wired this module to read it: a declaration whose binds
  // could not be fully read -- this one, via its computed key, never adds
  // `b` to `binds` at all -- may hide a top-level name reach never learns
  // exists, so `binds_complete: false` can no longer just make that one
  // declaration always-affected; the whole file goes per-file, the same
  // answer S2 already gives an unsplittable file. That is a widening of
  // this test's original expectation (declaration-grain narrowing that
  // excluded the unrelated B-44444444), not a regression: it was never
  // sound to exclude a behavior from a file that might be hiding a bind
  // the reach computation cannot see.
  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333", "B-44444444"]);
  assert.equal(result.grain[0].grain, "file");
  assert.equal(result.grain[0].reason, "declarations_hidden");
  assert.equal(result.grain[0].per_file, 4);
  assert.equal(result.grain[0].asked, 4);
});

/* ------------------------------------------------------------------ (e) */

// verifies: B-18abff70
test("narrowing: a per-file path asks about the full per-file set, with no affected field", () => {
  const workspace = initRepo("gdd-overlap-perfile-");
  write(workspace, "a.mjs", [
    "// governs: B-11111111",
    "function a() { return 1; }",
    "// governs: B-22222222",
    "function b() { return 2; }",
    "",
  ].join("\n"));
  commit(workspace, "init");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs")];
  // No base_commit -- S2's first per-file reason, `no_base_commit`.
  const result = narrowBehaviorOverlap(workspace, null, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222"]);
  assert.deepEqual(result.grain, [{ path: "a.mjs", grain: "file", reason: "no_base_commit", per_file: 2, asked: 2 }]);
  assert.equal(result.grain[0].affected, undefined);
});

/* ------------------------------------------------------------------ (f) */

// verifies: B-18abff70
test("narrowing: verified_by_changed_test adds a behavior filed against a different file, tagged added_by", () => {
  const workspace = initRepo("gdd-overlap-verifies-");
  const fixture = (assertion) => [
    `test("does the thing", () => {`,
    "  // verifies: B-99999999",
    `  ${assertion}();`,
    "});",
    "",
  ].join("\n");
  write(workspace, "test/a.test.mjs", fixture("assertSomething"));
  const base = commit(workspace, "init");
  write(workspace, "test/a.test.mjs", fixture("assertSomethingRevised"));
  commit(workspace, "revise the test");

  // Nothing in this file's applies_to overlaps test/a.test.mjs -- the
  // addition is what puts B-99999999 in play at all.
  const remote = { id: "B-99999999", statement: "statement for B-99999999", status: "active", applies_to: ["src/other.mjs"] };
  const lookup = (id) => (id === "B-99999999" ? remote : null);
  const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs"], fixedCandidates([]), lookup);

  assert.equal(result.behaviors.length, 1);
  assert.equal(result.behaviors[0].id, "B-99999999");
  assert.equal(result.behaviors[0].added_by, "verified_by_changed_test");
  // matched_path is the applies_to pattern (this behavior's own, since it
  // never came through F(p) and so never carried one from overlappingBehaviors),
  // never the changed path that put it in play -- that is changed_path.
  assert.equal(result.behaviors[0].matched_path, "src/other.mjs");
  assert.equal(result.behaviors[0].changed_path, "test/a.test.mjs");
  assert.deepEqual(result.grain[0], {
    path: "test/a.test.mjs", grain: "declaration",
    affected: ["call test does the thing"],
    per_file: 0, asked: 1,
  });
});

// verifies: B-18abff70
test("narrowing: a behavior already kept via F(p) is not relabeled added_by even when it is also verified by a changed test", () => {
  const workspace = initRepo("gdd-overlap-verifies-kept-");
  const fixture = (label) => [
    "// governs: B-11111111",
    `function changedFn() { return "${label}"; }`,
    "",
    `test("${label}", () => {`,
    "  // verifies: B-11111111",
    "  assertSomething();",
    "});",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("v1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("v2"));
  commit(workspace, "revise both");

  const perFile = [fakeBehavior("B-11111111", "a.mjs")];
  const lookup = (id) => (id === "B-11111111" ? fakeBehavior("B-11111111", "a.mjs") : null);
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), lookup);

  assert.equal(result.behaviors.length, 1);
  assert.equal(result.behaviors[0].added_by, undefined);
});

// verifies: B-18abff70, B-6dc34a72
test("narrowing: a changed nameless piece's verifies ids are added, now that such a path narrows", () => {
  const workspace = initRepo("gdd-overlap-nameless-verifies-");
  const fixture = (assertion) => [
    "// governs: B-11111111",
    "function untouched() { return 1; }",
    "",
    "// verifies: B-99999999",
    `${assertion}(1);`,
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("assertSomething"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("assertSomethingRevised"));
  commit(workspace, "revise the nameless statement");

  // B-99999999 is anchored nowhere in this file and filed against another one:
  // the `verifies:` comment on the changed nameless piece is what puts it in
  // play at all.
  const remote = { id: "B-99999999", statement: "statement for B-99999999", status: "active", applies_to: ["src/other.mjs"] };
  const lookup = (id) => (id === "B-99999999" ? remote : null);
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates([]), lookup);

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-99999999"]);
  assert.equal(result.behaviors[0].added_by, "verified_by_changed_test");
  assert.equal(result.grain[0].grain, "declaration");
  assert.ok(result.grain[0].affected.includes("(nameless #0)"), JSON.stringify(result.grain[0]));
});

// verifies: B-d3f53dd7, B-6dc34a72
test("pulled_by names the changed nameless piece, not the whole path", () => {
  const workspace = initRepo("gdd-overlap-nameless-pulled-");
  const fixture = (assertion) => [
    "// governs: B-11111111",
    "function untouched() { return 1; }",
    "",
    `${assertion}(1);`,
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("doSomething"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("doSomethingElse"));
  commit(workspace, "revise the nameless statement");

  // B-22222222 is in F(a.mjs) but anchored nowhere in it, so every changed
  // declaration pulls it in -- and the only change is the nameless statement.
  const behavior = fakeBehavior("B-22222222", "a.mjs");
  const pulled = pullingDeclarations(workspace, base, ["a.mjs"], behavior, fixedCandidates([behavior]));

  assert.deepEqual(pulled, ["a.mjs:(nameless #0)"]);
});

// verifies: B-32f943f0
test("changedAnchors names a changed nameless statement that governs the behavior, so close does not call it unaffected", () => {
  const workspace = initRepo("gdd-overlap-nameless-anchor-");
  const fixture = (call) => [
    "function untouched() { return 1; }",
    "",
    "// governs: B-22222222",
    `${call}(1);`,
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("start"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("startAgain"));
  commit(workspace, "rewrite the governed nameless statement");

  const behavior = fakeBehavior("B-22222222", "a.mjs");
  const candidates = fixedCandidates([behavior]);
  assert.deepEqual(changedAnchors(workspace, base, ["a.mjs"], behavior, candidates), ["a.mjs:(nameless #0)"]);
  assert.equal(unchangedAnchoredInChanged(workspace, base, ["a.mjs"], behavior, candidates), false);
});

// verifies: B-32f943f0
test("changedAnchors names a deleted nameless statement that governed the behavior (FIND-0015)", () => {
  const workspace = initRepo("gdd-overlap-nameless-deleted-");
  const fixture = (withCall) => [
    "// governs: B-22222222",
    "function kept() { return 1; }",
    "",
    ...(withCall ? ["// governs: B-22222222", "main();", ""] : []),
  ].join("\n");
  write(workspace, "a.mjs", fixture(true));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(false));
  commit(workspace, "delete the governed nameless statement");

  const behavior = fakeBehavior("B-22222222", "a.mjs");
  const candidates = fixedCandidates([behavior]);
  assert.deepEqual(changedAnchors(workspace, base, ["a.mjs"], behavior, candidates), ["a.mjs:(nameless removed #0)"]);
  assert.equal(unchangedAnchoredInChanged(workspace, base, ["a.mjs"], behavior, candidates), false);
});

// verifies: B-d3f53dd7
test("changedAnchors names a governs anchor outside applies_to in a file judged whole (FIND-0016)", () => {
  const workspace = initRepo("gdd-overlap-governs-outside-whole-");
  write(workspace, "a.mjs", "export const a = 1;\n");
  write(workspace, "b.mjs", "// governs: B-22222222\nexport function gone() { return 1; }\n");
  const base = commit(workspace, "init");
  execFileSync("git", ["-C", workspace, "rm", "--quiet", "b.mjs"]);
  commit(workspace, "delete the file holding the governed declaration");

  const behavior = fakeBehavior("B-22222222", "a.mjs");
  const candidates = (path) => (path === "a.mjs" ? [behavior] : []);
  assert.deepEqual(changedAnchors(workspace, base, ["b.mjs"], behavior, candidates), ["b.mjs"]);
  assert.equal(unchangedAnchoredInChanged(workspace, base, ["b.mjs"], behavior, candidates), false);
});

/* ---------------------------------------------- (g2) file-grain test files */
// A changed test file the splitter cannot compare declaration by declaration
// (new, deleted, unlexable, jsx) still demands the run for every behavior a
// `// verifies:` anchor in either version names.

const REMOTE_VERIFIED = { id: "B-99999999", statement: "statement for B-99999999", status: "active", applies_to: ["src/other.mjs"] };
const lookupRemoteVerified = (id) => (id === REMOTE_VERIFIED.id ? REMOTE_VERIFIED : null);
const verifiedCase = (body) => [`test("does the thing", () => {`, "  // verifies: B-99999999", `  ${body}();`, "});", ""].join("\n");

// verifies: B-18abff70
test("narrowing: a test file the goal added asks about the behavior its verifies anchor names, counted on its file-grain row", () => {
  const workspace = initRepo("gdd-overlap-verifies-added-");
  write(workspace, "README", "x");
  const base = commit(workspace, "init");
  write(workspace, "test/a.test.mjs", verifiedCase("assertSomething"));
  commit(workspace, "add the test");

  const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs"], fixedCandidates([]), lookupRemoteVerified);

  assert.deepEqual(result.behaviors.map((b) => [b.id, b.added_by, b.changed_path]), [["B-99999999", "verified_by_changed_test", "test/a.test.mjs"]]);
  assert.deepEqual(result.grain, [{ path: "test/a.test.mjs", grain: "file", reason: "added_file", per_file: 0, asked: 1 }]);
});

// verifies: B-18abff70
test("narrowing: a test file the goal deleted asks about the behavior its base verifies anchor named", () => {
  const workspace = initRepo("gdd-overlap-verifies-deleted-");
  write(workspace, "test/a.test.mjs", verifiedCase("assertSomething"));
  const base = commit(workspace, "init");
  execFileSync("git", ["-C", workspace, "rm", "--quiet", "test/a.test.mjs"]);
  commit(workspace, "delete the test");

  const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs"], fixedCandidates([]), lookupRemoteVerified);

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-99999999"]);
  assert.equal(result.grain[0].reason, "deleted_file");
  assert.equal(result.grain[0].asked, 1);
});

// verifies: B-18abff70
test("narrowing: a test file the splitter cannot read is scanned line by line for verifies anchors, in either version", () => {
  const workspace = initRepo("gdd-overlap-verifies-unreadable-");
  const broken = (body) => verifiedCase(body).replace("=> {", "=> (((");
  write(workspace, "test/a.test.mjs", broken("assertSomething"));
  const base = commit(workspace, "init");
  write(workspace, "test/a.test.mjs", "const nothingNamedHere = ((;\n");
  commit(workspace, "drop the anchor and keep it unreadable");

  const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs"], fixedCandidates([]), lookupRemoteVerified);

  assert.equal(result.grain[0].grain, "file");
  assert.deepEqual(result.behaviors.map((b) => [b.id, b.added_by]), [["B-99999999", "verified_by_changed_test"]]);
});

// verifies: B-18abff70
test("narrowing: a verifies line naming no behavior, and a file with no verifies anchor, ask about nothing at file grain", () => {
  const workspace = initRepo("gdd-overlap-verifies-none-");
  write(workspace, "README", "x");
  const base = commit(workspace, "init");
  write(workspace, "test/a.test.mjs", [
    `test("a", () => {`, "  // verifies: none — checks a helper no behavior describes", "  assertSomething();", "});", "",
  ].join("\n"));
  write(workspace, "test/b.test.mjs", verifiedCase("assertSomething").replace("B-99999999", "not-an-id"));
  commit(workspace, "add tests naming nothing");

  const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs", "test/b.test.mjs"], fixedCandidates([]), lookupRemoteVerified);

  assert.deepEqual(result.behaviors, []);
  assert.deepEqual(result.grain.map((row) => row.asked), [0, 0]);
});

// verifies: B-18abff70
test("narrowing: a test file that still splits adds nothing from its verifies anchors, whatever sent it to file grain", () => {
  const second = ["", `test("another", () => {`, "  assertOther();", "});", ""].join("\n");
  const pair = (first, last) => [first, last].join("\n");
  const cases = [
    ["header_changed", verifiedCase("assertSomething"), "#!/usr/bin/env node\n" + verifiedCase("assertSomething")],
    ["declarations_reordered", pair(verifiedCase("assertSomething"), second), pair(second.trimStart(), verifiedCase("assertSomething"))],
  ];
  for (const [reason, before, after] of cases) {
    const workspace = initRepo(`gdd-overlap-verifies-splits-${reason}-`);
    write(workspace, "test/a.test.mjs", before);
    const base = commit(workspace, "init");
    write(workspace, "test/a.test.mjs", after);
    commit(workspace, "change only what sends the file to file grain");

    const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs"], fixedCandidates([]), lookupRemoteVerified);

    assert.equal(result.grain[0].reason, reason, reason);
    assert.deepEqual(result.behaviors, [], reason);
    assert.equal(result.grain[0].asked, 0, reason);
    assert.deepEqual(changedAnchors(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), [], reason);
    assert.deepEqual(pullingDeclarations(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), [], reason);
  }
});

// verifies: B-18abff70
test("narrowing: a test file that still splits asks about the behavior of a test case that changed, whatever sent it to file grain", () => {
  const second = ["", `test("another", () => {`, "  assertOther();", "});", ""].join("\n");
  const hidden = "var a = 1; var b = 2;\n";
  const cases = [
    ["header_changed", verifiedCase("assertSomething"), "#!/usr/bin/env node\n" + verifiedCase("assertChanged")],
    ["declarations_reordered", verifiedCase("assertSomething") + second, second.trimStart() + verifiedCase("assertChanged")],
    ["declarations_hidden", hidden + verifiedCase("assertSomething"), hidden + verifiedCase("assertChanged")],
  ];
  for (const [index, [reason, before, after]] of cases.entries()) {
    const workspace = initRepo(`gdd-overlap-verifies-changed-${index}-`);
    write(workspace, "test/a.test.mjs", before);
    const base = commit(workspace, "init");
    write(workspace, "test/a.test.mjs", after);
    commit(workspace, "change a verifying test case");

    const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs"], fixedCandidates([]), lookupRemoteVerified);

    assert.equal(result.grain[0].reason, reason, reason);
    assert.deepEqual(result.behaviors.map((row) => row.id), [REMOTE_VERIFIED.id], reason);
    assert.equal(result.grain[0].asked, 1, reason);
    assert.deepEqual(changedAnchors(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), ["test/a.test.mjs"], reason);
    assert.deepEqual(pullingDeclarations(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), ["test/a.test.mjs"], reason);
  }
});

// verifies: B-18abff70
test("narrowing: a changed nameless top-level piece in a test file narrows instead of sending the whole file to file grain", () => {
  const loop = (body) => ["for (const n of [1, 2]) {", `  test("loop " + n, () => {`, "    // verifies: B-99999999", `    ${body}(n);`, "  });", "}", ""].join("\n");
  const cases = [
    // The nameless `setup(n);` call changed; the verifying case beside it did not.
    ["untouched-case", verifiedCase("assertSomething") + "setup(1);\n", verifiedCase("assertSomething") + "setup(2);\n",
      { affected: ["(nameless #0)"], asked: 0, behaviors: [], anchors: [], pulling: [] }],
    // Both the nameless call and the verifying case changed.
    ["changed-case", verifiedCase("assertSomething") + "setup(1);\n", verifiedCase("assertChanged") + "setup(2);\n",
      { affected: ["(nameless #0)", "call test does the thing"], asked: 1, behaviors: [["B-99999999", "verified_by_changed_test"]],
        anchors: ["test/a.test.mjs:call test does the thing"], pulling: ["test/a.test.mjs:call test does the thing"] }],
    // The verifying case lives inside the nameless loop, so the loop itself is the anchor.
    ["case-inside-the-loop", loop("assertSomething"), loop("assertChanged"),
      { affected: ["(nameless #0)"], asked: 1, behaviors: [["B-99999999", "verified_by_changed_test"]],
        anchors: ["test/a.test.mjs:(nameless #0)"], pulling: ["test/a.test.mjs:(nameless #0)"] }],
  ];
  for (const [name, before, after, want] of cases) {
    const workspace = initRepo(`gdd-overlap-verifies-nameless-${name}-`);
    write(workspace, "test/a.test.mjs", before);
    const base = commit(workspace, "init");
    write(workspace, "test/a.test.mjs", after);
    commit(workspace, "change a nameless top-level piece");

    const result = narrowBehaviorOverlap(workspace, base, ["test/a.test.mjs"], fixedCandidates([]), lookupRemoteVerified);

    assert.deepEqual(result.grain, [{ path: "test/a.test.mjs", grain: "declaration", affected: want.affected, per_file: 0, asked: want.asked }], name);
    assert.deepEqual(result.behaviors.map((row) => [row.id, row.added_by]), want.behaviors, name);
    assert.deepEqual(changedAnchors(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), want.anchors, name);
    assert.deepEqual(pullingDeclarations(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), want.pulling, name);
  }
});

// verifies: B-18abff70
test("narrowing: changedAnchors and pullingDeclarations name an added test file that verifies the behavior", () => {
  const workspace = initRepo("gdd-overlap-verifies-anchors-");
  write(workspace, "README", "x");
  const base = commit(workspace, "init");
  write(workspace, "test/a.test.mjs", verifiedCase("assertSomething"));
  commit(workspace, "add the test");

  assert.deepEqual(changedAnchors(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), ["test/a.test.mjs"]);
  assert.deepEqual(pullingDeclarations(workspace, base, ["test/a.test.mjs"], REMOTE_VERIFIED, fixedCandidates([])), ["test/a.test.mjs"]);
  const stranger = { ...REMOTE_VERIFIED, id: "B-88888888" };
  assert.deepEqual(changedAnchors(workspace, base, ["test/a.test.mjs"], stranger, fixedCandidates([])), []);
});

/* ------------------------------------------------------------------ (h) */
// A full `gdd goal close` end to end: the grain appears on the refusal, on
// the recorded `goal.satisfied` event, and rendered into `goal.md`.

const controller = fileURLToPath(new URL("../gdd.mjs", import.meta.url));

function gdd(workspace, args, { now = "2026-09-11T12:00:00Z" } = {}) {
  preTargetedCloseFixture(workspace, args);
  const argv = ["--workspace", workspace, "--actor", "tester", "--now", now, ...args];
  const result = spawnSync(process.execPath, [controller, ...argv], { encoding: "utf8" });
  assert.ok(result.stdout, `no output from: ${args.join(" ")}\n${result.stderr}`);
  return JSON.parse(result.stdout);
}

function readGoalDocument(workspace, goalId) {
  return readFileSync(join(workspace, ".gdd", "goals", goalId, "goal.md"), "utf8");
}

function readGoalEvents(workspace, goalId) {
  const raw = readFileSync(join(workspace, ".gdd", "goals", goalId, "events.jsonl"), "utf8");
  return raw.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// verifies: B-18abff70, B-501953cd
test("goal close: grain is recorded on the refusal, on goal.satisfied, and in goal.md's Grain table", () => {
  const workspace = initRepo("gdd-overlap-close-");
  gdd(workspace, ["init"]);

  const askedBehavior = gdd(workspace, ["behavior", "capture",
    "--statement", "changedFn returns a fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(askedBehavior.ok, true, JSON.stringify(askedBehavior));
  const narrowedAwayBehavior = gdd(workspace, ["behavior", "capture",
    "--statement", "unrelated returns a fixed value.",
    "--applies-to", "src/a.mjs"]);
  assert.equal(narrowedAwayBehavior.ok, true, JSON.stringify(narrowedAwayBehavior));

  write(workspace, "src/a.mjs", [
    `// governs: ${askedBehavior.behavior_id}`,
    "function changedFn() { return 1; }",
    `// governs: ${narrowedAwayBehavior.behavior_id}`,
    "function unrelated() { return 2; }",
    "",
  ].join("\n"));
  const base = commit(workspace, "init source");

  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", "Fixture behaviour for a --from-defect root.",
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", "overlap-grain",
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", defectRoot.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, base, "the goal did not record this repository's HEAD as its base_commit");
  gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));

  write(workspace, "src/a.mjs", [
    `// governs: ${askedBehavior.behavior_id}`,
    "function changedFn() { return 100; }",
    `// governs: ${narrowedAwayBehavior.behavior_id}`,
    "function unrelated() { return 2; }",
    "",
  ].join("\n"));
  commit(workspace, "change changedFn");

  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_overlap_unaddressed");
  assert.deepEqual(blocked.details.unaddressed.map((row) => row.behavior_id), [askedBehavior.behavior_id]);
  assert.equal(blocked.details.grain.length, 1);
  assert.equal(blocked.details.grain[0].path, "src/a.mjs");
  assert.equal(blocked.details.grain[0].grain, "declaration");
  assert.deepEqual(blocked.details.grain[0].affected, ["function changedFn"]);
  assert.equal(blocked.details.grain[0].per_file, 2);
  assert.equal(blocked.details.grain[0].asked, 1);

  // No single declaration owns this rule -- it carries no `// governs:`
  // comment anywhere in the file (see the grain assertion below) -- so S8
  // requires a recorded `file_grain` reason in place of an anchor.
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn now returns a different fixed value.",
    "--applies-to", "src/a.mjs",
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));

  const closed = gdd(workspace, ["goal", "close", "--goal", goalId,
    "--changed", "src/a.mjs", "--unaffected", `${askedBehavior.behavior_id}|superseded by the newly captured behavior`,
    "--statement-read", `${askedBehavior.behavior_id}|the sentence still holds against changedFn as written`]);
  assert.equal(closed.ok, true, JSON.stringify(closed));

  const events = readGoalEvents(workspace, goalId);
  const satisfied = events.find((event) => event.type === "goal.satisfied");
  assert.ok(satisfied, "no goal.satisfied event recorded");
  // per_file is 3, not 2: the behavior captured just above also names
  // src/a.mjs in --applies-to, so it enters F(p) too. It carries no
  // `// governs:` comment anywhere in the file, so S4 rule 1 keeps it
  // unconditionally (unanchored) -- it is addressed here because this goal
  // established it, not because narrowing removed it.
  // The goal works on main itself, so the merge base with main is HEAD and
  // narrowing falls back to base_commit, saying so on the row.
  assert.deepEqual(satisfied.payload.grain, [{
    path: "src/a.mjs", grain: "declaration",
    affected: ["function changedFn"], per_file: 3, asked: 2,
    narrowed_from: "base_commit", narrowed_from_commit: satisfied.payload.grain[0].narrowed_from_commit,
    narrowing_fallback: "head_in_integration_branch",
  }]);
  assert.match(satisfied.payload.grain[0].narrowed_from_commit, /^[0-9a-f]{40}$/);

  const document = readGoalDocument(workspace, goalId);
  assert.match(document, /\*\*Grain\*\*/);
  assert.match(document, /\| src\/a\.mjs \| narrowed \| — \| 1 \| 3 → 2 \|/);
});

// verifies: B-18abff70
test("goal close: an unaddressed row's matched_path is the applies_to pattern -- including a glob -- never the changed path", () => {
  const workspace = initRepo("gdd-overlap-pattern-");
  gdd(workspace, ["init"]);

  const globBehavior = gdd(workspace, ["behavior", "capture",
    "--statement", "Every lib module in src/ returns a fixed value.",
    "--applies-to", "src/*.mjs"]);
  assert.equal(globBehavior.ok, true, JSON.stringify(globBehavior));

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  const base = commit(workspace, "init source");

  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", "Fixture behaviour for a --from-defect root.",
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", "overlap-pattern",
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", defectRoot.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, base);
  gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  commit(workspace, "change changedFn");

  const blocked = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(blocked.ok, false, JSON.stringify(blocked));
  assert.equal(blocked.code, "behavior_overlap_unaddressed");
  assert.equal(blocked.details.unaddressed.length, 1);
  assert.equal(blocked.details.unaddressed[0].behavior_id, globBehavior.behavior_id);
  assert.equal(blocked.details.unaddressed[0].matched_path, "src/*.mjs");
  assert.notEqual(blocked.details.unaddressed[0].matched_path, "src/a.mjs");
});

// verifies: B-501953cd
test("goal close then reopen: work add --kind defect drops the Grain table until the goal closes again", () => {
  const workspace = initRepo("gdd-overlap-reopen-");
  gdd(workspace, ["init"]);

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 1; }\n");
  const base = commit(workspace, "init source");

  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", "Fixture behaviour for a --from-defect root.",
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", "overlap-reopen",
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", defectRoot.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, base);
  gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));

  write(workspace, "src/a.mjs", "// governs: none\nfunction changedFn() { return 100; }\n");
  commit(workspace, "change changedFn");
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", "changedFn now returns a different fixed value.",
    "--applies-to", "src/a.mjs",
    "--file-grain", "src/a.mjs|no single declaration in this file owns this rule"]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(closed.ok, true, JSON.stringify(closed));

  const closedDocument = readGoalDocument(workspace, goalId);
  assert.match(closedDocument, /\*\*Grain\*\*/, "a satisfied goal's document should show the Grain table it just closed with");

  const reopened = gdd(workspace, ["work", "add", "--goal", goalId, "--title", "fix a regression",
    "--kind", "defect"]);
  assert.equal(reopened.ok, true, JSON.stringify(reopened));
  const goalAfterReopen = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalAfterReopen.status, "active");

  const reopenedDocument = readGoalDocument(workspace, goalId);
  assert.doesNotMatch(reopenedDocument, /\*\*Grain\*\*/,
    "a goal reopened to active must not keep rendering its previous close's Grain table");
});

/* ------------------------------------------------------------------ (i) */
// Every S2 per-file reason, driven through a real `gdd goal close` and read
// back off the recorded `goal.satisfied` event's `payload.grain`, not just
// off `declarationGrain`/`narrowBehaviorOverlap` directly (that unit-level
// coverage already lives in validators/narrowing.test.mjs). A close needs a
// behavior delta (`no_behavior_delta`) whether or not any behavior actually
// overlaps the changed path, so every case here captures one throwaway
// behavior on the goal, anchored with `--file-grain` -- true of every S2
// file-grain reason, so this never needs a `// governs:` comment to satisfy
// it. Because that behavior's own `applies_to` names the very path under
// test, it is the sole F(p) candidate there, and a file-grain reason keeps
// every F(p) candidate unconditionally -- so every case below carries the
// same per_file: 1, asked: 1.

/** A goal, ready to close, that has captured nothing yet against the path under test. */
function startReadyGoal(workspace, slug) {
  const defectRoot = gdd(workspace, ["behavior", "capture",
    "--statement", `Fixture behaviour for the ${slug} root.`,
    "--applies-to", "test/fixture.ts",
    "--defect", "fixture defect; not meant to be resolved"]);
  assert.equal(defectRoot.ok, true, JSON.stringify(defectRoot));
  const started = gdd(workspace, ["goal", "start", "--title", "ship it", "--slug", slug,
    "--outcome", "The thing is shipped and observable in production",
    "--success", "The thing responds on its health endpoint",
    ...FIXTURE_NONE, "--from-defect", defectRoot.behavior_id]);
  assert.equal(started.ok, true, JSON.stringify(started));
  const goalId = started.goal_id;
  gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", "SC-0001",
    "--kind", "test", "--verdict", "pass", "--summary", "it responds", "--reference", "test/health"]);
  const resolved = gdd(workspace, ["behavior", "amend", "--behavior", defectRoot.behavior_id, "--resolves-defect"]);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const certified = gdd(workspace, ["evidence", "record", "--goal", goalId, "--subject", goalId, "--kind", "certification",
    "--verdict", "pass", "--producer", "opus/reasoning", "--certifier", "a person", "--manual", "--approved-by", "Rodney Willis", "--basis", "verified",
    "--summary", "certified for fixture purposes"]);
  assert.equal(certified.ok, true, JSON.stringify(certified));
  return goalId;
}

/** Satisfies `no_behavior_delta` with a behavior this close's own reason never has to account for. */
function captureDelta(workspace, goalId, path, label) {
  const captured = gdd(workspace, ["behavior", "capture", "--goal", goalId,
    "--statement", `${label} establishes something about ${path}.`,
    "--applies-to", path,
    "--file-grain", `${path}|${label} has no single declaration to anchor onto`]);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  return captured;
}

/** Commits product paths so close judges the same bytes the test wrote. `.gdd/` stays dirty: the controller writes it, and close does not treat that as a changed path. A directory that is not a git repository is left alone. */
function commitProduct(workspace, message) {
  const inside = spawnSync("git", ["-C", workspace, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8" });
  if (inside.status !== 0) return;
  const listed = spawnSync("git", ["-C", workspace, "status", "--porcelain=v1", "-z", "--untracked-files=all"], { encoding: "utf8" });
  if (listed.status !== 0) throw new Error(listed.stderr || "git status failed");
  const fields = listed.stdout.split("\0").filter((field) => field !== "");
  const paths = [];
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index];
    const path = entry.slice(3);
    const names = /[RC]/.test(entry.slice(0, 2)) ? [path, fields[++index]] : [path];
    for (const name of names) {
      if (name && name !== ".gdd" && !name.startsWith(".gdd/")) paths.push(name);
    }
  }
  if (!paths.length) return;
  execFileSync("git", ["-C", workspace, "add", "-A", "--", ...paths]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "-m", message, "--", ...paths]);
}

/**
 * Runs a ready goal's close over one changed path and returns the recorded
 * grain, without the narrowed_from fields every row carries -- those are
 * asserted by their own tests below, so these keep to the grain decision.
 */
function closeAndReadGrain(workspace, goalId, path, label) {
  return closeAndReadFullGrain(workspace, goalId, path, label)
    .map(({ narrowed_from, narrowed_from_commit, narrowing_fallback, ...row }) => row);
}

/** Runs a ready goal's close over one changed path and returns the recorded grain rows whole. */
function closeAndReadFullGrain(workspace, goalId, path, label) {
  captureDelta(workspace, goalId, path, label);
  commitProduct(workspace, label);
  const closed = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", path]);
  assert.equal(closed.ok, true, JSON.stringify(closed));
  const events = readGoalEvents(workspace, goalId);
  const satisfied = events.find((event) => event.type === "goal.satisfied");
  assert.ok(satisfied, "no goal.satisfied event recorded");
  return satisfied.payload.grain;
}

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: not_splittable, for an extension the splitter never reads at all", () => {
  const workspace = initRepo("gdd-overlap-event-notsplit-");
  write(workspace, "notes.txt", "hello\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-not-splittable");
  write(workspace, "notes.txt", "hello world\n");
  const grain = closeAndReadGrain(workspace, goalId, "notes.txt", "not_splittable");
  assert.deepEqual(grain, [{ path: "notes.txt", grain: "file", reason: "not_splittable", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: jsx_not_checkable, for a .jsx file", () => {
  const workspace = initRepo("gdd-overlap-event-jsx-");
  write(workspace, "widget.jsx", "export const x = <div/>;\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-jsx");
  write(workspace, "widget.jsx", "export const x = <div>hi</div>;\n");
  const grain = closeAndReadGrain(workspace, goalId, "widget.jsx", "jsx_not_checkable");
  assert.deepEqual(grain, [{ path: "widget.jsx", grain: "file", reason: "jsx_not_checkable", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: no_base_commit, for a goal started outside a git repository", () => {
  // No `git init` at all -- `goal start` records no `base_commit`, and
  // `declarationGrain` sends the path to file grain before it ever reads git.
  const workspace = fixtureDir("gdd-overlap-event-nobase-");
  gdd(workspace, ["init"]);
  const goalId = startReadyGoal(workspace, "grain-no-base");
  const goalRecord = JSON.parse(readFileSync(join(workspace, ".gdd/goals", goalId, "goal.json"), "utf8"));
  assert.equal(goalRecord.base_commit, undefined, "fixture must actually have no base_commit");
  write(workspace, "src/a.mjs", "// governs: none\nfunction a() { return 1; }\n");
  const grain = closeAndReadGrain(workspace, goalId, "src/a.mjs", "no_base_commit");
  assert.deepEqual(grain, [{ path: "src/a.mjs", grain: "file", reason: "no_base_commit", per_file: 1, asked: 1 }]);
});

// A base commit the repository no longer holds never reaches the grain at all:
// `committedChangedPaths` cannot list <base>..HEAD, and B-86942264 has it refuse
// `changed_set_underivable` before any behavior gate runs, rather than judging a
// changed set narrower than what the goal committed. `declarationGrain`'s own
// `base_commit_unreachable` fallback stays reachable through the routes that do
// not derive a committed range, and narrowing.test.mjs covers it there.
// verifies: B-86942264
test("goal close: a base_commit whose git object was removed refuses changed_set_underivable, naming the range", () => {
  const workspace = initRepo("gdd-overlap-event-unreachable-");
  write(workspace, "src/a.mjs", "// governs: none\nfunction a() { return 1; }\n");
  const base = commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-unreachable");
  write(workspace, "src/a.mjs", "// governs: none\nfunction a() { return 100; }\n");
  commit(workspace, "change a");
  // HEAD is the new commit. Removing the recorded base object leaves that
  // commit unreachable while the checkout close compares is still a real HEAD.
  removeGitObject(workspace, base);
  captureDelta(workspace, goalId, "src/a.mjs", "base_commit_unreachable");
  commitProduct(workspace, "base_commit_unreachable");
  const refused = gdd(workspace, ["goal", "close", "--goal", goalId, "--changed", "src/a.mjs"]);
  assert.equal(refused.code, "changed_set_underivable", JSON.stringify(refused));
  assert.equal(refused.details.range, `${base}..HEAD`);
  assert.equal(refused.details.base_commit, base);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: added_file, absent at base_commit and present now", () => {
  const workspace = initRepo("gdd-overlap-event-added-");
  write(workspace, "other.mjs", "// governs: none\nfunction other() { return 1; }\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-added");
  write(workspace, "new.mjs", "// governs: none\nfunction created() { return 1; }\n");
  const grain = closeAndReadGrain(workspace, goalId, "new.mjs", "added_file");
  assert.deepEqual(grain, [{ path: "new.mjs", grain: "file", reason: "added_file", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: deleted_file, present at base_commit and absent now", () => {
  const workspace = initRepo("gdd-overlap-event-deleted-");
  write(workspace, "gone.mjs", "// governs: none\nfunction gone() { return 1; }\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-deleted");
  rmSync(join(workspace, "gone.mjs"));
  const grain = closeAndReadGrain(workspace, goalId, "gone.mjs", "deleted_file");
  assert.deepEqual(grain, [{ path: "gone.mjs", grain: "file", reason: "deleted_file", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: header_changed, for a change above the first declaration", () => {
  // A comment directly above a declaration is that declaration's own leading
  // comment (S1), not the header -- so a file with zero declarations is the
  // clean way to make the header the whole file's content.
  const workspace = initRepo("gdd-overlap-event-header-");
  write(workspace, "a.mjs", "// header v1\n// unchanged\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-header");
  write(workspace, "a.mjs", "// header v2\n// unchanged\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "header_changed");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "header_changed", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: declaration grain, for a change to a top-level nameless statement", () => {
  const workspace = initRepo("gdd-overlap-event-nameless-");
  write(workspace, "a.mjs", "// governs: none\nfunction a() { return 1; }\n// governs: none\n(function () { a(); })();\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-nameless");
  write(workspace, "a.mjs", "// governs: none\nfunction a() { return 1; }\n// governs: none\n(function () { a(); a(); })();\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "nameless-narrowed");
  assert.equal(grain.length, 1);
  assert.equal(grain[0].grain, "declaration", JSON.stringify(grain));
  assert.equal(grain[0].reason, undefined);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: declarations_reordered, for two declarations that swap places with unchanged text", () => {
  const workspace = initRepo("gdd-overlap-event-reordered-");
  write(workspace, "a.mjs", "// governs: none\nfunction f() { return 1; }\n// governs: none\nfunction g() { return 2; }\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-reordered");
  write(workspace, "a.mjs", "// governs: none\nfunction g() { return 2; }\n// governs: none\nfunction f() { return 1; }\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "declarations_reordered");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "declarations_reordered", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: declarations_hidden, for a nameless piece that may hide a top-level binding", () => {
  const workspace = initRepo("gdd-overlap-event-hidden-");
  write(workspace, "a.mjs", "// governs: none\nif (true) {\n  var leaked = 1;\n}\n// governs: none\nfunction g() { return leaked; }\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-hidden");
  write(workspace, "a.mjs", "// governs: none\nif (true) {\n  var leaked = 1;\n}\n// governs: none\nfunction g() { return leaked + 1; }\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "declarations_hidden");
  assert.deepEqual(grain, [{
    path: "a.mjs",
    grain: "file",
    reason: "declarations_hidden",
    offending_lines: [
      { side: "head", line: 1, end_line: 4, kind: "nameless", detail: "(nameless)" },
      { side: "base", line: 1, end_line: 4, kind: "nameless", detail: "(nameless)" },
    ],
    per_file: 1,
    asked: 1,
  }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a split failure at base_commit is suffixed _at_base", () => {
  const workspace = initRepo("gdd-overlap-event-atbase-");
  write(workspace, "a.mjs", "function a( { return 1; }\n"); // fails to split
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-at-base");
  write(workspace, "a.mjs", "// governs: none\nfunction a() { return 1; }\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "lex_failed_at_base");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "lex_failed_at_base", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a split failure in the working tree is suffixed _now", () => {
  const workspace = initRepo("gdd-overlap-event-now-");
  write(workspace, "a.mjs", "// governs: none\nfunction a() { return 1; }\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-now");
  write(workspace, "a.mjs", "function a( { return 1; }\n"); // fails to split
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "lex_failed_now");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "lex_failed_now", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a does_not_compile failure at base_commit is suffixed _at_base", () => {
  const workspace = initRepo("gdd-overlap-event-compile-atbase-");
  write(workspace, "a.mjs", "function broken(a,,) {}\n"); // fails does_not_compile
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-compile-at-base");
  write(workspace, "a.mjs", "// governs: none\nfunction broken(a) { return a; }\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "does_not_compile_at_base");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "does_not_compile_at_base", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a does_not_compile failure in the working tree is suffixed _now", () => {
  const workspace = initRepo("gdd-overlap-event-compile-now-");
  write(workspace, "a.mjs", "// governs: none\nfunction broken(a) { return a; }\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-compile-now");
  write(workspace, "a.mjs", "function broken(a,,) {}\n"); // fails does_not_compile
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "does_not_compile_now");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "does_not_compile_now", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a duplicate_name failure at base_commit is suffixed _at_base", () => {
  const workspace = initRepo("gdd-overlap-event-dup-atbase-");
  write(workspace, "a.mjs", "function dup() { return 1; }\nfunction dup() { return 2; }\n"); // fails duplicate_name
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-dup-at-base");
  write(workspace, "a.mjs", "// governs: none\nfunction dup() { return 1; }\n// governs: none\nfunction dup2() { return 2; }\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "duplicate_name_at_base");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "duplicate_name_at_base", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a duplicate_name failure in the working tree is suffixed _now", () => {
  const workspace = initRepo("gdd-overlap-event-dup-now-");
  write(workspace, "a.mjs", "// governs: none\nfunction dup() { return 1; }\n// governs: none\nfunction dup2() { return 2; }\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-dup-now");
  write(workspace, "a.mjs", "function dup() { return 1; }\nfunction dup() { return 2; }\n"); // fails duplicate_name
  const grain = closeAndReadGrain(workspace, goalId, "a.mjs", "duplicate_name_now");
  assert.deepEqual(grain, [{ path: "a.mjs", grain: "file", reason: "duplicate_name_now", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a typescript_unsupported_syntax failure at base_commit is suffixed _at_base", () => {
  // node:module's stripTypeScriptTypes throws on a TypeScript enum in strip
  // mode -- see stripTypeScript in lib/declarations.mjs.
  const workspace = initRepo("gdd-overlap-event-tsenum-atbase-");
  write(workspace, "a.ts", "const enum E { A }\n"); // fails typescript_unsupported_syntax
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-tsenum-at-base");
  write(workspace, "a.ts", "// governs: none\nconst x: number = 1;\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.ts", "typescript_unsupported_syntax_at_base");
  assert.deepEqual(grain, [{ path: "a.ts", grain: "file", reason: "typescript_unsupported_syntax_at_base", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a typescript_unsupported_syntax failure in the working tree is suffixed _now", () => {
  const workspace = initRepo("gdd-overlap-event-tsenum-now-");
  write(workspace, "a.ts", "// governs: none\nconst x: number = 1;\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-tsenum-now");
  write(workspace, "a.ts", "const enum E { A }\n"); // fails typescript_unsupported_syntax
  const grain = closeAndReadGrain(workspace, goalId, "a.ts", "typescript_unsupported_syntax_now");
  assert.deepEqual(grain, [{ path: "a.ts", grain: "file", reason: "typescript_unsupported_syntax_now", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a typescript_positions_moved failure at base_commit is suffixed _at_base", () => {
  // A leading BOM (U+FEFF) is consumed by node:module's stripTypeScriptTypes
  // and dropped from its output rather than preserved as whitespace, so a
  // BOM-prefixed .ts file with any type annotation comes back one byte
  // shorter than the input -- see stripTypeScript in lib/declarations.mjs.
  const workspace = initRepo("gdd-overlap-event-tsmove-atbase-");
  write(workspace, "a.ts", "﻿const x: number = 1;\n"); // fails typescript_positions_moved
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-tsmove-at-base");
  write(workspace, "a.ts", "// governs: none\nconst x: number = 1;\n");
  const grain = closeAndReadGrain(workspace, goalId, "a.ts", "typescript_positions_moved_at_base");
  assert.deepEqual(grain, [{ path: "a.ts", grain: "file", reason: "typescript_positions_moved_at_base", per_file: 1, asked: 1 }]);
});

// verifies: B-6dc34a72, B-501953cd
test("goal.satisfied grain: a typescript_positions_moved failure in the working tree is suffixed _now", () => {
  const workspace = initRepo("gdd-overlap-event-tsmove-now-");
  write(workspace, "a.ts", "// governs: none\nconst x: number = 1;\n");
  commit(workspace, "init");
  const goalId = startReadyGoal(workspace, "grain-tsmove-now");
  write(workspace, "a.ts", "﻿const x: number = 1;\n"); // fails typescript_positions_moved
  const grain = closeAndReadGrain(workspace, goalId, "a.ts", "typescript_positions_moved_now");
  assert.deepEqual(grain, [{ path: "a.ts", grain: "file", reason: "typescript_positions_moved_now", per_file: 1, asked: 1 }]);
});

// `not_tiled` is the third splitDeclarations validity check (lib/declarations.mjs,
// alongside does_not_compile and duplicate_name): it fires only if the
// declarations plus header, rejoined, fail to reproduce the input byte for
// byte. By construction that can never happen for any input splitDeclarations
// actually processes: `leads`/`starts` partition every line of the file with
// no gap and no overlap -- `headerEnd` is `leads[0]` (or the whole file when
// there are no declarations), each declaration's own segment is
// `lines.slice(leads[k], leads[k+1] ?? lines.length)`, and the last
// declaration always runs to `lines.length`. Rejoining those exact slices
// with "\n" reproduces `text` unconditionally; nothing about the content --
// valid JS, invalid JS, comments, whitespace, TypeScript syntax stripped to
// blanks -- can change that, because the slicing never looks at content, only
// at the line-boundary offsets `text.split("\n")` itself already computed. No
// existing unit test at the splitDeclarations level (validators/declarations.
// test.mjs) constructs a not_tiled case either, for the same reason. Reaching
// it would require a defect in the tiling logic itself, which is exactly what
// this check exists to catch if one is ever introduced -- not an input shape
// this suite can construct today. `typescript_positions_moved_at_base` /
// `_now` above are deliberately checked BEFORE this point in
// splitDeclarations, in the header-comparison and tiling machinery -- they
// return before the tiled check runs, so they cannot be repurposed to reach
// not_tiled either. Both `not_tiled_at_base` and `not_tiled_now` are left
// unasserted at every grain: not a gap in this suite, but an invariant this
// codebase currently has no way to violate.
