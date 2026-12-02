// Process designer: Rodney Willis
import { fixtureDir } from './fixture-temp.mjs';
import test from 'node:test';
import { targetedRunGoal } from "./legacy-close-fixture.mjs";
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleBundle, distributionPathPrefixes } from '../lib/bundle.mjs';
import { contentDigest } from '../lib/contract.mjs';
import { readZip, writeZip } from '../lib/zip.mjs';
import { expandCommand, authenticatedGoalRun } from '../lib/testruns.mjs';
import { recoverLegacyVitest, retainedBundle, nativeUpgradeInputs } from '../lib/legacy-vitest.mjs';
import { testInputSnapshot } from '../lib/test-reruns.mjs';

const processRoot = fileURLToPath(new URL('../', import.meta.url));

function write(workspace, path, text) {
  mkdirSync(join(workspace, path, '..'), { recursive: true });
  writeFileSync(join(workspace, path), text);
}

function git(workspace, ...args) {
  return execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' }).trim();
}

function commit(workspace, message) {
  git(workspace, 'add', '-A');
  git(workspace, 'commit', '--quiet', '-m', message);
}

function run(workspace, args, installed = false, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT; delete env.NODE_TEST_WORKER_ID;
  const result = spawnSync(process.execPath, [join(installed ? join(workspace, '.gdd-controller') : processRoot, 'gdd.mjs'), '--workspace', workspace, ...args], { encoding: 'utf8', env, cwd: workspace, maxBuffer: 8 * 1024 * 1024 });
  assert.ok(result.stdout, result.stderr);
  return JSON.parse(result.stdout);
}

for (const workflow of ['complete', 'absent', 'custom']) {
// verifies: B-a5f20cf6, B-93c406a3
test(`real Vitest legacy recovery survives old/new bundles with ${workflow} workflow and rejects stale or unverified inputs`, { skip: !process.env.GDD_VITEST_CLI || !process.env.GDD_OLD_BUNDLE }, t => {
  const workspace = fixtureDir('gdd-legacy-upgrade-');
  const archives = fixtureDir('gdd-legacy-archives-');
  t.after(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(archives, { recursive: true, force: true }); });
  git(workspace, 'init', '--quiet');
  git(workspace, 'config', 'user.email', 'fixture@example.invalid');
  git(workspace, 'config', 'user.name', 'Fixture');
  git(workspace, 'config', 'core.autocrlf', 'false');
  const oldBundle = process.env.GDD_OLD_BUNDLE;
  if (workflow !== 'complete') write(workspace, '.github/workflows/app.yml', 'name: Application CI\n');
  if (workflow === 'custom') write(workspace, '.github/workflows/gdd.yml', 'name: Adopter CI\n');
  assert.equal(run(workspace, ['install', '--target', workspace, '--from', oldBundle]).ok, true);
  assert.equal(existsSync(join(workspace, '.github/workflows/gdd.yml')), workflow !== 'absent');
  write(workspace, '.gdd-app/test/adopter.test.mjs', '// Adopter-owned check\n');
  write(workspace, '.gdd-app/.local/activity.jsonl', '{"action":"fixture"}\n');
  write(workspace, 'base.mjs', 'export default 1;\n');
  commit(workspace, 'installed old bundle');
  const behavior = run(workspace, ['behavior', 'capture', '--statement', 'Upgrade fixture fails.', '--defect', 'Fixture failure'], true).behavior_id;
  const goal = run(workspace, ['goal', 'start', '--title', 'Upgrade fixture', '--outcome', 'Retained tests close', '--success', 'tests pass', '--from-defect', behavior, '--input-form', 'none|Fixture has no external input', '--technical', 'Upgrade regression fixture'], true).goal_id;
  assert.ok(goal);
  targetedRunGoal(workspace, goal);
  assert.equal(run(workspace, ['behavior', 'amend', '--behavior', behavior, '--resolves-defect'], true).ok, true);
  const cli = process.env.GDD_VITEST_CLI;
  const script = expandCommand('node {files}', { files: [cli], titles: [] }) + ' run --maxWorkers=1 --cache=false';
  write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: script } }));
  write(workspace, 'vitest.config.mjs', "export default { test: { include: ['case.test.mjs'] } };\n");
  write(workspace, 'case.test.mjs', `import { test, expect } from ${JSON.stringify(join(cli, '..', 'dist/index.js'))};
import { readdirSync } from 'node:fs';
const retry = readdirSync('.gdd/test-runs').some(p => p.endsWith('.json'));
test('bad [literal]', () => expect(retry).toBe(true));
test('good must never rerun', () => expect(retry).toBe(false));\n`);
  assert.equal(run(workspace, ['test', 'configure', '--pattern', 'case.test.mjs', '--coarse-command', 'npm test', '--results', 'exit', '--approved-by', 'Fixture person'], true).ok, true);
  commit(workspace, 'immutable application and native plan');
  const args = ['test', 'run', '--goal', goal, '--mode', 'coarse'];
  const failed = run(workspace, args, true);
  assert.equal(failed.passed, false, JSON.stringify(failed));
  assert.equal(failed.groups[0].invocations[0].native_observation, undefined);
  commit(workspace, 'retain original failed run and controller receipt');
  const baseline = git(workspace, 'rev-parse', 'HEAD');
  const baselineRun = readFileSync(join(workspace, '.gdd/test-runs', failed.id + '.json'));
  const files = assembleBundle(processRoot);
  files['.github/workflows/gdd.yml'] = Buffer.concat([files['.github/workflows/gdd.yml'], Buffer.from('\n# Updated bundle workflow\n')]);
  files['.gdd-controller/manifests/bundle-workflow.yml'] = files['.github/workflows/gdd.yml'];
  const manifest = JSON.parse(readZip(oldBundle)['.gdd-controller/manifests/bundle.json']);
  manifest.version = '11.0.1'; manifest.previous_version = '11.0.0';
  manifest.content_digest.value = contentDigest(files);
  files['.gdd-controller/manifests/bundle.json'] = Buffer.from(JSON.stringify(manifest));
  const archive = join(archives, 'new.zip');
  writeZip(archive, files);
  assert.equal(run(workspace, ['install', '--target', workspace, '--from', archive]).ok, true);
  assert.equal(existsSync(join(workspace, '.github/workflows/gdd.yml')), workflow !== 'absent');
  if (workflow === 'custom') assert.equal(readFileSync(join(workspace, '.github/workflows/gdd.yml'), 'utf8'), 'name: Adopter CI\n');
  commit(workspace, 'supported repaired bundle installation');
  const installed = git(workspace, 'rev-parse', 'HEAD');
  const preview = () => run(workspace, [...args, '--dry-run'], true);
  assert.equal(preview().ok, true, JSON.stringify(preview()));
  assert.deepEqual(readFileSync(join(workspace, '.gdd/test-runs', failed.id + '.json')), baselineRun);
  const selection = preview().groups[0].invocations[0].native_selection;
  assert.equal(selection.tests.length, 1);
  assert.match(selection.legacy_recovery.basis, /no historical environment/);
  const controllerBytes = readFileSync(join(workspace, '.gdd-controller/lib/core.mjs'));
  write(workspace, '.gdd-controller/lib/core.mjs', Buffer.concat([controllerBytes, Buffer.from('\n// dirty tool input\n')]));
  assert.equal(preview().ok, false, 'uncommitted bundle edits cannot recover evidence');
  write(workspace, '.gdd-controller/lib/core.mjs', controllerBytes);
  for (const [path, text] of [
    ['case.test.mjs', '\n// product changed\n'],
    ['package.json', '\n '],
    ['package-lock.json', '{}'],
    ['vitest.config.mjs', 'export default {};'],
    ['.gdd-controller/lib/core.mjs', '\n// unverified tool edit\n'],
    ['.gdd-controller/manifests/bundle.json', '{}'],
    ['.gdd-source.json', '{"process_source":".gdd-controller"}'],
    ['.agents/skills/custom/SKILL.md', 'adopter owned surface'],
    ['.github/workflows/app.yml', '\n# Changed application CI\n'],
    ['.gdd-controller/manifests/bundle-workflow.yml', '\n# Forged optional proof\n'],
    ['.gdd-controller/manifests/bundle-files.json', '{}'],
    ['.gdd-app/test/adopter.test.mjs', '\n// Changed adopter check\n'],
    ['.gdd-app/.local/activity.jsonl', '\n{}\n'],
    ['.gdd-controller/unknown-input.mjs', 'unknown form'],
    ...(workflow === 'complete' ? [] : [['.github/workflows/gdd.yml', '\n# Changed adopter CI\n']]),
  ]) {
    const original = (() => { try { return readFileSync(join(workspace, path)); } catch (error) { if (error.code === 'ENOENT') return Buffer.alloc(0); throw error; } })();
    write(workspace, path, path.endsWith('bundle.json') || path.endsWith('bundle-files.json') ? text : Buffer.concat([original, Buffer.from(text)]));
    commit(workspace, 'reject changed input ' + path);
    if (path === '.gdd-source.json') {
      assert.throws(() => recoverLegacyVitest(workspace, JSON.parse(baselineRun), {}, path => path.startsWith('.gdd/')), /application or shared configuration|process-source/);
      assert.equal(preview().ok, false);
    } else assert.equal(preview().code, 'test_legacy_recovery_unavailable', path);
    git(workspace, 'reset', '--hard', installed);
  }
  // A forged old manifest cannot turn arbitrary tool history into an upgrade.
  const oldManifest = JSON.parse(git(workspace, 'show', baseline + ':.gdd-controller/manifests/bundle.json'));
  oldManifest.content_digest.value = '0'.repeat(64);
  write(workspace, '.gdd-controller/manifests/bundle.json', JSON.stringify(oldManifest));
  commit(workspace, 'unverified bundle identity');
  assert.equal(preview().code, 'test_legacy_recovery_unavailable');
  git(workspace, 'reset', '--hard', installed);
  rmSync(join(workspace, '.gdd-controller/capabilities/clarify/README.md'));
  commit(workspace, 'missing nonoptional controller file');
  assert.equal(preview().code, 'test_legacy_recovery_unavailable');
  git(workspace, 'reset', '--hard', installed);
  const combined = run(workspace, args, true);
  assert.equal(combined.passed, true, JSON.stringify(combined));
  const invocation = combined.groups[0].invocations[0];
  assert.equal(invocation.native_fresh.tests.filter(item => item.outcome === 'pass').length, 1);
  assert.equal(invocation.native_fresh.tests.find(item => item.outcome === 'pass').name, 'bad [literal]');
  assert.equal(invocation.rerun_of.run_id, failed.id);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--summary', 'Fixture criterion checked'], true).ok, true);
  assert.equal(run(workspace, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--producer', 'fixture coder', '--certifier', 'fixture reviewer', '--manual', '--approved-by', 'Rodney Willis', '--basis', 'verified', '--summary', 'Fixture closure proof'], true).ok, true);
  const close = () => run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json'], true);
  assert.equal(close().ok, true, JSON.stringify(close()));
  assert.notEqual(run(workspace, ['goal', 'close', '--goal', goal, '--dry-run', '--json'], true, { GDD_UPGRADE_CHANGED_ENVIRONMENT: 'yes' }).ok, true, 'fresh retry environment remains bound');
  const input = readFileSync(join(workspace, 'package.json'));
  write(workspace, 'package.json', Buffer.concat([input, Buffer.from('\n')]));
  assert.notEqual(close().ok, true, 'fresh retry inputs remain bound');
  write(workspace, 'package.json', input);
  const log = readFileSync(join(workspace, failed.log));
  write(workspace, failed.log, Buffer.concat([log, Buffer.from('\ntampered')]));
  assert.equal(close().code, 'test_run_unreadable');
  write(workspace, failed.log, log);
  assert.equal(run(workspace, ['goal', 'close', '--goal', goal, '--json'], true).ok, true);
});
}

// verifies: B-93c406a3
test('real Markado retained baseline reconstructs exactly the genuine 11.0.0 archive digest', { skip: !process.env.GDD_MARKADO_BASELINE || !process.env.GDD_OLD_BUNDLE }, () => {
  const workspace = process.env.GDD_MARKADO_BASELINE;
  const archive = readZip(process.env.GDD_OLD_BUNDLE);
  const { prefixes, files } = distributionPathPrefixes(processRoot);
  const owns = path => files.includes(path) || prefixes.some(prefix => path.startsWith(prefix));
  const verified = retainedBundle(workspace, '558a8a08', owns);
  assert.equal(verified.reconstructed, true);
  assert.equal(verified.workflow, null);
  assert.equal(verified.manifest.content_digest.value, contentDigest(archive));
  assert.equal(verified.manifest.version, '11.0.0');
  assert.deepEqual(Object.keys(verified.adopterInputs).sort(), ['.gdd-app/.local/activity.jsonl', '.gdd-app/test/parity.test.mjs']);
  assert.deepEqual(readFileSync(join(processRoot, 'compat/gdd-workflow-11.0.0.yml')), archive['.github/workflows/gdd.yml']);
});

// verifies: B-a5f20cf6, B-93c406a3
test('modern retry snapshots accept only verified bundle transitions with exact inputs and modes', t => {
  const workspace = fixtureDir('gdd-modern-upgrade-');
  const archives = fixtureDir('gdd-modern-archives-');
  t.after(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(archives, { recursive: true, force: true }); });
  git(workspace, 'init', '--quiet');
  git(workspace, 'config', 'user.email', 'fixture@example.invalid');
  git(workspace, 'config', 'user.name', 'Fixture');
  git(workspace, 'config', 'core.autocrlf', 'false');
  write(workspace, 'app.mjs', 'export default 1;\n');
  write(workspace, '.gitignore', 'ignored.input\n');
  write(workspace, 'ignored.input', 'unchanged');
  const files = assembleBundle(processRoot);
  const manifest = { schema_version: '1.0', name: 'gdd', version: '13.0.0', previous_version: '12.0.0',
    source_commit: null, source_dirty: false, content_digest: { algorithm: 'sha256', value: '0'.repeat(64) },
    contract_digest: '0'.repeat(64), contract_diff: { required_bump: 'patch', added: [], removed: [], changed: [] } };
  const install = version => {
    manifest.version = version;
    files['.gdd-controller/manifests/bundle.json'] = Buffer.from(JSON.stringify(manifest));
    manifest.content_digest.value = contentDigest(files);
    files['.gdd-controller/manifests/bundle.json'] = Buffer.from(JSON.stringify(manifest));
    const archive = join(archives, version + '.zip');
    writeZip(archive, files);
    assert.equal(run(workspace, ['install', '--target', workspace, '--from', archive]).ok, true);
    commit(workspace, 'install ' + version);
  };
  install('13.0.0');
  let goal, passing;
  if (process.env.GDD_VITEST_CLI) {
    assert.equal(run(workspace, ['init'], true).ok, true);
    goal = run(workspace, ['goal', 'start', '--title', 'passing upgrade', '--outcome', 'retain complete passes', '--success', 'tests pass', '--legacy-source', 'fixture', '--approved-by', 'Test Approver'], true).goal_id;
    write(workspace, 'package.json', JSON.stringify({ type: 'module', scripts: { test: expandCommand('node {files}', { files: [process.env.GDD_VITEST_CLI], titles: [] }) + ' run case.test.mjs --globals --maxWorkers=1' } }));
    write(workspace, 'case.test.mjs', "import { readdirSync } from 'node:fs';\ntest('executes only once', () => expect(readdirSync('.gdd/test-runs').filter(p => p.endsWith('.json')).length).toBe(0));\n");
    assert.equal(run(workspace, ['test', 'configure', '--pattern', '**/*.test.mjs', '--coarse-command', 'npm test', '--results', 'exit', '--approved-by', 'fixture'], true).ok, true);
    commit(workspace, 'once-only application suite');
    passing = run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], true);
    assert.equal(passing.passed, true, JSON.stringify(passing));
  }
  const snapshot = () => testInputSnapshot(workspace, path => path.startsWith('.gdd/'));
  const previous = { commit: git(workspace, 'rev-parse', 'HEAD'), inputs: snapshot() };
  assert.ok(previous.inputs);
  files['.gdd-controller/lib/core.mjs'] = Buffer.concat([files['.gdd-controller/lib/core.mjs'], Buffer.from('\n// Verified version transition fixture\n')]);
  install('13.0.1');
  const current = snapshot();
  assert.deepEqual(nativeUpgradeInputs(workspace, previous, current), current);
  if (passing) {
    const args = ['test', 'run', '--goal', goal, '--mode', 'coarse', '--rerun-failed'];
    const preview = () => run(workspace, [...args, '--dry-run'], true);
    assert.deepEqual(preview().groups[0].invocations[0].native_selection, { parent_run: passing.id, tests: [], processes: 0, retained: true });
    assert.equal(run(workspace, [...args, '--dry-run'], true, { GDD_CHANGED_INPUT_ENV: 'yes' }).code, 'test_rerun_stale');
    const input = readFileSync(join(workspace, 'case.test.mjs'));
    write(workspace, 'case.test.mjs', Buffer.concat([input, Buffer.from('\n')]));
    assert.equal(preview().code, 'test_rerun_stale');
    write(workspace, 'case.test.mjs', input);
    const retained = run(workspace, args, true);
    assert.equal(retained.passed, true, JSON.stringify(retained));
    assert.equal(retained.groups[0].invocations[0].reused_from.run_id, passing.id);
    const root = join(workspace, '.gdd/goals', goal);
    const graph = JSON.parse(readFileSync(join(root, 'graph.json'), 'utf8'));
    const events = readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(text => JSON.parse(text));
    assert.ok(authenticatedGoalRun({ workspace, processRoot }, { goalId: goal, graph, events }, graph.nodes.find(node => node.attributes?.run_id === retained.id)));
    assert.equal(run(workspace, ['test', 'run', '--goal', goal, '--mode', 'coarse'], true).passed, false, 'ordinary fresh runs still execute after success');
  }
  const retainedRevision = git(workspace, 'rev-parse', 'HEAD');
  const unchanged = nativeUpgradeInputs(workspace, previous, previous.inputs);
  assert.deepEqual(unchanged, previous.inputs);
  for (const path of ['app.mjs', 'ignored.input', '.gdd-controller/unknown.mjs', '.gdd-controller/lib/core.mjs']) {
    const original = existsSync(join(workspace, path)) ? readFileSync(join(workspace, path)) : null;
    write(workspace, path, Buffer.concat([original ?? Buffer.alloc(0), Buffer.from('\n// changed input\n')]));
    assert.deepEqual(nativeUpgradeInputs(workspace, previous, snapshot()), previous.inputs, path);
    if (original) write(workspace, path, original); else rmSync(join(workspace, path));
  }
  assert.deepEqual(nativeUpgradeInputs(workspace, previous, { ...current, environment: 'changed' }), previous.inputs);
  const tool = join(workspace, '.gdd-controller/lib/core.mjs');
  chmodSync(tool, process.platform === 'win32' ? 0o444 : 0o755);
  assert.deepEqual(nativeUpgradeInputs(workspace, previous, snapshot()), previous.inputs, 'current mode differs');
  chmodSync(tool, process.platform === 'win32' ? 0o666 : 0o644);
  const forgedPrior = structuredClone(previous);
  forgedPrior.inputs.files['.gdd-controller/lib/core.mjs'] = 'forged snapshot';
  assert.deepEqual(nativeUpgradeInputs(workspace, forgedPrior, current), forgedPrior.inputs);
  assert.deepEqual(nativeUpgradeInputs(workspace, previous, current), current);
  files['.gdd-controller/lib/core.mjs'] = Buffer.concat([files['.gdd-controller/lib/core.mjs'], Buffer.from('\n// Later verified upgrade\n')]);
  install('13.0.2');
  assert.deepEqual(nativeUpgradeInputs(workspace, previous, current, retainedRevision), current, 'historical retry verifies its own bundle revision');
  assert.deepEqual(nativeUpgradeInputs(workspace, previous, current), previous.inputs, 'old snapshot cannot stand for the newest bundle');
});
