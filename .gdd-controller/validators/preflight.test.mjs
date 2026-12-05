// Process designer: Rodney Willis
// Preflight checks (gdd preflight), session-first certify run ordering (B-9da8d4a1),
// and release verify preflight with planned-restatement awareness (B-a8eeb99f).
import { fixtureDir } from './fixture-temp.mjs';
import { fixtureControllerArgs } from './session-fixture.mjs';
import { finishFixtureReview, reportInvocation } from './certification-fixture.mjs';
import { repoKind } from '../lib/bundle.mjs';
import { narrowBehaviorOverlap } from '../lib/narrowing.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const processRoot = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const controller = join(processRoot, 'gdd.mjs');
const reporter = new URL('../lib/node-test-reporter.mjs', import.meta.url).href;
const FIXTURE_NONE = ['--input-form', 'none|preflight fixtures accept no external input forms'];

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    },
  }).trim();
}

function runRaw(workspace, args, { env = {}, useSessionFixture = true, procRoot = null } = {}) {
  const clean = { ...process.env, GDD_GATES_RUNNING: '1', ...env };
  delete clean.GDD_CERTIFICATION_CONFIG;
  delete clean.NODE_TEST_CONTEXT;
  const baseArgs = [procRoot ? join(procRoot, 'gdd.mjs') : controller, '--workspace', workspace, '--actor', 'tester', ...args];
  const fullArgs = useSessionFixture ? fixtureControllerArgs(baseArgs) : baseArgs;
  const result = spawnSync(process.execPath, fullArgs, { encoding: 'utf8', env: clean, maxBuffer: 20 * 1024 * 1024 });
  return result;
}

function runJson(workspace, args, opts = {}) {
  const result = runRaw(workspace, [...args, '--json'], opts);
  assert.ok(result.stdout, `no stdout for ${args.join(' ')}: ${result.stderr}`);
  const parsed = JSON.parse(result.stdout);
  if (args[0] === 'certify' && args[1] === 'run' && !opts.rawCertify) {
    return {
      status: result.status,
      stderr: result.stderr,
      data: finishFixtureReview(parsed, next => runJson(workspace, next, opts).data, args, workspace),
    };
  }
  return { status: result.status, stderr: result.stderr, data: parsed };
}

function makeGoalWorkspace({ emptyRegistry = false, withTestRunner = true, prefix = 'gdd-preflight-' } = {}) {
  const root = fixtureDir(prefix);
  git(root, 'init', '-q', '-b', 'main');
  assert.equal(runJson(root, ['init']).data.ok, true);
  if (withTestRunner) {
    writeFileSync(join(root, 'product.test.mjs'), "import test from 'node:test';\n// verifies: none\ntest('passes', () => {});\n");
    assert.equal(runJson(root, ['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Rodney Willis']).data.ok, true);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  const defect = runJson(root, ['behavior', 'capture', '--statement', 'Preflight reports all blockers in one pass.', '--applies-to', 'src/mod.mjs', '--defect', 'missing preflight']).data.behavior_id;
  const goal = runJson(root, ['goal', 'start', '--title', 'Preflight goal', '--outcome', 'Preflight checks run deterministically', '--success', 'All deterministic gates check together', '--from-defect', defect, ...FIXTURE_NONE, '--technical', 'Controller regression fixture for preflight checks']).data.goal_id;
  if (emptyRegistry) {
    assert.equal(runJson(root, ['test', 'registry', 'init', '--goal', goal, '--empty', '--reason', 'Fixture goal explicitly uses an empty registry']).data.ok, true);
  }
  return { root, goal, defect };
}

function makeClosedReleaseMember(root, suffix, outcomeText, extraStart = [], { amendBehavior = null, amendStatement = 'Shared rule amended cleanly.' } = {}) {
  const bStmt = `Behavior ${suffix} holds reliably.`;
  const bId = runJson(root, ['behavior', 'capture', '--statement', bStmt, '--applies-to', `src/${suffix}.mjs`, '--defect', `defect ${suffix}`]).data.behavior_id;
  const started = runJson(root, ['goal', 'start', '--title', `Member ${suffix}`, '--outcome', outcomeText, '--success', `SC ${suffix}`, '--slug', `member-${suffix}`, '--from-defect', bId, ...extraStart, ...FIXTURE_NONE, '--technical', 'Release member fixture']).data;
  assert.equal(started.ok, true, JSON.stringify(started));
  const goal = started.goal_id;
  const branch = `goal/${goal.toLowerCase()}`;
  git(root, 'checkout', '-qb', branch);
  mkdirSync(join(root, 'src'), { recursive: true });
  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', bId, '--goal', goal, '--statement', `${bStmt} Fixed.`, '--resolves-defect']).data.ok, true);
  if (amendBehavior) {
    assert.equal(runJson(root, ['behavior', 'amend', '--behavior', amendBehavior, '--goal', goal, '--statement', amendStatement]).data.ok, true);
  }
  writeFileSync(join(root, `test-${suffix}.test.mjs`), `import test from 'node:test';\n// verifies: ${bId}${amendBehavior ? `, ${amendBehavior}` : ''}\ntest('passes ${suffix}', () => {});\n`);
  writeFileSync(join(root, `src/${suffix}.mjs`), `// governs: ${bId}${amendBehavior ? `, ${amendBehavior}` : ''}\nexport function ${suffix}() { return 1; }\n`);
  assert.equal(runJson(root, ['work', 'add', '--goal', goal, '--title', `Implement ${suffix}`]).data.ok, true);
  assert.equal(runJson(root, ['work', 'start', '--goal', goal, '--node', 'WORK-0001']).data.ok, true);
  assert.equal(runJson(root, ['test', 'registry', 'init', '--goal', goal, '--empty', '--reason', 'Member uses empty registry in release fixture']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', `implement ${suffix}`);
  const wd = runJson(root, ['work', 'done', '--goal', goal, '--node', 'WORK-0001', '--changed', `src/${suffix}.mjs`, '--changed', `test-${suffix}.test.mjs`, '--claim', `Implemented ${suffix} cleanly`, '--satisfies', 'SC-0001', '--reused', 'none|Standalone fixture helper needs nothing from repository']).data;
  assert.equal(wd.ok, true, JSON.stringify(wd));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', `work done ${suffix}`);
  const tr = runJson(root, ['test', 'run', '--goal', goal]).data;
  assert.equal(tr.ok, true, JSON.stringify(tr));
  assert.equal(tr.passed, true, JSON.stringify(tr));
  assert.equal(runJson(root, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', `SC ${suffix} verified`]).data.ok, true);
  assert.equal(runJson(root, ['certify', 'configure', '--reviewer', 'rel-rev', '--invoke', reportInvocation("echo 'VERDICT: PASS'"), '--approved-by', 'Rodney Willis']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', `ready for certify ${suffix}`);
  const cert = runJson(root, ['certify', 'run', '--goal', goal]).data;
  assert.equal(cert.ok, true, JSON.stringify(cert));
  assert.equal(runJson(root, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--verdict', 'pass', '--producer', 'tester', '--certifier', 'rel-rev', '--summary', 'passed', '--basis', 'verified', '--transcript-fingerprint', cert.transcript_fingerprint]).data.ok, true);
  const closed = runJson(root, ['goal', 'close', '--goal', goal, ...(extraStart.length ? ['--unaffected-outcome', `${goal}|unrelated`] : [])]).data;
  assert.equal(closed.ok, true, JSON.stringify(closed));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', `close ${suffix}`);
  git(root, 'checkout', '-q', 'main');
  git(root, 'merge', '--no-ff', '-qm', `merge ${suffix}`, branch);
  git(root, 'branch', '-d', branch);
  assert.equal(runJson(root, ['goal', 'land', '--goal', goal]).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', `land ${suffix}`);
  return { goal, branch, behaviorId: bId };
}

// verifies: B-473384e9
test('gdd preflight accumulates multiple deterministic close blockers in one pass and keeps dirty tree as warning on registry goals', () => {
  const { root, goal, defect } = makeGoalWorkspace({ emptyRegistry: false });
  assert.equal(runJson(root, ['test', 'registry', 'init', '--goal', goal, '--test', 'product.test.mjs::passes']).data.ok, true);
  assert.equal(runJson(root, ['work', 'add', '--goal', goal, '--title', 'Open work blocker']).data.ok, true);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/mod.mjs'), 'export function unclaimed() { return 42; }\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'unclassified and pending');
  // Also make checkout dirty after commit.
  writeFileSync(join(root, 'scratch.txt'), 'uncommitted note\n');

  const res = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(res.status, 1);
  assert.equal(res.data.ok, false);
  assert.equal(res.data.code, 'preflight_failed');
  assert.equal(res.data.scope, 'goal');
  assert.equal(res.data.mode, 'close');
  const blockerCodes = res.data.blockers.map(b => b.code);
  assert.ok(blockerCodes.includes('tests_pending'), JSON.stringify(res.data.blockers));
  assert.ok(blockerCodes.includes('declaration_unclassified'), JSON.stringify(res.data.blockers));
  assert.ok(blockerCodes.includes('no_behavior_delta'), JSON.stringify(res.data.blockers));
  assert.ok(blockerCodes.includes('completion_not_satisfied'), JSON.stringify(res.data.blockers));
  // Open work and unresolved defect are both reported in blockers.
  const auditChecks = res.data.blockers.filter(b => b.code === 'completion_not_satisfied').map(b => b.details.check_id);
  assert.ok(auditChecks.includes('work_terminal'), JSON.stringify(auditChecks));
  assert.ok(auditChecks.includes('from_defect_resolution'), JSON.stringify(auditChecks));
  // Dirty working tree on registry-backed goal is non-blocking warning, never blocker.
  assert.ok(!blockerCodes.includes('dirty_working_tree'));
  assert.equal(res.data.warnings.some(w => w.code === 'dirty_working_tree'), true, JSON.stringify(res.data.warnings));

  // Clear every deterministic blocker cleanly, keeping only a non-blocking dirty file.
  writeFileSync(join(root, 'src/mod.mjs'), `// governs: ${defect}\nexport function unclaimed() { return 42; }\n`);
  writeFileSync(join(root, 'product.test.mjs'), `import test from 'node:test';\n// verifies: ${defect}\ntest('passes', () => {});\n`);
  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', defect, '--goal', goal, '--statement', 'Preflight reports every deterministic blocker in one pass.', '--resolves-defect']).data.ok, true);
  assert.equal(runJson(root, ['work', 'start', '--goal', goal, '--node', 'WORK-0001']).data.ok, true);
  git(root, 'add', 'src/mod.mjs', 'product.test.mjs');
  git(root, 'commit', '-qm', 'fix mod');
  assert.equal(runJson(root, ['work', 'done', '--goal', goal, '--node', 'WORK-0001', '--changed', 'src/mod.mjs', '--changed', 'product.test.mjs', '--claim', 'Fixed mod with anchor', '--satisfies', 'SC-0001', '--reused', 'none|Simple standalone fixture export']).data.ok, true);
  assert.equal(runJson(root, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'verified']).data.ok, true);
  assert.equal(runJson(root, ['test', 'run', '--goal', goal]).data.ok, true);
  // Add an extra untracked file to test dirty warning without failing exit 0.
  writeFileSync(join(root, 'advisory.tmp'), 'ok\n');
  const passRes = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(passRes.status, 0, JSON.stringify(passRes.data));
  assert.equal(passRes.data.ok, true);
  assert.equal(passRes.data.blockers.length, 0);
  assert.equal(passRes.data.warnings.some(w => w.code === 'dirty_working_tree'), true);
  assert.equal(passRes.data.checks.dirty, 'warn');
  assert.equal(passRes.data.checks.behavior_gates, 'pass');
});

// verifies: B-473384e9
test('gdd preflight detects drifted surfaces and stale contract.json in process_source repos', () => {
  const root = fixtureDir('gdd-preflight-ps-');
  const procCopy = join(root, '.gdd-controller');
  cpSync(processRoot, procCopy, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gdd-source.json'), JSON.stringify({ process_source: '.gdd-controller' }));
  assert.equal(runJson(root, ['init'], { procRoot: procCopy }).data.ok, true);
  assert.equal(runJson(root, ['surfaces', 'build'], { procRoot: procCopy }).data.ok, true);
  assert.equal(runJson(root, ['contract', '--write'], { procRoot: procCopy }).data.ok, true);
  const defect = runJson(root, ['behavior', 'capture', '--statement', 'Process source preflight stays fresh.', '--defect', 'stale check'], { procRoot: procCopy }).data.behavior_id;
  const goal = runJson(root, ['goal', 'start', '--title', 'PS preflight', '--outcome', 'PS stays clean', '--success', 'Zero drift', '--from-defect', defect, ...FIXTURE_NONE, '--technical', 'Process source fixture'], { procRoot: procCopy }).data.goal_id;
  assert.equal(runJson(root, ['test', 'registry', 'init', '--goal', goal, '--empty', '--reason', 'No tests needed in process_source fixture'], { procRoot: procCopy }).data.ok, true);
  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', defect, '--goal', goal, '--statement', 'Process source preflight checks surfaces and contract.', '--resolves-defect'], { procRoot: procCopy }).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'ps init');

  // Drift one rendered surface and stale checked-in contract.json.
  writeFileSync(join(root, '.claude/commands/preflight.md'), 'drifted\n');
  writeFileSync(join(procCopy, 'manifests/contract.json'), JSON.stringify({ stale: true }) + '\n');
  const res = runJson(root, ['preflight', '--goal', goal], { procRoot: procCopy });
  assert.equal(res.status, 1);
  const codes = res.data.blockers.map(b => b.code);
  assert.ok(codes.includes('surfaces_stale'), JSON.stringify(res.data.blockers));
  assert.ok(codes.includes('contract_stale'), JSON.stringify(res.data.blockers));
});

// verifies: B-473384e9
test('gdd preflight closed-form refusals reject unknown flags, conflicting targets, and conflicted .gdd state', () => {
  const { root, goal } = makeGoalWorkspace({ emptyRegistry: true });
  const badFlag = runJson(root, ['preflight', '--goal', goal, '--unrecognized-option']);
  assert.equal(badFlag.status, 1);
  assert.equal(badFlag.data.code, 'unknown_flag');

  const rel = runJson(root, ['release', 'create', '--name', 'R', '--goal', goal]).data.release_id;
  const bothTargets = runJson(root, ['preflight', '--goal', goal, '--release', rel]);
  assert.equal(bothTargets.status, 1);
  assert.equal(bothTargets.data.code, 'invalid_value');

  // Inject conflict markers into events.jsonl and assert state_file_conflicted propagates.
  const eventsPath = join(root, '.gdd/goals', goal, 'events.jsonl');
  writeFileSync(eventsPath, `${readFileSync(eventsPath, 'utf8')}<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> branch\n`);
  const conflicted = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(conflicted.status, 1);
  assert.equal(conflicted.data.code, 'state_file_conflicted');
});

// verifies: B-9da8d4a1
test('certify run enforces session timing (checkpoint_due, checkpoint_waiting, session_busy) ahead of dispatch, failing-before, and close gates while allowing Phase 2 adjudication', () => {
  const { root, goal, defect } = makeGoalWorkspace({ emptyRegistry: false });
  const marker = join(root, 'reviewer-invoked');
  assert.equal(runJson(root, ['certify', 'configure', '--reviewer', 'order-check', '--invoke', reportInvocation(`touch '${marker.replaceAll('\\', '/')}'; echo 'VERDICT: PASS'`), '--approved-by', 'Rodney Willis']).data.ok, true);
  // Leave registry missing, code unclassified, AND add a failing-before criterion so all pre-change and close gates are red.
  assert.equal(runJson(root, ['goal', 'amend', '--goal', goal, '--success', 'Regression check fails without `product.test.mjs`', '--approved-by', 'Rodney Willis']).data.ok, true);
  writeFileSync(join(root, 'a.mjs'), 'export const x = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'dirty gates');

  assert.equal(runJson(root, ['checkpoint', 'configure', '--interval-seconds', '60', '--approved-by', 'Rodney Willis', '--now', '2026-12-01T11:59:00Z'], { useSessionFixture: false }).data.ok, true);
  const start = runJson(root, ['session', 'start', '--goal', goal, '--approved-by', 'Rodney Willis', '--now', '2026-12-01T12:00:00Z'], { useSessionFixture: false }).data;
  assert.equal(start.ok, true, JSON.stringify(start));
  const sessionId = start.session?.session_id || start.session?.id || start.session_id || start.id;
  assert.ok(sessionId, JSON.stringify(start));

  // Past interval -> checkpoint_due MUST refuse ahead of registry_missing / declaration_unclassified / no_behavior_delta.
  const dueRes = runJson(root, ['certify', 'run', '--goal', goal, '--now', '2026-12-01T12:05:00Z'], { useSessionFixture: false, rawCertify: true });
  assert.equal(dueRes.status, 1);
  assert.equal(dueRes.data.code, 'checkpoint_due', JSON.stringify(dueRes.data));
  assert.equal(existsSync(marker), false);

  // Open pending person-routed decision after 120s working time -> checkpoint_due STILL beats human_decision_required!
  const dec = runJson(root, ['decide', 'request', '--goal', goal, '--question', 'Proceed with change?', '--option', 'yes', '--option', 'no', '--trigger', 'destructive_or_irreversible_effect', '--now', '2026-12-01T12:02:00Z'], { useSessionFixture: false }).data;
  assert.equal(dec.ok, true, JSON.stringify(dec));
  const dueOverDecision = runJson(root, ['certify', 'run', '--goal', goal, '--now', '2026-12-01T12:05:00Z'], { useSessionFixture: false, rawCertify: true });
  assert.equal(dueOverDecision.data.code, 'checkpoint_due', JSON.stringify(dueOverDecision.data));

  // Record checkpoint -> checkpoint_waiting beats both human_decision_required and close gates.
  const rep = runJson(root, ['session', 'report', '--session', sessionId, '--now', '2026-12-01T12:05:01Z'], { useSessionFixture: false }).data;
  assert.equal(rep.ok, true, JSON.stringify(rep));
  const waitingRes = runJson(root, ['certify', 'run', '--goal', goal, '--now', '2026-12-01T12:05:02Z'], { useSessionFixture: false, rawCertify: true });
  assert.equal(waitingRes.data.code, 'checkpoint_waiting', JSON.stringify(waitingRes.data));
  assert.equal(existsSync(marker), false);

  // Resume session & test genuine active_action (session_busy) while another controller action runs.
  const res = runJson(root, ['session', 'resume', '--session', sessionId, '--approved-by', 'Rodney Willis', '--interval-seconds', '600', '--now', '2026-12-01T12:05:03Z'], { useSessionFixture: false }).data;
  assert.equal(res.ok, true, JSON.stringify(res));
  // Use a real --work certify run holding a 2s sleeper while an overlapping goal certify run hits session_busy!
  const busyWorkspace = makeGoalWorkspace({ emptyRegistry: true, prefix: 'gdd-preflight-busy-' });
  const holdFlag = join(busyWorkspace.root, 'busy-started');
  const stopFlag = join(busyWorkspace.root, 'busy-stop');
  assert.equal(runJson(busyWorkspace.root, ['work', 'add', '--goal', busyWorkspace.goal, '--title', 'Busy item']).data.ok, true);
  assert.equal(runJson(busyWorkspace.root, ['work', 'start', '--goal', busyWorkspace.goal, '--node', 'WORK-0001']).data.ok, true);
  const holdScript = join(busyWorkspace.root, 'sleeper.mjs');
  const holdTimeoutMs = process.platform === 'win32' ? 60000 : 5000;
  writeFileSync(holdScript, `import { existsSync, writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(holdFlag)}, '1'); const stopAt = Date.now() + ${holdTimeoutMs}; const t = setInterval(() => { if (existsSync(${JSON.stringify(stopFlag)}) || Date.now() >= stopAt) { clearInterval(t); console.log('VERDICT: FAIL'); process.exit(0); } }, 50);`);
  const cfgBusy = runJson(busyWorkspace.root, ['certify', 'configure', '--reviewer', 'sleeper', '--invoke', `node ${holdScript.replaceAll('\\', '/')} {brief}`, '--approved-by', 'Rodney Willis']).data;
  assert.equal(cfgBusy.ok, true, JSON.stringify(cfgBusy));
  assert.equal(runJson(busyWorkspace.root, ['checkpoint', 'configure', '--interval-seconds', '600', '--approved-by', 'Rodney Willis', '--now', '2026-12-01T12:00:00Z'], { useSessionFixture: false }).data.ok, true);
  assert.equal(runJson(busyWorkspace.root, ['session', 'start', '--goal', busyWorkspace.goal, '--approved-by', 'Rodney Willis', '--now', '2026-12-01T12:00:01Z'], { useSessionFixture: false }).data.ok, true);
  const childEnv = { ...process.env, GDD_GATES_RUNNING: '1' };
  delete childEnv.GDD_CERTIFICATION_CONFIG;
  delete childEnv.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [controller, '--workspace', busyWorkspace.root, '--actor', 'tester', 'certify', 'run', '--goal', busyWorkspace.goal, '--work', 'WORK-0001', '--now', '2026-12-01T12:00:02Z', '--json'], {
    stdio: 'ignore',
    env: childEnv,
  });
  const deadline = Date.now() + (process.platform === 'win32' ? 60000 : 10000);
  const waitBuf = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(holdFlag) && Date.now() < deadline) Atomics.wait(waitBuf, 0, 0, 50);
  assert.equal(existsSync(holdFlag), true, 'background certify run started');
  const busyRes = runJson(busyWorkspace.root, ['certify', 'run', '--goal', busyWorkspace.goal, '--now', '2026-12-01T12:02:00Z'], { useSessionFixture: false, rawCertify: true });
  writeFileSync(stopFlag, '1');
  let childExited = false;
  child.once('exit', () => { childExited = true; });
  child.kill('SIGTERM');
  const exitDeadline = Date.now() + 3000;
  while (!childExited && child.exitCode === null && Date.now() < exitDeadline) Atomics.wait(waitBuf, 0, 0, 50);
  if (child.exitCode === null) child.kill('SIGKILL');
  Atomics.wait(waitBuf, 0, 0, 100);
  assert.equal(busyRes.data.code, 'session_busy', JSON.stringify(busyRes.data));
  assert.equal(existsSync(marker), false);

  // Test two-phase certification works cleanly on Phase 2 even while prior review finding remains open for assessment!
  const p2 = makeGoalWorkspace({ emptyRegistry: false, prefix: 'gdd-preflight-p2-' });
  assert.equal(runJson(p2.root, ['behavior', 'amend', '--behavior', p2.defect, '--goal', p2.goal, '--statement', 'Phase 2 works with open review finding.', '--resolves-defect']).data.ok, true);
  mkdirSync(join(p2.root, 'src'), { recursive: true });
  writeFileSync(join(p2.root, 'src/ok.mjs'), `// governs: ${p2.defect}\nexport const ok = true;\n`);
  writeFileSync(join(p2.root, 'product.test.mjs'), `import test from 'node:test';\n// verifies: ${p2.defect}\ntest('passes', () => {});\n`);
  assert.equal(runJson(p2.root, ['work', 'add', '--goal', p2.goal, '--title', 'Add ok']).data.ok, true);
  assert.equal(runJson(p2.root, ['work', 'start', '--goal', p2.goal, '--node', 'WORK-0001']).data.ok, true);
  assert.equal(runJson(p2.root, ['test', 'registry', 'init', '--goal', p2.goal, '--test', 'product.test.mjs::passes']).data.ok, true);
  git(p2.root, 'add', '-A');
  git(p2.root, 'commit', '-qm', 'ok');
  assert.equal(runJson(p2.root, ['test', 'run', '--goal', p2.goal]).data.ok, true);
  const wdP2 = runJson(p2.root, ['work', 'done', '--goal', p2.goal, '--node', 'WORK-0001', '--changed', 'src/ok.mjs', '--changed', 'product.test.mjs', '--claim', 'Added ok export cleanly with behavior anchor', '--satisfies', 'SC-0001', '--reused', 'none|Standalone Phase 2 fixture needs no reuse']).data;
  assert.equal(wdP2.ok, true, JSON.stringify(wdP2));
  assert.equal(runJson(p2.root, ['evidence', 'record', '--goal', p2.goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'ok']).data.ok, true);
  git(p2.root, 'add', '-A');
  git(p2.root, 'commit', '-qm', 'work done');
  const reviewerRoot = fixtureDir('gdd-preflight-p2-rev-');
  const scriptPath = join(reviewerRoot, 'two-phase-reviewer.mjs');
  const fixtureOutUrl = new URL('../test-support/certification-fixture-output.mjs', import.meta.url).href;
  writeFileSync(scriptPath, `
import { readFileSync } from 'node:fs';
import { fixtureReport } from ${JSON.stringify(fixtureOutUrl)};
const brief = readFileSync(process.argv[2], 'utf8');
const req = JSON.parse(brief.match(/Report request:\\n([^\\n]+)/)[1]);
process.stdout.write(fixtureReport(brief, { fail: req.phase === 'review' }));
`);
  assert.equal(runJson(p2.root, ['certify', 'configure', '--reviewer', 'two-phase', '--invoke', `node ${scriptPath.replaceAll('\\', '/')} {brief}`, '--approved-by', 'Rodney Willis']).data.ok, true);
  // Phase 1 review imports FIND-0001 and returns adjudication_required.
  const r1 = runJson(p2.root, ['certify', 'run', '--goal', p2.goal], { rawCertify: true }).data;
  assert.equal(r1.result, 'adjudication_required', JSON.stringify(r1));
  // Coder resolves FIND-0001; preflight(mode: 'certify') must NOT block Phase 2 assessment even with open review artifacts!
  const resFind = runJson(p2.root, ['finding', 'resolve', '--goal', p2.goal, '--node', r1.finding_ids[0], '--resolution', 'Fixed simulated failure in Phase 1 review', '--evidence', 'node probe.mjs']).data;
  assert.equal(resFind.ok, true, JSON.stringify(resFind));
  const r2 = runJson(p2.root, ['certify', 'run', '--goal', p2.goal], { rawCertify: true }).data;
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(r2.verdict, 'PASS');
});

// verifies: B-8d4fc5be, B-a8eeb99f
test('release verify evaluates preflight before starting test runner and permits planned release restatements', () => {
  const root = fixtureDir('gdd-preflight-rel-');
  const suiteMarker = join(root, 'suite-ran');
  git(root, 'init', '-q', '-b', 'main');
  assert.equal(runJson(root, ['init']).data.ok, true);
  writeFileSync(join(root, 'suite.test.mjs'), "import test from 'node:test';\ntest('suite passes', () => {});\n");
  assert.equal(runJson(root, ['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--coarse-command', `node -e "require('node:fs').writeFileSync(${JSON.stringify(suiteMarker)}, 'ran')"`, '--approved-by', 'Rodney Willis']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');

  const sharedBehavior = runJson(root, ['behavior', 'capture', '--statement', 'Shared rule before amendment.', '--applies-to', 'src/a.mjs']).data.behavior_id;
  const memberB = makeClosedReleaseMember(root, 'b', 'Member B closes cleanly');
  const memberA = makeClosedReleaseMember(root, 'a', 'Member A amends shared', [], { amendBehavior: sharedBehavior });
  const relRes = runJson(root, ['release', 'create', '--name', 'Preflight Batch', '--goal', memberA.goal, '--goal', memberB.goal]).data;
  assert.equal(relRes.ok, true, JSON.stringify(relRes));
  const rel = relRes.release_id;
  git(root, 'checkout', '-qb', relRes.release.branch);
  assert.equal(runJson(root, ['goal', 'land', '--goal', memberA.goal]).data.ok, true);
  assert.equal(runJson(root, ['goal', 'land', '--goal', memberB.goal]).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'land release members');

  // Test 1: dirty tree fails BEFORE test runner executes or RUN-*.json is written!
  writeFileSync(join(root, 'untracked.txt'), 'dirty\n');
  const dirtyPf = runJson(root, ['preflight', '--release', rel]);
  assert.equal(dirtyPf.status, 1);
  assert.ok(dirtyPf.data.blockers.some(b => b.code === 'dirty_working_tree'), JSON.stringify(dirtyPf.data.blockers));
  const runsBefore = existsSync(join(root, '.gdd/test-runs')) ? readdirSync(join(root, '.gdd/test-runs')) : [];
  const verifyDirty = runJson(root, ['release', 'verify', '--release', rel, '--summary', 'Full suite']);
  assert.equal(verifyDirty.status, 1);
  assert.equal(verifyDirty.data.code, 'full_run_unreadable');
  assert.equal(existsSync(suiteMarker), false);
  const runsAfter = existsSync(join(root, '.gdd/test-runs')) ? readdirSync(join(root, '.gdd/test-runs')) : [];
  assert.equal(runsAfter.length, runsBefore.length);
  rmSync(join(root, 'untracked.txt'), { force: true });

  // Test 2: planned release restatement owned by memberA is allowed in preflight,
  // whereas an amendment by a non-member goal refuses constraint_wording_stale!
  const relBranch = relRes.release.branch;
  const cBeh = runJson(root, ['behavior', 'capture', '--statement', 'Behavior C original.', '--applies-to', 'src/c.mjs']).data.behavior_id;
  const kcDefect = runJson(root, ['behavior', 'capture', '--statement', 'Keep C defect.', '--applies-to', 'src/kc.mjs', '--defect', 'keep c defect']).data.behavior_id;
  const dBeh = runJson(root, ['behavior', 'capture', '--statement', 'Behavior D original.', '--applies-to', 'src/d.mjs']).data.behavior_id;
  const kdDefect = runJson(root, ['behavior', 'capture', '--statement', 'Keep D defect target.', '--applies-to', 'src/kd.mjs', '--defect', 'keep d defect']).data.behavior_id;
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'seed cBeh and dBeh');

  // Create Keep C on a separate branch before memberA amends cBeh, then merge it in so Keep C carries the stale quote.
  git(root, 'checkout', '-qb', 'branch-keep-c');
  const keepC = runJson(root, ['goal', 'start', '--title', 'Keep C', '--outcome', 'Keeps C', '--success', 'C kept', '--from-defect', kcDefect, '--preserves', cBeh, ...FIXTURE_NONE, '--technical', 'Restatement target fixture']).data;
  assert.equal(keepC.ok, true, JSON.stringify(keepC));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'keepC preserves original cBeh');
  git(root, 'checkout', '-q', relBranch);

  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', cBeh, '--goal', memberA.goal, '--statement', 'Behavior C amended by release member.']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'memberA amends cBeh');
  git(root, 'merge', '--no-ff', '-X', 'ours', '-qm', 'merge keepC', 'branch-keep-c');
  git(root, 'branch', '-d', 'branch-keep-c');

  const pfRestatable = runJson(root, ['preflight', '--release', rel]);
  assert.ok(!pfRestatable.data.blockers.some(b => b.code === 'constraint_wording_stale'), JSON.stringify(pfRestatable.data.blockers));

  // Create Keep D on a separate branch before outsider amends dBeh, then merge Keep D in -> unrestatable constraint_wording_stale!
  git(root, 'checkout', '-qb', 'branch-keep-d');
  const keepD = runJson(root, ['goal', 'start', '--title', 'Keep D', '--outcome', 'Keeps D', '--success', 'D kept', '--from-defect', kdDefect, '--preserves', dBeh, ...FIXTURE_NONE, '--technical', 'Unrestatable target fixture']).data;
  assert.equal(keepD.ok, true, JSON.stringify(keepD));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'keepD preserves original dBeh');
  git(root, 'checkout', '-q', relBranch);

  const outDefect = runJson(root, ['behavior', 'capture', '--statement', 'Outsider behavior.', '--applies-to', 'src/out.mjs', '--defect', 'outsider defect']).data.behavior_id;
  const outRes = runJson(root, ['goal', 'start', '--title', 'Outsider', '--outcome', 'Outsider amends D', '--success', 'Done', '--from-defect', outDefect, ...FIXTURE_NONE, '--technical', 'Outsider non-member goal amends preserved behavior']).data;
  assert.equal(outRes.ok, true, JSON.stringify(outRes));
  const outsider = outRes.goal_id;
  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', dBeh, '--goal', outsider, '--statement', 'Behavior D amended by outsider.']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'outsider amends dBeh');
  git(root, 'merge', '--no-ff', '-X', 'ours', '-qm', 'merge keepD', 'branch-keep-d');
  git(root, 'branch', '-d', 'branch-keep-d');

  const pfStale = runJson(root, ['preflight', '--release', rel]);
  assert.ok(pfStale.data.blockers.some(b => b.code === 'constraint_wording_stale'), JSON.stringify(pfStale.data.blockers));
  const verifyStale = runJson(root, ['release', 'verify', '--release', rel, '--summary', 'Full suite']);
  assert.equal(verifyStale.status, 1);
  assert.equal(verifyStale.data.code, 'constraint_wording_stale');
  assert.equal(existsSync(suiteMarker), false);
});

// verifies: B-8d4fc5be
test('release verify refuses drifted surfaces and stale contract.json in process_source repos before starting test runner', () => {
  const root = fixtureDir('gdd-preflight-ps-rel-');
  const procCopy = join(root, '.gdd-controller');
  const suiteMarker = join(root, 'ps-suite-ran');
  cpSync(processRoot, procCopy, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gdd-source.json'), JSON.stringify({ process_source: '.gdd-controller' }));
  assert.equal(runJson(root, ['init'], { procRoot: procCopy }).data.ok, true);
  assert.equal(runJson(root, ['surfaces', 'build'], { procRoot: procCopy }).data.ok, true);
  assert.equal(runJson(root, ['contract', '--write'], { procRoot: procCopy }).data.ok, true);
  writeFileSync(join(root, 'suite.test.mjs'), "import test from 'node:test';\ntest('suite', () => {});\n");
  assert.equal(runJson(root, ['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--coarse-command', `node -e "require('node:fs').writeFileSync(${JSON.stringify(suiteMarker)}, 'ran')"`, '--approved-by', 'Rodney Willis'], { procRoot: procCopy }).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');

  const dCap = runJson(root, ['behavior', 'capture', '--statement', 'PS member works.', '--applies-to', 'src/ps.mjs', '--defect', 'defect ps'], { procRoot: procCopy }).data;
  assert.equal(dCap.ok, true, JSON.stringify(dCap));
  const dId = dCap.behavior_id;
  const gStart = runJson(root, ['goal', 'start', '--title', 'PS Member', '--outcome', 'PS passes', '--success', 'PS verified', '--slug', 'ps-m', '--from-defect', dId, ...FIXTURE_NONE, '--technical', 'Process source release verify preflight fixture'], { procRoot: procCopy }).data;
  assert.equal(gStart.ok, true, JSON.stringify(gStart));
  const gId = gStart.goal_id;
  const br = `goal/${gId.toLowerCase()}`;
  git(root, 'checkout', '-qb', br);
  mkdirSync(join(root, 'src'), { recursive: true });
  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', dId, '--goal', gId, '--statement', 'PS member fixed.', '--resolves-defect'], { procRoot: procCopy }).data.ok, true);
  writeFileSync(join(root, 'src/ps.mjs'), `// governs: ${dId}\nexport const ps = 1;\n`);
  writeFileSync(join(root, 'suite.test.mjs'), `import test from 'node:test';\n// verifies: ${dId}\ntest('suite', () => {});\n`);
  assert.equal(runJson(root, ['work', 'add', '--goal', gId, '--title', 'Fix ps'], { procRoot: procCopy }).data.ok, true);
  assert.equal(runJson(root, ['work', 'start', '--goal', gId, '--node', 'WORK-0001'], { procRoot: procCopy }).data.ok, true);
  const reg = runJson(root, ['test', 'registry', 'init', '--goal', gId, '--test', 'suite.test.mjs::suite'], { procRoot: procCopy }).data;
  assert.equal(reg.ok, true, JSON.stringify(reg));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'impl');
  const tr = runJson(root, ['test', 'run', '--goal', gId], { procRoot: procCopy }).data;
  assert.equal(tr.ok, true, JSON.stringify(tr));
  const wd = runJson(root, ['work', 'done', '--goal', gId, '--node', 'WORK-0001', '--changed', 'src/ps.mjs', '--changed', 'suite.test.mjs', '--claim', 'Fixed ps implementation and added verified anchor', '--satisfies', 'SC-0001', '--reused', 'none|Standalone PS fixture export'], { procRoot: procCopy }).data;
  assert.equal(wd.ok, true, JSON.stringify(wd));
  assert.equal(runJson(root, ['evidence', 'record', '--goal', gId, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'ok'], { procRoot: procCopy }).data.ok, true);
  assert.equal(runJson(root, ['certify', 'configure', '--reviewer', 'ps-rev', '--invoke', reportInvocation("echo 'VERDICT: PASS'"), '--approved-by', 'Rodney Willis'], { procRoot: procCopy }).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'ready');
  const cert = runJson(root, ['certify', 'run', '--goal', gId], { procRoot: procCopy }).data;
  assert.equal(cert.ok, true, JSON.stringify(cert));
  assert.equal(runJson(root, ['evidence', 'record', '--goal', gId, '--subject', gId, '--kind', 'certification', '--verdict', 'pass', '--producer', 'tester', '--certifier', 'ps-rev', '--summary', 'ok', '--basis', 'verified', '--transcript-fingerprint', cert.transcript_fingerprint], { procRoot: procCopy }).data.ok, true);
  const closed = runJson(root, ['goal', 'close', '--goal', gId], { procRoot: procCopy }).data;
  assert.equal(closed.ok, true, JSON.stringify(closed));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'close');
  git(root, 'checkout', '-q', 'main');
  git(root, 'merge', '--no-ff', '-qm', 'merge ps', br);
  git(root, 'branch', '-d', br);
  const psRelRes = runJson(root, ['release', 'create', '--name', 'PS Batch', '--goal', gId], { procRoot: procCopy }).data;
  assert.equal(psRelRes.ok, true, JSON.stringify(psRelRes));
  const rel = psRelRes.release_id;
  git(root, 'checkout', '-qb', psRelRes.release.branch);
  assert.equal(runJson(root, ['goal', 'land', '--goal', gId], { procRoot: procCopy }).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'land ps');

  // Drift surface cleanly committed -> release verify must refuse surfaces_stale before suiteMarker!
  writeFileSync(join(root, '.claude/commands/ro.md'), 'drifted\n');
  git(root, 'add', '.claude/commands/ro.md');
  git(root, 'commit', '-qm', 'drift surface');
  const surfRefused = runJson(root, ['release', 'verify', '--release', rel, '--summary', 'Full suite'], { procRoot: procCopy });
  assert.equal(surfRefused.status, 1);
  assert.equal(surfRefused.data.code, 'surfaces_stale', JSON.stringify(surfRefused.data));
  assert.equal(existsSync(suiteMarker), false);

  // Restore surfaces but stale contract.json committed -> release verify refuses contract_stale before suiteMarker!
  assert.equal(runJson(root, ['surfaces', 'build'], { procRoot: procCopy }).data.ok, true);
  writeFileSync(join(procCopy, 'manifests/contract.json'), JSON.stringify({ stale: true }) + '\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'stale contract');
  const ctrRefused = runJson(root, ['release', 'verify', '--release', rel, '--summary', 'Full suite'], { procRoot: procCopy });
  assert.equal(ctrRefused.status, 1);
  assert.equal(ctrRefused.data.code, 'contract_stale', JSON.stringify(ctrRefused.data));
  assert.equal(existsSync(suiteMarker), false);
});

// verifies: B-473384e9, B-9da8d4a1, B-8d4fc5be
test('gdd preflight, release verify, and certify run refuse close-behavior flags and preflight accumulates anchor and statement_unread gates in one pass', () => {
  const { root, goal } = makeGoalWorkspace({ prefix: 'gdd-preflight-flags-accum-' });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/existing.mjs'), '// governs: none\nexport function existing() { return 1; }\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base source');
  const bKept = runJson(root, ['behavior', 'capture', '--statement', 'existing returns one', '--applies-to', 'src/existing.mjs']).data.behavior_id;
  writeFileSync(join(root, 'src/existing.mjs'), `// governs: ${bKept}\nexport function existing() { return 1; }\n`);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'anchor kept');

  const gRes = runJson(root, ['goal', 'start', '--title', 'Accum goal', '--outcome', 'Preflight reports all anchor and statement gates together', '--success', 'Works', '--legacy-source', 'fixture', '--approved-by', 'Test Approver', ...FIXTURE_NONE, '--technical', 'Controller regression fixture']);
  assert.equal(gRes.data.ok, true, JSON.stringify(gRes.data));
  const g2 = gRes.data.goal_id;
  git(root, 'checkout', '-qb', gRes.data.branch);
  writeFileSync(join(root, 'src/existing.mjs'), `// governs: ${bKept}\nexport function existing() { return 2; }\n`);
  writeFileSync(join(root, 'src/unclassified.mjs'), 'export function extraFn() { return 3; }\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'modify anchored without statement read plus unclassified');
  const bUnanchored = runJson(root, ['behavior', 'capture', '--statement', 'existing never returns zero', '--applies-to', 'src/existing.mjs', '--goal', g2]).data.behavior_id;
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'capture unanchored');

  const pre = runJson(root, ['preflight', '--goal', g2]);
  assert.equal(pre.status, 1);
  const codes = new Set(pre.data.blockers.map(b => b.code));
  assert.ok(codes.has('declaration_unclassified'), JSON.stringify(pre.data.blockers));
  assert.ok(codes.has('behavior_unanchored'), JSON.stringify(pre.data.blockers));
  assert.ok(codes.has('behavior_overlap_unaddressed'), JSON.stringify(pre.data.blockers));
  assert.ok(codes.has('statement_unread'), JSON.stringify(pre.data.blockers));
  assert.ok(bUnanchored);

  // Close-only flags must refuse unknown_flag on preflight, certify run, and release verify.
  for (const [cmd, flag] of [
    [['preflight', '--goal', g2], '--changed'],
    [['preflight', '--goal', g2], '--unaffected'],
    [['preflight', '--goal', g2], '--unaffected-outcome'],
    [['preflight', '--goal', g2], '--statement-read'],
    [['preflight', '--goal', g2], '--deviation'],
    [['certify', 'run', '--goal', g2], '--changed'],
    [['certify', 'run', '--goal', g2], '--deviation'],
    [['release', 'verify', '--release', 'REL-none', '--summary', 'x'], '--changed'],
    [['release', 'verify', '--release', 'REL-none', '--summary', 'x'], '--statement-read'],
  ]) {
    const res = runJson(root, [...cmd, flag, 'val']);
    assert.equal(res.status, 1, `${cmd.join(' ')} ${flag}: ${JSON.stringify(res.data)}`);
    assert.equal(res.data.code, 'unknown_flag', `${cmd.join(' ')} ${flag}: ${JSON.stringify(res.data)}`);
  }
});

// verifies: B-473384e9, B-9da8d4a1
test('gdd preflight flags draft and awaiting_human goals as goal_not_closable and handles corrupt behavior catalogs cleanly', () => {
  const { root, goal } = makeGoalWorkspace({ prefix: 'gdd-preflight-status-catalog-' });
  const dec = runJson(root, ['decide', 'request', '--goal', goal, '--question', 'Approve change?', '--option', 'yes', '--option', 'no', '--trigger', 'destructive_or_irreversible_effect']).data;
  assert.equal(dec.ok, true, JSON.stringify(dec));
  const awaiting = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(awaiting.status, 1);
  assert.ok(awaiting.data.blockers.some(b => b.code === 'goal_not_closable'), JSON.stringify(awaiting.data.blockers));

  const draftGoal = 'GOAL-2026-11-draft-check';
  const gJsonPath = join(root, '.gdd/goals', goal, 'goal.json');
  const gData = JSON.parse(readFileSync(gJsonPath, 'utf8'));
  mkdirSync(join(root, '.gdd/goals', draftGoal), { recursive: true });
  writeFileSync(join(root, '.gdd/goals', draftGoal, 'goal.json'), JSON.stringify({ ...gData, id: draftGoal, status: 'draft' }, null, 2));
  const graphData = JSON.parse(readFileSync(join(root, '.gdd/goals', goal, 'graph.json'), 'utf8'));
  writeFileSync(join(root, '.gdd/goals', draftGoal, 'graph.json'), JSON.stringify({ ...graphData, goal_id: draftGoal }, null, 2));
  writeFileSync(join(root, '.gdd/goals', draftGoal, 'events.jsonl'), readFileSync(join(root, '.gdd/goals', goal, 'events.jsonl'), 'utf8').replaceAll(goal, draftGoal));
  const draftPre = runJson(root, ['preflight', '--goal', draftGoal]);
  assert.equal(draftPre.status, 1);
  assert.ok(draftPre.data.blockers.some(b => b.code === 'goal_not_closable'), JSON.stringify(draftPre.data.blockers));

  // Corrupt an anchored behavior file -> both preflight and certify run must report behavior_state_unreadable, never raw unreadable_state crash.
  const bId = runJson(root, ['behavior', 'capture', '--statement', 'helper returns ten', '--applies-to', 'src/mod.mjs']).data.behavior_id;
  assert.equal(runJson(root, ['certify', 'configure', '--reviewer', 'stub', '--invoke', `node -e "console.log('VERDICT: FAIL')" {brief}`, '--approved-by', 'Rodney Willis']).data.ok, true);
  const gCorrupt = runJson(root, ['goal', 'start', '--title', 'Corrupt catalog goal', '--outcome', 'Handles corrupt behavior cleanly', '--success', 'Works', '--legacy-source', 'fixture', '--approved-by', 'Test Approver', ...FIXTURE_NONE, '--technical', 'Corrupt catalog regression fixture']).data;
  git(root, 'checkout', '-qb', gCorrupt.branch);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/mod.mjs'), `// governs: ${bId}\nexport function mod() { return 10; }\n`);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'anchor mod');
  writeFileSync(join(root, '.gdd/behaviors', `${bId}.json`), '{ corrupt behavior json\n');
  const preCorrupt = runJson(root, ['preflight', '--goal', gCorrupt.goal_id]);
  assert.equal(preCorrupt.status, 1);
  assert.ok(preCorrupt.data.blockers.some(b => b.code === 'behavior_state_unreadable'), JSON.stringify(preCorrupt.data));
  const certCorrupt = runJson(root, ['certify', 'run', '--goal', gCorrupt.goal_id], { rawCertify: true });
  assert.equal(certCorrupt.status, 1);
  assert.equal(certCorrupt.data.code, 'behavior_state_unreadable', JSON.stringify(certCorrupt.data));
});

// verifies: B-8d4fc5be, B-473384e9
test('release verify is unaffected by unrelated checkpoint_due or checkpoint_waiting repository session state', () => {
  const root = fixtureDir('gdd-preflight-rel-session-');
  git(root, 'init', '-q', '-b', 'main');
  assert.equal(runJson(root, ['init']).data.ok, true);
  writeFileSync(join(root, 'suite.test.mjs'), "import test from 'node:test';\n// verifies: none\ntest('suite passes', () => {});\n");
  assert.equal(runJson(root, ['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' --test-name-pattern={names} {files}`, '--results', 'node', '--approved-by', 'Rodney Willis']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  const member = makeClosedReleaseMember(root, 'm', 'Member M closes cleanly');
  const memberGoal = member.goal;
  const relRes = runJson(root, ['release', 'create', '--name', 'Session Batch', '--goal', memberGoal]).data;
  assert.equal(relRes.ok, true, JSON.stringify(relRes));
  const relId = relRes.release_id;
  git(root, 'checkout', '-qb', relRes.release.branch);
  assert.equal(runJson(root, ['goal', 'land', '--goal', memberGoal]).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'land m');
  const sessionEntry = readdirSync(join(root, '.gdd/sessions')).find((f) => f.startsWith('SESSION-'));
  assert.ok(sessionEntry, 'expected existing fixture session');
  const sessionId = sessionEntry.replace(/\.json$/, '');
  const stDue = runJson(root, ['session', 'status', '--session', sessionId, '--now', '2099-01-01T12:00:00Z'], { useSessionFixture: false }).data;
  assert.equal(stDue.ok, true, JSON.stringify(stDue));
  assert.equal(stDue.session?.checkpoint_due ?? stDue.checkpoint_due, true, JSON.stringify(stDue));

  // Due checkpoint must NOT block release verify.
  const dryDue = runJson(root, ['release', 'verify', '--release', relId, '--summary', 'Full suite', '--dry-run', '--now', '2099-01-01T12:00:00Z'], { useSessionFixture: false });
  assert.equal(dryDue.status, 0, JSON.stringify(dryDue.data));
  assert.equal(dryDue.data.ok, true, JSON.stringify(dryDue.data));

  // checkpoint_wait must NOT block release verify either.
  assert.equal(runJson(root, ['session', 'report', '--session', sessionId, '--now', '2099-01-01T12:00:01Z'], { useSessionFixture: false }).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'session report');
  const runWaiting = runJson(root, ['release', 'verify', '--release', relId, '--summary', 'Full suite', '--now', '2099-01-01T12:00:02Z'], { useSessionFixture: false });
  assert.equal(runWaiting.status, 0, JSON.stringify(runWaiting.data));
  assert.equal(runWaiting.data.ok, true, JSON.stringify(runWaiting.data));
});

// verifies: B-aad41fb0, B-eb425d65, B-db758490, B-a3849bce, B-473384e9
test('confined goal-close and preflight edits isolate to close-domain behaviors with zero unrelated command overlap', () => {
  const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
  if (repoKind(repoRoot).kind !== 'process_source') return;

  const behaviors = new Map();
  for (const name of readdirSync(join(repoRoot, '.gdd', 'behaviors'))) {
    if (!name.endsWith('.json')) continue;
    const record = JSON.parse(readFileSync(join(repoRoot, '.gdd', 'behaviors', name), 'utf8'));
    if (record.status === 'active' && !record.defect) behaviors.set(record.id, record);
  }
  const perFile = (path) => [...behaviors.values()].filter((record) => record.applies_to.includes(path));
  const lookup = (id) => behaviors.get(id) || null;
  const nonCloseCommandIds = new Set(
    [...behaviors.values()]
      .filter((record) => !record.applies_to.includes('.gdd-controller/commands/goals-close.mjs')
        && record.applies_to.some((entry) => /^\.gdd-controller\/commands\/(?!_runtime\.mjs)/.test(entry)))
      .map((record) => record.id),
  );
  assert.ok(nonCloseCommandIds.size > 0);

  const fixture = fixtureDir('gdd-close-isolation-');
  git(fixture, 'init', '--quiet');
  git(fixture, 'config', 'core.autocrlf', 'false');
  git(fixture, 'config', 'user.email', 'tester@example.com');
  git(fixture, 'config', 'user.name', 'Tester');
  mkdirSync(join(fixture, '.gdd-controller', 'commands'), { recursive: true });
  mkdirSync(join(fixture, '.gdd-controller', 'lib'), { recursive: true });

  const closeOrig = readFileSync(join(processRoot, 'commands', 'goals-close.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const runtimeOrig = readFileSync(join(processRoot, 'commands', '_runtime.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const closeGatesOrig = readFileSync(join(processRoot, 'lib', 'close-gates.mjs'), 'utf8').replace(/\r\n/g, '\n');
  const behaviorGatesOrig = readFileSync(join(processRoot, 'lib', 'behavior-gates.mjs'), 'utf8').replace(/\r\n/g, '\n');
  writeFileSync(join(fixture, '.gdd-controller', 'commands', 'goals-close.mjs'), closeOrig);
  writeFileSync(join(fixture, '.gdd-controller', 'commands', '_runtime.mjs'), runtimeOrig);
  writeFileSync(join(fixture, '.gdd-controller', 'lib', 'close-gates.mjs'), closeGatesOrig);
  writeFileSync(join(fixture, '.gdd-controller', 'lib', 'behavior-gates.mjs'), behaviorGatesOrig);
  git(fixture, 'add', '-A');
  git(fixture, 'commit', '--quiet', '-m', 'base');
  const baseCommit = git(fixture, 'rev-parse', 'HEAD');

  const checkIsolatedEdit = (needle, replacement, expectedIds, unexpectedIds = []) => {
    const edited = closeOrig.replace(needle, replacement);
    assert.notEqual(edited, closeOrig);
    writeFileSync(join(fixture, '.gdd-controller', 'commands', 'goals-close.mjs'), edited);
    const overlap = narrowBehaviorOverlap(fixture, baseCommit, ['.gdd-controller/commands/goals-close.mjs'], perFile, lookup, undefined, 'worktree');
    const ids = new Set(overlap.behaviors.map((record) => record.id));
    for (const expectedId of expectedIds) assert.ok(ids.has(expectedId), `expected ${expectedId} on confined goals-close.mjs edit`);
    for (const unexpectedId of unexpectedIds) assert.equal(ids.has(unexpectedId), false, `unexpected overlap ${unexpectedId}`);
    assert.deepEqual([...ids].filter((id) => !behaviors.get(id).applies_to.includes('.gdd-controller/commands/goals-close.mjs')), []);
    assert.deepEqual([...ids].filter((id) => nonCloseCommandIds.has(id)), []);
    return ids;
  };

  checkIsolatedEdit(
    'the goal test requirement was met, so nothing was waived and no waiver was recorded',
    'the goal test requirement was met isolation probe',
    ['B-eb425d65', 'B-48bb2bf9', 'B-698666a1'],
    ['B-a3849bce', 'B-db758490', 'B-473384e9'],
  );
  checkIsolatedEdit(
    '--source is cli, hook or ci',
    '--source isolation probe',
    ['B-a3849bce'],
    ['B-eb425d65', 'B-698666a1', 'B-473384e9'],
  );
  checkIsolatedEdit(
    'command: "close-attempts"',
    'command: "close-attempts", probe: true',
    ['B-698666a1', 'B-db758490'],
    ['B-eb425d65', 'B-a3849bce', 'B-473384e9'],
  );
  checkIsolatedEdit(
    'preflight accepts either --goal or --release, not both',
    'preflight isolation probe',
    ['B-473384e9'],
    ['B-eb425d65', 'B-a3849bce', 'B-698666a1'],
  );
});

// verifies: B-a8eeb99f, B-e4934d29
test('gdd goal restate and preflight --release handle landed-main preservation restatement, dry-run, terminal refusals, and Rule 17 fail-closed guards', () => {
  const root = fixtureDir('gdd-goal-restate-');
  git(root, 'init', '-q', '-b', 'main');
  assert.equal(runJson(root, ['init']).data.ok, true);
  writeFileSync(join(root, 'suite.test.mjs'), "import test from 'node:test';\n// verifies: none\ntest('suite passes', () => {});\n");
  assert.equal(runJson(root, ['test', 'configure', '--pattern', '*.test.mjs', '--command', `node --test --test-reporter='${reporter}' {files}`, '--results', 'node', '--approved-by', 'Rodney Willis']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');

  const behLanded = runJson(root, ['behavior', 'capture', '--statement', 'Landed rule v1.', '--applies-to', 'src/landed.mjs']).data.behavior_id;
  const behAccepted = runJson(root, ['behavior', 'capture', '--statement', 'Accepted rule v1.', '--applies-to', 'src/accepted.mjs']).data.behavior_id;
  const behSide = runJson(root, ['behavior', 'capture', '--statement', 'Side branch rule v1.', '--applies-to', 'src/side.mjs']).data.behavior_id;
  const behRetired = runJson(root, ['behavior', 'capture', '--statement', 'Retired rule v1.', '--applies-to', 'src/retired.mjs']).data.behavior_id;
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'seed behaviors');

  // Create target non-terminal goal on a branch preserving behLanded and behAccepted before main moves.
  git(root, 'checkout', '-qb', 'branch-target');
  const tDefect = runJson(root, ['behavior', 'capture', '--statement', 'Target defect.', '--applies-to', 'src/target.mjs', '--defect', 'target defect']).data.behavior_id;
  const targetStart = runJson(root, ['goal', 'start', '--title', 'Target Goal', '--outcome', 'Target keeps rules', '--success', 'Target done', '--from-defect', tDefect, '--preserves', behLanded, '--preserves', behAccepted, ...FIXTURE_NONE, '--technical', 'Landed restatement fixture']).data;
  assert.equal(targetStart.ok, true, JSON.stringify(targetStart));
  const targetGoal = targetStart.goal_id;
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'target goal created');
  git(root, 'checkout', '-q', 'main');

  // Land two settled goals on main: one satisfied (amending behLanded) and one accepted (amending behAccepted).
  const satisfiedAmender = makeClosedReleaseMember(root, 'land1', 'Amends behLanded cleanly', [], { amendBehavior: behLanded, amendStatement: 'Landed rule v2.' });
  const acceptedAmender = makeClosedReleaseMember(root, 'land2', 'Amends behAccepted cleanly', [], { amendBehavior: behAccepted, amendStatement: 'Accepted rule v2.' });
  assert.equal(runJson(root, ['goal', 'accept', '--goal', acceptedAmender.goal, '--approved-by', 'Rodney Willis']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'accept land2');

  // Merge main into branch-target so both landed amenders are ancestors of HEAD while target's goal.json still quotes v1.
  git(root, 'checkout', '-q', 'branch-target');
  git(root, 'merge', '--no-ff', '-X', 'ours', '-qm', 'merge main into target', 'main');

  // Zero-mismatch no-op on a clean goal
  const cleanGoal = runJson(root, ['goal', 'start', '--title', 'Clean Goal', '--outcome', 'Clean outcome', '--success', 'Clean done', '--from-defect', tDefect, ...FIXTURE_NONE, '--technical', 'Clean restate no-op fixture']).data.goal_id;
  const noop = runJson(root, ['goal', 'restate', '--goal', cleanGoal]).data;
  assert.equal(noop.ok, true, JSON.stringify(noop));
  assert.equal(noop.command, 'goal restate');
  assert.equal(noop.applied, false);
  assert.deepEqual(noop.changes, []);
  assert.deepEqual(noop.restated, []);

  // Rule 17: unrecognized flag refuses unknown_flag
  const badFlag = runJson(root, ['goal', 'restate', '--goal', targetGoal, '--approved-by', 'Rodney Willis']);
  assert.equal(badFlag.status, 1);
  assert.equal(badFlag.data.code, 'unknown_flag');

  // --dry-run previews without writing
  const dry = runJson(root, ['goal', 'restate', '--goal', targetGoal, '--dry-run']).data;
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.dry_run, true);
  assert.equal(dry.applied, false);
  assert.equal(dry.restated.length, 2, JSON.stringify(dry));
  assert.ok(dry.restated.every(r => r.provenance === 'landed_main'), JSON.stringify(dry.restated));
  const beforeApply = JSON.parse(readFileSync(join(root, `.gdd/goals/${targetGoal}/goal.json`), 'utf8'));
  assert.equal(beforeApply.constraints.find(c => c.behavior_id === behLanded).statement, 'Landed rule v1.');

  // Defaulting to active goal when --goal is omitted, across non-terminal statuses (e.g. paused)
  assert.equal(runJson(root, ['goal', 'switch', '--goal', targetGoal]).data.ok, true);
  assert.equal(runJson(root, ['goal', 'pause', '--goal', targetGoal, '--reason', 'pause fixture']).data.ok, true);
  const applied = runJson(root, ['goal', 'restate']).data;
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.command, 'goal restate');
  assert.equal(applied.applied, true);
  assert.equal(applied.goal_id, targetGoal);
  assert.equal(applied.restated.length, 2, JSON.stringify(applied));
  assert.deepEqual(applied.restated.map(r => [r.behavior_id, r.amended_by, r.provenance]).sort(), [
    [behAccepted, acceptedAmender.goal, 'landed_main'],
    [behLanded, satisfiedAmender.goal, 'landed_main'],
  ].sort());

  const afterApply = JSON.parse(readFileSync(join(root, `.gdd/goals/${targetGoal}/goal.json`), 'utf8'));
  assert.equal(afterApply.constraints.find(c => c.behavior_id === behLanded).statement, 'Landed rule v2.');
  assert.equal(afterApply.constraints.find(c => c.behavior_id === behAccepted).statement, 'Accepted rule v2.');
  const targetEvents = readFileSync(join(root, `.gdd/goals/${targetGoal}/events.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
  const restatedEvents = targetEvents.filter(e => e.type === 'constraint.restated');
  assert.equal(restatedEvents.length, 1);
  assert.equal(restatedEvents[0].payload.release_id, null);
  assert.equal(restatedEvents[0].payload.source, 'goal restate');

  // validate.mjs --ci passes after landed-main restatement commits
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'commit restated goal');
  const valRes = spawnSync(process.execPath, [join(processRoot, 'validators/validate.mjs'), '--process-root', processRoot, '--workspace', root, '--ci', '--all', '--allow-empty'], { encoding: 'utf8' });
  assert.equal(valRes.status, 0, valRes.stdout + valRes.stderr);

  // preflight --release & release verify allow landed_main restatements cleanly
  assert.equal(runJson(root, ['goal', 'resume', '--goal', targetGoal]).data.ok, true);
  const pfRelMember = makeClosedReleaseMember(root, 'land3', 'Release member closed');
  const pfBehavior = runJson(root, ['behavior', 'capture', '--statement', 'Release landed rule v1.', '--applies-to', 'src/rellanded.mjs']).data.behavior_id;
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'seed release landed beh');
  git(root, 'checkout', '-qb', 'branch-rel-target');
  const relTargetGoal = runJson(root, ['goal', 'start', '--title', 'Rel Target', '--outcome', 'Keeps rel rule', '--success', 'Rel done', '--from-defect', tDefect, '--preserves', pfBehavior, ...FIXTURE_NONE, '--technical', 'Preflight release landed-main fixture']).data.goal_id;
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'rel target created');
  git(root, 'checkout', '-q', 'main');
  const relAmender = makeClosedReleaseMember(root, 'land4', 'Amends pfBehavior', [], { amendBehavior: pfBehavior, amendStatement: 'Release landed rule v2.' });
  const relCreate = runJson(root, ['release', 'create', '--name', 'Landed Main Batch', '--goal', pfRelMember.goal]).data;
  assert.equal(relCreate.ok, true, JSON.stringify(relCreate));
  const relBranch = relCreate.release.branch;
  git(root, 'checkout', '-qb', relBranch);
  git(root, 'merge', '--no-ff', '-X', 'ours', '-qm', 'merge rel target', 'branch-rel-target');
  git(root, 'branch', '-d', 'branch-rel-target');
  assert.equal(runJson(root, ['goal', 'land', '--goal', pfRelMember.goal]).data.ok, true);
  assert.equal(runJson(root, ['goal', 'land', '--goal', relAmender.goal]).data.ok, true);
  assert.equal(runJson(root, ['goal', 'switch', '--goal', relTargetGoal]).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'land release');
  const relPf = runJson(root, ['preflight', '--release', relCreate.release_id]).data;
  assert.equal(relPf.ok, true, JSON.stringify(relPf));
  assert.ok(relPf.planned_restatements.some(r => r.goal_id === relTargetGoal && r.behavior_id === pfBehavior && r.provenance === 'landed_main'), JSON.stringify(relPf.planned_restatements));
  // preflight --release must be read-only
  const relTargetBefore = JSON.parse(readFileSync(join(root, `.gdd/goals/${relTargetGoal}/goal.json`), 'utf8'));
  assert.equal(relTargetBefore.constraints.find(c => c.behavior_id === pfBehavior).statement, 'Release landed rule v1.');
  const relVerify = runJson(root, ['release', 'verify', '--release', relCreate.release_id, '--summary', 'Verify landed main restate']).data;
  assert.equal(relVerify.ok, true, JSON.stringify(relVerify));
  assert.ok(relVerify.restated.some(r => r.goal_id === relTargetGoal && r.behavior_id === pfBehavior && r.provenance === 'landed_main'), JSON.stringify(relVerify.restated));
  const relTargetAfter = JSON.parse(readFileSync(join(root, `.gdd/goals/${relTargetGoal}/goal.json`), 'utf8'));
  assert.equal(relTargetAfter.constraints.find(c => c.behavior_id === pfBehavior).statement, 'Release landed rule v2.');

  // Terminal goals (satisfied, accepted, cancelled, migrated) refuse already_closed without writes
  for (const status of ['satisfied', 'accepted', 'cancelled', 'migrated']) {
    const termGoal = runJson(root, ['goal', 'start', '--title', `Term ${status}`, '--outcome', `Term ${status}`, '--success', 'Done', '--from-defect', tDefect, ...FIXTURE_NONE, '--technical', 'Terminal refusal fixture']).data.goal_id;
    const termPath = join(root, `.gdd/goals/${termGoal}/goal.json`);
    const termObj = JSON.parse(readFileSync(termPath, 'utf8'));
    termObj.status = status;
    writeFileSync(termPath, JSON.stringify(termObj, null, 2) + '\n');
    const evBefore = readFileSync(join(root, `.gdd/goals/${termGoal}/events.jsonl`), 'utf8');
    const res = runJson(root, ['goal', 'restate', '--goal', termGoal]);
    assert.equal(res.status, 1);
    assert.equal(res.data.code, 'already_closed', `status=${status}: ${JSON.stringify(res.data)}`);
    assert.equal(readFileSync(join(root, `.gdd/goals/${termGoal}/events.jsonl`), 'utf8'), evBefore);
  }

  // Non-terminal statuses (draft, awaiting_human, blocked) all evaluate and restate cleanly
  for (const status of ['draft', 'awaiting_human', 'blocked']) {
    const ntGoal = runJson(root, ['goal', 'start', '--title', `NonTerm ${status}`, '--outcome', `NonTerm ${status}`, '--success', 'Done', '--from-defect', tDefect, ...FIXTURE_NONE, '--technical', 'Non-terminal status fixture']).data.goal_id;
    const ntPath = join(root, `.gdd/goals/${ntGoal}/goal.json`);
    const ntGraphPath = join(root, `.gdd/goals/${ntGoal}/graph.json`);
    const ntObj = JSON.parse(readFileSync(ntPath, 'utf8'));
    const ntGraph = JSON.parse(readFileSync(ntGraphPath, 'utf8'));
    ntObj.status = status;
    ntObj.constraints.push({ id: 'CON-0001', behavior_id: behLanded, statement: 'Landed rule v1.' });
    ntGraph.nodes.push({ id: 'CON-0001', type: 'constraint', status: 'pending', title: 'Landed rule v1.', attributes: { behavior_id: behLanded, statement: 'Landed rule v1.' }, created_at: ntObj.created_at, updated_at: ntObj.updated_at });
    writeFileSync(ntPath, JSON.stringify(ntObj, null, 2) + '\n');
    writeFileSync(ntGraphPath, JSON.stringify(ntGraph, null, 2) + '\n');
    const res = runJson(root, ['goal', 'restate', '--goal', ntGoal, '--operation-id', `op-restate-${status}-0001`]).data;
    assert.equal(res.ok, true, `status=${status}: ${JSON.stringify(res)}`);
    assert.equal(res.applied, true);
    assert.equal(JSON.parse(readFileSync(ntPath, 'utf8')).constraints.find(c => c.id === 'CON-0001').statement, 'Landed rule v2.');
  }

  // Refusals: unlanded side-branch amender, reopened amender, missing amender, corrupt amender journal, inactive behavior, missing behavior, atomic refusal
  // 1. Amender satisfied on an unmerged side branch -> not in HEAD ancestry -> constraint_wording_stale
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'commit release verify');
  git(root, 'checkout', '-q', 'main');
  const sideAmender = makeClosedReleaseMember(root, 'side1', 'Side amender not in HEAD', [], { amendBehavior: behSide, amendStatement: 'Side rule v2.' });
  const sideBehaviorCopy = JSON.parse(readFileSync(join(root, `.gdd/behaviors/${behSide}.json`), 'utf8'));
  const sideGoalCopy = readFileSync(join(root, `.gdd/goals/${sideAmender.goal}/goal.json`), 'utf8');
  const sideEventsCopy = readFileSync(join(root, `.gdd/goals/${sideAmender.goal}/events.jsonl`), 'utf8');
  // Put the catalog amendment & amender files in working tree while HEAD stays on branch-target (without sideAmender's head_commit in HEAD ancestry)
  git(root, 'checkout', '-q', 'branch-target');
  writeFileSync(join(root, `.gdd/behaviors/${behSide}.json`), JSON.stringify(sideBehaviorCopy, null, 2) + '\n');
  mkdirSync(join(root, `.gdd/goals/${sideAmender.goal}`), { recursive: true });
  writeFileSync(join(root, `.gdd/goals/${sideAmender.goal}/goal.json`), sideGoalCopy);
  writeFileSync(join(root, `.gdd/goals/${sideAmender.goal}/events.jsonl`), sideEventsCopy);

  const sideTarget = runJson(root, ['goal', 'start', '--title', 'Side Target', '--outcome', 'Side outcome', '--success', 'Side done', '--from-defect', tDefect, ...FIXTURE_NONE, '--technical', 'Unlanded amender fixture']).data.goal_id;
  // Inject stale constraint for behSide (and a restatable one for behLanded to prove atomicity: zero writes!)
  const sideTargetPath = join(root, `.gdd/goals/${sideTarget}/goal.json`);
  const sideTargetGraphPath = join(root, `.gdd/goals/${sideTarget}/graph.json`);
  const stGoal = JSON.parse(readFileSync(sideTargetPath, 'utf8'));
  const stGraph = JSON.parse(readFileSync(sideTargetGraphPath, 'utf8'));
  stGoal.constraints.push(
    { id: 'CON-0001', behavior_id: behLanded, statement: 'Landed rule v1.' },
    { id: 'CON-0002', behavior_id: behSide, statement: 'Side branch rule v1.' },
  );
  stGraph.nodes.push(
    { id: 'CON-0001', type: 'constraint', status: 'pending', title: 'Landed rule v1.', attributes: { behavior_id: behLanded, statement: 'Landed rule v1.' }, created_at: stGoal.created_at, updated_at: stGoal.updated_at },
    { id: 'CON-0002', type: 'constraint', status: 'pending', title: 'Side branch rule v1.', attributes: { behavior_id: behSide, statement: 'Side branch rule v1.' }, created_at: stGoal.created_at, updated_at: stGoal.updated_at },
  );
  writeFileSync(sideTargetPath, JSON.stringify(stGoal, null, 2) + '\n');
  writeFileSync(sideTargetGraphPath, JSON.stringify(stGraph, null, 2) + '\n');
  const unmergedRefusal = runJson(root, ['goal', 'restate', '--goal', sideTarget]);
  assert.equal(unmergedRefusal.status, 1);
  assert.equal(unmergedRefusal.data.code, 'constraint_wording_stale', JSON.stringify(unmergedRefusal.data));
  // Atomic: CON-0001 must remain untouched!
  assert.equal(JSON.parse(readFileSync(sideTargetPath, 'utf8')).constraints.find(c => c.id === 'CON-0001').statement, 'Landed rule v1.');

  // 2. Reopened amender (even when head_commit IS in HEAD ancestry) refuses constraint_wording_stale
  const reopenedTarget = runJson(root, ['goal', 'start', '--title', 'Reopened Amender Target', '--outcome', 'Reopened outcome', '--success', 'Done', '--from-defect', tDefect, ...FIXTURE_NONE, '--technical', 'Reopened amender fixture']).data.goal_id;
  const rtPath = join(root, `.gdd/goals/${reopenedTarget}/goal.json`);
  const rtGraphPath = join(root, `.gdd/goals/${reopenedTarget}/graph.json`);
  const rtGoal = JSON.parse(readFileSync(rtPath, 'utf8'));
  const rtGraph = JSON.parse(readFileSync(rtGraphPath, 'utf8'));
  rtGoal.constraints.push({ id: 'CON-0001', behavior_id: behLanded, statement: 'Landed rule v1.' });
  rtGraph.nodes.push({ id: 'CON-0001', type: 'constraint', status: 'pending', title: 'Landed rule v1.', attributes: { behavior_id: behLanded, statement: 'Landed rule v1.' }, created_at: rtGoal.created_at, updated_at: rtGoal.updated_at });
  writeFileSync(rtPath, JSON.stringify(rtGoal, null, 2) + '\n');
  writeFileSync(rtGraphPath, JSON.stringify(rtGraph, null, 2) + '\n');
  const amenderGoalPath = join(root, `.gdd/goals/${satisfiedAmender.goal}/goal.json`);
  const savedAmenderGoal = readFileSync(amenderGoalPath, 'utf8');
  const reopenedAmender = JSON.parse(savedAmenderGoal);
  reopenedAmender.status = 'blocked';
  writeFileSync(amenderGoalPath, JSON.stringify(reopenedAmender, null, 2) + '\n');
  const reopenedRefusal = runJson(root, ['goal', 'restate', '--goal', reopenedTarget]);
  assert.equal(reopenedRefusal.status, 1);
  assert.equal(reopenedRefusal.data.code, 'constraint_wording_stale', JSON.stringify(reopenedRefusal.data));

  // 3. Corrupt amender journal (loaded.errors.length > 0) fails closed -> constraint_wording_stale
  writeFileSync(amenderGoalPath, savedAmenderGoal);
  const amenderEvPath = join(root, `.gdd/goals/${satisfiedAmender.goal}/events.jsonl`);
  const savedAmenderEv = readFileSync(amenderEvPath, 'utf8');
  writeFileSync(amenderEvPath, savedAmenderEv + '{corrupt json line\n');
  const corruptRefusal = runJson(root, ['goal', 'restate', '--goal', reopenedTarget]);
  assert.equal(corruptRefusal.status, 1);
  assert.equal(corruptRefusal.data.code, 'constraint_wording_stale', JSON.stringify(corruptRefusal.data));

  // 4. Null head_commit on amender's goal.satisfied fails closed -> constraint_wording_stale
  const evLines = savedAmenderEv.trim().split('\n').map(JSON.parse);
  evLines.findLast(e => e.type === 'goal.satisfied').payload.head_commit = null;
  writeFileSync(amenderEvPath, evLines.map(e => JSON.stringify(e)).join('\n') + '\n');
  const nullCommitRefusal = runJson(root, ['goal', 'restate', '--goal', reopenedTarget]);
  assert.equal(nullCommitRefusal.status, 1);
  assert.equal(nullCommitRefusal.data.code, 'constraint_wording_stale', JSON.stringify(nullCommitRefusal.data));
  writeFileSync(amenderEvPath, savedAmenderEv);

  // 5. Missing/inactive catalog behavior refuses constraint_wording_stale
  const retiredBehPath = join(root, `.gdd/behaviors/${behRetired}.json`);
  const retiredBeh = JSON.parse(readFileSync(retiredBehPath, 'utf8'));
  retiredBeh.status = 'retired';
  writeFileSync(retiredBehPath, JSON.stringify(retiredBeh, null, 2) + '\n');
  rtGoal.constraints[0] = { id: 'CON-0001', behavior_id: behRetired, statement: 'Retired rule v1.' };
  writeFileSync(rtPath, JSON.stringify(rtGoal, null, 2) + '\n');
  const retiredRefusal = runJson(root, ['goal', 'restate', '--goal', reopenedTarget]);
  assert.equal(retiredRefusal.status, 1);
  assert.equal(retiredRefusal.data.code, 'constraint_wording_stale', JSON.stringify(retiredRefusal.data));

  rtGoal.constraints[0] = { id: 'CON-0001', behavior_id: 'B-00000000', statement: 'Missing rule.' };
  writeFileSync(rtPath, JSON.stringify(rtGoal, null, 2) + '\n');
  const missingRefusal = runJson(root, ['goal', 'restate', '--goal', reopenedTarget]);
  assert.equal(missingRefusal.status, 1);
  assert.equal(missingRefusal.data.code, 'constraint_wording_stale', JSON.stringify(missingRefusal.data));

  // 6. Outside git workspace refuses constraint_wording_stale even when amender is satisfied
  const noGitRoot = fixtureDir('gdd-goal-restate-nogit-');
  assert.equal(runJson(noGitRoot, ['init']).data.ok, true);
  const ngBeh = runJson(noGitRoot, ['behavior', 'capture', '--statement', 'No-git rule v1.', '--applies-to', 'src/ng.mjs']).data.behavior_id;
  const ngDef = runJson(noGitRoot, ['behavior', 'capture', '--statement', 'No-git defect.', '--applies-to', 'src/ngd.mjs', '--defect', 'ng defect']).data.behavior_id;
  const ngAmenderStart = runJson(noGitRoot, ['goal', 'start', '--title', 'NG Amender', '--outcome', 'NG outcome', '--success', 'NG done', '--from-defect', ngDef, ...FIXTURE_NONE, '--technical', 'No git amender fixture reason']).data;
  assert.equal(ngAmenderStart.ok, true, JSON.stringify(ngAmenderStart));
  const ngAmender = ngAmenderStart.goal_id;
  const ngTargetStart = runJson(noGitRoot, ['goal', 'start', '--title', 'NG Target', '--outcome', 'NG target', '--success', 'NG target done', '--from-defect', ngDef, '--preserves', ngBeh, ...FIXTURE_NONE, '--technical', 'No git target fixture reason']).data;
  assert.equal(ngTargetStart.ok, true, JSON.stringify(ngTargetStart));
  const ngTarget = ngTargetStart.goal_id;
  const ngBehPath = join(noGitRoot, `.gdd/behaviors/${ngBeh}.json`);
  const ngBehJson = JSON.parse(readFileSync(ngBehPath, 'utf8'));
  writeFileSync(ngBehPath, JSON.stringify({ ...ngBehJson, statement: 'No-git rule v2.', amended_by: [ngAmender] }, null, 2) + '\n');
  const ngAmenderPath = join(noGitRoot, `.gdd/goals/${ngAmender}/goal.json`);
  const ngAmenderJson = JSON.parse(readFileSync(ngAmenderPath, 'utf8'));
  ngAmenderJson.status = 'satisfied';
  writeFileSync(ngAmenderPath, JSON.stringify(ngAmenderJson, null, 2) + '\n');
  const ngRefusal = runJson(noGitRoot, ['goal', 'restate', '--goal', ngTarget]);
  assert.equal(ngRefusal.status, 1);
  assert.equal(ngRefusal.data.code, 'constraint_wording_stale', JSON.stringify(ngRefusal.data));

  // 7. Regression (FIND-0001): latest amendment in last_amended gates restatement even when an earlier landed_main or release_member sits in amended_by
  git(root, 'reset', '--hard', '-q');
  git(root, 'clean', '-fdq');
  git(root, 'checkout', '-q', relBranch);
  const behLatest = runJson(root, ['behavior', 'capture', '--statement', 'Latest v1.', '--applies-to', 'src/latest-amender.mjs']).data.behavior_id;
  const relCo = runJson(root, ['goal', 'start', '--title', 'Co Member', '--outcome', 'Co member outcome', '--success', 'Done', '--from-defect', tDefect, ...FIXTURE_NONE, '--technical', 'Release co-member fixture']).data.goal_id;
  const unlandedGoal = runJson(root, ['goal', 'start', '--title', 'Unlanded Amender', '--outcome', 'Unlanded outcome', '--success', 'Done', '--from-defect', tDefect, ...FIXTURE_NONE, '--technical', 'Unlanded later amender fixture']).data.goal_id;
  const relTarget2 = runJson(root, ['goal', 'start', '--title', 'Rel Target 2', '--outcome', 'Keeps latest rule', '--success', 'Done', '--from-defect', tDefect, '--preserves', behLatest, ...FIXTURE_NONE, '--technical', 'Release target 2 fixture']).data.goal_id;
  const relBypass = runJson(root, ['release', 'create', '--name', 'Bypass Check Batch', '--goal', relCo, '--goal', relTarget2]).data;
  assert.equal(relBypass.ok, true, JSON.stringify(relBypass));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'seed latest amender regression');

  const behLatestPath = join(root, `.gdd/behaviors/${behLatest}.json`);
  const relTarget2Path = join(root, `.gdd/goals/${relTarget2}/goal.json`);
  const relTarget2GraphPath = join(root, `.gdd/goals/${relTarget2}/graph.json`);
  const setTarget2Constraint = statement => {
    const g = JSON.parse(readFileSync(relTarget2Path, 'utf8'));
    const gr = JSON.parse(readFileSync(relTarget2GraphPath, 'utf8'));
    const con = g.constraints.find(c => c.behavior_id === behLatest);
    con.statement = statement;
    const node = gr.nodes.find(n => n.id === con.id);
    node.title = statement;
    node.attributes.statement = statement;
    writeFileSync(relTarget2Path, JSON.stringify(g, null, 2) + '\n');
    writeFileSync(relTarget2GraphPath, JSON.stringify(gr, null, 2) + '\n');
  };
  const writeBehLatest = patch => {
    const rec = JSON.parse(readFileSync(behLatestPath, 'utf8'));
    writeFileSync(behLatestPath, JSON.stringify({ ...rec, ...patch }, null, 2) + '\n');
  };
  const assertAllSurfacesRefuseStale = (label, { checkReleaseVerify = false } = {}) => {
    const gr = runJson(root, ['goal', 'restate', '--goal', relTarget2]);
    assert.equal(gr.status, 1, `${label} goal restate: ${JSON.stringify(gr.data)}`);
    assert.equal(gr.data.code, 'constraint_wording_stale', `${label}: ${JSON.stringify(gr.data)}`);
    assert.equal(JSON.parse(readFileSync(relTarget2Path, 'utf8')).constraints.find(c => c.behavior_id === behLatest).statement, 'Latest v1.');
    const pf = runJson(root, ['preflight', '--release', relBypass.release_id]);
    assert.equal(pf.status, 1, `${label} preflight --release: ${JSON.stringify(pf.data)}`);
    assert.equal(pf.data.code, 'preflight_failed', `${label}: ${JSON.stringify(pf.data)}`);
    assert.equal((pf.data.planned_restatements || []).length, 0, `${label}: ${JSON.stringify(pf.data)}`);
    assert.ok((pf.data.blockers || []).some(b => b.code === 'constraint_wording_stale'), `${label}: ${JSON.stringify(pf.data)}`);
    if (checkReleaseVerify) {
      git(root, 'add', '-A');
      git(root, 'commit', '-qm', `commit ${label}`);
      const rv = runJson(root, ['release', 'verify', '--release', relCreate.release_id, '--summary', `Refuse ${label}`]);
      assert.equal(rv.status, 1, `${label} release verify: ${JSON.stringify(rv.data)}`);
      assert.equal(rv.data.code, 'constraint_wording_stale', `${label}: ${JSON.stringify(rv.data)}`);
      assert.equal(JSON.parse(readFileSync(relTarget2Path, 'utf8')).constraints.find(c => c.behavior_id === behLatest).statement, 'Latest v1.');
    }
  };

  // Case 1: landed_main (relAmender.goal) in amended_by followed by unlanded active goal as last_amended.goal_id
  writeBehLatest({ statement: 'Rule v2 by unlanded.', amended_by: [relAmender.goal, unlandedGoal], last_amended: { at: '2026-11-29T12:00:00Z', goal_id: unlandedGoal } });
  assertAllSurfacesRefuseStale('landed_then_unlanded', { checkReleaseVerify: true });

  // Case 2: landed_main in amended_by followed by reopened goal (head_commit still in HEAD) as last_amended.goal_id
  const pfRelGoalPath = join(root, `.gdd/goals/${pfRelMember.goal}/goal.json`);
  const savedPfRelGoal = readFileSync(pfRelGoalPath, 'utf8');
  const reopenedPfRel = JSON.parse(savedPfRelGoal);
  reopenedPfRel.status = 'blocked';
  writeFileSync(pfRelGoalPath, JSON.stringify(reopenedPfRel, null, 2) + '\n');
  writeBehLatest({ statement: 'Rule v3 by reopened.', amended_by: [relAmender.goal, pfRelMember.goal], last_amended: { at: '2026-11-29T12:01:00Z', goal_id: pfRelMember.goal } });
  assertAllSurfacesRefuseStale('landed_then_reopened');
  writeFileSync(pfRelGoalPath, savedPfRelGoal);

  // Case 3: landed_main in amended_by followed by unattributed `behavior amend` (no --goal), plus malformed last_amended
  const unattributedAmend = runJson(root, ['behavior', 'amend', '--behavior', behLatest, '--statement', 'Rule v4 unattributed.']);
  assert.equal(unattributedAmend.status, 0, JSON.stringify(unattributedAmend.data));
  setTarget2Constraint('Latest v1.');
  assertAllSurfacesRefuseStale('landed_then_unattributed', { checkReleaseVerify: true });
  writeBehLatest({ last_amended: 'malformed-string' });
  const malformedRefusal = runJson(root, ['goal', 'restate', '--goal', relTarget2]);
  assert.equal(malformedRefusal.status, 1);
  assert.equal(malformedRefusal.data.code, 'constraint_wording_stale', JSON.stringify(malformedRefusal.data));

  // Case 4: release_member (relCo) in amended_by followed by unlanded outside goal or unattributed last_amended
  writeBehLatest({ statement: 'Rule v5 outside.', amended_by: [relCo, unlandedGoal], last_amended: { at: '2026-11-29T12:02:00Z', goal_id: unlandedGoal } });
  assertAllSurfacesRefuseStale('release_member_then_unlanded');
  writeBehLatest({ statement: 'Rule v5b unattributed.', amended_by: [relCo], last_amended: { at: '2026-11-29T12:03:00Z' } });
  assertAllSurfacesRefuseStale('release_member_then_unattributed');

  // Case 5: positive re-amend — earlier landed_main goal re-amended last ([relAmender.goal, unlandedGoal] with last_amended.goal_id === relAmender.goal)
  writeBehLatest({ statement: 'Rule v6 re-amended by landed.', amended_by: [relAmender.goal, unlandedGoal], last_amended: { at: '2026-11-29T12:04:00Z', goal_id: relAmender.goal } });
  const reamendOk = runJson(root, ['goal', 'restate', '--goal', relTarget2]).data;
  assert.equal(reamendOk.ok, true, JSON.stringify(reamendOk));
  assert.equal(reamendOk.applied, true);
  assert.equal(reamendOk.restated[0].amended_by, relAmender.goal);
  assert.equal(reamendOk.restated[0].provenance, 'landed_main');
  assert.equal(JSON.parse(readFileSync(relTarget2Path, 'utf8')).constraints.find(c => c.behavior_id === behLatest).statement, 'Rule v6 re-amended by landed.');
});

// verifies: B-473384e9, B-9da8d4a1
test('repositoryRevision({ includePaths: true }) classifies R/C endpoints, .gdd integrity checks, and malformed framing (Rule 17)', async () => {
  const { repositoryRevision } = await import('../lib/testruns.mjs');
  const root = fixtureDir('gdd-rev-paths-');
  git(root, 'init', '-q', '-b', 'main');
  assert.equal(runJson(root, ['init']).data.ok, true);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/a.mjs'), 'export const a = 1;\n');
  writeFileSync(join(root, 'src/b.mjs'), 'export const b = 2;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');

  // Default signature unchanged (no extra keys).
  const baseDefault = repositoryRevision(root, true);
  assert.deepEqual(Object.keys(baseDefault).sort(), ['commit', 'dirty']);
  assert.equal(baseDefault.dirty, false);

  // includePaths clean checkout.
  const cleanPaths = repositoryRevision(root, true, null, { includePaths: true });
  assert.equal(cleanPaths.dirty, false);
  assert.equal(cleanPaths.unclassifiable_dirty, false);
  assert.deepEqual(cleanPaths.non_gdd_paths, []);
  assert.deepEqual(cleanPaths.gdd_paths, []);

  // Rename src/a.mjs -> .gdd/moved.mjs (staged R): BOTH endpoints classified!
  git(root, 'mv', 'src/a.mjs', '.gdd/moved.mjs');
  const renameBoth = repositoryRevision(root, true, null, { includePaths: true });
  assert.equal(renameBoth.dirty, true);
  assert.equal(renameBoth.unclassifiable_dirty, false);
  assert.deepEqual(renameBoth.non_gdd_paths, ['src/a.mjs']);
  assert.deepEqual(renameBoth.gdd_paths, ['.gdd/moved.mjs']);
  git(root, 'reset', '--hard', '-q', 'HEAD');

  // Ignored unsealed .gdd/test-runs/RUN-fake.json and invalid .gdd/sessions/SESSION-bad route to gdd_paths only!
  mkdirSync(join(root, '.gdd/test-runs'), { recursive: true });
  writeFileSync(join(root, '.gdd/test-runs/RUN-fake.json'), '{}\n');
  const infoExclude = git(root, 'rev-parse', '--git-path', 'info/exclude');
  writeFileSync(join(root, infoExclude), '.gdd/test-runs/RUN-*.json\n');
  const ignoredBad = repositoryRevision(root, true, null, { includePaths: true });
  assert.equal(ignoredBad.dirty, true);
  assert.deepEqual(ignoredBad.non_gdd_paths, []);
  assert.ok(ignoredBad.gdd_paths.includes('.gdd/test-runs/RUN-fake.json'), JSON.stringify(ignoredBad));
  rmSync(join(root, '.gdd/test-runs/RUN-fake.json'));

  mkdirSync(join(root, '.gdd/sessions/SESSION-1234567890abcdef12345678'), { recursive: true });
  writeFileSync(join(root, '.gdd/sessions/SESSION-1234567890abcdef12345678/stray.txt'), 'stray\n');
  const sessionBad = repositoryRevision(root, true, null, { includePaths: true });
  assert.equal(sessionBad.dirty, true);
  assert.deepEqual(sessionBad.non_gdd_paths, []);
  assert.ok(sessionBad.gdd_paths.some(p => p.startsWith('.gdd/sessions')), JSON.stringify(sessionBad));
});

// verifies: B-473384e9, B-9da8d4a1
test('preflight --mode certify and certify run enforce Q-0001 Option A against non-.gdd/ dirtiness while allowing .gdd/ bookkeeping', () => {
  const { root, goal, defect } = makeGoalWorkspace({ emptyRegistry: false });
  const marker = join(root, 'reviewer-invoked');
  assert.equal(runJson(root, ['certify', 'configure', '--reviewer', 'q1a', '--invoke', reportInvocation(`touch '${marker.replaceAll('\\', '/')}'; echo 'VERDICT: PASS'`), '--approved-by', 'Rodney Willis']).data.ok, true);
  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', defect, '--goal', goal, '--statement', 'Q-0001 Option A holds.', '--resolves-defect']).data.ok, true);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/mod.mjs'), `// governs: ${defect}\nexport const mod = 1;\n`);
  writeFileSync(join(root, 'product.test.mjs'), `import test from 'node:test';\n// verifies: ${defect}\ntest('passes', () => {});\n`);
  assert.equal(runJson(root, ['work', 'add', '--goal', goal, '--title', 'Add mod']).data.ok, true);
  assert.equal(runJson(root, ['work', 'start', '--goal', goal, '--node', 'WORK-0001']).data.ok, true);
  assert.equal(runJson(root, ['test', 'registry', 'init', '--goal', goal, '--test', 'product.test.mjs::passes']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'impl mod');
  assert.equal(runJson(root, ['test', 'run', '--goal', goal]).data.ok, true);
  assert.equal(runJson(root, ['work', 'done', '--goal', goal, '--node', 'WORK-0001', '--changed', 'src/mod.mjs', '--changed', 'product.test.mjs', '--claim', 'Added mod cleanly with anchor', '--satisfies', 'SC-0001', '--reused', 'none|Standalone fixture module']).data.ok, true);
  assert.equal(runJson(root, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'passed']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'ready to certify');

  // Rule 17: unrecognized --mode and --release --mode certify refuse invalid_value; bare --mode refuses missing_argument.
  const badMode = runJson(root, ['preflight', '--goal', goal, '--mode', 'bogus']);
  assert.equal(badMode.status, 1);
  assert.equal(badMode.data.code, 'invalid_value');
  const bareMode = runJson(root, ['preflight', '--goal', goal, '--mode']);
  assert.equal(bareMode.status, 1);
  assert.equal(bareMode.data.code, 'missing_argument');
  const relRes = runJson(root, ['release', 'create', '--name', 'Rel', '--goal', goal]).data;
  const relCertify = runJson(root, ['preflight', '--release', relRes.release_id, '--mode', 'certify']);
  assert.equal(relCertify.status, 1);
  assert.equal(relCertify.data.code, 'invalid_value');

  // Uncommitted non-.gdd/ file blocks mode=certify & certify run BEFORE reviewer runs, while mode=close remains warning-only.
  writeFileSync(join(root, 'uncommitted-note.txt'), 'dirty\n');
  const pfCloseDirty = runJson(root, ['preflight', '--goal', goal, '--mode', 'close']);
  assert.equal(pfCloseDirty.status, 0, JSON.stringify(pfCloseDirty.data));
  const warnDirty = pfCloseDirty.data.warnings.find(w => w.code === 'dirty_working_tree');
  assert.ok(warnDirty, JSON.stringify(pfCloseDirty.data.warnings));
  assert.deepEqual(warnDirty.details.non_gdd_paths, ['uncommitted-note.txt']);
  assert.deepEqual(warnDirty.details.gdd_paths, []);

  const pfCertDirty = runJson(root, ['preflight', '--goal', goal, '--mode', 'certify']);
  assert.equal(pfCertDirty.status, 1);
  assert.equal(pfCertDirty.data.checks.certification, 'skipped');
  assert.equal(pfCertDirty.data.checks.dirty, 'fail');
  const blockDirty = pfCertDirty.data.blockers.find(b => b.code === 'dirty_working_tree');
  assert.ok(blockDirty, JSON.stringify(pfCertDirty.data.blockers));
  assert.deepEqual(blockDirty.details.non_gdd_paths, ['uncommitted-note.txt']);
  assert.deepEqual(blockDirty.details.gdd_paths, []);

  const certDirty = runJson(root, ['certify', 'run', '--goal', goal], { rawCertify: true });
  assert.equal(certDirty.status, 1);
  assert.equal(certDirty.data.code, 'dirty_working_tree');
  assert.deepEqual(certDirty.data.details.non_gdd_paths, ['uncommitted-note.txt']);
  assert.equal(existsSync(marker), false);
  rmSync(join(root, 'uncommitted-note.txt'));

  // Non-bookkeeping .gdd/ file alone is warnings-only in mode=certify and does NOT block certify run!
  writeFileSync(join(root, '.gdd/extra-bookkeeping.txt'), 'notes\n');
  const pfCertGdd = runJson(root, ['preflight', '--goal', goal, '--mode', 'certify']);
  assert.equal(pfCertGdd.status, 0, JSON.stringify(pfCertGdd.data));
  assert.equal(pfCertGdd.data.checks.dirty, 'warn');
  const gddWarn = pfCertGdd.data.warnings.find(w => w.code === 'dirty_working_tree');
  assert.ok(gddWarn, JSON.stringify(pfCertGdd.data.warnings));
  assert.deepEqual(gddWarn.details.non_gdd_paths, []);
  assert.deepEqual(gddWarn.details.gdd_paths, ['.gdd/extra-bookkeeping.txt']);
  const certGdd = runJson(root, ['certify', 'run', '--goal', goal]);
  assert.equal(certGdd.status, 0, JSON.stringify(certGdd.data));
  assert.equal(existsSync(marker), true);
  rmSync(join(root, '.gdd/extra-bookkeeping.txt'));
});

// verifies: B-473384e9, B-a744a67d
test('preflight --mode close surfaces checks.certification (skipped, pass, certification_head_mismatch, review_stale) unconditionally', () => {
  const { root, goal, defect } = makeGoalWorkspace({ emptyRegistry: false });
  assert.equal(runJson(root, ['certify', 'configure', '--reviewer', 'cert-pf', '--invoke', reportInvocation("echo 'VERDICT: PASS'"), '--approved-by', 'Rodney Willis']).data.ok, true);
  assert.equal(runJson(root, ['behavior', 'amend', '--behavior', defect, '--goal', goal, '--statement', 'Certification preflight head check holds.', '--resolves-defect']).data.ok, true);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/mod.mjs'), `// governs: ${defect}\nexport function mod() { return 1; }\n`);
  writeFileSync(join(root, 'product.test.mjs'), `import test from 'node:test';\n// verifies: ${defect}\ntest('passes', () => {});\n`);
  assert.equal(runJson(root, ['work', 'add', '--goal', goal, '--title', 'Add mod']).data.ok, true);
  assert.equal(runJson(root, ['work', 'start', '--goal', goal, '--node', 'WORK-0001']).data.ok, true);
  assert.equal(runJson(root, ['test', 'registry', 'init', '--goal', goal, '--test', 'product.test.mjs::passes']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'impl mod');
  assert.equal(runJson(root, ['test', 'run', '--goal', goal]).data.ok, true);
  assert.equal(runJson(root, ['work', 'done', '--goal', goal, '--node', 'WORK-0001', '--changed', 'src/mod.mjs', '--changed', 'product.test.mjs', '--claim', 'Added mod cleanly with anchor', '--satisfies', 'SC-0001', '--reused', 'none|Standalone fixture module']).data.ok, true);
  assert.equal(runJson(root, ['evidence', 'record', '--goal', goal, '--subject', 'SC-0001', '--kind', 'test', '--verdict', 'pass', '--summary', 'passed']).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'work done');

  // 1. Uncertified -> checks.certification === 'skipped'
  const pfUncert = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(pfUncert.status, 0, JSON.stringify(pfUncert.data));
  assert.equal(pfUncert.data.checks.certification, 'skipped');

  // 2. Unconsumed live receipt at HEAD -> checks.certification === 'fail' (review_stale)
  const cert = runJson(root, ['certify', 'run', '--goal', goal]).data;
  assert.equal(cert.ok, true, JSON.stringify(cert));
  const pfUnconsumed = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(pfUnconsumed.status, 1);
  assert.equal(pfUnconsumed.data.checks.certification, 'fail');
  assert.ok(pfUnconsumed.data.blockers.some(b => b.gate === 'certification' && b.code === 'review_stale'), JSON.stringify(pfUnconsumed.data.blockers));

  // 3. Record certification evidence at HEAD -> checks.certification === 'pass'
  assert.equal(runJson(root, ['evidence', 'record', '--goal', goal, '--subject', goal, '--kind', 'certification', '--verdict', 'pass', '--producer', 'tester', '--certifier', 'cert-pf', '--summary', 'ok', '--basis', 'verified', '--transcript-fingerprint', cert.transcript_fingerprint]).data.ok, true);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'record cert');
  const pfPass = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(pfPass.status, 0, JSON.stringify(pfPass.data));
  assert.equal(pfPass.data.checks.certification, 'pass');

  // 4. Move HEAD by a non-anchor source edit -> checks.certification === 'fail' (certification_head_mismatch)
  writeFileSync(join(root, 'src/mod.mjs'), `// governs: ${defect}\nexport function mod() { return 2; }\n`);
  git(root, 'add', 'src/mod.mjs');
  git(root, 'commit', '-qm', 'post-cert source edit');
  const pfMismatch = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(pfMismatch.status, 1);
  assert.equal(pfMismatch.data.checks.certification, 'fail');
  const mismatchBlocker = pfMismatch.data.blockers.find(b => b.gate === 'certification' && b.code === 'certification_head_mismatch');
  assert.ok(mismatchBlocker, JSON.stringify(pfMismatch.data.blockers));
  assert.ok(mismatchBlocker.details.certified_head && mismatchBlocker.details.closing_head);

  // 5. Goal with certification_required: false STILL checks certification head when certified!
  const goalPath = join(root, `.gdd/goals/${goal}/goal.json`);
  const gObj = JSON.parse(readFileSync(goalPath, 'utf8'));
  gObj.certification_required = false;
  writeFileSync(goalPath, JSON.stringify(gObj, null, 2) + '\n');
  const pfNonReq = runJson(root, ['preflight', '--goal', goal]);
  assert.equal(pfNonReq.status, 1);
  assert.equal(pfNonReq.data.checks.certification, 'fail');
  assert.ok(pfNonReq.data.blockers.some(b => b.code === 'certification_head_mismatch'));
});
