// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const real = fileURLToPath(new URL('..', import.meta.url));
const GOAL = 'GOAL-2026-10-fixture';
const EDITED = 'B-11111111';
const UNEDITED = 'B-22222222';
const PATH_ONLY = 'B-33333333';
const stubController = `
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync('calls.jsonl', JSON.stringify(args) + '\\n');
const stub = JSON.parse(readFileSync('stub.json', 'utf8'));
const result = args.includes('--unaffected') ? stub.second : stub.first;
process.stdout.write(JSON.stringify(result, null, 2) + '\\n');
process.exitCode = result.ok === false ? 1 : 0;
`;
const original = `// governs: ${EDITED}
export function edited() {
  return 1;
}

// governs: ${UNEDITED}
export function unedited() {
  return 2;
}
`;
function overlapRefusal(ids, added = {}) {
  return {
    ok: false, code: 'behavior_overlap_unaddressed', message: 'unaddressed',
    details: { goal_id: GOAL, unaddressed: ids.map(behavior_id => ({ behavior_id, ...(added[behavior_id] ? { added_by: added[behavior_id] } : {}) })), changed: ['src/a.mjs'], grain: [] },
  };
}
function fixture({ second = { ok: true, command: 'goal close' }, ids = [EDITED, UNEDITED, PATH_ONLY], edit = true, added = {} } = {}) {
  const root = fixtureDir('gdd-close-waivers-');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 'fixture@example.test'); git('config', 'user.name', 'Fixture');
  mkdirSync(join(root, '.gdd-controller', 'scripts'), { recursive: true });
  copyFileSync(join(real, 'scripts', 'close-waivers.mjs'), join(root, '.gdd-controller', 'scripts', 'close-waivers.mjs'));
  symlinkSync(join(real, 'lib'), join(root, '.gdd-controller', 'lib'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(root, '.gdd-controller', 'gdd.mjs'), stubController);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.mjs'), original);
  git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(root, '.gdd', 'goals', GOAL), { recursive: true });
  writeFileSync(join(root, '.gdd', 'goals', GOAL, 'goal.json'), JSON.stringify({ base_commit: base }));
  if (edit) writeFileSync(join(root, 'src', 'a.mjs'), original.replace('return 1;', 'return 10;'));
  git('add', '-A'); git('commit', '-qm', 'goal work', '--allow-empty');
  writeFileSync(join(root, 'stub.json'), JSON.stringify({ first: overlapRefusal(ids, added), second }));
  const run = (...args) => spawnSync(process.execPath, [join(root, '.gdd-controller', 'scripts', 'close-waivers.mjs'), ...args], { cwd: root, encoding: 'utf8' });
  const calls = () => {
    try { return readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)); } catch { return []; }
  };
  const assessed = value => {
    const file = join(root, 'assessed.json');
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  return { root, run, calls, assessed, git, head: git('rev-parse', '--short', 'HEAD') };
}
const unaffectedOf = call => call.flatMap((arg, i) => (arg === '--unaffected' ? [call[i + 1]] : []));

// verifies: B-53561a08
test('waives anchored-but-unedited and path-only behaviors from the diff and closes', () => {
  const f = fixture({ ids: [UNEDITED, PATH_ONLY] });
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const calls = f.calls();
  assert.equal(calls.length, 2);
  assert.deepEqual(unaffectedOf(calls[1]), [
    `${UNEDITED}|This goal did not edit any declaration this rule is anchored at in src/a.mjs; judged from the goal's diff up to ${f.head}, no test result was checked`,
    `${PATH_ONLY}|This rule has no anchor in the files this goal changed and applies to them by path only; judged from the goal's diff up to ${f.head}, no test result was checked`,
  ]);
  assert.ok(calls[1].includes('--changed') && calls[1].includes('src/a.mjs'));
});

// verifies: B-53561a08
test('exits 2 listing B-… at file:line for an edited anchor and does not retry the close', () => {
  const f = fixture();
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs');
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, new RegExp(`${EDITED} at src/a.mjs:1\\b`));
  assert.doesNotMatch(r.stdout, new RegExp(`${UNEDITED} at`));
  assert.doesNotMatch(r.stdout, new RegExp(`${PATH_ONLY} at`));
  assert.equal(f.calls().length, 1);
});

// verifies: B-53561a08
test('--assessed supplies the edited behavior reason and is ignored for non-edited behaviors', () => {
  const f = fixture();
  const file = f.assessed({ [EDITED]: 'Checked: the new return value is covered by the rule.', [UNEDITED]: 'A person wrote this but the diff wins.' });
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs', '--assessed', file);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const unaffected = unaffectedOf(f.calls()[1]);
  assert.equal(unaffected.length, 3);
  assert.ok(unaffected.includes(`${EDITED}|Checked: the new return value is covered by the rule.`));
  assert.ok(unaffected.some(item => item.startsWith(`${UNEDITED}|This goal did not edit any declaration`)));
  assert.ok(!unaffected.some(item => item.includes('A person wrote this')));
});

// verifies: B-53561a08
test('--assessed missing one edited behavior still stops with exit 2', () => {
  const f = fixture({ ids: [EDITED, UNEDITED] });
  const file = f.assessed({ [UNEDITED]: 'Not the edited one, so it is ignored.' });
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs', '--assessed', file);
  assert.equal(r.status, 2);
  assert.match(r.stdout, new RegExp(EDITED));
  assert.equal(f.calls().length, 1);
});

// verifies: B-53561a08
test('rejects --assessed forms outside a B-id to non-empty string object, closing nothing', () => {
  for (const bad of ['not json', '[]', '"text"', '{"B-1":"x"}', `{"${EDITED}":""}`, `{"${EDITED}":"   "}`, `{"${EDITED}":3}`]) {
    const f = fixture();
    const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs', '--assessed', f.assessed(bad));
    assert.equal(r.status, 1, bad);
    assert.equal(JSON.parse(r.stdout).code, 'invalid_value', bad);
    assert.equal(f.calls().length, 0, bad);
  }
});

// verifies: B-53561a08
test('rejects an --assessed file that does not exist, closing nothing', () => {
  const f = fixture();
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs', '--assessed', join(f.root, 'missing.json'));
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).code, 'invalid_value');
  assert.equal(f.calls().length, 0);
});

// verifies: B-53561a08
test('refuses a flag it does not accept as invalid_value', () => {
  const f = fixture();
  const r = f.run('--goal', 'fixture', '--deviation', 'invented reason that must never be written');
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).code, 'invalid_value');
  assert.equal(f.calls().length, 0);
});

// verifies: B-53561a08
test('prints plan_divergence_unstated and any other refusal unchanged with exit 1', () => {
  const refusal = { ok: false, code: 'plan_divergence_unstated', message: 'state a deviation', details: { directions: ['unforecast_established'] } };
  const retried = fixture({ ids: [UNEDITED], second: refusal });
  const r = retried.run('--goal', 'fixture', '--changed', 'src/a.mjs');
  assert.equal(r.status, 1);
  assert.deepEqual(JSON.parse(r.stdout), refusal);
  assert.ok(!retried.calls().flat().includes('--deviation'));
  const direct = fixture();
  writeFileSync(join(direct.root, 'stub.json'), JSON.stringify({ first: refusal, second: {} }));
  const r2 = direct.run('--goal', 'fixture', '--changed', 'src/a.mjs');
  assert.equal(r2.status, 1);
  assert.deepEqual(JSON.parse(r2.stdout), refusal);
  assert.equal(direct.calls().length, 1);
});

// verifies: B-53561a08
test('a behavior added to the refusal by a changed test or a conflict, with no anchor in the changed files, stops for a reason instead of a path-only waiver', () => {
  for (const label of ['verified_by_changed_test', 'in_conflict_with']) {
    const f = fixture({ ids: [PATH_ONLY, UNEDITED], added: { [PATH_ONLY]: label, [UNEDITED]: label } });
    const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs');
    assert.equal(r.status, 2, label + r.stdout);
    assert.match(r.stdout, new RegExp(`${PATH_ONLY} \\(${label}`));
    assert.doesNotMatch(r.stdout, new RegExp(UNEDITED));
    assert.equal(f.calls().length, 1);
    const written = fixture({ ids: [PATH_ONLY], added: { [PATH_ONLY]: label } });
    const ok = written.run('--goal', 'fixture', '--changed', 'src/a.mjs', '--assessed', written.assessed({ [PATH_ONLY]: 'Checked by a person.' }));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.deepEqual(unaffectedOf(written.calls()[1]), [`${PATH_ONLY}|Checked by a person.`]);
  }
});

// verifies: B-53561a08
test('a deletion inside an anchored declaration counts as edited', () => {
  const f = fixture({ ids: [EDITED], edit: false });
  writeFileSync(join(f.root, 'src', 'a.mjs'), original.replace('  return 1;\n', ''));
  f.git('commit', '-qam', 'delete');
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs');
  assert.equal(r.status, 2, r.stdout);
});

// verifies: B-53561a08
test('an uncommitted edit inside an anchored declaration counts as edited', () => {
  const f = fixture({ ids: [EDITED], edit: false });
  writeFileSync(join(f.root, 'src', 'a.mjs'), original.replace('return 1;', 'return 10;'));
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs');
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, new RegExp(`${EDITED} at src/a.mjs:1`));
  assert.deepEqual(f.calls().length, 1);
});

// verifies: B-53561a08
test('an uncommitted edit above an anchor does not shift the unedited anchor into the edit', () => {
  const f = fixture({ ids: [UNEDITED], edit: false });
  writeFileSync(join(f.root, 'src', 'a.mjs'), original.replace('return 1;', 'return 10;'));
  const r = f.run('--goal', 'fixture', '--changed', 'src/a.mjs');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(unaffectedOf(f.calls()[1]).length, 1);
});

// verifies: B-53561a08
test('a new untracked changed file counts as wholly edited', () => {
  const f = fixture({ ids: [EDITED], edit: false });
  writeFileSync(join(f.root, 'src', 'b.mjs'), `// governs: ${EDITED}\nexport function b() {\n  return 3;\n}\n`);
  const refusal = JSON.parse(readFileSync(join(f.root, 'stub.json'), 'utf8'));
  refusal.first.details.changed = ['src/b.mjs'];
  writeFileSync(join(f.root, 'stub.json'), JSON.stringify(refusal));
  const r = f.run('--goal', 'fixture', '--changed', 'src/b.mjs');
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, new RegExp(`${EDITED} at src/b.mjs:1`));
});
