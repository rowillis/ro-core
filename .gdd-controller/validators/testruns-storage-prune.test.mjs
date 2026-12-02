// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { processRoot, controller, initRepo, write, commit, run, configure, readRun } from "./testruns-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fingerprint } from "../lib/core.mjs";
import { unpackRecord } from "../lib/run-pack.mjs";
import { ensureRunRecordsExcluded, storedRunText, expandCommand, readTestRun, repositoryRevision } from "../lib/testruns.mjs";

/** A coarse native goal run whose fake runner can write a file into the tree while it executes. */
function inputSnapshotFixture(t, prefix, { options = '', plain = false, subdirectory = null } = {}) {
  const repo = initRepo(t, prefix);
  // A workspace may sit below the repository root; `repo` is where git's own paths start.
  const workspace = subdirectory ? join(repo, subdirectory) : repo;
  if (subdirectory) mkdirSync(workspace);
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, '.gitignore', 'node_modules/\ngenerated/\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'input snapshots', '--outcome', 'a runner cache does not discard the snapshot', '--success', 'honest history', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'case.test.mjs', 'export const registered = true;\n');
  write(workspace, 'runner/package.json', JSON.stringify({ type: 'module', version: '4.1.11' }));
  write(workspace, 'runner/vitest.mjs', `import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, sep } from 'node:path';
const outcome = process.env.GDD_NATIVE_CASE === 'fail' ? 'fail' : 'pass';
const touch = process.env.GDD_TOUCH;
if (touch) { mkdirSync(dirname(touch), { recursive: true }); writeFileSync(touch, String(Date.now())); }
if (process.env.GDD_REMOVE) rmSync(process.env.GDD_REMOVE);
const tests = [{ file: process.cwd().split(sep).join('/') + '/case.test.mjs', project: 'node', name: 'only', isolated: true, outcome }];
writeFileSync(process.env.GDD_NATIVE_VITEST_REPORT, JSON.stringify({ leaf: process.env.GDD_NATIVE_VITEST_LEAF, complete: true, tests }));
process.exit(outcome === 'fail' ? 1 : 0);
`);
  // A runner that is not Vitest has no native plan to retry.
  write(workspace, 'runner/plain.mjs', "process.exit(process.env.GDD_NATIVE_CASE === 'fail' ? 1 : 0);\n");
  const command = expandCommand('node {files}' + (plain ? '' : ' run' + options), { files: [join(workspace, plain ? 'runner/plain.mjs' : 'runner/vitest.mjs').replace(/\\/g, '/')], titles: [] });
  assert.equal(configure(workspace, ['--pattern', 'case.test.mjs', '--coarse-command', command, '--results', 'exit']).status, 0);
  commit(workspace, 'native suite');
  return { repo, workspace, goal, args: ['test', 'run', '--goal', goal, '--mode', 'coarse'] };
}

// verifies: B-a5f20cf6, B-b7618055, B-a3a1a8a4, B-23f6b36f
test('a runner cache folder written during a goal run keeps the input snapshot, and any other file discards it by name', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-input-exclusions-');
  const cache = run(workspace, args, { GDD_TOUCH: 'node_modules/.vite/vitest/abc/results.json' });
  assert.equal(cache.body.passed, true, JSON.stringify(cache.body));
  assert.equal(cache.body.unstable_inputs, undefined, 'a built-in cache folder is not an unstable input');
  assert.notEqual(readRun(workspace, cache.body).inputs, null);
  const other = run(workspace, args, { GDD_TOUCH: 'generated/output.txt' });
  assert.equal(other.body.passed, true);
  assert.equal(readRun(workspace, other.body).inputs, null);
  assert.deepEqual(other.body.unstable_inputs, { total: 1, paths: ['generated/output.txt'] });
  assert.match(readFileSync(join(workspace, other.body.log), 'utf8'), /# inputs changed while the run executed \(1\)[^\n]*\n# generated\/output\.txt/);
  rmSync(join(workspace, 'generated'), { recursive: true });
  // A pattern the repository adds with a person's approval joins the built-in ones.
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', 'generated/**', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list generated output as a cache');
  const listed = run(workspace, args, { GDD_TOUCH: 'generated/output.txt' });
  assert.equal(listed.body.unstable_inputs, undefined);
  assert.notEqual(readRun(workspace, listed.body).inputs, null);
  // A tracked file deleted during the run discards the snapshot and is named like any other change.
  const deleted = run(workspace, args, { GDD_REMOVE: 'base.mjs' });
  assert.equal(deleted.body.passed, true, JSON.stringify(deleted.body));
  assert.equal(readRun(workspace, deleted.body).inputs, null);
  assert.deepEqual(deleted.body.unstable_inputs, { total: 1, paths: ['base.mjs'] });
  assert.match(readFileSync(join(workspace, deleted.body.log), 'utf8'), /# inputs changed while the run executed \(1\)[^\n]*\n# base\.mjs/);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  // An unreadable list is never read as empty: the run still passes and stores no snapshot.
  write(workspace, '.gdd/test-inputs.json', '{ not json');
  const unreadable = run(workspace, args);
  assert.equal(unreadable.body.passed, true, JSON.stringify(unreadable.body));
  assert.equal(readRun(workspace, unreadable.body).inputs, null);
});

// verifies: B-a3a1a8a4, B-23f6b36f
test('a live agent writing its own run output keeps the input snapshot, and a stray file under .gdd/runs discards it by name', (t) => {
  const { workspace, goal, args } = inputSnapshotFixture(t, 'gdd-input-run-output-');
  for (const output of [`.gdd/runs/${goal}/20261105T000000Z-advisor/1-claude.stdout`, '.gdd/runs/plans/a-plan/20261105T000000Z-advisor/1-claude.stdout']) {
    const live = run(workspace, args, { GDD_TOUCH: output });
    assert.equal(live.body.passed, true, JSON.stringify(live.body));
    assert.equal(live.body.unstable_inputs, undefined, `${output} is the agent's own output, not a test input`);
    assert.notEqual(readRun(workspace, live.body).inputs, null);
  }
  const stray = run(workspace, args, { GDD_TOUCH: '.gdd/runs/stray.txt' });
  assert.equal(readRun(workspace, stray.body).inputs, null);
  assert.deepEqual(stray.body.unstable_inputs, { total: 1, paths: ['.gdd/runs/stray.txt'] });
});

// verifies: B-a5f20cf6, B-a3a1a8a4, B-23f6b36f
test('a cache written under a linked workspace package keeps the snapshot, and a list that breaks mid-run is named', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-input-links-');
  write(workspace, 'packages/pkg/index.mjs', 'export const pkg = 1;\n');
  commit(workspace, 'a workspace package');
  mkdirSync(join(workspace, 'node_modules'), { recursive: true });
  symlinkSync(join(workspace, 'packages/pkg'), join(workspace, 'node_modules/pkg'), process.platform === 'win32' ? 'junction' : 'dir');
  // An empty node_modules already in the package is not an input, and a cache written into it does not make one.
  mkdirSync(join(workspace, 'packages/pkg/node_modules'), { recursive: true });
  const cache = run(workspace, args, { GDD_TOUCH: 'packages/pkg/node_modules/.vite/results.json' });
  assert.equal(cache.body.passed, true, JSON.stringify(cache.body));
  assert.equal(cache.body.unstable_inputs, undefined, JSON.stringify(cache.body.unstable_inputs));
  assert.notEqual(readRun(workspace, cache.body).inputs, null);
  // A file the list does not cover, written through the same link, still discards the snapshot.
  const other = run(workspace, args, { GDD_TOUCH: 'packages/pkg/generated/output.txt' });
  assert.equal(readRun(workspace, other.body).inputs, null);
  rmSync(join(workspace, 'packages/pkg/generated'), { recursive: true });
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', '**/generated/**', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list generated output as a cache');
  const listed = run(workspace, args, { GDD_TOUCH: 'packages/pkg/generated/output.txt' });
  assert.equal(listed.body.unstable_inputs, undefined, JSON.stringify(listed.body.unstable_inputs));
  assert.notEqual(readRun(workspace, listed.body).inputs, null);
  // A pattern that reaches into a package does not leave out the link to that package.
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', 'node_modules/pkg/cache/**', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list a package cache');
  const nested = run(workspace, args);
  assert.equal(nested.body.passed, true, JSON.stringify(nested.body));
  assert.ok(Object.hasOwn(readRun(workspace, nested.body).inputs.files, 'node_modules/pkg'), 'the package link stays an input');
  // A pattern may name a file by the path through the link that reaches it, as well as by its own path.
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', 'node_modules/pkg/logical/**', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list a cache by its path through the link');
  const through = run(workspace, args, { GDD_TOUCH: 'packages/pkg/logical/output.txt' });
  assert.equal(through.body.passed, true, JSON.stringify(through.body));
  assert.equal(through.body.unstable_inputs, undefined, JSON.stringify(through.body.unstable_inputs));
  assert.notEqual(readRun(workspace, through.body).inputs, null);
  rmSync(join(workspace, 'packages/pkg/logical'), { recursive: true });
  // A wildcard that names what lies inside every package does not take the package links with it.
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', 'node_modules/*/**', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list the inside of every package');
  const wild = run(workspace, args);
  assert.equal(wild.body.passed, true, JSON.stringify(wild.body));
  assert.ok(Object.hasOwn(readRun(workspace, wild.body).inputs.files, 'node_modules/pkg'), 'the package link stays an input under a wildcard');
  // The list itself becoming unreadable during a run is an input change, and the run names it.
  const broken = run(workspace, args, { GDD_TOUCH: '.gdd/test-inputs.json' });
  assert.equal(broken.body.passed, true, JSON.stringify(broken.body));
  assert.equal(readRun(workspace, broken.body).inputs, null);
  assert.deepEqual(broken.body.unstable_inputs, { total: 1, paths: ['.gdd/test-inputs.json'] });
  assert.match(readFileSync(join(workspace, broken.body.log), 'utf8'), /# inputs changed while the run executed \(1\)[^\n]*\n# \.gdd\/test-inputs\.json/);
});

// verifies: B-a5f20cf6, B-a3a1a8a4
test('a link that is itself left out still lets the files behind it be named by its path', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-input-named-links-');
  write(workspace, '.rc/vite/dep.js', 'export const dep = 1;\n');
  write(workspace, 'packages/pkg/index.mjs', 'export const pkg = 1;\n');
  commit(workspace, 'a cache target and a package');
  mkdirSync(join(workspace, 'node_modules'), { recursive: true });
  const dirLink = process.platform === 'win32' ? 'junction' : 'dir';
  // A link where a built-in cache folder would be: the files behind it are that cache.
  symlinkSync(join(workspace, '.rc'), join(workspace, 'node_modules/.cache'), dirLink);
  const cache = run(workspace, args, { GDD_TOUCH: '.rc/vite/dep.js' });
  assert.equal(cache.body.unstable_inputs, undefined, JSON.stringify(cache.body.unstable_inputs));
  assert.notEqual(readRun(workspace, cache.body).inputs, null);
  // A link inside a linked package: a file behind both links is named by the path through both.
  mkdirSync(join(workspace, 'cache-store'), { recursive: true });
  symlinkSync(join(workspace, 'cache-store'), join(workspace, 'packages/pkg/cache'), dirLink);
  symlinkSync(join(workspace, 'packages/pkg'), join(workspace, 'node_modules/pkg'), dirLink);
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', 'node_modules/pkg/cache/**', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list a cache behind two links');
  const chained = run(workspace, args, { GDD_TOUCH: 'cache-store/output.txt' });
  assert.equal(chained.body.unstable_inputs, undefined, JSON.stringify(chained.body.unstable_inputs));
  assert.notEqual(readRun(workspace, chained.body).inputs, null);
  rmSync(join(workspace, 'node_modules/pkg'));
  // A chain of links is followed however long it is.
  mkdirSync(join(workspace, 'store1'), { recursive: true });
  for (let level = 1; level <= 6; level++) {
    mkdirSync(join(workspace, `d${level}`), { recursive: true });
    symlinkSync(join(workspace, level === 1 ? 'store1' : `d${level - 1}`), join(workspace, `d${level}`, `l${level}`), dirLink);
  }
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', 'd6/l6/l5/l4/l3/l2/l1/**', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list a cache behind six links');
  const long = run(workspace, args, { GDD_TOUCH: 'store1/output.txt' });
  assert.equal(long.body.unstable_inputs, undefined, JSON.stringify(long.body.unstable_inputs));
  assert.notEqual(readRun(workspace, long.body).inputs, null);
  // A pattern that names the package link itself leaves out everything reached through it.
  symlinkSync(join(workspace, 'packages/pkg'), join(workspace, 'node_modules/pkg'), dirLink);
  assert.equal(run(workspace, ['test-inputs', 'set', '--add', 'node_modules/pkg', '--approved-by', 'Test Person']).body.applied, true);
  commit(workspace, 'list the package by its link');
  const named = run(workspace, args, { GDD_TOUCH: 'packages/pkg/dist/x.txt' });
  assert.equal(named.body.unstable_inputs, undefined, JSON.stringify(named.body.unstable_inputs));
  assert.notEqual(readRun(workspace, named.body).inputs, null);
});

// verifies: B-86f329fa
test('approved test-inputs changes made at once all land, each with its approval', async (t) => {
  const workspace = initRepo(t, 'gdd-test-inputs-concurrent-');
  assert.equal(run(workspace, ['init']).status, 0);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  const add = (pattern) => new Promise((resolve) => {
    const child = spawn(process.execPath, [controller, '--workspace', workspace, '--actor', 'tester', 'test-inputs', 'set', '--add', pattern, '--approved-by', 'Test Person'], { env });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('close', (status) => {
      try { resolve(JSON.parse(out)); } catch { resolve({ applied: false, status, out, err }); }
    });
  });
  const results = await Promise.all(['a/**', 'b/**', 'c/**', 'd/**', 'e/**', 'f/**'].map(add));
  assert.deepEqual(results.map((item) => item.applied), results.map(() => true), JSON.stringify(results));
  assert.deepEqual(run(workspace, ['test-inputs']).body.repository.slice().sort(), ['a/**', 'b/**', 'c/**', 'd/**', 'e/**', 'f/**']);
  assert.equal(readFileSync(join(workspace, '.gdd/test-inputs.events.jsonl'), 'utf8').trim().split('\n').length, 6);
  assert.equal(existsSync(join(workspace, '.gdd/.test-inputs.lock')), false, 'the lock is released');
});

// verifies: B-86f329fa
test('a test-inputs lock whose owner has gone is refused with the file to delete, not taken over', (t) => {
  const workspace = initRepo(t, 'gdd-test-inputs-stale-');
  assert.equal(run(workspace, ['init']).status, 0);
  const gone = String(spawnSync(process.execPath, ['-e', '']).pid);
  write(workspace, '.gdd/.test-inputs.lock', gone);
  const refused = run(workspace, ['test-inputs', 'set', '--add', 'a/**', '--approved-by', 'P']).body;
  assert.equal(refused.code, 'test_inputs_busy');
  assert.deepEqual([refused.details.owner_pid, refused.details.owner_running], [gone, false]);
  assert.match(refused.message, /no longer running; delete it/);
  assert.equal(readFileSync(join(workspace, '.gdd/.test-inputs.lock'), 'utf8'), gone, 'a lock is never taken from its recorded owner');
  assert.equal(existsSync(join(workspace, '.gdd/test-inputs.json')), false);
});

// verifies: B-a5f20cf6, B-4a48f0b2
test('test run --rerun-failed names why it is refused: no snapshot, changed inputs, or a changed environment', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-rerun-reasons-');
  const failEnv = { GDD_NATIVE_CASE: 'fail', GDD_FIXTURE_NOTE: 'one' };
  const refused = (extraEnv = failEnv) => run(workspace, [...args, '--rerun-failed', '--dry-run'], extraEnv).body;
  // A run whose snapshot was discarded cannot supply a retry, and the refusal points at its log.
  const unsnapshotted = run(workspace, args, { ...failEnv, GDD_TOUCH: 'generated/output.txt' }).body;
  rmSync(join(workspace, 'generated'), { recursive: true });
  const noSnapshot = refused();
  assert.equal(noSnapshot.code, 'test_rerun_stale');
  assert.deepEqual([noSnapshot.details.reason, noSnapshot.details.run_id, noSnapshot.details.log], ['no_input_snapshot', unsnapshotted.id, `.gdd/test-runs/${unsnapshotted.id}.log`]);
  // A failed run that also wrote a runner cache keeps its snapshot, so the retry is offered.
  const cacheEnv = { ...failEnv, GDD_TOUCH: 'node_modules/.vite/vitest/abc/results.json' };
  const failed = run(workspace, args, cacheEnv).body;
  assert.equal(failed.passed, false);
  assert.equal(readRun(workspace, failed).inputs !== null, true);
  assert.notEqual(refused(cacheEnv).code, 'test_rerun_stale');
  // Then the environment changes, and then a tracked file that is not a test changes.
  const environment = refused({ ...cacheEnv, GDD_FIXTURE_NOTE: 'two' });
  assert.deepEqual([environment.code, environment.details.reason, environment.details.run_id], ['test_rerun_stale', 'environment_changed', failed.id]);
  write(workspace, 'base.mjs', 'export const base = 2;\n');
  commit(workspace, 'change a shared input');
  const changed = refused(cacheEnv);
  assert.deepEqual([changed.code, changed.details.reason, changed.details.changed_total, changed.details.changed_inputs], ['test_rerun_stale', 'inputs_changed', 1, ['base.mjs']]);
});

// verifies: B-a5f20cf6, B-93c406a3
test('an upgrade stamping its version into the ignored context file leaves --rerun-failed reusable', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-rerun-upgrade-context-');
  const cacheEnv = { GDD_NATIVE_CASE: 'fail', GDD_TOUCH: 'node_modules/.vite/vitest/abc/results.json' };
  const failed = run(workspace, args, cacheEnv).body;
  assert.equal(failed.passed, false);
  assert.notEqual(readRun(workspace, failed).inputs, null, 'the failed run kept its snapshot');
  assert.notEqual(run(workspace, [...args, '--rerun-failed', '--dry-run'], cacheEnv).body.code, 'test_rerun_stale');
  // An install stamps the bundle version into .gdd/context.json, exactly as
  // stampInstalledVersion writes it. The file is git-ignored and belongs to this
  // checkout alone, so the retry it left behind is still the same work.
  const context = join(workspace, '.gdd/context.json');
  const before = existsSync(context) ? JSON.parse(readFileSync(context, 'utf8')) : {};
  assert.equal(before.installed_version, undefined);
  writeFileSync(context, JSON.stringify({ ...before, installed_version: '13.0.1' }, null, 2) + '\n');
  const after = run(workspace, [...args, '--rerun-failed', '--dry-run'], cacheEnv).body;
  assert.notEqual(after.code, 'test_rerun_stale', JSON.stringify(after));
  // A file the checkout does not own still ends the reuse, so the exemption is this path alone.
  write(workspace, 'base.mjs', 'export const base = 2;\n');
  commit(workspace, 'change a shared input');
  const changed = run(workspace, [...args, '--rerun-failed', '--dry-run'], cacheEnv).body;
  assert.deepEqual([changed.code, changed.details.reason, changed.details.changed_inputs], ['test_rerun_stale', 'inputs_changed', ['base.mjs']]);
});

// verifies: B-a5f20cf6, B-4a48f0b2
test('test run --rerun-failed names its reason for a runner it cannot retry exactly', (t) => {
  const failEnv = { GDD_NATIVE_CASE: 'fail' };
  // A runner that is not a recognized Vitest plan.
  const plain = inputSnapshotFixture(t, 'gdd-rerun-plain-', { plain: true });
  const first = run(plain.workspace, plain.args, failEnv).body;
  assert.equal(first.passed, false);
  const unrecognized = run(plain.workspace, [...plain.args, '--rerun-failed', '--dry-run'], failEnv).body;
  assert.deepEqual([unrecognized.code, unrecognized.details.reason, unrecognized.details.run_id], ['test_rerun_stale', 'unrecognized_plan', first.id]);
  // A Vitest plan whose options the exact retry does not support.
  const options = inputSnapshotFixture(t, 'gdd-rerun-options-', { options: ' --no-such-option' });
  const failed = run(options.workspace, options.args, failEnv).body;
  assert.equal(failed.passed, false);
  const unsupported = run(options.workspace, [...options.args, '--rerun-failed', '--dry-run'], failEnv).body;
  assert.deepEqual([unsupported.code, unsupported.details.reason, unsupported.details.run_id], ['test_rerun_stale', 'unsupported_options', failed.id]);
  // With no earlier run there is nothing to name, and the refusal says so.
  const fresh = inputSnapshotFixture(t, 'gdd-rerun-fresh-', { plain: true });
  const none = run(fresh.workspace, [...fresh.args, '--rerun-failed', '--dry-run'], failEnv).body;
  assert.deepEqual([none.code, none.details.reason, none.details.run_id], ['test_rerun_stale', 'unrecognized_plan', null]);
});

// verifies: B-d3225264, B-86f329fa
test('test-inputs lists the built-in and repository patterns and changes them only with a person and a valid pattern', (t) => {
  const workspace = initRepo(t, 'gdd-test-inputs-');
  assert.equal(run(workspace, ['init']).status, 0);
  const initial = run(workspace, ['test-inputs']).body;
  assert.deepEqual([initial.source, initial.repository, initial.effective], ['built-in', [], initial.builtin]);
  assert.deepEqual(initial.builtin, ['**/node_modules/.vite/**', '**/node_modules/.cache/**']);
  const set = (...flags) => run(workspace, ['test-inputs', 'set', ...flags]).body;
  assert.equal(set('--add', 'out/**').code, 'missing_approval');
  assert.equal(set('--approved-by', 'P').code, 'missing_argument');
  assert.equal(set('--add', '**/node_modules/.vite/**', '--approved-by', 'P').code, 'invalid_value', 'a built-in pattern is not the repository\'s to add');
  assert.equal(set('--add', 'x/**', '--remove', 'x/**', '--approved-by', 'P').code, 'invalid_value');
  assert.equal(set('--add', ' ', '--approved-by', 'P').code, 'invalid_value');
  assert.equal(set('--add', '**/**/**/**/**/zzz', '--approved-by', 'P').code, 'invalid_value', 'a pattern the matcher cannot reject quickly is refused');
  assert.equal(set('--add', '**/a/*/b/**', '--approved-by', 'P', '--dry-run').applied, false, 'four runs of * are allowed');
  assert.equal(set('--remove', 'never/**', '--approved-by', 'P').code, 'unknown_entry');
  assert.equal(existsSync(join(workspace, '.gdd/test-inputs.json')), false, 'a refusal writes nothing');
  const preview = set('--add', 'out/**', '--approved-by', 'P', '--dry-run');
  assert.deepEqual([preview.applied, preview.dry_run], [false, true]);
  assert.equal(existsSync(join(workspace, '.gdd/test-inputs.json')), false);
  const added = set('--add', 'out/**', '--add', 'tmp/**', '--approved-by', 'Test Person');
  assert.deepEqual([added.applied, added.test_inputs.patterns, added.event.approved_by], [true, ['out/**', 'tmp/**'], 'Test Person']);
  const listed = run(workspace, ['test-inputs']).body;
  assert.deepEqual([listed.source, listed.repository, listed.effective], ['repository', ['out/**', 'tmp/**'], [...listed.builtin, 'out/**', 'tmp/**']]);
  assert.equal(set('--remove', 'out/**', '--approved-by', 'Test Person').test_inputs.patterns.join(), 'tmp/**');
  assert.equal(readFileSync(join(workspace, '.gdd/test-inputs.events.jsonl'), 'utf8').trim().split('\n').length, 2);
  // An unreadable list is refused, never read as empty.
  for (const bad of ['{ not json', JSON.stringify({ schema_version: '1.0', patterns: [''] }), JSON.stringify({ schema_version: '1.0', patterns: ['*a*a*a*a*a*b'] }),JSON.stringify({ schema_version: '2.0', patterns: [] }), JSON.stringify({ schema_version: '1.0', patterns: [], extra: 1 })]) {
    write(workspace, '.gdd/test-inputs.json', bad);
    assert.equal(run(workspace, ['test-inputs']).body.code, 'test_inputs_invalid', bad);
    assert.equal(set('--add', 'z/**', '--approved-by', 'P').code, 'test_inputs_invalid', bad);
  }
  // A link whose target is missing is an unreadable list, not an absent one.
  rmSync(join(workspace, '.gdd/test-inputs.json'));
  symlinkSync(process.platform === 'win32' ? join(workspace, 'missing-config.json') : 'missing-config.json', join(workspace, '.gdd/test-inputs.json'), process.platform === 'win32' ? 'junction' : undefined);
  assert.equal(run(workspace, ['test-inputs']).body.code, 'test_inputs_invalid');
  rmSync(join(workspace, '.gdd/test-inputs.json'));
  // The list and its approval history change together: a history that cannot be appended to leaves the list as it was.
  assert.equal(set('--add', 'kept/**', '--approved-by', 'P').applied, true);
  const history = join(workspace, '.gdd/test-inputs.events.jsonl');
  chmodSync(history, 0o444);
  const listOf = () => run(workspace, ['test-inputs']).body.repository.join();
  assert.equal(set('--add', 'lost/**', '--approved-by', 'P').code, 'write_failed');
  assert.equal(listOf(), 'kept/**');
  assert.equal(set('--remove', 'kept/**', '--approved-by', 'P').code, 'write_failed');
  assert.equal(listOf(), 'kept/**');
  chmodSync(history, 0o666);
});

// verifies: B-8434a42f, B-69856dc1
test('a goal run record is stored packed and the reader returns the record the run built', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-packed-record-');
  const result = run(workspace, args);
  assert.equal(result.body.passed, true, JSON.stringify(result.body));
  const stored = JSON.parse(readFileSync(join(workspace, result.body.path), 'utf8'));
  assert.deepEqual(Object.keys(stored).sort(), ['body', 'storage']);
  assert.equal(stored.storage, 'packed-1');
  const read = readTestRun(workspace, processRoot, result.body.id);
  assert.equal(read.status, 'available');
  assert.equal(read.record.schema_version, '2.0');
  assert.equal(fingerprint(read.record.groups), fingerprint(result.body.groups), 'the reader returns the groups the run built');
  assert.ok(Object.keys(read.record.inputs.files).length > 0, 'the input snapshot is returned whole');
});

// verifies: B-0ac100c9
test('a record over the ceiling is refused with its largest parts, nothing is written but the log, and the limit can only be lowered', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-record-ceiling-');
  // A limit that cannot be honored is refused before the suite runs: no run, no log.
  for (const given of ['', ' ', '0', 'abc', '-5', '1.5', '1e3', String(48 * 1024 * 1024 + 1)]) {
    assert.equal(run(workspace, args, { GDD_TEST_RUN_RECORD_LIMIT: given }).body.code, 'invalid_value', JSON.stringify(given));
  }
  assert.equal(existsSync(join(workspace, '.gdd/test-runs')), false, 'no run started');
  const refused = run(workspace, args, { GDD_TEST_RUN_RECORD_LIMIT: '1000' });
  assert.equal(refused.body.code, 'test_run_record_too_large', JSON.stringify(refused.body));
  assert.ok(refused.body.details.largest_parts.length >= 1);
  assert.ok(refused.body.details.bytes > 1000 && refused.body.details.ceiling === 1000);
  assert.equal(existsSync(join(workspace, '.gdd/test-runs', refused.body.details.run_id + '.json')), false, 'no record is written');
  assert.equal(existsSync(join(workspace, '.gdd/test-runs', refused.body.details.run_id + '.log')), true, 'the log is kept');
  assert.equal(run(workspace, args).body.passed, true, 'without the variable the record is written');
});

// verifies: B-0ac100c9, B-8434a42f
test('storedRunText writes a record exactly at the ceiling, refuses one byte over, and writes plain with the reason a record it cannot pack back', () => {
  const record = { id: 'RUN-20261019T000000Z-abcdef12', groups: [], inputs: null };
  const previous = process.env.GDD_TEST_RUN_RECORD_LIMIT;
  try {
    delete process.env.GDD_TEST_RUN_RECORD_LIMIT;
    const { text, plainBecause } = storedRunText(record);
    assert.equal(plainBecause, null);
    assert.equal(JSON.parse(text).storage, 'packed-1');
    process.env.GDD_TEST_RUN_RECORD_LIMIT = String(Buffer.byteLength(text));
    assert.equal(storedRunText(record).text, text);
    process.env.GDD_TEST_RUN_RECORD_LIMIT = String(Buffer.byteLength(text) - 1);
    assert.throws(() => storedRunText(record), error => error.code === 'test_run_record_too_large');
    delete process.env.GDD_TEST_RUN_RECORD_LIMIT;
    // A record that already uses a name the packed form reserves cannot be packed back to itself.
    const reserved = { id: record.id, groups: [{ invocations: [{ invocation_id: 'x', instances: [], native_observation: { plan: [], tests: [], test_rows: 1 } }] }] };
    const plain = storedRunText(reserved);
    assert.equal(typeof plain.plainBecause, 'string');
    assert.deepEqual(JSON.parse(plain.text), reserved);
  } finally {
    if (previous === undefined) delete process.env.GDD_TEST_RUN_RECORD_LIMIT; else process.env.GDD_TEST_RUN_RECORD_LIMIT = previous;
  }
});

// verifies: B-8434a42f
test('a run whose record cannot be packed back to itself is stored plain, the log says why, and the reader still returns it', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-plain-fallback-');
  // A controller whose check always finds the unpacked record different from the one the run built.
  const forced = fixtureDir('gdd-forced-plain-controller-');
  t.after(() => rmSync(forced, { recursive: true, force: true }));
  cpSync(processRoot, forced, { recursive: true });
  const forcedRuns = join(forced, 'lib/testruns.mjs');
  const original = readFileSync(forcedRuns, 'utf8');
  const marker = 'if (fingerprint(unpackRecord(packed)) !== fingerprint(record))';
  assert.ok(original.includes(marker), 'the check this test forces exists');
  writeFileSync(forcedRuns, original.replace(marker, 'if (true)'));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, [join(forced, 'gdd.mjs'), '--workspace', workspace, ...args], { env, encoding: 'utf8' });
  const body = JSON.parse(result.stdout);
  assert.equal(body.passed, true, result.stdout);
  const stored = JSON.parse(readFileSync(join(workspace, body.path), 'utf8'));
  assert.equal(stored.storage, undefined, 'the record is stored plain');
  assert.equal(stored.schema_version, '2.0');
  assert.match(readFileSync(join(workspace, body.log), 'utf8'), /# stored plain, not packed: unpacking does not give back the record that was built/);
  assert.equal(readTestRun(workspace, processRoot, body.id).status, 'available');
});

// verifies: B-2fa1f532
test('goal and suite run records stay out of git status and commits in every worktree, and the exclude lines are written once', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-run-excludes-');
  const git = (...gitArgs) => execFileSync('git', ['-C', workspace, ...gitArgs], { encoding: 'utf8' });
  const exclude = () => readFileSync(join(workspace, git('rev-parse', '--git-path', 'info/exclude').trim()), 'utf8');
  const first = run(workspace, args);
  assert.equal(first.body.passed, true, JSON.stringify(first.body));
  assert.equal(run(workspace, args).body.passed, true);
  assert.ok(run(workspace, ['test', 'all']).body.id, 'a whole-suite run wrote its record');
  const status = git('status', '--porcelain', '--untracked-files=all');
  assert.doesNotMatch(status, /test-runs\/RUN-/, status);
  for (const line of ['.gdd/test-runs/RUN-*.json', '.gdd/test-runs/RUN-*.log', '.gdd/test-runs/RUN-*.scratch/']) {
    assert.equal(exclude().split('\n').filter(item => item === line).length, 1, line);
  }
  commit(workspace, 'everything the checkout holds');
  assert.equal(git('ls-files', '.gdd/test-runs').trim(), '', 'no record reached a commit');
  // A second worktree of the repository reads the same exclude file.
  const other = fixtureDir('gdd-run-excludes-worktree-');
  t.after(() => rmSync(other, { recursive: true, force: true }));
  git('worktree', 'add', '-q', join(other, 'tree'), '-b', 'other-tree');
  write(join(other, 'tree'), '.gdd/test-runs/RUN-20261019T000000Z-abcdef12.json', '{}');
  assert.doesNotMatch(execFileSync('git', ['-C', join(other, 'tree'), 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }), /test-runs\/RUN-/);
});

// verifies: B-2fa1f532
test('the exclude file keeps its own lines, reads a line the way git does, covers a suite run, and an unreadable file is logged without stopping the run', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-run-excludes-seed-');
  const git = (...gitArgs) => execFileSync('git', ['-C', workspace, ...gitArgs], { encoding: 'utf8' });
  const file = join(workspace, git('rev-parse', '--git-path', 'info/exclude').trim());
  const seeded = '*.swp\r\n  .gdd/test-runs/RUN-*.json\n.gdd/test-runs/RUN-*.log  \n';
  writeFileSync(file, seeded);
  const suite = run(workspace, ['test', 'all']);
  assert.ok(suite.body.id, JSON.stringify(suite.body));
  const after = readFileSync(file, 'utf8');
  assert.ok(after.startsWith(seeded), 'the person\'s own lines are untouched');
  const lines = after.split('\n').map(line => line.replace(/\r$/, ''));
  assert.equal(lines.filter(line => line === '.gdd/test-runs/RUN-*.json').length, 1, 'an indented line is not the pattern to git, so the real one is added');
  assert.equal(lines.filter(line => line.trimEnd() === '.gdd/test-runs/RUN-*.log').length, 1, 'git drops trailing spaces, so that line was already there');
  assert.equal(lines.filter(line => line === '.gdd/test-runs/RUN-*.scratch/').length, 1);
  assert.doesNotMatch(git('status', '--porcelain', '--untracked-files=all'), /test-runs\/RUN-/, 'a suite run alone keeps its record out of status');
  writeFileSync(file, '*.swp\n');
  chmodSync(file, 0o444);
  try {
    const blocked = run(workspace, args);
    assert.equal(blocked.body.passed, true, JSON.stringify(blocked.body));
    assert.match(readFileSync(join(workspace, blocked.body.log), 'utf8'), /run records were not added to the exclude file/);
  } finally {
    chmodSync(file, 0o644);
  }
});

// verifies: B-2fa1f532
test('a workspace below the repository root gets its exclude lines prefixed with that path', (t) => {
  const { repo, workspace, args } = inputSnapshotFixture(t, 'gdd-run-excludes-below-', { subdirectory: 'app' });
  assert.equal(run(workspace, args).body.passed, true);
  const exclude = readFileSync(join(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim()), 'utf8');
  assert.match(exclude, /^app\/\.gdd\/test-runs\/RUN-\*\.json$/m);
  assert.doesNotMatch(execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }), /test-runs\/RUN-/);
});

// verifies: B-3f3b0cf7
test('a targeted goal run is refused in a workspace below the repository root, and a whole-suite run is not', (t) => {
  const { repo, workspace, goal, args } = inputSnapshotFixture(t, 'gdd-targeted-below-root-', { subdirectory: 'app' });
  const targeted = run(workspace, ['test', 'run', '--goal', goal]);
  assert.equal(targeted.body.code, 'workspace_below_repository_root', JSON.stringify(targeted.body));
  assert.equal(targeted.body.details.prefix, 'app/');
  assert.match(targeted.body.message, /--mode coarse/);
  assert.equal(run(workspace, args).body.passed, true, 'the whole-suite run goes on');
  // At the repository root the same command is not refused for this reason.
  const root = inputSnapshotFixture(t, 'gdd-targeted-at-root-');
  assert.notEqual(run(root.workspace, ['test', 'run', '--goal', root.goal]).body.code, 'workspace_below_repository_root');
  assert.ok(repo);
});

// verifies: B-2fa1f532
test('first runs that start together write the exclude lines once', async (t) => {
  const scripts = fixtureDir('gdd-run-excludes-script-');
  t.after(() => rmSync(scripts, { recursive: true, force: true }));
  const script = join(scripts, 'append.mjs');
  writeFileSync(script, `import { ensureRunRecordsExcluded } from ${JSON.stringify(new URL('../lib/testruns.mjs', import.meta.url).href)};
while (Date.now() < Number(process.argv[3])) { /* start together */ }
const note = ensureRunRecordsExcluded(process.argv[2]);
if (note) { console.error(note); process.exit(3); }
`);
  for (let round = 0; round < 3; round += 1) {
    const repo = initRepo(t, `gdd-run-excludes-race-${round}-`);
    write(repo, 'a.txt', 'a');
    commit(repo, 'a');
    const start = Date.now() + 2000;
    await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script, repo, String(start)], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('exit', code => (code === 0 ? resolve() : reject(new Error(stderr || `exit ${code}`))));
    })));
    const exclude = readFileSync(join(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim()), 'utf8').split('\n');
    for (const line of ['.gdd/test-runs/RUN-*.json', '.gdd/test-runs/RUN-*.log', '.gdd/test-runs/RUN-*.scratch/']) {
      assert.equal(exclude.filter(item => item === line).length, 1, `round ${round}: ${line}`);
    }
  }
});

// verifies: B-2fa1f532
test('an exclude lock that cannot be taken leaves the file alone and says why, and the lines are never appended without it', (t) => {
  const repo = initRepo(t, 'gdd-run-excludes-lock-');
  write(repo, 'a.txt', 'a');
  commit(repo, 'a');
  const file = join(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim());
  const before = readFileSync(file, 'utf8');
  const lock = `${file}.gdd.lock`;
  // An owner that has gone is not waited for and its lock is not taken over.
  const gone = spawnSync(process.execPath, ['-e', '0']).pid;
  writeFileSync(lock, String(gone));
  assert.match(ensureRunRecordsExcluded(repo), /no longer running; delete it/);
  assert.equal(readFileSync(lock, 'utf8'), String(gone));
  assert.equal(readFileSync(file, 'utf8'), before);
  // An owner that is still running is waited for, then the run gives up without appending.
  writeFileSync(lock, String(process.pid));
  const started = Date.now();
  assert.match(ensureRunRecordsExcluded(repo), /still held by process \d+ after 3 seconds/);
  assert.ok(Date.now() - started >= 2500, 'it waited');
  assert.equal(readFileSync(file, 'utf8'), before);
  // Once the lock is gone the next run adds the lines.
  rmSync(lock);
  assert.equal(ensureRunRecordsExcluded(repo), null);
  assert.match(readFileSync(file, 'utf8'), /^\.gdd\/test-runs\/RUN-\*\.json$/m);
});

// verifies: B-2fa1f532
test('an exclude lock that cannot be read ends the wait at the deadline instead of retrying forever', (t) => {
  const scripts = fixtureDir('gdd-run-excludes-unreadable-script-');
  t.after(() => rmSync(scripts, { recursive: true, force: true }));
  const script = join(scripts, 'ensure.mjs');
  writeFileSync(script, `import { ensureRunRecordsExcluded } from ${JSON.stringify(new URL('../lib/testruns.mjs', import.meta.url).href)};
console.log(JSON.stringify(ensureRunRecordsExcluded(process.argv[2])));
`);
  const repo = initRepo(t, 'gdd-run-excludes-unreadable-');
  write(repo, 'a.txt', 'a');
  commit(repo, 'a');
  const file = join(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim());
  const before = readFileSync(file, 'utf8');
  const lock = `${file}.gdd.lock`;
  // A loop that never ends cannot be interrupted from inside the test, so the attempt runs in a child with a time limit.
  const attempt = () => spawnSync(process.execPath, [script, repo], { encoding: 'utf8', timeout: 15000 });
  const expectGivesUp = (label, extraEnv = {}) => {
    const result = spawnSync(process.execPath, [script, repo], { encoding: 'utf8', env: { ...process.env, ...extraEnv }, timeout: 15000 });
    assert.equal(result.status, 0, `${label}: ${result.error ?? ''} ${result.stderr}`);
    assert.match(JSON.parse(result.stdout), /still held by process unknown after 3 seconds/, label);
    assert.equal(readFileSync(file, 'utf8'), before, `${label}: nothing was appended`);
  };
  mkdirSync(lock);
  expectGivesUp('a directory where the lock file belongs');
  rmSync(lock, { recursive: true });
  writeFileSync(lock, String(process.pid));
  if (process.platform === 'win32') {
    const preload = join(scripts, 'lock-eacces.mjs');
    writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const target=${JSON.stringify(lock)};const origRead=fs.readFileSync;fs.readFileSync=function(p,...r){if(String(p)===target)throw Object.assign(new Error('EACCES: permission denied'),{code:'EACCES'});return origRead.call(this,p,...r);};syncBuiltinESMExports();`);
    try { expectGivesUp('a lock file nobody may read', { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }); }
    finally { rmSync(lock, { force: true }); }
  } else {
    chmodSync(lock, 0o000);
    try { expectGivesUp('a lock file nobody may read'); }
    finally { chmodSync(lock, 0o644); rmSync(lock, { force: true }); }
  }
});

// verifies: B-2fa1f532
test('an exclude lock that cannot be read as a file ends the wait at the deadline whatever sits at its path', (t) => {
  const scripts = fixtureDir('gdd-run-excludes-lockkinds-script-');
  t.after(() => rmSync(scripts, { recursive: true, force: true }));
  const script = join(scripts, 'ensure.mjs');
  writeFileSync(script, `import { ensureRunRecordsExcluded } from ${JSON.stringify(new URL('../lib/testruns.mjs', import.meta.url).href)};
console.log(JSON.stringify(ensureRunRecordsExcluded(process.argv[2])));
`);
  const repo = initRepo(t, 'gdd-run-excludes-lockkinds-');
  write(repo, 'a.txt', 'a');
  commit(repo, 'a');
  const file = join(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim());
  const before = readFileSync(file, 'utf8');
  const lock = `${file}.gdd.lock`;
  const fifoPreload = join(scripts, 'fifo-stat.mjs');
  if (process.platform === 'win32') {
    writeFileSync(fifoPreload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const target=${JSON.stringify(lock)};const origLstat=fs.lstatSync,origRead=fs.readFileSync;fs.lstatSync=function(p,...r){if(String(p)===target)return{isFile:()=>false,isFIFO:()=>true,isSymbolicLink:()=>false,isDirectory:()=>false};return origLstat.call(this,p,...r);};fs.readFileSync=function(p,...r){if(String(p)===target)throw new Error('fifo read must not be reached');return origRead.call(this,p,...r);};syncBuiltinESMExports();`);
  }
  const kinds = {
    'a named pipe, which blocks a reader for good': () => {
      if (process.platform === 'win32') { writeFileSync(lock, ''); return { NODE_OPTIONS: `--import=${pathToFileURL(fifoPreload).href}` }; }
      assert.equal(spawnSync('mkfifo', [lock]).status, 0);
      return {};
    },
    'a link whose target is missing': () => { symlinkSync(join(repo, 'no-such-target'), lock, process.platform === 'win32' ? 'junction' : undefined); return {}; },
  };
  for (const [label, make] of Object.entries(kinds)) {
    const extraEnv = make();
    try {
      const started = Date.now();
      const result = spawnSync(process.execPath, [script, repo], { encoding: 'utf8', env: { ...process.env, ...extraEnv }, timeout: 15000 });
      assert.equal(result.status, 0, `${label}: ${result.error ?? ''} ${result.stderr}`);
      assert.match(JSON.parse(result.stdout), /still held by process unknown after 3 seconds/, label);
      assert.ok(Date.now() - started >= 2500, `${label}: it waited`);
      assert.equal(readFileSync(file, 'utf8'), before, `${label}: nothing was appended`);
    } finally {
      rmSync(lock, { force: true });
    }
  }
});

// verifies: B-2fa1f532
test('lines that are already in the exclude file are not reported missing because the lock cannot be taken', (t) => {
  const repo = initRepo(t, 'gdd-run-excludes-present-');
  write(repo, 'a.txt', 'a');
  commit(repo, 'a');
  assert.equal(ensureRunRecordsExcluded(repo), null);
  const file = join(repo, execFileSync('git', ['-C', repo, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim());
  const lock = `${file}.gdd.lock`;
  const gone = spawnSync(process.execPath, ['-e', '0']).pid;
  writeFileSync(lock, String(gone));
  assert.equal(ensureRunRecordsExcluded(repo), null, 'nothing was missing, so the lock was not needed');
  assert.equal(readFileSync(lock, 'utf8'), String(gone));
});

// verifies: B-2fa1f532
test('a workspace in a directory whose name git reads as pattern syntax still has its run records ignored', (t) => {
  const names = process.platform === 'win32' ? ['my[1]', '#hash', '!bang'] : ['my[1]', '#hash', '!bang', 'back\\slash', 'star*', 'q?x'];
  for (const [index, name] of names.entries()) {
    const repo = initRepo(t, `gdd-run-excludes-name-${index}-`);
    const workspace = join(repo, name);
    mkdirSync(workspace);
    write(repo, 'a.txt', 'a');
    commit(repo, 'a');
    assert.equal(ensureRunRecordsExcluded(workspace), null, name);
    for (const output of ['RUN-20261019T000000Z-abcdef12.json', 'RUN-20261019T000000Z-abcdef12.log', 'RUN-20261019T000000Z-abcdef12.scratch/report.txt']) {
      write(workspace, `.gdd/test-runs/${output}`, 'output');
    }
    assert.doesNotMatch(execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }), /test-runs\/RUN-/, name);
    assert.equal(ensureRunRecordsExcluded(workspace), null, `${name}: a second run finds the lines present`);
  }
});

// verifies: B-b7618055
test('files the repository ignores for its own reasons under .gdd/test-runs do not make a run dirty, however many there are', (t) => {
  const workspace = initRepo(t, 'gdd-run-names-own-ignores-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, '.gitignore', '.DS_Store\n*.swp\n');
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  assert.equal(ensureRunRecordsExcluded(workspace), null);
  write(workspace, '.gdd/test-runs/.DS_Store', 'finder');
  write(workspace, '.gdd/test-runs/notes.swp', 'editor');
  assert.equal(repositoryRevision(workspace, true).dirty, false, 'ignored by the repository, not by the run-record lines');
  // A long history of valid run files must not overflow the listing git is asked for.
  const root = join(workspace, '.gdd/test-runs');
  for (let n = 0; n < 25000; n += 1) writeFileSync(join(root, `RUN-20261019T000000Z-abcdef12-${n + 2}.log`), '');
  assert.equal(repositoryRevision(workspace, true).dirty, false);
});

// verifies: B-b7618055
test('a name under .gdd/test-runs that is not a run\'s own stays dirty although the exclude lines ignore it', (t) => {
  const workspace = initRepo(t, 'gdd-run-names-dirty-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  assert.equal(ensureRunRecordsExcluded(workspace), null);
  assert.equal(repositoryRevision(workspace, true).dirty, false);
  const id = 'RUN-20261009T123456Z-0123abcd';
  for (const name of [`${id}.json`, `${id}.log`, `${id}.scratch/payload.mjs`]) {
    write(workspace, `.gdd/test-runs/${name}`, 'output');
    assert.equal(repositoryRevision(workspace, true).dirty, false, `${name} is a run's own output`);
  }
  // The lines match a directory of the same name too, so files beneath a directory called like a record are hidden as well.
  // `*` in the lines matches nothing too, so a name with nothing between RUN- and the extension is hidden as well.
  for (const name of ['RUN-.json', 'RUN-.log', 'RUN-.scratch/payload.mjs', 'RUN-custom.json', `${id}-extra.log`, 'RUN-bad.scratch/payload.mjs', 'RUN-custom.json/inner.txt', 'RUN-20261009T123999Z-0123abcd.log/inner.txt', 'RUN-20261009T123999Z-0123abcd.json/inner.txt']) {
    write(workspace, `.gdd/test-runs/${name}`, 'forged');
    assert.equal(repositoryRevision(workspace, true).dirty, true, `${name} is not a run's own output`);
    rmSync(join(workspace, '.gdd/test-runs', name.split('/')[0]), { recursive: true, force: true });
  }
  assert.equal(repositoryRevision(workspace, true).dirty, false);
  // On a file system that ignores case git matches the lines in any case, so a name in another case is hidden too.
  execFileSync('git', ['-C', workspace, 'config', 'core.ignorecase', 'true']);
  for (const name of ['run-custom.json', 'Run-20261009T123456Z-0123abcd-extra.LOG', 'run-bad.SCRATCH/payload.mjs', 'RUN-20261009T124000Z-0123abcd.SCRATCH/payload.mjs']) {
    write(workspace, `.gdd/test-runs/${name}`, 'forged');
    assert.equal(repositoryRevision(workspace, true).dirty, true, `${name} is hidden by the lines on a case-insensitive file system`);
    rmSync(join(workspace, '.gdd/test-runs', name.split('/')[0]), { recursive: true, force: true });
  }
});

// verifies: B-2fa1f532
test('the exclude lines are checked for their effect: a later negation in the file is answered, one git ranks higher is reported', (t) => {
  const repo = initRepo(t, 'gdd-run-excludes-effect-');
  write(repo, 'a.txt', 'a');
  commit(repo, 'a');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  const file = join(repo, git('rev-parse', '--git-path', 'info/exclude').trim());
  const visible = () => {
    write(repo, '.gdd/test-runs/RUN-20261019T000000Z-abcdef12.json', '{}');
    write(repo, '.gdd/test-runs/RUN-20261019T000000Z-abcdef12.log', 'log');
    return git('status', '--porcelain', '--untracked-files=all').includes('test-runs/RUN-');
  };
  // The lines are there, and a later line in the same file re-includes the records: the lines are said again after it.
  writeFileSync(file, '.gdd/test-runs/RUN-*.json\n.gdd/test-runs/RUN-*.log\n.gdd/test-runs/RUN-*.scratch/\n!.gdd/test-runs/RUN-*.json\n');
  assert.equal(visible(), true, 'the negation shows the record');
  assert.equal(ensureRunRecordsExcluded(repo), null);
  assert.equal(visible(), false, 'the lines now come after it');
  // A .gitignore outranks the exclude file and cannot be answered from it, so the run is told.
  write(repo, '.gitignore', '!.gdd/test-runs/RUN-*.log\n');
  assert.equal(visible(), true);
  const reported = ensureRunRecordsExcluded(repo);
  assert.match(reported, /run records stay visible to git: .*\.gitignore:1 \(!\.gdd\/test-runs\/RUN-\*\.log\)/);
  // A rule that singles out the run's own name, as a date-specific negation does, is found by asking about that name.
  write(repo, '.gitignore', '!.gdd/test-runs/RUN-2026*.json\n');
  const id = 'RUN-20261019T000000Z-abcdef12';
  assert.match(ensureRunRecordsExcluded(repo, id), /run records stay visible to git: .*\.gitignore:1 \(!\.gdd\/test-runs\/RUN-2026\*\.json\)/);
  assert.equal(ensureRunRecordsExcluded(repo), null, 'without the run\'s name nothing singles it out');
  rmSync(join(repo, '.gitignore'));
  writeFileSync(file, readFileSync(file, 'utf8') + '!.gdd/test-runs/RUN-2026*.log\n');
  assert.equal(visible(), true);
  assert.equal(ensureRunRecordsExcluded(repo, id), null, 'a later negation in the file is answered for that name too');
  assert.equal(visible(), false);
});

// verifies: B-2fa1f532
test('a run asks git about its own record names, so a rule that singles out its date is reported in its log', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-run-excludes-dated-');
  write(workspace, '.gitignore', 'node_modules/\ngenerated/\n!.gdd/test-runs/RUN-2026*.json\n');
  commit(workspace, 'a rule that re-includes this year\'s run records');
  const result = run(workspace, args).body;
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.match(readFileSync(join(workspace, result.log), 'utf8'), /run records stay visible to git: .*\.gitignore:\d+ \(!\.gdd\/test-runs\/RUN-2026\*\.json\)/);
});

// verifies: B-2fa1f532
test('a run with nothing to execute still logs that its records could not be kept out of commits', (t) => {
  const workspace = initRepo(t, 'gdd-run-excludes-empty-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const file = join(workspace, execFileSync('git', ['-C', workspace, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' }).trim());
  writeFileSync(file, '*.swp\n');
  chmodSync(file, 0o444);
  try {
    const result = run(workspace, ['test', 'all']).body;
    assert.equal(result.passed, true, JSON.stringify(result));
    assert.ok(result.log, 'a log exists to carry the note');
    assert.match(readFileSync(join(workspace, result.log), 'utf8'), /run records were not added to the exclude file/);
  } finally {
    chmodSync(file, 0o644);
  }
});

// verifies: B-b7618055
test('whatever git hides under .gdd/test-runs keeps the checkout dirty unless it is exactly a run\'s own output', (t) => {
  const own = (path) => /^\.gdd\/test-runs\/RUN-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}(-[0-9]+)?\.(json|log)$/.test(path)
    || /^\.gdd\/test-runs\/RUN-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}(-[0-9]+)?\.scratch\/.+/.test(path);
  const stems = ['RUN-', 'run-', 'Run-', 'RUN-x', 'RUN-.', 'RUN-20261009T123456Z-0123abcd', 'RUN-20261009T123456Z-0123ABCD', 'RUN-20261009T123456Z-0123abcd-2', 'RUN-20261009T123456Z-0123abcd-x', 'RUN-a b'];
  const extensions = ['.json', '.log', '.scratch', '.JSON', '.SCRATCH', '.json.bak', '.jsonl', ''];
  const tails = ['', '/f.txt', '/sub/g.txt'];
  for (const ignorecase of ['false', 'true']) {
    const workspace = initRepo(t, `gdd-run-names-fuzz-${ignorecase}-`);
    const git = (...args) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' });
    write(workspace, 'base.txt', 'x');
    commit(workspace, 'base');
    git('config', 'core.ignorecase', ignorecase);
    assert.equal(ensureRunRecordsExcluded(workspace), null);
    const root = join(workspace, '.gdd/test-runs');
    for (const stem of stems) for (const extension of extensions) for (const tail of tails) {
      const relative = `${stem}${extension}${tail}`;
      mkdirSync(join(root, relative, '..'), { recursive: true });
      writeFileSync(join(root, relative), 'output');
      const present = git('ls-files', '-z', '--others', '--exclude-standard', '--ignored', '--', ':(icase).gdd/test-runs').split('\0')
        .concat(git('ls-files', '-z', '--others', '--exclude-standard').split('\0')).filter(Boolean);
      const expected = present.some(path => !own(path));
      assert.equal(repositoryRevision(workspace, true).dirty, expected, `core.ignorecase=${ignorecase} ${JSON.stringify(relative)} (present: ${JSON.stringify(present)})`);
      rmSync(root, { recursive: true, force: true });
    }
  }
});

// verifies: B-b7618055
test('a run-record name under a folder spelled in another case is still looked for when git ignores case', (t) => {
  const workspace = initRepo(t, 'gdd-run-names-folder-case-');
  write(workspace, 'a.txt', 'a');
  commit(workspace, 'a');
  execFileSync('git', ['-C', workspace, 'config', 'core.ignorecase', 'true']);
  assert.equal(ensureRunRecordsExcluded(workspace), null);
  // No .gdd/test-runs exists, so this folder keeps the spelling it was made with.
  write(workspace, '.gdd/TEST-RUNS/RUN-custom.json', 'forged');
  assert.equal(execFileSync('git', ['-C', workspace, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }), '', 'git hides it');
  assert.equal(repositoryRevision(workspace, true).dirty, true);
});

/** A goal with two configured workspaces whose first coarse run fails and whose later runs pass, to run and prune. */
function pruneFixture(t, prefix) {
  const workspace = initRepo(t, prefix);
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Prune fixture fails.', '--defect', 'Fixture fails']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'prune superseded', '--outcome', 'superseded records go', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Prune regression fixture']).body.goal_id;
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  for (const name of ['bad', 'good']) {
    write(workspace, `packages/${name}/case.test.ts`, "import { test } from 'vitest'; test('case', () => {});\n");
    assert.equal(configure(workspace, ['--pattern', `packages/${name}`, '--coarse-command', `node runner.cjs ${name}`, '--results', 'exit']).status, 0);
  }
  write(workspace, 'runner.cjs', `// governs: none
const fs = require('node:fs');
// governs: none
const runs = fs.readdirSync('.gdd/test-runs').filter(p => p.endsWith('.json'));
// governs: none
process.exit(process.argv[2] === 'bad' && runs.length === 0 ? 1 : 0);\n`);
  commit(workspace, 'configured workspaces');
  const root = join(workspace, '.gdd/test-runs');
  return {
    workspace, goal, root,
    listing: () => readdirSync(root).sort(),
    execute: () => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']),
    prune: (...flags) => run(workspace, ['test', 'prune', '--goal', goal, ...flags]).body,
  };
}

// verifies: B-88f2f5a5, B-eb425d65
test('prune deletes only a goal\'s superseded run records, keeps what a retry or the newest run needs, and a close prunes after it commits', (t) => {
  const { workspace, goal, root, listing, execute, prune } = pruneFixture(t, 'gdd-prune-');
  const issued = [];
  const failed = execute();
  assert.equal(failed.body.passed, false);
  const combined = execute();
  assert.equal(combined.body.passed, true, JSON.stringify(combined.body));
  assert.equal(combined.body.groups[1].invocations[0].reused_from.run_id, failed.body.id);
  issued.push(failed.body.id, combined.body.id);
  // The newest run and the failed run it was composed from are both needed.
  const kept = prune('--dry-run');
  assert.deepEqual(kept.goals[0].deleted, []);
  assert.deepEqual(kept.goals[0].kept.map(item => [item.run_id, item.reason]).sort(), [[combined.body.id, 'latest'], [failed.body.id, 'parent']].sort());
  // Two fresh passes supersede both; a record no evidence cites, a whole-suite record and strangers stay.
  const third = execute();
  const fourth = execute();
  issued.push(third.body.id, fourth.body.id);
  assert.ok(third.body.passed && fourth.body.passed);
  write(workspace, '.gdd/test-runs/RUN-20261019T000000Z-abcdef12.json', JSON.stringify({ ...readRun(workspace, fourth.body), id: 'RUN-20261019T000000Z-abcdef12' }));
  write(workspace, '.gdd/test-runs/notes.json', '{}');
  write(workspace, '.gdd/test-runs/RUN-bad.json', 'not a run');
  const before = listing();
  const dry = prune('--dry-run');
  assert.deepEqual(dry.goals[0].deleted.map(item => item.run_id).sort(), [combined.body.id, failed.body.id, third.body.id].sort());
  assert.ok(dry.goals[0].kept.some(item => item.run_id === fourth.body.id && item.reason === 'latest'));
  assert.deepEqual(listing(), before, 'a dry run deletes nothing');
  // A superseded record that git tracks stays unless asked.
  execFileSync('git', ['-C', workspace, 'add', '-f', `.gdd/test-runs/${failed.body.id}.json`]);
  execFileSync('git', ['-C', workspace, 'commit', '--quiet', '-m', 'track one record']);
  const fifth = execute();
  assert.ok(fifth.body.passed);
  issued.push(fifth.body.id);
  const pruned = prune();
  assert.deepEqual(pruned.goals[0].deleted.map(item => item.run_id).sort(), [combined.body.id, fourth.body.id, third.body.id].sort());
  assert.ok(pruned.goals[0].kept.some(item => item.run_id === failed.body.id && item.reason === 'tracked'));
  const after = listing();
  for (const stays of [`${fifth.body.id}.json`, `${failed.body.id}.json`, 'RUN-20261019T000000Z-abcdef12.json', 'notes.json', 'RUN-bad.json']) assert.ok(after.includes(stays), stays);
  for (const gone of [combined.body, fourth.body, third.body]) for (const extension of ['json', 'log']) assert.equal(after.includes(`${gone.id}.${extension}`), false, `${gone.id}.${extension}`);
  // A run id that evidence cites is never handed out again.
  const sixth = execute();
  issued.push(sixth.body.id);
  assert.equal(new Set(issued).size, issued.length, 'every run id is new');
  // A goal whose newest record cannot be read keeps every record.
  const sixthPath = join(workspace, sixth.body.path);
  const sixthText = readFileSync(sixthPath, 'utf8');
  writeFileSync(sixthPath, 'not json');
  const unreadable = prune();
  assert.deepEqual(unreadable.goals[0].deleted, []);
  assert.ok(unreadable.goals[0].kept.every(item => item.reason === 'lineage_unreadable'));
  writeFileSync(sixthPath, sixthText);
  // --include-tracked also deletes the tracked record, which then shows as deleted, not as a dirty run.
  const withTracked = prune('--include-tracked');
  assert.ok(withTracked.goals[0].deleted.some(item => item.run_id === failed.body.id));
  assert.equal(existsSync(join(root, `${failed.body.id}.json`)), false);
  assert.match(execFileSync('git', ['-C', workspace, 'status', '--porcelain'], { encoding: 'utf8' }), /^ D \.gdd\/test-runs\//m);
  // A file that is not a run record is untouched, and being untracked it would dirty the close, so it goes now.
  assert.equal(readFileSync(join(root, 'notes.json'), 'utf8'), '{}');
  assert.equal(readFileSync(join(root, 'RUN-bad.json'), 'utf8'), 'not a run');
  rmSync(join(root, 'notes.json'));
  rmSync(join(root, 'RUN-bad.json'));
  // A refused close prunes nothing; a successful one prunes what the newest run does not need.
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Criterion checked']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--basis', 'verified', '--summary', 'Fixture independently checked', '--approved-by', 'Fixture Person']).status, 0);
  const seventh = execute();
  issued.push(seventh.body.id);
  write(workspace, 'dirty.txt', 'product edit');
  const refused = run(workspace, ['goal', 'close', '--goal', goal, '--json']).body;
  assert.equal(refused.code, 'targeted_run_stale');
  assert.equal(existsSync(join(root, `${sixth.body.id}.json`)), true, 'a refused close prunes nothing');
  rmSync(join(workspace, 'dirty.txt'));
  const closed = run(workspace, ['goal', 'close', '--goal', goal, '--json']).body;
  assert.equal(closed.ok, true, JSON.stringify(closed) + execFileSync('git', ['-C', workspace, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' }));
  assert.ok(closed.pruned_runs.some(item => item.run_id === sixth.body.id), JSON.stringify(closed.pruned_runs));
  assert.equal(existsSync(join(root, `${seventh.body.id}.json`)), true, 'the closing run stays');
  assert.equal(existsSync(join(root, `${sixth.body.id}.json`)), false);
});

/** The evidence node a goal recorded for a run. */
function evidenceNodeFor(workspace, goal, runId) {
  const graph = JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json'), 'utf8'));
  return graph.nodes.find(node => node.type === 'evidence' && node.attributes?.run_id === runId).id;
}

// verifies: B-88f2f5a5
test('prune refuses a --goal that has no value or names no goal, and deletes nothing', (t) => {
  const { workspace, listing, execute } = pruneFixture(t, 'gdd-prune-goal-');
  for (let n = 0; n < 3; n += 1) assert.ok(execute().body.id);
  const before = listing();
  for (const flags of [['--goal'], ['--goal', ''], ['--goal='], ['--goal', '--include-tracked']]) {
    assert.equal(run(workspace, ['test', 'prune', ...flags]).body.code, 'missing_argument', JSON.stringify(flags));
  }
  assert.equal(run(workspace, ['test', 'prune', '--goal', 'nonesuch']).body.code, 'no_such_goal');
  assert.deepEqual(listing(), before, 'nothing was deleted');
  assert.equal(run(workspace, ['test', 'prune', '--dry-run']).body.goals.length, 1, 'left out altogether, every goal is considered');
});

// verifies: B-a0fdf0fb
test('a run id that evidence cites is not issued again once its record is pruned', (t) => {
  const { workspace, listing, execute, prune } = pruneFixture(t, 'gdd-prune-runid-');
  const ids = [execute().body.id, execute().body.id, execute().body.id];
  assert.equal(new Set(ids).size, 3);
  assert.equal(prune().goals[0].deleted.length, 2);
  assert.equal(listing().includes(`${ids[0]}.json`), false, 'the first record is gone');
  const next = execute().body.id;
  assert.ok(!ids.includes(next), `${next} was issued before`);
  assert.equal(next, `${ids[0]}-4`);
});

// verifies: B-a0fdf0fb
test('a goal graph that cannot be read refuses a test run as unreadable state instead of crashing it', (t) => {
  const { workspace } = pruneFixture(t, 'gdd-prune-unreadable-');
  const other = run(workspace, ['goal', 'start', '--title', 'other goal', '--outcome', 'another goal exists', '--success', 'it exists', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']);
  assert.equal(other.status, 0, JSON.stringify(other.body));
  const graph = join(workspace, '.gdd/goals', other.body.goal_id, 'graph.json');
  if (process.platform === 'win32') {
    const preload = join(workspace, 'graph-eacces.mjs');
    writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const target=${JSON.stringify(graph)};const origRead=fs.readFileSync;fs.readFileSync=function(p,...r){if(String(p)===target)throw Object.assign(new Error('EACCES: permission denied'),{code:'EACCES'});return origRead.call(this,p,...r);};syncBuiltinESMExports();`);
    const refused = run(workspace, ['test', 'all'], { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
    assert.equal(refused.body.code, 'unreadable_state', JSON.stringify(refused.body));
    assert.equal(refused.status, 1);
  } else {
    chmodSync(graph, 0o000);
    try {
      const refused = run(workspace, ['test', 'all']);
      assert.equal(refused.body.code, 'unreadable_state', JSON.stringify(refused.body));
      assert.equal(refused.status, 1);
    } finally {
      chmodSync(graph, 0o644);
    }
  }
});

// verifies: B-88f2f5a5
test('prune keeps the newest admissible run when the latest was ruled out, with the runs it was composed from', (t) => {
  const { workspace, goal, execute, prune } = pruneFixture(t, 'gdd-prune-newest-');
  const first = execute().body;
  const second = execute().body;
  const third = execute().body;
  const ruledOut = run(workspace, ['evidence', 'inadmissible', '--node', evidenceNodeFor(workspace, goal, third.id), '--reason', 'The fixture rules the latest run out']);
  assert.equal(ruledOut.status, 0, JSON.stringify(ruledOut.body));
  const result = prune('--dry-run').goals[0];
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(Object.fromEntries(result.kept.map(item => [item.run_id, item.reason])), { [third.id]: 'latest', [second.id]: 'newest', [first.id]: 'parent' });
});

// verifies: B-88f2f5a5
test('prune follows the parents of parents when it decides what a run needs', (t) => {
  const { workspace, execute, prune } = pruneFixture(t, 'gdd-prune-lineage-');
  const runs = [execute().body, execute().body, execute().body, execute().body];
  assert.deepEqual(prune('--dry-run').goals[0].kept.map(item => item.run_id), [runs[3].id], 'only the latest is needed to begin with');
  // runs[1] reuses runs[0] on its own; point the later runs at the one before them.
  for (const [child, parent] of [[runs[3], runs[2]], [runs[2], runs[1]]]) {
    const record = readRun(workspace, child);
    record.groups[0].invocations[0].reused_from = { run_id: parent.id, invocation_id: readRun(workspace, parent).groups[0].invocations[0].invocation_id };
    writeFileSync(join(workspace, child.path), JSON.stringify(record));
    assert.equal(readTestRun(workspace, processRoot, child.id).status, 'available');
  }
  const result = prune('--dry-run').goals[0];
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(Object.fromEntries(result.kept.map(item => [item.run_id, item.reason])),
    { [runs[3].id]: 'latest', [runs[2].id]: 'parent', [runs[1].id]: 'parent', [runs[0].id]: 'parent' });
});

// verifies: B-88f2f5a5
test('prune keeps the failed run that a native retry was composed from', (t) => {
  const { workspace, args } = inputSnapshotFixture(t, 'gdd-prune-rerun-');
  // A retry must run in the environment of the run it retries, so the case fails again; it still names its parent.
  const failEnv = { GDD_NATIVE_CASE: 'fail' };
  const failed = run(workspace, args, failEnv).body;
  assert.equal(failed.passed, false, JSON.stringify(failed));
  const retried = run(workspace, [...args, '--rerun-failed'], failEnv).body;
  assert.equal(retried.groups[0].invocations[0].rerun_of?.run_id, failed.id, JSON.stringify(retried));
  const result = run(workspace, ['test', 'prune', '--dry-run']).body.goals[0];
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(Object.fromEntries(result.kept.map(item => [item.run_id, item.reason])), { [retried.id]: 'latest', [failed.id]: 'parent' });
});

// verifies: B-88f2f5a5
test('prune keeps a superseded run whose scratch folder git tracks, and removes it with --include-tracked', (t) => {
  const { workspace, root, execute, prune } = pruneFixture(t, 'gdd-prune-scratch-');
  const ids = [execute().body.id, execute().body.id, execute().body.id];
  write(workspace, `.gdd/test-runs/${ids[0]}.scratch/report.txt`, 'kept in git');
  execFileSync('git', ['-C', workspace, 'add', '-f', `.gdd/test-runs/${ids[0]}.scratch/report.txt`]);
  execFileSync('git', ['-C', workspace, 'commit', '--quiet', '-m', 'track a scratch folder']);
  const result = prune().goals[0];
  assert.ok(result.kept.some(item => item.run_id === ids[0] && item.reason === 'tracked'), JSON.stringify(result));
  assert.equal(existsSync(join(root, `${ids[0]}.scratch/report.txt`)), true);
  assert.ok(result.deleted.some(item => item.run_id === ids[1]));
  assert.ok(prune('--include-tracked').goals[0].deleted.some(item => item.run_id === ids[0]));
  assert.equal(existsSync(join(root, `${ids[0]}.scratch`)), false);
});

// verifies: B-69856dc1, B-d4e38aa0
test('the reader refuses a file with a storage key that is not exactly the packed form', (t) => {
  const workspace = initRepo(t, 'gdd-packed-refusal-');
  assert.equal(run(workspace, ['init']).status, 0);
  const id = 'RUN-20261019T000000Z-abcdef12';
  mkdirSync(join(workspace, '.gdd/test-runs'), { recursive: true });
  for (const file of [{ storage: 'packed-2', body: {} }, { storage: 'packed-1', body: {}, extra: 1 }, { storage: 'packed-1' }, { storage: 'plain', body: {} }, { storage: 'packed-1', body: [] }]) {
    writeFileSync(join(workspace, '.gdd/test-runs', id + '.json'), JSON.stringify(file));
    const read = readTestRun(workspace, processRoot, id);
    assert.deepEqual([read.status, read.code], ['unreadable', 'test_run_unreadable'], JSON.stringify(file));
  }
});
