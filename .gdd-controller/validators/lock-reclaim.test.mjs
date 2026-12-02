// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { LEGACY_LOCK_SETTLE_MS, publishLock, readLockOwner, reclaimLock } from '../lib/sessions.mjs';

const sessions = new URL('../lib/sessions.mjs', import.meta.url).href;

function exitedPid() {
  return Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
}

function age(path, ms) {
  const then = new Date(Date.now() - ms);
  utimesSync(path, then, then);
}

// verifies: B-44f4bf1c, B-6bf0f408
test('a published lock appears whole with its owner record and leaves no staging file', () => {
  const dir = fixtureDir('lock-publish-');
  const path = join(dir, '.write.lock');
  publishLock(path);
  assert.equal(readFileSync(path, 'utf8'), `${process.pid}\n`);
  assert.deepEqual(readdirSync(dir), ['.write.lock']);
  assert.throws(() => publishLock(path), { code: 'EEXIST' });
  assert.deepEqual(readdirSync(dir), ['.write.lock']);
  assert.deepEqual(readLockOwner(path).state, 'owned');
});

// verifies: B-44f4bf1c, B-6bf0f408
test('a dead owner\'s published lock is reclaimed at once, and a live or unprovable owner keeps it', () => {
  const path = join(fixtureDir('lock-dead-'), '.write.lock');
  writeFileSync(path, `${exitedPid()}\n`);
  assert.equal(reclaimLock(path), 'released');
  assert.equal(existsSync(path), false);
  writeFileSync(path, `${process.pid}\n`);
  assert.equal(reclaimLock(path), 'held');
  writeFileSync(path, process.platform === 'win32' ? '4\n' : '1\n');
  assert.equal(reclaimLock(path), 'held', 'EPERM is a live process');
  assert.equal(existsSync(path), true);
});

// verifies: B-44f4bf1c, B-6bf0f408
test('an older controller\'s bare pid is judged only once it has settled, so a part-written pid is never read as a dead owner', () => {
  const path = join(fixtureDir('lock-legacy-'), '.write.lock');
  // A live writer's pid caught mid-write reads as a shorter number that may belong to no process.
  const partial = String(exitedPid());
  writeFileSync(path, partial);
  assert.equal(readLockOwner(path).state, 'unwritten');
  assert.equal(reclaimLock(path), 'unwritten');
  assert.equal(readFileSync(path, 'utf8'), partial, 'a settling lock is left alone');
  age(path, LEGACY_LOCK_SETTLE_MS + 500);
  assert.equal(readLockOwner(path).legacy, true);
  assert.equal(reclaimLock(path), 'released', 'a settled lock from an older controller with a dead owner is recovered');
  writeFileSync(path, '');
  age(path, 60_000);
  assert.equal(reclaimLock(path), 'unwritten', 'an empty lock names no owner and is never taken over');
  writeFileSync(path, `${process.pid}`);
  age(path, 60_000);
  assert.equal(reclaimLock(path), 'held', 'a settled legacy lock with a live owner is held');
});

// verifies: B-44f4bf1c, B-6bf0f408
test('unrecognized owner text refuses unreadable and is never removed', () => {
  const path = join(fixtureDir('lock-unreadable-'), '.write.lock');
  for (const text of ['not-a-pid', '12 34\n', '0\n', '-5\n', '12\n\n', ' 12\n']) {
    writeFileSync(path, text);
    assert.throws(() => reclaimLock(path), (error) => error.code === 'session_busy' && /unreadable/.test(error.message), JSON.stringify(text));
    assert.equal(readFileSync(path, 'utf8'), text);
  }
});

// verifies: B-44f4bf1c, B-6bf0f408
test('only the reclaim guard holder removes a dead lock, and a guard left behind is reported, never taken over', () => {
  const path = join(fixtureDir('lock-guard-'), '.write.lock');
  writeFileSync(path, `${exitedPid()}\n`);
  writeFileSync(`${path}.reclaim`, `${exitedPid()}\n`);
  assert.equal(reclaimLock(path), 'held');
  assert.equal(existsSync(path), true);
  assert.equal(existsSync(`${path}.reclaim`), true);
});

/** Each worker repeatedly takes the lock, proves it is the only holder, and sometimes abandons a dead owner's lock. */
const WORKER = `
import { closeSync, openSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { publishLock, reclaimLock } from ${JSON.stringify(sessions)};
const [path, holder, dead, rounds] = process.argv.slice(2);
for (let i = 0; i < Number(rounds); i++) {
  let fd;
  for (;;) {
    try { fd = publishLock(path); break; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (reclaimLock(path) !== 'released') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
  }
  let marker;
  try { marker = openSync(holder, 'wx'); } catch (error) { process.stdout.write('overlap\\n'); process.exit(3); }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
  closeSync(marker); rmSync(holder);
  if (i % 5 === 4) {
    // Die holding the lock, as a crashed writer would: its record becomes a dead owner's, in the current or the older form, in one step.
    const staged = path + '.' + process.pid + '.crash';
    writeFileSync(staged, i % 10 === 9 ? dead : dead + '\\n');
    if (i % 10 === 9) { const old = new Date(Date.now() - 5000); utimesSync(staged, old, old); }
    closeSync(fd);
    for (let attempt = 0; ; attempt += 1) {
      try { renameSync(staged, path); break; }
      catch (err) {
        if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EBUSY') && attempt < 1000) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(20, 2 + Math.floor(attempt / 50)));
          continue;
        }
        throw err;
      }
    }
  } else { closeSync(fd); rmSync(path); }
}
`;

// verifies: B-44f4bf1c, B-6bf0f408
test('concurrent writers recovering abandoned locks never hold the lock together', async () => {
  const dir = fixtureDir('lock-race-');
  const path = join(dir, '.write.lock');
  const script = join(dir, 'worker.mjs');
  writeFileSync(script, WORKER);
  const dead = String(exitedPid());
  const workers = Array.from({ length: 6 }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, [script, path, join(dir, 'holder'), dead, '40'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('exit', (code) => resolve({ code, output }));
  }));
  for (const result of await Promise.all(workers)) assert.equal(result.code, 0, result.output);
  assert.equal(existsSync(join(dir, 'holder')), false);
});

// verifies: B-6bf0f408, B-18abff70
test('releaseAllGoalWriteLocks releases all held locks even when an earlier lock file was already removed or unlink throws', async () => {
  const { getGoalWriteLock, lockGoalWrite, releaseAllGoalWriteLocks } = await import('../commands/_runtime.mjs');
  const { closeSync, mkdirSync, rmSync } = await import('node:fs');
  const dir = fixtureDir('gdd-release-all-locks-');
  const g1 = 'GOAL-2026-12-lock-one';
  const g2 = 'GOAL-2026-12-lock-two';
  mkdirSync(join(dir, '.gdd/goals', g1), { recursive: true });
  mkdirSync(join(dir, '.gdd/goals', g2), { recursive: true });
  const ctx1 = { workspace: dir, dryRun: false };
  const lock1 = join(dir, '.gdd/goals', g1, '.write.lock');
  const lock2 = join(dir, '.gdd/goals', g2, '.write.lock');

  // Subcase 1: missing lock1 tolerates force:true and still unlinks lock2 + clears map
  lockGoalWrite(ctx1, g1);
  lockGoalWrite(ctx1, g2);
  assert.equal(existsSync(lock1), true);
  assert.equal(existsSync(lock2), true);
  assert.notEqual(getGoalWriteLock(g1), undefined);
  assert.notEqual(getGoalWriteLock(g2), undefined);
  rmSync(lock1, { force: true });
  assert.equal(existsSync(lock1), false);
  releaseAllGoalWriteLocks();
  assert.equal(existsSync(lock2), false);
  assert.equal(getGoalWriteLock(g1), undefined);
  assert.equal(getGoalWriteLock(g2), undefined);

  // Subcase 2: forced closeSync EBADF on lock1 rethrows firstError after still releasing lock2
  lockGoalWrite(ctx1, g1);
  lockGoalWrite(ctx1, g2);
  assert.equal(existsSync(lock1), true);
  assert.equal(existsSync(lock2), true);
  closeSync(getGoalWriteLock(g1).fd);
  assert.throws(() => releaseAllGoalWriteLocks(), { code: 'EBADF' });
  assert.equal(existsSync(lock1), false);
  assert.equal(existsSync(lock2), false);
  assert.equal(getGoalWriteLock(g1), undefined);
  assert.equal(getGoalWriteLock(g2), undefined);
});
