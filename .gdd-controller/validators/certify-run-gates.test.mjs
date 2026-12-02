// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { reportInvocation } from './certification-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;

// A registry goal certified by a reviewer that leaves a marker file when invoked.
function fixture(setup = () => {}) {
  const root = fixtureDir('gdd-certify-gates-');
  const env = { ...process.env, GDD_GATES_RUNNING: '1' };
  delete env.GDD_CERTIFICATION_CONFIG;
  const exec = args => spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, ...args, '--json']), { encoding: 'utf8', env, maxBuffer: 20 * 1024 * 1024 });
  const run = args => { const r = exec(args); assert.ok(r.stdout, r.stderr); const j = JSON.parse(r.stdout); assert.equal(j.ok, true, r.stdout); return j; };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 'f@example.test'); git('config', 'user.name', 'Fixture');
  run(['init']);
  writeFileSync(join(root, 'product.test.mjs'), "import test from 'node:test';\ntest('first', () => {});\ntest('second', () => {});\n");
  run(['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Fixture']);
  setup({ run, root });
  git('add', '-A'); git('commit', '-qm', 'base');
  const defect = run(['behavior', 'capture', '--statement', 'The fixture has a defect.', '--defect', 'fixture defect']).behavior_id;
  const goal = run(['goal', 'start', '--title', 'Gates', '--outcome', 'Gate certification', '--success', 'Gate it', '--from-defect', defect, '--input-form', 'none|Fixture accepts no external input forms', '--technical', 'Controller regression fixture without a user-facing outcome']).goal_id;
  run(['test', 'registry', 'init', '--goal', goal, '--test', 'product.test.mjs::first']);
  const marker = join(root, 'reviewer-ran');
  run(['certify', 'configure', '--reviewer', 'fixture', '--invoke', reportInvocation(`touch '${marker.replace(/\\/g, '/')}'; printf 'VERDICT: PASS\\n'`), '--approved-by', 'Fixture']);
  const runTests = () => {
    const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; delete e.GDD_GATES_RUNNING;
    const r = spawnSync(process.execPath, fixtureControllerArgs([controller, '--workspace', root, 'test', 'run', '--goal', goal, '--json']), { encoding: 'utf8', env: e });
    assert.equal(JSON.parse(r.stdout).ok, true, r.stdout);
  };
  return { root, goal, exec, run, git, marker, runTests };
}
const refusal = r => JSON.parse(r.stdout);
const code = r => r.error?.code ?? r.code;

// verifies: B-9eb0f797, B-9da8d4a1
test('certify run on a goal refuses a pending registry test before any reviewer runs', () => {
  const f = fixture();
  f.git('add', '-A'); f.git('commit', '-qm', 'goal');
  const r = refusal(f.exec(['certify', 'run', '--goal', f.goal]));
  assert.equal(r.ok, false);
  assert.equal(code(r), 'tests_pending', JSON.stringify(r));
  assert.equal(existsSync(f.marker), false);
});

// verifies: B-9eb0f797
test('certify run on a goal refuses a changed declaration that states no governs or verifies', () => {
  const f = fixture();
  f.runTests();
  writeFileSync(join(f.root, 'lib.mjs'), 'export function f() { return 1; }\n');
  f.git('add', '-A'); f.git('commit', '-qm', 'code');
  const r = refusal(f.exec(['certify', 'run', '--goal', f.goal]));
  assert.equal(r.ok, false);
  assert.equal(code(r), 'declaration_unclassified', JSON.stringify(r));
  assert.equal(existsSync(f.marker), false);
});

// verifies: B-9eb0f797
test('certify run on a goal refuses a waived behavior change that records no behavior delta', () => {
  const f = fixture();
  f.runTests();
  const b = f.run(['behavior', 'capture', '--statement', 'The fixture returns one.', '--applies-to', 'lib.mjs']).behavior_id;
  writeFileSync(join(f.root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 1; }\n`);
  f.git('add', '-A'); f.git('commit', '-qm', 'code');
  f.run(['work', 'add', '--goal', f.goal, '--title', 'Change lib']);
  f.run(['work', 'start', '--goal', f.goal, '--node', 'WORK-0001']);
  f.run(['work', 'done', '--goal', f.goal, '--node', 'WORK-0001', '--changed', 'lib.mjs', '--out-of-scope', 'Fixture work serving no success criterion', '--reused', 'none|Fixture declaration with nothing to reuse here', '--unaffected', `${b}|Fixture change leaves the rule as stated here`]);
  const r = refusal(f.exec(['certify', 'run', '--goal', f.goal]));
  assert.equal(r.ok, false);
  assert.equal(code(r), 'no_behavior_delta', JSON.stringify(r));
  assert.equal(existsSync(f.marker), false);
});

// verifies: B-9eb0f797, B-9da8d4a1, B-79f99dc2
test('certify run on a goal refuses a governed declaration whose statement no one has read before any reviewer runs', () => {
  let b;
  const f = fixture(({ run, root }) => {
    b = run(['behavior', 'capture', '--statement', 'The fixture returns one.', '--applies-to', 'lib.mjs']).behavior_id;
    writeFileSync(join(root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 1; }\n`);
  });
  f.runTests();
  // `work done` itself refuses an unread statement once the declaration has
  // changed, so the work is recorded first and the declaration changes after.
  writeFileSync(join(f.root, 'notes.md'), 'notes\n');
  f.run(['work', 'add', '--goal', f.goal, '--title', 'Notes']);
  f.run(['work', 'start', '--goal', f.goal, '--node', 'WORK-0001']);
  f.run(['work', 'done', '--goal', f.goal, '--node', 'WORK-0001', '--changed', 'notes.md', '--out-of-scope', 'Fixture work serving no success criterion', '--unaffected', `${b}|Fixture change leaves the rule as stated here`]);
  writeFileSync(join(f.root, 'lib.mjs'), `// governs: ${b}\nexport function f() { return 2; }\n`);
  f.git('add', '-A'); f.git('commit', '-qm', 'code');
  const r = refusal(f.exec(['certify', 'run', '--goal', f.goal]));
  assert.equal(r.ok, false);
  assert.equal(code(r), 'statement_unread', JSON.stringify(r));
  assert.equal(existsSync(f.marker), false);
});
