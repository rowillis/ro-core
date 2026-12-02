// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));

function fixture(setup = () => {}) {
  const root = fixtureDir('gdd-work-done-reads-');
  const exec = args => JSON.parse(spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, ...args, '--json']), { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }).stdout);
  const run = args => { const j = exec(args); assert.equal(j.ok, true, JSON.stringify(j)); return j; };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 'f@example.test'); git('config', 'user.name', 'Fixture');
  run(['init']);
  setup({ run, root });
  git('add', '-A'); git('commit', '-qm', 'base');
  const defect = run(['behavior', 'capture', '--statement', 'The fixture has a defect.', '--defect', 'fixture defect']).behavior_id;
  const goal = run(['goal', 'start', '--title', 'Reads', '--outcome', 'Read statements', '--success', 'Read it', '--from-defect', defect, '--input-form', 'none|Fixture accepts no external input forms', '--technical', 'Controller regression fixture without a user-facing outcome']).goal_id;
  run(['work', 'add', '--goal', goal, '--title', 'Change lib']);
  run(['work', 'start', '--goal', goal, '--node', 'WORK-0001']);
  const done = (...extra) => exec(['work', 'done', '--goal', goal, '--node', 'WORK-0001', '--changed', 'lib.mjs', '--out-of-scope', 'Fixture work serving no success criterion', '--reused', 'none|Fixture declaration with nothing to reuse here', ...extra]);
  return { root, goal, defect, run, exec, git, done };
}
const code = r => r.error?.code ?? r.code;

// verifies: B-b8f18de9
test('work done refuses a changed declaration that states no governs or verifies', () => {
  const f = fixture();
  writeFileSync(join(f.root, 'lib.mjs'), 'export function f() { return 1; }\n');
  const r = f.done();
  assert.equal(r.ok, false);
  assert.equal(code(r), 'declaration_unclassified', JSON.stringify(r));
});

// verifies: B-862f9417
test('work done refuses an unread statement, accepts --statement-read, and records the reading', () => {
  let b;
  const f = fixture(({ run, root }) => {
    b = run(['behavior', 'capture', '--statement', 'The fixture returns one.', '--applies-to', 'lib.mjs']).behavior_id;
    writeFileSync(join(root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 1; }\n`);
  });
  writeFileSync(join(f.root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 2; }\n`);
  const waiver = `${b}|Fixture change leaves the rule as stated here`;
  const unread = f.done('--unaffected', waiver);
  assert.equal(unread.ok, false);
  assert.equal(code(unread), 'statement_unread', JSON.stringify(unread));
  const read = f.done('--unaffected', waiver, '--statement-read', `${b}|The statement still describes what f returns`);
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.deepEqual(read.event.payload.statement_reads, [{ behavior_id: b, judgement: 'The statement still describes what f returns' }]);
});

// verifies: B-862f9417
test('work done refuses an unread statement for a governed declaration changed in a commit made before work done', () => {
  let b;
  const f = fixture(({ run, root }) => {
    b = run(['behavior', 'capture', '--statement', 'The fixture returns one.', '--applies-to', 'lib.mjs']).behavior_id;
    writeFileSync(join(root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 1; }\n`);
  });
  writeFileSync(join(f.root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 2; }\n`);
  f.git('add', '-A'); f.git('commit', '-qm', 'change lib before work done');
  const waiver = `${b}|Fixture change leaves the rule as stated here`;
  const unread = f.done('--unaffected', waiver);
  assert.equal(unread.ok, false);
  assert.equal(code(unread), 'statement_unread', JSON.stringify(unread));
  const read = f.done('--unaffected', waiver, '--statement-read', `${b}|The statement still describes what f returns`);
  assert.equal(read.ok, true, JSON.stringify(read));
});

// verifies: B-862f9417
test('goal close honors a --statement-read given at work done without repeating it', () => {
  let b;
  const f = fixture(({ run, root }) => {
    b = run(['behavior', 'capture', '--statement', 'The fixture returns one.', '--applies-to', 'lib.mjs']).behavior_id;
    writeFileSync(join(root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 1; }\n`);
  });
  writeFileSync(join(f.root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 2; }\n`);
  const waiver = `${b}|Fixture change leaves the rule as stated here`;
  const read = f.exec(['work', 'done', '--goal', f.goal, '--node', 'WORK-0001', '--changed', 'lib.mjs', '--satisfies', 'SC-0001', '--claim', 'Fixture work delivering the criterion this test asserts on', '--reused', 'none|Fixture declaration with nothing to reuse here', '--unaffected', waiver, '--statement-read', `${b}|The statement still describes what f returns`]);
  assert.equal(read.ok, true, JSON.stringify(read));
  f.run(['evidence', 'record', '--goal', f.goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'fixture criterion check']);
  f.run(['behavior', 'amend', '--behavior', f.defect, '--resolves-defect']);
  f.run(['test', 'registry', 'init', '--goal', f.goal, '--empty', '--reason', 'Fixture goal has no tests of its own to register']);
  f.git('add', '-A'); f.git('commit', '-qm', 'change lib');
  f.run(['evidence', 'record', '--goal', f.goal, '--subject', f.goal, '--kind', 'certification', '--verdict', 'pass', '--producer', 'opus/reasoning', '--certifier', 'a person', '--manual', '--approved-by', 'fixture person', '--basis', 'verified', '--summary', 'certified for fixture purposes']);
  const closed = f.exec(['goal', 'close', '--goal', f.goal, '--dry-run', '--changed', 'lib.mjs']);
  // The overlap and statement-read gates pass on the recorded reading; the
  // delta gate, which follows them, is the one that answers.
  assert.equal(code(closed), 'no_behavior_delta', JSON.stringify(closed));
  assert.notEqual(code(closed), 'statement_unread', JSON.stringify(closed));
  assert.notEqual(code(closed), 'behavior_overlap_unaddressed', JSON.stringify(closed));
});

// verifies: B-32f943f0, B-d3f53dd7
test('work done records a behavior whose anchored declaration is byte-identical as controller_unaffected and does not ask for a waiver', () => {
  let a, b;
  const body = n => `// governs: ${a}\nexport function f() { return ${n}; }\n\n// governs: ${b}\nexport function g() { return f() * 0 + 1; }\n`;
  const f = fixture(({ run, root }) => {
    a = run(['behavior', 'capture', '--statement', 'The fixture returns one from f.', '--applies-to', 'lib.mjs']).behavior_id;
    b = run(['behavior', 'capture', '--statement', 'The fixture returns one from g.', '--applies-to', 'lib.mjs']).behavior_id;
    writeFileSync(join(root, 'lib.mjs'), body(1));
  });
  writeFileSync(join(f.root, 'lib.mjs'), body(2));
  f.git('add', '-A'); f.git('commit', '-qm', 'change f before work done');
  const done = f.done('--unaffected', `${a}|Fixture change leaves the rule as stated here`, '--statement-read', `${a}|The statement still describes what f returns`);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(done.event.payload.controller_unaffected, [b]);
  assert.equal((done.event.payload.unaffected || []).some(w => w.behavior_id === b), false);
});

// verifies: B-32f943f0, B-d3f53dd7
test('work done still asks about a behavior with a file_grain entry for the changed file while it is anchored at an unchanged declaration elsewhere', () => {
  let a, b;
  const lib = n => `// governs: ${a}\nexport const one = ${n};\n`;
  const f = fixture(({ run, root }) => {
    a = run(['behavior', 'capture', '--statement', 'The fixture exports one.', '--applies-to', 'lib.mjs']).behavior_id;
    b = run(['behavior', 'capture', '--statement', 'The fixture returns one from other.', '--applies-to', 'lib.mjs', '--applies-to', 'other.mjs', '--file-grain', 'lib.mjs|No single declaration of lib decides this rule']).behavior_id;
    writeFileSync(join(root, 'lib.mjs'), lib(1));
    writeFileSync(join(root, 'other.mjs'), `// governs: ${b}\nexport function g() { return 1; }\n`);
  });
  writeFileSync(join(f.root, 'lib.mjs'), lib(2));
  f.git('add', '-A'); f.git('commit', '-qm', 'change lib before work done');
  const waiverA = ['--unaffected', `${a}|Fixture change leaves the rule as stated here`, '--statement-read', `${a}|The statement still describes the export`];
  const asked = f.done(...waiverA);
  assert.equal(asked.ok, false, JSON.stringify(asked));
  assert.match(JSON.stringify(asked), new RegExp(b));
  const answered = f.done(...waiverA, '--unaffected', `${b}|Fixture change leaves the rule as stated here`);
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.equal((answered.event.payload.controller_unaffected || []).includes(b), false);
});

// verifies: B-32f943f0, B-d3f53dd7
test('work done still asks about a behavior applying to a changed file at file grain while it is anchored at an unchanged declaration elsewhere', () => {
  let a, b;
  const lib = n => `// governs: ${a}\nexport const one = ${n};\n`;
  const f = fixture(({ run, root }) => {
    a = run(['behavior', 'capture', '--statement', 'The fixture exports one.', '--applies-to', 'lib.mjs']).behavior_id;
    b = run(['behavior', 'capture', '--statement', 'The fixture returns one from other.', '--applies-to', 'lib.mjs', '--applies-to', 'other.mjs']).behavior_id;
    writeFileSync(join(root, 'lib.mjs'), lib(1));
    writeFileSync(join(root, 'other.mjs'), `// governs: ${b}\nexport function g() { return 1; }\n`);
  });
  writeFileSync(join(f.root, 'lib.mjs'), lib(2));
  f.git('add', '-A'); f.git('commit', '-qm', 'change lib before work done');
  const waiverA = ['--unaffected', `${a}|Fixture change leaves the rule as stated here`, '--statement-read', `${a}|The statement still describes the export`];
  const asked = f.done(...waiverA);
  assert.equal(asked.ok, false, JSON.stringify(asked));
  assert.match(JSON.stringify(asked), new RegExp(b));
  const answered = f.done(...waiverA, '--unaffected', `${b}|Fixture change leaves the rule as stated here`);
  assert.equal(answered.ok, true, JSON.stringify(answered));
  assert.equal((answered.event.payload.controller_unaffected || []).includes(b), false);
});
