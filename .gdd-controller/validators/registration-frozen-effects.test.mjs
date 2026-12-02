// Process designer: Rodney Willis
import './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRegistrationDemands } from '../lib/registration-demand.mjs';
import { moduleLoads, unsupportedRegistrationSource } from '../lib/registration-source.mjs';
import { registrationNames } from '../lib/registration-modules.mjs';
import { registrationSites } from '../lib/registration-sites.mjs';
import { splitDeclarations } from '../lib/declarations.mjs';

const analyze = (entry, others = {}) => analyzeRegistrationDemands(new Map([['entry.mjs', entry], ...Object.entries(others)]), 'entry.mjs');

// verifies: B-08bf4e79
test('one line of complete static imports loads each statement with its own bindings', () => {
  const source = 'import { a } from "./a.mjs"; import { b as c } from "./b.mjs";\nexport function run() { a(); c(); }\nrun();';
  assert.deepEqual(moduleLoads(source, 'entry.mjs', true, registrationSites), ['./a.mjs', './b.mjs']);
  const result = analyze(source, { 'a.mjs': 'export function a() {}', 'b.mjs': 'export function b() {}' });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.deepEqual(result.evaluations, ['a.mjs', 'b.mjs', 'entry.mjs']);
  assert.ok(result.invocations.some(item => /b\.mjs#module:b@/.test(item.identity)));
  const split = splitDeclarations(source, 'entry.mjs');
  const names = registrationNames(split.declarations);
  assert.equal(split.declarations.filter(decl => unsupportedRegistrationSource(decl, names, () => true, registrationSites)).length, 0);
});

// verifies: B-08bf4e79
test('a helper runner import that the module never names loads nothing, and a named one stays a runner load', () => {
  const helper = "import test from 'node:test';\nimport { join } from 'node:path';\n// test(...) in a comment\nexport const label = 'test(' + join('a', 'b');";
  assert.deepEqual(moduleLoads(helper, 'helper.mjs', false, registrationSites), ['node:path']);
  for (const named of [
    "import test from 'node:test';\nexport function run() { test('x', () => {}); }",
    "import test from 'node:test';\nexport { test };",
    "import { it as test } from 'node:test';\nexport const holder = { test };",
  ]) assert.ok(moduleLoads(named, 'helper.mjs', false, registrationSites).includes('node:test'), named);
});

// verifies: B-08bf4e79
test('a class extending a closed analyzed class runs the proved base constructor through super', () => {
  const base = 'class A extends Error { constructor(m) { super(m); g(); } }\n';
  const result = analyze(base + 'class B extends A { constructor(m) { super(m); } }\nnew B("m");\nfunction g() {}');
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:g@/.test(item.identity)));
  for (const [source, reason] of [
    [base + 'class B extends A {}\nnew B("m");\nfunction g() {}', 'unproved implicit derived constructor effects'],
    ['function F() {}\nclass B extends F { constructor() { super(); } }', 'unproved class inheritance effects'],
    ['class B extends Map { constructor() { super(); } }', 'unproved class inheritance effects'],
  ]) {
    const refused = analyze(source);
    assert.equal(refused.ok, false, source);
    assert.ok(refused.diagnostics.some(item => item.missing === reason), JSON.stringify(refused.diagnostics));
  }
});

// verifies: B-08bf4e79
test('a replace callback receives its match as text, so code-unit escapes stay proved', () => {
  const escape = 'function escape(value) { return String(value).replace(/[\\0-\\x1f]/g, (c) => "\\\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")); }\n';
  const result = analyze(escape + 'const label = escape(process.cwd());\nif (label) f();\nfunction f() {}');
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:f@/.test(item.identity)));
  const refused = analyze('const out = "ab".replace(/a/g, (c) => c.missing.value);');
  assert.equal(refused.ok, false);
});

// verifies: B-08bf4e79
test('Buffer.from over literal bytes or text binds an opaque buffer whose use stays unproved', () => {
  for (const source of ['const bytes = Buffer.from([0x00, 0xff, 0x0a]);', 'const bytes = Buffer.from("ab", "utf8");']) {
    const result = analyze(source);
    assert.equal(result.ok, true, source + JSON.stringify(result.diagnostics));
  }
  for (const source of [
    'const bytes = Buffer.from([1]);\nif (bytes.length) f();\nfunction f() {}',
    'const bytes = Buffer.from({ valueOf() { f(); return "a"; } });\nfunction f() {}',
    'const bytes = Buffer.from([{ valueOf() { return 1; } }]);',
  ]) assert.equal(analyze(source).ok, false, source);
});

// verifies: B-08bf4e79
test('a Date over a primitive gives an ISO text, and a Date over anything else refuses', () => {
  const source = 'const NOW = Date.parse("2026-11-08T12:00:00Z");\nconst ago = (days) => new Date(NOW - (days * 86400000)).toISOString();\n'
    + 'const stamp = { now: new Date(NOW).toISOString(), then: ago(2), today: new Date().toISOString() };\nif (stamp.then.startsWith("2")) f();\nfunction f() {}';
  const result = analyze(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:f@/.test(item.identity)));
  for (const refused of [
    'const d = new Date({ valueOf() { f(); return 1; } });\nfunction f() {}',
    'const d = new Date(2026, 1);',
    'const d = new Date(1).toISOString(1);',
    'const d = new Date(1);\nif (d.getTime()) f();\nfunction f() {}',
  ]) assert.equal(analyze(refused).ok, false, refused);
});

// verifies: B-08bf4e79
test('a runner hook read from the default node:test import runs as the named hook does', () => {
  const source = 'import test from "node:test";\ntest.afterEach(() => reset());\ntest("a", () => {});\nfunction reset() {}';
  const result = analyze(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:reset@/.test(item.identity)));
  const split = splitDeclarations(source, 'entry.mjs');
  const names = registrationNames(split.declarations);
  assert.equal(split.declarations.filter(decl => unsupportedRegistrationSource(decl, names, () => true, registrationSites)).length, 0);
  const helper = splitDeclarations('import test from "node:test";\nfunction helper() { test.afterEach(() => {}); test.only("b", () => {}); }', 'entry.mjs');
  assert.ok(helper.declarations.some(decl => unsupportedRegistrationSource(decl, registrationNames(helper.declarations), () => true, registrationSites)));
  for (const refused of [
    'import test from "node:test";\ntest.afterEach(() => {}, 1);',
    'import test from "node:test";\nconst t = test.mock;',
    'import { it } from "node:test";\nit.afterEach(() => {});',
  ]) assert.equal(analyze(refused).ok, false, refused);
});

// verifies: B-08bf4e79
test('Promise.all awaits a closed sequence of settled values, and a possible thenable refuses', () => {
  const source = 'const children = new Set();\nasync function stop(child) { return child; }\n'
    + 'async function stopAll() { const done = await Promise.all([...children].map(stop)); if (done.length === 0) f(); }\nstopAll();\nfunction f() {}';
  const result = analyze(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:f@/.test(item.identity)));
  for (const refused of [
    'Promise.all([{ then(resolve) { f(); resolve(1); } }]);\nfunction f() {}',
    'Promise.all([1], 2);',
    'Promise.all(new Set([1]));',
  ]) assert.equal(analyze(refused).ok, false, refused);
});

// verifies: B-08bf4e79
test('a termination signal handler is analyzed as an exit handler is, and any other event refuses', () => {
  const source = 'for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143]]) {\n'
    + '  process.on(signal, async () => { try { f(); process.exit(status); } catch (error) { console.error(error); process.exit(1); } });\n}\nfunction f() {}';
  const result = analyze(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:f@/.test(item.identity)));
  for (const refused of [
    'process.on("message", () => {});',
    'process.on(process.argv[2], () => {});',
    'console.error({ get message() { return "m"; } });',
    'console.log("x");',
    'process.exit({ valueOf() { return 1; } });',
  ]) assert.equal(analyze(refused).ok, false, refused);
});

// verifies: B-08bf4e79
test('a class with accessor members evaluates, while its constructor alone runs on construction', () => {
  const source = 'class Style {\n  constructor() { this.props = new Map(); f(); }\n  get left() { g(); return ""; }\n  set left(value) { g(); }\n}\nnew Style();\nfunction f() {}\nfunction g() {}';
  const result = analyze(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:f@/.test(item.identity)));
  assert.ok(!result.invocations.some(item => /module:g@/.test(item.identity)));
  for (const refused of [
    'class A { static get x() { return 1; } }',
    'class A { get [key]() { return 1; } }\nconst key = "x";',
    'class A { get x() { return 1; } }\nnew A().x;',
  ]) assert.equal(analyze(refused).ok, false, refused);
});

// verifies: B-08bf4e79
test('a script prints indented JSON of plain data to standard output, and anything run by printing refuses', () => {
  const source = 'const result = { route: "full-suite", reason: null };\nif (process.stdout.write(`${JSON.stringify(result, null, 2)}\\n`)) f();\nprocess.stderr.write("done\\n");\nfunction f() {}';
  const result = analyze(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(item => /module:f@/.test(item.identity)));
  for (const refused of [
    'JSON.stringify({ a: 1 }, (key, value) => value, 2);',
    'JSON.stringify({ a: 1 }, null, { valueOf() { return 2; } });',
    'process.stdout.write({ toString() { return "x"; } });',
    'process.stdout.write("x", () => {});',
    'process.stdout.write = () => {};',
  ]) assert.equal(analyze(refused).ok, false, refused);
});

// verifies: B-08bf4e79
test('a line mixing an import with any other statement still refuses its module loads', () => {
  for (const source of [
    'import { a } from "./a.mjs"; a();',
    'import { a } from "./a.mjs"; export { a };',
    'import { a } from "./a.mjs"; import { b } from "./b.mjs"; const c = 1;',
    'import { a } from "./a.mjs"; import { b } from "./b.mjs" with { type: "json" }; b();',
  ]) {
    assert.equal(moduleLoads(source, 'entry.mjs', true, registrationSites), null, source);
    const split = splitDeclarations(source, 'entry.mjs');
    const names = registrationNames(split.declarations);
    assert.ok(split.declarations.some(decl => unsupportedRegistrationSource(decl, names, () => true, registrationSites)), source);
  }
});
