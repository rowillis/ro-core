// Process designer: Rodney Willis
import { fixtureDir } from "./fixture-temp.mjs";
import { processRoot, nodeReporterCommand, controller, initRepo, write, commit, run, configure } from "./testruns-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint } from "../lib/core.mjs";
import { storedRunText, authenticatedGoalRun, expandCommand, readTestRun, runShell } from "../lib/testruns.mjs";
import { testShell } from "../lib/run.mjs";

// verifies: B-a5f20cf6, B-64c869dd, B-48bb2bf9
test('real Vitest native default selects failed names and closes on authenticated composite evidence', { skip: !process.env.GDD_VITEST_CLI }, (t) => {
  const cli = process.env.GDD_VITEST_CLI;
  const workspace = initRepo(t, 'gdd-native-failed-names-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Native name fixture fails.', '--defect', 'Fixture failure']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'native names', '--outcome', 'combined tests close', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Native test selection fixture']).body.goal_id;
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  write(workspace, 'package.json', JSON.stringify({ private: true, workspaces: ['packages/*'], scripts: { test: 'npm run test --workspaces --if-present' } }));
  write(workspace, 'packages/api/package.json', JSON.stringify({ name: '@fixture/api', type: 'module', exports: './value.mjs' }));
  // Committed inside the goal's range, so close classifies it like any other changed file.
  write(workspace, 'packages/api/value.mjs', '// governs: none\nexport default 1;\n');
  mkdirSync(join(workspace, 'node_modules/@fixture'), { recursive: true });
  symlinkSync(process.platform === 'win32' ? join(workspace, 'packages/api') : '../../packages/api', join(workspace, 'node_modules/@fixture/api'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const name of ['one', 'two']) {
    const script = expandCommand('node {files}', { files: [cli], titles: [] }) + ' run --maxWorkers=1';
    write(workspace, `packages/${name}/package.json`, JSON.stringify({ name, type: 'module', scripts: { test: script } }));
    write(workspace, `packages/${name}/case.test.mjs`, `import { test, expect } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
import value from '@fixture/api';
import { readdirSync } from 'node:fs';
const retry = readdirSync('../../.gdd/test-runs').some(p => p.endsWith('.json'));
test('bad [literal]', () => { expect(value).toBe(1); if (${name === 'one'} && !retry) throw Error('initial failure'); });
test('good', () => { expect(retry).toBe(false); });\n`);
  }
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  write(workspace, '.gitignore', 'ignored.cache\n');
  write(workspace, 'ignored.cache', 'baseline');
  commit(workspace, 'native suite');
  const execute = () => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  const failed = execute();
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  const preview = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', '--rerun-failed', '--dry-run']);
  assert.equal(preview.body.groups[0].invocations[0].native_selection.tests.length, 1, JSON.stringify(preview.body));
  const combined = execute();
  assert.equal(combined.body.passed, true, JSON.stringify(combined.body));
  const invocation = combined.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of.run_id, failed.body.id);
  assert.deepEqual(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').map(item => item.name), ['bad [literal]']);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Criterion checked']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture independently checked']).status, 0);
  const close = (env = {}) => run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json'], env);
  assert.equal(close().body.ok, true, JSON.stringify(close().body));
  assert.equal(close({ NATIVE_STALE: 'changed' }).body.code, 'targeted_run_stale');
  write(workspace, 'ignored.cache', 'changed');
  assert.equal(close().body.code, 'targeted_run_stale');
  write(workspace, 'ignored.cache', 'baseline');
  assert.equal(close().body.ok, true);
  const parentPath = join(workspace, failed.body.path);
  const parent = readFileSync(parentPath, 'utf8');
  const tampered = JSON.parse(parent);
  tampered.duration_ms += 1;
  writeFileSync(parentPath, JSON.stringify(tampered));
  assert.equal(close().body.code, 'test_run_unreadable');
  writeFileSync(parentPath, parent);
});

// verifies: B-a5f20cf6, B-d4e38aa0
test('native composite refuses missing extra duplicate skipped and incomplete retry identities', async () => {
  const { nativeComposite, nativeObservationProblem } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const leaf = { cwd: '.', args: ['run'], cli: '/fixture/vitest.mjs' };
  leaf.id = fingerprint(leaf);
  const identity = { leaf: leaf.id, file: 'case.test.mjs', project: 'alpha', name: 'suite name' };
  const item = { ...identity, id: fingerprint(identity), outcome: 'fail' };
  const parent = { plan: [leaf], complete: true, tests: [item] };
  const fresh = { ...parent, tests: [{ ...item, outcome: 'pass' }] };
  assert.equal(nativeComposite(parent, fresh, [item.id]).tests[0].outcome, 'pass');
  assert.equal(nativeObservationProblem(parent), null);
  for (const tests of [[], [fresh.tests[0], fresh.tests[0]], [{ ...item, outcome: 'skip' }], [{ ...item, id: 'extra', outcome: 'pass' }]]) {
    assert.equal(nativeComposite(parent, { ...fresh, tests }, [item.id]), null);
  }
  assert.equal(nativeComposite(parent, { ...fresh, complete: false }, [item.id]), null);
  assert.equal(nativeComposite({ ...parent, complete: false }, fresh, [item.id]), null);
  assert.equal(nativeComposite(parent, { ...fresh, plan: [] }, [item.id]), null);
  assert.equal(nativeComposite(parent, fresh, [item.id, item.id]), null);
  assert.match(nativeObservationProblem({ ...parent, tests: [item, item] }), /identity/);
  assert.match(nativeObservationProblem({ ...parent, tests: [{ ...item, file: '../escape' }] }), /identity/);
});

// verifies: B-a5f20cf6, B-64c869dd
test('real Vitest native repair retains unaffected files across an isolated test fix', { skip: !process.env.GDD_VITEST_CLI }, (t) => {
  const cli = process.env.GDD_VITEST_CLI;
  const workspace = initRepo(t, 'gdd-native-isolated-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'isolated native fixes', '--outcome', 'unaffected passes survive', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'bad.test.mjs', "test('bad', () => { throw Error('fixture'); });\n");
  write(workspace, 'good.test.mjs', "test('good', () => {});\n");
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: expandCommand('node {files}', { files: [cli], titles: [] }) + ' run --globals --maxWorkers=1' } }));
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'native suite');
  const execute = (extra = []) => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse', ...extra]);
  const failed = execute();
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  write(workspace, 'bad.test.mjs', "test('bad', () => {});\n");
  commit(workspace, 'isolated repair');
  const combined = execute(['--rerun-failed']);
  assert.equal(combined.body.passed, true, JSON.stringify(combined.body));
  const invocation = combined.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of.run_id, failed.body.id);
  assert.deepEqual(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').map(item => item.name), ['bad']);
  write(workspace, 'shared.config', 'changed shared input\n');
  commit(workspace, 'unknown shared impact');
  assert.equal(execute(['--rerun-failed']).body.code, 'test_rerun_stale');
  const broad = execute();
  assert.equal(broad.body.passed, true, JSON.stringify(broad.body));
  assert.equal(broad.body.groups[0].invocations[0].rerun_of, undefined);
});

// verifies: B-a5f20cf6, B-64c869dd
test('native planner falls back on unknown shell wrappers lifecycle hooks and recursive scripts', async (t) => {
  const { nativeVitestPlan } = await import('../lib/native-vitest.mjs');
  const workspace = initRepo(t, 'gdd-native-unknown-');
  for (const command of ['echo arbitrary', 'npm test | cat', 'npm test; true', 'npm test --unknown', 'npm test $(echo unsafe)']) assert.equal(nativeVitestPlan(workspace, command), null);
  write(workspace, 'package.json', JSON.stringify({ scripts: { test: 'npm test' } }));
  assert.equal(nativeVitestPlan(workspace, 'npm test'), null);
  write(workspace, 'package.json', JSON.stringify({ scripts: { pretest: 'echo prepare', test: 'vitest run' } }));
  assert.equal(nativeVitestPlan(workspace, 'npm test'), null);
});

// verifies: B-a5f20cf6, B-64c869dd
test('real Vitest native retry keeps same-file project identities and configured environments', { skip: !process.env.GDD_VITEST_CLI }, (t) => {
  const cli = process.env.GDD_VITEST_CLI;
  const workspace = initRepo(t, 'gdd-native-projects-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'native project identities', '--outcome', 'projects retain configuration', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: expandCommand('node {files}', { files: [cli], titles: [] }) + ' run --maxWorkers=1' } }));
  write(workspace, 'vitest.config.mjs', "export default { test: { projects: ['browser (chromium)', 'beta'].map(name => ({ test: { name, include: ['case.test.mjs'], environment: name === 'browser (chromium)' ? 'node' : 'jsdom', provide: { marker: name } } })) } };\n");
  write(workspace, 'case.test.mjs', `import { test, inject } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
import { readdirSync } from 'node:fs';
const retry = readdirSync('.gdd/test-runs').some(p => p.endsWith('.json'));
test('same name', () => { const marker = inject('marker'); if ((typeof document === 'undefined') !== (marker === 'browser (chromium)') || !['browser (chromium)', 'beta'].includes(marker) || marker === 'browser (chromium)' && !retry || marker === 'beta' && retry) throw Error('project rerun mismatch'); });\n`);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'native projects');
  const execute = () => run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
  const failed = execute();
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  const combined = execute();
  assert.equal(combined.body.passed, true, JSON.stringify(combined.body));
  const invocation = combined.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of.run_id, failed.body.id);
  assert.deepEqual(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').map(item => item.project), ['browser (chromium)']);
  assert.equal(invocation.native_observation.tests.filter(item => item.outcome === 'pass').length, 2);
});

// verifies: B-a5f20cf6
test('native selection treats shared environment unknown dependencies and missing reports as unknown impact', async (t) => {
  const { nativeSelection, readNativeVitest } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const { testInputSnapshot } = await import('../lib/test-reruns.mjs');
  const workspace = initRepo(t, 'gdd-native-inputs-');
  write(workspace, 'bad.test.mjs', "test('bad', () => {});\n");
  write(workspace, 'good.test.mjs', "test('good', () => {});\n");
  const before = testInputSnapshot(workspace, () => false);
  const previous = { inputs: before, native_observation: { complete: true, file_inventory_complete: true, full_files: ['bad.test.mjs', 'good.test.mjs'].map(file => ({ leaf: undefined, file, project: undefined })), tests: [{ id: 'bad', file: 'bad.test.mjs', outcome: 'fail', isolated: true }, { id: 'good', file: 'good.test.mjs', outcome: 'pass', isolated: true }] } };
  const files = ['bad.test.mjs', 'good.test.mjs'];
  assert.deepEqual(nativeSelection(workspace, previous, before, files), ['bad']);
  assert.equal(nativeSelection(workspace, previous, { ...before, environment: 'unknown' }, files), null);
  write(workspace, 'bad.test.mjs', "test('bad', () => { return true; });\n");
  assert.equal(nativeSelection(workspace, { ...previous, native_observation: { ...previous.native_observation, file_inventory_complete: undefined } }, testInputSnapshot(workspace, () => false), files), null, 'historical leaf-only inventories require broader execution after edits');
  assert.deepEqual(nativeSelection(workspace, previous, testInputSnapshot(workspace, () => false), files), [fingerprint({ leaf: undefined, file: 'bad.test.mjs', project: undefined })]);
  assert.equal(nativeSelection(workspace, { ...previous, native_observation: { ...previous.native_observation, tests: previous.native_observation.tests.map(item => ({ ...item, isolated: false })) } }, testInputSnapshot(workspace, () => false), files), null);
  write(workspace, 'good.test.mjs', "import './bad.test.mjs';\ntest('good', () => {});\n");
  assert.deepEqual(nativeSelection(workspace, previous, testInputSnapshot(workspace, () => false), files), [fingerprint({ leaf: undefined, file: 'bad.test.mjs', project: undefined }), fingerprint({ leaf: undefined, file: 'good.test.mjs', project: undefined })]);
  write(workspace, 'good.test.mjs', "import fs from 'node:fs'; test('good', () => {});\n");
  assert.equal(nativeSelection(workspace, previous, testInputSnapshot(workspace, () => false), files), null);
  write(workspace, 'shared.config', 'changed');
  assert.equal(nativeSelection(workspace, previous, testInputSnapshot(workspace, () => false), files), null);
  assert.equal(readNativeVitest(workspace, workspace, [{ id: 'missing' }], null, null).complete, false);
  assert.equal(nativeSelection(workspace, { ...previous, native_observation: { complete: false } }, before, files), null);
});

// verifies: B-a5f20cf6
test('workspace input links hash local targets and refuse directory cycles', async (t) => {
  const { testInputSnapshot } = await import('../lib/test-reruns.mjs');
  const workspace = initRepo(t, 'gdd-workspace-links-');
  write(workspace, 'packages/api/value.mjs', 'export default 1;');
  mkdirSync(join(workspace, 'node_modules/@fixture'), { recursive: true });
  symlinkSync(process.platform === 'win32' ? join(workspace, 'packages/api') : '../../packages/api', join(workspace, 'node_modules/@fixture/api'), process.platform === 'win32' ? 'junction' : 'dir');
  commit(workspace, 'local workspace');
  const before = testInputSnapshot(workspace, () => false);
  assert.ok(before);
  write(workspace, 'packages/api/value.mjs', 'export default 2;');
  const after = testInputSnapshot(workspace, () => false);
  const trackedKey = 'node_modules/@fixture/api' in before.files ? 'node_modules/@fixture/api' : 'node_modules/@fixture/api/value.mjs';
  assert.ok(before.files[trackedKey], JSON.stringify(before.files));
  assert.notEqual(before.files[trackedKey], after.files[trackedKey]);
  symlinkSync(process.platform === 'win32' ? join(workspace, 'packages/api') : '.', join(workspace, 'packages/api/cycle'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(testInputSnapshot(workspace, () => false), null);
});

// verifies: B-a5f20cf6
test('legacy Vitest summaries retain aggregates and exact failures across 37 processes', async () => {
  const { parseLegacyVitest } = await import('../lib/legacy-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const workspace = '/fixture';
  const plan = Array.from({ length: 37 }, (_, i) => { const leaf = { cwd: `packages/p${i}`, cli: '/vitest/vitest.mjs', args: ['run'] }; return { ...leaf, id: fingerprint(leaf) }; });
  const stdout = plan.map((leaf, i) => ` RUN  v4.1.11 /fixture/${leaf.cwd}\n Test Files  ${i === 3 ? '1 failed | 380 passed (381)' : i === 8 ? '6 failed | 189 passed (195)' : '1 passed (1)'}\n      Tests  ${i === 3 ? '1 failed | 8813 passed (8814)' : i === 8 ? '9 failed | 41472 passed | 43 skipped (41524)' : '2 passed (2)'}\n   Start at  19:07:25\n   Duration  1s (tests 1s)\n`).join('\n');
  const identities = Array.from({ length: 10 }, (_, i) => ` FAIL  ${i ? '|node| ' : ''}src/f${i ? (i % 6) + 1 : 0}.test.ts > suite > case ${i}\nError: fixture\n`);
  const log = `# **/*.test.*\n# npm test\n# exit 1 signal null\n${stdout}\n# stderr\n⎯ Failed Tests 1 ⎯\n${identities[0]}\n⎯ Failed Tests 9 ⎯\n${identities.slice(1).join('\n')}`;
  const files = [...new Set(Array.from({ length: 10 }, (_, i) => `packages/p${i ? 8 : 3}/src/f${i ? (i % 6) + 1 : 0}.test.ts`))];
  const parsed = parseLegacyVitest(workspace, log, plan, files);
  assert.equal(parsed.tests.length, 10);
  assert.equal(parsed.summaries.length, 37);
  assert.ok(parsed.tests.every(item => item.outcome === 'fail'));
  assert.equal(parsed.tests[0].name, 'suite case 0');
  assert.equal(parsed.tests[1].project, 'node');
  for (const malformed of [log.replace('Tests  9 failed', 'Tests  8 failed'), log.replace(identities[0], ''), log + identities[0], log.replace('Duration  1s (tests 1s)', 'unfinished'), log.replace('6 failed | 189 passed (195)', '6 failed | 189 passed (196)'), log.replace('RUN  v4.1.11', 'RUN  v5.0.0'), log.replace('case 0', 'case 1\n FAIL  unknown')]) assert.throws(() => parseLegacyVitest(workspace, malformed, plan, files));
});

// verifies: B-a5f20cf6, B-48bb2bf9, B-64c869dd
test('real Vitest legacy retained report recovers failed names and closes without rerunning passes', { skip: !process.env.GDD_VITEST_CLI }, async (t) => {
  const workspace = initRepo(t, 'gdd-legacy-native-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Legacy fixture fails.', '--defect', 'Fixture failure']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'legacy native', '--outcome', 'retained summary and fresh failures close', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Legacy recovery regression fixture']).body.goal_id;
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  const cli = process.env.GDD_VITEST_CLI;
  const script = expandCommand('node {files}', { files: [cli], titles: [] }) + ' run --maxWorkers=1 --cache=false';
  write(workspace, 'package.json', JSON.stringify({ private: true, workspaces: ['packages/*'], scripts: { test: 'npm run test --workspaces --if-present' } }));
  for (let index = 0; index < 36; index++) {
    const directory = 'packages/p' + String(index).padStart(2, '0');
    const scripts = index === 2 ? { test: 'npm run test:node && npm run test:jsdom', 'test:node': script + ' --environment=node', 'test:jsdom': script + ' --environment=jsdom' } : { test: script };
    write(workspace, directory + '/package.json', JSON.stringify({ name: 'p' + index, type: 'module', scripts }));
    const failures = index === 2 ? 1 : index === 8 ? 9 : 0;
    const fileCount = index === 8 ? 6 : 1;
    for (let file = 0; file < fileCount; file++) {
      const cases = Array.from({ length: failures }, (_, n) => n).filter(n => n % fileCount === file)
        .map(n => "test('bad [literal] " + n + "', () => { expect(retry || " + (index === 2 ? "typeof document === 'undefined'" : 'false') + ").toBe(true); });").join('\n');
      write(workspace, directory + '/case' + file + '.test.mjs', `import { test, expect } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
import { readdirSync } from 'node:fs';
const retry = readdirSync('../../.gdd/test-runs').some(p => p.endsWith('.json'));
${cases}
test('good', () => { expect(retry).toBe(false); });\n`);
    }
  }
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'native suite');
  // Exercise the former coarse writer itself, without fabricating any evidence or log.
  const oldProcess = fixtureDir('gdd-exit-only-controller-');
  t.after(() => rmSync(oldProcess, { recursive: true, force: true }));
  cpSync(processRoot, oldProcess, { recursive: true });
  const oldRuns = join(oldProcess, 'lib/testruns.mjs');
  // Every patch must land: a renamed line would otherwise leave today's writer running under the old name.
  writeFileSync(oldRuns, [
    ["const nativePlan = entry.native_suite && entry.results === 'exit' ? nativeVitestPlan(workspace, entry.command) : null;", 'const nativePlan = null;'],
    ['const snapshot = goal || (narrowable && !dirty) ? goalTestInputs(workspace, ownedGoalLock) : null;', 'const snapshot = null;'],
    ['...(goal || narrowable ? { inputs: (goal || !dirty) && stable ? snapshot : null } : {})', '...{}'],
    // The former writer stored the record as plain, pretty-printed JSON.
    ['const stored = storedRunText(record);\n      writeTextAtomic(paths.testRun(workspace, id), stored.text);', 'const stored = { plainBecause: null };\n      writeJsonAtomic(paths.testRun(workspace, id), record);'],
  ].reduce((text, [from, to]) => { assert.ok(text.includes(from), 'former writer patch no longer applies: ' + from); return text.replace(from, to); }, readFileSync(oldRuns, 'utf8')));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, [join(oldProcess, 'gdd.mjs'), '--workspace', workspace, 'test', 'run', '--goal', goal, '--mode', 'coarse'], { env, encoding: 'utf8' });
  const failed = JSON.parse(result.stdout);
  assert.equal(failed.passed, false, result.stdout);
  assert.equal(failed.groups[0].results, 'exit');
  assert.equal(failed.groups[0].invocations[0].native_observation, undefined);
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const unavailable = run(workspace, [...args, '--dry-run']).body;
  assert.equal(unavailable.code, 'test_legacy_recovery_unavailable');
  assert.match(unavailable.message, /git add -f/, 'the refusal says how to retain a record that is now ignored');
  // Run records are ignored now, so a repository that still keeps legacy ones commits them by force.
  execFileSync('git', ['-C', workspace, 'add', '-f', '.gdd/test-runs']);
  commit(workspace, 'retain authentic legacy run and log');
  const preview = run(workspace, [...args, '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  const selection = preview.body.groups[0].invocations[0].native_selection;
  assert.equal(selection.processes, 37);
  assert.equal(selection.tests.length, 10);
  assert.ok(selection.tests.every(item => item.outcome === 'fail'));
  assert.equal(selection.retained_summaries.length, 37);
  assert.equal(selection.retained_summaries[0].tests.passed, 1);
  assert.match(selection.legacy_recovery.basis, /no historical environment/);
  const eventsPath = join(workspace, '.gdd/goals', goal, 'events.jsonl');
  const originalEvents = readFileSync(eventsPath, 'utf8');
  writeFileSync(eventsPath, originalEvents.replace(/"run_fingerprint":"[a-f0-9]+"/, '"run_fingerprint":"' + '0'.repeat(64) + '"'));
  assert.equal(run(workspace, [...args, '--dry-run']).body.code, 'test_legacy_recovery_unavailable');
  writeFileSync(eventsPath, originalEvents);
  const logPath = join(workspace, failed.log);
  const originalLog = readFileSync(logPath, 'utf8');
  writeFileSync(logPath, originalLog + '\n FAIL  case.test.mjs > forged\n');
  assert.equal(run(workspace, [...args, '--dry-run']).body.code, 'test_legacy_recovery_unavailable');
  writeFileSync(logPath, originalLog);
  write(workspace, 'shared.config', 'changed'); commit(workspace, 'shared configuration changed');
  assert.equal(run(workspace, [...args, '--dry-run']).body.code, 'test_legacy_recovery_unavailable');
  rmSync(join(workspace, 'shared.config')); commit(workspace, 'restore product identity');
  const combined = run(workspace, args);
  assert.equal(combined.body.passed, true, JSON.stringify(combined.body));
  const invocation = combined.body.groups[0].invocations[0];
  assert.equal(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').length, 10);
  assert.ok(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').every(item => item.name.startsWith('bad [literal]')));
  assert.equal(invocation.rerun_of.run_id, failed.id);
  assert.equal(invocation.native_observation.legacy.summaries.reduce((sum, item) => sum + item.tests.failed, 0), 10);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Fixture criterion checked']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture independently checked']).status, 0);
  const close = () => run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json']);
  assert.equal(close().body.ok, true, JSON.stringify(close().body));
  writeFileSync(logPath, originalLog + '\ntampered');
  assert.equal(close().body.code, 'test_run_unreadable');
});

// verifies: B-a5f20cf6
test('real Vitest native retry executes exact tuples despite broad original selectors', { skip: !process.env.GDD_VITEST_CLI }, async (t) => {
  const { nativeVitestPlan, nativeVitestEnvironment, readNativeVitest, nativeComposite } = await import('../lib/native-vitest.mjs');
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-exact-tuples-');
  const args = ['run', 'a.test.mjs', 'b.test.mjs', '--project=browser*', '--maxWorkers=1', '--globals', '--environment=node', '--config=custom.config.mjs'];
  write(workspace, 'package.json', JSON.stringify({ type: 'module' }));
  write(workspace, 'custom.config.mjs', `export default { test: { projects: ['browser (chromium)', 'browser (webkit)'].map(name => ({ test: { name, include: ['**/*.test.mjs'], provide: { marker: name } } })) } };`);
  for (const file of ['a', 'b', 'nested/a']) write(workspace, `${file}.test.mjs`, `import { inject } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
import { existsSync, appendFileSync } from 'node:fs';
const project = inject('marker');
const retry = existsSync('retry');
for (const name of ['same [literal].* (name)', 'other + name?']) test(name, () => {
  const selected = (${JSON.stringify(file)} === 'a' && project === 'browser (chromium)' && name.startsWith('same')) || (${JSON.stringify(file)} === 'b' && project === 'browser (webkit)' && name.startsWith('other'));
  appendFileSync('executed', JSON.stringify([project, ${JSON.stringify(file)}, name]) + '\\n');
  if (typeof document !== 'undefined' || typeof test !== 'function' || selected !== retry) throw Error('wrong identity or lost environment');
});`);
  const command = expandCommand('node {files}', { files: [cli], titles: [] }) + ' ' + args.map(arg => expandCommand('{files}', { files: [arg], titles: [] })).join(' ');
  const plan = nativeVitestPlan(workspace, command);
  assert.ok(plan);
  const execute = (selected, parent, directory) => {
    const scratch = join(workspace, directory);
    mkdirSync(scratch);
    const env = { ...nativeVitestEnvironment(scratch, plan, selected, parent), GDD_NATIVE_WORKSPACE: workspace };
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: workspace, env, encoding: 'utf8', timeout: 60000 });
    return { result, observation: readNativeVitest(workspace, scratch, plan, selected, parent?.native_observation) };
  };
  const initial = execute(null, null, 'initial');
  assert.equal(initial.result.status, 1, initial.result.stdout + initial.result.stderr);
  assert.equal(initial.observation.complete, true);
  assert.equal(initial.observation.tests.length, 12);
  const selected = initial.observation.tests.filter(item => item.outcome === 'fail').map(item => item.id);
  assert.equal(selected.length, 2);
  write(workspace, 'retry', 'yes');
  write(workspace, 'executed', '');
  const fresh = execute(selected, { native_observation: initial.observation }, 'fresh');
  assert.equal(fresh.result.status, 0, fresh.result.stdout + fresh.result.stderr);
  const executed = readFileSync(join(workspace, 'executed'), 'utf8').trim().split('\n').map(item => JSON.parse(item));
  assert.deepEqual(executed.sort(), [['browser (chromium)', 'a', 'same [literal].* (name)'], ['browser (webkit)', 'b', 'other + name?']].sort());
  assert.equal(fresh.observation.complete, true);
  assert.equal(nativeComposite(initial.observation, fresh.observation, selected)?.tests.filter(item => item.outcome === 'pass').length, 12);
  write(workspace, 'executed', '');
  const chromiumOnly = selected.filter(id => initial.observation.tests.find(item => item.id === id).project === 'browser (chromium)');
  const narrowed = execute(chromiumOnly, { native_observation: initial.observation }, 'chromium');
  assert.equal(narrowed.result.status, 0, narrowed.result.stdout + narrowed.result.stderr);
  assert.deepEqual(readFileSync(join(workspace, 'executed'), 'utf8').trim().split('\n').map(item => JSON.parse(item)), [['browser (chromium)', 'a', 'same [literal].* (name)']]);
  assert.deepEqual(narrowed.observation.tests.filter(item => item.outcome === 'pass').map(item => item.id), chromiumOnly);
  write(workspace, 'executed', '');
  args.push('--unrecognized-selector=anything');
  plan[0].args.push('--unrecognized-selector=anything');
  const refused = execute(selected, { native_observation: initial.observation }, 'unknown');
  assert.notEqual(refused.result.status, 0);
  assert.match(refused.result.stderr, /Unknown option/);
  assert.equal(refused.observation.complete, false);
  assert.equal(readFileSync(join(workspace, 'executed'), 'utf8'), '');
});

// verifies: B-a5f20cf6, B-d4e38aa0, B-b926a28c
test('invalid native observations retain authenticated failed records and verbatim rejection provenance', async (t) => {
  const { nativeObservationProblem } = await import('../lib/native-vitest.mjs');
  const workspace = initRepo(t, 'gdd-native-rejected-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'rejected native identities', '--outcome', 'invalid reports remain failed evidence', '--success', 'honest history', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'case.test.mjs', 'export const registered = true;\n');
  write(workspace, 'runner/package.json', JSON.stringify({ type: 'module', version: '4.1.11' }));
  write(workspace, 'runner/vitest.mjs', `import { writeFileSync } from 'node:fs';
const item = { file: process.cwd() + '/case.test.mjs', project: 'browser', name: 'same name', isolated: true, outcome: 'pass' };
const variant = process.env.GDD_NATIVE_CASE;
let report = { leaf: process.env.GDD_NATIVE_VITEST_LEAF, complete: true, tests: [item] };
if (variant === 'duplicate-skip') report.tests.push({ ...item, outcome: 'skip' });
if (variant === 'incomplete') report.complete = false;
if (variant === 'unknown-outcome') item.outcome = 'unrecognized';
if (variant === 'outside') item.file = '/outside/case.test.mjs';
if (variant === 'malformed-identity') item.file = null;
if (variant === 'missing-name') delete item.name;
if (variant === 'wrong-leaf') report.leaf = 'unrecognized';
const raw = variant === 'malformed-json' ? '{broken' : JSON.stringify(report);
if (variant !== 'missing') writeFileSync(process.env.GDD_NATIVE_VITEST_REPORT, raw);
console.log('RAW_NATIVE_REPORT:' + raw);
`);
  const command = expandCommand('node {files} run', { files: [join(workspace, 'runner/vitest.mjs')], titles: [] });
  assert.equal(configure(workspace, ['--pattern', 'case.test.mjs', '--coarse-command', command, '--results', 'exit']).status, 0);
  commit(workspace, 'native report fixture');
  for (const variant of ['duplicate-skip', 'incomplete', 'unknown-outcome', 'outside', 'malformed-identity', 'missing-name', 'wrong-leaf', 'malformed-json', 'missing']) {
    const result = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], { GDD_NATIVE_CASE: variant });
    assert.equal(result.body.ok, true, JSON.stringify(result.body));
    assert.equal(result.body.passed, false, variant);
    const invocation = result.body.groups[0].invocations[0];
    assert.equal(invocation.completion, 'incomplete');
    assert.equal(invocation.verdict, 'fail');
    assert.deepEqual(invocation.native_observation.tests, []);
    const [rejected] = invocation.native_observation.rejected_reports;
    assert.ok(rejected.reason, variant);
    const log = readFileSync(join(workspace, result.body.path.replace(/\.json$/, '.log')), 'utf8');
    assert.equal(rejected.raw, variant === 'missing' ? null : log.split('RAW_NATIVE_REPORT:')[1].split('\n')[0]);
    assert.equal(readTestRun(workspace, processRoot, result.body.id).status, 'available', variant);
    const tampered = structuredClone(invocation.native_observation);
    tampered.complete = true;
    assert.match(nativeObservationProblem(tampered), /rejected native report/);
  }
});

// verifies: B-a5f20cf6, B-b926a28c
test('a native process that repeats an executed title is observed once, failed when any instance failed', (t) => {
  const workspace = initRepo(t, 'gdd-native-repeated-title-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'repeated native titles', '--outcome', 'a repeated title keeps the process observed', '--success', 'honest history', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'case.test.mjs', 'export const registered = true;\n');
  write(workspace, 'runner/package.json', JSON.stringify({ type: 'module', version: '4.1.11' }));
  write(workspace, 'runner/vitest.mjs', `import { writeFileSync } from 'node:fs';
const entry = (name, outcome) => ({ file: process.cwd() + '/case.test.mjs', project: 'node', name, isolated: true, outcome });
const variant = process.env.GDD_NATIVE_CASE;
const tests = [entry('unique', 'pass'), entry('same name', 'pass'), entry('same name', variant === 'repeat-fail' ? 'fail' : 'pass')];
if (variant === 'repeat-fail-first') tests[1].outcome = 'fail';
if (variant === 'repeat-three') tests.push(entry('same name', 'fail'));
writeFileSync(process.env.GDD_NATIVE_VITEST_REPORT, JSON.stringify({ leaf: process.env.GDD_NATIVE_VITEST_LEAF, complete: true, tests }));
process.exit(variant === 'repeat-pass' ? 0 : 1);
`);
  const command = expandCommand('node {files} run', { files: [join(workspace, 'runner/vitest.mjs')], titles: [] });
  assert.equal(configure(workspace, ['--pattern', 'case.test.mjs', '--coarse-command', command, '--results', 'exit']).status, 0);
  commit(workspace, 'native report fixture');
  for (const [variant, outcome] of [['repeat-pass', 'pass'], ['repeat-fail', 'fail'], ['repeat-fail-first', 'fail'], ['repeat-three', 'fail']]) {
    const result = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], { GDD_NATIVE_CASE: variant });
    assert.equal(result.body.ok, true, JSON.stringify(result.body));
    assert.equal(result.body.passed, variant === 'repeat-pass', variant);
    const invocation = result.body.groups[0].invocations[0];
    assert.equal(invocation.native_observation.rejected_reports, undefined, variant);
    assert.equal(invocation.native_observation.complete, true, variant);
    assert.deepEqual(invocation.native_observation.tests.map(item => [item.name, item.outcome]), [['unique', 'pass'], ['same name', outcome]], variant);
    assert.equal(readTestRun(workspace, processRoot, result.body.id).status, 'available', variant);
  }
});

// verifies: B-a5f20cf6
test('real browser Vitest retry executes exact project file literal-name tuples', { skip: !process.env.GDD_VITEST_BROWSER_CLI }, async (t) => {
  const { nativeVitestPlan, nativeVitestEnvironment, readNativeVitest, nativeComposite } = await import('../lib/native-vitest.mjs');
  const cli = realpathSync(process.env.GDD_VITEST_BROWSER_CLI);
  const workspace = initRepo(t, 'gdd-real-browser-tuples-');
  // These are actual browser projects, both using Chromium with its security
  // sandbox explicitly enabled. Project labels alone are not browser coverage.
  const provider = join(cli, '..', '..', '@vitest/browser-playwright/dist/index.js');
  const vitest = join(cli, '..', 'dist/index.js');
  write(workspace, 'package.json', JSON.stringify({ type: 'module' }));
  symlinkSync(realpathSync(join(cli, '..', '..')), join(workspace, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const config = retry => `import { playwright } from ${JSON.stringify(provider)};
export default { test: { projects: ['browser alpha', 'browser beta'].map(name => ({ test: {
  name: 'parent ' + name, include: ['**/*.test.mjs'], provide: { marker: name, retry: ${retry} },
  browser: { enabled: true, headless: true, provider: playwright({ launchOptions: { chromiumSandbox: true } }), instances: [{ browser: 'chromium', name }] }
} })) } };`;
  write(workspace, 'vitest.config.mjs', config(false));
  for (const file of ['a', 'b']) write(workspace, `${file}.test.mjs`, `import { test, inject, expect } from ${JSON.stringify(vitest)};
const project = inject('marker');
for (const name of ['same [literal].* (name)', 'other + name?']) test(name, () => {
  expect(typeof document).toBe('object');
  const selected = (${JSON.stringify(file)} === 'a' && project === 'browser alpha' && name.startsWith('same')) || (${JSON.stringify(file)} === 'b' && project === 'browser beta' && name.startsWith('other'));
  expect(selected).toBe(inject('retry'));
});`);
  const args = ['run', 'a.test.mjs', 'b.test.mjs', '--project=browser*', '--maxWorkers=1'];
  const command = expandCommand('node {files}', { files: [cli], titles: [] }) + ' ' + args.map(arg => expandCommand('{files}', { files: [arg], titles: [] })).join(' ');
  const plan = nativeVitestPlan(workspace, command);
  assert.ok(plan);
  const execute = (selected, parent, directory) => {
    const scratch = join(workspace, directory);
    mkdirSync(scratch);
    const env = { ...nativeVitestEnvironment(scratch, plan, selected, parent), GDD_NATIVE_WORKSPACE: workspace };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_TEST_WORKER_ID;
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: workspace, env, encoding: 'utf8', timeout: 120000 });
    return { result, observation: readNativeVitest(workspace, scratch, plan, selected, parent?.native_observation) };
  };
  const initial = execute(null, null, 'initial');
  assert.equal(initial.result.status, 1, initial.result.stdout + initial.result.stderr);
  assert.equal(initial.observation.complete, true, JSON.stringify(initial.observation) + initial.result.stdout + initial.result.stderr);
  assert.equal(initial.observation.tests.length, 8);
  const selected = initial.observation.tests.filter(item => item.outcome === 'fail').map(item => item.id);
  assert.equal(selected.length, 2);
  write(workspace, 'vitest.config.mjs', config(true));
  const fresh = execute(selected, { native_observation: initial.observation }, 'fresh');
  assert.equal(fresh.result.status, 0, fresh.result.stdout + fresh.result.stderr);
  assert.equal(fresh.observation.complete, true, JSON.stringify(fresh.observation));
  assert.deepEqual(fresh.observation.tests.filter(item => item.outcome === 'pass').map(item => item.id).sort(), [...selected].sort());
  assert.equal(fresh.observation.tests.filter(item => item.outcome === 'skip').length, 2);
  assert.equal(nativeComposite(initial.observation, fresh.observation, selected)?.tests.filter(item => item.outcome === 'pass').length, 8);
  const narrowed = execute([selected[0]], { native_observation: initial.observation }, 'narrowed');
  assert.equal(narrowed.result.status, 0, narrowed.result.stdout + narrowed.result.stderr);
  assert.deepEqual(narrowed.observation.tests.filter(item => item.outcome === 'pass').map(item => item.id), [selected[0]]);
  // A changed file replaces its current inventory in both real browser projects;
  // unchanged b must not execute, and intentional duplicate skips remain visible.
  const { fingerprint } = await import('../lib/core.mjs');
  const complete = nativeComposite(initial.observation, fresh.observation, selected);
  const scopes = [...new Map(complete.tests.filter(item => item.file === 'a.test.mjs').map(item => {
    const scope = { leaf: item.leaf, file: item.file, project: item.project };
    return [fingerprint(scope), scope];
  })).keys()];
  assert.equal(scopes.length, 2);
  write(workspace, 'a.test.mjs', `import { test, expect } from ${JSON.stringify(vitest)};
test('renamed [browser].* case', () => expect(typeof document).toBe('object'));
test('new browser regression', () => expect(document.createElement('div').tagName).toBe('DIV'));
test.skip.each([1, 2])('duplicate skipped sibling', () => {});
test.todo('intentional pending browser case');`);
  const refreshed = execute(scopes, { native_observation: complete }, 'refreshed');
  assert.equal(refreshed.result.status, 0, refreshed.result.stdout + refreshed.result.stderr);
  assert.equal(refreshed.observation.complete, true, JSON.stringify(refreshed.observation));
  assert.equal(refreshed.observation.full_files.length, 2);
  assert.equal(refreshed.observation.tests.length, 10);
  assert.ok(refreshed.observation.tests.every(item => item.file === 'a.test.mjs'));
  assert.equal(refreshed.observation.tests.filter(item => item.outcome === 'pass').length, 4);
  const refreshedComposite = nativeComposite(complete, refreshed.observation, scopes);
  assert.ok(refreshedComposite);
  assert.equal(refreshedComposite.tests.filter(item => item.outcome === 'pass').length, 8);
  assert.equal(refreshedComposite.tests.length, 14);
});

// verifies: B-a5f20cf6, B-b926a28c
test('real Vitest repeated executed names merge into one observation while mixed names retain failed evidence', { skip: !process.env.GDD_VITEST_CLI }, (t) => {
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-real-duplicates-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'ambiguous native names', '--outcome', 'ambiguous observations remain failed', '--success', 'honest history', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'package.json', JSON.stringify({ type: 'module' }));
  const command = expandCommand('node {files} run --maxWorkers=1', { files: [cli], titles: [] });
  assert.equal(configure(workspace, ['--pattern', 'case.test.mjs', '--coarse-command', command, '--results', 'exit']).status, 0);
  const variants = {
    mixed: "test('duplicate parameterized name', () => {}); test.skip('duplicate parameterized name', () => {});",
    todo: "test.todo('duplicate parameterized name'); test.todo('duplicate parameterized name');",
    'skip-todo': "test.skip('duplicate parameterized name', () => {}); test.todo('duplicate parameterized name');",
    'todo-skip': "test.todo('duplicate parameterized name'); test.skip('duplicate parameterized name', () => {});",
  };
  for (const mode of ['each', 'skip.each', ...Object.keys(variants)]) {
    write(workspace, 'case.test.mjs', `import { test } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
test('unique', () => {});
${variants[mode] ?? `test.${mode}([1, 2])('duplicate parameterized name', () => {});`}\n`);
    commit(workspace, mode);
    const result = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse']);
    assert.equal(result.body.ok, true, JSON.stringify(result.body));
    assert.equal(result.body.passed, mode !== 'mixed');
    const invocation = result.body.groups[0].invocations[0];
    assert.equal(invocation.exit_code, 0);
    if (mode !== 'mixed') {
      const outcomes = mode === 'each' ? ['pass'] : mode === 'skip.each' ? ['skip', 'skip'] : mode === 'todo' ? ['todo', 'todo'] : mode.split('-');
      assert.deepEqual(invocation.native_observation.tests.filter(item => item.name === 'duplicate parameterized name').map(item => item.outcome), outcomes);
      assert.equal(invocation.native_observation.tests.filter(item => item.outcome === 'pass').length, mode === 'each' ? 2 : 1);
      assert.equal(readTestRun(workspace, processRoot, result.body.id).status, 'available');
      continue;
    }
    assert.equal(invocation.verdict, 'fail');
    const [rejected] = invocation.native_observation.rejected_reports;
    assert.equal(rejected.reason, 'invalid native test identity');
    const raw = JSON.parse(rejected.raw);
    assert.equal(raw.tests.filter(item => item.name === 'duplicate parameterized name').length, 2);
    assert.equal(raw.tests.filter(item => item.outcome === 'pass').length, 2);
    assert.equal(readTestRun(workspace, processRoot, result.body.id).status, 'available');
  }
});

for (const failedName of ['bad', '']) {
// verifies: B-a5f20cf6, B-b926a28c
test(`real Vitest incomplete retry retains valid process passes through authenticated ancestry ${JSON.stringify(failedName)}`, { skip: !process.env.GDD_VITEST_CLI }, async t => {
  const workspace = initRepo(t, 'gdd-native-partial-retry-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'partial retries', '--outcome', 'verified passes survive rejected siblings', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  write(workspace, 'package.json', JSON.stringify({ type: 'module', workspaces: ['packages/*'], scripts: { test: 'npm run test --workspaces' } }));
  for (const name of ['editor', 'quote']) {
    write(workspace, `packages/${name}/package.json`, JSON.stringify({ name, type: 'module', scripts: { test: expandCommand('node {files} run --maxWorkers=1', { files: [cli], titles: [] }) } }));
    write(workspace, `packages/${name}/vitest.config.mjs`, `import { readdirSync, unlinkSync, existsSync } from 'node:fs';
const count = readdirSync('../../.gdd/test-runs').filter(p => p.endsWith('.json')).length;
process.on('exit', () => { const path = process.env.GDD_NATIVE_VITEST_REPORT; if (${name === 'quote'} && count === 1 && path && existsSync(path)) unlinkSync(path); });
export default {};\n`);
    write(workspace, `packages/${name}/case.test.mjs`, `import { test, expect } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
import { readdirSync } from 'node:fs';
const count = readdirSync('../../.gdd/test-runs').filter(p => p.endsWith('.json')).length;
test(${JSON.stringify(failedName)}, () => { expect(count).toBeGreaterThan(0); ${name === 'editor' ? 'expect(count).toBe(1);' : ''} });
test('good never reruns', () => expect(count).toBe(0));
test.skip.each([1,2])('duplicate skipped sibling', () => {});\n`);
  }
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'native suite');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const baseline = run(workspace, args);
  assert.equal(baseline.body.passed, false);
  const baselineBytes = readFileSync(join(workspace, baseline.body.path), 'utf8');
  const partial = run(workspace, args);
  assert.equal(partial.body.passed, false);
  const partialInvocation = partial.body.groups[0].invocations[0];
  assert.equal(partialInvocation.native_fresh.tests.filter(item => item.outcome === 'pass').length, 1);
  assert.equal(partialInvocation.native_fresh.rejected_reports.length, 1);
  const partialBytes = readFileSync(join(workspace, partial.body.path), 'utf8');
  for (const flags of [[], ['--rerun-failed']]) {
    const preview = run(workspace, [...args, ...flags, '--dry-run']);
    const selected = preview.body.groups[0].invocations[0].native_selection.tests;
    assert.equal(selected?.length, 1, JSON.stringify(preview.body));
    assert.match(selected[0].file, /quote/);
  }
  const restored = run(workspace, args);
  assert.equal(restored.body.passed, true, JSON.stringify(restored.body));
  const invocation = restored.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of.run_id, partial.body.id);
  assert.equal(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').length, 1);
  assert.match(invocation.native_fresh.tests.find(item => item.outcome === 'pass').file, /quote/);
  assert.equal(invocation.native_observation.tests.filter(item => item.outcome === 'pass').length, 4);
  assert.equal(readFileSync(join(workspace, baseline.body.path), 'utf8'), baselineBytes);
  assert.equal(readFileSync(join(workspace, partial.body.path), 'utf8'), partialBytes);
  const { authenticatedGoalRun } = await import('../lib/testruns.mjs');
  const goalPath = join(workspace, '.gdd/goals', goal);
  const graph = JSON.parse(readFileSync(join(goalPath, 'graph.json'), 'utf8'));
  const events = readFileSync(join(goalPath, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const evidence = graph.nodes.find(node => node.attributes?.run_id === restored.body.id);
  const authenticate = () => authenticatedGoalRun({ workspace, processRoot }, { goalId: goal, graph, events }, evidence);
  assert.ok(authenticate(), 'passing retry authenticates its entire failed ancestry');
  writeFileSync(join(workspace, partial.body.path), JSON.stringify({ ...JSON.parse(partialBytes), duration_ms: 123456789 }));
  assert.equal(authenticate(), null, 'tampered failed parent cannot supply passes');
  writeFileSync(join(workspace, partial.body.path), partialBytes);
  assert.ok(authenticate());
});

}

// verifies: B-a5f20cf6, B-b926a28c
test('retained Markado failed retry authenticates and preserves nine fresh passes with one pending identity', { skip: !process.env.GDD_MARKADO_FAILED_RETRY }, async () => {
  const { authenticatedGoalRun } = await import('../lib/testruns.mjs');
  const { recoverLegacyVitest } = await import('../lib/legacy-vitest.mjs');
  const { nativeRetryBasis } = await import('../lib/native-vitest.mjs');
  const workspace = process.env.GDD_MARKADO_FAILED_RETRY;
  const id = 'RUN-20261017T024520Z-5c38b294';
  const path = join(workspace, '.gdd/test-runs', id + '.json');
  const bytes = readFileSync(path, 'utf8');
  const record = JSON.parse(bytes);
  const goalPath = join(workspace, '.gdd/goals', record.goal);
  const graph = JSON.parse(readFileSync(join(goalPath, 'graph.json'), 'utf8'));
  const events = readFileSync(join(goalPath, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const evidence = graph.nodes.find(node => node.attributes?.run_id === id);
  assert.ok(authenticatedGoalRun({ workspace, processRoot }, { goalId: record.goal, graph, events }, evidence));
  const invocation = record.groups[0].invocations[0];
  assert.equal(invocation.verdict, 'fail');
  const parent = readTestRun(workspace, processRoot, invocation.rerun_of.run_id).record;
  const recovered = recoverLegacyVitest(workspace, parent, record.inputs, path => path.startsWith('.gdd/'));
  const basis = nativeRetryBasis(recovered.invocation.native_observation, invocation.native_fresh, invocation.native_selected);
  assert.equal(basis.tests.filter(item => item.outcome === 'pass').length, 9);
  assert.equal(basis.tests.filter(item => item.outcome === 'fail').length, 1);
  assert.match(basis.tests.find(item => item.outcome === 'fail').file, /quote/);
  assert.equal(basis.legacy.summaries.reduce((sum, item) => sum + item.tests.passed, 0), 80105);
  assert.equal(readFileSync(path, 'utf8'), bytes);
});

// verifies: B-a5f20cf6, B-b926a28c
test('real Vitest retry reruns every instance of a failed repeated title and keeps the other passes', { skip: !process.env.GDD_VITEST_CLI }, async t => {
  const { nativeVitestPlan, nativeVitestEnvironment, readNativeVitest, nativeComposite } = await import('../lib/native-vitest.mjs');
  const workspace = initRepo(t, 'gdd-native-repeated-retry-');
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  write(workspace, 'package.json', JSON.stringify({ type: 'module' }));
  write(workspace, 'case.test.mjs', `import { test, expect } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
test('stable', () => {});
test.each([1, 2])('repeated title', n => { expect(process.env.GDD_FIX === '1' || n === 1).toBe(true); });\n`);
  const command = expandCommand('node {files} run --maxWorkers=1', { files: [cli], titles: [] });
  const plan = nativeVitestPlan(workspace, command);
  const execute = (selected, parent, extra) => {
    const scratch = fixtureDir('gdd-repeated-retry-report-');
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const env = { ...nativeVitestEnvironment(scratch, plan, selected, parent), GDD_NATIVE_WORKSPACE: workspace, ...extra };
    delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
    const sh = testShell(command);
    const result = spawnSync(sh.file, sh.args, { cwd: workspace, env, encoding: 'utf8' });
    return { result, observation: readNativeVitest(workspace, scratch, plan, selected, parent?.native_observation) };
  };
  const first = execute(null, null, {});
  assert.equal(first.result.status, 1, 'one instance of the repeated title fails');
  assert.equal(first.observation.complete, true, JSON.stringify(first.observation));
  assert.deepEqual(first.observation.tests.map(item => [item.name, item.outcome]), [['stable', 'pass'], ['repeated title', 'fail']]);
  const failed = first.observation.tests.find(item => item.outcome === 'fail');
  const retry = execute([failed.id], { native_observation: first.observation }, { GDD_FIX: '1' });
  assert.equal(retry.result.status, 0, retry.result.stdout + retry.result.stderr);
  assert.equal(retry.observation.complete, true, JSON.stringify(retry.observation));
  assert.deepEqual(retry.observation.tests.filter(item => item.name === 'repeated title').map(item => item.outcome), ['pass'], 'both instances rerun and report as one title');
  assert.equal(retry.observation.tests.find(item => item.name === 'stable').outcome, 'skip', 'the title that was not selected is filtered, not inferred');
  const combined = nativeComposite(first.observation, retry.observation, [failed.id]);
  assert.deepEqual(combined.tests.map(item => [item.name, item.outcome]), [['stable', 'pass'], ['repeated title', 'pass']]);
});

// verifies: B-a5f20cf6, B-b926a28c
test('real Vitest filtered duplicate siblings stay skipped in a legacy exact retry', { skip: !process.env.GDD_VITEST_CLI }, async t => {
  const { nativeVitestPlan, nativeVitestEnvironment, readNativeVitest, nativeComposite } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const workspace = initRepo(t, 'gdd-native-filtered-duplicates-');
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  write(workspace, 'package.json', JSON.stringify({ type: 'module' }));
  write(workspace, 'case.test.mjs', `import { test } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
test('selected [literal]', () => {});
test.each([1, 2])('duplicate sibling', () => { throw Error('filtered sibling must not execute'); });\n`);
  const command = expandCommand('node {files} run --maxWorkers=1', { files: [cli], titles: [] });
  const plan = nativeVitestPlan(workspace, command);
  const identity = { leaf: plan[0].id, file: 'case.test.mjs', project: '', name: 'selected [literal]' };
  const item = { ...identity, id: fingerprint(identity), isolated: true, outcome: 'fail' };
  const parent = { native_observation: { plan, complete: true, tests: [item], legacy: {} } };
  const scratch = fixtureDir('gdd-filtered-skips-report-');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const env = { ...nativeVitestEnvironment(scratch, plan, [item.id], parent), GDD_NATIVE_WORKSPACE: workspace };
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const sh = testShell(command);
  const result = spawnSync(sh.file, sh.args, { cwd: workspace, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const fresh = readNativeVitest(workspace, scratch, plan, [item.id], parent.native_observation);
  assert.equal(fresh.complete, true, JSON.stringify(fresh));
  assert.equal(fresh.tests.filter(test => test.outcome === 'skip').length, 2);
  assert.equal(fresh.tests.filter(test => test.outcome === 'pass').length, 1);
  const combined = nativeComposite(parent.native_observation, fresh, [item.id]);
  assert.equal(combined.tests.length, 1, 'filtered skips never become inferred passes');
  assert.equal(combined.tests[0].outcome, 'pass');
});

for (const change of ['add', 'rename', 'remove', 'skips', 'activate', 'new failure', 'empty', 'partial', 'only skipped', 'only empty skipped suite', 'only empty todo suite', 'empty skipped suite', 'empty todo suite', 'empty skipped project', 'empty todo project']) {
// verifies: B-a5f20cf6, B-b926a28c
test(`real Vitest changed-file inventory: ${change}`, { skip: !process.env.GDD_VITEST_CLI }, t => {
  const workspace = initRepo(t, 'gdd-native-current-file-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Current native inventory fixture fails.', '--defect', 'Fixture failure']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'current native inventory', '--outcome', 'edited files establish current tests', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Native inventory test gate fixture']).body.goal_id;
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect']).status, 0);
  if (change === 'partial') write(workspace, 'vitest.config.mjs', "import { readdirSync, existsSync, unlinkSync } from 'node:fs';\nconst count = readdirSync('.gdd/test-runs').filter(p => p.endsWith('.json')).length;\nprocess.on('exit', () => { const path = process.env.GDD_NATIVE_VITEST_REPORT; if (count === 1 && path && existsSync(path)) unlinkSync(path); });\nexport default {};\n");
  const script = expandCommand('node {files}', { files: [process.env.GDD_VITEST_CLI], titles: [] }) + ' run --globals --maxWorkers=1';
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: script } }));
  const skips = "test.skip('intentional', () => {}); test.todo('planned'); test.skip.each([1,2])('duplicate', () => {}); test.todo('duplicate todo'); test.todo('duplicate todo'); test.skip('skip todo', () => {}); test.todo('skip todo'); test.todo('todo skip'); test.skip('todo skip', () => {});\n";
  write(workspace, 'bad.test.mjs', "test('bad', () => { throw Error('fixture'); }); test('old pass', () => {});\n" + skips);
  write(workspace, 'good.test.mjs', "test('unaffected must not rerun', () => { expect(process.env.GDD_NATIVE_VITEST_FULL_FILE).toBeUndefined(); });\n");
  const emptySuite = change.startsWith('empty ');
  const emptyProject = change.endsWith(' project');
  if (emptyProject) write(workspace, 'vitest.config.mjs', "export default { test: { projects: ['active', 'empty'].map(name => ({ test: { name, include: ['**/*.test.mjs'], env: { FIXTURE_PROJECT: name } } })) } };\n");
  if (emptySuite) write(workspace, 'empty.test.mjs', `${emptyProject ? "if (process.env.FIXTURE_PROJECT === 'active') test('active project', () => {}); else " : ''}describe.${change.includes('todo') ? 'todo' : 'skip'}('empty', () => {});\n`);
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'native suite');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const failed = run(workspace, args);
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  const original = readFileSync(join(workspace, failed.body.path), 'utf8');
  let source = "test('bad', () => {}); test('old pass', () => {});\n" + skips;
  if (change === 'add') source += "test('new registration', () => {});\n";
  if (change === 'rename') source = source.replace("test('bad'", "test('renamed'");
  if (change === 'remove') source = source.replace("test('bad', () => {});", '');
  if (change === 'activate') source = source.replace("test.skip('intentional'", "test('intentional'");
  if (change === 'new failure') source += "test('new failure', () => { throw Error('new regression'); });\n";
  if (change === 'only skipped') source = skips;
  if (change.startsWith('only empty')) source = `describe.${change.includes('todo') ? 'todo' : 'skip'}('empty', () => {});\n`;
  if (change === 'empty') source = '// all registrations removed\n';
  write(workspace, 'bad.test.mjs', source);
  if (emptySuite) write(workspace, 'empty.test.mjs', `${emptyProject ? "if (process.env.FIXTURE_PROJECT === 'active') test('active project', () => {}); else " : ''}test('new failure in formerly empty file', () => { throw Error('must execute'); });\n`);
  commit(workspace, 'edit inventory');
  const preview = run(workspace, [...args, '--rerun-failed', '--dry-run']);
  const selected = preview.body.groups[0].invocations[0].native_selection.tests;
  assert.equal(selected.length, emptyProject ? 4 : emptySuite ? 2 : 1, JSON.stringify(preview.body));
  assert.equal(selected[0].file, 'bad.test.mjs');
  assert.equal(selected[0].name, undefined);
  const result = run(workspace, args);
  assert.equal(result.body.passed, !emptySuite && !['new failure', 'empty', 'partial'].includes(change), JSON.stringify(result.body));
  const invocation = result.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of.run_id, failed.body.id);
  assert.equal(invocation.native_fresh.tests.some(item => item.file === 'good.test.mjs'), false);
  assert.equal(readFileSync(join(workspace, failed.body.path), 'utf8'), original);
  const goalPath = join(workspace, '.gdd/goals', goal);
  const graph = JSON.parse(readFileSync(join(goalPath, 'graph.json'), 'utf8'));
  const events = readFileSync(join(goalPath, 'events.jsonl'), 'utf8').trim().split('\n').map(text => JSON.parse(text));
  assert.ok(authenticatedGoalRun({ workspace, processRoot }, { goalId: goal, graph, events }, graph.nodes.find(node => node.attributes?.run_id === result.body.id)), 'current scope authenticates for closure');
  if (change === 'partial') {
    const preview = run(workspace, [...args, '--dry-run']);
    assert.equal(preview.body.groups[0].invocations[0].native_selection.tests[0].name, undefined, 'missing file report retains full-file recovery obligation');
    const restored = run(workspace, args);
    assert.equal(restored.body.passed, true, JSON.stringify(restored.body));
    assert.equal(restored.body.groups[0].invocations[0].native_fresh.tests.some(item => item.file === 'good.test.mjs'), false);
    return;
  }
  if (change === 'empty') return;
  assert.equal(invocation.native_fresh.full_files.length, emptyProject ? 4 : emptySuite ? 2 : 1);
  const current = invocation.native_observation.tests;
  if (change.startsWith('only empty')) {
    assert.equal(current.some(item => item.file === 'bad.test.mjs'), false);
    write(workspace, 'bad.test.mjs', "test('added after empty composite', () => { throw Error('must execute'); });\n");
    commit(workspace, 'activate empty composite scope');
    const retry = run(workspace, [...args, '--rerun-failed']);
    assert.equal(retry.body.passed, false, JSON.stringify(retry.body));
    assert.deepEqual(retry.body.groups[0].invocations[0].native_fresh.tests.map(item => item.name), ['added after empty composite']);
    return;
  }
  if (change === 'add') assert.equal(current.find(item => item.name === 'new registration').outcome, 'pass');
  if (change === 'rename') { assert.equal(current.some(item => item.name === 'bad'), false); assert.equal(current.find(item => item.name === 'renamed').outcome, 'pass'); }
  if (change === 'remove') assert.equal(current.some(item => item.name === 'bad'), false);
  if (change === 'activate') assert.equal(current.find(item => item.name === 'intentional').outcome, 'pass');
  assert.equal(current.filter(item => item.name === 'duplicate' && item.outcome === 'skip').length, emptyProject ? 4 : 2);
  assert.equal(current.find(item => item.name === 'planned').outcome, 'todo');
  if (emptySuite) {
    assert.equal(current.find(item => item.name === 'new failure in formerly empty file').outcome, 'fail');
    assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Fixture criterion checked']).status, 0);
    assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'fixture coder', '--certifier', 'fixture reviewer', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture independently checked']).status, 0);
    const close = run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json']);
    assert.equal(close.body.code, 'targeted_run_failed', JSON.stringify(close.body));
  }
  if (change === 'new failure' || emptySuite) {
    const retry = run(workspace, args);
    assert.equal(retry.body.passed, false, JSON.stringify(retry.body));
    assert.deepEqual(retry.body.groups[0].invocations[0].native_fresh.tests.filter(item => item.outcome === 'fail').map(item => item.name), [emptySuite ? 'new failure in formerly empty file' : 'new failure']);
  }
});
}

// verifies: B-a5f20cf6, B-b926a28c
test('native full-file replacement requires exact complete scopes and rejects ambiguous current inventories', async () => {
  const { nativeComposite } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const leaf = { cwd: '.', args: ['run'], cli: '/fixture/vitest.mjs' };
  leaf.id = fingerprint(leaf);
  const scope = { leaf: leaf.id, file: 'case.test.mjs', project: 'alpha' };
  const identity = { ...scope, name: 'old' };
  const old = { ...identity, id: fingerprint(identity), isolated: true, outcome: 'fail' };
  const next = { ...scope, name: 'new' };
  const current = { ...next, id: fingerprint(next), isolated: true, outcome: 'pass' };
  const parent = { plan: [leaf], complete: true, tests: [old] };
  const fresh = { plan: [leaf], complete: true, tests: [current], full_files: [scope] };
  assert.deepEqual(nativeComposite(parent, fresh, [fingerprint(scope)]).tests, [current]);
  for (const report of [
    { ...fresh, full_files: undefined }, { ...fresh, full_files: [scope, scope] },
    { ...fresh, full_files: [{ ...scope, project: 'other' }] }, { ...fresh, complete: false },
    { ...fresh, tests: [current, current] }, { ...fresh, tests: [current, { ...current, outcome: 'skip' }] },
    { ...fresh, tests: [{ ...current, outcome: 'mystery' }], full_files: [{ ...scope, file: '../escape' }] },
  ]) assert.equal(nativeComposite(parent, report, [fingerprint(scope)]), null);
});

// verifies: B-a5f20cf6, B-b926a28c
test('native empty project inventories survive exact-name composites and reject incomplete inventory claims', async t => {
  const { nativeSelection, nativeComposite, nativeObservationProblem } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const { testInputSnapshot } = await import('../lib/test-reruns.mjs');
  const workspace = initRepo(t, 'gdd-native-empty-inventory-');
  write(workspace, 'bad.test.mjs', "test('bad', () => {});\n");
  write(workspace, 'empty.test.mjs', "describe.skip('empty', () => {});\n");
  const leaf = { cwd: '.', cli: '/fixture/vitest.mjs', args: ['run'] };
  leaf.id = fingerprint(leaf);
  const bad = { leaf: leaf.id, file: 'bad.test.mjs', project: '' };
  const empty = { leaf: leaf.id, file: 'empty.test.mjs', project: 'empty' };
  const active = { ...empty, project: 'active' };
  const identity = { ...bad, name: 'bad' };
  const item = { ...identity, id: fingerprint(identity), isolated: true, outcome: 'fail' };
  const observation = { plan: [leaf], complete: true, tests: [item], full_files: [bad, empty, active], file_inventory_complete: true };
  const composite = nativeComposite(observation, { plan: [leaf], complete: true, tests: [{ ...item, outcome: 'pass' }] }, [item.id]);
  assert.deepEqual(composite.full_files, observation.full_files);
  assert.equal(composite.file_inventory_complete, true);
  const before = testInputSnapshot(workspace, () => false);
  write(workspace, 'empty.test.mjs', "test('new registration', () => {});\n");
  const inputs = testInputSnapshot(workspace, () => false);
  assert.deepEqual(nativeSelection(workspace, { inputs: before, native_observation: composite }, inputs, ['bad.test.mjs', 'empty.test.mjs']), [fingerprint(empty), fingerprint(active)]);
  assert.equal(nativeObservationProblem(observation), null);
  for (const full_files of [[], [empty], [{ ...bad, leaf: 'unknown' }]]) {
    assert.ok(nativeObservationProblem({ ...observation, full_files }));
  }
  assert.ok(nativeObservationProblem({ ...observation, file_inventory_complete: 'unknown' }));
});

// verifies: B-a5f20cf6, B-b926a28c
test('native duplicate outcome matrix accepts only nonexecuting observations', async () => {
  const { nativeObservationProblem, nativeComposite } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const leaf = { cwd: '.', args: ['run'], cli: '/fixture/vitest.mjs' };
  leaf.id = fingerprint(leaf);
  const scope = { leaf: leaf.id, file: 'case.test.mjs', project: '' };
  const identity = { ...scope, name: 'same name' };
  const item = { ...identity, id: fingerprint(identity), isolated: true, outcome: 'fail' };
  const parent = { plan: [leaf], complete: true, tests: [item] };
  for (const first of ['pass', 'fail', 'skip', 'todo']) {
    for (const second of ['pass', 'fail', 'skip', 'todo']) {
      const tests = [first, second].map(outcome => ({ ...item, outcome }));
      const fresh = { ...parent, tests, full_files: [scope] };
      const allowed = ['skip', 'todo'].includes(first) && ['skip', 'todo'].includes(second);
      assert.equal(nativeObservationProblem(fresh), allowed ? null : 'invalid native test identity', first + '/' + second);
      assert.deepEqual(nativeComposite(parent, fresh, [fingerprint(scope)])?.tests ?? null, allowed ? tests : null);
      assert.equal(nativeComposite(parent, { ...fresh, full_files: [] }, [item.id]), null, 'nonexecution never repairs a failed name');
      assert.equal(nativeObservationProblem({ ...fresh, tests: [...tests, { ...item, outcome: 'pass' }] }), 'invalid native test identity');
    }
  }
});

// verifies: B-a5f20cf6, B-b926a28c
test('native empty titles retain exact selection and partial ancestry without weakening report validation', async t => {
  const { readNativeVitest, nativeComposite, nativeRetryBasis, nativeSelectionEntries } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const workspace = initRepo(t, 'gdd-native-empty-title-report-');
  const leaf = { cwd: '.', args: ['run'], cli: '/fixture/vitest.mjs' };
  leaf.id = fingerprint(leaf);
  const identity = { leaf: leaf.id, file: 'case.test.mjs', project: '', name: '' };
  const item = { ...identity, id: fingerprint(identity), isolated: true, outcome: 'fail' };
  const parent = { plan: [leaf], complete: true, tests: [item] };
  assert.deepEqual(nativeSelectionEntries(parent, [item.id]), [item]);
  for (const outcome of ['pass', 'fail', 'skip', 'todo']) {
    const raw = { leaf: leaf.id, complete: true, tests: [{ file: join(realpathSync(workspace), identity.file), name: '', project: '', isolated: true, outcome }] };
    write(workspace, leaf.id + '.json', JSON.stringify(raw));
    const observed = readNativeVitest(workspace, workspace, [leaf]);
    assert.equal(observed.complete, true, JSON.stringify(observed));
    assert.equal(observed.tests[0].name, '');
    const composite = nativeComposite(parent, observed, [item.id]);
    assert.equal(composite?.tests[0].outcome ?? null, ['pass', 'fail'].includes(outcome) ? outcome : null);
    const basis = nativeRetryBasis(parent, observed, [item.id]);
    assert.equal(basis.pending_files, undefined, 'empty test identity is never a pending file');
    assert.equal(basis.tests[0].outcome, outcome === 'pass' ? 'pass' : 'fail');
    for (const name of [null, 0, false, {}, undefined]) {
      write(workspace, leaf.id + '.json', JSON.stringify({ ...raw, tests: [{ ...raw.tests[0], name }] }));
      assert.equal(readNativeVitest(workspace, workspace, [leaf]).complete, false);
    }
    // An executed and a non-executed instance of one empty title stay ambiguous; two executed instances are one observation.
    const mixed = { ...raw.tests[0], outcome: ['pass', 'fail'].includes(outcome) ? 'skip' : 'pass' };
    for (const tests of [[...raw.tests, mixed], [{ ...raw.tests[0], outcome: 'unknown' }]]) {
      write(workspace, leaf.id + '.json', JSON.stringify({ ...raw, tests }));
      assert.equal(readNativeVitest(workspace, workspace, [leaf]).complete, false);
    }
    if (['pass', 'fail'].includes(outcome)) {
      write(workspace, leaf.id + '.json', JSON.stringify({ ...raw, tests: [...raw.tests, { ...raw.tests[0], outcome: 'pass' }] }));
      const repeated = readNativeVitest(workspace, workspace, [leaf]);
      assert.equal(repeated.complete, true, JSON.stringify(repeated));
      assert.deepEqual(repeated.tests.map(entry => entry.outcome), [outcome], 'one observation, failed when either instance failed');
    }
  }
});

// verifies: B-a5f20cf6, B-b926a28c
test('real Vitest empty titles retry exactly and refresh affected inventories with skip and todo', { skip: !process.env.GDD_VITEST_CLI }, t => {
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-empty-title-real-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'empty titles', '--outcome', 'literal empty titles recover', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: expandCommand('node {files} run --globals --maxWorkers=1', { files: [cli], titles: [] }) } }));
  const imports = '';
  write(workspace, 'case.test.mjs', imports + `import { readdirSync } from 'node:fs';
const count = readdirSync('.gdd/test-runs').filter(p => p.endsWith('.json')).length;
test.each([''])('%s', () => expect(count).toBeGreaterThan(0));
test('nonempty sibling must not rerun', () => expect(count).toBe(0));\n`);
  write(workspace, 'skip.test.mjs', imports + "test.skip.each([''])('%s', () => {});\n");
  write(workspace, 'todo.test.mjs', imports + "test.todo('');\n");
  assert.equal(configure(workspace, ['--pattern', '*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'empty title suite');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const baseline = run(workspace, args);
  assert.equal(baseline.body.passed, false);
  assert.equal(baseline.body.groups[0].invocations[0].native_observation.complete, true);
  const preview = run(workspace, [...args, '--dry-run']);
  assert.deepEqual(preview.body.groups[0].invocations[0].native_selection.tests.map(item => item.name), ['']);
  const retry = run(workspace, args);
  assert.equal(retry.body.passed, true, JSON.stringify(retry.body));
  const invocation = retry.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of.run_id, baseline.body.id);
  assert.deepEqual(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').map(item => item.name), ['']);
  assert.equal(readTestRun(workspace, processRoot, retry.body.id).status, 'available');
  // Return to a failed parent, then change its file to demand complete inventory refresh.
  write(workspace, 'case.test.mjs', imports + "test.each([''])('%s', () => { throw Error('new failure'); });\n");
  commit(workspace, 'new failed empty title');
  assert.equal(run(workspace, args).body.passed, false);
  write(workspace, 'case.test.mjs', imports + "test.each([''])('%s', () => {});\ntest('new sibling', () => {});\n");
  commit(workspace, 'repair and add sibling');
  const refreshed = run(workspace, args);
  assert.equal(refreshed.body.passed, true, JSON.stringify(refreshed.body));
  assert.deepEqual(refreshed.body.groups[0].invocations[0].native_fresh.tests.map(item => item.name), ['', 'new sibling']);
  assert.equal(readTestRun(workspace, processRoot, refreshed.body.id).status, 'available');
});

for (const [options, exact] of [
  ['--sequence.shuffle', false],
  ['--sequence.shuffle=false', false],
  ['--sequence.shuffle.files --sequence.seed 7', false],
  ['--sequence.hooks=list', false],
  ['--maxConcurrency=2', true],
  ['--maxConcurrency 2', true],
  ['--max-concurrency=2 --file-parallelism=false', true],
  ['-c custom.config.mjs -r . --maxConcurrency 2', true],
]) {
// verifies: B-a5f20cf6, B-64c869dd
test(`real Vitest retry admission recovers ${options}`, { skip: !process.env.GDD_VITEST_CLI }, async t => {
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-option-admission-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'native option admission', '--outcome', 'configured options recover', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  // The goal commits files, so its close asks for a behavior delta.
  assert.equal(run(workspace, ['behavior', 'capture', '--goal', goal, '--statement', 'Configured Vitest options recover a failed run.']).status, 0);
  const runCount = () => readdirSync(join(workspace, '.gdd/test-runs')).filter(path => path.endsWith('.json')).length;
  // Committed inside the goal's range, so close classifies it like any other changed file.
  write(workspace, 'custom.config.mjs', '// governs: none\nexport default {};\n');
  write(workspace, 'bad.test.mjs', "test('bad', () => { throw Error('fixture'); });\n");
  write(workspace, 'good.test.mjs', "test('good', () => {});\n");
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: expandCommand('node {files} run --globals --maxWorkers=1 ', { files: [cli], titles: [] }) + options } }));
  assert.equal(configure(workspace, ['--pattern', '*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'native option suite');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const baseline = run(workspace, args);
  assert.equal(baseline.body.passed, false, JSON.stringify(baseline.body));
  assert.equal(baseline.body.groups[0].invocations[0].native_observation.complete, true);
  write(workspace, 'bad.test.mjs', "test('bad', () => {});\n");
  commit(workspace, 'isolated repair');
  if (options === '--sequence.shuffle') {
    // Reproduce an already-stranded receipt with the former planning boundary.
    const oldProcess = fixtureDir('gdd-before-retry-admission-');
    t.after(() => rmSync(oldProcess, { recursive: true, force: true }));
    cpSync(processRoot, oldProcess, { recursive: true });
    const oldRuns = join(oldProcess, 'lib/testruns.mjs');
    writeFileSync(oldRuns, readFileSync(oldRuns, 'utf8')
      .replace('if (!retrySupported && !rerunFailed) return { plan: nativePlan, parent: null, selected: null };', '')
      .replace("if (native.selected && !retrySupported) fail('test_rerun_stale', 'configured Vitest options do not support exact native retry', { run_id: previous?.id ?? null, reason: 'unsupported_options' });", ''));
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = spawnSync(process.execPath, [join(oldProcess, 'gdd.mjs'), '--workspace', workspace, '--actor', 'tester', '--now', '2026-10-07T00:00:00Z', ...args], { env, encoding: 'utf8' });
      const stranded = JSON.parse(result.stdout);
      assert.equal(stranded.passed, false, result.stdout);
      assert.ok(stranded.groups[0].invocations[0].rerun_of);
      assert.deepEqual(stranded.groups[0].invocations[0].native_fresh.tests, []);
      assert.match(readFileSync(join(workspace, stranded.log), 'utf8'), /Unknown option in native retry profile/);
    }
  }
  const preview = run(workspace, [...args, '--dry-run']);
  assert.equal(preview.status, 0, JSON.stringify(preview.body));
  assert.equal(preview.body.groups[0].invocations[0].native_selection.tests === null, !exact);
  const beforeRefusal = runCount();
  const forced = run(workspace, [...args, '--rerun-failed', '--dry-run']);
  assert.equal(forced.body.code ?? 'ok', exact ? 'ok' : 'test_rerun_stale');
  assert.equal(runCount(), beforeRefusal);
  if (!exact) {
    const refused = run(workspace, [...args, '--rerun-failed']);
    assert.equal(refused.body.code, 'test_rerun_stale');
    assert.equal(runCount(), beforeRefusal);
  }
  const recovered = run(workspace, args);
  assert.equal(recovered.body.passed, true, JSON.stringify(recovered.body));
  const invocation = recovered.body.groups[0].invocations[0];
  assert.equal(Boolean(invocation.rerun_of), exact);
  assert.deepEqual((invocation.native_fresh ?? invocation.native_observation).tests.filter(item => item.outcome === 'pass').map(item => item.name).sort(), exact ? ['bad'] : ['bad', 'good']);
  assert.equal(readTestRun(workspace, processRoot, recovered.body.id).status, 'available');
  const goalPath = join(workspace, '.gdd/goals', goal);
  const graph = JSON.parse(readFileSync(join(goalPath, 'graph.json'), 'utf8'));
  const events = readFileSync(join(goalPath, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const evidence = graph.nodes.find(node => node.attributes?.run_id === recovered.body.id);
  assert.ok(authenticatedGoalRun({ workspace, processRoot }, { goalId: goal, graph, events }, evidence));
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Fixture criterion checked']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture independently checked']).status, 0);
  const close = run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json']);
  assert.equal(close.body.ok, true, JSON.stringify(close.body));
  const retainedPreview = run(workspace, [...args, '--rerun-failed', '--dry-run']);
  assert.deepEqual(retainedPreview.body.groups[0].invocations[0].native_selection, { parent_run: recovered.body.id, tests: [], processes: 0, retained: true });
  const retained = run(workspace, [...args, '--rerun-failed']);
  assert.equal(retained.body.passed, true, JSON.stringify(retained.body));
  assert.ok(retained.body.groups[0].invocations[0].reused_from);
  const repeated = run(workspace, args);
  assert.equal(repeated.body.passed, true, JSON.stringify(repeated.body));
  assert.deepEqual(repeated.body.groups[0].invocations[0].native_observation.tests.filter(item => item.outcome === 'pass').map(item => item.name).sort(), ['bad', 'good']);
});
}

// verifies: B-a5f20cf6
test('native retry capability recognizes complete options and rejects unknown or malformed forms', async () => {
  const { nativeVitestRetrySupported } = await import('../lib/native-vitest.mjs');
  for (const args of [
    ['run'], ['run', 'a.test.mjs', 'b.test.mjs'],
    ['run', '-c', 'custom.config.mjs', '-r=.', '--project', 'alpha*'],
    ['run', '--maxConcurrency=2', '--max-concurrency', '2', '--max-workers=1'],
    ['run', '--globals', 'true', '--no-isolate', '--file-parallelism=false', '--cache=false'],
    ['run', '--environment=node', '--exclude', '**/ignore/**', '--testTimeout', '1000'],
  ]) assert.equal(nativeVitestRetrySupported(args), true, JSON.stringify(args));
  for (const args of [
    [], ['watch'], ['run', '--sequence.shuffle'], ['run', '--sequence.shuffle=false'],
    ['run', '--unknown'], ['run', '--projectExtra=alpha'], ['run', '--globals.invalid=true'],
    ['run', '--maxConcurrency'], ['run', '--maxConcurrency='], ['run', '--maxConcurrency=NaN'],
    ['run', '--maxConcurrency', '--globals'], ['run', '--maxConcurrency=2oops'],
    ['run', '--config'], ['run', '--config='], ['run', '--globals=invalid'],
    ['run', '--cache'], ['run', '--cache=true'], ['run', '--'], ['run', '-t', 'name'],
    ['run', '--globals\n'], ['run', '--maxConcurrency=2\n'], ['run', '--config', 'file\n'],
  ]) assert.equal(nativeVitestRetrySupported(args), false, JSON.stringify(args));
});

// verifies: B-a5f20cf6, B-64c869dd
test('real Vitest retry admission broadens the whole pipeline when one leaf is unsupported', { skip: !process.env.GDD_VITEST_CLI }, t => {
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-pipeline-admission-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'pipeline option admission', '--outcome', 'all leaf semantics survive fallback', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const command = expandCommand('node {files} run --globals --maxWorkers=1 ', { files: [cli], titles: [] });
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: command + 'good.test.mjs && ' + command + 'bad.test.mjs --sequence.shuffle' } }));
  write(workspace, 'good.test.mjs', "test('good', () => {});\n");
  write(workspace, 'bad.test.mjs', "test('bad', () => { throw Error('fixture'); });\n");
  assert.equal(configure(workspace, ['--pattern', '*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'pipeline');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const failed = run(workspace, args);
  assert.equal(failed.body.passed, false);
  assert.equal(failed.body.groups[0].invocations[0].native_observation.complete, true);
  write(workspace, 'bad.test.mjs', "test('bad', () => {});\n");
  commit(workspace, 'isolated repair');
  assert.equal(run(workspace, [...args, '--rerun-failed']).body.code, 'test_rerun_stale');
  const preview = run(workspace, [...args, '--dry-run']);
  assert.deepEqual(preview.body.groups[0].invocations[0].native_selection, { parent_run: null, tests: null, processes: 2 });
  const fresh = run(workspace, args);
  assert.equal(fresh.body.passed, true, JSON.stringify(fresh.body));
  const invocation = fresh.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of, undefined);
  assert.equal(invocation.native_observation.plan.length, 2);
  assert.deepEqual(invocation.native_observation.tests.map(item => item.name).sort(), ['bad', 'good']);
  assert.equal(readTestRun(workspace, processRoot, fresh.body.id).status, 'available');
});

for (const option of ['--unrecognized-option', '--maxConcurrencyExtra=2']) {
// verifies: B-a5f20cf6, B-64c869dd
test(`real Vitest retry admission preserves CLI rejection of ${option}`, { skip: !process.env.GDD_VITEST_CLI }, t => {
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-invalid-option-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'invalid option admission', '--outcome', 'invalid options never become passes', '--success', 'honest results', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  write(workspace, 'case.test.mjs', "test('must not execute', () => { throw Error('EXECUTED_INVALID_CLI'); });\n");
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: expandCommand('node {files} run --globals ', { files: [cli], titles: [] }) + option } }));
  assert.equal(configure(workspace, ['--pattern', '*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'invalid CLI suite');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = run(workspace, args);
    assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
    const invocation = failed.body.groups[0].invocations[0];
    assert.equal(invocation.rerun_of, undefined);
    assert.equal(invocation.native_observation.complete, false);
    assert.deepEqual(invocation.native_observation.tests, []);
    const log = readFileSync(join(workspace, failed.body.log), 'utf8');
    assert.doesNotMatch(log, /EXECUTED_INVALID_CLI/);
    assert.equal(readTestRun(workspace, processRoot, failed.body.id).status, 'available');
  }
  assert.equal(run(workspace, [...args, '--rerun-failed']).body.code, 'test_rerun_stale');
});
}

// verifies: B-a5f20cf6, B-b926a28c
test('native terminal empty processes require explicit proof and cannot replace selected inventories', async t => {
  const { readNativeVitest, nativeComposite, nativeObservationProblem } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const workspace = initRepo(t, 'gdd-native-empty-process-proof-');
  const leaf = { cwd: '.', args: ['run'], cli: '/fixture/vitest.mjs' };
  leaf.id = fingerprint(leaf);
  const identity = { leaf: leaf.id, file: 'case.test.mjs', project: '', name: 'required' };
  const item = { ...identity, id: fingerprint(identity), isolated: true, outcome: 'fail' };
  const scope = { leaf: leaf.id, file: item.file, project: '' };
  const parent = { plan: [leaf], complete: true, tests: [item], full_files: [scope], file_inventory_complete: true };
  const raw = { leaf: leaf.id, complete: true, tests: [], empty: true };
  assert.equal(readNativeVitest(workspace, workspace, [leaf]).complete, false, 'missing terminal report');
  write(workspace, leaf.id + '.json', JSON.stringify(raw));
  const fresh = readNativeVitest(workspace, workspace, [leaf]);
  assert.equal(fresh.complete, true);
  assert.equal(fresh.file_inventory_complete, true);
  assert.deepEqual(fresh.empty_leaves, [leaf.id]);
  assert.deepEqual(fresh.tests, []);
  assert.equal(nativeObservationProblem(fresh), null);
  assert.equal(nativeComposite(parent, fresh, [item.id]), null, 'absent selected name');
  assert.equal(nativeComposite(parent, fresh, [fingerprint(scope)]), null, 'absent selected full file');
  for (const report of [
    { ...raw, empty: undefined }, { ...raw, empty: false }, { ...raw, empty: 'unknown' },
    { ...raw, complete: false }, { ...raw, full_files: [{ ...scope, file: join(workspace, scope.file) }] },
    { ...raw, tests: [{ ...item, file: join(workspace, item.file) }] },
  ]) {
    write(workspace, leaf.id + '.json', JSON.stringify(report));
    assert.equal(readNativeVitest(workspace, workspace, [leaf]).complete, false, JSON.stringify(report));
  }
  for (const empty_leaves of [[], ['unknown'], [leaf.id, leaf.id], 'unknown']) {
    assert.ok(nativeObservationProblem({ ...fresh, empty_leaves }));
  }
});

// verifies: B-a5f20cf6, B-b926a28c
test('real Vitest terminal empty processes preserve CLI and config success and failure semantics', { skip: !process.env.GDD_VITEST_CLI }, async t => {
  const { nativeVitestPlan, nativeVitestEnvironment, readNativeVitest } = await import('../lib/native-vitest.mjs');
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-empty-process-real-');
  write(workspace, 'package.json', '{"type":"module"}');
  for (const [flags, config, success] of [
    ['--passWithNoTests', false, true], ['--passWithNoTests=true', false, true],
    ['--passWithNoTests true', false, true], ['', true, true],
    ['', false, false], ['--passWithNoTests=false', true, false], ['--passWithNoTests false', true, false],
  ]) {
    const scratch = fixtureDir('gdd-native-empty-report-');
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    write(workspace, 'vitest.config.mjs', `export default { test: { passWithNoTests: ${config} } };`);
    const command = expandCommand(`node {files} run --maxWorkers=1 ${flags} missing`, { files: [cli], titles: [] });
    const plan = nativeVitestPlan(workspace, command);
    assert.ok(plan);
    const env = { ...nativeVitestEnvironment(scratch, plan, null, null), GDD_NATIVE_WORKSPACE: realpathSync(workspace) };
    const sh = testShell(command);
    const result = spawnSync(sh.file, sh.args, { cwd: workspace, env, encoding: 'utf8' });
    assert.equal(result.status === 0, success, flags + result.stderr);
    const observation = readNativeVitest(workspace, scratch, plan);
    assert.equal(observation.tests.length, 0);
    if (success) {
      assert.equal(observation.complete, true, JSON.stringify(observation));
      assert.deepEqual(observation.empty_leaves, [plan[0].id]);
    }
  }
  // An errored configuration never becomes terminal empty success.
  write(workspace, 'vitest.config.mjs', "throw Error('configuration failed');");
  const scratch = fixtureDir('gdd-native-empty-error-');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const command = expandCommand('node {files} run --passWithNoTests missing', { files: [cli], titles: [] });
  const plan = nativeVitestPlan(workspace, command);
  const sh = testShell(command);
  const result = spawnSync(sh.file, sh.args, { cwd: workspace, env: { ...nativeVitestEnvironment(scratch, plan, null, null), GDD_NATIVE_WORKSPACE: realpathSync(workspace) }, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(readNativeVitest(workspace, scratch, plan).complete, false);
});

// verifies: B-a5f20cf6, B-b926a28c
test('real Vitest optional empty pipeline recovers failures and authenticates zero-execution reuse', { skip: !process.env.GDD_VITEST_CLI }, t => {
  const cli = realpathSync(process.env.GDD_VITEST_CLI);
  const workspace = initRepo(t, 'gdd-native-empty-pipeline-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export default 1;');
  commit(workspace, 'base');
  const goal = run(workspace, ['goal', 'start', '--title', 'optional empty pipeline', '--outcome', 'empty terminal processes recover', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  const leaf = expandCommand('node {files} run --globals --maxWorkers=1', { files: [cli], titles: [] });
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: `${leaf} && ${leaf} --passWithNoTests missing` } }));
  write(workspace, 'case.test.mjs', "test('required', () => { throw Error('failure'); });");
  assert.equal(configure(workspace, ['--pattern', '*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit']).status, 0);
  commit(workspace, 'failed pipeline');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  assert.equal(run(workspace, args).body.passed, false);
  write(workspace, 'case.test.mjs', "test('required', () => {});");
  commit(workspace, 'repair required test');
  const repaired = run(workspace, args);
  assert.equal(repaired.body.passed, true, JSON.stringify(repaired.body));
  assert.equal(readTestRun(workspace, processRoot, repaired.body.id).status, 'available');
  assert.equal(repaired.body.groups[0].invocations[0].native_observation.empty_leaves.length, 1);
  const reused = run(workspace, [...args, '--rerun-failed']);
  assert.equal(reused.body.passed, true, JSON.stringify(reused.body));
  assert.equal(reused.body.groups[0].invocations[0].reused_from.run_id, repaired.body.id);
  assert.equal(readTestRun(workspace, processRoot, reused.body.id).status, 'available');
  // Optional success before a real failure must retain that failure.
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: `${leaf} --passWithNoTests missing && ${leaf}` } }));
  write(workspace, 'case.test.mjs', "test('required', () => { throw Error('still fails'); });");
  commit(workspace, 'optional leaf precedes failure');
  const failed = run(workspace, args);
  assert.equal(failed.body.passed, false, JSON.stringify(failed.body));
  assert.equal(failed.body.groups[0].invocations[0].native_observation.complete, true);
  assert.equal(failed.body.groups[0].invocations[0].native_observation.empty_leaves.length, 1);
  assert.equal(readTestRun(workspace, processRoot, failed.body.id).status, 'available');
  write(workspace, 'case.test.mjs', "test('required', () => {});");
  commit(workspace, 'repair after completed empty leaf');
  const retry = run(workspace, args);
  assert.equal(retry.body.passed, true, JSON.stringify(retry.body));
  const invocation = retry.body.groups[0].invocations[0];
  assert.equal(invocation.rerun_of.run_id, failed.body.id);
  assert.equal(invocation.native_fresh.empty_leaves, undefined);
  assert.equal(invocation.native_observation.empty_leaves.length, 1);
  assert.equal(readTestRun(workspace, processRoot, retry.body.id).status, 'available');
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: `${leaf} --passWithNoTests missing` } }));
  commit(workspace, 'standalone empty invocation');
  const standalone = run(workspace, args);
  assert.equal(standalone.body.passed, true, JSON.stringify(standalone.body));
  assert.deepEqual(standalone.body.groups[0].invocations[0].instances, []);
  assert.equal(readTestRun(workspace, processRoot, standalone.body.id).status, 'available');
  write(workspace, 'missing.test.mjs', "test('newly discovered failure', () => { throw Error('must execute'); });");
  commit(workspace, 'previously empty process gains a failing file');
  const discovered = run(workspace, args);
  assert.equal(discovered.body.passed, false, JSON.stringify(discovered.body));
  assert.equal(discovered.body.groups[0].invocations[0].native_observation.tests[0].outcome, 'fail');
});

// verifies: B-a5f20cf6, B-b926a28c
test('native empty terminal reporter refuses cancellation interruption errors and selected-name emptiness', async t => {
  const { default: Reporter } = await import('../lib/native-vitest-reporter.mjs');
  const { readNativeVitest } = await import('../lib/native-vitest.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const workspace = initRepo(t, 'gdd-native-empty-terminal-');
  const leaf = { cwd: '.', args: ['run'], cli: '/fixture/vitest.mjs' };
  leaf.id = fingerprint(leaf);
  const path = join(workspace, leaf.id + '.json');
  const keys = ['GDD_NATIVE_VITEST_REPORT', 'GDD_NATIVE_VITEST_LEAF', 'GDD_NATIVE_VITEST_FULL_FILE'];
  const before = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; }));
  process.env.GDD_NATIVE_VITEST_REPORT = path;
  process.env.GDD_NATIVE_VITEST_LEAF = leaf.id;
  for (const [reason, errors, full, success] of [
    ['passed', [], 'true', true], ['passed', [], '', false],
    ['failed', [], 'true', false], ['interrupted', [], 'true', false],
    ['cancelled', [], 'true', false], ['unknown', [], 'true', false],
    ['passed', [new Error('unhandled')], 'true', false],
  ]) {
    rmSync(path, { force: true });
    process.env.GDD_NATIVE_VITEST_FULL_FILE = full;
    new Reporter().onTestRunEnd([], errors, reason);
    assert.equal(readNativeVitest(workspace, workspace, [leaf]).complete, success, reason + '/' + full);
  }
});

// verifies: B-b926a28c
test('an incomplete native report names its causes, and a missing report or retry mismatch says which', async t => {
  const { default: Reporter } = await import('../lib/native-vitest-reporter.mjs');
  const { readNativeVitest } = await import('../lib/native-vitest.mjs');
  const { nativeRuntimeReport } = await import('../lib/testruns.mjs');
  const { fingerprint } = await import('../lib/core.mjs');
  const workspace = initRepo(t, 'gdd-native-incomplete-causes-');
  const leaf = { cwd: 'apps/desktop', args: ['run'], cli: '/fixture/vitest.mjs' };
  leaf.id = fingerprint(leaf);
  const path = join(workspace, leaf.id + '.json');
  const keys = ['GDD_NATIVE_VITEST_REPORT', 'GDD_NATIVE_VITEST_LEAF', 'GDD_NATIVE_VITEST_FULL_FILE'];
  const before = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; }));
  Object.assign(process.env, { GDD_NATIVE_VITEST_REPORT: path, GDD_NATIVE_VITEST_LEAF: leaf.id, GDD_NATIVE_VITEST_FULL_FILE: 'true' });
  const project = { name: '', config: { isolate: true } };
  const passing = { name: 'opens', options: {}, parent: { type: 'module' }, result: () => ({ state: 'passed' }) };
  const pending = { name: 'waits', options: {}, parent: { type: 'module' }, result: () => ({ state: 'pending' }) };
  const module = (file, state, errors, tests = []) => ({ moduleId: join(workspace, file), project, state: () => state, errors: () => errors, children: { allTests: () => tests } });
  const rejected = () => readNativeVitest(workspace, workspace, [leaf]);

  // A test file that never loads: the cause names the file and the import error.
  new Reporter().onTestRunEnd([module('src/App.test.tsx', 'failed', [new Error('Failed to resolve import "@markdown-manager/editor"')]), module('src/ok.test.ts', 'passed', [], [passing])], [], 'failed');
  let observation = rejected();
  assert.equal(observation.complete, false);
  assert.equal(observation.rejected_reports.length, 1);
  assert.match(observation.rejected_reports[0].reason, /^incomplete native report: 1 module error\(s\) in ".*src(?:\/|\\\\)App\.test\.tsx": "Failed to resolve import \\"@markdown-manager\/editor\\""$/);
  assert.equal(JSON.parse(observation.rejected_reports[0].raw).incomplete[0].kind, 'module_errors');
  assert.match(nativeRuntimeReport(observation).reason, /^native reports rejected for 1 of 1 processes: apps\/desktop: incomplete native report: 1 module error/);
  assert.equal(observation.tests.length, 0, 'no observation from a rejected report is authenticated');

  // A second Vitest context appends its causes: an unfinished module, a test with no outcome, the run's own end and errors.
  new Reporter().onTestRunEnd([module('src/slow.test.ts', 'pending', [], [pending])], [new Error('unhandled rejection')], 'interrupted');
  const causes = JSON.parse(readFileSync(path, 'utf8')).incomplete.map(cause => cause.kind);
  assert.deepEqual(causes, ['module_errors', 'run_reason', 'run_errors', 'module_state', 'tests_without_outcome']);
  assert.match(rejected().rejected_reports[0].reason, /run ended "interrupted"; 1 unhandled run error\(s\): "unhandled rejection"; and 2 more$/);

  // A module whose state cannot be read is an unrecognized cause, never a pass.
  rmSync(path);
  new Reporter().onTestRunEnd([{ ...module('src/odd.test.ts', 'passed', []), state: () => { throw Error('no state'); } }], [], 'passed');
  assert.match(rejected().rejected_reports[0].reason, /unrecognized reporter state in ".*odd\.test\.ts": "no state"/);

  // An incomplete report without causes this reporter writes is still rejected.
  for (const incomplete of [undefined, 'none', [{ kind: 'invented' }]]) {
    writeFileSync(path, JSON.stringify({ leaf: leaf.id, complete: false, tests: [], incomplete }));
    assert.equal(rejected().rejected_reports[0].reason, 'incomplete native report; causes unreadable');
  }

  // A process that never wrote its report is named as missing, not incomplete.
  rmSync(path);
  observation = rejected();
  assert.match(observation.rejected_reports[0].reason, /^missing native report: the process never wrote one/);
  assert.match(nativeRuntimeReport(observation).reason, /^native reports rejected for 1 of 1 processes: apps\/desktop: missing native report/);

  // A retry whose fresh results do not match the selection says so, and an empty observation says that.
  const fresh = { plan: [leaf], complete: false, tests: [] };
  assert.equal(nativeRuntimeReport(fresh, { retried: true }).reason, 'native retry identities differ: the fresh results do not match the tests selected for rerun');
  assert.equal(nativeRuntimeReport(fresh).reason, 'native reports recorded no tests, files or empty processes');
  for (const report of [observation, fresh]) assert.equal(nativeRuntimeReport(report).report_validity, 'invalid');
});

// verifies: none — Checks the environment a suite runs in, not a recorded product behavior
test('a configured suite never sees FORCE_COLOR from the process that launched the run', (t) => {
  const workspace = initRepo(t, 'gdd-suite-no-force-color-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, 'base.mjs', 'export const base = 1;\n');
  write(workspace, 'old.test.ts', "import { test } from 'vitest';\ntest('old', () => {});\n");
  write(workspace, 'runner.cjs', "require('node:fs').writeFileSync('env.txt', JSON.stringify({ force: process.env.FORCE_COLOR ?? null, no: process.env.NO_COLOR ?? null }));\n");
  commit(workspace, 'baseline');
  const goal = run(workspace, ['goal', 'start', '--title', 'suite colour', '--outcome', 'suites run uncoloured', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver']).body.goal_id;
  assert.equal(configure(workspace, ['--pattern', '**/*.test.ts', '--command', 'node runner.cjs {files}', '--results', 'exit']).status, 0);
  commit(workspace, 'suite');
  const result = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], { FORCE_COLOR: '1', NO_COLOR: '1' });
  assert.equal(result.status, 0, JSON.stringify(result.body));
  assert.deepEqual(JSON.parse(readFileSync(join(workspace, 'env.txt'), 'utf8')), { force: null, no: '1' });
});

// verifies: B-fb64c266
test("test run and test all start their commands through Git for Windows bash on win32, refuse without one, and keep /bin/sh elsewhere", (t) => {
  const scratch = fixtureDir("gdd-test-shell-");
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const bash = "D:\\Git\\bin\\bash.exe";
  const win = { platform: "win32", env: { Path: "D:\\Git\\cmd" }, isFile: path => path === "D:\\Git\\cmd\\git.exe" || path === bash };
  assert.deepEqual(testShell("npm test", win), { file: bash, args: ["-c", "npm test"] });
  assert.deepEqual(testShell("npm test", { platform: "linux", env: {}, isFile: () => true }), { file: "/bin/sh", args: ["-c", "npm test"] });
  const out = join(scratch, "out"), err = join(scratch, "err");
  assert.throws(() => runShell(scratch, "echo hi", out, err, {}, win), error => error.path === bash);
  rmSync(out, { force: true });
  assert.throws(() => runShell(scratch, "echo hi", out, err, {}, { platform: "win32", env: { PATH: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" }, isFile: () => false }),
    error => error.code === "test_shell_unavailable");
  assert.equal(existsSync(out), false);
  assert.deepEqual(runShell(scratch, "echo hi; exit 4", out, err, { PATH: process.env.PATH }, { platform: process.platform, env: process.env }), { exit_code: 4, signal: null });
  assert.equal(readFileSync(out, "utf8"), "hi\n");
});

// verifies: B-48bb2bf9, B-2f5b07fa
test("a person's waiver closes a targeted-run goal whose newest run is unreadable, recorded unverified and never as a pass", (t) => {
  const workspace = initRepo(t, 'gdd-test-run-waived-unreadable-');
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, '.gitignore', '.gdd/runs/\n');
  write(workspace, 'ready.test.mjs', "import test from 'node:test';\n// verifies: none — Fixture assertion for the waived unreadable run\ntest('ready', () => {});\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', nodeReporterCommand, '--results', 'node']).status, 0);
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'the fixture operation fails.', '--defect', 'fixture defect']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'waived unreadable run', '--outcome', 'an unreadable run can be waived', '--success', 'the waiver records it unverified', '--from-defect', behavior,
    '--input-form', 'none|Fixture accepts no external input forms', '--technical', 'Controller regression fixture without a user-facing outcome']).body.goal_id;
  assert.equal(JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'goal.json'))).targeted_run_required, true);
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'fixture criterion exercised']).status, 0);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'fixture certified at the closing head']).status, 0);
  commit(workspace, 'records');
  const passed = run(workspace, ['test', 'run', '--goal', goal]).body;
  assert.equal(passed.passed, true, JSON.stringify(passed));
  const close = (extra = []) => run(workspace, ['goal', 'close', '--goal', goal, '--json', ...extra]);
  const preview = close(['--dry-run']).body;
  assert.equal(preview.ok, true, JSON.stringify(preview).slice(0, 1500));
  // The newest run's record no longer matches its receipt.
  const recordPath = join(workspace, passed.path);
  const stored = JSON.parse(readFileSync(recordPath, 'utf8'));
  writeFileSync(recordPath, JSON.stringify({ ...stored, duration_ms: stored.duration_ms + 1 }));
  assert.equal(close().body.code, 'test_run_unreadable');
  const evidenceCount = () => JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json'))).nodes.filter(node => node.type === 'evidence').length;
  const evidenceBefore = evidenceCount();
  const closed = close(['--waive-test-run', 'CI run 42 passed on the merge, see https://ci.example/42', '--approved-by', 'A Person']);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  const waiver = closed.body.test_run_waiver;
  assert.equal(waiver.gate, 'targeted_run');
  assert.deepEqual(waiver.unmet.map(row => [row.refusal_code, row.status]), [['test_run_unreadable', 'unreadable']]);
  assert.equal(waiver.observation_status, 'unverified');
  assert.notEqual(waiver.newest_attempt.run_record, 'intact');
  assert.equal(waiver.newest_attempt.completion.value, null);
  assert.notEqual(waiver.newest_attempt.completion.trust, 'authenticated');
  assert.equal(waiver.known_failure, null);
  assert.ok(closed.body.warnings.some(row => row.code === 'waived_tests_unverified'));
  assert.ok(!closed.body.warnings.some(row => row.code === 'waived_tests_failed'));
  const events = readFileSync(join(workspace, '.gdd/goals', goal, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.type === 'goal.satisfied').map(event => event.payload.test_run_waiver), [waiver]);
  assert.equal(evidenceCount(), evidenceBefore, 'a waiver creates no test evidence');
});

const WAIVER_REASON = 'CI run 42 passed on the merge, see https://ci.example/42';

/**
 * A targeted-run goal every close predicate but its goal test run holds once
 * `records()` runs: the defect resolved, the criterion evidenced, the goal
 * certified and the records committed. `added` is the source of a test file
 * the goal adds; `ignore` adds .gitignore lines; `command` and `results`
 * replace the node reporter configuration.
 */
function closableTargetedGoal(t, prefix, { added = null, ignore = [], command = nodeReporterCommand, results = 'node' } = {}) {
  const workspace = initRepo(t, prefix);
  assert.equal(run(workspace, ['init']).status, 0);
  write(workspace, '.gitignore', ['.gdd/runs/', ...ignore].join('\n') + '\n');
  write(workspace, 'ready.test.mjs', "import test from 'node:test';\n// verifies: none — Fixture assertion for a waived goal test run\ntest('ready', () => {});\n");
  assert.equal(configure(workspace, ['--pattern', '**/*.test.mjs', '--command', command, '--results', results]).status, 0);
  commit(workspace, 'base');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'the fixture operation fails.', '--defect', 'fixture defect']).body.behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'waived goal test run', '--outcome', 'an unmet goal test run can be waived', '--success', 'the waiver records what was unmet', '--from-defect', behavior,
    '--input-form', 'none|Fixture accepts no external input forms', '--technical', 'Controller regression fixture without a user-facing outcome']).body.goal_id;
  assert.equal(JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'goal.json'))).targeted_run_required, true);
  if (added) {
    write(workspace, 'added.test.mjs', added);
    commit(workspace, 'a test the goal adds');
  }
  // Certification binds to HEAD, so every product commit comes before this.
  const records = () => {
    assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect', '--goal', goal]).status, 0);
    assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'fixture criterion exercised']).status, 0);
    assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'opus/reasoning', '--certifier', 'fixture person', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'fixture certified at the closing head']).status, 0);
    commit(workspace, 'records');
  };
  const close = (extra = []) => run(workspace, ['goal', 'close', '--goal', goal, '--json', ...extra]);
  const events = () => readFileSync(join(workspace, '.gdd/goals', goal, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const testRuns = () => JSON.parse(readFileSync(join(workspace, '.gdd/goals', goal, 'graph.json'))).nodes.filter(node => node.type === 'evidence' && node.attributes?.kind === 'test_run');
  return { workspace, goal, records, close, events, testRuns };
}

/**
 * Close the fixture on a person's waiver after a plain close refused `code`,
 * and hold what every waived close owes: the one unmet component it names,
 * the record on `goal.satisfied`, and no new test evidence.
 */
function closeWaived(fixture, code, status) {
  assert.equal(fixture.close().body.code, code, 'the plain close refuses first');
  const runs = fixture.testRuns().length;
  const closed = fixture.close(['--waive-test-run', WAIVER_REASON, '--approved-by', 'A Person']);
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  const waiver = closed.body.test_run_waiver;
  assert.equal(waiver.gate, 'targeted_run');
  assert.equal(waiver.reason, WAIVER_REASON);
  assert.deepEqual(waiver.unmet.map(row => [row.refusal_code, row.status]), [[code, status]]);
  assert.deepEqual(fixture.events().filter(event => event.type === 'goal.satisfied').map(event => event.payload.test_run_waiver), [waiver]);
  assert.equal(fixture.testRuns().length, runs, 'a waiver creates no test evidence');
  return closed.body;
}

// verifies: B-48bb2bf9
test("a person's waiver closes a targeted-run goal whose passing run is older than the closing commit, recorded stale", (t) => {
  const fixture = closableTargetedGoal(t, 'gdd-test-run-waived-stale-', {
    added: "import test from 'node:test';\n// verifies: none — Fixture assertion the goal added\ntest('added', () => {});\n",
  });
  const passed = run(fixture.workspace, ['test', 'run', '--goal', fixture.goal]).body;
  assert.equal(passed.passed, true, JSON.stringify(passed));
  write(fixture.workspace, 'notes.txt', 'a commit after the run\n');
  commit(fixture.workspace, 'after the run');
  fixture.records();
  const closed = closeWaived(fixture, 'targeted_run_stale', 'stale');
  const [component] = closed.test_run_waiver.unmet;
  assert.match(component.details.run_commit, /^[0-9a-f]{40}$/);
  assert.notEqual(component.details.commit, component.details.run_commit);
  assert.equal(closed.test_run_waiver.closed_commit, component.details.commit);
  assert.equal(closed.test_run_waiver.newest_attempt.verdict.value, 'pass', 'the older pass is reported as it read, not as current');
  assert.ok(!(closed.warnings ?? []).some(row => row.code === 'waived_tests_failed'), 'a stale pass is not a failure');
});

// verifies: B-48bb2bf9
test("a person's waiver closes a targeted-run goal whose current run failed, recorded with the failure and a warning", (t) => {
  const fixture = closableTargetedGoal(t, 'gdd-test-run-waived-failed-', {
    added: "import test from 'node:test';\n// verifies: none — Fixture assertion for a waived failed run\ntest('added', () => { throw new Error('not ready'); });\n",
  });
  fixture.records();
  const failed = run(fixture.workspace, ['test', 'run', '--goal', fixture.goal]).body;
  assert.equal(failed.passed, false, JSON.stringify(failed));
  const closed = closeWaived(fixture, 'targeted_run_failed', 'failed');
  assert.equal(closed.test_run_waiver.newest_attempt.verdict.value, 'fail');
  assert.equal(closed.test_run_waiver.newest_attempt.verdict.trust, 'authenticated');
  assert.notEqual(closed.test_run_waiver.known_failure, null, 'the known failure stays visible');
  assert.ok(closed.warnings.some(row => row.code === 'waived_tests_failed'));
});

// verifies: B-48bb2bf9
test("a person's waiver closes a targeted-run goal whose current run never finished its report, recorded incomplete", (t) => {
  // A TAP stream with no plan line is a run that did not finish.
  const fixture = closableTargetedGoal(t, 'gdd-test-run-waived-incomplete-', {
    command: "printf 'TAP version 13\\nok 1 - ready\\n' {files}", results: 'tap',
  });
  fixture.records();
  const unfinished = run(fixture.workspace, ['test', 'run', '--goal', fixture.goal, '--mode', 'coarse']).body;
  assert.equal(unfinished.passed, false, JSON.stringify(unfinished));
  assert.equal(unfinished.groups[0].invocations[0].completion, 'incomplete');
  const closed = closeWaived(fixture, 'targeted_run_failed', 'incomplete');
  assert.equal(closed.test_run_waiver.newest_attempt.completion.value, 'incomplete');
});

// verifies: B-48bb2bf9
test("a person's waiver closes a targeted-run goal whose tests can no longer be selected, recorded unobservable with the typed cause", (t) => {
  // The configuration is ignored, so removing it after the run leaves the checkout clean at the run's commit.
  const fixture = closableTargetedGoal(t, 'gdd-test-run-waived-unobservable-', {
    ignore: ['.gdd/tests.json'], added: "import test from 'node:test';\n// verifies: none — Fixture assertion the goal added\ntest('added', () => {});\n",
  });
  fixture.records();
  const passed = run(fixture.workspace, ['test', 'run', '--goal', fixture.goal]).body;
  assert.equal(passed.passed, true, JSON.stringify(passed));
  rmSync(join(fixture.workspace, '.gdd/tests.json'));
  const plain = fixture.close().body;
  const closed = closeWaived(fixture, plain.code, 'unobservable');
  const [component] = closed.test_run_waiver.unmet;
  assert.equal(component.refusal_code, 'test_command_unconfigured');
  assert.equal(component.cause, 'command_unconfigured');
});

// verifies: B-48bb2bf9
test("a close that met its goal test run names a newer attempt ruled inadmissible behind the older pass", (t) => {
  const fixture = closableTargetedGoal(t, 'gdd-test-run-excluded-attempt-');
  fixture.records();
  assert.equal(run(fixture.workspace, ['test', 'run', '--goal', fixture.goal]).body.passed, true);
  assert.equal(run(fixture.workspace, ['test', 'run', '--goal', fixture.goal]).body.passed, true);
  const [older, newer] = fixture.testRuns().sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  assert.ok(older && newer, 'two recorded attempts');
  assert.equal(run(fixture.workspace, ['evidence', 'inadmissible', '--goal', fixture.goal, '--node', newer.id, '--reason', 'the runner host was misconfigured for this run']).status, 0);
  const closed = fixture.close();
  assert.equal(closed.status, 0, JSON.stringify(closed.body).slice(0, 1500));
  assert.equal(Object.hasOwn(closed.body, 'test_run_waiver'), false, 'the older pass met the requirement');
  const excluded = closed.body.excluded_test_attempt;
  assert.equal(excluded.evidence_id, newer.id);
  assert.equal(excluded.run_id, newer.attributes.run_id);
  assert.equal(excluded.inadmissible_reason, 'the runner host was misconfigured for this run');
  assert.equal(fixture.events().find(event => event.id === excluded.ruling_event)?.type, 'evidence.rejected');
});

