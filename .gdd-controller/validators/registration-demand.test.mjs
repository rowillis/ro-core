// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { updateValues } from '../lib/registration-cells.mjs';
import { primitive, valueSignature } from '../lib/registration-origins.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { analyzeRegistrationDemands, literalKey, originValue } from '../lib/registration-demand.mjs';
import { lex, splitDeclarations } from '../lib/declarations.mjs';
import { hostPlatformAdapter } from '../lib/platform.mjs';

// verifies: B-08bf4e79
test('registration demand identities follow default, reexport, namespace and local alias chains', () => {
  const forms = [
    'import run from "./bridge.mjs";\nconst alias = run;\nalias();',
    'import { renamed as run } from "./bridge.mjs";\nrun();',
    'import * as ns from "./bridge.mjs";\nns.renamed();',
    'import * as ns from "./bridge.mjs";\nconst alias = ns["renamed"];\nalias();',
  ];
  for (const entry of forms) {
    const result = analyzeRegistrationDemands(new Map([
      ['entry.mjs', entry],
      ['bridge.mjs', 'export { default, default as renamed } from "./origin.mjs";'],
      ['origin.mjs', 'export default function () { hop(); }\nfunction hop() { end(); }\nfunction end() {}'],
    ]), 'entry.mjs');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(result.evaluations, ['origin.mjs', 'bridge.mjs', 'entry.mjs']);
    assert.equal(result.invocations.length, 3);
    assert.match(result.invocations[0].identity, /origin.mjs#module:<default>@/);
    assert.equal(result.invocations[2].chain.length, 3);
  }
});

// verifies: B-08bf4e79
test('registration demand export namespace slots retain their underlying binding', () => {
  const result = analyzeRegistrationDemands(new Map([
    ['entry.mjs', 'import { helpers } from "./bridge.mjs";\nhelpers.run();'],
    ['bridge.mjs', 'export * as helpers from "./origin.mjs";'],
    ['origin.mjs', 'export function run() {}'],
  ]), 'entry.mjs');
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.match(result.invocations[0].identity, /origin.mjs#module:run@/);
});

// verifies: B-08bf4e79
test('registration demand lexical scopes distinguish shadowed and captured callables', () => {
  const source = 'function same() {}\nfunction outer() { function same() {} const alias = same; alias(); }\nouter();\nsame();';
  const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs');
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.invocations.length, 3);
  assert.notEqual(result.invocations[1].identity, result.invocations[2].identity);
  assert.equal(result.invocations[1].chain.length, 2);
});

// verifies: B-08bf4e79
test('registration demand named default and exported aliases share the callable identity', () => {
  const sources = new Map([['entry.mjs', 'export default function named() {}\nexport { named as second };']]);
  const result = analyzeRegistrationDemands(sources, 'entry.mjs', { demanded: ['default', 'second'] });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.invocations.length, 2);
  assert.equal(result.invocations[0].identity, result.invocations[1].identity);
  const old = splitDeclarations('export default function () {}', 'entry.mjs');
  assert.deepEqual(old.declarations[0].binds, []);
  const anonymous = analyzeRegistrationDemands(new Map([['entry.mjs', 'export default function () {}']]), 'entry.mjs', { demanded: ['default'] });
  assert.match(anonymous.invocations[0].identity, /<default>@/);
});

// verifies: B-08bf4e79
test('registration demand defers only proven literal leaf callbacks and still evaluates dependencies', () => {
  const sources = new Map([
    ['entry.mjs', 'import test from "node:test";\nimport run from "./origin.mjs";\ntest("leaf", () => { run(); });'],
    ['origin.mjs', 'export default function run() { unknown(); }'],
  ]);
  const leaf = analyzeRegistrationDemands(sources, 'entry.mjs');
  assert.equal(leaf.ok, true, JSON.stringify(leaf.diagnostics));
  assert.deepEqual(leaf.evaluations, ['origin.mjs', 'entry.mjs']);
  assert.equal(leaf.invocations.length, 0);
  assert.equal(leaf.deferred.length, 1);
  sources.set('origin.mjs', 'export default function run() {}\nunknown();');
  const initial = analyzeRegistrationDemands(sources, 'entry.mjs');
  assert.equal(initial.ok, false);
  assert.equal(initial.diagnostics[0].module, 'origin.mjs');
  assert.equal(initial.diagnostics[0].phase, 'evaluation');
  for (const call of ['wrapper("leaf", () => { run(); });', 'test(title, () => { run(); });', 'test("leaf", options, () => { run(); });']) {
    sources.set('entry.mjs', `import test from "node:test";\nimport run from "./origin.mjs";\n${call}`);
    const unknown = analyzeRegistrationDemands(sources, 'entry.mjs');
    assert.equal(unknown.ok, false);
    assert.equal(unknown.deferred.length, 0);
    assert.ok(unknown.diagnostics.some(d => /invocation\/callback transfer/.test(d.missing)));
  }
});

// verifies: B-08bf4e79
test('registration demand literal key spans preserve lexer-omitted numbers and reject gaps', () => {
  const source = 'args[0]; args[123]; args[0x10]; args[-1]; args[key]; args["run"];';
  assert.ok(!lex(source).idents.some(t => t.name === '0'));
  for (const [raw, expected] of [['0', '0'], ['123', '123'], ['"run"', 'run']]) {
    const start = source.indexOf(`[${raw}]`) + 1;
    assert.equal(literalKey(source, start, start + raw.length).value, expected);
  }
  for (const raw of ['0x10', '-1', 'key']) {
    const start = source.indexOf(`[${raw}]`) + 1;
    assert.equal(literalKey(source, start, start + raw.length).kind, 'Unknown');
  }
  for (const raw of ['', '/*0*/', '`0`', '/0/', '9007199254740992', '01', '0 + 1']) assert.equal(literalKey(raw, 0, raw.length).kind, 'Unknown');
  const result = analyzeRegistrationDemands(new Map([['entry.mjs', 'function read() { const args = external; args[0]; }\nread();']]), 'entry.mjs');
  assert.equal(result.members[0].key.value, '0');
  assert.deepEqual(result.members[0].key.span, [46, 47]);
  assert.equal(result.ok, false);
});

// verifies: B-08bf4e79
test('registration demand diagnostics identify module binding call chain span and missing transfer', () => {
  const body = 'export default function named() { const alias = Function; alias("return 1"); }';
  const result = analyzeRegistrationDemands(new Map([
    ['entry.mjs', 'import run from "./origin.mjs";\nrun();'], ['origin.mjs', body],
  ]), 'entry.mjs');
  assert.equal(result.ok, false);
  const diagnostic = result.diagnostics.find(d => d.missing === 'evaluator invocation/callback transfer');
  assert.equal(diagnostic.module, 'origin.mjs');
  assert.equal(diagnostic.phase, 'invocation');
  assert.match(diagnostic.chain[0], /named@/);
  assert.equal(body.slice(...diagnostic.span), 'alias("return 1")');
});

// verifies: B-08bf4e79
test('registration demand rejects unresolved imports slots recursion and unsupported transfers', () => {
  for (const [source, pattern] of [
    ['import run from "./missing.mjs";\nrun();', /module source identity/],
    ['export { missing as run };', /lexical binding missing/],
    ['function run() { run(); }\nrun();', /recursive invocation/],
    ['function run(arg = missing()) {}\nrun();', /invocation\/callback/],
    ['function run() { return Function; }\nrun()();', /evaluator invocation/],
    ['const value = /raw/;\nvalue();', /regex invocation/],
    ['const value = `raw`;\nvalue();', /primitive invocation/],
    ['unknown(() => { Function("return 1"); });', /invocation\/callback/],
  ]) {
    const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs', { demanded: source.startsWith('export') ? ['run'] : [] });
    assert.equal(result.ok, false, source);
    assert.ok(result.diagnostics.some(d => pattern.test(d.missing)), JSON.stringify(result.diagnostics));
  }
  const slot = analyzeRegistrationDemands(new Map([['entry.mjs', 'export function known() {}']]), 'entry.mjs', { demanded: ['missing'] });
  assert.ok(slot.diagnostics.some(d => /export slot entry.mjs:missing/.test(d.missing)));
});

// verifies: B-08bf4e79
test('registration demand recomputes stronger source and export demands without path-only caching', () => {
  const sources = new Map([['entry.mjs', 'export function first() {}\nexport function second() { Function("return 1"); }']]);
  assert.equal(analyzeRegistrationDemands(sources, 'entry.mjs', { demanded: ['first'] }).ok, true);
  assert.equal(analyzeRegistrationDemands(sources, 'entry.mjs', { demanded: ['second'] }).ok, false);
  sources.set('entry.mjs', 'export function first() { Function("return 1"); }');
  assert.equal(analyzeRegistrationDemands(sources, 'entry.mjs', { demanded: ['first'] }).ok, false);
});

// verifies: B-08bf4e79
test('registration demand origin domain retains per-slot capabilities and never upgrades Unknown', () => {
  const evaluator = originValue('evaluator', { identity: 'Function' });
  const loader = originValue('loader', { identity: 'import' });
  const ordinary = originValue('callable', { identity: 'ordinary' });
  const unknown = originValue('Unknown');
  const record = originValue('record', { properties: new Map([['data', originValue('primitive', { value: 'x' })], ['danger', evaluator]]) });
  const sequence = originValue('sequence', { elements: [ordinary, loader, unknown] });
  const descriptor = originValue('descriptor', { value: evaluator, get: ordinary, set: unknown });
  assert.equal(record.properties.get('danger'), evaluator);
  assert.equal(sequence.elements[1], loader);
  assert.equal(descriptor.value, evaluator);
  assert.equal(descriptor.set.kind, 'Unknown');
  assert.throws(() => originValue('safe'), /unrecognized origin/);
  assert.throws(() => originValue('record'), /per-property/);
  assert.throws(() => originValue('sequence'), /per-element/);
  assert.throws(() => originValue('descriptor'), /value\/get\/set/);
  const result = analyzeRegistrationDemands(new Map([['entry.mjs', 'import run from "external";\nrun();']]), 'entry.mjs', { externals: new Map([['external', new Map([['default', unknown]])]]) });
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(d => d.missing === 'Unknown invocation/callback transfer'));
});

// verifies: B-08bf4e79
test('registration demand capability substitution reveals a real failing Node registration', () => {
  const source = 'import test from "node:test";\nexport default function run() { test("hidden failure", () => { throw new Error("hidden-demand"); }); }\nrun();';
  const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs');
  assert.equal(result.invocations.length, 1);
  assert.equal(result.deferred.length, 1);
  // The identity layer sees this registration but cannot grant selection: the
  // production loader/registration controls still have to account for it.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const direct = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', env });
  assert.notEqual(direct.status, 0);
  assert.match(direct.stdout + direct.stderr, /hidden-demand/);
  const evaluator = analyzeRegistrationDemands(new Map([['entry.mjs', 'function run() { Function("return 1"); }\nrun();']]), 'entry.mjs');
  assert.equal(evaluator.ok, false);
});

// verifies: B-08bf4e79
test('registration demand leaf proof requires a string title and literal callback syntax', () => {
  for (const source of [
    'import test from "node:test";\nconst cb = () => {};\ntest("leaf", cb);',
    'import test from "node:test";\ntest(123, () => {});',
    'import test from "node:test";\ntest("leaf", function (arg = Function("return 1")()) {});',
  ]) {
    const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs');
    // Leaf callback parameters are initialized during test execution, so that
    // literal callback remains deferred; registration arguments do not.
    if (source.includes('arg =')) assert.equal(result.deferred.length, 1);
    else {
      assert.equal(result.ok, false, source);
      assert.equal(result.deferred.length, 0, source);
    }
  }
});

// verifies: B-08bf4e79
test('registration summaries propagate arguments defaults rest destructuring and captured values', () => {
  for (const source of [
    'function f({count}, suffix="!"){return count+suffix;} const x=f({count:"ok"});',
    'function f({count="ok"}={}) { return count; } const x=f();',
    'function f(...args){ const [first,...rest]=args; return rest[0]; } const x=f("a","b");',
    'function f(value){return ()=>value;} const g=f("ok"); const x=g();',
    'let value="ok"; function f(){value="changed";} f(); const x=value[0];',
    'const x=/^(a)(b)$/.exec("ab")[1]; const y="ab"[0];',
    'const table={safe:()=>"ok"}; const x=table["safe"]();',
    'const descriptor=Object.getOwnPropertyDescriptor({count:3},"count"); const x=descriptor.value;',
    'const mapped=[1].map(x=>x+1); const x=mapped[0];',
  ]) {
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,true,source+' '+JSON.stringify(result.diagnostics));
  }
  const imported=analyzeRegistrationDemands(new Map([
    ['entry.mjs','import run from "./bridge.mjs";\nconst x=run({items:["ok"]});'],
    ['bridge.mjs','export {default} from "./origin.mjs";'],
    ['origin.mjs','export default function ({items}) { const read=()=>items[0]; return read(); }'],
  ]),'entry.mjs');
  assert.equal(imported.ok,true,JSON.stringify(imported.diagnostics));
  assert.ok(imported.invocations.every(row=>row.module==='origin.mjs'));
});

// verifies: B-08bf4e79
test('registration summaries retain capabilities through containers callbacks returns and closures', () => {
  for (const source of [
    'function f(...args){return args[0];} f(Function)("return 1");',
    'function f({item}){return item;} f({item:Function})("return 1");',
    'function f({item=Function}={}){return item;} f()("return 1");',
    'function f(value){return ()=>value;} f(Function)()("return 1");',
    'let value="ok"; function f(){value=Function;} f(); value("return 1");',
    'const table={get item(){return Function;}}; table.item("return 1");',
    'const mapped=[1].map(()=>Function); mapped[0]("return 1");',
    'const mapped=Array.from([1],()=>Function); mapped[0]("return 1");',
    'const key=external; const table={item:Function}; table[key]("return 1");',
    'const x=Object.assign(()=>{},{}); x["constructor"]("return 1");',
    'const x=(()=>{}).bind(null); x["constructor"]("return 1");',
    'Object.defineProperty({},"x",{get:()=>Function});',
    'JSON.parse("{}",()=>Function);',
  ]) {
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,false,source);
    assert.ok(result.diagnostics.some(row=>/evaluator|unproved|Unknown|unsupported|effects|binding external/.test(row.missing)),source+' '+JSON.stringify(result.diagnostics));
  }
});

// verifies: B-08bf4e79
test('registration summaries revisit demands after a captured binding mutates', () => {
  const source='let value=()=>"ok"; function read(){return value;} read()(); value=Function; read()("return 1");';
  const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
  assert.equal(result.ok,false);
  assert.equal(result.invocations.filter(row=>row.identity.includes(':read@')).length,2);
  assert.ok(result.diagnostics.some(row=>row.missing==='evaluator invocation/callback transfer'));
});

// verifies: B-08bf4e79
test('registration summaries retain partial branch returns and unknown callback effects', () => {
  for (const source of [
    'import flag from "external"; function f(){if(flag)return Function; return ()=>"ok";} f()("return 1");',
    'import flag from "external"; let value=()=>"ok"; if(flag)value=Function; value("return 1");',
    'import run from "external"; run(()=>Function("return 1"));',
    'import value from "external"; function f(arg=value){return arg();} f();',
  ]) {
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs',{externals:new Map([['external',new Map([['default',originValue('Unknown')]])]])});
    assert.equal(result.ok,false,source);
  }
});

// verifies: B-08bf4e79
test('registration summaries prove filesystem wrapper members by namespace and value', () => {
  const wrapper=`function guarded(original){return function(...args){return original.apply(null,args);};}
const wrappers=new WeakMap();
for(const api of [fs,fs.promises,promises]){
  for(const name of Object.getOwnPropertyNames(api)){
    if(name.startsWith("mkdtemp") && typeof api[name]==="function"){
      const original=api[name];
      if(!wrappers.has(original)){const replacement=guarded(original);wrappers.set(original,replacement);wrappers.set(replacement,replacement);}
      api[name]=wrappers.get(original);
    }
  }
}`;
  const source='import fs from "node:fs";\nimport promises from "node:fs/promises";\n'+wrapper;
  const result=analyzeRegistrationDemands(new Map([['arbitrary/location.mjs',source]]),'arbitrary/location.mjs');
  assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
  for(const substitution of [
    source.replace('"node:fs"','"node:module"'),
    source.replace('wrappers.get(original)','external'),
    source.replace('name.startsWith("mkdtemp")','true'),
  ]) assert.equal(analyzeRegistrationDemands(new Map([['arbitrary/location.mjs',substitution]]),'arbitrary/location.mjs').ok,false,substitution);
});

// verifies: B-08bf4e79
test('registration summaries retain live equality and coercion effects', async () => {
  for (const expression of ["'0' == 0", 'null == undefined', 'false == 0', "'1' != 1", "'0' !== 0", "'0' === '0'", '1 < 2', '!false', '0 || true', 'null ?? true', 'true && true']) {
    const source=`let observed=0; function action(){observed+=1;} if(${expression}) action();`;
    const actual=await import('data:text/javascript,'+encodeURIComponent(source+'\nexport {observed};'));
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
    assert.equal(result.invocations.some(row=>row.identity.includes(':action@')),actual.observed===1,expression);
  }
  for (const body of [
    'const box={valueOf(){action();return 0;}}; const result=box==0;',
    'const box={valueOf(){action();return 0;}}; const result=box!=0;',
    'const box={valueOf(){action();return 0;}}; const result=box<1;',
    'const box={toString(){action();return "0";}}; const result=String(box);',
    'const box={get valueOf(){action();return ()=>0;}}; const result=box==0;',
  ]) {
    const source=`let observed=0; function action(){observed+=1;} ${body}`;
    const actual=await import('data:text/javascript,'+encodeURIComponent(source+'\nexport {observed};'));
    assert.equal(actual.observed,1);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration summaries retain global and module URL uncertainty', () => {
  for(const condition of ['typeof global === "object"','typeof globalThis === "object"','typeof document !== "undefined"','import.meta.url !== "file:///entry.mjs"','process.argv[1] !== "/entry.mjs"']) {
    const source=`function action(){} if(${condition})action();`;
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),condition);
  }
  const sources=new Map([
    ['entry.mjs','import "./dep.mjs";\nfunction entry(){} if(import.meta.url==="file:///real/entry.mjs")entry();'],
    ['dep.mjs','function dependency(){} if(import.meta.url==="file:///real/dep.mjs")dependency();'],
  ]);
  const result=analyzeRegistrationDemands(sources,'entry.mjs',{moduleURL:module=>'file:///real/'+module});
  assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
  assert.equal(result.invocations.length,2);
});

// verifies: B-08bf4e79
test('registration summaries defer option leaf bodies and retain registration arguments and immediate suites', () => {
  const prefix='import {test,describe} from "node:test";\nfunction action(){}\n';
  for(const call of ['test("leaf",{skip:false,timeout:10},()=>{action();});','test("leaf",()=>{action();});']) {
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',prefix+call]]),'entry.mjs');
    assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
    assert.equal(result.deferred.length,1);
    assert.equal(result.invocations.length,0);
  }
  for(const call of ['test("leaf",{skip:action()},()=>{});','describe("suite",()=>{action();});']) {
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',prefix+call]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),call);
  }
});

// verifies: B-08bf4e79
test('registration summaries preserve numeric formatting, division and timer callback effects', () => {
  const source='function money(value){return Math.round(value*1e6)/1e6;} const mask=0o755; const text=mask.toString(8).padStart(3,"0"); const amount=money(1);';
  const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
  assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
  const timer=analyzeRegistrationDemands(new Map([['entry.mjs','function action(){} setTimeout(action,100);']]),'entry.mjs');
  assert.equal(timer.ok,true,JSON.stringify(timer.diagnostics));
  assert.ok(timer.invocations.some(row=>row.identity.includes(':action@')));
  const unsafe=analyzeRegistrationDemands(new Map([['entry.mjs','setTimeout(()=>Function("return 1"),100);']]),'entry.mjs');
  assert.equal(unsafe.ok,false);
});

// verifies: B-08bf4e79
test('registration summaries keep finite destructuring and bounded recursive demands', () => {
  const source='function read(n,{items}){if(n<=0)return items[0];return read(n-1,{items});} const [value,...rest]=[read(2,{items:["ok"]}),"tail"];';
  const ordinary=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
  assert.equal(ordinary.ok,true,JSON.stringify(ordinary.diagnostics));
  const unsafe=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('["ok"]','[Function]')+' value("return 1");']]),'entry.mjs');
  assert.equal(unsafe.ok,false);
  assert.ok(unsafe.diagnostics.some(row=>/evaluator|recursive/.test(row.missing)));
  const unsupported=analyzeRegistrationDemands(new Map([['entry.mjs','function recurse(){return recurse();} recurse();']]),'entry.mjs',{limit:100});
  assert.equal(unsupported.ok,false);
});

// verifies: B-08bf4e79
test('registration summaries preserve uncertainty in data template and join results', async () => {
  for(const expression of ['`${{}}` === "[object Object]"','["x",undefined].join() === "x,"']) {
    const source=`let observed=0; function action(){observed+=1;} if(${expression})action();`;
    const actual=await import('data:text/javascript,'+encodeURIComponent(source+'\nexport {observed};'));
    assert.equal(actual.observed,1);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),expression);
  }
});

// verifies: B-08bf4e79
test('registration regex iteration retains every concrete match and native Unicode advancement', async () => {
  for (const body of [
    'for(const row of "ab".matchAll(/(.)/g)){if(row[1]==="b")action();}',
    'const rows=[..."ab".matchAll(/(.)/g)]; rows.map(row=>{if(row[1]==="b")action();});',
    'const match="abc".match(/(abc)/); if(match){for(const row of match[1].matchAll(/(.)/g)){if(row[1]==="c")action();}}',
    'const match=[..."ab".matchAll(/(.)/g)][1][1].match(/(b)/); if(match[1]==="b")action();',
    'for(const row of "ab".matchAll(/(.)/g)){if(row[1].match(/b/))action();}',
    'const rows=[..."😀".matchAll(/(?:)/gu)]; if(rows.length===2 && rows[1].index===2)action();',
    'const rows=[..."😀".matchAll(/(?:)/g)]; if(rows.length===3 && rows[1].index===1)action();',
    'const rows=[..."😀".matchAll(/(?:)/gv)]; if(rows.length===2 && rows[1].index===2)action();',
    'const row=[..."ab".matchAll(/(?<letter>a)|(b)/dg)][1]; if(row[1]===undefined && row[2]==="b" && row.groups.letter===undefined && row.indices[2][0]===1 && row.input==="ab")action();',
    'const re=/(.)/g; re.exec("abc"); const rows=[..."abc".matchAll(re)]; if(rows.length===2 && rows[1][1]==="c" && re.lastIndex===1)action();',
    'const re=/(.)/g; re.exec("ab"); if(re.exec("ab")[1]==="b")action();',
    'const rows=[..."ab".matchAll(/z/g)]; if(rows.length===0)action();',
    'const rows=Array.from("ab".matchAll(/(.)/g)); if(rows[1][1]==="b")action();',
    'const rows=[..."ab".matchAll(/b/gy)]; if(rows.length===0)action();',
  ]) {
    const source=`let observed=0; function action(){observed+=1;} ${body}`;
    const actual=await import('data:text/javascript,'+encodeURIComponent(source+'\nexport {observed};'));
    assert.equal(actual.observed,1,body);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,true,body+' '+JSON.stringify(result.diagnostics));
    assert.equal(result.invocations.filter(row=>row.identity.includes(':action@')).length,actual.observed,body);
  }
  const bounded=analyzeRegistrationDemands(new Map([['entry.mjs','const rows=[..."abcdef".matchAll(/(?:)/g)];']]),'entry.mjs',{limit:8});
  assert.equal(bounded.ok,false);
  assert.ok(bounded.diagnostics.some(row=>/regex iteration resource limit/.test(row.missing)));
});

// verifies: B-08bf4e79
test('registration ordinary match keeps global result shape null captures and regex state', async () => {
  for (const [body, observed] of [
    ['const rows="ab".match(/(.)/g); if(rows[1]==="b" && rows.length===2)action();',1],
    ['const rows="ab".match(/(.)/g); if(rows[1]==="a")action();',0],
    ['const rows="ab".match(/(a)(b)/); if(rows[1]==="a" && rows[2]==="b" && rows.index===0)action();',1],
    ['if("ab".match(/z/g)===null && "ab".match(/z/)===null)action();',1],
    ['const re=/(.)/g; re.exec("ab"); const rows="ab".match(re); if(rows[1]==="b" && re.lastIndex===0)action();',1],
    ['const rows="😀".match(/(?:)/gu); if(rows.length===2)action();',1],
    ['if(/undefined/.exec()[0]==="undefined")action();',1],
  ]) {
    const source=`let observed=0; function action(){observed+=1;} ${body}`;
    const actual=await import('data:text/javascript,'+encodeURIComponent(source+'\nexport {observed};'));
    assert.equal(actual.observed,observed,body);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,true,body+' '+JSON.stringify(result.diagnostics));
    assert.equal(result.invocations.filter(row=>row.identity.includes(':action@')).length,actual.observed,body);
  }
  for(const body of [
    'const input=flag ? "a" : "b"; if(input.match(/b/))action();',
    'const input=flag ? "a" : "b"; if(input.match(/b/)===null)action();',
    'const re=/a/g; re.test("aa"); if(re.exec("aa"))action();',
  ]) {
    const source='import flag from "external"; function action(){} '+body;
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs',{externals:new Map([['external',new Map([['default',originValue('Unknown')]])]])});
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration regex iteration refuses invalid global forms and custom hooks rather than erasing effects', () => {
  for(const body of [
    'try{[..."ab".matchAll(/(.)/)];}catch{action();}',
    'try{[..."ab".matchAll(/(.)/y)];}catch{action();}',
    'try{[..."ab".matchAll(RegExp(".","gg"))];}catch{action();}',
    'const pattern={[Symbol.matchAll](){action();return [];}}; [..."ab".matchAll(pattern)];',
    'const pattern={[Symbol.match](){action();return [];}}; "ab".match(pattern);',
    'const input={toString(){action();return "ab";}}; /./g.exec(input);',
    'const flags={toString(){action();return "g";}}; "ab".matchAll(RegExp(".",flags));',
    'const re=/./g; re.exec=()=>{action();return null;}; "ab".match(re);',
    'RegExp.prototype.exec=function(){action();return null;}; [..."ab".matchAll(/./g)];',
    'const rows="ab".matchAll(/./g); rows[Symbol.iterator]=()=>{action();return [][Symbol.iterator]();}; [...rows];',
    'const re=/./g; re.constructor={[Symbol.species]:function(){action();return /./g;}}; [..."ab".matchAll(re)];',
    'const input={toString(){action();return "ab";}}; "ab".matchAll.call(input,/./g);',
    'const input={toString(){action();return "ab";}}; "ab".matchAll.apply(input,[/./g]);',
    'const input={toString(){action();return "ab";}}; "ab".match.bind(input)(/./g);',
  ]) {
    const source=`let observed=0; function action(){observed+=1;} ${body}\nconsole.log("OBSERVED",observed);`;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'});
    assert.equal(actual.status,0,body+' '+actual.stderr);
    assert.match(actual.stdout,/OBSERVED 1/,body);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,false,body);
  }
  const unknown=analyzeRegistrationDemands(new Map([['entry.mjs','import pattern from "external"; [..."ab".matchAll(pattern)];']]),'entry.mjs',{externals:new Map([['external',new Map([['default',originValue('Unknown')]])]])});
  assert.equal(unknown.ok,false);
});

// verifies: B-08bf4e79
test('registration storage lookup respects shadow cells and transactional fallback', () => {
  for (const body of [
    'const table=new Uint32Array(1); let value=0; for(let i=0;i<1;i++){let table=1;value=table[0];} if(value===undefined)action();',
    'const table=new Uint32Array(1); let value=0; for(let i=0;i<1;i++){{let table=1;value=table[0];}} if(value===undefined && table[0]===0)action();',
    'const table=new Uint32Array(1); let value=0; for(let table=0;table<1;table++){value=table[0];} if(value===undefined)action();',
    'const table=new Uint32Array(1); try{for(let i=0;i<1;i++){let table=table[0];}}catch{action();}',
  ]) {
    const source='function action(){console.log("EFFECT");}\n'+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr); assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('console.log("EFFECT");','')]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration native constants retain actual Number and filesystem branches', () => {
  for (const body of [
    'if(Number.MAX_SAFE_INTEGER>0 && Number.POSITIVE_INFINITY>0 && Number.NEGATIVE_INFINITY<0)action();',
    'import fs from "node:fs";\nif(fs.constants.F_OK===0 && fs.constants.R_OK===4 && fs.constants.W_OK===2 && fs.constants.X_OK===1)action();',
    'import {constants} from "node:fs";\nif(constants.F_OK===0)action();',
    'import * as fs from "node:fs";\nif(fs.constants.F_OK===0)action();',
    'if(process.getBuiltinModule("fs").constants.F_OK===0)action();',
  ]) {
    const source='function action(){console.log("EFFECT");}\n'+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr); assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('console.log("EFFECT");','')]]),'entry.mjs');
    assert.equal(result.ok,!body.includes('Number.'),JSON.stringify(result.diagnostics));
    assert.ok(result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
  for(const source of ['Number.UNRECOGNIZED();','import fs from "node:fs"; fs.constants.UNRECOGNIZED();']) assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('console.log("EFFECT");','')]]),'entry.mjs').ok,false);
});

// verifies: B-08bf4e79
test('registration member lvalues read operate write and evaluate receiver and key once', () => {
  for (const body of [
    'const value={x:9}; value.x+=1; if(value.x===10)action();',
    'const value=[9]; value[0]++; if(value[0]===10)action();',
    'const value={x:9}; let count=0; function receiver(){count+=1;return value;} function key(){count+=1;return "x";} receiver()[key()]+=1; if(count===2 && value.x===10)action();',
    'let stored=9; const value={get x(){return stored;},set x(v){stored=v;}}; value.x+=1; if(stored===10)action();',
    'const value={x:{valueOf(){action();return 9;}}};value.x+=1;',
    'const value={get x(){action();throw Error("stop");}}; try{value.x+=1;}catch{}',
    'const table=new Uint32Array(2); function receive(value){value[0]=9;} receive(table); for(let i=0;i<2;i++){table[i]+=1;} if(table[0]===10)action();',
    'const value={x:9};const prior=value.x++;if(prior===9 && value.x===10)action();',
  ]) {
    const source='function action(){console.log("EFFECT");}\n'+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr); assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('console.log("EFFECT");','')]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration escaped Uint32 storage retains conversion and bounded indices', () => {
  for (const [input, expected] of [['4294967297','1'],['-1','4294967295'],['1.9','1'],['1/0','0'],['0/0','0']]) {
    const body='const table=new Uint32Array(1);const alias=table;table[0]='+input+';if(alias[0]==='+expected+')action();';
    const source='function action(){console.log("EFFECT");}\n'+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr); assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('console.log("EFFECT");','')]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
  const source='function action(){console.log("EFFECT");} const table=new Uint32Array(1);const alias=table;table[0]={valueOf(){action();return 1;}};';
  const actual=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'}); assert.match(actual.stdout,/EFFECT/);
  const result=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('console.log("EFFECT");','')]]),'entry.mjs'); assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')));
});

// verifies: B-08bf4e79
test('registration lexical loop captures retain per iteration cells and var sharing', () => {
  for (const body of [
    'const callbacks=[];for(let i=0;i<2;i++){callbacks.push(()=>i);}if(callbacks[0]()===0 && callbacks[1]()===1)action();',
    'const callbacks=[];for(var i=0;i<2;i++){callbacks.push(()=>i);}if(callbacks[0]()===2 && callbacks[1]()===2)action();',
    'const callbacks=[];for(let i=0;i<3;i++){if(i===1)continue;callbacks.push(()=>i);if(i===2)break;}if(callbacks[0]()===0 && callbacks[1]()===2)action();',
    'const callbacks=[];for(let i=0;i<2;i++){function factory(){return ()=>i;}callbacks.push(factory());}if(callbacks[0]()===0 && callbacks[1]()===1)action();',
  ]) {
    const source='function action(){console.log("EFFECT");}\n'+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr); assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source.replace('console.log("EFFECT");','')]]),'entry.mjs');
    assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
    assert.ok(result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration array branding distinguishes typed aliases unions and copied arrays', async () => {
  assert.notEqual(valueSignature(originValue('sequence',{elements:[]})),valueSignature(originValue('sequence',{elements:[],typed:true})));
  assert.notEqual(valueSignature(originValue('sequence',{elements:[]})),valueSignature(originValue('sequence',{elements:[],iterator:true})));
  for (const body of [
    'const a=new Uint32Array(1);if(!Array.isArray(a))action();',
    'const a=[];if(Array.isArray(a))action();',
    'const a=new Uint32Array(1);const alias=a;if(!Array.isArray(alias))action();',
    'const a={};if(!Array.isArray(a))action();',
    'const a=new Uint32Array(1);if(Array.isArray(Array.from(a)))action();',
    'const a=new Uint32Array(1);if(!Array.isArray(a.slice()) && !Array.isArray(a.map(x=>x)) && !Array.isArray(a.filter(x=>true)))action();',
    'const a=new Uint32Array(1);if(Array.isArray([...a]))action();',
  ]) {
    const source='function action(){} '+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('function action(){}','function action(){console.log("EFFECT");}')],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr);assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,true,body+' '+JSON.stringify(result.diagnostics));
    assert.ok(result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
  for (const condition of ['Array.isArray(a)','!Array.isArray(a)']) {
    const sources=new Map([['entry.mjs','import flag from "external";\nfunction action(){} const a=flag?[]:new Uint32Array(1);if('+condition+')action();']]);
    const result=analyzeRegistrationDemands(sources,'entry.mjs',{externals:new Map([['external',new Map([['default',originValue('Unknown')]])]])});
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),condition);
  }
  for(const condition of ['Array.isArray(value)','!Array.isArray(value)']) {
    const result=analyzeRegistrationDemands(new Map([['entry.mjs','import value from "external";\nfunction action(){} if('+condition+')action();']]),'entry.mjs',{externals:new Map([['external',new Map([['default',originValue('Unknown')]])]])});
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),condition);
  }
  const imported=analyzeRegistrationDemands(new Map([['entry.mjs','import a from "./dep.mjs";\nfunction action(){} if(!Array.isArray(a))action();'],['dep.mjs','export default new Uint32Array(1);']]),'entry.mjs');
  assert.equal(imported.ok,true,JSON.stringify(imported.diagnostics));assert.ok(imported.invocations.some(row=>row.identity.includes(':action@')));
});

// verifies: B-08bf4e79
test('registration updates return converted old and stored new numeric values', () => {
  for(const value of [NaN,-0,undefined,null,true,'1']) {
    const result=updateValues('++',primitive(value));
    assert.ok(Object.is(result.old.value,Number(value)));
    assert.ok(Object.is(result.next.value,Number(value)+1));
  }
  assert.equal(updateValues('++',primitive(1n)),null);
  for(const [input,old] of [['"1"','1'],['true','1'],['false','0'],['null','0'],['undefined','NaN'],['-0','-0'],['2.5','2.5']]) {
    for(const op of ['++','--']) for(const prefix of [false,true]) for(const member of [false,true]) {
      const target=member?'box.x':'x';const setup=member?'const box={x:'+input+'};':'let x='+input+';';
      const update=prefix?op+target:target+op;
      const expected=prefix?'('+old+(op==='++'?'+1':'-1')+')':old;
      const check=expected.includes('NaN')?'result!==result && '+target+'!=='+target:'result==='+expected+' && '+target+'===('+old+(op==='++'?'+1':'-1')+')';
      const body=setup+'const result='+update+';if('+check+')action();';
      const source='function action(){} '+body;
      const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('function action(){}','function action(){console.log("EFFECT");}')],{encoding:'utf8'});
      assert.equal(actual.status,0,actual.stderr);assert.match(actual.stdout,/EFFECT/,body);
      const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
      assert.equal(result.ok,true,body+' '+JSON.stringify(result.diagnostics));assert.ok(result.invocations.some(row=>row.identity.includes(':action@')),body);
    }
  }
  for(const body of [
    'let stored="1",reads=0,writes=0;const box={get x(){reads+=1;return stored;},set x(v){writes+=1;stored=v;}};const old=box.x++;if(old===1 && stored===2 && reads===1 && writes===1)action();',
    'let calls=0;const box={x:"1"};function receiver(){calls+=1;return box;}function key(){calls+=1;return "x";}const old=receiver()[key()]--;if(old===1 && box.x===0 && calls===2)action();',
    'const box={x:{valueOf(){action();return 1;}}};box.x++;',
    'const box={get x(){action();throw Error("stop");}};try{box.x++;}catch{}',
    'let x=1n;const old=x++;if(old===1n)action();',
    'let x=0/0;const old=x++;if(old!==old)action();',
  ]) {
    const source='function action(){} '+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('function action(){}','function action(){console.log("EFFECT");}')],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr);assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration conversion and completion boundaries keep exact normal and abrupt effects', async () => {
  const { binaryValue, unaryValue } = await import('../lib/registration-conversions.mjs');
  const { completion } = await import('../lib/registration-completion.mjs');
  const reject = missing => originValue('Unknown',{missing});
  assert.equal(binaryValue('unrecognized',primitive(1),primitive(2),reject).kind,'Unknown');
  assert.equal(unaryValue('unrecognized',primitive(1),reject).kind,'Unknown');
  assert.throws(()=>completion('unrecognized'),/unrecognized completion/);
  for(const body of [
    'let x="1";x+=2;if(x==="12")action();',
    'let x="1";const old=++x;if(old===2)action();',
    'let x="1";if(`${x}`==="1")action();',
    'const absent=null;if(absent?.x===undefined)action();',
    'function read(){try{return 1;}finally{return 2;}}if(read()===2)action();',
    'function read(){try{throw Error("stop");}catch{return 2;}finally{}}if(read()===2)action();',
    'import {test,describe} from "node:test";\ntest("leaf",{skip:action()},()=>{});',
    'const box={toString(){action();return "1";}};`${box}`;',
    'const box={valueOf(){action();return 1;}};if(box==1){}',
  ]) {
    const source='function action(){}\n'+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('function action(){}','function action(){console.log("EFFECT");}')],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr);assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    if (!body.includes('toString') && !body.includes('valueOf')) assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration active call ownership replays captured writes and refuses recursive effect obligations', () => {
  for(const body of [
    'let count=0;function write(){count+=1;return count;}write();if(write()===2)action();',
    'let count=0;function write(){count+=1;}const callback=()=>write();callback();callback();if(count===2)action();',
    'function read(n,cb){if(n===0){cb();return 1;}return read(n-1,cb);}read(2,action);',
    'function read(n){if(n<=0)return 1;return read(n-1);}if(read(2)===1)action();',
  ]) {
    const source='function action(){} '+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('function action(){}','function action(){console.log("EFFECT");}')],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr);assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.equal(result.ok,true,JSON.stringify(result.diagnostics));assert.ok(result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
  for(const source of ['function recurse(){return recurse();}recurse();','let count=0;function recurse(n){count++;if(n<=0)return count;return recurse(n-1);}recurse(2);','function recurse(){return recurse();}recurse()();']) {
    assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs',{limit:100}).ok,false,source);
  }
  const first=analyzeRegistrationDemands(new Map([['entry.mjs','function read(){return 1;}read();']]),'entry.mjs');
  const replaced=analyzeRegistrationDemands(new Map([['entry.mjs','function read(){Function("return 1");}read();']]),'entry.mjs');
  assert.equal(first.ok,true);assert.equal(replaced.ok,false);
});

// verifies: B-08bf4e79, B-a3669d30
test('registration closed native families retain actual effects and reject unknown recipients', async () => {
  for(const body of [
    'const box={get x(){action();return 1;}};Object.values(box);',
    'const box={get x(){action();return 1;}};Reflect.get(box,"x");',
    'if(Number("1")===1 && String(2)==="2" && Boolean(1))action();',
    'process.on("exit",action);',
    'const box={valueOf(){action();return 1;}};Number(box);',
  ]) {
    const source='function action(){} '+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('function action(){}','function action(){console.log("EFFECT");}')],{encoding:'utf8'});
    assert.equal(actual.status,0,actual.stderr);assert.match(actual.stdout,/EFFECT/);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    if (!body.includes('valueOf')) assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
  const { invokeReflection, invokePrimitives, invokeAmbient, invokeCollections } = await import('../lib/registration-invocations.mjs');
  const { NativeOrigins } = await import('../lib/registration-native.mjs');
  const reject = why => originValue('Unknown',{missing:why});
  const callback = () => primitive(undefined);
  const retrieve = () => primitive(undefined);
  const native = new NativeOrigins({});
  const record=originValue('record',{properties:new Map()});
  assert.equal(invokeReflection({identity:'Object.assign'},[record,originValue('record',{properties:new Map(),invalidated:true})],reject,callback,retrieve,native,0).kind,'Unknown');
  assert.equal(invokeReflection({identity:'Object.getPrototypeOf'},[originValue('Unknown')],reject,callback,retrieve,native,0).kind,'Unknown');
  assert.equal(invokePrimitives({identity:'String'},[originValue('record',{properties:new Map([['valueOf',originValue('callable')]])})],reject,()=>primitive(undefined)).kind,'Unknown');
  assert.equal(invokeAmbient({identity:'process.on'},[primitive('unsupported'),originValue('callable')],reject,callback).kind,'Unknown');
  assert.equal(invokeCollections({identity:'Array.from'},[originValue('Unknown')],reject,callback,retrieve,0).kind,'Unknown');
  assert.throws(()=>native.inventory('unknown'),/unsupported native inventory/);
  for(const source of ['Reflect.get({},unknown);','Number(unknown);','process.on("unsupported",()=>{});','Array.from(unknown);']) assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs').ok,false,source);
});

// verifies: B-08bf4e79
test('registration native state siblings preserve effects or explicitly refuse every family', () => {
  const cases={
 slice:'const a=[1,2].slice(1); if(a[0]===2)action();',
 typedSlice:'const a=new Uint32Array(2); a[1]=2; const b=a.slice(1); if(b[0]===2)action();',
 unshift:'const a=[1]; a.unshift(2); if(a[0]===2)action();',
 pop:'const a=[1,2]; a.pop(); if(a.length===1)action();',
 shift:'const a=[1,2]; a.shift(); if(a[0]===2)action();',
 sort:'const a=[2,1]; a.sort(); if(a[0]===1)action();',
 compareSort:'const a=[2,1]; a.sort((x,y)=>x-y); if(a[0]===1)action();',
 mapKey:'const m=new Map(); m.set("x",1); if(m.get("x")===1)action();',
 mapInit:'const m=new Map([["x",1]]); if(m.get("x")===1)action();',
 setDelete:'const s=new Set([1]); s.delete(1); if(!s.has(1))action();',
 setEntries:'const s=new Set([1]); for(const pair of s.entries())if(pair[0]===1)action();',
 setNaN:'const n=Number("x"); const s=new Set([n]); if(s.has(n))action();',
 missingDescriptor:'const d=Object.getOwnPropertyDescriptor({},"x"); if(d===undefined)action();',
 inheritedDescriptor:'const d=Object.getOwnPropertyDescriptor({},"toString"); if(d===undefined)action();',
 assignSetter:'let n=0; const o={set x(v){n++;}}; Object.assign(o,{x:1}); if(n===1)action();',
 callableLength:'function f(x){} if(f.length===1)action();',
 callableName:'function f(){} if(f.name==="f")action();',
 matchAllBrand:'const a="ab".matchAll(/./g); if(!Array.isArray(a))action();',
 iteratorLive:'const a=[1]; const i=a.values(); a.push(2); for(const n of i)if(n===2)action();',
 iteratorConsume:'const a=[1].values(); const b=Array.from(a); const c=Array.from(a); if(c.length===0)action();',
 sliceGetter:'const a=[1,2]; const from={valueOf(){action();return 1;}}; a.slice(from);',
 arrayFromCallback:'const a=[1,2]; const out=Array.from(a,(v,i)=>{if(i===0)a.push(3);return v;}); if(out.length===3)action();',
 mapCallbackMutation:'const a=[1,2]; const b=a.map((v,i)=>{if(i===0)a[1]=3;return v;}); if(b[1]===3)action();',
 mapAbrupt:'try { [1].map(()=>{throw Error("x");}); } catch {action();}',
};
  for (const [name, body] of Object.entries(cases)) {
    const source='function action(){}\n'+body;
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('action(){}','action(){console.log("EFFECT");}')],{encoding:'utf8'});
    assert.equal(actual.status,0,name+actual.stderr);assert.match(actual.stdout,/EFFECT/,name);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),name);
  }
});

// verifies: B-08bf4e79
test('registration iterator and key siblings retain consumption branding and metadata alternatives', () => {
  for (const body of [
    'const i=[1,2].values(); for(const n of i){break;} const a=Array.from(i); if(a.length===1&&a[0]===2)action();',
    'const i=[1].values();const alias=i; Array.from(alias);if(Array.from(i).length===0)action();',
    'const i="ab".matchAll(/./g);Array.from(i);if(Array.from(i).length===0)action();',
    'const a=[1];const i=a.entries();a.unshift(2);for(const pair of i)if(pair[1]===2)action();',
    'const a=[1];const b=Array.from(a,(v,i)=>{if(i===0)a.push(2);return v;});if(b.length===2)action();',
    'const key={};const m=new Map([[key,1]]);if(m.get(key)===1)action();',
    'const m=new Map([[-0,1]]);if(m.get(0)===1)action();',
    'const s=new Set([NaN]);if(s.has(NaN))action();',
    'const f=(x=1,...rest)=>{};if(f.length===0)action();',
    'const f=()=>{};if(f.name==="f")action();',
    'function f(a,b){}const g=f.bind(null,1);if(g.length===1&&g.name==="bound f")action();',
    'if(Array.from.length===1&&Array.from.name==="from")action();',
    'const a=new Uint32Array(2);a[1]=2;if(!Array.isArray(a.slice(1)))action();',
    'const a=[10,2];a.sort();if(a[0]===10)action();',
    'const a=[2,1];a.sort(()=>{action();return 0;});',
    'const a=[{toString(){action();return "a";}}];a.sort();',
  ]) {
    const result=analyzeRegistrationDemands(new Map([['entry.mjs','function action(){}\n'+body]]),'entry.mjs');
    assert.ok(!result.ok || result.invocations.some(row=>row.identity.includes(':action@')),body);
  }
});

// verifies: B-08bf4e79
test('registration nested consumers observe shared cursors and sequence alternatives never concatenate', async () => {
  const {sequenceValues,scalar}=await import('../lib/registration-origins.mjs');
  const finite=originValue('sequence',{iterator:true,cursor:0,elements:[primitive(1)]});
  assert.equal([...sequenceValues(finite)].length,1);assert.deepEqual([...sequenceValues(finite)],[]);
  const iterator=originValue('sequence',{iterator:true,cursor:0,elements:[primitive(1)],element:scalar('number')});
  let yields=0;for(const value of sequenceValues(iterator)){yields++;[...sequenceValues(iterator)];}
  assert.equal(yields,1);assert.equal(iterator.cursor,Infinity);
  const tail=originValue('sequence',{iterator:true,cursor:0,elements:[],element:scalar('number')});
  let tails=0;for(const value of sequenceValues(tail)){tails++;assert.deepEqual([...sequenceValues(tail)],[]);}
  assert.equal(tails,1);

  const cases=[
  "const i=[1,2].values();const a=Array.from(i,x=>{Array.from(i);return x;});if(a.length===1)action();",
  "const i=[1,2].values();let n=0;for(const x of i){n++;Array.from(i);}if(n===1)action();",
  "const i=[1,2].values();const a=Array.from(i,x=>{[...i];return x;});if(a.length===1)action();",
  "let n=0;for(const x of (process.env.WORK76_FLAG?\"ab\":\"cd\").matchAll(/./g))n++;if(n===2)action();",
  "const i=\"ab\".matchAll(/./g);const a=Array.from(i,x=>{Array.from(i);return x;});if(a.length===1)action();",
  "const i=[1,2].values();const j=i;let n=0;for(const x of i){n++;[...j];}if(n===1)action();",
  "const i=[1,2,3].values();let n=0;for(const x of i){n++;for(const y of i)break;}if(n===2)action();",
  "const a=[...(process.env.WORK76_FLAG?\"ab\":\"cd\").matchAll(/./g)];if(a.length===2)action();",
  "let n=0;for(const x of (process.env.WORK76_FLAG?\"abc\":\"de\").matchAll(/./g))n++;if(n===2)action();",
  "let n=0;for(const x of (process.env.WORK76_FLAG?[1,2]:[3,4]))n++;if(n===2)action();",
  "const a=[1,2];let n=0;for(const x of a){n++;Array.from(a);}if(n===2)action();",
  "const a=[1,2];const b=Array.from(a,x=>{Array.from(a);return x;});if(b.length===2)action();",
  "let n=0;for(const x of (process.env.WORK77_FLAG?[1,2]:[3,4]))n++;if(n===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2]:[3,4]);let n=0;for(const x of i)n++;if(n===2)action();",
  "let n=0;for(const x of (process.env.WORK77_FLAG?[1,2,3]:[3,4]))n++;if(n===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2,3]:[3,4]);let n=0;for(const x of i)n++;if(n===2)action();",
  "const a=[...(process.env.WORK77_FLAG?[1,2]:[3,4])];if(a.length===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2]:[3,4]);const a=[...i];if(a.length===2)action();",
  "const a=[...(process.env.WORK77_FLAG?[1,2,3]:[3,4])];if(a.length===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2,3]:[3,4]);const a=[...i];if(a.length===2)action();",
  "let n=0;for(const x of (process.env.WORK77_FLAG?[1,2].values():[3,4].values()))n++;if(n===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2].values():[3,4].values());let n=0;for(const x of i)n++;if(n===2)action();",
  "let n=0;for(const x of (process.env.WORK77_FLAG?[1,2,3].values():[3,4].values()))n++;if(n===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2,3].values():[3,4].values());let n=0;for(const x of i)n++;if(n===2)action();",
  "const a=[...(process.env.WORK77_FLAG?[1,2].values():[3,4].values())];if(a.length===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2].values():[3,4].values());const a=[...i];if(a.length===2)action();",
  "const a=[...(process.env.WORK77_FLAG?[1,2,3].values():[3,4].values())];if(a.length===2)action();",
  "const i=(process.env.WORK77_FLAG?[1,2,3].values():[3,4].values());const a=[...i];if(a.length===2)action();",
  "let n=0;for(const x of (process.env.WORK77_FLAG?\"ab\".matchAll(/./g):\"cd\".matchAll(/./g)))n++;if(n===2)action();",
  "const i=(process.env.WORK77_FLAG?\"ab\".matchAll(/./g):\"cd\".matchAll(/./g));let n=0;for(const x of i)n++;if(n===2)action();",
  "let n=0;for(const x of (process.env.WORK77_FLAG?\"abc\".matchAll(/./g):\"cd\".matchAll(/./g)))n++;if(n===2)action();",
  "const i=(process.env.WORK77_FLAG?\"abc\".matchAll(/./g):\"cd\".matchAll(/./g));let n=0;for(const x of i)n++;if(n===2)action();",
  "const a=[...(process.env.WORK77_FLAG?\"ab\".matchAll(/./g):\"cd\".matchAll(/./g))];if(a.length===2)action();",
  "const i=(process.env.WORK77_FLAG?\"ab\".matchAll(/./g):\"cd\".matchAll(/./g));const a=[...i];if(a.length===2)action();",
  "const a=[...(process.env.WORK77_FLAG?\"abc\".matchAll(/./g):\"cd\".matchAll(/./g))];if(a.length===2)action();",
  "const i=(process.env.WORK77_FLAG?\"abc\".matchAll(/./g):\"cd\".matchAll(/./g));const a=[...i];if(a.length===2)action();"
];
  cases.push(...[
  "const left=[1,2];const right=[3,4];const i=process.env.WORK77_FLAG?left:right;let n=0;for(const x of i)n++;if(n===2)action();",
  "const left=[1,2,3];const right=[3,4];const i=process.env.WORK77_FLAG?left:right;let n=0;for(const x of i)n++;if(n===2)action();",
  "const left=[1,2];const right=[3,4];const i=process.env.WORK77_FLAG?left:right;const a=[...i];if(a.length===2)action();",
  "const left=[1,2,3];const right=[3,4];const i=process.env.WORK77_FLAG?left:right;const a=[...i];if(a.length===2)action();",
  "const left=[1,2].values();const right=[3,4].values();const i=process.env.WORK77_FLAG?left:right;let n=0;for(const x of i)n++;if(n===2)action();",
  "const left=[1,2,3].values();const right=[3,4].values();const i=process.env.WORK77_FLAG?left:right;let n=0;for(const x of i)n++;if(n===2)action();",
  "const left=[1,2].values();const right=[3,4].values();const i=process.env.WORK77_FLAG?left:right;const a=[...i];if(a.length===2)action();",
  "const left=[1,2,3].values();const right=[3,4].values();const i=process.env.WORK77_FLAG?left:right;const a=[...i];if(a.length===2)action();",
  "const left=\"ab\".matchAll(/./g);const right=\"cd\".matchAll(/./g);const i=process.env.WORK77_FLAG?left:right;let n=0;for(const x of i)n++;if(n===2)action();",
  "const left=\"abc\".matchAll(/./g);const right=\"cd\".matchAll(/./g);const i=process.env.WORK77_FLAG?left:right;let n=0;for(const x of i)n++;if(n===2)action();",
  "const left=\"ab\".matchAll(/./g);const right=\"cd\".matchAll(/./g);const i=process.env.WORK77_FLAG?left:right;const a=[...i];if(a.length===2)action();",
  "const left=\"abc\".matchAll(/./g);const right=\"cd\".matchAll(/./g);const i=process.env.WORK77_FLAG?left:right;const a=[...i];if(a.length===2)action();"
]);
  for(const body of cases) {
    const source='function action(){}\n'+body;
    const env={...process.env,WORK76_FLAG:'',WORK77_FLAG:''};
    const actual=spawnSync(process.execPath,['--input-type=module','-e',source.replace('action(){}','action(){console.log("EFFECT");}')],{encoding:'utf8',env});
    assert.equal(actual.status,0,body+actual.stderr);assert.match(actual.stdout,/EFFECT/,body);
    const result=analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
    assert.ok(!result.ok||result.invocations.some(row=>row.identity.includes(':action@')),body);
    if(!body.includes('process.env')) assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
  }
});

// verifies: B-08bf4e79, B-a3669d30
test('registration literal dynamic helpers retain module evaluation and demanded callbacks', async () => {
  for (const entry of [
    'const { run } = await import("./helper.mjs"); run();',
    'const helpers = await import("./helper.mjs"); const alias = helpers.run; alias();',
    'import "./helper.mjs";\nconst { run } = await import("./bridge.mjs"); run();',
  ]) {
    const sources = new Map([
      ['entry.mjs', entry],
      ['helper.mjs', 'export const observed = [];\nfunction action() { observed.push("EFFECT"); }\nexport function run() { action(); }'],
      ['bridge.mjs', 'export { run } from "./helper.mjs";'],
    ]);
    const result = analyzeRegistrationDemands(sources, 'entry.mjs');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.evaluations.filter(module => module === 'helper.mjs').length, 1);
    assert.ok(result.invocations.some(item => item.identity.includes('action')), entry);
    const { writeFileSync, rmSync } = await import('node:fs');
    const { join } = await import('node:path');
    const directory = fixtureDir('gdd-dynamic-helper-');
    try {
      for (const [path, source] of sources) writeFileSync(join(directory, path), source);
      writeFileSync(join(directory, 'entry.mjs'), entry + '\nconsole.log(JSON.stringify((await import("./helper.mjs")).observed));');
      const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
      const actual = spawnSync(process.execPath, [join(directory, 'entry.mjs')], { env, encoding: 'utf8' });
      assert.equal(actual.status, 0, actual.stderr);
      assert.equal(actual.stdout.trim(), '["EFFECT"]');
    } finally { rmSync(directory, { recursive: true, force: true }); }
    const hidden = new Map(sources);
    hidden.set('helper.mjs', 'export function run() { eval("hidden effect"); }');
    assert.equal(analyzeRegistrationDemands(hidden, 'entry.mjs').ok, false, entry);
  }
  for (const source of ['import("./helper.mjs");', 'const target = "./helper.mjs"; await import(target);', 'await import("unresolved-package");']) {
    assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs').ok, false, source);
  }
  for (const hook of ['before', 'after', 'beforeEach', 'afterEach']) {
    const source = `const { ${hook}: hook } = await import('node:test'); hook(() => { action(); }); function action() {}`;
    const result = analyzeRegistrationDemands(new Map([['entry.mjs', source]]), 'entry.mjs');
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.invocations.some(item => item.identity.includes('action')), hook);
    assert.equal(analyzeRegistrationDemands(new Map([['entry.mjs', source.replace('action();', 'eval("hidden");')]]), 'entry.mjs').ok, false);
  }
});

// verifies: B-08bf4e79, B-a3669d30
test('registration module namespaces retain canonical keys and distinct memo contexts', async () => {
  const { writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const prefixes = [
    'const a=await import("./helper.mjs");\nconst b=await import("./helper.mjs");',
    'import * as a from "./helper.mjs";\nconst b=await import("./helper.mjs");',
    'import * as a from "./helper.mjs";\nimport { ns as b } from "./bridge.mjs";',
    'const a=await import("./helper.mjs");\nconst bridge=await import("./bridge.mjs");\nconst b=bridge.ns;',
  ];
  const bodies = [
    'const m=new Map([[a,1]]); if(m.has(b)&&m.get(b)===1&&m.delete(b)&&!m.has(a))action();',
    'const m=new Set([a]); if(m.has(b)&&m.delete(b)&&!m.has(a))action();',
    'const m=new WeakMap([[a,1]]); if(m.has(b)&&m.get(b)===1&&m.delete(b)&&!m.has(a))action();',
  ];
  const entries = prefixes.flatMap(prefix => bodies.map(body => prefix+'\nfunction action(){}\n'+body));
  entries.push('const a=await import("./helper.mjs");\nconst b=await import("./other.mjs");\nconst m=new Map([[b,1]]);\nfunction action(){}\nfunction run(ns){if(m.has(ns))action();}\nrun(a);run(b);');
  entries.push('const a=await import("./helper.mjs");\nconst b=await import("./other.mjs");\nconst m=new Set([a]);\nfunction action(){}\nif(!m.has(b)&&!m.delete(b)&&m.has(a)&&a.count===1)action();');
  for (const entry of entries) {
    const sources = new Map([['entry.mjs',entry],['helper.mjs','export let count=0;\ncount++;'],['other.mjs','export const count=1;'],['bridge.mjs','export * as ns from "./helper.mjs";']]);
    const directory=fixtureDir('gdd-namespace-keys-');
    try {
      for(const [path,source] of sources)writeFileSync(join(directory,path),source.replace('action(){}','action(){console.log("EFFECT");}'));
      const env={...process.env};delete env.NODE_TEST_CONTEXT;
      const actual=spawnSync(process.execPath,[join(directory,'entry.mjs')],{encoding:'utf8',env,timeout:hostPlatformAdapter().subprocessTimeoutMs(5000)});
      assert.equal(actual.status,0,actual.stderr);assert.equal(actual.stdout.trim(),'EFFECT',entry);
      const result=analyzeRegistrationDemands(sources,'entry.mjs');
      assert.equal(result.ok,true,JSON.stringify(result.diagnostics));
      assert.ok(result.invocations.some(row=>row.identity.includes(':action@')),entry);
      assert.equal(result.evaluations.filter(module=>module==='helper.mjs').length,1);
    } finally {rmSync(directory,{recursive:true,force:true});}
  }
});

// verifies: B-08bf4e79, B-a3669d30
test('registration dynamic then exports refuse assimilation while static and noncallable controls remain ordinary', async () => {
  const {writeFileSync,rmSync}=await import('node:fs');const {join}=await import('node:path');
  const helpers=[
    'export function then(resolve){console.log("THEN");resolve({ok:true});}',
    'export function then(resolve,reject){console.log("THEN");reject(new Error("rejected"));}',
    'export { then } from "./origin.mjs";',
    'export const then=process.env.UNKNOWN_THEN?()=>{}:1;',
    'export const then=1;\nexport const ok=true;',
    'export const then={};\nexport const ok=true;',
  ];
  for(const [index,helper]of helpers.entries())for(const dynamic of [true,false]){
    const entry=(dynamic?'const ns=await import("./helper.mjs");':'import * as ns from "./helper.mjs";')+'\nfunction action(){}\nif(ns.ok===true)action();';
    const sources=new Map([['entry.mjs',entry],['helper.mjs',helper],['origin.mjs','export function then(resolve){console.log("THEN");resolve({ok:true});}']]);
    const directory=fixtureDir('gdd-module-then-');
    try{
      for(const [path,source]of sources)writeFileSync(join(directory,path),source.replace('action(){}','action(){console.log("EFFECT");}'));
      const env={...process.env};delete env.NODE_TEST_CONTEXT;delete env.UNKNOWN_THEN;
      const actual=spawnSync(process.execPath,[join(directory,'entry.mjs')],{encoding:'utf8',env,timeout:hostPlatformAdapter().subprocessTimeoutMs(5000)});
      assert.equal(actual.status,dynamic&&index===1?1:0,actual.stderr);
      assert.equal(actual.stdout.includes('THEN'),dynamic&&index<3);
      assert.equal(actual.stdout.includes('EFFECT'),index>=4||dynamic&&[0,2].includes(index));
      const result=analyzeRegistrationDemands(sources,'entry.mjs');
      if(dynamic&&index<4){assert.equal(result.ok,false,helper);assert.ok(result.diagnostics.some(row=>row.missing.includes('then assimilation')),JSON.stringify(result.diagnostics));}
      else {assert.equal(result.ok,true,JSON.stringify(result.diagnostics));assert.equal(result.invocations.some(row=>row.identity.includes(':action@')),index>=4);}
    }finally{rmSync(directory,{recursive:true,force:true});}
  }
});
