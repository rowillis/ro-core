// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { acquireSessionLock, publishLock, reclaimLock } from '../lib/sessions.mjs';

const sessions = new URL('../lib/sessions.mjs', import.meta.url).href;
const controller = fileURLToPath(new URL('../gdd.mjs', import.meta.url));

function exitedPid() {
  return Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
}

/** Run publishLock in a child that dies the moment it tries to remove its staging file: after the link, before the removal. */
function crashAfterLink(path) {
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const real = fs.rmSync;
    fs.rmSync = (target, ...rest) => { if (String(target).endsWith('.tmp')) process.exit(9); return real(target, ...rest); };
    syncBuiltinESMExports();
    const { publishLock } = await import(${JSON.stringify(sessions)});
    publishLock(${JSON.stringify(path)});`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(result.status, 9, result.stderr);
  const staged = readdirSync(dirname(path)).filter((name) => name.startsWith(`${basename(path)}.`) && name.endsWith('.tmp'));
  assert.equal(staged.length, 1, 'the crash leaves the staging file beside the lock');
  assert.match(staged[0], /^.+\.[1-9][0-9]*\.[0-9a-f]{12}\.tmp$/);
  return staged[0];
}

function stagingFiles(dir) {
  return readdirSync(dir).filter((name) => name.endsWith('.tmp'));
}

// verifies: B-992e7c48
test('a staging file left by a process that crashed between link and removal is removed by the next writer that reclaims and takes the lock', () => {
  const dir = fixtureDir('lock-staging-crash-');
  const path = join(dir, '.write.lock');
  crashAfterLink(path);
  const fd = acquireSessionLock(path);
  assert.equal(readFileSync(path, 'utf8'), `${process.pid}\n`);
  assert.deepEqual(stagingFiles(dir), [], 'no staging file is left once the lock is taken again');
  assert.deepEqual(readdirSync(dir), ['.write.lock']);
  closeSync(fd);
});

// verifies: B-992e7c48
test('a dead process\'s staging file beside a released lock is removed by the next writer that takes the lock', () => {
  const dir = fixtureDir('lock-staging-released-');
  const path = join(dir, '.write.lock');
  const stale = `.write.lock.${exitedPid()}.0123456789ab.tmp`;
  writeFileSync(join(dir, stale), `${exitedPid()}\n`);
  publishLock(path);
  assert.deepEqual(readdirSync(dir), ['.write.lock']);
});

// verifies: B-992e7c48
test('a live process\'s staging file, an unprovable owner\'s, and files of other forms or other locks are never removed', async () => {
  const dir = fixtureDir('lock-staging-live-');
  const path = join(dir, '.write.lock');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  try {
    const keep = [
      `.write.lock.${child.pid}.0123456789ab.tmp`,
      `.write.lock.${process.platform === 'win32' ? 4 : 1}.0123456789ab.tmp`,
      `.write.lock.${exitedPid()}.short.tmp`,
      `.write.lock.0${exitedPid()}.0123456789ab.tmp`,
      `.other.lock.${exitedPid()}.0123456789ab.tmp`,
      `.write.lock.reclaim.${exitedPid()}.0123456789ab.tmp`,
      'notes.tmp',
    ];
    for (const name of keep) writeFileSync(join(dir, name), 'x');
    publishLock(path);
    assert.deepEqual(readdirSync(dir).sort(), ['.write.lock', ...keep].sort());
  } finally {
    child.kill();
  }
});

// verifies: B-992e7c48
test('a reclaim guard\'s staging file left by a crashed reclaimer is removed by the next reclaim', () => {
  const dir = fixtureDir('lock-staging-guard-');
  const path = join(dir, '.write.lock');
  crashAfterLink(`${path}.reclaim`);
  // The crashed reclaimer also left its guard; a person removes it, as the guard refusal says.
  const guardName = '.write.lock.reclaim';
  assert.equal(existsSync(join(dir, guardName)), true);
  rmSync(join(dir, guardName));
  writeFileSync(path, `${exitedPid()}\n`);
  assert.equal(reclaimLock(path), 'released');
  assert.deepEqual(readdirSync(dir), []);
});

// verifies: B-992e7c48
test('in a goal directory, a crashed writer\'s staging file is gone after the next goal write, so the checkout is clean', () => {
  const root = fixtureDir('lock-staging-goal-');
  const run = (args) => {
    const result = spawnSync(process.execPath, [controller, '--workspace', root, ...args], { encoding: 'utf8', timeout: 15_000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  run(['init']);
  const goal = run(['goal', 'start', '--slug', 'staging', '--title', 'Staging', '--outcome', 'Keep records consistent',
    '--success', 'Records persist', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).goal_id;
  const goalDir = join(root, '.gdd', 'goals', goal);
  crashAfterLink(join(goalDir, '.write.lock'));
  run(['finding', 'add', '--why', 'fixture finding whose blocking the test decides', '--goal', goal, '--summary', 'After a crash', '--classification', 'defect', '--non-blocking', '--affects', 'SC-0001']);
  assert.deepEqual(stagingFiles(goalDir), []);
  assert.equal(existsSync(join(goalDir, '.write.lock')), false);
});
