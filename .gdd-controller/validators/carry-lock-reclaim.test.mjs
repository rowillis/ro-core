// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { LEGACY_LOCK_SETTLE_MS } from '../lib/sessions.mjs';

const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));

function gdd(root, args) {
  const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', timeout: 15_000 });
  return { status: result.status, answer: JSON.parse(result.stdout), output: result.stdout + result.stderr };
}

function run(root, args) {
  const result = gdd(root, args);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.answer.ok, true, result.output);
  return result.answer;
}

function exitedPid() {
  return Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
}

function workspace() {
  const root = fixtureDir('carry-lock-reclaim-');
  run(root, ['init']);
  const goal = run(root, ['goal', 'start', '--slug', 'source', '--title', 'Source', '--outcome', 'Keep records consistent',
    '--success', 'Records persist', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).goal_id;
  const receiver = run(root, ['goal', 'start', '--slug', 'receiver', '--title', 'Receiver', '--outcome', 'Keep records consistent',
    '--success', 'Records persist', '--legacy-source', 'receiver-fixture', '--approved-by', 'Test Approver']).goal_id;
  run(root, ['finding', 'add', '--why', 'fixture finding whose blocking the test decides', '--goal', goal, '--summary', 'Carried observation', '--classification', 'defect', '--non-blocking', '--affects', 'SC-0001']);
  return { root, goal, receiver, lock: join(root, '.gdd/.carry.lock') };
}

const capture = ['behavior', 'capture', '--statement', 'Fixture behavior', '--applies-to', 'src/fixture.mjs'];

// verifies: B-a14c4a79
test('a carry lock left by a process that exited while holding it is reclaimed, so carry-owning commands proceed', () => {
  const { root, goal, receiver, lock } = workspace();
  writeFileSync(lock, `${exitedPid()}\n`, { flag: 'wx' });
  const behavior = run(root, capture).behavior_id;
  assert.equal(existsSync(join(root, '.gdd/behaviors', `${behavior}.json`)), true);
  assert.equal(existsSync(lock), false, 'the dead owner\'s lock is gone once the command releases its own');
  assert.equal(existsSync(`${lock}.reclaim`), false, 'the reclaim guard is released');

  writeFileSync(lock, `${exitedPid()}\n`, { flag: 'wx' });
  run(root, ['finding', 'carry', '--goal', goal, '--node', 'FIND-0001', '--to', receiver]);
  assert.equal(existsSync(lock), false);
});

// verifies: B-a14c4a79
test('a settled bare-pid carry lock from an older controller whose owner exited is reclaimed', () => {
  const { root, lock } = workspace();
  writeFileSync(lock, String(exitedPid()), { flag: 'wx' });
  const then = new Date(Date.now() - LEGACY_LOCK_SETTLE_MS - 5000);
  utimesSync(lock, then, then);
  run(root, capture);
  assert.equal(existsSync(lock), false);
});

// verifies: B-a14c4a79
test('a carry lock held by a live process is never displaced and still refuses carry_busy', () => {
  const { root, lock } = workspace();
  writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' });
  const result = gdd(root, capture);
  assert.equal(result.answer.code, 'carry_busy', result.output);
  assert.equal(readFileSync(lock, 'utf8'), `${process.pid}\n`, 'a live writer\'s lock is left untouched');
  assert.equal(existsSync(`${lock}.reclaim`), false);
});

// verifies: B-a14c4a79
test('a dead owner\'s carry lock behind an abandoned reclaim guard refuses carry_busy naming the guard', () => {
  const { root, lock } = workspace();
  const dead = `${exitedPid()}\n`;
  writeFileSync(lock, dead, { flag: 'wx' });
  writeFileSync(`${lock}.reclaim`, `${exitedPid()}\n`, { flag: 'wx' });
  const result = gdd(root, capture);
  assert.equal(result.answer.code, 'carry_busy', result.output);
  assert.equal(result.answer.details.reclaim_guard, `${lock}.reclaim`);
  assert.equal(readFileSync(lock, 'utf8'), dead, 'only the guard holder removes a dead lock');
});
