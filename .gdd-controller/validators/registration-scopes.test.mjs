// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { splitDeclarations } from '../lib/declarations.mjs';
import { registrationNames, registrationLexicalBindings } from '../lib/registration-modules.mjs';
import { analyzeRegistrationDemands } from '../lib/registration-demand.mjs';
import { registrationSites } from '../lib/registration-sites.mjs';
import { sourceTokens, IdentityParser } from '../lib/registration-parser.mjs';

function sites(source) {
  const split = splitDeclarations(source, 'cases.test.mjs');
  assert.equal(split.ok, true);
  const names = registrationNames(split.declarations);
  return split.declarations.flatMap(decl => registrationSites(decl, names));
}

// verifies: B-f73707b0, B-08bf4e79, B-bb4b7de4
test('grouped registrations retain expression keyword prefixes and local ownership', () => {
  for (const keyword of ['await', 'return', 'throw', 'yield', 'void', 'typeof', 'delete']) {
    const source = `import test from 'node:test';
test('outer', ${keyword === 'yield' ? 'function* ()' : 'async () =>'} {
  // verifies: none -- Independently explained first registration
  ${keyword} ((test))('first', () => {});
  // verifies: none -- Independently explained second registration
  (test)('second', () => {});
});`;
    const rows = sites(source);
    assert.deepEqual(rows.map(row => row.title), ['outer', 'first', 'second'], keyword);
    assert.ok(rows.every(row => row.metadata_valid), keyword);
    assert.equal(rows[1].none_reason, 'Independently explained first registration', keyword);
    assert.equal(rows[2].none_reason, 'Independently explained second registration', keyword);
  }
  for (const callee of ['holder', 'holder.return', 'holder.void', 'holder.await', 'holder?.return', 'holder[key]', 'holder()', 'new']) {
    assert.deepEqual(sites(`import test from 'node:test';\n${callee}(test)('helper', () => {});`), [], callee);
  }
});

// verifies: B-f73707b0, B-3a4c8236, B-08bf4e79, B-b2f81460, B-53ccee58
test('CLI binds grouped return and unary registrations with their explanations', t => {
  const {workspace, cli, goal} = scopeFixture(t);
  const reason = 'Expression registration infrastructure explanation';
  cli(['work', 'add', '--goal', goal, '--title', 'Record grouped registration explanations', '--kind', 'engineering', '--capability', 'implement', '--satisfies', 'SC-0001']);
  cli(['work', 'start', '--goal', goal, '--node', 'WORK-0001']);
  for (const form of [
    `(function () { return (test)('case', () => {}); })();`,
    `(() => { return ((test))('case', () => {}); })();`,
    `void (test)('case', () => {});`,
    `typeof (test)('case', () => {});`,
    `delete (test)('case', () => {});`,
  ]) {
    writeFileSync(join(workspace, 'cases.test.mjs'), `import test from 'node:test';\n// verifies: none -- ${reason}\n${form}\n`);
    const audit = cli(['audit', '--anchors', '--path', 'cases.test.mjs']);
    assert.deepEqual(audit.test_unverified, [], form);
    assert.deepEqual(audit.test_verifies_none.map(row => row.reason), [reason], form);
    if (form.startsWith('(function')) cli(['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goal, '--node', 'WORK-0001', '--changed', 'cases.test.mjs', '--reused', 'none|Isolated fixture exercises grouped registration ownership']);
    const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
    const brief = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', workspace, 'certify', 'brief', '--goal', goal]), {encoding:'utf8'});
    assert.equal(brief.status, 0, brief.stdout + brief.stderr);
    assert.match(brief.stdout, /Tests verifying no behavior:/);
    assert.ok(brief.stdout.includes(reason), form);
    for (const fail of [false, true]) {
      writeFileSync(join(workspace, 'cases.test.mjs'), `import test from 'node:test';\n// verifies: none -- ${reason}\n${form.replace('() => {}', fail ? "() => { throw new Error('grouped regression'); }" : '() => {}')}\n`);
      const whole = cli(['test', 'all'], false);
      assert.equal(whole.passed, !fail, form + JSON.stringify(whole));
      const instances = whole.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
      assert.deepEqual(instances.map(row => [row.binding.status, row.binding.source?.none_reason]), [['bound', reason]], form);
    }
    writeFileSync(join(workspace, 'cases.test.mjs'), `import test from 'node:test';\n// verifies: none -- ${reason}\n${form}\n`);
    const targeted = cli(['test', 'run', '--goal', goal], false);
    if (targeted.ok && targeted.whole_files?.some(row => row.path === 'cases.test.mjs' && !row.proved)) {
      // An unproved file runs whole (B-53ccee58): nothing in it is selected by title, and every instance it reports must pass.
      assert.equal(targeted.passed, true, form + JSON.stringify(targeted));
      assert.deepEqual(targeted.tests, [], form);
    } else if (targeted.ok) {
      assert.equal(targeted.passed, true, form + JSON.stringify(targeted));
      assert.equal(targeted.tests.length, 1, form);
    } else assert.equal(targeted.code, 'test_selection_unavailable', form + JSON.stringify(targeted));
  }
});

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes invalidate every lexical assignment target', () => {
  const writes = [
    '({test} = {test: context.test.bind(context)});',
    '[test] = [context.test.bind(context)];',
    '({value: {test}} = {value: {test: context.test.bind(context)}});',
    '([, [test]] = [0, [context.test.bind(context)]]);',
    '({value: test = context.test.bind(context)} = {});',
    '[...test] = [];',
    '({ ...test } = {});',
    'for (test of []) {}',
    'for ([test] of []) {}',
    'for ({test} of []) {}',
    'for (test in {}) {}',
    '++test;', '--test;',
    '(test) = context.test.bind(context);',
    '((test)) &&= context.test.bind(context);',
    '++(test);', '(test)++;',
    'void `${(test = context.test.bind(context), 0)}`;',
    'function change(){ [test] = [context.test.bind(context)]; } change();',
    ...['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??='].map(op => `test ${op} context.test.bind(context);`),
  ];
  for (const write of writes) {
    const source = `import test from 'node:test';\ntest('outer', async context => { let test = () => {}; ${write}\n// verifies: B-08bf4e79\nawait test('child', () => {}); });`;
    assert.ok(sites(source).every(row => !row.metadata_valid), write);
  }
});

// verifies: B-08bf4e79
test('registration parser retains complete assignment operators', () => {
  for (const op of ['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']) {
    const tokens = sourceTokens(`test ${op} value`);
    assert.deepEqual(tokens.map(token => token.value), ['test', op, 'value'], op);
    const node = new IdentityParser(tokens).expression();
    assert.equal(node.type, 'assignment', op);
    assert.equal(node.operator, op);
  }
});

// verifies: B-08bf4e79, B-3a4c8236
test('registration mutation scanning preserves keys declarations and shadowed targets', () => {
  for (const form of [
    'const {test} = {test: () => {}};',
    'const [test] = [() => {}];',
    'const test = () => {}; const obj = {}; obj[test] = 1;',
    'const test = () => {}; const obj = {}; ({test: obj.value} = {});',
    'const test = () => {}; const obj = {}; test in obj;',
    'const test = () => {}; ++test.count;',
    'const test = () => {}; { let test; [test] = []; }',
    'const test = () => {}; let other; ({test: other} = {});',
  ]) {
    const source = `import test from 'node:test';\ntest('outer', () => { ${form} test('helper', () => {}); });`;
    const rows = sites(source);
    if (form.includes('test: obj.value')) assert.ok(rows.every(row => !row.metadata_valid), form);
    else {
      assert.deepEqual(rows.map(row => row.title), ['outer'], form);
      assert.ok(rows.every(row => row.metadata_valid), form);
    }
  }
  const unknown = registrationLexicalBindings('let test = () => {}; ({[key]: test} = value); test("child", () => {});', new Set(['test']));
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /destructuring/);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
test('targeted CLI refuses reassigned helper identities before execution', t => {
  const {workspace, cli, env, goal} = scopeFixture(t);
  for (const write of [
    '({test} = {test:context.test.bind(context)});',
    '[test] = [context.test.bind(context)];',
    'test &&= context.test.bind(context);',
    '(test) = context.test.bind(context);',
    'void `${(test = context.test.bind(context), 0)}`;',
  ]) {
    for (const fail of [false, true]) {
      const source = `import test from 'node:test';\ntest('outer', async context => { let test = () => {}; ${write}\n// verifies: B-08bf4e79\nawait test('child', () => { ${fail ? "throw new Error('child regression');" : ''} }); });`;
      writeFileSync(join(workspace, 'cases.test.mjs'), source);
      const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
      assert.equal(direct.status === 0, !fail, direct.stdout + direct.stderr);
      for (const suffix of [['--dry-run'], []]) {
        const result = cli(['test', 'run', '--goal', goal, ...suffix], false);
        assert.equal(result.code, 'test_selection_unavailable', JSON.stringify(result));
      }
    }
  }
});

const helpers = [
  ['const', 'const NAME = () => {}; NAME("helper", () => {});'],
  ['assignment', 'let NAME = () => {}; NAME = () => {}; NAME("helper", () => {});'],
  ['let', 'let NAME = () => {}; NAME("helper", () => {});'],
  ['var', '{ var NAME = () => {}; } NAME("helper", () => {});'],
  ['function-hoist', 'NAME("helper", () => {}); function NAME() {}'],
  ['function-asi-hoist', 'NAME("helper", () => {})\nfunction NAME() {}'],
  ['block', '{ const NAME = () => {}; NAME("helper", () => {}); }'],
  ['closure', 'const NAME = () => {}; function invoke(){ NAME("helper", () => {}); } invoke();'],
  ['parameter', 'function invoke(NAME){ NAME("helper", () => {}); } invoke(() => {});'],
  ['arrow-parameter', 'const invoke = NAME => { NAME("helper", () => {}); }; invoke(() => {});'],
  ['destructuring', 'const {fn: NAME} = {fn: () => {}}; NAME("helper", () => {});'],
  ['object-rest', 'const {fn: NAME, ...rest} = {fn: () => {}}; NAME("helper", () => {});'],
  ['method', 'const holder = {NAME() {}}; holder.NAME("helper", () => {});'],
  ['parameter-default', 'function invoke(NAME = () => {}) { NAME("helper", () => {}); } invoke();'],
  ['array-destructuring', 'const [NAME] = [() => {}]; NAME("helper", () => {});'],
  ['declaration-list', 'const other = 1, NAME = () => {}; NAME("helper", () => {});'],
  ...['let', 'var'].flatMap(keyword => [
    [`${keyword}-uninitialized-list`, `${keyword} other, NAME = () => {}; NAME("helper", () => {});`],
    [`${keyword}-uninitialized-siblings`, `${keyword} other, another, NAME = () => {}, last; NAME("helper", () => {});`],
    [`${keyword}-uninitialized-middle`, `${keyword} first = 1, other, NAME = () => {}; NAME("helper", () => {});`],
    [`${keyword}-uninitialized-object`, `${keyword} other, {fn: NAME} = {fn: () => {}}; NAME("helper", () => {});`],
    [`${keyword}-uninitialized-array`, `${keyword} other, [NAME] = [() => {}]; NAME("helper", () => {});`],
    [`${keyword}-uninitialized-nested`, `${keyword} other, {items: [NAME]} = {items: [() => {}]}; NAME("helper", () => {});`],
  ]),
  ['loop', 'for (const NAME of [() => {}]) { NAME("helper", () => {}); }'],
  ['catch', 'try { throw () => {}; } catch (NAME) { NAME("helper", () => {}); }'],
];

for (const name of ['test', 'describe', 'it', 'suite']) {
  for (const [kind, template] of helpers) {
    // verifies: B-08bf4e79, B-3a4c8236
    test(`registration scopes exclude ${kind} ${name} helpers`, () => {
      const source = `import {test, describe, it, suite} from 'node:test';\ntest('outer', () => { ${template.replaceAll('NAME', name)} });`;
      const rows = sites(source);
      assert.deepEqual(rows.map(row => row.title), ['outer']);
      assert.equal(rows[0].metadata_valid, !['parameter', 'arrow-parameter', 'parameter-default', 'catch', 'loop', 'assignment'].includes(kind), kind);
    });
  }
}

function scopeFixture(t) {
  const workspace = fixtureDir('gdd-scope-cli-');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  const env = { ...process.env, GDD_GATES_RUNNING: '1' };
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID; delete env.GDD_CERTIFICATION_CONFIG;
  const cli = (args, check = true) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', workspace, ...args]), {cwd:workspace, env, encoding:'utf8'});
    if (check) assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const git = args => { const result = spawnSync('git', args, {cwd:workspace, encoding:'utf8'}); assert.equal(result.status, 0, result.stderr); };
  git(['init', '-q']); git(['config', 'user.name', 'Fixture']); git(['config', 'user.email', 'fixture@example.invalid']);
  cli(['init']);
  writeFileSync(join(workspace, 'cases.test.mjs'), '// Fixture baseline\n');
  git(['add', '.']); git(['commit', '-qm', 'Fixture baseline']);
  const goal = cli(['goal', 'start', '--title', 'Lexical fixture', '--outcome', 'Select actual bindings', '--success', 'No phantom registrations', '--legacy-source', 'Isolated regression fixture', '--approved-by', 'Test Approver']).goal_id;
  cli(['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter=${reporter} {files}`, '--results', 'node', '--approved-by', 'Fixture human']);
  return {workspace, cli, env, goal};
}

// verifies: B-3a4c8236, B-f73707b0, B-b2f81460, B-bb4b7de4, B-53ccee58
test('CLI binds proven namespace and runner member positions under the actual Node reporter', t => {
  const {workspace, cli, goal} = scopeFixture(t);
  const forms = [
    'namespace39.test', '(namespace39).test', '((namespace39)).test',
    'namespace39["test"]', '(namespace39)["test"]',
    'namespace39?.test', 'namespace39?.["test"]',
    'namespace39.test.only', '(namespace39.test).only',
    '(namespace39.test)', '((namespace39).test)',
    'namespace39.test?.', 'namespace39["test"]?.',
    'namespace39.it', 'namespace39.default',
    'checks.test', '(checks).test', 'checks["test"]',
    'run.only', '(run).only', 'run["only"]', 'run?.', '(run)',
    'namespace39\n  .test', '(namespace39)\n  ["test"]',
  ];
  const reason = 'Member position registration infrastructure';
  cli(['work', 'add', '--goal', goal, '--title', 'Report member registration explanations', '--kind', 'engineering', '--capability', 'implement', '--satisfies', 'SC-0001']);
  cli(['work', 'start', '--goal', goal, '--node', 'WORK-0001']);
  const source = fail => `import * as checks from 'node:test';
const namespace39 = false ? checks : checks;
const run = checks.test;
${forms.map((form, index) => `// verifies: none -- ${reason} ${index}
${form}('case${index}', () => { ${fail && index === 0 ? "throw new Error('member regression');" : ''} });`).join('\n')}
// verifies: none -- Nested namespace suite infrastructure
namespace39.describe('suite', () => {
  // verifies: none -- Nested namespace child infrastructure
  (namespace39).test('child', () => {});
});
`;
  for (const fail of [false, true]) {
    writeFileSync(join(workspace, 'cases.test.mjs'), source(fail));
    const audit = cli(['audit', '--anchors', '--path', 'cases.test.mjs']);
    assert.deepEqual(audit.test_unverified, []);
    assert.equal(audit.test_verifies_none.length, forms.length + 2);
    if (!fail) {
      cli(['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', goal, '--node', 'WORK-0001', '--changed', 'cases.test.mjs', '--reused', 'none|Isolated fixture exercises exact member position attribution']);
      const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
      const brief = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', workspace, 'certify', 'brief', '--goal', goal]), {encoding:'utf8'});
      assert.equal(brief.status, 0, brief.stdout + brief.stderr);
      assert.match(brief.stdout, /Tests verifying no behavior:/);
      assert.ok(brief.stdout.includes(reason));
    }
    const whole = cli(['test', 'all'], false);
    assert.equal(whole.passed, !fail, JSON.stringify(whole));
    const instances = whole.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
    assert.equal(instances.length, forms.length + 2);
    assert.deepEqual(instances.filter(row => row.binding.status !== 'bound'), []);
    for (const row of instances) {
      assert.equal(row.binding.source.line, row.location.line);
      assert.equal(row.binding.source.column, row.location.column);
      assert.ok(row.binding.source.none_reason);
    }
    const targeted = cli(['test', 'run', '--goal', goal], false);
    // Conditional origins remain subject to the existing execution proof;
    // location recovery cannot authorize an uncertain targeted invocation.
    if (!targeted.ok) assert.equal(targeted.code, 'test_selection_unavailable', JSON.stringify(targeted));
    else if (targeted.whole_files?.some(row => row.path === 'cases.test.mjs' && !row.proved)) {
      // An unproved file runs whole (B-53ccee58): nothing in it is selected by title, and a failing instance fails the run.
      assert.equal(targeted.passed, !fail, JSON.stringify(targeted));
      assert.deepEqual(targeted.tests, []);
    } else {
      assert.equal(targeted.passed, !fail, JSON.stringify(targeted));
      assert.equal(targeted.tests.length, forms.length + 2);
      assert.ok(targeted.tests.every(row => row.result === (fail && row.title === 'case0' ? 'fail' : 'pass')));
    }
  }
  writeFileSync(join(workspace, 'cases.test.mjs'), `import * as checks from 'node:test';
// verifies: none -- Skipped namespace infrastructure
checks.test.skip('skipped', () => {});
// verifies: none -- Todo namespace infrastructure
(checks.test).todo('todo', () => {});
`);
  const skipped = cli(['test', 'all']);
  const instances = skipped.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
  assert.deepEqual(instances.map(row => [row.binding.status, row.outcome]), [['bound', 'skip'], ['bound', 'todo']]);
  const targetedSkipped = cli(['test', 'run', '--goal', goal], false);
  if (targetedSkipped.ok && targetedSkipped.whole_files?.some(row => row.path === 'cases.test.mjs' && !row.proved)) {
    // Run whole (B-53ccee58), the file selects nothing by title; skipped and todo instances do not fail it.
    assert.deepEqual(targetedSkipped.tests, [], JSON.stringify(targetedSkipped));
    assert.equal(targetedSkipped.passed, true, JSON.stringify(targetedSkipped));
  } else if (targetedSkipped.ok) assert.equal(targetedSkipped.passed, false);
  else assert.equal(targetedSkipped.code, 'test_selection_unavailable');
  for (const fail of [false, true]) {
    writeFileSync(join(workspace, 'cases.test.mjs'), `import test from 'node:test';
// verifies: none -- Grouped runner targeted infrastructure
(test)('selected', () => { ${fail ? "throw new Error('selected regression');" : ''} });
`);
    const actual = cli(['test', 'run', '--goal', goal], false);
    assert.equal(actual.ok, true, JSON.stringify(actual));
    assert.equal(actual.passed, !fail, JSON.stringify(actual));
    assert.deepEqual(actual.tests.map(row => [row.title, row.column, row.result]), [['selected', 7, fail ? 'fail' : 'pass']]);
  }
  for (const form of [
    "const namespace39 = false ? {} : checks; namespace39.test('unknown', () => {});",
    "checks['te' + 'st']('unknown', () => {});",
  ]) {
    writeFileSync(join(workspace, 'cases.test.mjs'), `import * as checks from 'node:test';\n${form}\n`);
    const whole = cli(['test', 'all']);
    const instances = whole.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
    assert.deepEqual(instances.map(row => [row.outcome, row.binding.status]), [['pass', 'unavailable']]);
    // The goal changed an unproved file, so it runs whole instead of refusing selection.
    for (const suffix of [['--dry-run'], []]) {
      const targeted = cli(['test', 'run', '--goal', goal, ...suffix], false);
      assert.deepEqual(targeted.whole_files?.map(row => [row.path, row.included]), [['cases.test.mjs', 'changed by the goal']], JSON.stringify(targeted));
      assert.deepEqual(targeted.tests, [], JSON.stringify(targeted));
    }
    const ran = cli(['test', 'run', '--goal', goal], false);
    assert.equal(ran.passed, true, JSON.stringify(ran));
    assert.deepEqual(ran.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances)).map(row => [row.outcome, row.binding.status]), [['pass', 'unavailable']]);
  }
});

// verifies: B-08bf4e79, B-f73707b0, B-3a4c8236, B-53ccee58
test('CLI retains local container explanations while unproved targeted transfers run whole', t => {
  const {workspace, cli, goal} = scopeFixture(t);
  const forms = [
    'const obj = {test}; const {test: run} = obj;',
    'const arr = [test]; const [run] = arr;',
    'const obj = {}; const {test: run = test} = obj;',
    'const arr = []; const [run = test] = arr;',
  ];
  const reason = 'Local container registration infrastructure';
  for (const form of forms) {
    writeFileSync(join(workspace, 'cases.test.mjs'), `import test from 'node:test';\n${form}\n// verifies: none -- ${reason}\nrun('container case', () => {});\n`);
    for (const suffix of [['--dry-run'], []]) {
      const targeted = cli(['test', 'run', '--goal', goal, ...suffix], false);
      assert.deepEqual(targeted.whole_files?.map(row => row.path), ['cases.test.mjs'], form + JSON.stringify(targeted));
      assert.ok(targeted.whole_files[0].diagnostics > 0, JSON.stringify(targeted));
      if (!suffix.length) assert.equal(targeted.passed, true, form + JSON.stringify(targeted));
    }
    const whole = cli(['test', 'all']);
    assert.equal(whole.passed, true, JSON.stringify(whole));
    const instances = whole.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
    assert.deepEqual(instances.map(row => [row.binding.status, row.binding.source?.none_reason]), [['bound', reason]], form);
  }
});

for (const keyword of ['let', 'var']) {
  // verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
  test(`targeted CLI owns real children after ${keyword} uninitialized declaration lists`, t => {
    const {workspace, cli, env, goal} = scopeFixture(t);
    for (const [kind, template] of helpers.filter(([kind]) => kind.startsWith(`${keyword}-uninitialized`))) {
      for (const fail of [false, true]) {
        const source = `import {test, describe, it, suite} from 'node:test';
// verifies: B-3a4c8236
test('outer', async () => {
  ${template.replaceAll('NAME', 'test')}
  // verifies: B-08bf4e79
  await it('child', () => { ${fail ? "throw new Error('child regression');" : ''} });
});`;
        writeFileSync(join(workspace, 'cases.test.mjs'), source);
        const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
        assert.equal(direct.status === 0, !fail, kind + direct.stdout + direct.stderr);
        assert.match(direct.stdout, /child/);
        assert.doesNotMatch(direct.stdout, /helper/);
        const dry = cli(['test', 'run', '--goal', goal, '--dry-run'], false);
        const actual = cli(['test', 'run', '--goal', goal], false);
        assert.equal(dry.ok, true, kind + JSON.stringify({dry, actual}));
        const ownership = [['outer', ['B-3a4c8236']], ['child', ['B-08bf4e79']]];
        assert.deepEqual(dry.tests.map(row => [row.title, row.verifies]), ownership, kind + JSON.stringify(actual));
        assert.equal(actual.passed, !fail, kind + JSON.stringify(actual));
        assert.deepEqual(actual.tests.map(row => [row.title, row.verifies]), ownership, kind);
        assert.equal(actual.tests.find(row => row.title === 'child').result, fail ? 'fail' : 'pass', kind);
      }
    }
  });
}

// verifies: B-08bf4e79, B-3a4c8236
test('registration parameter environments retain nested defaults and shadowing controls', () => {
  for (const heading of ['function helper', 'const helper =', 'const object = { helper', 'class Helper { helper']) {
    const close = heading.includes('object') || heading.includes('class') ? ' }' : '';
    const arrow = heading === 'const helper =' ? ' =>' : '';
    for (const [params, titles] of [
      ["value = test('child', () => {})", ['outer', 'child']],
      ["{value = test('child', () => {})} = {}", ['outer', 'child']],
      ["value = (() => test('child', () => {}))()", ['outer', 'child']],
      ["test = () => {}, value = test('helper', () => {})", ['outer']],
    ]) {
      const source = `import test from 'node:test';\ntest('outer', () => { ${heading}(${params})${arrow} { { var test = () => {}; } test('helper', () => {}); }${close}; });`;
      assert.deepEqual(sites(source).map(row => row.title), titles, source);
    }
  }
});

for (const form of ['function', 'arrow', 'method', 'class-method']) {
  // verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
  test(`targeted CLI retains ${form} parameter registrations outside body var scope`, t => {
    const {workspace, cli, env, goal} = scopeFixture(t);
    for (const fail of [false, true]) {
      const params = `value = (
        // verifies: B-08bf4e79
        test('child', () => { ${fail ? "throw new Error('child regression');" : ''} })
      )`;
      const body = "{ var test = () => {}; test('helper', () => {}); return value; }";
      const helper = {
        'function': `function helper(${params}) ${body}`,
        arrow: `const helper = (${params}) => ${body};`,
        method: `const object = { helper(${params}) ${body} }; const helper = () => object.helper();`,
        'class-method': `class Helper { helper(${params}) ${body} } const helper = () => new Helper().helper();`,
      }[form];
      const source = `import test from 'node:test';\ntest('outer', async () => { ${helper} await helper(); });`;
      writeFileSync(join(workspace, 'cases.test.mjs'), source);
      const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
      assert.equal(direct.status === 0, !fail, direct.stdout + direct.stderr);
      const dry = cli(['test','run','--goal',goal,'--dry-run']);
      assert.deepEqual(dry.tests.map(row => [row.title, row.verifies]), [['outer', []], ['child', ['B-08bf4e79']]]);
      const actual = cli(['test','run','--goal',goal], false);
      assert.equal(actual.passed, !fail, JSON.stringify(actual));
      const child = actual.tests.find(row => row.title === 'child');
      assert.equal(child.result, fail ? 'fail' : 'pass');
      assert.deepEqual(child.verifies, ['B-08bf4e79']);
      assert.deepEqual(actual.tests.find(row => row.title === 'outer').verifies, []);
    }
  });
}

for (const name of ['test', 'describe', 'it', 'suite']) {
  // verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
  test(`targeted CLI excludes lexical ${name} sibling helpers`, t => {
    const {workspace, cli, env, goal} = scopeFixture(t);
    for (const [kind, template] of helpers) {
      const source = `import {test, describe, it, suite} from 'node:test';\ntest('outer', () => { ${template.replaceAll('NAME', name)} });`;
      writeFileSync(join(workspace, 'cases.test.mjs'), source);
      const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
      assert.equal(direct.status, 0, kind + direct.stdout + direct.stderr);
      const uncertain = ['parameter', 'arrow-parameter', 'parameter-default', 'catch', 'loop', 'assignment'].includes(kind);
      const dry = cli(['test', 'run', '--goal', goal, '--dry-run'], !uncertain);
      if (uncertain) {
        assert.equal(dry.code, 'test_selection_unavailable', kind + JSON.stringify(dry));
        const refusal = cli(['test', 'run', '--goal', goal], false);
        assert.equal(refusal.code, 'test_selection_unavailable', kind + JSON.stringify(refusal));
        continue;
      }
      assert.deepEqual(dry.tests.map(row => row.title), ['outer'], kind);
      const actual = cli(['test', 'run', '--goal', goal], false);
      assert.equal(actual.passed, true, kind + JSON.stringify(actual));
      assert.deepEqual(actual.tests.map(row => [row.title, row.result]), [['outer', 'pass']], kind);
    }
  });
}

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes retain unshadowed sibling calls outside local blocks', () => {
  for (const name of ['test', 'describe', 'it', 'suite']) {
    const source = `import {test, describe, it, suite} from 'node:test';\ntest('outer', () => { { const ${name} = () => {}; ${name}('helper', () => {}); } ${name}('real', () => {}); });`;
    assert.deepEqual(sites(source).map(row => row.title), ['outer', 'real']);
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236, B-53ccee58
test('targeted CLI retains unshadowed nested controls and runs unknown binding syntax whole', t => {
  const {workspace, cli, env, goal} = scopeFixture(t);
  const cases = [
    ["import test from 'node:test';", "test('outer', async context => { const test = context.test.bind(context); await test('child', () => {}); });", ['outer','child']],
    ["import {test,describe,it,suite} from 'node:test';", "describe('outer', () => { test('child', () => {}); it('it child', () => {}); suite('suite child', () => { test('leaf', () => {}); }); });", ['outer','child','it child','suite child','leaf']],
    ["import test from 'node:test';", "test('outer', () => { { const test = () => {}; test('helper', () => {}); } });", ['outer']],
    ["import test from 'node:test';", "test('outer', async context => { let test = () => {}; test = context.test.bind(context); await test('child', () => {}); });", null],
    ["import {test} from 'node:test';", "test('outer', () => { const key = 'fn'; const {[key]: test} = {fn: () => {}}; test('helper', () => {}); });", null],
    ["import {test as run} from 'node:test';", "run('outer', () => {});", null],
    ["import * as runner from 'node:test';", "runner.test('outer', () => {});", null],
    ["import runner from 'node:test';", "runner('outer', () => {});", null],
  ];
  for (const [imports, body, titles] of cases) {
    writeFileSync(join(workspace, 'cases.test.mjs'), imports + '\n' + body);
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
    assert.equal(direct.status, 0, direct.stdout + direct.stderr);
    const dry = cli(['test','run','--goal',goal,'--dry-run'], false);
    if (titles === null) {
      if (dry.code !== undefined) {
        assert.equal(dry.code, 'test_selection_unavailable', JSON.stringify(dry));
        assert.equal(cli(['test','run','--goal',goal], false).code, 'test_selection_unavailable');
        continue;
      }
      assert.deepEqual(dry.whole_files?.map(row => row.path), ['cases.test.mjs'], JSON.stringify(dry));
      const actual = cli(['test','run','--goal',goal], false);
      assert.equal(actual.passed, true, JSON.stringify(actual));
      assert.deepEqual(actual.whole_files?.map(row => row.path), ['cases.test.mjs'], JSON.stringify(actual));
    } else {
      assert.deepEqual(dry.tests.map(row => row.title), titles);
      const actual = cli(['test','run','--goal',goal], false);
      assert.equal(actual.passed, true, JSON.stringify(actual));
      assert.deepEqual(actual.tests.map(row => row.title), titles);
    }
  }
});

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes preserve function expression and hoisting identity siblings', () => {
  const source = "import test from 'node:test';\ntest('outer', () => { const helper = function test() {}; test('real', () => {}); function closure(){ if(false) test('helper', () => {}); var test; } });";
  assert.deepEqual(sites(source).map(row => row.title), ['outer','real']);
});

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes keep named class expression bindings inside their heritage and body', () => {
  const forms = [
    'const Helper = class NAME {};',
    'function make(){ return class NAME {}; }',
    'accept(class NAME {});',
    'const Helper = class NAME extends (NAME("local", () => {})) { method(){ NAME("local", () => {}); } };',
    'const Helper = class extends Object {};',
  ];
  for (const name of ['test', 'describe', 'it', 'suite']) {
    for (const form of forms) {
      const source = `import {test, describe, it, suite} from 'node:test';
test('outer', () => { ${form.replaceAll('NAME', name)}
// verifies: B-08bf4e79
${name}('child', () => {});
});`;
      const rows = sites(source);
      assert.deepEqual(rows.map(row => row.title), ['outer', 'child'], form);
      assert.deepEqual(rows.map(row => row.verifies), [[], ['B-08bf4e79']], form);
      assert.ok(rows.every(row => row.metadata_valid), form);
    }
    for (const form of ['class NAME {}', 'class NAME {}\n', 'void 0\nclass NAME {}', '{ class NAME {} NAME("local", () => {}); }']) {
      const source = `import {test, describe, it, suite} from 'node:test';\ntest('outer', () => { ${form.replaceAll('NAME', name)}\n${name}('child', () => {}); });`;
      assert.deepEqual(sites(source).map(row => row.title), form.startsWith('{') ? ['outer','child'] : ['outer'], form);
    }
  }
});

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes isolate class static block var bindings', () => {
  const forms = [
    'class Helper { static { var NAME = () => {}; NAME("helper", () => {}); } }',
    'class Helper { static { { var NAME = () => {}; } NAME("helper", () => {}); } }',
    'const Helper = class { static { var NAME = () => {}; } };',
    'class Helper { static { var {NAME} = {NAME: () => {}}; NAME("helper", () => {}); } }',
    'class Helper { static { var NAME = () => {}; } static { NAME("block child", () => {}); } }',
    'class Helper { static { class Inner { static { var NAME = () => {}; } } NAME("block child", () => {}); } }',
    'class Helper { static { function local(){ var NAME = () => {}; NAME("helper", () => {}); } local(); } }',
  ];
  for (const name of ['test', 'describe', 'it', 'suite']) {
    for (const form of forms) {
      const source = `import {test, describe, it, suite} from 'node:test';
test('outer', () => { ${form.replaceAll('NAME', name)}
// verifies: B-08bf4e79
${name}('child', () => {});
});`;
      const rows = sites(source);
      const titles = form.includes('block child') ? ['outer', 'block child', 'child'] : ['outer', 'child'];
      assert.deepEqual(rows.map(row => row.title), titles, form);
      assert.deepEqual(rows.at(-1).verifies, ['B-08bf4e79'], form);
      assert.ok(rows.slice(0, -1).every(row => row.verifies.length === 0), form);
      assert.ok(rows.every(row => row.metadata_valid), form);
    }
    // Ordinary braces still hoist var to the callback; a method named static
    // owns function locals rather than a class initialization block.
    for (const form of ['{ var NAME = () => {}; }', 'class Helper { static(){ var NAME = () => {}; } }']) {
      const rows = sites(`import {test, describe, it, suite} from 'node:test';\ntest('outer', () => { ${form.replaceAll('NAME', name)} ${name}('child', () => {}); });`);
      assert.deepEqual(rows.map(row => row.title), form.startsWith('{') ? ['outer'] : ['outer', 'child'], form);
    }
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
test('targeted CLI retains annotated children after class static block locals', t => {
  const {workspace, cli, env, goal} = scopeFixture(t);
  for (const nested of [false, true]) for (const fail of [false, true]) {
    const local = 'var test = () => {};';
    const source = `import test from 'node:test';
test('outer', async () => {
  class Helper { static { ${nested ? `{ ${local} }` : local} test('helper', () => {}); } }
  // verifies: B-08bf4e79
  await test('child', () => { ${fail ? "throw new Error('child regression');" : ''} });
});`;
    writeFileSync(join(workspace, 'cases.test.mjs'), source);
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
    assert.equal(direct.status === 0, !fail, direct.stdout + direct.stderr);
    const dry = cli(['test','run','--goal',goal,'--dry-run']);
    assert.deepEqual(dry.tests.map(row => [row.title, row.verifies]), [['outer', []], ['child', ['B-08bf4e79']]]);
    const actual = cli(['test','run','--goal',goal], false);
    assert.equal(actual.passed, !fail, JSON.stringify(actual));
    const child = actual.tests.find(row => row.title === 'child');
    assert.equal(child.result, fail ? 'fail' : 'pass');
    assert.deepEqual(child.verifies, ['B-08bf4e79']);
    assert.deepEqual(actual.tests.find(row => row.title === 'outer').verifies, []);
  }
});

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes refuse an unrecognized class heading context', () => {
  const bindings = registrationLexicalBindings('consume() class test {}', new Set(['test']));
  assert.equal(bindings.ok, false);
  assert.equal(bindings.reason, 'unsupported lexical declaration context');
  // A grouped class initializer remains outside the value parser's grammar;
  // it must refuse metadata rather than silently suppress a real child.
  for (const initializer of ['(class test {})', 'true ? class test {} : class Other {}', '[class test {}]', '{Helper: class test {}}']) {
    const rows = sites(`import test from 'node:test';\ntest('outer', () => { const Helper = ${initializer}; test('child', () => {}); });`);
    assert.deepEqual(rows.map(row => row.title), ['outer', 'child']);
    assert.ok(rows.every(row => !row.metadata_valid));
  }
});

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes retain children after named function expression operators', () => {
  const operators = ['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof', '%', '**', '&', '|', '^', '<<', '>>', '>>>', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^='];
  for (const name of ['test', 'describe', 'it', 'suite']) {
    for (const operator of operators) for (const heading of ['function', 'async function', 'function*', 'async function*']) {
      const source = `import {test, describe, it, suite} from 'node:test';
test('outer', () => { let helper = () => {}; const same = helper ${operator} ${heading} ${name}() { ${name}('local', () => {}); };
// verifies: B-08bf4e79
${name}('child', () => {});
});`;
      const rows = sites(source);
      assert.deepEqual(rows.map(row => [row.title, row.verifies]), [['outer', []], ['child', ['B-08bf4e79']]], `${operator} ${heading} ${name}`);
      // Compound writes make the helper uncertain, but cannot shadow the child.
      if (!operator.endsWith('=') || ['===','!==','==','!=','<=','>='].includes(operator)) assert.ok(rows.every(row => row.metadata_valid));
    }
    for (const heading of ['function', 'async function', 'function*', 'async function*']) {
      const source = `import {test, describe, it, suite} from 'node:test';\ntest('outer', () => { ${name}('helper', () => {});\n${heading} ${name}() {} });`;
      assert.deepEqual(sites(source).map(row => row.title), ['outer'], heading);
    }
  }
  const unknown = registrationLexicalBindings('consume() function test() {}', new Set(['test']));
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, 'unsupported lexical declaration context');
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
test('targeted CLI retains annotated children after named function comparisons', t => {
  const {workspace, cli, env, goal} = scopeFixture(t);
  for (const operator of ['===', '!==']) for (const heading of ['function', 'async function']) for (const fail of [false, true]) {
    const source = `import test from 'node:test';
test('outer', async () => {
  const helper = () => {};
  const same = helper ${operator} ${heading} test() {};
  // verifies: B-08bf4e79
  await test('child', () => { ${fail ? "throw new Error('child regression');" : ''} });
});`;
    writeFileSync(join(workspace, 'cases.test.mjs'), source);
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
    assert.equal(direct.status === 0, !fail, direct.stdout + direct.stderr);
    const dry = cli(['test','run','--goal',goal,'--dry-run']);
    assert.deepEqual(dry.tests.map(row => [row.title, row.verifies]), [['outer', []], ['child', ['B-08bf4e79']]]);
    const actual = cli(['test','run','--goal',goal], false);
    assert.equal(actual.passed, !fail, JSON.stringify(actual));
    const child = actual.tests.find(row => row.title === 'child');
    assert.equal(child.result, fail ? 'fail' : 'pass');
    assert.deepEqual(child.verifies, ['B-08bf4e79']);
    assert.deepEqual(actual.tests.find(row => row.title === 'outer').verifies, []);
  }
});

for (const name of ['test', 'describe', 'it', 'suite']) {
  // verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
  test(`targeted CLI retains annotated children after named class ${name} expressions`, t => {
    const {workspace, cli, env, goal} = scopeFixture(t);
    for (const fail of [false, true]) {
      const source = `import {test, describe, it, suite} from 'node:test';
test('outer', async () => {
  const Helper = class ${name} {};
  // verifies: B-08bf4e79
  await ${name}('child', () => { ${fail ? "throw new Error('child regression');" : ''} });
});`;
      writeFileSync(join(workspace, 'cases.test.mjs'), source);
      const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
      assert.equal(direct.status === 0, !fail, direct.stdout + direct.stderr);
      const dry = cli(['test','run','--goal',goal,'--dry-run']);
      assert.deepEqual(dry.tests.map(row => [row.title, row.verifies]), [['outer', []], ['child', ['B-08bf4e79']]]);
      const actual = cli(['test','run','--goal',goal], false);
      assert.equal(actual.passed, !fail, JSON.stringify(actual));
      const child = actual.tests.find(row => row.title === 'child');
      assert.equal(child.result, fail ? 'fail' : 'pass');
      assert.deepEqual(child.verifies, ['B-08bf4e79']);
      assert.deepEqual(actual.tests.find(row => row.title === 'outer').verifies, []);
    }
  });
}

// verifies: B-08bf4e79
test('registration demand preserves supported callbacks and unsupported import controls', () => {
  for (const source of [
    "import {test as run} from 'node:test'; run('outer', () => {});",
    "import runner from 'node:test'; runner('outer', () => {});",
    "import * as runner from 'node:test'; runner.test('outer', () => {});",
    "import {test, describe, it, suite} from 'node:test'; describe('outer', () => { it('child', () => {}); suite('inner', () => { test('leaf', () => {}); }); });",
    "import test from 'node:test'; test('outer', async context => { await context.test('child', () => {}); });",
  ]) {
    const result = analyzeRegistrationDemands(new Map([['cases.test.mjs',source.replace('; ', ';\n')]]),'cases.test.mjs');
    const supported = /import test from|import \{test, describe/.test(source);
    assert.equal(result.ok,supported,JSON.stringify(result.diagnostics));
    if (!supported) assert.ok(result.diagnostics.length > 0);
  }
});

// verifies: B-08bf4e79
test('registration demand refuses unproved object rest effects explicitly', () => {
  const source = 'const {value, ...rest} = {value:1};';
  const result = analyzeRegistrationDemands(new Map([['entry.mjs',source]]),'entry.mjs');
  assert.equal(result.ok,false);
  assert.ok(result.diagnostics.some(row => row.missing === 'unproved object destructuring rest'));
});

const interpolationHelpers = [
  ...['test', 'it', 'describe', 'suite'].map(name => [
    `const-${name}`, `(() => { const ${name} = () => 'formatted'; return ${name}('helper', () => {}); })()`,
  ]),
  ['function', "(() => { function test() { return 'formatted'; } return test('helper', () => {}); })()"],
  ['parameter', "(test => test('helper', () => {}))(() => 'formatted')"],
  ['map', "[() => 'formatted'].map(test => test('helper', () => {})).join('')"],
  ['nested', "(() => { const test = () => 'formatted'; return `${test('helper', () => {})}`; })()"],
  ['nested-local', "`${(() => { const test = () => 'formatted'; return test('helper', () => {}); })()}`"],
];

// verifies: B-08bf4e79, B-3a4c8236
test('registration scopes construct interpolation callable and declaration environments', () => {
  for (const [kind, expression] of interpolationHelpers) {
    const source = `import {test, it, describe, suite} from 'node:test';
// verifies: B-3a4c8236
test('outer', () => { const formatted = \`prefix \${${expression}} suffix\`; });`;
    const rows = sites(source);
    assert.deepEqual(rows.map(row => [row.title, row.verifies]), [['outer', ['B-3a4c8236']]], kind);
    assert.equal(rows.every(row => row.metadata_valid), !['parameter', 'map'].includes(kind), kind);
  }
  for (const expression of [
    "function test() { return test('helper', () => {}); }",
    "class test { method() { test('helper', () => {}); } }",
    "(() => { { var test = () => ''; } return test('helper', () => {}); })()",
    "({method(test) { return test('helper', () => {}); }}).method(() => '')",
    "(() => { try { throw () => ''; } catch (test) { return test('helper', () => {}); } })()",
    "(() => { for (const test of [() => '']) { test('helper', () => {}); } })()",
  ]) {
    const source = `import test from 'node:test'; test('outer', () => { void \`\${${expression}}\`; });`;
    assert.deepEqual(sites(source).map(row => row.title), ['outer'], expression);
  }
  const unknown = registrationLexicalBindings("void `${(() => { with (value) {} })()}`;", new Set(['test']));
  assert.equal(unknown.ok, false);
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
test('targeted CLI excludes interpolation helpers while preserving ordinary formatting', t => {
  const {workspace, cli, env, goal} = scopeFixture(t);
  for (const [kind, expression] of interpolationHelpers) {
    const source = `import {test, it, describe, suite} from 'node:test';
// verifies: B-3a4c8236
test('outer', () => {
  const formatted = \`prefix \${${expression}} suffix\`;
  if (formatted !== 'prefix formatted suffix') throw new Error('formatting regression');
});`;
    writeFileSync(join(workspace, 'cases.test.mjs'), source);
    const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
    assert.equal(direct.status, 0, kind + direct.stdout + direct.stderr);
    if (['parameter', 'map'].includes(kind)) {
      // Parameter values remain unproved, as outside templates. Refuse both
      // routes before running rather than inherit an outer runner identity.
      for (const suffix of [['--dry-run'], []]) {
        const refused = cli(['test', 'run', '--goal', goal, ...suffix], false);
        assert.equal(refused.code, 'test_selection_unavailable', kind + JSON.stringify(refused));
        assert.deepEqual(refused.details.registrations.map(row => row.title), ['outer'], kind);
      }
      continue;
    }
    const dry = cli(['test', 'run', '--goal', goal, '--dry-run']);
    assert.deepEqual(dry.tests.map(row => [row.title, row.verifies]), [['outer', ['B-3a4c8236']]], kind);
    const actual = cli(['test', 'run', '--goal', goal]);
    assert.equal(actual.passed, true, kind + JSON.stringify(actual));
    assert.deepEqual(actual.tests.map(row => row.result), ['pass'], kind);
  }
});

// verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
test('targeted CLI retains real runners in nested interpolations with exact runtime attribution', t => {
  const {workspace, cli, env, goal} = scopeFixture(t);
  for (const nested of [false, true]) {
    for (const fail of [false, true]) {
      const registration = `await test('child', () => { ${fail ? "throw new Error('child regression');" : ''} })`;
      const expression = nested ? `\`inner \${(\n// verifies: B-08bf4e79\n${registration}\n)}\`` : `(\n// verifies: B-08bf4e79\n${registration}\n)`;
      const source = `import test from 'node:test';
// verifies: B-3a4c8236
test('outer', async () => {
  void \`\${(() => { const test = () => 'local'; return \`\${test('helper', () => {})}\`; })()}\`;
  void \`prefix \${${expression}} suffix\`;
});`;
      writeFileSync(join(workspace, 'cases.test.mjs'), source);
      const direct = spawnSync(process.execPath, ['--test', 'cases.test.mjs'], {cwd:workspace, env, encoding:'utf8'});
      assert.equal(direct.status === 0, !fail, direct.stdout + direct.stderr);
      const dry = cli(['test', 'run', '--goal', goal, '--dry-run']);
      assert.deepEqual(dry.tests.map(row => [row.title, row.verifies]), [['outer', ['B-3a4c8236']], ['child', ['B-08bf4e79']]]);
      const actual = cli(['test', 'run', '--goal', goal], false);
      assert.equal(actual.passed, !fail, JSON.stringify(actual));
      const child = actual.tests.find(row => row.title === 'child');
      assert.equal(child.result, fail ? 'fail' : 'pass');
      assert.deepEqual(child.verifies, ['B-08bf4e79']);
      assert.equal(child.line, source.slice(0, source.indexOf("test('child'")).split('\n').length);
      assert.deepEqual(actual.tests.find(row => row.title === 'outer').verifies, ['B-3a4c8236']);
    }
  }
});

// verifies: B-08bf4e79
test('registration parser retains absolute nested interpolation token positions', () => {
  const source = "void `outer ${`inner ${test('child', () => {})}`} end`;";
  const template = sourceTokens(source).find(token => token.type === 'template');
  const inner = template.parts.find(part => part.tokens).tokens.find(token => token.type === 'template');
  const runner = inner.parts.find(part => part.tokens).tokens.find(token => token.value === 'test');
  assert.equal(runner.pos, source.indexOf("test('child'"));
  assert.equal(runner.end, runner.pos + 4);
});

// verifies: B-53ccee58, B-08bf4e79, B-b2f81460
test('an unproved test file runs whole when it may matter to the goal and is reported otherwise, never refusing every goal', t => {
  const workspace = fixtureDir('gdd-scope-unproved-');
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  const env = { ...process.env, GDD_GATES_RUNNING: '1' };
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID; delete env.GDD_CERTIFICATION_CONFIG;
  const cli = (args, check = true) => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', workspace, ...args]), {cwd:workspace, env, encoding:'utf8'});
    if (check) assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const git = args => { const result = spawnSync('git', args, {cwd:workspace, encoding:'utf8'}); assert.equal(result.status, 0, result.stderr); };
  git(['init', '-q']); git(['config', 'user.name', 'Fixture']); git(['config', 'user.email', 'fixture@example.invalid']);
  cli(['init']);
  cli(['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter=${reporter} {files}`, '--results', 'node', '--approved-by', 'Fixture human']);
  const behavior = cli(['behavior', 'capture', '--statement', 'The unproved fixture returns its value.', '--applies-to', 'code.mjs']).behavior_id;
  writeFileSync(join(workspace, 'code.mjs'), `// governs: ${behavior}\nexport function value() { return 1; }\n`);
  writeFileSync(join(workspace, 'proved.test.mjs'), `import test from 'node:test';\n// verifies: ${behavior}\ntest('proved selected', () => {});\n`);
  // A computed registration defeats the registration proof in both files below.
  const unproved = (body, note) => `import * as checks from 'node:test';\nimport { writeFileSync } from 'node:fs';\n${note}checks['te' + 'st']('hidden', () => { ${body} });\n`;
  writeFileSync(join(workspace, 'named.test.mjs'), unproved(`writeFileSync('named.marker', 'ran'); throw new Error('hidden regression');`, `// Exercises ${behavior} through a computed registration.\n`));
  writeFileSync(join(workspace, 'unrelated.test.mjs'), unproved(`writeFileSync('unrelated.marker', 'ran');`, ''));
  git(['add', '.']); git(['commit', '-qm', 'Unproved fixture baseline']);
  const goal = cli(['goal', 'start', '--title', 'Unproved selection', '--outcome', 'Select without refusing', '--success', 'Unproved files run whole or are reported', '--legacy-source', 'Isolated regression fixture', '--approved-by', 'Test Approver']).goal_id;
  writeFileSync(join(workspace, 'code.mjs'), `// governs: ${behavior}\nexport function value() { return 2; }\n`);
  git(['add', '.']); git(['commit', '-qm', 'Change governed code']);

  const dry = cli(['test', 'run', '--goal', goal, '--dry-run'], false);
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual(dry.tests.map(row => [row.path, row.title]), [['proved.test.mjs', 'proved selected']], JSON.stringify(dry));
  assert.deepEqual(dry.whole_files.map(row => [row.path, row.included]), [['named.test.mjs', 'names a reached behavior']], JSON.stringify(dry));
  assert.deepEqual(dry.unproved_skipped.map(row => row.path), ['unrelated.test.mjs'], JSON.stringify(dry));
  assert.ok(dry.unproved_skipped[0].reason && dry.unproved_skipped[0].diagnostics > 0, JSON.stringify(dry));

  // The whole file's hidden failure fails the targeted run; nothing unrelated runs.
  const failed = cli(['test', 'run', '--goal', goal], false);
  assert.equal(failed.passed, false, JSON.stringify(failed));
  assert.deepEqual(failed.tests.map(row => [row.title, row.result]), [['proved selected', 'pass']], JSON.stringify(failed));
  const hidden = failed.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances)).filter(row => row.title === 'hidden');
  assert.deepEqual(hidden.map(row => row.outcome), ['fail'], JSON.stringify(failed));
  assert.equal(existsSync(join(workspace, 'named.marker')), true);
  assert.equal(existsSync(join(workspace, 'unrelated.marker')), false);

  rmSync(join(workspace, 'named.marker'));
  writeFileSync(join(workspace, 'named.test.mjs'), unproved(`writeFileSync('named.marker', 'ran');`, `// Exercises ${behavior} through a computed registration.\n`));
  git(['add', 'named.test.mjs']); git(['commit', '-qm', 'Repair hidden regression']);
  const passed = cli(['test', 'run', '--goal', goal], false);
  assert.equal(passed.passed, true, JSON.stringify(passed));
  assert.deepEqual(passed.whole_files.map(row => [row.path, row.included]), [['named.test.mjs', 'changed by the goal']], JSON.stringify(passed));
  assert.equal(existsSync(join(workspace, 'named.marker')), true);
  assert.equal(existsSync(join(workspace, 'unrelated.marker')), false);
});
