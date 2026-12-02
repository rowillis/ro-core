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


/* ------------------------------- GAP9: Unicode identifier boundaries ------------------------------- */
// Every write pattern in lib/narrowing.mjs used to bound a bind name with the
// ASCII-only `\b` -- a transition between a `\w` character (`[A-Za-z0-9_]`)
// and a non-`\w` one. `\w` has nothing to say about `π`, so there was never a
// boundary at all between a space and `π`: `\bπ\b` matched nothing, ever, and
// `π.push(2)` silently never counted as a write to `π` -- the unsafe
// direction, since lib/declarations.mjs's own splitter accepts a Unicode
// binding name in the first place (see declarations.test.mjs's own Unicode
// identifier coverage). `nameBoundary` replaces `\b` with a boundary built
// from `\p{ID_Continue}`, the real identifier-continue set, so a Unicode name
// gets a real boundary on both sides the same way an ASCII one always did.

// verifies: B-18abff70
test("reach: GAP9 -- the certifier's reproducer -- a Unicode binding name (π) is written and reaches its reader", () => {
  const workspace = initRepo("gdd-reach-gap9-unicode-pi-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const π = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); π.push(1); }",
    "// governs: B-33333333",
    "function reader() { return π.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding π"),
    `expected binding π IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP9 -- a multi-codepoint accented binding name (état) is written and reaches its reader", () => {
  const workspace = initRepo("gdd-reach-gap9-unicode-etat-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const état = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); état.push(1); }",
    "// governs: B-33333333",
    "function reader() { return état.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding état"),
    `expected binding état IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP9 -- a non-Latin binding name (変数) is written and reaches its reader", () => {
  const workspace = initRepo("gdd-reach-gap9-unicode-hensuu-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const 変数 = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); 変数.push(1); }",
    "// governs: B-33333333",
    "function reader() { return 変数.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding 変数"),
    `expected binding 変数 IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP9 -- a Unicode-named PARAMETER shadows a write to the same-named module binding", () => {
  const workspace = initRepo("gdd-reach-gap9-unicode-param-shadow-");
  // Same shape as GAP4's plain-parameter control, but with a Unicode bind
  // name: `mutate`'s own parameter π binds its whole body, so the write
  // inside is shadowed and must not reach the module binding or its reader.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const π = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(π) { helper(); π.push(1); }",
    "// governs: B-33333333",
    "function reader() { return π.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding π"),
    `expected binding π NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP9 -- a Unicode-named LOCAL declarator shadows a write to the same-named module binding", () => {
  const workspace = initRepo("gdd-reach-gap9-unicode-local-shadow-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const π = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); let π = []; π.push(1); }",
    "// governs: B-33333333",
    "function reader() { return π.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("binding π"),
    `expected binding π NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP9 boundary -- 'state' must not match inside 'stateful', '_state', or a name merely containing it", () => {
  const workspace = initRepo("gdd-reach-gap9-boundary-precision-");
  // Every write here is to a DIFFERENT identifier that happens to contain
  // "state" as a substring -- none of them is a write to the module binding
  // `state` itself, so the change to `helper` must not reach it or `reader`.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); stateful.push(1); étatstate.push(1); _state.push(1); }",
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
test("reach: GAP9 -- '$' is an identifier character: 'state$' is a different binding than 'state'", () => {
  const workspace = initRepo("gdd-reach-gap9-dollar-not-boundary-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); state$.push(1); }",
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
test("reach: GAP9 control -- the same shape with 'state.push(1)' (no boundary trickery) still reaches", () => {
  const workspace = initRepo("gdd-reach-gap9-dollar-control-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); state.push(1); }",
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
test("reach: GAP9 -- a Unicode binding READ (not written) by a user still counts as a use for the users closure", () => {
  const workspace = initRepo("gdd-reach-gap9-unicode-read-use-");
  // Changing the BINDING's own initializer (never touching `helper` or a
  // write pattern) must still reach `reader`, since `reader` REFS `π` --
  // this exercises the refs/users closure, not the write-detection regexes,
  // and lib/declarations.mjs's own lexer already tokenizes `π` as a real
  // identifier ref, so this is expected to already pass without the write-
  // pattern fix above; kept here as the companion assertion the certifier's
  // report asked for.
  const fixture = (n) => [
    "// governs: B-11111111",
    `const π = [${n}];`,
    "// governs: B-22222222",
    "function reader() { return π.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("1, 2"));
  commit(workspace, "change π's initializer");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222"]);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


/* ------------------------------- GAP10: Unicode KEYWORD boundaries ------------------------------- */
// GAP9 fixed the boundary around a bind NAME. The keyword anchors were still
// ASCII `\b`: `\bfunction` in the function-header scan matched the `function`
// SUFFIX of a method-shorthand name such as `πfunction(state) { ... }`,
// because `\w` does not contain `π` and so a `\b` sits between `π` and `f`.
// The method's own parameter list was then read as an anonymous function's
// parameter list, `state` was judged locally bound inside it, and the genuine
// module-state write `state.push(1)` was dropped -- the unsafe direction, and
// a direct contradiction of the contract's promise that method-shorthand
// parameters are never recognized (so their writes always stay visible).
// `keywordSource` builds every keyword anchor (`function`, `catch`, `for`,
// `const`/`let`/`var`, `delete`, `Object`, `Reflect`) from the ID_Continue
// boundary instead, so `πfunction`, `πcatch`, and `πfor` are identifiers, not
// keywords. These fixtures drive the real narrowBehaviorOverlap end to end.

// verifies: B-18abff70
test("reach: GAP10 -- the certifier's reproducer -- a method named πfunction is not a function header; its parameter never shadows the module write", () => {
  const workspace = initRepo("gdd-reach-gap10-pifunction-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: B-44444444",
    "const api = { πfunction(state) { helper(); state.push(1); } };",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-33333333", "a.mjs"), fakeBehavior("B-44444444", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-33333333", "B-44444444"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP10 control -- an ASCII method shorthand was already safe (its parameter is never recognized) and still is", () => {
  const workspace = initRepo("gdd-reach-gap10-ascii-method-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: B-44444444",
    "const api = { method(state) { helper(); state.push(1); } };",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-33333333", "a.mjs"), fakeBehavior("B-44444444", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function reader"),
    `expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP10 -- a method named πcatch is not a catch clause; a method named πfor is not a for header", () => {
  for (const method of ["πcatch", "πfor"]) {
    const workspace = initRepo(`gdd-reach-gap10-${method === "πcatch" ? "picatch" : "pifor"}-`);
    const fixture = (n) => [
      "// governs: B-11111111",
      "const state = [];",
      "// governs: B-44444444",
      `const api = { ${method}(state) { helper(); state.push(1); } };`,
      "// governs: none",
      `function helper() { return ${n}; }`,
      "// governs: B-33333333",
      "function reader() { return state.length; }",
      "",
    ].join("\n");
    write(workspace, "a.mjs", fixture(1));
    const base = commit(workspace, "init");
    write(workspace, "a.mjs", fixture(2));
    commit(workspace, "change helper");

    const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-33333333", "a.mjs"), fakeBehavior("B-44444444", "a.mjs")];
    const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

    assert.ok(result.grain[0].affected.includes("binding state"),
      `${method}: expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
    assert.ok(result.grain[0].affected.includes("function reader"),
      `${method}: expected reader IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP10 -- a real `function` header directly after a Unicode operand is still recognized (the boundary is about identifier characters, not ASCII)", () => {
  // `π=function(state){...}` -- `=` is not an identifier character, so the
  // header IS a function header and its parameter DOES shadow the write.
  const workspace = initRepo("gdd-reach-gap10-real-header-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: B-44444444",
    "const π=function(state) { helper(); state.push(1); };",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-33333333",
    "function reader() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-33333333", "a.mjs"), fakeBehavior("B-44444444", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected (shadowed by the real function parameter), got ${JSON.stringify(result.grain[0].affected)}`);
});


/* ------------------------------- GAP11: a method NAMED function / catch ------------------------------- */
// A reserved word is a legal property name, so `{ function(state) { … } }`
// and `{ catch(state) { … } }` are valid method shorthands whose names spell
// the keyword exactly -- no boundary rule can tell them from a header. What
// can is syntax context: a member key follows `{`, `}`, `,`, or `;`, while
// an anonymous function expression never follows `{`, `}`, or `;` and a real
// catch clause follows only the `}` of a `try` block. `inPropertyKeyPosition`
// and `closesTryBlock` apply those rules; the comma case (callback after
// another argument) is resolved to the safe side and no longer shadows.

const GAP11_FIXTURE = (member, n) => [
  "// governs: B-11111111",
  "const state = [];",
  "// governs: B-44444444",
  member,
  "// governs: none",
  `function helper() { return ${n}; }`,
  "// governs: B-33333333",
  "function reader() { return state.length; }",
  "",
].join("\n");


function gap11(label, member) {
  const workspace = initRepo(`gdd-reach-gap11-${label}-`);
  write(workspace, "a.mjs", GAP11_FIXTURE(member, 1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", GAP11_FIXTURE(member, 2));
  commit(workspace, "change helper");
  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-33333333", "a.mjs"), fakeBehavior("B-44444444", "a.mjs")];
  return narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions()).grain[0].affected;
}


// verifies: B-18abff70
test("reach: GAP11 -- the certifier's reproducer -- a method named `function` is not an anonymous function header; the write still reaches", () => {
  const affected = gap11("method-function", "const api = { function(state) { helper(); state.push(1); } };");
  assert.ok(affected.includes("binding state"), `expected binding state IN affected, got ${JSON.stringify(affected)}`);
  assert.ok(affected.includes("function reader"), `expected reader IN affected, got ${JSON.stringify(affected)}`);
});


// verifies: B-18abff70
test("reach: GAP11 -- a method named `catch` is not a catch clause; the write still reaches", () => {
  const affected = gap11("method-catch", "const api = { catch(state) { helper(); state.push(1); } };");
  assert.ok(affected.includes("binding state"), `expected binding state IN affected, got ${JSON.stringify(affected)}`);
  assert.ok(affected.includes("function reader"), `expected reader IN affected, got ${JSON.stringify(affected)}`);
});


// verifies: B-18abff70
test("reach: GAP11 -- `async function(` / `static function(` / `*function(` as member keys, and a second member after `,` or `}` -- none is a header", () => {
  for (const [label, member] of [
    ["async-key", "const api = { async function(state) { helper(); state.push(1); } };"],
    ["star-key", "const api = { *function(state) { helper(); state.push(1); } };"],
    ["after-comma", "const api = { a: 1, function(state) { helper(); state.push(1); } };"],
    ["class-static", "class Api { static function(state) { helper(); state.push(1); } }"],
    ["class-after-method", "class Api { foo() { return 1; } function(state) { helper(); state.push(1); } }"],
    ["class-catch-after-method", "class Api { foo() { return 1; } catch(state) { helper(); state.push(1); } }"],
    ["class-catch-after-semicolon", "class Api { x = 1; catch(state) { helper(); state.push(1); } }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(affected.includes("binding state"), `${label}: expected binding state IN affected, got ${JSON.stringify(affected)}`);
    assert.ok(affected.includes("function reader"), `${label}: expected reader IN affected, got ${JSON.stringify(affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP11 control -- a real anonymous function after `=`, `(`, `:`, or `return` is still a header and its parameter still shadows", () => {
  for (const [label, member] of [
    ["assign", "const π=function(state) { helper(); state.push(1); };"],
    ["call-first-arg", "const π = run(function(state) { helper(); state.push(1); });"],
    ["property-value", "const api = { run: function(state) { helper(); state.push(1); } };"],
    ["return", "function make() { return function(state) { helper(); state.push(1); }; }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(!affected.includes("binding state"), `${label}: expected binding state NOT in affected (shadowed), got ${JSON.stringify(affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP11 control -- a real catch clause after a try block still shadows", () => {
  const clause = gap11("real-catch", "function mutate() { try { helper(); } catch (state) { state.push(1); } }");
  assert.ok(!clause.includes("binding state"), `real catch: expected binding state NOT in affected (shadowed), got ${JSON.stringify(clause)}`);
});


// verifies: B-18abff70
test("reach: GAP11 control -- a comma is a member separator only directly inside braces: a callback after another argument, or an array element, is a real header and shadows", () => {
  for (const [label, member] of [
    ["callback-after-comma", "const π = run(1, function(state) { helper(); state.push(1); });"],
    ["array-element", "const π = [1, function(state) { helper(); state.push(1); }];"],
    ["nested-object-arg", "const π = run({ a: 1 }, function(state) { helper(); state.push(1); });"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(!affected.includes("binding state"), `${label}: expected binding state NOT in affected (shadowed by the callback parameter), got ${JSON.stringify(affected)}`);
  }
  const key = gap11("key-after-comma-in-call", "const π = run({ a: 1, function(state) { helper(); state.push(1); } });");
  assert.ok(key.includes("binding state"), `key after comma inside braces: expected binding state IN affected, got ${JSON.stringify(key)}`);
});


/* ------------------------------- GAP12: nested destructuring assignment ------------------------------- */
// The destructuring write patterns were one-level regexes (`\{[^{}]*X[^{}]*\}
// \s*=`), so `({ x: { state } } = source)` and `[[state]] = source` were not
// writes to `state` and a behavior anchored on state's reader was dropped.
// `destructuringWritePositions` finds each assignment whose left side is a
// balanced pattern and asks `targetBindsName`, which already walks nested
// patterns, property keys, and defaults in binding position.

// verifies: B-18abff70
test("reach: GAP12 -- the certifier's reproducer -- a nested object destructuring assignment writes the module binding; its reader is reached", () => {
  const affected = gap11("nested-object", "function mutate(source) { helper(); ({ x: { state } } = source); }");
  assert.ok(affected.includes("binding state"), `expected binding state IN affected, got ${JSON.stringify(affected)}`);
  assert.ok(affected.includes("function reader"), `expected reader IN affected, got ${JSON.stringify(affected)}`);
});


// verifies: B-18abff70
test("reach: GAP12 -- nested array, mixed, and defaulted patterns all write the module binding", () => {
  for (const [label, member] of [
    ["nested-array", "function mutate(source) { helper(); [[state]] = source; }"],
    ["mixed", "function mutate(source) { helper(); ({ a: [ , state ] } = source); }"],
    ["default-inside", "function mutate(source) { helper(); ({ x: { state = [] } } = source); }"],
    ["rest-inside", "function mutate(source) { helper(); [[...state]] = source; }"],
    ["one-level-still", "function mutate(source) { helper(); ({ state } = source); }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(affected.includes("binding state"), `${label}: expected binding state IN affected, got ${JSON.stringify(affected)}`);
    assert.ok(affected.includes("function reader"), `${label}: expected reader IN affected, got ${JSON.stringify(affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP12 control -- a property KEY named state, a nested declaration, and a comparison are not writes", () => {
  for (const [label, member] of [
    ["key-only", "function mutate(source) { helper(); let alias; ({ x: { state: alias } } = source); return alias; }"],
    ["nested-declaration", "function mutate(source) { helper(); const { x: { state } } = source; return state; }"],
    ["comparison", "function mutate(source) { helper(); return { x: { state } } == source; }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(!affected.includes("function reader"), `${label}: expected reader NOT in affected (no write to state), got ${JSON.stringify(affected)}`);
  }
});


/* ------------------------------- GAP14: a mutating call through a computed string key ------------------------------- */
// `state["push"](1)` is `state.push(1)` in other clothes. The mask blanks a
// string literal's every character, quotes included, so the bracket segment
// is read from the declaration's own text at the same offsets.

// verifies: B-18abff70
test("reach: GAP14 -- the certifier's reproducer -- state[\"push\"](1) writes the module binding; its reader is reached", () => {
  const affected = gap11("computed-push", "function mutate() { helper(); state[\"push\"](1); }");
  assert.ok(affected.includes("binding state"), `expected binding state IN affected, got ${JSON.stringify(affected)}`);
  assert.ok(affected.includes("function reader"), `expected reader IN affected, got ${JSON.stringify(affected)}`);
});


// verifies: B-18abff70
test("reach: GAP14 -- single quotes, a template literal, whitespace inside the brackets, and a computed call deeper on the chain all write", () => {
  for (const [label, member] of [
    ["single-quote", "function mutate() { helper(); state['splice'](0, 1); }"],
    ["template", "function mutate() { helper(); state[`add`](1); }"],
    ["spaced", "function mutate() { helper(); state[ \"push\" ](1); }"],
    ["deeper", "function mutate(k) { helper(); state[k[0]].items[\"push\"](1); }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(affected.includes("binding state"), `${label}: expected binding state IN affected, got ${JSON.stringify(affected)}`);
    assert.ok(affected.includes("function reader"), `${label}: expected reader IN affected, got ${JSON.stringify(affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP14 control -- a computed key that is not a mutating method name, or is not called, is not a write", () => {
  for (const [label, member] of [
    ["non-mutating-name", "function mutate() { helper(); return state[\"length\"]; }"],
    ["not-called", "function mutate() { helper(); return state[\"push\"]; }"],
    ["variable-key", "function mutate(k) { helper(); return state[k](1); }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(!affected.includes("function reader"), `${label}: expected reader NOT in affected (no write to state), got ${JSON.stringify(affected)}`);
  }
});


/* ------------------------------- GAP13: nested computed keys on a member chain ------------------------------- */
// The assignment / increment / member-assignment / mutating-call write
// patterns shared a `memberChain` regex fragment whose computed-key branch
// was `\[[^\]]*\]` -- it stopped at the first `]`, so `state[indexes[0]] = 1`
// was not a write to `state` at all. `memberWritePositions` walks the chain
// over balanced brackets and only then asks what follows.

// verifies: B-18abff70
test("reach: GAP13 -- the certifier's reproducer -- an assignment through a nested computed key writes the module binding; its reader is reached", () => {
  const affected = gap11("nested-key", "function mutate(indexes) { helper(); state[indexes[0]] = 1; }");
  assert.ok(affected.includes("binding state"), `expected binding state IN affected, got ${JSON.stringify(affected)}`);
  assert.ok(affected.includes("function reader"), `expected reader IN affected, got ${JSON.stringify(affected)}`);
});


// verifies: B-18abff70
test("reach: GAP13 -- deeper keys, increments, mutating calls, prefix forms, and optional chaining through a nested key all write", () => {
  for (const [label, member] of [
    ["doubly-nested", "function mutate(a, b) { helper(); state[a[b[0]]].count = 1; }"],
    ["postfix-inc", "function mutate(keys) { helper(); state[keys[0]]++; }"],
    ["prefix-dec", "function mutate(keys) { helper(); --state[keys[0]]; }"],
    ["mutating-call", "function mutate(list, i) { helper(); state[list[i]].push(1); }"],
    ["optional-key", "function mutate(m) { helper(); state?.[m[0]].push(2); }"],
    ["compound", "function mutate(k) { helper(); state[k[0]] += 1; }"],
    ["plain-still", "function mutate() { helper(); state.count = 1; }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(affected.includes("binding state"), `${label}: expected binding state IN affected, got ${JSON.stringify(affected)}`);
    assert.ok(affected.includes("function reader"), `${label}: expected reader IN affected, got ${JSON.stringify(affected)}`);
  }
});


// verifies: B-18abff70
test("reach: GAP13 control -- a name used only inside another chain's key, a comparison through a nested key, and a read are not writes", () => {
  for (const [label, member] of [
    ["inside-other-key", "function mutate(other) { helper(); other[state[0]] = 1; }"],
    ["comparison", "function mutate(i) { helper(); return state[i[0]] === 1; }"],
    ["read", "function mutate(i) { helper(); return state[i[0]].value; }"],
  ]) {
    const affected = gap11(label, member);
    assert.ok(!affected.includes("function reader"), `${label}: expected reader NOT in affected (no write to state), got ${JSON.stringify(affected)}`);
  }
});


/* ------------- B-18abff70: close asks only about what the goal itself changed */

// verifies: B-18abff70
test("reach: a changed call declaration does not reach a registry's readers through the unchanged helper it calls", () => {
  // `define("run", ...)` is changed. It reaches `commands` only through the
  // unchanged `define`, which writes it -- the shape that made every reader
  // of gdd.mjs's command registry a user of any changed handler.
  const fixture = (body) => [
    "// governs: none",
    "const commands = new Map();",
    "// governs: none",
    "function define(name, handler) { commands.set(name, handler); }",
    "// governs: B-11111111",
    `define("run", () => ${body});`,
    "// governs: B-22222222",
    "export function dispatch(name) { return commands.get(name)(); }",
    "",
  ].join("\n");
  const workspace = initRepo("gdd-reach-registry-call-");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change the run handler");
  const perFile = [fakeBehavior("B-11111111", "m.mjs"), fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-11111111"]);
  assert.deepEqual(result.grain[0].affected, ["call define run", "function define"]);
});


// verifies: B-18abff70
test("reach: a call declaration that writes module state in its own text still reaches that state's readers", () => {
  const fixture = (value) => [
    "// governs: none",
    "const settings = {};",
    "// governs: none",
    "function configure(apply) { apply(); }",
    "// governs: none",
    `configure("mode", () => { settings.mode = ${value}; });`,
    "// governs: B-22222222",
    "export function mode() { return settings.mode; }",
    "",
  ].join("\n");
  const workspace = initRepo("gdd-reach-call-direct-write-");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change the configured mode");
  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
});


// verifies: B-18abff70
test("reach: a computed member key is not a write to the binding that names the key", () => {
  // `env[KEY] = "1"` writes `env`. Read as the destructuring `[KEY] = "1"`,
  // it made every reader of the constant KEY a user of the change.
  const fixture = (value) => [
    "// governs: none",
    'const KEY = "GDD_FLAG";',
    "// governs: none",
    `export function mark(env) { env[KEY] = "${value}"; }`,
    "// governs: B-22222222",
    "export function marked() { return Boolean(process.env[KEY]); }",
    "",
  ].join("\n");
  const workspace = initRepo("gdd-reach-computed-key-");
  write(workspace, "m.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "m.mjs", fixture("2"));
  commit(workspace, "change mark");
  const perFile = [fakeBehavior("B-22222222", "m.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(result.behaviors.map((b) => b.id), []);
});


// verifies: B-18abff70
test("reach: an array destructuring assignment after a statement or keyword is still a write", () => {
  for (const write_ of ["x(); [state] = next;", "if (ok) [state] = next;", "return [state] = next;"]) {
    const fixture = (value) => [
      "// governs: none",
      "let state = 0;",
      "// governs: none",
      `export function swap(next, ok) { const x = () => ${value}; ${write_} }`,
      "// governs: B-22222222",
      "export function read() { return state; }",
      "",
    ].join("\n");
    const workspace = initRepo("gdd-reach-destructure-kept-");
    write(workspace, "m.mjs", fixture("1"));
    const base = commit(workspace, "init");
    write(workspace, "m.mjs", fixture("2"));
    commit(workspace, "change swap");
    const perFile = [fakeBehavior("B-22222222", "m.mjs")];
    const result = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());
    assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"], write_);
  }
});


/** A goal branch off main, with main moving on and merged back in. */
function mergedGoalBranch(prefix) {
  const workspace = initRepo(prefix);
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "main"]);
  const fixture = (mine, theirs) => [
    "// governs: B-11111111",
    `export function mine() { return ${mine}; }`,
    "// governs: B-22222222",
    `export function theirs() { return ${theirs}; }`,
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture(1, 1));
  const base = commit(workspace, "init");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "goal/x"]);
  write(workspace, "m.mjs", fixture(2, 1));
  commit(workspace, "goal changes mine");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "main"]);
  write(workspace, "m.mjs", fixture(1, 2));
  const mainHead = commit(workspace, "main changes theirs");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/x"]);
  execFileSync("git", ["-C", workspace, "merge", "--quiet", "--no-edit", "main"]);
  return { workspace, base, mainHead };
}


// verifies: B-18abff70
test("narrowingBase: a goal branch that merged main narrows from the merge base, so main's changes are not asked about", async () => {
  const { narrowingBase } = await import("../lib/narrowing.mjs");
  const { workspace, base, mainHead } = mergedGoalBranch("gdd-narrowing-base-merge-");
  const from = narrowingBase(workspace, { base_commit: base });
  assert.deepEqual(from, { commit: mainHead, from: "merge_base" });
  const perFile = [fakeBehavior("B-11111111", "m.mjs"), fakeBehavior("B-22222222", "m.mjs")];
  const narrowed = narrowBehaviorOverlap(workspace, from.commit, ["m.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(narrowed.behaviors.map((b) => b.id), ["B-11111111"]);
  assert.deepEqual(narrowed.grain[0].affected, ["function mine"]);
  // From base_commit, main's change would have counted as the goal's own.
  const wide = narrowBehaviorOverlap(workspace, base, ["m.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(wide.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222"]);
});


// verifies: B-18abff70
test("narrowingBase: falls back to base_commit and names why for every form it cannot use", async () => {
  const { narrowingBase, narrowedFromFields } = await import("../lib/narrowing.mjs");
  const { workspace, base } = mergedGoalBranch("gdd-narrowing-base-fallback-");
  const cases = [
    [{ base_commit: base, integration_branch: "--output=x" }, "integration_branch_invalid"],
    [{ base_commit: base, integration_branch: "main..goal/x" }, "integration_branch_invalid"],
    [{ base_commit: base, integration_branch: 7 }, "integration_branch_invalid"],
    [{ base_commit: base, integration_branch: "release/none" }, "integration_branch_unresolved"],
    [{ base_commit: base, integration_branch: "goal/x" }, "head_in_integration_branch"],
  ];
  for (const [goal, reason] of cases) {
    assert.deepEqual(narrowingBase(workspace, goal), { commit: base, from: "base_commit", reason }, JSON.stringify(goal));
  }
  // A base_commit that is not an ancestor of the merge base: the goal's own
  // first commit, which main never saw.
  const goalOnly = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD^1"], { encoding: "utf8" }).trim();
  assert.deepEqual(narrowingBase(workspace, { base_commit: goalOnly }),
    { commit: goalOnly, from: "base_commit", reason: "base_commit_not_ancestor" });
  assert.deepEqual(narrowingBase(workspace, {}), { commit: null, from: "base_commit", reason: "no_base_commit" });
  assert.deepEqual(narrowedFromFields({ commit: base, from: "base_commit", reason: "head_in_integration_branch" }),
    { narrowed_from: "base_commit", narrowed_from_commit: base, narrowing_fallback: "head_in_integration_branch" });
  assert.deepEqual(narrowedFromFields({ commit: null, from: "base_commit", reason: "no_base_commit" }), {});
  assert.deepEqual(narrowedFromFields({ commit: base, from: "merge_base" }),
    { narrowed_from: "merge_base", narrowed_from_commit: base });
});


// verifies: B-18abff70
test("narrowingBase: a base_commit off HEAD's history narrows from where HEAD and it last met, not from the abandoned commit", async () => {
  const { narrowingBase, narrowedFromFields } = await import("../lib/narrowing.mjs");
  const workspace = initRepo("gdd-narrowing-base-off-head-");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "main"]);
  const fixture = (mine, theirs, other) => [
    "// governs: B-11111111",
    `export function mine() { return ${mine}; }`,
    "// governs: B-22222222",
    `export function theirs() { return ${theirs}; }`,
    "// governs: B-33333333",
    `export function other() { return ${other}; }`,
    "",
  ].join("\n");
  write(workspace, "m.mjs", fixture(1, 1, 1));
  const shared = commit(workspace, "init");
  // The goal recorded a base_commit on a branch that was later rewritten away.
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "abandoned"]);
  write(workspace, "m.mjs", fixture(1, 1, 9));
  const offHead = commit(workspace, "abandoned start");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "goal/x", shared]);
  write(workspace, "m.mjs", fixture(2, 1, 1));
  commit(workspace, "goal changes mine");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "main"]);
  write(workspace, "m.mjs", fixture(1, 2, 1));
  const mainHead = commit(workspace, "main changes theirs");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/x"]);
  execFileSync("git", ["-C", workspace, "merge", "--quiet", "--no-edit", "main"]);

  const from = narrowingBase(workspace, { base_commit: offHead });
  assert.deepEqual(from, { commit: mainHead, from: "merge_base", base_commit_off_head: shared });
  assert.deepEqual(narrowedFromFields(from),
    { narrowed_from: "merge_base", narrowed_from_commit: mainHead, base_commit_off_head: shared });
  const perFile = ["B-11111111", "B-22222222", "B-33333333"].map((id) => fakeBehavior(id, "m.mjs"));
  const narrowed = narrowBehaviorOverlap(workspace, from.commit, ["m.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(narrowed.behaviors.map((b) => b.id), ["B-11111111"]);
  // From the abandoned base_commit, main's change and the abandoned one would both count.
  const wide = narrowBehaviorOverlap(workspace, offHead, ["m.mjs"], fixedCandidates(perFile), noAdditions());
  assert.deepEqual(wide.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);

  // A fallback narrows from the shared commit, never from the abandoned one.
  assert.deepEqual(narrowingBase(workspace, { base_commit: offHead, integration_branch: "goal/x" }),
    { commit: shared, from: "base_commit_merge_base", reason: "head_in_integration_branch", base_commit_off_head: shared });
  // No history shared with HEAD at all: base_commit is all there is, and the reason says so.
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "--orphan", "unrelated"]);
  write(workspace, "m.mjs", fixture(5, 5, 5));
  const unrelated = commit(workspace, "unrelated root");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/x"]);
  assert.deepEqual(narrowingBase(workspace, { base_commit: unrelated }),
    { commit: unrelated, from: "base_commit", reason: "base_commit_unrelated" });
});


// verifies: B-86942264, B-889a1033
test("cleanMergedParentExclusions: excludes clean 2-parent main/origin/integration merge files while keeping goal-owned, conflict-edited, mode-changed, octopus, unrecognized, and invalid inputs", async () => {
  const { cleanMergedParentExclusions } = await import("../lib/narrowing.mjs");
  const { rmSync } = await import("node:fs");
  const workspace = initRepo("gdd-clean-merge-exclusions-");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "main"]);
  write(workspace, "src/ours.mjs", "export const ours = () => 1;\n");
  write(workspace, "src/joint.mjs", "export function a() { return 1; }\n\n\nexport function b() { return 1; }\n");
  write(workspace, "src/main_only.mjs", "export const m = () => 1;\n");
  write(workspace, "src/main_deleted.mjs", "export const gone = () => 1;\n");
  write(workspace, "src/conflict_edit.mjs", "export const c = () => 1;\n");
  write(workspace, "src/mode_changed.mjs", "export const mode = () => 1;\n");
  const base = commit(workspace, "init");

  // Integration branch lags behind main (e.g., release/rel-1 at base), while origin/main advances.
  execFileSync("git", ["-C", workspace, "branch", "release/rel-1", base]);
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "goal/x", base]);
  write(workspace, "src/ours.mjs", "export const ours = () => 2;\n");
  write(workspace, "src/joint.mjs", "export function a() { return 2; }\n\n\nexport function b() { return 1; }\n");
  commit(workspace, "goal commit before mid-branch merge");

  // Advance main with multiple files: clean update, clean deletion, conflict file, and mode-changed target.
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "main"]);
  write(workspace, "src/main_only.mjs", "export const m = () => 2;\n");
  write(workspace, "src/main_added.mjs", "export const added = () => 1;\n");
  rmSync(join(workspace, "src/main_deleted.mjs"));
  write(workspace, "src/joint.mjs", "export function a() { return 1; }\n\n\nexport function b() { return 2; }\n");
  write(workspace, "src/conflict_edit.mjs", "export const c = () => 2;\n");
  write(workspace, "src/mode_changed.mjs", "export const mode = () => 2;\n");
  const mainHead = commit(workspace, "main updates");
  execFileSync("git", ["-C", workspace, "update-ref", "refs/remotes/origin/main", mainHead]);

  // Merge main mid-branch into goal/x, cleanly accepting main_only/main_added/main_deleted/joint,
  // but manually editing conflict_edit.mjs and changing mode on mode_changed.mjs.
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/x"]);
  execFileSync("git", ["-C", workspace, "merge", "--no-commit", "--no-ff", "main"]);
  write(workspace, "src/conflict_edit.mjs", "export const c = () => 999;\n");
  execFileSync("git", ["-C", workspace, "add", "src/conflict_edit.mjs"]);
  execFileSync("git", ["-C", workspace, "update-index", "--chmod=+x", "src/mode_changed.mjs"]);
  execFileSync("git", ["-C", workspace, "commit", "--quiet", "--no-edit"]);

  const goal = { id: "GOAL-S3", base_commit: base, integration_branch: "release/rel-1" };
  const excluded = cleanMergedParentExclusions(workspace, goal, base);
  assert.deepEqual([...excluded].sort(), ["src/main_added.mjs", "src/main_deleted.mjs", "src/main_only.mjs"],
    "only untouched clean upstream additions, modifications, and deletions are excluded");

  // Later goal commit touching a previously excluded file removes it from exclusions.
  write(workspace, "src/main_added.mjs", "export const added = () => 42;\n");
  commit(workspace, "goal later edits main_added");
  const afterGoalEdit = cleanMergedParentExclusions(workspace, goal, base);
  assert.deepEqual([...afterGoalEdit].sort(), ["src/main_deleted.mjs", "src/main_only.mjs"]);

  // Rule 17 default branches: invalid/non-ancestor baseCommit or invalid integration_branch fail closed.
  assert.deepEqual([...cleanMergedParentExclusions(workspace, goal, "not-a-hash")], []);
  assert.deepEqual([...cleanMergedParentExclusions(workspace, goal, "")], []);
  assert.deepEqual([...cleanMergedParentExclusions(workspace, { id: "GOAL-S3", integration_branch: "--output=x" }, base)], []);
  assert.deepEqual([...cleanMergedParentExclusions(workspace, { id: "GOAL-S3", integration_branch: "main..goal/x" }, base)], []);
  assert.deepEqual([...cleanMergedParentExclusions(workspace, { id: "GOAL-S3", integration_branch: 7 }, base)], []);

  // Unrelated orphan baseCommit fails closed.
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "--orphan", "unrelated"]);
  write(workspace, "src/unrelated.mjs", "export const u = 1;\n");
  const unrelated = commit(workspace, "unrelated");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/x"]);
  assert.deepEqual([...cleanMergedParentExclusions(workspace, goal, unrelated)], []);

  // Unrecognized unlanded secondParent branch fails closed for its files while keeping earlier clean exclusions.
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "feature/unlanded", base]);
  write(workspace, "src/unlanded.mjs", "export const unlanded = 1;\n");
  commit(workspace, "unlanded feature");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/x"]);
  execFileSync("git", ["-C", workspace, "merge", "--quiet", "--no-ff", "--no-edit", "feature/unlanded"]);
  assert.deepEqual([...cleanMergedParentExclusions(workspace, goal, base)].sort(), ["src/main_deleted.mjs", "src/main_only.mjs"]);

  // Octopus merge fails closed for all paths it touches.
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "extra/octo1", base]);
  write(workspace, "src/octo1.mjs", "export const o1 = 1;\n");
  commit(workspace, "octo1");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "-b", "extra/octo2", base]);
  write(workspace, "src/octo2.mjs", "export const o2 = 1;\n");
  commit(workspace, "octo2");
  execFileSync("git", ["-C", workspace, "checkout", "--quiet", "goal/x"]);
  execFileSync("git", ["-C", workspace, "merge", "--quiet", "--no-ff", "--no-edit", "extra/octo1", "extra/octo2"]);
  assert.deepEqual([...cleanMergedParentExclusions(workspace, goal, base)].sort(), ["src/main_deleted.mjs", "src/main_only.mjs"]);

  // Unreadable git object (missing merge-base / parent blob) fails closed without throwing.
  const brokenTip = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const brokenGoal = { id: "GOAL-BROKEN", base_commit: "a".repeat(40), integration_branch: "main" };
  assert.deepEqual([...cleanMergedParentExclusions(workspace, brokenGoal, "a".repeat(40))], []);
  assert.ok(brokenTip);
});

// verifies: B-86942264, B-889a1033
test("cleanMergedParentExclusions: FIND-0001 --ours content, mode, and deletion overrides in a follow-up merge stay in goalOwned while convergent identical changes stay clean", async () => {
  const { cleanMergedParentExclusions } = await import("../lib/narrowing.mjs");
  const { rmSync } = await import("node:fs");

  const runFollowupOurs = (prefix, setupUpstream) => {
    const ws = initRepo(prefix);
    execFileSync("git", ["-C", ws, "checkout", "--quiet", "-b", "main"]);
    write(ws, "src/ours.mjs", "export const ours = () => 1;\n");
    write(ws, "src/foo.mjs", "export const foo = () => 1;\n");
    write(ws, "src/clean_other.mjs", "export const cleanOther = () => 1;\n");
    const base = commit(ws, "base");
    execFileSync("git", ["-C", ws, "branch", "release/rel-1", base]);

    execFileSync("git", ["-C", ws, "checkout", "--quiet", "-b", "goal/x", base]);
    write(ws, "src/ours.mjs", "export const ours = () => 2;\n");
    commit(ws, "goal commit");

    execFileSync("git", ["-C", ws, "checkout", "--quiet", "main"]);
    write(ws, "src/foo.mjs", "export const foo = () => 2;\n");
    const m1 = commit(ws, "main v2");
    execFileSync("git", ["-C", ws, "update-ref", "refs/remotes/origin/main", m1]);

    execFileSync("git", ["-C", ws, "checkout", "--quiet", "goal/x"]);
    execFileSync("git", ["-C", ws, "merge", "--no-ff", "--quiet", "-m", "merge M1", "origin/main"]);

    execFileSync("git", ["-C", ws, "checkout", "--quiet", "main"]);
    write(ws, "src/clean_other.mjs", "export const cleanOther = () => 2;\n");
    const skipAddAll = setupUpstream(ws) === true;
    let m2;
    if (skipAddAll) {
      execFileSync("git", ["-C", ws, "add", "src/clean_other.mjs"]);
      execFileSync("git", ["-C", ws, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "main v3"]);
      execFileSync("git", ["-C", ws, "reset", "--hard", "--quiet", "HEAD"]);
      m2 = execFileSync("git", ["-C", ws, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    } else {
      m2 = commit(ws, "main v3");
    }
    execFileSync("git", ["-C", ws, "update-ref", "refs/remotes/origin/main", m2]);

    execFileSync("git", ["-C", ws, "checkout", "--quiet", "goal/x"]);
    execFileSync("git", ["-C", ws, "merge", "--no-commit", "--no-ff", "origin/main"]);
    execFileSync("git", ["-C", ws, "checkout", "HEAD", "--", "src/foo.mjs"]);
    execFileSync("git", ["-C", ws, "commit", "--quiet", "--no-edit"]);

    const goal = { id: "GOAL-OURS-FIND", base_commit: base, integration_branch: "release/rel-1" };
    return [...cleanMergedParentExclusions(ws, goal, base)].sort();
  };

  // (a) Content reversion back to p1 (--ours)
  assert.deepEqual(
    runFollowupOurs("gdd-find1-content-", (ws) => write(ws, "src/foo.mjs", "export const foo = () => 3;\n")),
    ["src/clean_other.mjs"],
  );

  // (b) File-mode discard back to p1 (--ours)
  assert.deepEqual(
    runFollowupOurs("gdd-find1-mode-", (ws) => {
      execFileSync("git", ["-C", ws, "update-index", "--chmod=+x", "src/foo.mjs"]);
      return true;
    }),
    ["src/clean_other.mjs"],
  );

  // (c) Deletion override keeping p1's file (--ours)
  assert.deepEqual(
    runFollowupOurs("gdd-find1-del-", (ws) => rmSync(join(ws, "src/foo.mjs"))),
    ["src/clean_other.mjs"],
  );

  // (d) Control: convergent identical edits on p1 and p2 (after base) keep the path excluded
  const wsConv = initRepo("gdd-find1-conv-");
  execFileSync("git", ["-C", wsConv, "checkout", "--quiet", "-b", "main"]);
  write(wsConv, "src/same.mjs", "export const same = () => 1;\n");
  const baseConv = commit(wsConv, "base");
  execFileSync("git", ["-C", wsConv, "branch", "release/rel-1", baseConv]);

  // Move main to v2 and merge cleanly into goal/x (so M1 puts src/same.mjs into mergedCleanPaths).
  write(wsConv, "src/same.mjs", "export const same = () => 2;\n");
  commit(wsConv, "main v2");
  execFileSync("git", ["-C", wsConv, "checkout", "--quiet", "-b", "goal/x", baseConv]);
  write(wsConv, "src/same.mjs", "export const same = () => 2;\n");
  const preConvBase = commit(wsConv, "identical edit before goal base");
  const convGoal = { id: "GOAL-CONV", base_commit: preConvBase, integration_branch: "release/rel-1" };
  execFileSync("git", ["-C", wsConv, "merge", "--no-ff", "--quiet", "-m", "merge identical main", "main"]);
  assert.deepEqual([...cleanMergedParentExclusions(wsConv, convGoal, preConvBase)], []);
});
