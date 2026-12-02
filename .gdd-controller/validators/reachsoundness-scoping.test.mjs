// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { narrowBehaviorOverlap } from "../lib/narrowing.mjs";
import { LIB_DIR, initRepo, write, commit, fakeBehavior, fixedCandidates, noAdditions } from "./reachsoundness-fixture.mjs";


/* ---------------- shadowing soundness gap: nested function parameters ---------------- */

// verifies: B-18abff70
test("reach: GAP4 -- the certifier's reproducer -- a NESTED function's parameter does not shadow an outer write of the same name", () => {
  const workspace = initRepo("gdd-reach-shadow-gap4-nested-param-outer-write-");
  // `isFunctionParameter` used to scan every parameter list ANYWHERE in the
  // declaration's text and answer once for the whole thing -- so `inner`'s
  // own `state` parameter, nested two levels down, made the whole of
  // `mutate` look shadowed and dropped the real module-level write sitting
  // above it. The write and the parameter now belong to different spans:
  // `inner`'s parameter binds only `inner`'s own body.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); state.push(1); function inner(state) { return state; } }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP4 control -- a write INSIDE a nested function's own body IS shadowed by that function's parameter", () => {
  const workspace = initRepo("gdd-reach-shadow-gap4-nested-param-inner-write-");
  // Same nesting as the certifier's case, but the write sits inside `inner`'s
  // own body this time -- `inner`'s parameter does shadow it, same as it
  // would if `inner` were the only function in the file.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); function inner(state) { state.push(1); } }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP4 -- a write OUTSIDE a local arrow's body is not shadowed by that arrow's own parameter", () => {
  const workspace = initRepo("gdd-reach-shadow-gap4-arrow-body-outside-write-");
  // `f`'s arrow parameter shadows the write inside its own body; the second
  // write, back in `mutate`'s own body after the arrow's declaration, is
  // not -- one shadowed write must not hide a real one that follows it.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const f = (state) => { state.push(1); }; state.push(2); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP4 -- an OUTER function's parameter shadows a write inside a nested function's body too", () => {
  const workspace = initRepo("gdd-reach-shadow-gap4-outer-param-covers-nested-body-");
  // `mutate`'s own parameter `state` binds `mutate`'s whole body, and `inner`
  // -- nested inside that body, taking no parameter of its own -- sits in the
  // span chain `mutate`'s parameter already covers, so the write inside
  // `inner` is shadowed too, exactly as if it had been written directly in
  // `mutate`'s own body.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(state) { helper(); function inner() { state.push(1); } }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP4 -- a catch parameter shadows only its own block, even beside a nested function", () => {
  const workspace = initRepo("gdd-reach-shadow-gap4-catch-nested-");
  // `catch (state)` shadows the write inside its own block; the second write,
  // back in `mutate`'s own body after the `try`/`catch` closes, is not.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); try { helper(); } catch (state) { state.push(1); } state.push(2); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP4 control -- a parameter still shadows its own function's whole body with no nesting involved", () => {
  const workspace = initRepo("gdd-reach-shadow-gap4-plain-param-control-");
  // No nesting at all -- proves the per-write-position model still gets the
  // ordinary, un-nested case right: a function's own parameter shadows
  // every write in its own body.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(state) { helper(); state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


/* -------- shadowing soundness gap: local declarators in binding position -------- */

// verifies: B-18abff70
test("reach: GAP5 -- the certifier's reproducer -- a destructured local's VALUE alias does not shadow the module binding", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-local-key-not-binding-");
  // `const { state: alias } = source` renames the module-level property
  // `state` to a local `alias` -- `state` here is a property KEY being read
  // off `source`, never a binding, so `state.push(1)` still writes the
  // module-level `state`. The old substring regex `\b(?:const|let|var)\s*
  // \{[^{}]*\bstate\b` matched `state` anywhere inside the braces, key or
  // not, and wrongly treated this as a local declaration -- the unsafe
  // direction, dropping a real module-level write.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const { state: alias } = source; state.push(1); return alias; }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP5 control -- a destructured local whose KEY is the module binding name IS a binding of its VALUE", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-local-key-is-binding-control-");
  // The mirror image of the previous test: `{ key: state }` binds a local
  // named `state` from `source`'s `key` property -- a real shadowing local.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const { key: state } = source; state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(result.grain[0].affected.includes("function mutate"),
    `expected mutate in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP5 control -- a plain shorthand destructured local still shadows the module binding", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-local-shorthand-control-");
  // Regression guard: `const { state } = source` -- shorthand, no colon at
  // all -- must still be recognized as binding `state`, exactly as the old
  // substring regex already got right.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const { state } = source; state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP5 -- an array destructuring local skips its own elision hole", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-local-array-elision-");
  // `const [ , state ] = source` binds `state` at the second slot; the
  // elision hole before it contributes nothing -- a real shadowing local.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const [ , state ] = source; state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP5 -- a name read only by a local destructuring default is not a binding of it", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-local-default-reference-");
  // `const { a = state } = source` reads `state` only inside `a`'s default
  // expression -- a REFERENCE, never a binding of `state` itself, so the
  // later `state.push(1)` still writes the module-level `state`.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const { a = state } = source; state.push(1); return a; }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP5 -- a nested destructuring local is still recognized as a binding two levels deep", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-local-nested-binding-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); let { a: { b: state } } = source; state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP5 -- a multi-declarator statement's second target still binds in position, not by key", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-multi-declarator-");
  // `const other = 1, { state: alias } = source;` -- two declarators in one
  // statement, comma-separated at the statement's own top level. The first
  // binds `other`; the second's KEY `state` is not a binding, so the write
  // still reaches the module-level `state`.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const other = 1, { state: alias } = source; state.push(1); return other + alias; }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP5 -- a catch destructuring pattern's key is not a binding, only its value alias is", () => {
  const workspace = initRepo("gdd-reach-shadow-gap5-catch-pattern-key-");
  // `catch ({ state: alias })` -- same binding-position rule applied to a
  // catch parameter's own pattern: `state` is a property key, `alias` is
  // the binding, so the write inside the catch block still reaches the
  // module-level `state`.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { try { helper(); } catch ({ state: alias }) { state.push(1); return alias; } }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


/* ---------- GAP6: keyword/write anchors must run over MASKED text only ---------- */

// verifies: B-18abff70
test("reach: GAP6 -- the certifier's reproducer -- a 'let' spelled inside a string is not a phantom local", () => {
  const workspace = initRepo("gdd-reach-shadow-gap6-string-phantom-let-");
  // `"let state;"` is a STRING, not a declaration. Before masking, the raw
  // `localDeclaratorSpans` keyword scan matched `let state` inside it,
  // called `state` locally bound in `mutate`, and silently dropped the real
  // module-level write `state.push(1)` right after it -- GPT-5.6 Sol, round
  // eleven, reproduced this exact shape through the real `reach`.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    'function mutate() { helper(); const note = "let state;"; state.push(1); }',
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP6 -- a 'let' spelled inside a block or line comment is not a phantom local", () => {
  const workspace = initRepo("gdd-reach-shadow-gap6-comment-phantom-let-");
  const fixture = (n, comment) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    `function mutate() { helper(); ${comment} state.push(1); }`,
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  // The line-comment variant carries its own trailing newline: a `//`
  // comment runs to end of line, so without one the comment would swallow
  // the rest of the fixture's own source (including `mutate`'s closing
  // `}`) rather than just the phantom `let`.
  for (const comment of ["/* let state = [] */", "// let state = []\n"]) {
    write(workspace, "a.mjs", fixture(1, comment));
    const base = commit(workspace, "init");
    write(workspace, "a.mjs", fixture(2, comment));
    commit(workspace, "change helper");

    const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
    const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

    assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"],
      `comment ${JSON.stringify(comment)}: expected all three behaviors`);
    assert.ok(result.grain[0].affected.includes("binding state"),
      `comment ${JSON.stringify(comment)}: expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
    assert.ok(result.grain[0].affected.includes("function reader"),
      `comment ${JSON.stringify(comment)}: expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP6 -- a 'let' spelled inside a template literal's TEXT is not a phantom local", () => {
  const workspace = initRepo("gdd-reach-shadow-gap6-template-text-phantom-let-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const t = `let state;`; state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP6 -- a template literal's CODE (inside ${ ... }) is still real code, not masked", () => {
  const workspace = initRepo("gdd-reach-shadow-gap6-template-code-not-masked-");
  // The inner `let state = []` sits inside `${ ... }` -- real, executable
  // code, evaluated in its own IIFE -- so it genuinely shadows the write
  // immediately after it (`state.push(1)`), while the SECOND write
  // (`state.push(2)`), outside the template altogether, still reaches the
  // module binding. Masking must blank the template's literal TEXT only,
  // never the code inside its substitution.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const t = `${(() => { let state = []; return state.push(1); })()}`; state.push(2); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP6 -- a function head spelled inside a string is not a phantom parameter list", () => {
  const workspace = initRepo("gdd-reach-shadow-gap6-string-phantom-function-head-");
  // `"function inner(state) {"` is a STRING. Before masking, the raw
  // `functionBodySpanBindings` anchor could in principle match a `function`
  // keyword sitting inert inside it -- this proves it cannot bind `state`
  // and shadow the real write that follows.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    'function mutate() { helper(); const s = "function inner(state) {"; state.push(1); }',
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP6 -- a regex literal spelling 'let state' is not a phantom local", () => {
  const workspace = initRepo("gdd-reach-shadow-gap6-regex-phantom-let-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const r = /let state/; state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP6 controls -- a real local still shadows, and a real bare parameter still shadows", () => {
  // Two plain, unmasked-affecting controls proving GAP6's fix did not widen
  // shadowing itself: a genuine `let state = []` in the same body, and a
  // genuine bare parameter named `state`, both still shadow the write and
  // keep `reader` OUT of the affected set.
  const cases = [
    ["gdd-reach-shadow-gap6-control-local-", "function mutate() { helper(); let state = []; state.push(1); }"],
    ["gdd-reach-shadow-gap6-control-param-", "function mutate(state) { helper(); state.push(1); }"],
  ];
  for (const [prefix, mutateBody] of cases) {
    const workspace = initRepo(prefix);
    const fixture = (n) => [
      "// governs: B-11111111",
      "const state = [];",
      "// governs: none",
      `function helper() { return ${n}; }`,
      "// governs: B-22222222",
      mutateBody,
      "// governs: B-33333333",
      "function reader() { return state.length; }",
      "",
    ].join("\n");
    write(workspace, "a.mjs", fixture(1));
    const base = commit(workspace, "init");
    write(workspace, "a.mjs", fixture(2));
    commit(workspace, "change helper");

    const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
    const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

    assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-22222222"],
      `${mutateBody}: expected only the changed helper's own behavior`);
    assert.ok(!result.grain[0].affected.includes("binding state"),
      `${mutateBody}: expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
    assert.ok(!result.grain[0].affected.includes("function reader"),
      `${mutateBody}: expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP6 -- a write's own syntax spelled inside a string is not a real write", () => {
  const workspace = initRepo("gdd-reach-shadow-gap6-string-phantom-write-");
  // `"state.push(1)"` is a STRING -- `mutate` never actually touches the
  // module-level `state`, so changing `helper` must not reach `reader`
  // through it. This is the direction masking narrows (fewer false writes),
  // never widens.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    'function mutate() { helper(); const s = "state.push(1)"; }',
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


/* --------- GAP7: TypeScript type annotations must not defeat shadowing --------- */

// verifies: B-18abff70
test("reach: GAP7 -- the certifier's reproducer -- a typed parameter shadows a module binding in a .ts file", () => {
  const workspace = initRepo("gdd-reach-shadow-gap7-typed-param-");
  // Before the fix, the shadow/write scan read `decl.text` -- the ORIGINAL,
  // unstripped TypeScript source -- so `mutate`'s parameter read as the
  // literal text `state: string[]`, not the bare identifier `state` the
  // binding-position walker expects, and the parameter was never recognized
  // as shadowing the module-level `state` at all. Fixed by reading
  // `analysisTextOf(decl)` (the type-stripped text) instead.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state: string[] = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(state: string[]) { helper(); state.push(\"x\"); }",
    "// governs: B-33333333",
    "function read(): number { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.ts", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.ts", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.ts"), fakeBehavior("B-22222222", "a.ts"), fakeBehavior("B-33333333", "a.ts")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.ts"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(result.grain[0].affected.includes("function mutate"),
    `expected mutate in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function read"),
    `expected read NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP7 -- a typed destructured parameter shadows a module binding in a .ts file", () => {
  const workspace = initRepo("gdd-reach-shadow-gap7-typed-destructured-param-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state: string[] = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate({ state }: { state: string[] }) { helper(); state.push(\"x\"); }",
    "// governs: B-33333333",
    "function read(): number { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.ts", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.ts", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.ts"), fakeBehavior("B-22222222", "a.ts"), fakeBehavior("B-33333333", "a.ts")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.ts"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function read"),
    `expected read NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP7 -- a typed local declaration shadows a module binding in a .ts file", () => {
  const workspace = initRepo("gdd-reach-shadow-gap7-typed-local-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state: string[] = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); const state: string[] = []; state.push(\"x\"); }",
    "// governs: B-33333333",
    "function read(): number { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.ts", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.ts", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.ts"), fakeBehavior("B-22222222", "a.ts"), fakeBehavior("B-33333333", "a.ts")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.ts"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function read"),
    `expected read NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP7 control -- with no shadowing parameter, mutate DOES reach the module binding in a .ts file", () => {
  const workspace = initRepo("gdd-reach-shadow-gap7-negative-control-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state: string[] = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); state.push(\"x\"); }",
    "// governs: B-33333333",
    "function read(): number { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.ts", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.ts", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.ts"), fakeBehavior("B-22222222", "a.ts"), fakeBehavior("B-33333333", "a.ts")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.ts"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function read"),
    `expected read IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP7 -- a type annotation that merely MENTIONS the binding name is not itself a binding or a shadow", () => {
  const workspace = initRepo("gdd-reach-shadow-gap7-annotation-mentions-name-");
  // The parameter here is `x`, not `state` -- `typeof state` in its type
  // annotation is a TYPE-LEVEL reference, stripped away entirely before the
  // shadow/write scan ever sees it, so it neither binds `state` nor shadows
  // it. `state.push("x")` in the body is still a real write to the module
  // binding.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state: string[] = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(x: typeof state) { helper(); state.push(\"x\"); }",
    "// governs: B-33333333",
    "function read(): number { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.ts", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.ts", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.ts"), fakeBehavior("B-22222222", "a.ts"), fakeBehavior("B-33333333", "a.ts")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.ts"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function read"),
    `expected read IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP7 regression guard -- the same shape with no type annotations still reaches in a plain .mjs file", () => {
  const workspace = initRepo("gdd-reach-shadow-gap7-mjs-regression-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); state.push(1); }",
    "// governs: B-33333333",
    "function read() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function read"),
    `expected read IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


/* ---------------------------------- WORK-0025 (1): nameless reach nodes */

// verifies: B-18abff70
test("reach: a nameless top-level registration statement (handlers.push(helper)) writes module state end to end", () => {
  const workspace = initRepo("gdd-reach-nameless-writer-");
  const fixture = (helperBody) => [
    "// governs: none",
    "const handlers = [];",
    "// governs: none",
    `function helper() { return ${helperBody}; }`,
    "// governs: none",
    "handlers.push(helper);",
    "// governs: B-22222222",
    "export function run() { return handlers[0](); }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


/* ------------------------------ WORK-0025 (2): additional write shapes */

// verifies: B-18abff70
test("reach: a nested member mutating call (state.items.push(x)) is a write", () => {
  const workspace = initRepo("gdd-reach-nested-mutating-call-");
  const fixture = (n) => [
    "// governs: none",
    "const state = { items: [] };",
    "// governs: none",
    `export function add(x) { state.items.push(x + ${n}); }`,
    "// governs: B-22222222",
    "export function list() { return state.items; }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change add");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// verifies: B-18abff70
test("reach: a postfix member increment (state.count++) is a write", () => {
  const workspace = initRepo("gdd-reach-postfix-member-increment-");
  const fixture = (n) => [
    "// governs: none",
    "const state = { count: 0 };",
    "// governs: none",
    `export function bump() { state.count++; return ${n}; }`,
    "// governs: B-22222222",
    "export function read() { return state.count; }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change bump");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// verifies: B-18abff70
test("reach: a destructuring assignment ([count] = [...]) is a write", () => {
  const workspace = initRepo("gdd-reach-destructuring-assignment-");
  const fixture = (n) => [
    "// governs: none",
    "let count = 0;",
    "// governs: none",
    `export function inc() { [count] = [count + ${n}]; }`,
    "// governs: B-22222222",
    "export function read() { return count; }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change inc");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// verifies: B-18abff70
test("reach: a bare for-of target (for (current of list)) is a write", () => {
  const workspace = initRepo("gdd-reach-for-of-target-");
  const fixture = (n) => [
    "// governs: none",
    "let current = null;",
    "// governs: none",
    `export function scan(list) { for (current of list) { if (current === ${n}) break; } }`,
    "// governs: B-22222222",
    "export function read() { return current; }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change scan");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// verifies: B-18abff70
test("reach: Reflect.set(store, ...) and Object.defineProperty(store, ...) are writes", () => {
  const workspace = initRepo("gdd-reach-reflect-set-");
  const fixture = (n) => [
    "// governs: none",
    "const store = {};",
    "// governs: none",
    `export function put(k) { Reflect.set(store, k, ${n}); }`,
    "// governs: B-22222222",
    "export function get(k) { return store[k]; }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change put");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// verifies: B-18abff70
test("reach: optional-chained mutation (items?.push(x)) is a write", () => {
  const workspace = initRepo("gdd-reach-optional-chain-mutation-");
  const fixture = (n) => [
    "// governs: none",
    "let items = [];",
    "// governs: none",
    `export function add(x) { items?.push(x + ${n}); }`,
    "// governs: B-22222222",
    "export function all() { return items; }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change add");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// verifies: B-18abff70
test("reach: calling a declaration that writes X is itself treated as writing X, transitively", () => {
  const workspace = initRepo("gdd-reach-calls-a-writer-");
  // `install` doesn't touch `handlers` directly -- it calls `register`, which
  // does. A declaration that calls `install` must still be reached when
  // `helper` changes, through that two-hop call chain.
  const fixture = (helperBody) => [
    "// governs: none",
    "const handlers = [];",
    "// governs: none",
    "function register(f) { handlers.push(f); }",
    "// governs: none",
    `function helper() { return ${helperBody}; }`,
    "// governs: none",
    "function install() { register(helper); }",
    "// governs: none",
    "install();",
    "// governs: B-22222222",
    "export function run() { return handlers[0](); }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// Transitive writers are computed once per bind as reachability over the call
// graph; a call cycle on the way to the writer, or one that never reaches a
// writer, must answer exactly as the per-pair walk did.
// verifies: B-18abff70
test("reach: a write reached through a call cycle counts, and a cycle that never writes does not", () => {
  const fixture = (helperBody, writes) => [
    "// governs: none",
    "const handlers = [];",
    "// governs: none",
    `function register(f) { ${writes ? "handlers.push(f);" : "return f;"} }`,
    "// governs: none",
    `function helper() { return ${helperBody}; }`,
    "// governs: none",
    "function ping(n) { return n ? pong(n - 1) : register(helper); }",
    "// governs: none",
    "function pong(n) { return ping(n); }",
    "// governs: none",
    "function install() { pong(3); }",
    "// governs: none",
    "install();",
    "// governs: B-22222222",
    "export function run() { return handlers.length; }",
    "",
  ].join("\n");
  for (const [writes, expected] of [[true, ["B-22222222"]], [false, []]]) {
    const workspace = initRepo(`gdd-reach-call-cycle-${writes}-`);
    write(workspace, "m.mjs", fixture("1", writes));
    const base = commit(workspace, "init");
    write(workspace, "m.mjs", fixture("2", writes));
    commit(workspace, "change helper");
    const perFile = [fakeBehavior("B-22222222", "m.mjs")];
    const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());
    assert.deepEqual(result.behaviors.map((b) => b.id), expected, `register ${writes ? "writes" : "does not write"} handlers`);
  }
});


/* --------------------------------- WORK-0025 (3): isDataBinding comment bug */

// verifies: B-18abff70
test("reach: a comment starting with 'const' above a real let does not defeat the shared-state pass", () => {
  const workspace = initRepo("gdd-reach-comment-const-prefix-");
  const fixture = (n) => [
    "// governs: none",
    `function make(v) { return () => v + ${n}; }`,
    "/*",
    "const-correctness: handler is replaced at runtime",
    "*/",
    "// governs: none",
    "let handler = () => 0;",
    "// governs: none",
    "export function install() { handler = make(1); }",
    "// governs: B-22222222",
    "export function go() { return handler(); }",
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change make");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


/* --------------------------- WORK-0025 (4): interleaved reorder */

// verifies: B-6dc34a72
test("declarationGrain: a named declaration and a nameless statement trading places is declarations_reordered", () => {
  const workspace = initRepo("gdd-reach-reorder-interleaved-");
  const fixture = (declFirst) => {
    const decl = ["// governs: none", 'var mode = "a";', ""].join("\n");
    const stmt = ["// governs: none", 'mode = "b";', ""].join("\n");
    const tail = ["// governs: B-22222222", "export function getMode() { return mode; }", ""].join("\n");
    return (declFirst ? decl + stmt : stmt + decl) + tail;
  };
  write(workspace, "m.mjs", fixture(true));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture(false));
  commit(workspace, "swap the declaration and the nameless assignment");

  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.equal(result.grain[0].grain, "file");
  assert.equal(result.grain[0].reason, "declarations_reordered");
});


/* ------------------------ WORK-0028: call declarations are not users ------------------------ */

// verifies: B-18abff70
test("reach: a changed helper reaches a plain function user, but not a call-declaration handler that only calls it", () => {
  const workspace = initRepo("gdd-reach-call-not-user-");
  // `otherUser` is a plain named function that calls `helper` -- an ordinary
  // user, still reached. `define("cmd", ...)` is a `call` declaration (see
  // lib/declarations.mjs's CALL_HEAD) whose only connection to `helper` is
  // also calling it -- per GOAL-2026-09-close-asks-only-about-the-
  // declarations-a / WORK-0028, a `call` declaration is never added to the
  // users closure, so it must NOT come along for the ride.
  const fixture = (helperBody) => [
    "// governs: B-11111111",
    `function helper() { return ${helperBody}; }`,
    "// governs: B-22222222",
    "function otherUser() { return helper(); }",
    "// governs: B-33333333",
    'define("cmd", (context) => { return helper(); });',
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [
    fakeBehavior("B-11111111", "a.mjs"),
    fakeBehavior("B-22222222", "a.mjs"),
    fakeBehavior("B-33333333", "a.mjs"),
  ];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  // The helper's own behavior is still asked (it changed), and its plain
  // function user's behavior is still asked -- but the call declaration's
  // behavior is not, because it is never added as a user.
  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222"]);
  assert.ok(result.grain[0].affected.includes("function otherUser"),
    `expected otherUser in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("call define cmd"),
    `expected call declaration NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: a changed call declaration is itself still affected, and its own behaviors are still asked", () => {
  const workspace = initRepo("gdd-reach-call-changed-itself-");
  const fixture = (n) => [
    "// governs: B-44444444",
    `define("cmd", (context) => { return ${n}; });`,
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change cmd handler");

  const perFile = [fakeBehavior("B-44444444", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-44444444"]);
  assert.ok(result.grain[0].affected.includes("call define cmd"),
    `expected the changed call declaration itself in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


/* -------- GAP8: a `for`-header declarator scopes to the loop, not to whatever
   block merely encloses the header -------- */

// verifies: B-18abff70
test("reach: GAP8 -- the certifier's reproducer -- a for-of header declarator does not shadow a write after the loop", () => {
  const workspace = initRepo("gdd-reach-gap8-forof-write-after-");
  // `for (const state of items) { ... }` sits BEFORE the loop's own `{`, so
  // its header parentheses are enclosed by `mutate`'s function body, not the
  // loop body -- the innermost-brace rule `localDeclaratorSpans` otherwise
  // uses would wrongly attribute this declarator to `mutate`'s whole body and
  // shadow the write below the loop, dropping the module binding and its
  // reader from reach (B-18abff70's `for`-header gap; GPT-5.6 Sol round 13).
  const fixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); for (const state of items) { use(state); } state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP8 control -- a for-of header declarator DOES shadow a write inside its own loop body", () => {
  const workspace = initRepo("gdd-reach-gap8-forof-write-inside-only-");
  // Same shape as the reproducer above, but with no write after the loop --
  // the write inside the loop body is genuinely local to `state of items`
  // and must still be recognized as shadowed, or the fix above would have
  // over-corrected into always treating a for-header declarator as binding
  // nothing.
  const fixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); for (const state of items) { state.push(1); } }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP8 -- a classic three-clause for-header declarator scopes to the loop; the write after it still reaches", () => {
  // Two fixtures in one test: (a) a write AFTER the loop reaches, proving the
  // header declarator (`let state = 0`) does not leak out to shadow it the
  // way a plain enclosing-block attribution would; (b) with that trailing
  // write removed, the loop's own header writes (`state = 0`'s initializer,
  // `state++`'s own update clause) must NOT be enough to reach on their own
  // -- they sit in the header range covered by the loop's own scope, never
  // counted as a module-level write.
  const reached = initRepo("gdd-reach-gap8-classic-for-write-after-");
  const reachedFixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); for (let state = 0; state < 3; state++) { void state; } state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(reached, "a.mjs", reachedFixture(1));
  const reachedBase = commit(reached, "init");
  write(reached, "a.mjs", reachedFixture(2));
  commit(reached, "change helper");
  const reachedPerFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const reachedResult = narrowBehaviorOverlap(reached, reachedBase, ["a.mjs"], fixedCandidates(reachedPerFile), noAdditions());
  assert.deepEqual(reachedResult.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(reachedResult.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(reachedResult.grain[0].affected)}`);
  assert.ok(reachedResult.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(reachedResult.grain[0].affected)}`);

  const headerOnly = initRepo("gdd-reach-gap8-classic-for-header-only-");
  const headerOnlyFixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); for (let state = 0; state < 3; state++) { void state; } }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(headerOnly, "a.mjs", headerOnlyFixture(1));
  const headerOnlyBase = commit(headerOnly, "init");
  write(headerOnly, "a.mjs", headerOnlyFixture(2));
  commit(headerOnly, "change helper");
  const headerOnlyPerFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const headerOnlyResult = narrowBehaviorOverlap(headerOnly, headerOnlyBase, ["a.mjs"], fixedCandidates(headerOnlyPerFile), noAdditions());
  assert.deepEqual(headerOnlyResult.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!headerOnlyResult.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(headerOnlyResult.grain[0].affected)}`);
  assert.ok(!headerOnlyResult.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(headerOnlyResult.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP8 -- a for-in header declarator scopes to the loop; the write after it still reaches", () => {
  const workspace = initRepo("gdd-reach-gap8-forin-write-after-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); for (const state in obj) { void state; } state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP8 -- a for-await header declarator shadows a write inside its own loop body", () => {
  const workspace = initRepo("gdd-reach-gap8-forawait-write-inside-only-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "async function mutate() { helper(); for await (const state of stream) { state.push(1); } }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP8 -- a brace-less for-of body binds nothing (the safe side); a write after the loop still reaches", () => {
  const workspace = initRepo("gdd-reach-gap8-braceless-body-");
  // `for (const state of items) use(state);` has no `{ ... }` body span at
  // all -- per the docstring on `localDeclaratorSpans`, this declarator
  // binds NOTHING, so it never needs to distinguish "inside the loop" from
  // "after the loop" (there is no block to draw that line with). The write
  // after the loop must still reach.
  const fixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); for (const state of items) use(state); state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP8 control -- a plain local declared directly in the function body before the loop still shadows", () => {
  const workspace = initRepo("gdd-reach-gap8-plain-local-before-loop-control-");
  // Proves the `for`-header carve-out is narrow: a `let state` that is NOT
  // in a `for` header, sitting in `mutate`'s own body before an unrelated
  // loop, still shadows the write after it exactly as GAP1's control case
  // already established -- the fix above must not have widened
  // `localDeclaratorSpans` into ignoring ordinary block-local declarators.
  const fixture = (n) => [
    "// governs: B-11111111",
    "let state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); let state = []; for (const x of items) {} state.push(1); }",
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});
