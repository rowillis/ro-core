// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repoKind } from "../lib/bundle.mjs";
import { staticIntegrityErrors } from "../lib/audit.mjs";
import {
  analyzeModuleScopes,
  checkStaticIntegrity,
  validateRelativeExports,
} from "../lib/static-integrity.mjs";

const validatorRunner = fileURLToPath(new URL("./validate.mjs", import.meta.url));
const processRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installRoot = resolve(processRoot, "..");

function makeMinimalProcessFixture({ appBroken = false, controllerBroken = false } = {}) {
  const root = fixtureDir("gdd-static-ci-");
  const proc = join(root, ".gdd-controller");
  const lib = join(proc, "lib");
  const validators = join(proc, "validators");
  const schemas = join(proc, "schemas");
  const manifests = join(proc, "manifests");
  const controller = join(proc, "controller");
  const interfaces = join(proc, "interfaces");
  const docs = join(proc, "docs");
  const examplesGoals = join(proc, "examples", "goals");
  const examplesIdeas = join(proc, "examples", "ideas");
  for (const dir of [lib, validators, schemas, manifests, controller, interfaces, docs, examplesGoals, examplesIdeas]) {
    mkdirSync(dir, { recursive: true });
  }
  const appLib = join(root, ".gdd-app", "lib");
  mkdirSync(appLib, { recursive: true });
  const workspace = join(root, "workspace");
  mkdirSync(join(workspace, ".gdd"), { recursive: true });

  writeFileSync(join(proc, "gdd.mjs"), "// Process designer: Rodney Willis\nexport const READY = true;\n");
  writeFileSync(join(lib, "platform.mjs"), "// Process designer: Rodney Willis\nexport function hostName() { return \"posix\"; }\n");
  if (controllerBroken) {
    writeFileSync(join(lib, "broken.mjs"), "// Process designer: Rodney Willis\nexport function runCold() { if (false) return missingColdHelper(); return 1; }\n");
  }
  if (appBroken) {
    writeFileSync(join(appLib, "bridge.mjs"), "// Process designer: Rodney Willis\nimport { nonExistentSymbol } from \"../../.gdd-controller/lib/platform.mjs\";\nexport const x = nonExistentSymbol;\n");
  } else {
    writeFileSync(join(appLib, "bridge.mjs"), "// Process designer: Rodney Willis\nimport { hostName } from \"../../.gdd-controller/lib/platform.mjs\";\nexport const x = hostName();\n");
  }
  return { root, proc, workspace };
}

// verifies: B-c9227fd3
test("live controller and shipped .gdd-app modules pass static scope and export integrity", () => {
  const isProcessSource = repoKind(installRoot).kind === "process_source";
  const roots = isProcessSource ? [processRoot, join(installRoot, ".gdd-app")] : [processRoot];
  const options = isProcessSource ? { baseRoot: installRoot } : {};
  const result = checkStaticIntegrity(roots, options);
  assert.equal(result.passed, true, JSON.stringify(result.errors, null, 2));
  assert.ok(result.files_scanned > 0);
  assert.deepEqual(result.errors, []);
});

// verifies: B-c9227fd3
test("detects undeclared identifiers in cold OS branches, default parameters, templates, and out-of-scope blocks", () => {
  const source = [
    "export function windowsHelper(env, isFile = regularFile) {",
    "  if (env.platform === \"win32\") {",
    "    return coldWinHelper(env, isFile);",
    "  }",
    "  const msg = `ok ${env.name} and ${missingInterp}`;",
    "  {",
    "    const blockOnly = 42;",
    "    void blockOnly;",
    "  }",
    "  return msg + blockOnly;",
    "}",
  ].join("\n");

  const errors = analyzeModuleScopes("lib/sample.mjs", source);
  assert.deepEqual(
    errors.map((e) => ({ kind: e.kind, symbol: e.symbol, line: e.line })),
    [
      { kind: "undeclared_identifier", symbol: "regularFile", line: 1 },
      { kind: "undeclared_identifier", symbol: "coldWinHelper", line: 3 },
      { kind: "undeclared_identifier", symbol: "missingInterp", line: 5 },
      { kind: "undeclared_identifier", symbol: "blockOnly", line: 10 },
    ],
  );
  for (const err of errors) {
    assert.equal(err.file, "lib/sample.mjs");
    assert.ok(err.column >= 1);
    assert.ok(typeof err.message === "string" && err.message.length > 0);
  }
});

// verifies: B-c9227fd3
test("models hoisting, loop headers, catch scopes, #private, destructuring, labels, shebangs, regex/division, and globals accurately", () => {
  const validSource = [
    "#!/usr/bin/env node",
    "export function entry(obj, list) {",
    "  const r = hoistedFn(1) / 2;",
    "  const re = /foo\\/bar/gi;",
    "  if (re.test(\"foo/bar\")) {",
    "    var hoistedVar = 10;",
    "  }",
    "  const { propKey: alias = r, [\"comp\"]: c = hoistedVar } = obj;",
    "  const objLit = { undeclaredKey: 1, [alias]: c };",
    "  const t = `a=${alias} b=${c} n=${Number.isFinite(NaN)}`;",
    "  outerLoop: for (let i = 0; i < list.length; i++) {",
    "    if (i === 0) continue outerLoop;",
    "    break outerLoop;",
    "  }",
    "  for (const item of list) { void item; }",
    "  try {",
    "    throw new Error(t);",
    "  } catch (err) {",
    "    void err.message;",
    "  }",
    "  return { objLit, meta: import.meta.url, g: globalThis, u: undefined, inf: Infinity, args: arguments };",
    "  function hoistedFn(n) { return n + 1; }",
    "}",
    "export class Box {",
    "  #secret = 1;",
    "  static { var staticOnly = 2; void staticOnly; }",
    "  check(other) { return #secret in other ? this.#secret : new.target; }",
    "}",
    "export function destructuredDefaults({ a, b, c = a + b }) { return c; }",
    "export function sequentialDefaults(a = 1, b = a + 1) { return b; }",
  ].join("\n");

  assert.deepEqual(analyzeModuleScopes("lib/valid.mjs", validSource), []);

  const invalidScopes = [
    "try {} catch (err) {} console.log(err);",
    "for (const item of [1]) {} console.log(item);",
    "for (let i = 0; i < 1; i++) {} console.log(i);",
    "const { keyOnly: boundAlias } = { keyOnly: 1 }; console.log(keyOnly, boundAlias);",
    "class C { read() { return this.#undeclaredPriv; } }",
    "class D { static { var innerStatic = 1; } } console.log(innerStatic);",
    "const x = { missingShorthand };",
    "function badOrder(a = b, b = 1) { return a + b; }",
  ].join("\n");

  const errors = analyzeModuleScopes("lib/leaks.mjs", invalidScopes);
  assert.deepEqual(
    errors.map((e) => e.symbol),
    ["err", "item", "i", "keyOnly", "#undeclaredPriv", "innerStatic", "missingShorthand", "b"],
  );
});

// verifies: B-c9227fd3
test("differential check: adding comments, shebangs, or adjacent template interpolations preserves scope analysis", () => {
  const base = "export function f(a, b) { const x = a + b; return x; }\n";
  const withDecorations = [
    "#!/usr/bin/env node",
    "// leading comment",
    "/* block * comment */",
    "export function f(a, b) { const x = a + b; const s = `${a} ${b} ${x}`; return s ? x : 0; }",
    "",
  ].join("\n");
  assert.deepEqual(analyzeModuleScopes("a.mjs", base), []);
  assert.deepEqual(analyzeModuleScopes("a.mjs", withDecorations), []);

  const brokenBase = "export function f(a) { return a + missingSym; }\n";
  const brokenDecorated = "#!/usr/bin/env node\nexport function f(a) { const s = `${a} ${a}`; return s + missingSym; }\n";
  const e1 = analyzeModuleScopes("b.mjs", brokenBase);
  const e2 = analyzeModuleScopes("b.mjs", brokenDecorated);
  assert.deepEqual(e1.map((e) => e.symbol), ["missingSym"]);
  assert.deepEqual(e2.map((e) => e.symbol), ["missingSym"]);
});

// verifies: B-c9227fd3
test("validates relative ESM imports, cross-root edges, missing targets, missing exports, and cyclic export * graphs", () => {
  const validFiles = [
    { file: ".gdd-controller/lib/base.mjs", source: "export const alpha = 1;\nexport default function defFn() { return 2; }\n" },
    { file: ".gdd-controller/lib/cycle-a.mjs", source: "export * from \"./cycle-b.mjs\";\nexport const fromA = 10;\n" },
    { file: ".gdd-controller/lib/cycle-b.mjs", source: "export * from \"./cycle-a.mjs\";\nexport const fromB = 20;\n" },
    { file: ".gdd-controller/lib/reexport.mjs", source: "export { alpha as renamedAlpha, default as defAlias } from \"./base.mjs\";\nexport * as ns from \"./cycle-a.mjs\";\n" },
    { file: ".gdd-app/lib/consumer.mjs", source: "import defFn, { renamedAlpha, defAlias, ns } from \"../../.gdd-controller/lib/reexport.mjs\";\nimport { fromB } from \"../../.gdd-controller/lib/cycle-a.mjs\";\nexport const out = [defFn, renamedAlpha, defAlias, ns, fromB];\n" },
  ];
  // First module misses default in reexport.mjs -> test valid case without default import on reexport.mjs:
  const cleanFiles = validFiles.map((entry) => entry.file.endsWith("consumer.mjs")
    ? { ...entry, source: "import defFn from \"../../.gdd-controller/lib/base.mjs\";\nimport { renamedAlpha, defAlias, ns } from \"../../.gdd-controller/lib/reexport.mjs\";\nimport { fromB } from \"../../.gdd-controller/lib/cycle-a.mjs\";\nexport const out = [defFn, renamedAlpha, defAlias, ns, fromB];\n" }
    : entry);
  assert.deepEqual(validateRelativeExports(cleanFiles), []);

  const brokenFiles = [
    { file: ".gdd-controller/lib/a.mjs", source: "export * from \"./b.mjs\";\nexport default 1;\n" },
    { file: ".gdd-controller/lib/b.mjs", source: "export * from \"./a.mjs\";\nexport const present = 2;\n" },
    {
      file: ".gdd-app/lib/app.mjs",
      source: [
        "import { present, absent } from \"../../.gdd-controller/lib/a.mjs\";",
        "import defFromStar from \"../../.gdd-controller/lib/b.mjs\";",
        "import { x } from \"./does-not-exist.mjs\";",
        "export const all = [present, absent, defFromStar, x];",
      ].join("\n"),
    },
  ];
  const errors = validateRelativeExports(brokenFiles);
  assert.deepEqual(
    errors.map((e) => ({ kind: e.kind, symbol: e.symbol })),
    [
      { kind: "missing_export", symbol: "absent" },
      { kind: "missing_export", symbol: "default" },
      { kind: "missing_import_target", symbol: "./does-not-exist.mjs" },
    ],
  );
});

// verifies: B-c9227fd3
test("fails closed with syntax_error on non-string, empty, unterminated literals, mismatched delimiters, and malformed headers", () => {
  const malformedCases = [
    ["non-string", null],
    ["empty", "   \n  "],
    ["unterminated-string", "const s = \"hello;\n"],
    ["unterminated-comment", "const a = 1; /* open"],
    ["unterminated-regex", "const r = /abc\n;"],
    ["unterminated-template", "const t = `abc ${1}"],
    ["mismatched-delim", "const x = ([1)]; const y = (1];"],
    ["unclosed-interp", "const t = `${1 + 2`;"],
    ["const-no-ident", "const = 1;"],
    ["function-no-paren", "function foo { return 1; }"],
    ["bad-import", "import foo \"./bar.mjs\";"],
    ["bad-export", "export { a "],
    ["with-stmt", "with ({}) {}"],
    ["unknown-char", "const x = @decorator;"],
  ];

  for (const [label, src] of malformedCases) {
    const errors = analyzeModuleScopes(`bad/${label}.mjs`, src);
    assert.ok(errors.length >= 1, `expected syntax_error for ${label}`);
    assert.equal(errors[0].kind, "syntax_error", `${label}: ${JSON.stringify(errors[0])}`);
    assert.equal(errors[0].symbol, null, label);
    assert.equal(errors[0].file, `bad/${label}.mjs`, label);
    assert.ok(errors[0].line >= 1 && errors[0].column >= 1, label);
  }
});

// verifies: B-c9227fd3
test("checkStaticIntegrity respects exclusions and in-memory includeFiles", () => {
  const root = fixtureDir("gdd-static-exclusions-");
  mkdirSync(join(root, "lib"), { recursive: true });
  mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(root, "test"), { recursive: true });
  mkdirSync(join(root, "client"), { recursive: true });
  writeFileSync(join(root, "lib", "good.mjs"), "export const ok = 1;\n");
  writeFileSync(join(root, "lib", "ignored.test.mjs"), "undeclaredTestHelper();\n");
  writeFileSync(join(root, "lib", "sample-fixture.mjs"), "undeclaredFixtureHelper();\n");
  writeFileSync(join(root, "lib", "fixture-helper.mjs"), "undeclaredFixtureHelper2();\n");
  writeFileSync(join(root, "node_modules", "pkg", "bad.mjs"), "undeclaredNodeMod();\n");
  writeFileSync(join(root, "test", "bad.mjs"), "undeclaredTestDir();\n");
  writeFileSync(join(root, "client", "bad.mjs"), "window.alert(1);\n");

  const clean = checkStaticIntegrity(root);
  assert.equal(clean.passed, true, JSON.stringify(clean.errors));
  assert.equal(clean.files_scanned, 1);

  const withMem = checkStaticIntegrity([], {
    includeFiles: [{ file: ".gdd-controller/lib/mem.mjs", source: "export const bad = missingMemVar;\n" }],
  });
  assert.equal(withMem.passed, false);
  assert.equal(withMem.files_scanned, 1);
  assert.equal(withMem.errors[0].kind, "undeclared_identifier");
  assert.equal(withMem.errors[0].symbol, "missingMemVar");
});

// verifies: B-c9227fd3
test("validate.mjs --ci runs staticIntegrityErrors across processRoot and .gdd-app and exits non-zero on failure", () => {
  const broken = makeMinimalProcessFixture({ controllerBroken: true });
  const failRun = spawnSync(
    process.execPath,
    [validatorRunner, "--process-root", broken.proc, "--workspace", broken.workspace, "--ci", "--all", "--allow-empty"],
    { encoding: "utf8" },
  );
  assert.equal(failRun.status, 1, failRun.stderr || failRun.stdout);
  const failOut = JSON.parse(failRun.stdout);
  assert.equal(failOut.passed, false);
  assert.equal(failOut.static_integrity.passed, false);
  assert.equal(failOut.static_integrity.errors[0].kind, "undeclared_identifier");
  assert.equal(failOut.static_integrity.errors[0].symbol, "missingColdHelper");

  // Without --ci, static_integrity reports { passed: true, errors: [] } without scanning.
  const noCiRun = spawnSync(
    process.execPath,
    [validatorRunner, "--process-root", broken.proc, "--workspace", broken.workspace, "--all", "--allow-empty"],
    { encoding: "utf8" },
  );
  const noCiOut = JSON.parse(noCiRun.stdout);
  assert.deepEqual(noCiOut.static_integrity, { passed: true, errors: [] });

  const brokenApp = makeMinimalProcessFixture({ appBroken: true });
  const appFailRun = spawnSync(
    process.execPath,
    [validatorRunner, "--process-root", brokenApp.proc, "--workspace", brokenApp.workspace, "--ci", "--all", "--allow-empty"],
    { encoding: "utf8" },
  );
  assert.equal(appFailRun.status, 1, appFailRun.stderr || appFailRun.stdout);
  const appOut = JSON.parse(appFailRun.stdout);
  assert.equal(appOut.static_integrity.passed, false);
  assert.equal(appOut.static_integrity.errors[0].kind, "missing_export");
  assert.equal(appOut.static_integrity.errors[0].symbol, "nonExistentSymbol");
});

// verifies: B-c9227fd3
test("rejects cyclic named, default, and renamed re-exports while permitting valid mutual re-exports and absolute POSIX keys", () => {
  const mutual = validateRelativeExports([
    { file: "a.mjs", source: "export { foo } from \"./b.mjs\";\n" },
    { file: "b.mjs", source: "export { foo } from \"./a.mjs\";\n" },
  ]);
  assert.deepEqual(mutual.map((e) => e.kind), ["missing_export", "missing_export"]);

  const selfCycle = validateRelativeExports([
    { file: "a.mjs", source: "export { foo } from \"./a.mjs\";\n" },
  ]);
  assert.deepEqual(selfCycle.map((e) => e.kind), ["missing_export"]);

  const defaultCycle = validateRelativeExports([
    { file: "a.mjs", source: "export { default } from \"./b.mjs\";\n" },
    { file: "b.mjs", source: "export { default } from \"./a.mjs\";\n" },
  ]);
  assert.deepEqual(defaultCycle.map((e) => e.kind), ["missing_export", "missing_export"]);

  const renamedCycle = validateRelativeExports([
    { file: "a.mjs", source: "export { x as y } from \"./b.mjs\";\n" },
    { file: "b.mjs", source: "export { y as x } from \"./a.mjs\";\n" },
  ]);
  assert.deepEqual(renamedCycle.map((e) => e.kind), ["missing_export", "missing_export"]);

  const validMutual = validateRelativeExports([
    { file: "a.mjs", source: "import { z } from \"./b.mjs\"; export const w = 1; void z;\n" },
    { file: "b.mjs", source: "export { w as z } from \"./a.mjs\";\n" },
  ]);
  assert.deepEqual(validMutual, []);

  const absPosix = validateRelativeExports([
    { file: "/tmp/a.mjs", source: "import { x } from \"./b.mjs\"; export const y = x;\n" },
    { file: "/tmp/b.mjs", source: "export const x = 1;\n" },
  ]);
  assert.deepEqual(absPosix, []);

  // Verify validate.mjs --ci exits non-zero when a cyclic named re-export is present.
  const fx = makeMinimalProcessFixture();
  writeFileSync(join(fx.proc, "lib", "cyc-a.mjs"), "// Process designer: Rodney Willis\nexport { foo } from \"./cyc-b.mjs\";\n");
  writeFileSync(join(fx.proc, "lib", "cyc-b.mjs"), "// Process designer: Rodney Willis\nexport { foo } from \"./cyc-a.mjs\";\n");
  const ciRun = spawnSync(
    process.execPath,
    [validatorRunner, "--process-root", fx.proc, "--workspace", fx.workspace, "--ci", "--all", "--allow-empty"],
    { encoding: "utf8" },
  );
  assert.equal(ciRun.status, 1, ciRun.stderr || ciRun.stdout);
  const ciOut = JSON.parse(ciRun.stdout);
  assert.equal(ciOut.static_integrity.passed, false);
  assert.equal(ciOut.static_integrity.errors[0].kind, "missing_export");
});

// verifies: B-c9227fd3
test("scopes arguments strictly to non-arrow functions and methods and rejects it at module, top-level arrow, and static-block scope", () => {
  assert.deepEqual(analyzeModuleScopes("top.mjs", "export const x = arguments;\n").map((e) => e.symbol), ["arguments"]);
  assert.deepEqual(analyzeModuleScopes("arr.mjs", "export const fn = () => arguments;\n").map((e) => e.symbol), ["arguments"]);
  assert.deepEqual(analyzeModuleScopes("cls.mjs", "export class C { static { void arguments; } }\n").map((e) => e.symbol), ["arguments"]);
  assert.deepEqual(
    analyzeModuleScopes("valid.mjs", "export function f(a = arguments.length) { return () => arguments[0] + a; }\nexport class M { m() { return arguments.length; } }\n"),
    [],
  );
});

// verifies: B-c9227fd3
test("enforces destructured parameter self-defaults and rest-parameter destructuring scopes", () => {
  assert.deepEqual(analyzeModuleScopes("a.mjs", "export function f({ a } = a) { return a; }\n").map((e) => e.symbol), ["a"]);
  assert.deepEqual(analyzeModuleScopes("b.mjs", "export function f({ a } = { a: a }) { return a; }\n").map((e) => e.symbol), ["a"]);
  assert.deepEqual(analyzeModuleScopes("c.mjs", "export function f([x] = x) { return x; }\n").map((e) => e.symbol), ["x"]);
  assert.deepEqual(analyzeModuleScopes("d.mjs", "export function f({ x: { y } = y }) { return y; }\n").map((e) => e.symbol), ["y"]);
  assert.deepEqual(analyzeModuleScopes("e.mjs", "export function f([{ y } = y]) { return y; }\n").map((e) => e.symbol), ["y"]);

  assert.deepEqual(analyzeModuleScopes("f.mjs", "export function f(a, ...[b = a]) { return b; }\n"), []);
  assert.deepEqual(analyzeModuleScopes("g.mjs", "export function f(...[a, b = a]) { return b; }\n"), []);
  assert.deepEqual(analyzeModuleScopes("h.mjs", "export const fn = function self(...[a = self]) { return a; };\n"), []);
  assert.deepEqual(analyzeModuleScopes("i.mjs", "export function f(k, ...{ [k]: v }) { return v; }\n"), []);
});

// verifies: B-c9227fd3
test("fails closed on trailing commas after rest and single-statement lexical declarations, while accepting valid ESM syntax and regex contexts", () => {
  const invalidForms = [
    "export function f(...args,) { return args; }\n",
    "export const [...r,] = [1];\n",
    "export const { ...r, } = { a: 1 };\n",
    "export function f() { if (false) const x = 1; return x; }\n",
    "export function f() { lbl: let y = 1; return y; }\n",
    "export function f() { if (false) function g() {} }\n",
  ];
  for (const src of invalidForms) {
    const errs = analyzeModuleScopes("invalid.mjs", src);
    assert.ok(errs.length >= 1, src);
    assert.equal(errs[0].kind, "syntax_error", `${src}: ${JSON.stringify(errs)}`);
  }

  const validForms = [
    "export class Base { constructor() { this.n = new.target.name; } }\n",
    "export function F() { return new.target?.name; }\n",
    "export class C { static() { return 1; } }\n",
    "export class D { static = 1; }\n",
    "export class E { async }\n",
    "export const [...[a = 1]] = []; void a;\n",
    "export const [...{ b = 1 }] = []; void b;\n",
    "export function propDiv(obj, x) { return obj.for(x) / 2; }\n",
    "export function caseRegex(k, s) { switch (k) { case 1: { const a = 1; void a; } /foo/.test(s); } }\n",
    "export function labelRegex(s) { blk: { if (s) break blk; } /foo/.test(s); }\n",
  ];
  for (const src of validForms) {
    assert.deepEqual(analyzeModuleScopes("valid.mjs", src), [], src);
  }
});

// verifies: B-c9227fd3
test("accepts non-relative node: built-in named and star re-exports in validateRelativeExports and validate.mjs --ci", () => {
  const named = validateRelativeExports([
    { file: ".gdd-controller/lib/reexp.mjs", source: "export { readFileSync, existsSync as hasFile } from \"node:fs\";\nexport { default } from \"node:path\";\n" },
    { file: ".gdd-controller/lib/use.mjs", source: "import pathMod, { readFileSync, hasFile } from \"./reexp.mjs\";\nexport const out = [pathMod, readFileSync, hasFile];\n" },
  ]);
  assert.deepEqual(named, []);

  const star = validateRelativeExports([
    { file: ".gdd-controller/lib/fs-star.mjs", source: "export * from \"node:fs\";\n" },
    { file: ".gdd-controller/lib/use-star.mjs", source: "import { readFileSync } from \"./fs-star.mjs\";\nexport const r = readFileSync;\n" },
  ]);
  assert.deepEqual(star, []);

  const starDefault = validateRelativeExports([
    { file: ".gdd-controller/lib/fs-star.mjs", source: "export * from \"node:fs\";\n" },
    { file: ".gdd-controller/lib/use-star.mjs", source: "import def from \"./fs-star.mjs\";\nexport const r = def;\n" },
  ]);
  assert.deepEqual(starDefault.map((e) => e.kind), ["missing_export"]);

  const fx = makeMinimalProcessFixture();
  writeFileSync(join(fx.proc, "lib", "reexp.mjs"), "// Process designer: Rodney Willis\nexport { readFileSync } from \"node:fs\";\nexport { default } from \"node:path\";\n");
  writeFileSync(join(fx.proc, "lib", "use.mjs"), "// Process designer: Rodney Willis\nimport pathMod, { readFileSync } from \"./reexp.mjs\";\nexport const out = [pathMod, readFileSync];\n");
  assert.deepEqual(staticIntegrityErrors(fx.proc, fx.root), []);
  const ciRun = spawnSync(
    process.execPath,
    [validatorRunner, "--process-root", fx.proc, "--workspace", fx.workspace, "--ci", "--all", "--allow-empty"],
    { encoding: "utf8" },
  );
  assert.deepEqual(JSON.parse(ciRun.stdout).static_integrity, { passed: true, errors: [] });
});

// verifies: B-c9227fd3
test("rejects object literal CoverInitializedName, uninitialized destructuring, strict leading-zero literals, and class-body arguments while handling template ternaries", () => {
  const invalidSyntax = [
    "const a = 1; export const o = { a = 2 };\n",
    "let a; ({ a = 2 }) = {};\n",
    "const a = 1; export const o = [{ a = 2 }];\n",
    "export let { a };\n",
    "export var [b];\n",
    "export function f() { for (let { c }; false; ) {} }\n",
    "export const mode = 0755;\n",
    "export const num = 08;\n",
    "export const sep = 0_1;\n",
  ];
  for (const src of invalidSyntax) {
    const errs = analyzeModuleScopes("invalid-strict.mjs", src);
    assert.ok(errs.length >= 1, src);
    assert.equal(errs[0].kind, "syntax_error", `${src}: ${JSON.stringify(errs)}`);
  }

  assert.deepEqual(
    analyzeModuleScopes("valid-destruct.mjs", "let a, b; ({ a = 2, x: { b = 3 } } = {}); [{ a = 4 }] = []; for ({ a = 5 } of [{}]) {} export const nums = [0, 0n, 0.5, 0e5, 0o755, a, b];\n"),
    [],
  );
  assert.deepEqual(
    analyzeModuleScopes("tpl-ternary.mjs", "export function f(c) { return `${c ? 1 : { valueOf() { return 6; } } / 2}`; }\n"),
    [],
  );
  assert.deepEqual(
    analyzeModuleScopes("cls-args.mjs", "export function f() { class C { x = arguments; static { void arguments; } } return C; }\n").map((e) => e.symbol),
    ["arguments", "arguments"],
  );
});
