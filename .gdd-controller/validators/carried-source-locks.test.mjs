// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import { preTargetedCloseFixture } from "./legacy-close-fixture.mjs";
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { hostPlatformAdapter } from '../lib/platform.mjs';

const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));
const runtimeSource = fileURLToPath(new URL('../commands/_runtime.mjs', import.meta.url));

// verifies: B-6bf0f408, B-df169aee, B-7a5f84b4, B-165ab79a
test('carried rollback snapshots follow source admission and a failed preview restores no bytes', () => {
  const source = readFileSync(runtimeSource, 'utf8');
  const start = source.indexOf('function writeCarriedSources(');
  const end = source.indexOf('\n/**', start);
  const paths = Object.fromEntries(['goal', 'graph', 'goalDocument', 'goalEvents'].map(name => [name, (root, goal) => join(root, goal, name)]));
  for (const dryRun of [false, true]) {
    let bytes = 'before source admission';
    const restored = [];
    const write = new Function('paths', 'readBytesIfPresent', 'restoreBytes', 'GoalTx', 'ControllerError', 'fail',
      source.slice(start, end) + '; return writeCarriedSources;')(
      paths, () => bytes, (path, snapshot) => { restored.push(snapshot); },
      class {
        constructor(context, goal) {
          if (goal === 'second') throw new Error('fixture source refusal');
          this.goal = { status: 'active' };
          // A writer ahead of admission committed before this transaction read.
          bytes = 'committed before source admission';
        }
        node() { return { type: 'finding', status: 'carried', attributes: { carried_to: 'receiver' } }; }
        commit(event, payload, timing, options) {
          assert.equal(options.retainGoalLock, true);
          if (!dryRun) bytes = 'fan-out write';
        }
      }, class extends Error {},
      (code, message, details) => { throw Object.assign(new Error(message), { code, details }); });
    assert.throws(() => write({ workspace: '/synthetic', dryRun }, [
      { goal_id: 'first', finding_ids: ['FIND-0001'] }, { goal_id: 'second', finding_ids: ['FIND-0001'] },
    ], 'fixture', () => {}, { targetIds: ['receiver'] }), error => {
      assert.equal(error.code, 'carried_close_failed');
      assert.deepEqual(error.details.rolled_back, dryRun ? [] : ['first']);
      return true;
    });
    assert.deepEqual(restored, dryRun ? [] : Array(4).fill('committed before source admission'));
  }
});

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b, B-df169aee
test('source revalidation skips changed targets and statuses and names the actual failing source', () => {
  const source = readFileSync(runtimeSource, 'utf8');
  const start = source.indexOf('function writeCarriedSources(');
  const end = source.indexOf('\n/**', start);
  const paths = Object.fromEntries(['goal', 'graph', 'goalDocument', 'goalEvents'].map(name => [name, (root, goal) => join(root, goal, name)]));
  const mutations = [];
  const restores = [];
  const finding = (status, carried_to, resolution) => ({ type: 'finding', status, attributes: { carried_to, resolution } });
  const nodes = {
    redirected: finding('carried', 'elsewhere'), pending: finding('pending', 'receiver'),
    resolved: finding('resolved', 'receiver', 'Local fix'), accepted: finding('resolved', 'receiver', 'carried to receiver, accepted'),
    unknown: finding('unrecognized', 'receiver'), missing: null,
    other: { type: 'work_item', status: 'carried', attributes: { carried_to: 'receiver' } },
    current: finding('carried', 'receiver'),
  };
  const write = new Function('paths', 'readBytesIfPresent', 'restoreBytes', 'GoalTx', 'ControllerError', 'fail',
    source.slice(start, end) + '; return writeCarriedSources;')(
    paths, () => 'owned snapshot', (path, bytes) => restores.push([path, bytes]),
    class {
      constructor(context, goal) { this.id = goal; this.goal = { status: goal === 'cancelled' ? 'cancelled' : goal === 'migrated' ? 'migrated' : 'active' }; }
      node(id) { return nodes[id]; }
      commit(event, payload) {
        if (this.id === 'failure') throw new Error('fixture failure');
        assert.deepEqual(payload.finding_ids, ['accepted', 'current']);
      }
    }, class extends Error {},
    (code, message, details) => { throw Object.assign(new Error(message), { code, details }); });
  const sources = ['cancelled', 'migrated', 'skipped', 'written', 'failure'].map(goal_id => ({ goal_id,
    finding_ids: goal_id === 'skipped' ? ['redirected', 'pending', 'resolved', 'unknown', 'missing', 'other'] : ['accepted', 'current'] }));
  assert.throws(() => write({ workspace: '/synthetic' }, sources, 'fixture', (tx, id) => mutations.push([tx.id, id]),
    { targetIds: ['receiver'], includeResolved: true }), error => {
    assert.equal(error.code, 'carried_close_failed');
    assert.equal(error.details.goal_id, 'failure');
    assert.deepEqual(error.details.rolled_back, ['written']);
    return true;
  });
  assert.deepEqual(mutations, [['written', 'accepted'], ['written', 'current'], ['failure', 'accepted'], ['failure', 'current']]);
  assert.equal(restores.length, 4);
  for (const [path, bytes] of restores) {
    assert.equal(path.replaceAll('\\', '/').startsWith('/synthetic/written/'), true);
    assert.equal(bytes, 'owned snapshot');
  }
});

function run(root, args) {
  preTargetedCloseFixture(root, args);
  const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', timeout: process.platform === 'win32' ? 45_000 : 15_000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  preTargetedCloseFixture(root, args, JSON.parse(result.stdout));
  const answer = JSON.parse(result.stdout);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  return answer;
}

function graph(root, goal) {
  return JSON.parse(readFileSync(join(root, '.gdd/goals', goal, 'graph.json'), 'utf8'));
}

function setup(mode, { lateFindings = false } = {}) {
  const root = fixtureDir('carried-source-locks-');
  run(root, ['init']);
  const goals = ['a-source', 'b-source', 'receiver'].map(slug => run(root, [
    'goal', 'start', '--slug', slug, '--title', slug, '--outcome', 'Keep records consistent',
    '--success', 'Records persist', '--legacy-source', slug, '--approved-by', 'Test Approver',
  ]).goal_id);
  const [first, second, receiver] = goals;
  const late = lateFindings ? run(root, ['goal', 'start', '--slug', 'c-late-source', '--title', 'Late source', '--outcome', 'Records persist',
    '--success', 'Records persist', '--legacy-source', 'late-fixture', '--approved-by', 'Test Approver']).goal_id : null;
  let behavior;
  if (['amend', 'remove', 'retire'].includes(mode)) {
    behavior = run(root, ['behavior', 'capture', '--statement', 'Fixture behavior', '--applies-to', 'src/fixture.mjs',
      ...(mode === 'retire' ? ['--goal', receiver] : []),
      ...(mode === 'amend' ? ['--defect', 'Fixture defect'] : []),
    ]).behavior_id;
  }
  for (const goal of [first, second]) {
    run(root, ['finding', 'add', '--why', 'fixture finding whose blocking the test decides', '--goal', goal, '--summary', 'Carried observation', '--classification', 'defect', '--non-blocking', '--affects', 'SC-0001']);
    run(root, ['finding', 'carry', '--goal', goal, '--node', 'FIND-0001',
      ...(behavior ? ['--to-behavior', behavior] : ['--to', receiver])]);
  }
  if (late) for (const summary of ['Returned observation', 'Locally repaired observation']) {
    const added = run(root, ['finding', 'add', '--why', 'fixture finding whose blocking the test decides', '--goal', late, '--summary', summary, '--classification', 'defect', '--non-blocking', '--affects', 'SC-0001']);
    run(root, ['finding', 'carry', '--goal', late, '--node', added.event.payload.node_id,
      ...(behavior ? ['--to-behavior', behavior] : ['--to', receiver])]);
  }
  if (['accept', 'retire'].includes(mode)) {
    run(root, ['work', 'add', '--goal', receiver, '--title', 'Build fixture', '--satisfies', 'SC-0001']);
    run(root, ['work', 'start', '--goal', receiver, '--node', 'WORK-0001']);
    run(root, ['work', 'done', '--satisfies', 'SC-0001', '--claim', 'fixture work delivering the criterion this test asserts on', '--goal', receiver, '--node', 'WORK-0001']);
    run(root, ['evidence', 'record', '--goal', receiver, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'Fixture completed']);
    run(root, ['goal', 'close', '--goal', receiver]);
  }
  const command = ['cancel', 'retire'].includes(mode)
    ? ['goal', 'cancel', '--goal', receiver, '--reason', 'Cancel receiver in fixture', '--approved-by', 'Fixture human']
    : mode === 'accept' ? ['goal', 'accept', '--goal', receiver, '--approved-by', 'Fixture human']
    : mode === 'remove' ? ['behavior', 'remove', '--behavior', behavior, '--reason', 'Retire fixture behavior', '--approved-by', 'Fixture human']
    : ['behavior', 'amend', '--behavior', behavior, '--statement', 'Fixed fixture behavior', '--resolves-defect'];
  return { root, goals, first, second, receiver, behavior, late, command };
}

function startCommand(root, args) {
  const child = spawn(process.execPath, [controller, '--workspace', root, ...args]);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', bytes => { stdout += bytes; });
  child.stderr.on('data', bytes => { stderr += bytes; });
  const ended = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', () => {
      try { resolve(JSON.parse(stdout)); }
      catch (error) { reject(new Error(`${stdout}\n${stderr}`, { cause: error })); }
    });
  });
  return { child, ended };
}

async function waitForFanOut(root, first, mode) {
  const deadline = Date.now() + (process.platform === 'win32' ? 15000 : 4000);
  while (graph(root, first).nodes.find(node => node.id === 'FIND-0001').status === 'carried' && Date.now() < deadline) await delay(10);
  assert.equal(graph(root, first).nodes.find(node => node.id === 'FIND-0001').status, mode === 'cancel' ? 'pending' : 'resolved');
}

// verifies: B-6742353c, B-165ab79a
test('carry contention leaves previews and reads lock-free and preserves all bytes', () => {
  const { root, goals, command } = setup('cancel');
  const lock = join(root, '.gdd/.carry.lock');
  const files = goals.flatMap(goal => ['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => join(root, '.gdd/goals', goal, name)));
  const before = files.map(path => readFileSync(path, 'utf8'));
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  try {
    assert.equal(run(root, [...command, '--dry-run']).dry_run, true);
    assert.equal(run(root, ['status', '--goal', goals[0]]).ok, true);
    files.forEach((path, i) => assert.equal(readFileSync(path, 'utf8'), before[i], path));
    for (const goal of goals) assert.equal(existsSync(join(root, '.gdd/goals', goal, '.write.lock')), false);
    assert.equal(readFileSync(lock, 'utf8'), String(process.pid));
  } finally { rmSync(lock); }
  assert.equal(run(root, command).applied, true);
  assert.equal(existsSync(lock), false);
});

async function carriedSourceLocksCase1(mode) {
    const { root, first, second, receiver, behavior, command } = setup(mode);
    const late = run(root, ['goal', 'start', '--slug', 'c-late-source', '--title', 'Late source', '--outcome', 'Records persist',
      '--success', 'Records persist', '--legacy-source', 'alternate-fixture', '--approved-by', 'Test Approver']).goal_id;
    const alternate = run(root, ['goal', 'start', '--slug', 'alternate', '--title', 'Alternate target', '--outcome', 'Records persist',
      '--success', 'Records persist', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).goal_id;
    run(root, ['finding', 'add', '--why', 'fixture finding whose blocking the test decides', '--goal', late, '--summary', 'New incoming observation', '--classification', 'defect', '--non-blocking', '--affects', 'SC-0001']);
    const lock = join(root, '.gdd/goals', second, '.write.lock');
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    const { child, ended } = startCommand(root, command);
    try {
      await waitForFanOut(root, first, mode);
      for (const args of [
        ['finding', 'carry', '--goal', late, '--node', 'FIND-0001', ...(behavior ? ['--to-behavior', behavior] : ['--to', receiver])],
        ['finding', 'carry', '--goal', second, '--node', 'FIND-0001', '--to', alternate],
      ]) {
        const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', timeout: hostPlatformAdapter().subprocessTimeoutMs(5000) });
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.equal(JSON.parse(result.stdout).code, 'carry_busy', result.stdout + result.stderr);
      }
      assert.equal(graph(root, late).nodes.find(node => node.id === 'FIND-0001').status, 'pending');
      assert.equal(graph(root, second).nodes.find(node => node.id === 'FIND-0001').attributes.carried_to, behavior || receiver);
      rmSync(lock);
      const completed = await ended;
      assert.equal(completed.ok, true, JSON.stringify(completed));
      assert.equal(existsSync(join(root, '.gdd/.carry.lock')), false);
      assert.equal(graph(root, second).nodes.find(node => node.id === 'FIND-0001').status, mode === 'cancel' ? 'pending' : 'resolved');
      // A new carry after a cleared defect is valid and files a new defect;
      // retired behaviors and completed goals still refuse the retry.
      const retry = spawnSync(process.execPath, [controller, '--workspace', root, 'finding', 'carry', '--goal', late, '--node', 'FIND-0001',
        ...(behavior ? ['--to-behavior', behavior] : ['--to', receiver])], { encoding: 'utf8' });
      const answer = JSON.parse(retry.stdout);
      assert.equal(answer.ok, mode === 'amend', retry.stdout + retry.stderr);
      if (mode === 'amend') assert.equal(graph(root, late).nodes.find(node => node.id === 'FIND-0001').status, 'carried');
    } finally {
      rmSync(lock, { force: true });
      await ended;
    }
  }

async function carriedSourceLocksCase2(mode) {
    const { root, first, second, late, command } = setup(mode, { lateFindings: true });
    const lock = join(root, '.gdd/goals', second, '.write.lock');
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    const { child, ended } = startCommand(root, command);
    try {
      await waitForFanOut(root, first, mode);
      run(root, ['finding', 'uncarry', '--goal', late, '--node', 'FIND-0001']);
      run(root, ['finding', 'resolve', '--goal', late, '--node', 'FIND-0002', '--resolution', 'Independent local repair']);
      const files = ['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => join(root, '.gdd/goals', late, name));
      const before = files.map(path => readFileSync(path, 'utf8'));
      rmSync(lock);
      const completed = await ended;
      assert.equal(completed.ok, true, JSON.stringify(completed));
      files.forEach((path, i) => assert.equal(readFileSync(path, 'utf8'), before[i], path));
      const affected = [...(completed.closed_carried || []), ...(completed.event?.payload.closed_carried || []), ...(completed.event?.payload.carried_returned || [])];
      assert.equal(affected.some(item => item.goal_id === late), false);
    } finally {
      rmSync(lock, { force: true });
      await ended;
    }
  }

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b, B-6742353c
test("incoming carries and redirects cannot pass cancel fan-out admission", async () => carriedSourceLocksCase1("cancel"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b
test("cancel fan-out revalidates findings after waiting for source ownership", async () => carriedSourceLocksCase2("cancel"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b, B-6742353c
test("incoming carries and redirects cannot pass accept fan-out admission", async () => carriedSourceLocksCase1("accept"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b
test("accept fan-out revalidates findings after waiting for source ownership", async () => carriedSourceLocksCase2("accept"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b, B-6742353c
test("incoming carries and redirects cannot pass amend fan-out admission", async () => carriedSourceLocksCase1("amend"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b
test("amend fan-out revalidates findings after waiting for source ownership", async () => carriedSourceLocksCase2("amend"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b, B-6742353c
test("incoming carries and redirects cannot pass remove fan-out admission", async () => carriedSourceLocksCase1("remove"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b
test("remove fan-out revalidates findings after waiting for source ownership", async () => carriedSourceLocksCase2("remove"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b, B-6742353c
test("incoming carries and redirects cannot pass retire fan-out admission", async () => carriedSourceLocksCase1("retire"));

// verifies: B-82e2795b, B-7a5f84b4, B-1b0a366b
test("retire fan-out revalidates findings after waiting for source ownership", async () => carriedSourceLocksCase2("retire"));

// verifies: B-6742353c, B-7a5f84b4, B-419d989c
test('catalog mutation routes refuse carry contention before reading or changing records', () => {
  const { root } = setup('retire');
  const lock = join(root, '.gdd/.carry.lock');
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  try {
    for (const command of ['behavior capture', 'behavior amend', 'behavior remove', 'behavior report-defect',
      'behavior report-conflict', 'behavior acknowledge', 'decide answer', 'outcome reject', 'outcome retire', 'outcome seed']) {
      const result = spawnSync(process.execPath, [controller, '--workspace', root, ...command.split(' ')], { encoding: 'utf8' });
      assert.equal(JSON.parse(result.stdout).code, 'carry_busy', command + result.stdout + result.stderr);
    }
  } finally { rmSync(lock, { force: true }); }
});

// verifies: B-6bf0f408, B-7a5f84b4, B-419d989c
test('refused completed cancellation preserves a concurrent catalog edit and unrelated goal projection', async () => {
  const { root, first, second, behavior, command } = setup('retire');
  const unrelated = run(root, ['goal', 'start', '--slug', 'unrelated', '--title', 'Unrelated goal',
    '--outcome', 'Keep independent evidence', '--success', 'Evidence persists', '--legacy-source', 'fixture', '--approved-by', 'Test Approver', '--in', 'src/fixture.mjs']).goal_id;
  const lock = join(root, '.gdd/goals', second, '.write.lock');
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  const { ended } = startCommand(root, command);
  try {
    await waitForFanOut(root, first, 'retire');
    const amendment = ['behavior', 'amend', '--behavior', behavior, '--statement', 'Concurrent catalog statement'];
    const busy = spawnSync(process.execPath, [controller, '--workspace', root, ...amendment], { encoding: 'utf8' });
    assert.equal(JSON.parse(busy.stdout).code, 'carry_busy');
    run(root, ['evidence', 'record', '--goal', unrelated, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass',
      '--summary', 'Independent acknowledged evidence']);
    const files = ['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => join(root, '.gdd/goals', unrelated, name));
    const before = files.map(path => readFileSync(path, 'utf8'));
    assert.equal((await ended).code, 'carried_close_failed');
    files.forEach((path, index) => assert.equal(readFileSync(path, 'utf8'), before[index], path));
    run(root, amendment);
    assert.equal(JSON.parse(readFileSync(join(root, '.gdd/behaviors', `${behavior}.json`))).statement, 'Concurrent catalog statement');
    assert.match(readFileSync(files[2], 'utf8'), /Independent acknowledged evidence/);
  } finally {
    rmSync(lock, { force: true });
    await ended;
  }
});

// verifies: B-6bf0f408, B-7a5f84b4, B-df169aee, B-419d989c
test('cancellation failure after retirement restores source and unrelated projections in reverse write order', () => {
  const { root, goals, first, receiver, behavior, command } = setup('retire');
  run(root, ['goal', 'amend', '--goal', first, '--in', 'src/fixture.mjs', '--approved-by', 'Fixture human']);
  const unrelated = run(root, ['goal', 'start', '--slug', 'unrelated', '--title', 'Unrelated goal',
    '--outcome', 'Keep independent evidence', '--success', 'Evidence persists', '--legacy-source', 'fixture', '--approved-by', 'Test Approver', '--in', 'src/fixture.mjs']).goal_id;
  // Refuse the receiver commit only after source fan-out and retirement ran.
  const receiverFile = join(root, '.gdd/goals', receiver, 'goal.json');
  const invalid = JSON.parse(readFileSync(receiverFile));
  delete invalid.title;
  writeFileSync(receiverFile, JSON.stringify(invalid));
  const files = [...goals, unrelated].flatMap(goal => ['goal.json', 'graph.json', 'goal.md', 'events.jsonl']
    .map(name => join(root, '.gdd/goals', goal, name))).concat(join(root, '.gdd/behaviors', `${behavior}.json`));
  const before = files.map(path => readFileSync(path, 'utf8'));
  const refused = spawnSync(process.execPath, [controller, '--workspace', root, ...command], { encoding: 'utf8' });
  assert.equal(JSON.parse(refused.stdout).code, 'schema_violation', refused.stdout + refused.stderr);
  files.forEach((path, index) => assert.equal(readFileSync(path, 'utf8'), before[index], path));
  assert.equal(existsSync(join(root, '.gdd/.carry.lock')), false);
  for (const goal of [...goals, unrelated]) assert.equal(existsSync(join(root, '.gdd/goals', goal, '.write.lock')), false);
});

// verifies: B-6bf0f408, B-7a5f84b4, B-419d989c
test('retirement journals a newly affected goal discovered after cancellation admission', async () => {
  const { root, first, second, receiver, command } = setup('retire');
  run(root, ['goal', 'accept', '--goal', receiver, '--approved-by', 'Fixture human']);
  const receiverFile = join(root, '.gdd/goals', receiver, 'goal.json');
  const invalid = JSON.parse(readFileSync(receiverFile));
  delete invalid.title;
  writeFileSync(receiverFile, JSON.stringify(invalid));
  const lock = join(root, '.gdd/goals', second, '.write.lock');
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  const { ended } = startCommand(root, command);
  try {
    await waitForFanOut(root, first, 'retire');
    const goal = run(root, ['goal', 'start', '--slug', 'newly-affected', '--title', 'Newly affected goal',
      '--outcome', 'Keep independent evidence', '--success', 'Evidence persists', '--legacy-source', 'fixture', '--approved-by', 'Test Approver', '--in', 'src/fixture.mjs']).goal_id;
    run(root, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass',
      '--summary', 'Evidence committed after cancellation admission']);
    const files = ['goal.json', 'graph.json', 'goal.md', 'events.jsonl'].map(name => join(root, '.gdd/goals', goal, name));
    const before = files.map(path => readFileSync(path, 'utf8'));
    rmSync(lock);
    assert.equal((await ended).code, 'schema_violation');
    files.forEach((path, index) => assert.equal(readFileSync(path, 'utf8'), before[index], path));
    assert.equal(graph(root, first).nodes.find(node => node.id === 'FIND-0001').status, 'carried');
    assert.equal(existsSync(join(root, '.gdd/goals', goal, '.write.lock')), false);
  } finally {
    rmSync(lock, { force: true });
    await ended;
  }
});

async function carriedSourceLocksCase3(mode) {
    const { root, goals, first, second, command } = setup(mode);
    const file = (goal, name) => join(root, '.gdd/goals', goal, name);
    const lock = file(second, '.write.lock');
    // A real live owner makes the second source refuse after five seconds.
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    const child = spawn(process.execPath, [controller, '--workspace', root, ...command]);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', bytes => { stdout += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    const ended = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    try {
      const deadline = Date.now() + (process.platform === 'win32' ? 15000 : 4000);
      while (graph(root, first).nodes.find(node => node.id === 'FIND-0001').status === 'carried' && Date.now() < deadline) await delay(10);
      assert.equal(graph(root, first).nodes.find(node => node.id === 'FIND-0001').status, mode === 'cancel' ? 'pending' : 'resolved');
      // Source ownership must continue after its commit, through refusal recovery.
      assert.equal(existsSync(file(first, '.write.lock')), true);
      const evidenceArgs = ['evidence', 'record', '--goal', first, '--subject', 'SC-0001',
        '--kind', 'test', '--verdict', 'pass', '--summary', 'Concurrent writer must survive rollback'];
      const writer = startCommand(root, evidenceArgs);
      let evidence = await writer.ended;
      await ended;
      const refused = JSON.parse(stdout);
      assert.equal(refused.code, 'carried_close_failed', stdout + stderr);
      assert.equal(existsSync(join(root, '.gdd/.carry.lock')), false);
      // Both lock waits have the same deadline; refusal can win the rollback race.
      if (!evidence.ok) {
        assert.equal(evidence.code, 'goal_busy', JSON.stringify(evidence));
        assert.equal(graph(root, first).nodes.some(node => node.type === 'evidence' && node.attributes.summary === 'Concurrent writer must survive rollback'), false);
        evidence = run(root, evidenceArgs);
      }
      assert.equal(evidence.applied, true);
      const saved = graph(root, first);
      assert.equal(saved.nodes.find(node => node.id === 'FIND-0001').status, 'carried');
      assert.ok(saved.nodes.some(node => node.type === 'evidence' && node.attributes.summary === 'Concurrent writer must survive rollback'));
      const events = readFileSync(file(first, 'events.jsonl'), 'utf8').trim().split('\n').map(bytes => JSON.parse(bytes));
      assert.deepEqual(events.at(-1), evidence.event);
      assert.match(readFileSync(file(first, 'goal.md'), 'utf8'), /Concurrent writer must survive rollback/);
      assert.equal(graph(root, second).nodes.find(node => node.id === 'FIND-0001').status, 'carried');
      for (const goal of goals.filter(goal => goal !== second)) assert.equal(existsSync(file(goal, '.write.lock')), false);
    } finally {
      child.kill();
      await ended;
      rmSync(lock, { force: true });
    }
  }

// verifies: B-6bf0f408, B-df169aee, B-7a5f84b4, B-165ab79a
test("concurrent evidence survives cancel carried-source rollback under writer ownership", async () => carriedSourceLocksCase3("cancel"));

// verifies: B-6bf0f408, B-df169aee, B-7a5f84b4, B-165ab79a
test("concurrent evidence survives accept carried-source rollback under writer ownership", async () => carriedSourceLocksCase3("accept"));

// verifies: B-6bf0f408, B-df169aee, B-7a5f84b4, B-165ab79a
test("concurrent evidence survives amend carried-source rollback under writer ownership", async () => carriedSourceLocksCase3("amend"));

// verifies: B-6bf0f408, B-df169aee, B-7a5f84b4, B-165ab79a
test("concurrent evidence survives remove carried-source rollback under writer ownership", async () => carriedSourceLocksCase3("remove"));

// verifies: B-6bf0f408, B-df169aee, B-7a5f84b4, B-165ab79a
test("concurrent evidence survives retire carried-source rollback under writer ownership", async () => carriedSourceLocksCase3("retire"));
