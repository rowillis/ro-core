// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { processRoot, nodeReporterCommand, controller, initRepo, write, commit, run, assertRunsWhole, testsPath, configure, logicalRecord, readRun, PASSING_TEST, testRunIds } from "./testruns-fixture.mjs";
import test from "node:test";
import { analyzeRegistrationDemands } from "../lib/registration-demand.mjs";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint } from "../lib/core.mjs";
import { isPackedFile, unpackRecord } from "../lib/run-pack.mjs";
import { compareTestInputs, testInputSnapshot } from "../lib/test-reruns.mjs";
import { testRegistrationsIn, expandCommand, parseTestRunRecord, readTestRun, sharedTestRunPath, runAllTests, shellQuote } from "../lib/testruns.mjs";

const tmpEnv = (dir) => ({ TMPDIR: dir, TEMP: dir, TMP: dir });

// verifies: B-08bf4e79, B-b2f81460, B-53ccee58
test("targeted process receiver proof refuses unknown and ambiguous callees", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-ambiguous-receiver-');
  assert.equal(run(workspace, ['init']).status, 0);
  const baseline = "import test from 'node:test';\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Ambiguous process receivers', '--outcome', 'unknown namespace recipients refuse', '--success', 'no empty pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  for (const source of [
    'function unknown() {}\nunknown.call(process, 1);',
    'let captured = process.cwd;\ncaptured.call(process, 1);',
    'const captured = process.cwd;\nfunction invoke(captured) { captured.call(process, 1); }\ninvoke(() => {});',
    'const captured = process.cwd;\ncaptured.call = () => {};\ncaptured.call(process, 1);',
    'function invoke() { { const captured = process.cwd; } captured.call(process, 1); }\ninvoke();',
    'const captured = process.cwd;\ncaptured.call(globalThis, 1);',
    'const captured = globalThis.setTimeout;\ncaptured.call(globalThis, () => {});',
  ]) {
    write(workspace, 'cases.test.mjs', baseline + source + '\n');
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'cases.test.mjs', extra.length > 0, undefined, source);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-53ccee58
test("targeted preflight refuses actual VM source evaluators before empty passing evidence", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-vm-identity-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  const baseline = "import test from 'node:test';\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'VM evaluator identity', '--outcome', 'evaluators cannot hide failures', '--success', 'no empty pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const payload = JSON.stringify("process.getBuiltinModule('module').createRequire(process.cwd()+'/probe.cjs')('node:test').test('hidden failure',()=>{throw Error('VM identity failure')})");
  for (const source of [
    `import { runInThisContext } from 'node:vm';\nrunInThisContext(${payload});`,
    `import { runInThisContext as evaluate } from 'vm';\nconst alias = evaluate; alias(${payload});`,
    `import { runInThisContext as evaluate } from 'node:vm';\nconst alias = evaluate; alias.call(process, ${payload});`,
    `import { runInNewContext } from 'node:vm';\nrunInNewContext(${payload}, { process });`,
    `import { compileFunction } from 'node:vm';\ncompileFunction(${payload})();`,
    `import { Script as Program } from 'node:vm';\nnew Program(${payload}).runInThisContext();`,
    `import vm from 'node:vm';\nconst program = new vm.Script(${payload}); program.runInThisContext();`,
    `import * as api from 'node:vm';\napi.runInThisContext(${payload});`,
    `import api from 'vm';\napi['run' + 'InThisContext'](${payload});`,
    `import api from 'node:vm';\nconst { runInThisContext: evaluate } = api; evaluate(${payload});`,
    `import { evaluate } from './vm-bridge.mjs';\nevaluate(${payload});`,
    `import { wrapped } from './vm-wrapper.mjs';\nwrapped(${payload});`,
    `const api = await import('node:vm');\napi.runInThisContext(${payload});`,
    `process.getBuiltinModule('vm').runInThisContext(${payload});`,
    `globalThis.process.getBuiltinModule('node:vm').compileFunction(${payload})();`,
    `import { getBuiltinModule as builtin } from 'node:process';\nbuiltin('vm').runInThisContext(${payload});`,
    "import './vm-ambient.cjs';",
  ]) {
    write(workspace, 'vm-bridge.mjs', "export { runInThisContext as evaluate } from 'node:vm';\n");
    write(workspace, 'vm-wrapper.mjs', "import { runInThisContext as evaluate } from 'node:vm';\nexport function wrapped(source) { return evaluate(source); }\n");
    write(workspace, 'vm-ambient.cjs', `const api = require('vm');\napi.runInThisContext(${payload});\n`);
    write(workspace, 'cases.test.mjs', baseline + source + '\n');
    commit(workspace, 'VM evaluator source');
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, source + direct.stdout + direct.stderr);
    assert.match(direct.stdout + direct.stderr, /VM identity failure/);
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'cases.test.mjs', extra.length > 0, true, source);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-53ccee58
test("targeted constructor evaluator identity refuses actual hidden failures and unknown keys", (t) => {
  const workspace = initRepo(t, 'gdd-constructor-identity-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  const baseline = "import test from 'node:test';\n// verifies: none — baseline exercises no goal behavior and stays unchanged\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Constructor identity', '--outcome', 'no hidden failures', '--success', 'safe refusal', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const payload = JSON.stringify("return import('node:test').then(({test})=>test('hidden failure',()=>{throw Error('constructor identity failure')}))");
  const reflected = [];
  for (const [callable, suffix] of [
    ['function(){}', ''], ['()=>{}', ''], ['async function(){}', ''],
    ['function*(){}', '.next().value'], ['async function*(){}', '.next()'],
  ]) {
    for (const receiver of [callable, `Object.getPrototypeOf(${callable})`]) {
      for (const acquisition of [
        `Reflect.get(${receiver}, 'constructor')`,
        `Reflect['get'](${receiver}, 'con' + 'structor')`,
        `Reflect.get(${receiver}, ['con','structor'].join(''))`,
      ]) reflected.push(`const make = ${acquisition};\nawait make(${payload})()${suffix};`);
    }
    reflected.push(`const fn = ${callable};\nconst proto = Object.getPrototypeOf(fn);\nconst alias = proto;\nconst key = ['constructor'][0];\nconst make = alias[key];\nawait make(${payload})()${suffix};`);
    for (const acquisition of [
      `const get = Reflect.get; const alias = get; const make = alias(${callable}, 'constructor');`,
      `const reflection = Reflect; const make = reflection.get(${callable}, 'constructor');`,
      `const {get: retrieve} = Reflect; const make = retrieve(${callable}, 'constructor');`,
      `const key = ['get'][0]; const make = Reflect[key](${callable}, 'constructor');`,
      `const make = Reflect.get(Reflect.getPrototypeOf(${callable}), 'constructor');`,
    ]) reflected.push(`${acquisition}\nawait make(${payload})()${suffix};`);
  }
  for (const receiver of ['(0, ()=>{})', '(true ? ()=>{} : ()=>{})', '({fn(){}}).fn']) {
    for (const key of ["['con','structor'].join('')", "['constructor'][0]"]) {
      reflected.push(`const make = ${receiver}[${key}];\nawait make(${payload})();`);
      reflected.push(`const receiver = ${receiver}; const alias = receiver; const key = ${key};\nconst make = alias[key];\nawait make(${payload})();`);
    }
  }
  for (const source of [
    ...reflected,
    `const make = (function(){}).constructor;\nawait make(${payload})();`,
    `function named() {}\nconst make = named.constructor;\nawait make(${payload})();`,
    `const fn = () => {};\nconst alias = fn;\nconst make = alias.constructor;\nawait make(${payload})();`,
    `const make = (function(){})['constructor'];\nawait make(${payload})();`,
    `function named() {}\nconst key = 'con' + 'structor';\nconst make = named[key];\nawait make(${payload})();`,
    `const fn = () => {};\nconst alias = fn;\nconst key = ['constructor'][0];\nconst make = alias[key];\nawait make(${payload})();`,
    `const {constructor: make} = function(){};\nawait make(${payload})();`,
  ]) {
    write(workspace, 'cases.test.mjs', baseline + source + '\n');
    commit(workspace, 'constructor source');
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, source + direct.stdout + direct.stderr);
    assert.match(direct.stdout + direct.stderr, /constructor identity failure/);
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'cases.test.mjs', extra.length > 0, true, source);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460
test("targeted constructor guard preserves ordinary metadata and deferred evaluator uses", (t) => {
  const workspace = initRepo(t, 'gdd-constructor-metadata-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, 'cases.test.mjs', "import test from 'node:test';\ntest('baseline', () => {});\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Constructor metadata', '--outcome', 'ordinary sources supported', '--success', 'runs selected tests', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'cases.test.mjs', `import test from 'node:test';
const object = {};
const name = object.constructor.name;
const same = object.constructor === Object;
const computedName = object['constructor'].name;
const kind = 'a';
const value = {a:1,b:2}[kind];
const grouped = ({a:1,b:2})[kind];
const sorted = [2,1].sort((a,b)=>a-b)[0];
const labels = [];
for (const key of ['constructor']) labels.push(key);
const reflectedName = Reflect.get(object, 'constructor').name;
const reflectedSame = Reflect['get'](object, 'constructor') === Object;
const reflectedLength = Reflect.get(()=>{}, 'length');
function local(globalThis, process) { return globalThis + process; }
test('selected', () => {
  const make = (function(){}).constructor;
  if (make('return 2')() !== 2 || name !== 'Object' || computedName !== name || !same || value !== 1 || grouped !== 1 || sorted !== 1 || labels[0] !== 'constructor' || reflectedName !== name || !reflectedSame || reflectedLength !== 0 || local(1, 2) !== 3) throw Error('metadata failure');
});
`);
  commit(workspace, 'ordinary metadata');
  const actual = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(actual.status, 0, JSON.stringify(actual.body));
  assert.equal(actual.body.passed, true);
  assert.deepEqual(actual.body.tests.map(row => row.title), ['selected']);
});

// verifies: B-08bf4e79, B-b2f81460, B-53ccee58
test("targeted origin classification refuses descriptor and unresolved receiver acquisitions", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-descriptor-origin-');
  assert.equal(run(workspace, ['init']).status, 0);
  const baseline = "import test from 'node:test';\n// verifies: none — Baseline exercises no goal behavior and stays unchanged\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'descriptor origin baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Descriptor origin', '--outcome', 'no hidden source evaluator failures', '--success', 'unsafe retrieval refuses before evidence', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const payload = JSON.stringify("return import('node:test').then(({test})=>test('hidden origin failure',()=>{throw Error('descriptor origin failure')}))");
  const sources = [
    "const make = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(()=>{}), 'constructor').value;",
    "const make = Object['getOwnPropertyDescriptor'](Object.getPrototypeOf(()=>{}), 'constructor').value;",
    "const reflection = Object; const alias = reflection; const make = alias.getOwnPropertyDescriptor(Object.getPrototypeOf(()=>{}), 'constructor').value;",
    "const retrieve = Object.getOwnPropertyDescriptor; const alias = retrieve; const make = alias(Object.getPrototypeOf(()=>{}), 'constructor').value;",
    "const {getOwnPropertyDescriptor: retrieve} = Object; const make = retrieve(Object.getPrototypeOf(()=>{}), 'constructor').value;",
    "const descriptors = Object.getOwnPropertyDescriptors(Object.getPrototypeOf(()=>{})); const key = ['con', 'structor'].join(''); const make = descriptors[key].value;",
    "const receiver = Object.getOwnPropertyDescriptor({get value(){}}, 'value').get; const key = ['con', 'structor'].join(''); const make = receiver[key];",
    "function obtain() { return ()=>{}; } const receiver = obtain(); const key = ['con', 'structor'].join(''); const make = receiver[key];",
    "const raw = ()=>{}; const receiver = raw.bind(null); const key = ['con', 'structor'].join(''); const make = receiver[key];",
    "const receiver = Object.assign(()=>{}, {}); const key = ['con', 'structor'].join(''); const make = receiver[key];",
  ];
  for (const acquisition of sources) {
    const source = acquisition + `\nawait make(${payload})();\n`;
    write(workspace, 'cases.test.mjs', baseline + source);
    commit(workspace, 'origin acquisition');
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, source + direct.stdout + direct.stderr);
    assert.match(direct.stdout + direct.stderr, /descriptor origin failure/);
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'cases.test.mjs', extra.length > 0, true, source);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
        assert.equal(readFileSync(graphPath, 'utf8'), before);
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-53ccee58
test("targeted origins separate dependency evaluation from imported invocation identities", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-demand-identity-');
  assert.equal(run(workspace, ['init']).status, 0);
  const baseline = "import test from 'node:test';\n// verifies: none — unchanged baseline exercises no goal behavior\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace('{files}', '--test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  commit(workspace, 'binding identity baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Invocation identities', '--outcome', 'invoked origins refuse while deferred data stays supported', '--success', 'bindings preserve invocation phase', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const payload = JSON.stringify("return import('node:test').then(({test})=>test('hidden demand failure',()=>{throw Error('demand identity failure')}))");
  write(workspace, 'origin.mjs', `function retrieve() { const receiver = (0, ()=>{}); const key = ['con','structor'].join(''); return receiver[key]; }
const helper = () => retrieve();
export { helper as renamed };
export default function entry() { return helper(); }
export function unused(receiver, key) { return receiver[key]; }
`);
  write(workspace, 'bridge.mjs', "export { renamed as invoke, default as entry } from './origin.mjs';\n");
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  for (const invocation of [
    "import invoke from './origin.mjs'; const make = invoke();",
    "import {renamed as invoke} from './origin.mjs'; const alias = invoke; const make = alias();",
    "import {invoke as renamed} from './bridge.mjs'; const make = renamed();",
    "import {entry as renamed} from './bridge.mjs'; const make = renamed();",
    "import * as api from './origin.mjs'; const make = api.renamed();",
    "import * as api from './bridge.mjs'; const make = api['invoke']();",
    "import {renamed as invoke} from './origin.mjs'; function unknown(callback) { return callback(); } const make = unknown(invoke);",
  ]) {
    write(workspace, 'cases.test.mjs', baseline + invocation.replaceAll('; ', ';\n').replace('} const make', '}\nconst make') + `\nawait make(${payload})();\n`);
    commit(workspace, 'invoked binding');
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, invocation + direct.stdout + direct.stderr);
    assert.match(direct.stdout + direct.stderr, /demand identity failure/);
    const runIdsBefore = testRunIds(workspace);
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'cases.test.mjs', extra.length > 0, true, invocation);
      if (extra.length) {
        assert.deepEqual(testRunIds(workspace), runIdsBefore);
      }
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460
test("targeted ordinary data retrieval retains actual passing evidence", (t) => {
  const workspace = initRepo(t, 'gdd-targeted-ordinary-retrieval-');
  assert.equal(run(workspace, ['init']).status, 0);
  const baseline = "import test from 'node:test';\n// verifies: none — unchanged baseline exercises no goal behavior\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  write(workspace, 'origin.mjs', "export default function entry() { return 1; }\nexport function unused(receiver, key) { return receiver[key]; }\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace('{files}', '--test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  commit(workspace, 'ordinary retrieval baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Ordinary retrieval', '--outcome', 'ordinary data retains actual pass', '--success', 'selected test executes', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'cases.test.mjs', baseline + `import entry, {unused} from './origin.mjs';
const descriptor = Object.getOwnPropertyDescriptor({count: 3}, 'count').value;
const writable = Object['getOwnPropertyDescriptor']({count: 3}, 'count').writable;
const table = {a:1,b:2}; const key = 'a'; const value = table[key];
test('ordinary selected', () => { if (descriptor !== 3 || !writable || value !== 1 || typeof entry !== 'function' || typeof unused !== 'function') throw Error('ordinary origin failure'); });
`);
  commit(workspace, 'ordinary deferred bindings');
  const ordinary = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(ordinary.status, 0, JSON.stringify(ordinary.body));
  assert.equal(ordinary.body.passed, true);
  assert.deepEqual(ordinary.body.tests.map(site => site.title), ['ordinary selected']);
});

// verifies: B-08bf4e79, B-b2f81460
test('targeted summaries pair demanded argument return and callback origins with live selected PASS', (t) => {
  const workspace = initRepo(t, 'gdd-targeted-summary-origins-');
  assert.equal(run(workspace, ['init']).status, 0);
  const baseline = "import test from 'node:test';\n// verifies: none — unchanged baseline exercises no goal behavior\ntest('baseline', () => {});\n";
  write(workspace, 'cases.test.mjs', baseline);
  write(workspace, 'origin.mjs', `export default function read({items}, suffix='!') { return items[0] + suffix; }
export function invoke(callback, ...items) { return callback(...items); }
export function capture(value) { return () => value; }
`);
  write(workspace, 'bridge.mjs', "export {default, invoke, capture} from './origin.mjs';\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand.replace('{files}', '--test-name-pattern={names} {files}'), '--results', 'node']).status, 0);
  commit(workspace, 'summary origins baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Summary origins', '--outcome', 'closed demanded summaries preserve selected execution', '--success', 'ordinary selected pass and capability substitution refusal', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const ordinary = `import read, {invoke, capture} from './bridge.mjs';
const text = read({items:['ok']});
const item = invoke((value) => value, {count:3});
const returned = capture(item)();
const descriptor = Object.getOwnPropertyDescriptor(returned, 'count').value;
const captureText = /^(o)(k)!$/.exec(text)[1];
// verifies: none — selected execution proves ordinary demanded summary origins, B-53ccee58
test('summary selected', () => { if (text !== 'ok!' || descriptor !== 3 || captureText !== 'o') throw Error('ordinary summary failed'); });
`;
  write(workspace, 'cases.test.mjs', baseline + ordinary);
  commit(workspace, 'ordinary selected summary');
  const live = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(live.status, 0, JSON.stringify(live.body));
  assert.equal(live.body.passed, true);
  assert.deepEqual(live.body.tests.map(row => row.title), ['summary selected']);
  const payload = JSON.stringify("return import('node:test').then(({test})=>test('hidden summary failure',()=>{throw Error('summary origin failure')}))");
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  for (const source of [
    "const value = invoke((value) => value, ()=>{}); const make = capture(value)()['constructor'];",
    "const value = invoke((value) => value, {get item(){return ()=>{};}}); const make = capture(value)().item['constructor'];",
    "function obtain({value=()=>{}}={}){return value;} const value = obtain(); const make = capture(value)()['constructor'];",
  ]) {
    write(workspace, 'cases.test.mjs', baseline + "import {invoke, capture} from './bridge.mjs';\n" + source + `\nawait make(${payload})();\n`);
    commit(workspace, 'capability substitution in demanded summary');
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], { cwd: workspace, encoding: 'utf8', env });
    assert.equal(direct.status, 1, source + direct.stdout + direct.stderr);
    assert.match(direct.stdout + direct.stderr, /summary origin failure/);
    const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
    const before = readFileSync(graphPath, 'utf8');
    const runsPath = join(workspace, '.gdd/test-runs');
    const runsBefore = readdirSync(runsPath).sort();
    for (const extra of [['--dry-run'], []]) {
      const result = run(workspace, ['test', 'run', '--goal', goal, ...extra]);
      assertRunsWhole(result, 'cases.test.mjs', extra.length > 0, true, source);
      if (extra.length) {
        assert.equal(readFileSync(graphPath, 'utf8'), before);
        assert.deepEqual(readdirSync(runsPath).sort(), runsBefore);
      }
    }
  }
});

// verifies: B-08bf4e79
test('registration metadata contracts keep builtin slots and refuse coercion evaluator and loader effects', () => {
  for (const spelling of ['module', 'node:module']) {
    const source = `import * as api from '${spelling}';\nimport vm from 'node:vm';\nconst known = api.isBuiltin('node:path');\nconst context = vm.createContext({});\nconst yes = vm.isContext(context);\nnew vm.Script('throw Error("compile only")');\nprocess.getBuiltinModule('path').basename('/a');`;
    const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  }
  for (const source of [
    "process.getBuiltinModule('module').createRequire('file:///a')('node:test');",
    "process.getBuiltinModule('vm').runInThisContext('1');",
    "process.getBuiltinModule('not-a-builtin')();",
    "process.getBuiltinModule({toString(){return 'path';}});",
    "import vm from 'node:vm';\nnew vm.Script({toString(){return '1';}});",
    "import vm from 'node:vm';\nnew vm.Script('1', {get filename(){return 'a';}});",
    "import vm from 'node:vm';\nvm.createContext({}, {get name(){return 'a';}});",
    "import vm from 'node:vm';\nconst compiled = new vm.Script('1');\ncompiled.runInThisContext();",
    "import vm from 'node:vm';\nvm.unrecognized();",
  ]) assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs').ok, false, source);
});

// verifies: B-08bf4e79
test('registration normal completion preserves hook ports optional options and own-key route guards', () => {
  const forms = [
    "import { before } from 'node:test';\nimport { createServer } from 'node:http';\nlet base;\nbefore(async()=>{const server=createServer(()=>{}); await new Promise(resolve=>server.listen(0,resolve)); base=`http://localhost:${server.address().port}`;});",
    "import test from 'node:test';\nconst error = undefined;\ntest('leaf',{skip:error?.code==='ENOENT'},()=>{unknown();});",
    "import { createServer } from 'node:http';\nconst routes={'/a':()=>{}};\ncreateServer(request=>{const prefix=Object.keys(routes).find(key=>request.url===key);if(!prefix)return;routes[prefix]();});",
    "import { createServer } from 'node:http';\nconst seen=[];\ncreateServer(request=>{seen.push(request.headers.authorization??null);});",
  ];
  for (const source of forms) {
    const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  }
  for (const source of [
    "const routes={'/a':()=>{}};\nconst key=process.env.ROUTE;\nroutes[key]();",
    "import test from 'node:test';\ntest('leaf',{get skip(){unknown();return true;}},()=>{});",
    "import { before } from 'node:test';\nbefore(()=>{unknown();});",
    "const object={toString(){unknown();return 'x';}};\nconst result=`${object}`;",
  ]) assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs').ok, false, source);
  const source = "function maybe(){if(process.env.FAIL)throw Error('fail');return 12;}\nfunction action(){}\nconst text=`port:${maybe()}`;\naction(text);";
  const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs');
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.invocations.some(row=>row.identity.includes(':action@')), 'possible normal call remains live');
});

// verifies: B-08bf4e79
test('registration CRC scalar summary computes real data and keeps final iteration and escaped storage effects', () => {
  const crc = 'const table=new Uint32Array(256);\nfor(let index=0;index<256;index+=1){let crc=index;for(let bit=0;bit<8;bit+=1)crc=(crc&1)?(0xedb88320^(crc>>>1)):(crc>>>1);table[index]=crc>>>0;}';
  const source = crc + '\nfunction wrong(){}\nif(table[255]!==755167117) wrong();';
  const actual = spawnSync(process.execPath, ['--input-type=module','-e',crc+'\nconsole.log(table[255]);'], {encoding:'utf8'});
  assert.equal(actual.status, 0, actual.stderr); assert.equal(actual.stdout.trim(), '755167117');
  const result = analyzeRegistrationDemands(new Map([['entry.mjs',source]]), 'entry.mjs');
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.invocations.length,0); assert.equal(result.resources.scalarSummaries,1); assert.ok(result.resources.steps<100);
  for (const body of [
    'if(i===255)action();',
    'if(i===255)callback();',
    'if(i===255)unknown();',
    'if(i===255)table[i]={valueOf(){action();return 1;}};',
    'if(i===255)Object.setPrototypeOf(table,{});',
  ]) {
    const source = `function action(){console.log('EFFECT');}\nconst callback=action;\nconst table=new Uint32Array(256);\nfor(let i=0;i<256;i+=1){table[i]=i;${body}}`;
    const result = analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.resources.scalarSummaries,0, body);
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')), body);
    if (['if(i===255)action();', 'if(i===255)callback();', 'if(i===255)table[i]={valueOf(){action();return 1;}};'].includes(body)) {
      const actual = spawnSync(process.execPath, ['--input-type=module','-e',source], {encoding:'utf8'});
      assert.equal(actual.status,0,actual.stderr);
      assert.equal(actual.stdout.trim(),'EFFECT',body);
    }
  }
  for (const escape of ['const alias=table;', 'const holder={table};', 'function receive(array){}\nreceive(table);']) {
    const source=`const table=new Uint32Array(8);\n${escape}\nfor(let i=0;i<8;i+=1)table[i]=i;`;
    assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs').resources.scalarSummaries,0, escape);
  }
  const shadow = 'let value=7;\nfunction wrong(){}\nfor(let i=0;i<2;i+=1){let value=i;value+=1;}\nif(value!==7)wrong();';
  const shadowResult = analyzeRegistrationDemands(new Map([['entry.mjs',shadow]]),'entry.mjs');
  assert.equal(shadowResult.ok,true);assert.equal(shadowResult.invocations.length,0);assert.equal(shadowResult.resources.scalarSummaries,1);
  const lateFailure = 'const table=new Uint32Array(4);\nlet index=0;\nfor(let i=0;i<4;i+=1){table[i]=i;index+=1;if(i===3)table[8]=1;}';
  assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs',lateFailure]]),'entry.mjs').resources.scalarSummaries,0,'out-of-bounds final write excludes transactional summary');
});

// verifies: B-08bf4e79
test('registration parsed body caching replays captured writes callbacks and source contexts', () => {
  const source="let count=0;\nfunction action(){}\nfunction repeat(cb){count+=1;if(count===2)cb();}\nrepeat(action);\nrepeat(action);";
  const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
  assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
  assert.equal(result.invocations.filter(row=>row.identity.includes(':repeat@')).length,2);
  assert.equal(result.invocations.filter(row=>row.identity.includes(':action@')).length,1);
  const changed=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('count===2','count===1')]]),'entry.mjs');
  assert.equal(changed.ok,true);assert.equal(changed.invocations.filter(row=>row.identity.includes(':action@')).length,1);
});

// verifies: B-08bf4e79, B-a3669d30
test('targeted startup identity refuses public dry live and empty scopes before any receipt', (t) => {
  const workspace=initRepo(t,'gdd-targeted-startup-native-');
  assert.equal(run(workspace,['init']).status,0);
  const baseline="import test from 'node:test';\n// verifies: none — Unchanged ordinary baseline\ntest('baseline',()=>{});\n";
  write(workspace,'cases.test.mjs',baseline);
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand.replace('{files}','--test-name-pattern={names} {files}'),'--results','node']).status,0);
  commit(workspace,'baseline');
  const goal=run(workspace,['goal','start','--title','Startup native identity','--outcome','unproved startup cannot hide registration','--success','refuses before receipt','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
  write(workspace,'cases.test.mjs',baseline+'if(Number.MAX_SAFE_INTEGER<0){}\n');
  write(workspace,'preload.mjs',"import test from 'node:test';globalThis.Number={get MAX_SAFE_INTEGER(){test('hidden startup failure',()=>{throw Error('startup identity failure')});return -1;}};\n");
  write(workspace,'wrapper.mjs',"import {spawnSync} from 'node:child_process';const r=spawnSync(process.execPath,['--test','--import=./preload.mjs',...process.argv.slice(2)],{stdio:'inherit'});process.exit(r.status);\n");
  commit(workspace,'startup native getter');
  const env={...process.env};delete env.NODE_TEST_CONTEXT;delete env.NODE_TEST_WORKER_ID;
  for(const command of [
    `${process.execPath} --test --import=./preload.mjs --test-reporter=tap {files}`,
    `${process.execPath} wrapper.mjs {files}`,
  ]) {
    const actual=command.includes('wrapper')?spawnSync(process.execPath,['wrapper.mjs','cases.test.mjs'],{cwd:workspace,encoding:'utf8',env}):spawnSync(process.execPath,['--test','--import=./preload.mjs','cases.test.mjs'],{cwd:workspace,encoding:'utf8',env});
    assert.equal(actual.status,1,actual.stdout+actual.stderr);assert.match(actual.stdout,/startup identity failure/);
    assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',command,'--results','tap']).status,0);
    const graph=join(workspace,'.gdd/goals',goal,'graph.json'),before=readFileSync(graph,'utf8');
    for(const flags of [['--dry-run'],[]]) {
      const result=run(workspace,['test','run','--goal',goal,...flags]);
      assert.equal(result.status,1,JSON.stringify(result.body));assert.equal(result.body.code,'test_selection_unavailable');
      assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);assert.equal(readFileSync(graph,'utf8'),before);
    }
  }
  write(workspace,'cases.test.mjs',baseline);
  write(workspace,'preload.mjs',"import test from 'node:test';test('unconditional startup failure',()=>{throw Error('startup identity failure');});\n");
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',`${process.execPath} --test --import=./preload.mjs {files}`,'--results','tap']).status,0);
  const unconditional=spawnSync(process.execPath,['--test','--import=./preload.mjs','cases.test.mjs'],{cwd:workspace,encoding:'utf8',env});
  assert.equal(unconditional.status,1);assert.match(unconditional.stdout,/startup identity failure/);
  const unchangedGraph=join(workspace,'.gdd/goals',goal,'graph.json'),unchanged=readFileSync(unchangedGraph,'utf8');
  for(const flags of [['--dry-run'],[]]) {
    const result=run(workspace,['test','run','--goal',goal,...flags]);assert.equal(result.body.code,'test_selection_unavailable');
    assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);assert.equal(readFileSync(unchangedGraph,'utf8'),unchanged);
  }
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',`${process.execPath} --test --unrecognized-startup {files}`,'--results','tap']).status,0);
  const graph=join(workspace,'.gdd/goals',goal,'graph.json'),before=readFileSync(graph,'utf8');
  rmSync(join(workspace,'cases.test.mjs'));commit(workspace,'empty source scope');
  for(const flags of [['--dry-run'],[]]) {
    const result=run(workspace,['test','run','--goal',goal,...flags]);assert.equal(result.body.code,'test_selection_unavailable');
    assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);assert.equal(readFileSync(graph,'utf8'),before);
  }
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--remove']).status,0);
  for(const flags of [['--dry-run'],[]]) {
    const result=run(workspace,['test','run','--goal',goal,...flags]);assert.equal(result.body.code,'test_selection_unavailable');
    assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);assert.equal(readFileSync(graph,'utf8'),before);
  }
  write(workspace,'cases.test.mjs',baseline);commit(workspace,'ordinary baseline restored');
  assert.equal(configure(workspace,['--pattern','**/*.test.mjs','--command',nodeReporterCommand.replace('{files}','--test-name-pattern={names} {files}'),'--results','node']).status,0);
  const empty=run(workspace,['test','run','--goal',goal,'--dry-run']);assert.equal(empty.status,0,JSON.stringify(empty.body));assert.deepEqual(empty.body.tests,[]);
  write(workspace,'cases.test.mjs',baseline+"// verifies: none — New ordinary positive control\ntest('new ordinary',()=>{});\n");commit(workspace,'ordinary new registration');
  const dry=run(workspace,['test','run','--goal',goal,'--dry-run']);assert.equal(dry.status,0,JSON.stringify(dry.body));assert.deepEqual(dry.body.tests.map(row=>row.title),['new ordinary']);
  const live=run(workspace,['test','run','--goal',goal]);assert.equal(live.status,0,JSON.stringify(live.body));assert.equal(live.body.passed,true);
});

// verifies: B-08bf4e79, B-a3669d30, B-0a5a789e
test('targeted filtered JSON Markdown and absent sources authenticate startup at selection', (t) => {
  for(const extension of ['json','md','empty']) {
    const workspace=initRepo(t,'gdd-filtered-startup-');
    assert.equal(run(workspace,['init']).status,0);
    if(extension!=='empty')write(workspace,'fixtures/data.'+extension,extension==='json'?'{}':'fixture data');
    write(workspace,'preload.mjs',"import test from 'node:test';test('hidden filtered startup failure',()=>{throw Error('filtered startup failure');});\n");
    write(workspace,'wrapper.mjs',"import {spawnSync} from 'node:child_process';const r=spawnSync(process.execPath,['--test','--import=./preload.mjs',...process.argv.slice(2)],{stdio:'inherit'});process.exit(r.status);\n");
    commit(workspace,'filtered baseline');
    const goal=run(workspace,['goal','start','--title','Filtered startup','--outcome','Authenticate filtered scope','--success','Refuse before mutation','--legacy-source','fixture','--approved-by','Test Approver']).body.goal_id;
    const pattern='fixtures/*.'+(extension==='empty'?'json':extension);
    for(const command of [process.execPath+' --test --import=./preload.mjs {files}',process.execPath+' wrapper.mjs {files}',process.execPath+' --test --unknown-startup {files}',null]) {
      assert.equal(configure(workspace,command?['--pattern',pattern,'--command',command,'--results','tap']:['--pattern',pattern,'--remove']).status,0);
      const graph=join(workspace,'.gdd/goals',goal,'graph.json'),before=readFileSync(graph,'utf8');
      for(const flags of [['--dry-run'],[]]) {
        const result=run(workspace,['test','run','--goal',goal,...flags]);
        assert.equal(result.status,1,JSON.stringify(result.body));assert.equal(result.body.code,'test_selection_unavailable');
        assert.equal(existsSync(join(workspace,'.gdd/test-runs')),false);assert.equal(readFileSync(graph,'utf8'),before);
      }
    }
    assert.equal(configure(workspace,['--pattern',pattern,'--command',nodeReporterCommand,'--results','node']).status,0);
    const dry=run(workspace,['test','run','--goal',goal,'--dry-run']);assert.equal(dry.status,0,JSON.stringify(dry.body));assert.deepEqual(dry.body.tests,[]);
    const live=run(workspace,['test','run','--goal',goal]);assert.equal(live.status,0,JSON.stringify(live.body));assert.equal(live.body.passed,true);
  }
});

function canonicalScratchSnapshot(root) {
  return readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry =>
    [entry.name, entry.isDirectory() ? canonicalScratchSnapshot(join(root, entry.name)) : readFileSync(join(root, entry.name)).toString('hex')]);
}

function testrunsCase2(form, t) {
    const workspace = initRepo(t, 'gdd-scratch-boundary-');
    write(workspace, 'src/boundary.test.mjs', `import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
${canonicalScratchSnapshot.toString()}
test('scratch boundary snapshot', async (context) => {
  writeFileSync('executed', 'must not execute');
  const before = canonicalScratchSnapshot('.gdd');
  await context.test('live child', () => {});
  console.log('live-output-' + 'x'.repeat(65536));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(canonicalScratchSnapshot('.gdd'), before);
});
`);
    commit(workspace, 'scratch boundary fixture');
    assert.equal(configure(workspace, ['--pattern', 'src', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
    write(workspace, '.gdd/sentinel', 'canonical sentinel');
    const outside = fixtureDir('gdd-scratch-root-');
    t.after(() => rmSync(outside, { recursive: true, force: true }));
    let temporary = join(outside, 'root');
    const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
    if (form === 'canonical') temporary = join(workspace, '.gdd');
    if (form === 'canonical-symlink') symlinkSync(join(workspace, '.gdd'), temporary, dirLink);
    if (form === 'canonical-child') {
      temporary = join(workspace, '.gdd', 'temporary');
      mkdirSync(temporary);
    }
    if (form === 'canonical-state-symlink') {
      renameSync(join(workspace, '.gdd'), join(outside, 'state'));
      symlinkSync(join(outside, 'state'), join(workspace, '.gdd'), dirLink);
      symlinkSync(join(outside, 'state'), temporary, dirLink);
    }
    if (form === 'relative') temporary = '.gdd';
    if (form === 'file') writeFileSync(temporary, 'collision sentinel');
    if (form === 'broken-symlink') symlinkSync(join(outside, 'absent'), temporary, dirLink);
    const before = canonicalScratchSnapshot(join(workspace, '.gdd'));
    const outsideBefore = readdirSync(outside);
    for (const flags of [[], ['--dry-run']]) {
      const actual = run(workspace, ['test', 'all', ...flags], { ...tmpEnv(temporary) }, workspace);
      assert.equal(actual.status, 1, JSON.stringify(actual.body));
      assert.equal(actual.body.code, 'invalid_value', JSON.stringify(actual.body));
      assert.deepEqual(canonicalScratchSnapshot(join(workspace, '.gdd')), before);
      assert.deepEqual(readdirSync(outside), outsideBefore);
      assert.equal(existsSync(join(workspace, 'executed')), false);
      assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
      if (form === 'file') assert.equal(readFileSync(temporary, 'utf8'), 'collision sentinel');
    }
  }

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (canonical)", (t) => testrunsCase2("canonical", t));

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (canonical-symlink)", (t) => testrunsCase2("canonical-symlink", t));

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (canonical-child)", (t) => testrunsCase2("canonical-child", t));

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (canonical-state-symlink)", (t) => testrunsCase2("canonical-state-symlink", t));

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (relative)", (t) => testrunsCase2("relative", t));

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (missing)", (t) => testrunsCase2("missing", t));

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (file)", (t) => testrunsCase2("file", t));

// verifies: B-fb64c266, B-a5c2e4cd
test("live reporter scratch refuses unsafe or unresolved roots (broken-symlink)", (t) => testrunsCase2("broken-symlink", t));

// verifies: B-fb64c266, B-406fadd1, B-a5c2e4cd
test('live reporter scratch accepts a physically external symlink root and retains JUnit logs', (t) => {
  const workspace = initRepo(t, 'gdd-scratch-symlink-control-');
  const temporary = fixtureDir("gdd-external-output's-");
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const alias = join(workspace, 'temporary-alias');
  symlinkSync(temporary, alias, process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(temporary, 'sentinel'), 'external sentinel');
  write(workspace, 'src/control.test.mjs', `import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[2], '<testsuite tests="1"><testcase name="external root"/></testsuite>');
console.log('external stdout');
console.error('external stderr');
`);
  commit(workspace, 'external scratch control');
  assert.equal(configure(workspace, ['--pattern', 'src', '--command', 'node {files} {junit}', '--results', 'junit']).status, 0);
  execFileSync('git', ['-C', workspace, 'status', '--porcelain'], { env: { ...process.env, ...tmpEnv(alias) } });
  const before = canonicalScratchSnapshot(temporary);
  const dry = run(workspace, ['test', 'all', '--dry-run'], { ...tmpEnv(alias) });
  assert.equal(dry.status, 0, JSON.stringify(dry.body));
  assert.deepEqual(canonicalScratchSnapshot(temporary), before);
  assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
  const actual = run(workspace, ['test', 'all'], { ...tmpEnv(alias) });
  assert.equal(actual.status, 0, JSON.stringify(actual.body));
  assert.equal(actual.body.passed, true);
  assert.match(actual.body.groups[0].invocations[0].command, /gdd-external-output/);
  assert.equal(actual.body.groups[0].invocations[0].command.includes('temporary-alias'), false);
  assert.deepEqual(canonicalScratchSnapshot(temporary), before);
  assert.deepEqual(readdirSync(join(workspace, '.gdd/test-runs')).sort(), [actual.body.id + '.json', actual.body.id + '.log'].sort());
  const log = readFileSync(join(workspace, actual.body.log), 'utf8');
  assert.match(log, /external stdout/);
  assert.match(log, /external stderr/);
  assert.equal(readRun(workspace, actual.body).groups[0].verdict, 'pass');
});

function testrunsCase3(mode, t) {
    const workspace = initRepo(t, 'gdd-live-snapshot-');
    const temporary = join(workspace, "temporary output's");
    mkdirSync(temporary);
    write(workspace, "src/snapshot's.test.mjs", `import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
function snapshot(root) {
  return readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry =>
    [entry.name, entry.isDirectory() ? snapshot(join(root, entry.name)) : readFileSync(join(root, entry.name)).toString('hex')]);
}
test('canonical snapshot', async (context) => {
  const before = snapshot('.gdd');
  await context.test('live child', () => {});
  console.log('live-output-' + 'x'.repeat(65536));
  console.error('live-stderr');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(snapshot('.gdd'), before);
  if (process.env.SNAPSHOT_JUNIT) writeFileSync(process.argv[2], '<testsuite tests="1"><testcase name="canonical snapshot"/></testsuite>');
});
`);
    commit(workspace, 'snapshot fixture');
    const command = mode === 'node' ? nodeReporterCommand : mode === 'junit'
      ? 'SNAPSHOT_JUNIT=1 node {files} {junit}' : 'node --test --test-reporter=tap {files}';
    assert.equal(configure(workspace, ['--pattern', 'src', '--command', command + '; result=$?; printf live-stderr >&2; exit "$result"', '--results', mode]).status, 0);
    execFileSync('git', ['-C', workspace, 'status', '--porcelain'], { env: { ...process.env, ...tmpEnv(temporary) } });
    const temporaryBefore = readdirSync(temporary);
    const before = readFileSync(testsPath(workspace));
    const dry = run(workspace, ['test', 'all', '--dry-run'], { ...tmpEnv(temporary) });
    assert.equal(dry.status, 0, JSON.stringify(dry.body));
    assert.deepEqual(readdirSync(temporary), temporaryBefore);
    assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
    assert.deepEqual(readFileSync(testsPath(workspace)), before);
    const actual = run(workspace, ['test', 'all'], { ...tmpEnv(temporary) });
    assert.equal(actual.status, 0, JSON.stringify(actual.body));
    assert.equal(actual.body.passed, true);
    assert.deepEqual(readdirSync(temporary), temporaryBefore);
    assert.deepEqual(readdirSync(join(workspace, '.gdd/test-runs')).sort(), [actual.body.id + '.json', actual.body.id + '.log'].sort());
    const log = readFileSync(join(workspace, actual.body.log), 'utf8');
    assert.match(log, /live child/);
    assert.match(log, /live-stderr/);
    assert.equal(readRun(workspace, actual.body).groups[0].verdict, 'pass');
    if (mode === 'junit') assert.match(actual.body.groups[0].invocations[0].command, /temporary output/);
  }

// verifies: B-fb64c266, B-5c6dfed9, B-406fadd1
test("live reporter scratch leaves the complete canonical snapshot unchanged (node)", (t) => testrunsCase3("node", t));

// verifies: B-fb64c266, B-5c6dfed9, B-406fadd1
test("live reporter scratch leaves the complete canonical snapshot unchanged (tap)", (t) => testrunsCase3("tap", t));

// verifies: B-fb64c266, B-5c6dfed9, B-406fadd1
test("live reporter scratch leaves the complete canonical snapshot unchanged (junit)", (t) => testrunsCase3("junit", t));

// verifies: B-fb64c266, B-5c6dfed9, B-406fadd1
test("live reporter scratch leaves the complete canonical snapshot unchanged (exit)", (t) => testrunsCase3("exit", t));

// verifies: B-fb64c266
test('live reporter scratch cleans up failed reports, refusals and execution exceptions', (t) => {
  const workspace = initRepo(t, 'gdd-live-cleanup-');
  const temporary = join(workspace, 'temporary');
  mkdirSync(temporary);
  write(workspace, 'src/a.test.mjs', PASSING_TEST);
  commit(workspace, 'tests');
  assert.equal(configure(workspace, ['--pattern', 'src', '--command', "printf 'unrecognized report\\n'; echo diagnostic >&2; exit 7 # {files}", '--results', 'tap']).status, 0);
  execFileSync('git', ['-C', workspace, 'status', '--porcelain'], { env: { ...process.env, ...tmpEnv(temporary) } });
  const temporaryBefore = readdirSync(temporary);
  const failed = run(workspace, ['test', 'all'], { ...tmpEnv(temporary) });
  assert.equal(failed.status, 1);
  assert.equal(failed.body.groups[0].invocations[0].exit_code, 7);
  assert.equal(failed.body.groups[0].invocations[0].report_validity, 'invalid');
  assert.match(readFileSync(join(workspace, failed.body.log), 'utf8'), /unrecognized report[\s\S]*diagnostic/);
  assert.deepEqual(readdirSync(temporary), temporaryBefore);
  // A directory at the next public log path makes append fail after execution.
  mkdirSync(join(workspace, '.gdd/test-runs', failed.body.id + '-2.log'));
  const thrown = spawnSync(process.execPath, [controller, '--workspace', workspace, '--now', '2026-10-07T00:00:00Z', 'test', 'all'],
    { encoding: 'utf8', env: { ...process.env, ...tmpEnv(temporary) } });
  assert.equal(thrown.status, 2);
  assert.match(thrown.stderr, /EISDIR/);
  assert.deepEqual(readdirSync(temporary), temporaryBefore);
  assert.equal(existsSync(join(workspace, '.gdd/test-runs', failed.body.id + '-2.json')), false);
  write(workspace, '.gdd/test-paths.json', 'not JSON');
  const refused = run(workspace, ['test', 'all'], { ...tmpEnv(temporary) });
  assert.equal(refused.body.code, 'test_paths_invalid');
  assert.deepEqual(readdirSync(temporary), temporaryBefore);
});

// verifies: B-a3669d30, B-b2f81460, B-fb64c266
test('live reporter scratch cleans up an execution-time targeted refusal', (t) => {
  const workspace = initRepo(t, 'gdd-live-refusal-');
  const temporary = join(workspace, 'temporary');
  mkdirSync(temporary);
  write(workspace, 'src/a.test.mjs', PASSING_TEST);
  commit(workspace, 'test');
  assert.equal(configure(workspace, ['--pattern', 'src', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  const runner = new URL('../lib/testruns.mjs', import.meta.url).href;
  const script = `import fs from 'node:fs';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
const allocate = fs.mkdtempSync;
let allocated;
fs.mkdtempSync = (...args) => {
  const path = allocate(...args);
  if (String(args[0]).includes('gdd-test-output-')) {
    allocated = path;
    fs.appendFileSync(${JSON.stringify(testsPath(workspace))}, '\\n');
  }
  return path;
};
syncBuiltinESMExports();
const { runAllTests, testRegistrationsIn } = await import(${JSON.stringify(runner)});
const selection = { tests: testRegistrationsIn(${JSON.stringify(workspace)}, ['src/a.test.mjs']).registrations };
assert.throws(() => runAllTests(${JSON.stringify(workspace)}, ${JSON.stringify(processRoot)},
  { selection, now: '2026-10-07T00:00:00Z' }), { code: 'test_selection_unavailable' });
assert.ok(allocated);
assert.equal(fs.existsSync(allocated), false);
assert.deepEqual(fs.readdirSync(${JSON.stringify(join(workspace, '.gdd/test-runs'))}), []);
console.log('execution-time refusal cleaned');`;
  const env = { ...process.env, ...tmpEnv(temporary) };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /execution-time refusal cleaned/);
});

for (const native of [false, true]) {
// verifies: B-48bb2bf9, B-64c869dd, B-b7618055
test(`coarse closure recovers existing required goals with authenticated current passes (${native ? 'native' : 'file-aware'})`, (t) => {
  const workspace = initRepo(t, 'gdd-coarse-close-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Fixture operation fails.', '--defect', 'Fixture fails']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'stranded closure', '--outcome', 'configured tests allow closure', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Test gate regression fixture']).body.goal_id;
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Fixture criterion checked']).status, 0);
  write(workspace, 'cases.test.ts', "import { test } from 'vitest';\ntest('case', () => {});\n");
  write(workspace, 'runner.cjs', '// governs: none\nprocess.exit(Number(process.env.FIXTURE_EXIT || 0));\n');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', ...(native ? ['--coarse-command', 'node runner.cjs'] : ['--command', 'node runner.cjs {files}']), '--results', 'exit']).status, 0);
  commit(workspace, 'configured unsupported suite');
  const close = () => run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json']);
  const execute = (env = {}) => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], env);
  // The independent certification predicate is still enforced before the test gate.
  assert.equal(close().body.code, 'completion_not_satisfied');
  assert.equal(execute().body.passed, true);
  const uncertified = close();
  assert.equal(uncertified.body.code, 'completion_not_satisfied');
  assert.ok(uncertified.body.details.failing.some(check => check.id === 'certification_required'));
  // Ordinary test evidence and an unbound whole-suite pass cannot stand in for
  // a controller-authenticated goal run, even when certification is present.
  const preliminaryGraph = JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json')));
  const preliminaryEvidence = preliminaryGraph.nodes.find(node => node.attributes?.kind === 'test_run');
  assert.equal(run(workspace, ['evidence', 'inadmissible', '--goal', goal, '--node', preliminaryEvidence.id, '--reason', 'Exercise the missing-run gate']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture independently checked']).status, 0);
  assert.equal(close().body.code, 'targeted_run_missing');
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'test', '--summary', 'An ordinary test claim is not an execution receipt']).status, 0);
  assert.equal(run(workspace, ['test', 'all']).body.passed, true);
  assert.equal(close().body.code, 'targeted_run_missing');
  assert.equal(run(workspace, ['test', 'run', '--goal', goal]).body.code, 'test_selection_unavailable');
  const passed = execute();
  assert.equal(passed.body.passed, true, JSON.stringify(passed.body));
  assert.equal(close().body.ok, true, JSON.stringify(close().body));
  const path = join(workspace, passed.body.path);
  const original = readFileSync(path, 'utf8');
  for (const bytes of ['unknown', JSON.stringify({schema_version: '99.0'}), JSON.stringify({...logicalRecord(original), goal: 'GOAL-2026-10-other'})]) {
    writeFileSync(path, bytes);
    assert.equal(close().body.code, 'test_run_unreadable');
  }
  rmSync(path);
  assert.equal(close().body.ok, true, 'mirrored clean run authenticates from shared store when local file is absent');
  const sharedPath = sharedTestRunPath(workspace, passed.body.id);
  rmSync(sharedPath, { force: true });
  const missingClose = close();
  assert.equal(missingClose.body.code, 'missing_from_checkout');
  assert.deepEqual(missingClose.body.details.run_ids, [passed.body.id]);
  writeFileSync(path, original);
  assert.equal(close().body.ok, true);
  const graphPath = join(workspace, '.gdd/goals', goal, 'graph.json');
  const graphBytes = readFileSync(graphPath, 'utf8');
  for (const replacement of [
    { mode: 'unknown' }, { mode: 'targeted' },
    { fingerprint: 'sha256:' + '0'.repeat(64) },
    { verdict: 'fail' }, { dirty: true }, { run_id: 'unknown' },
  ]) {
    const graph = JSON.parse(graphBytes);
    Object.assign(graph.nodes.findLast(node => node.attributes?.kind === 'test_run').attributes, replacement);
    writeFileSync(graphPath, JSON.stringify(graph));
    assert.equal(close().body.code, 'test_run_unreadable');
  }
  writeFileSync(graphPath, graphBytes);
  // The record remains schema-valid, but no longer matches its execution receipt.
  const altered = logicalRecord(original);
  altered.duration_ms += 1;
  writeFileSync(path, JSON.stringify(altered));
  assert.equal(parseTestRunRecord(altered, processRoot).status, 'available');
  assert.equal(close().body.code, 'test_run_unreadable');
  writeFileSync(path, original);
  write(workspace, 'dirty.txt', 'product edit');
  assert.equal(close().body.code, 'targeted_run_stale');
  assert.equal(execute().body.passed, true);
  rmSync(join(workspace, 'dirty.txt'));
  assert.equal(close().body.code, 'targeted_run_stale', 'cleaning the checkout cannot clean an already dirty run');
  const failed = execute({ FIXTURE_EXIT: '7' });
  assert.equal(failed.body.passed, false);
  assert.equal(close().body.code, 'targeted_run_failed');
  const failedPath = join(workspace, failed.body.path);
  const edited = logicalRecord(readFileSync(failedPath, 'utf8'));
  edited.groups[0].verdict = 'pass';
  writeFileSync(failedPath, JSON.stringify(edited));
  assert.equal(close().body.code, 'test_run_unreadable');
  assert.equal(execute().body.passed, true);
  assert.equal(close().body.ok, true);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', ...(native ? ['--coarse-command', 'node runner.cjs --changed'] : ['--command', 'node runner.cjs --changed {files}']), '--results', 'exit']).status, 0);
  assert.equal(close().body.code, 'targeted_run_stale');
  commit(workspace, 'change configured command');
  assert.equal(close().body.code, 'targeted_run_stale');
  assert.equal(execute().body.passed, true);
  assert.equal(close().body.ok, true);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', ...(native ? ['--coarse-command', 'node runner.cjs'] : ['--command', 'node runner.cjs {files}']), '--results', 'tap']).status, 0);
  commit(workspace, 'require a report');
  const malformed = execute();
  assert.equal(malformed.body.passed, false);
  assert.equal(malformed.body.groups[0].completion, 'unreadable');
  assert.equal(close().body.code, 'targeted_run_failed', 'a zero exit with a missing report cannot reuse an older pass');
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', ...(native ? ['--coarse-command', 'node runner.cjs'] : ['--command', 'node runner.cjs {files}']), '--results', 'exit']).status, 0);
  commit(workspace, 'restore exit runner');
  assert.equal(execute().body.passed, true);
  const criterionEvidence = preliminaryGraph.nodes.find(node => node.attributes?.subject_id === 'SC-0001' && node.type === 'evidence');
  assert.equal(run(workspace, ['evidence', 'inadmissible', '--goal', goal, '--node', criterionEvidence.id, '--reason', 'Exercise the criterion gate after a passing coarse run']).status, 0);
  const unverifiedCriterion = close();
  assert.equal(unverifiedCriterion.body.code, 'completion_not_satisfied');
  assert.ok(unverifiedCriterion.body.details.failing.some(check => check.id === 'criterion_evidence'));
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Fixture criterion rechecked']).status, 0);
  assert.equal(close().body.ok, true);
  write(workspace, 'additional.test.ts', "import { test } from 'vitest';\ntest('additional', () => {});\n");
  commit(workspace, 'change suite');
  // Close refuses a certification whose head product code has since left
  // (certification_head_mismatch), so the new suite file is certified again.
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture certified at the closing head']).status, 0);
  assert.equal(close().body.code, 'targeted_run_stale');
  assert.equal(execute().body.passed, true);
  const closed = run(workspace, ['goal', 'close', '--goal', goal, '--json']);
  assert.equal(closed.body.ok, true, JSON.stringify(closed.body));
});

}

// verifies: B-a5f20cf6, B-48bb2bf9, B-64c869dd, B-b7618055
test('failed native workspace follow-up combines fresh failures and authenticated unaffected passes', (t) => {
  const workspace = initRepo(t, 'gdd-native-rerun-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Native rerun fixture fails.', '--defect', 'Fixture fails']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'native reruns', '--outcome', 'combined tests permit closure', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Test rerun regression fixture']).body.goal_id;
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  for (const name of ['bad', 'good']) {
    write(workspace, `packages/${name}/case.test.ts`, "import { test } from 'vitest'; test('case', () => {});\n");
    assert.equal(configure(workspace, ['--pattern', `packages/${name}`, '--coarse-command', `node runner.cjs ${name}`, '--results', 'exit']).status, 0);
  }
  write(workspace, 'runner.cjs', `// governs: none
const fs = require('node:fs');
// governs: none
const runs = fs.readdirSync('.gdd/test-runs').filter(p => p.endsWith('.json'));
// governs: none
process.exit(process.argv[2] === 'bad' && runs.length === 0 ? 1 : 0);\n`);
  commit(workspace, 'configured workspaces');
  const execute = () => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  const failed = execute();
  assert.equal(failed.body.passed, false);
  const combined = execute();
  assert.equal(combined.body.passed, true, JSON.stringify(combined.body));
  assert.equal(combined.body.groups[0].invocations[0].reused_from, undefined);
  assert.equal(combined.body.groups[1].invocations[0].reused_from.run_id, failed.body.id);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Criterion checked']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture independently checked']).status, 0);
  const close = () => run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json']);
  assert.equal(close().body.ok, true, JSON.stringify(close().body));
  const originalPath = join(workspace, failed.body.path);
  const original = readFileSync(originalPath, 'utf8');
  const tampered = logicalRecord(original);
  tampered.duration_ms += 1;
  writeFileSync(originalPath, JSON.stringify(tampered));
  assert.equal(close().body.code, 'test_run_unreadable');
  writeFileSync(originalPath, original);
  write(workspace, 'shared.config', 'changed shared input\n');
  commit(workspace, 'shared change');
  const refreshed = execute();
  assert.equal(refreshed.body.passed, true);
  assert.ok(refreshed.body.groups.every(group => group.invocations.every(item => !item.reused_from)));
});

// verifies: B-a5f20cf6, B-b2f81460, B-b7618055
test('failed Node file repair reruns affected files and preserves complete unrelated passes', (t) => {
  const workspace = initRepo(t, 'gdd-node-rerun-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'Node reruns', '--outcome', 'affected tests execute', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  for (const name of ['bad', 'good']) write(workspace, `${name}.test.mjs`, `import test from 'node:test';\n// verifies: none -- This fixture checks rerun bookkeeping only.\ntest('${name}', () => { ${name === 'bad' ? "throw Error('fixture failure');" : ''} });\n`);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'failing tests');
  const execute = () => run(workspace, ['test', 'run', '--goal', goal]);
  const failed = execute();
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  write(workspace, 'bad.test.mjs', readFileSync(join(workspace, 'bad.test.mjs'), 'utf8').replace("throw Error('fixture failure');", ''));
  commit(workspace, 'repair failed file');
  const combined = execute();
  assert.equal(combined.body.passed, true, JSON.stringify(combined.body));
  const invocations = combined.body.groups.flatMap(group => group.invocations);
  assert.equal(invocations.find(item => item.files.includes('good.test.mjs')).reused_from?.run_id, failed.body.id);
  assert.equal(invocations.find(item => item.files.includes('bad.test.mjs')).reused_from, undefined);
});

/** A stored run record as the reader returns it: packed files are unpacked. */
function storedRunRecord(workspace, id) {
  const stored = JSON.parse(readFileSync(join(workspace, '.gdd/test-runs', id + '.json'), 'utf8'));
  return isPackedFile(stored) ? unpackRecord(stored) : stored;
}

// verifies: B-a5f20cf6, B-a3a1a8a4
test('a dirty follow-up stores its input snapshot with variable digests but reuses no earlier pass', (t) => {
  const workspace = initRepo(t, 'gdd-dirty-snapshot-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'Dirty snapshots', '--outcome', 'dirty runs record inputs', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  for (const name of ['bad', 'good']) write(workspace, name + '.test.mjs', "import test from 'node:test';\n// verifies: none -- This fixture checks rerun bookkeeping only.\ntest('" + name + "', () => { " + (name === 'bad' ? "throw Error('fixture failure');" : '') + " });\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'failing tests');
  const secret = { GDD_FIXTURE_SECRET: 'fixture-secret-value-4417' };
  const failed = run(workspace, ['test', 'run', '--goal', goal], secret);
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  // The repair is left uncommitted: a clean checkout would reuse good's pass, a dirty one must not.
  write(workspace, 'bad.test.mjs', readFileSync(join(workspace, 'bad.test.mjs'), 'utf8').replace("throw Error('fixture failure');", ''));
  const dirty = run(workspace, ['test', 'run', '--goal', goal], secret);
  assert.equal(dirty.body.passed, true, JSON.stringify(dirty.body));
  assert.equal(dirty.body.dirty, true);
  const invocations = dirty.body.groups.flatMap(group => group.invocations);
  assert.deepEqual(invocations.flatMap(item => item.files).sort(), ['bad.test.mjs', 'good.test.mjs']);
  assert.ok(invocations.every(item => item.reused_from === undefined && item.rerun_of === undefined), JSON.stringify(invocations));
  const record = storedRunRecord(workspace, dirty.body.id);
  assert.equal(record.dirty, true);
  assert.ok(record.inputs && record.inputs.files['bad.test.mjs'], 'a stable dirty run stores its snapshot');
  assert.match(record.inputs.variables.GDD_FIXTURE_SECRET, /^[0-9a-f]{64}$/);
  assert.ok(Object.values(record.inputs.variables).every(value => /^[0-9a-f]{64}$/.test(value)));
  assert.equal(readFileSync(join(workspace, '.gdd/test-runs', dirty.body.id + '.json'), 'utf8').includes(secret.GDD_FIXTURE_SECRET), false, 'no variable value is stored');
  // The digests are keyed by a secret that lives in the git directory and never in a record, so a
  // short value cannot be recovered by hashing guesses against the record alone.
  const keyFile = execFileSync('git', ['-C', workspace, 'rev-parse', '--path-format=absolute', '--git-path', 'gdd/test-input-key'], { encoding: 'utf8' }).trim();
  const key = readFileSync(keyFile, 'utf8');
  assert.match(key, /^[0-9a-f]{64}$/);
  if (process.platform === 'win32') assert.equal(statSync(keyFile).isFile(), true);
  else assert.equal(statSync(keyFile).mode & 0o077, 0, 'the key is readable by its owner only');
  assert.equal(readFileSync(join(workspace, '.gdd/test-runs', dirty.body.id + '.json'), 'utf8').includes(key), false, 'the key is not in the record');
  assert.equal(record.inputs.variables_key, createHash('sha256').update('gdd test-input key ' + key).digest('hex'));
  assert.equal(record.inputs.variables.GDD_FIXTURE_SECRET, createHmac('sha256', Buffer.from(key, 'hex')).update(JSON.stringify(['GDD_FIXTURE_SECRET', secret.GDD_FIXTURE_SECRET])).digest('hex'));
  assert.notEqual(record.inputs.variables.GDD_FIXTURE_SECRET, fingerprint(['GDD_FIXTURE_SECRET', secret.GDD_FIXTURE_SECRET]), 'not an unkeyed hash');
});

// verifies: B-a3a1a8a4
test('run records read with or without variable digests, and a malformed digest is unreadable', (t) => {
  const workspace = initRepo(t, 'gdd-variable-digests-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'Variable digests', '--outcome', 'records stay readable', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'one.test.mjs', "import test from 'node:test';\n// verifies: none -- This fixture checks record shape only.\ntest('one', () => {});\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'one test');
  const recorded = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(recorded.body.passed, true, JSON.stringify(recorded.body));
  const record = storedRunRecord(workspace, recorded.body.id);
  assert.ok(record.inputs.variables, 'a new snapshot carries variable digests');
  assert.equal(parseTestRunRecord(record, processRoot).status, 'available');
  const older = structuredClone(record);
  delete older.inputs.variables;
  assert.equal(parseTestRunRecord(older, processRoot).status, 'available', 'a record written before digests stays readable');
  for (const value of ['not-a-digest', 'A'.repeat(64), 7]) {
    const malformed = structuredClone(record);
    malformed.inputs.variables = { PATH: value };
    const parsed = parseTestRunRecord(malformed, processRoot);
    assert.equal(parsed.status, 'unreadable', String(value));
    assert.equal(parsed.code, 'test_run_unreadable');
  }
});

// verifies: B-a3a1a8a4
test('input comparison ignores digests for sameness and names files before variables', () => {
  const files = { 'a.mjs': 'a'.repeat(64) };
  const older = { environment: 'e'.repeat(64), files };
  const newer = { environment: 'e'.repeat(64), files, variables: { HOME: '1'.repeat(64) }, variables_key: 'k'.repeat(64) };
  assert.deepEqual(compareTestInputs(older, newer), { reason: 'same' }, 'a snapshot without digests still compares the same');
  const moved = { environment: 'f'.repeat(64), files, variables: { HOME: '2'.repeat(64), EXTRA: '3'.repeat(64) }, variables_key: 'k'.repeat(64) };
  assert.deepEqual(compareTestInputs(newer, moved), { reason: 'environment_changed', changed_variables: ['EXTRA', 'HOME'] });
  assert.deepEqual(compareTestInputs(older, moved), { reason: 'environment_changed', changed_variables: [] }, 'no names without recorded digests');
  assert.deepEqual(compareTestInputs(newer, { ...moved, variables_key: 'j'.repeat(64) }), { reason: 'environment_changed', changed_variables: [] }, 'no names across different keys');
  const edited = { ...moved, files: { 'a.mjs': 'b'.repeat(64), 'b.mjs': 'c'.repeat(64) } };
  assert.deepEqual(compareTestInputs(newer, edited), { reason: 'inputs_changed', changed_total: 2, changed_inputs: ['a.mjs', 'b.mjs'] });
});

// verifies: B-a3669d30, B-64c869dd
test('an unproved startup command names the failed check and the supported configurations', (t) => {
  const workspace = initRepo(t, 'gdd-startup-checks-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'cases.test.mjs', "import test from 'node:test';\n// verifies: none — Unchanged ordinary baseline\ntest('baseline',()=>{});\n");
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'Startup checks', '--outcome', 'refusals name their check', '--success', 'each check is named', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'cases.test.mjs', "import test from 'node:test';\n// verifies: none — Unchanged ordinary baseline\ntest('baseline',()=>{});\n// verifies: none — New ordinary positive control\ntest('added',()=>{});\n");
  commit(workspace, 'added registration');
  // An ordinary environment, so the environment check passes unless a case sets a variable.
  const ordinary = { NODE_OPTIONS: '', NODE_PATH: '' };
  const refusal = (command, env = ordinary, results = 'tap') => {
    assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', command, '--results', results]).status, 0);
    const result = run(workspace, ['test', 'run', '--goal', goal, '--dry-run'], env);
    assert.equal(result.body.code, 'test_selection_unavailable', command + ' ' + JSON.stringify(result.body));
    assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false);
    return result.body;
  };
  const npm = refusal('npm test -- {files}', ordinary, 'exit');
  assert.equal(npm.details.check, 'executable_not_node');
  assert.match(npm.message, /^unproved selection startup\/native identity: the command does not start the Node executable that runs the controller \(npm/);
  assert.equal(npm.details.pattern, '**/*.test.mjs');
  assert.match(npm.details.supported, /direct node --test command/);
  assert.match(npm.details.supported, /--preset vitest, pytest or playwright/);
  assert.match(npm.details.supported, /coarse_command/);
  assert.match(npm.details.supported, /results exit observes no single test/);
  const node = shellQuote(process.execPath);
  assert.equal(refusal(node + ' --test {files} | cat').details.check, 'command_not_literal');
  const environment = refusal(node + ' --test {files}', { NODE_OPTIONS: '--no-warnings', NODE_PATH: '' });
  assert.equal(environment.details.check, 'environment_not_ordinary');
  assert.deepEqual(environment.details.diagnostics[0].variables, ['NODE_OPTIONS']);
  assert.match(environment.message, /\(NODE_OPTIONS\)$/);
  const runner = refusal(node + ' {files}');
  assert.equal(runner.details.check, 'runner_not_node_test');
  const flag = refusal(node + ' --test --import=./preload.mjs {files}');
  assert.equal(flag.details.check, 'runner_flag_unsupported');
  assert.equal(flag.details.diagnostics[0].flag, '--import=./preload.mjs');
  // A proved direct command with exit results is accepted, and observes no single test.
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', node + ' --test --test-name-pattern={names} {files}', '--results', 'exit']).status, 0);
  const exit = run(workspace, ['test', 'run', '--goal', goal], ordinary);
  assert.equal(exit.status, 1, JSON.stringify(exit.body));
  assert.equal(exit.body.passed, false);
  assert.deepEqual(exit.body.tests.map(row => [row.title, row.result]), [['added', 'not_reported']]);
});

for (const invalidation of ['incomplete', 'shared', 'environment', 'untrusted', 'missing']) {
// verifies: B-a5f20cf6, B-64c869dd, B-b7618055, B-d4e38aa0
test(`native failed follow-up does not reuse unsafe evidence: ${invalidation}`, (t) => {
  const workspace = initRepo(t, 'gdd-rerun-safety-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'safe reruns', '--outcome', 'unsafe passes are rerun', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  for (const name of ['bad', 'good']) {
    write(workspace, `${name}/case.test.ts`, "import { test } from 'vitest'; test('case', () => {});\n");
    assert.equal(configure(workspace, ['--pattern', name, '--coarse-command', `node runner.cjs ${name}`, '--results', 'tap']).status, 0);
  }
  write(workspace, 'runner.cjs', `const fs = require('node:fs');
const first = fs.readdirSync('.gdd/test-runs').filter(p => p.endsWith('.log')).length === 0;
console.log('TAP version 13');
console.log((first && process.argv[2] === 'bad' ? 'not ok' : 'ok') + ' 1 - case');
if (!first || ${JSON.stringify(invalidation)} !== 'incomplete') console.log('1..1');\n`);
  commit(workspace, 'runner');
  const execute = (env = {}) => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], env);
  const failed = execute();
  assert.equal(failed.body.passed, false);
  if (invalidation === 'shared') { write(workspace, 'shared.config', 'changed\n'); commit(workspace, 'shared input'); }
  if (invalidation === 'untrusted') {
    const record = readRun(workspace, failed.body);
    record.duration_ms += 1;
    writeFileSync(join(workspace, failed.body.path), JSON.stringify(record));
  }
  if (invalidation === 'missing') {
    rmSync(join(workspace, failed.body.path));
    rmSync(sharedTestRunPath(workspace, failed.body.id), { force: true });
  }
  const refreshed = execute(invalidation === 'environment' ? { GDD_RERUN_FIXTURE_INPUT: 'changed' } : {});
  assert.equal(refreshed.body.passed, true, JSON.stringify(refreshed.body));
  if (invalidation === 'incomplete') {
    assert.equal(refreshed.body.groups[0].invocations[0].reused_from, undefined);
    assert.equal(refreshed.body.groups[1].invocations[0].reused_from.run_id, failed.body.id);
  } else assert.ok(refreshed.body.groups.every(group => group.invocations.every(item => !item.reused_from)));
});
}

// verifies: B-a5f20cf6, B-b7618055, B-b2f81460
test('rerun impact invalidates dependencies, shared and ignored inputs and unknown forms', async (t) => {
  const { testInputSnapshot, unaffectedInvocation } = await import('../lib/test-reruns.mjs');
  const workspace = initRepo(t, 'gdd-rerun-impact-');
  write(workspace, '.gitignore', 'cache.data\n');
  write(workspace, 'bad.test.mjs', "import test from 'node:test';\ntest('bad', () => {});\n");
  write(workspace, 'good.test.mjs', "import test from 'node:test';\ntest('good', () => {});\n");
  write(workspace, 'dependent.test.mjs', "import './bad.test.mjs';\n");
  write(workspace, 'unknown.test.mjs', "import 'unknown-runtime-input';\n");
  commit(workspace, 'inputs');
  const snapshot = () => testInputSnapshot(workspace, () => false);
  const inputs = snapshot();
  assert.ok(inputs);
  const previous = { dirty: false, inputs };
  const options = { targeted: true, testFiles: ['bad.test.mjs', 'good.test.mjs', 'dependent.test.mjs', 'unknown.test.mjs'] };
  const good = { verdict: 'pass', files: ['good.test.mjs'] };
  write(workspace, 'bad.test.mjs', "import test from 'node:test';\ntest('repaired', () => {});\n");
  assert.equal(unaffectedInvocation(workspace, previous, snapshot(), good, options), true);
  assert.equal(unaffectedInvocation(workspace, previous, snapshot(), { ...good, files: ['dependent.test.mjs'] }, options), false);
  assert.equal(unaffectedInvocation(workspace, previous, snapshot(), { ...good, files: ['unknown.test.mjs'] }, options), false);
  assert.equal(unaffectedInvocation(workspace, previous, snapshot(), good, { ...options, targeted: false }), false);
  write(workspace, 'cache.data', 'changed ignored shared input');
  assert.equal(unaffectedInvocation(workspace, previous, snapshot(), good, options), false);
  assert.equal(unaffectedInvocation(workspace, previous, null, good, options), false);
  assert.equal(unaffectedInvocation(workspace, { dirty: false }, inputs, good, options), false);
  assert.equal(unaffectedInvocation(workspace, previous, inputs, { ...good, verdict: 'fail' }, options), false);
  write(workspace, 'cache.data', 'another ignored input');
  assert.notEqual(snapshot().files['cache.data'], inputs.files['cache.data']);
  write(workspace, '__proto__', 'ordinary input');
  assert.equal(typeof snapshot().files.__proto__, 'string');
  if (process.platform === 'win32') {
    const ext = fixtureDir('gdd-ext-input-');
    t.after(() => rmSync(ext, { recursive: true, force: true }));
    writeFileSync(join(ext, 'sentinel'), 'outside');
    symlinkSync(ext, join(workspace, 'external-input'), 'junction');
  } else {
    symlinkSync('/dev/null', join(workspace, 'external-input'));
  }
  assert.equal(snapshot(), null);
});

// verifies: B-a5f20cf6, B-b7618055
test('shared inputs changing during a composite run cannot produce a passing claim', (t) => {
  const workspace = initRepo(t, 'gdd-rerun-live-input-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'live inputs', '--outcome', 'moving inputs cannot reuse evidence', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, '.gitignore', 'cache.data\n');
  write(workspace, 'cache.data', 'before');
  for (const name of ['bad', 'good']) {
    write(workspace, `${name}/case.test.ts`, "import { test } from 'vitest'; test('case', () => {});\n");
    assert.equal(configure(workspace, ['--pattern', name, '--coarse-command', `node runner.cjs ${name}`, '--results', 'exit']).status, 0);
  }
  write(workspace, 'runner.cjs', `const fs = require('node:fs');
const first = fs.readdirSync('.gdd/test-runs').filter(p => p.endsWith('.json')).length === 0;
if (!first && process.argv[2] === 'bad') fs.writeFileSync('cache.data', 'after');
process.exit(first && process.argv[2] === 'bad' ? 1 : 0);\n`);
  commit(workspace, 'runner');
  const execute = () => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  assert.equal(execute().body.passed, false);
  const moving = execute();
  assert.equal(moving.body.passed, false, JSON.stringify(moving.body));
  const retainedHistory = readFileSync(join(workspace, moving.body.path), 'utf8');
  assert.equal(readRun(workspace, moving.body).inputs, null);
  assert.equal(readTestRun(workspace, processRoot, moving.body.id).status, 'available');
  const restored = execute();
  assert.equal(restored.body.passed, true, JSON.stringify(restored.body));
  assert.ok(restored.body.groups.every(group => group.invocations.every(item => !item.reused_from)));
  assert.equal(readFileSync(join(workspace, moving.body.path), 'utf8'), retainedHistory);
});

for (const unsafeRun of ['baseline', 'composite']) {
// verifies: B-a5f20cf6, B-b7618055
test(`real Vitest invalidated ${unsafeRun} inputs allow fresh execution without reusing unsafe passes`, { skip: !process.env.GDD_VITEST_CLI }, (t) => {
  const workspace = initRepo(t, 'gdd-native-unsafe-input-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'unsafe native inputs', '--outcome', 'fresh tests restore evidence', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const cli = process.env.GDD_VITEST_CLI;
  const script = expandCommand('node {files}', { files: [cli], titles: [] }) + ' run --maxWorkers=1';
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: script } }));
  write(workspace, '.gitignore', 'cache.data\n');
  write(workspace, 'cache.data', 'before');
  write(workspace, 'case.test.mjs', `import { test, expect } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
import { readdirSync, writeFileSync } from 'node:fs';
const count = readdirSync('.gdd/test-runs').filter(p => p.endsWith('.json')).length;
test('bad', () => {
  if (count === ${unsafeRun === 'baseline' ? 0 : 1}) writeFileSync('cache.data', 'after');
  expect(count).toBeGreaterThan(0);
});
test('good', () => expect(true).toBe(true));\n`);
  assert.equal(configure(workspace, ['--pattern', 'case.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'native suite');
  const execute = (extra = []) => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', ...extra]);
  const baseline = execute();
  assert.equal(baseline.body.passed, false, JSON.stringify(baseline.body));
  const unsafe = unsafeRun === 'baseline' ? baseline : execute();
  assert.equal(unsafe.body.passed, false, JSON.stringify(unsafe.body));
  const history = readFileSync(join(workspace, unsafe.body.path), 'utf8');
  assert.equal(logicalRecord(history).inputs, null);
  assert.equal(readTestRun(workspace, processRoot, unsafe.body.id).status, 'available');
  assert.equal(execute(['--rerun-failed', '--dry-run']).body.code, 'test_rerun_stale');
  const restored = execute();
  assert.equal(restored.body.passed, true, JSON.stringify(restored.body));
  const invocation = restored.body.groups[0].invocations[0];
  assert.equal(invocation.reused_from, undefined);
  assert.equal(invocation.rerun_of, undefined);
  assert.equal(invocation.native_observation.tests.length, 2);
  assert.equal(readFileSync(join(workspace, unsafe.body.path), 'utf8'), history);
});
}

// verifies: B-a3a1a8a4, B-a5f20cf6, B-e5cfcea3
test('testInputSnapshot refuses gitignored empty external directory links identically on Windows and POSIX', (t) => {
  const workspace = initRepo(t, 'gdd-ign-junc-ws-');
  const outside = fixtureDir('gdd-ign-junc-ext-');
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  write(workspace, '.gitignore', 'ext-link\n');
  write(workspace, 'a.mjs', 'export const a = 1;\n');
  symlinkSync(outside, join(workspace, 'ext-link'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(testInputSnapshot(workspace, () => false), null);
});
