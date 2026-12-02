// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { classifyWaivers } from '../lib/waiver-classify.mjs';

const EDITED = 'B-11111111';
const UNEDITED = 'B-22222222';
const PATH_ONLY = 'B-33333333';
const original = `// governs: ${EDITED}
export function edited() {
  return 1;
}

// governs: ${UNEDITED}
export function unedited() {
  return 2;
}
`;

function fixture() {
  const root = fixtureDir('gdd-waiver-classify-');
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.email', 'fixture@example.test'); git('config', 'user.name', 'Fixture');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.mjs'), original);
  writeFileSync(join(root, 'src', 'other.mjs'), 'export const x = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'src', 'a.mjs'), original.replace('return 1;', 'return 10;'));
  writeFileSync(join(root, 'src', 'other.mjs'), 'export const x = 2;\n');
  git('commit', '-qam', 'goal work');
  const head = git('rev-parse', 'HEAD');
  return { root, git, base, head };
}

// verifies: B-53561a08
test('classifies each behavior from the diff between two named commits, with the edited anchor at path:line', () => {
  const f = fixture();
  const result = classifyWaivers(f.root, { base: f.base, head: f.head, behaviorIds: [EDITED, UNEDITED, PATH_ONLY] });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.changed, ['src/a.mjs', 'src/other.mjs']);
  assert.deepEqual(result.byBehavior.get(EDITED), { kind: 'edited', edited: { path: 'src/a.mjs', line: 1 } });
  assert.deepEqual(result.byBehavior.get(UNEDITED), { kind: 'unedited', files: ['src/a.mjs'] });
  assert.deepEqual(result.byBehavior.get(PATH_ONLY), { kind: 'path_only' });
});

// verifies: B-53561a08
test('reads anchors and hunks at the named head commit, never the working tree', () => {
  const f = fixture();
  // After head: the unedited declaration is edited and the file loses its anchors on disk.
  writeFileSync(join(f.root, 'src', 'a.mjs'), original.replace('return 2;', 'return 20;'));
  f.git('commit', '-qam', 'after the goal');
  rmSync(join(f.root, 'src', 'a.mjs'));
  const result = classifyWaivers(f.root, { base: f.base, head: f.head, behaviorIds: [EDITED, UNEDITED] });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.byBehavior.get(EDITED).kind, 'edited');
  assert.equal(result.byBehavior.get(UNEDITED).kind, 'unedited');
});

// verifies: B-53561a08
test('a base or head commit missing from the clone is not evaluated, with the reason', () => {
  const f = fixture();
  const missing = 'f'.repeat(40);
  for (const range of [{ base: missing, head: f.head }, { base: f.base, head: missing }]) {
    const result = classifyWaivers(f.root, { ...range, behaviorIds: [EDITED] });
    assert.equal(result.ok, false);
    assert.match(result.reason, new RegExp(`${missing} is not a commit in this clone`));
  }
});

// verifies: B-53561a08
test('a commit value outside the hex object-id form is not evaluated and never reaches git', () => {
  const f = fixture();
  for (const base of [null, undefined, '', 'HEAD', '--output=/tmp/x', 'main~1', 42]) {
    const result = classifyWaivers(f.root, { base, head: f.head, behaviorIds: [EDITED] });
    assert.equal(result.ok, false, String(base));
    assert.match(result.reason, /base commit .* is not a commit id/);
  }
});

// verifies: B-53561a08
test('reads a changed file a waived behavior never names without one git process per file', () => {
  const f = fixture();
  for (let i = 0; i < 40; i += 1) writeFileSync(join(f.root, 'src', `bulk-${i}.mjs`), `export const n${i} = ${i};\n`);
  writeFileSync(join(f.root, 'src', 'a.mjs'), original.replace('return 1;', 'return 11;'));
  f.git('add', '-A'); f.git('commit', '-qm', 'bulk');
  const head = f.git('rev-parse', 'HEAD');
  const shim = fixtureDir('gdd-waiver-classify-shim-');
  const log = join(shim, 'calls');
  const real = process.platform === 'win32'
    ? execFileSync('where', ['git'], { encoding: 'utf8' }).trim().split(/\r?\n/)[0]
    : execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(shim, 'package.json'), JSON.stringify({ type: 'commonjs' }));
  writeFileSync(join(shim, 'git'), `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
appendFileSync(${JSON.stringify(log)}, 'x\\n');
const r = spawnSync(${JSON.stringify(real)}, process.argv.slice(2), { stdio: 'inherit' });
if (r.error) throw r.error;
process.exit(r.status ?? 1);
`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${shim}${delimiter}${path}`;
  let result;
  try {
    result = classifyWaivers(f.root, { base: f.base, head, behaviorIds: [EDITED, UNEDITED, PATH_ONLY] });
  } finally {
    process.env.PATH = path;
  }
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.changed.length, 42);
  assert.deepEqual(result.byBehavior.get(EDITED), { kind: 'edited', edited: { path: 'src/a.mjs', line: 1 } });
  assert.deepEqual(result.byBehavior.get(UNEDITED), { kind: 'unedited', files: ['src/a.mjs'] });
  assert.deepEqual(result.byBehavior.get(PATH_ONLY), { kind: 'path_only' });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  assert.ok(calls <= 8, `${calls} git processes for 42 changed files`);
});
