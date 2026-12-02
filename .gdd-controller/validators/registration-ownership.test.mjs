// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitDeclarations } from '../lib/declarations.mjs';
import { testCaseRegistrations } from '../lib/anchors.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { selectTargetedTests } from '../lib/testruns.mjs';

// Direct selection models an ordinary controller process, as in testruns.test.mjs.
delete process.env.NODE_TEST_CONTEXT;
delete process.env.GDD_CERTIFICATION_CONFIG;

function sites(source) {
  const split = splitDeclarations(source, 'cases.test.mjs');
  assert.equal(split.ok, true, JSON.stringify(split));
  return split.declarations.flatMap(decl => testCaseRegistrations(decl, split.declarations));
}

const prefixes = [
  ['before await', '// verifies: B-aaaaaaaa\nawait test'],
  ['multiline await', '// verifies: B-aaaaaaaa\nawait\n test'],
  ['after await', 'await\n// verifies: B-aaaaaaaa\ntest'],
  ['comments on both sides', '// verifies: B-aaaaaaaa\nawait /* trivia */\n// ordinary comment\ntest'],
  ['wrapped await', '// verifies: B-aaaaaaaa\nawait (test', ')'],
  ['wrapped expression', '// verifies: B-aaaaaaaa\n(await test', ')'],
  ['inside wrapper', 'await (\n// verifies: B-aaaaaaaa\ntest', ')'],
  ['several wrappers', '// verifies: B-aaaaaaaa\nawait ((test', '))'],
];

for (const [name, prefix, suffix = ''] of prefixes) {
  // verifies: B-08bf4e79, B-3a4c8236, B-7820a064, B-bb4b7de4
  test(`registration ownership keeps ${name} with multiple siblings and ASI`, () => {
    for (const separator of [';', '']) {
      for (const setup of ['', 'const test = context.test.bind(context);']) {
        const source = `import test from 'node:test';\ntest('outer', async context => {\n${setup}\nconst prior = 1${separator}\n${prefix}('child', () => {})${suffix}${separator}\n// verifies: none -- Independent registration infrastructure check\nawait test('sibling', () => {})\n});`;
        const rows = sites(source);
        assert.deepEqual(rows.map(row => row.title), ['outer', 'child', 'sibling']);
        assert.deepEqual(rows.map(row => row.verifies), [[], ['B-aaaaaaaa'], []]);
        assert.ok(rows.every(row => row.metadata_valid), JSON.stringify(rows));
        assert.equal(rows[2].none_reason, 'Independent registration infrastructure check');
        assert.equal(rows[2].none_lines.length, 1);
      }
    }
  });
}

// verifies: B-08bf4e79, B-7820a064, B-bb4b7de4
test('registration ownership keeps awaited loop anchors and refuses shared missing malformed or unowned anchors', () => {
  const local = "for (const row of [1]) {\n// verifies: B-aaaaaaaa\nawait test('first',()=>{});\n// verifies: none -- Independent registration infrastructure check\nawait (test('second',()=>{}));\n}";
  const imports = "import test from 'node:test';\n";
  assert.ok(sites(imports + local).every(row => row.metadata_valid));
  assert.deepEqual(sites(imports + local).map(row => row.verifies), [['B-aaaaaaaa'], []]);
  for (const source of [
    '// verifies: B-bbbbbbbb\n' + local,
    local.replace('// verifies: B-aaaaaaaa\n', ''),
    local.replace('B-aaaaaaaa', 'unknown'),
    local.replace('await test', 'const intervening = 1;\nawait test'),
  ]) assert.ok(sites(imports + source).every(row => !row.metadata_valid), source);
  for (const prefix of ['void ', 'return ', 'return await ', 'typeof ', '!']) {
    const rows = sites(imports + `test('outer',async()=>{\n// verifies: B-aaaaaaaa\n${prefix}test('child',()=>{});\n});`);
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.metadata_valid === (prefix !== '!')), prefix);
    if (prefix !== '!') assert.deepEqual(rows[1].verifies, ['B-aaaaaaaa'], prefix);
  }
  const conflict = sites(imports + "test('outer',async()=>{\n// verifies: B-aaaaaaaa\nawait\n// verifies: none -- Independent registration infrastructure check\ntest('child',()=>{});\n});");
  assert.equal(conflict[1].metadata_valid, false);
});

function fixture(t) {
  const workspace = fixtureDir('gdd-awaited-ownership-');
  t.after(() => rmSync(workspace, {recursive:true, force:true}));
  const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
  const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
  const env = {...process.env, GDD_GATES_RUNNING:'1'};
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID; delete env.GDD_CERTIFICATION_CONFIG;
  const cli = args => {
    const result = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', workspace, ...args]), {cwd:workspace, env, encoding:'utf8'});
    return {status:result.status, body:JSON.parse(result.stdout)};
  };
  const success = args => { const result = cli(args); assert.equal(result.status, 0, JSON.stringify(result)); return result.body; };
  const git = args => {const result = spawnSync('git', args, {cwd:workspace, encoding:'utf8'}); assert.equal(result.status, 0, result.stderr); return result.stdout;};
  git(['init','-q']); git(['config','user.name','Fixture']); git(['config','user.email','fixture@example.invalid']);
  success(['init']);
  const behavior = success(['behavior','capture','--statement','The ownership fixture returns its original value.','--applies-to','code.mjs']).behavior_id;
  success(['test','configure','--pattern','*.test.mjs','--command',`node --test --test-reporter=${reporter} --test-name-pattern={names} {files}`,'--results','node','--approved-by','Fixture human']);
  return {workspace, cli, success, git, behavior, env};
}

// verifies: B-f73707b0, B-08bf4e79, B-3a4c8236, B-bb4b7de4
test('context registrations keep independent explanations across receiver and parent aliases', t => {
  const {workspace, cli, success, git, behavior, env} = fixture(t);
  for (const [parent, receiver] of [
    ['test', 'context'], ['test', 'copy'], ['parent', 'context'],
    ['parent', 'copy'], ['api.test', 'copy'], ['(api["test"])', 'context'],
  ]) {
    const imported = parent.includes('api') ? '* as api' : parent === 'parent' ? '{test as parent}' : 'test';
    const source = `import ${imported} from 'node:test';\n// verifies: none -- Parent only schedules independent infrastructure checks\n${parent}('outer', async context => {\nconst copy = context;\n// verifies: none -- Child only checks independent registration infrastructure\nawait ${receiver}.test('child', () => {});\n});\n`;
    const rows = sites(source);
    assert.deepEqual(rows.map(row => row.title), ['outer', 'child'], source);
    assert.ok(rows.every(row => row.metadata_valid), JSON.stringify(rows));
    assert.deepEqual(rows.map(row => row.none_reason), [
      'Parent only schedules independent infrastructure checks',
      'Child only checks independent registration infrastructure',
    ]);
    writeFileSync(join(workspace,'cases.test.mjs'), source);
    writeFileSync(join(workspace,'code.mjs'),`// governs: ${behavior}\nexport function value(){return 1;}\n`);
    git(['add','.']); git(['commit','-qm','context registration baseline']);
    const goal = success(['goal','start','--title',`Context ${parent} ${receiver}`,'--outcome','Retain explained context registrations','--success','Execute new context registrations','--legacy-source',`Isolated context fixture ${parent} ${receiver}`,'--approved-by','Test Approver']).goal_id;
    success(['work','add','--goal',goal,'--title','Record context explanation repair','--kind','engineering','--capability','implement','--satisfies','SC-0001']);
    success(['work','start','--goal',goal,'--node','WORK-0001']);
    writeFileSync(join(workspace,'cases.test.mjs'), source.replace("'child'", "'new child'"));
    const audit = success(['audit','--anchors','--path','cases.test.mjs']);
    assert.deepEqual(audit.test_unverified, []);
    assert.deepEqual(audit.test_verifies_none.map(row => row.reason), rows.map(row => row.none_reason));
    success(['work','done','--satisfies','SC-0001','--claim','fixture work delivering the criterion this test asserts on','--goal',goal,'--node','WORK-0001','--changed','cases.test.mjs','--reused','none|Isolated fixture checks independent context annotation ownership']);
    const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
    const brief = spawnSync(process.execPath, fixtureControllerArgs([controller,'--workspace',workspace,'certify','brief','--goal',goal]), {cwd:workspace,env,encoding:'utf8'});
    assert.equal(brief.status, 0, brief.stdout + brief.stderr);
    assert.match(brief.stdout, /Tests verifying no behavior:/);
    for (const row of rows) assert.ok(brief.stdout.includes(row.none_reason), brief.stdout);
    const targeted = cli(['test','run','--goal',goal]);
    if (targeted.status !== 0) {
      assert.equal(targeted.body.code, 'test_selection_unavailable', JSON.stringify(targeted));
      assert.match(targeted.body.message, /unsupported registration form/);
    } else assert.equal(targeted.body.passed, true, JSON.stringify(targeted));
    const run = success(['test','all']);
    assert.equal(run.passed, true, JSON.stringify(run));
    const instances = run.groups.flatMap(group => group.invocations.flatMap(invocation => invocation.instances));
    const child = instances.find(row => row.title === 'new child');
    assert.equal(child?.binding.status, 'bound', JSON.stringify(instances));
    assert.equal(child.binding.source.none_reason, 'Child only checks independent registration infrastructure');
  }
  for (const source of [
    "function ordinary(context) { context.test('unknown child',()=>{}); }",
    "import test from 'node:test'; const holder = {}; holder.test('outer',context=>{ context.test('unknown child',()=>{}); });",
    "import test from 'node:test'; factory(test)('outer',context=>{ context.test('unknown child',()=>{}); });",
    "import * as api from 'node:test'; api[unknown]('outer',context=>{ context.test('unknown child',()=>{}); });",
    "import test from 'node:test'; test('outer',context=>{ context.it('unknown child',()=>{}); });",
    "import test from 'node:test'; test('outer',context=>{ context = {}; context.test('unknown child',()=>{}); });",
    "import test from 'node:test'; test('outer',context=>{ const copy = {}; copy.test('unknown child',()=>{}); });",
  ]) assert.ok(!sites(source).some(row => row.title === 'unknown child'), source);
});

// verifies: B-f73707b0, B-08bf4e79, B-3a4c8236, B-bb4b7de4
test('context sibling receivers keep lexical identity and local explanations', () => {
  for (const [parent, child] of [
    ['parent', '(copy).test'], ['parent', 'copy["test"]'],
    ['(parent)', 'copy.test'], ['parent.only', 'copy.test'],
  ]) {
    const source = `import {test as parent} from 'node:test';
// verifies: none -- Parent infrastructure registration explanation
${parent}('outer', async context => {
const copy = context;
// verifies: none -- First sibling infrastructure registration explanation
await ${child}('first', async inner => {
// verifies: none -- Nested infrastructure registration explanation
await inner.test('leaf', () => {});
});
{ const copy = {}; copy.test('helper', () => {}); }
// verifies: B-aaaaaaaa
await copy.test('second', () => {});
});`;
    const rows = sites(source);
    assert.deepEqual(rows.map(row => row.title), ['outer', 'first', 'leaf', 'second'], source);
    assert.ok(rows.every(row => row.metadata_valid), JSON.stringify(rows));
    assert.deepEqual(rows.map(row => row.verifies), [[], [], [], ['B-aaaaaaaa']]);
    assert.deepEqual(rows.map(row => row.none_reason), [
      'Parent infrastructure registration explanation',
      'First sibling infrastructure registration explanation',
      'Nested infrastructure registration explanation', null,
    ]);
  }
});

for (const nested of [true, false]) {
  for (const full of [false, true]) {
    // verifies: B-08bf4e79, B-b2f81460, B-3a4c8236
    test(`targeted unchanged awaited ${nested ? 'bound child' : 'imported sibling'} ${full ? 'full file fails with exact binding' : 'partial file retains traced registration'}`, t => {
      const {workspace, cli, success, git, behavior, env} = fixture(t);
      const outerAnchor = full ? `// verifies: ${behavior}\n` : '';
      const failing = `// verifies: ${behavior}\nawait /* ordinary comment */\n test('child', () => { writeFileSync('child.marker','executed'); assert.equal(value(),1); });\n`;
      const source = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {writeFileSync} from 'node:fs';\nimport {value} from './code.mjs';\n" + (nested
        ? `${outerAnchor}test('outer',async context=>{\nconst test = context.test.bind(context);\n${failing}});\n`
        : `test('container',async()=>{\n${outerAnchor}test('outer',()=>{});\n${failing}});\n`);
      // An imported sibling shares a declaration with the awaited site. Select
      // its container too only for the full-file execution control.
      const baseline = !nested && full ? source.replace("test('container'", outerAnchor + "test('container'") : source;
      writeFileSync(join(workspace,'cases.test.mjs'),baseline);
      writeFileSync(join(workspace,'code.mjs'),`// governs: ${behavior}\nexport function value(){return 1;}\n`);
      git(['add','.']); git(['commit','-qm','unchanged tests baseline']);
      const goal = success(['goal','start','--title','Await ownership','--outcome','Run traced failing child','--success','No empty passing evidence','--legacy-source','Isolated regression fixture','--approved-by','Test Approver']).goal_id;
      writeFileSync(join(workspace,'code.mjs'),`// governs: ${behavior}\nexport function value(){return 2;}\n`);
      git(['add','.']); git(['commit','-qm','change governed production only']);
      assert.equal(git(['diff','HEAD~1..HEAD','--','cases.test.mjs']), '');
      assert.equal(readFileSync(join(workspace,'cases.test.mjs'),'utf8'),baseline);
      const dry = selectTargetedTests(workspace, fileURLToPath(new URL('../', import.meta.url)),
        JSON.parse(readFileSync(join(workspace,'.gdd/goals',goal,'goal.json'),'utf8')));
      const child = dry.tests.find(row => row.title === 'child');
      assert.ok(child, JSON.stringify(dry)); assert.deepEqual(child.verifies,[behavior]);
      assert.equal(dry.untraced_skipped.some(row => row.title === 'child'),false);
      const preview = cli(['test','run','--goal',goal,'--dry-run']);
      assert.equal(preview.status, 0, JSON.stringify(preview));
      assert.deepEqual(preview.body.tests, dry.tests);
      if (!full) {
        // A literal-title filter cannot isolate the nested child, so the proved
        // file runs whole instead of refusing the goal's targeted selection.
        assert.deepEqual(preview.body.whole_files.map(row => [row.path, row.proved, row.included]),
          [['cases.test.mjs', true, 'holds a selected registration']], JSON.stringify(preview));
        assert.match(preview.body.whole_files[0].reason, /nested registrations cannot be isolated/);
      }
      const actual = cli(['test','run','--goal',goal]);
      assert.equal(actual.status,1,JSON.stringify(actual)); assert.equal(actual.body.passed,false);
      assert.equal(actual.body.dirty,false);
      assert.equal(readFileSync(join(workspace,'child.marker'),'utf8'),'executed');
      assert.equal(actual.body.tests.find(row=>row.title==='child').result,'fail');
      const observations = actual.body.groups.flatMap(group=>group.invocations.flatMap(invocation=>invocation.instances ?? []));
      const observation = observations.find(row=>row.title==='child');
      assert.equal(observation.binding.status,'bound',JSON.stringify(observation));
      assert.deepEqual(observation.binding.source.verifies,[behavior]);
      assert.equal(observation.binding.source.line,child.line);
      assert.equal(observation.binding.source.column,child.column);
      const direct = spawnSync(process.execPath,['--test','cases.test.mjs'],{cwd:workspace,env,encoding:'utf8'});
      assert.equal(direct.status,1,direct.stdout + direct.stderr);
      assert.equal(readFileSync(join(workspace,'child.marker'),'utf8'),'executed');
    });
  }
}
