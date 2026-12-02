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


/* -------------------------------------------------- G: shared module state */

// verifies: B-18abff70
test("reach: mutating shared module state reaches a reader that never calls the mutator directly", () => {
  const workspace = initRepo("gdd-reach-state-mutate-");
  const fixture = (incBody) => [
    "// governs: none",
    "let count = 0;",
    "// governs: none",
    `function inc() { ${incBody} }`,
    "// governs: B-22222222",
    "function read() { return count; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("count += 1;"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("count += 2;"));
  commit(workspace, "change inc");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.deepEqual(result.grain[0].affected, ["binding count", "function inc", "function read"]);
});


/* --------------------------------------------------- H: string-key refs */

// verifies: B-18abff70
test("reach: a string-keyed lookup counts as a reference to the declaration it names", () => {
  const workspace = initRepo("gdd-reach-string-key-");
  const fixture = (helperBody) => [
    "// governs: none",
    "const handlers = {};",
    "// governs: none",
    "function register(n, f) { handlers[n] = f; }",
    "// governs: none",
    `function helper() { return ${helperBody}; }`,
    "// governs: none",
    'register("helper", helper);',
    "// governs: B-22222222",
    'function runIt() { return handlers["helper"](); }',
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("2"));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(result.grain[0].affected.includes("function runIt"),
    `expected runIt in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// A string key is compared by its value: every escaped spelling of `helper`,
// single quotes, a no-substitution template, and a line continuation all name
// it; a template with a substitution, and a key decoding to another name, do not.
// verifies: B-18abff70
test("reach: a string key is read by its decoded value, however it is spelled", () => {
  const cases = [
    ['"\\x68elper"', true], ['"\\u0068elper"', true], ['"\\u{68}elper"', true], ['"\\u{0068}elper"', true],
    ["'helper'", true], ["'\\h\\elper'", true], ["`helper`", true], ["`hel\\x70er`", true],
    ['"hel\\\nper"', true], ['"helper"', true],
    ["`${'helper'}`", false], ['"\\x68elpers"', false], ['"hel\\u0070"', false],
  ];
  for (const [key, reached] of cases) {
    const workspace = initRepo("gdd-reach-string-key-escaped-");
    const fixture = (helperBody) => [
      "// governs: none",
      "const handlers = {};",
      "// governs: none",
      "function register(n, f) { handlers[n] = f; }",
      "// governs: none",
      `function helper() { return ${helperBody}; }`,
      "// governs: none",
      'register("helper", helper);',
      "// governs: B-22222222",
      `function runIt() { return handlers[${key}](); }`,
      "",
    ].join("\n");
    write(workspace, "a.mjs", fixture("1"));
    const base = commit(workspace, "init");
    write(workspace, "a.mjs", fixture("2"));
    commit(workspace, "change helper");
    const perFile = [fakeBehavior("B-22222222", "a.mjs")];
    const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());
    assert.deepEqual(result.behaviors.map((b) => b.id), reached ? ["B-22222222"] : [], `key ${key}`);
  }
});


// The same key reader decides references and mutating calls, so both see a
// key through comments, legacy octal (CommonJS), long \u{...} escapes, and a
// TypeScript assertion; a key naming a mutating method mutates however spelled.
// verifies: B-18abff70
test("reach: bracket keys around comments, in CommonJS and TypeScript, and mutating keys by value", () => {
  const referenceCases = [
    ['"\\u{00000068}elper"', "mjs"], ['"\\150elper"', "cjs"], ['/* note */ "helper"', "mjs"],
    ['"helper" /* note */', "mjs"], ['// note\n "helper"', "mjs"], ['"helper" as const', "ts"],
  ];
  const mutationCases = ['"push"', '"\\x70ush"', '"\\u0070ush"', "`pu\\x73h`", '/* note */ "push"', "'\\163plice'"];
  const run = (ext, fixture) => {
    const workspace = initRepo(`gdd-reach-bracket-key-${ext}-`);
    const path = `a.${ext}`;
    write(workspace, path, fixture("1"));
    const base = commit(workspace, "init");
    write(workspace, path, fixture("2"));
    commit(workspace, "change");
    return narrowBehaviorOverlap(workspace, base, [path], fixedCandidates([fakeBehavior("B-22222222", path)]), noAdditions())
      .behaviors.map((b) => b.id);
  };
  for (const [key, ext] of referenceCases) {
    const asked = run(ext, (v) => [
      "// governs: none", "const handlers = {};",
      "// governs: none", "function register(n, f) { handlers[n] = f; }",
      "// governs: none", `function helper() { return ${v}; }`,
      "// governs: none", 'register("helper", helper);',
      "// governs: B-22222222", `function runIt() { return handlers[${key}](); }`, "",
    ].join("\n"));
    assert.deepEqual(asked, ["B-22222222"], `reference key ${key} (.${ext})`);
  }
  for (const key of mutationCases) {
    const asked = run("cjs", (v) => [
      "// governs: none", "const state = [];",
      "// governs: none", `function mutate() { state[${key}](${v}); }`,
      "// governs: B-22222222", "function runIt() { return state[0]; }", "",
    ].join("\n"));
    assert.deepEqual(asked, ["B-22222222"], `mutating key ${key}`);
  }
});


/* -------------------------------------------- WORK-0020: refine to writes */

// verifies: B-18abff70
test("reach: a read-only constant referenced from an unrelated function does not pull that function in", () => {
  const workspace = initRepo("gdd-reach-read-only-const-");
  // `config` is a data binding (a plain object literal), read by both
  // `changed` and `unrelated` -- neither writes it, so under the write-only
  // rule `config` is never affected through the shared-state pass, and
  // `unrelated` has no other path in.
  const fixture = (changedBody) => [
    "// governs: none",
    "const config = { limit: 10 };",
    "// governs: B-22222222",
    `function changed() { return ${changedBody}; }`,
    "// governs: B-33333333",
    "function unrelated() { return config.limit * 2; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("config.limit"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("config.limit + 1"));
  commit(workspace, "change changed");

  const perFile = [fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("function unrelated"),
    `expected unrelated NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: a bare string equal to a bind name outside brackets is not a reference", () => {
  const workspace = initRepo("gdd-reach-bare-string-not-ref-");
  // `"helper"` appears only as a plain call argument (a command/label, like
  // `define("helper", …)`), never inside `[...]` -- so it must not link
  // `runIt` to `helper` the way case H's bracketed `handlers["helper"]()`
  // does.
  const fixture = (helperBody) => [
    "// governs: none",
    `function helper() { return ${helperBody}; }`,
    "// governs: none",
    'define("helper", helper);',
    "// governs: B-22222222",
    'function runIt() { return "helper is defined"; }',
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("2"));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), []);
  assert.ok(!result.grain[0].affected.includes("function runIt"),
    `expected runIt NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: a compound-assignment write and a mutating-call write each pull in readers of the same binding", () => {
  const workspace = initRepo("gdd-reach-write-forms-");
  const fixture = (bumpBody) => [
    "// governs: none",
    "let total = 0;",
    "// governs: none",
    "const log = [];",
    "// governs: B-22222222",
    `function bump() { ${bumpBody} }`,
    "// governs: B-33333333",
    "function readTotal() { return total; }",
    "// governs: B-44444444",
    "function readLog() { return log.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("total += 1; log.push(1);"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("total += 2; log.push(2);"));
  commit(workspace, "change bump");

  const perFile = [
    fakeBehavior("B-22222222", "a.mjs"),
    fakeBehavior("B-33333333", "a.mjs"),
    fakeBehavior("B-44444444", "a.mjs"),
  ];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-22222222", "B-33333333", "B-44444444"]);
  assert.deepEqual(result.grain[0].affected,
    ["binding log", "binding total", "function bump", "function readLog", "function readTotal"]);
});


/* ----------------------------------------------- K/L: reordering (file grain) */

// verifies: B-6dc34a72
test("declarationGrain: reordering named top-level declarations sends the path to file grain, not declaration grain", () => {
  const workspace = initRepo("gdd-reach-reorder-statements-");
  const tail = ["// governs: B-22222222", "function list() { return registry.slice(); }", ""].join("\n");
  write(workspace, "a.mjs", [
    "// governs: none",
    "const registry = [];",
    "// governs: none",
    'register("a");',
    "// governs: none",
    "function register(n) { registry.push(n); }",
    tail,
  ].join("\n"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", [
    "// governs: none",
    'register("a");',
    "// governs: none",
    "const registry = [];",
    "// governs: none",
    "function register(n) { registry.push(n); }",
    tail,
  ].join("\n"));
  commit(workspace, "reorder registry ahead of its own registration");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.deepEqual(result.grain[0], { path: "a.mjs", grain: "file", reason: "declarations_reordered", per_file: 1, asked: 1 });
});


// verifies: B-6dc34a72
test("declarationGrain: reordering side-effecting imports sends the path to file grain", () => {
  const workspace = initRepo("gdd-reach-reorder-imports-");
  write(workspace, "a.mjs", [
    'import "./polyfill.mjs";',
    'import "./app.mjs";',
    "",
    "// governs: B-22222222",
    "export function start() { return globalThis.app(); }",
    "",
  ].join("\n"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", [
    'import "./app.mjs";',
    'import "./polyfill.mjs";',
    "",
    "// governs: B-22222222",
    "export function start() { return globalThis.app(); }",
    "",
  ].join("\n"));
  commit(workspace, "reorder imports");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.equal(result.grain[0].grain, "file");
  assert.equal(result.grain[0].reason, "declarations_reordered");
});


/* ---------------------------------------------- N: assignment through state */

// verifies: B-18abff70
test("reach: pointing a module-level binding at a changed function reaches every caller of that binding", () => {
  const workspace = initRepo("gdd-reach-state-assign-");
  const fixture = (helperBody) => [
    "// governs: none",
    "let handler = null;",
    "// governs: none",
    `function helper() { return ${helperBody}; }`,
    "// governs: none",
    "function install() { handler = helper; }",
    "// governs: B-22222222",
    "function go() { return handler(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("2"));
  commit(workspace, "change helper");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.deepEqual(result.grain[0].affected,
    ["binding handler", "function go", "function helper", "function install"]);
});


/* ------------------------------------------------------- regression guard */

// verifies: B-18abff70
test("reach: an unrelated function sharing no state and no calls with the changed one is still narrowed away", () => {
  const workspace = initRepo("gdd-reach-regression-guard-");
  const fixture = (changedBody) => [
    "// governs: none",
    "let count = 0;",
    "// governs: B-22222222",
    `function changed() { return ${changedBody}; }`,
    "// governs: B-33333333",
    "function unrelated() { return 42; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("count"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("count + 1"));
  commit(workspace, "change changed");

  const perFile = [fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  // `changed` and the shared `count` binding it reads are affected; the
  // function that shares neither state nor a call with it is not -- proof
  // that shared-state reach still narrows when nothing is actually shared.
  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.deepEqual(result.grain[0].affected, ["binding count", "function changed"]);
});


/* ------------------------------------------------ declarations_hidden (S2) */

/**
 * A copy of `lib/narrowing.mjs`, written to a temp file with its
 * `./declarations.mjs` import repointed at a thin stub over the REAL
 * splitter: the stub calls the genuine `splitDeclarations` and then sets
 * `may_hide_declarations: true` on any declaration whose own text contains
 * the marker `/* HIDE_ME *\/`. This drives `declarationGrain`'s new
 * `declarations_hidden` branch through the actual split output (start/end
 * lines, binds, refs -- all real), with only the one field this test needs
 * to control injected on top, since `lib/declarations.mjs` does not set that
 * field yet (WORK-0017, concurrent). Every other import narrowing.mjs makes
 * is repointed at its real, absolute path so the copy behaves identically to
 * the module under test in every other respect.
 */
function loadNarrowingWithHideableSplitter() {
  const source = readFileSync(join(LIB_DIR, "narrowing.mjs"), "utf8");
  const dir = fixtureDir("gdd-narrowing-hide-stub-");

  const stubPath = join(dir, "declarations-stub.mjs");
  writeFileSync(stubPath, [
    `import { splitDeclarations as real, lex } from ${JSON.stringify(pathToFileURL(join(LIB_DIR, "declarations.mjs")).href)};`,
    // Re-exported untouched: narrowing.mjs's brace-scoped shadowing check
    // (B-18abff70) imports `lex` alongside `splitDeclarations`, so this stub
    // -- a stand-in for the whole module -- must still provide it, or the
    // import in the patched copy below fails before this test's own
    // `may_hide_declarations` injection is ever exercised.
    "export { lex };",
    "export function splitDeclarations(text, path) {",
    "  const result = real(text, path);",
    "  if (!result.ok) return result;",
    "  return {",
    "    ...result,",
    "    declarations: result.declarations.map((decl) => (",
    "      decl.text.includes('/* HIDE_ME */') ? { ...decl, may_hide_declarations: true } : decl",
    "    )),",
    "  };",
    "}",
    "",
  ].join("\n"));

  const patched = source
    .replace('from "./core.mjs"', `from ${JSON.stringify(pathToFileURL(join(LIB_DIR, "core.mjs")).href)}`)
    .replace('from "./refstore.mjs"', `from ${JSON.stringify(pathToFileURL(join(LIB_DIR, "refstore.mjs")).href)}`)
    .replace('from "./javascript-literals.mjs"', `from ${JSON.stringify(pathToFileURL(join(LIB_DIR, "javascript-literals.mjs")).href)}`)
    .replace('from "./declarations.mjs"', `from ${JSON.stringify(pathToFileURL(stubPath).href)}`);
  assert.notEqual(patched, source, "expected all four imports to be rewritten");

  const copyPath = join(dir, "narrowing-under-test.mjs");
  writeFileSync(copyPath, patched);
  return import(pathToFileURL(copyPath).href);
}


// verifies: B-6dc34a72
test("declarationGrain: a declaration that may hide a top-level binding sends the path to file grain (declarations_hidden)", async () => {
  const { narrowBehaviorOverlap: narrowWithStub } = await loadNarrowingWithHideableSplitter();

  const workspace = initRepo("gdd-reach-hidden-decl-");
  // The marker `/* HIDE_ME */` is what the stub keys on; in the real
  // splitter this stands in for a piece `may_hide_declarations` would flag
  // on its own -- e.g. a multi-statement piece folded onto one line.
  const fixture = (fBody) => [
    "// governs: none",
    "function h() { return 0; } /* HIDE_ME */ h();",
    "// governs: none",
    `function f() { return ${fBody}; }`,
    "// governs: B-22222222",
    "function g() { return f(); }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("2"));
  commit(workspace, "change f behind a hidden-declaration piece");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowWithStub(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.equal(result.grain[0].grain, "file");
  assert.equal(result.grain[0].reason, "declarations_hidden");
});


// verifies: B-6dc34a72
test("declarationGrain: a missing may_hide_declarations field (today's real splitter) never sends the path to file grain on its own", () => {
  // Runs against the REAL lib/narrowing.mjs and lib/declarations.mjs, with no
  // stub: proves the new check treats an absent field as false rather than
  // as "hidden", so today's splitter output is unaffected until WORK-0017
  // actually sets the field somewhere.
  const workspace = initRepo("gdd-reach-no-hidden-field-yet-");
  const fixture = (body) => ["// governs: B-22222222", `function f() { return ${body}; }`, ""].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("2"));
  commit(workspace, "change f");

  const perFile = [fakeBehavior("B-22222222", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.equal(result.grain[0].grain, "declaration");
});


/* ------------------------------------------ WORK-0023: shadowing guard */

// verifies: B-18abff70
test("reach: a local const shadowing a module binding is not a write to it", () => {
  const workspace = initRepo("gdd-reach-shadow-local-const-");
  // `count` inside `bump` is a fresh local (`const count = 0; count++;`),
  // never the module-level `count` `read` returns -- bumping the local must
  // not pull `read` in.
  const fixture = (bumpBody) => [
    "// governs: none",
    "let count = 0;",
    "// governs: B-22222222",
    `function bump() { ${bumpBody} }`,
    "// governs: B-33333333",
    "function read() { return count; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("const count = 0; count++; return count;"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("const count = 0; count += 2; return count;"));
  commit(workspace, "change bump");

  const perFile = [fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("function read"),
    `expected read NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: a parameter named like a module binding, assigned inside the function, is not a write", () => {
  const workspace = initRepo("gdd-reach-shadow-param-");
  const fixture = (bumpBody) => [
    "// governs: none",
    "let count = 0;",
    "// governs: B-22222222",
    `function bump(count) { ${bumpBody} }`,
    "// governs: B-33333333",
    "function read() { return count; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("count = 1; return count;"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("count = 2; return count;"));
  commit(workspace, "change bump");

  const perFile = [fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("function read"),
    `expected read NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: an object-literal key spelled like a module binding is not a write", () => {
  const workspace = initRepo("gdd-reach-object-key-not-write-");
  const fixture = (n) => [
    "// governs: none",
    "let count = 0;",
    "// governs: B-22222222",
    `function describe() { return { count: ${n} }; }`,
    "// governs: B-33333333",
    "function read() { return count; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture("1"));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture("2"));
  commit(workspace, "change describe");

  const perFile = [fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id), ["B-22222222"]);
  assert.ok(!result.grain[0].affected.includes("function read"),
    `expected read NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: a destructured parameter shadowing a module binding is not a write to it", () => {
  const workspace = initRepo("gdd-reach-shadow-destructured-param-");
  // `mutate`'s `{ state }` parameter shadows the module-level `state` --
  // `helper` is called directly by `mutate`, so `mutate` is reached, but the
  // shadowed `state` binding and its reader are not writes flowing from it.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate({ state } = {}) { helper(); state.push(1); }",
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
test("reach: a defaulted parameter shadowing a module binding is not a write to it", () => {
  const workspace = initRepo("gdd-reach-shadow-defaulted-param-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(state = []) { helper(); state.push(1); }",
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
test("reach: a rest parameter shadowing a module binding is not a write to it", () => {
  const workspace = initRepo("gdd-reach-shadow-rest-param-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(...state) { helper(); state.push(1); }",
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
test("reach: an arrow function's destructured parameter shadowing a module binding is not a write to it", () => {
  const workspace = initRepo("gdd-reach-shadow-arrow-destructured-param-");
  // `functionBodySpanBindings` matches a `(...) =>` parameter list with its
  // own regex, separate from the `function` forms above -- this exercises
  // that branch specifically.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "const mutate = ({ state } = {}) => { helper(); state.push(1); };",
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
  assert.ok(result.grain[0].affected.includes("binding mutate"),
    `expected mutate in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: negative control -- with no shadowing parameter, mutate DOES reach the module binding and its reader", () => {
  const workspace = initRepo("gdd-reach-shadow-negative-control-");
  // Same shape as the shadowing tests above, but `mutate` takes no
  // parameter at all, so `state` inside it really is the module-level
  // binding. Proves the shadowing tests above are not vacuously true: absent
  // the parameter, the write reaches `binding state` and `function reader`.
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


/* ------------------ shadowing soundness gaps: block scope + nested parens */

// verifies: B-18abff70
test("reach: GAP1 -- a write outside a nested block is NOT shadowed by that block's own local", () => {
  const workspace = initRepo("gdd-reach-shadow-gap1-outside-block-");
  // `state.push(1)` sits directly in `mutate`'s body; the `let state = []`
  // that shadows it is declared INSIDE a nested `{ … }` block, which never
  // encloses that write. Before the scope-aware fix, `isLocallyBound`
  // searched the whole declaration text for a same-named local and called
  // this shadowed regardless of which block it was actually in, silently
  // dropping a real module-level write.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); state.push(1); { let state = []; } }",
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
test("reach: GAP1 control -- a local declared in the SAME block as the write still shadows it", () => {
  const workspace = initRepo("gdd-reach-shadow-gap1-same-block-");
  // Same shape as the previous test, but `let state = []` and the write both
  // sit directly in `mutate`'s own body (no nested block) -- the scope-aware
  // fix must not turn this into a false positive.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); let state = []; state.push(1); }",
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
test("reach: GAP1 control -- a local declared in an ENCLOSING block still shadows a write nested inside it", () => {
  const workspace = initRepo("gdd-reach-shadow-gap1-enclosing-block-");
  // Both the local and its write sit inside the SAME nested `{ … }` block --
  // still shadowed, because the write's own block is the local's declaring
  // block, not a sibling of it.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); { let state = []; state.push(1); } }",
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
test("reach: GAP1 interleaved -- a write outside the block still reaches even though another write inside it is shadowed", () => {
  const workspace = initRepo("gdd-reach-shadow-gap1-interleaved-");
  // The nested block's `state.push(1)` is shadowed by its own `let state`;
  // the second `state.push(2)`, back in `mutate`'s own body after the block
  // closes, is not -- one shadowed write must not hide a real one that
  // follows it outside the block.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); { let state = []; state.push(1); } state.push(2); }",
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
test("reach: GAP2 -- a defaulted parameter whose default is itself a call shadows a module binding", () => {
  const workspace = initRepo("gdd-reach-shadow-gap2-nested-call-default-");
  // `state = make()` is a parameter list with its OWN nested parens -- the
  // old `[^()]*` match stopped at `make(`'s closing `)` and never saw the
  // rest of the list, so `state` was never recognized as a parameter here.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    "function make() { return []; }",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate(state = make()) { helper(); state.push(1); }",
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
test("reach: GAP2 -- an arrow function's defaulted parameter whose default is a call shadows a module binding", () => {
  const workspace = initRepo("gdd-reach-shadow-gap2-nested-call-default-arrow-");
  // Same nested-parens default, through the arrow `(...) =>` branch instead
  // of the `function` branch above.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    "function make() { return []; }",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "const mutate = (state = make()) => { helper(); state.push(1); };",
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
  assert.ok(result.grain[0].affected.includes("binding mutate"),
    `expected mutate in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("binding state"),
    `expected binding state NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(!result.grain[0].affected.includes("function reader"),
    `expected reader NOT in affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP2 negative control -- a plain CALL's argument list is never mistaken for a parameter list", () => {
  const workspace = initRepo("gdd-reach-shadow-gap2-call-not-param-");
  // `make(state)` passes the module-level `state` as a CALL argument -- it
  // must not be read as a parameter list just because the nested-parens fix
  // now tolerates parens inside a real one. `mutate` still really writes the
  // module binding.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    "function make(x) { return x; }",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate() { helper(); make(state); state.push(1); }",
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


/* ---------------- shadowing soundness gap: binding position vs. reference ---------------- */

// verifies: B-18abff70
test("reach: GAP3 -- a name read only by a parameter's default expression is not shadowed by it", () => {
  const workspace = initRepo("gdd-reach-shadow-gap3-default-references-module-");
  // The certifier's reproducer: `x`'s default reads the module-level `state`,
  // it does not bind a parameter named `state` -- the parameter-list check
  // previously matched `state` anywhere in the parameter list text, so it
  // treated `state.push(1)` as writing a shadowed local and dropped this
  // real module-level write.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: B-22222222",
    `function mutate(x = state) { state.push(${n}); return x; }`,
    "// governs: B-33333333",
    "function read() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change mutate");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function read"),
    `expected read IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP3 arrow variant -- a name read only by an arrow parameter's default is not shadowed by it", () => {
  const workspace = initRepo("gdd-reach-shadow-gap3-default-references-module-arrow-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: B-22222222",
    `const mutate = (x = state) => { state.push(${n}); return x; };`,
    "// governs: B-33333333",
    "function read() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change mutate");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function read"),
    `expected read IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP3 -- a name read only by a default nested inside a destructuring pattern is not shadowed", () => {
  const workspace = initRepo("gdd-reach-shadow-gap3-nested-default-reference-");
  // `{ a = state }` destructures a property `a`, defaulting it to the
  // module-level `state` when absent -- `state` is a reference inside that
  // default, not a binding, so it must not shadow the write below it.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: B-22222222",
    `function mutate({ a = state } = {}) { state.push(${n}); }`,
    "// governs: B-33333333",
    "function read() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change mutate");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function read"),
    `expected read IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP3 -- a destructured property whose VALUE is the module binding name is not a binding of its KEY", () => {
  const workspace = initRepo("gdd-reach-shadow-gap3-key-not-binding-");
  // `{ state: alias }` renames the module-level property `state` to a local
  // `alias` -- `state` here is a property key being read off the argument,
  // never a binding, so `mutate`'s `state.push(1)` still writes the
  // module-level `state`, not some shadowed local.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: B-22222222",
    `function mutate({ state: alias } = {}) { state.push(${n}); return alias; }`,
    "// governs: B-33333333",
    "function read() { return state.length; }",
    "",
  ].join("\n");
  write(workspace, "a.mjs", fixture(1));
  const base = commit(workspace, "init");
  write(workspace, "a.mjs", fixture(2));
  commit(workspace, "change mutate");

  const perFile = [fakeBehavior("B-11111111", "a.mjs"), fakeBehavior("B-22222222", "a.mjs"), fakeBehavior("B-33333333", "a.mjs")];
  const result = narrowBehaviorOverlap(workspace, base, ["a.mjs"], fixedCandidates(perFile), noAdditions());

  assert.deepEqual(result.behaviors.map((b) => b.id).sort(), ["B-11111111", "B-22222222", "B-33333333"]);
  assert.ok(result.grain[0].affected.includes("binding state"),
    `expected binding state IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
  assert.ok(result.grain[0].affected.includes("function read"),
    `expected read IN affected, got ${JSON.stringify(result.grain[0].affected)}`);
});


// verifies: B-18abff70
test("reach: GAP3 control -- a destructured property whose KEY is the module binding name IS a binding of its VALUE", () => {
  const workspace = initRepo("gdd-reach-shadow-gap3-key-is-binding-control-");
  // The mirror image of the previous test: `{ key: state }` binds a local
  // named `state` from the argument's `key` property -- this really is a
  // shadowing parameter, so the write inside `mutate` must NOT reach the
  // module-level `state` or its reader.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate({ key: state } = {}) { helper(); state.push(1); }",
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
test("reach: GAP3 control -- a defaulted binding whose default value is unrelated still shadows the module binding", () => {
  const workspace = initRepo("gdd-reach-shadow-gap3-binding-with-default-control-");
  // `{ state = [] }` binds `state` itself (with a fallback default), unlike
  // `{ a = state }` above where `state` is only read by someone else's
  // default -- this is still a real shadowing parameter.
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate({ state = [] } = {}) { helper(); state.push(1); }",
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
test("reach: GAP3 -- a nested destructuring binding is still recognized as a binding two levels deep", () => {
  const workspace = initRepo("gdd-reach-shadow-gap3-nested-binding-");
  const fixture = (n) => [
    "// governs: B-11111111",
    "const state = [];",
    "// governs: none",
    `function helper() { return ${n}; }`,
    "// governs: B-22222222",
    "function mutate({ a: { b: state } } = { a: {} }) { helper(); state.push(1); }",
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
