// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { acquireSessionLock, withSessionWrite } from '../lib/sessions.mjs';

function lockPath(workspace) {
  mkdirSync(join(workspace, '.gdd'), { recursive: true });
  return join(workspace, '.gdd', '.sessions.lock');
}

// verifies: B-44f4bf1c
test('a controller write waits for a live holder of the session lock and then succeeds', async () => {
  const workspace = fixtureDir('session-lock-wait-');
  const path = lockPath(workspace);
  const holder = spawn(process.execPath, ['-e', `
    const { writeFileSync, rmSync } = require('node:fs');
    writeFileSync(${JSON.stringify(path)}, String(process.pid), { flag: 'wx' });
    process.stdout.write('held\\n');
    setTimeout(() => { rmSync(${JSON.stringify(path)}); process.exit(0); }, 400);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    holder.stdout.once('data', resolve);
    holder.once('exit', (code) => reject(new Error(`holder exited ${code} before taking the lock`)));
  });
  const started = Date.now();
  const result = withSessionWrite({ workspace }, () => 'written');
  assert.equal(result, 'written');
  assert.ok(Date.now() - started >= 100, 'the write waited for the holder');
  assert.equal(existsSync(path), false);
  await new Promise((resolve) => holder.exitCode === null ? holder.once('exit', resolve) : resolve());
});

// verifies: B-44f4bf1c
test('a live holder past the wait limit still refuses session_busy naming the lock path', () => {
  const path = lockPath(fixtureDir('session-lock-limit-'));
  writeFileSync(path, String(process.pid));
  const started = Date.now();
  assert.throws(() => acquireSessionLock(path, { waitMs: 150 }), (error) => error.code === 'session_busy' && error.details?.path === path);
  assert.ok(Date.now() - started >= 150, 'the refusal came after the wait limit');
  assert.equal(existsSync(path), true, 'a live owner keeps its lock');
});

// verifies: B-44f4bf1c
test('a lock whose owner process has exited is reclaimed, and an unreadable owner refuses at once', () => {
  const workspace = fixtureDir('session-lock-dead-');
  const path = lockPath(workspace);
  const exited = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  writeFileSync(path, exited.stdout);
  assert.equal(withSessionWrite({ workspace }, () => 'reclaimed'), 'reclaimed');
  assert.equal(existsSync(path), false);
  writeFileSync(path, 'not-a-pid');
  const started = Date.now();
  assert.throws(() => withSessionWrite({ workspace }, () => 'never'), (error) => error.code === 'session_busy' && /unreadable/.test(error.message) && error.details?.path === path);
  assert.ok(Date.now() - started < 1000, 'an unreadable owner is not waited on');
});
