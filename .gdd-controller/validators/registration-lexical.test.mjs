// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { splitDeclarations } from '../lib/declarations.mjs';
import { registrationNames, registrationLexicalBindings } from '../lib/registration-modules.mjs';
import { registrationSites } from '../lib/registration-sites.mjs';
import { analyzeRegistrationDemands } from '../lib/registration-demand.mjs';
import { IdentityParser, sourceTokens } from '../lib/registration-parser.mjs';
import { testCaseRegistrations } from '../lib/anchors.mjs';

const examples = [
  {
    "path": ".gdd-controller/validators/gdd-work-decisions.test.mjs",
    "line": 456,
    "title": "work add --kind defect against a satisfied goal reopens it to active using only --actor, and next picks the new work up immediately",
    "reason": "member identity",
    "hash": "a9132cb6f2995b1b5f6f9faa6921987db115d95c2dd60a66134676539dfe47f5"
  },
  {
    "path": ".gdd-controller/validators/gdd-work-decisions.test.mjs",
    "line": 523,
    "title": "a full defect-driven reopen/close cycle does not weaken goal amend's or goal accept's approval requirement",
    "reason": "member identity",
    "hash": "61ba9277ec6b0ded2991cd06b0f8dc64fa1b0a97c3730f98e794c08023fe8451"
  },
  {
    "path": ".gdd-controller/validators/testruns-runtime-binding.test.mjs",
    "line": 334,
    "title": "Node reporter completes root hook failures without inventing registrations",
    "reason": "lexical formal boundary",
    "hash": "ac19b9d81b730644dc074b24c1e2f040cba3b0bec10ccee6e607adcd5a871b2e"
  }
];

for (const example of examples) {
  // verifies: B-08bf4e79, B-3a4c8236
  test('registration lexical admission preserves repository declaration: ' + example.title, () => {
    const source = readFileSync(new URL('../../' + example.path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const split = splitDeclarations(source, example.path);
    assert.equal(split.ok, true);
    const decl = split.declarations.find(row => row.start_line <= example.line && row.end_line >= example.line);
    assert.equal(createHash('sha256').update(decl.analysisText).digest('hex'), example.hash);
    const names = registrationNames(split.declarations);
    const lexical = registrationLexicalBindings(decl.analysisText, names);
    assert.equal(lexical.ok, true, lexical.reason);
    const sites = registrationSites(decl, names);
    assert.deepEqual(sites.map(row => [row.title, row.metadata_valid]), [[example.title, true]]);
  });
}

function demand(body) {
  return analyzeRegistrationDemands(new Map([['entry.mjs', body]]), 'entry.mjs');
}

// verifies: B-08bf4e79, B-3a4c8236, B-a9862008
test('anonymous class arguments preserve whole-file registration identity', () => {
  // WORK9 preserved runtime inventories, including the former computed registrations.
  // The gdd family was split across cohesive domain files so the runner can run them in parallel.
  for (const [files, count, titlesHash] of [
    [['carried-source-locks'], 22, '023fe09de3e26d00e088fc1f1002408262609e80d03054c569cbf1f2376dd0a1'],
    [[
      'gdd',
      'gdd-goals',
      'gdd-ideas-plans',
      'gdd-releases',
      'gdd-behaviors',
      'gdd-findings-carry',
      'gdd-findings-fanout',
      'gdd-work-decisions',
      'gdd-certify',
    ], 355, '9fdd0e5325e174bdc076a0be6bcb5d785a3073e9249fb63456d665a226f708d6'],
  ]) {
    const sites = [];
    for (const file of files) {
      const path = `.gdd-controller/validators/${file}.test.mjs`;
      const source = readFileSync(new URL('../../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      const split = splitDeclarations(source, path);
      assert.equal(split.ok, true);
      const names = registrationNames(split.declarations);
      const bindings = registrationLexicalBindings(source, names);
      assert.equal(bindings.ok, true, `${file}: ${bindings.reason}`);
      sites.push(...split.declarations.flatMap(decl => testCaseRegistrations(decl, split.declarations)));
    }
    assert.equal(sites.length, count);
    assert.equal(createHash('sha256').update(JSON.stringify(sites.map(site => site.title).sort())).digest('hex'), titlesHash);
    assert.ok(sites.every(site => site.metadata_valid), JSON.stringify(sites.filter(site => !site.metadata_valid)));
  }
});

// verifies: B-08bf4e79
test('anonymous class argument grammar reuses declarations and refuses unknown transfers', () => {
  for (const body of ['{}', '{ constructor(value) { this.value=value; } method() { return this.value; } }', 'extends Error {}']) {
    const declaration = new IdentityParser(sourceTokens(`class Local ${body}`)).statement().init;
    const parser = new IdentityParser(sourceTokens(`consume(class ${body}, () => {});`));
    const call = parser.statement();
    assert.equal(parser.at, parser.tokens.length);
    assert.equal(call.type, 'call');
    assert.deepEqual(JSON.parse(JSON.stringify(call.args[0], (key, value) => ['span', 'pos', 'end'].includes(key) ? undefined : value)),
      JSON.parse(JSON.stringify(declaration, (key, value) => ['span', 'pos', 'end'].includes(key) ? undefined : value)));
    const source = `import test from 'node:test'; test('outer', () => { const value=consume(class ${body}); });`;
    const bindings = registrationLexicalBindings(source, new Set(['test']));
    assert.equal(bindings.ok, true, bindings.reason);
  }
  const fields = "class { goal={status:'active'}; node() { return this.goal; } }";
  const fieldBindings = registrationLexicalBindings(`const value=consume(${fields}); test('outer', () => {});`, new Set(['test']));
  assert.equal(fieldBindings.ok, true, fieldBindings.reason);
  for (const [value, reason] of [['class { field=eval("unsafe"); }', 'class instance field effects'], [fields, 'class instance field effects'],
    ['class Named {}', 'named class expression transfer'], ['class { static { eval("unsafe"); } }', 'class static initialization effects']]) {
    const result = demand(`const value=${value};`);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some(row => row.missing.includes(reason)), JSON.stringify(result.diagnostics));
  }
  for (const value of ['class { [unknown]() {} }', 'class {} unknown', 'class { field=1 unknown; }', 'class { static value=unknown; }']) {
    const source = `const value=consume(${value}); test('outer', () => {});`;
    assert.equal(registrationLexicalBindings(source, new Set(['test'])).ok, false, value);
  }
  assert.equal(demand('const value=class extends unknown {};').ok, false);
  for (const source of ["consume(1, 'ordinary', () => {});", 'class Local { method() { return 1; } }', 'const value={method() { return 1; }};']) {
    const parser = new IdentityParser(sourceTokens(source));
    assert.ok(parser.statements().every(node => node.type !== 'unknown'), source);
  }
});

// verifies: B-08bf4e79
test('optional computed members retain key effects and nullish short circuit', () => {
  for (const receiver of ['null', 'undefined']) {
    const result = demand(`const receiver = ${receiver}; receiver?.[eval('unsafe')];`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  }
  for (const receiver of ['{}', "{value:1}"]) {
    const result = demand(`const receiver = ${receiver}; receiver?.[eval('unsafe')];`);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.length);
  }
  const effect = demand("import test from 'node:test';\nlet key='before';\nconst object={value:1};\nobject?.[(key='after','value')];\ntest(key,()=>{});");
  assert.equal(effect.ok, true, JSON.stringify(effect.diagnostics));
  for (const [receiver, expected] of [['null', 'before'], ['undefined', 'before'], ['{value:1}', 'after']]) {
    const result = demand(`let key='before';\nconst receiver=${receiver};\nreceiver?.[(key='after','value')];\nif(key!=='${expected}') eval('unsafe');`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  }
  assert.equal(demand("const object={value:1}; object?.['value'];").ok, true);
  const alternative = demand("let key='before';\nconst receiver=process.env.CHOICE ? null : {value:1};\nreceiver?.[(key='after','value')];\nif(key==='before') eval('unsafe');");
  assert.equal(alternative.ok, false);
  assert.ok(alternative.diagnostics.some(row => /evaluator/.test(row.missing)));
});

// verifies: B-08bf4e79, B-3a4c8236
test('generator lexical admission keeps invocation iteration delegation and computed identities closed', () => {
  assert.equal(demand('async function* source(){yield data}').ok, true);
  for (const body of [
    'function* source(){yield 1} source();',
    'async function* source(){yield 1} source();',
    'function* source(){yield* unknown} source();',
    'async function* source(){yield 1} for await(const chunk of source()){void chunk;}',
    'function* source(){yield 1} for(const chunk of source()){void chunk;}',
    "import * as runner from 'node:test';\nrunner?.[unknown]('hidden',()=>{});",
  ]) {
    const result = demand(body);
    assert.equal(result.ok, false, body);
    assert.ok(result.diagnostics.length, body);
  }
  const source = "import test from 'node:test'; test('outer', async()=>{async function* source(){yield 1} for await(const test of source()){test('hidden',()=>{});}});";
  const split = splitDeclarations(source, 'cases.test.mjs');
  const names = registrationNames(split.declarations);
  const sites = split.declarations.flatMap(decl => registrationSites(decl,names));
  assert.ok(sites.every(row=>!row.metadata_valid));
});
