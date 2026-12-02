// Process designer: Rodney Willis
// lib/narrowing.mjs decides whether goal close should reason about a changed
// path at file grain or narrow down to the declarations that actually
// changed. See .gdd/plans/2026-09-every-behavior-anchored-and-consistent-
// and-close.md, section "S2 -- Which declarations a goal changed" -- each
// reason in that table gets a case here, in the precedence order it names,
// plus the declaration-grain cases the section calls out by name.
import { fixtureDir } from "./fixture-temp.mjs";
import { removeGitObject } from "../test-support/git-object-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedNamelessPieces, declarationGrain, narrowBehaviorOverlap } from "../lib/narrowing.mjs";
import { changedDeclarations } from "../lib/anchors.mjs";
import { deriveOperationId, hashId } from "../lib/core.mjs";

const controllerRoot = fileURLToPath(new URL("..", import.meta.url));

/** A real git repository in a temp directory, torn down by the caller. */
function initRepo() {
  const workspace = fixtureDir("gdd-narrowing-");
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

function remove(workspace, path) {
  rmSync(join(workspace, path), { force: true });
}

// verifies: B-6dc34a72
test("no_base_commit: a null base_commit sends the path to file grain before git runs at all", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  commit(workspace, "init");
  const result = declarationGrain(workspace, null, "a.mjs");
  assert.deepEqual(result, { path: "a.mjs", grain: "file", reason: "no_base_commit" });
});

// verifies: B-6dc34a72
test("not_splittable: the extension check wins even with no base_commit and no git history", () => {
  const workspace = initRepo();
  const result = declarationGrain(workspace, null, "notes.txt");
  assert.equal(result.grain, "file");
  assert.equal(result.reason, "not_splittable");
});

// verifies: B-6dc34a72
test("base_commit_unreachable: a base_commit git cannot find", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  commit(workspace, "init");
  const result = declarationGrain(workspace, "0000000000000000000000000000000000000000", "a.mjs");
  assert.deepEqual(result, {
    path: "a.mjs",
    grain: "file",
    reason: "base_commit_unreachable",
    detail: { base_commit: "0000000000000000000000000000000000000000" },
  });
});

// verifies: B-6dc34a72
test("added_file: absent at base_commit, present at HEAD", () => {
  const workspace = initRepo();
  write(workspace, "keep.mjs", "function keep() { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  commit(workspace, "add a");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.deepEqual(result, { path: "a.mjs", grain: "file", reason: "added_file" });
});

// verifies: B-6dc34a72
test("deleted_file: present at base_commit, absent at HEAD", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  const base = commit(workspace, "init");
  remove(workspace, "a.mjs");
  commit(workspace, "remove a");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.deepEqual(result, { path: "a.mjs", grain: "file", reason: "deleted_file" });
});

// verifies: B-6dc34a72
test("deleted_file: absent at base_commit and absent at HEAD still reports deleted_file, not a thrown failure", () => {
  // A goal can create a path, record it with `work done --changed`, then
  // delete it again before close: the path never existed at base_commit and
  // does not exist now either. "Absent now" is what deleted_file means,
  // regardless of base_commit, so this must not be read as an unanswerable
  // question.
  const workspace = initRepo();
  write(workspace, "keep.mjs", "function keep() { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  commit(workspace, "add a");
  remove(workspace, "a.mjs");
  commit(workspace, "remove a");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.deepEqual(result, { path: "a.mjs", grain: "file", reason: "deleted_file" });
});

// verifies: B-6dc34a72
test("does_not_compile_at_base: the base version fails to split, suffixed _at_base", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a( { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  commit(workspace, "fix a");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "file");
  assert.equal(result.reason, "lex_failed_at_base");
});

// verifies: B-6dc34a72
test("does_not_compile_now: the working-tree version fails to split, suffixed _now", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a( { return 1; }\n");
  commit(workspace, "break a");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "file");
  assert.equal(result.reason, "lex_failed_now");
});

// verifies: B-6dc34a72
test("header_changed: a change above the first declaration sends the file per-file", () => {
  // A comment directly above a declaration is that declaration's own leading
  // comment (S1), not the header -- so a file with zero declarations is the
  // clean way to make the header the whole file's content and change only it.
  const workspace = initRepo();
  write(workspace, "a.mjs", "// header v1\n// unchanged\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "// header v2\n// unchanged\n");
  commit(workspace, "change header");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.deepEqual(result, { path: "a.mjs", grain: "file", reason: "header_changed" });
});

// verifies: B-6dc34a72
test("declaration grain: a change to a nameless top-level statement narrows to that piece", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n(function () { a(); })();\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\n(function () { a(); a(); })();\n");
  commit(workspace, "change the iife");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  // The named declaration is untouched, so only the nameless piece is named
  // -- by the same stable synthetic position key the reach graph uses.
  assert.deepEqual(result.changed, []);
  assert.deepEqual(result.changed_nameless, ["(nameless #0)"]);
});

// verifies: B-6dc34a72
test("declaration grain: a path whose nameless pieces are all unchanged carries an empty changed_nameless", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n(function () { a(); })();\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 100; }\n(function () { a(); })();\n");
  commit(workspace, "change a only");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function a"]);
  assert.deepEqual(result.changed_nameless, []);
});

// verifies: B-6dc34a72
test("declaration grain: of two nameless pieces, the multiset comparison names only the changed one", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "(function () { first(); })();\n(function () { second(); })();\n");
  const base = commit(workspace, "init");
  // The second piece is byte-identical to its base counterpart; only the
  // first changed, and the multiset must consume the unchanged one.
  write(workspace, "a.mjs", "(function () { firstChanged(); })();\n(function () { second(); })();\n");
  commit(workspace, "change the first iife");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed_nameless, ["(nameless #0)"]);
});

// verifies: B-6dc34a72
test("nameless_declaration_changed: an after-side nameless piece with no text to normalize cannot be aligned, so the path falls back to file grain", () => {
  // `changedNamelessPieces` recognizes exactly one form for a nameless
  // piece -- its own text, as a string. A synthetic declaration carrying no
  // text matched no form, so the comparison refuses to guess: it reports
  // `ok: false` and names every after-side piece, which is what makes
  // `declarationGrain` keep the old whole-file answer. Real files never
  // produce this, so it is fed directly (code-quality rule 17).
  const before = { ok: true, declarations: [{ kind: "nameless", name: null, text: "(function () { a(); })();" }] };
  const after = { ok: true, declarations: [{ kind: "nameless", name: null, text: undefined }] };
  const result = changedNamelessPieces(before, after);
  assert.equal(result.ok, false);
  assert.deepEqual(result.changed.map((piece) => piece.index), [0]);
});

// verifies: B-6dc34a72
test("declaration grain: an added declaration alongside a nameless change reports both", () => {
  // A changed nameless piece no longer pre-empts the narrowing: the added
  // named declaration and the changed nameless piece are both named, each
  // in its own field.
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n(function () { a(); })();\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n(function () { a(); a(); })();\n");
  commit(workspace, "add b and change the iife");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function b"]);
  assert.deepEqual(result.changed_nameless, ["(nameless #0)"]);
});

// verifies: B-6dc34a72
test("declaration grain: a change inside one function reports exactly that function", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 100; }\nfunction b() { return 2; }\n");
  commit(workspace, "change a");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function a"]);
  assert.equal(result.before.ok, true);
  assert.equal(result.after.ok, true);
});

// verifies: B-6dc34a72
test("declaration grain: an added function and a removed function are both reported", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction c() { return 3; }\n");
  commit(workspace, "swap b for c");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function b", "function c"]);
});

// verifies: B-6dc34a72
test("declaration grain: a change to a doc comment above a function reports that function", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n// about b\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\n// about b, revised\nfunction b() { return 2; }\n");
  commit(workspace, "revise the comment above b");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function b"]);
});

// verifies: B-6dc34a72
test("declaration grain: a whitespace-only change inside a function reports it", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() {\n  return 2;\n}\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() {\n\n  return 2;\n}\n");
  commit(workspace, "add a blank line inside b");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function b"]);
});

// verifies: B-6dc34a72
test("declaration grain: no reported changes when nothing actually differs", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, []);
});

// verifies: B-6dc34a72
test("WORK-0031: appending a declaration at the end does not mark the previously-last declaration changed", () => {
  // A declaration's segment runs from its lead line to the line before the
  // next declaration's lead, so it captures the blank lines that follow it.
  // Appending `function c` moves that boundary for `function b` and gives it
  // an extra trailing blank line it never had before, though `b`'s own code
  // is untouched -- that must not count as a change.
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n\nfunction b() { return 2; }\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\n\nfunction b() { return 2; }\n\nfunction c() { return 3; }\n");
  commit(workspace, "append c");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function c"]);
});

// verifies: B-6dc34a72
test("WORK-0031: a real whitespace change inside a declaration's body still counts as changed even when a declaration follows it", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n\nfunction b() {\n  return 2;\n}\n");
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", "function a() { return 1; }\n\nfunction b() {\n\n  return 2;\n}\n");
  commit(workspace, "add a blank line inside b");
  const result = declarationGrain(workspace, base, "a.mjs");
  assert.equal(result.grain, "declaration");
  assert.deepEqual(result.changed, ["function b"]);
});

// verifies: B-6dc34a72
test("a genuine git failure fails loudly instead of reading as added_file or deleted_file", () => {
  const workspace = initRepo();
  write(workspace, "a.mjs", "function a() { return 1; }\n");
  const base = commit(workspace, "init");
  // `cat-file -e <base>` (the base_commit_unreachable check) reads the commit
  // object, which stays intact; only the blob holding a.mjs's content at that
  // commit is removed. So the commit resolves fine and `git show <base>:a.mjs`
  // fails with "bad object", not one of the "does not exist" messages that
  // mean absence -- proving a real git failure is never folded into
  // added_file/deleted_file.
  const blob = execFileSync("git", ["-C", workspace, "rev-parse", `${base}:a.mjs`], { encoding: "utf8" }).trim();
  removeGitObject(workspace, blob);
  assert.throws(() => declarationGrain(workspace, base, "a.mjs"), (error) => error.code === "git_failed");
});

/* ------------------------------------- synchronization-only lock reach */

// The controller's goal-write lock table, its two writers, an unchanged
// transaction class that takes and releases the lock, a reader of the lock
// table (B-22222222), and a helper the transaction uses whose change is the
// goal's. Each part can be overridden to build one counterexample.
const LOCK_PATH = ".gdd-controller/commands/_runtime.mjs";

function lockFixture(parts = {}) {
  const p = {
    binding: "const goalWriteLocks = new Map();",
    lock: "function lockGoalWrite(context, goalId) { if (goalWriteLocks.has(goalId)) return; goalWriteLocks.set(goalId, { path: context.path, fd: 1 }); }",
    unlock: "function unlockGoalWrite(goalId) { const lock = goalWriteLocks.get(goalId); if (!lock) return; goalWriteLocks.delete(goalId); }",
    helper: "function helper() { return 1; }",
    ctor: "constructor(context, goalId) { this.context = context; this.goalId = goalId; lockGoalWrite(context, goalId); }",
    commitBody: "unlockGoalWrite(this.goalId);",
    value: "value() { return helper(); }",
    extraMember: "",
    extra: "",
    heritage: "",
    ...parts,
  };
  return [
    "// governs: none", p.binding,
    "// governs: none", p.lock,
    "// governs: none", p.unlock,
    "// governs: none", p.helper,
    "// governs: B-11111111",
    `class GoalTx${p.heritage} {`,
    `  ${p.ctor}`,
    `  ${p.value}`,
    `  commit() { try { return 1; } finally { ${p.commitBody} } }`,
    `  ${p.extraMember}`,
    "}",
    "// governs: B-22222222",
    "function lockReader(goalId) { return goalWriteLocks.get(goalId)?.path; }",
    ...[p.extra].flat().filter(Boolean).flatMap((line) => ["// governs: none", line]),
    "",
  ].join("\n");
}

function lockBehavior(id) {
  return { id, statement: `statement for ${id}`, status: "active", applies_to: [LOCK_PATH] };
}

/** Asked behaviors after changing `before` into `after` at `path`. */
function askedAcross(before, after, path = LOCK_PATH) {
  const workspace = initRepo();
  write(workspace, path, before);
  const base = commit(workspace, "base");
  write(workspace, path, after);
  commit(workspace, "change");
  const perFile = [lockBehavior("B-11111111"), lockBehavior("B-22222222")].map((b) => ({ ...b, applies_to: [path] }));
  const result = narrowBehaviorOverlap(workspace, base, [path], () => perFile, () => []);
  return { ids: result.behaviors.map((b) => b.id).sort(), affected: result.grain[0].affected };
}

const CHANGED_HELPER = { helper: "function helper() { return 2; }" };

// verifies: B-18abff70
test("sync lock: an unchanged transaction taking and releasing the unchanged goal-write lock does not pull in lock-table readers", () => {
  const { ids, affected } = askedAcross(lockFixture(), lockFixture(CHANGED_HELPER));
  assert.deepEqual(ids, ["B-11111111"]);
  assert.ok(affected.includes("class GoalTx"));
  assert.ok(!affected.includes("binding goalWriteLocks"));
  assert.ok(!affected.includes("function lockReader"));
});

// verifies: B-18abff70
test("sync lock: the same change outside .gdd-controller/commands/_runtime.mjs keeps the lock table written shared state", () => {
  const { ids } = askedAcross(lockFixture(), lockFixture(CHANGED_HELPER), "lib/other.mjs");
  assert.deepEqual(ids, ["B-11111111", "B-22222222"]);
});

// verifies: B-18abff70
test("sync lock: conservative reach is retained for every form the exception does not establish", () => {
  const cases = {
    "changed lock helper": [{}, { unlock: "function unlockGoalWrite(goalId) { const lock = goalWriteLocks.get(goalId); goalWriteLocks.delete(goalId); }" }],
    "changed lock binding": [{}, { binding: "const goalWriteLocks = new Map([]);" }],
    "another direct writer": [{ extra: "function clearLocks() { goalWriteLocks.clear(); }" }, { extra: "function clearLocks() { goalWriteLocks.clear(); }" }],
    "changed caller input": [{ extra: "function open(context) { return new GoalTx(context, \"G\"); }" }, { extra: "function open(context) { return new GoalTx(context, \"H\"); }" }],
    "caller fed by a changed declaration": [
      { extra: "function open(context) { return new GoalTx(context, helper()); }" },
      { extra: "function open(context) { return new GoalTx(context, helper()); }" },
    ],
    "unrecognized argument form": [{ commitBody: "unlockGoalWrite(String(this.goalId));" }, { commitBody: "unlockGoalWrite(String(this.goalId));" }],
    "derived local argument": [{ commitBody: "const id = this.goalId; unlockGoalWrite(id);" }, { commitBody: "const id = this.goalId; unlockGoalWrite(id);" }],
    "member reassigned outside the constructor": [{ extraMember: "rename(id) { this.goalId = id; }" }, { extraMember: "rename(id) { this.goalId = id; }" }],
    "member reassigned through a computed key": [{ commitBody: "this[\"goalId\"] = helper(); unlockGoalWrite(this.goalId);" }, { commitBody: "this[\"goalId\"] = helper(); unlockGoalWrite(this.goalId);" }],
    "member assigned a derived value": [
      { ctor: "constructor(context, goalId) { this.context = context; this.goalId = goalId.trim(); lockGoalWrite(context, goalId); }" },
      { ctor: "constructor(context, goalId) { this.context = context; this.goalId = goalId.trim(); lockGoalWrite(context, goalId); }" },
    ],
    "reassigned parameter": [
      { ctor: "constructor(context, goalId) { goalId = context.id; this.context = context; this.goalId = goalId; lockGoalWrite(context, goalId); }" },
      { ctor: "constructor(context, goalId) { goalId = context.id; this.context = context; this.goalId = goalId; lockGoalWrite(context, goalId); }" },
    ],
    "module binding the transaction assigns from changed code feeds the lock argument": [
      { value: "value() { lastId = helper(); return lastId; }", extra: ["let lastId = null;", "function open(context) { return new GoalTx(context, lastId); }"] },
      { value: "value() { lastId = helper(); return lastId; }", extra: ["let lastId = null;", "function open(context) { return new GoalTx(context, lastId); }"] },
    ],
    "lock helper passed as a value": [{ extraMember: "later() { return [unlockGoalWrite]; }" }, { extraMember: "later() { return [unlockGoalWrite]; }" }],
  };
  for (const [label, [beforeParts, afterParts]] of Object.entries(cases)) {
    const { ids } = askedAcross(lockFixture(beforeParts), lockFixture({ ...beforeParts, ...afterParts, ...CHANGED_HELPER }));
    assert.deepEqual(ids, ["B-11111111", "B-22222222"], label);
  }
});

// verifies: B-18abff70
test("sync lock: a class whose member assignment can run other code keeps the lock table written shared state", () => {
  // `this.goalId = goalId` runs an accessor (or one on a replaced prototype),
  // so the unlocked value is whatever changed code produced.
  const accessor = "set goalId(v) { this._g = helper(); } get goalId() { return this._g; }";
  const cases = {
    "accessor named after the member": [{ extraMember: accessor }, {}],
    "accessor keyed by a string literal": [{ extraMember: "set \"goalId\"(v) { this._g = helper(); } get \"goalId\"() { return this._g; }" }, {}],
    "static accessor": [{ extraMember: "static set goalId(v) { helper(); }" }, {}],
    "prototype replaced through __proto__": [
      { ctor: "constructor(context, goalId) { this.__proto__ = helper(); this.context = context; this.goalId = goalId; lockGoalWrite(context, goalId); }" },
      {},
    ],
    "accessor defined on the class prototype": [
      { extraMember: "rekey() { Object.defineProperty(GoalTx.prototype, \"goalId\", { set: helper }); }" },
      {},
    ],
    "class prototype re-parented": [{ extraMember: "rekey() { Object.setPrototypeOf(GoalTx.prototype, helper()); }" }, {}],
    "legacy setter definition": [{ extraMember: "rekey() { GoalTx.prototype.__defineSetter__(\"goalId\", helper); }" }, {}],
  };
  for (const [label, [beforeParts, afterParts]] of Object.entries(cases)) {
    const { ids } = askedAcross(lockFixture(beforeParts), lockFixture({ ...beforeParts, ...afterParts, ...CHANGED_HELPER }));
    assert.deepEqual(ids, ["B-11111111", "B-22222222"], label);
  }
});

// verifies: B-18abff70
test("sync lock: a transaction instance that reaches other code keeps the lock table written shared state", () => {
  // Each lets code outside the class body rewrite `this.goalId` before the
  // unlock: the instance escapes to a changed helper, or a changed parent
  // class's methods run on it.
  const rekeyingHelper = { helper: "function helper(tx) { if (tx) tx.goalId = \"X\"; return 2; }" };
  const cases = {
    "instance passed to a changed helper": [{ extraMember: "rekey() { return helper(this); }" }, rekeyingHelper],
    "instance inside an object literal": [{ extraMember: "rekey() { return helper({ tx: this }); }" }, rekeyingHelper],
    "instance bound through call": [{ extraMember: "rekey() { return helper.call(null, this); }" }, rekeyingHelper],
    "instance captured by a returned arrow": [{ extraMember: "rekey() { return helper(() => this); }" }, rekeyingHelper],
    "instance passed inside a template substitution": [{ extraMember: "rekey() { return `${helper(this)}`; }" }, rekeyingHelper],
    "changed parent class": [
      { heritage: " extends Base", extra: "class Base { rekey() { this.goalId = helper(); } }" },
      { heritage: " extends Base", extra: "class Base { rekey() { this.goalId = helper(); } }", ...CHANGED_HELPER },
    ],
  };
  const narrowed = Object.entries(cases).filter(([, [beforeParts, afterParts]]) => {
    const before = lockFixture({ helper: "function helper(tx) { return 1; }", ...beforeParts });
    const after = lockFixture({ helper: "function helper(tx) { return 1; }", ...beforeParts, ...afterParts });
    return !askedAcross(before, after).ids.includes("B-22222222");
  }).map(([label]) => label);
  assert.deepEqual(narrowed, []);
});

// verifies: B-18abff70
test("sync lock: a lock argument is bound by the scope that actually declares it", () => {
  // Each lock argument shares its name with an unaffected module-level data
  // binding, but at the call site the name is bound by something else: an
  // outer function's parameter, a nested callback's, a catch clause's, or a
  // nested declaration -- or `this` is not the transaction instance. (The
  // module name is not `goalId`: the lock helpers' own parameters share that
  // name, which keeps such a binding affected for an unrelated reason.)
  const moduleLockId = 'const lockId = "M";';
  const cases = {
    "outer parameter used in a nested braced arrow": [moduleLockId,
      "function closeAll(context, lockId) { [1].forEach((n) => { unlockGoalWrite(lockId); }); return helper(); }",
      "function open(context) { return closeAll(context, helper()); }"],
    "parameter of a nested arrow fed by changed code": [moduleLockId,
      "function closeAll(context) { const release = (lockId) => { unlockGoalWrite(lockId); }; return release(helper()); }"],
    "parameter of a concise arrow": [moduleLockId,
      "function closeAll(context) { [helper()].forEach((lockId) => unlockGoalWrite(lockId)); return 1; }"],
    "parameter of a parenthesis-free arrow": [moduleLockId,
      "function closeAll(context) { [helper()].forEach(lockId => unlockGoalWrite(lockId)); return 1; }"],
    "catch clause parameter": [moduleLockId,
      "function closeAll(context) { try { helper(); } catch (lockId) { unlockGoalWrite(lockId); } return 1; }"],
    "nested function declaration": [moduleLockId,
      "function closeAll(context) { function lockId() { return helper(); } unlockGoalWrite(lockId); return 1; }"],
  };
  const narrowed = Object.entries(cases).filter(([, extra]) => {
    return !askedAcross(lockFixture({ extra }), lockFixture({ extra, ...CHANGED_HELPER })).ids.includes("B-22222222");
  }).map(([label]) => label);
  const memberCase = { extraMember: "later() { const o = { m() { unlockGoalWrite(this.goalId); } }; return o.m(); }" };
  if (!askedAcross(lockFixture(memberCase), lockFixture({ ...memberCase, ...CHANGED_HELPER })).ids.includes("B-22222222")) {
    narrowed.push("this inside a nested object method");
  }
  assert.deepEqual(narrowed, []);
  // The outer function's own parameter, with no changed caller, and a module
  // binding used directly are still established.
  const outer = [moduleLockId, "function closeAll(context, lockId) { [1].forEach((n) => { unlockGoalWrite(lockId); }); return helper(); }",
    "function closeOne(context) { [1].forEach((n) => { unlockGoalWrite(lockId); }); return helper(); }"];
  assert.deepEqual(askedAcross(lockFixture({ extra: outer }), lockFixture({ extra: outer, ...CHANGED_HELPER })).ids, ["B-11111111"]);
});

// verifies: B-18abff70
test("sync lock: a lock call whose this is not the instance, or near evaluated code, keeps the lock table written shared state", () => {
  // `this` in a static field or static block is the class, and in an
  // object literal's method it is that object; `eval` and `with` run or
  // resolve code the scan never reads. Each lets changed code choose the key.
  const keyCtor = { ctor: "constructor(context, goalId) { this.context = context; this.goalId = goalId; this.lockKey = goalId; lockGoalWrite(context, goalId); }" };
  const evalHelper = { helper: "function helper() { return \"this.goalId = 'X'\"; }" };
  const lockId = "let lockId = \"M\";";
  const cases = {
    "static arrow field": { ...keyCtor, extraMember: "static lockKey = helper(); static release = () => { unlockGoalWrite(this.lockKey); };" },
    "arrow in a static block": { ...keyCtor, extraMember: "static lockKey = helper(); static { GoalTx.release = () => { unlockGoalWrite(this.lockKey); }; }" },
    "method of an object literal field": { extraMember: "holder = { goalId: helper(), m() { unlockGoalWrite(this.goalId); } };" },
    "direct eval in the transaction": { commitBody: "eval(helper()); unlockGoalWrite(this.goalId);", after: evalHelper },
    "direct eval in another affected declaration": {
      extra: [lockId, "function closeOne(context) { unlockGoalWrite(lockId); return helper(); }", "function rekey() { eval(helper()); }"],
      after: { helper: "function helper() { return \"lockId = 'X'\"; }" },
    },
    "with statement around the lock call": {
      extra: [lockId, "function closeOne(context) { with (helper()) { unlockGoalWrite(lockId); } return 1; }"],
      after: { helper: "function helper() { return { lockId: \"X\" }; }" },
    },
  };
  const narrowed = Object.entries(cases).filter(([, { after = CHANGED_HELPER, ...parts }]) => {
    return !askedAcross(lockFixture(parts), lockFixture({ ...parts, ...after })).ids.includes("B-22222222");
  }).map(([label]) => label);
  assert.deepEqual(narrowed, []);
});

// verifies: B-18abff70
test("sync lock: a call through the instance to code outside the class, or a name the scan cannot spell, keeps the lock table written shared state", () => {
  // A call through `this.<name>` hands the instance to whatever that name
  // holds; only a method declared in the class body is code the scan reads.
  // `this.constructor` reaches the prototype, and an escaped identifier
  // spells a member name the member scan matches literally.
  const rekeyingHelper = { helper: "function helper(tx) { if (this) this.goalId = \"X\"; if (tx && tx.prototype) Object.defineProperty(tx.prototype, \"goalId\", { set() {} }); return 2; }" };
  const cases = {
    "member holding a changed helper, called": { extraMember: "rekey() { this.callback = helper; this.callback(); }" },
    "optional call of the member": { extraMember: "rekey() { this.callback = helper; this.callback?.(); }" },
    "optional receiver": { extraMember: "rekey() { this.callback = helper; this?.callback(); }" },
    "private member called": { extraMember: "#callback = helper; rekey() { this.#callback(); }" },
    "parenthesized member called": { extraMember: "rekey() { this.callback = helper; (this.callback)(); }" },
    "tagged member": { extraMember: "rekey() { this.callback = helper; this.callback`x`; }" },
    "member called with the lock key": { extraMember: "rekey() { this.callback = helper; this.callback(this.goalId); }" },
    "class field shadowing a method": { extraMember: "rekey = helper; rekey() { return 1; } go() { this.rekey(); }" },
    // A quoted or computed key is blanked or unread in the masked text, so
    // the member-name count cannot see the field that shadows the method.
    "quoted field shadowing an empty method": { extraMember: "\"rekey\" = helper; rekey() {} go() { this.rekey(); }" },
    "quoted field shadowing a method": { extraMember: "\"rekey\" = helper; rekey() { return 1; } go() { this.rekey(); }" },
    "single-quoted field shadowing a method": { extraMember: "'rekey' = helper; rekey() { return 1; } go() { this.rekey(); }" },
    "computed string key shadowing a method": { extraMember: "[\"rekey\"] = helper; rekey() { return 1; } go() { this.rekey(); }" },
    "computed single-quoted key shadowing a method": { extraMember: "['rekey'] = helper; rekey() { return 1; } go() { this.rekey(); }" },
    "computed template key shadowing a method": { extraMember: "[`rekey`] = helper; rekey() { return 1; } go() { this.rekey(); }" },
    "computed concatenated key shadowing a method": { extraMember: "[\"re\" + \"key\"] = helper; rekey() { return 1; } go() { this.rekey(); }" },
    "quoted field before the constructor": {
      ctor: "\"rekey\" = helper; constructor(context, goalId) { this.context = context; this.goalId = goalId; lockGoalWrite(context, goalId); }",
      extraMember: "rekey() { return 1; } go() { this.rekey(); }",
    },
    "method reassigned then called": { extraMember: "rekey() { return 1; } go() { this.rekey = helper; this.rekey(); }" },
    "constructor reached through the instance": { extraMember: "rekey() { return helper(this.constructor); }" },
    "member name spelled with a unicode escape": { extraMember: "rekey() { this.goal\\u0049d = helper(); }" },
  };
  const narrowed = Object.entries(cases).filter(([, parts]) => {
    const before = lockFixture({ helper: "function helper(tx) { return 1; }", ...parts });
    const after = lockFixture({ ...parts, ...rekeyingHelper });
    return !askedAcross(before, after).ids.includes("B-22222222");
  }).map(([label]) => label);
  assert.deepEqual(narrowed, []);
  // A call to a method the class body declares, never reassigned, is still
  // established.
  const declared = { commitBody: "this.value(); unlockGoalWrite(this.goalId);" };
  assert.deepEqual(askedAcross(lockFixture(declared), lockFixture({ ...declared, ...CHANGED_HELPER })).ids, ["B-11111111"]);
});

// verifies: B-18abff70
test("sync lock: a changed declaration that takes the lock still writes the lock table", () => {
  const before = lockFixture({ extra: "function open(context, goalId) { lockGoalWrite(context, goalId); return 1; }" });
  const after = lockFixture({ extra: "function open(context, goalId) { lockGoalWrite(context, goalId); return 2; }" });
  assert.deepEqual(askedAcross(before, after).ids, ["B-22222222"]);
});

/** A split holding only nameless top-level pieces, in the given order. */
function namelessSplit(...texts) {
  return { ok: true, declarations: texts.map((text) => ({ kind: "nameless", name: null, text, start_line: 1 })) };
}

// verifies: B-eb11db28
test("one comparison: a nameless piece whose only difference is trailing whitespace reads unchanged", () => {
  const before = namelessSplit("(function () { a(); })();");
  const after = namelessSplit("(function () { a(); })();   ");
  assert.deepEqual(changedNamelessPieces(before, after), { ok: true, changed: [], removed: [] });
  assert.deepEqual(changedDeclarations(before, after), []);
});

// verifies: B-eb11db28
test("one comparison: two identical pieces before and three after consume one base occurrence each, leaving one changed", () => {
  const before = namelessSplit("a();", "a();");
  const after = namelessSplit("a();", "a();", "a();");
  const pieces = changedNamelessPieces(before, after);
  assert.equal(pieces.ok, true);
  assert.deepEqual(pieces.changed.map((piece) => piece.index), [2]);
  // The classification demand reads the same comparison, so it names the
  // same one piece rather than all three.
  assert.deepEqual(changedDeclarations(before, after), [pieces.changed[0].declaration]);
});

// verifies: B-eb11db28
test("one comparison: a piece with no text to normalize sends both callers the same every-piece answer", () => {
  // A synthetic declaration carrying no text matched no form, so the
  // comparison refuses to guess and names every head-side piece
  // (code-quality rule 17). Real files never produce this, so it is fed
  // directly.
  const before = namelessSplit("a();");
  const after = { ok: true, declarations: [{ kind: "nameless", name: null, text: "a();" }, { kind: "nameless", name: null, text: undefined }] };
  const pieces = changedNamelessPieces(before, after);
  assert.equal(pieces.ok, false);
  assert.deepEqual(pieces.changed.map((piece) => piece.index), [0, 1]);
  assert.deepEqual(changedDeclarations(before, after), after.declarations);
});

// verifies: B-8c16086b, B-b385f413
test("controller .mjs sources contain zero raw NUL bytes and preserve \\0-delimited hashId, deriveOperationId, and import keys", () => {
  const mjsFiles = readdirSync(controllerRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
    .map((entry) => join(entry.parentPath ?? controllerRoot, entry.name));
  assert.ok(mjsFiles.length > 0);
  for (const file of mjsFiles) {
    assert.equal(readFileSync(file).includes(0), false, `raw 0x00 byte found in ${file}`);
  }

  const expectedHash = `B-${createHash("sha256").update("a\u0000b").digest("hex").slice(0, 8)}`;
  assert.equal(hashId("B", "a", "b"), expectedHash);
  const expectedOp = `op-${createHash("sha256").update("status\u0000{\"a\":1}").digest("hex").slice(0, 24)}`;
  assert.equal(deriveOperationId("status", { a: 1 }), expectedOp);

  // Import key \0 delimiter keeps module import entries aligned across edits (behavior narrowing).
  const repo = initRepo();
  try {
    write(repo, "mod.mjs", "import { foo as x, bar } from './dep.mjs';\nexport function f() { return x + bar; }\n");
    const baseCommit = commit(repo, "base");
    write(repo, "mod.mjs", "import { baz as x, bar } from './dep.mjs';\nexport function f() { return x + bar; }\n");
    const grain = declarationGrain(repo, baseCommit, "mod.mjs", "worktree");
    assert.equal(grain.grain, "declaration");
    assert.deepEqual(grain.changed, ["import ./dep.mjs"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
